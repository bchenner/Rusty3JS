import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { initRustyWasm, setRustyWasmEnabled, wasmMeasureSpectra } from '../../examples/jsm/wasm/RustyWasmCore.js';
import { hannWindow, measureSpectra } from '../../examples/jsm/fx/AudioSpectra.js';
import { analyzePCMToEnvelope } from '../../examples/jsm/fx/AudioReactiveDriver.js';
import { analyzeBeatGrid } from '../../examples/jsm/fx/BeatGridAnalyzer.js';
import { analyzeVoiceoverToLipSync, synthesizeFormantSpeech } from '../../examples/jsm/animation/AudioLipSyncAnalyzer.js';

/**
 * @param {number} count - How many samples.
 * @return {Float32Array} A sound with a beat, two notes and some noise.
 */
function sound( count ) {

	let seed = 7;

	return Float32Array.from( { length: count }, ( _, i ) => {

		seed = Math.imul( seed, 48271 ) >>> 0;
		const beat = Math.exp( - ( i % 9000 ) / 1500 );
		return 0.6 * beat * Math.sin( i * 0.008 ) + 0.2 * Math.sin( i * 0.06 ) + 0.1 * Math.sin( i * 0.7 ) + 0.1 * beat * ( seed / 4294967296 - 0.5 );

	} );

}

