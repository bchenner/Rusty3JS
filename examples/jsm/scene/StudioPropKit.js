/**
 * Zero-asset procedural stylized cinema prop library.
 *
 * Every builder returns a crisp, multi-part, shadowed, grounded (`y = 0` base) `Group`
 * whose child meshes carry canonical `userData.role` tags (`wood`, `metal`, `fabric`,
 * `glass`, `emissive`, `foliage`, `plastic`, `concrete`) for seamless compatibility with
 * `applyStudioMaterialsByRole()` and `applyFoliageWind()`.
 *
 * @module StudioPropKit
 */

import {
	Box3,
	BoxGeometry,
	BufferGeometry,
	CatmullRomCurve3,
	CylinderGeometry,
	DodecahedronGeometry,
	ExtrudeGeometry,
	Float32BufferAttribute,
	Group,
	IcosahedronGeometry,
	LatheGeometry,
	Mesh,
	MeshStandardMaterial,
	Object3D,
	Quaternion,
	Shape,
	SphereGeometry,
	TorusGeometry,
	TubeGeometry,
	Uint16BufferAttribute,
	Vector2,
	Vector3
} from 'three';

import { Mulberry32 } from './ProceduralScatter.js';

// Module-scoped scratch objects
const _box3 = /*@__PURE__*/ new Box3();
const _size = /*@__PURE__*/ new Vector3();
const _up = /*@__PURE__*/ new Vector3( 0, 1, 0 );
const _xAxis = /*@__PURE__*/ new Vector3( 1, 0, 0 );
const _vStart = /*@__PURE__*/ new Vector3();
const _vEnd = /*@__PURE__*/ new Vector3();
const _vDir = /*@__PURE__*/ new Vector3();
const _vMid = /*@__PURE__*/ new Vector3();
const _tmpVec = /*@__PURE__*/ new Vector3();
const _quat = /*@__PURE__*/ new Quaternion();

/**
 * Frozen catalog of all 10 procedural prop builder function names in {@link StudioPropKit}.
 *
 * @constant
 * @type {Array<string>}
 */
export const PROP_CATALOG = /*@__PURE__*/ Object.freeze( [
	'buildDesk',
	'buildChair',
	'buildBookshelf',
	'buildLamp',
	'buildMonitor',
	'buildStylizedTree',
	'buildStreetLamp',
	'buildStylizedCar',
	'buildCrate',
	'buildPlantPot'
] );

const _BOOK_PALETTE = /*@__PURE__*/ Object.freeze( [
	0x8f342d,
	0x2f536e,
	0x3f6b47,
	0xc48b35,
	0x5c3c61,
	0xb55336,
	0x3c696b,
	0x7d6b52,
	0x2e3b4e,
	0xa64455
] );

const _FOLIAGE_PALETTE = /*@__PURE__*/ Object.freeze( [
	0x3b7a38,
	0x4b8c3f,
	0x2f6632
] );

/**
 * Creates a per-build context tracking owned geometries/materials for leak-free `dispose()`
 * while honoring caller `options.materials[ role ]` overrides.
 *
 * @private
 * @param {Object} options - Prop builder options.
 * @return {Object} Build context helper.
 */
function _createBuildContext( options ) {

	const opts = options || {};
	const castShadow = opts.castShadow !== undefined ? Boolean( opts.castShadow ) : true;
	const receiveShadow = opts.receiveShadow !== undefined ? Boolean( opts.receiveShadow ) : true;
	const scale = opts.scale !== undefined ? Math.max( 1e-4, opts.scale ) : 1.0;
	const seed = opts.seed !== undefined ? opts.seed : 1;
	const overrides = opts.materials || {};

	const ownedGeometries = new Set();
	const ownedMaterials = new Set();
	const materialCache = new Map();

	/**
	 * Resolves a role material (honoring `options.materials[ role ]` first) or creates and
	 * caches a calibrated fallback `MeshStandardMaterial` tracked for `dispose()`.
	 *
	 * @param {string} role - Canonical prop material role.
	 * @param {string} variantKey - Cache key for sub-variants when no role override is supplied.
	 * @param {Object} defaults - Fallback `MeshStandardMaterial` parameters.
	 * @return {Material} Resolved material.
	 */
	function getMaterial( role, variantKey, defaults ) {

		if ( overrides[ role ] ) return overrides[ role ];

		const cacheKey = `${ role }:${ variantKey }`;
		if ( materialCache.has( cacheKey ) ) return materialCache.get( cacheKey );

		const mat = new MeshStandardMaterial( defaults );
		mat.name = `PropKit_${ role }_${ variantKey }`;
		materialCache.set( cacheKey, mat );
		ownedMaterials.add( mat );
		return mat;

	}

	/**
	 * Registers a geometry for automatic cleanup on `group.dispose()`.
	 *
	 * @param {BufferGeometry} geo - Geometry created by the builder.
	 * @return {BufferGeometry} Same geometry instance.
	 */
	function trackGeo( geo ) {

		ownedGeometries.add( geo );
		return geo;

	}

	/**
	 * Creates a role-tagged, shadow-configured `Mesh` and tracks its geometry.
	 *
	 * @param {BufferGeometry} geo - Mesh geometry.
	 * @param {Material} mat - Mesh material.
	 * @param {string} name - Descriptive mesh name.
	 * @param {string} role - Canonical `userData.role` tag.
	 * @return {Mesh} Configured mesh.
	 */
	function makeMesh( geo, mat, name, role ) {

		ownedGeometries.add( geo );
		const mesh = new Mesh( geo, mat );
		mesh.name = name;
		mesh.userData.role = role;
		mesh.castShadow = castShadow;
		mesh.receiveShadow = receiveShadow;
		return mesh;

	}

	return {
		opts,
		castShadow,
		receiveShadow,
		scale,
		seed,
		ownedGeometries,
		ownedMaterials,
		getMaterial,
		trackGeo,
		makeMesh
	};

}

/**
 * Grounds all children of a prop group so `Box3.min.y === 0` (keeping `group.position` at
 * the origin), applies uniform `scale`, records `userData.propType` & `userData.bounds`,
 * and attaches an idempotent `dispose()` method.
 *
 * @private
 * @param {Group} group - Assembled prop root group.
 * @param {string} propType - Prop type identifier.
 * @param {Object} ctx - Build context from `_createBuildContext()`.
 * @return {Group} Finalized grounded prop group.
 */
function _finalizeProp( group, propType, ctx ) {

	// Ground geometry at y = 0 in local space while leaving group.position untouched at (0, 0, 0)
	group.updateMatrixWorld( true );
	_box3.setFromObject( group );

	if ( ! _box3.isEmpty() && Math.abs( _box3.min.y ) > 1e-6 ) {

		const offsetY = - _box3.min.y;

		for ( let i = 0; i < group.children.length; i ++ ) {

			group.children[ i ].position.y += offsetY;

		}

		if ( group.userData.lightAnchor ) {

			group.userData.lightAnchor.y += offsetY;

		}

	}

	if ( ctx.scale !== 1.0 ) {

		group.scale.setScalar( ctx.scale );

		if ( group.userData.lightAnchor ) {

			group.userData.lightAnchor.x *= ctx.scale;
			group.userData.lightAnchor.y *= ctx.scale;
			group.userData.lightAnchor.z *= ctx.scale;

		}

	}

	group.updateMatrixWorld( true );
	_box3.setFromObject( group );
	_box3.getSize( _size );

	group.userData.propType = propType;
	group.userData.seed = ctx.seed;
	group.userData.bounds = {
		width: _size.x,
		height: _size.y,
		depth: _size.z
	};

	let disposed = false;

	group.dispose = () => {

		if ( disposed ) return;
		disposed = true;

		for ( const geo of ctx.ownedGeometries ) {

			geo.dispose();

		}

		ctx.ownedGeometries.clear();

		for ( const mat of ctx.ownedMaterials ) {

			mat.dispose();

		}

		ctx.ownedMaterials.clear();
		group.userData.disposed = true;

	};

	return group;

}

/**
 * Builds a centered rounded-rectangle 2D `Shape` in XY.
 *
 * @private
 * @param {number} width - Total X span.
 * @param {number} height - Total Y span.
 * @param {number} radius - Corner fillet radius.
 * @return {Shape} Rounded rectangle shape.
 */
function _createRoundedRectShape( width, height, radius ) {

	const hw = width * 0.5;
	const hh = height * 0.5;
	const r = Math.max( 0.001, Math.min( radius, hw * 0.9, hh * 0.9 ) );
	const shape = new Shape();

	shape.moveTo( - hw + r, - hh );
	shape.lineTo( hw - r, - hh );
	shape.quadraticCurveTo( hw, - hh, hw, - hh + r );
	shape.lineTo( hw, hh - r );
	shape.quadraticCurveTo( hw, hh, hw - r, hh );
	shape.lineTo( - hw + r, hh );
	shape.quadraticCurveTo( - hw, hh, - hw, hh - r );
	shape.lineTo( - hw, - hh + r );
	shape.quadraticCurveTo( - hw, - hh, - hw + r, - hh );

	return shape;

}

/**
 * Builds a horizontal beveled rounded slab centered at `( 0, 0, 0 )` with dimensions
 * `( width, thickness, depth )`.
 *
 * @private
 * @param {number} width - Extent along X.
 * @param {number} thickness - Extent along Y.
 * @param {number} depth - Extent along Z.
 * @param {number} cornerRadius - Corner rounding radius in XZ.
 * @param {number} [bevel=0.01] - Edge bevel size & thickness.
 * @return {ExtrudeGeometry} Centered horizontal beveled slab geometry.
 */
function _createBeveledSlab( width, thickness, depth, cornerRadius, bevel = 0.01 ) {

	const b = Math.min( bevel, thickness * 0.38, width * 0.2, depth * 0.2 );
	const innerW = Math.max( 0.01, width - b * 2 );
	const innerD = Math.max( 0.01, depth - b * 2 );
	const coreThick = Math.max( 0.004, thickness - b * 2 );
	const shape = _createRoundedRectShape( innerW, innerD, Math.max( 0.002, cornerRadius - b ) );

	const geo = new ExtrudeGeometry( shape, {
		depth: coreThick,
		bevelEnabled: true,
		bevelThickness: b,
		bevelSize: b,
		bevelSegments: 2,
		curveSegments: 6
	} );
	geo.center();
	geo.rotateX( - Math.PI * 0.5 );
	return geo;

}

