/**
 * Reads the pixels of textures on the CPU, for `WebGPUPathTracer.js` and `IrradianceProbeVolume.js`.
 *
 * @module TexturePixels
 */

import { MirroredRepeatWrapping, RepeatWrapping, SRGBColorSpace } from 'three';
import { wasmSquarePicture } from '../wasm/RustyWasmCore.js';

const COLORS_SIZE = 64; // so many pixels along a side are enough for the colours of triangles
const SAMPLES = 16; // points of a triangle that triangleTextureColor() looks at
const MOST_SHRINK = 8; // larger pictures are shrunk by the canvas first

const _texturePixels = new WeakMap(); // see readTexturePixels()
const _textureColors = new WeakMap(); // see readTextureColors()
let _curve = null; // see _sRGBCurve()

/**
 * Keeps a number between two others.
 *
 * @private
 * @param {number} v - The number.
 * @param {number} lo - The lowest result.
 * @param {number} hi - The highest result.
 * @return {number} The number, or the limit that it passes.
 */
function _clamp( v, lo, hi ) {

	return v < lo ? lo : ( v > hi ? hi : v );

}

/**
 * Decodes an IEEE-754 binary16 (float16) `u16` value into a JS number.
 *
 * @param {number} h - Unsigned 16-bit half-float bits.
 * @return {number} Decoded float32 value.
 */
function float16ToFloat32( h ) {

	const sign = ( h & 0x8000 ) ? - 1.0 : 1.0;
	const exp = ( h >>> 10 ) & 0x1f;
	const frac = h & 0x3ff;

	if ( exp === 0 ) {

		return sign * Math.pow( 2, - 14 ) * ( frac / 1024.0 );

	}

	if ( exp === 31 ) return 0.0;
	return sign * Math.pow( 2, exp - 15 ) * ( 1.0 + frac / 1024.0 );

}

/**
 * The light of each of the 256 values of an sRGB colour, and the light where the next value begins.
 *
 * @private
 * @return {Float32Array} 512 numbers.
 */
function _sRGBCurve() {

	if ( _curve === null ) {

		_curve = new Float32Array( 512 );
		const light = ( value ) => value <= 0.04045 ? value / 12.92 : Math.pow( ( value + 0.055 ) / 1.055, 2.4 );

		for ( let i = 0; i < 256; i ++ ) {

			_curve[ i ] = light( i / 255 );
			_curve[ 256 + i ] = light( ( i + 0.5 ) / 255 );

		}

	}

	return _curve;

}

/**
 * The pixels of a row or column of a picture that make up each pixel of the result. A result with fewer pixels gets the
 * average of all below it, a larger one mixes the nearest two.
 *
 * @private
 * @param {number} size - The number of pixels of the result.
 * @param {number} source - The number of pixels of the picture.
 * @return {Array<{ first: number, last: number, low: number, high: number, scale: number }>} The first and last pixel, the
 * share of both, and the share of each pixel between them.
 */
function _spans( size, source ) {

	const step = source / size;

	return Array.from( { length: size }, ( _, i ) => {

		if ( source > size ) {

			const from = i * step, to = ( i + 1 ) * step;
			const first = Math.floor( from ), last = Math.min( Math.ceil( to ), source ) - 1;
			return { first, last, low: ( first + 1 - from ) / step, high: ( to - last ) / step, scale: 1 / step };

		}

		const at = Math.max( ( i + 0.5 ) * step - 0.5, 0 );
		const first = Math.floor( at ), share = at - first;
		if ( share === 0 || first + 1 >= source ) return { first, last: first, low: 1, high: 0, scale: 1 };
		return { first, last: first + 1, low: 1 - share, high: share, scale: 1 };

	} );

}

/**
 * Scales a picture to a square of `size` by `size` pixels.
 *
 * @private
 * @param {TypedArray} src - The pixels.
 * @param {number} width - The width of the picture.
 * @param {number} height - The height of the picture.
 * @param {number} size - The width and height of the result.
 * @param {boolean} flipY - Whether the first row of the picture is the last one of the result.
 * @param {boolean} curved - Whether the colours are sRGB. They are mixed as light then.
 * @return {Uint8Array} RGBA8 pixels.
 */
