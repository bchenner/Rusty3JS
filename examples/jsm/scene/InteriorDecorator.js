/**
 * High-level declarative one-call interior studio set assembler combining
 * {@link ArchitecturalKit}, {@link StudioPropKit}, practical wall art & accent fixtures,
 * {@link StudioLightRig}, and named stage markers for actors and cameras.
 *
 * Works identically on WebGL and WebGPU without importing WebGPU-only modules,
 * supports optional `( role ) => Material` resolution via `materialResolver`, and tags
 * every child mesh with clean `userData.role` metadata so `applyStudioMaterialsByRole()`
 * upgrades all surfaces to procedural WebGPU PBR in one call.
 *
 * @module InteriorDecorator
 */

import {
	BoxGeometry,
	CylinderGeometry,
	Group,
	Mesh,
	MeshStandardMaterial,
	Object3D,
	OctahedronGeometry,
	TorusKnotGeometry,
	Vector3
} from 'three';

import { buildRoom } from './ArchitecturalKit.js';
import {
	buildBookshelf,
	buildChair,
	buildCrate,
	buildDesk,
	buildLamp,
	buildMonitor,
	buildPlantPot
} from './StudioPropKit.js';
import { Mulberry32 } from './ProceduralScatter.js';
import { StudioLightRig } from '../cine/StudioLightRig.js';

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
 * Deeply frozen catalog of 5 curated, art-directed interior studio set presets
 * defining architectural dimensions, openings, palette, lighting mood, grounded
 * actor stage spots, and camera anchor setups.
 *
 * @constant
 * @type {Object<string, Object>}
 */
