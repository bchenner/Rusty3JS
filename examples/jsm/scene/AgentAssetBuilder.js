/**
 * Declarative, compositional multi-part 3D asset builder and AI-mesh studio post-processor
 * designed specifically for AI coding agents authoring studio-ready Rusty3JS assets.
 *
 * Inspired by compositional 3D modeling systems (`PartCrafter`, `HoloPart`, `QuadLoom`),
 * providing semantic part-to-part anchoring (`base.top`, `seat.bottomLeft`, `body.front`),
 * automatic symmetry mirroring, Blender-style modifier chains, physically plausible studio
 * PBR material clamping, automatic grounding, and built-in topology quality auditing.
 *
 * Includes:
 * - {@link buildStudioAsset} — Declarative multi-part asset compiler with semantic anchoring & topology audit
 * - {@link STUDIO_ASSET_TEMPLATES} — Frozen catalog of 5 studio-grade multi-part reference blueprints
 * - {@link prepareAI3DAsset} — Studio post-processor for raw AI-generated meshes (Tripo / TRELLIS.2 / Hunyuan3D)
 *
 * 100% WebGL + WebGPU safe (imports exclusively from `'three'` and sibling scene modules).
 *
 * @module AgentAssetBuilder
 */

import {
	Box3,
	Color,
	CylinderGeometry,
	Group,
	Mesh,
	MeshPhysicalMaterial,
	MeshStandardMaterial,
	TorusGeometry,
	Vector3
} from 'three';

import {
	ModifierStack,
	createBeveledBoxGeometry
} from './GeometryModifiers.js';

import {
	normalizeAssetScaleAndGround,
	sanitizeStudioMaterials
} from './GLTFStudioImporter.js';

import {
	analyzeMeshTopology,
	createQuadExtrude,
	createQuadLathe,
	createQuadLoft,
	createQuadSphere,
	createQuadTube,
	generateCleanUVs,
	mirrorSymmetryMesh,
	repairMeshTopology
} from './TopologyTools.js';

const DEG_TO_RAD = Math.PI / 180.0;
const _vCenter = /*@__PURE__*/ new Vector3();

// ---------------------------------------------------------------------------
// Internal Helpers
// ---------------------------------------------------------------------------

/**
 * Recursively freezes a plain object or array.
 *
 * @private
 * @param {any} value - Value to deep-freeze.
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
 * Maps a numeric score (`0..100`) to a studio letter grade.
 *
 * @private
 * @param {number} score - Score in `[0, 100]`.
 * @return {string} Grade string.
 */
function _scoreToGrade( score ) {

	if ( score >= 95 ) return 'A+';
	if ( score >= 88 ) return 'A';
	if ( score >= 78 ) return 'B';
	if ( score >= 65 ) return 'C';
	if ( score >= 50 ) return 'D';
	return 'F';

}

/**
 * Creates a physically plausible studio PBR material from a plain descriptor,
 * clamping extreme chalky/crushed albedos and enforcing `roughness >= 0.08`.
 *
 * @private
 * @param {Object} [spec={}] - Material specification object.
 * @param {string} [name=''] - Optional material name.
 * @return {MeshStandardMaterial|MeshPhysicalMaterial} Calibrated studio material.
 */
function _createStudioMaterial( spec = {}, name = '' ) {

	if ( spec && spec.isMaterial === true ) return spec;

	const s = spec || {};
	const metalness = Math.max( 0, Math.min( 1, typeof s.metalness === 'number' && Number.isFinite( s.metalness ) ? s.metalness : 0.0 ) );
	const rawRoughness = typeof s.roughness === 'number' && Number.isFinite( s.roughness ) ? s.roughness : 0.5;
	const roughness = Math.max( 0.08, Math.min( 1.0, rawRoughness ) );

	const color = new Color( s.color !== undefined ? s.color : 0x8a8f98 );
	const maxAlbedo = metalness > 0.5 ? 0.95 : 0.86;
	const minAlbedo = 0.015;
	color.r = Math.max( minAlbedo, Math.min( maxAlbedo, color.r ) );
	color.g = Math.max( minAlbedo, Math.min( maxAlbedo, color.g ) );
	color.b = Math.max( minAlbedo, Math.min( maxAlbedo, color.b ) );

	const isPhysical = (
		( typeof s.clearcoat === 'number' && s.clearcoat > 0 ) ||
		( typeof s.sheen === 'number' && s.sheen > 0 ) ||
		( typeof s.transmission === 'number' && s.transmission > 0 ) ||
		typeof s.ior === 'number'
	);

	const params = {
		name: name || s.name || '',
		color,
		roughness,
		metalness,
		envMapIntensity: typeof s.envMapIntensity === 'number' && Number.isFinite( s.envMapIntensity ) ? s.envMapIntensity : 1.0
	};

	if ( s.emissive !== undefined ) {

		params.emissive = new Color( s.emissive );
		params.emissiveIntensity = typeof s.emissiveIntensity === 'number' && Number.isFinite( s.emissiveIntensity )
			? s.emissiveIntensity
			: 1.0;

	}

	if ( typeof s.opacity === 'number' && Number.isFinite( s.opacity ) ) {

		params.opacity = Math.max( 0, Math.min( 1, s.opacity ) );

	}

	if ( s.transparent !== undefined ) {

		params.transparent = Boolean( s.transparent );

	} else if ( params.opacity !== undefined && params.opacity < 1.0 ) {

		params.transparent = true;

	}

	if ( isPhysical ) {

		if ( typeof s.clearcoat === 'number' ) params.clearcoat = Math.max( 0, Math.min( 1, s.clearcoat ) );
		if ( typeof s.clearcoatRoughness === 'number' ) params.clearcoatRoughness = Math.max( 0.05, Math.min( 1, s.clearcoatRoughness ) );
		if ( typeof s.sheen === 'number' ) params.sheen = Math.max( 0, Math.min( 1, s.sheen ) );
		if ( typeof s.sheenRoughness === 'number' ) params.sheenRoughness = Math.max( 0.08, Math.min( 1, s.sheenRoughness ) );
		if ( s.sheenColor !== undefined ) params.sheenColor = new Color( s.sheenColor );
		if ( typeof s.transmission === 'number' ) params.transmission = Math.max( 0, Math.min( 1, s.transmission ) );
		if ( typeof s.ior === 'number' ) params.ior = Math.max( 1.0, Math.min( 2.5, s.ior ) );

		return new MeshPhysicalMaterial( params );

	}

	return new MeshStandardMaterial( params );

}

/**
 * Instantiates a clean primitive `BufferGeometry` for a declarative blueprint part.
 *
 * @private
 * @param {string} type - Primitive type identifier.
 * @param {Object} [params={}] - Primitive parameters.
 * @return {BufferGeometry} Generated geometry.
 */
