/**
 * Declarative **JSON-to-Cinema Film Compiler** compiling a plain JSON movie blueprint
 * into a live Three.js / WebGPU scene graph, grounded interior or exterior set,
 * stylized character cast, extra procedural props, {@link DialogueChoreographer},
 * 180-degree-compliant {@link CameraBlockingRig}, {@link CineCamera}, and validated
 * {@link ShotManifest} in a single call.
 *
 * Pure-time deterministic: `evaluateFrame( frameIndex )` and `evaluateTime( time )`
 * resolve active shot cuts, position & focus the camera, drive speaker lip-sync,
 * facial expressions, smooth pose crossfades, listener gaze tracking, and dynamic
 * world elements (crowds, waving cloth, optional sky hooks) bit-for-bit reproducibly
 * across arbitrary timeline seeks.
 *
 * @module MovieBlueprint
 */

import {
	BoxGeometry,
	CatmullRomCurve3,
	Group,
	MathUtils,
	Mesh,
	MeshStandardMaterial,
	Scene,
	Vector3
} from 'three';

import {
	STUDIO_SET_PRESETS,
	buildFurnishedStudio
} from './InteriorDecorator.js';
import {
	EXTERIOR_WORLD_PRESETS,
	buildExteriorWorld
} from './ExteriorDecorator.js';
import {
	PROP_CATALOG,
	StudioPropKit
} from './StudioPropKit.js';
import {
	SDF_SCULPT_PRESETS,
	SDFSculptor,
	buildSDFPreset
} from './SDFSculptor.js';
import { PCGScatterVolume } from './PCGScatterVolume.js';
import {
	GOBO_PRESETS,
	GoboLightProjector
} from '../lights/GoboLightProjector.js';
import {
	CHARACTER_ARCHETYPES,
	buildStylizedCharacter
} from '../animation/StylizedCharacterBuilder.js';
import { DialogueChoreographer } from '../animation/DialogueChoreographer.js';
import {
	CineCamera,
	SENSOR_PRESETS
} from '../cine/CineCamera.js';
import {
	BLOCKING_SHOT_TYPES,
	CameraBlockingRig,
	compileDialogueManifest
} from '../cine/CameraBlocking.js';
import {
	LOOK_PRESETS,
	applyLookPreset
} from '../cine/LookPresets.js';
import {
	CINEMA_LENS_PROFILES,
	applyCinemaLens
} from '../cine/LensPresetLibrary.js';
import { FILM_LUT_PRESETS } from '../cine/CubeLUTLoader.js';
import {
	VALID_RENDERERS,
	resolveShotAtFrame,
	validateShotManifest
} from '../offline/ShotManifest.js';

/**
 * Default declarative MovieBlueprint JSON schema version (`1` for backward compatibility;
 * both `1` and `2` are accepted by {@link validateMovieBlueprint}).
 *
 * @constant
 * @type {number}
 */
export const BLUEPRINT_SCHEMA_VERSION = 1;

/**
 * Supported MovieBlueprint schema versions (`1` = classic, `2` = full v0.5 cinema extensions).
 *
 * @constant
 * @type {ReadonlyArray<number>}
 */
export const SUPPORTED_BLUEPRINT_SCHEMA_VERSIONS = Object.freeze( [ 1, 2 ] );

const _AGX_LOOK_KEYS = Object.freeze( [ 'BASE', 'PUNCHY', 'HIGH_CONTRAST', 'LOW_CONTRAST', 'GOLDEN', 'GREYSCALE' ] );

// Module-scoped scratch vectors for zero-allocation frame evaluation
const _vCamPos = /*@__PURE__*/ new Vector3();
const _vCamPosEnd = /*@__PURE__*/ new Vector3();
const _vCamTarget = /*@__PURE__*/ new Vector3();
const _vCamTargetEnd = /*@__PURE__*/ new Vector3();

const _AUTO_FACE_CHEAT_RAD = /*@__PURE__*/ MathUtils.degToRad( 32 );
const _PROP_ROLES = [ 'wood', 'metal', 'fabric', 'glass', 'emissive', 'foliage', 'plastic', 'concrete' ];

/**
 * Lookup map normalizing both short prop names (`'plantPot'`, `'desk'`, `'stylizedCar'`)
 * and full builder names (`'buildPlantPot'`) to canonical `{ propType, builderName }` pairs.
 *
 * @private
 */
const _PROP_LOOKUP = /*@__PURE__*/ ( () => {

	const map = Object.create( null );
	const shortNames = [];

	for ( let i = 0; i < PROP_CATALOG.length; i ++ ) {

		const builderName = PROP_CATALOG[ i ];
		const stripped = builderName.startsWith( 'build' ) ? builderName.slice( 5 ) : builderName;
		const propType = stripped.charAt( 0 ).toLowerCase() + stripped.slice( 1 );
		const entry = Object.freeze( { propType, builderName } );

		map[ propType.toLowerCase() ] = entry;
		map[ builderName.toLowerCase() ] = entry;
		shortNames.push( propType );

	}

	return Object.freeze( {
		map,
		shortNames: Object.freeze( shortNames )
	} );

} )();

/**
 * Returns `true` when `value` is a non-null, non-array plain object.
 *
 * @private
 * @param {any} value - Value to inspect.
 * @return {boolean} Whether `value` is a plain object.
 */
function _isPlainObject( value ) {

	return value !== null && typeof value === 'object' && ! Array.isArray( value );

}

/**
 * Deep-clones plain JSON-compatible values.
 *
 * @private
 * @param {any} value - Source value.
 * @return {any} Cloned JSON structure.
 */
function _cloneJson( value ) {

	if ( value === null || typeof value !== 'object' ) return value;

	if ( Array.isArray( value ) ) {

		return value.map( ( item ) => _cloneJson( item ) );

	}

	const out = {};
	const keys = Object.keys( value );

	for ( let i = 0; i < keys.length; i ++ ) {

		const key = keys[ i ];
		out[ key ] = _cloneJson( value[ key ] );

	}

	return out;

}

/**
 * Validates and normalizes a 3D coordinate triple (`[ x, y, z ]` or `{ x, y, z }`).
 *
 * @private
 * @param {any} raw - Candidate vector value.
 * @param {string} label - Diagnostic label.
 * @param {Array<string>} errors - Error accumulator.
 * @return {?Array<number>} Normalized `[ x, y, z ]` array or `null`.
 */
function _parseVec3( raw, label, errors ) {

	if ( raw === undefined || raw === null ) return null;

	let x;
	let y;
	let z;

	if ( Array.isArray( raw ) && raw.length === 3 ) {

		x = raw[ 0 ];
		y = raw[ 1 ];
		z = raw[ 2 ];

	} else if ( _isPlainObject( raw ) && typeof raw.x === 'number' && typeof raw.y === 'number' && typeof raw.z === 'number' ) {

		x = raw.x;
		y = raw.y;
		z = raw.z;

	} else {

		errors.push( `${ label } must be a 3-element numeric array [ x, y, z ] or { x, y, z } object.` );
		return null;

	}

	if ( ! Number.isFinite( x ) || ! Number.isFinite( y ) || ! Number.isFinite( z ) ) {

		errors.push( `${ label } coordinates must all be finite numbers.` );
		return null;

	}

	return [ x, y, z ];

}

/**
 * Finds a matching key in `obj` case-insensitively.
 *
 * @private
 * @param {?Object} obj - Target dictionary.
 * @param {string} key - Candidate key.
 * @return {?string} Canonical key in `obj` or `null`.
 */
function _findKeyCaseInsensitive( obj, key ) {

	if ( ! obj || typeof key !== 'string' ) return null;
	const trimmed = key.trim();
	if ( trimmed.length === 0 ) return null;
	if ( Object.prototype.hasOwnProperty.call( obj, trimmed ) ) return trimmed;

	const lower = trimmed.toLowerCase();
	const keys = Object.keys( obj );

	for ( let i = 0; i < keys.length; i ++ ) {

		if ( keys[ i ].toLowerCase() === lower ) return keys[ i ];

	}

	return null;

}

/**
 * Resolves a prop catalog name (`'plantPot'`, `'buildPlantPot'`, `'desk'`, etc.).
 *
 * @private
 * @param {string} typeName - Requested prop type name.
 * @return {?{ propType: string, builderName: string }} Catalog entry or `null`.
 */
function _resolvePropCatalogEntry( typeName ) {

	if ( typeof typeName !== 'string' || typeName.trim().length === 0 ) return null;
	const clean = typeName.trim().replace( /[\s_-]+/g, '' ).toLowerCase();
	return _PROP_LOOKUP.map[ clean ] || null;

}

/**
 * Validates and normalizes a declarative MovieBlueprint JSON document.
 *
 * Checks schema version, required fields (`title`, `set`), interior/exterior set preset
 * membership, cast archetypes and unique IDs, `StudioPropKit` prop catalog names,
 * look/lens/LUT preset keys, blocking parameters, showcase shots, and dialogue timing
 * & actor references.
 *
 * @param {Object} json - Raw MovieBlueprint JSON object.
 * @return {{ valid: boolean, errors: Array<string>, warnings: Array<string>, normalized: ?Object }} Validation result.
 */
