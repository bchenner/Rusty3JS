import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
	RenderProfiler,
	computePercentiles
} from '../../examples/jsm/offline/RenderProfiler.js';

const __dirname = path.dirname( fileURLToPath( import.meta.url ) );
const REPO_ROOT = path.resolve( __dirname, '..', '..' );
const PROFILER_SRC_PATH = path.join( REPO_ROOT, 'examples', 'jsm', 'offline', 'RenderProfiler.js' );
const SAMPLE_BLUEPRINT_PATH = path.join( REPO_ROOT, 'examples', 'rusty3js_sample_blueprint.json' );

function assertClose( actual, expected, eps = 1e-6, message = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, diff=${ Math.abs( actual - expected ) }, eps=${ eps }`
	);

}

describe( 'Rusty3JS RenderProfiler — computePercentiles()', () => {

	it( 'handles empty, nullish, and non-finite inputs cleanly with zeroed stats', () => {

		const zeroExpected = {
			count: 0,
			min: 0,
			max: 0,
			mean: 0,
			median: 0,
			p95: 0,
			p99: 0,
			stdDev: 0,
			sum: 0
		};

		assert.deepEqual( computePercentiles( [] ), zeroExpected );
		assert.deepEqual( computePercentiles( null ), zeroExpected );
		assert.deepEqual( computePercentiles( undefined ), zeroExpected );
		assert.deepEqual( computePercentiles( [ NaN, Infinity, - Infinity ] ), zeroExpected );

	} );

	it( 'returns exact identity stats for a single-element array', () => {

		const stats = computePercentiles( [ 42.5 ] );

		assert.equal( stats.count, 1 );
		assert.equal( stats.min, 42.5 );
		assert.equal( stats.max, 42.5 );
		assert.equal( stats.mean, 42.5 );
		assert.equal( stats.median, 42.5 );
		assert.equal( stats.p95, 42.5 );
		assert.equal( stats.p99, 42.5 );
		assert.equal( stats.stdDev, 0 );
		assert.equal( stats.sum, 42.5 );

	} );

	it( 'computes exact interpolated percentiles on unsorted arrays without mutating input', () => {

		const unsorted = [ 40, 10, 30, 20 ];
		const snapshot = unsorted.slice();
		const stats = computePercentiles( unsorted );

		// Input must remain untouched
		assert.deepEqual( unsorted, snapshot );

		assert.equal( stats.count, 4 );
		assert.equal( stats.min, 10 );
		assert.equal( stats.max, 40 );
		assert.equal( stats.sum, 100 );
		assertClose( stats.mean, 25, 1e-9, 'mean' );
		assertClose( stats.median, 25, 1e-9, 'median' );
		assertClose( stats.p95, 38.5, 1e-9, 'p95' );
		assertClose( stats.p99, 39.7, 1e-9, 'p99' );
		assertClose( stats.stdDev, Math.sqrt( 125 ), 1e-9, 'stdDev' );

	} );

	it( 'matches exact percentiles on a 101-sample shuffled ramp and TypedArrays', () => {

		const ramp = [];

		for ( let i = 0; i <= 100; i ++ ) {

			ramp.push( i );

		}

		// Deterministic permutation
		const shuffled = ramp.slice().sort( ( a, b ) => ( ( a * 37 ) % 101 ) - ( ( b * 37 ) % 101 ) );
		const stats = computePercentiles( shuffled );

		assert.equal( stats.count, 101 );
		assert.equal( stats.min, 0 );
		assert.equal( stats.max, 100 );
		assert.equal( stats.sum, 5050 );
		assertClose( stats.mean, 50, 1e-9, 'mean' );
		assertClose( stats.median, 50, 1e-9, 'median' );
		assertClose( stats.p95, 95, 1e-9, 'p95' );
		assertClose( stats.p99, 99, 1e-9, 'p99' );
		assertClose( stats.stdDev, Math.sqrt( 850 ), 1e-9, 'stdDev' );

		// TypedArray + non-finite filtering
		const typed = new Float64Array( [ 5, NaN, 15, Infinity, 25 ] );
		const typedStats = computePercentiles( typed );

		assert.equal( typedStats.count, 3 );
		assert.equal( typedStats.min, 5 );
		assert.equal( typedStats.median, 15 );
		assert.equal( typedStats.max, 25 );
		assertClose( typedStats.mean, 15, 1e-9 );

	} );

} );

describe( 'Rusty3JS RenderProfiler — Telemetry, Warmup, Serialization & Reports', () => {

	it( 'stays 100% standalone pure-JS with zero three.js imports', () => {

		const source = readFileSync( PROFILER_SRC_PATH, 'utf8' );
		assert.equal( /from\s+['"]three/.test( source ), false, 'RenderProfiler.js must not import three' );
		assert.equal( /^\s*import\s+/m.test( source ), false, 'RenderProfiler.js must have zero external imports' );

	} );

	it( 'excludes warmupFrames from steady-state stats while preserving totalWallMs and detects bottleneckPhase', () => {

		const profiler = new RenderProfiler( {
			name: 'Studio Two-Hander 720p',
			width: 1280,
			height: 720,
			fps: 30,
			renderer: 'webgpu',
			warmupFrames: 2
		} );

		// 2 heavy shader-compilation warmup frames (120ms each)
		for ( let f = 0; f < 2; f ++ ) {

			profiler.beginFrame( f );
			profiler.recordPhase( 'update', 5.0 );
			profiler.recordPhase( 'render', 90.0 );
			profiler.recordPhase( 'gpuWait', 15.0 );
			profiler.recordPhase( 'encode', 6.0 );
			profiler.recordPhase( 'transfer', 3.0 );
			profiler.recordPhase( 'mux', 1.0 );
			profiler.endFrame( { shot: 'warmup' } );

		}

		// 10 steady-state frames (10.0ms each => exact 100.0 steady FPS)
		for ( let f = 2; f < 12; f ++ ) {

			profiler.beginFrame( f );
			profiler.recordPhase( 'update', 1.0 );
			profiler.recordPhase( 'render', 6.0 );
			profiler.recordPhase( 'gpuWait', 2.0 );
			profiler.recordPhase( 'encode', 0.7 );
			profiler.recordPhase( 'transfer', 0.2 );
			profiler.recordPhase( 'mux', 0.1 );
			profiler.endFrame( { shot: 'main' } );

		}

		const summary = profiler.getSummary();

		assert.equal( summary.totalFrames, 12 );
		assert.equal( summary.steadyFrames, 10 );
		assertClose( summary.totalWallMs, 340.0, 1e-6, 'totalWallMs includes warmup + steady' );
		assertClose( summary.steadyWallMs, 100.0, 1e-6, 'steadyWallMs excludes warmup' );
		assertClose( summary.meanFrameMs, 10.0, 1e-6, 'meanFrameMs' );
		assertClose( summary.medianFrameMs, 10.0, 1e-6, 'medianFrameMs' );
		assertClose( summary.p95FrameMs, 10.0, 1e-6, 'p95FrameMs' );
		assertClose( summary.steadyFps, 100.0, 1e-6, 'steadyFps' );
		assert.equal( summary.bottleneckPhase, 'render' );
		assert.equal( summary.spikeCount, 0 );

		// Verify exact per-phase shares and that shares sum cleanly to 100%
		assertClose( summary.phases.update.meanMs, 1.0, 1e-6 );
		assertClose( summary.phases.update.sharePercent, 10.0, 1e-6 );
		assertClose( summary.phases.render.meanMs, 6.0, 1e-6 );
		assertClose( summary.phases.render.sharePercent, 60.0, 1e-6 );
		assertClose( summary.phases.gpuWait.sharePercent, 20.0, 1e-6 );
		assertClose( summary.phases.encode.sharePercent, 7.0, 1e-6 );
		assertClose( summary.phases.transfer.sharePercent, 2.0, 1e-6 );
		assertClose( summary.phases.mux.sharePercent, 1.0, 1e-6 );

		const shareSum = Object.values( summary.phases ).reduce( ( acc, p ) => acc + p.sharePercent, 0 );
		assertClose( shareSum, 100.0, 1e-6, 'phase sharePercent must sum cleanly to 100%' );

	} );

	it( 'supports beginPhase/endPhase wall-clock timing, multi-span accumulation, late phases, and spike detection', () => {

		let fakeNow = 1000.0;
		const profiler = new RenderProfiler( {
			name: 'Deterministic Clock Test',
			width: 1920,
			height: 1080,
			fps: 24,
			renderer: 'webgpu',
			warmupFrames: 1,
			clock: () => fakeNow
		} );

		// Frame 0 (warmup): 20ms total
		profiler.beginFrame( 0 );
		profiler.beginPhase( 'update' );
		fakeNow += 4.0;
		profiler.endPhase( 'update' );
		profiler.beginPhase( 'render' );
		fakeNow += 16.0;
		profiler.endPhase( 'render' );
		profiler.endFrame();

		// Frames 1..5 (steady): 10ms each (two render spans per frame: 3ms + 5ms = 8ms)
		for ( let f = 1; f <= 5; f ++ ) {

			profiler.beginFrame( f );
			profiler.beginPhase( 'update' );
			fakeNow += 2.0;
			profiler.endPhase( 'update' );

			profiler.beginPhase( 'render' );
			fakeNow += 3.0;
			profiler.endPhase( 'render' );

			profiler.beginPhase( 'render' );
			fakeNow += 5.0;
			// Leave last phase open on frame 5 to test auto-close in endFrame()
			if ( f < 5 ) profiler.endPhase( 'render' );

			profiler.endFrame();

		}

		// Frame 6 (steady spike > 2x median + late-discovered encode phase): 30ms total
		profiler.beginFrame( 6 );
		profiler.beginPhase( 'update' );
		fakeNow += 2.0;
		profiler.endPhase( 'update' );
		profiler.beginPhase( 'render' );
		fakeNow += 22.0;
		profiler.endPhase( 'render' );
		profiler.beginPhase( 'encode' );
		fakeNow += 6.0;
		profiler.endPhase( 'encode' );
		profiler.endFrame();

		const summary = profiler.getSummary();

		assert.equal( summary.totalFrames, 7 );
		assert.equal( summary.steadyFrames, 6 );
		assertClose( summary.totalWallMs, 100.0, 1e-6 );
		assertClose( summary.medianFrameMs, 10.0, 1e-6 );
		assertClose( summary.spikeThresholdMs, 20.0, 1e-6 );
		assert.equal( summary.spikeCount, 1 );
		assert.equal( summary.bottleneckPhase, 'render' );

		// Late-discovered encode phase was backfilled with 0 for earlier steady frames
		assert.equal( summary.phases.encode.count, 6 );
		assertClose( summary.phases.encode.meanMs, 1.0, 1e-6 );
		assertClose( summary.phases.encode.maxMs, 6.0, 1e-6 );

		const shareSum = Object.values( summary.phases ).reduce( ( acc, p ) => acc + p.sharePercent, 0 );
		assertClose( shareSum, 100.0, 1e-6 );

	} );

	it( 'handles edge cases (0 frames, warmupFrames >= totalFrames, reset, invalid phase names)', () => {

		const profiler = new RenderProfiler( { warmupFrames: 5 } );
		const emptySummary = profiler.getSummary();

		assert.equal( emptySummary.totalFrames, 0 );
		assert.equal( emptySummary.steadyFrames, 0 );
		assert.equal( emptySummary.steadyFps, 0 );
		assert.equal( emptySummary.bottleneckPhase, null );

		// Record fewer frames than warmupFrames
		profiler.beginFrame( 0 );
		profiler.recordPhase( 'render', 12.5 );
		profiler.endFrame();

		const warmupOnly = profiler.getSummary();
		assert.equal( warmupOnly.totalFrames, 1 );
		assert.equal( warmupOnly.steadyFrames, 0 );
		assertClose( warmupOnly.totalWallMs, 12.5, 1e-6 );
		assert.equal( warmupOnly.steadyFps, 0 );
		assert.equal( warmupOnly.bottleneckPhase, null );

		assert.throws( () => profiler.recordPhase( '', 5 ), /non-empty string/ );
		assert.throws( () => RenderProfiler.fromJSON( null ), TypeError );
		assert.throws( () => RenderProfiler.fromJSON( [] ), TypeError );

		profiler.reset();
		assert.equal( profiler.getSummary().totalFrames, 0 );

	} );

	it( 'round-trips losslessly through toJSON() and RenderProfiler.fromJSON()', () => {

		const original = new RenderProfiler( {
			name: 'RoundTrip Studio Session',
			width: 1280,
			height: 720,
			fps: 30,
			renderer: 'webgpu',
			warmupFrames: 1
		} );

		const sampleData = [
			{ update: 3.0, render: 25.0, encode: 4.0 }, // warmup
			{ update: 1.2, render: 7.4, encode: 1.4 },
			{ update: 1.1, render: 8.2, encode: 1.7 },
			{ update: 1.3, render: 6.9, encode: 1.3 },
			{ update: 1.5, render: 19.5, encode: 2.0 } // spike
		];

		for ( let i = 0; i < sampleData.length; i ++ ) {

			original.beginFrame( i );
			original.recordPhase( 'update', sampleData[ i ].update );
			original.recordPhase( 'render', sampleData[ i ].render );
			original.recordPhase( 'encode', sampleData[ i ].encode );
			original.endFrame( { beat: i < 3 ? 'A' : 'B' } );

		}

		const jsonObj = original.toJSON();
		const restoredFromObj = RenderProfiler.fromJSON( jsonObj );
		const restoredFromStr = RenderProfiler.fromJSON( JSON.stringify( jsonObj ) );

		assert.equal( jsonObj.schemaVersion, 1 );
		assert.deepEqual( restoredFromObj.getSummary(), original.getSummary() );
		assert.deepEqual( restoredFromStr.getSummary(), original.getSummary() );
		assert.deepEqual( restoredFromStr.toJSON(), jsonObj );
		assert.equal( restoredFromStr.formatConsoleTable(), original.formatConsoleTable() );

	} );

	it( 'formats an aligned ASCII console telemetry table and safely escaped interactive HTML report', () => {

		const profiler = new RenderProfiler( {
			name: 'Studio <script>alert("xss")</script> & "Quotes"',
			width: 1280,
			height: 720,
			fps: 30,
			renderer: 'webgpu <tag>',
			warmupFrames: 1
		} );

		const evilPhase = 'gpuWait" onclick="alert(1)';

		// Warmup frame
		profiler.beginFrame( 0 );
		profiler.recordPhase( 'update', 4.0 );
		profiler.recordPhase( 'render', 30.0 );
		profiler.recordPhase( evilPhase, 6.0 );
		profiler.endFrame();

		// Steady frames + one spike (> 2x median)
		for ( let f = 1; f <= 8; f ++ ) {

			const spikeBoost = f === 6 ? 24.0 : 0.0;
			profiler.beginFrame( f );
			profiler.recordPhase( 'update', 1.2 );
			profiler.recordPhase( 'render', 6.8 + spikeBoost );
			profiler.recordPhase( evilPhase, 2.0 );
			profiler.endFrame();

		}

		const table = profiler.formatConsoleTable();
		assert.ok( table.includes( '1280x720 @ 30fps' ) );
		assert.ok( table.includes( 'Phase' ) && table.includes( 'Mean' ) && table.includes( 'p95' ) && table.includes( 'Share' ) );
		assert.ok( table.includes( 'render' ) );
		assert.ok( table.includes( 'Bottleneck: render' ) );
		assert.ok( table.includes( 'Spikes (>2x median): 1' ) );
		assert.ok( table.includes( 'TOTAL (steady)' ) );

		const html = profiler.generateHTMLReport( {
			subtitle: '<img src=x onerror=alert(1)>'
		} );

		assert.ok( html.startsWith( '<!DOCTYPE html>' ) );
		assert.ok( html.includes( 'Steady FPS' ) );
		assert.ok( html.includes( 'Mean ms/Frame' ) );
		assert.ok( html.includes( 'p95 ms/Frame' ) );
		assert.ok( html.includes( 'Bottleneck' ) );
		assert.ok( html.includes( 'class="share-bar"' ) );
		assert.ok( html.includes( 'class="timeline-svg"' ) );
		assert.ok( html.includes( 'data-spike="true"' ) );
		assert.ok( html.includes( 'class="telemetry-table"' ) );

		// Strict HTML escaping assertions (no unescaped injection anywhere!)
		assert.equal( html.includes( '<script>alert' ), false, 'Unescaped <script> tag leaked into HTML' );
		assert.equal( html.includes( '<img src=x onerror' ), false, 'Unescaped <img> tag leaked into HTML' );
		assert.equal( html.includes( 'onclick="alert(1)"' ), false, 'Unescaped attribute breakout leaked into HTML' );
		assert.ok( html.includes( '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;' ) );
		assert.ok( html.includes( '&lt;img src=x onerror=alert(1)&gt;' ) );
		assert.ok( html.includes( 'gpuWait&quot; onclick=&quot;alert(1)' ) );

	} );

} );

describe( 'Rusty3JS Sample Movie Blueprint JSON', () => {

	it( 'parses cleanly and conforms to the 120-frame PODCAST_LOUNGE two-hander blueprint spec', () => {

		const raw = readFileSync( SAMPLE_BLUEPRINT_PATH, 'utf8' );
		const bp = JSON.parse( raw );

		assert.equal( bp.schemaVersion, 1 );
		assert.equal( bp.title, 'Rusty3JS Blueprint Studio Demo' );
		assert.equal( bp.fps, 30 );
		assert.equal( bp.width, 1280 );
		assert.equal( bp.height, 720 );
		assert.equal( bp.renderer, 'webgpu' );
		assert.equal( bp.look, 'PIXAR_WARM' );
		assert.equal( bp.lens, 'COOKE_S4_50' );
		assert.equal( bp.lut, 'KODAK_2383' );

		// Interior set
		assert.deepEqual( bp.set, {
			type: 'interior',
			preset: 'PODCAST_LOUNGE',
			seed: 42
		} );

		// Two-hander cast
		assert.ok( Array.isArray( bp.cast ) && bp.cast.length === 2 );
		assert.equal( bp.cast[ 0 ].id, 'host' );
		assert.equal( bp.cast[ 0 ].archetype, 'EXPLAINER_HOST' );
		assert.equal( bp.cast[ 0 ].spot, 'host' );
		assert.equal( bp.cast[ 1 ].id, 'guest' );
		assert.equal( bp.cast[ 1 ].archetype, 'HERO_STYLIZED' );
		assert.equal( bp.cast[ 1 ].spot, 'guest' );

		const castIds = new Set( bp.cast.map( ( c ) => c.id ) );

		// Extra plantPot prop grounded cleanly on stage inside PODCAST_LOUNGE bounds (7.2m x 6.0m)
		assert.ok( Array.isArray( bp.props ) && bp.props.length >= 1 );
		const plant = bp.props.find( ( p ) => p.type === 'plantPot' );
		assert.ok( plant, 'Expected a plantPot prop on stage' );
		assert.ok( Array.isArray( plant.position ) && plant.position.length === 3 );
		assert.equal( plant.position[ 1 ], 0 );
		assert.ok( Math.abs( plant.position[ 0 ] ) < 3.2 );
		assert.ok( Math.abs( plant.position[ 2 ] ) < 2.6 );

		// 2 crisp dialogue beats spanning 0..4s (120 frames @ 30fps)
		assert.ok( Array.isArray( bp.dialogue ) && bp.dialogue.length === 2 );

		const beat0 = bp.dialogue[ 0 ];
		const beat1 = bp.dialogue[ 1 ];

		assert.equal( beat0.speaker, 'host' );
		assert.equal( beat0.start, 0 );
		assert.equal( beat0.duration, 2 );
		assert.equal( beat0.shot, 'OTS_B_TO_A' );
		assert.ok( typeof beat0.text === 'string' && beat0.text.trim().length > 0 );
		assert.ok( castIds.has( beat0.speaker ) );

		assert.equal( beat1.speaker, 'guest' );
		assert.equal( beat1.start, 2 );
		assert.equal( beat1.duration, 2 );
		assert.equal( beat1.shot, 'OTS_A_TO_B' );
		assert.ok( typeof beat1.text === 'string' && beat1.text.trim().length > 0 );
		assert.ok( castIds.has( beat1.speaker ) );

		const totalDurationSec = beat1.start + beat1.duration;
		assert.equal( totalDurationSec, 4 );
		assert.equal( Math.round( totalDurationSec * bp.fps ), 120 );

	} );

} );