function _createPartGeometry( type, params = {} ) {

	const p = params || {};

	switch ( type ) {

		case 'quadSphere': {

			const radius = p.radius !== undefined ? p.radius : 0.5;
			const subdivisions = p.subdivisions !== undefined ? p.subdivisions : 4;
			return createQuadSphere( radius, subdivisions );

		}

		case 'beveledBox': {

			const w = p.width !== undefined ? p.width : ( p.w !== undefined ? p.w : 1 );
			const h = p.height !== undefined ? p.height : ( p.h !== undefined ? p.h : 1 );
			const d = p.depth !== undefined ? p.depth : ( p.d !== undefined ? p.d : 1 );
			return createBeveledBoxGeometry( w, h, d, {
				bevel: p.bevel !== undefined ? p.bevel : 0.03,
				segments: p.segments !== undefined ? p.segments : 3
			} );

		}

		case 'quadLoft': {

			return createQuadLoft( p.profiles, p );

		}

		case 'quadLathe': {

			const prof = p.profile || p.profile2D || p.points;
			return createQuadLathe( prof, p );

		}

		case 'quadExtrude': {

			const source = p.points || p.points2D || p.shapeSpec || p;
			return createQuadExtrude( source, p );

		}

		case 'quadTube': {

			const spine = p.points || p.curve;
			let radiusOpt = p.radius;

			if ( radiusOpt && typeof radiusOpt === 'object' && ! Array.isArray( radiusOpt ) ) {

				const r0 = radiusOpt.start !== undefined ? radiusOpt.start : 0.05;
				const r1 = radiusOpt.end !== undefined ? radiusOpt.end : r0;
				radiusOpt = ( t ) => r0 + ( r1 - r0 ) * t;

			} else if ( p.radiusStart !== undefined || p.radiusEnd !== undefined ) {

				const r0 = p.radiusStart !== undefined ? p.radiusStart : 0.05;
				const r1 = p.radiusEnd !== undefined ? p.radiusEnd : r0;
				radiusOpt = ( t ) => r0 + ( r1 - r0 ) * t;

			}

			return createQuadTube( spine, {
				...p,
				radius: radiusOpt !== undefined ? radiusOpt : 0.05
			} );

		}

		case 'cylinder': {

			const rTop = p.radiusTop !== undefined ? p.radiusTop : ( p.radius !== undefined ? p.radius : 0.5 );
			const rBottom = p.radiusBottom !== undefined ? p.radiusBottom : ( p.radius !== undefined ? p.radius : 0.5 );
			const height = p.height !== undefined ? p.height : 1.0;
			const radialSegments = p.radialSegments !== undefined ? p.radialSegments : 16;
			const openEnded = Boolean( p.openEnded );

			if ( rTop > 1e-4 && rBottom > 1e-4 && p.thetaLength === undefined ) {

				return createQuadLoft( [
					{ shape: 'circle', radius: rBottom, y: - height * 0.5 },
					{ shape: 'circle', radius: rTop, y: height * 0.5 }
				], {
					radialSegments,
					capStart: ! openEnded,
					capEnd: ! openEnded,
					supportLoops: p.supportLoops !== undefined ? Boolean( p.supportLoops ) : false
				} );

			}

			const cyl = new CylinderGeometry(
				rTop,
				rBottom,
				height,
				radialSegments,
				p.heightSegments !== undefined ? p.heightSegments : 1,
				openEnded,
				p.thetaStart !== undefined ? p.thetaStart : 0,
				p.thetaLength !== undefined ? p.thetaLength : Math.PI * 2
			);
			cyl.computeBoundingBox();
			cyl.computeBoundingSphere();
			return cyl;

		}

		case 'torus': {

			const torus = new TorusGeometry(
				p.radius !== undefined ? p.radius : 0.5,
				p.tube !== undefined ? p.tube : 0.12,
				p.radialSegments !== undefined ? p.radialSegments : 16,
				p.tubularSegments !== undefined ? p.tubularSegments : 32,
				p.arc !== undefined ? p.arc : Math.PI * 2
			);
			torus.computeBoundingBox();
			torus.computeBoundingSphere();
			return torus;

		}

		default:
			throw new Error( `AgentAssetBuilder: Unknown part primitive type "${ type }".` );

	}

}

/**
 * Executes an optional Blender-style modifier list via `ModifierStack` / `mirrorSymmetryMesh`.
 *
 * @private
 * @param {BufferGeometry} baseGeometry - Initial primitive geometry.
 * @param {Array<Object>} modifiers - Modifier specifications.
 * @return {BufferGeometry} Evaluated geometry with guaranteed UVs and bounds.
 */
function _applyPartModifiers( baseGeometry, modifiers ) {

	if ( ! Array.isArray( modifiers ) || modifiers.length === 0 ) return baseGeometry;

	const stack = new ModifierStack( baseGeometry );

	for ( let i = 0; i < modifiers.length; i ++ ) {

		const mod = modifiers[ i ];
		if ( ! mod || mod.enabled === false ) continue;
		const { type, ...modOpts } = mod;

		switch ( type ) {

			case 'bevel':
				stack.addBevel( modOpts );
				break;
			case 'subdivide':
				stack.addSubdivide( modOpts );
				break;
			case 'smooth':
				stack.addSmooth( modOpts );
				break;
			case 'solidify':
				stack.addSolidify( modOpts );
				break;
			case 'displace':
				stack.addDisplace( modOpts );
				break;
			case 'mirror':
				stack.addCustom( mirrorSymmetryMesh, modOpts );
				break;
			default:
				throw new Error( `AgentAssetBuilder: Unknown modifier type "${ type }".` );

		}

	}

	const evaluated = stack.evaluate();
	stack.dispose();
	baseGeometry.dispose();

	if ( ! evaluated.attributes.uv ) {

		generateCleanUVs( evaluated, { mode: 'box', inPlace: true } );

	}

	return evaluated;

}

/**
 * Splits a semantic anchor token string (e.g. `'bottomLeft'`, `'topFrontRight'`, `'center'`)
 * into canonical lowercase directional tokens.
 *
 * @private
 * @param {string} anchorStr - Raw anchor or align string.
 * @return {Array<string>} Directional tokens.
 */
function _parseAnchorTokens( anchorStr ) {

	if ( ! anchorStr || typeof anchorStr !== 'string' ) return [ 'center' ];

	const words = anchorStr
		.replace( /([a-z])([A-Z])/g, '$1 $2' )
		.replace( /[^a-zA-Z]+/g, ' ' )
		.toLowerCase()
		.trim()
		.split( /\s+/ )
		.filter( Boolean );

	return words.length > 0 ? words : [ 'center' ];

}

