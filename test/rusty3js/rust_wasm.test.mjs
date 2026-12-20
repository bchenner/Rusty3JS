import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	KERNEL_NAMES,
	initRustyWasm,
	isRustyWasmReady,
	setRustyWasmEnabled,
	getRustyWasmInfo
} from '../../examples/jsm/wasm/RustyWasmCore.js';

import {
	computeMSE,
	computeMAE,
	computeSSIM,
	computeDiffHeatmapRGBA,
	detectBlankOrCorruptFrame
} from '../../examples/jsm/offline/FrameQualityMetrics.js';

import { analyzeColorScopes } from '../../examples/jsm/cine/ColorGradingScopes.js';
import { evaluateLightingQuality } from '../../examples/jsm/cine/LightingMetrics.js';
import { analyzePCMToEnvelope } from '../../examples/jsm/fx/AudioReactiveDriver.js';
import { generateSynthTrack, encodeWavBuffer } from '../../examples/jsm/offline/AudioTrackMuxer.js';
import { poissonDiskSample } from '../../examples/jsm/scene/ProceduralScatter.js';
import { buildTerrain } from '../../examples/jsm/scene/TerrainGenerator.js';
import { subdivideMesh, smoothMesh, displaceMesh } from '../../examples/jsm/scene/GeometryModifiers.js';
import { PhysicsWorld, ClothBody, RigidBody } from '../../examples/jsm/fx/PhysicsWorld.js';
import { IrradianceProbeVolume } from '../../examples/jsm/cine/IrradianceProbeVolume.js';
import { buildSDFPreset } from '../../examples/jsm/scene/SDFSculptor.js';
import {
	bakeMeshMaps,
	bakeHighToLowNormalMap,
	generateSeamlessPBRTextureSet
} from '../../examples/jsm/scene/MeshTextureBaker.js';
import { analyzeBeatGrid } from '../../examples/jsm/fx/BeatGridAnalyzer.js';
import { Box3, BoxGeometry, DirectionalLight, Mesh, MeshStandardMaterial, Scene, SphereGeometry, Vector3 } from 'three';

function makeTestFrame( width, height, seedOffset = 0 ) {

	const buf = new Uint8Array( width * height * 4 );

	for ( let y = 0; y < height; y ++ ) {

		for ( let x = 0; x < width; x ++ ) {

			const p = y * width + x;
			const o = p * 4;
			// Rich luminance + warm skin-tone + cool shadow distribution
			buf[ o ] = ( ( x * 3 + y * 5 + seedOffset * 17 ) & 255 );
			buf[ o + 1 ] = ( ( x * 2 + y * 7 + seedOffset * 11 + 40 ) & 255 );
			buf[ o + 2 ] = ( ( x * 5 + y * 3 + seedOffset * 7 + 80 ) & 255 );
			buf[ o + 3 ] = 255;

		}

	}

	return buf;

}

