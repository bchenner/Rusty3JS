import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, describe, it } from 'node:test';

import { extractScenePalette, extractSubjectMatte, trackFrameMotion } from '../../examples/jsm/scene/VideoMotionTracker.js';
import { setRustyWasmEnabled, wasmExtractSubjectMatte, wasmTrackPoints } from '../../examples/jsm/wasm/RustyWasmCore.js';

const GOLDEN = [ 'a9342340491f', '6e5e116ba2f9', 'e06337b99d8c', '5c1daab7833f', '7a3bf5a9e299', '861832962f03' ];

/** Brightness from 0 to 255 that changes smoothly, with a period of 4096. */
function wave( x ) {

	const t = Math.abs( ( x % 4096 + 4096 ) % 4096 - 2048 ) / 2048;
	return 255 * t * t * ( 3 - 2 * t );

}

/** A wall with a pattern, moved by (dx, dy), and in front of it a person with a hole in the shirt who walks. */
function createFrame( w, h, dx = 0, dy = 0, step = 0 ) {

	const frame = new Uint8Array( w * h * 4 );

	for ( let y = 0; y < h; y ++ ) {

		for ( let x = 0; x < w; x ++ ) {

			const u = ( x - dx ) * 256, v = ( y - dy ) * 256;
			const pattern = wave( u + wave( v * 0.7 ) * 6 ) * 0.2 + wave( v * 1.1 + wave( u * 0.4 ) * 9 ) * 0.2;
			const px = ( x + step ) / w - 0.5, py = y / h;
			const head = px * px * 90 + ( py - 0.35 ) * ( py - 0.35 ) * 35 < 1;
			const body = Math.abs( px ) < 0.17 && py > 0.55 && ! ( Math.abs( px ) < 0.05 && py > 0.7 && py < 0.85 );
			frame.set( head || body ? [ 220, 150 + pattern * 0.3, 120, 255 ] : [ 50 + pattern, 60 + pattern, 80 + pattern * 0.8, 255 ], ( y * w + x ) * 4 );

		}

	}

	return frame;

}

