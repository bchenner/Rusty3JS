import {
	Data3DTexture,
	NearestFilter,
	RepeatWrapping,
	RGBAFormat,
	UnsignedByteType
} from 'three/webgpu';
import {
	dot,
	float,
	floor,
	fract,
	mod,
	screenCoordinate,
	screenSize,
	screenUV,
	texture3D,
	uniform,
	vec2,
	vec3
} from 'three/tsl';

const _DEFAULT_SIZE = 64;
const _DEFAULT_DEPTH = 16;
const _DEFAULT_SEED = 42;
const _HISTOGRAM_BINS = 512;
const _INV_UINT32 = 1.0 / 4294967296.0;

// Plastic-constant R2 quasi-random 2D lattice generators (Roberts 2018)
const _R2_ALPHA_X = 0.7548776662466927;
const _R2_ALPHA_Y = 0.5698402909980532;

// Module-scoped singletons for the default (64, 16, 42) tile and 3D texture
let _cachedDefaultTile = null;
let _cachedDefaultTexture = null;

/**
 * Separable 3-tap toroidal horizontal low-pass filter (`[ 0.25, 0.5, 0.25 ]`).
 *
 * @private
 * @param {Float32Array} src - Source 3D scalar volume.
 * @param {Float32Array} dst - Destination 3D scalar volume.
 * @param {number} size - Spatial tile width and height.
 * @param {number} depth - Temporal slice count.
 */
function _blurPassX( src, dst, size, depth ) {

	const sliceCount = size * size;

	if ( size <= 1 ) {

		dst.set( src );
		return;

	}

	for ( let t = 0; t < depth; t ++ ) {

		const sliceBase = t * sliceCount;

		for ( let y = 0; y < size; y ++ ) {

			const row = sliceBase + y * size;
			const end = row + size - 1;

			dst[ row ] = 0.25 * src[ end ] + 0.5 * src[ row ] + 0.25 * src[ row + 1 ];

			for ( let i = row + 1; i < end; i ++ ) {

				dst[ i ] = 0.25 * src[ i - 1 ] + 0.5 * src[ i ] + 0.25 * src[ i + 1 ];

			}

			dst[ end ] = 0.25 * src[ end - 1 ] + 0.5 * src[ end ] + 0.25 * src[ row ];

		}

	}

}

/**
 * Separable 3-tap toroidal vertical low-pass filter (`[ 0.25, 0.5, 0.25 ]`).
 *
 * @private
 * @param {Float32Array} src - Horizontally blurred volume.
 * @param {Float32Array} dst - 2D spatially blurred volume.
 * @param {number} size - Spatial tile width and height.
 * @param {number} depth - Temporal slice count.
 * @param {Int32Array} prevS - Wrapped `(y - 1)` indices.
 * @param {Int32Array} nextS - Wrapped `(y + 1)` indices.
 */
function _blurPassY( src, dst, size, depth, prevS, nextS ) {

	const sliceCount = size * size;

	if ( size <= 1 ) {

		dst.set( src );
		return;

	}

	for ( let t = 0; t < depth; t ++ ) {

		const sliceBase = t * sliceCount;

		for ( let y = 0; y < size; y ++ ) {

			const ym = sliceBase + prevS[ y ] * size;
			const yc = sliceBase + y * size;
			const yp = sliceBase + nextS[ y ] * size;

			for ( let x = 0; x < size; x ++ ) {

				dst[ yc + x ] = 0.25 * src[ ym + x ] + 0.5 * src[ yc + x ] + 0.25 * src[ yp + x ];

			}

		}

	}

}

