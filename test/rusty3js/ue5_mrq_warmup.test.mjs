import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	Color,
	HalfFloatType,
	NoToneMapping,
	SRGBColorSpace,
	Scene,
	StandardNodeLibrary,
	WebGPUCoordinateSystem
} from 'three/webgpu';
import { context } from 'three/tsl';

import { CineCamera } from '../../examples/jsm/cine/CineCamera.js';
import { CinemaPipeline } from '../../examples/jsm/cine/CinemaPipeline.js';
import {
	validateShotManifest,
	resolveShotAtFrame,
	createShotManifestPlan
} from '../../examples/jsm/offline/ShotManifest.js';

function createMockWebGPURenderer() {

	let currentTarget = null;
	const clearColor = new Color( 0x000000 );
	let clearAlpha = 1;
	let renderCount = 0;

	return {
		isRenderer: true,
		get _renderCount() {

			return renderCount;

		},
		backend: {
			isWebGPUBackend: true,
			compatibilityMode: false,
			capabilities: {
				getUniformBufferLimit: () => 65536
			},
			utils: {
				getTextureSampleData: () => ( { primarySamples: 1 } )
			}
		},
		coordinateSystem: WebGPUCoordinateSystem,
		reversedDepthBuffer: false,
		logarithmicDepthBuffer: false,
		depth: true,
		samples: 1,
		currentSamples: 1,
		autoClear: true,
		dithering: false,
		toneMapping: NoToneMapping,
		toneMappingExposure: 1.0,
		outputColorSpace: SRGBColorSpace,
		lighting: { enabled: false },
		shadowMap: { enabled: false },
		xr: { enabled: false },
		contextNode: context(),
		library: new StandardNodeLibrary(),
		debug: { diagnostics: { keywords: false } },
		getOutputBufferType: () => HalfFloatType,
		getRenderTarget: () => currentTarget,
		setRenderTarget: ( target ) => {

			currentTarget = target;

		},
		getClearColor: ( target ) => target.copy( clearColor ),
		setClearColor: ( c, a ) => {

			clearColor.set( c );
			if ( a !== undefined ) clearAlpha = a;

		},
		getClearAlpha: () => clearAlpha,
		getDrawingBufferSize: ( target ) => target.set( 1280, 720 ),
		getPixelRatio: () => 1,
		getMRT: () => null,
		hasFeature: () => true,
		clear: () => {},
		render: () => {

			renderCount ++;

		}
	};

}

