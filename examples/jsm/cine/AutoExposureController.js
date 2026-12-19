/**
 * Deterministic offline cinema auto-exposure / iris metering controller for Rusty3JS
 * animation renders.
 *
 * Provides pure-CPU frame luminance metering across sRGB 8-bit and linear HDR float RGBA
 * buffers, asymmetric eye/iris adaptation speeds, highlight-clip protection, instant
 * adaptation on hard shot cuts, and deterministic single-pass or bidirectional offline
 * timeline evaluation with zero temporal jitter under arbitrary seeking.
 *
 * @module AutoExposureController
 */

/**
 * Supported spatial and highlight-weighted metering modes for {@link computeFrameLuminance}.
 *
 * @constant
 * @type {{ AVERAGE: string, CENTER_WEIGHTED: string, SPOT: string, HIGHLIGHT_PROTECT: string }}
 */
const METERING_MODES = Object.freeze( {
	AVERAGE: 'AVERAGE',
	CENTER_WEIGHTED: 'CENTER_WEIGHTED',
	SPOT: 'SPOT',
	HIGHLIGHT_PROTECT: 'HIGHLIGHT_PROTECT'
} );

const MIN_LUMA = 1e-5;
const REC709_R = 0.2126;
const REC709_G = 0.7152;
const REC709_B = 0.0722;
const CENTER_SIGMA_SQ_2 = 2 * 0.28 * 0.28;
const EV100_K_SCALE = 100 / 12.5; // Lagarde / Frostbite (2014) ISO 100 meter constant (S / K = 8)

let _srgbToLinearLUT = null;

/**
 * Clamps a numeric value to `[ min, max ]`.
 *
 * @private
 * @param {number} value - Input number.
 * @param {number} min - Lower bound.
 * @param {number} max - Upper bound.
 * @return {number} Clamped number.
 */
function _clamp( value, min, max ) {

	return value < min ? min : ( value > max ? max : value );

}

/**
 * Lazily builds and returns a 256-entry IEC 61966-2-1 sRGB-to-linear lookup table
 * for allocation-free 8-bit pixel metering.
 *
 * @private
 * @return {Float32Array} 256-entry linear luminance LUT.
 */
function _getSRGBToLinearLUT() {

	if ( _srgbToLinearLUT === null ) {

		_srgbToLinearLUT = new Float32Array( 256 );

		for ( let i = 0; i < 256; i ++ ) {

			const c = i / 255;
			_srgbToLinearLUT[ i ] = c <= 0.04045
				? c / 12.92
				: Math.pow( ( c + 0.055 ) / 1.055, 2.4 );

		}

	}

	return _srgbToLinearLUT;

}

/**
 * Converts a single normalized sRGB channel value to linear light.
 *
 * @private
 * @param {number} c - Non-negative sRGB channel value.
 * @return {number} Linear channel value.
 */
function _srgbFloatToLinear( c ) {

	if ( c <= 0 ) return 0;

	return c <= 0.04045
		? c / 12.92
		: Math.pow( ( c + 0.055 ) / 1.055, 2.4 );

}

/**
 * Computes Rec.709 linear luminance for pixel index `idx` inside an RGBA buffer.
 *
 * @private
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgbaBuffer - RGBA pixel buffer.
 * @param {number} idx - Starting channel offset (`(y * width + x) * 4`).
 * @param {boolean} isFloat - Whether the buffer holds floating-point values in `[0, ∞)` rather than 8-bit `[0, 255]`.
 * @param {boolean} isLinear - Whether the buffer is already linear light.
 * @param {?Float32Array} srgbLUT - Precomputed 8-bit sRGB LUT when decoding 8-bit sRGB.
 * @return {number} Non-negative linear Rec.709 luminance.
 */
