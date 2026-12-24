import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { Color, SRGBColorSpace } from 'three';

import { SEAMLESS_TEXTURE_PRESETS, generateSeamlessPBRTextureSet } from '../../examples/jsm/scene/MeshTextureBaker.js';
import { setRustyWasmEnabled, wasmGenerateSeamlessPBRMaps } from '../../examples/jsm/wasm/RustyWasmCore.js';

const PRESETS = Object.keys( SEAMLESS_TEXTURE_PRESETS );

const REFERENCE = [
	[ 196, 122, 215, 226, 196, 74, 218, 223, 199, 50, 213, 229 ],
	[ 147, 250, 242, 107, 195, 6, 191, 255, 214, 120, 181, 255 ],
	[ 175, 129, 225, 140, 187, 131, 159, 255, 187, 166, 138, 255 ],
	[ 196, 180, 72, 236, 196, 57, 73, 236, 197, 133, 75, 237 ],
	[ 190, 122, 199, 241, 190, 60, 199, 241, 193, 67, 196, 243 ],
	[ 191, 26, 228, 201, 181, 173, 238, 175, 206, 37, 213, 244 ]
];

/** Largest difference between the bytes of two arrays. */
function gap( a, b ) {

	assert.equal( a.length, b.length );
	return a.reduce( ( most, v, i ) => Math.max( most, Math.abs( v - b[ i ] ) ), 0 );

}

describe( 'Seamless texture kernel', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	it( 'makes the same maps as the JavaScript version', () => {

		for ( const [ i, preset ] of PRESETS.entries() ) {

			for ( const [ width, height, scale ] of [[ 128, 96, undefined ], [ 61, 40, 3 ], [ 9, 130, 64 ]] ) {

				const settings = { width, height, scale, seed: 4e9 + i };
				setRustyWasmEnabled( true );
				const kernel = generateSeamlessPBRTextureSet( preset, settings );
				setRustyWasmEnabled( false );
				const js = generateSeamlessPBRTextureSet( preset, settings );
				assert.deepEqual( [ kernel.backend, js.backend ], [ 'wasm', 'js' ] );
				for ( const key of Object.keys( js.buffers ) ) assert.ok( gap( kernel.buffers[ key ], js.buffers[ key ] ) <= 1, `${ preset } ${ key }` );

			}

		}

	} );

	it( 'keeps the look of the last version', () => {

		// Red of the albedo, green of the normal, roughness and occlusion of three pixels
		PRESETS.forEach( ( preset, kind ) => {

			const { albedoRGBA, normalRGBA, roughRGBA, aoRGBA } = wasmGenerateSeamlessPBRMaps( 48, 48, kind, 7, 5, 2, 0.8, 0.5, 0.3 );
			const bytes = [ 0, 1000, 2000 ].flatMap( ( i ) => [ albedoRGBA[ i * 4 ], normalRGBA[ i * 4 + 1 ], roughRGBA[ i * 4 ], aoRGBA[ i * 4 ] ] );
			assert.ok( gap( bytes, REFERENCE[ kind ] ) <= 1, `${ preset }: ${ bytes }` );

		} );

	} );

	it( 'repeats without a seam', () => {

		// Pixels at both sides of an edge differ as much as pixels anywhere else
		for ( const preset of PRESETS ) {

			const size = 128, { buffers } = generateSeamlessPBRTextureSet( preset, { size, seed: 3 } );

			for ( const map of Object.values( buffers ) ) {

				const step = ( x, y, dx, dy ) => Math.abs( map[ ( y * size + x ) * 4 ] - map[ ( ( y + dy ) % size * size + ( x + dx ) % size ) * 4 ] );
				const most = [ 0, 0 ], edge = [ 0, 0 ];

				for ( let i = 0; i < size * size; i ++ ) {

					const x = i % size, y = Math.floor( i / size );
					most[ 0 ] = Math.max( most[ 0 ], x < size - 1 ? step( x, y, 1, 0 ) : 0 );
					most[ 1 ] = Math.max( most[ 1 ], y < size - 1 ? step( x, y, 0, 1 ) : 0 );
					edge[ 0 ] = Math.max( edge[ 0 ], x === size - 1 ? step( x, y, 1, 0 ) : 0 );
					edge[ 1 ] = Math.max( edge[ 1 ], y === size - 1 ? step( x, y, 0, 1 ) : 0 );

				}

				assert.ok( edge[ 0 ] <= most[ 0 ] + 2 && edge[ 1 ] <= most[ 1 ] + 2, `${ preset }: ${ edge } against ${ most }` );

			}

		}

	} );

	it( 'gives a brick that is cut by the edge the same tone on both sides', () => {

		const size = 256, { albedoRGBA } = generateSeamlessPBRTextureSet( 'BRICK_STONE', { size, scale: 4 } ).buffers;

		for ( let row = 1; row < 8; row += 2 ) {

			const y = row * size / 8 + 16;
			assert.ok( gap( albedoRGBA.subarray( y * size * 4, y * size * 4 + 3 ), albedoRGBA.subarray( ( y * size + size - 1 ) * 4, ( y * size + size - 1 ) * 4 + 3 ) ) <= 1 );

		}

	} );

	it( 'has the color that was asked for', () => {

		for ( const preset of PRESETS ) {

			for ( const color of [ undefined, '#4080c0' ] ) {

				const { albedoRGBA } = generateSeamlessPBRTextureSet( preset, { size: 64, color } ).buffers;
				const wanted = new Color( color ?? SEAMLESS_TEXTURE_PRESETS[ preset ].color ).getRGB( {}, SRGBColorSpace );

				[ wanted.r, wanted.g, wanted.b ].forEach( ( v, c ) => {

					let sum = 0;
					for ( let i = c; i < albedoRGBA.length; i += 4 ) sum += albedoRGBA[ i ] / 255;
					assert.ok( Math.abs( sum / ( 64 * 64 ) / v - 1 ) < 0.15, `${ preset } ${ sum / ( 64 * 64 ) } instead of ${ v }` );

				} );

			}

		}

	} );

	it( 'leaves wrong input to JavaScript', () => {

		assert.equal( wasmGenerateSeamlessPBRMaps( 0, 8, 0, 1, 4, 1, 1, 1, 1 ), null );
		assert.equal( wasmGenerateSeamlessPBRMaps( 70000, 1, 0, 1, 4, 1, 1, 1, 1 ), null );

	} );

} );