describe( 'Rusty3JS Rust/WebAssembly Core Acceleration (rusty3js/wasm)', () => {

	it( 'loads rusty3js_core.wasm automatically in Node.js and reports all 26 kernels', async () => {

		const ok = await initRustyWasm();
		assert.equal( ok, true );
		assert.equal( isRustyWasmReady(), true );

		const info = getRustyWasmInfo();
		assert.equal( info.ready, true );
		assert.equal( info.enabled, true );
		assert.equal( info.version, 600 );
		assert.ok( info.memoryBytes > 0 );
		assert.equal( info.kernels.length, 26 );
		assert.deepEqual( info.kernels, KERNEL_NAMES );

	} );

	it( 'toggles cleanly between Rust/WASM and pure-JS fallback via setRustyWasmEnabled', () => {

		setRustyWasmEnabled( false );
		assert.equal( isRustyWasmReady(), false );
		assert.equal( getRustyWasmInfo().enabled, false );

		setRustyWasmEnabled( true );
		assert.equal( isRustyWasmReady(), true );
		assert.equal( getRustyWasmInfo().enabled, true );

	} );

	it( 'matches pure-JS FrameQualityMetrics (MSE, MAE, SSIM, Heatmap, BlankDetect) within numerical tolerance', () => {

		const W = 160;
		const H = 120;
		const a = makeTestFrame( W, H, 0 );
		const b = makeTestFrame( W, H, 1 );

		setRustyWasmEnabled( false );
		const mseJS = computeMSE( a, b );
		const mseAlphaJS = computeMSE( a, b, { includeAlpha: true } );
		const maeJS = computeMAE( a, b, { threshold: 5 } );
		const ssimJS = computeSSIM( a, b, W, H, { windowSize: 8, stride: 4 } );
		const ssimIdentJS = computeSSIM( a, a, W, H );
		const heatJS = computeDiffHeatmapRGBA( a, b, W, H, { gain: 6.0 } );
		const blankJS = detectBlankOrCorruptFrame( a, W, H );

		setRustyWasmEnabled( true );
		const mseW = computeMSE( a, b );
		const mseAlphaW = computeMSE( a, b, { includeAlpha: true } );
		const maeW = computeMAE( a, b, { threshold: 5 } );
		const ssimW = computeSSIM( a, b, W, H, { windowSize: 8, stride: 4 } );
		const ssimIdentW = computeSSIM( a, a, W, H );
		const heatW = computeDiffHeatmapRGBA( a, b, W, H, { gain: 6.0 } );
		const blankW = detectBlankOrCorruptFrame( a, W, H );

		assert.ok( Math.abs( mseJS - mseW ) < 1e-10 );
		assert.ok( Math.abs( mseAlphaJS - mseAlphaW ) < 1e-10 );
		assert.ok( Math.abs( maeJS.mae - maeW.mae ) < 1e-10 );
		assert.equal( maeJS.maxAbsDiff, maeW.maxAbsDiff );
		assert.equal( maeJS.changedPixels, maeW.changedPixels );
		assert.ok( Math.abs( ssimJS.ssim - ssimW.ssim ) < 1e-5 );
		assert.ok( Math.abs( ssimJS.minBlockSSIM - ssimW.minBlockSSIM ) < 1e-5 );
		assert.equal( ssimJS.blocksEvaluated, ssimW.blocksEvaluated );
		assert.equal( ssimIdentW.ssim, 1.0 );
		assert.equal( ssimIdentJS.blocksEvaluated, ssimIdentW.blocksEvaluated );

		assert.equal( heatJS.length, heatW.length );

		for ( let i = 0; i < heatJS.length; i ++ ) {

			assert.equal( heatJS[ i ], heatW[ i ], `Heatmap mismatch at byte ${ i }` );

		}

		assert.ok( Math.abs( blankJS.meanLuma - blankW.meanLuma ) < 1e-10 );
		assert.ok( Math.abs( blankJS.stdLuma - blankW.stdLuma ) < 1e-10 );
		assert.equal( blankJS.ok, blankW.ok );

	} );

	it( 'matches pure-JS analyzeColorScopes across both fused (stride=1) and small-width unfused paths', () => {

		const W = 192;
		const H = 108;
		const frame = makeTestFrame( W, H, 2 );

		for ( const stride of [ 1, 2 ] ) {

			setRustyWasmEnabled( false );
			const jsRes = analyzeColorScopes( frame, W, H, { stride } );

			setRustyWasmEnabled( true );
			const wRes = analyzeColorScopes( frame, W, H, { stride } );

			assert.equal( wRes.histogram.sampleCount, jsRes.histogram.sampleCount );
			assert.ok( Math.abs( wRes.summary.clippedHighFraction - jsRes.summary.clippedHighFraction ) < 1e-10 );
			assert.ok( Math.abs( wRes.summary.crushedLowFraction - jsRes.summary.crushedLowFraction ) < 1e-10 );
			assert.ok( Math.abs( wRes.summary.dynamicRangeStops - jsRes.summary.dynamicRangeStops ) < 1e-4 );
			assert.ok( Math.abs( wRes.summary.meanSaturation - jsRes.summary.meanSaturation ) < 1e-6 );
			assert.ok( Math.abs( wRes.summary.maxSaturation - jsRes.summary.maxSaturation ) < 1e-6 );
			assert.ok( Math.abs( wRes.summary.skinToneLineAlignment - jsRes.summary.skinToneLineAlignment ) < 1e-6 );
			assert.equal( wRes.vectorscope.warmChromaCount, jsRes.vectorscope.warmChromaCount );

		}

	} );

	it( 'matches pure-JS evaluateLightingQuality (O(N) Quickselect quantiles + hemisphere normals)', () => {

		const W = 160;
		const H = 90;
		const frame = makeTestFrame( W, H, 3 );
		const normals = makeTestFrame( W, H, 7 );
		const mask = new Uint8Array( W * H );

		for ( let i = 0; i < mask.length; i ++ ) {

			mask[ i ] = ( i % 3 === 0 ) ? 1 : 0;

		}

		const opts = {
			stride: 1,
			subjectMask: mask,
			normalRGBA: normals,
			keyDirection: [ 0.6, 0.7, 0.35 ],
			target: 'CINEMA_DRAMATIC'
		};

		setRustyWasmEnabled( false );
		const jsRes = evaluateLightingQuality( frame, W, H, opts );

		setRustyWasmEnabled( true );
		const wRes = evaluateLightingQuality( frame, W, H, opts );

		assert.equal( wRes.grade, jsRes.grade );
		assert.ok( Math.abs( wRes.score - jsRes.score ) < 1e-4 );
		assert.ok( Math.abs( wRes.keyToFillRatio - jsRes.keyToFillRatio ) < 1e-4 );
		assert.ok( Math.abs( wRes.subjectSeparationStops - jsRes.subjectSeparationStops ) < 1e-4 );
		assert.ok( Math.abs( wRes.shadowFloorLuma - jsRes.shadowFloorLuma ) < 1e-5 );
		assert.ok( Math.abs( wRes.highlightP99Luma - jsRes.highlightP99Luma ) < 1e-5 );
		assert.ok( Math.abs( wRes.warmCoolContrast - jsRes.warmCoolContrast ) < 1e-5 );

	} );

	it( 'matches pure-JS AudioReactiveDriver FFT envelope and AudioTrackMuxer synth + PCM16 encoding', () => {

		const sr = 22050;
		const pcm = new Float32Array( sr * 2 );

		for ( let i = 0; i < pcm.length; i ++ ) {

			pcm[ i ] = Math.sin( i * 0.04 ) * 0.45 + Math.sin( i * 0.31 ) * 0.3;

		}

		setRustyWasmEnabled( false );
		const envJS = analyzePCMToEnvelope( pcm, sr, { hopFps: 30, fftSize: 512 } );
		setRustyWasmEnabled( true );
		const envW = analyzePCMToEnvelope( pcm, sr, { hopFps: 30, fftSize: 512 } );

		assert.equal( envW.frameCount, envJS.frameCount );

		for ( let i = 0; i < envJS.frameCount; i ++ ) {

			assert.ok( Math.abs( envW.frames.rms[ i ] - envJS.frames.rms[ i ] ) < 1e-5 );
			assert.ok( Math.abs( envW.frames.bass[ i ] - envJS.frames.bass[ i ] ) < 1e-5 );
			assert.ok( Math.abs( envW.frames.mid[ i ] - envJS.frames.mid[ i ] ) < 1e-5 );
			assert.ok( Math.abs( envW.frames.treble[ i ] - envJS.frames.treble[ i ] ) < 1e-5 );
			assert.ok( Math.abs( envW.frames.onset[ i ] - envJS.frames.onset[ i ] ) < 1e-5 );

		}

		for ( const style of [ 'CINEMA_PULSE', 'EXPLAINER_BEAT', 'AMBIENT_PAD' ] ) {

			setRustyWasmEnabled( false );
			const synthJS = generateSynthTrack( { duration: 1.5, sampleRate: 22050, style, seed: 77 } );
			setRustyWasmEnabled( true );
			const synthW = generateSynthTrack( { duration: 1.5, sampleRate: 22050, style, seed: 77 } );

			assert.equal( synthW.left.length, synthJS.left.length );
			let maxSampleDiff = 0;

			for ( let i = 0; i < synthJS.left.length; i += 7 ) {

				maxSampleDiff = Math.max(
					maxSampleDiff,
					Math.abs( synthW.left[ i ] - synthJS.left[ i ] ),
					Math.abs( synthW.right[ i ] - synthJS.right[ i ] )
				);

			}

			assert.ok( maxSampleDiff < 1e-4, `${ style } max sample diff ${ maxSampleDiff } exceeded 1e-4` );

		}

		// Bit-exact WAV PCM16 stereo encoding check
		setRustyWasmEnabled( false );
		const wavJS = encodeWavBuffer( [ pcm, pcm ], sr, 16 );
		setRustyWasmEnabled( true );
		const wavW = encodeWavBuffer( [ pcm, pcm ], sr, 16 );

		assert.equal( wavW.length, wavJS.length );

		for ( let i = 0; i < wavJS.length; i ++ ) {

			assert.equal( wavW[ i ], wavJS[ i ], `WAV PCM16 mismatch at byte ${ i }` );

		}

	} );

	it( 'matches pure-JS PoissonDisk sampling and TerrainGenerator heightfields, normals, and biome colors', () => {

		setRustyWasmEnabled( false );
		const ptsJS = poissonDiskSample( {
			bounds: { minX: - 20, maxX: 20, minZ: - 20, maxZ: 20 },
			minDistance: 2.0,
			maxPoints: 250,
			seed: 42
		} );

		setRustyWasmEnabled( true );
		const ptsW = poissonDiskSample( {
			bounds: { minX: - 20, maxX: 20, minZ: - 20, maxZ: 20 },
			minDistance: 2.0,
			maxPoints: 250,
			seed: 42
		} );

		assert.equal( ptsW.length, ptsJS.length );

		for ( let i = 0; i < ptsJS.length; i ++ ) {

			assert.ok( Math.abs( ptsW[ i ].x - ptsJS[ i ].x ) < 1e-9 );
			assert.ok( Math.abs( ptsW[ i ].y - ptsJS[ i ].y ) < 1e-9 );

		}

		for ( const preset of [ 'ALPINE_RIDGE', 'COASTAL_ISLAND', 'CANYON_MESA', 'STUDIO_PLINTH' ] ) {

			setRustyWasmEnabled( false );
			const tJS = buildTerrain( { preset, segmentsX: 32, segmentsZ: 32, seed: 123 } );
			setRustyWasmEnabled( true );
			const tW = buildTerrain( { preset, segmentsX: 32, segmentsZ: 32, seed: 123 } );

			const hJS = tJS.heightField.heights;
			const hW = tW.heightField.heights;
			const nJS = tJS.geometry.getAttribute( 'normal' ).array;
			const nW = tW.geometry.getAttribute( 'normal' ).array;
			const cJS = tJS.geometry.getAttribute( 'color' ).array;
			const cW = tW.geometry.getAttribute( 'color' ).array;

			assert.equal( hW.length, hJS.length );

			for ( let i = 0; i < hJS.length; i ++ ) {

				assert.ok( Math.abs( hW[ i ] - hJS[ i ] ) < 1e-5, `${ preset } height mismatch at ${ i }` );

			}

			for ( let i = 0; i < nJS.length; i ++ ) {

				assert.ok( Math.abs( nW[ i ] - nJS[ i ] ) < 1e-4, `${ preset } normal mismatch at ${ i }` );

			}

			for ( let i = 0; i < cJS.length; i ++ ) {

				assert.ok( Math.abs( cW[ i ] - cJS[ i ] ) < 1e-4, `${ preset } color mismatch at ${ i }` );

			}

		}

	} );

	it( 'matches pure-JS Blender GeometryModifiers (Loop subdivide, Taubin smooth, fBm displace)', () => {

		const base = new BoxGeometry( 1.2, 1.0, 0.8 );

		setRustyWasmEnabled( false );
		const subJS = subdivideMesh( base, { levels: 2, scheme: 'loop' } );
		const smJS = smoothMesh( subJS, { iterations: 4, lambda: 0.5, mu: - 0.53 } );
		const dispJS = displaceMesh( smJS, { strength: 0.08, frequency: 2.2, octaves: 3, seed: 19 } );

		setRustyWasmEnabled( true );
		const subW = subdivideMesh( base, { levels: 2, scheme: 'loop' } );
		const smW = smoothMesh( subW, { iterations: 4, lambda: 0.5, mu: - 0.53 } );
		const dispW = displaceMesh( smW, { strength: 0.08, frequency: 2.2, octaves: 3, seed: 19 } );

		const pJS = dispJS.getAttribute( 'position' ).array;
		const pW = dispW.getAttribute( 'position' ).array;
		assert.equal( pW.length, pJS.length );

		let maxDiff = 0;

		for ( let i = 0; i < pJS.length; i ++ ) {

			maxDiff = Math.max( maxDiff, Math.abs( pW[ i ] - pJS[ i ] ) );

		}

		assert.ok( maxDiff < 1e-5, `GeometryModifiers WASM vs JS diff ${ maxDiff } exceeded 1e-5` );

		base.dispose();
		subJS.dispose();
		smJS.dispose();
		dispJS.dispose();
		subW.dispose();
		smW.dispose();
		dispW.dispose();

	} );

	it( 'matches pure-JS XPBD PhysicsWorld cloth and rigid-body stepping', () => {

		const runSim = ( useWasm ) => {

			setRustyWasmEnabled( useWasm );
			const world = new PhysicsWorld( { groundY: 0, fixedDt: 1 / 60, substeps: 4 } );
			world.addSphereCollider( [ 0, 1.0, 0 ], 0.5 );
			const cloth = world.addCloth( new ClothBody( { width: 1.5, height: 1.5, segmentsX: 6, segmentsY: 6, position: [ 0, 2.0, 0 ] } ) );
			cloth.pinEdge( 'top' );
			const rbMesh = new Mesh( new BoxGeometry( 0.6, 0.6, 0.6 ), new MeshStandardMaterial() );
			rbMesh.position.set( 1.2, 2.2, 0 );
			const rb = world.addRigidBody( new RigidBody( rbMesh, { shape: 'sphere', radius: 0.3, velocity: [ - 0.4, 0, 0 ], restitution: 0.6 } ) );
			world.evaluate( 0.5 );
			const out = {
				clothPos: new Float32Array( cloth.positions ),
				rbPos: rb.position.clone()
			};
			world.dispose();
			return out;

		};

		const jsRes = runSim( false );
		const wRes = runSim( true );

		let maxClothDiff = 0;

		for ( let i = 0; i < jsRes.clothPos.length; i ++ ) {

			maxClothDiff = Math.max( maxClothDiff, Math.abs( wRes.clothPos[ i ] - jsRes.clothPos[ i ] ) );

		}

		assert.ok( maxClothDiff < 1e-3, `XPBD cloth WASM vs JS diff ${ maxClothDiff } exceeded 1e-3` );
		assert.ok( wRes.rbPos.distanceTo( jsRes.rbPos ) < 1e-3, 'XPBD rigid-body WASM vs JS diff exceeded 1e-3' );

	} );

	it( 'matches pure-JS IrradianceProbeVolume 2-bounce SH baking', () => {

		const scene = new Scene();
		const roomMat = new MeshStandardMaterial( { color: 0xcc3322 } );
		const floorMat = new MeshStandardMaterial( { color: 0xdddddd } );
		const wall = new Mesh( new BoxGeometry( 0.2, 4, 4 ), roomMat );
		wall.position.set( - 2, 2, 0 );
		const floor = new Mesh( new BoxGeometry( 4, 0.2, 4 ), floorMat );
		floor.position.set( 0, - 0.1, 0 );
		const sun = new DirectionalLight( 0xffffff, 3.0 );
		sun.position.set( 3, 5, 2 );
		scene.add( wall, floor, sun );

		const bounds = new Box3( new Vector3( - 1.8, 0.2, - 1.8 ), new Vector3( 1.8, 3.5, 1.8 ) );
		const volJS = new IrradianceProbeVolume( { bounds, resolution: [ 3, 3, 3 ] } );
		const volW = new IrradianceProbeVolume( { bounds, resolution: [ 3, 3, 3 ] } );

		setRustyWasmEnabled( false );
		const sJS = volJS.bakeFromScene( scene, { raysPerProbe: 32, bounces: 2 } );
		setRustyWasmEnabled( true );
		const sW = volW.bakeFromScene( scene, { raysPerProbe: 32, bounces: 2 } );

		assert.equal( sJS.backend, 'js' );
		assert.equal( sW.backend, 'wasm' );

		let maxShDiff = 0;

		for ( let i = 0; i < volJS.shData.length; i ++ ) {

			maxShDiff = Math.max( maxShDiff, Math.abs( volW.shData[ i ] - volJS.shData[ i ] ) );

		}

		assert.ok( maxShDiff < 1e-3, `IrradianceProbeVolume WASM vs JS maxShDiff ${ maxShDiff } exceeded 1e-3` );

		volJS.dispose();
		volW.dispose();
		wall.geometry.dispose();
		floor.geometry.dispose();
		roomMat.dispose();
		floorMat.dispose();

	} );

	it( 'matches pure-JS SDFSculptor Dual Surface Nets mesh extraction automatically via RustyWasmCore', () => {

		setRustyWasmEnabled( false );
		const jsBuilt = buildSDFPreset( 'SCIFI_HELMET', { resolution: [ 24, 24, 24 ], uvs: false } );
		setRustyWasmEnabled( true );
		const wasmBuilt = buildSDFPreset( 'SCIFI_HELMET', { resolution: [ 24, 24, 24 ], uvs: false } );

		assert.equal( jsBuilt.backend, 'js' );
		assert.equal( wasmBuilt.backend, 'wasm' );
		assert.equal( wasmBuilt.vertexCount, jsBuilt.vertexCount );
		assert.equal( wasmBuilt.triangleCount, jsBuilt.triangleCount );

		const jsPos = jsBuilt.geometry.getAttribute( 'position' ).array;
		const wPos = wasmBuilt.geometry.getAttribute( 'position' ).array;
		let maxDiff = 0;

		for ( let i = 0; i < jsPos.length; i ++ ) {

			maxDiff = Math.max( maxDiff, Math.abs( wPos[ i ] - jsPos[ i ] ) );

		}

		assert.ok( maxDiff < 1e-4, `SDFSculptor WASM vs JS maxPosDiff ${ maxDiff } exceeded 1e-4` );
		jsBuilt.geometry.dispose();
		wasmBuilt.geometry.dispose();

	} );

	it( 'matches pure-JS MeshTextureBaker BVH UV baking and seamless PBR synthesis via RustyWasmCore', () => {

		const lowGeo = new SphereGeometry( 1.0, 12, 8 );
		const hiGeo = new SphereGeometry( 1.0, 24, 16 );
		const hiPos = hiGeo.getAttribute( 'position' );

		for ( let i = 0; i < hiPos.count; i ++ ) {

			const x = hiPos.getX( i );
			const y = hiPos.getY( i );
			const z = hiPos.getZ( i );
			const bump = 1.0 + 0.05 * Math.sin( x * 7.0 ) * Math.cos( y * 7.0 );
			hiPos.setXYZ( i, x * bump, y * bump, z * bump );

		}

		hiGeo.computeVertexNormals();

		// 1. bakeMeshMaps (AO + Bent Normal + Thickness)
		setRustyWasmEnabled( false );
		const mapsJS = bakeMeshMaps( lowGeo, { size: 32, samples: 8, maxDistance: 1.5, dilation: 2, bakeThickness: true } );
		setRustyWasmEnabled( true );
		const mapsW = bakeMeshMaps( lowGeo, { size: 32, samples: 8, maxDistance: 1.5, dilation: 2, bakeThickness: true } );

		assert.equal( mapsJS.backend, 'js' );
		assert.equal( mapsW.backend, 'wasm' );
		assert.equal( mapsW.coveredTexels, mapsJS.coveredTexels );

		let aoMeanDiff = 0;

		for ( let i = 0; i < mapsJS.buffers.aoRGBA.length; i += 4 ) {

			aoMeanDiff += Math.abs( mapsW.buffers.aoRGBA[ i ] - mapsJS.buffers.aoRGBA[ i ] );

		}

		aoMeanDiff /= ( mapsJS.buffers.aoRGBA.length / 4 );
		assert.ok( aoMeanDiff < 4.0, `bakeMeshMaps AO WASM vs JS mean diff ${ aoMeanDiff } too large` );

		// 2. bakeHighToLowNormalMap
		setRustyWasmEnabled( false );
		const normJS = bakeHighToLowNormalMap( lowGeo, hiGeo, { size: 32, cageOffset: 0.12, maxRayDistance: 0.35, dilation: 2 } );
		setRustyWasmEnabled( true );
		const normW = bakeHighToLowNormalMap( lowGeo, hiGeo, { size: 32, cageOffset: 0.12, maxRayDistance: 0.35, dilation: 2 } );

		assert.equal( normJS.backend, 'js' );
		assert.equal( normW.backend, 'wasm' );
		assert.ok( normW.hitCount > 0 );
		assert.ok( Math.abs( normW.hitCount - normJS.hitCount ) <= 16 );

		// 3. generateSeamlessPBRTextureSet
		setRustyWasmEnabled( false );
		const texJS = generateSeamlessPBRTextureSet( 'BRICK_STONE', { size: 64, seed: 11 } );
		setRustyWasmEnabled( true );
		const texW = generateSeamlessPBRTextureSet( 'BRICK_STONE', { size: 64, seed: 11 } );

		assert.equal( texJS.backend, 'js' );
		assert.equal( texW.backend, 'wasm' );

		let maxAlbDiff = 0;

		for ( let i = 0; i < texJS.buffers.albedoRGBA.length; i ++ ) {

			maxAlbDiff = Math.max( maxAlbDiff, Math.abs( texW.buffers.albedoRGBA[ i ] - texJS.buffers.albedoRGBA[ i ] ) );

		}

		assert.ok( maxAlbDiff <= 2, `Seamless PBR albedo WASM vs JS maxDiff ${ maxAlbDiff } exceeded 2` );

		mapsJS.dispose();
		mapsW.dispose();
		normJS.dispose();
		normW.dispose();
		texJS.dispose();
		texW.dispose();
		lowGeo.dispose();
		hiGeo.dispose();

	} );

	it( 'matches pure JS numerically for v0.6.0 Music Beat-Grid Analyzer (analyzeBeatGrid)', () => {

		const sampleRate = 44100;
		const duration = 12.0;
		const bpmTarget = 124;
		const beatPeriod = 60 / bpmTarget;
		const numSamples = Math.floor( sampleRate * duration );
		const pcm = new Float32Array( numSamples );

		for ( let i = 0; i < numSamples; i ++ ) {

			const t = i / sampleRate;
			const local = t % beatPeriod;
			const beatNum = Math.floor( t / beatPeriod );
			const isDownbeat = ( beatNum % 4 ) === 0;
			const env = Math.exp( - local * 26.0 );
			const pitch = 52 + 88 * Math.exp( - local * 42.0 );
			const kick = ( isDownbeat ? 0.92 : 0.68 ) * env * Math.sin( 2 * Math.PI * pitch * local );
			const hihat = ( ( local > beatPeriod * 0.5 && local < beatPeriod * 0.5 + 0.025 ) ? 0.18 * Math.sin( i * 1.9 ) : 0 );
			pcm[ i ] = kick + hihat;

		}

		setRustyWasmEnabled( false );
		const gridJS = analyzeBeatGrid( pcm, sampleRate );

		setRustyWasmEnabled( true );
		const gridW = analyzeBeatGrid( pcm, sampleRate );

		assert.equal( gridJS.backend, 'js' );
		assert.equal( gridW.backend, 'wasm' );
		assert.ok( Math.abs( gridW.bpm - bpmTarget ) <= 1.5, `WASM BPM ${ gridW.bpm } too far from ${ bpmTarget }` );
		assert.ok( Math.abs( gridW.bpm - gridJS.bpm ) <= 0.25, `WASM (${ gridW.bpm }) vs JS (${ gridJS.bpm }) BPM drift` );
		assert.ok( Math.abs( gridW.beats.length - gridJS.beats.length ) <= 1, 'Beat count parity mismatch' );
		assert.ok( gridW.bars.length >= 4, 'Should detect bars cleanly' );

	} );

} );
