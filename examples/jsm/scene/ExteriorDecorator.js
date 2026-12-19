/**
 * High-level declarative one-call outdoor cinema world assembler combining
 * {@link TerrainGenerator}, {@link ArchitecturalKit}, {@link StudioPropKit},
 * {@link ProceduralScatter}, {@link CrowdDirector}, atmospheric outdoor lighting,
 * and named stage markers for actors and cameras.
 *
 * Renderer-agnostic base with optional WebGPU material (`materialResolver`) and sky
 * (`skyBuilder`) hooks so it runs identically in headless Node unit tests, WebGL,
 * and full procedural WebGPU cinema pipelines. Every generated mesh carries a clean
 * `userData.role` tag (`'terrain'`, `'water'`, `'cloth'`, `'wood'`, `'metal'`,
 * `'foliage'`, `'road'`, `'sidewalk'`, `'building'`, `'neon'`, `'concrete'`,
 * `'emissive'`, `'glass'`, `'plastic'`, `'floor'`, `'trim'`, `'window'`, `'fabric'`).
 *
 * @module ExteriorDecorator
 */

import {
	BoxGeometry,
	ConeGeometry,
	CylinderGeometry,
	DirectionalLight,
	DoubleSide,
	Group,
	HemisphereLight,
	Mesh,
	MeshStandardMaterial,
	Object3D,
	PlaneGeometry,
	PointLight,
	SphereGeometry,
	Vector3
} from 'three';

import { buildTerrain } from './TerrainGenerator.js';
import { buildCityBlock } from './ArchitecturalKit.js';
import {
	buildCrate,
	buildStreetLamp,
	buildStylizedCar,
	buildStylizedTree
} from './StudioPropKit.js';
import { Mulberry32, ProceduralScatter } from './ProceduralScatter.js';
import { CROWD_FORMATIONS, CrowdDirector } from '../animation/CrowdDirector.js';

// Module-scoped scratch vectors for zero-allocation grounding queries
const _tmpNormal = /*@__PURE__*/ new Vector3();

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
 * Deeply frozen catalog of 4 curated, art-directed outdoor cinema world presets
 * defining environment layout, lighting mood, terrain/crowd metadata, canonical
 * actor spots, and camera anchors.
 *
 * @constant
 * @type {Object<string, Object>}
 */
export const EXTERIOR_WORLD_PRESETS = /*@__PURE__*/ _deepFreeze( {

	COASTAL_SUNSET_BAY: {
		name: 'COASTAL_SUNSET_BAY',
		label: 'Coastal Sunset Bay',
		description: 'Golden-hour coastal island bay with shimmering ocean plane, grounded oak pier, fluttering pier flag, stylized cypress trees, coastal cruiser, and sunset lighting.',
		terrainPreset: 'COASTAL_ISLAND',
		crowdFormation: null,
		seaLevel: 0.0,
		palette: {
			water: { color: 0x1b5c78, roughness: 0.14, metalness: 0.18, transparent: true, opacity: 0.90 },
			pierWood: { color: 0x7d5838, roughness: 0.58, metalness: 0.0 },
			pierTimber: { color: 0x543a24, roughness: 0.68, metalness: 0.0 },
			cloth: { color: 0xd9483b, roughness: 0.78, metalness: 0.0 },
			metal: { color: 0xd4ad5a, roughness: 0.28, metalness: 0.86 }
		},
		lighting: {
			sunColor: 0xffb86c,
			sunIntensity: 3.1,
			sunPosition: [ - 26, 13, 18 ],
			skyColor: 0xffcaa0,
			groundColor: 0x22465e,
			hemiIntensity: 0.90
		},
		actorSpots: {
			pier: { position: [ 0.0, 1.0, 21.0 ], rotationY: Math.PI },
			overlook: { position: [ 2.4, 4.0, - 2.2 ], rotationY: - 0.35 },
			shore: { position: [ - 3.6, 0.4, 14.5 ], rotationY: 0.45 }
		},
		cameraAnchors: {
			wide: { position: [ 14.0, 6.5, 29.0 ], target: [ 0.0, 2.0, 6.0 ], focalLength: 28, fStop: 4.0 },
			medium: { position: [ 3.8, 2.5, 25.0 ], target: [ 0.0, 2.0, 18.0 ], focalLength: 50, fStop: 2.8 },
			heroCar: { position: [ - 1.5, 2.6, 10.5 ], target: [ - 5.5, 2.0, 4.0 ], focalLength: 40, fStop: 2.4 },
			craneStart: { position: [ - 16.0, 3.2, 26.0 ], target: [ 0.0, 1.8, 12.0 ], focalLength: 32, fStop: 3.5 },
			craneEnd: { position: [ 12.0, 11.5, 22.0 ], target: [ 0.0, 2.4, 2.0 ], focalLength: 32, fStop: 4.0 }
		}
	},

	CYBERPUNK_RAIN_AVENUE: {
		name: 'CYBERPUNK_RAIN_AVENUE',
		label: 'Cyberpunk Rain Avenue',
		description: 'Wet neo-noir metropolitan avenue lined with multi-story towers, cast-iron street lamps, parked coupes, bidirectional sidewalk pedestrians, and cyan/magenta practical neons.',
		terrainPreset: null,
		crowdFormation: CROWD_FORMATIONS.AVENUE_LANES,
		streetLength: 48,
		streetWidth: 9.6,
		sidewalkHeight: 0.12,
		palette: {
			road: { color: 0x161920, roughness: 0.18, metalness: 0.16 },
			sidewalk: { color: 0x3b404a, roughness: 0.62, metalness: 0.06 },
			building: { color: 0x262b36, roughness: 0.72, metalness: 0.16 },
			neonCyan: { color: 0x101820, emissive: 0x28e8ff, emissiveIntensity: 5.5, roughness: 0.18, metalness: 0.0 },
			neonMagenta: { color: 0x201018, emissive: 0xff2c9c, emissiveIntensity: 5.2, roughness: 0.18, metalness: 0.0 },
			puddle: { color: 0x182534, roughness: 0.06, metalness: 0.45, transparent: true, opacity: 0.72 }
		},
		lighting: {
			sunColor: 0x6ea8ff,
			sunIntensity: 1.05,
			sunPosition: [ - 12, 24, - 14 ],
			skyColor: 0x1c2c4c,
			groundColor: 0x0d1018,
			hemiIntensity: 0.65,
			cyanColor: 0x28e8ff,
			magentaColor: 0xff2c9c
		},
		actorSpots: {
			center: { position: [ 0.0, 0.0, 1.5 ], rotationY: 0.0 },
			curbLeft: { position: [ - 2.1, 0.0, 0.5 ], rotationY: 0.55 },
			curbRight: { position: [ 2.1, 0.0, 0.5 ], rotationY: - 0.55 }
		},
		cameraAnchors: {
			wide: { position: [ 0.0, 2.8, 14.5 ], target: [ 0.0, 1.8, - 4.0 ], focalLength: 28, fStop: 2.8 },
			medium: { position: [ 1.4, 1.65, 6.2 ], target: [ 0.0, 1.45, 0.6 ], focalLength: 50, fStop: 2.0 },
			lowHero: { position: [ - 1.2, 0.85, 5.0 ], target: [ 0.0, 1.55, 1.0 ], focalLength: 35, fStop: 1.8 },
			alleyEnd: { position: [ 0.0, 3.6, - 18.0 ], target: [ 0.0, 1.6, 2.0 ], focalLength: 40, fStop: 2.8 }
		}
	},

	ALPINE_OVERLOOK: {
		name: 'ALPINE_OVERLOOK',
		label: 'Alpine Overlook',
		description: 'Crisp high-altitude mountain ridge with seeded ProceduralScatter conifer grove grounded to terrain height, expedition camp crates, timber overlook rails, and morning sun.',
		terrainPreset: 'ALPINE_RIDGE',
		crowdFormation: null,
		palette: {
			wood: { color: 0x7c5938, roughness: 0.66, metalness: 0.0 },
			foliageDeep: { color: 0x284e32, roughness: 0.82, metalness: 0.0 },
			foliageMid: { color: 0x35643c, roughness: 0.78, metalness: 0.0 },
			stone: { color: 0x6f747b, roughness: 0.86, metalness: 0.02 },
			ember: { color: 0xff9238, emissive: 0xff5a18, emissiveIntensity: 3.6, roughness: 0.35, metalness: 0.0 }
		},
		lighting: {
			sunColor: 0xfff0d8,
			sunIntensity: 3.2,
			sunPosition: [ 24, 22, 16 ],
			skyColor: 0xa6d2ff,
			groundColor: 0x425244,
			hemiIntensity: 0.95
		},
		actorSpots: {
			summit: { position: [ - 1.4, 0.0, - 1.2 ], rotationY: 0.55 },
			trail: { position: [ 1.6, 0.0, 1.4 ], rotationY: - 2.35 }
		},
		cameraAnchors: {
			wide: { position: [ 0.0, 4.0, 11.5 ], target: [ 0.0, 1.4, - 1.0 ], focalLength: 28, fStop: 4.5 },
			medium: { position: [ - 0.5, 2.2, 5.8 ], target: [ 0.0, 1.5, 0.0 ], focalLength: 50, fStop: 2.8 },
			vista: { position: [ - 9.0, 5.2, 10.5 ], target: [ 4.0, 2.4, - 12.0 ], focalLength: 24, fStop: 5.6 }
		}
	},

	URBAN_PLAZA_DAWN: {
		name: 'URBAN_PLAZA_DAWN',
		label: 'Urban Plaza Dawn',
		description: 'Sun-washed civic limestone plaza framed by perimeter architectural pavilions, timber benches, cast-iron street lamps, boulevard trees, strolling dawn crowd, and rose-gold sunlight.',
		terrainPreset: null,
		crowdFormation: CROWD_FORMATIONS.PLAZA_MILLING,
		plazaSize: 34,
		palette: {
			floor: { color: 0xcbc4b8, roughness: 0.58, metalness: 0.02 },
			concrete: { color: 0xb0aaa0, roughness: 0.72, metalness: 0.02 },
			building: { color: 0xdad3c7, roughness: 0.80, metalness: 0.0 },
			trim: { color: 0x5c5750, roughness: 0.48, metalness: 0.25 },
			window: { color: 0x9ec4dc, roughness: 0.14, metalness: 0.12, transparent: true, opacity: 0.52 },
			wood: { color: 0x855a36, roughness: 0.52, metalness: 0.0 },
			metal: { color: 0x2d323a, roughness: 0.36, metalness: 0.82 }
		},
		lighting: {
			sunColor: 0xffc68f,
			sunIntensity: 2.85,
			sunPosition: [ 22, 11, 14 ],
			skyColor: 0xd6c6ee,
			groundColor: 0x5c4d42,
			hemiIntensity: 0.90,
			lampColor: 0xffd296
		},
		actorSpots: {
			center: { position: [ 0.0, 0.0, 0.0 ], rotationY: 0.0 },
			north: { position: [ - 1.5, 0.0, - 2.4 ], rotationY: 0.35 },
			south: { position: [ 1.5, 0.0, 2.4 ], rotationY: - 2.75 }
		},
		cameraAnchors: {
			wide: { position: [ 0.0, 3.2, 14.0 ], target: [ 0.0, 1.4, - 1.5 ], focalLength: 28, fStop: 4.0 },
			medium: { position: [ 2.8, 1.7, 6.2 ], target: [ 0.0, 1.4, 0.0 ], focalLength: 50, fStop: 2.8 },
			highEstablishing: { position: [ - 11.5, 9.2, 13.5 ], target: [ 0.0, 1.2, - 1.0 ], focalLength: 26, fStop: 5.6 }
		}
	}

} );

