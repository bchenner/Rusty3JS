/**
 * Zero-asset deterministic procedural stylized city & skyline generator for explainer
 * cityscapes, stylized rooftops, and nocturnal boulevard chases.
 *
 * Pure Three.js core module (no Node-only imports, no `three/webgpu` imports) so it
 * works identically in headless tests, WebGL, and WebGPU via `rusty3js/scene`.
 *
 * Every generated mesh carries a canonical `userData.role` tag (`'asphalt'`,
 * `'concrete'`, `'glass'`, `'emissive'`, `'metal'`, `'foliage'`, plus `'wood'` and
 * `'plastic'` on placed `StudioPropKit` props) for seamless material overrides and
 * `applyStudioMaterialsByRole()` integration.
 *
 * @module ProceduralCityGenerator
 */

import {
	Box3,
	BoxGeometry,
	BufferGeometry,
	CatmullRomCurve3,
	CylinderGeometry,
	Euler,
	ExtrudeGeometry,
	Float32BufferAttribute,
	Group,
	IcosahedronGeometry,
	InstancedMesh,
	Matrix4,
	Mesh,
	MeshStandardMaterial,
	Quaternion,
	Shape,
	Vector3
} from 'three';

import { Mulberry32 } from './ProceduralScatter.js';
import {
	buildCrate,
	buildStreetLamp,
	buildStylizedTree
} from './StudioPropKit.js';

const SIDEWALK_HEIGHT = 0.16;
const ASPHALT_THICKNESS = 0.02;
const MARKING_HEIGHT = 0.006;

// Module-scoped scratch objects to avoid hot-loop allocations
const _pos = /*@__PURE__*/ new Vector3();
const _quat = /*@__PURE__*/ new Quaternion();
const _scale = /*@__PURE__*/ new Vector3();
const _euler = /*@__PURE__*/ new Euler();
const _box3 = /*@__PURE__*/ new Box3();

/**
 * Recursively freezes a plain object or array.
 *
 * @private
 * @param {any} value - Value to freeze.
 * @return {any} Deeply frozen value.
 */
function _deepFreeze( value ) {

	if ( value === null || typeof value !== 'object' ) return value;

	if ( Array.isArray( value ) ) {

		for ( let i = 0; i < value.length; i ++ ) {

			_deepFreeze( value[ i ] );

		}

	} else {

		const keys = Object.keys( value );

		for ( let i = 0; i < keys.length; i ++ ) {

			_deepFreeze( value[ keys[ i ] ] );

		}

	}

	return Object.freeze( value );

}

/**
 * Deeply frozen catalog of 4 distinct stylized urban city archetypes.
 *
 * @constant
 * @type {Object<string, Object>}
 */
export const CITY_STYLES = /*@__PURE__*/ _deepFreeze( {

	CYBER_NOIR: {
		name: 'CYBER_NOIR',
		label: 'Cyber Noir Metropolis',
		description: 'Tall stepped twilight towers over dark wet asphalt with cyan/magenta neon spire strips and warm illuminated office window grids.',
		minHeight: 16.0,
		maxHeight: 42.0,
		floorHeight: 3.4,
		setbackThreshold: 19.0,
		roofStyle: 'spire_neon',
		treeRatio: 0.18,
		planterChance: 0.15,
		crateChance: 0.45,
		windowLitRatio: 0.42,
		palette: {
			asphalt: { color: 0x14171f, roughness: 0.22, metalness: 0.18 },
			marking: { color: 0x7e8a9c, roughness: 0.55, metalness: 0.05 },
			sidewalk: { color: 0x2a2f3a, roughness: 0.58, metalness: 0.08 },
			buildingPrimary: [ 0x1e2330, 0x252b3b, 0x191e29, 0x2c3244 ],
			buildingTrim: { color: 0x353d50, roughness: 0.52, metalness: 0.22 },
			roof: { color: 0x1b202b, roughness: 0.68, metalness: 0.14 },
			glass: { color: 0x142233, roughness: 0.12, metalness: 0.45 },
			metal: { color: 0x3a4354, roughness: 0.36, metalness: 0.82 },
			foliage: [ 0x204d42, 0x285c4e, 0x1a3e38 ],
			windowLit: [
				{ color: 0xffe4ad, emissive: 0xffb84d, emissiveIntensity: 2.8, roughness: 0.18, metalness: 0.0 },
				{ color: 0xc2f6ff, emissive: 0x3ad8ff, emissiveIntensity: 2.6, roughness: 0.18, metalness: 0.0 }
			],
			accentEmissive: [
				{ color: 0xd9fcff, emissive: 0x18e8ff, emissiveIntensity: 5.2, roughness: 0.16, metalness: 0.0 },
				{ color: 0xffd6ec, emissive: 0xff2498, emissiveIntensity: 5.0, roughness: 0.16, metalness: 0.0 }
			],
			lampEmissive: { color: 0xdff8ff, emissive: 0x5ee4ff, emissiveIntensity: 4.4, roughness: 0.14, metalness: 0.0 }
		},
		atmosphere: {
			timeOfDay: 'twilight',
			skyTint: 0x12192e,
			fogColor: 0x0f1424
		}
	},

	SUNLIT_SUBURB: {
		name: 'SUNLIT_SUBURB',
		label: 'Sunlit Terracotta Suburb',
		description: 'Warm terracotta and cream 2 to 4 story townhouses with pitched tile and parapet roofs, sunlit concrete curbs, and leafy tree-lined sidewalks.',
		minHeight: 6.5,
		maxHeight: 13.5,
		floorHeight: 3.1,
		setbackThreshold: 12.0,
		roofStyle: 'pitched_parapet',
		treeRatio: 0.65,
		planterChance: 0.45,
		crateChance: 0.10,
		windowLitRatio: 0.24,
		palette: {
			asphalt: { color: 0x454950, roughness: 0.84, metalness: 0.02 },
			marking: { color: 0xebe6da, roughness: 0.78, metalness: 0.0 },
			sidewalk: { color: 0xd6ccba, roughness: 0.80, metalness: 0.0 },
			buildingPrimary: [ 0xdfcfb8, 0xd49474, 0xe8ddc8, 0xc7a786 ],
			buildingTrim: { color: 0xf2ece0, roughness: 0.72, metalness: 0.0 },
			roof: { color: 0xb6553a, roughness: 0.74, metalness: 0.04 },
			glass: { color: 0x4e738c, roughness: 0.16, metalness: 0.22 },
			metal: { color: 0x4a525c, roughness: 0.44, metalness: 0.72 },
			foliage: [ 0x42843c, 0x569946, 0x366e33 ],
			windowLit: [
				{ color: 0xfff0cc, emissive: 0xffcb78, emissiveIntensity: 1.6, roughness: 0.20, metalness: 0.0 }
			],
			accentEmissive: [
				{ color: 0xfff3d6, emissive: 0xffc66e, emissiveIntensity: 2.0, roughness: 0.20, metalness: 0.0 }
			],
			lampEmissive: { color: 0xfff4d6, emissive: 0xffc96e, emissiveIntensity: 3.2, roughness: 0.16, metalness: 0.0 }
		},
		atmosphere: {
			timeOfDay: 'afternoon',
			skyTint: 0x8ec8f6,
			fogColor: 0xdceaf5
		}
	},

	DOWNTOWN_EXPLAINER: {
		name: 'DOWNTOWN_EXPLAINER',
		label: 'Downtown Explainer District',
		description: 'Clean mid-rise pastel-slate and sandstone architectural blocks with crisp window ribbons, beveled sidewalks, and manicured plaza planters.',
		minHeight: 10.5,
		maxHeight: 26.0,
		floorHeight: 3.4,
		setbackThreshold: 16.5,
		roofStyle: 'modern_parapet',
		treeRatio: 0.48,
		planterChance: 0.75,
		crateChance: 0.25,
		windowLitRatio: 0.28,
		palette: {
			asphalt: { color: 0x32363e, roughness: 0.74, metalness: 0.04 },
			marking: { color: 0xf0f2f5, roughness: 0.72, metalness: 0.0 },
			sidewalk: { color: 0xcfd5dc, roughness: 0.74, metalness: 0.02 },
			buildingPrimary: [ 0xd6c7b4, 0x9aa9ba, 0xe4ddd2, 0xb2bec4 ],
			buildingTrim: { color: 0xe9edf0, roughness: 0.66, metalness: 0.04 },
			roof: { color: 0x8f969e, roughness: 0.80, metalness: 0.05 },
			glass: { color: 0x4b7491, roughness: 0.14, metalness: 0.30 },
			metal: { color: 0x6c7785, roughness: 0.36, metalness: 0.78 },
			foliage: [ 0x458b4e, 0x579e5c, 0x387542 ],
			windowLit: [
				{ color: 0xfff4d8, emissive: 0xffd58a, emissiveIntensity: 1.9, roughness: 0.18, metalness: 0.0 },
				{ color: 0xe6f5ff, emissive: 0x9ed9ff, emissiveIntensity: 1.7, roughness: 0.18, metalness: 0.0 }
			],
			accentEmissive: [
				{ color: 0xf0faff, emissive: 0x7fd4ff, emissiveIntensity: 2.4, roughness: 0.18, metalness: 0.0 }
			],
			lampEmissive: { color: 0xfff6e0, emissive: 0xffd280, emissiveIntensity: 3.4, roughness: 0.16, metalness: 0.0 }
		},
		atmosphere: {
			timeOfDay: 'daylight',
			skyTint: 0x9fd0f5,
			fogColor: 0xe4edf4
		}
	},

	SOLARPUNK_PLAZA: {
		name: 'SOLARPUNK_PLAZA',
		label: 'Solarpunk Garden Plaza',
		description: 'Ivory curved and stepped eco-towers crowned with lush green rooftop garden terraces, golden solar glass trims, and abundant street trees.',
		minHeight: 12.0,
		maxHeight: 30.0,
		floorHeight: 3.5,
		setbackThreshold: 15.0,
		roofStyle: 'eco_terrace',
		treeRatio: 0.72,
		planterChance: 0.90,
		crateChance: 0.0,
		windowLitRatio: 0.30,
		palette: {
			asphalt: { color: 0x484f57, roughness: 0.68, metalness: 0.04 },
			marking: { color: 0xf7f2e4, roughness: 0.70, metalness: 0.0 },
			sidewalk: { color: 0xe2dac9, roughness: 0.72, metalness: 0.02 },
			buildingPrimary: [ 0xf3eee3, 0xe8e0cf, 0xf7f4ec, 0xddd6c5 ],
			buildingTrim: { color: 0xe4b855, roughness: 0.28, metalness: 0.78 },
			roof: { color: 0x624c38, roughness: 0.92, metalness: 0.0 },
			glass: { color: 0x3b7a78, roughness: 0.12, metalness: 0.36 },
			metal: { color: 0xd9ac48, roughness: 0.26, metalness: 0.84 },
			foliage: [ 0x3f9142, 0x58ab4b, 0x2f7d3d ],
			windowLit: [
				{ color: 0xfff7dc, emissive: 0xffd773, emissiveIntensity: 2.1, roughness: 0.16, metalness: 0.0 }
			],
			accentEmissive: [
				{ color: 0xfff3c4, emissive: 0xffca42, emissiveIntensity: 3.2, roughness: 0.16, metalness: 0.0 }
			],
			lampEmissive: { color: 0xfff5d4, emissive: 0xffcf5c, emissiveIntensity: 3.6, roughness: 0.14, metalness: 0.0 }
		},
		atmosphere: {
			timeOfDay: 'golden_morning',
			skyTint: 0xa6e0f0,
			fogColor: 0xe8f2ea
		}
	}

} );

/**
 * Resolves and validates a requested city style key against {@link CITY_STYLES}.
 *
 * @private
 * @param {string} style - Requested style key.
 * @return {string} Canonical uppercase key in `CITY_STYLES`.
 */
function _resolveStyleKey( style ) {

	if ( typeof style !== 'string' || style.trim().length === 0 ) {

		throw new Error( 'ProceduralCityGenerator: style must be a non-empty string.' );

	}

	const key = style.trim().toUpperCase();

	if ( ! Object.prototype.hasOwnProperty.call( CITY_STYLES, key ) ) {

		throw new Error(
			`ProceduralCityGenerator: Unknown city style "${ style }". Valid styles: ${ Object.keys( CITY_STYLES ).join( ', ' ) }.`
		);

	}

	return key;

}

