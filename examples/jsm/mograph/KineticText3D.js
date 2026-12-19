/**
 * Word-by-word / token-by-token 3D Kinetic Typography system extending `Group`
 * for viral explainers, music visualizers, and animated broadcast title sequences.
 *
 * Features proportional beveled 3D word tiles, high-DPI procedural `CanvasTexture`
 * typography (with deterministic headless Node `DataTexture` fallback), `HORIZONTAL`,
 * `STACKED`, and `ARC` spatial layouts, keyword/index accent highlighting, and 5
 * pure-time deterministic animations (`SPRING_POP`, `WAVE`, `TYPEWRITER`, `FLIP_IN`,
 * `AUDIO_BOUNCE`) with zero per-frame allocations.
 *
 * @module KineticText3D
 */

import {
	CanvasTexture,
	Color,
	DataTexture,
	ExtrudeGeometry,
	Group,
	LinearFilter,
	Mesh,
	MeshStandardMaterial,
	PlaneGeometry,
	RGBAFormat,
	Shape,
	SRGBColorSpace,
	UnsignedByteType
} from 'three';

import { springEvaluate } from '../animation/MotionCurves.js';

/**
 * Supported spatial arrangement modes for {@link KineticText3D}.
 *
 * @constant
 * @type {Readonly<{ HORIZONTAL: string, STACKED: string, ARC: string }>}
 */
const KINETIC_LAYOUTS = Object.freeze( {
	HORIZONTAL: 'HORIZONTAL',
	STACKED: 'STACKED',
	ARC: 'ARC'
} );

/**
 * Supported pure-time kinetic animation presets for {@link KineticText3D}.
 *
 * @constant
 * @type {Readonly<{ SPRING_POP: string, WAVE: string, TYPEWRITER: string, FLIP_IN: string, AUDIO_BOUNCE: string }>}
 */
const KINETIC_ANIMATIONS = Object.freeze( {
	SPRING_POP: 'SPRING_POP',
	WAVE: 'WAVE',
	TYPEWRITER: 'TYPEWRITER',
	FLIP_IN: 'FLIP_IN',
	AUDIO_BOUNCE: 'AUDIO_BOUNCE'
} );

const EPS_SCALE = 1e-4;
const HALF_PI = Math.PI * 0.5;

// Reusable module-scoped scratch containers — zero per-frame allocations
const _cAccent = /*@__PURE__*/ new Color();
const _cBg = /*@__PURE__*/ new Color();
const _cText = /*@__PURE__*/ new Color();

const _audioSample = {
	rms: 0,
	peak: 0,
	bass: 0,
	mid: 0,
	treble: 0,
	onset: 0,
	speechGate: 0,
	timeSeconds: 0
};

/**
 * Clamps `value` to `[min, max]`.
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
 * Resolves a requested layout constant against {@link KINETIC_LAYOUTS}.
 *
 * @private
 * @param {string|undefined} layout - Layout identifier.
 * @return {string} Valid layout constant.
 */
function _resolveLayout( layout ) {

	if ( typeof layout === 'string' && Object.prototype.hasOwnProperty.call( KINETIC_LAYOUTS, layout ) ) {

		return KINETIC_LAYOUTS[ layout ];

	}

	return KINETIC_LAYOUTS.HORIZONTAL;

}

/**
 * Resolves a requested animation constant against {@link KINETIC_ANIMATIONS}.
 *
 * @private
 * @param {string|undefined} animation - Animation identifier.
 * @return {string} Valid animation constant.
 */
function _resolveAnimation( animation ) {

	if ( typeof animation === 'string' && Object.prototype.hasOwnProperty.call( KINETIC_ANIMATIONS, animation ) ) {

		return KINETIC_ANIMATIONS[ animation ];

	}

	return KINETIC_ANIMATIONS.SPRING_POP;

}

/**
 * Splits a text string or explicit token array into normalized non-empty word tokens.
 *
 * @private
 * @param {string|Array<string>|undefined} text - Source text or token list.
 * @param {Array<string>|undefined} explicitTokens - Optional explicit `options.tokens` override.
 * @return {Array<string>} Array of word strings.
 */