const _PROP_ROLES = [
	'wood',
	'metal',
	'fabric',
	'glass',
	'emissive',
	'foliage',
	'plastic',
	'concrete'
];

/**
 * Resolves a preset key case-insensitively against {@link EXTERIOR_WORLD_PRESETS}.
 *
 * @private
 * @param {string} presetName - Requested preset name.
 * @return {string} Canonical uppercase preset key.
 */
function _resolvePresetKey( presetName ) {

	if ( typeof presetName !== 'string' || presetName.trim().length === 0 ) {

		throw new Error( 'ExteriorDecorator: presetName must be a non-empty string.' );

	}

	const key = presetName.trim().toUpperCase();

	if ( ! EXTERIOR_WORLD_PRESETS[ key ] ) {

		const available = Object.keys( EXTERIOR_WORLD_PRESETS ).join( ', ' );
		throw new Error( `ExteriorDecorator: Unknown exterior world preset "${ presetName }". Available presets: ${ available }.` );

	}

	return key;

}

/**
 * Creates a per-build decorator helper context tracking owned geometries, owned fallback
 * materials, child `StudioPropKit` props, instanced meshes, deterministic PRNG seeds,
 * and optional `materialResolver` callbacks.
 *
 * @private
 * @param {Object} options - Assembly options.
 * @return {Object} Build context helper.
 */
function _createWorldContext( options ) {

	const castShadow = options.castShadow !== undefined ? Boolean( options.castShadow ) : true;
	const receiveShadow = options.receiveShadow !== undefined ? Boolean( options.receiveShadow ) : true;
	const materialResolver = typeof options.materialResolver === 'function' ? options.materialResolver : null;
	const seed = options.seed !== undefined ? options.seed : 42;
	const rng = Mulberry32( seed );

	const ownedGeometries = new Set();
	const ownedMaterials = new Set();
	const externalRoleCache = new Map();
	const fallbackMaterialCache = new Map();
	const props = [];
	const instancedMeshes = [];

	/**
	 * Queries `materialResolver( role )` once per role, caching the returned material or `null`.
	 *
	 * @param {string} role - Canonical surface role.
	 * @return {?Material} External material or `null`.
	 */
	function resolveExternalMaterial( role ) {

		if ( ! materialResolver ) return null;

		if ( externalRoleCache.has( role ) ) {

			return externalRoleCache.get( role );

		}

		const resolved = materialResolver( role ) || null;
		externalRoleCache.set( role, resolved );
		return resolved;

	}

	/**
	 * Returns an external material from `materialResolver( role )` if available, or creates
	 * and tracks a calibrated fallback `MeshStandardMaterial`.
	 *
	 * @param {string} role - Canonical `userData.role` tag.
	 * @param {string} variantKey - Fallback variant cache key.
	 * @param {Object} defaults - Fallback `MeshStandardMaterial` parameters.
	 * @return {Material} Material instance.
	 */
	function getMaterial( role, variantKey, defaults ) {

		const external = resolveExternalMaterial( role );
		if ( external ) return external;

		const key = `${ role }:${ variantKey }`;
		if ( fallbackMaterialCache.has( key ) ) return fallbackMaterialCache.get( key );

		const mat = new MeshStandardMaterial( defaults );
		mat.name = `ExteriorDecorator_${ role }_${ variantKey }`;
		fallbackMaterialCache.set( key, mat );
		ownedMaterials.add( mat );
		return mat;

	}

	/**
	 * Builds a material override map for `StudioPropKit` builders honoring `materialResolver`.
	 *
	 * @param {Object} [presetPropMaterials] - Optional per-role fallback materials.
	 * @return {Object} Material map compatible with `StudioPropKit`.
	 */
	function buildPropMaterialMap( presetPropMaterials = null ) {

		const map = {};

		if ( presetPropMaterials ) {

			const keys = Object.keys( presetPropMaterials );

			for ( let i = 0; i < keys.length; i ++ ) {

				map[ keys[ i ] ] = presetPropMaterials[ keys[ i ] ];

			}

		}

		if ( materialResolver ) {

			for ( let i = 0; i < _PROP_ROLES.length; i ++ ) {

				const role = _PROP_ROLES[ i ];
				const ext = resolveExternalMaterial( role );
				if ( ext ) map[ role ] = ext;

			}

		}

		return map;

	}

	/**
	 * Creates a shadow-configured, role-tagged `Mesh` and registers its geometry for disposal.
	 *
	 * @param {BufferGeometry} geo - Geometry instance.
	 * @param {Material} mat - Material instance.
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

	/**
	 * Generates the next deterministic integer seed.
	 *
	 * @return {number} Deterministic integer seed.
	 */
	function nextSeed() {

		return Math.max( 1, Math.floor( rng() * 1000000 ) );

	}

	/**
	 * Places a `StudioPropKit` prop inside `parent`, sets transform, and tracks it for `dispose()`.
	 *
	 * @param {Group} parent - Target parent group.
	 * @param {Group} prop - Prop returned by a `StudioPropKit` builder.
	 * @param {number} x - World X position.
	 * @param {number} y - World Y position.
	 * @param {number} z - World Z position.
	 * @param {number} [rotY=0] - Y-axis rotation in radians.
	 * @return {Group} The placed prop group.
	 */
	function placeProp( parent, prop, x, y, z, rotY = 0 ) {

		prop.position.set( x, y, z );
		prop.rotation.y = rotY;
		parent.add( prop );
		props.push( prop );
		return prop;

	}

	return {
		castShadow,
		receiveShadow,
		seed,
		rng,
		ownedGeometries,
		ownedMaterials,
		props,
		instancedMeshes,
		resolveExternalMaterial,
		getMaterial,
		buildPropMaterialMap,
		makeMesh,
		nextSeed,
		placeProp
	};

}

/**
 * Configures a directional sunlight with tuned shadow frustum bounds.
 *
 * @private
 * @param {number} color - Light hex color.
 * @param {number} intensity - Light intensity.
 * @param {Array<number>} position - `[ x, y, z ]` position.
 * @param {boolean} castShadow - Whether shadows are enabled.
 * @param {number} [shadowRange=28] - Half-extent of orthographic shadow frustum.
 * @param {string} [name='Exterior_SunLight'] - Light name.
 * @return {DirectionalLight} Configured directional light.
 */
function _createSunLight( color, intensity, position, castShadow, shadowRange = 28, name = 'Exterior_SunLight' ) {

	const sun = new DirectionalLight( color, intensity );
	sun.name = name;
	sun.position.set( position[ 0 ], position[ 1 ], position[ 2 ] );
	sun.castShadow = castShadow;

	if ( castShadow ) {

		sun.shadow.mapSize.width = 2048;
		sun.shadow.mapSize.height = 2048;
		sun.shadow.camera.near = 0.5;
		sun.shadow.camera.far = 120;
		sun.shadow.camera.left = - shadowRange;
		sun.shadow.camera.right = shadowRange;
		sun.shadow.camera.top = shadowRange;
		sun.shadow.camera.bottom = - shadowRange;
		sun.shadow.bias = - 0.0005;

	}

	return sun;

}

/**
 * Builds a grounded architectural plaza park bench (slatted oak seat & backrest on metal legs).
 *
 * @private
 * @param {Object} ctx - World context.
 * @param {string} name - Bench group name.
 * @param {Object} palette - Preset material palette.
 * @return {Group} Grounded bench group (`y = 0` base).
 */
