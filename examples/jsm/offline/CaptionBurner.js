/**
 * Zero-dependency studio caption / subtitle generator, parser, and FFmpeg burn-in helper
 * for Rusty3JS offline films, explainers, and short-form social deliverables.
 *
 * Supports:
 * - Standards-compliant SubRip (`.srt`) generation and round-trip parsing.
 * - Standards-compliant WebVTT (`.vtt`) generation with optional `<v Speaker>` tags.
 * - Styled Advanced SubStation Alpha (`.ass`) generation across 4 deeply frozen studio presets
 *   (`STUDIO_CLEAN`, `VIRAL_POP`, `CINEMA_SUBTITLE`, `DOC_LOWER_THIRD`) with progressive
 *   word-by-word `{\kf<cs>}` karaoke highlighting for modern Reels/Shorts/TikTok captions.
 * - Deterministic FFmpeg burn-in CLI argument builder (`buildCaptionBurnArgs`) with full
 *   Windows drive-letter / backslash / quote filtergraph escaping, plus `burnCaptions`.
 *
 * @module CaptionBurner
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
 * Zero-pads a non-negative integer to at least two digits.
 *
 * @private
 * @param {number} n - Non-negative integer.
 * @return {string} Two-or-more digit padded string.
 */
function _pad2( n ) {

	return n < 10 ? '0' + n : String( n );

}

/**
 * Zero-pads a non-negative integer to at least three digits.
 *
 * @private
 * @param {number} n - Non-negative integer.
 * @return {string} Three-or-more digit padded string.
 */
function _pad3( n ) {

	if ( n < 10 ) return '00' + n;
	if ( n < 100 ) return '0' + n;
	return String( n );

}

/**
 * Deeply frozen Advanced SubStation Alpha (`.ass`) caption style presets.
 *
 * ASS color syntax is `&HAABBGGRR` (hex alpha, blue, green, red; `00` alpha = opaque).
 * In ASS karaoke mode (`\kf`), unspoken words render in `secondaryColor` and sweep smoothly
 * into `primaryColor` as each word is highlighted.
 *
 * @constant
 * @type {Object<string, Object>}
 */
const CAPTION_STYLES = _deepFreeze( {
	STUDIO_CLEAN: {
		name: 'STUDIO_CLEAN',
		description: 'Clean modern sans-serif explainer captions with crisp subtle shadow.',
		fontName: 'Inter',
		fontSize: 54,
		primaryColor: '&H00FFFFFF',
		secondaryColor: '&H00A8B4C4',
		outlineColor: '&H0012141A',
		backColor: '&H80000000',
		bold: - 1,
		italic: 0,
		underline: 0,
		strikeOut: 0,
		scaleX: 100,
		scaleY: 100,
		spacing: 0.5,
		angle: 0,
		borderStyle: 1,
		outline: 3,
		shadow: 1.5,
		alignment: 2,
		marginL: 80,
		marginR: 80,
		marginV: 64,
		encoding: 1
	},
	VIRAL_POP: {
		name: 'VIRAL_POP',
		description: 'Bold high-contrast kinetic social captions with gold-yellow karaoke highlight.',
		fontName: 'Montserrat',
		fontSize: 72,
		primaryColor: '&H0000E6FF',
		secondaryColor: '&H00FFFFFF',
		outlineColor: '&H00000000',
		backColor: '&H96000000',
		bold: - 1,
		italic: 0,
		underline: 0,
		strikeOut: 0,
		scaleX: 100,
		scaleY: 100,
		spacing: 1.0,
		angle: 0,
		borderStyle: 1,
		outline: 5,
		shadow: 2.5,
		alignment: 2,
		marginL: 64,
		marginR: 64,
		marginV: 110,
		encoding: 1
	},
	CINEMA_SUBTITLE: {
		name: 'CINEMA_SUBTITLE',
		description: 'Classic theatrical ivory subtitle framing tuned for 16:9 and 2.39:1 cinema.',
		fontName: 'Arial',
		fontSize: 48,
		primaryColor: '&H00F2F7FA',
		secondaryColor: '&H00B0B8C0',
		outlineColor: '&H000A0A0A',
		backColor: '&H64000000',
		bold: 0,
		italic: 0,
		underline: 0,
		strikeOut: 0,
		scaleX: 100,
		scaleY: 100,
		spacing: 0.4,
		angle: 0,
		borderStyle: 1,
		outline: 2,
		shadow: 2,
		alignment: 2,
		marginL: 120,
		marginR: 120,
		marginV: 54,
		encoding: 1
	},
	DOC_LOWER_THIRD: {
		name: 'DOC_LOWER_THIRD',
		description: 'Documentary lower-third opaque caption plate aligned bottom-left.',
		fontName: 'Helvetica Neue',
		fontSize: 44,
		primaryColor: '&H00FFFFFF',
		secondaryColor: '&H0090D8FF',
		outlineColor: '&H00141820',
		backColor: '&HAA141820',
		bold: - 1,
		italic: 0,
		underline: 0,
		strikeOut: 0,
		scaleX: 100,
		scaleY: 100,
		spacing: 0.5,
		angle: 0,
		borderStyle: 3,
		outline: 12,
		shadow: 0,
		alignment: 1,
		marginL: 96,
		marginR: 96,
		marginV: 72,
		encoding: 1
	}
} );

