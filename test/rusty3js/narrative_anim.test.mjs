import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	Bone,
	Box3,
	BoxGeometry,
	CatmullRomCurve3,
	Color,
	InstancedMesh,
	Matrix4,
	Mesh,
	MeshBasicMaterial,
	Object3D,
	Quaternion,
	Sphere,
	Vector3
} from '../../src/Three.js';

import {
	VISEMES,
	wordToVisemes,
	LipSyncTrack,
	AutoBlink,
	IdleBreathing
} from '../../examples/jsm/animation/LipSync.js';

import { SquashStretchModifier } from '../../examples/jsm/animation/SquashStretch.js';
import { CrowdInstancer } from '../../examples/jsm/animation/CrowdInstancer.js';

function assertClose( actual, expected, eps = 1e-4, msg = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${msg ? msg + ': ' : ''}expected ${expected} (±${eps}), got ${actual}`
	);

}

function createMorphMesh( morphNames ) {

	const mesh = new Mesh( new BoxGeometry( 1, 1, 1 ), new MeshBasicMaterial() );
	mesh.morphTargetDictionary = {};
	mesh.morphTargetInfluences = new Array( morphNames.length ).fill( 0 );

	for ( let i = 0; i < morphNames.length; i ++ ) {

		mesh.morphTargetDictionary[ morphNames[ i ] ] = i;

	}

	return mesh;

}

// ---------------------------------------------------------------------------
// 1. LipSync (VISEMES, wordToVisemes, LipSyncTrack, AutoBlink, IdleBreathing)
// ---------------------------------------------------------------------------

describe( 'LipSync', () => {

	it( 'exports the canonical 15-viseme Oculus/Preston Blair VISEMES set', () => {

		assert.deepEqual( VISEMES, [
			'sil', 'PP', 'FF', 'TH', 'DD', 'kk', 'CH', 'SS', 'nn', 'RR', 'aa', 'E', 'ih', 'oh', 'ou'
		] );
		assert.equal( VISEMES.length, 15 );
		assert.equal( Object.isFrozen( VISEMES ), true );

	} );

	it( 'wordToVisemes handles digraphs, silent e, doubled consonants, and punctuation deterministically', () => {

		const visemeSet = new Set( VISEMES );

		// Digraph checks: th, sh, ch, ph, wh, oo, ee, ou, ow, ai, ay
		assert.equal( wordToVisemes( 'think' )[ 0 ], 'TH' );
		assert.equal( wordToVisemes( 'ship' )[ 0 ], 'CH' );
		assert.equal( wordToVisemes( 'chat' )[ 0 ], 'CH' );
		assert.equal( wordToVisemes( 'phone' )[ 0 ], 'FF' );
		assert.equal( wordToVisemes( 'what' )[ 0 ], 'ou' );
		assert.ok( wordToVisemes( 'moon' ).includes( 'ou' ) );
		assert.ok( wordToVisemes( 'tree' ).includes( 'ih' ) );
		assert.ok( wordToVisemes( 'soup' ).includes( 'ou' ) );
		assert.ok( wordToVisemes( 'show' ).includes( 'oh' ) );
		assert.ok( wordToVisemes( 'rain' ).includes( 'E' ) );
		assert.ok( wordToVisemes( 'day' ).includes( 'E' ) );

		// Silent trailing 'e' omitted, while 'the' / 'be' / 'tree' keep their vowel
		const makeV = wordToVisemes( 'make' );
		assert.deepEqual( makeV, [ 'PP', 'aa', 'kk' ] );
		assert.deepEqual( wordToVisemes( 'phone' ), [ 'FF', 'oh', 'nn' ] );
		assert.deepEqual( wordToVisemes( 'face' ), [ 'FF', 'aa', 'SS' ] );
		assert.deepEqual( wordToVisemes( 'the' ), [ 'TH', 'E' ] );
		assert.deepEqual( wordToVisemes( 'be' ), [ 'PP', 'E' ] );
		assert.deepEqual( wordToVisemes( 'tree' ), [ 'DD', 'RR', 'ih' ] );

		// Doubled consonants collapsed with no consecutive duplicate visemes
		for ( const w of [ 'butter', 'hello', 'apple', 'rabbit', 'running', 'coffee', 'pass' ] ) {

			const seq = wordToVisemes( w );
			assert.ok( seq.length > 0, `${w} should produce visemes` );

			for ( let i = 0; i < seq.length; i ++ ) {

				assert.ok( visemeSet.has( seq[ i ] ), `invalid viseme ${seq[ i ]} in ${w}` );

				if ( i > 0 ) {

					assert.notEqual( seq[ i ], seq[ i - 1 ], `duplicate adjacent viseme in ${w}: ${seq.join( ',' )}` );

				}

			}

		}

		// Punctuation stripping and case insensitivity
		assert.deepEqual( wordToVisemes( 'Hello,!' ), wordToVisemes( 'hello' ) );
		assert.deepEqual( wordToVisemes( '"THINK?"' ), wordToVisemes( 'think' ) );
		assert.deepEqual( wordToVisemes( '' ), [] );
		assert.deepEqual( wordToVisemes( '... --- !' ), [] );

	} );

	it( 'LipSyncTrack evaluates timing.ts { w, f } + fps and { word, start, end } deterministically with co-articulation', () => {

		// explainer-studio timing.ts format
		const frameTrack = new LipSyncTrack( {
			words: [
				{ w: 'hello', f: 30 },
				{ w: 'world', f: 60 }
			],
			fps: 30,
			coarticulation: 0.045
		} );

		// Pure silence before speech starts (well before 1.0 - 0.045)
		const before = frameTrack.evaluate( 0.2 );
		assert.equal( before.dominant, 'sil' );
		assertClose( before.visemes.sil, 1, 1e-6 );
		assertClose( before.jawOpen, 0, 1e-6 );
		assertClose( before.lipRound, 0, 1e-6 );
		assertClose( before.lipWide, 0, 1e-6 );

		// Active speech mid-word 'hello' (starts at t=1.0s, ends at t=2.0s)
		const midHello = frameTrack.evaluate( 1.5 );
		assert.notEqual( midHello.dominant, 'sil' );
		assert.ok( midHello.jawOpen > 0.1 );

		// Active speech in 'world' (starts at t=2.0s)
		const midWorld = frameTrack.evaluate( 2.15 );
		assert.notEqual( midWorld.dominant, 'sil' );
		assert.ok( midWorld.lipRound > 0.1 );

		// Silence after speech ends
		const after = frameTrack.evaluate( 10.0 );
		assert.equal( after.dominant, 'sil' );
		assertClose( after.visemes.sil, 1, 1e-6 );
		assertClose( after.jawOpen, 0, 1e-6 );

		// Random-access determinism check
		const again = frameTrack.evaluate( 1.5 );
		assert.deepEqual( again, midHello );

		// Explicit { word, start, end } format & raised-cosine co-articulation overlap check
		const explicitTrack = new LipSyncTrack( {
			words: [
				{ word: 'pa', start: 0.0, end: 1.0 } // [ 'PP', 'aa' ] -> PP [0, 0.5], aa [0.5, 1.0]
			],
			coarticulation: 0.1,
			openness: 1.0,
			jawWeight: 1.0
		} );

		// Mid-PP (t=0.25): dominant PP, closed jaw
		const atPP = explicitTrack.evaluate( 0.25 );
		assert.equal( atPP.dominant, 'PP' );
		assertClose( atPP.visemes.PP, 1.0, 1e-6 );
		assertClose( atPP.jawOpen, 0.0, 1e-6 );

		// Mid-aa (t=0.75): dominant aa, wide open jaw
		const atAA = explicitTrack.evaluate( 0.75 );
		assert.equal( atAA.dominant, 'aa' );
		assertClose( atAA.visemes.aa, 1.0, 1e-6 );
		assert.ok( atAA.jawOpen > 0.9 );

		// Exact boundary (t=0.5): raised-cosine crossfade yields 50% PP + 50% aa
		const atBoundary = explicitTrack.evaluate( 0.5 );
		assertClose( atBoundary.visemes.PP, 0.5, 1e-5, 'coarticulation PP at boundary' );
		assertClose( atBoundary.visemes.aa, 0.5, 1e-5, 'coarticulation aa at boundary' );
		assertClose( atBoundary.visemes.sil, 0.0, 1e-5, 'no silence gap during boundary crossfade' );

		// Openness and jawWeight scaling
		const scaledTrack = new LipSyncTrack( {
			words: [ { word: 'pa', start: 0.0, end: 1.0 } ],
			coarticulation: 0.0,
			openness: 0.5,
			jawWeight: 0.8
		} );
		const scaledAA = scaledTrack.evaluate( 0.75 );
		assertClose( scaledAA.visemes.aa, 0.5, 1e-5 );
		assertClose( scaledAA.jawOpen, 0.95 * 0.5 * 0.8, 1e-5 );

	} );

	it( 'LipSyncTrack drives morphTargetInfluences (auto & custom mapping) and jaw bones cleanly', () => {

		const track = new LipSyncTrack( {
			words: [ { word: 'pa', start: 0.0, end: 1.0 } ], // PP [0, 0.5], aa [0.5, 1.0]
			coarticulation: 0.0
		} );

		// Auto-matched morph targets supporting both exact codes and 'viseme_*' prefixes
		const autoMesh = createMorphMesh( [ 'sil', 'PP', 'viseme_aa', 'unrelated' ] );
		autoMesh.morphTargetInfluences[ 3 ] = 0.42;

		track.applyToMorphTargets( autoMesh, 0.75 );
		assertClose( autoMesh.morphTargetInfluences[ 0 ], 0.0, 1e-6 );
		assertClose( autoMesh.morphTargetInfluences[ 1 ], 0.0, 1e-6 );
		assertClose( autoMesh.morphTargetInfluences[ 2 ], 1.0, 1e-6 );
		assertClose( autoMesh.morphTargetInfluences[ 3 ], 0.42, 1e-6, 'unrelated morph untouched' );

		// Scrubbing to silence cleanly zeros previously active visemes
		track.applyToMorphTargets( autoMesh, 2.0 );
		assertClose( autoMesh.morphTargetInfluences[ 0 ], 1.0, 1e-6 );
		assertClose( autoMesh.morphTargetInfluences[ 2 ], 0.0, 1e-6 );

		// Custom mapping (name, index, and derived jawOpen channel)
		const customMesh = createMorphMesh( [ 'mouthOpen', 'lipsClosed', 'jawDrop' ] );
		const mapping = {
			aa: 'mouthOpen',
			PP: 1,
			jawOpen: { name: 'jawDrop', weight: 0.5 }
		};

		track.applyToMorphTargets( customMesh, 0.75, mapping );
		assertClose( customMesh.morphTargetInfluences[ 0 ], 1.0, 1e-6 );
		assertClose( customMesh.morphTargetInfluences[ 1 ], 0.0, 1e-6 );
		assertClose( customMesh.morphTargetInfluences[ 2 ], 0.95 * 0.5, 1e-5 );

		// Jaw bone control
		const jaw = new Bone();
		track.applyToJaw( jaw, 0.75, { axis: 'x', maxAngle: 0.35 } );
		assertClose( jaw.rotation.x, 0.95 * 0.35, 1e-5 );

		track.applyToJaw( jaw, 0.25, { axis: 'x', maxAngle: 0.35, restAngle: 0.05 } );
		assertClose( jaw.rotation.x, 0.05, 1e-5, 'PP closes jaw to restAngle' );

		track.applyToJaw( jaw, 3.0, { axis: 'z', maxAngle: - 0.4 } );
		assertClose( jaw.rotation.z, 0.0, 1e-6, 'silence closes jaw' );

	} );

	it( 'AutoBlink produces deterministic irregular intervals, double-blinks, and asymmetric close/open curves', () => {

		const blinkA = new AutoBlink( {
			seed: 42,
			minInterval: 2.2,
			maxInterval: 5.5,
			doubleBlinkChance: 0.18,
			closeDuration: 0.055,
			openDuration: 0.11
		} );

		const blinkB = new AutoBlink( {
			seed: 42,
			minInterval: 2.2,
			maxInterval: 5.5,
			doubleBlinkChance: 0.18,
			closeDuration: 0.055,
			openDuration: 0.11
		} );

		const blinkDiff = new AutoBlink( { seed: 99 } );

		// Negative time returns 0
		assert.equal( blinkA.evaluate( - 1.0 ), 0 );

		// Inspect deterministic event schedule over 180 seconds
		const events = blinkA.getEventsUpTo( 180 );
		assert.ok( events.length >= 30, `expected >= 30 blinks in 180s, got ${events.length}` );

		let doubleCount = 0;
		let prevEnd = 0;

		for ( let i = 0; i < events.length; i ++ ) {

			const ev = events[ i ];

			if ( ev.isDouble ) {

				doubleCount ++;

			} else {

				const gap = ev.start - prevEnd;
				assert.ok(
					gap >= 2.2 - 1e-6 && gap <= 5.5 + 1e-6,
					`blink gap ${gap} outside [2.2, 5.5]`
				);

			}

			prevEnd = ev.end;

		}

		assert.ok( doubleCount > 0, 'expected at least one double-blink over 180s at chance 0.18' );

		// Verify doubleBlinkChance: 0 never creates double-blinks
		const noDouble = new AutoBlink( { seed: 42, doubleBlinkChance: 0 } );
		assert.equal( noDouble.getEventsUpTo( 180 ).filter( ( e ) => e.isDouble ).length, 0 );

		// Verify asymmetric curve: fast close (0.055s) peaks at 1.0, gentle open (0.11s) takes 2x as long
		const first = events[ 0 ];
		assertClose( blinkA.evaluate( first.start ), 0, 1e-6 );
		assertClose( blinkA.evaluate( first.start + 0.055 ), 1.0, 1e-6, 'peak closure at closeDuration' );
		assertClose( blinkA.evaluate( first.start + 0.055 * 0.5 ), 0.5, 1e-5, 'close midpoint' );
		assertClose( blinkA.evaluate( first.start + 0.055 + 0.11 * 0.5 ), 0.5, 1e-5, 'open midpoint at 2x duration' );
		assertClose( blinkA.evaluate( first.start + 0.055 + 0.11 ), 0, 1e-6, 'fully open at end' );

		// At +0.055s after peak, eye is still half closed (0.5) because openDuration is 0.11s > 0.055s
		assertClose( blinkA.evaluate( first.start + 0.055 + 0.055 ), 0.5, 1e-5 );

		// Random-access determinism (evaluate in reverse order vs fresh instance)
		const samples = [ 120.5, 45.2, first.start + 0.03, 0.0, first.start + 0.09, 120.5 ];

		for ( const t of samples ) {

			const vA = blinkA.evaluate( t );
			const vB = blinkB.evaluate( t );
			assert.ok( vA >= 0 && vA <= 1 );
			assert.equal( vA, vB, `seed determinism mismatch at t=${t}` );

		}

		// Different seed produces different first blink timestamp
		assert.notEqual( events[ 0 ].start, blinkDiff.getEventsUpTo( 10 )[ 0 ].start );

		// Morph target helper check
		const eyeMesh = createMorphMesh( [ 'eyeBlinkLeft', 'eyeBlinkRight' ] );
		blinkA.applyToMorphTargets( eyeMesh, first.start + 0.055 );
		assertClose( eyeMesh.morphTargetInfluences[ 0 ], 1.0, 1e-6 );
		assertClose( eyeMesh.morphTargetInfluences[ 1 ], 1.0, 1e-6 );

	} );

	it( 'IdleBreathing evaluates smooth seeded breathing cycles deterministically', () => {

		const b1 = new IdleBreathing( { rateHz: 0.25, amplitude: 1.0, seed: 7 } );
		const b2 = new IdleBreathing( { rateHz: 0.25, amplitude: 1.0, seed: 7 } );
		const bDiff = new IdleBreathing( { rateHz: 0.25, amplitude: 1.0, seed: 8 } );
		const bHalf = new IdleBreathing( { rateHz: 0.25, amplitude: 0.5, seed: 7 } );
		const bZero = new IdleBreathing( { rateHz: 0.25, amplitude: 0.0, seed: 7 } );

		const s0 = b1.evaluate( 1.25 );
		assert.deepEqual( b2.evaluate( 1.25 ), s0 );
		assert.notEqual( bDiff.evaluate( 1.25 ).phase, s0.phase );

		// Phase strictly in [0, 1) including for negative timestamps
		for ( const t of [ - 10.3, - 0.1, 0, 1.25, 4.0, 99.7 ] ) {

			const r = b1.evaluate( t );
			assert.ok( r.phase >= 0 && r.phase < 1, `phase out of [0,1): ${r.phase}` );
			assert.ok( r.chestRise >= 0, `chestRise should be >= 0, got ${r.chestRise}` );
			assert.ok( r.shoulderLift >= 0, `shoulderLift should be >= 0, got ${r.shoulderLift}` );

		}

		// Periodicity of phase after 1 / rateHz = 4.0 seconds
		assertClose( b1.evaluate( 5.25 ).phase, s0.phase, 1e-9, 'phase period 1/rateHz' );

		// Linear scaling with amplitude
		const half = bHalf.evaluate( 1.25 );
		assertClose( half.chestRise, s0.chestRise * 0.5, 1e-9 );
		assertClose( half.shoulderLift, s0.shoulderLift * 0.5, 1e-9 );
		assertClose( half.headNod, s0.headNod * 0.5, 1e-9 );

		const zero = bZero.evaluate( 1.25 );
		assert.equal( zero.chestRise, 0 );
		assert.equal( zero.shoulderLift, 0 );
		assert.equal( zero.headNod, 0 );

		// Chest rise varies dynamically across a full cycle
		let minChest = Infinity;
		let maxChest = - Infinity;

		for ( let i = 0; i < 40; i ++ ) {

			const c = b1.evaluate( i * 0.1 ).chestRise;
			if ( c < minChest ) minChest = c;
			if ( c > maxChest ) maxChest = c;

		}

		assert.ok( maxChest - minChest > 0.015, 'chestRise should oscillate across breath cycle' );

	} );

} );

// ---------------------------------------------------------------------------
// 2. SquashStretchModifier
// ---------------------------------------------------------------------------

describe( 'SquashStretchModifier', () => {

	it( 'preserves exact volume det(S) === 1.0 across axes, clamping, and non-uniform restScale', () => {

		const mod = new SquashStretchModifier( { minScale: 0.25, maxScale: 2.5 } );

		for ( const axis of [ 'x', 'y', 'z' ] ) {

			const obj = new Object3D();
			obj.scale.set( 2.0, 0.5, 3.0 );
			const restVol = obj.scale.x * obj.scale.y * obj.scale.z;

			for ( const factor of [ - 0.9, - 0.5, - 0.2, 0, 0.35, 1.0, 5.0 ] ) {

				mod.applyFactor( obj, factor, { axis } );
				const currentVol = obj.scale.x * obj.scale.y * obj.scale.z;
				assertClose( currentVol / restVol, 1.0, 1e-12, `volume ratio axis=${axis} factor=${factor}` );

			}

			// Verify minScale / maxScale clamping
			mod.applyFactor( obj, - 10, { axis } );
			const expectedMin = ( axis === 'x' ? 2.0 : ( axis === 'y' ? 0.5 : 3.0 ) ) * 0.25;
			assertClose( obj.scale[ axis ], expectedMin, 1e-12, `minScale clamp on ${axis}` );

			mod.applyFactor( obj, 10, { axis } );
			const expectedMax = ( axis === 'x' ? 2.0 : ( axis === 'y' ? 0.5 : 3.0 ) ) * 2.5;
			assertClose( obj.scale[ axis ], expectedMax, 1e-12, `maxScale clamp on ${axis}` );

			// Factor 0 restores exact restScale
			mod.applyFactor( obj, 0, { axis } );
			assertClose( obj.scale.x, 2.0, 1e-12 );
			assertClose( obj.scale.y, 0.5, 1e-12 );
			assertClose( obj.scale.z, 3.0, 1e-12 );

		}

	} );

	it( 'keeps mesh bottom planted on the floor with pivotBottom compensation', () => {

		// Centered box of height 2 (local y in [-1, +1]), scaled by 1.5 -> half-height 1.5
		const box = new Mesh( new BoxGeometry( 1, 2, 1 ), new MeshBasicMaterial() );
		box.scale.set( 1, 1.5, 1 );
		box.position.set( 3.0, 1.5, - 2.0 ); // Bottom rests exactly on y = 0

		const mod = new SquashStretchModifier( { axis: 'y', pivotBottom: true } );

		for ( const factor of [ - 0.6, - 0.3, 0, 0.4, 0.9 ] ) {

			mod.applyFactor( box, factor );

			// World-space bottom = box.position.y + minLocalY * box.scale.y
			const bottomY = box.position.y + ( - 1.0 ) * box.scale.y;
			assertClose( bottomY, 0.0, 1e-6, `floor contact at factor=${factor}` );

			// Non-axial positions untouched
			assertClose( box.position.x, 3.0, 1e-9 );
			assertClose( box.position.z, - 2.0, 1e-9 );

			// Volume preserved
			assertClose( box.scale.x * box.scale.y * box.scale.z, 1.5, 1e-12 );

		}

		// Reset restores exact rest state
		mod.reset( box );
		assertClose( box.position.y, 1.5, 1e-9 );
		assertClose( box.scale.y, 1.5, 1e-9 );

	} );

	it( 'applyFromVelocity stretches proportionally, caps at maxStretch, and aligns cleanly to velocity', () => {

		const ball = new Mesh( new BoxGeometry( 1, 1, 1 ), new MeshBasicMaterial() );
		const mod = new SquashStretchModifier( { axis: 'y', minScale: 0.2, maxScale: 4.0 } );

		// Moving diagonally at speed 10 with sensitivity 0.1 -> stretch = 1.0 -> axial scale = 2.0
		const vel = new Vector3( 6, 8, 0 ); // length = 10
		mod.applyFromVelocity( ball, vel, {
			sensitivity: 0.1,
			maxStretch: 1.5,
			alignToVelocity: true
		} );

		assertClose( ball.scale.y, 2.0, 1e-6 );
		assertClose( ball.scale.x, 1 / Math.sqrt( 2 ), 1e-6 );
		assertClose( ball.scale.z, 1 / Math.sqrt( 2 ), 1e-6 );
		assertClose( ball.scale.x * ball.scale.y * ball.scale.z, 1.0, 1e-12 );

		// Local +Y stretch axis aligns with velocity direction
		const stretchedDir = new Vector3( 0, 1, 0 ).applyQuaternion( ball.quaternion ).normalize();
		const expectedDir = vel.clone().normalize();
		assertClose( stretchedDir.dot( expectedDir ), 1.0, 1e-6, 'velocity alignment' );

		// High speed clamped cleanly by maxStretch = 1.5 -> axial scale = 2.5
		mod.applyFromVelocity( ball, new Vector3( 0, - 100, 0 ), {
			sensitivity: 0.2,
			maxStretch: 1.5,
			alignToVelocity: true
		} );
		assertClose( ball.scale.y, 2.5, 1e-6, 'maxStretch cap' );
		assertClose( ball.scale.x * ball.scale.y * ball.scale.z, 1.0, 1e-12 );

		// Antiparallel (-Y) alignment produces valid finite quaternion pointing along -Y
		const downDir = new Vector3( 0, 1, 0 ).applyQuaternion( ball.quaternion );
		assert.ok( Number.isFinite( downDir.x ) && Number.isFinite( downDir.y ) && Number.isFinite( downDir.z ) );
		assertClose( downDir.y, - 1.0, 1e-6, 'antiparallel -Y alignment' );

		// Zero velocity restores exact rest scale & rest orientation
		mod.applyFromVelocity( ball, new Vector3( 0, 0, 0 ), { alignToVelocity: true } );
		assertClose( ball.scale.y, 1.0, 1e-9 );
		assertClose( ball.quaternion.angleTo( new Quaternion() ), 0, 1e-9 );

		// alignToVelocity: false leaves orientation untouched
		const fixedRot = new Quaternion().setFromAxisAngle( new Vector3( 0, 0, 1 ), 0.5 );
		ball.quaternion.copy( fixedRot );
		mod.captureRest( ball );
		mod.applyFromVelocity( ball, new Vector3( 10, 0, 0 ), {
			sensitivity: 0.1,
			maxStretch: 1.5,
			alignToVelocity: false
		} );
		assertClose( ball.scale.y, 2.0, 1e-6 );
		assert.deepEqual( ball.quaternion.toArray(), fixedRot.toArray() );

	} );

	it( 'supports Group children auto-bounds for pivotBottom and independent multi-object rest poses', () => {

		const parentA = new Object3D();
		const child = new Mesh( new BoxGeometry( 1, 2, 1 ), new MeshBasicMaterial() );
		child.position.set( 0, 0, 0 );
		parentA.add( child );
		parentA.position.set( 0, 1.0, 0 );

		const objB = new Object3D();
		objB.scale.set( 2, 2, 2 );

		const mod = new SquashStretchModifier( { axis: 'y', pivotBottom: true } );
		mod.applyFactor( parentA, - 0.5 );
		mod.applyFactor( objB, 0.5, { pivotBottom: false } );

		assertClose( parentA.position.y + ( - 1.0 ) * parentA.scale.y, 0.0, 1e-6 );
		assertClose( objB.scale.y, 3.0, 1e-6 );
		assertClose( objB.scale.x * objB.scale.y * objB.scale.z, 8.0, 1e-12 );

	} );

} );

// ---------------------------------------------------------------------------
// 3. CrowdInstancer
// ---------------------------------------------------------------------------

describe( 'CrowdInstancer', () => {

	function createInstanced( count = 20 ) {

		return new InstancedMesh( new BoxGeometry( 0.4, 1.6, 0.4 ), new MeshBasicMaterial(), count );

	}

	it( 'walks seeded agents along a spline path with lane offset, speed variance, facing, and terrain snapping', () => {

		const count = 24;
		const mesh = createInstanced( count );

		const curve = new CatmullRomCurve3( [
			new Vector3( 0, 0, 0 ),
			new Vector3( 10, 0, 0 ),
			new Vector3( 20, 0, 0 )
		] );

		const terrain = ( x, z ) => 2.0 + 0.1 * x + 0.05 * z;

		const crowd = new CrowdInstancer( mesh, {
			count,
			seed: 123,
			bobAmplitude: 0.08,
			swayAmplitude: 0.05,
			strideLean: 0.1
		} );

		crowd
			.setPath( curve, {
				speed: 2.0,
				speedVariance: 0.25,
				laneWidth: 3.0,
				loop: true
			} )
			.setGroundHeight( terrain );

		mesh.instanceMatrix.needsUpdate = false;
		crowd.evaluate( 1.0 );

		// needsUpdate version incremented
		assert.ok( mesh.instanceMatrix.version > 0, 'instanceMatrix.needsUpdate should be flagged' );

		const m = new Matrix4();
		const pos1 = new Vector3();
		const pos2 = new Vector3();
		const quat = new Quaternion();
		const scale = new Vector3();
		const zPositions = [];
		const speeds = [];

		for ( let i = 0; i < count; i ++ ) {

			mesh.getMatrixAt( i, m );
			m.decompose( pos1, quat, scale );

			// Snapped to terrain + non-negative walk bob
			const expectedBaseY = terrain( pos1.x, pos1.z );
			assert.ok(
				pos1.y >= expectedBaseY - 1e-5 && pos1.y <= expectedBaseY + 0.08 * 1.5 + 1e-4,
				`agent ${i} y=${pos1.y} should be near terrain ${expectedBaseY}`
			);

			// Lateral lane offset strictly within [-laneWidth/2, +laneWidth/2]
			assert.ok( Math.abs( pos1.z ) <= 1.5 + 1e-5, `agent ${i} lane z=${pos1.z} out of bounds` );
			zPositions.push( pos1.z );

			// Facing roughly +X along the straight X spline (allowing lean/sway tilt)
			const fwd = new Vector3( 0, 0, 1 ).applyQuaternion( quat );
			assert.ok( fwd.x > 0.95, `agent ${i} forward.x=${fwd.x} should point along +X` );

		}

		// Lane spread across agents
		assert.ok( Math.max( ...zPositions ) - Math.min( ...zPositions ) > 1.0, 'agents should spread across laneWidth' );

		// Advance time slightly and verify agents move forward with speed variance
		const snapshot1 = new Float32Array( mesh.instanceMatrix.array );
		crowd.evaluate( 1.2 );

		for ( let i = 0; i < count; i ++ ) {

			m.fromArray( snapshot1, i * 16 ).decompose( pos1, quat, scale );
			mesh.getMatrixAt( i, m );
			m.decompose( pos2, quat, scale );

			// Handle loop wrap for agents near x=20
			let dx = pos2.x - pos1.x;
			if ( dx < - 10 ) dx += 20;
			assert.ok( dx > 0.25 && dx < 0.6, `agent ${i} delta x=${dx} over 0.2s` );
			speeds.push( dx / 0.2 );

		}

		assert.ok( Math.max( ...speeds ) - Math.min( ...speeds ) > 0.3, 'agents should exhibit seeded speed variance' );

	} );

	it( 'wanders deterministically inside bounds while avoiding circular and box excludeZones', () => {

		const count = 30;
		const mesh = createInstanced( count );

		const bounds = new Box3( new Vector3( - 10, 0, - 8 ), new Vector3( 10, 4, 8 ) );
		const circleZone = new Sphere( new Vector3( 0, 0, 0 ), 2.5 );
		const boxZone = { type: 'box', minX: 4, maxX: 7, minZ: - 3, maxZ: 3 };

		const crowd = new CrowdInstancer( mesh, {
			count,
			seed: 77,
			bobAmplitude: 0.05
		} ).setWanderBounds( bounds, {
			speed: 1.5,
			margin: 0.5,
			excludeZones: [ circleZone, boxZone ]
		} );

		const m = new Matrix4();
		const pos = new Vector3();
		const quat = new Quaternion();
		const scale = new Vector3();

		for ( const t of [ 0, 1.3, 4.7, 11.2, 25.0 ] ) {

			crowd.evaluate( t );

			for ( let i = 0; i < count; i ++ ) {

				mesh.getMatrixAt( i, m );
				m.decompose( pos, quat, scale );

				// Strictly inside wander bounds
				assert.ok(
					pos.x >= - 10 - 1e-5 && pos.x <= 10 + 1e-5 &&
					pos.z >= - 8 - 1e-5 && pos.z <= 8 + 1e-5,
					`agent ${i} at t=${t} escaped bounds: (${pos.x}, ${pos.z})`
				);

				// Strictly outside circular exclusion zone
				const distCircle = Math.hypot( pos.x - 0, pos.z - 0 );
				assert.ok(
					distCircle >= 2.5 - 1e-4,
					`agent ${i} at t=${t} entered circle excludeZone: dist=${distCircle}`
				);

				// Strictly outside box exclusion zone
				const insideBox = (
					pos.x > 4 + 1e-5 && pos.x < 7 - 1e-5 &&
					pos.z > - 3 + 1e-5 && pos.z < 3 - 1e-5
				);
				assert.equal( insideBox, false, `agent ${i} at t=${t} entered box excludeZone: (${pos.x}, ${pos.z})` );

			}

		}

	} );

	it( 'supports multi-part InstancedMesh hierarchies, Color palettes, and bit-for-bit random-access determinism', () => {

		const count = 16;
		const bodyMesh = createInstanced( count );
		const headMesh = createInstanced( count );
		const palette = [ new Color( 0xff4422 ), new Color( 0x22aa66 ), new Color( 0x3366ff ) ];

		const crowd = new CrowdInstancer( [
			{ mesh: bodyMesh, offset: new Vector3( 0, 0, 0 ) },
			{ mesh: headMesh, offset: new Vector3( 0, 1.6, 0 ) }
		], {
			count,
			seed: 'town-square',
			scaleRange: [ 1.0, 1.0 ],
			bobAmplitude: 0.06,
			swayAmplitude: 0.04,
			strideLean: 0.0,
			palette
		} );

		crowd.setWanderBounds( { minX: - 6, maxX: 6, minZ: - 6, maxZ: 6 }, { speed: 1.2 } );

		// Per-instance colors populated from palette
		assert.ok( bodyMesh.instanceColor !== null, 'bodyMesh should have instanceColor' );
		assert.ok( headMesh.instanceColor !== null, 'headMesh should have instanceColor' );

		const c = new Color();
		const seenColors = new Set();

		for ( let i = 0; i < count; i ++ ) {

			bodyMesh.getColorAt( i, c );
			const hex = c.getHex();
			assert.ok(
				palette.some( ( p ) => p.getHex() === hex ),
				`instance ${i} color #${hex.toString( 16 )} not in palette`
			);
			seenColors.add( hex );

		}

		assert.ok( seenColors.size >= 2, 'palette should distribute across multiple colors' );

		// Verify head sits at exact local +1.6 Y offset in each agent's frame
		crowd.evaluate( 3.5 );

		const mBody = new Matrix4();
		const mHead = new Matrix4();
		const pBody = new Vector3();
		const pHead = new Vector3();
		const qBody = new Quaternion();
		const qHead = new Quaternion();
		const sBody = new Vector3();
		const sHead = new Vector3();

		for ( let i = 0; i < count; i ++ ) {

			bodyMesh.getMatrixAt( i, mBody );
			headMesh.getMatrixAt( i, mHead );
			mBody.decompose( pBody, qBody, sBody );
			mHead.decompose( pHead, qHead, sHead );

			const expectedHead = new Vector3( 0, 1.6, 0 ).applyQuaternion( qBody ).add( pBody );
			assertClose( pHead.distanceTo( expectedHead ), 0, 1e-5, `agent ${i} head tracks body offset` );

		}

		// Bit-for-bit random-access determinism
		const bodyAt35 = new Float32Array( bodyMesh.instanceMatrix.array );
		const headAt35 = new Float32Array( headMesh.instanceMatrix.array );

		crowd.evaluate( 0.0 );
		crowd.evaluate( 19.25 );
		crowd.evaluate( 3.5 );

		assert.deepEqual( bodyMesh.instanceMatrix.array, bodyAt35, 'body random-access bit-for-bit determinism' );
		assert.deepEqual( headMesh.instanceMatrix.array, headAt35, 'head random-access bit-for-bit determinism' );

		// Independent instance with same seed produces identical matrices
		const bodyClone = createInstanced( count );
		const headClone = createInstanced( count );
		const crowdClone = new CrowdInstancer( [
			{ mesh: bodyClone, offset: new Vector3( 0, 0, 0 ) },
			{ mesh: headClone, offset: new Vector3( 0, 1.6, 0 ) }
		], {
			count,
			seed: 'town-square',
			scaleRange: [ 1.0, 1.0 ],
			bobAmplitude: 0.06,
			swayAmplitude: 0.04,
			strideLean: 0.0
		} );
		crowdClone.setWanderBounds( { minX: - 6, maxX: 6, minZ: - 6, maxZ: 6 }, { speed: 1.2 } );
		crowdClone.evaluate( 3.5 );

		assert.deepEqual( bodyClone.instanceMatrix.array, bodyAt35 );
		assert.deepEqual( headClone.instanceMatrix.array, headAt35 );

	} );

	it( 'supports plain InstancedMesh arrays, bidirectional paths, and non-looping path clamping', () => {

		const count = 20;
		const meshA = createInstanced( count );
		const meshB = createInstanced( count );
		const curve = new CatmullRomCurve3( [
			new Vector3( 0, 0, 0 ),
			new Vector3( 0, 0, 10 )
		] );

		// Plain Array<InstancedMesh> with bidirectional walking
		const bidir = new CrowdInstancer( [ meshA, meshB ], { count, seed: 55 } );
		bidir.setPath( curve, { speed: 1.5, loop: true, bidirectional: true, laneWidth: 2.0 } );
		bidir.evaluate( 2.0 );

		// Plain array shares identical agent transforms across both meshes
		assert.deepEqual( meshA.instanceMatrix.array, meshB.instanceMatrix.array );

		const m = new Matrix4();
		const pos = new Vector3();
		const quat = new Quaternion();
		const scale = new Vector3();
		let forwardCount = 0;
		let backwardCount = 0;

		for ( let i = 0; i < count; i ++ ) {

			meshA.getMatrixAt( i, m );
			m.decompose( pos, quat, scale );
			const fwd = new Vector3( 0, 0, 1 ).applyQuaternion( quat );
			if ( fwd.z > 0.5 ) forwardCount ++;
			if ( fwd.z < - 0.5 ) backwardCount ++;

		}

		assert.ok( forwardCount > 0 && backwardCount > 0, 'bidirectional crowd should have agents facing both ways' );

		// Non-looping path clamps agents cleanly to path endpoint with zero bobbing once stopped
		const clampedMesh = createInstanced( 6 );
		const clamped = new CrowdInstancer( clampedMesh, { count: 6, seed: 11, bobAmplitude: 0.1 } );
		clamped.setPath( curve, { speed: 5.0, speedVariance: 0, loop: false, laneWidth: 0 } );
		clamped.evaluate( 100.0 );

		for ( let i = 0; i < 6; i ++ ) {

			clampedMesh.getMatrixAt( i, m );
			m.decompose( pos, quat, scale );
			assertClose( pos.z, 10.0, 1e-4, `clamped agent ${i} stops at end` );
			assertClose( pos.y, 0.0, 1e-6, `stopped agent ${i} has zero bob` );

		}

	} );

} );
