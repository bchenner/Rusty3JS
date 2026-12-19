import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	AutoExposureController,
	computeFrameLuminance,
	METERING_MODES
} from '../../examples/jsm/cine/AutoExposureController.js';
import {
	Storyboarder,
	formatTimecode
} from '../../examples/jsm/cine/Storyboarder.js';
import { validateShotManifest } from '../../examples/jsm/offline/ShotManifest.js';

function assertClose( actual, expected, eps = 1e-5, message ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, eps=${ eps }`
	);

}

function makeUniformUint8RGBA( width, height, r, g, b, a = 255 ) {

	const buf = new Uint8Array( width * height * 4 );

	for ( let i = 0; i < buf.length; i += 4 ) {

		buf[ i ] = r;
		buf[ i + 1 ] = g;
		buf[ i + 2 ] = b;
		buf[ i + 3 ] = a;

	}

	return buf;

}

function makeUniformFloatRGBA( width, height, r, g, b, a = 1.0 ) {

	const buf = new Float32Array( width * height * 4 );

	for ( let i = 0; i < buf.length; i += 4 ) {

		buf[ i ] = r;
		buf[ i + 1 ] = g;
		buf[ i + 2 ] = b;
		buf[ i + 3 ] = a;

	}

	return buf;

}

function makeSampleFilmManifest() {

	return {
		name: 'Neon Horizon',
		width: 1920,
		height: 1080,
		fps: 24,
		renderer: 'webgpu',
		quality: {
			temporalSamples: 4,
			spatialSamples: 4,
			shutterAngle: 180,
			bitrate: 30000000
		},
		sets: [
			{ id: 'rainy_alley', path: 'sets/alley.glb' },
			{ id: 'rooftop', path: 'sets/rooftop.glb' }
		],
		shots: [
			{
				id: 'shot_01_establishing',
				durationFrames: 60,
				look: 'BLADE_RUNNER_NOIR',
				set: 'rainy_alley',
				camera: {
					preset: 'ANAMORPHIC_2X',
					focalLength: 40,
					fStop: 1.8,
					focusDistance: 6.5,
					rail: {
						points: [[ 0, 2, 12 ], [ 0, 2, 6 ]]
					}
				},
				meta: {
					notes: 'Slow push through wet neon alley.'
				}
			},
			{
				id: 'shot_02_hero_close',
				durationFrames: 90,
				look: 'PIXAR_WARM',
				set: 'rooftop',
				camera: {
					preset: 'FULL_FRAME',
					focalLength: 85,
					fStop: 2.0,
					focusDistance: 2.4,
					handheld: true
				},
				stepFps: 12,
				meta: {
					notes: 'Hero turns toward golden skyline.'
				}
			},
			{
				id: 'shot_03_tag',
				durationFrames: 25,
				look: 'ANIME_GOLDEN_HOUR',
				set: 'rooftop',
				camera: {
					preset: 'SUPER_35',
					focalLength: 35,
					fStop: 4.0,
					focusDistance: 10.0
				},
				meta: {
					notes: 'Wide crane reveal into dusk sky.'
				}
			}
		]
	};

}

describe( 'computeFrameLuminance & METERING_MODES', () => {

	it( 'exports frozen METERING_MODES with all 4 metering strategies', () => {

		assert.strictEqual( Object.isFrozen( METERING_MODES ), true );
		assert.deepStrictEqual( Object.keys( METERING_MODES ), [
			'AVERAGE',
			'CENTER_WEIGHTED',
			'SPOT',
			'HIGHLIGHT_PROTECT'
		] );
		assert.strictEqual( METERING_MODES.AVERAGE, 'AVERAGE' );
		assert.strictEqual( METERING_MODES.CENTER_WEIGHTED, 'CENTER_WEIGHTED' );
		assert.strictEqual( METERING_MODES.SPOT, 'SPOT' );
		assert.strictEqual( METERING_MODES.HIGHLIGHT_PROTECT, 'HIGHLIGHT_PROTECT' );

	} );

	it( 'decodes 8-bit sRGB accurately vs linear Float32 HDR buffers and respects Rec.709 weights', () => {

		// 1. 8-bit sRGB gray (128 -> ~0.21586 linear via IEC 61966-2-1 EOTF)
		const srgbBuf = makeUniformUint8RGBA( 16, 16, 128, 128, 128 );
		const expectedLinear128 = Math.pow( ( 128 / 255 + 0.055 ) / 1.055, 2.4 );
		const srgbStats = computeFrameLuminance( srgbBuf, 16, 16, { stride: 1 } );

		assertClose( srgbStats.meanLuminance, expectedLinear128, 1e-5, 'sRGB 128 meanLuminance' );
		assertClose( srgbStats.logAverageLuminance, expectedLinear128, 1e-5, 'sRGB 128 logAverageLuminance' );
		assertClose( srgbStats.maxLuminance, expectedLinear128, 1e-5, 'sRGB 128 maxLuminance' );
		assert.strictEqual( srgbStats.highlightClipFraction, 0 );
		assert.ok( srgbStats.keyValue > 0.03 && srgbStats.keyValue < 1.03 );

		// Uint8ClampedArray produces identical deterministic result
		const clampedBuf = new Uint8ClampedArray( srgbBuf );
		const clampedStats = computeFrameLuminance( clampedBuf, 16, 16, { stride: 1 } );
		assert.deepStrictEqual( clampedStats, srgbStats );

		// Explicit isLinear: true on 8-bit skips gamma decode
		const linear8Stats = computeFrameLuminance( srgbBuf, 16, 16, { stride: 1, isLinear: true } );
		assertClose( linear8Stats.meanLuminance, 128 / 255, 1e-6, 'linear 8-bit meanLuminance' );

		// 2. Linear HDR Float32Array (auto-inferred isLinear: true) with Rec.709 chromatic weights
		const hdrBuf = makeUniformFloatRGBA( 8, 8, 2.0, 1.0, 0.5 );
		const expectedHdrLuma = 0.2126 * 2.0 + 0.7152 * 1.0 + 0.0722 * 0.5;
		const hdrStats = computeFrameLuminance( hdrBuf, 8, 8, { stride: 2 } );

		assertClose( hdrStats.meanLuminance, expectedHdrLuma, 1e-5, 'HDR Rec.709 meanLuminance' );
		assertClose( hdrStats.logAverageLuminance, expectedHdrLuma, 1e-5, 'HDR Rec.709 logAverageLuminance' );
		assertClose( hdrStats.maxLuminance, expectedHdrLuma, 1e-5, 'HDR Rec.709 maxLuminance' );
		assert.strictEqual( hdrStats.highlightClipFraction, 1.0 );

		// Doubling linear luminance increases EV100 by exactly +1.0 stop
		const dimBuf = makeUniformFloatRGBA( 8, 8, 0.25, 0.25, 0.25 );
		const brightBuf = makeUniformFloatRGBA( 8, 8, 0.5, 0.5, 0.5 );
		const dimStats = computeFrameLuminance( dimBuf, 8, 8 );
		const brightStats = computeFrameLuminance( brightBuf, 8, 8 );
		assertClose( brightStats.ev100 - dimStats.ev100, 1.0, 1e-6, 'EV100 increments by +1 stop per 2x luminance' );
		assert.ok( brightStats.keyValue > dimStats.keyValue, 'keyValue increases monotonically with luminance' );

	} );

	it( 'differentiates all 4 METERING_MODES on bright center spot vs dark surround and detects highlight clips', () => {

		const width = 32;
		const height = 32;
		const buf = makeUniformFloatRGBA( width, height, 0.04, 0.04, 0.04 );

		// Paint a bright central spot inside radius <= 0.16 around (0.5, 0.5)
		let painted = 0;

		for ( let y = 0; y < height; y ++ ) {

			const v = ( y + 0.5 ) / height;

			for ( let x = 0; x < width; x ++ ) {

				const u = ( x + 0.5 ) / width;
				const dist = Math.hypot( u - 0.5, v - 0.5 );

				if ( dist <= 0.16 ) {

					const idx = ( y * width + x ) * 4;
					buf[ idx ] = 1.6;
					buf[ idx + 1 ] = 1.6;
					buf[ idx + 2 ] = 1.6;
					painted ++;

				}

			}

		}

		assert.ok( painted > 0 && painted < width * height );

		const avg = computeFrameLuminance( buf, width, height, { mode: METERING_MODES.AVERAGE, stride: 1 } );
		const cw = computeFrameLuminance( buf, width, height, { mode: METERING_MODES.CENTER_WEIGHTED, stride: 1 } );
		const spot = computeFrameLuminance( buf, width, height, { mode: METERING_MODES.SPOT, stride: 1, spotRadius: 0.15 } );
		const hp = computeFrameLuminance( buf, width, height, { mode: METERING_MODES.HIGHLIGHT_PROTECT, stride: 1, highlightThreshold: 0.92 } );

		// SPOT reads almost purely the bright center (1.6)
		assertClose( spot.meanLuminance, 1.6, 1e-5, 'SPOT mode meters bright center exclusively' );
		assertClose( spot.logAverageLuminance, 1.6, 1e-5, 'SPOT mode logAverageLuminance' );

		// CENTER_WEIGHTED weighs center higher than uniform AVERAGE, but stays below pure SPOT
		assert.ok( cw.meanLuminance > avg.meanLuminance * 1.5, 'CENTER_WEIGHTED > AVERAGE for bright center' );
		assert.ok( cw.meanLuminance < spot.meanLuminance, 'CENTER_WEIGHTED < SPOT' );

		// HIGHLIGHT_PROTECT weighs clipped highlight pixels far heavier than AVERAGE
		assert.ok( hp.logAverageLuminance > avg.logAverageLuminance * 2.5, 'HIGHLIGHT_PROTECT elevates metered luminance to protect highlights' );
		assert.ok( hp.meanLuminance > avg.meanLuminance * 2.5 );

		// Highlight clip fraction matches exact proportion of pixels >= highlightThreshold
		const expectedClip = painted / ( width * height );
		assertClose( avg.highlightClipFraction, expectedClip, 1e-6, 'exact highlightClipFraction' );
		assertClose( avg.maxLuminance, 1.6, 1e-6, 'exact maxLuminance' );

		// Custom higher highlightThreshold above 1.6 drops clip fraction to 0
		const noClip = computeFrameLuminance( buf, width, height, { stride: 1, highlightThreshold: 2.0 } );
		assert.strictEqual( noClip.highlightClipFraction, 0 );

		// Validation checks and edge cases (tiny spotRadius fallback & NaN/negative HDR safety)
		const tinySpot = computeFrameLuminance( buf, width, height, { mode: METERING_MODES.SPOT, stride: 16, spotRadius: 0.001 } );
		assert.ok( Number.isFinite( tinySpot.logAverageLuminance ) && tinySpot.logAverageLuminance > 0 );

		const dirtyHdr = new Float32Array( [ NaN, - 2.0, 0.5, 1.0 ] );
		const dirtyStats = computeFrameLuminance( dirtyHdr, 1, 1, { stride: 1 } );
		assertClose( dirtyStats.meanLuminance, 0.0722 * 0.5, 1e-6, 'non-finite and negative HDR channels clamp safely to 0' );

		const floatSrgb = makeUniformFloatRGBA( 4, 4, 0.5, 0.5, 0.5 );
		const floatSrgbStats = computeFrameLuminance( floatSrgb, 4, 4, { stride: 1, isLinear: false } );
		assertClose( floatSrgbStats.meanLuminance, Math.pow( ( 0.5 + 0.055 ) / 1.055, 2.4 ), 1e-5, 'Float32Array supports explicit isLinear: false sRGB decode' );

		assert.throws( () => computeFrameLuminance( buf, width, height, { mode: 'INVALID_MODE' } ) );
		assert.throws( () => computeFrameLuminance( buf, 0, height ), RangeError );
		assert.throws( () => computeFrameLuminance( new Float32Array( 8 ), 4, 4 ), RangeError );
		assert.throws( () => computeFrameLuminance( buf, width, height, { stride: 0 } ), RangeError );

	} );

} );

describe( 'AutoExposureController', () => {

	it( 'clamps target EV to [minEV, maxEV] and applies smooth highlight protection pullback', () => {

		const ctrl = new AutoExposureController( {
			targetKey: 0.18,
			minEV: - 3,
			maxEV: 3,
			highlightProtectWeight: 0.5,
			maxHighlightClip: 0.05
		} );

		assert.strictEqual( ctrl.isAutoExposureController, true );

		// Neutral mid-gray -> 0 EV
		assertClose( ctrl.computeTargetEV( 0.18 ), 0, 1e-6 );
		// 2 stops darker (0.045) -> +2 EV
		assertClose( ctrl.computeTargetEV( 0.045 ), 2.0, 1e-6 );
		// 2 stops brighter (0.72) -> -2 EV
		assertClose( ctrl.computeTargetEV( 0.72 ), - 2.0, 1e-6 );

		// Extreme dark clamps to maxEV (+3), extreme bright clamps to minEV (-3)
		assert.strictEqual( ctrl.computeTargetEV( 1e-6 ), 3 );
		assert.strictEqual( ctrl.computeTargetEV( 100.0 ), - 3 );

		// Highlight protection: no pullback at or below maxHighlightClip (0.05)
		const atThreshold = ctrl.computeTargetEV( { logAverageLuminance: 0.18, highlightClipFraction: 0.05 } );
		assertClose( atThreshold, 0, 1e-6, 'no pullback at maxHighlightClip boundary' );

		// Increasing clip fraction above 0.05 monotonically pulls EV downward
		const clip10 = ctrl.computeTargetEV( { logAverageLuminance: 0.18, highlightClipFraction: 0.10 } );
		const clip30 = ctrl.computeTargetEV( { logAverageLuminance: 0.18, highlightClipFraction: 0.30 } );
		assert.ok( clip10 < 0, 'highlight clip > maxHighlightClip pulls exposure down' );
		assert.ok( clip30 < clip10, 'higher highlight clip pulls exposure further down' );

	} );

	it( 'adapts asymmetrically (speedDown faster than speedUp), is framerate-independent, and resets cleanly on cuts', () => {

		const darkCtrl = new AutoExposureController( {
			targetKey: 0.18,
			speedUp: 1.6,
			speedDown: 3.0,
			initialEV: 0
		} );

		const brightCtrl = new AutoExposureController( {
			targetKey: 0.18,
			speedUp: 1.6,
			speedDown: 3.0,
			initialEV: 0
		} );

		// Equal 2-stop step magnitude over dt = 0.25s
		const darkStep = darkCtrl.step( 0.045, 0.25 ); // target +2 EV (uses speedUp = 1.6)
		const brightStep = brightCtrl.step( 0.72, 0.25 ); // target -2 EV (uses speedDown = 3.0)

		assertClose( darkStep.targetEV, 2.0, 1e-6 );
		assertClose( brightStep.targetEV, - 2.0, 1e-6 );
		assert.ok( Math.abs( brightStep.ev ) > Math.abs( darkStep.ev ), 'stopping down (speedDown) adapts strictly faster than opening up (speedUp)' );
		assertClose( darkStep.exposureMultiplier, Math.pow( 2, darkStep.ev ), 1e-9 );
		assertClose( brightStep.exposureMultiplier, Math.pow( 2, brightStep.ev ), 1e-9 );

		// Framerate independence: two 0.125s steps === one 0.25s step
		const subStepCtrl = new AutoExposureController( { targetKey: 0.18, speedUp: 1.6, speedDown: 3.0, initialEV: 0 } );
		subStepCtrl.step( 0.045, 0.125 );
		const afterTwoSubSteps = subStepCtrl.step( 0.045, 0.125 );
		assertClose( afterTwoSubSteps.ev, darkStep.ev, 1e-9, 'exponential adaptation is framerate-independent' );

		// resetOnCut snaps immediately with zero lag
		const cutState = darkCtrl.resetOnCut( { logAverageLuminance: 0.72, highlightClipFraction: 0.0 } );
		assertClose( cutState.ev, - 2.0, 1e-6, 'resetOnCut adapts instantly on stats object' );
		assertClose( cutState.exposureMultiplier, 0.25, 1e-6 );

		// resetOnCut also handles direct negative EV and explicit isEV flag
		const negCut = darkCtrl.resetOnCut( - 1.5 );
		assertClose( negCut.ev, - 1.5, 1e-6 );
		const explicitCut = darkCtrl.resetOnCut( 1.25, true );
		assertClose( explicitCut.ev, 1.25, 1e-6 );

		// reset() restores initialEV
		darkCtrl.reset();
		assert.strictEqual( darkCtrl.currentEV, 0 );
		assert.strictEqual( darkCtrl.exposureMultiplier, 1.0 );

		// applyToRenderer & applyToPostNode
		const mockRenderer = { toneMappingExposure: 0 };
		const mockPostNode = { exposure: { value: 0 } };
		darkCtrl.reset( 1.0 );
		assertClose( darkCtrl.applyToRenderer( mockRenderer ), 2.0, 1e-6 );
		assertClose( mockRenderer.toneMappingExposure, 2.0, 1e-6 );
		assertClose( darkCtrl.applyToPostNode( mockPostNode ), 2.0, 1e-6 );
		assertClose( mockPostNode.exposure.value, 2.0, 1e-6 );

	} );

	it( 'evaluateTimeline produces deterministic Float32Array sequences with instant shot-cut resets and optional bidirectional mode', () => {

		const ctrl = new AutoExposureController( {
			targetKey: 0.18,
			minEV: - 4,
			maxEV: 4,
			speedUp: 1.6,
			speedDown: 3.0,
			initialEV: 0
		} );

		// 3-shot sequence at 30fps:
		// Shot 0 (0..29): dark (0.045 -> target +2 EV -> 4.0x)
		// Shot 1 (30..59): bright (0.72 -> target -2 EV -> 0.25x)
		// Shot 2 (60..89): mid transitioning to bright mid-shot
		const samples = [];

		for ( let i = 0; i < 30; i ++ ) samples.push( 0.045 );
		for ( let i = 0; i < 30; i ++ ) samples.push( 0.72 );
		for ( let i = 0; i < 15; i ++ ) samples.push( 0.18 );
		for ( let i = 0; i < 15; i ++ ) samples.push( 0.72 );

		const cuts = [ 0, 30, 60 ];
		const savedEV = ctrl.currentEV;

		const run1 = ctrl.evaluateTimeline( samples, 30, cuts );
		const run2 = ctrl.evaluateTimeline( samples, 30, cuts );

		assert.ok( run1 instanceof Float32Array );
		assert.strictEqual( run1.length, samples.length );
		assert.deepStrictEqual( run1, run2, 'evaluateTimeline is bit-for-bit deterministic' );
		assert.strictEqual( ctrl.currentEV, savedEV, 'evaluateTimeline does not mutate live controller state' );

		// Hard cut frames snap immediately with zero multi-frame lag
		assertClose( run1[ 0 ], 4.0, 1e-5, 'cut at frame 0 snaps to 4.0x' );
		assertClose( run1[ 29 ], 4.0, 1e-5, 'shot 0 holds 4.0x through end of shot' );
		assertClose( run1[ 30 ], 0.25, 1e-5, 'cut at frame 30 snaps instantaneously from 4.0x to 0.25x' );
		assertClose( run1[ 59 ], 0.25, 1e-5, 'shot 1 holds 0.25x' );
		assertClose( run1[ 60 ], 1.0, 1e-5, 'cut at frame 60 snaps instantaneously to 1.0x' );

		// Mid-shot lighting change inside shot 2 adapts smoothly downward (no instant jump at frame 75)
		assertClose( run1[ 74 ], 1.0, 1e-5 );
		assert.ok( run1[ 75 ] < 1.0 && run1[ 75 ] > 0.5, 'mid-shot brightness ramp adapts smoothly' );
		assert.ok( run1[ 89 ] < run1[ 75 ] && run1[ 89 ] > 0.25 );

		// Bidirectional mode stays isolated within shot boundaries while anticipating mid-shot ramp
		const bidir = ctrl.evaluateTimeline( samples, 30, cuts, { bidirectional: true } );
		assertClose( bidir[ 29 ], 4.0, 1e-5, 'bidirectional does not bleed across shot cut 29 -> 30' );
		assertClose( bidir[ 30 ], 0.25, 1e-5, 'bidirectional snaps cleanly at shot cut 30' );
		assert.ok( bidir[ 74 ] < 1.0, 'bidirectional smoothly anticipates upcoming mid-shot brightness ramp at frame 75' );

		// Causal evaluateTimeline matches manual reset/resetOnCut/step loop bit-for-bit
		const manual = new Float32Array( samples.length );
		const stepCtrl = new AutoExposureController( { targetKey: 0.18, minEV: - 4, maxEV: 4, speedUp: 1.6, speedDown: 3.0, initialEV: 0 } );
		const cutSet = new Set( cuts );

		for ( let i = 0; i < samples.length; i ++ ) {

			const state = cutSet.has( i ) ? stepCtrl.resetOnCut( samples[ i ] ) : stepCtrl.step( samples[ i ], 1 / 30 );
			manual[ i ] = state.exposureMultiplier;

		}

		assert.deepStrictEqual( run1, manual, 'causal evaluateTimeline matches resetOnCut/step loop bit-for-bit' );

		// Empty timeline returns empty Float32Array
		assert.strictEqual( ctrl.evaluateTimeline( [], 30 ).length, 0 );
		assert.throws( () => ctrl.evaluateTimeline( samples, 0 ), RangeError );

	} );

} );

describe( 'formatTimecode', () => {

	it( 'formats edge-case frame indices deterministically as HH:MM:SS:FF', () => {

		assert.strictEqual( formatTimecode( 0 ), '00:00:00:00' );
		assert.strictEqual( formatTimecode( 29, 30 ), '00:00:00:29' );
		assert.strictEqual( formatTimecode( 30, 30 ), '00:00:01:00' );
		assert.strictEqual( formatTimecode( 3600 * 30 + 15, 30 ), '01:00:00:15' );
		assert.strictEqual( formatTimecode( 24, 24 ), '00:00:01:00' );
		assert.strictEqual( formatTimecode( 23, 24 ), '00:00:00:23' );
		assert.strictEqual( formatTimecode( 60 * 24 + 5, 24 ), '00:01:00:05' );
		assert.strictEqual( formatTimecode( - 10, 30 ), '00:00:00:00' );

		assert.throws( () => formatTimecode( NaN, 30 ), RangeError );
		assert.throws( () => formatTimecode( 10, 0 ), RangeError );

	} );

} );

describe( 'Storyboarder', () => {

	it( 'integrates with real ShotManifest, plans exact keyframes for N=3 and arbitrary N, and supports shot arrays', () => {

		const rawManifest = makeSampleFilmManifest();
		const { valid, normalized } = validateShotManifest( rawManifest );
		assert.strictEqual( valid, true );

		const sb = new Storyboarder( normalized, {
			title: 'Neon Horizon — Director Cut',
			project: 'Rusty3JS Demo Reel',
			director: 'A. Kubrick',
			framesPerShot: 3,
			columns: 3
		} );

		assert.strictEqual( sb.isStoryboarder, true );
		assert.strictEqual( sb.fps, 24 );
		assert.strictEqual( sb.totalFrames, 175 );
		assertClose( sb.aspectRatio, 16 / 9, 1e-6 );

		const panels = sb.planKeyframes();
		assert.strictEqual( panels.length, 9 );

		// Shot 0: frames 0..59 (60 frames) -> start=0, mid=30, end=59
		assert.strictEqual( panels[ 0 ].shotId, 'shot_01_establishing' );
		assert.strictEqual( panels[ 0 ].shotIndex, 0 );
		assert.strictEqual( panels[ 0 ].panelIndex, 0 );
		assert.strictEqual( panels[ 0 ].frame, 0 );
		assert.strictEqual( panels[ 0 ].label, 'START' );
		assert.strictEqual( panels[ 0 ].timecode, '00:00:00:00' );
		assert.strictEqual( panels[ 0 ].lookPreset, 'BLADE_RUNNER_NOIR' );
		assert.strictEqual( panels[ 0 ].cameraSpec.focalLength, 40 );
		assert.strictEqual( panels[ 0 ].cameraSpec.fStop, 1.8 );
		assert.strictEqual( panels[ 0 ].notes, 'Slow push through wet neon alley.' );

		assert.strictEqual( panels[ 1 ].frame, 30 );
		assert.strictEqual( panels[ 1 ].label, 'MID' );
		assert.strictEqual( panels[ 1 ].timecode, '00:00:01:06' );
		assertClose( panels[ 1 ].timeSeconds, 30 / 24, 1e-9 );

		assert.strictEqual( panels[ 2 ].frame, 59 );
		assert.strictEqual( panels[ 2 ].label, 'END' );
		assert.strictEqual( panels[ 2 ].timecode, '00:00:02:11' );

		// Shot 1: frames 60..149 -> start=60, mid=105, end=149
		assert.strictEqual( panels[ 3 ].frame, 60 );
		assert.strictEqual( panels[ 4 ].frame, 105 );
		assert.strictEqual( panels[ 5 ].frame, 149 );

		// Shot 2: frames 150..174 -> start=150, mid=162, end=174
		assert.strictEqual( panels[ 6 ].frame, 150 );
		assert.strictEqual( panels[ 7 ].frame, 162 );
		assert.strictEqual( panels[ 8 ].frame, 174 );

		// Raw un-normalized ShotManifest works directly too
		const sbRaw = new Storyboarder( rawManifest );
		assert.deepStrictEqual( sbRaw.planKeyframes(), panels );

		// Custom framesPerShot = 1, 2, and 5 evenly space across [startFrame, startFrame + frames - 1]
		const sb1 = new Storyboarder( [ { id: 'solo', frames: 40 } ], { framesPerShot: 1, fps: 24 } );
		const p1 = sb1.planKeyframes();
		assert.strictEqual( p1.length, 1 );
		assert.strictEqual( p1[ 0 ].frame, 0 );
		assert.strictEqual( p1[ 0 ].label, 'KEY' );

		const sb2 = new Storyboarder( [ { id: 'pair', frames: 40 } ], { framesPerShot: 2, fps: 24 } );
		const p2 = sb2.planKeyframes();
		assert.deepStrictEqual( p2.map( ( p ) => p.frame ), [ 0, 39 ] );
		assert.deepStrictEqual( p2.map( ( p ) => p.label ), [ 'START', 'END' ] );

		const sb5 = new Storyboarder( [
			{ id: 'seq_a', frames: 101, notes: 'Five beats' },
			{ id: 'seq_b', frames: 1, notes: 'Single still frame' }
		], { framesPerShot: 5, fps: 25 } );

		const p5 = sb5.planKeyframes();
		assert.strictEqual( p5.length, 10 );
		assert.deepStrictEqual( p5.slice( 0, 5 ).map( ( p ) => p.frame ), [ 0, 25, 50, 75, 100 ] );
		assert.deepStrictEqual( p5.slice( 0, 5 ).map( ( p ) => p.label ), [ 'START', 'BEAT 2', 'MID', 'BEAT 4', 'END' ] );
		assert.deepStrictEqual( p5.slice( 5 ).map( ( p ) => p.frame ), [ 101, 101, 101, 101, 101 ] );

	} );

	it( 'attaches frames via shotId:frame and shotIndex:panelIndex, generates safely escaped HTML & standalone SVG, and round-trips toJSON', () => {

		const tinyPngDataUri = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
		const xssPayload = '<script>alert("xss")</script> & \'quoted\'';

		const manifest = makeSampleFilmManifest();
		manifest.shots[ 0 ].meta.notes = `Alley note: ${ xssPayload }`;

		const sb = new Storyboarder( manifest, {
			title: `Board ${ xssPayload }`,
			project: 'Project <Alpha & Beta>',
			director: 'O\'Connor & "Co"',
			framesPerShot: 3,
			columns: 3
		} );

		// Attach via both shotId:frame and shotIndex:panelIndex (plain object + Map), plus verify unsafe URI rejection
		sb.attachFrames( {
			'shot_01_establishing:0': tinyPngDataUri,
			'0:1': 'frames/shot_01_mid.png',
			'2:0': 'javascript:alert(1)'
		} );
		sb.attachFrames( new Map( [
			[ 'shot_02_hero_close:60', 'https://example.com/stills/s02_f060.jpg' ]
		] ) );

		const panels = sb.planKeyframes();
		assert.strictEqual( sb.getAttachedFrame( panels[ 0 ] ), tinyPngDataUri );
		assert.strictEqual( sb.getAttachedFrame( panels[ 1 ] ), 'frames/shot_01_mid.png' );
		assert.strictEqual( sb.getAttachedFrame( panels[ 2 ] ), null );
		assert.strictEqual( sb.getAttachedFrame( panels[ 3 ] ), 'https://example.com/stills/s02_f060.jpg' );
		assert.strictEqual( sb.getAttachedFrame( panels[ 6 ] ), null, 'javascript: URI is safely rejected' );

		// 1. HTML output structure, metadata badges, placeholders, and strict HTML escaping
		const html = sb.generateHTML();
		assert.ok( html.startsWith( '<!DOCTYPE html>' ) );
		assert.ok( html.includes( '@media print' ), 'HTML includes print-ready CSS rules' );
		assert.ok( html.includes( 'grid-template-columns' ), 'HTML includes responsive CSS grid' );
		assert.ok( html.includes( '40mm' ) && html.includes( 'f/1.8' ) && html.includes( 'BLADE_RUNNER_NOIR' ), 'HTML renders focal length, f-stop, and look badges' );
		assert.ok( html.includes( '00:00:01:06' ), 'HTML renders timecode pills' );
		assert.ok( html.includes( `src="${ tinyPngDataUri }"` ), 'HTML embeds attached base64 data URI' );
		assert.ok( html.includes( 'src="frames/shot_01_mid.png"' ), 'HTML embeds relative URI attached via shotIndex:panelIndex' );
		assert.ok( html.includes( 'frame-placeholder' ), 'HTML renders clean placeholder cards for unattached panels' );
		assert.ok( ! html.includes( '<script>' ), 'HTML never emits unescaped <script> tags' );
		assert.ok( html.includes( '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; &#39;quoted&#39;' ), 'HTML escapes special characters safely' );

		// 2. Standalone SVG contact sheet structure, embedded images, slate vectors, and XML escaping
		const svg = sb.generateSVGContactSheet( { columns: 3, panelWidth: 320 } );
		assert.ok( svg.startsWith( '<svg xmlns="http://www.w3.org/2000/svg"' ) );
		assert.ok( svg.endsWith( '</svg>' ) );
		assert.ok( svg.includes( `<image href="${ tinyPngDataUri }"` ), 'SVG embeds attached image href' );
		assert.ok( svg.includes( '<image href="frames/shot_01_mid.png"' ), 'SVG embeds relative image href' );
		assert.ok( svg.includes( 'url(#sb-slate-bg)' ), 'SVG renders clean vector slate frames for unattached panels' );
		assert.ok( svg.includes( '00:00:01:06' ), 'SVG includes timecode callouts' );
		assert.ok( svg.includes( 'SHOT 01' ) && svg.includes( 'BLADE_RUNNER_NOIR' ), 'SVG includes shot ribbons and metadata callouts' );
		assert.ok( ! svg.includes( '<script>' ), 'SVG escapes XML special characters safely' );

		// 3. toJSON() serialization & full round-trip fidelity
		const json = sb.toJSON();
		const roundTripped = JSON.parse( JSON.stringify( json ) );

		assert.strictEqual( roundTripped.title, sb.title );
		assert.strictEqual( roundTripped.project, sb.project );
		assert.strictEqual( roundTripped.director, sb.director );
		assert.strictEqual( roundTripped.fps, 24 );
		assert.strictEqual( roundTripped.totalShots, 3 );
		assert.strictEqual( roundTripped.totalFrames, 175 );
		assert.strictEqual( roundTripped.durationTimecode, formatTimecode( 175, 24 ) );
		assert.strictEqual( roundTripped.panels.length, 9 );
		assert.strictEqual( roundTripped.panels[ 0 ].image, tinyPngDataUri );
		assert.strictEqual( roundTripped.panels[ 1 ].image, 'frames/shot_01_mid.png' );
		assert.strictEqual( roundTripped.panels[ 2 ].image, null );

		const sbRestored = new Storyboarder( roundTripped );
		assert.deepStrictEqual( sbRestored.toJSON(), roundTripped );
		assert.strictEqual( sbRestored.generateHTML(), html );
		assert.strictEqual( sbRestored.generateSVGContactSheet( { columns: 3, panelWidth: 320 } ), svg );

	} );

} );
