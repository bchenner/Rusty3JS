import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { DataTexture, DataUtils, FloatType, HalfFloatType, RGBAFormat, getConsoleFunction, setConsoleFunction } from 'three';
import {
	EXRExporter,
	NO_COMPRESSION,
	PIZ_COMPRESSION,
	RLE_COMPRESSION,
	ZIP_COMPRESSION,
	ZIPS_COMPRESSION
} from '../../examples/jsm/exporters/EXRExporter.js';
import { EXRLoader } from '../../examples/jsm/loaders/EXRLoader.js';
import { setRustyWasmEnabled } from '../../examples/jsm/wasm/RustyWasmCore.js';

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
