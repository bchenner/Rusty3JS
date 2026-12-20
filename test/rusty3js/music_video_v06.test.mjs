import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
	DataTexture,
	Mesh,
	MeshBasicNodeMaterial,
	NoToneMapping,
	PerspectiveCamera,
	PlaneGeometry,
	RGBAFormat,
	SRGBColorSpace,
	Scene,
	UnsignedByteType,
	WGSLNodeBuilder,
	WebGPUCoordinateSystem
} from 'three/webgpu';
import { context, texture } from 'three/tsl';

import { initRustyWasm } from '../../examples/jsm/wasm/RustyWasmCore.js';
import {
	BeatGrid,
	analyzeBeatGrid,
	setBeatGridWasmBridge,
	getBeatGridWasmBridge
} from '../../examples/jsm/fx/BeatGridAnalyzer.js';
import {
	VELOCITY_MODES,
	computeVelocitySourceTime,
	resolveClipFrame,
	synthesizeProceduralPlateRGBA,
	VideoPlateClip
} from '../../examples/jsm/scene/VideoPlateClip.js';
import {
	LYRIC_EDIT_STYLES,
	parseLyrics,
	LyricVideoDirector
} from '../../examples/jsm/mograph/LyricVideoDirector.js';
import {
	SPECTRUM_MODES,
	AudioSpectrumVisualizer
} from '../../examples/jsm/mograph/AudioSpectrumVisualizer.js';
import {
	MUSIC_VIDEO_FX_PRESETS,
	MusicVideoFXNode,
	musicVideoFX,
	compositeBehindSubjectNode
} from '../../examples/jsm/tsl/display/MusicVideoFXNode.js';
import {
	CUT_MODES,
	planBeatSyncedEdit,
	validateMusicVideoRecipe,
	compileMusicVideo
} from '../../examples/jsm/scene/MusicVideoComposer.js';
import {
	probeMedia,
	extractAudioToWav,
	extractVideoFrames,
	createVideoClipServer
} from '../../examples/jsm/offline/VideoFrameBridge.js';
import { generateSynthTrack } from '../../examples/jsm/offline/AudioTrackMuxer.js';

const REPO_ROOT = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), '../..' );

/**
 * Synthesizes a clean multi-section percussion track (soft verse -> heavy chorus drop)
 * at a known exact BPM for deterministic beat-grid and drop-detection verification.
 *
 * @param {number} bpm - Target tempo in BPM.
 * @param {number} durationSec - Total length in seconds.
 * @param {number} [sampleRate=44100] - Sample rate in Hz.
 * @param {number} [dropAtBar=4] - Bar index where energy surges into a chorus drop.
 * @return {Float32Array} Mono PCM buffer.
 */
function synthesizeBeatTrack( bpm, durationSec, sampleRate = 44100, dropAtBar = 4 ) {

	const period = 60.0 / bpm;
	const barDur = period * 4;
	const dropTime = barDur * dropAtBar;
	const n = Math.floor( sampleRate * durationSec );
	const pcm = new Float32Array( n );

	for ( let i = 0; i < n; i ++ ) {

		const t = i / sampleRate;
		const local = t % period;
		const beatNum = Math.floor( t / period );
		const isDownbeat = ( beatNum % 4 ) === 0;
		const isDropSection = t >= dropTime;
		const energyScale = isDropSection ? 1.0 : 0.36;

		// Punchy sub-kick on every beat, accented on bar downbeat
		const kickEnv = Math.exp( - local * 24.0 );
		const pitch = 50 + 95 * Math.exp( - local * 45.0 );
		const kick = energyScale * ( isDownbeat ? 0.95 : 0.70 ) * kickEnv * Math.sin( 2 * Math.PI * pitch * local );

		// Snare / synth chord energy boost during chorus drop
		let extra = 0;

		if ( isDropSection ) {

			extra = 0.28 * Math.sin( 2 * Math.PI * 220 * t ) + 0.16 * Math.sin( 2 * Math.PI * 330 * t );
			if ( ( beatNum % 2 ) === 1 && local < 0.08 ) {

				extra += 0.35 * Math.exp( - local * 30 ) * Math.sin( i * 0.73 );

			}

		}

		pcm[ i ] = Math.max( - 1, Math.min( 1, kick + extra ) );

	}

	return pcm;

}

