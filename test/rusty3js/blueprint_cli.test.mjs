import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
	USAGE,
	DEFAULT_BLUEPRINT_PAGE,
	VALID_AUDIO_STYLES,
	computeBlueprintTiming,
	extractBlueprintCaptionCues,
	resolveBlueprintServerUrl,
	buildBlueprintPagePath
} from '../../bin/rusty3js-render.mjs';
import { compileMovieBlueprint, validateMovieBlueprint } from '../../examples/jsm/scene/MovieBlueprint.js';
import { generateSynthTrack } from '../../examples/jsm/offline/AudioTrackMuxer.js';
import { CAPTION_STYLES, generateASS } from '../../examples/jsm/offline/CaptionBurner.js';

const REPO_ROOT = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), '../..' );
const CLI_PATH = path.join( REPO_ROOT, 'bin', 'rusty3js-render.mjs' );
const SAMPLE_BLUEPRINT_PATH = path.join( REPO_ROOT, 'examples', 'rusty3js_sample_blueprint.json' );

describe( 'rusty3js-render CLI blueprint subcommand (plain Node, no loader)', () => {

	it( 'prints usage containing blueprint <movie.json> and preserves manifest <film.json> with exit code 2', () => {

		const res = spawnSync( process.execPath, [ CLI_PATH ], { encoding: 'utf8' } );

		assert.strictEqual( res.status, 2 );
		assert.ok( res.stderr.includes( 'blueprint <movie.json>' ), `expected blueprint usage in stderr:\n${ res.stderr }` );
		assert.ok( res.stderr.includes( 'manifest <film.json>' ), `expected manifest usage preserved in stderr:\n${ res.stderr }` );
		assert.ok( res.stderr.includes( 'video' ) );
		assert.ok( res.stderr.includes( 'stills' ) );
		assert.ok( res.stderr.includes( 'storyboard' ) );
		assert.ok( res.stderr.includes( '--with-audio' ) );
		assert.ok( res.stderr.includes( '--with-captions' ) );
		assert.ok( res.stderr.includes( '--karaoke' ) );
		assert.ok( USAGE.includes( 'blueprint <movie.json>' ) );
		assert.ok( USAGE.includes( 'manifest <film.json>' ) );

		// Missing output argument fails with usage exit code 2
		const missingOut = spawnSync( process.execPath, [ CLI_PATH, 'blueprint', SAMPLE_BLUEPRINT_PATH ], { encoding: 'utf8' } );
		assert.strictEqual( missingOut.status, 2 );
		assert.ok( missingOut.stderr.includes( 'blueprint <movie.json>' ) );

	} );

	it( 'fails fast with clear validation errors on invalid blueprint JSON without launching Chrome', () => {

		const tmpDir = mkdtempSync( path.join( os.tmpdir(), 'rusty3js-bp-cli-' ) );

		try {

			const invalidBlueprintPath = path.join( tmpDir, 'invalid_blueprint.json' );
			const outMp4 = path.join( tmpDir, 'out.mp4' );

			writeFileSync( invalidBlueprintPath, JSON.stringify( {
				schemaVersion: 1,
				title: '',
				set: {
					type: 'interior',
					preset: 'NONEXISTENT_STUDIO'
				},
				cast: [
					{ id: 'host', archetype: 'EXPLAINER_HOST' }
				],
				dialogue: [
					{ speaker: 'ghost_actor', duration: - 2 }
				]
			} ), 'utf8' );

			const res = spawnSync(
				process.execPath,
				[ CLI_PATH, 'blueprint', invalidBlueprintPath, outMp4 ],
				{ encoding: 'utf8', timeout: 15000 }
			);

			assert.notStrictEqual( res.status, 0, 'invalid blueprint must exit non-zero' );
			assert.strictEqual( res.status, 1 );
			assert.ok( res.stderr.includes( 'Invalid movie blueprint' ), `unexpected stderr:\n${ res.stderr }` );
			assert.ok( res.stderr.includes( 'title' ), `expected title validation error in stderr:\n${ res.stderr }` );
			assert.ok( res.stderr.includes( 'NONEXISTENT_STUDIO' ), `expected preset error in stderr:\n${ res.stderr }` );
			assert.ok( res.stderr.includes( 'ghost_actor' ), `expected speaker error in stderr:\n${ res.stderr }` );

			// Malformed JSON fails fast with parse context
			const brokenJsonPath = path.join( tmpDir, 'broken.json' );
			writeFileSync( brokenJsonPath, '{ invalid json', 'utf8' );

			const brokenRes = spawnSync(
				process.execPath,
				[ CLI_PATH, 'blueprint', brokenJsonPath, outMp4 ],
				{ encoding: 'utf8', timeout: 15000 }
			);

			assert.strictEqual( brokenRes.status, 1 );
			assert.ok( brokenRes.stderr.includes( 'Failed to parse blueprint JSON' ), `unexpected stderr:\n${ brokenRes.stderr }` );

			// Invalid CLI option values fail fast before loading Chrome
			const badAudioStyle = spawnSync(
				process.execPath,
				[ CLI_PATH, 'blueprint', SAMPLE_BLUEPRINT_PATH, outMp4, '--with-audio', '--audio-style=UNKNOWN_GENRE' ],
				{ encoding: 'utf8', timeout: 15000 }
			);
			assert.strictEqual( badAudioStyle.status, 1 );
			assert.ok( badAudioStyle.stderr.includes( '--audio-style' ), `unexpected stderr:\n${ badAudioStyle.stderr }` );

			const badCaptionStyle = spawnSync(
				process.execPath,
				[ CLI_PATH, 'blueprint', SAMPLE_BLUEPRINT_PATH, outMp4, '--with-captions', '--caption-style=UNKNOWN_STYLE' ],
				{ encoding: 'utf8', timeout: 15000 }
			);
			assert.strictEqual( badCaptionStyle.status, 1 );
			assert.ok( badCaptionStyle.stderr.includes( '--caption-style' ), `unexpected stderr:\n${ badCaptionStyle.stderr }` );

			const badSamples = spawnSync(
				process.execPath,
				[ CLI_PATH, 'blueprint', SAMPLE_BLUEPRINT_PATH, outMp4, '--samples=0' ],
				{ encoding: 'utf8', timeout: 15000 }
			);
			assert.strictEqual( badSamples.status, 1 );
			assert.ok( badSamples.stderr.includes( '--samples' ), `unexpected stderr:\n${ badSamples.stderr }` );

		} finally {

			rmSync( tmpDir, { recursive: true, force: true } );

		}

	} );

} );

