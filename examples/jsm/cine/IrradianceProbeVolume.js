/**
 * Universal Node + Browser 3D Bounce-Light Irradiance Probe Volume (DDGI / EEVEE Next style).
 *
 * Extracts world-space geometry, linear PBR diffuse albedos, emissives, and analytic lights
 * from any Three.js `Scene`, bakes multi-bounce L2 Spherical Harmonics irradiance + per-probe
 * backface validity weights (via Rust/WASM when bridged, or an identical pure-JS BVH raycaster),
 * and packs the directional L1 SH bands into 3 hardware-trilinearly filtered `Data3DTexture`s
 * (`texR`, `texG`, `texB`) for ultra-fast 3-fetch WebGPU shading.
 *
 * @module IrradianceProbeVolume
 */

import {
	BackSide,
	Box3,
	ClampToEdgeWrapping,
	Color,
	Data3DTexture,
	DataUtils,
	DoubleSide,
	FloatType,
	HalfFloatType,
	InstancedMesh,
	LinearFilter,
	Matrix4,
	MeshBasicMaterial,
	RGBAFormat,
	SphereGeometry,
	Vector3
} from 'three';
import { wasmBakeIrradianceProbesSH } from '../wasm/RustyWasmCore.js';
import { SceneTriangles, forEachInstance } from './SceneTriangles.js';
import { readTextureColors, triangleTextureColor } from './TexturePixels.js';

const _DEFAULT_PROBES_WASM_BRIDGE = Object.freeze( {
	bakeIrradianceProbesSH: wasmBakeIrradianceProbesSH
} );

const PROBES_SH_STRIDE = 28; // 9 RGB pre-convolved irradiance SH bands (27 floats) + 1 validity float
const GOLDEN_ANGLE = Math.PI * ( 3.0 - Math.sqrt( 5.0 ) );
const INV_PI = 1.0 / Math.PI;
const BVH_LEAF_MAX = 4;
const BVH_MAX_DEPTH = 48;
const AABB_PAD = 1e-5;
const RAY_EPS = 1e-3;
const DOUBLE_SIDE_OFFSET = 1e-4;
const MAX_CACHED_RAYS = 3000000;
const HALF_FLOAT_MAX = 65504.0;

let _wasmBridge = _DEFAULT_PROBES_WASM_BRIDGE;

// Module-scoped scratch objects (zero per-call allocations on hot paths)
const _v0 = new Vector3();
const _v1 = new Vector3();
const _v2 = new Vector3();
const _v3 = new Vector3();
const _pTmp = new Vector3();
const _cTmp = new Color();
const _boxTmp = new Box3();
const _bvhStack = new Int32Array( 64 );

/**
 * Registers an optional Rust/WASM acceleration bridge for baking 3D irradiance probes.
 * Pass `null` to detach and revert to the pure-JS BVH raycaster fallback.
 *
 * The bridge may be either a function `( params ) => Float32Array | null` or an object
 * implementing `{ bakeIrradianceProbesSH( params ) }`.
 *
 * @param {?(Function|{bakeIrradianceProbesSH: Function})} bridge - Optional WASM baker bridge.
 */
function setProbesWasmBridge( bridge ) {

	_wasmBridge = bridge || null;

}

/**
 * Returns the currently registered Rust/WASM probe baker bridge, or `null`.
 *
 * @return {?(Function|{bakeIrradianceProbesSH: Function})} Active WASM bridge or `null`.
 */
function getProbesWasmBridge() {

	return _wasmBridge;

}

/**
 * Clamps a numeric value to `[ min, max ]`.
 *
 * @private
 * @param {number} v - Input value.
 * @param {number} min - Lower bound.
 * @param {number} max - Upper bound.
 * @return {number} Clamped value.
 */
function _clamp( v, min, max ) {

	return v < min ? min : ( v > max ? max : v );

}

/**
 * Cubic Hermite `smoothstep` matching GLSL/WGSL semantics.
 *
 * @private
 * @param {number} edge0 - Lower edge.
 * @param {number} edge1 - Upper edge.
 * @param {number} x - Sample value.
 * @return {number} Smoothly interpolated value in `[ 0, 1 ]`.
 */
function _smoothstep( edge0, edge1, x ) {

	const span = edge1 - edge0;
	if ( Math.abs( span ) < 1e-8 ) return x >= edge1 ? 1.0 : 0.0;
	const t = _clamp( ( x - edge0 ) / span, 0.0, 1.0 );
	return t * t * ( 3.0 - 2.0 * t );

}

/**
 * Resolves a color-like value (hex number, CSS string, `[r,g,b]` array, `Vector3`, or `Color`)
 * into a 3-element linear RGB array.
 *
 * @private
 * @param {any} input - Color input.
 * @param {Float32Array} target - 3-element destination array.
 * @return {Float32Array} Destination array filled with linear RGB.
 */
function _resolveLinearRGB( input, target ) {

	if ( input === null || input === undefined ) {

		target[ 0 ] = 0;
		target[ 1 ] = 0;
		target[ 2 ] = 0;
		return target;

	}

	if ( input.isColor === true ) {

		target[ 0 ] = Math.max( 0, input.r );
		target[ 1 ] = Math.max( 0, input.g );
		target[ 2 ] = Math.max( 0, input.b );
		return target;

	}

	if ( Array.isArray( input ) || ArrayBuffer.isView( input ) ) {

		target[ 0 ] = Math.max( 0, Number( input[ 0 ] ) || 0 );
		target[ 1 ] = Math.max( 0, Number( input[ 1 ] ) || 0 );
		target[ 2 ] = Math.max( 0, Number( input[ 2 ] ) || 0 );
		return target;

	}

	if ( input.isVector3 === true ) {

		target[ 0 ] = Math.max( 0, input.x );
		target[ 1 ] = Math.max( 0, input.y );
		target[ 2 ] = Math.max( 0, input.z );
		return target;

	}

	_cTmp.set( input );
	target[ 0 ] = Math.max( 0, _cTmp.r );
	target[ 1 ] = Math.max( 0, _cTmp.g );
	target[ 2 ] = Math.max( 0, _cTmp.b );
	return target;

}

/**
 * Resolves a `[ nx, ny, nz ]` resolution argument from array, `Vector3`, or `{ x, y, z }`.
 *
 * @private
 * @param {(Array<number>|Vector3|{x:number,y:number,z:number})} res - Resolution specification.
 * @return {Array<number>} Validated `[ nx, ny, nz ]` integer triple.
 */
function _resolveResolution( res ) {

	let nx = 6, ny = 4, nz = 6;

	if ( Array.isArray( res ) ) {

		nx = res[ 0 ];
		ny = res[ 1 ];
		nz = res[ 2 ];

	} else if ( res && typeof res === 'object' ) {

		nx = res.x;
		ny = res.y;
		nz = res.z;

	}

	nx = Math.floor( Number( nx ) );
	ny = Math.floor( Number( ny ) );
	nz = Math.floor( Number( nz ) );

	if ( ! Number.isFinite( nx ) || nx < 1 || ! Number.isFinite( ny ) || ny < 1 || ! Number.isFinite( nz ) || nz < 1 ) {

		throw new RangeError( `IrradianceProbeVolume: Resolution components must be integers >= 1 (received [${ nx }, ${ ny }, ${ nz }]).` );

	}

	return [ nx, ny, nz ];

}

/**
 * Resolves a `Box3` bounds argument from `Box3` or `{ min, max }`.
 *
 * @private
 * @param {(Box3|{min:any,max:any}|null|undefined)} bounds - Bounds input.
 * @return {Box3} Resolved `Box3`.
 */
function _resolveBounds( bounds ) {

	if ( bounds && bounds.isBox3 === true ) {

		return bounds.clone();

	}

	if ( bounds && bounds.min && bounds.max ) {

		const min = Array.isArray( bounds.min )
			? new Vector3( bounds.min[ 0 ], bounds.min[ 1 ], bounds.min[ 2 ] )
			: new Vector3( bounds.min.x, bounds.min.y, bounds.min.z );
		const max = Array.isArray( bounds.max )
			? new Vector3( bounds.max[ 0 ], bounds.max[ 1 ], bounds.max[ 2 ] )
			: new Vector3( bounds.max.x, bounds.max.y, bounds.max.z );
		return new Box3( min, max );

	}

	return new Box3( new Vector3( - 5, 0, - 5 ), new Vector3( 5, 5, 5 ) );

}

/**
 * Extracts linear diffuse albedo and emissive radiance from a Three.js material.
 *
 * @private
 * @param {?Material} mat - Source material.
 * @param {Float32Array} outAlbedo - 3-element output linear diffuse albedo.
 * @param {Float32Array} outEmissive - 3-element output linear emissive RGB.
 */
function _extractMaterialRadiometry( mat, outAlbedo, outEmissive ) {

	if ( ! mat ) {

		outAlbedo[ 0 ] = 0.8;
		outAlbedo[ 1 ] = 0.8;
		outAlbedo[ 2 ] = 0.8;
		outEmissive[ 0 ] = 0;
		outEmissive[ 1 ] = 0;
		outEmissive[ 2 ] = 0;
		return;

	}

	const metalness = typeof mat.metalness === 'number' ? _clamp( mat.metalness, 0.0, 1.0 ) : 0.0;
	const diffuseScale = 1.0 - metalness * 0.85;

	if ( mat.color && mat.color.isColor ) {

		outAlbedo[ 0 ] = _clamp( mat.color.r * diffuseScale, 0.0, 0.98 );
		outAlbedo[ 1 ] = _clamp( mat.color.g * diffuseScale, 0.0, 0.98 );
		outAlbedo[ 2 ] = _clamp( mat.color.b * diffuseScale, 0.0, 0.98 );

	} else {

		outAlbedo[ 0 ] = 0.8 * diffuseScale;
		outAlbedo[ 1 ] = 0.8 * diffuseScale;
		outAlbedo[ 2 ] = 0.8 * diffuseScale;

	}

	if ( mat.emissive && mat.emissive.isColor ) {

		const emiInt = typeof mat.emissiveIntensity === 'number' ? Math.max( 0, mat.emissiveIntensity ) : 1.0;
		outEmissive[ 0 ] = Math.max( 0, mat.emissive.r * emiInt );
		outEmissive[ 1 ] = Math.max( 0, mat.emissive.g * emiInt );
		outEmissive[ 2 ] = Math.max( 0, mat.emissive.b * emiInt );

	} else {

		outEmissive[ 0 ] = 0;
		outEmissive[ 1 ] = 0;
		outEmissive[ 2 ] = 0;

	}

}

/**
 * Gives the triangles of a part of a mesh their colour and light: those of the material, times the vertex colours and
 * the textures.
 *
 * @private
 * @param {{ geometry: BufferGeometry, material: ?Material, albedo: Array<number>, emissive: Array<number> }} part - The part.
 * @param {Uint32Array} corners - The first corner of each triangle in its geometry.
 * @param {number} from - The first triangle of the part.
 * @param {number} to - The end of the part.
 * @param {Float32Array} colors - Receives the colours.
 * @param {Float32Array} emissives - Receives the light.
 */
function _colorTriangles( { geometry, material, albedo, emissive }, corners, from, to, colors, emissives ) {

	const { attributes, index } = geometry;
	const vertexColors = material && material.vertexColors === true && attributes.color ? attributes.color : null;
	const albedoOf = _textureOnTriangles( material && material.map, attributes );
	const emissiveOf = emissive.some( ( light ) => light > 0 ) ? _textureOnTriangles( material && material.emissiveMap, attributes ) : null;
	const vertices = [ 0, 0, 0 ];

	for ( let t = from; t < to; t ++ ) {

		if ( vertexColors || albedoOf || emissiveOf ) {

			for ( let i = 0; i < 3; i ++ ) vertices[ i ] = index ? index.getX( corners[ t ] + i ) : corners[ t ] + i;

		}

		const paint = albedoOf ? albedoOf( vertices ) : null;
		const glow = emissiveOf ? emissiveOf( vertices ) : null;

		for ( let c = 0; c < 3; c ++ ) {

			let color = albedo[ c ];
			if ( vertexColors ) color *= ( vertexColors.getComponent( vertices[ 0 ], c ) + vertexColors.getComponent( vertices[ 1 ], c ) + vertexColors.getComponent( vertices[ 2 ], c ) ) / 3;
			if ( paint ) color *= paint[ c ];

			colors[ t * 3 + c ] = _clamp( color, 0.0, 0.98 );
			emissives[ t * 3 + c ] = glow ? emissive[ c ] * glow[ c ] : emissive[ c ];

		}

	}

}

