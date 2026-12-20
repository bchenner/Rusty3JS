/**
 * Precision Multi-Part Modern Architectural & Industrial Design Cinema Asset Kit.
 *
 * Eliminates blobby low-poly primitives with chamfered silhouettes, recessed shadow-gap
 * reveals, high-segment double-walled optical crystal lathes, fluted stone monoliths,
 * machined gimbal rings, and forged bolted hearths — all calibrated to shine identically
 * across WebGL, WebGPU raster, and `WebGPUPathTracer`.
 *
 * Every builder returns a grounded (`min.y === 0`), multi-mesh, shadow-enabled `Group`
 * whose geometries carry valid outward normals, `uv`, and `uv2` (for `aoMap`), whose
 * micro-detail materials carry `userData.ptProcedural` (`1..6`), and with an idempotent
 * leak-free `.dispose()` method.
 *
 * 100% WebGL + WebGPU + PathTracer safe (imports strictly from `'three'` and `'./MicroDetailPBR.js'`).
 *
 * @module ModernArchitectureKit
 */

import {
	Box3,
	CylinderGeometry,
	ExtrudeGeometry,
	Float32BufferAttribute,
	Group,
	LatheGeometry,
	Mesh,
	MeshPhysicalMaterial,
	MeshStandardMaterial,
	Object3D,
	Shape,
	SphereGeometry,
	SplineCurve,
	Vector2,
	Vector3
} from 'three';

import { createMicroPBRMaterial } from './MicroDetailPBR.js';

const _TAU = Math.PI * 2;
const _box3 = /*@__PURE__*/ new Box3();
const _size = /*@__PURE__*/ new Vector3();
const _center = /*@__PURE__*/ new Vector3();

/**
 * Frozen catalog of all 4 precision architectural & industrial hero asset builders.
 *
 * @constant
 * @type {Readonly<Array<string>>}
 */
export const MODERN_ARCH_CATALOG = /*@__PURE__*/ Object.freeze( [
	'buildBrutalistGalleryPavilion',
	'buildOpticalCrystalStillLife',
	'buildKineticStudioSculpture',
	'buildIndustrialForgeHearth'
] );

// ---------------------------------------------------------------------------
// Precision Geometry Utilities (Chamfers, Flutes, Double-Wall Lathes, Box UVs)
// ---------------------------------------------------------------------------

/**
 * Computes world-scaled box-projected UVs using vertex/face normals so extruded chamfered
 * architectural geometry never suffers stretched side UVs, and populates `uv2` for `aoMap`.
 *
 * @private
 * @param {BufferGeometry} geo - Target geometry.
 * @param {number} [density=0.5] - UV cycles per world unit (meter).
 * @return {BufferGeometry} Same geometry with `normal`, `uv`, and `uv2`.
 */
function _applyBoxUVsAndUV2( geo, density = 0.5 ) {

	if ( ! geo.getAttribute( 'normal' ) ) {

		geo.computeVertexNormals();

	}

	const pos = geo.getAttribute( 'position' );
	const norm = geo.getAttribute( 'normal' );
	const count = pos.count;
	const uvArr = new Float32Array( count * 2 );

	for ( let i = 0; i < count; i ++ ) {

		const x = pos.getX( i );
		const y = pos.getY( i );
		const z = pos.getZ( i );
		const ax = Math.abs( norm.getX( i ) );
		const ay = Math.abs( norm.getY( i ) );
		const az = Math.abs( norm.getZ( i ) );

		let u;
		let v;

		if ( ay >= ax && ay >= az ) {

			u = x * density;
			v = z * density;

		} else if ( ax >= ay && ax >= az ) {

			u = z * density;
			v = y * density;

		} else {

			u = x * density;
			v = y * density;

		}

		uvArr[ i * 2 ] = u;
		uvArr[ i * 2 + 1 ] = v;

	}

	geo.setAttribute( 'uv', new Float32BufferAttribute( uvArr, 2 ) );
	geo.setAttribute( 'uv2', new Float32BufferAttribute( new Float32Array( uvArr ), 2 ) );
	return geo;

}

/**
 * Ensures any Three.js geometry carries valid normals, `uv`, and `uv2` (required for `aoMap`).
 *
 * @private
 * @param {BufferGeometry} geo - Target geometry.
 * @param {number} [uvScaleU=1] - Optional U multiplier.
 * @param {number} [uvScaleV=1] - Optional V multiplier.
 * @return {BufferGeometry} Same geometry with guaranteed `normal`, `uv`, and `uv2`.
 */
function _ensureUV2( geo, uvScaleU = 1, uvScaleV = 1 ) {

	if ( ! geo.getAttribute( 'normal' ) ) {

		geo.computeVertexNormals();

	}

	const uv = geo.getAttribute( 'uv' );

	if ( ! uv ) {

		return _applyBoxUVsAndUV2( geo, 0.5 );

	}

	if ( uvScaleU !== 1 || uvScaleV !== 1 ) {

		for ( let i = 0; i < uv.count; i ++ ) {

			uv.setXY( i, uv.getX( i ) * uvScaleU, uv.getY( i ) * uvScaleV );

		}

		uv.needsUpdate = true;

	}

	geo.setAttribute( 'uv2', uv.clone() );
	return geo;

}

/**
 * Creates a centered precision chamfered architectural box with exact outer dimensions
 * `width × height × depth`, crisp bevel highlights, and uniform box-projected `uv` + `uv2`.
 *
 * @private
 * @param {number} width - Outer X extent.
 * @param {number} height - Outer Y extent.
 * @param {number} depth - Outer Z extent.
 * @param {number} [bevel=0.014] - Chamfer bevel radius.
 * @param {number} [bevelSegments=2] - Bevel profile subdivisions.
 * @param {number} [uvDensity=0.5] - UV repeats per meter.
 * @return {BufferGeometry} Chamfered box geometry centered at origin.
 */
function _createChamferedBoxGeometry( width, height, depth, bevel = 0.014, bevelSegments = 2, uvDensity = 0.5 ) {

	const b = Math.max( 0.0008, Math.min( bevel, width * 0.24, height * 0.24, depth * 0.24 ) );
	const cw = Math.max( 1e-4, width - 2 * b );
	const ch = Math.max( 1e-4, height - 2 * b );
	const cd = Math.max( 1e-4, depth - 2 * b );

	const hw = cw * 0.5;
	const hh = ch * 0.5;
	const shape = new Shape();
	shape.moveTo( - hw, - hh );
	shape.lineTo( hw, - hh );
	shape.lineTo( hw, hh );
	shape.lineTo( - hw, hh );
	shape.closePath();

	const geo = new ExtrudeGeometry( shape, {
		depth: cd,
		bevelEnabled: true,
		bevelThickness: b,
		bevelSize: b,
		bevelOffset: 0,
		bevelSegments,
		curveSegments: 4
	} );

	geo.translate( 0, 0, - cd * 0.5 );
	geo.computeVertexNormals();
	return _applyBoxUVsAndUV2( geo, uvDensity );

}

/**
 * Creates a centered rounded-corner chamfered slab (stadium / architectural plinth / tray deck)
 * oriented flat in XZ (height along Y) with crisp upper/lower bevels and `uv` + `uv2`.
 *
 * @private
 * @param {number} width - Outer X extent.
 * @param {number} height - Outer Y thickness.
 * @param {number} depth - Outer Z extent.
 * @param {number} [cornerRadius=0.04] - Plan-view corner fillet radius.
 * @param {number} [bevel=0.006] - Vertical edge chamfer.
 * @param {number} [curveSegments=16] - Corner arc smoothness.
 * @param {number} [uvDensity=1.5] - UV repeats per meter.
 * @return {BufferGeometry} Chamfered rounded slab centered at origin.
 */
function _createChamferedRoundedSlabGeometry( width, height, depth, cornerRadius = 0.04, bevel = 0.006, curveSegments = 16, uvDensity = 1.5 ) {

	const b = Math.max( 0.0006, Math.min( bevel, width * 0.2, height * 0.28, depth * 0.2 ) );
	const cw = Math.max( 1e-4, width - 2 * b );
	const cd = Math.max( 1e-4, depth - 2 * b );
	const ch = Math.max( 1e-4, height - 2 * b );
	const r = Math.max( 0.001, Math.min( cornerRadius - b, cw * 0.45, cd * 0.45 ) );

	const hw = cw * 0.5;
	const hd = cd * 0.5;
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

	const geo = new ExtrudeGeometry( shape, {
		depth: ch,
		bevelEnabled: true,
		bevelThickness: b,
		bevelSize: b,
		bevelSegments: 2,
		curveSegments
	} );

	geo.translate( 0, 0, - ch * 0.5 );
	geo.rotateX( - Math.PI * 0.5 );
	geo.computeVertexNormals();
	return _applyBoxUVsAndUV2( geo, uvDensity );

}

/**
 * Creates a chamfered regular N-gon prism oriented with height along Y (e.g. octagonal
 * stone hearth plinths or precision hexagonal bolt heads).
 *
 * @private
 * @param {number} radius - Circumradius in XZ.
 * @param {number} height - Total Y height.
 * @param {number} [sides=8] - Polygon side count.
 * @param {number} [bevel=0.012] - Chamfer size.
 * @param {number} [uvDensity=0.8] - UV repeats per meter.
 * @return {BufferGeometry} Chamfered polygonal prism centered at origin.
 */
function _createChamferedPolygonPrismGeometry( radius, height, sides = 8, bevel = 0.012, uvDensity = 0.8 ) {

	const b = Math.max( 0.0005, Math.min( bevel, radius * 0.22, height * 0.26 ) );
	const cr = Math.max( 1e-4, radius - b );
	const ch = Math.max( 1e-4, height - 2 * b );

	const shape = new Shape();

	for ( let i = 0; i < sides; i ++ ) {

		const a = ( i / sides ) * _TAU + Math.PI / sides;
		const px = Math.cos( a ) * cr;
		const py = Math.sin( a ) * cr;
		if ( i === 0 ) shape.moveTo( px, py );
		else shape.lineTo( px, py );

	}

	shape.closePath();

	const geo = new ExtrudeGeometry( shape, {
		depth: ch,
		bevelEnabled: true,
		bevelThickness: b,
		bevelSize: b,
		bevelSegments: 2,
		curveSegments: 1
	} );

	geo.translate( 0, 0, - ch * 0.5 );
	geo.rotateX( - Math.PI * 0.5 );
	geo.computeVertexNormals();
	return _applyBoxUVsAndUV2( geo, uvDensity );

}

/**
 * Creates a watertight 72-segment precision-machined chamfered ring revolved around Y
 * with 45-degree beveled corners on all 4 inner/outer edges and guaranteed outward normals.
 *
 * @private
 * @param {number} outerR - Outer radius.
 * @param {number} innerR - Inner radius.
 * @param {number} height - Axial thickness along Y.
 * @param {number} [bevel=0.005] - Corner chamfer dimension.
 * @param {number} [radialSegments=72] - Circumferential smoothness.
 * @param {number} [uvScaleU=3] - Circumferential UV repeat.
 * @param {number} [uvScaleV=1] - Profile UV repeat.
 * @return {BufferGeometry} Watertight chamfered machined ring centered at origin.
 */
function _createChamferedRingGeometry( outerR, innerR, height, bevel = 0.005, radialSegments = 72, uvScaleU = 3, uvScaleV = 1 ) {

	const radialSpan = Math.max( 1e-3, outerR - innerR );
	const b = Math.max( 0.0005, Math.min( bevel, radialSpan * 0.28, height * 0.28 ) );
	const hh = height * 0.5;

	// Counter-clockwise closed cross-section in (r, y) ensures outward Three.js LatheGeometry normals
	const pts = [
		new Vector2( innerR + b, - hh ),
		new Vector2( outerR - b, - hh ),
		new Vector2( outerR, - hh + b ),
		new Vector2( outerR, hh - b ),
		new Vector2( outerR - b, hh ),
		new Vector2( innerR + b, hh ),
		new Vector2( innerR, hh - b ),
		new Vector2( innerR, - hh + b ),
		new Vector2( innerR + b, - hh )
	];

	const geo = new LatheGeometry( pts, radialSegments );
	geo.computeVertexNormals();
	return _ensureUV2( geo, uvScaleU, uvScaleV );

}