function _buildPlazaBench( ctx, name, palette ) {

	const group = new Group();
	group.name = name;

	const woodMat = ctx.getMaterial( 'wood', 'plazaBenchWood', palette.wood );
	const metalMat = ctx.getMaterial( 'metal', 'plazaBenchMetal', palette.metal );

	const benchW = 1.9;
	const seatY = 0.45;
	const slatGeo = new BoxGeometry( benchW, 0.036, 0.11 );
	const backSlatGeo = new BoxGeometry( benchW, 0.10, 0.034 );
	const legGeo = new BoxGeometry( 0.06, seatY, 0.46 );
	const backPostGeo = new BoxGeometry( 0.05, 0.44, 0.05 );

	for ( let i = 0; i < 3; i ++ ) {

		const slat = ctx.makeMesh( slatGeo, woodMat, `${ name }_SeatSlat_${ i }`, 'wood' );
		slat.position.set( 0, seatY, - 0.15 + i * 0.15 );
		group.add( slat );

	}

	for ( let i = 0; i < 2; i ++ ) {

		const back = ctx.makeMesh( backSlatGeo, woodMat, `${ name }_BackSlat_${ i }`, 'wood' );
		back.position.set( 0, seatY + 0.19 + i * 0.15, - 0.24 );
		back.rotation.x = - 0.14;
		group.add( back );

	}

	for ( const side of [ - 1, 1 ] ) {

		const lx = side * ( benchW * 0.5 - 0.18 );
		const leg = ctx.makeMesh( legGeo, metalMat, `${ name }_Leg_${ side < 0 ? 'L' : 'R' }`, 'metal' );
		leg.position.set( lx, seatY * 0.5, 0 );
		group.add( leg );

		const post = ctx.makeMesh( backPostGeo, metalMat, `${ name }_BackPost_${ side < 0 ? 'L' : 'R' }`, 'metal' );
		post.position.set( lx, seatY + 0.20, - 0.21 );
		post.rotation.x = - 0.14;
		group.add( post );

	}

	return group;

}

/**
 * Registers runtime `actorSpots` and `cameraAnchors` plus named scene graph `Object3D`
 * stage markers (`actor_<key>`, `camera_<key>`).
 *
 * @private
 * @param {Object<string, { position: Vector3, rotationY: number }>} rawActorSpots - Actor spot map.
 * @param {Object<string, { position: Vector3, target: Vector3, focalLength: number, fStop: number }>} rawCameraAnchors - Camera anchor map.
 * @param {Group} markersGroup - Stage markers parent group.
 * @return {{ actorSpots: Object, cameraAnchors: Object }} Runtime stage marker descriptors.
 */
function _populateStageMarkers( rawActorSpots, rawCameraAnchors, markersGroup ) {

	const actorSpots = {};
	const actorKeys = Object.keys( rawActorSpots );

	for ( let i = 0; i < actorKeys.length; i ++ ) {

		const key = actorKeys[ i ];
		const spec = rawActorSpots[ key ];
		const pos = spec.position.isVector3
			? spec.position.clone()
			: new Vector3( spec.position[ 0 ], spec.position[ 1 ], spec.position[ 2 ] );

		actorSpots[ key ] = {
			position: pos,
			rotationY: spec.rotationY
		};

		const marker = new Object3D();
		marker.name = `actor_${ key }`;
		marker.position.copy( pos );
		marker.rotation.y = spec.rotationY;
		marker.userData.markerType = 'actorSpot';
		marker.userData.spotName = key;
		markersGroup.add( marker );

	}

	const cameraAnchors = {};
	const camKeys = Object.keys( rawCameraAnchors );

	for ( let i = 0; i < camKeys.length; i ++ ) {

		const key = camKeys[ i ];
		const spec = rawCameraAnchors[ key ];
		const pos = spec.position.isVector3
			? spec.position.clone()
			: new Vector3( spec.position[ 0 ], spec.position[ 1 ], spec.position[ 2 ] );
		const target = spec.target.isVector3
			? spec.target.clone()
			: new Vector3( spec.target[ 0 ], spec.target[ 1 ], spec.target[ 2 ] );

		cameraAnchors[ key ] = {
			position: pos,
			target,
			focalLength: spec.focalLength,
			fStop: spec.fStop
		};

		const marker = new Object3D();
		marker.name = `camera_${ key }`;
		marker.position.copy( pos );
		marker.lookAt( target );
		marker.userData.markerType = 'cameraAnchor';
		marker.userData.anchorName = key;
		marker.userData.focalLength = spec.focalLength;
		marker.userData.fStop = spec.fStop;
		markersGroup.add( marker );

	}

	return { actorSpots, cameraAnchors };

}

/**
 * Ensures every mesh inside a crowd `Group` has a clean `userData.role` tag.
 *
 * @private
 * @param {CrowdDirector} crowd - Crowd director instance.
 * @param {boolean} castShadow - Shadow caster flag.
 * @param {boolean} receiveShadow - Shadow receiver flag.
 */
function _tagCrowdMeshes( crowd, castShadow, receiveShadow ) {

	crowd.group.traverse( ( obj ) => {

		if ( obj.isMesh ) {

			if ( ! obj.userData.role ) obj.userData.role = 'fabric';
			obj.castShadow = castShadow;
			obj.receiveShadow = receiveShadow;

		}

	} );

}

/**
 * Assembles the `COASTAL_SUNSET_BAY` outdoor world.
 *
 * @private
 * @param {Object} preset - Frozen preset configuration.
 * @param {Object} ctx - Build context.
 * @param {Object} opts - User options.
 * @param {Group} root - World root group.
 * @param {Group} propsGroup - Props subgroup.
 * @param {Group} fixturesGroup - Fixtures subgroup.
 * @return {Object} Assembled preset components.
 */