describe( 'rusty3js-render blueprint helpers', () => {

	it( 'extracts timed caption cues from examples/rusty3js_sample_blueprint.json and produces valid ASS + karaoke', () => {

		const raw = JSON.parse( readFileSync( SAMPLE_BLUEPRINT_PATH, 'utf8' ) );
		const validation = validateMovieBlueprint( raw );

		assert.strictEqual( validation.valid, true, `sample blueprint should be valid: ${ validation.errors.join( '; ' ) }` );

		const cues = extractBlueprintCaptionCues( validation.normalized );

		assert.strictEqual( cues.length, 2 );
		assert.deepStrictEqual( cues[ 0 ], {
			start: 0,
			end: 2,
			text: 'One JSON blueprint compiles the furnished studio, rigged cast, dialogue performance, and 180-degree camera blocking.',
			speaker: 'host'
		} );
		assert.deepStrictEqual( cues[ 1 ], {
			start: 2,
			end: 4,
			text: 'And the unified WebGPU cinema pipeline grades every frame through Cooke optics, bokeh depth of field, and Kodak 2383.',
			speaker: 'guest'
		} );

		// Extracted cues work directly with CaptionBurner ASS + karaoke generation across all style presets
		for ( const styleName of Object.keys( CAPTION_STYLES ) ) {

			const ass = generateASS( cues, {
				style: styleName,
				width: validation.normalized.width,
				height: validation.normalized.height,
				title: validation.normalized.title,
				karaoke: true
			} );

			assert.ok( ass.includes( '[Events]' ), `expected [Events] in ASS for style ${ styleName }` );
			assert.ok( ass.includes( `Style: ${ styleName },` ), `expected style ${ styleName }` );
			assert.ok( ass.includes( '{\\kf' ), `expected karaoke tags for style ${ styleName }` );
			assert.ok( ass.includes( ',host,' ), `expected host speaker in ASS for style ${ styleName }` );
			assert.ok( ass.includes( ',guest,' ), `expected guest speaker in ASS for style ${ styleName }` );

		}

		// Edge cases: out-of-order beats sorted chronologically, empty lines skipped, durationFrames supported
		const edgeCues = extractBlueprintCaptionCues( {
			fps: 30,
			dialogue: [
				{ speaker: 'b', start: 3.0, durationFrames: 45, text: 'Second line.' },
				{ speaker: 'a', start: 0.5, duration: 1.5, text: '   ' },
				{ speaker: 'a', start: 0.0, duration: 2.0, text: 'First line.' }
			]
		} );

		assert.strictEqual( edgeCues.length, 2 );
		assert.deepStrictEqual( edgeCues[ 0 ], { start: 0, end: 2, text: 'First line.', speaker: 'a' } );
		assert.deepStrictEqual( edgeCues[ 1 ], { start: 3, end: 4.5, text: 'Second line.', speaker: 'b' } );
		assert.deepStrictEqual( extractBlueprintCaptionCues( { dialogue: [] } ), [] );

	} );

	it( 'computes exact frame timing matching compileMovieBlueprint and synth audio duration', () => {

		const raw = JSON.parse( readFileSync( SAMPLE_BLUEPRINT_PATH, 'utf8' ) );
		const validation = validateMovieBlueprint( raw );
		const timing = computeBlueprintTiming( validation.normalized );
		const compiled = compileMovieBlueprint( raw );

		try {

			assert.strictEqual( timing.fps, 30 );
			assert.strictEqual( timing.width, 1280 );
			assert.strictEqual( timing.height, 720 );
			assert.strictEqual( timing.totalFrames, compiled.totalFrames );
			assert.strictEqual( timing.totalFrames, 120 );
			assert.strictEqual( timing.duration, 4 );

		} finally {

			compiled.dispose();

		}

		// Verify AudioTrackMuxer accepts computed duration & valid audio styles
		assert.deepStrictEqual( VALID_AUDIO_STYLES, [ 'CINEMA_PULSE', 'EXPLAINER_BEAT', 'AMBIENT_PAD' ] );
		const synth = generateSynthTrack( { duration: timing.duration, style: 'CINEMA_PULSE', seed: 42 } );
		assert.strictEqual( synth.duration, 4 );
		assert.ok( synth.wavBuffer.byteLength > 44 );

		// Verify dialogue gaps, explicit shots, and pure duration showcase calculations
		const withGap = computeBlueprintTiming( {
			fps: 30,
			width: 1280,
			height: 720,
			cast: [ { id: 'a' }, { id: 'b' } ],
			dialogue: [
				{ start: 0, duration: 1.0, durationFrames: 30 },
				{ start: 2.0, duration: 1.5, durationFrames: 45 }
			],
			shots: []
		} );
		assert.strictEqual( withGap.totalFrames, 105 );

		const explicitShots = computeBlueprintTiming( {
			fps: 24,
			width: 1920,
			height: 1080,
			shots: [ { durationFrames: 48 }, { durationFrames: 72 } ],
			dialogue: []
		} );
		assert.strictEqual( explicitShots.totalFrames, 120 );
		assert.strictEqual( explicitShots.duration, 5 );

		const pureShowcase = computeBlueprintTiming( {
			fps: 30,
			width: 1280,
			height: 720,
			duration: 3.5,
			shots: [],
			dialogue: []
		} );
		assert.strictEqual( pureShowcase.totalFrames, 105 );

	} );

	it( 'resolves server URLs for blueprints inside rootDir, inside repoRoot, and external staging paths', () => {

		const insideRoot = resolveBlueprintServerUrl( SAMPLE_BLUEPRINT_PATH, REPO_ROOT, REPO_ROOT );
		assert.deepStrictEqual( insideRoot, {
			blueprintUrl: '/examples/rusty3js_sample_blueprint.json',
			needsStaging: false
		} );

		const otherRoot = path.join( REPO_ROOT, 'test' );
		const insideRepoOnly = resolveBlueprintServerUrl( SAMPLE_BLUEPRINT_PATH, otherRoot, REPO_ROOT );
		assert.deepStrictEqual( insideRepoOnly, {
			blueprintUrl: '/__rusty3js/examples/rusty3js_sample_blueprint.json',
			needsStaging: false
		} );

		const externalPath = path.join( os.tmpdir(), 'external-movie-blueprint.json' );
		const external = resolveBlueprintServerUrl( externalPath, REPO_ROOT, REPO_ROOT );
		assert.deepStrictEqual( external, {
			blueprintUrl: null,
			needsStaging: true
		} );

		const defaultUrl = buildBlueprintPagePath( DEFAULT_BLUEPRINT_PAGE, '/examples/rusty3js_sample_blueprint.json', 4 );
		assert.strictEqual(
			defaultUrl,
			'/examples/rusty3js_blueprint_player.html?blueprint=%2Fexamples%2Frusty3js_sample_blueprint.json&headless=1&samples=4'
		);

		const existingQueryUrl = buildBlueprintPagePath( '/examples/rusty3js_blueprint_player.html?gi=off', '/my.json', 8 );
		assert.strictEqual(
			existingQueryUrl,
			'/examples/rusty3js_blueprint_player.html?gi=off&blueprint=%2Fmy.json&headless=1&samples=8'
		);

	} );

} );
