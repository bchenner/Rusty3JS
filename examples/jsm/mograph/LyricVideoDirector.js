/**
 * Full-Song Beat-Synced Kinetic Lyric Director for Rusty3JS v0.6.0.
 *
 * Synthesizes industry-leading lyric-video techniques from After Effects, CapCut Pro,
 * DaVinci Resolve Fusion, and recent arXiv kinetic typography research (*Visual Lyrics*,
 * ACM IUI 2026; *Automated Conversion of Music Videos into Lyric Videos*, 2023):
 *
 * - Multi-format lyric parser (`parseLyrics`): Enhanced/standard `.lrc`, `.srt`, `.vtt`,
 *   Whisper word-level JSON, and beat/bar-anchored agent cue arrays
 * - 8 signature lyric edit styles (`LYRIC_EDIT_STYLES`):
 *   `VIRAL_KINETIC`, `NEON_SABER`, `GLITCH_VHS`, `LIQUID_WAVE`,
 *   `HANDWRITTEN_LOFI`, `KARAOKE_SWEEP`, `EDITORIAL_MAGAZINE`, `THREE_D_FLY`
 * - Zero dead-static text: subtle continuous drift, beat-locked scale bounce, emphasis
 *   word spotlighting (`*word*` or ALL-CAPS), contrast-safe shadows/pills, and 100% pure-time
 *   deterministic `evaluate( timeSeconds, beatState )` (safe for random seeks & MRQ motion blur).
 *
 * 100% WebGL + WebGPU safe (imports strictly from `'three'` and `'../animation/MotionCurves.js'`).
 *
 * @module LyricVideoDirector
 */

import {
	CanvasTexture,
	DataTexture,
	Group,
	LinearFilter,
	Mesh,
	MeshBasicMaterial,
	PlaneGeometry,
	RGBAFormat,
	SRGBColorSpace,
	UnsignedByteType
} from 'three';

import { springEvaluate } from '../animation/MotionCurves.js';

/**
 * Frozen catalog of 8 iconic lyrical music-video animation & typography presets.
 *
 * @constant
 * @type {Readonly<Object<string, Object>>}
 */
export const LYRIC_EDIT_STYLES = Object.freeze( {
	VIRAL_KINETIC: Object.freeze( {
		id: 'VIRAL_KINETIC',
		label: 'Viral Kinetic Pop (CapCut / Reels)',
		fontFamily: 'Impact, "Arial Black", "Montserrat", sans-serif',
		fontWeight: '900',
		fontSizeRatio: 0.085,
		textColor: '#ffffff',
		accentColor: '#ffe047',
		pillColor: '#ff2e63',
		strokeColor: '#090b12',
		strokeWidth: 8,
		glowColor: '#ff2e63',
		glowBlur: 18,
		uppercase: true,
		beatPop: 0.16,
		driftPx: 6,
		layout: 'center',
		renderMode: 'pill_pop'
	} ),
	NEON_SABER: Object.freeze( {
		id: 'NEON_SABER',
		label: 'Electric Neon Saber Outline (After Effects)',
		fontFamily: '"Montserrat", "Segoe UI", system-ui, sans-serif',
		fontWeight: '800',
		fontSizeRatio: 0.082,
		textColor: '#f6fdff',
		accentColor: '#ff4fd8',
		pillColor: null,
		strokeColor: '#00f0ff',
		strokeWidth: 4,
		glowColor: '#00e5ff',
		glowBlur: 34,
		uppercase: true,
		beatPop: 0.14,
		driftPx: 5,
		layout: 'center',
		renderMode: 'neon_saber'
	} ),
	GLITCH_VHS: Object.freeze( {
		id: 'GLITCH_VHS',
		label: 'Chromatic RGB Glitch & VHS Tear',
		fontFamily: '"Arial Black", Impact, monospace',
		fontWeight: '900',
		fontSizeRatio: 0.084,
		textColor: '#f8fafc',
		accentColor: '#ff2a6d',
		pillColor: null,
		strokeColor: '#05060a',
		strokeWidth: 5,
		glowColor: '#05d9e8',
		glowBlur: 14,
		uppercase: true,
		beatPop: 0.18,
		driftPx: 4,
		layout: 'center',
		renderMode: 'glitch_rgb'
	} ),
	LIQUID_WAVE: Object.freeze( {
		id: 'LIQUID_WAVE',
		label: 'Turbulent Liquid Wave Distortion',
		fontFamily: '"Segoe UI", "Helvetica Neue", sans-serif',
		fontWeight: '800',
		fontSizeRatio: 0.080,
		textColor: '#ffffff',
		accentColor: '#7bf1a8',
		pillColor: null,
		strokeColor: '#0a1420',
		strokeWidth: 4,
		glowColor: '#56cfe1',
		glowBlur: 22,
		uppercase: false,
		beatPop: 0.12,
		driftPx: 10,
		layout: 'center',
		renderMode: 'liquid_wave'
	} ),
	HANDWRITTEN_LOFI: Object.freeze( {
		id: 'HANDWRITTEN_LOFI',
		label: 'Handwritten Indie / Lo-Fi Typewriter',
		fontFamily: 'Georgia, "Times New Roman", serif',
		fontWeight: 'italic 600',
		fontSizeRatio: 0.068,
		textColor: '#fbf5e8',
		accentColor: '#f7b267',
		pillColor: null,
		strokeColor: '#1a1410',
		strokeWidth: 3,
		glowColor: '#f7b267',
		glowBlur: 16,
		uppercase: false,
		beatPop: 0.06,
		driftPx: 8,
		layout: 'lower',
		renderMode: 'typewriter'
	} ),
	KARAOKE_SWEEP: Object.freeze( {
		id: 'KARAOKE_SWEEP',
		label: 'Progressive Word-by-Word Karaoke Sweep',
		fontFamily: '"Segoe UI", "Montserrat", sans-serif',
		fontWeight: '800',
		fontSizeRatio: 0.074,
		textColor: '#ffe066',
		unspokenColor: 'rgba(255, 255, 255, 0.42)',
		accentColor: '#ff6b6b',
		pillColor: 'rgba(8, 12, 22, 0.52)',
		strokeColor: '#070a10',
		strokeWidth: 5,
		glowColor: '#ffe066',
		glowBlur: 18,
		uppercase: false,
		beatPop: 0.09,
		driftPx: 4,
		layout: 'lower',
		renderMode: 'karaoke_sweep'
	} ),
	EDITORIAL_MAGAZINE: Object.freeze( {
		id: 'EDITORIAL_MAGAZINE',
		label: 'A24 / DaVinci Editorial Magazine Split',
		fontFamily: 'Georgia, "Playfair Display", serif',
		fontWeight: '700',
		fontSizeRatio: 0.072,
		textColor: '#f8f5ef',
		accentColor: '#e85d4a',
		pillColor: null,
		strokeColor: 'rgba(0, 0, 0, 0.65)',
		strokeWidth: 2,
		glowColor: 'rgba(0, 0, 0, 0.5)',
		glowBlur: 10,
		uppercase: false,
		beatPop: 0.07,
		driftPx: 5,
		layout: 'editorial',
		renderMode: 'editorial'
	} ),
	THREE_D_FLY: Object.freeze( {
		id: 'THREE_D_FLY',
		label: '3D Perspective Fly-Through Kinetic Typography',
		fontFamily: 'Impact, "Montserrat", sans-serif',
		fontWeight: '900',
		fontSizeRatio: 0.092,
		textColor: '#ffffff',
		accentColor: '#38bdf8',
		pillColor: null,
		strokeColor: '#090d16',
		strokeWidth: 6,
		glowColor: '#38bdf8',
		glowBlur: 24,
		uppercase: true,
		beatPop: 0.20,
		driftPx: 9,
		layout: 'center',
		renderMode: '3d_fly'
	} )
} );