/**
 * Positions and orients a cylinder mesh spanning cleanly from `( x0, y0, z0 )` to `( x1, y1, z1 )`.
 *
 * @private
 * @param {number} rTop - Radius at end point.
 * @param {number} rBottom - Radius at start point.
 * @param {number} x0 - Start X.
 * @param {number} y0 - Start Y.
 * @param {number} z0 - Start Z.
 * @param {number} x1 - End X.
 * @param {number} y1 - End Y.
 * @param {number} z1 - End Z.
 * @param {number} radialSegments - Cylinder radial subdivisions.
 * @param {Material} mat - Material.
 * @param {string} name - Mesh name.
 * @param {string} role - Canonical role tag.
 * @param {Object} ctx - Build context.
 * @return {Mesh} Oriented cylinder mesh.
 */
function _makeStrut( rTop, rBottom, x0, y0, z0, x1, y1, z1, radialSegments, mat, name, role, ctx ) {

	_vStart.set( x0, y0, z0 );
	_vEnd.set( x1, y1, z1 );
	_vDir.subVectors( _vEnd, _vStart );
	const len = Math.max( 1e-4, _vDir.length() );
	_vDir.multiplyScalar( 1.0 / len );
	_vMid.addVectors( _vStart, _vEnd ).multiplyScalar( 0.5 );

	const geo = new CylinderGeometry( rTop, rBottom, len, radialSegments );
	const mesh = ctx.makeMesh( geo, mat, name, role );
	mesh.position.copy( _vMid );

	if ( _vDir.y < - 0.9999 ) {

		mesh.quaternion.setFromAxisAngle( _xAxis, Math.PI );

	} else {

		_quat.setFromUnitVectors( _up, _vDir );
		mesh.quaternion.copy( _quat );

	}

	return mesh;

}

/**
 * Deterministically perturbs vertices of a closed canopy polyhedron while keeping shared
 * vertex positions welded so no seams crack open.
 *
 * @private
 * @param {BufferGeometry} geo - Source icosahedron/dodecahedron geometry.
 * @param {Function} rng - Seeded `Mulberry32` generator.
 * @param {number} amplitude - Fractional radial perturbation amplitude.
 * @return {BufferGeometry} Perturbed geometry with recomputed vertex normals.
 */
function _sculptOrganicCanopy( geo, rng, amplitude ) {

	const pos = geo.getAttribute( 'position' );
	const array = pos.array;
	const vertexScaleMap = new Map();

	for ( let i = 0; i < array.length; i += 3 ) {

		const vx = array[ i ];
		const vy = array[ i + 1 ];
		const vz = array[ i + 2 ];

		// one number for the three rounded coordinates, distinct up to 50 m from the origin
		const key = ( Math.round( vx * 1000 ) * 1e5 + Math.round( vy * 1000 ) ) * 1e5 + Math.round( vz * 1000 );

		let factor = vertexScaleMap.get( key );

		if ( factor === undefined ) {

			factor = 1.0 + ( rng() * 2.0 - 1.0 ) * amplitude;
			vertexScaleMap.set( key, factor );

		}

		array[ i ] = vx * factor;
		array[ i + 1 ] = vy * factor;
		array[ i + 2 ] = vz * factor;

	}

	pos.needsUpdate = true;
	geo.computeVertexNormals();
	return geo;

}

/**
 * Builds a watertight, arched, midrib-folded botanical frond blade geometry rooted at the
 * local origin and curving outward along `+Z` and upward along `+Y`.
 *
 * @private
 * @param {number} length - Leaf length along its arc.
 * @param {number} maxWidth - Peak blade width.
 * @param {number} archHeight - Peak upward rise of the arch.
 * @param {number} tipDroop - Downward droop of the leaf tip relative to peak.
 * @param {number} [segments=8] - Number of lengthwise segments.
 * @return {BufferGeometry} Indexed double-faced sculpted botanical leaf geometry.
 */
function _createBotanicalLeafGeometry( length, maxWidth, archHeight, tipDroop, segments = 8 ) {

	const rings = segments + 1;
	// 4 vertices per ring: left edge (0), top midrib (1), right edge (2), bottom midrib (3)
	const positions = new Float32Array( rings * 4 * 3 );
	const uvs = new Float32Array( rings * 4 * 2 );
	const indices = [];

	for ( let i = 0; i < rings; i ++ ) {

		const t = i / segments;
		// Smooth teardrop / lanceolate width envelope: slender petiole -> wide belly -> pointed tip
		const widthProfile = Math.sin( Math.pow( t, 0.72 ) * Math.PI );
		const halfW = Math.max( 0.002, maxWidth * 0.5 * widthProfile );

		// Graceful botanical arch rising steeply then drooping toward tip
		const z = t * length;
		const rise = Math.sin( t * Math.PI * 0.82 ) * archHeight - t * t * tipDroop;
		const edgeCup = halfW * 0.18;
		const ridgeThick = 0.004 * ( 1.0 - t * 0.7 );

		const base = i * 4;
		const p0 = base * 3;
		const uv0 = base * 2;

		// Left edge
		positions[ p0 ] = - halfW;
		positions[ p0 + 1 ] = rise + edgeCup;
		positions[ p0 + 2 ] = z;
		uvs[ uv0 ] = 0.0;
		uvs[ uv0 + 1 ] = t;

		// Top midrib
		positions[ p0 + 3 ] = 0.0;
		positions[ p0 + 4 ] = rise + ridgeThick;
		positions[ p0 + 5 ] = z;
		uvs[ uv0 + 2 ] = 0.5;
		uvs[ uv0 + 3 ] = t;

		// Right edge
		positions[ p0 + 6 ] = halfW;
		positions[ p0 + 7 ] = rise + edgeCup;
		positions[ p0 + 8 ] = z;
		uvs[ uv0 + 4 ] = 1.0;
		uvs[ uv0 + 5 ] = t;

		// Bottom midrib
		positions[ p0 + 9 ] = 0.0;
		positions[ p0 + 10 ] = rise - ridgeThick;
		positions[ p0 + 11 ] = z;
		uvs[ uv0 + 6 ] = 0.5;
		uvs[ uv0 + 7 ] = t;

	}

	for ( let i = 0; i < segments; i ++ ) {

		const r0 = i * 4;
		const r1 = ( i + 1 ) * 4;

		// Top left strip (normal +Y)
		indices.push( r0, r1, r0 + 1 );
		indices.push( r1, r1 + 1, r0 + 1 );

		// Top right strip (normal +Y)
		indices.push( r0 + 1, r1 + 1, r0 + 2 );
		indices.push( r1 + 1, r1 + 2, r0 + 2 );

		// Bottom right strip (normal -Y)
		indices.push( r0 + 2, r1 + 2, r0 + 3 );
		indices.push( r1 + 2, r1 + 3, r0 + 3 );

		// Bottom left strip (normal -Y)
		indices.push( r0 + 3, r1 + 3, r0 );
		indices.push( r1 + 3, r1, r0 );

	}

	const geo = new BufferGeometry();
	geo.setIndex( new Uint16BufferAttribute( indices, 1 ) );
	geo.setAttribute( 'position', new Float32BufferAttribute( positions, 3 ) );
	geo.setAttribute( 'uv', new Float32BufferAttribute( uvs, 2 ) );
	geo.computeVertexNormals();
	return geo;

}

/**
 * Builds a mid-century stylized studio desk with a beveled tabletop, 4 tapered angled legs
 * with brass ferrule caps, crossbar apron rails, under-desk drawer with brass pull handle,
 * and flush cable grommet.
 *
 * @param {Object} [options={}] - Builder configuration `{ scale, seed, castShadow, receiveShadow, materials, name }`.
 * @return {Group} Grounded desk prop group (`y = 0` base) with `dispose()` and `userData.bounds`.
 */