/**
 * Creates a watertight precision-machined chamfered cylinder/pin/rod revolved around Y.
 *
 * @private
 * @param {number} radius - Outer cylinder radius.
 * @param {number} height - Total height along Y.
 * @param {number} [bevel=0.004] - Top & bottom edge chamfer.
 * @param {number} [radialSegments=48] - Circumferential segments.
 * @return {BufferGeometry} Chamfered solid cylinder centered at origin.
 */
function _createChamferedCylinderGeometry( radius, height, bevel = 0.004, radialSegments = 48 ) {

	const b = Math.max( 0.0004, Math.min( bevel, radius * 0.3, height * 0.28 ) );
	const hh = height * 0.5;

	const pts = [
		new Vector2( 0.0001, - hh ),
		new Vector2( radius - b, - hh ),
		new Vector2( radius, - hh + b ),
		new Vector2( radius, hh - b ),
		new Vector2( radius - b, hh ),
		new Vector2( 0.0001, hh )
	];

	const geo = new LatheGeometry( pts, radialSegments );
	geo.computeVertexNormals();
	return _ensureUV2( geo, 2, 1 );

}

/**
 * Creates a fluted architectural cylinder/column drum with smooth concave classical flutes
 * and chamfered top/bottom rings for raking museum light.
 *
 * @private
 * @param {number} radius - Base radius.
 * @param {number} height - Column height along Y.
 * @param {number} [flutes=24] - Number of concave flutes around circumference.
 * @param {number} [fluteDepth=0.012] - Radial depth of each flute channel.
 * @param {number} [uvDensity=1.0] - UV scale factor.
 * @return {BufferGeometry} Fluted architectural drum centered at origin.
 */
function _createFlutedDrumGeometry( radius, height, flutes = 24, fluteDepth = 0.012, uvDensity = 1.0 ) {

	const radialSegments = Math.max( 72, flutes * 6 );
	const heightSegments = 16;
	const geo = new CylinderGeometry( radius, radius, height, radialSegments, heightSegments, false );
	const pos = geo.getAttribute( 'position' );
	const hh = height * 0.5;

	for ( let i = 0; i < pos.count; i ++ ) {

		const x = pos.getX( i );
		const y = pos.getY( i );
		const z = pos.getZ( i );
		const r = Math.hypot( x, z );

		if ( r > radius * 0.65 && Math.abs( y ) < hh - 1e-4 ) {

			const phi = Math.atan2( z, x );
			// Smooth vertical fade near top & bottom collars for crisp architectural flute stops
			const edgeDist = ( hh - Math.abs( y ) ) / Math.max( 0.04, height * 0.12 );
			const env = Math.max( 0, Math.min( 1, edgeDist ) );
			const smoothEnv = env * env * ( 3 - 2 * env );

			// Scalloped concave flute channels with crisp narrow fillets between them
			const wave = Math.cos( phi * flutes );
			const concave = Math.pow( Math.max( 0, 0.5 + 0.5 * wave ), 0.65 );
			const targetR = radius - fluteDepth * concave * smoothEnv;
			const scale = targetR / r;
			pos.setXYZ( i, x * scale, y, z * scale );

		}

	}

	pos.needsUpdate = true;
	geo.computeVertexNormals();
	return _ensureUV2( geo, 2 * uvDensity, uvDensity );

}

/**
 * Creates a smooth double-walled `SplineCurve`-lathed blown optical crystal vessel so
 * raytraced & WebGPU refraction bends light realistically through thick crystal glass walls.
 *
 * @private
 * @param {Array<Vector2>} outerControlPts - Exterior silhouette `(r, y)` from bottom base edge up to lip.
 * @param {Array<Vector2>} innerControlPts - Interior cavity `(r, y)` from lip down to inner punt floor.
 * @param {number} [radialSegments=72] - Lathe radial resolution.
 * @param {number} [profileDivisions=36] - Spline sampling density per wall.
 * @return {BufferGeometry} Watertight double-walled optical glass geometry (`min.y === 0`).
 */
function _createDoubleWallCrystalLathe( outerControlPts, innerControlPts, radialSegments = 72, profileDivisions = 36 ) {

	const outerCurve = new SplineCurve( outerControlPts );
	const innerCurve = new SplineCurve( innerControlPts );

	const outerPts = outerCurve.getPoints( profileDivisions );
	const innerPts = innerCurve.getPoints( profileDivisions );

	const baseY = outerPts[ 0 ].y;
	const innerFloorY = innerPts[ innerPts.length - 1 ].y;

	const pts = [ new Vector2( 0.0001, baseY ) ];

	for ( let i = 0; i < outerPts.length; i ++ ) {

		pts.push( new Vector2( Math.max( 0.0004, outerPts[ i ].x ), outerPts[ i ].y ) );

	}

	// Rounded polished optical crystal lip connecting outer wall to inner cavity wall
	const lipOuter = outerPts[ outerPts.length - 1 ];
	const lipInner = innerPts[ 0 ];
	const lipMidR = ( lipOuter.x + lipInner.x ) * 0.5;
	const lipThickness = Math.max( 0.002, Math.abs( lipOuter.x - lipInner.x ) );
	const lipTopY = Math.max( lipOuter.y, lipInner.y ) + lipThickness * 0.45;
	pts.push( new Vector2( lipMidR, lipTopY ) );

	for ( let i = 0; i < innerPts.length; i ++ ) {

		pts.push( new Vector2( Math.max( 0.0004, innerPts[ i ].x ), innerPts[ i ].y ) );

	}

	pts.push( new Vector2( 0.0001, innerFloorY ) );

	const geo = new LatheGeometry( pts, radialSegments );
	geo.computeVertexNormals();
	return _ensureUV2( geo, 1, 1 );

}

/**
 * Creates a faceted cut-crystal hexagonal optical prism / diamond stone with razor-sharp
 * non-indexed flat facets for crisp caustics and dispersion.
 *
 * @private
 * @param {number} radius - Girdle circumradius.
 * @param {number} height - Total prism height.
 * @return {BufferGeometry} Non-indexed faceted hexagonal optical crystal (`min.y === 0`).
 */
function _createCutCrystalPrismGeometry( radius, height ) {

	const pts = [
		new Vector2( 0.0001, 0 ),
		new Vector2( radius * 0.58, 0 ),
		new Vector2( radius * 0.88, height * 0.16 ),
		new Vector2( radius, height * 0.46 ),
		new Vector2( radius * 0.94, height * 0.68 ),
		new Vector2( radius * 0.64, height * 0.90 ),
		new Vector2( radius * 0.34, height ),
		new Vector2( 0.0001, height )
	];

	const indexed = new LatheGeometry( pts, 6 );
	const geo = indexed.toNonIndexed();
	indexed.dispose();
	geo.computeVertexNormals();
	return _ensureUV2( geo, 1, 1 );

}

/**
 * Creates a precision chamfered hex bolt (6-sided chamfered head + circular washer flange).
 *
 * @private
 * @param {number} [headRadius=0.024] - Hex head circumradius.
 * @param {number} [headHeight=0.018] - Hex head height.
 * @return {BufferGeometry} Chamfered hex bolt head centered at Y=0 base.
 */
function _createChamferedHexBoltGeometry( headRadius = 0.024, headHeight = 0.018 ) {

	const geo = _createChamferedPolygonPrismGeometry( headRadius, headHeight, 6, Math.min( 0.004, headHeight * 0.25 ), 8.0 );
	geo.translate( 0, headHeight * 0.5, 0 );
	return geo;

}

// ---------------------------------------------------------------------------
// Per-Build Resource Context & Grounding Finalizer
// ---------------------------------------------------------------------------

/**
 * Creates a build context tracking owned geometries, materials, and MicroDetailPBR assets
 * for idempotent leak-free `.dispose()`, while honoring caller `options.materials` overrides.
 *
 * @private
 * @param {Object} [options={}] - Builder options.
 * @return {Object} Build context helper.
 */
function _createArchContext( options = {} ) {

	const opts = options || {};
	const castShadow = opts.castShadow !== undefined ? Boolean( opts.castShadow ) : true;
	const receiveShadow = opts.receiveShadow !== undefined ? Boolean( opts.receiveShadow ) : true;
	const scale = opts.scale !== undefined ? Math.max( 1e-4, Number( opts.scale ) ) : 1.0;
	const seed = ( opts.seed !== undefined ? opts.seed : 42 ) >>> 0;
	const textureSize = opts.textureSize !== undefined ? Math.max( 32, Math.floor( opts.textureSize ) ) : 512;
	const overrides = opts.materials || {};

	const ownedGeometries = new Set();
	const ownedMaterials = new Set();
	const microCache = new Map();

	function getMicroMaterial( role, presetName, pbrOpts = {} ) {

		if ( overrides[ role ] ) return overrides[ role ];

		const cacheKey = `${ role }:${ presetName }:${ pbrOpts.cacheTag || '' }`;
		if ( microCache.has( cacheKey ) ) return microCache.get( cacheKey );

		const mat = createMicroPBRMaterial( presetName, Object.assign( {
			size: textureSize,
			seed
		}, pbrOpts ) );
		mat.name = `ModernArch_${ role }_${ presetName }`;
		microCache.set( cacheKey, mat );
		ownedMaterials.add( mat );
		return mat;

	}

	function getCustomMaterial( role, cacheKey, factory ) {

		if ( overrides[ role ] ) return overrides[ role ];
		if ( microCache.has( cacheKey ) ) return microCache.get( cacheKey );

		const mat = factory();
		microCache.set( cacheKey, mat );
		ownedMaterials.add( mat );
		return mat;

	}

	function trackGeo( geo ) {

		ownedGeometries.add( geo );
		return geo;

	}

	function makeMesh( geo, mat, name, role, shadowCast = castShadow, shadowReceive = receiveShadow ) {

		ownedGeometries.add( geo );
		if ( ! geo.getAttribute( 'uv2' ) ) _ensureUV2( geo );

		const mesh = new Mesh( geo, mat );
		mesh.name = name;
		mesh.userData.role = role;
		mesh.castShadow = shadowCast;
		mesh.receiveShadow = shadowReceive;
		return mesh;

	}

	function addSocket( parent, socketName, x, y, z, rotY = 0 ) {

		const fullName = socketName.startsWith( 'socket_' ) ? socketName : `socket_${ socketName }`;
		const s = new Object3D();
		s.name = fullName;
		s.position.set( x, y, z );
		s.rotation.y = rotY;
		s.userData.isSocket = true;
		parent.add( s );
		return s;

	}

	return {
		opts,
		castShadow,
		receiveShadow,
		scale,
		seed,
		textureSize,
		ownedGeometries,
		ownedMaterials,
		getMicroMaterial,
		getCustomMaterial,
		trackGeo,
		makeMesh,
		addSocket
	};

}

/**
 * Grounds a completed asset group so its local `Box3.min.y === 0`, applies uniform `scale`,
 * computes mesh & triangle stats, and attaches an idempotent `.dispose()` method that frees
 * all owned geometries, materials, and synthesized MicroDetailPBR textures.
 *
 * @private
 * @param {Group} group - Assembled root group.
 * @param {string} assetType - Builder identifier.
 * @param {Object} ctx - Build context.
 * @return {Group} Finalized grounded hero asset group.
 */
