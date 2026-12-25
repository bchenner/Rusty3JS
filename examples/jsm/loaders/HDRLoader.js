import {
	DataTextureLoader,
	DataUtils,
	FloatType,
	HalfFloatType,
	LinearFilter,
	LinearSRGBColorSpace
} from 'three';
import { wasmHdrRows } from '../wasm/RustyWasmCore.js';

let _rgbeExpScale = null;
let _rgbeHalfLUT = null;
let _rgbeFloatLUT = null;

function getRGBEExpScale() {

	if ( _rgbeExpScale === null ) {

		_rgbeExpScale = new Float64Array( 256 );

		for ( let e = 0; e < 256; e ++ ) {

			_rgbeExpScale[ e ] = Math.pow( 2.0, e - 128.0 ) / 255.0;

		}

	}

	return _rgbeExpScale;

}

function getRGBEHalfLUT() {

	if ( _rgbeHalfLUT === null ) {

		const expScale = getRGBEExpScale();
		_rgbeHalfLUT = new Uint16Array( 65536 );

		for ( let e = 0; e < 256; e ++ ) {

			const scale = expScale[ e ];
			const base = e << 8;

			for ( let v = 0; v < 256; v ++ ) {

				_rgbeHalfLUT[ base | v ] = DataUtils.toHalfFloat( Math.min( v * scale, 65504 ) );

			}

		}

	}

	return _rgbeHalfLUT;

}

function getRGBEFloatLUT() {

	if ( _rgbeFloatLUT === null ) {

		const expScale = getRGBEExpScale();
		_rgbeFloatLUT = new Float32Array( 65536 );

		for ( let i = 0; i < 65536; i ++ ) _rgbeFloatLUT[ i ] = ( i & 255 ) * expScale[ i >> 8 ];

	}

	return _rgbeFloatLUT;

}

function convertScanlineHalf( scanline, w, out, offset, halfLUT ) {

	const w2 = w * 2;
	const w3 = w * 3;

	for ( let i = 0; i < w; i ++ ) {

		const eb = scanline[ i + w3 ] << 8;
		out[ offset ] = halfLUT[ eb | scanline[ i ] ];
		out[ offset + 1 ] = halfLUT[ eb | scanline[ i + w ] ];
		out[ offset + 2 ] = halfLUT[ eb | scanline[ i + w2 ] ];
		out[ offset + 3 ] = 15360;
		offset += 4;

	}

	return offset;

}

function convertScanlineFloat( scanline, w, out, offset, expScale ) {

	const w2 = w * 2;
	const w3 = w * 3;

	for ( let i = 0; i < w; i ++ ) {

		const scale = expScale[ scanline[ i + w3 ] ];
		out[ offset ] = scanline[ i ] * scale;
		out[ offset + 1 ] = scanline[ i + w ] * scale;
		out[ offset + 2 ] = scanline[ i + w2 ] * scale;
		out[ offset + 3 ] = 1;
		offset += 4;

	}

	return offset;

}

/**
 * A loader for the RGBE HDR texture format.
 *
 * ```js
 * const loader = new HDRLoader();
 * const envMap = await loader.loadAsync( 'textures/equirectangular/blouberg_sunrise_2_1k.hdr' );
 * envMap.mapping = THREE.EquirectangularReflectionMapping;
 *
 * scene.environment = envMap;
 * ```
 *
 * @augments DataTextureLoader
 * @three_import import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
 */
class HDRLoader extends DataTextureLoader {

	/**
     * Constructs a new RGBE/HDR loader.
     *
     * @param {LoadingManager} [manager] - The loading manager.
     */
	constructor( manager ) {

		super( manager );

		/**
         * The texture type.
         *
         * @type {(HalfFloatType|FloatType)}
         * @default HalfFloatType
         */
		this.type = HalfFloatType;

	}