export function buildDesk( options = {} ) {

	const ctx = _createBuildContext( options );
	const group = new Group();
	group.name = ctx.opts.name || 'StudioProp_Desk';

	const woodMat = ctx.getMaterial( 'wood', 'walnut', { color: 0x7c5336, roughness: 0.44, metalness: 0.0 } );
	const woodDarkMat = ctx.getMaterial( 'wood', 'walnutDark', { color: 0x5c3c26, roughness: 0.50, metalness: 0.0 } );
	const brassMat = ctx.getMaterial( 'metal', 'brass', { color: 0xd4ad5a, roughness: 0.26, metalness: 0.88 } );

	const deskW = 1.50;
	const deskD = 0.74;
	const deskH = 0.76;
	const topThick = 0.042;
	const underTopY = deskH - topThick;

	// Beveled tabletop
	const topGeo = _createBeveledSlab( deskW, topThick, deskD, 0.032, 0.011 );
	const tabletop = ctx.makeMesh( topGeo, woodMat, 'Desk_Tabletop', 'wood' );
	tabletop.position.set( 0, deskH - topThick * 0.5, 0 );
	group.add( tabletop );

	// Flush brass cable grommet
	const grommet = ctx.makeMesh( new CylinderGeometry( 0.032, 0.032, 0.008, 16 ), brassMat, 'Desk_CableGrommet', 'metal' );
	grommet.position.set( deskW * 0.38, deskH + 0.001, - deskD * 0.30 );
	group.add( grommet );

	// Crossbar apron rails framing underside
	const apronH = 0.068;
	const apronY = underTopY - apronH * 0.5;
	const insetX = deskW * 0.5 - 0.11;
	const insetZ = deskD * 0.5 - 0.095;

	const railBack = ctx.makeMesh( new BoxGeometry( insetX * 2, apronH, 0.028 ), woodDarkMat, 'Desk_ApronBack', 'wood' );
	railBack.position.set( 0, apronY, - insetZ );
	group.add( railBack );

	const railLeft = ctx.makeMesh( new BoxGeometry( 0.028, apronH, insetZ * 2 ), woodDarkMat, 'Desk_ApronLeft', 'wood' );
	railLeft.position.set( - insetX, apronY, 0 );
	group.add( railLeft );

	const railRight = ctx.makeMesh( new BoxGeometry( 0.028, apronH, insetZ * 2 ), woodDarkMat, 'Desk_ApronRight', 'wood' );
	railRight.position.set( insetX, apronY, 0 );
	group.add( railRight );

	const railFrontLeft = ctx.makeMesh( new BoxGeometry( insetX * 0.85, apronH, 0.028 ), woodDarkMat, 'Desk_ApronFront', 'wood' );
	railFrontLeft.position.set( - insetX * 0.575, apronY, insetZ );
	group.add( railFrontLeft );

	// Under-desk drawer carcass, beveled drawer front & brass pull handle
	const drawerW = 0.54;
	const drawerH = 0.115;
	const drawerD = 0.50;
	const drawerX = 0.31;
	const drawerY = underTopY - drawerH * 0.5 - 0.004;
	const drawerZ = 0.04;

	const drawerBody = ctx.makeMesh( new BoxGeometry( drawerW, drawerH, drawerD ), woodDarkMat, 'Desk_DrawerCarcass', 'wood' );
	drawerBody.position.set( drawerX, drawerY, drawerZ );
	group.add( drawerBody );

	const drawerFaceGeo = _createBeveledSlab( drawerW + 0.016, 0.022, drawerH + 0.008, 0.012, 0.005 );
	drawerFaceGeo.rotateX( Math.PI * 0.5 );
	const drawerFace = ctx.makeMesh( drawerFaceGeo, woodMat, 'Desk_DrawerFront', 'wood' );
	drawerFace.position.set( drawerX, drawerY, drawerZ + drawerD * 0.5 + 0.01 );
	group.add( drawerFace );

	const pullZ = drawerZ + drawerD * 0.5 + 0.042;
	const pullBar = ctx.makeMesh( new CylinderGeometry( 0.0065, 0.0065, 0.14, 10 ), brassMat, 'Desk_DrawerPullBar', 'metal' );
	pullBar.rotation.z = Math.PI * 0.5;
	pullBar.position.set( drawerX, drawerY, pullZ );
	group.add( pullBar );

	for ( const side of [ - 1, 1 ] ) {

		const standoff = ctx.makeMesh( new CylinderGeometry( 0.005, 0.005, 0.028, 8 ), brassMat, `Desk_DrawerPullPost_${ side < 0 ? 'L' : 'R' }`, 'metal' );
		standoff.rotation.x = Math.PI * 0.5;
		standoff.position.set( drawerX + side * 0.055, drawerY, pullZ - 0.014 );
		group.add( standoff );

	}

	// 4 tapered splayed mid-century legs with brass ferrule feet
	const legCorners = [
		{ id: 'FL', sx: - 1, sz: 1 },
		{ id: 'FR', sx: 1, sz: 1 },
		{ id: 'BL', sx: - 1, sz: - 1 },
		{ id: 'BR', sx: 1, sz: - 1 }
	];

	for ( let i = 0; i < legCorners.length; i ++ ) {

		const c = legCorners[ i ];
		const topX = c.sx * ( insetX - 0.02 );
		const topZ = c.sz * ( insetZ - 0.02 );
		const footX = c.sx * ( deskW * 0.5 - 0.045 );
		const footZ = c.sz * ( deskD * 0.5 - 0.045 );
		const ferruleY = 0.075;
		const tSplit = ferruleY / underTopY;
		const midX = footX + ( topX - footX ) * tSplit;
		const midZ = footZ + ( topZ - footZ ) * tSplit;

		group.add( _makeStrut( 0.028, 0.0185, midX, ferruleY, midZ, topX, underTopY, topZ, 12, woodMat, `Desk_Leg_${ c.id }`, 'wood', ctx ) );
		group.add( _makeStrut( 0.019, 0.0155, footX, 0.0, footZ, midX, ferruleY, midZ, 12, brassMat, `Desk_Ferrule_${ c.id }`, 'metal', ctx ) );

	}

	// Rear angled crossbar brace connecting back legs
	group.add( _makeStrut( 0.013, 0.013, - ( deskW * 0.5 - 0.072 ), 0.22, - ( deskD * 0.5 - 0.068 ), deskW * 0.5 - 0.072, 0.22, - ( deskD * 0.5 - 0.068 ), 10, woodDarkMat, 'Desk_RearStretcher', 'wood', ctx ) );

	return _finalizeProp( group, 'desk', ctx );

}

/**
 * Builds a stylized mid-century studio chair with a sculpted padded seat cushion, gently
 * tilted ergonomic backrest, 4 splayed tapered legs, and H-frame stretcher rungs.
 *
 * @param {Object} [options={}] - Builder configuration `{ scale, seed, castShadow, receiveShadow, materials, name }`.
 * @return {Group} Grounded chair prop group (`y = 0` base) with `dispose()` and `userData.bounds`.
 */
export function buildChair( options = {} ) {

	const ctx = _createBuildContext( options );
	const group = new Group();
	group.name = ctx.opts.name || 'StudioProp_Chair';

	const woodMat = ctx.getMaterial( 'wood', 'oak', { color: 0x9c7248, roughness: 0.46, metalness: 0.0 } );
	const fabricMat = ctx.getMaterial( 'fabric', 'upholstery', { color: 0x3b5868, roughness: 0.86, metalness: 0.0 } );

	const seatW = 0.48;
	const seatD = 0.46;
	const seatY = 0.44;

	// Wooden seat pan sub-frame
	const panGeo = _createBeveledSlab( seatW - 0.03, 0.026, seatD - 0.03, 0.045, 0.006 );
	const seatPan = ctx.makeMesh( panGeo, woodMat, 'Chair_SeatPan', 'wood' );
	seatPan.position.set( 0, seatY - 0.013, 0 );
	group.add( seatPan );

	// Sculpted padded fabric seat cushion
	const cushionGeo = _createBeveledSlab( seatW, 0.058, seatD, 0.065, 0.020 );
	const cushion = ctx.makeMesh( cushionGeo, fabricMat, 'Chair_SeatCushion', 'fabric' );
	cushion.position.set( 0, seatY + 0.026, 0.006 );
	group.add( cushion );

	// 4 splayed tapered legs
	const legTopX = 0.175;
	const legTopZ = 0.165;
	const legFootX = 0.225;
	const legFootZ = 0.220;
	const legTopY = seatY - 0.018;

	const legs = [
		{ id: 'FL', sx: - 1, sz: 1 },
		{ id: 'FR', sx: 1, sz: 1 },
		{ id: 'BL', sx: - 1, sz: - 1 },
		{ id: 'BR', sx: 1, sz: - 1 }
	];

	for ( let i = 0; i < legs.length; i ++ ) {

		const l = legs[ i ];
		group.add( _makeStrut(
			0.021, 0.0135,
			l.sx * legFootX, 0.0, l.sz * legFootZ,
			l.sx * legTopX, legTopY, l.sz * legTopZ,
			10, woodMat, `Chair_Leg_${ l.id }`, 'wood', ctx
		) );

	}

	// H-frame stretcher rungs at y = 0.16m
	const rungY = 0.16;
	const tRung = rungY / legTopY;
	const rx = legFootX + ( legTopX - legFootX ) * tRung;
	const rz = legFootZ + ( legTopZ - legFootZ ) * tRung;

	for ( const side of [ - 1, 1 ] ) {

		group.add( _makeStrut(
			0.011, 0.011,
			side * rx, rungY, - rz,
			side * rx, rungY, rz,
			8, woodMat, `Chair_SideRung_${ side < 0 ? 'L' : 'R' }`, 'wood', ctx
		) );

	}

	group.add( _makeStrut(
		0.011, 0.011,
		- rx, rungY, 0.0,
		rx, rungY, 0.0,
		8, woodMat, 'Chair_CrossRung', 'wood', ctx
	) );

	// Gently reclined rear backrest uprights
	const backTiltZ = - 0.265;
	const backTopY = 0.85;

	for ( const side of [ - 1, 1 ] ) {

		group.add( _makeStrut(
			0.015, 0.019,
			side * legTopX, seatY - 0.01, - legTopZ,
			side * 0.195, backTopY, backTiltZ,
			10, woodMat, `Chair_BackPost_${ side < 0 ? 'L' : 'R' }`, 'wood', ctx
		) );

	}

	// Ergonomic gently tilted padded backrest with thin wood rear backing
	const backGroup = new Group();
	backGroup.name = 'Chair_BackrestAssembly';
	backGroup.position.set( 0, 0.72, - 0.232 );
	backGroup.rotation.x = - 0.22;

	const backPadGeo = _createBeveledSlab( 0.44, 0.044, 0.23, 0.048, 0.015 );
	backPadGeo.rotateX( Math.PI * 0.5 );
	const backPad = ctx.makeMesh( backPadGeo, fabricMat, 'Chair_BackCushion', 'fabric' );
	backPad.position.set( 0, 0, 0.012 );
	backGroup.add( backPad );

	const backShellGeo = _createBeveledSlab( 0.42, 0.018, 0.21, 0.042, 0.005 );
	backShellGeo.rotateX( Math.PI * 0.5 );
	const backShell = ctx.makeMesh( backShellGeo, woodMat, 'Chair_BackShell', 'wood' );
	backShell.position.set( 0, 0, - 0.014 );
	backGroup.add( backShell );

	group.add( backGroup );

	return _finalizeProp( group, 'chair', ctx );

}

/**
 * Builds a timber studio bookshelf with side uprights, kick plinth, cornice cap, 4 shelves,
 * brass brackets, and deterministically seeded colorful upright & leaning books.
 *
 * @param {Object} [options={}] - Builder configuration `{ scale, seed, castShadow, receiveShadow, materials, name }`.
 * @return {Group} Grounded bookshelf prop group (`y = 0` base) with `dispose()` and `userData.bounds`.
 */
