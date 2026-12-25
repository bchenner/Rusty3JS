import { gunzipSync as fflateGunzip, unzlibSync as fflateUnzlib } from '../libs/fflate.module.js';
import { wasmInflate } from './RustyWasmCore.js';

/**
 * Decompresses gzip data with the Schrimp inflate kernel, or with fflate when the kernel is not
 * available or rejects the data. fflate then reports the error for damaged files.
 *
 * @param {Uint8Array} data - The gzip data.
 * @return {Uint8Array} The decompressed bytes.
 */
function gunzipSync( data ) {

	const flags = data[ 3 ];
	const length = data.length;

	if ( length > 18 && data[ 0 ] === 31 && data[ 1 ] === 139 && data[ 2 ] === 8 ) {

		let start = 10;
		if ( flags & 4 ) start += ( data[ 10 ] | data[ 11 ] << 8 ) + 2;
		for ( let strings = ( flags >> 3 & 1 ) + ( flags >> 4 & 1 ); strings > 0 && start < length; start ++ ) if ( data[ start ] === 0 ) strings --;
		start += flags & 2;

		const size = ( data[ length - 4 ] | data[ length - 3 ] << 8 | data[ length - 2 ] << 16 | data[ length - 1 ] << 24 ) >>> 0;
		const bytes = start < length - 8 ? wasmInflate( data.subarray( start, - 8 ), 0, size ) : null;
		if ( bytes !== null ) return bytes;

	}

	return fflateGunzip( data );

}

/**
 * Decompresses zlib data of a known size with the Schrimp inflate kernel, or with fflate when the
 * kernel is not available or rejects the data.
 *
 * @param {Uint8Array} data - The zlib data.
 * @param {number} size - Exact decompressed size in bytes.
 * @return {Uint8Array} The decompressed bytes.
 */
function unzlibSync( data, size ) {

	const head = data[ 0 ] << 8 | data[ 1 ];

	if ( data.length > 6 && ( head & 0x0f20 ) === 0x0800 && head <= 0x78ff && head % 31 === 0 ) {

		const bytes = wasmInflate( data.subarray( 2, - 4 ), 0, size );
		if ( bytes !== null ) return bytes;

	}

	return fflateUnzlib( data, { out: new Uint8Array( size ) } );

}

export { gunzipSync, unzlibSync };
