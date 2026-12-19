/**
 * Broadcast-grade animated 3D Title Cards, Chapter Slates, Lower-Thirds,
 * Stat Callouts, Split Banners, and End Screens for Rusty3JS MoGraph.
 *
 * Features multi-part beveled 3D slate geometry, glowing accent wipe rails,
 * high-DPI procedural `CanvasTexture` typography (with deterministic headless
 * Node `DataTexture` fallback), analytical damped-spring entrance via
 * {@link springEvaluate}, and 100% pure-time bit-for-bit seek determinism.
 *
 * @module TitleCard3D
 */

import {
	BoxGeometry,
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

import { EASINGS, springEvaluate } from '../animation/MotionCurves.js';

/**
 * Supported broadcast title card visual styles.
 *
 * @constant
 * @type {Readonly<{ CHAPTER_CARD: string, LOWER_THIRD: string, STAT_CALLOUT: string, SPLIT_BANNER: string, END_SCREEN: string }>}
 */
const TITLE_CARD_STYLES = Object.freeze( {
	CHAPTER_CARD: 'CHAPTER_CARD',
	LOWER_THIRD: 'LOWER_THIRD',
	STAT_CALLOUT: 'STAT_CALLOUT',
	SPLIT_BANNER: 'SPLIT_BANNER',
	END_SCREEN: 'END_SCREEN'
} );

const EPS_SCALE = 1e-4;
const MICRO_FLOAT_FREQ = 2.2;
const MICRO_FLOAT_AMP = 0.015;

// Reusable module-scoped scratch colors — zero per-frame allocations
const _cAccent = /*@__PURE__*/ new Color();
const _cBg = /*@__PURE__*/ new Color();
const _cText = /*@__PURE__*/ new Color();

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
 * Normalizes a requested style identifier against {@link TITLE_CARD_STYLES}.
 *
 * @private
 * @param {string|undefined} style - Requested style key.
 * @return {string} Valid style constant from {@link TITLE_CARD_STYLES}.
 */
function _resolveStyle( style ) {

	if ( typeof style === 'string' && Object.prototype.hasOwnProperty.call( TITLE_CARD_STYLES, style ) ) {

		return TITLE_CARD_STYLES[ style ];

	}

	return TITLE_CARD_STYLES.CHAPTER_CARD;

}

/**
 * Builds a rounded-rectangle 2D `Shape` centered at `(0, 0)`.
 *
 * @private
 * @param {number} width - Card width.
 * @param {number} height - Card height.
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
 * @param {string} str - Input string.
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
 * Resolves style-specific entrance slide offsets for {@link TitleCard3D}.
 *
 * @private
 * @param {string} style - Validated style from {@link TITLE_CARD_STYLES}.
 * @return {{ x: number, y: number }} Initial entrance slide offset in world units.
 */
function _getStyleSlideOffset( style ) {

	switch ( style ) {

		case TITLE_CARD_STYLES.LOWER_THIRD:
			return { x: - 0.55, y: 0.0 };

		case TITLE_CARD_STYLES.STAT_CALLOUT:
			return { x: 0.0, y: - 0.32 };

		case TITLE_CARD_STYLES.SPLIT_BANNER:
			return { x: - 0.42, y: 0.08 };

		case TITLE_CARD_STYLES.END_SCREEN:
			return { x: 0.0, y: - 0.22 };

		case TITLE_CARD_STYLES.CHAPTER_CARD:
		default:
			return { x: - 0.32, y: - 0.16 };

	}

}

/**
 * Paints broadcast typography for a {@link TitleCard3D} onto a 2D canvas context.
 *
 * @private
 * @param {CanvasRenderingContext2D} ctx - 2D canvas rendering context.
 * @param {number} w - Canvas width in pixels.
 * @param {number} h - Canvas height in pixels.
 * @param {Object} spec - Typography & style specification.
 */
function _paintTitleCardCanvas( ctx, w, h, spec ) {

	const accentCss = '#' + _cAccent.set( spec.accentColor ).getHexString();
	const bgCss = '#' + _cBg.set( spec.backgroundColor ).getHexString();
	const textCss = '#' + _cText.set( spec.textColor ).getHexString();

	const bgR = Math.round( _cBg.r * 255 );
	const bgG = Math.round( _cBg.g * 255 );
	const bgB = Math.round( _cBg.b * 255 );
	const accR = Math.round( _cAccent.r * 255 );
	const accG = Math.round( _cAccent.g * 255 );
	const accB = Math.round( _cAccent.b * 255 );

	// Subtle dark studio gradient background
	const grad = ctx.createLinearGradient( 0, 0, w, h );
	grad.addColorStop( 0, bgCss );
	grad.addColorStop( 1, `rgb(${ Math.min( 255, bgR + 14 ) }, ${ Math.min( 255, bgG + 18 ) }, ${ Math.min( 255, bgB + 26 ) })` );
	ctx.fillStyle = grad;
	ctx.fillRect( 0, 0, w, h );

	// Subtle top glass sheen hairline
	ctx.fillStyle = `rgba(${ accR }, ${ accG }, ${ accB }, 0.16)`;
	ctx.fillRect( 0, 0, w, Math.max( 3, Math.round( h * 0.015 ) ) );

	const style = spec.style;
	const title = spec.title;
	const subtitle = spec.subtitle;
	const eyebrow = spec.eyebrow;
	const metric = spec.metric;

	ctx.textBaseline = 'middle';

	if ( style === TITLE_CARD_STYLES.LOWER_THIRD ) {

		// Broadcast chyron: bold left stripe + crisp name/role hierarchy
		ctx.fillStyle = accentCss;
		ctx.fillRect( 0, 0, Math.round( w * 0.022 ), h );

		const padX = Math.round( w * 0.065 );
		const maxW = w - padX * 1.5;
		ctx.textAlign = 'left';

		if ( eyebrow ) {

			ctx.fillStyle = accentCss;
			ctx.font = `700 ${ Math.round( h * 0.115 ) }px sans-serif`;
			ctx.fillText( eyebrow.toUpperCase(), padX, h * 0.22, maxW );

		}

		ctx.fillStyle = textCss;
		ctx.font = `800 ${ Math.round( h * 0.24 ) }px sans-serif`;
		ctx.fillText( title, padX, eyebrow ? h * 0.49 : h * 0.42, maxW );

		ctx.fillStyle = `rgba(${ accR }, ${ accG }, ${ accB }, 0.45)`;
		ctx.fillRect( padX, Math.round( h * 0.65 ), Math.round( w * 0.26 ), Math.max( 3, Math.round( h * 0.012 ) ) );

		if ( subtitle || metric ) {

			ctx.fillStyle = textCss;
			ctx.globalAlpha = 0.82;
			ctx.font = `500 ${ Math.round( h * 0.145 ) }px sans-serif`;
			ctx.fillText( subtitle || metric, padX, h * 0.80, maxW );
			ctx.globalAlpha = 1;

		}

	} else if ( style === TITLE_CARD_STYLES.STAT_CALLOUT ) {

		// KPI metric callout: hero number in accent color + clean caption
		ctx.fillStyle = accentCss;
		ctx.fillRect( 0, 0, w, Math.max( 6, Math.round( h * 0.032 ) ) );

		ctx.textAlign = 'center';
		const cx = w * 0.5;
		const maxW = w * 0.88;

		if ( eyebrow ) {

			ctx.fillStyle = textCss;
			ctx.globalAlpha = 0.72;
			ctx.font = `700 ${ Math.round( h * 0.11 ) }px sans-serif`;
			ctx.fillText( eyebrow.toUpperCase(), cx, h * 0.18, maxW );
			ctx.globalAlpha = 1;

		}

		const heroValue = metric || title;
		ctx.fillStyle = accentCss;
		ctx.font = `900 ${ Math.round( h * 0.34 ) }px sans-serif`;
		ctx.fillText( heroValue, cx, eyebrow ? h * 0.46 : h * 0.42, maxW );

		const caption = metric ? title : subtitle;

		if ( caption ) {

			ctx.fillStyle = textCss;
			ctx.font = `700 ${ Math.round( h * 0.15 ) }px sans-serif`;
			ctx.fillText( caption, cx, h * 0.72, maxW );

		}

		if ( metric && subtitle ) {

			ctx.fillStyle = textCss;
			ctx.globalAlpha = 0.75;
			ctx.font = `500 ${ Math.round( h * 0.115 ) }px sans-serif`;
			ctx.fillText( subtitle, cx, h * 0.87, maxW );
			ctx.globalAlpha = 1;

		}

	} else if ( style === TITLE_CARD_STYLES.SPLIT_BANNER ) {

		// Two-column split broadcast banner
		const splitX = Math.round( w * 0.32 );
		ctx.fillStyle = `rgba(${ accR }, ${ accG }, ${ accB }, 0.22)`;
		ctx.fillRect( 0, 0, splitX, h );

		ctx.fillStyle = accentCss;
		ctx.fillRect( splitX - 3, 0, 6, h );

		// Left zone: metric or eyebrow badge
		ctx.textAlign = 'center';
		const leftLabel = metric || eyebrow || 'LIVE';
		ctx.fillStyle = accentCss;
		ctx.font = `900 ${ Math.round( h * 0.26 ) }px sans-serif`;
		ctx.fillText( leftLabel, splitX * 0.5, subtitle && metric && eyebrow ? h * 0.44 : h * 0.5, splitX * 0.84 );

		if ( metric && eyebrow ) {

			ctx.fillStyle = textCss;
			ctx.globalAlpha = 0.8;
			ctx.font = `700 ${ Math.round( h * 0.11 ) }px sans-serif`;
			ctx.fillText( eyebrow.toUpperCase(), splitX * 0.5, h * 0.72, splitX * 0.84 );
			ctx.globalAlpha = 1;

		}

		// Right zone: title & subtitle
		const rightPad = splitX + Math.round( w * 0.045 );
		const rightMaxW = w - rightPad - Math.round( w * 0.04 );
		ctx.textAlign = 'left';
		ctx.fillStyle = textCss;
		ctx.font = `800 ${ Math.round( h * 0.23 ) }px sans-serif`;
		ctx.fillText( title, rightPad, subtitle ? h * 0.40 : h * 0.50, rightMaxW );

		if ( subtitle ) {

			ctx.fillStyle = textCss;
			ctx.globalAlpha = 0.78;
			ctx.font = `500 ${ Math.round( h * 0.145 ) }px sans-serif`;
			ctx.fillText( subtitle, rightPad, h * 0.67, rightMaxW );
			ctx.globalAlpha = 1;

		}

	} else if ( style === TITLE_CARD_STYLES.END_SCREEN ) {

		// Symmetrical cinema outro / end-card
		const barH = Math.max( 5, Math.round( h * 0.025 ) );
		ctx.fillStyle = accentCss;
		ctx.fillRect( Math.round( w * 0.12 ), 0, Math.round( w * 0.76 ), barH );
		ctx.fillRect( Math.round( w * 0.12 ), h - barH, Math.round( w * 0.76 ), barH );

		ctx.textAlign = 'center';
		const cx = w * 0.5;
		const maxW = w * 0.86;

		if ( eyebrow ) {

			ctx.fillStyle = accentCss;
			ctx.font = `700 ${ Math.round( h * 0.115 ) }px sans-serif`;
			ctx.fillText( eyebrow.toUpperCase(), cx, h * 0.21, maxW );

		}

		ctx.fillStyle = textCss;
		ctx.font = `800 ${ Math.round( h * 0.26 ) }px sans-serif`;
		ctx.fillText( title, cx, eyebrow ? h * 0.47 : h * 0.43, maxW );

		if ( subtitle ) {

			ctx.fillStyle = textCss;
			ctx.globalAlpha = 0.82;
			ctx.font = `500 ${ Math.round( h * 0.145 ) }px sans-serif`;
			ctx.fillText( subtitle, cx, metric ? h * 0.69 : h * 0.73, maxW );
			ctx.globalAlpha = 1;

		}

		if ( metric ) {

			ctx.fillStyle = accentCss;
			ctx.font = `700 ${ Math.round( h * 0.12 ) }px sans-serif`;
			ctx.fillText( metric, cx, h * 0.85, maxW );

		}

	} else {

		// CHAPTER_CARD (default): sleek left-aligned cinema slate
		ctx.fillStyle = accentCss;
		ctx.fillRect( 0, 0, Math.round( w * 0.024 ), h );

		const padX = Math.round( w * 0.075 );
		const hasMetric = metric.length > 0;
		const maxW = hasMetric ? w * 0.64 : w - padX * 1.4;
		ctx.textAlign = 'left';

		if ( eyebrow ) {

			ctx.fillStyle = accentCss;
			ctx.font = `700 ${ Math.round( h * 0.115 ) }px sans-serif`;
			ctx.fillText( eyebrow.toUpperCase(), padX, h * 0.24, maxW );

		}

		ctx.fillStyle = textCss;
		ctx.font = `800 ${ Math.round( h * 0.255 ) }px sans-serif`;
		ctx.fillText( title, padX, subtitle ? ( eyebrow ? h * 0.51 : h * 0.41 ) : h * 0.54, maxW );

		if ( subtitle ) {

			ctx.fillStyle = textCss;
			ctx.globalAlpha = 0.78;
			ctx.font = `500 ${ Math.round( h * 0.145 ) }px sans-serif`;
			ctx.fillText( subtitle, padX, eyebrow ? h * 0.77 : h * 0.69, maxW );
			ctx.globalAlpha = 1;

		}

		if ( hasMetric ) {

			ctx.textAlign = 'right';
			ctx.fillStyle = accentCss;
			ctx.font = `800 ${ Math.round( h * 0.22 ) }px sans-serif`;
			ctx.fillText( metric, w - Math.round( w * 0.055 ), h * 0.50, w * 0.26 );

		}

	}

}

/**
 * Writes deterministic procedural RGBA pixels into `data` for headless Node environments
 * where DOM `Canvas` and `OffscreenCanvas` are unavailable.
 *
 * @private
 * @param {Uint8Array} data - Target RGBA pixel buffer (`w * h * 4`).
 * @param {number} w - Texture width in pixels.
 * @param {number} h - Texture height in pixels.
 * @param {Object} spec - Typography & style specification.
 */
function _paintTitleCardFallbackPixels( data, w, h, spec ) {

	_cAccent.set( spec.accentColor );
	_cBg.set( spec.backgroundColor );
	_cText.set( spec.textColor );

	const bgR = Math.round( _cBg.r * 255 );
	const bgG = Math.round( _cBg.g * 255 );
	const bgB = Math.round( _cBg.b * 255 );
	const accR = Math.round( _cAccent.r * 255 );
	const accG = Math.round( _cAccent.g * 255 );
	const accB = Math.round( _cAccent.b * 255 );
	const txtR = Math.round( _cText.r * 255 );
	const txtG = Math.round( _cText.g * 255 );
	const txtB = Math.round( _cText.b * 255 );

	const style = spec.style;
	const hTitle = _hashString( spec.title );
	const hSub = _hashString( spec.subtitle );
	const hEye = _hashString( spec.eyebrow );
	const hMet = _hashString( spec.metric );

	const titleSpan = spec.title.length > 0 ? Math.min( w - 12, 8 + spec.title.length * 3 ) : 0;
	const subSpan = spec.subtitle.length > 0 ? Math.min( w - 14, 6 + spec.subtitle.length * 2 ) : 0;
	const eyeSpan = spec.eyebrow.length > 0 ? Math.min( w - 16, 4 + spec.eyebrow.length * 2 ) : 0;
	const metSpan = spec.metric.length > 0 ? Math.min( 28, 4 + spec.metric.length * 3 ) : 0;

	const splitX = Math.floor( w * 0.32 );

	for ( let y = 0; y < h; y ++ ) {

		// DataTexture y=0 is bottom; normalize top-down coordinate vTop in [0, 1]
		const vTop = 1 - y / Math.max( 1, h - 1 );

		for ( let x = 0; x < w; x ++ ) {

			const idx = ( y * w + x ) * 4;
			const grad = 0.88 + 0.12 * ( y / Math.max( 1, h - 1 ) );

			let r = Math.min( 255, Math.round( bgR * grad ) );
			let g = Math.min( 255, Math.round( bgG * grad ) );
			let b = Math.min( 255, Math.round( bgB * grad ) );

			// Style-specific structural accents
			if ( style === TITLE_CARD_STYLES.SPLIT_BANNER && x < splitX ) {

				r = Math.min( 255, Math.round( bgR * 0.75 + accR * 0.25 ) );
				g = Math.min( 255, Math.round( bgG * 0.75 + accG * 0.25 ) );
				b = Math.min( 255, Math.round( bgB * 0.75 + accB * 0.25 ) );

			}

			const isBorderAccent = (
				( style === TITLE_CARD_STYLES.CHAPTER_CARD && ( x < 3 || y === h - 1 ) )
				|| ( style === TITLE_CARD_STYLES.LOWER_THIRD && ( x < 4 || y <= 1 ) )
				|| ( style === TITLE_CARD_STYLES.STAT_CALLOUT && ( y >= h - 3 ) )
				|| ( style === TITLE_CARD_STYLES.SPLIT_BANNER && Math.abs( x - splitX ) <= 1 )
				|| ( style === TITLE_CARD_STYLES.END_SCREEN && ( y <= 1 || y >= h - 2 ) )
			);

			if ( isBorderAccent ) {

				r = accR;
				g = accG;
				b = accB;

			} else {

				// Deterministic procedural typography bands encoding content strings
				const startX = style === TITLE_CARD_STYLES.SPLIT_BANNER ? splitX + 5 : 8;
				const inEyebrowBand = eyeSpan > 0 && vTop >= 0.16 && vTop <= 0.25 && x >= startX && x < startX + eyeSpan;
				const inTitleBand = titleSpan > 0 && vTop >= 0.38 && vTop <= 0.56 && x >= startX && x < startX + titleSpan;
				const inSubBand = subSpan > 0 && vTop >= 0.68 && vTop <= 0.78 && x >= startX && x < startX + subSpan;
				const inMetricBand = metSpan > 0 && vTop >= 0.38 && vTop <= 0.56 && (
					style === TITLE_CARD_STYLES.SPLIT_BANNER
						? ( x >= 4 && x < Math.min( splitX - 3, 4 + metSpan ) )
						: ( x >= w - 5 - metSpan && x < w - 5 )
				);

				if ( inTitleBand && ( ( ( hTitle >>> ( ( x + y ) & 15 ) ) & 3 ) !== 0 ) ) {

					r = style === TITLE_CARD_STYLES.STAT_CALLOUT && metSpan === 0 ? accR : txtR;
					g = style === TITLE_CARD_STYLES.STAT_CALLOUT && metSpan === 0 ? accG : txtG;
					b = style === TITLE_CARD_STYLES.STAT_CALLOUT && metSpan === 0 ? accB : txtB;

				} else if ( inEyebrowBand && ( ( ( hEye >>> ( x & 15 ) ) & 3 ) !== 0 ) ) {

					r = accR;
					g = accG;
					b = accB;

				} else if ( inSubBand && ( ( ( hSub >>> ( x & 15 ) ) & 3 ) !== 0 ) ) {

					r = Math.round( bgR * 0.25 + txtR * 0.75 );
					g = Math.round( bgG * 0.25 + txtG * 0.75 );
					b = Math.round( bgB * 0.25 + txtB * 0.75 );

				} else if ( inMetricBand && ( ( ( hMet >>> ( ( x + y ) & 15 ) ) & 3 ) !== 0 ) ) {

					r = accR;
					g = accG;
					b = accB;

				}

			}

			data[ idx ] = r;
			data[ idx + 1 ] = g;
			data[ idx + 2 ] = b;
			data[ idx + 3 ] = 255;

		}

	}

}

/**
 * Creates a high-DPI `CanvasTexture` for {@link TitleCard3D}, or falls back cleanly
 * to a deterministic RGBA `DataTexture` in headless Node environments.
 *
 * @private
 * @param {Object} spec - Card dimensions, colors, style, and copy fields.
 * @return {{ texture: (CanvasTexture|DataTexture), canvas: ?Object, ctx: ?Object, fallbackData: ?Uint8Array, texWidth: number, texHeight: number }} Texture descriptor.
 */
function _createTitleCardTexture( spec ) {

	const aspect = spec.width > 1e-4 ? spec.height / spec.width : 0.36;
	const canvasW = 1024;
	const canvasH = _clamp( Math.round( canvasW * aspect ), 256, 1024 );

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

			_paintTitleCardCanvas( ctx, canvasW, canvasH, spec );
			const texture = new CanvasTexture( canvas );
			texture.colorSpace = SRGBColorSpace;
			texture.needsUpdate = true;
			return {
				texture,
				canvas,
				ctx,
				fallbackData: null,
				texWidth: canvasW,
				texHeight: canvasH
			};

		}

	}

	// Headless Node deterministic RGBA DataTexture fallback
	const fw = 96;
	const fh = _clamp( Math.round( fw * aspect ), 24, 96 );
	const fallbackData = new Uint8Array( fw * fh * 4 );
	_paintTitleCardFallbackPixels( fallbackData, fw, fh, spec );

	const texture = new DataTexture( fallbackData, fw, fh, RGBAFormat, UnsignedByteType );
	texture.colorSpace = SRGBColorSpace;
	texture.minFilter = LinearFilter;
	texture.magFilter = LinearFilter;
	texture.needsUpdate = true;

	return {
		texture,
		canvas: null,
		ctx: null,
		fallbackData,
		texWidth: fw,
		texHeight: fh
	};

}

