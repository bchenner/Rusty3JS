import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { DataTexture, DataUtils, FloatType, HalfFloatType, RGBAFormat, RedFormat, RGFormat, getConsoleFunction, setConsoleFunction } from 'three';
import {
	EXRExporter,
	NO_COMPRESSION,
	PIZ_COMPRESSION,
	RLE_COMPRESSION,
	ZIP_COMPRESSION,
	ZIPS_COMPRESSION
} from '../../examples/jsm/exporters/EXRExporter.js';
import { EXRLoader } from '../../examples/jsm/loaders/EXRLoader.js';
import { setRustyWasmEnabled, wasmInflate, wasmUnpackEXRBlock } from '../../examples/jsm/wasm/RustyWasmCore.js';
import { zlibSync } from '../../examples/jsm/libs/fflate.module.js';

const COMPRESSIONS = [ NO_COMPRESSION, RLE_COMPRESSION, ZIPS_COMPRESSION, ZIP_COMPRESSION, PIZ_COMPRESSION ];

let seed = 7;

function random() {

	seed = ( seed * 1103515245 + 12345 ) & 0x7fffffff;
	return seed / 0x7fffffff;

}

const CONTENT = {
	smooth: ( i ) => Math.sin( i * 0.001 ) + 1,
	noise: () => Math.pow( 2, random() * 32 - 17 ) * ( random() < 0.5 ? - 1 : 1 ),
	constant: () => 0.5,
	zero: () => 0,
	sparse: () => random() < 0.01 ? random() : 0
};

function pixels( width, height, content ) {

	return new Float32Array( width * height * 4 ).map( ( _, i ) => CONTENT[ content ]( i ) );

}

function encode( data, width, height, options, useKernel ) {

	setRustyWasmEnabled( useKernel );
	const type = data instanceof Float32Array ? FloatType : HalfFloatType;
	return new EXRExporter().parse( new DataTexture( data, width, height, RGBAFormat, type ), options );

}

async function assertSameFile( data, width, height, label ) {

	for ( const compression of COMPRESSIONS ) {

		for ( const type of [ HalfFloatType, FloatType ] ) {

			const kernel = await encode( data, width, height, { compression, type }, true );
			const js = await encode( data, width, height, { compression, type }, false );
			assert.ok( Buffer.compare( kernel, js ) === 0, `${ label } ${ width }x${ height }, compression ${ compression }, type ${ type }` );

		}

	}

}

describe( 'EXR export kernel (Schrimp)', () => {

	const consoleFunction = getConsoleFunction();

	afterEach( () => {

		setRustyWasmEnabled( true );
		setConsoleFunction( consoleFunction );

	} );

	it( 'writes the same file as the JavaScript encoder for every compression, type and block shape', async () => {

		for ( const [ width, height ] of [[ 1, 1 ], [ 1, 7 ], [ 7, 1 ], [ 3, 3 ], [ 5, 40 ], [ 33, 17 ], [ 100, 37 ], [ 257, 33 ]] ) {

			for ( const content of Object.keys( CONTENT ) ) {

				const data = pixels( width, height, content );
				await assertSameFile( data, width, height, content );
				await assertSameFile( Uint16Array.from( data, DataUtils.toHalfFloat ), width, height, `${ content } half` );

			}

		}

	} );

	it( 'converts every finite half value, infinity and out-of-range floats like DataUtils.toHalfFloat', async () => {

		setConsoleFunction( () => {} );

		// NaN is left out: JavaScript does not define its sign bit.
		const halves = Uint16Array.from( { length: 65536 }, ( _, i ) => ( ( i & 0x7c00 ) === 0x7c00 && ( i & 0x3ff ) !== 0 ) ? 0 : i );
		await assertSameFile( halves, 128, 128, 'all half values' );
		await assertSameFile( Float32Array.from( halves, DataUtils.fromHalfFloat ), 128, 128, 'all half values as float' );

		const bits = Uint32Array.from( { length: 65536 }, () => ( ( random() * 65536 ) << 16 | ( random() * 65536 ) ) >>> 0 );
		const floats = new Float32Array( bits.buffer ).map( ( value ) => Number.isNaN( value ) ? 0 : value );
		await assertSameFile( floats, 128, 128, 'random float bits' );

	} );

	it( 'keeps NaN pixels as NaN', async () => {

		for ( const data of [ new Float32Array( 64 ).fill( NaN ), new Uint16Array( 64 ).fill( 0x7e01 ) ] ) {

			for ( const type of [ HalfFloatType, FloatType ] ) {

				const file = await encode( data, 4, 4, { type }, true );
				const image = new EXRLoader().setDataType( FloatType ).parse( file.buffer );
				assert.ok( image.data.every( Number.isNaN ) );

			}

		}

	} );

	it( 'round-trips through EXRLoader', async () => {

		const width = 65, height = 70;
		const data = Uint16Array.from( pixels( width, height, 'noise' ), DataUtils.toHalfFloat );

		for ( const compression of COMPRESSIONS ) {

			const file = await encode( data, width, height, { compression }, true );
			const image = new EXRLoader().setDataType( HalfFloatType ).parse( file.buffer );
			assert.deepEqual( image.data, data, `compression ${ compression }` );

		}

	} );

	it( 'falls back to fflate without CompressionStream, with the same pixels', async () => {

		const data = pixels( 40, 40, 'smooth' );
		const native = await encode( data, 40, 40, {}, true );
		const { CompressionStream } = globalThis;

		try {

			globalThis.CompressionStream = undefined;
			const fallback = await encode( data, 40, 40, {}, true );
			const decode = ( file ) => new EXRLoader().parse( file.buffer ).data;
			assert.deepEqual( decode( fallback ), decode( native ) );

		} finally {

			globalThis.CompressionStream = CompressionStream;

		}

	} );

	it( 'warns once per file about clamped values', async () => {

		const messages = [];
		setConsoleFunction( ( type, message ) => messages.push( message ) );

		await encode( new Float32Array( 64 * 64 * 4 ).fill( 1e6 ), 64, 64, {}, true );
		assert.equal( messages.length, 1 );

	} );

} );