function _finalizeArchAsset( group, assetType, ctx ) {

	group.updateMatrixWorld( true );
	_box3.setFromObject( group );

	if ( ! _box3.isEmpty() && Math.abs( _box3.min.y ) > 1e-6 ) {

		const offsetY = - _box3.min.y;

		for ( let i = 0; i < group.children.length; i ++ ) {

			group.children[ i ].position.y += offsetY;

		}

		if ( group.userData.fireAnchor && group.userData.fireAnchor.isVector3 ) {

			group.userData.fireAnchor.y += offsetY;

		}

	}

	if ( ctx.scale !== 1 ) {

		group.scale.setScalar( ctx.scale );

		if ( group.userData.fireAnchor && group.userData.fireAnchor.isVector3 ) {

			group.userData.fireAnchor.multiplyScalar( ctx.scale );

		}

	}

	group.updateMatrixWorld( true );
	_box3.setFromObject( group );
	_box3.getSize( _size );
	_box3.getCenter( _center );

	let meshCount = 0;
	let triangleCount = 0;

	group.traverse( ( obj ) => {

		if ( obj.isMesh && obj.geometry ) {

			meshCount ++;
			const idx = obj.geometry.getIndex();
			const pos = obj.geometry.getAttribute( 'position' );
			triangleCount += idx ? Math.floor( idx.count / 3 ) : ( pos ? Math.floor( pos.count / 3 ) : 0 );

		}

	} );

	group.userData.assetType = assetType;
	group.userData.architectureKit = {
		assetType,
		meshCount,
		triangleCount,
		bounds: {
			minY: _box3.min.y,
			maxY: _box3.max.y,
			width: _size.x,
			height: _size.y,
			depth: _size.z
		}
	};

	let disposed = false;

	group.dispose = function () {

		if ( disposed ) return;
		disposed = true;

		for ( const geo of ctx.ownedGeometries ) {

			geo.dispose();

		}

		for ( const mat of ctx.ownedMaterials ) {

			mat.dispose();

		}

		ctx.ownedGeometries.clear();
		ctx.ownedMaterials.clear();

	};

	return group;

}

// ---------------------------------------------------------------------------
// 1. Brutalist Gallery Pavilion (Tadao Ando Museum Atrium)
// ---------------------------------------------------------------------------

/**
 * Builds a museum-grade Tadao Ando Brutalist Gallery Pavilion (`min.y === 0`) featuring:
 * - Precision travertine ashlar floor (`TRAVERTINE_ASHLAR`, `ptProcedural = 1`) with inlaid
 *   brushed-bronze expansion joint strips.
 * - Multi-panel board-formed concrete rear & wing walls (`BOARD_FORMED_CONCRETE`, `ptProcedural = 2`)
 *   with recessed architectural vertical shadow-gap reveals and cantilevered concrete plinth ledge.
 * - Overhead chamfered louvered architectural skylight beams (`6..8` slats) casting dramatic
 *   sunlight-and-shadow bars across the concrete wall and floor.
 * - Fluted stone & dark walnut hero display plinth (`DARK_WALNUT_WOOD`, `ptProcedural = 4`) with
 *   chamfered brushed-bronze apron rail and recessed floating shadow base.
 * - Optional warm recessed architectural wall-wash accent strip (`emissive` alcove light).
 *
 * @param {Object} [options={}] - Pavilion configuration.
 * @param {string} [options.name='BrutalistGalleryPavilion'] - Root group name.
 * @param {number} [options.width=7.4] - Atrium interior/exterior width (X).
 * @param {number} [options.depth=5.8] - Atrium depth (Z).
 * @param {number} [options.height=4.0] - Atrium ceiling height (Y).
 * @param {number} [options.louverCount=7] - Overhead skylight louver beam count (`6..10`).
 * @param {boolean} [options.includeDisplayTable=true] - Include central fluted stone & walnut plinth.
 * @param {boolean} [options.accentLight=true] - Include warm recessed architectural wall-wash emissive strip.
 * @param {number} [options.textureSize=512] - MicroDetailPBR map resolution.
 * @param {number} [options.seed=42] - Deterministic texture seed.
 * @param {number} [options.scale=1] - Uniform scale multiplier.
 * @param {Object} [options.materials] - Optional role overrides (`floor`, `wall`, `walnut`, `bronze`, `titanium`, `reveal`, `accent`).
 * @return {Group} Grounded multi-part museum gallery pavilion with `socket_plinth_top` and `.dispose()`.
 */