export function validateMovieBlueprint( json ) {

	const errors = [];
	const warnings = [];

	if ( ! _isPlainObject( json ) ) {

		errors.push( 'Blueprint must be a plain object.' );
		return { valid: false, errors, warnings, normalized: null };

	}

	// 1. schemaVersion (supports v1 classic and v2 full cinema extensions)
	let schemaVersion = BLUEPRINT_SCHEMA_VERSION;

	if ( json.schemaVersion !== undefined && json.schemaVersion !== null ) {

		if ( ! Number.isInteger( json.schemaVersion ) || SUPPORTED_BLUEPRINT_SCHEMA_VERSIONS.indexOf( json.schemaVersion ) === - 1 ) {

			errors.push( `Blueprint "schemaVersion" must be one of ${ SUPPORTED_BLUEPRINT_SCHEMA_VERSIONS.join( ', ' ) } (received ${ json.schemaVersion }).` );

		} else {

			schemaVersion = json.schemaVersion;

		}

	}

	// 2. title (required)
	let title = '';

	if ( typeof json.title !== 'string' || json.title.trim().length === 0 ) {

		errors.push( 'Blueprint "title" is required and must be a non-empty string.' );

	} else {

		title = json.title.trim();

	}

	// 3. fps, width, height, renderer
	let fps = 30;

	if ( json.fps !== undefined && json.fps !== null ) {

		if ( typeof json.fps !== 'number' || ! Number.isFinite( json.fps ) || json.fps <= 0 ) {

			errors.push( `Blueprint "fps" must be a positive finite number (received ${ json.fps }).` );

		} else {

			fps = json.fps;

		}

	}

	let width = 1280;

	if ( json.width !== undefined && json.width !== null ) {

		if ( ! Number.isInteger( json.width ) || json.width <= 0 ) {

			errors.push( `Blueprint "width" must be a positive integer (received ${ json.width }).` );

		} else {

			width = json.width;
			if ( width % 2 !== 0 ) warnings.push( `Blueprint "width" (${ width }) is odd; H.264 encoding prefers even dimensions.` );

		}

	}

	let height = 720;

	if ( json.height !== undefined && json.height !== null ) {

		if ( ! Number.isInteger( json.height ) || json.height <= 0 ) {

			errors.push( `Blueprint "height" must be a positive integer (received ${ json.height }).` );

		} else {

			height = json.height;
			if ( height % 2 !== 0 ) warnings.push( `Blueprint "height" (${ height }) is odd; H.264 encoding prefers even dimensions.` );

		}

	}

	let renderer = 'webgpu';

	if ( json.renderer !== undefined && json.renderer !== null ) {

		if ( typeof json.renderer !== 'string' ) {

			errors.push( `Blueprint "renderer" must be one of ${ VALID_RENDERERS.join( ', ' ) }.` );

		} else {

			const lower = json.renderer.trim().toLowerCase();

			if ( VALID_RENDERERS.indexOf( lower ) === - 1 ) {

				errors.push( `Blueprint "renderer" must be one of ${ VALID_RENDERERS.join( ', ' ) } (received "${ json.renderer }").` );

			} else {

				renderer = lower;

			}

		}

	}

	// 4. Optional look, lens, lut presets
	let look = null;

	if ( json.look !== undefined && json.look !== null ) {

		if ( typeof json.look !== 'string' || json.look.trim().length === 0 ) {

			errors.push( 'Blueprint "look" must be a non-empty preset name string when provided.' );

		} else {

			const key = json.look.trim().toUpperCase();

			if ( ! LOOK_PRESETS[ key ] ) {

				errors.push( `Blueprint "look" unknown preset "${ json.look }". Available presets: ${ Object.keys( LOOK_PRESETS ).join( ', ' ) }.` );

			} else {

				look = key;

			}

		}

	}

	let lens = null;

	if ( json.lens !== undefined && json.lens !== null ) {

		if ( typeof json.lens !== 'string' || json.lens.trim().length === 0 ) {

			errors.push( 'Blueprint "lens" must be a non-empty preset name string when provided.' );

		} else {

			const key = json.lens.trim().toUpperCase();

			if ( ! CINEMA_LENS_PROFILES[ key ] ) {

				errors.push( `Blueprint "lens" unknown profile "${ json.lens }". Available lenses: ${ Object.keys( CINEMA_LENS_PROFILES ).join( ', ' ) }.` );

			} else {

				lens = key;

			}

		}

	}

	let lut = null;

	if ( json.lut !== undefined && json.lut !== null ) {

		if ( typeof json.lut !== 'string' || json.lut.trim().length === 0 ) {

			errors.push( 'Blueprint "lut" must be a non-empty film LUT preset name when provided.' );

		} else {

			const key = json.lut.trim().toUpperCase();

			if ( ! FILM_LUT_PRESETS[ key ] ) {

				errors.push( `Blueprint "lut" unknown preset "${ json.lut }". Available LUTs: ${ Object.keys( FILM_LUT_PRESETS ).join( ', ' ) }.` );

			} else {

				lut = key;

			}

		}

	}

	// Optional fallback showcase duration in seconds
	let requestedDuration = null;

	if ( json.duration !== undefined && json.duration !== null ) {

		if ( typeof json.duration !== 'number' || ! Number.isFinite( json.duration ) || json.duration <= 0 ) {

			errors.push( `Blueprint "duration" must be a positive finite number (received ${ json.duration }).` );

		} else {

			requestedDuration = json.duration;

		}

	}

	// 5. Required set definition
	let normalizedSet = null;
	let setPresetConfig = null;

	if ( ! _isPlainObject( json.set ) ) {

		errors.push( 'Blueprint "set" is required and must be an object { type: "interior" | "exterior", preset: string }.' );

	} else {

		const rawType = typeof json.set.type === 'string' ? json.set.type.trim().toLowerCase() : '';
		const rawPreset = typeof json.set.preset === 'string' ? json.set.preset.trim().toUpperCase() : '';

		if ( rawType !== 'interior' && rawType !== 'exterior' ) {

			errors.push( `Blueprint "set.type" must be "interior" or "exterior" (received "${ json.set.type }").` );

		} else if ( rawPreset.length === 0 ) {

			errors.push( 'Blueprint "set.preset" is required and must be a non-empty string.' );

		} else if ( rawType === 'interior' ) {

			if ( ! STUDIO_SET_PRESETS[ rawPreset ] ) {

				errors.push( `Blueprint "set.preset" unknown interior preset "${ json.set.preset }". Available presets: ${ Object.keys( STUDIO_SET_PRESETS ).join( ', ' ) }.` );

			} else {

				setPresetConfig = STUDIO_SET_PRESETS[ rawPreset ];
				normalizedSet = {
					type: 'interior',
					preset: rawPreset,
					seed: json.set.seed !== undefined ? json.set.seed : 42,
					includeLightRig: json.set.includeLightRig !== undefined ? Boolean( json.set.includeLightRig ) : true
				};

			}

		} else {

			if ( ! EXTERIOR_WORLD_PRESETS[ rawPreset ] ) {

				errors.push( `Blueprint "set.preset" unknown exterior preset "${ json.set.preset }". Available presets: ${ Object.keys( EXTERIOR_WORLD_PRESETS ).join( ', ' ) }.` );

			} else {

				setPresetConfig = EXTERIOR_WORLD_PRESETS[ rawPreset ];
				normalizedSet = {
					type: 'exterior',
					preset: rawPreset,
					seed: json.set.seed !== undefined ? json.set.seed : 42,
					includeCrowd: json.set.includeCrowd !== undefined ? Boolean( json.set.includeCrowd ) : true,
					includeLights: json.set.includeLights !== undefined ? Boolean( json.set.includeLights ) : true,
					crowdCount: json.set.crowdCount !== undefined ? json.set.crowdCount : undefined
				};

			}

		}

	}

	// 6. Cast array validation
	const normalizedCast = [];
	const castIds = new Set();

	if ( json.cast !== undefined && json.cast !== null ) {

		if ( ! Array.isArray( json.cast ) ) {

			errors.push( 'Blueprint "cast" must be an array when provided.' );

		} else {

			for ( let i = 0; i < json.cast.length; i ++ ) {

				const entry = json.cast[ i ];
				const label = `cast[${ i }]`;

				if ( ! _isPlainObject( entry ) ) {

					errors.push( `${ label } must be an object.` );
					continue;

				}

				let id = '';

				if ( typeof entry.id !== 'string' || entry.id.trim().length === 0 ) {

					errors.push( `${ label }.id is required and must be a non-empty string.` );

				} else {

					id = entry.id.trim();

					if ( castIds.has( id ) ) {

						errors.push( `${ label }.id "${ id }" is duplicated in cast.` );

					} else {

						castIds.add( id );

					}

				}

				let archetype = 'EXPLAINER_HOST';

				if ( entry.archetype !== undefined && entry.archetype !== null ) {

					if ( typeof entry.archetype !== 'string' || entry.archetype.trim().length === 0 ) {

						errors.push( `${ label }.archetype must be a non-empty string.` );

					} else {

						const archKey = entry.archetype.trim().toUpperCase();

						if ( ! CHARACTER_ARCHETYPES[ archKey ] ) {

							errors.push( `${ label }.archetype unknown archetype "${ entry.archetype }". Available archetypes: ${ Object.keys( CHARACTER_ARCHETYPES ).join( ', ' ) }.` );

						} else {

							archetype = archKey;

						}

					}

				}

				let heightVal = undefined;

				if ( entry.height !== undefined && entry.height !== null ) {

					if ( typeof entry.height !== 'number' || ! Number.isFinite( entry.height ) || entry.height <= 0 ) {

						errors.push( `${ label }.height must be a positive finite number.` );

					} else {

						heightVal = entry.height;

					}

				}

				const position = entry.position !== undefined ? _parseVec3( entry.position, `${ label }.position`, errors ) : null;

				let spot = null;

				if ( entry.spot !== undefined && entry.spot !== null ) {

					if ( typeof entry.spot !== 'string' || entry.spot.trim().length === 0 ) {

						errors.push( `${ label }.spot must be a non-empty string when provided.` );

					} else if ( setPresetConfig && setPresetConfig.actorSpots ) {

						const matchedSpot = _findKeyCaseInsensitive( setPresetConfig.actorSpots, entry.spot );

						if ( matchedSpot ) {

							spot = matchedSpot;

						} else if ( position !== null ) {

							warnings.push( `${ label }.spot "${ entry.spot }" not found on set "${ normalizedSet.preset }"; falling back to explicit position.` );

						} else {

							errors.push( `${ label }.spot "${ entry.spot }" not found on set "${ normalizedSet.preset }". Available spots: ${ Object.keys( setPresetConfig.actorSpots ).join( ', ' ) }.` );

						}

					} else {

						spot = entry.spot.trim();

					}

				}

				let rotationY = undefined;

				if ( entry.rotationY !== undefined && entry.rotationY !== null ) {

					if ( typeof entry.rotationY !== 'number' || ! Number.isFinite( entry.rotationY ) ) {

						errors.push( `${ label }.rotationY must be a finite number.` );

					} else {

						rotationY = entry.rotationY;

					}

				}

				let colors = {};

				if ( entry.colors !== undefined && entry.colors !== null ) {

					if ( ! _isPlainObject( entry.colors ) ) {

						errors.push( `${ label }.colors must be a plain object when provided.` );

					} else {

						colors = _cloneJson( entry.colors );

					}

				}

				normalizedCast.push( {
					id,
					archetype,
					spot,
					position,
					rotationY,
					height: heightVal,
					colors,
					addScarf: entry.addScarf !== undefined ? Boolean( entry.addScarf ) : true,
					basePose: typeof entry.basePose === 'string' ? entry.basePose : 'IDLE_RELAXED',
					autoFace: entry.autoFace !== undefined ? Boolean( entry.autoFace ) : undefined,
					groundToTerrain: entry.groundToTerrain !== undefined ? Boolean( entry.groundToTerrain ) : undefined
				} );

			}

		}

	}

	// 7. Props array validation against StudioPropKit PROP_CATALOG
	const normalizedProps = [];

	if ( json.props !== undefined && json.props !== null ) {

		if ( ! Array.isArray( json.props ) ) {

			errors.push( 'Blueprint "props" must be an array when provided.' );

		} else {

			for ( let i = 0; i < json.props.length; i ++ ) {

				const prop = json.props[ i ];
				const label = `props[${ i }]`;

				if ( ! _isPlainObject( prop ) ) {

					errors.push( `${ label } must be an object.` );
					continue;

				}

				const catalogEntry = _resolvePropCatalogEntry( prop.type );

				if ( ! catalogEntry ) {

					errors.push( `${ label }.type "${ prop.type }" is not in StudioPropKit catalog. Available types: ${ _PROP_LOOKUP.shortNames.join( ', ' ) }.` );
					continue;

				}

				const position = prop.position !== undefined ? _parseVec3( prop.position, `${ label }.position`, errors ) : [ 0, 0, 0 ];
				let rotationY = 0;

				if ( prop.rotationY !== undefined && prop.rotationY !== null ) {

					if ( typeof prop.rotationY !== 'number' || ! Number.isFinite( prop.rotationY ) ) {

						errors.push( `${ label }.rotationY must be a finite number.` );

					} else {

						rotationY = prop.rotationY;

					}

				}

				let scale = 1.0;

				if ( prop.scale !== undefined && prop.scale !== null ) {

					if ( typeof prop.scale !== 'number' || ! Number.isFinite( prop.scale ) || prop.scale <= 0 ) {

						errors.push( `${ label }.scale must be a positive finite number.` );

					} else {

						scale = prop.scale;

					}

				}

				normalizedProps.push( {
					type: catalogEntry.propType,
					builderName: catalogEntry.builderName,
					name: typeof prop.name === 'string' && prop.name.trim().length > 0 ? prop.name.trim() : `BlueprintProp_${ i }_${ catalogEntry.propType }`,
					position: position || [ 0, 0, 0 ],
					rotationY,
					scale,
					seed: prop.seed !== undefined ? prop.seed : ( ( normalizedSet ? normalizedSet.seed : 42 ) + i + 1 ),
					groundToTerrain: prop.groundToTerrain !== undefined ? Boolean( prop.groundToTerrain ) : undefined
				} );

			}

		}

	}

	// 8. Blocking configuration
	const rawBlocking = _isPlainObject( json.blocking ) ? json.blocking : {};

	if ( json.blocking !== undefined && json.blocking !== null && ! _isPlainObject( json.blocking ) ) {

		errors.push( 'Blueprint "blocking" must be a plain object when provided.' );

	}

	let lineSide = 1;

	if ( rawBlocking.lineSide !== undefined && rawBlocking.lineSide !== null ) {

		if ( typeof rawBlocking.lineSide !== 'number' || ! Number.isFinite( rawBlocking.lineSide ) || rawBlocking.lineSide === 0 ) {

			errors.push( `Blueprint "blocking.lineSide" must be +1 or -1 (received ${ rawBlocking.lineSide }).` );

		} else {

			lineSide = rawBlocking.lineSide < 0 ? - 1 : 1;

		}

	}

	let eyeHeightRatio = 0.88;

	if ( rawBlocking.eyeHeightRatio !== undefined && rawBlocking.eyeHeightRatio !== null ) {

		if ( typeof rawBlocking.eyeHeightRatio !== 'number' || ! Number.isFinite( rawBlocking.eyeHeightRatio ) || rawBlocking.eyeHeightRatio <= 0 || rawBlocking.eyeHeightRatio > 1.2 ) {

			errors.push( `Blueprint "blocking.eyeHeightRatio" must be in (0, 1.2] (received ${ rawBlocking.eyeHeightRatio }).` );

		} else {

			eyeHeightRatio = rawBlocking.eyeHeightRatio;

		}

	}

	let defaultSensor = null;

	if ( rawBlocking.defaultSensor !== undefined && rawBlocking.defaultSensor !== null ) {

		const sKey = typeof rawBlocking.defaultSensor === 'string' ? rawBlocking.defaultSensor.trim().toUpperCase() : '';

		if ( ! SENSOR_PRESETS[ sKey ] ) {

			errors.push( `Blueprint "blocking.defaultSensor" unknown preset "${ rawBlocking.defaultSensor }". Available presets: ${ Object.keys( SENSOR_PRESETS ).join( ', ' ) }.` );

		} else {

			defaultSensor = sKey;

		}

	}

	const autoFace = json.autoFace !== undefined
		? Boolean( json.autoFace )
		: ( rawBlocking.autoFace !== undefined ? Boolean( rawBlocking.autoFace ) : true );

	let blockingActors = null;

	if ( rawBlocking.actors !== undefined && rawBlocking.actors !== null ) {

		if ( ! Array.isArray( rawBlocking.actors ) || rawBlocking.actors.length !== 2 ) {

			errors.push( 'Blueprint "blocking.actors" must be a 2-element array [ actorAId, actorBId ].' );

		} else {

			const aId = String( rawBlocking.actors[ 0 ] ).trim();
			const bId = String( rawBlocking.actors[ 1 ] ).trim();

			if ( ! castIds.has( aId ) || ! castIds.has( bId ) || aId === bId ) {

				errors.push( `Blueprint "blocking.actors" must reference two distinct cast ids (received [${ aId }, ${ bId }]).` );

			} else {

				blockingActors = [ aId, bId ];

			}

		}

	}

	// 9. Dialogue array validation (speaker refs, timing, shot refs, emotions, looks)
	const normalizedDialogue = [];
	const seenBeatIds = new Set();
	let prevEnd = 0;

	if ( json.dialogue !== undefined && json.dialogue !== null ) {

		if ( ! Array.isArray( json.dialogue ) ) {

			errors.push( 'Blueprint "dialogue" must be an array when provided.' );

		} else {

			for ( let i = 0; i < json.dialogue.length; i ++ ) {

				const beat = json.dialogue[ i ];
				const label = `dialogue[${ i }]`;

				if ( ! _isPlainObject( beat ) ) {

					errors.push( `${ label } must be an object.` );
					continue;

				}

				let beatId = `s${ String( i + 1 ).padStart( 2, '0' ) }`;

				if ( beat.id !== undefined && beat.id !== null ) {

					if ( typeof beat.id !== 'string' || beat.id.trim().length === 0 ) {

						errors.push( `${ label }.id must be a non-empty string when provided.` );

					} else {

						beatId = beat.id.trim();

						if ( seenBeatIds.has( beatId ) ) {

							errors.push( `${ label }.id "${ beatId }" is duplicated in dialogue.` );

						}

					}

				}

				seenBeatIds.add( beatId );

				const rawSpeaker = beat.speaker !== undefined ? beat.speaker : beat.actor;
				let speaker = '';

				if ( typeof rawSpeaker !== 'string' || rawSpeaker.trim().length === 0 ) {

					errors.push( `${ label }.speaker is required and must reference a cast actor id.` );

				} else {

					speaker = rawSpeaker.trim();

					if ( ! castIds.has( speaker ) ) {

						errors.push( `${ label }.speaker "${ speaker }" is not declared in cast.` );

					}

				}

				let start = prevEnd;

				if ( beat.start !== undefined && beat.start !== null ) {

					if ( typeof beat.start !== 'number' || ! Number.isFinite( beat.start ) || beat.start < 0 ) {

						errors.push( `${ label }.start must be a finite number >= 0 (received ${ beat.start }).` );

					} else {

						start = beat.start;

						if ( i > 0 && start < prevEnd - 1e-6 ) {

							warnings.push( `${ label }.start (${ start }s) overlaps previous dialogue beat end (${ prevEnd }s).` );

						}

					}

				}

				let duration = 0;
				let durationFrames = 0;

				if ( Number.isInteger( beat.durationFrames ) && beat.durationFrames > 0 ) {

					durationFrames = beat.durationFrames;
					duration = durationFrames / fps;

				} else if ( typeof beat.duration === 'number' && Number.isFinite( beat.duration ) && beat.duration > 0 ) {

					duration = beat.duration;
					durationFrames = Math.max( 1, Math.round( duration * fps ) );

				} else {

					errors.push( `${ label }.duration is required and must be a positive finite number (or positive integer durationFrames).` );

				}

				prevEnd = Math.max( prevEnd, start + duration );

				let shot = null;
				let shotKind = null;

				if ( beat.shot !== undefined && beat.shot !== null ) {

					if ( typeof beat.shot !== 'string' || beat.shot.trim().length === 0 ) {

						errors.push( `${ label }.shot must be a non-empty string when provided.` );

					} else {

						const upperShot = beat.shot.trim().toUpperCase();
						const anchorMatch = setPresetConfig ? _findKeyCaseInsensitive( setPresetConfig.cameraAnchors, beat.shot ) : null;

						if ( BLOCKING_SHOT_TYPES[ upperShot ] ) {

							shot = upperShot;
							shotKind = 'blocking';

						} else if ( anchorMatch ) {

							shot = anchorMatch;
							shotKind = 'anchor';

						} else {

							const availableBlocking = Object.keys( BLOCKING_SHOT_TYPES ).join( ', ' );
							const availableAnchors = setPresetConfig && setPresetConfig.cameraAnchors
								? Object.keys( setPresetConfig.cameraAnchors ).join( ', ' )
								: '';
							errors.push( `${ label }.shot unknown shot/anchor "${ beat.shot }". Blocking types: ${ availableBlocking }${ availableAnchors ? `; set anchors: ${ availableAnchors }` : '' }.` );

						}

					}

				}

				let targetActor = null;

				if ( beat.targetActor !== undefined && beat.targetActor !== null ) {

					if ( typeof beat.targetActor !== 'string' || ! castIds.has( beat.targetActor.trim() ) ) {

						errors.push( `${ label }.targetActor "${ beat.targetActor }" is not declared in cast.` );

					} else {

						targetActor = beat.targetActor.trim();

					}

				}

				let beatLook = null;

				if ( beat.look !== undefined && beat.look !== null ) {

					const lKey = typeof beat.look === 'string' ? beat.look.trim().toUpperCase() : '';

					if ( ! LOOK_PRESETS[ lKey ] ) {

						errors.push( `${ label }.look unknown preset "${ beat.look }".` );

					} else {

						beatLook = lKey;

					}

				}

				normalizedDialogue.push( {
					id: beatId,
					speaker,
					shot,
					shotKind,
					start,
					duration,
					durationFrames,
					text: typeof beat.text === 'string' ? beat.text : '',
					emotion: typeof beat.emotion === 'string' ? beat.emotion : 'neutral',
					pose: beat.pose !== undefined ? beat.pose : null,
					listenerPose: beat.listenerPose !== undefined ? beat.listenerPose : null,
					listenerEmotion: typeof beat.listenerEmotion === 'string' ? beat.listenerEmotion : 'neutral',
					targetActor,
					gazeTarget: beat.gazeTarget !== undefined ? _cloneJson( beat.gazeTarget ) : null,
					emphasisOffset: ( typeof beat.emphasisOffset === 'number' && Number.isFinite( beat.emphasisOffset ) ) ? beat.emphasisOffset : null,
					look: beatLook,
					cameraOptions: _isPlainObject( beat.cameraOptions ) ? _cloneJson( beat.cameraOptions ) : undefined
				} );

			}

		}

	}

	// 10. Optional explicit showcase shots array (for dialogue-free or exterior showcase movies)
	const normalizedShots = [];
	const seenShotIds = new Set();

	if ( json.shots !== undefined && json.shots !== null ) {

		if ( ! Array.isArray( json.shots ) ) {

			errors.push( 'Blueprint "shots" must be an array when provided.' );

		} else {

			for ( let i = 0; i < json.shots.length; i ++ ) {

				const rawShot = json.shots[ i ];
				const label = `shots[${ i }]`;

				if ( ! _isPlainObject( rawShot ) ) {

					errors.push( `${ label } must be an object.` );
					continue;

				}

				let shotId = `shot_${ String( i + 1 ).padStart( 2, '0' ) }`;

				if ( rawShot.id !== undefined && rawShot.id !== null ) {

					if ( typeof rawShot.id !== 'string' || rawShot.id.trim().length === 0 ) {

						errors.push( `${ label }.id must be a non-empty string.` );

					} else {

						shotId = rawShot.id.trim();

						if ( seenShotIds.has( shotId ) ) {

							errors.push( `${ label }.id "${ shotId }" is duplicated in shots.` );

						}

					}

				}

				seenShotIds.add( shotId );

				let duration = 0;
				let durationFrames = 0;

				if ( Number.isInteger( rawShot.durationFrames ) && rawShot.durationFrames > 0 ) {

					durationFrames = rawShot.durationFrames;
					duration = durationFrames / fps;

				} else if ( typeof rawShot.duration === 'number' && Number.isFinite( rawShot.duration ) && rawShot.duration > 0 ) {

					duration = rawShot.duration;
					durationFrames = Math.max( 1, Math.round( duration * fps ) );

				} else {

					errors.push( `${ label }.duration is required and must be a positive finite number.` );

				}

				let anchor = null;
				let fromAnchor = null;
				let toAnchor = null;
				let blockingShot = null;

				if ( rawShot.fromAnchor !== undefined || rawShot.toAnchor !== undefined ) {

					const aFrom = setPresetConfig ? _findKeyCaseInsensitive( setPresetConfig.cameraAnchors, rawShot.fromAnchor ) : null;
					const aTo = setPresetConfig ? _findKeyCaseInsensitive( setPresetConfig.cameraAnchors, rawShot.toAnchor ) : null;

					if ( ! aFrom ) errors.push( `${ label }.fromAnchor "${ rawShot.fromAnchor }" not found on set.` );
					if ( ! aTo ) errors.push( `${ label }.toAnchor "${ rawShot.toAnchor }" not found on set.` );

					fromAnchor = aFrom;
					toAnchor = aTo;

				} else if ( rawShot.anchor !== undefined && rawShot.anchor !== null ) {

					const matched = setPresetConfig ? _findKeyCaseInsensitive( setPresetConfig.cameraAnchors, rawShot.anchor ) : null;

					if ( ! matched ) {

						errors.push( `${ label }.anchor "${ rawShot.anchor }" not found on set.` );

					} else {

						anchor = matched;

					}

				} else if ( rawShot.shot !== undefined && rawShot.shot !== null ) {

					const upper = typeof rawShot.shot === 'string' ? rawShot.shot.trim().toUpperCase() : '';
					const matchedAnchor = setPresetConfig ? _findKeyCaseInsensitive( setPresetConfig.cameraAnchors, rawShot.shot ) : null;

					if ( BLOCKING_SHOT_TYPES[ upper ] ) {

						blockingShot = upper;

					} else if ( matchedAnchor ) {

						anchor = matchedAnchor;

					} else {

						errors.push( `${ label }.shot "${ rawShot.shot }" is neither a valid blocking shot type nor a set camera anchor.` );

					}

				}

				const position = rawShot.position !== undefined ? _parseVec3( rawShot.position, `${ label }.position`, errors ) : null;
				const target = rawShot.target !== undefined ? _parseVec3( rawShot.target, `${ label }.target`, errors ) : null;

				let shotLook = null;

				if ( rawShot.look !== undefined && rawShot.look !== null ) {

					const lKey = typeof rawShot.look === 'string' ? rawShot.look.trim().toUpperCase() : '';

					if ( ! LOOK_PRESETS[ lKey ] ) {

						errors.push( `${ label }.look unknown preset "${ rawShot.look }".` );

					} else {

						shotLook = lKey;

					}

				}

				normalizedShots.push( {
					id: shotId,
					duration,
					durationFrames,
					anchor,
					fromAnchor,
					toAnchor,
					blockingShot,
					position,
					target,
					focalLength: typeof rawShot.focalLength === 'number' && Number.isFinite( rawShot.focalLength ) && rawShot.focalLength > 0 ? rawShot.focalLength : undefined,
					fStop: typeof rawShot.fStop === 'number' && Number.isFinite( rawShot.fStop ) && rawShot.fStop > 0 ? rawShot.fStop : undefined,
					look: shotLook
				} );

			}

		}

	}

	// Optional v2 cinema pipeline extensions (agxLook, contactShadows, warmUpFrames, sdfSculpts, pcgScatter, gobos, overlays2d)
	let agxLook = null;

	if ( json.agxLook !== undefined && json.agxLook !== null ) {

		const key = typeof json.agxLook === 'string' ? json.agxLook.trim().toUpperCase() : '';

		if ( _AGX_LOOK_KEYS.indexOf( key ) === - 1 ) {

			errors.push( `Blueprint "agxLook" unknown preset "${ json.agxLook }". Expected one of: ${ _AGX_LOOK_KEYS.join( ', ' ) }.` );

		} else {

			agxLook = key;

		}

	}

	let warmUpFrames = 0;

	if ( json.warmUpFrames !== undefined && json.warmUpFrames !== null ) {

		if ( ! Number.isInteger( json.warmUpFrames ) || json.warmUpFrames < 0 ) {

			errors.push( `Blueprint "warmUpFrames" must be a non-negative integer (received ${ json.warmUpFrames }).` );

		} else {

			warmUpFrames = json.warmUpFrames;

		}

	}

	const contactShadows = ( json.contactShadows === true || _isPlainObject( json.contactShadows ) )
		? ( _isPlainObject( json.contactShadows ) ? _cloneJson( json.contactShadows ) : true )
		: false;

	const normalizedSdfSculpts = [];

	if ( json.sdfSculpts !== undefined && json.sdfSculpts !== null ) {

		if ( ! Array.isArray( json.sdfSculpts ) ) {

			errors.push( 'Blueprint "sdfSculpts" must be an array when provided.' );

		} else {

			for ( let i = 0; i < json.sdfSculpts.length; i ++ ) {

				const sc = json.sdfSculpts[ i ];
				const label = `sdfSculpts[${ i }]`;

				if ( ! _isPlainObject( sc ) ) {

					errors.push( `${ label } must be an object.` );
					continue;

				}

				let presetName = null;

				if ( sc.preset !== undefined && sc.preset !== null ) {

					const pk = String( sc.preset ).trim().toUpperCase();

					if ( ! SDF_SCULPT_PRESETS[ pk ] ) {

						errors.push( `${ label }.preset unknown SDF preset "${ sc.preset }". Available: ${ Object.keys( SDF_SCULPT_PRESETS ).join( ', ' ) }.` );
						continue;

					}

					presetName = pk;

				} else if ( ! Array.isArray( sc.ops ) || sc.ops.length === 0 ) {

					errors.push( `${ label } requires either a valid "preset" or a non-empty "ops" array.` );
					continue;

				}

				const position = sc.position !== undefined ? _parseVec3( sc.position, `${ label }.position`, errors ) : [ 0, 0, 0 ];
				normalizedSdfSculpts.push( {
					name: typeof sc.name === 'string' && sc.name.trim().length > 0 ? sc.name.trim() : `BlueprintSDF_${ i }`,
					preset: presetName,
					ops: Array.isArray( sc.ops ) ? _cloneJson( sc.ops ) : null,
					resolution: sc.resolution !== undefined ? _cloneJson( sc.resolution ) : undefined,
					position: position || [ 0, 0, 0 ],
					rotationY: typeof sc.rotationY === 'number' && Number.isFinite( sc.rotationY ) ? sc.rotationY : 0,
					scale: typeof sc.scale === 'number' && Number.isFinite( sc.scale ) && sc.scale > 0 ? sc.scale : 1.0,
					color: sc.color !== undefined ? sc.color : 0xd0c6b6,
					roughness: typeof sc.roughness === 'number' ? sc.roughness : 0.42,
					metalness: typeof sc.metalness === 'number' ? sc.metalness : 0.15,
					substratePreset: typeof sc.substratePreset === 'string' ? sc.substratePreset.trim().toUpperCase() : null
				} );

			}

		}

	}

	const normalizedGobos = [];

	if ( json.gobos !== undefined && json.gobos !== null ) {

		if ( ! Array.isArray( json.gobos ) ) {

			errors.push( 'Blueprint "gobos" must be an array when provided.' );

		} else {

			for ( let i = 0; i < json.gobos.length; i ++ ) {

				const g = json.gobos[ i ];
				const label = `gobos[${ i }]`;

				if ( ! _isPlainObject( g ) ) {

					errors.push( `${ label } must be an object.` );
					continue;

				}

				const pk = String( g.preset || 'VENETIAN_BLINDS' ).trim().toUpperCase();

				if ( ! GOBO_PRESETS[ pk ] ) {

					errors.push( `${ label }.preset unknown gobo preset "${ g.preset }". Available: ${ Object.keys( GOBO_PRESETS ).join( ', ' ) }.` );
					continue;

				}

				const position = g.position !== undefined ? _parseVec3( g.position, `${ label }.position`, errors ) : [ 4, 4, 4 ];
				const target = g.target !== undefined ? _parseVec3( g.target, `${ label }.target`, errors ) : [ 0, 1, 0 ];
				normalizedGobos.push( {
					preset: pk,
					position: position || [ 4, 4, 4 ],
					target: target || [ 0, 1, 0 ],
					color: g.color !== undefined ? g.color : 0xfff0d8,
					intensity: typeof g.intensity === 'number' && Number.isFinite( g.intensity ) ? g.intensity : 35,
					angle: typeof g.angle === 'number' && Number.isFinite( g.angle ) ? g.angle : 0.58,
					penumbra: typeof g.penumbra === 'number' && Number.isFinite( g.penumbra ) ? g.penumbra : 0.32,
					softnessPx: typeof g.softnessPx === 'number' ? g.softnessPx : undefined,
					rotationDeg: typeof g.rotationDeg === 'number' ? g.rotationDeg : undefined,
					castShadow: g.castShadow !== undefined ? Boolean( g.castShadow ) : true
				} );

			}

		}

	}

	let normalizedPcgScatter = null;

	if ( json.pcgScatter !== undefined && json.pcgScatter !== null ) {

		if ( ! _isPlainObject( json.pcgScatter ) ) {

			errors.push( 'Blueprint "pcgScatter" must be a plain object when provided.' );

		} else {

			normalizedPcgScatter = _cloneJson( json.pcgScatter );

		}

	}

	const normalizedOverlays2d = Array.isArray( json.overlays2d ) ? _cloneJson( json.overlays2d ) : [];

	const valid = errors.length === 0;

	if ( ! valid ) {

		return { valid: false, errors, warnings, normalized: null };

	}

	const normalized = {
		schemaVersion,
		title,
		fps,
		width,
		height,
		renderer,
		look,
		lens,
		lut,
		agxLook,
		contactShadows,
		warmUpFrames,
		duration: requestedDuration,
		set: normalizedSet,
		cast: normalizedCast,
		props: normalizedProps,
		sdfSculpts: normalizedSdfSculpts,
		gobos: normalizedGobos,
		pcgScatter: normalizedPcgScatter,
		overlays2d: normalizedOverlays2d,
		dialogue: normalizedDialogue,
		shots: normalizedShots,
		blocking: {
			lineSide,
			eyeHeightRatio,
			defaultSensor,
			autoFace,
			actors: blockingActors
		}
	};

	return { valid: true, errors, warnings, normalized };

}