export function buildBookshelf( options = {} ) {

	const ctx = _createBuildContext( options );
	const rng = Mulberry32( ctx.seed );
	const group = new Group();
	group.name = ctx.opts.name || 'StudioProp_Bookshelf';

	const woodMat = ctx.getMaterial( 'wood', 'oakMain', { color: 0x8a613d, roughness: 0.48, metalness: 0.0 } );
	const woodBackMat = ctx.getMaterial( 'wood', 'oakBack', { color: 0x6b4a2e, roughness: 0.62, metalness: 0.0 } );
	const brassMat = ctx.getMaterial( 'metal', 'brassPin', { color: 0xcfa857, roughness: 0.30, metalness: 0.85 } );

	const width = 1.10;
	const height = 1.92;
	const depth = 0.36;
	const sideThick = 0.038;
	const shelfThick = 0.028;
	const plinthH = 0.10;
	const innerW = width - sideThick * 2;

	// Recessed plinth base resting on y = 0
	const plinth = ctx.makeMesh( new BoxGeometry( width - 0.03, plinthH, depth - 0.04 ), woodBackMat, 'Bookshelf_Plinth', 'wood' );
	plinth.position.set( 0, plinthH * 0.5, - 0.01 );
	group.add( plinth );

	// Left & right full-height uprights
	for ( const side of [ - 1, 1 ] ) {

		const upright = ctx.makeMesh( new BoxGeometry( sideThick, height - 0.03, depth ), woodMat, `Bookshelf_Upright_${ side < 0 ? 'L' : 'R' }`, 'wood' );
		upright.position.set( side * ( width * 0.5 - sideThick * 0.5 ), ( height - 0.03 ) * 0.5, 0 );
		group.add( upright );

	}

	// Recessed rear panel
	const backPanel = ctx.makeMesh( new BoxGeometry( innerW + 0.01, height - plinthH - 0.03, 0.016 ), woodBackMat, 'Bookshelf_BackPanel', 'wood' );
	backPanel.position.set( 0, plinthH + ( height - plinthH - 0.03 ) * 0.5, - depth * 0.5 + 0.012 );
	group.add( backPanel );

	// Beveled overhanging top cornice cap
	const capGeo = _createBeveledSlab( width + 0.04, 0.036, depth + 0.035, 0.016, 0.008 );
	const cap = ctx.makeMesh( capGeo, woodMat, 'Bookshelf_TopCap', 'wood' );
	cap.position.set( 0, height - 0.018, 0.005 );
	group.add( cap );

	// 4 interior shelves (bottom deck + 3 upper shelves) spaced evenly
	const shelfCount = 4;
	const usableH = height - 0.04 - plinthH;
	const bayH = usableH / shelfCount;
	const pinGeo = ctx.trackGeo( new CylinderGeometry( 0.006, 0.006, 0.022, 8 ) );
	pinGeo.rotateZ( Math.PI * 0.5 );

	let bookIndex = 0;

	for ( let s = 0; s < shelfCount; s ++ ) {

		const shelfBottomY = plinthH + s * bayH;
		const shelfTopY = shelfBottomY + shelfThick;

		const shelf = ctx.makeMesh( new BoxGeometry( innerW, shelfThick, depth - 0.025 ), woodMat, `Bookshelf_Shelf_${ s }`, 'wood' );
		shelf.position.set( 0, shelfBottomY + shelfThick * 0.5, 0.004 );
		group.add( shelf );

		// Brass support pins under upper shelves
		if ( s > 0 ) {

			for ( const side of [ - 1, 1 ] ) {

				const pin = ctx.makeMesh( pinGeo, brassMat, `Bookshelf_Bracket_${ s }_${ side < 0 ? 'L' : 'R' }`, 'metal' );
				pin.position.set( side * ( innerW * 0.5 - 0.01 ), shelfBottomY - 0.008, depth * 0.30 );
				group.add( pin );

			}

		}

		// Populate shelf with deterministically seeded colorful upright & leaning books
		const maxBookH = bayH - shelfThick - 0.055;
		const minBookH = Math.max( 0.15, maxBookH * 0.56 );
		const leftLimit = - innerW * 0.5 + 0.018;
		const rightLimit = innerW * 0.5 - 0.018;
		let cursorX = leftLimit + rng() * 0.035;
		let runCount = 0;

		while ( cursorX < rightLimit - 0.055 ) {

			const colorIdx = Math.floor( rng() * _BOOK_PALETTE.length );
			const bookColor = _BOOK_PALETTE[ colorIdx ];
			const isGlossy = rng() < 0.28;
			const role = isGlossy ? 'plastic' : 'fabric';
			const bookMat = ctx.getMaterial( role, `book_${ colorIdx }`, {
				color: bookColor,
				roughness: isGlossy ? 0.34 : 0.78,
				metalness: 0.0
			} );

			const bw = 0.024 + rng() * 0.028;
			const bh = minBookH + rng() * ( maxBookH - minBookH );
			const bd = 0.19 + rng() * 0.065;
			const zPos = depth * 0.5 - 0.03 - bd * 0.5 - rng() * 0.025;

			// Decide whether to place a leaning book after a run of upright books
			const canLean = runCount >= 3 && rng() < 0.26;

			if ( canLean ) {

				const tilt = 0.19 + rng() * 0.14;
				const sinT = Math.sin( tilt );
				const cosT = Math.cos( tilt );
				const halfSpanX = bw * 0.5 * cosT + bh * 0.5 * sinT;
				const cx = cursorX + halfSpanX;

				if ( cx + halfSpanX <= rightLimit ) {

					const cy = shelfTopY + bw * 0.5 * sinT + bh * 0.5 * cosT;
					const book = ctx.makeMesh( new BoxGeometry( bw, bh, bd ), bookMat, `Bookshelf_Book_${ bookIndex ++ }`, role );
					book.position.set( cx, cy, zPos );
					book.rotation.z = tilt;
					group.add( book );

					cursorX = cx + halfSpanX + 0.045 + rng() * 0.09;
					runCount = 0;
					continue;

				}

			}

			if ( cursorX + bw > rightLimit ) break;

			const book = ctx.makeMesh( new BoxGeometry( bw, bh, bd ), bookMat, `Bookshelf_Book_${ bookIndex ++ }`, role );
			book.position.set( cursorX + bw * 0.5, shelfTopY + bh * 0.5, zPos );
			group.add( book );

			cursorX += bw + 0.004;
			runCount ++;

			// Occasional reading gap with brass bookend
			if ( runCount >= 5 && rng() < 0.22 && cursorX + 0.12 < rightLimit ) {

				const endMesh = ctx.makeMesh( new BoxGeometry( 0.012, 0.13, 0.11 ), brassMat, `Bookshelf_Bookend_${ s }_${ bookIndex }`, 'metal' );
				endMesh.position.set( cursorX + 0.008, shelfTopY + 0.065, 0.01 );
				group.add( endMesh );
				cursorX += 0.075 + rng() * 0.085;
				runCount = 0;

			}

		}

	}

	return _finalizeProp( group, 'bookshelf', ctx );

}

/**
 * Builds a weighted studio desk/table architect lamp with a turned heavy base, slender
 * brass stem & pivot knuckle, tilted conical shade, and warm glowing emissive bulb inside.
 *
 * @param {Object} [options={}] - Builder configuration `{ scale, seed, castShadow, receiveShadow, materials, name }`.
 * @return {Group} Grounded lamp prop group (`y = 0` base) with `dispose()`, `userData.bounds`, and `userData.lightAnchor`.
 */
export function buildLamp( options = {} ) {

	const ctx = _createBuildContext( options );
	const group = new Group();
	group.name = ctx.opts.name || 'StudioProp_Lamp';

	const baseMat = ctx.getMaterial( 'concrete', 'weightedBase', { color: 0x3b3f46, roughness: 0.68, metalness: 0.05 } );
	const brassMat = ctx.getMaterial( 'metal', 'brushedBrass', { color: 0xd6b05c, roughness: 0.24, metalness: 0.90 } );
	const shadeMat = ctx.getMaterial( 'fabric', 'linenShade', { color: 0xe6dcc8, roughness: 0.78, metalness: 0.0 } );
	const plasticMat = ctx.getMaterial( 'plastic', 'switchFoot', { color: 0x202328, roughness: 0.52, metalness: 0.0 } );
	const bulbMat = ctx.getMaterial( 'emissive', 'warmBulb', {
		color: 0xfff4d8,
		emissive: 0xffc66e,
		emissiveIntensity: 3.4,
		roughness: 0.18,
		metalness: 0.0
	} );

	// Anti-slip rubber foot pad at y = 0
	const foot = ctx.makeMesh( new CylinderGeometry( 0.112, 0.115, 0.008, 24 ), plasticMat, 'Lamp_FootPad', 'plastic' );
	foot.position.set( 0, 0.004, 0 );
	group.add( foot );

	// Heavy turned weighted base
	const baseProfile = [
		new Vector2( 0.0, 0.008 ),
		new Vector2( 0.118, 0.008 ),
		new Vector2( 0.122, 0.022 ),
		new Vector2( 0.112, 0.044 ),
		new Vector2( 0.068, 0.058 ),
		new Vector2( 0.024, 0.064 ),
		new Vector2( 0.0, 0.064 )
	];
	const baseMesh = ctx.makeMesh( new LatheGeometry( baseProfile, 28 ), baseMat, 'Lamp_WeightedBase', 'concrete' );
	group.add( baseMesh );

	// Tactile toggle switch on base
	const switchBtn = ctx.makeMesh( new CylinderGeometry( 0.008, 0.010, 0.016, 10 ), brassMat, 'Lamp_PowerSwitch', 'metal' );
	switchBtn.position.set( 0.072, 0.052, 0.032 );
	group.add( switchBtn );

	// Lower vertical brass stem + brass knuckle + angled upper arm
	const knuckleY = 0.34;
	const lowerStem = ctx.makeMesh( new CylinderGeometry( 0.009, 0.011, knuckleY - 0.056, 12 ), brassMat, 'Lamp_LowerStem', 'metal' );
	lowerStem.position.set( 0, 0.056 + ( knuckleY - 0.056 ) * 0.5, 0 );
	group.add( lowerStem );

	const knuckle = ctx.makeMesh( new CylinderGeometry( 0.017, 0.017, 0.028, 14 ), brassMat, 'Lamp_PivotKnuckle', 'metal' );
	knuckle.rotation.x = Math.PI * 0.5;
	knuckle.position.set( 0, knuckleY, 0 );
	group.add( knuckle );

	const headX = 0.115;
	const headY = 0.50;
	group.add( _makeStrut( 0.0075, 0.009, 0.0, knuckleY, 0.0, headX, headY, 0.0, 12, brassMat, 'Lamp_UpperArm', 'metal', ctx ) );

	// Tilted conical shade assembly (double-walled LatheGeometry for solid thickness)
	const headGroup = new Group();
	headGroup.name = 'Lamp_HeadAssembly';
	headGroup.position.set( headX, headY, 0 );
	headGroup.rotation.z = 0.34;

	const socketCap = ctx.makeMesh( new CylinderGeometry( 0.026, 0.036, 0.044, 16 ), brassMat, 'Lamp_SocketCap', 'metal' );
	socketCap.position.set( 0, 0.01, 0 );
	headGroup.add( socketCap );

	const shadeProfile = [
		new Vector2( 0.128, - 0.165 ),
		new Vector2( 0.046, - 0.005 ),
		new Vector2( 0.038, - 0.005 ),
		new Vector2( 0.119, - 0.160 ),
		new Vector2( 0.128, - 0.165 )
	];
	const shade = ctx.makeMesh( new LatheGeometry( shadeProfile, 28 ), shadeMat, 'Lamp_ConicalShade', 'fabric' );
	headGroup.add( shade );

	const bulb = ctx.makeMesh( new SphereGeometry( 0.034, 16, 12 ), bulbMat, 'Lamp_EmissiveBulb', 'emissive' );
	bulb.position.set( 0, - 0.072, 0 );
	headGroup.add( bulb );

	group.add( headGroup );

	// Local bulb world-space anchor for studio light attachment
	group.updateMatrixWorld( true );
	bulb.getWorldPosition( _tmpVec );
	const lightSocket = new Object3D();
	lightSocket.name = 'socket_light';
	lightSocket.position.copy( _tmpVec );
	group.add( lightSocket );

	group.userData.lightAnchor = { x: _tmpVec.x, y: _tmpVec.y, z: _tmpVec.z };

	return _finalizeProp( group, 'lamp', ctx );

}