function _tokenize( text, explicitTokens ) {

	if ( Array.isArray( explicitTokens ) ) {

		const out = [];

		for ( let i = 0; i < explicitTokens.length; i ++ ) {

			const tok = String( explicitTokens[ i ] ).trim();
			if ( tok.length > 0 ) out.push( tok );

		}

		return out;

	}

	if ( Array.isArray( text ) ) {

		const out = [];

		for ( let i = 0; i < text.length; i ++ ) {

			const tok = String( text[ i ] ).trim();
			if ( tok.length > 0 ) out.push( tok );

		}

		return out;

	}

	const raw = text !== undefined && text !== null ? String( text ).trim() : '';
	if ( raw.length === 0 ) return [];

	return raw.split( /\s+/ ).filter( Boolean );

}

/**
 * Strips leading and trailing non-alphanumeric punctuation for resilient highlight matching.
 *
 * @private
 * @param {string} word - Token string.
 * @return {string} Lowercased core token.
 */
function _normalizeWordKey( word ) {

	return String( word ).trim().replace( /^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '' ).toLowerCase();

}

/**
 * Determines whether token `word` at `index` matches `highlightWords` (by word string or numeric index).
 *
 * @private
 * @param {string} word - Token text.
 * @param {number} index - Token index.
 * @param {Array<string|number>} highlightWords - Highlight specifier list.
 * @return {boolean} True if highlighted.
 */
function _isWordHighlighted( word, index, highlightWords ) {

	if ( ! Array.isArray( highlightWords ) || highlightWords.length === 0 ) return false;

	const rawLower = word.toLowerCase();
	const normLower = _normalizeWordKey( word );

	for ( let i = 0; i < highlightWords.length; i ++ ) {

		const entry = highlightWords[ i ];

		if ( typeof entry === 'number' ) {

			if ( entry === index ) return true;

		} else if ( typeof entry === 'string' ) {

			const targetRaw = entry.trim().toLowerCase();
			if ( targetRaw.length === 0 ) continue;
			if ( rawLower === targetRaw ) return true;

			const targetNorm = _normalizeWordKey( entry );
			if ( targetNorm.length > 0 && normLower === targetNorm ) return true;

		}

	}

	return false;

}

/**
 * Builds a rounded-rectangle 2D `Shape` centered at `(0, 0)`.
 *
 * @private
 * @param {number} width - Tile width.
 * @param {number} height - Tile height.
 * @param {number} radius - Corner radius.
 * @return {Shape} Rounded rectangle shape.
 */
function _createRoundedRectShape( width, height, radius ) {

	const hw = width * 0.5;
	const hh = height * 0.5;
	const r = _clamp( radius, 0, Math.min( hw, hh ) * 0.9 );

	const shape = new Shape();
	shape.moveTo( - hw + r, - hh );
	shape.lineTo( hw - r, - hh );
	shape.quadraticCurveTo( hw, - hh, hw, - hh + r );
	shape.lineTo( hw, hh - r );
	shape.quadraticCurveTo( hw, hh, hw - r, hh );
	shape.lineTo( - hw + r, hh );
	shape.quadraticCurveTo( - hw, hh, - hw, hh - r );
	shape.lineTo( - hw, - hh + r );
	shape.quadraticCurveTo( - hw, - hh, - hw + r, - hh );

	return shape;

}

/**
 * Deterministic 32-bit FNV-1a string hash for headless procedural fallback glyph strips.
 *
 * @private
 * @param {string} str - Input word.
 * @return {number} Unsigned 32-bit hash.
 */
function _hashString( str ) {

	let h = 2166136261;

	for ( let i = 0; i < str.length; i ++ ) {

		h ^= str.charCodeAt( i );
		h = Math.imul( h, 16777619 );

	}

	return h >>> 0;

}

