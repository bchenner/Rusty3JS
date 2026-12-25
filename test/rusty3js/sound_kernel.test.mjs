import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { initRustyWasm, setRustyWasmEnabled, wasmPcm16, wasmRenderNotes } from '../../examples/jsm/wasm/RustyWasmCore.js';
import { encodeWavBuffer, generateSynthTrack } from '../../examples/jsm/offline/AudioTrackMuxer.js';

const TURN = 2 * Math.PI;

/**
 * @param {ArrayLike<number>} a - Numbers.
 * @param {ArrayLike<number>} b - Others.
 * @return {number} The largest difference.
 */
function gap( a, b ) {

	assert.equal( a.length, b.length );
	return a.reduce( ( most, v, i ) => Math.max( most, Math.abs( v - b[ i ] ) ), 0 );

}

/**
 * @param {Function} run - What to do.
 * @return {Array<*>} What it gives with and without WASM.
 */
function both( run ) {

	const wasm = run();
	setRustyWasmEnabled( false );
	const js = run();
	setRustyWasmEnabled( true );
	return [ wasm, js ];

}

describe( 'sound kernels', () => {

	before( async () => {

		await initRustyWasm();

	} );

	after( () => setRustyWasmEnabled( true ) );

	it( 'play the same soundtracks as JavaScript', () => {

		for ( const style of [ 'CINEMA_PULSE', 'EXPLAINER_BEAT', 'AMBIENT_PAD' ] ) {

			for ( const [ duration, sampleRate, bpm, seed ] of [[ 4, 44100, 120, 42 ], [ 6.01, 22050, 93.7, 7 ], [ 1.3, 8000, 300, - 5 ], [ 0.0001, 48000, 120, 1 ]] ) {

				const [ wasm, js ] = both( () => generateSynthTrack( { duration, sampleRate, bpm, style, seed } ) );
				assert.equal( wasm.left.length, Math.max( 1, Math.round( duration * sampleRate ) ) );
				for ( const side of [ 'left', 'right', 'mono' ] ) assert.ok( gap( wasm[ side ], js[ side ] ) < 3e-5, `${ style } ${ side } at ${ sampleRate }: ${ gap( wasm[ side ], js[ side ] ) }` );
				assert.ok( wasm.left.every( ( v ) => Math.abs( v ) < 0.9501 ) );

			}

		}

	} );

	it( 'play a tone with a glide, harmonics, an attack, a decay and a sway', () => {

		const count = 3001, first = 5, length = 2990;
		const note = [
			first, length, 0, 0.01, 0.0125, 0.3, 0.7, 1.5, 0.998, 0, 0, 0.05, 0.03, 0.8, 0.99, 0.9995, 0, 0, 0, 0,
			first, length, 0, 0.01, 0.0125, 0.3, 0.7, 0, 1, 0.4, 0.2, 0.02, 0.04, 0, 1, 1, 0.5, 0.00002, 0.1, 0.35
		];
		const { left, right, mono } = wasmRenderNotes( Float64Array.from( note ), count, 1, 0 );

		const at = ( i, side ) => {

			if ( i < first || i >= first + length ) return 0;

			const t = i - first, per = side ? 0.0125 : 0.01, from = side ? 0.7 : 0.3;
			const one = Math.sin( TURN * ( from + per * t - 1.5 * 0.998 ** t ) ) * ( side ? 0.03 : 0.05 ) * ( 1 - 0.8 * 0.99 ** t ) * 0.9995 ** t;
			const a = TURN * ( from + per * t );
			const two = ( Math.sin( a ) + 0.4 * Math.sin( 2 * a ) + 0.2 * Math.sin( 3 * a ) ) * ( side ? 0.04 : 0.02 ) * ( 1 + 0.5 * Math.sin( TURN * ( ( side ? 0.35 : 0.1 ) + 0.00002 * t ) ) );
			return Math.tanh( 1.15 * ( one + two ) ) / Math.tanh( 1.15 );

		};

		assert.ok( gap( left, Float32Array.from( left, ( _, i ) => at( i, 0 ) ) ) < 1e-5 );
		assert.ok( gap( right, Float32Array.from( right, ( _, i ) => at( i, 1 ) ) ) < 1e-5 );
		assert.ok( gap( mono, Float32Array.from( mono, ( _, i ) => ( left[ i ] + right[ i ] ) / 2 ) ) < 1e-7 );

	} );

	it( 'play noise from any sample on, limit the peak and fade out', () => {

		const noise = ( first, length, times, channels = [ 0, 1 ] ) => [ first, length, times, ...channels, 0, 0, 0, 1, 0, 0, 0.01, 0.01, 0, 1, 1, 0, 0, 0, 0 ];
		const play = ( ...notes ) => wasmRenderNotes( Float64Array.from( notes.flat() ), 1000, 99, 0 );

		for ( const times of [ 1, 2 ] ) {

			const whole = play( noise( 0, 1000, times ) );

			for ( const first of [ 0, 1, 2, 3, 130 ] ) {

				const part = play( noise( first, 333, times ) );
				assert.ok( gap( part.left.subarray( first, first + 333 ), whole.left.subarray( first, first + 333 ) ) < 1e-8 );
				assert.ok( part.left.every( ( v, i ) => i >= first && i < first + 333 || v === 0 ) );

			}

			const same = play( noise( 0, 1000, times, [ 0, 0 ] ) );
			assert.deepEqual( same.left, whole.left );
			assert.deepEqual( same.right, whole.left );
			assert.notDeepEqual( whole.left, whole.right );

		}

		const loud = [ 0, 1000, 0, 0.01, 0.01, 0.25, 0.25, 0, 1, 0, 0, 5, 5, 0, 1, 1, 0, 0, 0, 0 ];
		const { left } = wasmRenderNotes( Float64Array.from( loud ), 1000, 1, 100 );
		assert.ok( Math.abs( Math.max( ...left ) - 0.95 ) < 1e-6 );
		assert.equal( left[ 999 ], 0 );
		assert.ok( Math.abs( left[ 950 ] / left[ 850 ] ) < 0.5 );

	} );

	it( 'write 16-bit samples like Math.round()', () => {

		const odd = [ 0, - 0, 1, - 1, 2, - 2, NaN, Infinity, - Infinity, 0.5 / 32767, 1.5 / 32767, - 0.5 / 32768, - 1.5 / 32768, 1e-9, - 1e-9, 0.99999, - 0.99999 ];
		let seed = 3;
		const samples = Float32Array.from( { length: 5003 }, ( _, i ) => odd[ i ] ?? ( seed = Math.imul( seed, 48271 ) >>> 0 ) / 2147483648 - 1 );
		const right = samples.slice().reverse();
		const expect = ( v ) => Number.isFinite( v ) ? Math.round( Math.min( 1, Math.max( - 1, v ) ) * ( v < 0 ? 32768 : 32767 ) ) | 0 : 0;

		for ( const count of [ 5003, 5000, 3, 1 ] ) {

			const a = samples.subarray( 0, count ), b = right.subarray( 0, count );
			const [ wasm, js ] = both( () => encodeWavBuffer( [ a, b ], 44100 ) );
			assert.deepEqual( wasm, js );
			assert.deepEqual( new Int16Array( wasm.buffer, 44 ), Int16Array.from( { length: 2 * count }, ( _, i ) => expect( ( i % 2 ? b : a )[ i >> 1 ] ) ) );
			assert.deepEqual( new Int16Array( encodeWavBuffer( a, 44100 ).buffer, 44 ), Int16Array.from( a, expect ) );
			assert.deepEqual( encodeWavBuffer( [ Array.from( a ), Array.from( b ) ], 44100 ), js );

		}

		const floats = new Float32Array( encodeWavBuffer( [ samples, right ], 44100, 32 ).buffer, 44 );
		assert.deepEqual( Array.from( floats.subarray( 0, 18 ) ).filter( ( _, i ) => i % 2 === 0 ), [ 0, - 0, 1, - 1, 1, - 1, 0, 0, 0 ] );

	} );

	it( 'do not run with notes outside of the track or arrays of a wrong size', () => {

		const note = [ 0, 100, 0, 0.01, 0.01, 0, 0, 0, 1, 0, 0, 0.1, 0.1, 0, 1, 1, 0, 0, 0, 0 ];
		assert.ok( wasmRenderNotes( Float64Array.from( note ), 100, 1, 0 ) );
		assert.equal( wasmRenderNotes( Float64Array.from( note ), 99, 1, 0 ), null );
		assert.equal( wasmRenderNotes( Float64Array.from( note.slice( 1 ) ), 100, 1, 0 ), null );
		assert.equal( wasmRenderNotes( Float64Array.from( note ), 100, 1, 101 ), null );
		assert.equal( wasmPcm16( new Float32Array( 4 ), new Float32Array( 4 ), new Int16Array( 7 ) ), false );
		assert.equal( wasmPcm16( new Float32Array( 4 ), new Float32Array( 3 ), new Int16Array( 8 ) ), false );

	} );

} );