/**
 * Builds a sleek ultra-thin widescreen cinema monitor with a curved aluminum stand, base
 * pad, dark bezel frame, glossy cover glass, and glowing UI display panel (`emissive` role).
 *
 * @param {Object} [options={}] - Builder configuration `{ scale, seed, castShadow, receiveShadow, materials, name }`.
 * @return {Group} Grounded monitor prop group (`y = 0` base) with `dispose()` and `userData.bounds`.
 */
export function buildMonitor( options = {} ) {

	const ctx = _createBuildContext( options );
	const group = new Group();
	group.name = ctx.opts.name || 'StudioProp_Monitor';

	const aluminumMat = ctx.getMaterial( 'metal', 'aluminum', { color: 0xc2c8d0, roughness: 0.28, metalness: 0.86 } );
	const bezelMat = ctx.getMaterial( 'plastic', 'matteBlack', { color: 0x1d2026, roughness: 0.42, metalness: 0.08 } );
	const screenMat = ctx.getMaterial( 'emissive', 'uiDisplay', {
		color: 0x1e3852,
		emissive: 0x4caef0,
		emissiveIntensity: 1.75,
		roughness: 0.16,
		metalness: 0.0
	} );
	const glassMat = ctx.getMaterial( 'glass', 'screenGlass', {
		color: 0xdff2ff,
		roughness: 0.08,
		metalness: 0.05,
		transparent: true,
		opacity: 0.18
	} );

	// Anti-slip rubber pad at y = 0 + beveled aluminum base plate
	const basePad = ctx.makeMesh( _createBeveledSlab( 0.25, 0.006, 0.18, 0.022, 0.002 ), bezelMat, 'Monitor_BasePad', 'plastic' );
	basePad.position.set( 0, 0.003, 0.01 );
	group.add( basePad );

	const basePlate = ctx.makeMesh( _createBeveledSlab( 0.26, 0.014, 0.19, 0.024, 0.004 ), aluminumMat, 'Monitor_StandBase', 'metal' );
	basePlate.position.set( 0, 0.013, 0.01 );
	group.add( basePlate );

	// Sweeping curved aluminum neck column
	const neckCurve = new CatmullRomCurve3( [
		new Vector3( 0, 0.015, - 0.045 ),
		new Vector3( 0, 0.105, - 0.072 ),
		new Vector3( 0, 0.225, - 0.058 ),
		new Vector3( 0, 0.295, - 0.020 )
	] );
	const neckGeo = new TubeGeometry( neckCurve, 16, 0.022, 10, false );
	neckGeo.scale( 1.9, 1.0, 0.48 );
	const neck = ctx.makeMesh( neckGeo, aluminumMat, 'Monitor_StandNeck', 'metal' );
	group.add( neck );

	// Rear VESA hinge hub
	const hinge = ctx.makeMesh( new CylinderGeometry( 0.022, 0.022, 0.072, 14 ), aluminumMat, 'Monitor_VesaHinge', 'metal' );
	hinge.rotation.z = Math.PI * 0.5;
	hinge.position.set( 0, 0.295, - 0.012 );
	group.add( hinge );

	// Ultra-thin tilted display panel assembly
	const panelGroup = new Group();
	panelGroup.name = 'Monitor_DisplayAssembly';
	panelGroup.position.set( 0, 0.305, 0.012 );
	panelGroup.rotation.x = - 0.06;

	const screenW = 0.64;
	const screenH = 0.365;
	const bezel = 0.012;
	const chinH = 0.024;
	const totalW = screenW + bezel * 2;
	const totalH = screenH + bezel + chinH;

	// Sculpted aluminum rear unibody housing
	const rearGeo = _createBeveledSlab( totalW, 0.016, totalH, 0.018, 0.005 );
	rearGeo.rotateX( Math.PI * 0.5 );
	const rearShell = ctx.makeMesh( rearGeo, aluminumMat, 'Monitor_RearShell', 'metal' );
	rearShell.position.set( 0, 0, - 0.008 );
	panelGroup.add( rearShell );

	// Slim matte front bezel frame
	const frameGeo = _createBeveledSlab( totalW - 0.004, 0.008, totalH - 0.004, 0.014, 0.002 );
	frameGeo.rotateX( Math.PI * 0.5 );
	const frontFrame = ctx.makeMesh( frameGeo, bezelMat, 'Monitor_FrontBezel', 'plastic' );
	frontFrame.position.set( 0, 0, 0.002 );
	panelGroup.add( frontFrame );

	// Active glowing UI display surface
	const displayY = ( chinH - bezel ) * 0.5;
	const display = ctx.makeMesh( new BoxGeometry( screenW, screenH, 0.004 ), screenMat, 'Monitor_DisplayPanel', 'emissive' );
	display.position.set( 0, displayY, 0.006 );
	panelGroup.add( display );

	// Subtle glossy cover glass over display
	const coverGlass = ctx.makeMesh( new BoxGeometry( screenW + 0.002, screenH + 0.002, 0.002 ), glassMat, 'Monitor_CoverGlass', 'glass' );
	coverGlass.position.set( 0, displayY, 0.0095 );
	panelGroup.add( coverGlass );

	// Crisp power status LED on lower-right chin
	const statusLed = ctx.makeMesh( new SphereGeometry( 0.003, 8, 6 ), screenMat, 'Monitor_StatusLED', 'emissive' );
	statusLed.position.set( totalW * 0.44, - totalH * 0.5 + chinH * 0.45, 0.007 );
	panelGroup.add( statusLed );

	group.add( panelGroup );

	return _finalizeProp( group, 'monitor', ctx );

}

/**
 * Builds an organically tapered stylized tree with a multi-branch wooden trunk (`wood` role)
 * and deterministic seeded clustered icosahedron/dodecahedron foliage canopy (`foliage` role),
 * with canopy vertices pre-transformed into tree-root local space (`y > 0`) for direct
 * `applyFoliageWind()` compatibility.
 *
 * @param {Object} [options={}] - Builder configuration `{ scale, seed, castShadow, receiveShadow, materials, name }`.
 * @return {Group} Grounded stylized tree prop group (`y = 0` base) with `dispose()` and `userData.bounds`.
 */
