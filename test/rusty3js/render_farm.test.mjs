import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
	HARDWARE_PROFILES,
	splitRangeIntoChunks,
	planManifestShards,
	estimateRenderBudget,
	mergeShardReports,
	formatRenderPlanTable
} from '../../examples/jsm/offline/RenderFarmScheduler.js';

const __dirname = path.dirname( fileURLToPath( import.meta.url ) );
const REPO_ROOT = path.resolve( __dirname, '..', '..' );
const SCHEDULER_SRC_PATH = path.join( REPO_ROOT, 'examples', 'jsm', 'offline', 'RenderFarmScheduler.js' );

function makeMixedSampleManifest() {

	return {
		name: 'Neon Rooftop Short',
		width: 1920,
		height: 1080,
		fps: 24,
		renderer: 'webgpu',
		quality: {
			temporalSamples: 1,
			spatialSamples: 1,
			shutterAngle: 180,
			bitrate: 28000000
		},
		shots: [
			{
				id: 'shot_01_preview_wide',
				durationFrames: 120,
				look: 'PIXAR_WARM',
				quality: {
					temporalSamples: 1,
					spatialSamples: 1
				}
			},
			{
				id: 'shot_02_hero_mrq16',
				durationFrames: 120,
				look: 'BLADE_RUNNER_NOIR',
				quality: {
					temporalSamples: 4,
					spatialSamples: 4,
					bitrate: 45000000
				}
			},
			{
				id: 'shot_03_dialogue_4x',
				durationFrames: 80,
				look: 'STUDIO_PRODUCT',
				quality: {
					temporalSamples: 2,
					spatialSamples: 2
				}
			}
		]
	};

}

function assertContiguousCoverage( chunks, expectedStart, expectedEnd ) {

	assert.ok( chunks.length > 0, 'Expected at least one chunk' );
	assert.equal( chunks[ 0 ].from, expectedStart, 'First chunk must start at expectedStart' );
	assert.equal( chunks[ chunks.length - 1 ].to, expectedEnd, 'Last chunk must end at expectedEnd' );

	let totalFrames = 0;

	for ( let i = 0; i < chunks.length; i ++ ) {

		const chunk = chunks[ i ];
		assert.equal( chunk.frameCount, chunk.to - chunk.from + 1, `Chunk ${ i } frameCount mismatch` );
		assert.ok( chunk.frameCount >= 1, `Chunk ${ i } must contain at least 1 frame` );
		totalFrames += chunk.frameCount;

		if ( i > 0 ) {

			assert.equal( chunk.from, chunks[ i - 1 ].to + 1, `Gap or overlap between chunk ${ i - 1 } and ${ i }` );

		}

	}

	assert.equal( totalFrames, expectedEnd - expectedStart + 1, 'Total frame count across chunks must match range' );

}