describe( 'spectrum kernel', () => {

	before( async () => {

		await initRustyWasm();

	} );

	after( () => setRustyWasmEnabled( true ) );

	it( 'gives the same numbers as JavaScript for pieces of all sizes', () => {

		const samples = sound( 30000 );

		for ( const size of [ 8, 16, 64, 128, 512, 1024, 2048, 4096 ] ) {

			for ( const loud of [ false, true ] ) {

				// Pieces in any order, some of them partly or wholly outside of the sound
				const starts = Int32Array.of( - size / 2, 0, 7, 900, - 3 * size, 30000 - size, 30001 - size, 29990, 12000, 12001, 40000 );
				const edges = Uint32Array.of( 1, 2, 2, size / 4, size / 2 + 1 );
				const wasm = measureSpectra( samples, hannWindow( size ), starts, edges, loud ), js = measureSpectra( samples, hannWindow( size ), starts, edges, loud, null );

				assert.deepEqual( [ wasm.backend, js.backend, wasm.stride, wasm.values.length ], [ 'wasm', 'js', 10, 110 ] );

				for ( let k = 0; k < 10; k ++ ) {

					const a = wasm.values.filter( ( _, i ) => i % 10 === k ), b = js.values.filter( ( _, i ) => i % 10 === k );
					const top = Math.max( 1e-3, ...b );
					a.forEach( ( v, i ) => assert.ok( Math.abs( v - b[ i ] ) <= 5e-6 * top, `size ${ size }, number ${ k } of piece ${ i }: ${ v }, ${ b[ i ] }` ) );

				}

			}

		}

	} );

	it( 'finds how strong a tone is, in the band where it is', () => {

		const size = 1024, tone = Float32Array.from( { length: 4000 }, ( _, i ) => 0.5 * Math.sin( 2 * Math.PI * 40 * i / size ) ), window = hannWindow( size );
		const [ squares, peak, low, right, high, ...rises ] = wasmMeasureSpectra( tone, window, Int32Array.of( 500 ), Uint32Array.of( 1, 30, 50, 513 ), false );

		assert.ok( Math.abs( squares - size / 8 ) < 1e-3 );
		assert.ok( Math.abs( peak - 0.5 ) < 1e-3 );
		assert.ok( low + high < 1e-3 );

		// A tone has half of its power below zero, and the window of Hann keeps 3/8
		assert.ok( Math.abs( Math.sqrt( 4 * right / ( size * size * 3 / 8 ) ) - 0.5 ) < 1e-4 );
		assert.deepEqual( rises, [ 0, 0, 0 ] );

	} );

	it( 'counts what gets stronger from piece to piece, also from one group of pieces to the next', () => {

		// Silence, and a tone that starts at sample 9000 and gets no louder then
		const samples = Float32Array.from( { length: 40000 }, ( _, i ) => i < 9000 ? 0 : 0.5 * Math.sin( Math.PI * i / 8 ) );
		const starts = Int32Array.from( { length: 36 }, ( _, i ) => i * 1024 );

		for ( const loud of [ false, true ] ) {

			const values = wasmMeasureSpectra( samples, hannWindow( 1024 ), starts, Uint32Array.of( 1, 513 ), loud );
			const rises = Array.from( starts, ( _, i ) => values[ 4 * i + 3 ] );
			assert.ok( rises.every( ( v, i ) => i === 8 || i === 9 ? v > 0.01 : v < 1e-3 ), `${ rises }` );

		}

	} );

	it( 'gives the same envelope and beats as JavaScript', () => {

		const samples = sound( 400000 ), options = { fftSize: 512, hopFps: 25, bassRange: [ 30, 200 ], midRange: [ 300, 1500 ], trebleRange: [ 1500, 30000 ] };
		const run = () => [ analyzePCMToEnvelope( samples, 44100, options ), analyzePCMToEnvelope( samples, 44100, { normalize: false } ), analyzeBeatGrid( samples, 44100 ) ];

		const wasm = run();
		setRustyWasmEnabled( false );
		const js = run();
		setRustyWasmEnabled( true );

		for ( const i of [ 0, 1 ] ) {

			for ( const [ name, values ] of Object.entries( js[ i ].frames ) ) {

				values.forEach( ( v, f ) => assert.ok( Math.abs( v - wasm[ i ].frames[ name ][ f ] ) < 2e-6, `${ name } ${ f }` ) );

			}

		}

		assert.deepEqual( [ wasm[ 2 ].backend, js[ 2 ].backend ], [ 'wasm', 'js' ] );
		assert.deepEqual( wasm[ 2 ].beats, js[ 2 ].beats );
		assert.deepEqual( wasm[ 2 ].bars, js[ 2 ].bars );
		// 294 beats in a minute, of which it takes every second one
		assert.ok( Math.abs( wasm[ 2 ].bpm - 44100 / 9000 * 30 ) < 1, `${ wasm[ 2 ].bpm }` );

	} );

	it( 'takes a list of numbers, and analyzes beats with a length that is not a power of two', () => {

		const samples = sound( 60000 );
		assert.deepEqual( analyzePCMToEnvelope( Array.from( samples ), 44100 ).frames, analyzePCMToEnvelope( samples, 44100 ).frames );
		assert.deepEqual( analyzeBeatGrid( samples, 44100, { fftSize: 1000 } ).beats, analyzeBeatGrid( samples, 44100, { fftSize: 1024 } ).beats );

	} );

	it( 'finds the same mouth shapes in a voice with and without the kernel, and takes broken samples as silence', () => {

		const { samples, sampleRate } = synthesizeFormantSpeech( 'some people see the moon as a face above the fields' );
		const broken = samples.slice(), silent = samples.slice();
		broken.fill( NaN, 9000, 12000 );
		silent.fill( 0, 9000, 12000 );
		const [ wasm, js, a, b ] = [[ samples, true ], [ samples, false ], [ broken, true ], [ silent, true ]].map( ( [ voice, enabled ] ) => {

			setRustyWasmEnabled( enabled );
			return analyzeVoiceoverToLipSync( voice, { sampleRate } ).keyframes;

		} );
		setRustyWasmEnabled( true );

		assert.ok( new Set( wasm.map( ( k ) => k.viseme ) ).size > 4 );
		assert.deepEqual( wasm, js );
		assert.deepEqual( a, b );

	} );

	it( 'does not run for a wrong size or wrong bands', () => {

		const run = ( size, ...edges ) => wasmMeasureSpectra( sound( 1000 ), hannWindow( size ), Int32Array.of( 0 ), Uint32Array.from( edges ), false );

		assert.ok( run( 64, 1, 33 ) );
		assert.equal( run( 60, 1, 31 ), null );
		assert.equal( run( 4, 1, 3 ), null );
		assert.equal( run( 64, 0, 33 ), null );
		assert.equal( run( 64, 1, 34 ), null );
		assert.equal( run( 64, 1 ), null );

	} );

} );
