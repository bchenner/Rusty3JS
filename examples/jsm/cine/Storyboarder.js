/**
 * Production Storyboard & Shot Sheet generator for Rusty3JS cinema pipelines.
 *
 * Consumes `ShotManifest` objects (from `../offline/ShotManifest.js`) or arrays of
 * shot definitions to plan deterministic keyframe panels, attach rendered still frames,
 * serialize storyboard metadata to JSON, and emit self-contained dark-cinema HTML
 * storyboards and standalone vector SVG contact sheets with zero external dependencies.
 *
 * @module Storyboarder
 */

import { validateShotManifest } from '../offline/ShotManifest.js';

const DEFAULT_ASPECT_RATIO = 16 / 9;
const DEFAULT_FPS = 30;
const DEFAULT_FRAMES_PER_SHOT = 3;
const DEFAULT_COLUMNS = 3;

/**
 * Zero-pads a non-negative integer to at least two digits.
 *
 * @private
 * @param {number} n - Non-negative integer.
 * @return {string} Two-or-more digit zero-padded string.
 */
function _pad2( n ) {

	return n < 10 ? '0' + n : String( n );

}

/**
 * Zero-pads a non-negative integer to at least four digits for frame callouts.
 *
 * @private
 * @param {number} n - Non-negative integer.
 * @return {string} Four-or-more digit zero-padded string.
 */