function _clamp( v, lo, hi ) {

	return v < lo ? lo : ( v > hi ? hi : v );

}

function _parseTimestamp( str ) {

	const clean = String( str || '' ).trim().replace( ',', '.' );
	const parts = clean.split( ':' ).map( Number );
	if ( parts.some( ( p ) => ! Number.isFinite( p ) ) ) return NaN;
	if ( parts.length === 3 ) return parts[ 0 ] * 3600 + parts[ 1 ] * 60 + parts[ 2 ];
	if ( parts.length === 2 ) return parts[ 0 ] * 60 + parts[ 1 ];
	if ( parts.length === 1 ) return parts[ 0 ];
	return NaN;

}

function _distributeWordsInLine( rawText, start, end, emphasisList = null ) {

	const emphSet = new Set( Array.isArray( emphasisList ) ? emphasisList.map( ( w ) => String( w ).toLowerCase() ) : [] );
	const tokens = String( rawText || '' ).trim().split( /\s+/ ).filter( Boolean );
	if ( tokens.length === 0 ) return [];

	const weights = tokens.map( ( tok ) => {

		const stripped = tok.replace( /^\*+|\*+$/g, '' );
		return Math.max( 1.5, stripped.length * 0.75 + 1.0 );

	} );
	const totalW = weights.reduce( ( a, b ) => a + b, 0 );
	const span = Math.max( 0.15, end - start );
	let cur = start;

	return tokens.map( ( tok, idx ) => {

		const starred = /^\*.*\*$/.test( tok );
		const cleanWord = starred ? tok.replace( /^\*+|\*+$/g, '' ) : tok;
		const dur = span * ( weights[ idx ] / totalW );
		const wStart = cur;
		const wEnd = cur + dur;
		cur = wEnd;

		const isAllCaps = cleanWord.length >= 3 && cleanWord === cleanWord.toUpperCase() && /[A-Z]/.test( cleanWord );
		const emphasis = starred || isAllCaps || emphSet.has( cleanWord.toLowerCase() );

		return {
			word: cleanWord,
			start: wStart,
			end: wEnd,
			emphasis
		};

	} );

}