/**
 * Broadcast-grade animated 3D Title Card assembly extending `Group`.
 *
 * Supports 5 broadcast styles (`CHAPTER_CARD`, `LOWER_THIRD`, `STAT_CALLOUT`,
 * `SPLIT_BANNER`, `END_SCREEN`) with beveled 3D slate backing, glowing accent wipe
 * rails, high-DPI procedural typography (with deterministic headless Node fallback),
 * analytical damped-spring entrance, steady micro-float hold, and cubic-in exit.
 *
 * @augments Group
 */
class TitleCard3D extends Group {

	/**
	 * Constructs a new `TitleCard3D`.
	 *
	 * @param {Object} [options={}] - Broadcast title card configuration.
	 * @param {string} [options.style='CHAPTER_CARD'] - Card layout style from {@link TITLE_CARD_STYLES}.
	 * @param {string} [options.title='CHAPTER 01'] - Primary headline copy.
	 * @param {string} [options.subtitle=''] - Secondary subtitle or role copy.
	 * @param {string} [options.eyebrow=''] - Uppercase eyebrow tag above headline.
	 * @param {string} [options.metric=''] - Highlighted KPI metric or badge copy.
	 * @param {number} [options.width=3.2] - Backing slate width in world units.
	 * @param {number} [options.height=1.15] - Backing slate height in world units.
	 * @param {number} [options.depth=0.08] - Backing slate extrusion depth in world units.
	 * @param {Color|number|string} [options.accentColor=0x38bdf8] - Accent rail and highlight color.
	 * @param {Color|number|string} [options.backgroundColor=0x0f172a] - Slate backing color.
	 * @param {Color|number|string} [options.textColor=0xf8fafc] - Primary typography color.
	 * @param {number} [options.inDuration=0.65] - Spring entrance duration in seconds.
	 * @param {number} [options.holdDuration=2.4] - Steady hold duration in seconds.
	 * @param {number} [options.outDuration=0.45] - Cubic-in exit duration in seconds.
	 * @param {number} [options.startTime=0.0] - Timeline start time in seconds.
	 * @param {number} [options.stiffness=220] - Analytical entrance spring stiffness `k`.
	 * @param {number} [options.damping=19] - Analytical entrance spring damping `c`.
	 * @param {boolean} [options.castShadow=true] - Shadow casting flag.
	 * @param {boolean} [options.receiveShadow=true] - Shadow receiving flag.
	 */
	constructor( options = {} ) {

		super();

		this.isTitleCard3D = true;
		this.type = 'TitleCard3D';

		this.style = _resolveStyle( options.style );
		this.title = options.title !== undefined ? String( options.title ) : 'CHAPTER 01';
		this.subtitle = options.subtitle !== undefined ? String( options.subtitle ) : '';
		this.eyebrow = options.eyebrow !== undefined ? String( options.eyebrow ) : '';
		this.metric = options.metric !== undefined ? String( options.metric ) : '';

		this.width = Math.max( 0.2, options.width !== undefined ? options.width : 3.2 );
		this.height = Math.max( 0.15, options.height !== undefined ? options.height : 1.15 );
		this.depth = Math.max( 0.01, options.depth !== undefined ? options.depth : 0.08 );

		this.accentColor = options.accentColor !== undefined ? options.accentColor : 0x38bdf8;
		this.backgroundColor = options.backgroundColor !== undefined ? options.backgroundColor : 0x0f172a;
		this.textColor = options.textColor !== undefined ? options.textColor : 0xf8fafc;

		this.inDuration = Math.max( 0, options.inDuration !== undefined ? options.inDuration : 0.65 );
		this.holdDuration = Math.max( 0, options.holdDuration !== undefined ? options.holdDuration : 2.4 );
		this.outDuration = Math.max( 0, options.outDuration !== undefined ? options.outDuration : 0.45 );
		this.startTime = options.startTime !== undefined ? options.startTime : 0.0;
		this.stiffness = Math.max( 0, options.stiffness !== undefined ? options.stiffness : 220 );
		this.damping = Math.max( 0, options.damping !== undefined ? options.damping : 19 );

		this._plateBaseOpacity = 0.94;
		this._slideOffset = _getStyleSlideOffset( this.style );
		this._springOpts = {
			from: 0,
			to: 1,
			stiffness: this.stiffness,
			damping: this.damping,
			mass: 1,
			initialVelocity: 0
		};

		const castShadow = options.castShadow !== undefined ? Boolean( options.castShadow ) : true;
		const receiveShadow = options.receiveShadow !== undefined ? Boolean( options.receiveShadow ) : true;

		// Inner animated container so user-configured TitleCard3D.position is never overwritten
		this.cardGroup = new Group();
		this.add( this.cardGroup );

		// 1. Multi-part beveled 3D broadcast glass/slate backing plate
		const bevelThickness = Math.min( 0.018, this.depth * 0.35 );
		const cornerRadius = Math.min( 0.09, Math.min( this.width, this.height ) * 0.14 );
		const plateShape = _createRoundedRectShape( this.width, this.height, cornerRadius );

		this._plateGeometry = new ExtrudeGeometry( plateShape, {
			depth: this.depth,
			bevelEnabled: true,
			bevelThickness,
			bevelSize: bevelThickness,
			bevelSegments: 2,
			curveSegments: 8
		} );
		this._plateGeometry.translate( 0, 0, - this.depth * 0.5 );

		this.plateMaterial = new MeshStandardMaterial( {
			color: this.backgroundColor,
			roughness: 0.22,
			metalness: 0.18,
			transparent: true,
			opacity: this._plateBaseOpacity
		} );

		this.plateMesh = new Mesh( this._plateGeometry, this.plateMaterial );
		this.plateMesh.castShadow = castShadow;
		this.plateMesh.receiveShadow = receiveShadow;
		this.cardGroup.add( this.plateMesh );

		// 2. Glowing accent rails tailored to the selected broadcast style
		this.accentMaterial = new MeshStandardMaterial( {
			color: this.accentColor,
			emissive: this.accentColor,
			emissiveIntensity: 0.85,
			roughness: 0.2,
			metalness: 0.12,
			transparent: true,
			opacity: 1
		} );

		this._primaryRailGeometry = null;
		this._secondaryRailGeometry = null;
		this.accentRailMesh = null;
		this.secondaryRailMesh = null;
		this._primaryWipeAxis = 'y';
		this._secondaryWipeAxis = 'x';

		this._buildAccentRails( bevelThickness, castShadow );

		// 3. High-DPI procedural typography face plane (CanvasTexture or headless DataTexture)
		const texSpec = this._buildTextureSpec();
		const builtTex = _createTitleCardTexture( texSpec );
		this.faceTexture = builtTex.texture;
		this._canvas = builtTex.canvas;
		this._ctx = builtTex.ctx;
		this._fallbackData = builtTex.fallbackData;
		this._texWidth = builtTex.texWidth;
		this._texHeight = builtTex.texHeight;

		const inset = Math.min( 0.05, Math.min( this.width, this.height ) * 0.05 );
		this._faceGeometry = new PlaneGeometry(
			Math.max( 0.05, this.width - inset ),
			Math.max( 0.05, this.height - inset )
		);

		this.faceMaterial = new MeshStandardMaterial( {
			map: this.faceTexture,
			emissive: 0xffffff,
			emissiveMap: this.faceTexture,
			emissiveIntensity: 0.28,
			roughness: 0.3,
			metalness: 0.05,
			transparent: true,
			opacity: 1
		} );

		this.faceMesh = new Mesh( this._faceGeometry, this.faceMaterial );
		this.faceMesh.position.set( 0, 0, this.depth * 0.5 + bevelThickness + 0.003 );
		this.cardGroup.add( this.faceMesh );

		this._disposed = false;

	}