/**
 * Formats a timestamp in seconds into SubRip (`.srt`) format: `HH:MM:SS,mmm`.
 *
 * Negative or non-finite values are clamped to `00:00:00,000`.
 *
 * @param {number} seconds - Time offset in seconds.
 * @return {string} SRT timestamp string.
 */
function formatSRTTime( seconds ) {

	const safe = Number.isFinite( seconds ) && seconds > 0 ? seconds : 0;
	const totalMs = Math.round( safe * 1000 );
	const ms = totalMs % 1000;
	const totalSec = Math.floor( totalMs / 1000 );
	const s = totalSec % 60;
	const totalMin = Math.floor( totalSec / 60 );
	const m = totalMin % 60;
	const h = Math.floor( totalMin / 60 );

	return `${ _pad2( h ) }:${ _pad2( m ) }:${ _pad2( s ) },${ _pad3( ms ) }`;

}

/**
 * Formats a timestamp in seconds into WebVTT (`.vtt`) format: `HH:MM:SS.mmm`.
 *
 * Negative or non-finite values are clamped to `00:00:00.000`.
 *
 * @param {number} seconds - Time offset in seconds.
 * @return {string} WebVTT timestamp string.
 */
function formatVTTTime( seconds ) {

	const safe = Number.isFinite( seconds ) && seconds > 0 ? seconds : 0;
	const totalMs = Math.round( safe * 1000 );
	const ms = totalMs % 1000;
	const totalSec = Math.floor( totalMs / 1000 );
	const s = totalSec % 60;
	const totalMin = Math.floor( totalSec / 60 );
	const m = totalMin % 60;
	const h = Math.floor( totalMin / 60 );

	return `${ _pad2( h ) }:${ _pad2( m ) }:${ _pad2( s ) }.${ _pad3( ms ) }`;

}

/**
 * Formats a timestamp in seconds into Advanced SubStation Alpha (`.ass`) format: `H:MM:SS.cc`.
 *
 * Negative or non-finite values are clamped to `0:00:00.00`.
 *
 * @param {number} seconds - Time offset in seconds.
 * @return {string} ASS timestamp string with centisecond precision.
 */
function formatASSTime( seconds ) {

	const safe = Number.isFinite( seconds ) && seconds > 0 ? seconds : 0;
	const totalCs = Math.round( safe * 100 );
	const cs = totalCs % 100;
	const totalSec = Math.floor( totalCs / 100 );
	const s = totalSec % 60;
	const totalMin = Math.floor( totalSec / 60 );
	const m = totalMin % 60;
	const h = Math.floor( totalMin / 60 );

	return `${ h }:${ _pad2( m ) }:${ _pad2( s ) }.${ _pad2( cs ) }`;

}