/**
 * Creates a high-DPI `CanvasTexture` for a single kinetic word tile, falling back cleanly
 * to a deterministic RGBA `DataTexture` in headless Node environments.
 *
 * @private
 * @param {string} word - Token string to render.
 * @param {number} tileWidth - World width of the tile.
 * @param {number} tileHeight - World height of the tile.
 * @param {boolean} highlighted - Whether the tile uses highlighted accent styling.
 * @param {number|string|Color} accentColor - Accent color.
 * @param {number|string|Color} backgroundColor - Default tile slab color.
 * @param {number|string|Color} textColor - Default tile typography color.
 * @param {number|string|Color} highlightTextColor - Typography color on highlighted accent tiles.
 * @return {CanvasTexture|DataTexture} Ready-to-use sRGB word tile texture.
 */
function _createWordTileTexture(
	word,
	tileWidth,
	tileHeight,
	highlighted,
	accentColor,
	backgroundColor,
	textColor,
	highlightTextColor
) {

	const aspect = tileHeight > 1e-4 ? tileWidth / tileHeight : 2.0;
	const canvasH = 256;
	const canvasW = _clamp( Math.round( canvasH * aspect ), 256, 1024 );

	const fillColor = highlighted ? accentColor : backgroundColor;
	const fgColor = highlighted ? highlightTextColor : textColor;

	const fillCss = '#' + _cBg.set( fillColor ).getHexString();
	const accentCss = '#' + _cAccent.set( accentColor ).getHexString();
	const fgCss = '#' + _cText.set( fgColor ).getHexString();

	let canvas = null;

	if ( typeof document !== 'undefined' && typeof document.createElement === 'function' ) {

		canvas = document.createElement( 'canvas' );
		canvas.width = canvasW;
		canvas.height = canvasH;

	} else if ( typeof globalThis !== 'undefined' && typeof globalThis[ 'OffscreenCanvas' ] === 'function' ) {

		const OffscreenCtor = globalThis[ 'OffscreenCanvas' ];
		canvas = new OffscreenCtor( canvasW, canvasH );

	}

	if ( canvas && typeof canvas.getContext === 'function' ) {

		const ctx = canvas.getContext( '2d' );

		if ( ctx ) {

			ctx.fillStyle = fillCss;
			ctx.fillRect( 0, 0, canvasW, canvasH );

			// Subtle studio highlight edge bar
			ctx.fillStyle = highlighted ? 'rgba(255, 255, 255, 0.35)' : accentCss;
			ctx.fillRect( 0, 0, canvasW, highlighted ? 10 : 8 );

			ctx.fillStyle = fgCss;
			ctx.textAlign = 'center';
			ctx.textBaseline = 'middle';
			ctx.font = `900 ${ Math.round( canvasH * 0.52 ) }px sans-serif`;
			ctx.fillText( word, canvasW * 0.5, canvasH * 0.53, canvasW * 0.88 );

			const texture = new CanvasTexture( canvas );
			texture.colorSpace = SRGBColorSpace;
			texture.needsUpdate = true;
			return texture;

		}

	}

	// Headless Node deterministic RGBA DataTexture fallback
	const fh = 32;
	const fw = _clamp( Math.round( fh * aspect ), 32, 128 );
	const data = new Uint8Array( fw * fh * 4 );

	const bgR = Math.round( _cBg.r * 255 );
	const bgG = Math.round( _cBg.g * 255 );
	const bgB = Math.round( _cBg.b * 255 );
	const accR = Math.round( _cAccent.r * 255 );
	const accG = Math.round( _cAccent.g * 255 );
	const accB = Math.round( _cAccent.b * 255 );
	const fgR = Math.round( _cText.r * 255 );
	const fgG = Math.round( _cText.g * 255 );
	const fgB = Math.round( _cText.b * 255 );

	const wordHash = _hashString( word );
	const padX = Math.max( 3, Math.floor( fw * 0.12 ) );

	for ( let y = 0; y < fh; y ++ ) {

		for ( let x = 0; x < fw; x ++ ) {

			const idx = ( y * fw + x ) * 4;
			const isTopEdge = y >= fh - 2;
			const isTextBand = y >= 9 && y <= 22 && x >= padX && x < fw - padX;
			const glyphBit = ( ( wordHash >>> ( ( x + y * 3 ) & 15 ) ) & 3 ) !== 0;

			if ( isTopEdge ) {

				data[ idx ] = highlighted ? 255 : accR;
				data[ idx + 1 ] = highlighted ? 255 : accG;
				data[ idx + 2 ] = highlighted ? 255 : accB;
				data[ idx + 3 ] = 255;

			} else if ( isTextBand && glyphBit ) {

				data[ idx ] = fgR;
				data[ idx + 1 ] = fgG;
				data[ idx + 2 ] = fgB;
				data[ idx + 3 ] = 255;

			} else {

				const grad = 0.88 + 0.12 * ( y / Math.max( 1, fh - 1 ) );
				data[ idx ] = Math.min( 255, Math.round( bgR * grad ) );
				data[ idx + 1 ] = Math.min( 255, Math.round( bgG * grad ) );
				data[ idx + 2 ] = Math.min( 255, Math.round( bgB * grad ) );
				data[ idx + 3 ] = 255;

			}

		}

	}

	const texture = new DataTexture( data, fw, fh, RGBAFormat, UnsignedByteType );
	texture.colorSpace = SRGBColorSpace;
	texture.minFilter = LinearFilter;
	texture.magFilter = LinearFilter;
	texture.needsUpdate = true;
	return texture;

}