/**
 * Prepares the colours of a texture on the triangles of a geometry.
 *
 * @private
 * @param {?Texture} texture - The texture.
 * @param {Object} attributes - The attributes of the geometry.
 * @return {?function(Array<number>): Array<number>} Gives the average colour on a triangle from its vertices. `null`
 * without a texture, texture coordinates or readable pixels.
 */
function _textureOnTriangles( texture, attributes ) {

	const uv = texture ? attributes[ texture.channel > 0 ? `uv${ texture.channel }` : 'uv' ] : null;
	const colors = uv ? readTextureColors( texture ) : null;
	if ( colors === null ) return null;

	if ( texture.matrixAutoUpdate === true ) texture.updateMatrix();
	return ( vertices ) => triangleTextureColor( texture, colors, vertices.flatMap( ( v ) => [ uv.getX( v ), uv.getY( v ) ] ) );

}

/**
 * Extracts world-space triangles, linear diffuse albedos, linear emissives, analytic lights,
 * and sky hemisphere colors from any Three.js `Scene` into flat typed arrays suitable for
 * both the WASM kernel (`smp/rays.smp`) and the pure-JS BVH fallback baker.
 *
 * @param {Object3D} scene - Three.js `Scene` or root `Object3D`.
 * @param {Object} [options={}] - Extraction options.
 * @param {number} [options.maxTriangles=1000000] - Maximum number of triangles. Above it, triangles are left out evenly, which lets light through surfaces.
 * @param {any} [options.skyTopColor=null] - Explicit linear/sRGB sky zenith color override.
 * @param {any} [options.skyBottomColor=null] - Explicit linear/sRGB ground nadir color override.
 * @return {{triPositions:Float32Array,triColors:Float32Array,triEmissives:Float32Array,triCount:number,dirLights:Float32Array,dirCount:number,pointLights:Float32Array,pointCount:number,skyTop:Float32Array,skyBottom:Float32Array}} Flat scene buffers for probe baking.
 */
function extractSceneForProbeBake( scene, options = {} ) {

	const maxTriangles = Math.max( 1, Math.floor( options.maxTriangles !== undefined ? options.maxTriangles : 1000000 ) );

	if ( scene && typeof scene.updateMatrixWorld === 'function' ) {

		scene.updateMatrixWorld( true );

	}

	const triangles = new SceneTriangles();
	const parts = []; // the mesh, material and colours of each part that `triangles` has
	const panels = []; // points and colours of the triangles of area lights
	const dirLightList = [];
	const pointLightList = [];

	const skyTop = new Float32Array( 3 );
	const skyBottom = new Float32Array( 3 );
	let hasHemisphereLight = false;

	const matAlbedo = new Float32Array( 3 );
	const matEmissive = new Float32Array( 3 );

	const processObject = ( obj ) => {

		if ( ! obj || obj.visible === false ) return;
		if ( obj.userData && ( obj.userData.excludeFromProbeBake === true || obj.userData.isIrradianceProbeDebugHelper === true ) ) return;

		// Lights
		if ( obj.isDirectionalLight === true ) {

			const intensity = typeof obj.intensity === 'number' ? Math.max( 0, obj.intensity ) : 1.0;

			if ( intensity > 0 ) {

				obj.getWorldPosition( _v0 );

				if ( obj.target && typeof obj.target.getWorldPosition === 'function' ) {

					obj.target.getWorldPosition( _v1 );

				} else {

					_v1.set( 0, 0, 0 );

				}

				_v0.sub( _v1 );
				const len = _v0.length();

				if ( len > 1e-6 ) {

					_v0.multiplyScalar( 1.0 / len );
					dirLightList.push(
						_v0.x, _v0.y, _v0.z,
						obj.color.r * intensity,
						obj.color.g * intensity,
						obj.color.b * intensity
					);

				}

			}

		} else if ( obj.isPointLight === true ) {

			const intensity = typeof obj.intensity === 'number' ? Math.max( 0, obj.intensity ) : 1.0;

			if ( intensity > 0 ) {

				obj.getWorldPosition( _v0 );
				const range = typeof obj.distance === 'number' && obj.distance > 0 ? obj.distance : 0.0;
				pointLightList.push(
					_v0.x, _v0.y, _v0.z,
					obj.color.r * intensity,
					obj.color.g * intensity,
					obj.color.b * intensity,
					range
				);

			}

		} else if ( obj.isSpotLight === true ) {

			const intensity = typeof obj.intensity === 'number' ? Math.max( 0, obj.intensity ) : 1.0;

			if ( intensity > 0 ) {

				obj.getWorldPosition( _v0 );
				const coneScale = typeof obj.angle === 'number' ? _clamp( 1.0 - Math.cos( obj.angle ), 0.25, 1.0 ) : 0.65;
				const range = typeof obj.distance === 'number' && obj.distance > 0 ? obj.distance : 0.0;
				pointLightList.push(
					_v0.x, _v0.y, _v0.z,
					obj.color.r * intensity * coneScale,
					obj.color.g * intensity * coneScale,
					obj.color.b * intensity * coneScale,
					range
				);

			}

		} else if ( obj.isHemisphereLight === true ) {

			const intensity = typeof obj.intensity === 'number' ? Math.max( 0, obj.intensity ) : 1.0;

			if ( intensity > 0 ) {

				hasHemisphereLight = true;
				skyTop[ 0 ] += obj.color.r * intensity;
				skyTop[ 1 ] += obj.color.g * intensity;
				skyTop[ 2 ] += obj.color.b * intensity;
				skyBottom[ 0 ] += obj.groundColor.r * intensity;
				skyBottom[ 1 ] += obj.groundColor.g * intensity;
				skyBottom[ 2 ] += obj.groundColor.b * intensity;

			}

		} else if ( obj.isRectAreaLight === true ) {

			const intensity = typeof obj.intensity === 'number' ? Math.max( 0, obj.intensity ) : 1.0;
			const w = typeof obj.width === 'number' ? Math.max( 0.01, obj.width ) : 1.0;
			const h = typeof obj.height === 'number' ? Math.max( 0.01, obj.height ) : 1.0;

			if ( intensity > 0 ) {

				const hw = w * 0.5;
				const hh = h * 0.5;
				// RectAreaLight emits along local -Z
				_v0.set( - hw, - hh, 0 ).applyMatrix4( obj.matrixWorld );
				_v1.set( hw, - hh, 0 ).applyMatrix4( obj.matrixWorld );
				_v2.set( hw, hh, 0 ).applyMatrix4( obj.matrixWorld );
				_v3.set( - hw, hh, 0 ).applyMatrix4( obj.matrixWorld );

				const er = obj.color.r * intensity;
				const eg = obj.color.g * intensity;
				const eb = obj.color.b * intensity;

				// Winding (v0, v2, v1) and (v0, v3, v2) produces normal along local -Z
				panels.push( { points: [ _v0, _v2, _v1, _v0, _v3, _v2 ].flatMap( ( v ) => v.toArray() ), emissive: [ er, eg, eb ] } );

				// Also approximate direct wall illumination from the area light with a slightly front-offset point light
				_pTmp.set( 0, 0, - 0.05 ).applyMatrix4( obj.matrixWorld );
				const fluxScale = w * h * INV_PI;
				pointLightList.push(
					_pTmp.x, _pTmp.y, _pTmp.z,
					er * fluxScale,
					eg * fluxScale,
					eb * fluxScale,
					0.0
				);

			}

		}

		// Meshes (including InstancedMesh)
		if ( obj.isMesh === true && obj.geometry && obj.geometry.attributes && obj.geometry.attributes.position ) {

			const materials = Array.isArray( obj.material ) ? obj.material : [ obj.material ];
			const groups = Array.isArray( obj.material ) && obj.geometry.groups && obj.geometry.groups.length > 0
				? obj.geometry.groups
				: [ { start: 0, count: Infinity, materialIndex: 0 } ];

			forEachInstance( obj, ( matrix, inst ) => {

				if ( obj.isInstancedMesh === true && obj.instanceColor ) obj.getColorAt( inst, _cTmp );
				else _cTmp.setRGB( 1, 1, 1 );

				const detFlipped = matrix.determinant() < 0;

				for ( const grp of groups ) {

					const mat = materials[ grp.materialIndex ] || materials[ 0 ];

					if ( mat && mat.visible === false ) continue;
					if ( mat && mat.transparent === true && typeof mat.opacity === 'number' && mat.opacity < 0.25 ) continue;

					_extractMaterialRadiometry( mat, matAlbedo, matEmissive );

					const part = {
						geometry: obj.geometry,
						material: mat,
						albedo: [ matAlbedo[ 0 ] * _cTmp.r, matAlbedo[ 1 ] * _cTmp.g, matAlbedo[ 2 ] * _cTmp.b ],
						emissive: [ ...matEmissive ]
					};
					const side = mat ? mat.side : 0;
					const flipWinding = ( side === BackSide ) !== detFlipped;
					const end = grp.start + grp.count;

					triangles.add( obj, matrix, grp.start, end, flipWinding );
					parts.push( part );

					// DoubleSide thin surfaces: a back copy, 0.1 mm away, so that rays from either side hit a front face
					if ( side === DoubleSide ) {

						triangles.add( obj, matrix, grp.start, end, ! flipWinding, DOUBLE_SIDE_OFFSET );
						parts.push( part );

					}

				}

			} );

		}

		// Recurse to children
		const children = obj.children;

		if ( children && children.length > 0 ) {

			for ( let c = 0; c < children.length; c ++ ) {

				processObject( children[ c ] );

			}

		}

	};

	processObject( scene );

	// Resolve sky colors: explicit overrides > HemisphereLight > scene.background > black void
	if ( options.skyTopColor !== undefined && options.skyTopColor !== null ) {

		_resolveLinearRGB( options.skyTopColor, skyTop );

	} else if ( ! hasHemisphereLight && scene && scene.background && scene.background.isColor ) {

		_resolveLinearRGB( scene.background, skyTop );

	}

	if ( options.skyBottomColor !== undefined && options.skyBottomColor !== null ) {

		_resolveLinearRGB( options.skyBottomColor, skyBottom );

	} else if ( ! hasHemisphereLight && scene && scene.background && scene.background.isColor ) {

		_resolveLinearRGB( scene.background, skyBottom );

	}

	const placed = triangles.build();
	const allCount = placed.count + panels.length * 2;
	const colors = new Float32Array( allCount * 3 );
	const emissives = new Float32Array( allCount * 3 );
	let positions = placed.points;

	parts.forEach( ( part, i ) => _colorTriangles( part, placed.corners, i > 0 ? placed.ends[ i - 1 ] : 0, placed.ends[ i ], colors, emissives ) );

	if ( panels.length > 0 ) {

		positions = new Float32Array( allCount * 9 );
		positions.set( placed.points );

		panels.forEach( ( { points, emissive }, i ) => {

			positions.set( points, placed.points.length + i * 18 );
			for ( let t = 0; t < 2; t ++ ) emissives.set( emissive, ( placed.count + i * 2 + t ) * 3 );

		} );

	}

	// Respect maxTriangles cap via deterministic uniform stride subsampling if needed
	const triCount = Math.min( allCount, maxTriangles );

	const some = ( numbers, size ) => {

		if ( triCount === allCount ) return numbers;

		const kept = new Float32Array( triCount * size );
		const step = allCount / triCount;

		for ( let i = 0; i < triCount; i ++ ) {

			const source = Math.min( allCount - 1, Math.floor( i * step ) ) * size;
			for ( let k = 0; k < size; k ++ ) kept[ i * size + k ] = numbers[ source + k ];

		}

		return kept;

	};

	const triPositions = some( positions, 9 );
	const triColors = some( colors, 3 );
	const triEmissives = some( emissives, 3 );

	return {
		triPositions,
		triColors,
		triEmissives,
		triCount,
		dirLights: new Float32Array( dirLightList ),
		dirCount: dirLightList.length / 6,
		pointLights: new Float32Array( pointLightList ),
		pointCount: pointLightList.length / 7,
		skyTop,
		skyBottom
	};

}