describe( 'Rusty3JS RenderFarmScheduler — Module & HARDWARE_PROFILES', () => {

	it( 'contains zero Node-only imports so it runs identically in browsers and Node', () => {

		const src = readFileSync( SCHEDULER_SRC_PATH, 'utf8' );
		assert.equal( /from\s+['"]node:/.test( src ), false, 'Must not import node:* builtins' );
		assert.equal( /\brequire\s*\(/.test( src ), false, 'Must not call CommonJS require()' );

	} );

	it( 'exposes deeply frozen HARDWARE_PROFILES with calibrated Rusty3JS baselines', () => {

		assert.equal( Object.isFrozen( HARDWARE_PROFILES ), true );
		assert.deepEqual(
			Object.keys( HARDWARE_PROFILES ).sort(),
			[ 'DESKTOP_MID_GPU', 'INTEL_UHD_LAPTOP', 'WORKSTATION_RTX' ]
		);

		const requiredKeys = [
			'id',
			'label',
			'base720pFps',
			'giStudioMultiplier',
			'mrqSampleSlopeMs',
			'webcodecsOverheadMs'
		];

		for ( const [ key, profile ] of Object.entries( HARDWARE_PROFILES ) ) {

			assert.equal( Object.isFrozen( profile ), true, `Profile ${ key } must be frozen` );
			assert.equal( profile.id, key );

			for ( const field of requiredKeys ) {

				assert.ok( field in profile, `Profile ${ key } missing field "${ field }"` );

			}

			assert.ok( profile.base720pFps > 0 );
			assert.ok( profile.giStudioMultiplier > 1 );
			assert.ok( profile.mrqSampleSlopeMs > 0 );
			assert.ok( profile.webcodecsOverheadMs > 0 );

			assert.throws( () => {

				profile.base720pFps = 9999;

			}, TypeError );

		}

		assert.throws( () => {

			HARDWARE_PROFILES.NEW_GPU = {};

		}, TypeError );

		// Hardware tier ordering: Workstation > Mid Desktop > Integrated UHD Laptop
		assert.ok( HARDWARE_PROFILES.WORKSTATION_RTX.base720pFps > HARDWARE_PROFILES.DESKTOP_MID_GPU.base720pFps );
		assert.ok( HARDWARE_PROFILES.DESKTOP_MID_GPU.base720pFps > HARDWARE_PROFILES.INTEL_UHD_LAPTOP.base720pFps );
		assert.ok( HARDWARE_PROFILES.WORKSTATION_RTX.mrqSampleSlopeMs < HARDWARE_PROFILES.DESKTOP_MID_GPU.mrqSampleSlopeMs );
		assert.ok( HARDWARE_PROFILES.DESKTOP_MID_GPU.mrqSampleSlopeMs < HARDWARE_PROFILES.INTEL_UHD_LAPTOP.mrqSampleSlopeMs );

	} );

} );

describe( 'Rusty3JS RenderFarmScheduler — splitRangeIntoChunks()', () => {

	it( 'covers [start, end] contiguously in FIXED_SIZE mode with default and custom maxChunkFrames', () => {

		const defaultChunks = splitRangeIntoChunks( 0, 649 );
		assert.equal( defaultChunks.length, 3 );
		assertContiguousCoverage( defaultChunks, 0, 649 );
		assert.deepEqual( defaultChunks.map( ( c ) => c.frameCount ), [ 300, 300, 50 ] );
		assert.deepEqual( defaultChunks.map( ( c ) => c.chunkIndex ), [ 0, 1, 2 ] );

		const customChunks = splitRangeIntoChunks( 100, 249, { strategy: 'FIXED_SIZE', maxChunkFrames: 40 } );
		assert.equal( customChunks.length, 4 );
		assertContiguousCoverage( customChunks, 100, 249 );
		assert.deepEqual( customChunks.map( ( c ) => c.frameCount ), [ 40, 40, 40, 30 ] );

		const singleFrame = splitRangeIntoChunks( 42, 42, { maxChunkFrames: 10 } );
		assert.equal( singleFrame.length, 1 );
		assertContiguousCoverage( singleFrame, 42, 42 );

		const infiniteCap = splitRangeIntoChunks( 0, 999, { strategy: 'FIXED_SIZE', maxChunkFrames: Infinity } );
		assert.equal( infiniteCap.length, 1 );
		assertContiguousCoverage( infiniteCap, 0, 999 );

	} );

	it( 'balances frames evenly in EVEN_WORKERS mode with zero gaps or empty chunks', () => {

		const even4 = splitRangeIntoChunks( 0, 9, { strategy: 'EVEN_WORKERS', workerCount: 4 } );
		assert.equal( even4.length, 4 );
		assertContiguousCoverage( even4, 0, 9 );
		assert.deepEqual( even4.map( ( c ) => c.frameCount ), [ 3, 3, 2, 2 ] );

		// More workers than frames must clamp to totalFrames without empty chunks
		const clamped = splitRangeIntoChunks( 50, 52, { strategy: 'EVEN_WORKERS', workerCount: 8 } );
		assert.equal( clamped.length, 3 );
		assertContiguousCoverage( clamped, 50, 52 );
		assert.deepEqual( clamped.map( ( c ) => c.frameCount ), [ 1, 1, 1 ] );

		// Explicit maxChunkFrames combined with EVEN_WORKERS respects both constraints
		const cappedEven = splitRangeIntoChunks( 0, 999, { strategy: 'EVEN_WORKERS', workerCount: 2, maxChunkFrames: 300 } );
		assert.equal( cappedEven.length, 4 );
		assertContiguousCoverage( cappedEven, 0, 999 );
		assert.deepEqual( cappedEven.map( ( c ) => c.frameCount ), [ 250, 250, 250, 250 ] );

		// Shorthand workerCount without strategy defaults cleanly to EVEN_WORKERS
		const shorthand = splitRangeIntoChunks( 0, 119, { workerCount: 4 } );
		assert.equal( shorthand.length, 4 );
		assertContiguousCoverage( shorthand, 0, 119 );
		assert.deepEqual( shorthand.map( ( c ) => c.frameCount ), [ 30, 30, 30, 30 ] );

	} );

	it( 'records warmUpStartFrame clamped at 0 without duplicating output frames', () => {

		const chunks = splitRangeIntoChunks( 0, 99, { strategy: 'FIXED_SIZE', maxChunkFrames: 30, warmUpFrames: 12 } );
		assertContiguousCoverage( chunks, 0, 99 );

		assert.equal( chunks[ 0 ].from, 0 );
		assert.equal( chunks[ 0 ].warmUpStartFrame, 0 );
		assert.equal( chunks[ 0 ].warmUpFrames, 0 );

		assert.equal( chunks[ 1 ].from, 30 );
		assert.equal( chunks[ 1 ].warmUpStartFrame, 18 );
		assert.equal( chunks[ 1 ].warmUpFrames, 12 );

		assert.equal( chunks[ 2 ].from, 60 );
		assert.equal( chunks[ 2 ].warmUpStartFrame, 48 );
		assert.equal( chunks[ 2 ].warmUpFrames, 12 );

		// Partial clamping when startFrame > 0 but startFrame < warmUpFrames
		const partialClamp = splitRangeIntoChunks( 5, 44, { strategy: 'EVEN_WORKERS', workerCount: 2, warmUpFrames: 10 } );
		assertContiguousCoverage( partialClamp, 5, 44 );
		assert.equal( partialClamp[ 0 ].warmUpStartFrame, 0 );
		assert.equal( partialClamp[ 0 ].warmUpFrames, 5 );
		assert.equal( partialClamp[ 1 ].from, 25 );
		assert.equal( partialClamp[ 1 ].warmUpStartFrame, 15 );
		assert.equal( partialClamp[ 1 ].warmUpFrames, 10 );

	} );

	it( 'rejects invalid frame ranges and chunking options', () => {

		assert.throws( () => splitRangeIntoChunks( - 1, 10 ), RangeError );
		assert.throws( () => splitRangeIntoChunks( 10, 5 ), RangeError );
		assert.throws( () => splitRangeIntoChunks( 0.5, 10 ), RangeError );
		assert.throws( () => splitRangeIntoChunks( 0, 10, { maxChunkFrames: 0 } ), RangeError );
		assert.throws( () => splitRangeIntoChunks( 0, 10, { workerCount: 0 } ), RangeError );
		assert.throws( () => splitRangeIntoChunks( 0, 10, { warmUpFrames: - 2 } ), RangeError );
		assert.throws( () => splitRangeIntoChunks( 0, 10, { strategy: 'RANDOM' } ), RangeError );

	} );

} );

describe( 'Rusty3JS RenderFarmScheduler — planManifestShards()', () => {

	it( 'splits heavy MRQ shots finer than 1x shots and balances 4 workers via LPT (>= 0.75)', () => {

		const manifest = makeMixedSampleManifest();
		const plan = planManifestShards( manifest, { workerCount: 4 } );

		assert.equal( plan.manifestName, 'Neon Rooftop Short' );
		assert.equal( plan.totalFrames, 320 );
		assert.equal( plan.totalWeightedSamples, 120 * 1 + 120 * 16 + 80 * 4 );
		assert.equal( plan.workerCount, 4 );
		assert.equal( plan.shardCount, plan.shards.length );
		assert.equal( plan.workerBuckets.length, 4 );

		// Contiguous full manifest frame coverage with zero gaps or overlaps
		assertContiguousCoverage( plan.shards, 0, 319 );

		// Heavy 16x shot must be partitioned into significantly finer shards than 1x preview shot
		const previewShards = plan.shards.filter( ( s ) => s.shotId === 'shot_01_preview_wide' );
		const mrq16Shards = plan.shards.filter( ( s ) => s.shotId === 'shot_02_hero_mrq16' );
		assert.ok( mrq16Shards.length > previewShards.length, '16x MRQ shot should split into more shards than 1x shot' );

		const avgPreviewFrames = 120 / previewShards.length;
		const avgMrq16Frames = 120 / mrq16Shards.length;
		assert.ok( avgMrq16Frames < avgPreviewFrames, '16x MRQ shards should have fewer frames per shard than 1x shards' );

		// Shot boundaries preserved by default
		for ( const shard of plan.shards ) {

			assert.equal( shard.shotIds.length, 1 );
			assert.ok( shard.workerIndex >= 0 && shard.workerIndex < 4 );

		}

		// LPT bin packing maintains high worker makespan balance
		assert.ok(
			plan.estimatedMakespanBalance >= 0.75,
			`Expected estimatedMakespanBalance >= 0.75, received ${ plan.estimatedMakespanBalance }`
		);
		assert.ok( plan.estimatedMakespanBalance <= 1.0 );

		// Worker bucket aggregates match global plan totals exactly
		const bucketFrames = plan.workerBuckets.reduce( ( sum, b ) => sum + b.totalFrames, 0 );
		const bucketSamples = plan.workerBuckets.reduce( ( sum, b ) => sum + b.totalWeightedSamples, 0 );
		const bucketShardCount = plan.workerBuckets.reduce( ( sum, b ) => sum + b.shardCount, 0 );
		assert.equal( bucketFrames, plan.totalFrames );
		assert.equal( bucketSamples, plan.totalWeightedSamples );
		assert.equal( bucketShardCount, plan.shardCount );

		// Determinism check: identical inputs yield identical shard plans
		const planRepeat = planManifestShards( manifest, { workerCount: 4 } );
		assert.deepEqual( planRepeat, plan );

	} );

	it( 'respects explicit maxSamplesPerShard, 32x MRQ scaling, and shot-clamped warmUpFrames', () => {

		const manifest = {
			name: 'Ultra Sample Test',
			width: 1280,
			height: 720,
			fps: 24,
			shots: [
				{ id: 'light_1x', durationFrames: 64, quality: { temporalSamples: 1, spatialSamples: 1 } },
				{ id: 'heavy_32x', durationFrames: 64, quality: { temporalSamples: 8, spatialSamples: 4 } }
			]
		};

		const plan = planManifestShards( manifest, {
			workerCount: 4,
			maxChunkFrames: 100,
			maxSamplesPerShard: 256,
			warmUpFrames: 6
		} );

		assertContiguousCoverage( plan.shards, 0, 127 );

		const lightShards = plan.shards.filter( ( s ) => s.shotId === 'light_1x' );
		const heavyShards = plan.shards.filter( ( s ) => s.shotId === 'heavy_32x' );

		assert.equal( lightShards.length, 1 );
		assert.equal( heavyShards.length, 8 ); // 256 / 32 = 8 frames per shard -> 64 / 8 = 8 shards

		// First shard of heavy shot starts at shot boundary (frame 64) -> pre-roll clamped to 64
		assert.equal( heavyShards[ 0 ].from, 64 );
		assert.equal( heavyShards[ 0 ].warmUpStartFrame, 64 );
		assert.equal( heavyShards[ 0 ].warmUpFrames, 0 );

		// Second shard of heavy shot (frame 72) pre-rolls 6 frames within the same shot -> frame 66
		assert.equal( heavyShards[ 1 ].from, 72 );
		assert.equal( heavyShards[ 1 ].warmUpStartFrame, 66 );
		assert.equal( heavyShards[ 1 ].warmUpFrames, 6 );

		// Edge case: maxSamplesPerShard smaller than samplesPerFrame still yields 1 frame per shard cleanly
		const microPlan = planManifestShards( manifest, { maxSamplesPerShard: 16, workerCount: 2 } );
		const microHeavy = microPlan.shards.filter( ( s ) => s.shotId === 'heavy_32x' );
		assert.equal( microHeavy.length, 64 );
		assert.ok( microHeavy.every( ( s ) => s.frameCount === 1 ) );

	} );

	it( 'allows cross-shot shard packing when preserveShotBoundaries is false and rejects invalid manifests', () => {

		const manifest = {
			name: 'Rapid Cuts',
			width: 1280,
			height: 720,
			fps: 24,
			shots: [
				{ id: 'cut_a', durationFrames: 20 },
				{ id: 'cut_b', durationFrames: 25 },
				{ id: 'cut_c', durationFrames: 30 }
			]
		};

		const strictPlan = planManifestShards( manifest, { workerCount: 1, maxChunkFrames: 100, preserveShotBoundaries: true } );
		const mergedPlan = planManifestShards( manifest, { workerCount: 1, maxChunkFrames: 100, preserveShotBoundaries: false } );

		assert.equal( strictPlan.shardCount, 3 );
		assert.equal( mergedPlan.shardCount, 1 );
		assert.deepEqual( mergedPlan.shards[ 0 ].shotIds, [ 'cut_a', 'cut_b', 'cut_c' ] );
		assertContiguousCoverage( mergedPlan.shards, 0, 74 );

		assert.throws( () => planManifestShards( { name: '', shots: [] } ), /Invalid manifest/ );
		assert.throws( () => planManifestShards( manifest, { workerCount: 0 } ), RangeError );

	} );

} );

describe( 'Rusty3JS RenderFarmScheduler — estimateRenderBudget()', () => {

	it( 'scales monotonically with resolution, sample count, GI preset, hardware tier, and workerCount', () => {

		const baseSpec = {
			width: 1280,
			height: 720,
			totalFrames: 480,
			fps: 24,
			samples: 4,
			giPreset: 'studio',
			bitrate: 25000000,
			hardwareProfile: 'DESKTOP_MID_GPU',
			workerCount: 1
		};

		// Resolution monotonicity: 720p < 1080p < 4K
		const b720 = estimateRenderBudget( baseSpec );
		const b1080 = estimateRenderBudget( { ...baseSpec, width: 1920, height: 1080 } );
		const b4k = estimateRenderBudget( { ...baseSpec, width: 3840, height: 2160 } );

		assert.equal( b720.resolutionScale, 1 );
		assert.equal( b1080.resolutionScale, 2.25 );
		assert.equal( b4k.resolutionScale, 9 );

		assert.ok( b720.estimatedMsPerFrame < b1080.estimatedMsPerFrame );
		assert.ok( b1080.estimatedMsPerFrame < b4k.estimatedMsPerFrame );
		assert.ok( b720.estimatedFps > b1080.estimatedFps );
		assert.ok( b1080.estimatedFps > b4k.estimatedFps );
		assert.ok( b720.estimatedExrSequenceMB < b1080.estimatedExrSequenceMB );
		assert.ok( b1080.estimatedExrSequenceMB < b4k.estimatedExrSequenceMB );

		// Sample count monotonicity: 1 < 4 < 16 < 32
		const s1 = estimateRenderBudget( { ...baseSpec, samples: 1 } );
		const s4 = estimateRenderBudget( { ...baseSpec, samples: 4 } );
		const s16 = estimateRenderBudget( { ...baseSpec, samples: 16 } );
		const s32 = estimateRenderBudget( { ...baseSpec, samples: 32 } );

		assert.ok( s1.estimatedMsPerFrame < s4.estimatedMsPerFrame );
		assert.ok( s4.estimatedMsPerFrame < s16.estimatedMsPerFrame );
		assert.ok( s16.estimatedMsPerFrame < s32.estimatedMsPerFrame );

		// GI preset monotonicity: none < preview < studio < ultra
		const giNone = estimateRenderBudget( { ...baseSpec, giPreset: 'none' } );
		const giPreview = estimateRenderBudget( { ...baseSpec, giPreset: 'preview' } );
		const giStudio = estimateRenderBudget( { ...baseSpec, giPreset: 'studio' } );
		const giUltra = estimateRenderBudget( { ...baseSpec, giPreset: 'ultra' } );

		assert.ok( giNone.estimatedMsPerFrame < giPreview.estimatedMsPerFrame );
		assert.ok( giPreview.estimatedMsPerFrame < giStudio.estimatedMsPerFrame );
		assert.ok( giStudio.estimatedMsPerFrame < giUltra.estimatedMsPerFrame );

		// Hardware profile monotonicity: WORKSTATION_RTX < DESKTOP_MID_GPU < INTEL_UHD_LAPTOP
		const hwWorkstation = estimateRenderBudget( { ...baseSpec, hardwareProfile: 'WORKSTATION_RTX' } );
		const hwDesktop = estimateRenderBudget( { ...baseSpec, hardwareProfile: 'DESKTOP_MID_GPU' } );
		const hwLaptop = estimateRenderBudget( { ...baseSpec, hardwareProfile: 'INTEL_UHD_LAPTOP' } );

		assert.ok( hwWorkstation.estimatedMsPerFrame < hwDesktop.estimatedMsPerFrame );
		assert.ok( hwDesktop.estimatedMsPerFrame < hwLaptop.estimatedMsPerFrame );

		// Worker concurrency monotonicity: parallelWallSeconds decreases strictly as workers increase
		const w1 = estimateRenderBudget( { ...baseSpec, workerCount: 1 } );
		const w2 = estimateRenderBudget( { ...baseSpec, workerCount: 2 } );
		const w4 = estimateRenderBudget( { ...baseSpec, workerCount: 4 } );
		const w8 = estimateRenderBudget( { ...baseSpec, workerCount: 8 } );

		assert.equal( w1.parallelWallSeconds, w1.singleWorkerSeconds );
		assert.equal( w1.singleWorkerSeconds, w8.singleWorkerSeconds );
		assert.ok( w1.parallelWallSeconds > w2.parallelWallSeconds );
		assert.ok( w2.parallelWallSeconds > w4.parallelWallSeconds );
		assert.ok( w4.parallelWallSeconds > w8.parallelWallSeconds );

		// Positive sensible output metrics
		assert.ok( w4.estimatedVideoMB > 0 );
		assert.ok( w4.estimatedExrSequenceMB > w4.estimatedVideoMB );
		assert.ok( w4.estimatedPeakVramMB > 100 );
		assert.ok( w4.estimatedDiskScratchMB > w4.estimatedVideoMB );

	} );

	it( 'accepts ShotManifest objects, shard plans, custom hardware profiles, and emits production warnings', () => {

		const manifest = makeMixedSampleManifest();
		const plan = planManifestShards( manifest, { workerCount: 4 } );

		const fromManifest = estimateRenderBudget( manifest, {
			hardwareProfile: 'WORKSTATION_RTX',
			giPreset: 'studio',
			workerCount: 4
		} );
		const fromPlan = estimateRenderBudget( plan, {
			hardwareProfile: 'WORKSTATION_RTX',
			giPreset: 'studio'
		} );

		assert.equal( fromManifest.hardwareProfile.id, 'WORKSTATION_RTX' );
		assert.equal( fromManifest.totalFrames, 320 );
		assert.ok( Math.abs( fromManifest.singleWorkerSeconds - fromPlan.singleWorkerSeconds ) < 1e-6 );
		assert.ok( Math.abs( fromManifest.parallelWallSeconds - fromPlan.parallelWallSeconds ) < 1e-6 );

		// Huge 4K EXR sequence + odd width + high MRQ on Intel UHD should trigger actionable warnings
		const heavyBudget = estimateRenderBudget( {
			width: 3841,
			height: 2160,
			totalFrames: 1200,
			fps: 24,
			samples: 32,
			giPreset: 'ultra',
			bitrate: 60000000,
			hardwareProfile: 'INTEL_UHD_LAPTOP',
			workerCount: 2
		} );

		assert.ok( heavyBudget.estimatedExrSequenceMB > 4096 );
		assert.ok( heavyBudget.warnings.some( ( w ) => /OpenEXR/i.test( w ) ), 'Expected huge EXR sequence warning' );
		assert.ok( heavyBudget.warnings.some( ( w ) => /odd/i.test( w ) ), 'Expected odd H.264 dimension warning' );
		assert.ok( heavyBudget.warnings.some( ( w ) => /MRQ sample count/i.test( w ) ), 'Expected Intel UHD high MRQ warning' );

		// Custom hardware profile object
		const customBudget = estimateRenderBudget( {
			width: 1280,
			height: 720,
			totalFrames: 100,
			fps: 24,
			samples: 1,
			giPreset: 'none',
			hardwareProfile: {
				id: 'CUSTOM_NODE',
				label: 'Custom Farm Node',
				base720pFps: 100,
				giStudioMultiplier: 2.0,
				mrqSampleSlopeMs: 2.5,
				webcodecsOverheadMs: 1.0
			}
		} );
		assert.equal( customBudget.hardwareProfile.id, 'CUSTOM_NODE' );
		assert.ok( Math.abs( customBudget.estimatedMsPerFrame - 11.0 ) < 1e-9 );

		// Validation errors
		assert.throws( () => estimateRenderBudget( { giPreset: 'mega_raytrace' } ), RangeError );
		assert.throws( () => estimateRenderBudget( { hardwareProfile: 'UNKNOWN_GPU' } ), RangeError );
		assert.throws( () => estimateRenderBudget( { totalFrames: 0 } ), RangeError );

	} );

} );

describe( 'Rusty3JS RenderFarmScheduler — mergeShardReports()', () => {

	it( 'verifies contiguous out-of-order completion and generates ordered FFmpeg concat lists', () => {

		const report = mergeShardReports( [
			{
				shardId: 'shard_002_s2_60_89',
				shotId: 'shot_02',
				from: 60,
				to: 89,
				frames: 30,
				wallMs: 2000,
				encodedBytes: 2 * 1024 * 1024,
				status: 'completed',
				retries: 1,
				outputPath: 'C:\\render\\it\'s_shard_002.mp4'
			},
			{
				shardId: 'shard_000_s1_0_29',
				shotId: 'shot_01',
				from: 0,
				to: 29,
				frames: 30,
				wallMs: 1500,
				encodedBytes: 1.5 * 1024 * 1024,
				status: 'completed',
				retries: 0,
				outputPath: 'C:\\render\\shard_000.mp4'
			},
			{
				shardId: 'shard_001_s1_30_59',
				shotId: 'shot_01',
				from: 30,
				to: 59,
				frames: 30,
				wallMs: 1500,
				encodedBytes: 1.5 * 1024 * 1024,
				status: 'completed',
				outputPath: 'C:\\render\\shard_001.mp4'
			}
		] );

		assert.equal( report.shardCount, 3 );
		assert.equal( report.completedShards, 3 );
		assert.equal( report.failedShards.length, 0 );
		assert.equal( report.totalFrames, 90 );
		assert.equal( report.totalWallMs, 5000 );
		assert.ok( Math.abs( report.effectiveFps - 18.0 ) < 1e-9 );
		assert.ok( Math.abs( report.totalMB - 5.0 ) < 1e-9 );
		assert.equal( report.totalRetries, 1 );
		assert.deepEqual( report.gaps, [] );
		assert.deepEqual( report.overlaps, [] );
		assert.equal( report.isContiguous, true );

		assert.deepEqual( report.concatList, [
			'C:\\render\\shard_000.mp4',
			'C:\\render\\shard_001.mp4',
			'C:\\render\\it\'s_shard_002.mp4'
		] );

		// FFmpeg concat demuxer normalizes backslashes and escapes single quotes
		assert.equal(
			report.ffmpegConcatContent,
			'file \'C:/render/shard_000.mp4\'\n' +
			'file \'C:/render/shard_001.mp4\'\n' +
			'file \'C:/render/it\'\\\'\'s_shard_002.mp4\'\n'
		);

	} );

	it( 'detects injected frame gaps, overlaps, nested overlaps, and failed shards accurately', () => {

		// Missing frames [30..34] and [70..79]
		const gapped = mergeShardReports( [
			{ shardId: 's0', shotId: 'a', from: 0, to: 29, frames: 30, wallMs: 1000, encodedBytes: 1024, status: 'completed' },
			{ shardId: 's1', shotId: 'a', from: 35, to: 69, frames: 35, wallMs: 1000, encodedBytes: 1024, status: 'completed' },
			{ shardId: 's2', shotId: 'b', from: 80, to: 99, frames: 20, wallMs: 1000, encodedBytes: 1024, status: 'completed' }
		] );

		assert.equal( gapped.isContiguous, false );
		assert.deepEqual( gapped.overlaps, [] );
		assert.deepEqual( gapped.gaps, [
			{ from: 30, to: 34, frameCount: 5 },
			{ from: 70, to: 79, frameCount: 10 }
		] );

		// Overlapping frames [25..34] plus nested duplicate [40..50] inside [25..69] followed contiguously by [70..89]
		const overlapped = mergeShardReports( [
			{ shardId: 's0', shotId: 'a', from: 0, to: 34, frames: 35, wallMs: 1000, encodedBytes: 1024, status: 'completed' },
			{ shardId: 's1', shotId: 'a', from: 25, to: 69, frames: 45, wallMs: 1000, encodedBytes: 1024, status: 'completed' },
			{ shardId: 's_nested', shotId: 'a', from: 40, to: 50, frames: 11, wallMs: 500, encodedBytes: 512, status: 'completed' },
			{ shardId: 's2', shotId: 'b', from: 70, to: 89, frames: 20, wallMs: 1000, encodedBytes: 1024, status: 'completed' }
		] );

		assert.equal( overlapped.isContiguous, false );
		assert.deepEqual( overlapped.gaps, [] ); // Nested shard must not cause a false gap before 70
		assert.deepEqual( overlapped.overlaps, [
			{ from: 25, to: 34, frameCount: 10, shardIds: [ 's0', 's1' ] },
			{ from: 40, to: 50, frameCount: 11, shardIds: [ 's1', 's_nested' ] }
		] );

		// Failed middle shard excluded from concat list and reported in failedShards + gaps
		const withFailure = mergeShardReports( [
			{ shardId: 's0', shotId: 'a', from: 0, to: 29, frames: 30, wallMs: 1000, encodedBytes: 2048, status: 'completed' },
			{ shardId: 's1', shotId: 'a', from: 30, to: 59, frames: 0, wallMs: 400, encodedBytes: 0, status: 'failed', retries: 2, error: 'GPU device lost' },
			{ shardId: 's2', shotId: 'b', from: 60, to: 89, frames: 30, wallMs: 1000, encodedBytes: 2048, status: 'completed' }
		] );

		assert.equal( withFailure.isContiguous, false );
		assert.equal( withFailure.completedShards, 2 );
		assert.equal( withFailure.failedShards.length, 1 );
		assert.equal( withFailure.failedShards[ 0 ].shardId, 's1' );
		assert.equal( withFailure.totalRetries, 2 );
		assert.deepEqual( withFailure.gaps, [ { from: 30, to: 59, frameCount: 30 } ] );
		assert.deepEqual( withFailure.concatList, [ 's0.mp4', 's2.mp4' ] );

		// Empty input handled cleanly
		const empty = mergeShardReports( [] );
		assert.equal( empty.shardCount, 0 );
		assert.equal( empty.isContiguous, true );
		assert.equal( empty.ffmpegConcatContent, '' );

		// Expected bounds catch leading and trailing missing ranges
		const bounded = mergeShardReports(
			[
				{ shardId: 'mid', shotId: 'a', from: 10, to: 19, frames: 10, wallMs: 500, encodedBytes: 1024, status: 'completed' }
			],
			{ expectedStartFrame: 0, expectedEndFrame: 29 }
		);
		assert.equal( bounded.isContiguous, false );
		assert.deepEqual( bounded.gaps, [
			{ from: 0, to: 9, frameCount: 10 },
			{ from: 20, to: 29, frameCount: 10 }
		] );

		// Validation errors on malformed shard reports
		assert.throws( () => mergeShardReports( 'not-an-array' ), TypeError );
		assert.throws( () => mergeShardReports( [ { shardId: 'bad', from: 10, to: 5 } ] ), RangeError );

	} );

	it( 'round-trips seamlessly from planManifestShards() through mergeShardReports()', () => {

		const plan = planManifestShards( makeMixedSampleManifest(), { workerCount: 4 } );

		// Simulate shuffled farm worker completions
		const simulatedResults = plan.shards.slice().reverse().map( ( shard ) => ( {
			shardId: shard.shardId,
			shotId: shard.shotId,
			from: shard.from,
			to: shard.to,
			frames: shard.frameCount,
			wallMs: shard.weightedSamples * 12,
			encodedBytes: shard.frameCount * 125000,
			status: 'completed',
			retries: 0
		} ) );

		const merged = mergeShardReports( simulatedResults );
		assert.equal( merged.isContiguous, true );
		assert.equal( merged.totalFrames, plan.totalFrames );
		assert.equal( merged.completedShards, plan.shardCount );
		assert.equal( merged.concatList.length, plan.shardCount );
		assert.equal( merged.orderedShards[ 0 ].from, 0 );
		assert.equal( merged.orderedShards[ merged.orderedShards.length - 1 ].to, plan.totalFrames - 1 );

	} );

} );

describe( 'Rusty3JS RenderFarmScheduler — formatRenderPlanTable()', () => {

	it( 'renders a formatted studio ASCII summary table with manifest name, shard count, worker balance, and budget', () => {

		const manifest = makeMixedSampleManifest();
		const plan = planManifestShards( manifest, { workerCount: 4 } );
		const budget = estimateRenderBudget( manifest, {
			hardwareProfile: 'DESKTOP_MID_GPU',
			giPreset: 'studio',
			workerCount: 4
		} );

		const fullTable = formatRenderPlanTable( plan, budget );
		assert.equal( typeof fullTable, 'string' );
		assert.ok( fullTable.length > 200 );
		assert.ok( fullTable.includes( manifest.name ), 'Table must include manifest name' );
		assert.ok( fullTable.includes( `Shards: ${ plan.shardCount }` ), 'Table must include shard count' );
		assert.ok( fullTable.includes( 'WORKER LOAD BALANCE' ), 'Table must include worker balance section' );
		assert.ok( fullTable.includes( 'BUDGET & DELIVERY ESTIMATE' ), 'Table must include budget section' );
		assert.ok( fullTable.includes( 'DESKTOP_MID_GPU' ), 'Table must include hardware profile ID' );
		assert.ok( fullTable.includes( 'shot_02_hero_mrq16' ), 'Table must list shot IDs' );

		// Works cleanly without budget argument
		const planOnlyTable = formatRenderPlanTable( plan );
		assert.ok( planOnlyTable.includes( manifest.name ) );
		assert.ok( ! planOnlyTable.includes( 'BUDGET & DELIVERY ESTIMATE' ) );

		assert.throws( () => formatRenderPlanTable( null ), TypeError );

	} );

} );
