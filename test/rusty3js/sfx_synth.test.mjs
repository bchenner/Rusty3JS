import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
	SFX_PRESETS,
	synthesizeSFX,
	mixStereoEvents,
	renderSoundscapeFromEvents,
	generateFootstepEvents
} from '../../examples/jsm/offline/SoundFXSynth.js';
import {
	AudioReactiveDriver,
	parseWavBuffer
} from '../../examples/jsm/fx/AudioReactiveDriver.js';

function computeRMS( samples ) {

	if ( samples.length === 0 ) return 0;

	let sumSq = 0;

	for ( let i = 0; i < samples.length; i ++ ) {

		const s = samples[ i ];
		sumSq += s * s;

	}

	return Math.sqrt( sumSq / samples.length );

}

function computeZeroCrossingRate( samples ) {

	if ( samples.length < 2 ) return 0;

	let crossings = 0;

	for ( let i = 1; i < samples.length; i ++ ) {

		const prev = samples[ i - 1 ];
		const curr = samples[ i ];
		if ( ( prev >= 0 && curr < 0 ) || ( prev < 0 && curr >= 0 ) ) crossings ++;

	}

	return crossings / ( samples.length - 1 );

}

describe( 'Rusty3JS SoundFXSynth — SFX_PRESETS & synthesizeSFX', () => {

	const expectedPresets = [
		'WHOOSH_TRANSITION',
		'UI_POP',
		'SUB_IMPACT',
		'FOOTSTEP_HARD',
		'SHUTTER_CLICK',
		'RISER_TENSION',
		'RAIN_BED',
		'OCEAN_SURF'
	];

	it( 'SFX_PRESETS exposes a deep-frozen catalog with all 8 studio presets and valid metadata', () => {

		assert.equal( Object.isFrozen( SFX_PRESETS ), true );
		assert.deepEqual( Object.keys( SFX_PRESETS ), expectedPresets );

		for ( const name of expectedPresets ) {

			const meta = SFX_PRESETS[ name ];
			assert.equal( Object.isFrozen( meta ), true );
			assert.equal( meta.id, name );
			assert.equal( typeof meta.category, 'string' );
			assert.ok( Number.isFinite( meta.defaultDuration ) && meta.defaultDuration > 0 );
			assert.ok( Number.isFinite( meta.defaultGain ) && meta.defaultGain > 0 );
			assert.equal( typeof meta.loopable, 'boolean' );
			assert.ok( typeof meta.description === 'string' && meta.description.length > 10 );

		}

	} );

	it( 'synthesizes finite non-silent stereo buffers for every preset in SFX_PRESETS', () => {

		for ( const presetName of expectedPresets ) {

			const duration = Math.min( 0.8, SFX_PRESETS[ presetName ].defaultDuration );
			const res = synthesizeSFX( presetName, { duration, sampleRate: 44100, seed: 17 } );

			assert.equal( res.preset, presetName );
			assert.equal( res.sampleRate, 44100 );
			assert.ok( res.left instanceof Float32Array );
			assert.ok( res.right instanceof Float32Array );
			assert.equal( res.left.length, Math.round( duration * 44100 ) );
			assert.equal( res.right.length, res.left.length );
			assert.ok( Math.abs( res.duration - duration ) < 1e-4 );
			assert.ok( res.peak > 0.05 && res.peak <= 1.0, `${ presetName } peak out of range: ${ res.peak }` );

			let measuredPeak = 0;

			for ( let i = 0; i < res.left.length; i ++ ) {

				const l = res.left[ i ];
				const r = res.right[ i ];
				assert.ok( Number.isFinite( l ) && Number.isFinite( r ), `${ presetName } produced non-finite sample at ${ i }` );
				assert.ok( l >= - 1 && l <= 1 && r >= - 1 && r <= 1, `${ presetName } clipped at ${ i }` );
				const absL = Math.abs( l );
				const absR = Math.abs( r );
				if ( absL > measuredPeak ) measuredPeak = absL;
				if ( absR > measuredPeak ) measuredPeak = absR;

			}

			assert.ok( Math.abs( measuredPeak - res.peak ) < 1e-6, `${ presetName } reported peak mismatch` );

		}

	} );

	it( 'is 100% bit-for-bit deterministic with identical seed and varies across distinct seeds for every preset', () => {

		for ( const presetName of expectedPresets ) {

			const duration = Math.min( 0.5, SFX_PRESETS[ presetName ].defaultDuration );
			const runA = synthesizeSFX( presetName, { duration, sampleRate: 22050, seed: 12345 } );
			const runB = synthesizeSFX( presetName, { duration, sampleRate: 22050, seed: 12345 } );
			const runC = synthesizeSFX( presetName, { duration, sampleRate: 22050, seed: 54321 } );

			assert.deepEqual( runA.left, runB.left, `${ presetName } left channel must be bit-identical` );
			assert.deepEqual( runA.right, runB.right, `${ presetName } right channel must be bit-identical` );
			assert.equal( runA.peak, runB.peak );

			let diffs = 0;

			for ( let i = 0; i < runA.left.length; i += 8 ) {

				if ( runA.left[ i ] !== runC.left[ i ] || runA.right[ i ] !== runC.right[ i ] ) diffs ++;

			}

			assert.ok( diffs > 10, `${ presetName } should vary across distinct seeds (diffs=${ diffs })` );

		}

	} );

	it( 'respects stereo pan (left vs right RMS ratio) across every preset', () => {

		for ( const presetName of expectedPresets ) {

			const duration = Math.min( 0.45, SFX_PRESETS[ presetName ].defaultDuration );
			const leftPanned = synthesizeSFX( presetName, { duration, sampleRate: 22050, pan: - 0.8, seed: 7 } );
			const rightPanned = synthesizeSFX( presetName, { duration, sampleRate: 22050, pan: 0.8, seed: 7 } );
			const hardLeft = synthesizeSFX( presetName, { duration, sampleRate: 22050, pan: - 1.0, seed: 7 } );
			const hardRight = synthesizeSFX( presetName, { duration, sampleRate: 22050, pan: 1.0, seed: 7 } );

			const lRmsOnLeft = computeRMS( leftPanned.left );
			const rRmsOnLeft = computeRMS( leftPanned.right );
			assert.ok( lRmsOnLeft > rRmsOnLeft * 4.0, `${ presetName } pan=-0.8 expected L >> R (L=${ lRmsOnLeft }, R=${ rRmsOnLeft })` );

			const lRmsOnRight = computeRMS( rightPanned.left );
			const rRmsOnRight = computeRMS( rightPanned.right );
			assert.ok( rRmsOnRight > lRmsOnRight * 4.0, `${ presetName } pan=+0.8 expected R >> L (L=${ lRmsOnRight }, R=${ rRmsOnRight })` );

			assert.ok( computeRMS( hardLeft.left ) > 0.01 );
			assert.equal( computeRMS( hardLeft.right ), 0, `${ presetName } pan=-1 must silence right channel` );
			assert.equal( computeRMS( hardRight.left ), 0, `${ presetName } pan=+1 must silence left channel` );
			assert.ok( computeRMS( hardRight.right ) > 0.01 );

		}

	} );

	it( 'respects pitch and duration across every preset', () => {

		for ( const presetName of expectedPresets ) {

			const shortRes = synthesizeSFX( presetName, { duration: 0.12, sampleRate: 22050, seed: 3 } );
			const longRes = synthesizeSFX( presetName, { duration: 0.36, sampleRate: 22050, seed: 3 } );

			assert.equal( shortRes.left.length, Math.round( 0.12 * 22050 ) );
			assert.equal( longRes.left.length, Math.round( 0.36 * 22050 ) );
			assert.ok( longRes.duration > shortRes.duration * 2.9 );

			const lowPitch = synthesizeSFX( presetName, { duration: 0.25, sampleRate: 44100, pitch: 0.6, seed: 9 } );
			const highPitch = synthesizeSFX( presetName, { duration: 0.25, sampleRate: 44100, pitch: 1.8, seed: 9 } );

			const lowZcr = computeZeroCrossingRate( lowPitch.left );
			const highZcr = computeZeroCrossingRate( highPitch.left );
			assert.ok(
				highZcr > lowZcr * 1.25,
				`${ presetName } expected higher pitch to raise ZCR (low=${ lowZcr.toFixed( 4 ) }, high=${ highZcr.toFixed( 4 ) })`
			);

		}

	} );

	it( 'validates invalid synthesizeSFX parameters loudly', () => {

		assert.throws( () => synthesizeSFX( 'NOT_A_PRESET' ), /Unknown preset/ );
		assert.throws( () => synthesizeSFX( 'UI_POP', { duration: 0 } ), /Invalid duration/ );
		assert.throws( () => synthesizeSFX( 'UI_POP', { sampleRate: - 100 } ), /Invalid sampleRate/ );
		assert.throws( () => synthesizeSFX( 'UI_POP', { pitch: 0 } ), /Invalid pitch/ );
		assert.throws( () => synthesizeSFX( 'UI_POP', { gain: - 0.5 } ), /Invalid gain/ );
		assert.throws( () => synthesizeSFX( 'UI_POP', { pan: NaN } ), /Invalid pan/ );

	} );

} );