function _buildCoastalSunsetBay( preset, ctx, opts, root, propsGroup, fixturesGroup ) {

	const seaLevel = preset.seaLevel;

	// 1. Coastal island terrain
	const terrain = buildTerrain( {
		preset: 'COASTAL_ISLAND',
		width: 60,
		depth: 60,
		segmentsX: 72,
		segmentsZ: 72,
		seaLevel,
		seed: ctx.seed,
		material: ctx.resolveExternalMaterial( 'terrain' ) || null,
		castShadow: ctx.castShadow,
		receiveShadow: ctx.receiveShadow
	} );
	root.add( terrain.mesh );

	// 2. Ocean water plane tagged userData.role = 'water'
	const waterGeo = new PlaneGeometry( 180, 180, 48, 48 );
	waterGeo.rotateX( - Math.PI * 0.5 );
	const waterMat = ctx.getMaterial( 'water', 'coastalOcean', preset.palette.water );
	const waterMesh = ctx.makeMesh( waterGeo, waterMat, 'Coastal_OceanWater', 'water', false, ctx.receiveShadow );
	waterMesh.position.set( 0, seaLevel, 0 );
	waterMesh.userData.waterPreset = 'OCEAN_GOLDEN';
	fixturesGroup.add( waterMesh );

	// Locate natural south-facing shoreline along +Z dynamically for any seed
	let shoreZ = 16.0;

	for ( let z = 4.0; z <= 27.0; z += 0.5 ) {

		if ( terrain.sampleHeight( 0, z ) <= seaLevel + 0.45 ) {

			shoreZ = z;
			break;

		}

	}

	shoreZ = Math.max( 8.0, Math.min( 22.0, shoreZ ) );

	// 3. Grounded oak pier extending out over the ocean bay
	const pierGroup = new Group();
	pierGroup.name = 'Coastal_OakPier';
	const pierStartZ = shoreZ - 2.4;
	const pierEndZ = shoreZ + 8.8;
	const pierLen = pierEndZ - pierStartZ;
	const pierWidth = 3.2;
	const pierCenterZ = ( pierStartZ + pierEndZ ) * 0.5;
	const shoreAttachY = terrain.sampleHeight( 0, pierStartZ );
	const pierDeckY = Math.max( seaLevel + 0.92, shoreAttachY + 0.16 );

	const deckMat = ctx.getMaterial( 'wood', 'coastalPierDeck', preset.palette.pierWood );
	const timberMat = ctx.getMaterial( 'wood', 'coastalPierTimber', preset.palette.pierTimber );
	const brassMat = ctx.getMaterial( 'metal', 'coastalFlagBrass', preset.palette.metal );

	// Slatted oak pier planks (top strictly at y = pierDeckY)
	const plankThickness = 0.08;
	const plankCount = 28;
	const plankStep = pierLen / plankCount;
	const plankGeo = new BoxGeometry( pierWidth, plankThickness, plankStep * 0.86 );

	for ( let i = 0; i < plankCount; i ++ ) {

		const pz = pierStartZ + ( i + 0.5 ) * plankStep;
		const plank = ctx.makeMesh( plankGeo, deckMat, `Coastal_PierPlank_${ i }`, 'wood' );
		plank.position.set( 0, pierDeckY - plankThickness * 0.5, pz );
		pierGroup.add( plank );

	}

	// Longitudinal stringer beams supporting the deck
	const beamGeo = new BoxGeometry( 0.18, 0.22, pierLen );

	for ( const side of [ - 1, 1 ] ) {

		const beam = ctx.makeMesh( beamGeo, timberMat, `Coastal_PierBeam_${ side < 0 ? 'L' : 'R' }`, 'wood' );
		beam.position.set( side * ( pierWidth * 0.5 - 0.24 ), pierDeckY - plankThickness - 0.11, pierCenterZ );
		pierGroup.add( beam );

	}

	// Grounded timber pilings reaching below the seabed & mooring bollards above deck
	const pilingRows = 5;

	for ( let r = 0; r < pilingRows; r ++ ) {

		const pz = pierStartZ + 0.6 + ( r / ( pilingRows - 1 ) ) * ( pierLen - 1.2 );

		for ( const side of [ - 1, 1 ] ) {

			const px = side * ( pierWidth * 0.5 - 0.22 );
			const bedY = Math.min( seaLevel - 1.8, terrain.sampleHeight( px, pz ) - 0.45 );
			const topY = pierDeckY + 0.48;
			const pilingH = topY - bedY;
			const piling = ctx.makeMesh( new CylinderGeometry( 0.13, 0.15, pilingH, 10 ), timberMat, `Coastal_PierPiling_${ r }_${ side < 0 ? 'L' : 'R' }`, 'wood' );
			piling.position.set( px, bedY + pilingH * 0.5, pz );
			pierGroup.add( piling );

		}

	}

	// Grounded entry ramp connecting shore terrain smoothly up to pier deck
	const rampLen = 2.0;
	const rampEndZ = pierStartZ - rampLen;
	const rampEndY = terrain.sampleHeight( 0, rampEndZ );
	const rampRise = pierDeckY - rampEndY;
	const rampHypot = Math.hypot( rampLen, rampRise );
	const ramp = ctx.makeMesh( new BoxGeometry( pierWidth * 0.88, 0.10, rampHypot ), deckMat, 'Coastal_PierRamp', 'wood' );
	ramp.position.set( 0, ( pierDeckY + rampEndY ) * 0.5 - 0.04, pierStartZ - rampLen * 0.5 );
	ramp.rotation.x = - Math.atan2( rampRise, rampLen );
	pierGroup.add( ramp );

	fixturesGroup.add( pierGroup );

	// 4. Flagpole & waving flag mesh tagged userData.role = 'cloth'
	const flagGroup = new Group();
	flagGroup.name = 'Coastal_FlagAssembly';
	const poleX = pierWidth * 0.5 - 0.22;
	const poleZ = pierEndZ - 0.6;
	const poleHeight = 3.7;
	const pole = ctx.makeMesh( new CylinderGeometry( 0.036, 0.052, poleHeight, 12 ), timberMat, 'Coastal_Flagpole', 'wood' );
	pole.position.set( poleX, pierDeckY + poleHeight * 0.5, poleZ );
	flagGroup.add( pole );

	const finial = ctx.makeMesh( new SphereGeometry( 0.075, 12, 10 ), brassMat, 'Coastal_FlagFinial', 'metal' );
	finial.position.set( poleX, pierDeckY + poleHeight + 0.06, poleZ );
	flagGroup.add( finial );

	const flagW = 1.45;
	const flagH = 0.82;
	const flagGeo = new PlaneGeometry( flagW, flagH, 16, 8 );
	// Left edge (u = 0) sits strictly at x = 0 so ClothFlutterNode pinMode = 'LEFT' pins cleanly to the mast
	flagGeo.translate( flagW * 0.5, 0, 0 );
	const flagMat = ctx.getMaterial( 'cloth', 'coastalFlagCloth', {
		color: preset.palette.cloth.color,
		roughness: preset.palette.cloth.roughness,
		metalness: preset.palette.cloth.metalness,
		side: DoubleSide
	} );
	const flagMesh = ctx.makeMesh( flagGeo, flagMat, 'Coastal_WavingFlag', 'cloth', ctx.castShadow, false );
	flagMesh.position.set( poleX + 0.04, pierDeckY + poleHeight - flagH * 0.5 - 0.10, poleZ );
	flagMesh.userData.clothPinMode = 'LEFT';
	flagGroup.add( flagMesh );
	fixturesGroup.add( flagGroup );

	// Snapshot rest positions for pure-time deterministic CPU cloth wave animation (fallback when no WebGPU positionNode)
	const flagPosAttr = flagGeo.getAttribute( 'position' );
	const flagUvAttr = flagGeo.getAttribute( 'uv' );
	const flagBasePositions = new Float32Array( flagPosAttr.array );

	/**
	 * Pure-time deterministic cloth flutter evaluation for the pier flag.
	 *
	 * @param {number} t - Timeline timestamp in seconds.
	 */
	function updateFlag( t ) {

		if ( flagMesh.material && flagMesh.material.isNodeMaterial && flagMesh.material.positionNode ) {

			return;

		}

		const arr = flagPosAttr.array;
		const uvArr = flagUvAttr.array;
		const count = flagPosAttr.count;

		for ( let i = 0; i < count; i ++ ) {

			const u = uvArr[ i * 2 ];
			const v = uvArr[ i * 2 + 1 ];
			const pinMask = u * u;
			const p = i * 3;
			const bx = flagBasePositions[ p ];
			const by = flagBasePositions[ p + 1 ];
			const bz = flagBasePositions[ p + 2 ];

			const wavePrimary = Math.sin( u * 5.2 - t * 4.4 + v * 0.8 ) * 0.16;
			const waveFlutter = Math.sin( u * 11.5 - t * 8.6 - v * 2.1 ) * 0.045;
			const droop = - 0.06 * pinMask;

			arr[ p ] = bx - 0.03 * pinMask;
			arr[ p + 1 ] = by + droop;
			arr[ p + 2 ] = bz + ( wavePrimary + waveFlutter ) * pinMask;

		}

		flagPosAttr.needsUpdate = true;

	}

	updateFlag( 0 );

	// 5. Grounded actorSpots (pier, overlook, shore)
	const pierSpotPos = new Vector3( 0.0, pierDeckY, pierStartZ + pierLen * 0.56 );

	let overlookX = 2.4;
	let overlookZ = - 2.2;
	let overlookY = terrain.sampleHeight( overlookX, overlookZ );

	if ( overlookY < seaLevel + 1.0 ) {

		overlookX = 0.0;
		overlookZ = 0.0;
		overlookY = terrain.sampleHeight( overlookX, overlookZ );

	}

	const shoreX = - 3.6;
	let shoreZPos = shoreZ - 2.2;
	let shoreY = terrain.sampleHeight( shoreX, shoreZPos );

	for ( let step = 0; step < 8 && shoreY < seaLevel + 0.18; step ++ ) {

		shoreZPos -= 1.0;
		shoreY = terrain.sampleHeight( shoreX, shoreZPos );

	}

	const rawActorSpots = {
		pier: { position: pierSpotPos, rotationY: Math.PI },
		overlook: { position: new Vector3( overlookX, overlookY, overlookZ ), rotationY: - 0.35 },
		shore: { position: new Vector3( shoreX, shoreY, shoreZPos ), rotationY: 0.45 }
	};

	// 6. Grounded stylized car parked on coastal pullout
	const propMats = ctx.buildPropMaterialMap();
	let carX = - 5.6;
	let carZ = Math.min( 6.5, shoreZ - 6.0 );
	let carY = terrain.sampleHeight( carX, carZ );

	for ( let step = 0; step < 8 && carY < seaLevel + 0.7; step ++ ) {

		carX *= 0.85;
		carZ -= 0.9;
		carY = terrain.sampleHeight( carX, carZ );

	}

	const heroCar = buildStylizedCar( {
		name: 'Coastal_HeroCar',
		seed: ctx.nextSeed(),
		materials: propMats,
		castShadow: ctx.castShadow,
		receiveShadow: ctx.receiveShadow
	} );
	ctx.placeProp( propsGroup, heroCar, carX, carY, carZ, 0.52 );

	// 7. Grounded stylized coastal trees placed cleanly away from spots, pier, and car
	const treeCandidates = [
		[ - 9.5, - 5.5 ],
		[ - 4.2, - 9.2 ],
		[ 6.8, - 7.5 ],
		[ 10.2, - 1.5 ],
		[ 8.4, 5.2 ],
		[ - 10.8, 3.2 ],
		[ 1.8, - 10.5 ],
		[ - 8.2, 8.0 ]
	];
	let treesPlaced = 0;

	for ( let i = 0; i < treeCandidates.length; i ++ ) {

		const tx = treeCandidates[ i ][ 0 ] + ( ctx.rng() - 0.5 ) * 1.4;
		const tz = treeCandidates[ i ][ 1 ] + ( ctx.rng() - 0.5 ) * 1.4;
		const ty = terrain.sampleHeight( tx, tz );

		if ( ty < seaLevel + 0.65 ) continue;

		terrain.sampleNormal( tx, tz, _tmpNormal );
		if ( _tmpNormal.y < 0.68 ) continue;

		if ( Math.hypot( tx - carX, tz - carZ ) < 4.2 ) continue;
		if ( Math.hypot( tx - overlookX, tz - overlookZ ) < 3.5 ) continue;
		if ( Math.hypot( tx - shoreX, tz - shoreZPos ) < 3.5 ) continue;

		const tree = buildStylizedTree( {
			name: `Coastal_Tree_${ treesPlaced }`,
			scale: 0.88 + ctx.rng() * 0.34,
			seed: ctx.nextSeed(),
			materials: propMats,
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow
		} );
		ctx.placeProp( propsGroup, tree, tx, ty, tz, ctx.rng() * Math.PI * 2 );
		treesPlaced ++;

	}

	// Ensure at least 4 coastal trees exist even under extreme terrain seeds
	if ( treesPlaced < 4 ) {

		const fallbackAngles = [ 0.4, 1.8, 3.3, 4.9 ];

		for ( let i = 0; i < fallbackAngles.length && treesPlaced < 4; i ++ ) {

			const a = fallbackAngles[ i ];
			const tx = Math.cos( a ) * 6.5;
			const tz = Math.sin( a ) * 6.5;
			const ty = terrain.sampleHeight( tx, tz );

			if ( ty < seaLevel + 0.3 ) continue;

			const tree = buildStylizedTree( {
				name: `Coastal_Tree_${ treesPlaced }`,
				scale: 0.95,
				seed: ctx.nextSeed(),
				materials: propMats,
				castShadow: ctx.castShadow,
				receiveShadow: ctx.receiveShadow
			} );
			ctx.placeProp( propsGroup, tree, tx, ty, tz, a );
			treesPlaced ++;

		}

	}

	// 8. Ground-safe camera anchors (wide, medium, heroCar, craneStart, craneEnd)
	const safeCamY = ( x, z, desiredY ) => Math.max( desiredY, terrain.sampleHeight( x, z ) + 1.5, seaLevel + 1.6 );

	const rawCameraAnchors = {
		wide: {
			position: new Vector3( 14.5, safeCamY( 14.5, pierEndZ + 7.0, pierDeckY + 5.6 ), pierEndZ + 7.0 ),
			target: new Vector3( 0.0, pierDeckY + 1.2, shoreZ - 2.0 ),
			focalLength: 28,
			fStop: 4.0
		},
		medium: {
			position: new Vector3( 4.2, safeCamY( 4.2, pierSpotPos.z + 5.2, pierDeckY + 1.65 ), pierSpotPos.z + 5.2 ),
			target: new Vector3( pierSpotPos.x, pierDeckY + 1.4, pierSpotPos.z ),
			focalLength: 50,
			fStop: 2.8
		},
		heroCar: {
			position: new Vector3( carX + 4.8, safeCamY( carX + 4.8, carZ + 5.2, carY + 1.7 ), carZ + 5.2 ),
			target: new Vector3( carX, carY + 0.85, carZ ),
			focalLength: 40,
			fStop: 2.4
		},
		craneStart: {
			position: new Vector3( - 14.0, safeCamY( - 14.0, pierEndZ + 5.0, pierDeckY + 2.4 ), pierEndZ + 5.0 ),
			target: new Vector3( 0.0, pierDeckY + 1.2, shoreZ ),
			focalLength: 32,
			fStop: 3.5
		},
		craneEnd: {
			position: new Vector3( 12.0, safeCamY( 12.0, pierEndZ + 2.0, pierDeckY + 10.5 ), pierEndZ + 2.0 ),
			target: new Vector3( 0.0, overlookY + 0.6, 0.0 ),
			focalLength: 32,
			fStop: 4.0
		}
	};

	// 9. Golden directional sun & hemisphere light
	const lights = [];

	if ( opts.includeLights !== false ) {

		const lCfg = preset.lighting;
		const sun = _createSunLight( lCfg.sunColor, lCfg.sunIntensity, lCfg.sunPosition, ctx.castShadow, 32, 'Coastal_SunsetSun' );
		root.add( sun );
		lights.push( sun );

		const hemi = new HemisphereLight( lCfg.skyColor, lCfg.groundColor, lCfg.hemiIntensity );
		hemi.name = 'Coastal_SkyHemi';
		root.add( hemi );
		lights.push( hemi );

	}

	return {
		terrain,
		crowd: null,
		lights,
		rawActorSpots,
		rawCameraAnchors,
		customUpdate: updateFlag
	};

}

