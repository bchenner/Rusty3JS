/**
 * Rusty3JS: VideoFrameBridge reads the frames of long videos one by one and encodes mattes in batches.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { extractVideoSubjectMattes, trackVideoFileCamera } from '../../examples/jsm/offline/VideoFrameBridge.js';

const dir = fs.mkdtempSync( path.join( os.tmpdir(), 'rusty3js-bridge-' ) );
test.after( () => fs.rmSync( dir, { recursive: true, force: true } ) );

test( 'makes a matte for each frame of a video that needs several batches', () => {

	const video = path.join( dir, 'video.mp4' );
	const made = spawnSync( 'ffmpeg', [ '-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=128x128:rate=30:duration=10', '-c:v', 'libx264', '-preset', 'ultrafast', video ], { encoding: 'utf8' } );
	assert.equal( made.status, 0, made.stderr );

	const options = { fps: 30, matteWidth: 64, matteHeight: 64 };
	const long = extractVideoSubjectMattes( video, path.join( dir, 'long' ), options );
	const short = extractVideoSubjectMattes( video, path.join( dir, 'short' ), { ...options, maxSeconds: 1 } );
	const read = ( { outDir }, i ) => fs.readFileSync( path.join( outDir, `${ String( i ).padStart( 6, '0' ) }.png` ) );

	assert.deepEqual( [ long.frameCount, short.frameCount ], [ 300, 30 ] );
	assert.equal( fs.readdirSync( long.outDir ).length, 300 );
	assert.ok( read( long, 29 ).equals( read( short, 29 ) ) );
	assert.ok( ! read( long, 256 ).equals( read( long, 0 ) ) );

	assert.equal( trackVideoFileCamera( video, { trackWidth: 64, trackHeight: 64 } ).frames.length, 300 );

} );

test( 'says what is wrong with a video', () => {

	const missing = path.join( dir, 'missing.mp4' );
	assert.throws( () => trackVideoFileCamera( missing ), /trackVideoFileCamera failed for .*missing\.mp4.*No such file/s );
	assert.throws( () => extractVideoSubjectMattes( missing, path.join( dir, 'none' ) ), /extractVideoSubjectMattes failed for .*missing\.mp4.*No such file/s );

} );