/**
 * Validates and normalizes an array of caption cues.
 *
 * @private
 * @param {Array<Object>} cues - Raw cue objects `{ start, end, text, speaker?, words? }`.
 * @param {string} fnName - Calling function name for error context.
 * @return {Array<Object>} Validated cue array.
 */
function _normalizeCues( cues, fnName ) {

	if ( ! Array.isArray( cues ) ) {

		throw new Error( `${ fnName }: cues must be an array.` );

	}

	const result = [];

	for ( let i = 0; i < cues.length; i ++ ) {

		const cue = cues[ i ];

		if ( ! cue || typeof cue !== 'object' ) {

			throw new Error( `${ fnName }: cues[${ i }] must be an object.` );

		}

		if ( typeof cue.start !== 'number' || ! Number.isFinite( cue.start ) || cue.start < 0 ) {

			throw new Error( `${ fnName }: cues[${ i }].start must be a non-negative finite number.` );

		}

		if ( typeof cue.end !== 'number' || ! Number.isFinite( cue.end ) || cue.end < cue.start ) {

			throw new Error( `${ fnName }: cues[${ i }].end must be a finite number >= start.` );

		}

		if ( typeof cue.text !== 'string' ) {

			throw new Error( `${ fnName }: cues[${ i }].text must be a string.` );

		}

		result.push( {
			start: cue.start,
			end: cue.end,
			text: cue.text.replace( /\r\n/g, '\n' ).replace( /\r/g, '\n' ),
			speaker: typeof cue.speaker === 'string' && cue.speaker.trim().length > 0 ? cue.speaker.trim() : null,
			words: Array.isArray( cue.words ) ? cue.words : null
		} );

	}

	return result;

}

const SRT_TIMECODE_RE = /^\s*(\d{1,3}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,3}):(\d{2}):(\d{2})[,.](\d{1,3})(?:\s+.*)?$/;

/**
 * Converts parsed timestamp capture groups into exact seconds rounded to milliseconds.
 *
 * @private
 * @param {string} hStr - Hours digits.
 * @param {string} mStr - Minutes digits.
 * @param {string} sStr - Seconds digits.
 * @param {string} msStr - Fractional millisecond digits (1 to 3 digits).
 * @return {number} Timestamp in seconds.
 */
function _parseTimeParts( hStr, mStr, sStr, msStr ) {

	const h = Number( hStr );
	const m = Number( mStr );
	const s = Number( sStr );
	const ms = Number( msStr.padEnd( 3, '0' ) );
	const totalMs = ( ( h * 3600 ) + ( m * 60 ) + s ) * 1000 + ms;

	return totalMs / 1000;

}

/**
 * Parses a SubRip (`.srt`) subtitle string into an array of `{ start, end, text }` cues.
 *
 * Handles UTF-8 BOM, CRLF/LF/CR line endings, both `,` and `.` millisecond separators,
 * optional cue sequence numbers, and multi-line caption payloads.
 *
 * @param {string} srtText - Raw SRT subtitle file contents.
 * @return {Array<{ start: number, end: number, text: string }>} Parsed cues in order.
 */
function parseSRT( srtText ) {

	if ( typeof srtText !== 'string' ) {

		throw new Error( 'parseSRT: srtText must be a string.' );

	}

	const cleaned = srtText.replace( /^\uFEFF/, '' ).replace( /\r\n/g, '\n' ).replace( /\r/g, '\n' ).trim();

	if ( cleaned.length === 0 ) return [];

	const blocks = cleaned.split( /\n\s*\n/ );
	const cues = [];

	for ( let i = 0; i < blocks.length; i ++ ) {

		const lines = blocks[ i ].split( '\n' );
		let tcIndex = - 1;
		let match = null;

		for ( let j = 0; j < lines.length; j ++ ) {

			const candidate = SRT_TIMECODE_RE.exec( lines[ j ] );

			if ( candidate ) {

				tcIndex = j;
				match = candidate;
				break;

			}

		}

		if ( ! match ) continue;

		const start = _parseTimeParts( match[ 1 ], match[ 2 ], match[ 3 ], match[ 4 ] );
		const end = _parseTimeParts( match[ 5 ], match[ 6 ], match[ 7 ], match[ 8 ] );
		const text = lines.slice( tcIndex + 1 ).join( '\n' );

		cues.push( { start, end, text } );

	}

	return cues;

}