/**
 * Assembles the `CYBERPUNK_RAIN_AVENUE` outdoor world.
 *
 * @private
 * @param {Object} preset - Frozen preset configuration.
 * @param {Object} ctx - Build context.
 * @param {Object} opts - User options.
 * @param {Group} root - World root group.
 * @param {Group} propsGroup - Props subgroup.
 * @param {Group} fixturesGroup - Fixtures subgroup.
 * @return {Object} Assembled preset components.
 */
function _buildCyberpunkRainAvenue( preset, ctx, opts, root, propsGroup, fixturesGroup ) {

	const sidewalkY = preset.sidewalkHeight;
	const roadMat = ctx.getMaterial( 'road', 'cyberpunkWetRoad', preset.palette.road );
	const sidewalkMat = ctx.getMaterial( 'sidewalk', 'cyberpunkSidewalk', preset.palette.sidewalk );
	const buildingMat = ctx.getMaterial( 'building', 'cyberpunkTower', preset.palette.building );
	const neonCyanMat = ctx.getMaterial( 'neon', 'cyberpunkCyan', preset.palette.neonCyan );
	const neonMagentaMat = ctx.getMaterial( 'emissive', 'cyberpunkMagenta', preset.palette.neonMagenta );
	const puddleMat = ctx.getMaterial( 'water', 'cyberpunkPuddle', preset.palette.puddle );

	// 1. Seeded architectural city street block
	const cityBlock = buildCityBlock( {
		name: 'Cyberpunk_CityBlock',
		length: preset.streetLength,
		streetWidth: preset.streetWidth,
		buildingsPerSide: 7,
		minHeight: 8.5,
		maxHeight: 24.0,
		seed: ctx.seed,
		materials: {
			road: roadMat,
			sidewalk: sidewalkMat,
			building: buildingMat,
			neon: neonCyanMat,
			neonWarm: neonMagentaMat
		}
	} );

	cityBlock.traverse( ( obj ) => {

		if ( obj.isMesh ) {

			if ( obj.geometry ) ctx.ownedGeometries.add( obj.geometry );
			obj.castShadow = obj.userData.role === 'road' || obj.userData.role === 'neon' ? false : ctx.castShadow;
			obj.receiveShadow = obj.userData.role === 'neon' ? false : ctx.receiveShadow;

		}

	} );
	root.add( cityBlock );

	// 2. Reflective rain puddles along wet roadway & vertical neon street signage
	const puddlePositions = [
		[ - 1.2, - 4.2, 2.4, 3.6 ],
		[ 1.6, 4.8, 2.1, 3.1 ],
		[ - 0.8, 10.5, 2.6, 2.8 ]
	];

	for ( let i = 0; i < puddlePositions.length; i ++ ) {

		const [ px, pz, pw, pd ] = puddlePositions[ i ];
		const puddleGeo = new PlaneGeometry( pw, pd );
		puddleGeo.rotateX( - Math.PI * 0.5 );
		const puddle = ctx.makeMesh( puddleGeo, puddleMat, `Cyberpunk_RainPuddle_${ i }`, 'water', false, ctx.receiveShadow );
		puddle.position.set( px, 0.004, pz );
		fixturesGroup.add( puddle );

	}

	const signGeo = new BoxGeometry( 0.14, 3.4, 0.42 );
	const signZs = [ - 12.0, - 3.5, 5.5, 13.5 ];

	for ( let i = 0; i < signZs.length; i ++ ) {

		for ( const side of [ - 1, 1 ] ) {

			const isCyan = ( i + ( side > 0 ? 1 : 0 ) ) % 2 === 0;
			const mat = isCyan ? neonCyanMat : neonMagentaMat;
			const sign = ctx.makeMesh( signGeo, mat, `Cyberpunk_NeonSign_${ i }_${ side < 0 ? 'W' : 'E' }`, 'neon', false, false );
			sign.position.set( side * 7.05, 4.8 + ( i % 2 ) * 1.1, signZs[ i ] );
			fixturesGroup.add( sign );

		}

	}

	// 3. Cast-iron street lamps lined along both sidewalks
	const propMats = ctx.buildPropMaterialMap();
	const lampZs = [ - 14.0, - 2.0, 10.0 ];

	for ( let i = 0; i < lampZs.length; i ++ ) {

		const lz = lampZs[ i ];

		const westLamp = buildStreetLamp( {
			name: `Cyberpunk_StreetLamp_W_${ i }`,
			seed: ctx.nextSeed(),
			materials: propMats,
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow
		} );
		ctx.placeProp( propsGroup, westLamp, - 5.05, sidewalkY, lz, 0.0 );

		const eastLamp = buildStreetLamp( {
			name: `Cyberpunk_StreetLamp_E_${ i }`,
			seed: ctx.nextSeed(),
			materials: propMats,
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow
		} );
		ctx.placeProp( propsGroup, eastLamp, 5.05, sidewalkY, lz, Math.PI );

	}

	// 4. Parked stylized coupes along curb lanes (clear of center/curb actorSpots)
	const carPlacements = [
		{ name: 'Cyberpunk_Car_0', x: - 3.45, z: - 9.5, rotY: 0.0 },
		{ name: 'Cyberpunk_Car_1', x: 3.45, z: 7.8, rotY: Math.PI },
		{ name: 'Cyberpunk_Car_2', x: - 3.45, z: 12.6, rotY: 0.02 }
	];

	for ( let i = 0; i < carPlacements.length; i ++ ) {

		const c = carPlacements[ i ];
		const car = buildStylizedCar( {
			name: c.name,
			seed: ctx.nextSeed(),
			materials: propMats,
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow
		} );
		ctx.placeProp( propsGroup, car, c.x, 0.0, c.z, c.rotY );

	}

	// 5. Bidirectional CrowdDirector('AVENUE_LANES') sidewalk pedestrians
	let crowd = null;

	if ( opts.includeCrowd !== false ) {

		crowd = new CrowdDirector( {
			formation: CROWD_FORMATIONS.AVENUE_LANES,
			count: opts.crowdCount !== undefined ? opts.crowdCount : 32,
			seed: ctx.nextSeed(),
			length: 40,
			width: 14.0,
			laneOffset: 6.0,
			walkSpeed: 1.35,
			groundHeight: () => sidewalkY
		} );
		_tagCrowdMeshes( crowd, ctx.castShadow, ctx.receiveShadow );
		root.add( crowd.group );

	}

	// 6. Practical cyan/magenta neon lights & nocturnal ambient/moonlight
	const lights = [];

	if ( opts.includeLights !== false ) {

		const lCfg = preset.lighting;
		const moon = _createSunLight( lCfg.sunColor, lCfg.sunIntensity, lCfg.sunPosition, ctx.castShadow, 26, 'Cyberpunk_MoonLight' );
		root.add( moon );
		lights.push( moon );

		const hemi = new HemisphereLight( lCfg.skyColor, lCfg.groundColor, lCfg.hemiIntensity );
		hemi.name = 'Cyberpunk_NightHemi';
		root.add( hemi );
		lights.push( hemi );

		const neonSpecs = [
			{ name: 'Cyberpunk_NeonCyan_L', color: lCfg.cyanColor, pos: [ - 4.4, 4.1, - 2.0 ], intensity: 14.0 },
			{ name: 'Cyberpunk_NeonMagenta_R', color: lCfg.magentaColor, pos: [ 4.4, 4.1, 2.5 ], intensity: 14.0 },
			{ name: 'Cyberpunk_NeonCyan_Far', color: lCfg.cyanColor, pos: [ 4.4, 4.4, - 11.0 ], intensity: 12.0 },
			{ name: 'Cyberpunk_NeonMagenta_Near', color: lCfg.magentaColor, pos: [ - 4.4, 4.1, 10.0 ], intensity: 12.0 }
		];

		for ( let i = 0; i < neonSpecs.length; i ++ ) {

			const n = neonSpecs[ i ];
			const pt = new PointLight( n.color, n.intensity, 18.0, 1.8 );
			pt.name = n.name;
			pt.position.set( n.pos[ 0 ], n.pos[ 1 ], n.pos[ 2 ] );
			root.add( pt );
			lights.push( pt );

		}

	}

	return {
		terrain: null,
		crowd,
		lights,
		rawActorSpots: preset.actorSpots,
		rawCameraAnchors: preset.cameraAnchors,
		customUpdate: null
	};

}