function _samplePixelLuma( rgbaBuffer, idx, isFloat, isLinear, srgbLUT ) {

	let r;
	let g;
	let b;

	if ( isFloat ) {

		r = rgbaBuffer[ idx ];
		g = rgbaBuffer[ idx + 1 ];
		b = rgbaBuffer[ idx + 2 ];

		if ( ! Number.isFinite( r ) || r < 0 ) r = 0;
		if ( ! Number.isFinite( g ) || g < 0 ) g = 0;
		if ( ! Number.isFinite( b ) || b < 0 ) b = 0;

		if ( ! isLinear ) {

			r = _srgbFloatToLinear( r );
			g = _srgbFloatToLinear( g );
			b = _srgbFloatToLinear( b );

		}

	} else if ( isLinear ) {

		r = _clamp( rgbaBuffer[ idx ], 0, 255 ) / 255;
		g = _clamp( rgbaBuffer[ idx + 1 ], 0, 255 ) / 255;
		b = _clamp( rgbaBuffer[ idx + 2 ], 0, 255 ) / 255;

	} else {

		r = srgbLUT[ rgbaBuffer[ idx ] & 255 ];
		g = srgbLUT[ rgbaBuffer[ idx + 1 ] & 255 ];
		b = srgbLUT[ rgbaBuffer[ idx + 2 ] & 255 ];

	}

	return REC709_R * r + REC709_G * g + REC709_B * b;

}

/**
 * Pure-CPU deterministic luminance meter over an RGBA pixel buffer (`Uint8Array`,
 * `Uint8ClampedArray`, or `Float32Array`).
 *
 * Automatically decodes 8-bit sRGB buffers (`0..255`) to linear light via a cached
 * IEC 61966-2-1 LUT, or reads linear HDR `Float32Array` buffers directly (controllable
 * via `options.isLinear`).
 *
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array|Array<number>)} rgbaBuffer - RGBA pixel buffer of length `>= width * height * 4`.
 * @param {number} width - Image width in pixels (positive integer).
 * @param {number} height - Image height in pixels (positive integer).
 * @param {Object} [options={}] - Metering configuration.
 * @param {string} [options.mode='AVERAGE'] - Metering mode from {@link METERING_MODES}.
 * @param {number} [options.stride=2] - Pixel sampling stride (`>= 1`, integer) for fast CPU metering.
 * @param {number} [options.spotRadius=0.2] - Normalized UV radius around `spotCenter` used by `SPOT` mode.
 * @param {Array<number>} [options.spotCenter] - Normalized `[ u, v ]` metering center (defaults to `[ 0.5, 0.5 ]`).
 * @param {number} [options.highlightThreshold=0.92] - Linear luminance threshold for highlight clipping detection.
 * @param {boolean} [options.isLinear] - Whether input channels are linear (defaults to `rgbaBuffer instanceof Float32Array`).
 * @return {{
 *   logAverageLuminance: number,
 *   meanLuminance: number,
 *   maxLuminance: number,
 *   highlightClipFraction: number,
 *   keyValue: number,
 *   ev100: number
 * }} Deterministic luminance metering statistics.
 */