/**
 * Word-by-word / token-by-token 3D Kinetic Typography system extending `Group`.
 *
 * Splits input text (or explicit `tokens`) into proportionally sized beveled 3D word tiles
 * arranged in `HORIZONTAL`, `STACKED`, or `ARC` layouts, with keyword/index accent highlighting
 * and 100% pure-time deterministic animation evaluation (`SPRING_POP`, `WAVE`, `TYPEWRITER`,
 * `FLIP_IN`, `AUDIO_BOUNCE`).
 *
 * @augments Group
 */
class KineticText3D extends Group {

	/**
	 * Constructs a new `KineticText3D`.
	 *
	 * @param {string|Array<string>|Object} text - Source sentence, token array, or options object containing `text`/`tokens`.
	 * @param {Object} [options={}] - Layout, styling, and animation configuration.
	 * @param {Array<string>} [options.tokens] - Optional explicit array of word tokens overriding `text`.
	 * @param {string} [options.layout='HORIZONTAL'] - Spatial layout from {@link KINETIC_LAYOUTS}.
	 * @param {string} [options.animation='SPRING_POP'] - Animation style from {@link KINETIC_ANIMATIONS}.
	 * @param {number} [options.startTime=0] - Timeline start time in seconds.
	 * @param {number} [options.stagger=0.09] - Per-word entrance stagger delay in seconds.
	 * @param {number} [options.tileHeight=0.42] - Height of each 3D word tile.
	 * @param {number} [options.tileDepth=0.08] - Extrusion depth of each 3D word tile.
	 * @param {number} [options.gap=0.14] - Spacing between adjacent word tiles.
	 * @param {number} [options.arcRadius=3.2] - Curvature radius used by `ARC` layout.
	 * @param {Color|number|string} [options.accentColor=0xfbbf24] - Highlight tile & emissive accent color.
	 * @param {Color|number|string} [options.backgroundColor=0x0f172a] - Standard tile slab color.
	 * @param {Color|number|string} [options.textColor=0xf8fafc] - Standard tile text color.
	 * @param {Color|number|string} [options.highlightTextColor=0x0f172a] - Highlighted tile text color.
	 * @param {Array<string|number>} [options.highlightWords=[]] - Word strings or indices rendered with accent highlight & emissive glow.
	 * @param {?Object} [options.audioDriver=null] - Optional `AudioReactiveDriver` (or `{ evaluate( time, target? ) }`) for `AUDIO_BOUNCE`.
	 * @param {string} [options.audioBand='bass'] - Audio driver band key (`'bass'`, `'mid'`, `'treble'`, `'rms'`, `'peak'`, `'onset'`, `'speechGate'`).
	 * @param {number} [options.stiffness=240] - Analytical spring stiffness `k`.
	 * @param {number} [options.damping=18] - Analytical spring damping `c`.
	 * @param {boolean} [options.castShadow=true] - Shadow casting flag.
	 * @param {boolean} [options.receiveShadow=true] - Shadow receiving flag.
	 */
	constructor( text, options = {} ) {

		super();

		this.isKineticText3D = true;
		this.type = 'KineticText3D';

		let rawText = text;
		let opts = options;

		if ( text && typeof text === 'object' && ! Array.isArray( text ) ) {

			opts = text;
			rawText = opts.text !== undefined ? opts.text : '';

		}

		this.words = _tokenize( rawText, opts.tokens );
		this.layout = _resolveLayout( opts.layout );
		this.animation = _resolveAnimation( opts.animation );
		this.startTime = opts.startTime !== undefined ? opts.startTime : 0;
		this.stagger = Math.max( 0, opts.stagger !== undefined ? opts.stagger : 0.09 );
		this.tileHeight = Math.max( 0.08, opts.tileHeight !== undefined ? opts.tileHeight : 0.42 );
		this.tileDepth = Math.max( 0.01, opts.tileDepth !== undefined ? opts.tileDepth : 0.08 );
		this.gap = Math.max( 0, opts.gap !== undefined ? opts.gap : 0.14 );
		this.arcRadius = Math.max( 0.5, opts.arcRadius !== undefined ? opts.arcRadius : 3.2 );

		this.accentColor = opts.accentColor !== undefined ? opts.accentColor : 0xfbbf24;
		this.backgroundColor = opts.backgroundColor !== undefined ? opts.backgroundColor : 0x0f172a;
		this.textColor = opts.textColor !== undefined ? opts.textColor : 0xf8fafc;
		this.highlightTextColor = opts.highlightTextColor !== undefined ? opts.highlightTextColor : 0x0f172a;
		this.highlightWords = Array.isArray( opts.highlightWords ) ? opts.highlightWords.slice() : [];

		this.audioDriver = opts.audioDriver !== undefined ? opts.audioDriver : null;
		this.audioBand = opts.audioBand !== undefined ? String( opts.audioBand ) : 'bass';
		this.stiffness = Math.max( 0, opts.stiffness !== undefined ? opts.stiffness : 240 );
		this.damping = Math.max( 0, opts.damping !== undefined ? opts.damping : 18 );

		this._springOpts = {
			from: 0,
			to: 1,
			stiffness: this.stiffness,
			damping: this.damping,
			mass: 1,
			initialVelocity: 0
		};

		const castShadow = opts.castShadow !== undefined ? Boolean( opts.castShadow ) : true;
		const receiveShadow = opts.receiveShadow !== undefined ? Boolean( opts.receiveShadow ) : true;

		this._items = [];
		this._wordMeshes = [];
		this._ownedGeometries = [];
		this._ownedMaterials = [];
		this._ownedTextures = [];
		this._disposed = false;

		this._buildWordTiles( castShadow, receiveShadow );

	}