/**
 * Generates a standards-compliant SubRip (`.srt`) subtitle string from an array of cues.
 *
 * @param {Array<{ start: number, end: number, text: string, speaker?: string }>} cues - Subtitle cues.
 * @return {string} Formatted SRT subtitle document.
 */
function generateSRT( cues ) {

	const normalized = _normalizeCues( cues, 'generateSRT' );

	if ( normalized.length === 0 ) return '';

	const blocks = [];

	for ( let i = 0; i < normalized.length; i ++ ) {

		const cue = normalized[ i ];
		const startStr = formatSRTTime( cue.start );
		const endStr = formatSRTTime( cue.end );

		blocks.push( `${ i + 1 }\n${ startStr } --> ${ endStr }\n${ cue.text }` );

	}

	return blocks.join( '\n\n' ) + '\n';

}

/**
 * Generates a standards-compliant WebVTT (`.vtt`) subtitle string from an array of cues.
 *
 * Emits standard `<v Speaker>` voice spans when `cue.speaker` is provided.
 *
 * @param {Array<{ start: number, end: number, text: string, speaker?: string }>} cues - Subtitle cues.
 * @return {string} Formatted WebVTT document starting with `WEBVTT`.
 */
function generateVTT( cues ) {

	const normalized = _normalizeCues( cues, 'generateVTT' );

	if ( normalized.length === 0 ) return 'WEBVTT\n';

	const blocks = [];

	for ( let i = 0; i < normalized.length; i ++ ) {

		const cue = normalized[ i ];
		const startStr = formatVTTTime( cue.start );
		const endStr = formatVTTTime( cue.end );
		const payload = cue.speaker ? `<v ${ cue.speaker }>${ cue.text }</v>` : cue.text;

		blocks.push( `${ startStr } --> ${ endStr }\n${ payload }` );

	}

	return `WEBVTT\n\n${ blocks.join( '\n\n' ) }\n`;

}

/**
 * Resolves a style preset name or custom style object into a full ASS V4+ style definition.
 *
 * @private
 * @param {(string|Object)} styleInput - Preset key from {@link CAPTION_STYLES} or custom style override object.
 * @return {Object} Complete ASS V4+ style descriptor.
 */
function _resolveASSStyle( styleInput ) {

	if ( styleInput === undefined || styleInput === null ) {

		return CAPTION_STYLES.STUDIO_CLEAN;

	}

	if ( typeof styleInput === 'string' ) {

		const key = styleInput.trim().toUpperCase();
		const preset = CAPTION_STYLES[ key ];

		if ( ! preset ) {

			throw new Error( `generateASS: Unknown caption style "${ styleInput }". Expected one of: ${ Object.keys( CAPTION_STYLES ).join( ', ' ) }.` );

		}

		return preset;

	}

	if ( typeof styleInput === 'object' && ! Array.isArray( styleInput ) ) {

		return Object.assign( {}, CAPTION_STYLES.STUDIO_CLEAN, styleInput, {
			name: typeof styleInput.name === 'string' && styleInput.name.trim().length > 0
				? styleInput.name.trim().replace( /,/g, ' ' )
				: 'CUSTOM'
		} );

	}

	throw new Error( 'generateASS: options.style must be a preset name string or style configuration object.' );

}

/**
 * Formats an ASS dialogue text payload with progressive `{\kf<cs>}` word-by-word karaoke tags.
 *
 * Uses explicit `cue.words` timing entries when provided, or evenly distributes cue duration
 * across whitespace-delimited words in `cue.text` with zero centisecond drift.
 *
 * @private
 * @param {Object} cue - Normalized cue object.
 * @return {string} ASS dialogue payload containing `{\kf<cs>}` tags.
 */
