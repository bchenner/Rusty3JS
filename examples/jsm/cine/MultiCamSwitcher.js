/**
 * Broadcast & Audio-Synced Multi-Camera Director (`MultiCamSwitcher`) for Rusty3JS
 * offline and real-time cinema pipelines.
 *
 * Manages N named `Camera` / `CineCamera` rigs, authors deterministic Edit Decision Lists
 * (`EDL`) with hard cuts and smooth transitions (`'CUT'`, `'CROSSFADE'`, `'DIP_BLACK'`,
 * `'WIPE_LEFT'`, `'WHIP_PAN'`), generates beat-synced multi-camera edits from
 * {@link AudioReactiveDriver}, and compiles directly into validated {@link ShotManifest}
 * JSON ready for `Storyboarder` or `rusty3js-render manifest`.
 *
 * Transition Window Convention:
 * Each non-`'CUT'` transition on cut `i` (`i >= 1`) spans the pre-cut lead-in window
 * `[ cut_i.time - effectiveDuration, cut_i.time )`, where `effectiveDuration` is clamped
 * to `[ 0, cut_i.time - cut_{i-1}.time ]`. During this window:
 * - `activeCameraId` / `activeCamera` hold the outgoing camera (`cut_{i-1}`).
 * - `nextCameraId` / `nextCamera` hold the incoming camera (`cut_i`).
 * - `inTransition` is `true`, `transitionType` is `cut_i.transition`, and
 *   `transitionProgress` advances linearly and smoothly from `0` to `1` (clamped).
 * - At `t === cut_i.time`, `cutIndex` advances to `i`, `activeCameraId` becomes
 *   `cut_i.cameraId` with zero visual pop, and `inTransition` resets to `false`.
 *
 * @module MultiCamSwitcher
 */

import { SENSOR_PRESETS } from './CineCamera.js';
import { validateShotManifest } from '../offline/ShotManifest.js';

const TIME_EPSILON = 1e-9;

/**
 * Supported multi-camera cut and transition modes compatible with {@link TransitionNode}.
 *
 * @constant
 * @type {Readonly<{ CUT: string, CROSSFADE: string, DIP_BLACK: string, WIPE_LEFT: string, WHIP_PAN: string }>}
 */
const CUT_TRANSITIONS = /*@__PURE__*/ Object.freeze( {
	CUT: 'CUT',
	CROSSFADE: 'CROSSFADE',
	DIP_BLACK: 'DIP_BLACK',
	WIPE_LEFT: 'WIPE_LEFT',
	WHIP_PAN: 'WHIP_PAN'
} );

const _VALID_TRANSITION_LIST = /*@__PURE__*/ Object.freeze( Object.values( CUT_TRANSITIONS ) );

const _SELECTION_MODES = /*@__PURE__*/ Object.freeze( {
	ROUND_ROBIN: 'ROUND_ROBIN',
	ENERGY_WEIGHTED: 'ENERGY_WEIGHTED',
	SEEDED_NO_REPEAT: 'SEEDED_NO_REPEAT'
} );

const _VALID_SELECTION_MODE_LIST = /*@__PURE__*/ Object.freeze( Object.values( _SELECTION_MODES ) );

/**
 * Clamps a numeric value to `[ min, max ]`.
 *
 * @private
 * @param {number} value - Input value.
 * @param {number} min - Lower bound.
 * @param {number} max - Upper bound.
 * @return {number} Clamped value.
 */
function _clamp( value, min, max ) {

	return value < min ? min : ( value > max ? max : value );

}

/**
 * Returns `true` if `value` is a non-null, non-array plain object.
 *
 * @private
 * @param {any} value - Value to inspect.
 * @return {boolean} Whether `value` is a plain object.
 */
function _isPlainObject( value ) {

	return value !== null && typeof value === 'object' && ! Array.isArray( value );

}

/**
 * Deep-clones plain JSON-compatible values defensively.
 *
 * @private
 * @param {any} value - Value to clone.
 * @return {any} Deep copy.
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
 * Deterministic 32-bit PRNG (Mulberry32) yielding values in `[ 0, 1 )`.
 *
 * @private
 * @param {number} seed - Numeric seed.
 * @return {Function} Stateful deterministic PRNG function.
 */