export function buildStylizedTree( options = {} ) {

	const ctx = _createBuildContext( options );
	const rng = Mulberry32( ctx.seed );
	const group = new Group();
	group.name = ctx.opts.name || 'StudioProp_StylizedTree';

	const barkMat = ctx.getMaterial( 'wood', 'treeBark', { color: 0x5d412d, roughness: 0.88, metalness: 0.0 } );

	const trunkH = 2.25 + rng() * 0.65;
	const baseR = 0.22 + rng() * 0.06;
	const leanX = ( rng() - 0.5 ) * 0.24;
	const leanZ = ( rng() - 0.5 ) * 0.24;

	// Flared root collar firmly grounded at y = 0
	const rootFlare = ctx.makeMesh( new CylinderGeometry( baseR * 0.78, baseR * 1.18, 0.36, 9 ), barkMat, 'Tree_RootFlare', 'wood' );
	rootFlare.position.set( 0, 0.18, 0 );
	group.add( rootFlare );

	// 3 gently curving tapered trunk segments
	const p0 = new Vector3( 0, 0.28, 0 );
	const p1 = new Vector3( leanX * 0.45, trunkH * 0.42, leanZ * 0.45 );
	const p2 = new Vector3( leanX * 0.92, trunkH * 0.76, leanZ * 0.92 );
	const p3 = new Vector3( leanX * 1.15, trunkH, leanZ * 1.15 );

	group.add( _makeStrut( baseR * 0.66, baseR * 0.82, p0.x, p0.y, p0.z, p1.x, p1.y, p1.z, 9, barkMat, 'Tree_TrunkLower', 'wood', ctx ) );
	group.add( _makeStrut( baseR * 0.50, baseR * 0.66, p1.x, p1.y, p1.z, p2.x, p2.y, p2.z, 8, barkMat, 'Tree_TrunkMid', 'wood', ctx ) );
	group.add( _makeStrut( baseR * 0.34, baseR * 0.50, p2.x, p2.y, p2.z, p3.x, p3.y, p3.z, 8, barkMat, 'Tree_TrunkUpper', 'wood', ctx ) );

	// 3 to 5 secondary angled limbs with canopy attachment anchors
	const branchCount = 3 + Math.floor( rng() * 3 );
	const canopyTargets = [
		{ x: p3.x, y: p3.y + 0.58, z: p3.z, r: 0.96 + rng() * 0.22 }
	];

	for ( let b = 0; b < branchCount; b ++ ) {

		const angle = ( b / branchCount ) * Math.PI * 2.0 + ( rng() - 0.5 ) * 0.55;
		const startT = 0.56 + rng() * 0.30;
		const startX = leanX * startT;
		const startY = trunkH * startT;
		const startZ = leanZ * startT;

		const reach = 0.68 + rng() * 0.44;
		const rise = 0.52 + rng() * 0.48;
		const endX = startX + Math.cos( angle ) * reach;
		const endY = startY + rise;
		const endZ = startZ + Math.sin( angle ) * reach;

		group.add( _makeStrut(
			baseR * 0.16, baseR * 0.34,
			startX, startY, startZ,
			endX, endY, endZ,
			7, barkMat, `Tree_Branch_${ b }`, 'wood', ctx
		) );

		canopyTargets.push( {
			x: endX + Math.cos( angle ) * 0.16,
			y: endY + 0.24,
			z: endZ + Math.sin( angle ) * 0.16,
			r: 0.66 + rng() * 0.26
		} );

	}

	// Add 3 accent upper canopy lobes for lush layered silhouette
	for ( let k = 0; k < 3; k ++ ) {

		const a = ( k / 3 ) * Math.PI * 2.0 + rng() * 0.9;
		const dist = 0.48 + rng() * 0.36;
		canopyTargets.push( {
			x: p3.x + Math.cos( a ) * dist,
			y: p3.y + 0.72 + rng() * 0.48,
			z: p3.z + Math.sin( a ) * dist,
			r: 0.54 + rng() * 0.22
		} );

	}

	// Build each canopy cluster with vertices baked in tree-root local space (y > 0) for applyFoliageWind
	for ( let c = 0; c < canopyTargets.length; c ++ ) {

		const spec = canopyTargets[ c ];
		const useDodeca = ( c % 2 ) === 1;
		const geo = useDodeca ? new DodecahedronGeometry( spec.r, 1 ) : new IcosahedronGeometry( spec.r, 1 );
		_sculptOrganicCanopy( geo, rng, 0.13 );

		const scaleY = 0.74 + rng() * 0.20;
		const scaleXZ = 0.92 + rng() * 0.18;
		geo.scale( scaleXZ, scaleY, scaleXZ );
		geo.rotateY( rng() * Math.PI * 2.0 );
		geo.translate( spec.x, spec.y, spec.z );

		const toneIdx = c % _FOLIAGE_PALETTE.length;
		const foliageMat = ctx.getMaterial( 'foliage', `canopy_${ toneIdx }`, {
			color: _FOLIAGE_PALETTE[ toneIdx ],
			roughness: 0.76,
			metalness: 0.0,
			flatShading: true
		} );

		const lobe = ctx.makeMesh( geo, foliageMat, `Tree_Canopy_${ c }`, 'foliage' );
		group.add( lobe );

	}

	return _finalizeProp( group, 'stylizedTree', ctx );

}

/**
 * Builds a classic fluted cast-iron cinema street lamp with a concrete plinth, decorative
 * collar rings, curved swan-neck arm, hanging lantern housing with glass enclosure & glowing
 * emissive lens (`emissive` role), plus `socket_light` / `userData.lightAnchor` metadata.
 *
 * @param {Object} [options={}] - Builder configuration `{ scale, seed, castShadow, receiveShadow, materials, name }`.
 * @return {Group} Grounded street lamp prop group (`y = 0` base) with `dispose()`, `userData.bounds`, and `userData.lightAnchor`.
 */
export function buildStreetLamp( options = {} ) {

	const ctx = _createBuildContext( options );
	const group = new Group();
	group.name = ctx.opts.name || 'StudioProp_StreetLamp';

	const concreteMat = ctx.getMaterial( 'concrete', 'lampPlinth', { color: 0x72767d, roughness: 0.84, metalness: 0.0 } );
	const ironMat = ctx.getMaterial( 'metal', 'castIron', { color: 0x262a30, roughness: 0.42, metalness: 0.82 } );
	const glassMat = ctx.getMaterial( 'glass', 'lanternGlass', {
		color: 0xf4f0e2,
		roughness: 0.14,
		metalness: 0.0,
		transparent: true,
		opacity: 0.36
	} );
	const lensMat = ctx.getMaterial( 'emissive', 'lanternGlow', {
		color: 0xfff5db,
		emissive: 0xffce78,
		emissiveIntensity: 3.8,
		roughness: 0.16,
		metalness: 0.0
	} );

	// Octagonal concrete curb foundation at y = 0
	const plinth = ctx.makeMesh( new CylinderGeometry( 0.16, 0.21, 0.32, 8 ), concreteMat, 'StreetLamp_Plinth', 'concrete' );
	plinth.position.set( 0, 0.16, 0 );
	group.add( plinth );

	// Cast-iron pedestal base + fluted tapered post
	const pedestal = ctx.makeMesh( new CylinderGeometry( 0.095, 0.145, 0.56, 12 ), ironMat, 'StreetLamp_Pedestal', 'metal' );
	pedestal.position.set( 0, 0.32 + 0.28, 0 );
	group.add( pedestal );

	const post = ctx.makeMesh( new CylinderGeometry( 0.048, 0.088, 2.95, 12 ), ironMat, 'StreetLamp_FlutedPost', 'metal' );
	post.position.set( 0, 0.88 + 1.475, 0 );
	group.add( post );

	// Decorative cast-iron collar rings along the post
	const ringHeights = [ 0.88, 2.35, 3.74 ];
	const ringRadii = [ 0.102, 0.074, 0.062 ];

	for ( let i = 0; i < ringHeights.length; i ++ ) {

		const ring = ctx.makeMesh( new TorusGeometry( ringRadii[ i ], 0.016, 8, 16 ), ironMat, `StreetLamp_Collar_${ i }`, 'metal' );
		ring.rotation.x = Math.PI * 0.5;
		ring.position.set( 0, ringHeights[ i ], 0 );
		group.add( ring );

	}

	// Curved swan-neck tubular arm + decorative lower scroll brace
	const neckCurve = new CatmullRomCurve3( [
		new Vector3( 0.0, 3.76, 0.0 ),
		new Vector3( 0.06, 4.18, 0.0 ),
		new Vector3( 0.42, 4.40, 0.0 ),
		new Vector3( 0.82, 4.28, 0.0 ),
		new Vector3( 0.90, 4.02, 0.0 )
	] );
	const arm = ctx.makeMesh( new TubeGeometry( neckCurve, 24, 0.032, 10, false ), ironMat, 'StreetLamp_SwanNeck', 'metal' );
	group.add( arm );

	const braceCurve = new CatmullRomCurve3( [
		new Vector3( 0.04, 3.38, 0.0 ),
		new Vector3( 0.26, 3.84, 0.0 ),
		new Vector3( 0.60, 4.26, 0.0 )
	] );
	const brace = ctx.makeMesh( new TubeGeometry( braceCurve, 14, 0.014, 8, false ), ironMat, 'StreetLamp_ScrollBrace', 'metal' );
	group.add( brace );

	// Lantern housing assembly hanging cleanly beneath arm tip
	const lx = 0.90;
	const ly = 3.98;

	const hoodProfile = [
		new Vector2( 0.175, - 0.04 ),
		new Vector2( 0.135, 0.015 ),
		new Vector2( 0.068, 0.075 ),
		new Vector2( 0.038, 0.115 ),
		new Vector2( 0.0, 0.13 )
	];
	const hood = ctx.makeMesh( new LatheGeometry( hoodProfile, 12 ), ironMat, 'StreetLamp_LanternHood', 'metal' );
	hood.position.set( lx, ly, 0 );
	group.add( hood );

	const glass = ctx.makeMesh( new CylinderGeometry( 0.128, 0.092, 0.28, 6 ), glassMat, 'StreetLamp_LanternGlass', 'glass' );
	glass.position.set( lx, ly - 0.18, 0 );
	group.add( glass );

	const lens = ctx.makeMesh( new SphereGeometry( 0.058, 14, 10 ), lensMat, 'StreetLamp_EmissiveLens', 'emissive' );
	lens.position.set( lx, ly - 0.16, 0 );
	group.add( lens );

	const bottomCap = ctx.makeMesh( new CylinderGeometry( 0.096, 0.042, 0.06, 6 ), ironMat, 'StreetLamp_LanternBase', 'metal' );
	bottomCap.position.set( lx, ly - 0.345, 0 );
	group.add( bottomCap );

	// 4 slender vertical lantern frame ribs
	for ( let r = 0; r < 4; r ++ ) {

		const a = ( r / 4 ) * Math.PI * 2.0 + Math.PI * 0.25;
		group.add( _makeStrut(
			0.008, 0.008,
			lx + Math.cos( a ) * 0.095, ly - 0.32, Math.sin( a ) * 0.095,
			lx + Math.cos( a ) * 0.134, ly - 0.03, Math.sin( a ) * 0.134,
			6, ironMat, `StreetLamp_LanternRib_${ r }`, 'metal', ctx
		) );

	}

	// Light attachment socket & metadata for SpotLight / PointLight rigging
	const anchorY = ly - 0.18;
	const lightSocket = new Object3D();
	lightSocket.name = 'socket_light';
	lightSocket.position.set( lx, anchorY, 0 );
	group.add( lightSocket );

	group.userData.lightAnchor = { x: lx, y: anchorY, z: 0 };
	group.userData.lightDirection = { x: 0, y: - 1, z: 0 };

	return _finalizeProp( group, 'streetLamp', ctx );

}