/**
 * Compact Structure-of-Arrays (SoA) AABB BVH for pure-JS fallback ray tracing.
 * Mirrors `bake_probes()` in `rust/rusty3js-wasm/smp/rays.smp`.
 *
 * @private
 */
class _JSBvh {

	constructor( triPos, triCol, triEmi, triCount ) {

		this.count = 0;
		this.v0 = new Float32Array( triCount * 3 );
		this.e1 = new Float32Array( triCount * 3 );
		this.e2 = new Float32Array( triCount * 3 );
		this.normal = new Float32Array( triCount * 3 );
		this.albedo = new Float32Array( triCount * 3 );
		this.emissive = new Float32Array( triCount * 3 );
		this.centroid = new Float32Array( triCount * 3 );
		this.triBMin = new Float32Array( triCount * 3 );
		this.triBMax = new Float32Array( triCount * 3 );

		let valid = 0;

		for ( let i = 0; i < triCount; i ++ ) {

			const p = i * 9;
			const v0x = triPos[ p ], v0y = triPos[ p + 1 ], v0z = triPos[ p + 2 ];
			const v1x = triPos[ p + 3 ], v1y = triPos[ p + 4 ], v1z = triPos[ p + 5 ];
			const v2x = triPos[ p + 6 ], v2y = triPos[ p + 7 ], v2z = triPos[ p + 8 ];

			const e1x = v1x - v0x, e1y = v1y - v0y, e1z = v1z - v0z;
			const e2x = v2x - v0x, e2y = v2y - v0y, e2z = v2z - v0z;

			const nx = e1y * e2z - e1z * e2y;
			const ny = e1z * e2x - e1x * e2z;
			const nz = e1x * e2y - e1y * e2x;
			const lenSq = nx * nx + ny * ny + nz * nz;

			if ( ! Number.isFinite( lenSq ) || lenSq < 1e-14 ) continue;

			const invLen = 1.0 / Math.sqrt( lenSq );
			const o = valid * 3;
			const sc = i * 3;

			this.v0[ o ] = v0x; this.v0[ o + 1 ] = v0y; this.v0[ o + 2 ] = v0z;
			this.e1[ o ] = e1x; this.e1[ o + 1 ] = e1y; this.e1[ o + 2 ] = e1z;
			this.e2[ o ] = e2x; this.e2[ o + 1 ] = e2y; this.e2[ o + 2 ] = e2z;
			this.normal[ o ] = nx * invLen;
			this.normal[ o + 1 ] = ny * invLen;
			this.normal[ o + 2 ] = nz * invLen;

			this.albedo[ o ] = triCol ? _clamp( triCol[ sc ], 0.0, 0.98 ) : 0.8;
			this.albedo[ o + 1 ] = triCol ? _clamp( triCol[ sc + 1 ], 0.0, 0.98 ) : 0.8;
			this.albedo[ o + 2 ] = triCol ? _clamp( triCol[ sc + 2 ], 0.0, 0.98 ) : 0.8;

			this.emissive[ o ] = triEmi ? Math.max( 0.0, triEmi[ sc ] ) : 0.0;
			this.emissive[ o + 1 ] = triEmi ? Math.max( 0.0, triEmi[ sc + 1 ] ) : 0.0;
			this.emissive[ o + 2 ] = triEmi ? Math.max( 0.0, triEmi[ sc + 2 ] ) : 0.0;

			this.centroid[ o ] = ( v0x + v1x + v2x ) / 3.0;
			this.centroid[ o + 1 ] = ( v0y + v1y + v2y ) / 3.0;
			this.centroid[ o + 2 ] = ( v0z + v1z + v2z ) / 3.0;

			this.triBMin[ o ] = Math.min( v0x, v1x, v2x ) - AABB_PAD;
			this.triBMin[ o + 1 ] = Math.min( v0y, v1y, v2y ) - AABB_PAD;
			this.triBMin[ o + 2 ] = Math.min( v0z, v1z, v2z ) - AABB_PAD;

			this.triBMax[ o ] = Math.max( v0x, v1x, v2x ) + AABB_PAD;
			this.triBMax[ o + 1 ] = Math.max( v0y, v1y, v2y ) + AABB_PAD;
			this.triBMax[ o + 2 ] = Math.max( v0z, v1z, v2z ) + AABB_PAD;

			valid ++;

		}

		this.count = valid;
		this.indices = new Int32Array( valid );

		for ( let i = 0; i < valid; i ++ ) this.indices[ i ] = i;

		const maxNodes = Math.max( 1, valid * 2 + 1 );
		this.nodeBMin = new Float32Array( maxNodes * 3 );
		this.nodeBMax = new Float32Array( maxNodes * 3 );
		this.nodeLeftFirst = new Int32Array( maxNodes );
		this.nodeCount = new Int32Array( maxNodes );
		this.nodesUsed = 0;

		if ( valid > 0 ) {

			this.nodesUsed = 1;
			this.nodeLeftFirst[ 0 ] = 0;
			this.nodeCount[ 0 ] = valid;
			this._updateBounds( 0 );
			this._subdivide( 0, 0 );

		}

	}

	_updateBounds( nodeIdx ) {

		const first = this.nodeLeftFirst[ nodeIdx ];
		const count = this.nodeCount[ nodeIdx ];
		let minX = Infinity, minY = Infinity, minZ = Infinity;
		let maxX = - Infinity, maxY = - Infinity, maxZ = - Infinity;

		for ( let i = first; i < first + count; i ++ ) {

			const o = this.indices[ i ] * 3;
			if ( this.triBMin[ o ] < minX ) minX = this.triBMin[ o ];
			if ( this.triBMin[ o + 1 ] < minY ) minY = this.triBMin[ o + 1 ];
			if ( this.triBMin[ o + 2 ] < minZ ) minZ = this.triBMin[ o + 2 ];
			if ( this.triBMax[ o ] > maxX ) maxX = this.triBMax[ o ];
			if ( this.triBMax[ o + 1 ] > maxY ) maxY = this.triBMax[ o + 1 ];
			if ( this.triBMax[ o + 2 ] > maxZ ) maxZ = this.triBMax[ o + 2 ];

		}

		const no = nodeIdx * 3;
		this.nodeBMin[ no ] = minX;
		this.nodeBMin[ no + 1 ] = minY;
		this.nodeBMin[ no + 2 ] = minZ;
		this.nodeBMax[ no ] = maxX;
		this.nodeBMax[ no + 1 ] = maxY;
		this.nodeBMax[ no + 2 ] = maxZ;

	}

	_subdivide( nodeIdx, depth ) {

		const first = this.nodeLeftFirst[ nodeIdx ];
		const count = this.nodeCount[ nodeIdx ];

		if ( count <= BVH_LEAF_MAX || depth >= BVH_MAX_DEPTH ) return;

		let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity;
		let cMaxX = - Infinity, cMaxY = - Infinity, cMaxZ = - Infinity;

		for ( let i = first; i < first + count; i ++ ) {

			const o = this.indices[ i ] * 3;
			const cx = this.centroid[ o ], cy = this.centroid[ o + 1 ], cz = this.centroid[ o + 2 ];
			if ( cx < cMinX ) cMinX = cx;
			if ( cy < cMinY ) cMinY = cy;
			if ( cz < cMinZ ) cMinZ = cz;
			if ( cx > cMaxX ) cMaxX = cx;
			if ( cy > cMaxY ) cMaxY = cy;
			if ( cz > cMaxZ ) cMaxZ = cz;

		}

		const ex = cMaxX - cMinX;
		const ey = cMaxY - cMinY;
		const ez = cMaxZ - cMinZ;
		let axis = 0;
		let ext = ex;
		let splitPos = 0.5 * ( cMinX + cMaxX );

		if ( ey > ext ) {

			axis = 1;
			ext = ey;
			splitPos = 0.5 * ( cMinY + cMaxY );

		}

		if ( ez > ext ) {

			axis = 2;
			ext = ez;
			splitPos = 0.5 * ( cMinZ + cMaxZ );

		}

		let mid = first + ( count >> 1 );

		if ( ext > 1e-6 ) {

			let i = first;
			let j = first + count;

			while ( i < j ) {

				const ti = this.indices[ i ];

				if ( this.centroid[ ti * 3 + axis ] < splitPos ) {

					i ++;

				} else {

					j --;
					this.indices[ i ] = this.indices[ j ];
					this.indices[ j ] = ti;

				}

			}

			if ( i > first && i < first + count ) {

				mid = i;

			}

		} else if ( count <= BVH_LEAF_MAX * 2 ) {

			return;

		}

		const leftCount = mid - first;
		const rightCount = first + count - mid;
		if ( leftCount === 0 || rightCount === 0 ) return;

		const leftIdx = this.nodesUsed;
		const rightIdx = leftIdx + 1;
		this.nodesUsed += 2;

		this.nodeLeftFirst[ leftIdx ] = first;
		this.nodeCount[ leftIdx ] = leftCount;
		this.nodeLeftFirst[ rightIdx ] = mid;
		this.nodeCount[ rightIdx ] = rightCount;

		this.nodeLeftFirst[ nodeIdx ] = leftIdx;
		this.nodeCount[ nodeIdx ] = 0;

		this._updateBounds( leftIdx );
		this._updateBounds( rightIdx );
		this._subdivide( leftIdx, depth + 1 );
		this._subdivide( rightIdx, depth + 1 );

	}

	_intersectAABB( nodeIdx, ox, oy, oz, invX, invY, invZ, tMin, tMax ) {

		const no = nodeIdx * 3;
		const tx1 = ( this.nodeBMin[ no ] - ox ) * invX;
		const tx2 = ( this.nodeBMax[ no ] - ox ) * invX;
		let tmin = Math.max( Math.min( tx1, tx2 ), tMin );
		let tmax = Math.min( Math.max( tx1, tx2 ), tMax );

		const ty1 = ( this.nodeBMin[ no + 1 ] - oy ) * invY;
		const ty2 = ( this.nodeBMax[ no + 1 ] - oy ) * invY;
		tmin = Math.max( tmin, Math.min( ty1, ty2 ) );
		tmax = Math.min( tmax, Math.max( ty1, ty2 ) );

		const tz1 = ( this.nodeBMin[ no + 2 ] - oz ) * invZ;
		const tz2 = ( this.nodeBMax[ no + 2 ] - oz ) * invZ;
		tmin = Math.max( tmin, Math.min( tz1, tz2 ) );
		tmax = Math.min( tmax, Math.max( tz1, tz2 ) );

		return tmax >= tmin ? tmin : Infinity;

	}

	_intersectTri( ti, ox, oy, oz, dx, dy, dz, tMin, tMax ) {

		const o = ti * 3;
		const e1x = this.e1[ o ], e1y = this.e1[ o + 1 ], e1z = this.e1[ o + 2 ];
		const e2x = this.e2[ o ], e2y = this.e2[ o + 1 ], e2z = this.e2[ o + 2 ];

		const hx = dy * e2z - dz * e2y;
		const hy = dz * e2x - dx * e2z;
		const hz = dx * e2y - dy * e2x;

		const det = e1x * hx + e1y * hy + e1z * hz;
		if ( det > - 1e-9 && det < 1e-9 ) return - 1.0;

		const invDet = 1.0 / det;
		const sx = ox - this.v0[ o ];
		const sy = oy - this.v0[ o + 1 ];
		const sz = oz - this.v0[ o + 2 ];

		const u = ( sx * hx + sy * hy + sz * hz ) * invDet;
		if ( u < - 1e-6 || u > 1.0 + 1e-6 ) return - 1.0;

		const qx = sy * e1z - sz * e1y;
		const qy = sz * e1x - sx * e1z;
		const qz = sx * e1y - sy * e1x;

		const v = ( dx * qx + dy * qy + dz * qz ) * invDet;
		if ( v < - 1e-6 || u + v > 1.0 + 1e-6 ) return - 1.0;

		const t = ( e2x * qx + e2y * qy + e2z * qz ) * invDet;
		return ( t > tMin && t < tMax ) ? t : - 1.0;

	}

