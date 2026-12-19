/**
 * Production Digital Clapperboard / Head-Leader Slate Generator for Rusty3JS cinema pipelines.
 *
 * Produces broadcast-grade dark-cinema vector SVG slates (with angled clapperboard sticks,
 * bold `SCENE / SHOT / TAKE` production cells, Denecke-style LED timecode readout,
 * `LENS / SENSOR / FPS / RES / LOOK / COLOR` technical strip, 7-bar SMPTE color reference
 * bars, and an 11-step grayscale step wedge) plus full-bleed self-contained HTML5 head-leaders
 * ready for frame-0 capture via `HeadlessRunner` or browser review.
 *
 * Accepts explicit options or directly consumes a `ShotManifest` + `shotIndex`.
 *
 * @module CinemaSlateGenerator
 */

import { formatTimecode } from './Storyboarder.js';

const _SMPTE_BARS = Object.freeze( [
	Object.freeze( { name: 'WHITE_75', color: '#c0c0c0' } ),
	Object.freeze( { name: 'YELLOW_75', color: '#c0c000' } ),
	Object.freeze( { name: 'CYAN_75', color: '#00c0c0' } ),
	Object.freeze( { name: 'GREEN_75', color: '#00c000' } ),
	Object.freeze( { name: 'MAGENTA_75', color: '#c000c0' } ),
	Object.freeze( { name: 'RED_75', color: '#c00000' } ),
	Object.freeze( { name: 'BLUE_75', color: '#0000c0' } )
] );

const _GRAYSCALE_STEPS = Object.freeze( [
	Object.freeze( { pct: 0, color: '#000000', textColor: '#8d99ae' } ),
	Object.freeze( { pct: 10, color: '#1a1a1a', textColor: '#8d99ae' } ),
	Object.freeze( { pct: 20, color: '#333333', textColor: '#a8b3c7' } ),
	Object.freeze( { pct: 30, color: '#4d4d4d', textColor: '#c3ccdc' } ),
	Object.freeze( { pct: 40, color: '#666666', textColor: '#e0e6f0' } ),
	Object.freeze( { pct: 50, color: '#808080', textColor: '#0b0d12' } ),
	Object.freeze( { pct: 60, color: '#999999', textColor: '#0b0d12' } ),
	Object.freeze( { pct: 70, color: '#b3b3b3', textColor: '#0b0d12' } ),
	Object.freeze( { pct: 80, color: '#cccccc', textColor: '#0b0d12' } ),
	Object.freeze( { pct: 90, color: '#e6e6e6', textColor: '#0b0d12' } ),
	Object.freeze( { pct: 100, color: '#ffffff', textColor: '#0b0d12' } )
] );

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
 * Zero-pads a non-negative integer to at least two digits.
 *
 * @private
 * @param {number} n - Non-negative integer.
 * @return {string} Zero-padded string.
 */
function _pad2( n ) {

	return n < 10 ? '0' + n : String( n );

}

/**
 * Escapes XML / HTML special characters (`&`, `<`, `>`, `"`, `'`) safely.
 *
 * @private
 * @param {any} value - Raw text value.
 * @return {string} Safely escaped XML/HTML string.
 */