function _squarePicture( src, width, height, size, flipY, curved ) {

	const stride = Math.max( 1, Math.round( src.length / ( width * height ) ) );
	const isBytes = src instanceof Uint8Array || src instanceof Uint8ClampedArray;
	const curve = curved && isBytes ? _sRGBCurve() : null;

	if ( stride === 4 && isBytes ) {

		const square = wasmSquarePicture( src, width, height, size, flipY, curve );
		if ( square !== null ) return square;

	}

	const columns = _spans( size, width );
	const rows = _spans( size, height );
	const sums = new Float64Array( width * 4 );
	const out = new Uint8Array( size * size * 4 );

	for ( let y = 0; y < size; y ++ ) {

		const row = rows[ y ];
		sums.fill( 0 );

		for ( let at = row.first; at <= row.last; at ++ ) {

			const weight = at === row.first ? row.low : ( at === row.last ? row.high : row.scale );

			for ( let x = 0; x < width; x ++ ) {

				const i = ( at * width + x ) * stride;

				for ( let c = 0; c < 4; c ++ ) {

					let value = 255;

					if ( c < stride || c < 3 ) {

						value = src[ i + ( c < stride ? c : 0 ) ];
						if ( src instanceof Float32Array ) value = _clamp( value, 0, 1 ) * 255;
						else if ( src instanceof Uint16Array ) value = _clamp( float16ToFloat32( value ), 0, 1 ) * 255;
						else if ( curve !== null && c < 3 ) value = curve[ value ];

					}

					sums[ x * 4 + c ] += value * weight;

				}

			}

		}

		const to = ( flipY ? size - 1 - y : y ) * size;

		for ( let x = 0; x < size; x ++ ) {

			const { first, last, low, high, scale } = columns[ x ];

			for ( let c = 0; c < 4; c ++ ) {

				let value = 0;
				for ( let i = first + 1; i < last; i ++ ) value += sums[ i * 4 + c ];
				value = value * scale + sums[ first * 4 + c ] * low;
				if ( last > first ) value += sums[ last * 4 + c ] * high;

				if ( curve !== null && c < 3 ) {

					// The value is about 255 times the square root of the light
					const light = value;
					value = Math.min( Math.floor( Math.sqrt( light ) * 255 ), 255 );
					while ( value > 0 && curve[ 255 + value ] > light ) value --;
					while ( value < 255 && curve[ 256 + value ] <= light ) value ++;

				}

				out[ ( to + x ) * 4 + c ] = _clamp( Math.round( value ), 0, 255 );

			}

		}

	}

	return out;

}

/**
 * Extracts and resamples a Three.js `Texture` (browser `HTMLImageElement`/`Canvas`/`ImageBitmap`
 * or headless `DataTexture`) into a tightly packed `size x size` RGBA8 `Uint8Array` aligned to
 * standard bottom-up Three.js UV space (so WebGPU `textureSampleLevel` matches `MeshPhysicalMaterial`).
 *
 * @private
 * @param {?Object} tex - Three.js `Texture` or `null`.
 * @param {number} size - Square target resolution (e.g. `512`).
 * @return {?Uint8Array} Packed `size * size * 4` RGBA8 buffer, or `null` if texture has no readable pixels.
 */
function _readPixels( tex, size ) {

	if ( ! tex || ! tex.image ) return null;
	const img = tex.image;
	const sz = Math.max( 2, Math.floor( size ) );
	const curved = tex.colorSpace === SRGBColorSpace;

	// 1. Typed-array backed DataTexture / ImageData (works identically in Node.js and Browser!)
	if ( img.data && typeof img.width === 'number' && typeof img.height === 'number' && img.width > 0 && img.height > 0 ) {

		return _squarePicture( img.data, Math.floor( img.width ), Math.floor( img.height ), sz, tex.flipY === true, curved );

	}

	// 2. Browser image / canvas / ImageBitmap source
	if ( typeof document !== 'undefined' || typeof OffscreenCanvas !== 'undefined' ) {

		try {

			// The canvas mixes sRGB values as they are, and skips pixels, so it only shrinks very large pictures
			const most = sz * MOST_SHRINK;
			const width = Math.max( 1, Math.min( most, img.naturalWidth || img.videoWidth || img.width || sz ) );
			const height = Math.max( 1, Math.min( most, img.naturalHeight || img.videoHeight || img.height || sz ) );
			const canvas = typeof OffscreenCanvas !== 'undefined'
				? new OffscreenCanvas( width, height )
				: document.createElement( 'canvas' );
			canvas.width = width;
			canvas.height = height;
			const ctx = canvas.getContext( '2d', { willReadFrequently: true } );
			if ( ! ctx ) return null;

			ctx.imageSmoothingQuality = 'high';
			ctx.drawImage( img, 0, 0, width, height );

			// Three.js UV origin is bottom-left; standard TextureLoader sets flipY=true.
			// Flip vertically so texel y=0 corresponds to UV v=0 in WebGPU!
			return _squarePicture( ctx.getImageData( 0, 0, width, height ).data, width, height, sz, tex.flipY !== false, curved );

		} catch {

			return null;

		}

	}

	return null;

}

/**
 * Like `_readPixels()`, but keeps the pixels until the texture changes (`needsUpdate`), so that a scene that
 * is extracted for each frame of an animation reads its textures once.
 *
 * @param {?Object} tex - Three.js `Texture` or `null`.
 * @param {number} size - Square target resolution (e.g. `512`).
 * @return {?Uint8Array} Packed `size * size * 4` RGBA8 buffer, or `null` if texture has no readable pixels.
 */