describe( 'Rusty3JS SoundFXSynth — mixStereoEvents', () => {

	it( 'places events at exact sample offsets (silent before time, audible immediately after)', () => {

		const sampleRate = 44100;
		const eventTime = 0.5;
		const startSample = Math.round( eventTime * sampleRate );

		const mix = mixStereoEvents( [
			{ type: 'SHUTTER_CLICK', time: eventTime, gain: 0.9, pan: 0, seed: 11 }
		], { duration: 1.0, sampleRate } );

		assert.equal( mix.sampleRate, sampleRate );
		assert.equal( mix.eventCount, 1 );
		assert.equal( mix.left.length, sampleRate );
		assert.equal( mix.right.length, sampleRate );
		assert.ok( mix.peak > 0.2 && mix.peak <= 1.0 );

		// Strictly silent on every single sample before startSample
		let maxBefore = 0;

		for ( let i = 0; i < startSample; i ++ ) {

			const a = Math.max( Math.abs( mix.left[ i ] ), Math.abs( mix.right[ i ] ) );
			if ( a > maxBefore ) maxBefore = a;

		}

		assert.equal( maxBefore, 0, 'Mix must be strictly silent prior to event time' );

		// Immediately audible within 5ms after startSample
		const probeWindow = Math.round( 0.005 * sampleRate );
		let maxImmediatelyAfter = 0;

		for ( let i = startSample; i < startSample + probeWindow; i ++ ) {

			const a = Math.max( Math.abs( mix.left[ i ] ), Math.abs( mix.right[ i ] ) );
			if ( a > maxImmediatelyAfter ) maxImmediatelyAfter = a;

		}

		assert.ok( maxImmediatelyAfter > 0.15, `Expected immediate audible transient after event time, got ${ maxImmediatelyAfter }` );

	} );

	it( 'auto-computes total duration from events when omitted and enforces soft-limiter under 10 simultaneous SUB_IMPACTs', () => {

		const sampleRate = 44100;
		const impacts = [];

		for ( let i = 0; i < 10; i ++ ) {

			impacts.push( {
				type: 'SUB_IMPACT',
				time: 0.1,
				duration: 0.6,
				gain: 1.0,
				pan: 0,
				seed: 100 + i
			} );

		}

		const limited = mixStereoEvents( impacts, { sampleRate, softLimit: true } );
		const unlimited = mixStereoEvents( impacts, { sampleRate, softLimit: false } );

		assert.equal( limited.eventCount, 10 );
		assert.ok( Math.abs( limited.duration - 0.7 ) < 1e-4, `Expected auto-computed duration 0.7s, got ${ limited.duration }` );
		assert.ok( unlimited.peak > 2.5, `Expected raw stacked 10x SUB_IMPACT sum to exceed 2.5, got ${ unlimited.peak }` );
		assert.ok( limited.peak > 0.85 && limited.peak <= 1.0, `Soft limiter must cap peak inside (0.85, 1.0], got ${ limited.peak }` );

		for ( let i = 0; i < limited.left.length; i ++ ) {

			const l = limited.left[ i ];
			const r = limited.right[ i ];
			assert.ok( Number.isFinite( l ) && Number.isFinite( r ) );
			assert.ok( l >= - 1 && l <= 1 && r >= - 1 && r <= 1 );

		}

		// Empty event array returns clean empty/silent buffer
		const emptyAuto = mixStereoEvents( [] );
		assert.equal( emptyAuto.eventCount, 0 );
		assert.equal( emptyAuto.duration, 0 );
		assert.equal( emptyAuto.peak, 0 );

		// Validation errors
		assert.throws( () => mixStereoEvents( 'invalid' ), /Expected events to be an array/ );
		assert.throws( () => mixStereoEvents( [ { type: 'BOGUS', time: 0 } ] ), /not a valid SFX preset/ );
		assert.throws( () => mixStereoEvents( [ { type: 'UI_POP', time: - 1 } ] ), /non-negative/ );

	} );

} );

