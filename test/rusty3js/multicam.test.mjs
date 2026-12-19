import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { PerspectiveCamera } from 'three';

import {
	CUT_TRANSITIONS,
	MultiCamSwitcher,
	autoCutToAudio
} from '../../examples/jsm/cine/MultiCamSwitcher.js';
import { CineCamera } from '../../examples/jsm/cine/CineCamera.js';
import { Storyboarder } from '../../examples/jsm/cine/Storyboarder.js';
import { validateShotManifest } from '../../examples/jsm/offline/ShotManifest.js';
import {
	encodeWavBuffer,
	generateSynthTrack
} from '../../examples/jsm/offline/AudioTrackMuxer.js';
import { AudioReactiveDriver } from '../../examples/jsm/fx/AudioReactiveDriver.js';

function assertClose( actual, expected, eps = 1e-6, message = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, diff=${ Math.abs( actual - expected ) }, eps=${ eps }`
	);

}

function makeCameraRigSet() {

	const camWide = new CineCamera( {
		sensorPreset: 'FULL_FRAME',
		focalLength: 24,
		fStop: 4.0,
		focusDistance: 8.0
	} );
	camWide.position.set( 0, 2.5, 10 );

	const camMedium = new CineCamera( {
		sensorPreset: 'SUPER_35',
		focalLength: 50,
		fStop: 2.0,
		focusDistance: 4.0
	} );
	camMedium.position.set( 3, 1.8, 5 );

	const camClose = new CineCamera( {
		sensorPreset: 'ANAMORPHIC_2X',
		focalLength: 85,
		fStop: 1.4,
		focusDistance: 2.2
	} );
	camClose.position.set( - 1.5, 1.6, 2.5 );

	const camOverhead = new PerspectiveCamera( 60, 16 / 9, 0.1, 500 );
	camOverhead.position.set( 0, 12, 0 );

	return { camWide, camMedium, camClose, camOverhead };

}

describe( 'Rusty3JS MultiCamSwitcher — Camera Registry & EDL Authoring', () => {

	it( 'CUT_TRANSITIONS is frozen and exposes all 5 supported broadcast transition modes', () => {

		assert.ok( Object.isFrozen( CUT_TRANSITIONS ) );
		assert.deepEqual( Object.values( CUT_TRANSITIONS ), [
			'CUT',
			'CROSSFADE',
			'DIP_BLACK',
			'WIPE_LEFT',
			'WHIP_PAN'
		] );

		// Verify TransitionNode configuration mapping for every supported mode
		assert.equal( MultiCamSwitcher.getTransitionNodeConfig( CUT_TRANSITIONS.CUT, 0.5 ).transitionType, null );
		assert.equal( MultiCamSwitcher.getTransitionNodeConfig( CUT_TRANSITIONS.CROSSFADE, 0.5 ).transitionType, 'dissolve' );
		assert.equal( MultiCamSwitcher.getTransitionNodeConfig( CUT_TRANSITIONS.DIP_BLACK, 0.5 ).transitionType, 'dipToBlack' );
		assert.equal( MultiCamSwitcher.getTransitionNodeConfig( CUT_TRANSITIONS.WIPE_LEFT, 0.5 ).transitionType, 'wipe' );
		assert.equal( MultiCamSwitcher.getTransitionNodeConfig( CUT_TRANSITIONS.WHIP_PAN, 0.5 ).transitionType, 'zoomBlur' );
		assert.equal( MultiCamSwitcher.getTransitionNodeConfig( CUT_TRANSITIONS.CROSSFADE, 2.5 ).progress, 1 );
		assert.equal( MultiCamSwitcher.getTransitionNodeConfig( CUT_TRANSITIONS.CROSSFADE, - 1.0 ).progress, 0 );

	} );

	it( 'manages named camera rigs cleanly via addCamera, getCamera, getCameraMeta, listCameras, and removeCamera', () => {

		const { camWide, camMedium, camClose } = makeCameraRigSet();
		const switcher = new MultiCamSwitcher( { fps: 24 } );

		assert.equal( switcher.isMultiCamSwitcher, true );
		assert.equal( switcher.fps, 24 );
		assert.deepEqual( switcher.listCameras(), [] );
		assert.equal( switcher.getCamera( 'wide' ), null );
		assert.equal( switcher.getCameraMeta( 'wide' ), null );

		switcher
			.addCamera( 'wide', camWide, { role: 'establishing', look: 'BLADE_RUNNER_NOIR' } )
			.addCamera( 'medium', camMedium, { role: 'dialogue' } )
			.addCamera( 'close', camClose, { role: 'hero_closeup' } );

		assert.deepEqual( switcher.listCameras(), [ 'wide', 'medium', 'close' ] );
		assert.strictEqual( switcher.getCamera( 'wide' ), camWide );
		assert.strictEqual( switcher.getCamera( 'medium' ), camMedium );
		assert.strictEqual( switcher.getCamera( 'close' ), camClose );

		// Metadata is defensively cloned
		const meta = switcher.getCameraMeta( 'wide' );
		assert.deepEqual( meta, { role: 'establishing', look: 'BLADE_RUNNER_NOIR' } );
		meta.role = 'mutated';
		assert.equal( switcher.getCameraMeta( 'wide' ).role, 'establishing' );

		// Removal & re-registration
		assert.equal( switcher.removeCamera( 'medium' ), true );
		assert.equal( switcher.removeCamera( 'medium' ), false );
		assert.equal( switcher.getCamera( 'medium' ), null );
		assert.deepEqual( switcher.listCameras(), [ 'wide', 'close' ] );

		// Validation checks
		assert.throws( () => switcher.addCamera( '', camWide ), /non-empty string/ );
		assert.throws( () => switcher.addCamera( 'bad', null ), /non-null object/ );

	} );

	it( 'keeps EDL cuts deterministically sorted by timestamp and cleanly replaces duplicates', () => {

		const switcher = new MultiCamSwitcher( { fps: 30 } );

		// Insert out of chronological order
		switcher
			.addCut( 5.0, 'close', { label: 'Climax CU' } )
			.addCut( 0.0, 'wide', { label: 'Opening Wide' } )
			.addCut( 2.5, 'medium', { transition: 'CROSSFADE', transitionDuration: 0.4, label: 'Mid Shot' } );

		const sorted = switcher.getCuts();
		assert.equal( sorted.length, 3 );
		assert.deepEqual( sorted.map( ( c ) => c.time ), [ 0.0, 2.5, 5.0 ] );
		assert.deepEqual( sorted.map( ( c ) => c.cameraId ), [ 'wide', 'medium', 'close' ] );

		// Replace existing timestamp cleanly (including floating-point epsilon equivalence)
		switcher.addCut( 2.5, 'overhead', { transition: 'DIP_BLACK', transitionDuration: 0.5, label: 'Replaced Mid' } );
		switcher.addCut( 0.1 + 0.2, 'medium', { label: 'Epsilon A' } );
		switcher.addCut( 0.3, 'close', { label: 'Epsilon Replaced' } );

		const updated = switcher.getCuts();
		assert.equal( updated.length, 4 );
		assert.deepEqual( updated.map( ( c ) => c.cameraId ), [ 'wide', 'close', 'overhead', 'close' ] );
		assert.equal( updated[ 1 ].label, 'Epsilon Replaced' );
		assert.equal( updated[ 2 ].label, 'Replaced Mid' );
		assert.equal( updated[ 2 ].transition, 'DIP_BLACK' );

		// Hard CUT forces transitionDuration to 0
		switcher.addCut( 7.0, 'wide', { transition: 'CUT', transitionDuration: 1.5 } );
		assert.equal( switcher.getCuts()[ 4 ].transitionDuration, 0 );

		// Defensive clone on getCuts()
		updated[ 0 ].cameraId = 'mutated';
		assert.equal( switcher.getCuts()[ 0 ].cameraId, 'wide' );

		// clearCuts() empties EDL
		switcher.clearCuts();
		assert.deepEqual( switcher.getCuts(), [] );

		// Invalid inputs rejected cleanly
		assert.throws( () => switcher.addCut( - 1, 'wide' ), /finite number >= 0/ );
		assert.throws( () => switcher.addCut( 1, 'wide', { transition: 'SWIRL_3D' } ), /Unknown transition/ );

	} );

} );

describe( 'Rusty3JS MultiCamSwitcher — Deterministic Evaluation, Transitions & Cut Boundaries', () => {

	it( 'evaluate(t) is 100% pure-time deterministic under random seeks and zero-allocation with target', () => {

		const { camWide, camMedium, camClose } = makeCameraRigSet();
		const switcher = new MultiCamSwitcher( { fps: 30 } );

		switcher
			.addCamera( 'wide', camWide )
			.addCamera( 'medium', camMedium )
			.addCamera( 'close', camClose )
			.addCut( 0.0, 'wide', { label: 'Wide Open' } )
			.addCut( 2.0, 'medium', { label: 'Medium Hold' } )
			.addCut( 5.0, 'close', { label: 'Close Hero' } );

		const probeTimes = [ 0.0, 1.0, 1.99, 2.0, 2.05, 4.5, 5.0, 5.01, 7.25, - 0.02 ];
		const baseline = probeTimes.map( ( t ) => switcher.evaluate( t ) );

		// Reverse / scrambled random seeks must produce identical output bit-for-bit
		const scrambledIndices = [ 8, 3, 0, 9, 6, 2, 5, 1, 7, 4 ];
		const reusedTarget = {};

		for ( let i = 0; i < scrambledIndices.length; i ++ ) {

			const idx = scrambledIndices[ i ];
			const t = probeTimes[ idx ];
			const result = switcher.evaluate( t, reusedTarget );

			assert.strictEqual( result, reusedTarget, 'evaluate(t, target) must return exact target reference without allocating' );
			assert.deepEqual( result, baseline[ idx ] );

		}

		// Verify exact shot fields
		assert.equal( baseline[ 0 ].activeCameraId, 'wide' );
		assert.strictEqual( baseline[ 0 ].activeCamera, camWide );
		assert.equal( baseline[ 0 ].cutIndex, 0 );
		assert.equal( baseline[ 0 ].cutChanged, false );
		assertClose( baseline[ 0 ].shotLocalTime, 0 );
		assertClose( baseline[ 0 ].shotDuration, 2.0 );
		assert.equal( baseline[ 0 ].label, 'Wide Open' );

		// Cut boundary at t = 2.0 triggers cutChanged = true; next frame (t = 2.05) resets to false
		assert.equal( baseline[ 3 ].activeCameraId, 'medium' );
		assert.strictEqual( baseline[ 3 ].activeCamera, camMedium );
		assert.equal( baseline[ 3 ].cutIndex, 1 );
		assert.equal( baseline[ 3 ].cutChanged, true );
		assertClose( baseline[ 3 ].shotLocalTime, 0 );
		assertClose( baseline[ 3 ].shotDuration, 3.0 );

		assert.equal( baseline[ 4 ].activeCameraId, 'medium' );
		assert.equal( baseline[ 4 ].cutChanged, false );
		assertClose( baseline[ 4 ].shotLocalTime, 0.05 );

		// Final open-ended shot has Infinity shotDuration
		assert.equal( baseline[ 8 ].activeCameraId, 'close' );
		assert.strictEqual( baseline[ 8 ].activeCamera, camClose );
		assert.equal( baseline[ 8 ].cutIndex, 2 );
		assert.equal( baseline[ 8 ].shotDuration, Infinity );
		assertClose( baseline[ 8 ].shotLocalTime, 2.25 );

		// Pre-roll negative shutter sample clamps cleanly to first cut
		assert.equal( baseline[ 9 ].activeCameraId, 'wide' );
		assert.strictEqual( baseline[ 9 ].activeCamera, camWide );
		assert.equal( baseline[ 9 ].cutIndex, 0 );
		assert.equal( baseline[ 9 ].shotLocalTime, 0 );
		assert.equal( baseline[ 9 ].cutChanged, false );

		// Empty EDL evaluates safely without throwing
		const emptySwitcher = new MultiCamSwitcher();
		const emptyState = emptySwitcher.evaluate( 1.5 );
		assert.equal( emptyState.activeCameraId, null );
		assert.equal( emptyState.activeCamera, null );
		assert.equal( emptyState.cutIndex, - 1 );
		assert.equal( emptyState.inTransition, false );

	} );

	it( 'didCutBetween(t0, t1) detects exact cut crossings in forward, backward, and multi-cut seeks', () => {

		const switcher = new MultiCamSwitcher( { fps: 30 } );

		switcher
			.addCut( 0.0, 'wide' )
			.addCut( 2.0, 'medium' )
			.addCut( 4.0, 'wide' );

		// Same shot
		assert.equal( switcher.didCutBetween( 0.0, 1.999 ), false );
		assert.equal( switcher.didCutBetween( 2.0, 2.033 ), false );
		assert.equal( switcher.didCutBetween( 2.0, 2.0 ), false );
		assert.equal( switcher.didCutBetween( - 0.1, 0.0 ), false );

		// Crossing exact cut boundary (forward and backward)
		assert.equal( switcher.didCutBetween( 1.966, 2.0 ), true );
		assert.equal( switcher.didCutBetween( 1.999, 2.001 ), true );
		assert.equal( switcher.didCutBetween( 2.05, 1.95 ), true );
		assert.equal( switcher.didCutBetween( 3.99, 4.0 ), true );

		// Skipping across 2 cuts even when start and end share the same cameraId ('wide' -> 'medium' -> 'wide')
		assert.equal( switcher.didCutBetween( 0.5, 4.5 ), true );

		// Non-finite or single-cut switcher returns false safely
		assert.equal( switcher.didCutBetween( NaN, 2.0 ), false );
		const singleCut = new MultiCamSwitcher();
		singleCut.addCut( 0, 'wide' );
		assert.equal( singleCut.didCutBetween( 0, 10 ), false );

	} );

	it( 'interpolates smooth pre-cut transition windows [cutTime - dur, cutTime) cleanly and clamps oversized durations', () => {

		const { camWide, camMedium, camClose, camOverhead } = makeCameraRigSet();
		const switcher = new MultiCamSwitcher( { fps: 30 } );

		switcher
			.addCamera( 'wide', camWide )
			.addCamera( 'medium', camMedium )
			.addCamera( 'close', camClose )
			.addCamera( 'overhead', camOverhead )
			.addCut( 0.0, 'wide', { label: 'Shot 1' } )
			// Normal 0.5s CROSSFADE window: [ 2.5, 3.0 )
			.addCut( 3.0, 'medium', { transition: CUT_TRANSITIONS.CROSSFADE, transitionDuration: 0.5, label: 'Shot 2' } )
			// Oversized 2.0s DIP_BLACK on a 0.4s shot: clamped to [ 3.0, 3.4 )
			.addCut( 3.4, 'close', { transition: CUT_TRANSITIONS.DIP_BLACK, transitionDuration: 2.0, label: 'Shot 3' } )
			// 0.6s WHIP_PAN window: [ 5.4, 6.0 )
			.addCut( 6.0, 'overhead', { transition: CUT_TRANSITIONS.WHIP_PAN, transitionDuration: 0.6, label: 'Shot 4' } );

		// Before transition window
		const before = switcher.evaluate( 2.4 );
		assert.equal( before.inTransition, false );
		assert.equal( before.transitionType, CUT_TRANSITIONS.CUT );
		assert.equal( before.transitionProgress, 0 );
		assert.equal( before.activeCameraId, 'wide' );
		assert.equal( before.nextCameraId, null );
		assert.equal( before.nextCamera, null );

		// Start of CROSSFADE window at t = 2.5
		const start = switcher.evaluate( 2.5 );
		assert.equal( start.inTransition, true );
		assert.equal( start.transitionType, CUT_TRANSITIONS.CROSSFADE );
		assertClose( start.transitionProgress, 0.0, 1e-6 );
		assert.equal( start.activeCameraId, 'wide' );
		assert.strictEqual( start.activeCamera, camWide );
		assert.equal( start.nextCameraId, 'medium' );
		assert.strictEqual( start.nextCamera, camMedium );

		// Midpoint of CROSSFADE window at t = 2.75
		const mid = switcher.evaluate( 2.75 );
		assert.equal( mid.inTransition, true );
		assert.equal( mid.transitionType, CUT_TRANSITIONS.CROSSFADE );
		assertClose( mid.transitionProgress, 0.5, 1e-6 );

		// Near end of CROSSFADE window at t = 2.95 -> progress = 0.9
		const nearEnd = switcher.evaluate( 2.95 );
		assert.equal( nearEnd.inTransition, true );
		assertClose( nearEnd.transitionProgress, 0.9, 1e-6 );

		// Monotonic smoothness sweep across [ 2.5, 3.0 )
		let prevProg = - 1;

		for ( let step = 0; step < 20; step ++ ) {

			const sampleT = 2.5 + ( step / 20 ) * 0.5;
			const st = switcher.evaluate( sampleT );
			assert.equal( st.inTransition, true );
			assert.ok( st.transitionProgress >= 0 && st.transitionProgress <= 1 );
			assert.ok( st.transitionProgress > prevProg, 'transitionProgress must advance monotonically' );
			prevProg = st.transitionProgress;

		}

		// Oversized DIP_BLACK on [ 3.0, 3.4 ) is clamped cleanly to previous shot duration (0.4s)
		const clampedStart = switcher.evaluate( 3.0 );
		assert.equal( clampedStart.cutIndex, 1 );
		assert.equal( clampedStart.activeCameraId, 'medium' );
		assert.equal( clampedStart.nextCameraId, 'close' );
		assert.equal( clampedStart.inTransition, true );
		assert.equal( clampedStart.transitionType, CUT_TRANSITIONS.DIP_BLACK );
		assertClose( clampedStart.transitionProgress, 0.0, 1e-6 );

		const clampedMid = switcher.evaluate( 3.2 );
		assert.equal( clampedMid.inTransition, true );
		assertClose( clampedMid.transitionProgress, 0.5, 1e-6 );

		// At t = 3.4, Cut 2 ('close') takes over cleanly, outside the WHIP_PAN window [5.4, 6.0)
		const arrived = switcher.evaluate( 3.4 );
		assert.equal( arrived.cutIndex, 2 );
		assert.equal( arrived.activeCameraId, 'close' );
		assert.equal( arrived.inTransition, false );
		assert.equal( arrived.transitionProgress, 0 );
		assert.equal( arrived.nextCameraId, null );

		// WHIP_PAN at t = 5.7 -> progress = 0.5
		const whip = switcher.evaluate( 5.7 );
		assert.equal( whip.inTransition, true );
		assert.equal( whip.transitionType, CUT_TRANSITIONS.WHIP_PAN );
		assertClose( whip.transitionProgress, 0.5, 1e-6 );
		assert.equal( whip.activeCameraId, 'close' );
		assert.equal( whip.nextCameraId, 'overhead' );
		assert.strictEqual( whip.nextCamera, camOverhead );

	} );

} );

describe( 'Rusty3JS MultiCamSwitcher — ShotManifest Compilation & Storyboarder Integration', () => {

	it( 'toShotManifest passes validateShotManifest with exact frame counts summing to Math.round(totalDuration * fps)', () => {

		const { camWide, camMedium, camClose, camOverhead } = makeCameraRigSet();
		const switcher = new MultiCamSwitcher( { fps: 30 } );

		switcher
			.addCamera( 'wide', camWide, { look: 'BLADE_RUNNER_NOIR' } )
			.addCamera( 'medium', camMedium, { look: 'PIXAR_WARM' } )
			.addCamera( 'close', camClose )
			.addCamera( 'overhead', camOverhead )
			.addCut( 0.0, 'wide', { label: 'Establish' } )
			.addCut( 1.3333, 'medium', { transition: 'CROSSFADE', transitionDuration: 0.25, label: 'Reaction' } )
			.addCut( 2.6667, 'close', { transition: 'WIPE_LEFT', transitionDuration: 0.2, label: 'Hero Beat' } )
			.addCut( 4.125, 'overhead', { label: 'Reveal Top' } )
			.addCut( 9.5, 'wide', { label: 'Beyond Duration (Excluded)' } );

		// Test across multiple frame rates and fractional durations
		const cases = [
			{ duration: 5.0, fps: 30 },
			{ duration: 5.0, fps: 24 },
			{ duration: 3.333, fps: 30 },
			{ duration: 4.5, fps: 60 }
		];

		for ( let i = 0; i < cases.length; i ++ ) {

			const { duration, fps } = cases[ i ];
			const expectedTotalFrames = Math.round( duration * fps );

			const manifest = switcher.toShotManifest( duration, {
				name: `MultiCam Test ${ fps }fps`,
				width: 1920,
				height: 1080,
				fps,
				renderer: 'webgpu',
				defaultLook: 'ANIME_GOLDEN_HOUR'
			} );

			const validation = validateShotManifest( manifest );
			assert.equal( validation.valid, true, `Validation failed: ${ validation.errors.join( '; ' ) }` );
			assert.equal( validation.errors.length, 0 );
			assert.equal( validation.warnings.length, 0 );

			const frameSum = manifest.shots.reduce( ( sum, shot ) => sum + shot.durationFrames, 0 );
			assert.equal( frameSum, expectedTotalFrames, `Exact frame count sum for ${ duration }s @ ${ fps }fps` );
			assert.equal( manifest.durationInFrames, expectedTotalFrames );

		}

		// Verify rich CineCamera optics & Storyboarder compatibility on the 30fps manifest
		const manifest30 = switcher.toShotManifest( 5.0, {
			name: 'Broadcast Cut',
			width: 1920,
			height: 1080,
			fps: 30,
			renderer: 'webgpu',
			defaultLook: 'ANIME_GOLDEN_HOUR'
		} );

		assert.equal( manifest30.shots.length, 4 );
		assert.equal( manifest30.shots[ 0 ].camera.preset, 'FULL_FRAME' );
		assert.equal( manifest30.shots[ 0 ].camera.focalLength, 24 );
		assert.equal( manifest30.shots[ 0 ].camera.fStop, 4.0 );
		assert.equal( manifest30.shots[ 0 ].look, 'BLADE_RUNNER_NOIR' );
		assert.equal( manifest30.shots[ 1 ].look, 'PIXAR_WARM' );
		assert.equal( manifest30.shots[ 2 ].camera.preset, 'ANAMORPHIC_2X' );
		assert.equal( manifest30.shots[ 2 ].look, 'ANIME_GOLDEN_HOUR' );
		assert.equal( manifest30.shots[ 2 ].meta.transition, 'WIPE_LEFT' );
		assertClose( manifest30.shots[ 2 ].meta.transitionDuration, 0.2 );

		// Feeds straight into Storyboarder with zero adapter boilerplate
		const board = new Storyboarder( manifest30 );
		assert.equal( board.totalFrames, 150 );
		assert.equal( board.shots.length, 4 );

	} );

	it( 'coalesces sub-frame cut collisions cleanly so every shot has durationFrames >= 1', () => {

		const switcher = new MultiCamSwitcher( { fps: 24 } );

		switcher
			.addCut( 0.0, 'wide' )
			.addCut( 1.00, 'medium' )
			.addCut( 1.01, 'close' ) // Same quantized frame 24 at 24fps
			.addCut( 2.00, 'wide' );

		const manifest = switcher.toShotManifest( 3.0 );
		const validation = validateShotManifest( manifest );
		assert.equal( validation.valid, true );
		assert.equal( manifest.durationInFrames, 72 );
		assert.equal( manifest.shots.length, 3 );
		assert.equal( manifest.shots[ 1 ].meta.cameraId, 'close' );

		for ( let i = 0; i < manifest.shots.length; i ++ ) {

			assert.ok( manifest.shots[ i ].durationFrames >= 1 );

		}

	} );

} );

describe( 'Rusty3JS MultiCamSwitcher — Audio-Synced Auto-Cutting (autoCutToAudio)', () => {

	it( 'generates beat-aligned cuts from EXPLAINER_BEAT obeying minHold, maxHold, zero repeats, and 100% seed determinism', () => {

		const duration = 12.0;
		const bpm = 120; // 0.5s beat spacing
		const synth = generateSynthTrack( {
			style: 'EXPLAINER_BEAT',
			duration,
			bpm,
			sampleRate: 44100,
			seed: 77
		} );
		const driver = AudioReactiveDriver.fromWavBuffer( synth.wavBuffer, { hopFps: 60 } );
		const cameraIds = [ 'wide', 'medium', 'close', 'overhead' ];
		const minHoldSeconds = 1.2;
		const maxHoldSeconds = 4.0;

		const modes = [ 'ROUND_ROBIN', 'ENERGY_WEIGHTED', 'SEEDED_NO_REPEAT' ];

		for ( let m = 0; m < modes.length; m ++ ) {

			const selectionMode = modes[ m ];
			const cuts = autoCutToAudio( driver, cameraIds, {
				startTime: 0,
				endTime: duration,
				stepSeconds: 1 / 30,
				onsetThreshold: 0.35,
				minHoldSeconds,
				maxHoldSeconds,
				selectionMode,
				seed: 1337,
				transition: CUT_TRANSITIONS.CROSSFADE,
				transitionDuration: 0.25
			} );

			// Must generate multiple musical cuts across 12 seconds
			assert.ok( cuts.length >= 4, `${ selectionMode }: expected at least 4 cuts over 12s, got ${ cuts.length }` );
			assert.equal( cuts[ 0 ].time, 0 );
			assert.equal( cuts[ 0 ].transition, CUT_TRANSITIONS.CUT );
			assert.equal( cuts[ 0 ].transitionDuration, 0 );

			// Check strict sorting, hold bounds, zero consecutive duplicates, and beat energy alignment
			let beatTriggeredCount = 0;

			for ( let i = 1; i < cuts.length; i ++ ) {

				const dt = cuts[ i ].time - cuts[ i - 1 ].time;
				assert.ok( dt >= minHoldSeconds - 1e-9, `${ selectionMode } cut ${ i }: dt=${ dt } < minHold=${ minHoldSeconds }` );
				assert.ok( dt <= maxHoldSeconds + 1e-9, `${ selectionMode } cut ${ i }: dt=${ dt } > maxHold=${ maxHoldSeconds }` );
				assert.notEqual(
					cuts[ i ].cameraId,
					cuts[ i - 1 ].cameraId,
					`${ selectionMode } cut ${ i }: consecutive duplicate camera "${ cuts[ i ].cameraId }"`
				);
				assert.equal( cuts[ i ].transition, CUT_TRANSITIONS.CROSSFADE );
				assertClose( cuts[ i ].transitionDuration, 0.25 );
				assert.ok( Number.isFinite( cuts[ i ].triggerEnergy ) && cuts[ i ].triggerEnergy >= 0 && cuts[ i ].triggerEnergy <= 1 );

				if ( cuts[ i ].triggerEnergy >= 0.35 ) {

					beatTriggeredCount ++;

					// 120 BPM has exact 0.5s beats; beat-triggered cuts must land within 1 step of a beat
					const nearestBeat = Math.round( cuts[ i ].time * 2 ) / 2;
					const beatError = Math.abs( cuts[ i ].time - nearestBeat );
					assert.ok(
						beatError <= ( 1 / 30 ) + 1e-4,
						`${ selectionMode } cut ${ i } at ${ cuts[ i ].time }s drifted ${ beatError }s from nearest 0.5s beat`
					);

				}

			}

			// Final tail segment also respects maxHoldSeconds
			const tailDuration = duration - cuts[ cuts.length - 1 ].time;
			assert.ok( tailDuration <= maxHoldSeconds + 1e-9, `${ selectionMode }: tail ${ tailDuration } > maxHold=${ maxHoldSeconds }` );

			// EXPLAINER_BEAT must genuinely trigger cuts on real audio transients (not just maxHold fallback)
			assert.ok( beatTriggeredCount >= Math.floor( ( cuts.length - 1 ) * 0.75 ), `${ selectionMode }: expected beat-triggered cuts, got ${ beatTriggeredCount }/${ cuts.length - 1 }` );

			// 100% deterministic replay with identical seed
			const cutsReplay = autoCutToAudio( driver, cameraIds, {
				startTime: 0,
				endTime: duration,
				stepSeconds: 1 / 30,
				onsetThreshold: 0.35,
				minHoldSeconds,
				maxHoldSeconds,
				selectionMode,
				seed: 1337,
				transition: CUT_TRANSITIONS.CROSSFADE,
				transitionDuration: 0.25
			} );
			assert.deepEqual( cuts, cutsReplay, `${ selectionMode }: identical options and seed must be bit-for-bit identical` );

		}

		// Verify ROUND_ROBIN cycles cleanly through cameraIds
		const rrCuts = autoCutToAudio( driver, cameraIds, {
			selectionMode: 'ROUND_ROBIN',
			minHoldSeconds: 1.2,
			maxHoldSeconds: 4.0
		} );

		for ( let i = 0; i < rrCuts.length; i ++ ) {

			assert.equal( rrCuts[ i ].cameraId, cameraIds[ i % cameraIds.length ] );

		}

		// Verify SEEDED_NO_REPEAT changes camera order across different seeds while remaining deterministic
		const seedA = autoCutToAudio( driver, cameraIds, { selectionMode: 'SEEDED_NO_REPEAT', seed: 101 } );
		const seedB = autoCutToAudio( driver, cameraIds, { selectionMode: 'SEEDED_NO_REPEAT', seed: 909 } );
		assert.deepEqual( seedA.map( ( c ) => c.time ), seedB.map( ( c ) => c.time ), 'Beat cut timestamps should remain identical across camera seeds' );
		assert.notDeepEqual( seedA.map( ( c ) => c.cameraId ), seedB.map( ( c ) => c.cameraId ), 'Different seeds should pick different camera sequences' );

		// End-to-end: autoCutToAudio -> MultiCamSwitcher.setCuts -> toShotManifest -> validateShotManifest
		const { camWide, camMedium, camClose, camOverhead } = makeCameraRigSet();
		const switcher = new MultiCamSwitcher( { fps: 30 } )
			.addCamera( 'wide', camWide )
			.addCamera( 'medium', camMedium )
			.addCamera( 'close', camClose )
			.addCamera( 'overhead', camOverhead )
			.setCuts( rrCuts );

		const manifest = switcher.toShotManifest( duration, { name: 'Explainer Beat Auto-Edit' } );
		const validation = validateShotManifest( manifest );
		assert.equal( validation.valid, true );
		assert.equal( manifest.durationInFrames, Math.round( duration * 30 ) );

	} );

	it( 'enforces maxHoldSeconds gracefully on completely silent tracks', () => {

		const sampleRate = 44100;
		const silent = new Float32Array( sampleRate * 10 ); // 10 seconds of silence
		const wav = encodeWavBuffer( silent, sampleRate, 16 );
		const driver = AudioReactiveDriver.fromWavBuffer( wav, { hopFps: 30 } );

		const cuts = autoCutToAudio( driver, [ 'camA', 'camB' ], {
			minHoldSeconds: 1.0,
			maxHoldSeconds: 3.0,
			onsetThreshold: 0.4,
			selectionMode: 'ROUND_ROBIN'
		} );

		// Expected forced cuts at 0, 3, 6, 9
		assert.equal( cuts.length, 4 );
		assertClose( cuts[ 0 ].time, 0.0, 1e-6 );
		assertClose( cuts[ 1 ].time, 3.0, 1e-6 );
		assertClose( cuts[ 2 ].time, 6.0, 1e-6 );
		assertClose( cuts[ 3 ].time, 9.0, 1e-6 );
		assert.deepEqual( cuts.map( ( c ) => c.cameraId ), [ 'camA', 'camB', 'camA', 'camB' ] );

	} );

	it( 'supports ENERGY_WEIGHTED cameraWeights, zero minHoldSeconds, and rejects empty EDL manifest export', () => {

		const synth = generateSynthTrack( {
			style: 'CINEMA_PULSE',
			duration: 6.0,
			bpm: 120,
			sampleRate: 44100,
			seed: 19
		} );
		const driver = AudioReactiveDriver.fromWavBuffer( synth.wavBuffer, { hopFps: 60 } );

		const weighted = autoCutToAudio( driver, [ 'wide', 'medium', 'close' ], {
			minHoldSeconds: 0.45,
			maxHoldSeconds: 2.0,
			onsetThreshold: 0.35,
			selectionMode: 'ENERGY_WEIGHTED',
			cameraWeights: { wide: 0.2, medium: 1.0, close: 5.0 },
			seed: 42
		} );

		assert.ok( weighted.length >= 4 );

		for ( let i = 1; i < weighted.length; i ++ ) {

			assert.notEqual( weighted[ i ].cameraId, weighted[ i - 1 ].cameraId );

		}

		// minHoldSeconds = 0 must advance cleanly without stalling on a repeated peak
		const rapid = autoCutToAudio( driver, [ 'wide', 'close' ], {
			minHoldSeconds: 0,
			maxHoldSeconds: 1.5,
			onsetThreshold: 0.5,
			stepSeconds: 1 / 30
		} );
		assert.ok( rapid.length >= 4 );

		for ( let i = 1; i < rapid.length; i ++ ) {

			assert.ok( rapid[ i ].time > rapid[ i - 1 ].time );
			assert.notEqual( rapid[ i ].cameraId, rapid[ i - 1 ].cameraId );

		}

		// Empty EDL cannot compile into a valid ShotManifest
		const emptySwitcher = new MultiCamSwitcher();
		assert.throws( () => emptySwitcher.toShotManifest( 5.0 ), /no cuts/i );

	} );

} );

describe( 'Rusty3JS MultiCamSwitcher — JSON Serialization Round-Trip', () => {

	it( 'toJSON() and MultiCamSwitcher.fromJSON() perform a lossless round-trip with object and Map registries', () => {

		const { camWide, camMedium, camClose } = makeCameraRigSet();
		const original = new MultiCamSwitcher( {
			fps: 24,
			defaultTransition: CUT_TRANSITIONS.CROSSFADE,
			defaultTransitionDuration: 0.35
		} );

		original
			.addCamera( 'wide', camWide, { role: 'master', lens: '24mm' } )
			.addCamera( 'medium', camMedium, { role: 'two_shot', lens: '50mm' } )
			.addCamera( 'close', camClose, { role: 'hero', lens: '85mm' } )
			.addCut( 0.0, 'wide', { transition: CUT_TRANSITIONS.CUT, label: 'Intro', meta: { cue: 'A1' } } )
			.addCut( 2.5, 'medium', { label: 'Verse', triggerEnergy: 0.72, meta: { cue: 'B2' } } )
			.addCut( 5.25, 'close', { transition: CUT_TRANSITIONS.WHIP_PAN, transitionDuration: 0.4, label: 'Drop', triggerEnergy: 0.94 } );

		const jsonObj = original.toJSON();
		const jsonStr = JSON.stringify( jsonObj );

		// Round-trip from serialized JSON string + plain object camera registry
		const restoredFromObjReg = MultiCamSwitcher.fromJSON( jsonStr, {
			wide: camWide,
			medium: camMedium,
			close: camClose
		} );

		assert.deepEqual( restoredFromObjReg.toJSON(), jsonObj );
		assert.deepEqual( restoredFromObjReg.getCuts(), original.getCuts() );
		assert.deepEqual( restoredFromObjReg.listCameras(), original.listCameras() );
		assert.deepEqual( restoredFromObjReg.getCameraMeta( 'wide' ), original.getCameraMeta( 'wide' ) );

		// Evaluate at multiple timestamps including transition windows
		const probeTimes = [ 0.0, 1.2, 2.3, 2.5, 4.9, 5.1, 5.25, 7.0 ];

		for ( let i = 0; i < probeTimes.length; i ++ ) {

			assert.deepEqual(
				restoredFromObjReg.evaluate( probeTimes[ i ] ),
				original.evaluate( probeTimes[ i ] ),
				`Restored evaluate(${ probeTimes[ i ] }) must match original exactly`
			);

		}

		// Round-trip with Map camera registry
		const mapReg = new Map( [
			[ 'wide', camWide ],
			[ 'medium', camMedium ],
			[ 'close', camClose ]
		] );
		const restoredFromMap = MultiCamSwitcher.fromJSON( jsonObj, mapReg );
		assert.deepEqual( restoredFromMap.toJSON(), jsonObj );
		assert.strictEqual( restoredFromMap.getCamera( 'close' ), camClose );

		// Round-trip without camera registry still preserves full EDL cleanly
		const unbound = MultiCamSwitcher.fromJSON( jsonObj );
		assert.deepEqual( unbound.getCuts(), original.getCuts() );
		assert.equal( unbound.evaluate( 2.6 ).activeCameraId, 'medium' );
		assert.equal( unbound.evaluate( 2.6 ).activeCamera, null );

	} );

} );