function _formatASSKaraokeText( cue ) {

	if ( cue.words && cue.words.length > 0 ) {

		const parts = [];
		let cursor = cue.start;

		for ( let i = 0; i < cue.words.length; i ++ ) {

			const entry = cue.words[ i ];

			if ( ! entry || typeof entry.word !== 'string' ) continue;

			const wordStart = Number.isFinite( entry.start ) ? entry.start : cursor;
			const wordEnd = Number.isFinite( entry.end ) && entry.end >= wordStart ? entry.end : wordStart;
			const gapCs = Math.round( ( wordStart - cursor ) * 100 );

			if ( gapCs > 0 ) {

				parts.push( `{\\kf${ gapCs }}` );

			}

			const durCs = Math.max( 1, Math.round( ( wordEnd - wordStart ) * 100 ) );
			const prefix = parts.length > 0 && gapCs <= 0 ? ' ' : '';
			const cleanWord = entry.word.replace( /\r\n/g, '\n' ).replace( /\r/g, '\n' ).replace( /\n/g, '\\N' );

			parts.push( `${ prefix }{\\kf${ durCs }}${ cleanWord }` );
			cursor = Math.max( cursor, wordEnd );

		}

		if ( parts.length > 0 ) return parts.join( '' );

	}

	// Auto-split cue.text evenly across cue.start..cue.end preserving explicit line breaks
	const rawLines = cue.text.split( '\n' );
	const tokenizedLines = [];
	let totalWords = 0;

	for ( let i = 0; i < rawLines.length; i ++ ) {

		const tokens = rawLines[ i ].trim().split( /\s+/ ).filter( ( t ) => t.length > 0 );
		tokenizedLines.push( tokens );
		totalWords += tokens.length;

	}

	if ( totalWords === 0 ) return '';

	const totalCs = Math.max( totalWords, Math.round( ( cue.end - cue.start ) * 100 ) );
	const baseCs = Math.floor( totalCs / totalWords );
	const remainder = totalCs % totalWords;

	let wordIndex = 0;
	const formattedLines = [];

	for ( let i = 0; i < tokenizedLines.length; i ++ ) {

		const tokens = tokenizedLines[ i ];
		const lineParts = [];

		for ( let j = 0; j < tokens.length; j ++ ) {

			const durCs = baseCs + ( wordIndex < remainder ? 1 : 0 );
			wordIndex ++;
			lineParts.push( `{\\kf${ durCs }}${ tokens[ j ] }` );

		}

		formattedLines.push( lineParts.join( ' ' ) );

	}

	return formattedLines.join( '\\N' );

}

/**
 * Generates a complete, styled Advanced SubStation Alpha (`.ass`) subtitle script with
 * `[Script Info]`, `[V4+ Styles]`, and `[Events]` sections.
 *
 * When `options.karaoke` is `true`, emits progressive `{\kf<centiseconds>}` highlight tags
 * per word (using `cue.words` timestamps when available, or evenly subdividing `cue.text`).
 *
 * @param {Array<{ start: number, end: number, text: string, speaker?: string, words?: Array<{ word: string, start: number, end: number }> }>} cues - Subtitle cues.
 * @param {Object} [options={}] - ASS generation options.
 * @param {(string|Object)} [options.style='STUDIO_CLEAN'] - Style preset key from {@link CAPTION_STYLES} or custom style object.
 * @param {number} [options.width=1920] - Script PlayResX canvas width in pixels.
 * @param {number} [options.height=1080] - Script PlayResY canvas height in pixels.
 * @param {string} [options.title='Rusty3JS Captions'] - Script info title.
 * @param {boolean} [options.karaoke=false] - Emit progressive word-by-word `{\kf<cs>}` karaoke tags.
 * @return {string} Valid `.ass` subtitle script text.
 */