export function buildBrutalistGalleryPavilion( options = {} ) {

	const ctx = _createArchContext( options );
	const opts = ctx.opts;

	const width = Math.max( 4.0, Number( opts.width ) || 7.4 );
	const depth = Math.max( 3.6, Number( opts.depth ) || 5.8 );
	const height = Math.max( 2.8, Number( opts.height ) || 4.0 );
	const louverCount = Math.max( 6, Math.min( 10, Math.floor( opts.louverCount !== undefined ? opts.louverCount : 7 ) ) );
	const includeDisplayTable = opts.includeDisplayTable !== false;
	const accentLight = opts.accentLight !== false;

	const group = new Group();
	group.name = opts.name || 'BrutalistGalleryPavilion';

	// Calibrated Micro-Detail PBR Materials (with WebGPUPathTracer ptProcedural IDs)
	const travertineMat = ctx.getMicroMaterial( 'floor', 'TRAVERTINE_ASHLAR', {
		repeat: [ 2, 2 ],
		detailScale: 1
	} );
	const concreteMat = ctx.getMicroMaterial( 'wall', 'BOARD_FORMED_CONCRETE', {
		repeat: [ 2, 1 ],
		detailScale: 1
	} );
	const walnutMat = ctx.getMicroMaterial( 'walnut', 'DARK_WALNUT_WOOD', {
		repeat: [ 2, 1 ],
		detailScale: 1
	} );
	const bronzeMat = ctx.getMicroMaterial( 'bronze', 'HAMMERED_ANTIQUE_BRONZE', {
		repeat: [ 2, 2 ],
		detailScale: 1
	} );
	const titaniumMat = ctx.getMicroMaterial( 'titanium', 'BRUSHED_TITANIUM', {
		repeat: [ 2, 2 ],
		color: 0xd6c7b2, // warm brushed champagne-bronze alloy sheen
		detailScale: 1
	} );
	const shadowGapMat = ctx.getCustomMaterial( 'reveal', 'shadowGapReveal', () => new MeshStandardMaterial( {
		name: 'ModernArch_ShadowGap',
		color: 0x16171a,
		roughness: 0.92,
		metalness: 0.12
	} ) );
	const accentStripMat = ctx.getCustomMaterial( 'accent', 'wallWashAccent', () => new MeshStandardMaterial( {
		name: 'ModernArch_WallWashStrip',
		color: 0xffe8c8,
		emissive: 0xffb76b,
		emissiveIntensity: 3.2,
		roughness: 0.25,
		metalness: 0.0,
		toneMapped: false
	} ) );

	const floorThickness = 0.09;
	const floorTopY = floorThickness;
	const halfW = width * 0.5;
	const halfD = depth * 0.5;

	// 1. Precision Travertine Ashlar Floor split into 3×2 chamfered bays with inlaid bronze expansion joints
	const bayCols = 3;
	const bayRows = 2;
	const jointGap = 0.018;
	const slabW = ( width - jointGap * ( bayCols - 1 ) ) / bayCols;
	const slabD = ( depth - jointGap * ( bayRows - 1 ) ) / bayRows;

	const floorSlabGeo = ctx.trackGeo( _createChamferedBoxGeometry( slabW, floorThickness, slabD, 0.008, 2, 0.45 ) );

	for ( let r = 0; r < bayRows; r ++ ) {

		const cz = - halfD + slabD * 0.5 + r * ( slabD + jointGap );

		for ( let c = 0; c < bayCols; c ++ ) {

			const cx = - halfW + slabW * 0.5 + c * ( slabW + jointGap );
			const slab = ctx.makeMesh( floorSlabGeo, travertineMat, `TravertineFloorSlab_${ r }_${ c }`, 'floor', false, true );
			slab.position.set( cx, floorThickness * 0.5, cz );
			group.add( slab );

		}

	}

	// Dark sub-slab backing under joints + inlaid brushed-bronze expansion joint strips
	const subFloorGeo = ctx.trackGeo( _createChamferedBoxGeometry( width - 0.02, floorThickness * 0.72, depth - 0.02, 0.004, 1, 0.25 ) );
	const subFloor = ctx.makeMesh( subFloorGeo, shadowGapMat, 'FloorSubBase', 'reveal', false, true );
	subFloor.position.set( 0, floorThickness * 0.36, 0 );
	group.add( subFloor );

	const xJointGeo = ctx.trackGeo( _createChamferedBoxGeometry( jointGap * 0.86, 0.012, depth - 0.06, 0.002, 1, 2.0 ) );

	for ( let c = 1; c < bayCols; c ++ ) {

		const jx = - halfW + c * slabW + ( c - 0.5 ) * jointGap;
		const strip = ctx.makeMesh( xJointGeo, bronzeMat, `FloorBronzeExpansionJoint_X_${ c }`, 'trim', false, true );
		strip.position.set( jx, floorTopY - 0.0045, 0 );
		group.add( strip );

	}

	const zJointGeo = ctx.trackGeo( _createChamferedBoxGeometry( width - 0.06, 0.012, jointGap * 0.86, 0.002, 1, 2.0 ) );
	const zStrip = ctx.makeMesh( zJointGeo, bronzeMat, 'FloorBronzeExpansionJoint_Z_0', 'trim', false, true );
	zStrip.position.set( 0, floorTopY - 0.0045, 0 );
	group.add( zStrip );

	// 2. Monumental Tadao Ando Board-Formed Concrete Rear Wall with 3 Monolith Panels + Vertical Shadow-Gap Reveals
	const wallThick = 0.28;
	const wallBackZ = - halfD + wallThick * 0.5;
	const baseRevealH = 0.045;
	const panelH = height - baseRevealH;
	const revealGap = 0.055;
	const sidePanelW = ( width - revealGap * 2 ) * 0.28;
	const centerPanelW = width - sidePanelW * 2 - revealGap * 2;

	// Continuous recessed structural concrete/shadow-gap backer behind reveals & base shadow line
	const rearBackerGeo = ctx.trackGeo( _createChamferedBoxGeometry( width - 0.08, height - 0.04, wallThick * 0.55, 0.006, 1, 0.4 ) );
	const rearBacker = ctx.makeMesh( rearBackerGeo, shadowGapMat, 'RearWall_ShadowGapBacker', 'reveal' );
	rearBacker.position.set( 0, floorTopY + height * 0.5, wallBackZ - wallThick * 0.16 );
	group.add( rearBacker );

	const leftRearGeo = ctx.trackGeo( _createChamferedBoxGeometry( sidePanelW, panelH, wallThick, 0.016, 2, 0.36 ) );
	const centerRearGeo = ctx.trackGeo( _createChamferedBoxGeometry( centerPanelW, panelH, wallThick, 0.016, 2, 0.36 ) );

	const leftRear = ctx.makeMesh( leftRearGeo, concreteMat, 'RearWall_ConcretePanel_Left', 'wall' );
	leftRear.position.set( - halfW + sidePanelW * 0.5, floorTopY + baseRevealH + panelH * 0.5, wallBackZ );
	group.add( leftRear );

	const centerRear = ctx.makeMesh( centerRearGeo, concreteMat, 'RearWall_ConcretePanel_Center', 'wall' );
	centerRear.position.set( 0, floorTopY + baseRevealH + panelH * 0.5, wallBackZ );
	group.add( centerRear );

	const rightRear = ctx.makeMesh( leftRearGeo, concreteMat, 'RearWall_ConcretePanel_Right', 'wall' );
	rightRear.position.set( halfW - sidePanelW * 0.5, floorTopY + baseRevealH + panelH * 0.5, wallBackZ );
	group.add( rightRear );

	// Architectural Concrete Wing Buttress Walls (Left & Right framing piers with shadow-gap base)
	const wingDepth = depth * 0.78;
	const wingThick = 0.28;
	const wingGeo = ctx.trackGeo( _createChamferedBoxGeometry( wingThick, panelH, wingDepth, 0.016, 2, 0.36 ) );
	const wingBaseGeo = ctx.trackGeo( _createChamferedBoxGeometry( wingThick - 0.06, baseRevealH + 0.01, wingDepth - 0.08, 0.004, 1, 0.4 ) );

	for ( let side = - 1; side <= 1; side += 2 ) {

		const tag = side < 0 ? 'West' : 'East';
		const wx = side * ( halfW - wingThick * 0.5 );
		const wz = - halfD + wallThick + wingDepth * 0.5 - 0.04;

		const wing = ctx.makeMesh( wingGeo, concreteMat, `WingWall_Concrete_${ tag }`, 'wall' );
		wing.position.set( wx, floorTopY + baseRevealH + panelH * 0.5, wz );
		group.add( wing );

		const wingBase = ctx.makeMesh( wingBaseGeo, shadowGapMat, `WingWall_ShadowReveal_${ tag }`, 'reveal' );
		wingBase.position.set( wx, floorTopY + baseRevealH * 0.5, wz );
		group.add( wingBase );

	}

	// Cantilevered Architectural Concrete Plinth Ledge along rear monolith wall
	const ledgeW = centerPanelW + 0.42;
	const ledgeH = 0.24;
	const ledgeD = 0.54;
	const ledgeY = floorTopY + 0.46;
	const ledgeZ = wallBackZ + wallThick * 0.5 + ledgeD * 0.5 - 0.02;

	const ledgeGeo = ctx.trackGeo( _createChamferedBoxGeometry( ledgeW, ledgeH, ledgeD, 0.014, 2, 0.45 ) );
	const ledge = ctx.makeMesh( ledgeGeo, concreteMat, 'RearWall_ConcretePlinthLedge', 'wall' );
	ledge.position.set( 0, ledgeY, ledgeZ );
	group.add( ledge );

	// Underside shadow reveal support corbel beneath cantilevered ledge
	const corbelGeo = ctx.trackGeo( _createChamferedBoxGeometry( ledgeW - 0.16, 0.34, ledgeD * 0.52, 0.008, 1, 0.4 ) );
	const corbel = ctx.makeMesh( corbelGeo, shadowGapMat, 'RearWall_PlinthShadowCove', 'reveal' );
	corbel.position.set( 0, floorTopY + 0.17, wallBackZ + wallThick * 0.5 + ledgeD * 0.26 );
	group.add( corbel );

	// Optional Warm Recessed Architectural Wall-Wash Accent Strip inside rear reveals & plinth cove
	if ( accentLight ) {

		const coveLightGeo = ctx.trackGeo( _createChamferedBoxGeometry( ledgeW - 0.22, 0.024, 0.032, 0.004, 1, 1.0 ) );
		const coveLight = ctx.makeMesh( coveLightGeo, accentStripMat, 'Accent_WallWashCoveStrip', 'emissive', false, false );
		coveLight.position.set( 0, ledgeY - ledgeH * 0.5 - 0.012, ledgeZ + ledgeD * 0.24 );
		group.add( coveLight );

		// Subtle vertical alcove wash strips inside the two rear shadow-gap reveals
		const vertLightGeo = ctx.trackGeo( _createChamferedBoxGeometry( 0.020, height * 0.72, 0.022, 0.003, 1, 1.0 ) );

		for ( let side = - 1; side <= 1; side += 2 ) {

			const rx = side * ( centerPanelW * 0.5 + revealGap * 0.5 );
			const vStrip = ctx.makeMesh( vertLightGeo, accentStripMat, `Accent_VerticalRevealLight_${ side < 0 ? 'L' : 'R' }`, 'emissive', false, false );
			vStrip.position.set( rx, floorTopY + height * 0.52, wallBackZ + wallThick * 0.12 );
			group.add( vStrip );

		}

	}

	// 3. Overhead Perimeter Lintel Beams + Chamfered Louvered Architectural Skylight Slats
	const lintelH = 0.26;
	const lintelW = 0.28;
	const topY = floorTopY + height;
	const frontBeamZ = halfD - 0.48;
	const rearBeamZ = wallBackZ + wallThick * 0.5 + 0.14;
	const roofSpanZ = frontBeamZ - rearBeamZ;

	// Left & Right side lintel carrier beams supporting the louvers
	const sideLintelGeo = ctx.trackGeo( _createChamferedBoxGeometry( lintelW, lintelH, depth - 0.28, 0.014, 2, 0.4 ) );

	for ( let side = - 1; side <= 1; side += 2 ) {

		const sl = ctx.makeMesh( sideLintelGeo, concreteMat, `RoofLintel_Side_${ side < 0 ? 'W' : 'E' }`, 'ceiling' );
		sl.position.set( side * ( halfW - lintelW * 0.5 ), topY + lintelH * 0.45, - 0.04 );
		group.add( sl );

	}

	// Front architectural concrete header beam
	const frontLintelGeo = ctx.trackGeo( _createChamferedBoxGeometry( width, lintelH * 1.15, 0.30, 0.015, 2, 0.4 ) );
	const frontLintel = ctx.makeMesh( frontLintelGeo, concreteMat, 'RoofLintel_FrontHeader', 'ceiling' );
	frontLintel.position.set( 0, topY + lintelH * 0.45, frontBeamZ + 0.16 );
	group.add( frontLintel );

	// Louvered skylight slats spanning X (casts crisp architectural light-and-shadow bars!)
	const louverLen = width - lintelW * 1.85;
	const louverH = 0.24;
	const louverD = 0.095;
	const louverGeo = ctx.trackGeo( _createChamferedBoxGeometry( louverLen, louverH, louverD, 0.012, 2, 0.55 ) );
	const louverTrimGeo = ctx.trackGeo( _createChamferedBoxGeometry( louverLen - 0.04, 0.018, louverD * 0.72, 0.003, 1, 1.5 ) );

	for ( let i = 0; i < louverCount; i ++ ) {

		const t = ( i + 0.5 ) / louverCount;
		const lz = rearBeamZ + t * roofSpanZ;
		const slat = ctx.makeMesh( louverGeo, concreteMat, `SkylightLouverBeam_${ i }`, 'ceiling' );
		slat.position.set( 0, topY + lintelH * 0.45, lz );
		group.add( slat );

		// Warm walnut soffit inlay on underside of every skylight louver
		const inlay = ctx.makeMesh( louverTrimGeo, walnutMat, `SkylightLouverSoffit_${ i }`, 'wood' );
		inlay.position.set( 0, topY + lintelH * 0.45 - louverH * 0.5 - 0.006, lz );
		group.add( inlay );

	}

	// 4. Hero Fluted Stone & Dark Walnut Gallery Display Table / Plinth
	const tableZ = 0.32;
	let plinthTopY = floorTopY;

	if ( includeDisplayTable ) {

		const tableW = 2.05;
		const tableD = 1.02;
		const toeH = 0.065;
		const drumH = 0.68;
		const apronH = 0.042;
		const topSlabH = 0.068;

		// Recessed floating shadow-gap toe-kick base
		const toeGeo = ctx.trackGeo( _createChamferedRoundedSlabGeometry( tableW * 0.72, toeH, tableD * 0.62, 0.16, 0.006, 16, 0.8 ) );
		const toeBase = ctx.makeMesh( toeGeo, shadowGapMat, 'DisplayPlinth_ShadowToeBase', 'reveal' );
		toeBase.position.set( 0, floorTopY + toeH * 0.5, tableZ );
		group.add( toeBase );

		// Twin 24-flute architectural travertine pedestal drums
		const drumR = 0.255;
		const drumOffset = 0.52;
		const drumGeo = ctx.trackGeo( _createFlutedDrumGeometry( drumR, drumH, 24, 0.014, 1.0 ) );
		const collarGeo = ctx.trackGeo( _createChamferedRingGeometry( drumR + 0.014, drumR - 0.018, 0.024, 0.004, 64, 3, 1 ) );

		for ( let side = - 1; side <= 1; side += 2 ) {

			const tag = side < 0 ? 'L' : 'R';
			const dx = side * drumOffset;

			const drum = ctx.makeMesh( drumGeo, travertineMat, `DisplayPlinth_FlutedDrum_${ tag }`, 'stone' );
			drum.position.set( dx, floorTopY + toeH + drumH * 0.5, tableZ );
			group.add( drum );

			// Lower & upper machined bronze reveal collars framing the flutes
			const lowCollar = ctx.makeMesh( collarGeo, bronzeMat, `DisplayPlinth_CollarLow_${ tag }`, 'metal' );
			lowCollar.position.set( dx, floorTopY + toeH + 0.012, tableZ );
			group.add( lowCollar );

			const hiCollar = ctx.makeMesh( collarGeo, bronzeMat, `DisplayPlinth_CollarHigh_${ tag }`, 'metal' );
			hiCollar.position.set( dx, floorTopY + toeH + drumH - 0.012, tableZ );
			group.add( hiCollar );

		}

		// Recessed brushed-bronze / champagne-titanium apron rail with shadow reveal
		const apronY = floorTopY + toeH + drumH + apronH * 0.5;
		const apronGeo = ctx.trackGeo( _createChamferedRoundedSlabGeometry( tableW - 0.08, apronH, tableD - 0.08, 0.07, 0.006, 16, 1.2 ) );
		const apron = ctx.makeMesh( apronGeo, titaniumMat, 'DisplayPlinth_BronzeApronRail', 'metal' );
		apron.position.set( 0, apronY, tableZ );
		group.add( apron );

		// Thick chamfered Dark Walnut Wood tabletop slab
		const topSlabY = floorTopY + toeH + drumH + apronH + topSlabH * 0.5;
		const walnutTopGeo = ctx.trackGeo( _createChamferedRoundedSlabGeometry( tableW, topSlabH, tableD, 0.075, 0.014, 18, 0.75 ) );
		const walnutTop = ctx.makeMesh( walnutTopGeo, walnutMat, 'DisplayPlinth_DarkWalnutTop', 'wood' );
		walnutTop.position.set( 0, topSlabY, tableZ );
		group.add( walnutTop );

		plinthTopY = floorTopY + toeH + drumH + apronH + topSlabH;

	}

	group.userData.floorTopY = floorTopY;
	group.userData.plinthTopY = plinthTopY;

	ctx.addSocket( group, 'socket_plinth_top', 0, plinthTopY, tableZ, 0 );
	ctx.addSocket( group, 'socket_floor_center', 0, floorTopY, 0, 0 );
	ctx.addSocket( group, 'socket_alcove', 0, ledgeY + ledgeH * 0.5, ledgeZ, 0 );

	return _finalizeArchAsset( group, 'BrutalistGalleryPavilion', ctx );

}

// ---------------------------------------------------------------------------
// 2. Optical Crystal Still Life (Double-Walled Glassware + Hammered Bronze Tray)
// ---------------------------------------------------------------------------

/**
 * Builds a luxury museum/commercial Optical Crystal Still Life (`min.y === 0`):
 * - Chamfered **Hammered Antique Bronze Tray** (`HAMMERED_ANTIQUE_BRONZE`, `ptProcedural = 5`)
 *   with raised beveled lip rim, 4 shadow-gap plinth feet, and twin machined side handles.
 * - High-segment (`72` radial) double-walled blown **Optical Crystal Glass Decanter**
 *   (`SplineCurve` lathe with real inner & outer crystal glass wall thickness for physical
 *   refraction!) with brushed bronze neck collar & faceted cut-crystal geometric stopper.
 * - Double-walled **Fluted Optical Crystal Tumbler** (`108` radial segments = 18 crisp vertical
 *   optical flutes, heavy crystal base, optional golden amber spirits meniscus).
 * - Multi-faceted **Cut Diamond/Hexagonal Optical Dispersion Prism** (`ior: 1.72`, `dispersion: 0.16`)
 *   resting on a dark walnut & bronze prism cradle.
 *
 * @param {Object} [options={}] - Still-life options.
 * @param {string} [options.name='OpticalCrystalStillLife'] - Root group name.
 * @param {boolean} [options.amberLiquid=true] - Include translucent amber spirits inside decanter/tumbler.
 * @param {number} [options.textureSize=512] - MicroDetailPBR map resolution.
 * @param {number} [options.seed=77] - Deterministic texture seed.
 * @param {number} [options.scale=1] - Uniform scale multiplier.
 * @param {Object} [options.materials] - Optional role overrides (`tray`, `crystal`, `prism`, `walnut`, `titanium`, `liquid`).
 * @return {Group} Grounded multi-part optical crystal still-life group with `.dispose()`.
 */
