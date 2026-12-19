import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
	BLUEPRINT_AUDIO_MOODS,
	extractAudioCuesFromBlueprint,
	scoreMovieBlueprint
} from '../../examples/jsm/offline/BlueprintAudioScorer.js';
import { SFX_PRESETS } from '../../examples/jsm/offline/SoundFXSynth.js';
import { AudioReactiveDriver, parseWavBuffer } from '../../examples/jsm/fx/AudioReactiveDriver.js';

const REPO_ROOT = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), '../..' );
const SAMPLE_BLUEPRINT_PATH = path.join( REPO_ROOT, 'examples', 'rusty3js_sample_blueprint.json' );
const CLI_PATH = path.join( REPO_ROOT, 'bin', 'rusty3js-render.mjs' );

function computeRangeRMS( samples, startIdx, endIdx ) {

	const lo = Math.max( 0, startIdx );
	const hi = Math.min( samples.length, endIdx );
	if ( hi <= lo ) return 0;

	let sumSq = 0;

	for ( let i = lo; i < hi; i ++ ) {

		const s = samples[ i ];
		sumSq += s * s;

	}

	return Math.sqrt( sumSq / ( hi - lo ) );

}

describe( 'Rusty3JS BlueprintAudioScorer — BLUEPRINT_AUDIO_MOODS', () => {

	it( 'exports a deeply frozen mood catalog with curated studio, exterior, and cinema look presets', () => {

		assert.strictEqual( Object.isFrozen( BLUEPRINT_AUDIO_MOODS ), true );

		const requiredKeys = [
			'COASTAL_PIER',
			'COASTAL_SUNSET_BAY',
			'CYBERPUNK_CONTROL_ROOM',
			'BLADE_RUNNER_NOIR',
			'EXPLAINER_DESK_STUDIO',
			'PODCAST_LOUNGE',
			'ALPINE_VALLEY',
			'DESERT_CANYON',
			'DEFAULT'
		];

		const validMusicStyles = [ 'CINEMA_PULSE', 'EXPLAINER_BEAT', 'AMBIENT_PAD' ];
		const validAmbients = [ null, 'RAIN_BED', 'OCEAN_SURF' ];

		for ( const key of requiredKeys ) {

			assert.ok( Object.prototype.hasOwnProperty.call( BLUEPRINT_AUDIO_MOODS, key ), `missing mood key ${ key }` );

		}

		for ( const [ key, mood ] of Object.entries( BLUEPRINT_AUDIO_MOODS ) ) {

			assert.strictEqual( Object.isFrozen( mood ), true, `mood ${ key } must be frozen` );
			assert.strictEqual( mood.id, key );
			assert.ok( validMusicStyles.includes( mood.musicStyle ), `${ key } invalid musicStyle ${ mood.musicStyle }` );
			assert.ok( Number.isFinite( mood.bpm ) && mood.bpm > 40, `${ key } invalid bpm ${ mood.bpm }` );
			assert.ok( Number.isFinite( mood.musicGain ) && mood.musicGain >= 0 && mood.musicGain <= 1 );
			assert.ok( validAmbients.includes( mood.ambientPreset ), `${ key } invalid ambientPreset ${ mood.ambientPreset }` );
			assert.ok( Number.isFinite( mood.ambientGain ) && mood.ambientGain >= 0 && mood.ambientGain <= 1 );
			assert.ok( Object.prototype.hasOwnProperty.call( SFX_PRESETS, mood.transitionSfx ), `${ key } invalid transitionSfx` );

		}

		// Spot-check signature mood pairings
		assert.strictEqual( BLUEPRINT_AUDIO_MOODS.COASTAL_PIER.ambientPreset, 'OCEAN_SURF' );
		assert.strictEqual( BLUEPRINT_AUDIO_MOODS.COASTAL_PIER.musicStyle, 'AMBIENT_PAD' );
		assert.strictEqual( BLUEPRINT_AUDIO_MOODS.CYBERPUNK_CONTROL_ROOM.ambientPreset, 'RAIN_BED' );
		assert.strictEqual( BLUEPRINT_AUDIO_MOODS.CYBERPUNK_CONTROL_ROOM.musicStyle, 'CINEMA_PULSE' );
		assert.strictEqual( BLUEPRINT_AUDIO_MOODS.BLADE_RUNNER_NOIR.ambientPreset, 'RAIN_BED' );
		assert.strictEqual( BLUEPRINT_AUDIO_MOODS.BLADE_RUNNER_NOIR.musicStyle, 'CINEMA_PULSE' );
		assert.strictEqual( BLUEPRINT_AUDIO_MOODS.EXPLAINER_DESK_STUDIO.musicStyle, 'EXPLAINER_BEAT' );
		assert.strictEqual( BLUEPRINT_AUDIO_MOODS.PODCAST_LOUNGE.musicStyle, 'EXPLAINER_BEAT' );
		assert.strictEqual( BLUEPRINT_AUDIO_MOODS.ALPINE_VALLEY.musicStyle, 'AMBIENT_PAD' );
		assert.strictEqual( BLUEPRINT_AUDIO_MOODS.DESERT_CANYON.musicStyle, 'CINEMA_PULSE' );

		// Immutability check under strict mode
		assert.throws( () => {

			BLUEPRINT_AUDIO_MOODS.PODCAST_LOUNGE.bpm = 999;

		}, TypeError );

	} );

} );

