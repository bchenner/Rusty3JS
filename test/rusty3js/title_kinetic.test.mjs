import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	Color,
	DataTexture,
	Group,
	Mesh
} from 'three';

import {
	TITLE_CARD_STYLES,
	TitleCard3D
} from '../../examples/jsm/mograph/TitleCard3D.js';

import {
	KINETIC_LAYOUTS,
	KINETIC_ANIMATIONS,
	KineticText3D
} from '../../examples/jsm/mograph/KineticText3D.js';

import {
	EASINGS,
	springEvaluate
} from '../../examples/jsm/animation/MotionCurves.js';

import { AudioReactiveDriver } from '../../examples/jsm/fx/AudioReactiveDriver.js';

function assertClose( actual, expected, eps = 1e-4, message = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, eps=${ eps }`
	);

}

/**
 * Encodes a mono 16-bit PCM RIFF/WAVE ArrayBuffer for deterministic audio tests.
 *
 * @param {Float32Array} samples - Normalized mono samples in `[-1, 1]`.
 * @param {number} [sampleRate=22050] - Sample rate in Hz.
 * @return {ArrayBuffer} Valid WAV buffer.
 */
function encodeMonoWav16( samples, sampleRate = 22050 ) {

	const numFrames = samples.length;
	const dataSize = numFrames * 2;
	const totalSize = 44 + dataSize;
	const buffer = new ArrayBuffer( totalSize );
	const view = new DataView( buffer );

	const writeAscii = ( offset, str ) => {

		for ( let i = 0; i < str.length; i ++ ) view.setUint8( offset + i, str.charCodeAt( i ) );

	};

	writeAscii( 0, 'RIFF' );
	view.setUint32( 4, totalSize - 8, true );
	writeAscii( 8, 'WAVE' );
	writeAscii( 12, 'fmt ' );
	view.setUint32( 16, 16, true );
	view.setUint16( 20, 1, true );
	view.setUint16( 22, 1, true );
	view.setUint32( 24, sampleRate, true );
	view.setUint32( 28, sampleRate * 2, true );
	view.setUint16( 32, 2, true );
	view.setUint16( 34, 16, true );
	writeAscii( 36, 'data' );
	view.setUint32( 40, dataSize, true );

	for ( let i = 0; i < numFrames; i ++ ) {

		const s = Math.max( - 1, Math.min( 1, samples[ i ] ) );
		view.setInt16( 44 + i * 2, Math.round( s * 32767 ), true );

	}

	return buffer;

}

function snapshotTitleCard( card, result ) {

	return {
		phase: result.phase,
		visibility: result.visibility,
		reveal: result.reveal,
		visible: card.visible,
		sx: card.scale.x,
		sy: card.scale.y,
		sz: card.scale.z,
		gx: card.cardGroup.position.x,
		gy: card.cardGroup.position.y,
		gz: card.cardGroup.position.z,
		rx: card.accentRailMesh.scale.x,
		ry: card.accentRailMesh.scale.y,
		srx: card.secondaryRailMesh.scale.x,
		sry: card.secondaryRailMesh.scale.y,
		plateOpacity: card.plateMaterial.opacity,
		accentOpacity: card.accentMaterial.opacity,
		faceOpacity: card.faceMaterial.opacity
	};

}

function snapshotKineticText( kt, result ) {

	const meshes = kt.getWordMeshes();
	const tiles = meshes.map( ( m ) => ( {
		visible: m.visible,
		px: m.position.x,
		py: m.position.y,
		pz: m.position.z,
		rx: m.rotation.x,
		ry: m.rotation.y,
		rz: m.rotation.z,
		sx: m.scale.x,
		sy: m.scale.y,
		sz: m.scale.z,
		emissiveIntensity: m.material.emissiveIntensity
	} ) );

	return {
		activeCount: result.activeCount,
		totalCount: result.totalCount,
		progress: result.progress,
		tiles
	};

}

describe( 'Phase 34 — Rusty3JS TitleCard3D (Broadcast 3D Title Cards)', () => {

	it( 'exports deeply frozen TITLE_CARD_STYLES enum with all 5 broadcast styles', () => {

		assert.ok( Object.isFrozen( TITLE_CARD_STYLES ) );
		assert.deepEqual(
			Object.keys( TITLE_CARD_STYLES ),
			[ 'CHAPTER_CARD', 'LOWER_THIRD', 'STAT_CALLOUT', 'SPLIT_BANNER', 'END_SCREEN' ]
		);

		for ( const key of Object.keys( TITLE_CARD_STYLES ) ) {

			assert.equal( TITLE_CARD_STYLES[ key ], key );
			assert.ok( Object.isFrozen( TITLE_CARD_STYLES[ key ] ) );

		}

	} );

	it( 'builds all 5 TITLE_CARD_STYLES cleanly with beveled backing, glowing rails, and headless DataTexture fallback', () => {

		const styleSignatures = new Set();

		for ( const style of Object.values( TITLE_CARD_STYLES ) ) {

			const card = new TitleCard3D( {
				style,
				title: 'RUSTY3JS ENGINE',
				subtitle: 'Broadcast Motion Pipeline',
				eyebrow: 'PHASE 34',
				metric: '102.1 FPS'
			} );

			assert.ok( card instanceof Group );
			assert.equal( card.isTitleCard3D, true );
			assert.equal( card.style, style );
			assert.ok( card.plateMesh instanceof Mesh );
			assert.ok( card.accentRailMesh instanceof Mesh );
			assert.ok( card.secondaryRailMesh instanceof Mesh );
			assert.ok( card.faceMesh instanceof Mesh );
			assert.ok( card.faceTexture instanceof DataTexture, `${ style } must fall back to DataTexture in headless Node` );
			assert.ok( card.faceTexture.image.data.length > 0 );

			// Capture deterministic texture byte checksum to verify distinct visual styling
			let checksum = 0;
			const bytes = card.faceTexture.image.data;

			for ( let i = 0; i < bytes.length; i += 7 ) {

				checksum = ( ( checksum * 31 ) + bytes[ i ] ) >>> 0;

			}

			styleSignatures.add( checksum );

			const midHold = card.evaluate( 1.2 );
			assert.equal( midHold.phase, 'hold' );
			assert.equal( midHold.visibility, 1 );
			assert.equal( midHold.reveal, 1 );
			assert.equal( card.visible, true );

			card.dispose();

		}

		assert.equal( styleSignatures.size, 5, 'All 5 broadcast styles should produce distinct procedural face layouts' );

	} );

	it( 'transitions cleanly through before -> in -> hold -> out -> after with analytical springEvaluate entrance & cubicIn exit', () => {

		const card = new TitleCard3D( {
			style: TITLE_CARD_STYLES.CHAPTER_CARD,
			title: 'ACT II',
			subtitle: 'Deterministic Springs',
			startTime: 1.0,
			inDuration: 0.65,
			holdDuration: 2.0,
			outDuration: 0.45,
			stiffness: 220,
			damping: 19
		} );

		// User placement must never be clobbered by evaluate()
		card.position.set( 3.5, 1.2, - 2.0 );

		// 1. BEFORE (t < 1.0)
		const rBefore = card.evaluate( 0.5 );
		assert.equal( rBefore.phase, 'before' );
		assert.equal( rBefore.visibility, 0 );
		assert.equal( rBefore.reveal, 0 );
		assert.equal( card.visible, false );
		assert.ok( card.scale.x < 1e-3, `Expected near-zero scale before startTime, got ${ card.scale.x }` );

		// 2. IN — verify analytical springEvaluate match and crisp underdamped overshoot (> 1.0)
		const peakOffset = 0.275;
		const expectedPeak = springEvaluate( peakOffset, { from: 0, to: 1, stiffness: 220, damping: 19 } );
		assert.ok( expectedPeak > 1.05, `Expected underdamped spring overshoot > 1.05, got ${ expectedPeak }` );

		const rInEarly = card.evaluate( 1.0 + 0.08 );
		assert.equal( rInEarly.phase, 'in' );
		assert.equal( card.visible, true );
		assert.ok( rInEarly.reveal > 0 && rInEarly.reveal < 1 );

		const rInPeak = card.evaluate( 1.0 + peakOffset );
		assert.equal( rInPeak.phase, 'in' );
		assert.equal( card.visible, true );
		assertClose( card.scale.x, expectedPeak, 1e-6, 'Entrance scale must match analytical springEvaluate' );
		assert.ok( card.scale.x > 1.05, 'TitleCard3D entrance should exhibit crisp spring overshoot' );
		assert.ok( card.accentRailMesh.scale.y > rInEarly.reveal, 'Accent bar wipe must progress monotonically during inDuration' );

		// 3. HOLD (1.65 <= t < 3.65)
		const rHoldA = card.evaluate( 1.65 );
		assert.equal( rHoldA.phase, 'hold' );
		assert.equal( rHoldA.visibility, 1 );
		assert.equal( rHoldA.reveal, 1 );
		assert.equal( card.visible, true );
		assertClose( card.scale.x, 1.0, 1e-6 );
		assertClose( card.accentRailMesh.scale.y, 1.0, 1e-6 );
		assertClose( card.cardGroup.position.y, 0.0, 1e-6 );

		// Subtle micro-float during hold
		const rHoldMid = card.evaluate( 2.35 );
		assert.equal( rHoldMid.phase, 'hold' );
		assertClose( card.scale.x, 1.0, 1e-6 );
		assert.ok( Math.abs( card.cardGroup.position.y ) > 1e-4, 'Hold phase should include subtle micro-float' );
		assert.ok( Math.abs( card.cardGroup.position.y ) <= 0.02, 'Hold micro-float should remain subtle' );

		// 4. OUT (3.65 <= t < 4.10) — EASINGS.cubicIn exit
		const outMidT = 3.65 + 0.45 * 0.5;
		const rOutMid = card.evaluate( outMidT );
		const expectedVis = 1 - EASINGS.cubicIn( 0.5 );
		assert.equal( rOutMid.phase, 'out' );
		assert.equal( card.visible, true );
		assertClose( rOutMid.visibility, expectedVis, 1e-6 );
		assertClose( rOutMid.reveal, expectedVis, 1e-6 );
		assertClose( card.scale.x, expectedVis, 1e-6 );

		// 5. AFTER (t >= 4.10)
		const rAfter = card.evaluate( 4.10 );
		assert.equal( rAfter.phase, 'after' );
		assert.equal( rAfter.visibility, 0 );
		assert.equal( rAfter.reveal, 0 );
		assert.equal( card.visible, false );
		assert.ok( card.scale.x < 1e-3 );

		// User world position untouched throughout full lifecycle
		assertClose( card.position.x, 3.5, 1e-6 );
		assertClose( card.position.y, 1.2, 1e-6 );
		assertClose( card.position.z, - 2.0, 1e-6 );

		// Reusable target object supported for zero-GC evaluation
		const reusable = { phase: '', visibility: - 1, reveal: - 1 };
		const ret = card.evaluate( 2.0, reusable );
		assert.strictEqual( ret, reusable );
		assert.equal( reusable.phase, 'hold' );
		assert.equal( reusable.visibility, 1 );

		card.dispose();

	} );

	it( 'setContent updates typography fields cleanly and repaints procedural texture in-place', () => {

		const card = new TitleCard3D( {
			style: TITLE_CARD_STYLES.STAT_CALLOUT,
			title: 'FRAME TIME',
			subtitle: 'Before Update',
			eyebrow: 'TELEMETRY',
			metric: '60 FPS'
		} );

		const texRef = card.faceTexture;
		const beforeBytes = new Uint8Array( texRef.image.data );

		// Partial update: only title & metric change; eyebrow & subtitle preserved
		const returned = card.setContent( { title: 'RENDER SPEED', metric: '144 FPS' } );
		assert.strictEqual( returned, card );
		assert.strictEqual( card.faceTexture, texRef, 'setContent should update texture cleanly in-place' );
		assert.equal( card.title, 'RENDER SPEED' );
		assert.equal( card.metric, '144 FPS' );
		assert.equal( card.subtitle, 'Before Update' );
		assert.equal( card.eyebrow, 'TELEMETRY' );

		const afterBytes = card.faceTexture.image.data;
		let changedPixels = 0;

		for ( let i = 0; i < beforeBytes.length; i ++ ) {

			if ( beforeBytes[ i ] !== afterBytes[ i ] ) changedPixels ++;

		}

		assert.ok( changedPixels > 0, 'Expected procedural texture bytes to update when content changes' );

		// Explicit empty string clears optional fields cleanly
		card.setContent( { eyebrow: '', subtitle: '' } );
		assert.equal( card.eyebrow, '' );
		assert.equal( card.subtitle, '' );

		card.dispose();

	} );

	it( 'maintains bit-for-bit seek determinism across arbitrary random-access timestamps & disposes cleanly', () => {

		const card = new TitleCard3D( {
			style: TITLE_CARD_STYLES.LOWER_THIRD,
			title: 'DR. ELENA VANCE',
			subtitle: 'Chief Systems Architect',
			startTime: 0.5,
			inDuration: 0.65,
			holdDuration: 2.4,
			outDuration: 0.45
		} );

		const probeTimes = [ - 0.5, 0.72, 1.9, 3.72, 5.2 ];
		const passA = probeTimes.map( ( t ) => snapshotTitleCard( card, card.evaluate( t ) ) );

		// Random scrambled reverse / forward seeks
		const scrambledOrder = [ 4, 1, 3, 0, 2, 1, 4, 2, 0, 3 ];

		for ( const idx of scrambledOrder ) {

			const snap = snapshotTitleCard( card, card.evaluate( probeTimes[ idx ] ) );
			assert.deepStrictEqual( snap, passA[ idx ], `Seek mismatch at t=${ probeTimes[ idx ] }` );

		}

		card.dispose();
		assert.equal( card.plateMaterial, null );
		assert.equal( card.accentMaterial, null );
		assert.equal( card.faceMaterial, null );
		assert.equal( card.faceTexture, null );
		// Double dispose is a safe no-op
		card.dispose();

	} );

} );

describe( 'Phase 34 — Rusty3JS KineticText3D (3D Kinetic Typography)', () => {

	it( 'exports frozen KINETIC_LAYOUTS and KINETIC_ANIMATIONS enums', () => {

		assert.ok( Object.isFrozen( KINETIC_LAYOUTS ) );
		assert.deepEqual( Object.keys( KINETIC_LAYOUTS ), [ 'HORIZONTAL', 'STACKED', 'ARC' ] );

		assert.ok( Object.isFrozen( KINETIC_ANIMATIONS ) );
		assert.deepEqual(
			Object.keys( KINETIC_ANIMATIONS ),
			[ 'SPRING_POP', 'WAVE', 'TYPEWRITER', 'FLIP_IN', 'AUDIO_BOUNCE' ]
		);

	} );

	it( 'positions tokens accurately across HORIZONTAL, STACKED, and ARC layouts with proportional widths', () => {

		// 1. HORIZONTAL: strictly increasing X, proportional widths, headless DataTexture fallback
		const horiz = new KineticText3D( 'GO ULTRAFAST RENDERING', {
			layout: KINETIC_LAYOUTS.HORIZONTAL,
			tileHeight: 0.42,
			gap: 0.14
		} );
		assert.ok( horiz instanceof Group );
		assert.equal( horiz.isKineticText3D, true );

		const hMeshes = horiz.getWordMeshes();
		assert.equal( hMeshes.length, 3 );
		assert.ok( hMeshes.every( ( m ) => m instanceof Mesh ) );
		assert.ok( hMeshes.every( ( m ) => m.userData.texture instanceof DataTexture ) );

		assert.ok( hMeshes[ 0 ].position.x < hMeshes[ 1 ].position.x );
		assert.ok( hMeshes[ 1 ].position.x < hMeshes[ 2 ].position.x );
		assert.ok( hMeshes[ 0 ].userData.width < hMeshes[ 1 ].userData.width, 'Longer words must produce wider tiles' );
		assert.equal( hMeshes[ 0 ].position.y, 0 );
		assert.equal( hMeshes[ 0 ].position.z, 0 );

		// 2. STACKED: strictly descending Y, aligned on X = 0
		const stacked = new KineticText3D( '', {
			tokens: [ 'FIRST', 'SECOND', 'THIRD', 'FOURTH' ],
			layout: KINETIC_LAYOUTS.STACKED,
			tileHeight: 0.5,
			gap: 0.15
		} );
		const sMeshes = stacked.getWordMeshes();
		assert.equal( sMeshes.length, 4 );

		for ( let i = 0; i < sMeshes.length - 1; i ++ ) {

			assert.ok(
				sMeshes[ i ].position.y > sMeshes[ i + 1 ].position.y,
				`STACKED word ${ i } must be above word ${ i + 1 }`
			);
			assertClose( sMeshes[ i ].position.x, 0, 1e-6 );
			assertClose( sMeshes[ i ].position.y - sMeshes[ i + 1 ].position.y, 0.65, 1e-5 );

		}

		// 3. ARC: circular curvature lying on exact arcRadius with tangential yaw rotation
		const arcRadius = 3.2;
		const arc = new KineticText3D( 'BUILT FOR CINEMA MOTION', {
			layout: KINETIC_LAYOUTS.ARC,
			arcRadius,
			tileHeight: 0.42,
			gap: 0.14
		} );
		const aMeshes = arc.getWordMeshes();
		assert.equal( aMeshes.length, 4 );

		for ( let i = 0; i < aMeshes.length; i ++ ) {

			const p = aMeshes[ i ].position;
			assertClose( Math.hypot( p.x, p.z ), arcRadius, 1e-5, `ARC word ${ i } must lie on arcRadius` );
			assertClose( aMeshes[ i ].rotation.y, Math.atan2( p.x, p.z ), 1e-5, `ARC word ${ i } must align tangentially` );

		}

		// Curvature check: outer words curve back in Z relative to inner words
		assert.ok( aMeshes[ 0 ].position.x < aMeshes[ 3 ].position.x );
		assert.ok( aMeshes[ 0 ].position.z < aMeshes[ 1 ].position.z, 'Outer arc tile should curve back in Z' );
		assert.ok( aMeshes[ 3 ].position.z < aMeshes[ 2 ].position.z, 'Outer arc tile should curve back in Z' );

		horiz.dispose();
		stacked.dispose();
		arc.dispose();

	} );

	it( 'differentiates highlightWords (by string match and numeric index) with accentColor & emissive glow', () => {

		const accentHex = 0xfbbf24;
		const expectedAccent = new Color( accentHex );

		const kt = new KineticText3D( 'RENDERING AT 102.1 FPS! NOW', {
			accentColor: accentHex,
			highlightWords: [ '102.1', 'FPS', 0 ]
		} );

		const meshes = kt.getWordMeshes();
		assert.equal( meshes.length, 5 );

		// Index 0 ('RENDERING'), index 2 ('102.1'), index 3 ('FPS!') are highlighted; 1 ('AT') & 4 ('NOW') are not
		const expectedFlags = [ true, false, true, true, false ];

		for ( let i = 0; i < meshes.length; i ++ ) {

			const mesh = meshes[ i ];
			assert.equal( mesh.userData.highlighted, expectedFlags[ i ], `Highlight flag mismatch at index ${ i }` );

			if ( expectedFlags[ i ] ) {

				assertClose( mesh.material.color.r, expectedAccent.r, 1e-4 );
				assertClose( mesh.material.color.g, expectedAccent.g, 1e-4 );
				assertClose( mesh.material.color.b, expectedAccent.b, 1e-4 );
				assert.ok( mesh.material.emissiveIntensity > 0.4, `Highlighted tile ${ i } must glow` );
				assertClose( mesh.material.emissive.r, expectedAccent.r, 1e-4 );

			} else {

				assert.equal( mesh.material.emissiveIntensity, 0, `Non-highlighted tile ${ i } should not emit` );

			}

		}

		kt.dispose();

	} );

	it( 'evaluates SPRING_POP, FLIP_IN, TYPEWRITER, and WAVE animations deterministically', () => {

		// 1. SPRING_POP: staggered activation + underdamped spring overshoot
		const pop = new KineticText3D( 'ONE TWO THREE', {
			animation: KINETIC_ANIMATIONS.SPRING_POP,
			startTime: 0.5,
			stagger: 0.1,
			stiffness: 240,
			damping: 18
		} );
		const popMeshes = pop.getWordMeshes();

		const rBefore = pop.evaluate( 0.2 );
		assert.equal( rBefore.activeCount, 0 );
		assert.equal( rBefore.totalCount, 3 );
		assert.equal( rBefore.progress, 0 );
		assert.ok( popMeshes.every( ( m ) => m.visible === false ) );

		// At t = 0.65: word 0 (localT=0.15) and word 1 (localT=0.05) active; word 2 (localT=-0.05) hidden
		const rMid = pop.evaluate( 0.65 );
		assert.equal( rMid.activeCount, 2 );
		assert.equal( popMeshes[ 0 ].visible, true );
		assert.equal( popMeshes[ 1 ].visible, true );
		assert.equal( popMeshes[ 2 ].visible, false );
		assert.ok( rMid.progress > 0 && rMid.progress < 1 );

		// At word 0 spring peak (localT = 0.25s => t = 0.75s): crisp overshoot > 1.05
		pop.evaluate( 0.75 );
		const expectedPop = springEvaluate( 0.25, { from: 0, to: 1, stiffness: 240, damping: 18 } );
		assertClose( popMeshes[ 0 ].scale.x, expectedPop, 1e-6 );
		assert.ok( popMeshes[ 0 ].scale.x > 1.05, 'SPRING_POP must overshoot via analytical springEvaluate' );

		// Settled state
		const rDone = pop.evaluate( 3.0 );
		assert.equal( rDone.activeCount, 3 );
		assertClose( rDone.progress, 1.0, 1e-6 );
		assertClose( popMeshes[ 0 ].scale.x, 1.0, 1e-3 );

		// 2. FLIP_IN: X rotation flips from -PI/2 -> 0
		const flip = new KineticText3D( 'FLIP IN NOW', {
			animation: KINETIC_ANIMATIONS.FLIP_IN,
			startTime: 0.0,
			stagger: 0.1
		} );
		const flipMeshes = flip.getWordMeshes();

		flip.evaluate( 0.0 );
		assertClose( flipMeshes[ 0 ].rotation.x, - Math.PI * 0.5, 1e-6 );

		flip.evaluate( 0.05 );
		assert.ok(
			flipMeshes[ 0 ].rotation.x > - Math.PI * 0.5 && flipMeshes[ 0 ].rotation.x < 0,
			`FLIP_IN should rotate smoothly from -PI/2 toward 0, got ${ flipMeshes[ 0 ].rotation.x }`
		);

		flip.evaluate( 2.0 );
		assertClose( flipMeshes[ 0 ].rotation.x, 0, 1e-3 );
		assertClose( flipMeshes[ 2 ].rotation.x, 0, 1e-3 );

		// 3. TYPEWRITER: hidden before trigger, immediate crisp pop >= 1.0 at trigger, settles cleanly to 1.0
		const type = new KineticText3D( 'TYPE FAST NOW', {
			animation: KINETIC_ANIMATIONS.TYPEWRITER,
			startTime: 1.0,
			stagger: 0.12
		} );
		const typeMeshes = type.getWordMeshes();

		type.evaluate( 0.99 );
		assert.equal( typeMeshes[ 0 ].visible, false );

		type.evaluate( 1.0 );
		assert.equal( typeMeshes[ 0 ].visible, true );
		assert.ok( typeMeshes[ 0 ].scale.x >= 1.05, 'TYPEWRITER should snap immediately with crisp keystroke pop' );
		assert.equal( typeMeshes[ 1 ].visible, false );

		type.evaluate( 1.5 );
		assert.equal( typeMeshes[ 2 ].visible, true );
		assertClose( typeMeshes[ 0 ].scale.x, 1.0, 1e-6 );

		// 4. WAVE: continuous travelling sine lift + Z tilt across words
		const wave = new KineticText3D( 'SURF THE SOUND WAVE', {
			animation: KINETIC_ANIMATIONS.WAVE,
			startTime: 0.0,
			stagger: 0.05
		} );
		const waveMeshes = wave.getWordMeshes();

		wave.evaluate( 2.0 );
		const y0At2 = waveMeshes[ 0 ].position.y;
		const y1At2 = waveMeshes[ 1 ].position.y;
		const tilt0At2 = waveMeshes[ 0 ].rotation.z;
		assert.notEqual( y0At2, y1At2, 'Adjacent WAVE words must be phase-shifted' );
		assert.ok( Math.abs( tilt0At2 ) > 1e-4 || Math.abs( y0At2 ) > 1e-4 );

		wave.evaluate( 2.35 );
		assert.notEqual( waveMeshes[ 0 ].position.y, y0At2, 'WAVE must continuously travel over time' );

		pop.dispose();
		flip.dispose();
		type.dispose();
		wave.dispose();

	} );

	it( 'AUDIO_BOUNCE driven by a real AudioReactiveDriver synthetic WAV beat punches on peaks and stays bit-for-bit deterministic', () => {

		// Synthesize 2.0s mono WAV: strong 80Hz bass kick burst during [0.45s, 0.85s], silence elsewhere
		const sampleRate = 22050;
		const totalSamples = sampleRate * 2;
		const pcm = new Float32Array( totalSamples );

		for ( let i = 0; i < totalSamples; i ++ ) {

			const t = i / sampleRate;

			if ( t >= 0.45 && t <= 0.85 ) {

				const env = Math.sin( ( ( t - 0.45 ) / 0.40 ) * Math.PI );
				pcm[ i ] = Math.sin( 2 * Math.PI * 80 * t ) * env * 0.95;

			}

		}

		const wavBuffer = encodeMonoWav16( pcm, sampleRate );
		const driver = AudioReactiveDriver.fromWavBuffer( wavBuffer, { hopFps: 60, fftSize: 1024 } );

		const kt = new KineticText3D( 'DROP THE BASS', {
			layout: KINETIC_LAYOUTS.HORIZONTAL,
			animation: KINETIC_ANIMATIONS.AUDIO_BOUNCE,
			startTime: 0.0,
			stagger: 0.05,
			highlightWords: [ 'BASS' ],
			audioDriver: driver,
			audioBand: 'bass'
		} );

		const meshes = kt.getWordMeshes();

		// Evaluate at bass beat peak (t = 0.65s — well after spring entrance)
		const peakResA = kt.evaluate( 0.65 );
		const peakSnapA = snapshotKineticText( kt, peakResA );

		const normalPeakY = meshes[ 0 ].position.y;
		const normalPeakScaleY = meshes[ 0 ].scale.y;
		const highlightPeakY = meshes[ 2 ].position.y;

		// Evaluate during silence (t = 1.60s)
		const silentRes = kt.evaluate( 1.60 );
		const silentSnap = snapshotKineticText( kt, silentRes );

		assert.ok( normalPeakY > 0.12, `Expected strong Y bounce on bass peak, got ${ normalPeakY }` );
		assert.ok( normalPeakScaleY > 1.2, `Expected strong Y scale punch on bass peak, got ${ normalPeakScaleY }` );
		assert.ok( highlightPeakY > normalPeakY, 'Highlighted word should receive amplified beat punch' );
		assert.ok( meshes[ 0 ].position.y < 1e-4, `Expected resting Y during silence, got ${ meshes[ 0 ].position.y }` );
		assertClose( meshes[ 0 ].scale.y, 1.0, 1e-3, 'Expected unit scale during silence' );

		// Random-access seeks back to peak & silence must be bit-for-bit identical!
		const peakSnapB = snapshotKineticText( kt, kt.evaluate( 0.65 ) );
		assert.deepStrictEqual( peakSnapB, peakSnapA, 'AUDIO_BOUNCE seek 0.65 -> 1.60 -> 0.65 must be bit-for-bit identical' );

		kt.evaluate( - 0.5 );
		const silentSnapB = snapshotKineticText( kt, kt.evaluate( 1.60 ) );
		assert.deepStrictEqual( silentSnapB, silentSnap, 'AUDIO_BOUNCE seek -0.5 -> 1.60 must be bit-for-bit identical' );

		// Reusable target object supported for zero-GC evaluation
		const reusable = { activeCount: - 1, totalCount: - 1, progress: - 1 };
		const ret = kt.evaluate( 0.65, reusable );
		assert.strictEqual( ret, reusable );
		assert.equal( reusable.activeCount, 3 );
		assert.equal( reusable.totalCount, 3 );

		kt.dispose();
		assert.equal( kt.getWordMeshes().length, 0 );
		// Double dispose is a safe no-op
		kt.dispose();

	} );

	it( 'maintains bit-for-bit random-seek determinism across all non-audio animations', () => {

		const animations = [
			KINETIC_ANIMATIONS.SPRING_POP,
			KINETIC_ANIMATIONS.WAVE,
			KINETIC_ANIMATIONS.TYPEWRITER,
			KINETIC_ANIMATIONS.FLIP_IN
		];

		for ( const animation of animations ) {

			const kt = new KineticText3D( 'PURE TIME DETERMINISM TEST', {
				layout: KINETIC_LAYOUTS.ARC,
				animation,
				startTime: 0.4,
				stagger: 0.09
			} );

			const probes = [ 0.0, 0.44, 0.62, 1.15, 2.5 ];
			const baseline = probes.map( ( t ) => snapshotKineticText( kt, kt.evaluate( t ) ) );

			const seekOrder = [ 4, 0, 3, 1, 2, 0, 4, 2, 1, 3 ];

			for ( const idx of seekOrder ) {

				const snap = snapshotKineticText( kt, kt.evaluate( probes[ idx ] ) );
				assert.deepStrictEqual(
					snap,
					baseline[ idx ],
					`${ animation } seek determinism mismatch at t=${ probes[ idx ] }`
				);

			}

			kt.dispose();

		}

	} );

} );