/**
 * Builds a sleek sculpted stylized coupe car with a beveled fastback body, greenhouse cabin
 * with tinted glass windows, 4 flared wheel arches + wheels with metallic rims, warm glowing
 * headlights, and crimson taillights.
 *
 * @param {Object} [options={}] - Builder configuration `{ scale, seed, castShadow, receiveShadow, materials, name }`.
 * @return {Group} Grounded stylized car prop group (`y = 0` tires) with `dispose()` and `userData.bounds`.
 */
export function buildStylizedCar( options = {} ) {

	const ctx = _createBuildContext( options );
	const group = new Group();
	group.name = ctx.opts.name || 'StudioProp_StylizedCar';

	const bodyMat = ctx.getMaterial( 'metal', 'coupePaint', { color: 0x2c5a82, roughness: 0.26, metalness: 0.62 } );
	const chromeMat = ctx.getMaterial( 'metal', 'alloyChrome', { color: 0xd0d6de, roughness: 0.20, metalness: 0.92 } );
	const trimMat = ctx.getMaterial( 'plastic', 'darkTrim', { color: 0x1e2026, roughness: 0.68, metalness: 0.05 } );
	const glassMat = ctx.getMaterial( 'glass', 'tintedCabin', {
		color: 0x1e303e,
		roughness: 0.10,
		metalness: 0.12,
		transparent: true,
		opacity: 0.72
	} );
	const headlightMat = ctx.getMaterial( 'emissive', 'headlight', {
		color: 0xfff8e4,
		emissive: 0xffebb8,
		emissiveIntensity: 3.5,
		roughness: 0.12,
		metalness: 0.0
	} );
	const taillightMat = ctx.getMaterial( 'emissive', 'taillight', {
		color: 0xff2c36,
		emissive: 0xe61420,
		emissiveIntensity: 3.1,
		roughness: 0.15,
		metalness: 0.0
	} );

	const bodyWidth = 1.62;
	const bevel = 0.055;

	// Sculpted lower coupe body silhouette extruded across X (+Z is front of car)
	const lowerProfile = new Shape();
	lowerProfile.moveTo( - 1.98, 0.30 );
	lowerProfile.lineTo( 1.92, 0.26 );
	lowerProfile.lineTo( 2.02, 0.44 );
	lowerProfile.lineTo( 1.94, 0.66 );
	lowerProfile.lineTo( 0.88, 0.82 );
	lowerProfile.lineTo( - 1.18, 0.86 );
	lowerProfile.lineTo( - 1.92, 0.82 );
	lowerProfile.lineTo( - 2.02, 0.56 );
	lowerProfile.closePath();

	const lowerGeo = new ExtrudeGeometry( lowerProfile, {
		depth: bodyWidth,
		bevelEnabled: true,
		bevelThickness: bevel,
		bevelSize: bevel,
		bevelSegments: 2
	} );
	lowerGeo.translate( 0, 0, - bodyWidth * 0.5 );
	lowerGeo.rotateY( - Math.PI * 0.5 );
	const lowerBody = ctx.makeMesh( lowerGeo, bodyMat, 'Car_LowerBody', 'metal' );
	group.add( lowerBody );

	// Greenhouse cabin glass volume (slightly narrower tapered fastback)
	const cabinProfile = new Shape();
	cabinProfile.moveTo( - 1.46, 0.82 );
	cabinProfile.lineTo( 0.82, 0.80 );
	cabinProfile.lineTo( 0.26, 1.26 );
	cabinProfile.lineTo( - 0.72, 1.28 );
	cabinProfile.closePath();

	const cabinWidth = 1.32;
	const cabinGeo = new ExtrudeGeometry( cabinProfile, {
		depth: cabinWidth,
		bevelEnabled: true,
		bevelThickness: 0.04,
		bevelSize: 0.03,
		bevelSegments: 2
	} );
	cabinGeo.translate( 0, 0, - cabinWidth * 0.5 );
	cabinGeo.rotateY( - Math.PI * 0.5 );
	const cabinGlass = ctx.makeMesh( cabinGeo, glassMat, 'Car_CabinGlass', 'glass' );
	group.add( cabinGlass );

	// Sculpted metallic roof cap & A/C structural pillars
	const roofGeo = _createBeveledSlab( 1.26, 0.065, 1.04, 0.14, 0.020 );
	const roof = ctx.makeMesh( roofGeo, bodyMat, 'Car_RoofPanel', 'metal' );
	roof.position.set( 0, 1.29, - 0.24 );
	group.add( roof );

	for ( const side of [ - 1, 1 ] ) {

		group.add( _makeStrut( 0.026, 0.030, side * 0.70, 0.82, 0.78, side * 0.62, 1.27, 0.24, 8, bodyMat, `Car_APillar_${ side < 0 ? 'L' : 'R' }`, 'metal', ctx ) );
		group.add( _makeStrut( 0.032, 0.040, side * 0.70, 0.84, - 1.38, side * 0.62, 1.28, - 0.72, 8, bodyMat, `Car_CPillar_${ side < 0 ? 'L' : 'R' }`, 'metal', ctx ) );

		// Wing mirrors
		const mirror = ctx.makeMesh( _createBeveledSlab( 0.15, 0.075, 0.09, 0.024, 0.012 ), bodyMat, `Car_Mirror_${ side < 0 ? 'L' : 'R' }`, 'metal' );
		mirror.position.set( side * 0.90, 0.87, 0.54 );
		group.add( mirror );

	}

	// Front & rear bumpers, radiator grille, and twin exhaust tips
	const frontBumper = ctx.makeMesh( _createBeveledSlab( 1.72, 0.13, 0.18, 0.04, 0.015 ), trimMat, 'Car_FrontBumper', 'plastic' );
	frontBumper.position.set( 0, 0.30, 1.98 );
	group.add( frontBumper );

	const rearBumper = ctx.makeMesh( _createBeveledSlab( 1.72, 0.14, 0.18, 0.04, 0.015 ), trimMat, 'Car_RearBumper', 'plastic' );
	rearBumper.position.set( 0, 0.33, - 1.98 );
	group.add( rearBumper );

	const grille = ctx.makeMesh( new BoxGeometry( 0.82, 0.16, 0.06 ), trimMat, 'Car_FrontGrille', 'plastic' );
	grille.position.set( 0, 0.50, 2.04 );
	group.add( grille );

	const grilleBar = ctx.makeMesh( new BoxGeometry( 0.78, 0.025, 0.072 ), chromeMat, 'Car_GrilleTrim', 'metal' );
	grilleBar.position.set( 0, 0.50, 2.045 );
	group.add( grilleBar );

	for ( const side of [ - 1, 1 ] ) {

		const exhaust = ctx.makeMesh( new CylinderGeometry( 0.036, 0.036, 0.14, 12 ), chromeMat, `Car_Exhaust_${ side < 0 ? 'L' : 'R' }`, 'metal' );
		exhaust.rotation.x = Math.PI * 0.5;
		exhaust.position.set( side * 0.50, 0.25, - 2.04 );
		group.add( exhaust );

		// Warm glowing headlights
		const headLight = ctx.makeMesh( _createBeveledSlab( 0.32, 0.10, 0.07, 0.025, 0.012 ), headlightMat, `Car_Headlight_${ side < 0 ? 'L' : 'R' }`, 'emissive' );
		headLight.rotation.x = Math.PI * 0.5;
		headLight.position.set( side * 0.58, 0.58, 2.02 );
		group.add( headLight );

		// Crimson glowing taillights
		const tailLight = ctx.makeMesh( _createBeveledSlab( 0.34, 0.09, 0.06, 0.02, 0.01 ), taillightMat, `Car_Taillight_${ side < 0 ? 'L' : 'R' }`, 'emissive' );
		tailLight.rotation.x = Math.PI * 0.5;
		tailLight.position.set( side * 0.58, 0.70, - 2.02 );
		group.add( tailLight );

	}

	// 4 wheel arches + rubber tires + metallic alloy rims grounded strictly at y = 0
	const wheelR = 0.34;
	const tireGeo = ctx.trackGeo( new CylinderGeometry( wheelR, wheelR, 0.22, 24 ) );
	tireGeo.rotateZ( Math.PI * 0.5 );

	const rimGeo = ctx.trackGeo( new CylinderGeometry( 0.21, 0.21, 0.232, 18 ) );
	rimGeo.rotateZ( Math.PI * 0.5 );

	const hubGeo = ctx.trackGeo( new CylinderGeometry( 0.055, 0.065, 0.246, 12 ) );
	hubGeo.rotateZ( Math.PI * 0.5 );

	const archGeo = ctx.trackGeo( new TorusGeometry( wheelR + 0.065, 0.042, 8, 16, Math.PI ) );
	archGeo.rotateY( Math.PI * 0.5 );

	const wheelPositions = [
		{ id: 'FL', x: - 0.84, z: 1.24 },
		{ id: 'FR', x: 0.84, z: 1.24 },
		{ id: 'RL', x: - 0.84, z: - 1.22 },
		{ id: 'RR', x: 0.84, z: - 1.22 }
	];

	for ( let i = 0; i < wheelPositions.length; i ++ ) {

		const w = wheelPositions[ i ];
		const tire = ctx.makeMesh( tireGeo, trimMat, `Car_Tire_${ w.id }`, 'plastic' );
		tire.position.set( w.x, wheelR, w.z );
		group.add( tire );

		const rim = ctx.makeMesh( rimGeo, chromeMat, `Car_Rim_${ w.id }`, 'metal' );
		rim.position.set( w.x, wheelR, w.z );
		group.add( rim );

		const hub = ctx.makeMesh( hubGeo, chromeMat, `Car_HubCap_${ w.id }`, 'metal' );
		hub.position.set( w.x, wheelR, w.z );
		group.add( hub );

		const arch = ctx.makeMesh( archGeo, trimMat, `Car_WheelArch_${ w.id }`, 'plastic' );
		arch.position.set( w.x > 0 ? 0.87 : - 0.87, wheelR + 0.01, w.z );
		group.add( arch );

	}

	return _finalizeProp( group, 'stylizedCar', ctx );

}