describe( 'Rusty3JS SoundFXSynth — renderSoundscapeFromEvents & AudioReactiveDriver round-trip', () => {

	it( 'renders valid 16-bit stereo RIFF/WAVE that round-trips cleanly through AudioReactiveDriver with detectable peaks at event times', () => {

		const eventTimes = [ 0.5, 1.4, 2.3 ];
		const events = [
			{ type: 'SUB_IMPACT', time: eventTimes[ 0 ], duration: 0.45, gain: 0.95, seed: 10 },
			{ type: 'UI_POP', time: eventTimes[ 1 ], duration: 0.16, gain: 0.95, seed: 20 },
			{ type: 'SHUTTER_CLICK', time: eventTimes[ 2 ], duration: 0.14, gain: 0.95, seed: 30 }
		];

		const res = renderSoundscapeFromEvents( events, {
			duration: 3.0,
			sampleRate: 44100,
			musicStyle: null,
			ambientPreset: null,
			seed: 42
		} );

		assert.ok( res.wav instanceof Uint8Array );
		assert.ok( res.left instanceof Float32Array );
		assert.ok( res.right instanceof Float32Array );
		assert.equal( res.sampleRate, 44100 );
		assert.ok( Math.abs( res.duration - 3.0 ) < 1e-4 );
		assert.equal( res.eventCount, 3 );
		assert.ok( res.peak > 0.4 && res.peak <= 1.0 );
		assert.equal( res.outputPath, null );

		// Verify RIFF / WAVE ASCII headers
		const headerRiff = String.fromCharCode( res.wav[ 0 ], res.wav[ 1 ], res.wav[ 2 ], res.wav[ 3 ] );
		const headerWave = String.fromCharCode( res.wav[ 8 ], res.wav[ 9 ], res.wav[ 10 ], res.wav[ 11 ] );
		assert.equal( headerRiff, 'RIFF' );
		assert.equal( headerWave, 'WAVE' );

		const parsed = parseWavBuffer( res.wav );
		assert.equal( parsed.sampleRate, 44100 );
		assert.equal( parsed.numChannels, 2 );
		assert.equal( parsed.bitsPerSample, 16 );
		assert.ok( Math.abs( parsed.duration - 3.0 ) < 1e-3 );

		// Round-trip through AudioReactiveDriver
		const driver = AudioReactiveDriver.fromWavBuffer( res.wav, { hopFps: 60, fftSize: 1024 } );
		assert.ok( Math.abs( driver.duration - 3.0 ) < 1e-3 );

		for ( const et of eventTimes ) {

			let localPeak = 0;
			let localOnset = 0;

			for ( let dt = - 0.02; dt <= 0.06; dt += 0.005 ) {

				const state = driver.evaluate( et + dt );
				if ( state.peak > localPeak ) localPeak = state.peak;
				if ( state.onset > localOnset ) localOnset = state.onset;

			}

			assert.ok( localPeak > 0.25, `Expected strong peak around event t=${ et }s, got ${ localPeak }` );
			assert.ok( localOnset > 0.20, `Expected detectable onset around event t=${ et }s, got ${ localOnset }` );

		}

		// Quiet valleys between events
		for ( const quietTime of [ 0.2, 1.15, 1.95, 2.75 ] ) {

			const quietState = driver.evaluate( quietTime );
			assert.ok( quietState.peak < 0.05, `Expected quiet valley at t=${ quietTime }s, got peak=${ quietState.peak }` );

		}

	} );

	it( 'layers music bed + ambient bed + timed SFX deterministically and writes outputPath to disk cleanly', () => {

		const tmpDir = mkdtempSync( path.join( os.tmpdir(), 'rusty3js-sfx-' ) );

		try {

			const outPath = path.join( tmpDir, 'nested', 'studio_soundscape.wav' );
			const events = [
				{ type: 'WHOOSH_TRANSITION', time: 0.2, duration: 0.5, pan: - 0.3, seed: 1 },
				{ type: 'SUB_IMPACT', time: 0.7, duration: 0.7, gain: 0.9, seed: 2 },
				{ type: 'RISER_TENSION', time: 1.0, duration: 0.8, gain: 0.75, seed: 3 }
			];

			const renderA = renderSoundscapeFromEvents( events, {
				duration: 2.0,
				sampleRate: 22050,
				musicStyle: 'CINEMA_PULSE',
				musicGain: 0.35,
				bpm: 120,
				ambientPreset: 'RAIN_BED',
				ambientGain: 0.25,
				seed: 77,
				outputPath: outPath
			} );

			const renderB = renderSoundscapeFromEvents( events, {
				duration: 2.0,
				sampleRate: 22050,
				musicStyle: 'CINEMA_PULSE',
				musicGain: 0.35,
				bpm: 120,
				ambientPreset: 'RAIN_BED',
				ambientGain: 0.25,
				seed: 77
			} );

			assert.equal( renderA.outputPath, outPath );
			assert.equal( renderB.outputPath, null );
			assert.equal( existsSync( outPath ), true );

			const onDisk = new Uint8Array( readFileSync( outPath ) );
			assert.deepEqual( onDisk, renderA.wav );
			assert.deepEqual( renderA.wav, renderB.wav, 'Soundscape render must be bit-for-bit deterministic' );
			assert.ok( renderA.peak > 0.3 && renderA.peak <= 1.0 );

			// Also verify OCEAN_SURF + AMBIENT_PAD bed combination
			const coastal = renderSoundscapeFromEvents( [], {
				duration: 1.5,
				sampleRate: 22050,
				musicStyle: 'AMBIENT_PAD',
				musicGain: 0.3,
				ambientPreset: 'OCEAN_SURF',
				ambientGain: 0.45,
				seed: 19
			} );

			assert.equal( coastal.eventCount, 0 );
			assert.ok( coastal.peak > 0.15 && coastal.peak <= 1.0 );
			const coastalParsed = parseWavBuffer( coastal.wav );
			assert.equal( coastalParsed.numChannels, 2 );
			assert.equal( coastalParsed.sampleRate, 22050 );

			// Validation errors
			assert.throws(
				() => renderSoundscapeFromEvents( [], { ambientPreset: 'UI_POP' } ),
				/Invalid ambientPreset/
			);
			assert.throws(
				() => renderSoundscapeFromEvents( [], { outputPath: '' } ),
				/outputPath/
			);

		} finally {

			rmSync( tmpDir, { recursive: true, force: true } );

		}

	} );

} );