export function buildOpticalCrystalStillLife( options = {} ) {

	const ctx = _createArchContext( options );
	const opts = ctx.opts;
	const amberLiquid = opts.amberLiquid !== false;

	const group = new Group();
	group.name = opts.name || 'OpticalCrystalStillLife';

	const bronzeMat = ctx.getMicroMaterial( 'tray', 'HAMMERED_ANTIQUE_BRONZE', {
		repeat: [ 2, 2 ],
		detailScale: 1
	} );
	const titaniumMat = ctx.getMicroMaterial( 'titanium', 'BRUSHED_TITANIUM', {
		repeat: [ 2, 2 ],
		color: 0xd8c3a3,
		detailScale: 1
	} );
	const walnutMat = ctx.getMicroMaterial( 'walnut', 'DARK_WALNUT_WOOD', {
		repeat: [ 2, 2 ],
		detailScale: 1
	} );

	const crystalMat = ctx.getCustomMaterial( 'crystal', 'opticalCrystalGlass', () => {

		const mat = new MeshPhysicalMaterial( {
			name: 'ModernArch_OpticalCrystal',
			color: 0xffffff,
			metalness: 0.0,
			roughness: 0.02,
			transmission: 0.96,
			ior: 1.56,
			thickness: 0.085,
			attenuationColor: 0xeef7ff,
			attenuationDistance: 0.95,
			specularIntensity: 1.0,
			clearcoat: 1.0,
			clearcoatRoughness: 0.02,
			dispersion: 0.05
		} );
		return mat;

	} );

	const prismCrystalMat = ctx.getCustomMaterial( 'prism', 'opticalFlintPrism', () => {

		const mat = new MeshPhysicalMaterial( {
			name: 'ModernArch_OpticalFlintPrism',
			color: 0xffffff,
			metalness: 0.0,
			roughness: 0.015,
			transmission: 0.97,
			ior: 1.72,
			thickness: 0.095,
			attenuationColor: 0xeff3ff,
			attenuationDistance: 1.15,
			specularIntensity: 1.0,
			clearcoat: 1.0,
			clearcoatRoughness: 0.015,
			dispersion: 0.16
		} );
		return mat;

	} );

	const amberLiquidMat = ctx.getCustomMaterial( 'liquid', 'amberCrystalLiquid', () => new MeshPhysicalMaterial( {
		name: 'ModernArch_AmberSpirits',
		color: 0xffffff,
		metalness: 0.0,
		roughness: 0.012,
		transmission: 0.92,
		ior: 1.36,
		thickness: 0.075,
		attenuationColor: 0xd87a22,
		attenuationDistance: 0.14,
		specularIntensity: 0.9
	} ) );

	// 1. Chamfered Hammered Antique Bronze Serving Tray with 4 contact-shadow feet & twin side handles
	const trayW = 0.56;
	const trayD = 0.34;
	const footH = 0.009;
	const deckH = 0.014;
	const rimH = 0.022;
	const deckTopY = footH + deckH;

	const footGeo = ctx.trackGeo( _createChamferedCylinderGeometry( 0.016, footH, 0.0025, 32 ) );
	const fxOff = trayW * 0.38;
	const fzOff = trayD * 0.36;

	for ( let sx = - 1; sx <= 1; sx += 2 ) {

		for ( let sz = - 1; sz <= 1; sz += 2 ) {

			const foot = ctx.makeMesh( footGeo, bronzeMat, `BronzeTray_Foot_${ sx > 0 ? 'E' : 'W' }_${ sz > 0 ? 'S' : 'N' }`, 'metal' );
			foot.position.set( sx * fxOff, footH * 0.5, sz * fzOff );
			group.add( foot );

		}

	}

	const trayDeckGeo = ctx.trackGeo( _createChamferedRoundedSlabGeometry( trayW, deckH, trayD, 0.055, 0.004, 18, 2.2 ) );
	const trayDeck = ctx.makeMesh( trayDeckGeo, bronzeMat, 'BronzeTray_Deck', 'metal' );
	trayDeck.position.set( 0, footH + deckH * 0.5, 0 );
	group.add( trayDeck );

	// Raised chamfered tray perimeter walls (front, back, left, right rails cleanly mitered inside corners)
	const rimThick = 0.016;
	const rimLongGeo = ctx.trackGeo( _createChamferedBoxGeometry( trayW - 0.08, rimH, rimThick, 0.004, 2, 2.5 ) );
	const rimShortGeo = ctx.trackGeo( _createChamferedBoxGeometry( rimThick, rimH, trayD - 0.08, 0.004, 2, 2.5 ) );

	for ( let sz = - 1; sz <= 1; sz += 2 ) {

		const rail = ctx.makeMesh( rimLongGeo, bronzeMat, `BronzeTray_Rim_${ sz < 0 ? 'N' : 'S' }`, 'metal' );
		rail.position.set( 0, deckTopY + rimH * 0.42, sz * ( trayD * 0.5 - rimThick * 0.65 ) );
		group.add( rail );

	}

	for ( let sx = - 1; sx <= 1; sx += 2 ) {

		const rail = ctx.makeMesh( rimShortGeo, bronzeMat, `BronzeTray_Rim_${ sx < 0 ? 'W' : 'E' }`, 'metal' );
		rail.position.set( sx * ( trayW * 0.5 - rimThick * 0.65 ), deckTopY + rimH * 0.42, 0 );
		group.add( rail );

		// Sculpted chamfered side handle bridge + twin standoffs
		const hBarGeo = ctx.trackGeo( _createChamferedBoxGeometry( 0.014, 0.012, 0.13, 0.003, 2, 3.0 ) );
		const hBar = ctx.makeMesh( hBarGeo, titaniumMat, `BronzeTray_HandleBar_${ sx < 0 ? 'W' : 'E' }`, 'metal' );
		hBar.position.set( sx * ( trayW * 0.5 + 0.018 ), deckTopY + rimH * 0.72, 0 );
		group.add( hBar );

		const postGeo = ctx.trackGeo( _createChamferedBoxGeometry( 0.032, 0.011, 0.014, 0.0025, 1, 3.0 ) );

		for ( let pz = - 1; pz <= 1; pz += 2 ) {

			const post = ctx.makeMesh( postGeo, titaniumMat, `BronzeTray_HandlePost_${ sx < 0 ? 'W' : 'E' }_${ pz < 0 ? 'N' : 'S' }`, 'metal' );
			post.position.set( sx * ( trayW * 0.5 + 0.004 ), deckTopY + rimH * 0.72, pz * 0.052 );
			group.add( post );

		}

	}

	// 2. High-Segment Blown Double-Walled Optical Crystal Glass Decanter (72 radial segments)
	const decanterGroup = new Group();
	decanterGroup.name = 'OpticalCrystalDecanter';
	decanterGroup.position.set( - 0.115, deckTopY, - 0.01 );

	const decanterOuter = [
		new Vector2( 0.056, 0.000 ),
		new Vector2( 0.062, 0.012 ),
		new Vector2( 0.078, 0.058 ),
		new Vector2( 0.074, 0.118 ),
		new Vector2( 0.044, 0.168 ),
		new Vector2( 0.025, 0.212 ),
		new Vector2( 0.025, 0.248 ),
		new Vector2( 0.032, 0.268 )
	];
	const decanterInner = [
		new Vector2( 0.025, 0.266 ),
		new Vector2( 0.019, 0.246 ),
		new Vector2( 0.019, 0.210 ),
		new Vector2( 0.036, 0.165 ),
		new Vector2( 0.066, 0.115 ),
		new Vector2( 0.069, 0.062 ),
		new Vector2( 0.054, 0.028 ),
		new Vector2( 0.032, 0.024 )
	];

	const decanterGeo = ctx.trackGeo( _createDoubleWallCrystalLathe( decanterOuter, decanterInner, 72, 42 ) );
	const decanterMesh = ctx.makeMesh( decanterGeo, crystalMat, 'Decanter_DoubleWallCrystal', 'glass' );
	decanterGroup.add( decanterMesh );

	// Precision machined brushed-bronze neck collar ring
	const neckCollarGeo = ctx.trackGeo( _createChamferedRingGeometry( 0.0285, 0.0245, 0.014, 0.002, 72, 4, 1 ) );
	const neckCollar = ctx.makeMesh( neckCollarGeo, titaniumMat, 'Decanter_NeckCollar', 'metal' );
	neckCollar.position.y = 0.228;
	decanterGroup.add( neckCollar );

	// Precision faceted cut-crystal geometric decanter stopper seated inside neck
	const stopperPlugGeo = ctx.trackGeo( _createChamferedCylinderGeometry( 0.0175, 0.038, 0.003, 48 ) );
	const stopperPlug = ctx.makeMesh( stopperPlugGeo, crystalMat, 'Decanter_StopperPlug', 'glass' );
	stopperPlug.position.y = 0.258;
	decanterGroup.add( stopperPlug );

	const stopperFinialGeo = ctx.trackGeo( _createCutCrystalPrismGeometry( 0.034, 0.056 ) );
	const stopperFinial = ctx.makeMesh( stopperFinialGeo, prismCrystalMat, 'Decanter_CrystalFinial', 'glass' );
	stopperFinial.position.y = 0.274;
	decanterGroup.add( stopperFinial );

	if ( amberLiquid ) {

		const liqPts = [
			new Vector2( 0.0001, 0.026 ),
			new Vector2( 0.051, 0.028 ),
			new Vector2( 0.066, 0.060 ),
			new Vector2( 0.064, 0.104 ),
			new Vector2( 0.0001, 0.104 )
		];
		const decLiqGeo = ctx.trackGeo( _ensureUV2( new LatheGeometry( liqPts, 64 ) ) );
		const decLiq = ctx.makeMesh( decLiqGeo, amberLiquidMat, 'Decanter_AmberSpirits', 'liquid', false, false );
		decanterGroup.add( decLiq );

	}

	group.add( decanterGroup );

	// 3. Double-Walled Fluted Optical Crystal Tumbler (108 radial segments = 18 optical flutes)
	const tumblerGroup = new Group();
	tumblerGroup.name = 'FlutedCrystalTumbler';
	tumblerGroup.position.set( 0.048, deckTopY, 0.046 );

	const tumblerOuter = [
		new Vector2( 0.036, 0.000 ),
		new Vector2( 0.039, 0.010 ),
		new Vector2( 0.042, 0.052 ),
		new Vector2( 0.045, 0.098 )
	];
	const tumblerInner = [
		new Vector2( 0.041, 0.097 ),
		new Vector2( 0.037, 0.054 ),
		new Vector2( 0.033, 0.023 ),
		new Vector2( 0.022, 0.020 )
	];

	const tumblerGeo = ctx.trackGeo( _createDoubleWallCrystalLathe( tumblerOuter, tumblerInner, 108, 28 ) );
	// Carve 18 razor-crisp vertical optical flutes strictly along the outer wall
	const tPos = tumblerGeo.getAttribute( 'position' );
	const fluteCount = 18;

	for ( let i = 0; i < tPos.count; i ++ ) {

		const vx = tPos.getX( i );
		const vy = tPos.getY( i );
		const vz = tPos.getZ( i );
		const r = Math.hypot( vx, vz );

		// Only exterior wall vertices between solid base & smooth polished drinking lip
		if ( r > 0.037 && vy > 0.012 && vy < 0.088 ) {

			const phi = Math.atan2( vz, vx );
			const envLo = Math.max( 0, Math.min( 1, ( vy - 0.012 ) / 0.012 ) );
			const envHi = Math.max( 0, Math.min( 1, ( 0.088 - vy ) / 0.012 ) );
			const env = envLo * envLo * ( 3 - 2 * envLo ) * envHi * envHi * ( 3 - 2 * envHi );
			const flute = 0.0024 * Math.pow( 0.5 + 0.5 * Math.cos( phi * fluteCount ), 0.7 ) * env;
			const sc = ( r + flute ) / r;
			tPos.setXYZ( i, vx * sc, vy, vz * sc );

		}

	}

	tPos.needsUpdate = true;
	tumblerGeo.computeVertexNormals();
	_ensureUV2( tumblerGeo );

	const tumblerMesh = ctx.makeMesh( tumblerGeo, crystalMat, 'Tumbler_FlutedDoubleWallCrystal', 'glass' );
	tumblerGroup.add( tumblerMesh );

	if ( amberLiquid ) {

		const tLiqPts = [
			new Vector2( 0.0001, 0.022 ),
			new Vector2( 0.032, 0.024 ),
			new Vector2( 0.036, 0.052 ),
			new Vector2( 0.0001, 0.052 )
		];
		const tLiqGeo = ctx.trackGeo( _ensureUV2( new LatheGeometry( tLiqPts, 64 ) ) );
		const tLiq = ctx.makeMesh( tLiqGeo, amberLiquidMat, 'Tumbler_AmberSpirits', 'liquid', false, false );
		tumblerGroup.add( tLiq );

	}

	group.add( tumblerGroup );

	// 4. Cut Diamond / Hexagonal Optical Dispersion Prism on a Chamfered Walnut & Bronze Cradle
	const prismGroup = new Group();
	prismGroup.name = 'OpticalDispersionPrism';
	prismGroup.position.set( 0.165, deckTopY, - 0.032 );

	const cradleH = 0.016;
	const cradleGeo = ctx.trackGeo( _createChamferedPolygonPrismGeometry( 0.052, cradleH, 6, 0.0035, 3.0 ) );
	const cradle = ctx.makeMesh( cradleGeo, walnutMat, 'Prism_DarkWalnutCradle', 'wood' );
	cradle.position.y = cradleH * 0.5;
	prismGroup.add( cradle );

	const cradleCollarGeo = ctx.trackGeo( _createChamferedRingGeometry( 0.042, 0.035, 0.008, 0.0018, 48, 3, 1 ) );
	const cradleCollar = ctx.makeMesh( cradleCollarGeo, titaniumMat, 'Prism_BronzeCollar', 'metal' );
	cradleCollar.position.y = cradleH + 0.004;
	prismGroup.add( cradleCollar );

	const prismGeo = ctx.trackGeo( _createCutCrystalPrismGeometry( 0.048, 0.115 ) );
	const prismMesh = ctx.makeMesh( prismGeo, prismCrystalMat, 'Prism_CutOpticalCrystal', 'glass' );
	prismMesh.position.y = cradleH + 0.002;
	prismMesh.rotation.y = Math.PI / 12;
	prismGroup.add( prismMesh );

	group.add( prismGroup );

	return _finalizeArchAsset( group, 'OpticalCrystalStillLife', ctx );

}