function _mulberry32( seed ) {

	let a = ( Number.isFinite( seed ) ? Math.trunc( seed ) : 42 ) >>> 0;

	return function () {

		a = ( a + 0x6D2B79F5 ) | 0;
		let t = Math.imul( a ^ ( a >>> 15 ), 1 | a );
		t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t;
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

}

/**
 * Validates and normalizes a transition mode against {@link CUT_TRANSITIONS}.
 *
 * @private
 * @param {string} value - Raw transition mode string.
 * @param {string} context - Error prefix.
 * @return {string} Canonical uppercase transition mode.
 */
function _normalizeTransition( value, context ) {

	if ( typeof value !== 'string' || value.trim().length === 0 ) {

		throw new Error( `${ context }: transition must be one of ${ _VALID_TRANSITION_LIST.join( ', ' ) }.` );

	}

	const upper = value.trim().toUpperCase();

	if ( ! CUT_TRANSITIONS[ upper ] ) {

		throw new Error( `${ context }: Unknown transition "${ value }". Expected one of: ${ _VALID_TRANSITION_LIST.join( ', ' ) }.` );

	}

	return CUT_TRANSITIONS[ upper ];

}

/**
 * Validates and normalizes an auto-cut camera selection mode.
 *
 * @private
 * @param {string} value - Raw selection mode string.
 * @return {string} Canonical uppercase selection mode.
 */
function _normalizeSelectionMode( value ) {

	if ( typeof value !== 'string' || value.trim().length === 0 ) {

		throw new Error( `autoCutToAudio: selectionMode must be one of ${ _VALID_SELECTION_MODE_LIST.join( ', ' ) }.` );

	}

	const upper = value.trim().toUpperCase();

	if ( ! _SELECTION_MODES[ upper ] ) {

		throw new Error( `autoCutToAudio: Unknown selectionMode "${ value }". Expected one of: ${ _VALID_SELECTION_MODE_LIST.join( ', ' ) }.` );

	}

	return _SELECTION_MODES[ upper ];

}

/**
 * Validates a non-empty trimmed identifier string.
 *
 * @private
 * @param {any} id - Candidate identifier.
 * @param {string} context - Error prefix.
 * @return {string} Trimmed identifier.
 */
function _normalizeId( id, context ) {

	if ( typeof id !== 'string' || id.trim().length === 0 ) {

		throw new Error( `${ context }: id must be a non-empty string.` );

	}

	return id.trim();

}

/**
 * Extracts a JSON-safe camera specification from a registered camera and its metadata
 * for {@link ShotManifest} compilation.
 *
 * @private
 * @param {string} cameraId - Camera identifier.
 * @param {?Object} camera - Registered `Camera` / `CineCamera` instance (or `null`).
 * @param {Object} camMeta - Associated camera metadata.
 * @param {?string} fallbackSensorPreset - Optional manifest-level fallback sensor preset.
 * @return {Object} `ShotManifest`-compatible camera specification object.
 */
function _buildManifestCameraSpec( cameraId, camera, camMeta, fallbackSensorPreset ) {

	const spec = { id: cameraId };

	// Sensor gate preset (validated against SENSOR_PRESETS)
	let rawPreset = null;

	if ( camera && typeof camera.sensorPreset === 'string' && camera.sensorPreset.trim().length > 0 ) {

		rawPreset = camera.sensorPreset.trim().toUpperCase();

	} else if ( typeof camMeta.preset === 'string' && camMeta.preset.trim().length > 0 ) {

		rawPreset = camMeta.preset.trim().toUpperCase();

	} else if ( typeof fallbackSensorPreset === 'string' && fallbackSensorPreset.trim().length > 0 ) {

		rawPreset = fallbackSensorPreset.trim().toUpperCase();

	}

	if ( rawPreset !== null && SENSOR_PRESETS[ rawPreset ] ) {

		spec.preset = rawPreset;

	}

	// Focal length (CineCamera property, Three.js PerspectiveCamera.getFocalLength(), or metadata)
	if ( camera && typeof camera.focalLength === 'number' && Number.isFinite( camera.focalLength ) && camera.focalLength > 0 ) {

		spec.focalLength = camera.focalLength;

	} else if ( camera && typeof camera.getFocalLength === 'function' ) {

		const computedFocal = camera.getFocalLength();

		if ( typeof computedFocal === 'number' && Number.isFinite( computedFocal ) && computedFocal > 0 ) {

			spec.focalLength = Number( computedFocal.toFixed( 4 ) );

		}

	} else if ( typeof camMeta.focalLength === 'number' && Number.isFinite( camMeta.focalLength ) && camMeta.focalLength > 0 ) {

		spec.focalLength = camMeta.focalLength;

	}

	// Aperture f-stop
	if ( camera && typeof camera.fStop === 'number' && Number.isFinite( camera.fStop ) && camera.fStop > 0 ) {

		spec.fStop = camera.fStop;

	} else if ( typeof camMeta.fStop === 'number' && Number.isFinite( camMeta.fStop ) && camMeta.fStop > 0 ) {

		spec.fStop = camMeta.fStop;

	}

	// Focus distance
	if ( camera && typeof camera.focusDistance === 'number' && Number.isFinite( camera.focusDistance ) && camera.focusDistance > 0 ) {

		spec.focusDistance = camera.focusDistance;

	} else if ( typeof camMeta.focusDistance === 'number' && Number.isFinite( camMeta.focusDistance ) && camMeta.focusDistance > 0 ) {

		spec.focusDistance = camMeta.focusDistance;

	}

	// Camera spatial transform & FOV (if available on Three.js Camera / CineCamera)
	if ( camera && camera.position && Number.isFinite( camera.position.x ) && Number.isFinite( camera.position.y ) && Number.isFinite( camera.position.z ) ) {

		spec.position = [ camera.position.x, camera.position.y, camera.position.z ];

	}

	if (
		camera &&
		camera.quaternion &&
		Number.isFinite( camera.quaternion.x ) &&
		Number.isFinite( camera.quaternion.y ) &&
		Number.isFinite( camera.quaternion.z ) &&
		Number.isFinite( camera.quaternion.w )
	) {

		spec.quaternion = [ camera.quaternion.x, camera.quaternion.y, camera.quaternion.z, camera.quaternion.w ];

	}

	if ( camera && typeof camera.fov === 'number' && Number.isFinite( camera.fov ) && camera.fov > 0 ) {

		spec.fov = camera.fov;

	}

	// Optional rig metadata supported by ShotManifest
	if ( _isPlainObject( camMeta.rail ) ) spec.rail = _cloneJson( camMeta.rail );
	if ( _isPlainObject( camMeta.crane ) ) spec.crane = _cloneJson( camMeta.crane );
	if ( typeof camMeta.handheld === 'boolean' || _isPlainObject( camMeta.handheld ) ) {

		spec.handheld = _cloneJson( camMeta.handheld );

	}

	return spec;

}

/**
 * Resolves a camera instance from a user-supplied camera registry (`Map`, plain `Object`,
 * or another `MultiCamSwitcher`).
 *
 * @private
 * @param {any} cameraRegistry - Registry source.
 * @param {string} id - Camera identifier.
 * @return {?Object} Camera object or `null`.
 */
function _lookupRegistryCamera( cameraRegistry, id ) {

	if ( ! cameraRegistry || typeof cameraRegistry !== 'object' ) return null;

	if ( cameraRegistry instanceof Map ) {

		return cameraRegistry.has( id ) ? cameraRegistry.get( id ) : null;

	}

	if ( typeof cameraRegistry.getCamera === 'function' ) {

		return cameraRegistry.getCamera( id );

	}

	if ( Object.prototype.hasOwnProperty.call( cameraRegistry, id ) ) {

		return cameraRegistry[ id ] || null;

	}

	return null;

}

/**
 * Broadcast multi-camera switcher and deterministic Edit Decision List (EDL) director
 * for offline animation videos and real-time multi-camera previews.
 */
class MultiCamSwitcher {

	/**
	 * Constructs a new `MultiCamSwitcher`.
	 *
	 * @param {Object} [options={}] - Switcher configuration.
	 * @param {number} [options.fps=30] - Sequence frame rate in frames per second.
	 * @param {string} [options.defaultTransition='CUT'] - Default transition mode from {@link CUT_TRANSITIONS}.
	 * @param {number} [options.defaultTransitionDuration=0] - Default transition duration in seconds (`>= 0`).
	 */
	constructor( options = {} ) {

		if ( options !== null && options !== undefined && ! _isPlainObject( options ) ) {

			throw new Error( 'MultiCamSwitcher: options must be a plain object.' );

		}

		const opts = options || {};
		const fps = opts.fps !== undefined ? opts.fps : 30;

		if ( typeof fps !== 'number' || ! Number.isFinite( fps ) || fps <= 0 ) {

			throw new Error( `MultiCamSwitcher: fps must be a positive finite number (received ${ fps }).` );

		}

		const defaultTransition = opts.defaultTransition !== undefined
			? _normalizeTransition( opts.defaultTransition, 'MultiCamSwitcher' )
			: CUT_TRANSITIONS.CUT;

		const rawDuration = opts.defaultTransitionDuration !== undefined ? opts.defaultTransitionDuration : 0;

		if ( typeof rawDuration !== 'number' || ! Number.isFinite( rawDuration ) || rawDuration < 0 ) {

			throw new Error( `MultiCamSwitcher: defaultTransitionDuration must be a finite number >= 0 (received ${ rawDuration }).` );

		}

		/**
		 * Type testing flag.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isMultiCamSwitcher = true;

		/**
		 * Sequence frame rate in frames per second.
		 *
		 * @type {number}
		 * @default 30
		 */
		this.fps = fps;

		/**
		 * Default transition mode applied to new cuts when unspecified.
		 *
		 * @type {string}
		 * @default 'CUT'
		 */
		this.defaultTransition = defaultTransition;

		/**
		 * Default transition duration in seconds applied to non-`'CUT'` cuts when unspecified.
		 *
		 * @type {number}
		 * @default 0
		 */
		this.defaultTransitionDuration = rawDuration;

		/**
		 * Registered camera entries keyed by camera ID.
		 *
		 * @private
		 * @type {Map<string, { id: string, camera: Object, meta: Object }>}
		 */
		this._cameras = new Map();

		/**
		 * Time-sorted list of Edit Decision List cut descriptors.
		 *
		 * @private
		 * @type {Array<{ time: number, cameraId: string, transition: string, transitionDuration: number, label: string, meta: Object, triggerEnergy: ?number }>}
		 */
		this._cuts = [];

	}

	/**
	 * Maps a {@link CUT_TRANSITIONS} mode and progress value to a {@link TransitionNode}-compatible
	 * parameter configuration object.
	 *
	 * @param {string} transitionType - Transition mode from {@link CUT_TRANSITIONS}.
	 * @param {number} [progress=0] - Normalized transition progress in `[ 0, 1 ]`.
	 * @return {{ transitionType: ?string, progress: number, angle?: number, softness?: number, dipColor?: Array<number>, zoomStrength?: number, zoomSamples?: number }} `TransitionNode` parameters.
	 */
	static getTransitionNodeConfig( transitionType, progress = 0 ) {

		const mode = _normalizeTransition( transitionType, 'MultiCamSwitcher.getTransitionNodeConfig' );
		const clampedProgress = Number.isFinite( progress ) ? _clamp( progress, 0, 1 ) : 0;

		if ( mode === CUT_TRANSITIONS.CROSSFADE ) {

			return { transitionType: 'dissolve', progress: clampedProgress };

		}

		if ( mode === CUT_TRANSITIONS.DIP_BLACK ) {

			return { transitionType: 'dipToBlack', progress: clampedProgress, dipColor: [ 0, 0, 0 ] };

		}

		if ( mode === CUT_TRANSITIONS.WIPE_LEFT ) {

			return { transitionType: 'wipe', progress: clampedProgress, angle: Math.PI, softness: 0.06 };

		}

		if ( mode === CUT_TRANSITIONS.WHIP_PAN ) {

			return { transitionType: 'zoomBlur', progress: clampedProgress, zoomStrength: 0.55, zoomSamples: 10 };

		}

		return { transitionType: null, progress: 0 };

	}

	/**
	 * Restores a `MultiCamSwitcher` from serialized JSON produced by {@link MultiCamSwitcher#toJSON}
	 * and optionally re-binds live `Camera` / `CineCamera` instances from `cameraRegistry`.
	 *
	 * @param {string|Object} data - Serialized switcher JSON object or JSON string.
	 * @param {Map<string, Object>|Object|MultiCamSwitcher|null} [cameraRegistry=null] - Optional lookup map/object binding camera IDs to live camera instances.
	 * @return {MultiCamSwitcher} Restored multi-camera switcher.
	 */
	static fromJSON( data, cameraRegistry = null ) {

		let parsed = data;

		if ( typeof data === 'string' ) {

			parsed = JSON.parse( data );

		}

		if ( ! _isPlainObject( parsed ) ) {

			throw new Error( 'MultiCamSwitcher.fromJSON: Expected a plain JSON object or JSON string.' );

		}

		const switcher = new MultiCamSwitcher( {
			fps: parsed.fps !== undefined ? parsed.fps : 30,
			defaultTransition: parsed.defaultTransition !== undefined ? parsed.defaultTransition : CUT_TRANSITIONS.CUT,
			defaultTransitionDuration: parsed.defaultTransitionDuration !== undefined ? parsed.defaultTransitionDuration : 0
		} );

		const boundIds = new Set();

		if ( Array.isArray( parsed.cameras ) ) {

			for ( let i = 0; i < parsed.cameras.length; i ++ ) {

				const camEntry = parsed.cameras[ i ];
				const camId = typeof camEntry === 'string'
					? _normalizeId( camEntry, `MultiCamSwitcher.fromJSON: cameras[${ i }]` )
					: ( _isPlainObject( camEntry ) ? _normalizeId( camEntry.id, `MultiCamSwitcher.fromJSON: cameras[${ i }]` ) : null );

				if ( camId === null ) {

					throw new Error( `MultiCamSwitcher.fromJSON: cameras[${ i }] must be a camera ID string or { id, meta } object.` );

				}

				const camMeta = _isPlainObject( camEntry ) && _isPlainObject( camEntry.meta ) ? camEntry.meta : {};
				const liveCamera = _lookupRegistryCamera( cameraRegistry, camId );

				if ( liveCamera !== null ) {

					switcher.addCamera( camId, liveCamera, camMeta );
					boundIds.add( camId );

				}

			}

		}

		// Also bind any extra cameras supplied in cameraRegistry that were not yet listed in parsed.cameras
		if ( cameraRegistry instanceof Map ) {

			for ( const [ id, cam ] of cameraRegistry.entries() ) {

				const cleanId = typeof id === 'string' ? id.trim() : '';

				if ( cleanId.length > 0 && ! boundIds.has( cleanId ) && cam && typeof cam === 'object' ) {

					switcher.addCamera( cleanId, cam, {} );
					boundIds.add( cleanId );

				}

			}

		} else if ( _isPlainObject( cameraRegistry ) ) {

			const regKeys = Object.keys( cameraRegistry );

			for ( let i = 0; i < regKeys.length; i ++ ) {

				const rawKey = regKeys[ i ];
				const cleanId = rawKey.trim();
				const cam = cameraRegistry[ rawKey ];

				if ( cleanId.length > 0 && ! boundIds.has( cleanId ) && cam && typeof cam === 'object' ) {

					switcher.addCamera( cleanId, cam, {} );
					boundIds.add( cleanId );

				}

			}

		}

		if ( Array.isArray( parsed.cuts ) ) {

			switcher.setCuts( parsed.cuts );

		}

		return switcher;

	}

	/**
	 * Registers or updates a named `Camera` / `CineCamera` rig in the switcher.
	 *
	 * @param {string} id - Unique camera identifier (e.g. `'wide'`, `'hero_cu'`).
	 * @param {Object} camera - `Camera`, `CineCamera`, or compatible rig object.
	 * @param {Object} [meta={}] - Optional JSON-serializable camera metadata (e.g. `{ look, set, notes }`).
	 * @return {MultiCamSwitcher} A reference to this switcher.
	 */
	addCamera( id, camera, meta = {} ) {

		const cleanId = _normalizeId( id, 'MultiCamSwitcher.addCamera' );

		if ( ! camera || typeof camera !== 'object' ) {

			throw new Error( `MultiCamSwitcher.addCamera: camera for "${ cleanId }" must be a non-null object.` );

		}

		if ( meta !== null && meta !== undefined && ! _isPlainObject( meta ) ) {

			throw new Error( `MultiCamSwitcher.addCamera: meta for "${ cleanId }" must be a plain object.` );

		}

		this._cameras.set( cleanId, {
			id: cleanId,
			camera,
			meta: meta ? _cloneJson( meta ) : {}
		} );

		return this;

	}

	/**
	 * Removes a registered camera by identifier.
	 *
	 * @param {string} id - Camera identifier to remove.
	 * @return {boolean} `true` if the camera existed and was removed, `false` otherwise.
	 */
	removeCamera( id ) {

		if ( typeof id !== 'string' ) return false;

		return this._cameras.delete( id.trim() );

	}

	/**
	 * Returns the registered camera object for `id`, or `null` if not registered.
	 *
	 * @param {string} id - Camera identifier.
	 * @return {?Object} Registered camera instance or `null`.
	 */
	getCamera( id ) {

		if ( typeof id !== 'string' ) return null;

		const entry = this._cameras.get( id.trim() );
		return entry ? entry.camera : null;

	}

	/**
	 * Returns a cloned copy of the metadata associated with camera `id`, or `null` if not registered.
	 *
	 * @param {string} id - Camera identifier.
	 * @return {?Object} Cloned camera metadata or `null`.
	 */
	getCameraMeta( id ) {

		if ( typeof id !== 'string' ) return null;

		const entry = this._cameras.get( id.trim() );
		return entry ? _cloneJson( entry.meta ) : null;

	}

	/**
	 * Lists all registered camera identifiers in deterministic registration order.
	 *
	 * @return {Array<string>} Array of registered camera IDs.
	 */
	listCameras() {

		return Array.from( this._cameras.keys() );

	}

	/**
	 * Validates and builds a normalized internal cut record.
	 *
	 * @private
	 * @param {number} timeSeconds - Cut timestamp in seconds (`>= 0`).
	 * @param {string} cameraId - Target camera identifier.
	 * @param {Object} [options={}] - Cut transition and label metadata.
	 * @param {string} context - Error prefix.
	 * @return {{ time: number, cameraId: string, transition: string, transitionDuration: number, label: string, meta: Object, triggerEnergy: ?number }} Normalized cut entry.
	 */
	_createCutRecord( timeSeconds, cameraId, options, context ) {

		if ( typeof timeSeconds !== 'number' || ! Number.isFinite( timeSeconds ) || timeSeconds < 0 ) {

			throw new Error( `${ context }: timeSeconds must be a finite number >= 0 (received ${ timeSeconds }).` );

		}

		const cleanCameraId = _normalizeId( cameraId, context );

		if ( options !== null && options !== undefined && ! _isPlainObject( options ) ) {

			throw new Error( `${ context }: options must be a plain object.` );

		}

		const opts = options || {};
		const transition = opts.transition !== undefined && opts.transition !== null
			? _normalizeTransition( opts.transition, context )
			: this.defaultTransition;

		let transitionDuration;

		if ( opts.transitionDuration !== undefined && opts.transitionDuration !== null ) {

			if ( typeof opts.transitionDuration !== 'number' || ! Number.isFinite( opts.transitionDuration ) || opts.transitionDuration < 0 ) {

				throw new Error( `${ context }: transitionDuration must be a finite number >= 0 (received ${ opts.transitionDuration }).` );

			}

			transitionDuration = transition === CUT_TRANSITIONS.CUT ? 0 : opts.transitionDuration;

		} else {

			transitionDuration = transition === CUT_TRANSITIONS.CUT ? 0 : this.defaultTransitionDuration;

		}

		const label = opts.label !== undefined && opts.label !== null ? String( opts.label ) : '';

		if ( opts.meta !== undefined && opts.meta !== null && ! _isPlainObject( opts.meta ) ) {

			throw new Error( `${ context }: meta must be a plain object.` );

		}

		const meta = opts.meta ? _cloneJson( opts.meta ) : {};
		const triggerEnergy = typeof opts.triggerEnergy === 'number' && Number.isFinite( opts.triggerEnergy )
			? opts.triggerEnergy
			: null;

		return {
			time: timeSeconds,
			cameraId: cleanCameraId,
			transition,
			transitionDuration,
			label,
			meta,
			triggerEnergy
		};

	}

	/**
	 * Inserts a normalized cut record into `cuts` in ascending `time` order,
	 * replacing any existing cut within `TIME_EPSILON` of `record.time`.
	 *
	 * @private
	 * @param {Array<Object>} cuts - Target sorted cut array.
	 * @param {Object} record - Normalized cut entry.
	 */
	_insertCutSorted( cuts, record ) {

		let lo = 0;
		let hi = cuts.length;

		while ( lo < hi ) {

			const mid = ( lo + hi ) >>> 1;

			if ( cuts[ mid ].time < record.time - TIME_EPSILON ) {

				lo = mid + 1;

			} else {

				hi = mid;

			}

		}

		if ( lo < cuts.length && Math.abs( cuts[ lo ].time - record.time ) <= TIME_EPSILON ) {

			cuts[ lo ] = record;

		} else if ( lo > 0 && Math.abs( cuts[ lo - 1 ].time - record.time ) <= TIME_EPSILON ) {

			cuts[ lo - 1 ] = record;

		} else {

			cuts.splice( lo, 0, record );

		}

	}

	/**
	 * Adds a cut at `timeSeconds` to `cameraId`, keeping the internal EDL deterministically
	 * sorted by timestamp and cleanly replacing any existing cut at the same timestamp.
	 *
	 * @param {number} timeSeconds - Cut timestamp in seconds (`>= 0`).
	 * @param {string} cameraId - Target camera identifier.
	 * @param {Object} [options={}] - Cut options.
	 * @param {string} [options.transition] - Transition mode from {@link CUT_TRANSITIONS}.
	 * @param {number} [options.transitionDuration] - Transition lead-in duration in seconds (`>= 0`).
	 * @param {string} [options.label=''] - Human-readable cut or shot label.
	 * @param {Object} [options.meta={}] - Optional JSON-serializable cut metadata.
	 * @param {number} [options.triggerEnergy] - Optional audio energy score that triggered this cut.
	 * @return {MultiCamSwitcher} A reference to this switcher.
	 */
	addCut( timeSeconds, cameraId, options = {} ) {

		const record = this._createCutRecord( timeSeconds, cameraId, options, 'MultiCamSwitcher.addCut' );
		this._insertCutSorted( this._cuts, record );
		return this;

	}

	/**
	 * Replaces the entire EDL atomically with the supplied array of cut descriptors.
	 * Accepts descriptors returned directly by {@link autoCutToAudio} or {@link MultiCamSwitcher#getCuts}.
	 *
	 * @param {Array<Object>} cutsArray - Array of `{ time, cameraId, transition?, transitionDuration?, label?, meta?, triggerEnergy? }` descriptors.
	 * @return {MultiCamSwitcher} A reference to this switcher.
	 */
	setCuts( cutsArray ) {

		if ( ! Array.isArray( cutsArray ) ) {

			throw new Error( 'MultiCamSwitcher.setCuts: cutsArray must be an array.' );

		}

		const nextCuts = [];

		for ( let i = 0; i < cutsArray.length; i ++ ) {

			const item = cutsArray[ i ];

			if ( ! _isPlainObject( item ) ) {

				throw new Error( `MultiCamSwitcher.setCuts: cutsArray[${ i }] must be a plain object.` );

			}

			const timeVal = item.time !== undefined ? item.time : item.timeSeconds;
			const record = this._createCutRecord(
				timeVal,
				item.cameraId,
				{
					transition: item.transition,
					transitionDuration: item.transitionDuration,
					label: item.label,
					meta: item.meta,
					triggerEnergy: item.triggerEnergy
				},
				`MultiCamSwitcher.setCuts[${ i }]`
			);
			this._insertCutSorted( nextCuts, record );

		}

		this._cuts = nextCuts;
		return this;

	}

	/**
	 * Returns a defensive deep-cloned array of all sorted EDL cut descriptors.
	 *
	 * @return {Array<{ time: number, cameraId: string, transition: string, transitionDuration: number, label: string, meta: Object, triggerEnergy: ?number }>} Sorted cut descriptors.
	 */
	getCuts() {

		const result = new Array( this._cuts.length );

		for ( let i = 0; i < this._cuts.length; i ++ ) {

			const c = this._cuts[ i ];
			result[ i ] = {
				time: c.time,
				cameraId: c.cameraId,
				transition: c.transition,
				transitionDuration: c.transitionDuration,
				label: c.label,
				meta: _cloneJson( c.meta ),
				triggerEnergy: c.triggerEnergy
			};

		}

		return result;

	}

	/**
	 * Removes all cuts from the Edit Decision List.
	 *
	 * @return {MultiCamSwitcher} A reference to this switcher.
	 */
	clearCuts() {

		this._cuts.length = 0;
		return this;

	}

	/**
	 * Resolves the active cut index at `timeSeconds` in O(log N) via binary search.
	 * Returns `-1` when no cuts are defined; clamps timestamps earlier than `cuts[0].time`
	 * to index `0` so pre-roll / negative shutter samples never yield a missing camera.
	 *
	 * @private
	 * @param {number} timeSeconds - Timeline timestamp in seconds.
	 * @return {number} Active cut index (`-1` if empty).
	 */
	_findCutIndex( timeSeconds ) {

		const cuts = this._cuts;
		const len = cuts.length;
		if ( len === 0 ) return - 1;
		if ( len === 1 || timeSeconds < cuts[ 1 ].time ) return 0;

		let lo = 1;
		let hi = len - 1;

		while ( lo < hi ) {

			const mid = ( lo + hi + 1 ) >>> 1;

			if ( cuts[ mid ].time <= timeSeconds ) {

				lo = mid;

			} else {

				hi = mid - 1;

			}

		}

		return lo;

	}

	/**
	 * Pure-time deterministic evaluation of the active camera, transition window state,
	 * and shot-local timing at `timeSeconds`. Performs zero heap allocations when `target`
	 * is provided.
	 *
	 * @param {number} timeSeconds - Timeline timestamp in seconds.
	 * @param {?Object} [target=null] - Optional reusable state object to avoid per-frame allocations.
	 * @return {{
	 *   time: number,
	 *   activeCameraId: ?string,
	 *   activeCamera: ?Object,
	 *   nextCameraId: ?string,
	 *   nextCamera: ?Object,
	 *   inTransition: boolean,
	 *   transitionType: string,
	 *   transitionProgress: number,
	 *   cutIndex: number,
	 *   cutChanged: boolean,
	 *   shotLocalTime: number,
	 *   shotDuration: number,
	 *   label: string
	 * }} Evaluated switcher state.
	 */
	evaluate( timeSeconds, target = null ) {

		const t = Number.isFinite( timeSeconds ) ? timeSeconds : 0;

		const out = target || {
			time: 0,
			activeCameraId: null,
			activeCamera: null,
			nextCameraId: null,
			nextCamera: null,
			inTransition: false,
			transitionType: CUT_TRANSITIONS.CUT,
			transitionProgress: 0,
			cutIndex: - 1,
			cutChanged: false,
			shotLocalTime: 0,
			shotDuration: 0,
			label: ''
		};

		const cuts = this._cuts;
		const len = cuts.length;

		if ( len === 0 ) {

			out.time = t;
			out.activeCameraId = null;
			out.activeCamera = null;
			out.nextCameraId = null;
			out.nextCamera = null;
			out.inTransition = false;
			out.transitionType = CUT_TRANSITIONS.CUT;
			out.transitionProgress = 0;
			out.cutIndex = - 1;
			out.cutChanged = false;
			out.shotLocalTime = 0;
			out.shotDuration = 0;
			out.label = '';
			return out;

		}

		const cutIndex = this._findCutIndex( t );
		const activeCut = cuts[ cutIndex ];
		const nextCut = cutIndex + 1 < len ? cuts[ cutIndex + 1 ] : null;

		const activeEntry = this._cameras.get( activeCut.cameraId );
		const activeCamera = activeEntry !== undefined ? activeEntry.camera : null;

		const shotLocalTime = t > activeCut.time ? t - activeCut.time : 0;
		const shotDuration = nextCut !== null ? nextCut.time - activeCut.time : Infinity;

		const frameDuration = 1 / this.fps;
		const frameEps = frameDuration * 1e-6;
		const cutChanged = cutIndex > 0 && shotLocalTime < frameDuration - frameEps;

		// Pre-cut transition lead-in window: [ nextCut.time - effectiveDur, nextCut.time )
		let inTransition = false;
		let transitionType = CUT_TRANSITIONS.CUT;
		let transitionProgress = 0;
		let nextCameraId = null;
		let nextCamera = null;

		if ( nextCut !== null && nextCut.transition !== CUT_TRANSITIONS.CUT && nextCut.transitionDuration > 0 ) {

			const maxWindow = nextCut.time - activeCut.time;
			const effectiveDur = nextCut.transitionDuration < maxWindow ? nextCut.transitionDuration : maxWindow;

			if ( effectiveDur > 0 ) {

				const transitionStart = nextCut.time - effectiveDur;

				if ( t >= transitionStart - TIME_EPSILON && t < nextCut.time ) {

					inTransition = true;
					transitionType = nextCut.transition;
					transitionProgress = _clamp( ( t - transitionStart ) / effectiveDur, 0, 1 );
					nextCameraId = nextCut.cameraId;
					const nextEntry = this._cameras.get( nextCameraId );
					nextCamera = nextEntry !== undefined ? nextEntry.camera : null;

				}

			}

		}

		out.time = t;
		out.activeCameraId = activeCut.cameraId;
		out.activeCamera = activeCamera;
		out.nextCameraId = nextCameraId;
		out.nextCamera = nextCamera;
		out.inTransition = inTransition;
		out.transitionType = transitionType;
		out.transitionProgress = transitionProgress;
		out.cutIndex = cutIndex;
		out.cutChanged = cutChanged;
		out.shotLocalTime = shotLocalTime;
		out.shotDuration = shotDuration;
		out.label = activeCut.label;

		return out;

	}

	/**
	 * Reports whether a camera cut boundary was crossed between `prevTimeSeconds` and
	 * `nextTimeSeconds` (in either playback direction). Designed to drive
	 * `cinemaPipeline.notifyCameraCut()` for deterministic SVGF / temporal history resets.
	 *
	 * @param {number} prevTimeSeconds - Previous frame timestamp in seconds.
	 * @param {number} nextTimeSeconds - Next frame timestamp in seconds.
	 * @return {boolean} `true` if `prevTimeSeconds` and `nextTimeSeconds` resolve to different cuts.
	 */
	didCutBetween( prevTimeSeconds, nextTimeSeconds ) {

		if ( this._cuts.length <= 1 ) return false;
		if ( ! Number.isFinite( prevTimeSeconds ) || ! Number.isFinite( nextTimeSeconds ) ) return false;

		return this._findCutIndex( prevTimeSeconds ) !== this._findCutIndex( nextTimeSeconds );

	}

	/**
	 * Compiles the multi-camera EDL into a validated, normalized {@link ShotManifest} object
	 * whose shot frame counts sum exactly to `Math.round( totalDurationSeconds * fps )`.
	 *
	 * @param {number} totalDurationSeconds - Total output video duration in seconds (`> 0`).
	 * @param {Object} [options={}] - Manifest compilation options.
	 * @param {string} [options.name='MultiCamEdit'] - Manifest title.
	 * @param {number} [options.width=1920] - Output frame width in pixels.
	 * @param {number} [options.height=1080] - Output frame height in pixels.
	 * @param {number} [options.fps] - Output framerate override (defaults to `this.fps`).
	 * @param {('webgpu'|'webgl')} [options.renderer='webgpu'] - Target offline render backend.
	 * @param {Object} [options.quality] - Optional manifest-level quality settings.
	 * @param {Array<string|Object>} [options.sets] - Optional declared set list.
	 * @param {string} [options.set] - Optional default set ID assigned to each shot.
	 * @param {?string} [options.defaultLook=null] - Optional default `LOOK_PRESETS` key.
	 * @param {?string} [options.sensorPreset=null] - Optional fallback `SENSOR_PRESETS` key.
	 * @param {?number} [options.stepFps=null] - Optional default stepped animation FPS.
	 * @return {Object} Validated and normalized {@link ShotManifest} JSON object.
	 */
	toShotManifest( totalDurationSeconds, options = {} ) {

		if ( typeof totalDurationSeconds !== 'number' || ! Number.isFinite( totalDurationSeconds ) || totalDurationSeconds <= 0 ) {

			throw new Error( `MultiCamSwitcher.toShotManifest: totalDurationSeconds must be a positive finite number (received ${ totalDurationSeconds }).` );

		}

		if ( this._cuts.length === 0 ) {

			throw new Error( 'MultiCamSwitcher.toShotManifest: Cannot compile ShotManifest with no cuts in the EDL.' );

		}

		if ( options !== null && options !== undefined && ! _isPlainObject( options ) ) {

			throw new Error( 'MultiCamSwitcher.toShotManifest: options must be a plain object.' );

		}

		const opts = options || {};
		const name = typeof opts.name === 'string' && opts.name.trim().length > 0 ? opts.name.trim() : 'MultiCamEdit';
		const width = opts.width !== undefined ? opts.width : 1920;
		const height = opts.height !== undefined ? opts.height : 1080;
		const fps = opts.fps !== undefined ? opts.fps : this.fps;
		const renderer = opts.renderer !== undefined ? opts.renderer : 'webgpu';

		if ( typeof fps !== 'number' || ! Number.isFinite( fps ) || fps <= 0 ) {

			throw new Error( `MultiCamSwitcher.toShotManifest: fps must be a positive finite number (received ${ fps }).` );

		}

		const totalFrames = Math.round( totalDurationSeconds * fps );

		if ( totalFrames < 1 ) {

			throw new Error( `MultiCamSwitcher.toShotManifest: totalDurationSeconds (${ totalDurationSeconds }) at ${ fps }fps yields fewer than 1 frame.` );

		}

		// Quantize cuts onto [ 0, totalFrames ) while coalescing zero-frame collisions so every
		// surviving shot has durationFrames >= 1 and telescoping sums equal totalFrames exactly.
		const quantized = [];

		for ( let i = 0; i < this._cuts.length; i ++ ) {

			const cut = this._cuts[ i ];
			const rawFrame = i === 0 ? 0 : Math.round( cut.time * fps );

			if ( i > 0 && rawFrame >= totalFrames ) break;

			const startFrame = i === 0 ? 0 : Math.max( 0, rawFrame );

			if ( quantized.length > 0 && quantized[ quantized.length - 1 ].startFrame === startFrame ) {

				quantized[ quantized.length - 1 ] = { cut, cutIndex: i, startFrame };

			} else {

				quantized.push( { cut, cutIndex: i, startFrame } );

			}

		}

		const usedIds = new Set();
		const shots = [];

		for ( let i = 0; i < quantized.length; i ++ ) {

			const entry = quantized[ i ];
			const cut = entry.cut;
			const nextFrame = i + 1 < quantized.length ? quantized[ i + 1 ].startFrame : totalFrames;
			const durationFrames = nextFrame - entry.startFrame;

			const camRecord = this._cameras.get( cut.cameraId ) || null;
			const camObj = camRecord ? camRecord.camera : null;
			const camMeta = camRecord ? camRecord.meta : {};

			const safeCamSlug = cut.cameraId.replace( /[^A-Za-z0-9_-]+/g, '_' ).replace( /^_+|_+$/g, '' ) || 'cam';
			let shotId = `shot_${ String( i + 1 ).padStart( 2, '0' ) }_${ safeCamSlug }`;

			if ( usedIds.has( shotId ) ) {

				let suffix = 2;

				while ( usedIds.has( `${ shotId }_${ suffix }` ) ) {

					suffix ++;

				}

				shotId = `${ shotId }_${ suffix }`;

			}

			usedIds.add( shotId );

			const cameraSpec = _buildManifestCameraSpec(
				cut.cameraId,
				camObj,
				camMeta,
				opts.sensorPreset !== undefined ? opts.sensorPreset : null
			);

			const shotMeta = {
				cameraId: cut.cameraId,
				cutIndex: entry.cutIndex,
				cutTime: cut.time,
				label: cut.label,
				transition: cut.transition,
				transitionDuration: cut.transitionDuration,
				notes: cut.label.length > 0 ? cut.label : `Camera ${ cut.cameraId }`
			};

			if ( cut.triggerEnergy !== null ) {

				shotMeta.triggerEnergy = cut.triggerEnergy;

			}

			if ( Object.keys( camMeta ).length > 0 ) {

				shotMeta.cameraMeta = _cloneJson( camMeta );

			}

			if ( Object.keys( cut.meta ).length > 0 ) {

				shotMeta.cutMeta = _cloneJson( cut.meta );

			}

			const shotEntry = {
				id: shotId,
				durationFrames,
				camera: cameraSpec,
				meta: shotMeta
			};

			const look = cut.meta.look !== undefined
				? cut.meta.look
				: ( camMeta.look !== undefined ? camMeta.look : ( opts.defaultLook !== undefined ? opts.defaultLook : null ) );

			if ( look !== null && look !== undefined ) {

				shotEntry.look = look;

			}

			const shotSet = cut.meta.set !== undefined
				? cut.meta.set
				: ( camMeta.set !== undefined ? camMeta.set : ( opts.set !== undefined ? opts.set : null ) );

			if ( shotSet !== null && shotSet !== undefined ) {

				shotEntry.set = shotSet;

			}

			const stepFps = cut.meta.stepFps !== undefined
				? cut.meta.stepFps
				: ( opts.stepFps !== undefined ? opts.stepFps : null );

			if ( stepFps !== null && stepFps !== undefined ) {

				shotEntry.stepFps = stepFps;

			}

			if ( cut.meta.quality !== undefined && cut.meta.quality !== null ) {

				shotEntry.quality = _cloneJson( cut.meta.quality );

			}

			if ( Array.isArray( cut.meta.layers ) ) {

				shotEntry.layers = _cloneJson( cut.meta.layers );

			}

			if ( _isPlainObject( cut.meta.variants ) ) {

				shotEntry.variants = _cloneJson( cut.meta.variants );

			}

			shots.push( shotEntry );

		}

		const rawManifest = {
			name,
			width,
			height,
			fps,
			renderer,
			shots
		};

		if ( opts.quality !== undefined ) {

			rawManifest.quality = _cloneJson( opts.quality );

		}

		if ( opts.sets !== undefined ) {

			rawManifest.sets = _cloneJson( opts.sets );

		} else if ( typeof opts.set === 'string' && opts.set.trim().length > 0 ) {

			rawManifest.sets = [ opts.set.trim() ];

		}

		const validation = validateShotManifest( rawManifest );

		if ( ! validation.valid || ! validation.normalized ) {

			throw new Error( `MultiCamSwitcher.toShotManifest: Produced invalid ShotManifest — ${ validation.errors.join( '; ' ) }` );

		}

		return validation.normalized;

	}

	/**
	 * Serializes the switcher configuration, registered camera IDs/metadata, and sorted EDL
	 * into a plain JSON-compatible object for lossless round-tripping via {@link MultiCamSwitcher.fromJSON}.
	 *
	 * @return {{
	 *   version: number,
	 *   fps: number,
	 *   defaultTransition: string,
	 *   defaultTransitionDuration: number,
	 *   cameras: Array<{ id: string, meta: Object }>,
	 *   cuts: Array<{ time: number, cameraId: string, transition: string, transitionDuration: number, label: string, meta: Object, triggerEnergy: ?number }>
	 * }} Plain JSON-serializable switcher state.
	 */
	toJSON() {

		const cameras = [];

		for ( const entry of this._cameras.values() ) {

			cameras.push( {
				id: entry.id,
				meta: _cloneJson( entry.meta )
			} );

		}

		return {
			version: 1,
			fps: this.fps,
			defaultTransition: this.defaultTransition,
			defaultTransitionDuration: this.defaultTransitionDuration,
			cameras,
			cuts: this.getCuts()
		};

	}

}

/**
 * Selects the next camera ID for {@link autoCutToAudio}, guaranteeing zero consecutive
 * duplicate cameras whenever `cameraIds` contains at least two distinct identifiers.
 *
 * @private
 * @param {Array<string>} cameraIds - Ordered camera ID pool.
 * @param {string} selectionMode - Canonical mode (`'ROUND_ROBIN'`, `'ENERGY_WEIGHTED'`, `'SEEDED_NO_REPEAT'`).
 * @param {number} cutIndex - Zero-based cut counter.
 * @param {?string} prevCameraId - Previous cut's camera ID (`null` for cut 0).
 * @param {number} triggerEnergy - Normalized audio energy in `[ 0, 1 ]`.
 * @param {Array<number>} baseWeights - Per-camera base weights.
 * @param {Function} rng - Deterministic Mulberry32 PRNG.
 * @return {string} Selected camera ID.
 */
function _selectNextCamera( cameraIds, selectionMode, cutIndex, prevCameraId, triggerEnergy, baseWeights, rng ) {

	const count = cameraIds.length;
	if ( count === 1 ) return cameraIds[ 0 ];

	if ( selectionMode === _SELECTION_MODES.ROUND_ROBIN ) {

		const idx = cutIndex % count;
		let candidate = cameraIds[ idx ];

		if ( prevCameraId !== null && candidate === prevCameraId ) {

			for ( let step = 1; step < count; step ++ ) {

				const alt = cameraIds[ ( idx + step ) % count ];

				if ( alt !== prevCameraId ) {

					candidate = alt;
					break;

				}

			}

		}

		return candidate;

	}

	// Build non-repeating candidate index list
	const candidateIndices = [];

	for ( let i = 0; i < count; i ++ ) {

		if ( prevCameraId === null || cameraIds[ i ] !== prevCameraId ) {

			candidateIndices.push( i );

		}

	}

	if ( candidateIndices.length === 0 ) {

		for ( let i = 0; i < count; i ++ ) candidateIndices.push( i );

	}

	if ( selectionMode === _SELECTION_MODES.SEEDED_NO_REPEAT ) {

		const pick = Math.floor( rng() * candidateIndices.length );
		return cameraIds[ candidateIndices[ Math.min( pick, candidateIndices.length - 1 ) ] ];

	}

	// ENERGY_WEIGHTED: map energy [0, 1] across camera tiers (wide -> tight) modulated by baseWeights
	const denom = Math.max( 1, count - 1 );
	let totalWeight = 0;
	const weights = new Float64Array( candidateIndices.length );

	for ( let k = 0; k < candidateIndices.length; k ++ ) {

		const idx = candidateIndices[ k ];
		const tierPos = idx / denom;
		const affinity = 1 - Math.abs( tierPos - triggerEnergy );
		const w = baseWeights[ idx ] * ( 0.2 + 0.8 * affinity * affinity );
		weights[ k ] = w;
		totalWeight += w;

	}

	if ( totalWeight <= 0 ) {

		return cameraIds[ candidateIndices[ 0 ] ];

	}

	const roll = rng() * totalWeight;
	let accum = 0;

	for ( let k = 0; k < candidateIndices.length; k ++ ) {

		accum += weights[ k ];

		if ( roll <= accum || k === candidateIndices.length - 1 ) {

			return cameraIds[ candidateIndices[ k ] ];

		}

	}

	return cameraIds[ candidateIndices[ 0 ] ];

}

/**
 * Pure deterministic beat/onset-driven multi-camera cut generator.
 *
 * Scans an {@link AudioReactiveDriver} over `[ startTime, endTime ]` at `stepSeconds`,
 * detects local onset/bass transient peaks exceeding `onsetThreshold`, enforces strict
 * `[ minHoldSeconds, maxHoldSeconds ]` shot pacing, and selects non-repeating cameras
 * using `'ROUND_ROBIN'`, `'ENERGY_WEIGHTED'`, or `'SEEDED_NO_REPEAT'`.
 *
 * The returned cut descriptors are sorted chronologically and ready to pass directly
 * to `switcher.setCuts( cuts )`.
 *
 * @param {Object} audioDriver - {@link AudioReactiveDriver} instance exposing `evaluate( timeSeconds, target )` and `duration`.
 * @param {Array<string>} cameraIds - Non-empty array of camera identifiers to cut between.
 * @param {Object} [options={}] - Beat-cutting configuration.
 * @param {number} [options.startTime=0] - Scan start timestamp in seconds (`>= 0`).
 * @param {number} [options.endTime] - Scan end timestamp in seconds (defaults to `audioDriver.duration`).
 * @param {number} [options.stepSeconds=1/30] - Envelope sampling stride in seconds (`> 0`).
 * @param {number} [options.onsetThreshold=0.35] - Peak energy threshold in `[ 0, 1 ]` required to trigger a beat cut.
 * @param {number} [options.minHoldSeconds=1.2] - Minimum hold duration between consecutive cuts in seconds.
 * @param {number} [options.maxHoldSeconds=4.0] - Maximum hold duration before forcing a paced cut in seconds.
 * @param {('ROUND_ROBIN'|'ENERGY_WEIGHTED'|'SEEDED_NO_REPEAT')} [options.selectionMode='ROUND_ROBIN'] - Camera selection strategy.
 * @param {number} [options.seed=42] - Deterministic PRNG seed for `'SEEDED_NO_REPEAT'` and `'ENERGY_WEIGHTED'`.
 * @param {string} [options.transition='CUT'] - Transition mode from {@link CUT_TRANSITIONS} applied to generated cuts.
 * @param {number} [options.transitionDuration] - Transition duration in seconds (`0` for `'CUT'`, defaults to `0.35` for non-`'CUT'` modes).
 * @param {number} [options.bassWeight=0.35] - Blend weight in `[ 0, 1 ]` given to bass energy alongside spectral-flux onset.
 * @param {Array<number>|Object} [options.cameraWeights] - Optional positive weights per camera for `'ENERGY_WEIGHTED'` mode.
 * @param {string} [options.labelPrefix='Beat'] - Prefix used when formatting generated cut labels.
 * @return {Array<{ time: number, cameraId: string, transition: string, transitionDuration: number, label: string, triggerEnergy: number }>} Sorted EDL cut descriptors ready for `switcher.setCuts(...)`.
 */
function autoCutToAudio( audioDriver, cameraIds, options = {} ) {

	if ( ! audioDriver || typeof audioDriver.evaluate !== 'function' ) {

		throw new Error( 'autoCutToAudio: Expected an AudioReactiveDriver instance with an evaluate( timeSeconds, target ) method.' );

	}

	if ( ! Array.isArray( cameraIds ) || cameraIds.length === 0 ) {

		throw new Error( 'autoCutToAudio: cameraIds must be a non-empty array of camera ID strings.' );

	}

	const cleanCameraIds = new Array( cameraIds.length );

	for ( let i = 0; i < cameraIds.length; i ++ ) {

		cleanCameraIds[ i ] = _normalizeId( cameraIds[ i ], `autoCutToAudio: cameraIds[${ i }]` );

	}

	if ( options !== null && options !== undefined && ! _isPlainObject( options ) ) {

		throw new Error( 'autoCutToAudio: options must be a plain object.' );

	}

	const opts = options || {};
	const startTime = opts.startTime !== undefined ? opts.startTime : 0;
	const driverDuration = typeof audioDriver.duration === 'number' && Number.isFinite( audioDriver.duration )
		? Math.max( 0, audioDriver.duration )
		: 0;
	const endTime = opts.endTime !== undefined ? opts.endTime : driverDuration;
	const stepSeconds = opts.stepSeconds !== undefined ? opts.stepSeconds : ( 1 / 30 );
	const onsetThreshold = opts.onsetThreshold !== undefined ? opts.onsetThreshold : 0.35;
	const minHoldSeconds = opts.minHoldSeconds !== undefined ? opts.minHoldSeconds : 1.2;
	const maxHoldSeconds = opts.maxHoldSeconds !== undefined ? opts.maxHoldSeconds : 4.0;
	const selectionMode = opts.selectionMode !== undefined
		? _normalizeSelectionMode( opts.selectionMode )
		: _SELECTION_MODES.ROUND_ROBIN;
	const seed = opts.seed !== undefined ? opts.seed : 42;
	const transition = opts.transition !== undefined
		? _normalizeTransition( opts.transition, 'autoCutToAudio' )
		: CUT_TRANSITIONS.CUT;
	const bassWeight = opts.bassWeight !== undefined ? opts.bassWeight : 0.35;
	const labelPrefix = typeof opts.labelPrefix === 'string' && opts.labelPrefix.trim().length > 0
		? opts.labelPrefix.trim()
		: 'Beat';

	if ( typeof startTime !== 'number' || ! Number.isFinite( startTime ) || startTime < 0 ) {

		throw new Error( `autoCutToAudio: startTime must be a finite number >= 0 (received ${ startTime }).` );

	}

	if ( typeof endTime !== 'number' || ! Number.isFinite( endTime ) || endTime < startTime ) {

		throw new Error( `autoCutToAudio: endTime (${ endTime }) must be a finite number >= startTime (${ startTime }).` );

	}

	if ( typeof stepSeconds !== 'number' || ! Number.isFinite( stepSeconds ) || stepSeconds <= 0 ) {

		throw new Error( `autoCutToAudio: stepSeconds must be a positive finite number (received ${ stepSeconds }).` );

	}

	if ( typeof onsetThreshold !== 'number' || ! Number.isFinite( onsetThreshold ) || onsetThreshold < 0 || onsetThreshold > 1 ) {

		throw new Error( `autoCutToAudio: onsetThreshold must be a finite number in [0, 1] (received ${ onsetThreshold }).` );

	}

	if ( typeof minHoldSeconds !== 'number' || ! Number.isFinite( minHoldSeconds ) || minHoldSeconds < 0 ) {

		throw new Error( `autoCutToAudio: minHoldSeconds must be a finite number >= 0 (received ${ minHoldSeconds }).` );

	}

	if ( typeof maxHoldSeconds !== 'number' || ! Number.isFinite( maxHoldSeconds ) || maxHoldSeconds <= 0 || maxHoldSeconds < minHoldSeconds ) {

		throw new Error( `autoCutToAudio: maxHoldSeconds (${ maxHoldSeconds }) must be > 0 and >= minHoldSeconds (${ minHoldSeconds }).` );

	}

	if ( typeof bassWeight !== 'number' || ! Number.isFinite( bassWeight ) || bassWeight < 0 || bassWeight > 1 ) {

		throw new Error( `autoCutToAudio: bassWeight must be a finite number in [0, 1] (received ${ bassWeight }).` );

	}

	let transitionDuration;

	if ( opts.transitionDuration !== undefined && opts.transitionDuration !== null ) {

		if ( typeof opts.transitionDuration !== 'number' || ! Number.isFinite( opts.transitionDuration ) || opts.transitionDuration < 0 ) {

			throw new Error( `autoCutToAudio: transitionDuration must be a finite number >= 0 (received ${ opts.transitionDuration }).` );

		}

		transitionDuration = transition === CUT_TRANSITIONS.CUT ? 0 : opts.transitionDuration;

	} else {

		transitionDuration = transition === CUT_TRANSITIONS.CUT ? 0 : 0.35;

	}

	// Resolve per-camera base weights for ENERGY_WEIGHTED mode
	const baseWeights = new Array( cleanCameraIds.length );

	for ( let i = 0; i < cleanCameraIds.length; i ++ ) {

		let w = 1.0;

		if ( Array.isArray( opts.cameraWeights ) && typeof opts.cameraWeights[ i ] === 'number' && Number.isFinite( opts.cameraWeights[ i ] ) && opts.cameraWeights[ i ] > 0 ) {

			w = opts.cameraWeights[ i ];

		} else if ( _isPlainObject( opts.cameraWeights ) ) {

			const mapW = opts.cameraWeights[ cleanCameraIds[ i ] ];

			if ( typeof mapW === 'number' && Number.isFinite( mapW ) && mapW > 0 ) {

				w = mapW;

			}

		}

		baseWeights[ i ] = w;

	}

	// Pre-sample deterministic audio energy curve using a single scratch object
	const span = endTime - startTime;
	const numSamples = span > 0 ? Math.floor( span / stepSeconds + TIME_EPSILON ) + 1 : 1;
	const times = new Float64Array( numSamples );
	const scores = new Float32Array( numSamples );
	const scratch = {
		rms: 0,
		peak: 0,
		bass: 0,
		mid: 0,
		treble: 0,
		onset: 0,
		speechGate: 0,
		timeSeconds: 0
	};

	const onsetWeight = 1 - bassWeight;

	for ( let i = 0; i < numSamples; i ++ ) {

		const t = i === numSamples - 1 && span > 0
			? Math.min( endTime, startTime + i * stepSeconds )
			: startTime + i * stepSeconds;
		const sample = audioDriver.evaluate( t, scratch ) || scratch;
		const onset = Number.isFinite( sample.onset ) ? _clamp( sample.onset, 0, 1 ) : 0;
		const bass = Number.isFinite( sample.bass ) ? _clamp( sample.bass, 0, 1 ) : 0;
		const blended = onset * onsetWeight + bass * bassWeight;

		times[ i ] = t;
		scores[ i ] = _clamp( Math.max( onset, blended ), 0, 1 );

	}

	const rng = _mulberry32( seed );
	const cuts = [];

	// Initial opening cut at startTime
	const initialEnergy = scores[ 0 ];
	const firstCameraId = _selectNextCamera(
		cleanCameraIds,
		selectionMode,
		0,
		null,
		initialEnergy,
		baseWeights,
		rng
	);

	cuts.push( {
		time: startTime,
		cameraId: firstCameraId,
		transition: CUT_TRANSITIONS.CUT,
		transitionDuration: 0,
		label: `${ labelPrefix } 01 (${ firstCameraId })`,
		triggerEnergy: initialEnergy
	} );

	if ( span <= TIME_EPSILON ) {

		return cuts;

	}

	let lastCutTime = startTime;
	let prevCameraId = firstCameraId;
	const endGuard = Math.min( stepSeconds * 0.5, 1e-4 );
	const effectiveMinHold = minHoldSeconds > 0 ? minHoldSeconds : Math.min( maxHoldSeconds, stepSeconds );
	let scanStartIdx = 0;

	while ( lastCutTime + effectiveMinHold < endTime - endGuard ) {

		const windowStart = lastCutTime + effectiveMinHold;
		const rawWindowEnd = lastCutTime + maxHoldSeconds;
		const windowEnd = Math.min( endTime, rawWindowEnd );

		// Advance scan cursor monotonically into the hold window
		while ( scanStartIdx < numSamples && times[ scanStartIdx ] < windowStart - TIME_EPSILON ) {

			scanStartIdx ++;

		}

		let chosenTime = - 1;
		let chosenEnergy = 0;

		// 1. Seek the first qualifying local onset/bass peak inside [ windowStart, windowEnd ]
		for ( let k = scanStartIdx; k < numSamples; k ++ ) {

			const tk = times[ k ];

			if ( tk > windowEnd + TIME_EPSILON || tk >= endTime - endGuard ) break;

			const s = scores[ k ];

			if ( s < onsetThreshold ) continue;

			const prevS = k > 0 ? scores[ k - 1 ] : - 1;
			const nextS = k + 1 < numSamples && times[ k + 1 ] <= windowEnd + TIME_EPSILON && times[ k + 1 ] < endTime - endGuard
				? scores[ k + 1 ]
				: - 1;

			// Wait until the crest of a rising transient so the cut lands directly on the peak
			if ( s >= prevS && s >= nextS ) {

				chosenTime = _clamp( tk, windowStart, windowEnd );
				chosenEnergy = s;
				break;

			}

		}

		// 2. If no beat peak exceeded onsetThreshold, enforce maxHoldSeconds before endTime
		if ( chosenTime < 0 ) {

			if ( rawWindowEnd >= endTime - endGuard ) {

				// Remaining segment duration is already <= maxHoldSeconds; finish cleanly
				break;

			}

			// Look for the strongest transient in the final 25% of the hold window for natural pacing
			const lateStart = Math.max( windowStart, rawWindowEnd - ( rawWindowEnd - windowStart ) * 0.25 );
			let bestIdx = - 1;
			let bestScore = - 1;

			for ( let k = scanStartIdx; k < numSamples; k ++ ) {

				const tk = times[ k ];
				if ( tk > rawWindowEnd + TIME_EPSILON || tk >= endTime - endGuard ) break;
				if ( tk < lateStart - TIME_EPSILON ) continue;

				if ( scores[ k ] > bestScore ) {

					bestScore = scores[ k ];
					bestIdx = k;

				}

			}

			if ( bestIdx !== - 1 && bestScore > 1e-4 ) {

				chosenTime = _clamp( times[ bestIdx ], windowStart, rawWindowEnd );
				chosenEnergy = bestScore;

			} else {

				chosenTime = rawWindowEnd;
				const fallbackSample = audioDriver.evaluate( chosenTime, scratch ) || scratch;
				const fbOnset = Number.isFinite( fallbackSample.onset ) ? _clamp( fallbackSample.onset, 0, 1 ) : 0;
				const fbBass = Number.isFinite( fallbackSample.bass ) ? _clamp( fallbackSample.bass, 0, 1 ) : 0;
				chosenEnergy = _clamp( Math.max( fbOnset, fbOnset * onsetWeight + fbBass * bassWeight ), 0, 1 );

			}

		}

		if ( chosenTime <= lastCutTime + TIME_EPSILON || chosenTime >= endTime - endGuard ) {

			break;

		}

		const cutNum = cuts.length;
		const nextCameraId = _selectNextCamera(
			cleanCameraIds,
			selectionMode,
			cutNum,
			prevCameraId,
			chosenEnergy,
			baseWeights,
			rng
		);

		cuts.push( {
			time: chosenTime,
			cameraId: nextCameraId,
			transition,
			transitionDuration,
			label: `${ labelPrefix } ${ String( cutNum + 1 ).padStart( 2, '0' ) } (${ nextCameraId })`,
			triggerEnergy: chosenEnergy
		} );

		lastCutTime = chosenTime;
		prevCameraId = nextCameraId;

	}

	return cuts;

}

export {
	CUT_TRANSITIONS,
	MultiCamSwitcher,
	autoCutToAudio
};