	traceClosest( ox, oy, oz, dx, dy, dz, tMin, tMax, hitOut ) {

		if ( this.nodesUsed === 0 ) return false;

		const invX = Math.abs( dx ) > 1e-12 ? 1.0 / dx : ( dx >= 0 ? 1e20 : - 1e20 );
		const invY = Math.abs( dy ) > 1e-12 ? 1.0 / dy : ( dy >= 0 ? 1e20 : - 1e20 );
		const invZ = Math.abs( dz ) > 1e-12 ? 1.0 / dz : ( dz >= 0 ? 1e20 : - 1e20 );

		let bestT = tMax;
		let bestTri = - 1;

		if ( this._intersectAABB( 0, ox, oy, oz, invX, invY, invZ, tMin, bestT ) === Infinity ) {

			return false;

		}

		let sp = 0;
		let nodeIdx = 0;

		while ( true ) {

			const count = this.nodeCount[ nodeIdx ];

			if ( count > 0 ) {

				const first = this.nodeLeftFirst[ nodeIdx ];
				const end = first + count;

				for ( let i = first; i < end; i ++ ) {

					const ti = this.indices[ i ];
					const t = this._intersectTri( ti, ox, oy, oz, dx, dy, dz, tMin, bestT );

					if ( t > 0 ) {

						bestT = t;
						bestTri = ti;

					}

				}

				if ( sp === 0 ) break;
				nodeIdx = _bvhStack[ -- sp ];

			} else {

				const leftIdx = this.nodeLeftFirst[ nodeIdx ];
				const rightIdx = leftIdx + 1;
				const dl = this._intersectAABB( leftIdx, ox, oy, oz, invX, invY, invZ, tMin, bestT );
				const dr = this._intersectAABB( rightIdx, ox, oy, oz, invX, invY, invZ, tMin, bestT );

				const nearIdx = dl <= dr ? leftIdx : rightIdx;
				const nearD = dl <= dr ? dl : dr;
				const farIdx = dl <= dr ? rightIdx : leftIdx;
				const farD = dl <= dr ? dr : dl;

				if ( nearD < Infinity ) {

					if ( farD < Infinity && sp < 64 ) {

						_bvhStack[ sp ++ ] = farIdx;

					}

					nodeIdx = nearIdx;

				} else if ( sp > 0 ) {

					nodeIdx = _bvhStack[ -- sp ];

				} else {

					break;

				}

			}

		}

		if ( bestTri >= 0 ) {

			hitOut.triIdx = bestTri;
			hitOut.t = bestT;
			return true;

		}

		return false;

	}

	traceAny( ox, oy, oz, dx, dy, dz, tMin, tMax ) {

		if ( this.nodesUsed === 0 ) return false;

		const invX = Math.abs( dx ) > 1e-12 ? 1.0 / dx : ( dx >= 0 ? 1e20 : - 1e20 );
		const invY = Math.abs( dy ) > 1e-12 ? 1.0 / dy : ( dy >= 0 ? 1e20 : - 1e20 );
		const invZ = Math.abs( dz ) > 1e-12 ? 1.0 / dz : ( dz >= 0 ? 1e20 : - 1e20 );

		if ( this._intersectAABB( 0, ox, oy, oz, invX, invY, invZ, tMin, tMax ) === Infinity ) {

			return false;

		}

		let sp = 0;
		let nodeIdx = 0;

		while ( true ) {

			const count = this.nodeCount[ nodeIdx ];

			if ( count > 0 ) {

				const first = this.nodeLeftFirst[ nodeIdx ];
				const end = first + count;

				for ( let i = first; i < end; i ++ ) {

					const ti = this.indices[ i ];
					if ( this._intersectTri( ti, ox, oy, oz, dx, dy, dz, tMin, tMax ) > 0 ) return true;

				}

				if ( sp === 0 ) break;
				nodeIdx = _bvhStack[ -- sp ];

			} else {

				const leftIdx = this.nodeLeftFirst[ nodeIdx ];
				const rightIdx = leftIdx + 1;
				const dl = this._intersectAABB( leftIdx, ox, oy, oz, invX, invY, invZ, tMin, tMax );
				const dr = this._intersectAABB( rightIdx, ox, oy, oz, invX, invY, invZ, tMin, tMax );

				if ( dl < Infinity ) {

					if ( dr < Infinity && sp < 64 ) {

						_bvhStack[ sp ++ ] = rightIdx;

					}

					nodeIdx = leftIdx;

				} else if ( dr < Infinity ) {

					nodeIdx = rightIdx;

				} else if ( sp > 0 ) {

					nodeIdx = _bvhStack[ -- sp ];

				} else {

					break;

				}

			}

		}

		return false;

	}

}

/**
 * Evaluates validity-weighted trilinear L2/L1 Spherical Harmonics irradiance directly from a flat `shData` buffer.
 *
 * @private
 * @param {Float32Array} shData - Flat SH buffer (`probeCount * 28`).
 * @param {number} px - World X coordinate.
 * @param {number} py - World Y coordinate.
 * @param {number} pz - World Z coordinate.
 * @param {number} nxDir - Unit normal X.
 * @param {number} nyDir - Unit normal Y.
 * @param {number} nzDir - Unit normal Z.
 * @param {number} minX - Volume bounds min X.
 * @param {number} minY - Volume bounds min Y.
 * @param {number} minZ - Volume bounds min Z.
 * @param {number} invSpanX - `1 / (maxX - minX)`.
 * @param {number} invSpanY - `1 / (maxY - minY)`.
 * @param {number} invSpanZ - `1 / (maxZ - minZ)`.
 * @param {number} resX - Grid resolution X.
 * @param {number} resY - Grid resolution Y.
 * @param {number} resZ - Grid resolution Z.
 * @param {number} order - SH evaluation order (`1` for L1, `2` for full L2).
 * @param {Float32Array} outRGB - 3-element destination array.
 */
function _sampleSHGrid(
	shData, px, py, pz, nxDir, nyDir, nzDir,
	minX, minY, minZ, invSpanX, invSpanY, invSpanZ,
	resX, resY, resZ, order, outRGB
) {

	const u = ( px - minX ) * invSpanX;
	const v = ( py - minY ) * invSpanY;
	const w = ( pz - minZ ) * invSpanZ;

	const fx = _clamp( u * resX - 0.5, 0.0, resX - 1 );
	const fy = _clamp( v * resY - 0.5, 0.0, resY - 1 );
	const fz = _clamp( w * resZ - 0.5, 0.0, resZ - 1 );

	const x0 = Math.floor( fx );
	const y0 = Math.floor( fy );
	const z0 = Math.floor( fz );
	const x1 = Math.min( x0 + 1, resX - 1 );
	const y1 = Math.min( y0 + 1, resY - 1 );
	const z1 = Math.min( z0 + 1, resZ - 1 );

	const tx = fx - x0;
	const ty = fy - y0;
	const tz = fz - z0;

	const b0 = 1.0;
	const b1 = nyDir;
	const b2 = nzDir;
	const b3 = nxDir;
	const useL2 = order >= 2;
	const b4 = nxDir * nyDir;
	const b5 = nyDir * nzDir;
	const b6 = 3.0 * nzDir * nzDir - 1.0;
	const b7 = nxDir * nzDir;
	const b8 = nxDir * nxDir - nyDir * nyDir;

	const strideY = resX;
	const strideZ = resX * resY;

	let sumR = 0.0, sumG = 0.0, sumB = 0.0, sumW = 0.0;

	for ( let kz = 0; kz < 2; kz ++ ) {

		const iz = kz === 0 ? z0 : z1;
		const wz = kz === 0 ? ( 1.0 - tz ) : tz;
		if ( wz <= 0.0 ) continue;
		const zOff = iz * strideZ;

		for ( let ky = 0; ky < 2; ky ++ ) {

			const iy = ky === 0 ? y0 : y1;
			const wyz = ( ky === 0 ? ( 1.0 - ty ) : ty ) * wz;
			if ( wyz <= 0.0 ) continue;
			const yzOff = zOff + iy * strideY;

			for ( let kx = 0; kx < 2; kx ++ ) {

				const ix = kx === 0 ? x0 : x1;
				const triW = ( kx === 0 ? ( 1.0 - tx ) : tx ) * wyz;
				if ( triW <= 0.0 ) continue;

				const o = ( yzOff + ix ) * PROBES_SH_STRIDE;
				const validity = Math.max( shData[ o + 27 ], 1e-4 );
				const weight = triW * validity;
				sumW += weight;

				let pr = shData[ o ] * b0 + shData[ o + 3 ] * b1 + shData[ o + 6 ] * b2 + shData[ o + 9 ] * b3;
				let pg = shData[ o + 1 ] * b0 + shData[ o + 4 ] * b1 + shData[ o + 7 ] * b2 + shData[ o + 10 ] * b3;
				let pb = shData[ o + 2 ] * b0 + shData[ o + 5 ] * b1 + shData[ o + 8 ] * b2 + shData[ o + 11 ] * b3;

				if ( useL2 ) {

					pr += shData[ o + 12 ] * b4 + shData[ o + 15 ] * b5 + shData[ o + 18 ] * b6 + shData[ o + 21 ] * b7 + shData[ o + 24 ] * b8;
					pg += shData[ o + 13 ] * b4 + shData[ o + 16 ] * b5 + shData[ o + 19 ] * b6 + shData[ o + 22 ] * b7 + shData[ o + 25 ] * b8;
					pb += shData[ o + 14 ] * b4 + shData[ o + 17 ] * b5 + shData[ o + 20 ] * b6 + shData[ o + 23 ] * b7 + shData[ o + 26 ] * b8;

				}

				if ( pr > 0.0 ) sumR += pr * weight;
				if ( pg > 0.0 ) sumG += pg * weight;
				if ( pb > 0.0 ) sumB += pb * weight;

			}

		}

	}

	if ( sumW > 1e-8 ) {

		const invW = 1.0 / sumW;
		outRGB[ 0 ] = Math.max( 0.0, sumR * invW );
		outRGB[ 1 ] = Math.max( 0.0, sumG * invW );
		outRGB[ 2 ] = Math.max( 0.0, sumB * invW );

	} else {

		outRGB[ 0 ] = 0.0;
		outRGB[ 1 ] = 0.0;
		outRGB[ 2 ] = 0.0;

	}

}

/**
 * Pure-JS BVH multi-bounce 3D Irradiance Probe Baker matching `bake_probes()` in `rust/rusty3js-wasm/smp/rays.smp`.
 *
 * @param {Object} params - Flat bake descriptor (matching the Rust/WASM bridge payload).
 * @return {Float32Array} Flat SH output buffer of length `nx * ny * nz * 28`.
 */