// ---------------------------------------------------------------------------
// 3. Kinetic Studio Sculpture (Luxury Horology Gimbal Astrolabe)
// ---------------------------------------------------------------------------

/**
 * Builds a museum-grade luxury horology Kinetic Studio Sculpture (`min.y === 0`):
 * - Two-tier beveled dark basalt concrete (`BOARD_FORMED_CONCRETE`, `ptProcedural = 2`) and
 *   **Carbon-Fiber Twill** (`CARBON_FIBER_TWILL`, `ptProcedural = 6`) counterweight plinth
 *   separated by a recessed bronze shadow-gap reveal collar.
 * - Precision-machined **Brushed Titanium** (`BRUSHED_TITANIUM`, `ptProcedural = 3`) gimbal
 *   yoke cradle with micro-beveled horizontal axis bearing caps.
 * - Three concentric 72-segment chamfered gimbal rings alternating **Brushed Titanium** (`3`)
 *   and **Hammered Antique Bronze** (`5`), linked by machined tension rods, micro-beveled
 *   axis pins, and a sculpted Carbon-Fiber counterweight fin.
 * - High-segment floating **Optical Crystal Core Sphere** suspended by 4 radial tension needles
 *   enclosing a faceted bronze nucleus.
 *
 * Exposes `group.userData.kineticRig` and `group.setKineticTime( seconds )` for deterministic
 * horological precession animation.
 *
 * @param {Object} [options={}] - Sculpture options.
 * @param {string} [options.name='KineticStudioSculpture'] - Root group name.
 * @param {number} [options.textureSize=512] - MicroDetailPBR map resolution.
 * @param {number} [options.seed=108] - Deterministic texture seed.
 * @param {number} [options.scale=1] - Uniform scale multiplier.
 * @param {Object} [options.materials] - Optional role overrides (`base`, `carbon`, `titanium`, `bronze`, `crystal`).
 * @return {Group} Grounded multi-part kinetic studio sculpture with `.setKineticTime()` and `.dispose()`.
 */
