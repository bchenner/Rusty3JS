#!/usr/bin/env node
/**
 * Rusty3JS Reproducible GPU & Capture Benchmark Suite.
 *
 * Benchmarks on real headless Chrome WebGPU (strictly one GPU instance at a time):
 *   1. WebCodecs HW H.264 capture throughput at 720p (1280x720) and vertical 1080p (1080x1920)
 *   2. OfflineAccumulatorWebGPU MRQ sample scaling (1x, 4x, 8x, 16x, 32x) with DoF + motion blur + CinePostNode
 *   3. CinematicGI & VolumetricFogNode preset cost (RAW, PREVIEW, STUDIO, VOLUMETRIC)
 *
 * Usage:
 *   node examples/rusty3js_benchmark_suite.mjs [--out results.json] [--frames 90]
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { renderVideo } from './jsm/offline/HeadlessRunner.js';

const __dirname = path.dirname( fileURLToPath( import.meta.url ) );
const REPO_ROOT = path.resolve( __dirname, '..' );

const argv = process.argv.slice( 2 );

function getOpt( flag, fallback ) {

	for ( let i = 0; i < argv.length; i ++ ) {

		if ( argv[ i ] === flag && argv[ i + 1 ] ) return argv[ i + 1 ];
		if ( argv[ i ].startsWith( flag + '=' ) ) return argv[ i ].slice( flag.length + 1 );

	}

	return fallback;

}

const outJsonPath = getOpt( '--out', null );
const videoFrames = Math.max( 15, Number( getOpt( '--frames', '90' ) ) || 90 );

const BENCH_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>body { margin: 0; background: #000; overflow: hidden; }</style>
<script type="importmap">
{
  "imports": {
    "three": "/__rusty3js/src/Three.WebGPU.js",
    "three/webgpu": "/__rusty3js/src/Three.WebGPU.js",
    "three/tsl": "/__rusty3js/src/Three.TSL.js",
    "three/addons/": "/__rusty3js/examples/jsm/"
  }
}
</script>
</head>
<body>
<script type="module">
import * as THREE from 'three/webgpu';
import { pass } from 'three/tsl';
import { OfflineAccumulatorWebGPU } from 'three/addons/offline/OfflineAccumulatorWebGPU.js';
import { CineCamera } from 'three/addons/cine/CineCamera.js';
import { CinematicGI } from 'three/addons/lighting/CinematicGI.js';
import { cinePost } from 'three/addons/tsl/display/CinePostNode.js';
import { volumetricFog } from 'three/addons/tsl/display/VolumetricFogNode.js';

const params = new URLSearchParams( location.search );
const mode = params.get( 'mode' ) || 'mrq';
const width = Number( params.get( 'w' ) || 960 );
const height = Number( params.get( 'h' ) || 540 );
const temporalSamples = Number( params.get( 't' ) || 1 );
const spatialSamples = Number( params.get( 's' ) || 1 );
const giPreset = params.get( 'gi' ) || 'raw';
const fps = 30;

const renderer = new THREE.WebGPURenderer( { antialias: false } );
await renderer.init();
renderer.setPixelRatio( 1 );
renderer.setSize( width, height, false );
renderer.shadowMap.enabled = true;
renderer.toneMapping = THREE.AgXToneMapping;
renderer.toneMappingExposure = 1.1;
document.body.appendChild( renderer.domElement );

const scene = new THREE.Scene();
scene.background = new THREE.Color( 0x0b0e14 );

const camera = new CineCamera( {
	focalLength: 42,
	sensor: 'FULL_FRAME',
	fStop: 2.8,
	focusDistance: 6.2,
	aspect: width / height,
	near: 0.2,
	far: 50
} );
camera.position.set( 0, 2.2, 6.2 );
camera.lookAt( 0, 1.3, 0 );

// Studio room + animated hero sculpture + 12 instanced spheres
const floor = new THREE.Mesh(
	new THREE.PlaneGeometry( 12, 12 ),
	new THREE.MeshStandardMaterial( { color: 0x222630, roughness: 0.22, metalness: 0.15 } )
);
floor.rotation.x = - Math.PI / 2;
floor.receiveShadow = true;
scene.add( floor );

const wallMatL = new THREE.MeshStandardMaterial( { color: 0xd93830, roughness: 0.85 } );
const wallMatR = new THREE.MeshStandardMaterial( { color: 0x2870e0, roughness: 0.85 } );
const wallMatB = new THREE.MeshStandardMaterial( { color: 0xcfd4dc, roughness: 0.85 } );

const backWall = new THREE.Mesh( new THREE.PlaneGeometry( 12, 6 ), wallMatB );
backWall.position.set( 0, 3, - 3.6 );
backWall.receiveShadow = true;
scene.add( backWall );

const leftWall = new THREE.Mesh( new THREE.PlaneGeometry( 12, 6 ), wallMatL );
leftWall.position.set( - 4.2, 3, 0 );
leftWall.rotation.y = Math.PI / 2;
scene.add( leftWall );

const rightWall = new THREE.Mesh( new THREE.PlaneGeometry( 12, 6 ), wallMatR );
rightWall.position.set( 4.2, 3, 0 );
rightWall.rotation.y = - Math.PI / 2;
scene.add( rightWall );

const hero = new THREE.Mesh(
	new THREE.TorusKnotGeometry( 0.72, 0.23, 128, 24 ),
	new THREE.MeshStandardMaterial( { color: 0xeaecef, roughness: 0.35, metalness: 0.12 } )
);
hero.position.set( 0, 1.45, 0 );
hero.castShadow = true;
hero.receiveShadow = true;
scene.add( hero );

const orbiters = [];
const orbGeo = new THREE.SphereGeometry( 0.24, 24, 16 );
for ( let i = 0; i < 8; i ++ ) {

	const m = new THREE.Mesh(
		orbGeo,
		new THREE.MeshStandardMaterial( {
			color: i % 2 === 0 ? 0xffaa44 : 0x55ccff,
			roughness: 0.18,
			metalness: 0.75
		} )
	);
	m.castShadow = true;
	scene.add( m );
	orbiters.push( m );

}

const key = new THREE.DirectionalLight( 0xfff2de, 3.0 );
key.position.set( 3.2, 5.8, 4.0 );
key.castShadow = true;
key.shadow.mapSize.set( 1024, 1024 );
key.shadow.camera.left = - 5;
key.shadow.camera.right = 5;
key.shadow.camera.top = 5;
key.shadow.camera.bottom = - 5;
key.shadow.camera.near = 1;
key.shadow.camera.far = 20;
scene.add( key );
scene.add( new THREE.HemisphereLight( 0x9ec0ff, 0x1c1a18, 0.4 ) );

function updateScene( t ) {

	hero.rotation.y = t * 1.4;
	hero.rotation.x = Math.sin( t * 0.9 ) * 0.35;

	for ( let i = 0; i < orbiters.length; i ++ ) {

		const a = t * 2.2 + ( i / orbiters.length ) * Math.PI * 2;
		orbiters[ i ].position.set( Math.cos( a ) * 2.1, 1.2 + Math.sin( a * 1.5 ) * 0.55, Math.sin( a ) * 1.6 );

	}

}

let renderFrameSync;

if ( mode === 'gi' ) {

	let pipe = null;
	let gi = null;
	let fogNode = null;

	if ( giPreset === 'preview' || giPreset === 'studio' ) {

		gi = new CinematicGI( scene, camera, {
			preset: giPreset,
			enableVXGI: false,
			denoiseTemporal: false
		} );
		const { outputNode } = gi.buildOutputNode();
		pipe = new THREE.RenderPipeline( renderer );
		pipe.outputNode = outputNode;

	} else if ( giPreset === 'volumetric' ) {

		const sp = pass( scene, camera );
		fogNode = volumetricFog( sp.getTextureNode( 'output' ), sp.getTextureNode( 'depth' ), camera, {
			steps: 24,
			baseDensity: 0.03,
			heightFalloff: 0.2
		} );
		pipe = new THREE.RenderPipeline( renderer );
		pipe.outputNode = fogNode;

	}

	renderFrameSync = ( frame ) => {

		updateScene( frame / fps );
		if ( fogNode ) fogNode.syncCamera( camera );
		if ( pipe ) pipe.render();
		else renderer.render( scene, camera );

	};

} else {

	const accum = new OfflineAccumulatorWebGPU( renderer, {
		fps,
		temporalSamples,
		spatialSamples,
		apertureBlades: 7,
		postNode: ( temporalSamples * spatialSamples > 1 )
			? ( hdr ) => cinePost( hdr, { saturation: 1.05, vignetteIntensity: 0.25, grainIntensity: 0.01 } )
			: null
	} );

	renderFrameSync = ( frame ) => {

		if ( temporalSamples === 1 && spatialSamples === 1 ) {

			updateScene( frame / fps );
			renderer.render( scene, camera );

		} else {

			accum.renderFrameSync( {
				scene,
				camera,
				frameIndex: frame,
				updateScene: ( t ) => updateScene( t ),
				outputTarget: null
			} );

		}

	};

}

// Warmup shader pipelines before timing
renderFrameSync( 0 );
await renderer.backend.device?.queue?.onSubmittedWorkDone?.();

window.__rusty3js = {
	width,
	height,
	fps,
	canvas: renderer.domElement,
	renderFrameSync
};
</script>
</body>
</html>`;

function probeMp4( mp4Path ) {

	try {

		const out = execFileSync( 'ffprobe', [
			'-v', 'error',
			'-select_streams', 'v:0',
			'-show_entries', 'stream=width,height,pix_fmt,r_frame_rate,nb_frames,color_range,color_space',
			'-show_entries', 'format=duration,size',
			'-of', 'json',
			mp4Path
		], { encoding: 'utf8' } );

		return JSON.parse( out );

	} catch {

		return null;

	}

}

async function runSuite() {

	const tmpDir = fs.mkdtempSync( path.join( os.tmpdir(), 'rusty3js-bench-' ) );
	const results = {
		timestamp: new Date().toISOString(),
		nodeVersion: process.version,
		platform: `${ os.platform() } ${ os.arch() }`,
		cpu: os.cpus()[ 0 ]?.model || 'unknown',
		capture: [],
		mrqScaling: [],
		giPresets: []
	};

	try {

		fs.writeFileSync( path.join( tmpDir, 'bench.html' ), BENCH_HTML );

		console.log( '=== Rusty3JS Benchmark Suite ===' );
		console.log( `CPU: ${ results.cpu } | Node ${ results.nodeVersion }\n` );

		// 1. WebCodecs HW H.264 Capture Throughput
		const captureCases = [
			{ label: '720p WebGPU (1280x720, 1x)', w: 1280, h: 720, frames: videoFrames, bitrate: 18_000_000 },
			{ label: '1080p Vertical WebGPU (1080x1920, 1x)', w: 1080, h: 1920, frames: videoFrames, bitrate: 25_000_000 }
		];

		console.log( '--- 1. WebCodecs HW Capture Throughput ---' );

		for ( const c of captureCases ) {

			const outMp4 = path.join( tmpDir, `cap_${ c.w }x${ c.h }.mp4` );
			const r = await renderVideo( {
				rootDir: tmpDir,
				pagePath: `/bench.html?mode=mrq&w=${ c.w }&h=${ c.h }&t=1&s=1`,
				outputPath: outMp4,
				fromFrame: 0,
				toFrame: c.frames - 1,
				bitrate: c.bitrate,
				webgpu: true
			} );

			const probe = probeMp4( outMp4 );
			const entry = {
				label: c.label,
				width: c.w,
				height: c.h,
				frames: r.frames,
				steadyFps: Number( r.fps.toFixed( 1 ) ),
				totalFps: Number( r.fpsTotal.toFixed( 1 ) ),
				msPerFrame: Number( ( 1000 / r.fps ).toFixed( 2 ) ),
				totalWallSec: Number( ( r.totalWallMs / 1000 ).toFixed( 2 ) ),
				encoder: r.encoderMode || 'webcodecs-hw',
				sizeKB: Math.round( fs.statSync( outMp4 ).size / 1024 ),
				ffprobe: probe?.streams?.[ 0 ] || null
			};
			results.capture.push( entry );
			console.log( `  ${ entry.label }: ${ entry.steadyFps } fps steady (${ entry.msPerFrame } ms/frame), ${ entry.totalWallSec }s wall, ${ entry.sizeKB } KB` );

		}

		// 2. OfflineAccumulatorWebGPU MRQ Sample Scaling (960x540)
		const mrqCases = [
			{ label: '1x (raw)', t: 1, s: 1, frames: 30 },
			{ label: '4x (2t x 2s)', t: 2, s: 2, frames: 24 },
			{ label: '8x (2t x 4s)', t: 2, s: 4, frames: 20 },
			{ label: '16x (4t x 4s)', t: 4, s: 4, frames: 16 },
			{ label: '32x (4t x 8s)', t: 4, s: 8, frames: 12 }
		];

		console.log( '\n--- 2. OfflineAccumulatorWebGPU MRQ Sample Scaling (960x540) ---' );

		for ( const m of mrqCases ) {

			const outMp4 = path.join( tmpDir, `mrq_${ m.t }x${ m.s }.mp4` );
			const r = await renderVideo( {
				rootDir: tmpDir,
				pagePath: `/bench.html?mode=mrq&w=960&h=540&t=${ m.t }&s=${ m.s }`,
				outputPath: outMp4,
				fromFrame: 0,
				toFrame: m.frames - 1,
				bitrate: 16_000_000,
				webgpu: true
			} );

			const entry = {
				label: m.label,
				totalSamples: m.t * m.s,
				frames: r.frames,
				steadyFps: Number( r.fps.toFixed( 1 ) ),
				msPerFrame: Number( ( 1000 / r.fps ).toFixed( 2 ) ),
				msPerSample: Number( ( 1000 / r.fps / ( m.t * m.s ) ).toFixed( 2 ) )
			};
			results.mrqScaling.push( entry );
			console.log( `  ${ entry.label.padEnd( 16 ) }: ${ String( entry.steadyFps ).padStart( 5 ) } fps | ${ String( entry.msPerFrame ).padStart( 6 ) } ms/frame | ${ entry.msPerSample } ms/sample` );

		}

		// 3. CinematicGI & VolumetricFogNode Preset Scaling (960x540)
		const giCases = [
			{ label: 'RAW (direct PBR)', gi: 'raw', frames: 30 },
			{ label: 'VolumetricFog (24 steps)', gi: 'volumetric', frames: 24 },
			{ label: 'CinematicGI PREVIEW', gi: 'preview', frames: 24 },
			{ label: 'CinematicGI STUDIO (GTAO+SSGI+SSR+SVGF)', gi: 'studio', frames: 18 }
		];

		console.log( '\n--- 3. WebGPU GI & Volumetric Pipeline Scaling (960x540) ---' );

		for ( const g of giCases ) {

			const outMp4 = path.join( tmpDir, `gi_${ g.gi }.mp4` );
			const r = await renderVideo( {
				rootDir: tmpDir,
				pagePath: `/bench.html?mode=gi&w=960&h=540&gi=${ g.gi }`,
				outputPath: outMp4,
				fromFrame: 0,
				toFrame: g.frames - 1,
				bitrate: 16_000_000,
				webgpu: true
			} );

			const entry = {
				label: g.label,
				preset: g.gi,
				frames: r.frames,
				steadyFps: Number( r.fps.toFixed( 1 ) ),
				msPerFrame: Number( ( 1000 / r.fps ).toFixed( 2 ) )
			};
			results.giPresets.push( entry );
			console.log( `  ${ entry.label.padEnd( 42 ) }: ${ String( entry.steadyFps ).padStart( 5 ) } fps | ${ entry.msPerFrame } ms/frame` );

		}

		if ( outJsonPath ) {

			const absOut = path.resolve( outJsonPath );
			fs.mkdirSync( path.dirname( absOut ), { recursive: true } );
			fs.writeFileSync( absOut, JSON.stringify( results, null, 2 ) );
			console.log( `\nSaved benchmark JSON -> ${ absOut }` );

		}

	} finally {

		try {

			fs.rmSync( tmpDir, { recursive: true, force: true } );

		} catch { /* ignore cleanup lock */ }

	}

	return results;

}

const isDirectRun = process.argv[ 1 ] && path.resolve( process.argv[ 1 ] ) === path.resolve( fileURLToPath( import.meta.url ) );

if ( isDirectRun ) {

	runSuite().catch( ( err ) => {

		console.error( err.stack || err.message || err );
		process.exit( 1 );

	} );

}

export { runSuite, REPO_ROOT };