function computeFrameLuminance( rgbaBuffer, width, height, options = {} ) {

	if ( ! rgbaBuffer || typeof rgbaBuffer.length !== 'number' ) {

		throw new TypeError( 'AutoExposureController.computeFrameLuminance: rgbaBuffer must be a typed array or array-like RGBA buffer.' );

	}

	if ( ! Number.isInteger( width ) || width <= 0 || ! Number.isInteger( height ) || height <= 0 ) {

		throw new RangeError( `AutoExposureController.computeFrameLuminance: width and height must be positive integers (received ${ width }x${ height }).` );

	}

	const requiredLength = width * height * 4;

	if ( rgbaBuffer.length < requiredLength ) {

		throw new RangeError( `AutoExposureController.computeFrameLuminance: buffer length (${ rgbaBuffer.length }) is smaller than ${ width } * ${ height } * 4 (${ requiredLength }).` );

	}

	const opts = options || {};
	const mode = opts.mode !== undefined ? opts.mode : METERING_MODES.AVERAGE;

	if ( ! Object.prototype.hasOwnProperty.call( METERING_MODES, mode ) ) {

		throw new Error( `AutoExposureController.computeFrameLuminance: Unknown metering mode "${ mode }". Expected one of: ${ Object.keys( METERING_MODES ).join( ', ' ) }.` );

	}

	const stride = opts.stride !== undefined ? opts.stride : 2;

	if ( ! Number.isInteger( stride ) || stride < 1 ) {

		throw new RangeError( `AutoExposureController.computeFrameLuminance: stride must be a positive integer (received ${ stride }).` );

	}

	const spotRadius = opts.spotRadius !== undefined ? opts.spotRadius : 0.2;

	if ( typeof spotRadius !== 'number' || ! Number.isFinite( spotRadius ) || spotRadius <= 0 ) {

		throw new RangeError( `AutoExposureController.computeFrameLuminance: spotRadius must be a positive finite number (received ${ spotRadius }).` );

	}

	const highlightThreshold = opts.highlightThreshold !== undefined ? opts.highlightThreshold : 0.92;

	if ( typeof highlightThreshold !== 'number' || ! Number.isFinite( highlightThreshold ) || highlightThreshold <= 0 ) {

		throw new RangeError( `AutoExposureController.computeFrameLuminance: highlightThreshold must be a positive finite number (received ${ highlightThreshold }).` );

	}

	const centerU = Array.isArray( opts.spotCenter ) && typeof opts.spotCenter[ 0 ] === 'number' ? opts.spotCenter[ 0 ] : 0.5;
	const centerV = Array.isArray( opts.spotCenter ) && typeof opts.spotCenter[ 1 ] === 'number' ? opts.spotCenter[ 1 ] : 0.5;

	const isFloat = rgbaBuffer instanceof Float32Array;
	const isLinear = opts.isLinear !== undefined ? Boolean( opts.isLinear ) : isFloat;
	const srgbLUT = ( ! isFloat && ! isLinear ) ? _getSRGBToLinearLUT() : null;

	const invWidth = 1 / width;
	const invHeight = 1 / height;
	const spotRadiusSq = spotRadius * spotRadius;
	const invHighlightThreshold = 1 / highlightThreshold;

	const isCenterWeighted = mode === METERING_MODES.CENTER_WEIGHTED;
	const isSpot = mode === METERING_MODES.SPOT;
	const isHighlightProtect = mode === METERING_MODES.HIGHLIGHT_PROTECT;

	let weightSum = 0;
	let lumaSum = 0;
	let logLumaSum = 0;
	let maxLuminance = 0;
	let clippedCount = 0;
	let totalSampled = 0;

	for ( let y = 0; y < height; y += stride ) {

		const v = height > 1 ? ( y + 0.5 ) * invHeight : 0.5;
		const dy = v - centerV;
		const dySq = dy * dy;
		const rowOffset = y * width * 4;

		for ( let x = 0; x < width; x += stride ) {

			const idx = rowOffset + x * 4;
			const luma = _samplePixelLuma( rgbaBuffer, idx, isFloat, isLinear, srgbLUT );

			totalSampled ++;

			if ( luma > maxLuminance ) maxLuminance = luma;
			if ( luma >= highlightThreshold ) clippedCount ++;

			let weight = 1.0;

			if ( isCenterWeighted || isSpot ) {

				const u = width > 1 ? ( x + 0.5 ) * invWidth : 0.5;
				const dx = u - centerU;
				const distSq = dx * dx + dySq;

				if ( isSpot ) {

					if ( distSq > spotRadiusSq ) continue;

				} else {

					weight = Math.exp( - distSq / CENTER_SIGMA_SQ_2 );

				}

			} else if ( isHighlightProtect ) {

				const ratio = luma * invHighlightThreshold;

				if ( luma >= highlightThreshold ) {

					weight = 1.0 + 8.0 * Math.min( ratio, 8.0 );

				} else {

					weight = 1.0 + 2.0 * ratio * ratio * ratio;

				}

			}

			weightSum += weight;
			lumaSum += luma * weight;
			logLumaSum += Math.log( luma > MIN_LUMA ? luma : MIN_LUMA ) * weight;

		}

	}

	// Fallback when a tiny spotRadius + large stride misses every strided grid point in SPOT mode
	if ( weightSum === 0 ) {

		const cx = _clamp( Math.floor( centerU * width ), 0, width - 1 );
		const cy = _clamp( Math.floor( centerV * height ), 0, height - 1 );
		const luma = _samplePixelLuma( rgbaBuffer, ( cy * width + cx ) * 4, isFloat, isLinear, srgbLUT );

		if ( luma > maxLuminance ) maxLuminance = luma;

		weightSum = 1.0;
		lumaSum = luma;
		logLumaSum = Math.log( luma > MIN_LUMA ? luma : MIN_LUMA );

	}

	const meanLuminance = lumaSum / weightSum;
	const logAverageLuminance = Math.exp( logLumaSum / weightSum );
	const highlightClipFraction = totalSampled > 0 ? clippedCount / totalSampled : 0;

	// Krawczyk et al. (2005) perceptual automatic key value
	const keyValue = 1.03 - 2.0 / ( 2.0 + Math.log10( logAverageLuminance + 1.0 ) );

	// Lagarde / Frostbite (2014) reflected-light EV100 at ISO 100
	const ev100 = Math.log2( Math.max( logAverageLuminance, MIN_LUMA ) * EV100_K_SCALE );

	return {
		logAverageLuminance,
		meanLuminance,
		maxLuminance,
		highlightClipFraction,
		keyValue,
		ev100
	};

}