/**
 * Subtracts combined 2D spatial and 1D temporal low-pass energy from `field` to suppress
 * low-frequency spatiotemporal energy (Wolfe et al. STBN spectral shaping).
 *
 * @private
 * @param {Float32Array} field - Current zero-mean scalar field.
 * @param {Float32Array} spatialBlur - 2D spatially blurred field.
 * @param {Float32Array} outHP - High-pass output buffer.
 * @param {number} size - Spatial tile dimension.
 * @param {number} depth - Temporal slice count.
 * @param {Int32Array} prevD - Wrapped `(t - 1) * size * size` offsets.
 * @param {Int32Array} nextD - Wrapped `(t + 1) * size * size` offsets.
 * @param {number} wSpatial - Spatial low-pass suppression weight.
 * @param {number} wTemporal - Temporal low-pass suppression weight.
 * @param {Float64Array} rangeOut - Two-element `[ min, max ]` output buffer.
 */
function _highPassSubtract( field, spatialBlur, outHP, size, depth, prevD, nextD, wSpatial, wTemporal, rangeOut ) {

	const sliceCount = size * size;
	let minV = Infinity;
	let maxV = - Infinity;

	for ( let t = 0; t < depth; t ++ ) {

		const tc = t * sliceCount;
		const tm = prevD[ t ];
		const tp = nextD[ t ];

		for ( let i = 0; i < sliceCount; i ++ ) {

			const idx = tc + i;
			const v0 = field[ idx ];
			const blurT = 0.25 * field[ tm + i ] + 0.5 * v0 + 0.25 * field[ tp + i ];
			const hp = v0 - wSpatial * spatialBlur[ idx ] - wTemporal * blurT;

			outHP[ idx ] = hp;
			if ( hp < minV ) minV = hp;
			if ( hp > maxV ) maxV = hp;

		}

	}

	rangeOut[ 0 ] = minV;
	rangeOut[ 1 ] = maxV;

}

/**
 * O(N) counting-histogram CDF rank equalization that restores an exact uniform `[0, 1]`
 * marginal distribution while preserving negative spatiotemporal correlations (Gaussian copula).
 *
 * @private
 * @param {Float32Array} hp - High-pass scalar field.
 * @param {Float32Array} nextField - Output zero-mean field for subsequent iterations.
 * @param {Uint8Array} outRGBA - Interleaved RGBA `Uint8Array` destination.
 * @param {number} channelOffset - Byte channel offset (`0..3`).
 * @param {number} totalVoxels - Total voxel count (`size * size * depth`).
 * @param {number} minV - Minimum value in `hp`.
 * @param {number} maxV - Maximum value in `hp`.
 * @param {Int32Array} hist - Reusable histogram buffer.
 * @param {Float32Array} cdf - Reusable CDF lookup table.
 * @param {boolean} writeOutput - When `true`, quantizes directly into `outRGBA`.
 */
function _equalizeUniformCDF( hp, nextField, outRGBA, channelOffset, totalVoxels, minV, maxV, hist, cdf, writeOutput ) {

	const bins = hist.length;
	const maxBin = bins - 1;
	hist.fill( 0 );

	const range = maxV - minV;
	const scale = maxBin / ( range > 1e-7 ? range : 1e-7 );

	for ( let i = 0; i < totalVoxels; i ++ ) {

		let bin = ( ( hp[ i ] - minV ) * scale ) | 0;
		if ( bin < 0 ) bin = 0;
		else if ( bin > maxBin ) bin = maxBin;
		hist[ bin ] ++;

	}

	let acc = 0;
	const invTotal = 1.0 / totalVoxels;

	for ( let k = 0; k < bins; k ++ ) {

		const count = hist[ k ];
		cdf[ k ] = ( acc + 0.5 * count ) * invTotal;
		acc += count;

	}

	if ( writeOutput ) {

		for ( let i = 0; i < totalVoxels; i ++ ) {

			let bin = ( ( hp[ i ] - minV ) * scale ) | 0;
			if ( bin < 0 ) bin = 0;
			else if ( bin > maxBin ) bin = maxBin;
			outRGBA[ i * 4 + channelOffset ] = ( cdf[ bin ] * 255.0 + 0.5 ) | 0;

		}

	} else {

		for ( let i = 0; i < totalVoxels; i ++ ) {

			let bin = ( ( hp[ i ] - minV ) * scale ) | 0;
			if ( bin < 0 ) bin = 0;
			else if ( bin > maxBin ) bin = maxBin;
			nextField[ i ] = cdf[ bin ] - 0.5;

		}

	}

}