/**
 * Builds a centered rounded-rectangle 2D `Shape` in XY.
 *
 * @private
 * @param {number} width - Total X span.
 * @param {number} depth - Total Y span before rotation to XZ.
 * @param {number} radius - Corner fillet radius.
 * @return {Shape} Rounded rectangle shape.
 */
function _createRoundedRectShape( width, depth, radius ) {

	const hw = width * 0.5;
	const hd = depth * 0.5;
	const r = Math.max( 0.002, Math.min( radius, hw * 0.85, hd * 0.85 ) );
	const shape = new Shape();

	shape.moveTo( - hw + r, - hd );
	shape.lineTo( hw - r, - hd );
	shape.quadraticCurveTo( hw, - hd, hw, - hd + r );
	shape.lineTo( hw, hd - r );
	shape.quadraticCurveTo( hw, hd, hw - r, hd );
	shape.lineTo( - hw + r, hd );
	shape.quadraticCurveTo( - hw, hd, - hw, hd - r );
	shape.lineTo( - hw, - hd + r );
	shape.quadraticCurveTo( - hw, - hd, - hw + r, - hd );

	return shape;

}

/**
 * Builds a beveled rounded-corner sidewalk slab spanning exact `y ∈ [ 0, height ]`
 * centered at `( 0, 0 )` in XZ.
 *
 * @private
 * @param {number} width - Block outer width along X.
 * @param {number} depth - Block outer depth along Z.
 * @param {number} height - Sidewalk curb height along Y.
 * @param {number} cornerRadius - Corner rounding radius.
 * @param {number} bevel - Chamfer bevel size.
 * @return {ExtrudeGeometry} Grounded beveled sidewalk geometry.
 */
function _createBeveledSidewalkGeometry( width, depth, height, cornerRadius, bevel ) {

	const b = Math.min( bevel, height * 0.32, width * 0.08, depth * 0.08 );
	const innerW = Math.max( 0.2, width - b * 2 );
	const innerD = Math.max( 0.2, depth - b * 2 );
	const coreH = Math.max( 0.02, height - b * 2 );
	const shape = _createRoundedRectShape( innerW, innerD, Math.max( 0.01, cornerRadius - b ) );

	const geo = new ExtrudeGeometry( shape, {
		depth: coreH,
		bevelEnabled: true,
		bevelThickness: b,
		bevelSize: b,
		bevelSegments: 2,
		curveSegments: 6
	} );

	geo.rotateX( - Math.PI * 0.5 );
	geo.computeBoundingBox();

	const bb = geo.boundingBox;
	const curH = bb.max.y - bb.min.y;
	geo.translate(
		- ( bb.min.x + bb.max.x ) * 0.5,
		- bb.min.y,
		- ( bb.min.z + bb.max.z ) * 0.5
	);

	if ( curH > 1e-6 && Math.abs( curH - height ) > 1e-5 ) {

		geo.scale( 1.0, height / curH, 1.0 );

	}

	geo.computeBoundingBox();
	geo.computeBoundingSphere();
	return geo;

}

/**
 * Builds a unit box (`1 × 1 × 1`) anchored at its base `y ∈ [ 0, 1 ]` for exact vertical stacking.
 *
 * @private
 * @return {BoxGeometry} Bottom-anchored unit box geometry.
 */
function _createBottomUnitBox() {

	const geo = new BoxGeometry( 1, 1, 1 );
	geo.translate( 0, 0.5, 0 );
	geo.computeBoundingBox();
	return geo;

}

/**
 * Builds a unit cylinder (`diameter = 1, height = 1`) anchored at its base `y ∈ [ 0, 1 ]`.
 *
 * @private
 * @param {number} [radialSegments=20] - Radial tessellation count.
 * @return {CylinderGeometry} Bottom-anchored unit cylinder geometry.
 */
function _createBottomUnitCylinder( radialSegments = 20 ) {

	const geo = new CylinderGeometry( 0.5, 0.5, 1, radialSegments );
	geo.translate( 0, 0.5, 0 );
	geo.computeBoundingBox();
	return geo;

}

/**
 * Builds a watertight, flat-shaded unit gable roof prism spanning
 * `x ∈ [ -0.5, 0.5 ]`, `y ∈ [ 0, 1 ]`, `z ∈ [ -0.5, 0.5 ]` with ridge running along X.
 *
 * @private
 * @return {BufferGeometry} Faceted unit pitched gable roof geometry.
 */
function _createUnitGableRoof() {

	// 6 unique corners: left/right eave base + ridge crest
	const pFL = [ - 0.5, 0.0, 0.5 ];
	const pFR = [ 0.5, 0.0, 0.5 ];
	const pBL = [ - 0.5, 0.0, - 0.5 ];
	const pBR = [ 0.5, 0.0, - 0.5 ];
	const pRL = [ - 0.5, 1.0, 0.0 ];
	const pRR = [ 0.5, 1.0, 0.0 ];

	const tris = [
		// Front roof slope (+Z, +Y)
		...pFL, ...pFR, ...pRR,
		...pFL, ...pRR, ...pRL,
		// Back roof slope (-Z, +Y)
		...pBR, ...pBL, ...pRL,
		...pBR, ...pRL, ...pRR,
		// Left gable wall (-X)
		...pBL, ...pFL, ...pRL,
		// Right gable wall (+X)
		...pFR, ...pBR, ...pRR,
		// Bottom soffit cap (-Y)
		...pBL, ...pBR, ...pFR,
		...pBL, ...pFR, ...pFL
	];

	const geo = new BufferGeometry();
	geo.setAttribute( 'position', new Float32BufferAttribute( tris, 3 ) );
	geo.computeVertexNormals();
	geo.computeBoundingBox();
	geo.computeBoundingSphere();
	return geo;

}

/**
 * Creates a per-build context managing materials, geometries, props, and instanced batches
 * so `dispose()` cleanly releases every city-owned resource without touching caller materials.
 *
 * @private
 * @param {Object} styleConfig - Entry from `CITY_STYLES`.
 * @param {Object} options - Normalized builder options.
 * @return {Object} City build context.
 */
function _createCityContext( styleConfig, options ) {

	const overrides = options.materials || {};
	const castShadow = options.castShadow;
	const receiveShadow = options.receiveShadow;

	const ownedGeometries = new Set();
	const ownedMaterials = new Set();
	const materialCache = new Map();
	const instancedMeshes = [];
	const props = [];

	/**
	 * Resolves a role material (honoring caller `options.materials[ role ]` first) or creates
	 * and caches a style-calibrated `MeshStandardMaterial` tracked for `dispose()`.
	 *
	 * @param {string} role - Canonical `userData.role` tag.
	 * @param {string} variantKey - Sub-variant cache key.
	 * @param {Object} defaults - Fallback `MeshStandardMaterial` options.
	 * @return {Material} Resolved material.
	 */
	function getMaterial( role, variantKey, defaults ) {

		if ( overrides[ role ] ) return overrides[ role ];

		const key = `${ role }:${ variantKey }`;
		if ( materialCache.has( key ) ) return materialCache.get( key );

		const mat = new MeshStandardMaterial( defaults );
		mat.name = `City_${ styleConfig.name }_${ role }_${ variantKey }`;
		materialCache.set( key, mat );
		ownedMaterials.add( mat );
		return mat;

	}

	/**
	 * Registers a geometry for disposal on `city.dispose()`.
	 *
	 * @param {BufferGeometry} geo - Geometry instance.
	 * @return {BufferGeometry} Same geometry instance.
	 */
	function trackGeo( geo ) {

		ownedGeometries.add( geo );
		return geo;

	}

	/**
	 * Creates a role-tagged `Mesh`, registers its geometry, and applies shadow flags.
	 *
	 * @param {BufferGeometry} geo - Mesh geometry.
	 * @param {Material} mat - Mesh material.
	 * @param {string} name - Descriptive mesh name.
	 * @param {string} role - Canonical `userData.role` tag.
	 * @param {boolean} [meshCast=castShadow] - Shadow caster flag.
	 * @param {boolean} [meshReceive=receiveShadow] - Shadow receiver flag.
	 * @return {Mesh} Configured mesh.
	 */
	function makeMesh( geo, mat, name, role, meshCast = castShadow, meshReceive = receiveShadow ) {

		ownedGeometries.add( geo );
		const mesh = new Mesh( geo, mat );
		mesh.name = name;
		mesh.userData.role = role;
		mesh.castShadow = meshCast;
		mesh.receiveShadow = meshReceive;
		return mesh;

	}

	// Batched InstancedMesh collector keyed by batchKey
	const batchMap = new Map();

	/**
	 * Appends a transform matrix to a named city-wide `InstancedMesh` batch.
	 *
	 * @param {string} batchKey - Unique batch identifier.
	 * @param {BufferGeometry} geo - Shared geometry.
	 * @param {Material} mat - Shared material.
	 * @param {string} role - Canonical `userData.role` tag.
	 * @param {Group} targetGroup - Parent group to receive flushed `InstancedMesh`.
	 * @param {number} px - World X position.
	 * @param {number} py - World Y position.
	 * @param {number} pz - World Z position.
	 * @param {number} sx - Scale X.
	 * @param {number} sy - Scale Y.
	 * @param {number} sz - Scale Z.
	 * @param {number} [rotY=0] - Y rotation in radians.
	 * @param {boolean} [batchCast=castShadow] - Shadow caster flag.
	 * @param {boolean} [batchReceive=receiveShadow] - Shadow receiver flag.
	 */
	function pushInstance(
		batchKey,
		geo,
		mat,
		role,
		targetGroup,
		px,
		py,
		pz,
		sx,
		sy,
		sz,
		rotY = 0,
		batchCast = castShadow,
		batchReceive = receiveShadow
	) {

		let entry = batchMap.get( batchKey );

		if ( ! entry ) {

			ownedGeometries.add( geo );
			entry = {
				name: batchKey,
				geo,
				mat,
				role,
				targetGroup,
				castShadow: batchCast,
				receiveShadow: batchReceive,
				matrices: []
			};
			batchMap.set( batchKey, entry );

		}

		_pos.set( px, py, pz );
		_euler.set( 0, rotY, 0 );
		_quat.setFromEuler( _euler );
		_scale.set( sx, sy, sz );
		const m = new Matrix4().compose( _pos, _quat, _scale );
		entry.matrices.push( m );

	}

	/**
	 * Flushes all collected instance buckets into compact `InstancedMesh` objects.
	 */
	function flushInstances() {

		for ( const entry of batchMap.values() ) {

			const count = entry.matrices.length;
			if ( count === 0 ) continue;

			const inst = new InstancedMesh( entry.geo, entry.mat, count );
			inst.name = entry.name;
			inst.userData.role = entry.role;
			inst.castShadow = entry.castShadow;
			inst.receiveShadow = entry.receiveShadow;

			for ( let i = 0; i < count; i ++ ) {

				inst.setMatrixAt( i, entry.matrices[ i ] );

			}

			inst.instanceMatrix.needsUpdate = true;
			inst.computeBoundingBox();
			inst.computeBoundingSphere();

			entry.targetGroup.add( inst );
			instancedMeshes.push( inst );

		}

		batchMap.clear();

	}

	return {
		styleConfig,
		overrides,
		castShadow,
		receiveShadow,
		ownedGeometries,
		ownedMaterials,
		instancedMeshes,
		props,
		lamp: null,
		getMaterial,
		trackGeo,
		makeMesh,
		pushInstance,
		flushInstances
	};

}

/**
 * Deterministically partitions a block's inner buildable lot (`lotSize × lotSize`) into
 * 1 to 4 strictly non-overlapping rectangular building footprints with clean alley gaps.
 *
 * @private
 * @param {number} cx - Block center X.
 * @param {number} cz - Block center Z.
 * @param {number} lotSize - Usable interior lot width/depth (strictly inside sidewalk).
 * @param {string} styleKey - Canonical city style key.
 * @param {boolean} isCore - Whether this block sits in the central downtown core.
 * @param {Function} rng - Seeded `Mulberry32` PRNG.
 * @return {Array<{ x: number, z: number, width: number, depth: number }>} Building lots.
 */