function _escapeXML( value ) {

	if ( value === undefined || value === null ) return '';

	return String( value )
		.replace( /&/g, '&amp;' )
		.replace( /</g, '&lt;' )
		.replace( />/g, '&gt;' )
		.replace( /"/g, '&quot;' )
		.replace( /'/g, '&#39;' );

}

/**
 * Truncates text cleanly with an ASCII ellipsis suffix so single-line SVG cells never clip.
 *
 * @private
 * @param {string} text - Input string.
 * @param {number} maxLen - Maximum character length.
 * @return {string} Truncated string.
 */
function _truncate( text, maxLen ) {

	if ( typeof text !== 'string' ) return '';
	if ( text.length <= maxLen ) return text;

	return text.slice( 0, Math.max( 1, maxLen - 3 ) ) + '...';

}

/**
 * Computes a responsive font size that keeps `text` cleanly inside `maxWidthPx`.
 *
 * @private
 * @param {string} text - String to display.
 * @param {number} maxWidthPx - Available horizontal width in SVG user units.
 * @param {number} baseSize - Ideal font size.
 * @param {number} minSize - Minimum readable font size.
 * @param {number} [charWidthRatio=0.62] - Approximate average glyph width to font-size ratio.
 * @return {number} Fitted font size rounded to one decimal place.
 */
function _fitFontSize( text, maxWidthPx, baseSize, minSize, charWidthRatio = 0.62 ) {

	const len = Math.max( 1, String( text ).length );
	const needed = len * baseSize * charWidthRatio;

	if ( needed <= maxWidthPx ) return Math.round( baseSize * 10 ) / 10;

	const scaled = baseSize * ( maxWidthPx / needed );
	const clamped = Math.max( minSize, Math.min( baseSize, scaled ) );

	return Math.round( clamped * 10 ) / 10;

}

/**
 * Formats an aperture T-stop / f-stop numeric value cleanly (e.g. `2` -> `'2.0'`, `1.8` -> `'1.8'`).
 *
 * @private
 * @param {number} stop - Positive aperture stop number.
 * @return {string} Formatted stop string.
 */
function _formatStop( stop ) {

	return Number.isInteger( stop ) ? stop.toFixed( 1 ) : String( stop );

}

/**
 * Formats a lens specification (string, lens profile object, or manifest camera spec) into a concise label.
 *
 * @private
 * @param {any} input - Lens string, lens profile object, or camera specification.
 * @return {?string} Formatted lens label or `null` when unavailable.
 */
function _formatLensSpec( input ) {

	if ( typeof input === 'string' && input.trim().length > 0 ) {

		return input.trim();

	}

	if ( ! _isPlainObject( input ) ) return null;

	if ( typeof input.lens === 'string' && input.lens.trim().length > 0 ) {

		return input.lens.trim();

	}

	if ( typeof input.label === 'string' && input.label.trim().length > 0 ) {

		return input.label.trim();

	}

	const parts = [];

	if ( typeof input.focalLength === 'number' && Number.isFinite( input.focalLength ) && input.focalLength > 0 ) {

		parts.push( `${ input.focalLength }mm` );

	}

	const stop = typeof input.tStop === 'number' && Number.isFinite( input.tStop ) && input.tStop > 0
		? input.tStop
		: ( typeof input.fStop === 'number' && Number.isFinite( input.fStop ) && input.fStop > 0 ? input.fStop : null );

	if ( stop !== null ) {

		parts.push( `T${ _formatStop( stop ) }` );

	}

	return parts.length > 0 ? parts.join( ' ' ) : null;

}

/**
 * Formats a look preset value (string key or preset configuration object) into a display label.
 *
 * @private
 * @param {any} look - Look preset string or object.
 * @return {?string} Formatted look label or `null`.
 */
function _formatLookPreset( look ) {

	if ( typeof look === 'string' && look.trim().length > 0 ) {

		return look.trim();

	}

	if ( _isPlainObject( look ) ) {

		if ( typeof look.name === 'string' && look.name.trim().length > 0 ) return look.name.trim();
		if ( typeof look.label === 'string' && look.label.trim().length > 0 ) return look.label.trim();

		return 'CUSTOM_LOOK';

	}

	return null;

}

/**
 * Extracts normalized slate defaults from a `ShotManifest` (raw, validated, or `{ valid, normalized }`)
 * at `shotIndex`.
 *
 * @private
 * @param {Object} rawManifest - Manifest object.
 * @param {number} [shotIndex=0] - Zero-based shot index.
 * @return {Object} Extracted manifest metadata fields.
 */
function _extractFromManifest( rawManifest, shotIndex = 0 ) {

	let source = rawManifest;

	if ( _isPlainObject( source ) && source.valid === true && _isPlainObject( source.normalized ) ) {

		source = source.normalized;

	}

	if ( ! _isPlainObject( source ) ) {

		throw new TypeError( 'CinemaSlateGenerator: options.manifest must be a ShotManifest object.' );

	}

	const out = {
		project: undefined,
		director: undefined,
		width: undefined,
		height: undefined,
		fps: undefined,
		scene: undefined,
		shot: undefined,
		take: undefined,
		camera: undefined,
		lens: undefined,
		sensor: undefined,
		lookPreset: undefined,
		timecode: undefined,
		notes: undefined,
		shotIndex: null,
		startFrame: null,
		durationFrames: null
	};

	if ( typeof source.project === 'string' && source.project.trim().length > 0 ) {

		out.project = source.project.trim();

	} else if ( typeof source.name === 'string' && source.name.trim().length > 0 ) {

		out.project = source.name.trim();

	}

	if ( typeof source.director === 'string' && source.director.trim().length > 0 ) {

		out.director = source.director.trim();

	}

	if ( Number.isInteger( source.width ) && source.width > 0 ) out.width = source.width;
	if ( Number.isInteger( source.height ) && source.height > 0 ) out.height = source.height;
	if ( typeof source.fps === 'number' && Number.isFinite( source.fps ) && source.fps > 0 ) out.fps = source.fps;

	if ( Array.isArray( source.shots ) && source.shots.length > 0 ) {

		if ( ! Number.isInteger( shotIndex ) || shotIndex < 0 || shotIndex >= source.shots.length ) {

			throw new RangeError( `CinemaSlateGenerator: shotIndex (${ shotIndex }) out of range [0, ${ source.shots.length - 1 }].` );

		}

		let startFrame = 0;

		for ( let i = 0; i < shotIndex; i ++ ) {

			const prev = source.shots[ i ];

			if ( _isPlainObject( prev ) ) {

				const prevDur = Number.isInteger( prev.durationFrames ) && prev.durationFrames > 0
					? prev.durationFrames
					: ( Number.isInteger( prev.frames ) && prev.frames > 0 ? prev.frames : 0 );
				startFrame += prevDur;

			}

		}

		const shotObj = source.shots[ shotIndex ];

		if ( _isPlainObject( shotObj ) ) {

			if ( Number.isInteger( shotObj.startFrame ) && shotObj.startFrame >= 0 ) {

				startFrame = shotObj.startFrame;

			}

			const durationFrames = Number.isInteger( shotObj.durationFrames ) && shotObj.durationFrames > 0
				? shotObj.durationFrames
				: ( Number.isInteger( shotObj.frames ) && shotObj.frames > 0 ? shotObj.frames : null );

			out.shotIndex = shotIndex;
			out.startFrame = startFrame;
			out.durationFrames = durationFrames;

			if ( typeof shotObj.id === 'string' && shotObj.id.trim().length > 0 ) {

				out.shot = shotObj.id.trim();

			} else {

				out.shot = `SHOT_${ _pad2( shotIndex + 1 ) }`;

			}

			if ( typeof shotObj.scene === 'string' && shotObj.scene.trim().length > 0 ) {

				out.scene = shotObj.scene.trim();

			} else if ( _isPlainObject( shotObj.meta ) && typeof shotObj.meta.scene === 'string' && shotObj.meta.scene.trim().length > 0 ) {

				out.scene = shotObj.meta.scene.trim();

			} else if ( typeof shotObj.set === 'string' && shotObj.set.trim().length > 0 ) {

				out.scene = shotObj.set.trim();

			} else {

				out.scene = `SC-${ _pad2( shotIndex + 1 ) }`;

			}

			if ( shotObj.take !== undefined ) {

				out.take = shotObj.take;

			} else if ( _isPlainObject( shotObj.meta ) && shotObj.meta.take !== undefined ) {

				out.take = shotObj.meta.take;

			}

			const lookVal = shotObj.look !== undefined && shotObj.look !== null
				? shotObj.look
				: shotObj.lookPreset;
			const formattedLook = _formatLookPreset( lookVal );
			if ( formattedLook !== null ) out.lookPreset = formattedLook;

			const camSpec = _isPlainObject( shotObj.camera )
				? shotObj.camera
				: ( _isPlainObject( shotObj.cameraSpec ) ? shotObj.cameraSpec : null );

			if ( camSpec ) {

				const sensorPreset = camSpec.preset || camSpec.sensorPreset;

				if ( typeof sensorPreset === 'string' && sensorPreset.trim().length > 0 ) {

					out.sensor = sensorPreset.trim();

				}

				const formattedLens = _formatLensSpec( camSpec );
				if ( formattedLens !== null ) out.lens = formattedLens;

				if ( typeof camSpec.camera === 'string' && camSpec.camera.trim().length > 0 ) {

					out.camera = camSpec.camera.trim();

				}

			}

			if ( _isPlainObject( shotObj.meta ) && typeof shotObj.meta.camera === 'string' && shotObj.meta.camera.trim().length > 0 ) {

				out.camera = shotObj.meta.camera.trim();

			}

			if ( typeof shotObj.notes === 'string' ) {

				out.notes = shotObj.notes;

			} else if ( typeof shotObj.description === 'string' ) {

				out.notes = shotObj.description;

			} else if ( _isPlainObject( shotObj.meta ) ) {

				if ( typeof shotObj.meta.notes === 'string' ) out.notes = shotObj.meta.notes;
				else if ( typeof shotObj.meta.description === 'string' ) out.notes = shotObj.meta.description;

			}

			const tcFps = out.fps !== undefined ? out.fps : 30;
			out.timecode = formatTimecode( startFrame, tcFps );

		}

	}

	return out;

}

/**
 * Normalizes digital clapperboard / head-leader slate metadata from explicit options
 * and/or an optional `ShotManifest` + `shotIndex`.
 *
 * Explicit properties in `options` always take precedence over values derived from `options.manifest`.
 *
 * @param {Object} [options={}] - Slate metadata options.
 * @param {Object} [options.manifest] - Optional raw or validated `ShotManifest` object.
 * @param {number} [options.shotIndex=0] - Zero-based shot index into `options.manifest.shots`.
 * @param {string} [options.project='UNTITLED PRODUCTION'] - Production or film project title.
 * @param {string} [options.scene='01'] - Scene identifier.
 * @param {string} [options.shot='01A'] - Shot identifier.
 * @param {(number|string)} [options.take=1] - Take number or label.
 * @param {string} [options.director=''] - Director name.
 * @param {string} [options.camera='A-CAM'] - Camera unit designation.
 * @param {(string|Object)} [options.lens='35mm T2.0'] - Lens string or cinema lens profile object.
 * @param {string} [options.sensor='FULL_FRAME'] - Camera sensor gate designation.
 * @param {number} [options.fps=30] - Sequence frame rate in frames per second.
 * @param {number} [options.width=1920] - Output frame width in pixels.
 * @param {number} [options.height=1080] - Output frame height in pixels.
 * @param {string} [options.colorSpace='AgX -> Rec.709'] - Active color pipeline description.
 * @param {(string|Object)} [options.lookPreset='PIXAR_WARM'] - Active look-development preset name or object.
 * @param {string} [options.timecode='00:00:00:00'] - SMPTE timecode string (`HH:MM:SS:FF`).
 * @param {(string|Date)} [options.date] - Production shoot date (defaults to UTC `YYYY-MM-DD`).
 * @param {string} [options.notes=''] - Production / dailies notes.
 * @return {Object} Normalized slate metadata object.
 */
function formatSlateMetadata( options = {} ) {

	const opts = _isPlainObject( options ) ? options : {};
	const fromManifest = opts.manifest !== undefined && opts.manifest !== null
		? _extractFromManifest( opts.manifest, opts.shotIndex !== undefined ? opts.shotIndex : 0 )
		: null;

	const rawFps = opts.fps !== undefined ? opts.fps : ( fromManifest && fromManifest.fps !== undefined ? fromManifest.fps : 30 );
	const fps = typeof rawFps === 'number' && Number.isFinite( rawFps ) && rawFps > 0 ? rawFps : 30;

	const rawWidth = opts.width !== undefined ? opts.width : ( fromManifest && fromManifest.width !== undefined ? fromManifest.width : 1920 );
	const width = typeof rawWidth === 'number' && Number.isFinite( rawWidth ) && rawWidth >= 64 ? Math.round( rawWidth ) : 1920;

	const rawHeight = opts.height !== undefined ? opts.height : ( fromManifest && fromManifest.height !== undefined ? fromManifest.height : 1080 );
	const height = typeof rawHeight === 'number' && Number.isFinite( rawHeight ) && rawHeight >= 64 ? Math.round( rawHeight ) : 1080;

	const project = opts.project !== undefined && opts.project !== null && String( opts.project ).trim().length > 0
		? String( opts.project ).trim()
		: ( fromManifest && fromManifest.project ? fromManifest.project : 'UNTITLED PRODUCTION' );

	const scene = opts.scene !== undefined && opts.scene !== null && String( opts.scene ).trim().length > 0
		? String( opts.scene ).trim()
		: ( fromManifest && fromManifest.scene ? fromManifest.scene : '01' );

	const shot = opts.shot !== undefined && opts.shot !== null && String( opts.shot ).trim().length > 0
		? String( opts.shot ).trim()
		: ( fromManifest && fromManifest.shot ? fromManifest.shot : '01A' );

	const rawTake = opts.take !== undefined && opts.take !== null
		? opts.take
		: ( fromManifest && fromManifest.take !== undefined ? fromManifest.take : 1 );

	let take;

	if ( typeof rawTake === 'number' && Number.isFinite( rawTake ) && rawTake >= 0 ) {

		take = Math.max( 1, Math.round( rawTake ) );

	} else if ( typeof rawTake === 'string' && rawTake.trim().length > 0 ) {

		const parsed = Number( rawTake.trim() );
		take = Number.isInteger( parsed ) && parsed >= 1 && /^\d+$/.test( rawTake.trim() )
			? parsed
			: rawTake.trim();

	} else {

		take = 1;

	}

	const director = opts.director !== undefined && opts.director !== null
		? String( opts.director ).trim()
		: ( fromManifest && fromManifest.director ? fromManifest.director : '' );

	const camera = opts.camera !== undefined && opts.camera !== null && String( opts.camera ).trim().length > 0
		? String( opts.camera ).trim()
		: ( fromManifest && fromManifest.camera ? fromManifest.camera : 'A-CAM' );

	const explicitLens = opts.lens !== undefined && opts.lens !== null ? _formatLensSpec( opts.lens ) : null;
	const lens = explicitLens !== null
		? explicitLens
		: ( fromManifest && fromManifest.lens ? fromManifest.lens : '35mm T2.0' );

	const sensor = opts.sensor !== undefined && opts.sensor !== null && String( opts.sensor ).trim().length > 0
		? String( opts.sensor ).trim()
		: ( fromManifest && fromManifest.sensor ? fromManifest.sensor : 'FULL_FRAME' );

	const colorSpace = opts.colorSpace !== undefined && opts.colorSpace !== null && String( opts.colorSpace ).trim().length > 0
		? String( opts.colorSpace ).trim()
		: 'AgX -> Rec.709';

	const explicitLook = opts.lookPreset !== undefined && opts.lookPreset !== null ? _formatLookPreset( opts.lookPreset ) : null;
	const lookPreset = explicitLook !== null
		? explicitLook
		: ( fromManifest && fromManifest.lookPreset ? fromManifest.lookPreset : 'PIXAR_WARM' );

	let timecode;

	if ( opts.timecode !== undefined && opts.timecode !== null && String( opts.timecode ).trim().length > 0 ) {

		timecode = String( opts.timecode ).trim();

	} else if ( fromManifest && fromManifest.startFrame !== null ) {

		timecode = formatTimecode( fromManifest.startFrame, fps );

	} else {

		timecode = '00:00:00:00';

	}

	let date;

	if ( opts.date instanceof Date && ! Number.isNaN( opts.date.getTime() ) ) {

		date = opts.date.toISOString().slice( 0, 10 );

	} else if ( typeof opts.date === 'string' && opts.date.trim().length > 0 ) {

		date = opts.date.trim();

	} else {

		date = new Date().toISOString().slice( 0, 10 );

	}

	const notes = opts.notes !== undefined && opts.notes !== null
		? String( opts.notes ).trim()
		: ( fromManifest && typeof fromManifest.notes === 'string' ? fromManifest.notes.trim() : '' );

	const shotIndex = fromManifest
		? fromManifest.shotIndex
		: ( Number.isInteger( opts.shotIndex ) && opts.shotIndex >= 0 ? opts.shotIndex : null );

	const startFrame = fromManifest
		? fromManifest.startFrame
		: ( Number.isInteger( opts.startFrame ) && opts.startFrame >= 0 ? opts.startFrame : null );

	const durationFrames = fromManifest
		? fromManifest.durationFrames
		: ( Number.isInteger( opts.durationFrames ) && opts.durationFrames > 0 ? opts.durationFrames : null );

	return {
		project,
		scene,
		shot,
		take,
		director,
		camera,
		lens,
		sensor,
		fps,
		width,
		height,
		resolution: `${ width }x${ height }`,
		colorSpace,
		lookPreset,
		timecode,
		date,
		notes,
		shotIndex,
		startFrame,
		durationFrames
	};

}

/**
 * Generates a broadcast-grade dark-cinema vector Digital Clapperboard / Head-Leader SVG
 * with angled white/black clapperboard stripes, bold uppercase `SCENE / SHOT / TAKE`
 * production cells, recessed digital `TIMECODE` readout, `LENS / SENSOR / FPS / RES / LOOK / COLOR`
 * technical strip, safely XML-escaped metadata strings, 7-bar SMPTE color reference bars,
 * and an 11-step grayscale calibration wedge.
 *
 * @param {Object} [options={}] - Slate metadata options (or pre-normalized metadata from {@link formatSlateMetadata}).
 * @return {string} Standalone SVG XML document string sized to `width x height` viewBox.
 */
function generateSlateSVG( options = {} ) {

	const meta = formatSlateMetadata( options );
	const w = meta.width;
	const h = meta.height;
	const scale = Math.min( w / 1920, h / 1080 );

	const padX = Math.round( w * 0.045 );
	const padY = Math.round( h * 0.048 );
	const bx = padX;
	const by = padY;
	const bw = w - padX * 2;
	const bh = h - padY * 2;
	const radius = Math.max( 4, Math.round( 14 * scale ) );
	const strokeW = Math.max( 1, Math.round( 2 * scale * 10 ) / 10 );

	// Vertical zone layout (exact partition of board height)
	const clapH = Math.round( bh * 0.135 );
	const headerH = Math.round( bh * 0.145 );
	const cellsH = Math.round( bh * 0.255 );
	const tcH = Math.round( bh * 0.145 );
	const techH = Math.round( bh * 0.140 );
	const calibH = bh - clapH - headerH - cellsH - tcH - techH;

	const yClap = by;
	const yHeader = yClap + clapH;
	const yCells = yHeader + headerH;
	const yTc = yCells + cellsH;
	const yTech = yTc + tcH;
	const yCalib = yTech + techH;

	const smpteH = Math.round( calibH * 0.64 );
	const wedgeH = calibH - smpteH;
	const yWedge = yCalib + smpteH;

	const fontSans = 'ui-sans-serif, -apple-system, BlinkMacSystemFont, &quot;Segoe UI&quot;, Roboto, sans-serif';
	const fontMono = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

	const labelSize = Math.max( 9, Math.round( 16 * scale ) );
	const smallSize = Math.max( 8, Math.round( 13 * scale ) );
	const cellPadX = Math.round( 26 * scale );

	// Safe-frame crop marks around outer frame
	const safeX = Math.round( w * 0.024 );
	const safeY = Math.round( h * 0.026 );
	const tickLen = Math.max( 10, Math.round( 24 * scale ) );

	// Formatted display values (bold uppercase for primary slate cells)
	const projectText = _truncate( meta.project.toUpperCase(), 48 );
	const directorText = _truncate( ( meta.director || 'UNASSIGNED' ).toUpperCase(), 32 );
	const cameraText = _truncate( meta.camera.toUpperCase(), 16 );
	const sceneText = _truncate( meta.scene.toUpperCase(), 24 );
	const shotText = _truncate( meta.shot.toUpperCase(), 28 );
	const takeText = typeof meta.take === 'number'
		? _pad2( meta.take )
		: _truncate( String( meta.take ).toUpperCase(), 12 );
	const timecodeText = _truncate( meta.timecode.toUpperCase(), 16 );
	const dateText = _truncate( meta.date.toUpperCase(), 20 );
	const notesText = meta.notes.length > 0 ? _truncate( meta.notes, 96 ) : 'HEAD LEADER / SYNC REFERENCE';

	const parts = [
		`<svg xmlns="http://www.w3.org/2000/svg" width="${ w }" height="${ h }" viewBox="0 0 ${ w } ${ h }" role="img" aria-label="Cinema Digital Clapperboard Slate">`,
		'	<defs>',
		'		<linearGradient id="slate-outer-bg" x1="0" y1="0" x2="1" y2="1">',
		'			<stop offset="0%" stop-color="#0e1219" />',
		'			<stop offset="100%" stop-color="#06080c" />',
		'		</linearGradient>',
		'		<linearGradient id="slate-board-bg" x1="0" y1="0" x2="0" y2="1">',
		'			<stop offset="0%" stop-color="#141923" />',
		'			<stop offset="100%" stop-color="#0d1017" />',
		'		</linearGradient>',
		'		<clipPath id="slate-board-clip">',
		`			<rect x="${ bx }" y="${ by }" width="${ bw }" height="${ bh }" rx="${ radius }" ry="${ radius }" />`,
		'		</clipPath>',
		'		<clipPath id="slate-clapper-clip">',
		`			<rect x="${ bx }" y="${ yClap }" width="${ bw }" height="${ clapH }" />`,
		'		</clipPath>',
		'	</defs>',
		`	<rect x="0" y="0" width="${ w }" height="${ h }" fill="url(#slate-outer-bg)" />`
	];

	// Broadcast action-safe corner registration marks
	parts.push( '	<g id="slate-safe-marks" stroke="#263145" stroke-width="' + Math.max( 1, Math.round( 1.5 * scale * 10 ) / 10 ) + '" fill="none">' );
	parts.push( `		<polyline points="${ safeX },${ safeY + tickLen } ${ safeX },${ safeY } ${ safeX + tickLen },${ safeY }" />` );
	parts.push( `		<polyline points="${ w - safeX - tickLen },${ safeY } ${ w - safeX },${ safeY } ${ w - safeX },${ safeY + tickLen }" />` );
	parts.push( `		<polyline points="${ safeX },${ h - safeY - tickLen } ${ safeX },${ h - safeY } ${ safeX + tickLen },${ h - safeY }" />` );
	parts.push( `		<polyline points="${ w - safeX - tickLen },${ h - safeY } ${ w - safeX },${ h - safeY } ${ w - safeX },${ h - safeY - tickLen }" />` );
	parts.push( '	</g>' );

	// Main clapperboard container clipped to rounded outer frame
	parts.push( '	<g id="slate-board" clip-path="url(#slate-board-clip)">' );
	parts.push( `		<rect x="${ bx }" y="${ by }" width="${ bw }" height="${ bh }" fill="url(#slate-board-bg)" />` );

	// 1. Top angled white/black Hollywood clapperboard sticks bar
	const stickMidY = yClap + Math.round( clapH * 0.5 );
	const hingeW = Math.round( clapH * 1.15 );
	const stripeCount = 12;
	const stripeSpan = ( bw - hingeW ) / stripeCount;
	const slant = Math.round( clapH * 0.42 );

	parts.push( '		<g id="slate-clapper-sticks" clip-path="url(#slate-clapper-clip)">' );
	parts.push( `			<rect x="${ bx }" y="${ yClap }" width="${ bw }" height="${ clapH }" fill="#10131a" />` );

	for ( let i = - 1; i <= stripeCount + 1; i ++ ) {

		const isWhite = ( ( i % 2 ) + 2 ) % 2 === 0;
		const fill = isWhite ? '#f2f5fa' : '#10131a';
		const x0 = bx + hingeW + i * stripeSpan;
		const x1 = x0 + stripeSpan;

		// Top clapper stick (chevrons angled right)
		const topPts = `${ x0.toFixed( 1 ) },${ yClap } ${ x1.toFixed( 1 ) },${ yClap } ${ ( x1 - slant ).toFixed( 1 ) },${ stickMidY } ${ ( x0 - slant ).toFixed( 1 ) },${ stickMidY }`;
		parts.push( `			<polygon points="${ topPts }" fill="${ fill }" />` );

		// Bottom clapper stick (complementary chevrons angled left)
		const botPts = `${ ( x0 - slant ).toFixed( 1 ) },${ stickMidY } ${ ( x1 - slant ).toFixed( 1 ) },${ stickMidY } ${ x1.toFixed( 1 ) },${ yClap + clapH } ${ x0.toFixed( 1 ) },${ yClap + clapH }`;
		parts.push( `			<polygon points="${ botPts }" fill="${ fill }" />` );

	}

	// Clapper stick hinge seam & metallic pivot plate with 3 rivets
	parts.push( `			<line x1="${ bx }" y1="${ stickMidY }" x2="${ bx + bw }" y2="${ stickMidY }" stroke="#090b10" stroke-width="${ Math.max( 2, Math.round( 3 * scale ) ) }" />` );
	parts.push( `			<rect x="${ bx }" y="${ yClap }" width="${ hingeW }" height="${ clapH }" fill="#1b2230" />` );
	parts.push( `			<line x1="${ bx + hingeW }" y1="${ yClap }" x2="${ bx + hingeW }" y2="${ yClap + clapH }" stroke="#323d54" stroke-width="${ strokeW }" />` );

	const rivetR = Math.max( 3, Math.round( 6.5 * scale ) );
	const r1x = bx + Math.round( hingeW * 0.28 );
	const r2x = bx + Math.round( hingeW * 0.72 );
	const rTopY = yClap + Math.round( clapH * 0.28 );
	const rBotY = yClap + Math.round( clapH * 0.72 );
	const rMidY = yClap + Math.round( clapH * 0.50 );

	parts.push( `			<circle cx="${ r1x }" cy="${ rTopY }" r="${ rivetR }" fill="#8d9bb5" stroke="#0d1017" stroke-width="${ Math.max( 1, Math.round( 1.5 * scale ) ) }" />` );
	parts.push( `			<circle cx="${ r2x }" cy="${ rMidY }" r="${ rivetR }" fill="#8d9bb5" stroke="#0d1017" stroke-width="${ Math.max( 1, Math.round( 1.5 * scale ) ) }" />` );
	parts.push( `			<circle cx="${ r1x }" cy="${ rBotY }" r="${ rivetR }" fill="#8d9bb5" stroke="#0d1017" stroke-width="${ Math.max( 1, Math.round( 1.5 * scale ) ) }" />` );
	parts.push( `			<rect x="${ bx }" y="${ yClap + clapH - Math.max( 2, Math.round( 3 * scale ) ) }" width="${ bw }" height="${ Math.max( 2, Math.round( 3 * scale ) ) }" fill="#f5b942" />` );
	parts.push( '		</g>' );

	// 2. Production header band (PROJECT / DIRECTOR / CAMERA + DATE)
	const colProjW = Math.round( bw * 0.56 );
	const colDirW = Math.round( bw * 0.26 );
	const colCamW = bw - colProjW - colDirW;
	const xDir = bx + colProjW;
	const xCam = xDir + colDirW;

	const projFontSize = _fitFontSize( projectText, colProjW - cellPadX * 2, 46 * scale, 18 * scale );
	const dirFontSize = _fitFontSize( directorText, colDirW - cellPadX * 2, 28 * scale, 14 * scale );
	const camFontSize = _fitFontSize( cameraText, colCamW - cellPadX * 2, 24 * scale, 12 * scale );

	parts.push( '		<g id="slate-header">' );
	parts.push( `			<line x1="${ bx }" y1="${ yHeader + headerH }" x2="${ bx + bw }" y2="${ yHeader + headerH }" stroke="#293347" stroke-width="${ strokeW }" />` );
	parts.push( `			<line x1="${ xDir }" y1="${ yHeader }" x2="${ xDir }" y2="${ yHeader + headerH }" stroke="#293347" stroke-width="${ strokeW }" />` );
	parts.push( `			<line x1="${ xCam }" y1="${ yHeader }" x2="${ xCam }" y2="${ yHeader + headerH }" stroke="#293347" stroke-width="${ strokeW }" />` );

	parts.push( `			<text x="${ bx + cellPadX }" y="${ yHeader + Math.round( headerH * 0.28 ) }" fill="#8e9db8" font-family="${ fontMono }" font-size="${ labelSize }" font-weight="700" letter-spacing="${ ( 1.8 * scale ).toFixed( 1 ) }">PRODUCTION</text>` );
	parts.push( `			<text x="${ bx + cellPadX }" y="${ yHeader + Math.round( headerH * 0.74 ) }" fill="#f4f7fc" font-family="${ fontSans }" font-size="${ projFontSize }" font-weight="800" letter-spacing="${ ( 0.8 * scale ).toFixed( 1 ) }">${ _escapeXML( projectText ) }</text>` );

	parts.push( `			<text x="${ xDir + cellPadX }" y="${ yHeader + Math.round( headerH * 0.28 ) }" fill="#8e9db8" font-family="${ fontMono }" font-size="${ labelSize }" font-weight="700" letter-spacing="${ ( 1.8 * scale ).toFixed( 1 ) }">DIRECTOR</text>` );
	parts.push( `			<text x="${ xDir + cellPadX }" y="${ yHeader + Math.round( headerH * 0.72 ) }" fill="#dce4f2" font-family="${ fontSans }" font-size="${ dirFontSize }" font-weight="700">${ _escapeXML( directorText ) }</text>` );

	const camPillX = xCam + cellPadX;
	const camPillY = yHeader + Math.round( headerH * 0.16 );
	const camPillW = colCamW - cellPadX * 2;
	const camPillH = Math.round( headerH * 0.42 );
	parts.push( `			<rect x="${ camPillX }" y="${ camPillY }" width="${ camPillW }" height="${ camPillH }" rx="${ Math.max( 3, Math.round( 6 * scale ) ) }" fill="#1c273b" stroke="#57c7ff" stroke-opacity="0.65" stroke-width="${ Math.max( 1, Math.round( 1.5 * scale * 10 ) / 10 ) }" />` );
	parts.push( `			<text x="${ camPillX + Math.round( camPillW * 0.5 ) }" y="${ camPillY + Math.round( camPillH * 0.68 ) }" text-anchor="middle" fill="#57c7ff" font-family="${ fontMono }" font-size="${ camFontSize }" font-weight="800">${ _escapeXML( cameraText ) }</text>` );
	parts.push( `			<text x="${ xCam + Math.round( colCamW * 0.5 ) }" y="${ yHeader + Math.round( headerH * 0.84 ) }" text-anchor="middle" fill="#9aa7bd" font-family="${ fontMono }" font-size="${ Math.max( 9, Math.round( 17 * scale ) ) }" font-weight="600">${ _escapeXML( dateText ) }</text>` );
	parts.push( '		</g>' );

	// 3. Bold uppercase SCENE / SHOT / TAKE production cells
	const sceneW = Math.round( bw * 0.34 );
	const shotW = Math.round( bw * 0.44 );
	const takeW = bw - sceneW - shotW;
	const xShot = bx + sceneW;
	const xTake = xShot + shotW;

	const sceneFontSize = _fitFontSize( sceneText, sceneW - cellPadX * 2, 88 * scale, 22 * scale, 0.64 );
	const shotFontSize = _fitFontSize( shotText, shotW - cellPadX * 2, 88 * scale, 22 * scale, 0.64 );
	const takeFontSize = _fitFontSize( takeText, takeW - cellPadX * 2, 96 * scale, 28 * scale, 0.64 );

	parts.push( '		<g id="slate-production-cells">' );
	parts.push( `			<rect x="${ bx }" y="${ yCells }" width="${ bw }" height="${ cellsH }" fill="#0f131c" />` );
	parts.push( `			<line x1="${ bx }" y1="${ yCells + cellsH }" x2="${ bx + bw }" y2="${ yCells + cellsH }" stroke="#293347" stroke-width="${ strokeW }" />` );
	parts.push( `			<line x1="${ xShot }" y1="${ yCells }" x2="${ xShot }" y2="${ yCells + cellsH }" stroke="#293347" stroke-width="${ strokeW }" />` );
	parts.push( `			<line x1="${ xTake }" y1="${ yCells }" x2="${ xTake }" y2="${ yCells + cellsH }" stroke="#293347" stroke-width="${ strokeW }" />` );

	// SCENE
	parts.push( `			<text x="${ bx + cellPadX }" y="${ yCells + Math.round( cellsH * 0.18 ) }" fill="#8e9db8" font-family="${ fontMono }" font-size="${ labelSize }" font-weight="700" letter-spacing="${ ( 2.2 * scale ).toFixed( 1 ) }">SCENE</text>` );
	parts.push( `			<text x="${ bx + Math.round( sceneW * 0.5 ) }" y="${ yCells + Math.round( cellsH * 0.72 ) }" text-anchor="middle" fill="#ffffff" font-family="${ fontSans }" font-size="${ sceneFontSize }" font-weight="900">${ _escapeXML( sceneText ) }</text>` );

	// SHOT
	parts.push( `			<text x="${ xShot + cellPadX }" y="${ yCells + Math.round( cellsH * 0.18 ) }" fill="#8e9db8" font-family="${ fontMono }" font-size="${ labelSize }" font-weight="700" letter-spacing="${ ( 2.2 * scale ).toFixed( 1 ) }">SHOT</text>` );
	parts.push( `			<text x="${ xShot + Math.round( shotW * 0.5 ) }" y="${ yCells + Math.round( cellsH * 0.72 ) }" text-anchor="middle" fill="#ffffff" font-family="${ fontSans }" font-size="${ shotFontSize }" font-weight="900">${ _escapeXML( shotText ) }</text>` );

	// TAKE
	parts.push( `			<text x="${ xTake + cellPadX }" y="${ yCells + Math.round( cellsH * 0.18 ) }" fill="#f5b942" font-family="${ fontMono }" font-size="${ labelSize }" font-weight="700" letter-spacing="${ ( 2.2 * scale ).toFixed( 1 ) }">TAKE</text>` );
	parts.push( `			<text x="${ xTake + Math.round( takeW * 0.5 ) }" y="${ yCells + Math.round( cellsH * 0.74 ) }" text-anchor="middle" fill="#f5b942" font-family="${ fontMono }" font-size="${ takeFontSize }" font-weight="900">${ _escapeXML( takeText ) }</text>` );
	parts.push( '		</g>' );

	// 4. Live Digital Timecode + Production Notes band
	const tcColW = Math.round( bw * 0.44 );
	const notesColW = bw - tcColW;
	const xNotes = bx + tcColW;

	const ledPadX = Math.round( 22 * scale );
	const ledPadY = Math.round( 16 * scale );
	const ledX = bx + ledPadX;
	const ledY = yTc + ledPadY;
	const ledW = tcColW - ledPadX * 2;
	const ledH = tcH - ledPadY * 2;
	const tcFontSize = _fitFontSize( timecodeText, ledW - Math.round( 44 * scale ), 58 * scale, 20 * scale, 0.62 );
	const notesFontSize = _fitFontSize( notesText, notesColW - cellPadX * 2, 23 * scale, 12 * scale, 0.54 );

	parts.push( '		<g id="slate-timecode">' );
	parts.push( `			<line x1="${ bx }" y1="${ yTc + tcH }" x2="${ bx + bw }" y2="${ yTc + tcH }" stroke="#293347" stroke-width="${ strokeW }" />` );
	parts.push( `			<line x1="${ xNotes }" y1="${ yTc }" x2="${ xNotes }" y2="${ yTc + tcH }" stroke="#293347" stroke-width="${ strokeW }" />` );
	parts.push( `			<rect x="${ ledX }" y="${ ledY }" width="${ ledW }" height="${ ledH }" rx="${ Math.max( 4, Math.round( 8 * scale ) ) }" fill="#06080c" stroke="#2c374c" stroke-width="${ strokeW }" />` );
	parts.push( `			<circle cx="${ ledX + Math.round( 20 * scale ) }" cy="${ ledY + Math.round( ledH * 0.24 ) }" r="${ Math.max( 3, Math.round( 5 * scale ) ) }" fill="#ff453a" />` );
	parts.push( `			<text x="${ ledX + Math.round( 34 * scale ) }" y="${ ledY + Math.round( ledH * 0.30 ) }" fill="#9aa7bd" font-family="${ fontMono }" font-size="${ smallSize }" font-weight="700" letter-spacing="${ ( 1.8 * scale ).toFixed( 1 ) }">TIMECODE</text>` );
	parts.push( `			<text x="${ ledX + Math.round( ledW * 0.5 ) }" y="${ ledY + Math.round( ledH * 0.80 ) }" text-anchor="middle" fill="#ff5449" font-family="${ fontMono }" font-size="${ tcFontSize }" font-weight="800" letter-spacing="${ ( 3.0 * scale ).toFixed( 1 ) }">${ _escapeXML( timecodeText ) }</text>` );
	parts.push( '		</g>' );

	parts.push( '		<g id="slate-notes">' );
	parts.push( `			<text x="${ xNotes + cellPadX }" y="${ yTc + Math.round( tcH * 0.28 ) }" fill="#8e9db8" font-family="${ fontMono }" font-size="${ labelSize }" font-weight="700" letter-spacing="${ ( 1.8 * scale ).toFixed( 1 ) }">NOTES</text>` );
	parts.push( `			<text x="${ xNotes + cellPadX }" y="${ yTc + Math.round( tcH * 0.66 ) }" fill="#dce4f2" font-family="${ fontSans }" font-size="${ notesFontSize }" font-weight="500">${ _escapeXML( notesText ) }</text>` );

	if ( meta.startFrame !== null && meta.durationFrames !== null ) {

		const rangeTag = `START F${ String( meta.startFrame ).padStart( 4, '0' ) }  |  DUR ${ meta.durationFrames } FRAMES`;
		parts.push( `			<text x="${ bx + bw - cellPadX }" y="${ yTc + Math.round( tcH * 0.28 ) }" text-anchor="end" fill="#57c7ff" font-family="${ fontMono }" font-size="${ smallSize }" font-weight="700">${ _escapeXML( rangeTag ) }</text>` );

	}

	parts.push( '		</g>' );

	// 5. Technical Strip (LENS / SENSOR / FPS / RES / LOOK / COLOR)
	const techCells = [
		{ label: 'LENS', value: _truncate( meta.lens, 28 ), weight: 0.21, accent: '#eef2f8' },
		{ label: 'SENSOR', value: _truncate( meta.sensor.toUpperCase(), 18 ), weight: 0.16, accent: '#57c7ff' },
		{ label: 'FPS', value: `${ meta.fps } FPS`, weight: 0.11, accent: '#eef2f8' },
		{ label: 'RES', value: meta.resolution, weight: 0.14, accent: '#eef2f8' },
		{ label: 'LOOK', value: _truncate( meta.lookPreset.toUpperCase(), 24 ), weight: 0.19, accent: '#f5b942' },
		{ label: 'COLOR', value: _truncate( meta.colorSpace, 24 ), weight: 0.19, accent: '#b78bfa' }
	];

	parts.push( '		<g id="slate-tech-strip">' );
	parts.push( `			<rect x="${ bx }" y="${ yTech }" width="${ bw }" height="${ techH }" fill="#121722" />` );
	parts.push( `			<line x1="${ bx }" y1="${ yTech + techH }" x2="${ bx + bw }" y2="${ yTech + techH }" stroke="#293347" stroke-width="${ strokeW }" />` );

	let techCursorX = bx;

	for ( let i = 0; i < techCells.length; i ++ ) {

		const cell = techCells[ i ];
		const isLast = i === techCells.length - 1;
		const cellW = isLast ? ( bx + bw - techCursorX ) : Math.round( bw * cell.weight );
		const innerPad = Math.round( 18 * scale );
		const valSize = _fitFontSize( cell.value, cellW - innerPad * 2, 24 * scale, 11 * scale, 0.60 );

		if ( i > 0 ) {

			parts.push( `			<line x1="${ techCursorX }" y1="${ yTech }" x2="${ techCursorX }" y2="${ yTech + techH }" stroke="#293347" stroke-width="${ strokeW }" />` );

		}

		parts.push( `			<text x="${ techCursorX + innerPad }" y="${ yTech + Math.round( techH * 0.30 ) }" fill="#8e9db8" font-family="${ fontMono }" font-size="${ smallSize }" font-weight="700" letter-spacing="${ ( 1.5 * scale ).toFixed( 1 ) }">${ cell.label }</text>` );
		parts.push( `			<text x="${ techCursorX + innerPad }" y="${ yTech + Math.round( techH * 0.72 ) }" fill="${ cell.accent }" font-family="${ fontMono }" font-size="${ valSize }" font-weight="700">${ _escapeXML( cell.value ) }</text>` );

		techCursorX += cellW;

	}

	parts.push( '		</g>' );

	// 6A. Authentic 7-Bar SMPTE Color Reference Bars
	parts.push( '		<g id="slate-smpte-bars">' );

	for ( let i = 0; i < _SMPTE_BARS.length; i ++ ) {

		const bar = _SMPTE_BARS[ i ];
		const x0 = bx + Math.round( ( bw * i ) / _SMPTE_BARS.length );
		const x1 = bx + Math.round( ( bw * ( i + 1 ) ) / _SMPTE_BARS.length );
		const barW = x1 - x0;

		parts.push( `			<rect data-smpte-bar="${ bar.name }" x="${ x0 }" y="${ yCalib }" width="${ barW }" height="${ smpteH }" fill="${ bar.color }" />` );

	}

	parts.push( '		</g>' );

	// 6B. 11-Step Grayscale Step Wedge (0% black -> 100% white)
	const wedgeFontSize = Math.max( 8, Math.round( 12 * scale ) );
	parts.push( '		<g id="slate-grayscale-wedge">' );

	for ( let i = 0; i < _GRAYSCALE_STEPS.length; i ++ ) {

		const step = _GRAYSCALE_STEPS[ i ];
		const x0 = bx + Math.round( ( bw * i ) / _GRAYSCALE_STEPS.length );
		const x1 = bx + Math.round( ( bw * ( i + 1 ) ) / _GRAYSCALE_STEPS.length );
		const stepW = x1 - x0;

		parts.push( `			<rect data-gray-step="${ step.pct }" x="${ x0 }" y="${ yWedge }" width="${ stepW }" height="${ wedgeH }" fill="${ step.color }" />` );
		parts.push( `			<text x="${ x0 + Math.round( stepW * 0.5 ) }" y="${ yWedge + Math.round( wedgeH * 0.62 ) }" text-anchor="middle" fill="${ step.textColor }" font-family="${ fontMono }" font-size="${ wedgeFontSize }" font-weight="700">${ step.pct }%</text>` );

	}

	parts.push( '		</g>' );
	parts.push( '	</g>' );

	// Crisp outer border around the clapperboard
	parts.push( `	<rect x="${ bx }" y="${ by }" width="${ bw }" height="${ bh }" rx="${ radius }" ry="${ radius }" fill="none" stroke="#313d54" stroke-width="${ strokeW }" />` );
	parts.push( '</svg>' );

	return parts.join( '\n' );

}

/**
 * Generates a full-bleed self-contained HTML5 head-leader slate page wrapping the vector
 * clapperboard SVG from {@link generateSlateSVG}. Ready to capture as frame 0 via
 * `HeadlessRunner` or inspect directly in any browser.
 *
 * @param {Object} [options={}] - Slate metadata options (same shape as {@link formatSlateMetadata}).
 * @return {string} Complete standalone HTML5 document string.
 */
function generateSlateHTML( options = {} ) {

	const meta = formatSlateMetadata( options );
	const svg = generateSlateSVG( meta );
	const takeLabel = typeof meta.take === 'number' ? _pad2( meta.take ) : String( meta.take );
	const title = `${ meta.project } — SC ${ meta.scene } / SH ${ meta.shot } / TK ${ takeLabel } — Cinema Slate`;
	const safeJson = JSON.stringify( meta ).replace( /</g, '\\u003c' ).replace( />/g, '\\u003e' ).replace( /&/g, '\\u0026' );

	return [
		'<!DOCTYPE html>',
		'<html lang="en">',
		'<head>',
		'<meta charset="utf-8">',
		'<meta name="viewport" content="width=device-width, initial-scale=1">',
		`<title>${ _escapeXML( title ) }</title>`,
		'<style>',
		'* { box-sizing: border-box; margin: 0; padding: 0; }',
		'html, body { width: 100%; height: 100%; background: #06080c; overflow: hidden; }',
		'.slate-stage { width: 100vw; height: 100vh; display: flex; align-items: center; justify-content: center; background: #06080c; }',
		'.slate-stage svg { width: 100%; height: 100%; max-width: 100vw; max-height: 100vh; display: block; object-fit: contain; }',
		'</style>',
		'</head>',
		'<body>',
		'<main class="slate-stage">',
		svg,
		'</main>',
		`<script type="application/json" id="slate-metadata">${ safeJson }</script>`,
		'</body>',
		'</html>'
	].join( '\n' );

}

export {
	formatSlateMetadata,
	generateSlateSVG,
	generateSlateHTML
};
