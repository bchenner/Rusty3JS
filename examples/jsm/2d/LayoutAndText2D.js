/**
 * Crisp 2D rich text rendering with inline styled spans & typewriter reveal,
 * deterministic 2D Flexbox auto-layout (`HStack` / `VStack`), and declarative
 * animated explainer flow diagrams for Node, WebGL, and WebGPU.
 *
 * Works seamlessly in both Browser (high-DPI `CanvasTexture` typography) and
 * headless Node (exact analytical typography width/height metrics without DOM).
 *
 * @module LayoutAndText2D
 */

import {
	Box3,
	CanvasTexture,
	Color,
	Group,
	LinearFilter,
	Mesh,
	MeshBasicMaterial,
	PlaneGeometry,
	Shape,
	ShapeGeometry,
	SRGBColorSpace,
	Vector3
} from 'three';

import { evaluateEasing, springEvaluate } from '../animation/MotionCurves.js';
import { createArrow2D } from './StrokePath2D.js';

const EPS_SCALE = 1e-4;
const _box3 = /*@__PURE__*/ new Box3();
const _size3 = /*@__PURE__*/ new Vector3();

let _measureCtx = null;

/**
 * Clamps a numeric value to `[min, max]`.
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
 * Draws a rounded rectangle path onto a 2D canvas context without relying on
 * newer `ctx.roundRect` APIs.
 *
 * @private
 * @param {CanvasRenderingContext2D} ctx - Canvas 2D context.
 * @param {number} x - Left X coordinate.
 * @param {number} y - Top Y coordinate.
 * @param {number} w - Width.
 * @param {number} h - Height.
 * @param {number} r - Corner radius.
 */
function _canvasRoundedRectPath( ctx, x, y, w, h, r ) {

	const rad = _clamp( r, 0, Math.min( w, h ) * 0.5 );
	ctx.beginPath();
	ctx.moveTo( x + rad, y );
	ctx.lineTo( x + w - rad, y );
	ctx.quadraticCurveTo( x + w, y, x + w, y + rad );
	ctx.lineTo( x + w, y + h - rad );
	ctx.quadraticCurveTo( x + w, y + h, x + w - rad, y + h );
	ctx.lineTo( x + rad, y + h );
	ctx.quadraticCurveTo( x, y + h, x, y + h - rad );
	ctx.lineTo( x, y + rad );
	ctx.quadraticCurveTo( x, y, x + rad, y );
	ctx.closePath();

}

/**
 * Builds a Three.js 2D rounded-rectangle `Shape` centered at `(0, 0)`.
 *
 * @private
 * @param {number} width - Rectangle width.
 * @param {number} height - Rectangle height.
 * @param {number} radius - Corner radius.
 * @return {Shape} Rounded rectangle shape.
 */