describe( 'UE5 Movie Render Queue Auto Warm-Up Frames', () => {

	it( 'ShotManifest validates global and per-shot warmUpFrames with inheritance and chunk propagation', () => {

		const manifest = {
			name: 'mrq_warmup_demo',
			width: 1920,
			height: 1080,
			fps: 24,
			warmUpFrames: 12,
			shots: [
				{ id: 'shot_01_inherit', durationFrames: 60 },
				{ id: 'shot_02_cloth', durationFrames: 50, warmUpFrames: 24 },
				{ id: 'shot_03_instant', durationFrames: 30, warmUpFrames: 0 }
			]
		};

		const result = validateShotManifest( manifest );
		assert.strictEqual( result.valid, true );
		assert.strictEqual( result.errors.length, 0 );
		assert.strictEqual( result.normalized.warmUpFrames, 12 );
		assert.strictEqual( result.normalized.shots[ 0 ].warmUpFrames, 12 );
		assert.strictEqual( result.normalized.shots[ 1 ].warmUpFrames, 24 );
		assert.strictEqual( result.normalized.shots[ 2 ].warmUpFrames, 0 );

		// resolveShotAtFrame only reports warmUpFrames on exact shot cut (localFrame === 0)
		const cut0 = resolveShotAtFrame( result.normalized, 0 );
		assert.strictEqual( cut0.isShotCut, true );
		assert.strictEqual( cut0.warmUpFrames, 12 );

		const mid0 = resolveShotAtFrame( result.normalized, 1 );
		assert.strictEqual( mid0.isShotCut, false );
		assert.strictEqual( mid0.warmUpFrames, 0 );

		const cut1 = resolveShotAtFrame( result.normalized, 60 );
		assert.strictEqual( cut1.isShotCut, true );
		assert.strictEqual( cut1.warmUpFrames, 24 );

		const cut2 = resolveShotAtFrame( result.normalized, 110 );
		assert.strictEqual( cut2.isShotCut, true );
		assert.strictEqual( cut2.warmUpFrames, 0 );

		// createShotManifestPlan only attaches warmUpFrames to the FIRST chunk of each shot
		const chunks = createShotManifestPlan( result.normalized, { maxChunkFrames: 30 } );
		assert.strictEqual( chunks.length, 5 );
		assert.strictEqual( chunks[ 0 ].shotId, 'shot_01_inherit' );
		assert.strictEqual( chunks[ 0 ].warmUpFrames, 12 );
		assert.strictEqual( chunks[ 1 ].shotId, 'shot_01_inherit' );
		assert.strictEqual( chunks[ 1 ].warmUpFrames, 0 );
		assert.strictEqual( chunks[ 2 ].shotId, 'shot_02_cloth' );
		assert.strictEqual( chunks[ 2 ].warmUpFrames, 24 );
		assert.strictEqual( chunks[ 3 ].shotId, 'shot_02_cloth' );
		assert.strictEqual( chunks[ 3 ].warmUpFrames, 0 );
		assert.strictEqual( chunks[ 4 ].shotId, 'shot_03_instant' );
		assert.strictEqual( chunks[ 4 ].warmUpFrames, 0 );

	} );

	it( 'ShotManifest rejects invalid warmUpFrames and warns on excessively large values', () => {

		const badGlobal = validateShotManifest( {
			name: 'bad_global',
			width: 1280,
			height: 720,
			fps: 24,
			warmUpFrames: - 3,
			shots: [ { id: 's1', durationFrames: 24 } ]
		} );
		assert.strictEqual( badGlobal.valid, false );
		assert.ok( badGlobal.errors.some( ( e ) => e.includes( 'warmUpFrames' ) ) );

		const badShot = validateShotManifest( {
			name: 'bad_shot',
			width: 1280,
			height: 720,
			fps: 24,
			shots: [ { id: 's1', durationFrames: 24, warmUpFrames: 4.5 } ]
		} );
		assert.strictEqual( badShot.valid, false );
		assert.ok( badShot.errors.some( ( e ) => e.includes( 'warmUpFrames' ) ) );

		const hugeWarmUp = validateShotManifest( {
			name: 'huge_warmup',
			width: 1280,
			height: 720,
			fps: 24,
			warmUpFrames: 500,
			shots: [ { id: 's1', durationFrames: 24 } ]
		} );
		assert.strictEqual( hugeWarmUp.valid, true );
		assert.ok( hugeWarmUp.warnings.some( ( w ) => w.includes( 'warmUpFrames' ) ) );

	} );

	it( 'CinemaPipeline runs auto warm-up frames after notifyCameraCut() before rendering frame 0', () => {

		const renderer = createMockWebGPURenderer();
		const scene = new Scene();
		const camera = new CineCamera();

		let simSteps = 0;
		const tickLog = [];
		const sceneLog = [];

		const pipeline = new CinemaPipeline( renderer, scene, camera, {
			fps: 24,
			warmUpFrames: 6,
			onWarmUpTick: ( idx, total, dt ) => {

				simSteps ++;
				tickLog.push( { idx, total, dt } );

			}
		} );

		// Stub renderPipeline.render() so we count warm-up + real render passes cleanly in headless Node
		let passCalls = 0;
		pipeline.renderPipeline = {
			render: () => {

				passCalls ++;

			},
			dispose: () => {}
		};

		// Arm a shot cut -> next renderFrame( 60 ) executes 6 warm-up ticks, then captures frame 60
		pipeline.notifyCameraCut();

		const stats = pipeline.renderFrame( 60, ( t, f, sample ) => {

			sceneLog.push( { t, f, isWarmUp: Boolean( sample && sample.isWarmUp ) } );

		} );

		assert.strictEqual( simSteps, 6 );
		assert.strictEqual( tickLog.length, 6 );
		assert.strictEqual( tickLog[ 0 ].idx, 0 );
		assert.strictEqual( tickLog[ 5 ].idx, 5 );
		assert.ok( Math.abs( tickLog[ 0 ].dt - 1 / 24 ) < 1e-6 );

		assert.strictEqual( sceneLog.length, 7 );
		assert.strictEqual( sceneLog.filter( ( e ) => e.isWarmUp ).length, 6 );
		assert.strictEqual( sceneLog[ 6 ].isWarmUp, false );
		assert.strictEqual( sceneLog[ 6 ].f, 60 );
		assert.strictEqual( passCalls, 7 ); // 6 warm-up passes + 1 captured pass
		assert.strictEqual( stats.warmUpFramesExecuted, 6 );

		// Subsequent frame (no cut) executes ZERO warm-up frames
		const statsNext = pipeline.renderFrame( 61, ( t, f, sample ) => {

			sceneLog.push( { t, f, isWarmUp: Boolean( sample && sample.isWarmUp ) } );

		} );
		assert.strictEqual( simSteps, 6 );
		assert.strictEqual( passCalls, 8 );
		assert.strictEqual( statsNext.warmUpFramesExecuted, undefined );

		pipeline.dispose();

	} );

	it( 'warmUpShotCut supports preroll mode, per-cut overrides, and CPU-only settling (renderPass: false)', () => {

		const renderer = createMockWebGPURenderer();
		const scene = new Scene();
		const camera = new CineCamera();

		const pipeline = new CinemaPipeline( renderer, scene, camera, {
			fps: 30,
			warmUpFrames: 4,
			warmUpMode: 'preroll',
			warmUpRenderPass: false
		} );

		let passCalls = 0;
		pipeline.renderPipeline = {
			render: () => {

				passCalls ++;

			},
			dispose: () => {}
		};

		const framesVisited = [];
		pipeline.notifyCameraCut( { warmUpFrames: 3 } );
		const stats = pipeline.renderFrame( 100, ( t, f, sample ) => {

			framesVisited.push( { f, isWarmUp: Boolean( sample && sample.isWarmUp ) } );

		} );

		assert.strictEqual( stats.warmUpFramesExecuted, 3 );
		assert.strictEqual( passCalls, 1 ); // Only the real frame rendered (CPU-only warm-up)
		assert.deepStrictEqual( framesVisited, [
			{ f: 97, isWarmUp: true },
			{ f: 98, isWarmUp: true },
			{ f: 99, isWarmUp: true },
			{ f: 100, isWarmUp: false }
		] );

		// Direct warmUpShotCut call works independently too
		const direct = pipeline.warmUpShotCut( 5, null, { renderPass: false } );
		assert.strictEqual( direct.warmUpFramesExecuted, 5 );
		assert.strictEqual( direct.warmUpRenderPasses, 0 );

		pipeline.dispose();

	} );

} );
