import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync as nodeGzip, deflateSync, constants } from 'node:zlib';

import * as fflate from '../../examples/jsm/libs/fflate.module.js';
import { gunzipSync, unzlibSync } from '../../examples/jsm/wasm/RustyInflate.js';
import { setRustyWasmEnabled, wasmInflate } from '../../examples/jsm/wasm/RustyWasmCore.js';

let seed = 11;

function random() {

	seed = ( seed * 1103515245 + 12345 ) & 0x7fffffff;
	return seed / 0x7fffffff;

}

const CONTENT = [
	() => random() * 256,
	( i ) => i >> 4,
	() => 0,
	( i ) => 'the quick brown fox '.charCodeAt( i % 20 ),
	( i ) => random() < 0.02 ? random() * 256 : i & 7
];

const OPTIONS = [
	{ level: 0 }, { level: 1 }, { level: 9 },
	{ strategy: constants.Z_FIXED }, { strategy: constants.Z_HUFFMAN_ONLY }, { strategy: constants.Z_RLE },
	{ level: 9, windowBits: 9 }
];

function outcome( run ) {

	try {

		return run();

	} catch ( error ) {

		return error.message;

	}

}

describe( 'Inflate kernel (Schrimp)', () => {

	it( 'decompresses every deflate block type, window size and length', () => {

		for ( const size of [ 1, 3, 100, 40000, 70000, 300000 ] ) {

			for ( const content of CONTENT ) {

				const data = Uint8Array.from( { length: size }, ( _, i ) => content( i ) );

				for ( const options of OPTIONS ) {

					const zlib = new Uint8Array( deflateSync( data, options ) );
					assert.deepEqual( wasmInflate( zlib.subarray( 2, - 4 ), 0, size ), data );
					assert.deepEqual( unzlibSync( zlib, size ), data );
					assert.deepEqual( gunzipSync( new Uint8Array( nodeGzip( data, options ) ) ), data );

				}

			}

		}

	} );

	it( 'reads gzip headers with a file name and an empty payload', () => {

		const data = Uint8Array.from( { length: 1000 }, ( _, i ) => i & 15 );
		assert.deepEqual( gunzipSync( fflate.gzipSync( data, { filename: 'name.bin' } ) ), data );
		assert.equal( gunzipSync( fflate.gzipSync( new Uint8Array( 0 ) ) ).length, 0 );

	} );

	it( 'gives the same bytes or error as fflate for damaged data', () => {

		const data = Uint8Array.from( { length: 5000 }, ( _, i ) => random() < 0.3 ? random() * 256 : i & 15 );
		const zlib = fflate.zlibSync( data ), gzip = fflate.gzipSync( data );

		for ( let i = 0; i < 1500; i ++ ) {

			const source = i & 1 ? zlib : gzip;
			const damaged = Uint8Array.from( source );
			for ( let k = 0; k <= i % 4; k ++ ) damaged[ Math.floor( random() * damaged.length ) ] = random() * 256;
			const input = i % 5 === 0 ? damaged.subarray( 0, random() * damaged.length ) : damaged;
			if ( source === gzip && input.length > 4 ) input.set( gzip.subarray( - 4 ), input.length - 4 );

			const run = () => outcome( () => source === zlib ? unzlibSync( input, data.length ) : gunzipSync( input ) );
			setRustyWasmEnabled( false );
			const expected = run();
			setRustyWasmEnabled( true );
			assert.deepEqual( run(), expected );

		}

	} );

} );