function readTexturePixels( tex, size ) {

	if ( ! tex || ! ( tex.version > 0 ) ) return _readPixels( tex, size );

	const { image, version, flipY, colorSpace } = tex, sourceVersion = tex.source ? tex.source.version : 0;
	const known = _texturePixels.get( tex );
	if ( known && known.image === image && known.version === version && known.sourceVersion === sourceVersion && known.flipY === flipY && known.colorSpace === colorSpace && known.size === size ) return known.pixels;

	const pixels = _readPixels( tex, size );
	_texturePixels.set( tex, { image, version, sourceVersion, flipY, colorSpace, size, pixels } );
	return pixels;

}

/**
 * Reads a small copy of a texture in linear light, for `triangleTextureColor()`.
 *
 * @param {?Object} tex - Three.js `Texture` or `null`.
 * @return {?{ pixels: Float32Array, average: Array<number> }} Red, green and blue of each pixel and of all of them, or
 * `null` when the texture has no readable pixels.
 */
function readTextureColors( tex ) {

	const known = tex && tex.version > 0 ? _textureColors.get( tex ) : undefined;
	if ( known && known.version === tex.version && known.image === tex.image && known.colorSpace === tex.colorSpace ) return known.colors;

	const bytes = tex ? _readPixels( tex, COLORS_SIZE ) : null;
	if ( bytes === null ) return null;

	const pixels = new Float32Array( COLORS_SIZE * COLORS_SIZE * 3 );
	const average = [ 0, 0, 0 ];
	const curve = tex.colorSpace === SRGBColorSpace ? _sRGBCurve() : null;

	for ( let i = 0; i < pixels.length; i ++ ) {

		const value = bytes[ Math.floor( i / 3 ) * 4 + i % 3 ];
		pixels[ i ] = curve !== null ? curve[ value ] : value / 255;
		average[ i % 3 ] += pixels[ i ] / ( COLORS_SIZE * COLORS_SIZE );

	}

	const colors = { pixels, average };
	_textureColors.set( tex, { version: tex.version, image: tex.image, colorSpace: tex.colorSpace, colors } );
	return colors;

}

/**
 * The column or row of `readTextureColors()` for a texture coordinate.
 *
 * @private
 * @param {number} at - The texture coordinate.
 * @param {number} wrapping - What the texture does outside of 0 to 1.
 * @return {number} The column or row.
 */
function _pixelAt( at, wrapping ) {

	let place = at;
	if ( wrapping === RepeatWrapping ) place = at - Math.floor( at );
	else if ( wrapping === MirroredRepeatWrapping ) place = 1 - Math.abs( at - 2 * Math.floor( at / 2 ) - 1 );
	return _clamp( Math.floor( place * COLORS_SIZE ), 0, COLORS_SIZE - 1 ) || 0;

}

/**
 * The average colour of a texture on a triangle. A triangle that shows a large part of the texture, or repeats it, gets
 * the average of the whole texture.
 *
 * @param {Object} tex - Three.js `Texture`.
 * @param {{ pixels: Float32Array, average: Array<number> }} colors - The result of `readTextureColors()` for it.
 * @param {Array<number>} uvs - The texture coordinates of the three corners.
 * @return {Array<number>} Red, green and blue in linear light.
 */
function triangleTextureColor( tex, colors, uvs ) {

	const m = tex.matrix.elements;
	const [ au, av, bu, bv, cu, cv ] = [ 0, 2, 4 ].flatMap( ( i ) => [
		m[ 0 ] * uvs[ i ] + m[ 3 ] * uvs[ i + 1 ] + m[ 6 ],
		m[ 1 ] * uvs[ i ] + m[ 4 ] * uvs[ i + 1 ] + m[ 7 ]
	] );

	if ( ! ( Math.abs( ( bu - au ) * ( cv - av ) - ( bv - av ) * ( cu - au ) ) < 0.5 ) ) return colors.average;

	const color = [ 0, 0, 0 ];

	for ( let i = 0; i < SAMPLES; i ++ ) {

		// Points that are spread evenly over the triangle
		let b = ( i + 0.5 ) / SAMPLES, c = ( i * 0.6180339887498949 + 0.5 ) % 1;
		if ( b + c > 1 ) [ b, c ] = [ 1 - b, 1 - c ];

		const x = _pixelAt( au + ( bu - au ) * b + ( cu - au ) * c, tex.wrapS );
		const y = _pixelAt( av + ( bv - av ) * b + ( cv - av ) * c, tex.wrapT );
		for ( let k = 0; k < 3; k ++ ) color[ k ] += colors.pixels[ ( y * COLORS_SIZE + x ) * 3 + k ] / SAMPLES;

	}

	return color;

}

export { float16ToFloat32, readTextureColors, readTexturePixels, triangleTextureColor };