function _subdivideBlockLot( cx, cz, lotSize, styleKey, isCore, rng ) {

	const half = lotSize * 0.5;
	const minSub = 3.0;

	// Compact blocks always house a single hero structure
	if ( lotSize < minSub * 2.0 + 0.8 ) {

		const fill = 0.82 + rng() * 0.14;
		return [ {
			x: cx,
			z: cz,
			width: lotSize * fill,
			depth: lotSize * fill
		} ];

	}

	const roll = rng();
	let mode = 'twin';

	if ( styleKey === 'SUNLIT_SUBURB' ) {

		mode = roll < 0.65 ? 'quad' : ( roll < 0.90 ? 'triple' : 'twin' );

	} else if ( styleKey === 'CYBER_NOIR' ) {

		if ( isCore && roll < 0.55 ) {

			mode = 'hero';

		} else if ( roll < 0.72 ) {

			mode = 'twin';

		} else {

			mode = 'triple';

		}

	} else if ( styleKey === 'SOLARPUNK_PLAZA' ) {

		if ( isCore && roll < 0.50 ) {

			mode = 'hero';

		} else if ( roll < 0.80 ) {

			mode = 'twin';

		} else {

			mode = 'triple';

		}

	} else {

		// DOWNTOWN_EXPLAINER
		if ( isCore && roll < 0.30 ) {

			mode = 'hero';

		} else if ( roll < 0.62 ) {

			mode = 'twin';

		} else if ( roll < 0.86 ) {

			mode = 'triple';

		} else {

			mode = 'quad';

		}

	}

	const alley = styleKey === 'SUNLIT_SUBURB' ? 0.65 : 0.85;
	const lots = [];

	if ( mode === 'hero' ) {

		const w = lotSize * ( 0.78 + rng() * 0.16 );
		const d = lotSize * ( 0.78 + rng() * 0.16 );
		lots.push( { x: cx, z: cz, width: w, depth: d } );

	} else if ( mode === 'twin' ) {

		const splitX = rng() < 0.5;
		const frac = 0.40 + rng() * 0.20;
		const usable = lotSize - alley;
		const aLen = usable * frac;
		const bLen = usable - aLen;

		if ( splitX ) {

			const x0 = cx - half + aLen * 0.5;
			const x1 = cx + half - bLen * 0.5;
			const d0 = lotSize * ( 0.84 + rng() * 0.12 );
			const d1 = lotSize * ( 0.84 + rng() * 0.12 );
			lots.push( { x: x0, z: cz, width: aLen, depth: d0 } );
			lots.push( { x: x1, z: cz, width: bLen, depth: d1 } );

		} else {

			const z0 = cz - half + aLen * 0.5;
			const z1 = cz + half - bLen * 0.5;
			const w0 = lotSize * ( 0.84 + rng() * 0.12 );
			const w1 = lotSize * ( 0.84 + rng() * 0.12 );
			lots.push( { x: cx, z: z0, width: w0, depth: aLen } );
			lots.push( { x: cx, z: z1, width: w1, depth: bLen } );

		}

	} else if ( mode === 'triple' ) {

		const splitX = rng() < 0.5;
		const usable = lotSize - alley;
		const anchorFrac = 0.46 + rng() * 0.10;
		const aSpan = usable * anchorFrac;
		const bSpan = usable - aSpan;
		const subSpan = ( lotSize - alley ) * 0.5;

		if ( splitX ) {

			const ax = cx - half + aSpan * 0.5;
			const bx = cx + half - bSpan * 0.5;
			lots.push( { x: ax, z: cz, width: aSpan, depth: lotSize * ( 0.86 + rng() * 0.10 ) } );
			lots.push( { x: bx, z: cz - half + subSpan * 0.5, width: bSpan * 0.94, depth: subSpan * 0.94 } );
			lots.push( { x: bx, z: cz + half - subSpan * 0.5, width: bSpan * 0.94, depth: subSpan * 0.94 } );

		} else {

			const az = cz - half + aSpan * 0.5;
			const bz = cz + half - bSpan * 0.5;
			lots.push( { x: cx, z: az, width: lotSize * ( 0.86 + rng() * 0.10 ), depth: aSpan } );
			lots.push( { x: cx - half + subSpan * 0.5, z: bz, width: subSpan * 0.94, depth: bSpan * 0.94 } );
			lots.push( { x: cx + half - subSpan * 0.5, z: bz, width: subSpan * 0.94, depth: bSpan * 0.94 } );

		}

	} else {

		// Quad 2×2 cluster
		const cell = ( lotSize - alley ) * 0.5;

		for ( let ix = 0; ix < 2; ix ++ ) {

			for ( let iz = 0; iz < 2; iz ++ ) {

				const subW = cell * ( 0.84 + rng() * 0.14 );
				const subD = cell * ( 0.84 + rng() * 0.14 );
				const sx = cx + ( ix === 0 ? - half + cell * 0.5 : half - cell * 0.5 );
				const sz = cz + ( iz === 0 ? - half + cell * 0.5 : half - cell * 0.5 );
				lots.push( { x: sx, z: sz, width: subW, depth: subD } );

			}

		}

	}

	return lots;

}

/**
 * Emits architectural facade windows, horizontal spandrel cornices, and optional vertical
 * neon edge strips around a rectangular tier using city-wide `InstancedMesh` batches.
 *
 * @private
 * @param {Object} params - Facade emission parameters.
 */
function _emitRectTierFacade( {
	ctx,
	buildingsGroup,
	unitBox,
	styleKey,
	cx,
	cz,
	baseY,
	tierH,
	coreW,
	coreD,
	floorHeight,
	isGroundTier,
	glassMat,
	trimMat,
	metalMat,
	litMaterials,
	accentMaterials,
	rng
} ) {

	const stories = Math.max( 1, Math.floor( tierH / floorHeight ) );
	const actualFloorH = tierH / stories;
	const winDepth = 0.04;
	const halfW = coreW * 0.5;
	const halfD = coreD * 0.5;
	const litRatio = ctx.styleConfig.windowLitRatio;

	// Ground floor storefront ribbon on first story
	if ( isGroundTier && actualFloorH >= 2.2 ) {

		const lobbyH = Math.min( 2.35, actualFloorH * 0.72 );
		const lobbyY = baseY + 0.18;
		const lobbyW = Math.max( 0.8, coreW - 0.55 );
		const lobbyD = Math.max( 0.8, coreD - 0.55 );
		const lobbyMat = rng() < 0.45 ? litMaterials[ 0 ] : glassMat;
		const lobbyRole = lobbyMat === glassMat ? 'glass' : 'emissive';
		const lobbyKey = lobbyRole === 'glass' ? 'City_WindowGlass' : 'City_WindowLit_0';

		// Front (+Z) & Back (-Z) lobby bays
		ctx.pushInstance( lobbyKey, unitBox, lobbyMat, lobbyRole, buildingsGroup, cx, lobbyY, cz + halfD + 0.01, lobbyW, lobbyH, winDepth, 0, false, ctx.receiveShadow );
		ctx.pushInstance( lobbyKey, unitBox, lobbyMat, lobbyRole, buildingsGroup, cx, lobbyY, cz - halfD - 0.01, lobbyW, lobbyH, winDepth, 0, false, ctx.receiveShadow );
		// East (+X) & West (-X) lobby bays
		ctx.pushInstance( lobbyKey, unitBox, lobbyMat, lobbyRole, buildingsGroup, cx + halfW + 0.01, lobbyY, cz, winDepth, lobbyH, lobbyD, 0, false, ctx.receiveShadow );
		ctx.pushInstance( lobbyKey, unitBox, lobbyMat, lobbyRole, buildingsGroup, cx - halfW - 0.01, lobbyY, cz, winDepth, lobbyH, lobbyD, 0, false, ctx.receiveShadow );

		// Ground floor awning / cornice band
		ctx.pushInstance(
			'City_BuildingTrims',
			unitBox,
			trimMat,
			'concrete',
			buildingsGroup,
			cx,
			baseY + actualFloorH - 0.18,
			cz,
			coreW + 0.10,
			0.18,
			coreD + 0.10,
			0,
			ctx.castShadow,
			ctx.receiveShadow
		);

	}

	const startStory = isGroundTier ? 1 : 0;

	for ( let s = startStory; s < stories; s ++ ) {

		const floorY = baseY + s * actualFloorH;
		const winY = floorY + actualFloorH * 0.24;
		const winH = actualFloorH * ( styleKey === 'SUNLIT_SUBURB' ? 0.48 : 0.52 );

		if ( styleKey === 'DOWNTOWN_EXPLAINER' || styleKey === 'SOLARPUNK_PLAZA' ) {

			// Clean architectural horizontal glass ribbons wrapping all 4 facades
			const ribbonW = Math.max( 0.6, coreW - 0.26 );
			const ribbonD = Math.max( 0.6, coreD - 0.26 );

			ctx.pushInstance( 'City_WindowGlass', unitBox, glassMat, 'glass', buildingsGroup, cx, winY, cz + halfD + 0.01, ribbonW, winH, winDepth, 0, false, ctx.receiveShadow );
			ctx.pushInstance( 'City_WindowGlass', unitBox, glassMat, 'glass', buildingsGroup, cx, winY, cz - halfD - 0.01, ribbonW, winH, winDepth, 0, false, ctx.receiveShadow );
			ctx.pushInstance( 'City_WindowGlass', unitBox, glassMat, 'glass', buildingsGroup, cx + halfW + 0.01, winY, cz, winDepth, winH, ribbonD, 0, false, ctx.receiveShadow );
			ctx.pushInstance( 'City_WindowGlass', unitBox, glassMat, 'glass', buildingsGroup, cx - halfW - 0.01, winY, cz, winDepth, winH, ribbonD, 0, false, ctx.receiveShadow );

			// Subtle floor slab spandrel trim or golden solar sunshade louver
			const trimH = styleKey === 'SOLARPUNK_PLAZA' ? 0.12 : 0.14;
			const spandrelMat = styleKey === 'SOLARPUNK_PLAZA' ? metalMat : trimMat;
			const spandrelRole = styleKey === 'SOLARPUNK_PLAZA' ? 'metal' : 'concrete';
			const spandrelKey = styleKey === 'SOLARPUNK_PLAZA' ? 'City_SolarLouvers' : 'City_BuildingTrims';
			ctx.pushInstance(
				spandrelKey,
				unitBox,
				spandrelMat,
				spandrelRole,
				buildingsGroup,
				cx,
				floorY + actualFloorH - trimH,
				cz,
				coreW + 0.09,
				trimH,
				coreD + 0.09,
				0,
				false,
				ctx.receiveShadow
			);

			// Selective lit studio/office accent window bays
			const baysX = Math.max( 2, Math.floor( ribbonW / 1.45 ) );
			const bayW = ribbonW / baysX;

			for ( let b = 0; b < baysX; b ++ ) {

				if ( rng() < litRatio ) {

					const litIdx = Math.floor( rng() * litMaterials.length );
					const bx = cx - ribbonW * 0.5 + ( b + 0.5 ) * bayW;
					const sideSign = rng() < 0.5 ? 1 : - 1;
					ctx.pushInstance(
						`City_WindowLit_${ litIdx }`,
						unitBox,
						litMaterials[ litIdx ],
						'emissive',
						buildingsGroup,
						bx,
						winY + 0.02,
						cz + sideSign * ( halfD + 0.05 ), // so far before the glass that it does not flicker in wide shots
						bayW * 0.72,
						winH * 0.88,
						0.025,
						0,
						false,
						false
					);

				}

			}

		} else {

			// Individual recessed/framed architectural window grid (CYBER_NOIR & SUNLIT_SUBURB)
			const spacing = styleKey === 'CYBER_NOIR' ? 1.15 : 1.55;
			const colsX = Math.max( 1, Math.floor( ( coreW - 0.5 ) / spacing ) );
			const colsZ = Math.max( 1, Math.floor( ( coreD - 0.5 ) / spacing ) );
			const winW = styleKey === 'CYBER_NOIR' ? 0.68 : 0.76;

			// Front & Back faces (±Z)
			for ( let side = - 1; side <= 1; side += 2 ) {

				const fz = cz + side * ( halfD + 0.014 );

				for ( let c = 0; c < colsX; c ++ ) {

					const u = colsX === 1 ? 0 : ( c / ( colsX - 1 ) ) - 0.5;
					const wx = cx + u * ( coreW - 0.95 );
					const isLit = rng() < litRatio;
					const litIdx = isLit ? Math.floor( rng() * litMaterials.length ) : - 1;
					const wMat = isLit ? litMaterials[ litIdx ] : glassMat;
					const wRole = isLit ? 'emissive' : 'glass';
					const wKey = isLit ? `City_WindowLit_${ litIdx }` : 'City_WindowGlass';

					ctx.pushInstance( wKey, unitBox, wMat, wRole, buildingsGroup, wx, winY, fz, winW, winH, winDepth, 0, false, ! isLit && ctx.receiveShadow );

					if ( styleKey === 'SUNLIT_SUBURB' ) {

						ctx.pushInstance( 'City_BuildingTrims', unitBox, trimMat, 'concrete', buildingsGroup, wx, winY - 0.09, fz + side * 0.02, winW + 0.14, 0.09, 0.08, 0, false, ctx.receiveShadow );

					}

				}

			}

			// East & West faces (±X)
			for ( let side = - 1; side <= 1; side += 2 ) {

				const fx = cx + side * ( halfW + 0.014 );

				for ( let c = 0; c < colsZ; c ++ ) {

					const u = colsZ === 1 ? 0 : ( c / ( colsZ - 1 ) ) - 0.5;
					const wz = cz + u * ( coreD - 0.95 );
					const isLit = rng() < litRatio;
					const litIdx = isLit ? Math.floor( rng() * litMaterials.length ) : - 1;
					const wMat = isLit ? litMaterials[ litIdx ] : glassMat;
					const wRole = isLit ? 'emissive' : 'glass';
					const wKey = isLit ? `City_WindowLit_${ litIdx }` : 'City_WindowGlass';

					ctx.pushInstance( wKey, unitBox, wMat, wRole, buildingsGroup, fx, winY, wz, winDepth, winH, winW, 0, false, ! isLit && ctx.receiveShadow );

					if ( styleKey === 'SUNLIT_SUBURB' ) {

						ctx.pushInstance( 'City_BuildingTrims', unitBox, trimMat, 'concrete', buildingsGroup, fx + side * 0.02, winY - 0.09, wz, 0.08, 0.09, winW + 0.14, 0, false, ctx.receiveShadow );

					}

				}

			}

		}

	}

	// Cyber Noir vertical corner neon accent strips & horizontal crown neon band
	if ( styleKey === 'CYBER_NOIR' && accentMaterials.length > 0 ) {

		const neonIdx = Math.floor( rng() * accentMaterials.length );
		const neonMat = accentMaterials[ neonIdx ];
		const neonKey = `City_NeonAccent_${ neonIdx }`;

		// Top crown horizontal neon trim band
		const bandY = baseY + tierH - 0.24;
		ctx.pushInstance( neonKey, unitBox, neonMat, 'emissive', buildingsGroup, cx, bandY, cz + halfD + 0.03, coreW + 0.06, 0.14, 0.05, 0, false, false );
		ctx.pushInstance( neonKey, unitBox, neonMat, 'emissive', buildingsGroup, cx, bandY, cz - halfD - 0.03, coreW + 0.06, 0.14, 0.05, 0, false, false );
		ctx.pushInstance( neonKey, unitBox, neonMat, 'emissive', buildingsGroup, cx + halfW + 0.03, bandY, cz, 0.05, 0.14, coreD + 0.06, 0, false, false );
		ctx.pushInstance( neonKey, unitBox, neonMat, 'emissive', buildingsGroup, cx - halfW - 0.03, bandY, cz, 0.05, 0.14, coreD + 0.06, 0, false, false );

		// Tall tower corner vertical neon fins
		if ( tierH >= 12.0 && rng() < 0.72 ) {

			const stripH = tierH * 0.78;
			const stripY = baseY + tierH * 0.14;
			const cornerNeonIdx = ( neonIdx + ( rng() < 0.4 ? 1 : 0 ) ) % accentMaterials.length;
			const cornerMat = accentMaterials[ cornerNeonIdx ];
			const cornerKey = `City_NeonAccent_${ cornerNeonIdx }`;

			for ( const sx of [ - 1, 1 ] ) {

				for ( const sz of [ - 1, 1 ] ) {

					ctx.pushInstance(
						cornerKey,
						unitBox,
						cornerMat,
						'emissive',
						buildingsGroup,
						cx + sx * ( halfW + 0.025 ),
						stripY,
						cz + sz * ( halfD + 0.025 ),
						0.07,
						stripH,
						0.07,
						0,
						false,
						false
					);

				}

			}

		}

	}

}