function _pad4( n ) {

	return String( n ).padStart( 4, '0' );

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
 * Deep-clones plain JSON-compatible values.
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
 * Escapes special HTML / XML characters (`&`, `<`, `>`, `"`, `'`) safely.
 *
 * @private
 * @param {any} value - Input value.
 * @return {string} Escaped string safe for HTML/SVG text nodes and attribute values.
 */
function _escapeMarkup( value ) {

	if ( value === undefined || value === null ) return '';

	return String( value )
		.replace( /&/g, '&amp;' )
		.replace( /</g, '&lt;' )
		.replace( />/g, '&gt;' )
		.replace( /"/g, '&quot;' )
		.replace( /'/g, '&#39;' );

}

/**
 * Validates an image URI/path string, rejecting dangerous script protocols while
 * permitting file paths, relative URIs, HTTP(S), and `data:image/...` URIs.
 *
 * @private
 * @param {any} uri - Candidate image source string.
 * @return {?string} Safe trimmed URI string or `null`.
 */
function _sanitizeImageSrc( uri ) {

	if ( typeof uri !== 'string' ) return null;

	const trimmed = uri.trim();
	if ( trimmed.length === 0 ) return null;

	if ( /^\s*(javascript|vbscript|data:\s*text\/html)/i.test( trimmed ) ) {

		return null;

	}

	return trimmed;

}

/**
 * Formats a look preset (string key or custom preset object) into a short display label.
 *
 * @private
 * @param {(string|Object|null)} lookPreset - Look preset string or object.
 * @return {string} Display label or empty string.
 */
function _formatLookLabel( lookPreset ) {

	if ( typeof lookPreset === 'string' ) return lookPreset;

	if ( _isPlainObject( lookPreset ) ) {

		if ( typeof lookPreset.label === 'string' && lookPreset.label.length > 0 ) return lookPreset.label;
		if ( typeof lookPreset.name === 'string' && lookPreset.name.length > 0 ) return lookPreset.name;

		return 'CUSTOM_LOOK';

	}

	return '';

}

/**
 * Builds concise camera metadata badge strings from a camera specification object.
 *
 * @private
 * @param {?Object} cameraSpec - Shot camera specification.
 * @return {Array<string>} Formatted badge strings (e.g. `[ '40mm', 'f/1.8', 'ANAMORPHIC_2X' ]`).
 */
function _formatCameraBadges( cameraSpec ) {

	if ( ! _isPlainObject( cameraSpec ) ) return [];

	const badges = [];

	if ( typeof cameraSpec.focalLength === 'number' && Number.isFinite( cameraSpec.focalLength ) ) {

		badges.push( `${ cameraSpec.focalLength }mm` );

	}

	if ( typeof cameraSpec.fStop === 'number' && Number.isFinite( cameraSpec.fStop ) ) {

		badges.push( `f/${ cameraSpec.fStop }` );

	}

	const sensorPreset = cameraSpec.preset || cameraSpec.sensorPreset;

	if ( typeof sensorPreset === 'string' && sensorPreset.length > 0 ) {

		badges.push( sensorPreset );

	}

	if ( typeof cameraSpec.focusDistance === 'number' && Number.isFinite( cameraSpec.focusDistance ) ) {

		badges.push( `${ cameraSpec.focusDistance }m` );

	}

	if ( cameraSpec.rail ) badges.push( 'RAIL' );
	if ( cameraSpec.crane ) badges.push( 'CRANE' );
	if ( cameraSpec.handheld ) badges.push( 'HANDHELD' );

	return badges;

}

/**
 * Truncates text cleanly to `maxLen` characters with an ASCII ellipsis suffix.
 *
 * @private
 * @param {string} text - Input string.
 * @param {number} maxLen - Maximum output length.
 * @return {string} Truncated string.
 */
function _truncateText( text, maxLen ) {

	if ( typeof text !== 'string' ) return '';
	if ( text.length <= maxLen ) return text;

	return text.slice( 0, Math.max( 1, maxLen - 3 ) ) + '...';

}

/**
 * Formats a frame index into a deterministic zero-padded SMPTE-style `'HH:MM:SS:FF'` timecode string.
 *
 * @param {number} frameIndex - Zero-based timeline frame index.
 * @param {number} [fps=30] - Timeline frame rate in frames per second.
 * @return {string} Formatted `'HH:MM:SS:FF'` timecode string.
 */
function formatTimecode( frameIndex, fps = DEFAULT_FPS ) {

	if ( typeof frameIndex !== 'number' || ! Number.isFinite( frameIndex ) ) {

		throw new RangeError( `Storyboarder.formatTimecode: frameIndex must be a finite number (received ${ frameIndex }).` );

	}

	if ( typeof fps !== 'number' || ! Number.isFinite( fps ) || fps <= 0 ) {

		throw new RangeError( `Storyboarder.formatTimecode: fps must be a positive finite number (received ${ fps }).` );

	}

	const totalFrames = Math.max( 0, Math.floor( frameIndex ) );
	const rate = Math.max( 1, Math.round( fps ) );

	const ff = totalFrames % rate;
	const totalSeconds = Math.floor( totalFrames / rate );
	const ss = totalSeconds % 60;
	const totalMinutes = Math.floor( totalSeconds / 60 );
	const mm = totalMinutes % 60;
	const hh = Math.floor( totalMinutes / 60 );

	return `${ _pad2( hh ) }:${ _pad2( mm ) }:${ _pad2( ss ) }:${ _pad2( ff ) }`;

}

/**
 * Extracts notes from a raw or normalized shot object.
 *
 * @private
 * @param {Object} shot - Shot definition object.
 * @param {?Object} [rawShot=null] - Original raw shot object (if available prior to manifest normalization).
 * @return {string} Notes string.
 */
function _extractShotNotes( shot, rawShot = null ) {

	if ( rawShot && typeof rawShot.notes === 'string' ) return rawShot.notes;
	if ( rawShot && typeof rawShot.description === 'string' ) return rawShot.description;
	if ( typeof shot.notes === 'string' ) return shot.notes;
	if ( typeof shot.description === 'string' ) return shot.description;

	if ( _isPlainObject( shot.meta ) ) {

		if ( typeof shot.meta.notes === 'string' ) return shot.meta.notes;
		if ( typeof shot.meta.description === 'string' ) return shot.meta.description;

	}

	return '';

}

/**
 * Normalizes a raw `ShotManifest`, validated `ShotManifest`, serialized storyboard object,
 * or array of shot definitions into a uniform internal storyboard sequence model.
 *
 * @private
 * @param {(Object|Array<Object>)} manifestOrShots - Manifest object or shot list.
 * @param {Object} options - Storyboarder constructor options.
 * @return {Object} Normalized storyboard metadata and shots.
 */
function _normalizeInput( manifestOrShots, options ) {

	let source = manifestOrShots;

	// Unwrap validateShotManifest() return object if passed directly
	if ( _isPlainObject( source ) && source.valid === true && _isPlainObject( source.normalized ) ) {

		source = source.normalized;

	}

	let rawShots = null;
	let normalizedManifest = null;
	let fallbackFps = DEFAULT_FPS;
	let fallbackWidth = null;
	let fallbackHeight = null;
	let fallbackName = '';

	if ( Array.isArray( source ) ) {

		rawShots = source;

	} else if ( _isPlainObject( source ) && Array.isArray( source.shots ) ) {

		rawShots = source.shots;

		if ( typeof source.name === 'string' ) fallbackName = source.name;
		if ( typeof source.fps === 'number' && Number.isFinite( source.fps ) && source.fps > 0 ) fallbackFps = source.fps;
		if ( Number.isInteger( source.width ) && source.width > 0 ) fallbackWidth = source.width;
		if ( Number.isInteger( source.height ) && source.height > 0 ) fallbackHeight = source.height;

		const isAlreadyNormalized =
			Number.isInteger( source.durationInFrames ) &&
			source.shots.length > 0 &&
			_isPlainObject( source.shots[ 0 ] ) &&
			Number.isInteger( source.shots[ 0 ].startFrame ) &&
			Number.isInteger( source.shots[ 0 ].endFrame );

		const looksLikeFullManifest =
			! isAlreadyNormalized &&
			typeof source.name === 'string' &&
			Number.isInteger( source.width ) &&
			Number.isInteger( source.height ) &&
			typeof source.fps === 'number' &&
			source.shots.length > 0 &&
			_isPlainObject( source.shots[ 0 ] ) &&
			Number.isInteger( source.shots[ 0 ].durationFrames );

		if ( isAlreadyNormalized ) {

			normalizedManifest = source;

		} else if ( looksLikeFullManifest ) {

			const validation = validateShotManifest( source );

			if ( ! validation.valid || ! validation.normalized ) {

				throw new Error( `Storyboarder: Invalid ShotManifest — ${ validation.errors.join( '; ' ) }` );

			}

			normalizedManifest = validation.normalized;
			fallbackName = normalizedManifest.name;
			fallbackFps = normalizedManifest.fps;
			fallbackWidth = normalizedManifest.width;
			fallbackHeight = normalizedManifest.height;

		}

	} else {

		throw new TypeError( 'Storyboarder: Expected a ShotManifest object or an array of shot definitions.' );

	}

	const fps = options.fps !== undefined ? options.fps : fallbackFps;

	if ( typeof fps !== 'number' || ! Number.isFinite( fps ) || fps <= 0 ) {

		throw new RangeError( `Storyboarder: fps must be a positive finite number (received ${ fps }).` );

	}

	const shotsSource = normalizedManifest ? normalizedManifest.shots : rawShots;
	const shots = [];
	let frameCursor = 0;

	for ( let i = 0; i < shotsSource.length; i ++ ) {

		const shot = shotsSource[ i ];
		const rawShot = rawShots && rawShots[ i ] ? rawShots[ i ] : shot;

		if ( ! _isPlainObject( shot ) ) {

			throw new TypeError( `Storyboarder: shots[${ i }] must be a plain object.` );

		}

		const id = typeof shot.id === 'string' && shot.id.trim().length > 0
			? shot.id.trim()
			: `shot_${ _pad2( i + 1 ) }`;

		let frames;

		if ( Number.isInteger( shot.durationFrames ) && shot.durationFrames > 0 ) {

			frames = shot.durationFrames;

		} else if ( Number.isInteger( shot.frames ) && shot.frames > 0 ) {

			frames = shot.frames;

		} else if ( Number.isInteger( shot.startFrame ) && Number.isInteger( shot.endFrame ) && shot.endFrame >= shot.startFrame ) {

			frames = shot.endFrame - shot.startFrame + 1;

		} else {

			throw new RangeError( `Storyboarder: Shot "${ id }" requires a positive integer durationFrames or frames count.` );

		}

		const startFrame = Number.isInteger( shot.startFrame ) && shot.startFrame >= 0
			? shot.startFrame
			: frameCursor;

		const endFrame = Number.isInteger( shot.endFrame ) && shot.endFrame >= startFrame
			? shot.endFrame
			: startFrame + frames - 1;

		frameCursor = Math.max( frameCursor, endFrame + 1 );

		const cameraRaw = shot.camera !== undefined && shot.camera !== null
			? shot.camera
			: ( shot.cameraSpec !== undefined && shot.cameraSpec !== null ? shot.cameraSpec : null );

		const lookRaw = shot.look !== undefined && shot.look !== null
			? shot.look
			: ( shot.lookPreset !== undefined && shot.lookPreset !== null ? shot.lookPreset : null );

		const notes = _extractShotNotes( shot, rawShot );
		const customLabel = typeof rawShot.label === 'string' && rawShot.label.trim().length > 0
			? rawShot.label.trim()
			: ( _isPlainObject( shot.meta ) && typeof shot.meta.label === 'string' ? shot.meta.label.trim() : '' );

		shots.push( {
			id,
			shotIndex: i,
			startFrame,
			endFrame,
			frames,
			durationFrames: frames,
			startTime: startFrame / fps,
			endTime: ( endFrame + 1 ) / fps,
			durationSeconds: frames / fps,
			cameraSpec: cameraRaw !== null ? _cloneJson( cameraRaw ) : null,
			lookPreset: lookRaw !== null ? _cloneJson( lookRaw ) : null,
			notes,
			label: customLabel,
			set: typeof shot.set === 'string' ? shot.set : null,
			stepFps: typeof shot.stepFps === 'number' && Number.isFinite( shot.stepFps ) ? shot.stepFps : null,
			layers: Array.isArray( shot.layers ) ? _cloneJson( shot.layers ) : [],
			variants: _isPlainObject( shot.variants ) ? _cloneJson( shot.variants ) : {},
			meta: _isPlainObject( shot.meta ) ? _cloneJson( shot.meta ) : null
		} );

	}

	const sourceMeta = _isPlainObject( source ) ? source : {};
	const totalFrames = normalizedManifest && Number.isInteger( normalizedManifest.durationInFrames )
		? normalizedManifest.durationInFrames
		: frameCursor;

	const aspectRatio = options.aspectRatio !== undefined
		? options.aspectRatio
		: ( typeof sourceMeta.aspectRatio === 'number' && Number.isFinite( sourceMeta.aspectRatio ) && sourceMeta.aspectRatio > 0
			? sourceMeta.aspectRatio
			: ( fallbackWidth && fallbackHeight ? fallbackWidth / fallbackHeight : DEFAULT_ASPECT_RATIO ) );

	const width = fallbackWidth || 1920;
	const height = fallbackHeight || Math.max( 1, Math.round( width / aspectRatio ) );

	const title = options.title !== undefined
		? String( options.title )
		: ( typeof sourceMeta.title === 'string' && sourceMeta.title.length > 0
			? sourceMeta.title
			: ( fallbackName || 'Storyboard' ) );

	const project = options.project !== undefined
		? String( options.project )
		: ( typeof sourceMeta.project === 'string'
			? sourceMeta.project
			: fallbackName );

	const director = options.director !== undefined
		? String( options.director )
		: ( typeof sourceMeta.director === 'string' ? sourceMeta.director : '' );

	const framesPerShot = options.framesPerShot !== undefined
		? options.framesPerShot
		: ( Number.isInteger( sourceMeta.framesPerShot ) ? sourceMeta.framesPerShot : DEFAULT_FRAMES_PER_SHOT );

	const columns = options.columns !== undefined
		? options.columns
		: ( Number.isInteger( sourceMeta.columns ) ? sourceMeta.columns : DEFAULT_COLUMNS );

	return {
		title,
		project,
		director,
		fps,
		width,
		height,
		aspectRatio,
		framesPerShot,
		columns,
		totalFrames,
		durationSeconds: totalFrames / fps,
		shots,
		initialFrames: _isPlainObject( sourceMeta.frames ) ? sourceMeta.frames : null
	};

}

/**
 * Computes the descriptive beat label for panel `panelIndex` out of `framesPerShot`.
 *
 * @private
 * @param {number} panelIndex - Zero-based panel index within the shot.
 * @param {number} framesPerShot - Total panels planned per shot.
 * @return {string} Beat label (e.g. `'START'`, `'MID'`, `'END'`, `'KEY'`, `'BEAT 2'`).
 */
function _panelBeatLabel( panelIndex, framesPerShot ) {

	if ( framesPerShot === 1 ) return 'KEY';
	if ( panelIndex === 0 ) return 'START';
	if ( panelIndex === framesPerShot - 1 ) return 'END';
	if ( framesPerShot % 2 === 1 && panelIndex === ( framesPerShot - 1 ) / 2 ) return 'MID';

	return `BEAT ${ panelIndex + 1 }`;

}

/**
 * Production Storyboard & Shot Sheet generator for Rusty3JS multi-shot cinema manifests.
 *
 * Plans deterministic keyframe panels per shot, attaches rendered still frames (file paths,
 * relative URIs, or base64 data URIs), exports structured JSON metadata, and generates
 * print-ready dark-cinema HTML storyboards and standalone vector SVG contact sheets.
 */
class Storyboarder {

	/**
	 * Constructs a new storyboard generator from a `ShotManifest` or array of shot definitions.
	 *
	 * @param {(Object|Array<Object>)} manifestOrShots - Raw or normalized `ShotManifest`, serialized storyboard JSON, or array of shot definitions.
	 * @param {Object} [options={}] - Storyboard layout and metadata options.
	 * @param {string} [options.title] - Document title (defaults to manifest name or `'Storyboard'`).
	 * @param {string} [options.project] - Project / production name.
	 * @param {string} [options.director] - Director name displayed on the sheet header.
	 * @param {number} [options.framesPerShot=3] - Number of keyframe panels planned per shot (`3` = start/mid/end).
	 * @param {number} [options.columns=3] - Grid column count in HTML and SVG contact sheet layouts.
	 * @param {number} [options.aspectRatio] - Frame viewport aspect ratio (defaults to manifest `width / height` or `16 / 9`).
	 * @param {number} [options.fps] - Optional frame rate override (defaults to manifest `fps` or `30`).
	 */
	constructor( manifestOrShots, options = {} ) {

		const opts = options || {};
		const norm = _normalizeInput( manifestOrShots, opts );

		if ( ! Number.isInteger( norm.framesPerShot ) || norm.framesPerShot < 1 ) {

			throw new RangeError( `Storyboarder: framesPerShot must be a positive integer (received ${ norm.framesPerShot }).` );

		}

		if ( ! Number.isInteger( norm.columns ) || norm.columns < 1 ) {

			throw new RangeError( `Storyboarder: columns must be a positive integer (received ${ norm.columns }).` );

		}

		if ( typeof norm.aspectRatio !== 'number' || ! Number.isFinite( norm.aspectRatio ) || norm.aspectRatio <= 0 ) {

			throw new RangeError( `Storyboarder: aspectRatio must be a positive finite number (received ${ norm.aspectRatio }).` );

		}

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isStoryboarder = true;

		/**
		 * Storyboard sheet title.
		 *
		 * @type {string}
		 */
		this.title = norm.title;

		/**
		 * Production / project name.
		 *
		 * @type {string}
		 */
		this.project = norm.project;

		/**
		 * Director credit shown in sheet headers.
		 *
		 * @type {string}
		 */
		this.director = norm.director;

		/**
		 * Sequence frame rate in frames per second.
		 *
		 * @type {number}
		 */
		this.fps = norm.fps;

		/**
		 * Nominal frame width in pixels.
		 *
		 * @type {number}
		 */
		this.width = norm.width;

		/**
		 * Nominal frame height in pixels.
		 *
		 * @type {number}
		 */
		this.height = norm.height;

		/**
		 * Viewport frame aspect ratio (`width / height`).
		 *
		 * @type {number}
		 */
		this.aspectRatio = norm.aspectRatio;

		/**
		 * Number of sampled panels per shot.
		 *
		 * @type {number}
		 */
		this.framesPerShot = norm.framesPerShot;

		/**
		 * Default grid columns for HTML and SVG outputs.
		 *
		 * @type {number}
		 */
		this.columns = norm.columns;

		/**
		 * Normalized shot sequence definitions.
		 *
		 * @type {Array<Object>}
		 */
		this.shots = norm.shots;

		/**
		 * Total frame count across all shots.
		 *
		 * @type {number}
		 */
		this.totalFrames = norm.totalFrames;

		/**
		 * Total sequence runtime in seconds.
		 *
		 * @type {number}
		 */
		this.durationSeconds = norm.durationSeconds;

		/**
		 * Attached frame image map (`shotId:frame` or `shotIndex:panelIndex` -> URI).
		 *
		 * @private
		 * @type {Map<string, string>}
		 */
		this._frames = new Map();

		if ( norm.initialFrames ) {

			this.attachFrames( norm.initialFrames );

		}

	}

	/**
	 * Plans exact deterministic sample frame indices for every shot in the sequence.
	 *
	 * When `framesPerShot === 3`, selects `[ start, mid, end ]` across `[ startFrame, startFrame + frames - 1 ]`.
	 * For any `N >= 2`, evenly spaces `N` frames across `[ startFrame, startFrame + frames - 1 ]`.
	 * For `N === 1`, selects `startFrame`.
	 *
	 * @return {Array<{
	 *   shotId: string,
	 *   shotIndex: number,
	 *   panelIndex: number,
	 *   frame: number,
	 *   timeSeconds: number,
	 *   timecode: string,
	 *   label: string,
	 *   cameraSpec: ?Object,
	 *   lookPreset: (string|Object|null),
	 *   notes: string
	 * }>} Ordered storyboard panel definitions.
	 */
	planKeyframes() {

		const panels = [];
		const n = this.framesPerShot;

		for ( let s = 0; s < this.shots.length; s ++ ) {

			const shot = this.shots[ s ];
			const span = Math.max( 0, shot.frames - 1 );

			for ( let k = 0; k < n; k ++ ) {

				const offset = n === 1 ? 0 : Math.round( ( k / ( n - 1 ) ) * span );
				const frame = shot.startFrame + offset;
				const timeSeconds = frame / this.fps;
				const timecode = formatTimecode( frame, this.fps );
				const label = _panelBeatLabel( k, n );

				panels.push( {
					shotId: shot.id,
					shotIndex: s,
					panelIndex: k,
					frame,
					timeSeconds,
					timecode,
					label,
					cameraSpec: shot.cameraSpec !== null ? _cloneJson( shot.cameraSpec ) : null,
					lookPreset: shot.lookPreset !== null ? _cloneJson( shot.lookPreset ) : null,
					notes: shot.notes
				} );

			}

		}

		return panels;

	}

	/**
	 * Attaches image sources (file paths, relative URIs, or `data:image/...;base64,...` strings)
	 * keyed by `${shotId}:${frame}` or `${shotIndex}:${panelIndex}`.
	 *
	 * @param {(Object<string, string>|Map<string, string>)} frameMap - Key-to-image-URI mapping.
	 * @return {Storyboarder} A reference to this storyboarder.
	 */
	attachFrames( frameMap ) {

		if ( frameMap === undefined || frameMap === null ) return this;

		if ( frameMap instanceof Map ) {

			for ( const [ key, value ] of frameMap.entries() ) {

				const safe = _sanitizeImageSrc( value );

				if ( safe !== null ) {

					this._frames.set( String( key ), safe );

				}

			}

			return this;

		}

		if ( _isPlainObject( frameMap ) ) {

			const keys = Object.keys( frameMap );

			for ( let i = 0; i < keys.length; i ++ ) {

				const key = keys[ i ];
				const safe = _sanitizeImageSrc( frameMap[ key ] );

				if ( safe !== null ) {

					this._frames.set( key, safe );

				}

			}

			return this;

		}

		throw new TypeError( 'Storyboarder.attachFrames: frameMap must be a plain object or Map.' );

	}

	/**
	 * Resolves the attached image source URI for a planned panel, checking
	 * `${shotId}:${frame}`, `${shotIndex}:${panelIndex}`, `${shotId}:${panelIndex}`,
	 * and `${frame}` in priority order.
	 *
	 * @param {Object} panel - Panel object from {@link Storyboarder#planKeyframes}.
	 * @return {?string} Attached image source URI or `null` if no image is attached.
	 */
	getAttachedFrame( panel ) {

		if ( ! panel ) return null;

		const keyShotFrame = `${ panel.shotId }:${ panel.frame }`;
		if ( this._frames.has( keyShotFrame ) ) return this._frames.get( keyShotFrame );

		const keyIndexPanel = `${ panel.shotIndex }:${ panel.panelIndex }`;
		if ( this._frames.has( keyIndexPanel ) ) return this._frames.get( keyIndexPanel );

		const keyShotPanel = `${ panel.shotId }:${ panel.panelIndex }`;
		if ( this._frames.has( keyShotPanel ) ) return this._frames.get( keyShotPanel );

		const keyFrame = String( panel.frame );
		if ( this._frames.has( keyFrame ) ) return this._frames.get( keyFrame );

		return null;

	}

	/**
	 * Serializes full storyboard sheet metadata, shot list, planned panels, and attached
	 * frame mappings to a JSON-compatible plain object.
	 *
	 * @return {Object} JSON-serializable storyboard sheet object.
	 */
	toJSON() {

		const plannedPanels = this.planKeyframes();
		const panels = plannedPanels.map( ( panel ) => ( {
			...panel,
			image: this.getAttachedFrame( panel )
		} ) );

		const framesObj = {};

		for ( const [ key, value ] of this._frames.entries() ) {

			framesObj[ key ] = value;

		}

		return {
			title: this.title,
			project: this.project,
			director: this.director,
			fps: this.fps,
			width: this.width,
			height: this.height,
			aspectRatio: this.aspectRatio,
			framesPerShot: this.framesPerShot,
			columns: this.columns,
			totalShots: this.shots.length,
			totalFrames: this.totalFrames,
			durationSeconds: this.durationSeconds,
			durationTimecode: formatTimecode( this.totalFrames, this.fps ),
			shots: this.shots.map( ( shot ) => _cloneJson( shot ) ),
			panels,
			frames: framesObj
		};

	}

	/**
	 * Generates a complete, self-contained, print-ready dark-cinema HTML5 Storyboard document.
	 *
	 * Includes a responsive CSS grid, shot header ribbons, timecode pills, focal-length / f-stop /
	 * look metadata badges, runtime summary, and clean slate placeholder cards for panels without
	 * attached frame images. All text and attributes are HTML-escaped safely.
	 *
	 * @param {Object} [options={}] - HTML rendering options.
	 * @param {number} [options.columns] - Grid column override (defaults to `this.columns`).
	 * @param {string} [options.title] - Optional title override.
	 * @param {boolean} [options.showNotes=true] - Whether to display shot notes in panel cards.
	 * @return {string} Complete standalone HTML5 document string.
	 */
	generateHTML( options = {} ) {

		const opts = options || {};
		const columns = Number.isInteger( opts.columns ) && opts.columns > 0 ? opts.columns : this.columns;
		const title = opts.title !== undefined ? String( opts.title ) : this.title;
		const showNotes = opts.showNotes !== undefined ? Boolean( opts.showNotes ) : true;

		const panels = this.planKeyframes();
		const panelsByShot = new Map();

		for ( let i = 0; i < panels.length; i ++ ) {

			const p = panels[ i ];
			let list = panelsByShot.get( p.shotIndex );

			if ( ! list ) {

				list = [];
				panelsByShot.set( p.shotIndex, list );

			}

			list.push( p );

		}

		const aspectCss = this.aspectRatio.toFixed( 4 );
		const runtimeTC = formatTimecode( this.totalFrames, this.fps );
		const runtimeSec = this.durationSeconds.toFixed( 2 );

		const shotSections = [];

		for ( let s = 0; s < this.shots.length; s ++ ) {

			const shot = this.shots[ s ];
			const shotPanels = panelsByShot.get( s ) || [];
			const shotStartTC = formatTimecode( shot.startFrame, this.fps );
			const shotEndTC = formatTimecode( shot.endFrame, this.fps );
			const cameraBadges = _formatCameraBadges( shot.cameraSpec );
			const lookLabel = _formatLookLabel( shot.lookPreset );

			const badgeParts = [];

			for ( let b = 0; b < cameraBadges.length; b ++ ) {

				badgeParts.push( `<span class="badge badge-cam">${ _escapeMarkup( cameraBadges[ b ] ) }</span>` );

			}

			if ( lookLabel.length > 0 ) {

				badgeParts.push( `<span class="badge badge-look">${ _escapeMarkup( lookLabel ) }</span>` );

			}

			if ( shot.set ) {

				badgeParts.push( `<span class="badge badge-set">${ _escapeMarkup( shot.set ) }</span>` );

			}

			if ( shot.stepFps ) {

				badgeParts.push( `<span class="badge badge-step">${ _escapeMarkup( `${ shot.stepFps }fps STEP` ) }</span>` );

			}

			const cardParts = [];

			for ( let k = 0; k < shotPanels.length; k ++ ) {

				const panel = shotPanels[ k ];
				const imgSrc = this.getAttachedFrame( panel );
				const frameLabel = `F${ _pad4( panel.frame ) }`;

				let viewportHtml;

				if ( imgSrc !== null ) {

					const altText = `${ panel.shotId } ${ panel.label } ${ frameLabel }`;
					viewportHtml = `<img class="frame-img" src="${ _escapeMarkup( imgSrc ) }" alt="${ _escapeMarkup( altText ) }" loading="lazy">`;

				} else {

					viewportHtml = [
						'<div class="frame-placeholder" aria-label="Unattached storyboard slate">',
						'	<div class="slate-guides"></div>',
						`	<div class="slate-id">${ _escapeMarkup( panel.shotId ) }</div>`,
						`	<div class="slate-meta">${ _escapeMarkup( panel.label ) } &middot; ${ _escapeMarkup( frameLabel ) }</div>`,
						`	<div class="slate-tc">${ _escapeMarkup( panel.timecode ) }</div>`,
						'</div>'
					].join( '\n' );

				}

				const notesHtml = showNotes && panel.notes.length > 0
					? `<p class="panel-notes">${ _escapeMarkup( panel.notes ) }</p>`
					: '';

				cardParts.push( [
					'<article class="panel-card">',
					'	<div class="panel-viewport">',
					`		${ viewportHtml }`,
					`		<span class="pill pill-beat">${ _escapeMarkup( panel.label ) }</span>`,
					`		<span class="pill pill-tc">${ _escapeMarkup( panel.timecode ) }</span>`,
					'	</div>',
					'	<div class="panel-footer">',
					'		<div class="panel-row">',
					`			<span class="panel-frame">${ _escapeMarkup( frameLabel ) }</span>`,
					`			<span class="panel-time">${ _escapeMarkup( `${ panel.timeSeconds.toFixed( 2 ) }s` ) }</span>`,
					'		</div>',
					notesHtml ? `		${ notesHtml }` : '',
					'	</div>',
					'</article>'
				].filter( Boolean ).join( '\n' ) );

			}

			const shotNotesRibbon = showNotes && shot.notes.length > 0
				? `<div class="shot-notes">${ _escapeMarkup( shot.notes ) }</div>`
				: '';

			shotSections.push( [
				`<section class="shot-section" data-shot-id="${ _escapeMarkup( shot.id ) }">`,
				'	<header class="shot-ribbon">',
				'		<div class="shot-ribbon-left">',
				`			<span class="shot-num">SHOT ${ _pad2( s + 1 ) }</span>`,
				`			<h2 class="shot-id">${ _escapeMarkup( shot.id ) }</h2>`,
				`			<span class="shot-range">F${ _pad4( shot.startFrame ) }&ndash;F${ _pad4( shot.endFrame ) } (${ shot.frames }f &middot; ${ shot.durationSeconds.toFixed( 2 ) }s)</span>`,
				`			<span class="pill pill-tc-inline">${ _escapeMarkup( shotStartTC ) } &ndash; ${ _escapeMarkup( shotEndTC ) }</span>`,
				'		</div>',
				`		<div class="shot-badges">${ badgeParts.join( '' ) }</div>`,
				'	</header>',
				shotNotesRibbon ? `	${ shotNotesRibbon }` : '',
				'	<div class="panel-grid">',
				cardParts.join( '\n' ),
				'	</div>',
				'</section>'
			].filter( Boolean ).join( '\n' ) );

		}

		const subtitleBits = [];
		if ( this.project.length > 0 ) subtitleBits.push( `<span>Project: <strong>${ _escapeMarkup( this.project ) }</strong></span>` );
		if ( this.director.length > 0 ) subtitleBits.push( `<span>Director: <strong>${ _escapeMarkup( this.director ) }</strong></span>` );

		return [
			'<!DOCTYPE html>',
			'<html lang="en">',
			'<head>',
			'<meta charset="utf-8">',
			'<meta name="viewport" content="width=device-width, initial-scale=1">',
			`<title>${ _escapeMarkup( title ) } &mdash; Storyboard</title>`,
			'<style>',
			':root {',
			'	--bg: #0b0d12;',
			'	--surface: #141821;',
			'	--surface-2: #1b212e;',
			'	--border: #273043;',
			'	--text: #eef2f8;',
			'	--muted: #9aa7bd;',
			'	--accent: #f5b942;',
			'	--cyan: #57c7ff;',
			'	--purple: #b78bfa;',
			`	--cols: ${ columns };`,
			`	--aspect: ${ aspectCss };`,
			'}',
			'* { box-sizing: border-box; }',
			'html, body { margin: 0; padding: 0; background: var(--bg); color: var(--text); font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; line-height: 1.45; }',
			'.sheet { max-width: 1440px; margin: 0 auto; padding: 28px 24px 48px; }',
			'.sheet-header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-end; gap: 16px; padding-bottom: 18px; margin-bottom: 28px; border-bottom: 1px solid var(--border); }',
			'.sheet-title { margin: 0 0 6px; font-size: 26px; font-weight: 700; letter-spacing: 0.02em; }',
			'.sheet-credits { display: flex; flex-wrap: wrap; gap: 16px; font-size: 13px; color: var(--muted); }',
			'.sheet-credits strong { color: var(--text); font-weight: 600; }',
			'.runtime-summary { display: flex; flex-wrap: wrap; gap: 10px; }',
			'.stat-box { background: var(--surface); border: 1px solid var(--border); border-radius: 6px; padding: 8px 12px; min-width: 96px; }',
			'.stat-label { display: block; font-size: 10px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); }',
			'.stat-value { display: block; font-size: 14px; font-weight: 600; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: var(--text); }',
			'.shot-section { margin-bottom: 30px; break-inside: avoid; }',
			'.shot-ribbon { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; background: linear-gradient(90deg, var(--surface-2), var(--surface)); border: 1px solid var(--border); border-left: 4px solid var(--accent); border-radius: 8px; padding: 10px 14px; margin-bottom: 12px; }',
			'.shot-ribbon-left { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }',
			'.shot-num { font-size: 11px; font-weight: 700; letter-spacing: 0.08em; color: #0b0d12; background: var(--accent); padding: 2px 8px; border-radius: 4px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }',
			'.shot-id { margin: 0; font-size: 15px; font-weight: 600; }',
			'.shot-range { font-size: 12px; color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }',
			'.shot-badges { display: flex; flex-wrap: wrap; gap: 6px; }',
			'.badge { font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--border); background: var(--bg); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }',
			'.badge-cam { color: var(--cyan); border-color: rgba(87, 199, 255, 0.35); }',
			'.badge-look { color: var(--accent); border-color: rgba(245, 185, 66, 0.35); }',
			'.badge-set { color: var(--purple); border-color: rgba(183, 139, 250, 0.35); }',
			'.badge-step { color: #ff8aa8; border-color: rgba(255, 138, 168, 0.35); }',
			'.shot-notes { font-size: 13px; color: var(--muted); margin: -4px 0 12px 6px; }',
			'.panel-grid { display: grid; grid-template-columns: repeat(var(--cols), minmax(0, 1fr)); gap: 14px; }',
			'@media (max-width: 960px) { .panel-grid { grid-template-columns: repeat(min(2, var(--cols)), minmax(0, 1fr)); } }',
			'@media (max-width: 580px) { .panel-grid { grid-template-columns: 1fr; } }',
			'.panel-card { background: var(--surface); border: 1px solid var(--border); border-radius: 8px; overflow: hidden; break-inside: avoid; display: flex; flex-direction: column; }',
			'.panel-viewport { position: relative; width: 100%; aspect-ratio: var(--aspect); background: #07090d; overflow: hidden; }',
			'.frame-img { width: 100%; height: 100%; object-fit: cover; display: block; }',
			'.frame-placeholder { position: relative; width: 100%; height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; background: radial-gradient(circle at center, #181f2d 0%, #0a0d13 100%); color: var(--muted); text-align: center; padding: 12px; }',
			'.slate-guides { position: absolute; inset: 10px; border: 1px dashed rgba(154, 167, 189, 0.22); pointer-events: none; }',
			'.slate-id { font-size: 13px; font-weight: 600; color: var(--text); opacity: 0.9; }',
			'.slate-meta { font-size: 11px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: var(--accent); }',
			'.slate-tc { font-size: 11px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: var(--muted); }',
			'.pill { font-size: 10px; font-weight: 700; letter-spacing: 0.05em; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; padding: 2px 7px; border-radius: 4px; }',
			'.pill-beat { position: absolute; top: 8px; left: 8px; background: rgba(11, 13, 18, 0.84); color: var(--accent); border: 1px solid rgba(245, 185, 66, 0.45); }',
			'.pill-tc { position: absolute; bottom: 8px; right: 8px; background: rgba(11, 13, 18, 0.88); color: var(--text); border: 1px solid rgba(255, 255, 255, 0.16); }',
			'.pill-tc-inline { background: var(--bg); color: var(--text); border: 1px solid var(--border); }',
			'.panel-footer { padding: 9px 12px 10px; border-top: 1px solid var(--border); }',
			'.panel-row { display: flex; justify-content: space-between; align-items: center; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }',
			'.panel-frame { font-weight: 600; color: var(--text); }',
			'.panel-time { color: var(--muted); }',
			'.panel-notes { margin: 6px 0 0; font-size: 12px; color: var(--muted); }',
			'@media print {',
			'	@page { margin: 12mm; }',
			'	html, body { background: #ffffff; color: #11141a; -webkit-print-color-adjust: exact; print-color-adjust: exact; }',
			'	.sheet { padding: 0; }',
			'	.shot-section, .panel-card { break-inside: avoid; page-break-inside: avoid; }',
			'}',
			'</style>',
			'</head>',
			'<body>',
			'<main class="sheet">',
			'	<header class="sheet-header">',
			'		<div>',
			`			<h1 class="sheet-title">${ _escapeMarkup( title ) }</h1>`,
			subtitleBits.length > 0 ? `			<div class="sheet-credits">${ subtitleBits.join( '' ) }</div>` : '',
			'		</div>',
			'		<div class="runtime-summary">',
			`			<div class="stat-box"><span class="stat-label">Shots</span><span class="stat-value">${ this.shots.length }</span></div>`,
			`			<div class="stat-box"><span class="stat-label">Frames</span><span class="stat-value">${ this.totalFrames }</span></div>`,
			`			<div class="stat-box"><span class="stat-label">FPS</span><span class="stat-value">${ _escapeMarkup( String( this.fps ) ) }</span></div>`,
			`			<div class="stat-box"><span class="stat-label">Runtime</span><span class="stat-value">${ _escapeMarkup( runtimeTC ) } (${ _escapeMarkup( runtimeSec ) }s)</span></div>`,
			`			<div class="stat-box"><span class="stat-label">Frame</span><span class="stat-value">${ this.width }&times;${ this.height }</span></div>`,
			'		</div>',
			'	</header>',
			shotSections.join( '\n' ),
			'</main>',
			'</body>',
			'</html>'
		].filter( Boolean ).join( '\n' );

	}

	/**
	 * Generates a crisp standalone SVG contact sheet with embedded `<image href="...">`
	 * panels when attached or clean vector cinema slate frames, timecode pills, and shot
	 * metadata callouts. Has zero external dependencies.
	 *
	 * @param {Object} [options={}] - SVG contact sheet layout options.
	 * @param {number} [options.columns] - Number of columns per row (defaults to `this.columns`).
	 * @param {number} [options.panelWidth=360] - Width of each panel frame in SVG user units.
	 * @param {number} [options.padding=24] - Outer sheet margin in SVG user units.
	 * @param {number} [options.gap=16] - Grid spacing between panels in SVG user units.
	 * @param {string} [options.title] - Optional title override.
	 * @param {string} [options.background='#0b0d12'] - Sheet background fill color.
	 * @return {string} Standalone SVG XML document string.
	 */
	generateSVGContactSheet( options = {} ) {

		const opts = options || {};
		const columns = Number.isInteger( opts.columns ) && opts.columns > 0 ? opts.columns : this.columns;
		const panelWidth = typeof opts.panelWidth === 'number' && Number.isFinite( opts.panelWidth ) && opts.panelWidth >= 120
			? Math.round( opts.panelWidth )
			: 360;
		const padding = typeof opts.padding === 'number' && Number.isFinite( opts.padding ) && opts.padding >= 0
			? Math.round( opts.padding )
			: 24;
		const gap = typeof opts.gap === 'number' && Number.isFinite( opts.gap ) && opts.gap >= 0
			? Math.round( opts.gap )
			: 16;
		const title = opts.title !== undefined ? String( opts.title ) : this.title;
		const background = typeof opts.background === 'string' && opts.background.length > 0 ? opts.background : '#0b0d12';

		const panelHeight = Math.max( 80, Math.round( panelWidth / this.aspectRatio ) );
		const captionHeight = 42;
		const cardHeight = panelHeight + captionHeight;
		const headerHeight = 72;
		const shotRibbonHeight = 34;
		const shotSectionGap = 24;

		const contentWidth = columns * panelWidth + ( columns - 1 ) * gap;
		const svgWidth = contentWidth + padding * 2;

		const panels = this.planKeyframes();
		const panelsByShot = new Map();

		for ( let i = 0; i < panels.length; i ++ ) {

			const p = panels[ i ];
			let list = panelsByShot.get( p.shotIndex );

			if ( ! list ) {

				list = [];
				panelsByShot.set( p.shotIndex, list );

			}

			list.push( p );

		}

		// Compute total document height deterministically
		let cursorY = padding + headerHeight + 16;
		const shotYOffsets = [];

		for ( let s = 0; s < this.shots.length; s ++ ) {

			shotYOffsets.push( cursorY );
			const shotPanels = panelsByShot.get( s ) || [];
			const rows = Math.max( 1, Math.ceil( shotPanels.length / columns ) );
			cursorY += shotRibbonHeight + 10 + rows * cardHeight + ( rows - 1 ) * gap + shotSectionGap;

		}

		const svgHeight = Math.max( padding * 2 + headerHeight, cursorY - shotSectionGap + padding );
		const runtimeTC = formatTimecode( this.totalFrames, this.fps );

		const parts = [
			`<svg xmlns="http://www.w3.org/2000/svg" width="${ svgWidth }" height="${ svgHeight }" viewBox="0 0 ${ svgWidth } ${ svgHeight }">`,
			'	<defs>',
			'		<linearGradient id="sb-slate-bg" x1="0" y1="0" x2="1" y2="1">',
			'			<stop offset="0%" stop-color="#171d2a" />',
			'			<stop offset="100%" stop-color="#090c12" />',
			'		</linearGradient>',
			'	</defs>',
			`	<rect x="0" y="0" width="${ svgWidth }" height="${ svgHeight }" fill="${ _escapeMarkup( background ) }" />`,
			`	<g id="sheet-header" transform="translate(${ padding }, ${ padding })">`,
			`		<rect x="0" y="0" width="${ contentWidth }" height="${ headerHeight }" rx="8" fill="#141821" stroke="#273043" stroke-width="1" />`,
			`		<text x="18" y="30" fill="#eef2f8" font-family="ui-sans-serif, -apple-system, Segoe UI, sans-serif" font-size="20" font-weight="700">${ _escapeMarkup( _truncateText( title, 64 ) ) }</text>`
		];

		const creditLine = [
			this.project ? `Project: ${ this.project }` : '',
			this.director ? `Director: ${ this.director }` : ''
		].filter( Boolean ).join( '   |   ' );

		if ( creditLine.length > 0 ) {

			parts.push( `		<text x="18" y="54" fill="#9aa7bd" font-family="ui-sans-serif, -apple-system, Segoe UI, sans-serif" font-size="12">${ _escapeMarkup( _truncateText( creditLine, 84 ) ) }</text>` );

		}

		const summaryText = `${ this.shots.length } SHOTS  |  ${ this.totalFrames }f @ ${ this.fps }fps  |  ${ runtimeTC } (${ this.durationSeconds.toFixed( 2 ) }s)`;
		parts.push( `		<text x="${ contentWidth - 18 }" y="42" text-anchor="end" fill="#f5b942" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="12" font-weight="600">${ _escapeMarkup( summaryText ) }</text>` );
		parts.push( '	</g>' );

		for ( let s = 0; s < this.shots.length; s ++ ) {

			const shot = this.shots[ s ];
			const shotY = shotYOffsets[ s ];
			const shotPanels = panelsByShot.get( s ) || [];
			const cameraSummary = _formatCameraBadges( shot.cameraSpec ).join( ' · ' );
			const lookLabel = _formatLookLabel( shot.lookPreset );
			const rightMeta = [ lookLabel, cameraSummary ].filter( Boolean ).join( '  |  ' );
			const shotRange = `F${ _pad4( shot.startFrame ) }-F${ _pad4( shot.endFrame ) } (${ shot.frames }f)`;
			const maxMetaChars = Math.max( 84, Math.floor( ( contentWidth - 220 ) / 6 ) );

			parts.push( `	<g data-shot-id="${ _escapeMarkup( shot.id ) }" transform="translate(${ padding }, ${ shotY })">` );
			parts.push( `		<rect x="0" y="0" width="${ contentWidth }" height="${ shotRibbonHeight }" rx="6" fill="#1b212e" stroke="#273043" stroke-width="1" />` );
			parts.push( `		<rect x="0" y="0" width="4" height="${ shotRibbonHeight }" rx="2" fill="#f5b942" />` );
			parts.push( '		<rect x="12" y="7" width="66" height="20" rx="4" fill="#f5b942" />' );
			parts.push( `		<text x="45" y="21" text-anchor="middle" fill="#0b0d12" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="11" font-weight="700">SHOT ${ _pad2( s + 1 ) }</text>` );
			parts.push( `		<text x="88" y="22" fill="#eef2f8" font-family="ui-sans-serif, -apple-system, Segoe UI, sans-serif" font-size="13" font-weight="600">${ _escapeMarkup( _truncateText( shot.id, 42 ) ) }</text>` );
			parts.push( `		<text x="${ contentWidth - 14 }" y="21" text-anchor="end" fill="#9aa7bd" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="11">${ _escapeMarkup( _truncateText( rightMeta ? `${ shotRange }  |  ${ rightMeta }` : shotRange, maxMetaChars ) ) }</text>` );

			const gridTop = shotRibbonHeight + 10;

			for ( let k = 0; k < shotPanels.length; k ++ ) {

				const panel = shotPanels[ k ];
				const col = k % columns;
				const row = Math.floor( k / columns );
				const px = col * ( panelWidth + gap );
				const py = gridTop + row * ( cardHeight + gap );
				const imgSrc = this.getAttachedFrame( panel );
				const frameLabel = `F${ _pad4( panel.frame ) }`;

				parts.push( `		<g transform="translate(${ px }, ${ py })">` );
				parts.push( `			<rect x="0" y="0" width="${ panelWidth }" height="${ cardHeight }" rx="6" fill="#141821" stroke="#273043" stroke-width="1" />` );

				if ( imgSrc !== null ) {

					parts.push( `			<image href="${ _escapeMarkup( imgSrc ) }" x="1" y="1" width="${ panelWidth - 2 }" height="${ panelHeight - 1 }" preserveAspectRatio="xMidYMid slice" />` );

				} else {

					const midX = Math.round( panelWidth * 0.5 );
					const midY = Math.round( panelHeight * 0.5 );
					const thirdX1 = Math.round( panelWidth / 3 );
					const thirdX2 = Math.round( ( panelWidth * 2 ) / 3 );
					const thirdY1 = Math.round( panelHeight / 3 );
					const thirdY2 = Math.round( ( panelHeight * 2 ) / 3 );

					parts.push( `			<rect x="1" y="1" width="${ panelWidth - 2 }" height="${ panelHeight - 1 }" fill="url(#sb-slate-bg)" />` );
					parts.push( `			<rect x="10" y="10" width="${ panelWidth - 20 }" height="${ panelHeight - 20 }" fill="none" stroke="#2c374d" stroke-width="1" stroke-dasharray="4 4" />` );
					parts.push( `			<line x1="${ thirdX1 }" y1="10" x2="${ thirdX1 }" y2="${ panelHeight - 10 }" stroke="#232c3f" stroke-width="1" />` );
					parts.push( `			<line x1="${ thirdX2 }" y1="10" x2="${ thirdX2 }" y2="${ panelHeight - 10 }" stroke="#232c3f" stroke-width="1" />` );
					parts.push( `			<line x1="10" y1="${ thirdY1 }" x2="${ panelWidth - 10 }" y2="${ thirdY1 }" stroke="#232c3f" stroke-width="1" />` );
					parts.push( `			<line x1="10" y1="${ thirdY2 }" x2="${ panelWidth - 10 }" y2="${ thirdY2 }" stroke="#232c3f" stroke-width="1" />` );
					parts.push( `			<text x="${ midX }" y="${ midY - 6 }" text-anchor="middle" fill="#dce4f2" font-family="ui-sans-serif, -apple-system, Segoe UI, sans-serif" font-size="13" font-weight="600">${ _escapeMarkup( _truncateText( panel.shotId, 34 ) ) }</text>` );
					parts.push( `			<text x="${ midX }" y="${ midY + 14 }" text-anchor="middle" fill="#f5b942" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="11">${ _escapeMarkup( `${ panel.label } · ${ frameLabel }` ) }</text>` );

				}

				// Beat label pill (top-left) and Timecode pill (bottom-right of viewport)
				parts.push( '			<rect x="8" y="8" width="56" height="18" rx="3" fill="#0b0d12" fill-opacity="0.86" stroke="#f5b942" stroke-opacity="0.55" stroke-width="1" />' );
				parts.push( `			<text x="36" y="20" text-anchor="middle" fill="#f5b942" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="10" font-weight="700">${ _escapeMarkup( panel.label ) }</text>` );
				parts.push( `			<rect x="${ panelWidth - 94 }" y="${ panelHeight - 26 }" width="86" height="18" rx="3" fill="#0b0d12" fill-opacity="0.88" stroke="#3c4860" stroke-width="1" />` );
				parts.push( `			<text x="${ panelWidth - 51 }" y="${ panelHeight - 14 }" text-anchor="middle" fill="#eef2f8" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="10" font-weight="600">${ _escapeMarkup( panel.timecode ) }</text>` );

				// Caption strip below viewport
				parts.push( `			<line x1="0" y1="${ panelHeight }" x2="${ panelWidth }" y2="${ panelHeight }" stroke="#273043" stroke-width="1" />` );
				parts.push( `			<text x="10" y="${ panelHeight + 17 }" fill="#eef2f8" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="11" font-weight="600">${ _escapeMarkup( frameLabel ) }</text>` );
				parts.push( `			<text x="${ panelWidth - 10 }" y="${ panelHeight + 17 }" text-anchor="end" fill="#9aa7bd" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="11">${ _escapeMarkup( `${ panel.timeSeconds.toFixed( 2 ) }s` ) }</text>` );

				if ( panel.notes.length > 0 ) {

					parts.push( `			<text x="10" y="${ panelHeight + 33 }" fill="#9aa7bd" font-family="ui-sans-serif, -apple-system, Segoe UI, sans-serif" font-size="10">${ _escapeMarkup( _truncateText( panel.notes, 48 ) ) }</text>` );

				}

				parts.push( '		</g>' );

			}

			parts.push( '	</g>' );

		}

		parts.push( '</svg>' );

		return parts.join( '\n' );

	}

}

export { Storyboarder, formatTimecode };