/**
 * Deterministic offline cinema auto-exposure / iris controller.
 *
 * Smoothly adapts exposure compensation in stops (`EV`) using asymmetric opening (`speedUp`)
 * and stopping-down (`speedDown`) time constants, clamps within `[ minEV, maxEV ]`, pulls
 * exposure down smoothly when highlight clipping exceeds `maxHighlightClip`, supports instant
 * reset on hard shot cuts, and evaluates entire luminance timelines deterministically.
 */
class AutoExposureController {

	/**
	 * Constructs a new auto-exposure controller.
	 *
	 * @param {Object} [options={}] - Controller configuration.
	 * @param {number} [options.targetKey=0.18] - Target middle-gray linear luminance key.
	 * @param {number} [options.minEV=-4] - Minimum exposure compensation in EV stops.
	 * @param {number} [options.maxEV=4] - Maximum exposure compensation in EV stops.
	 * @param {number} [options.speedUp=1.6] - Iris opening adaptation rate (1/s) when brightening dark scenes.
	 * @param {number} [options.speedDown=3.0] - Iris stopping-down adaptation rate (1/s) when darkening bright scenes.
	 * @param {number} [options.highlightProtectWeight=0.35] - Strength of smooth EV pullback above `maxHighlightClip`.
	 * @param {number} [options.maxHighlightClip=0.05] - Allowable clipped highlight pixel fraction `[0, 1]` before pullback engages.
	 * @param {number} [options.initialEV=0] - Initial exposure compensation in EV stops.
	 */
	constructor( options = {} ) {

		const opts = options || {};

		const targetKey = opts.targetKey !== undefined ? opts.targetKey : 0.18;
		const minEV = opts.minEV !== undefined ? opts.minEV : - 4;
		const maxEV = opts.maxEV !== undefined ? opts.maxEV : 4;
		const speedUp = opts.speedUp !== undefined ? opts.speedUp : 1.6;
		const speedDown = opts.speedDown !== undefined ? opts.speedDown : 3.0;
		const highlightProtectWeight = opts.highlightProtectWeight !== undefined ? opts.highlightProtectWeight : 0.35;
		const maxHighlightClip = opts.maxHighlightClip !== undefined ? opts.maxHighlightClip : 0.05;
		const initialEV = opts.initialEV !== undefined ? opts.initialEV : 0;

		if ( typeof targetKey !== 'number' || ! Number.isFinite( targetKey ) || targetKey <= 0 ) {

			throw new RangeError( `AutoExposureController: targetKey must be a positive finite number (received ${ targetKey }).` );

		}

		if ( typeof minEV !== 'number' || typeof maxEV !== 'number' || ! Number.isFinite( minEV ) || ! Number.isFinite( maxEV ) || minEV > maxEV ) {

			throw new RangeError( `AutoExposureController: minEV (${ minEV }) must be <= maxEV (${ maxEV }) and finite.` );

		}

		if ( typeof speedUp !== 'number' || ! Number.isFinite( speedUp ) || speedUp < 0 || typeof speedDown !== 'number' || ! Number.isFinite( speedDown ) || speedDown < 0 ) {

			throw new RangeError( 'AutoExposureController: speedUp and speedDown must be non-negative finite numbers.' );

		}

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isAutoExposureController = true;

		/**
		 * Target middle-gray linear luminance key.
		 *
		 * @type {number}
		 * @default 0.18
		 */
		this.targetKey = targetKey;

		/**
		 * Minimum allowed EV offset.
		 *
		 * @type {number}
		 * @default -4
		 */
		this.minEV = minEV;

		/**
		 * Maximum allowed EV offset.
		 *
		 * @type {number}
		 * @default 4
		 */
		this.maxEV = maxEV;

		/**
		 * Exponential adaptation rate when brightening (opening iris).
		 *
		 * @type {number}
		 * @default 1.6
		 */
		this.speedUp = speedUp;

		/**
		 * Exponential adaptation rate when darkening (stopping down iris).
		 *
		 * @type {number}
		 * @default 3.0
		 */
		this.speedDown = speedDown;

		/**
		 * Highlight-clip pullback weight in stops.
		 *
		 * @type {number}
		 * @default 0.35
		 */
		this.highlightProtectWeight = Math.max( 0, highlightProtectWeight );

		/**
		 * Maximum tolerated highlight clip fraction before pullback engages.
		 *
		 * @type {number}
		 * @default 0.05
		 */
		this.maxHighlightClip = _clamp( maxHighlightClip, 0, 1 );

		/**
		 * Clamped initial EV compensation value used by {@link AutoExposureController#reset}.
		 *
		 * @type {number}
		 * @default 0
		 */
		this.initialEV = _clamp( initialEV, minEV, maxEV );

		/**
		 * Current adapted EV offset.
		 *
		 * @type {number}
		 */
		this.currentEV = this.initialEV;

		/**
		 * Most recently computed target EV offset.
		 *
		 * @type {number}
		 */
		this.targetEV = this.initialEV;

		/**
		 * Current linear exposure multiplier (`2^currentEV`).
		 *
		 * @type {number}
		 */
		this.exposureMultiplier = Math.pow( 2, this.currentEV );

	}

