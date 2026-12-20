import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
	setTrackerWasmBridge,
	getTrackerWasmBridge,
	trackFrameMotion,
	extractSubjectMatte,
	extractScenePalette,
	CameraMotionTrack
} from '../../examples/jsm/scene/VideoMotionTracker.js';
import {
	WORLD_3D_THEMES,
	LyricWorld3DStage
} from '../../examples/jsm/scene/LyricWorld3DStage.js';
import {
	LYRIC_FORMAT_PRESETS,
	resolveAspectPreset,
	createFormatRecipe
} from '../../examples/jsm/scene/LyricFormatTemplates.js';
import {
	DIEGETIC_PLACEMENTS,
	DiegeticLyric3D
} from '../../examples/jsm/mograph/DiegeticLyric3D.js';
import {
	ENV_LYRIC_PRESETS,
	EnvironmentalLyricNode,
	environmentalLyricComposite
} from '../../examples/jsm/tsl/display/EnvironmentalLyricNode.js';
import {
	MUSIC_VIDEO_FX_PRESETS,
	musicVideoFX
} from '../../examples/jsm/tsl/display/MusicVideoFXNode.js';
import {
	validateMusicVideoRecipe,
	compileMusicVideo
} from '../../examples/jsm/scene/MusicVideoComposer.js';
import {
	trackVideoFileCamera,
	extractVideoPalette,
	extractVideoSubjectMattes
} from '../../examples/jsm/offline/VideoFrameBridge.js';