function _createRoundedRectShape( width, height, radius ) {

	const hw = width * 0.5;
	const hh = height * 0.5;
	const r = _clamp( radius, 0, Math.min( hw, hh ) );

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
 * Returns a cached browser 2D canvas context for text measurement when running in a DOM environment.
 *
 * @private
 * @return {?CanvasRenderingContext2D} Canvas context or `null` in Node/headless environments.
 */
function _getMeasureContext() {

	if ( typeof document === 'undefined' ) return null;

	if ( _measureCtx === null ) {

		try {

			const canvas = document.createElement( 'canvas' );
			canvas.width = 4;
			canvas.height = 4;
			_measureCtx = canvas.getContext( '2d' ) || null;

		} catch ( err ) {

			_measureCtx = null;

		}

	}

	return _measureCtx;

}

/**
 * Formats a CSS font string for Canvas 2D rendering.
 *
 * @private
 * @param {number} fontSize - Font size in pixels.
 * @param {string} fontFamily - CSS font family string.
 * @param {boolean} bold - Whether bold weight is active.
 * @param {boolean} italic - Whether italic style is active.
 * @return {string} CSS `font` property value.
 */
function _buildCssFont( fontSize, fontFamily, bold, italic ) {

	const stylePrefix = italic ? 'italic ' : '';
	const weightPrefix = bold ? '700 ' : '400 ';
	return `${ stylePrefix }${ weightPrefix }${ fontSize }px ${ fontFamily }`;

}

/**
 * Deterministic proportional analytical character width estimator for DOM-less Node execution.
 *
 * @private
 * @param {string} text - Text run to measure.
 * @param {number} fontSize - Font size in pixels.
 * @param {boolean} bold - Bold flag.
 * @param {boolean} italic - Italic flag.
 * @return {number} Deterministic estimated pixel width.
 */
function _measureTextAnalytical( text, fontSize, bold, italic ) {

	if ( ! text || text.length === 0 ) return 0;

	let sum = 0;

	for ( let i = 0; i < text.length; i ++ ) {

		const ch = text[ i ];

		if ( ch === ' ' ) {

			sum += 0.28;

		} else if ( ch === '\t' ) {

			sum += 1.12;

		} else if ( 'ilI!|.,:;\'`'.includes( ch ) ) {

			sum += 0.28;

		} else if ( 'fjrt()[]-/'.includes( ch ) ) {

			sum += 0.38;

		} else if ( 'mwMW@%&'.includes( ch ) ) {

			sum += 0.84;

		} else if ( ch >= 'A' && ch <= 'Z' ) {

			sum += 0.66;

		} else if ( ch >= '0' && ch <= '9' ) {

			sum += 0.58;

		} else {

			sum += 0.55;

		}

	}

	const boldFactor = bold ? 1.06 : 1.0;
	const italicFactor = italic ? 1.01 : 1.0;

	return sum * fontSize * boldFactor * italicFactor;

}

/**
 * Measures the horizontal advance width of `text` using Canvas2D in Browser
 * or deterministic analytical metrics in Node.
 *
 * @private
 * @param {string} text - Text segment.
 * @param {number} fontSize - Font size in pixels.
 * @param {string} fontFamily - CSS font family.
 * @param {boolean} bold - Bold flag.
 * @param {boolean} italic - Italic flag.
 * @return {number} Measured width in pixels.
 */
function _measureTextWidth( text, fontSize, fontFamily, bold, italic ) {

	if ( ! text || text.length === 0 ) return 0;

	const ctx = _getMeasureContext();

	if ( ctx && typeof ctx.measureText === 'function' ) {

		ctx.font = _buildCssFont( fontSize, fontFamily, bold, italic );
		const metrics = ctx.measureText( text );

		if ( metrics && Number.isFinite( metrics.width ) && metrics.width > 0 ) {

			return metrics.width;

		}

	}

	return _measureTextAnalytical( text, fontSize, bold, italic );

}

/**
 * Normalizes plain string or span array content into a validated array of styled runs.
 *
 * @private
 * @param {string|Array<Object>} content - Input string or span array.
 * @param {Object} defaults - Base text options (`color`, `fontSize`).
 * @return {Array<Object>} Normalized span records.
 */
function _normalizeSpans( content, defaults ) {

	if ( typeof content === 'string' ) {

		return [ {
			text: content,
			color: defaults.color,
			bold: false,
			italic: false,
			highlightBg: null,
			scale: 1
		} ];

	}

	if ( ! Array.isArray( content ) ) {

		return [];

	}

	const out = [];

	for ( let i = 0; i < content.length; i ++ ) {

		const span = content[ i ];

		if ( typeof span === 'string' ) {

			out.push( {
				text: span,
				color: defaults.color,
				bold: false,
				italic: false,
				highlightBg: null,
				scale: 1
			} );

		} else if ( span && typeof span === 'object' ) {

			const scale = Number.isFinite( span.scale ) && span.scale > 0 ? span.scale : 1;
			out.push( {
				text: span.text !== undefined && span.text !== null ? String( span.text ) : '',
				color: span.color || defaults.color,
				bold: Boolean( span.bold ),
				italic: Boolean( span.italic ),
				highlightBg: span.highlightBg || null,
				scale
			} );

		}

	}

	return out;

}

/**
 * Tokenizes normalized inline spans into words, whitespace runs, and explicit newlines,
 * annotating each token with word/character indices and measured advance widths.
 *
 * @private
 * @param {Array<Object>} spans - Normalized span records.
 * @param {Object} opts - Typography options.
 * @return {{ tokens: Array<Object>, totalWords: number, totalChars: number }} Token stream and counts.
 */
function _tokenizeSpans( spans, opts ) {

	const tokens = [];
	let wordIndex = 0;
	let charCursor = 0;

	for ( let s = 0; s < spans.length; s ++ ) {

		const span = spans[ s ];
		const text = span.text;

		if ( text.length === 0 ) continue;

		const fontSize = opts.fontSize * span.scale;
		const lineH = fontSize * opts.lineHeight;
		const parts = text.split( '\n' );

		for ( let p = 0; p < parts.length; p ++ ) {

			if ( p > 0 ) {

				tokens.push( {
					type: 'newline',
					text: '\n',
					width: 0,
					fontSize,
					lineHeight: lineH,
					spanIndex: s
				} );

			}

			const segment = parts[ p ];

			if ( segment.length === 0 ) continue;

			const regex = /(\s+|\S+)/g;
			let match;

			while ( ( match = regex.exec( segment ) ) !== null ) {

				const piece = match[ 0 ];
				const isSpace = /^\s+$/.test( piece );
				const width = _measureTextWidth( piece, fontSize, opts.fontFamily, span.bold, span.italic );
				const charStart = charCursor;
				const charEnd = charCursor + piece.length;
				charCursor = charEnd;

				tokens.push( {
					type: isSpace ? 'space' : 'word',
					text: piece,
					width,
					fontSize,
					lineHeight: lineH,
					color: span.color,
					bold: span.bold,
					italic: span.italic,
					highlightBg: span.highlightBg,
					scale: span.scale,
					spanIndex: s,
					wordIndex: isSpace ? - 1 : wordIndex ++,
					charStart,
					charEnd
				} );

			}

		}

	}

	return {
		tokens,
		totalWords: wordIndex,
		totalChars: charCursor
	};

}

/**
 * Performs deterministic greedy word-wrapping over inline styled tokens.
 *
 * @private
 * @param {Array<Object>} tokens - Token stream from {@link _tokenizeSpans}.
 * @param {Object} opts - Typography layout options (`maxWidth`, `padding`, `fontSize`, `lineHeight`).
 * @return {{ lines: Array<Object>, contentWidth: number, contentHeight: number }} Wrapped line layout.
 */
function _wrapTokens( tokens, opts ) {

	const innerMaxW = Math.max( 1, opts.maxWidth - opts.padding * 2 );
	const baseLineH = opts.fontSize * opts.lineHeight;
	const lines = [];

	let curTokens = [];
	let curWidth = 0;
	let curHeight = baseLineH;
	let pendingSpace = null;

	const finalizeLine = () => {

		// Trim any trailing space token
		while ( curTokens.length > 0 && curTokens[ curTokens.length - 1 ].type === 'space' ) {

			const popped = curTokens.pop();
			curWidth -= popped.width;

		}

		let text = '';
		let lineWidth = 0;
		let lineHeight = baseLineH;

		for ( let i = 0; i < curTokens.length; i ++ ) {

			const tok = curTokens[ i ];
			text += tok.text;
			lineWidth += tok.width;
			if ( tok.lineHeight > lineHeight ) lineHeight = tok.lineHeight;

		}

		// Account for subtle pill padding on contiguous highlight runs
		let highlightExtra = 0;
		let inHighlight = false;
		let activeHighlightSpan = - 1;

		for ( let i = 0; i < curTokens.length; i ++ ) {

			const tok = curTokens[ i ];

			if ( tok.highlightBg ) {

				if ( ! inHighlight || tok.spanIndex !== activeHighlightSpan ) {

					highlightExtra += tok.fontSize * 0.28;
					inHighlight = true;
					activeHighlightSpan = tok.spanIndex;

				}

			} else {

				inHighlight = false;
				activeHighlightSpan = - 1;

			}

		}

		lines.push( {
			tokens: curTokens,
			text,
			width: Math.max( 0, lineWidth + highlightExtra ),
			height: lineHeight,
			y: 0
		} );

		curTokens = [];
		curWidth = 0;
		curHeight = baseLineH;
		pendingSpace = null;

	};

	for ( let i = 0; i < tokens.length; i ++ ) {

		const tok = tokens[ i ];

		if ( tok.type === 'newline' ) {

			finalizeLine();
			continue;

		}

		if ( tok.type === 'space' ) {

			if ( curTokens.length > 0 ) {

				pendingSpace = tok;

			}

			continue;

		}

		// Word token
		const spaceW = pendingSpace ? pendingSpace.width : 0;
		const lastTok = curTokens.length > 0 ? curTokens[ curTokens.length - 1 ] : null;
		const continuingHighlight = Boolean( tok.highlightBg && lastTok && lastTok.highlightBg && lastTok.spanIndex === tok.spanIndex );
		const pillExtra = ( tok.highlightBg && ! continuingHighlight ) ? tok.fontSize * 0.28 : 0;
		const projected = curWidth + spaceW + tok.width + pillExtra;

		if ( curTokens.length > 0 && projected > innerMaxW ) {

			finalizeLine();

		}

		if ( pendingSpace && curTokens.length > 0 ) {

			curTokens.push( pendingSpace );
			curWidth += pendingSpace.width;

		}

		pendingSpace = null;
		curTokens.push( tok );
		curWidth += tok.width;
		if ( tok.lineHeight > curHeight ) curHeight = tok.lineHeight;

	}

	if ( curTokens.length > 0 || lines.length === 0 ) {

		finalizeLine();

	}

	let contentWidth = 0;
	let yCursor = opts.padding;

	for ( let i = 0; i < lines.length; i ++ ) {

		const line = lines[ i ];
		line.y = yCursor;
		yCursor += line.height;
		if ( line.width > contentWidth ) contentWidth = line.width;

	}

	const contentHeight = Math.max( baseLineH, yCursor - opts.padding );

	return {
		lines,
		contentWidth,
		contentHeight
	};

}

/**
 * Rich 2D multi-span styled typography block extending `Group`.
 *
 * Supports plain text or inline styled spans (`color`, `bold`, `italic`, `highlightBg`,
 * `scale`), deterministic word wrapping in both Node & Browser, word-by-word or
 * character-by-character typewriter reveal via {@link RichText2D#setRevealProgress},
 * and crisp high-DPI `CanvasTexture` rendering in Browser.
 *
 * @augments Group
 * @three_import import { RichText2D } from 'three/addons/2d/LayoutAndText2D.js';
 */
class RichText2D extends Group {

	/**
	 * Constructs a rich 2D text block.
	 *
	 * @param {string|Array<Object>} content - Plain string or array of inline styled span descriptors.
	 * @param {Object} [options={}] - Typography and layout options.
	 * @param {number} [options.fontSize=36] - Base font size in pixels.
	 * @param {string} [options.fontFamily='Inter, Segoe UI, system-ui, sans-serif'] - CSS font family.
	 * @param {string} [options.color='#f8fafc'] - Default text fill color.
	 * @param {number} [options.maxWidth=800] - Maximum block width in pixels before wrapping.
	 * @param {number} [options.lineHeight=1.32] - Line height multiplier.
	 * @param {string} [options.align='left'] - Horizontal alignment (`'left' | 'center' | 'right'`).
	 * @param {number} [options.pixelRatio=2] - Canvas supersampling pixel ratio for crisp rendering.
	 * @param {number} [options.padding=8] - Inner padding around text lines in pixels.
	 */
	constructor( content, options = {} ) {

		super();

		this.isRichText2D = true;

		this.options = {
			fontSize: Math.max( 4, Number.isFinite( options.fontSize ) ? options.fontSize : 36 ),
			fontFamily: options.fontFamily || 'Inter, Segoe UI, system-ui, sans-serif',
			color: options.color || '#f8fafc',
			maxWidth: Math.max( 16, Number.isFinite( options.maxWidth ) ? options.maxWidth : 800 ),
			lineHeight: Math.max( 0.8, Number.isFinite( options.lineHeight ) ? options.lineHeight : 1.32 ),
			align: ( options.align === 'center' || options.align === 'right' ) ? options.align : 'left',
			pixelRatio: Math.max( 1, Number.isFinite( options.pixelRatio ) ? options.pixelRatio : 2 ),
			padding: Math.max( 0, Number.isFinite( options.padding ) ? options.padding : 8 )
		};

		/**
		 * Measured outer width in 2D pixel units.
		 *
		 * @type {number}
		 */
		this.measuredWidth = 0;

		/**
		 * Measured outer height in 2D pixel units.
		 *
		 * @type {number}
		 */
		this.measuredHeight = 0;

		/**
		 * Wrapped line descriptors produced by layout measurement.
		 *
		 * @type {Array<Object>}
		 */
		this.lines = [];

		/**
		 * Total count of non-whitespace words across all spans.
		 *
		 * @type {number}
		 */
		this.totalWords = 0;

		/**
		 * Total count of characters across all spans (excluding explicit `\n` breaks).
		 *
		 * @type {number}
		 */
		this.totalChars = 0;

		/**
		 * Current reveal progress in `[0, 1]`.
		 *
		 * @type {number}
		 */
		this.revealProgress = 1;

		/**
		 * Active reveal granularity (`'word'` or `'char'`).
		 *
		 * @type {string}
		 */
		this.revealMode = 'word';

		/**
		 * Number of words currently visible under active reveal settings.
		 *
		 * @type {number}
		 */
		this.visibleWords = 0;

		/**
		 * Number of characters currently visible under active reveal settings.
		 *
		 * @type {number}
		 */
		this.visibleChars = 0;

		/**
		 * Currently revealed plain-text string (reflects `setRevealProgress`).
		 *
		 * @type {string}
		 */
		this.revealedText = '';

		this._spans = [];
		this._opacity = 1;
		this._canvas = null;
		this._ctx = null;
		this._texture = null;
		this._lastPaintKey = '';
		this._disposed = false;

		this._material = new MeshBasicMaterial( {
			color: 0xffffff,
			transparent: true,
			depthWrite: false,
			opacity: 1
		} );

		this._geometry = new PlaneGeometry( 1, 1 );

		/**
		 * Backing textured quad mesh sized to `(measuredWidth, measuredHeight)`.
		 *
		 * @type {Mesh}
		 */
		this.mesh = new Mesh( this._geometry, this._material );
		this.mesh.name = 'richTextQuad';
		this.add( this.mesh );

		this.setContent( content !== undefined ? content : '' );

	}

	/**
	 * Replaces the text content, recomputes deterministic multi-span word wrapping
	 * and layout dimensions, resizes the quad geometry, and repaints in Browser.
	 *
	 * @param {string|Array<Object>} content - Plain string or inline styled span array.
	 * @return {this} Fluent reference.
	 */
	setContent( content ) {

		this._spans = _normalizeSpans( content, this.options );

		const tokenized = _tokenizeSpans( this._spans, this.options );
		this.totalWords = tokenized.totalWords;
		this.totalChars = tokenized.totalChars;

		const wrapped = _wrapTokens( tokenized.tokens, this.options );
		this.lines = wrapped.lines;

		const pad2 = this.options.padding * 2;
		this.measuredWidth = Math.max( pad2 + 1, wrapped.contentWidth + pad2 );
		this.measuredHeight = Math.max( pad2 + 1, wrapped.contentHeight + pad2 );

		this.userData.size2D = {
			width: this.measuredWidth,
			height: this.measuredHeight
		};

		// Rebuild plane geometry to match exact measured pixel dimensions
		const oldGeom = this._geometry;
		this._geometry = new PlaneGeometry( this.measuredWidth, this.measuredHeight );
		this.mesh.geometry = this._geometry;

		if ( oldGeom ) oldGeom.dispose();

		this._lastPaintKey = '';
		this.setRevealProgress( this.revealProgress, this.revealMode );

		return this;

	}

	/**
	 * Sets deterministic typewriter reveal progress in `[0, 1]`, either word-by-word
	 * (`mode = 'word'`) or character-by-character (`mode = 'char'`).
	 *
	 * @param {number} progress - Normalized reveal fraction in `[0, 1]`.
	 * @param {string} [mode='word'] - Reveal mode (`'word'` or `'char'`).
	 * @return {this} Fluent reference.
	 */
	setRevealProgress( progress, mode = 'word' ) {

		const p = _clamp( Number.isFinite( progress ) ? progress : 1, 0, 1 );
		const resolvedMode = ( mode === 'char' || mode === 'character' ) ? 'char' : 'word';

		this.revealProgress = p;
		this.revealMode = resolvedMode;

		if ( resolvedMode === 'char' ) {

			this.visibleChars = Math.floor( p * this.totalChars + 1e-9 );

		} else {

			this.visibleWords = Math.floor( p * this.totalWords + 1e-9 );

		}

		// Compute exact revealed text & synced counts across wrapped lines
		const outLines = [];
		let revealedWordCount = 0;
		let revealedCharCount = 0;

		for ( let l = 0; l < this.lines.length; l ++ ) {

			const line = this.lines[ l ];
			let lineStr = '';

			for ( let t = 0; t < line.tokens.length; t ++ ) {

				const tok = line.tokens[ t ];

				if ( resolvedMode === 'word' ) {

					if ( tok.type === 'word' ) {

						if ( tok.wordIndex < this.visibleWords ) {

							lineStr += tok.text;
							revealedWordCount ++;
							revealedCharCount += tok.text.length;

						}

					} else if ( tok.type === 'space' ) {

						// Include inter-word space only when a following visible word exists on this line
						const next = t + 1 < line.tokens.length ? line.tokens[ t + 1 ] : null;

						if ( next && next.type === 'word' && next.wordIndex < this.visibleWords ) {

							lineStr += tok.text;
							revealedCharCount += tok.text.length;

						}

					}

				} else {

					// Character-by-character mode
					const remaining = this.visibleChars - tok.charStart;

					if ( remaining <= 0 ) continue;

					if ( remaining >= tok.text.length ) {

						lineStr += tok.text;
						revealedCharCount += tok.text.length;
						if ( tok.type === 'word' ) revealedWordCount ++;

					} else {

						const slice = tok.text.slice( 0, remaining );
						lineStr += slice;
						revealedCharCount += slice.length;
						if ( tok.type === 'word' && slice.length > 0 ) revealedWordCount ++;

					}

				}

			}

			if ( lineStr.length > 0 ) outLines.push( lineStr );

		}

		if ( resolvedMode === 'word' ) {

			this.visibleChars = revealedCharCount;

		} else {

			this.visibleWords = revealedWordCount;

		}

		this.revealedText = outLines.join( '\n' );
		this.mesh.visible = p > 0 && ( this.visibleChars > 0 || this.visibleWords > 0 );

		const paintKey = `${ this.measuredWidth }x${ this.measuredHeight }|${ resolvedMode }|${ this.visibleWords }|${ this.visibleChars }`;

		if ( paintKey !== this._lastPaintKey ) {

			this._lastPaintKey = paintKey;
			this._paintCanvasIfBrowser();

		}

		return this;

	}

	_paintCanvasIfBrowser() {

		if ( typeof document === 'undefined' ) return;

		const pr = this.options.pixelRatio;
		const pxW = Math.max( 2, Math.ceil( this.measuredWidth * pr ) );
		const pxH = Math.max( 2, Math.ceil( this.measuredHeight * pr ) );

		if ( this._canvas === null ) {

			this._canvas = document.createElement( 'canvas' );
			this._ctx = this._canvas.getContext( '2d' );

		}

		if ( ! this._ctx ) return;

		if ( this._canvas.width !== pxW || this._canvas.height !== pxH ) {

			this._canvas.width = pxW;
			this._canvas.height = pxH;

			if ( this._texture ) {

				this._texture.dispose();
				this._texture = null;

			}

		}

		const ctx = this._ctx;
		ctx.setTransform( 1, 0, 0, 1, 0, 0 );
		ctx.clearRect( 0, 0, pxW, pxH );
		ctx.setTransform( pr, 0, 0, pr, 0, 0 );
		ctx.textBaseline = 'middle';
		ctx.textAlign = 'left';

		const innerW = this.measuredWidth - this.options.padding * 2;

		for ( let l = 0; l < this.lines.length; l ++ ) {

			const line = this.lines[ l ];
			let startX = this.options.padding;

			if ( this.options.align === 'center' ) {

				startX = this.options.padding + ( innerW - line.width ) * 0.5;

			} else if ( this.options.align === 'right' ) {

				startX = this.options.padding + ( innerW - line.width );

			}

			const centerY = line.y + line.height * 0.5;
			let x = startX;

			// Pass 1: collect visible segments with layout positions (continuous pill padding per highlight span run)
			const drawOps = [];
			let activeSpan = - 1;

			for ( let t = 0; t < line.tokens.length; t ++ ) {

				const tok = line.tokens[ t ];
				const nextTok = t + 1 < line.tokens.length ? line.tokens[ t + 1 ] : null;
				const enteringHighlight = Boolean( tok.highlightBg && tok.spanIndex !== activeSpan );
				const exitingHighlight = Boolean( tok.highlightBg && ( ! nextTok || ! nextTok.highlightBg || nextTok.spanIndex !== tok.spanIndex ) );

				const padLeft = enteringHighlight ? tok.fontSize * 0.14 : 0;
				const padRight = exitingHighlight ? tok.fontSize * 0.14 : 0;

				activeSpan = tok.highlightBg ? tok.spanIndex : - 1;
				x += padLeft;

				let drawText = '';

				if ( this.revealMode === 'word' ) {

					if ( tok.type === 'word' && tok.wordIndex < this.visibleWords ) {

						drawText = tok.text;

					} else if ( tok.type === 'space' ) {

						if ( nextTok && nextTok.type === 'word' && nextTok.wordIndex < this.visibleWords ) {

							drawText = tok.text;

						}

					}

				} else {

					const remaining = this.visibleChars - tok.charStart;

					if ( remaining > 0 ) {

						drawText = remaining >= tok.text.length ? tok.text : tok.text.slice( 0, remaining );

					}

				}

				if ( drawText.length > 0 ) {

					const drawW = drawText.length === tok.text.length
						? tok.width
						: _measureTextWidth( drawText, tok.fontSize, this.options.fontFamily, tok.bold, tok.italic );

					drawOps.push( {
						tok,
						text: drawText,
						x,
						width: drawW,
						padUnit: tok.fontSize * 0.14
					} );

				}

				x += tok.width + padRight;

			}

			// Pass 2: merge contiguous visible highlighted runs and paint single rounded pill backgrounds
			for ( let i = 0; i < drawOps.length; ) {

				const op = drawOps[ i ];

				if ( ! op.tok.highlightBg ) {

					i ++;
					continue;

				}

				let j = i;
				let maxFontSize = op.tok.fontSize;

				while (
					j + 1 < drawOps.length &&
					drawOps[ j + 1 ].tok.highlightBg === op.tok.highlightBg &&
					drawOps[ j + 1 ].tok.spanIndex === op.tok.spanIndex
				) {

					j ++;
					if ( drawOps[ j ].tok.fontSize > maxFontSize ) maxFontSize = drawOps[ j ].tok.fontSize;

				}

				const lastOp = drawOps[ j ];
				const pillPad = maxFontSize * 0.14;
				const pillH = maxFontSize * 1.18;
				const pillX = op.x - pillPad;
				const pillY = centerY - pillH * 0.5;
				const pillW = ( lastOp.x + lastOp.width ) - op.x + pillPad * 2;

				ctx.fillStyle = op.tok.highlightBg;
				_canvasRoundedRectPath( ctx, pillX, pillY, pillW, pillH, maxFontSize * 0.22 );
				ctx.fill();

				i = j + 1;

			}

			// Pass 3: paint foreground crisp text runs
			for ( let i = 0; i < drawOps.length; i ++ ) {

				const op = drawOps[ i ];
				ctx.font = _buildCssFont( op.tok.fontSize, this.options.fontFamily, op.tok.bold, op.tok.italic );
				ctx.fillStyle = op.tok.color || this.options.color;
				ctx.fillText( op.text, op.x, centerY );

			}

		}

		if ( this._texture === null ) {

			this._texture = new CanvasTexture( this._canvas );
			this._texture.colorSpace = SRGBColorSpace;
			this._texture.minFilter = LinearFilter;
			this._texture.magFilter = LinearFilter;
			this._texture.generateMipmaps = false;
			this._material.map = this._texture;
			this._material.needsUpdate = true;

		}

		this._texture.needsUpdate = true;

	}

	/**
	 * Sets material opacity in `[0, 1]`.
	 *
	 * @param {number} opacity - Opacity value.
	 * @return {this} Fluent reference.
	 */
	setOpacity( opacity ) {

		this._opacity = _clamp( Number.isFinite( opacity ) ? opacity : 1, 0, 1 );
		this._material.opacity = this._opacity;
		return this;

	}

	/**
	 * Returns the measured 2D bounding size of this text block.
	 *
	 * @return {{ width: number, height: number }} Dimensions in 2D pixel units.
	 */
	getSize() {

		return {
			width: this.measuredWidth,
			height: this.measuredHeight
		};

	}

	/**
	 * Disposes owned geometry, material, and `CanvasTexture`.
	 */
	dispose() {

		if ( this._disposed ) return;
		this._disposed = true;

		if ( this._geometry ) {

			this._geometry.dispose();
			this._geometry = null;

		}

		if ( this._texture ) {

			this._texture.dispose();
			this._texture = null;

		}

		if ( this._material ) {

			this._material.dispose();
			this._material = null;

		}

	}

}

/**
 * Normalizes a numeric or object padding option into `{ top, right, bottom, left }`.
 *
 * @private
 * @param {number|Object|undefined} padding - Padding spec.
 * @return {{ top: number, right: number, bottom: number, left: number }} Normalized padding edges.
 */
function _normalizePadding( padding ) {

	if ( typeof padding === 'number' && Number.isFinite( padding ) ) {

		const p = Math.max( 0, padding );
		return { top: p, right: p, bottom: p, left: p };

	}

	if ( padding && typeof padding === 'object' ) {

		return {
			top: Math.max( 0, Number.isFinite( padding.top ) ? padding.top : 0 ),
			right: Math.max( 0, Number.isFinite( padding.right ) ? padding.right : 0 ),
			bottom: Math.max( 0, Number.isFinite( padding.bottom ) ? padding.bottom : 0 ),
			left: Math.max( 0, Number.isFinite( padding.left ) ? padding.left : 0 )
		};

	}

	return { top: 0, right: 0, bottom: 0, left: 0 };

}

/**
 * Resolves a child's 2D `(width, height)` via explicit override, nested `FlexContainer2D`,
 * `child.getSize()`, `child.userData.size2D`, or `Box3` fallback.
 *
 * @private
 * @param {Object3D} child - Child scene object.
 * @param {?{ width?: number, height?: number }} sizeOverride - Optional explicit size override.
 * @return {{ width: number, height: number }} Resolved child dimensions.
 */
function _measureFlexChild( child, sizeOverride ) {

	if ( sizeOverride && Number.isFinite( sizeOverride.width ) && Number.isFinite( sizeOverride.height ) ) {

		return {
			width: Math.max( 0, sizeOverride.width ),
			height: Math.max( 0, sizeOverride.height )
		};

	}

	if ( child && child.isFlexContainer2D && typeof child.computeLayout === 'function' ) {

		child.computeLayout();

	}

	if ( child && typeof child.getSize === 'function' ) {

		const s = child.getSize();

		if ( s && Number.isFinite( s.width ) && Number.isFinite( s.height ) ) {

			return {
				width: Math.max( 0, s.width ),
				height: Math.max( 0, s.height )
			};

		}

	}

	if ( child && child.userData && child.userData.size2D ) {

		const s = child.userData.size2D;

		if ( Number.isFinite( s.width ) && Number.isFinite( s.height ) ) {

			return {
				width: Math.max( 0, s.width ),
				height: Math.max( 0, s.height )
			};

		}

	}

	if ( child ) {

		_box3.setFromObject( child );

		if ( ! _box3.isEmpty() ) {

			_box3.getSize( _size3 );
			return {
				width: Math.max( 0, _size3.x ),
				height: Math.max( 0, _size3.y )
			};

		}

	}

	return { width: 0, height: 0 };

}

/**
 * Deterministic 2D Flexbox auto-layout container (`HStack` / `VStack`) extending `Group`.
 *
 * Automatically measures child 2D objects (including nested `FlexContainer2D` instances,
 * `RichText2D`, `Puppet2D`, `FlowDiagram2D`, `userData.size2D`, or `Box3`) and positions
 * them cleanly around `(0, 0)` in Three.js 2D space (`+X` right, `+Y` up).
 *
 * @augments Group
 * @three_import import { FlexContainer2D } from 'three/addons/2d/LayoutAndText2D.js';
 */
class FlexContainer2D extends Group {

	/**
	 * Constructs a 2D flexbox container.
	 *
	 * @param {Object} [options={}] - Flexbox layout configuration.
	 * @param {string} [options.direction='row'] - Main axis direction (`'row'` = HStack, `'column'` = VStack).
	 * @param {number} [options.gap=24] - Spacing between adjacent children along the main axis.
	 * @param {number|Object} [options.padding=0] - Uniform number or `{ top, right, bottom, left }` padding.
	 * @param {string} [options.alignItems='center'] - Cross-axis alignment (`'start' | 'center' | 'end'`).
	 * @param {string} [options.justifyContent='center'] - Main-axis packing (`'start' | 'center' | 'end' | 'space-between'`).
	 * @param {?number} [options.width=null] - Explicit outer width (auto-sizes when `null`).
	 * @param {?number} [options.height=null] - Explicit outer height (auto-sizes when `null`).
	 * @param {number} [options.zStep=0.01] - Incremental Z offset assigned to each laid-out child.
	 */
	constructor( options = {} ) {

		super();

		this.isFlexContainer2D = true;

		this.direction = options.direction === 'column' ? 'column' : 'row';
		this.gap = Math.max( 0, Number.isFinite( options.gap ) ? options.gap : 24 );
		this.padding = _normalizePadding( options.padding );
		this.alignItems = ( options.alignItems === 'start' || options.alignItems === 'end' ) ? options.alignItems : 'center';
		this.justifyContent = (
			options.justifyContent === 'start' ||
			options.justifyContent === 'end' ||
			options.justifyContent === 'space-between'
		) ? options.justifyContent : 'center';
		this.explicitWidth = Number.isFinite( options.width ) ? Math.max( 0, options.width ) : null;
		this.explicitHeight = Number.isFinite( options.height ) ? Math.max( 0, options.height ) : null;
		this.zStep = Number.isFinite( options.zStep ) ? options.zStep : 0.01;

		/**
		 * Latest computed container width in 2D units.
		 *
		 * @type {number}
		 */
		this.measuredWidth = this.explicitWidth ?? ( this.padding.left + this.padding.right );

		/**
		 * Latest computed container height in 2D units.
		 *
		 * @type {number}
		 */
		this.measuredHeight = this.explicitHeight ?? ( this.padding.top + this.padding.bottom );

		this.userData.size2D = {
			width: this.measuredWidth,
			height: this.measuredHeight
		};

		this._items = [];

	}

	/**
	 * Adds a child `Object3D` to this flex container and registers optional explicit 2D dimensions.
	 *
	 * @param {Object3D} child - Child object to lay out.
	 * @param {?{ width: number, height: number }} [sizeOverride=null] - Optional explicit `{ width, height }`.
	 * @return {this} Fluent reference.
	 */
	addChild( child, sizeOverride = null ) {

		if ( ! child ) return this;

		for ( let i = 0; i < this._items.length; i ++ ) {

			if ( this._items[ i ].child === child ) {

				this._items[ i ].sizeOverride = sizeOverride;
				return this;

			}

		}

		this._items.push( { child, sizeOverride } );
		this.add( child );

		return this;

	}

	/**
	 * Removes a child `Object3D` from this flex container.
	 *
	 * @param {Object3D} child - Child object to remove.
	 * @return {this} Fluent reference.
	 */
	removeChild( child ) {

		if ( ! child ) return this;

		for ( let i = 0; i < this._items.length; i ++ ) {

			if ( this._items[ i ].child === child ) {

				this._items.splice( i, 1 );
				this.remove( child );
				break;

			}

		}

		return this;

	}

	/**
	 * Recursively computes flexbox geometry and positions all children deterministically
	 * in 2D pixel space centered around `(0, 0)`.
	 *
	 * @return {{ width: number, height: number, itemRects: Array<{ child: Object3D, x: number, y: number, width: number, height: number, left: number, right: number, top: number, bottom: number }> }} Computed container size and per-item rectangles.
	 */
	computeLayout() {

		const pad = this.padding;
		const count = this._items.length;
		const isRow = this.direction === 'row';
		const measured = [];

		let sumMain = 0;
		let maxCross = 0;

		for ( let i = 0; i < count; i ++ ) {

			const entry = this._items[ i ];
			const size = _measureFlexChild( entry.child, entry.sizeOverride );
			measured.push( size );

			if ( isRow ) {

				sumMain += size.width;
				if ( size.height > maxCross ) maxCross = size.height;

			} else {

				sumMain += size.height;
				if ( size.width > maxCross ) maxCross = size.width;

			}

		}

		const totalGaps = count > 1 ? this.gap * ( count - 1 ) : 0;
		const contentMain = sumMain + totalGaps;

		const autoWidth = isRow
			? contentMain + pad.left + pad.right
			: maxCross + pad.left + pad.right;
		const autoHeight = isRow
			? maxCross + pad.top + pad.bottom
			: contentMain + pad.top + pad.bottom;

		const outerW = this.explicitWidth !== null ? this.explicitWidth : autoWidth;
		const outerH = this.explicitHeight !== null ? this.explicitHeight : autoHeight;

		this.measuredWidth = outerW;
		this.measuredHeight = outerH;
		this.userData.size2D = {
			width: outerW,
			height: outerH
		};

		const innerLeft = - outerW * 0.5 + pad.left;
		const innerRight = outerW * 0.5 - pad.right;
		const innerTop = outerH * 0.5 - pad.top;
		const innerBottom = - outerH * 0.5 + pad.bottom;
		const innerW = Math.max( 0, innerRight - innerLeft );
		const innerH = Math.max( 0, innerTop - innerBottom );

		const innerMain = isRow ? innerW : innerH;
		let effectiveGap = this.gap;
		let mainOffset = 0;

		if ( this.justifyContent === 'space-between' ) {

			if ( count > 1 ) {

				effectiveGap = Math.max( 0, ( innerMain - sumMain ) / ( count - 1 ) );

			}

			mainOffset = 0;

		} else if ( this.justifyContent === 'center' ) {

			mainOffset = ( innerMain - contentMain ) * 0.5;

		} else if ( this.justifyContent === 'end' ) {

			mainOffset = innerMain - contentMain;

		}

		const itemRects = [];
		let cursor = mainOffset;

		for ( let i = 0; i < count; i ++ ) {

			const child = this._items[ i ].child;
			const w = measured[ i ].width;
			const h = measured[ i ].height;

			let cx = 0;
			let cy = 0;

			if ( isRow ) {

				cx = innerLeft + cursor + w * 0.5;
				cursor += w + effectiveGap;

				if ( this.alignItems === 'start' ) {

					cy = innerTop - h * 0.5;

				} else if ( this.alignItems === 'end' ) {

					cy = innerBottom + h * 0.5;

				} else {

					cy = ( innerTop + innerBottom ) * 0.5;

				}

			} else {

				// Column stacks top-to-bottom along -Y
				cy = innerTop - cursor - h * 0.5;
				cursor += h + effectiveGap;

				if ( this.alignItems === 'start' ) {

					cx = innerLeft + w * 0.5;

				} else if ( this.alignItems === 'end' ) {

					cx = innerRight - w * 0.5;

				} else {

					cx = ( innerLeft + innerRight ) * 0.5;

				}

			}

			child.position.set( cx, cy, ( i + 1 ) * this.zStep );

			itemRects.push( {
				child,
				x: cx,
				y: cy,
				width: w,
				height: h,
				left: cx - w * 0.5,
				right: cx + w * 0.5,
				top: cy + h * 0.5,
				bottom: cy - h * 0.5
			} );

		}

		return {
			width: outerW,
			height: outerH,
			itemRects
		};

	}

	/**
	 * Returns the latest measured container `{ width, height }`.
	 *
	 * @return {{ width: number, height: number }} Container dimensions.
	 */
	getSize() {

		return {
			width: this.measuredWidth,
			height: this.measuredHeight
		};

	}

}

/**
 * Clips a directed line segment from box `A` center to box `B` center right onto the
 * exact outer perimeters of box `A` and box `B`, preventing arrows from overlapping node content.
 *
 * @private
 * @param {{ x: number, y: number, width: number, height: number }} boxA - Source node rectangle.
 * @param {{ x: number, y: number, width: number, height: number }} boxB - Target node rectangle.
 * @param {number} [padding=0] - Extra clearance outside each box perimeter.
 * @return {{ start: [ number, number ], end: [ number, number ] }} Perimeter-clipped endpoints.
 */
function _clipEdgeToNodePerimeters( boxA, boxB, padding = 0 ) {

	const dx = boxB.x - boxA.x;
	const dy = boxB.y - boxA.y;
	const dist = Math.hypot( dx, dy );

	if ( dist < 1e-6 ) {

		return {
			start: [ boxA.x, boxA.y ],
			end: [ boxB.x, boxB.y ]
		};

	}

	const absDx = Math.abs( dx );
	const absDy = Math.abs( dy );

	const hxA = boxA.width * 0.5 + padding;
	const hyA = boxA.height * 0.5 + padding;
	const tAx = absDx > 1e-9 ? hxA / absDx : Infinity;
	const tAy = absDy > 1e-9 ? hyA / absDy : Infinity;
	let tExitA = Math.min( tAx, tAy );

	const hxB = boxB.width * 0.5 + padding;
	const hyB = boxB.height * 0.5 + padding;
	const tBx = absDx > 1e-9 ? hxB / absDx : Infinity;
	const tBy = absDy > 1e-9 ? hyB / absDy : Infinity;
	let tExitB = Math.min( tBx, tBy );

	// Guard against overlapping node rectangles
	if ( tExitA + tExitB > 0.98 ) {

		const scale = 0.49 / Math.max( 1e-6, ( tExitA + tExitB ) * 0.5 );
		tExitA *= scale;
		tExitB *= scale;

	}

	return {
		start: [ boxA.x + dx * tExitA, boxA.y + dy * tExitA ],
		end: [ boxB.x - dx * tExitB, boxB.y - dy * tExitB ]
	};

}

/**
 * Paints a high-DPI rounded-rectangle flowchart node card onto a Canvas2D context.
 *
 * @private
 * @param {Object} node - Normalized node specification.
 * @param {number} pixelRatio - Canvas pixel ratio.
 * @return {?CanvasTexture} Canvas texture in Browser, or `null` in Node.
 */
function _createNodeCardTexture( node, pixelRatio ) {

	if ( typeof document === 'undefined' ) return null;

	const w = node.width;
	const h = node.height;
	const pr = pixelRatio;
	const canvas = document.createElement( 'canvas' );
	canvas.width = Math.max( 2, Math.ceil( w * pr ) );
	canvas.height = Math.max( 2, Math.ceil( h * pr ) );

	const ctx = canvas.getContext( '2d' );

	if ( ! ctx ) return null;

	ctx.setTransform( pr, 0, 0, pr, 0, 0 );
	ctx.clearRect( 0, 0, w, h );

	const borderW = 2.5;
	const inset = borderW * 0.5 + 1;

	_canvasRoundedRectPath( ctx, inset, inset, w - inset * 2, h - inset * 2, node.cornerRadius );
	ctx.fillStyle = node.color;
	ctx.fill();
	ctx.lineWidth = borderW;
	ctx.strokeStyle = node.borderColor;
	ctx.stroke();

	ctx.textAlign = 'center';
	ctx.textBaseline = 'middle';

	if ( node.sublabel ) {

		ctx.font = '700 20px Inter, Segoe UI, system-ui, sans-serif';
		ctx.fillStyle = node.textColor;
		ctx.fillText( node.label, w * 0.5, h * 0.39, w - 24 );

		ctx.font = '400 14px Inter, Segoe UI, system-ui, sans-serif';
		ctx.fillStyle = node.sublabelColor;
		ctx.fillText( node.sublabel, w * 0.5, h * 0.67, w - 24 );

	} else {

		ctx.font = '700 21px Inter, Segoe UI, system-ui, sans-serif';
		ctx.fillStyle = node.textColor;
		ctx.fillText( node.label, w * 0.5, h * 0.5, w - 24 );

	}

	const texture = new CanvasTexture( canvas );
	texture.colorSpace = SRGBColorSpace;
	texture.minFilter = LinearFilter;
	texture.magFilter = LinearFilter;
	texture.generateMipmaps = false;

	return texture;

}

/**
 * Declarative 2D explainer flowchart & architecture diagram builder extending `Group`.
 *
 * Constructs rounded-rectangle node cards (high-DPI `CanvasTexture` in Browser,
 * clean rounded-rect `ShapeGeometry` in Node), automatically clips connecting edges
 * onto the exact outer perimeters of source/target nodes so arrows never overlap
 * card text, and evaluates pure-time deterministic spring pop-ins (`springEvaluate`)
 * and smooth arrow draw-ons (`.setTrim( 0, progress )`).
 *
 * @augments Group
 * @three_import import { FlowDiagram2D } from 'three/addons/2d/LayoutAndText2D.js';
 */
class FlowDiagram2D extends Group {

	/**
	 * Constructs a declarative animated 2D flow diagram.
	 *
	 * @param {Object} [spec={}] - Declarative nodes and edges specification.
	 * @param {Array<Object>} [spec.nodes=[]] - Node specs `{ id, label, sublabel?, x, y, width?, height?, color?, borderColor?, enterTime? }`.
	 * @param {Array<Object>} [spec.edges=[]] - Edge specs `{ from, to, color?, curvature?, strokeWidth?, arrowSize?, enterTime?, drawDuration? }`.
	 * @param {Object} [options={}] - Shared styling and animation defaults.
	 * @param {number} [options.defaultNodeWidth=220] - Default node card width.
	 * @param {number} [options.defaultNodeHeight=88] - Default node card height.
	 * @param {string} [options.defaultNodeColor='#1e293b'] - Default card background color.
	 * @param {string} [options.defaultBorderColor='#38bdf8'] - Default card border color.
	 * @param {string} [options.defaultTextColor='#f8fafc'] - Default label color.
	 * @param {string} [options.defaultSublabelColor='#94a3b8'] - Default sublabel color.
	 * @param {string} [options.defaultEdgeColor='#38bdf8'] - Default arrow color.
	 * @param {number} [options.defaultStrokeWidth=4] - Default arrow stroke width.
	 * @param {number} [options.defaultArrowSize=14] - Default arrowhead size.
	 * @param {number} [options.defaultDrawDuration=0.45] - Default arrow draw-on duration in seconds.
	 * @param {number} [options.cornerRadius=14] - Default card corner radius.
	 * @param {number} [options.edgePadding=0] - Extra clearance outside node borders when clipping edge anchors.
	 * @param {Object} [options.spring] - Spring parameters `{ stiffness, damping, mass }` for node pop-in.
	 * @param {number} [options.pixelRatio=2] - Canvas supersampling pixel ratio in Browser.
	 * @param {number} [options.zStep=0.05] - Z layering separation between edges and nodes.
	 */
	constructor( spec = {}, options = {} ) {

		super();

		this.isFlowDiagram2D = true;

		this.options = {
			defaultNodeWidth: Math.max( 20, Number.isFinite( options.defaultNodeWidth ) ? options.defaultNodeWidth : 220 ),
			defaultNodeHeight: Math.max( 20, Number.isFinite( options.defaultNodeHeight ) ? options.defaultNodeHeight : 88 ),
			defaultNodeColor: options.defaultNodeColor || '#1e293b',
			defaultBorderColor: options.defaultBorderColor || '#38bdf8',
			defaultTextColor: options.defaultTextColor || '#f8fafc',
			defaultSublabelColor: options.defaultSublabelColor || '#94a3b8',
			defaultEdgeColor: options.defaultEdgeColor || '#38bdf8',
			defaultStrokeWidth: Math.max( 1, Number.isFinite( options.defaultStrokeWidth ) ? options.defaultStrokeWidth : 4 ),
			defaultArrowSize: Math.max( 4, Number.isFinite( options.defaultArrowSize ) ? options.defaultArrowSize : 14 ),
			defaultDrawDuration: Math.max( 0.01, Number.isFinite( options.defaultDrawDuration ) ? options.defaultDrawDuration : 0.45 ),
			cornerRadius: Math.max( 0, Number.isFinite( options.cornerRadius ) ? options.cornerRadius : 14 ),
			edgePadding: Math.max( 0, Number.isFinite( options.edgePadding ) ? options.edgePadding : 0 ),
			spring: Object.assign( { stiffness: 260, damping: 16, mass: 1 }, options.spring || {} ),
			pixelRatio: Math.max( 1, Number.isFinite( options.pixelRatio ) ? options.pixelRatio : 2 ),
			zStep: Math.max( 1e-4, Number.isFinite( options.zStep ) ? options.zStep : 0.05 )
		};

		/**
		 * Map from node `id` to its Three.js node card `Group`.
		 *
		 * @type {Map<string, Group>}
		 */
		this.nodeMap = new Map();

		/**
		 * Internal node records (`{ id, group, x, y, width, height, enterTime, scale, spec }`).
		 *
		 * @type {Array<Object>}
		 */
		this.nodes = [];

		/**
		 * Internal edge records (`{ from, to, start, end, arrow, enterTime, drawDuration, progress, spec }`).
		 *
		 * @type {Array<Object>}
		 */
		this.edges = [];

		this._geometries = [];
		this._materials = [];
		this._textures = [];
		this._disposed = false;

		this._buildDiagram( spec || {} );
		this.evaluate( Infinity );

	}

	_buildDiagram( spec ) {

		const rawNodes = Array.isArray( spec.nodes ) ? spec.nodes : [];
		const rawEdges = Array.isArray( spec.edges ) ? spec.edges : [];
		const opts = this.options;
		const z = opts.zStep;
		const recordById = new Map();

		// 1. Build node cards
		let minX = Infinity;
		let maxX = - Infinity;
		let minY = Infinity;
		let maxY = - Infinity;

		for ( let i = 0; i < rawNodes.length; i ++ ) {

			const nSpec = rawNodes[ i ];

			if ( ! nSpec || nSpec.id === undefined || nSpec.id === null ) continue;

			const id = String( nSpec.id );
			const x = Number.isFinite( nSpec.x ) ? nSpec.x : 0;
			const y = Number.isFinite( nSpec.y ) ? nSpec.y : 0;
			const width = Math.max( 20, Number.isFinite( nSpec.width ) ? nSpec.width : opts.defaultNodeWidth );
			const height = Math.max( 20, Number.isFinite( nSpec.height ) ? nSpec.height : opts.defaultNodeHeight );
			const enterTime = Number.isFinite( nSpec.enterTime ) ? nSpec.enterTime : 0;
			const cornerRadius = Number.isFinite( nSpec.cornerRadius ) ? nSpec.cornerRadius : opts.cornerRadius;

			const nodeData = {
				id,
				label: nSpec.label !== undefined ? String( nSpec.label ) : id,
				sublabel: nSpec.sublabel !== undefined && nSpec.sublabel !== null ? String( nSpec.sublabel ) : '',
				x,
				y,
				width,
				height,
				color: nSpec.color || opts.defaultNodeColor,
				borderColor: nSpec.borderColor || opts.defaultBorderColor,
				textColor: nSpec.textColor || opts.defaultTextColor,
				sublabelColor: nSpec.sublabelColor || opts.defaultSublabelColor,
				cornerRadius,
				enterTime
			};

			const nodeGroup = new Group();
			nodeGroup.name = `flowNode_${ id }`;
			nodeGroup.position.set( x, y, 2 * z + i * 0.002 );
			nodeGroup.userData.size2D = { width, height };
			nodeGroup.userData.nodeId = id;
			nodeGroup.userData.label = nodeData.label;
			nodeGroup.userData.sublabel = nodeData.sublabel;

			const cardTex = _createNodeCardTexture( nodeData, opts.pixelRatio );

			if ( cardTex ) {

				this._textures.push( cardTex );
				const geom = new PlaneGeometry( width, height );
				const mat = new MeshBasicMaterial( {
					map: cardTex,
					transparent: true,
					depthWrite: false
				} );
				this._geometries.push( geom );
				this._materials.push( mat );

				const mesh = new Mesh( geom, mat );
				mesh.name = `flowNodeCard_${ id }`;
				nodeGroup.add( mesh );

			} else {

				// Crisp vector rounded-rectangle card + border frame for headless Node
				const borderGeom = new ShapeGeometry( _createRoundedRectShape( width, height, cornerRadius ), 16 );
				const borderMat = new MeshBasicMaterial( {
					color: new Color( nodeData.borderColor ),
					transparent: true,
					depthWrite: false
				} );
				this._geometries.push( borderGeom );
				this._materials.push( borderMat );

				const borderMesh = new Mesh( borderGeom, borderMat );
				borderMesh.name = `flowNodeBorder_${ id }`;
				borderMesh.position.z = - 0.001;
				nodeGroup.add( borderMesh );

				const fillGeom = new ShapeGeometry(
					_createRoundedRectShape( Math.max( 4, width - 5 ), Math.max( 4, height - 5 ), Math.max( 0, cornerRadius - 2 ) ),
					16
				);
				const fillMat = new MeshBasicMaterial( {
					color: new Color( nodeData.color ),
					transparent: true,
					depthWrite: false
				} );
				this._geometries.push( fillGeom );
				this._materials.push( fillMat );

				const fillMesh = new Mesh( fillGeom, fillMat );
				fillMesh.name = `flowNodeFill_${ id }`;
				nodeGroup.add( fillMesh );

			}

			this.add( nodeGroup );
			this.nodeMap.set( id, nodeGroup );

			const record = {
				id,
				group: nodeGroup,
				x,
				y,
				width,
				height,
				enterTime,
				scale: 1,
				spec: nodeData
			};

			this.nodes.push( record );
			recordById.set( id, record );

			if ( x - width * 0.5 < minX ) minX = x - width * 0.5;
			if ( x + width * 0.5 > maxX ) maxX = x + width * 0.5;
			if ( y - height * 0.5 < minY ) minY = y - height * 0.5;
			if ( y + height * 0.5 > maxY ) maxY = y + height * 0.5;

		}

		// 2. Build perimeter-clipped edges
		for ( let i = 0; i < rawEdges.length; i ++ ) {

			const eSpec = rawEdges[ i ];

			if ( ! eSpec ) continue;

			const src = recordById.get( String( eSpec.from ) );
			const dst = recordById.get( String( eSpec.to ) );

			if ( ! src || ! dst ) continue;

			const clipped = _clipEdgeToNodePerimeters( src, dst, opts.edgePadding );
			const arrow = createArrow2D( clipped.start, clipped.end, {
				curvature: Number.isFinite( eSpec.curvature ) ? eSpec.curvature : 0,
				strokeWidth: Number.isFinite( eSpec.strokeWidth ) ? eSpec.strokeWidth : opts.defaultStrokeWidth,
				color: eSpec.color || opts.defaultEdgeColor,
				arrowEnd: eSpec.arrowEnd !== false,
				arrowSize: Number.isFinite( eSpec.arrowSize ) ? eSpec.arrowSize : opts.defaultArrowSize
			} );

			arrow.position.z = z + i * 0.001;
			this.add( arrow );

			const defaultEnter = Math.max( src.enterTime, dst.enterTime ) + 0.15;
			const enterTime = Number.isFinite( eSpec.enterTime ) ? eSpec.enterTime : defaultEnter;
			const drawDuration = Math.max( 0.01, Number.isFinite( eSpec.drawDuration ) ? eSpec.drawDuration : opts.defaultDrawDuration );

			this.edges.push( {
				from: src.id,
				to: dst.id,
				start: clipped.start,
				end: clipped.end,
				arrow,
				enterTime,
				drawDuration,
				easing: eSpec.easing || 'cubicOut',
				progress: 1,
				spec: eSpec
			} );

		}

		const boundW = Number.isFinite( minX ) ? Math.max( 0, maxX - minX ) : 0;
		const boundH = Number.isFinite( minY ) ? Math.max( 0, maxY - minY ) : 0;
		this.measuredWidth = boundW;
		this.measuredHeight = boundH;
		this.userData.size2D = {
			width: boundW,
			height: boundH
		};

	}

	/**
	 * Pure-time deterministic animation evaluator for flow diagram entrances.
	 *
	 * Pops each node in at its `enterTime` via {@link springEvaluate} with damped
	 * overshoot, and draws each connecting edge arrow smoothly `0 -> 1` via `.setTrim( 0, progress )`.
	 *
	 * @param {number} timeSeconds - Timeline timestamp in seconds.
	 * @return {{ timeSeconds: number, visibleNodes: number, completedEdges: number, nodeScales: Object<string, number>, edgeProgress: Array<number> }} Evaluated diagram state.
	 */
	evaluate( timeSeconds ) {

		const t = Number.isFinite( timeSeconds ) ? timeSeconds : 1e6;
		const spring = this.options.spring;
		const nodeScales = {};
		let visibleNodes = 0;

		for ( let i = 0; i < this.nodes.length; i ++ ) {

			const node = this.nodes[ i ];
			const elapsed = t - node.enterTime;

			if ( elapsed <= 0 ) {

				node.group.visible = false;
				node.group.scale.set( EPS_SCALE, EPS_SCALE, 1 );
				node.scale = 0;
				nodeScales[ node.id ] = 0;

			} else {

				const s = elapsed > 1e4
					? 1
					: springEvaluate( elapsed, {
						from: 0,
						to: 1,
						stiffness: spring.stiffness,
						damping: spring.damping,
						mass: spring.mass
					} );
				const safeS = Math.max( EPS_SCALE, s );
				node.group.visible = true;
				node.group.scale.set( safeS, safeS, 1 );
				node.scale = s;
				nodeScales[ node.id ] = s;
				visibleNodes ++;

			}

		}

		const edgeProgress = [];
		let completedEdges = 0;

		for ( let i = 0; i < this.edges.length; i ++ ) {

			const edge = this.edges[ i ];
			const elapsed = t - edge.enterTime;
			let progress = 0;

			if ( elapsed <= 0 ) {

				progress = 0;

			} else if ( elapsed >= edge.drawDuration ) {

				progress = 1;

			} else {

				progress = evaluateEasing( edge.easing, elapsed / edge.drawDuration );

			}

			edge.progress = progress;
			edge.arrow.visible = progress > 1e-4;
			edge.arrow.setTrim( 0, progress );
			edgeProgress.push( progress );

			if ( progress >= 1 - 1e-6 ) completedEdges ++;

		}

		return {
			timeSeconds: t,
			visibleNodes,
			completedEdges,
			nodeScales,
			edgeProgress
		};

	}

	/**
	 * Returns the overall 2D bounding size spanning all nodes in this diagram.
	 *
	 * @return {{ width: number, height: number }} Bounding dimensions.
	 */
	getSize() {

		return {
			width: this.measuredWidth,
			height: this.measuredHeight
		};

	}

	/**
	 * Disposes all GPU geometries, materials, textures, and edge arrows owned by this diagram.
	 */
	dispose() {

		if ( this._disposed ) return;
		this._disposed = true;

		for ( let i = 0; i < this.edges.length; i ++ ) {

			if ( this.edges[ i ].arrow && typeof this.edges[ i ].arrow.dispose === 'function' ) {

				this.edges[ i ].arrow.dispose();

			}

		}

		for ( let i = 0; i < this._geometries.length; i ++ ) {

			this._geometries[ i ].dispose();

		}

		for ( let i = 0; i < this._materials.length; i ++ ) {

			this._materials[ i ].dispose();

		}

		for ( let i = 0; i < this._textures.length; i ++ ) {

			this._textures[ i ].dispose();

		}

		this._geometries.length = 0;
		this._materials.length = 0;
		this._textures.length = 0;

	}

}

export {
	RichText2D,
	FlexContainer2D,
	FlowDiagram2D
};