function generateASS( cues, options = {} ) {

	const normalized = _normalizeCues( cues, 'generateASS' );
	const style = _resolveASSStyle( options.style );
	const width = Number.isInteger( options.width ) && options.width > 0 ? options.width : 1920;
	const height = Number.isInteger( options.height ) && options.height > 0 ? options.height : 1080;
	const title = typeof options.title === 'string' && options.title.length > 0 ? options.title : 'Rusty3JS Captions';
	const karaoke = Boolean( options.karaoke );

	const styleLine = [
		style.name,
		style.fontName,
		style.fontSize,
		style.primaryColor,
		style.secondaryColor,
		style.outlineColor,
		style.backColor,
		style.bold,
		style.italic,
		style.underline,
		style.strikeOut,
		style.scaleX,
		style.scaleY,
		style.spacing,
		style.angle,
		style.borderStyle,
		style.outline,
		style.shadow,
		style.alignment,
		style.marginL,
		style.marginR,
		style.marginV,
		style.encoding
	].join( ',' );

	const lines = [
		'[Script Info]',
		'; Script generated by Rusty3JS CaptionBurner',
		`Title: ${ title }`,
		'ScriptType: v4.00+',
		'WrapStyle: 0',
		'ScaledBorderAndShadow: yes',
		'YCbCr Matrix: TV.709',
		`PlayResX: ${ width }`,
		`PlayResY: ${ height }`,
		'',
		'[V4+ Styles]',
		'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
		`Style: ${ styleLine }`,
		'',
		'[Events]',
		'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
	];

	for ( let i = 0; i < normalized.length; i ++ ) {

		const cue = normalized[ i ];
		const startStr = formatASSTime( cue.start );
		const endStr = formatASSTime( cue.end );
		const actorName = cue.speaker ? cue.speaker.replace( /,/g, ' ' ) : '';
		const payload = karaoke ? _formatASSKaraokeText( cue ) : cue.text.replace( /\n/g, '\\N' );

		lines.push( `Dialogue: 0,${ startStr },${ endStr },${ style.name },${ actorName },0,0,0,,${ payload }` );

	}

	return lines.join( '\n' ) + '\n';

}

/**
 * Escapes a filesystem path for safe embedding inside a single-quoted FFmpeg `ass=` or
 * `subtitles=` filtergraph expression across Windows and POSIX platforms.
 *
 * Converts Windows backslashes (`\`) to forward slashes (`/`), escapes colons (`:` -> `\:`)
 * so Windows drive prefixes (`C:\`) are not parsed as filter option delimiters, and escapes
 * single quotes cleanly across both FFmpeg filtergraph and filter-option parsing layers.
 *
 * @private
 * @param {string} filePath - Raw subtitle or fonts directory path.
 * @return {string} Escaped path ready to be wrapped in single quotes inside `-vf`.
 */
function _escapeFFmpegFilterPath( filePath ) {

	return filePath
		.replace( /\\/g, '/' )
		.replace( /:/g, '\\:' )
		.replace( /'/g, '\\\'\\\'\'' );

}

/**
 * Builds deterministic FFmpeg CLI arguments for burning `.ass`, `.ssa`, `.srt`, or `.vtt`
 * subtitles into a video file using libass (`ass=` / `subtitles=`).
 *
 * Properly escapes Windows drive colons (`C:\` -> `C\:/`), backslashes, spaces, brackets,
 * and quotes inside the FFmpeg `-vf` filtergraph.
 *
 * @param {Object} options - Burn-in configuration.
 * @param {string} options.videoPath - Input video file path.
 * @param {string} options.subtitlePath - Input `.ass`, `.ssa`, `.srt`, or `.vtt` subtitle file path.
 * @param {string} options.outputPath - Output MP4/video file path.
 * @param {number} [options.crf=18] - Constant Rate Factor for H.264/video quality (lower = higher quality).
 * @param {string} [options.preset='fast'] - FFmpeg encoder speed/compression preset.
 * @param {boolean} [options.audioCopy=true] - Copy audio stream losslessly (`-c:a copy`).
 * @param {boolean} [options.faststart=true] - Enable MP4 web streaming atom (`-movflags +faststart`).
 * @param {string} [options.videoCodec='libx264'] - Video encoder name.
 * @param {string} [options.pixelFormat='yuv420p'] - Output pixel format.
 * @param {string} [options.audioCodec='aac'] - Audio encoder when `audioCopy` is `false`.
 * @param {string} [options.audioBitrate='192k'] - Audio bitrate when `audioCopy` is `false`.
 * @param {string} [options.fontsDir] - Optional directory containing custom `.ttf`/`.otf` fonts for libass.
 * @return {Array<string>} Deterministic FFmpeg CLI argument array.
 */