/**
 * Evaluates a point on a `Box3` matching directional anchor tokens
 * (`top`, `bottom`, `left`, `right`, `front`, `back`, `center`, or combinations).
 *
 * @private
 * @param {Box3} box - Target bounding box.
 * @param {Array<string>} tokens - Parsed directional tokens.
 * @return {Vector3} Resolved 3D point on the box.
 */
function _resolveBoxAnchorPoint( box, tokens ) {

	box.getCenter( _vCenter );
	const pt = _vCenter.clone();

	for ( let i = 0; i < tokens.length; i ++ ) {

		switch ( tokens[ i ] ) {

			case 'top':
				pt.y = box.max.y;
				break;
			case 'bottom':
				pt.y = box.min.y;
				break;
			case 'left':
				pt.x = box.min.x;
				break;
			case 'right':
				pt.x = box.max.x;
				break;
			case 'front':
				pt.z = box.max.z;
				break;
			case 'back':
				pt.z = box.min.z;
				break;
			case 'center':
			default:
				break;

		}

	}

	return pt;

}

/**
 * Auto-infers natural opposing alignment tokens from a target anchor so attached parts
 * sit flush against target surfaces with zero floating gap.
 *
 * @private
 * @param {Array<string>} anchorTokens - Target anchor tokens.
 * @return {Array<string>} Inferred self-alignment tokens.
 */
function _inferAlignTokens( anchorTokens ) {

	const opposite = {
		top: 'bottom',
		bottom: 'top',
		left: 'right',
		right: 'left',
		front: 'back',
		back: 'front',
		center: 'center'
	};

	if ( anchorTokens.length === 1 ) {

		return [ opposite[ anchorTokens[ 0 ] ] || 'center' ];

	}

	const hasVertical = anchorTokens.includes( 'top' ) || anchorTokens.includes( 'bottom' );

	if ( hasVertical ) {

		// Stack flush vertically (opposite top/bottom) while keeping corners flush horizontally
		return anchorTokens.map( ( tok ) => {

			if ( tok === 'top' || tok === 'bottom' ) return opposite[ tok ];
			return tok;

		} );

	}

	return [ 'center' ];

}

/**
 * Creates a clean reflected clone of `geometry` across the specified local axis (`'x' | 'y' | 'z'`),
 * reversing triangle winding and negating the reflected normal component so outward orientation
 * and positive determinant are preserved without negative mesh scale.
 *
 * @private
 * @param {BufferGeometry} geometry - Source geometry.
 * @param {string} axis - Mirror axis (`'x' | 'y' | 'z'`).
 * @return {BufferGeometry} Reflected geometry clone with outward winding.
 */
function _cloneReflectedGeometry( geometry, axis ) {

	const cloned = geometry.clone();
	const axisIdx = axis === 'y' ? 1 : ( axis === 'z' ? 2 : 0 );

	const pos = cloned.attributes.position;

	if ( pos ) {

		for ( let i = 0; i < pos.count; i ++ ) {

			if ( axisIdx === 0 ) pos.setX( i, - pos.getX( i ) );
			else if ( axisIdx === 1 ) pos.setY( i, - pos.getY( i ) );
			else pos.setZ( i, - pos.getZ( i ) );

		}

		pos.needsUpdate = true;

	}

	const norm = cloned.attributes.normal;

	if ( norm ) {

		for ( let i = 0; i < norm.count; i ++ ) {

			if ( axisIdx === 0 ) norm.setX( i, - norm.getX( i ) );
			else if ( axisIdx === 1 ) norm.setY( i, - norm.getY( i ) );
			else norm.setZ( i, - norm.getZ( i ) );

		}

		norm.needsUpdate = true;

	}

	if ( cloned.index ) {

		const idx = cloned.index.array;

		for ( let i = 0; i < idx.length; i += 3 ) {

			const tmp = idx[ i + 1 ];
			idx[ i + 1 ] = idx[ i + 2 ];
			idx[ i + 2 ] = tmp;

		}

		cloned.index.needsUpdate = true;

	} else if ( pos ) {

		const arr = pos.array;

		for ( let i = 0; i < pos.count; i += 3 ) {

			const b1 = ( i + 1 ) * 3;
			const b2 = ( i + 2 ) * 3;

			for ( let c = 0; c < 3; c ++ ) {

				const tmp = arr[ b1 + c ];
				arr[ b1 + c ] = arr[ b2 + c ];
				arr[ b2 + c ] = tmp;

			}

			if ( norm ) {

				const na = norm.array;

				for ( let c = 0; c < 3; c ++ ) {

					const tmp = na[ b1 + c ];
					na[ b1 + c ] = na[ b2 + c ];
					na[ b2 + c ] = tmp;

				}

			}

		}

		pos.needsUpdate = true;
		if ( norm ) norm.needsUpdate = true;

	}

	cloned.computeBoundingBox();
	cloned.computeBoundingSphere();
	return cloned;

}

// ---------------------------------------------------------------------------
// 1. Declarative Multi-Part Studio Asset Builder
// ---------------------------------------------------------------------------

/**
 * Compiles a concise declarative multi-part 3D blueprint into a grounded, shadow-enabled,
 * studio-calibrated Three.js `Group` with semantic part anchoring, symmetry mirroring,
 * Blender-style modifier stacks, and an automatic per-part topology audit.
 *
 * @param {Object} blueprint - Asset specification `{ name, materials?, parts, normalize?, audit? }`.
 * @param {Object} [options={}] - Optional overrides (`{ normalize?, audit? }`).
 * @return {{ root: Group, parts: Map<string, Mesh>, materials: Map<string, Material>, bounds: Box3, topologyReport: Object, dispose: Function }} Compiled studio asset bundle.
 */