/**
 * Resolves a set `cameraAnchor` entry to a `ShotManifest`-compatible camera object.
 *
 * @private
 * @param {Object} anchor - Anchor `{ position, target, focalLength, fStop }`.
 * @param {string} anchorName - Anchor name.
 * @param {string} sensorPreset - Sensor preset key.
 * @param {?Object} [endAnchor=null] - Optional end anchor for crane/dolly motion.
 * @param {?string} [endAnchorName=null] - Optional end anchor name.
 * @return {Object} Manifest camera descriptor.
 */
function _anchorToManifestCamera( anchor, anchorName, sensorPreset, endAnchor = null, endAnchorName = null ) {

	const focusDistance = Math.max( 0.05, anchor.position.distanceTo( anchor.target ) );
	const cam = {
		preset: sensorPreset,
		focalLength: anchor.focalLength,
		fStop: anchor.fStop,
		focusDistance,
		position: anchor.position.toArray(),
		target: anchor.target.toArray(),
		anchor: anchorName
	};

	if ( endAnchor ) {

		cam.endPosition = endAnchor.position.toArray();
		cam.endTarget = endAnchor.target.toArray();
		cam.endAnchor = endAnchorName;

	}

	return cam;

}

/**
 * Builds a `StudioPropKit` material override map honoring an optional `materialResolver`.
 *
 * @private
 * @param {?Function} materialResolver - Optional `( role: string ) => Material` callback.
 * @return {Object} Role material override map.
 */