/**
 * Assembles the `ALPINE_OVERLOOK` outdoor world.
 *
 * @private
 * @param {Object} preset - Frozen preset configuration.
 * @param {Object} ctx - Build context.
 * @param {Object} opts - User options.
 * @param {Group} root - World root group.
 * @param {Group} propsGroup - Props subgroup.
 * @param {Group} fixturesGroup - Fixtures subgroup.
 * @return {Object} Assembled preset components.
 */
function _buildAlpineOverlook( preset, ctx, opts, root, propsGroup, fixturesGroup ) {

	// 1. Sharp alpine ridge terrain
	const terrain = buildTerrain( {
		preset: 'ALPINE_RIDGE',
		width: 72,
		depth: 72,
		segmentsX: 80,
		segmentsZ: 80,
		seed: ctx.seed,
		material: ctx.resolveExternalMaterial( 'terrain' ) || null,
		castShadow: ctx.castShadow,
		receiveShadow: ctx.receiveShadow
	} );
	root.add( terrain.mesh );

	// 2. Grounded summit & trail actorSpots
	const summitX = - 1.4;
	const summitZ = - 1.2;
	const summitY = terrain.sampleHeight( summitX, summitZ );

	const trailX = 1.6;
	const trailZ = 1.4;
	const trailY = terrain.sampleHeight( trailX, trailZ );

	const rawActorSpots = {
		summit: { position: new Vector3( summitX, summitY, summitZ ), rotationY: 0.55 },
		trail: { position: new Vector3( trailX, trailY, trailZ ), rotationY: - 2.35 }
	};

	// 3. Seeded ProceduralScatter alpine tree grove grounded strictly via terrain.sampleHeight
	const scatterRaw = ProceduralScatter.scatter( {
		bounds: { minX: - 28, maxX: 28, minZ: - 28, maxZ: 28 },
		groundY: 0,
		minDistance: 4.2,
		maxPoints: 48,
		seed: ctx.nextSeed(),
		scaleRange: [ 0.80, 1.32 ],
		excludeZones: [
			{ center: { x: summitX, y: 0, z: summitZ }, radius: 5.8 },
			{ center: { x: trailX, y: 0, z: trailZ }, radius: 5.0 },
			{ center: { x: 0, y: 0, z: 7.5 }, radius: 5.5 }
		],
		output: 'transforms'
	} );

	const groveTransforms = [];

	for ( let i = 0; i < scatterRaw.length; i ++ ) {

		const t = scatterRaw[ i ];
		const sx = t.position.x;
		const sz = t.position.z;
		terrain.sampleNormal( sx, sz, _tmpNormal );

		if ( _tmpNormal.y < 0.60 ) continue;

		const sy = terrain.sampleHeight( sx, sz );
		t.position.y = sy;
		t.matrix.compose( t.position, t.quaternion, t.scale );
		groveTransforms.push( t );

	}

	// Build instanced multi-tier alpine spruce trees via ProceduralScatter.buildInstancedMeshes
	if ( groveTransforms.length > 0 ) {

		const woodMat = ctx.getMaterial( 'wood', 'alpineSpruceBark', preset.palette.wood );
		const foliageDeepMat = ctx.getMaterial( 'foliage', 'alpineSpruceDeep', preset.palette.foliageDeep );
		const foliageMidMat = ctx.getMaterial( 'foliage', 'alpineSpruceMid', preset.palette.foliageMid );

		const trunkGeo = new CylinderGeometry( 0.12, 0.22, 1.6, 8 );
		trunkGeo.translate( 0, 0.8, 0 );

		const lowerConeGeo = new ConeGeometry( 1.25, 2.6, 9 );
		lowerConeGeo.translate( 0, 2.3, 0 );

		const upperConeGeo = new ConeGeometry( 0.86, 2.2, 9 );
		upperConeGeo.translate( 0, 3.85, 0 );

		ctx.ownedGeometries.add( trunkGeo );
		ctx.ownedGeometries.add( lowerConeGeo );
		ctx.ownedGeometries.add( upperConeGeo );

		const trunkMeshes = ProceduralScatter.buildInstancedMeshes( groveTransforms, [ {
			geometry: trunkGeo,
			material: woodMat,
			name: 'Alpine_GroveTrunks',
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow
		} ], ctx.seed );

		const lowerCanopies = ProceduralScatter.buildInstancedMeshes( groveTransforms, [ {
			geometry: lowerConeGeo,
			material: foliageDeepMat,
			name: 'Alpine_GroveCanopyLower',
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow
		} ], ctx.seed );

		const upperCanopies = ProceduralScatter.buildInstancedMeshes( groveTransforms, [ {
			geometry: upperConeGeo,
			material: foliageMidMat,
			name: 'Alpine_GroveCanopyUpper',
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow
		} ], ctx.seed );

		const layers = [
			{ list: trunkMeshes, role: 'wood' },
			{ list: lowerCanopies, role: 'foliage' },
			{ list: upperCanopies, role: 'foliage' }
		];

		for ( let l = 0; l < layers.length; l ++ ) {

			for ( let m = 0; m < layers[ l ].list.length; m ++ ) {

				const inst = layers[ l ].list[ m ];
				inst.userData.role = layers[ l ].role;
				inst.userData.scatterCount = groveTransforms.length;
				fixturesGroup.add( inst );
				ctx.instancedMeshes.push( inst );

			}

		}

	}

	// Add 4 foreground hero StylizedTrees framing the alpine ridge clearing
	const propMats = ctx.buildPropMaterialMap();
	const heroTreeSpots = [
		[ - 7.8, - 5.2 ],
		[ 8.2, - 4.8 ],
		[ - 8.6, 4.2 ],
		[ 7.6, 5.5 ]
	];

	for ( let i = 0; i < heroTreeSpots.length; i ++ ) {

		const [ tx, tz ] = heroTreeSpots[ i ];
		const ty = terrain.sampleHeight( tx, tz );
		const heroTree = buildStylizedTree( {
			name: `Alpine_HeroTree_${ i }`,
			scale: 0.92 + ( i % 2 ) * 0.22,
			seed: ctx.nextSeed(),
			materials: propMats,
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow
		} );
		ctx.placeProp( propsGroup, heroTree, tx, ty, tz, i * 1.4 );

	}

	// 4. Scenic overlook expedition crates, campfire ring, and timber overlook posts
	const crateA = buildCrate( {
		name: 'Alpine_CampCrate_A',
		scale: 0.85,
		seed: ctx.nextSeed(),
		materials: propMats,
		castShadow: ctx.castShadow,
		receiveShadow: ctx.receiveShadow
	} );
	const crateAX = - 4.0;
	const crateAZ = - 2.6;
	ctx.placeProp( propsGroup, crateA, crateAX, terrain.sampleHeight( crateAX, crateAZ ), crateAZ, 0.35 );

	const crateB = buildCrate( {
		name: 'Alpine_CampCrate_B',
		scale: 0.65,
		seed: ctx.nextSeed(),
		materials: propMats,
		castShadow: ctx.castShadow,
		receiveShadow: ctx.receiveShadow
	} );
	const crateBX = - 4.7;
	const crateBZ = - 1.6;
	ctx.placeProp( propsGroup, crateB, crateBX, terrain.sampleHeight( crateBX, crateBZ ), crateBZ, - 0.42 );

	// Grounded camp stone hearth & glowing campfire embers
	const campX = - 3.6;
	const campZ = 0.2;
	const campY = terrain.sampleHeight( campX, campZ );
	const stoneMat = ctx.getMaterial( 'concrete', 'alpineCampStone', preset.palette.stone );
	const emberMat = ctx.getMaterial( 'emissive', 'alpineCampEmber', preset.palette.ember );
	const campWoodMat = ctx.getMaterial( 'wood', 'alpineCampWood', preset.palette.wood );

	const stoneGeo = new SphereGeometry( 0.16, 8, 6 );

	for ( let s = 0; s < 8; s ++ ) {

		const ang = ( s / 8 ) * Math.PI * 2;
		const sx = campX + Math.cos( ang ) * 0.52;
		const sz = campZ + Math.sin( ang ) * 0.52;
		const sy = terrain.sampleHeight( sx, sz );
		const stone = ctx.makeMesh( stoneGeo, stoneMat, `Alpine_CampStone_${ s }`, 'concrete' );
		stone.scale.set( 1.15, 0.65, 1.0 );
		stone.position.set( sx, sy + 0.08, sz );
		fixturesGroup.add( stone );

	}

	const emberCore = ctx.makeMesh( new SphereGeometry( 0.24, 10, 8 ), emberMat, 'Alpine_CampfireEmbers', 'emissive', false, false );
	emberCore.scale.set( 1.2, 0.55, 1.2 );
	emberCore.position.set( campX, campY + 0.12, campZ );
	fixturesGroup.add( emberCore );

	// Overlook scenic railing posts along ridge edge
	const railPostGeo = new CylinderGeometry( 0.065, 0.075, 1.15, 8 );
	const railZs = [ - 4.4, - 4.2, - 4.0 ];
	const railXs = [ - 1.8, 0.4, 2.6 ];

	for ( let i = 0; i < railXs.length; i ++ ) {

		const rx = railXs[ i ];
		const rz = railZs[ i ];
		const ry = terrain.sampleHeight( rx, rz );
		const post = ctx.makeMesh( railPostGeo, campWoodMat, `Alpine_OverlookPost_${ i }`, 'wood' );
		post.position.set( rx, ry + 0.52, rz );
		fixturesGroup.add( post );

	}

	// 5. Ground-safe camera anchors (wide, medium, vista)
	const focusY = ( summitY + trailY ) * 0.5;
	const safeCamY = ( x, z, desiredY ) => Math.max( desiredY, terrain.sampleHeight( x, z ) + 1.6 );

	const rawCameraAnchors = {
		wide: {
			position: new Vector3( 0.0, safeCamY( 0.0, 11.2, focusY + 3.2 ), 11.2 ),
			target: new Vector3( 0.0, focusY + 1.2, - 0.5 ),
			focalLength: 28,
			fStop: 4.5
		},
		medium: {
			position: new Vector3( - 0.4, safeCamY( - 0.4, 5.6, focusY + 1.8 ), 5.6 ),
			target: new Vector3( 0.1, focusY + 1.35, 0.1 ),
			focalLength: 50,
			fStop: 2.8
		},
		vista: {
			position: new Vector3( - 9.5, safeCamY( - 9.5, 10.5, focusY + 4.8 ), 10.5 ),
			target: new Vector3( 5.0, terrain.sampleHeight( 5.0, - 14.0 ) + 1.2, - 14.0 ),
			focalLength: 24,
			fStop: 5.6
		}
	};

	// 6. Crisp morning directional sun & mountain hemisphere light
	const lights = [];

	if ( opts.includeLights !== false ) {

		const lCfg = preset.lighting;
		const sun = _createSunLight( lCfg.sunColor, lCfg.sunIntensity, lCfg.sunPosition, ctx.castShadow, 36, 'Alpine_MorningSun' );
		root.add( sun );
		lights.push( sun );

		const hemi = new HemisphereLight( lCfg.skyColor, lCfg.groundColor, lCfg.hemiIntensity );
		hemi.name = 'Alpine_SkyHemi';
		root.add( hemi );
		lights.push( hemi );

	}

	return {
		terrain,
		crowd: null,
		lights,
		rawActorSpots,
		rawCameraAnchors,
		customUpdate: null
	};

}