export function buildStudioAsset( blueprint, options = {} ) {

	if ( typeof blueprint === 'string' ) {

		const key = blueprint.trim().toUpperCase();
		const tpl = STUDIO_ASSET_TEMPLATES[ key ];

		if ( ! tpl ) {

			throw new Error( `buildStudioAsset: Unknown template "${ blueprint }". Available: ${ Object.keys( STUDIO_ASSET_TEMPLATES ).join( ', ' ) }.` );

		}

		blueprint = tpl;

	}

	if ( ! blueprint || typeof blueprint !== 'object' || ! Array.isArray( blueprint.parts ) ) {

		throw new TypeError( 'buildStudioAsset: Expected a blueprint object with a parts array.' );

	}

	const opts = options || {};
	const root = new Group();
	root.name = blueprint.name || 'StudioAsset';

	const parts = new Map();
	const materials = new Map();

	// 1. Build reusable named material palette
	if ( blueprint.materials && typeof blueprint.materials === 'object' ) {

		const matKeys = Object.keys( blueprint.materials );

		for ( let i = 0; i < matKeys.length; i ++ ) {

			const key = matKeys[ i ];
			materials.set( key, _createStudioMaterial( blueprint.materials[ key ], key ) );

		}

	}

	let defaultMat = null;

	const resolveMaterial = ( matRef, partId ) => {

		if ( typeof matRef === 'string' ) {

			const existing = materials.get( matRef );
			if ( existing ) return existing;
			throw new Error( `buildStudioAsset: Unknown material key "${ matRef }" on part "${ partId }".` );

		}

		if ( matRef && typeof matRef === 'object' ) {

			const inlineMat = _createStudioMaterial( matRef, `${ partId }_mat` );
			materials.set( `${ partId }_mat`, inlineMat );
			return inlineMat;

		}

		if ( ! defaultMat ) {

			defaultMat = _createStudioMaterial( { color: 0x8f949c, roughness: 0.45, metalness: 0.1 }, 'defaultStudio' );
			materials.set( 'defaultStudio', defaultMat );

		}

		return defaultMat;

	};

	// 2. Construct, modify, orient, anchor, and optionally mirror each part
	for ( let i = 0; i < blueprint.parts.length; i ++ ) {

		const spec = blueprint.parts[ i ];
		const id = spec.id || `part_${ i }`;

		let geom = _createPartGeometry( spec.type, spec.params );
		if ( Array.isArray( spec.modifiers ) && spec.modifiers.length > 0 ) {

			geom = _applyPartModifiers( geom, spec.modifiers );

		}

		const mat = resolveMaterial( spec.material, id );
		const mesh = new Mesh( geom, mat );
		mesh.name = id;
		mesh.castShadow = spec.castShadow !== undefined ? Boolean( spec.castShadow ) : true;
		mesh.receiveShadow = spec.receiveShadow !== undefined ? Boolean( spec.receiveShadow ) : true;

		// Apply rotation (radians or degrees) and scale before computing oriented bounding box
		if ( Array.isArray( spec.rotationDeg ) ) {

			mesh.rotation.set(
				( spec.rotationDeg[ 0 ] || 0 ) * DEG_TO_RAD,
				( spec.rotationDeg[ 1 ] || 0 ) * DEG_TO_RAD,
				( spec.rotationDeg[ 2 ] || 0 ) * DEG_TO_RAD
			);

		} else if ( Array.isArray( spec.rotation ) ) {

			mesh.rotation.set(
				spec.rotation[ 0 ] || 0,
				spec.rotation[ 1 ] || 0,
				spec.rotation[ 2 ] || 0
			);

		}

		if ( typeof spec.scale === 'number' ) {

			mesh.scale.setScalar( spec.scale );

		} else if ( Array.isArray( spec.scale ) ) {

			mesh.scale.set(
				spec.scale[ 0 ] !== undefined ? spec.scale[ 0 ] : 1,
				spec.scale[ 1 ] !== undefined ? spec.scale[ 1 ] : 1,
				spec.scale[ 2 ] !== undefined ? spec.scale[ 2 ] : 1
			);

		}

		// Resolve world position via semantic anchor or explicit position
		if ( typeof spec.attachTo === 'string' && spec.attachTo.length > 0 ) {

			const dotIdx = spec.attachTo.indexOf( '.' );
			const targetId = dotIdx >= 0 ? spec.attachTo.slice( 0, dotIdx ) : spec.attachTo;
			const anchorStr = dotIdx >= 0 ? spec.attachTo.slice( dotIdx + 1 ) : 'top';
			const targetMesh = parts.get( targetId );

			if ( ! targetMesh ) {

				throw new Error( `buildStudioAsset: Part "${ id }" cannot attachTo unknown or unbuilt part "${ targetId }".` );

			}

			targetMesh.updateMatrixWorld( true );
			const targetBox = new Box3().setFromObject( targetMesh );
			const anchorTokens = _parseAnchorTokens( anchorStr );
			const anchorPt = _resolveBoxAnchorPoint( targetBox, anchorTokens );

			const alignTokens = spec.align
				? _parseAnchorTokens( spec.align )
				: _inferAlignTokens( anchorTokens );

			mesh.position.set( 0, 0, 0 );
			mesh.updateMatrixWorld( true );
			const selfBox = new Box3().setFromObject( mesh );
			const selfRefPt = _resolveBoxAnchorPoint( selfBox, alignTokens );

			const ox = Array.isArray( spec.offset ) ? ( spec.offset[ 0 ] || 0 ) : 0;
			const oy = Array.isArray( spec.offset ) ? ( spec.offset[ 1 ] || 0 ) : 0;
			const oz = Array.isArray( spec.offset ) ? ( spec.offset[ 2 ] || 0 ) : 0;

			mesh.position.set(
				anchorPt.x - selfRefPt.x + ox,
				anchorPt.y - selfRefPt.y + oy,
				anchorPt.z - selfRefPt.z + oz
			);

		} else if ( Array.isArray( spec.position ) ) {

			mesh.position.set(
				spec.position[ 0 ] || 0,
				spec.position[ 1 ] || 0,
				spec.position[ 2 ] || 0
			);

		}

		root.add( mesh );
		mesh.updateMatrixWorld( true );
		parts.set( id, mesh );

		// Optional part-level symmetry mirroring (`<id>_mirror`)
		if ( spec.mirror === 'x' || spec.mirror === 'y' || spec.mirror === 'z' ) {

			const axis = spec.mirror;
			const mirrorGeom = _cloneReflectedGeometry( mesh.geometry, axis );
			const mirrorMesh = new Mesh( mirrorGeom, mat );
			const mirrorId = `${ id }_mirror`;
			mirrorMesh.name = mirrorId;
			mirrorMesh.castShadow = mesh.castShadow;
			mirrorMesh.receiveShadow = mesh.receiveShadow;
			mirrorMesh.scale.copy( mesh.scale );

			if ( axis === 'x' ) {

				mirrorMesh.position.set( - mesh.position.x, mesh.position.y, mesh.position.z );
				mirrorMesh.rotation.set( mesh.rotation.x, - mesh.rotation.y, - mesh.rotation.z );

			} else if ( axis === 'y' ) {

				mirrorMesh.position.set( mesh.position.x, - mesh.position.y, mesh.position.z );
				mirrorMesh.rotation.set( - mesh.rotation.x, mesh.rotation.y, - mesh.rotation.z );

			} else {

				mirrorMesh.position.set( mesh.position.x, mesh.position.y, - mesh.position.z );
				mirrorMesh.rotation.set( - mesh.rotation.x, - mesh.rotation.y, mesh.rotation.z );

			}

			root.add( mirrorMesh );
			mirrorMesh.updateMatrixWorld( true );
			parts.set( mirrorId, mirrorMesh );

		}

	}

	// 3. Ground to Y = 0 (and optional targetHeight / centerXZ)
	const normCfg = {
		...( blueprint.normalize || {} ),
		...( opts.normalize || {} )
	};

	normalizeAssetScaleAndGround( root, {
		targetHeight: normCfg.targetHeight !== undefined ? normCfg.targetHeight : null,
		groundToY: normCfg.groundToY !== undefined ? normCfg.groundToY : 0,
		centerXZ: normCfg.centerXZ !== undefined ? Boolean( normCfg.centerXZ ) : true
	} );

	root.updateMatrixWorld( true );
	const bounds = new Box3().setFromObject( root );

	// 4. Per-part topology audit
	const shouldAudit = opts.audit !== undefined
		? Boolean( opts.audit )
		: ( blueprint.audit !== undefined ? Boolean( blueprint.audit ) : true );

	let topologyReport = null;

	if ( shouldAudit ) {

		const partReports = {};
		let totalTriangles = 0;
		let totalVertices = 0;
		let nonManifoldParts = 0;
		let scoreSum = 0;
		let partCount = 0;
		let allPassed = true;

		for ( const [ partId, mesh ] of parts.entries() ) {

			const rep = analyzeMeshTopology( mesh.geometry );
			partReports[ partId ] = rep;
			totalTriangles += rep.triangleCount;
			totalVertices += rep.vertexCount;
			if ( rep.nonManifoldEdges > 0 ) nonManifoldParts ++;
			if ( ! rep.passed ) allPassed = false;
			scoreSum += rep.score;
			partCount ++;

		}

		const overallScore = partCount > 0 ? Math.round( scoreSum / partCount ) : 0;
		const overallGrade = _scoreToGrade( overallScore );

		topologyReport = {
			passed: allPassed && nonManifoldParts === 0 && partCount > 0,
			overallScore,
			overallGrade,
			totalTriangles,
			totalVertices,
			nonManifoldParts,
			parts: partReports
		};

	}

	let disposed = false;

	/**
	 * Disposes all unique geometries and materials owned by this asset. Safe to call repeatedly.
	 */
	function dispose() {

		if ( disposed ) return;
		disposed = true;

		const seenGeoms = new Set();
		const seenMats = new Set();

		for ( const mesh of parts.values() ) {

			if ( mesh.geometry ) seenGeoms.add( mesh.geometry );
			if ( mesh.material ) seenMats.add( mesh.material );

		}

		for ( const mat of materials.values() ) {

			if ( mat ) seenMats.add( mat );

		}

		for ( const g of seenGeoms ) {

			if ( typeof g.dispose === 'function' ) g.dispose();

		}

		for ( const m of seenMats ) {

			if ( typeof m.dispose === 'function' ) m.dispose();

		}

		root.userData.disposed = true;

	}

	return {
		root,
		parts,
		materials,
		bounds,
		topologyReport,
		dispose
	};

}