/**
 * Builds a single stylized multi-story building inside its allocated sub-lot rectangle,
 * strictly grounded at `y = SIDEWALK_HEIGHT` and strictly contained inside its footprint.
 *
 * @private
 * @param {Object} params - Building builder parameters.
 * @return {Object} Structured building record `{ id, blockIndex, group, position, width, depth, height, stories, hasSetback, bounds }`.
 */
function _buildStylizedBuilding( {
	ctx,
	buildingsGroup,
	sharedGeos,
	sharedMats,
	styleKey,
	bx,
	bz,
	lotIdx,
	lot,
	radialNorm,
	minHeight,
	maxHeight,
	rng
} ) {

	const cfg = ctx.styleConfig;
	const { unitBox, unitCylinder, unitGable, unitFoliage } = sharedGeos;
	const { primaryMats, trimMat, roofMat, glassMat, metalMat, foliageMats, litMaterials, accentMaterials } = sharedMats;

	// Height falls off gently from downtown core toward outer blocks, strictly clamped to [minHeight, maxHeight]
	const coreWeight = 1.0 - radialNorm * 0.65;
	const heightT = Math.max( 0.0, Math.min( 1.0, coreWeight * ( 0.42 + rng() * 0.68 ) ) );
	const rawHeight = minHeight + heightT * ( maxHeight - minHeight );
	const targetHeight = Math.max( minHeight, Math.min( maxHeight, rawHeight ) );

	const baseMat = primaryMats[ Math.floor( rng() * primaryMats.length ) ];
	const bGroup = new Group();
	const id = `building_${ bx }_${ bz }_${ lotIdx }`;
	bGroup.name = `City_Building_${ bx }_${ bz }_${ lotIdx }`;
	buildingsGroup.add( bGroup );

	// Reserve 0.12m facade relief margin so windows/ledges/neon never breach [cx ± lot.width/2]
	const maxCoreW = Math.max( 1.2, lot.width - 0.12 );
	const maxCoreD = Math.max( 1.2, lot.depth - 0.12 );

	const isCurvedEcoTower = styleKey === 'SOLARPUNK_PLAZA' &&
		Math.min( maxCoreW, maxCoreD ) >= 3.2 &&
		rng() < 0.52;

	const hasSetback = targetHeight >= cfg.setbackThreshold && Math.min( maxCoreW, maxCoreD ) >= 3.0;
	let currentY = SIDEWALK_HEIGHT;
	let topW = maxCoreW;
	let topD = maxCoreD;

	if ( isCurvedEcoTower ) {

		// Curved cylindrical stepped Solarpunk eco-tower with golden solar rings & terraced gardens
		const baseDiam = Math.min( maxCoreW, maxCoreD );
		const tier1H = hasSetback ? targetHeight * ( 0.58 + rng() * 0.12 ) : targetHeight;

		const shaft1 = ctx.makeMesh( unitCylinder, baseMat, `${ id }_CurvedBase`, 'concrete' );
		shaft1.position.set( lot.x, currentY, lot.z );
		shaft1.scale.set( baseDiam, tier1H, baseDiam );
		bGroup.add( shaft1 );

		// Alternating glass window rings & golden solar louver bands
		const stories1 = Math.max( 2, Math.floor( tier1H / cfg.floorHeight ) );
		const floorH1 = tier1H / stories1;

		for ( let s = 0; s < stories1; s ++ ) {

			const fy = currentY + s * floorH1;
			ctx.pushInstance(
				'City_CurvedGlassBands',
				unitCylinder,
				glassMat,
				'glass',
				buildingsGroup,
				lot.x,
				fy + floorH1 * 0.24,
				lot.z,
				baseDiam + 0.04,
				floorH1 * 0.48,
				baseDiam + 0.04,
				0,
				false,
				ctx.receiveShadow
			);
			ctx.pushInstance(
				'City_CurvedSolarRings',
				unitCylinder,
				metalMat,
				'metal',
				buildingsGroup,
				lot.x,
				fy + floorH1 * 0.74,
				lot.z,
				baseDiam + 0.10,
				0.10,
				baseDiam + 0.10,
				0,
				false,
				ctx.receiveShadow
			);

		}

		currentY += tier1H;
		topW = baseDiam;
		topD = baseDiam;

		if ( hasSetback ) {

			// Lush circular garden terrace on setback shelf
			const terraceFoliageCount = 6;
			const terraceR = baseDiam * 0.41;

			for ( let f = 0; f < terraceFoliageCount; f ++ ) {

				const ang = ( f / terraceFoliageCount ) * Math.PI * 2 + rng() * 0.35;
				const fIdx = f % foliageMats.length;
				const bushSize = 0.55 + rng() * 0.35;
				ctx.pushInstance(
					`City_RooftopFoliage_${ fIdx }`,
					unitFoliage,
					foliageMats[ fIdx ],
					'foliage',
					buildingsGroup,
					lot.x + Math.cos( ang ) * terraceR,
					currentY + bushSize * 0.36,
					lot.z + Math.sin( ang ) * terraceR,
					bushSize,
					bushSize * 0.76,
					bushSize,
					rng() * Math.PI * 2,
					ctx.castShadow,
					ctx.receiveShadow
				);

			}

			const upperDiam = baseDiam * ( 0.66 + rng() * 0.08 );
			const tier2H = Math.max( 3.2, targetHeight - tier1H );
			const shaft2 = ctx.makeMesh( unitCylinder, baseMat, `${ id }_CurvedCrown`, 'concrete' );
			shaft2.position.set( lot.x, currentY, lot.z );
			shaft2.scale.set( upperDiam, tier2H, upperDiam );
			bGroup.add( shaft2 );

			const stories2 = Math.max( 1, Math.floor( tier2H / cfg.floorHeight ) );
			const floorH2 = tier2H / stories2;

			for ( let s = 0; s < stories2; s ++ ) {

				const fy = currentY + s * floorH2;
				ctx.pushInstance(
					'City_CurvedGlassBands',
					unitCylinder,
					glassMat,
					'glass',
					buildingsGroup,
					lot.x,
					fy + floorH2 * 0.24,
					lot.z,
					upperDiam + 0.04,
					floorH2 * 0.48,
					upperDiam + 0.04,
					0,
					false,
					ctx.receiveShadow
				);
				ctx.pushInstance(
					'City_CurvedSolarRings',
					unitCylinder,
					metalMat,
					'metal',
					buildingsGroup,
					lot.x,
					fy + floorH2 * 0.74,
					lot.z,
					upperDiam + 0.09,
					0.10,
					upperDiam + 0.09,
					0,
					false,
					ctx.receiveShadow
				);

			}

			currentY += tier2H;
			topW = upperDiam;
			topD = upperDiam;

		}

		// Circular rooftop eco-garden soil bed & lush foliage cluster + golden solar halo
		ctx.pushInstance(
			'City_RoofSoilCyl',
			unitCylinder,
			roofMat,
			'concrete',
			buildingsGroup,
			lot.x,
			currentY,
			lot.z,
			topW * 0.88,
			0.24,
			topD * 0.88,
			0,
			false,
			ctx.receiveShadow
		);
		ctx.pushInstance(
			'City_SolarHaloEmissive',
			unitCylinder,
			accentMaterials[ 0 ],
			'emissive',
			buildingsGroup,
			lot.x,
			currentY + 0.16,
			lot.z,
			topW * 0.96,
			0.12,
			topD * 0.96,
			0,
			false,
			false
		);

		const crownShrubs = 4 + Math.floor( rng() * 3 );

		for ( let k = 0; k < crownShrubs; k ++ ) {

			const a = ( k / crownShrubs ) * Math.PI * 2 + rng() * 0.4;
			const rad = topW * ( 0.12 + rng() * 0.22 );
			const s = 0.65 + rng() * 0.48;
			const fIdx = k % foliageMats.length;
			ctx.pushInstance(
				`City_RooftopFoliage_${ fIdx }`,
				unitFoliage,
				foliageMats[ fIdx ],
				'foliage',
				buildingsGroup,
				lot.x + Math.cos( a ) * rad,
				currentY + 0.22 + s * 0.35,
				lot.z + Math.sin( a ) * rad,
				s,
				s * 0.82,
				s,
				rng() * Math.PI * 2,
				ctx.castShadow,
				ctx.receiveShadow
			);

		}

	} else {

		// Rectangular architectural massing (with optional stepped setback tier)
		const usePitchedRoof = styleKey === 'SUNLIT_SUBURB' && rng() < 0.78;
		const parapetH = 0.42;
		const roofReserve = usePitchedRoof
			? Math.min( 2.4, Math.min( maxCoreW, maxCoreD ) * 0.36, Math.max( 0.8, targetHeight * 0.25 ) )
			: parapetH;
		const mainBodyH = Math.max( 2.4, targetHeight - roofReserve );

		const tier1H = hasSetback ? mainBodyH * ( 0.62 + rng() * 0.10 ) : mainBodyH;

		const tier1 = ctx.makeMesh( unitBox, baseMat, `${ id }_Tier1`, 'concrete' );
		tier1.position.set( lot.x, currentY, lot.z );
		tier1.scale.set( maxCoreW, tier1H, maxCoreD );
		bGroup.add( tier1 );

		_emitRectTierFacade( {
			ctx,
			buildingsGroup,
			unitBox,
			styleKey,
			cx: lot.x,
			cz: lot.z,
			baseY: currentY,
			tierH: tier1H,
			coreW: maxCoreW,
			coreD: maxCoreD,
			floorHeight: cfg.floorHeight,
			isGroundTier: true,
			glassMat,
			trimMat,
			metalMat,
			litMaterials,
			accentMaterials,
			rng
		} );

		currentY += tier1H;

		if ( hasSetback ) {

			const shrink = 0.72 + rng() * 0.10;
			topW = Math.max( 1.4, maxCoreW * shrink );
			topD = Math.max( 1.4, maxCoreD * shrink );
			const tier2H = Math.max( 2.0, mainBodyH - tier1H );

			// Parapet rim along tier 1 setback terrace
			ctx.pushInstance(
				'City_BuildingTrims',
				unitBox,
				trimMat,
				'concrete',
				buildingsGroup,
				lot.x,
				currentY,
				lot.z,
				maxCoreW + 0.06,
				0.26,
				maxCoreD + 0.06,
				0,
				ctx.castShadow,
				ctx.receiveShadow
			);

			// Solarpunk terraced planters along setback rim
			if ( styleKey === 'SOLARPUNK_PLAZA' ) {

				const edgeOffX = ( maxCoreW + topW ) * 0.25;
				const edgeOffZ = ( maxCoreD + topD ) * 0.25;
				const corners = [
					[ lot.x + edgeOffX, lot.z + edgeOffZ ],
					[ lot.x - edgeOffX, lot.z + edgeOffZ ],
					[ lot.x + edgeOffX, lot.z - edgeOffZ ],
					[ lot.x - edgeOffX, lot.z - edgeOffZ ]
				];

				for ( let c = 0; c < corners.length; c ++ ) {

					const fIdx = c % foliageMats.length;
					const bs = 0.55 + rng() * 0.30;
					ctx.pushInstance(
						`City_RooftopFoliage_${ fIdx }`,
						unitFoliage,
						foliageMats[ fIdx ],
						'foliage',
						buildingsGroup,
						corners[ c ][ 0 ],
						currentY + 0.24 + bs * 0.34,
						corners[ c ][ 1 ],
						bs,
						bs * 0.78,
						bs,
						rng() * Math.PI * 2,
						ctx.castShadow,
						ctx.receiveShadow
					);

				}

			}

			const tier2 = ctx.makeMesh( unitBox, baseMat, `${ id }_Tier2`, 'concrete' );
			tier2.position.set( lot.x, currentY, lot.z );
			tier2.scale.set( topW, tier2H, topD );
			bGroup.add( tier2 );

			_emitRectTierFacade( {
				ctx,
				buildingsGroup,
				unitBox,
				styleKey,
				cx: lot.x,
				cz: lot.z,
				baseY: currentY,
				tierH: tier2H,
				coreW: topW,
				coreD: topD,
				floorHeight: cfg.floorHeight,
				isGroundTier: false,
				glassMat,
				trimMat,
				metalMat,
				litMaterials,
				accentMaterials,
				rng
			} );

			currentY += tier2H;

		}

		// Style-specific roof treatments
		if ( usePitchedRoof ) {

			// SUNLIT_SUBURB pitched terracotta gable roof + chimney
			const ridgeAlongX = topW >= topD;
			const roofMesh = ctx.makeMesh( unitGable, roofMat, `${ id }_PitchedRoof`, 'concrete' );
			roofMesh.position.set( lot.x, currentY, lot.z );

			if ( ridgeAlongX ) {

				roofMesh.scale.set( topW + 0.08, roofReserve, topD + 0.08 );

			} else {

				roofMesh.rotation.y = Math.PI * 0.5;
				roofMesh.scale.set( topD + 0.08, roofReserve, topW + 0.08 );

			}

			bGroup.add( roofMesh );

			// Small brick/concrete chimney tucked onto one slope
			if ( rng() < 0.75 ) {

				const chimX = lot.x + ( rng() < 0.5 ? - 1 : 1 ) * topW * 0.22;
				const chimZ = lot.z + ( rng() < 0.5 ? - 1 : 1 ) * topD * 0.16;
				ctx.pushInstance(
					'City_BuildingTrims',
					unitBox,
					trimMat,
					'concrete',
					buildingsGroup,
					chimX,
					currentY + roofReserve * 0.35,
					chimZ,
					0.46,
					roofReserve * 0.85,
					0.46,
					0,
					ctx.castShadow,
					ctx.receiveShadow
				);

			}

			currentY += roofReserve;

		} else {

			// Crisp parapet rim enclosing roof deck (4 perimeter coping bars)
			const parapetT = 0.22;
			ctx.pushInstance( 'City_BuildingTrims', unitBox, trimMat, 'concrete', buildingsGroup, lot.x, currentY, lot.z + topD * 0.5 - parapetT * 0.5, topW, parapetH, parapetT, 0, ctx.castShadow, ctx.receiveShadow );
			ctx.pushInstance( 'City_BuildingTrims', unitBox, trimMat, 'concrete', buildingsGroup, lot.x, currentY, lot.z - topD * 0.5 + parapetT * 0.5, topW, parapetH, parapetT, 0, ctx.castShadow, ctx.receiveShadow );
			ctx.pushInstance( 'City_BuildingTrims', unitBox, trimMat, 'concrete', buildingsGroup, lot.x + topW * 0.5 - parapetT * 0.5, currentY, lot.z, parapetT, parapetH, Math.max( 0.2, topD - parapetT * 2 ), 0, ctx.castShadow, ctx.receiveShadow );
			ctx.pushInstance( 'City_BuildingTrims', unitBox, trimMat, 'concrete', buildingsGroup, lot.x - topW * 0.5 + parapetT * 0.5, currentY, lot.z, parapetT, parapetH, Math.max( 0.2, topD - parapetT * 2 ), 0, ctx.castShadow, ctx.receiveShadow );

			// Recessed roof deck slab
			ctx.pushInstance( 'City_RoofDecks', unitBox, roofMat, 'concrete', buildingsGroup, lot.x, currentY, lot.z, Math.max( 0.4, topW - parapetT * 2 ), 0.10, Math.max( 0.4, topD - parapetT * 2 ), 0, false, ctx.receiveShadow );

			if ( styleKey === 'SOLARPUNK_PLAZA' ) {

				// Rooftop garden greenery beds
				const bushCount = 3 + Math.floor( rng() * 4 );

				for ( let k = 0; k < bushCount; k ++ ) {

					const fx = lot.x + ( rng() - 0.5 ) * Math.max( 0.4, topW - 1.2 );
					const fz = lot.z + ( rng() - 0.5 ) * Math.max( 0.4, topD - 1.2 );
					const bs = 0.62 + rng() * 0.48;
					const fIdx = k % foliageMats.length;
					ctx.pushInstance(
						`City_RooftopFoliage_${ fIdx }`,
						unitFoliage,
						foliageMats[ fIdx ],
						'foliage',
						buildingsGroup,
						fx,
						currentY + 0.12 + bs * 0.34,
						fz,
						bs,
						bs * 0.78,
						bs,
						rng() * Math.PI * 2,
						ctx.castShadow,
						ctx.receiveShadow
					);

				}

			} else {

				// Rooftop HVAC / AC units & mechanical housing
				const acCount = topW * topD > 16 ? 2 : 1;

				for ( let a = 0; a < acCount; a ++ ) {

					const acW = Math.min( 1.25, topW * 0.28 );
					const acD = Math.min( 1.05, topD * 0.26 );
					const acH = 0.65 + rng() * 0.45;
					const ax = lot.x + ( a === 0 ? - 0.22 : 0.22 ) * ( topW - acW - 0.5 );
					const az = lot.z + ( rng() - 0.5 ) * Math.max( 0.1, topD - acD - 0.8 );
					ctx.pushInstance( 'City_RooftopMetal', unitBox, metalMat, 'metal', buildingsGroup, ax, currentY + 0.10, az, acW, acH, acD, 0, ctx.castShadow, ctx.receiveShadow );

				}

			}

			// Cyber Noir skyline spires & antennas
			if ( styleKey === 'CYBER_NOIR' && ( hasSetback || rng() < 0.45 ) ) {

				const spireH = 2.6 + rng() * 4.4;
				const spireX = lot.x + ( rng() - 0.5 ) * topW * 0.22;
				const spireZ = lot.z + ( rng() - 0.5 ) * topD * 0.22;
				ctx.pushInstance( 'City_Antennas', unitCylinder, metalMat, 'metal', buildingsGroup, spireX, currentY + 0.10, spireZ, 0.16, spireH, 0.16, 0, ctx.castShadow, false );

				const beaconIdx = Math.floor( rng() * accentMaterials.length );
				ctx.pushInstance(
					`City_NeonAccent_${ beaconIdx }`,
					unitCylinder,
					accentMaterials[ beaconIdx ],
					'emissive',
					buildingsGroup,
					spireX,
					currentY + 0.10 + spireH,
					spireZ,
					0.24,
					0.36,
					0.24,
					0,
					false,
					false
				);

			} else if ( styleKey === 'DOWNTOWN_EXPLAINER' && hasSetback && rng() < 0.55 ) {

				// Subtle rooftop communication antenna mast
				const mastH = 1.8 + rng() * 2.0;
				ctx.pushInstance( 'City_Antennas', unitCylinder, metalMat, 'metal', buildingsGroup, lot.x + topW * 0.2, currentY + 0.10, lot.z - topD * 0.2, 0.08, mastH, 0.08, 0, false, false );

			}

			currentY += parapetH;

		}

	}

	const actualHeight = currentY - SIDEWALK_HEIGHT;
	const stories = Math.max( 1, Math.round( actualHeight / cfg.floorHeight ) );
	const halfW = lot.width * 0.5;
	const halfD = lot.depth * 0.5;
	const bounds = new Box3(
		new Vector3( lot.x - halfW, SIDEWALK_HEIGHT, lot.z - halfD ),
		new Vector3( lot.x + halfW, SIDEWALK_HEIGHT + actualHeight, lot.z + halfD )
	);

	return {
		id,
		blockIndex: { x: bx, z: bz },
		group: bGroup,
		position: new Vector3( lot.x, SIDEWALK_HEIGHT, lot.z ),
		width: lot.width,
		depth: lot.depth,
		height: actualHeight,
		stories,
		hasSetback,
		bounds
	};

}