/**
 * Assembles the `URBAN_PLAZA_DAWN` outdoor world.
 *
 * @private
 * @param {Object} preset - Frozen preset configuration.
 * @param {Object} ctx - Build context.
 * @param {Object} opts - User options.
 * @param {Group} root - World root group.
 * @param {Group} propsGroup - Props subgroup.
 * @param {Group} fixturesGroup - Fixtures subgroup.
 * @return {Object} Assembled preset components.
 */
function _buildUrbanPlazaDawn( preset, ctx, opts, root, propsGroup, fixturesGroup ) {

	const plazaSize = preset.plazaSize;
	const floorMat = ctx.getMaterial( 'floor', 'plazaLimestone', preset.palette.floor );
	const concreteMat = ctx.getMaterial( 'concrete', 'plazaConcrete', preset.palette.concrete );
	const buildingMat = ctx.getMaterial( 'building', 'plazaFacade', preset.palette.building );
	const trimMat = ctx.getMaterial( 'trim', 'plazaTrim', preset.palette.trim );
	const windowMat = ctx.getMaterial( 'window', 'plazaWindow', preset.palette.window );

	// 1. Stylized architectural plaza floor slab (top strictly at y = 0)
	const floor = ctx.makeMesh( new BoxGeometry( plazaSize, 0.24, plazaSize ), floorMat, 'Plaza_LimestoneFloor', 'floor', false, ctx.receiveShadow );
	floor.position.set( 0, - 0.12, 0 );
	fixturesGroup.add( floor );

	// Central inlaid geometric stone medallion flush on the floor
	const medallion = ctx.makeMesh( new CylinderGeometry( 5.2, 5.2, 0.014, 36 ), concreteMat, 'Plaza_CenterMedallion', 'concrete', false, ctx.receiveShadow );
	medallion.position.set( 0, 0.007, 0 );
	medallion.userData.isFloorCovering = true;
	fixturesGroup.add( medallion );

	// 2. Perimeter architectural pavilions / buildings along north, west, and east
	const buildingSpecs = [
		{ name: 'Plaza_NorthPavilion', w: 24.0, h: 11.5, d: 5.2, x: 0.0, z: - 15.2 },
		{ name: 'Plaza_WestFacade_N', w: 5.4, h: 14.0, d: 11.0, x: - 15.4, z: - 6.5 },
		{ name: 'Plaza_WestFacade_S', w: 5.4, h: 9.8, d: 10.0, x: - 15.4, z: 6.2 },
		{ name: 'Plaza_EastFacade_N', w: 5.4, h: 13.2, d: 11.0, x: 15.4, z: - 6.5 },
		{ name: 'Plaza_EastFacade_S', w: 5.4, h: 10.4, d: 10.0, x: 15.4, z: 6.2 }
	];

	for ( let i = 0; i < buildingSpecs.length; i ++ ) {

		const b = buildingSpecs[ i ];
		const body = ctx.makeMesh( new BoxGeometry( b.w, b.h, b.d ), buildingMat, b.name, 'building' );
		body.position.set( b.x, b.h * 0.5, b.z );
		fixturesGroup.add( body );

		const cornice = ctx.makeMesh( new BoxGeometry( b.w + 0.36, 0.34, b.d + 0.36 ), trimMat, `${ b.name }_Cornice`, 'trim' );
		cornice.position.set( b.x, b.h + 0.17, b.z );
		fixturesGroup.add( cornice );

		// Sunlit upper window ribbon facing the plaza
		const isNorth = Math.abs( b.z ) > Math.abs( b.x );
		const winW = isNorth ? b.w * 0.78 : 0.08;
		const winD = isNorth ? 0.08 : b.d * 0.74;
		const winX = isNorth ? b.x : b.x - Math.sign( b.x ) * ( b.w * 0.5 + 0.04 );
		const winZ = isNorth ? b.z + b.d * 0.5 + 0.04 : b.z;

		for ( let floorIdx = 0; floorIdx < 2; floorIdx ++ ) {

			const winBand = ctx.makeMesh( new BoxGeometry( winW, 1.45, winD ), windowMat, `${ b.name }_WindowBand_${ floorIdx }`, 'window', false, false );
			winBand.position.set( winX, 3.6 + floorIdx * 3.4, winZ );
			fixturesGroup.add( winBand );

		}

	}

	// 3. Grounded plaza timber/iron benches around the perimeter promenade
	const benchSpecs = [
		{ name: 'Plaza_Bench_NW', x: - 6.5, z: - 9.8, rotY: 0.25 },
		{ name: 'Plaza_Bench_NE', x: 6.5, z: - 9.8, rotY: - 0.25 },
		{ name: 'Plaza_Bench_W', x: - 10.4, z: 0.0, rotY: Math.PI * 0.5 },
		{ name: 'Plaza_Bench_E', x: 10.4, z: 0.0, rotY: - Math.PI * 0.5 }
	];

	for ( let i = 0; i < benchSpecs.length; i ++ ) {

		const bs = benchSpecs[ i ];
		const bench = _buildPlazaBench( ctx, bs.name, preset.palette );
		bench.position.set( bs.x, 0, bs.z );
		bench.rotation.y = bs.rotY;
		fixturesGroup.add( bench );

	}

	// 4. Classic street lamps & stylized boulevard trees
	const propMats = ctx.buildPropMaterialMap();
	const lampSpecs = [
		{ x: - 9.2, z: - 9.2, rotY: - Math.PI * 0.25 },
		{ x: 9.2, z: - 9.2, rotY: - Math.PI * 0.75 },
		{ x: - 9.2, z: 9.2, rotY: Math.PI * 0.25 },
		{ x: 9.2, z: 9.2, rotY: Math.PI * 0.75 }
	];

	for ( let i = 0; i < lampSpecs.length; i ++ ) {

		const l = lampSpecs[ i ];
		const lamp = buildStreetLamp( {
			name: `Plaza_StreetLamp_${ i }`,
			seed: ctx.nextSeed(),
			materials: propMats,
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow
		} );
		ctx.placeProp( propsGroup, lamp, l.x, 0.0, l.z, l.rotY );

	}

	const treeSpecs = [
		[ - 11.2, - 5.2 ],
		[ 11.2, - 5.2 ],
		[ - 11.2, 5.2 ],
		[ 11.2, 5.2 ]
	];

	for ( let i = 0; i < treeSpecs.length; i ++ ) {

		const [ tx, tz ] = treeSpecs[ i ];
		const tree = buildStylizedTree( {
			name: `Plaza_Tree_${ i }`,
			scale: 0.96 + ( i % 2 ) * 0.14,
			seed: ctx.nextSeed(),
			materials: propMats,
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow
		} );
		ctx.placeProp( propsGroup, tree, tx, 0.0, tz, i * 1.1 );

	}

	// 5. Strolling CrowdDirector('PLAZA_MILLING') pedestrians
	let crowd = null;

	if ( opts.includeCrowd !== false ) {

		crowd = new CrowdDirector( {
			formation: CROWD_FORMATIONS.PLAZA_MILLING,
			count: opts.crowdCount !== undefined ? opts.crowdCount : 28,
			seed: ctx.nextSeed(),
			radius: 7.4,
			walkSpeed: 1.05
		} );
		_tagCrowdMeshes( crowd, ctx.castShadow, ctx.receiveShadow );
		root.add( crowd.group );

	}

	// 6. Warm dawn sunlight & lavender-gold sky fill
	const lights = [];

	if ( opts.includeLights !== false ) {

		const lCfg = preset.lighting;
		const sun = _createSunLight( lCfg.sunColor, lCfg.sunIntensity, lCfg.sunPosition, ctx.castShadow, 30, 'Plaza_DawnSun' );
		root.add( sun );
		lights.push( sun );

		const hemi = new HemisphereLight( lCfg.skyColor, lCfg.groundColor, lCfg.hemiIntensity );
		hemi.name = 'Plaza_DawnHemi';
		root.add( hemi );
		lights.push( hemi );

		const accentA = new PointLight( lCfg.lampColor, 6.0, 14.0, 2.0 );
		accentA.name = 'Plaza_LampGlow_NW';
		accentA.position.set( - 8.5, 3.8, - 8.5 );
		root.add( accentA );
		lights.push( accentA );

		const accentB = new PointLight( lCfg.lampColor, 6.0, 14.0, 2.0 );
		accentB.name = 'Plaza_LampGlow_NE';
		accentB.position.set( 8.5, 3.8, - 8.5 );
		root.add( accentB );
		lights.push( accentB );

	}

	return {
		terrain: null,
		crowd,
		lights,
		rawActorSpots: preset.actorSpots,
		rawCameraAnchors: preset.cameraAnchors,
		customUpdate: null
	};

}