/**
 * Runs deterministic 2-pass 3D toroidal spectral blue-noise projection and CDF equalization
 * on an initialized zero-mean scalar field.
 *
 * @private
 * @param {Float32Array} field - Initialized scalar field in `[-0.5, 0.5]`.
 * @param {Float32Array} tmpA - Scratch buffer 1.
 * @param {Float32Array} tmpB - Scratch buffer 2.
 * @param {Int32Array} hist - Histogram scratch buffer.
 * @param {Float32Array} cdf - CDF scratch buffer.
 * @param {Float64Array} rangeOut - Two-element `[ min, max ]` scratch buffer.
 * @param {number} size - Spatial tile width and height.
 * @param {number} depth - Temporal slice count.
 * @param {Int32Array} prevS - Wrapped `(y - 1)` indices.
 * @param {Int32Array} nextS - Wrapped `(y + 1)` indices.
 * @param {Int32Array} prevD - Wrapped `(t - 1) * size * size` offsets.
 * @param {Int32Array} nextD - Wrapped `(t + 1) * size * size` offsets.
 * @param {Uint8Array} outRGBA - Destination RGBA buffer.
 * @param {number} channelOffset - Destination channel offset (`0..3`).
 */
function _relaxSTBNChannel(
	field,
	tmpA,
	tmpB,
	hist,
	cdf,
	rangeOut,
	size,
	depth,
	prevS,
	nextS,
	prevD,
	nextD,
	outRGBA,
	channelOffset
) {

	const totalVoxels = size * size * depth;
	const wSpatial = size > 1 ? 0.72 : 0.0;
	const wTemporal = depth > 1 ? 0.48 : 0.0;

	for ( let iter = 0; iter < 2; iter ++ ) {

		_blurPassX( field, tmpA, size, depth );
		_blurPassY( tmpA, tmpB, size, depth, prevS, nextS );
		_highPassSubtract( field, tmpB, tmpA, size, depth, prevD, nextD, wSpatial, wTemporal, rangeOut );
		_equalizeUniformCDF(
			tmpA,
			field,
			outRGBA,
			channelOffset,
			totalVoxels,
			rangeOut[ 0 ],
			rangeOut[ 1 ],
			hist,
			cdf,
			iter === 1
		);

	}

}

/**
 * Fills a scalar volume with deterministic xorshift32 zero-mean noise in `[-0.5, 0.5]`.
 *
 * @private
 * @param {Float32Array} dst - Output scalar volume.
 * @param {number} seed - Non-zero 32-bit unsigned seed.
 */
function _fillWhiteChannel( dst, seed ) {

	let s = ( seed >>> 0 ) || 1;
	const len = dst.length;

	for ( let i = 0; i < len; i ++ ) {

		s ^= s << 13;
		s ^= s >>> 17;
		s ^= s << 5;
		dst[ i ] = ( s >>> 0 ) * _INV_UINT32 - 0.5;

	}

}

/**
 * Fills a 2D stratified R2 quasi-random volume (`B` and `A` channels) scrambled deterministically
 * per slice so the pair forms a low-discrepancy 2D disk/hemisphere jitter distribution before
 * 3D toroidal spectral relaxation.
 *
 * @private
 * @param {Float32Array} dstU - First 2D component volume (`B`).
 * @param {Float32Array} dstV - Second 2D component volume (`A`).
 * @param {number} size - Spatial tile width and height.
 * @param {number} depth - Temporal slice count.
 * @param {number} seed - 32-bit unsigned seed.
 */