export const STUDIO_SET_PRESETS = /*@__PURE__*/ _deepFreeze( {

	EXPLAINER_DESK_STUDIO: {
		name: 'EXPLAINER_DESK_STUDIO',
		label: 'Explainer Desk Studio',
		description: 'Warm, crisp presenter desk studio with sunlit oak floor, bookshelf backdrop, geometric wall art, and botanical accents.',
		room: {
			width: 7.4,
			depth: 6.2,
			height: 3.4,
			wallThickness: 0.22,
			omitWalls: [ 'south' ],
			ceiling: true,
			baseboard: true,
			crownMolding: true,
			windows: [
				{ wall: 'west', offset: - 0.2, width: 2.0, height: 1.45, sill: 0.92 }
			],
			doors: [
				{ wall: 'east', offset: - 1.1, width: 0.96, height: 2.15, openAngle: 0.35 }
			]
		},
		palette: {
			floor: { color: 0x8e6746, roughness: 0.42, metalness: 0.0 },
			wall: { color: 0xeae3d8, roughness: 0.86, metalness: 0.0 },
			ceiling: { color: 0xf3f1ec, roughness: 0.90, metalness: 0.0 },
			trim: { color: 0xf5f2eb, roughness: 0.55, metalness: 0.0 },
			door: { color: 0x6c482e, roughness: 0.48, metalness: 0.0 },
			window: { color: 0xd8eef8, roughness: 0.12, metalness: 0.05, transparent: true, opacity: 0.26 },
			rug: { color: 0xc9beae, roughness: 0.92, metalness: 0.0 },
			accentA: 0xd96b43,
			accentB: 0x3b6e8c,
			accentC: 0xe2b24f
		},
		lighting: {
			preset: 'SOFT_COMMERCIAL',
			subjectRadius: 2.6,
			target: [ 0, 1.15, - 0.35 ],
			contrastRatio: 2.4,
			keyAzimuth: - 42,
			keyElevation: 36
		},
		actorSpots: {
			host: { position: [ 0.0, 0, 0.55 ], rotationY: 0.0 },
			guest: { position: [ 1.45, 0, 0.35 ], rotationY: - 0.35 },
			center: { position: [ 0.0, 0, 1.25 ], rotationY: 0.0 },
			hero: { position: [ - 1.45, 0, 0.45 ], rotationY: 0.25 }
		},
		cameraAnchors: {
			wide: { position: [ 0.0, 1.65, 4.35 ], target: [ 0.0, 1.15, - 0.55 ], focalLength: 28, fStop: 4.0 },
			medium: { position: [ 0.35, 1.48, 2.75 ], target: [ 0.0, 1.25, 0.30 ], focalLength: 50, fStop: 2.8 },
			closeUp: { position: [ - 0.18, 1.48, 1.75 ], target: [ 0.0, 1.42, 0.55 ], focalLength: 85, fStop: 2.0 },
			sideAngle: { position: [ 2.55, 1.52, 2.35 ], target: [ - 0.10, 1.18, - 0.25 ], focalLength: 40, fStop: 2.8 }
		}
	},

	PODCAST_LOUNGE: {
		name: 'PODCAST_LOUNGE',
		label: 'Podcast Broadcast Lounge',
		description: 'Warm, intimate two-host broadcast lounge with angled chairs, central coffee table, twin practical lamps, and wood-slat acoustic panels.',
		room: {
			width: 7.2,
			depth: 6.0,
			height: 3.3,
			wallThickness: 0.22,
			omitWalls: [ 'south' ],
			ceiling: true,
			baseboard: true,
			crownMolding: true,
			windows: [
				{ wall: 'west', offset: - 0.6, width: 1.7, height: 1.35, sill: 0.95 }
			],
			doors: [
				{ wall: 'east', offset: - 1.3, width: 0.94, height: 2.15, openAngle: 0.25 }
			]
		},
		palette: {
			floor: { color: 0x4e3626, roughness: 0.44, metalness: 0.0 },
			wall: { color: 0x343942, roughness: 0.88, metalness: 0.0 },
			ceiling: { color: 0x2b2f36, roughness: 0.92, metalness: 0.0 },
			trim: { color: 0x3e3934, roughness: 0.56, metalness: 0.08 },
			door: { color: 0x462f1e, roughness: 0.50, metalness: 0.0 },
			window: { color: 0xc2d4e4, roughness: 0.14, metalness: 0.05, transparent: true, opacity: 0.28 },
			rug: { color: 0x62473c, roughness: 0.94, metalness: 0.0 },
			accentA: 0xffb35c,
			accentB: 0x6f4a32,
			accentC: 0x2a2e35
		},
		lighting: {
			preset: 'REMBRANDT',
			subjectRadius: 2.6,
			target: [ 0, 1.10, - 0.25 ],
			contrastRatio: 3.2,
			keyAzimuth: 44,
			keyElevation: 38
		},
		actorSpots: {
			host: { position: [ - 1.10, 0, 0.65 ], rotationY: 0.42 },
			guest: { position: [ 1.10, 0, 0.65 ], rotationY: - 0.42 },
			center: { position: [ 0.0, 0, 1.25 ], rotationY: 0.0 },
			hero: { position: [ 0.0, 0, 0.65 ], rotationY: 0.0 }
		},
		cameraAnchors: {
			wide: { position: [ 0.0, 1.55, 4.15 ], target: [ 0.0, 1.05, - 0.35 ], focalLength: 32, fStop: 3.5 },
			medium: { position: [ 0.0, 1.42, 2.65 ], target: [ 0.0, 1.15, 0.15 ], focalLength: 50, fStop: 2.4 },
			closeUp: { position: [ 0.65, 1.44, 1.95 ], target: [ - 1.10, 1.42, 0.65 ], focalLength: 85, fStop: 2.0 },
			sideAngle: { position: [ - 2.45, 1.45, 2.25 ], target: [ 0.35, 1.15, 0.10 ], focalLength: 50, fStop: 2.4 }
		}
	},

	ARCHITECT_LOFT: {
		name: 'ARCHITECT_LOFT',
		label: 'Sunlit Architect Loft',
		description: 'High-ceilinged industrial-modern design studio with drafting desk, concrete model plinths, stacked studio crates, blueprint frames, and tall greenery.',
		room: {
			width: 8.2,
			depth: 6.8,
			height: 3.9,
			wallThickness: 0.24,
			omitWalls: [ 'south' ],
			ceiling: true,
			baseboard: true,
			crownMolding: false,
			windows: [
				{ wall: 'west', offset: - 1.3, width: 1.7, height: 2.0, sill: 0.75 },
				{ wall: 'west', offset: 1.2, width: 1.7, height: 2.0, sill: 0.75 }
			],
			doors: [
				{ wall: 'east', offset: - 1.4, width: 1.05, height: 2.35, openAngle: 0.40 }
			]
		},
		palette: {
			floor: { color: 0x82868c, roughness: 0.40, metalness: 0.04 },
			wall: { color: 0xe4e0d8, roughness: 0.86, metalness: 0.0 },
			ceiling: { color: 0xc9ccd0, roughness: 0.88, metalness: 0.02 },
			trim: { color: 0x2f333a, roughness: 0.38, metalness: 0.68 },
			door: { color: 0x7a5638, roughness: 0.50, metalness: 0.0 },
			window: { color: 0xdff2fa, roughness: 0.10, metalness: 0.05, transparent: true, opacity: 0.24 },
			rug: { color: 0x7c828a, roughness: 0.88, metalness: 0.0 },
			accentA: 0x29527a,
			accentB: 0xd8d3c8,
			accentC: 0xc47d42
		},
		lighting: {
			preset: 'THREE_POINT',
			subjectRadius: 3.0,
			target: [ 0, 1.25, - 0.40 ],
			contrastRatio: 2.8,
			keyAzimuth: - 52,
			keyElevation: 40
		},
		actorSpots: {
			host: { position: [ - 0.95, 0, 0.65 ], rotationY: 0.22 },
			guest: { position: [ 1.05, 0, 0.65 ], rotationY: - 0.28 },
			center: { position: [ 0.0, 0, 1.35 ], rotationY: 0.0 },
			hero: { position: [ 0.15, 0, 0.25 ], rotationY: - 0.10 }
		},
		cameraAnchors: {
			wide: { position: [ 0.0, 1.80, 4.85 ], target: [ 0.0, 1.25, - 0.55 ], focalLength: 26, fStop: 4.0 },
			medium: { position: [ - 0.25, 1.52, 2.95 ], target: [ 0.0, 1.28, 0.25 ], focalLength: 45, fStop: 2.8 },
			closeUp: { position: [ - 0.45, 1.50, 1.95 ], target: [ - 0.95, 1.46, 0.65 ], focalLength: 85, fStop: 2.0 },
			sideAngle: { position: [ 2.85, 1.62, 2.55 ], target: [ - 0.45, 1.22, - 0.45 ], focalLength: 35, fStop: 2.8 }
		}
	},

	CYBERPUNK_CONTROL_ROOM: {
		name: 'CYBERPUNK_CONTROL_ROOM',
		label: 'Cyberpunk Control Room',
		description: 'Moody nocturnal tactical deck featuring a triple-monitor command console, server racks, glowing cyan/magenta neon bars, and industrial crates.',
		room: {
			width: 7.6,
			depth: 6.4,
			height: 3.5,
			wallThickness: 0.24,
			omitWalls: [ 'south' ],
			ceiling: true,
			baseboard: true,
			crownMolding: false,
			windows: [
				{ wall: 'west', offset: - 0.4, width: 2.4, height: 0.9, sill: 1.55 }
			],
			doors: [
				{ wall: 'east', offset: - 1.3, width: 1.0, height: 2.2, openAngle: 0.18 }
			]
		},
		palette: {
			floor: { color: 0x1b1f27, roughness: 0.28, metalness: 0.22 },
			wall: { color: 0x222731, roughness: 0.72, metalness: 0.18 },
			ceiling: { color: 0x181c24, roughness: 0.80, metalness: 0.14 },
			trim: { color: 0x343c48, roughness: 0.34, metalness: 0.76 },
			door: { color: 0x2a313d, roughness: 0.36, metalness: 0.72 },
			window: { color: 0x4ad8ff, roughness: 0.12, metalness: 0.12, transparent: true, opacity: 0.26 },
			rug: { color: 0x202630, roughness: 0.78, metalness: 0.12 },
			accentA: 0x32e6ff,
			accentB: 0xff3898,
			accentC: 0x262c38
		},
		lighting: {
			preset: 'DRAMATIC_RIM',
			subjectRadius: 2.8,
			target: [ 0, 1.15, - 0.35 ],
			contrastRatio: 6.0,
			keyAzimuth: 58,
			keyElevation: 32
		},
		actorSpots: {
			host: { position: [ - 0.95, 0, 0.60 ], rotationY: 0.25 },
			guest: { position: [ 1.05, 0, 0.60 ], rotationY: - 0.25 },
			center: { position: [ 0.0, 0, 1.25 ], rotationY: 0.0 },
			hero: { position: [ 0.0, 0, 0.45 ], rotationY: 0.0 }
		},
		cameraAnchors: {
			wide: { position: [ 0.0, 1.55, 4.45 ], target: [ 0.0, 1.15, - 0.75 ], focalLength: 28, fStop: 2.8 },
			medium: { position: [ 0.35, 1.40, 2.70 ], target: [ 0.0, 1.25, 0.15 ], focalLength: 45, fStop: 2.0 },
			closeUp: { position: [ - 0.45, 1.44, 1.85 ], target: [ - 0.95, 1.42, 0.60 ], focalLength: 85, fStop: 1.8 },
			sideAngle: { position: [ - 2.65, 1.48, 2.35 ], target: [ 0.15, 1.20, - 0.65 ], focalLength: 35, fStop: 2.2 }
		}
	},

	GALLERY_ATELIER: {
		name: 'GALLERY_ATELIER',
		label: 'Gallery Atelier',
		description: 'Luminous contemporary gallery showroom with pale limestone flooring, sculpted display plinths, museum frames, architectural track lights, and greenery.',
		room: {
			width: 8.4,
			depth: 7.0,
			height: 4.0,
			wallThickness: 0.24,
			omitWalls: [ 'south' ],
			ceiling: true,
			baseboard: true,
			crownMolding: true,
			windows: [
				{ wall: 'west', offset: 0.0, width: 2.8, height: 1.5, sill: 1.70 }
			],
			doors: [
				{ wall: 'east', offset: - 1.6, width: 1.15, height: 2.45, openAngle: 0.50 }
			]
		},
		palette: {
			floor: { color: 0xd8d2c7, roughness: 0.34, metalness: 0.0 },
			wall: { color: 0xf2f0eb, roughness: 0.88, metalness: 0.0 },
			ceiling: { color: 0xf7f6f2, roughness: 0.92, metalness: 0.0 },
			trim: { color: 0xf8f7f4, roughness: 0.52, metalness: 0.0 },
			door: { color: 0xc8b294, roughness: 0.46, metalness: 0.0 },
			window: { color: 0xe6f2f8, roughness: 0.08, metalness: 0.04, transparent: true, opacity: 0.22 },
			rug: { color: 0xe2ddd4, roughness: 0.90, metalness: 0.0 },
			accentA: 0xc99c4a,
			accentB: 0x264b6e,
			accentC: 0xb8523d
		},
		lighting: {
			preset: 'HIGH_KEY',
			subjectRadius: 3.1,
			target: [ 0, 1.25, - 0.50 ],
			contrastRatio: 1.8,
			keyAzimuth: - 34,
			keyElevation: 42
		},
		actorSpots: {
			host: { position: [ - 0.95, 0, 0.60 ], rotationY: 0.28 },
			guest: { position: [ 0.95, 0, 0.60 ], rotationY: - 0.28 },
			center: { position: [ 0.0, 0, 1.25 ], rotationY: 0.0 },
			hero: { position: [ 0.0, 0, 0.20 ], rotationY: 0.0 }
		},
		cameraAnchors: {
			wide: { position: [ 0.0, 1.75, 4.95 ], target: [ 0.0, 1.30, - 0.85 ], focalLength: 26, fStop: 4.5 },
			medium: { position: [ 0.0, 1.52, 2.95 ], target: [ 0.0, 1.32, 0.15 ], focalLength: 50, fStop: 2.8 },
			closeUp: { position: [ - 0.55, 1.50, 1.85 ], target: [ - 0.95, 1.46, 0.60 ], focalLength: 85, fStop: 2.0 },
			sideAngle: { position: [ 3.05, 1.58, 2.45 ], target: [ - 0.35, 1.28, - 0.85 ], focalLength: 35, fStop: 3.2 }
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

const _ROOM_ROLES = [
	'floor',
	'wall',
	'ceiling',
	'trim',
	'door',
	'window'
];

/**
 * Resolves a preset key case-insensitively against {@link STUDIO_SET_PRESETS}.
 *
 * @private
 * @param {string} presetName - Requested preset name.
 * @return {string} Canonical uppercase preset key.
 */
function _resolvePresetKey( presetName ) {

	if ( typeof presetName !== 'string' || presetName.trim().length === 0 ) {

		throw new Error( 'InteriorDecorator: presetName must be a non-empty string.' );

	}

	const key = presetName.trim().toUpperCase();

	if ( ! STUDIO_SET_PRESETS[ key ] ) {

		const available = Object.keys( STUDIO_SET_PRESETS ).join( ', ' );
		throw new Error( `InteriorDecorator: Unknown studio set preset "${ presetName }". Available presets: ${ available }.` );

	}

	return key;

}

/**
 * Creates a per-build decorator helper context tracking owned geometries, owned materials,
 * prop instances, deterministic PRNG seeds, and optional `materialResolver` callbacks.
 *
 * @private
 * @param {Object} options - Assembly options.
 * @return {Object} Build context helper.
 */
function _createDecoratorContext( options ) {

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
		mat.name = `InteriorDecorator_${ role }_${ variantKey }`;
		fallbackMaterialCache.set( key, mat );
		ownedMaterials.add( mat );
		return mat;

	}

	/**
	 * Builds a material override map for `StudioPropKit` builders so `materialResolver`
	 * takes precedence over preset-specific tints and prop defaults.
	 *
	 * @param {Object} [presetPropMaterials] - Optional per-role fallback materials owned by this set.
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
	 * @param {boolean} [meshCast=castShadow] - Shadow caster override.
	 * @param {boolean} [meshReceive=receiveShadow] - Shadow receiver override.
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
	 * Generates the next deterministic integer seed for a child prop.
	 *
	 * @return {number} Deterministic integer seed.
	 */
	function nextSeed() {

		return Math.max( 1, Math.floor( rng() * 1000000 ) );

	}

	/**
	 * Places a `StudioPropKit` prop inside `parent`, sets position/rotation, and tracks it for `dispose()`.
	 *
	 * @param {Group} parent - Target parent group.
	 * @param {Group} prop - Prop returned by a `StudioPropKit` builder.
	 * @param {number} x - World X position.
	 * @param {number} y - World Y position (`0` for floor-grounded props).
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
		ownedGeometries,
		ownedMaterials,
		props,
		resolveExternalMaterial,
		getMaterial,
		buildPropMaterialMap,
		makeMesh,
		nextSeed,
		placeProp
	};

}

/**
 * Builds a thin grounded area rug marked with `userData.isFloorCovering = true`.
 *
 * @private
 * @param {Object} ctx - Decorator build context.
 * @param {string} name - Mesh name.
 * @param {number} width - Rug width along X.
 * @param {number} depth - Rug depth along Z.
 * @param {Object} rugStyle - Material style defaults.
 * @param {number} x - World X position.
 * @param {number} z - World Z position.
 * @return {Mesh} Grounded area rug mesh.
 */
function _buildAreaRug( ctx, name, width, depth, rugStyle, x, z ) {

	const thickness = 0.012;
	const rugMat = ctx.getMaterial( 'fabric', `rug_${ name }`, rugStyle );
	const rug = ctx.makeMesh( new BoxGeometry( width, thickness, depth ), rugMat, name, 'fabric', false, ctx.receiveShadow );
	rug.position.set( x, thickness * 0.5, z );
	rug.userData.isFloorCovering = true;
	return rug;

}

/**
 * Builds a framed geometric modernist wall artwork mounted flush on a wall.
 *
 * @private
 * @param {Object} ctx - Decorator build context.
 * @param {Object} spec - Artwork specification.
 * @return {Group} Framed artwork group.
 */
function _buildFramedArt( ctx, { name, width, height, frameColor, frameRole = 'wood', bgColor, accentColors, pattern = 0 } ) {

	const group = new Group();
	group.name = name;
	group.userData.isWallMounted = true;

	const frameThick = 0.036;
	const frameDepth = 0.044;
	const frameMat = ctx.getMaterial( frameRole, `frame_${ frameColor }`, {
		color: frameColor,
		roughness: frameRole === 'metal' ? 0.34 : 0.48,
		metalness: frameRole === 'metal' ? 0.82 : 0.0
	} );
	const matBoardMat = ctx.getMaterial( 'art', `matboard_${ bgColor }`, {
		color: bgColor,
		roughness: 0.86,
		metalness: 0.0
	} );

	// Outer perimeter frame bars
	const topBar = ctx.makeMesh( new BoxGeometry( width, frameThick, frameDepth ), frameMat, `${ name }_FrameTop`, frameRole );
	topBar.position.set( 0, ( height - frameThick ) * 0.5, 0 );
	group.add( topBar );

	const botBar = ctx.makeMesh( new BoxGeometry( width, frameThick, frameDepth ), frameMat, `${ name }_FrameBottom`, frameRole );
	botBar.position.set( 0, - ( height - frameThick ) * 0.5, 0 );
	group.add( botBar );

	const innerH = height - frameThick * 2;
	const leftBar = ctx.makeMesh( new BoxGeometry( frameThick, innerH, frameDepth ), frameMat, `${ name }_FrameLeft`, frameRole );
	leftBar.position.set( - ( width - frameThick ) * 0.5, 0, 0 );
	group.add( leftBar );

	const rightBar = ctx.makeMesh( new BoxGeometry( frameThick, innerH, frameDepth ), frameMat, `${ name }_FrameRight`, frameRole );
	rightBar.position.set( ( width - frameThick ) * 0.5, 0, 0 );
	group.add( rightBar );

	// Canvas backing board
	const innerW = width - frameThick * 2;
	const canvas = ctx.makeMesh( new BoxGeometry( innerW, innerH, 0.012 ), matBoardMat, `${ name }_Canvas`, 'art', false, ctx.receiveShadow );
	canvas.position.set( 0, 0, - 0.008 );
	group.add( canvas );

	// Minimalist geometric relief shapes
	const c1 = accentColors[ pattern % accentColors.length ];
	const c2 = accentColors[ ( pattern + 1 ) % accentColors.length ];

	const accentMatA = ctx.getMaterial( 'art', `accent_${ c1 }`, { color: c1, roughness: 0.68, metalness: 0.02 } );
	const accentMatB = ctx.getMaterial( 'art', `accent_${ c2 }`, { color: c2, roughness: 0.62, metalness: 0.06 } );

	if ( pattern % 3 === 0 ) {

		const disc = ctx.makeMesh( new CylinderGeometry( Math.min( innerW, innerH ) * 0.28, Math.min( innerW, innerH ) * 0.28, 0.012, 24 ), accentMatA, `${ name }_MotifDisc`, 'art', false, false );
		disc.rotation.x = Math.PI * 0.5;
		disc.position.set( - innerW * 0.08, innerH * 0.10, 0.002 );
		group.add( disc );

		const bar = ctx.makeMesh( new BoxGeometry( innerW * 0.62, innerH * 0.14, 0.012 ), accentMatB, `${ name }_MotifBar`, 'art', false, false );
		bar.position.set( innerW * 0.06, - innerH * 0.22, 0.004 );
		group.add( bar );

	} else if ( pattern % 3 === 1 ) {

		const blockA = ctx.makeMesh( new BoxGeometry( innerW * 0.42, innerH * 0.66, 0.012 ), accentMatA, `${ name }_MotifBlockA`, 'art', false, false );
		blockA.position.set( - innerW * 0.18, 0.02, 0.002 );
		group.add( blockA );

		const blockB = ctx.makeMesh( new BoxGeometry( innerW * 0.30, innerH * 0.42, 0.012 ), accentMatB, `${ name }_MotifBlockB`, 'art', false, false );
		blockB.position.set( innerW * 0.18, - innerH * 0.10, 0.004 );
		group.add( blockB );

	} else {

		const archTop = ctx.makeMesh( new BoxGeometry( innerW * 0.54, innerH * 0.54, 0.012 ), accentMatA, `${ name }_MotifPanel`, 'art', false, false );
		archTop.position.set( 0, 0.04, 0.002 );
		group.add( archTop );

		const line = ctx.makeMesh( new BoxGeometry( innerW * 0.72, 0.028, 0.014 ), accentMatB, `${ name }_MotifLine`, 'art', false, false );
		line.position.set( 0, - innerH * 0.26, 0.004 );
		group.add( line );

	}

	return group;

}

/**
 * Builds a grounded architectural display plinth / pedestal with recessed shadow-reveal base.
 *
 * @private
 * @param {Object} ctx - Decorator build context.
 * @param {Object} spec - Plinth specification.
 * @return {Group} Grounded plinth group (`y = 0` base).
 */
function _buildDisplayPlinth( ctx, { name, width, height, depth, color = 0xdcd7ce, role = 'concrete', trimColor = 0x3b3f46 } ) {

	const group = new Group();
	group.name = name;

	const plinthMat = ctx.getMaterial( role, `plinth_${ color }`, {
		color,
		roughness: role === 'metal' ? 0.36 : 0.72,
		metalness: role === 'metal' ? 0.74 : 0.02
	} );
	const kickMat = ctx.getMaterial( 'trim', `plinthKick_${ trimColor }`, {
		color: trimColor,
		roughness: 0.50,
		metalness: 0.35
	} );

	const kickH = Math.min( 0.06, height * 0.12 );
	const kick = ctx.makeMesh( new BoxGeometry( width * 0.88, kickH, depth * 0.88 ), kickMat, `${ name }_BaseKick`, 'trim' );
	kick.position.set( 0, kickH * 0.5, 0 );
	group.add( kick );

	const bodyH = height - kickH;
	const body = ctx.makeMesh( new BoxGeometry( width, bodyH, depth ), plinthMat, `${ name }_Column`, role );
	body.position.set( 0, kickH + bodyH * 0.5, 0 );
	group.add( body );

	group.userData.topY = height;
	return group;

}

/**
 * Builds a grounded mid-century table / viewing bench with wood slab top and 4 tapered metal legs.
 *
 * @private
 * @param {Object} ctx - Decorator build context.
 * @param {Object} spec - Table specification.
 * @return {Group} Grounded table group (`y = 0` base).
 */
function _buildStudioTable( ctx, { name, width, height, depth, woodColor = 0x6f4a2e, metalColor = 0x2c3038 } ) {

	const group = new Group();
	group.name = name;

	const woodMat = ctx.getMaterial( 'wood', `tableWood_${ woodColor }`, {
		color: woodColor,
		roughness: 0.44,
		metalness: 0.0
	} );
	const metalMat = ctx.getMaterial( 'metal', `tableLegs_${ metalColor }`, {
		color: metalColor,
		roughness: 0.32,
		metalness: 0.84
	} );

	const topThick = 0.042;
	const top = ctx.makeMesh( new BoxGeometry( width, topThick, depth ), woodMat, `${ name }_Top`, 'wood' );
	top.position.set( 0, height - topThick * 0.5, 0 );
	group.add( top );

	const legH = height - topThick;
	const insetX = width * 0.5 - 0.075;
	const insetZ = depth * 0.5 - 0.075;
	const legGeo = new CylinderGeometry( 0.016, 0.012, legH, 10 );

	let idx = 0;

	for ( const sx of [ - 1, 1 ] ) {

		for ( const sz of [ - 1, 1 ] ) {

			const leg = ctx.makeMesh( legGeo, metalMat, `${ name }_Leg_${ idx ++ }`, 'metal' );
			leg.position.set( sx * insetX, legH * 0.5, sz * insetZ );
			group.add( leg );

		}

	}

	group.userData.topY = height;
	return group;

}

/**
 * Builds a glowing architectural neon / practical light bar fixture.
 *
 * @private
 * @param {Object} ctx - Decorator build context.
 * @param {Object} spec - Light bar specification.
 * @return {Group} Mounted light bar group.
 */
function _buildNeonBar( ctx, { name, length, thickness = 0.045, vertical = false, color = 0x32e6ff, intensity = 4.2, role = 'neon' } ) {

	const group = new Group();
	group.name = name;
	group.userData.isWallMounted = true;

	const housingMat = ctx.getMaterial( 'metal', 'neonHousing', {
		color: 0x20242c,
		roughness: 0.38,
		metalness: 0.82
	} );
	const glowMat = ctx.getMaterial( role, `neonGlow_${ color }`, {
		color,
		emissive: color,
		emissiveIntensity: intensity,
		roughness: 0.16,
		metalness: 0.0
	} );

	const w = vertical ? thickness : length;
	const h = vertical ? length : thickness;

	const housing = ctx.makeMesh( new BoxGeometry( w + 0.016, h + 0.016, 0.036 ), housingMat, `${ name }_Housing`, 'metal', false, false );
	housing.position.set( 0, 0, - 0.01 );
	group.add( housing );

	const tube = ctx.makeMesh( new BoxGeometry( w, h, 0.024 ), glowMat, `${ name }_Emitter`, role, false, false );
	tube.position.set( 0, 0, 0.014 );
	group.add( tube );

	return group;

}

/**
 * Populates the curated furniture, StudioPropKit props, and practical wall/ceiling fixtures
 * for the requested studio preset.
 *
 * @private
 * @param {string} presetKey - Canonical preset key.
 * @param {Object} preset - Frozen preset configuration.
 * @param {Object} ctx - Decorator build context.
 * @param {Group} propsGroup - Parent group for StudioPropKit props.
 * @param {Group} fixturesGroup - Parent group for practical architectural fixtures & art.
 */
function _dressPresetInterior( presetKey, preset, ctx, propsGroup, fixturesGroup ) {

	const pal = preset.palette;
	const halfD = preset.room.depth * 0.5;
	const halfW = preset.room.width * 0.5;
	const ceilingY = preset.room.height;

	if ( presetKey === 'EXPLAINER_DESK_STUDIO' ) {

		const propMats = ctx.buildPropMaterialMap();

		// Grounded woven area rug
		fixturesGroup.add( _buildAreaRug( ctx, 'Explainer_AreaRug', 3.4, 2.3, pal.rug, 0, - 0.50 ) );

		// Presenter desk + tabletop monitor & architect lamp
		const desk = buildDesk( {
			name: 'Explainer_Desk',
			scale: 1.05,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, desk, 0, 0, - 0.60, 0 );
		const deskH = desk.userData.bounds.height;

		const monitor = buildMonitor( {
			name: 'Explainer_Monitor',
			scale: 1.0,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, monitor, 0.36, deskH, - 0.78, - 0.25 );

		const lamp = buildLamp( {
			name: 'Explainer_DeskLamp',
			scale: 0.95,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, lamp, - 0.56, deskH, - 0.76, - 0.40 );

		// Presenter chair tucked neatly behind desk
		const chair = buildChair( {
			name: 'Explainer_Chair',
			scale: 1.0,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, chair, - 0.08, 0, - 1.38, 0.08 );

		// Background timber bookshelf
		const bookshelf = buildBookshelf( {
			name: 'Explainer_Bookshelf',
			scale: 1.0,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, bookshelf, - 2.05, 0, - halfD + 0.24, 0 );

		// Right-rear side credenza with small tabletop plant
		const credenza = _buildStudioTable( ctx, {
			name: 'Explainer_Credenza',
			width: 1.15,
			height: 0.68,
			depth: 0.46,
			woodColor: 0x7c5436,
			metalColor: 0xcfa857
		} );
		credenza.position.set( 1.75, 0, - halfD + 0.36 );
		fixturesGroup.add( credenza );

		const miniPlant = buildPlantPot( {
			name: 'Explainer_CredenzaPlant',
			scale: 0.60,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, miniPlant, 1.75, credenza.userData.topY, - halfD + 0.38, 0.4 );

		// Corner potted greenery
		const plantL = buildPlantPot( {
			name: 'Explainer_PlantLeft',
			scale: 1.25,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, plantL, - 3.08, 0, - 2.02, 0.5 );

		const plantR = buildPlantPot( {
			name: 'Explainer_PlantRight',
			scale: 1.20,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, plantR, 2.85, 0, - 2.35, - 0.8 );

		// Framed geometric wall art triptych + warm wash light bar on north wall
		const artX = [ - 0.75, 0.15, 1.05 ];
		const accents = [ pal.accentA, pal.accentB, pal.accentC ];

		for ( let i = 0; i < artX.length; i ++ ) {

			const frame = _buildFramedArt( ctx, {
				name: `Explainer_WallArt_${ i }`,
				width: 0.72,
				height: 0.92,
				frameColor: 0x6b472b,
				frameRole: 'wood',
				bgColor: 0xf4f0e8,
				accentColors: accents,
				pattern: i
			} );
			frame.position.set( artX[ i ], 1.92, - halfD + 0.03 );
			fixturesGroup.add( frame );

		}

		const accentBar = _buildNeonBar( ctx, {
			name: 'Explainer_WallWashLight',
			length: 2.4,
			thickness: 0.035,
			color: 0xffe4b8,
			intensity: 2.6,
			role: 'emissive'
		} );
		accentBar.position.set( 0.15, 2.62, - halfD + 0.04 );
		fixturesGroup.add( accentBar );

	} else if ( presetKey === 'PODCAST_LOUNGE' ) {

		const propMats = ctx.buildPropMaterialMap();

		// Grounded plush lounge rug
		fixturesGroup.add( _buildAreaRug( ctx, 'Podcast_AreaRug', 3.6, 2.6, pal.rug, 0, - 0.50 ) );

		// Central broadcast coffee table + dual tabletop broadcast microphone stands
		const coffeeTable = _buildStudioTable( ctx, {
			name: 'Podcast_CoffeeTable',
			width: 1.12,
			height: 0.48,
			depth: 0.66,
			woodColor: 0x5c3c26,
			metalColor: 0x262a32
		} );
		coffeeTable.position.set( 0, 0, - 0.65 );
		fixturesGroup.add( coffeeTable );

		const micMetalMat = ctx.getMaterial( 'metal', 'podcastMicMetal', { color: 0x2a2e36, roughness: 0.30, metalness: 0.88 } );
		const micFoamMat = ctx.getMaterial( 'fabric', 'podcastMicFoam', { color: 0x1e2024, roughness: 0.92, metalness: 0.0 } );

		for ( const side of [ - 1, 1 ] ) {

			const micGroup = new Group();
			micGroup.name = `Podcast_MicStand_${ side < 0 ? 'L' : 'R' }`;
			micGroup.position.set( side * 0.32, coffeeTable.userData.topY, - 0.62 );

			const micBase = ctx.makeMesh( new CylinderGeometry( 0.065, 0.072, 0.018, 16 ), micMetalMat, `${ micGroup.name }_Base`, 'metal' );
			micBase.position.set( 0, 0.009, 0 );
			micGroup.add( micBase );

			const micStem = ctx.makeMesh( new CylinderGeometry( 0.010, 0.012, 0.24, 10 ), micMetalMat, `${ micGroup.name }_Stem`, 'metal' );
			micStem.position.set( 0, 0.13, 0 );
			micGroup.add( micStem );

			const micCap = ctx.makeMesh( new CylinderGeometry( 0.028, 0.026, 0.11, 14 ), micFoamMat, `${ micGroup.name }_Capsule`, 'fabric' );
			micCap.position.set( side * 0.02, 0.27, 0 );
			micCap.rotation.z = side * 0.35;
			micGroup.add( micCap );

			fixturesGroup.add( micGroup );

		}

		// Dual angled studio lounge chairs flanking the table
		const chairL = buildChair( {
			name: 'Podcast_HostChair',
			scale: 1.06,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, chairL, - 1.25, 0, - 0.70, 0.62 );

		const chairR = buildChair( {
			name: 'Podcast_GuestChair',
			scale: 1.06,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, chairR, 1.25, 0, - 0.70, - 0.62 );

		// Twin side pedestals with warm practical studio lamps
		for ( const side of [ - 1, 1 ] ) {

			const ped = _buildDisplayPlinth( ctx, {
				name: `Podcast_LampStand_${ side < 0 ? 'L' : 'R' }`,
				width: 0.42,
				height: 0.60,
				depth: 0.42,
				color: 0x5c3c26,
				role: 'wood',
				trimColor: 0x262930
			} );
			ped.position.set( side * 2.25, 0, - 1.35 );
			fixturesGroup.add( ped );

			const lamp = buildLamp( {
				name: `Podcast_StudioLamp_${ side < 0 ? 'L' : 'R' }`,
				scale: 0.96,
				seed: ctx.nextSeed(),
				castShadow: ctx.castShadow,
				receiveShadow: ctx.receiveShadow,
				materials: propMats
			} );
			ctx.placeProp( propsGroup, lamp, side * 2.25, ped.userData.topY, - 1.35, side < 0 ? - 0.45 : Math.PI + 0.45 );

		}

		// Bookshelf tucked against north-west wall
		const bookshelf = buildBookshelf( {
			name: 'Podcast_Bookshelf',
			scale: 1.0,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, bookshelf, - 2.45, 0, - halfD + 0.26, 0 );

		// Potted plants
		const plantBackR = buildPlantPot( {
			name: 'Podcast_PlantBackRight',
			scale: 1.35,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, plantBackR, 2.65, 0, - 2.35, - 0.4 );

		const plantFrontL = buildPlantPot( {
			name: 'Podcast_PlantFrontLeft',
			scale: 1.10,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, plantFrontL, - 2.95, 0, 0.95, 0.7 );

		// Acoustic wood-slat & dark felt diffuser wall panels on north wall
		const acousticGroup = new Group();
		acousticGroup.name = 'Podcast_AcousticWallPanels';
		acousticGroup.userData.isWallMounted = true;

		const feltMat = ctx.getMaterial( 'fabric', 'acousticFelt', { color: 0x252830, roughness: 0.95, metalness: 0.0 } );
		const slatMat = ctx.getMaterial( 'wood', 'acousticWalnutSlat', { color: 0x7c5434, roughness: 0.48, metalness: 0.0 } );

		const backing = ctx.makeMesh( new BoxGeometry( 2.90, 1.82, 0.032 ), feltMat, 'Podcast_AcousticBacking', 'fabric', false, ctx.receiveShadow );
		backing.position.set( 0, 1.66, - halfD + 0.025 );
		acousticGroup.add( backing );

		const slatCount = 13;
		const slatSpan = 2.68;

		for ( let i = 0; i < slatCount; i ++ ) {

			const sx = - slatSpan * 0.5 + ( i / ( slatCount - 1 ) ) * slatSpan;
			const slat = ctx.makeMesh( new BoxGeometry( 0.075, 1.72, 0.044 ), slatMat, `Podcast_AcousticSlat_${ i }`, 'wood' );
			slat.position.set( sx, 1.66, - halfD + 0.052 );
			acousticGroup.add( slat );

		}

		fixturesGroup.add( acousticGroup );

		// Warm studio neon halo bar above acoustic panel
		const haloBar = _buildNeonBar( ctx, {
			name: 'Podcast_WarmHaloBar',
			length: 2.75,
			thickness: 0.04,
			color: pal.accentA,
			intensity: 3.4,
			role: 'neon'
		} );
		haloBar.position.set( 0, 2.68, - halfD + 0.04 );
		fixturesGroup.add( haloBar );

	} else if ( presetKey === 'ARCHITECT_LOFT' ) {

		const propMats = ctx.buildPropMaterialMap();

		// Drafting desk + monitor & architect lamp
		const desk = buildDesk( {
			name: 'Loft_DraftingDesk',
			scale: 1.12,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, desk, - 1.35, 0, - 1.35, 0.15 );
		const deskH = desk.userData.bounds.height;

		const monitor = buildMonitor( {
			name: 'Loft_Monitor',
			scale: 1.0,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, monitor, - 0.98, deskH, - 1.55, 0.05 );

		const lamp = buildLamp( {
			name: 'Loft_DraftingLamp',
			scale: 1.0,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, lamp, - 1.85, deskH, - 1.52, - 0.35 );

		const chair = buildChair( {
			name: 'Loft_DraftingChair',
			scale: 1.0,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, chair, - 1.45, 0, - 2.18, 0.15 );

		// Concrete architectural model plinth 1 with miniature stepped tower model
		const plinth1 = _buildDisplayPlinth( ctx, {
			name: 'Loft_ModelPlinth_0',
			width: 0.68,
			height: 0.96,
			depth: 0.68,
			color: 0x9fa3a8,
			role: 'concrete',
			trimColor: 0x2f333a
		} );
		plinth1.position.set( 1.55, 0, - 1.75 );
		fixturesGroup.add( plinth1 );

		const modelWoodMat = ctx.getMaterial( 'wood', 'archModelBasswood', { color: 0xd8c3a5, roughness: 0.64, metalness: 0.0 } );
		const modelGlassMat = ctx.getMaterial( 'glass', 'archModelGlass', { color: 0xb6dcf0, roughness: 0.12, metalness: 0.05, transparent: true, opacity: 0.45 } );
		const modelGroup = new Group();
		modelGroup.name = 'Loft_ArchitecturalScaleModel';
		modelGroup.position.set( 1.55, plinth1.userData.topY, - 1.75 );

		const mBase = ctx.makeMesh( new BoxGeometry( 0.50, 0.04, 0.50 ), modelWoodMat, 'Loft_ModelBase', 'wood' );
		mBase.position.set( 0, 0.02, 0 );
		modelGroup.add( mBase );

		const mTowerA = ctx.makeMesh( new BoxGeometry( 0.16, 0.34, 0.16 ), modelWoodMat, 'Loft_ModelTowerA', 'wood' );
		mTowerA.position.set( - 0.08, 0.21, - 0.06 );
		modelGroup.add( mTowerA );

		const mTowerB = ctx.makeMesh( new BoxGeometry( 0.14, 0.24, 0.18 ), modelGlassMat, 'Loft_ModelTowerB', 'glass' );
		mTowerB.position.set( 0.10, 0.16, 0.05 );
		modelGroup.add( mTowerB );

		fixturesGroup.add( modelGroup );

		// Display plinth 2 with tabletop botanical planter
		const plinth2 = _buildDisplayPlinth( ctx, {
			name: 'Loft_ModelPlinth_1',
			width: 0.58,
			height: 0.78,
			depth: 0.58,
			color: 0x95999e,
			role: 'concrete',
			trimColor: 0x2f333a
		} );
		plinth2.position.set( 2.55, 0, - 1.15 );
		fixturesGroup.add( plinth2 );

		const plinthPlant = buildPlantPot( {
			name: 'Loft_PlinthPlant',
			scale: 0.62,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, plinthPlant, 2.55, plinth2.userData.topY, - 1.15, 0.2 );

		// Stacked studio shipping crates in north-east corner
		const crateBase1 = buildCrate( {
			name: 'Loft_CrateBase1',
			scale: 0.64,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, crateBase1, 2.85, 0, - 2.68, 0.12 );
		const crateH = crateBase1.userData.bounds.height;

		const crateBase2 = buildCrate( {
			name: 'Loft_CrateBase2',
			scale: 0.64,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, crateBase2, 2.12, 0, - 2.74, - 0.06 );

		const crateTop = buildCrate( {
			name: 'Loft_CrateStackedTop',
			scale: 0.60,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, crateTop, 2.83, crateH, - 2.67, 0.32 );

		// Tall loft botanical plants
		const tallPlant = buildPlantPot( {
			name: 'Loft_TallPlantNW',
			scale: 1.55,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, tallPlant, - 3.25, 0, - 2.60, 0.45 );

		const accentPlant = buildPlantPot( {
			name: 'Loft_AccentPlantSW',
			scale: 1.25,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, accentPlant, - 3.35, 0, 1.45, - 0.3 );

		// Hanging architectural blueprint frames along north wall
		const blueprintX = [ - 1.65, 0.0, 1.65 ];
		const bpAccents = [ pal.accentA, pal.accentC, 0x3b4859 ];

		for ( let i = 0; i < blueprintX.length; i ++ ) {

			const frame = _buildFramedArt( ctx, {
				name: `Loft_BlueprintFrame_${ i }`,
				width: 1.05,
				height: 1.25,
				frameColor: 0x2a2e35,
				frameRole: 'metal',
				bgColor: 0xeaf0f6,
				accentColors: bpAccents,
				pattern: i + 1
			} );
			frame.position.set( blueprintX[ i ], 2.12, - halfD + 0.03 );
			fixturesGroup.add( frame );

		}

	} else if ( presetKey === 'CYBERPUNK_CONTROL_ROOM' ) {

		// Dark anodized command-deck material overrides (still yields to materialResolver!)
		const darkDeskWood = ctx.getMaterial( 'wood', 'cyberDeckComposite', { color: 0x252b36, roughness: 0.42, metalness: 0.25 } );
		const darkChairFabric = ctx.getMaterial( 'fabric', 'cyberSeatFabric', { color: 0x1e2533, roughness: 0.80, metalness: 0.05 } );
		const darkMetal = ctx.getMaterial( 'metal', 'cyberGunmetal', { color: 0x3b4454, roughness: 0.28, metalness: 0.88 } );
		const cyberPropMats = ctx.buildPropMaterialMap( {
			wood: darkDeskWood,
			fabric: darkChairFabric,
			metal: darkMetal
		} );

		// Command desk + triple curved-wing monitor array
		const desk = buildDesk( {
			name: 'Cyber_CommandDesk',
			scale: 1.24,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: cyberPropMats
		} );
		ctx.placeProp( propsGroup, desk, 0, 0, - 1.20, 0 );
		const deskH = desk.userData.bounds.height;

		const monCenter = buildMonitor( {
			name: 'Cyber_MonitorCenter',
			scale: 0.94,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: cyberPropMats
		} );
		ctx.placeProp( propsGroup, monCenter, 0, deskH, - 1.44, 0 );

		const monLeft = buildMonitor( {
			name: 'Cyber_MonitorLeft',
			scale: 0.90,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: cyberPropMats
		} );
		ctx.placeProp( propsGroup, monLeft, - 0.66, deskH, - 1.24, 0.38 );

		const monRight = buildMonitor( {
			name: 'Cyber_MonitorRight',
			scale: 0.90,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: cyberPropMats
		} );
		ctx.placeProp( propsGroup, monRight, 0.66, deskH, - 1.24, - 0.38 );

		// Operator chair behind command desk
		const chair = buildChair( {
			name: 'Cyber_OperatorChair',
			scale: 1.0,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: cyberPropMats
		} );
		ctx.placeProp( propsGroup, chair, 0, 0, - 2.08, 0 );

		// Side equipment pedestal + practical lamp
		const sidePed = _buildDisplayPlinth( ctx, {
			name: 'Cyber_EquipmentPedestal',
			width: 0.46,
			height: 0.66,
			depth: 0.46,
			color: 0x262c38,
			role: 'metal',
			trimColor: 0x1a1e26
		} );
		sidePed.position.set( 2.05, 0, - 1.55 );
		fixturesGroup.add( sidePed );

		const lamp = buildLamp( {
			name: 'Cyber_ConsoleLamp',
			scale: 0.92,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: cyberPropMats
		} );
		ctx.placeProp( propsGroup, lamp, 2.05, sidePed.userData.topY, - 1.55, Math.PI + 0.5 );

		// Twin tactical server rack towers flanking the north wall
		for ( const side of [ - 1, 1 ] ) {

			const rack = _buildDisplayPlinth( ctx, {
				name: `Cyber_ServerRack_${ side < 0 ? 'L' : 'R' }`,
				width: 0.68,
				height: 2.15,
				depth: 0.56,
				color: 0x232934,
				role: 'metal',
				trimColor: 0x151820
			} );
			rack.position.set( side * 2.55, 0, - halfD + 0.42 );

			const statusColor = side < 0 ? pal.accentA : pal.accentB;
			const statusMat = ctx.getMaterial( 'neon', `rackLed_${ statusColor }`, {
				color: statusColor,
				emissive: statusColor,
				emissiveIntensity: 4.0,
				roughness: 0.18,
				metalness: 0.0
			} );

			for ( let s = 0; s < 4; s ++ ) {

				const strip = ctx.makeMesh( new BoxGeometry( 0.46, 0.025, 0.02 ), statusMat, `${ rack.name }_Status_${ s }`, 'neon', false, false );
				strip.position.set( 0, 0.48 + s * 0.42, 0.285 );
				rack.add( strip );

			}

			fixturesGroup.add( rack );

		}

		// Industrial equipment crates (stacked left pair + single right crate)
		const crateL1 = buildCrate( {
			name: 'Cyber_CrateLeftBase',
			scale: 0.62,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: cyberPropMats
		} );
		ctx.placeProp( propsGroup, crateL1, - 2.95, 0, - 1.35, 0.18 );
		const crateH = crateL1.userData.bounds.height;

		const crateL2 = buildCrate( {
			name: 'Cyber_CrateLeftTop',
			scale: 0.58,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: cyberPropMats
		} );
		ctx.placeProp( propsGroup, crateL2, - 2.93, crateH, - 1.34, - 0.22 );

		const crateR = buildCrate( {
			name: 'Cyber_CrateRight',
			scale: 0.64,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: cyberPropMats
		} );
		ctx.placeProp( propsGroup, crateR, 2.85, 0, 0.75, - 0.28 );

		// Glowing neon wall bars (cyan overhead + vertical magenta accents + side rails)
		const neonTop = _buildNeonBar( ctx, {
			name: 'Cyber_NeonNorthHeader',
			length: 4.1,
			thickness: 0.05,
			color: pal.accentA,
			intensity: 4.8,
			role: 'neon'
		} );
		neonTop.position.set( 0, 2.65, - halfD + 0.04 );
		fixturesGroup.add( neonTop );

		for ( const side of [ - 1, 1 ] ) {

			const vertBar = _buildNeonBar( ctx, {
				name: `Cyber_NeonNorthVert_${ side < 0 ? 'L' : 'R' }`,
				length: 1.75,
				thickness: 0.045,
				vertical: true,
				color: pal.accentB,
				intensity: 4.5,
				role: 'neon'
			} );
			vertBar.position.set( side * 1.65, 1.48, - halfD + 0.04 );
			fixturesGroup.add( vertBar );

		}

		const westBar = _buildNeonBar( ctx, {
			name: 'Cyber_NeonWestRail',
			length: 2.6,
			thickness: 0.045,
			color: pal.accentA,
			intensity: 4.2,
			role: 'neon'
		} );
		westBar.position.set( - halfW + 0.04, 2.75, - 0.40 );
		westBar.rotation.y = Math.PI * 0.5;
		fixturesGroup.add( westBar );

		const eastBar = _buildNeonBar( ctx, {
			name: 'Cyber_NeonEastRail',
			length: 2.2,
			thickness: 0.045,
			color: pal.accentB,
			intensity: 4.2,
			role: 'neon'
		} );
		eastBar.position.set( halfW - 0.04, 2.75, 0.85 );
		eastBar.rotation.y = - Math.PI * 0.5;
		fixturesGroup.add( eastBar );

	} else if ( presetKey === 'GALLERY_ATELIER' ) {

		const propMats = ctx.buildPropMaterialMap();

		// 3 Sculpted museum display plinths with fine-art sculptures
		const heroPlinth = _buildDisplayPlinth( ctx, {
			name: 'Gallery_HeroPlinth',
			width: 0.72,
			height: 1.05,
			depth: 0.72,
			color: 0xebe8e1,
			role: 'concrete',
			trimColor: 0x5c5852
		} );
		heroPlinth.position.set( 0, 0, - 1.85 );
		fixturesGroup.add( heroPlinth );

		const brassSculptMat = ctx.getMaterial( 'metal', 'galleryBrassSculpture', {
			color: pal.accentA,
			roughness: 0.22,
			metalness: 0.92
		} );
		const heroSculpture = ctx.makeMesh( new TorusKnotGeometry( 0.16, 0.048, 64, 12 ), brassSculptMat, 'Gallery_HeroBrassSculpture', 'metal' );
		heroSculpture.position.set( 0, heroPlinth.userData.topY + 0.29, - 1.85 );
		fixturesGroup.add( heroSculpture );

		const leftPlinth = _buildDisplayPlinth( ctx, {
			name: 'Gallery_LeftPlinth',
			width: 0.60,
			height: 0.90,
			depth: 0.60,
			color: 0xe6e2da,
			role: 'concrete',
			trimColor: 0x5c5852
		} );
		leftPlinth.position.set( - 2.25, 0, - 1.20 );
		fixturesGroup.add( leftPlinth );

		const crystalMat = ctx.getMaterial( 'glass', 'galleryCrystalMonolith', {
			color: 0xc2e6f5,
			roughness: 0.08,
			metalness: 0.06,
			transparent: true,
			opacity: 0.65
		} );
		const crystalSculpt = ctx.makeMesh( new OctahedronGeometry( 0.20, 0 ), crystalMat, 'Gallery_CrystalSculpture', 'glass' );
		crystalSculpt.scale.set( 0.85, 1.35, 0.85 );
		crystalSculpt.position.set( - 2.25, leftPlinth.userData.topY + 0.27, - 1.20 );
		fixturesGroup.add( crystalSculpt );

		const rightPlinth = _buildDisplayPlinth( ctx, {
			name: 'Gallery_RightPlinth',
			width: 0.60,
			height: 0.90,
			depth: 0.60,
			color: 0xe6e2da,
			role: 'concrete',
			trimColor: 0x5c5852
		} );
		rightPlinth.position.set( 2.25, 0, - 1.20 );
		fixturesGroup.add( rightPlinth );

		const stoneMat = ctx.getMaterial( 'concrete', 'galleryStoneForm', { color: 0xb9b1a5, roughness: 0.62, metalness: 0.0 } );
		const stoneFormA = ctx.makeMesh( new BoxGeometry( 0.30, 0.16, 0.22 ), stoneMat, 'Gallery_StoneFormLower', 'concrete' );
		stoneFormA.position.set( 2.25, rightPlinth.userData.topY + 0.08, - 1.20 );
		fixturesGroup.add( stoneFormA );

		const stoneFormB = ctx.makeMesh( new BoxGeometry( 0.18, 0.28, 0.18 ), stoneMat, 'Gallery_StoneFormUpper', 'concrete' );
		stoneFormB.position.set( 2.29, rightPlinth.userData.topY + 0.30, - 1.20 );
		stoneFormB.rotation.y = 0.42;
		fixturesGroup.add( stoneFormB );

		// Minimalist gallery viewing bench in left foreground
		const bench = _buildStudioTable( ctx, {
			name: 'Gallery_ViewingBench',
			width: 1.55,
			height: 0.45,
			depth: 0.46,
			woodColor: 0xb8966e,
			metalColor: 0x2c2f34
		} );
		bench.position.set( - 2.65, 0, 1.55 );
		bench.rotation.y = 0.35;
		fixturesGroup.add( bench );

		// Curated botanical greenery
		const plantNW = buildPlantPot( {
			name: 'Gallery_PlantNW',
			scale: 1.45,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, plantNW, - 3.45, 0, - 2.75, 0.3 );

		const plantNE = buildPlantPot( {
			name: 'Gallery_PlantNE',
			scale: 1.35,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, plantNE, 3.45, 0, - 2.75, - 0.5 );

		const plantSE = buildPlantPot( {
			name: 'Gallery_PlantSE',
			scale: 1.05,
			seed: ctx.nextSeed(),
			castShadow: ctx.castShadow,
			receiveShadow: ctx.receiveShadow,
			materials: propMats
		} );
		ctx.placeProp( propsGroup, plantSE, 3.35, 0, 1.45, 0.9 );

		// Large museum framed artworks + picture lights along north wall
		const frameX = [ - 2.40, 0.0, 2.40 ];
		const galleryColors = [ pal.accentB, pal.accentC, pal.accentA ];

		for ( let i = 0; i < frameX.length; i ++ ) {

			const frame = _buildFramedArt( ctx, {
				name: `Gallery_MuseumFrame_${ i }`,
				width: 1.38,
				height: 1.52,
				frameColor: 0x2d2a26,
				frameRole: 'metal',
				bgColor: 0xf7f5f0,
				accentColors: galleryColors,
				pattern: i
			} );
			frame.position.set( frameX[ i ], 2.10, - halfD + 0.03 );
			fixturesGroup.add( frame );

			const picLight = _buildNeonBar( ctx, {
				name: `Gallery_PictureLight_${ i }`,
				length: 0.72,
				thickness: 0.028,
				color: 0xfff0d4,
				intensity: 2.8,
				role: 'emissive'
			} );
			picLight.position.set( frameX[ i ], 2.98, - halfD + 0.10 );
			fixturesGroup.add( picLight );

		}

		// Architectural ceiling track lighting rails & spotlight cans
		const trackGroup = new Group();
		trackGroup.name = 'Gallery_TrackLighting';
		trackGroup.userData.isCeilingMounted = true;

		const trackMat = ctx.getMaterial( 'metal', 'galleryTrackRail', { color: 0x22252a, roughness: 0.36, metalness: 0.85 } );
		const lensMat = ctx.getMaterial( 'emissive', 'galleryTrackLens', {
			color: 0xfff8ea,
			emissive: 0xffe8c2,
			emissiveIntensity: 3.5,
			roughness: 0.14,
			metalness: 0.0
		} );

		const trackZs = [ - 1.75, 0.25 ];

		for ( let t = 0; t < trackZs.length; t ++ ) {

			const tz = trackZs[ t ];
			const rail = ctx.makeMesh( new BoxGeometry( 5.6, 0.045, 0.055 ), trackMat, `Gallery_TrackRail_${ t }`, 'metal', false, false );
			rail.position.set( 0, ceilingY - 0.16, tz );
			trackGroup.add( rail );

			for ( let c = - 2; c <= 2; c ++ ) {

				const cx = c * 1.15;
				const can = ctx.makeMesh( new CylinderGeometry( 0.046, 0.052, 0.14, 14 ), trackMat, `Gallery_TrackCan_${ t }_${ c + 2 }`, 'metal', false, false );
				can.position.set( cx, ceilingY - 0.25, tz );
				can.rotation.x = 0.28;
				trackGroup.add( can );

				const lens = ctx.makeMesh( new CylinderGeometry( 0.036, 0.036, 0.012, 12 ), lensMat, `Gallery_TrackLens_${ t }_${ c + 2 }`, 'emissive', false, false );
				lens.position.set( cx, ceilingY - 0.315, tz - 0.02 );
				lens.rotation.x = 0.28;
				trackGroup.add( lens );

			}

		}

		fixturesGroup.add( trackGroup );

	}

}

/**
 * Instantiates cloned runtime `actorSpots` and `cameraAnchors` plus empty scene graph
 * stage markers so downstream tools can query spots either from the returned descriptor
 * or via `set.root.getObjectByName( 'actor_host' )`.
 *
 * @private
 * @param {Object} preset - Frozen preset configuration.
 * @param {Group} markersGroup - Stage marker subgroup inside `root`.
 * @return {{ actorSpots: Object, cameraAnchors: Object }} Runtime stage marker descriptors.
 */
function _buildStageMarkers( preset, markersGroup ) {

	const actorSpots = {};
	const actorKeys = Object.keys( preset.actorSpots );

	for ( let i = 0; i < actorKeys.length; i ++ ) {

		const key = actorKeys[ i ];
		const spec = preset.actorSpots[ key ];
		const pos = new Vector3( spec.position[ 0 ], spec.position[ 1 ], spec.position[ 2 ] );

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
	const camKeys = Object.keys( preset.cameraAnchors );

	for ( let i = 0; i < camKeys.length; i ++ ) {

		const key = camKeys[ i ];
		const spec = preset.cameraAnchors[ key ];
		const pos = new Vector3( spec.position[ 0 ], spec.position[ 1 ], spec.position[ 2 ] );
		const target = new Vector3( spec.target[ 0 ], spec.target[ 1 ], spec.target[ 2 ] );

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
 * Builds a complete, art-directed, grounded (`y = 0`) furnished interior studio set
 * combining an architectural room ({@link ArchitecturalKit}), curated procedural props
 * ({@link StudioPropKit}), practical wall art & accent fixtures, optional {@link StudioLightRig},
 * collision-free named `actorSpots`, and cinema-ready `cameraAnchors`.
 *
 * Every mesh in `root` is tagged with a clean `userData.role` so calling
 * `applyStudioMaterialsByRole( set.root, ... )` upgrades all surfaces to procedural
 * WebGPU PBR in a single line.
 *
 * @param {string} [presetName='EXPLAINER_DESK_STUDIO'] - Preset key from {@link STUDIO_SET_PRESETS}.
 * @param {Object} [options={}] - Set assembly configuration.
 * @param {number|string} [options.seed=42] - Deterministic seed for seeded props (books, foliage, variations).
 * @param {boolean} [options.includeLightRig=true] - Attach a mood-tuned {@link StudioLightRig}.
 * @param {?Function} [options.materialResolver=null] - Optional `( role: string ) => Material` callback overriding surface roles on WebGL or WebGPU.
 * @param {boolean} [options.castShadow=true] - Shadow caster flag for solid geometry.
 * @param {boolean} [options.receiveShadow=true] - Shadow receiver flag for solid geometry.
 * @param {string} [options.name] - Optional root group name override.
 * @return {{
 *   preset: string,
 *   presetConfig: Object,
 *   root: Group,
 *   room: Group,
 *   propsGroup: Group,
 *   fixturesGroup: Group,
 *   markersGroup: Group,
 *   props: Array<Group>,
 *   actorSpots: { host: Object, guest: Object, center: Object, hero: Object },
 *   cameraAnchors: { wide: Object, medium: Object, closeUp: Object, sideAngle: Object },
 *   lightRig: ?StudioLightRig,
 *   dispose: Function
 * }} Assembled furnished studio set handle with `dispose()`.
 */
export function buildFurnishedStudio( presetName = 'EXPLAINER_DESK_STUDIO', options = {} ) {

	const canonicalKey = _resolvePresetKey( presetName );
	const preset = STUDIO_SET_PRESETS[ canonicalKey ];
	const opts = options || {};
	const includeLightRig = opts.includeLightRig !== undefined ? Boolean( opts.includeLightRig ) : true;

	const ctx = _createDecoratorContext( opts );

	const root = new Group();
	root.name = opts.name || `FurnishedStudio_${ canonicalKey }`;
	root.userData.studioPreset = canonicalKey;
	root.userData.seed = ctx.seed;

	// Build architectural shell with curated preset palette or caller materialResolver
	const roomMaterials = {};

	for ( let i = 0; i < _ROOM_ROLES.length; i ++ ) {

		const role = _ROOM_ROLES[ i ];
		roomMaterials[ role ] = ctx.getMaterial( role, `${ canonicalKey }_${ role }`, preset.palette[ role ] );

	}

	const room = buildRoom( {
		name: `${ canonicalKey }_Room`,
		width: preset.room.width,
		depth: preset.room.depth,
		height: preset.room.height,
		wallThickness: preset.room.wallThickness,
		omitWalls: preset.room.omitWalls.slice(),
		ceiling: preset.room.ceiling,
		baseboard: preset.room.baseboard,
		crownMolding: preset.room.crownMolding,
		windows: preset.room.windows.map( ( w ) => ( { ...w } ) ),
		doors: preset.room.doors.map( ( d ) => ( { ...d } ) ),
		materials: roomMaterials,
		castShadow: ctx.castShadow,
		receiveShadow: ctx.receiveShadow
	} );

	// Track all architectural room geometries for clean dispose()
	room.traverse( ( obj ) => {

		if ( obj.isMesh && obj.geometry ) {

			ctx.ownedGeometries.add( obj.geometry );

		}

	} );

	root.add( room );

	const propsGroup = new Group();
	propsGroup.name = `${ canonicalKey }_Props`;
	root.add( propsGroup );

	const fixturesGroup = new Group();
	fixturesGroup.name = `${ canonicalKey }_Fixtures`;
	root.add( fixturesGroup );

	_dressPresetInterior( canonicalKey, preset, ctx, propsGroup, fixturesGroup );

	const markersGroup = new Group();
	markersGroup.name = `${ canonicalKey }_StageMarkers`;
	root.add( markersGroup );

	const { actorSpots, cameraAnchors } = _buildStageMarkers( preset, markersGroup );

	// Optional mood-tuned StudioLightRig
	let lightRig = null;

	if ( includeLightRig ) {

		const lCfg = preset.lighting;
		lightRig = new StudioLightRig( {
			preset: lCfg.preset,
			target: new Vector3( lCfg.target[ 0 ], lCfg.target[ 1 ], lCfg.target[ 2 ] ),
			subjectRadius: lCfg.subjectRadius,
			eyeCatchLight: true
		} );
		lightRig.name = `${ canonicalKey }_LightRig`;

		if ( lCfg.keyAzimuth !== undefined && lCfg.keyElevation !== undefined ) {

			lightRig.setKeyAzimuthElevation( lCfg.keyAzimuth, lCfg.keyElevation );

		}

		if ( lCfg.contrastRatio !== undefined ) {

			lightRig.setContrastRatio( lCfg.contrastRatio );

		}

		root.add( lightRig );

	}

	root.updateMatrixWorld( true );

	let disposed = false;

	/**
	 * Releases all owned geometries, owned fallback materials, child `StudioPropKit` props,
	 * and optional `StudioLightRig` without disposing external materials returned by `materialResolver`.
	 */
	function dispose() {

		if ( disposed ) return;
		disposed = true;

		for ( let i = 0; i < ctx.props.length; i ++ ) {

			const prop = ctx.props[ i ];
			if ( typeof prop.dispose === 'function' ) prop.dispose();

		}

		ctx.props.length = 0;

		if ( lightRig !== null ) {

			lightRig.dispose();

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
		room,
		propsGroup,
		fixturesGroup,
		markersGroup,
		props: ctx.props,
		actorSpots,
		cameraAnchors,
		lightRig,
		dispose
	};

}

export default {
	STUDIO_SET_PRESETS,
	buildFurnishedStudio
};
