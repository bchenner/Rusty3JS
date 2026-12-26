/**
 * Offline WebGPU BVH Monte Carlo Path Tracer (Blender Cycles / Octane grade) for Rusty3JS.
 *
 * Features:
 * - Surface Area Heuristic (SAH) binary BVH builder (`buildBVH_SAH`), in WebAssembly
 *   (`setPathTracerWasmBridge`) or in JavaScript, with the same result.
 * - Complete Three.js scene extraction (`extractSceneForPathTracing`) supporting `Mesh`, `SkinnedMesh`
 *   and morph targets in their current pose, `InstancedMesh`, multi-material groups, smooth
 *   barycentric vertex normals, physical
 *   `RectAreaLight` / `DirectionalLight` / `PointLight` / emissive triangles, and 8 world-space
 *   procedural micro-detail materials (`TRAVERTINE_ASHLAR`, `BOARD_CONCRETE`, `BRUSHED_METAL`,
 *   `DARK_WALNUT`, `HAMMERED_BRONZE`, `CARBON_TWILL`, `CHECKER_MARBLE`, `STANDARD`).
 * - Native WebGPU WGSL Compute Path Tracer (`@workgroup_size(8, 8)`) with near-child-first BVH
 *   traversal, Owen-scrambled Sobol sampling, R2 anti-aliasing, thin-lens optical DoF bokeh, Heitz 2018 GGX
 *   VNDF specular & clearcoat, dielectric glass with Beer-Lambert volume absorption and optional
 *   hero-wavelength chromatic dispersion, and Next Event Estimation (NEE) with Power-Heuristic MIS.
 * - Multi-pass edge-preserving Albedo / Normal / Depth / Luminance À-Trous Wavelet Denoiser.
 * - Blender 4.x AgX Filmic Display Blit (`BASE`, `MEDIUM_HIGH_CONTRAST`, `PUNCHY`,
 *   `HIGH_CONTRAST`, `LOW_CONTRAST`, `GOLDEN`, `GREYSCALE`) plus GPU RGBA8 readback (`renderToRGBA`).
 * - Pure-JS reference BVH raycaster (`intersectBVHRay`) and CPU mini-reference path tracer
 *   (`traceReferenceCPU`) for deterministic Node.js unit testing.
 *
 * @module WebGPUPathTracer
 */

import {
	Color,
	Vector3
} from 'three';
import { SceneTriangles, forEachInstance, numbersOf } from './SceneTriangles.js';
import { float16ToFloat32, readTexturePixels } from './TexturePixels.js';
import { halton } from '../offline/Sampling.js';
import * as RustyWasm from '../wasm/RustyWasmCore.js';

const SAH_BINS = 32;
const SAH_FEW = 8; // so few triangles that it is faster to sort them
const INTERNAL_NODE_FLAG = 0x80000000;
const MAX_TREE_WORK = 1.2; // when rays have this much more to do in the tree of an earlier moment, a new one is built
const MAX_LIGHTS = 32;
const MATERIAL_STRIDE_FLOATS = 28; // 7 * vec4<f32> = 112 bytes (includes PBR texture array layers + flags + UV transform)
const LIGHT_STRIDE_FLOATS = 16; // 4 * vec4<f32> = 64 bytes
const TRI_POS_STRIDE_FLOATS = 12; // 3 * vec4<f32> = 48 bytes
const TRI_SHADE_STRIDE_FLOATS = 16; // 4 * vec4<f32> = 64 bytes
const DEFAULT_PT_TEXTURE_SIZE = 512;
const MAX_PT_TEXTURE_LAYERS = 64;
const ENV_CDF_WIDTH = 256;
const ENV_CDF_HEIGHT = 128;

const PT_MAT_FLAG_HAS_ROUGHNESS = 1;
const PT_MAT_FLAG_HAS_AO = 2;
const PT_MAT_FLAG_HAS_METALNESS = 4;
const PT_MAT_FLAG_SRGB_ALBEDO = 8;
const PT_MAT_FLAG_CAMERA_INVISIBLE = 16;
const PT_MAT_FLAG_EMISSIVE_MAP = 32;
const PT_MAT_FLAG_ALPHA_CUTOUT = 64;

// Blender 4.x / Troy Sobotka AgX Rec.709 / Linear-sRGB matrices (column-major)
const _AGX_INSET_C0 = [ 0.842479062253094, 0.0423282422610123, 0.0423756549057051 ];
const _AGX_INSET_C1 = [ 0.0784335999999992, 0.878468636469772, 0.0784336 ];
const _AGX_INSET_C2 = [ 0.0792237451477643, 0.0791661274605434, 0.879142973793104 ];
const _AGX_OUTSET_C0 = [ 1.19687900512017, - 0.0528968517574562, - 0.0529716355144438 ];
const _AGX_OUTSET_C1 = [ - 0.0980208811401368, 1.15190312990417, - 0.0980434501171241 ];
const _AGX_OUTSET_C2 = [ - 0.0990297440797205, - 0.0989611768448433, 1.15107367264116 ];
const _AGX_MIN_EV = - 12.47393;
const _AGX_MAX_EV = 4.026069;
const _AGX_INV_EV_SPAN = 1.0 / ( _AGX_MAX_EV - _AGX_MIN_EV );

// Module-scoped scratch objects to avoid hot-path allocations
const _fn = new Vector3();
const _pTmp = new Vector3();
const _uTmp = new Vector3();
const _vTmp = new Vector3();
const _dTmp = new Vector3();
const _cTmp = new Color();
const _bvhStack = new Int32Array( 64 );
const _armPixels = new WeakMap(); // see _packARMTextureRGBA8()

let _wasmBridge = undefined;

/**
 * Recursively freezes a plain configuration object or array.
 *
 * @private
 * @param {any} value - Value to freeze.
 * @return {any} Deeply frozen value.
 */
function _deepFreeze( value ) {

	if ( value === null || typeof value !== 'object' ) return value;

	if ( Array.isArray( value ) ) {

		for ( let i = 0; i < value.length; i ++ ) _deepFreeze( value[ i ] );

	} else {

		const keys = Object.keys( value );
		for ( let i = 0; i < keys.length; i ++ ) _deepFreeze( value[ keys[ i ] ] );

	}

	return Object.freeze( value );

}

/**
 * Procedural HDR studio and architectural environment dome presets.
 *
 * @constant
 * @type {Object<string, Object>}
 */
const PATH_TRACER_ENVS = _deepFreeze( {
	GALLERY_STUDIO: {
		id: 0,
		name: 'GALLERY_STUDIO',
		label: 'Gallery Studio',
		description: 'Architectural museum cyclorama with overhead softbox, warm key panel, and cool rim bounce.',
		defaultSunDirection: [ 0.5, 0.45, - 0.7 ],
		defaultSunIntensity: 3.5,
		defaultSunColor: [ 1.0, 0.92, 0.80 ],
		defaultSunAngularRadius: 0.032,
		defaultEnvIntensity: 1.0
	},
	GOLDEN_DAYLIGHT: {
		id: 1,
		name: 'GOLDEN_DAYLIGHT',
		label: 'Golden Daylight',
		description: 'Physical Rayleigh + Mie atmospheric dome with warm golden-hour sun halo and azure zenith.',
		defaultSunDirection: [ 0.65, 0.28, - 0.70 ],
		defaultSunIntensity: 6.0,
		defaultSunColor: [ 1.0, 0.82, 0.56 ],
		defaultSunAngularRadius: 0.022,
		defaultEnvIntensity: 1.15
	},
	DARK_DRAMATIC: {
		id: 2,
		name: 'DARK_DRAMATIC',
		label: 'Dark Dramatic',
		description: 'High-contrast moody gallery void with sculpted specular strip softboxes for chiaroscuro rims.',
		defaultSunDirection: [ 0.55, 0.50, - 0.66 ],
		defaultSunIntensity: 2.5,
		defaultSunColor: [ 1.0, 0.90, 0.78 ],
		defaultSunAngularRadius: 0.045,
		defaultEnvIntensity: 0.85
	},
	OVERCAST_SOFT: {
		id: 3,
		name: 'OVERCAST_SOFT',
		label: 'Overcast Soft',
		description: 'Diffused Nordic daylight dome with soft top-down fill and gentle shadow gradients.',
		defaultSunDirection: [ 0.25, 0.85, - 0.45 ],
		defaultSunIntensity: 1.8,
		defaultSunColor: [ 0.94, 0.96, 1.0 ],
		defaultSunAngularRadius: 0.14,
		defaultEnvIntensity: 1.1
	},
	NIGHT_ARCHITECTURAL: {
		id: 4,
		name: 'NIGHT_ARCHITECTURAL',
		label: 'Night Architectural',
		description: 'Deep cobalt twilight sky with subtle warm horizon city glow and crisp moonlight catchlights.',
		defaultSunDirection: [ - 0.42, 0.58, - 0.69 ],
		defaultSunIntensity: 1.4,
		defaultSunColor: [ 0.72, 0.84, 1.0 ],
		defaultSunAngularRadius: 0.018,
		defaultEnvIntensity: 0.7
	}
} );

/**
 * World-space 3D procedural micro-detail material identifiers evaluated natively inside the path tracer.
 *
 * @constant
 * @type {Object<string, number>}
 */
const PATH_TRACER_MATERIALS = Object.freeze( {
	STANDARD: 0,
	TRAVERTINE_ASHLAR: 1,
	BOARD_CONCRETE: 2,
	BRUSHED_METAL: 3,
	DARK_WALNUT: 4,
	HAMMERED_BRONZE: 5,
	CARBON_TWILL: 6,
	CHECKER_MARBLE: 7
} );

/**
 * Blender 4.x AgX look presets for the path tracer display resolve pass.
 *
 * @constant
 * @type {Object<string, Object>}
 */
const AGX_PATH_TRACER_LOOKS = _deepFreeze( {
	BASE: {
		name: 'BASE',
		slope: [ 1.0, 1.0, 1.0 ],
		offset: [ 0.0, 0.0, 0.0 ],
		power: [ 1.0, 1.0, 1.0 ],
		saturation: 1.0
	},
	MEDIUM_HIGH_CONTRAST: {
		name: 'MEDIUM_HIGH_CONTRAST',
		slope: [ 1.0, 1.0, 1.0 ],
		offset: [ 0.0, 0.0, 0.0 ],
		power: [ 1.28, 1.28, 1.28 ],
		saturation: 1.12
	},
	PUNCHY: {
		name: 'PUNCHY',
		slope: [ 1.0, 1.0, 1.0 ],
		offset: [ 0.0, 0.0, 0.0 ],
		power: [ 1.35, 1.35, 1.35 ],
		saturation: 1.4
	},
	HIGH_CONTRAST: {
		name: 'HIGH_CONTRAST',
		slope: [ 1.0, 1.0, 1.0 ],
		offset: [ 0.0, 0.0, 0.0 ],
		power: [ 1.5, 1.5, 1.5 ],
		saturation: 1.15
	},
	LOW_CONTRAST: {
		name: 'LOW_CONTRAST',
		slope: [ 1.0, 1.0, 1.0 ],
		offset: [ 0.0, 0.0, 0.0 ],
		power: [ 0.82, 0.82, 0.82 ],
		saturation: 0.95
	},
	GOLDEN: {
		name: 'GOLDEN',
		slope: [ 1.03, 1.0, 0.94 ],
		offset: [ 0.0, 0.0, 0.0 ],
		power: [ 1.18, 1.18, 1.22 ],
		saturation: 1.18
	},
	GREYSCALE: {
		name: 'GREYSCALE',
		slope: [ 1.0, 1.0, 1.0 ],
		offset: [ 0.0, 0.0, 0.0 ],
		power: [ 1.15, 1.15, 1.15 ],
		saturation: 0.0
	}
} );

/**
 * Registers an optional WASM acceleration bridge for SAH-BVH construction.
 * Pass `null` to detach and use the pure-JS SAH-BVH fallback.
 *
 * The bridge may be either a function `( triVerts, triCount, maxLeafTris ) => { nodes, triOrder, nodeCount } | null`
 * or an object exposing `buildBVHSah( triVerts, triCount, maxLeafTris )` or `build_bvh_sah(...)`.
 *
 * @param {?(Function|Object)} bridge - Optional WASM SAH-BVH builder bridge.
 */
function setPathTracerWasmBridge( bridge ) {

	_wasmBridge = bridge === undefined ? undefined : ( bridge || null );

}

/**
 * Returns the currently registered WASM SAH-BVH bridge, or `null`.
 *
 * @return {?(Function|Object)} Active WASM bridge or `null`.
 */