/**
 * Dresses all four sidewalk edges of a city block with strictly grounded (`y = SIDEWALK_HEIGHT`)
 * `buildStreetLamp`, `buildStylizedTree`, manicured plaza planters, and optional utility crates,
 * guaranteed clear of roads and building lots.
 *
 * @private
 * @param {Object} params - Sidewalk dressing parameters.
 */
function _dressBlockSidewalks( {
	ctx,
	propsGroup,
	sidewalksGroup,
	sharedGeos,
	sharedMats,
	block,
	propDensity,
	rng
} ) {

	if ( propDensity <= 0 ) return;

	const cfg = ctx.styleConfig;
	const halfBlock = block.size * 0.5;
	const sidewalkW = block.sidewalkWidth;
	const cx = block.center.x;
	const cz = block.center.z;

	const curbInset = Math.min( 0.52, sidewalkW * 0.34 );
	const treeInset = sidewalkW * 0.52;
	const lampDist = halfBlock - curbInset;
	const treeDist = halfBlock - treeInset;

	const lampScale = Math.min( 0.92, Math.max( 0.62, sidewalkW / 2.0 ) );
	const baseTreeScale = Math.min( 0.58, Math.max( 0.34, sidewalkW * 0.29 ) );

	// Shared material override maps passed into StudioPropKit props so caller overrides & style palette apply
	const lampMaterials = {
		concrete: sharedMats.sidewalkMat,
		metal: sharedMats.metalMat,
		glass: sharedMats.glassMat,
		emissive: sharedMats.lampEmissiveMat
	};

	const treeMaterials = {
		foliage: sharedMats.foliageMats[ 0 ]
	};
	if ( ctx.overrides.wood ) treeMaterials.wood = ctx.overrides.wood;

	// Edge definitions: tangent axis + outward road normal + lamp rotation so swan-neck faces the road
	const edges = [
		{ id: 'S', dirX: 1, dirZ: 0, normX: 0, normZ: 1, lampRotY: - Math.PI * 0.5 },
		{ id: 'N', dirX: 1, dirZ: 0, normX: 0, normZ: - 1, lampRotY: Math.PI * 0.5 },
		{ id: 'E', dirX: 0, dirZ: 1, normX: 1, normZ: 0, lampRotY: 0 },
		{ id: 'W', dirX: 0, dirZ: 1, normX: - 1, normZ: 0, lampRotY: Math.PI }
	];

	const cornerKeepout = Math.max( 2.0, sidewalkW + 0.5 );
	const usableSpan = block.size - cornerKeepout * 2;
	const slotsPerEdge = usableSpan >= 5.0 ? Math.min( 4, Math.max( 2, Math.floor( usableSpan / 3.8 ) + 1 ) ) : 1;

	const placedPositions = [];

	for ( let e = 0; e < edges.length; e ++ ) {

		const edge = edges[ e ];

		for ( let s = 0; s < slotsPerEdge; s ++ ) {

			if ( rng() > propDensity ) continue;

			const u = slotsPerEdge === 1 ? 0 : ( s / ( slotsPerEdge - 1 ) ) - 0.5;
			const along = u * usableSpan;
			const propSeed = Math.max( 1, Math.floor( rng() * 1000000 ) );

			// Alternate lamp vs tree guided by style treeRatio, guaranteeing street lighting presence
			const pickTree = ( s === 0 && e % 2 === 0 )
				? ( rng() < cfg.treeRatio * 0.5 )
				: ( rng() < cfg.treeRatio );

			if ( pickTree && sidewalkW >= 1.15 ) {

				const px = cx + edge.dirX * along + edge.normX * treeDist;
				const pz = cz + edge.dirZ * along + edge.normZ * treeDist;
				const tScale = baseTreeScale * ( 0.90 + rng() * 0.20 );
				const foliageMat = sharedMats.foliageMats[ Math.floor( rng() * sharedMats.foliageMats.length ) ];

				const tree = buildStylizedTree( {
					scale: tScale,
					seed: propSeed,
					castShadow: ctx.castShadow,
					receiveShadow: ctx.receiveShadow,
					materials: Object.assign( {}, treeMaterials, { foliage: foliageMat } ),
					name: `City_Tree_${ block.gridX }_${ block.gridZ }_${ edge.id }_${ s }`
				} );
				tree.position.set( px, SIDEWALK_HEIGHT, pz );
				tree.rotation.y = rng() * Math.PI * 2;
				tree.userData.cityPropType = 'stylizedTree';
				propsGroup.add( tree );
				ctx.props.push( tree );
				placedPositions.push( { x: px, z: pz } );

			} else {

				const px = cx + edge.dirX * along + edge.normX * lampDist;
				const pz = cz + edge.dirZ * along + edge.normZ * lampDist;

				// All lamps of a city look the same, so they share the geometries of the first one
				const lamp = ctx.lamp ? ctx.lamp.clone() : buildStreetLamp( {
					scale: lampScale,
					castShadow: ctx.castShadow,
					receiveShadow: ctx.receiveShadow,
					materials: lampMaterials
				} );
				if ( ! ctx.lamp ) ctx.lamp = lamp;
				lamp.name = `City_Lamp_${ block.gridX }_${ block.gridZ }_${ edge.id }_${ s }`;
				lamp.userData.seed = propSeed;
				lamp.position.set( px, SIDEWALK_HEIGHT, pz );
				lamp.rotation.y = edge.lampRotY;
				lamp.userData.cityPropType = 'streetLamp';
				propsGroup.add( lamp );
				ctx.props.push( lamp );
				placedPositions.push( { x: px, z: pz } );

			}

		}

	}

	// Manicured plaza planters on sidewalk corners for explainer / solarpunk / suburb styles
	if ( sidewalkW >= 1.3 && rng() < cfg.planterChance * propDensity ) {

		const planterOff = halfBlock - sidewalkW * 0.56;
		const corners = [
			[ cx - planterOff, cz - planterOff ],
			[ cx + planterOff, cz - planterOff ],
			[ cx - planterOff, cz + planterOff ],
			[ cx + planterOff, cz + planterOff ]
		];

		for ( let c = 0; c < corners.length; c ++ ) {

			if ( rng() > 0.65 ) continue;

			const px = corners[ c ][ 0 ];
			const pz = corners[ c ][ 1 ];
			const pSize = Math.min( 0.82, sidewalkW * 0.44 );

			ctx.pushInstance(
				'City_PlazaPlanters',
				sharedGeos.unitBox,
				sharedMats.trimMat,
				'concrete',
				sidewalksGroup,
				px,
				SIDEWALK_HEIGHT,
				pz,
				pSize,
				0.34,
				pSize,
				0,
				ctx.castShadow,
				ctx.receiveShadow
			);

			const fIdx = c % sharedMats.foliageMats.length;
			ctx.pushInstance(
				`City_PlazaFoliage_${ fIdx }`,
				sharedGeos.unitFoliage,
				sharedMats.foliageMats[ fIdx ],
				'foliage',
				sidewalksGroup,
				px,
				SIDEWALK_HEIGHT + 0.42,
				pz,
				pSize * 0.82,
				0.42,
				pSize * 0.82,
				rng() * Math.PI * 2,
				ctx.castShadow,
				ctx.receiveShadow
			);

		}

	}

	// Optional tucked service-zone utility crates (strictly clear of buildings, roads & lamps)
	if ( cfg.crateChance > 0 && sidewalkW >= 1.35 && rng() < cfg.crateChance * propDensity ) {

		const edge = edges[ Math.floor( rng() * edges.length ) ];
		const along = ( rng() - 0.5 ) * Math.max( 0.5, usableSpan * 0.65 );
		const crateScale = 0.46;
		const crateDist = halfBlock - sidewalkW + 0.26;
		const px = cx + edge.dirX * along + edge.normX * crateDist;
		const pz = cz + edge.dirZ * along + edge.normZ * crateDist;

		let clear = true;

		for ( let i = 0; i < placedPositions.length; i ++ ) {

			const dx = placedPositions[ i ].x - px;
			const dz = placedPositions[ i ].z - pz;
			if ( dx * dx + dz * dz < 1.8 ) {

				clear = false;
				break;

			}

		}

		if ( clear ) {

			const crateMaterials = {};
			if ( ctx.overrides.wood ) crateMaterials.wood = ctx.overrides.wood;
			if ( ctx.overrides.metal ) crateMaterials.metal = ctx.overrides.metal;

			const crate = buildCrate( {
				scale: crateScale,
				seed: Math.max( 1, Math.floor( rng() * 1000000 ) ),
				castShadow: ctx.castShadow,
				receiveShadow: ctx.receiveShadow,
				materials: crateMaterials,
				name: `City_Crate_${ block.gridX }_${ block.gridZ }`
			} );
			crate.position.set( px, SIDEWALK_HEIGHT, pz );
			crate.rotation.y = rng() * Math.PI * 0.5;
			crate.userData.cityPropType = 'crate';
			propsGroup.add( crate );
			ctx.props.push( crate );

		}

	}

}

