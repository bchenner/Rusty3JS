import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { bakeSmartMaterialMaps, SMART_MATERIAL_PRESETS } from '../../examples/jsm/scene/SmartMaterialBaker.js';
import { setRustyWasmEnabled, wasmBakeSmartMaterialMaps } from '../../examples/jsm/wasm/RustyWasmCore.js';

const MAPS = [ 'albedoRGBA', 'roughRGBA', 'metalRGBA', 'ormRGBA' ];

/** Runs a function with the kernels and without them. */
function both( run ) {

	setRustyWasmEnabled( true );
	const kernel = run();
	setRustyWasmEnabled( false );
	const js = run();
	setRustyWasmEnabled( true );
	return [ kernel, js ];

}

/** Checks that bytes differ by no more than one, and only a few of them. */
function assertSimilar( actual, expected, message ) {

	assert.equal( actual.length, expected.length );
	let other = 0;

	for ( let i = 0; i < actual.length; i ++ ) {

		if ( actual[ i ] === expected[ i ] ) continue;
		assert.ok( Math.abs( actual[ i ] - expected[ i ] ) === 1, `${ message }: ${ actual[ i ] }, not ${ expected[ i ] }, at ${ i }` );
		other ++;

	}

	assert.ok( other <= 2 + actual.length * 0.001, `${ message }: ${ other } bytes differ` );

}

function bytesOf( text ) {

	return text.split( ' ' ).flatMap( ( pixel ) => [ 4, 2, 0 ].map( ( i ) => parseInt( pixel.slice( i, i + 2 ), 16 ) ).concat( 255 ) );

}

describe( 'Smart material kernel', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	it( 'makes the maps of the JavaScript version', () => {

		for ( const [ i, preset ] of Object.keys( SMART_MATERIAL_PRESETS ).entries() ) {

			for ( const [ width, height ] of [[ 1, 5 ], [ 7, 64 ], [ 130, 33 ], [ 300, 1 ]] ) {

				const map = ( from ) => new Uint8Array( width * height * 4 ).map( ( _, j ) => 128 + 127 * Math.sin( j / 40 + from ) );
				const options = { width, height, preset, seed: i * 7919, aoRGBA: i % 3 ? map( 1 ) : null, curvatureRGBA: i % 2 ? map( 2 ) : null };
				const [ kernel, js ] = both( () => bakeSmartMaterialMaps( options ) );
				assert.equal( kernel.backend, 'wasm' );
				assert.equal( js.backend, 'js' );
				for ( const name of MAPS ) assertSimilar( kernel[ name ], js[ name ], `${ preset } ${ width } x ${ height } ${ name }` );

			}

		}

	} );

	it( 'keeps the look of version 0.8', () => {

		const options = {
			width: 6, height: 5, preset: 'RUSTED_INDUSTRIAL_STEEL', seed: 5,
			aoRGBA: new Uint8Array( 120 ).map( ( _, i ) => 255 - ( i >> 2 ) * 8 ),
			curvatureRGBA: new Uint8Array( 120 ).map( ( _, i ) => 80 + ( i >> 2 ) * 6 )
		};

		for ( const { albedoRGBA, ormRGBA } of both( () => bakeSmartMaterialMaps( options ) ) ) {

			// Blue, green and red of each pixel
			assertSimilar( albedoRGBA, bytesOf( '665f59 424c6a 6d665e 6c655d 5b595d 3e4969 4b5164 3c4663 555253 504c48 5c5651 354369 605c58 6c6660 6d6a68 42444d 8e8e97 a8a9b4 5a5756 aaa5a0 99948f b7b0aa afabac b1aca9 b2aca6 b2aca6 b2aca6 ababb4 b1aba6 b0acaa' ), 'albedo' );
			assertSimilar( ormRGBA, bytesOf( 'dd7bff 80abf7 e066ef e06ce7 bf88df 74afd7 8fa0cf 71b2c7 b090bf b092b7 c67caf 53bca7 ab8b9f c37697 a7868f 71ad87 aa757f bb6277 8a996f cc5d67 c1685f dc5057 c95b4f cd5947 d1583f d15737 d1582f be6027 d1571f cb5a17' ), 'packed' );

		}

	} );

	it( 'has no seam where the map meets itself', () => {

		for ( const { albedoRGBA } of both( () => bakeSmartMaterialMaps( { width: 256, height: 256, preset: 'PAINTED_CHIPPED_METAL', overrides: { rustStrength: 0 } } ) ) ) {

			const step = ( a, b ) => Math.abs( albedoRGBA[ a * 4 ] - albedoRGBA[ b * 4 ] );
			let across = 0, down = 0, inside = 0;

			for ( let i = 0; i < 256; i ++ ) {

				across += step( i * 256, i * 256 + 255 );
				down += step( i, 255 * 256 + i );
				inside += step( i * 256 + 100, i * 256 + 101 );

			}

			assert.ok( across < inside * 1.6 + 60 && down < inside * 1.6 + 60, `${ across } and ${ down }, inside ${ inside }` );

		}

	} );

	it( 'leaves wrong input to JavaScript', () => {

		const params = new Float32Array( 21 );
		assert.equal( wasmBakeSmartMaterialMaps( 0, 4, null, null, params ), null );
		assert.equal( wasmBakeSmartMaterialMaps( 4, 4, null, null, params.subarray( 1 ) ), null );
		assert.equal( wasmBakeSmartMaterialMaps( 4, 4, null, null, null ), null );
		assert.equal( wasmBakeSmartMaterialMaps( 4, 4, new Uint8Array( 5 ), null, params.fill( NaN ) ).ormRGBA.length, 64 );

	} );

} );