// ---------------------------------------------------------------------------
// 2. Studio Reference Asset Templates Catalog
// ---------------------------------------------------------------------------

/**
 * Deeply frozen catalog of 5 studio-grade, multi-part declarative asset blueprints
 * demonstrating all-quad primitives, semantic part anchoring, symmetry mirroring,
 * and calibrated studio PBR palettes:
 *
 * - `STUDIO_MICROPHONE`: Broadcast desk mic with weighted quad-lathe base, beveled stand, parallel-transport boom arm, shock mount, and quad-sphere grille
 * - `DESIGNER_ARMCHAIR`: Mid-century lounge chair with mirrored beveled walnut legs, quad-loft cushion & backrest, and mirrored armrests
 * - `CINEMA_CAMERA_PROP`: Cinema camera chassis with quad-lathe prime lens barrel, beveled matte box, parallel-transport top handle, and EVF
 * - `ROBOT_MASCOT`: Articulated character mascot with quad-loft torso, beveled chest visor, quad-sphere head, and mirrored optics/antennas/limbs
 * - `CERAMIC_VASE_SET`: Trio of varied quad-lathe glazed studio vessels arranged flush on a beveled display tray
 *
 * @constant
 * @type {Readonly<Object<string, Readonly<Object>>>}
 */
export const STUDIO_ASSET_TEMPLATES = /*@__PURE__*/ _deepFreeze( {

	STUDIO_MICROPHONE: {
		name: 'StudioMicrophone',
		materials: {
			anodizedBlack: { color: 0x22252a, roughness: 0.38, metalness: 0.35 },
			brushedBrass: { color: 0xc9a86a, roughness: 0.26, metalness: 0.90 },
			darkSteel: { color: 0x3b4048, roughness: 0.30, metalness: 0.85 },
			grilleMesh: { color: 0x8f949e, roughness: 0.32, metalness: 0.82 }
		},
		parts: [
			{
				id: 'base',
				type: 'quadLathe',
				params: {
					profile: [
						[ 0, 0 ],
						[ 0.115, 0 ],
						[ 0.115, 0.014 ],
						[ 0.098, 0.026 ],
						[ 0.046, 0.036 ],
						[ 0.024, 0.048 ]
					],
					radialSegments: 24,
					supportLoops: true
				},
				material: 'anodizedBlack'
			},
			{
				id: 'standPost',
				type: 'beveledBox',
				params: { width: 0.032, height: 0.22, depth: 0.032, bevel: 0.005, segments: 2 },
				attachTo: 'base.top',
				material: 'darkSteel'
			},
			{
				id: 'boomArm',
				type: 'quadTube',
				params: {
					points: [
						[ 0, 0, 0 ],
						[ 0, 0.07, 0.02 ],
						[ 0, 0.13, 0.08 ],
						[ 0, 0.145, 0.145 ]
					],
					radius: 0.011,
					tubularSegments: 18,
					radialSegments: 12
				},
				attachTo: 'standPost.top',
				material: 'darkSteel'
			},
			{
				id: 'shockMount',
				type: 'torus',
				params: { radius: 0.044, tube: 0.006, radialSegments: 12, tubularSegments: 24 },
				rotationDeg: [ 90, 0, 0 ],
				attachTo: 'boomArm.front',
				align: 'back',
				material: 'brushedBrass'
			},
			{
				id: 'micBody',
				type: 'quadLoft',
				params: {
					profiles: [
						{ shape: 'circle', radius: 0.021, y: 0 },
						{ shape: 'circle', radius: 0.027, y: 0.04 },
						{ shape: 'circle', radius: 0.029, y: 0.11 }
					],
					radialSegments: 16
				},
				attachTo: 'shockMount.center',
				align: 'center',
				material: 'anodizedBlack'
			},
			{
				id: 'micCapsule',
				type: 'quadSphere',
				params: { radius: 0.030, subdivisions: 4 },
				attachTo: 'micBody.top',
				material: 'grilleMesh'
			}
		]
	},

	DESIGNER_ARMCHAIR: {
		name: 'DesignerArmchair',
		materials: {
			walnut: { color: 0x5c3c24, roughness: 0.44, metalness: 0.04 },
			boucleFabric: { color: 0xd8d0c3, roughness: 0.86, metalness: 0.0, sheen: 0.45, sheenRoughness: 0.75, sheenColor: 0xe6dfd3 },
			accentLeather: { color: 0x7b4c32, roughness: 0.52, metalness: 0.02 }
		},
		parts: [
			{
				id: 'seat',
				type: 'quadLoft',
				params: {
					profiles: [
						{ shape: 'roundedRect', width: 0.62, depth: 0.58, cornerRadius: 0.08, y: 0 },
						{ shape: 'roundedRect', width: 0.66, depth: 0.62, cornerRadius: 0.09, y: 0.065 },
						{ shape: 'roundedRect', width: 0.63, depth: 0.59, cornerRadius: 0.09, y: 0.13 }
					],
					radialSegments: 24
				},
				material: 'boucleFabric'
			},
			{
				id: 'frontLeg',
				type: 'beveledBox',
				params: { width: 0.046, height: 0.36, depth: 0.046, bevel: 0.007, segments: 2 },
				attachTo: 'seat.bottomFrontLeft',
				offset: [ 0.055, 0, - 0.055 ],
				mirror: 'x',
				material: 'walnut'
			},
			{
				id: 'backLeg',
				type: 'beveledBox',
				params: { width: 0.046, height: 0.36, depth: 0.046, bevel: 0.007, segments: 2 },
				attachTo: 'seat.bottomBackLeft',
				offset: [ 0.055, 0, 0.055 ],
				mirror: 'x',
				material: 'walnut'
			},
			{
				id: 'backrest',
				type: 'quadLoft',
				params: {
					profiles: [
						{ shape: 'roundedRect', width: 0.60, depth: 0.12, cornerRadius: 0.04, position: [ 0, 0, 0 ] },
						{ shape: 'roundedRect', width: 0.62, depth: 0.11, cornerRadius: 0.04, position: [ 0, 0.23, - 0.03 ] },
						{ shape: 'roundedRect', width: 0.56, depth: 0.09, cornerRadius: 0.04, position: [ 0, 0.44, - 0.06 ] }
					],
					radialSegments: 20
				},
				attachTo: 'seat.topBack',
				align: 'bottomBack',
				material: 'boucleFabric'
			},
			{
				id: 'armrest',
				type: 'quadExtrude',
				params: {
					shape: 'roundedRect',
					width: 0.085,
					height: 0.20,
					cornerRadius: 0.028,
					depth: 0.46,
					bevelSize: 0.012,
					bevelThickness: 0.012,
					bevelSegments: 2
				},
				attachTo: 'seat.topLeft',
				align: 'bottomLeft',
				offset: [ 0, 0, 0.02 ],
				mirror: 'x',
				material: 'accentLeather'
			}
		]
	},

	CINEMA_CAMERA_PROP: {
		name: 'CinemaCameraProp',
		materials: {
			cinemaBody: { color: 0x24272d, roughness: 0.42, metalness: 0.25 },
			lensMetal: { color: 0x343840, roughness: 0.28, metalness: 0.82 },
			matteBoxBlack: { color: 0x1c1e22, roughness: 0.55, metalness: 0.10 },
			recordRed: { color: 0xc82828, roughness: 0.30, metalness: 0.15, emissive: 0x881010, emissiveIntensity: 0.8 }
		},
		parts: [
			{
				id: 'body',
				type: 'beveledBox',
				params: { width: 0.16, height: 0.15, depth: 0.22, bevel: 0.014, segments: 3 },
				material: 'cinemaBody'
			},
			{
				id: 'lensBarrel',
				type: 'quadLathe',
				params: {
					profile: [
						[ 0.046, 0 ],
						[ 0.048, 0.032 ],
						[ 0.053, 0.040 ],
						[ 0.053, 0.072 ],
						[ 0.047, 0.080 ],
						[ 0.051, 0.108 ],
						[ 0.051, 0.142 ],
						[ 0.045, 0.158 ]
					],
					radialSegments: 24,
					supportLoops: true
				},
				rotationDeg: [ 90, 0, 0 ],
				attachTo: 'body.front',
				align: 'back',
				material: 'lensMetal'
			},
			{
				id: 'matteBox',
				type: 'quadExtrude',
				params: {
					shape: 'roundedRect',
					width: 0.165,
					height: 0.118,
					cornerRadius: 0.015,
					depth: 0.062,
					bevelSize: 0.008,
					bevelThickness: 0.008,
					bevelSegments: 2
				},
				attachTo: 'lensBarrel.front',
				align: 'back',
				material: 'matteBoxBlack'
			},
			{
				id: 'topHandle',
				type: 'quadTube',
				params: {
					points: [
						[ 0, 0, - 0.075 ],
						[ 0, 0.065, - 0.058 ],
						[ 0, 0.074, 0 ],
						[ 0, 0.065, 0.058 ],
						[ 0, 0, 0.075 ]
					],
					radius: 0.013,
					tubularSegments: 20,
					radialSegments: 12
				},
				attachTo: 'body.top',
				align: 'bottom',
				material: 'lensMetal'
			},
			{
				id: 'viewfinder',
				type: 'beveledBox',
				params: { width: 0.064, height: 0.050, depth: 0.072, bevel: 0.007, segments: 2 },
				attachTo: 'body.back',
				align: 'front',
				offset: [ - 0.025, 0.028, 0 ],
				material: 'matteBoxBlack'
			},
			{
				id: 'tallyLight',
				type: 'quadSphere',
				params: { radius: 0.010, subdivisions: 3 },
				attachTo: 'body.topRight',
				align: 'bottomRight',
				offset: [ - 0.016, 0, 0.036 ],
				material: 'recordRed'
			}
		]
	},

	ROBOT_MASCOT: {
		name: 'RobotMascot',
		materials: {
			ceramicShell: { color: 0xd9dde2, roughness: 0.24, metalness: 0.08, clearcoat: 0.55, clearcoatRoughness: 0.18 },
			gunmetal: { color: 0x3b4049, roughness: 0.36, metalness: 0.78 },
			opticCyan: { color: 0x36c8e8, roughness: 0.14, metalness: 0.1, emissive: 0x1ba8d4, emissiveIntensity: 1.4 },
			accentOrange: { color: 0xd96b27, roughness: 0.34, metalness: 0.12 }
		},
		parts: [
			{
				id: 'torso',
				type: 'quadLoft',
				params: {
					profiles: [
						{ shape: 'roundedRect', width: 0.24, depth: 0.18, cornerRadius: 0.06, y: 0 },
						{ shape: 'roundedRect', width: 0.30, depth: 0.22, cornerRadius: 0.08, y: 0.16 },
						{ shape: 'roundedRect', width: 0.26, depth: 0.19, cornerRadius: 0.07, y: 0.32 }
					],
					radialSegments: 20
				},
				material: 'ceramicShell'
			},
			{
				id: 'chestVisor',
				type: 'beveledBox',
				params: { width: 0.17, height: 0.095, depth: 0.024, bevel: 0.007, segments: 2 },
				attachTo: 'torso.front',
				align: 'back',
				offset: [ 0, 0.02, - 0.004 ],
				material: 'opticCyan'
			},
			{
				id: 'neck',
				type: 'cylinder',
				params: { radiusTop: 0.052, radiusBottom: 0.066, height: 0.048, radialSegments: 16 },
				attachTo: 'torso.top',
				material: 'gunmetal'
			},
			{
				id: 'head',
				type: 'quadSphere',
				params: { radius: 0.132, subdivisions: 4 },
				scale: [ 1.08, 0.94, 0.98 ],
				attachTo: 'neck.top',
				material: 'ceramicShell'
			},
			{
				id: 'eye',
				type: 'quadSphere',
				params: { radius: 0.022, subdivisions: 3 },
				attachTo: 'head.front',
				align: 'center',
				offset: [ - 0.048, 0.014, - 0.010 ],
				mirror: 'x',
				material: 'opticCyan'
			},
			{
				id: 'antenna',
				type: 'quadTube',
				params: {
					points: [
						[ 0, 0, 0 ],
						[ - 0.014, 0.038, 0 ],
						[ - 0.026, 0.076, - 0.005 ]
					],
					radius: { start: 0.008, end: 0.005 },
					tubularSegments: 10,
					radialSegments: 8
				},
				attachTo: 'head.top',
				align: 'bottom',
				offset: [ - 0.046, - 0.010, 0 ],
				mirror: 'x',
				material: 'accentOrange'
			},
			{
				id: 'arm',
				type: 'quadTube',
				params: {
					points: [
						[ 0, 0, 0 ],
						[ - 0.042, - 0.045, 0.01 ],
						[ - 0.062, - 0.135, 0.024 ],
						[ - 0.052, - 0.22, 0.038 ]
					],
					radius: { start: 0.033, end: 0.024 },
					tubularSegments: 14,
					radialSegments: 12
				},
				attachTo: 'torso.left',
				align: 'topRight',
				offset: [ 0.010, 0.075, 0 ],
				mirror: 'x',
				material: 'gunmetal'
			},
			{
				id: 'leg',
				type: 'quadLoft',
				params: {
					profiles: [
						{ shape: 'roundedRect', width: 0.088, depth: 0.12, cornerRadius: 0.028, y: 0 },
						{ shape: 'circle', radius: 0.040, y: 0.055 },
						{ shape: 'circle', radius: 0.046, y: 0.21 }
					],
					radialSegments: 16
				},
				attachTo: 'torso.bottomLeft',
				align: 'topLeft',
				offset: [ 0.018, 0, 0 ],
				mirror: 'x',
				material: 'gunmetal'
			}
		]
	},

	CERAMIC_VASE_SET: {
		name: 'CeramicVaseSet',
		materials: {
			travertineTray: { color: 0xc9bfb0, roughness: 0.62, metalness: 0.02 },
			terracottaGlaze: { color: 0xb66246, roughness: 0.42, metalness: 0.02, clearcoat: 0.25, clearcoatRoughness: 0.35 },
			celadonGlaze: { color: 0x8ea99a, roughness: 0.22, metalness: 0.02, clearcoat: 0.72, clearcoatRoughness: 0.14 },
			cobaltGlaze: { color: 0x2b4b7c, roughness: 0.18, metalness: 0.04, clearcoat: 0.85, clearcoatRoughness: 0.12 }
		},
		parts: [
			{
				id: 'tray',
				type: 'beveledBox',
				params: { width: 0.56, height: 0.026, depth: 0.28, bevel: 0.008, segments: 2 },
				material: 'travertineTray'
			},
			{
				id: 'vaseTall',
				type: 'quadLathe',
				params: {
					profile: [
						[ 0, 0 ],
						[ 0.055, 0 ],
						[ 0.068, 0.055 ],
						[ 0.094, 0.145 ],
						[ 0.080, 0.235 ],
						[ 0.040, 0.295 ],
						[ 0.045, 0.345 ],
						[ 0.054, 0.365 ]
					],
					radialSegments: 24,
					supportLoops: true
				},
				attachTo: 'tray.top',
				align: 'bottom',
				offset: [ - 0.15, 0, - 0.01 ],
				material: 'terracottaGlaze'
			},
			{
				id: 'vaseRound',
				type: 'quadLathe',
				params: {
					profile: [
						[ 0, 0 ],
						[ 0.058, 0 ],
						[ 0.104, 0.065 ],
						[ 0.114, 0.125 ],
						[ 0.086, 0.185 ],
						[ 0.038, 0.220 ],
						[ 0.044, 0.245 ]
					],
					radialSegments: 24,
					supportLoops: true
				},
				attachTo: 'tray.top',
				align: 'bottom',
				offset: [ 0.04, 0, 0.01 ],
				material: 'celadonGlaze'
			},
			{
				id: 'vaseSmall',
				type: 'quadLathe',
				params: {
					profile: [
						[ 0, 0 ],
						[ 0.042, 0 ],
						[ 0.056, 0.045 ],
						[ 0.050, 0.110 ],
						[ 0.026, 0.165 ],
						[ 0.032, 0.185 ]
					],
					radialSegments: 20,
					supportLoops: true
				},
				attachTo: 'tray.top',
				align: 'bottom',
				offset: [ 0.185, 0, - 0.015 ],
				material: 'cobaltGlaze'
			}
		]
	}

} );