/**
 * Builds a smooth closed centripetal `CatmullRomCurve3` at `y = 0` running down the exact
 * centerlines of the main boulevard ring with smooth circular corner fillets strictly inside
 * the `roadWidth × roadWidth` intersections (directly compatible with `VehicleRig`).
 *
 * @private
 * @param {Array<number>} roadX - Vertical road centerline X coordinates.
 * @param {Array<number>} roadZ - Horizontal road centerline Z coordinates.
 * @param {number} roadWidth - Road corridor width.
 * @return {{ curve: CatmullRomCurve3, minX: number, maxX: number, minZ: number, maxZ: number }} Loop curve and bounds.
 */
function _buildDrivePath( roadX, roadZ, roadWidth ) {

	// Use inner boulevard ring around downtown core when >= 3×3 blocks; else outer boulevard ring
	const useInnerX = roadX.length >= 4;
	const useInnerZ = roadZ.length >= 4;

	const minX = useInnerX ? roadX[ 1 ] : roadX[ 0 ];
	const maxX = useInnerX ? roadX[ roadX.length - 2 ] : roadX[ roadX.length - 1 ];
	const minZ = useInnerZ ? roadZ[ 1 ] : roadZ[ 0 ];
	const maxZ = useInnerZ ? roadZ[ roadZ.length - 2 ] : roadZ[ roadZ.length - 1 ];

	const lenX = maxX - minX;
	const lenZ = maxZ - minZ;

	// Corner fillet stays well inside the intersection asphalt (r <= 0.30 * roadWidth)
	// with matched chord lengths along straightaways and turns for crisp road-centerline tracking
	const turnR = Math.min( roadWidth * 0.30, lenX * 0.20, lenZ * 0.20 );
	const arcSteps = 3;
	const targetStep = Math.max( 0.8, ( Math.PI * 0.5 * turnR ) / arcSteps );
	const straightStepsX = Math.max( 6, Math.round( ( lenX - 2 * turnR ) / targetStep ) );
	const straightStepsZ = Math.max( 6, Math.round( ( lenZ - 2 * turnR ) / targetStep ) );

	const points = [];

	function pushUnique( x, z ) {

		if ( points.length > 0 ) {

			const prev = points[ points.length - 1 ];
			if ( Math.hypot( prev.x - x, prev.z - z ) < 1e-3 ) return;

		}

		points.push( new Vector3( x, 0, z ) );

	}

	function pushArc( acx, acz, startAngle, endAngle ) {

		for ( let a = 0; a < arcSteps; a ++ ) {

			const theta = startAngle + ( a / arcSteps ) * ( endAngle - startAngle );
			pushUnique( acx + Math.cos( theta ) * turnR, acz + Math.sin( theta ) * turnR );

		}

	}

	// 1. North straight (W -> E along z = minZ)
	for ( let k = 0; k < straightStepsX; k ++ ) {

		const t = k / straightStepsX;
		pushUnique( ( minX + turnR ) + t * ( lenX - 2 * turnR ), minZ );

	}

	// 2. NE intersection fillet (from -PI/2 to 0)
	pushArc( maxX - turnR, minZ + turnR, - Math.PI * 0.5, 0 );

	// 3. East straight (N -> S along x = maxX)
	for ( let k = 0; k < straightStepsZ; k ++ ) {

		const t = k / straightStepsZ;
		pushUnique( maxX, ( minZ + turnR ) + t * ( lenZ - 2 * turnR ) );

	}

	// 4. SE intersection fillet (from 0 to +PI/2)
	pushArc( maxX - turnR, maxZ - turnR, 0, Math.PI * 0.5 );

	// 5. South straight (E -> W along z = maxZ)
	for ( let k = 0; k < straightStepsX; k ++ ) {

		const t = k / straightStepsX;
		pushUnique( ( maxX - turnR ) - t * ( lenX - 2 * turnR ), maxZ );

	}

	// 6. SW intersection fillet (from +PI/2 to +PI)
	pushArc( minX + turnR, maxZ - turnR, Math.PI * 0.5, Math.PI );

	// 7. West straight (S -> N along x = minX)
	for ( let k = 0; k < straightStepsZ; k ++ ) {

		const t = k / straightStepsZ;
		pushUnique( minX, ( maxZ - turnR ) - t * ( lenZ - 2 * turnR ) );

	}

	// 8. NW intersection fillet (from +PI to +3*PI/2)
	pushArc( minX + turnR, minZ + turnR, Math.PI, Math.PI * 1.5 );

	// Guard against duplicate wrap-around point
	if ( points.length > 2 && points[ 0 ].distanceTo( points[ points.length - 1 ] ) < 1e-3 ) {

		points.pop();

	}

	const curve = new CatmullRomCurve3( points, true, 'centripetal', 0.5 );
	return { curve, minX, maxX, minZ, maxZ };

}

