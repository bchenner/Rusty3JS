import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
	CAPTION_STYLES,
	formatSRTTime,
	formatVTTTime,
	formatASSTime,
	parseSRT,
	generateSRT,
	generateVTT,
	generateASS,
	buildCaptionBurnArgs,
	burnCaptions
} from '../../examples/jsm/offline/CaptionBurner.js';
import {
	JOB_STATUS,
	RenderQueue
} from '../../examples/jsm/offline/RenderQueue.js';
import { validateShotManifest } from '../../examples/jsm/offline/ShotManifest.js';
import { TEMPLATES, scaffoldProject } from '../../bin/rusty3js-init.mjs';

const REPO_ROOT = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), '../..' );
const INIT_CLI_PATH = path.join( REPO_ROOT, 'bin', 'rusty3js-init.mjs' );

function assertClose( actual, expected, eps = 1e-6, message = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, diff=${ Math.abs( actual - expected ) }, eps=${ eps }`
	);

}

function hasFFmpeg() {

	const res = spawnSync( process.env.FFMPEG_PATH || 'ffmpeg', [ '-version' ], { encoding: 'utf8' } );
	return ! res.error && res.status === 0;

}

describe( 'Rusty3JS CaptionBurner — Timecode Formatting, SRT/VTT/ASS, Karaoke & FFmpeg Args', () => {

	it( 'CAPTION_STYLES exposes all 4 deeply frozen studio presets', () => {

		const expectedKeys = [ 'STUDIO_CLEAN', 'VIRAL_POP', 'CINEMA_SUBTITLE', 'DOC_LOWER_THIRD' ];
		assert.deepEqual( Object.keys( CAPTION_STYLES ), expectedKeys );
		assert.ok( Object.isFrozen( CAPTION_STYLES ) );

		for ( const key of expectedKeys ) {

			const style = CAPTION_STYLES[ key ];
			assert.ok( Object.isFrozen( style ), `${ key } should be frozen` );
			assert.equal( style.name, key );
			assert.equal( typeof style.fontName, 'string' );
			assert.ok( style.fontSize > 0 );
			assert.ok( style.primaryColor.startsWith( '&H' ) );
			assert.ok( style.secondaryColor.startsWith( '&H' ) );

		}

		assert.throws( () => {

			CAPTION_STYLES.VIRAL_POP.fontSize = 999;

		}, TypeError );

	} );

	it( 'formatSRTTime, formatVTTTime, and formatASSTime format timestamps accurately with rollover safety', () => {

		assert.equal( formatSRTTime( 0 ), '00:00:00,000' );
		assert.equal( formatSRTTime( - 4.2 ), '00:00:00,000' );
		assert.equal( formatSRTTime( NaN ), '00:00:00,000' );
		assert.equal( formatSRTTime( 1.5 ), '00:00:01,500' );
		assert.equal( formatSRTTime( 3661.045 ), '01:01:01,045' );
		assert.equal( formatSRTTime( 1.9996 ), '00:00:02,000' );

		assert.equal( formatVTTTime( 0 ), '00:00:00.000' );
		assert.equal( formatVTTTime( 65.125 ), '00:01:05.125' );
		assert.equal( formatVTTTime( 3661.045 ), '01:01:01.045' );
		assert.equal( formatVTTTime( 59.9999 ), '00:01:00.000' );

		assert.equal( formatASSTime( 0 ), '0:00:00.00' );
		assert.equal( formatASSTime( - 1 ), '0:00:00.00' );
		assert.equal( formatASSTime( 1.5 ), '0:00:01.50' );
		assert.equal( formatASSTime( 3661.045 ), '1:01:01.05' );
		assert.equal( formatASSTime( 1.996 ), '0:00:02.00' );

	} );

	it( 'generateSRT -> parseSRT exact round-trip including multi-line cues, CRLF, BOM, and dot separators', () => {

		const originalCues = [
			{ start: 0, end: 2.25, text: 'Welcome to Rusty3JS Studio.' },
			{ start: 2.5, end: 5.75, text: 'Line one of caption\nLine two with detail.' },
			{ start: 61.005, end: 64.999, text: 'Deterministic WebGPU rendering!' }
		];

		const srt = generateSRT( originalCues );
		assert.ok( srt.includes( '1\n00:00:00,000 --> 00:00:02,250\nWelcome to Rusty3JS Studio.' ) );
		assert.ok( srt.includes( '2\n00:00:02,500 --> 00:00:05,750\nLine one of caption\nLine two with detail.' ) );

		const parsed = parseSRT( srt );
		assert.deepEqual( parsed, originalCues );

		// CRLF + UTF-8 BOM + dot ms separator + 2-digit fractional ms
		const crlfDotSrt = '\uFEFF1\r\n00:00:00.50 --> 00:00:02.100\r\nFirst line\r\nSecond line\r\n\r\n2\r\n00:01:02,5 --> 00:01:05,000\r\nFinal line\r\n';
		const parsedMixed = parseSRT( crlfDotSrt );
		assert.deepEqual( parsedMixed, [
			{ start: 0.5, end: 2.1, text: 'First line\nSecond line' },
			{ start: 62.5, end: 65.0, text: 'Final line' }
		] );

		assert.deepEqual( parseSRT( '   \r\n  ' ), [] );

	} );

	it( 'generateVTT emits standards-compliant WEBVTT output with optional speaker tags', () => {

		const cues = [
			{ start: 0.25, end: 2.0, text: 'Intro narration.', speaker: 'Host' },
			{ start: 2.5, end: 4.5, text: 'Second cue\nwith two lines.' }
		];

		const vtt = generateVTT( cues );
		assert.ok( vtt.startsWith( 'WEBVTT\n\n' ) );
		assert.ok( vtt.includes( '00:00:00.250 --> 00:00:02.000\n<v Host>Intro narration.</v>' ) );
		assert.ok( vtt.includes( '00:00:02.500 --> 00:00:04.500\nSecond cue\nwith two lines.' ) );
		assert.equal( generateVTT( [] ), 'WEBVTT\n' );

	} );

	it( 'generateASS emits valid ASS across all 4 CAPTION_STYLES and exact word-level {\\kf} karaoke tags', () => {

		const cues = [
			{
				start: 0.0,
				end: 2.0,
				text: 'Render cinema fast',
				speaker: 'Narrator',
				words: [
					{ word: 'Render', start: 0.0, end: 0.5 },
					{ word: 'cinema', start: 0.5, end: 1.2 },
					{ word: 'fast', start: 1.2, end: 2.0 }
				]
			},
			{
				start: 2.5,
				end: 4.5,
				text: 'Auto split\nfour words'
			}
		];

		for ( const styleKey of Object.keys( CAPTION_STYLES ) ) {

			const ass = generateASS( cues, {
				style: styleKey,
				width: 1080,
				height: 1920,
				title: `Test ${ styleKey }`,
				karaoke: false
			} );

			assert.ok( ass.includes( '[Script Info]' ) );
			assert.ok( ass.includes( `Title: Test ${ styleKey }` ) );
			assert.ok( ass.includes( 'PlayResX: 1080' ) );
			assert.ok( ass.includes( 'PlayResY: 1920' ) );
			assert.ok( ass.includes( '[V4+ Styles]' ) );
			assert.ok( ass.includes( `Style: ${ styleKey },${ CAPTION_STYLES[ styleKey ].fontName },` ) );
			assert.ok( ass.includes( '[Events]' ) );
			assert.ok( ass.includes( `Dialogue: 0,0:00:00.00,0:00:02.00,${ styleKey },Narrator,0,0,0,,Render cinema fast` ) );
			assert.ok( ass.includes( `Dialogue: 0,0:00:02.50,0:00:04.50,${ styleKey },,0,0,0,,Auto split\\Nfour words` ) );

		}

		// Karaoke mode with explicit cue.words + auto-split words preserving exact centisecond sums
		const karaokeAss = generateASS( cues, { style: 'VIRAL_POP', karaoke: true } );
		assert.ok(
			karaokeAss.includes( 'Dialogue: 0,0:00:00.00,0:00:02.00,VIRAL_POP,Narrator,0,0,0,,{\\kf50}Render {\\kf70}cinema {\\kf80}fast' ),
			`Expected exact explicit word karaoke tags in:\n${ karaokeAss }`
		);
		assert.ok(
			karaokeAss.includes( 'Dialogue: 0,0:00:02.50,0:00:04.50,VIRAL_POP,,0,0,0,,{\\kf50}Auto {\\kf50}split\\N{\\kf50}four {\\kf50}words' ),
			`Expected exact evenly split karaoke tags in:\n${ karaokeAss }`
		);

		// Unknown style throws descriptive error
		assert.throws( () => generateASS( cues, { style: 'DOES_NOT_EXIST' } ), /Unknown caption style/ );

	} );

	it( 'buildCaptionBurnArgs properly escapes Windows drive colons, backslashes, spaces, and quotes', () => {

		const assArgs = buildCaptionBurnArgs( {
			videoPath: 'D:\\Projects\\My Film\\input.mp4',
			subtitlePath: 'C:\\Users\\Bryan\\My Captions\\ep1\'s [cut].ass',
			outputPath: 'D:\\Projects\\My Film\\output.mp4',
			crf: 16,
			preset: 'medium',
			audioCopy: true,
			faststart: true
		} );

		const vfIdx = assArgs.indexOf( '-vf' );
		assert.ok( vfIdx !== - 1, 'Expected -vf argument' );
		const vfExpr = assArgs[ vfIdx + 1 ];

		assert.ok( vfExpr.startsWith( 'ass=\'' ), `Expected ass= filter for .ass file, got: ${ vfExpr }` );
		assert.ok( vfExpr.includes( 'C\\:/Users/Bryan/My Captions/' ), `Expected escaped Windows drive colon & forward slashes, got: ${ vfExpr }` );
		assert.ok( ! vfExpr.includes( 'C:\\' ), 'Must not contain raw unescaped Windows drive backslash' );
		assert.ok( vfExpr.includes( 'ep1\\\'\\\'\\\'s [cut].ass' ) || vfExpr.includes( 'ep1\\\'\\\'\'s [cut].ass' ), `Expected escaped apostrophe, got: ${ vfExpr }` );

		assert.equal( assArgs[ assArgs.indexOf( '-crf' ) + 1 ], '16' );
		assert.equal( assArgs[ assArgs.indexOf( '-preset' ) + 1 ], 'medium' );
		assert.equal( assArgs[ assArgs.indexOf( '-c:a' ) + 1 ], 'copy' );
		assert.ok( assArgs.includes( '+faststart' ) );
		assert.equal( assArgs[ assArgs.length - 1 ], 'D:\\Projects\\My Film\\output.mp4' );

		// SRT uses subtitles= filter and respects audioCopy=false + fontsDir
		const srtArgs = buildCaptionBurnArgs( {
			videoPath: '/tmp/in.mp4',
			subtitlePath: 'D:\\subs\\captions.srt',
			outputPath: '/tmp/out.mp4',
			audioCopy: false,
			faststart: false,
			fontsDir: 'C:\\Windows\\Fonts'
		} );

		const srtVf = srtArgs[ srtArgs.indexOf( '-vf' ) + 1 ];
		assert.ok( srtVf.startsWith( 'subtitles=filename=\'D\\:/subs/captions.srt\':fontsdir=\'C\\:/Windows/Fonts\'' ), `Unexpected SRT filtergraph: ${ srtVf }` );
		assert.equal( srtArgs[ srtArgs.indexOf( '-c:a' ) + 1 ], 'aac' );
		assert.ok( ! srtArgs.includes( '+faststart' ) );

	} );

	it( 'burnCaptions executes end-to-end with FFmpeg on a tiny synthetic video when FFmpeg is installed', ( t ) => {

		if ( ! hasFFmpeg() ) {

			t.skip( 'ffmpeg binary not available on PATH' );
			return;

		}

		const tmpDir = mkdtempSync( path.join( os.tmpdir(), 'rusty3js-captest-' ) );

		try {

			const inMp4 = path.join( tmpDir, 'in.mp4' );
			const outMp4 = path.join( tmpDir, 'burned.mp4' );

			const genRes = spawnSync( process.env.FFMPEG_PATH || 'ffmpeg', [
				'-hide_banner', '-loglevel', 'error', '-y',
				'-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10:duration=1',
				'-c:v', 'libx264', '-pix_fmt', 'yuv420p',
				inMp4
			], { encoding: 'utf8' } );

			assert.equal( genRes.status, 0, `Synthetic video generation failed: ${ genRes.stderr }` );

			const result = burnCaptions( {
				videoPath: inMp4,
				outputPath: outMp4,
				cues: [
					{ start: 0.0, end: 1.0, text: 'Rusty3JS Karaoke Test' }
				],
				style: 'VIRAL_POP',
				width: 320,
				height: 180,
				karaoke: true,
				crf: 23,
				preset: 'ultrafast'
			} );

			assert.equal( result.outputPath, outMp4 );
			assert.ok( Array.isArray( result.args ) && result.args.includes( '-vf' ) );
			assert.ok( result.wallMs >= 0 );
			assert.ok( existsSync( outMp4 ) );
			assert.ok( statSync( outMp4 ).size > 100 );

			// Also verify burnCaptions with a tricky Windows path containing spaces, brackets, and an apostrophe
			const trickyDir = path.join( tmpDir, 'bob\'s [cut] dir' );
			mkdirSync( trickyDir, { recursive: true } );
			const trickyAss = path.join( trickyDir, 'ep1\'s captions.ass' );
			const outMp4Tricky = path.join( tmpDir, 'burned-tricky.mp4' );
			writeFileSync( trickyAss, generateASS( [ { start: 0, end: 1, text: 'Escaped path test' } ] ), 'utf8' );

			const trickyResult = burnCaptions( {
				videoPath: inMp4,
				subtitlePath: trickyAss,
				outputPath: outMp4Tricky,
				crf: 23,
				preset: 'ultrafast'
			} );

			assert.ok( existsSync( trickyResult.outputPath ) );
			assert.ok( statSync( trickyResult.outputPath ).size > 100 );

		} finally {

			rmSync( tmpDir, { recursive: true, force: true } );

		}

	} );

} );

describe( 'Rusty3JS RenderQueue — Resumable Multi-Job Queue, Retries, Checkpoints & ETA Stats', () => {

	it( 'JOB_STATUS is frozen with all 5 lifecycle statuses', () => {

		assert.ok( Object.isFrozen( JOB_STATUS ) );
		assert.deepEqual( Object.values( JOB_STATUS ).sort(), [ 'completed', 'failed', 'pending', 'running', 'skipped' ] );

	} );

	it( 'executes multiple jobs sequentially, records telemetry, and retries transient errors cleanly', async () => {

		const started = [];
		const completed = [];
		const errors = [];
		const progressLog = [];

		const queue = new RenderQueue( {
			maxRetries: 1,
			onJobStart: ( job ) => started.push( `${ job.id }#${ job.attempts }` ),
			onJobComplete: ( job ) => completed.push( job.id ),
			onJobError: ( job, err, meta ) => errors.push( { id: job.id, message: err.message, willRetry: meta.willRetry } ),
			onProgress: ( stats, job ) => progressLog.push( { id: job.id, progress: stats.progressFraction } )
		} );

		queue.addJob( { id: 'shot-a', type: 'manifest', label: 'Shot A', frames: 60, payload: { shot: 1 } } );
		queue.addJob( { id: 'shot-b', type: 'manifest', label: 'Shot B (flaky once)', frames: 90, payload: { shot: 2 } } );
		queue.addJob( { id: 'shot-c', type: 'manifest', label: 'Shot C (always fails)', frames: 50, payload: { shot: 3 } } );

		let flakyFailures = 0;

		const summary = await queue.run( async ( job ) => {

			if ( job.id === 'shot-b' && flakyFailures === 0 ) {

				flakyFailures ++;
				throw new Error( 'Transient GPU timeout' );

			}

			if ( job.id === 'shot-c' ) {

				throw new Error( 'Fatal missing asset' );

			}

			return { file: `${ job.id }.mp4`, frames: job.frames };

		} );

		assert.equal( summary.completed, 2 );
		assert.equal( summary.failed, 1 );
		assert.equal( summary.skipped, 0 );
		assert.ok( summary.totalWallMs >= 0 );

		assert.deepEqual( started, [ 'shot-a#1', 'shot-b#1', 'shot-b#2', 'shot-c#1', 'shot-c#2' ] );
		assert.deepEqual( completed, [ 'shot-a', 'shot-b' ] );
		assert.equal( errors.length, 3 );
		assert.equal( errors[ 0 ].id, 'shot-b' );
		assert.equal( errors[ 0 ].willRetry, true );
		assert.equal( errors[ 1 ].id, 'shot-c' );
		assert.equal( errors[ 1 ].willRetry, true );
		assert.equal( errors[ 2 ].id, 'shot-c' );
		assert.equal( errors[ 2 ].willRetry, false );
		assert.equal( progressLog.length, 3 );

		const jobA = queue.getJob( 'shot-a' );
		const jobB = queue.getJob( 'shot-b' );
		const jobC = queue.getJob( 'shot-c' );

		assert.equal( jobA.status, JOB_STATUS.COMPLETED );
		assert.equal( jobA.attempts, 1 );
		assert.deepEqual( jobA.output, { file: 'shot-a.mp4', frames: 60 } );

		assert.equal( jobB.status, JOB_STATUS.COMPLETED );
		assert.equal( jobB.attempts, 2 );
		assert.equal( jobB.error, null );

		assert.equal( jobC.status, JOB_STATUS.FAILED );
		assert.equal( jobC.attempts, 2 );
		assert.equal( jobC.error, 'Fatal missing asset' );

	} );

	it( 'persists checkpoints, reloads cleanly, and resumes without re-running completed jobs', async () => {

		const tmpDir = mkdtempSync( path.join( os.tmpdir(), 'rusty3js-queue-' ) );
		const cpPath = path.join( tmpDir, 'state', 'queue-checkpoint.json' );

		try {

			const queue1 = new RenderQueue( { checkpointPath: cpPath, maxRetries: 1 } );
			queue1.addJob( { id: 'ep1-s1', label: 'Scene 1', frames: 120, payload: { scene: 1 } } );
			queue1.addJob( { id: 'ep1-s2', label: 'Scene 2', frames: 120, payload: { scene: 2 } } );
			queue1.addJob( { id: 'ep1-s3', label: 'Scene 3', frames: 120, payload: { scene: 3 } } );

			// Simulate interrupted overnight run: Scene 1 completes, Scene 2 fails once (still retryable), Scene 3 never started
			queue1.getJob( 'ep1-s1' ).status = JOB_STATUS.COMPLETED;
			queue1.getJob( 'ep1-s1' ).attempts = 1;
			queue1.getJob( 'ep1-s1' ).wallMs = 2000;
			queue1.getJob( 'ep1-s1' ).output = { out: 's1.mp4' };

			queue1.getJob( 'ep1-s2' ).status = JOB_STATUS.FAILED;
			queue1.getJob( 'ep1-s2' ).attempts = 1;
			queue1.getJob( 'ep1-s2' ).error = 'Network blip';

			// Simulate a mid-job crash on Scene 3 (left in 'running' state)
			queue1.getJob( 'ep1-s3' ).status = JOB_STATUS.RUNNING;
			queue1.getJob( 'ep1-s3' ).attempts = 1;

			queue1.saveCheckpoint();
			assert.ok( existsSync( cpPath ) );

			// Reload checkpoint in a fresh queue instance
			const resumedQueue = RenderQueue.loadCheckpoint( cpPath );
			assert.equal( resumedQueue.jobs.length, 3 );
			assert.equal( resumedQueue.getJob( 'ep1-s1' ).status, JOB_STATUS.COMPLETED );
			assert.equal( resumedQueue.getJob( 'ep1-s2' ).status, JOB_STATUS.FAILED );
			assert.equal( resumedQueue.getJob( 'ep1-s3' ).status, JOB_STATUS.PENDING );
			assert.equal( resumedQueue.getJob( 'ep1-s3' ).attempts, 0 );

			const executedIds = [];

			const res = await resumedQueue.run( async ( job ) => {

				executedIds.push( job.id );
				return { resumedOut: `${ job.id }.mp4` };

			} );

			// Scene 1 MUST NOT be re-executed; Scene 2 (retryable) and Scene 3 (pending) MUST execute
			assert.deepEqual( executedIds, [ 'ep1-s2', 'ep1-s3' ] );
			assert.equal( res.skipped, 1 );
			assert.equal( res.completed, 2 );
			assert.equal( res.failed, 0 );
			assert.equal( res.stats.completed, 3 );
			assert.equal( res.stats.pending, 0 );
			assert.equal( res.stats.progressFraction, 1 );
			assert.equal( res.stats.estimatedRemainingSeconds, 0 );

			// Verify checkpoint on disk reflects final completed state
			const reloadedFinal = JSON.parse( readFileSync( cpPath, 'utf8' ) );
			assert.equal( reloadedFinal.jobs.filter( ( j ) => j.status === JOB_STATUS.COMPLETED ).length, 3 );

		} finally {

			rmSync( tmpDir, { recursive: true, force: true } );

		}

	} );

	it( 'computes exact getStats() progressFraction, avgFps, and estimatedRemainingSeconds ETA math', () => {

		const queue = new RenderQueue( { maxRetries: 1 } );
		queue.addJob( { id: 'j1', frames: 100, status: JOB_STATUS.COMPLETED, attempts: 1, wallMs: 500 } );
		queue.addJob( { id: 'j2', frames: 100, status: JOB_STATUS.COMPLETED, attempts: 1, wallMs: 500 } );
		queue.addJob( { id: 'j3', frames: 200, status: JOB_STATUS.PENDING } );
		queue.addJob( { id: 'j4', frames: 100, status: JOB_STATUS.SKIPPED } );

		const stats = queue.getStats();

		// 200 completed frames in 1000ms => avgFps = 200 fps
		// 200 remaining frames / 200 fps => estimatedRemainingSeconds = 1.0s
		// totalFrames = 500 => progressFraction = 200 / 500 = 0.4
		assert.equal( stats.total, 4 );
		assert.equal( stats.completed, 2 );
		assert.equal( stats.pending, 1 );
		assert.equal( stats.failed, 0 );
		assert.equal( stats.skipped, 1 );
		assert.equal( stats.totalFrames, 500 );
		assert.equal( stats.completedFrames, 200 );
		assertClose( stats.progressFraction, 0.4, 1e-9, 'progressFraction' );
		assertClose( stats.avgFps, 200, 1e-9, 'avgFps' );
		assertClose( stats.estimatedRemainingSeconds, 1.0, 1e-9, 'estimatedRemainingSeconds' );

		// When pending queue has no completed jobs yet, avgFps is 0 and ETA is null
		const fresh = new RenderQueue();
		fresh.addJob( { id: 'a', frames: 60 } );
		const freshStats = fresh.getStats();
		assert.equal( freshStats.progressFraction, 0 );
		assert.equal( freshStats.avgFps, 0 );
		assert.equal( freshStats.estimatedRemainingSeconds, null );

	} );

} );