function _fillStratifiedPair2D( dstU, dstV, size, depth, seed ) {

	const sliceCount = size * size;
	let s = ( seed >>> 0 ) || 1;

	for ( let t = 0; t < depth; t ++ ) {

		const sliceBase = t * sliceCount;

		// Generate per-slice golden/R2 phase offsets
		s ^= s << 13;
		s ^= s >>> 17;
		s ^= s << 5;
		const phaseU = ( s >>> 0 ) * _INV_UINT32;

		s ^= s << 13;
		s ^= s >>> 17;
		s ^= s << 5;
		const phaseV = ( s >>> 0 ) * _INV_UINT32;

		// Fill exact R2 low-discrepancy 2D lattice on [0, 1)^2
		for ( let i = 0; i < sliceCount; i ++ ) {

			const u = ( phaseU + i * _R2_ALPHA_X ) % 1.0;
			const v = ( phaseV + i * _R2_ALPHA_Y ) % 1.0;
			dstU[ sliceBase + i ] = u - 0.5;
			dstV[ sliceBase + i ] = v - 0.5;

		}

		// Deterministic Fisher-Yates pair permutation preserves exact 2D stratification
		for ( let i = sliceCount - 1; i > 0; i -- ) {

			s ^= s << 13;
			s ^= s >>> 17;
			s ^= s << 5;
			const j = ( s >>> 0 ) % ( i + 1 );
			const idxA = sliceBase + i;
			const idxB = sliceBase + j;

			const tmpU = dstU[ idxA ];
			dstU[ idxA ] = dstU[ idxB ];
			dstU[ idxB ] = tmpU;

			const tmpV = dstV[ idxA ];
			dstV[ idxA ] = dstV[ idxB ];
			dstV[ idxB ] = tmpV;

		}

	}

}

/**
 * Generates a deterministic seamless 3D toroidal Spatiotemporal Blue Noise (STBN) tile
 * following Wolfe et al. (`arXiv:2112.09629`).
 *
 * Packs four RGBA channels per texel (`Uint8Array` in `[0, 255]`):
 * - `R`: Primary scalar STBN sequence.
 * - `G`: Decorrelated second scalar STBN sequence.
 * - `B`, `A`: 2D stratified spatiotemporal blue-noise pair for disk/hemisphere jitter.
 *
 * Results for the default `( size = 64, depth = 16, seed = 42 )` configuration are cached
 * as a module-scoped singleton unless `options.cache === false`.
 *
 * @param {Object} [options={}] - Tile synthesis parameters.
 * @param {number} [options.size=64] - Spatial tile width and height in texels.
 * @param {number} [options.depth=16] - Number of temporal slices.
 * @param {number} [options.seed=42] - Deterministic integer seed.
 * @param {boolean} [options.cache=true] - Reuse cached singleton for default `(64, 16, 42)`.
 * @return {{ data: Uint8Array, size: number, depth: number, seed: number }} Synthesized STBN volume descriptor.
 */