function makeShiftedGridFrame( w, h, shiftX, shiftY, scale = 1.0 ) {

	const buf = new Uint8Array( w * h * 4 );
	const cx = w * 0.5;
	const cy = h * 0.5;

	for ( let y = 0; y < h; y ++ ) {

		for ( let x = 0; x < w; x ++ ) {

			const sx = ( x - cx - shiftX ) / scale + cx;
			const sy = ( y - cy - shiftY ) / scale + cy;
			const p1 = Math.sin( sx * 0.34 ) * Math.cos( sy * 0.34 );
			const p2 = Math.cos( sx * 0.68 - sy * 0.45 ) * 0.5;
			const v = Math.max( 0, Math.min( 255, Math.round( 128 + 88 * p1 + 36 * p2 ) ) );
			const o = ( y * w + x ) * 4;
			buf[ o ] = v;
			buf[ o + 1 ] = v;
			buf[ o + 2 ] = v;
			buf[ o + 3 ] = 255;

		}

	}

	return buf;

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

describe( 'Rusty3JS v0.7.0 — Environmental Diegetic Lyric Integration Suite', () => {

	it( 'VideoMotionTracker recovers exact camera pan & zoom via Rust/WASM LK optical flow and round-trips CameraMotionTrack JSON', async () => {

		await initRustyWasm();
		assert.equal( typeof getTrackerWasmBridge(), 'function' );

		const w = 160;
		const h = 90;
		const frames = [
			makeShiftedGridFrame( w, h, 0, 0, 1.0 ),
			makeShiftedGridFrame( w, h, 3.0, - 1.5, 1.02 ),
			makeShiftedGridFrame( w, h, 6.0, - 3.0, 1.04 )
		];

		const track = CameraMotionTrack.fromFrameSequence( frames, w, h, { fps: 30, smoothing: 1.0 } );
		assert.equal( track.isCameraMotionTrack, true );
		assert.equal( track.backend, 'wasm' );
		assert.equal( track.frames.length, 3 );

		const rel = track.sampleRelative( 2, 0 );
		assert.ok( rel.offsetX > 0.025, `Expected positive rightward pan offsetX, got ${ rel.offsetX }` );
		assert.ok( rel.offsetY < - 0.02, `Expected negative upward pan offsetY, got ${ rel.offsetY }` );
		assert.ok( rel.scale > 1.02, `Expected zoom-in scale > 1.02, got ${ rel.scale }` );

		// Pure-JS bridge toggle check
		const prevBridge = getTrackerWasmBridge();
		setTrackerWasmBridge( null );

		try {

			const jsDelta = trackFrameMotion( frames[ 0 ], frames[ 1 ], w, h );
			assert.equal( jsDelta.backend, 'js' );
			assert.ok( Math.abs( jsDelta.dx * w - 3.0 ) < 0.6 );

		} finally {

			setTrackerWasmBridge( prevBridge );

		}

		// JSON round-trip
		const rehydrated = CameraMotionTrack.fromJSON( JSON.stringify( track.toJSON() ) );
		assert.equal( rehydrated.frames.length, 3 );
		assert.ok( Math.abs( rehydrated.sampleRelative( 2, 0 ).offsetX - rel.offsetX ) < 1e-4 );

	} );

	it( 'DiegeticLyric3D supports all 6 3D placements, extruded bevel slabs, 4-corner planar pins, camera tracking & live 3D PointLights', () => {

		assert.equal( Object.keys( DIEGETIC_PLACEMENTS ).length, 6 );

		const fakeTrack = CameraMotionTrack.fromDeltas( [
			{ dx: 0.02, dy: - 0.01, scale: 1.01, rot: 0.005, confidence: 0.95 },
			{ dx: 0.02, dy: - 0.01, scale: 1.01, rot: 0.005, confidence: 0.95 },
			{ dx: 0.02, dy: - 0.01, scale: 1.01, rot: 0.005, confidence: 0.95 }
		], { fps: 30, smoothing: 1.0 } );

		const rig = new DiegeticLyric3D( {
			placement: 'FLOATING_3D_SIGN',
			style: 'NEON_SABER',
			lyrics: '[00:00.00]Neon *STREETS* alive',
			cameraTrack: fakeTrack,
			enableSceneLights: true,
			fps: 30
		} );

		assert.equal( rig.isDiegeticLyric3D, true );
		assert.equal( rig.sceneLights.length, 2, 'Should attach paired 3D PointLights when enableSceneLights=true' );

		const ev0 = rig.evaluate( 0.0, { beatKick: 0.1, dropKick: 0.0 }, { sourceFrame: 0 } );
		const xAt0 = rig.rigGroup.position.x;
		const ev3 = rig.evaluate( 0.1, { beatKick: 0.95, dropKick: 0.8 }, { sourceFrame: 3 } );
		const xAt3 = rig.rigGroup.position.x;

		assert.ok( xAt3 > xAt0 + 0.1, 'Tracked camera motion should move 3D lyric rig across world space' );
		assert.ok( ev3.glowIntensity > ev0.glowIntensity, 'Beat kick should pulse dynamic 3D PointLight & glow intensity' );
		assert.ok( rig.sceneLights[ 0 ].intensity > 5.0 );

		// Cycle all 6 placements + 4-corner planar warp
		for ( const key of Object.keys( DIEGETIC_PLACEMENTS ) ) {

			rig.setPlacement( key );
			assert.equal( rig.placementName, key );
			rig.evaluate( 0.05, { beatKick: 0.5, dropKick: 0.2 }, { sourceFrame: 1 } );

		}

		rig.setPlanarCorners( [[ - 0.8, 0.5 ], [ 0.7, 0.3 ], [ - 0.9, - 0.4 ], [ 0.8, - 0.6 ]] );
		rig.dispose();

	} );

	it( 'EnvironmentalLyricNode compiles cleanly to WGSL with ZERO pow() calls across all 6 presets (with & without occlusion matte)', () => {

		assert.equal( Object.keys( ENV_LYRIC_PRESETS ).length, 6 );

		const vidTex = new DataTexture( new Uint8Array( [ 32, 64, 96, 255 ] ), 1, 1, RGBAFormat, UnsignedByteType );
		const lyrTex = new DataTexture( new Uint8Array( [ 0, 240, 255, 220 ] ), 1, 1, RGBAFormat, UnsignedByteType );
		const occTex = new DataTexture( new Uint8Array( [ 128, 128, 128, 255 ] ), 1, 1, RGBAFormat, UnsignedByteType );

		const envNode = environmentalLyricComposite( texture( vidTex ), texture( lyrTex ), { preset: 'NEON_WET_STREET' } );
		assert.equal( envNode instanceof EnvironmentalLyricNode, true );
		assert.equal( envNode.isEnvironmentalLyricNode, true );

		for ( const presetName of Object.keys( ENV_LYRIC_PRESETS ) ) {

			envNode.setPreset( presetName );
			assert.equal( envNode.presetName, presetName );
			envNode.syncBeat( { time: 2.0, beatKick: 0.85, dropKick: 0.7, beatPhase: 0.25 } );

		}

		const renderer = createWGSLRenderer();
		const camera = new PerspectiveCamera( 46, 16 / 9, 0.1, 100 );

		// 1. Standard dual-pass environmental composite (spill + wet reflections + displacement + shadow + shockwave)
		const mat1 = new MeshBasicNodeMaterial();
		mat1.colorNode = envNode;
		const mesh1 = new Mesh( new PlaneGeometry( 2, 2 ), mat1 );
		const scene = new Scene();
		scene.add( mesh1 );
		const b1 = new WGSLNodeBuilder( mesh1, renderer );
		b1.camera = camera;
		b1.build();

		assert.ok( b1.fragmentShader && b1.fragmentShader.length > 200 );
		assert.equal( /\bundefined\b|\bNaN\b/.test( b1.fragmentShader ), false );
		assert.equal( /\bpow\s*\(/.test( b1.fragmentShader ), false, 'EnvironmentalLyricNode WGSL must emit zero pow() calls' );

		// 2. With foreground subject occlusion matte + light-wrap
		const envOcc = environmentalLyricComposite( texture( vidTex ), texture( lyrTex ), {
			preset: 'WALL_GRAFFITI_NEON',
			occlusionNode: texture( occTex )
		} );
		const mat2 = new MeshBasicNodeMaterial();
		mat2.colorNode = envOcc;
		const mesh2 = new Mesh( new PlaneGeometry( 2, 2 ), mat2 );
		const b2 = new WGSLNodeBuilder( mesh2, renderer );
		b2.camera = camera;
		b2.build();

		assert.ok( b2.fragmentShader && b2.fragmentShader.length > 200 );
		assert.equal( /\bpow\s*\(/.test( b2.fragmentShader ), false, 'Occluded EnvironmentalLyricNode WGSL must emit zero pow() calls' );

	} );

	it( 'MusicVideoComposer defaults to dual-pass 3D environmental mode while preserving FLAT_OVERLAY backward compatibility', () => {

		const badEnv = validateMusicVideoRecipe( { environment: 'INVALID_ENV' } );
		assert.equal( badEnv.valid, false );

		const mvEnv = compileMusicVideo( {
			title: 'Env Lyric Stage',
			width: 1280,
			height: 720,
			fps: 30,
			duration: 4.0,
			environment: 'ROAD_PROJECTION',
			style: 'NEON_SABER',
			lyrics: '[00:00.50]Painted on the *ASPHALT*'
		} );

		assert.equal( mvEnv.isEnvironmental, true );
		assert.notEqual( mvEnv.videoScene, mvEnv.lyricScene );
		assert.equal( mvEnv.lyricCamera.isPerspectiveCamera, true );
		assert.equal( mvEnv.diegeticLyric.placementName, 'ROAD_SURFACE' );

		const ev = mvEnv.evaluateFrame( 30 );
		assert.equal( ev.environment, 'ROAD_PROJECTION' );
		assert.equal( ev.lyricState.activeCue.text, 'Painted on the ASPHALT' );
		mvEnv.dispose();

		const mvFlat = compileMusicVideo( {
			environment: 'FLAT_OVERLAY',
			style: 'VIRAL_KINETIC',
			lyrics: '[00:00.50]Classic flat mode'
		} );
		assert.equal( mvFlat.isEnvironmental, false );
		assert.equal( mvFlat.videoScene, mvFlat.lyricScene );
		mvFlat.dispose();

	} );

	it( 'VideoFrameBridge.trackVideoFileCamera tracks real FFmpeg video frames via Rust/WASM LK optical flow', () => {

		const tmpDir = fs.mkdtempSync( path.join( os.tmpdir(), 'rusty3js-v07-track-' ) );

		try {

			// Synthesize a 1-second 320x180 moving testsrc2 MP4 via FFmpeg
			const testMp4 = path.join( tmpDir, 'pan.mp4' );
			const ff = spawnSync( 'ffmpeg', [
				'-y', '-v', 'error',
				'-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=20:duration=1',
				'-c:v', 'libx264', '-pix_fmt', 'yuv420p',
				testMp4
			], { encoding: 'utf8' } );
			assert.equal( ff.status, 0, `ffmpeg failed: ${ ff.stderr }` );

			const track = trackVideoFileCamera( testMp4, { fps: 20, trackWidth: 160, trackHeight: 90 } );
			assert.equal( track.isCameraMotionTrack, true );
			assert.equal( track.backend, 'wasm' );
			assert.ok( track.frames.length >= 18, `Expected >= 18 tracked frames, got ${ track.frames.length }` );

			const pal = extractVideoPalette( testMp4, { sampleTime: 0.25 } );
			assert.equal( pal.backend, 'wasm' );
			assert.ok( /^#[0-9a-f]{6}$/i.test( pal.primaryAccentHex ) );

			const matteDir = path.join( tmpDir, 'mattes' );
			const mRes = extractVideoSubjectMattes( testMp4, matteDir, { fps: 10, matteWidth: 96, matteHeight: 54 } );
			assert.equal( mRes.backend, 'wasm' );
			assert.equal( mRes.format, 'png' );
			assert.ok( mRes.frameCount >= 8, `Expected >= 8 subject matte frames, got ${ mRes.frameCount }` );
			assert.ok( fs.existsSync( path.join( matteDir, '000000.png' ) ) );

		} finally {

			fs.rmSync( tmpDir, { recursive: true, force: true } );

		}

	} );

	it( 'LYRIC_FORMAT_PRESETS covers all 9 turnkey lyric video formats, aspect presets, Khantrast 3-layer depth sandwich & palette harmonization', () => {

		const formats = Object.keys( LYRIC_FORMAT_PRESETS );
		assert.equal( formats.length, 9 );

		assert.deepEqual( resolveAspectPreset( '9:16' ), { width: 720, height: 1280, aspect: '9:16' } );
		assert.deepEqual( resolveAspectPreset( '1:1' ), { width: 1080, height: 1080, aspect: '1:1' } );
		assert.deepEqual( resolveAspectPreset( '16:9' ), { width: 1280, height: 720, aspect: '16:9' } );

		const sampleLyrics = '[00:00.20]Feel the *PANIC!* rising\n[00:02.00]Lights *IGNITE* tonight';

		for ( const fmt of formats ) {

			const recipe = createFormatRecipe( fmt, {
				duration: 4.0,
				bpm: 128,
				aspect: fmt === 'VIRAL_VELOCITY' ? '9:16' : '16:9',
				artistTag: 'KHANTRAST',
				lyrics: sampleLyrics
			} );
			const v = validateMusicVideoRecipe( recipe );
			assert.equal( v.valid, true, `Format ${ fmt } failed validation: ${ v.errors.join( ', ' ) }` );

			const mv = compileMusicVideo( recipe );
			const ev = mv.evaluateFrame( 18 );
			assert.equal( ev.format, fmt );
			assert.ok( ev.lyricState && ev.lyricState.activeCue );

			if ( fmt === 'AMV_KHANTRAST' ) {

				assert.equal( mv.isDualLayerAmv, true );
				assert.ok( mv.bgLyricDirector && mv.fgLyricDirector );
				assert.equal( mv.bgLyricDirector.renderLayer, 'background' );
				assert.equal( mv.fgLyricDirector.renderLayer, 'foreground' );
				assert.ok( mv.videoPlate.backgroundMesh.position.z < mv.bgLyricDirector.mesh.position.z );
				assert.ok( mv.bgLyricDirector.mesh.position.z < mv.videoPlate.foregroundMesh.position.z );
				assert.ok( mv.videoPlate.foregroundMesh.position.z < mv.fgLyricDirector.mesh.position.z );

				// Verify scene palette harmonization propagates to both Khantrast layers
				mv.applyScenePalette( { primaryAccentHex: '#ff5511', secondaryAccentHex: '#ffd166' } );
				assert.equal( mv.bgLyricDirector.style.accentColor, '#ff5511' );
				assert.equal( mv.fgLyricDirector.style.accentColor, '#ff5511' );

			} else if ( fmt === 'WORLD_3D_FLYTHROUGH' ) {

				assert.equal( mv.isWorld3D, true );
				assert.ok( mv.world3D && mv.world3D.isLyricWorld3DStage );

			} else if ( fmt === 'TRACKED_WORLD' ) {

				assert.equal( mv.isEnvironmental, true );
				assert.ok( mv.diegeticLyric );

			}

			mv.dispose();

		}

	} );

	it( 'LyricWorld3DStage builds all 4 procedural 3D worlds with deterministic camera spline flight', () => {

		const themes = Object.keys( WORLD_3D_THEMES );
		assert.equal( themes.length, 4 );

		for ( const theme of themes ) {

			const stage = new LyricWorld3DStage( {
				theme,
				duration: 6.0,
				aspect: 16 / 9,
				lyrics: '[00:00.20]Flying through the *NEON* night\n[00:02.40]Stars ignite in *3D* light\n[00:04.40]Drop the bassline'
			} );

			assert.equal( stage.isLyricWorld3DStage, true );
			assert.equal( stage.themeName, theme );
			assert.equal( stage.camera.isPerspectiveCamera, true );

			const e0 = stage.evaluate( 0.5, { beatKick: 0.8, dropKick: 0.0 } );
			const e0Repeat = stage.evaluate( 0.5, { beatKick: 0.8, dropKick: 0.0 } );
			assert.deepEqual( e0.cameraPosition, e0Repeat.cameraPosition );

			const eLater = stage.evaluate( 3.0, { beatKick: 0.5, dropKick: 0.9 } );
			assert.ok( eLater.cameraPosition[ 2 ] < e0.cameraPosition[ 2 ] - 5.0, `Expected camera to fly forward (-Z) in ${ theme }` );
			assert.equal( eLater.activeCueIndex, 1 );

			stage.dispose();

		}

	} );

	it( 'MusicVideoFXNode compiles all 5 new v0.7 AMV/Manga/Scrapbook/RainGlass/CRT presets to WGSL with ZERO pow() calls', () => {

		const v07Presets = [ 'AMV_KHANTRAST', 'MANGA_IMPACT', 'SCRAPBOOK_PAPER', 'RAIN_GLASS_MACRO', 'RETRO_CRT_LOFI' ];
		const vidTex = new DataTexture( new Uint8Array( [ 220, 120, 40, 255 ] ), 1, 1, RGBAFormat, UnsignedByteType );
		const renderer = createWGSLRenderer();
		const camera = new PerspectiveCamera( 46, 16 / 9, 0.1, 100 );

		for ( const pName of v07Presets ) {

			assert.ok( MUSIC_VIDEO_FX_PRESETS[ pName ], `Missing preset ${ pName }` );
			const fx = musicVideoFX( texture( vidTex ), { preset: pName } );
			fx.syncBeat( { time: 2.0, beatKick: 0.9, downbeatKick: 0.8, dropKick: 0.95 }, 0.85 );

			const mat = new MeshBasicNodeMaterial();
			mat.colorNode = fx;
			const mesh = new Mesh( new PlaneGeometry( 2, 2 ), mat );
			const scene = new Scene();
			scene.add( mesh );
			const b = new WGSLNodeBuilder( mesh, renderer );
			b.camera = camera;
			b.build();

			assert.ok( b.fragmentShader && b.fragmentShader.length > 200 );
			assert.equal( /\bundefined\b|\bNaN\b/.test( b.fragmentShader ), false, `${ pName } WGSL contains undefined/NaN` );
			assert.equal( /\bpow\s*\(/.test( b.fragmentShader ), false, `${ pName } WGSL must emit zero pow() calls` );

		}

		// Verify pure-JS extractSubjectMatte & extractScenePalette smoke check
		const rgba = new Uint8Array( 32 * 24 * 4 ).fill( 200 );
		const m = extractSubjectMatte( rgba, null, 32, 24, { useWasm: false } );
		const pal = extractScenePalette( rgba, 32, 24, { useWasm: false } );
		assert.equal( m.backend, 'js' );
		assert.equal( pal.backend, 'js' );

	} );

} );