export function buildKineticStudioSculpture( options = {} ) {

	const ctx = _createArchContext( options );
	const opts = ctx.opts;

	const group = new Group();
	group.name = opts.name || 'KineticStudioSculpture';

	const darkConcreteMat = ctx.getMicroMaterial( 'base', 'BOARD_FORMED_CONCRETE', {
		color: 0x52555a, // architectural dark basalt granite tone
		repeat: [ 2, 2 ],
		detailScale: 1
	} );
	const carbonMat = ctx.getMicroMaterial( 'carbon', 'CARBON_FIBER_TWILL', {
		repeat: [ 2, 2 ],
		detailScale: 1
	} );
	const titaniumMat = ctx.getMicroMaterial( 'titanium', 'BRUSHED_TITANIUM', {
		repeat: [ 2, 2 ],
		detailScale: 1
	} );
	const bronzeMat = ctx.getMicroMaterial( 'bronze', 'HAMMERED_ANTIQUE_BRONZE', {
		repeat: [ 2, 2 ],
		detailScale: 1
	} );
	const crystalCoreMat = ctx.getCustomMaterial( 'crystal', 'kineticCrystalCore', () => new MeshPhysicalMaterial( {
		name: 'ModernArch_KineticCrystalCore',
		color: 0xffffff,
		metalness: 0.0,
		roughness: 0.015,
		transmission: 0.97,
		ior: 1.62,
		thickness: 0.20,
		attenuationColor: 0xe6f2ff,
		attenuationDistance: 0.65,
		specularIntensity: 1.0,
		clearcoat: 1.0,
		clearcoatRoughness: 0.015,
		dispersion: 0.08
	} ) );

	// 1. Two-Tier Beveled Dark Concrete & Carbon-Fiber Twill Counterweight Plinth
	const baseH = 0.075;
	const gapH = 0.022;
	const carbonH = 0.082;
	const flangeH = 0.026;

	const baseGeo = ctx.trackGeo( _createChamferedRoundedSlabGeometry( 0.56, baseH, 0.56, 0.06, 0.014, 16, 1.4 ) );
	const baseSlab = ctx.makeMesh( baseGeo, darkConcreteMat, 'Sculpture_GraniteConcreteBase', 'stone' );
	baseSlab.position.y = baseH * 0.5;
	group.add( baseSlab );

	// Recessed bronze shadow-gap reveal between dark concrete base and carbon-fiber block
	const revealGeo = ctx.trackGeo( _createChamferedRoundedSlabGeometry( 0.44, gapH, 0.44, 0.045, 0.004, 16, 2.0 ) );
	const revealCollar = ctx.makeMesh( revealGeo, bronzeMat, 'Sculpture_ShadowGapCollar', 'metal' );
	revealCollar.position.y = baseH + gapH * 0.5;
	group.add( revealCollar );

	// Carbon-Fiber Twill counterweight housing block + 4 titanium corner hex studs
	const carbonY = baseH + gapH + carbonH * 0.5;
	const carbonGeo = ctx.trackGeo( _createChamferedRoundedSlabGeometry( 0.48, carbonH, 0.48, 0.055, 0.012, 16, 2.0 ) );
	const carbonPlinth = ctx.makeMesh( carbonGeo, carbonMat, 'Sculpture_CarbonCounterweightPlinth', 'composite' );
	carbonPlinth.position.y = carbonY;
	group.add( carbonPlinth );

	const studGeo = ctx.trackGeo( _createChamferedHexBoltGeometry( 0.014, 0.010 ) );

	for ( let sx = - 1; sx <= 1; sx += 2 ) {

		for ( let sz = - 1; sz <= 1; sz += 2 ) {

			const stud = ctx.makeMesh( studGeo, titaniumMat, `Sculpture_PlinthStud_${ sx > 0 ? 'E' : 'W' }_${ sz > 0 ? 'S' : 'N' }`, 'metal' );
			stud.position.set( sx * 0.19, baseH + gapH + carbonH - 0.001, sz * 0.19 );
			group.add( stud );

		}

	}

	// Rotary machined titanium turntable flange
	const plinthTopY = baseH + gapH + carbonH;
	const flangeGeo = ctx.trackGeo( _createChamferedCylinderGeometry( 0.155, flangeH, 0.005, 72 ) );
	const flange = ctx.makeMesh( flangeGeo, titaniumMat, 'Sculpture_RotaryFlange', 'metal' );
	flange.position.y = plinthTopY + flangeH * 0.5;
	group.add( flange );

	// 2. Twin Brushed Titanium Stanchion Yoke rising to gimbal center
	const gimbalCenterY = plinthTopY + flangeH + 0.41;
	const yokeSpanX = 0.365;
	const armH = 0.42;

	const yokeCrossGeo = ctx.trackGeo( _createChamferedBoxGeometry( yokeSpanX * 2 + 0.044, 0.036, 0.056, 0.007, 2, 2.0 ) );
	const yokeCross = ctx.makeMesh( yokeCrossGeo, titaniumMat, 'Sculpture_YokeCrossbar', 'metal' );
	yokeCross.position.y = plinthTopY + flangeH + 0.018;
	group.add( yokeCross );

	const stanchionGeo = ctx.trackGeo( _createChamferedBoxGeometry( 0.036, armH, 0.048, 0.007, 2, 2.0 ) );
	const bearingCapGeo = ctx.trackGeo( _createChamferedCylinderGeometry( 0.026, 0.044, 0.005, 48 ) );
	const axlePinGeo = ctx.trackGeo( _createChamferedCylinderGeometry( 0.010, 0.072, 0.0025, 32 ) );

	for ( let side = - 1; side <= 1; side += 2 ) {

		const tag = side < 0 ? 'L' : 'R';
		const arm = ctx.makeMesh( stanchionGeo, titaniumMat, `Sculpture_YokeArm_${ tag }`, 'metal' );
		arm.position.set( side * yokeSpanX, plinthTopY + flangeH + armH * 0.5, 0 );
		group.add( arm );

		// Micro-beveled horizontal gimbal bearing cap
		const cap = ctx.makeMesh( bearingCapGeo, bronzeMat, `Sculpture_BearingCap_${ tag }`, 'metal' );
		cap.rotation.z = Math.PI * 0.5;
		cap.position.set( side * ( yokeSpanX + 0.006 ), gimbalCenterY, 0 );
		group.add( cap );

		// Machined bronze tension axle bridging stanchion to outer titanium ring
		const axle = ctx.makeMesh( axlePinGeo, bronzeMat, `Sculpture_OuterAxle_${ tag }`, 'metal' );
		axle.rotation.z = Math.PI * 0.5;
		axle.position.set( side * ( yokeSpanX - 0.032 ), gimbalCenterY, 0 );
		group.add( axle );

	}

	// 3. Concentric Precision-Machined Chamfered Gimbal Rings (72 radial segments each)
	const gimbalRoot = new Group();
	gimbalRoot.name = 'Sculpture_GimbalAssembly';
	gimbalRoot.position.set( 0, gimbalCenterY, 0 );
	group.add( gimbalRoot );

	// Outer Ring (Brushed Titanium)
	const outerRing = new Group();
	outerRing.name = 'Gimbal_OuterRing';
	outerRing.rotation.set( 0.14, 0.0, 0.0 );
	gimbalRoot.add( outerRing );

	const outerRingGeo = ctx.trackGeo( _createChamferedRingGeometry( 0.335, 0.292, 0.036, 0.006, 72, 4, 1 ) );
	const outerRingMesh = ctx.makeMesh( outerRingGeo, titaniumMat, 'Gimbal_OuterRing_Titanium', 'metal' );
	outerRingMesh.rotation.x = Math.PI * 0.5;
	outerRing.add( outerRingMesh );

	// 4 Cardinal index tabs on outer titanium ring
	const tabGeo = ctx.trackGeo( _createChamferedBoxGeometry( 0.022, 0.018, 0.044, 0.003, 1, 4.0 ) );

	for ( let k = 0; k < 4; k ++ ) {

		const a = ( k / 4 ) * _TAU;
		const tab = ctx.makeMesh( tabGeo, bronzeMat, `Gimbal_OuterIndexTab_${ k }`, 'metal' );
		tab.position.set( Math.cos( a ) * 0.338, Math.sin( a ) * 0.338, 0 );
		tab.rotation.z = a;
		outerRing.add( tab );

	}

	// Middle Ring (Hammered Antique Bronze) linked along Y axis of Outer Ring
	const middleRing = new Group();
	middleRing.name = 'Gimbal_MiddleRing';
	middleRing.rotation.set( 0.36, 0.42, - 0.18 );
	outerRing.add( middleRing );

	const midRingGeo = ctx.trackGeo( _createChamferedRingGeometry( 0.264, 0.226, 0.030, 0.005, 72, 4, 1 ) );
	const midRingMesh = ctx.makeMesh( midRingGeo, bronzeMat, 'Gimbal_MiddleRing_Bronze', 'metal' );
	midRingMesh.rotation.x = Math.PI * 0.5;
	middleRing.add( midRingMesh );

	// Vertical machined brass/bronze tension pins joining Outer Ring to Middle Ring
	const midPinGeo = ctx.trackGeo( _createChamferedCylinderGeometry( 0.0085, 0.056, 0.002, 32 ) );

	for ( let sy = - 1; sy <= 1; sy += 2 ) {

		const pin = ctx.makeMesh( midPinGeo, bronzeMat, `Gimbal_MidAxisPin_${ sy > 0 ? 'Top' : 'Bot' }`, 'metal' );
		pin.position.set( 0, sy * 0.278, 0 );
		outerRing.add( pin );

	}

	// Asymmetric Carbon-Fiber Twill counterweight fin on Middle Ring
	const finGeo = ctx.trackGeo( _createChamferedBoxGeometry( 0.072, 0.024, 0.038, 0.004, 2, 3.0 ) );
	const carbonFin = ctx.makeMesh( finGeo, carbonMat, 'Gimbal_CarbonCounterweightFin', 'composite' );
	carbonFin.position.set( 0.244, 0, 0 );
	middleRing.add( carbonFin );

	// Inner Ring (Brushed Titanium) linked along X axis of Middle Ring
	const innerRing = new Group();
	innerRing.name = 'Gimbal_InnerRing';
	innerRing.rotation.set( - 0.48, 0.54, 0.26 );
	middleRing.add( innerRing );

	const innerRingGeo = ctx.trackGeo( _createChamferedRingGeometry( 0.194, 0.164, 0.024, 0.0045, 72, 4, 1 ) );
	const innerRingMesh = ctx.makeMesh( innerRingGeo, titaniumMat, 'Gimbal_InnerRing_Titanium', 'metal' );
	innerRingMesh.rotation.x = Math.PI * 0.5;
	innerRing.add( innerRingMesh );

	const innerPinGeo = ctx.trackGeo( _createChamferedCylinderGeometry( 0.007, 0.050, 0.002, 28 ) );

	for ( let sx = - 1; sx <= 1; sx += 2 ) {

		const pin = ctx.makeMesh( innerPinGeo, titaniumMat, `Gimbal_InnerAxisPin_${ sx > 0 ? 'E' : 'W' }`, 'metal' );
		pin.rotation.z = Math.PI * 0.5;
		pin.position.set( sx * 0.208, 0, 0 );
		middleRing.add( pin );

	}

	// 4. Floating Optical Crystal Core Sphere held by 4 precision radial titanium tension needles
	const coreGroup = new Group();
	coreGroup.name = 'Gimbal_OpticalCrystalCore';
	innerRing.add( coreGroup );

	const coreSphereGeo = ctx.trackGeo( _ensureUV2( new SphereGeometry( 0.092, 64, 48 ) ) );
	const coreSphere = ctx.makeMesh( coreSphereGeo, crystalCoreMat, 'Core_OpticalCrystalSphere', 'glass' );
	coreGroup.add( coreSphere );

	// Inner faceted bronze astrolabe nucleus refracting inside the optical crystal sphere
	const nucleusGeo = ctx.trackGeo( _createCutCrystalPrismGeometry( 0.032, 0.064 ) );
	nucleusGeo.translate( 0, - 0.032, 0 );
	const nucleus = ctx.makeMesh( nucleusGeo, bronzeMat, 'Core_BronzeNucleus', 'metal' );
	coreGroup.add( nucleus );

	// 4 radial tension needles with beveled collets anchoring the crystal core to the inner ring
	const needleGeo = ctx.trackGeo( _createChamferedCylinderGeometry( 0.0038, 0.082, 0.001, 20 ) );
	const colletGeo = ctx.trackGeo( _createChamferedCylinderGeometry( 0.009, 0.012, 0.002, 24 ) );

	for ( let k = 0; k < 4; k ++ ) {

		const a = ( k / 4 ) * _TAU + Math.PI * 0.25;
		const needle = ctx.makeMesh( needleGeo, titaniumMat, `Core_TensionNeedle_${ k }`, 'metal' );
		needle.position.set( Math.cos( a ) * 0.128, Math.sin( a ) * 0.128, 0 );
		needle.rotation.z = a - Math.PI * 0.5;
		innerRing.add( needle );

		const collet = ctx.makeMesh( colletGeo, bronzeMat, `Core_TensionCollet_${ k }`, 'metal' );
		collet.position.set( Math.cos( a ) * 0.162, Math.sin( a ) * 0.162, 0 );
		collet.rotation.z = a - Math.PI * 0.5;
		innerRing.add( collet );

	}

	group.userData.kineticRig = { outerRing, middleRing, innerRing, coreGroup };

	/**
	 * Updates deterministic horological gimbal precession angles for time `t` (seconds).
	 *
	 * @param {number} t - Elapsed time in seconds.
	 */
	group.setKineticTime = function ( t ) {

		const time = Number( t ) || 0;
		outerRing.rotation.x = 0.14 + Math.sin( time * 0.45 ) * 0.35;
		middleRing.rotation.y = 0.42 + time * 0.55;
		innerRing.rotation.x = - 0.48 + time * 0.85;
		innerRing.rotation.z = 0.26 + Math.cos( time * 0.65 ) * 0.3;
		nucleus.rotation.y = time * 1.1;

	};

	return _finalizeArchAsset( group, 'KineticStudioSculpture', ctx );

}

// ---------------------------------------------------------------------------
// 4. Industrial Forge Hearth (Riveted Cast-Iron & Brass Volumetric Fire Pedestal)
// ---------------------------------------------------------------------------

/**
 * Builds a precision multi-part Industrial Forge Hearth pedestal (`min.y === 0`) engineered
 * to house Rusty3JS's 3D Raymarched Volumetric Fire & GPU Compute Molten Sparks:
 * - Stepped octagonal **Travertine Ashlar Stone Base** (`TRAVERTINE_ASHLAR`, `ptProcedural = 1`)
 *   with recessed dark forged-iron shadow-gap reveal.
 * - Double-walled 72-segment tapered **Forged Cast-Iron Hearth Bowl** braced by **8 precision
 *   chamfered radial structural gusset ribs**.
 * - Machined **Antique Bronze Collar Ring** (`HAMMERED_ANTIQUE_BRONZE`, `ptProcedural = 5`)
 *   studded with **16 precision chamfered hex bolts** & beveled washer flanges (`BRUSHED_TITANIUM`, `ptProcedural = 3`).
 * - Heavy forged-iron grate bars spanning the hearth basin.
 * - **Charred Split-Log Wood Bed** (`DARK_WALNUT_WOOD`, `ptProcedural = 4`) resting over a
 *   sculpted glowing **Incandescent Ember Bed** with molten coal nuggets.
 *
 * Exposes `group.userData.fireAnchor` (`Vector3`) and `socket_fire_emitter` (`Object3D`).
 *
 * @param {Object} [options={}] - Hearth options.
 * @param {string} [options.name='IndustrialForgeHearth'] - Root group name.
 * @param {boolean} [options.glowingEmbers=true] - Enable incandescent blackbody emissive ember bed.
 * @param {number} [options.textureSize=512] - MicroDetailPBR map resolution.
 * @param {number} [options.seed=303] - Deterministic texture seed.
 * @param {number} [options.scale=1] - Uniform scale multiplier.
 * @param {Object} [options.materials] - Optional role overrides (`stone`, `iron`, `collar`, `bolts`, `wood`, `embers`).
 * @return {Group} Grounded multi-part industrial forge hearth with `socket_fire_emitter` and `.dispose()`.
 */