	/**
	 * Resets the controller to an explicit EV offset (defaults to `initialEV`).
	 *
	 * @param {number} [ev] - Target EV offset in stops.
	 * @return {AutoExposureController} A reference to this controller.
	 */
	reset( ev = this.initialEV ) {

		const clamped = _clamp( Number.isFinite( ev ) ? ev : this.initialEV, this.minEV, this.maxEV );

		this.currentEV = clamped;
		this.targetEV = clamped;
		this.exposureMultiplier = Math.pow( 2, clamped );

		return this;

	}

	/**
	 * Instantly adapts exposure on a hard shot cut with zero multi-frame lag.
	 *
	 * Accepts either:
	 * - A luminance stats object returned by {@link computeFrameLuminance}
	 * - A non-negative scene luminance scalar (automatically converted via {@link AutoExposureController#computeTargetEV})
	 * - A negative EV offset, an `{ ev }` object, or any number with `isEV = true`
	 *
	 * @param {(number|Object)} [lumaOrEV] - Luminance sample, metering stats object, or EV offset.
	 * @param {boolean} [isEV=false] - Force interpreting a numeric `lumaOrEV` directly as an EV offset.
	 * @return {{ ev: number, exposureMultiplier: number, targetEV: number }} Snapped exposure state.
	 */
	resetOnCut( lumaOrEV, isEV = false ) {

		let snappedEV;

		if ( lumaOrEV === undefined || lumaOrEV === null ) {

			snappedEV = this.initialEV;

		} else if ( typeof lumaOrEV === 'object' ) {

			if (
				typeof lumaOrEV.ev === 'number' &&
				lumaOrEV.logAverageLuminance === undefined &&
				lumaOrEV.meanLuminance === undefined
			) {

				snappedEV = _clamp( lumaOrEV.ev, this.minEV, this.maxEV );

			} else {

				snappedEV = this.computeTargetEV( lumaOrEV );

			}

		} else if ( typeof lumaOrEV === 'number' ) {

			if ( isEV === true || lumaOrEV < 0 ) {

				snappedEV = _clamp( lumaOrEV, this.minEV, this.maxEV );

			} else {

				snappedEV = this.computeTargetEV( lumaOrEV );

			}

		} else {

			snappedEV = this.initialEV;

		}

		this.currentEV = snappedEV;
		this.targetEV = snappedEV;
		this.exposureMultiplier = Math.pow( 2, snappedEV );

		return {
			ev: this.currentEV,
			exposureMultiplier: this.exposureMultiplier,
			targetEV: this.targetEV
		};

	}

