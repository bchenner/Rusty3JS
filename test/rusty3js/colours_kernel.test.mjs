import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { computeColorStats, getColorMatchWasmBridge, matchFrameColor, setColorMatchWasmBridge } from '../../examples/jsm/scene/ColorMatcher.js';
import { setRustyWasmEnabled, wasmColorStats, wasmMatchFrameColor } from '../../examples/jsm/wasm/RustyWasmCore.js';

/** A frame around one colour: flat, with waves or with noise. */
function createFrame( count, seed ) {

	const random = () => ( seed = ( seed * 48271 ) % 2147483647 ) / 2147483647;
	const colour = [ random() * 255, random() * 255, random() * 255 ], spread = [ 0, 5, 60, 200 ][ seed % 4 ], waves = random() < 0.5;
	return new Uint8ClampedArray( count * 4 ).map( ( _, i ) => i % 4 === 3 ? i * 7 % 256 : colour[ i % 4 ] + ( waves ? Math.sin( i / 900 ) : random() - 0.5 ) * spread );

}

/** Runs a function with the kernels and without them. */
function both( run ) {

	setRustyWasmEnabled( true );
	const kernel = run();
	setRustyWasmEnabled( false );
	const js = run();
	setRustyWasmEnabled( true );
	return [ kernel, js ];

}

describe( 'Colour matching kernels', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	it( 'gives exactly the bytes of the JavaScript version', () => {

		for ( let i = 1; i <= 80; i ++ ) {

			const w = 1 + i * 13 % 90, h = 1 + i * 7 % 40;
			const source = createFrame( w * h, i ), rgba = createFrame( w * h, i * 77 );
			const [ kernel, js ] = both( () => matchFrameColor( source, { rgba, width: w, height: h }, w, h, { strength: [ 1, 0.85, 0.5, 0, 0.3 ][ i % 5 ] } ) );
			assert.equal( kernel.backend, 'wasm' );
			assert.equal( js.backend, 'js' );
			assert.deepEqual( { ...kernel, backend: '' }, { ...js, backend: '' } );
			if ( i % 5 === 3 ) assert.deepEqual( kernel.rgba, new Uint8Array( source.buffer ) );

		}

	} );

	it( 'measures the colours', () => {

		const w = 400, h = 300, frame = createFrame( w * h, 6 );
		const values = Array.from( { length: w * h }, ( _, i ) => {

			const [ r, g, b ] = Array.from( frame.subarray( i * 4, i * 4 + 3 ), ( v ) => v / 255 );
			return [ 0.299 * r + 0.587 * g + 0.114 * b, r - g, 0.5 * ( r + g ) - b ];

		} );

		for ( const stats of both( () => computeColorStats( frame, w, h ) ) ) {

			for ( const [ i, name ] of [ 'L', 'A', 'B' ].entries() ) {

				const mean = values.reduce( ( sum, v ) => sum + v[ i ], 0 ) / values.length;
				const variance = values.reduce( ( sum, v ) => sum + ( v[ i ] - mean ) ** 2, 0 ) / values.length;
				assert.ok( Math.abs( stats[ 'mean' + name ] - mean ) < 1e-10 );
				assert.ok( Math.abs( stats[ 'std' + name ] - Math.sqrt( variance ) ) < 1e-10 );

			}

		}

	} );

	it( 'has room for the sums of a large white frame', () => {

		const [ kernel, js ] = both( () => computeColorStats( new Uint8Array( 700 * 500 * 4 ).fill( 255 ), 700, 500 ) );
		assert.deepEqual( kernel, js );
		assert.ok( Math.abs( kernel.meanL - 1 ) < 1e-12 && kernel.stdL < 1e-7 );
		assert.deepEqual( [ kernel.meanA, kernel.meanB, kernel.stdA, kernel.stdB ], [ 0, 0, 0, 0 ] );

	} );

	it( 'does not blow up the noise of a nearly flat frame', () => {

		const source = new Uint8Array( 64 * 64 * 4 ).map( ( _, i ) => i % 4 === 3 ? 255 : 128 + ( i >> 2 ) % 2 );
		const target = { meanL: 0.5, meanA: 0, meanB: 0, stdL: 0.3, stdA: 0.1, stdB: 0.1 };

		for ( const { rgba } of both( () => matchFrameColor( source, target, 64, 64, { strength: 1 } ) ) ) {

			assert.ok( Math.abs( rgba[ 0 ] - rgba[ 4 ] ) <= 3, `${ rgba[ 0 ] } next to ${ rgba[ 4 ] }` );

		}

	} );

	it( 'takes a custom bridge, and frames that are not aligned', () => {

		const source = createFrame( 100, 5 ), target = computeColorStats( createFrame( 100, 9 ), 10, 10 );
		const shifted = new Uint8Array( 401 );
		shifted.set( source, 1 );
		const bridge = getColorMatchWasmBridge();
		const expected = matchFrameColor( source, target, 10, 10 );
		assert.deepEqual( matchFrameColor( shifted.subarray( 1 ), target, 10, 10 ), expected );

		try {

			setColorMatchWasmBridge( ( frame ) => new Uint8Array( frame ) );
			const { rgba, sourceStats, backend } = matchFrameColor( source, target, 10, 10 );
			assert.equal( backend, 'wasm' );
			assert.deepEqual( rgba, new Uint8Array( source ) );
			assert.deepEqual( sourceStats, expected.sourceStats );
			setColorMatchWasmBridge( null );
			assert.equal( matchFrameColor( source, target, 10, 10 ).backend, 'js' );

		} finally {

			setColorMatchWasmBridge( bridge );

		}

	} );

	it( 'leaves wrong input to JavaScript', () => {

		assert.equal( wasmColorStats( new Uint8Array( 7 ), 2 ), null );
		assert.equal( wasmColorStats( new Float32Array( 8 ), 2 ), null );
		assert.equal( wasmMatchFrameColor( new Uint8Array( 8 ), [ 0, 0, 0 ], 2, 1 ), null );
		assert.equal( wasmMatchFrameColor( null, new Float32Array( 6 ), 2, 1 ), null );
		assert.equal( matchFrameColor( null, null, 4, 4 ).rgba.length, 0 );

	} );

} );