function bakeIrradianceProbesJS( params ) {

	const {
		triPositions,
		triColors,
		triEmissives,
		triCount,
		dirLights,
		dirCount,
		pointLights,
		pointCount,
		skyTop,
		skyBottom,
		minX, minY, minZ,
		maxX, maxY, maxZ,
		nx, ny, nz,
		raysPerProbe,
		bounces
	} = params;

	const probeCount = nx * ny * nz;
	const shOut = new Float32Array( probeCount * PROBES_SH_STRIDE );

	if ( probeCount <= 0 || raysPerProbe <= 0 ) return shOut;

	const bvh = triCount > 0
		? new _JSBvh( triPositions, triColors, triEmissives, triCount )
		: new _JSBvh( null, null, null, 0 );

	// Normalize directional lights
	const normDirs = new Float32Array( dirCount * 6 );
	let validDirs = 0;

	for ( let i = 0; i < dirCount; i ++ ) {

		const o = i * 6;
		const dx = dirLights[ o ], dy = dirLights[ o + 1 ], dz = dirLights[ o + 2 ];
		const lenSq = dx * dx + dy * dy + dz * dz;

		if ( lenSq > 1e-12 ) {

			const inv = 1.0 / Math.sqrt( lenSq );
			const d = validDirs * 6;
			normDirs[ d ] = dx * inv;
			normDirs[ d + 1 ] = dy * inv;
			normDirs[ d + 2 ] = dz * inv;
			normDirs[ d + 3 ] = Math.max( 0.0, dirLights[ o + 3 ] );
			normDirs[ d + 4 ] = Math.max( 0.0, dirLights[ o + 4 ] );
			normDirs[ d + 5 ] = Math.max( 0.0, dirLights[ o + 5 ] );
			validDirs ++;

		}

	}

	const skyTR = skyTop ? Math.max( 0.0, skyTop[ 0 ] ) : 0.0;
	const skyTG = skyTop ? Math.max( 0.0, skyTop[ 1 ] ) : 0.0;
	const skyTB = skyTop ? Math.max( 0.0, skyTop[ 2 ] ) : 0.0;
	const skyBR = skyBottom ? Math.max( 0.0, skyBottom[ 0 ] ) : 0.0;
	const skyBG = skyBottom ? Math.max( 0.0, skyBottom[ 1 ] ) : 0.0;
	const skyBB = skyBottom ? Math.max( 0.0, skyBottom[ 2 ] ) : 0.0;

	const spanX = Math.max( maxX - minX, 1e-4 );
	const spanY = Math.max( maxY - minY, 1e-4 );
	const spanZ = Math.max( maxZ - minZ, 1e-4 );
	const invSpanX = 1.0 / spanX;
	const invSpanY = 1.0 / spanY;
	const invSpanZ = 1.0 / spanZ;
	const cellX = spanX / nx;
	const cellY = spanY / ny;
	const cellZ = spanZ / nz;
	const bounceBias = Math.max( Math.min( cellX, cellY, cellZ ) * 0.25, 0.02 );

	// Precompute deterministic Fibonacci sphere rays & Ramamoorthi L2 pre-convolved SH weights
	const rayDirs = new Float32Array( raysPerProbe * 3 );
	const shWeights = new Float32Array( raysPerProbe * 9 );
	const invN = 1.0 / raysPerProbe;

	const k0 = Math.PI * invN;
	const k1 = 2.0 * Math.PI * invN;
	const k2Off = 15.0 * Math.PI * 0.25 * invN;
	const k2Z = 5.0 * Math.PI * 0.0625 * invN;
	const k2XY = 15.0 * Math.PI * 0.0625 * invN;

	for ( let i = 0; i < raysPerProbe; i ++ ) {

		const y = 1.0 - ( 2.0 * i + 1.0 ) * invN;
		const r = Math.sqrt( Math.max( 0.0, 1.0 - y * y ) );
		const theta = GOLDEN_ANGLE * i;
		const x = Math.cos( theta ) * r;
		const z = Math.sin( theta ) * r;

		const d = i * 3;
		rayDirs[ d ] = x;
		rayDirs[ d + 1 ] = y;
		rayDirs[ d + 2 ] = z;

		const w = i * 9;
		shWeights[ w ] = k0;
		shWeights[ w + 1 ] = k1 * y;
		shWeights[ w + 2 ] = k1 * z;
		shWeights[ w + 3 ] = k1 * x;
		shWeights[ w + 4 ] = k2Off * ( x * y );
		shWeights[ w + 5 ] = k2Off * ( y * z );
		shWeights[ w + 6 ] = k2Z * ( 3.0 * z * z - 1.0 );
		shWeights[ w + 7 ] = k2Off * ( x * z );
		shWeights[ w + 8 ] = k2XY * ( x * x - y * y );

	}

	const totalBounces = Math.max( 1, Math.floor( bounces ) );
	const totalRays = probeCount * raysPerProbe;
	const useCache = totalBounces > 1 && totalRays <= MAX_CACHED_RAYS;

	const cacheTri = useCache ? new Int32Array( totalRays ) : null;
	const cachePos = useCache ? new Float32Array( totalRays * 3 ) : null;
	const cacheRad = useCache ? new Float32Array( totalRays * 3 ) : null;

	const hitResult = { triIdx: - 1, t: Infinity };
	const directOut = new Float32Array( 3 );
	const indirectOut = new Float32Array( 3 );

	const shadeDirect = ( hx, hy, hz, ti ) => {

		const to = ti * 3;
		const nrx = bvh.normal[ to ], nry = bvh.normal[ to + 1 ], nrz = bvh.normal[ to + 2 ];
		const sox = hx + nrx * RAY_EPS;
		const soy = hy + nry * RAY_EPS;
		const soz = hz + nrz * RAY_EPS;

		let ir = 0.0, ig = 0.0, ib = 0.0;

		for ( let i = 0; i < validDirs; i ++ ) {

			const o = i * 6;
			const ldx = normDirs[ o ], ldy = normDirs[ o + 1 ], ldz = normDirs[ o + 2 ];
			const ndl = nrx * ldx + nry * ldy + nrz * ldz;

			if ( ndl > 0.0 && ! bvh.traceAny( sox, soy, soz, ldx, ldy, ldz, RAY_EPS, Infinity ) ) {

				ir += normDirs[ o + 3 ] * ndl;
				ig += normDirs[ o + 4 ] * ndl;
				ib += normDirs[ o + 5 ] * ndl;

			}

		}

		for ( let i = 0; i < pointCount; i ++ ) {

			const o = i * 7;
			const lx = pointLights[ o ] - hx;
			const ly = pointLights[ o + 1 ] - hy;
			const lz = pointLights[ o + 2 ] - hz;
			const distSq = lx * lx + ly * ly + lz * lz;
			if ( distSq < 1e-10 ) continue;

			const dist = Math.sqrt( distSq );
			const decayRange = pointLights[ o + 6 ];
			if ( decayRange > 0.0 && dist >= decayRange ) continue;

			const invDist = 1.0 / dist;
			const ldx = lx * invDist, ldy = ly * invDist, ldz = lz * invDist;
			const ndl = nrx * ldx + nry * ldy + nrz * ldz;
			if ( ndl <= 0.0 ) continue;

			const maxT = dist - RAY_EPS * 2.0;
			if ( maxT > RAY_EPS && bvh.traceAny( sox, soy, soz, ldx, ldy, ldz, RAY_EPS, maxT ) ) continue;

			let atten = 1.0 / Math.max( distSq, 0.01 );

			if ( decayRange > 0.0 ) {

				const ratio = dist / decayRange;
				const r2 = ratio * ratio;
				const w = Math.max( 0.0, 1.0 - r2 * r2 );
				atten *= w * w;

			}

			const factor = atten * ndl;
			ir += Math.max( 0.0, pointLights[ o + 3 ] ) * factor;
			ig += Math.max( 0.0, pointLights[ o + 4 ] ) * factor;
			ib += Math.max( 0.0, pointLights[ o + 5 ] ) * factor;

		}

		directOut[ 0 ] = bvh.emissive[ to ] + bvh.albedo[ to ] * INV_PI * ir;
		directOut[ 1 ] = bvh.emissive[ to + 1 ] + bvh.albedo[ to + 1 ] * INV_PI * ig;
		directOut[ 2 ] = bvh.emissive[ to + 2 ] + bvh.albedo[ to + 2 ] * INV_PI * ib;

	};

	const accumSH = ( outOff, wOff, r, g, b ) => {

		for ( let k = 0; k < 9; k ++ ) {

			const wk = shWeights[ wOff + k ];
			const co = outOff + k * 3;
			shOut[ co ] += r * wk;
			shOut[ co + 1 ] += g * wk;
			shOut[ co + 2 ] += b * wk;

		}

	};

	// Pass 1: Direct lighting + sky hemisphere + backface validity
	let cacheIdx = 0;

	for ( let iz = 0; iz < nz; iz ++ ) {

		const pz = minZ + ( iz + 0.5 ) * cellZ;

		for ( let iy = 0; iy < ny; iy ++ ) {

			const py = minY + ( iy + 0.5 ) * cellY;

			for ( let ix = 0; ix < nx; ix ++ ) {

				const px = minX + ( ix + 0.5 ) * cellX;
				const probeIdx = ix + iy * nx + iz * nx * ny;
				const outOff = probeIdx * PROBES_SH_STRIDE;
				let backfaceHits = 0;

				for ( let r = 0; r < raysPerProbe; r ++ ) {

					const dOff = r * 3;
					const dx = rayDirs[ dOff ], dy = rayDirs[ dOff + 1 ], dz = rayDirs[ dOff + 2 ];

					let rr = 0.0, rg = 0.0, rb = 0.0;
					let cTri = - 1;
					let hx = 0.0, hy = 0.0, hz = 0.0;

					if ( bvh.traceClosest( px, py, pz, dx, dy, dz, RAY_EPS, Infinity, hitResult ) ) {

						const ti = hitResult.triIdx;
						const to = ti * 3;
						const dDotN = dx * bvh.normal[ to ] + dy * bvh.normal[ to + 1 ] + dz * bvh.normal[ to + 2 ];

						if ( dDotN > 0.0 ) {

							backfaceHits ++;
							cTri = - 2;

						} else {

							const t = hitResult.t;
							hx = px + dx * t;
							hy = py + dy * t;
							hz = pz + dz * t;
							shadeDirect( hx, hy, hz, ti );
							rr = directOut[ 0 ];
							rg = directOut[ 1 ];
							rb = directOut[ 2 ];
							cTri = ti;

						}

					} else {

						const skyT = _clamp( dy * 0.5 + 0.5, 0.0, 1.0 );
						rr = skyBR + ( skyTR - skyBR ) * skyT;
						rg = skyBG + ( skyTG - skyBG ) * skyT;
						rb = skyBB + ( skyTB - skyBB ) * skyT;

					}

					accumSH( outOff, r * 9, rr, rg, rb );

					if ( useCache ) {

						cacheTri[ cacheIdx ] = cTri;
						const cp = cacheIdx * 3;
						cachePos[ cp ] = hx;
						cachePos[ cp + 1 ] = hy;
						cachePos[ cp + 2 ] = hz;
						cacheRad[ cp ] = rr;
						cacheRad[ cp + 1 ] = rg;
						cacheRad[ cp + 2 ] = rb;
						cacheIdx ++;

					}

				}

				const backfaceRatio = backfaceHits * invN;
				let validity = 1.0;

				if ( backfaceRatio >= 0.50 ) {

					validity = 0.0;

				} else if ( backfaceRatio > 0.15 ) {

					validity = 1.0 - ( backfaceRatio - 0.15 ) / 0.35;

				}

				shOut[ outOff + 27 ] = validity;

			}

		}

	}

	// Passes 2..=totalBounces: Diffuse multi-bounce feedback via probe-grid SH
	if ( totalBounces > 1 && bvh.count > 0 ) {

		const shPrev = new Float32Array( probeCount * PROBES_SH_STRIDE );

		for ( let bounce = 1; bounce < totalBounces; bounce ++ ) {

			shPrev.set( shOut );

			for ( let iz = 0; iz < nz; iz ++ ) {

				const pz = minZ + ( iz + 0.5 ) * cellZ;

				for ( let iy = 0; iy < ny; iy ++ ) {

					const py = minY + ( iy + 0.5 ) * cellY;

					for ( let ix = 0; ix < nx; ix ++ ) {

						const px = minX + ( ix + 0.5 ) * cellX;
						const probeIdx = ix + iy * nx + iz * nx * ny;
						const outOff = probeIdx * PROBES_SH_STRIDE;

						for ( let k = 0; k < 27; k ++ ) shOut[ outOff + k ] = 0.0;

						if ( useCache ) {

							const rayBase = probeIdx * raysPerProbe;

							for ( let r = 0; r < raysPerProbe; r ++ ) {

								const ci = rayBase + r;
								const cTri = cacheTri[ ci ];
								const cp = ci * 3;
								let rr = cacheRad[ cp ];
								let rg = cacheRad[ cp + 1 ];
								let rb = cacheRad[ cp + 2 ];

								if ( cTri >= 0 ) {

									const to = cTri * 3;
									const nrx = bvh.normal[ to ], nry = bvh.normal[ to + 1 ], nrz = bvh.normal[ to + 2 ];
									_sampleSHGrid(
										shPrev,
										cachePos[ cp ] + nrx * bounceBias,
										cachePos[ cp + 1 ] + nry * bounceBias,
										cachePos[ cp + 2 ] + nrz * bounceBias,
										nrx, nry, nrz,
										minX, minY, minZ, invSpanX, invSpanY, invSpanZ,
										nx, ny, nz, 2, indirectOut
									);
									rr += bvh.albedo[ to ] * INV_PI * indirectOut[ 0 ];
									rg += bvh.albedo[ to + 1 ] * INV_PI * indirectOut[ 1 ];
									rb += bvh.albedo[ to + 2 ] * INV_PI * indirectOut[ 2 ];

								}

								accumSH( outOff, r * 9, rr, rg, rb );

							}

						} else {

							for ( let r = 0; r < raysPerProbe; r ++ ) {

								const dOff = r * 3;
								const dx = rayDirs[ dOff ], dy = rayDirs[ dOff + 1 ], dz = rayDirs[ dOff + 2 ];
								let rr = 0.0, rg = 0.0, rb = 0.0;

								if ( bvh.traceClosest( px, py, pz, dx, dy, dz, RAY_EPS, Infinity, hitResult ) ) {

									const ti = hitResult.triIdx;
									const to = ti * 3;
									const nrx = bvh.normal[ to ], nry = bvh.normal[ to + 1 ], nrz = bvh.normal[ to + 2 ];

									if ( dx * nrx + dy * nry + dz * nrz <= 0.0 ) {

										const t = hitResult.t;
										const hx = px + dx * t;
										const hy = py + dy * t;
										const hz = pz + dz * t;
										shadeDirect( hx, hy, hz, ti );
										_sampleSHGrid(
											shPrev,
											hx + nrx * bounceBias,
											hy + nry * bounceBias,
											hz + nrz * bounceBias,
											nrx, nry, nrz,
											minX, minY, minZ, invSpanX, invSpanY, invSpanZ,
											nx, ny, nz, 2, indirectOut
										);
										rr = directOut[ 0 ] + bvh.albedo[ to ] * INV_PI * indirectOut[ 0 ];
										rg = directOut[ 1 ] + bvh.albedo[ to + 1 ] * INV_PI * indirectOut[ 1 ];
										rb = directOut[ 2 ] + bvh.albedo[ to + 2 ] * INV_PI * indirectOut[ 2 ];

									}

								} else {

									const skyT = _clamp( dy * 0.5 + 0.5, 0.0, 1.0 );
									rr = skyBR + ( skyTR - skyBR ) * skyT;
									rg = skyBG + ( skyTG - skyBG ) * skyT;
									rb = skyBB + ( skyTB - skyBB ) * skyT;

								}

								accumSH( outOff, r * 9, rr, rg, rb );

							}

						}

					}

				}

			}

		}

	}

	return shOut;

}