	/**
	 * Computes the ideal clamped EV offset for a linear luminance scalar or metering stats object,
	 * smoothly pulling exposure down when `highlightClipFraction` exceeds `maxHighlightClip`.
	 *
	 * @param {(number|Object)} lumaOrStats - Linear luminance scalar or stats object from {@link computeFrameLuminance}.
	 * @return {number} Clamped target EV offset in `[ minEV, maxEV ]`.
	 */
	computeTargetEV( lumaOrStats ) {

		let luma = this.targetKey;
		let highlightClipFraction = 0;

		if ( typeof lumaOrStats === 'number' ) {

			luma = Number.isFinite( lumaOrStats ) ? lumaOrStats : this.targetKey;

		} else if ( lumaOrStats && typeof lumaOrStats === 'object' ) {

			if ( typeof lumaOrStats.logAverageLuminance === 'number' && Number.isFinite( lumaOrStats.logAverageLuminance ) ) {

				luma = lumaOrStats.logAverageLuminance;

			} else if ( typeof lumaOrStats.meanLuminance === 'number' && Number.isFinite( lumaOrStats.meanLuminance ) ) {

				luma = lumaOrStats.meanLuminance;

			}

			if ( typeof lumaOrStats.highlightClipFraction === 'number' && Number.isFinite( lumaOrStats.highlightClipFraction ) ) {

				highlightClipFraction = _clamp( lumaOrStats.highlightClipFraction, 0, 1 );

			}

		}

		const safeLuma = luma > MIN_LUMA ? luma : MIN_LUMA;
		let targetEV = Math.log2( this.targetKey / safeLuma );

		if ( this.highlightProtectWeight > 0 && highlightClipFraction > this.maxHighlightClip ) {

			const excessClip = highlightClipFraction - this.maxHighlightClip;
			const clipNorm = Math.max( 0.01, this.maxHighlightClip );
			const pullbackEV = this.highlightProtectWeight * Math.log2( 1.0 + excessClip / clipNorm );
			targetEV -= pullbackEV;

		}

		return _clamp( targetEV, this.minEV, this.maxEV );

	}

	/**
	 * Advances exposure adaptation by `dt` seconds toward the target EV using asymmetric
	 * framerate-independent exponential smoothing (`speedUp` when brightening, `speedDown`
	 * when darkening).
	 *
	 * @param {(number|Object)} lumaOrStats - Frame luminance scalar or stats object from {@link computeFrameLuminance}.
	 * @param {number} dt - Frame delta time in seconds (`>= 0`).
	 * @return {{ ev: number, exposureMultiplier: number, targetEV: number }} Updated exposure state.
	 */
	step( lumaOrStats, dt ) {

		const targetEV = this.computeTargetEV( lumaOrStats );

		if ( dt === Infinity ) {

			this.currentEV = targetEV;

		} else if ( typeof dt === 'number' && Number.isFinite( dt ) && dt > 0 ) {

			const rate = targetEV > this.currentEV ? this.speedUp : this.speedDown;
			const alpha = 1.0 - Math.exp( - rate * dt );
			this.currentEV = _clamp( this.currentEV + ( targetEV - this.currentEV ) * alpha, this.minEV, this.maxEV );

		}

		this.targetEV = targetEV;
		this.exposureMultiplier = Math.pow( 2, this.currentEV );

		return {
			ev: this.currentEV,
			exposureMultiplier: this.exposureMultiplier,
			targetEV: this.targetEV
		};

	}

	/**
	 * Applies the current linear exposure multiplier directly to a Three.js renderer's
	 * `toneMappingExposure`.
	 *
	 * @param {Object} renderer - Three.js `WebGLRenderer` or `WebGPURenderer`.
	 * @return {number} Applied linear exposure multiplier.
	 */
	applyToRenderer( renderer ) {

		if ( renderer ) {

			renderer.toneMappingExposure = this.exposureMultiplier;

		}

		return this.exposureMultiplier;

	}

	/**
	 * Applies the current linear exposure multiplier to a cinema post-processing node's
	 * `exposure` uniform (or numeric property).
	 *
	 * @param {Object} cinePostNode - Post-processing node exposing `exposure.value` or numeric `exposure`.
	 * @return {number} Applied linear exposure multiplier.
	 */
	applyToPostNode( cinePostNode ) {

		if ( cinePostNode ) {

			if ( cinePostNode.exposure && typeof cinePostNode.exposure === 'object' && 'value' in cinePostNode.exposure ) {

				cinePostNode.exposure.value = this.exposureMultiplier;

			} else if ( typeof cinePostNode.exposure === 'number' ) {

				cinePostNode.exposure = this.exposureMultiplier;

			}

		}

		return this.exposureMultiplier;

	}

