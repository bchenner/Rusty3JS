import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	AdditiveBlending,
	CatmullRomCurve3,
	Color,
	Euler,
	MathUtils,
	Mesh,
	MeshBasicMaterial,
	NormalBlending,
	PerspectiveCamera,
	Vector3
} from 'three';

import { buildStylizedCharacter } from '../../examples/jsm/animation/StylizedCharacterBuilder.js';
import { PoseLibrary, STANDARD_POSES } from '../../examples/jsm/animation/PoseLibrary.js';
import { DialogueChoreographer } from '../../examples/jsm/animation/DialogueChoreographer.js';
import { MotionRibbon } from '../../examples/jsm/fx/MotionRibbon.js';

function assertClose( actual, expected, eps = 1e-5, msg = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ msg ? msg + ': ' : '' }expected ${ expected } (±${ eps }), got ${ actual }`
	);

}

function snapshotCharacterRig( rig ) {

	const boneNames = Object.keys( rig.bones ).filter( ( k ) => ! Array.isArray( rig.bones[ k ] ) );
	const bones = {};

	for ( let i = 0; i < boneNames.length; i ++ ) {

		const key = boneNames[ i ];
		const b = rig.bones[ key ];
		bones[ key ] = {
			px: b.position.x,
			py: b.position.y,
			pz: b.position.z,
			qx: b.quaternion.x,
			qy: b.quaternion.y,
			qz: b.quaternion.z,
			qw: b.quaternion.w
		};

	}

	return {
		bones,
		jawRotX: rig.bones.jaw.rotation.x,
		lidLRotX: rig.face.lidL.rotation.x,
		lidRRotX: rig.face.lidR.rotation.x,
		browLY: rig.face.browL.position.y,
		browRY: rig.face.browR.position.y,
		pupilLX: rig.face.pupilL.position.x,
		pupilLY: rig.face.pupilL.position.y
	};

}

function getSegmentWidth( ribbon, segmentIndex ) {

	const pos = ribbon.geometry.attributes.position.array;
	const v0 = segmentIndex * 6;
	const v1 = v0 + 3;
	const dx = pos[ v0 ] - pos[ v1 ];
	const dy = pos[ v0 + 1 ] - pos[ v1 + 1 ];
	const dz = pos[ v0 + 2 ] - pos[ v1 + 2 ];
	return Math.hypot( dx, dy, dz );

}

// ---------------------------------------------------------------------------
// 1. DialogueChoreographer
// ---------------------------------------------------------------------------

describe( 'DialogueChoreographer', () => {

	it( 'drives speaker jaw opening on voiced syllables while keeping silent listener jaw neutral', () => {

		const host = buildStylizedCharacter( { archetype: 'EXPLAINER_HOST', name: 'Host' } );
		const guest = buildStylizedCharacter( { archetype: 'HERO_STYLIZED', name: 'Guest' } );

		host.root.position.set( - 1.1, 0, 0 );
		host.root.rotation.y = Math.PI * 0.25;
		guest.root.position.set( 1.1, 0, 0 );
		guest.root.rotation.y = - Math.PI * 0.25;

		const beats = [
			{
				actor: 'host',
				start: 0.0,
				duration: 2.0,
				text: 'Welcome back everyone, today we build deterministic studio characters!',
				emotion: 'confident',
				pose: 'PRESENTING_RIGHT'
			},
			{
				actor: 'guest',
				start: 2.0,
				duration: 2.0,
				text: 'Amazing! Every frame stays reproducible across arbitrary timeline seeks.',
				emotion: 'confident',
				pose: 'POINTING'
			}
		];

		const choreographer = new DialogueChoreographer( { host, guest }, beats, {
			poseTransitionSeconds: 0.35,
			headTurnStrength: 0.55,
			seed: 42
		} );

		assertClose( choreographer.getTotalDuration(), 4.0, 1e-6 );
		assert.strictEqual( choreographer.getActiveBeatAt( - 0.1 ), null );
		assert.strictEqual( choreographer.getActiveBeatAt( 0.8 ).actor, 'host' );
		assert.strictEqual( choreographer.getActiveBeatAt( 2.8 ).actor, 'guest' );
		assert.strictEqual( choreographer.getActiveBeatAt( 4.0 ), null );

		// Beat 0: host speaks, guest listens silently
		let maxHostJawBeat0 = 0;

		for ( let t = 0.2; t <= 1.8; t += 0.1 ) {

			const res = choreographer.evaluate( t );
			assert.strictEqual( res.speakingActorId, 'host' );
			assert.strictEqual( res.actorStates.host.isSpeaking, true );
			assert.strictEqual( res.actorStates.guest.isSpeaking, false );

			if ( host.bones.jaw.rotation.x > maxHostJawBeat0 ) {

				maxHostJawBeat0 = host.bones.jaw.rotation.x;

			}

			assertClose( guest.bones.jaw.rotation.x, 0, 1e-6, `Silent listener guest jaw should be neutral at t=${ t.toFixed( 2 ) }` );

		}

		assert.ok( maxHostJawBeat0 > 0.08, `Expected speaking host jaw to open significantly, got max ${ maxHostJawBeat0 }` );

		// Beat 1: guest speaks, host listens silently
		let maxGuestJawBeat1 = 0;

		for ( let t = 2.2; t <= 3.8; t += 0.1 ) {

			const res = choreographer.evaluate( t );
			assert.strictEqual( res.speakingActorId, 'guest' );
			assert.strictEqual( res.actorStates.guest.isSpeaking, true );
			assert.strictEqual( res.actorStates.host.isSpeaking, false );

			if ( guest.bones.jaw.rotation.x > maxGuestJawBeat1 ) {

				maxGuestJawBeat1 = guest.bones.jaw.rotation.x;

			}

			assertClose( host.bones.jaw.rotation.x, 0, 1e-6, `Silent listener host jaw should be neutral at t=${ t.toFixed( 2 ) }` );

		}

		assert.ok( maxGuestJawBeat1 > 0.08, `Expected speaking guest jaw to open significantly, got max ${ maxGuestJawBeat1 }` );

		host.dispose();
		guest.dispose();

	} );

	it( 'rotates listener neck/head toward active speaker, switches gaze direction across turns, and respects ±40° anatomical clamp', () => {

		const host = buildStylizedCharacter( { archetype: 'EXPLAINER_HOST', name: 'Host' } );
		const guest = buildStylizedCharacter( { archetype: 'HERO_STYLIZED', name: 'Guest' } );
		const moderator = buildStylizedCharacter( { archetype: 'CHIBI_MASCOT', name: 'Moderator' } );

		// Host on left angled slightly toward guest, guest on right angled slightly toward host,
		// moderator centered facing +Z so gaze literally flips left/right when speaker alternates.
		host.root.position.set( - 1.2, 0, 0 );
		host.root.rotation.y = Math.PI * 0.25;

		guest.root.position.set( 1.2, 0, 0 );
		guest.root.rotation.y = - Math.PI * 0.25;

		moderator.root.position.set( 0, 0, - 0.8 );
		moderator.root.rotation.y = 0;

		const beats = [
			{
				actor: 'host',
				start: 0.0,
				duration: 2.0,
				text: 'First I will explain the architecture clearly.',
				pose: 'IDLE_RELAXED'
			},
			{
				actor: 'guest',
				start: 2.0,
				duration: 2.0,
				text: 'And now I will respond from the opposite side!',
				pose: 'IDLE_RELAXED'
			}
		];

		const choreographer = new DialogueChoreographer(
			{ host, guest, moderator },
			beats,
			{ poseTransitionSeconds: 0.3, headTurnStrength: 0.65, seed: 77 }
		);

		const eulerNeck = new Euler( 0, 0, 0, 'YXZ' );
		const eulerHead = new Euler( 0, 0, 0, 'YXZ' );

		// During Beat 0 (host speaking): guest turns right (-yaw) toward host; moderator turns right (-yaw) toward host
		const res0 = choreographer.evaluate( 1.0 );
		eulerNeck.setFromQuaternion( guest.bones.neck.quaternion, 'YXZ' );
		eulerHead.setFromQuaternion( guest.bones.head.quaternion, 'YXZ' );
		const guestTotalYaw0 = eulerNeck.y + eulerHead.y;

		assert.ok( guestTotalYaw0 < - 0.15, `Guest should rotate neck+head right (-Y) toward host, got ${ guestTotalYaw0 }` );
		assert.ok( res0.actorStates.guest.gazeYaw < - 0.15 );
		assert.strictEqual( res0.actorStates.guest.gazeTargetActorId, 'host' );

		eulerNeck.setFromQuaternion( moderator.bones.neck.quaternion, 'YXZ' );
		eulerHead.setFromQuaternion( moderator.bones.head.quaternion, 'YXZ' );
		const modYawBeat0 = eulerNeck.y + eulerHead.y;
		assert.ok( modYawBeat0 < - 0.2, `Moderator should look right (-Y) toward host, got ${ modYawBeat0 }` );

		// During Beat 1 (guest speaking): host turns left (+yaw) toward guest; moderator flips left (+yaw) toward guest
		const res1 = choreographer.evaluate( 3.0 );
		eulerNeck.setFromQuaternion( host.bones.neck.quaternion, 'YXZ' );
		eulerHead.setFromQuaternion( host.bones.head.quaternion, 'YXZ' );
		const hostTotalYaw1 = eulerNeck.y + eulerHead.y;

		assert.ok( hostTotalYaw1 > 0.15, `Host should rotate neck+head left (+Y) toward guest, got ${ hostTotalYaw1 }` );
		assert.ok( res1.actorStates.host.gazeYaw > 0.15 );
		assert.strictEqual( res1.actorStates.host.gazeTargetActorId, 'guest' );

		eulerNeck.setFromQuaternion( moderator.bones.neck.quaternion, 'YXZ' );
		eulerHead.setFromQuaternion( moderator.bones.head.quaternion, 'YXZ' );
		const modYawBeat1 = eulerNeck.y + eulerHead.y;
		assert.ok( modYawBeat1 > 0.2, `Moderator should switch gaze left (+Y) toward guest, got ${ modYawBeat1 }` );

		// Verify anatomical ±40° clamp even when speaker stands directly behind listener with high headTurnStrength
		const backSpeaker = buildStylizedCharacter( { archetype: 'EXPLAINER_HOST', name: 'BackSpeaker' } );
		const frontListener = buildStylizedCharacter( { archetype: 'HERO_STYLIZED', name: 'FrontListener' } );
		frontListener.root.position.set( 0, 0, 0 );
		frontListener.root.rotation.y = 0;
		backSpeaker.root.position.set( 0.05, 0, - 3.0 );

		const clampChoreo = new DialogueChoreographer(
			{ backSpeaker, frontListener },
			[ { actor: 'backSpeaker', start: 0, duration: 2.0, text: 'Calling from right behind you!' } ],
			{ headTurnStrength: 2.0, poseTransitionSeconds: 0.2, seed: 9 }
		);

		clampChoreo.evaluate( 1.0 );
		eulerNeck.setFromQuaternion( frontListener.bones.neck.quaternion, 'YXZ' );
		eulerHead.setFromQuaternion( frontListener.bones.head.quaternion, 'YXZ' );
		const maxAllowed = MathUtils.degToRad( 40 ) + 1e-5;
		const combinedBehindYaw = Math.abs( eulerNeck.y + eulerHead.y );
		assert.ok( combinedBehindYaw <= maxAllowed, `Combined neck+head yaw ${ combinedBehindYaw } exceeded anatomical 40° clamp (${ maxAllowed })` );

		// Shorter moderator should pitch head slightly up (-X) to look at taller host
		assert.ok( res0.actorStates.moderator.gazePitch < 0, `Shorter moderator should look slightly upward at taller host, got pitch=${ res0.actorStates.moderator.gazePitch }` );

		host.dispose();
		guest.dispose();
		moderator.dispose();
		backSpeaker.dispose();
		frontListener.dispose();

	} );

	it( 'gives each actor a distinct seeded blink/breathing cadence and honors blinkEnabled/breathingEnabled flags', () => {

		const a = buildStylizedCharacter( { archetype: 'EXPLAINER_HOST', name: 'ActorA' } );
		const b = buildStylizedCharacter( { archetype: 'EXPLAINER_HOST', name: 'ActorB' } );

		const choreo = new DialogueChoreographer( { a, b }, [], { seed: 42 } );
		const eventsA = choreo._actors.a.autoBlink.getEventsUpTo( 15 );
		const eventsB = choreo._actors.b.autoBlink.getEventsUpTo( 15 );

		assert.ok( eventsA.length >= 2 && eventsB.length >= 2 );
		assert.notStrictEqual( eventsA[ 0 ].start, eventsB[ 0 ].start, 'Actors should have distinct seeded blink cadences' );
		assert.notStrictEqual( choreo._actors.a.idleBreathing.rateHz, choreo._actors.b.idleBreathing.rateHz, 'Actors should have distinct breathing rates' );

		const disabledChoreo = new DialogueChoreographer( { a, b }, [], {
			seed: 42,
			blinkEnabled: false,
			breathingEnabled: false
		} );
		const snap = disabledChoreo.evaluate( eventsA[ 0 ].start + 0.05 );
		assertClose( snap.actorStates.a.blink, 0, 1e-6 );
		assert.strictEqual( snap.actorStates.a.facial.breathing, null );

		a.dispose();
		b.dispose();

	} );

	it( 'transitions poses smoothly across beats (IDLE_RELAXED -> PRESENTING_RIGHT -> WAVE_HELLO)', () => {

		const host = buildStylizedCharacter( { archetype: 'EXPLAINER_HOST', name: 'Host' } );
		const guest = buildStylizedCharacter( { archetype: 'HERO_STYLIZED', name: 'Guest' } );

		host.root.position.set( - 1.0, 0, 0 );
		guest.root.position.set( 1.0, 0, 0 );

		const trans = 0.4;
		const beats = [
			{
				actor: 'host',
				start: 0.0,
				duration: 1.5,
				text: 'Starting relaxed at center stage.',
				pose: 'IDLE_RELAXED',
				emotion: 'neutral'
			},
			{
				actor: 'host',
				start: 1.5,
				duration: 1.5,
				text: 'Now presenting the key metric on the right.',
				pose: 'PRESENTING_RIGHT',
				emotion: 'happy',
				emphasisOffset: 0.6
			},
			{
				actor: 'host',
				start: 3.0,
				duration: 1.5,
				text: 'And waving hello to everyone watching!',
				pose: 'WAVE_HELLO',
				emotion: 'happy'
			}
		];

		const choreographer = new DialogueChoreographer(
			{
				host: { character: host, basePose: 'IDLE_RELAXED' },
				guest: { character: guest, poseLibrary: new PoseLibrary(), basePose: 'IDLE_RELAXED' }
			},
			beats,
			{ poseTransitionSeconds: trans, seed: 123 }
		);

		// Reference target pose quaternions for upperArmR
		choreographer.evaluate( 1.0 );
		const qIdle = host.bones.upperArmR.quaternion.clone();

		choreographer.evaluate( 1.5 + trans * 0.5 );
		const qMid1 = host.bones.upperArmR.quaternion.clone();

		choreographer.evaluate( 2.4 );
		const qPresenting = host.bones.upperArmR.quaternion.clone();

		choreographer.evaluate( 3.0 + trans * 0.5 );
		const qMid2 = host.bones.upperArmR.quaternion.clone();

		choreographer.evaluate( 3.9 );
		const qWave = host.bones.upperArmR.quaternion.clone();

		// Poses must be distinctly separated
		const distIdleToPres = qIdle.angleTo( qPresenting );
		const distPresToWave = qPresenting.angleTo( qWave );
		assert.ok( distIdleToPres > 0.5, `IDLE_RELAXED and PRESENTING_RIGHT should differ significantly, angle=${ distIdleToPres }` );
		assert.ok( distPresToWave > 0.5, `PRESENTING_RIGHT and WAVE_HELLO should differ significantly, angle=${ distPresToWave }` );

		// Midpoint transition 1 must sit strictly between IDLE_RELAXED and PRESENTING_RIGHT
		assert.ok( qIdle.angleTo( qMid1 ) > 0.15, 'Mid-transition 1 must have moved away from IDLE_RELAXED' );
		assert.ok( qMid1.angleTo( qPresenting ) > 0.15, 'Mid-transition 1 must not have snapped to PRESENTING_RIGHT yet' );
		assertClose( qIdle.angleTo( qMid1 ) + qMid1.angleTo( qPresenting ), distIdleToPres, 0.05, 'Transition 1 should follow geodesic slerp arc' );

		// Midpoint transition 2 must sit strictly between PRESENTING_RIGHT and WAVE_HELLO
		assert.ok( qPresenting.angleTo( qMid2 ) > 0.15, 'Mid-transition 2 must have moved away from PRESENTING_RIGHT' );
		assert.ok( qMid2.angleTo( qWave ) > 0.15, 'Mid-transition 2 must not have snapped to WAVE_HELLO yet' );
		assertClose( qPresenting.angleTo( qMid2 ) + qMid2.angleTo( qWave ), distPresToWave, 0.05, 'Transition 2 should follow geodesic slerp arc' );

		// Verify emphasisOffset peak triggers non-zero emphasisPulse
		const resEmphasis = choreographer.evaluate( 1.5 + 0.6 );
		assertClose( resEmphasis.actorStates.host.emphasisPulse, 1.0, 1e-6 );

		// Verify STANDARD_POSES baseline still untouched
		assert.ok( STANDARD_POSES.IDLE_RELAXED );

		host.dispose();
		guest.dispose();

	} );

	it( 'is bit-for-bit deterministic across arbitrary random seeks (t = 3.1 -> 0.5 -> 3.1)', () => {

		const host = buildStylizedCharacter( { archetype: 'EXPLAINER_HOST', name: 'Host' } );
		const guest = buildStylizedCharacter( { archetype: 'HERO_STYLIZED', name: 'Guest' } );

		host.root.position.set( - 1.0, 0, 0 );
		host.root.rotation.y = 0.5;
		guest.root.position.set( 1.0, 0, 0 );
		guest.root.rotation.y = - 0.5;

		const beats = [
			{
				actor: 'host',
				start: 0.0,
				duration: 1.8,
				text: 'Hello studio audience, let us check determinism!',
				emotion: 'happy',
				pose: 'PRESENTING_RIGHT',
				gazeTarget: new Vector3( 0, 1.5, 2.5 )
			},
			{
				actor: 'guest',
				start: 1.8,
				duration: 2.2,
				text: 'Every single bone quaternion and eyelid angle matches bit for bit.',
				emotion: 'confident',
				pose: 'WAVE_HELLO',
				listenerPose: 'THINKING',
				listenerEmotion: 'thinking',
				targetActor: 'host',
				emphasisOffset: 1.3
			}
		];

		const choreographer = new DialogueChoreographer( { host, guest }, beats, {
			poseTransitionSeconds: 0.35,
			headTurnStrength: 0.55,
			seed: 2026
		} );

		// Seek to t = 3.1
		const stateFirst = choreographer.evaluate( 3.1 );
		const hostFirst = snapshotCharacterRig( host );
		const guestFirst = snapshotCharacterRig( guest );

		// Jump backward to t = 0.5 (different speaker, different pose, different emotion)
		const stateMid = choreographer.evaluate( 0.5 );
		assert.strictEqual( stateMid.speakingActorId, 'host' );
		assert.notStrictEqual( host.bones.upperArmR.quaternion.z, hostFirst.bones.upperArmR.qz );

		// Jump forward back to t = 3.1
		const stateSecond = choreographer.evaluate( 3.1 );
		const hostSecond = snapshotCharacterRig( host );
		const guestSecond = snapshotCharacterRig( guest );

		assert.deepStrictEqual( hostSecond, hostFirst );
		assert.deepStrictEqual( guestSecond, guestFirst );
		assert.deepStrictEqual( stateSecond, stateFirst );

		host.dispose();
		guest.dispose();

	} );

} );

// ---------------------------------------------------------------------------
// 2. MotionRibbon
// ---------------------------------------------------------------------------

describe( 'MotionRibbon', () => {

	it( 'generates exact vertex count, UV bounds [0, 1], color gradient, and tapered width on an analytic helix', () => {

		const segments = 24;
		const width = 0.24;
		const colorStart = new Color( 0x38bdf8 );
		const colorEnd = new Color( 0x0b1020 );

		const ribbon = new MotionRibbon( {
			samplePosition: ( t, target ) => target.set(
				Math.cos( t * 3.2 ),
				t * 0.5,
				Math.sin( t * 3.2 )
			),
			segments,
			trailDuration: 0.4,
			width,
			taperCurve: 'smooth',
			colorStart,
			colorEnd,
			opacity: 0.85,
			additive: true
		} );

		assert.ok( ribbon instanceof Mesh );
		assert.strictEqual( ribbon.isMotionRibbon, true );
		assert.strictEqual( ribbon.material.blending, AdditiveBlending );

		ribbon.evaluate( 1.5 );

		const expectedVertexCount = ( segments + 1 ) * 2;
		const posAttr = ribbon.geometry.attributes.position;
		const normAttr = ribbon.geometry.attributes.normal;
		const uvAttr = ribbon.geometry.attributes.uv;
		const colAttr = ribbon.geometry.attributes.color;
		const idxAttr = ribbon.geometry.index;

		assert.strictEqual( posAttr.count, expectedVertexCount );
		assert.strictEqual( normAttr.count, expectedVertexCount );
		assert.strictEqual( uvAttr.count, expectedVertexCount );
		assert.strictEqual( colAttr.count, expectedVertexCount );
		assert.strictEqual( idxAttr.count, segments * 6 );

		// UV bounds strictly inside [0, 1] with u = age (0..1) and v = 0|1
		for ( let i = 0; i <= segments; i ++ ) {

			const expectedAge = i / segments;
			const v0 = i * 2;
			const v1 = v0 + 1;
			assertClose( uvAttr.getX( v0 ), expectedAge, 1e-6 );
			assertClose( uvAttr.getY( v0 ), 0, 1e-6 );
			assertClose( uvAttr.getX( v1 ), expectedAge, 1e-6 );
			assertClose( uvAttr.getY( v1 ), 1, 1e-6 );

		}

		// Vertex color gradient: head == colorStart, tail == colorEnd
		assertClose( colAttr.getX( 0 ), colorStart.r, 1e-5 );
		assertClose( colAttr.getY( 0 ), colorStart.g, 1e-5 );
		assertClose( colAttr.getZ( 0 ), colorStart.b, 1e-5 );

		const lastVert = expectedVertexCount - 1;
		assertClose( colAttr.getX( lastVert ), colorEnd.r, 1e-5 );
		assertClose( colAttr.getY( lastVert ), colorEnd.g, 1e-5 );
		assertClose( colAttr.getZ( lastVert ), colorEnd.b, 1e-5 );

		// Smooth taper: head width == width, mid width strictly smaller, tail width == 0
		const headWidth = getSegmentWidth( ribbon, 0 );
		const midWidth = getSegmentWidth( ribbon, Math.floor( segments / 2 ) );
		const tailWidth = getSegmentWidth( ribbon, segments );

		assertClose( headWidth, width, 1e-5 );
		assert.ok( headWidth > midWidth && midWidth > tailWidth, `Expected tapering head (${ headWidth }) > mid (${ midWidth }) > tail (${ tailWidth })` );
		assertClose( tailWidth, 0, 1e-5 );

		// Also verify 'linear', 'flame', and 'constant' taper curves
		ribbon.taperCurve = 'linear';
		ribbon.evaluate( 1.5 );
		assertClose( getSegmentWidth( ribbon, 0 ), width, 1e-5 );
		assertClose( getSegmentWidth( ribbon, segments / 2 ), width * 0.5, 1e-5 );
		assertClose( getSegmentWidth( ribbon, segments ), 0, 1e-5 );

		ribbon.taperCurve = 'flame';
		ribbon.evaluate( 1.5 );
		assert.ok( getSegmentWidth( ribbon, 0 ) > getSegmentWidth( ribbon, segments ), 'Flame taper head width must exceed tail width' );

		ribbon.taperCurve = 'constant';
		ribbon.evaluate( 1.5 );
		assertClose( getSegmentWidth( ribbon, 0 ), width, 1e-5 );
		assertClose( getSegmentWidth( ribbon, segments ), width, 1e-5 );

		// Bounding sphere must be finite and enclose all vertices
		assert.ok( ribbon.geometry.boundingSphere );
		assert.ok( Number.isFinite( ribbon.geometry.boundingSphere.radius ) && ribbon.geometry.boundingSphere.radius > 0 );

		ribbon.dispose();

	} );

	it( 'supports CatmullRomCurve3 trajectory mode accurately', () => {

		const curve = new CatmullRomCurve3( [
			new Vector3( - 2, 0, 0 ),
			new Vector3( - 0.5, 1.4, - 1.0 ),
			new Vector3( 1.2, 0.4, 0.8 ),
			new Vector3( 2.5, 1.8, - 0.4 )
		] );

		const segments = 16;
		const trailDuration = 0.5;
		const curveDuration = 2.0;

		const ribbon = new MotionRibbon( {
			curve,
			curveDuration,
			segments,
			trailDuration,
			width: 0.2,
			taperCurve: 'linear',
			additive: false
		} );

		assert.strictEqual( ribbon.material.blending, NormalBlending );

		const tEval = 1.4;
		ribbon.evaluate( tEval );

		const pos = ribbon.geometry.attributes.position.array;

		// Head centerline (average of v0 and v1) must match curve.getPoint( tEval / curveDuration )
		const expectedHead = curve.getPoint( tEval / curveDuration );
		const actualHead = new Vector3(
			( pos[ 0 ] + pos[ 3 ] ) * 0.5,
			( pos[ 1 ] + pos[ 4 ] ) * 0.5,
			( pos[ 2 ] + pos[ 5 ] ) * 0.5
		);
		assertClose( actualHead.x, expectedHead.x, 1e-5 );
		assertClose( actualHead.y, expectedHead.y, 1e-5 );
		assertClose( actualHead.z, expectedHead.z, 1e-5 );

		// Tail centerline must match curve.getPoint( ( tEval - trailDuration ) / curveDuration )
		const expectedTail = curve.getPoint( ( tEval - trailDuration ) / curveDuration );
		const tailOff = segments * 6;
		const actualTail = new Vector3(
			( pos[ tailOff ] + pos[ tailOff + 3 ] ) * 0.5,
			( pos[ tailOff + 1 ] + pos[ tailOff + 4 ] ) * 0.5,
			( pos[ tailOff + 2 ] + pos[ tailOff + 5 ] ) * 0.5
		);
		assertClose( actualTail.x, expectedTail.x, 1e-5 );
		assertClose( actualTail.y, expectedTail.y, 1e-5 );
		assertClose( actualTail.z, expectedTail.z, 1e-5 );

		ribbon.dispose();

	} );

	it( 'differentiates camera-facing billboarding from Frenet / parallel-transport mode', () => {

		const ribbon = new MotionRibbon( {
			samplePosition: ( t, out ) => out.set( Math.cos( t * 2.5 ), t * 0.4, Math.sin( t * 2.5 ) ),
			segments: 20,
			trailDuration: 0.35,
			width: 0.22,
			taperCurve: 'constant',
			billboard: true
		} );

		const camFront = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
		camFront.position.set( 0, 0.5, 8 );
		camFront.lookAt( 0, 0.5, 0 );

		const camTop = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
		camTop.position.set( 0, 10, 0.01 );
		camTop.lookAt( 0, 0.5, 0 );

		// Camera-facing billboard mode (front camera)
		// Evaluate at t = 0.80 so midpoint (t ~ 0.625, angle ~ PI/2) has tangent nearly along -X (perpendicular to +Z front camera)
		const tEval = 0.8;
		ribbon.evaluate( tEval, camFront );
		const billboardFrontPos = new Float32Array( ribbon.geometry.attributes.position.array );
		const billboardFrontNorm = new Float32Array( ribbon.geometry.attributes.normal.array );

		// Normals must face camFront and ribbon side vector must stay strictly perpendicular to camera view ray
		const midCenter = new Vector3(
			( billboardFrontPos[ 60 ] + billboardFrontPos[ 63 ] ) * 0.5,
			( billboardFrontPos[ 61 ] + billboardFrontPos[ 64 ] ) * 0.5,
			( billboardFrontPos[ 62 ] + billboardFrontPos[ 65 ] ) * 0.5
		);
		const midSideFront = new Vector3(
			billboardFrontPos[ 60 ] - billboardFrontPos[ 63 ],
			billboardFrontPos[ 61 ] - billboardFrontPos[ 64 ],
			billboardFrontPos[ 62 ] - billboardFrontPos[ 65 ]
		).normalize();
		const midNormFront = new Vector3( billboardFrontNorm[ 60 ], billboardFrontNorm[ 61 ], billboardFrontNorm[ 62 ] );
		const toCamFront = camFront.position.clone().sub( midCenter ).normalize();
		assertClose( midNormFront.length(), 1.0, 1e-5 );
		assertClose( midSideFront.dot( toCamFront ), 0, 1e-4, 'Billboard ribbon width axis must be perpendicular to camera ray' );
		assert.ok( midNormFront.dot( toCamFront ) > 0.9, `Billboard normal should face front camera, dot=${ midNormFront.dot( toCamFront ) }` );

		// Moving camera to top must re-orient billboard strip to face camTop
		ribbon.evaluate( tEval, camTop );
		const billboardTopNorm = new Vector3(
			ribbon.geometry.attributes.normal.array[ 60 ],
			ribbon.geometry.attributes.normal.array[ 61 ],
			ribbon.geometry.attributes.normal.array[ 62 ]
		);
		const toCamTop = camTop.position.clone().sub( midCenter ).normalize();
		assert.ok( billboardTopNorm.dot( toCamTop ) > 0.9, `Billboard normal should face top camera, dot=${ billboardTopNorm.dot( toCamTop ) }` );
		assert.ok( midNormFront.distanceTo( billboardTopNorm ) > 0.5, 'Changing camera viewpoint must rotate billboard ribbon' );

		// Frenet fallback (camera omitted) produces clean unit normals independent of camera
		ribbon.evaluate( tEval, null );
		const frenetPos = new Float32Array( ribbon.geometry.attributes.position.array );
		const frenetNorm = new Float32Array( ribbon.geometry.attributes.normal.array );

		for ( let i = 0; i < ribbon.geometry.attributes.normal.count; i ++ ) {

			const len = Math.hypot(
				frenetNorm[ i * 3 ],
				frenetNorm[ i * 3 + 1 ],
				frenetNorm[ i * 3 + 2 ]
			);
			assertClose( len, 1.0, 1e-5, `Frenet normal ${ i } must be unit length` );

		}

		// With billboard === false, passing a camera must match Frenet mode identically
		ribbon.billboard = false;
		ribbon.evaluate( tEval, camFront );
		assert.deepStrictEqual( ribbon.geometry.attributes.position.array, frenetPos );
		assert.deepStrictEqual( ribbon.geometry.attributes.normal.array, frenetNorm );

		ribbon.dispose();

	} );

	it( 'is bit-for-bit deterministic across random seeks (t = 2.0 -> 0.3 -> 2.0), reuses buffers, and disposes cleanly', () => {

		const customMat = new MeshBasicMaterial( { vertexColors: true } );
		let customMatDisposed = false;
		customMat.addEventListener( 'dispose', () => {

			customMatDisposed = true;

		} );

		const ribbon = new MotionRibbon( {
			samplePosition: ( t, out ) => out.set(
				Math.cos( t * 4.0 ) * ( 1.0 + 0.2 * Math.sin( t ) ),
				Math.sin( t * 2.0 ) * 0.8 + t * 0.3,
				Math.sin( t * 4.0 ) * ( 1.0 + 0.2 * Math.sin( t ) )
			),
			segments: 32,
			trailDuration: 0.35,
			width: 0.18,
			material: customMat
		} );

		const cam = new PerspectiveCamera( 45, 16 / 9, 0.1, 100 );
		cam.position.set( 0, 2, 6 );
		cam.lookAt( 0, 0.5, 0 );

		const posArrayRef = ribbon.geometry.attributes.position.array;
		const normArrayRef = ribbon.geometry.attributes.normal.array;
		const colArrayRef = ribbon.geometry.attributes.color.array;

		// Seek to t = 2.0
		ribbon.evaluate( 2.0, cam );
		const posAt2A = new Float32Array( ribbon.geometry.attributes.position.array );
		const normAt2A = new Float32Array( ribbon.geometry.attributes.normal.array );
		const colAt2A = new Float32Array( ribbon.geometry.attributes.color.array );
		const sphereCenterA = ribbon.geometry.boundingSphere.center.clone();
		const sphereRadiusA = ribbon.geometry.boundingSphere.radius;

		// Jump backward to t = 0.3
		ribbon.evaluate( 0.3, cam );
		assert.notStrictEqual( ribbon.geometry.attributes.position.array[ 0 ], posAt2A[ 0 ] );

		// Jump forward back to t = 2.0
		ribbon.evaluate( 2.0, cam );
		assert.deepStrictEqual( ribbon.geometry.attributes.position.array, posAt2A );
		assert.deepStrictEqual( ribbon.geometry.attributes.normal.array, normAt2A );
		assert.deepStrictEqual( ribbon.geometry.attributes.color.array, colAt2A );
		assert.strictEqual( ribbon.geometry.boundingSphere.center.x, sphereCenterA.x );
		assert.strictEqual( ribbon.geometry.boundingSphere.center.y, sphereCenterA.y );
		assert.strictEqual( ribbon.geometry.boundingSphere.center.z, sphereCenterA.z );
		assert.strictEqual( ribbon.geometry.boundingSphere.radius, sphereRadiusA );

		// Zero per-frame typed-array reallocations
		assert.strictEqual( ribbon.geometry.attributes.position.array, posArrayRef );
		assert.strictEqual( ribbon.geometry.attributes.normal.array, normArrayRef );
		assert.strictEqual( ribbon.geometry.attributes.color.array, colArrayRef );

		// Dispose disposes geometry, preserves user-supplied custom material, and is idempotent
		let geoDisposedCount = 0;
		ribbon.geometry.addEventListener( 'dispose', () => {

			geoDisposedCount ++;

		} );

		ribbon.dispose();
		ribbon.dispose();
		assert.strictEqual( geoDisposedCount, 1 );
		assert.strictEqual( customMatDisposed, false );
		customMat.dispose();

		// Owned default material IS disposed cleanly
		const ownedRibbon = new MotionRibbon( { segments: 8 } );
		let ownedMatDisposed = 0;
		ownedRibbon.material.addEventListener( 'dispose', () => {

			ownedMatDisposed ++;

		} );
		ownedRibbon.dispose();
		ownedRibbon.dispose();
		assert.strictEqual( ownedMatDisposed, 1 );

	} );

} );