/**
 * 3D Bounce-Light Irradiance Probe Volume (DDGI / Blender EEVEE Next style).
 *
 * Stores a 3D grid of pre-convolved L2 Spherical Harmonics probes over a world-space `Box3`,
 * bakes 1-to-N diffuse bounce lighting directly from any Three.js `Scene` (accelerated via
 * Rust/WASM when bridged, or pure-JS BVH fallback), and packs directional L1 SH bands into
 * three hardware-trilinearly filtered RGBA `Data3DTexture`s (`texR`, `texG`, `texB`).
 */
class IrradianceProbeVolume {

	/**
	 * Constructs a new 3D Irradiance Probe Volume.
	 *
	 * @param {Object} [options={}] - Probe volume configuration.
	 * @param {(Box3|{min:any,max:any})} [options.bounds] - World-space axis-aligned bounding box.
	 * @param {(Array<number>|Vector3|{x:number,y:number,z:number})} [options.resolution=[6,4,6]] - Probe counts along `[ nx, ny, nz ]`.
	 * @param {number} [options.intensity=1.0] - Global bounce irradiance multiplier.
	 * @param {number} [options.normalBias=0.15] - DDGI-style normal offset preventing light leaks through thin walls.
	 * @param {number} [options.borderFade=0.1] - Normalized volume-edge smoothstep feather margin.
	 * @param {number} [options.textureType=HalfFloatType] - GPU 3D texture data type (`HalfFloatType` for universal WebGPU hardware trilinear filtering, or `FloatType`).
	 */
	constructor( options = {} ) {

		this.isIrradianceProbeVolume = true;

		this.bounds = _resolveBounds( options.bounds );
		this.resolution = _resolveResolution( options.resolution !== undefined ? options.resolution : [ 6, 4, 6 ] );
		this.intensity = typeof options.intensity === 'number' ? options.intensity : 1.0;
		this.normalBias = typeof options.normalBias === 'number' ? options.normalBias : 0.15;
		this.borderFade = typeof options.borderFade === 'number' ? Math.max( 0.0, options.borderFade ) : 0.1;
		this.textureType = options.textureType === FloatType ? FloatType : HalfFloatType;

		const count = this.resolution[ 0 ] * this.resolution[ 1 ] * this.resolution[ 2 ];
		this.shData = new Float32Array( count * PROBES_SH_STRIDE );

		// Initialize validity to 1.0 for clean unbaked probes
		for ( let i = 0; i < count; i ++ ) {

			this.shData[ i * PROBES_SH_STRIDE + 27 ] = 1.0;

		}

		this.texR = null;
		this.texG = null;
		this.texB = null;
		this.lastBakeStats = null;

		this._allocateTextures();
		this.uploadTextures( false );

	}

	/**
	 * Total number of probes in the 3D volume (`nx * ny * nz`).
	 *
	 * @type {number}
	 * @readonly
	 */
	get probeCount() {

		return this.resolution[ 0 ] * this.resolution[ 1 ] * this.resolution[ 2 ];

	}

	/**
	 * Convenience accessor returning the 3 packed L1 SH `Data3DTexture`s.
	 *
	 * @type {{r:Data3DTexture,g:Data3DTexture,b:Data3DTexture}}
	 * @readonly
	 */
	get textures() {

		return { r: this.texR, g: this.texG, b: this.texB };

	}

	/**
	 * Allocates the three RGBA `Data3DTexture`s (`texR`, `texG`, `texB`) matching `resolution`.
	 *
	 * @private
	 */
	_allocateTextures() {

		const [ nx, ny, nz ] = this.resolution;
		const texels = nx * ny * nz * 4;
		const useFloat = this.textureType === FloatType;

		const makeTex = ( name ) => {

			const data = useFloat ? new Float32Array( texels ) : new Uint16Array( texels );
			const tex = new Data3DTexture( data, nx, ny, nz );
			tex.name = name;
			tex.format = RGBAFormat;
			tex.type = this.textureType;
			tex.minFilter = LinearFilter;
			tex.magFilter = LinearFilter;
			tex.wrapS = ClampToEdgeWrapping;
			tex.wrapT = ClampToEdgeWrapping;
			tex.wrapR = ClampToEdgeWrapping;
			tex.generateMipmaps = false;
			tex.flipY = false;
			tex.needsUpdate = true;
			return tex;

		};

		if ( this.texR ) this.texR.dispose();
		if ( this.texG ) this.texG.dispose();
		if ( this.texB ) this.texB.dispose();

		this.texR = makeTex( 'IrradianceProbeVolume_SH_R' );
		this.texG = makeTex( 'IrradianceProbeVolume_SH_G' );
		this.texB = makeTex( 'IrradianceProbeVolume_SH_B' );

	}

	/**
	 * Returns the flat probe index for grid coordinates `( ix, iy, iz )`.
	 * Matches 3D texture storage order (`ix + iy * nx + iz * nx * ny`).
	 *
	 * @param {number} ix - Grid X index (`0 .. nx - 1`).
	 * @param {number} iy - Grid Y index (`0 .. ny - 1`).
	 * @param {number} iz - Grid Z index (`0 .. nz - 1`).
	 * @return {number} Flat probe index.
	 */
	getProbeIndex( ix, iy, iz ) {

		const [ nx, ny ] = this.resolution;
		return ix + iy * nx + iz * nx * ny;

	}

	/**
	 * Computes the world-space cell-center position of probe `( ix, iy, iz )`.
	 *
	 * @param {number} ix - Grid X index.
	 * @param {number} iy - Grid Y index.
	 * @param {number} iz - Grid Z index.
	 * @param {Vector3} [target=new Vector3()] - Destination vector.
	 * @return {Vector3} World-space probe position.
	 */
	getProbePosition( ix, iy, iz, target = new Vector3() ) {

		const [ nx, ny, nz ] = this.resolution;
		const min = this.bounds.min;
		const max = this.bounds.max;
		const ux = ( ix + 0.5 ) / nx;
		const uy = ( iy + 0.5 ) / ny;
		const uz = ( iz + 0.5 ) / nz;
		return target.set(
			min.x + ux * ( max.x - min.x ),
			min.y + uy * ( max.y - min.y ),
			min.z + uz * ( max.z - min.z )
		);

	}

	/**
	 * Returns a 28-float view (`[C0..C8 (27), validity (1)]`) for probe `( ix, iy, iz )`.
	 *
	 * @param {number} ix - Grid X index.
	 * @param {number} iy - Grid Y index.
	 * @param {number} iz - Grid Z index.
	 * @return {Float32Array} 28-element subarray into `this.shData`.
	 */
	getProbeSH( ix, iy, iz ) {

		const off = this.getProbeIndex( ix, iy, iz ) * PROBES_SH_STRIDE;
		return this.shData.subarray( off, off + PROBES_SH_STRIDE );

	}

	/**
	 * Returns the backface validity weight `[ 0, 1 ]` for probe `( ix, iy, iz )`.
	 *
	 * @param {number} ix - Grid X index.
	 * @param {number} iy - Grid Y index.
	 * @param {number} iz - Grid Z index.
	 * @return {number} Validity weight in `[ 0, 1 ]`.
	 */
	getProbeValidity( ix, iy, iz ) {

		return this.shData[ this.getProbeIndex( ix, iy, iz ) * PROBES_SH_STRIDE + 27 ];

	}

	/**
	 * Fits `this.bounds` around all visible bakeable meshes in `scene`.
	 *
	 * @param {Object3D} scene - Three.js `Scene` or `Object3D`.
	 * @param {number} [padding=0.15] - Uniform world-space margin added to all sides.
	 * @return {Box3} Updated volume bounding box.
	 */
	setBoundsFromScene( scene, padding = 0.15 ) {

		if ( scene && typeof scene.updateMatrixWorld === 'function' ) {

			scene.updateMatrixWorld( true );

		}

		const fitBox = new Box3();

		if ( scene && typeof scene.traverse === 'function' ) {

			scene.traverse( ( obj ) => {

				if ( obj.visible === false || obj.isMesh !== true ) return;
				if ( obj.userData && ( obj.userData.excludeFromProbeBake === true || obj.userData.isIrradianceProbeDebugHelper === true ) ) return;

				_boxTmp.setFromObject( obj );

				if ( ! _boxTmp.isEmpty() ) {

					fitBox.union( _boxTmp );

				}

			} );

		}

		if ( ! fitBox.isEmpty() ) {

			fitBox.expandByScalar( padding );
			this.bounds.copy( fitBox );

		}

		return this.bounds;

	}

