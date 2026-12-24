/**
 * Reads the pixels of textures on the CPU, for `WebGPUPathTracer.js` and `IrradianceProbeVolume.js`.
 *
 * @module TexturePixels
 */

import { MirroredRepeatWrapping, RepeatWrapping, SRGBColorSpace } from 'three';
import { wasmSquarePicture } from '../wasm/RustyWasmCore.js';

const COLORS_SIZE = 64; // so many pixels along a side are enough for the colours of triangles
const SAMPLES = 16; // points of a triangle that triangleTextureColor() looks at

const _texturePixels = new WeakMap(); // see readTexturePixels()
const _textureColors = new WeakMap(); // see readTextureColors()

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

	// 1. Typed-array backed DataTexture / ImageData (works identically in Node.js and Browser!)
	if ( img.data && typeof img.width === 'number' && typeof img.height === 'number' && img.width > 0 && img.height > 0 ) {

		const srcW = Math.floor( img.width );
		const srcH = Math.floor( img.height );
		const src = img.data;
		const isFloat = src instanceof Float32Array;
		const isU16 = src instanceof Uint16Array;
		const stride = Math.max( 1, Math.round( src.length / ( srcW * srcH ) ) );
		const flipY = tex.flipY === true;

		// The copy of a big picture costs more than the few pixels of a small result
		if ( stride === 4 && ( src instanceof Uint8Array || src instanceof Uint8ClampedArray ) && sz * sz * 24 > srcW * srcH ) {

			const square = wasmSquarePicture( src, srcW, srcH, sz, flipY );
			if ( square !== null ) return square;

		}

		const out = new Uint8Array( sz * sz * 4 );

		for ( let y = 0; y < sz; y ++ ) {

			const v = ( y + 0.5 ) / sz;
			const srcYf = ( flipY ? ( 1.0 - v ) : v ) * srcH - 0.5;
			const y0 = _clamp( Math.floor( srcYf ), 0, srcH - 1 );
			const y1 = _clamp( y0 + 1, 0, srcH - 1 );
			const ty = _clamp( srcYf - y0, 0.0, 1.0 );

			for ( let x = 0; x < sz; x ++ ) {

				const u = ( x + 0.5 ) / sz;
				const srcXf = u * srcW - 0.5;
				const x0 = _clamp( Math.floor( srcXf ), 0, srcW - 1 );
				const x1 = _clamp( x0 + 1, 0, srcW - 1 );
				const tx = _clamp( srcXf - x0, 0.0, 1.0 );

				const i00 = ( y0 * srcW + x0 ) * stride;
				const i10 = ( y0 * srcW + x1 ) * stride;
				const i01 = ( y1 * srcW + x0 ) * stride;
				const i11 = ( y1 * srcW + x1 ) * stride;

				const o = ( y * sz + x ) * 4;

				for ( let c = 0; c < 4; c ++ ) {

					const ci = c < stride ? c : ( c === 3 ? - 1 : 0 );
					let val;

					if ( ci < 0 ) {

						val = 255;

					} else {

						let s00 = src[ i00 + ci ];
						let s10 = src[ i10 + ci ];
						let s01 = src[ i01 + ci ];
						let s11 = src[ i11 + ci ];

						if ( isFloat ) {

							s00 = _clamp( s00, 0.0, 1.0 ) * 255.0;
							s10 = _clamp( s10, 0.0, 1.0 ) * 255.0;
							s01 = _clamp( s01, 0.0, 1.0 ) * 255.0;
							s11 = _clamp( s11, 0.0, 1.0 ) * 255.0;

						} else if ( isU16 ) {

							s00 = _clamp( float16ToFloat32( s00 ), 0.0, 1.0 ) * 255.0;
							s10 = _clamp( float16ToFloat32( s10 ), 0.0, 1.0 ) * 255.0;
							s01 = _clamp( float16ToFloat32( s01 ), 0.0, 1.0 ) * 255.0;
							s11 = _clamp( float16ToFloat32( s11 ), 0.0, 1.0 ) * 255.0;

						}

						const top = s00 + ( s10 - s00 ) * tx;
						const bot = s01 + ( s11 - s01 ) * tx;
						val = Math.round( top + ( bot - top ) * ty );

					}

					out[ o + c ] = _clamp( val, 0, 255 );

				}

			}

		}

		return out;

	}

	// 2. Browser image / canvas / ImageBitmap source
	if ( typeof document !== 'undefined' || typeof OffscreenCanvas !== 'undefined' ) {

		try {

			const canvas = typeof OffscreenCanvas !== 'undefined'
				? new OffscreenCanvas( sz, sz )
				: document.createElement( 'canvas' );
			canvas.width = sz;
			canvas.height = sz;
			const ctx = canvas.getContext( '2d', { willReadFrequently: true } );
			if ( ! ctx ) return null;

			ctx.save();
			// Three.js UV origin is bottom-left; standard TextureLoader sets flipY=true.
			// Flip vertically on draw so texel y=0 corresponds to UV v=0 in WebGPU!
			if ( tex.flipY !== false ) {

				ctx.translate( 0, sz );
				ctx.scale( 1, - 1 );

			}

			ctx.drawImage( img, 0, 0, sz, sz );
			ctx.restore();
			const id = ctx.getImageData( 0, 0, sz, sz );
			return new Uint8Array( id.data.buffer, id.data.byteOffset, id.data.byteLength ).slice();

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

	const { image, version, flipY } = tex, sourceVersion = tex.source ? tex.source.version : 0;
	const known = _texturePixels.get( tex );
	if ( known && known.image === image && known.version === version && known.sourceVersion === sourceVersion && known.flipY === flipY && known.size === size ) return known.pixels;

	const pixels = _readPixels( tex, size );
	_texturePixels.set( tex, { image, version, sourceVersion, flipY, size, pixels } );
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
	const curved = tex.colorSpace === SRGBColorSpace;

	for ( let i = 0; i < pixels.length; i ++ ) {

		const value = bytes[ Math.floor( i / 3 ) * 4 + i % 3 ] / 255;
		pixels[ i ] = curved ? ( value <= 0.04045 ? value / 12.92 : Math.pow( ( value + 0.055 ) / 1.055, 2.4 ) ) : value;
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