export function generateSTBNTile( options = {} ) {

	const opts = options || {};
	const rawSize = opts.size !== undefined ? Math.round( Number( opts.size ) ) : _DEFAULT_SIZE;
	const rawDepth = opts.depth !== undefined ? Math.round( Number( opts.depth ) ) : _DEFAULT_DEPTH;
	const rawSeed = opts.seed !== undefined ? Math.trunc( Number( opts.seed ) ) : _DEFAULT_SEED;

	const size = Number.isFinite( rawSize ) && rawSize >= 1 ? rawSize : _DEFAULT_SIZE;
	const depth = Number.isFinite( rawDepth ) && rawDepth >= 1 ? rawDepth : _DEFAULT_DEPTH;
	const seed = Number.isFinite( rawSeed ) ? rawSeed : _DEFAULT_SEED;
	const useCache = opts.cache !== false;

	const isDefault = size === _DEFAULT_SIZE && depth === _DEFAULT_DEPTH && seed === _DEFAULT_SEED;

	if ( isDefault && useCache && _cachedDefaultTile !== null ) {

		return _cachedDefaultTile;

	}

	const sliceCount = size * size;
	const totalVoxels = sliceCount * depth;

	const prevS = new Int32Array( size );
	const nextS = new Int32Array( size );

	for ( let i = 0; i < size; i ++ ) {

		prevS[ i ] = i === 0 ? size - 1 : i - 1;
		nextS[ i ] = i === size - 1 ? 0 : i + 1;

	}

	const prevD = new Int32Array( depth );
	const nextD = new Int32Array( depth );

	for ( let i = 0; i < depth; i ++ ) {

		prevD[ i ] = ( i === 0 ? depth - 1 : i - 1 ) * sliceCount;
		nextD[ i ] = ( i === depth - 1 ? 0 : i + 1 ) * sliceCount;

	}

	const field = new Float32Array( totalVoxels );
	const fieldV = new Float32Array( totalVoxels );
	const tmpA = new Float32Array( totalVoxels );
	const tmpB = new Float32Array( totalVoxels );
	const hist = new Int32Array( _HISTOGRAM_BINS );
	const cdf = new Float32Array( _HISTOGRAM_BINS );
	const rangeOut = new Float64Array( 2 );
	const data = new Uint8Array( totalVoxels * 4 );

	// Decorrelated deterministic 32-bit channel seeds derived via SplitMix/Murmur constants
	const baseSeed = ( ( seed >>> 0 ) ^ 0x9e3779b9 ) >>> 0;
	const seedR = Math.imul( baseSeed ^ ( baseSeed >>> 16 ), 0x85ebca6b ) >>> 0 || 1;
	const seedG = Math.imul( ( seedR ^ 0x27d4eb2d ) >>> 0, 0xc2b2ae35 ) >>> 0 || 3;
	const seedBA = Math.imul( ( seedG ^ 0x165667b1 ) >>> 0, 0x1b873593 ) >>> 0 || 7;

	// R: primary scalar STBN
	_fillWhiteChannel( field, seedR );
	_relaxSTBNChannel( field, tmpA, tmpB, hist, cdf, rangeOut, size, depth, prevS, nextS, prevD, nextD, data, 0 );

	// G: decorrelated second scalar STBN
	_fillWhiteChannel( field, seedG );
	_relaxSTBNChannel( field, tmpA, tmpB, hist, cdf, rangeOut, size, depth, prevS, nextS, prevD, nextD, data, 1 );

	// B & A: 2D stratified R2 spatiotemporal blue-noise pair
	_fillStratifiedPair2D( field, fieldV, size, depth, seedBA );
	_relaxSTBNChannel( field, tmpA, tmpB, hist, cdf, rangeOut, size, depth, prevS, nextS, prevD, nextD, data, 2 );
	_relaxSTBNChannel( fieldV, tmpA, tmpB, hist, cdf, rangeOut, size, depth, prevS, nextS, prevD, nextD, data, 3 );

	const result = { data, size, depth, seed };

	if ( isDefault && useCache ) {

		_cachedDefaultTile = result;

	}

	return result;

}

/**
 * Creates a seamless 3D toroidal Three.js `Data3DTexture` backed by {@link generateSTBNTile}.
 *
 * Uses `RGBAFormat`, `UnsignedByteType`, `NearestFilter`, `RepeatWrapping` on S/T/R,
 * and `generateMipmaps = false`. Caches the default `(64, 16, 42)` singleton unless
 * `options.cache === false` or custom dimensions/seed are supplied.
 *
 * @param {Object} [options={}] - Texture & tile parameters.
 * @param {number} [options.size=64] - Spatial tile width and height in texels.
 * @param {number} [options.depth=16] - Temporal slice count.
 * @param {number} [options.seed=42] - Deterministic integer seed.
 * @param {boolean} [options.cache=true] - Reuse cached singleton for default `(64, 16, 42)`.
 * @return {Data3DTexture} Seamless 3D STBN texture.
 */