describe( 'Rusty3JS Film Project Scaffolder CLI (bin/rusty3js-init.mjs)', () => {

	it( 'TEMPLATES exports all 4 frozen genre templates', () => {

		assert.ok( Object.isFrozen( TEMPLATES ) );
		assert.deepEqual(
			Object.keys( TEMPLATES ),
			[ 'explainer', 'short-film', 'comic-action', 'product-hero' ]
		);

	} );

	it( 'scaffoldProject generates valid manifests, scenes, package.json, and README across all 4 templates', () => {

		const tmpRoot = mkdtempSync( path.join( os.tmpdir(), 'rusty3js-init-' ) );

		const requiredSceneTokens = {
			explainer: [ 'ArchitecturalKit', 'StylizedCharacterBuilder', 'MoGraph', 'CinematicGI' ],
			'short-film': [ 'PhysicalSkyNode', 'VolumetricCloudsNode', 'TerrainGenerator', 'WaterSurfaceNode' ],
			'comic-action': [ 'StylizedToonNodeMaterial', 'halftoneShadow', 'inkOutline', 'quantizeTime( t, 12 )' ],
			'product-hero': [ 'StudioHDRIEnvironment', 'StudioLightRig', 'MaterialLibrary', 'OfflineAccumulatorWebGPU', 'CinePostNode' ]
		};

		try {

			for ( const templateId of Object.keys( TEMPLATES ) ) {

				const projDir = path.join( tmpRoot, `proj-${ templateId }` );
				const filmName = `Demo ${ templateId }`;

				const res = scaffoldProject( projDir, {
					template: templateId,
					name: filmName,
					width: 1280,
					height: 720,
					fps: 24
				} );

				assert.equal( res.template, templateId );
				assert.equal( res.name, filmName );
				assert.equal( res.width, 1280 );
				assert.equal( res.height, 720 );
				assert.equal( res.fps, 24 );
				assert.equal( res.files.length, 4 );

				const pkgPath = path.join( projDir, 'package.json' );
				const manifestPath = path.join( projDir, 'manifest.json' );
				const scenePath = path.join( projDir, 'scene.html' );
				const readmePath = path.join( projDir, 'README.md' );

				assert.ok( existsSync( pkgPath ) );
				assert.ok( existsSync( manifestPath ) );
				assert.ok( existsSync( scenePath ) );
				assert.ok( existsSync( readmePath ) );

				// Validate package.json scripts
				const pkg = JSON.parse( readFileSync( pkgPath, 'utf8' ) );
				assert.equal( pkg.type, 'module' );
				assert.ok( pkg.scripts.render.includes( 'rusty3js-render' ) );
				assert.ok( pkg.scripts.storyboard.includes( 'rusty3js-render' ) );
				assert.ok( pkg.scripts.stills.includes( 'rusty3js-render' ) );

				// Validate manifest.json via ShotManifest.validateShotManifest (0 errors, 0 warnings)
				const manifest = JSON.parse( readFileSync( manifestPath, 'utf8' ) );
				const validation = validateShotManifest( manifest );
				assert.equal( validation.valid, true, `Manifest invalid for ${ templateId }: ${ validation.errors.join( '; ' ) }` );
				assert.deepEqual( validation.errors, [] );
				assert.deepEqual( validation.warnings, [], `Unexpected warnings for ${ templateId }: ${ validation.warnings.join( '; ' ) }` );
				assert.equal( validation.normalized.name, filmName );
				assert.equal( validation.normalized.width, 1280 );
				assert.equal( validation.normalized.height, 720 );
				assert.equal( validation.normalized.fps, 24 );

				// Validate scene.html importmap, window.__rusty3js, and template-specific modules
				const html = readFileSync( scenePath, 'utf8' );
				assert.ok( html.includes( '<script type="importmap">' ), `${ templateId } scene.html missing importmap` );
				assert.ok( html.includes( 'window.__rusty3js =' ), `${ templateId } scene.html missing window.__rusty3js` );
				assert.ok( html.includes( 'renderFrameSync' ), `${ templateId } scene.html missing renderFrameSync` );
				assert.ok( html.includes( 'capturePng' ), `${ templateId } scene.html missing capturePng` );

				for ( const token of requiredSceneTokens[ templateId ] ) {

					assert.ok( html.includes( token ), `${ templateId } scene.html should reference "${ token }"` );

				}

				// Validate README.md quickstart
				const readme = readFileSync( readmePath, 'utf8' );
				assert.ok( readme.includes( filmName ) );
				assert.ok( readme.includes( 'rusty3js-render' ) );

			}

		} finally {

			rmSync( tmpRoot, { recursive: true, force: true } );

		}

	} );

	it( 'CLI prints usage on missing arguments and scaffolds projects when invoked via Node', () => {

		// Missing targetDir => exit 2 + usage on stderr
		const missingRes = spawnSync( process.execPath, [ INIT_CLI_PATH ], { encoding: 'utf8' } );
		assert.equal( missingRes.status, 2 );
		assert.ok( missingRes.stderr.includes( 'Usage:' ) );
		assert.ok( missingRes.stderr.includes( 'rusty3js-init' ) );

		// --help => exit 0 + usage on stdout
		const helpRes = spawnSync( process.execPath, [ INIT_CLI_PATH, '--help' ], { encoding: 'utf8' } );
		assert.equal( helpRes.status, 0 );
		assert.ok( helpRes.stdout.includes( 'Usage:' ) );

		// End-to-end CLI invocation creating a comic-action project
		const tmpRoot = mkdtempSync( path.join( os.tmpdir(), 'rusty3js-init-cli-' ) );
		const outDir = path.join( tmpRoot, 'spider-clip' );

		try {

			const runRes = spawnSync( process.execPath, [
				INIT_CLI_PATH,
				outDir,
				'--template', 'comic-action',
				'--name', 'SpiderClip',
				'--width', '1920',
				'--height', '1080',
				'--fps', '24'
			], { encoding: 'utf8' } );

			assert.equal( runRes.status, 0, `CLI failed: ${ runRes.stderr }` );
			assert.ok( runRes.stdout.includes( 'SpiderClip' ) );

			const manifest = JSON.parse( readFileSync( path.join( outDir, 'manifest.json' ), 'utf8' ) );
			const validation = validateShotManifest( manifest );
			assert.equal( validation.valid, true );
			assert.equal( validation.normalized.name, 'SpiderClip' );
			assert.equal( validation.normalized.width, 1920 );
			assert.equal( validation.normalized.height, 1080 );
			assert.equal( validation.normalized.fps, 24 );

		} finally {

			rmSync( tmpRoot, { recursive: true, force: true } );

		}

	} );

} );
