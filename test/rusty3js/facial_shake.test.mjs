import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	Bone,
	BoxGeometry,
	Euler,
	Group,
	Mesh,
	MeshBasicMaterial,
	PerspectiveCamera,
	Quaternion,
	Vector3
} from 'three';

import { buildStylizedCharacter } from '../../examples/jsm/animation/StylizedCharacterBuilder.js';
import { AutoBlink, IdleBreathing, LipSyncTrack } from '../../examples/jsm/animation/LipSync.js';
import {
	ARKIT_BLENDSHAPES,
	FACIAL_EMOTIONS,
	FacialRig
} from '../../examples/jsm/animation/FacialRig.js';
import { CineCamera } from '../../examples/jsm/cine/CineCamera.js';
import { CameraRig } from '../../examples/jsm/cine/CameraRig.js';
import {
	CAMERA_SHAKE_PRESETS,
	CameraShakeController,
	evaluateShakeOffset
} from '../../examples/jsm/cine/CameraShakePresets.js';

function assertClose( actual, expected, eps = 1e-5, msg = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${msg ? msg + ': ' : ''}expected ${expected} (±${eps}), got ${actual}`
	);

}

function assertVec3Close( actual, expected, eps = 1e-5, msg = '' ) {

	assertClose( actual.x, expected.x, eps, `${msg} x` );
	assertClose( actual.y, expected.y, eps, `${msg} y` );
	assertClose( actual.z, expected.z, eps, `${msg} z` );

}

function createSyntheticARKitMesh( blendshapeNames = ARKIT_BLENDSHAPES, name = 'ARKitHeadMesh' ) {

	const geo = new BoxGeometry( 0.2, 0.25, 0.2 );
	const mat = new MeshBasicMaterial();
	const mesh = new Mesh( geo, mat );
	mesh.name = name;
	mesh.morphTargetDictionary = {};
	mesh.morphTargetInfluences = new Array( blendshapeNames.length ).fill( 0 );

	for ( let i = 0; i < blendshapeNames.length; i ++ ) {

		mesh.morphTargetDictionary[ blendshapeNames[ i ] ] = i;

	}

	return mesh;

}

function getMorph( mesh, key ) {

	const idx = mesh.morphTargetDictionary[ key ];
	assert.notEqual( idx, undefined, `Missing morph target "${key}"` );
	return mesh.morphTargetInfluences[ idx ];

}

// ---------------------------------------------------------------------------
// 1. FacialRig — Constants, Emotions & ARKit 52 Blendshapes
// ---------------------------------------------------------------------------

describe( 'FacialRig constants', () => {

	it( 'exports deeply frozen FACIAL_EMOTIONS with all 8 emotions and frozen ARKIT_BLENDSHAPES', () => {

		const expectedEmotions = [
			'neutral',
			'happy',
			'sad',
			'angry',
			'surprised',
			'skeptical',
			'confident',
			'thinking'
		];

		assert.strictEqual( Object.isFrozen( FACIAL_EMOTIONS ), true );
		assert.deepStrictEqual( Object.keys( FACIAL_EMOTIONS ), expectedEmotions );

		for ( const key of expectedEmotions ) {

			const emo = FACIAL_EMOTIONS[ key ];
			assert.ok( emo, `Missing emotion ${key}` );
			assert.strictEqual( Object.isFrozen( emo ), true, `Emotion ${key} must be frozen` );
			assert.strictEqual( emo.name, key );

		}

		assert.strictEqual( Object.isFrozen( ARKIT_BLENDSHAPES ), true );
		assert.strictEqual( ARKIT_BLENDSHAPES.length, 52 );
		assert.ok( ARKIT_BLENDSHAPES.includes( 'jawOpen' ) );
		assert.ok( ARKIT_BLENDSHAPES.includes( 'eyeBlinkLeft' ) );
		assert.ok( ARKIT_BLENDSHAPES.includes( 'eyeBlinkRight' ) );
		assert.ok( ARKIT_BLENDSHAPES.includes( 'mouthSmileLeft' ) );
		assert.ok( ARKIT_BLENDSHAPES.includes( 'mouthSmileRight' ) );
		assert.ok( ARKIT_BLENDSHAPES.includes( 'browInnerUp' ) );

	} );

} );

// ---------------------------------------------------------------------------
// 2. FacialRig — StylizedCharacterBuilder Procedural Rig Integration
// ---------------------------------------------------------------------------

describe( 'FacialRig with StylizedCharacterBuilder', () => {

	it( 'auto-detects stylized mode and evaluates all 8 FACIAL_EMOTIONS distinctly', () => {

		const character = buildStylizedCharacter( { archetype: 'EXPLAINER_HOST', name: 'Host' } );
		const rig = new FacialRig( character, { seed: 101 } );

		assert.strictEqual( rig.mode, 'stylized' );

		const bindBrowLY = character.face.browL.position.y;
		const bindBrowRY = character.face.browR.position.y;
		const bindLidLX = character.face.lidL.rotation.x;
		const bindLidRX = character.face.lidR.rotation.x;
		const bindJawX = character.bones.jaw.rotation.x;
		const bindHeadX = character.bones.head.rotation.x;
		const bindHeadZ = character.bones.head.rotation.z;
		const bindPupilL = character.face.pupilL.position.clone();
		const mouthMesh = character.bones.jaw.getObjectByName( 'MouthMesh' );
		const bindMouthScaleX = mouthMesh.scale.x;

		// Happy
		rig.setEmotion( 'happy', 1.0 );
		const happySnap = rig.evaluate( 0.5, { saccades: false, headMicroMotion: false } );
		assert.strictEqual( happySnap.dominantEmotion, 'happy' );
		assert.ok( happySnap.smile > 0.7 );
		assert.ok( mouthMesh.scale.x > bindMouthScaleX, 'Happy should widen stylized mouth' );
		assert.ok( character.face.browL.position.y > bindBrowLY, 'Happy should lift brows' );
		assert.strictEqual( character.getExpressionState().name, 'happy' );

		// Surprised
		rig.setEmotion( 'surprised', 1.0 );
		const surpSnap = rig.evaluate( 0.5, { saccades: false, headMicroMotion: false } );
		assert.strictEqual( surpSnap.dominantEmotion, 'surprised' );
		assert.ok( character.bones.jaw.rotation.x > bindJawX + 0.15, 'Surprised should open jaw significantly' );
		assert.ok( character.face.browL.position.y > bindBrowLY + 0.01, 'Surprised should raise brows high' );
		assert.ok( character.face.lidL.rotation.x < bindLidLX, 'Surprised should widen eyelids' );

		// Angry
		rig.setEmotion( 'angry', 1.0 );
		const angrySnap = rig.evaluate( 0.5, { saccades: false, headMicroMotion: false } );
		assert.strictEqual( angrySnap.dominantEmotion, 'angry' );
		assert.ok( angrySnap.browFurrow >= 0.85 );
		assert.ok( character.face.browL.position.y < bindBrowLY, 'Angry should lower brows' );
		assert.ok( character.face.browL.rotation.z > 0.1, 'Angry should tilt inner brow downward' );

		// Sad
		rig.setEmotion( 'sad', 1.0 );
		const sadSnap = rig.evaluate( 0.5, { saccades: false, headMicroMotion: false } );
		assert.strictEqual( sadSnap.dominantEmotion, 'sad' );
		assert.ok( sadSnap.frown >= 0.7 );
		assert.ok( character.face.browL.rotation.z < 0, 'Sad should lift inner brow upward' );
		assert.ok( character.bones.head.rotation.x > bindHeadX, 'Sad should subtly bow head down' );

		// Skeptical (asymmetric brows and eyes)
		rig.setEmotion( 'skeptical', 1.0 );
		const skepSnap = rig.evaluate( 0.5, { saccades: false, headMicroMotion: false } );
		assert.strictEqual( skepSnap.dominantEmotion, 'skeptical' );
		assert.ok(
			character.face.browL.position.y > character.face.browR.position.y + 0.005,
			'Skeptical should arch left brow higher than right brow'
		);
		assert.ok(
			character.face.lidR.rotation.x > character.face.lidL.rotation.x,
			'Skeptical should narrow right eyelid more than left'
		);
		assert.ok( character.bones.head.rotation.z < bindHeadZ, 'Skeptical should tilt head' );

		// Confident
		rig.setEmotion( 'confident', 1.0 );
		const confSnap = rig.evaluate( 0.5, { saccades: false, headMicroMotion: false } );
		assert.strictEqual( confSnap.dominantEmotion, 'confident' );
		assert.ok( confSnap.smile > 0.4 );
		assert.ok( character.bones.head.rotation.x < bindHeadX, 'Confident should lift chin slightly' );

		// Thinking
		rig.setEmotion( 'thinking', 1.0 );
		const thinkSnap = rig.evaluate( 0.5, { saccades: false, headMicroMotion: false } );
		assert.strictEqual( thinkSnap.dominantEmotion, 'thinking' );
		assert.ok( character.face.pupilL.position.x > bindPupilL.x, 'Thinking should shift gaze aside' );
		assert.ok( character.face.pupilL.position.y > bindPupilL.y, 'Thinking should shift gaze upward' );
		assert.ok( character.bones.head.rotation.z > bindHeadZ, 'Thinking should tilt head' );

		// Neutral
		rig.setEmotion( 'neutral', 1.0 );
		const neutSnap = rig.evaluate( 0.5, { saccades: false, headMicroMotion: false } );
		assert.strictEqual( neutSnap.dominantEmotion, 'neutral' );
		assertClose( character.face.browL.position.y, bindBrowLY, 1e-6 );
		assertClose( character.face.browR.position.y, bindBrowRY, 1e-6 );
		assertClose( character.face.lidL.rotation.x, bindLidLX, 1e-6 );
		assertClose( character.face.lidR.rotation.x, bindLidRX, 1e-6 );
		assertClose( character.bones.jaw.rotation.x, bindJawX, 1e-6 );
		assertVec3Close( character.face.pupilL.position, bindPupilL, 1e-6 );

		assert.throws( () => rig.setEmotion( 'NON_EXISTENT_EMOTION' ) );

		character.dispose();

	} );

	it( 'supports weighted multi-emotion stacking, manual channels, LipSyncTrack, AutoBlink, IdleBreathing, saccades, and reset()', () => {

		const character = buildStylizedCharacter( { archetype: 'CHIBI_MASCOT' } );
		const rig = new FacialRig( character, { seed: 77 } );

		const bindBrowL = character.face.browL.position.clone();
		const bindLidLRotX = character.face.lidL.rotation.x;
		const bindLidRRotX = character.face.lidR.rotation.x;
		const bindPupilL = character.face.pupilL.position.clone();
		const bindPupilR = character.face.pupilR.position.clone();
		const bindJawX = character.bones.jaw.rotation.x;
		const bindHeadRot = character.bones.head.rotation.clone();

		// 1. Multi-emotion blending
		rig.setEmotionWeights( { happy: 0.6, surprised: 0.3 } );
		const blendSnap = rig.evaluate( 0.0, { saccades: false, headMicroMotion: false } );
		assertClose( blendSnap.smile, FACIAL_EMOTIONS.happy.smile * 0.6, 1e-6 );
		assertClose(
			blendSnap.browUpL,
			FACIAL_EMOTIONS.happy.browUpL * 0.6 + FACIAL_EMOTIONS.surprised.browUpL * 0.3,
			1e-6
		);
		assertClose(
			blendSnap.jawOpen,
			FACIAL_EMOTIONS.happy.jawOpen * 0.6 + FACIAL_EMOTIONS.surprised.jawOpen * 0.3,
			1e-6
		);

		// 2. LipSyncTrack + AutoBlink + IdleBreathing integration
		const lipSync = new LipSyncTrack( {
			words: [
				{ word: 'father', start: 0.5, end: 1.1 }
			]
		} );
		const autoBlink = new AutoBlink( { seed: 9, minInterval: 0.8, maxInterval: 1.2 } );
		const breathing = new IdleBreathing( { seed: 5, rateHz: 0.25, amplitude: 1.0 } );

		rig.setEmotion( 'neutral', 1.0 );

		// Silent before speech vs active speech during 'father' ('aa' vowel)
		const silentSnap = rig.evaluate( 0.1, {
			lipSyncTrack: lipSync,
			autoBlink,
			idleBreathing: breathing,
			saccades: false,
			headMicroMotion: false
		} );
		assertClose( silentSnap.jawOpen, 0, 1e-5 );

		const speakSnap = rig.evaluate( 0.72, {
			lipSyncTrack: lipSync,
			autoBlink,
			idleBreathing: breathing,
			saccades: false,
			headMicroMotion: false
		} );
		assert.ok( speakSnap.jawOpen > 0.3, `Expected active jawOpen during speech, got ${speakSnap.jawOpen}` );
		assert.ok( character.bones.jaw.rotation.x > bindJawX + 0.1 );
		assertClose( speakSnap.headNod, breathing.evaluate( 0.72 ).headNod, 1e-6 );

		// Find exact peak blink timestamp from AutoBlink and confirm eyelid closure
		const blinkEvents = autoBlink.getEventsUpTo( 5.0 );
		assert.ok( blinkEvents.length > 0 );
		const peakBlinkTime = blinkEvents[ 0 ].start + autoBlink.closeDuration;
		const blinkSnap = rig.evaluate( peakBlinkTime, {
			autoBlink,
			saccades: false,
			headMicroMotion: false
		} );
		assertClose( blinkSnap.blinkL, 1.0, 1e-3 );
		assertClose( blinkSnap.blinkR, 1.0, 1e-3 );
		assertClose( character.face.lidL.rotation.x, 0.04, 1e-3 );
		assertClose( character.face.lidR.rotation.x, 0.04, 1e-3 );
		assertClose( character.getExpressionState().blink, 1.0, 1e-3 );

		// 3. Direct manual channel control (wink + look + head tilt)
		rig.setManualChannel( 'blinkL', 1.0 );
		rig.setManualChannel( 'blinkR', 0.0 );
		rig.setManualChannel( 'eyeLookX', 0.8 );
		rig.setManualChannel( 'eyeLookY', - 0.5 );
		rig.setManualChannel( 'headTilt', 0.25 );
		const manualSnap = rig.evaluate( 1.2, { saccades: true, headMicroMotion: true } );
		assertClose( manualSnap.blinkL, 1.0, 1e-6 );
		assertClose( manualSnap.blinkR, 0.0, 1e-6 );
		assertClose( manualSnap.eyeLookX, 0.8, 1e-6 );
		assertClose( manualSnap.eyeLookY, - 0.5, 1e-6 );
		assertClose( manualSnap.headTilt, 0.25, 1e-6 );
		assertClose( character.face.lidL.rotation.x, 0.04, 1e-4 );
		assertClose( character.face.lidR.rotation.x, bindLidRRotX, 1e-4 );
		assert.ok( character.face.pupilL.position.x > bindPupilL.x );
		assert.ok( character.face.pupilL.position.y < bindPupilL.y );
		assert.throws( () => rig.setManualChannel( 'invalidChannel', 0.5 ) );

		// 4. Pure-time eye saccade determinism across random seeks
		rig.clearManualChannels();
		const sA = rig.evaluateEyeSaccades( 3.75, 42 );
		const sMid = rig.evaluateEyeSaccades( 0.15, 42 );
		const sB = rig.evaluateEyeSaccades( 3.75, 42 );
		assert.deepStrictEqual( sA, sB );
		assert.ok( sA.eyeLookX !== sMid.eyeLookX || sA.eyeLookY !== sMid.eyeLookY );

		// Verify pupils move deterministically on random seek
		rig.evaluate( 4.1, { saccades: true, headMicroMotion: true } );
		const pupilAt41 = character.face.pupilL.position.clone();
		const headAt41 = character.bones.head.rotation.clone();
		rig.evaluate( 0.2, { saccades: true, headMicroMotion: true } );
		rig.evaluate( 4.1, { saccades: true, headMicroMotion: true } );
		assertVec3Close( character.face.pupilL.position, pupilAt41, 1e-12 );
		assertClose( character.bones.head.rotation.x, headAt41.x, 1e-12 );
		assertClose( character.bones.head.rotation.z, headAt41.z, 1e-12 );

		// 5. Full reset() restores exact bind state
		rig.reset();
		assert.deepStrictEqual( rig.emotionWeights, { neutral: 1.0 } );
		assertVec3Close( character.face.browL.position, bindBrowL, 1e-6 );
		assertClose( character.face.lidL.rotation.x, bindLidLRotX, 1e-6 );
		assertClose( character.face.lidR.rotation.x, bindLidRRotX, 1e-6 );
		assertVec3Close( character.face.pupilL.position, bindPupilL, 1e-6 );
		assertVec3Close( character.face.pupilR.position, bindPupilR, 1e-6 );
		assertClose( character.bones.jaw.rotation.x, bindJawX, 1e-6 );
		assertClose( character.bones.head.rotation.x, bindHeadRot.x, 1e-6 );
		assertClose( character.bones.head.rotation.z, bindHeadRot.z, 1e-6 );

		character.dispose();

	} );

} );

// ---------------------------------------------------------------------------
// 3. FacialRig — Synthetic ARKit 52-Blendshape Mesh & Group Hierarchy
// ---------------------------------------------------------------------------

describe( 'FacialRig with ARKit 52-blendshape Mesh and Group', () => {

	it( 'drives all 8 emotions, LipSyncTrack, AutoBlink, eye saccades, and reset() cleanly on an ARKit Mesh', () => {

		const mesh = createSyntheticARKitMesh();
		const rig = new FacialRig( mesh, { seed: 314 } );

		assert.strictEqual( rig.mode, 'arkit' );
		assert.strictEqual( rig.morphMeshes.length, 1 );

		// Test all 8 emotions on ARKit blendshapes
		rig.setEmotion( 'happy', 1.0 );
		rig.evaluate( 0, { saccades: false, headMicroMotion: false } );
		assertClose( getMorph( mesh, 'mouthSmileLeft' ), 0.85, 1e-5 );
		assertClose( getMorph( mesh, 'mouthSmileRight' ), 0.85, 1e-5 );
		assertClose( getMorph( mesh, 'mouthFrownLeft' ), 0, 1e-5 );

		rig.setEmotion( 'sad', 1.0 );
		rig.evaluate( 0, { saccades: false, headMicroMotion: false } );
		assertClose( getMorph( mesh, 'mouthFrownLeft' ), 0.78, 1e-5 );
		assertClose( getMorph( mesh, 'browInnerUp' ), 0.75, 1e-5 );
		assertClose( getMorph( mesh, 'mouthSmileLeft' ), 0, 1e-5 );

		rig.setEmotion( 'angry', 1.0 );
		rig.evaluate( 0, { saccades: false, headMicroMotion: false } );
		assertClose( getMorph( mesh, 'browDownLeft' ), 0.90, 1e-5 );
		assertClose( getMorph( mesh, 'browDownRight' ), 0.90, 1e-5 );
		assertClose( getMorph( mesh, 'noseSneerLeft' ), 0.60, 1e-5 );

		rig.setEmotion( 'surprised', 1.0 );
		rig.evaluate( 0, { saccades: false, headMicroMotion: false } );
		assertClose( getMorph( mesh, 'browOuterUpLeft' ), 0.95, 1e-5 );
		assertClose( getMorph( mesh, 'eyeWideLeft' ), 0.85, 1e-5 );
		assertClose( getMorph( mesh, 'jawOpen' ), 0.55, 1e-5 );

		rig.setEmotion( 'skeptical', 1.0 );
		rig.evaluate( 0, { saccades: false, headMicroMotion: false } );
		assert.ok( getMorph( mesh, 'browOuterUpLeft' ) > 0.7 );
		assertClose( getMorph( mesh, 'browOuterUpRight' ), 0, 1e-5 );
		assert.ok( getMorph( mesh, 'browDownRight' ) > getMorph( mesh, 'browDownLeft' ) );
		assert.ok( getMorph( mesh, 'mouthSmileLeft' ) > getMorph( mesh, 'mouthSmileRight' ) );

		rig.setEmotion( 'confident', 1.0 );
		rig.evaluate( 0, { saccades: false, headMicroMotion: false } );
		assert.ok( getMorph( mesh, 'mouthSmileLeft' ) > 0.6 );
		assert.ok( getMorph( mesh, 'mouthSmileRight' ) > 0.5 );

		rig.setEmotion( 'thinking', 1.0 );
		rig.evaluate( 0, { saccades: false, headMicroMotion: false } );
		assertClose( getMorph( mesh, 'mouthPucker' ), 0.45, 1e-5 );
		assert.ok( getMorph( mesh, 'eyeLookOutLeft' ) > 0.2 );
		assert.ok( getMorph( mesh, 'eyeLookInRight' ) > 0.2 );
		assert.ok( getMorph( mesh, 'eyeLookUpLeft' ) > 0.2 );

		// LipSyncTrack + AutoBlink integration
		const lipSync = new LipSyncTrack( {
			words: [
				{ word: 'wow', start: 0.2, end: 0.8 }
			]
		} );
		const autoBlink = new AutoBlink( { seed: 3, minInterval: 0.5, maxInterval: 0.9 } );
		const blinkEv = autoBlink.getEventsUpTo( 3.0 )[ 0 ];
		const blinkPeak = blinkEv.start + autoBlink.closeDuration;

		rig.setEmotion( 'neutral', 1.0 );
		rig.evaluate( 0.5, { lipSyncTrack: lipSync, saccades: false, headMicroMotion: false } );
		assert.ok( getMorph( mesh, 'jawOpen' ) > 0.2, 'LipSync should drive ARKit jawOpen' );
		assert.ok( getMorph( mesh, 'mouthFunnel' ) > 0.2 || getMorph( mesh, 'mouthPucker' ) > 0.2, 'Rounded vowel should drive funnel/pucker' );

		rig.evaluate( blinkPeak, { autoBlink, saccades: false, headMicroMotion: false } );
		assertClose( getMorph( mesh, 'eyeBlinkLeft' ), 1.0, 1e-3 );
		assertClose( getMorph( mesh, 'eyeBlinkRight' ), 1.0, 1e-3 );

		// Saccades determinism on ARKit eyeLook* morphs
		rig.evaluate( 6.25, { saccades: true, headMicroMotion: false } );
		const influencesAt625 = mesh.morphTargetInfluences.slice();
		rig.evaluate( 1.1, { saccades: true, headMicroMotion: false } );
		rig.evaluate( 6.25, { saccades: true, headMicroMotion: false } );
		assert.deepStrictEqual( mesh.morphTargetInfluences, influencesAt625 );

		// Reset clears every single morph target influence back to 0
		rig.reset();

		for ( let i = 0; i < mesh.morphTargetInfluences.length; i ++ ) {

			assert.strictEqual( mesh.morphTargetInfluences[ i ], 0, `Morph index ${i} should reset to 0` );

		}

		mesh.geometry.dispose();
		mesh.material.dispose();

	} );

	it( 'auto-detects multi-mesh Group hierarchies and optional Head bone', () => {

		const group = new Group();
		const headBone = new Bone();
		headBone.name = 'Head';
		const faceMesh = createSyntheticARKitMesh( [ 'jawOpen', 'mouthSmileLeft', 'mouthSmileRight', 'eyeBlinkLeft', 'eyeBlinkRight' ], 'Face' );
		const lashesMesh = createSyntheticARKitMesh( [ 'eyeBlinkLeft', 'eyeBlinkRight' ], 'Eyelashes' );
		group.add( headBone, faceMesh, lashesMesh );

		const rig = new FacialRig( group, { seed: 11 } );
		assert.strictEqual( rig.mode, 'arkit' );
		assert.strictEqual( rig.morphMeshes.length, 2 );

		rig.setEmotion( 'happy', 1.0 );
		rig.setManualChannel( 'blinkL', 0.9 );
		rig.setManualChannel( 'blinkR', 0.9 );
		rig.setManualChannel( 'headNod', 0.15 );
		rig.evaluate( 0.5, { saccades: false, headMicroMotion: false } );

		assertClose( getMorph( faceMesh, 'eyeBlinkLeft' ), 0.9, 1e-6 );
		assertClose( getMorph( lashesMesh, 'eyeBlinkLeft' ), 0.9, 1e-6 );
		assertClose( getMorph( faceMesh, 'mouthSmileLeft' ), 0.85, 1e-6 );
		assertClose( headBone.rotation.x, 0.15, 1e-6 );

		rig.reset();
		assert.strictEqual( getMorph( faceMesh, 'eyeBlinkLeft' ), 0 );
		assert.strictEqual( getMorph( lashesMesh, 'eyeBlinkLeft' ), 0 );
		assert.strictEqual( headBone.rotation.x, 0 );

		faceMesh.geometry.dispose();
		faceMesh.material.dispose();
		lashesMesh.geometry.dispose();
		lashesMesh.material.dispose();

	} );

	it( 'verifies eye saccade fixation holds, seed sensitivity, weight normalization, and all 12 manual channels', () => {

		const rig = new FacialRig( null, { seed: 42 } );
		assert.strictEqual( rig.mode, 'none' );

		// Sample saccades over 10 seconds to verify fixation holds, darts, bounds, and seed variation
		let fixationCount = 0;
		let saccadeCount = 0;
		const seenCells = new Set();

		for ( let i = 0; i <= 200; i ++ ) {

			const t = i * 0.05;
			const s = rig.evaluateEyeSaccades( t, 42 );
			assert.ok( s.eyeLookX >= - 1 && s.eyeLookX <= 1 );
			assert.ok( s.eyeLookY >= - 1 && s.eyeLookY <= 1 );
			seenCells.add( s.fixationIndex );

			if ( s.inSaccade ) {

				saccadeCount ++;

			} else {

				fixationCount ++;

			}

		}

		assert.ok( seenCells.size >= 4, `Expected multiple gaze fixations over 10s, got ${seenCells.size}` );
		assert.ok( fixationCount > saccadeCount * 5, 'Eyes should spend most time in fixation holds punctuated by brief darts' );
		assert.ok( saccadeCount > 0, 'Expected at least one ballistic saccade transition sample' );

		const sSeedA = rig.evaluateEyeSaccades( 2.3, 100 );
		const sSeedB = rig.evaluateEyeSaccades( 2.3, 200 );
		assert.ok( sSeedA.eyeLookX !== sSeedB.eyeLookX || sSeedA.eyeLookY !== sSeedB.eyeLookY );

		// Emotion weights summing > 1 normalize cleanly without exceeding bounds
		rig.setEmotionWeights( { happy: 0.9, surprised: 0.9 } );
		const normSnap = rig.evaluate( 0.0, { saccades: false, headMicroMotion: false } );
		assertClose( normSnap.smile, FACIAL_EMOTIONS.happy.smile * 0.5, 1e-6 );
		assertClose(
			normSnap.browUpL,
			( FACIAL_EMOTIONS.happy.browUpL + FACIAL_EMOTIONS.surprised.browUpL ) * 0.5,
			1e-6
		);

		// All 12 manual channels apply directly and clear via null
		const manualValues = {
			jawOpen: 0.42,
			blinkL: 0.71,
			blinkR: 0.19,
			browUpL: 0.64,
			browUpR: 0.31,
			browFurrow: 0.53,
			smile: 0.88,
			frown: 0.12,
			eyeLookX: - 0.45,
			eyeLookY: 0.37,
			headNod: 0.21,
			headTilt: - 0.18
		};

		for ( const [ ch, val ] of Object.entries( manualValues ) ) {

			rig.setManualChannel( ch, val );

		}

		const manualSnap = rig.evaluate( 1.0, { saccades: true, headMicroMotion: true } );

		for ( const [ ch, val ] of Object.entries( manualValues ) ) {

			assertClose( manualSnap[ ch ], val, 1e-6, `Manual channel ${ch}` );

		}

		// Clearing one manual channel releases it back to emotion evaluation
		rig.setEmotion( 'neutral', 1.0 );
		rig.setManualChannel( 'smile', null );
		const afterClear = rig.evaluate( 1.0, { saccades: false, headMicroMotion: false } );
		assertClose( afterClear.smile, 0, 1e-6 );
		assertClose( afterClear.jawOpen, 0.42, 1e-6 );

	} );

} );

// ---------------------------------------------------------------------------
// 4. CameraShakePresets & evaluateShakeOffset
// ---------------------------------------------------------------------------

describe( 'CameraShakePresets and evaluateShakeOffset', () => {

	const EXPECTED_PRESETS = [
		'HANDHELD_DOC',
		'BREATHING_SUBTLE',
		'TELEPHOTO_DRIFT',
		'ACTION_IMPACT',
		'EXPLOSION_SHOCKWAVE',
		'VEHICLE_VIBRATION',
		'EARTHQUAKE'
	];

	it( 'exports deeply frozen CAMERA_SHAKE_PRESETS with all 7 physically calibrated presets', () => {

		assert.strictEqual( Object.isFrozen( CAMERA_SHAKE_PRESETS ), true );
		assert.deepStrictEqual( Object.keys( CAMERA_SHAKE_PRESETS ), EXPECTED_PRESETS );

		for ( const key of EXPECTED_PRESETS ) {

			const p = CAMERA_SHAKE_PRESETS[ key ];
			assert.strictEqual( p.name, key );
			assert.strictEqual( Object.isFrozen( p ), true );
			assert.strictEqual( Object.isFrozen( p.positionAmplitude ), true );
			assert.strictEqual( Object.isFrozen( p.rotationAmplitude ), true );
			assert.ok( p.frequency > 0 );
			assert.ok( p.positionAmplitude.x > 0 && p.positionAmplitude.y > 0 && p.positionAmplitude.z > 0 );
			assert.ok( p.rotationAmplitude.x > 0 && p.rotationAmplitude.y > 0 && p.rotationAmplitude.z > 0 );

		}

		// Relative physical intensity hierarchy
		assert.ok( CAMERA_SHAKE_PRESETS.BREATHING_SUBTLE.positionAmplitude.y < CAMERA_SHAKE_PRESETS.HANDHELD_DOC.positionAmplitude.y );
		assert.ok( CAMERA_SHAKE_PRESETS.HANDHELD_DOC.positionAmplitude.y < CAMERA_SHAKE_PRESETS.ACTION_IMPACT.positionAmplitude.y );
		assert.ok( CAMERA_SHAKE_PRESETS.ACTION_IMPACT.positionAmplitude.y < CAMERA_SHAKE_PRESETS.EXPLOSION_SHOCKWAVE.positionAmplitude.y );

	} );

	it( 'evaluates all 7 presets deterministically across random seeks and reuses target containers', () => {

		for ( const key of EXPECTED_PRESETS ) {

			const a = evaluateShakeOffset( key, 2.4, 1.0, 42 );
			const mid = evaluateShakeOffset( key, 0.1, 1.0, 42 );
			const b = evaluateShakeOffset( key, 2.4, 1.0, 42 );

			assert.ok( a.position.isVector3 );
			assert.ok( a.rotation.isEuler );
			assert.strictEqual( a.rotation.order, 'YXZ' );

			// Bit-for-bit determinism across random seek 2.4 -> 0.1 -> 2.4
			assert.strictEqual( a.position.x, b.position.x );
			assert.strictEqual( a.position.y, b.position.y );
			assert.strictEqual( a.position.z, b.position.z );
			assert.strictEqual( a.rotation.x, b.rotation.x );
			assert.strictEqual( a.rotation.y, b.rotation.y );
			assert.strictEqual( a.rotation.z, b.rotation.z );

			// Distinct values across timestamps
			assert.ok(
				a.position.distanceTo( mid.position ) > 1e-6 ||
				Math.abs( a.rotation.x - mid.rotation.x ) > 1e-6,
				`Preset ${key} should evolve over time`
			);

			// Bounded within configured amplitudes
			const p = CAMERA_SHAKE_PRESETS[ key ];
			assert.ok( Math.abs( a.position.x ) <= p.positionAmplitude.x + 1e-9 );
			assert.ok( Math.abs( a.position.y ) <= p.positionAmplitude.y + 1e-9 );
			assert.ok( Math.abs( a.position.z ) <= p.positionAmplitude.z + 1e-9 );
			assert.ok( Math.abs( a.rotation.x ) <= p.rotationAmplitude.x + 1e-9 );
			assert.ok( Math.abs( a.rotation.y ) <= p.rotationAmplitude.y + 1e-9 );
			assert.ok( Math.abs( a.rotation.z ) <= p.rotationAmplitude.z + 1e-9 );

		}

		// Target reuse (zero GC churn)
		const reusablePos = new Vector3();
		const reusableRot = new Euler( 0, 0, 0, 'YXZ' );
		const target = { position: reusablePos, rotation: reusableRot };
		const returned = evaluateShakeOffset( 'HANDHELD_DOC', 1.75, 1.0, 99, target );
		assert.strictEqual( returned, target );
		assert.strictEqual( returned.position, reusablePos );
		assert.strictEqual( returned.rotation, reusableRot );

		// Zero intensity produces exact zero
		const zeroed = evaluateShakeOffset( 'EXPLOSION_SHOCKWAVE', 3.2, 0.0, 42 );
		assert.strictEqual( zeroed.position.lengthSq(), 0 );
		assert.strictEqual( zeroed.rotation.x, 0 );
		assert.strictEqual( zeroed.rotation.y, 0 );
		assert.strictEqual( zeroed.rotation.z, 0 );

		// Unknown preset throws
		assert.throws( () => evaluateShakeOffset( 'UNKNOWN_SHAKE', 1.0 ) );

	} );

} );

// ---------------------------------------------------------------------------
// 5. CameraShakeController — Trauma Events & Camera Application
// ---------------------------------------------------------------------------

describe( 'CameraShakeController', () => {

	it( 'computes pure-time quadratic trauma events with zero pre-trigger effect, peak at triggerTime, and monotonic decay', () => {

		const ctrl = new CameraShakeController( {
			preset: 'HANDHELD_DOC',
			intensity: 0.0,
			seed: 42
		} );

		const triggerTime = 1.5;
		const amount = 0.8;
		const decay = 0.75;
		ctrl.addTraumaEvent( triggerTime, amount, decay, 'ACTION_IMPACT' );

		// Zero effect strictly before triggerTime
		for ( const tBefore of [ 0.0, 0.5, 1.4999 ] ) {

			const res = ctrl.evaluate( tBefore );
			assert.strictEqual( res.trauma, 0, `Trauma before triggerTime at t=${tBefore} must be 0` );
			assert.strictEqual( res.position.lengthSq(), 0 );
			assert.strictEqual( res.rotation.x, 0 );
			assert.strictEqual( res.rotation.y, 0 );
			assert.strictEqual( res.rotation.z, 0 );

		}

		// Exact quadratic cinema peak at triggerTime: (amount * exp(0))^2 = 0.64
		const atPeak = ctrl.evaluate( triggerTime );
		assertClose( atPeak.trauma, amount * amount, 1e-12 );
		assert.ok( atPeak.position.length() > 0 || Math.abs( atPeak.rotation.z ) > 0 );

		// Strictly monotonic smooth quadratic exponential decay after triggerTime
		const sampleTimes = [ 1.5, 1.65, 1.85, 2.1, 2.5, 3.2, 4.5 ];
		let prevTrauma = Infinity;

		for ( const t of sampleTimes ) {

			const res = ctrl.evaluate( t );
			const expectedTrauma = Math.pow( amount * Math.exp( - ( t - triggerTime ) / decay ), 2 );
			assertClose( res.trauma, expectedTrauma, 1e-12, `Trauma at t=${t}` );
			assert.ok( res.trauma < prevTrauma, `Trauma must decay strictly monotonically at t=${t}` );
			prevTrauma = res.trauma;

		}

		// Bit-for-bit determinism across random seeks (2.4 -> 0.1 -> 2.4) with ambient + trauma
		ctrl.intensity = 1.0;
		const seekA = ctrl.evaluate( 2.4 );
		ctrl.evaluate( 0.1 );
		const seekB = ctrl.evaluate( 2.4 );
		assert.strictEqual( seekA.trauma, seekB.trauma );
		assert.strictEqual( seekA.position.x, seekB.position.x );
		assert.strictEqual( seekA.position.y, seekB.position.y );
		assert.strictEqual( seekA.position.z, seekB.position.z );
		assert.strictEqual( seekA.rotation.x, seekB.rotation.x );
		assert.strictEqual( seekA.rotation.y, seekB.rotation.y );
		assert.strictEqual( seekA.rotation.z, seekB.rotation.z );

		// Multiple overlapping events clamp trauma cleanly to <= 1.0 and clearTraumaEvents() resets
		ctrl.addTraumaEvent( 1.5, 0.9, 0.5, 'EXPLOSION_SHOCKWAVE' );
		const stacked = ctrl.evaluate( 1.5 );
		assert.strictEqual( stacked.trauma, 1.0 );

		ctrl.clearTraumaEvents();
		assert.strictEqual( ctrl.evaluate( 1.5 ).trauma, 0 );

	} );

	it( 'applies camera-local shake cleanly onto CineCamera and PerspectiveCamera without mutating base pose', () => {

		const ctrl = new CameraShakeController( {
			preset: 'TELEPHOTO_DRIFT',
			intensity: 1.0,
			seed: 777,
			positionScale: 1.5,
			rotationScale: 1.2
		} );
		ctrl.setPreset( 'HANDHELD_DOC' );
		assert.strictEqual( ctrl.presetName, 'HANDHELD_DOC' );
		assert.throws( () => ctrl.setPreset( 'NO_SUCH_PRESET' ) );

		const cineCam = new CineCamera( { focalLength: 50, sensorPreset: 'FULL_FRAME' } );
		const perspCam = new PerspectiveCamera( 45, 16 / 9, 0.1, 100 );

		const basePos = new Vector3( 2.0, 1.65, 5.0 );
		const baseQuat = new Quaternion().setFromEuler( new Euler( 0, Math.PI * 0.5, 0, 'YXZ' ) );
		const basePosSnapshot = basePos.clone();
		const baseQuatSnapshot = baseQuat.clone();

		// Apply to CineCamera at t = 2.4 -> 0.1 -> 2.4
		const appliedA = ctrl.applyToCamera( cineCam, 2.4, basePos, baseQuat );
		const posAt24 = cineCam.position.clone();
		const quatAt24 = cineCam.quaternion.clone();

		// Base pose inputs must remain strictly unmutated
		assertVec3Close( basePos, basePosSnapshot, 0 );
		assertClose( baseQuat.x, baseQuatSnapshot.x, 0 );
		assertClose( baseQuat.y, baseQuatSnapshot.y, 0 );
		assertClose( baseQuat.z, baseQuatSnapshot.z, 0 );
		assertClose( baseQuat.w, baseQuatSnapshot.w, 0 );

		// Camera-local translation should be rotated by baseQuat (+90deg Y maps local +X to world -Z)
		const expectedWorldOffset = appliedA.position.clone().applyQuaternion( baseQuat );
		assertVec3Close( cineCam.position, basePos.clone().add( expectedWorldOffset ), 1e-12 );

		// Random seek roundtrip yields bit-for-bit identical camera transform
		ctrl.applyToCamera( cineCam, 0.1, basePos, baseQuat );
		ctrl.applyToCamera( cineCam, 2.4, basePos, baseQuat );
		assert.strictEqual( cineCam.position.x, posAt24.x );
		assert.strictEqual( cineCam.position.y, posAt24.y );
		assert.strictEqual( cineCam.position.z, posAt24.z );
		assert.strictEqual( cineCam.quaternion.x, quatAt24.x );
		assert.strictEqual( cineCam.quaternion.y, quatAt24.y );
		assert.strictEqual( cineCam.quaternion.z, quatAt24.z );
		assert.strictEqual( cineCam.quaternion.w, quatAt24.w );

		// Identical behavior on standard PerspectiveCamera
		ctrl.applyToCamera( perspCam, 2.4, basePos, baseQuat );
		assertVec3Close( perspCam.position, posAt24, 1e-12 );
		assertClose( perspCam.quaternion.x, quatAt24.x, 1e-12 );
		assertClose( perspCam.quaternion.y, quatAt24.y, 1e-12 );
		assertClose( perspCam.quaternion.z, quatAt24.z, 1e-12 );
		assertClose( perspCam.quaternion.w, quatAt24.w, 1e-12 );

		// Zero shake restores exact base pose
		ctrl.intensity = 0;
		ctrl.clearTraumaEvents();
		ctrl.applyToCamera( perspCam, 2.4, basePos, baseQuat );
		assertVec3Close( perspCam.position, basePos, 1e-12 );
		assertClose( perspCam.quaternion.x, baseQuat.x, 1e-12 );
		assertClose( perspCam.quaternion.y, baseQuat.y, 1e-12 );
		assertClose( perspCam.quaternion.z, baseQuat.z, 1e-12 );
		assertClose( perspCam.quaternion.w, baseQuat.w, 1e-12 );

	} );

	it( 'integrates seamlessly with CameraRig, reuses controller evaluate targets, and maintains C2 sub-frame continuity', () => {

		const cam = new CineCamera( { focalLength: 85, sensorPreset: 'FULL_FRAME' } );
		const rig = new CameraRig( cam, {
			mode: 'spline',
			basePosition: new Vector3( 0, 1.6, 4.0 ),
			targetPosition: new Vector3( 0, 1.5, 0 ),
			duration: 4.0
		} );
		const shake = new CameraShakeController( {
			preset: 'TELEPHOTO_DRIFT',
			intensity: 1.0,
			seed: 2026
		} );
		shake.addTraumaEvent( 1.0, 0.7, 0.6, 'ACTION_IMPACT' );

		// Zero-GC target reuse on controller.evaluate
		const reusePos = new Vector3();
		const reuseRot = new Euler( 0, 0, 0, 'YXZ' );
		const reuseTarget = { position: reusePos, rotation: reuseRot, trauma: 0 };
		const evalOut = shake.evaluate( 1.2, reuseTarget );
		assert.strictEqual( evalOut, reuseTarget );
		assert.strictEqual( evalOut.position, reusePos );
		assert.strictEqual( evalOut.rotation, reuseRot );
		assert.ok( evalOut.trauma > 0 );

		// Sub-frame smoothness for OfflineAccumulator shutter sampling (dt = 1/1200 s)
		const subA = shake.evaluate( 1.35 );
		const subB = shake.evaluate( 1.35 + ( 1 / 1200 ) );
		assert.ok( subA.position.distanceTo( subB.position ) < 0.005, 'Sub-frame position delta must remain smooth' );
		assert.ok( Math.abs( subA.rotation.z - subB.rotation.z ) < 0.005, 'Sub-frame rotation delta must remain smooth' );

		// CameraRig + CameraShakeController random-access seek (omitting explicit basePosition/baseQuaternion)
		rig.evaluate( 1.8 );
		shake.applyToCamera( cam, 1.8 );
		const camPos18 = cam.position.clone();
		const camQuat18 = cam.quaternion.clone();

		rig.evaluate( 0.4 );
		shake.applyToCamera( cam, 0.4 );

		rig.evaluate( 1.8 );
		shake.applyToCamera( cam, 1.8 );
		assert.strictEqual( cam.position.x, camPos18.x );
		assert.strictEqual( cam.position.y, camPos18.y );
		assert.strictEqual( cam.position.z, camPos18.z );
		assert.strictEqual( cam.quaternion.x, camQuat18.x );
		assert.strictEqual( cam.quaternion.y, camQuat18.y );
		assert.strictEqual( cam.quaternion.z, camQuat18.z );
		assert.strictEqual( cam.quaternion.w, camQuat18.w );

	} );

} );
