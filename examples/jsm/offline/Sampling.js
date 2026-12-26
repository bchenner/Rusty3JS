/**
 * Deterministic low-discrepancy sampling, reconstruction filters, physical aperture
 * distributions, and shutter curves for offline multi-sample rendering (UE5 MRQ style).
 *
 * @module Sampling
 */

const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI * 0.5;
const QUARTER_PI = Math.PI * 0.25;

// Plastic constant (unique real root of x^3 = x + 1) for 2D R2 quasi-random sequence
const PLASTIC = 1.32471795724474602596;
const R2_A1 = 1.0 / PLASTIC;
const R2_A2 = 1.0 / ( PLASTIC * PLASTIC );

const GOLDEN = 0.6180339887498949;

// How finely the inverse of a reconstruction filter or a shutter curve is stored
const FILTER_BINS = 128;
const _filterTables = new Map();
const _shutterTables = new Map();
const _latticeShifts = new Map();

/**
 * Deterministic 32-bit PRNG (Mulberry32). Returns values in [0, 1).
 *
 * @param {number} seed - Integer seed.
 * @return {function(): number} PRNG function.
 */
function mulberry32( seed ) {

	let a = seed >>> 0;

	return function () {

		a = ( a + 0x6D2B79F5 ) | 0;
		let t = Math.imul( a ^ ( a >>> 15 ), 1 | a );
		t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t;
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

}

/**
 * Radical inverse (1D Halton sequence element) in [0, 1).
 *
 * @param {number} index - 1-based sample index.
 * @param {number} base - Prime base (e.g. 2, 3, 5, 7).
 * @return {number} Value in [0, 1).
 */
function halton( index, base ) {

	let f = 1;
	let r = 0;
	let i = index;

	while ( i > 0 ) {

		f /= base;
		r += f * ( i % base );
		i = Math.floor( i / base );

	}

	return r;

}

/**
 * Martin Roberts 2D R2 quasi-random low-discrepancy sequence in [0, 1)^2.
 *
 * @param {number} index - 1-based sample index.
 * @param {Array<number>} [target] - Optional 2-element output array.
 * @return {Array<number>} 2D sample [u, v] in [0, 1).
 */
function r2Sequence( index, target = [ 0, 0 ] ) {

	const n = index;
	target[ 0 ] = ( 0.5 + R2_A1 * n ) % 1;
	target[ 1 ] = ( 0.5 + R2_A2 * n ) % 1;
	return target;

}

/**
 * One of `count` points that are spread evenly over [0, 1)^2, also when only a few of them are used.
 * Their mean is the center, so a single point is the center.
 * Points of sets with a different `step` can be paired, for example a lens point with a light point.
 *
 * @param {number} index - 0-based sample index, below `count`.
 * @param {number} count - Number of points of the set.
 * @param {number} [step=1] - Order of the points. The next higher step without a common divisor with `count` is used.
 * @param {Array<number>} [target] - Optional 2-element output array.
 * @return {Array<number>} 2D sample [u, v] in [0, 1).
 */
function latticeSample( index, count, step = 1, target = [ 0, 0 ] ) {

	count = Math.max( 1, Math.round( count ) );

	while ( _greatestCommonDivisor( step, count ) !== 1 ) step ++;

	let shift = _latticeShifts.get( count );

	if ( shift === undefined ) {

		shift = 0.5;
		for ( let i = 0; i < count; i ++ ) shift -= ( ( i + 0.5 ) * GOLDEN ) % 1 / count;
		_latticeShifts.set( count, shift );

	}

	const i = ( index * step ) % count + 0.5;

	target[ 0 ] = i / count;
	target[ 1 ] = Math.min( Math.max( ( i * GOLDEN ) % 1 + shift, 0 ), 1 - 1e-9 );

	return target;

}

function _greatestCommonDivisor( a, b ) {

	return b === 0 ? a : _greatestCommonDivisor( b, a % b );

}

/**
 * 1D Blackman-Harris window evaluated at normalized distance r in [0, 1].
 *
 * @param {number} r - Normalized radial distance from pixel center (0 at center, >= 1 outside support).
 * @return {number} Filter weight in [0, 1].
 */
function blackmanHarris1D( r ) {

	if ( r >= 1 ) return 0;

	const x = 0.5 * ( 1 - r );
	const a0 = 0.35875;
	const a1 = 0.48829;
	const a2 = 0.14128;
	const a3 = 0.01168;

	return a0 - a1 * Math.cos( TWO_PI * x ) + a2 * Math.cos( 2 * TWO_PI * x ) - a3 * Math.cos( 3 * TWO_PI * x );

}

/**
 * 2D sub-pixel reconstruction filter weight.
 *
 * @param {number} dx - Sub-pixel offset X in [-radius, radius].
 * @param {number} dy - Sub-pixel offset Y in [-radius, radius].
 * @param {string} [filter='blackman-harris'] - 'blackman-harris' | 'gaussian' | 'box'.
 * @param {number} [radius=0.75] - Filter support radius in pixels.
 * @return {number} Non-negative filter weight.
 */
function reconstructionWeight( dx, dy, filter = 'blackman-harris', radius = 0.75 ) {

	if ( filter === 'box' ) return 1;

	const dist = Math.hypot( dx, dy );

	if ( filter === 'gaussian' ) {

		const sigma = Math.max( 1e-4, radius * 0.5 );

		// Never 0, or a very narrow filter has no place for the samples
		return Math.max( 1e-300, Math.exp( - ( dist * dist ) / ( 2 * sigma * sigma ) ) );

	}

	// Default: Blackman-Harris
	const r = dist / Math.max( 1e-4, radius );
	return Math.max( 1e-4, blackmanHarris1D( Math.min( r, 0.999 ) ) );

}

/**
 * Sub-pixel offset for a uniform 2D sample. Offsets are as dense as the reconstruction filter is high, so all
 * samples count the same. Weights would leave most of the picture to the few samples near the pixel center.
 *
 * @param {number} u - First uniform coordinate in [0, 1).
 * @param {number} v - Second uniform coordinate in [0, 1).
 * @param {string} [filter='blackman-harris'] - 'blackman-harris' | 'gaussian' | 'box'.
 * @param {number} [radius=0.75] - Filter support radius in pixels.
 * @param {number} [scale=1] - Width of the square the offsets lie in, in pixels.
 * @param {Array<number>} [target] - Optional 2-element output array.
 * @return {Array<number>} Offset [x, y] in pixels.
 */
function sampleReconstructionFilter( u, v, filter = 'blackman-harris', radius = 0.75, scale = 1, target = [ 0, 0 ] ) {

	const key = `${ filter } ${ radius } ${ scale }`;
	let table = _filterTables.get( key );

	if ( table === undefined ) {

		table = _createFilterTable( filter, radius, scale );
		_filterTables.set( key, table );

	}

	const column = _invert( table.columns, 0, u );
	const row = _invert( table.rows, Math.min( FILTER_BINS - 1, Math.floor( column ) ) * ( FILTER_BINS + 1 ), v );

	target[ 0 ] = ( column / FILTER_BINS - 0.5 ) * scale;
	target[ 1 ] = ( row / FILTER_BINS - 0.5 ) * scale;

	return target;

}

// The sums of the filter over the columns of the square, and over the rows of each column
function _createFilterTable( filter, radius, scale ) {

	const n = FILTER_BINS;
	const columns = new Float64Array( n + 1 );
	const rows = new Float64Array( n * ( n + 1 ) );

	for ( let x = 0; x < n; x ++ ) {

		const o = x * ( n + 1 );

		for ( let y = 0; y < n; y ++ ) {

			rows[ o + y + 1 ] = rows[ o + y ] + reconstructionWeight( ( ( x + 0.5 ) / n - 0.5 ) * scale, ( ( y + 0.5 ) / n - 0.5 ) * scale, filter, radius );

		}

		columns[ x + 1 ] = columns[ x ] + rows[ o + n ];

	}

	return { columns, rows };

}

// Position in bins where a list of growing sums reaches the given share of its total
function _invert( sums, offset, share ) {

	const value = share * sums[ offset + FILTER_BINS ];
	let low = 0;
	let high = FILTER_BINS;

	while ( high - low > 1 ) {

		const middle = ( low + high ) >> 1;

		if ( sums[ offset + middle ] <= value ) low = middle; else high = middle;

	}

	const start = sums[ offset + low ];

	return low + ( value - start ) / ( sums[ offset + high ] - start );

}

/**
 * Shirley-Chiu area-preserving concentric mapping from [0, 1)^2 to unit disk.
 *
 * @param {number} u - First uniform coordinate in [0, 1).
 * @param {number} v - Second uniform coordinate in [0, 1).
 * @param {Array<number>} [target] - Optional 2-element output array.
 * @return {Array<number>} Point [x, y] inside the unit disk.
 */
function sampleDiskConcentric( u, v, target = [ 0, 0 ] ) {

	const sx = 2 * u - 1;
	const sy = 2 * v - 1;

	if ( sx === 0 && sy === 0 ) {

		target[ 0 ] = 0;
		target[ 1 ] = 0;
		return target;

	}

	let r, theta;

	if ( Math.abs( sx ) > Math.abs( sy ) ) {

		r = sx;
		theta = QUARTER_PI * ( sy / sx );

	} else {

		r = sy;
		theta = HALF_PI - QUARTER_PI * ( sx / sy );

	}

	target[ 0 ] = r * Math.cos( theta );
	target[ 1 ] = r * Math.sin( theta );
	return target;

}

/**
 * Samples a physical camera aperture (circular, N-bladed convex polygon, or anamorphic oval).
 * Output lies inside [-1, 1]^2 (scaled by aperture radius by caller).
 *
 * @param {number} u - First uniform coordinate in [0, 1).
 * @param {number} v - Second uniform coordinate in [0, 1).
 * @param {Object} [options] - Aperture shape parameters.
 * @param {number} [options.blades=0] - 0 for circular aperture; >= 5 for bladed polygon bokeh.
 * @param {number} [options.rotation=0] - Aperture blade rotation in radians.
 * @param {number} [options.anamorphicSqueeze=1] - Horizontal bokeh squeeze (>1 yields vertical oval bokeh).
 * @param {Array<number>} [target] - Optional 2-element output array.
 * @return {Array<number>} Point [x, y] on the normalized aperture.
 */
function sampleAperture( u, v, options = {}, target = [ 0, 0 ] ) {

	const blades = options.blades || 0;
	const rotation = options.rotation || 0;
	const squeeze = options.anamorphicSqueeze || 1;

	let x, y;

	if ( blades >= 5 ) {

		// Uniformly sample one of N identical triangles forming a regular N-gon
		const sectorFloat = u * blades;
		const sector = Math.min( blades - 1, Math.floor( sectorFloat ) );
		const localU = sectorFloat - sector;

		// Triangle barycentric sampling (sqrt(v) preserves area uniformity)
		const r = Math.sqrt( Math.max( 0, v ) );
		const a0 = rotation + ( sector * TWO_PI ) / blades;
		const a1 = rotation + ( ( sector + 1 ) * TWO_PI ) / blades;

		const vx0 = Math.cos( a0 );
		const vy0 = Math.sin( a0 );
		const vx1 = Math.cos( a1 );
		const vy1 = Math.sin( a1 );

		x = r * ( vx0 + localU * ( vx1 - vx0 ) );
		y = r * ( vy0 + localU * ( vy1 - vy0 ) );

	} else {

		sampleDiskConcentric( u, v, target );
		const c = Math.cos( rotation );
		const s = Math.sin( rotation );
		x = target[ 0 ] * c - target[ 1 ] * s;
		y = target[ 0 ] * s + target[ 1 ] * c;

	}

	// Anamorphic lenses compress bokeh horizontally by squeeze factor
	target[ 0 ] = x / Math.max( 0.25, squeeze );
	target[ 1 ] = y;
	return target;

}

/**
 * Evaluates a physical camera shutter transmission weight at normalized shutter position s in [0, 1].
 *
 * @param {number} s - Normalized position within shutter open interval [0, 1].
 * @param {string} [curve='uniform'] - 'uniform' | 'triangle' | 'gaussian' | 'trapezoid'.
 * @return {number} Positive shutter weight.
 */
function shutterWeight( s, curve = 'uniform' ) {

	const c = Math.max( 0, Math.min( 1, s ) );

	if ( curve === 'triangle' ) {

		return Math.max( 0.05, 1 - Math.abs( 2 * c - 1 ) );

	}

	if ( curve === 'trapezoid' ) {

		// Physical rotary shutter ramp-up (first 15%) and ramp-down (last 15%)
		const ramp = 0.15;
		if ( c < ramp ) return Math.max( 0.05, c / ramp );
		if ( c > 1 - ramp ) return Math.max( 0.05, ( 1 - c ) / ramp );
		return 1;

	}

	if ( curve === 'gaussian' ) {

		const d = ( c - 0.5 ) * 2.5;
		return Math.exp( - 0.5 * d * d );

	}

	return 1;

}

// When the given share of the light has passed the shutter. Samples at these times all count the same.
function _shutterTime( share, curve ) {

	if ( curve === 'uniform' ) return share;

	let sums = _shutterTables.get( curve );

	if ( sums === undefined ) {

		sums = new Float64Array( FILTER_BINS + 1 );
		for ( let i = 0; i < FILTER_BINS; i ++ ) sums[ i + 1 ] = sums[ i ] + shutterWeight( ( i + 0.5 ) / FILTER_BINS, curve );
		_shutterTables.set( curve, sums );

	}

	return _invert( sums, 0, share ) / FILTER_BINS;

}

/**
 * Generates a deterministic UE5 Movie Render Queue style N_temporal x N_spatial sample schedule
 * for one output frame. All samples have the same weight, and their sum equals 1.
 *
 * @param {Object} [options] - Schedule configuration.
 * @param {number} [options.temporalSamples=1] - Sub-frame steps across the shutter interval. `1` gives no motion blur.
 * @param {number} [options.spatialSamples=1] - Spatial AA / DoF / shadow samples per temporal step. They are spread over the time of the step.
 * @param {number} [options.shutterAngle=180] - Shutter angle in degrees (180 = half-frame exposure; 0 = no motion blur).
 * @param {string} [options.shutterTiming='center'] - 'center' ([-0.5, +0.5]*shutter) | 'start' ([0, +1]) | 'end' ([-1, 0]).
 * @param {string} [options.shutterCurve='trapezoid'] - 'uniform' | 'triangle' | 'trapezoid' | 'gaussian'.
 * @param {string} [options.filter='blackman-harris'] - Sub-pixel AA filter ('blackman-harris' | 'gaussian' | 'box').
 * @param {number} [options.filterRadius=0.75] - Sub-pixel filter support radius in pixels.
 * @param {number} [options.jitterScale=1] - Multiplier for sub-pixel jitter amplitude (0 disables AA jitter).
 * @param {number} [options.apertureBlades=0] - 0 = circular, >= 5 = bladed polygon.
 * @param {number} [options.apertureRotation=0] - Aperture rotation in radians.
 * @param {number} [options.anamorphicSqueeze=1] - Anamorphic bokeh squeeze factor.
 * @param {number} [options.frameIndex=0] - Output frame index (used to decorrelate per-frame seeds deterministically).
 * @param {number} [options.seed=1337] - Base integer seed.
 * @param {boolean} [options.stabilizeCameraSamples=true] - Keep camera sub-pixel and aperture sample positions frame-invariant across consecutive frames to prevent tripod/camera shake at low sample counts (while still decorrelating `seed` and area-light jitter per frame).
 * @param {boolean} [options.zeroCenter=true] - Subtract weighted centroid from sub-pixel jitter and aperture offsets so the net optical center stays locked at `(0, 0)` on every frame.
 * @return {Array<Object>} Normalized array of sub-sample descriptors.
 */
function buildSampleSchedule( options = {} ) {

	const temporalSamples = Math.max( 1, Math.floor( options.temporalSamples ?? 1 ) );
	const spatialSamples = Math.max( 1, Math.floor( options.spatialSamples ?? 1 ) );
	const shutterFraction = Math.max( 0, Math.min( 1, ( options.shutterAngle ?? 180 ) / 360 ) );
	const shutterTiming = options.shutterTiming ?? 'center';
	const shutterCurve = options.shutterCurve ?? 'trapezoid';
	const filter = options.filter ?? 'blackman-harris';
	const filterRadius = options.filterRadius ?? 0.75;
	const jitterScale = options.jitterScale ?? 1;
	const apertureOpts = {
		blades: options.apertureBlades ?? 0,
		rotation: options.apertureRotation ?? 0,
		anamorphicSqueeze: options.anamorphicSqueeze ?? 1
	};
	const frameIndex = options.frameIndex ?? 0;
	const baseSeed = options.seed ?? 1337;
	const stabilizeCameraSamples = options.stabilizeCameraSamples ?? true;
	const zeroCenter = options.zeroCenter ?? true;

	const totalSamples = temporalSamples * spatialSamples;
	const samples = [];
	const tmp2 = [ 0, 0 ];
	const ap2 = [ 0, 0 ];

	// Per-frame decorrelation for area lights and shader seeds; camera AA/aperture jitter stays
	// frame-stable by default (`stabilizeCameraSamples = true`) so tripod shots never wobble.
	const frameRng = mulberry32( ( baseSeed ^ Math.imul( frameIndex + 1, 0x9E3779B1 ) ) >>> 0 );
	const rawCpX = frameRng();
	const rawCpY = frameRng();
	const rawCpApU = frameRng();
	const rawCpApV = frameRng();
	const cpLightU = frameRng();
	const cpLightV = frameRng();

	const cpX = stabilizeCameraSamples ? 0 : rawCpX;
	const cpY = stabilizeCameraSamples ? 0 : rawCpY;
	const cpApU = stabilizeCameraSamples ? 0 : rawCpApU;
	const cpApV = stabilizeCameraSamples ? 0 : rawCpApV;

	// Neighbours in time are not neighbours in the picture, on the lens or on a lamp
	const step = totalSamples % 3 === 0 ? 1 : 3;

	for ( let i = 0; i < totalSamples; i ++ ) {

		// Every sample has a time of its own, so that moving things do not show as `temporalSamples` separate copies
		let frameOffset = 0;

		if ( temporalSamples > 1 && shutterFraction > 0 ) {

			const time = _shutterTime( ( i + 0.5 ) / totalSamples, shutterCurve );
			const start = shutterTiming === 'start' ? 0 : shutterTiming === 'end' ? 1 : 0.5;

			frameOffset = ( time - start ) * shutterFraction;

		}

		const latticeIndex = i * step % totalSamples;

		// Sub-pixel jitter (disabled cleanly at 1 sample to prevent camera drift)
		let jitterX = 0;
		let jitterY = 0;

		if ( totalSamples > 1 && jitterScale > 0 ) {

			latticeSample( latticeIndex, totalSamples, 1, tmp2 );
			sampleReconstructionFilter( ( tmp2[ 0 ] + cpX ) % 1, ( tmp2[ 1 ] + cpY ) % 1, filter, filterRadius, jitterScale, tmp2 );
			jitterX = tmp2[ 0 ];
			jitterY = tmp2[ 1 ];

		}

		// Aperture sample — strictly (0, 0) at 1 sample so single-sample renders stay pinhole-locked
		let apertureX = 0;
		let apertureY = 0;

		if ( totalSamples > 1 ) {

			latticeSample( latticeIndex, totalSamples, 5, tmp2 );
			sampleAperture( ( tmp2[ 0 ] + cpApU ) % 1, ( tmp2[ 1 ] + cpApV ) % 1, apertureOpts, ap2 );
			apertureX = ap2[ 0 ];
			apertureY = ap2[ 1 ];

		}

		// Mirrored from frame to frame: a shift would move the center of the light
		latticeSample( latticeIndex, totalSamples, 7, tmp2 );
		const lightU = cpLightU < 0.5 ? tmp2[ 0 ] : 1 - tmp2[ 0 ];
		const lightV = cpLightV < 0.5 ? tmp2[ 1 ] : 1 - tmp2[ 1 ];

		samples.push( {
			sampleIndex: i,
			temporalIndex: Math.floor( i / spatialSamples ),
			spatialIndex: i % spatialSamples,
			latticeIndex,
			frameOffset,
			shutterWeight: 1,
			filterWeight: 1,
			weight: 1 / totalSamples,
			jitterX,
			jitterY,
			apertureX,
			apertureY,
			lightU,
			lightV,
			seed: ( baseSeed ^ Math.imul( frameIndex + 1, 0x85EBCA6B ) ^ Math.imul( i + 1, 0xC2B2AE35 ) ) >>> 0
		} );

	}

	// Zero-center camera AA jitter and aperture offsets so the weighted optical center is exact (0, 0)
	if ( zeroCenter && totalSamples > 1 ) {

		let meanJitX = 0;
		let meanJitY = 0;
		let meanApX = 0;
		let meanApY = 0;

		for ( let i = 0; i < samples.length; i ++ ) {

			const sample = samples[ i ];
			const w = sample.weight;
			meanJitX += sample.jitterX * w;
			meanJitY += sample.jitterY * w;
			meanApX += sample.apertureX * w;
			meanApY += sample.apertureY * w;

		}

		for ( let i = 0; i < samples.length; i ++ ) {

			const sample = samples[ i ];
			sample.jitterX -= meanJitX;
			sample.jitterY -= meanJitY;
			sample.apertureX -= meanApX;
			sample.apertureY -= meanApY;

		}

	}

	return samples;

}

export {
	mulberry32,
	halton,
	r2Sequence,
	latticeSample,
	blackmanHarris1D,
	reconstructionWeight,
	sampleReconstructionFilter,
	sampleDiskConcentric,
	sampleAperture,
	shutterWeight,
	buildSampleSchedule
};