	/**
	 * Builds a snapshot of current content and palette parameters for texture painting.
	 *
	 * @private
	 * @return {Object} Paint specification object.
	 */
	_buildTextureSpec() {

		return {
			style: this.style,
			title: this.title,
			subtitle: this.subtitle,
			eyebrow: this.eyebrow,
			metric: this.metric,
			width: this.width,
			height: this.height,
			accentColor: this.accentColor,
			backgroundColor: this.backgroundColor,
			textColor: this.textColor
		};

	}

	/**
	 * Constructs style-specific glowing 3D accent rails with wipe pivot alignment.
	 *
	 * @private
	 * @param {number} bevelThickness - Backing slate bevel depth.
	 * @param {boolean} castShadow - Shadow casting flag.
	 */
	_buildAccentRails( bevelThickness, castShadow ) {

		const w = this.width;
		const h = this.height;
		const railDepth = this.depth + bevelThickness * 2.2;
		const frontZ = this.depth * 0.5 + bevelThickness + 0.006;
		const thickBar = Math.max( 0.032, Math.min( w, h ) * 0.045 );
		const thinBar = Math.max( 0.014, thickBar * 0.42 );

		if ( this.style === TITLE_CARD_STYLES.STAT_CALLOUT ) {

			// Centered top glowing bar + subtle bottom rail (wipe symmetrically on X)
			this._primaryRailGeometry = new BoxGeometry( w, thickBar, railDepth );
			this.accentRailMesh = new Mesh( this._primaryRailGeometry, this.accentMaterial );
			this.accentRailMesh.position.set( 0, h * 0.5 + thickBar * 0.35, 0 );
			this._primaryWipeAxis = 'x';

			this._secondaryRailGeometry = new BoxGeometry( w * 0.72, thinBar, thinBar );
			this.secondaryRailMesh = new Mesh( this._secondaryRailGeometry, this.accentMaterial );
			this.secondaryRailMesh.position.set( 0, - h * 0.5 - thinBar * 0.3, frontZ * 0.35 );
			this._secondaryWipeAxis = 'x';

		} else if ( this.style === TITLE_CARD_STYLES.SPLIT_BANNER ) {

			// Glowing vertical split divider + top hairline wipe bar
			const splitX = - w * 0.5 + w * 0.32;
			this._primaryRailGeometry = new BoxGeometry( thickBar * 0.85, h, thinBar * 1.4 );
			this._primaryRailGeometry.translate( 0, h * 0.5, 0 );
			this.accentRailMesh = new Mesh( this._primaryRailGeometry, this.accentMaterial );
			this.accentRailMesh.position.set( splitX, - h * 0.5, frontZ );
			this._primaryWipeAxis = 'y';

			this._secondaryRailGeometry = new BoxGeometry( w, thinBar, railDepth * 0.75 );
			this._secondaryRailGeometry.translate( w * 0.5, 0, 0 );
			this.secondaryRailMesh = new Mesh( this._secondaryRailGeometry, this.accentMaterial );
			this.secondaryRailMesh.position.set( - w * 0.5, h * 0.5 + thinBar * 0.4, 0 );
			this._secondaryWipeAxis = 'x';

		} else if ( this.style === TITLE_CARD_STYLES.END_SCREEN ) {

			// Symmetrical cinema top & bottom glowing rails
			this._primaryRailGeometry = new BoxGeometry( w * 0.86, thickBar * 0.75, railDepth );
			this.accentRailMesh = new Mesh( this._primaryRailGeometry, this.accentMaterial );
			this.accentRailMesh.position.set( 0, h * 0.5 + thickBar * 0.35, 0 );
			this._primaryWipeAxis = 'x';

			this._secondaryRailGeometry = new BoxGeometry( w * 0.86, thickBar * 0.75, railDepth );
			this.secondaryRailMesh = new Mesh( this._secondaryRailGeometry, this.accentMaterial );
			this.secondaryRailMesh.position.set( 0, - h * 0.5 - thickBar * 0.35, 0 );
			this._secondaryWipeAxis = 'x';

		} else if ( this.style === TITLE_CARD_STYLES.LOWER_THIRD ) {

			// Bold left anchor pillar + bottom broadcast chyron wipe rail
			this._primaryRailGeometry = new BoxGeometry( thickBar * 1.15, h, railDepth );
			this._primaryRailGeometry.translate( 0, h * 0.5, 0 );
			this.accentRailMesh = new Mesh( this._primaryRailGeometry, this.accentMaterial );
			this.accentRailMesh.position.set( - w * 0.5 - thickBar * 0.4, - h * 0.5, 0 );
			this._primaryWipeAxis = 'y';

			this._secondaryRailGeometry = new BoxGeometry( w, thinBar * 1.2, railDepth * 0.85 );
			this._secondaryRailGeometry.translate( w * 0.5, 0, 0 );
			this.secondaryRailMesh = new Mesh( this._secondaryRailGeometry, this.accentMaterial );
			this.secondaryRailMesh.position.set( - w * 0.5, - h * 0.5 - thinBar * 0.5, 0 );
			this._secondaryWipeAxis = 'x';

		} else {

			// CHAPTER_CARD: glowing left vertical rail + top hairline wipe bar
			this._primaryRailGeometry = new BoxGeometry( thickBar, h, railDepth );
			this._primaryRailGeometry.translate( 0, h * 0.5, 0 );
			this.accentRailMesh = new Mesh( this._primaryRailGeometry, this.accentMaterial );
			this.accentRailMesh.position.set( - w * 0.5 - thickBar * 0.35, - h * 0.5, 0 );
			this._primaryWipeAxis = 'y';

			this._secondaryRailGeometry = new BoxGeometry( w, thinBar, railDepth * 0.8 );
			this._secondaryRailGeometry.translate( w * 0.5, 0, 0 );
			this.secondaryRailMesh = new Mesh( this._secondaryRailGeometry, this.accentMaterial );
			this.secondaryRailMesh.position.set( - w * 0.5, h * 0.5 + thinBar * 0.4, 0 );
			this._secondaryWipeAxis = 'x';

		}

		this.accentRailMesh.castShadow = castShadow;
		this.cardGroup.add( this.accentRailMesh );

		this.secondaryRailMesh.castShadow = castShadow;
		this.cardGroup.add( this.secondaryRailMesh );

	}