function buildCaptionBurnArgs( options ) {

	if ( ! options || typeof options !== 'object' ) {

		throw new Error( 'buildCaptionBurnArgs: Expected an options object.' );

	}

	const videoPath = options.videoPath;
	const subtitlePath = options.subtitlePath;
	const outputPath = options.outputPath;

	if ( typeof videoPath !== 'string' || videoPath.length === 0 ) {

		throw new Error( 'buildCaptionBurnArgs: options.videoPath must be a non-empty string.' );

	}

	if ( typeof subtitlePath !== 'string' || subtitlePath.length === 0 ) {

		throw new Error( 'buildCaptionBurnArgs: options.subtitlePath must be a non-empty string.' );

	}

	if ( typeof outputPath !== 'string' || outputPath.length === 0 ) {

		throw new Error( 'buildCaptionBurnArgs: options.outputPath must be a non-empty string.' );

	}

	const crf = Number.isFinite( options.crf ) ? options.crf : 18;
	const preset = typeof options.preset === 'string' && options.preset.length > 0 ? options.preset : 'fast';
	const audioCopy = options.audioCopy !== undefined ? Boolean( options.audioCopy ) : true;
	const faststart = options.faststart !== undefined ? Boolean( options.faststart ) : true;
	const videoCodec = typeof options.videoCodec === 'string' && options.videoCodec.length > 0 ? options.videoCodec : 'libx264';
	const pixelFormat = typeof options.pixelFormat === 'string' && options.pixelFormat.length > 0 ? options.pixelFormat : 'yuv420p';
	const audioCodec = typeof options.audioCodec === 'string' && options.audioCodec.length > 0 ? options.audioCodec : 'aac';
	const audioBitrate = options.audioBitrate !== undefined ? String( options.audioBitrate ) : '192k';

	const ext = path.extname( subtitlePath ).toLowerCase();
	const filterName = ( ext === '.ass' || ext === '.ssa' ) ? 'ass' : 'subtitles';
	const escapedSub = _escapeFFmpegFilterPath( subtitlePath );
	let filterExpr = `${ filterName }='${ escapedSub }'`;

	if ( typeof options.fontsDir === 'string' && options.fontsDir.length > 0 ) {

		const escapedFonts = _escapeFFmpegFilterPath( options.fontsDir );
		filterExpr = `${ filterName }=filename='${ escapedSub }':fontsdir='${ escapedFonts }'`;

	}

	const args = [
		'-hide_banner',
		'-loglevel', 'error',
		'-y',
		'-i', videoPath,
		'-vf', filterExpr,
		'-c:v', videoCodec,
		'-preset', preset,
		'-crf', String( crf ),
		'-pix_fmt', pixelFormat
	];

	if ( audioCopy ) {

		args.push( '-c:a', 'copy' );

	} else {

		args.push( '-c:a', audioCodec, '-b:a', audioBitrate );

	}

	if ( faststart ) {

		args.push( '-movflags', '+faststart' );

	}

	args.push( outputPath );

	return args;

}