export function createSTBNTexture( options = {} ) {

	const opts = options || {};
	const rawSize = opts.size !== undefined ? Math.round( Number( opts.size ) ) : _DEFAULT_SIZE;
	const rawDepth = opts.depth !== undefined ? Math.round( Number( opts.depth ) ) : _DEFAULT_DEPTH;
	const rawSeed = opts.seed !== undefined ? Math.trunc( Number( opts.seed ) ) : _DEFAULT_SEED;

	const size = Number.isFinite( rawSize ) && rawSize >= 1 ? rawSize : _DEFAULT_SIZE;
	const depth = Number.isFinite( rawDepth ) && rawDepth >= 1 ? rawDepth : _DEFAULT_DEPTH;
	const seed = Number.isFinite( rawSeed ) ? rawSeed : _DEFAULT_SEED;
	const useCache = opts.cache !== false;

	const isDefault = size === _DEFAULT_SIZE && depth === _DEFAULT_DEPTH && seed === _DEFAULT_SEED;

	if ( isDefault && useCache && _cachedDefaultTexture !== null ) {

		return _cachedDefaultTexture;

	}

	const tile = generateSTBNTile( { size, depth, seed, cache: useCache } );
	const tex = new Data3DTexture( tile.data, tile.size, tile.size, tile.depth );

	tex.name = 'BlueNoiseSTBN';
	tex.format = RGBAFormat;
	tex.type = UnsignedByteType;
	tex.minFilter = NearestFilter;
	tex.magFilter = NearestFilter;
	tex.wrapS = RepeatWrapping;
	tex.wrapT = RepeatWrapping;
	tex.wrapR = RepeatWrapping;
	tex.generateMipmaps = false;
	tex.needsUpdate = true;

	if ( isDefault && useCache ) {

		_cachedDefaultTexture = tex;

	}

	return tex;

}

/**
 * Pure TSL node function that samples a 3D Spatiotemporal Blue Noise (`STBN`) `Data3DTexture`
 * at exact pixel coordinates (`floor(screenUV * resolution)`) wrapped modulo `size` and
 * temporal slice `mod(floor(frameIndex), depth)` at explicit mip level `0`.
 *
 * Returns a `Node<vec4>` in `[0, 1]` containing `(scalarA, scalarB, disk2D.x, disk2D.y)`.
 * Emits zero `pow()` calls and is safe inside non-uniform WGSL control flow.
 *
 * @tsl
 * @function
 * @param {?Node<vec2>} [screenUVNode=screenUV] - Normalized screen UV node in `[0, 1]^2`.
 * @param {?(number|Node<float>)} [frameIndexNode=0] - Frame or temporal sub-sample index.
 * @param {Object} [options={}] - Sampling configuration.
 * @param {(Vector2|Array<number>|Node<vec2>)} [options.resolution] - Target pixel resolution (defaults to `screenSize`).
 * @param {(Data3DTexture|Texture3DNode)} [options.texture] - Explicit STBN 3D texture or `Texture3DNode`.
 * @param {number} [options.size] - Tile spatial dimension (defaults to texture width or `64`).
 * @param {number} [options.depth] - Tile temporal slice count (defaults to texture depth or `16`).
 * @param {number} [options.seed=42] - Seed used when synthesizing a non-default STBN texture.
 * @return {Node<vec4>} Sampled STBN RGBA vector in `[0, 1]`.
 */
