import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';

import * as RustyWasm from '../../examples/jsm/wasm/RustyWasmCore.js';
import { decomposeImageToPBR, getImageToPBRWasmBridge, setImageToPBRWasmBridge } from '../../examples/jsm/scene/ImageToPBR.js';
import { getMicroPBRWasmBridge, setMicroPBRWasmBridge, synthesizeMicroPBRMaps } from '../../examples/jsm/scene/MicroDetailPBR.js';

function hash( maps ) {

	const sha = createHash( 'sha1' );
	for ( const map of Object.values( maps ) ) sha.update( map );
	return sha.digest( 'hex' ).slice( 0, 12 );

}

function photo( width, height ) {

	return new Uint8Array( width * height * 4 ).map( ( _, i ) => {

		const x = Math.floor( i / 4 ) % width, y = Math.floor( i / 4 / width );
		return i % 4 === 3 ? 255 : ( x * ( 3 + i % 4 ) + ( ( x * y ) ^ ( x + 5 * y ) ) ) & 255;

	} );

}

function mostlySame( a, b, name ) {

	let far = 0;
	for ( let i = 0; i < a.length; i ++ ) if ( Math.abs( a[ i ] - b[ i ] ) > 1 ) far ++;
	assert.ok( far <= a.length / 500, `${ name }: ${ far } of ${ a.length } bytes differ by more than 1` );

}

describe( 'Material kernels (Schrimp)', () => {

	it( 'make the same maps of a photograph as the kernel they replaced', () => {

		const cases = [[ 90, 64, 0, 1, 0.7 ], [ 61, 87, 2, 0, 1 ], [ 5, 3, 4, 1, 0.4 ]];
		const hashes = cases.map( ( [ width, height, ...options ] ) => hash( RustyWasm.wasmDecomposeImageToPBR( photo( width, height ), width, height, ...options ) ) );

		assert.deepEqual( hashes, [ '3334fe253d50', '12ff8ee75c23', '0493396a4eba' ] );

	} );

	it( 'make the same maps of noise as the kernel they replaced', () => {

		const hashes = [ 0, 1, 2, 3, 4, 5 ].map( ( preset ) => hash( RustyWasm.wasmSynthesizeMicroPBR( preset, 90, 61, 7 + preset, 1 + preset, 1.5 ) ) );

		assert.deepEqual( hashes, [ 'a035a9f86c93', 'b5c6658f254c', '201d7fdde33a', 'c800fa66cc0c', '087c6e90ad7e', '5fcfee8e85e0' ] );

	} );

	it( 'agree with the JavaScript versions', () => {

		const source = photo( 70, 50 );
		const a = decomposeImageToPBR( source, 70, 50, { materialClass: 'WOOD' } ), b = decomposeImageToPBR( source, 70, 50, { materialClass: 'WOOD', useWasm: false } );

		assert.equal( a.backend, 'wasm' );
		assert.equal( b.backend, 'js' );

		for ( const name of Object.keys( a.buffers ) ) mostlySame( a.buffers[ name ], b.buffers[ name ], name );

		for ( const preset of [ 'TRAVERTINE_ASHLAR', 'CARBON_FIBER_TWILL', 'DARK_WALNUT_WOOD', 'HAMMERED_ANTIQUE_BRONZE' ] ) {

			const c = synthesizeMicroPBRMaps( preset, { width: 70, height: 50 } ), d = synthesizeMicroPBRMaps( preset, { width: 70, height: 50, useWasm: false } );
			for ( const name of Object.keys( c.buffers ) ) mostlySame( c.buffers[ name ], d.buffers[ name ], `${ preset } ${ name }` );

		}

	} );

	it( 'work through the bare exports of a WASM module', async () => {

		const file = new URL( '../../examples/jsm/wasm/rusty3js_core.wasm', import.meta.url );
		const { instance } = await WebAssembly.instantiate( await readFile( file ), {} );
		const photoBridge = getImageToPBRWasmBridge(), noiseBridge = getMicroPBRWasmBridge();
		const source = photo( 70, 50 );
		const maps = () => [ decomposeImageToPBR( source, 70, 50 ).buffers, synthesizeMicroPBRMaps( 'BRUSHED_TITANIUM', { width: 70, height: 50 } ).buffers ];
		const expected = maps();

		try {

			setImageToPBRWasmBridge( instance.exports );
			setMicroPBRWasmBridge( instance.exports );
			assert.deepEqual( maps(), expected );

		} finally {

			setImageToPBRWasmBridge( photoBridge );
			setMicroPBRWasmBridge( noiseBridge );

		}

	} );

} );