function getPathTracerWasmBridge() {

	if ( _wasmBridge !== undefined ) return _wasmBridge;
	return typeof RustyWasm.wasmBuildBVHSah === 'function' ? RustyWasm.wasmBuildBVHSah : null;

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
 * Returns `v` if finite, otherwise `fallback`.
 *
 * @private
 * @param {number} v - Input value.
 * @param {number} [fallback=0.0] - Fallback value.
 * @return {number} Finite value.
 */
function _finiteOr( v, fallback = 0.0 ) {

	return Number.isFinite( v ) ? v : fallback;

}

/**
 * Measures how much light a GGX surface returns that reflects everything (F = 1) when light bounces
 * off its microfacets once, as in the shader. The rest is lost between the facets of rough surfaces:
 * 8 % at roughness 0.5, 69 % at roughness 1. And how much of it is the part that Schlick's formula adds at flat angles.
 *
 * 16 x 16 values of each, roughness 0 to 1 by the square root of the cosine of the view angle (0 to 1).
 * Linear interpolation is within 2 % of the exact value, 0.3 % on average.
 *
 * @private
 * @param {Float32Array} target - Array that receives the values.
 * @param {number} offset - Index of the first value of the light in `target`.
 * @param {number} offsetFlat - Index of the first value of the part for flat angles.
 */
function _writeGGXEnergy( target, offset, offsetFlat ) {

	const steps = 16;

	for ( let i = 0; i < 256; i ++ ) {

		const cosV = Math.max( ( ( i % 16 ) / 15 ) ** 2, 0.003 );
		const sinV = Math.sqrt( 1 - cosV * cosV );
		const alpha = Math.max( ( Math.floor( i / 16 ) / 15 ) ** 2, 0.002 );
		const lambda = ( c ) => 0.5 * ( Math.sqrt( 1 + alpha * alpha * ( 1 - c * c ) / ( c * c ) ) - 1 );

		// Visible normals (Heitz 2018) for a view vector in the xz plane
		const length = Math.hypot( alpha * sinV, cosV );
		const vx = alpha * sinV / length;
		const vz = cosV / length;
		const s = 0.5 * ( 1 + vz );
		const lambdaV = lambda( cosV );
		let sum = 0, flat = 0;

		for ( let j = 0; j < steps * steps; j ++ ) {

			const r = Math.sqrt( ( j % steps + 0.5 ) / steps );
			const phi = 2 * Math.PI * ( Math.floor( j / steps ) + 0.5 ) / steps;
			const p1 = r * Math.cos( phi );
			const p2 = ( 1 - s ) * Math.sqrt( 1 - p1 * p1 ) + s * r * Math.sin( phi );
			const p3 = Math.sqrt( Math.max( 0, 1 - p1 * p1 - p2 * p2 ) );

			const hx = alpha * ( p3 * vx - p2 * vz );
			const hz = Math.max( 0, p2 * vx + p3 * vz );
			const size2 = hx * hx + alpha * alpha * p1 * p1 + hz * hz;
			const cosL = 2 * ( sinV * hx + cosV * hz ) * hz / size2 - cosV;

			if ( cosL > 1e-4 ) {

				const light = ( 1 + lambdaV ) / ( 1 + lambdaV + lambda( cosL ) );
				sum += light;
				flat += light * Math.max( 0, 1 - ( sinV * hx + cosV * hz ) / Math.sqrt( size2 ) ) ** 5;

			}

		}

		target[ offset + i ] = sum / ( steps * steps );
		target[ offsetFlat + i ] = flat / ( steps * steps );

	}

}

/**
 * The times of a frame with motion blur, from 0 (the shutter opens) to 1 (it closes). They lie at equal distances. Early
 * and late times take turns, so that each half of the samples covers the whole exposure.
 *
 * @private
 * @param {number} count - Number of times.
 * @return {Array<number>} The times.
 */
function _shutterTimes( count ) {

	const order = Array.from( { length: count }, ( _, i ) => ( { index: i, place: halton( i, 2 ) } ) );
	order.sort( ( a, b ) => a.place - b.place );

	const times = new Array( count );
	order.forEach( ( { index }, rank ) => {

		times[ index ] = ( rank + 0.5 ) / count;

	} );

	return times;

}

/**
 * Resolves a procedural material type ID (`0..7`) from explicit `userData.ptProcedural`
 * or automatic `material.name` heuristics.
 *
 * @private
 * @param {Object} material - Three.js Material instance.
 * @return {number} Procedural material type ID (`0..7`).
 */
function _resolveProceduralType( material, hasImageMaps = false ) {

	if ( ! material ) return PATH_TRACER_MATERIALS.STANDARD;

	const explicit = material.userData && material.userData.ptProcedural;

	if ( typeof explicit === 'number' && Number.isFinite( explicit ) ) {

		return _clamp( Math.round( explicit ), 0, 7 );

	}

	if ( typeof explicit === 'string' && explicit.trim().length > 0 ) {

		const key = explicit.trim().toUpperCase();
		if ( key === 'CLEAN_PBR' ) return PATH_TRACER_MATERIALS.STANDARD;
		if ( PATH_TRACER_MATERIALS[ key ] !== undefined ) return PATH_TRACER_MATERIALS[ key ];

	}

	// Do not override real image PBR textures (e.g. Poly Haven 2K scans or ImageToPBR) with math heuristics
	if ( hasImageMaps ) return PATH_TRACER_MATERIALS.STANDARD;

	const name = typeof material.name === 'string' ? material.name.toLowerCase() : '';
	if ( ! name ) return PATH_TRACER_MATERIALS.STANDARD;

	if ( name.includes( 'travertine' ) || name.includes( 'ashlar' ) || name.includes( 'limestone' ) || name.includes( 'stone_wall' ) ) {

		return PATH_TRACER_MATERIALS.TRAVERTINE_ASHLAR;

	}

	if ( name.includes( 'concrete' ) || name.includes( 'plaster' ) || name.includes( 'stucco' ) || name.includes( 'cement' ) ) {

		return PATH_TRACER_MATERIALS.BOARD_CONCRETE;

	}

	if ( name.includes( 'brushed' ) || name.includes( 'titanium' ) || name.includes( 'anodized' ) || name.includes( 'aluminum' ) || name.includes( 'aluminium' ) ) {

		return PATH_TRACER_MATERIALS.BRUSHED_METAL;

	}

	if ( name.includes( 'walnut' ) || name.includes( 'wood' ) || name.includes( 'oak' ) || name.includes( 'timber' ) || name.includes( 'mahogany' ) ) {

		return PATH_TRACER_MATERIALS.DARK_WALNUT;

	}

	if ( name.includes( 'hammered' ) || name.includes( 'bronze' ) || name.includes( 'patina' ) || name.includes( 'aged_copper' ) ) {

		return PATH_TRACER_MATERIALS.HAMMERED_BRONZE;

	}

	if ( name.includes( 'carbon' ) || name.includes( 'twill' ) || name.includes( 'weave' ) ) {

		return PATH_TRACER_MATERIALS.CARBON_TWILL;

	}

	if ( name.includes( 'marble' ) || name.includes( 'checker' ) || name.includes( 'terrazzo' ) || name.includes( 'tile' ) ) {

		return PATH_TRACER_MATERIALS.CHECKER_MARBLE;

	}

	return PATH_TRACER_MATERIALS.STANDARD;

}

/**
 * Resolves a preset entry from `PATH_TRACER_ENVS`.
 *
 * @private
 * @param {(string|number|Object)} env - Environment preset name, numeric ID, or preset object.
 * @return {Object} Frozen environment preset entry.
 */
function _resolveEnvPreset( env ) {

	if ( typeof env === 'number' ) {

		const values = Object.values( PATH_TRACER_ENVS );
		for ( let i = 0; i < values.length; i ++ ) {

			if ( values[ i ].id === env ) return values[ i ];

		}

		return PATH_TRACER_ENVS.GALLERY_STUDIO;

	}

	if ( typeof env === 'string' && env.trim().length > 0 ) {

		const key = env.trim().toUpperCase();
		if ( PATH_TRACER_ENVS[ key ] ) return PATH_TRACER_ENVS[ key ];

	}

	if ( env && typeof env === 'object' && typeof env.id === 'number' ) {

		return _resolveEnvPreset( env.id );

	}

	return PATH_TRACER_ENVS.GALLERY_STUDIO;

}

/**
 * Resolves an AgX look entry from `AGX_PATH_TRACER_LOOKS`.
 *
 * @private
 * @param {(string|Object)} look - AgX look name or object.
 * @return {Object} Frozen AgX look preset.
 */
function _resolveAgXLook( look ) {

	if ( typeof look === 'string' && look.trim().length > 0 ) {

		const key = look.trim().toUpperCase();
		if ( AGX_PATH_TRACER_LOOKS[ key ] ) return AGX_PATH_TRACER_LOOKS[ key ];

	}

	if ( look && typeof look === 'object' && Array.isArray( look.power ) ) {

		return look;

	}

	return AGX_PATH_TRACER_LOOKS.MEDIUM_HIGH_CONTRAST;

}

/**
 * Normalizes a 3-component vector/color/array into a plain `[ x, y, z ]` tuple.
 *
 * @private
 * @param {any} value - Input value.
 * @param {Array<number>} fallback - Default 3-tuple.
 * @return {Array<number>} Numeric 3-tuple.
 */
function _toTuple3( value, fallback ) {

	if ( value === undefined || value === null ) return [ fallback[ 0 ], fallback[ 1 ], fallback[ 2 ] ];
	if ( Array.isArray( value ) || ArrayBuffer.isView( value ) ) {

		return [
			_finiteOr( Number( value[ 0 ] ), fallback[ 0 ] ),
			_finiteOr( Number( value[ 1 ] ), fallback[ 1 ] ),
			_finiteOr( Number( value[ 2 ] ), fallback[ 2 ] )
		];

	}

	if ( value.isColor ) return [ value.r, value.g, value.b ];
	if ( typeof value === 'object' && value.x !== undefined ) {

		return [
			_finiteOr( value.x, fallback[ 0 ] ),
			_finiteOr( value.y, fallback[ 1 ] ),
			_finiteOr( value.z, fallback[ 2 ] )
		];

	}

	return [ fallback[ 0 ], fallback[ 1 ], fallback[ 2 ] ];

}

/**
 * Builds a flattened 32-byte-node binary Surface Area Heuristic (SAH) BVH over world-space triangles, with 32 bins
 * along each axis (Wald 2007) and an exact search among the last few triangles.
 *
 * Node encoding (8 floats / 32 bytes per node; slots 3 & 7 hold raw `u32` bits):
 * - `[ minX, minY, minZ, leftOrFirst, maxX, maxY, maxZ, rightOrCount ]`
 * - Leaf node: `( rightOrCount & 0x80000000 ) === 0`, `leftOrFirst = firstTriIdx`, `rightOrCount = triCount`
 * - Internal node: `( rightOrCount & 0x80000000 ) !== 0`, `leftOrFirst = leftChildIdx`, `rightOrCount = 0x80000000 | rightChildIdx`
 *
 * Runs in WebAssembly (or the bridge registered via {@link setPathTracerWasmBridge}) when available, and otherwise in
 * JavaScript, which builds the same tree.
 *
 * @param {Float32Array} triVerts - Flat triangle vertices (`triCount * 9` floats: `v0.xyz, v1.xyz, v2.xyz`).
 * @param {number} [triCount] - Number of triangles (defaults to `Math.floor( triVerts.length / 9 )`).
 * @param {number} [maxLeafTris=4] - Maximum triangles per leaf node (clamped to `[ 1, 8 ]`).
 * @return {{ nodes: Float32Array, nodesU32: Uint32Array, triOrder: Uint32Array, nodeCount: number, triCount: number, backend: string }} Flattened SAH-BVH structure.
 */
function buildBVH_SAH( triVerts, triCount, maxLeafTris = 4 ) {

	const verts = triVerts instanceof Float32Array ? triVerts : new Float32Array( triVerts || 0 );
	const count = triCount !== undefined ? Math.max( 0, Math.floor( triCount ) ) : Math.floor( verts.length / 9 );
	const leafLimit = _clamp( Math.floor( maxLeafTris || 4 ), 1, 8 );

	if ( count === 0 || verts.length < count * 9 ) {

		const emptyNodes = new Float32Array( 8 );
		return {
			nodes: emptyNodes,
			nodesU32: new Uint32Array( emptyNodes.buffer ),
			triOrder: new Uint32Array( 0 ),
			nodeCount: 0,
			triCount: 0,
			backend: 'js'
		};

	}

	// Attempt WASM acceleration if registered (or auto-bound from RustyWasmCore)
	const activeBridge = getPathTracerWasmBridge();

	if ( activeBridge !== null ) {

		try {

			let res = null;

			if ( typeof activeBridge === 'function' ) {

				res = activeBridge( verts, count, leafLimit );

			} else if ( typeof activeBridge.buildBVHSah === 'function' ) {

				res = activeBridge.buildBVHSah( verts, count, leafLimit );

			} else if ( typeof activeBridge.build_bvh_sah === 'function' ) {

				res = activeBridge.build_bvh_sah( verts, count, leafLimit );

			}

			if ( res && res.nodes && res.triOrder && res.nodeCount > 0 ) {

				const nodesF32 = res.nodes instanceof Float32Array
					? res.nodes.subarray( 0, res.nodeCount * 8 )
					: new Float32Array( res.nodes );
				const nodesU32 = new Uint32Array( nodesF32.buffer, nodesF32.byteOffset, res.nodeCount * 8 );
				const triOrder = res.triOrder instanceof Uint32Array
					? res.triOrder.subarray( 0, count )
					: new Uint32Array( res.triOrder );

				return {
					nodes: nodesF32,
					nodesU32,
					triOrder,
					nodeCount: res.nodeCount,
					triCount: count,
					backend: 'wasm'
				};

			}

		} catch {

			// Fall through transparently to pure-JS SAH-BVH builder

		}

	}

	const { nodesU32, triOrder } = _buildTree( verts, count, leafLimit );
	return {
		nodes: new Float32Array( nodesU32.buffer ),
		nodesU32,
		triOrder,
		nodeCount: nodesU32.length / 8,
		triCount: count,
		backend: 'js'
	};

}

/**
 * Builds the tree of {@link buildBVH_SAH}. `rust/rusty3js-wasm/smp/bvh.smp` does the same steps in 32-bit floats, so
 * that both give the same tree.
 *
 * @private
 * @param {Float32Array} verts - Nine numbers for each triangle.
 * @param {number} n - Number of triangles, at least one.
 * @param {number} leaf - Maximum triangles per leaf.
 * @return {{ nodesU32: Uint32Array, triOrder: Uint32Array }} The nodes, and the numbers of the triangles.
 */
function _buildTree( verts, n, leaf ) {

	const f = Math.fround, pad = f( 1e-5 );
	const boxes = new Float32Array( n * 6 ), order = new Uint32Array( n ); // lowest x, y, z and highest x, y, z
	const nodesU32 = new Uint32Array( n * 16 ), nodes = new Float32Array( nodesU32.buffer );

	// The box of some triangles, and then that of their centres times two
	const EMPTY = Array.from( { length: 12 }, ( _, i ) => i % 6 < 3 ? Infinity : - Infinity );
	const empty = () => new Float32Array( EMPTY );
	const add = ( box, i ) => {

		for ( let k = 0; k < 3; k ++ ) {

			const low = boxes[ i * 6 + k ], high = boxes[ i * 6 + k + 3 ], centre = f( low + high );
			if ( low < box[ k ] ) box[ k ] = low;
			if ( high > box[ k + 3 ] ) box[ k + 3 ] = high;
			if ( centre < box[ k + 6 ] ) box[ k + 6 ] = centre;
			if ( centre > box[ k + 9 ] ) box[ k + 9 ] = centre;

		}

	};

	const setNode = ( node, box, first, count ) => {

		for ( let k = 0; k < 3; k ++ ) {

			nodes[ node * 8 + k ] = box[ k ];
			nodes[ node * 8 + k + 4 ] = box[ k + 3 ];

		}

		nodesU32[ node * 8 + 3 ] = first;
		nodesU32[ node * 8 + 7 ] = count;

	};

	const surface = ( box ) => { // half of it

		const x = f( box[ 3 ] - box[ 0 ] ), y = f( box[ 4 ] - box[ 1 ] ), z = f( box[ 5 ] - box[ 2 ] );
		return f( f( f( x * y ) + f( y * z ) ) + f( z * x ) );

	};

	const all = empty();

	for ( let i = 0; i < n; i ++ ) {

		for ( let k = 0; k < 3; k ++ ) {

			const a = _finiteOr( verts[ i * 9 + k ] ), b = _finiteOr( verts[ i * 9 + k + 3 ] ), c = _finiteOr( verts[ i * 9 + k + 6 ] );
			boxes[ i * 6 + k ] = Math.min( a, b, c ) - pad;
			boxes[ i * 6 + k + 3 ] = Math.max( a, b, c ) + pad;

		}

		order[ i ] = i;
		add( all, i );

	}

	setNode( 0, all, 0, n );
	let used = 1;

	const todo = [ { node: 0, depth: 0, box: all } ];
	const bins = new Float32Array( 3 * SAH_BINS * 6 ), counts = new Uint32Array( 3 * SAH_BINS );
	const right = new Float32Array( SAH_BINS ), scale = new Float32Array( 3 ), from = new Float32Array( 3 );
	const lane = Array.from( { length: 3 }, () => new Uint32Array( SAH_FEW ) );
	const fewBoxes = new Float32Array( SAH_FEW * 6 ), fewOrder = new Uint32Array( SAH_FEW );
	const binOf = ( i, k ) => Math.min( SAH_BINS - 1, f( f( f( boxes[ i * 6 + k ] + boxes[ i * 6 + k + 3 ] ) - from[ k ] ) * scale[ k ] ) | 0 );
	const swept = empty();

	const sweepFrom = () => {

		for ( let k = 0; k < 6; k ++ ) swept[ k ] = EMPTY[ k ];

	};

	const sweep = ( from, at ) => {

		for ( let k = 0; k < 3; k ++ ) {

			if ( from[ at + k ] < swept[ k ] ) swept[ k ] = from[ at + k ];
			if ( from[ at + k + 3 ] > swept[ k + 3 ] ) swept[ k + 3 ] = from[ at + k + 3 ];

		}

	};

	while ( todo.length > 0 ) {

		const { node, depth, box } = todo.pop();
		const first = nodesU32[ node * 8 + 3 ], count = nodesU32[ node * 8 + 7 ];
		if ( count <= leaf ) continue;

		// The split with the least surface times triangles on both sides
		let best = Infinity, axis = 0, split = count >> 1;
		const l = empty(), r = empty();

		if ( count <= SAH_FEW ) {

			for ( let k = 0; k < 3; k ++ ) {

				const rank = lane[ k ], key = ( i ) => f( boxes[ ( first + i ) * 6 + k ] + boxes[ ( first + i ) * 6 + k + 3 ] );

				for ( let i = 0; i < count; i ++ ) {

					let j = i;
					for ( ; j > 0 && key( rank[ j - 1 ] ) > key( i ); j -- ) rank[ j ] = rank[ j - 1 ];
					rank[ j ] = i;

				}

				sweepFrom();

				for ( let i = count - 1; i > 0; i -- ) {

					sweep( boxes, ( first + rank[ i ] ) * 6 );
					right[ i ] = surface( swept ) * ( count - i );

				}

				sweepFrom();

				for ( let i = 1; i < count; i ++ ) {

					sweep( boxes, ( first + rank[ i - 1 ] ) * 6 );
					const cost = f( f( surface( swept ) * i ) + right[ i ] );
					if ( cost < best ) [ best, axis, split ] = [ cost, k, i ];

				}

			}

			for ( let i = 0; i < count * 6; i ++ ) fewBoxes[ i ] = boxes[ first * 6 + i ];
			for ( let i = 0; i < count; i ++ ) fewOrder[ i ] = order[ first + i ];

			for ( let i = 0; i < count; i ++ ) {

				const from = lane[ axis ][ i ];
				for ( let k = 0; k < 6; k ++ ) boxes[ ( first + i ) * 6 + k ] = fewBoxes[ from * 6 + k ];
				order[ first + i ] = fewOrder[ from ];
				add( i < split ? l : r, first + i );

			}

		} else {

			for ( let k = 0; k < 3; k ++ ) {

				from[ k ] = box[ k + 6 ];
				scale[ k ] = f( SAH_BINS - f( 0.01 ) ) / Math.max( f( box[ k + 9 ] - box[ k + 6 ] ), f( 1e-30 ) );

			}

			for ( let i = 0; i < bins.length; i ++ ) bins[ i ] = EMPTY[ i % 6 ];
			counts.fill( 0 );

			for ( let i = first; i < first + count; i ++ ) {

				const o = i * 6, x0 = boxes[ o ], y0 = boxes[ o + 1 ], z0 = boxes[ o + 2 ], x1 = boxes[ o + 3 ], y1 = boxes[ o + 4 ], z1 = boxes[ o + 5 ];

				for ( let k = 0; k < 3; k ++ ) {

					const at = k * SAH_BINS + binOf( i, k ), b = at * 6;
					counts[ at ] ++;
					if ( x0 < bins[ b ] ) bins[ b ] = x0;
					if ( y0 < bins[ b + 1 ] ) bins[ b + 1 ] = y0;
					if ( z0 < bins[ b + 2 ] ) bins[ b + 2 ] = z0;
					if ( x1 > bins[ b + 3 ] ) bins[ b + 3 ] = x1;
					if ( y1 > bins[ b + 4 ] ) bins[ b + 4 ] = y1;
					if ( z1 > bins[ b + 5 ] ) bins[ b + 5 ] = z1;

				}

			}

			for ( let k = 0; k < 3; k ++ ) {

				const base = k * SAH_BINS;
				let some = 0;
				sweepFrom();

				for ( let i = SAH_BINS - 1; i > 0; i -- ) {

					sweep( bins, ( base + i ) * 6 );
					some += counts[ base + i ];
					right[ i ] = some === 0 ? 0 : surface( swept ) * some;

				}

				some = 0;
				sweepFrom();

				for ( let i = 1; i < SAH_BINS; i ++ ) {

					sweep( bins, ( base + i - 1 ) * 6 );
					some += counts[ base + i - 1 ];
					if ( some === 0 || some === count ) continue;
					const cost = f( f( surface( swept ) * some ) + right[ i ] );
					if ( cost < best ) [ best, axis, split ] = [ cost, k, i ];

				}

			}

			if ( best < Infinity && depth < 24 ) {

				let i = first, j = first + count;

				while ( i < j ) {

					if ( binOf( i, axis ) < split ) {

						add( l, i ++ );

					} else {

						add( r, i );
						j --;

						for ( let k = 0; k < 6; k ++ ) {

							const value = boxes[ i * 6 + k ];
							boxes[ i * 6 + k ] = boxes[ j * 6 + k ];
							boxes[ j * 6 + k ] = value;

						}

						[ order[ i ], order[ j ] ] = [ order[ j ], order[ i ] ];

					}

				}

				split = i - first;

			} else {

				// In half when there is no such split, or when there were very many already
				split = count >> 1;
				for ( let i = 0; i < count; i ++ ) add( i < split ? l : r, first + i );

			}

		}

		setNode( used, l, first, split );
		setNode( used + 1, r, first + split, count - split );
		nodesU32[ node * 8 + 3 ] = used;
		nodesU32[ node * 8 + 7 ] = INTERNAL_NODE_FLAG | ( used + 1 );
		todo.push( { node: used + 1, depth: depth + 1, box: r }, { node: used, depth: depth + 1, box: l } );
		used += 2;

	}

	return { nodesU32: nodesU32.slice( 0, used * 8 ), triOrder: order };

}

/**
 * Writes what the shader reads for each triangle, in the order of the leaves of a tree. `leaf_triangles()` in
 * `rust/rusty3js-wasm/smp/bvh.smp` does the same.
 *
 * @private
 * @param {Object} bvh - The tree, from {@link buildBVH_SAH}.
 * @param {Array<Float32Array>} shapes - The points, normals, texture coordinates and areas of the triangles, and two
 * numbers for each: its material and its light.
 * @param {Array<Float32Array>} packed - Receives the points, the points with edges and the shading of the triangles.
 * @param {boolean} fit - Whether to fit the boxes of the tree to the triangles, which have moved.
 * @return {number} How much more a ray has to do in the fitted tree, from the surfaces of the boxes, times the triangles in
 * a leaf. 0 when the tree cannot be fitted.
 */
function _packTriangles( bvh, shapes, packed, fit ) {

	const { nodes, nodesU32, triOrder } = bvh;
	const work = RustyWasm.wasmLeafTriangles( shapes, triOrder, fit ? nodesU32 : null, packed );
	if ( work !== null ) return work;

	const [ points, normals, uvs, areas, marks ] = shapes;
	const [ verts, triPos, triShade ] = packed;

	for ( let k = 0; k < triOrder.length; k ++ ) {

		const src = triOrder[ k ], p = src * 9, uv = src * 6, v = k * 9, o = k * TRI_POS_STRIDE_FLOATS, s = k * TRI_SHADE_STRIDE_FLOATS;

		for ( let i = 0; i < 9; i ++ ) verts[ v + i ] = points[ p + i ];

		for ( let i = 0; i < 3; i ++ ) {

			triPos[ o + i ] = points[ p + i ];
			triPos[ o + i + 4 ] = points[ p + i + 3 ] - points[ p + i ];
			triPos[ o + i + 8 ] = points[ p + i + 6 ] - points[ p + i ];

			triShade[ s + i ] = normals[ p + i ];
			triShade[ s + i + 4 ] = normals[ p + i + 3 ];
			triShade[ s + i + 8 ] = normals[ p + i + 6 ];

			triShade[ s + i * 4 + 3 ] = uvs[ uv + i ];
			triShade[ s + i + 12 ] = uvs[ uv + i + 3 ];

		}

		triPos[ o + 3 ] = marks[ src * 2 ];
		triPos[ o + 7 ] = marks[ src * 2 + 1 ];
		triShade[ s + 15 ] = areas[ src ];

	}

	if ( ! fit ) return 1;

	const pad = Math.fround( 1e-5 );
	const surface = ( o ) => {

		const x = nodes[ o + 4 ] - nodes[ o ], y = nodes[ o + 5 ] - nodes[ o + 1 ], z = nodes[ o + 6 ] - nodes[ o + 2 ];
		return x * y + y * z + z * x;

	};

	let before = 0, after = 0;

	for ( let o = bvh.nodeCount * 8 - 8; o >= 0; o -= 8 ) {

		const first = nodesU32[ o + 3 ], count = nodesU32[ o + 7 ], times = count < INTERNAL_NODE_FLAG ? count : 1;
		before += surface( o ) * times;

		if ( count >= INTERNAL_NODE_FLAG ) {

			const l = first * 8, r = ( count - INTERNAL_NODE_FLAG ) * 8;
			if ( l <= o || r <= o ) return 0; // children must have higher numbers

			for ( let k = 0; k < 3; k ++ ) {

				nodes[ o + k ] = Math.min( nodes[ l + k ], nodes[ r + k ] );
				nodes[ o + k + 4 ] = Math.max( nodes[ l + k + 4 ], nodes[ r + k + 4 ] );

			}

		} else {

			for ( let k = 0; k < 3; k ++ ) {

				let low = Infinity, high = - Infinity;

				for ( let v = first * 9 + k; v < ( first + count ) * 9; v += 3 ) {

					if ( verts[ v ] < low ) low = verts[ v ];
					if ( verts[ v ] > high ) high = verts[ v ];

				}

				nodes[ o + k ] = low - pad;
				nodes[ o + k + 4 ] = high + pad;

			}

		}

		after += surface( o ) * times;

	}

	return after / before;

}

/**
 * Pure-JS AABB slab test returning entry distance `tNear` or `Infinity` on miss.
 *
 * @private
 * @param {Float32Array} nodesF32 - Flat BVH node float buffer.
 * @param {number} base - Node float offset (`nodeIdx * 8`).
 * @param {number} ox - Ray origin X.
 * @param {number} oy - Ray origin Y.
 * @param {number} oz - Ray origin Z.
 * @param {number} idx - Inverse ray dir X.
 * @param {number} idy - Inverse ray dir Y.
 * @param {number} idz - Inverse ray dir Z.
 * @param {number} tMax - Maximum hit distance.
 * @return {number} Entry distance or `Infinity`.
 */
function _intersectAABB( nodesF32, base, ox, oy, oz, idx, idy, idz, tMax ) {

	const tx0 = ( nodesF32[ base ] - ox ) * idx;
	const tx1 = ( nodesF32[ base + 4 ] - ox ) * idx;
	let tmin = tx0 < tx1 ? tx0 : tx1;
	let tmax = tx0 > tx1 ? tx0 : tx1;

	const ty0 = ( nodesF32[ base + 1 ] - oy ) * idy;
	const ty1 = ( nodesF32[ base + 5 ] - oy ) * idy;
	const tyMin = ty0 < ty1 ? ty0 : ty1;
	const tyMax = ty0 > ty1 ? ty0 : ty1;
	if ( tyMin > tmin ) tmin = tyMin;
	if ( tyMax < tmax ) tmax = tyMax;

	const tz0 = ( nodesF32[ base + 2 ] - oz ) * idz;
	const tz1 = ( nodesF32[ base + 6 ] - oz ) * idz;
	const tzMin = tz0 < tz1 ? tz0 : tz1;
	const tzMax = tz0 > tz1 ? tz0 : tz1;
	if ( tzMin > tmin ) tmin = tzMin;
	if ( tzMax < tmax ) tmax = tzMax;

	if ( tmin < 0.0 ) tmin = 0.0;
	if ( tmax > tMax ) tmax = tMax;

	return tmax >= tmin ? tmin : Infinity;

}

/**
 * Pure-JS reference SAH-BVH closest-hit raycaster using near-child-first traversal
 * and Möller-Trumbore triangle intersection. Matches the WGSL compute path tracer
 * traversal kernel for deterministic CPU testing and verification.
 *
 * @param {Object} bvh - BVH structure returned by {@link buildBVH_SAH}.
 * @param {Float32Array} triVerts - Flat triangle vertices (`triCount * 9` floats).
 * @param {(Array<number>|Vector3)} rayOrigin - World-space ray origin.
 * @param {(Array<number>|Vector3)} rayDir - World-space ray direction (need not be unit length, though unit is recommended).
 * @param {number} [tMin=1e-4] - Minimum hit distance.
 * @param {number} [tMax=1e30] - Maximum hit distance.
 * @return {?{ hit: boolean, t: number, u: number, v: number, triIndex: number, bvhTriIndex: number }} Closest hit record or `null`.
 */
function intersectBVHRay( bvh, triVerts, rayOrigin, rayDir, tMin = 1e-4, tMax = 1e30 ) {

	if ( ! bvh || bvh.nodeCount <= 0 || ! triVerts ) return null;

	const nodesF32 = bvh.nodes;
	const nodesU32 = bvh.nodesU32 || new Uint32Array( nodesF32.buffer, nodesF32.byteOffset, bvh.nodeCount * 8 );
	const triOrder = bvh.triOrder;
	const isReordered = Boolean( bvh.reordered );

	const ox = Array.isArray( rayOrigin ) ? rayOrigin[ 0 ] : rayOrigin.x;
	const oy = Array.isArray( rayOrigin ) ? rayOrigin[ 1 ] : rayOrigin.y;
	const oz = Array.isArray( rayOrigin ) ? rayOrigin[ 2 ] : rayOrigin.z;

	const dx = Array.isArray( rayDir ) ? rayDir[ 0 ] : rayDir.x;
	const dy = Array.isArray( rayDir ) ? rayDir[ 1 ] : rayDir.y;
	const dz = Array.isArray( rayDir ) ? rayDir[ 2 ] : rayDir.z;

	const invDx = Math.abs( dx ) > 1e-12 ? 1.0 / dx : ( dx >= 0.0 ? 1e20 : - 1e20 );
	const invDy = Math.abs( dy ) > 1e-12 ? 1.0 / dy : ( dy >= 0.0 ? 1e20 : - 1e20 );
	const invDz = Math.abs( dz ) > 1e-12 ? 1.0 / dz : ( dz >= 0.0 ? 1e20 : - 1e20 );

	let bestT = tMax;
	let bestU = 0.0;
	let bestV = 0.0;
	let bestTri = - 1;
	let bestBvhTri = - 1;

	if ( ! Number.isFinite( _intersectAABB( nodesF32, 0, ox, oy, oz, invDx, invDy, invDz, bestT ) ) ) {

		return null;

	}

	let sp = 0;
	let nodeIdx = 0;

	while ( true ) {

		const base = nodeIdx * 8;
		const rightOrCount = nodesU32[ base + 7 ];

		if ( ( rightOrCount & INTERNAL_NODE_FLAG ) === 0 ) {

			const first = nodesU32[ base + 3 ];
			const end = first + rightOrCount;

			for ( let k = first; k < end; k ++ ) {

				const ti = isReordered ? k : triOrder[ k ];
				const p = ti * 9;

				const v0x = triVerts[ p ];
				const v0y = triVerts[ p + 1 ];
				const v0z = triVerts[ p + 2 ];
				const e1x = triVerts[ p + 3 ] - v0x;
				const e1y = triVerts[ p + 4 ] - v0y;
				const e1z = triVerts[ p + 5 ] - v0z;
				const e2x = triVerts[ p + 6 ] - v0x;
				const e2y = triVerts[ p + 7 ] - v0y;
				const e2z = triVerts[ p + 8 ] - v0z;

				const hx = dy * e2z - dz * e2y;
				const hy = dz * e2x - dx * e2z;
				const hz = dx * e2y - dy * e2x;

				const det = e1x * hx + e1y * hy + e1z * hz;
				if ( Math.abs( det ) < 1e-9 ) continue;

				const invDet = 1.0 / det;
				const sx = ox - v0x;
				const sy = oy - v0y;
				const sz = oz - v0z;

				const u = ( sx * hx + sy * hy + sz * hz ) * invDet;
				if ( u < - 1e-6 || u > 1.0 + 1e-6 ) continue;

				const qx = sy * e1z - sz * e1y;
				const qy = sz * e1x - sx * e1z;
				const qz = sx * e1y - sy * e1x;

				const v = ( dx * qx + dy * qy + dz * qz ) * invDet;
				if ( v < - 1e-6 || u + v > 1.0 + 1e-6 ) continue;

				const t = ( e2x * qx + e2y * qy + e2z * qz ) * invDet;
				if ( t > tMin && t < bestT ) {

					bestT = t;
					bestU = _clamp( u, 0.0, 1.0 );
					bestV = _clamp( v, 0.0, 1.0 - bestU );
					bestTri = ti;
					bestBvhTri = k;

				}

			}

			if ( sp === 0 ) break;
			sp --;
			nodeIdx = _bvhStack[ sp ];

		} else {

			const leftIdx = nodesU32[ base + 3 ];
			const rightIdx = ( rightOrCount & 0x7fffffff ) >>> 0;

			const dL = _intersectAABB( nodesF32, leftIdx * 8, ox, oy, oz, invDx, invDy, invDz, bestT );
			const dR = _intersectAABB( nodesF32, rightIdx * 8, ox, oy, oz, invDx, invDy, invDz, bestT );

			let nearIdx;
			let nearD;
			let farIdx;
			let farD;

			if ( dL <= dR ) {

				nearIdx = leftIdx;
				nearD = dL;
				farIdx = rightIdx;
				farD = dR;

			} else {

				nearIdx = rightIdx;
				nearD = dR;
				farIdx = leftIdx;
				farD = dL;

			}

			if ( nearD < bestT ) {

				if ( farD < bestT && sp < 64 ) {

					_bvhStack[ sp ] = farIdx;
					sp ++;

				}

				nodeIdx = nearIdx;

			} else if ( sp > 0 ) {

				sp --;
				nodeIdx = _bvhStack[ sp ];

			} else {

				break;

			}

		}

	}

	if ( bestTri < 0 ) return null;

	return {
		hit: true,
		t: bestT,
		u: bestU,
		v: bestV,
		triIndex: bestTri,
		bvhTriIndex: bestBvhTri
	};

}

const _f32View = new Float32Array( 1 );
const _u32View = new Uint32Array( _f32View.buffer );

/**
 * Converts a finite JS float32 number to IEEE-754 binary16 (float16) `u16` bits for
 * hardware-filterable `rgba16float` WebGPU HDRI textures.
 *
 * @private
 * @param {number} value - Input float.
 * @return {number} Unsigned 16-bit IEEE-754 half-float encoding.
 */
function _float32ToFloat16( value ) {

	const clamped = Number.isFinite( value ) ? _clamp( value, - 65504.0, 65504.0 ) : 0.0;
	_f32View[ 0 ] = clamped;
	const bits = _u32View[ 0 ];
	const sign = ( bits >>> 16 ) & 0x8000;
	const exp = ( ( bits >>> 23 ) & 0xff ) - 127 + 15;
	const frac = bits & 0x7fffff;

	if ( exp <= 0 ) {

		if ( exp < - 10 ) return sign;
		const mant = ( frac | 0x800000 ) >>> ( 1 - exp );
		return sign | ( ( mant + 0x1000 ) >>> 13 );

	}

	if ( exp >= 31 ) return sign | 0x7bff;
	return sign | ( ( exp << 10 ) + ( ( frac + 0x1000 ) >>> 13 ) ); // + because rounding up can reach the next exponent

}

/**
 * Packs optional `aoMap` (R), `roughnessMap` (G), and `metalnessMap` (B) textures into a single
 * RGBA8 layer for compact WebGPU `texture_2d_array` binding.
 *
 * @private
 * @param {?Object} aoTex - Ambient occlusion texture (red channel).
 * @param {?Object} roughTex - Roughness texture (green channel).
 * @param {?Object} metalTex - Metalness texture (blue channel).
 * @param {number} size - Square layer resolution.
 * @return {?{ pixels: Uint8Array, hasAO: boolean, hasRough: boolean, hasMetal: boolean }} Packed ARM buffer or `null`.
 */
function _packARMTextureRGBA8( aoTex, roughTex, metalTex, size ) {

	const aoPx = aoTex ? readTexturePixels( aoTex, size ) : null;
	const roughPx = roughTex ? ( roughTex === aoTex ? aoPx : readTexturePixels( roughTex, size ) ) : null;
	const metalPx = metalTex
		? ( metalTex === roughTex ? roughPx : ( metalTex === aoTex ? aoPx : readTexturePixels( metalTex, size ) ) )
		: null;

	if ( ! aoPx && ! roughPx && ! metalPx ) return null;

	// `readTexturePixels()` gives the same arrays until a texture changes
	const known = _armPixels.get( aoPx ?? roughPx ?? metalPx );
	if ( known && known.aoPx === aoPx && known.roughPx === roughPx && known.metalPx === metalPx ) return known.packed;

	const count = size * size;
	const out = new Uint8Array( count * 4 );

	for ( let i = 0; i < count; i ++ ) {

		const o = i * 4;
		out[ o ] = aoPx ? aoPx[ o ] : 255;
		out[ o + 1 ] = roughPx ? roughPx[ o + 1 ] : 255;
		out[ o + 2 ] = metalPx ? metalPx[ o + 2 ] : 255;
		out[ o + 3 ] = 255;

	}

	const packed = {
		pixels: out,
		hasAO: Boolean( aoPx ),
		hasRough: Boolean( roughPx ),
		hasMetal: Boolean( metalPx )
	};

	_armPixels.set( aoPx ?? roughPx ?? metalPx, { aoPx, roughPx, metalPx, packed } );
	return packed;

}

/**
 * Builds a WebGPU-ready equirectangular `rgba16float` HDRI texture plus a 2D `r32float`
 * conditional + marginal Cumulative Distribution Function (CDF) importance-sampling table
 * for unbiased Multiple Importance Sampling (MIS) of real 360° HDRIs (Poly Haven / EXR / Studio HDR).
 *
 * Works identically in Browser and headless Node.js (`DataTexture` `FloatType`/`HalfFloatType`/`UnsignedByteType`).
 *
 * @param {Object} envTexture - Three.js `DataTexture` (e.g. from `HDRLoader`) or `{ data, width, height, flipY }`.
 * @param {Object} [options={}] - Resampling and CDF options.
 * @param {number} [options.maxWidth=1024] - Maximum HDRI GPU width.
 * @param {number} [options.maxHeight=512] - Maximum HDRI GPU height.
 * @param {number} [options.cdfWidth=256] - Importance-sampling CDF grid width (`>= cdfHeight`).
 * @param {number} [options.cdfHeight=128] - Importance-sampling CDF grid height.
 * @return {Object} Packed `{ width, height, halfFloatRGBA, cdfWidth, cdfHeight, cdfTable, totalWeight }`.
 */
function buildEnvMapImportanceData( envTexture, options = {} ) {

	const img = envTexture && envTexture.image ? envTexture.image : envTexture;
	if ( ! img || ! img.data || ! img.width || ! img.height ) {

		throw new Error( 'WebGPUPathTracer.buildEnvMapImportanceData: Expected a DataTexture or image with { data, width, height }.' );

	}

	const srcW = Math.floor( img.width );
	const srcH = Math.floor( img.height );
	const src = img.data;
	const isFloat = src instanceof Float32Array;
	const isU16 = src instanceof Uint16Array;
	const stride = Math.max( 3, Math.round( src.length / ( srcW * srcH ) ) );
	const flipY = envTexture && envTexture.flipY !== undefined ? Boolean( envTexture.flipY ) : true;

	const maxW = Math.max( 16, Math.floor( options.maxWidth || 1024 ) );
	const maxH = Math.max( 8, Math.floor( options.maxHeight || 512 ) );
	const dstW = Math.min( srcW, maxW );
	const dstH = Math.min( srcH, maxH );

	const halfFloatRGBA = new Uint16Array( dstW * dstH * 4 );
	const linRGB = new Float32Array( dstW * dstH * 3 );

	// Clamp extreme single-texel solar spikes safely inside float16 finite headroom
	const readChannel = ( value ) => {

		if ( isFloat ) return _clamp( _finiteOr( value, 0.0 ), 0.0, 5000.0 );
		if ( isU16 ) return _clamp( Math.max( 0.0, float16ToFloat32( value ) ), 0.0, 5000.0 );
		const s = _clamp( value / 255.0, 0.0, 1.0 );
		return s <= 0.04045 ? s / 12.92 : Math.pow( ( s + 0.055 ) / 1.055, 2.4 );

	};

	// Integers have few enough values to convert each of them only once
	const count = isFloat ? 0 : 2 ** ( 8 * src.BYTES_PER_ELEMENT );
	const linears = new Float32Array( count );
	const halves = new Uint16Array( count );
	const columns = new Uint32Array( dstW );
	const one = _float32ToFloat16( 1.0 );

	for ( let i = 0; i < count; i ++ ) {

		linears[ i ] = readChannel( i );
		halves[ i ] = _float32ToFloat16( linears[ i ] );

	}

	for ( let x = 0; x < dstW; x ++ ) columns[ x ] = _clamp( Math.floor( ( x + 0.5 ) / dstW * srcW ), 0, srcW - 1 ) * stride;

	// Resample HDRI so row y=0 is zenith (+Y sky) and row y=dstH-1 is nadir (-Y ground)
	for ( let y = 0, di3 = 0, di4 = 0; y < dstH; y ++ ) {

		const v = ( y + 0.5 ) / dstH;
		const row = _clamp( Math.floor( ( flipY ? ( 1.0 - v ) : v ) * srcH ), 0, srcH - 1 ) * srcW * stride;

		for ( let x = 0; x < dstW; x ++, di4 ++ ) {

			const si = row + columns[ x ];

			for ( let c = 0; c < 3; c ++, di3 ++, di4 ++ ) {

				const value = src[ si + c ];

				if ( isFloat ) {

					linRGB[ di3 ] = readChannel( value );
					halfFloatRGBA[ di4 ] = _float32ToFloat16( linRGB[ di3 ] );

				} else {

					linRGB[ di3 ] = linears[ value ];
					halfFloatRGBA[ di4 ] = halves[ value ];

				}

			}

			halfFloatRGBA[ di4 ] = one;

		}

	}

	// Build 2D Importance Sampling CDF (row y=0..cdfH-1: conditional CDF per row; row y=cdfH: marginal CDF over rows)
	const cdfH = Math.max( 8, Math.min( dstH, Math.floor( options.cdfHeight || ENV_CDF_HEIGHT ) ) );
	const cdfW = Math.max( cdfH, Math.min( dstW, Math.floor( options.cdfWidth || ENV_CDF_WIDTH ) ) );
	const cdfTable = new Float32Array( cdfW * ( cdfH + 1 ) );
	const rowSums = new Float32Array( cdfH );
	let totalWeight = 0.0;

	for ( let y = 0; y < cdfH; y ++ ) {

		const v = ( y + 0.5 ) / cdfH;
		const sinTheta = Math.max( Math.sin( v * Math.PI ), 1e-4 );
		const srcY0 = Math.floor( ( y / cdfH ) * dstH );
		const srcY1 = Math.max( srcY0 + 1, Math.floor( ( ( y + 1 ) / cdfH ) * dstH ) );
		let rowAccum = 0.0;
		const rowOffset = y * cdfW;

		for ( let x = 0; x < cdfW; x ++ ) {

			const srcX0 = Math.floor( ( x / cdfW ) * dstW );
			const srcX1 = Math.max( srcX0 + 1, Math.floor( ( ( x + 1 ) / cdfW ) * dstW ) );
			let lumSum = 0.0;
			let samples = 0;

			for ( let yy = srcY0; yy < srcY1; yy ++ ) {

				for ( let xx = srcX0; xx < srcX1; xx ++ ) {

					const p3 = ( yy * dstW + xx ) * 3;
					lumSum += 0.2126 * linRGB[ p3 ] + 0.7152 * linRGB[ p3 + 1 ] + 0.0722 * linRGB[ p3 + 2 ];
					samples ++;

				}

			}

			const avgLuma = samples > 0 ? ( lumSum / samples ) : 0.0;
			const w = Math.max( avgLuma, 1e-4 ) * sinTheta;
			rowAccum += w;
			cdfTable[ rowOffset + x ] = rowAccum;

		}

		const invRow = rowAccum > 1e-12 ? ( 1.0 / rowAccum ) : 0.0;
		for ( let x = 0; x < cdfW; x ++ ) {

			cdfTable[ rowOffset + x ] = x === cdfW - 1 ? 1.0 : ( cdfTable[ rowOffset + x ] * invRow );

		}

		rowSums[ y ] = rowAccum;
		totalWeight += rowAccum;

	}

	// Extra row y = cdfH holds marginal CDF across columns x = 0..cdfH-1
	const margOffset = cdfH * cdfW;
	let margAccum = 0.0;
	const invTotal = totalWeight > 1e-12 ? ( 1.0 / totalWeight ) : 0.0;

	for ( let y = 0; y < cdfH; y ++ ) {

		margAccum += rowSums[ y ];
		cdfTable[ margOffset + y ] = y === cdfH - 1 ? 1.0 : ( margAccum * invTotal );

	}

	return {
		width: dstW,
		height: dstH,
		halfFloatRGBA,
		cdfWidth: cdfW,
		cdfHeight: cdfH,
		cdfTable,
		totalWeight: Math.max( totalWeight, 1e-6 )
	};

}

/**
 * Puts the vertex colours of the triangles that have them behind the shading of all triangles, and tells each of these
 * triangles where they are.
 *
 * @private
 * @param {Array<?Object>} parts - The geometry and the winding of each part of the scene that has vertex colours.
 * @param {Uint32Array} ends - The number of triangles up to and with each part.
 * @param {Uint32Array} corners - The first corner of each triangle in its geometry.
 * @param {Uint32Array} triOrder - The triangles in the order of the leaves.
 * @param {Float32Array} triPos - Receives the places.
 * @param {Float32Array} triShade - Receives the colours.
 */
function _packVertexColors( parts, ends, corners, triOrder, triPos, triShade ) {

	const places = new Float32Array( triOrder.length );
	const colorsOf = new Map();
	let place = triOrder.length;

	for ( let d = 0, t = 0; d < parts.length; t = ends[ d ++ ] ) {

		if ( parts[ d ] === null ) continue;

		const { geometry, flippedWinding } = parts[ d ];
		const { color } = geometry.attributes;
		const index = geometry.index ? geometry.index.array : null;
		if ( ! colorsOf.has( color ) ) colorsOf.set( color, numbersOf( color, 3 ) );
		const colors = colorsOf.get( color );

		for ( ; t < ends[ d ]; t ++, place ++ ) {

			for ( let i = 0; i < 3; i ++ ) {

				const corner = corners[ t ] + ( flippedWinding ? ( 3 - i ) % 3 : i );
				const from = ( index ? index[ corner ] : corner ) * 3, to = place * TRI_SHADE_STRIDE_FLOATS + i * 4;

				for ( let c = 0; c < 3; c ++ ) triShade[ to + c ] = colors[ from + c ] > 0 ? colors[ from + c ] : 0;

			}

			places[ t ] = place;

		}

	}

	for ( let k = 0; k < triOrder.length; k ++ ) triPos[ k * TRI_POS_STRIDE_FLOATS + 11 ] = places[ triOrder[ k ] ];

}

/**
 * Extracts world-space triangle geometry, smooth vertex normals, UVs, PBR materials + real 2D
 * image texture arrays (`map`, `normalMap`, `roughnessMap`, `aoMap`, `metalnessMap`), negative-fill
 * `LightBlocker` flags, physical lights (`RectAreaLight`, `DirectionalLight`, `PointLight`, bright
 * emissive meshes), and builds a cache-contiguous SAH-BVH ready for WebGPU path tracing.
 *
 * @param {Object} scene - Three.js `Scene` or `Object3D` root.
 * @param {Object} [options={}] - Extraction options.
 * @param {number} [options.maxLeafTris=4] - Maximum triangles per SAH-BVH leaf (`1..8`).
 * @param {number} [options.emissiveLightThreshold=0.5] - Minimum `emissiveIntensity` to register an emissive mesh for direct NEE sampling.
 * @param {number} [options.textureSize=512] - Square resolution for extracted PBR texture array layers (`64..1024`).
 * @param {Object} [options.previous] - What this function returned for a moment shortly before. Its tree and its arrays are
 * used again when the scene still has as many triangles, which is much faster than a new tree. It cannot be used any more.
 * @return {Object} Packed GPU buffers (`bvh`, `triPos`, `triShade`, `materials`, `lights`, `textures`) and scene statistics.
 */
function extractSceneForPathTracing( scene, options = {} ) {

	const maxLeafTris = _clamp( Math.floor( options.maxLeafTris || 4 ), 1, 8 );
	const emissiveThreshold = options.emissiveLightThreshold ?? 0.5;
	const textureSize = _clamp( Math.floor( options.textureSize || DEFAULT_PT_TEXTURE_SIZE ), 64, 1024 );

	if ( scene && typeof scene.updateMatrixWorld === 'function' ) {

		scene.updateMatrixWorld( true );

	}

	const materialMap = new Map();
	const materialList = [];

	// Deduplicated PBR texture array registries (capped cleanly at MAX_PT_TEXTURE_LAYERS)
	const albedoLayerMap = new Map();
	const normalLayerMap = new Map();
	const armLayerMap = new Map();
	const albedoLayers = [];
	const normalLayers = [];
	const armLayers = [];

	function registerAlbedoTexture( tex ) {

		if ( ! tex || ! tex.image ) return - 1;
		const key = tex.uuid || tex;
		if ( albedoLayerMap.has( key ) ) return albedoLayerMap.get( key );
		if ( albedoLayers.length >= MAX_PT_TEXTURE_LAYERS ) return - 1;
		const pixels = readTexturePixels( tex, textureSize );
		if ( ! pixels ) return - 1;
		const layerIdx = albedoLayers.length;
		albedoLayers.push( pixels );
		albedoLayerMap.set( key, layerIdx );
		return layerIdx;

	}

	function registerNormalTexture( tex ) {

		if ( ! tex || ! tex.image ) return - 1;
		const key = tex.uuid || tex;
		if ( normalLayerMap.has( key ) ) return normalLayerMap.get( key );
		if ( normalLayers.length >= MAX_PT_TEXTURE_LAYERS ) return - 1;
		const pixels = readTexturePixels( tex, textureSize );
		if ( ! pixels ) return - 1;
		const layerIdx = normalLayers.length;
		normalLayers.push( pixels );
		normalLayerMap.set( key, layerIdx );
		return layerIdx;

	}

	function registerARMTexture( aoTex, roughTex, metalTex ) {

		if ( ! aoTex && ! roughTex && ! metalTex ) return { layer: - 1, hasAO: false, hasRough: false, hasMetal: false };
		const key = `${ aoTex ? ( aoTex.uuid || 'ao' ) : '-' }|${ roughTex ? ( roughTex.uuid || 'r' ) : '-' }|${ metalTex ? ( metalTex.uuid || 'm' ) : '-' }`;
		if ( armLayerMap.has( key ) ) return armLayerMap.get( key );
		if ( armLayers.length >= MAX_PT_TEXTURE_LAYERS ) return { layer: - 1, hasAO: false, hasRough: false, hasMetal: false };
		const packed = _packARMTextureRGBA8( aoTex, roughTex, metalTex, textureSize );
		if ( ! packed ) return { layer: - 1, hasAO: false, hasRough: false, hasMetal: false };
		const rec = {
			layer: armLayers.length,
			hasAO: packed.hasAO,
			hasRough: packed.hasRough,
			hasMetal: packed.hasMetal
		};
		armLayers.push( packed.pixels );
		armLayerMap.set( key, rec );
		return rec;

	}

	function registerMaterial( mat, instanceTint = null, isCameraInvisibleFlag = false ) {

		const baseKey = mat ? ( mat.uuid || mat ) : '__default__';
		const flagSuffix = isCameraInvisibleFlag ? '#flag' : '';
		const key = instanceTint
			? `${ baseKey }${ flagSuffix }#${ instanceTint.r.toFixed( 3 ) },${ instanceTint.g.toFixed( 3 ) },${ instanceTint.b.toFixed( 3 ) }`
			: `${ baseKey }${ flagSuffix }`;

		if ( materialMap.has( key ) ) return materialMap.get( key );

		const idx = materialList.length;
		materialMap.set( key, idx );

		if ( isCameraInvisibleFlag ) {

			materialList.push( {
				index: idx,
				name: ( mat && mat.name ) || 'LightBlockerFlag',
				albedo: [ 0.0, 0.0, 0.0 ],
				roughness: 1.0,
				emissive: [ 0.0, 0.0, 0.0 ],
				emissiveIntensity: 0.0,
				metalness: 0.0,
				attenuationColor: [ 1.0, 1.0, 1.0 ],
				attenuationDistance: 1000.0,
				transmission: 0.0,
				ior: 1.5,
				clearcoat: 0.0,
				clearcoatRoughness: 0.5,
				proceduralType: PATH_TRACER_MATERIALS.STANDARD,
				dispersion: 0.0,
				proceduralScale: 1.0,
				specularIntensity: 0.0,
				albedoLayer: - 1,
				normalLayer: - 1,
				armLayer: - 1,
				matFlags: PT_MAT_FLAG_CAMERA_INVISIBLE,
				repeatX: 1.0,
				repeatY: 1.0,
				normalScale: 1.0,
				aoMapIntensity: 1.0
			} );
			return idx;

		}

		let ar = 0.8;
		let ag = 0.8;
		let ab = 0.8;

		const ptAlb = mat && mat.userData && mat.userData.ptAlbedo;

		if ( Array.isArray( ptAlb ) && ptAlb.length >= 3 ) {

			ar = _clamp( _finiteOr( Number( ptAlb[ 0 ] ), 0.8 ), 0.0, 1.0 );
			ag = _clamp( _finiteOr( Number( ptAlb[ 1 ] ), 0.8 ), 0.0, 1.0 );
			ab = _clamp( _finiteOr( Number( ptAlb[ 2 ] ), 0.8 ), 0.0, 1.0 );

		} else if ( mat && mat.color && mat.color.isColor ) {

			ar = _clamp( mat.color.r, 0.0, 1.0 );
			ag = _clamp( mat.color.g, 0.0, 1.0 );
			ab = _clamp( mat.color.b, 0.0, 1.0 );

		}

		if ( instanceTint ) {

			ar *= _clamp( instanceTint.r, 0.0, 1.0 );
			ag *= _clamp( instanceTint.g, 0.0, 1.0 );
			ab *= _clamp( instanceTint.b, 0.0, 1.0 );

		}

		const rawRough = ( mat && mat.userData && typeof mat.userData.ptRoughness === 'number' && Number.isFinite( mat.userData.ptRoughness ) )
			? mat.userData.ptRoughness
			: ( mat && typeof mat.roughness === 'number' && Number.isFinite( mat.roughness ) ? mat.roughness : 0.5 );
		const roughness = _clamp( rawRough, 0.015, 1.0 );
		const metalness = mat && typeof mat.metalness === 'number' && Number.isFinite( mat.metalness )
			? _clamp( mat.metalness, 0.0, 1.0 )
			: 0.0;

		let er = 0.0;
		let eg = 0.0;
		let eb = 0.0;
		const emInt = mat && typeof mat.emissiveIntensity === 'number' && Number.isFinite( mat.emissiveIntensity )
			? Math.max( 0.0, mat.emissiveIntensity )
			: 1.0;

		if ( mat && mat.emissive && mat.emissive.isColor ) {

			er = Math.max( 0.0, mat.emissive.r * emInt );
			eg = Math.max( 0.0, mat.emissive.g * emInt );
			eb = Math.max( 0.0, mat.emissive.b * emInt );

		}

		const transmission = mat && typeof mat.transmission === 'number' && Number.isFinite( mat.transmission )
			? _clamp( mat.transmission, 0.0, 1.0 )
			: 0.0;

		let tr = 1.0;
		let tg = 1.0;
		let tb = 1.0;
		let hasTintedAttenuation = false;

		if ( mat && mat.attenuationColor && mat.attenuationColor.isColor ) {

			tr = _clamp( mat.attenuationColor.r, 0.001, 1.0 );
			tg = _clamp( mat.attenuationColor.g, 0.001, 1.0 );
			tb = _clamp( mat.attenuationColor.b, 0.001, 1.0 );
			hasTintedAttenuation = ( tr < 0.999 || tg < 0.999 || tb < 0.999 );

		}

		const rawAttenDist = mat && typeof mat.attenuationDistance === 'number' ? mat.attenuationDistance : Infinity;
		const attenuationDistance = Number.isFinite( rawAttenDist ) && rawAttenDist > 1e-4
			? rawAttenDist
			: ( hasTintedAttenuation ? 2.0 : 1000.0 );

		const ior = mat && typeof mat.ior === 'number' && Number.isFinite( mat.ior )
			? _clamp( mat.ior, 1.0, 3.0 )
			: 1.5;

		const clearcoat = mat && typeof mat.clearcoat === 'number' && Number.isFinite( mat.clearcoat )
			? _clamp( mat.clearcoat, 0.0, 1.0 )
			: 0.0;

		const clearcoatRoughness = mat && typeof mat.clearcoatRoughness === 'number' && Number.isFinite( mat.clearcoatRoughness )
			? _clamp( mat.clearcoatRoughness, 0.015, 1.0 )
			: 0.08;

		// Extract real 2D PBR texture maps (Poly Haven 2K scans, ImageToPBR, MicroDetailPBR, 2D Faces)
		const albedoSource = ( mat && ( mat.map || mat.emissiveMap ) ) || null;
		const albedoLayer = albedoSource ? registerAlbedoTexture( albedoSource ) : - 1;
		const normalLayer = mat && mat.normalMap ? registerNormalTexture( mat.normalMap ) : - 1;
		const armRec = mat ? registerARMTexture( mat.aoMap || null, mat.roughnessMap || null, mat.metalnessMap || null ) : { layer: - 1, hasAO: false, hasRough: false, hasMetal: false };
		const hasImageMaps = albedoLayer >= 0 || normalLayer >= 0 || armRec.layer >= 0;

		let matFlags = 0;
		if ( armRec.hasRough ) matFlags |= PT_MAT_FLAG_HAS_ROUGHNESS;
		if ( armRec.hasAO ) matFlags |= PT_MAT_FLAG_HAS_AO;
		if ( armRec.hasMetal ) matFlags |= PT_MAT_FLAG_HAS_METALNESS;
		const isSrgbMap = albedoSource && ( albedoSource.colorSpace === 'srgb' || albedoSource.colorSpace === 'srgb-linear' ? albedoSource.colorSpace === 'srgb' : true );
		if ( albedoLayer >= 0 && isSrgbMap ) matFlags |= PT_MAT_FLAG_SRGB_ALBEDO;
		if ( albedoLayer >= 0 && mat && mat.emissiveMap ) matFlags |= PT_MAT_FLAG_EMISSIVE_MAP;
		if ( albedoLayer >= 0 && mat && ( mat.transparent === true || ( typeof mat.alphaTest === 'number' && mat.alphaTest > 0 ) ) ) {

			matFlags |= PT_MAT_FLAG_ALPHA_CUTOUT;

		}

		const primaryTex = ( mat && ( mat.map || mat.normalMap || mat.roughnessMap ) ) || null;
		const hexUniforms = mat && mat.userData && mat.userData.hexTilingUniforms;
		const hexScale = hexUniforms && hexUniforms.scale && typeof hexUniforms.scale.value === 'number'
			? hexUniforms.scale.value
			: 1.0;
		const repeatX = primaryTex && primaryTex.repeat ? _finiteOr( primaryTex.repeat.x, 1.0 ) * hexScale : hexScale;
		const repeatY = primaryTex && primaryTex.repeat ? _finiteOr( primaryTex.repeat.y, 1.0 ) * hexScale : hexScale;
		const normalScale = mat && mat.normalScale
			? _clamp( _finiteOr( typeof mat.normalScale === 'number' ? mat.normalScale : mat.normalScale.x, 1.0 ), 0.0, 4.0 )
			: 1.0;
		const aoMapIntensity = mat && typeof mat.aoMapIntensity === 'number' && Number.isFinite( mat.aoMapIntensity )
			? _clamp( mat.aoMapIntensity, 0.0, 2.0 )
			: 1.0;

		const proceduralType = _resolveProceduralType( mat, hasImageMaps );
		const rawDispersion = ( mat && mat.userData && typeof mat.userData.dispersion === 'number' && Number.isFinite( mat.userData.dispersion ) )
			? mat.userData.dispersion
			: ( mat && typeof mat.dispersion === 'number' && Number.isFinite( mat.dispersion ) ? mat.dispersion : 0.0 );
		const dispersion = _clamp( rawDispersion, 0.0, 2.0 );

		const proceduralScale = mat && mat.userData && typeof mat.userData.ptProceduralScale === 'number' && mat.userData.ptProceduralScale > 0
			? mat.userData.ptProceduralScale
			: 1.0;

		const specularIntensity = mat && typeof mat.specularIntensity === 'number' && Number.isFinite( mat.specularIntensity )
			? _clamp( mat.specularIntensity, 0.0, 2.0 )
			: ( mat && ( mat.isMeshLambertMaterial || mat.isMeshLambertNodeMaterial ) ? 0.0 : 1.0 );

		materialList.push( {
			index: idx,
			name: mat ? ( mat.name || '' ) : 'default',
			albedo: [ ar, ag, ab ],
			roughness,
			emissive: [ er, eg, eb ],
			emissiveIntensity: emInt,
			metalness,
			attenuationColor: [ tr, tg, tb ],
			attenuationDistance,
			transmission,
			ior,
			clearcoat,
			clearcoatRoughness,
			proceduralType,
			dispersion,
			proceduralScale,
			specularIntensity,
			albedoLayer,
			normalLayer,
			armLayer: armRec.layer,
			matFlags,
			repeatX,
			repeatY,
			normalScale,
			aoMapIntensity
		} );

		return idx;

	}

	const triangles = new SceneTriangles( { shading: true } );
	const drawMaterials = []; // the material of each part that `triangles` has
	const drawColors = []; // its geometry, when it has vertex colours
	const lightList = [];

	function addMesh( mesh, worldMatrix, instanceTint, isCameraInvisibleFlag = false ) {

		const { geometry, material } = mesh;
		const posAttr = geometry && geometry.attributes ? geometry.attributes.position : null;
		if ( ! posAttr || posAttr.count < 3 ) return;

		const flippedWinding = worldMatrix.determinant() < 0.0;
		const groups = Array.isArray( material ) && geometry.groups && geometry.groups.length > 0
			? geometry.groups
			: [ { start: 0, count: Infinity, materialIndex: 0 } ];

		for ( const grp of groups ) {

			const mat = Array.isArray( material ) ? ( material[ grp.materialIndex ] || material[ 0 ] ) : material;
			if ( mat && mat.visible === false ) continue;

			const start = Math.max( 0, grp.start || 0 );
			triangles.add( mesh, worldMatrix, start, start + ( grp.count ?? Infinity ), flippedWinding );
			drawMaterials.push( registerMaterial( mat, instanceTint, isCameraInvisibleFlag ) );

			const { color } = geometry.attributes;
			drawColors.push( mat && mat.vertexColors === true && color && color.count >= posAttr.count ? { geometry, flippedWinding } : null );

		}

	}

	function visit( obj ) {

		if ( ! obj || obj.visible === false ) return;

		if ( obj.isInstancedMesh && obj.geometry ) {

			forEachInstance( obj, ( matrix, i ) => {

				if ( obj.instanceColor ) obj.getColorAt( i, _cTmp );
				addMesh( obj, matrix, obj.instanceColor ? _cTmp : null );

			} );

		} else if ( obj.isMesh && obj.geometry ) {

			if ( obj.userData && obj.userData.ptSkip ) {

				// Explicitly excluded helper / volume / overlay mesh

			} else {

				const isNegFillFlag = Boolean(
					( obj.isLightBlocker === true && obj.mode === 'flag' ) ||
					( obj.material && ! Array.isArray( obj.material ) && obj.material.colorWrite === false && obj.castShadow === true )
				);
				addMesh( obj, obj.matrixWorld, null, isNegFillFlag );

			}

		} else if ( obj.isRectAreaLight ) {

			const w = Math.max( 1e-3, _finiteOr( obj.width, 1.0 ) );
			const h = Math.max( 1e-3, _finiteOr( obj.height, 1.0 ) );
			const intensity = Math.max( 0.0, _finiteOr( obj.intensity, 1.0 ) );

			if ( intensity > 1e-5 ) {

				_pTmp.setFromMatrixPosition( obj.matrixWorld );
				_uTmp.set( 1.0, 0.0, 0.0 ).transformDirection( obj.matrixWorld );
				_vTmp.set( 0.0, 1.0, 0.0 ).transformDirection( obj.matrixWorld );

				// Compute true world scale along local X & Y axes
				const sx = Math.hypot( obj.matrixWorld.elements[ 0 ], obj.matrixWorld.elements[ 1 ], obj.matrixWorld.elements[ 2 ] );
				const sy = Math.hypot( obj.matrixWorld.elements[ 4 ], obj.matrixWorld.elements[ 5 ], obj.matrixWorld.elements[ 6 ] );
				_uTmp.multiplyScalar( w * 0.5 * sx );
				_vTmp.multiplyScalar( h * 0.5 * sy );

				// Three.js RectAreaLight emits along local -Z. Orient vHalf so cross(uHalf, vHalf) aligns with world -Z.
				_dTmp.set( 0.0, 0.0, - 1.0 ).transformDirection( obj.matrixWorld ).normalize();
				_fn.crossVectors( _uTmp, _vTmp );
				if ( _fn.dot( _dTmp ) < 0.0 ) {

					_vTmp.negate();
					_fn.negate();

				}

				const area = Math.max( 1e-5, 4.0 * _fn.length() );
				const c = obj.color && obj.color.isColor ? obj.color : _cTmp.setRGB( 1, 1, 1 );
				const twoSided = obj.userData && obj.userData.twoSided ? 1.0 : 0.0;

				lightList.push( {
					type: 0,
					typeName: 'RECT_AREA',
					name: obj.name || '',
					position: [ _pTmp.x, _pTmp.y, _pTmp.z ],
					uHalf: [ _uTmp.x, _uTmp.y, _uTmp.z ],
					vHalf: [ _vTmp.x, _vTmp.y, _vTmp.z ],
					normal: [ _dTmp.x, _dTmp.y, _dTmp.z ],
					area,
					radius: 0.0,
					emission: [ c.r * intensity, c.g * intensity, c.b * intensity ],
					twoSided
				} );

			}

		} else if ( obj.isDirectionalLight ) {

			const intensity = Math.max( 0.0, _finiteOr( obj.intensity, 1.0 ) );

			if ( intensity > 1e-5 ) {

				_pTmp.setFromMatrixPosition( obj.matrixWorld );

				if ( obj.target && obj.target.matrixWorld ) {

					_vTmp.setFromMatrixPosition( obj.target.matrixWorld );
					_dTmp.subVectors( _pTmp, _vTmp );

				} else {

					_dTmp.copy( _pTmp );

				}

				if ( _dTmp.lengthSq() < 1e-8 ) _dTmp.set( 0.5, 0.7, 0.5 );
				_dTmp.normalize();

				const angularRadius = _clamp(
					obj.userData && typeof obj.userData.angularRadius === 'number' ? obj.userData.angularRadius : 0.025,
					0.002,
					0.5
				);
				const c = obj.color && obj.color.isColor ? obj.color : _cTmp.setRGB( 1, 1, 1 );

				lightList.push( {
					type: 1,
					typeName: 'DIRECTIONAL',
					name: obj.name || '',
					position: [ _pTmp.x, _pTmp.y, _pTmp.z ],
					uHalf: [ _dTmp.x, _dTmp.y, _dTmp.z ],
					vHalf: [ 0.0, 0.0, 0.0 ],
					normal: [ _dTmp.x, _dTmp.y, _dTmp.z ],
					area: 0.0,
					radius: angularRadius,
					emission: [ c.r * intensity, c.g * intensity, c.b * intensity ],
					twoSided: 0.0
				} );

			}

		} else if ( obj.isSpotLight ) {

			// Skip AreaLightShadowRig's internal rasterizer shadow-proxy spotlight because the path tracer
			// already traces the sibling RectAreaLight natively with exact soft area shadows & MIS!
			const isAreaShadowProxy = Boolean( obj.parent && obj.parent.isAreaLightShadowRig === true && obj.parent.shadowLight === obj );
			const intensity = isAreaShadowProxy ? 0.0 : Math.max( 0.0, _finiteOr( obj.intensity, 1.0 ) );

			if ( intensity > 1e-5 ) {

				_pTmp.setFromMatrixPosition( obj.matrixWorld );
				if ( obj.target && obj.target.matrixWorld ) {

					_vTmp.setFromMatrixPosition( obj.target.matrixWorld );
					_dTmp.subVectors( _vTmp, _pTmp );

				} else {

					_dTmp.set( 0, - 1, 0 ).transformDirection( obj.matrixWorld );

				}

				if ( _dTmp.lengthSq() < 1e-8 ) _dTmp.set( 0, - 1, 0 );
				_dTmp.normalize();

				const radius = Math.max( 0.01, obj.userData && typeof obj.userData.radius === 'number' ? obj.userData.radius : 0.14 );
				const angle = _clamp( _finiteOr( obj.angle, Math.PI / 4 ), 0.02, Math.PI * 0.49 );
				const penumbra = _clamp( _finiteOr( obj.penumbra, 0.35 ), 0.0, 1.0 );
				const cosOuter = Math.cos( angle );
				const cosInner = Math.cos( angle * ( 1.0 - penumbra ) );
				const c = obj.color && obj.color.isColor ? obj.color : _cTmp.setRGB( 1, 1, 1 );

				lightList.push( {
					type: 4,
					typeName: 'SPOT',
					name: obj.name || '',
					position: [ _pTmp.x, _pTmp.y, _pTmp.z ],
					uHalf: [ _dTmp.x, _dTmp.y, _dTmp.z ],
					vHalf: [ cosOuter, cosInner, 0.0 ],
					normal: [ _dTmp.x, _dTmp.y, _dTmp.z ],
					area: Math.PI * radius * radius,
					radius,
					emission: [ c.r * intensity, c.g * intensity, c.b * intensity ],
					twoSided: 0.0
				} );

			}

		} else if ( obj.isPointLight ) {

			const intensity = Math.max( 0.0, _finiteOr( obj.intensity, 1.0 ) );

			if ( intensity > 1e-5 ) {

				_pTmp.setFromMatrixPosition( obj.matrixWorld );
				const radius = Math.max(
					0.01,
					obj.userData && typeof obj.userData.radius === 'number' ? obj.userData.radius : 0.15
				);
				const c = obj.color && obj.color.isColor ? obj.color : _cTmp.setRGB( 1, 1, 1 );

				lightList.push( {
					type: 2,
					typeName: 'POINT',
					name: obj.name || '',
					position: [ _pTmp.x, _pTmp.y, _pTmp.z ],
					uHalf: [ 0.0, 0.0, 0.0 ],
					vHalf: [ 0.0, 0.0, 0.0 ],
					normal: [ 0.0, 1.0, 0.0 ],
					area: 4.0 * Math.PI * radius * radius,
					radius,
					emission: [ c.r * intensity, c.g * intensity, c.b * intensity ],
					twoSided: 0.0
				} );

			}

		}

		const children = obj.children;
		if ( children ) {

			for ( let i = 0; i < children.length; i ++ ) visit( children[ i ] );

		}

	}

	if ( scene ) visit( scene );

	const { count: triCount, points, normals, uvs, areas, corners, ends } = triangles.build();

	// Add strongest emissive triangles into remaining light slots for direct NEE sampling
	const strongest = [];
	const slots = MAX_LIGHTS - lightList.length;

	for ( let d = 0, t = 0; d < ends.length; t = ends[ d ++ ] ) {

		const { emissive, emissiveIntensity, matFlags } = materialList[ drawMaterials[ d ] ];
		const strength = emissive[ 0 ] + emissive[ 1 ] + emissive[ 2 ];
		if ( ! ( strength > 1e-4 && emissiveIntensity >= emissiveThreshold && ( matFlags & ( PT_MAT_FLAG_EMISSIVE_MAP | PT_MAT_FLAG_ALPHA_CUTOUT ) ) === 0 ) ) continue;

		for ( ; t < ends[ d ]; t ++ ) {

			const power = strength * areas[ t ];
			if ( strongest.length >= slots && ! ( slots > 0 && power > strongest[ slots - 1 ].power ) ) continue;

			let place = strongest.length;
			while ( place > 0 && power > strongest[ place - 1 ].power ) place --;
			strongest.splice( place, 0, { power, triangle: t, emission: [ ...emissive ] } );
			if ( strongest.length > slots ) strongest.pop();

		}

	}

	// The material and the light of each triangle
	const marks = new Float32Array( triCount * 2 );
	for ( let d = 0, t = 0; d < ends.length; d ++ ) for ( ; t < ends[ d ]; t ++ ) marks[ t * 2 ] = drawMaterials[ d ];

	strongest.forEach( ( { triangle, emission }, i ) => {

		marks[ triangle * 2 + 1 ] = lightList.length + 1;
		const [ ax, ay, az, bx, by, bz, cx, cy, cz ] = points.subarray( triangle * 9, triangle * 9 + 9 );

		lightList.push( {
			type: 3,
			typeName: 'EMISSIVE_TRI',
			name: `emissive_${ i }`,
			position: [ ax, ay, az ],
			uHalf: [ bx - ax, by - ay, bz - az ],
			vHalf: [ cx - ax, cy - ay, cz - az ],
			normal: [ 0.0, 1.0, 0.0 ],
			area: areas[ triangle ],
			radius: 0.0,
			emission,
			twoSided: 1.0
		} );

	} );

	// Ensure at least 1 default material exists for valid GPU buffer binding
	if ( materialList.length === 0 ) registerMaterial( null, null );

	// Pack triangles in cache-contiguous BVH leaf order, in the tree of the last moment as long as it is good
	const shapes = [ points, normals, uvs, areas, marks ];
	const coloredCount = drawColors.reduce( ( sum, colors, d ) => sum + ( colors ? ends[ d ] - ( d > 0 ? ends[ d - 1 ] : 0 ) : 0 ), 0 );
	const shadeLength = Math.max( 1, triCount + coloredCount ) * TRI_SHADE_STRIDE_FLOATS;
	const last = options.previous && triCount > 0 && options.previous.triCount === triCount && options.previous.triShade.length === shadeLength ? options.previous : null;
	const { reorderedVerts, triPos, triShade } = last ?? {
		reorderedVerts: new Float32Array( Math.max( 1, triCount ) * 9 ),
		triPos: new Float32Array( Math.max( 1, triCount ) * TRI_POS_STRIDE_FLOATS ),
		triShade: new Float32Array( shadeLength )
	};
	const packed = [ reorderedVerts, triPos, triShade.subarray( 0, triCount * TRI_SHADE_STRIDE_FLOATS ) ];
	let bvh = null;

	if ( last !== null ) {

		const work = ( last.bvh.work ?? 1 ) * _packTriangles( last.bvh, shapes, packed, true );
		if ( work > 0 && work < MAX_TREE_WORK ) bvh = Object.assign( last.bvh, { work } );

	}

	if ( bvh === null ) {

		bvh = buildBVH_SAH( points, triCount, maxLeafTris );
		if ( triCount > 0 ) _packTriangles( bvh, shapes, packed, false );

	}

	if ( coloredCount > 0 ) _packVertexColors( drawColors, ends, corners, bvh.triOrder, triPos, triShade );

	// Pack MaterialData buffer (7 * vec4<f32> = 28 floats / 112 bytes per material)
	const materialBuffer = new Float32Array( materialList.length * MATERIAL_STRIDE_FLOATS );

	for ( let i = 0; i < materialList.length; i ++ ) {

		const m = materialList[ i ];
		const b = i * MATERIAL_STRIDE_FLOATS;
		materialBuffer[ b ] = m.albedo[ 0 ];
		materialBuffer[ b + 1 ] = m.albedo[ 1 ];
		materialBuffer[ b + 2 ] = m.albedo[ 2 ];
		materialBuffer[ b + 3 ] = m.roughness;

		materialBuffer[ b + 4 ] = m.emissive[ 0 ];
		materialBuffer[ b + 5 ] = m.emissive[ 1 ];
		materialBuffer[ b + 6 ] = m.emissive[ 2 ];
		materialBuffer[ b + 7 ] = m.metalness;

		materialBuffer[ b + 8 ] = m.attenuationColor[ 0 ];
		materialBuffer[ b + 9 ] = m.attenuationColor[ 1 ];
		materialBuffer[ b + 10 ] = m.attenuationColor[ 2 ];
		materialBuffer[ b + 11 ] = m.transmission;

		materialBuffer[ b + 12 ] = m.ior;
		materialBuffer[ b + 13 ] = m.clearcoat;
		materialBuffer[ b + 14 ] = m.clearcoatRoughness;
		materialBuffer[ b + 15 ] = m.proceduralType;

		materialBuffer[ b + 16 ] = m.attenuationDistance;
		materialBuffer[ b + 17 ] = m.dispersion;
		materialBuffer[ b + 18 ] = m.proceduralScale;
		materialBuffer[ b + 19 ] = m.specularIntensity;

		materialBuffer[ b + 20 ] = m.albedoLayer;
		materialBuffer[ b + 21 ] = m.normalLayer;
		materialBuffer[ b + 22 ] = m.armLayer;
		materialBuffer[ b + 23 ] = m.matFlags;

		materialBuffer[ b + 24 ] = m.repeatX;
		materialBuffer[ b + 25 ] = m.repeatY;
		materialBuffer[ b + 26 ] = m.normalScale;
		materialBuffer[ b + 27 ] = m.aoMapIntensity;

	}

	// Pack LightData buffer (4 * vec4<f32> = 16 floats / 64 bytes per light, capped at MAX_LIGHTS)
	const cappedLights = lightList.slice( 0, MAX_LIGHTS );
	const allocLights = Math.max( 1, cappedLights.length );
	const lightBuffer = new Float32Array( allocLights * LIGHT_STRIDE_FLOATS );
	let primaryDirectionalLight = null;

	for ( let i = 0; i < cappedLights.length; i ++ ) {

		const l = cappedLights[ i ];
		if ( l.type === 1 && primaryDirectionalLight === null ) primaryDirectionalLight = l;

		const b = i * LIGHT_STRIDE_FLOATS;
		lightBuffer[ b ] = l.position[ 0 ];
		lightBuffer[ b + 1 ] = l.position[ 1 ];
		lightBuffer[ b + 2 ] = l.position[ 2 ];
		lightBuffer[ b + 3 ] = l.type;

		lightBuffer[ b + 4 ] = l.uHalf[ 0 ];
		lightBuffer[ b + 5 ] = l.uHalf[ 1 ];
		lightBuffer[ b + 6 ] = l.uHalf[ 2 ];
		lightBuffer[ b + 7 ] = l.radius;

		lightBuffer[ b + 8 ] = l.vHalf[ 0 ];
		lightBuffer[ b + 9 ] = l.vHalf[ 1 ];
		lightBuffer[ b + 10 ] = l.vHalf[ 2 ];
		lightBuffer[ b + 11 ] = l.area;

		lightBuffer[ b + 12 ] = l.emission[ 0 ];
		lightBuffer[ b + 13 ] = l.emission[ 1 ];
		lightBuffer[ b + 14 ] = l.emission[ 2 ];
		lightBuffer[ b + 15 ] = l.twoSided;

	}

	return {
		bvh,
		rawTriVerts: points,
		reorderedVerts,
		triPos,
		triShade,
		materials: materialBuffer,
		lights: lightBuffer,
		textures: {
			size: textureSize,
			albedoLayers,
			normalLayers,
			armLayers
		},
		materialList,
		lightList: cappedLights,
		primaryDirectionalLight,
		triCount,
		nodeCount: bvh.nodeCount,
		materialCount: materialList.length,
		lightCount: cappedLights.length,
		albedoLayerCount: albedoLayers.length,
		normalLayerCount: normalLayers.length,
		armLayerCount: armLayers.length
	};

}

/**
 * Generates the native WebGPU WGSL Compute Path Tracer shader source (`@workgroup_size(8, 8)`).
 *
 * Implements:
 * - Owen-scrambled Sobol points for every decision of a path, R2 sub-pixel AA jitter & thin-lens concentric disk DoF
 * - Near-child-first iterative SAH-BVH traversal (`array<u32, 64>`) + Möller-Trumbore intersection
 * - Smooth barycentric normal interpolation + geometric normal offset (shadow-terminator safe)
 * - 8 world-space 3D procedural micro-detail materials (`TRAVERTINE_ASHLAR`, `BOARD_CONCRETE`,
 *   `BRUSHED_METAL`, `DARK_WALNUT`, `HAMMERED_BRONZE`, `CARBON_TWILL`, `CHECKER_MARBLE`, `STANDARD`)
 * - Physical OpenPBR / Disney BSDF: Heitz 2018 GGX VNDF specular & dual-lobe clearcoat,
 *   dielectric glass with Beer-Lambert absorption & hero-wavelength chromatic dispersion,
 *   cosine-weighted multi-bounce diffuse GI, Russian Roulette, firefly clamping
 * - Multiple scattering compensation (Turquin 2019): rough metals keep their brightness
 * - Next Event Estimation (NEE) with Power-Heuristic MIS for `RectAreaLight`, `DirectionalLight`,
 *   `PointLight`, emissive triangles, and procedural sun disk + glass-transmissive colored shadows
 * - 5 analytic HDR studio & architectural environment domes
 * - Primary hit G-Buffer output (albedo, world normal, linear depth) for À-Trous denoising
 *
 * @return {string} Complete valid WGSL compute shader source.
 */
function generatePathTracerWGSL() {

	return /* wgsl */ `
// Rusty3JS v0.9.0 Native WebGPU SAH-BVH Monte Carlo Path Tracer

const PI: f32 = 3.14159265359;
const TWO_PI: f32 = 6.28318530718;
const INV_PI: f32 = 0.31830988618;
const INTERNAL_FLAG: u32 = 0x80000000u;

struct PathTracerUniforms {
	width: u32,
	height: u32,
	sampleIndex: u32,
	samplesPerDispatch: u32,

	maxBounces: u32,
	triCount: u32,
	lightCount: u32,
	envType: u32,

	camPos: vec3<f32>,
	aperture: f32,

	camRight: vec3<f32>,
	focusDistance: f32,

	camUp: vec3<f32>,
	halfWidth: f32,

	camForward: vec3<f32>,
	halfHeight: f32,

	sunDir: vec3<f32>,
	sunAngularRadius: f32,

	sunRadiance: vec3<f32>,
	indirectClamp: f32,

	envIntensity: f32,
	isOrtho: u32,
	frameSeed: u32,
	hasSceneSun: u32,

	hasEnvMap: u32,
	envCdfWidth: u32,
	envCdfHeight: u32,
	envRotation: f32,

	envTotalWeight: f32,
	envBgIntensity: f32,
	halfEnd: u32,
	_pad0: f32,

	ggxEnergy: array<vec4<f32>, 64>,
	ggxFlat: array<vec4<f32>, 64>,
};

struct BVHNode {
	bmin: vec3<f32>,
	leftOrFirst: u32,
	bmax: vec3<f32>,
	rightOrCount: u32,
};

struct TriPos {
	v0Mat: vec4<f32>,
	e1Pad: vec4<f32>,
	e2Colors: vec4<f32>, // w: where the vertex colours are in triShade, or 0
};

struct TriShade {
	n0U0: vec4<f32>,
	n1V0: vec4<f32>,
	n2U1: vec4<f32>,
	uvExtra: vec4<f32>,
};

struct MaterialData {
	albedoRoughness: vec4<f32>,
	emissiveMetal: vec4<f32>,
	attenuationTrans: vec4<f32>,
	opticalParams: vec4<f32>,
	extraParams: vec4<f32>,
	texIndices: vec4<f32>,
	texTransform: vec4<f32>,
};

struct LightData {
	posKind: vec4<f32>,
	uAxisRadius: vec4<f32>,
	vAxisArea: vec4<f32>,
	colorAux: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u: PathTracerUniforms;
@group(0) @binding(1) var<storage, read> bvhNodes: array<BVHNode>;
@group(0) @binding(2) var<storage, read> triPos: array<TriPos>;
@group(0) @binding(3) var<storage, read> triShade: array<TriShade>;
@group(0) @binding(4) var<storage, read> materials: array<MaterialData>;
@group(0) @binding(5) var<storage, read> lights: array<LightData>;
@group(0) @binding(6) var<storage, read_write> accumBuffer: array<vec4<f32>>;
@group(0) @binding(7) var<storage, read_write> gbufAlbedo: array<vec4<f32>>;
@group(0) @binding(8) var<storage, read_write> gbufNormalDepth: array<vec4<f32>>;

// Group 1: Hardware-filtered 2D PBR Texture Arrays + Real 360° HDRI + 2D Importance CDF (0 extra storage buffers!)
@group(1) @binding(0) var texSampler: sampler;
@group(1) @binding(1) var albedoArray: texture_2d_array<f32>;
@group(1) @binding(2) var normalArray: texture_2d_array<f32>;
@group(1) @binding(3) var armArray: texture_2d_array<f32>;
@group(1) @binding(4) var envSampler: sampler;
@group(1) @binding(5) var envMapTex: texture_2d<f32>;
@group(1) @binding(6) var envCdfTex: texture_2d<f32>;

// ============================================================================
// PCG Hash, Owen-Scrambled Sobol Points & R2 Quasirandom Utilities
// ============================================================================

fn pcgHash( v: u32 ) -> u32 {
	let state = v * 747796405u + 2891336453u;
	let word = ( ( state >> ( ( state >> 28u ) + 4u ) ) ^ state ) * 277803737u;
	return ( word >> 22u ) ^ word;
}

// Owen scrambling of the reversed bits of v (Laine & Karras 2011, constants by Vegdahl)
fn owenHash( v: u32, seed: u32 ) -> u32 {
	var x = v ^ ( v * 0x3d20adeau );
	x = ( x + seed ) * ( ( seed >> 16u ) | 1u );
	x = x ^ ( x * 0x05526c56u );
	return x ^ ( x * 0x53a22864u );
}

var<private> pathSeed: u32;
var<private> pathIndex: u32;

// Two random numbers for decision "dim" of the path. Over the samples of a pixel they are the first two dimensions of
// Sobol, shuffled and Owen-scrambled for each pixel and decision (Burley 2020, "Practical Hash-based Owen Scrambling").
fn sample2D( dim: u32 ) -> vec2<f32> {
	let seed = pcgHash( pathSeed + dim * 0x9e3779b9u );
	let i = reverseBits( owenHash( reverseBits( pathIndex ), seed ) );
	var j = i ^ ( i >> 16u );
	j = j ^ ( ( j & 0xff00ff00u ) >> 8u );
	j = j ^ ( ( j & 0xf0f0f0f0u ) >> 4u );
	j = j ^ ( ( j & 0xccccccccu ) >> 2u );
	j = j ^ ( ( j & 0xaaaaaaaau ) >> 1u );
	let x = reverseBits( owenHash( i, pcgHash( seed ^ 0x55555555u ) ) );
	let y = reverseBits( owenHash( j, pcgHash( seed ^ 0xaaaaaaaau ) ) );
	return vec2<f32>( f32( x >> 8u ), f32( y >> 8u ) ) * ( 1.0 / 16777216.0 );
}

fn r2Sequence( idx: u32 ) -> vec2<f32> {
	let n = f32( idx + 1u );
	return fract( vec2<f32>( n * 0.7548776662, n * 0.5698402910 ) );
}

fn safeNormalize( v: vec3<f32> ) -> vec3<f32> {
	let lenSq = dot( v, v );
	if ( lenSq > 1e-12 ) {
		return v * inverseSqrt( lenSq );
	}
	return vec3<f32>( 0.0, 1.0, 0.0 );
}

fn sanitizeVec3( c: vec3<f32>, maxVal: f32 ) -> vec3<f32> {
	let rx = select( 0.0, min( c.x, maxVal ), ( c.x >= 0.0 ) && ( c.x <= 1e7 ) );
	let ry = select( 0.0, min( c.y, maxVal ), ( c.y >= 0.0 ) && ( c.y <= 1e7 ) );
	let rz = select( 0.0, min( c.z, maxVal ), ( c.z >= 0.0 ) && ( c.z <= 1e7 ) );
	return vec3<f32>( rx, ry, rz );
}

fn luminance( c: vec3<f32> ) -> f32 {
	return dot( c, vec3<f32>( 0.2126, 0.7152, 0.0722 ) );
}

// Duff et al. 2017 branchless orthonormal basis
struct ONB {
	t: vec3<f32>,
	b: vec3<f32>,
	n: vec3<f32>,
};

fn buildONB( n: vec3<f32> ) -> ONB {
	let s = select( - 1.0, 1.0, n.z >= 0.0 );
	let a = - 1.0 / ( s + n.z );
	let b = n.x * n.y * a;
	let tangent = vec3<f32>( 1.0 + s * n.x * n.x * a, s * b, - s * n.x );
	let bitangent = vec3<f32>( b, s + n.y * n.y * a, - n.y );
	return ONB( tangent, bitangent, n );
}

fn toWorld( basis: ONB, localDir: vec3<f32> ) -> vec3<f32> {
	return basis.t * localDir.x + basis.b * localDir.y + basis.n * localDir.z;
}

fn toLocal( basis: ONB, worldDir: vec3<f32> ) -> vec3<f32> {
	return vec3<f32>( dot( worldDir, basis.t ), dot( worldDir, basis.b ), dot( worldDir, basis.n ) );
}

// Shirley & Chiu concentric disk mapping for physical optical bokeh
fn sampleConcentricDisk( u1: f32, u2: f32 ) -> vec2<f32> {
	let sx = 2.0 * u1 - 1.0;
	let sy = 2.0 * u2 - 1.0;
	if ( sx == 0.0 && sy == 0.0 ) {
		return vec2<f32>( 0.0, 0.0 );
	}
	var r: f32;
	var theta: f32;
	if ( abs( sx ) > abs( sy ) ) {
		r = sx;
		theta = ( PI * 0.25 ) * ( sy / sx );
	} else {
		r = sy;
		theta = ( PI * 0.5 ) - ( PI * 0.25 ) * ( sx / sy );
	}
	return vec2<f32>( r * cos( theta ), r * sin( theta ) );
}

fn sampleCosineHemisphere( u1: f32, u2: f32 ) -> vec3<f32> {
	let r = sqrt( max( u1, 0.0 ) );
	let phi = TWO_PI * u2;
	let z = sqrt( max( 0.0, 1.0 - u1 ) );
	return vec3<f32>( r * cos( phi ), r * sin( phi ), z );
}

fn sampleConeUniform( dir: vec3<f32>, cosMax: f32, u1: f32, u2: f32 ) -> vec3<f32> {
	let cosTheta = mix( cosMax, 1.0, u1 );
	let sinTheta = sqrt( max( 0.0, 1.0 - cosTheta * cosTheta ) );
	let phi = TWO_PI * u2;
	let basis = buildONB( dir );
	return safeNormalize( toWorld( basis, vec3<f32>( sinTheta * cos( phi ), sinTheta * sin( phi ), cosTheta ) ) );
}

// ============================================================================
// 3D World-Space Procedural Micro-Detail Library (Zero Play-Doh Surfaces)
// ============================================================================

fn hash31( p: vec3<f32> ) -> f32 {
	var q = fract( p * vec3<f32>( 0.1031, 0.1030, 0.0973 ) );
	q = q + vec3<f32>( dot( q, q.yxz + vec3<f32>( 33.33 ) ) );
	return fract( ( q.x + q.y ) * q.z );
}

fn hash33( p: vec3<f32> ) -> vec3<f32> {
	var q = fract( p * vec3<f32>( 0.1031, 0.1030, 0.0973 ) );
	q = q + vec3<f32>( dot( q, q.yxz + vec3<f32>( 33.33 ) ) );
	return fract( ( q.xxy + q.yxx ) * q.zyx );
}

fn valueNoise3D( p: vec3<f32> ) -> f32 {
	let i = floor( p );
	let f = fract( p );
	let s = f * f * ( vec3<f32>( 3.0 ) - 2.0 * f );
	let n000 = hash31( i + vec3<f32>( 0.0, 0.0, 0.0 ) );
	let n100 = hash31( i + vec3<f32>( 1.0, 0.0, 0.0 ) );
	let n010 = hash31( i + vec3<f32>( 0.0, 1.0, 0.0 ) );
	let n110 = hash31( i + vec3<f32>( 1.0, 1.0, 0.0 ) );
	let n001 = hash31( i + vec3<f32>( 0.0, 0.0, 1.0 ) );
	let n101 = hash31( i + vec3<f32>( 1.0, 0.0, 1.0 ) );
	let n011 = hash31( i + vec3<f32>( 0.0, 1.0, 1.0 ) );
	let n111 = hash31( i + vec3<f32>( 1.0, 1.0, 1.0 ) );
	let nx00 = mix( n000, n100, s.x );
	let nx10 = mix( n010, n110, s.x );
	let nx01 = mix( n001, n101, s.x );
	let nx11 = mix( n011, n111, s.x );
	let nxy0 = mix( nx00, nx10, s.y );
	let nxy1 = mix( nx01, nx11, s.y );
	return mix( nxy0, nxy1, s.z );
}

fn fbm3( p: vec3<f32> ) -> f32 {
	var acc = 0.0;
	var amp = 0.5;
	var pos = p;
	for ( var i = 0; i < 4; i = i + 1 ) {
		acc = acc + amp * valueNoise3D( pos );
		pos = pos * 2.03 + vec3<f32>( 17.1, 31.7, 11.3 );
		amp = amp * 0.5;
	}
	return acc;
}

fn voronoi3D( p: vec3<f32> ) -> vec4<f32> {
	let ip = floor( p );
	let fp = fract( p );
	var minDist = 8.0;
	var bestVec = vec3<f32>( 0.0 );
	for ( var dz = - 1; dz <= 1; dz = dz + 1 ) {
		for ( var dy = - 1; dy <= 1; dy = dy + 1 ) {
			for ( var dx = - 1; dx <= 1; dx = dx + 1 ) {
				let g = vec3<f32>( f32( dx ), f32( dy ), f32( dz ) );
				let rnd = hash33( ip + g );
				let diff = g + rnd - fp;
				let d = dot( diff, diff );
				if ( d < minDist ) {
					minDist = d;
					bestVec = diff;
				}
			}
		}
	}
	return vec4<f32>( bestVec, sqrt( max( minDist, 0.0 ) ) );
}

struct ProcSurface {
	albedo: vec3<f32>,
	roughness: f32,
	normal: vec3<f32>,
};

fn perturbNormalGrad( n: vec3<f32>, grad: vec3<f32>, strength: f32 ) -> vec3<f32> {
	let proj = grad - n * dot( grad, n );
	return safeNormalize( n - proj * strength );
}

fn evalProceduralMaterial(
	procKind: u32,
	worldPos: vec3<f32>,
	baseNormal: vec3<f32>,
	baseAlbedo: vec3<f32>,
	baseRoughness: f32,
	procScale: f32
) -> ProcSurface {
	if ( procKind == 0u ) {
		return ProcSurface( baseAlbedo, baseRoughness, baseNormal );
	}

	let p = worldPos * max( procScale, 0.05 );
	var alb = baseAlbedo;
	var rough = baseRoughness;
	var norm = baseNormal;

	if ( procKind == 1u ) {
		// TRAVERTINE_ASHLAR: refined Roman stone masonry blocks, recessed mortar, subtle sedimentary veins & micro-pores
		let blockH = 0.42;
		let blockW = 0.88;
		let row = floor( p.y / blockH );
		let stag = select( 0.0, 0.5 * blockW, ( i32( row ) & 1i ) != 0i );
		let bx = ( p.x + p.z * 0.85 + stag ) / blockW;
		let by = p.y / blockH;
		let fx = fract( bx );
		let fy = fract( by );
		let edgeX = min( fx, 1.0 - fx );
		let edgeY = min( fy, 1.0 - fy );
		let mortar = smoothstep( 0.012, 0.026, edgeX ) * smoothstep( 0.018, 0.036, edgeY );
		let blockId = hash31( vec3<f32>( floor( bx ), row, floor( p.z * 0.5 ) ) );
		let vein = fbm3( vec3<f32>( p.x * 2.2, p.y * 12.0, p.z * 2.2 ) );
		let pore = smoothstep( 0.78, 0.90, valueNoise3D( vec3<f32>( p.x * 26.0, p.y * 54.0, p.z * 26.0 ) ) );
		let stoneTint = mix( 0.92, 1.07, blockId ) * mix( 0.93, 1.06, vein ) * ( 1.0 - pore * 0.14 );
		alb = mix( baseAlbedo * 0.48, baseAlbedo * stoneTint, mortar );
		rough = clamp( mix( 0.90, baseRoughness * mix( 0.86, 1.12, vein ) + pore * 0.18, mortar ), 0.06, 0.98 );
		let eps = 0.012;
		let h0 = fbm3( p * 7.0 );
		let hx = fbm3( ( p + vec3<f32>( eps, 0.0, 0.0 ) ) * 7.0 );
		let hy = fbm3( ( p + vec3<f32>( 0.0, eps, 0.0 ) ) * 7.0 );
		let hz = fbm3( ( p + vec3<f32>( 0.0, 0.0, eps ) ) * 7.0 );
		let grad = vec3<f32>( hx - h0, hy - h0, hz - h0 ) / eps;
		let mortarTilt = vec3<f32>(
			select( - 1.0, 1.0, fx < 0.5 ) * ( 1.0 - smoothstep( 0.010, 0.032, edgeX ) ),
			select( - 1.0, 1.0, fy < 0.5 ) * ( 1.0 - smoothstep( 0.014, 0.040, edgeY ) ),
			0.0
		);
		norm = perturbNormalGrad( baseNormal, grad * 0.028 + mortarTilt * 0.38, 0.34 );
	} else if ( procKind == 2u ) {
		// BOARD_CONCRETE: refined Tadao Ando cast concrete with crisp formwork joints, tie-rod dimples & fine sand grain
		let plankY = p.y * 3.4;
		let plankId = floor( plankY );
		let fy = fract( plankY );
		let seamH = smoothstep( 0.016, 0.036, min( fy, 1.0 - fy ) );
		let jointX = fract( ( p.x + p.z ) * 0.42 + hash31( vec3<f32>( plankId, 3.0, 7.0 ) ) );
		let seamV = smoothstep( 0.006, 0.016, min( jointX, 1.0 - jointX ) );
		let tiePos = vec2<f32>( fract( ( p.x + p.z ) * 0.85 ) - 0.5, fract( p.y * 0.85 ) - 0.5 );
		let tieHole = smoothstep( 0.026, 0.044, length( tiePos ) );
		let agg = fbm3( p * 8.0 );
		let grain = valueNoise3D( p * 42.0 );
		let plankTone = mix( 0.94, 1.06, hash31( vec3<f32>( plankId, 11.0, 2.0 ) ) );
		let mask = seamH * seamV * tieHole;
		alb = baseAlbedo * plankTone * mix( 0.92, 1.07, agg ) * mix( 0.62, 1.0, mask );
		rough = clamp( mix( 0.92, baseRoughness * mix( 0.88, 1.12, grain ), mask ), 0.12, 0.98 );
		let eps = 0.012;
		let gx = fbm3( ( p + vec3<f32>( eps, 0.0, 0.0 ) ) * 8.0 ) - agg;
		let gy = fbm3( ( p + vec3<f32>( 0.0, eps, 0.0 ) ) * 8.0 ) - agg;
		let gz = fbm3( ( p + vec3<f32>( 0.0, 0.0, eps ) ) * 8.0 ) - agg;
		norm = perturbNormalGrad( baseNormal, vec3<f32>( gx, gy, gz ) / eps, 0.022 );
	} else if ( procKind == 3u ) {
		// BRUSHED_METAL: fine directional brushed micro-grooves & specular roughness streaks
		let basis = buildONB( baseNormal );
		let uCoord = dot( p, basis.t );
		let vCoord = dot( p, basis.b );
		let streak1 = valueNoise3D( vec3<f32>( uCoord * 4.0, vCoord * 95.0, 1.7 ) );
		let streak2 = valueNoise3D( vec3<f32>( uCoord * 12.0, vCoord * 210.0, 5.3 ) );
		let brush = streak1 * 0.65 + streak2 * 0.35;
		alb = baseAlbedo * mix( 0.90, 1.08, brush );
		rough = clamp( baseRoughness * mix( 0.72, 1.38, brush ), 0.03, 0.90 );
		let dBrush = valueNoise3D( vec3<f32>( uCoord * 4.0, ( vCoord + 0.004 ) * 95.0, 1.7 ) ) - streak1;
		norm = safeNormalize( baseNormal + basis.b * ( dBrush * 0.24 ) );
	} else if ( procKind == 4u ) {
		// DARK_WALNUT: longitudinal fine-grain cathedral walnut timber planks & satin oil pores
		let warp = fbm3( vec3<f32>( p.x * 0.9, p.y * 2.5, p.z * 2.4 ) ) * 1.15;
		let grainCoord = p.z * 11.5 + p.y * 6.5 + warp * 2.2 + sin( p.x * 1.4 ) * 0.35;
		let rings = 0.5 + 0.5 * sin( grainCoord * 3.8 + fbm3( vec3<f32>( p.x * 2.2, p.y * 4.0, p.z * 6.0 ) ) * 2.4 );
		let ringSharp = rings * rings;
		let fibers = valueNoise3D( vec3<f32>( p.x * 12.0, p.y * 36.0, p.z * 78.0 ) );
		let pores = smoothstep( 0.78, 0.93, valueNoise3D( vec3<f32>( p.x * 18.0, p.y * 48.0, p.z * 110.0 ) ) );
		let darkHeart = baseAlbedo * 0.56;
		let warmSap = baseAlbedo * 1.18;
		alb = mix( darkHeart, warmSap, ringSharp ) * mix( 0.92, 1.06, fibers ) * ( 1.0 - pores * 0.22 );
		rough = clamp( baseRoughness * mix( 0.80, 1.20, 1.0 - ringSharp ) + pores * 0.20, 0.08, 0.92 );
		let eps = 0.008;
		let g = ( valueNoise3D( vec3<f32>( p.x * 12.0, p.y * 36.0, ( p.z + eps ) * 78.0 ) ) - fibers ) / eps;
		norm = perturbNormalGrad( baseNormal, vec3<f32>( 0.0, 0.0, g ), 0.004 );
	} else if ( procKind == 5u ) {
		// HAMMERED_BRONZE: 3D Voronoi hammered artisan dimples + subtle crevice patina
		let vor = voronoi3D( p * 12.5 );
		let edgeFactor = smoothstep( 0.35, 0.72, vor.w );
		let patinaNoise = fbm3( p * 5.5 );
		let patina = edgeFactor * smoothstep( 0.45, 0.75, patinaNoise ) * 0.45;
		let patinaColor = vec3<f32>( 0.14, 0.24, 0.19 );
		alb = mix( baseAlbedo * mix( 0.92, 1.08, 1.0 - edgeFactor ), patinaColor, patina );
		rough = clamp( mix( baseRoughness * 0.85, min( 0.88, baseRoughness + 0.42 ), patina ), 0.05, 0.96 );
		norm = perturbNormalGrad( baseNormal, vor.xyz, 0.34 );
	} else if ( procKind == 6u ) {
		// CARBON_TWILL: 2x2 diagonal twill carbon-fiber weave
		let basis = buildONB( baseNormal );
		let uv = vec2<f32>( dot( p, basis.t ), dot( p, basis.b ) ) * 42.0;
		let cell = floor( uv );
		let f = fract( uv );
		let phase = ( i32( cell.x ) + i32( cell.y ) ) & 3i;
		let isWarp = phase < 2i;
		let arch = select( sin( f.x * PI ), sin( f.y * PI ), isWarp );
		let shade = mix( 0.58, 1.18, arch );
		let tint = select( vec3<f32>( 0.88, 0.90, 0.94 ), vec3<f32>( 1.04, 1.03, 1.01 ), isWarp );
		alb = baseAlbedo * shade * tint;
		rough = clamp( mix( baseRoughness * 1.45, baseRoughness * 0.72, arch ), 0.05, 0.85 );
		let tiltDir = select( basis.t * cos( f.x * PI ), basis.b * cos( f.y * PI ), isWarp );
		norm = safeNormalize( baseNormal + tiltDir * 0.22 );
	} else if ( procKind == 7u ) {
		// CHECKER_MARBLE: veined studio marble tiles with crisp matte grout lines
		let tileSize = 1.25;
		let tx = floor( p.x / tileSize );
		let tz = floor( p.z / tileSize );
		let fx = fract( p.x / tileSize );
		let fz = fract( p.z / tileSize );
		let grout = smoothstep( 0.008, 0.018, min( fx, 1.0 - fx ) ) * smoothstep( 0.008, 0.018, min( fz, 1.0 - fz ) );
		let checker = ( ( i32( tx ) + i32( tz ) ) & 1i ) != 0i;
		let tileSeed = hash31( vec3<f32>( tx, 0.0, tz ) ) * 19.0;
		let vp = p * 2.2 + vec3<f32>( tileSeed, 0.0, tileSeed * 0.7 );
		let turb = fbm3( vp * 1.7 );
		let veinRaw = abs( sin( ( vp.x + vp.z * 0.7 ) * 3.8 + turb * 6.5 ) );
		let vein = 1.0 - smoothstep( 0.0, 0.16, veinRaw );
		let darkTile = baseAlbedo * 0.26;
		let lightTile = min( vec3<f32>( 0.96 ), baseAlbedo * 1.12 );
		let marbleBase = select( lightTile, darkTile, checker );
		let veinCol = select( baseAlbedo * 0.42, vec3<f32>( 0.78, 0.72, 0.60 ), checker );
		let tileCol = mix( marbleBase, veinCol, vein * 0.72 ) * mix( 0.94, 1.05, turb );
		alb = mix( vec3<f32>( 0.16, 0.15, 0.14 ), tileCol, grout );
		rough = clamp( mix( 0.88, baseRoughness + vein * 0.08, grout ), 0.02, 0.95 );
		let groutGrad = vec3<f32>(
			select( - 1.0, 1.0, fx < 0.5 ) * ( 1.0 - smoothstep( 0.006, 0.022, min( fx, 1.0 - fx ) ) ),
			0.0,
			select( - 1.0, 1.0, fz < 0.5 ) * ( 1.0 - smoothstep( 0.006, 0.022, min( fz, 1.0 - fz ) ) )
		);
		norm = perturbNormalGrad( baseNormal, groutGrad, 0.28 );
	}

	return ProcSurface( clamp( alb, vec3<f32>( 0.005 ), vec3<f32>( 0.99 ) ), rough, norm );
}

// ============================================================================
// Physical Analytic HDR Environment Domes (5 Cinematic Presets)
// ============================================================================

fn evalEnvironment( dir: vec3<f32>, includeSunDisk: bool ) -> vec3<f32> {
	let d = safeNormalize( dir );
	let y = d.y;
	var col = vec3<f32>( 0.0 );

	if ( u.envType == 0u ) {
		// GALLERY_STUDIO: Museum cyclorama + overhead softbox + warm key + cool rim
		let horizon = vec3<f32>( 0.24, 0.235, 0.23 );
		let zenith = vec3<f32>( 0.42, 0.44, 0.48 );
		let floorCol = vec3<f32>( 0.11, 0.105, 0.10 );
		let skyT = pow( clamp( y, 1e-6, 1.0 ), 0.55 );
		col = select( mix( horizon, floorCol, clamp( - y * 2.4, 0.0, 1.0 ) ), mix( horizon, zenith, skyT ), y >= 0.0 );
		// Overhead ceiling softbox
		let topBox = smoothstep( 0.72, 0.90, y ) * ( 1.0 - smoothstep( 0.20, 0.65, abs( d.x ) ) ) * ( 1.0 - smoothstep( 0.20, 0.70, abs( d.z ) ) );
		col = col + vec3<f32>( 3.4, 3.32, 3.20 ) * topBox;
		// Warm right studio fill panel
		let keyPanel = smoothstep( 0.76, 0.92, dot( d, normalize( vec3<f32>( 0.75, 0.48, 0.45 ) ) ) );
		col = col + vec3<f32>( 2.6, 2.25, 1.85 ) * keyPanel;
		// Cool left rim strip
		let rimStrip = smoothstep( 0.84, 0.96, dot( d, normalize( vec3<f32>( - 0.82, 0.36, - 0.44 ) ) ) );
		col = col + vec3<f32>( 1.15, 1.48, 2.15 ) * rimStrip;
	} else if ( u.envType == 1u ) {
		// GOLDEN_DAYLIGHT: Physical Rayleigh + Mie sunset/golden-hour sky dome
		let sunD = safeNormalize( u.sunDir );
		let cosSun = max( dot( d, sunD ), 1e-6 );
		let rayleigh = mix( vec3<f32>( 0.72, 0.52, 0.36 ), vec3<f32>( 0.14, 0.34, 0.74 ), pow( clamp( y, 1e-6, 1.0 ), 0.48 ) );
		let horizonGlow = vec3<f32>( 1.25, 0.62, 0.24 ) * pow( max( 1.0 - abs( y ), 1e-6 ), 5.0 ) * ( 0.45 + 0.55 * cosSun * cosSun );
		let mieHalo = vec3<f32>( 1.65, 1.05, 0.52 ) * pow( cosSun, 12.0 ) + vec3<f32>( 3.5, 2.4, 1.3 ) * pow( cosSun, 96.0 );
		let ground = mix( vec3<f32>( 0.22, 0.17, 0.13 ), vec3<f32>( 0.07, 0.06, 0.05 ), clamp( - y * 3.0, 0.0, 1.0 ) );
		col = select( ground, rayleigh + horizonGlow + mieHalo, y >= 0.0 );
	} else if ( u.envType == 2u ) {
		// DARK_DRAMATIC: High-contrast dark gallery with razor-sharp specular strip catchlights
		let bg = mix( vec3<f32>( 0.015, 0.017, 0.022 ), vec3<f32>( 0.045, 0.050, 0.062 ), clamp( y * 0.5 + 0.5, 0.0, 1.0 ) );
		let stripL = smoothstep( 0.88, 0.96, dot( d, normalize( vec3<f32>( - 0.85, 0.42, 0.30 ) ) ) );
		let stripR = smoothstep( 0.90, 0.97, dot( d, normalize( vec3<f32>( 0.78, 0.55, - 0.30 ) ) ) );
		let topSlit = smoothstep( 0.91, 0.97, y ) * ( 1.0 - smoothstep( 0.08, 0.35, abs( d.x ) ) );
		col = bg + vec3<f32>( 2.8, 3.2, 4.2 ) * stripL + vec3<f32>( 4.2, 3.1, 2.1 ) * stripR + vec3<f32>( 3.5, 3.4, 3.3 ) * topSlit;
	} else if ( u.envType == 3u ) {
		// OVERCAST_SOFT: Diffused Nordic architectural daylight dome
		let skyT = pow( clamp( y, 1e-6, 1.0 ), 0.65 );
		let sky = mix( vec3<f32>( 0.48, 0.52, 0.58 ), vec3<f32>( 0.88, 0.91, 0.96 ), skyT );
		let ground = mix( vec3<f32>( 0.26, 0.27, 0.28 ), vec3<f32>( 0.12, 0.12, 0.13 ), clamp( - y * 2.5, 0.0, 1.0 ) );
		col = select( ground, sky, y >= 0.0 );
	} else {
		// NIGHT_ARCHITECTURAL: Deep twilight indigo zenith + warm city horizon glow
		let skyT = pow( clamp( y, 1e-6, 1.0 ), 0.5 );
		let nightSky = mix( vec3<f32>( 0.05, 0.07, 0.14 ), vec3<f32>( 0.008, 0.014, 0.038 ), skyT );
		let cityGlow = vec3<f32>( 0.24, 0.13, 0.05 ) * pow( max( 1.0 - abs( y ), 1e-6 ), 7.0 );
		let moonHalo = vec3<f32>( 0.65, 0.82, 1.25 ) * pow( max( dot( d, safeNormalize( u.sunDir ) ), 1e-6 ), 48.0 );
		let ground = vec3<f32>( 0.015, 0.018, 0.025 );
		col = select( ground, nightSky + cityGlow + moonHalo, y >= 0.0 );
	}

	col = col * u.envIntensity;

	// Physical solar disk (visible in primary rays & sharp specular reflections)
	if ( includeSunDisk && dot( u.sunRadiance, u.sunRadiance ) > 1e-6 ) {
		let sunD = safeNormalize( u.sunDir );
		let cosAng = dot( d, sunD );
		let cosDisk = cos( max( u.sunAngularRadius, 0.002 ) );
		if ( cosAng >= cosDisk ) {
			let solidAngle = TWO_PI * max( 1.0 - cosDisk, 1e-6 );
			col = col + u.sunRadiance / max( solidAngle, 1e-4 );
		}
	}

	return col;
}

// ============================================================================
// Real 360° Equirectangular HDRI + Exact 2D CDF Multiple Importance Sampling
// ============================================================================

fn srgbToLinearChannel( s: f32 ) -> f32 {
	let c = clamp( s, 0.0, 1.0 );
	if ( c <= 0.04045 ) {
		return c * ( 1.0 / 12.92 );
	}
	return pow( max( ( c + 0.055 ) * ( 1.0 / 1.055 ), 1e-6 ), 2.4 );
}

fn srgbToLinear( c: vec3<f32> ) -> vec3<f32> {
	return vec3<f32>( srgbToLinearChannel( c.x ), srgbToLinearChannel( c.y ), srgbToLinearChannel( c.z ) );
}

fn dirToEnvUV( dir: vec3<f32> ) -> vec2<f32> {
	let d = safeNormalize( dir );
	let phi = atan2( d.z, d.x );
	let uCoord = fract( phi * ( 1.0 / TWO_PI ) + 0.5 + u.envRotation * ( 1.0 / TWO_PI ) );
	let vCoord = clamp( acos( clamp( d.y, - 1.0, 1.0 ) ) * INV_PI, 0.0, 1.0 );
	return vec2<f32>( uCoord, vCoord );
}

fn envUVToDir( uv: vec2<f32> ) -> vec3<f32> {
	let phi = ( uv.x - 0.5 ) * TWO_PI - u.envRotation;
	let theta = clamp( uv.y, 0.0, 1.0 ) * PI;
	let sinT = sin( theta );
	return safeNormalize( vec3<f32>( sinT * cos( phi ), cos( theta ), sinT * sin( phi ) ) );
}

fn evalEnvMapDir( dir: vec3<f32> ) -> vec3<f32> {
	let uv = dirToEnvUV( dir );
	let raw = textureSampleLevel( envMapTex, envSampler, uv, 0.0 ).rgb;
	return sanitizeVec3( raw * u.envIntensity, 5000.0 );
}

fn evalEnvMapPdf( dir: vec3<f32> ) -> f32 {
	let uv = dirToEnvUV( dir );
	let cdfW = max( u.envCdfWidth, 1u );
	let cdfH = max( u.envCdfHeight, 1u );
	let ix = min( u32( uv.x * f32( cdfW ) ), cdfW - 1u );
	let iy = min( u32( uv.y * f32( cdfH ) ), cdfH - 1u );

	let margHi = textureLoad( envCdfTex, vec2<i32>( i32( iy ), i32( cdfH ) ), 0 ).r;
	let margLo = select( 0.0, textureLoad( envCdfTex, vec2<i32>( i32( iy ) - 1i, i32( cdfH ) ), 0 ).r, iy > 0u );
	let pRow = max( margHi - margLo, 1e-8 );

	let condHi = textureLoad( envCdfTex, vec2<i32>( i32( ix ), i32( iy ) ), 0 ).r;
	let condLo = select( 0.0, textureLoad( envCdfTex, vec2<i32>( i32( ix ) - 1i, i32( iy ) ), 0 ).r, ix > 0u );
	let pCol = max( condHi - condLo, 1e-8 );

	let sinTheta = max( sin( uv.y * PI ), 1e-4 );
	let pUV = pRow * pCol * f32( cdfW * cdfH );
	return pUV / max( TWO_PI * PI * sinTheta, 1e-5 );
}

struct EnvSample {
	dir: vec3<f32>,
	radiance: vec3<f32>,
	pdf: f32,
};

fn sampleEnvMapMIS( u1: f32, u2: f32 ) -> EnvSample {
	let cdfW = max( u.envCdfWidth, 1u );
	let cdfH = max( u.envCdfHeight, 1u );

	// Binary search marginal CDF stored in row y = cdfH across columns 0..cdfH-1
	var loY: u32 = 0u;
	var hiY: u32 = cdfH - 1u;
	for ( var it: u32 = 0u; it < 10u; it = it + 1u ) {
		if ( loY >= hiY ) {
			break;
		}
		let mid = ( loY + hiY ) >> 1u;
		let cVal = textureLoad( envCdfTex, vec2<i32>( i32( mid ), i32( cdfH ) ), 0 ).r;
		if ( cVal < u1 ) {
			loY = mid + 1u;
		} else {
			hiY = mid;
		}
	}
	let iy = loY;
	let margHi = textureLoad( envCdfTex, vec2<i32>( i32( iy ), i32( cdfH ) ), 0 ).r;
	let margLo = select( 0.0, textureLoad( envCdfTex, vec2<i32>( i32( iy ) - 1i, i32( cdfH ) ), 0 ).r, iy > 0u );
	let pRow = max( margHi - margLo, 1e-8 );
	let fy = clamp( ( u1 - margLo ) / pRow, 0.0, 1.0 );

	// Binary search conditional CDF in row iy across columns 0..cdfW-1
	var loX: u32 = 0u;
	var hiX: u32 = cdfW - 1u;
	for ( var it: u32 = 0u; it < 10u; it = it + 1u ) {
		if ( loX >= hiX ) {
			break;
		}
		let mid = ( loX + hiX ) >> 1u;
		let cVal = textureLoad( envCdfTex, vec2<i32>( i32( mid ), i32( iy ) ), 0 ).r;
		if ( cVal < u2 ) {
			loX = mid + 1u;
		} else {
			hiX = mid;
		}
	}
	let ix = loX;
	let condHi = textureLoad( envCdfTex, vec2<i32>( i32( ix ), i32( iy ) ), 0 ).r;
	let condLo = select( 0.0, textureLoad( envCdfTex, vec2<i32>( i32( ix ) - 1i, i32( iy ) ), 0 ).r, ix > 0u );
	let pCol = max( condHi - condLo, 1e-8 );
	let fx = clamp( ( u2 - condLo ) / pCol, 0.0, 1.0 );

	let uv = vec2<f32>( ( f32( ix ) + fx ) / f32( cdfW ), ( f32( iy ) + fy ) / f32( cdfH ) );
	let dir = envUVToDir( uv );
	let rad = sanitizeVec3( textureSampleLevel( envMapTex, envSampler, uv, 0.0 ).rgb * u.envIntensity, 5000.0 );
	let sinTheta = max( sin( uv.y * PI ), 1e-4 );
	let pUV = pRow * pCol * f32( cdfW * cdfH );
	let pdf = pUV / max( TWO_PI * PI * sinTheta, 1e-5 );

	return EnvSample( dir, rad, pdf );
}

// Analytic triangle tangent frame (Lengyel 2001) for exact tangent-space PBR normal mapping
fn applyTangentNormalMap(
	ns: vec3<f32>,
	e1: vec3<f32>,
	e2: vec3<f32>,
	duv1: vec2<f32>,
	duv2: vec2<f32>,
	sampledRGB: vec3<f32>,
	normalScale: f32
) -> vec3<f32> {
	let det = duv1.x * duv2.y - duv1.y * duv2.x;
	var T: vec3<f32>;
	var B: vec3<f32>;
	if ( abs( det ) > 1e-8 ) {
		let invDet = 1.0 / det;
		let tRaw = ( e1 * duv2.y - e2 * duv1.y ) * invDet;
		let bRaw = ( e2 * duv1.x - e1 * duv2.x ) * invDet;
		let tOrtho = tRaw - ns * dot( ns, tRaw );
		if ( dot( tOrtho, tOrtho ) > 1e-8 ) {
			T = safeNormalize( tOrtho );
			let handed = select( - 1.0, 1.0, dot( cross( ns, T ), bRaw ) >= 0.0 );
			B = safeNormalize( cross( ns, T ) * handed );
		} else {
			let basis = buildONB( ns );
			T = basis.t;
			B = basis.b;
		}
	} else {
		let basis = buildONB( ns );
		T = basis.t;
		B = basis.b;
	}
	let nXY = ( sampledRGB.xy * 2.0 - vec2<f32>( 1.0 ) ) * normalScale;
	let nZ = max( sampledRGB.z * 2.0 - 1.0, 0.05 );
	return safeNormalize( T * nXY.x + B * nXY.y + ns * nZ );
}

// ============================================================================
// SAH-BVH Traversal & Watertight Möller-Trumbore Intersection
// ============================================================================

fn safeInvDir( d: vec3<f32> ) -> vec3<f32> {
	let eps = 1e-9;
	let dx = select( d.x, select( - eps, eps, d.x >= 0.0 ), abs( d.x ) < eps );
	let dy = select( d.y, select( - eps, eps, d.y >= 0.0 ), abs( d.y ) < eps );
	let dz = select( d.z, select( - eps, eps, d.z >= 0.0 ), abs( d.z ) < eps );
	return vec3<f32>( 1.0 / dx, 1.0 / dy, 1.0 / dz );
}

fn intersectAABB( bmin: vec3<f32>, bmax: vec3<f32>, orig: vec3<f32>, invDir: vec3<f32>, tMax: f32 ) -> f32 {
	let t0 = ( bmin - orig ) * invDir;
	let t1 = ( bmax - orig ) * invDir;
	let tmin = min( t0, t1 );
	let tmax = max( t0, t1 );
	let tNear = max( max( tmin.x, tmin.y ), max( tmin.z, 0.0 ) );
	let tFar = min( min( tmax.x, tmax.y ), min( tmax.z, tMax ) );
	return select( 1e30, tNear, tFar >= tNear );
}

struct HitInfo {
	hit: bool,
	t: f32,
	u: f32,
	v: f32,
	triIdx: u32,
	matIdx: u32,
};

fn traceBVHClosest( orig: vec3<f32>, dir: vec3<f32>, tMin: f32, tMax: f32, isPrimary: bool ) -> HitInfo {
	var best = HitInfo( false, tMax, 0.0, 0.0, 0u, 0u );
	if ( u.triCount == 0u ) {
		return best;
	}

	let invDir = safeInvDir( dir );
	let root = bvhNodes[ 0 ];
	if ( intersectAABB( root.bmin, root.bmax, orig, invDir, best.t ) >= best.t ) {
		return best;
	}

	var stack: array<u32, 64>;
	var sp: u32 = 0u;
	var nodeIdx: u32 = 0u;

	loop {
		let node = bvhNodes[ nodeIdx ];
		if ( ( node.rightOrCount & INTERNAL_FLAG ) == 0u ) {
			let first = node.leftOrFirst;
			let end = first + node.rightOrCount;
			for ( var k = first; k < end; k = k + 1u ) {
				let tp = triPos[ k ];
				let v0 = tp.v0Mat.xyz;
				let e1 = tp.e1Pad.xyz;
				let e2 = tp.e2Colors.xyz;
				let h = cross( dir, e2 );
				let det = dot( e1, h );
				if ( abs( det ) < 1e-9 ) {
					continue;
				}
				let invDet = 1.0 / det;
				let s = orig - v0;
				let bu = dot( s, h ) * invDet;
				if ( bu < - 1e-6 || bu > 1.0 + 1e-6 ) {
					continue;
				}
				let q = cross( s, e1 );
				let bv = dot( dir, q ) * invDet;
				if ( bv < - 1e-6 || bu + bv > 1.0 + 1e-6 ) {
					continue;
				}
				let t = dot( e2, q ) * invDet;
				if ( t > tMin && t < best.t ) {
					let mIdx = u32( max( tp.v0Mat.w, 0.0 ) );
					let m = materials[ mIdx ];
					let mFlags = u32( max( m.texIndices.w, 0.0 ) + 0.5 );
					if ( isPrimary && ( ( mFlags & 16u ) != 0u ) ) {
						continue;
					}
					// Alpha-cutout pass-through for transparent 2D decals / conformal 2D face patches!
					if ( ( mFlags & 64u ) != 0u ) {
						let aLayer = i32( floor( m.texIndices.x + 0.5 ) );
						if ( aLayer >= 0 ) {
							let tsA = triShade[ k ];
							let buC = clamp( bu, 0.0, 1.0 );
							let bvC = clamp( bv, 0.0, 1.0 - buC );
							let bwC = 1.0 - buC - bvC;
							let uvA = ( vec2<f32>( tsA.n0U0.w, tsA.n1V0.w ) * bwC + vec2<f32>( tsA.n2U1.w, tsA.uvExtra.x ) * buC + vec2<f32>( tsA.uvExtra.y, tsA.uvExtra.z ) * bvC ) * m.texTransform.xy;
							let texAlpha = textureSampleLevel( albedoArray, texSampler, uvA, aLayer, 0.0 ).a;
							if ( texAlpha < 0.15 ) {
								continue;
							}
						}
					}
					best.hit = true;
					best.t = t;
					best.u = clamp( bu, 0.0, 1.0 );
					best.v = clamp( bv, 0.0, 1.0 - best.u );
					best.triIdx = k;
					best.matIdx = mIdx;
				}
			}

			if ( sp == 0u ) {
				break;
			}
			sp = sp - 1u;
			nodeIdx = stack[ sp ];
		} else {
			let leftIdx = node.leftOrFirst;
			let rightIdx = node.rightOrCount & 0x7fffffffu;
			let ln = bvhNodes[ leftIdx ];
			let rn = bvhNodes[ rightIdx ];
			let dL = intersectAABB( ln.bmin, ln.bmax, orig, invDir, best.t );
			let dR = intersectAABB( rn.bmin, rn.bmax, orig, invDir, best.t );

			var nearIdx = leftIdx;
			var nearD = dL;
			var farIdx = rightIdx;
			var farD = dR;
			if ( dR < dL ) {
				nearIdx = rightIdx;
				nearD = dR;
				farIdx = leftIdx;
				farD = dL;
			}

			if ( nearD < best.t ) {
				if ( farD < best.t && sp < 64u ) {
					stack[ sp ] = farIdx;
					sp = sp + 1u;
				}
				nodeIdx = nearIdx;
			} else if ( sp > 0u ) {
				sp = sp - 1u;
				nodeIdx = stack[ sp ];
			} else {
				break;
			}
		}
	}

	return best;
}

// Shadow ray with physical opaque termination + colored translucent attenuation through crystal glass
fn traceShadowTransmittance( orig: vec3<f32>, dir: vec3<f32>, tMin: f32, tMax: f32 ) -> vec3<f32> {
	if ( u.triCount == 0u ) {
		return vec3<f32>( 1.0 );
	}

	let invDir = safeInvDir( dir );
	let root = bvhNodes[ 0 ];
	if ( intersectAABB( root.bmin, root.bmax, orig, invDir, tMax ) >= tMax ) {
		return vec3<f32>( 1.0 );
	}

	var transmittance = vec3<f32>( 1.0 );
	var absorption = vec3<f32>( 0.0 );
	var bend = 0.0; // a bent path through glass is shorter than the straight line: sum of the ratios
	var crossings = 0.0;
	var stack: array<u32, 64>;
	var sp: u32 = 0u;
	var nodeIdx: u32 = 0u;

	loop {
		let node = bvhNodes[ nodeIdx ];
		if ( ( node.rightOrCount & INTERNAL_FLAG ) == 0u ) {
			let first = node.leftOrFirst;
			let end = first + node.rightOrCount;
			for ( var k = first; k < end; k = k + 1u ) {
				let tp = triPos[ k ];
				let v0 = tp.v0Mat.xyz;
				let e1 = tp.e1Pad.xyz;
				let e2 = tp.e2Colors.xyz;
				let h = cross( dir, e2 );
				let det = dot( e1, h );
				if ( abs( det ) < 1e-9 ) {
					continue;
				}
				let invDet = 1.0 / det;
				let s = orig - v0;
				let bu = dot( s, h ) * invDet;
				if ( bu < - 1e-6 || bu > 1.0 + 1e-6 ) {
					continue;
				}
				let q = cross( s, e1 );
				let bv = dot( dir, q ) * invDet;
				if ( bv < - 1e-6 || bu + bv > 1.0 + 1e-6 ) {
					continue;
				}
				let t = dot( e2, q ) * invDet;
				if ( t > tMin && t < tMax ) {
					let mat = materials[ u32( max( tp.v0Mat.w, 0.0 ) ) ];
					let mFlags = u32( max( mat.texIndices.w, 0.0 ) + 0.5 );
					if ( ( mFlags & 64u ) != 0u ) {
						let aLayer = i32( floor( mat.texIndices.x + 0.5 ) );
						if ( aLayer >= 0 ) {
							let tsA = triShade[ k ];
							let buC = clamp( bu, 0.0, 1.0 );
							let bvC = clamp( bv, 0.0, 1.0 - buC );
							let bwC = 1.0 - buC - bvC;
							let uvA = ( vec2<f32>( tsA.n0U0.w, tsA.n1V0.w ) * bwC + vec2<f32>( tsA.n2U1.w, tsA.uvExtra.x ) * buC + vec2<f32>( tsA.uvExtra.y, tsA.uvExtra.z ) * bvC ) * mat.texTransform.xy;
							let texAlpha = textureSampleLevel( albedoArray, texSampler, uvA, aLayer, 0.0 ).a;
							if ( texAlpha < 0.15 ) {
								continue;
							}
						}
					}
					let trans = mat.attenuationTrans.w;
					if ( trans < 0.05 ) {
						return vec3<f32>( 0.0 );
					}
					// The same losses as a path through the glass, on a straight line
					let gn = safeNormalize( cross( e1, e2 ) );
					let cosI = abs( dot( gn, dir ) );
					let eta = 1.0 / max( mat.opticalParams.x, 1.001 );
					let F = fresnelDielectric( cosI, eta );
					let sigmaA = - log( clamp( mat.attenuationTrans.xyz, vec3<f32>( 1e-4 ), vec3<f32>( 1.0 ) ) ) / max( mat.extraParams.x, 1e-3 );
					transmittance = transmittance * trans * ( 1.0 - F );
					bend = bend + cosI / sqrt( max( 1.0 - eta * eta * ( 1.0 - cosI * cosI ), 1e-6 ) );
					crossings = crossings + 1.0;
					if ( det > 0.0 ) {
						transmittance = transmittance * mix( vec3<f32>( 1.0 ), mat.albedoRoughness.xyz, 0.35 );
						absorption = absorption - sigmaA * t;
					} else {
						absorption = absorption + sigmaA * t;
					}
				}
			}

			if ( sp == 0u ) {
				break;
			}
			sp = sp - 1u;
			nodeIdx = stack[ sp ];
		} else {
			let leftIdx = node.leftOrFirst;
			let rightIdx = node.rightOrCount & 0x7fffffffu;
			let ln = bvhNodes[ leftIdx ];
			let rn = bvhNodes[ rightIdx ];
			let dL = intersectAABB( ln.bmin, ln.bmax, orig, invDir, tMax );
			let dR = intersectAABB( rn.bmin, rn.bmax, orig, invDir, tMax );

			if ( dL < tMax ) {
				if ( dR < tMax && sp < 64u ) {
					stack[ sp ] = rightIdx;
					sp = sp + 1u;
				}
				nodeIdx = leftIdx;
			} else if ( dR < tMax ) {
				nodeIdx = rightIdx;
			} else if ( sp > 0u ) {
				sp = sp - 1u;
				nodeIdx = stack[ sp ];
			} else {
				break;
			}
		}
	}

	return transmittance * exp( - max( absorption, vec3<f32>( 0.0 ) ) * bend / max( crossings, 1.0 ) );
}

// Implicit ray intersection with analytic RectAreaLight softboxes for reflections & MIS
// How much light comes from a point of a lamp. The direction starts where the ray does: a flat angle would else end behind
// the lamp, and the lamp would shade itself.
fn traceTo( orig: vec3<f32>, lamp: vec3<f32>, rayEps: f32 ) -> vec3<f32> {
	let way = lamp - orig;
	let dist = max( length( way ), 1e-6 );
	return traceShadowTransmittance( orig, way / dist, rayEps, max( dist - rayEps * 2.0, rayEps ) );
}

struct LightHit {
	hit: bool,
	t: f32,
	emission: vec3<f32>,
	pdfSolidAngle: f32,
	index: u32,
};

fn intersectAreaLights( orig: vec3<f32>, dir: vec3<f32>, maxT: f32 ) -> LightHit {
	var res = LightHit( false, maxT, vec3<f32>( 0.0 ), 0.0, 0u );
	for ( var i: u32 = 0u; i < u.lightCount; i = i + 1u ) {
		let l = lights[ i ];
		let kind = u32( l.posKind.w + 0.5 );
		if ( kind != 0u ) {
			continue;
		}
		let center = l.posKind.xyz;
		let uHalf = l.uAxisRadius.xyz;
		let vHalf = l.vAxisArea.xyz;
		let ln = safeNormalize( cross( uHalf, vHalf ) );
		let denom = dot( dir, ln );
		if ( abs( denom ) < 1e-6 ) {
			continue;
		}
		// Front face of RectAreaLight emits along ln, so incoming ray sees it when dot(dir, ln) < 0
		if ( denom > 0.0 && l.colorAux.w < 0.5 ) {
			continue;
		}
		let t = dot( center - orig, ln ) / denom;
		if ( t <= 1e-4 || t >= res.t ) {
			continue;
		}
		let hitP = orig + dir * t - center;
		let uLen2 = max( dot( uHalf, uHalf ), 1e-8 );
		let vLen2 = max( dot( vHalf, vHalf ), 1e-8 );
		let su = dot( hitP, uHalf ) / uLen2;
		let sv = dot( hitP, vHalf ) / vLen2;
		if ( abs( su ) <= 1.0 && abs( sv ) <= 1.0 ) {
			let cosL = max( abs( denom ), 1e-5 );
			let area = max( l.vAxisArea.w, 1e-5 );
			res.hit = true;
			res.t = t;
			res.emission = l.colorAux.xyz;
			res.pdfSolidAngle = ( t * t ) / ( area * cosL );
			res.index = i;
		}
	}
	return res;
}

// ============================================================================
// OpenPBR / Disney BSDF with Heitz 2018 GGX VNDF, Clearcoat & Dielectric Glass
// ============================================================================

fn fresnelSchlick( cosTheta: f32, f0: vec3<f32>, f90: f32 ) -> vec3<f32> {
	let m = clamp( 1.0 - cosTheta, 0.0, 1.0 );
	let m2 = m * m;
	return f0 + ( vec3<f32>( f90 ) - f0 ) * ( m2 * m2 * m );
}

fn fresnelDielectric( cosThetaI: f32, eta: f32 ) -> f32 {
	let c = clamp( cosThetaI, 0.0, 1.0 );
	let sin2I = max( 0.0, 1.0 - c * c );
	let sin2T = eta * eta * sin2I;
	if ( sin2T >= 1.0 ) {
		return 1.0;
	}
	let cosT = sqrt( max( 0.0, 1.0 - sin2T ) );
	let rPar = ( eta * c - cosT ) / max( eta * c + cosT, 1e-6 );
	let rPerp = ( c - eta * cosT ) / max( c + eta * cosT, 1e-6 );
	return clamp( 0.5 * ( rPar * rPar + rPerp * rPerp ), 0.0, 1.0 );
}

fn dGGX( NoH: f32, alpha: f32 ) -> f32 {
	let a2 = alpha * alpha;
	let d = NoH * NoH * ( a2 - 1.0 ) + 1.0;
	return a2 / max( PI * d * d, 1e-12 );
}

fn lambdaGGX( cosTheta: f32, alpha: f32 ) -> f32 {
	let c = max( cosTheta, 1e-5 );
	let tan2 = max( 0.0, 1.0 - c * c ) / ( c * c );
	return 0.5 * ( sqrt( 1.0 + alpha * alpha * tan2 ) - 1.0 );
}

fn g1GGX( cosTheta: f32, alpha: f32 ) -> f32 {
	return 1.0 / ( 1.0 + lambdaGGX( cosTheta, alpha ) );
}

fn g2HeightCorrelated( NoV: f32, NoL: f32, alpha: f32 ) -> f32 {
	return 1.0 / ( 1.0 + lambdaGGX( NoV, alpha ) + lambdaGGX( NoL, alpha ) );
}

// Turquin 2019 "Practical multiple scattering compensation for microfacet models": gives back the light
// that rough surfaces lose, because G2 stops every ray that meets a second microfacet
fn multiScatter( energy: vec2<f32>, f0: vec3<f32> ) -> vec3<f32> {
	return vec3<f32>( 1.0 ) + f0 * ( 1.0 / max( energy.x, 0.1 ) - 1.0 );
}

fn energyAt( i: u32 ) -> vec2<f32> {
	return vec2<f32>( u.ggxEnergy[ i >> 2u ][ i & 3u ], u.ggxFlat[ i >> 2u ][ i & 3u ] );
}

// The light that microfacets reflect, and the part of it from flat angles, see _writeGGXEnergy()
fn microfacetEnergy( NoV: f32, roughness: f32 ) -> vec2<f32> {
	let p = vec2<f32>( sqrt( clamp( NoV, 0.0, 1.0 ) ), clamp( roughness, 0.0, 1.0 ) ) * 15.0;
	let cell = min( floor( p ), vec2<f32>( 14.0 ) );
	let t = p - cell;
	let i = u32( cell.y ) * 16u + u32( cell.x );
	return mix( mix( energyAt( i ), energyAt( i + 1u ), t.x ), mix( energyAt( i + 16u ), energyAt( i + 17u ), t.x ), t.y );
}

// How much of all light the surface reflects at once. Only the rest gets to the colour below it.
fn reflectedPart( energy: vec2<f32>, f0: vec3<f32>, f90: f32 ) -> vec3<f32> {
	return min( ( f0 * ( energy.x - energy.y ) + f90 * energy.y ) * multiScatter( energy, f0 ), vec3<f32>( 1.0 ) );
}

// Heitz 2018 "Sampling the GGX Distribution of Visible Normals"
fn sampleGGX_VNDF( ve: vec3<f32>, alpha: f32, u1: f32, u2: f32 ) -> vec3<f32> {
	let vh = safeNormalize( vec3<f32>( alpha * ve.x, alpha * ve.y, max( ve.z, 1e-4 ) ) );
	let lensq = vh.x * vh.x + vh.y * vh.y;
	let t1 = select( vec3<f32>( 1.0, 0.0, 0.0 ), vec3<f32>( - vh.y, vh.x, 0.0 ) * inverseSqrt( lensq ), lensq > 1e-8 );
	let t2 = cross( vh, t1 );
	let r = sqrt( max( u1, 0.0 ) );
	let phi = TWO_PI * u2;
	let p1 = r * cos( phi );
	var p2 = r * sin( phi );
	let s = 0.5 * ( 1.0 + vh.z );
	p2 = ( 1.0 - s ) * sqrt( max( 0.0, 1.0 - p1 * p1 ) ) + s * p2;
	let nh = p1 * t1 + p2 * t2 + sqrt( max( 0.0, 1.0 - p1 * p1 - p2 * p2 ) ) * vh;
	return safeNormalize( vec3<f32>( alpha * nh.x, alpha * nh.y, max( 0.0, nh.z ) ) );
}

struct BSDFEval {
	f: vec3<f32>,
	pdf: f32,
};

fn evalOpaqueBSDF(
	n: vec3<f32>,
	v: vec3<f32>,
	l: vec3<f32>,
	albedo: vec3<f32>,
	roughness: f32,
	metalness: f32,
	ior: f32,
	clearcoat: f32,
	clearcoatRoughness: f32,
	specIntensity: f32
) -> BSDFEval {
	let NoV = max( dot( n, v ), 1e-4 );
	let NoL = max( dot( n, l ), 0.0 );
	if ( NoL <= 1e-5 ) {
		return BSDFEval( vec3<f32>( 0.0 ), 0.0 );
	}

	let h = safeNormalize( v + l );
	let NoH = max( dot( n, h ), 1e-4 );
	let VoH = max( dot( v, h ), 1e-4 );

	let r0 = ( ior - 1.0 ) / max( ior + 1.0, 1e-4 );
	let f0Diel = r0 * r0 * specIntensity;
	let f0 = mix( vec3<f32>( f0Diel ), albedo, metalness );
	let f90 = mix( min( specIntensity, 1.0 ), 1.0, metalness );
	let alpha = max( roughness * roughness, 0.002 );

	let D = dGGX( NoH, alpha );
	let G2 = g2HeightCorrelated( NoV, NoL, alpha );
	let G1 = g1GGX( NoV, alpha );
	let F = fresnelSchlick( VoH, f0, f90 );
	let energy = microfacetEnergy( NoV, roughness );
	let reflected = reflectedPart( energy, f0, f90 );

	let spec = ( D * G2 * F ) / max( 4.0 * NoV * NoL, 1e-5 ) * multiScatter( energy, f0 );
	let diff = albedo * INV_PI * ( 1.0 - metalness ) * ( vec3<f32>( 1.0 ) - reflected );

	var fTotal = diff + spec;

	let pSpec = clamp( mix( luminance( reflected ), 1.0, metalness ), 0.05, 0.95 );
	let pdfSpec = ( D * G1 ) / max( 4.0 * NoV, 1e-5 );
	let pdfDiff = NoL * INV_PI;
	var pdfTotal = mix( pdfDiff, pdfSpec, pSpec );

	if ( clearcoat > 0.01 ) {
		let alphaC = max( clearcoatRoughness * clearcoatRoughness, 0.002 );
		let Dc = dGGX( NoH, alphaC );
		let G2c = g2HeightCorrelated( NoV, NoL, alphaC );
		let G1c = g1GGX( NoV, alphaC );
		let Fc = fresnelSchlick( VoH, vec3<f32>( 0.04 ), 1.0 ).x;
		let coatF = vec3<f32>( clearcoat * Dc * G2c * Fc / max( 4.0 * NoV * NoL, 1e-5 ) );
		let atten = 1.0 - clearcoat * fresnelSchlick( NoV, vec3<f32>( 0.04 ), 1.0 ).x;
		fTotal = fTotal * atten + coatF;
		let pCoat = clamp( clearcoat * fresnelSchlick( NoV, vec3<f32>( 0.04 ), 1.0 ).x, 0.0, 0.8 );
		let pdfCoat = ( Dc * G1c ) / max( 4.0 * NoV, 1e-5 );
		pdfTotal = mix( pdfTotal, pdfCoat, pCoat );
	}

	return BSDFEval( fTotal, max( pdfTotal, 1e-6 ) );
}

fn misPowerHeuristic( pdfA: f32, pdfB: f32 ) -> f32 {
	let a2 = pdfA * pdfA;
	let b2 = pdfB * pdfB;
	return a2 / max( a2 + b2, 1e-12 );
}

// Weight of a light that a ray hit, so that together with the light samples of the last corner it counts once.
// pdfBSDF is negative when that corner did not sample the lights, and 0 when its light samples also went this way
// through glass.
fn hitWeight( pdfBSDF: f32, pdfLight: f32 ) -> f32 {
	if ( pdfBSDF < 0.0 ) {
		return 1.0;
	}
	return misPowerHeuristic( pdfBSDF, pdfLight );
}

// About how much light a point gets from light i, to choose the light to sample. Never 0.
fn lightPower( i: u32, pos: vec3<f32>, n: vec3<f32> ) -> f32 {
	let l = lights[ i ];
	let kind = u32( l.posKind.w + 0.5 );
	let power = luminance( l.colorAux.xyz );
	if ( kind == 1u ) {
		return power * ( max( dot( n, l.uAxisRadius.xyz ), 0.0 ) + 0.05 );
	}

	let center = l.posKind.xyz + select( vec3<f32>( 0.0 ), ( l.uAxisRadius.xyz + l.vAxisArea.xyz ) / 3.0, kind == 3u );
	let toL = center - pos;
	let dist2 = max( dot( toL, toL ), 1e-6 );
	let dir = toL * inverseSqrt( dist2 );
	var strength = power;
	var size = l.uAxisRadius.w * l.uAxisRadius.w;
	var facing = 1.0;
	if ( kind == 4u ) {
		facing = smoothstep( l.vAxisArea.x, max( l.vAxisArea.y, l.vAxisArea.x + 1e-4 ), - dot( dir, l.uAxisRadius.xyz ) );
	} else if ( kind != 2u ) {
		size = max( l.vAxisArea.w, 1e-5 );
		strength = power * size;
		let cosL = - dot( dir, safeNormalize( cross( l.uAxisRadius.xyz, l.vAxisArea.xyz ) ) );
		facing = select( max( cosL, 0.0 ), abs( cosL ), kind == 3u || l.colorAux.w > 0.5 );
	}

	// A wide light also reaches points that its center does not
	let spread = min( size / dist2, 1.0 );
	return strength * min( facing + spread + 0.02, 1.0 ) * min( max( dot( n, dir ), 0.0 ) + spread + 0.05, 1.0 ) / max( dist2, size );
}

// Point and spot lights that a reflected ray comes from. The samples of the light find them too, and share the light with
// it: alone they find the highlight of a smooth surface nearly never, and then it is far too bright. The path goes on.
fn lampsAlong( orig: vec3<f32>, dir: vec3<f32>, normal: vec3<f32>, through: vec3<f32>, pdfBSDF: f32, allPower: f32, most: f32 ) -> vec3<f32> {
	var light = vec3<f32>( 0.0 );
	let rayEps = max( 1e-4, 1.5e-4 * length( orig ) );
	for ( var i = 0u; i < u.lightCount; i = i + 1u ) {
		let l = lights[ i ];
		let kind = u32( l.posKind.w + 0.5 );
		if ( kind != 2u && kind != 4u ) {
			continue;
		}
		// Where the ray meets the disk that the samples are on
		let radius = max( l.uAxisRadius.w, 0.01 );
		let toCenter = l.posKind.xyz - orig;
		let dist2C = dot( toCenter, toCenter );
		let along = dot( toCenter, dir );
		if ( along <= 0.0 || along * along < dist2C * 1e-4 ) {
			continue;
		}
		let t = dist2C / along;
		let aside = dir * t - toCenter;
		if ( dot( aside, aside ) > radius * radius ) {
			continue;
		}
		let dist2 = max( t * t, radius * radius );
		var falloff = 1.0 / dist2;
		if ( kind == 4u ) {
			falloff = falloff * smoothstep( l.vAxisArea.x, max( l.vAxisArea.y, l.vAxisArea.x + 1e-4 ), - dot( dir, safeNormalize( l.uAxisRadius.xyz ) ) );
		}
		let pdfDisk = dist2 * sqrt( dist2C ) / ( PI * radius * radius * along );
		let weight = hitWeight( pdfBSDF, pdfDisk * lightPower( i, orig, normal ) / allPower );
		if ( falloff * weight > 0.0 ) {
			let vis = traceShadowTransmittance( orig, dir, rayEps, max( sqrt( dist2 ) - radius - rayEps, rayEps ) );
			light = light + sanitizeVec3( through * l.colorAux.xyz * vis * ( falloff * pdfDisk * weight ), most );
		}
	}
	return light;
}

fn sunSolidAngle( cosDisk: f32 ) -> f32 {
	return TWO_PI * max( 1.0 - cosDisk, 1e-6 );
}

// ============================================================================
// Main Compute Path Tracer Kernel
// ============================================================================

@compute @workgroup_size( 8, 8, 1 )
fn main( @builtin( global_invocation_id ) gid: vec3<u32> ) {
	if ( gid.x >= u.width || gid.y >= u.height ) {
		return;
	}

	let pixIdx = gid.y * u.width + gid.x;
	var totalRad = vec3<f32>( 0.0 );
	var firstHalf: f32 = 0.0; // luminance of the samples below u.halfEnd, see generateDenoiserWGSL()
	var primaryAlbedo = vec3<f32>( 0.0 );
	var primaryNormal = vec3<f32>( 0.0 );
	var primaryDepth: f32 = 0.0;
	var primaryRough: f32 = 0.0;
	var primaryHits: f32 = 0.0;

	let baseShift = vec2<f32>(
		f32( pcgHash( pixIdx ^ 0x9e3779b9u ) & 0x00ffffffu ) * ( 1.0 / 16777216.0 ),
		f32( pcgHash( pixIdx ^ 0x7f4a7c15u ) & 0x00ffffffu ) * ( 1.0 / 16777216.0 )
	);

	for ( var s: u32 = 0u; s < u.samplesPerDispatch; s = s + 1u ) {
		let sampIdx = u.sampleIndex + s;
		pathSeed = pcgHash( pixIdx * 1973u + u.frameSeed * 26699u + 911u );
		pathIndex = sampIdx;

		// Stratified R2 + Cranley-Patterson sub-pixel anti-aliasing jitter
		let jitter = fract( r2Sequence( sampIdx ) + baseShift );
		let ndcX = ( ( f32( gid.x ) + jitter.x ) / f32( u.width ) ) * 2.0 - 1.0;
		let ndcY = 1.0 - ( ( f32( gid.y ) + jitter.y ) / f32( u.height ) ) * 2.0;

		var rayOrig = u.camPos;
		var rayDir: vec3<f32>;

		if ( u.isOrtho != 0u ) {
			rayOrig = u.camPos + u.camRight * ( ndcX * u.halfWidth ) + u.camUp * ( ndcY * u.halfHeight );
			rayDir = safeNormalize( u.camForward );
		} else {
			rayDir = safeNormalize( u.camForward + u.camRight * ( ndcX * u.halfWidth ) + u.camUp * ( ndcY * u.halfHeight ) );
			// Thin-lens physical optical depth of field
			if ( u.aperture > 1e-5 ) {
				let tFocus = u.focusDistance / max( dot( rayDir, u.camForward ), 1e-4 );
				let focusPoint = rayOrig + rayDir * tFocus;
				let lens = sample2D( 0u );
				let disk = sampleConcentricDisk( lens.x, lens.y ) * u.aperture;
				rayOrig = rayOrig + u.camRight * disk.x + u.camUp * disk.y;
				rayDir = safeNormalize( focusPoint - rayOrig );
			}
		}

		var throughput = vec3<f32>( 1.0 );
		var radiance = vec3<f32>( 0.0 );
		var prevPdfBSDF: f32 = - 1.0; // see hitWeight()
		var prevNormal = vec3<f32>( 0.0 );
		var prevLightPower = 1.0;
		var heroChannel: i32 = - 1;

		for ( var bounce: u32 = 0u; bounce <= u.maxBounces; bounce = bounce + 1u ) {
			let dim = 1u + bounce * 7u;
			// Light that is found right after the first corner is as direct as the light samples of that corner
			let lightClamp = select( u.indirectClamp, 1e5, bounce == 0u || ( bounce == 1u && prevPdfBSDF > 0.0 ) );
			let hit = traceBVHClosest( rayOrig, rayDir, 1e-4, 1e30, bounce == 0u );
			let lightHit = intersectAreaLights( rayOrig, rayDir, select( 1e30, hit.t, hit.hit ) );

			// Direct hit on analytic RectAreaLight softbox
			if ( lightHit.hit ) {
				let contrib = throughput * lightHit.emission * hitWeight( prevPdfBSDF, lightHit.pdfSolidAngle * lightPower( lightHit.index, rayOrig, prevNormal ) / prevLightPower );
				radiance = radiance + sanitizeVec3( contrib, lightClamp );
				break;
			}

			// Miss -> Real 360° HDRI (with 2D CDF MIS) or analytic HDR environment dome
			if ( ! hit.hit ) {
				var envCol: vec3<f32>;
				if ( u.hasEnvMap != 0u ) {
					envCol = evalEnvMapDir( rayDir );
					if ( bounce == 0u ) {
						envCol = envCol * u.envBgIntensity;
					} else {
						envCol = envCol * hitWeight( prevPdfBSDF, evalEnvMapPdf( rayDir ) );
					}
				} else {
					envCol = evalEnvironment( rayDir, prevPdfBSDF < 0.0 );
					if ( prevPdfBSDF > 0.0 && u.hasSceneSun == 0u ) {
						let cosDisk = cos( max( u.sunAngularRadius, 0.002 ) );
						if ( dot( rayDir, safeNormalize( u.sunDir ) ) >= cosDisk ) {
							let pdfSun = 1.0 / sunSolidAngle( cosDisk );
							envCol = envCol + u.sunRadiance * pdfSun * hitWeight( prevPdfBSDF, pdfSun );
						}
					}
				}
				if ( prevPdfBSDF > 0.0 ) {
					for ( var i: u32 = 0u; i < u.lightCount; i = i + 1u ) {
						let l = lights[ i ];
						let cosDisk = cos( max( l.uAxisRadius.w, 0.002 ) );
						if ( u32( l.posKind.w + 0.5 ) == 1u && dot( rayDir, safeNormalize( l.uAxisRadius.xyz ) ) >= cosDisk ) {
							let pdfSun = 1.0 / sunSolidAngle( cosDisk );
							envCol = envCol + l.colorAux.xyz * pdfSun * hitWeight( prevPdfBSDF, pdfSun * lightPower( i, rayOrig, prevNormal ) / prevLightPower );
						}
					}
				}
				radiance = radiance + sanitizeVec3( throughput * envCol, lightClamp );
				break;
			}

			let tp = triPos[ hit.triIdx ];
			let ts = triShade[ hit.triIdx ];
			let mat = materials[ hit.matIdx ];

			let hitPos = rayOrig + rayDir * hit.t;
			let bw = 1.0 - hit.u - hit.v;
			let ngRaw = safeNormalize( cross( tp.e1Pad.xyz, tp.e2Colors.xyz ) );
			var nsRaw = safeNormalize( ts.n0U0.xyz * bw + ts.n1V0.xyz * hit.u + ts.n2U1.xyz * hit.v );
			if ( dot( nsRaw, ngRaw ) < 0.0 ) {
				nsRaw = - nsRaw;
			}

			let frontFace = dot( rayDir, ngRaw ) < 0.0;
			let ng = select( - ngRaw, ngRaw, frontFace );
			var ns = select( - nsRaw, nsRaw, frontFace );

			// Prevent grazing inverted shading normal artifacts on curved meshes
			let V = - rayDir;
			if ( dot( ns, V ) < 1e-3 ) {
				ns = safeNormalize( mix( ns, ng, 0.65 ) );
			}

			let rayEps = max( 1e-4, 1.5e-4 * length( hitPos ) );

			// Interpolate triangle UV coordinates & sample real 2D PBR texture arrays when bound
			let uv0 = vec2<f32>( ts.n0U0.w, ts.n1V0.w );
			let uv1 = vec2<f32>( ts.n2U1.w, ts.uvExtra.x );
			let uv2 = vec2<f32>( ts.uvExtra.y, ts.uvExtra.z );
			let rawUV = uv0 * bw + uv1 * hit.u + uv2 * hit.v;
			let texUV = rawUV * mat.texTransform.xy;

			var baseAlbedo = mat.albedoRoughness.xyz;
			var baseRough = mat.albedoRoughness.w;
			var metalness = mat.emissiveMetal.w;
			var emissive = mat.emissiveMetal.xyz;
			let matFlags = u32( max( mat.texIndices.w, 0.0 ) + 0.5 );
			let albLayer = i32( floor( mat.texIndices.x + 0.5 ) );
			let normLayer = i32( floor( mat.texIndices.y + 0.5 ) );
			let armLayer = i32( floor( mat.texIndices.z + 0.5 ) );

			if ( albLayer >= 0 ) {
				let sampledA = textureSampleLevel( albedoArray, texSampler, texUV, albLayer, 0.0 );
				let linA = select( sampledA.rgb, srgbToLinear( sampledA.rgb ), ( matFlags & 8u ) != 0u );
				baseAlbedo = baseAlbedo * linA;
				if ( ( matFlags & 32u ) != 0u ) {
					emissive = emissive * linA;
				}
			}

			let colorIdx = u32( tp.e2Colors.w );
			if ( colorIdx > 0u ) {
				let tc = triShade[ colorIdx ];
				baseAlbedo = min( baseAlbedo * ( tc.n0U0.xyz * bw + tc.n1V0.xyz * hit.u + tc.n2U1.xyz * hit.v ), vec3<f32>( 1.0 ) );
			}

			if ( armLayer >= 0 ) {
				let arm = textureSampleLevel( armArray, texSampler, texUV, armLayer, 0.0 );
				if ( ( matFlags & 1u ) != 0u ) {
					baseRough = clamp( baseRough * arm.g, 0.02, 0.99 );
				}
				if ( ( matFlags & 2u ) != 0u ) {
					let aoFactor = mix( 1.0, arm.r, clamp( mat.texTransform.w, 0.0, 1.0 ) );
					baseAlbedo = baseAlbedo * aoFactor;
				}
				if ( ( matFlags & 4u ) != 0u ) {
					metalness = clamp( metalness * arm.b, 0.0, 1.0 );
				}
			}

			if ( normLayer >= 0 ) {
				let sampledN = textureSampleLevel( normalArray, texSampler, texUV, normLayer, 0.0 ).rgb;
				let duv1 = ( uv1 - uv0 ) * mat.texTransform.xy;
				let duv2 = ( uv2 - uv0 ) * mat.texTransform.xy;
				ns = applyTangentNormalMap( ns, tp.e1Pad.xyz, tp.e2Colors.xyz, duv1, duv2, sampledN, mat.texTransform.z );
			}

			let procKind = u32( mat.opticalParams.w + 0.5 );
			let procSurf = evalProceduralMaterial(
				procKind,
				hitPos,
				ns,
				baseAlbedo,
				baseRough,
				mat.extraParams.z
			);

			let albedo = procSurf.albedo;
			let roughness = procSurf.roughness;
			ns = procSurf.normal;
			if ( dot( ns, V ) < 1e-3 ) {
				ns = safeNormalize( mix( ns, ng, 0.5 ) );
			}

			let transmission = mat.attenuationTrans.w;
			var ior = mat.opticalParams.x;
			let clearcoat = mat.opticalParams.y;
			let clearcoatRoughness = mat.opticalParams.z;
			let attenColor = mat.attenuationTrans.xyz;
			let attenDist = max( mat.extraParams.x, 1e-3 );
			let dispersion = mat.extraParams.y;
			let specIntensity = mat.extraParams.w;

			// Record primary G-Buffer for albedo-demodulated edge-preserving À-Trous denoiser
			if ( bounce == 0u ) {
				// A picture that glows is a part of the colour, or the denoiser takes it for noise of the light
				let gAlbedo = select( albedo, mix( albedo, attenColor, 0.5 ), transmission > 0.05 ) + emissive;
				let gRough = select( roughness, 0.01, transmission > 0.05 );
				primaryAlbedo = primaryAlbedo + gAlbedo;
				primaryNormal = primaryNormal + ns;
				primaryDepth = primaryDepth + hit.t;
				primaryRough = primaryRough + gRough;
				primaryHits = primaryHits + 1.0;
			}

			// Emissive surface contribution
			if ( dot( emissive, emissive ) > 1e-6 ) {
				if ( tp.e1Pad.w > 0.5 ) {
					// One of the lights
					let pdfPick = lightPower( u32( tp.e1Pad.w + 0.5 ) - 1u, rayOrig, prevNormal ) / prevLightPower;
					let pdfLight = pdfPick * hit.t * hit.t / max( max( ts.uvExtra.w, 1e-5 ) * abs( dot( ngRaw, rayDir ) ), 1e-12 );
					radiance = radiance + sanitizeVec3( throughput * emissive * hitWeight( prevPdfBSDF, pdfLight ), lightClamp );
				} else {
					radiance = radiance + sanitizeVec3( throughput * emissive, select( u.indirectClamp, 1e5, bounce == 0u ) );
				}
			}

			// ----------------------------------------------------------------
			// Dielectric Glass & Crystal Transmission (Beer-Lambert + Dispersion)
			// ----------------------------------------------------------------
			if ( transmission > 0.01 && sample2D( dim ).x < transmission * ( 1.0 - metalness ) ) {
				// Volume Beer-Lambert absorption when exiting glass interior
				if ( ! frontFace ) {
					let safeAtten = clamp( attenColor, vec3<f32>( 1e-4 ), vec3<f32>( 1.0 ) );
					let sigmaA = - log( safeAtten ) / attenDist;
					throughput = throughput * exp( - sigmaA * hit.t );
				}

				// Hero-wavelength chromatic dispersion on crystal prisms
				if ( dispersion > 0.001 ) {
					if ( heroChannel < 0 ) {
						let pick = sample2D( dim ).y;
						if ( pick < 0.3333333 ) {
							heroChannel = 0;
							throughput = throughput * vec3<f32>( 3.0, 0.0, 0.0 );
						} else if ( pick < 0.6666667 ) {
							heroChannel = 1;
							throughput = throughput * vec3<f32>( 0.0, 3.0, 0.0 );
						} else {
							heroChannel = 2;
							throughput = throughput * vec3<f32>( 0.0, 0.0, 3.0 );
						}
					}
					let deltaIor = dispersion * 0.048;
					if ( heroChannel == 0 ) {
						ior = max( 1.01, ior - deltaIor );
					} else if ( heroChannel == 2 ) {
						ior = ior + deltaIor;
					}
				}

				var microN = ns;
				if ( roughness > 0.025 ) {
					let basis = buildONB( ns );
					let ve = toLocal( basis, V );
					let alphaG = max( roughness * roughness, 0.002 );
					let xi = sample2D( dim + 1u );
					let hLoc = sampleGGX_VNDF( ve, alphaG, xi.x, xi.y );
					microN = safeNormalize( toWorld( basis, hLoc ) );
				}

				let eta = select( ior, 1.0 / max( ior, 1.001 ), frontFace );
				let cosI = clamp( dot( V, microN ), 0.0, 1.0 );
				let F = fresnelDielectric( cosI, eta );

				if ( sample2D( dim + 2u ).x < F ) {
					// Fresnel reflection
					let reflDir = safeNormalize( reflect( rayDir, microN ) );
					if ( dot( reflDir, ng ) <= 0.0 ) {
						rayDir = safeNormalize( reflect( rayDir, ng ) );
					} else {
						rayDir = reflDir;
					}
					rayOrig = hitPos + ng * rayEps;
					prevPdfBSDF = - 1.0;
					if ( frontFace ) {
						radiance = radiance + lampsAlong( rayOrig, rayDir, ns, throughput, prevPdfBSDF, prevLightPower, lightClamp );
					}
				} else {
					// Snell refraction across glass boundary
					let refrDir = refract( rayDir, microN, eta );
					if ( dot( refrDir, refrDir ) < 1e-6 ) {
						rayDir = safeNormalize( reflect( rayDir, ng ) );
						rayOrig = hitPos + ng * rayEps;
						prevPdfBSDF = - 1.0;
					} else {
						rayDir = safeNormalize( refrDir );
						rayOrig = hitPos - ng * rayEps;
						prevPdfBSDF = min( prevPdfBSDF, 0.0 );
						if ( frontFace ) {
							throughput = throughput * mix( vec3<f32>( 1.0 ), albedo, 0.35 );
						}
					}
				}

				continue;
			}

			// ----------------------------------------------------------------
			// Next Event Estimation (NEE) with Power-Heuristic MIS
			// ----------------------------------------------------------------
			let shadowOrigin = hitPos + ng * rayEps;

			// 1. Sample 1 scene light (RectAreaLight / DirectionalLight / PointLight / EmissiveTri)
			if ( u.lightCount > 0u ) {
				var pickIdx = 0u;
				var pickPower = 1.0;
				var roll = sample2D( dim + 2u ).x;
				prevLightPower = 0.0;
				for ( var i: u32 = 0u; i < u.lightCount; i = i + 1u ) {
					let power = lightPower( i, shadowOrigin, ns );
					prevLightPower = prevLightPower + power;
					let p = power / prevLightPower;
					if ( roll < p ) {
						pickIdx = i;
						pickPower = power;
						roll = roll / p;
					} else {
						roll = ( roll - p ) / ( 1.0 - p );
					}
				}
				let xi = sample2D( dim + 3u );
				let l = lights[ pickIdx ];
				let kind = u32( l.posKind.w + 0.5 );
				let lightScale = prevLightPower / pickPower;

				if ( kind == 0u ) {
					// RectAreaLight softbox
					let su = xi.x * 2.0 - 1.0;
					let sv = xi.y * 2.0 - 1.0;
					let lp = l.posKind.xyz + l.uAxisRadius.xyz * su + l.vAxisArea.xyz * sv;
					let ln = safeNormalize( cross( l.uAxisRadius.xyz, l.vAxisArea.xyz ) );
					let toL = lp - hitPos;
					let dist2 = dot( toL, toL );
					let dist = sqrt( max( dist2, 1e-8 ) );
					let L = toL / dist;
					let NoL = dot( ns, L );
					let rawCosL = dot( ln, - L );
					let cosL = select( rawCosL, abs( rawCosL ), l.colorAux.w > 0.5 );
					if ( NoL > 1e-4 && cosL > 1e-4 && dot( ng, L ) > 0.0 ) {
						let area = max( l.vAxisArea.w, 1e-5 );
						let pdfLight = dist2 / ( area * cosL * lightScale );
						let bsdf = evalOpaqueBSDF( ns, V, L, albedo, roughness, metalness, ior, clearcoat, clearcoatRoughness, specIntensity );
						if ( bsdf.pdf > 1e-6 ) {
							let vis = traceTo( shadowOrigin, lp, rayEps );
							if ( dot( vis, vis ) > 1e-6 ) {
								let wMIS = misPowerHeuristic( pdfLight, bsdf.pdf );
								let direct = throughput * l.colorAux.xyz * bsdf.f * NoL * vis * ( wMIS / max( pdfLight, 1e-6 ) );
								radiance = radiance + select( sanitizeVec3( direct, u.indirectClamp ), sanitizeVec3( direct, 1e5 ), bounce == 0u );
							}
						}
					}
				} else if ( kind == 1u ) {
					// DirectionalLight with physical angular sun disk radius
					let lightDir = safeNormalize( l.uAxisRadius.xyz );
					let cosMax = cos( max( l.uAxisRadius.w, 0.002 ) );
					let L = sampleConeUniform( lightDir, cosMax, xi.x, xi.y );
					let NoL = dot( ns, L );
					if ( NoL > 1e-4 && dot( ng, L ) > 0.0 ) {
						let bsdf = evalOpaqueBSDF( ns, V, L, albedo, roughness, metalness, ior, clearcoat, clearcoatRoughness, specIntensity );
						let vis = traceShadowTransmittance( shadowOrigin, L, rayEps, 1e20 );
						if ( dot( vis, vis ) > 1e-6 ) {
							let wMIS = misPowerHeuristic( 1.0 / ( sunSolidAngle( cosMax ) * lightScale ), bsdf.pdf );
							let direct = throughput * l.colorAux.xyz * bsdf.f * NoL * vis * ( lightScale * wMIS );
							radiance = radiance + select( sanitizeVec3( direct, u.indirectClamp ), sanitizeVec3( direct, 1e5 ), bounce == 0u );
						}
					}
				} else if ( kind == 2u ) {
					// PointLight / Physical SphereLight
					let radius = max( l.uAxisRadius.w, 0.01 );
					let toCenter = l.posKind.xyz - hitPos;
					let distC = length( toCenter );
					let dirC = toCenter / max( distC, 1e-5 );
					let disk = sampleConcentricDisk( xi.x, xi.y ) * radius;
					let basisL = buildONB( dirC );
					let lp = l.posKind.xyz + basisL.t * disk.x + basisL.b * disk.y;
					let toL = lp - hitPos;
					let dist2 = max( dot( toL, toL ), radius * radius );
					let dist = sqrt( dist2 );
					let L = toL / dist;
					let NoL = dot( ns, L );
					if ( NoL > 1e-4 && dot( ng, L ) > 0.0 ) {
						let bsdf = evalOpaqueBSDF( ns, V, L, albedo, roughness, metalness, ior, clearcoat, clearcoatRoughness, specIntensity );
						let vis = traceShadowTransmittance( shadowOrigin, L, rayEps, max( dist - radius - rayEps, rayEps ) );
						if ( dot( vis, vis ) > 1e-6 ) {
							let atten = 1.0 / dist2;
							let wMIS = misPowerHeuristic( dist2 / ( PI * radius * radius * max( dot( dirC, L ), 1e-4 ) * lightScale ), bsdf.pdf );
							let direct = throughput * l.colorAux.xyz * bsdf.f * NoL * atten * vis * ( lightScale * wMIS );
							radiance = radiance + select( sanitizeVec3( direct, u.indirectClamp ), sanitizeVec3( direct, 1e5 ), bounce == 0u );
						}
					}
				} else if ( kind == 4u ) {
					// Physical SpotLight with smooth outer/inner cone penumbra + soft emitter disk radius
					let radius = max( l.uAxisRadius.w, 0.01 );
					let spotAxis = safeNormalize( l.uAxisRadius.xyz );
					let cosOuter = l.vAxisArea.x;
					let cosInner = max( l.vAxisArea.y, cosOuter + 1e-4 );
					let toCenter = l.posKind.xyz - hitPos;
					let distC = length( toCenter );
					let dirC = toCenter / max( distC, 1e-5 );
					let disk = sampleConcentricDisk( xi.x, xi.y ) * radius;
					let basisL = buildONB( dirC );
					let lp = l.posKind.xyz + basisL.t * disk.x + basisL.b * disk.y;
					let toL = lp - hitPos;
					let dist2 = max( dot( toL, toL ), radius * radius );
					let dist = sqrt( dist2 );
					let L = toL / dist;
					let NoL = dot( ns, L );
					let cosAng = dot( - L, spotAxis );
					let spotCone = smoothstep( cosOuter, cosInner, cosAng );
					if ( NoL > 1e-4 && dot( ng, L ) > 0.0 && spotCone > 1e-4 ) {
						let bsdf = evalOpaqueBSDF( ns, V, L, albedo, roughness, metalness, ior, clearcoat, clearcoatRoughness, specIntensity );
						let vis = traceShadowTransmittance( shadowOrigin, L, rayEps, max( dist - radius - rayEps, rayEps ) );
						if ( dot( vis, vis ) > 1e-6 ) {
							let atten = spotCone / dist2;
							let wMIS = misPowerHeuristic( dist2 / ( PI * radius * radius * max( dot( dirC, L ), 1e-4 ) * lightScale ), bsdf.pdf );
							let direct = throughput * l.colorAux.xyz * bsdf.f * NoL * atten * vis * ( lightScale * wMIS );
							radiance = radiance + select( sanitizeVec3( direct, u.indirectClamp ), sanitizeVec3( direct, 1e5 ), bounce == 0u );
						}
					}
				} else {
					// Emissive triangle mesh light
					let r1 = sqrt( xi.x );
					let r2 = xi.y;
					let lp = l.posKind.xyz + l.uAxisRadius.xyz * ( 1.0 - r1 ) + l.vAxisArea.xyz * ( r2 * r1 );
					let ln = safeNormalize( cross( l.uAxisRadius.xyz, l.vAxisArea.xyz ) );
					let toL = lp - hitPos;
					let dist2 = dot( toL, toL );
					let dist = sqrt( max( dist2, 1e-8 ) );
					let L = toL / dist;
					let NoL = dot( ns, L );
					let cosL = abs( dot( ln, - L ) );
					if ( NoL > 1e-4 && cosL > 1e-4 && dot( ng, L ) > 0.0 ) {
						let area = max( l.vAxisArea.w, 1e-5 );
						let pdfLight = dist2 / ( area * cosL * lightScale );
						let bsdf = evalOpaqueBSDF( ns, V, L, albedo, roughness, metalness, ior, clearcoat, clearcoatRoughness, specIntensity );
						if ( bsdf.pdf > 1e-6 ) {
							let vis = traceTo( shadowOrigin, lp, rayEps );
							if ( dot( vis, vis ) > 1e-6 ) {
								let wMIS = misPowerHeuristic( pdfLight, bsdf.pdf );
								let direct = throughput * l.colorAux.xyz * bsdf.f * NoL * vis * ( wMIS / max( pdfLight, 1e-6 ) );
								radiance = radiance + select( sanitizeVec3( direct, u.indirectClamp ), sanitizeVec3( direct, 1e5 ), bounce == 0u );
							}
						}
					}
				}
			}

			// 2. Real 360° HDRI 2D-CDF Importance-Sampled NEE (exact Cycles MIS!) OR procedural physical sun disk NEE
			if ( u.hasEnvMap != 0u ) {
				let xi = sample2D( dim + 4u );
				let envS = sampleEnvMapMIS( xi.x, xi.y );
				let NoL = dot( ns, envS.dir );
				if ( NoL > 1e-4 && dot( ng, envS.dir ) > 0.0 && envS.pdf > 1e-6 ) {
					let bsdf = evalOpaqueBSDF( ns, V, envS.dir, albedo, roughness, metalness, ior, clearcoat, clearcoatRoughness, specIntensity );
					if ( bsdf.pdf > 1e-6 ) {
						let vis = traceShadowTransmittance( shadowOrigin, envS.dir, rayEps, 1e20 );
						if ( dot( vis, vis ) > 1e-6 ) {
							let wMIS = misPowerHeuristic( envS.pdf, bsdf.pdf );
							let direct = throughput * envS.radiance * bsdf.f * NoL * vis * ( wMIS / max( envS.pdf, 1e-6 ) );
							radiance = radiance + select( sanitizeVec3( direct, u.indirectClamp ), sanitizeVec3( direct, 1e5 ), bounce == 0u );
						}
					}
				}
			} else if ( u.hasSceneSun == 0u && dot( u.sunRadiance, u.sunRadiance ) > 1e-6 ) {
				let sunD = safeNormalize( u.sunDir );
				let cosMax = cos( max( u.sunAngularRadius, 0.002 ) );
				let xi = sample2D( dim + 4u );
				let L = sampleConeUniform( sunD, cosMax, xi.x, xi.y );
				let NoL = dot( ns, L );
				if ( NoL > 1e-4 && dot( ng, L ) > 0.0 ) {
					let bsdf = evalOpaqueBSDF( ns, V, L, albedo, roughness, metalness, ior, clearcoat, clearcoatRoughness, specIntensity );
					let vis = traceShadowTransmittance( shadowOrigin, L, rayEps, 1e20 );
					if ( dot( vis, vis ) > 1e-6 ) {
						let wMIS = misPowerHeuristic( 1.0 / sunSolidAngle( cosMax ), bsdf.pdf );
						let direct = throughput * u.sunRadiance * bsdf.f * NoL * vis * wMIS;
						radiance = radiance + select( sanitizeVec3( direct, u.indirectClamp ), sanitizeVec3( direct, 1e5 ), bounce == 0u );
					}
				}
			}

			// ----------------------------------------------------------------
			// BSDF Importance Sampling for Indirect Bounce
			// ----------------------------------------------------------------
			let basis = buildONB( ns );
			let ve = toLocal( basis, V );
			let NoV = max( ve.z, 1e-4 );

			let r0 = ( ior - 1.0 ) / max( ior + 1.0, 1e-4 );
			let f0Diel = r0 * r0 * specIntensity;
			let f0 = mix( vec3<f32>( f0Diel ), albedo, metalness );
			let f90 = mix( min( specIntensity, 1.0 ), 1.0, metalness );
			let energy = microfacetEnergy( NoV, roughness );
			let reflected = reflectedPart( energy, f0, f90 );

			let pCoat = select( 0.0, clamp( clearcoat * fresnelSchlick( NoV, vec3<f32>( 0.04 ), 1.0 ).x, 0.0, 0.8 ), clearcoat > 0.01 );
			let lobeRoll = sample2D( dim + 5u );
			let xi = sample2D( dim + 6u );
			var nextDir: vec3<f32>;

			if ( pCoat > 0.0 && lobeRoll.x < pCoat ) {
				// Clearcoat GGX VNDF lobe
				let alphaC = max( clearcoatRoughness * clearcoatRoughness, 0.002 );
				let hLoc = sampleGGX_VNDF( ve, alphaC, xi.x, xi.y );
				let lLoc = reflect( - ve, hLoc );
				if ( lLoc.z <= 1e-4 ) {
					break;
				}
				nextDir = safeNormalize( toWorld( basis, lLoc ) );
				let VoH = max( dot( ve, hLoc ), 1e-4 );
				let Fc = fresnelSchlick( VoH, vec3<f32>( 0.04 ), 1.0 ).x;
				let G2overG1 = g2HeightCorrelated( NoV, lLoc.z, alphaC ) / max( g1GGX( NoV, alphaC ), 1e-5 );
				throughput = throughput * vec3<f32>( ( clearcoat * Fc * G2overG1 ) / max( pCoat, 1e-4 ) );
			} else {
				if ( pCoat > 0.0 ) {
					let coatAtten = 1.0 - clearcoat * fresnelSchlick( NoV, vec3<f32>( 0.04 ), 1.0 ).x;
					throughput = throughput * ( coatAtten / max( 1.0 - pCoat, 1e-4 ) );
				}

				let pSpec = clamp( mix( luminance( reflected ), 1.0, metalness ), 0.05, 0.95 );

				if ( lobeRoll.y < pSpec ) {
					// Metallic / Dielectric Specular GGX VNDF lobe
					let alpha = max( roughness * roughness, 0.002 );
					let hLoc = sampleGGX_VNDF( ve, alpha, xi.x, xi.y );
					let lLoc = reflect( - ve, hLoc );
					if ( lLoc.z <= 1e-4 ) {
						break;
					}
					nextDir = safeNormalize( toWorld( basis, lLoc ) );
					let VoH = max( dot( ve, hLoc ), 1e-4 );
					let F = fresnelSchlick( VoH, f0, f90 );
					let G2overG1 = g2HeightCorrelated( NoV, lLoc.z, alpha ) / max( g1GGX( NoV, alpha ), 1e-5 );
					throughput = throughput * ( F * G2overG1 / max( pSpec, 1e-4 ) ) * multiScatter( energy, f0 );
				} else {
					// Diffuse Lambertian cosine-weighted hemisphere lobe
					let lLoc = sampleCosineHemisphere( xi.x, xi.y );
					nextDir = safeNormalize( toWorld( basis, lLoc ) );
					let diffWeight = albedo * ( 1.0 - metalness ) * ( vec3<f32>( 1.0 ) - reflected ) / max( 1.0 - pSpec, 1e-4 );
					throughput = throughput * diffWeight;
				}
			}

			if ( dot( nextDir, ng ) <= 0.0 ) {
				break;
			}

			rayOrig = shadowOrigin;
			rayDir = nextDir;
			prevNormal = ns;
			prevPdfBSDF = evalOpaqueBSDF( ns, V, nextDir, albedo, roughness, metalness, ior, clearcoat, clearcoatRoughness, specIntensity ).pdf;
			radiance = radiance + lampsAlong( rayOrig, rayDir, ns, throughput, prevPdfBSDF, prevLightPower, select( u.indirectClamp, 1e5, bounce == 0u ) );

			// Russian Roulette path termination after bounce 3
			if ( bounce >= 3u ) {
				let pSurvive = clamp( max( throughput.x, max( throughput.y, throughput.z ) ), 0.05, 0.95 );
				if ( sample2D( dim + 2u ).y > pSurvive ) {
					break;
				}
				throughput = throughput / pSurvive;
			}
		}

		let sampleRad = sanitizeVec3( radiance, 1e5 );
		totalRad = totalRad + sampleRad;
		if ( sampIdx < u.halfEnd ) {
			firstHalf = firstHalf + luminance( sampleRad );
		}
	}

	// Accumulate linear HDR radiance
	if ( u.sampleIndex == 0u ) {
		accumBuffer[ pixIdx ] = vec4<f32>( totalRad, firstHalf );
		if ( primaryHits > 0.0 ) {
			let invH = 1.0 / primaryHits;
			gbufAlbedo[ pixIdx ] = vec4<f32>( primaryAlbedo * invH, primaryRough * invH );
			gbufNormalDepth[ pixIdx ] = vec4<f32>( safeNormalize( primaryNormal ), primaryDepth * invH );
		} else {
			gbufAlbedo[ pixIdx ] = vec4<f32>( 0.0, 0.0, 0.0, 1.0 );
			gbufNormalDepth[ pixIdx ] = vec4<f32>( 0.0, 0.0, 0.0, 0.0 );
		}
	} else {
		let prev = accumBuffer[ pixIdx ];
		accumBuffer[ pixIdx ] = vec4<f32>( prev.xyz + totalRad, prev.w + firstHalf );
		// The guides are averages over all samples, as the light is: the denoiser divides the light by the albedo
		if ( primaryHits > 0.0 ) {
			let prevND = gbufNormalDepth[ pixIdx ];
			let prevAlb = gbufAlbedo[ pixIdx ];
			let invH = 1.0 / primaryHits;
			let w = f32( u.samplesPerDispatch ) / f32( u.sampleIndex + u.samplesPerDispatch );
			if ( prevND.w > 0.0 ) {
				gbufAlbedo[ pixIdx ] = mix( prevAlb, vec4<f32>( primaryAlbedo * invH, primaryRough * invH ), w );
				gbufNormalDepth[ pixIdx ] = vec4<f32>(
					safeNormalize( mix( prevND.xyz, safeNormalize( primaryNormal ), w ) ),
					mix( prevND.w, primaryDepth * invH, w )
				);
			} else {
				gbufAlbedo[ pixIdx ] = vec4<f32>( primaryAlbedo * invH, primaryRough * invH );
				gbufNormalDepth[ pixIdx ] = vec4<f32>( safeNormalize( primaryNormal ), primaryDepth * invH );
			}
		}
	}
}
`;

}

/**
 * Generates the edge-preserving À-Trous Wavelet Denoiser WGSL compute shader (`@workgroup_size(8, 8)`).
 *
 * How much it smooths depends on how far apart the two halves of the samples still are, so a picture with many
 * samples stays as it is. The number of samples and their spread would not do: the sampler is several times better
 * than random numbers, and how much depends on the scene.
 *
 * Stage 0 divides the light by the albedo and estimates its noise. Stage 1 is one pass of the filter, a 5×5
 * B3-spline kernel with growing steps (`1, 2, 4, 8, ...`), guided by the normals, depth, albedo and light of the
 * primary hits. Stage 2 puts the albedo back, and goes back towards the picture before the filter where the filter
 * changed it by more than its noise.
 *
 * @return {string} Complete valid WGSL compute shader source.
 */
function generateDenoiserWGSL() {

	return /* wgsl */ `
// Albedo-Demodulated Edge-Preserving À-Trous Wavelet Denoiser (Cycles / SVGF style)

struct DenoiseUniforms {
	width: u32,
	height: u32,
	stepSize: u32,
	stage: u32,
	demodulateAlbedo: u32,
	sigmaDepth: f32,
	sigmaAlbedo: f32,
	invSamples: f32,
	invFirstHalf: f32,
	invSecondHalf: f32,
	noiseScale: f32,
	_pad0: f32,
};

@group(0) @binding(0) var<uniform> du: DenoiseUniforms;
@group(0) @binding(1) var<storage, read> srcRadiance: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> dstRadiance: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> gbufAlbedo: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read> gbufNormalDepth: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read> accumBuffer: array<vec4<f32>>;

fn sanitizeHDR( c: vec3<f32> ) -> vec3<f32> {
	let rx = select( 0.0, c.x, ( c.x >= 0.0 ) && ( c.x <= 1e6 ) );
	let ry = select( 0.0, c.y, ( c.y >= 0.0 ) && ( c.y <= 1e6 ) );
	let rz = select( 0.0, c.z, ( c.z >= 0.0 ) && ( c.z <= 1e6 ) );
	return vec3<f32>( rx, ry, rz );
}

fn luma( c: vec3<f32> ) -> f32 {
	return dot( c, vec3<f32>( 0.2126, 0.7152, 0.0722 ) );
}

fn demodFactor( albRough: vec4<f32> ) -> vec3<f32> {
	if ( du.demodulateAlbedo != 0u && albRough.w >= 0.055 ) {
		return max( albRough.xyz, vec3<f32>( 0.05 ) );
	}
	return vec3<f32>( 1.0 );
}

fn accumulated( idx: u32 ) -> vec3<f32> {
	return sanitizeHDR( accumBuffer[ idx ].xyz * du.invSamples );
}

// Expected squared error of the luminance
fn sampleNoise( idx: u32 ) -> f32 {
	let sum = accumBuffer[ idx ];
	let d = sum.w * du.invFirstHalf - ( luma( sum.xyz ) - sum.w ) * du.invSecondHalf;
	return min( d * d * du.noiseScale, 1e12 );
}

// How much of the light of a pixel is the highlight of a small lamp on a smooth surface. The filter would spread it over
// the darker pixels around it, so it stays out. Light that only a few samples have found is noise instead.
fn glint( p: vec2<i32>, idx: u32, size: vec2<i32> ) -> f32 {
	let l = luma( accumulated( idx ) );
	let known = ( 1.0 - smoothstep( 0.15, 0.3, gbufAlbedo[ idx ].w ) ) * ( 1.0 - smoothstep( 0.3, 0.7, sampleNoise( idx ) / max( l * l, 1e-12 ) ) );
	if ( gbufNormalDepth[ idx ].w <= 0.0 || known <= 0.0 ) {
		return 0.0;
	}
	var dark = 0.0;
	var count = 0.0;
	for ( var y: i32 = max( p.y - 2i, 0i ); y <= min( p.y + 2i, size.y - 1i ); y = y + 1i ) {
		for ( var x: i32 = max( p.x - 2i, 0i ); x <= min( p.x + 2i, size.x - 1i ); x = x + 1i ) {
			let other = luma( accumulated( u32( y * size.x + x ) ) );
			if ( other < l * 0.125 ) {
				dark = dark + other;
				count = count + 1.0;
			}
		}
	}
	return select( 0.0, known * ( 1.0 - 2.0 * dark / ( count * l ) ), count > 2.0 );
}

fn prepare( p: vec2<i32>, pixIdx: u32, size: vec2<i32> ) {
	var noise = 0.0;
	var sumW = 0.0;
	for ( var y: i32 = max( p.y - 2i, 0i ); y <= min( p.y + 2i, size.y - 1i ); y = y + 1i ) {
		for ( var x: i32 = max( p.x - 2i, 0i ); x <= min( p.x + 2i, size.x - 1i ); x = x + 1i ) {
			let w = f32( ( 3i - abs( x - p.x ) ) * ( 3i - abs( y - p.y ) ) );
			noise = noise + sampleNoise( u32( y * size.x + x ) ) * w;
			sumW = sumW + w;
		}
	}
	let df = demodFactor( gbufAlbedo[ pixIdx ] );
	let scale = luma( df );
	let part = glint( p, pixIdx, size );
	dstRadiance[ pixIdx ] = vec4<f32>( accumulated( pixIdx ) * ( 1.0 - part ) / df, select( 1.0, - 1.0, part > 0.0 ) * max( noise / ( sumW * scale * scale ), 1e-30 ) );
}

fn finish( p: vec2<i32>, pixIdx: u32, size: vec2<i32> ) {
	var noise = 0.0;
	var change = 0.0;
	for ( var y: i32 = max( p.y - 2i, 0i ); y <= min( p.y + 2i, size.y - 1i ); y = y + 1i ) {
		for ( var x: i32 = max( p.x - 2i, 0i ); x <= min( p.x + 2i, size.x - 1i ); x = x + 1i ) {
			let idx = u32( y * size.x + x );
			let w = f32( ( 3i - abs( x - p.x ) ) * ( 3i - abs( y - p.y ) ) );
			if ( srcRadiance[ idx ].w < 0.0 ) { // has a glint
				continue;
			}
			let d = luma( accumulated( idx ) ) - luma( srcRadiance[ idx ].xyz * demodFactor( gbufAlbedo[ idx ] ) );
			noise = noise + sampleNoise( idx ) * w;
			change = change + min( d * d, 1e12 ) * w;
		}
	}
	let sharp = accumulated( pixIdx ) * glint( p, pixIdx, size );
	let filtered = srcRadiance[ pixIdx ].xyz * demodFactor( gbufAlbedo[ pixIdx ] ) + sharp;
	let keep = min( 1.0, 4.0 * noise / max( change, 1e-12 ) );
	dstRadiance[ pixIdx ] = vec4<f32>( sanitizeHDR( mix( accumulated( pixIdx ), filtered, keep ) ), 1.0 );
}

@compute @workgroup_size( 8, 8, 1 )
fn main( @builtin( global_invocation_id ) gid: vec3<u32> ) {
	if ( gid.x >= du.width || gid.y >= du.height ) {
		return;
	}

	let p = vec2<i32>( gid.xy );
	let size = vec2<i32>( i32( du.width ), i32( du.height ) );
	let pixIdx = gid.y * du.width + gid.x;
	if ( du.stage == 0u ) {
		prepare( p, pixIdx, size );
		return;
	}
	if ( du.stage == 2u ) {
		finish( p, pixIdx, size );
		return;
	}

	let s0 = srcRadiance[ pixIdx ];
	let c0 = s0.xyz;
	let nd0 = gbufNormalDepth[ pixIdx ];
	let d0 = nd0.w;

	// Preserve crisp background sky / non-geometry pixels untouched
	if ( d0 <= 0.0 ) {
		dstRadiance[ pixIdx ] = s0;
		return;
	}

	let n0 = nd0.xyz;
	let albRough0 = gbufAlbedo[ pixIdx ];
	let a0 = albRough0.xyz;
	let rough0 = albRough0.w;
	let l0 = luma( c0 );

	// Keep razor-sharp optical crystal glass & mirror surfaces crisp across wide À-Trous passes
	if ( rough0 < 0.055 && du.stepSize > 1u ) {
		dstRadiance[ pixIdx ] = s0;
		return;
	}

	let isDemod0 = ( du.demodulateAlbedo != 0u && rough0 >= 0.055 );
	let sigmaD = max( du.sigmaDepth * max( d0, 0.1 ) * f32( du.stepSize ), 1e-4 );
	// When demodulating albedo, fine texture grain is already separated — allow smooth lighting filter across micro-grain!
	let sigmaA = select( max( du.sigmaAlbedo, 0.02 ), max( du.sigmaAlbedo * 3.5, 0.35 ), isDemod0 );

	var kernel = array<f32, 3>( 0.375, 0.25, 0.0625 );
	let stepI = i32( du.stepSize );
	let wMax = size.x - 1i;
	let hMax = size.y - 1i;

	var noise = 0.0;
	for ( var dy: i32 = - 1i; dy <= 1i; dy = dy + 1i ) {
		for ( var dx: i32 = - 1i; dx <= 1i; dx = dx + 1i ) {
			let nIdx = u32( clamp( p.y + dy, 0i, hMax ) * size.x + clamp( p.x + dx, 0i, wMax ) );
			noise = noise + abs( srcRadiance[ nIdx ].w ) * f32( ( 2i - abs( dx ) ) * ( 2i - abs( dy ) ) );
		}
	}
	let sigmaL = 5.0 * sqrt( noise / 16.0 ) + 1e-4;

	var sumW = kernel[ 0 ] * kernel[ 0 ];
	var sumCol = c0 * sumW;
	var sumNoise = abs( s0.w ) * sumW * sumW;

	for ( var dy: i32 = - 2i; dy <= 2i; dy = dy + 1i ) {
		let ky = kernel[ abs( dy ) ];
		let sy = clamp( p.y + dy * stepI, 0i, hMax );

		for ( var dx: i32 = - 2i; dx <= 2i; dx = dx + 1i ) {
			if ( dx == 0i && dy == 0i ) {
				continue;
			}
			let sx = clamp( p.x + dx * stepI, 0i, wMax );
			let nIdx = u32( sy ) * du.width + u32( sx );
			let nd1 = gbufNormalDepth[ nIdx ];
			let d1 = nd1.w;

			// Never bleed background sky across foreground geometry edges
			if ( d1 <= 0.0 ) {
				continue;
			}

			let albRough1 = gbufAlbedo[ nIdx ];
			let isDemod1 = ( du.demodulateAlbedo != 0u && albRough1.w >= 0.055 );
			// Never mix demodulated diffuse illumination with non-demodulated glass/mirror radiance
			if ( isDemod0 != isDemod1 ) {
				continue;
			}

			let n1 = nd1.xyz;
			let ndot = max( dot( n0, n1 ), 0.0 );
			let wN = select( 0.0, pow( max( ndot, 1e-4 ), 96.0 ), ndot > 1e-4 );
			if ( wN < 1e-5 ) {
				continue;
			}

			let wD = exp( - abs( d0 - d1 ) / sigmaD );
			let a1 = albRough1.xyz;
			let wA = exp( - length( a0 - a1 ) / sigmaA );

			let s1 = srcRadiance[ nIdx ];
			let l1 = luma( s1.xyz );
			let wL = exp( - abs( l0 - l1 ) / sigmaL );

			let w = kernel[ abs( dx ) ] * ky * wN * wD * wA * wL;
			sumCol = sumCol + s1.xyz * w;
			sumNoise = sumNoise + abs( s1.w ) * w * w;
			sumW = sumW + w;
		}
	}

	dstRadiance[ pixIdx ] = vec4<f32>( sanitizeHDR( sumCol / sumW ), select( 1.0, - 1.0, s0.w < 0.0 ) * max( sumNoise / ( sumW * sumW ), 1e-30 ) );
}
`;

}

/**
 * Shared WGSL Blender 4.x AgX Filmic tone mapping snippet used by both the display
 * render pipeline and the RGBA8 readback compute pass.
 *
 * @private
 * @return {string} WGSL helper functions for Blender 4.x AgX tone mapping.
 */
function _getAgXWGSLSnippet() {

	return /* wgsl */ `
const AGX_MIN_EV: f32 = - 12.47393;
const AGX_MAX_EV: f32 = 4.026069;
const AGX_INV_EV_SPAN: f32 = 1.0 / ( 4.026069 - ( - 12.47393 ) );

fn agxDefaultContrastApprox( x: vec3<f32> ) -> vec3<f32> {
	let x2 = x * x;
	let x4 = x2 * x2;
	let y = 15.5 * x4 * x2
		- 40.14 * x4 * x
		+ 31.96 * x4
		- 6.868 * x2 * x
		+ 0.4298 * x2
		+ 0.1191 * x
		- vec3<f32>( 0.00232 );
	return clamp( y, vec3<f32>( 0.0 ), vec3<f32>( 1.0 ) );
}

fn evaluateBlenderAgX(
	linearRGB: vec3<f32>,
	exposure: f32,
	lookSlope: vec3<f32>,
	lookOffset: vec3<f32>,
	lookPower: vec3<f32>,
	lookSaturation: f32
) -> vec3<f32> {
	let agxInset = mat3x3<f32>(
		vec3<f32>( 0.842479062253094, 0.0423282422610123, 0.0423756549057051 ),
		vec3<f32>( 0.0784335999999992, 0.878468636469772, 0.0784336 ),
		vec3<f32>( 0.0792237451477643, 0.0791661274605434, 0.879142973793104 )
	);
	let agxOutset = mat3x3<f32>(
		vec3<f32>( 1.19687900512017, - 0.0528968517574562, - 0.0529716355144438 ),
		vec3<f32>( - 0.0980208811401368, 1.15190312990417, - 0.0980434501171241 ),
		vec3<f32>( - 0.0990297440797205, - 0.0989611768448433, 1.15107367264116 )
	);

	let rx = select( 0.0, linearRGB.x, ( linearRGB.x >= 0.0 ) && ( linearRGB.x <= 1e6 ) );
	let ry = select( 0.0, linearRGB.y, ( linearRGB.y >= 0.0 ) && ( linearRGB.y <= 1e6 ) );
	let rz = select( 0.0, linearRGB.z, ( linearRGB.z >= 0.0 ) && ( linearRGB.z <= 1e6 ) );
	let exposed = max( vec3<f32>( rx, ry, rz ) * max( exposure, 0.0 ), vec3<f32>( 0.0 ) );

	let inset = max( agxInset * exposed, vec3<f32>( 1e-10 ) );
	let logEncoded = ( clamp( log2( inset ), vec3<f32>( AGX_MIN_EV ), vec3<f32>( AGX_MAX_EV ) ) - vec3<f32>( AGX_MIN_EV ) ) * AGX_INV_EV_SPAN;
	let curved = agxDefaultContrastApprox( logEncoded );
	let outset = clamp( agxOutset * curved, vec3<f32>( 0.0 ), vec3<f32>( 1.0 ) );

	// Blender 4.x ASC CDL Look in AgX display-encoded space
	let sloped = max( outset * lookSlope + lookOffset, vec3<f32>( 0.0 ) );
	let safePower = max( lookPower, vec3<f32>( 1e-4 ) );
	let powered = vec3<f32>(
		select( 0.0, pow( max( sloped.x, 1e-6 ), safePower.x ), sloped.x > 1e-6 ),
		select( 0.0, pow( max( sloped.y, 1e-6 ), safePower.y ), sloped.y > 1e-6 ),
		select( 0.0, pow( max( sloped.z, 1e-6 ), safePower.z ), sloped.z > 1e-6 )
	);

	let luma = dot( powered, vec3<f32>( 0.2126, 0.7152, 0.0722 ) );
	return clamp( mix( vec3<f32>( luma ), powered, lookSaturation ), vec3<f32>( 0.0 ), vec3<f32>( 1.0 ) );
}
`;

}

/**
 * Generates the Blender 4.x AgX Filmic Display Blit WGSL shader (`@vertex` + `@fragment`).
 *
 * Draws a single fullscreen triangle reading directly from the denoised linear HDR
 * storage buffer, applying Blender 4.x AgX tone mapping + look grading for direct
 * presentation to the WebGPU canvas swapchain.
 *
 * @return {string} Complete valid WGSL vertex + fragment shader source.
 */
function generateDisplayWGSL() {

	return /* wgsl */ `
// Rusty3JS v0.9.0 Blender 4.x AgX Filmic Display Blit Shader

struct DisplayUniforms {
	width: u32,
	height: u32,
	invSampleCount: f32,
	exposure: f32,
	lookSlope: vec3<f32>,
	lookSaturation: f32,
	lookOffset: vec3<f32>,
	isAlreadyNormalized: u32,
	lookPower: vec3<f32>,
	vignetteStrength: f32,
};

@group(0) @binding(0) var<uniform> disp: DisplayUniforms;
@group(0) @binding(1) var<storage, read> hdrBuffer: array<vec4<f32>>;

struct VSOut {
	@builtin( position ) pos: vec4<f32>,
	@location( 0 ) uv: vec2<f32>,
};

${ _getAgXWGSLSnippet() }

@vertex
fn vsMain( @builtin( vertex_index ) vid: u32 ) -> VSOut {
	var positions = array<vec2<f32>, 3>(
		vec2<f32>( - 1.0, 1.0 ),
		vec2<f32>( - 1.0, - 3.0 ),
		vec2<f32>( 3.0, 1.0 )
	);
	var uvs = array<vec2<f32>, 3>(
		vec2<f32>( 0.0, 0.0 ),
		vec2<f32>( 0.0, 2.0 ),
		vec2<f32>( 2.0, 0.0 )
	);
	return VSOut( vec4<f32>( positions[ vid ], 0.0, 1.0 ), uvs[ vid ] );
}

@fragment
fn fsMain( input: VSOut ) -> @location( 0 ) vec4<f32> {
	let uv = clamp( input.uv, vec2<f32>( 0.0 ), vec2<f32>( 0.999999 ) );
	let px = min( u32( uv.x * f32( disp.width ) ), disp.width - 1u );
	let py = min( u32( uv.y * f32( disp.height ) ), disp.height - 1u );
	let idx = py * disp.width + px;

	let raw = hdrBuffer[ idx ];
	var hdr = raw.xyz;
	if ( disp.isAlreadyNormalized == 0u ) {
		hdr = hdr * disp.invSampleCount;
	}

	var displayCol = evaluateBlenderAgX(
		hdr,
		disp.exposure,
		disp.lookSlope,
		disp.lookOffset,
		disp.lookPower,
		disp.lookSaturation
	);

	if ( disp.vignetteStrength > 1e-4 ) {
		let d = uv - vec2<f32>( 0.5 );
		let vig = 1.0 - disp.vignetteStrength * dot( d, d ) * 1.4;
		displayCol = displayCol * clamp( vig, 0.0, 1.0 );
	}

	return vec4<f32>( displayCol, 1.0 );
}
`;

}

/**
 * Generates an auxiliary compute shader that resolves the linear HDR buffer through
 * the exact same Blender 4.x AgX transform into packed `u32` RGBA8 pixels for
 * reliable headless GPU readback (`renderToRGBA`) and texture-fallback display.
 *
 * @private
 * @return {string} Complete valid WGSL compute shader source.
 */
function _generateReadbackResolveWGSL() {

	return /* wgsl */ `
struct DisplayUniforms {
	width: u32,
	height: u32,
	invSampleCount: f32,
	exposure: f32,
	lookSlope: vec3<f32>,
	lookSaturation: f32,
	lookOffset: vec3<f32>,
	isAlreadyNormalized: u32,
	lookPower: vec3<f32>,
	vignetteStrength: f32,
};

@group(0) @binding(0) var<uniform> disp: DisplayUniforms;
@group(0) @binding(1) var<storage, read> hdrBuffer: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> outRGBA8: array<u32>;

${ _getAgXWGSLSnippet() }

@compute @workgroup_size( 8, 8, 1 )
fn main( @builtin( global_invocation_id ) gid: vec3<u32> ) {
	if ( gid.x >= disp.width || gid.y >= disp.height ) {
		return;
	}
	let idx = gid.y * disp.width + gid.x;
	let raw = hdrBuffer[ idx ];
	var hdr = raw.xyz;
	if ( disp.isAlreadyNormalized == 0u ) {
		hdr = hdr * disp.invSampleCount;
	}
	var col = evaluateBlenderAgX(
		hdr,
		disp.exposure,
		disp.lookSlope,
		disp.lookOffset,
		disp.lookPower,
		disp.lookSaturation
	);
	if ( disp.vignetteStrength > 1e-4 ) {
		let uv = vec2<f32>( ( f32( gid.x ) + 0.5 ) / f32( disp.width ), ( f32( gid.y ) + 0.5 ) / f32( disp.height ) );
		let d = uv - vec2<f32>( 0.5 );
		col = col * clamp( 1.0 - disp.vignetteStrength * dot( d, d ) * 1.4, 0.0, 1.0 );
	}
	let r = u32( clamp( col.x * 255.0 + 0.5, 0.0, 255.0 ) );
	let g = u32( clamp( col.y * 255.0 + 0.5, 0.0, 255.0 ) );
	let b = u32( clamp( col.z * 255.0 + 0.5, 0.0, 255.0 ) );
	outRGBA8[ idx ] = r | ( g << 8u ) | ( b << 16u ) | ( 255u << 24u );
}
`;

}

/**
 * Pure-CPU Blender 4.x AgX evaluation matching the WGSL display shader.
 *
 * @private
 * @param {number} r - Linear HDR red.
 * @param {number} g - Linear HDR green.
 * @param {number} b - Linear HDR blue.
 * @param {number} exposure - Linear exposure multiplier.
 * @param {Object} lookPreset - Resolved AgX look preset.
 * @return {Array<number>} Display-encoded `[ R, G, B ]` in `[ 0, 1 ]`.
 */
function _evalAgXCPU( r, g, b, exposure, lookPreset ) {

	const er = Math.max( 0.0, _finiteOr( r ) * exposure );
	const eg = Math.max( 0.0, _finiteOr( g ) * exposure );
	const eb = Math.max( 0.0, _finiteOr( b ) * exposure );

	const ir = Math.max( 1e-10, _AGX_INSET_C0[ 0 ] * er + _AGX_INSET_C1[ 0 ] * eg + _AGX_INSET_C2[ 0 ] * eb );
	const ig = Math.max( 1e-10, _AGX_INSET_C0[ 1 ] * er + _AGX_INSET_C1[ 1 ] * eg + _AGX_INSET_C2[ 1 ] * eb );
	const ib = Math.max( 1e-10, _AGX_INSET_C0[ 2 ] * er + _AGX_INSET_C1[ 2 ] * eg + _AGX_INSET_C2[ 2 ] * eb );

	const lr = ( _clamp( Math.log2( ir ), _AGX_MIN_EV, _AGX_MAX_EV ) - _AGX_MIN_EV ) * _AGX_INV_EV_SPAN;
	const lg = ( _clamp( Math.log2( ig ), _AGX_MIN_EV, _AGX_MAX_EV ) - _AGX_MIN_EV ) * _AGX_INV_EV_SPAN;
	const lb = ( _clamp( Math.log2( ib ), _AGX_MIN_EV, _AGX_MAX_EV ) - _AGX_MIN_EV ) * _AGX_INV_EV_SPAN;

	function sigmoid( x ) {

		const x2 = x * x;
		const x4 = x2 * x2;
		return _clamp( 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232, 0.0, 1.0 );

	}

	const cr = sigmoid( lr );
	const cg = sigmoid( lg );
	const cb = sigmoid( lb );

	const or0 = _clamp( _AGX_OUTSET_C0[ 0 ] * cr + _AGX_OUTSET_C1[ 0 ] * cg + _AGX_OUTSET_C2[ 0 ] * cb, 0.0, 1.0 );
	const og0 = _clamp( _AGX_OUTSET_C0[ 1 ] * cr + _AGX_OUTSET_C1[ 1 ] * cg + _AGX_OUTSET_C2[ 1 ] * cb, 0.0, 1.0 );
	const ob0 = _clamp( _AGX_OUTSET_C0[ 2 ] * cr + _AGX_OUTSET_C1[ 2 ] * cg + _AGX_OUTSET_C2[ 2 ] * cb, 0.0, 1.0 );

	const sr = Math.max( 0.0, or0 * lookPreset.slope[ 0 ] + lookPreset.offset[ 0 ] );
	const sg = Math.max( 0.0, og0 * lookPreset.slope[ 1 ] + lookPreset.offset[ 1 ] );
	const sb = Math.max( 0.0, ob0 * lookPreset.slope[ 2 ] + lookPreset.offset[ 2 ] );

	const pr = sr > 1e-6 ? Math.pow( sr, lookPreset.power[ 0 ] ) : 0.0;
	const pg = sg > 1e-6 ? Math.pow( sg, lookPreset.power[ 1 ] ) : 0.0;
	const pb = sb > 1e-6 ? Math.pow( sb, lookPreset.power[ 2 ] ) : 0.0;

	const luma = 0.2126 * pr + 0.7152 * pg + 0.0722 * pb;
	const sat = lookPreset.saturation;
	return [
		_clamp( luma + ( pr - luma ) * sat, 0.0, 1.0 ),
		_clamp( luma + ( pg - luma ) * sat, 0.0, 1.0 ),
		_clamp( luma + ( pb - luma ) * sat, 0.0, 1.0 )
	];

}

/**
 * Pure-JS CPU mini-reference Monte Carlo path tracer using the exact same SAH-BVH,
 * smooth vertex normals, material properties, light NEE, and Blender 4.x AgX resolve.
 * Ideal for headless Node.js integration tests and mathematical regression verification.
 *
 * @param {Object} extracted - Scene data returned by {@link extractSceneForPathTracing}.
 * @param {Object} camera - Three.js PerspectiveCamera or OrthographicCamera.
 * @param {Object} [options={}] - Reference render options.
 * @param {number} [options.width=32] - Image width in pixels.
 * @param {number} [options.height=24] - Image height in pixels.
 * @param {number} [options.samples=4] - Samples per pixel.
 * @param {number} [options.maxBounces=3] - Maximum bounce depth.
 * @param {number} [options.exposure=1.0] - AgX display exposure.
 * @param {string} [options.agxLook='MEDIUM_HIGH_CONTRAST'] - AgX look preset.
 * @param {Array<number>} [options.sunDirection=[0.5, 0.45, -0.7]] - Fallback sun direction when no DirectionalLight exists.
 * @param {number} [options.sunIntensity=3.5] - Fallback sun intensity.
 * @param {Array<number>} [options.sunColor=[1.0, 0.92, 0.80]] - Fallback sun RGB color.
 * @return {{ width: number, height: number, hdr: Float32Array, rgba: Uint8ClampedArray, hitRatio: number, meanLuminance: number }} Rendered HDR & RGBA buffers.
 */
function traceReferenceCPU( extracted, camera, options = {} ) {

	const width = Math.max( 1, Math.floor( options.width || 32 ) );
	const height = Math.max( 1, Math.floor( options.height || 24 ) );
	const samples = Math.max( 1, Math.floor( options.samples || 4 ) );
	const maxBounces = Math.max( 1, Math.floor( options.maxBounces || 3 ) );
	const exposure = options.exposure ?? 1.0;
	const look = _resolveAgXLook( options.agxLook || 'MEDIUM_HIGH_CONTRAST' );

	const sunDirRaw = _toTuple3( options.sunDirection, [ 0.5, 0.45, - 0.7 ] );
	const sunLen = Math.hypot( sunDirRaw[ 0 ], sunDirRaw[ 1 ], sunDirRaw[ 2 ] ) || 1.0;
	const sunDir = [ sunDirRaw[ 0 ] / sunLen, sunDirRaw[ 1 ] / sunLen, sunDirRaw[ 2 ] / sunLen ];
	const sunColor = _toTuple3( options.sunColor, [ 1.0, 0.92, 0.80 ] );
	const sunIntensity = options.sunIntensity ?? 3.5;

	if ( camera && typeof camera.updateMatrixWorld === 'function' ) {

		camera.updateMatrixWorld( true );

	}

	if ( camera && typeof camera.updateProjectionMatrix === 'function' ) {

		camera.updateProjectionMatrix();

	}

	const camPos = new Vector3().setFromMatrixPosition( camera.matrixWorld );
	const camRight = new Vector3( 1, 0, 0 ).transformDirection( camera.matrixWorld ).normalize();
	const camUp = new Vector3( 0, 1, 0 ).transformDirection( camera.matrixWorld ).normalize();
	const camForward = new Vector3( 0, 0, - 1 ).transformDirection( camera.matrixWorld ).normalize();

	const pElem = camera.projectionMatrix.elements;
	const halfHeight = Math.abs( pElem[ 5 ] ) > 1e-6 ? 1.0 / pElem[ 5 ] : 0.5;
	const halfWidth = Math.abs( pElem[ 0 ] ) > 1e-6 ? 1.0 / pElem[ 0 ] : halfHeight * ( width / height );

	const bvhReordered = {
		nodes: extracted.bvh.nodes,
		nodesU32: extracted.bvh.nodesU32,
		triOrder: extracted.bvh.triOrder,
		nodeCount: extracted.bvh.nodeCount,
		triCount: extracted.triCount,
		reordered: true
	};

	const hdr = new Float32Array( width * height * 4 );
	const rgba = new Uint8ClampedArray( width * height * 4 );
	let seed = 0x517cc1b7 >>> 0;

	function rand() {

		seed = ( Math.imul( seed, 1664525 ) + 1013904223 ) >>> 0;
		return ( seed >>> 8 ) * ( 1.0 / 16777216.0 );

	}

	function evalSkyCPU( dy ) {

		const t = _clamp( dy, 0.0, 1.0 );
		if ( dy >= 0.0 ) {

			return [ 0.24 + 0.18 * t, 0.235 + 0.205 * t, 0.23 + 0.25 * t ];

		}

		return [ 0.12, 0.115, 0.11 ];

	}

	let primaryHits = 0;
	let lumaSum = 0.0;

	for ( let py = 0; py < height; py ++ ) {

		for ( let px = 0; px < width; px ++ ) {

			let accR = 0.0;
			let accG = 0.0;
			let accB = 0.0;

			for ( let s = 0; s < samples; s ++ ) {

				const ndcX = ( ( px + rand() ) / width ) * 2.0 - 1.0;
				const ndcY = 1.0 - ( ( py + rand() ) / height ) * 2.0;

				let rox = camPos.x;
				let roy = camPos.y;
				let roz = camPos.z;
				let rdx = camForward.x + camRight.x * ( ndcX * halfWidth ) + camUp.x * ( ndcY * halfHeight );
				let rdy = camForward.y + camRight.y * ( ndcX * halfWidth ) + camUp.y * ( ndcY * halfHeight );
				let rdz = camForward.z + camRight.z * ( ndcX * halfWidth ) + camUp.z * ( ndcY * halfHeight );
				const rLen = Math.hypot( rdx, rdy, rdz ) || 1.0;
				rdx /= rLen;
				rdy /= rLen;
				rdz /= rLen;

				let tpR = 1.0;
				let tpG = 1.0;
				let tpB = 1.0;
				let radR = 0.0;
				let radG = 0.0;
				let radB = 0.0;

				for ( let bounce = 0; bounce <= maxBounces; bounce ++ ) {

					const hit = intersectBVHRay( bvhReordered, extracted.reorderedVerts, [ rox, roy, roz ], [ rdx, rdy, rdz ], 1e-4, 1e30 );

					if ( ! hit ) {

						const sky = evalSkyCPU( rdy );
						radR += tpR * sky[ 0 ];
						radG += tpG * sky[ 1 ];
						radB += tpB * sky[ 2 ];
						break;

					}

					if ( bounce === 0 ) primaryHits ++;

					const ti = hit.bvhTriIndex;
					const pBase = ti * TRI_POS_STRIDE_FLOATS;
					const sBase = ti * TRI_SHADE_STRIDE_FLOATS;
					const matIdx = Math.max( 0, Math.round( extracted.triPos[ pBase + 3 ] ) );
					const mat = extracted.materialList[ matIdx ] || extracted.materialList[ 0 ];
					const colorsAt = extracted.triPos[ pBase + 11 ] * TRI_SHADE_STRIDE_FLOATS;

					const hx = rox + rdx * hit.t;
					const hy = roy + rdy * hit.t;
					const hz = roz + rdz * hit.t;

					const bw = 1.0 - hit.u - hit.v;
					const albedo = mat.albedo.map( ( value, c ) => {

						if ( colorsAt === 0 ) return value;
						const color = extracted.triShade[ colorsAt + c ] * bw + extracted.triShade[ colorsAt + 4 + c ] * hit.u + extracted.triShade[ colorsAt + 8 + c ] * hit.v;
						return Math.min( value * color, 1.0 );

					} );

					let nx = extracted.triShade[ sBase ] * bw + extracted.triShade[ sBase + 4 ] * hit.u + extracted.triShade[ sBase + 8 ] * hit.v;
					let ny = extracted.triShade[ sBase + 1 ] * bw + extracted.triShade[ sBase + 5 ] * hit.u + extracted.triShade[ sBase + 9 ] * hit.v;
					let nz = extracted.triShade[ sBase + 2 ] * bw + extracted.triShade[ sBase + 6 ] * hit.u + extracted.triShade[ sBase + 10 ] * hit.v;
					const nLen = Math.hypot( nx, ny, nz ) || 1.0;
					nx /= nLen;
					ny /= nLen;
					nz /= nLen;

					const frontFace = ( rdx * nx + rdy * ny + rdz * nz ) < 0.0;
					if ( ! frontFace ) {

						nx = - nx;
						ny = - ny;
						nz = - nz;

					}

					// Emissive contribution
					radR += tpR * mat.emissive[ 0 ];
					radG += tpG * mat.emissive[ 1 ];
					radB += tpB * mat.emissive[ 2 ];

					const eps = 1e-3;
					const sox = hx + nx * eps;
					const soy = hy + ny * eps;
					const soz = hz + nz * eps;

					// Simple refractive transmission for glass verification
					if ( mat.transmission > 0.05 && rand() < mat.transmission ) {

						const eta = frontFace ? ( 1.0 / mat.ior ) : mat.ior;
						const cosI = Math.min( 1.0, Math.max( 0.0, - ( rdx * nx + rdy * ny + rdz * nz ) ) );
						const k = 1.0 - eta * eta * ( 1.0 - cosI * cosI );
						if ( k < 0.0 ) {

							rdx = rdx + 2.0 * cosI * nx;
							rdy = rdy + 2.0 * cosI * ny;
							rdz = rdz + 2.0 * cosI * nz;
							rox = sox;
							roy = soy;
							roz = soz;

						} else {

							const sq = Math.sqrt( k );
							rdx = eta * rdx + ( eta * cosI - sq ) * nx;
							rdy = eta * rdy + ( eta * cosI - sq ) * ny;
							rdz = eta * rdz + ( eta * cosI - sq ) * nz;
							const dLen = Math.hypot( rdx, rdy, rdz ) || 1.0;
							rdx /= dLen;
							rdy /= dLen;
							rdz /= dLen;
							rox = hx - nx * eps;
							roy = hy - ny * eps;
							roz = hz - nz * eps;
							tpR *= mat.attenuationColor[ 0 ];
							tpG *= mat.attenuationColor[ 1 ];
							tpB *= mat.attenuationColor[ 2 ];

						}

						continue;

					}

					// Direct light NEE (scene lights or fallback sun)
					if ( extracted.lightCount > 0 ) {

						for ( let li = 0; li < extracted.lightList.length; li ++ ) {

							const l = extracted.lightList[ li ];
							let lx = 0;
							let ly = 0;
							let lz = 0;
							let dist = 1e20;
							let weight = 1.0;

							if ( l.type === 1 ) {

								lx = l.uHalf[ 0 ];
								ly = l.uHalf[ 1 ];
								lz = l.uHalf[ 2 ];

							} else if ( l.type === 0 || l.type === 2 ) {

								const toX = l.position[ 0 ] - hx;
								const toY = l.position[ 1 ] - hy;
								const toZ = l.position[ 2 ] - hz;
								const dist2 = Math.max( toX * toX + toY * toY + toZ * toZ, 0.04 );
								dist = Math.sqrt( dist2 );
								lx = toX / dist;
								ly = toY / dist;
								lz = toZ / dist;
								weight = l.type === 0 ? ( l.area / dist2 ) : ( 1.0 / dist2 );

							} else {

								continue;

							}

							const ndl = nx * lx + ny * ly + nz * lz;
							if ( ndl <= 1e-4 ) continue;

							const shadowHit = intersectBVHRay( bvhReordered, extracted.reorderedVerts, [ sox, soy, soz ], [ lx, ly, lz ], eps, dist - eps * 2.0 );
							if ( ! shadowHit ) {

								const fac = ( ndl / Math.PI ) * weight;
								radR += tpR * albedo[ 0 ] * l.emission[ 0 ] * fac;
								radG += tpG * albedo[ 1 ] * l.emission[ 1 ] * fac;
								radB += tpB * albedo[ 2 ] * l.emission[ 2 ] * fac;

							}

						}

					} else if ( sunIntensity > 1e-5 ) {

						const ndl = nx * sunDir[ 0 ] + ny * sunDir[ 1 ] + nz * sunDir[ 2 ];
						if ( ndl > 1e-4 ) {

							const shadowHit = intersectBVHRay( bvhReordered, extracted.reorderedVerts, [ sox, soy, soz ], sunDir, eps, 1e20 );
							if ( ! shadowHit ) {

								const fac = ( ndl / Math.PI ) * sunIntensity;
								radR += tpR * albedo[ 0 ] * sunColor[ 0 ] * fac;
								radG += tpG * albedo[ 1 ] * sunColor[ 1 ] * fac;
								radB += tpB * albedo[ 2 ] * sunColor[ 2 ] * fac;

							}

						}

					}

					// Cosine-weighted hemisphere bounce
					const u1 = rand();
					const u2 = rand();
					const r = Math.sqrt( u1 );
					const phi = 2.0 * Math.PI * u2;
					const lx = r * Math.cos( phi );
					const ly = r * Math.sin( phi );
					const lz = Math.sqrt( Math.max( 0.0, 1.0 - u1 ) );

					const sign = nz >= 0.0 ? 1.0 : - 1.0;
					const a = - 1.0 / ( sign + nz );
					const b = nx * ny * a;
					const tx = 1.0 + sign * nx * nx * a;
					const ty = sign * b;
					const tz = - sign * nx;
					const bx = b;
					const by = sign + ny * ny * a;
					const bz = - ny;

					rdx = tx * lx + bx * ly + nx * lz;
					rdy = ty * lx + by * ly + ny * lz;
					rdz = tz * lx + bz * ly + nz * lz;
					const nextLen = Math.hypot( rdx, rdy, rdz ) || 1.0;
					rdx /= nextLen;
					rdy /= nextLen;
					rdz /= nextLen;

					rox = sox;
					roy = soy;
					roz = soz;
					tpR *= albedo[ 0 ];
					tpG *= albedo[ 1 ];
					tpB *= albedo[ 2 ];

				}

				accR += _finiteOr( radR );
				accG += _finiteOr( radG );
				accB += _finiteOr( radB );

			}

			const invS = 1.0 / samples;
			const hr = accR * invS;
			const hg = accG * invS;
			const hb = accB * invS;

			const pIdx = ( py * width + px ) * 4;
			hdr[ pIdx ] = hr;
			hdr[ pIdx + 1 ] = hg;
			hdr[ pIdx + 2 ] = hb;
			hdr[ pIdx + 3 ] = 1.0;

			const agx = _evalAgXCPU( hr, hg, hb, exposure, look );
			rgba[ pIdx ] = Math.round( agx[ 0 ] * 255 );
			rgba[ pIdx + 1 ] = Math.round( agx[ 1 ] * 255 );
			rgba[ pIdx + 2 ] = Math.round( agx[ 2 ] * 255 );
			rgba[ pIdx + 3 ] = 255;

			lumaSum += 0.2126 * agx[ 0 ] + 0.7152 * agx[ 1 ] + 0.0722 * agx[ 2 ];

		}

	}

	const totalPixels = width * height;

	return {
		width,
		height,
		hdr,
		rgba,
		hitRatio: primaryHits / ( totalPixels * samples ),
		meanLuminance: lumaSum / totalPixels
	};

}

/**
 * Offline WebGPU SAH-BVH Monte Carlo Path Tracer with built-in À-Trous Wavelet Denoiser
 * and Blender 4.x AgX Display Resolve.
 */
class WebGPUPathTracer {

	/**
	 * Constructs a new `WebGPUPathTracer`.
	 *
	 * @param {?Object} renderer - Three.js `WebGPURenderer` (after `await renderer.init()`), raw `{ device, context, format }`, or `GPUDevice`.
	 * @param {?Object} scene - Initial Three.js `Scene` (optional; call `syncScene( scene )` before rendering).
	 * @param {?Object} camera - Three.js `PerspectiveCamera` or `OrthographicCamera`.
	 * @param {Object} [options={}] - Path tracer configuration.
	 * @param {number} [options.width=1280] - Render width in pixels.
	 * @param {number} [options.height=720] - Render height in pixels.
	 * @param {number} [options.maxBounces=6] - Maximum path bounce depth (`1..12`).
	 * @param {number} [options.samplesPerDispatch=2] - Monte Carlo samples accumulated per compute dispatch.
	 * @param {number} [options.indirectClamp=10.0] - Indirect bounce radiance clamp for firefly suppression.
	 * @param {boolean} [options.denoise=true] - Enable multi-pass Albedo/Normal À-Trous denoiser.
	 * @param {number} [options.denoisePasses=3] - Number of À-Trous wavelet passes (`0..6`).
	 * @param {string} [options.agxLook='MEDIUM_HIGH_CONTRAST'] - Blender 4.x AgX look preset.
	 * @param {number} [options.exposure=1.0] - Linear pre-AgX exposure multiplier.
	 * @param {number} [options.vignette=0.0] - Subtle optical vignette strength (`0..1`).
	 * @param {number} [options.aperture=0.0] - Physical thin-lens aperture radius in world units (`0` = pinhole).
	 * @param {number} [options.focusDistance=5.0] - Focal plane distance in world units.
	 * @param {string} [options.environment='GALLERY_STUDIO'] - Preset key from `PATH_TRACER_ENVS`.
	 * @param {number} [options.envIntensity] - Override HDR environment intensity.
	 * @param {Array<number>} [options.sunDirection] - Physical sun direction vector `[ x, y, z ]`.
	 * @param {number} [options.sunIntensity] - Physical sun radiance intensity.
	 * @param {number} [options.sunAngularRadius] - Sun disk angular radius in radians for distance-softening shadows.
	 * @param {Array<number>} [options.sunColor] - Linear RGB sun color `[ r, g, b ]`.
	 * @param {number} [options.maxLeafTris=4] - Maximum triangles per SAH-BVH leaf (`1..8`).
	 */
	constructor( renderer, scene = null, camera = null, options = {} ) {

		this.renderer = renderer || null;
		this.scene = scene || null;
		this.camera = camera || null;

		const envPreset = _resolveEnvPreset( options.environment || 'GALLERY_STUDIO' );

		this.width = Math.max( 1, Math.floor( options.width || 1280 ) );
		this.height = Math.max( 1, Math.floor( options.height || 720 ) );
		this.maxBounces = _clamp( Math.floor( options.maxBounces ?? 6 ), 1, 12 );
		this.samplesPerDispatch = _clamp( Math.floor( options.samplesPerDispatch ?? 2 ), 1, 16 );
		this.indirectClamp = Math.max( 0.5, _finiteOr( options.indirectClamp, 10.0 ) );
		this.denoise = options.denoise !== false;
		this.denoisePasses = _clamp( Math.floor( options.denoisePasses ?? 3 ), 0, 6 );
		this.demodulateAlbedo = options.demodulateAlbedo !== false;
		this.textureSize = _clamp( Math.floor( options.textureSize || DEFAULT_PT_TEXTURE_SIZE ), 64, 1024 );
		this.useSceneEnvironment = options.useSceneEnvironment !== false;
		this.envRotation = _finiteOr( options.envRotation, 0.0 );
		this.envBgIntensity = Math.max( 0.0, _finiteOr( options.envBgIntensity, 1.0 ) );
		this.envMapData = null;
		this.agxLook = options.agxLook || 'MEDIUM_HIGH_CONTRAST';
		this.exposure = Math.max( 0.0, _finiteOr( options.exposure, 1.0 ) );
		this.vignette = _clamp( _finiteOr( options.vignette, 0.0 ), 0.0, 1.0 );
		this.aperture = Math.max( 0.0, _finiteOr( options.aperture, 0.0 ) );
		this.focusDistance = Math.max( 0.05, _finiteOr( options.focusDistance, 5.0 ) );
		this.maxLeafTris = _clamp( Math.floor( options.maxLeafTris ?? 4 ), 1, 8 );

		this.environment = envPreset.name;
		this.envId = envPreset.id;
		this.envIntensity = options.envIntensity !== undefined
			? Math.max( 0.0, _finiteOr( options.envIntensity, envPreset.defaultEnvIntensity ) )
			: envPreset.defaultEnvIntensity;

		this.sunDirection = _toTuple3( options.sunDirection, envPreset.defaultSunDirection );
		this.sunIntensity = options.sunIntensity !== undefined
			? Math.max( 0.0, _finiteOr( options.sunIntensity, envPreset.defaultSunIntensity ) )
			: envPreset.defaultSunIntensity;
		this.sunAngularRadius = _clamp(
			options.sunAngularRadius !== undefined ? options.sunAngularRadius : envPreset.defaultSunAngularRadius,
			0.002,
			0.5
		);
		this.sunColor = _toTuple3( options.sunColor, envPreset.defaultSunColor );

		this.sampleCount = 0;
		this.frameSeed = 1;

		// The denoiser compares two halves of the samples
		this._halfEnd = 0;
		this._halfCount = 0;
		this._plannedCount = 0;

		this.sceneData = null;

		// GPU handles (lazily initialized on first WebGPU sync/render)
		this.device = null;
		this.context = null;
		this.canvas = options.canvas || null;
		this.canvasFormat = options.format || 'bgra8unorm';
		this._pipelinesReady = false;
		this._sceneSynced = false;
		this._lastDenoisedBuffer = null;

		this._ptPipeline = null;
		this._denoisePipeline = null;
		this._displayPipeline = null;
		this._readbackPipeline = null;

		// Scene GPU buffers & PBR texture arrays
		this._bvhBuf = null;
		this._triPosBuf = null;
		this._triShadeBuf = null;
		this._matBuf = null;
		this._lightBuf = null;
		this._albedoTex = null;
		this._normalTex = null;
		this._armTex = null;
		this._textureLayers = []; // the pixels that they hold

		// Real 360° HDRI environment + 2D CDF GPU textures & samplers
		this._texSampler = null;
		this._envSampler = null;
		this._envMapTex = null;
		this._envCdfTex = null;
		this._envSynced = false;

		// Resolution-dependent GPU buffers
		this._accumBuf = null;
		this._denoisePingBuf = null;
		this._denoisePongBuf = null;
		this._gbufAlbedoBuf = null;
		this._gbufNormalDepthBuf = null;
		this._readbackRGBA8Buf = null;
		this._readbackStagingBuf = null;
		this._allocatedWidth = 0;
		this._allocatedHeight = 0;

		// Uniform GPU buffers
		this._ptUniformBuf = null;
		this._denoiseUniformBufs = [];
		this._displayUniformBuf = null;

		// Cached uniform staging views
		this._ptUniformData = new ArrayBuffer( 2224 );
		this._ptUniformU32 = new Uint32Array( this._ptUniformData );
		this._ptUniformF32 = new Float32Array( this._ptUniformData );
		_writeGGXEnergy( this._ptUniformF32, 44, 300 );

		this._denoiseUniformData = new ArrayBuffer( 48 );
		this._denoiseUniformU32 = new Uint32Array( this._denoiseUniformData );
		this._denoiseUniformF32 = new Float32Array( this._denoiseUniformData );

		this._displayUniformData = new ArrayBuffer( 64 );
		this._displayUniformU32 = new Uint32Array( this._displayUniformData );
		this._displayUniformF32 = new Float32Array( this._displayUniformData );

		if ( options.envMap ) {

			this.setEnvironmentMap( options.envMap, {
				rotation: this.envRotation,
				intensity: options.envIntensity,
				bgIntensity: this.envBgIntensity
			} );

		}

	}

	/**
	 * Resolves the underlying WebGPU `GPUDevice`, `GPUCanvasContext`, and preferred swapchain
	 * format from a Three.js `WebGPURenderer` or raw WebGPU device handle.
	 *
	 * @private
	 * @return {boolean} `true` if a live `GPUDevice` is available.
	 */
	_resolveGPU() {

		if ( this.device !== null ) return true;

		const r = this.renderer;
		if ( ! r ) return false;

		if ( r.backend && r.backend.device ) {

			this.device = r.backend.device;
			this.canvas = r.domElement || this.canvas;
			this.canvasFormat = ( r.backend.utils && typeof r.backend.utils.getPreferredCanvasFormat === 'function' )
				? r.backend.utils.getPreferredCanvasFormat()
				: ( typeof navigator !== 'undefined' && navigator.gpu ? navigator.gpu.getPreferredCanvasFormat() : 'bgra8unorm' );

			try {

				this.context = r.backend.context;

			} catch {

				this.context = null;

			}

			return true;

		}

		if ( r.device && typeof r.device.createBuffer === 'function' ) {

			this.device = r.device;
			this.context = r.context || this.context;
			this.canvas = r.canvas || this.canvas;
			this.canvasFormat = r.format || this.canvasFormat;
			return true;

		}

		if ( typeof r.createBuffer === 'function' ) {

			this.device = r;
			if ( this.canvas && ! this.context && typeof this.canvas.getContext === 'function' ) {

				const ctx = this.canvas.getContext( 'webgpu' );
				if ( ctx ) {

					this.canvasFormat = typeof navigator !== 'undefined' && navigator.gpu
						? navigator.gpu.getPreferredCanvasFormat()
						: 'bgra8unorm';
					ctx.configure( {
						device: this.device,
						format: this.canvasFormat,
						usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
						alphaMode: 'opaque'
					} );
					this.context = ctx;

				}

			}

			return true;

		}

		return false;

	}

	/**
	 * Lazily compiles WGSL shader modules and WebGPU compute/render pipelines.
	 *
	 * @private
	 */
	_ensurePipelines() {

		if ( this._pipelinesReady ) return;
		if ( ! this._resolveGPU() ) {

			throw new Error( 'WebGPUPathTracer: WebGPU GPUDevice is not initialized. Call `await renderer.init()` before rendering.' );

		}

		const device = this.device;

		const ptModule = device.createShaderModule( {
			label: 'Rusty3JS.WebGPUPathTracer.PathTrace',
			code: generatePathTracerWGSL()
		} );
		const denoiseModule = device.createShaderModule( {
			label: 'Rusty3JS.WebGPUPathTracer.ATrousDenoiser',
			code: generateDenoiserWGSL()
		} );
		const displayModule = device.createShaderModule( {
			label: 'Rusty3JS.WebGPUPathTracer.AgXDisplay',
			code: generateDisplayWGSL()
		} );
		const readbackModule = device.createShaderModule( {
			label: 'Rusty3JS.WebGPUPathTracer.AgXReadback',
			code: _generateReadbackResolveWGSL()
		} );

		this._ptPipeline = device.createComputePipeline( {
			label: 'Rusty3JS.PathTracer.ComputePipeline',
			layout: 'auto',
			compute: { module: ptModule, entryPoint: 'main' }
		} );

		this._denoisePipeline = device.createComputePipeline( {
			label: 'Rusty3JS.PathTracer.DenoisePipeline',
			layout: 'auto',
			compute: { module: denoiseModule, entryPoint: 'main' }
		} );

		this._readbackPipeline = device.createComputePipeline( {
			label: 'Rusty3JS.PathTracer.ReadbackPipeline',
			layout: 'auto',
			compute: { module: readbackModule, entryPoint: 'main' }
		} );

		this._displayPipeline = device.createRenderPipeline( {
			label: 'Rusty3JS.PathTracer.AgXDisplayPipeline',
			layout: 'auto',
			vertex: { module: displayModule, entryPoint: 'vsMain' },
			fragment: {
				module: displayModule,
				entryPoint: 'fsMain',
				targets: [ { format: this.canvasFormat } ]
			},
			primitive: { topology: 'triangle-list', cullMode: 'none' }
		} );

		this._ptUniformBuf = device.createBuffer( {
			label: 'Rusty3JS.PT.Uniforms',
			size: this._ptUniformData.byteLength,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
		} );

		this._denoiseUniformBufs = [];
		for ( let i = 0; i < 8; i ++ ) {

			this._denoiseUniformBufs.push( device.createBuffer( {
				label: `Rusty3JS.PT.DenoiseUniforms.${ i }`,
				size: 48,
				usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
			} ) );

		}

		this._texSampler = typeof device.createSampler === 'function'
			? device.createSampler( {
				label: 'Rusty3JS.PT.PBRSampler',
				addressModeU: 'repeat',
				addressModeV: 'repeat',
				magFilter: 'linear',
				minFilter: 'linear'
			} )
			: {};

		this._envSampler = typeof device.createSampler === 'function'
			? device.createSampler( {
				label: 'Rusty3JS.PT.EnvSampler',
				addressModeU: 'repeat',
				addressModeV: 'clamp-to-edge',
				magFilter: 'linear',
				minFilter: 'linear'
			} )
			: {};

		this._displayUniformBuf = device.createBuffer( {
			label: 'Rusty3JS.PT.DisplayUniforms',
			size: 64,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
		} );

		this._pipelinesReady = true;

	}

	/**
	 * Allocates or resizes per-pixel accumulation, denoising, G-Buffer, and readback GPU buffers.
	 *
	 * @private
	 */
	_ensurePixelBuffers() {

		if ( this._allocatedWidth === this.width && this._allocatedHeight === this.height && this._accumBuf !== null ) {

			return;

		}

		this._destroyPixelBuffers();

		const device = this.device;
		const pixelCount = this.width * this.height;
		const vec4Bytes = pixelCount * 16;
		const rgbaBytes = pixelCount * 4;

		this._accumBuf = device.createBuffer( {
			label: 'Rusty3JS.PT.AccumRadiance',
			size: vec4Bytes,
			usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC
		} );
		this._denoisePingBuf = device.createBuffer( {
			label: 'Rusty3JS.PT.DenoisePing',
			size: vec4Bytes,
			usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC
		} );
		this._denoisePongBuf = device.createBuffer( {
			label: 'Rusty3JS.PT.DenoisePong',
			size: vec4Bytes,
			usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC
		} );
		this._gbufAlbedoBuf = device.createBuffer( {
			label: 'Rusty3JS.PT.GBufAlbedo',
			size: vec4Bytes,
			usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
		} );
		this._gbufNormalDepthBuf = device.createBuffer( {
			label: 'Rusty3JS.PT.GBufNormalDepth',
			size: vec4Bytes,
			usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
		} );
		this._readbackRGBA8Buf = device.createBuffer( {
			label: 'Rusty3JS.PT.ReadbackRGBA8',
			size: rgbaBytes,
			usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
		} );
		this._readbackStagingBuf = device.createBuffer( {
			label: 'Rusty3JS.PT.ReadbackStaging',
			size: rgbaBytes,
			usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
		} );

		this._allocatedWidth = this.width;
		this._allocatedHeight = this.height;
		this._lastDenoisedBuffer = this._accumBuf;

	}

	/**
	 * Uploads extracted BVH, geometry, material, and light buffers to GPU storage buffers.
	 *
	 * @private
	 */
	_uploadSceneBuffers() {

		if ( ! this.sceneData || ! this._resolveGPU() ) return;

		this._destroySceneBuffers();

		const device = this.device;
		const sd = this.sceneData;

		function createUploadedStorage( label, typedArray ) {

			const byteSize = Math.max( 16, Math.ceil( typedArray.byteLength / 4 ) * 4 );
			const buf = device.createBuffer( {
				label,
				size: byteSize,
				usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
			} );
			device.queue.writeBuffer( buf, 0, typedArray.buffer, typedArray.byteOffset, typedArray.byteLength );
			return buf;

		}

		this._bvhBuf = createUploadedStorage( 'Rusty3JS.PT.BVHNodes', sd.bvh.nodes );
		this._triPosBuf = createUploadedStorage( 'Rusty3JS.PT.TriPos', sd.triPos );
		this._triShadeBuf = createUploadedStorage( 'Rusty3JS.PT.TriShade', sd.triShade );
		this._matBuf = createUploadedStorage( 'Rusty3JS.PT.Materials', sd.materials );
		this._lightBuf = createUploadedStorage( 'Rusty3JS.PT.Lights', sd.lights );

		const texPack = sd.textures || { size: 2, albedoLayers: [], normalLayers: [], armLayers: [] };
		const layers = [ texPack.size, ...[ texPack.albedoLayers, texPack.normalLayers, texPack.armLayers ].flatMap( ( list ) => [ list.length, ...list ] ) ];
		this._sceneSynced = true;

		// Moving things leaves the textures as they are
		if ( this._albedoTex !== null && layers.length === this._textureLayers.length && layers.every( ( item, i ) => item === this._textureLayers[ i ] ) ) return;

		this._destroySceneTextures();
		this._textureLayers = layers;

		// Upload PBR 2D texture arrays (always allocate >= 2 array layers for strict WebGPU 2d-array views!)
		const texUsage = typeof GPUTextureUsage !== 'undefined'
			? ( GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST )
			: 0x06;
		const canCreateTex = typeof device.createTexture === 'function';

		const uploadTexArray = ( label, layers, sz, defaultRGBA ) => {

			if ( ! canCreateTex ) {

				return { createView: () => ( {} ), destroy: () => {} };

			}

			const count = layers.length;
			const texSz = count > 0 ? sz : 2;
			const depth = Math.max( 2, count );
			const tex = device.createTexture( {
				label,
				size: { width: texSz, height: texSz, depthOrArrayLayers: depth },
				format: 'rgba8unorm',
				usage: texUsage
			} );

			if ( count > 0 ) {

				for ( let i = 0; i < count; i ++ ) {

					const px = layers[ i ];
					device.queue.writeTexture(
						{ texture: tex, origin: { x: 0, y: 0, z: i } },
						px,
						{ bytesPerRow: texSz * 4, rowsPerImage: texSz },
						{ width: texSz, height: texSz, depthOrArrayLayers: 1 }
					);

				}

			} else {

				const dummy = new Uint8Array( texSz * texSz * 4 );
				for ( let i = 0; i < dummy.length; i += 4 ) {

					dummy[ i ] = defaultRGBA[ 0 ];
					dummy[ i + 1 ] = defaultRGBA[ 1 ];
					dummy[ i + 2 ] = defaultRGBA[ 2 ];
					dummy[ i + 3 ] = defaultRGBA[ 3 ];

				}

				for ( let z = 0; z < depth; z ++ ) {

					device.queue.writeTexture(
						{ texture: tex, origin: { x: 0, y: 0, z } },
						dummy,
						{ bytesPerRow: texSz * 4, rowsPerImage: texSz },
						{ width: texSz, height: texSz, depthOrArrayLayers: 1 }
					);

				}

			}

			return tex;

		};

		this._albedoTex = uploadTexArray( 'Rusty3JS.PT.AlbedoArray', texPack.albedoLayers, texPack.size, [ 255, 255, 255, 255 ] );
		this._normalTex = uploadTexArray( 'Rusty3JS.PT.NormalArray', texPack.normalLayers, texPack.size, [ 128, 128, 255, 255 ] );
		this._armTex = uploadTexArray( 'Rusty3JS.PT.ARMArray', texPack.armLayers, texPack.size, [ 255, 255, 0, 255 ] );

	}

	/**
	 * Uploads the active 360° HDRI (`rgba16float`) and its 2D CDF (`r32float`), or tiny dummy
	 * fallback textures when using procedural environment domes.
	 *
	 * @private
	 */
	_ensureEnvResources() {

		if ( this._envSynced && this._envMapTex && this._envCdfTex ) return;
		if ( ! this._resolveGPU() ) return;

		this._destroyEnvResources();
		const device = this.device;

		if ( typeof device.createTexture !== 'function' ) {

			this._envMapTex = { createView: () => ( {} ), destroy: () => {} };
			this._envCdfTex = { createView: () => ( {} ), destroy: () => {} };
			this._envSynced = true;
			return;

		}

		const texUsage = typeof GPUTextureUsage !== 'undefined'
			? ( GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST )
			: 0x06;
		const ed = this.envMapData;

		if ( ed ) {

			this._envMapTex = device.createTexture( {
				label: 'Rusty3JS.PT.EnvMapHDRI',
				size: { width: ed.width, height: ed.height, depthOrArrayLayers: 1 },
				format: 'rgba16float',
				usage: texUsage
			} );
			device.queue.writeTexture(
				{ texture: this._envMapTex },
				ed.halfFloatRGBA,
				{ bytesPerRow: ed.width * 8, rowsPerImage: ed.height },
				{ width: ed.width, height: ed.height, depthOrArrayLayers: 1 }
			);

			const cdfHPlus1 = ed.cdfHeight + 1;
			this._envCdfTex = device.createTexture( {
				label: 'Rusty3JS.PT.EnvMapCDF',
				size: { width: ed.cdfWidth, height: cdfHPlus1, depthOrArrayLayers: 1 },
				format: 'r32float',
				usage: texUsage
			} );
			device.queue.writeTexture(
				{ texture: this._envCdfTex },
				ed.cdfTable,
				{ bytesPerRow: ed.cdfWidth * 4, rowsPerImage: cdfHPlus1 },
				{ width: ed.cdfWidth, height: cdfHPlus1, depthOrArrayLayers: 1 }
			);

		} else {

			// Tiny 2x2 dummy textures so @group(1) always binds cleanly when using procedural domes
			this._envMapTex = device.createTexture( {
				label: 'Rusty3JS.PT.DummyEnvMap',
				size: { width: 2, height: 2, depthOrArrayLayers: 1 },
				format: 'rgba16float',
				usage: texUsage
			} );
			device.queue.writeTexture(
				{ texture: this._envMapTex },
				new Uint16Array( 16 ),
				{ bytesPerRow: 16, rowsPerImage: 2 },
				{ width: 2, height: 2, depthOrArrayLayers: 1 }
			);

			this._envCdfTex = device.createTexture( {
				label: 'Rusty3JS.PT.DummyEnvCDF',
				size: { width: 2, height: 3, depthOrArrayLayers: 1 },
				format: 'r32float',
				usage: texUsage
			} );
			device.queue.writeTexture(
				{ texture: this._envCdfTex },
				new Float32Array( [ 0.5, 1.0, 0.5, 1.0, 0.5, 1.0 ] ),
				{ bytesPerRow: 8, rowsPerImage: 3 },
				{ width: 2, height: 3, depthOrArrayLayers: 1 }
			);

		}

		this._envSynced = true;

	}

	/**
	 * Binds a real 360° equirectangular HDRI `DataTexture` (e.g. Poly Haven `.hdr` loaded via
	 * `HDRLoader`, or `createProceduralStudioHDRI`) with automatic 2D CDF Multiple Importance
	 * Sampling (MIS) for noise-free studio/architectural lighting and complex reflections.
	 * Pass `null` to revert to the built-in procedural environment dome presets.
	 *
	 * @param {?Object} envTexture - Equirectangular HDRI `DataTexture` or `null`.
	 * @param {Object} [options={}] - Environment options (`rotation`, `intensity`, `bgIntensity`, `maxWidth`, `maxHeight`).
	 * @return {?Object} Built environment importance data, or `null` when cleared.
	 */
	setEnvironmentMap( envTexture, options = {} ) {

		if ( ! envTexture ) {

			this.envMapData = null;
			this._envSynced = false;
			this.resetAccumulation();
			return null;

		}

		this.envMapData = buildEnvMapImportanceData( envTexture, options );
		if ( options.rotation !== undefined && Number.isFinite( options.rotation ) ) this.envRotation = options.rotation;
		if ( options.intensity !== undefined && Number.isFinite( options.intensity ) ) this.envIntensity = Math.max( 0.0, options.intensity );
		if ( options.bgIntensity !== undefined && Number.isFinite( options.bgIntensity ) ) this.envBgIntensity = Math.max( 0.0, options.bgIntensity );
		this._envSynced = false;
		this.resetAccumulation();
		return this.envMapData;

	}

	/**
	 * Extracts meshes, PBR materials, real 2D PBR textures, and physical lights from `scene`,
	 * constructs the 12-bin SAH-BVH, auto-binds `scene.environment` HDRI when enabled, uploads
	 * GPU resources (when a WebGPU device is available), and resets progressive accumulation.
	 *
	 * @param {Object} [scene] - Three.js `Scene` (defaults to constructor `scene`).
	 * @return {Object} Extracted scene metadata (`triCount`, `nodeCount`, `materialCount`, `lightCount`, `bvh`).
	 */
	syncScene( scene = this.scene ) {

		if ( scene ) this.scene = scene;
		if ( ! this.scene ) {

			throw new Error( 'WebGPUPathTracer.syncScene: A Three.js Scene is required.' );

		}

		this._updateScene();

		// Auto-bind scene.environment equirectangular HDRI when user didn't pass an explicit envMap
		if ( this.useSceneEnvironment && ! this.envMapData && this.scene.environment && this.scene.environment.image && this.scene.environment.image.data ) {

			try {

				this.setEnvironmentMap( this.scene.environment, {
					intensity: this.scene.environmentIntensity !== undefined ? this.scene.environmentIntensity : this.envIntensity
				} );

			} catch {

				// Keep analytic dome fallback cleanly if scene.environment is non-equirectangular

			}

		}

		this.resetAccumulation();

		if ( this._resolveGPU() ) this._ensureEnvResources();

		return this.sceneData;

	}

	/**
	 * Reads the triangles, materials and lights of the scene and uploads them. The samples stay.
	 *
	 * @private
	 * @param {?Object} [previous=null] - The `sceneData` of a moment shortly before, which is faster to change.
	 */
	_updateScene( previous = null ) {

		this.sceneData = extractSceneForPathTracing( this.scene, {
			maxLeafTris: this.maxLeafTris,
			textureSize: this.textureSize,
			previous
		} );

		this._uploadSceneBuffers();

	}

	/**
	 * Updates render resolution and resets accumulation.
	 *
	 * @param {number} width - New width in pixels.
	 * @param {number} height - New height in pixels.
	 */
	setSize( width, height ) {

		const w = Math.max( 1, Math.floor( width ) );
		const h = Math.max( 1, Math.floor( height ) );

		if ( w !== this.width || h !== this.height ) {

			this.width = w;
			this.height = h;
			this.resetAccumulation();

		}

	}

	/**
	 * Switches the HDR environment dome preset and resets sample accumulation.
	 *
	 * @param {string} envName - Environment key from `PATH_TRACER_ENVS`.
	 * @param {boolean} [applyDefaults=false] - When `true`, also updates sun direction/color/intensity to preset defaults.
	 */
	setEnvironment( envName, applyDefaults = false ) {

		const preset = _resolveEnvPreset( envName );
		this.environment = preset.name;
		this.envId = preset.id;

		if ( applyDefaults ) {

			this.envIntensity = preset.defaultEnvIntensity;
			this.sunDirection = [ ...preset.defaultSunDirection ];
			this.sunIntensity = preset.defaultSunIntensity;
			this.sunColor = [ ...preset.defaultSunColor ];
			this.sunAngularRadius = preset.defaultSunAngularRadius;

		}

		this.resetAccumulation();

	}

	/**
	 * Resets progressive sample accumulation (call after moving the camera or editing lights/materials).
	 */
	resetAccumulation() {

		this.sampleCount = 0;
		this._halfCount = 0;
		this._plannedCount = 0;
		this.frameSeed = ( this.frameSeed + 1 ) >>> 0;
		if ( this.frameSeed === 0 ) this.frameSeed = 1;

	}

	/**
	 * Writes camera, sun, and integrator uniforms into the GPU uniform buffer.
	 *
	 * @private
	 * @param {number} sampleIndex - Starting sample index for this dispatch.
	 * @param {number} batchSamples - Number of samples to trace in this dispatch.
	 */
	_writePathTracerUniforms( sampleIndex, batchSamples ) {

		const cam = this.camera;
		if ( ! cam ) {

			throw new Error( 'WebGPUPathTracer: A Three.js camera is required before rendering.' );

		}

		if ( typeof cam.updateMatrixWorld === 'function' ) cam.updateMatrixWorld( true );
		if ( typeof cam.updateProjectionMatrix === 'function' ) cam.updateProjectionMatrix();

		_pTmp.setFromMatrixPosition( cam.matrixWorld );
		_uTmp.set( 1, 0, 0 ).transformDirection( cam.matrixWorld ).normalize();
		_vTmp.set( 0, 1, 0 ).transformDirection( cam.matrixWorld ).normalize();
		_dTmp.set( 0, 0, - 1 ).transformDirection( cam.matrixWorld ).normalize();

		const pElem = cam.projectionMatrix.elements;
		const isOrtho = cam.isOrthographicCamera === true;
		let halfWidth;
		let halfHeight;

		if ( isOrtho ) {

			halfWidth = Math.abs( pElem[ 0 ] ) > 1e-6 ? 1.0 / pElem[ 0 ] : 5.0;
			halfHeight = Math.abs( pElem[ 5 ] ) > 1e-6 ? 1.0 / pElem[ 5 ] : 5.0;

		} else {

			halfHeight = Math.abs( pElem[ 5 ] ) > 1e-6 ? 1.0 / pElem[ 5 ] : Math.tan( ( ( cam.fov || 50 ) * Math.PI ) / 360.0 );
			halfWidth = Math.abs( pElem[ 0 ] ) > 1e-6 ? 1.0 / pElem[ 0 ] : halfHeight * ( this.width / this.height );

		}

		const hasSceneSun = this.sceneData && this.sceneData.primaryDirectionalLight !== null;
		const sunSourceDir = hasSceneSun ? this.sceneData.primaryDirectionalLight.uHalf : this.sunDirection;
		const sunLen = Math.hypot( sunSourceDir[ 0 ], sunSourceDir[ 1 ], sunSourceDir[ 2 ] ) || 1.0;

		const sunRad = hasSceneSun
			? this.sceneData.primaryDirectionalLight.emission
			: [
				this.sunColor[ 0 ] * this.sunIntensity,
				this.sunColor[ 1 ] * this.sunIntensity,
				this.sunColor[ 2 ] * this.sunIntensity
			];
		const sunAng = hasSceneSun ? this.sceneData.primaryDirectionalLight.radius : this.sunAngularRadius;

		const u32 = this._ptUniformU32;
		const f32 = this._ptUniformF32;

		u32[ 0 ] = this.width;
		u32[ 1 ] = this.height;
		u32[ 2 ] = sampleIndex >>> 0;
		u32[ 3 ] = batchSamples >>> 0;

		u32[ 4 ] = this.maxBounces;
		u32[ 5 ] = this.sceneData ? this.sceneData.triCount : 0;
		u32[ 6 ] = this.sceneData ? this.sceneData.lightCount : 0;
		u32[ 7 ] = this.envId;

		f32[ 8 ] = _pTmp.x;
		f32[ 9 ] = _pTmp.y;
		f32[ 10 ] = _pTmp.z;
		f32[ 11 ] = this.aperture;

		f32[ 12 ] = _uTmp.x;
		f32[ 13 ] = _uTmp.y;
		f32[ 14 ] = _uTmp.z;
		f32[ 15 ] = this.focusDistance;

		f32[ 16 ] = _vTmp.x;
		f32[ 17 ] = _vTmp.y;
		f32[ 18 ] = _vTmp.z;
		f32[ 19 ] = halfWidth;

		f32[ 20 ] = _dTmp.x;
		f32[ 21 ] = _dTmp.y;
		f32[ 22 ] = _dTmp.z;
		f32[ 23 ] = halfHeight;

		f32[ 24 ] = sunSourceDir[ 0 ] / sunLen;
		f32[ 25 ] = sunSourceDir[ 1 ] / sunLen;
		f32[ 26 ] = sunSourceDir[ 2 ] / sunLen;
		f32[ 27 ] = sunAng;

		f32[ 28 ] = sunRad[ 0 ];
		f32[ 29 ] = sunRad[ 1 ];
		f32[ 30 ] = sunRad[ 2 ];
		f32[ 31 ] = this.indirectClamp;

		f32[ 32 ] = this.envIntensity;
		u32[ 33 ] = isOrtho ? 1 : 0;
		u32[ 34 ] = this.frameSeed >>> 0;
		u32[ 35 ] = hasSceneSun ? 1 : 0;

		const hasEnv = this.envMapData !== null;
		u32[ 36 ] = hasEnv ? 1 : 0;
		u32[ 37 ] = hasEnv ? this.envMapData.cdfWidth : 2;
		u32[ 38 ] = hasEnv ? this.envMapData.cdfHeight : 2;
		f32[ 39 ] = this.envRotation;

		f32[ 40 ] = hasEnv ? this.envMapData.totalWeight : 1.0;
		f32[ 41 ] = this.envBgIntensity;
		u32[ 42 ] = this._halfEnd;
		f32[ 43 ] = 0.0;

		this.device.queue.writeBuffer( this._ptUniformBuf, 0, this._ptUniformData );

	}

	/**
	 * Writes Blender 4.x AgX display uniform parameters.
	 *
	 * @private
	 * @param {boolean} isNormalized - `true` when reading from denoised buffer, `false` when reading raw `accumBuffer`.
	 */
	_writeDisplayUniforms( isNormalized ) {

		const look = _resolveAgXLook( this.agxLook );
		const u32 = this._displayUniformU32;
		const f32 = this._displayUniformF32;

		u32[ 0 ] = this.width;
		u32[ 1 ] = this.height;
		f32[ 2 ] = 1.0 / Math.max( this.sampleCount, 1 );
		f32[ 3 ] = this.exposure;

		f32[ 4 ] = look.slope[ 0 ];
		f32[ 5 ] = look.slope[ 1 ];
		f32[ 6 ] = look.slope[ 2 ];
		f32[ 7 ] = look.saturation;

		f32[ 8 ] = look.offset[ 0 ];
		f32[ 9 ] = look.offset[ 1 ];
		f32[ 10 ] = look.offset[ 2 ];
		u32[ 11 ] = isNormalized ? 1 : 0;

		f32[ 12 ] = look.power[ 0 ];
		f32[ 13 ] = look.power[ 1 ];
		f32[ 14 ] = look.power[ 2 ];
		f32[ 15 ] = this.vignette;

		this.device.queue.writeBuffer( this._displayUniformBuf, 0, this._displayUniformData );

	}

	/**
	 * Dispatches a single path-tracing accumulation batch (`batchSamples` samples per pixel).
	 *
	 * @param {number} [batchSamples] - Samples to trace in this dispatch (defaults to `this.samplesPerDispatch`).
	 */
	dispatchBatch( batchSamples = this.samplesPerDispatch ) {

		this._ensurePipelines();
		this._ensurePixelBuffers();

		if ( ! this._sceneSynced ) {

			if ( ! this.sceneData ) this.syncScene();
			else this._uploadSceneBuffers();

		}

		this._ensureEnvResources();

		const count = Math.max( 1, Math.floor( batchSamples ) );
		if ( this.sampleCount >= this._plannedCount ) this._planHalves( count );
		this._halfCount += _clamp( this._halfEnd - this.sampleCount, 0, count );
		this._writePathTracerUniforms( this.sampleCount, count );

		const device = this.device;
		const bindGroup0 = device.createBindGroup( {
			layout: this._ptPipeline.getBindGroupLayout( 0 ),
			entries: [
				{ binding: 0, resource: { buffer: this._ptUniformBuf } },
				{ binding: 1, resource: { buffer: this._bvhBuf } },
				{ binding: 2, resource: { buffer: this._triPosBuf } },
				{ binding: 3, resource: { buffer: this._triShadeBuf } },
				{ binding: 4, resource: { buffer: this._matBuf } },
				{ binding: 5, resource: { buffer: this._lightBuf } },
				{ binding: 6, resource: { buffer: this._accumBuf } },
				{ binding: 7, resource: { buffer: this._gbufAlbedoBuf } },
				{ binding: 8, resource: { buffer: this._gbufNormalDepthBuf } }
			]
		} );

		const bindGroup1 = device.createBindGroup( {
			layout: this._ptPipeline.getBindGroupLayout( 1 ),
			entries: [
				{ binding: 0, resource: this._texSampler },
				{ binding: 1, resource: this._albedoTex.createView( { dimension: '2d-array' } ) },
				{ binding: 2, resource: this._normalTex.createView( { dimension: '2d-array' } ) },
				{ binding: 3, resource: this._armTex.createView( { dimension: '2d-array' } ) },
				{ binding: 4, resource: this._envSampler },
				{ binding: 5, resource: this._envMapTex.createView() },
				{ binding: 6, resource: this._envCdfTex.createView() }
			]
		} );

		const encoder = device.createCommandEncoder( { label: 'Rusty3JS.PT.TraceBatch' } );
		const pass = encoder.beginComputePass();
		pass.setPipeline( this._ptPipeline );
		pass.setBindGroup( 0, bindGroup0 );
		pass.setBindGroup( 1, bindGroup1 );
		pass.dispatchWorkgroups( Math.ceil( this.width / 8 ), Math.ceil( this.height / 8 ), 1 );
		pass.end();
		device.queue.submit( [ encoder.finish() ] );

		this.sampleCount += count;
		this._lastDenoisedBuffer = this._accumBuf;

	}

	/**
	 * Decides which of the next samples belong to the first of the two halves that the denoiser compares.
	 *
	 * @private
	 * @param {number} count - Number of samples that follow.
	 */
	_planHalves( count ) {

		const half = this._halfCount * 2 <= this.sampleCount ? Math.ceil( count / 2 ) : Math.floor( count / 2 );
		this._halfEnd = this.sampleCount + half;
		this._plannedCount = this.sampleCount + count;

	}

	/**
	 * Runs the multi-pass edge-preserving Albedo/Normal/Depth À-Trous Wavelet Denoiser
	 * over the accumulated linear HDR buffer.
	 *
	 * @param {number} [passes] - Number of À-Trous wavelet passes (defaults to `this.denoise ? this.denoisePasses : 0`).
	 * @return {GPUBuffer} GPU storage buffer containing the final HDR radiance (`accumBuf` if 0 passes, else ping/pong buffer).
	 */
	runDenoiser( passes = ( this.denoise ? this.denoisePasses : 0 ) ) {

		this._ensurePipelines();
		this._ensurePixelBuffers();

		const numPasses = _clamp( Math.floor( passes ), 0, 6 );
		if ( numPasses === 0 ) {

			this._lastDenoisedBuffer = this._accumBuf;
			return this._accumBuf;

		}

		const device = this.device;
		const encoder = device.createCommandEncoder( { label: 'Rusty3JS.PT.ATrousDenoise' } );
		const wgX = Math.ceil( this.width / 8 );
		const wgY = Math.ceil( this.height / 8 );

		let srcBuf = this._accumBuf;
		let dstBuf = this._denoisePingBuf;

		const total = Math.max( this.sampleCount, 1 );
		const first = this._halfCount;
		const second = this.sampleCount - first;

		for ( let p = 0; p < numPasses + 2; p ++ ) {

			const u32 = this._denoiseUniformU32;
			const f32 = this._denoiseUniformF32;

			u32[ 0 ] = this.width;
			u32[ 1 ] = this.height;
			u32[ 2 ] = 1 << Math.max( p - 1, 0 );
			u32[ 3 ] = p === 0 ? 0 : ( p <= numPasses ? 1 : 2 );
			u32[ 4 ] = this.demodulateAlbedo ? 1 : 0;
			f32[ 5 ] = 0.12;
			f32[ 6 ] = 0.16;
			f32[ 7 ] = 1 / total;
			f32[ 8 ] = 1 / Math.max( first, 1 );
			f32[ 9 ] = 1 / Math.max( second, 1 );
			f32[ 10 ] = second > 0 ? first * second / ( total * total ) : 1;
			f32[ 11 ] = 0;

			const uniBuf = this._denoiseUniformBufs[ p ];
			device.queue.writeBuffer( uniBuf, 0, this._denoiseUniformData );

			const bg = device.createBindGroup( {
				layout: this._denoisePipeline.getBindGroupLayout( 0 ),
				entries: [
					{ binding: 0, resource: { buffer: uniBuf } },
					{ binding: 1, resource: { buffer: srcBuf } },
					{ binding: 2, resource: { buffer: dstBuf } },
					{ binding: 3, resource: { buffer: this._gbufAlbedoBuf } },
					{ binding: 4, resource: { buffer: this._gbufNormalDepthBuf } },
					{ binding: 5, resource: { buffer: this._accumBuf } }
				]
			} );

			const pass = encoder.beginComputePass();
			pass.setPipeline( this._denoisePipeline );
			pass.setBindGroup( 0, bg );
			pass.dispatchWorkgroups( wgX, wgY, 1 );
			pass.end();

			srcBuf = dstBuf;
			dstBuf = ( dstBuf === this._denoisePingBuf ) ? this._denoisePongBuf : this._denoisePingBuf;

		}

		device.queue.submit( [ encoder.finish() ] );
		this._lastDenoisedBuffer = srcBuf;
		return srcBuf;

	}

	/**
	 * Synchronously blits the latest denoised (or accumulated) HDR buffer through the
	 * Blender 4.x AgX Filmic display pipeline directly onto the WebGPU canvas swapchain.
	 * Safe to invoke inside `HeadlessRunner`'s `renderFrameSync()` with zero awaits.
	 *
	 * @param {?GPUTextureView} [targetView=null] - Optional custom target texture view (defaults to canvas swapchain).
	 * @return {boolean} `true` if a display blit pass was submitted.
	 */
	present( targetView = null ) {

		this._ensurePipelines();
		this._ensurePixelBuffers();

		const view = targetView || ( this.context ? this.context.getCurrentTexture().createView() : null );
		if ( ! view ) return false;

		const srcBuf = this._lastDenoisedBuffer || this._accumBuf;
		const isNormalized = srcBuf !== this._accumBuf;
		this._writeDisplayUniforms( isNormalized );

		const device = this.device;
		const bg = device.createBindGroup( {
			layout: this._displayPipeline.getBindGroupLayout( 0 ),
			entries: [
				{ binding: 0, resource: { buffer: this._displayUniformBuf } },
				{ binding: 1, resource: { buffer: srcBuf } }
			]
		} );

		const encoder = device.createCommandEncoder( { label: 'Rusty3JS.PT.AgXPresent' } );
		const pass = encoder.beginRenderPass( {
			colorAttachments: [
				{
					view,
					clearValue: { r: 0, g: 0, b: 0, a: 1 },
					loadOp: 'clear',
					storeOp: 'store'
				}
			]
		} );
		pass.setPipeline( this._displayPipeline );
		pass.setBindGroup( 0, bg );
		pass.draw( 3, 1, 0, 0 );
		pass.end();
		device.queue.submit( [ encoder.finish() ] );

		return true;

	}

	/**
	 * Alias for {@link WebGPUPathTracer#present} to render the resolved AgX frame onto the canvas.
	 *
	 * @return {boolean} `true` if presented to the canvas swapchain.
	 */
	renderToCanvas() {

		return this.present();

	}

	/**
	 * Runs progressive WebGPU Monte Carlo path tracing for `totalSamples` samples per pixel,
	 * applies the multi-pass Albedo/Normal À-Trous Wavelet Denoiser (when enabled), and
	 * blits the Blender 4.x AgX display frame to the canvas.
	 *
	 * @param {number} [totalSamples=64] - Total samples per pixel to accumulate.
	 * @param {Object} [options={}] - Dispatch control options.
	 * @param {boolean} [options.reset=true] - Reset sample accumulation before tracing.
	 * @param {boolean} [options.present=true] - Blit final AgX frame to the canvas swapchain.
	 * @param {Function} [options.shutter] - Motion blur: `( t ) => void` puts the scene and the camera where they are at the
	 * time `t` of the exposure, from 0 (the shutter opens) to 1 (it closes). It returns `false` when only the camera has
	 * moved, which saves the time for the triangles.
	 * @param {number} [options.shutterSteps=32] - How often `shutter` is called, at most once per sample. Few steps show as
	 * separate copies of fast objects.
	 * @param {Function} [options.onProgress] - Optional progress callback `( { completed, total } ) => void`.
	 * @return {Promise<{ samples: number, width: number, height: number, denoised: boolean }>} Render completion telemetry.
	 */
	async renderSamples( totalSamples = 64, options = {} ) {

		this._ensurePipelines();
		this._ensurePixelBuffers();

		if ( ! this._sceneSynced ) {

			if ( ! this.sceneData ) this.syncScene();
			else this._uploadSceneBuffers();

		}

		const targetSamples = Math.max( 1, Math.floor( totalSamples ) );
		const shouldReset = options.reset !== false;
		const shouldPresent = options.present !== false;
		const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
		const perStep = options.shutter ? Math.ceil( targetSamples / Math.max( 1, options.shutterSteps ?? 32 ) ) : targetSamples;
		const times = options.shutter ? _shutterTimes( Math.ceil( targetSamples / perStep ) ) : null;

		if ( shouldReset ) this.resetAccumulation();
		this._planHalves( targetSamples );

		let remaining = targetSamples;
		let dispatchesSinceFlush = 0;
		let moment = null; // each frame begins with a new tree, so that it does not depend on the frames before

		while ( remaining > 0 ) {

			const step = ( targetSamples - remaining ) % perStep;

			if ( times !== null && step === 0 && options.shutter( times.shift() ) !== false ) {

				this._updateScene( moment );
				moment = this.sceneData;

			}

			const batch = Math.min( remaining, this.samplesPerDispatch, perStep - step );
			this.dispatchBatch( batch );
			remaining -= batch;
			dispatchesSinceFlush ++;

			if ( onProgress ) {

				onProgress( { completed: targetSamples - remaining, total: targetSamples } );

			}

			// Periodically yield to GPU queue to avoid TDR watchdog timeouts on heavy scenes
			if ( dispatchesSinceFlush >= 8 && remaining > 0 ) {

				await this.device.queue.onSubmittedWorkDone();
				dispatchesSinceFlush = 0;

			}

		}

		if ( this.denoise && this.denoisePasses > 0 ) {

			this.runDenoiser( this.denoisePasses );

		} else {

			this._lastDenoisedBuffer = this._accumBuf;

		}

		await this.device.queue.onSubmittedWorkDone();

		if ( shouldPresent ) {

			this.present();

		}

		return {
			samples: this.sampleCount,
			width: this.width,
			height: this.height,
			denoised: Boolean( this.denoise && this.denoisePasses > 0 )
		};

	}

	/**
	 * Resolves the latest denoised (or accumulated) HDR buffer through Blender 4.x AgX
	 * into a CPU-readable `Uint8ClampedArray` (`width * height * 4` RGBA8 pixels).
	 *
	 * @return {Promise<Uint8ClampedArray>} Display-ready RGBA8 pixel array.
	 */
	async renderToRGBA() {

		this._ensurePipelines();
		this._ensurePixelBuffers();

		const srcBuf = this._lastDenoisedBuffer || this._accumBuf;
		const isNormalized = srcBuf !== this._accumBuf;
		this._writeDisplayUniforms( isNormalized );

		const device = this.device;
		const bg = device.createBindGroup( {
			layout: this._readbackPipeline.getBindGroupLayout( 0 ),
			entries: [
				{ binding: 0, resource: { buffer: this._displayUniformBuf } },
				{ binding: 1, resource: { buffer: srcBuf } },
				{ binding: 2, resource: { buffer: this._readbackRGBA8Buf } }
			]
		} );

		const byteLen = this.width * this.height * 4;
		const encoder = device.createCommandEncoder( { label: 'Rusty3JS.PT.ReadbackRGBA8' } );
		const pass = encoder.beginComputePass();
		pass.setPipeline( this._readbackPipeline );
		pass.setBindGroup( 0, bg );
		pass.dispatchWorkgroups( Math.ceil( this.width / 8 ), Math.ceil( this.height / 8 ), 1 );
		pass.end();
		encoder.copyBufferToBuffer( this._readbackRGBA8Buf, 0, this._readbackStagingBuf, 0, byteLen );
		device.queue.submit( [ encoder.finish() ] );

		await this._readbackStagingBuf.mapAsync( GPUMapMode.READ, 0, byteLen );
		const mapped = this._readbackStagingBuf.getMappedRange( 0, byteLen );
		const out = new Uint8ClampedArray( byteLen );
		out.set( new Uint8Array( mapped ) );
		this._readbackStagingBuf.unmap();

		return out;

	}

	/**
	 * Destroys resolution-dependent GPU buffers.
	 *
	 * @private
	 */
	_destroyPixelBuffers() {

		if ( this._accumBuf ) this._accumBuf.destroy();
		if ( this._denoisePingBuf ) this._denoisePingBuf.destroy();
		if ( this._denoisePongBuf ) this._denoisePongBuf.destroy();
		if ( this._gbufAlbedoBuf ) this._gbufAlbedoBuf.destroy();
		if ( this._gbufNormalDepthBuf ) this._gbufNormalDepthBuf.destroy();
		if ( this._readbackRGBA8Buf ) this._readbackRGBA8Buf.destroy();
		if ( this._readbackStagingBuf ) this._readbackStagingBuf.destroy();

		this._accumBuf = null;
		this._denoisePingBuf = null;
		this._denoisePongBuf = null;
		this._gbufAlbedoBuf = null;
		this._gbufNormalDepthBuf = null;
		this._readbackRGBA8Buf = null;
		this._readbackStagingBuf = null;
		this._lastDenoisedBuffer = null;

	}

	/**
	 * Destroys scene-dependent GPU storage buffers.
	 *
	 * @private
	 */
	_destroySceneBuffers() {

		if ( this._bvhBuf ) this._bvhBuf.destroy();
		if ( this._triPosBuf ) this._triPosBuf.destroy();
		if ( this._triShadeBuf ) this._triShadeBuf.destroy();
		if ( this._matBuf ) this._matBuf.destroy();
		if ( this._lightBuf ) this._lightBuf.destroy();

		this._bvhBuf = null;
		this._triPosBuf = null;
		this._triShadeBuf = null;
		this._matBuf = null;
		this._lightBuf = null;
		this._sceneSynced = false;

	}

	/**
	 * Destroys the texture arrays of the materials.
	 *
	 * @private
	 */
	_destroySceneTextures() {

		if ( this._albedoTex ) this._albedoTex.destroy();
		if ( this._normalTex ) this._normalTex.destroy();
		if ( this._armTex ) this._armTex.destroy();

		this._albedoTex = null;
		this._normalTex = null;
		this._armTex = null;
		this._textureLayers = [];

	}

	/**
	 * Destroys GPU textures allocated for 360° HDRI importance sampling.
	 *
	 * @private
	 */
	_destroyEnvResources() {

		if ( this._envMapTex ) this._envMapTex.destroy();
		if ( this._envCdfTex ) this._envCdfTex.destroy();

		this._envMapTex = null;
		this._envCdfTex = null;
		this._envSynced = false;

	}

	/**
	 * Releases all allocated GPU buffers and uniform resources.
	 */
	dispose() {

		this._destroyPixelBuffers();
		this._destroySceneBuffers();
		this._destroySceneTextures();
		this._destroyEnvResources();

		if ( this._ptUniformBuf ) this._ptUniformBuf.destroy();
		if ( this._displayUniformBuf ) this._displayUniformBuf.destroy();

		for ( let i = 0; i < this._denoiseUniformBufs.length; i ++ ) {

			this._denoiseUniformBufs[ i ].destroy();

		}

		this._ptUniformBuf = null;
		this._displayUniformBuf = null;
		this._denoiseUniformBufs = [];
		this._texSampler = null;
		this._envSampler = null;
		this._pipelinesReady = false;

	}

}

export {
	WebGPUPathTracer,
	PATH_TRACER_ENVS,
	PATH_TRACER_MATERIALS,
	AGX_PATH_TRACER_LOOKS,
	buildBVH_SAH,
	buildEnvMapImportanceData,
	intersectBVHRay,
	extractSceneForPathTracing,
	generatePathTracerWGSL,
	generateDenoiserWGSL,
	generateDisplayWGSL,
	setPathTracerWasmBridge,
	getPathTracerWasmBridge,
	traceReferenceCPU
};