	/**
	 * Updates one or more typography fields (`title`, `subtitle`, `eyebrow`, `metric`)
	 * and repaints the procedural face texture cleanly in-place.
	 *
	 * @param {Object} [content={}] - Updated text fields.
	 * @param {string} [content.title] - Updated primary headline.
	 * @param {string} [content.subtitle] - Updated secondary subtitle.
	 * @param {string} [content.eyebrow] - Updated eyebrow tag.
	 * @param {string} [content.metric] - Updated KPI metric or badge.
	 * @return {TitleCard3D} A reference to this instance.
	 */
	setContent( content = {} ) {

		if ( content && typeof content === 'object' ) {

			if ( content.title !== undefined ) this.title = String( content.title );
			if ( content.subtitle !== undefined ) this.subtitle = String( content.subtitle );
			if ( content.eyebrow !== undefined ) this.eyebrow = String( content.eyebrow );
			if ( content.metric !== undefined ) this.metric = String( content.metric );

		}

		if ( this._disposed || ! this.faceTexture ) return this;

		const spec = this._buildTextureSpec();

		if ( this._ctx ) {

			_paintTitleCardCanvas( this._ctx, this._texWidth, this._texHeight, spec );
			this.faceTexture.needsUpdate = true;

		} else if ( this._fallbackData ) {

			_paintTitleCardFallbackPixels( this._fallbackData, this._texWidth, this._texHeight, spec );
			this.faceTexture.needsUpdate = true;

		}

		return this;

	}