/**
 * Builds structured cinema camera anchors (`skylineHero`, `streetLevel`, `rooftopOverlook`,
 * `aerialGrid`) adapted dynamically to the generated city dimensions and hero towers.
 *
 * @private
 * @param {Object} params - Anchor computation parameters.
 * @return {Object} Camera anchors dictionary.
 */
function _buildCameraAnchors( { totalWidth, totalDepth, buildings, loopInfo } ) {

	let tallest = buildings[ 0 ] || null;
	let sumHeight = 0;

	for ( let i = 0; i < buildings.length; i ++ ) {

		const b = buildings[ i ];
		sumHeight += b.height;
		if ( ! tallest || b.height > tallest.height ) tallest = b;

	}

	const maxBuiltH = tallest ? tallest.height : 18.0;
	const avgBuiltH = buildings.length > 0 ? sumHeight / buildings.length : 14.0;

	// Choose an elevated off-center building for rooftopOverlook aiming across the skyline canyon
	let overlookBuilding = tallest;
	let bestScore = - Infinity;

	for ( let i = 0; i < buildings.length; i ++ ) {

		const b = buildings[ i ];
		if ( b === tallest && buildings.length > 1 ) continue;

		const distFromTallest = tallest ? b.position.distanceTo( tallest.position ) : 0;
		const score = b.height + distFromTallest * 0.25;

		if ( score > bestScore ) {

			bestScore = score;
			overlookBuilding = b;

		}

	}

	// 1. Hero 3/4 establishing skyline shot
	const skylineHero = {
		position: new Vector3(
			totalWidth * 0.58,
			Math.max( 10.0, maxBuiltH * 0.48 ),
			totalDepth * 0.58
		),
		target: new Vector3( 0, maxBuiltH * 0.36, 0 ),
		focalLength: 35
	};

	// 2. Unobstructed eye-level canyon shot right down the main boulevard centerline
	const boulevardX = loopInfo.minX;
	const streetLevel = {
		position: new Vector3( boulevardX, 2.1, loopInfo.maxZ + ( totalDepth * 0.5 - loopInfo.maxZ ) * 0.45 ),
		target: new Vector3( boulevardX, Math.min( 6.5, avgBuiltH * 0.42 ), loopInfo.minZ - 4.0 ),
		focalLength: 28
	};

	// 3. Elevated rooftop vantage overlooking the central skyline
	let rooftopPos;
	let rooftopTarget;

	if ( overlookBuilding ) {

		const roofY = SIDEWALK_HEIGHT + overlookBuilding.height + 2.2;
		rooftopPos = new Vector3( overlookBuilding.position.x, roofY, overlookBuilding.position.z );

		if ( tallest && tallest !== overlookBuilding ) {

			rooftopTarget = new Vector3(
				tallest.position.x,
				SIDEWALK_HEIGHT + tallest.height * 0.55,
				tallest.position.z
			);

		} else {

			rooftopTarget = new Vector3(
				overlookBuilding.position.x + 12.0,
				Math.max( 2.0, roofY * 0.45 ),
				overlookBuilding.position.z - 12.0
			);

		}

	} else {

		rooftopPos = new Vector3( totalWidth * 0.25, 16.0, totalDepth * 0.25 );
		rooftopTarget = new Vector3( 0, 6.0, 0 );

	}

	const rooftopOverlook = {
		position: rooftopPos,
		target: rooftopTarget,
		focalLength: 40
	};

	// 4. High-altitude architectural aerial grid overview
	const aerialGrid = {
		position: new Vector3(
			- totalWidth * 0.48,
			Math.max( totalWidth, totalDepth ) * 0.78 + maxBuiltH * 0.35,
			totalDepth * 0.56
		),
		target: new Vector3( 0, maxBuiltH * 0.10, 0 ),
		focalLength: 32
	};

	return {
		skylineHero,
		streetLevel,
		rooftopOverlook,
		aerialGrid
	};

}

/**
 * Counts rendered triangles across a scene subtree, multiplying by `mesh.count` for `InstancedMesh`.
 *
 * @private
 * @param {Object3D} root - Root object to traverse.
 * @return {number} Total triangle count.
 */
function _countGroupTriangles( root ) {

	let total = 0;

	root.traverse( ( obj ) => {

		if ( ! obj.isMesh || ! obj.geometry ) return;

		const geo = obj.geometry;
		let tris = 0;

		if ( geo.index ) {

			tris = geo.index.count / 3;

		} else {

			const pos = geo.getAttribute( 'position' );
			if ( pos ) tris = pos.count / 3;

		}

		const mult = obj.isInstancedMesh ? obj.count : 1;
		total += Math.floor( tris ) * mult;

	} );

	return total;

}

/**
 * Builds a complete, deterministic, zero-asset stylized procedural city district & skyline
 * with grounded asphalt road network, dashed lane markings, crosswalks, raised beveled
 * sidewalks, multi-story archetype buildings, street lamps & trees, closed boulevard
 * `drivePath` (`CatmullRomCurve3`), and cinema `cameraAnchors`.
 *
 * @param {Object} [options={}] - City generation options.
 * @param {string} [options.style='DOWNTOWN_EXPLAINER'] - Style archetype key in {@link CITY_STYLES}.
 * @param {number} [options.blocksX=3] - Number of city blocks along X (`>= 1`).
 * @param {number} [options.blocksZ=3] - Number of city blocks along Z (`>= 1`).
 * @param {number} [options.blockSize=14] - Outer footprint size of each city block (including sidewalks).
 * @param {number} [options.roadWidth=7] - Asphalt road corridor width between blocks & around perimeter.
 * @param {number} [options.sidewalkWidth=1.8] - Raised sidewalk perimeter apron width on each block side.
 * @param {number|string} [options.seed=42] - Deterministic PRNG seed.
 * @param {number} [options.minHeight] - Optional minimum building height override.
 * @param {number} [options.maxHeight] - Optional maximum building height override.
 * @param {number} [options.propDensity=0.7] - Sidewalk prop density in `[ 0, 1 ]`.
 * @param {boolean} [options.castShadow=true] - Shadow caster flag for buildings & props.
 * @param {boolean} [options.receiveShadow=true] - Shadow receiver flag for surfaces, buildings & props.
 * @param {Object} [options.materials] - Optional material overrides keyed by `userData.role` (`asphalt`, `concrete`, `glass`, `emissive`, `metal`, `foliage`, `wood`, `plastic`).
 * @return {Object} Generated city descriptor `{ group, style, seed, bounds, blocks, buildings, roads, drivePath, cameraAnchors, stats, dispose }`.
 */