function _resolvePropMaterials( materialResolver ) {

	if ( typeof materialResolver !== 'function' ) return {};

	const map = {};

	for ( let i = 0; i < _PROP_ROLES.length; i ++ ) {

		const role = _PROP_ROLES[ i ];
		const mat = materialResolver( role );
		if ( mat ) map[ role ] = mat;

	}

	return map;

}

/**
 * Compiles a validated declarative MovieBlueprint JSON object into a complete live
 * Three.js / WebGPU cinema assembly including scene graph, interior or exterior set,
 * grounded cast, extra procedural props, {@link DialogueChoreographer}, optional
 * 180-degree {@link CameraBlockingRig}, {@link CineCamera}, validated {@link ShotManifest},
 * and pure-time deterministic `evaluateFrame( frameIndex )` / `evaluateTime( time )` hooks.
 *
 * @param {Object} json - Declarative MovieBlueprint JSON object.
 * @param {Object} [options={}] - Optional compiler runtime hooks.
 * @param {?Function} [options.materialResolver=null] - Optional `( role: string ) => Material` callback forwarded to set & props.
 * @param {?Function} [options.skyBuilder=null] - Optional WebGPU sky hook forwarded to exterior sets.
 * @param {?Object} [options.characterMaterials=null] - Optional per-actor or shared material overrides for `buildStylizedCharacter`.
 * @param {number} [options.poseTransitionSeconds=0.35] - Pose crossfade duration for `DialogueChoreographer`.
 * @param {number} [options.headTurnStrength=0.55] - Listener head/neck gaze tracking gain for `DialogueChoreographer`.
 * @param {boolean} [options.castShadow=true] - Shadow caster flag.
 * @param {boolean} [options.receiveShadow=true] - Shadow receiver flag.
 * @return {{
 *   blueprint: Object,
 *   scene: Scene,
 *   camera: CineCamera,
 *   set: Object,
 *   cast: Object<string, Object>,
 *   props: Array<Group>,
 *   choreographer: DialogueChoreographer,
 *   blockingRig: ?CameraBlockingRig,
 *   manifest: Object,
 *   duration: number,
 *   totalFrames: number,
 *   evaluateFrame: Function,
 *   evaluateTime: Function,
 *   dispose: Function
 * }} Compiled live movie handle.
 */