describe( 'Rusty3JS SoundFXSynth — generateFootstepEvents', () => {

	it( 'alternates left/right pan and matches exact cadence count deterministically', () => {

		// Exact 2.0 Hz over [0.5, 2.5) -> exactly 4 steps at 0.5, 1.0, 1.5, 2.0
		const exactSteps = generateFootstepEvents( 0.5, 2.5, 2.0, { panSpread: 0.3, seed: 99 } );
		assert.equal( exactSteps.length, 4 );

		const expectedTimes = [ 0.5, 1.0, 1.5, 2.0 ];

		for ( let i = 0; i < exactSteps.length; i ++ ) {

			const ev = exactSteps[ i ];
			assert.equal( ev.type, 'FOOTSTEP_HARD' );
			assert.ok( Math.abs( ev.time - expectedTimes[ i ] ) < 1e-9 );

			if ( ( i & 1 ) === 0 ) {

				assert.equal( ev.foot, 'left' );
				assert.ok( Math.abs( ev.pan - ( - 0.3 ) ) < 1e-9 );

			} else {

				assert.equal( ev.foot, 'right' );
				assert.ok( Math.abs( ev.pan - 0.3 ) < 1e-9 );

			}

		}

		// Default cadenceHz (1.85 Hz) over [0, 4.0) -> ceil(4 * 1.85) = 8 steps
		const defaultA = generateFootstepEvents( 0, 4.0 );
		const defaultB = generateFootstepEvents( 0, 4.0 );
		assert.equal( defaultA.length, 8 );
		assert.deepEqual( defaultA, defaultB, 'generateFootstepEvents must be deterministic' );

		for ( let i = 1; i < defaultA.length; i ++ ) {

			assert.ok( defaultA[ i ].pan * defaultA[ i - 1 ].pan < 0, 'Consecutive footsteps must alternate L/R pan sign' );
			assert.ok( Math.abs( ( defaultA[ i ].time - defaultA[ i - 1 ].time ) - ( 1 / 1.85 ) ) < 1e-9 );

		}

		// startFoot: 'right' begins on right channel
		const rightFirst = generateFootstepEvents( 0, 1.0, 2.0, { startFoot: 'right', panSpread: 0.25 } );
		assert.equal( rightFirst.length, 2 );
		assert.equal( rightFirst[ 0 ].foot, 'right' );
		assert.ok( rightFirst[ 0 ].pan > 0 );
		assert.equal( rightFirst[ 1 ].foot, 'left' );
		assert.ok( rightFirst[ 1 ].pan < 0 );

		// End-to-end mix & WAV render of generated footsteps
		const mix = renderSoundscapeFromEvents( exactSteps, { duration: 3.0, sampleRate: 22050 } );
		assert.equal( mix.eventCount, 4 );
		assert.ok( mix.peak > 0.2 && mix.peak <= 1.0 );

		// Empty range returns empty list; invalid inputs throw
		assert.deepEqual( generateFootstepEvents( 2.0, 2.0, 1.85 ), [] );
		assert.deepEqual( generateFootstepEvents( 3.0, 1.0, 1.85 ), [] );
		assert.throws( () => generateFootstepEvents( - 1, 2.0, 1.85 ), /Invalid startTime/ );
		assert.throws( () => generateFootstepEvents( 0, 2.0, 0 ), /Invalid cadenceHz/ );

	} );

} );