/**
 * Builds a complete, art-directed, grounded outdoor cinema world in one call combining
 * procedural terrain ({@link TerrainGenerator}), architecture ({@link ArchitecturalKit}),
 * stylized exterior props ({@link StudioPropKit}), deterministic foliage scattering
 * ({@link ProceduralScatter}), choreographed pedestrian crowds ({@link CrowdDirector}),
 * atmospheric lighting, named `actorSpots`, and cinema-ready `cameraAnchors`.
 *
 * Works identically on WebGL, Node headless tests, and WebGPU; supply `materialResolver`
 * and/or `skyBuilder` to inject procedural WebGPU PBR, Gerstner water, cloth flutter,
 * or volumetric sky domes seamlessly.
 *
 * @param {string} [presetName='COASTAL_SUNSET_BAY'] - Preset key from {@link EXTERIOR_WORLD_PRESETS}.
 * @param {Object} [options={}] - World assembly configuration.
 * @param {number|string} [options.seed=42] - Deterministic seed for terrain, foliage scatter, props, and crowd.
 * @param {boolean} [options.includeCrowd=true] - Attach choreographed {@link CrowdDirector} where defined by the preset.
 * @param {boolean} [options.includeLights=true] - Attach preset-tuned outdoor directional/hemisphere/practical lights.
 * @param {?Function} [options.materialResolver=null] - Optional `( role: string ) => Material` callback overriding surface roles on WebGL or WebGPU.
 * @param {?Function} [options.skyBuilder=null] - Optional hook `( { preset, presetConfig, root, lights } ) => Object|Object3D` attaching a WebGPU sky/cloud dome.
 * @param {number} [options.crowdCount] - Optional override for crowd agent count.
 * @param {boolean} [options.castShadow=true] - Shadow caster flag for solid geometry.
 * @param {boolean} [options.receiveShadow=true] - Shadow receiver flag for solid geometry.
 * @param {string} [options.name] - Optional root group name override.
 * @return {{
 *   preset: string,
 *   presetConfig: Object,
 *   root: Group,
 *   terrain: ?Object,
 *   crowd: ?CrowdDirector,
 *   lights: Array<Object3D>,
 *   props: Array<Group>,
 *   propsGroup: Group,
 *   fixturesGroup: Group,
 *   markersGroup: Group,
 *   actorSpots: Object<string, { position: Vector3, rotationY: number }>,
 *   cameraAnchors: Object<string, { position: Vector3, target: Vector3, focalLength: number, fStop: number }>,
 *   update: Function,
 *   dispose: Function
 * }} Assembled outdoor world handle with deterministic `update( time, camera )` and leak-free `dispose()`.
 */
export function buildExteriorWorld( presetName = 'COASTAL_SUNSET_BAY', options = {} ) {

	const canonicalKey = _resolvePresetKey( presetName );
	const preset = EXTERIOR_WORLD_PRESETS[ canonicalKey ];
	const opts = options || {};

	const ctx = _createWorldContext( opts );

	const root = new Group();
	root.name = opts.name || `ExteriorWorld_${ canonicalKey }`;
	root.userData.exteriorPreset = canonicalKey;
	root.userData.seed = ctx.seed;

	const propsGroup = new Group();
	propsGroup.name = `${ canonicalKey }_Props`;
	root.add( propsGroup );

	const fixturesGroup = new Group();
	fixturesGroup.name = `${ canonicalKey }_Fixtures`;
	root.add( fixturesGroup );

	let assembled;

	if ( canonicalKey === 'COASTAL_SUNSET_BAY' ) {

		assembled = _buildCoastalSunsetBay( preset, ctx, opts, root, propsGroup, fixturesGroup );

	} else if ( canonicalKey === 'CYBERPUNK_RAIN_AVENUE' ) {

		assembled = _buildCyberpunkRainAvenue( preset, ctx, opts, root, propsGroup, fixturesGroup );

	} else if ( canonicalKey === 'ALPINE_OVERLOOK' ) {

		assembled = _buildAlpineOverlook( preset, ctx, opts, root, propsGroup, fixturesGroup );

	} else {

		assembled = _buildUrbanPlazaDawn( preset, ctx, opts, root, propsGroup, fixturesGroup );

	}

	const markersGroup = new Group();
	markersGroup.name = `${ canonicalKey }_StageMarkers`;
	root.add( markersGroup );

	const { actorSpots, cameraAnchors } = _populateStageMarkers(
		assembled.rawActorSpots,
		assembled.rawCameraAnchors,
		markersGroup
	);

	// Optional WebGPU / custom sky hook
	let skyHandle = null;

	if ( typeof opts.skyBuilder === 'function' ) {

		skyHandle = opts.skyBuilder( {
			preset: canonicalKey,
			presetConfig: preset,
			root,
			lights: assembled.lights
		} ) || null;

		if ( skyHandle && skyHandle.isObject3D && ! skyHandle.parent ) {

			root.add( skyHandle );

		} else if ( skyHandle && skyHandle.mesh && skyHandle.mesh.isObject3D && ! skyHandle.mesh.parent ) {

			root.add( skyHandle.mesh );

		}

	}

	root.updateMatrixWorld( true );

	let disposed = false;

	/**
	 * Pure-time deterministic update evaluating dynamic outdoor elements (pedestrian crowds,
	 * waving cloth flags, optional sky domes) at timestamp `time`.
	 *
	 * @param {number} [time=0] - Timeline timestamp in seconds.
	 * @param {?Camera} [camera=null] - Optional active camera for view-dependent sky hooks.
	 * @return {{ time: number, hasCrowd: boolean }} Update status summary.
	 */
	function update( time = 0, camera = null ) {

		const t = Number.isFinite( time ) ? time : 0;

		if ( disposed ) {

			return { time: t, hasCrowd: false };

		}

		if ( assembled.crowd !== null ) {

			assembled.crowd.evaluate( t );

		}

		if ( typeof assembled.customUpdate === 'function' ) {

			assembled.customUpdate( t, camera );

		}

		if ( skyHandle && typeof skyHandle.update === 'function' ) {

			skyHandle.update( t, camera );

		}

		return {
			time: t,
			hasCrowd: assembled.crowd !== null
		};

	}

	/**
	 * Releases all owned geometries, owned fallback materials, child `StudioPropKit` props,
	 * terrain, crowd buffers, lights, and optional sky handle without disposing external
	 * materials returned by `materialResolver`.
	 */
	function dispose() {

		if ( disposed ) return;
		disposed = true;

		if ( assembled.terrain !== null && typeof assembled.terrain.dispose === 'function' ) {

			assembled.terrain.dispose();

		}

		if ( assembled.crowd !== null && typeof assembled.crowd.dispose === 'function' ) {

			assembled.crowd.dispose();

		}

		for ( let i = 0; i < ctx.props.length; i ++ ) {

			const prop = ctx.props[ i ];
			if ( typeof prop.dispose === 'function' ) prop.dispose();

		}

		ctx.props.length = 0;

		for ( let i = 0; i < ctx.instancedMeshes.length; i ++ ) {

			ctx.instancedMeshes[ i ].dispose();

		}

		ctx.instancedMeshes.length = 0;

		for ( let i = 0; i < assembled.lights.length; i ++ ) {

			const light = assembled.lights[ i ];
			if ( typeof light.dispose === 'function' ) light.dispose();

		}

		if ( skyHandle && typeof skyHandle.dispose === 'function' ) {

			skyHandle.dispose();

		}

		for ( const geo of ctx.ownedGeometries ) {

			geo.dispose();

		}

		ctx.ownedGeometries.clear();

		for ( const mat of ctx.ownedMaterials ) {

			mat.dispose();

		}

		ctx.ownedMaterials.clear();
		root.userData.disposed = true;

	}

	return {
		preset: canonicalKey,
		presetConfig: preset,
		root,
		terrain: assembled.terrain,
		crowd: assembled.crowd,
		lights: assembled.lights,
		props: ctx.props,
		propsGroup,
		fixturesGroup,
		markersGroup,
		actorSpots,
		cameraAnchors,
		update,
		dispose
	};

}

export default {
	EXTERIOR_WORLD_PRESETS,
	buildExteriorWorld
};