	/**
     * Parses the given RGBE texture data.
     *
     * @param {ArrayBuffer} buffer - The raw texture data.
     * @return {DataTextureLoader~TexData} An object representing the parsed texture data.
     */
	parse( buffer ) {

		// adapted from http://www.graphics.cornell.edu/~bjw/rgbe.html

		const
			/* default error routine.  change this to change error handling */
			rgbe_read_error = 1,
			rgbe_write_error = 2,
			rgbe_format_error = 3,
			rgbe_memory_error = 4,
			rgbe_error = function ( rgbe_error_code, msg ) {

				switch ( rgbe_error_code ) {

					case rgbe_read_error: throw new Error( 'THREE.HDRLoader: Read Error: ' + ( msg || '' ) );
					case rgbe_write_error: throw new Error( 'THREE.HDRLoader: Write Error: ' + ( msg || '' ) );
					case rgbe_format_error: throw new Error( 'THREE.HDRLoader: Bad File Format: ' + ( msg || '' ) );
					default:
					case rgbe_memory_error: throw new Error( 'THREE.HDRLoader: Memory Error: ' + ( msg || '' ) );

				}

			},

			/* offsets to red, green, and blue components in a data (float) pixel */
			//RGBE_DATA_RED = 0,
			//RGBE_DATA_GREEN = 1,
			//RGBE_DATA_BLUE = 2,

			/* number of floats per pixel, use 4 since stored in rgba image format */
			//RGBE_DATA_SIZE = 4,

			/* flags indicating which fields in an rgbe_header_info are valid */
			RGBE_VALID_PROGRAMTYPE = 1,
			RGBE_VALID_FORMAT = 2,
			RGBE_VALID_DIMENSIONS = 4,

			NEWLINE = '\n',

			fgets = function ( buffer, lineLimit, consume ) {

				const chunkSize = 128;

				lineLimit = ! lineLimit ? 1024 : lineLimit;
				let p = buffer.pos,
					i = - 1, len = 0, s = '',
					chunk = String.fromCharCode.apply( null, new Uint16Array( buffer.subarray( p, p + chunkSize ) ) );

				while ( ( 0 > ( i = chunk.indexOf( NEWLINE ) ) ) && ( len < lineLimit ) && ( p < buffer.byteLength ) ) {

					s += chunk; len += chunk.length;
					p += chunkSize;
					chunk = String.fromCharCode.apply( null, new Uint16Array( buffer.subarray( p, p + chunkSize ) ) );

				}

				if ( - 1 < i ) {

					/*for (i=l-1; i>=0; i--) {
                        byteCode = m.charCodeAt(i);
                        if (byteCode > 0x7f && byteCode <= 0x7ff) byteLen++;
                        else if (byteCode > 0x7ff && byteCode <= 0xffff) byteLen += 2;
                        if (byteCode >= 0xDC00 && byteCode <= 0xDFFF) i--; //trail surrogate
                    }*/
					if ( false !== consume ) buffer.pos += len + i + 1;
					return s + chunk.slice( 0, i );

				}

				return false;

			},

			/* minimal header reading.  modify if you want to parse more information */
			RGBE_ReadHeader = function ( buffer ) {


				// regexes to parse header info fields
				const magic_token_re = /^#\?(\S+)/,
					gamma_re = /^\s*GAMMA\s*=\s*(\d+(\.\d+)?)\s*$/,
					exposure_re = /^\s*EXPOSURE\s*=\s*(\d+(\.\d+)?)\s*$/,
					format_re = /^\s*FORMAT=(\S+)\s*$/,
					dimensions_re = /^\s*\-Y\s+(\d+)\s+\+X\s+(\d+)\s*$/,

					// RGBE format header struct
					header = {

						valid: 0, /* indicate which fields are valid */

						string: '', /* the actual header string */

						comments: '', /* comments found in header */

						programtype: 'RGBE', /* listed at beginning of file to identify it after "#?". defaults to "RGBE" */

						format: '', /* RGBE format, default 32-bit_rle_rgbe */

						gamma: 1.0, /* image has already been gamma corrected with given gamma. defaults to 1.0 (no correction) */

						exposure: 1.0, /* a value of 1.0 in an image corresponds to <exposure> watts/steradian/m^2. defaults to 1.0 */

						width: 0, height: 0 /* image dimensions, width/height */

					};

				let line, match;

				if ( buffer.pos >= buffer.byteLength || ! ( line = fgets( buffer ) ) ) {

					rgbe_error( rgbe_read_error, 'no header found' );

				}

				/* if you want to require the magic token then uncomment the next line */
				if ( ! ( match = line.match( magic_token_re ) ) ) {

					rgbe_error( rgbe_format_error, 'bad initial token' );

				}

				header.valid |= RGBE_VALID_PROGRAMTYPE;
				header.programtype = match[ 1 ];
				header.string += line + '\n';

				while ( true ) {

					line = fgets( buffer );
					if ( false === line ) break;
					header.string += line + '\n';

					if ( '#' === line.charAt( 0 ) ) {

						header.comments += line + '\n';
						continue; // comment line

					}

					if ( match = line.match( gamma_re ) ) {

						header.gamma = parseFloat( match[ 1 ] );

					}

					if ( match = line.match( exposure_re ) ) {

						header.exposure = parseFloat( match[ 1 ] );

					}

					if ( match = line.match( format_re ) ) {

						header.valid |= RGBE_VALID_FORMAT;
						header.format = match[ 1 ];//'32-bit_rle_rgbe';

					}

					if ( match = line.match( dimensions_re ) ) {

						header.valid |= RGBE_VALID_DIMENSIONS;
						header.height = parseInt( match[ 1 ], 10 );
						header.width = parseInt( match[ 2 ], 10 );

					}

					if ( ( header.valid & RGBE_VALID_FORMAT ) && ( header.valid & RGBE_VALID_DIMENSIONS ) ) break;

				}

				if ( ! ( header.valid & RGBE_VALID_FORMAT ) ) {

					rgbe_error( rgbe_format_error, 'missing format specifier' );

				}

				if ( ! ( header.valid & RGBE_VALID_DIMENSIONS ) ) {

					rgbe_error( rgbe_format_error, 'missing image size specifier' );

				}

				return header;

			},

			RGBE_ReadPixels_RLE = function ( buffer, w, h, destArray, isHalfFloat ) {

				const scanline_width = w;

				if (
				// run length encoding is not allowed so read flat
					( ( scanline_width < 8 ) || ( scanline_width > 0x7fff ) ) ||
                    // this file is not run length encoded
                    ( ( 2 !== buffer[ 0 ] ) || ( 2 !== buffer[ 1 ] ) || ( buffer[ 2 ] & 0x80 ) )
				) {

					// return the flat buffer
					return null;

				}

				if ( scanline_width !== ( ( buffer[ 2 ] << 8 ) | buffer[ 3 ] ) ) {

					rgbe_error( rgbe_format_error, 'wrong scanline width' );

				}

				const totalLen = 4 * w * h;

				if ( ! totalLen ) {

					rgbe_error( rgbe_memory_error, 'unable to allocate buffer space' );

				}

				const out = destArray;

				// a damaged file is read again below, which reports the error
				if ( out !== null && wasmHdrRows( buffer, isHalfFloat ? getRGBEHalfLUT() : getRGBEFloatLUT(), out, scanline_width ) ) return out;

				const expScale = isHalfFloat ? null : getRGBEExpScale();
				const halfLUT = isHalfFloat ? getRGBEHalfLUT() : null;

				let offset = 0, pos = 0;

				const ptr_end = 4 * scanline_width;
				const byteLength = buffer.byteLength;
				const scanline_buffer = new Uint8Array( ptr_end );
				let num_scanlines = h;

				// read in each successive scanline
				while ( ( num_scanlines > 0 ) && ( pos < byteLength ) ) {

					if ( pos + 4 > byteLength ) {

						rgbe_error( rgbe_read_error );

					}

					const b0 = buffer[ pos ++ ];
					const b1 = buffer[ pos ++ ];
					const b2 = buffer[ pos ++ ];
					const b3 = buffer[ pos ++ ];

					if ( ( 2 !== b0 ) || ( 2 !== b1 ) || ( ( ( b2 << 8 ) | b3 ) !== scanline_width ) ) {

						rgbe_error( rgbe_format_error, 'bad rgbe scanline format' );

					}

					// read each of the four channels for the scanline into the buffer
					// first red, then green, then blue, then exponent
					let ptr = 0, count;

					while ( ( ptr < ptr_end ) && ( pos < byteLength ) ) {

						count = buffer[ pos ++ ];
						const isEncodedRun = count > 128;
						if ( isEncodedRun ) count -= 128;

						if ( ( 0 === count ) || ( ptr + count > ptr_end ) ) {

							rgbe_error( rgbe_format_error, 'bad scanline data' );

						}

						if ( isEncodedRun ) {

							// a (encoded) run of the same value
							scanline_buffer.fill( buffer[ pos ++ ], ptr, ptr + count );
							ptr += count;

						} else {

							// a literal-run
							if ( pos + count <= byteLength ) {

								for ( let i = 0; i < count; i ++ ) {

									scanline_buffer[ ptr + i ] = buffer[ pos + i ];

								}

							} else {

								scanline_buffer.set( buffer.subarray( pos, pos + count ), ptr );

							}

							ptr += count; pos += count;

						}

					}

					// directly convert planar scanline into output buffer
					if ( out !== null ) {

						offset = isHalfFloat
							? convertScanlineHalf( scanline_buffer, scanline_width, out, offset, halfLUT )
							: convertScanlineFloat( scanline_buffer, scanline_width, out, offset, expScale );

					}

					num_scanlines --;

				}

				if ( out !== null && offset < totalLen ) {

					const alpha = isHalfFloat ? 15360 : 1;

					for ( let o = offset + 3; o < totalLen; o += 4 ) {

						out[ o ] = alpha;

					}

				}

				return out;

			};

		const byteArray = new Uint8Array( buffer );
		byteArray.pos = 0;
		const rgbe_header_info = RGBE_ReadHeader( byteArray );

		const w = rgbe_header_info.width,
			h = rgbe_header_info.height,
			pixelBuffer = byteArray.subarray( byteArray.pos );

		let data, type;

		if ( this.type === FloatType || this.type === HalfFloatType ) {

			const isHalfFloat = this.type === HalfFloatType;
			const isFlat = ( ( w < 8 ) || ( w > 0x7fff ) ) ||
				( ( 2 !== pixelBuffer[ 0 ] ) || ( 2 !== pixelBuffer[ 1 ] ) || ( pixelBuffer[ 2 ] & 0x80 ) );

			if ( ! isFlat ) {

				const totalLen = 4 * w * h;
				const destArray = totalLen > 0
					? ( isHalfFloat ? new Uint16Array( totalLen ) : new Float32Array( totalLen ) )
					: null;

				data = RGBE_ReadPixels_RLE( pixelBuffer, w, h, destArray, isHalfFloat );

			} else {

				const len = pixelBuffer.length;
				const fullLen = len & ~ 3;

				if ( isHalfFloat ) {

					const halfArray = new Uint16Array( len );
					const halfLUT = getRGBEHalfLUT();

					for ( let o = 0; o < fullLen; o += 4 ) {

						const eb = pixelBuffer[ o + 3 ] << 8;
						halfArray[ o ] = halfLUT[ eb | pixelBuffer[ o ] ];
						halfArray[ o + 1 ] = halfLUT[ eb | pixelBuffer[ o + 1 ] ];
						halfArray[ o + 2 ] = halfLUT[ eb | pixelBuffer[ o + 2 ] ];
						halfArray[ o + 3 ] = 15360;

					}

					if ( fullLen < len ) {

						const scale = Math.pow( 2.0, pixelBuffer[ fullLen + 3 ] - 128.0 ) / 255.0;
						halfArray[ fullLen + 0 ] = DataUtils.toHalfFloat( Math.min( pixelBuffer[ fullLen + 0 ] * scale, 65504 ) );
						halfArray[ fullLen + 1 ] = DataUtils.toHalfFloat( Math.min( pixelBuffer[ fullLen + 1 ] * scale, 65504 ) );
						halfArray[ fullLen + 2 ] = DataUtils.toHalfFloat( Math.min( pixelBuffer[ fullLen + 2 ] * scale, 65504 ) );
						halfArray[ fullLen + 3 ] = 15360;

					}

					data = halfArray;

				} else {

					const floatArray = new Float32Array( len );
					const expScale = getRGBEExpScale();

					for ( let o = 0; o < fullLen; o += 4 ) {

						const scale = expScale[ pixelBuffer[ o + 3 ] ];
						floatArray[ o ] = pixelBuffer[ o ] * scale;
						floatArray[ o + 1 ] = pixelBuffer[ o + 1 ] * scale;
						floatArray[ o + 2 ] = pixelBuffer[ o + 2 ] * scale;
						floatArray[ o + 3 ] = 1;

					}

					if ( fullLen < len ) {

						const scale = Math.pow( 2.0, pixelBuffer[ fullLen + 3 ] - 128.0 ) / 255.0;
						floatArray[ fullLen + 0 ] = pixelBuffer[ fullLen + 0 ] * scale;
						floatArray[ fullLen + 1 ] = pixelBuffer[ fullLen + 1 ] * scale;
						floatArray[ fullLen + 2 ] = pixelBuffer[ fullLen + 2 ] * scale;
						floatArray[ fullLen + 3 ] = 1;

					}

					data = floatArray;

				}

			}

			type = this.type;

		} else {

			RGBE_ReadPixels_RLE( pixelBuffer, w, h, null, false );
			throw new Error( 'THREE.HDRLoader: Unsupported type: ' + this.type );

		}

		return {
			width: w, height: h,
			data: data,
			header: rgbe_header_info.string,
			gamma: rgbe_header_info.gamma,
			exposure: rgbe_header_info.exposure,
			type: type,
			colorSpace: LinearSRGBColorSpace,
			minFilter: LinearFilter,
			magFilter: LinearFilter,
			generateMipmaps: false,
			flipY: true
		};

	}

	/**
     * Sets the texture type.
     *
     * @param {(HalfFloatType|FloatType)} value - The texture type to set.
     * @return {HDRLoader} A reference to this loader.
     */
	setDataType( value ) {

		this.type = value;
		return this;

	}

}

export { HDRLoader };