describe( 'Tracker kernels', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	it( 'gives the mattes of the first version', () => {

		const hashes = [];

		for ( const [ w, h ] of [[ 160, 90 ], [ 97, 61 ], [ 8, 8 ]] ) {

			for ( const before of [ createFrame( w, h ), null ] ) {

				const { matteRGBA, foregroundPixels } = wasmExtractSubjectMatte( createFrame( w, h, 2, 1, 3 ), before, w, h, 1.15 );
				hashes.push( createHash( 'sha256' ).update( matteRGBA ).update( `${ foregroundPixels }` ).digest( 'hex' ).slice( 0, 12 ) );

			}

		}

		assert.deepEqual( hashes, GOLDEN );

	} );

	it( 'gives the same mattes as JavaScript, but for the last digit', () => {

		for ( let i = 0; i < 40; i ++ ) {

			const w = 8 + i * 13 % 90, h = 8 + i * 7 % 50;
			const frame = createFrame( w, h, i % 5, i % 3, 2 ), before = i % 2 ? createFrame( w, h ) : null;
			const options = { sensitivity: 0.3 + i % 7 * 0.4 };
			const kernel = extractSubjectMatte( frame, before, w, h, options );
			const { matteRGBA } = extractSubjectMatte( frame, before, w, h, { ...options, useWasm: false } );

			assert.equal( kernel.backend, 'wasm' );
			assert.ok( kernel.matteRGBA.every( ( v, k ) => Math.abs( v - matteRGBA[ k ] ) <= 1 ), `${ w } x ${ h }` );

		}

	} );

	it( 'has room for the sums of a large bright background', () => {

		const w = 2560, h = 1440, frame = new Uint8Array( w * h * 4 );

		for ( let i = 0; i < w * h; i ++ ) {

			const x = i % w, y = ( i - x ) / w;
			frame.fill( y > 500 && x > 900 && x < 1500 ? 200 : ( i % 5 ? 255 : 100 ), i * 4, i * 4 + 4 );

		}

		const kernel = extractSubjectMatte( frame, null, w, h ), js = extractSubjectMatte( frame, null, w, h, { useWasm: false } );
		assert.equal( kernel.backend, 'wasm' );
		assert.ok( kernel.matteRGBA.every( ( v, i ) => Math.abs( v - js.matteRGBA[ i ] ) <= 1 ) );

	} );

	it( 'finds the movement of the camera, not that of the person', () => {

		for ( const [ w, h, dx, dy ] of [[ 256, 144, 3, - 2 ], [ 161, 91, - 1.5, 0.75 ], [ 320, 180, 4, - 3 ]] ) {

			const frames = [ createFrame( w, h ), createFrame( w, h, dx, dy, 6 ) ];
			const kernel = trackFrameMotion( ...frames, w, h ), js = trackFrameMotion( ...frames, w, h, { useWasm: false } );

			assert.equal( kernel.backend, 'wasm' );
			assert.equal( js.backend, 'js' );
			assert.ok( kernel.inliers >= 20, `${ kernel.inliers } points` );
			assert.ok( Math.abs( kernel.dx * w - dx ) < 0.25 && Math.abs( kernel.dy * h - dy ) < 0.25, `${ kernel.dx * w }, ${ kernel.dy * h }` );
			assert.ok( Math.abs( kernel.scale - 1 ) < 0.002 && Math.abs( kernel.rot ) < 0.002 );

			assert.ok( Math.abs( kernel.tracked - js.tracked ) <= 1 );
			for ( const key of [ 'dx', 'dy', 'scale', 'rot' ] ) assert.ok( Math.abs( kernel[ key ] - js[ key ] ) < 1e-4, `${ key }: ${ kernel[ key ] }, ${ js[ key ] }` );

		}

	} );

	it( 'finds no movement in frames without corners', () => {

		const grey = new Uint8Array( 64 * 48 * 4 ).fill( 128 );

		for ( const useWasm of [ true, false ] ) {

			const { dx, dy, scale, rot, tracked, confidence } = trackFrameMotion( grey, grey, 64, 48, { useWasm } );
			assert.deepEqual( { dx, dy, scale, rot, tracked, confidence }, { dx: 0, dy: 0, scale: 1, rot: 0, tracked: 0, confidence: 0 } );

		}

	} );

	it( 'takes frames at any place in memory and leaves wrong input to JavaScript', () => {

		const w = 64, h = 40, frame = createFrame( w, h ), next = createFrame( w, h, 1, 1 );
		const shifted = new Uint8Array( frame.length + 1 );
		shifted.set( frame, 1 );

		assert.deepEqual( wasmExtractSubjectMatte( shifted.subarray( 1 ), null, w, h ), wasmExtractSubjectMatte( frame, null, w, h ) );
		assert.deepEqual( wasmTrackPoints( Buffer.from( frame ), next, w, h ), wasmTrackPoints( frame, next, w, h ) );

		assert.equal( wasmExtractSubjectMatte( frame, null, w, h + 1 ), null );
		assert.equal( wasmExtractSubjectMatte( frame, null, 4, h ), null );
		assert.equal( wasmTrackPoints( frame, next, 24, 24 ), null );
		assert.equal( wasmTrackPoints( frame, frame.subarray( 4 ), w, h ), null );

		setRustyWasmEnabled( false );
		assert.equal( wasmExtractSubjectMatte( frame, null, w, h ), null );
		assert.equal( wasmTrackPoints( frame, next, w, h ), null );

	} );

	it( 'takes the palette of a frame', () => {

		const { dominant, primaryAccentHex, inkHex } = extractScenePalette( createFrame( 160, 90 ), 160, 90 );
		assert.ok( dominant[ 2 ] > dominant[ 0 ], 'the wall is blue' );
		assert.match( primaryAccentHex, /^#f/ ); // the person is red
		assert.equal( inkHex, '#faf7f0' );

	} );

} );
