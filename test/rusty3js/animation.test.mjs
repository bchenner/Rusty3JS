import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	AdditiveAnimationBlendMode,
	AnimationClip,
	AnimationMixer,
	Bone,
	Color,
	DoubleSide,
	Group,
	Mesh,
	MeshBasicMaterial,
	NormalAnimationBlendMode,
	NumberKeyframeTrack,
	Object3D,
	PerspectiveCamera,
	Plane,
	PlaneGeometry,
	Quaternion,
	QuaternionKeyframeTrack,
	Sphere,
	Vector3,
	VectorKeyframeTrack
} from '../../src/Three.js';

import { BoneMask } from '../../examples/jsm/animation/BoneMask.js';
import { Sequencer, quantizeTime } from '../../examples/jsm/animation/Sequencer.js';
import { TwoBoneIKSolver, FABRIKSolver, IKRig } from '../../examples/jsm/animation/IKRig.js';
import {
	AimConstraint,
	ParentConstraint,
	FootLockConstraint,
	ConstraintStack
} from '../../examples/jsm/animation/Constraints.js';
import { SpringChain } from '../../examples/jsm/animation/SpringChain.js';

function assertClose( actual, expected, eps = 1e-4, msg = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${msg ? msg + ': ' : ''}expected ${expected} (±${eps}), got ${actual}`
	);

}

function assertVec3Close( actual, expected, eps = 1e-4, msg = '' ) {

	assertClose( actual.x, expected.x, eps, `${msg} x` );
	assertClose( actual.y, expected.y, eps, `${msg} y` );
	assertClose( actual.z, expected.z, eps, `${msg} z` );

}

function createSimpleSkeleton() {

	const root = new Group();
	root.name = 'Character';

	const hips = new Bone();
	hips.name = 'Hips';
	root.add( hips );

	const spine = new Bone();
	spine.name = 'Spine';
	spine.position.set( 0, 1, 0 );
	hips.add( spine );

	const chest = new Bone();
	chest.name = 'Chest';
	chest.position.set( 0, 1, 0 );
	spine.add( chest );

	const leftArm = new Bone();
	leftArm.name = 'LeftArm';
	leftArm.position.set( 1, 0, 0 );
	chest.add( leftArm );

	const leftHand = new Bone();
	leftHand.name = 'LeftHand';
	leftHand.position.set( 1, 0, 0 );
	leftArm.add( leftHand );

	const leftLeg = new Bone();
	leftLeg.name = 'LeftLeg';
	leftLeg.position.set( 0.5, - 1, 0 );
	hips.add( leftLeg );

	root.updateMatrixWorld( true );

	return { root, hips, spine, chest, leftArm, leftHand, leftLeg };

}

function createBoneChain( count, segmentLength = 1, axis = new Vector3( 0, 1, 0 ) ) {

	const bones = [];

	for ( let i = 0; i < count; i ++ ) {

		const bone = new Bone();
		bone.name = `Bone_${i}`;

		if ( i > 0 ) {

			bone.position.copy( axis ).multiplyScalar( segmentLength );
			bones[ i - 1 ].add( bone );

		}

		bones.push( bone );

	}

	bones[ 0 ].updateMatrixWorld( true );

	return bones;

}

// ---------------------------------------------------------------------------
// 1. BoneMask
// ---------------------------------------------------------------------------

describe( 'BoneMask', () => {

	it( 'stores, clamps, branches, clones, and clears bone weights', () => {

		const { hips, spine, chest, leftArm, leftHand, leftLeg } = createSimpleSkeleton();

		const mask = new BoneMask();
		assert.equal( mask.getWeight( 'Hips' ), 0 );

		mask.setBone( 'Hips', 1.5 );
		assert.equal( mask.getWeight( 'Hips' ), 1 );

		mask.setBone( 'Hips', - 0.5 );
		assert.equal( mask.getWeight( 'Hips' ), 0 );

		mask.setBranch( spine, 0.75, true );
		assert.equal( mask.getWeight( 'Spine' ), 0.75 );
		assert.equal( mask.getWeight( 'Chest' ), 0.75 );
		assert.equal( mask.getWeight( 'LeftArm' ), 0.75 );
		assert.equal( mask.getWeight( 'LeftHand' ), 0.75 );
		assert.equal( mask.getWeight( 'LeftLeg' ), 0 );
		assert.equal( mask.getWeight( hips.name ), 0 );

		mask.setBranch( chest, 0.25, false );
		assert.equal( mask.getWeight( 'Chest' ), 0.75 );
		assert.equal( mask.getWeight( 'LeftArm' ), 0.25 );
		assert.equal( mask.getWeight( 'LeftHand' ), 0.25 );

		const cloned = mask.clone();
		assert.equal( cloned.getWeight( 'LeftArm' ), 0.25 );
		mask.clear();
		assert.equal( mask.getWeight( 'LeftArm' ), 0 );
		assert.equal( cloned.getWeight( 'LeftArm' ), 0.25 );
		assert.equal( leftArm.name, 'LeftArm' );
		assert.equal( leftHand.name, 'LeftHand' );
		assert.equal( leftLeg.name, 'LeftLeg' );

	} );

	it( 'filters weight-0 tracks and scales partial-weight tracks cleanly in filterClip', () => {

		const q90 = new Quaternion().setFromAxisAngle( new Vector3( 0, 1, 0 ), Math.PI / 2 );
		const q0 = new Quaternion();

		const clip = new AnimationClip( 'Wave', 1, [
			new QuaternionKeyframeTrack( 'LeftLeg.quaternion', [ 0, 1 ], [ ...q0.toArray(), ...q90.toArray() ] ),
			new QuaternionKeyframeTrack( 'Spine.quaternion', [ 0, 1 ], [ ...q0.toArray(), ...q90.toArray() ] ),
			new VectorKeyframeTrack( 'LeftArm.position', [ 0, 1 ], [ 0, 0, 0, 4, 2, 0 ] ),
			new VectorKeyframeTrack( 'LeftArm.scale', [ 0, 1 ], [ 1, 1, 1, 3, 1, 1 ] ),
			new NumberKeyframeTrack( '.bones[LeftHand].rotation[z]', [ 0, 1 ], [ 0, 2 ] )
		] );

		const mask = new BoneMask( 0 )
			.setBone( 'Spine', 0.5 )
			.setBone( 'LeftArm', 0.5 )
			.setBone( 'LeftHand', 1.0 );

		const filtered = mask.filterClip( clip );

		// LeftLeg track omitted (weight 0), 4 remaining tracks preserved
		assert.equal( filtered.tracks.length, 4 );
		assert.equal( filtered.tracks.find( ( t ) => t.name.startsWith( 'LeftLeg' ) ), undefined );

		// Spine quaternion scaled halfway toward identity => 45 deg
		const spineTrack = filtered.tracks.find( ( t ) => t.name === 'Spine.quaternion' );
		const qHalf = new Quaternion().fromArray( spineTrack.values, 4 );
		assertClose( q0.angleTo( qHalf ), Math.PI / 4, 1e-4, 'half-weight quaternion angle' );

		// LeftArm position scaled by 0.5 => (2, 1, 0)
		const posTrack = filtered.tracks.find( ( t ) => t.name === 'LeftArm.position' );
		assertClose( posTrack.values[ 3 ], 2, 1e-5 );
		assertClose( posTrack.values[ 4 ], 1, 1e-5 );

		// Normal-mode .scale scaled toward (1, 1, 1): 1 + (3 - 1) * 0.5 = 2
		const scaleTrack = filtered.tracks.find( ( t ) => t.name === 'LeftArm.scale' );
		assertClose( scaleTrack.values[ 3 ], 2, 1e-5 );
		assertClose( scaleTrack.values[ 4 ], 1, 1e-5 );

		// LeftHand weight 1.0 preserved untouched
		const handTrack = filtered.tracks.find( ( t ) => t.name === '.bones[LeftHand].rotation[z]' );
		assertClose( handTrack.values[ 1 ], 2, 1e-5 );

		// Original clip untouched
		assert.equal( clip.tracks.length, 5 );

	} );

	it( 'respects upper-body mask when layering clips in AnimationMixer', () => {

		const { root, spine, leftArm, leftLeg } = createSimpleSkeleton();

		const qLeg = new Quaternion().setFromAxisAngle( new Vector3( 1, 0, 0 ), Math.PI / 3 );
		const qArmBase = new Quaternion().setFromAxisAngle( new Vector3( 0, 0, 1 ), 0.2 );
		const qArmWave = new Quaternion().setFromAxisAngle( new Vector3( 0, 0, 1 ), Math.PI / 2 );

		const walkClip = new AnimationClip( 'Walk', 1, [
			new QuaternionKeyframeTrack( 'LeftLeg.quaternion', [ 0, 1 ], [ ...qLeg.toArray(), ...qLeg.toArray() ] ),
			new QuaternionKeyframeTrack( 'LeftArm.quaternion', [ 0, 1 ], [ ...qArmBase.toArray(), ...qArmBase.toArray() ] )
		] );

		const waveClip = new AnimationClip( 'Wave', 1, [
			new QuaternionKeyframeTrack( 'LeftLeg.quaternion', [ 0, 1 ], [ 0, 0, 0, 1, 0, 0, 0, 1 ] ),
			new QuaternionKeyframeTrack( 'LeftArm.quaternion', [ 0, 1 ], [ ...qArmWave.toArray(), ...qArmWave.toArray() ] )
		] );

		const upperMask = new BoneMask( 0 ).setBranch( spine, 1.0 );
		const maskedWave = upperMask.filterClip( waveClip );

		const mixer = new AnimationMixer( root );
		const walkAction = mixer.clipAction( walkClip ).play();
		const waveAction = mixer.clipAction( maskedWave ).play();
		walkAction.setEffectiveWeight( 1 );
		waveAction.setEffectiveWeight( 1 );

		mixer.setTime( 0.5 );

		// Legs stay 100% driven by Walk because LeftLeg was masked out of Wave
		assertClose( leftLeg.quaternion.angleTo( qLeg ), 0, 1e-3, 'LeftLeg undisturbed by upper mask' );

		// LeftArm blends between Walk and Wave
		const expectedArm = qArmBase.clone().slerp( qArmWave, 0.5 );
		assertClose( leftArm.quaternion.angleTo( expectedArm ), 0, 1e-3, 'LeftArm blended' );

	} );

} );

// ---------------------------------------------------------------------------
// 2. Sequencer & quantizeTime
// ---------------------------------------------------------------------------

describe( 'Sequencer', () => {

	it( 'quantizeTime snaps cleanly onto stepped fps grids without boundary drift', () => {

		assertClose( quantizeTime( 0, 12 ), 0, 1e-9 );
		assertClose( quantizeTime( 0.04, 12 ), 0, 1e-9 );
		assertClose( quantizeTime( 1 / 12, 12 ), 1 / 12, 1e-9 );
		assertClose( quantizeTime( 2 / 12, 12 ), 2 / 12, 1e-9 );
		assertClose( quantizeTime( 0.25, 12 ), 3 / 12, 1e-9 );
		assertClose( quantizeTime( 0.5, 15 ), 7 / 15, 1e-9 );
		assert.equal( quantizeTime( 0.123, 0 ), 0.123 );

	} );

	it( 'resolves camera cuts and fires onCut strictly on shot transitions', () => {

		const camA = new PerspectiveCamera( 35, 16 / 9 );
		const camB = new PerspectiveCamera( 85, 16 / 9 );
		const cuts = [];

		const seq = new Sequencer( {
			onCut: ( evt ) => cuts.push( evt )
		} );

		seq
			.addCameraCut( { name: 'wide', start: 0, end: 2, camera: camA } )
			.addCameraCut( { name: 'closeup', start: 2, end: 4, camera: camB } );

		const r0 = seq.evaluate( 0 );
		assert.equal( r0.activeCamera, camA );
		assert.equal( r0.cutChanged, false );
		assert.equal( cuts.length, 0 );

		seq.evaluate( 1.5 );
		assert.equal( seq.activeCamera, camA );
		assert.equal( cuts.length, 0 );

		const r2 = seq.evaluate( 2.0 );
		assert.equal( r2.activeCamera, camB );
		assert.equal( r2.cutChanged, true );
		assert.equal( cuts.length, 1 );
		assert.equal( cuts[ 0 ].from.name, 'wide' );
		assert.equal( cuts[ 0 ].to.name, 'closeup' );
		assert.equal( cuts[ 0 ].time, 2.0 );

		// Inclusive timeline end keeps final camera active
		seq.evaluate( 4.0 );
		assert.equal( seq.activeCamera, camB );
		assert.equal( cuts.length, 1 );

		// Random-access reverse seek fires cut event back to wide
		seq.evaluate( 0.5 );
		assert.equal( seq.activeCamera, camA );
		assert.equal( cuts.length, 2 );
		assert.equal( cuts[ 1 ].from.name, 'closeup' );
		assert.equal( cuts[ 1 ].to.name, 'wide' );

		// Outside all cuts resolves to null
		seq.evaluate( 5.0 );
		assert.equal( seq.activeCamera, null );
		assert.equal( cuts.length, 3 );

	} );

	it( 'evaluates linear, step, smoothstep, and weighted Bezier property tracks across types', () => {

		const obj = new Object3D();
		const color = new Color( 0, 0, 0 );
		const customValues = [];

		const qStart = new Quaternion();
		const qEnd = new Quaternion().setFromAxisAngle( new Vector3( 0, 1, 0 ), Math.PI / 2 );

		const seq = new Sequencer();

		// Linear Vector3
		seq.addPropertyTrack( {
			target: obj,
			property: 'position',
			interpolation: 'linear',
			keyframes: [
				{ time: 0, value: new Vector3( 0, 0, 0 ) },
				{ time: 2, value: new Vector3( 10, 4, - 2 ) }
			]
		} );

		// Step scalar via custom setter
		seq.addPropertyTrack( {
			interpolation: 'step',
			keyframes: [
				{ time: 0, value: 1 },
				{ time: 1, value: 5 },
				{ time: 2, value: 9 }
			],
			setter: ( v ) => customValues.push( v )
		} );

		// Smoothstep Color
		const mat = { color };
		seq.addPropertyTrack( {
			target: mat,
			property: 'color',
			interpolation: 'smoothstep',
			keyframes: [
				{ time: 0, value: new Color( 0, 0, 0 ) },
				{ time: 2, value: new Color( 1, 0.5, 0.25 ) }
			]
		} );

		// Weighted cubic Bezier scalar (fast out, slow in: c0=(0.1, 8), c1=(0.5, 10))
		const state = { x: 0 };
		seq.addPropertyTrack( {
			target: state,
			property: 'x',
			interpolation: 'bezier',
			keyframes: [
				{ time: 0, value: 0, outTangent: [ 0.1, 8 ] },
				{ time: 1, value: 10, inTangent: [ 0.5, 10 ] }
			]
		} );

		// Bezier-eased Quaternion
		seq.addPropertyTrack( {
			target: obj,
			property: 'quaternion',
			interpolation: 'bezier',
			keyframes: [
				{ time: 0, value: qStart, outTangent: [ 0.4, 0 ] },
				{ time: 2, value: qEnd, inTangent: [ 1.6, 1 ] }
			]
		} );

		seq.evaluate( 0.5 );
		assertVec3Close( obj.position, new Vector3( 2.5, 1, - 0.5 ), 1e-5 );
		assert.equal( customValues[ customValues.length - 1 ], 1 );

		// Smoothstep at u = 0.25 => 3*u^2 - 2*u^3 = 0.15625
		assertClose( color.r, 0.15625, 1e-5, 'smoothstep color.r' );

		// Fast-out Bezier at t=0.5 must be well above linear midpoint 5.0
		assert.ok( state.x > 8.5 && state.x < 10.0, `expected fast-out Bezier > 8.5, got ${state.x}` );

		// Symmetric ease-in-out quaternion at t=1.0 reaches exact midpoint 45 deg
		seq.evaluate( 1.0 );
		assertClose( qStart.angleTo( obj.quaternion ), Math.PI / 4, 1e-4, 'bezier quat midpoint' );
		assertClose( state.x, 10, 1e-5, 'clamped Bezier end' );
		assert.equal( customValues[ customValues.length - 1 ], 5 );

		// Seeking backward is 100% deterministic
		seq.evaluate( 0.5 );
		assertVec3Close( obj.position, new Vector3( 2.5, 1, - 0.5 ), 1e-5 );

	} );

	it( 'drives stepped-FPS clip tracks, additive layers, BoneMask, fades, and callbacks deterministically', () => {

		const { root, spine, leftArm, leftLeg } = createSimpleSkeleton();
		const cam = new PerspectiveCamera();

		const baseClip = new AnimationClip( 'Walk', 1.0, [
			new VectorKeyframeTrack( 'LeftLeg.position', [ 0, 1 ], [ 0, 0, 0, 0, 10, 0 ] ),
			new VectorKeyframeTrack( 'LeftArm.position', [ 0, 1 ], [ 1, 0, 0, 1, 2, 0 ] )
		] );

		const additiveClip = new AnimationClip( 'WaveAdd', 1.0, [
			new VectorKeyframeTrack( 'LeftLeg.position', [ 0, 1 ], [ 0, 5, 0, 0, 5, 0 ] ),
			new VectorKeyframeTrack( 'LeftArm.position', [ 0, 1 ], [ 0, 0, 0, 0, 4, 0 ] )
		], AdditiveAnimationBlendMode );

		const upperMask = new BoneMask( 0 ).setBranch( spine, 1.0 );

		const seq = new Sequencer();

		// Character stepped on 12fps ("on 2s")
		seq.addClipTrack( {
			root,
			clip: baseClip,
			start: 0,
			end: 4,
			loop: true,
			stepFps: 12,
			blendMode: NormalAnimationBlendMode
		} );

		// Masked additive wave with fadeIn/fadeOut
		seq.addClipTrack( {
			root,
			clip: additiveClip,
			start: 1,
			end: 3,
			loop: false,
			weight: 1,
			fadeIn: 0.5,
			fadeOut: 0.5,
			boneMask: upperMask,
			blendMode: AdditiveAnimationBlendMode
		} );

		// Smooth camera on 1s while character steps on 12fps
		seq.addPropertyTrack( {
			target: cam,
			property: 'position.x',
			keyframes: [
				{ time: 0, value: 0 },
				{ time: 1, value: 12 }
			]
		} );

		const cbCalls = [];
		seq.addCallbackTrack( {
			start: 1,
			end: 3,
			evaluate: ( localTime, normalizedT, globalTime ) => {

				cbCalls.push( { localTime, normalizedT, globalTime } );

			}
		} );

		// Within first 1/12s hold (t=0.01 vs t=0.06): character holds exact t=0 pose while camera moves smoothly
		seq.evaluate( 0.01 );
		const legAt001 = leftLeg.position.y;
		const camAt001 = cam.position.x;

		seq.evaluate( 0.06 );
		assertClose( leftLeg.position.y, legAt001, 1e-6, 'character holds pose within 12fps step' );
		assert.ok( cam.position.x > camAt001 + 0.5, 'camera glides smoothly on 1s' );
		assert.equal( cbCalls.length, 0 );

		// Next 12fps step at t = 1/12 + 0.001 => leg jumps to 10 * (1/12)
		seq.evaluate( 1 / 12 + 0.001 );
		assertClose( leftLeg.position.y, 10 / 12, 1e-4, 'character advances on next 12fps step' );

		// Mid additive fade-in at t = 1.25 (localElapsed=0.25 -> fadeIn weight=0.5, clipTime=0.25 -> deltaY=1.0 -> +0.5)
		seq.evaluate( 1.25 );
		const expectedBaseLeg = 10 * ( quantizeTime( 1.25, 12 ) % 1 );
		const expectedBaseArm = 2 * ( quantizeTime( 1.25, 12 ) % 1 );
		// LeftLeg unaffected by masked additive track
		assertClose( leftLeg.position.y, expectedBaseLeg, 1e-4, 'masked additive does not touch LeftLeg' );
		// LeftArm receives base + 0.5 * 1.0 = base + 0.5
		assertClose( leftArm.position.y, expectedBaseArm + 0.5, 1e-4, 'masked additive + fadeIn on LeftArm' );
		assert.equal( cbCalls.length, 1 );
		assertClose( cbCalls[ 0 ].localTime, 0.25, 1e-6 );
		assertClose( cbCalls[ 0 ].normalizedT, 0.125, 1e-6 );

		// Random-access seek to t=5 (after all clip tracks ended) restores original rest pose cleanly
		seq.evaluate( 5.0 );
		assertClose( leftLeg.position.y, - 1, 1e-4, 'rest pose restored after clip end' );

		// Seeking back to t=1.25 gives bit-for-bit identical pose
		seq.evaluate( 1.25 );
		assertClose( leftLeg.position.y, expectedBaseLeg, 1e-4 );
		assertClose( leftArm.position.y, expectedBaseArm + 0.5, 1e-4 );

		seq.dispose();

	} );

} );

// ---------------------------------------------------------------------------
// 3. IKRig (TwoBoneIKSolver, FABRIKSolver, IKRig)
// ---------------------------------------------------------------------------

describe( 'IKRig', () => {

	it( 'TwoBoneIKSolver analytically reaches targets, obeys poleTarget, softLimit, weight, and endRotationTarget', () => {

		const parent = new Group();
		parent.position.set( 2, 1, - 1 );
		parent.rotation.y = Math.PI / 5;

		const [ root, mid, end ] = createBoneChain( 3, 2, new Vector3( 0, 1, 0 ) );
		parent.add( root );
		parent.updateMatrixWorld( true );

		const target = new Vector3( 2, 3.2, 0.5 );
		const pole = new Vector3( 2, 2.5, 5 );
		const endRot = new Quaternion().setFromAxisAngle( new Vector3( 0, 0, 1 ), Math.PI / 3 );

		const solver = new TwoBoneIKSolver( {
			root,
			mid,
			end,
			target,
			poleTarget: pole,
			weight: 1,
			softLimit: 0.999,
			endRotationTarget: endRot
		} );

		solver.solve();

		const pA = new Vector3();
		const pB = new Vector3();
		const pC = new Vector3();
		root.getWorldPosition( pA );
		mid.getWorldPosition( pB );
		end.getWorldPosition( pC );

		// Exact target convergence & bone length preservation
		assertClose( pC.distanceTo( target ), 0, 1e-4, 'end reaches target' );
		assertClose( pA.distanceTo( pB ), 2, 1e-5, 'upper bone length preserved' );
		assertClose( pB.distanceTo( pC ), 2, 1e-5, 'lower bone length preserved' );

		// Knee/elbow bends toward +Z poleTarget
		assert.ok( pB.z > pA.z + 0.5, `expected mid.z > root.z + 0.5, got ${pB.z} vs ${pA.z}` );

		// End world rotation matches endRotationTarget
		const qEndWorld = new Quaternion();
		end.getWorldQuaternion( qEndWorld );
		assertClose( qEndWorld.angleTo( endRot ), 0, 1e-4, 'end world rotation matches target' );

		// Flip poleTarget to -Z and verify knee bends to -Z side of chord while end stays on target
		solver.poleTarget = new Vector3( 2, 2.5, - 5 );
		solver.solve();
		mid.getWorldPosition( pB );
		end.getWorldPosition( pC );
		assertClose( pC.distanceTo( target ), 0, 1e-4 );
		const chordMidZ = ( pA.z + target.z ) * 0.5;
		assert.ok( pB.z < chordMidZ - 1.0, `expected mid.z < chordMidZ - 1.0 (${chordMidZ - 1.0}), got ${pB.z}` );

		// Partial weight = 0.5 blends halfway between original and full IK solution
		root.quaternion.identity();
		mid.quaternion.identity();
		end.quaternion.identity();
		solver.endRotationTarget = null;
		solver.target = new Vector3( 2, 3.2, 0.5 );
		solver.poleTarget = new Vector3( 2, 2.5, 5 );
		solver.weight = 1;
		solver.solve();
		const fullRootQ = root.quaternion.clone();

		root.quaternion.identity();
		mid.quaternion.identity();
		end.quaternion.identity();
		solver.weight = 0.5;
		solver.solve();
		assertClose( root.quaternion.angleTo( new Quaternion() ), fullRootQ.angleTo( new Quaternion() ) * 0.5, 1e-4, 'partial weight slerp' );

		// Unreachable target clamped cleanly by softLimit
		solver.weight = 1;
		solver.softLimit = 0.95;
		solver.target = new Vector3( 2, 20, - 1 );
		solver.solve();
		end.getWorldPosition( pC );
		assertClose( pA.distanceTo( pC ), 4 * 0.95, 1e-3, 'softLimit reach clamp' );

		// Weight = 0 leaves pose completely untouched
		const savedRootQ = root.quaternion.clone();
		solver.weight = 0;
		solver.target = new Vector3( 0, 0, 0 );
		solver.solve();
		assertClose( root.quaternion.angleTo( savedRootQ ), 0, 1e-6 );

	} );

	it( 'FABRIKSolver converges on multi-joint chains, handles collinearity, poleTarget, and cone maxAngle', () => {

		const parent = new Group();
		parent.position.set( 1, 0, 0 );
		parent.rotation.z = 0.3;

		const bones = createBoneChain( 5, 1, new Vector3( 0, 1, 0 ) );
		parent.add( bones[ 0 ] );
		parent.updateMatrixWorld( true );

		const target = new Vector3( 3.0, 2.2, 0.8 );
		const solver = new FABRIKSolver( {
			bones,
			target,
			maxIterations: 25,
			tolerance: 1e-4,
			poleTarget: new Vector3( 2, 2, 6 )
		} );

		solver.solve();

		const endPos = new Vector3();
		bones[ 4 ].getWorldPosition( endPos );
		assertClose( endPos.distanceTo( target ), 0, 2e-4, 'FABRIK end reaches target' );

		// Exact bone lengths preserved across all 4 segments
		const p0 = new Vector3();
		const p1 = new Vector3();
		for ( let i = 0; i < 4; i ++ ) {

			bones[ i ].getWorldPosition( p0 );
			bones[ i + 1 ].getWorldPosition( p1 );
			assertClose( p0.distanceTo( p1 ), 1, 1e-5, `segment ${i} length` );

		}

		// Intermediate joint biased toward +Z poleTarget
		const midPos = new Vector3();
		bones[ 2 ].getWorldPosition( midPos );
		assert.ok( midPos.z > 0.5, `expected FABRIK midPos.z > 0.5, got ${midPos.z}` );

		// Collinear singularity test on a fresh straight chain
		const straightBones = createBoneChain( 5, 1, new Vector3( 0, 1, 0 ) );
		const collinearSolver = new FABRIKSolver( straightBones, new Vector3( 0, 2, 0 ), {
			maxIterations: 30,
			tolerance: 1e-4,
			poleTarget: new Vector3( 0, 1, 5 )
		} );
		collinearSolver.solve();
		straightBones[ 4 ].getWorldPosition( endPos );
		assertClose( endPos.distanceTo( new Vector3( 0, 2, 0 ) ), 0, 1e-3, 'FABRIK breaks collinearity' );

		// Cone angle limits test
		const limitedBones = createBoneChain( 5, 1, new Vector3( 0, 1, 0 ) );
		const maxAngle = Math.PI / 6; // 30 degrees per joint
		const limitedSolver = new FABRIKSolver( limitedBones, new Vector3( 4, - 1, 0 ), {
			maxIterations: 20,
			maxAngle
		} );

		limitedSolver.solve();
		// Re-solving must be drift-free
		const firstEnd = new Vector3();
		limitedBones[ 4 ].getWorldPosition( firstEnd );
		limitedSolver.solve();
		const secondEnd = new Vector3();
		limitedBones[ 4 ].getWorldPosition( secondEnd );
		assertVec3Close( firstEnd, secondEnd, 1e-3, 'cone-limited FABRIK stable across re-solves' );

		// Verify every consecutive segment bend stays within maxAngle
		const dPrev = new Vector3( 0, 1, 0 );
		const dCur = new Vector3();
		for ( let i = 0; i < 4; i ++ ) {

			limitedBones[ i ].getWorldPosition( p0 );
			limitedBones[ i + 1 ].getWorldPosition( p1 );
			dCur.subVectors( p1, p0 ).normalize();
			assert.ok(
				dPrev.angleTo( dCur ) <= maxAngle + 1e-3,
				`segment ${i} angle ${dPrev.angleTo( dCur )} exceeds maxAngle ${maxAngle}`
			);
			dPrev.copy( dCur );

		}

	} );

	it( 'IKRig evaluates ordered solvers and skips disabled solvers', () => {

		const order = [];
		const s1 = { enabled: true, solve: () => order.push( 's1' ) };
		const s2 = { enabled: false, solve: () => order.push( 's2' ) };
		const s3 = { enabled: true, solve: () => order.push( 's3' ) };

		const rig = new IKRig().add( s1 ).add( s2 ).add( s3 );
		rig.solve();
		assert.deepEqual( order, [ 's1', 's3' ] );

		rig.remove( s1 );
		order.length = 0;
		rig.solve();
		assert.deepEqual( order, [ 's3' ] );

		rig.clear();
		order.length = 0;
		rig.solve();
		assert.deepEqual( order, [] );

	} );

} );

// ---------------------------------------------------------------------------
// 4. Constraints (AimConstraint, ParentConstraint, FootLockConstraint, ConstraintStack)
// ---------------------------------------------------------------------------

describe( 'Constraints', () => {

	it( 'AimConstraint aims custom local axes toward target with worldUpObject and maxAngle', () => {

		const parent = new Group();
		parent.rotation.y = Math.PI / 4;

		const head = new Object3D();
		head.position.set( 0, 1, 0 );
		parent.add( head );
		parent.updateMatrixWorld( true );

		const targetObj = new Object3D();
		targetObj.position.set( 5, 3, - 2 );
		targetObj.updateMatrixWorld( true );

		const aim = new AimConstraint( {
			object: head,
			target: targetObj,
			aimAxis: new Vector3( 1, 0, 0 ),
			upAxis: new Vector3( 0, 1, 0 ),
			worldUpVector: new Vector3( 0, 1, 0 )
		} );

		aim.update();

		const headPos = new Vector3();
		const headQuat = new Quaternion();
		head.getWorldPosition( headPos );
		head.getWorldQuaternion( headQuat );

		const actualAimDir = new Vector3( 1, 0, 0 ).applyQuaternion( headQuat ).normalize();
		const expectedAimDir = new Vector3().subVectors( targetObj.position, headPos ).normalize();
		assertClose( actualAimDir.dot( expectedAimDir ), 1, 1e-5, 'custom aimAxis points directly at target' );

		// maxAngle clamp from identity orientation
		const clamped = new Object3D();
		const maxAngle = Math.PI / 6;
		const clampAim = new AimConstraint( clamped, new Vector3( 0, 0, - 5 ), {
			aimAxis: new Vector3( 0, 0, 1 ),
			maxAngle
		} );
		clampAim.update();
		assertClose( clamped.quaternion.angleTo( new Quaternion() ), maxAngle, 1e-4, 'AimConstraint maxAngle clamp' );

		// worldUpObject roll test
		const upObj = new Object3D();
		upObj.rotation.z = Math.PI / 2; // world up becomes (-1, 0, 0)
		upObj.updateMatrixWorld( true );

		const rolled = new Object3D();
		const upAim = new AimConstraint( rolled, new Vector3( 0, 0, 10 ), {
			worldUpObject: upObj
		} );
		upAim.update();
		const rolledUp = new Vector3( 0, 1, 0 ).applyQuaternion( rolled.quaternion );
		assertVec3Close( rolledUp, new Vector3( - 1, 0, 0 ), 1e-4, 'worldUpObject alignment' );

	} );

	it( 'ParentConstraint performs offset-preserving pickup and weighted multi-parent handoff', () => {

		const handA = new Object3D();
		handA.position.set( 1, 2, 0 );
		handA.updateMatrixWorld( true );

		const handB = new Object3D();
		handB.position.set( 5, 2, 0 );
		handB.rotation.y = Math.PI / 2;
		handB.updateMatrixWorld( true );

		const prop = new Object3D();
		prop.position.set( 1, 2.5, 0 ); // 0.5m above handA
		prop.updateMatrixWorld( true );

		const pc = new ParentConstraint( prop );
		pc.addSource( handA, 1, true ); // maintainOffset = true

		// Initial update must produce zero pop
		pc.update();
		assertVec3Close( prop.position, new Vector3( 1, 2.5, 0 ), 1e-5, 'zero pop on maintainOffset' );

		// Move & rotate handA 90 deg around Z: local +Y offset (0, 0.5, 0) rotates to (-0.5, 0, 0)
		handA.position.set( 3, 2, 0 );
		handA.rotation.z = Math.PI / 2;
		handA.updateMatrixWorld( true );
		pc.update();
		assertVec3Close( prop.position, new Vector3( 2.5, 2, 0 ), 1e-4, 'rigid offset follow' );

		// Reset for clean 2-parent handoff test (maintainOffset = false)
		const prop2 = new Object3D();
		handA.position.set( 0, 0, 0 );
		handA.rotation.set( 0, 0, 0 );
		handA.updateMatrixWorld( true );

		const handoff = new ParentConstraint( prop2 )
			.addSource( handA, 1, false )
			.addSource( handB, 0, false );

		handoff.update();
		assertVec3Close( prop2.position, new Vector3( 0, 0, 0 ), 1e-5 );

		// Mid handoff (50% handA, 50% handB)
		handoff.setSourceWeight( handA, 0.5 ).setSourceWeight( handB, 0.5 );
		handoff.update();
		assertVec3Close( prop2.position, new Vector3( 2.5, 1, 0 ), 1e-4, 'midpoint handoff position' );
		assertClose( prop2.quaternion.angleTo( new Quaternion() ), Math.PI / 4, 1e-4, 'midpoint handoff rotation' );

		// Complete transfer to handB
		handoff.setSourceWeight( handA, 0 ).setSourceWeight( handB, 1 );
		handoff.update();
		assertVec3Close( prop2.position, new Vector3( 5, 2, 0 ), 1e-4 );
		assertClose( prop2.quaternion.angleTo( handB.quaternion ), 0, 1e-4 );

		// Partial pickup (totalSourceWeight = 0.5 blends 50% from current pose to handB)
		const prop3 = new Object3D();
		prop3.position.set( 1, 2, 0 );
		prop3.updateMatrixWorld( true );
		const pickup = new ParentConstraint( prop3 ).addSource( handB, 0.5, false );
		pickup.update();
		assertVec3Close( prop3.position, new Vector3( 3, 2, 0 ), 1e-4, 'partial source weight pickup position' );
		assertClose( prop3.quaternion.angleTo( new Quaternion() ), Math.PI / 4, 1e-4, 'partial source weight pickup rotation' );

	} );

	it( 'FootLockConstraint grounds against floorY, prevents foot sliding with pinPosition, and raycasts sloped ramps', () => {

		const foot = new Object3D();
		foot.position.set( 1, - 0.4, 2 );
		foot.updateMatrixWorld( true );

		const lock = new FootLockConstraint( foot, {
			floorY: 0,
			footHeight: 0.1,
			lockWeight: 0
		} );

		// Below floor => clamped up to floorY + footHeight
		lock.update();
		assertClose( foot.position.y, 0.1, 1e-5 );
		assert.equal( lock.isGrounded, true );

		// Lifted mid-step => stays aloft when lockWeight = 0
		foot.position.set( 1.5, 0.8, 2.5 );
		lock.update();
		assertClose( foot.position.y, 0.8, 1e-5 );
		assert.equal( lock.isGrounded, false );

		// Pin foot against sliding when lockWeight = 1
		lock.pinPosition = new Vector3( 1.0, 0.1, 2.0 );
		lock.lockWeight = 1.0;
		foot.position.set( 1.4, 0.25, 2.3 ); // animation tries to slide foot
		lock.update();
		assertVec3Close( foot.position, new Vector3( 1.0, 0.1, 2.0 ), 1e-5, 'pinned foot eliminates sliding' );

		// Raycasted sloped ramp + ankle tilt alignment
		const rampGeo = new PlaneGeometry( 20, 20 );
		rampGeo.rotateX( - Math.PI / 2 ); // horizontal plane facing +Y
		const ramp = new Mesh( rampGeo, new MeshBasicMaterial( { side: DoubleSide } ) );
		ramp.position.set( 0, 1.0, 0 );
		ramp.rotation.x = Math.PI / 6; // 30-degree ramp slope
		ramp.updateMatrixWorld( true );

		const expectedNormal = new Vector3( 0, 1, 0 ).applyQuaternion( ramp.quaternion ).normalize();

		const rampFoot = new Object3D();
		rampFoot.position.set( 0, 0.2, 0 ); // below ramp surface at y = 1.0
		rampFoot.updateMatrixWorld( true );

		const rampLock = new FootLockConstraint( rampFoot, {
			colliders: [ ramp ],
			floorY: null,
			footHeight: 0.05,
			alignNormal: true,
			normalWeight: 1
		} );

		rampLock.update();
		assertClose( rampFoot.position.y, 1.05, 1e-3, 'raycasted ramp height + footHeight' );
		const footUp = new Vector3( 0, 1, 0 ).applyQuaternion( rampFoot.quaternion ).normalize();
		assertClose( footUp.dot( expectedNormal ), 1, 1e-4, 'ankle tilted to ramp surface normal' );

	} );

	it( 'ConstraintStack evaluates constraints in strict deterministic order', () => {

		const trace = [];
		const stack = new ConstraintStack()
			.add( { enabled: true, update: () => trace.push( 'parent' ) } )
			.add( { enabled: false, update: () => trace.push( 'disabled' ) } )
			.add( { enabled: true, update: () => trace.push( 'footLock' ) } )
			.add( { enabled: true, update: () => trace.push( 'aim' ) } );

		stack.evaluate();
		assert.deepEqual( trace, [ 'parent', 'footLock', 'aim' ] );

	} );

} );

// ---------------------------------------------------------------------------
// 5. SpringChain
// ---------------------------------------------------------------------------

describe( 'SpringChain', () => {

	it( 'simulates bone chain sag under gravity and wind while preserving exact segment lengths', () => {

		// Horizontal ponytail extending along +X
		const bones = createBoneChain( 4, 0.5, new Vector3( 1, 0, 0 ) );

		const chain = new SpringChain( bones, {
			substepHz: 240,
			stiffness: 20,
			damping: 8,
			gravity: new Vector3( 0, - 9.81, 0 ),
			wind: ( t ) => new Vector3( 0, 0, 6 * Math.sin( t * 4 ) + 4 ),
			lengthConstraint: true
		} );

		chain.step( 0.5, 0 );

		const p0 = new Vector3();
		const p1 = new Vector3();
		const tip = new Vector3();
		bones[ 3 ].getWorldPosition( tip );

		// Tip must sag downward under gravity and deflect into +Z under wind
		assert.ok( tip.y < - 0.15, `expected tip sag y < -0.15, got ${tip.y}` );
		assert.ok( tip.z > 0.05, `expected tip wind deflection z > 0.05, got ${tip.z}` );

		// Exact bone lengths preserved
		for ( let i = 0; i < 3; i ++ ) {

			bones[ i ].getWorldPosition( p0 );
			bones[ i + 1 ].getWorldPosition( p1 );
			assertClose( p0.distanceTo( p1 ), 0.5, 1e-4, `spring bone ${i} length` );

		}

	} );

	it( 'enforces sphere and plane colliders cleanly', () => {

		const bones = createBoneChain( 4, 0.5, new Vector3( 0, - 1, 0 ) );
		bones[ 0 ].position.set( 0, 1.0, 0 );
		bones[ 0 ].updateMatrixWorld( true );

		const floorPlane = new Plane( new Vector3( 0, 1, 0 ), 0 ); // y >= 0
		const headSphere = new Sphere( new Vector3( 0, 0.5, 0 ), 0.4 );

		const chain = new SpringChain( bones, {
			stiffness: 5,
			damping: 10,
			gravity: new Vector3( 0, - 9.81, 0 ),
			colliders: [ floorPlane, headSphere ]
		} );

		chain.step( 0.5, 0 );

		const pos = new Vector3();

		for ( let i = 1; i < bones.length; i ++ ) {

			bones[ i ].getWorldPosition( pos );
			assert.ok( pos.y >= - 1e-3, `particle ${i} penetrated floor plane: y=${pos.y}` );
			assert.ok(
				pos.distanceTo( headSphere.center ) >= headSphere.radius - 1e-2,
				`particle ${i} penetrated sphere collider: dist=${pos.distanceTo( headSphere.center )}`
			);

		}

	} );

	it( 'supports standalone Object3D spring follow, preRoll settling, and bit-for-bit evaluateDeterministic', () => {

		const head = new Group();
		const bones = createBoneChain( 3, 0.5, new Vector3( 1, 0, 0 ) );
		head.add( bones[ 0 ] );
		head.updateMatrixWorld( true );

		const evalPose = ( t ) => {

			head.position.set( Math.sin( t * 3 ) * 1.5, Math.cos( t * 2 ) * 0.4, 0 );
			head.rotation.y = Math.sin( t * 2 ) * 0.5;
			head.updateMatrixWorld( true );

		};

		const chain = new SpringChain( bones, {
			substepHz: 240,
			stiffness: 40,
			damping: 6,
			gravity: new Vector3( 0, - 9.81, 0 ),
			wind: new Vector3( 0, 0, 3 )
		} );

		// preRoll settles the chain below rest height before shot start t = 0
		chain.preRoll( 0.75, evalPose, 0 );
		const settledTip = new Vector3();
		bones[ 2 ].getWorldPosition( settledTip );
		assert.ok( settledTip.y < 0.25, `expected pre-rolled tip sag below 0.25, got ${settledTip.y}` );

		// Evaluate deterministically at t = 0.85
		chain.evaluateDeterministic( 0.85, evalPose, { startTime: 0, preRollSeconds: 0.5 } );
		const tipFirst = new Vector3();
		bones[ 2 ].getWorldPosition( tipFirst );
		const q0First = bones[ 0 ].quaternion.clone();
		const q1First = bones[ 1 ].quaternion.clone();

		// Seek far forward, then backward, then back to t = 0.85
		chain.evaluateDeterministic( 2.1, evalPose, { startTime: 0, preRollSeconds: 0.5 } );
		chain.evaluateDeterministic( 0.2, evalPose, { startTime: 0, preRollSeconds: 0.5 } );
		chain.evaluateDeterministic( 0.85, evalPose, { startTime: 0, preRollSeconds: 0.5 } );

		const tipSecond = new Vector3();
		bones[ 2 ].getWorldPosition( tipSecond );

		// Bit-for-bit identical deterministic output
		assert.equal( tipSecond.x, tipFirst.x );
		assert.equal( tipSecond.y, tipFirst.y );
		assert.equal( tipSecond.z, tipFirst.z );
		assert.equal( bones[ 0 ].quaternion.x, q0First.x );
		assert.equal( bones[ 0 ].quaternion.y, q0First.y );
		assert.equal( bones[ 0 ].quaternion.z, q0First.z );
		assert.equal( bones[ 0 ].quaternion.w, q0First.w );
		assert.equal( bones[ 1 ].quaternion.x, q1First.x );
		assert.equal( bones[ 1 ].quaternion.y, q1First.y );
		assert.equal( bones[ 1 ].quaternion.z, q1First.z );
		assert.equal( bones[ 1 ].quaternion.w, q1First.w );

		// Standalone Object3D spring follower
		const holder = new Group();
		const charm = new Object3D();
		charm.position.set( 0, 0, 0 );
		holder.add( charm );
		holder.updateMatrixWorld( true );

		const standalone = new SpringChain( charm, {
			stiffness: 100,
			damping: 10,
			gravity: new Vector3( 0, 0, 0 )
		} );

		const moveHolder = ( t ) => {

			holder.position.set( t >= 0.05 ? 4 : 0, 0, 0 );
			holder.updateMatrixWorld( true );

		};

		standalone.evaluateDeterministic( 0.15, moveHolder, { startTime: 0, preRollSeconds: 0 } );
		const midCharmPos = new Vector3();
		charm.getWorldPosition( midCharmPos );
		assert.ok( midCharmPos.x > 0.2 && midCharmPos.x < 3.9, `expected lagging standalone spring, got x=${midCharmPos.x}` );

		standalone.evaluateDeterministic( 1.5, moveHolder, { startTime: 0, preRollSeconds: 0 } );
		const settledCharmPos = new Vector3();
		charm.getWorldPosition( settledCharmPos );
		assertClose( settledCharmPos.x, 4, 1e-2, 'standalone spring settles to target' );

	} );

} );

// ---------------------------------------------------------------------------
// 6. Full Phase 4 Pipeline Integration (Sequencer + IK + Constraints + Spring)
// ---------------------------------------------------------------------------

describe( 'Phase 4 Pipeline Integration', () => {

	it( 'evaluates Sequencer + IKRig + Constraints + SpringChain deterministically across random seeks', () => {

		const rigRoot = new Group();
		const legBones = createBoneChain( 3, 1.0, new Vector3( 0, - 1, 0 ) );
		legBones[ 0 ].position.set( 0, 2, 0 );
		rigRoot.add( legBones[ 0 ] );

		const ponytail = createBoneChain( 3, 0.4, new Vector3( 0, 0, - 1 ) );
		ponytail[ 0 ].position.set( 0, 2.5, 0 );
		rigRoot.add( ponytail[ 0 ] );

		const footTarget = new Object3D();
		footTarget.position.set( 0, - 0.3, 0.4 );
		footTarget.updateMatrixWorld( true );

		const headAimObj = new Object3D();
		headAimObj.position.set( 0, 2.5, 0 );
		rigRoot.add( headAimObj );

		const camA = new PerspectiveCamera();
		const camB = new PerspectiveCamera();

		const hipClip = new AnimationClip( 'Bounce', 1.0, [
			new VectorKeyframeTrack( 'Bone_0.position', [ 0, 0.5, 1 ], [ 0, 2.0, 0, 0, 1.8, 0, 0, 2.0, 0 ] )
		] );

		const footLock = new FootLockConstraint( footTarget, {
			floorY: 0,
			footHeight: 0.05,
			lockWeight: 1,
			pinPosition: new Vector3( 0, 0.05, 0.4 )
		} );

		const legIK = new TwoBoneIKSolver( {
			root: legBones[ 0 ],
			mid: legBones[ 1 ],
			end: legBones[ 2 ],
			target: footTarget,
			poleTarget: new Vector3( 0, 1, 2 )
		} );

		const aimHead = new AimConstraint( headAimObj, camA, {
			aimAxis: new Vector3( 0, 0, 1 )
		} );

		const ikRig = new IKRig().add( legIK );
		const constraints = new ConstraintStack().add( footLock ).add( aimHead );

		const hairSpring = new SpringChain( ponytail, {
			substepHz: 240,
			stiffness: 60,
			damping: 8,
			gravity: new Vector3( 0, - 9.81, 0 )
		} );

		const seq = new Sequencer()
			.addCameraCut( { name: 'shot1', start: 0, end: 1, camera: camA } )
			.addCameraCut( { name: 'shot2', start: 1, end: 2, camera: camB } )
			.addClipTrack( { root: rigRoot, clip: hipClip, start: 0, end: 2, stepFps: 12 } )
			.addPropertyTrack( {
				target: camA,
				property: 'position',
				interpolation: 'bezier',
				keyframes: [
					{ time: 0, value: new Vector3( - 2, 2.5, 4 ), outTangent: [ 0.3, 0 ] },
					{ time: 1, value: new Vector3( 2, 2.5, 4 ), inTangent: [ 0.7, 1 ] }
				]
			} )
			.addCallbackTrack( {
				start: 0,
				end: 2,
				evaluate: () => {

					constraints.evaluate();
					ikRig.solve();

				}
			} );

		const evaluateFullFrame = ( t ) => {

			// Reset foot target to animated pre-lock pose before deterministic evaluation
			footTarget.position.set( 0.2 * t, - 0.3, 0.4 + 0.1 * t );
			seq.evaluate( t );
			hairSpring.evaluateDeterministic( t, ( st ) => {

				seq.evaluate( st );

			}, { startTime: 0, preRollSeconds: 0.25 } );

		};

		evaluateFullFrame( 0.6 );

		const ankleA = new Vector3();
		const hairTipA = new Vector3();
		legBones[ 2 ].getWorldPosition( ankleA );
		ponytail[ 2 ].getWorldPosition( hairTipA );
		const headQuatA = headAimObj.quaternion.clone();

		// Ankle must be grounded and locked cleanly onto pinPosition (0, 0.05, 0.4)
		assertVec3Close( ankleA, new Vector3( 0, 0.05, 0.4 ), 1e-3, 'integrated footLock + 2-bone IK' );

		// Seek to shot 2 then back to t = 0.6 and verify bit-for-bit identical output
		evaluateFullFrame( 1.4 );
		assert.equal( seq.activeCamera, camB );

		evaluateFullFrame( 0.6 );
		assert.equal( seq.activeCamera, camA );

		const ankleB = new Vector3();
		const hairTipB = new Vector3();
		legBones[ 2 ].getWorldPosition( ankleB );
		ponytail[ 2 ].getWorldPosition( hairTipB );

		assert.equal( ankleB.x, ankleA.x );
		assert.equal( ankleB.y, ankleA.y );
		assert.equal( ankleB.z, ankleA.z );
		assert.equal( hairTipB.x, hairTipA.x );
		assert.equal( hairTipB.y, hairTipA.y );
		assert.equal( hairTipB.z, hairTipA.z );
		assert.equal( headAimObj.quaternion.x, headQuatA.x );
		assert.equal( headAimObj.quaternion.y, headQuatA.y );
		assert.equal( headAimObj.quaternion.z, headQuatA.z );
		assert.equal( headAimObj.quaternion.w, headQuatA.w );

		seq.dispose();

	} );

} );
