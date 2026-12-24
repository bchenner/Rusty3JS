/**
 * Rusty3JS: moving sounds and the room around them, with the Schrimp kernels of `smp/mixer.smp` and without.
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { initRustyWasm, setRustyWasmEnabled, wasmMixSources } from '../../examples/jsm/wasm/RustyWasmCore.js';
import { computeSpatialGains, mixSpatialAudioScene } from '../../examples/jsm/offline/SpatialAudioMixer.js';

const sampleRate = 16000;

/**
 * @param {number} count - How many samples.
 * @param {number} step - How far the phase moves with each sample.
 * @return {Float32Array} A tone.
 */
function tone( count, step ) {

	return Float32Array.from( { length: count }, ( _, i ) => 0.4 * Math.sin( i * step ) );

}

/**
 * Mixes a scene with and without the kernels, which have to agree.
 *
 * @param {Object} scene - Options of `mixSpatialAudioScene()`.
 * @return {Object} The mix.
 */
function mixBoth( scene ) {

	setRustyWasmEnabled( false );
	const js = mixSpatialAudioScene( { sampleRate, ...scene } );
	setRustyWasmEnabled( true );
	const wasm = mixSpatialAudioScene( { sampleRate, ...scene } );

	for ( const side of [ 'left', 'right' ] ) {

		assert.equal( wasm[ side ].length, js[ side ].length );
		assert.ok( wasm[ side ].every( ( v, i ) => Math.abs( v - js[ side ][ i ] ) < 1e-5 ), side );

	}

	return wasm;

}

describe( 'SpatialAudioMixer with Schrimp kernels', () => {

	before( async () => {

		await initRustyWasm();
		assert.ok( wasmMixSources( [], 10, null ) );

	} );
	after( () => setRustyWasmEnabled( true ) );

	it( 'agrees with JavaScript for sources that move, repeat, start early or late and are very short', () => {

		const sources = [
			{ samples: tone( 9000, 0.1 ), positionTrack: ( t ) => [ 40 * t - 20, 0, - 3 ], dopplerScale: 2 },
			{ samples: tone( 700, 0.03 ), loop: true, startTime: 0.21, position: [ 3, 1, 2 ], reverbSend: 0 },
			{ samples: tone( 9000, 0.2 ), startTime: - 0.4, position: [ - 1, 0, 0 ], model: 'LINEAR' },
			{ samples: Float32Array.of( 0.2 ), loop: true, position: [ 0, 0, 1 ], volume: 0.3 },
			{ samples: Float32Array.of( 0.2, - 0.2, 0.1 ), startTime: 0.5 }
		];

		for ( const reverbDecay of [ 0, 0.9 ] ) {

			const listenerTrack = ( t ) => ( { position: { x: 0, y: 0, z: 5 * t }, forward: [ Math.sin( t ), 0, - Math.cos( t ) ] } );
			mixBoth( { duration: 1.001, reverbDecay, sources } );
			mixBoth( { duration: 1.001, reverbDecay, sources, listenerTrack } );

		}

	} );

	it( 'plays a source as loud as computeSpatialGains() says, until it ends', () => {

		const { left, right } = mixBoth( { duration: 1, reverbDecay: 0, sources: [ { samples: new Float32Array( 8000 ).fill( 0.5 ), position: [ 2, 0, - 3 ] } ] } );
		const { leftGain, rightGain } = computeSpatialGains( [ 0, 0, 0 ], [ 1, 0, 0 ], [ 0, 0, - 1 ], [ 2, 0, - 3 ] );
		assert.ok( Math.abs( left[ 7000 ] - 0.5 * leftGain ) < 1e-6 && Math.abs( right[ 7000 ] - 0.5 * rightGain ) < 1e-6 );
		assert.ok( left[ 7999 ] > 0 && left.subarray( 8000 ).every( ( v ) => v === 0 ) );

	} );

	it( 'raises the pitch of a source that comes closer, or that the listener goes to', () => {

		const crossings = ( { left } ) => left.reduce( ( n, v, i ) => n + ( i > 0 && v >= 0 && left[ i - 1 ] < 0 ? 1 : 0 ), 0 );
		const samples = tone( 40000, 0.4 ), scene = { duration: 1, reverbDecay: 0 };
		const still = crossings( mixBoth( { ...scene, sources: [ { samples, position: [ 0, 0, - 50 ] } ] } ) );
		const coming = crossings( mixBoth( { ...scene, sources: [ { samples, position: ( t ) => [ 0, 0, 34.3 * t - 50 ] } ] } ) );
		const going = crossings( mixBoth( { ...scene, listenerTrack: ( t ) => ( { position: [ 0, 0, - 34.3 * t ] } ), sources: [ { samples, position: [ 0, 0, - 50 ] } ] } ) );
		assert.ok( Math.abs( coming / still - 1 / 0.9 ) < 0.002 && Math.abs( going - coming ) <= 1, `${ still } ${ coming } ${ going }` );

	} );

	it( 'lets the room sound on after a source, ever more quietly', () => {

		const { left, right } = mixBoth( { duration: 3, reverbDecay: 0.5, reverbMix: 1, sources: [ { samples: tone( 1600, 0.3 ), startTime: 0.1, reverbSend: 1 } ] } );
		const loudness = ( from ) => Math.hypot( ...left.subarray( from, from + 1600 ), ...right.subarray( from, from + 1600 ) );
		assert.equal( loudness( 0 ), 0 );
		assert.ok( loudness( 3200 ) > 0.1 );
		for ( let from = 3200; from < 16000; from += 1600 ) assert.ok( loudness( from + 1600 ) < loudness( from ) );
		assert.ok( loudness( 46000 ) < 1e-6 );

	} );

} );