describe( 'Rusty3JS BlueprintAudioScorer — extractAudioCuesFromBlueprint', () => {

	it( 'extracts exact duration, shot cut WHOOSH_TRANSITION events, mood, and panned dialogue from examples/rusty3js_sample_blueprint.json', () => {

		const sample = JSON.parse( readFileSync( SAMPLE_BLUEPRINT_PATH, 'utf8' ) );
		const cues = extractAudioCuesFromBlueprint( sample );

		assert.strictEqual( cues.duration, 4.0 );
		assert.strictEqual( cues.mood.id, 'PODCAST_LOUNGE' );
		assert.strictEqual( cues.mood.musicStyle, 'EXPLAINER_BEAT' );
		assert.strictEqual( cues.mood.transitionSfx, 'WHOOSH_TRANSITION' );

		// Shot cut between beat_01_host (0..2s, OTS_B_TO_A) and beat_02_guest (2..4s, OTS_A_TO_B)
		const whooshes = cues.events.filter( ( e ) => e.type === 'WHOOSH_TRANSITION' );
		assert.strictEqual( whooshes.length, 1, 'expected one WHOOSH_TRANSITION on the 2-beat shot cut' );
		assert.strictEqual( whooshes[ 0 ].cutTime, 2.0 );
		assert.ok( whooshes[ 0 ].time >= 1.75 && whooshes[ 0 ].time <= 2.0, `unexpected whoosh time ${ whooshes[ 0 ].time }` );

		// Crisp UI_POP studio emphasis accents
		const uiPops = cues.events.filter( ( e ) => e.type === 'UI_POP' );
		assert.ok( uiPops.length >= 1, 'expected crisp UI_POP accents for PODCAST_LOUNGE' );

		// Events sorted chronologically
		for ( let i = 1; i < cues.events.length; i ++ ) {

			assert.ok( cues.events[ i ].time >= cues.events[ i - 1 ].time, 'events must be chronologically sorted' );

		}

		// Normalized dialogue voiceover lines with alternating -0.25 / +0.25 stereo pan
		assert.strictEqual( cues.voiceoverLines.length, 2 );
		assert.deepStrictEqual( cues.voiceoverLines[ 0 ], {
			speaker: 'host',
			text: sample.dialogue[ 0 ].text,
			start: 0.0,
			duration: 2.0,
			pan: - 0.25
		} );
		assert.deepStrictEqual( cues.voiceoverLines[ 1 ], {
			speaker: 'guest',
			text: sample.dialogue[ 1 ].text,
			start: 2.0,
			duration: 2.0,
			pan: 0.25
		} );

	} );

	it( 'extracts slate clicks, shot cuts, titleCard/captions UI_POPs, dramatic emotion SUB_IMPACTs, and durationSeconds', () => {

		const dramaticBlueprint = {
			title: 'Noir Reveal',
			fps: 24,
			look: 'BLADE_RUNNER_NOIR',
			set: { type: 'interior', preset: 'CUSTOM_ALLEY' },
			slate: true,
			titleCard: { text: 'ACT ONE', start: 0.2 },
			captions: [
				{ start: 0.8, text: 'Watch the skyline.' },
				{ start: 2.4, text: 'Wait — did you hear that?' }
			],
			shots: [
				{ id: 's1', durationFrames: 48 },
				{ id: 's2', durationFrames: 48 },
				{ id: 's3', durationFrames: 48 }
			],
			dialogue: [
				{ speaker: 'detective', start: 0.8, duration: 1.5, text: 'Rain never stops in sector nine.', emotion: 'neutral' },
				{ speaker: 'partner', start: 2.4, duration: 1.6, text: 'Look out behind you!', emotion: 'surprised' },
				{ speaker: 'detective', start: 4.1, duration: 1.5, text: 'Enough! Shut it down now!', emotion: 'angry' }
			]
		};

		const cues = extractAudioCuesFromBlueprint( dramaticBlueprint );

		// 3 shots * 48 frames / 24 fps = 6.0s
		assert.strictEqual( cues.duration, 6.0 );
		// Unknown set.preset falls back to look: BLADE_RUNNER_NOIR
		assert.strictEqual( cues.mood.id, 'BLADE_RUNNER_NOIR' );
		assert.strictEqual( cues.mood.ambientPreset, 'RAIN_BED' );
		assert.strictEqual( cues.mood.musicStyle, 'CINEMA_PULSE' );

		const shutters = cues.events.filter( ( e ) => e.type === 'SHUTTER_CLICK' );
		const whooshes = cues.events.filter( ( e ) => e.type === 'WHOOSH_TRANSITION' );
		const pops = cues.events.filter( ( e ) => e.type === 'UI_POP' );
		const impacts = cues.events.filter( ( e ) => e.type === 'SUB_IMPACT' );

		assert.strictEqual( shutters.length, 1 );
		assert.strictEqual( shutters[ 0 ].time, 0 );
		assert.strictEqual( whooshes.length, 2, '3 shots should yield 2 shot-cut whooshes' );
		assert.strictEqual( pops.length, 3, '1 titleCard + 2 captions should emit 3 UI_POP cues' );
		assert.strictEqual( impacts.length, 2, 'surprised + angry dialogue beats should emit 2 SUB_IMPACT cues' );

		// Alternating speaker pan preserved across repeated speakers
		assert.strictEqual( cues.voiceoverLines.length, 3 );
		assert.strictEqual( cues.voiceoverLines[ 0 ].pan, - 0.25 );
		assert.strictEqual( cues.voiceoverLines[ 1 ].pan, 0.25 );
		assert.strictEqual( cues.voiceoverLines[ 2 ].pan, - 0.25 );

		// Pure durationSeconds showcase blueprint with coastal mood
		const coastalShowcase = extractAudioCuesFromBlueprint( {
			title: 'Pier Sunset',
			durationSeconds: 3.5,
			set: { type: 'exterior', preset: 'COASTAL_PIER' }
		}, { includeSlateClick: true } );

		assert.strictEqual( coastalShowcase.duration, 3.5 );
		assert.strictEqual( coastalShowcase.mood.id, 'COASTAL_PIER' );
		assert.strictEqual( coastalShowcase.mood.ambientPreset, 'OCEAN_SURF' );
		assert.strictEqual( coastalShowcase.mood.musicStyle, 'AMBIENT_PAD' );
		assert.strictEqual( coastalShowcase.events.filter( ( e ) => e.type === 'SHUTTER_CLICK' ).length, 1 );

	} );

} );