/**
 * Burns subtitles into a video file via FFmpeg (`spawnSync`).
 *
 * Accepts either an existing `subtitlePath` or raw `cues` (automatically serializing a temporary
 * `.ass`, `.srt`, or `.vtt` file and removing it after FFmpeg completes).
 *
 * @param {Object} options - Burn options forwarded to {@link buildCaptionBurnArgs}, plus optional `cues`, `format`, ASS options, and `ffmpegPath`.
 * @param {string} options.videoPath - Input video file path.
 * @param {string} options.outputPath - Destination burned video file path.
 * @param {string} [options.subtitlePath] - Existing subtitle file path (optional when `cues` is provided).
 * @param {Array<Object>} [options.cues] - Raw caption cues to write to a temporary subtitle file.
 * @param {string} [options.format='ass'] - Temporary subtitle format when `cues` is provided (`'ass'`, `'srt'`, or `'vtt'`).
 * @param {(string|Object)} [options.style='STUDIO_CLEAN'] - ASS style preset or override object when `cues` is provided with `format='ass'`.
 * @param {number} [options.width=1920] - ASS script PlayResX when `cues` is provided.
 * @param {number} [options.height=1080] - ASS script PlayResY when `cues` is provided.
 * @param {string} [options.title='Rusty3JS Captions'] - ASS script title when `cues` is provided.
 * @param {boolean} [options.karaoke=false] - Enable `{\kf}` karaoke highlighting when `cues` is provided with `format='ass'`.
 * @param {string} [options.ffmpegPath] - Custom path to `ffmpeg` binary (defaults to `process.env.FFMPEG_PATH || 'ffmpeg'`).
 * @return {{ outputPath: string, args: Array<string>, wallMs: number }} Execution summary.
 */
function burnCaptions( options ) {

	if ( ! options || typeof options !== 'object' ) {

		throw new Error( 'burnCaptions: Expected an options object.' );

	}

	const t0 = performance.now();
	let subtitlePath = options.subtitlePath;
	let tempDir = null;

	try {

		if ( ! subtitlePath && Array.isArray( options.cues ) ) {

			const fmt = typeof options.format === 'string' ? options.format.trim().toLowerCase() : 'ass';

			if ( fmt !== 'ass' && fmt !== 'srt' && fmt !== 'vtt' ) {

				throw new Error( `burnCaptions: Unsupported format "${ options.format }". Expected "ass", "srt", or "vtt".` );

			}

			tempDir = mkdtempSync( path.join( os.tmpdir(), 'rusty3js-cap-' ) );
			subtitlePath = path.join( tempDir, `captions.${ fmt }` );

			let content;

			if ( fmt === 'srt' ) {

				content = generateSRT( options.cues );

			} else if ( fmt === 'vtt' ) {

				content = generateVTT( options.cues );

			} else {

				content = generateASS( options.cues, {
					style: options.style,
					width: options.width,
					height: options.height,
					title: options.title,
					karaoke: options.karaoke
				} );

			}

			writeFileSync( subtitlePath, content, 'utf8' );

		}

		const args = buildCaptionBurnArgs( Object.assign( {}, options, { subtitlePath } ) );
		const ffmpegPath = options.ffmpegPath || process.env.FFMPEG_PATH || 'ffmpeg';

		mkdirSync( path.dirname( path.resolve( options.outputPath ) ), { recursive: true } );

		const res = spawnSync( ffmpegPath, args, { encoding: 'utf8' } );

		if ( res.error ) {

			throw new Error( `Rusty3JS.CaptionBurner: failed to spawn "${ ffmpegPath }": ${ res.error.message }` );

		}

		if ( res.status !== 0 ) {

			throw new Error( `Rusty3JS.CaptionBurner: ffmpeg caption burn failed (exit ${ res.status }): ${ ( res.stderr || '' ).trim() }` );

		}

		return {
			outputPath: options.outputPath,
			args,
			wallMs: performance.now() - t0
		};

	} finally {

		if ( tempDir ) {

			rmSync( tempDir, { recursive: true, force: true } );

		}

	}

}

export {
	CAPTION_STYLES,
	formatSRTTime,
	formatVTTTime,
	formatASSTime,
	parseSRT,
	generateSRT,
	generateVTT,
	generateASS,
	buildCaptionBurnArgs,
	burnCaptions
};