export function compileMovieBlueprint( json, options = {} ) {

	const validation = validateMovieBlueprint( json );

	if ( ! validation.valid || ! validation.normalized ) {

		throw new Error( `MovieBlueprint: Invalid blueprint — ${ validation.errors.join( '; ' ) }` );

	}

	const blueprint = validation.normalized;
	const opts = options || {};
	const castShadow = opts.castShadow !== undefined ? Boolean( opts.castShadow ) : true;
	const receiveShadow = opts.receiveShadow !== undefined ? Boolean( opts.receiveShadow ) : true;

	const scene = new Scene();
	scene.name = blueprint.title;
	scene.userData.movieBlueprint = {
		schemaVersion: blueprint.schemaVersion,
		title: blueprint.title,
		look: blueprint.look,
		lens: blueprint.lens,
		lut: blueprint.lut
	};

	// 1. Instantiate interior or exterior set
	let set;

	if ( blueprint.set.type === 'interior' ) {

		set = buildFurnishedStudio( blueprint.set.preset, {
			seed: blueprint.set.seed,
			includeLightRig: blueprint.set.includeLightRig,
			materialResolver: opts.materialResolver || null,
			castShadow,
			receiveShadow
		} );

	} else {

		set = buildExteriorWorld( blueprint.set.preset, {
			seed: blueprint.set.seed,
			includeCrowd: blueprint.set.includeCrowd,
			includeLights: blueprint.set.includeLights,
			crowdCount: blueprint.set.crowdCount,
			materialResolver: opts.materialResolver || null,
			skyBuilder: opts.skyBuilder || null,
			castShadow,
			receiveShadow
		} );

	}

	scene.add( set.root );

	// 2. Spawn cast members via buildStylizedCharacter and ground on actorSpots or explicit positions
	const castGroup = new Group();
	castGroup.name = 'BlueprintCast';
	scene.add( castGroup );

	const cast = Object.create( null );
	const castOrder = [];
	const spotKeys = Object.keys( set.actorSpots || {} );

	for ( let i = 0; i < blueprint.cast.length; i ++ ) {

		const entry = blueprint.cast[ i ];
		const charMaterials = opts.characterMaterials && opts.characterMaterials[ entry.id ]
			? opts.characterMaterials[ entry.id ]
			: ( opts.characterMaterials || {} );

		const rig = buildStylizedCharacter( {
			archetype: entry.archetype,
			name: entry.id,
			height: entry.height,
			colors: entry.colors,
			materials: charMaterials,
			addScarf: entry.addScarf,
			castShadow,
			receiveShadow
		} );

		if ( entry.position ) {

			const px = entry.position[ 0 ];
			let py = entry.position[ 1 ];
			const pz = entry.position[ 2 ];

			if ( set.terrain && entry.groundToTerrain === true ) {

				py = set.terrain.sampleHeight( px, pz ) + py;

			}

			rig.root.position.set( px, py, pz );

		} else if ( entry.spot && set.actorSpots[ entry.spot ] ) {

			const spot = set.actorSpots[ entry.spot ];
			rig.root.position.copy( spot.position );
			rig.root.rotation.y = spot.rotationY;

		} else if ( spotKeys.length > 0 ) {

			const fallbackKey = spotKeys[ i % spotKeys.length ];
			const spot = set.actorSpots[ fallbackKey ];
			rig.root.position.copy( spot.position );
			rig.root.rotation.y = spot.rotationY;

		}

		if ( entry.rotationY !== undefined ) {

			rig.root.rotation.y = entry.rotationY;

		}

		rig.root.updateWorldMatrix( true, true );
		castGroup.add( rig.root );
		cast[ entry.id ] = rig;
		castOrder.push( entry.id );

	}

	// 3. Auto-face primary two-hander cast toward each other (cheated 3/4 open toward camera hemisphere)
	const primaryPairIds = blueprint.blocking.actors
		? blueprint.blocking.actors
		: ( castOrder.length >= 2 ? [ castOrder[ 0 ], castOrder[ 1 ] ] : null );

	if ( primaryPairIds && blueprint.blocking.autoFace !== false ) {

		const idA = primaryPairIds[ 0 ];
		const idB = primaryPairIds[ 1 ];
		const entryA = blueprint.cast.find( ( c ) => c.id === idA );
		const entryB = blueprint.cast.find( ( c ) => c.id === idB );
		const rigA = cast[ idA ];
		const rigB = cast[ idB ];

		const dx = rigB.root.position.x - rigA.root.position.x;
		const dz = rigB.root.position.z - rigA.root.position.z;
		const sep = Math.hypot( dx, dz );

		if ( sep > 1e-4 ) {

			const axisX = dx / sep;
			const axisZ = dz / sep;
			const side = blueprint.blocking.lineSide;
			const normalX = - axisZ * side;
			const normalZ = axisX * side;
			const cosC = Math.cos( _AUTO_FACE_CHEAT_RAD );
			const sinC = Math.sin( _AUTO_FACE_CHEAT_RAD );

			if ( entryA && entryA.rotationY === undefined && entryA.autoFace !== false ) {

				const fwdAX = axisX * cosC + normalX * sinC;
				const fwdAZ = axisZ * cosC + normalZ * sinC;
				rigA.root.rotation.y = Math.atan2( fwdAX, fwdAZ );
				rigA.root.updateWorldMatrix( true, true );

			}

			if ( entryB && entryB.rotationY === undefined && entryB.autoFace !== false ) {

				const fwdBX = - axisX * cosC + normalX * sinC;
				const fwdBZ = - axisZ * cosC + normalZ * sinC;
				rigB.root.rotation.y = Math.atan2( fwdBX, fwdBZ );
				rigB.root.updateWorldMatrix( true, true );

			}

		}

	}

	// 4. Spawn any extra StudioPropKit props
	const propsGroup = new Group();
	propsGroup.name = 'BlueprintProps';
	scene.add( propsGroup );

	const props = [];
	const propMaterialOverrides = _resolvePropMaterials( opts.materialResolver );

	for ( let i = 0; i < blueprint.props.length; i ++ ) {

		const pSpec = blueprint.props[ i ];
		const builder = StudioPropKit[ pSpec.builderName ];
		const prop = builder( {
			name: pSpec.name,
			scale: pSpec.scale,
			seed: pSpec.seed,
			materials: propMaterialOverrides,
			castShadow,
			receiveShadow
		} );

		const px = pSpec.position[ 0 ];
		let py = pSpec.position[ 1 ];
		const pz = pSpec.position[ 2 ];

		if ( set.terrain && ( pSpec.groundToTerrain === true || ( pSpec.groundToTerrain !== false && Math.abs( py ) < 1e-6 ) ) ) {

			py = set.terrain.sampleHeight( px, pz ) + py;

		}

		prop.position.set( px, py, pz );
		prop.rotation.y = pSpec.rotationY;
		propsGroup.add( prop );
		props.push( prop );

	}

	// 4b. Spawn v2 Rust/WASM SDFSculptor meshes, GoboLightProjectors, and PCGScatterVolume props
	const sdfSculpts = [];
	const sdfGroup = new Group();
	sdfGroup.name = 'BlueprintSDFSculpts';
	scene.add( sdfGroup );

	for ( let i = 0; i < ( blueprint.sdfSculpts || [] ).length; i ++ ) {

		const sc = blueprint.sdfSculpts[ i ];
		const built = sc.preset
			? buildSDFPreset( sc.preset, sc.resolution !== undefined ? { resolution: sc.resolution } : {} )
			: SDFSculptor.fromJSON( { ops: sc.ops, resolution: sc.resolution } ).build();
		built.geometry.computeBoundingBox();

		const mat = new MeshStandardMaterial( {
			color: sc.color,
			roughness: sc.roughness,
			metalness: sc.metalness
		} );
		const mesh = new Mesh( built.geometry, mat );
		mesh.name = sc.name;
		mesh.scale.setScalar( sc.scale );
		const groundOffset = built.geometry.boundingBox ? - built.geometry.boundingBox.min.y * sc.scale : 0;
		const px = sc.position[ 0 ];
		const pz = sc.position[ 2 ];
		const baseY = set.terrain ? set.terrain.sampleHeight( px, pz ) : 0;
		mesh.position.set( px, baseY + sc.position[ 1 ] + groundOffset, pz );
		mesh.rotation.y = sc.rotationY;
		mesh.castShadow = castShadow;
		mesh.receiveShadow = receiveShadow;
		mesh.userData.substratePreset = sc.substratePreset;
		sdfGroup.add( mesh );
		sdfSculpts.push( { mesh, geometry: built.geometry, material: mat, spec: sc, built } );

	}

	const gobos = [];

	for ( let i = 0; i < ( blueprint.gobos || [] ).length; i ++ ) {

		const g = blueprint.gobos[ i ];
		const projector = new GoboLightProjector( {
			preset: g.preset,
			position: g.position,
			target: g.target,
			color: g.color,
			intensity: g.intensity,
			angle: g.angle,
			penumbra: g.penumbra,
			softnessPx: g.softnessPx,
			rotationDeg: g.rotationDeg,
			castShadow: g.castShadow
		} );
		scene.add( projector );
		gobos.push( projector );

	}

	const pcgGroups = [];

	if ( blueprint.pcgScatter ) {

		const pcgSpec = blueprint.pcgScatter;
		const pcgVol = new PCGScatterVolume( {
			bounds: pcgSpec.bounds || { minX: - 14, maxX: 14, minZ: - 14, maxZ: 14 },
			seed: pcgSpec.seed !== undefined ? pcgSpec.seed : 42,
			heightFn: set.terrain && typeof set.terrain.sampleHeight === 'function'
				? ( x, z ) => set.terrain.sampleHeight( x, z )
				: null
		} );

		if ( Array.isArray( pcgSpec.excludeSplines ) ) {

			for ( let i = 0; i < pcgSpec.excludeSplines.length; i ++ ) {

				const sp = pcgSpec.excludeSplines[ i ];
				if ( Array.isArray( sp.points ) && sp.points.length >= 2 ) {

					const curve = new CatmullRomCurve3( sp.points.map( ( p ) => new Vector3( p[ 0 ] || 0, p[ 1 ] || 0, p[ 2 ] || 0 ) ) );
					pcgVol.excludeSpline( curve, sp.width !== undefined ? sp.width : 3.0 );

				}

			}

		}

		if ( Array.isArray( pcgSpec.excludeZones ) ) {

			for ( let i = 0; i < pcgSpec.excludeZones.length; i ++ ) {

				const z = pcgSpec.excludeZones[ i ];
				if ( z.center ) pcgVol.excludeZone( z.center, z.radius !== undefined ? z.radius : 2.0 );

			}

		}

		if ( pcgSpec.excludeCameraCorridor && pcgSpec.excludeCameraCorridor.from && pcgSpec.excludeCameraCorridor.to ) {

			const cc = pcgSpec.excludeCameraCorridor;
			pcgVol.excludeCameraCorridor( cc.from, cc.to, cc.radius !== undefined ? cc.radius : 2.0 );

		}

		const ownedPcgGeos = [];
		const ownedPcgMats = [];

		if ( Array.isArray( pcgSpec.species ) ) {

			for ( let i = 0; i < pcgSpec.species.length; i ++ ) {

				const sp = pcgSpec.species[ i ];
				if ( ! sp || ! sp.name ) continue;
				const g = new BoxGeometry( sp.size || 0.6, sp.height || 1.2, sp.size || 0.6 );
				g.translate( 0, ( sp.height || 1.2 ) * 0.5, 0 );
				const m = new MeshStandardMaterial( { color: sp.color !== undefined ? sp.color : 0x4b6b45, roughness: 0.82 } );
				ownedPcgGeos.push( g );
				ownedPcgMats.push( m );
				pcgVol.addSpecies( sp.name, Object.assign( {}, sp, { geometry: g, material: m } ) );

			}

		}

		const pcgBuilt = pcgVol.buildInstancedMeshes();
		scene.add( pcgBuilt.group );
		pcgGroups.push( { group: pcgBuilt.group, result: pcgBuilt.result, geometries: ownedPcgGeos, materials: ownedPcgMats } );

	}

	// 5. Configure CineCamera + Look + Lens + LUT metadata
	const aspect = blueprint.width / blueprint.height;
	const camera = new CineCamera( {
		sensorPreset: blueprint.blocking.defaultSensor || 'FULL_FRAME',
		aspect,
		fps: blueprint.fps,
		focalLength: 50,
		fStop: 2.8
	} );
	camera.name = 'BlueprintCamera';

	if ( blueprint.look ) {

		applyLookPreset( blueprint.look, {
			scene,
			camera,
			lightRig: set.lightRig || null
		} );

	}

	if ( blueprint.lens ) {

		applyCinemaLens( camera, blueprint.lens );

	}

	camera.aspect = aspect;
	camera.fps = blueprint.fps;
	camera.userData.look = blueprint.look;
	camera.userData.lens = blueprint.lens;
	camera.userData.lut = blueprint.lut;
	camera.userData.lutPreset = blueprint.lut ? FILM_LUT_PRESETS[ blueprint.lut ] : null;
	camera.updateLens();

	// 6. Compile DialogueChoreographer for all dialogue beats
	const choreoActors = Object.create( null );

	for ( let i = 0; i < blueprint.cast.length; i ++ ) {

		const entry = blueprint.cast[ i ];
		choreoActors[ entry.id ] = {
			character: cast[ entry.id ],
			basePose: entry.basePose
		};

	}

	const choreoBeats = blueprint.dialogue.map( ( b ) => ( {
		actor: b.speaker,
		start: b.start,
		duration: b.duration,
		text: b.text,
		emotion: b.emotion,
		pose: b.pose,
		listenerPose: b.listenerPose,
		listenerEmotion: b.listenerEmotion,
		targetActor: b.targetActor,
		gazeTarget: b.gazeTarget,
		emphasisOffset: b.emphasisOffset
	} ) );

	const choreographer = new DialogueChoreographer( choreoActors, choreoBeats, {
		poseTransitionSeconds: opts.poseTransitionSeconds !== undefined ? opts.poseTransitionSeconds : 0.35,
		headTurnStrength: opts.headTurnStrength !== undefined ? opts.headTurnStrength : 0.55,
		seed: blueprint.set.seed
	} );

	// 7. Compile CameraBlockingRig (when cast.length >= 2) & validated ShotManifest
	let blockingRig = null;

	if ( primaryPairIds ) {

		blockingRig = new CameraBlockingRig( cast[ primaryPairIds[ 0 ] ], cast[ primaryPairIds[ 1 ] ], {
			lineSide: blueprint.blocking.lineSide,
			eyeHeightRatio: blueprint.blocking.eyeHeightRatio,
			defaultSensor: blueprint.blocking.defaultSensor || camera.sensorPreset
		} );

	}

	const sensorPreset = camera.sensorPreset;
	const anchorKeys = Object.keys( set.cameraAnchors || {} );
	const defaultAnchorKey = set.cameraAnchors && set.cameraAnchors.wide
		? 'wide'
		: ( anchorKeys.length > 0 ? anchorKeys[ 0 ] : null );

	let manifest;

	if ( blueprint.shots.length > 0 ) {

		// Explicit shots list takes precedence for camera edits
		const rawShots = [];

		for ( let i = 0; i < blueprint.shots.length; i ++ ) {

			const s = blueprint.shots[ i ];
			let camObj;

			if ( s.blockingShot && blockingRig ) {

				const solved = blockingRig.computeShot( s.blockingShot, {
					focalLength: s.focalLength,
					fStop: s.fStop
				} );
				camObj = {
					preset: sensorPreset,
					focalLength: solved.focalLength,
					fStop: solved.fStop,
					focusDistance: solved.focusDistance,
					position: solved.position.toArray(),
					target: solved.target.toArray(),
					blockingShot: solved.shotType,
					sideDot: solved.sideDot,
					lineSide: solved.lineSide
				};

			} else if ( s.fromAnchor && s.toAnchor ) {

				const aFrom = set.cameraAnchors[ s.fromAnchor ];
				const aTo = set.cameraAnchors[ s.toAnchor ];
				camObj = _anchorToManifestCamera( aFrom, s.fromAnchor, sensorPreset, aTo, s.toAnchor );
				if ( s.focalLength !== undefined ) camObj.focalLength = s.focalLength;
				if ( s.fStop !== undefined ) camObj.fStop = s.fStop;

			} else if ( s.anchor && set.cameraAnchors[ s.anchor ] ) {

				camObj = _anchorToManifestCamera( set.cameraAnchors[ s.anchor ], s.anchor, sensorPreset );
				if ( s.focalLength !== undefined ) camObj.focalLength = s.focalLength;
				if ( s.fStop !== undefined ) camObj.fStop = s.fStop;

			} else if ( s.position && s.target ) {

				const pVec = new Vector3().fromArray( s.position );
				const tVec = new Vector3().fromArray( s.target );
				camObj = {
					preset: sensorPreset,
					focalLength: s.focalLength || camera.focalLength,
					fStop: s.fStop || camera.fStop,
					focusDistance: Math.max( 0.05, pVec.distanceTo( tVec ) ),
					position: s.position.slice(),
					target: s.target.slice()
				};

			} else if ( defaultAnchorKey ) {

				camObj = _anchorToManifestCamera( set.cameraAnchors[ defaultAnchorKey ], defaultAnchorKey, sensorPreset );

			} else {

				camObj = {
					preset: sensorPreset,
					focalLength: camera.focalLength,
					fStop: camera.fStop,
					focusDistance: 5.0,
					position: [ 0, 2, 6 ],
					target: [ 0, 1.2, 0 ]
				};

			}

			const entry = {
				id: s.id,
				durationFrames: s.durationFrames,
				camera: camObj,
				set: blueprint.set.preset
			};
			const shotLook = s.look || blueprint.look;
			if ( shotLook ) entry.look = shotLook;
			rawShots.push( entry );

		}

		const mVal = validateShotManifest( {
			name: blueprint.title,
			width: blueprint.width,
			height: blueprint.height,
			fps: blueprint.fps,
			renderer: blueprint.renderer,
			warmUpFrames: blueprint.warmUpFrames || 0,
			sets: [ blueprint.set.preset ],
			shots: rawShots
		} );

		if ( ! mVal.valid || ! mVal.normalized ) {

			throw new Error( `MovieBlueprint: Compiled invalid ShotManifest — ${ mVal.errors.join( '; ' ) }` );

		}

		manifest = mVal.normalized;

	} else if ( blockingRig !== null && blueprint.dialogue.length > 0 ) {

		// Standard 2-actor dialogue film compiled via CameraBlocking.compileDialogueManifest
		const idA = primaryPairIds[ 0 ];
		const idB = primaryPairIds[ 1 ];
		const sortedBeats = blueprint.dialogue.slice().sort( ( a, b ) => a.start - b.start );

		const manifestBeats = [];
		const anchorOverrides = new Map();
		let timelineCursor = 0;

		for ( let i = 0; i < sortedBeats.length; i ++ ) {

			const beat = sortedBeats[ i ];

			if ( beat.start > timelineCursor + ( 0.5 / blueprint.fps ) ) {

				const gapDur = beat.start - timelineCursor;
				manifestBeats.push( {
					id: `hold_${ String( i ).padStart( 2, '0' ) }`,
					speaker: 'BOTH',
					shot: 'MASTER_WIDE',
					duration: gapDur,
					line: '',
					look: blueprint.look
				} );
				timelineCursor = beat.start;

			}

			const speakerCode = beat.speaker === idA ? 'A' : ( beat.speaker === idB ? 'B' : 'BOTH' );
			const isAnchorShot = beat.shotKind === 'anchor' && set.cameraAnchors[ beat.shot ];

			manifestBeats.push( {
				id: beat.id,
				speaker: speakerCode,
				shot: isAnchorShot ? 'MASTER_WIDE' : ( beat.shot || undefined ),
				durationFrames: beat.durationFrames,
				line: beat.text,
				look: beat.look || blueprint.look,
				cameraOptions: beat.cameraOptions
			} );

			if ( isAnchorShot ) {

				anchorOverrides.set( manifestBeats.length - 1, beat.shot );

			}

			timelineCursor = Math.max( timelineCursor, beat.start + beat.duration );

		}

		manifest = compileDialogueManifest( manifestBeats, blockingRig, {
			name: blueprint.title,
			width: blueprint.width,
			height: blueprint.height,
			fps: blueprint.fps,
			renderer: blueprint.renderer,
			set: blueprint.set.preset,
			defaultLook: blueprint.look,
			sensorPreset
		} );

		if ( anchorOverrides.size > 0 ) {

			const patchedShots = manifest.shots.map( ( s, idx ) => {

				const anchorName = anchorOverrides.get( idx );
				if ( ! anchorName ) return s;

				const anchor = set.cameraAnchors[ anchorName ];
				return {
					id: s.id,
					durationFrames: s.durationFrames,
					look: s.look,
					set: s.set,
					camera: _anchorToManifestCamera( anchor, anchorName, sensorPreset ),
					meta: Object.assign( {}, s.meta || {}, { anchor: anchorName } )
				};

			} );

			const reval = validateShotManifest( {
				name: manifest.name,
				width: manifest.width,
				height: manifest.height,
				fps: manifest.fps,
				renderer: manifest.renderer,
				sets: manifest.sets,
				shots: patchedShots
			} );

			if ( ! reval.valid || ! reval.normalized ) {

				throw new Error( `MovieBlueprint: Compiled invalid ShotManifest — ${ reval.errors.join( '; ' ) }` );

			}

			manifest = reval.normalized;

		}

	} else if ( blueprint.dialogue.length > 0 ) {

		// Single-actor dialogue monologue using set cameraAnchors
		const rawShots = [];
		const usableAnchors = anchorKeys.length > 0 ? anchorKeys : [];

		for ( let i = 0; i < blueprint.dialogue.length; i ++ ) {

			const beat = blueprint.dialogue[ i ];
			const anchorKey = ( beat.shotKind === 'anchor' && set.cameraAnchors[ beat.shot ] )
				? beat.shot
				: ( usableAnchors.length > 0 ? usableAnchors[ i % usableAnchors.length ] : null );

			const camObj = anchorKey
				? _anchorToManifestCamera( set.cameraAnchors[ anchorKey ], anchorKey, sensorPreset )
				: {
					preset: sensorPreset,
					focalLength: camera.focalLength,
					fStop: camera.fStop,
					focusDistance: 4.0,
					position: [ 0, 1.6, 3.5 ],
					target: [ 0, 1.35, 0 ]
				};

			const entry = {
				id: beat.id,
				durationFrames: beat.durationFrames,
				camera: camObj,
				set: blueprint.set.preset,
				meta: {
					speaker: beat.speaker,
					line: beat.text
				}
			};
			const shotLook = beat.look || blueprint.look;
			if ( shotLook ) entry.look = shotLook;
			rawShots.push( entry );

		}

		const mVal = validateShotManifest( {
			name: blueprint.title,
			width: blueprint.width,
			height: blueprint.height,
			fps: blueprint.fps,
			renderer: blueprint.renderer,
			warmUpFrames: blueprint.warmUpFrames || 0,
			sets: [ blueprint.set.preset ],
			shots: rawShots
		} );

		if ( ! mVal.valid || ! mVal.normalized ) {

			throw new Error( `MovieBlueprint: Compiled invalid ShotManifest — ${ mVal.errors.join( '; ' ) }` );

		}

		manifest = mVal.normalized;

	} else {

		// Pure visual showcase movie (no dialogue, no explicit shots): synthesize curated anchor coverage
		const totalDurationSec = blueprint.duration !== null ? blueprint.duration : 4.0;
		const totalShowcaseFrames = Math.max( 2, Math.round( totalDurationSec * blueprint.fps ) );
		const rawShots = [];

		if ( set.cameraAnchors && set.cameraAnchors.craneStart && set.cameraAnchors.craneEnd ) {

			const wideFrames = Math.max( 1, Math.floor( totalShowcaseFrames * 0.45 ) );
			const craneFrames = Math.max( 1, totalShowcaseFrames - wideFrames );
			const wideKey = set.cameraAnchors.wide ? 'wide' : anchorKeys[ 0 ];

			rawShots.push( {
				id: 'showcase_wide',
				durationFrames: wideFrames,
				camera: _anchorToManifestCamera( set.cameraAnchors[ wideKey ], wideKey, sensorPreset ),
				set: blueprint.set.preset,
				look: blueprint.look || undefined
			} );

			rawShots.push( {
				id: 'showcase_crane',
				durationFrames: craneFrames,
				camera: _anchorToManifestCamera(
					set.cameraAnchors.craneStart,
					'craneStart',
					sensorPreset,
					set.cameraAnchors.craneEnd,
					'craneEnd'
				),
				set: blueprint.set.preset,
				look: blueprint.look || undefined
			} );

		} else if ( anchorKeys.length >= 2 ) {

			const firstKey = set.cameraAnchors.wide ? 'wide' : anchorKeys[ 0 ];
			const secondKey = set.cameraAnchors.medium ? 'medium' : anchorKeys.find( ( k ) => k !== firstKey );
			const framesA = Math.max( 1, Math.floor( totalShowcaseFrames * 0.5 ) );
			const framesB = Math.max( 1, totalShowcaseFrames - framesA );

			rawShots.push( {
				id: `showcase_${ firstKey }`,
				durationFrames: framesA,
				camera: _anchorToManifestCamera( set.cameraAnchors[ firstKey ], firstKey, sensorPreset ),
				set: blueprint.set.preset,
				look: blueprint.look || undefined
			} );

			rawShots.push( {
				id: `showcase_${ secondKey }`,
				durationFrames: framesB,
				camera: _anchorToManifestCamera( set.cameraAnchors[ secondKey ], secondKey, sensorPreset ),
				set: blueprint.set.preset,
				look: blueprint.look || undefined
			} );

		} else {

			const camObj = defaultAnchorKey
				? _anchorToManifestCamera( set.cameraAnchors[ defaultAnchorKey ], defaultAnchorKey, sensorPreset )
				: {
					preset: sensorPreset,
					focalLength: camera.focalLength,
					fStop: camera.fStop,
					focusDistance: 5.0,
					position: [ 0, 2, 6 ],
					target: [ 0, 1.2, 0 ]
				};

			rawShots.push( {
				id: 'showcase_main',
				durationFrames: totalShowcaseFrames,
				camera: camObj,
				set: blueprint.set.preset,
				look: blueprint.look || undefined
			} );

		}

		const mVal = validateShotManifest( {
			name: blueprint.title,
			width: blueprint.width,
			height: blueprint.height,
			fps: blueprint.fps,
			renderer: blueprint.renderer,
			warmUpFrames: blueprint.warmUpFrames || 0,
			sets: [ blueprint.set.preset ],
			shots: rawShots
		} );

		if ( ! mVal.valid || ! mVal.normalized ) {

			throw new Error( `MovieBlueprint: Compiled invalid ShotManifest — ${ mVal.errors.join( '; ' ) }` );

		}

		manifest = mVal.normalized;

	}

	const totalFrames = manifest.durationInFrames;
	const duration = manifest.durationSeconds;
	const fps = manifest.fps;

	let disposed = false;

	/**
	 * Cuts or interpolates `camera` to match `shot` at `localFrame`.
	 *
	 * @private
	 * @param {Object} shot - Normalized shot descriptor from `manifest`.
	 * @param {number} localFrame - Frame offset within `shot`.
	 */
	function _applyShotCamera( shot, localFrame ) {

		const camSpec = shot && shot.camera ? shot.camera : null;

		if ( ! camSpec ) return;

		if ( blockingRig !== null && camSpec.blockingShot ) {

			blockingRig.applyShotToCamera( camera, camSpec.blockingShot );
			camera.aspect = aspect;
			camera.updateLens();
			camera.updateMatrixWorld( true );
			return;

		}

		if ( Array.isArray( camSpec.position ) && Array.isArray( camSpec.target ) ) {

			_vCamPos.fromArray( camSpec.position );
			_vCamTarget.fromArray( camSpec.target );

			if ( Array.isArray( camSpec.endPosition ) && Array.isArray( camSpec.endTarget ) ) {

				const u = shot.durationFrames > 1
					? MathUtils.clamp( localFrame / ( shot.durationFrames - 1 ), 0, 1 )
					: 0;
				const smooth = u * u * ( 3 - 2 * u );

				_vCamPosEnd.fromArray( camSpec.endPosition );
				_vCamTargetEnd.fromArray( camSpec.endTarget );
				_vCamPos.lerp( _vCamPosEnd, smooth );
				_vCamTarget.lerp( _vCamTargetEnd, smooth );

			}

			camera.position.copy( _vCamPos );
			camera.lookAt( _vCamTarget );

			if ( typeof camSpec.focalLength === 'number' && Number.isFinite( camSpec.focalLength ) ) {

				camera.focalLength = camSpec.focalLength;

			}

			if ( typeof camSpec.fStop === 'number' && Number.isFinite( camSpec.fStop ) ) {

				camera.fStop = camSpec.fStop;

			}

			camera.focusDistance = Math.max( 0.05, _vCamPos.distanceTo( _vCamTarget ) );
			camera.aspect = aspect;
			camera.updateLens();
			camera.updateMatrixWorld( true );
			return;

		}

		if ( camSpec.anchor && set.cameraAnchors && set.cameraAnchors[ camSpec.anchor ] ) {

			const anchor = set.cameraAnchors[ camSpec.anchor ];
			camera.position.copy( anchor.position );
			camera.lookAt( anchor.target );
			camera.focalLength = anchor.focalLength;
			camera.fStop = anchor.fStop;
			camera.focusDistance = Math.max( 0.05, anchor.position.distanceTo( anchor.target ) );
			camera.aspect = aspect;
			camera.updateLens();
			camera.updateMatrixWorld( true );

		}

	}

	/**
	 * Internal stateless evaluator shared by `evaluateFrame` and `evaluateTime`.
	 *
	 * @private
	 * @param {number} frameIndex - Exact (possibly fractional) frame index.
	 * @param {number} time - Exact timeline time in seconds.
	 * @return {{ shot: Object, shotIndex: number, isShotCut: boolean, localFrame: number, localTime: number, time: number, choreography: Object }} Evaluation snapshot.
	 */
	function _evaluateAt( frameIndex, time ) {

		if ( disposed ) {

			return {
				shot: null,
				shotIndex: - 1,
				isShotCut: false,
				localFrame: 0,
				localTime: 0,
				time,
				choreography: null
			};

		}

		const clampedFrame = MathUtils.clamp( frameIndex, 0, Math.max( 0, totalFrames - 1 ) );
		const resolved = resolveShotAtFrame( manifest, frameIndex ) || resolveShotAtFrame( manifest, clampedFrame );

		const choreography = choreographer.evaluate( time );

		_applyShotCamera( resolved.shot, resolved.localFrame );

		if ( typeof set.update === 'function' ) {

			set.update( time, camera );

		}

		return {
			shot: resolved.shot,
			shotIndex: resolved.shotIndex,
			isShotCut: resolved.isShotCut,
			localFrame: resolved.localFrame,
			localTime: resolved.localTime,
			time,
			choreography
		};

	}

	/**
	 * Pure-time deterministic evaluation of the compiled movie at zero-based `frameIndex`.
	 * Resolves the active shot, cuts the camera via `blockingRig` or `set.cameraAnchors`,
	 * evaluates `choreographer.evaluate( t )` and `set.update?.( t, camera )`, and returns
	 * `{ shot, shotIndex, isShotCut, localFrame, localTime, time, choreography }`.
	 *
	 * @param {number} frameIndex - Zero-based timeline frame index.
	 * @return {{ shot: ?Object, shotIndex: number, isShotCut: boolean, localFrame: number, localTime: number, time: number, choreography: ?Object }} Frame evaluation result.
	 */
	function evaluateFrame( frameIndex ) {

		if ( typeof frameIndex !== 'number' || ! Number.isFinite( frameIndex ) ) {

			throw new Error( `MovieBlueprint.evaluateFrame: frameIndex must be a finite number (received ${ frameIndex }).` );

		}

		return _evaluateAt( frameIndex, frameIndex / fps );

	}

	/**
	 * Pure-time deterministic evaluation of the compiled movie at timestamp `time` (seconds).
	 *
	 * @param {number} time - Timeline timestamp in seconds.
	 * @return {{ shot: ?Object, shotIndex: number, isShotCut: boolean, localFrame: number, localTime: number, time: number, choreography: ?Object }} Evaluation result.
	 */
	function evaluateTime( time ) {

		if ( typeof time !== 'number' || ! Number.isFinite( time ) ) {

			throw new Error( `MovieBlueprint.evaluateTime: time must be a finite number (received ${ time }).` );

		}

		return _evaluateAt( time * fps, time );

	}

	/**
	 * Disposes all cast character rigs, extra props, and the compiled set cleanly and idempotently.
	 */
	function dispose() {

		if ( disposed ) return;
		disposed = true;

		for ( let i = 0; i < castOrder.length; i ++ ) {

			const rig = cast[ castOrder[ i ] ];
			if ( rig && typeof rig.dispose === 'function' ) rig.dispose();

		}

		for ( let i = 0; i < props.length; i ++ ) {

			const prop = props[ i ];
			if ( prop && typeof prop.dispose === 'function' ) prop.dispose();

		}

		props.length = 0;

		for ( let i = 0; i < sdfSculpts.length; i ++ ) {

			sdfSculpts[ i ].geometry.dispose();
			sdfSculpts[ i ].material.dispose();

		}

		sdfSculpts.length = 0;

		for ( let i = 0; i < gobos.length; i ++ ) {

			gobos[ i ].dispose();

		}

		gobos.length = 0;

		for ( let i = 0; i < pcgGroups.length; i ++ ) {

			for ( let j = 0; j < pcgGroups[ i ].geometries.length; j ++ ) pcgGroups[ i ].geometries[ j ].dispose();
			for ( let j = 0; j < pcgGroups[ i ].materials.length; j ++ ) pcgGroups[ i ].materials[ j ].dispose();

		}

		pcgGroups.length = 0;

		if ( set && typeof set.dispose === 'function' ) {

			set.dispose();

		}

		scene.clear();
		scene.userData.disposed = true;

	}

	const cinemaOptions = {
		agx: blueprint.agxLook || false,
		contactShadows: blueprint.contactShadows || false,
		warmUpFrames: blueprint.warmUpFrames || 0,
		look: blueprint.look,
		lens: blueprint.lens,
		lut: blueprint.lut,
		fps
	};

	scene.userData.cinemaOptions = cinemaOptions;

	// Initialize scene, actors, crowd, and camera cleanly at frame 0
	evaluateFrame( 0 );

	return {
		blueprint,
		scene,
		camera,
		set,
		cast,
		props,
		sdfSculpts,
		gobos,
		pcgGroups,
		overlays2d: blueprint.overlays2d || [],
		cinemaOptions,
		choreographer,
		blockingRig,
		manifest,
		duration,
		totalFrames,
		evaluateFrame,
		evaluateTime,
		dispose
	};

}

export default {
	BLUEPRINT_SCHEMA_VERSION,
	validateMovieBlueprint,
	compileMovieBlueprint
};