	/**
	 * Builds proportionally sized beveled 3D word tile meshes and positions them
	 * according to the configured {@link KineticText3D#layout}.
	 *
	 * @private
	 * @param {boolean} castShadow - Shadow casting flag.
	 * @param {boolean} receiveShadow - Shadow receiving flag.
	 */
	_buildWordTiles( castShadow, receiveShadow ) {

		const count = this.words.length;
		if ( count === 0 ) return;

		const h = this.tileHeight;
		const d = this.tileDepth;
		const gap = this.gap;
		const bevelThickness = Math.min( 0.014, d * 0.32 );
		const cornerRadius = Math.min( 0.06, h * 0.18 );

		// Precompute proportional widths for every word token
		const widths = new Float32Array( count );
		let totalHorizontalSpan = Math.max( 0, count - 1 ) * gap;

		for ( let i = 0; i < count; i ++ ) {

			const wordLen = Math.max( 1, this.words[ i ].length );
			const w = Math.max( h * 1.15, ( wordLen * 0.56 + 0.85 ) * h );
			widths[ i ] = w;
			totalHorizontalSpan += w;

		}

		const totalStackedSpan = count * h + Math.max( 0, count - 1 ) * gap;
		let cursorX = - totalHorizontalSpan * 0.5;
		let cursorY = totalStackedSpan * 0.5;
		let arcCursor = - totalHorizontalSpan * 0.5;

		for ( let i = 0; i < count; i ++ ) {

			const word = this.words[ i ];
			const tileWidth = widths[ i ];
			const highlighted = _isWordHighlighted( word, i, this.highlightWords );

			let baseX = 0;
			let baseY = 0;
			let baseZ = 0;
			let baseRotY = 0;

			if ( this.layout === KINETIC_LAYOUTS.STACKED ) {

				baseX = 0;
				baseY = cursorY - h * 0.5;
				baseZ = 0;
				baseRotY = 0;
				cursorY -= h + gap;

			} else if ( this.layout === KINETIC_LAYOUTS.ARC ) {

				const arcCenter = arcCursor + tileWidth * 0.5;
				const theta = arcCenter / this.arcRadius;
				baseX = this.arcRadius * Math.sin( theta );
				baseY = 0;
				baseZ = this.arcRadius * Math.cos( theta );
				baseRotY = theta;
				arcCursor += tileWidth + gap;

			} else {

				// HORIZONTAL (default)
				baseX = cursorX + tileWidth * 0.5;
				baseY = 0;
				baseZ = 0;
				baseRotY = 0;
				cursorX += tileWidth + gap;

			}

			// Beveled 3D tile slab geometry
			const tileShape = _createRoundedRectShape( tileWidth, h, cornerRadius );
			const slabGeo = new ExtrudeGeometry( tileShape, {
				depth: d,
				bevelEnabled: true,
				bevelThickness,
				bevelSize: bevelThickness,
				bevelSegments: 2,
				curveSegments: 6
			} );
			slabGeo.translate( 0, 0, - d * 0.5 );
			this._ownedGeometries.push( slabGeo );

			const baseEmissiveIntensity = highlighted ? 0.65 : 0.0;
			const slabMat = new MeshStandardMaterial( {
				color: highlighted ? this.accentColor : this.backgroundColor,
				emissive: highlighted ? this.accentColor : 0x000000,
				emissiveIntensity: baseEmissiveIntensity,
				roughness: highlighted ? 0.22 : 0.3,
				metalness: highlighted ? 0.14 : 0.18
			} );
			this._ownedMaterials.push( slabMat );

			const tileMesh = new Mesh( slabGeo, slabMat );
			tileMesh.position.set( baseX, baseY, baseZ );
			tileMesh.rotation.set( 0, baseRotY, 0 );
			tileMesh.castShadow = castShadow;
			tileMesh.receiveShadow = receiveShadow;

			// High-DPI procedural word face plane attached directly to the tile mesh
			const faceTexture = _createWordTileTexture(
				word,
				tileWidth,
				h,
				highlighted,
				this.accentColor,
				this.backgroundColor,
				this.textColor,
				this.highlightTextColor
			);
			this._ownedTextures.push( faceTexture );

			const inset = Math.min( 0.03, h * 0.08 );
			const faceGeo = new PlaneGeometry(
				Math.max( 0.04, tileWidth - inset ),
				Math.max( 0.04, h - inset )
			);
			this._ownedGeometries.push( faceGeo );

			const faceMat = new MeshStandardMaterial( {
				map: faceTexture,
				emissive: 0xffffff,
				emissiveMap: faceTexture,
				emissiveIntensity: highlighted ? 0.42 : 0.25,
				roughness: 0.32,
				metalness: 0.05
			} );
			this._ownedMaterials.push( faceMat );

			const faceMesh = new Mesh( faceGeo, faceMat );
			faceMesh.position.set( 0, 0, d * 0.5 + bevelThickness + 0.002 );
			tileMesh.add( faceMesh );

			tileMesh.userData = {
				word,
				index: i,
				width: tileWidth,
				height: h,
				highlighted,
				faceMesh,
				texture: faceTexture
			};

			this.add( tileMesh );
			this._wordMeshes.push( tileMesh );
			this._items.push( {
				mesh: tileMesh,
				material: slabMat,
				word,
				index: i,
				width: tileWidth,
				highlighted,
				baseX,
				baseY,
				baseZ,
				baseRotY,
				baseEmissiveIntensity
			} );

		}

	}