export function buildProceduralCity( options = {} ) {

	const opts = options || {};
	const styleKey = _resolveStyleKey( opts.style !== undefined ? opts.style : 'DOWNTOWN_EXPLAINER' );
	const styleConfig = CITY_STYLES[ styleKey ];

	const blocksX = Math.max( 1, Math.floor( opts.blocksX !== undefined ? opts.blocksX : 3 ) );
	const blocksZ = Math.max( 1, Math.floor( opts.blocksZ !== undefined ? opts.blocksZ : 3 ) );
	const blockSize = Math.max( 6.0, Number( opts.blockSize !== undefined ? opts.blockSize : 14.0 ) );
	const roadWidth = Math.max( 3.0, Number( opts.roadWidth !== undefined ? opts.roadWidth : 7.0 ) );
	const rawSidewalk = opts.sidewalkWidth !== undefined ? Number( opts.sidewalkWidth ) : 1.8;
	const sidewalkWidth = Math.max( 0.4, Math.min( rawSidewalk, blockSize * 0.25 ) );
	const seed = opts.seed !== undefined ? opts.seed : 42;
	const propDensity = Math.max( 0.0, Math.min( 1.0, opts.propDensity !== undefined ? Number( opts.propDensity ) : 0.7 ) );
	const castShadow = opts.castShadow !== undefined ? Boolean( opts.castShadow ) : true;
	const receiveShadow = opts.receiveShadow !== undefined ? Boolean( opts.receiveShadow ) : true;

	let minHeight = opts.minHeight !== undefined ? Math.max( 3.0, Number( opts.minHeight ) ) : styleConfig.minHeight;
	let maxHeight = opts.maxHeight !== undefined ? Math.max( 3.0, Number( opts.maxHeight ) ) : styleConfig.maxHeight;

	if ( maxHeight < minHeight ) {

		const tmp = minHeight;
		minHeight = maxHeight;
		maxHeight = tmp;

	}

	const rng = Mulberry32( seed );
	const ctx = _createCityContext( styleConfig, {
		castShadow,
		receiveShadow,
		materials: opts.materials
	} );

	// Root & semantic sub-groups
	const group = new Group();
	group.name = `ProceduralCity_${ styleKey }`;
	group.userData.cityStyle = styleKey;
	group.userData.seed = seed;

	const roadsGroup = new Group();
	roadsGroup.name = 'City_Roads';
	const sidewalksGroup = new Group();
	sidewalksGroup.name = 'City_Sidewalks';
	const buildingsGroup = new Group();
	buildingsGroup.name = 'City_Buildings';
	const propsGroup = new Group();
	propsGroup.name = 'City_Props';

	group.add( roadsGroup, sidewalksGroup, buildingsGroup, propsGroup );

	// Shared procedural geometries
	const unitBox = ctx.trackGeo( _createBottomUnitBox() );
	const unitCylinder = ctx.trackGeo( _createBottomUnitCylinder( 20 ) );
	const unitGable = ctx.trackGeo( _createUnitGableRoof() );
	const unitFoliage = ctx.trackGeo( new IcosahedronGeometry( 0.5, 1 ) );
	const sidewalkGeo = ctx.trackGeo(
		_createBeveledSidewalkGeometry(
			blockSize,
			blockSize,
			SIDEWALK_HEIGHT,
			Math.min( 0.85, sidewalkWidth * 0.46 ),
			0.032
		)
	);

	const sharedGeos = { unitBox, unitCylinder, unitGable, unitFoliage };

	// Shared style-calibrated PBR materials
	const pal = styleConfig.palette;
	const asphaltMat = ctx.getMaterial( 'asphalt', 'roadSurface', pal.asphalt );
	const markingMat = ctx.getMaterial( 'concrete', 'roadMarking', pal.marking );
	const sidewalkMat = ctx.getMaterial( 'concrete', 'sidewalk', pal.sidewalk );
	const trimMat = ctx.getMaterial( 'concrete', 'buildingTrim', pal.buildingTrim );
	const roofMat = ctx.getMaterial( 'concrete', 'roofDeck', pal.roof );
	const glassMat = ctx.getMaterial( 'glass', 'architecturalGlass', pal.glass );
	const metalMat = ctx.getMaterial( 'metal', 'architecturalMetal', pal.metal );
	const lampEmissiveMat = ctx.getMaterial( 'emissive', 'streetLamp', pal.lampEmissive );

	const primaryMats = pal.buildingPrimary.map( ( hex, i ) =>
		ctx.getMaterial( 'concrete', `facade_${ i }`, { color: hex, roughness: 0.72, metalness: 0.06 } )
	);
	const foliageMats = pal.foliage.map( ( hex, i ) =>
		ctx.getMaterial( 'foliage', `greenery_${ i }`, { color: hex, roughness: 0.78, metalness: 0.0, flatShading: true } )
	);
	const litMaterials = pal.windowLit.map( ( spec, i ) =>
		ctx.getMaterial( 'emissive', `windowLit_${ i }`, spec )
	);
	const accentMaterials = pal.accentEmissive.map( ( spec, i ) =>
		ctx.getMaterial( 'emissive', `accent_${ i }`, spec )
	);

	const sharedMats = {
		sidewalkMat,
		primaryMats,
		trimMat,
		roofMat,
		glassMat,
		metalMat,
		foliageMats,
		litMaterials,
		accentMaterials,
		lampEmissiveMat
	};

	// Exact city grid layout coordinates centered on ( 0, 0, 0 )
	const cellPitch = blockSize + roadWidth;
	const totalWidth = blocksX * cellPitch + roadWidth;
	const totalDepth = blocksZ * cellPitch + roadWidth;
	const originX = - totalWidth * 0.5;
	const originZ = - totalDepth * 0.5;

	const roadX = [];

	for ( let ix = 0; ix <= blocksX; ix ++ ) {

		roadX.push( originX + roadWidth * 0.5 + ix * cellPitch );

	}

	const roadZ = [];

	for ( let iz = 0; iz <= blocksZ; iz ++ ) {

		roadZ.push( originZ + roadWidth * 0.5 + iz * cellPitch );

	}

	// 1. Grounded asphalt slab with top surface at exact y = 0.0 (bottom at y = -0.02)
	const asphaltGeo = new BoxGeometry( totalWidth, ASPHALT_THICKNESS, totalDepth );
	const asphaltMesh = ctx.makeMesh( asphaltGeo, asphaltMat, 'City_RoadAsphalt', 'asphalt', false, receiveShadow );
	asphaltMesh.position.set( 0, - ASPHALT_THICKNESS * 0.5, 0 );
	roadsGroup.add( asphaltMesh );

	// 2. Road corridor records, dashed center lane markings & intersection crosswalks
	const roads = [];
	const dashLen = 1.65;
	const dashGap = 1.45;
	const dashWidth = 0.16;
	const dashInset = 1.35;

	for ( let ix = 0; ix <= blocksX; ix ++ ) {

		const rx = roadX[ ix ];
		roads.push( {
			id: `road_z_${ ix }`,
			axis: 'z',
			index: ix,
			centerline: rx,
			width: roadWidth,
			length: totalDepth,
			start: new Vector3( rx, 0, originZ ),
			end: new Vector3( rx, 0, originZ + totalDepth ),
			bounds: new Box3(
				new Vector3( rx - roadWidth * 0.5, - ASPHALT_THICKNESS, originZ ),
				new Vector3( rx + roadWidth * 0.5, 0, originZ + totalDepth )
			)
		} );

		// Dashed centerline along each vertical block span
		for ( let bz = 0; bz < blocksZ; bz ++ ) {

			const zStart = roadZ[ bz ] + roadWidth * 0.5 + dashInset;
			const zEnd = roadZ[ bz + 1 ] - roadWidth * 0.5 - dashInset;
			const span = zEnd - zStart;
			if ( span < dashLen ) continue;

			const count = Math.max( 1, Math.floor( ( span + dashGap ) / ( dashLen + dashGap ) ) );
			const step = count > 1 ? ( span - dashLen ) / ( count - 1 ) : 0;

			for ( let d = 0; d < count; d ++ ) {

				const dz = count === 1 ? ( zStart + zEnd ) * 0.5 : zStart + dashLen * 0.5 + d * step;
				ctx.pushInstance( 'City_RoadLaneMarkings', unitBox, markingMat, 'concrete', roadsGroup, rx, 0, dz, dashWidth, MARKING_HEIGHT, dashLen, 0, false, receiveShadow );

			}

		}

	}

	for ( let iz = 0; iz <= blocksZ; iz ++ ) {

		const rz = roadZ[ iz ];
		roads.push( {
			id: `road_x_${ iz }`,
			axis: 'x',
			index: iz,
			centerline: rz,
			width: roadWidth,
			length: totalWidth,
			start: new Vector3( originX, 0, rz ),
			end: new Vector3( originX + totalWidth, 0, rz ),
			bounds: new Box3(
				new Vector3( originX, - ASPHALT_THICKNESS, rz - roadWidth * 0.5 ),
				new Vector3( originX + totalWidth, 0, rz + roadWidth * 0.5 )
			)
		} );

		// Dashed centerline along each horizontal block span
		for ( let bx = 0; bx < blocksX; bx ++ ) {

			const xStart = roadX[ bx ] + roadWidth * 0.5 + dashInset;
			const xEnd = roadX[ bx + 1 ] - roadWidth * 0.5 - dashInset;
			const span = xEnd - xStart;
			if ( span < dashLen ) continue;

			const count = Math.max( 1, Math.floor( ( span + dashGap ) / ( dashLen + dashGap ) ) );
			const step = count > 1 ? ( span - dashLen ) / ( count - 1 ) : 0;

			for ( let d = 0; d < count; d ++ ) {

				const dx = count === 1 ? ( xStart + xEnd ) * 0.5 : xStart + dashLen * 0.5 + d * step;
				ctx.pushInstance( 'City_RoadLaneMarkings', unitBox, markingMat, 'concrete', roadsGroup, dx, 0, rz, dashLen, MARKING_HEIGHT, dashWidth, 0, false, receiveShadow );

			}

		}

	}

	// Zebra crosswalk stripes on entering arms of every intersection
	const stripeLen = 0.92;
	const stripeW = 0.34;
	const crosswalkOffset = roadWidth * 0.5 + 0.56;
	const usableCrossW = Math.max( 1.2, roadWidth - 1.2 );
	const stripeCount = Math.max( 3, Math.floor( usableCrossW / 0.85 ) );

	for ( let ix = 0; ix <= blocksX; ix ++ ) {

		for ( let iz = 0; iz <= blocksZ; iz ++ ) {

			const cxInt = roadX[ ix ];
			const czInt = roadZ[ iz ];

			// North & South crosswalk bars (crossing vertical road)
			for ( const zDir of [ - 1, 1 ] ) {

				if ( ( zDir < 0 && iz === 0 ) || ( zDir > 0 && iz === blocksZ ) ) continue;

				const barZ = czInt + zDir * crosswalkOffset;

				for ( let s = 0; s < stripeCount; s ++ ) {

					const u = stripeCount === 1 ? 0 : ( s / ( stripeCount - 1 ) ) - 0.5;
					const barX = cxInt + u * ( usableCrossW - stripeW );
					ctx.pushInstance( 'City_Crosswalks', unitBox, markingMat, 'concrete', roadsGroup, barX, 0, barZ, stripeW, MARKING_HEIGHT, stripeLen, 0, false, receiveShadow );

				}

			}

			// West & East crosswalk bars (crossing horizontal road)
			for ( const xDir of [ - 1, 1 ] ) {

				if ( ( xDir < 0 && ix === 0 ) || ( xDir > 0 && ix === blocksX ) ) continue;

				const barX = cxInt + xDir * crosswalkOffset;

				for ( let s = 0; s < stripeCount; s ++ ) {

					const u = stripeCount === 1 ? 0 : ( s / ( stripeCount - 1 ) ) - 0.5;
					const barZ = czInt + u * ( usableCrossW - stripeW );
					ctx.pushInstance( 'City_Crosswalks', unitBox, markingMat, 'concrete', roadsGroup, barX, 0, barZ, stripeLen, MARKING_HEIGHT, stripeW, 0, false, receiveShadow );

				}

			}

		}

	}

	// 3. City blocks: raised beveled sidewalks, non-overlapping buildings, and sidewalk props
	const blocks = [];
	const buildings = [];
	const lotMargin = 0.30;
	const lotSize = Math.max( 2.0, blockSize - sidewalkWidth * 2.0 - lotMargin * 2.0 );
	const maxBlockDist = Math.max( 1.0, Math.hypot( ( blocksX - 1 ) * cellPitch * 0.5, ( blocksZ - 1 ) * cellPitch * 0.5 ) );

	for ( let bx = 0; bx < blocksX; bx ++ ) {

		for ( let bz = 0; bz < blocksZ; bz ++ ) {

			const cx = originX + roadWidth + blockSize * 0.5 + bx * cellPitch;
			const cz = originZ + roadWidth + blockSize * 0.5 + bz * cellPitch;
			const halfB = blockSize * 0.5;
			const halfLot = lotSize * 0.5;

			// Raised beveled sidewalk slab (`y = 0 .. 0.16`)
			const sidewalkMesh = ctx.makeMesh(
				sidewalkGeo,
				sidewalkMat,
				`City_Sidewalk_${ bx }_${ bz }`,
				'concrete',
				castShadow,
				receiveShadow
			);
			sidewalkMesh.position.set( cx, 0, cz );
			sidewalksGroup.add( sidewalkMesh );

			const distFromCenter = Math.hypot( cx, cz );
			const radialNorm = Math.min( 1.0, distFromCenter / maxBlockDist );
			const isCore = blocksX >= 3 && blocksZ >= 3
				? ( bx > 0 && bx < blocksX - 1 && bz > 0 && bz < blocksZ - 1 )
				: ( radialNorm < 0.45 );

			const blockRecord = {
				id: `block_${ bx }_${ bz }`,
				gridX: bx,
				gridZ: bz,
				center: new Vector3( cx, 0, cz ),
				size: blockSize,
				sidewalkWidth,
				sidewalkTopY: SIDEWALK_HEIGHT,
				bounds: new Box3(
					new Vector3( cx - halfB, 0, cz - halfB ),
					new Vector3( cx + halfB, SIDEWALK_HEIGHT, cz + halfB )
				),
				lotBounds: new Box3(
					new Vector3( cx - halfLot, SIDEWALK_HEIGHT, cz - halfLot ),
					new Vector3( cx + halfLot, SIDEWALK_HEIGHT, cz + halfLot )
				),
				buildingIds: []
			};

			// Subdivide interior lot and construct multi-story buildings
			const lots = _subdivideBlockLot( cx, cz, lotSize, styleKey, isCore, rng );

			for ( let l = 0; l < lots.length; l ++ ) {

				const bRec = _buildStylizedBuilding( {
					ctx,
					buildingsGroup,
					sharedGeos,
					sharedMats,
					styleKey,
					bx,
					bz,
					lotIdx: l,
					lot: lots[ l ],
					radialNorm,
					minHeight,
					maxHeight,
					rng
				} );

				buildings.push( bRec );
				blockRecord.buildingIds.push( bRec.id );

			}

			// Street dressing (street lamps, stylized trees, planters, utility crates)
			_dressBlockSidewalks( {
				ctx,
				propsGroup,
				sidewalksGroup,
				sharedGeos,
				sharedMats,
				block: blockRecord,
				propDensity,
				rng
			} );

			blocks.push( blockRecord );

		}

	}

	// Flush all city-wide batched instanced meshes (markings, crosswalks, windows, trims, neons, foliage)
	ctx.flushInstances();

	// 4. Smooth closed boulevard drivePath (`y = 0`, VehicleRig-ready) & cinema cameraAnchors
	const loopInfo = _buildDrivePath( roadX, roadZ, roadWidth );
	const drivePath = loopInfo.curve;
	const cameraAnchors = _buildCameraAnchors( { totalWidth, totalDepth, buildings, loopInfo } );

	// 5. Final world bounds & triangle stats
	group.updateMatrixWorld( true );
	_box3.setFromObject( group );
	const bounds = _box3.clone();

	const stats = {
		buildingCount: buildings.length,
		propCount: ctx.props.length,
		totalTriangles: _countGroupTriangles( group )
	};

	let disposed = false;

	/**
	 * Disposes all city-owned geometries, materials, instanced meshes, and `StudioPropKit`
	 * props without touching caller-provided `options.materials`. Safe to call multiple times.
	 */
	function dispose() {

		if ( disposed ) return;
		disposed = true;

		for ( let i = 0; i < ctx.props.length; i ++ ) {

			if ( typeof ctx.props[ i ].dispose === 'function' ) {

				ctx.props[ i ].dispose();

			}

		}

		ctx.props.length = 0;

		for ( let i = 0; i < ctx.instancedMeshes.length; i ++ ) {

			ctx.instancedMeshes[ i ].dispose();

		}

		ctx.instancedMeshes.length = 0;

		for ( const geo of ctx.ownedGeometries ) {

			geo.dispose();

		}

		ctx.ownedGeometries.clear();

		for ( const mat of ctx.ownedMaterials ) {

			mat.dispose();

		}

		ctx.ownedMaterials.clear();
		group.userData.disposed = true;

	}

	return {
		group,
		style: styleKey,
		seed,
		bounds,
		blocks,
		buildings,
		roads,
		drivePath,
		cameraAnchors,
		stats,
		dispose
	};

}

export default {
	CITY_STYLES,
	buildProceduralCity
};