function _parseLRC( text, defaultDuration = 3.0 ) {

	const lines = String( text || '' ).split( /\r?\n/ );
	const entries = [];
	const lineRe = /\[(\d{1,2}:\d{2}(?:[.:]\d{1,3})?)\]/g;
	const wordRe = /<(\d{1,2}:\d{2}(?:[.:]\d{1,3})?)>\s*([^<]+)/g;

	for ( let i = 0; i < lines.length; i ++ ) {

		const raw = lines[ i ].trim();
		if ( ! raw ) continue;

		const stamps = [];
		let m;
		lineRe.lastIndex = 0;

		while ( ( m = lineRe.exec( raw ) ) !== null ) {

			const t = _parseTimestamp( m[ 1 ] );
			if ( Number.isFinite( t ) ) stamps.push( t );

		}

		if ( stamps.length === 0 ) continue;
		const body = raw.replace( lineRe, '' ).trim();
		if ( ! body ) continue;

		for ( let s = 0; s < stamps.length; s ++ ) {

			const lineStart = stamps[ s ];
			const enhancedWords = [];
			wordRe.lastIndex = 0;
			let wm;

			while ( ( wm = wordRe.exec( body ) ) !== null ) {

				const wt = _parseTimestamp( wm[ 1 ] );
				const wtxt = wm[ 2 ].trim();
				if ( Number.isFinite( wt ) && wtxt ) enhancedWords.push( { word: wtxt, start: wt } );

			}

			if ( enhancedWords.length > 0 ) {

				entries.push( {
					start: lineStart,
					end: null,
					text: enhancedWords.map( ( w ) => w.word ).join( ' ' ),
					rawEnhanced: enhancedWords
				} );

			} else {

				entries.push( {
					start: lineStart,
					end: null,
					text: body,
					rawEnhanced: null
				} );

			}

		}

	}

	entries.sort( ( a, b ) => a.start - b.start );

	return entries.map( ( e, idx ) => {

		const nextStart = idx + 1 < entries.length ? entries[ idx + 1 ].start : e.start + defaultDuration;
		const end = Math.max( e.start + 0.35, Math.min( nextStart - 0.02, e.start + 5.5 ) );
		let words;

		if ( e.rawEnhanced ) {

			words = e.rawEnhanced.map( ( w, wi ) => {

				const wEnd = wi + 1 < e.rawEnhanced.length ? e.rawEnhanced[ wi + 1 ].start : end;
				const starred = /^\*.*\*$/.test( w.word );
				const cleanWord = starred ? w.word.replace( /^\*+|\*+$/g, '' ) : w.word;
				return {
					word: cleanWord,
					start: w.start,
					end: Math.max( w.start + 0.08, wEnd ),
					emphasis: starred || ( cleanWord.length >= 3 && cleanWord === cleanWord.toUpperCase() && /[A-Z]/.test( cleanWord ) )
				};

			} );

		} else {

			words = _distributeWordsInLine( e.text, e.start, end );

		}

		return {
			id: `line_${ idx }`,
			text: words.map( ( w ) => w.word ).join( ' ' ),
			start: e.start,
			end,
			words,
			style: null,
			position: null
		};

	} );

}

function _parseSRT( text ) {

	const blocks = String( text || '' ).replace( /\r\n/g, '\n' ).trim().split( /\n\n+/ );
	const cues = [];

	for ( let i = 0; i < blocks.length; i ++ ) {

		const lines = blocks[ i ].split( '\n' ).map( ( l ) => l.trim() ).filter( Boolean );
		const timeIdx = lines.findIndex( ( l ) => l.includes( '-->' ) );
		if ( timeIdx < 0 ) continue;

		const [ a, b ] = lines[ timeIdx ].split( '-->' ).map( ( s ) => s.trim().split( /\s+/ )[ 0 ] );
		const start = _parseTimestamp( a );
		const end = _parseTimestamp( b );
		if ( ! Number.isFinite( start ) || ! Number.isFinite( end ) || end <= start ) continue;

		const body = lines.slice( timeIdx + 1 ).join( ' ' ).replace( /<[^>]+>/g, '' ).trim();
		if ( ! body ) continue;

		const words = _distributeWordsInLine( body, start, end );
		cues.push( {
			id: `line_${ cues.length }`,
			text: words.map( ( w ) => w.word ).join( ' ' ),
			start,
			end,
			words,
			style: null,
			position: null
		} );

	}

	return cues;

}

function _groupWordArray( words, maxWordsPerLine = 5 ) {

	const cues = [];
	let curWords = [];

	const flush = () => {

		if ( curWords.length === 0 ) return;
		cues.push( {
			id: `line_${ cues.length }`,
			text: curWords.map( ( w ) => w.word ).join( ' ' ),
			start: curWords[ 0 ].start,
			end: curWords[ curWords.length - 1 ].end,
			words: curWords.slice(),
			style: null,
			position: null
		} );
		curWords = [];

	};

	for ( let i = 0; i < words.length; i ++ ) {

		const raw = words[ i ];
		const wText = String( raw.word || raw.text || '' ).trim();
		if ( ! wText ) continue;
		const start = Number( raw.start ) || 0;
		const end = Math.max( start + 0.08, Number( raw.end ) || ( start + 0.35 ) );

		if ( curWords.length > 0 ) {

			const prev = curWords[ curWords.length - 1 ];
			const gap = start - prev.end;
			if ( gap > 0.65 || curWords.length >= maxWordsPerLine ) flush();

		}

		const starred = /^\*.*\*$/.test( wText );
		const cleanWord = starred ? wText.replace( /^\*+|\*+$/g, '' ) : wText;
		curWords.push( {
			word: cleanWord,
			start,
			end,
			emphasis: Boolean( raw.emphasis || starred || ( cleanWord.length >= 3 && cleanWord === cleanWord.toUpperCase() && /[A-Z]/.test( cleanWord ) ) )
		} );

	}

	flush();
	return cues;

}