	/**
	 * Packs `this.shData` L1 Spherical Harmonics coefficients into the three GPU `Data3DTexture`s
	 * (`texR`, `texG`, `texB`). Each texel stores `( L0, L1y, L1z, L1x )` so a single hardware
	 * trilinear fetch per RGB channel reconstructs directional irradiance in WGSL.
	 *
	 * When `dilateInvalidProbes` is `true`, probes trapped inside solid geometry (`validity < 0.5`)
	 * inherit smooth irradiance from their nearest valid 26-connected neighbors so hardware
	 * trilinear interpolation never introduces dark wall leaks.
	 *
	 * @param {boolean} [dilateInvalidProbes=true] - Whether to inpaint invalid/occluded probes for GPU textures.
	 */
	uploadTextures( dilateInvalidProbes = true ) {

		const [ nx, ny, nz ] = this.resolution;
		const count = nx * ny * nz;
		const strideY = nx;
		const strideZ = nx * ny;

		// Work buffer holding L1 SH (12 floats per probe) + effective validity (1 float)
		const l1Buf = new Float32Array( count * 12 );
		const valBuf = new Float32Array( count );

		for ( let i = 0; i < count; i ++ ) {

			const so = i * PROBES_SH_STRIDE;
			const lo = i * 12;

			for ( let k = 0; k < 12; k ++ ) {

				l1Buf[ lo + k ] = this.shData[ so + k ];

			}

			valBuf[ i ] = this.shData[ so + 27 ];

		}

		if ( dilateInvalidProbes && count > 1 ) {

			const nextL1 = new Float32Array( l1Buf.length );
			const nextVal = new Float32Array( valBuf.length );

			for ( let pass = 0; pass < 2; pass ++ ) {

				nextL1.set( l1Buf );
				nextVal.set( valBuf );
				let anyInvalid = false;

				for ( let iz = 0; iz < nz; iz ++ ) {

					for ( let iy = 0; iy < ny; iy ++ ) {

						for ( let ix = 0; ix < nx; ix ++ ) {

							const idx = ix + iy * strideY + iz * strideZ;
							const curVal = valBuf[ idx ];
							if ( curVal >= 0.5 ) continue;

							anyInvalid = true;
							let wSum = 0.0;
							const lo = idx * 12;
							let r0 = 0, g0 = 0, b0 = 0;
							let r1 = 0, g1 = 0, b1 = 0;
							let r2 = 0, g2 = 0, b2 = 0;
							let r3 = 0, g3 = 0, b3 = 0;

							for ( let dz = - 1; dz <= 1; dz ++ ) {

								const nzI = iz + dz;
								if ( nzI < 0 || nzI >= nz ) continue;

								for ( let dy = - 1; dy <= 1; dy ++ ) {

									const nyI = iy + dy;
									if ( nyI < 0 || nyI >= ny ) continue;

									for ( let dx = - 1; dx <= 1; dx ++ ) {

										if ( dx === 0 && dy === 0 && dz === 0 ) continue;
										const nxI = ix + dx;
										if ( nxI < 0 || nxI >= nx ) continue;

										const nIdx = nxI + nyI * strideY + nzI * strideZ;
										const nv = valBuf[ nIdx ];
										if ( nv < 0.25 ) continue;

										const distW = 1.0 / Math.sqrt( dx * dx + dy * dy + dz * dz );
										const w = nv * distW;
										const nlo = nIdx * 12;
										wSum += w;
										r0 += l1Buf[ nlo ] * w;
										g0 += l1Buf[ nlo + 1 ] * w;
										b0 += l1Buf[ nlo + 2 ] * w;
										r1 += l1Buf[ nlo + 3 ] * w;
										g1 += l1Buf[ nlo + 4 ] * w;
										b1 += l1Buf[ nlo + 5 ] * w;
										r2 += l1Buf[ nlo + 6 ] * w;
										g2 += l1Buf[ nlo + 7 ] * w;
										b2 += l1Buf[ nlo + 8 ] * w;
										r3 += l1Buf[ nlo + 9 ] * w;
										g3 += l1Buf[ nlo + 10 ] * w;
										b3 += l1Buf[ nlo + 11 ] * w;

									}

								}

							}

							if ( wSum > 1e-6 ) {

								const invW = 1.0 / wSum;
								const blend = _clamp( 1.0 - curVal * 2.0, 0.0, 1.0 );
								const keep = 1.0 - blend;
								nextL1[ lo ] = l1Buf[ lo ] * keep + r0 * invW * blend;
								nextL1[ lo + 1 ] = l1Buf[ lo + 1 ] * keep + g0 * invW * blend;
								nextL1[ lo + 2 ] = l1Buf[ lo + 2 ] * keep + b0 * invW * blend;
								nextL1[ lo + 3 ] = l1Buf[ lo + 3 ] * keep + r1 * invW * blend;
								nextL1[ lo + 4 ] = l1Buf[ lo + 4 ] * keep + g1 * invW * blend;
								nextL1[ lo + 5 ] = l1Buf[ lo + 5 ] * keep + b1 * invW * blend;
								nextL1[ lo + 6 ] = l1Buf[ lo + 6 ] * keep + r2 * invW * blend;
								nextL1[ lo + 7 ] = l1Buf[ lo + 7 ] * keep + g2 * invW * blend;
								nextL1[ lo + 8 ] = l1Buf[ lo + 8 ] * keep + b2 * invW * blend;
								nextL1[ lo + 9 ] = l1Buf[ lo + 9 ] * keep + r3 * invW * blend;
								nextL1[ lo + 10 ] = l1Buf[ lo + 10 ] * keep + g3 * invW * blend;
								nextL1[ lo + 11 ] = l1Buf[ lo + 11 ] * keep + b3 * invW * blend;
								nextVal[ idx ] = Math.max( curVal, 0.5 );

							}

						}

					}

				}

				l1Buf.set( nextL1 );
				valBuf.set( nextVal );
				if ( ! anyInvalid ) break;

			}

		}

		const dataR = this.texR.image.data;
		const dataG = this.texG.image.data;
		const dataB = this.texB.image.data;
		const useFloat = this.textureType === FloatType;

		for ( let i = 0; i < count; i ++ ) {

			const lo = i * 12;
			const to = i * 4;

			// Pack [L0, L1y, L1z, L1x] for each color channel
			const r0 = l1Buf[ lo ], r1 = l1Buf[ lo + 3 ], r2 = l1Buf[ lo + 6 ], r3 = l1Buf[ lo + 9 ];
			const g0 = l1Buf[ lo + 1 ], g1 = l1Buf[ lo + 4 ], g2 = l1Buf[ lo + 7 ], g3 = l1Buf[ lo + 10 ];
			const b0 = l1Buf[ lo + 2 ], b1 = l1Buf[ lo + 5 ], b2 = l1Buf[ lo + 8 ], b3 = l1Buf[ lo + 11 ];

			if ( useFloat ) {

				dataR[ to ] = r0; dataR[ to + 1 ] = r1; dataR[ to + 2 ] = r2; dataR[ to + 3 ] = r3;
				dataG[ to ] = g0; dataG[ to + 1 ] = g1; dataG[ to + 2 ] = g2; dataG[ to + 3 ] = g3;
				dataB[ to ] = b0; dataB[ to + 1 ] = b1; dataB[ to + 2 ] = b2; dataB[ to + 3 ] = b3;

			} else {

				dataR[ to ] = DataUtils.toHalfFloat( _clamp( r0, - HALF_FLOAT_MAX, HALF_FLOAT_MAX ) );
				dataR[ to + 1 ] = DataUtils.toHalfFloat( _clamp( r1, - HALF_FLOAT_MAX, HALF_FLOAT_MAX ) );
				dataR[ to + 2 ] = DataUtils.toHalfFloat( _clamp( r2, - HALF_FLOAT_MAX, HALF_FLOAT_MAX ) );
				dataR[ to + 3 ] = DataUtils.toHalfFloat( _clamp( r3, - HALF_FLOAT_MAX, HALF_FLOAT_MAX ) );

				dataG[ to ] = DataUtils.toHalfFloat( _clamp( g0, - HALF_FLOAT_MAX, HALF_FLOAT_MAX ) );
				dataG[ to + 1 ] = DataUtils.toHalfFloat( _clamp( g1, - HALF_FLOAT_MAX, HALF_FLOAT_MAX ) );
				dataG[ to + 2 ] = DataUtils.toHalfFloat( _clamp( g2, - HALF_FLOAT_MAX, HALF_FLOAT_MAX ) );
				dataG[ to + 3 ] = DataUtils.toHalfFloat( _clamp( g3, - HALF_FLOAT_MAX, HALF_FLOAT_MAX ) );

				dataB[ to ] = DataUtils.toHalfFloat( _clamp( b0, - HALF_FLOAT_MAX, HALF_FLOAT_MAX ) );
				dataB[ to + 1 ] = DataUtils.toHalfFloat( _clamp( b1, - HALF_FLOAT_MAX, HALF_FLOAT_MAX ) );
				dataB[ to + 2 ] = DataUtils.toHalfFloat( _clamp( b2, - HALF_FLOAT_MAX, HALF_FLOAT_MAX ) );
				dataB[ to + 3 ] = DataUtils.toHalfFloat( _clamp( b3, - HALF_FLOAT_MAX, HALF_FLOAT_MAX ) );

			}

		}

		this.texR.needsUpdate = true;
		this.texG.needsUpdate = true;
		this.texB.needsUpdate = true;

	}

	/**
	 * Bakes multi-bounce 3D Spherical Harmonics irradiance probes directly from a Three.js `Scene`
	 * and uploads the resulting L1 directional SH coefficients into `texR`, `texG`, and `texB`.
	 *
	 * @param {Object3D} scene - Three.js `Scene` or root `Object3D`.
	 * @param {Object} [options={}] - Bake configuration.
	 * @param {number} [options.raysPerProbe=64] - Number of deterministic Fibonacci sphere rays per probe.
	 * @param {number} [options.bounces=2] - Number of diffuse bounce passes (`1` = direct bounce, `2` = 2nd-bounce probe-grid feedback).
	 * @param {any} [options.skyTopColor=null] - Optional sky zenith linear/sRGB color override.
	 * @param {any} [options.skyBottomColor=null] - Optional ground nadir linear/sRGB color override.
	 * @param {number} [options.maxTriangles=1000000] - Maximum number of triangles. Above it, triangles are left out evenly, which lets light through surfaces.
	 * @param {boolean} [options.autoFitBounds=false] - Whether to automatically fit `this.bounds` from `scene` before baking.
	 * @param {boolean} [options.useWasm=true] - Allow Rust/WASM dispatch when a bridge is registered via `setProbesWasmBridge`.
	 * @param {boolean} [options.dilateInvalidProbes=true] - Inpaint occluded/inside-wall probes from valid neighbors when packing GPU textures.
	 * @return {{backend:string,probeCount:number,triangleCount:number,dirLightCount:number,pointLightCount:number,raysPerProbe:number,bounces:number,elapsedMs:number,validProbes:number,occludedProbes:number}} Diagnostic bake statistics.
	 */
	bakeFromScene( scene, options = {} ) {

		const t0 = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();

		if ( options.autoFitBounds === true ) {

			this.setBoundsFromScene( scene, options.boundsPadding !== undefined ? options.boundsPadding : 0.15 );

		}

		const raysPerProbe = Math.max( 8, Math.floor( options.raysPerProbe !== undefined ? options.raysPerProbe : 64 ) );
		const bounces = Math.max( 1, Math.floor( options.bounces !== undefined ? options.bounces : 2 ) );
		const extracted = extractSceneForProbeBake( scene, options );

		const [ nx, ny, nz ] = this.resolution;
		const min = this.bounds.min;
		const max = this.bounds.max;
		const expectedLen = nx * ny * nz * PROBES_SH_STRIDE;

		const bakeParams = {
			triPositions: extracted.triPositions,
			triColors: extracted.triColors,
			triEmissives: extracted.triEmissives,
			triCount: extracted.triCount,
			dirLights: extracted.dirLights,
			dirCount: extracted.dirCount,
			pointLights: extracted.pointLights,
			pointCount: extracted.pointCount,
			skyTop: extracted.skyTop,
			skyBottom: extracted.skyBottom,
			minX: min.x,
			minY: min.y,
			minZ: min.z,
			maxX: max.x,
			maxY: max.y,
			maxZ: max.z,
			nx,
			ny,
			nz,
			raysPerProbe,
			bounces
		};

		let backend = 'js';
		let baked = null;

		if ( options.useWasm !== false && _wasmBridge !== null ) {

			const bridgeFn = typeof _wasmBridge === 'function'
				? _wasmBridge
				: ( typeof _wasmBridge.bakeIrradianceProbesSH === 'function' ? _wasmBridge.bakeIrradianceProbesSH : null );

			if ( bridgeFn !== null ) {

				const candidate = bridgeFn( bakeParams );

				if ( candidate instanceof Float32Array && candidate.length === expectedLen ) {

					baked = candidate;
					backend = 'wasm';

				}

			}

		}

		if ( baked === null ) {

			baked = bakeIrradianceProbesJS( bakeParams );

		}

		this.shData.set( baked );
		this.uploadTextures( options.dilateInvalidProbes !== false );

		let validProbes = 0;
		let occludedProbes = 0;
		const totalProbes = nx * ny * nz;

		for ( let i = 0; i < totalProbes; i ++ ) {

			if ( this.shData[ i * PROBES_SH_STRIDE + 27 ] >= 0.5 ) {

				validProbes ++;

			} else {

				occludedProbes ++;

			}

		}

		const t1 = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();

		this.lastBakeStats = {
			backend,
			probeCount: totalProbes,
			triangleCount: extracted.triCount,
			dirLightCount: extracted.dirCount,
			pointLightCount: extracted.pointCount,
			raysPerProbe,
			bounces,
			elapsedMs: Math.max( 0, t1 - t0 ),
			validProbes,
			occludedProbes
		};

		return this.lastBakeStats;

	}