// ---------------------------------------------------------------------------
// 3. Raw AI-Generated 3D Mesh Studio Post-Processor
// ---------------------------------------------------------------------------

/**
 * Dedicated studio post-processor for raw AI-generated 3D meshes (Tripo, TRELLIS.2,
 * Hunyuan3D Marching-Cubes `.glb` exports or raw `BufferGeometry` outputs).
 *
 * Runs {@link repairMeshTopology} across every mesh (welding seams, stripping degenerates,
 * unifying face winding & flipping inside-out shells outward, optional Taubin smoothing,
 * crease-aware auto-smooth normals, and clean UV generation), then normalizes scale & grounds
 * to `Y = 0` via {@link normalizeAssetScaleAndGround} and sanitizes PBR materials via
 * {@link sanitizeStudioMaterials}.
 *
 * @param {Object3D|BufferGeometry|Object} objectOrGeometry - Raw `BufferGeometry`, `Mesh`, `Object3D`, or glTF result `{ scene }`.
 * @param {Object} [options={}] - Studio post-processing options.
 * @param {number} [options.weldTolerance=1e-5] - Spatial vertex weld tolerance.
 * @param {boolean} [options.removeDegenerates=true] - Remove zero-area slivers and duplicate faces.
 * @param {boolean} [options.unifyWinding=true] - Unify winding and flip inverted closed shells outward.
 * @param {number} [options.smoothIterations=0] - Taubin non-shrinking smoothing passes to remove voxel stair-stepping.
 * @param {number} [options.creaseAngle=45] - Crease-aware auto-smooth threshold in degrees.
 * @param {string|boolean} [options.generateUVs='if-missing'] - UV generation mode (`'if-missing' | 'box' | 'cylindrical' | 'spherical' | false`).
 * @param {?number} [options.targetHeight=null] - Optional uniform target height normalization in meters.
 * @param {?number} [options.groundToY=0] - Ground `Box3.min.y` to this world Y coordinate.
 * @param {boolean} [options.centerXZ=true] - Center asset X/Z bounds around origin.
 * @param {(number|boolean|null)} [options.minRoughness=0.12] - Minimum PBR roughness floor for non-reflective surfaces.
 * @param {number} [options.envMapIntensity] - Optional explicit `envMapIntensity`.
 * @param {?boolean} [options.castShadow=true] - Shadow casting flag.
 * @param {?boolean} [options.receiveShadow=true] - Shadow receiving flag.
 * @param {boolean} [options.assignRoles=true] - Heuristic `userData.role` material role tagging.
 * @param {boolean} [options.disposeOriginal=false] - Dispose replaced input geometries during repair.
 * @return {{ root: Object3D, topologyBefore: Object, topologyAfter: Object, bounds: Object, materialReport: Object, dispose: Function }} Cleaned studio-ready asset bundle.
 */