	/**
	 * Applies accent rail wipe scales along their configured axes.
	 *
	 * @private
	 * @param {number} wipe - Normalized wipe factor in `[0, 1]`.
	 */
	_applyRailWipe( wipe ) {

		const s = Math.max( EPS_SCALE, _clamp( wipe, 0, 1 ) );

		if ( this.accentRailMesh ) {

			if ( this._primaryWipeAxis === 'x' ) {

				this.accentRailMesh.scale.set( s, 1, 1 );

			} else {

				this.accentRailMesh.scale.set( 1, s, 1 );

			}

		}

		if ( this.secondaryRailMesh ) {

			if ( this._secondaryWipeAxis === 'x' ) {

				this.secondaryRailMesh.scale.set( s, 1, 1 );

			} else {

				this.secondaryRailMesh.scale.set( 1, s, 1 );

			}

		}

	}

	/**
	 * Pure-time deterministically evaluates the broadcast card lifecycle at `time` seconds:
	 * - `'before'` (`time < startTime`): hidden (`visible = false`), scale near zero
	 * - `'in'`: analytical {@link springEvaluate} overshoot scale + slide + accent rail wipe (`0..1`)
	 * - `'hold'`: rock-steady scale `1.0` with subtle sinusoidal micro-float
	 * - `'out'`: smooth {@link EASINGS.cubicIn} fade, shrink, and glide out
	 * - `'after'`: hidden (`visible = false`), scale near zero
	 *
	 * Zero internal per-frame allocations; pass an optional `target` object for zero-GC return reuse.
	 *
	 * @param {number} time - Timeline timestamp in seconds.
	 * @param {?Object} [target=null] - Optional reusable return object `{ phase, visibility, reveal }`.
	 * @return {{ phase: string, visibility: number, reveal: number }} Evaluated lifecycle state.
	 */
	evaluate( time, target = null ) {

		const t = Number.isFinite( time ) ? time : 0;
		const inStart = this.startTime;
		const holdStart = inStart + this.inDuration;
		const outStart = holdStart + this.holdDuration;
		const endTime = outStart + this.outDuration;

		let phase = 'before';
		let visibility = 0;
		let reveal = 0;

		if ( t < inStart ) {

			phase = 'before';
			visibility = 0;
			reveal = 0;

			this.visible = false;
			this.scale.setScalar( EPS_SCALE );
			this.cardGroup.position.set( this._slideOffset.x, this._slideOffset.y, 0 );
			this._applyRailWipe( 0 );

		} else if ( this.inDuration > 0 && t < holdStart ) {

			phase = 'in';
			const elapsed = t - inStart;
			const inProgress = _clamp( elapsed / this.inDuration, 0, 1 );

			this._springOpts.stiffness = this.stiffness;
			this._springOpts.damping = this.damping;
			const springVal = springEvaluate( elapsed, this._springOpts );

			const scaleVal = Math.max( EPS_SCALE, springVal );
			const slideRem = 1 - springVal;
			const wipe = EASINGS.cubicOut( inProgress );

			visibility = _clamp( springVal, 0, 1 );
			reveal = wipe;

			this.visible = true;
			this.scale.set( scaleVal, scaleVal, scaleVal );
			this.cardGroup.position.set(
				this._slideOffset.x * slideRem,
				this._slideOffset.y * slideRem,
				0
			);
			this._applyRailWipe( wipe );

		} else if ( t < outStart ) {

			phase = 'hold';
			const holdElapsed = t - holdStart;
			const microFloatY = Math.sin( holdElapsed * MICRO_FLOAT_FREQ ) * MICRO_FLOAT_AMP;

			visibility = 1;
			reveal = 1;

			this.visible = true;
			this.scale.set( 1, 1, 1 );
			this.cardGroup.position.set( 0, microFloatY, 0 );
			this._applyRailWipe( 1 );

		} else if ( this.outDuration > 0 && t < endTime ) {

			phase = 'out';
			const outProgress = _clamp( ( t - outStart ) / this.outDuration, 0, 1 );
			const easedOut = EASINGS.cubicIn( outProgress );
			const rem = 1 - easedOut;

			visibility = rem;
			reveal = rem;

			const scaleVal = Math.max( EPS_SCALE, rem );
			const endFloatY = Number.isFinite( this.holdDuration )
				? Math.sin( this.holdDuration * MICRO_FLOAT_FREQ ) * MICRO_FLOAT_AMP
				: 0;

			this.visible = true;
			this.scale.set( scaleVal, scaleVal, scaleVal );
			this.cardGroup.position.set(
				- this._slideOffset.x * 0.4 * easedOut,
				endFloatY * rem - 0.12 * easedOut,
				0
			);
			this._applyRailWipe( rem );

		} else {

			phase = 'after';
			visibility = 0;
			reveal = 0;

			this.visible = false;
			this.scale.setScalar( EPS_SCALE );
			this.cardGroup.position.set( 0, 0, 0 );
			this._applyRailWipe( 0 );

		}

		if ( this.plateMaterial ) this.plateMaterial.opacity = this._plateBaseOpacity * visibility;
		if ( this.accentMaterial ) this.accentMaterial.opacity = visibility;
		if ( this.faceMaterial ) this.faceMaterial.opacity = visibility;

		if ( target !== null ) {

			target.phase = phase;
			target.visibility = visibility;
			target.reveal = reveal;
			return target;

		}

		return { phase, visibility, reveal };

	}

