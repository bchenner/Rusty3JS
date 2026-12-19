import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	Box3,
	BoxGeometry,
	Color,
	DataTexture,
	MathUtils,
	Mesh,
	MeshBasicMaterial,
	PerspectiveCamera,
	Vector2,
	Vector3,
	WebGPUCoordinateSystem
} from 'three/webgpu';
import { float, int, texture, uniform, vec4 } from 'three/tsl';

import { generateCode } from '../unit/tsl/code.js';
import { CineCamera } from '../../examples/jsm/cine/CineCamera.js';
import {
	SHOT_SIZES,
	CAMERA_MOVE_TYPES,
	frameSubject,
	createCameraMove
} from '../../examples/jsm/cine/DirectorPresets.js';
import {
	TransitionNode,
	TRANSITION_TYPES,
	shotTransition,
	transition
} from '../../examples/jsm/tsl/display/TransitionNode.js';
import {
	LensEffectsNode,
	lensEffects
} from '../../examples/jsm/tsl/display/LensEffectsNode.js';
import { cinePost } from '../../examples/jsm/tsl/display/CinePostNode.js';

function assertClose( actual, expected, eps = 1e-5, message ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, eps=${ eps }`
	);

}

function createMockWebGPURenderer() {

	return {
		backend: {
			isWebGPUBackend: true,
			compatibilityMode: false,
			utils: {
				getTextureSampleData: () => ( { primarySamples: 1 } )
			}
		},
		coordinateSystem: WebGPUCoordinateSystem,
		reversedDepthBuffer: false,
		debug: { diagnostics: { keywords: false } }
	};

}

function createDummyTexture() {

	const tex = new DataTexture( new Uint8Array( 2 * 2 * 4 ), 2, 2 );
	tex.needsUpdate = true;
	return tex;

}

function createHeroMesh( width = 0.6, height = 1.8, depth = 0.4, pos = new Vector3( 0, 0.9, 0 ) ) {

	const mesh = new Mesh( new BoxGeometry( width, height, depth ), new MeshBasicMaterial() );
	mesh.position.copy( pos );
	mesh.updateMatrixWorld( true );
	return mesh;

}

function projectPointNDC( point, camera ) {

	return point.clone().project( camera );

}

describe( 'DirectorPresets — SHOT_SIZES & frameSubject', () => {

	const EXPECTED_SHOT_KEYS = [
		'EXTREME_CLOSE_UP',
		'CLOSE_UP',
		'MEDIUM_CLOSE_UP',
		'MEDIUM',
		'MEDIUM_WIDE',
		'WIDE',
		'ESTABLISHING',
		'LOW_ANGLE_HERO',
		'HIGH_ANGLE',
		'OVER_THE_SHOULDER',
		'TWO_SHOT',
		'DUTCH_TILT'
	];

	it( 'exports frozen SHOT_SIZES catalog with all 12 cinema framing presets and codes', () => {

		assert.strictEqual( Object.isFrozen( SHOT_SIZES ), true );
		assert.deepStrictEqual( Object.keys( SHOT_SIZES ), EXPECTED_SHOT_KEYS );

		for ( const key of EXPECTED_SHOT_KEYS ) {

			const preset = SHOT_SIZES[ key ];
			assert.strictEqual( Object.isFrozen( preset ), true );
			assert.strictEqual( preset.name, key );
			assert.ok( typeof preset.code === 'string' && preset.code.length > 0 );
			assert.ok( preset.frameFraction > 0 && preset.frameFraction <= 1.0 );
			assert.ok( preset.focalLength >= 14 && preset.focalLength <= 200 );
			assert.ok( preset.verticalAnchor >= 0 && preset.verticalAnchor <= 1 );

		}

		// Monotonic tightening from ESTABLISHING -> EXTREME_CLOSE_UP
		assert.ok( SHOT_SIZES.ESTABLISHING.frameFraction < SHOT_SIZES.WIDE.frameFraction );
		assert.ok( SHOT_SIZES.WIDE.frameFraction < SHOT_SIZES.MEDIUM_WIDE.frameFraction );
		assert.ok( SHOT_SIZES.MEDIUM_WIDE.frameFraction < SHOT_SIZES.MEDIUM.frameFraction );
		assert.ok( SHOT_SIZES.MEDIUM.frameFraction < SHOT_SIZES.MEDIUM_CLOSE_UP.frameFraction );
		assert.ok( SHOT_SIZES.MEDIUM_CLOSE_UP.frameFraction < SHOT_SIZES.CLOSE_UP.frameFraction );
		assert.ok( SHOT_SIZES.CLOSE_UP.frameFraction < SHOT_SIZES.EXTREME_CLOSE_UP.frameFraction );

	} );

	it( 'frames CLOSE_UP, MEDIUM, WIDE, TWO_SHOT, and DUTCH_TILT with exact projected NDC height and CineCamera focusDistance', () => {

		const cam = new CineCamera( {
			sensorPreset: 'FULL_FRAME',
			focalLength: 50,
			aspect: 16 / 9,
			focusBreathing: 0.2
		} );
		const hero = createHeroMesh( 0.6, 1.8, 0.4, new Vector3( 1, 0.9, - 2 ) );

		// Verify exact vertical NDC height and headroom on level shots
		for ( const key of [ 'CLOSE_UP', 'MEDIUM', 'WIDE' ] ) {

			const preset = SHOT_SIZES[ key ];
			const res = frameSubject( cam, hero, { shotSize: key } );

			const center = res.subjectBox.getCenter( new Vector3() );
			const topPoint = new Vector3( center.x, res.subjectBox.max.y, center.z );
			const botPoint = new Vector3( center.x, res.subjectBox.min.y, center.z );

			const topNDC = projectPointNDC( topPoint, cam );
			const botNDC = projectPointNDC( botPoint, cam );
			const projectedFraction = ( topNDC.y - botNDC.y ) * 0.5;
			const actualHeadroom = ( 1.0 - topNDC.y ) * 0.5;

			assertClose( projectedFraction, preset.frameFraction, 1e-4, `${ key } projected NDC height fraction` );
			assertClose( actualHeadroom, preset.headroom, 1e-4, `${ key } headroom` );
			assertClose( cam.focusDistance, res.focusDistance, 1e-6, `${ key } updates CineCamera.focusDistance` );
			assertClose( res.position.distanceTo( res.target ), res.distance, 1e-6, `${ key } camera-to-target distance` );

		}

		// Verify short-code alias lookup ('CU' === 'CLOSE_UP')
		const resCode = frameSubject( cam, hero, { shotSize: 'CU' } );
		const resFull = frameSubject( cam, hero, { shotSize: 'CLOSE_UP' } );
		assertClose( resCode.distance, resFull.distance, 1e-9, 'Short code CU matches CLOSE_UP' );

		// Verify TWO_SHOT with array of two Object3Ds
		const actorA = createHeroMesh( 0.5, 1.8, 0.4, new Vector3( - 0.8, 0.9, 0 ) );
		const actorB = createHeroMesh( 0.5, 1.6, 0.4, new Vector3( 0.8, 0.8, 0 ) );
		const twoShotRes = frameSubject( cam, [ actorA, actorB ], { shotSize: 'TWO_SHOT' } );

		const tsCenter = twoShotRes.subjectBox.getCenter( new Vector3() );
		const tsTopNDC = projectPointNDC( new Vector3( tsCenter.x, twoShotRes.subjectBox.max.y, tsCenter.z ), cam );
		const tsBotNDC = projectPointNDC( new Vector3( tsCenter.x, twoShotRes.subjectBox.min.y, tsCenter.z ), cam );
		assertClose( ( tsTopNDC.y - tsBotNDC.y ) * 0.5, SHOT_SIZES.TWO_SHOT.frameFraction, 1e-4, 'TWO_SHOT projected NDC height' );

		// Both actors should lie cleanly inside horizontal frustum [-1, 1]
		const actorANDC = projectPointNDC( actorA.position, cam );
		const actorBNDC = projectPointNDC( actorB.position, cam );
		assert.ok( actorANDC.x > - 1 && actorANDC.x < 0, 'Actor A sits on left half of TWO_SHOT' );
		assert.ok( actorBNDC.x > 0 && actorBNDC.x < 1, 'Actor B sits on right half of TWO_SHOT' );

		// Verify DUTCH_TILT framing & camera roll
		const dutchRes = frameSubject( cam, hero, { shotSize: 'DUTCH_TILT' } );
		const dCenter = dutchRes.subjectBox.getCenter( new Vector3() );
		const dTopNDC = projectPointNDC( new Vector3( dCenter.x, dutchRes.subjectBox.max.y, dCenter.z ), cam );
		const dBotNDC = projectPointNDC( new Vector3( dCenter.x, dutchRes.subjectBox.min.y, dCenter.z ), cam );
		const dVertSpan = ( dTopNDC.y - dBotNDC.y ) * 0.5;
		const dScreenHeightSpan = Math.hypot( ( dTopNDC.x - dBotNDC.x ) * cam.aspect, dTopNDC.y - dBotNDC.y ) * 0.5;
		assertClose( dScreenHeightSpan, SHOT_SIZES.DUTCH_TILT.frameFraction, 0.01, 'DUTCH_TILT screen-space subject span' );
		assert.ok( Math.abs( dVertSpan - SHOT_SIZES.DUTCH_TILT.frameFraction ) < 0.04, 'DUTCH_TILT vertical NDC span within roll tolerance' );

		// Confirm non-zero camera roll angle around optical axis
		const camRightWorld = new Vector3( 1, 0, 0 ).applyQuaternion( cam.quaternion );
		const rollAngleDeg = MathUtils.RAD2DEG * Math.asin( MathUtils.clamp( camRightWorld.y, - 1, 1 ) );
		assertClose( Math.abs( rollAngleDeg ), Math.abs( SHOT_SIZES.DUTCH_TILT.dutchRollDeg ), 0.5, 'DUTCH_TILT roll angle' );

		// Verify ruleOfThirdsX horizontal placement & direct Box3 input
		const box = new Box3( new Vector3( - 0.5, 0, - 0.5 ), new Vector3( 0.5, 2.0, 0.5 ) );
		frameSubject( cam, box, { shotSize: 'MEDIUM', ruleOfThirdsX: 1.0, headroom: 0.12 } );
		const rightThirdNDC = projectPointNDC( new Vector3( 0, 1.0, 0 ), cam );
		assertClose( rightThirdNDC.x, 1 / 3, 1e-4, 'ruleOfThirdsX = +1 aligns subject to right third (+1/3 NDC)' );

		frameSubject( cam, box, { shotSize: 'MEDIUM', ruleOfThirdsX: - 1.0, headroom: 0.12 } );
		const leftThirdNDC = projectPointNDC( new Vector3( 0, 1.0, 0 ), cam );
		assertClose( leftThirdNDC.x, - 1 / 3, 1e-4, 'ruleOfThirdsX = -1 aligns subject to left third (-1/3 NDC)' );

		// Unknown shotSize throws
		assert.throws( () => frameSubject( cam, hero, { shotSize: 'INVALID_SHOT' } ) );

	} );

} );

describe( 'DirectorPresets — createCameraMove (all 7 cinema moves)', () => {

	it( 'supports dollyIn and dollyOut with smooth rail distances, continuous rack focus, and pure-time determinism', () => {

		assert.deepStrictEqual( CAMERA_MOVE_TYPES, [
			'dollyIn',
			'dollyOut',
			'orbitArc',
			'craneReveal',
			'pushInTrack',
			'whipPan',
			'dollyZoom'
		] );

		const cam = new CineCamera( { focalLength: 50, aspect: 16 / 9 } );
		const hero = createHeroMesh( 0.6, 1.8, 0.4, new Vector3( 0, 0.9, 0 ) );
		const center = new Vector3( 0, 0.9, 0 );

		// dollyIn: distance strictly decreases
		const moveIn = createCameraMove( cam, hero, 'dollyIn', {
			startShotSize: 'WIDE',
			endShotSize: 'CLOSE_UP',
			duration: 2.0
		} );
		assert.strictEqual( moveIn.moveType, 'dollyIn' );
		assert.strictEqual( moveIn.duration, 2.0 );
		assert.ok( moveIn.rig );

		moveIn.evaluate( 0 );
		const d0 = cam.position.distanceTo( center );
		assertClose( cam.focusDistance, d0, 1e-4, 'dollyIn rack focus at t=0' );

		moveIn.evaluate( 1.0 );
		const dMid = cam.position.distanceTo( center );
		const midPos = cam.position.clone();
		assertClose( cam.focusDistance, dMid, 1e-4, 'dollyIn rack focus at t=1' );

		moveIn.evaluate( 2.0 );
		const dEnd = cam.position.distanceTo( center );
		assertClose( cam.focusDistance, dEnd, 1e-4, 'dollyIn rack focus at t=2' );
		assert.ok( d0 > dMid && dMid > dEnd, 'dollyIn moves strictly closer to subject' );

		// Pure-time determinism check
		moveIn.evaluate( 1.0 );
		assert.strictEqual( cam.position.x, midPos.x );
		assert.strictEqual( cam.position.y, midPos.y );
		assert.strictEqual( cam.position.z, midPos.z );

		// dollyOut: distance strictly increases
		const moveOut = createCameraMove( cam, hero, 'dollyOut', {
			startShotSize: 'CLOSE_UP',
			endShotSize: 'WIDE',
			duration: 2.0
		} );
		moveOut.evaluate( 0 );
		const outStart = cam.position.distanceTo( center );
		moveOut.evaluate( 2.0 );
		const outEnd = cam.position.distanceTo( center );
		assert.ok( outEnd > outStart, 'dollyOut pulls back away from subject' );

	} );

	it( 'supports orbitArc, craneReveal, pushInTrack, and whipPan choreography', () => {

		const cam = new CineCamera( { focalLength: 35, aspect: 16 / 9 } );
		const hero = createHeroMesh( 0.6, 1.8, 0.4, new Vector3( 0, 0.9, 0 ) );
		const center = new Vector3( 0, 0.9, 0 );

		// 1. orbitArc
		const orbit = createCameraMove( cam, hero, 'orbitArc', {
			arcDeg: 90,
			elevationRiseDeg: 15,
			duration: 4.0
		} );
		orbit.evaluate( 0 );
		const oStart = cam.position.clone().sub( center );
		const az0 = MathUtils.RAD2DEG * Math.atan2( oStart.x, oStart.z );
		const y0 = cam.position.y;

		orbit.evaluate( 4.0 );
		const oEnd = cam.position.clone().sub( center );
		const az1 = MathUtils.RAD2DEG * Math.atan2( oEnd.x, oEnd.z );
		assertClose( az1 - az0, 90, 0.5, 'orbitArc sweeps 90 degrees' );
		assert.ok( cam.position.y > y0 + 0.5, 'orbitArc elevation rises smoothly' );

		// 2. craneReveal (uses CameraRig 'crane' mode)
		const crane = createCameraMove( cam, hero, 'craneReveal', { duration: 3.0 } );
		assert.strictEqual( crane.rig.mode, 'crane' );
		crane.evaluate( 0 );
		const craneStartY = cam.position.y;
		const craneStartDist = cam.position.distanceTo( center );
		crane.evaluate( 3.0 );
		const craneEndY = cam.position.y;
		const craneEndDist = cam.position.distanceTo( center );
		assert.ok( craneEndY > craneStartY + 1.0, 'craneReveal sweeps upward' );
		assert.ok( craneEndDist > craneStartDist, 'craneReveal pulls boom outward' );

		// 3. pushInTrack (lateral trucking keeping subject locked on rule-of-thirds)
		const track = createCameraMove( cam, hero, 'pushInTrack', {
			ruleOfThirdsX: - 0.75,
			duration: 3.0
		} );
		track.evaluate( 0 );
		const trackStartPos = cam.position.clone();
		const trackStartDist = trackStartPos.distanceTo( center );
		for ( const frac of [ 0, 0.25, 0.5, 0.75, 1.0 ] ) {

			track.evaluate( frac * track.duration );
			const subjNDC = projectPointNDC( center, cam );
			assertClose( subjNDC.x, - 0.75 / 3, 0.03, `pushInTrack keeps subject on rule-of-thirds at frac=${ frac }` );

		}

		const trackEndPos = cam.position.clone();
		assert.ok( Math.abs( trackEndPos.x - trackStartPos.x ) > 0.5, 'pushInTrack moves laterally' );
		assert.ok( trackEndPos.distanceTo( center ) < trackStartDist, 'pushInTrack pushes closer' );

		// 4. whipPan (fast S-curve swish from fromTarget to toTarget)
		const whipPos = new Vector3( 0, 1, 0 );
		const fromTarget = new Vector3( - 3, 1, - 5 );
		const toTarget = new Vector3( 3, 1, - 5 );
		const whip = createCameraMove( cam, hero, 'whipPan', {
			position: whipPos,
			fromTarget,
			toTarget,
			duration: 0.6
		} );

		whip.evaluate( 0 );
		const fwdStart = new Vector3( 0, 0, - 1 ).applyQuaternion( cam.quaternion );
		assertClose( fwdStart.dot( fromTarget.clone().sub( whipPos ).normalize() ), 1.0, 1e-4, 'whipPan starts aimed at fromTarget' );

		whip.evaluate( 0.6 );
		const fwdEnd = new Vector3( 0, 0, - 1 ).applyQuaternion( cam.quaternion );
		assertClose( fwdEnd.dot( toTarget.clone().sub( whipPos ).normalize() ), 1.0, 1e-4, 'whipPan ends aimed at toTarget' );

		// Angular velocity at midpoint must be much faster than near endpoints (steep S-curve for motion blur)
		const dt = 0.01;
		whip.evaluate( 0.02 );
		const qEdgeA = cam.quaternion.clone();
		whip.evaluate( 0.02 + dt );
		const edgeSpeed = qEdgeA.angleTo( cam.quaternion ) / dt;

		whip.evaluate( 0.3 - dt * 0.5 );
		const qMidA = cam.quaternion.clone();
		whip.evaluate( 0.3 + dt * 0.5 );
		const midSpeed = qMidA.angleTo( cam.quaternion ) / dt;

		assert.ok( midSpeed > edgeSpeed * 5, `whipPan peak midpoint speed (${ midSpeed }) >> edge speed (${ edgeSpeed })` );

		// Unknown moveType throws
		assert.throws( () => createCameraMove( cam, hero, 'invalidMove' ) );

	} );

	it( 'preserves exact Hitchcock Vertigo dollyZoom screen-height invariant (< 1e-4) from 24mm to 85mm', () => {

		const cam = new CineCamera( {
			sensorPreset: 'FULL_FRAME',
			focalLength: 50,
			aspect: 16 / 9,
			focusBreathing: 0.15
		} );
		const subjectHeight = 1.8;
		const hero = createHeroMesh( 0.6, subjectHeight, 0.4, new Vector3( 0, 0.9, 0 ) );
		const center = new Vector3( 0, 0.9, 0 );
		const topPt = new Vector3( 0, subjectHeight, 0 );
		const botPt = new Vector3( 0, 0, 0 );

		// Test 1: Standard MEDIUM framing with focusBreathing active
		const vertigo = createCameraMove( cam, hero, 'dollyZoom', {
			startFocalLength: 24,
			endFocalLength: 85,
			shotSize: 'MEDIUM',
			duration: 1.0
		} );

		const samples = [ 0, 0.25, 0.5, 0.75, 1.0 ];
		const ndcHeights = [];
		const analyticFractions = [];
		const focalLengths = [];
		const distances = [];

		for ( const t of samples ) {

			vertigo.evaluate( t );

			// Perpendicular depth from camera plane to subject vertical plane along optical axis
			const forward = new Vector3( 0, 0, - 1 ).applyQuaternion( cam.quaternion );
			const zDepth = center.clone().sub( cam.position ).dot( forward );
			const vfovRad = MathUtils.DEG2RAD * cam.getEffectiveFOV();
			const analyticFrac = subjectHeight / ( 2 * zDepth * Math.tan( 0.5 * vfovRad ) );

			const topNDC = projectPointNDC( topPt, cam );
			const botNDC = projectPointNDC( botPt, cam );
			const ndcHeightFrac = ( topNDC.y - botNDC.y ) * 0.5;

			focalLengths.push( cam.focalLength );
			distances.push( zDepth );
			analyticFractions.push( analyticFrac );
			ndcHeights.push( ndcHeightFrac );

		}

		// Focal length sweeps cleanly 24mm -> 85mm and camera pulls far back (> 3x)
		assertClose( focalLengths[ 0 ], 24, 1e-6, 'dollyZoom starts at 24mm' );
		assertClose( focalLengths[ 4 ], 85, 1e-6, 'dollyZoom ends at 85mm' );
		assert.ok( distances[ 4 ] > distances[ 0 ] * 3.0, 'dollyZoom pulls back > 3x while zooming in' );

		for ( let i = 0; i < samples.length; i ++ ) {

			assertClose(
				ndcHeights[ i ],
				SHOT_SIZES.MEDIUM.frameFraction,
				1e-4,
				`dollyZoom projected NDC screen height constant at t=${ samples[ i ] }`
			);
			assertClose(
				analyticFractions[ i ],
				analyticFractions[ 0 ],
				1e-4,
				`dollyZoom analytic screen fraction constant at t=${ samples[ i ] }`
			);

		}

		// Test 2: Full-frame subject height (frameFraction = 1.0, headroom = 0) verifying exact
		// angular ratio 2 * atan( H / (2 * dist(t)) ) / vfov(t) === 1.0 to < 1e-4 across 24mm -> 85mm!
		const persp = new PerspectiveCamera( 50, 16 / 9, 0.1, 200 );
		const vertigoFull = createCameraMove( persp, hero, 'dollyZoom', {
			startFocalLength: 24,
			endFocalLength: 85,
			shotSize: 1.0,
			headroom: 0.0,
			duration: 1.0
		} );

		const angularRatios = [];

		for ( const t of samples ) {

			vertigoFull.evaluate( t );
			const dist = persp.position.distanceTo( center );
			const vfovRad = MathUtils.DEG2RAD * persp.getEffectiveFOV();
			const ratio = ( 2 * Math.atan( subjectHeight / ( 2 * dist ) ) ) / vfovRad;
			angularRatios.push( ratio );

		}

		for ( let i = 0; i < samples.length; i ++ ) {

			assertClose(
				angularRatios[ i ],
				angularRatios[ 0 ],
				1e-4,
				`dollyZoom angular height ratio 2*atan(H/(2*d))/vfov constant at t=${ samples[ i ] }`
			);

		}

	} );

} );

describe( 'TransitionNode (WebGPU TSL)', () => {

	it( 'exposes frozen TRANSITION_TYPES, live uniform controls, and validates transitionType', () => {

		assert.strictEqual( Object.isFrozen( TRANSITION_TYPES ), true );
		assert.deepStrictEqual( TRANSITION_TYPES, [
			'dissolve',
			'dipToBlack',
			'wipe',
			'iris',
			'zoomBlur',
			'filmBurn',
			'comicSlash'
		] );

		const fromNode = vec4( 1.0, 0.2, 0.1, 1.0 );
		const toNode = vec4( 0.1, 0.4, 1.0, 1.0 );

		const node = shotTransition( fromNode, toNode, {
			type: 'comicSlash',
			progress: 0.35,
			softness: 0.06,
			angle: Math.PI / 6,
			center: new Vector2( 0.4, 0.6 ),
			dipColor: new Color( 0.05, 0.05, 0.08 ),
			burnColor: [ 2.0, 0.6, 0.1 ],
			slashColor: new Vector3( 1.0, 0.95, 0.8 )
		} );

		assert.ok( node instanceof TransitionNode );
		assert.strictEqual( node.isTransitionNode, true );
		assert.strictEqual( TransitionNode.type, 'TransitionNode' );
		assert.strictEqual( node.transitionType, 'comicSlash' );

		assertClose( node.progress.value, 0.35 );
		assertClose( node.softness.value, 0.06 );
		assertClose( node.angle.value, Math.PI / 6 );
		assertClose( node.center.value.x, 0.4 );
		assertClose( node.center.value.y, 0.6 );
		assertClose( node.dipColor.value.z, 0.08 );
		assertClose( node.burnColor.value.x, 2.0 );
		assertClose( node.slashColor.value.y, 0.95 );

		// Live mutation without rebuild
		node.progress.value = 0.75;
		node.angle.value = - 0.5;
		node.center.value.set( 0.5, 0.5 );
		assertClose( node.progress.value, 0.75 );
		assertClose( node.angle.value, - 0.5 );
		assertClose( node.center.value.x, 0.5 );

		// Default values check
		const defNode = new TransitionNode( fromNode, toNode );
		assert.strictEqual( defNode.transitionType, 'dissolve' );
		assertClose( defNode.progress.value, 0.0 );
		assertClose( defNode.softness.value, 0.08 );
		assertClose( defNode.center.value.x, 0.5 );
		assertClose( defNode.center.value.y, 0.5 );
		assertClose( defNode.burnColor.value.x, 1.8 );
		assertClose( defNode.burnColor.value.y, 0.55 );
		assertClose( defNode.burnColor.value.z, 0.12 );
		assertClose( defNode.slashColor.value.x, 1.0 );
		assertClose( defNode.slashColor.value.y, 0.96 );
		assertClose( defNode.slashColor.value.z, 0.85 );

		assert.throws( () => shotTransition( fromNode, toNode, { type: 'nonExistentTransition' } ) );

	} );

	it( 'compiles ALL 7 TRANSITION_TYPES cleanly to WGSL without pow() NaN hazards', () => {

		const mockRenderer = createMockWebGPURenderer();
		const texA = createDummyTexture();
		const texB = createDummyTexture();

		for ( const type of TRANSITION_TYPES ) {

			const wgsl = generateCode(
				() => shotTransition( texture( texA ), texture( texB ), {
					transitionType: type,
					progress: 0.5,
					angle: 0.4
				} ),
				'wgsl',
				mockRenderer
			);

			assert.ok( typeof wgsl === 'string' && wgsl.length > 80, `${ type } generates non-empty WGSL` );
			assert.ok( ! wgsl.includes( 'pow(' ), `${ type } avoids pow(0, y) NaN hazards` );

		}

		// Verify zoomBlur also works on raw procedural color nodes via convertToTexture
		const wgslZoomProcedural = generateCode(
			() => shotTransition( vec4( 1, 0, 0, 1 ), vec4( 0, 0, 1, 1 ), {
				type: 'zoomBlur',
				progress: 0.5,
				zoomSamples: 6
			} ),
			'wgsl',
			mockRenderer
		);
		assert.ok( wgslZoomProcedural.includes( 'for (' ), 'zoomBlur compiles radial blur loop' );

		// Verify backward compatibility with legacy 6-argument Three.js transition() helper
		const mixTex = createDummyTexture();
		const wgslLegacy = generateCode(
			() => transition( texture( texA ), texture( texB ), texture( mixTex ), uniform( 0.5 ), float( 0.1 ), int( 1 ) ),
			'wgsl',
			mockRenderer
		);
		assert.ok( typeof wgslLegacy === 'string' && wgslLegacy.length > 80, 'Legacy transition() compiles cleanly to WGSL' );

	} );

} );

describe( 'LensEffectsNode (WebGPU TSL)', () => {

	it( 'initializes all 8 optical uniforms with defaults and supports live mutation', () => {

		const input = texture( createDummyTexture() );
		const defLens = lensEffects( input );

		assert.ok( defLens instanceof LensEffectsNode );
		assert.strictEqual( defLens.isLensEffectsNode, true );
		assert.strictEqual( LensEffectsNode.type, 'LensEffectsNode' );

		assertClose( defLens.distortion.value, - 0.04 );
		assertClose( defLens.distortionCubic.value, 0.0 );
		assertClose( defLens.distortionScale.value, 1.0 );
		assertClose( defLens.chromaticAberration.value, 0.004 );
		assertClose( defLens.bloomStrength.value, 0.15 );
		assertClose( defLens.bloomThreshold.value, 1.1 );
		assertClose( defLens.bloomRadius.value, 0.012 );
		assertClose( defLens.edgeMask.value, 1.0 );

		// Custom options + live runtime updates without rebuild
		const custom = lensEffects( input, {
			distortion: - 0.08,
			distortionCubic: 0.01,
			distortionScale: 1.05,
			chromaticAberration: 0.007,
			bloomStrength: 0.25,
			bloomThreshold: 1.25,
			bloomRadius: 0.018,
			edgeMask: 0.85
		} );

		assertClose( custom.distortion.value, - 0.08 );
		assertClose( custom.distortionCubic.value, 0.01 );
		assertClose( custom.distortionScale.value, 1.05 );
		assertClose( custom.chromaticAberration.value, 0.007 );
		assertClose( custom.bloomStrength.value, 0.25 );
		assertClose( custom.bloomThreshold.value, 1.25 );
		assertClose( custom.bloomRadius.value, 0.018 );
		assertClose( custom.edgeMask.value, 0.85 );

		custom.distortion.value = 0.0;
		custom.chromaticAberration.value = 0.002;
		custom.bloomStrength.value = 0.1;
		custom.edgeMask.value = 0.0;
		assertClose( custom.distortion.value, 0.0 );
		assertClose( custom.chromaticAberration.value, 0.002 );
		assertClose( custom.bloomStrength.value, 0.1 );
		assertClose( custom.edgeMask.value, 0.0 );

	} );

	it( 'compiles cleanly to WGSL for texture inputs, procedural nodes, and composed cinePost chains', () => {

		const mockRenderer = createMockWebGPURenderer();
		const colorTex = createDummyTexture();

		const wgslTex = generateCode(
			() => lensEffects( texture( colorTex ), {
				distortion: - 0.05,
				chromaticAberration: 0.005,
				bloomStrength: 0.18
			} ),
			'wgsl',
			mockRenderer
		);
		assert.ok( typeof wgslTex === 'string' && wgslTex.length > 150, 'LensEffectsNode generates valid WGSL' );
		assert.ok( wgslTex.includes( 'smoothstep(' ), 'WGSL includes smooth edgeMask border rolloff' );
		assert.ok( ! wgslTex.includes( 'pow(' ), 'LensEffectsNode avoids pow(0, y) NaN hazards' );

		// Arbitrary upstream expression via convertToTexture
		const wgslExpr = generateCode(
			() => lensEffects( vec4( 1.5, 0.9, 0.4, 1.0 ) ),
			'wgsl',
			mockRenderer
		);
		assert.ok( typeof wgslExpr === 'string' && wgslExpr.length > 150, 'LensEffectsNode converts procedural upstream graph via convertToTexture' );

		// Composed pipeline: lensEffects -> cinePost
		const wgslComposed = generateCode(
			() => cinePost( lensEffects( texture( colorTex ) ), { vignetteIntensity: 0.25, grainIntensity: 0.02 } ),
			'wgsl',
			mockRenderer
		);
		assert.ok( wgslComposed.includes( '0.2126' ) && wgslComposed.includes( 'smoothstep(' ), 'LensEffectsNode composes cleanly into CinePostNode' );

	} );

} );