	/**
	 * Pure-time deterministically evaluates staggered word tile transforms at `time` seconds.
	 *
	 * Zero internal per-frame allocations; arbitrary forward/backward seeks yield bit-for-bit
	 * identical transforms and return values. Pass an optional `target` object for zero-GC return reuse.
	 *
	 * @param {number} time - Timeline timestamp in seconds.
	 * @param {?Object} [target=null] - Optional reusable return object `{ activeCount, totalCount, progress }`.
	 * @return {{ activeCount: number, totalCount: number, progress: number }} Evaluation summary.
	 */
	evaluate( time, target = null ) {

		const t = Number.isFinite( time ) ? time : 0;
		const items = this._items;
		const totalCount = items.length;
		const animation = this.animation;

		let activeCount = 0;
		let progressSum = 0;

		// Sample audio driver at most once per evaluate() call with zero allocations
		let audioLevel = 0;

		if (
			animation === KINETIC_ANIMATIONS.AUDIO_BOUNCE
			&& this.audioDriver
			&& typeof this.audioDriver.evaluate === 'function'
		) {

			const sample = this.audioDriver.evaluate( t, _audioSample );
			const rawBand = sample && typeof sample[ this.audioBand ] === 'number' && Number.isFinite( sample[ this.audioBand ] )
				? sample[ this.audioBand ]
				: 0;
			audioLevel = _clamp( rawBand, 0, 2 );

		}

		this._springOpts.stiffness = this.stiffness;
		this._springOpts.damping = this.damping;

		const wordRevealSpan = animation === KINETIC_ANIMATIONS.TYPEWRITER ? 0.08 : 0.45;
		const tileHeight = this.tileHeight;
		const tileDepth = this.tileDepth;

		for ( let i = 0; i < totalCount; i ++ ) {

			const item = items[ i ];
			const mesh = item.mesh;
			const localT = t - this.startTime - i * this.stagger;

			if ( localT < 0 ) {

				mesh.visible = false;
				mesh.position.set( item.baseX, item.baseY, item.baseZ );
				mesh.rotation.set( 0, item.baseRotY, 0 );
				mesh.scale.setScalar( EPS_SCALE );
				item.material.emissiveIntensity = item.baseEmissiveIntensity;
				continue;

			}

			activeCount ++;
			progressSum += _clamp( localT / wordRevealSpan, 0, 1 );
			mesh.visible = true;

			if ( animation === KINETIC_ANIMATIONS.FLIP_IN ) {

				const s = springEvaluate( localT, this._springOpts );
				const rotX = - HALF_PI * ( 1 - s );
				const popScale = Math.max( EPS_SCALE, 0.25 + 0.75 * _clamp( s, 0, 1.25 ) );

				mesh.position.set( item.baseX, item.baseY, item.baseZ );
				mesh.rotation.set( rotX, item.baseRotY, 0 );
				mesh.scale.set( popScale, popScale, popScale );
				item.material.emissiveIntensity = item.baseEmissiveIntensity;

			} else if ( animation === KINETIC_ANIMATIONS.TYPEWRITER ) {

				const snapT = _clamp( localT / 0.055, 0, 1 );
				const pop = 1 + ( 1 - snapT ) * 0.12;
				const tapY = - ( 1 - snapT ) * tileHeight * 0.12;

				mesh.position.set( item.baseX, item.baseY + tapY, item.baseZ );
				mesh.rotation.set( 0, item.baseRotY, 0 );
				mesh.scale.set( pop, pop, pop );
				item.material.emissiveIntensity = item.baseEmissiveIntensity;

			} else if ( animation === KINETIC_ANIMATIONS.WAVE ) {

				const s = springEvaluate( localT, this._springOpts );
				const scaleVal = Math.max( EPS_SCALE, s );
				const waveAmp = _clamp( s, 0, 1 );
				const phase = t * 4.2 - i * 0.65;
				const waveY = Math.sin( phase ) * tileHeight * 0.28 * waveAmp;
				const waveTiltZ = Math.cos( phase ) * 0.11 * waveAmp;

				mesh.position.set( item.baseX, item.baseY + waveY, item.baseZ );
				mesh.rotation.set( 0, item.baseRotY, waveTiltZ );
				mesh.scale.set( scaleVal, scaleVal, scaleVal );
				item.material.emissiveIntensity = item.baseEmissiveIntensity;

			} else if ( animation === KINETIC_ANIMATIONS.AUDIO_BOUNCE ) {

				const s = springEvaluate( localT, this._springOpts );
				const enterWeight = _clamp( s, 0, 1 );
				const boost = item.highlighted ? 1.35 : 1.0;
				const punch = audioLevel * enterWeight * boost;

				const sx = Math.max( EPS_SCALE, s * ( 1 + punch * 0.28 ) );
				const sy = Math.max( EPS_SCALE, s * ( 1 + punch * 0.42 ) );
				const sz = Math.max( EPS_SCALE, s * ( 1 + punch * 0.22 ) );
				const bounceY = punch * tileHeight * 0.65;
				const bounceZ = punch * tileDepth * 1.8;

				mesh.position.set( item.baseX, item.baseY + bounceY, item.baseZ + bounceZ );
				mesh.rotation.set( - punch * 0.14, item.baseRotY, 0 );
				mesh.scale.set( sx, sy, sz );
				item.material.emissiveIntensity = item.baseEmissiveIntensity + punch * 0.85;

			} else {

				// SPRING_POP (default)
				const s = springEvaluate( localT, this._springOpts );
				const scaleVal = Math.max( EPS_SCALE, s );
				const liftY = - ( 1 - s ) * tileHeight * 0.85;

				mesh.position.set( item.baseX, item.baseY + liftY, item.baseZ );
				mesh.rotation.set( 0, item.baseRotY, 0 );
				mesh.scale.set( scaleVal, scaleVal, scaleVal );
				item.material.emissiveIntensity = item.baseEmissiveIntensity;

			}

		}

		const progress = totalCount > 0 ? progressSum / totalCount : ( t >= this.startTime ? 1 : 0 );

		if ( target !== null ) {

			target.activeCount = activeCount;
			target.totalCount = totalCount;
			target.progress = progress;
			return target;

		}

		return { activeCount, totalCount, progress };

	}

	/**
	 * Returns a shallow copy of the ordered 3D word tile meshes.
	 *
	 * @return {Array<Mesh>} Ordered word tile meshes.
	 */
	getWordMeshes() {

		return this._wordMeshes.slice();

	}

	/**
	 * Disposes all internally owned geometries, materials, and procedural textures.
	 */
	dispose() {

		if ( this._disposed ) return;
		this._disposed = true;

		for ( let i = 0; i < this._ownedGeometries.length; i ++ ) {

			this._ownedGeometries[ i ].dispose();

		}

		this._ownedGeometries.length = 0;

		for ( let i = 0; i < this._ownedMaterials.length; i ++ ) {

			this._ownedMaterials[ i ].dispose();

		}

		this._ownedMaterials.length = 0;

		for ( let i = 0; i < this._ownedTextures.length; i ++ ) {

			this._ownedTextures[ i ].dispose();

		}

		this._ownedTextures.length = 0;
		this._wordMeshes.length = 0;
		this._items.length = 0;

	}

}

export {
	KINETIC_LAYOUTS,
	KINETIC_ANIMATIONS,
	KineticText3D
};