function decode( file, type, format, useKernel ) {

	setRustyWasmEnabled( useKernel );
	return new EXRLoader().setDataType( type ).setOutputFormat( format ).parse( file );

}

describe( 'EXR import kernels (Schrimp)', () => {

	const consoleFunction = getConsoleFunction();

	afterEach( () => {

		setRustyWasmEnabled( true );
		setConsoleFunction( consoleFunction );

	} );

	it( 'reads every compression, type, output format and block shape like the JavaScript decoder', async () => {

		for ( const [ width, height ] of [[ 1, 1 ], [ 1, 7 ], [ 7, 1 ], [ 5, 40 ], [ 33, 17 ], [ 257, 33 ]] ) {

			for ( const content of [ 'smooth', 'noise', 'constant' ] ) {

				for ( const compression of COMPRESSIONS ) {

					for ( const fileType of [ HalfFloatType, FloatType ] ) {

						const file = await encode( pixels( width, height, content ), width, height, { compression, type: fileType }, true );

						for ( const type of [ HalfFloatType, FloatType ] ) {

							for ( const format of [ RGBAFormat, RGFormat, RedFormat ] ) {

								const kernel = decode( file.buffer, type, format, true );
								const js = decode( file.buffer, type, format, false );
								assert.deepEqual( kernel.data, js.data, `${ content } ${ width }x${ height }, compression ${ compression }` );

							}

						}

					}

				}

			}

		}

	} );

	it( 'reads the sample files as before', () => {

		// SHA-256 of the pixels that upstream's EXRLoader returns.
		const samples = {
			'matcaps/040full.exr': [ 'f870553c7d3d62f6', '9ef75e5dc184c905' ],
			'memorial.exr': [ 'cd1aaa8dbfaf735c', '1824439585f9ba26' ],
			'piz_compressed.exr': [ '7c51fb182808bdf2', '2d83257ad9cd424a' ]
		};

		for ( const [ path, hashes ] of Object.entries( samples ) ) {

			const bytes = readFileSync( new URL( `../../examples/textures/${ path }`, import.meta.url ) );
			const file = bytes.buffer.slice( bytes.byteOffset, bytes.byteOffset + bytes.length );

			for ( const useKernel of [ true, false ] ) {

				const actual = [ HalfFloatType, FloatType ].map( ( type ) => createHash( 'sha256' ).update( new Uint8Array( decode( file, type, RGBAFormat, useKernel ).data.buffer ) ).digest( 'hex' ).slice( 0, 16 ) );
				assert.deepEqual( actual, hashes, path );

			}

		}

	} );

	it( 'rejects a damaged PIZ file instead of looping forever', async () => {

		const file = await encode( pixels( 64, 64, 'sparse' ), 64, 64, { compression: PIZ_COMPRESSION }, true );
		let rejected = 0;

		for ( let i = 0; i < 200; i ++ ) {

			const damaged = Uint8Array.from( file );
			damaged[ 700 + Math.floor( random() * ( file.length - 700 ) ) ] ^= 1 + Math.floor( random() * 254 );
			const results = [ true, false ].map( ( useKernel ) => {

				try {

					return decode( damaged.buffer, HalfFloatType, RGBAFormat, useKernel ).data;

				} catch ( error ) {

					rejected ++;
					return error.message;

				}

			} );

			assert.deepEqual( results[ 0 ], results[ 1 ] );

		}

		assert.ok( rejected > 0 );

	} );

	it( 'inflates zlib data and rejects damaged or truncated streams', () => {

		for ( const size of [ 1, 100, 70000 ] ) {

			for ( const level of [ 0, 1, 6, 9 ] ) {

				const data = Uint8Array.from( { length: size }, ( _, i ) => random() < 0.2 ? random() * 256 : i & 31 );
				const compressed = zlibSync( data, { level } );
				const stream = compressed.subarray( 0, - 4 );
				assert.deepEqual( wasmInflate( stream, 2, size ), data );
				assert.equal( wasmInflate( stream, 2, size + 1 ), null );
				assert.equal( wasmInflate( stream.subarray( 0, - 2 ), 2, size ), null );
				assert.equal( wasmUnpackEXRBlock( compressed.subarray( 0, - 6 ), size, 1, 1 ), null );

			}

		}

	} );

} );
