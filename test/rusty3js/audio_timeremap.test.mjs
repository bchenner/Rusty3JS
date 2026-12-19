import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
	encodeWavBuffer,
	generateSynthTrack,
	buildMuxArgs,
	muxAudioVideo,
	probeMedia
} from '../../examples/jsm/offline/AudioTrackMuxer.js';
import {
	AudioReactiveDriver,
	parseWavBuffer
} from '../../examples/jsm/fx/AudioReactiveDriver.js';
import { TimeRemapper } from '../../examples/jsm/animation/TimeRemapper.js';

function assertClose( actual, expected, eps = 1e-5, message = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, diff=${ Math.abs( actual - expected ) }, eps=${ eps }`
	);

}

/**
 * High-resolution composite trapezoidal numerical integration of `fn` over `[a, b]`.
 *
 * @param {Function} fn - Integrand `f( t )`.
 * @param {number} a - Lower bound.
 * @param {number} b - Upper bound.
 * @param {number} [steps=40000] - Number of uniform subdivisions.
 * @return {number} Numerical integral approximation.
 */
function integrateTrapezoidal( fn, a, b, steps = 40000 ) {

	if ( b === a ) return 0;

	const h = ( b - a ) / steps;
	let sum = 0.5 * ( fn( a ) + fn( b ) );

	for ( let i = 1; i < steps; i ++ ) {

		sum += fn( a + i * h );

	}

	return sum * h;

}

/**
 * High-resolution composite Simpson's 1/3 numerical integration of `fn` over `[a, b]`.
 *
 * @param {Function} fn - Integrand `f( t )`.
 * @param {number} a - Lower bound.
 * @param {number} b - Upper bound.
 * @param {number} [evenSteps=20000] - Even number of subdivisions.
 * @return {number} Numerical integral approximation.
 */
function integrateSimpson( fn, a, b, evenSteps = 20000 ) {

	if ( b === a ) return 0;

	const n = ( evenSteps & 1 ) === 0 ? evenSteps : evenSteps + 1;
	const h = ( b - a ) / n;
	let sum = fn( a ) + fn( b );

	for ( let i = 1; i < n; i ++ ) {

		sum += ( ( i & 1 ) === 1 ? 4 : 2 ) * fn( a + i * h );

	}

	return sum * ( h / 3 );

}

describe( 'Rusty3JS AudioTrackMuxer — WAV Encoder & Studio Synth', () => {

	it( 'encodeWavBuffer encodes mono 16-bit PCM & stereo 32-bit IEEE float and clamps out-of-range samples cleanly', () => {

		const sampleRate = 44100;
		const mono = new Float32Array( [ - 2.5, - 1.0, - 0.5, 0.0, 0.5, 1.0, 3.2, NaN ] );
		const wav16 = encodeWavBuffer( mono, sampleRate, 16 );

		assert.ok( wav16 instanceof Uint8Array );
		assert.equal( wav16.byteLength, 44 + mono.length * 2 );

		const decoded16 = parseWavBuffer( wav16 );
		assert.equal( decoded16.sampleRate, sampleRate );
		assert.equal( decoded16.numChannels, 1 );
		assert.equal( decoded16.bitsPerSample, 16 );
		assert.equal( decoded16.samples.length, mono.length );
		assertClose( decoded16.samples[ 0 ], - 1.0, 1e-4, 'clamped negative overflow' );
		assertClose( decoded16.samples[ 1 ], - 1.0, 1e-4, 'exact -1' );
		assertClose( decoded16.samples[ 2 ], - 0.5, 1e-4, 'exact -0.5' );
		assertClose( decoded16.samples[ 3 ], 0.0, 1e-5, 'exact 0' );
		assertClose( decoded16.samples[ 4 ], 0.5, 1e-4, 'exact +0.5' );
		assertClose( decoded16.samples[ 5 ], 1.0, 1e-4, 'exact +1' );
		assertClose( decoded16.samples[ 6 ], 1.0, 1e-4, 'clamped positive overflow' );
		assertClose( decoded16.samples[ 7 ], 0.0, 1e-5, 'NaN sanitized to 0' );

		// Stereo 32-bit IEEE float exact round-trip (downmixed average verified via parseWavBuffer)
		const left = new Float32Array( [ 0.25, - 0.75, 1.5, - 0.2 ] );
		const right = new Float32Array( [ 0.75, - 0.25, 0.5, 0.2 ] );
		const wav32 = encodeWavBuffer( [ left, right ], 48000, 32 );

		assert.ok( wav32 instanceof Uint8Array );
		assert.equal( wav32.byteLength, 44 + left.length * 2 * 4 );

		const decoded32 = parseWavBuffer( wav32 );
		assert.equal( decoded32.sampleRate, 48000 );
		assert.equal( decoded32.numChannels, 2 );
		assert.equal( decoded32.bitsPerSample, 32 );
		assertClose( decoded32.samples[ 0 ], 0.5, 1e-6 );
		assertClose( decoded32.samples[ 1 ], - 0.5, 1e-6 );
		assertClose( decoded32.samples[ 2 ], 0.75, 1e-6 ); // (clamp(1.5)=1.0 + 0.5) / 2
		assertClose( decoded32.samples[ 3 ], 0.0, 1e-6 );

	} );

	it( 'encodeWavBuffer validates invalid inputs loudly', () => {

		assert.throws( () => encodeWavBuffer( [] ), /must not be empty/ );
		assert.throws( () => encodeWavBuffer( [ new Float32Array( 4 ), new Float32Array( 5 ) ] ), /does not match/ );
		assert.throws( () => encodeWavBuffer( new Float32Array( 4 ), 0, 16 ), /Invalid sampleRate/ );
		assert.throws( () => encodeWavBuffer( new Float32Array( 4 ), 44100, 24 ), /Unsupported bitDepth/ );

	} );

	it( 'generateSynthTrack produces deterministic stereo studio tracks across all styles', () => {

		const a = generateSynthTrack( { duration: 2.0, sampleRate: 44100, bpm: 120, style: 'CINEMA_PULSE', seed: 42 } );
		const b = generateSynthTrack( { duration: 2.0, sampleRate: 44100, bpm: 120, style: 'CINEMA_PULSE', seed: 42 } );
		const c = generateSynthTrack( { duration: 2.0, sampleRate: 44100, bpm: 120, style: 'CINEMA_PULSE', seed: 99 } );

		assert.equal( a.sampleRate, 44100 );
		assert.equal( a.duration, 2.0 );
		assert.equal( a.bpm, 120 );
		assert.equal( a.left.length, 88200 );
		assert.equal( a.right.length, 88200 );
		assert.equal( a.mono.length, 88200 );
		assert.ok( a.wavBuffer instanceof Uint8Array );

		// Bit-for-bit identical for identical seed & options
		assert.deepEqual( a.left, b.left );
		assert.deepEqual( a.right, b.right );
		assert.deepEqual( a.mono, b.mono );
		assert.deepEqual( a.wavBuffer, b.wavBuffer );

		// Different seed changes output deterministically
		let diffCount = 0;

		for ( let i = 0; i < a.mono.length; i += 100 ) {

			if ( a.mono[ i ] !== c.mono[ i ] ) diffCount ++;

		}

		assert.ok( diffCount > 50, 'Different seed should vary waveform' );

		// Stereo width check & strict [-1, 1] bounds across all 3 presets
		for ( const style of [ 'CINEMA_PULSE', 'EXPLAINER_BEAT', 'AMBIENT_PAD' ] ) {

			const track = generateSynthTrack( { duration: 1.5, sampleRate: 44100, bpm: 120, style, seed: 7 } );
			let maxAbs = 0;
			let stereoDiff = 0;

			for ( let i = 0; i < track.left.length; i ++ ) {

				const l = track.left[ i ];
				const r = track.right[ i ];
				assert.ok( Number.isFinite( l ) && Number.isFinite( r ) );
				assert.ok( l >= - 1 && l <= 1 && r >= - 1 && r <= 1 );
				maxAbs = Math.max( maxAbs, Math.abs( l ), Math.abs( r ) );
				stereoDiff += Math.abs( l - r );

			}

			assert.ok( maxAbs > 0.25, `${ style } should have audible energy (maxAbs=${ maxAbs })` );
			assert.ok( stereoDiff > 10, `${ style } should produce genuine stereo spread` );

		}

		assert.throws( () => generateSynthTrack( { style: 'UNKNOWN_STYLE' } ), /Unknown style/ );

	} );

	it( 'generateSynthTrack round-trips into AudioReactiveDriver.fromWavBuffer with strong bass & onset peaks on beats', () => {

		const bpm = 120;
		const beatSec = 60 / bpm; // 0.5s
		const track = generateSynthTrack( {
			duration: 4.0,
			sampleRate: 44100,
			bpm,
			style: 'CINEMA_PULSE',
			seed: 42
		} );

		const driver = AudioReactiveDriver.fromWavBuffer( track.wavBuffer, { hopFps: 60, fftSize: 1024 } );
		assertClose( driver.duration, 4.0, 1e-3 );

		// Measure peak bass & onset in a tight ±35ms window around each beat vs off-beat valleys
		const beatIndices = [ 1, 2, 3, 4, 5, 6, 7 ];
		let avgBeatBass = 0;
		let avgBeatOnset = 0;
		let avgValleyBass = 0;
		let avgValleyOnset = 0;

		for ( const bi of beatIndices ) {

			const bt = bi * beatSec;
			let localMaxBass = 0;
			let localMaxOnset = 0;

			for ( let dt = - 0.02; dt <= 0.04; dt += 0.005 ) {

				const s = driver.evaluate( bt + dt );
				if ( s.bass > localMaxBass ) localMaxBass = s.bass;
				if ( s.onset > localMaxOnset ) localMaxOnset = s.onset;

			}

			assert.ok( localMaxBass > 0.65, `Expected strong bass peak at beat ${ bi } (${ bt }s), got ${ localMaxBass }` );
			assert.ok( localMaxOnset > 0.55, `Expected strong onset peak at beat ${ bi } (${ bt }s), got ${ localMaxOnset }` );

			avgBeatBass += localMaxBass;
			avgBeatOnset += localMaxOnset;

			// Off-beat valley 0.35s after beat hit
			const valley = driver.evaluate( bt + 0.35 );
			avgValleyBass += valley.bass;
			avgValleyOnset += valley.onset;

		}

		avgBeatBass /= beatIndices.length;
		avgBeatOnset /= beatIndices.length;
		avgValleyBass /= beatIndices.length;
		avgValleyOnset /= beatIndices.length;

		assert.ok( avgBeatBass > avgValleyBass * 2.5, `Beat bass (${ avgBeatBass }) must strongly exceed valley (${ avgValleyBass })` );
		assert.ok( avgBeatOnset > avgValleyOnset * 3.0, `Beat onset (${ avgBeatOnset }) must strongly exceed valley (${ avgValleyOnset })` );

		// Also verify EXPLAINER_BEAT round-trips with crisp beats
		const explainer = generateSynthTrack( { duration: 3.0, bpm: 120, style: 'EXPLAINER_BEAT', seed: 11 } );
		const explainerDriver = AudioReactiveDriver.fromWavBuffer( explainer.wavBuffer );
		const beatState = explainerDriver.evaluate( 1.02 );
		assert.ok( beatState.bass > 0.5, `Expected strong EXPLAINER_BEAT bass at 1.02s, got ${ beatState.bass }` );

	} );

} );

describe( 'Rusty3JS AudioTrackMuxer — FFmpeg CLI Builder & Media Probe', () => {

	it( 'buildMuxArgs constructs clean single-track muxing arguments', () => {

		const args = buildMuxArgs( {
			videoPath: 'render/shot.mp4',
			audioTracks: [ { path: 'audio/score.wav' } ],
			outputPath: 'final/shot_audio.mp4'
		} );

		assert.ok( args.includes( '-i' ) );
		assert.equal( args[ args.indexOf( '-i' ) + 1 ], 'render/shot.mp4' );
		assert.ok( args.includes( 'audio/score.wav' ) );
		assert.ok( ! args.includes( '-filter_complex' ), 'Unfiltered single track should not require -filter_complex' );
		assert.deepEqual( args.slice( args.indexOf( '-map' ), args.indexOf( '-map' ) + 4 ), [ '-map', '0:v:0', '-map', '1:a:0' ] );
		assert.equal( args[ args.indexOf( '-c:v' ) + 1 ], 'copy' );
		assert.equal( args[ args.indexOf( '-c:a' ) + 1 ], 'aac' );
		assert.equal( args[ args.indexOf( '-b:a' ) + 1 ], '192k' );
		assert.ok( args.includes( '-shortest' ) );
		assert.equal( args[ args.indexOf( '-movflags' ) + 1 ], '+faststart' );
		assert.equal( args[ args.length - 1 ], 'final/shot_audio.mp4' );

		// Single track WITH gain/fade/delay uses -filter_complex cleanly
		const filtered = buildMuxArgs( {
			videoPath: 'in.mp4',
			audioTracks: [ { path: 'music.wav', delaySeconds: 0.75, gain: 0.6, fadeIn: 0.5, fadeOut: 1.0, duration: 5.0, loop: true } ],
			outputPath: 'out.mp4',
			videoCopy: false,
			audioCodec: 'libopus',
			audioBitrate: '128k',
			shortest: false,
			faststart: false
		} );

		assert.ok( filtered.includes( '-stream_loop' ) );
		assert.equal( filtered[ filtered.indexOf( '-stream_loop' ) + 1 ], '-1' );
		assert.equal( filtered[ filtered.indexOf( '-c:v' ) + 1 ], 'libx264' );
		assert.equal( filtered[ filtered.indexOf( '-c:a' ) + 1 ], 'libopus' );
		assert.equal( filtered[ filtered.indexOf( '-b:a' ) + 1 ], '128k' );
		assert.ok( ! filtered.includes( '-shortest' ) );
		assert.ok( ! filtered.includes( '-movflags' ) );

		const fc = filtered[ filtered.indexOf( '-filter_complex' ) + 1 ];
		assert.equal( fc, '[1:a]volume=0.6,afade=t=in:st=0:d=0.5,afade=t=out:st=4:d=1,adelay=750:all=1[aout]' );

	} );

	it( 'buildMuxArgs constructs exact multi-track -filter_complex mixing graph (voiceover + music + SFX)', () => {

		const options = {
			videoPath: 'shots/scene.mp4',
			audioTracks: [
				{ path: 'audio/voiceover.wav', delaySeconds: 0.25, gain: 1.15 },
				{ path: 'audio/music.wav', gain: 0.25, fadeIn: 0.5, fadeOut: 1.2, loop: true },
				{ path: 'audio/whoosh_sfx.wav', delaySeconds: 3.5, gain: 0.85, fadeIn: 0.05 }
			],
			outputPath: 'out/master.mp4',
			duration: 10.0,
			audioCodec: 'aac',
			audioBitrate: '256k'
		};

		const args1 = buildMuxArgs( options );
		const args2 = buildMuxArgs( options );
		assert.deepEqual( args1, args2, 'buildMuxArgs must be 100% deterministic' );

		const fcIdx = args1.indexOf( '-filter_complex' );
		assert.ok( fcIdx !== - 1 );
		const fc = args1[ fcIdx + 1 ];

		assert.ok( fc.includes( '[1:a]volume=1.15,adelay=250:all=1[a0]' ), `Missing voiceover chain in: ${ fc }` );
		assert.ok( fc.includes( '[2:a]volume=0.25,afade=t=in:st=0:d=0.5,afade=t=out:st=8.8:d=1.2[a1]' ), `Missing music chain in: ${ fc }` );
		assert.ok( fc.includes( '[3:a]volume=0.85,afade=t=in:st=0:d=0.05,adelay=3500:all=1[a2]' ), `Missing SFX chain in: ${ fc }` );
		assert.ok( fc.includes( '[a0][a1][a2]amix=inputs=3:duration=longest:dropout_transition=0:normalize=0[aout]' ), `Missing amix stage in: ${ fc }` );

		// Loop flag placed directly before music input
		const loopIdx = args1.indexOf( '-stream_loop' );
		assert.ok( loopIdx !== - 1 );
		assert.equal( args1[ loopIdx + 1 ], '-1' );
		assert.equal( args1[ loopIdx + 2 ], '-i' );
		assert.equal( args1[ loopIdx + 3 ], 'audio/music.wav' );

		assert.equal( args1[ args1.indexOf( '-b:a' ) + 1 ], '256k' );
		assert.deepEqual( args1.slice( args1.indexOf( '-map' ), args1.indexOf( '-map' ) + 4 ), [ '-map', '0:v:0', '-map', '[aout]' ] );

		// Validation errors
		assert.throws( () => buildMuxArgs( { outputPath: 'out.mp4' } ), /videoPath/ );
		assert.throws( () => buildMuxArgs( { videoPath: 'in.mp4' } ), /outputPath/ );
		assert.throws( () => buildMuxArgs( { videoPath: 'in.mp4', outputPath: 'out.mp4', audioTracks: [ {} ] } ), /audioTracks\[0\]\.path/ );

	} );

	it( 'muxAudioVideo & probeMedia round-trip a real multi-track studio mix via FFmpeg/FFprobe', ( t ) => {

		const ffmpegCheck = spawnSync( 'ffmpeg', [ '-version' ], { encoding: 'utf8' } );
		const ffprobeCheck = spawnSync( 'ffprobe', [ '-version' ], { encoding: 'utf8' } );

		if ( ffmpegCheck.status !== 0 || ffprobeCheck.status !== 0 ) {

			t.skip( 'ffmpeg/ffprobe binaries not available on PATH' );
			return;

		}

		const tmp = mkdtempSync( path.join( os.tmpdir(), 'rusty3js-mux-' ) );

		try {

			const videoPath = path.join( tmp, 'silent.mp4' );
			const musicPath = path.join( tmp, 'music.wav' );
			const sfxPath = path.join( tmp, 'sfx.wav' );
			const outSingle = path.join( tmp, 'mux_single.mp4' );
			const outMulti = path.join( tmp, 'mux_multi.mp4' );

			// Generate tiny 1.5s 160x90 30fps H.264 video via FFmpeg lavfi color source
			const genRes = spawnSync( 'ffmpeg', [
				'-hide_banner', '-loglevel', 'error', '-y',
				'-f', 'lavfi', '-i', 'color=c=0x112233:s=160x90:r=30:d=1.5',
				'-c:v', 'libx264', '-pix_fmt', 'yuv420p',
				videoPath
			], { encoding: 'utf8' } );
			assert.equal( genRes.status, 0, `Synthetic video generation failed: ${ genRes.stderr }` );

			const music = generateSynthTrack( { duration: 1.5, sampleRate: 44100, bpm: 120, style: 'CINEMA_PULSE', seed: 42 } );
			const sfx = generateSynthTrack( { duration: 0.4, sampleRate: 44100, bpm: 120, style: 'EXPLAINER_BEAT', seed: 7 } );
			writeFileSync( musicPath, music.wavBuffer );
			writeFileSync( sfxPath, sfx.wavBuffer );

			// Single-track mux
			const singleRes = muxAudioVideo( {
				videoPath,
				audioTracks: [ { path: musicPath } ],
				outputPath: outSingle
			} );
			assert.ok( existsSync( outSingle ) );
			assert.equal( singleRes.outputPath, outSingle );
			assert.ok( singleRes.wallMs >= 0 );

			// Multi-track mux (looped ducked music + delayed SFX + fades)
			const multiRes = muxAudioVideo( {
				videoPath,
				audioTracks: [
					{ path: musicPath, gain: 0.4, fadeIn: 0.2, fadeOut: 0.3, loop: true },
					{ path: sfxPath, delaySeconds: 0.5, gain: 0.9 }
				],
				duration: 1.5,
				outputPath: outMulti
			} );
			assert.ok( existsSync( outMulti ) );
			assert.ok( Array.isArray( multiRes.args ) && multiRes.args.includes( '-filter_complex' ) );

			const info = probeMedia( outMulti );
			assert.equal( info.width, 160 );
			assert.equal( info.height, 90 );
			assertClose( info.fps, 30, 0.5, 'probed fps' );
			assertClose( info.duration, 1.5, 0.15, 'probed duration' );
			assert.equal( info.videoCodec, 'h264' );
			assert.equal( info.audioCodec, 'aac' );
			assert.ok( info.frameCount >= 44 && info.frameCount <= 46, `expected ~45 frames, got ${ info.frameCount }` );
			assert.ok( info.raw && Array.isArray( info.raw.streams ) && info.raw.streams.length >= 2 );

		} finally {

			rmSync( tmp, { recursive: true, force: true } );

		}

	} );

} );

describe( 'Rusty3JS TimeRemapper — Analytical Speed Ramps & Freeze Frames', () => {

	it( 'defaults to identity 1.0x speed and handles constant speed curves', () => {

		const id = new TimeRemapper();
		assert.equal( id.isTimeRemapper, true );
		assert.equal( id.evaluateSpeed( 0 ), 1.0 );
		assert.equal( id.evaluateSpeed( 5.5 ), 1.0 );
		assert.equal( id.evaluateTime( 0 ), 0 );
		assert.equal( id.evaluateTime( 3.25 ), 3.25 );
		assert.equal( id.getTotalSceneDuration( 10 ), 10 );

		const half = new TimeRemapper( [ { renderTime: 0, speed: 0.5 } ] );
		assert.equal( half.evaluateSpeed( 2.0 ), 0.5 );
		assertClose( half.evaluateTime( 4.0 ), 2.0, 1e-12 );
		assertClose( half.getTotalSceneDuration( 6.0 ), 3.0, 1e-12 );

		const range = half.evaluateRange( 2.0, 6.0 );
		assertClose( range.sceneStart, 1.0, 1e-12 );
		assertClose( range.sceneEnd, 3.0, 1e-12 );
		assertClose( range.averageSpeed, 0.5, 1e-12 );

	} );

	it( 'matches high-resolution numerical Simpson & trapezoidal integration to < 1e-5 for step, linear, and smooth curves', () => {

		// 1. Mixed step + linear + smooth curve verified piecewise across breakpoints to < 1e-6
		const mixed = new TimeRemapper( [
			{ renderTime: 0.0, speed: 1.0, curve: 'linear' },
			{ renderTime: 1.2, speed: 0.2, curve: 'smooth' },
			{ renderTime: 2.8, speed: 2.4, curve: 'step' },
			{ renderTime: 3.6, speed: 0.0, curve: 'smooth' },
			{ renderTime: 4.5, speed: 1.5, curve: 'linear' },
			{ renderTime: 6.0, speed: 0.75, curve: 'smooth' },
			{ renderTime: 7.5, speed: 1.0, curve: 'linear' }
		] );

		const speedFn = ( t ) => mixed.evaluateSpeed( t );
		const breakpoints = [ 0.0, 1.2, 2.8, 3.6, 4.5, 6.0, 7.5 ];
		const probeTimes = [ 0.0, 0.35, 0.9, 1.2, 1.65, 2.0, 2.799, 2.8, 3.2, 3.6, 4.05, 4.5, 5.25, 6.0, 6.75, 7.5, 8.8 ];

		for ( const t of probeTimes ) {

			const analytical = mixed.evaluateTime( t );
			assert.ok( analytical >= 0, 'sceneTime must be non-negative for non-negative speeds' );

			// Split integration cleanly at known step/keyframe boundaries so quadrature is exact
			let numerical = 0;
			let segStart = 0;

			for ( const bp of breakpoints ) {

				if ( bp <= segStart ) continue;
				if ( bp >= t ) break;
				// Sample strictly inside [segStart, bp) to avoid right-continuous step jump at right endpoint
				const innerEnd = bp - 1e-11;
				numerical += integrateSimpson( speedFn, segStart, innerEnd, 1000 );
				segStart = bp;

			}

			if ( t > segStart ) {

				const innerEnd = t > segStart + 1e-10 ? t - 1e-11 : t;
				numerical += integrateSimpson( speedFn, segStart, innerEnd, 1000 );

			}

			assertClose( analytical, numerical, 1e-6, `piecewise Simpson mismatch at t=${ t }` );

		}

		// 2. Continuous linear + smooth multi-ramp curve verified with unsplit trapezoidal & Simpson to < 1e-6
		const continuous = new TimeRemapper( [
			{ renderTime: 0.0, speed: 1.0, curve: 'linear' },
			{ renderTime: 1.5, speed: 0.25, curve: 'smooth' },
			{ renderTime: 3.0, speed: 2.5, curve: 'smooth' },
			{ renderTime: 4.5, speed: 0.1, curve: 'linear' },
			{ renderTime: 6.0, speed: 1.8, curve: 'smooth' },
			{ renderTime: 7.2, speed: 1.0, curve: 'linear' }
		] );

		const contSpeedFn = ( t ) => continuous.evaluateSpeed( t );

		for ( const t of [ 0.4, 1.5, 2.25, 3.0, 3.9, 4.5, 5.4, 6.0, 6.8, 8.0 ] ) {

			const analytical = continuous.evaluateTime( t );
			const trap = integrateTrapezoidal( contSpeedFn, 0, t, 20000 );
			const simp = integrateSimpson( contSpeedFn, 0, t, 4000 );
			assertClose( analytical, trap, 1e-5, `trapezoidal mismatch at t=${ t }` );
			assertClose( analytical, simp, 1e-6, `Simpson mismatch at t=${ t }` );

		}

	} );

	it( 'handles bullet-time 0.2x slow-mo and strict freeze-frame 0.0x without any scene-time drift', () => {

		const remapper = new TimeRemapper( [
			{ renderTime: 0.0, speed: 1.0, curve: 'step' },
			{ renderTime: 2.0, speed: 0.2, curve: 'step' },
			{ renderTime: 3.5, speed: 0.0, curve: 'step' },
			{ renderTime: 4.5, speed: 1.0, curve: 'linear' }
		] );

		// Normal playback [0, 2.0)
		assertClose( remapper.evaluateTime( 1.5 ), 1.5, 1e-12 );
		assert.equal( remapper.evaluateSpeed( 1.5 ), 1.0 );

		// Bullet-time 0.2x on [2.0, 3.5) -> advances 1.5 * 0.2 = 0.3s
		assert.equal( remapper.evaluateSpeed( 2.0 ), 0.2 );
		assert.equal( remapper.evaluateSpeed( 2.75 ), 0.2 );
		assertClose( remapper.evaluateTime( 2.75 ), 2.0 + 0.75 * 0.2, 1e-12 );
		assertClose( remapper.evaluateTime( 3.5 ), 2.3, 1e-12 );

		// Strict freeze-frame 0.0x on [3.5, 4.5): sceneTime MUST stay strictly constant at 2.3!
		const freezeAnchor = remapper.evaluateTime( 3.5 );

		for ( let t = 3.5; t <= 4.5; t += 0.05 ) {

			assert.equal( remapper.evaluateTime( t ), freezeAnchor, `Freeze-frame drifted at renderTime=${ t }` );

			if ( t < 4.5 - 1e-9 ) {

				assert.equal( remapper.evaluateSpeed( t ), 0.0 );

			}

		}

		// Resumes cleanly at 1.0x after t = 4.5
		assert.equal( remapper.evaluateSpeed( 4.5 ), 1.0 );
		assertClose( remapper.evaluateTime( 5.5 ), freezeAnchor + 1.0, 1e-12 );

		const freezeRange = remapper.evaluateRange( 3.5, 4.5 );
		assert.equal( freezeRange.sceneStart, freezeAnchor );
		assert.equal( freezeRange.sceneEnd, freezeAnchor );
		assert.equal( freezeRange.averageSpeed, 0 );

	} );

	it( 'TimeRemapper.fromSegments builds bullet-time + freeze-frame + hyperlapse accurately', () => {

		const remapper = TimeRemapper.fromSegments( [
			{ start: 2.0, end: 3.5, speed: 0.2, ease: 0.15 },
			{ start: 4.0, end: 4.5, speed: 0.0, ease: 0 },
			{ start: 4.5, end: 6.0, speed: 2.0, ease: 0.15 }
		] );

		// Before first segment: baseline 1.0x
		assert.equal( remapper.evaluateSpeed( 1.0 ), 1.0 );
		assertClose( remapper.evaluateTime( 2.0 ), 2.0, 1e-12 );

		// Inside bullet-time hold [2.15, 3.35]: exact 0.2x
		assertClose( remapper.evaluateSpeed( 2.75 ), 0.2, 1e-12 );

		// Gap between 3.5 and 4.0: baseline 1.0x
		assertClose( remapper.evaluateSpeed( 3.75 ), 1.0, 1e-12 );

		// Hard freeze-frame [4.0, 4.5): exact 0.0x and constant sceneTime
		const frozenSceneTime = remapper.evaluateTime( 4.0 );
		assert.equal( remapper.evaluateSpeed( 4.0 ), 0.0 );
		assert.equal( remapper.evaluateSpeed( 4.25 ), 0.0 );
		assert.equal( remapper.evaluateTime( 4.25 ), frozenSceneTime );
		assert.equal( remapper.evaluateTime( 4.5 ), frozenSceneTime );

		// Adjacent hyperlapse segment [4.5, 6.0]: smoothly ramps 0.0 -> 2.0, holds 2.0, ramps 2.0 -> 1.0
		assert.ok( remapper.evaluateSpeed( 4.575 ) > 0.5 && remapper.evaluateSpeed( 4.575 ) < 1.5 );
		assertClose( remapper.evaluateSpeed( 5.25 ), 2.0, 1e-12 );
		assertClose( remapper.evaluateSpeed( 6.0 ), 1.0, 1e-12 );
		assertClose( remapper.evaluateSpeed( 7.0 ), 1.0, 1e-12 );

		// Closed-form exact total scene duration over [0, 6.0]:
		// [0, 2.0]: 2.0
		// [2.0, 2.15]: 0.15 * (1.0 + 0.2) / 2 = 0.09
		// [2.15, 3.35]: 1.20 * 0.2 = 0.24
		// [3.35, 3.5]: 0.15 * (0.2 + 1.0) / 2 = 0.09
		// [3.5, 4.0]: 0.5 * 1.0 = 0.50
		// [4.0, 4.5]: 0.5 * 0.0 = 0.00
		// [4.5, 4.65]: 0.15 * (0.0 + 2.0) / 2 = 0.15
		// [4.65, 5.85]: 1.20 * 2.0 = 2.40
		// [5.85, 6.0]: 0.15 * (2.0 + 1.0) / 2 = 0.225
		// Sum = 5.695s
		assertClose( remapper.getTotalSceneDuration( 6.0 ), 5.695, 1e-12 );

		// Verify against piecewise Simpson numerical integration across the full 7.0s timeline to < 1e-6
		const segSpeed = ( t ) => remapper.evaluateSpeed( t );
		const numerical = integrateSimpson( segSpeed, 0, 4.0 - 1e-11, 4000 )
			+ integrateSimpson( segSpeed, 4.0, 4.5 - 1e-11, 1000 )
			+ integrateSimpson( segSpeed, 4.5, 7.0, 4000 );
		assertClose( remapper.evaluateTime( 7.0 ), numerical, 1e-6 );

		// Short segment where 2 * ease > duration clamps cleanly without timestamp inversion
		const shortSeg = TimeRemapper.fromSegments( [ { start: 1.0, end: 1.1, speed: 0.2, ease: 0.5 } ] );
		assertClose( shortSeg.evaluateSpeed( 1.05 ), 0.2, 1e-12 );
		assertClose( shortSeg.evaluateSpeed( 1.1 ), 1.0, 1e-12 );
		assert.ok( shortSeg.evaluateTime( 2.0 ) < 2.0 && shortSeg.evaluateTime( 2.0 ) > 1.9 );

	} );

	it( 'is bit-for-bit deterministic across random seeks, handles unsorted/offset keyframes, and round-trips JSON', () => {

		// Unsorted keyframes with positive starting renderTime
		const unsorted = new TimeRemapper( [
			{ renderTime: 4.0, speed: 2.0, curve: 'smooth' },
			{ renderTime: 1.0, speed: 0.5, curve: 'smooth' },
			{ renderTime: 2.5, speed: 0.25, curve: 'linear' }
		] );

		assert.equal( unsorted.evaluateTime( 0 ), 0 );
		assertClose( unsorted.evaluateTime( 1.0 ), 0.5, 1e-12 );

		// Sequential reference evaluation
		const sampleCount = 200;
		const seqTimes = new Float64Array( sampleCount );
		const seqSpeeds = new Float64Array( sampleCount );

		for ( let i = 0; i < sampleCount; i ++ ) {

			const t = i * 0.035;
			seqTimes[ i ] = unsorted.evaluateTime( t );
			seqSpeeds[ i ] = unsorted.evaluateSpeed( t );

			if ( i > 0 ) {

				assert.ok( seqTimes[ i ] >= seqTimes[ i - 1 ], 'sceneTime must be monotonically non-decreasing' );

			}

		}

		// Deterministic pseudo-random out-of-order seek pass MUST match bit-for-bit
		let seed = 1337;

		for ( let k = 0; k < sampleCount; k ++ ) {

			seed = ( seed * 1664525 + 1013904223 ) >>> 0;
			const idx = seed % sampleCount;
			const t = idx * 0.035;
			assert.equal( unsorted.evaluateTime( t ), seqTimes[ idx ] );
			assert.equal( unsorted.evaluateSpeed( t ), seqSpeeds[ idx ] );

		}

		// toJSON / fromJSON round-trip (both plain object and JSON string)
		const jsonObj = unsorted.toJSON();
		const jsonStr = JSON.stringify( jsonObj );
		const restoredFromObj = TimeRemapper.fromJSON( jsonObj );
		const restoredFromStr = TimeRemapper.fromJSON( jsonStr );

		for ( let i = 0; i < sampleCount; i += 5 ) {

			const t = i * 0.035;
			assert.equal( restoredFromObj.evaluateTime( t ), seqTimes[ i ] );
			assert.equal( restoredFromObj.evaluateSpeed( t ), seqSpeeds[ i ] );
			assert.equal( restoredFromStr.evaluateTime( t ), seqTimes[ i ] );
			assert.equal( restoredFromStr.evaluateSpeed( t ), seqSpeeds[ i ] );

		}

		// Zero-width evaluateRange returns instantaneous speed
		const zeroRange = unsorted.evaluateRange( 2.0, 2.0 );
		assert.equal( zeroRange.sceneStart, zeroRange.sceneEnd );
		assert.equal( zeroRange.averageSpeed, unsorted.evaluateSpeed( 2.0 ) );

		// Validation errors
		assert.throws( () => new TimeRemapper( [ { renderTime: 0, speed: 1, curve: 'bogus' } ] ), /Unknown curve/ );
		assert.throws( () => TimeRemapper.fromJSON( {} ), /Invalid serialized/ );

	} );

} );