/**
 * Parses lyrics from `.lrc` (standard or enhanced word-level), `.srt`/`.vtt`, Whisper JSON
 * (`{ segments: [...] }` or word list), or beat/bar-anchored agent cue arrays into normalized
 * word-timed lyric cues.
 *
 * @param {(string|Array<Object>|Object)} input - Lyric source text, Whisper JSON, or cue array.
 * @param {Object} [options={}] - `{ format = 'auto', beatGrid = null, maxWordsPerLine = 5 }`.
 * @return {Array<{ id: string, text: string, start: number, end: number, words: Array<{ word: string, start: number, end: number, emphasis: boolean }>, style: ?string, position: ?string }>} Normalized lyric cues.
 */
export function parseLyrics( input, options = {} ) {

	const opts = options || {};
	const beatGrid = opts.beatGrid || null;
	const maxWords = Math.max( 2, Math.floor( opts.maxWordsPerLine || 5 ) );

	if ( typeof input === 'string' ) {

		const trimmed = input.trim();
		if ( ! trimmed ) return [];

		if ( opts.format === 'srt' || opts.format === 'vtt' || trimmed.includes( '-->' ) ) {

			return _parseSRT( trimmed );

		}

		if ( opts.format === 'lrc' || /\[\d{1,2}:\d{2}/.test( trimmed ) ) {

			return _parseLRC( trimmed );

		}

		// Plain multi-line text -> auto-map 1 line per musical bar on beatGrid (or 2.0s intervals)!
		const plainLines = trimmed.split( /\r?\n/ ).map( ( l ) => l.trim() ).filter( Boolean );
		return plainLines.map( ( line, idx ) => {

			const start = beatGrid ? beatGrid.getBarTime( idx ) : idx * 2.0;
			const end = beatGrid ? beatGrid.getBarTime( idx + 1 ) : ( idx + 1 ) * 2.0;
			const words = _distributeWordsInLine( line, start, end );
			return {
				id: `line_${ idx }`,
				text: words.map( ( w ) => w.word ).join( ' ' ),
				start,
				end,
				words,
				style: null,
				position: null
			};

		} );

	}

	if ( input && typeof input === 'object' && ! Array.isArray( input ) ) {

		if ( typeof input.content === 'string' ) {

			return parseLyrics( input.content, Object.assign( {}, opts, { format: input.format || opts.format } ) );

		}

		if ( Array.isArray( input.lines ) ) return parseLyrics( input.lines, opts );
		if ( Array.isArray( input.cues ) ) return parseLyrics( input.cues, opts );

		// Whisper JSON `{ segments: [ { start, end, text, words?: [...] } ] }`
		if ( Array.isArray( input.segments ) ) {

			const cues = [];

			for ( let i = 0; i < input.segments.length; i ++ ) {

				const seg = input.segments[ i ];

				if ( Array.isArray( seg.words ) && seg.words.length > 0 ) {

					cues.push( ..._groupWordArray( seg.words, maxWords ) );

				} else if ( seg.text ) {

					const start = Number( seg.start ) || 0;
					const end = Math.max( start + 0.3, Number( seg.end ) || ( start + 2.0 ) );
					const words = _distributeWordsInLine( seg.text, start, end );
					cues.push( {
						id: `line_${ cues.length }`,
						text: words.map( ( w ) => w.word ).join( ' ' ),
						start,
						end,
						words,
						style: null,
						position: null
					} );

				}

			}

			return cues;

		}

		if ( Array.isArray( input.words ) ) return _groupWordArray( input.words, maxWords );

	}

	if ( Array.isArray( input ) ) {

		if ( input.length === 0 ) return [];

		// Word-level array `[ { word, start, end } ]`
		if ( input[ 0 ] && typeof input[ 0 ].word === 'string' && ! input[ 0 ].text ) {

			return _groupWordArray( input, maxWords );

		}

		// Line/bar-anchored cue array `[ { text, start?, end?, bar?, beat?, durationBars?, durationBeats?, style?, position?, emphasis? } ]`
		const cues = [];

		for ( let i = 0; i < input.length; i ++ ) {

			const item = input[ i ];
			if ( ! item || ! item.text ) continue;

			let start;
			let end;

			if ( item.start !== undefined ) {

				start = Number( item.start ) || 0;

			} else if ( item.bar !== undefined && beatGrid ) {

				const beatOff = Number( item.beat ) || 0;
				start = beatGrid.getBarTime( Number( item.bar ) ) + beatOff * ( 60 / beatGrid.bpm );

			} else if ( item.beat !== undefined && beatGrid ) {

				start = beatGrid.getBeatTime( Number( item.beat ) );

			} else {

				start = beatGrid ? beatGrid.getBarTime( i ) : i * 2.0;

			}

			if ( item.end !== undefined ) {

				end = Math.max( start + 0.25, Number( item.end ) );

			} else if ( item.durationBars !== undefined && beatGrid ) {

				end = start + Number( item.durationBars ) * ( 60 / beatGrid.bpm ) * beatGrid.beatsPerBar;

			} else if ( item.durationBeats !== undefined && beatGrid ) {

				end = start + Number( item.durationBeats ) * ( 60 / beatGrid.bpm );

			} else if ( item.duration !== undefined ) {

				end = start + Math.max( 0.25, Number( item.duration ) );

			} else {

				end = beatGrid ? start + ( 60 / beatGrid.bpm ) * beatGrid.beatsPerBar : start + 2.0;

			}

			const words = Array.isArray( item.words ) && item.words.length > 0
				? item.words.map( ( w ) => ( {
					word: String( w.word || '' ),
					start: Number( w.start ) || start,
					end: Math.max( ( Number( w.start ) || start ) + 0.06, Number( w.end ) || end ),
					emphasis: Boolean( w.emphasis )
				} ) )
				: _distributeWordsInLine( item.text, start, end, item.emphasis );

			cues.push( {
				id: item.id || `line_${ i }`,
				text: words.map( ( w ) => w.word ).join( ' ' ),
				start,
				end,
				words,
				style: item.style || null,
				position: item.position || null
			} );

		}

		cues.sort( ( a, b ) => a.start - b.start );
		return cues;

	}

	return [];

}

/**
 * Full-song kinetic lyric renderer & choreography director (`Group` subclass).
 *
 * Draws razor-sharp high-DPI animated typography onto a transparent canvas plane (`CanvasTexture`,
 * with automatic deterministic `DataTexture` fallback in headless Node) across all 8
 * {@link LYRIC_EDIT_STYLES} presets.
 *
 * @augments Group
 */
export class LyricVideoDirector extends Group {

	/**
	 * Constructs a beat-synced kinetic lyric director.
	 *
	 * @param {Object} [options={}] - Director configuration.
	 * @param {(string|Array|Object)} [options.lyrics=''] - Lyrics in `.lrc`, `.srt`, Whisper JSON, or cue array.
	 * @param {string} [options.style='VIRAL_KINETIC'] - Key in {@link LYRIC_EDIT_STYLES}.
	 * @param {?Object} [options.beatGrid=null] - Optional `BeatGrid` for bar-anchored lyrics & beat motion.
	 * @param {number} [options.canvasWidth=1280] - Overlay canvas horizontal resolution in pixels.
	 * @param {number} [options.canvasHeight=720] - Overlay canvas vertical resolution in pixels.
	 * @param {number} [options.planeWidth=16] - World-space overlay width.
	 * @param {number} [options.planeHeight=9] - World-space overlay height.
	 * @param {number} [options.zIndex=0.5] - Z position (set between `VideoPlateClip.zBackground` and `zForeground` for Text-Behind-Subject!).
	 * @param {Object} [options.styleOverrides={}] - Optional overrides (`accentColor`, `textColor`, `fontFamily`, `layout`).
	 */
	constructor( options = {} ) {

		super();
		this.isLyricVideoDirector = true;
		this.name = 'Rusty3JS_LyricVideoDirector';

		const opts = options || {};
		const styleKey = String( opts.style || 'VIRAL_KINETIC' ).trim().toUpperCase();
		const baseStyle = LYRIC_EDIT_STYLES[ styleKey ] || LYRIC_EDIT_STYLES.VIRAL_KINETIC;

		this.styleName = baseStyle.id;
		this.style = Object.assign( {}, baseStyle, opts.styleOverrides || {} );
		this.beatGrid = opts.beatGrid || null;
		this.canvasWidth = Math.max( 160, Math.floor( opts.canvasWidth || 1280 ) );
		this.canvasHeight = Math.max( 90, Math.floor( opts.canvasHeight || 720 ) );
		this.planeWidth = Number( opts.planeWidth ) || 16;
		this.planeHeight = Number( opts.planeHeight ) || 9;

		this.cues = parseLyrics( opts.lyrics || '', { beatGrid: this.beatGrid } );

		// High-DPI browser Canvas2D overlay (or clean DataTexture fallback in Node.js unit tests)
		this._canvas = null;
		this._ctx = null;

		if ( typeof document !== 'undefined' && typeof document.createElement === 'function' ) {

			this._canvas = document.createElement( 'canvas' );
			this._canvas.width = this.canvasWidth;
			this._canvas.height = this.canvasHeight;
			this._ctx = this._canvas.getContext( '2d' );
			this.texture = new CanvasTexture( this._canvas );
			this.texture.colorSpace = SRGBColorSpace;
			this.texture.minFilter = LinearFilter;
			this.texture.magFilter = LinearFilter;

		} else {

			const empty = new Uint8Array( 4 * 4 * 4 );
			this.texture = new DataTexture( empty, 4, 4, RGBAFormat, UnsignedByteType );
			this.texture.colorSpace = SRGBColorSpace;
			this.texture.minFilter = LinearFilter;
			this.texture.magFilter = LinearFilter;

		}

		const geo = new PlaneGeometry( this.planeWidth, this.planeHeight );
		this.material = new MeshBasicMaterial( {
			map: this.texture,
			transparent: true,
			depthWrite: false,
			toneMapped: false
		} );
		this.mesh = new Mesh( geo, this.material );
		this.mesh.position.z = opts.zIndex !== undefined ? opts.zIndex : 0.5;
		this.add( this.mesh );

	}

	/**
	 * Replaces the active lyric cue list.
	 *
	 * @param {(string|Array|Object)} lyrics - New lyrics source.
	 * @return {LyricVideoDirector} This director for chaining.
	 */
	setLyrics( lyrics ) {

		this.cues = parseLyrics( lyrics, { beatGrid: this.beatGrid } );
		return this;

	}

	/**
	 * Switches the active kinetic typography style preset (`LYRIC_EDIT_STYLES`).
	 *
	 * @param {string} styleName - Style preset key.
	 * @param {Object} [overrides={}] - Optional property overrides.
	 * @return {LyricVideoDirector} This director for chaining.
	 */
	setStyle( styleName, overrides = {} ) {

		const key = String( styleName || 'VIRAL_KINETIC' ).trim().toUpperCase();
		const base = LYRIC_EDIT_STYLES[ key ] || LYRIC_EDIT_STYLES.VIRAL_KINETIC;
		this.styleName = base.id;
		this.style = Object.assign( {}, base, overrides || {} );
		return this;

	}

	/**
	 * Pure-time deterministic evaluation of the active lyric cue, word highlights, beat scale punch,
	 * organic motion drift, and Canvas2D frame rendering at `timeSeconds`.
	 *
	 * @param {number} timeSeconds - Playback time in seconds.
	 * @param {?Object} [beatState=null] - Optional `BeatGrid.sample()` output (auto-sampled if `this.beatGrid` is set).
	 * @return {{
	 *   time: number,
	 *   activeCue: ?Object,
	 *   activeCueIndex: number,
	 *   activeWordIndex: number,
	 *   lineProgress: number,
	 *   scale: number,
	 *   opacity: number,
	 *   driftX: number,
	 *   driftY: number,
	 *   rotationZ: number,
	 *   style: string
	 * }} Deterministic evaluated lyric telemetry.
	 */
	evaluate( timeSeconds, beatState = null ) {

		const t = Math.max( 0, Number( timeSeconds ) || 0 );
		const beat = beatState || ( this.beatGrid ? this.beatGrid.sample( t ) : null );
		const kick = beat ? Number( beat.beatKick ) || 0 : 0;
		const dropKick = beat ? Number( beat.dropKick ) || 0 : 0;

		// Locate active lyric cue
		let activeCue = null;
		let activeCueIndex = - 1;

		for ( let i = 0; i < this.cues.length; i ++ ) {

			const c = this.cues[ i ];

			if ( t >= c.start && t <= c.end + 0.14 ) {

				activeCue = c;
				activeCueIndex = i;
				break;

			}

		}

		let activeWordIndex = - 1;
		let lineProgress = 0;
		let scale = 1.0;
		let opacity = 0.0;
		let driftX = 0;
		let driftY = 0;
		let rotationZ = 0;

		const st = activeCue && activeCue.style && LYRIC_EDIT_STYLES[ activeCue.style ]
			? LYRIC_EDIT_STYLES[ activeCue.style ]
			: this.style;

		if ( activeCue ) {

			const elapsed = Math.max( 0, t - activeCue.start );
			const dur = Math.max( 0.15, activeCue.end - activeCue.start );
			lineProgress = _clamp( elapsed / dur, 0, 1 );

			// Spring pop-in + clean tail fade-out
			const popIn = springEvaluate( elapsed, 0.0, 1.0, { stiffness: 320, damping: 20 } );
			const fadeOut = t > activeCue.end ? _clamp( 1.0 - ( t - activeCue.end ) / 0.14, 0, 1 ) : 1.0;
			opacity = _clamp( Math.min( 1.0, elapsed / 0.07 ) * fadeOut, 0, 1 );

			scale = ( 0.86 + 0.14 * popIn ) * ( 1.0 + st.beatPop * ( kick * 0.65 + dropKick * 0.85 ) );

			// Subtle living drift so typography NEVER feels dead static
			driftX = Math.sin( t * 1.65 + activeCueIndex * 1.9 ) * st.driftPx;
			driftY = Math.cos( t * 1.25 + activeCueIndex * 2.3 ) * ( st.driftPx * 0.65 );
			rotationZ = st.renderMode === '3d_fly'
				? Math.sin( t * 2.2 + activeCueIndex ) * 0.055
				: Math.sin( t * 1.1 + activeCueIndex ) * 0.012;

			for ( let w = 0; w < activeCue.words.length; w ++ ) {

				if ( t >= activeCue.words[ w ].start ) activeWordIndex = w;

			}

			// 3D fly-through perspective transform on the mesh itself!
			if ( st.renderMode === '3d_fly' ) {

				const flyZ = - 1.2 * ( 1.0 - popIn ) + kick * 0.32 + dropKick * 0.5;
				this.mesh.position.z = 0.5 + flyZ;
				this.mesh.rotation.set(
					Math.sin( t * 1.5 ) * 0.05,
					Math.cos( t * 1.3 + activeCueIndex ) * 0.12,
					rotationZ
				);

			} else {

				this.mesh.rotation.set( 0, 0, rotationZ * 0.4 );

			}

		} else {

			this.mesh.rotation.set( 0, 0, 0 );

		}

		if ( this._ctx ) {

			this._renderCanvas( activeCue, activeCueIndex, activeWordIndex, t, lineProgress, scale, opacity, driftX, driftY, kick, dropKick, st );
			this.texture.needsUpdate = true;

		}

		return {
			time: t,
			activeCue,
			activeCueIndex,
			activeWordIndex,
			lineProgress,
			scale,
			opacity,
			driftX,
			driftY,
			rotationZ,
			style: st.id
		};

	}

	_renderCanvas( cue, cueIdx, activeWordIdx, t, lineProgress, scale, opacity, driftX, driftY, kick, dropKick, st ) {

		const ctx = this._ctx;
		const W = this.canvasWidth;
		const H = this.canvasHeight;
		ctx.clearRect( 0, 0, W, H );

		if ( ! cue || opacity <= 0.005 ) return;

		ctx.save();
		ctx.globalAlpha = opacity;

		const fontSize = Math.round( H * st.fontSizeRatio );
		ctx.font = `${ st.fontWeight } ${ fontSize }px ${ st.fontFamily }`;
		ctx.textBaseline = 'middle';
		ctx.textAlign = 'left';

		const layout = cue.position || st.layout || 'center';
		let anchorY = H * 0.50;
		if ( layout === 'lower' || layout === 'lower-third' ) anchorY = H * 0.78;
		else if ( layout === 'upper' || layout === 'upper-third' ) anchorY = H * 0.22;
		else if ( layout === 'editorial' ) anchorY = H * 0.68;

		// Measure word spans (accounting for active scale bounce & pill padding so words NEVER overlap!)
		const words = cue.words;
		const displayWords = words.map( ( w ) => st.uppercase ? w.word.toUpperCase() : w.word );
		const spaceW = ctx.measureText( ' ' ).width * 1.45;
		const padX = fontSize * 0.24;
		const padY = fontSize * 0.16;
		const maxLineW = W * 0.68;

		const rows = [];
		let curRow = [];
		let curRowW = 0;

		for ( let i = 0; i < displayWords.length; i ++ ) {

			const ww = ctx.measureText( displayWords[ i ] ).width;
			const isCurrent = i === activeWordIdx;
			const isEmph = words[ i ].emphasis;
			const wordElapsed = Math.max( 0, t - words[ i ].start );
			const wScale = isCurrent
				? ( 1.0 + ( st.beatPop * 0.72 ) * Math.exp( - wordElapsed * 10.0 ) + ( isEmph ? 0.10 : 0 ) )
				: ( isEmph ? 1.06 : 1.0 );
			const hasPill = Boolean( st.pillColor && ( ( st.renderMode === 'pill_pop' && isCurrent ) || st.renderMode === 'karaoke_sweep' ) );
			const slotWidth = ( ww + ( hasPill ? padX * 2 : 0 ) ) * wScale;
			const addW = curRow.length > 0 ? spaceW + slotWidth : slotWidth;

			const entry = {
				idx: i,
				text: displayWords[ i ],
				width: ww,
				slotWidth,
				wScale,
				hasPill,
				meta: words[ i ]
			};

			if ( curRow.length > 0 && curRowW + addW > maxLineW ) {

				rows.push( { items: curRow, width: curRowW } );
				curRow = [ entry ];
				curRowW = slotWidth;

			} else {

				curRow.push( entry );
				curRowW += addW;

			}

		}

		if ( curRow.length > 0 ) rows.push( { items: curRow, width: curRowW } );

		const lineHeight = fontSize * 1.38;
		const totalH = rows.length * lineHeight;

		ctx.translate( W * 0.5 + driftX, anchorY + driftY );
		ctx.scale( scale, scale );

		// Editorial magazine vertical accent rule bar
		if ( st.renderMode === 'editorial' ) {

			const maxW = rows.reduce( ( m, r ) => Math.max( m, r.width ), 0 );
			const leftX = - maxW * 0.5 - 26;
			ctx.fillStyle = st.accentColor;
			ctx.fillRect( leftX, - totalH * 0.45, 7, totalH * 0.90 );

		}

		for ( let r = 0; r < rows.length; r ++ ) {

			const row = rows[ r ];
			const ry = ( r - ( rows.length - 1 ) * 0.5 ) * lineHeight;
			let rx = - row.width * 0.5;

			for ( let j = 0; j < row.items.length; j ++ ) {

				const item = row.items[ j ];
				const isCurrent = item.idx === activeWordIdx;
				const isSpoken = item.idx <= activeWordIdx;
				const isEmph = item.meta.emphasis;
				const wordElapsed = Math.max( 0, t - item.meta.start );
				const wordDur = Math.max( 0.08, item.meta.end - item.meta.start );
				const wordProg = _clamp( wordElapsed / wordDur, 0, 1 );

				let drawText = item.text;

				// Typewriter mode reveals letters progressively
				if ( st.renderMode === 'typewriter' ) {

					if ( item.idx > activeWordIdx ) {

						rx += item.slotWidth + spaceW;
						continue;

					}

					if ( isCurrent ) {

						const chars = Math.max( 1, Math.ceil( item.text.length * Math.min( 1, wordProg * 1.35 ) ) );
						drawText = item.text.slice( 0, chars );

					}

				}

				const wScale = item.wScale;

				const waveY = st.renderMode === 'liquid_wave'
					? Math.sin( t * 4.8 + item.idx * 1.15 ) * ( 10 + kick * 8 )
					: 0;

				ctx.save();
				ctx.translate( rx + item.slotWidth * 0.5, ry + waveY );
				ctx.scale( wScale, wScale );

				// Viral Kinetic / Karaoke backdrop highlight pill
				const isDarkOnBrightPill = ( st.renderMode === 'pill_pop' && isCurrent && isEmph );

				if ( item.hasPill ) {

					const bw = item.width + padX * 2;
					const bh = fontSize + padY * 2;
					ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
					ctx.shadowBlur = 16;
					ctx.shadowOffsetY = 4;
					ctx.fillStyle = st.renderMode === 'pill_pop' ? ( isEmph ? st.accentColor : st.pillColor ) : st.pillColor;
					ctx.beginPath();
					if ( typeof ctx.roundRect === 'function' ) ctx.roundRect( - bw * 0.5, - bh * 0.5, bw, bh, 14 );
					else ctx.rect( - bw * 0.5, - bh * 0.5, bw, bh );
					ctx.fill();
					ctx.shadowBlur = 0;
					ctx.shadowOffsetY = 0;

				}

				const tx = - item.width * 0.5;

				// Glitch RGB chromatic offset channels (red & cyan shadows!)
				if ( st.renderMode === 'glitch_rgb' ) {

					const split = ( 3 + kick * 5 + dropKick * 8 ) * ( ( Math.floor( t * 24 ) & 1 ) ? 1 : - 1 );
					ctx.fillStyle = 'rgba(255, 30, 90, 0.85)';
					ctx.fillText( drawText, tx - split, - 1.5 );
					ctx.fillStyle = 'rgba(0, 238, 255, 0.85)';
					ctx.fillText( drawText, tx + split, 1.5 );

				}

				// Neon Saber electric dual-pass glow
				if ( st.renderMode === 'neon_saber' ) {

					const flicker = 0.88 + 0.12 * Math.sin( t * 38.0 + cueIdx * 3.1 );
					ctx.shadowColor = isEmph || isCurrent ? st.accentColor : st.glowColor;
					ctx.shadowBlur = st.glowBlur * ( 0.85 + kick * 0.55 ) * flicker;
					ctx.lineWidth = st.strokeWidth;
					ctx.strokeStyle = isEmph || isCurrent ? st.accentColor : st.strokeColor;
					ctx.strokeText( drawText, tx, 0 );

				} else if ( st.strokeWidth > 0 && ! isDarkOnBrightPill ) {

					ctx.shadowColor = item.hasPill ? 'rgba(0, 0, 0, 0.35)' : 'rgba(0, 0, 0, 0.78)';
					ctx.shadowBlur = item.hasPill ? 8 : Math.max( 14, st.glowBlur );
					ctx.shadowOffsetY = 3;
					ctx.lineWidth = st.strokeWidth;
					ctx.lineJoin = 'round';
					ctx.strokeStyle = st.strokeColor;
					ctx.strokeText( drawText, tx, 0 );
					ctx.shadowOffsetY = 0;

				}

				// Main foreground fill (or progressive Karaoke sweep clip)
				if ( st.renderMode === 'karaoke_sweep' ) {

					ctx.shadowBlur = 0;
					ctx.fillStyle = st.unspokenColor || 'rgba(255,255,255,0.42)';
					ctx.fillText( drawText, tx, 0 );

					if ( isSpoken ) {

						ctx.save();
						const revealW = isCurrent ? item.width * wordProg : item.width;
						ctx.beginPath();
						ctx.rect( tx - 4, - fontSize * 0.7, revealW + 8, fontSize * 1.4 );
						ctx.clip();
						ctx.fillStyle = isEmph ? st.accentColor : st.textColor;
						ctx.fillText( drawText, tx, 0 );
						ctx.restore();

					}

				} else {

					ctx.shadowBlur = 0;
					ctx.fillStyle = isDarkOnBrightPill
						? '#090b12'
						: ( isEmph || ( isCurrent && st.renderMode !== 'pill_pop' ) ? st.accentColor : st.textColor );
					ctx.fillText( drawText, tx, 0 );

				}

				ctx.restore();
				rx += item.slotWidth + spaceW;

			}

		}

		ctx.restore();

	}

	/**
	 * Disposes owned canvas texture, plane geometry, and material.
	 */
	dispose() {

		this.mesh.geometry.dispose();
		this.material.dispose();
		this.texture.dispose();

	}

}