	/**
	 * Evaluates exact validity-weighted trilinear L2 (or L1) Spherical Harmonics irradiance on CPU
	 * at the given world-space position and surface normal.
	 *
	 * @param {Vector3} worldPos - World-space sample position.
	 * @param {Vector3} worldNormal - World-space surface normal (normalized internally).
	 * @param {(Color|Vector3)} [targetColor=new Color()] - Destination `Color` or `Vector3` receiving linear RGB irradiance.
	 * @param {Object} [options={}] - Sampling options.
	 * @param {number} [options.order=2] - SH evaluation order (`2` = full L2 SH, `1` = L1 subset matching GPU textures).
	 * @param {boolean} [options.useNormalBias=true] - Whether to apply DDGI `normalBias` offset.
	 * @param {boolean} [options.applyBorderFade=true] - Whether to apply smooth volume-edge border feathering outside `bounds`.
	 * @return {(Color|Vector3)} Populated `targetColor` with linear RGB irradiance.
	 */
	sampleCPU( worldPos, worldNormal, targetColor = new Color(), options = {} ) {

		const order = options.order !== undefined ? options.order : 2;
		const useNormalBias = options.useNormalBias !== false;
		const applyBorderFade = options.applyBorderFade !== false;

		let nxDir = worldNormal.x;
		let nyDir = worldNormal.y;
		let nzDir = worldNormal.z;
		const nLenSq = nxDir * nxDir + nyDir * nyDir + nzDir * nzDir;

		if ( nLenSq > 1e-10 ) {

			const invLen = 1.0 / Math.sqrt( nLenSq );
			nxDir *= invLen;
			nyDir *= invLen;
			nzDir *= invLen;

		} else {

			nxDir = 0.0;
			nyDir = 1.0;
			nzDir = 0.0;

		}

		const bias = useNormalBias ? this.normalBias : 0.0;
		const px = worldPos.x + nxDir * bias;
		const py = worldPos.y + nyDir * bias;
		const pz = worldPos.z + nzDir * bias;

		const min = this.bounds.min;
		const max = this.bounds.max;
		const spanX = Math.max( max.x - min.x, 1e-4 );
		const spanY = Math.max( max.y - min.y, 1e-4 );
		const spanZ = Math.max( max.z - min.z, 1e-4 );
		const invSpanX = 1.0 / spanX;
		const invSpanY = 1.0 / spanY;
		const invSpanZ = 1.0 / spanZ;

		let borderWeight = 1.0;

		if ( applyBorderFade ) {

			const u = ( px - min.x ) * invSpanX;
			const v = ( py - min.y ) * invSpanY;
			const w = ( pz - min.z ) * invSpanZ;
			const ex = Math.min( u, 1.0 - u );
			const ey = Math.min( v, 1.0 - v );
			const ez = Math.min( w, 1.0 - w );
			const minEdge = Math.min( ex, ey, ez );
			const fade = Math.max( this.borderFade, 1e-4 );
			borderWeight = _smoothstep( - fade, 0.0, minEdge );

		}

		const rgb = new Float32Array( 3 );
		const [ resX, resY, resZ ] = this.resolution;

		_sampleSHGrid(
			this.shData,
			px, py, pz,
			nxDir, nyDir, nzDir,
			min.x, min.y, min.z,
			invSpanX, invSpanY, invSpanZ,
			resX, resY, resZ,
			order,
			rgb
		);

		const scale = this.intensity * borderWeight;
		const r = Math.max( 0.0, rgb[ 0 ] * scale );
		const g = Math.max( 0.0, rgb[ 1 ] * scale );
		const b = Math.max( 0.0, rgb[ 2 ] * scale );

		if ( targetColor.isColor === true ) {

			targetColor.setRGB( r, g, b );

		} else if ( targetColor.isVector3 === true ) {

			targetColor.set( r, g, b );

		} else {

			targetColor.r = r;
			targetColor.g = g;
			targetColor.b = b;

		}

		return targetColor;

	}

	/**
	 * Evaluates a single probe `( ix, iy, iz )` directly for `worldNormal` without trilinear blending.
	 *
	 * @param {number} ix - Grid X index.
	 * @param {number} iy - Grid Y index.
	 * @param {number} iz - Grid Z index.
	 * @param {Vector3} worldNormal - Surface normal.
	 * @param {(Color|Vector3)} [targetColor=new Color()] - Destination color or vector.
	 * @param {Object} [options={}] - Options (`{ order = 2 }`).
	 * @return {(Color|Vector3)} Linear RGB irradiance at the probe.
	 */
	sampleProbeAt( ix, iy, iz, worldNormal, targetColor = new Color(), options = {} ) {

		const order = options.order !== undefined ? options.order : 2;
		const o = this.getProbeIndex( ix, iy, iz ) * PROBES_SH_STRIDE;

		let nxDir = worldNormal.x, nyDir = worldNormal.y, nzDir = worldNormal.z;
		const nLenSq = nxDir * nxDir + nyDir * nyDir + nzDir * nzDir;

		if ( nLenSq > 1e-10 ) {

			const inv = 1.0 / Math.sqrt( nLenSq );
			nxDir *= inv; nyDir *= inv; nzDir *= inv;

		} else {

			nxDir = 0.0; nyDir = 1.0; nzDir = 0.0;

		}

		const s = this.shData;
		let r = s[ o ] + s[ o + 3 ] * nyDir + s[ o + 6 ] * nzDir + s[ o + 9 ] * nxDir;
		let g = s[ o + 1 ] + s[ o + 4 ] * nyDir + s[ o + 7 ] * nzDir + s[ o + 10 ] * nxDir;
		let b = s[ o + 2 ] + s[ o + 5 ] * nyDir + s[ o + 8 ] * nzDir + s[ o + 11 ] * nxDir;

		if ( order >= 2 ) {

			const xy = nxDir * nyDir;
			const yz = nyDir * nzDir;
			const zz = 3.0 * nzDir * nzDir - 1.0;
			const xz = nxDir * nzDir;
			const x2y2 = nxDir * nxDir - nyDir * nyDir;

			r += s[ o + 12 ] * xy + s[ o + 15 ] * yz + s[ o + 18 ] * zz + s[ o + 21 ] * xz + s[ o + 24 ] * x2y2;
			g += s[ o + 13 ] * xy + s[ o + 16 ] * yz + s[ o + 19 ] * zz + s[ o + 22 ] * xz + s[ o + 25 ] * x2y2;
			b += s[ o + 14 ] * xy + s[ o + 17 ] * yz + s[ o + 20 ] * zz + s[ o + 23 ] * xz + s[ o + 26 ] * x2y2;

		}

		r = Math.max( 0.0, r * this.intensity );
		g = Math.max( 0.0, g * this.intensity );
		b = Math.max( 0.0, b * this.intensity );

		if ( targetColor.isColor === true ) {

			targetColor.setRGB( r, g, b );

		} else {

			targetColor.set( r, g, b );

		}

		return targetColor;

	}

	/**
	 * Creates an `InstancedMesh` of probe spheres colored by each probe's baked ambient
	 * irradiance so artists can inspect the 3D bounce-light grid in-viewport.
	 *
	 * The returned helper is automatically tagged with `userData.excludeFromProbeBake = true`
	 * so re-baking the scene ignores the debug spheres, and exposes `updateFromVolume()`.
	 *
	 * @param {Object} [options={}] - Debug helper appearance options.
	 * @param {number} [options.radius=0.14] - Probe sphere radius in world units.
	 * @param {number} [options.exposure=1.0] - Display exposure multiplier for sphere visualization.
	 * @param {number} [options.segments=12] - Sphere tessellation width segments.
	 * @return {InstancedMesh} Instanced probe visualization mesh.
	 */
	createDebugHelper( options = {} ) {

		const radius = typeof options.radius === 'number' ? Math.max( 0.01, options.radius ) : 0.14;
		const exposure = typeof options.exposure === 'number' ? Math.max( 0.0, options.exposure ) : 1.0;
		const segments = Math.max( 6, Math.floor( options.segments !== undefined ? options.segments : 12 ) );

		const geometry = new SphereGeometry( radius, segments, Math.max( 4, Math.floor( segments * 0.67 ) ) );
		const material = new MeshBasicMaterial( { color: 0xffffff, toneMapped: false } );
		const mesh = new InstancedMesh( geometry, material, this.probeCount );
		mesh.name = 'IrradianceProbeVolumeDebugHelper';
		mesh.castShadow = false;
		mesh.receiveShadow = false;
		mesh.userData.isIrradianceProbeDebugHelper = true;
		mesh.userData.excludeFromProbeBake = true;

		const volume = this;
		const mat4 = new Matrix4();
		const pos = new Vector3();
		const col = new Color();

		const updateFromVolume = () => {

			const [ nx, ny, nz ] = volume.resolution;
			let idx = 0;

			for ( let iz = 0; iz < nz; iz ++ ) {

				for ( let iy = 0; iy < ny; iy ++ ) {

					for ( let ix = 0; ix < nx; ix ++ ) {

						volume.getProbePosition( ix, iy, iz, pos );
						const off = idx * PROBES_SH_STRIDE;
						const validity = volume.shData[ off + 27 ];

						// Shrink occluded/inside-wall probes slightly so artists can distinguish them visually
						const scale = validity >= 0.5 ? 1.0 : 0.45;
						mat4.makeScale( scale, scale, scale );
						mat4.setPosition( pos );
						mesh.setMatrixAt( idx, mat4 );

						// Convert ambient irradiance (C0) to display diffuse albedo-1 radiance (C0 / PI) + Reinhard soft clamp
						const rr = Math.max( 0.0, volume.shData[ off ] * INV_PI * volume.intensity * exposure );
						const rg = Math.max( 0.0, volume.shData[ off + 1 ] * INV_PI * volume.intensity * exposure );
						const rb = Math.max( 0.0, volume.shData[ off + 2 ] * INV_PI * volume.intensity * exposure );
						col.setRGB(
							rr / ( 1.0 + rr ),
							rg / ( 1.0 + rg ),
							rb / ( 1.0 + rb )
						);
						mesh.setColorAt( idx, col );
						idx ++;

					}

				}

			}

			mesh.instanceMatrix.needsUpdate = true;
			if ( mesh.instanceColor ) mesh.instanceColor.needsUpdate = true;

		};

		mesh.updateFromVolume = updateFromVolume;
		updateFromVolume();

		return mesh;

	}

	/**
	 * Disposes the GPU `Data3DTexture`s allocated by this probe volume.
	 */
	dispose() {

		if ( this.texR ) {

			this.texR.dispose();
			this.texR = null;

		}

		if ( this.texG ) {

			this.texG.dispose();
			this.texG = null;

		}

		if ( this.texB ) {

			this.texB.dispose();
			this.texB = null;

		}

	}

}

export {
	PROBES_SH_STRIDE,
	IrradianceProbeVolume,
	bakeIrradianceProbesJS,
	extractSceneForProbeBake,
	getProbesWasmBridge,
	setProbesWasmBridge
};