	/**
	 * Evaluates an entire luminance sequence offline, returning a deterministic `Float32Array`
	 * of per-frame linear `exposureMultiplier` values without mutating live controller state.
	 *
	 * Frames listed in `cutFrameIndices` snap instantaneously to the new shot's target EV so
	 * exposure never lags or bleeds across hard editorial cuts. Set `options.bidirectional = true`
	 * for a zero-phase forward/backward pass confined strictly inside each shot segment.
	 *
	 * @param {(Array<(number|Object)>|Float32Array|Float64Array)} lumaSamples - Ordered per-frame luminance values or metering stats objects.
	 * @param {number} [fps=30] - Sequence frame rate in frames per second.
	 * @param {(Array<number>|Set<number>|TypedArray)} [cutFrameIndices=[]] - Frame indices where hard shot cuts occur.
	 * @param {Object} [options={}] - Evaluation options.
	 * @param {boolean} [options.bidirectional=false] - Whether to run a zero-phase forward+backward pass within each shot segment.
	 * @return {Float32Array} Deterministic per-frame linear exposure multipliers (`2^ev`).
	 */
	evaluateTimeline( lumaSamples, fps = 30, cutFrameIndices = [], options = {} ) {

		if ( ! lumaSamples || typeof lumaSamples.length !== 'number' ) {

			throw new TypeError( 'AutoExposureController.evaluateTimeline: lumaSamples must be an array or typed array.' );

		}

		if ( typeof fps !== 'number' || ! Number.isFinite( fps ) || fps <= 0 ) {

			throw new RangeError( `AutoExposureController.evaluateTimeline: fps must be a positive finite number (received ${ fps }).` );

		}

		const count = lumaSamples.length;
		const multipliers = new Float32Array( count );

		if ( count === 0 ) return multipliers;

		const cutSet = new Set();

		if ( cutFrameIndices ) {

			for ( const idx of cutFrameIndices ) {

				if ( Number.isInteger( idx ) && idx >= 0 && idx < count ) {

					cutSet.add( idx );

				}

			}

		}

		const dt = 1.0 / fps;
		const alphaUp = 1.0 - Math.exp( - this.speedUp * dt );
		const alphaDown = 1.0 - Math.exp( - this.speedDown * dt );
		const bidirectional = Boolean( options && options.bidirectional );

		if ( ! bidirectional ) {

			let ev = this.initialEV;

			for ( let i = 0; i < count; i ++ ) {

				const targetEV = this.computeTargetEV( lumaSamples[ i ] );

				if ( cutSet.has( i ) ) {

					ev = targetEV;

				} else {

					const alpha = targetEV > ev ? alphaUp : alphaDown;
					ev = _clamp( ev + ( targetEV - ev ) * alpha, this.minEV, this.maxEV );

				}

				multipliers[ i ] = Math.pow( 2, ev );

			}

			return multipliers;

		}

		// Zero-phase bidirectional pass strictly segmented by cut boundaries
		const targets = new Float32Array( count );
		const forwardEV = new Float32Array( count );

		for ( let i = 0; i < count; i ++ ) {

			targets[ i ] = this.computeTargetEV( lumaSamples[ i ] );

		}

		// Collect sorted segment start indices
		const segStarts = [ 0 ];

		for ( let i = 1; i < count; i ++ ) {

			if ( cutSet.has( i ) ) segStarts.push( i );

		}

		for ( let s = 0; s < segStarts.length; s ++ ) {

			const start = segStarts[ s ];
			const end = s + 1 < segStarts.length ? segStarts[ s + 1 ] - 1 : count - 1;

			// Forward causal pass within segment
			let fEv = targets[ start ];
			forwardEV[ start ] = fEv;

			for ( let i = start + 1; i <= end; i ++ ) {

				const tEv = targets[ i ];
				const alpha = tEv > fEv ? alphaUp : alphaDown;
				fEv = _clamp( fEv + ( tEv - fEv ) * alpha, this.minEV, this.maxEV );
				forwardEV[ i ] = fEv;

			}

			// Backward anti-causal pass within segment, averaged with forward pass
			let bEv = targets[ end ];
			multipliers[ end ] = Math.pow( 2, 0.5 * ( forwardEV[ end ] + bEv ) );

			for ( let i = end - 1; i >= start; i -- ) {

				const tEv = targets[ i ];
				const alpha = tEv > bEv ? alphaUp : alphaDown;
				bEv = _clamp( bEv + ( tEv - bEv ) * alpha, this.minEV, this.maxEV );
				multipliers[ i ] = Math.pow( 2, 0.5 * ( forwardEV[ i ] + bEv ) );

			}

		}

		return multipliers;

	}

}

export { AutoExposureController, computeFrameLuminance, METERING_MODES };