export function sampleSTBN( screenUVNode, frameIndexNode, options = {} ) {

	const opts = options || {};
	const uvNode = screenUVNode !== undefined && screenUVNode !== null ? vec2( screenUVNode ) : screenUV;
	const frameNode = frameIndexNode !== undefined && frameIndexNode !== null ? float( frameIndexNode ) : float( 0.0 );

	let stbnTexNode;
	let tileSize = opts.size;
	let tileDepth = opts.depth;

	if ( opts.texture !== undefined && opts.texture !== null ) {

		if ( opts.texture.isTexture3DNode === true || opts.texture.isTextureNode === true ) {

			stbnTexNode = opts.texture;
			const img = opts.texture.value && opts.texture.value.image;
			if ( tileSize === undefined && img && typeof img.width === 'number' ) tileSize = img.width;
			if ( tileDepth === undefined && img && typeof img.depth === 'number' ) tileDepth = img.depth;

		} else {

			stbnTexNode = texture3D( opts.texture );
			const img = opts.texture.image;
			if ( tileSize === undefined && img && typeof img.width === 'number' ) tileSize = img.width;
			if ( tileDepth === undefined && img && typeof img.depth === 'number' ) tileDepth = img.depth;

		}

	} else {

		const stbnTex = createSTBNTexture( {
			size: tileSize,
			depth: tileDepth,
			seed: opts.seed
		} );
		stbnTexNode = texture3D( stbnTex );
		tileSize = stbnTex.image.width;
		tileDepth = stbnTex.image.depth;

	}

	const resolvedSize = Math.max( 1, Math.round( Number( tileSize !== undefined ? tileSize : _DEFAULT_SIZE ) ) );
	const resolvedDepth = Math.max( 1, Math.round( Number( tileDepth !== undefined ? tileDepth : _DEFAULT_DEPTH ) ) );

	let resNode;

	if ( opts.resolution !== undefined && opts.resolution !== null ) {

		if ( opts.resolution.isNode === true ) {

			resNode = vec2( opts.resolution );

		} else if ( opts.resolution.isVector2 === true ) {

			resNode = uniform( opts.resolution );

		} else if ( Array.isArray( opts.resolution ) ) {

			resNode = vec2(
				opts.resolution[ 0 ] !== undefined ? opts.resolution[ 0 ] : 1920.0,
				opts.resolution[ 1 ] !== undefined ? opts.resolution[ 1 ] : 1080.0
			);

		} else {

			resNode = vec2(
				opts.resolution.x !== undefined ? opts.resolution.x : 1920.0,
				opts.resolution.y !== undefined ? opts.resolution.y : 1080.0
			);

		}

	} else {

		resNode = screenSize;

	}

	const sizeFloat = float( resolvedSize );
	const depthFloat = float( resolvedDepth );

	const pixelCoord = floor( uvNode.mul( resNode ) );
	const tileXY = mod( pixelCoord, vec2( sizeFloat ) ).add( 0.5 ).div( sizeFloat );
	const sliceZ = mod( floor( frameNode ), depthFloat ).add( 0.5 ).div( depthFloat );
	const uvw = vec3( tileXY, sliceZ );

	return stbnTexNode.sample( uvw ).level( 0 );

}

/**
 * Analytical Interleaved Gradient Noise (Jorge Jimenez, Call of Duty: Advanced Warfare / UE5).
 *
 * Computes `fract( 52.9829189 * fract( dot( p + 5.588238 * frame, vec2( 0.06711056, 0.00583715 ) ) ) )`
 * as a zero-texture-fetch blue-noise-like fallback for spatiotemporal dithering.
 *
 * @tsl
 * @function
 * @param {?Node<vec2>} [pixelCoordNode=screenCoordinate.xy] - Pixel coordinates in screen space.
 * @param {?(number|Node<float>)} [frameIndexNode=null] - Optional temporal frame/sub-sample index.
 * @return {Node<float>} Analytical noise value in `[0, 1)`.
 */
export function interleavedGradientNoise( pixelCoordNode, frameIndexNode = null ) {

	const baseCoord = pixelCoordNode !== undefined && pixelCoordNode !== null
		? vec2( pixelCoordNode )
		: screenCoordinate.xy;

	const shiftedCoord = frameIndexNode !== undefined && frameIndexNode !== null
		? baseCoord.add( vec2( float( frameIndexNode ).mul( 5.588238 ) ) )
		: baseCoord;

	return fract( float( 52.9829189 ).mul( fract( dot( shiftedCoord, vec2( 0.06711056, 0.00583715 ) ) ) ) );

}