export function prepareAI3DAsset( objectOrGeometry, options = {} ) {

	const opts = options || {};
	let root;

	if ( objectOrGeometry && objectOrGeometry.isBufferGeometry === true ) {

		root = new Group();
		root.name = opts.name || 'AI3DAsset';
		const mat = _createStudioMaterial( opts.defaultMaterial || { color: 0x9aa0a8, roughness: 0.45, metalness: 0.05 }, 'aiDefaultMaterial' );
		const mesh = new Mesh( objectOrGeometry, mat );
		mesh.name = opts.meshName || 'ai_mesh_0';
		root.add( mesh );

	} else if ( objectOrGeometry && objectOrGeometry.isObject3D === true ) {

		root = objectOrGeometry;

	} else if ( objectOrGeometry && objectOrGeometry.scene && objectOrGeometry.scene.isObject3D === true ) {

		root = objectOrGeometry.scene;

	} else {

		throw new TypeError( 'prepareAI3DAsset: Expected a BufferGeometry, Three.js Object3D, or glTF result containing .scene.' );

	}

	const weldTolerance = opts.weldTolerance !== undefined ? opts.weldTolerance : 1e-5;
	const repairOpts = {
		weldTolerance,
		removeDegenerates: opts.removeDegenerates !== undefined ? Boolean( opts.removeDegenerates ) : true,
		unifyWinding: opts.unifyWinding !== undefined ? Boolean( opts.unifyWinding ) : true,
		smoothIterations: opts.smoothIterations !== undefined ? opts.smoothIterations : 0,
		creaseAngle: opts.creaseAngle !== undefined ? opts.creaseAngle : 45,
		generateUVs: opts.generateUVs !== undefined ? opts.generateUVs : 'if-missing'
	};

	const topologyBefore = analyzeMeshTopology( root, { weldTolerance } );

	const meshes = [];
	root.traverse( ( node ) => {

		if ( node.isMesh === true && node.geometry ) meshes.push( node );

	} );

	for ( let i = 0; i < meshes.length; i ++ ) {

		const mesh = meshes[ i ];
		const oldGeom = mesh.geometry;
		const repaired = repairMeshTopology( oldGeom, repairOpts );
		mesh.geometry = repaired.geometry;

		if ( opts.disposeOriginal === true && oldGeom && typeof oldGeom.dispose === 'function' ) {

			oldGeom.dispose();

		}

	}

	const bounds = normalizeAssetScaleAndGround( root, {
		targetHeight: opts.targetHeight !== undefined ? opts.targetHeight : null,
		groundToY: opts.groundToY !== undefined ? opts.groundToY : 0,
		centerXZ: opts.centerXZ !== undefined ? Boolean( opts.centerXZ ) : true
	} );

	const materialReport = sanitizeStudioMaterials( root, {
		minRoughness: opts.minRoughness !== undefined ? opts.minRoughness : 0.12,
		envMapIntensity: opts.envMapIntensity,
		castShadow: opts.castShadow !== undefined ? opts.castShadow : true,
		receiveShadow: opts.receiveShadow !== undefined ? opts.receiveShadow : true,
		assignRoles: opts.assignRoles !== undefined ? Boolean( opts.assignRoles ) : true
	} );

	const topologyAfter = analyzeMeshTopology( root, { weldTolerance } );

	let disposed = false;

	/**
	 * Disposes all unique geometries and materials under `root`. Safe to call multiple times.
	 */
	function dispose() {

		if ( disposed ) return;
		disposed = true;

		const seenGeoms = new Set();
		const seenMats = new Set();

		root.traverse( ( node ) => {

			if ( node.geometry && typeof node.geometry.dispose === 'function' ) {

				seenGeoms.add( node.geometry );

			}

			if ( Array.isArray( node.material ) ) {

				for ( let i = 0; i < node.material.length; i ++ ) {

					if ( node.material[ i ] ) seenMats.add( node.material[ i ] );

				}

			} else if ( node.material ) {

				seenMats.add( node.material );

			}

		} );

		for ( const g of seenGeoms ) g.dispose();
		for ( const m of seenMats ) {

			if ( typeof m.dispose === 'function' ) m.dispose();

		}

		root.userData.disposed = true;

	}

	return {
		root,
		topologyBefore,
		topologyAfter,
		bounds,
		materialReport,
		dispose
	};

}