export function buildIndustrialForgeHearth( options = {} ) {

	const ctx = _createArchContext( options );
	const opts = ctx.opts;
	const glowingEmbers = opts.glowingEmbers !== false;

	const group = new Group();
	group.name = opts.name || 'IndustrialForgeHearth';

	const travertineMat = ctx.getMicroMaterial( 'stone', 'TRAVERTINE_ASHLAR', {
		repeat: [ 2, 2 ],
		detailScale: 1
	} );
	// Forged gritty dark cast-iron using board-formed mineral micro-pitting with high metalness
	const castIronMat = ctx.getMicroMaterial( 'iron', 'BOARD_FORMED_CONCRETE', {
		color: 0x3b3e44,
		metalness: 0.84,
		roughness: 0.78,
		normalStrength: 3.1,
		repeat: [ 3, 2 ],
		detailScale: 2
	} );
	const bronzeCollarMat = ctx.getMicroMaterial( 'collar', 'HAMMERED_ANTIQUE_BRONZE', {
		repeat: [ 3, 1 ],
		detailScale: 1
	} );
	const brassBoltMat = ctx.getMicroMaterial( 'bolts', 'BRUSHED_TITANIUM', {
		color: 0xd9b87a, // machined naval brass hex bolt sheen
		metalness: 0.94,
		repeat: [ 1, 1 ],
		detailScale: 1
	} );
	const charredWoodMat = ctx.getMicroMaterial( 'wood', 'DARK_WALNUT_WOOD', {
		color: 0x45352d, // deeply charred kiln-split hardwood
		clearcoat: 0.0,
		roughness: 1.0,
		repeat: [ 2, 1 ],
		detailScale: 1
	} );
	const emberMat = ctx.getCustomMaterial( 'embers', 'incandescentEmberBed', () => new MeshStandardMaterial( {
		name: 'ModernArch_IncandescentEmbers',
		color: 0x2b1208,
		emissive: glowingEmbers ? 0xff4d0a : 0x000000,
		emissiveIntensity: glowingEmbers ? 3.4 : 0.0,
		roughness: 0.88,
		metalness: 0.05,
		toneMapped: false
	} ) );
	const hotCoalMat = ctx.getCustomMaterial( 'hotCoals', 'moltenCoalNuggets', () => new MeshStandardMaterial( {
		name: 'ModernArch_MoltenCoals',
		color: 0x3a1406,
		emissive: glowingEmbers ? 0xff7b1a : 0x000000,
		emissiveIntensity: glowingEmbers ? 4.4 : 0.0,
		roughness: 0.78,
		metalness: 0.08,
		toneMapped: false
	} ) );

	// 1. Stepped Octagonal Travertine Ashlar Stone Base with Recessed Shadow-Gap Reveal
	const baseStep1H = 0.14;
	const shadowGapH = 0.042;
	const baseStep2H = 0.10;

	const step1Geo = ctx.trackGeo( _createChamferedPolygonPrismGeometry( 0.84, baseStep1H, 8, 0.016, 0.85 ) );
	const step1 = ctx.makeMesh( step1Geo, travertineMat, 'Hearth_AshlarBase_Lower', 'stone' );
	step1.position.y = baseStep1H * 0.5;
	group.add( step1 );

	const revealGeo = ctx.trackGeo( _createChamferedPolygonPrismGeometry( 0.70, shadowGapH, 8, 0.006, 1.0 ) );
	const reveal = ctx.makeMesh( revealGeo, castIronMat, 'Hearth_ShadowGapReveal', 'reveal' );
	reveal.position.y = baseStep1H + shadowGapH * 0.5;
	group.add( reveal );

	const step2Geo = ctx.trackGeo( _createChamferedPolygonPrismGeometry( 0.74, baseStep2H, 8, 0.014, 0.9 ) );
	const step2 = ctx.makeMesh( step2Geo, travertineMat, 'Hearth_AshlarBase_Upper', 'stone' );
	step2.position.y = baseStep1H + shadowGapH + baseStep2H * 0.5;
	group.add( step2 );

	const bowlBaseY = baseStep1H + shadowGapH + baseStep2H;

	// 2. Double-Walled Tapered Cast-Iron Hearth Bowl (72 radial segments)
	const bowlH = 0.40;
	const bowlOuter = [
		new Vector2( 0.44, 0.00 ),
		new Vector2( 0.48, 0.06 ),
		new Vector2( 0.58, 0.22 ),
		new Vector2( 0.68, 0.36 ),
		new Vector2( 0.70, bowlH )
	];
	const bowlInner = [
		new Vector2( 0.62, bowlH ),
		new Vector2( 0.56, 0.30 ),
		new Vector2( 0.44, 0.16 ),
		new Vector2( 0.30, 0.10 )
	];

	const bowlGeo = ctx.trackGeo( _createDoubleWallCrystalLathe( bowlOuter, bowlInner, 72, 26 ) );
	const bowl = ctx.makeMesh( bowlGeo, castIronMat, 'Hearth_CastIronBowl', 'metal' );
	bowl.position.y = bowlBaseY;
	group.add( bowl );

	// 3. 8 Precision Chamfered Radial Structural Gusset Ribs around the exterior bowl
	const ribShape = new Shape();
	ribShape.moveTo( 0.43, 0.00 );
	ribShape.lineTo( 0.63, 0.00 );
	ribShape.lineTo( 0.64, 0.05 );
	ribShape.quadraticCurveTo( 0.67, 0.22, 0.73, 0.36 );
	ribShape.lineTo( 0.73, bowlH - 0.015 );
	ribShape.lineTo( 0.65, bowlH - 0.015 );
	ribShape.lineTo( 0.43, 0.08 );
	ribShape.closePath();

	const ribGeo = ctx.trackGeo( new ExtrudeGeometry( ribShape, {
		depth: 0.036,
		bevelEnabled: true,
		bevelThickness: 0.008,
		bevelSize: 0.007,
		bevelSegments: 2,
		curveSegments: 10
	} ) );
	ribGeo.translate( 0, 0, - 0.018 );
	ribGeo.computeVertexNormals();
	_applyBoxUVsAndUV2( ribGeo, 1.4 );

	for ( let i = 0; i < 8; i ++ ) {

		const angle = ( i / 8 ) * _TAU;
		const rib = ctx.makeMesh( ribGeo, castIronMat, `Hearth_StructuralRib_${ i }`, 'metal' );
		rib.position.y = bowlBaseY;
		rib.rotation.y = angle;
		group.add( rib );

	}

	// 4. Machined Antique Bronze Bolt-Studded Collar Ring + 16 Precision Chamfered Hex Bolts
	const collarH = 0.058;
	const collarY = bowlBaseY + bowlH + collarH * 0.42;
	const collarGeo = ctx.trackGeo( _createChamferedRingGeometry( 0.745, 0.605, collarH, 0.010, 72, 6, 1 ) );
	const collar = ctx.makeMesh( collarGeo, bronzeCollarMat, 'Hearth_BronzeCollarRing', 'metal' );
	collar.position.y = collarY;
	group.add( collar );

	// 16 chamfered hex bolts + beveled washers pitched symmetrically around the brass collar ring
	const boltCount = 16;
	const boltRadius = 0.678;
	const boltTopY = collarY + collarH * 0.5;
	const washerGeo = ctx.trackGeo( _createChamferedCylinderGeometry( 0.028, 0.007, 0.002, 24 ) );
	const hexBoltGeo = ctx.trackGeo( _createChamferedHexBoltGeometry( 0.020, 0.016 ) );

	for ( let i = 0; i < boltCount; i ++ ) {

		const angle = ( i / boltCount ) * _TAU;
		const bx = Math.cos( angle ) * boltRadius;
		const bz = Math.sin( angle ) * boltRadius;

		const washer = ctx.makeMesh( washerGeo, castIronMat, `Hearth_CollarWasher_${ i }`, 'metal' );
		washer.position.set( bx, boltTopY + 0.003, bz );
		group.add( washer );

		const bolt = ctx.makeMesh( hexBoltGeo, brassBoltMat, `Hearth_CollarHexBolt_${ i }`, 'metal' );
		bolt.position.set( bx, boltTopY + 0.006, bz );
		bolt.rotation.y = angle + ( i * 0.37 );
		group.add( bolt );

	}

	// 5. Heavy Forged Iron Grate Bars seated inside the hearth basin
	const grateY = bowlBaseY + 0.25;
	const grateRingGeo = ctx.trackGeo( _createChamferedRingGeometry( 0.495, 0.455, 0.026, 0.004, 48, 4, 1 ) );
	const grateRing = ctx.makeMesh( grateRingGeo, castIronMat, 'Hearth_IronGrateRing', 'metal' );
	grateRing.position.y = grateY;
	group.add( grateRing );

	const grateBarCount = 7;

	for ( let i = 0; i < grateBarCount; i ++ ) {

		const frac = ( i / ( grateBarCount - 1 ) ) * 2 - 1; // [-1 .. 1]
		const gz = frac * 0.37;
		const chord = 2 * Math.sqrt( Math.max( 0.04, 0.465 * 0.465 - gz * gz ) );
		const barGeo = ctx.trackGeo( _createChamferedBoxGeometry( chord, 0.024, 0.026, 0.004, 1, 2.0 ) );
		const bar = ctx.makeMesh( barGeo, castIronMat, `Hearth_GrateBar_${ i }`, 'metal' );
		bar.position.set( 0, grateY, gz );
		group.add( bar );

	}

	const tieBarGeo = ctx.trackGeo( _createChamferedBoxGeometry( 0.028, 0.020, 0.88, 0.004, 1, 2.0 ) );
	const tieBar = ctx.makeMesh( tieBarGeo, castIronMat, 'Hearth_GrateTieBar', 'metal' );
	tieBar.position.set( 0, grateY - 0.012, 0 );
	group.add( tieBar );

	// 6. Sculpted Glowing Incandescent Ember Bed + Molten Coal Nuggets
	const emberBaseY = grateY + 0.014;
	const emberGeo = ctx.trackGeo( new SphereGeometry( 0.41, 48, 20, 0, _TAU, 0, Math.PI * 0.5 ) );
	const ePos = emberGeo.getAttribute( 'position' );

	for ( let i = 0; i < ePos.count; i ++ ) {

		const ex = ePos.getX( i );
		const ey = ePos.getY( i );
		const ez = ePos.getZ( i );
		const mound = 0.24 + 0.045 * Math.sin( ex * 17 + ez * 11 ) * Math.cos( ez * 19 - ex * 9 );
		ePos.setY( i, ey * mound );

	}

	ePos.needsUpdate = true;
	emberGeo.computeVertexNormals();
	_ensureUV2( emberGeo );

	const emberBed = ctx.makeMesh( emberGeo, emberMat, 'Hearth_IncandescentEmberBed', 'emissive', false, true );
	emberBed.position.y = emberBaseY;
	group.add( emberBed );

	// 14 glowing faceted molten coal nuggets nestled across the ember dome
	const coalGeo = ctx.trackGeo( _createCutCrystalPrismGeometry( 0.042, 0.046 ) );

	for ( let i = 0; i < 14; i ++ ) {

		const a = i * 2.39996323; // golden-angle phyllotaxis packing
		const r = 0.06 + Math.sqrt( ( i + 0.5 ) / 14 ) * 0.30;
		const coal = ctx.makeMesh( coalGeo, hotCoalMat, `Hearth_MoltenCoal_${ i }`, 'emissive', false, false );
		coal.position.set(
			Math.cos( a ) * r,
			emberBaseY + 0.025 + ( 1 - r / 0.38 ) * 0.055,
			Math.sin( a ) * r
		);
		coal.rotation.set( i * 0.7, a, i * 0.45 );
		coal.scale.set( 0.8 + ( i % 3 ) * 0.22, 0.6 + ( i % 2 ) * 0.25, 0.85 + ( ( i + 1 ) % 3 ) * 0.18 );
		group.add( coal );

	}

	// 7. 5 Charred Split Logs interlocked naturally over the grate & embers
	// Split half-round log profile extruded along log axis with chamfered ends
	const logShape = new Shape();
	const lr = 0.056;
	logShape.moveTo( - lr, 0 );
	logShape.lineTo( lr, 0 );

	for ( let k = 0; k <= 12; k ++ ) {

		const a = ( k / 12 ) * Math.PI;
		const barkBump = 1 + 0.06 * Math.sin( a * 7 );
		logShape.lineTo( Math.cos( a ) * lr * barkBump, Math.sin( a ) * lr * 0.88 * barkBump );

	}

	logShape.closePath();

	const logLen = 0.50;
	const logGeo = ctx.trackGeo( new ExtrudeGeometry( logShape, {
		depth: logLen,
		bevelEnabled: true,
		bevelThickness: 0.008,
		bevelSize: 0.006,
		bevelSegments: 2,
		curveSegments: 8
	} ) );
	logGeo.translate( 0, - lr * 0.35, - logLen * 0.5 );
	logGeo.computeVertexNormals();
	_applyBoxUVsAndUV2( logGeo, 2.2 );

	const logConfigs = [
		{ x: - 0.10, y: emberBaseY + 0.075, z: 0.04, rx: 0.22, ry: 0.45, rz: 0.12 },
		{ x: 0.11, y: emberBaseY + 0.082, z: - 0.05, rx: - 0.24, ry: 1.65, rz: - 0.15 },
		{ x: - 0.04, y: emberBaseY + 0.125, z: - 0.11, rx: 0.34, ry: 2.85, rz: 0.18 },
		{ x: 0.08, y: emberBaseY + 0.132, z: 0.10, rx: - 0.30, ry: 4.10, rz: - 0.10 },
		{ x: - 0.02, y: emberBaseY + 0.165, z: 0.01, rx: 0.28, ry: 5.30, rz: 0.22 }
	];

	for ( let i = 0; i < logConfigs.length; i ++ ) {

		const cfg = logConfigs[ i ];
		const log = ctx.makeMesh( logGeo, charredWoodMat, `Hearth_CharredSplitLog_${ i }`, 'wood' );
		log.position.set( cfg.x, cfg.y, cfg.z );
		log.rotation.set( cfg.rx, cfg.ry, cfg.rz );
		group.add( log );

	}

	const fireAnchorY = emberBaseY + 0.14;
	group.userData.fireAnchor = new Vector3( 0, fireAnchorY, 0 );
	ctx.addSocket( group, 'socket_fire_emitter', 0, fireAnchorY, 0, 0 );

	return _finalizeArchAsset( group, 'IndustrialForgeHearth', ctx );

}