function createWGSLRenderer() {

	return {
		isRenderer: true,
		backend: {
			isWebGPUBackend: true,
			compatibilityMode: false,
			capabilities: { getUniformBufferLimit: () => 65536 },
			utils: { getTextureSampleData: () => ( { primarySamples: 1 } ) }
		},
		coordinateSystem: WebGPUCoordinateSystem,
		reversedDepthBuffer: false,
		logarithmicDepthBuffer: false,
		depth: true,
		currentSamples: 1,
		toneMapping: NoToneMapping,
		outputColorSpace: SRGBColorSpace,
		lighting: { enabled: false },
		shadowMap: { enabled: false },
		contextNode: context(),
		library: { fromMaterial: ( mat ) => mat },
		debug: { diagnostics: { keywords: false } },
		getRenderTarget: () => null,
		getMRT: () => null,
		hasFeature: () => false
	};

}

describe( 'Rusty3JS v0.6.0 — Music Video & Beat-Synced Lyric Edit Suite', () => {

	it( 'BeatGridAnalyzer detects exact BPM (96 & 128 BPM), chorus drops, sections, and round-trips JSON', async () => {

		await initRustyWasm();
		assert.equal( typeof getBeatGridWasmBridge(), 'function' );

		const pcm128 = synthesizeBeatTrack( 128, 16.0, 44100, 4 );
		const grid128 = analyzeBeatGrid( pcm128, 44100 );

		assert.equal( grid128.isBeatGrid, true );
		assert.ok( Math.abs( grid128.bpm - 128 ) <= 1.5, `Expected ~128 BPM, got ${ grid128.bpm }` );
		assert.ok( grid128.beats.length >= 28, `Expected >= 28 beats, got ${ grid128.beats.length }` );
		assert.ok( grid128.bars.length >= 6, `Expected >= 6 bars, got ${ grid128.bars.length }` );
		assert.ok( grid128.drops.length >= 1, 'Expected at least 1 chorus drop event' );
		assert.ok( grid128.sections.length >= 2, 'Expected multiple energy sections' );

		// Pure-JS path at 96 BPM
		const prevBridge = getBeatGridWasmBridge();
		setBeatGridWasmBridge( null );

		try {

			const pcm96 = synthesizeBeatTrack( 96, 15.0, 44100, 3 );
			const grid96 = analyzeBeatGrid( pcm96, 44100 );
			assert.equal( grid96.backend, 'js' );
			assert.ok( Math.abs( grid96.bpm - 96 ) <= 1.8, `Expected ~96 BPM, got ${ grid96.bpm }` );

		} finally {

			setBeatGridWasmBridge( prevBridge );

		}

		// Zero-alloc sample() determinism & snap helpers
		const s1 = {};
		const s2 = {};
		grid128.sample( grid128.bars[ 1 ], s1 );
		grid128.sample( grid128.bars[ 1 ], s2 );
		assert.deepEqual( s1, s2 );
		assert.ok( s1.beatKick >= 0.85, `Expected high beatKick right on bar downbeat, got ${ s1.beatKick }` );
		assert.ok( s1.downbeatKick >= 0.85, `Expected high downbeatKick on bar downbeat, got ${ s1.downbeatKick }` );
		assert.ok( Math.abs( grid128.snapToBar( grid128.bars[ 2 ] + 0.05 ) - grid128.bars[ 2 ] ) < 0.01 );

		// JSON round-trip
		const rehydrated = BeatGrid.fromJSON( JSON.stringify( grid128.toJSON() ) );
		assert.ok( Math.abs( rehydrated.bpm - grid128.bpm ) < 0.01 );
		assert.equal( rehydrated.beats.length, grid128.beats.length );
		assert.equal( rehydrated.drops.length, grid128.drops.length );

	} );

	it( 'VideoPlateClip computes exact velocity speed-ramps, wraps clips cleanly, and toggles Text-Behind-Subject matte', async () => {

		const modes = Object.keys( VELOCITY_MODES );
		assert.equal( modes.length, 6 );

		// Analytical monotonicity within clip duration
		for ( const m of modes ) {

			const tA = computeVelocitySourceTime( 0.5, { velocityMode: m, bpm: 124, clipDuration: 10, wrapMode: 'clamp' } );
			const tB = computeVelocitySourceTime( 1.5, { velocityMode: m, bpm: 124, clipDuration: 10, wrapMode: 'clamp' } );
			assert.ok( tB > tA, `Expected monotonic time in ${ m }: ${ tA } -> ${ tB }` );

		}

		// Half-time should travel half as far as normal
		const tNorm = computeVelocitySourceTime( 2.0, { velocityMode: 'NORMAL', clipDuration: 10, wrapMode: 'clamp' } );
		const tHalf = computeVelocitySourceTime( 2.0, { velocityMode: 'HALF_TIME', clipDuration: 10, wrapMode: 'clamp' } );
		assert.ok( Math.abs( tHalf - tNorm * 0.5 ) < 1e-6 );

		// Ping-pong & loop wrapping stay within clip bounds
		const pp = computeVelocitySourceTime( 6.2, { velocityMode: 'NORMAL', clipDuration: 4.0, wrapMode: 'ping-pong' } );
		assert.ok( pp >= 0 && pp <= 4.0 );

		const resolved = resolveClipFrame( { fps: 30, duration: 3.0, frameCount: 90, velocityMode: 'BEAT_RAMP' }, 1.25, 124 );
		assert.ok( resolved.frameIndex >= 0 && resolved.frameIndex < 90 );

		// VideoPlateClip procedural frame, matte toggle & frameLoader caching
		let loaderCalls = 0;
		const plate = new VideoPlateClip( {
			width: 16,
			height: 9,
			beatZoomAmount: 0.06,
			frameLoader: async ( clipId, frameIdx ) => {

				loaderCalls ++;
				return {
					data: synthesizeProceduralPlateRGBA( 16, 9, frameIdx / 30, { beatKick: 0.5 }, 0 ),
					width: 16,
					height: 9
				};

			}
		} );

		assert.equal( plate.isVideoPlateClip, true );
		assert.equal( plate.foregroundMesh.visible, false );

		await plate.loadClipFrame( 'clip_0', 5 );
		await plate.loadClipFrame( 'clip_0', 5 ); // cache hit!
		assert.equal( loaderCalls, 1, 'Expected LRU cache hit on repeated frame load' );

		const matte = new Uint8Array( 16 * 9 * 4 ).fill( 255 );
		plate.setFrame( { data: synthesizeProceduralPlateRGBA( 16, 9, 0.5 ), width: 16, height: 9 }, { data: matte, width: 16, height: 9 } );
		assert.equal( plate.foregroundMesh.visible, true, 'Foreground cutout mesh should become visible when matte is set' );

		plate.evaluate( { beatKick: 1.0, dropKick: 0.5 } );
		assert.ok( plate.backgroundMesh.scale.x > 1.04, 'Beat zoom punch should scale video plate up on beat kick' );
		plate.dispose();

	} );

	it( 'LyricVideoDirector parses LRC, Enhanced LRC, SRT, VTT, Whisper JSON & bar cues across all 14 signature styles', () => {

		assert.equal( Object.keys( LYRIC_EDIT_STYLES ).length, 14 );

		// 1. Enhanced word-level LRC
		const enhanced = parseLyrics( '[00:01.00]<00:01.00>Turn <00:01.40>up <00:01.80>*THE* <00:02.10>LIGHTS' );
		assert.equal( enhanced.length, 1 );
		assert.equal( enhanced[ 0 ].words.length, 4 );
		assert.equal( enhanced[ 0 ].words[ 2 ].emphasis, true );
		assert.equal( enhanced[ 0 ].words[ 2 ].word, 'THE' );

		// 2. Standard SRT
		const srt = parseLyrics( '1\n00:00:01,000 --> 00:00:03,000\nFeel the bass\n\n2\n00:00:03,500 --> 00:00:05,500\nDrop the night' );
		assert.equal( srt.length, 2 );
		assert.equal( srt[ 0 ].start, 1.0 );
		assert.equal( srt[ 1 ].end, 5.5 );

		// 3. WebVTT
		const vtt = parseLyrics( 'WEBVTT\n\n00:02.000 --> 00:04.250\nNeon midnight city' );
		assert.equal( vtt.length, 1 );
		assert.equal( vtt[ 0 ].start, 2.0 );

		// 4. Whisper JSON
		const whisper = parseLyrics( {
			segments: [
				{
					start: 0.5,
					end: 2.5,
					text: 'Electric pulse tonight',
					words: [
						{ word: 'Electric', start: 0.5, end: 1.1 },
						{ word: 'pulse', start: 1.1, end: 1.7 },
						{ word: 'tonight', start: 1.7, end: 2.5 }
					]
				}
			]
		} );
		assert.equal( whisper.length, 1 );
		assert.equal( whisper[ 0 ].words.length, 3 );

		// 5. Bar-anchored cues
		const grid = new BeatGrid( { bpm: 120, duration: 12, beats: [ 0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4 ], bars: [ 0, 2, 4, 6 ] } );
		const barCues = parseLyrics( [ { bar: 1, text: 'Second bar hit' } ], { beatGrid: grid } );
		assert.equal( barCues.length, 1 );
		assert.equal( barCues[ 0 ].start, 2 );

		// Exercise all 8 lyric styles deterministically
		const director = new LyricVideoDirector( {
			lyrics: enhanced,
			style: 'VIRAL_KINETIC',
			beatGrid: grid
		} );

		for ( const styleKey of Object.keys( LYRIC_EDIT_STYLES ) ) {

			director.setStyle( styleKey );
			const evA = director.evaluate( 1.85, { beatKick: 0.9, downbeatKick: 0.5, dropKick: 0.4, beatPhase: 0.1 } );
			const evB = director.evaluate( 1.85, { beatKick: 0.9, downbeatKick: 0.5, dropKick: 0.4, beatPhase: 0.1 } );
			assert.ok( evA.activeCue !== null );
			assert.equal( evA.style, styleKey );
			assert.equal( evA.activeCue.words[ evA.activeWordIndex ].word, 'THE' );
			assert.deepEqual( evA, evB );

		}

		director.dispose();

	} );

	it( 'AudioSpectrumVisualizer evaluates all 4 layout modes deterministically with single InstancedMesh draw call', () => {

		assert.equal( SPECTRUM_MODES.length, 4 );

		for ( const mode of SPECTRUM_MODES ) {

			const vis = new AudioSpectrumVisualizer( { mode, barCount: 32 } );
			assert.equal( vis.isAudioSpectrumVisualizer, true );
			assert.equal( vis.mesh.count, 32 );
			vis.evaluate( 1.25, { beatKick: 0.8, downbeatKick: 0.4, dropKick: 0.2, energy: 0.75, bassFlux: 0.9 } );
			const snap1 = vis.mesh.instanceMatrix.array.slice();
			vis.evaluate( 1.25, { beatKick: 0.8, downbeatKick: 0.4, dropKick: 0.2, energy: 0.75, bassFlux: 0.9 } );
			const snap2 = vis.mesh.instanceMatrix.array.slice();
			assert.deepEqual( snap1, snap2 );
			vis.dispose();

		}

	} );

	it( 'MusicVideoFXNode & compositeBehindSubjectNode compile cleanly to WGSL with ZERO pow() calls across all 12 presets', () => {

		assert.equal( Object.keys( MUSIC_VIDEO_FX_PRESETS ).length, 12 );

		const texA = new DataTexture( new Uint8Array( [ 255, 80, 40, 255 ] ), 1, 1, RGBAFormat, UnsignedByteType );
		const texB = new DataTexture( new Uint8Array( [ 255, 255, 255, 200 ] ), 1, 1, RGBAFormat, UnsignedByteType );
		const texM = new DataTexture( new Uint8Array( [ 128, 128, 128, 255 ] ), 1, 1, RGBAFormat, UnsignedByteType );

		const fx = musicVideoFX( texture( texA ), { preset: 'HYPERPOP_GLITCH' } );
		assert.equal( fx instanceof MusicVideoFXNode, true );
		assert.equal( fx.isMusicVideoFXNode, true );

		for ( const presetName of Object.keys( MUSIC_VIDEO_FX_PRESETS ) ) {

			fx.setPreset( presetName );
			assert.equal( fx.presetName, presetName );
			fx.syncBeat( { time: 2.5, beatKick: 0.8, downbeatKick: 0.6, dropKick: 0.9 }, 0.7 );
			assert.ok( fx.zoomPunch.value > 0 );

		}

		// Compile MusicVideoFXNode to WGSL
		const renderer = createWGSLRenderer();
		const matFx = new MeshBasicNodeMaterial();
		matFx.colorNode = fx;
		const meshFx = new Mesh( new PlaneGeometry( 2, 2 ), matFx );
		const scene = new Scene();
		scene.add( meshFx );
		const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );

		const builderFx = new WGSLNodeBuilder( meshFx, renderer );
		builderFx.camera = camera;
		builderFx.build();

		assert.ok( builderFx.fragmentShader && builderFx.fragmentShader.length > 100 );
		assert.equal( /\bundefined\b|\bNaN\b/.test( builderFx.fragmentShader ), false, 'FX WGSL contains undefined/NaN' );
		assert.equal( /\bpow\s*\(/.test( builderFx.fragmentShader ), false, 'FX WGSL must not emit pow() hazards' );

		// Compile compositeBehindSubjectNode to WGSL
		const behindNode = compositeBehindSubjectNode( texture( texA ), texture( texB ), texture( texM ) );
		const matBehind = new MeshBasicNodeMaterial();
		matBehind.colorNode = behindNode;
		const meshBehind = new Mesh( new PlaneGeometry( 2, 2 ), matBehind );
		const builderBehind = new WGSLNodeBuilder( meshBehind, renderer );
		builderBehind.camera = camera;
		builderBehind.build();

		assert.ok( builderBehind.fragmentShader && builderBehind.fragmentShader.length > 80 );
		assert.equal( /\bpow\s*\(/.test( builderBehind.fragmentShader ), false, 'Behind-subject WGSL must not emit pow() hazards' );

	} );

	it( 'MusicVideoComposer plans rhythm-elastic cuts (faster on drops!), validates recipes, and compiles deterministic stages', () => {

		assert.equal( CUT_MODES.length, 5 );

		const pcm = synthesizeBeatTrack( 124, 16.0, 44100, 4 );
		const grid = analyzeBeatGrid( pcm, 44100 );
		const clips = [
			{ id: 'c0', duration: 5.0, fps: 30, frameCount: 150 },
			{ id: 'c1', duration: 5.0, fps: 30, frameCount: 150 }
		];

		const adaptiveCuts = planBeatSyncedEdit( grid, clips, { cutMode: 'ENERGY_ADAPTIVE' } );
		assert.ok( adaptiveCuts.length >= 4 );

		const verseCuts = adaptiveCuts.filter( ( c ) => c.section === 'verse' || c.section === 'intro' );
		const dropCuts = adaptiveCuts.filter( ( c ) => c.section === 'drop' || c.section === 'chorus' );

		if ( verseCuts.length > 0 && dropCuts.length > 0 ) {

			const avgVerseDur = verseCuts.reduce( ( s, c ) => s + ( c.end - c.start ), 0 ) / verseCuts.length;
			const avgDropDur = dropCuts.reduce( ( s, c ) => s + ( c.end - c.start ), 0 ) / dropCuts.length;
			assert.ok( avgDropDur <= avgVerseDur + 0.05, `Expected drops (${ avgDropDur.toFixed( 2 ) }s) to cut faster than verses (${ avgVerseDur.toFixed( 2 ) }s)` );

		}

		// Recipe validation catches bad style/cut/velocity
		const bad = validateMusicVideoRecipe( { style: 'UNKNOWN_STYLE', cutMode: 'NOPE' } );
		assert.equal( bad.valid, false );
		assert.ok( bad.errors.length >= 2 );

		// Full compilation & deterministic evaluateFrame
		const mv = compileMusicVideo( {
			title: 'Test Lyric Edit',
			width: 1280,
			height: 720,
			fps: 30,
			duration: 6.0,
			style: 'NEON_SABER',
			cutMode: 'EVERY_BAR',
			velocityMode: 'BEAT_RAMP',
			fxPreset: 'NEON_CLUB',
			visualizer: 'RADIAL_RING',
			clips,
			lyrics: '[00:00.50]Midnight *PULSE* rising\n[00:03.00]Locked to every beat'
		}, { beatGrid: grid } );

		assert.equal( mv.totalFrames, 180 );
		const f30A = mv.evaluateFrame( 30 );
		const f30B = mv.evaluateFrame( 30 );
		assert.equal( f30A.sourceFrame, f30B.sourceFrame );
		assert.equal( f30A.lyricState.activeCue.text, 'Midnight PULSE rising' );
		mv.dispose();

	} );

	it( 'VideoFrameBridge & rusty3js-musicvideo analyze CLI operate end-to-end on real FFmpeg media', async () => {

		const tmpDir = fs.mkdtempSync( path.join( os.tmpdir(), 'rusty3js-v06-test-' ) );

		try {

			// Generate a 1-second 320x180 test MP4 + 4-second 124 BPM synth WAV
			const testMp4 = path.join( tmpDir, 'clip.mp4' );
			const ff = spawnSync( 'ffmpeg', [
				'-y', '-v', 'error',
				'-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30:duration=1',
				'-c:v', 'libx264', '-pix_fmt', 'yuv420p',
				testMp4
			], { encoding: 'utf8' } );
			assert.equal( ff.status, 0, `ffmpeg testsrc2 failed: ${ ff.stderr }` );

			const probed = probeMedia( testMp4 );
			assert.equal( probed.hasVideo, true );
			assert.equal( probed.width, 320 );
			assert.equal( probed.height, 180 );
			assert.ok( probed.duration >= 0.9 );

			const framesDir = path.join( tmpDir, 'frames' );
			const ext = extractVideoFrames( testMp4, framesDir, { fps: 15, width: 160, height: 90, format: 'jpg' } );
			assert.ok( ext.frameCount >= 14, `Expected >= 14 extracted frames, got ${ ext.frameCount }` );

			// Serve frames over local HTTP clip bridge
			const srv = await createVideoClipServer( { clip0: { dir: framesDir, format: 'jpg' } } );

			try {

				const resp = await fetch( `${ srv.url }/clips/clip0/0.jpg` );
				assert.equal( resp.status, 200 );
				const bytes = new Uint8Array( await resp.arrayBuffer() );
				assert.ok( bytes.length > 200 );

			} finally {

				await srv.close();

			}

			// Synthesize a 6-second WAV & verify extractAudioToWav + CLI `analyze --json`
			const synth = generateSynthTrack( { duration: 6.0, style: 'EXPLAINER_BEAT', bpm: 124, seed: 7 } );
			const wavPath = path.join( tmpDir, 'song.wav' );
			fs.writeFileSync( wavPath, synth.wavBuffer );

			const monoWav = path.join( tmpDir, 'mono.wav' );
			const wavInfo = extractAudioToWav( wavPath, monoWav, { sampleRate: 44100, channels: 1 } );
			assert.ok( wavInfo.bytes > 100000 );

			const cliOut = execFileSync(
				process.execPath,
				[ path.join( REPO_ROOT, 'bin', 'rusty3js-musicvideo.mjs' ), 'analyze', wavPath, '--json' ],
				{ encoding: 'utf8' }
			);
			const parsed = JSON.parse( cliOut );
			assert.ok( parsed.bpm >= 60 && parsed.bpm <= 190, `Unexpected CLI BPM: ${ parsed.bpm }` );
			assert.ok( Array.isArray( parsed.beats ) && parsed.beats.length >= 6 );

		} finally {

			fs.rmSync( tmpDir, { recursive: true, force: true } );

		}

	} );

} );