describe( 'Rusty3JS BlueprintAudioScorer — scoreMovieBlueprint', () => {

	it( 'generates a deterministic, non-clipping stereo WAV both without and with formant voiceover and round-trips through AudioReactiveDriver', () => {

		const sample = JSON.parse( readFileSync( SAMPLE_BLUEPRINT_PATH, 'utf8' ) );
		const sampleRate = 22050;

		const scoreNoVoA = scoreMovieBlueprint( sample, {
			sampleRate,
			includeVoiceoverSynth: false,
			seed: 42
		} );
		const scoreNoVoB = scoreMovieBlueprint( sample, {
			sampleRate,
			includeVoiceoverSynth: false,
			seed: 42
		} );

		assert.ok( scoreNoVoA.wav instanceof Uint8Array );
		assert.ok( scoreNoVoA.wav.byteLength > 44 );
		assert.ok( scoreNoVoA.left instanceof Float32Array );
		assert.ok( scoreNoVoA.right instanceof Float32Array );
		assert.strictEqual( scoreNoVoA.sampleRate, sampleRate );
		assert.strictEqual( scoreNoVoA.duration, 4.0 );
		assert.strictEqual( scoreNoVoA.left.length, sampleRate * 4 );
		assert.strictEqual( scoreNoVoA.right.length, sampleRate * 4 );
		assert.strictEqual( scoreNoVoA.mood.id, 'PODCAST_LOUNGE' );
		assert.ok( scoreNoVoA.eventCount >= 1 );
		assert.strictEqual( scoreNoVoA.voiceoverLineCount, 0 );
		assert.strictEqual( scoreNoVoA.outputPath, null );
		assert.ok( scoreNoVoA.peak > 0.05 && scoreNoVoA.peak <= 1.0, `peak out of bounds: ${ scoreNoVoA.peak }` );

		// Bit-for-bit deterministic without voiceover
		assert.deepStrictEqual( scoreNoVoA.wav, scoreNoVoB.wav );
		assert.deepStrictEqual( scoreNoVoA.left, scoreNoVoB.left );
		assert.deepStrictEqual( scoreNoVoA.right, scoreNoVoB.right );

		// Round-trip decode via parseWavBuffer & AudioReactiveDriver.fromWavBuffer
		const decodedNoVo = parseWavBuffer( scoreNoVoA.wav );
		assert.strictEqual( decodedNoVo.sampleRate, sampleRate );
		assert.strictEqual( decodedNoVo.numChannels, 2 );
		assert.strictEqual( decodedNoVo.bitsPerSample, 16 );
		assert.ok( Math.abs( decodedNoVo.duration - 4.0 ) < 1e-3 );

		const driverNoVo = AudioReactiveDriver.fromWavBuffer( scoreNoVoA.wav, { fps: 30 } );
		assert.strictEqual( driverNoVo.isAudioReactiveDriver, true );
		assert.ok( Math.abs( driverNoVo.duration - 4.0 ) < 1e-3 );
		const probeMid = driverNoVo.evaluate( 2.0 );
		assert.ok( Number.isFinite( probeMid.rms ) && probeMid.rms > 0.01 );

		// Now score WITH formant voiceover synthesis enabled
		const scoreVoA = scoreMovieBlueprint( sample, {
			sampleRate: 44100,
			includeVoiceoverSynth: true,
			voiceoverGain: 0.55,
			seed: 42
		} );
		const scoreVoB = scoreMovieBlueprint( sample, {
			sampleRate: 44100,
			includeVoiceoverSynth: true,
			voiceoverGain: 0.55,
			seed: 42
		} );

		assert.strictEqual( scoreVoA.sampleRate, 44100 );
		assert.strictEqual( scoreVoA.duration, 4.0 );
		assert.strictEqual( scoreVoA.voiceoverLineCount, 2 );
		assert.ok( scoreVoA.peak > 0.05 && scoreVoA.peak <= 1.0, `voiceover peak out of bounds: ${ scoreVoA.peak }` );

		// Bit-for-bit deterministic with voiceover (resampled 22050 -> 44100 Hz)
		assert.deepStrictEqual( scoreVoA.wav, scoreVoB.wav );

		// All stereo samples strictly finite and within [-1, 1]
		for ( let i = 0; i < scoreVoA.left.length; i += 64 ) {

			assert.ok( Number.isFinite( scoreVoA.left[ i ] ) && Math.abs( scoreVoA.left[ i ] ) <= 1.0 );
			assert.ok( Number.isFinite( scoreVoA.right[ i ] ) && Math.abs( scoreVoA.right[ i ] ) <= 1.0 );

		}

		// Round-trip voiceover WAV through AudioReactiveDriver
		const driverVo = AudioReactiveDriver.fromWavBuffer( scoreVoA.wav, { fps: 30 } );
		assert.strictEqual( driverVo.isAudioReactiveDriver, true );
		assert.ok( Math.abs( driverVo.duration - 4.0 ) < 1e-3 );
		const voSample = driverVo.evaluate( 1.0 );
		assert.ok( Number.isFinite( voSample.rms ) && voSample.rms > 0.01 );

		// Verify voiceover genuinely changes waveform compared to music+SFX only at same sampleRate
		const scoreSameRateNoVo = scoreMovieBlueprint( sample, {
			sampleRate: 44100,
			includeVoiceoverSynth: false,
			seed: 42
		} );
		let sampleDiffs = 0;

		for ( let i = 0; i < scoreVoA.left.length; i += 100 ) {

			if ( Math.abs( scoreVoA.left[ i ] - scoreSameRateNoVo.left[ i ] ) > 1e-4 ) sampleDiffs ++;

		}

		assert.ok( sampleDiffs > 100, `expected voiceover mix to modify samples (diffs=${ sampleDiffs })` );

	} );

	it( 'pans alternating voiceover speakers left (-0.25) and right (+0.25) and supports ambient coastal/noir beds', () => {

		const sample = JSON.parse( readFileSync( SAMPLE_BLUEPRINT_PATH, 'utf8' ) );
		const sr = 22050;

		// Isolate formant voiceover to verify alternating L/R stereo pan
		const isolatedVo = scoreMovieBlueprint( sample, {
			sampleRate: sr,
			musicStyle: null,
			ambientPreset: null,
			sfxGain: 0,
			includeVoiceoverSynth: true,
			voiceoverGain: 0.7,
			seed: 7
		} );

		assert.strictEqual( isolatedVo.voiceoverLineCount, 2 );
		assert.ok( isolatedVo.peak > 0.05 && isolatedVo.peak <= 1.0 );

		// Beat 0 (0..2s) is host with pan = -0.25 -> L > R
		const beat0L = computeRangeRMS( isolatedVo.left, Math.round( 0.2 * sr ), Math.round( 1.8 * sr ) );
		const beat0R = computeRangeRMS( isolatedVo.right, Math.round( 0.2 * sr ), Math.round( 1.8 * sr ) );
		assert.ok( beat0L > beat0R * 1.15, `expected host (-0.25) L > R (L=${ beat0L.toFixed( 4 ) }, R=${ beat0R.toFixed( 4 ) })` );

		// Beat 1 (2..4s) is guest with pan = +0.25 -> R > L
		const beat1L = computeRangeRMS( isolatedVo.left, Math.round( 2.2 * sr ), Math.round( 3.8 * sr ) );
		const beat1R = computeRangeRMS( isolatedVo.right, Math.round( 2.2 * sr ), Math.round( 3.8 * sr ) );
		assert.ok( beat1R > beat1L * 1.15, `expected guest (+0.25) R > L (L=${ beat1L.toFixed( 4 ) }, R=${ beat1R.toFixed( 4 ) })` );

		// Coastal Pier mood layers OCEAN_SURF + AMBIENT_PAD cleanly
		const coastal = scoreMovieBlueprint( {
			title: 'Coastal Sunset',
			durationSeconds: 2.0,
			set: { type: 'exterior', preset: 'COASTAL_PIER', seed: 11 }
		}, { sampleRate: sr } );

		assert.strictEqual( coastal.mood.id, 'COASTAL_PIER' );
		assert.strictEqual( coastal.mood.ambientPreset, 'OCEAN_SURF' );
		assert.ok( coastal.peak > 0.05 && coastal.peak <= 1.0 );

	} );

	it( 'writes a valid RIFF/WAVE file to outputPath and validates bad inputs', () => {

		const sample = JSON.parse( readFileSync( SAMPLE_BLUEPRINT_PATH, 'utf8' ) );
		const tmpDir = mkdtempSync( path.join( os.tmpdir(), 'rusty3js-bp-audio-' ) );

		try {

			const outPath = path.join( tmpDir, 'nested', 'scored_soundtrack.wav' );
			const res = scoreMovieBlueprint( sample, {
				sampleRate: 22050,
				includeVoiceoverSynth: true,
				outputPath: outPath
			} );

			assert.strictEqual( res.outputPath, outPath );
			assert.strictEqual( existsSync( outPath ), true );

			const diskBytes = new Uint8Array( readFileSync( outPath ) );
			assert.deepStrictEqual( diskBytes, res.wav );

			const parsed = parseWavBuffer( diskBytes );
			assert.strictEqual( parsed.numChannels, 2 );
			assert.strictEqual( parsed.sampleRate, 22050 );
			assert.strictEqual( parsed.bitsPerSample, 16 );

		} finally {

			rmSync( tmpDir, { recursive: true, force: true } );

		}

		assert.throws( () => extractAudioCuesFromBlueprint( null ), /Expected a MovieBlueprint object/ );
		assert.throws( () => scoreMovieBlueprint( sample, { sampleRate: 0 } ), /Invalid sampleRate/ );
		assert.throws( () => scoreMovieBlueprint( sample, { voiceoverGain: - 1 } ), /Invalid voiceoverGain/ );
		assert.throws( () => scoreMovieBlueprint( sample, { outputPath: '' } ), /outputPath/ );

	} );

} );

describe( 'rusty3js-render CLI --help & --with-sfx integration (plain Node, no loader)', () => {

	it( 'plain node bin/rusty3js-render.mjs --help prints --with-sfx and exits cleanly with code 0', () => {

		const res = spawnSync( process.execPath, [ CLI_PATH, '--help' ], { encoding: 'utf8', timeout: 15000 } );

		assert.strictEqual( res.status, 0, `expected exit code 0, got ${ res.status } (stderr: ${ res.stderr })` );
		assert.strictEqual( res.stderr, '' );
		assert.ok( res.stdout.includes( '--with-sfx' ), `expected --with-sfx in help output:\n${ res.stdout }` );
		assert.ok( res.stdout.includes( '--with-voiceover' ), `expected --with-voiceover in help output:\n${ res.stdout }` );
		assert.ok( res.stdout.includes( 'blueprint <movie.json>' ), `expected blueprint usage in help output:\n${ res.stdout }` );
		assert.ok( res.stdout.includes( 'manifest <film.json>' ), `expected manifest usage preserved in help output:\n${ res.stdout }` );

	} );

} );