/**
 * Builds a recessed-panel wooden studio shipping crate with perimeter framing rails,
 * diagonal cross-bracing slats on all four sides, and stamped steel corner brackets.
 *
 * @param {Object} [options={}] - Builder configuration `{ scale, seed, castShadow, receiveShadow, materials, name }`.
 * @return {Group} Grounded shipping crate prop group (`y = 0` base) with `dispose()` and `userData.bounds`.
 */
export function buildCrate( options = {} ) {

	const ctx = _createBuildContext( options );
	const group = new Group();
	group.name = ctx.opts.name || 'StudioProp_Crate';

	const pineMat = ctx.getMaterial( 'wood', 'pineFrame', { color: 0xb68952, roughness: 0.68, metalness: 0.0 } );
	const panelMat = ctx.getMaterial( 'wood', 'pinePanel', { color: 0x997040, roughness: 0.76, metalness: 0.0 } );
	const steelMat = ctx.getMaterial( 'metal', 'cornerSteel', { color: 0x464c54, roughness: 0.42, metalness: 0.82 } );

	const size = 0.90;
	const half = size * 0.5;
	const frameW = 0.085;
	const recess = 0.032;

	// Recessed inner plank core
	const core = ctx.makeMesh( new BoxGeometry( size - recess * 2, size - recess * 2, size - recess * 2 ), panelMat, 'Crate_InnerCore', 'wood' );
	core.position.set( 0, half, 0 );
	group.add( core );

	// 12 outer perimeter framing battens forming real recessed faces
	const edgeXGeo = ctx.trackGeo( new BoxGeometry( size, frameW, frameW ) );
	const edgeYGeo = ctx.trackGeo( new BoxGeometry( frameW, size - frameW * 2, frameW ) );
	const edgeZGeo = ctx.trackGeo( new BoxGeometry( frameW, frameW, size - frameW * 2 ) );

	const offset = half - frameW * 0.5;
	let railIdx = 0;

	for ( const sy of [ - 1, 1 ] ) {

		for ( const sz of [ - 1, 1 ] ) {

			const rx = ctx.makeMesh( edgeXGeo, pineMat, `Crate_RailX_${ railIdx ++ }`, 'wood' );
			rx.position.set( 0, half + sy * offset, sz * offset );
			group.add( rx );

		}

		for ( const sx of [ - 1, 1 ] ) {

			const rz = ctx.makeMesh( edgeZGeo, pineMat, `Crate_RailZ_${ railIdx ++ }`, 'wood' );
			rz.position.set( sx * offset, half + sy * offset, 0 );
			group.add( rz );

		}

	}

	for ( const sx of [ - 1, 1 ] ) {

		for ( const sz of [ - 1, 1 ] ) {

			const ry = ctx.makeMesh( edgeYGeo, pineMat, `Crate_PostY_${ railIdx ++ }`, 'wood' );
			ry.position.set( sx * offset, half, sz * offset );
			group.add( ry );

		}

	}

	// Diagonal bracing slats across all 4 vertical faces + top lid cleat
	const diagLen = ( size - frameW * 2 ) * Math.SQRT2 - 0.03;
	const diagGeo = ctx.trackGeo( new BoxGeometry( diagLen, 0.072, 0.026 ) );

	const sides = [
		{ id: 'Front', x: 0, z: half - 0.022, rotY: 0 },
		{ id: 'Back', x: 0, z: - ( half - 0.022 ), rotY: Math.PI },
		{ id: 'Right', x: half - 0.022, z: 0, rotY: Math.PI * 0.5 },
		{ id: 'Left', x: - ( half - 0.022 ), z: 0, rotY: - Math.PI * 0.5 }
	];

	for ( let i = 0; i < sides.length; i ++ ) {

		const s = sides[ i ];
		const brace = ctx.makeMesh( diagGeo, pineMat, `Crate_DiagonalBrace_${ s.id }`, 'wood' );
		brace.position.set( s.x, half, s.z );
		brace.rotation.y = s.rotY;
		brace.rotation.z = Math.PI * 0.25;
		group.add( brace );

	}

	const lidCleat = ctx.makeMesh( new BoxGeometry( size - frameW * 2, 0.024, 0.08 ), pineMat, 'Crate_TopCleat', 'wood' );
	lidCleat.position.set( 0, size - 0.022, 0 );
	group.add( lidCleat );

	// 8 stamped steel corner reinforcement caps
	const bracketGeo = ctx.trackGeo( new BoxGeometry( 0.11, 0.11, 0.11 ) );
	const cornerOff = half - 0.048;
	let cIdx = 0;

	for ( const sx of [ - 1, 1 ] ) {

		for ( const sy of [ - 1, 1 ] ) {

			for ( const sz of [ - 1, 1 ] ) {

				const cap = ctx.makeMesh( bracketGeo, steelMat, `Crate_CornerBracket_${ cIdx ++ }`, 'metal' );
				cap.position.set( sx * cornerOff, half + sy * cornerOff, sz * cornerOff );
				group.add( cap );

			}

		}

	}

	return _finalizeProp( group, 'crate', ctx );

}

/**
 * Builds a tapered stylized ceramic planter with a rolled rim, dark soil disk, and
 * deterministically seeded radial arching botanical leaves (`foliage` role, ready for
 * `applyFoliageWind()`).
 *
 * @param {Object} [options={}] - Builder configuration `{ scale, seed, castShadow, receiveShadow, materials, name }`.
 * @return {Group} Grounded plant pot prop group (`y = 0` base) with `dispose()` and `userData.bounds`.
 */
export function buildPlantPot( options = {} ) {

	const ctx = _createBuildContext( options );
	const rng = Mulberry32( ctx.seed );
	const group = new Group();
	group.name = ctx.opts.name || 'StudioProp_PlantPot';

	const ceramicMat = ctx.getMaterial( 'concrete', 'ceramicPot', { color: 0xc97b59, roughness: 0.56, metalness: 0.0 } );
	const soilMat = ctx.getMaterial( 'wood', 'pottingSoil', { color: 0x3b2a1e, roughness: 0.94, metalness: 0.0 } );

	// Turned tapered ceramic planter with saucer foot & rolled lip
	const potProfile = [
		new Vector2( 0.0, 0.0 ),
		new Vector2( 0.115, 0.0 ),
		new Vector2( 0.122, 0.022 ),
		new Vector2( 0.116, 0.036 ),
		new Vector2( 0.168, 0.285 ),
		new Vector2( 0.180, 0.308 ),
		new Vector2( 0.178, 0.332 ),
		new Vector2( 0.156, 0.332 ),
		new Vector2( 0.148, 0.275 ),
		new Vector2( 0.0, 0.275 )
	];
	const pot = ctx.makeMesh( new LatheGeometry( potProfile, 26 ), ceramicMat, 'PlantPot_CeramicPlanter', 'concrete' );
	group.add( pot );

	// Organic soil mound disk inside planter
	const soil = ctx.makeMesh( new CylinderGeometry( 0.148, 0.142, 0.032, 20 ), soilMat, 'PlantPot_SoilDisk', 'wood' );
	soil.position.set( 0, 0.284, 0 );
	group.add( soil );

	// Radial phyllotactic arching stylized botanical leaves (inner upright + outer arching)
	const innerCount = 4 + Math.floor( rng() * 2 );
	const outerCount = 6 + Math.floor( rng() * 3 );
	const totalLeaves = innerCount + outerCount;
	const goldenAngle = 2.399963229728653;
	const baseAngle = rng() * Math.PI * 2.0;

	for ( let i = 0; i < totalLeaves; i ++ ) {

		const isInner = i < innerCount;
		const yaw = baseAngle + i * goldenAngle + ( rng() - 0.5 ) * 0.22;
		const leafLen = isInner ? ( 0.25 + rng() * 0.08 ) : ( 0.32 + rng() * 0.09 );
		const leafW = isInner ? ( 0.068 + rng() * 0.020 ) : ( 0.085 + rng() * 0.024 );
		const archH = isInner ? ( 0.36 + rng() * 0.09 ) : ( 0.24 + rng() * 0.07 );
		const droop = isInner ? ( 0.04 + rng() * 0.03 ) : ( 0.12 + rng() * 0.05 );

		const leafGeo = _createBotanicalLeafGeometry( leafLen, leafW, archH, droop, 8 );
		// Pre-transform into pot-root local space (y >= 0.28) so applyFoliageWind works out of the box
		leafGeo.rotateY( yaw );
		const radialOffset = isInner ? ( 0.015 + rng() * 0.02 ) : ( 0.045 + rng() * 0.03 );
		leafGeo.translate(
			Math.sin( yaw ) * radialOffset,
			0.285,
			Math.cos( yaw ) * radialOffset
		);

		const toneIdx = i % _FOLIAGE_PALETTE.length;
		const leafMat = ctx.getMaterial( 'foliage', `leaf_${ toneIdx }`, {
			color: _FOLIAGE_PALETTE[ toneIdx ],
			roughness: 0.48,
			metalness: 0.0
		} );

		const leaf = ctx.makeMesh( leafGeo, leafMat, `PlantPot_Leaf_${ i }`, 'foliage' );
		group.add( leaf );

	}

	return _finalizeProp( group, 'plantPot', ctx );

}

const StudioPropKit = /*@__PURE__*/ Object.freeze( {
	buildDesk,
	buildChair,
	buildBookshelf,
	buildLamp,
	buildMonitor,
	buildStylizedTree,
	buildStreetLamp,
	buildStylizedCar,
	buildCrate,
	buildPlantPot
} );

export { StudioPropKit };
export default StudioPropKit;