	/**
	 * Disposes all internally owned geometries, materials, and procedural textures.
	 */
	dispose() {

		if ( this._disposed ) return;
		this._disposed = true;

		if ( this._plateGeometry ) {

			this._plateGeometry.dispose();
			this._plateGeometry = null;

		}

		if ( this._primaryRailGeometry ) {

			this._primaryRailGeometry.dispose();
			this._primaryRailGeometry = null;

		}

		if ( this._secondaryRailGeometry ) {

			this._secondaryRailGeometry.dispose();
			this._secondaryRailGeometry = null;

		}

		if ( this._faceGeometry ) {

			this._faceGeometry.dispose();
			this._faceGeometry = null;

		}

		if ( this.plateMaterial ) {

			this.plateMaterial.dispose();
			this.plateMaterial = null;

		}

		if ( this.accentMaterial ) {

			this.accentMaterial.dispose();
			this.accentMaterial = null;

		}

		if ( this.faceMaterial ) {

			this.faceMaterial.dispose();
			this.faceMaterial = null;

		}

		if ( this.faceTexture ) {

			this.faceTexture.dispose();
			this.faceTexture = null;

		}

		this._canvas = null;
		this._ctx = null;
		this._fallbackData = null;

	}

}

export {
	TITLE_CARD_STYLES,
	TitleCard3D
};
