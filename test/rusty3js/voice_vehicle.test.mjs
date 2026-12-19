import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	Box3,
	CatmullRomCurve3,
	Vector3
} from 'three';

import {
	LipSyncTrack,
	VISEMES
} from '../../examples/jsm/animation/LipSync.js';
import {
	classifyFormantViseme,
	analyzeVoiceoverToLipSync,
	synthesizeFormantSpeech
} from '../../examples/jsm/animation/AudioLipSyncAnalyzer.js';
import { VehicleRig } from '../../examples/jsm/animation/VehicleRig.js';
import { buildStylizedCar } from '../../examples/jsm/scene/StudioPropKit.js';
import { encodeWavBuffer } from '../../examples/jsm/offline/AudioTrackMuxer.js';

function assertClose( actual, expected, eps = 1e-5, message = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, diff=${ Math.abs( actual - expected ) }, eps=${ eps }`
	);

}

function buildSCurve() {

	return new CatmullRomCurve3( [
		new Vector3( 0, 0, 0 ),
		new Vector3( 0, 0, 8 ),
		new Vector3( 6, 0, 16 ),
		new Vector3( 6, 0, 24 ),
		new Vector3( - 4, 0, 32 ),
		new Vector3( - 4, 0, 40 )
	], false, 'catmullrom', 0.5 );

}

describe( 'Rusty3JS AudioLipSyncAnalyzer — Formant Viseme Classification & Voiceover Pipeline', () => {

	it( 'classifyFormantViseme distinguishes silence, open/front/rounded vowels, sibilants, fricatives, and bilabials', () => {

		// Silence below threshold
		assert.equal( classifyFormantViseme( 0.5, 0.5, 0.2, 0.1, 0.05, 0.005, 0.015 ), 'sil' );
		assert.equal( classifyFormantViseme( 0.0, 0.0, 0.0, 0.0, 0.0, 0.20, 0.015 ), 'sil' );

		// Open low-mid vowel ('aa': dominant midLow F1)
		assert.equal( classifyFormantViseme( 0.08, 0.72, 0.18, 0.04, 0.06, 0.25 ), 'aa' );

		// Bright front vowels ('E' and 'ih')
		const frontE = classifyFormantViseme( 0.10, 0.40, 0.44, 0.06, 0.09, 0.22 );
		const frontIh = classifyFormantViseme( 0.26, 0.08, 0.56, 0.10, 0.10, 0.20 );
		assert.equal( frontE, 'E' );
		assert.equal( frontIh, 'ih' );

		// Rounded back vowels ('oh' and 'ou')
		const roundOh = classifyFormantViseme( 0.36, 0.54, 0.07, 0.03, 0.05, 0.22 );
		const roundOu = classifyFormantViseme( 0.70, 0.22, 0.05, 0.03, 0.04, 0.20 );
		assert.equal( roundOh, 'oh' );
		assert.equal( roundOu, 'ou' );

		// High-frequency sibilance ('SS')
		assert.equal( classifyFormantViseme( 0.02, 0.04, 0.14, 0.80, 0.34, 0.14 ), 'SS' );

		// Diffuse labiodental fricative ('FF')
		assert.equal( classifyFormantViseme( 0.08, 0.12, 0.42, 0.38, 0.22, 0.09 ), 'FF' );

		// Soft low-frequency bilabial closure / nasal murmur ('PP')
		assert.equal( classifyFormantViseme( 0.72, 0.16, 0.08, 0.04, 0.04, 0.022, 0.015 ), 'PP' );

		// Verify all classified outputs are canonical VISEMES members
		const all = [ 'sil', 'aa', frontE, frontIh, roundOh, roundOu, 'SS', 'FF', 'PP' ];

		for ( const code of all ) {

			assert.ok( VISEMES.includes( code ), `Expected "${ code }" in canonical VISEMES` );

		}

	} );

	it( 'synthesizeFormantSpeech + analyzeVoiceoverToLipSync produces a varied, deterministic LipSyncTrack', () => {

		const script = 'See smooth audio waves pass slowly over bright open hills!';
		const synthA = synthesizeFormantSpeech( script, { sampleRate: 22050, wordsPerSecond: 2.6, pitchHz: 145 } );
		const synthB = synthesizeFormantSpeech( script, { sampleRate: 22050, wordsPerSecond: 2.6, pitchHz: 145 } );

		assert.ok( synthA.samples instanceof Float32Array );
		assert.equal( synthA.sampleRate, 22050 );
		assert.ok( synthA.duration > 1.5 );
		assert.equal( synthA.samples.length, synthB.samples.length );

		// Bit-for-bit identical synthesis
		for ( let i = 0; i < synthA.samples.length; i ++ ) {

			assert.equal( synthA.samples[ i ], synthB.samples[ i ] );

		}

		const result = analyzeVoiceoverToLipSync( synthA.samples, {
			sampleRate: synthA.sampleRate,
			windowMs: 32,
			hopMs: 16,
			silenceThreshold: 0.018,
			minHoldSeconds: 0.045,
			intensityScale: 1.0
		} );

		assert.ok( result.track instanceof LipSyncTrack );
		assert.equal( result.sampleRate, 22050 );
		assertClose( result.duration, synthA.duration, 1e-4, 'Analyzed duration' );
		assert.ok( result.voicedRatio > 0.25, `Expected voicedRatio > 0.25, got ${ result.voicedRatio }` );
		assert.ok( result.keyframes.length >= 6, `Expected >= 6 keyframes, got ${ result.keyframes.length }` );

		const distinctVoiced = new Set();

		for ( let i = 0; i < result.keyframes.length; i ++ ) {

			const kf = result.keyframes[ i ];
			assert.ok( VISEMES.includes( kf.viseme ), `Invalid viseme keyframe: ${ kf.viseme }` );
			assert.ok( kf.energy >= 0 && kf.energy <= 1, `Energy out of range: ${ kf.energy }` );

			if ( i > 0 ) {

				assert.ok( kf.time > result.keyframes[ i - 1 ].time, 'Keyframes must be strictly monotonic in time' );
				assert.notEqual( kf.viseme, result.keyframes[ i - 1 ].viseme, 'Consecutive keyframes should be coalesced' );

			}

			if ( kf.viseme !== 'sil' ) distinctVoiced.add( kf.viseme );

		}

		assert.ok(
			distinctVoiced.size >= 3,
			`Expected >= 3 distinct voiced visemes, got ${ distinctVoiced.size } (${ Array.from( distinctVoiced ).join( ', ' ) })`
		);

		// Bit-for-bit deterministic random seeks on returned LipSyncTrack
		const tProbe = result.duration * 0.42;
		const evalFirst = result.track.evaluate( tProbe );
		result.track.evaluate( 0.05 );
		result.track.evaluate( result.duration * 0.85 );
		const evalSecond = result.track.evaluate( tProbe );

		assert.deepStrictEqual( evalSecond, evalFirst );

	} );

	it( 'analyzeVoiceoverToLipSync cleanly decodes real WAV Uint8Array and ArrayBuffer inputs from encodeWavBuffer', () => {

		const synth = synthesizeFormantSpeech( 'Welcome to cinema sound, see every wave shine!', {
			sampleRate: 22050,
			duration: 2.4
		} );

		const wav16 = encodeWavBuffer( synth.samples, synth.sampleRate, 16 );
		const wav32 = encodeWavBuffer( synth.samples, synth.sampleRate, 32 );

		assert.ok( wav16 instanceof Uint8Array );

		const fromUint8 = analyzeVoiceoverToLipSync( wav16 );
		const fromArrayBuffer = analyzeVoiceoverToLipSync( wav16.buffer );
		const fromFloatWav = analyzeVoiceoverToLipSync( wav32 );

		assert.ok( fromUint8.track instanceof LipSyncTrack );
		assert.equal( fromUint8.sampleRate, 22050 );
		assertClose( fromUint8.duration, 2.4, 1e-3, 'Decoded WAV duration' );
		assert.ok( fromUint8.voicedRatio > 0.25, `Expected voicedRatio > 0.25, got ${ fromUint8.voicedRatio }` );

		// Uint8Array and its underlying ArrayBuffer yield bit-identical analysis
		assert.deepStrictEqual( fromArrayBuffer.keyframes, fromUint8.keyframes );
		assert.deepStrictEqual( fromArrayBuffer.track.evaluate( 1.1 ), fromUint8.track.evaluate( 1.1 ) );

		// 32-bit float WAV preserves exact PCM samples
		const fromRawPcm = analyzeVoiceoverToLipSync( synth.samples, { sampleRate: synth.sampleRate } );
		assert.deepStrictEqual( fromFloatWav.keyframes, fromRawPcm.keyframes );

	} );

	it( 'handles silence and empty PCM buffers gracefully without NaNs', () => {

		const silent = new Float32Array( 22050 );
		const silentRes = analyzeVoiceoverToLipSync( silent, { sampleRate: 22050 } );
		assert.equal( silentRes.voicedRatio, 0 );
		assert.equal( silentRes.track.evaluate( 0.5 ).dominant, 'sil' );
		assert.equal( silentRes.track.evaluate( 0.5 ).jawOpen, 0 );

		const emptyRes = analyzeVoiceoverToLipSync( new Float32Array( 0 ), { sampleRate: 22050 } );
		assert.equal( emptyRes.duration, 0 );
		assert.equal( emptyRes.voicedRatio, 0 );
		assert.equal( emptyRes.keyframes.length, 0 );

	} );

	it( 'FFT analyzer maps controlled spectral tone bursts to expected formant visemes', () => {

		const sr = 22050;
		const segLen = Math.round( 0.25 * sr );
		const pcm = new Float32Array( segLen * 5 );

		// Segment 0 [0.00-0.25s]: silence
		// Segment 1 [0.25-0.50s]: 300 Hz tone (lowBand -> 'ou')
		// Segment 2 [0.50-0.75s]: 750 Hz tone (midLowBand -> 'aa')
		// Segment 3 [0.75-1.00s]: 2100 Hz tone (midHighBand -> 'ih')
		// Segment 4 [1.00-1.25s]: 4600 Hz tone (highBand + high ZCR -> 'SS')
		const freqs = [ 0, 300, 750, 2100, 4600 ];

		for ( let seg = 1; seg < freqs.length; seg ++ ) {

			const freq = freqs[ seg ];
			const offset = seg * segLen;

			for ( let n = 0; n < segLen; n ++ ) {

				pcm[ offset + n ] = 0.5 * Math.sin( 2 * Math.PI * freq * ( n / sr ) );

			}

		}

		const res = analyzeVoiceoverToLipSync( pcm, { sampleRate: sr, minHoldSeconds: 0.045 } );
		assert.equal( res.track.evaluate( 0.12 ).dominant, 'sil' );
		assert.equal( res.track.evaluate( 0.37 ).dominant, 'ou' );
		assert.equal( res.track.evaluate( 0.62 ).dominant, 'aa' );
		assert.equal( res.track.evaluate( 0.87 ).dominant, 'ih' );
		assert.equal( res.track.evaluate( 1.12 ).dominant, 'SS' );

	} );

} );

describe( 'Rusty3JS VehicleRig — Deterministic 4-Wheel Cinema Vehicle Rig', () => {

	it( 'auto-discovers buildStylizedCar() parts, keeps tires planted at y ≈ 0, and rolls/pitches chassis on an S-curve', () => {

		const car = buildStylizedCar();
		const curve = buildSCurve();
		const rig = new VehicleRig( car, {
			curve,
			duration: 6,
			wheelRadius: 0.34
		} );

		assert.ok( rig.chassisPivot, 'Expected chassisPivot' );
		assert.ok( rig.steerPivotFL && rig.steerPivotFR, 'Expected front steer pivots' );
		assert.ok( rig.spinPivotFL && rig.spinPivotFR && rig.spinPivotRL && rig.spinPivotRR, 'Expected all four spin pivots' );
		assert.equal( rig.taillights.length, 2, 'Expected both taillights auto-discovered' );

		const tireIds = [ 'FL', 'FR', 'RL', 'RR' ];
		const tires = tireIds.map( ( id ) => car.getObjectByName( `Car_Tire_${ id }` ) );
		const hubWorld = new Vector3();
		const box = new Box3();
		let maxAbsRoll = 0;

		for ( const t of [ 0, 1, 2, 4 ] ) {

			const state = rig.apply( t );

			if ( Math.abs( state.bodyRoll ) > maxAbsRoll ) {

				maxAbsRoll = Math.abs( state.bodyRoll );

			}

			for ( let i = 0; i < tires.length; i ++ ) {

				const tire = tires[ i ];
				tire.getWorldPosition( hubWorld );
				assertClose( hubWorld.y, 0.34, 1e-5, `Tire ${ tireIds[ i ] } hub Y at t=${ t }` );

				box.setFromObject( tire, true );
				assertClose( box.min.y, 0, 0.005, `Tire ${ tireIds[ i ] } ground contact min.y at t=${ t }` );

			}

		}

		assert.ok( maxAbsRoll > 0.01, `Expected noticeable cornering chassis roll on S-curve, got ${ maxAbsRoll }` );

		rig.dispose();
		car.dispose();

	} );

	it( 'wheel spin matches exact arc-length distance / wheelRadius within < 1e-4', () => {

		const car = buildStylizedCar();
		const curve = buildSCurve();
		const wheelRadius = 0.34;
		const duration = 8;
		const pathLength = curve.getLength();

		const rig = new VehicleRig( car, {
			curve,
			duration,
			wheelRadius
		} );

		for ( const t of [ 0, 0.75, 2.5, 5.1, 8.0, 11.4 ] ) {

			const expectedDistance = ( t / duration ) * pathLength;
			const expectedSpin = expectedDistance / wheelRadius;
			const state = rig.apply( t );

			assertClose( state.wheelSpinAngle, expectedSpin, 1e-4, `wheelSpinAngle at t=${ t }` );
			assertClose( rig.spinPivotFL.rotation.x, expectedSpin, 1e-4, `spinPivotFL.rotation.x at t=${ t }` );
			assertClose( rig.spinPivotRR.rotation.x, expectedSpin, 1e-4, `spinPivotRR.rotation.x at t=${ t }` );

		}

		rig.dispose();
		car.dispose();

	} );

	it( 'Ackermann steering turns inner wheel sharper than outer wheel on curved segments and returns to 0 on a straight path', () => {

		const car = buildStylizedCar();
		const sCurve = buildSCurve();
		const rigCurve = new VehicleRig( car, {
			curve: sCurve,
			duration: 8
		} );

		let sawPosTurn = false;
		let sawNegTurn = false;

		for ( let t = 0.4; t <= 7.6; t += 0.25 ) {

			const state = rigCurve.apply( t );

			if ( state.curvature > 0.02 ) {

				// Turning toward +X: FR (x = +0.84) is inner wheel, FL (x = -0.84) is outer wheel
				assert.ok( state.steerAngleR > 0 && state.steerAngleL > 0, `Both wheels should steer toward +X at t=${ t }` );
				assert.ok(
					Math.abs( state.steerAngleR ) > Math.abs( state.steerAngleL ),
					`Inner wheel |R| (${ Math.abs( state.steerAngleR ) }) must exceed outer |L| (${ Math.abs( state.steerAngleL ) }) at t=${ t }`
				);
				sawPosTurn = true;

			} else if ( state.curvature < - 0.02 ) {

				// Turning toward -X: FL (x = -0.84) is inner wheel, FR (x = +0.84) is outer wheel
				assert.ok( state.steerAngleL < 0 && state.steerAngleR < 0, `Both wheels should steer toward -X at t=${ t }` );
				assert.ok(
					Math.abs( state.steerAngleL ) > Math.abs( state.steerAngleR ),
					`Inner wheel |L| (${ Math.abs( state.steerAngleL ) }) must exceed outer |R| (${ Math.abs( state.steerAngleR ) }) at t=${ t }`
				);
				sawNegTurn = true;

			}

		}

		assert.ok( sawPosTurn && sawNegTurn, 'S-curve must exercise both positive and negative curvature turns' );
		rigCurve.dispose();

		// Straight CatmullRomCurve3 returns exact 0 steering
		const straightCurve = new CatmullRomCurve3( [
			new Vector3( 0, 0, 0 ),
			new Vector3( 0, 0, 15 ),
			new Vector3( 0, 0, 30 )
		] );
		const rigStraight = new VehicleRig( car, { curve: straightCurve, duration: 5 } );
		const straightState = rigStraight.apply( 2.5 );

		assertClose( straightState.curvature, 0, 1e-6, 'Straight curve curvature' );
		assertClose( straightState.steerAngleL, 0, 1e-6, 'Straight curve steerAngleL' );
		assertClose( straightState.steerAngleR, 0, 1e-6, 'Straight curve steerAngleR' );
		assertClose( rigStraight.steerPivotFL.rotation.y, 0, 1e-6, 'Straight steerPivotFL' );
		assertClose( rigStraight.steerPivotFR.rotation.y, 0, 1e-6, 'Straight steerPivotFR' );

		rigStraight.dispose();
		car.dispose();

	} );

	it( 'decelerating distanceFn triggers braking === true, nose-dive pitch, and boosts taillight emissiveIntensity', () => {

		const car = buildStylizedCar();
		const baseIntensity = 3.1;
		const brakeIntensity = 7.5;

		// Accelerate for t in [0, 2), cruise at t in [2, 3), brake hard for t >= 3
		const distanceFn = ( t ) => {

			if ( t < 2 ) return 2.0 * t * t; // accel = +4 m/s^2
			if ( t < 3 ) return 8.0 + 8.0 * ( t - 2 ); // accel = 0
			const u = t - 3;
			return 16.0 + 8.0 * u - 2.5 * u * u; // accel = -5 m/s^2

		};

		const rig = new VehicleRig( car, {
			distanceFn,
			baseTaillightIntensity: baseIntensity,
			brakeTaillightIntensity: brakeIntensity
		} );

		const tailL = car.getObjectByName( 'Car_Taillight_L' );
		const tailR = car.getObjectByName( 'Car_Taillight_R' );

		// Accelerating phase: nose pitches up (negative X rotation), taillights stay at base intensity
		const accelState = rig.apply( 1.0 );
		assertClose( accelState.acceleration, 4.0, 1e-3, 'Accel phase acceleration' );
		assert.equal( accelState.braking, false );
		assert.ok( accelState.bodyPitch < - 0.05, `Expected nose-up pitch (< 0) on accel, got ${ accelState.bodyPitch }` );
		assertClose( tailL.material.emissiveIntensity, baseIntensity, 1e-5, 'Base taillight intensity on accel' );

		// Braking phase: braking === true, nose dives (positive X rotation), taillights boost to brakeIntensity
		const brakeState = rig.apply( 3.6 );
		assertClose( brakeState.acceleration, - 5.0, 1e-3, 'Brake phase acceleration' );
		assert.equal( brakeState.braking, true );
		assert.ok( brakeState.bodyPitch > 0.05, `Expected nose-dive pitch (> 0) on braking, got ${ brakeState.bodyPitch }` );
		assertClose( tailL.material.emissiveIntensity, brakeIntensity, 1e-5, 'Boosted taillight L intensity' );
		assertClose( tailR.material.emissiveIntensity, brakeIntensity, 1e-5, 'Boosted taillight R intensity' );

		// Seeking back to cruise immediately resets taillights (pure-time, no stuck brake state)
		const cruiseState = rig.apply( 2.5 );
		assert.equal( cruiseState.braking, false );
		assertClose( tailL.material.emissiveIntensity, baseIntensity, 1e-5, 'Reset taillight intensity on cruise' );

		rig.dispose();
		car.dispose();

	} );

	it( 'groundHeightFn elevates vehicle and tilts chassis pitch to match uphill and downhill terrain slopes', () => {

		const car = buildStylizedCar();
		const slope = 0.25; // dy/dz = +0.25 uphill along +Z
		const groundHeightFn = ( x, z ) => 1.5 + slope * z;

		const rig = new VehicleRig( car, {
			speed: 5,
			groundHeightFn
		} );

		const state = rig.apply( 2.0 ); // z = 10 -> y = 1.5 + 2.5 = 4.0
		const expectedY = groundHeightFn( 0, 10 );
		const expectedPitch = - Math.atan( slope );

		assertClose( state.position.y, expectedY, 1e-5, 'Elevated vehicle position.y' );
		assertClose( car.position.y, expectedY, 1e-5, 'Applied car.position.y' );
		assertClose( state.bodyPitch, expectedPitch, 1e-4, 'Uphill slope pitch angle' );

		// Verify physical world geometry: front bumper must sit higher than rear bumper on uphill ramp
		const frontBumper = car.getObjectByName( 'Car_FrontBumper' );
		const rearBumper = car.getObjectByName( 'Car_RearBumper' );
		const frontPos = new Vector3();
		const rearPos = new Vector3();
		frontBumper.getWorldPosition( frontPos );
		rearBumper.getWorldPosition( rearPos );

		assert.ok(
			frontPos.y > rearPos.y + 0.8,
			`Expected front bumper Y (${ frontPos.y }) higher than rear bumper Y (${ rearPos.y }) on uphill ramp`
		);

		rig.dispose();

		// Downhill slope check: nose tilts down (bodyPitch > 0) and front bumper sits below rear bumper
		const rigDown = new VehicleRig( car, {
			speed: 5,
			groundHeightFn: ( x, z ) => 6.0 - 0.2 * z
		} );
		const downState = rigDown.apply( 2.0 );
		assertClose( downState.position.y, 4.0, 1e-5, 'Downhill elevated position.y' );
		assertClose( downState.bodyPitch, Math.atan( 0.2 ), 1e-4, 'Downhill slope pitch angle' );

		frontBumper.getWorldPosition( frontPos );
		rearBumper.getWorldPosition( rearPos );
		assert.ok(
			frontPos.y < rearPos.y - 0.6,
			`Expected front bumper Y (${ frontPos.y }) lower than rear bumper Y (${ rearPos.y }) on downhill ramp`
		);

		rigDown.dispose();
		car.dispose();

	} );

	it( 'supports non-looping curve clamping, custom bankingAngle, and explicit options.wheels/chassis/taillights', () => {

		const car = buildStylizedCar();
		const curve = buildSCurve();
		const pathLen = curve.getLength();

		const rig = new VehicleRig( car, {
			curve,
			duration: 4,
			loop: false,
			bankingAngle: 0.12,
			wheels: {
				FL: [ car.getObjectByName( 'Car_Tire_FL' ), car.getObjectByName( 'Car_Rim_FL' ), car.getObjectByName( 'Car_HubCap_FL' ) ],
				FR: [ car.getObjectByName( 'Car_Tire_FR' ), car.getObjectByName( 'Car_Rim_FR' ), car.getObjectByName( 'Car_HubCap_FR' ) ],
				RL: [ car.getObjectByName( 'Car_Tire_RL' ), car.getObjectByName( 'Car_Rim_RL' ), car.getObjectByName( 'Car_HubCap_RL' ) ],
				RR: [ car.getObjectByName( 'Car_Tire_RR' ), car.getObjectByName( 'Car_Rim_RR' ), car.getObjectByName( 'Car_HubCap_RR' ) ]
			},
			taillights: [ car.getObjectByName( 'Car_Taillight_L' ), car.getObjectByName( 'Car_Taillight_R' ) ]
		} );

		const endState = rig.apply( 10.0 );
		const endPoint = curve.getPointAt( 1 );
		assertClose( endState.position.x, endPoint.x, 1e-5, 'Clamped non-looping end X' );
		assertClose( endState.position.z, endPoint.z, 1e-5, 'Clamped non-looping end Z' );
		assertClose( endState.wheelSpinAngle, pathLen / 0.34, 1e-4, 'Clamped wheel spin angle' );
		assertClose( endState.bodyRoll, 0.12, 1e-4, 'Banking angle reflected in bodyRoll at rest' );

		rig.dispose();
		car.dispose();

	} );

	it( 'is bit-for-bit deterministic across arbitrary random timeline seeks and supports zero-alloc reusable target', () => {

		const car = buildStylizedCar();
		const curve = buildSCurve();
		const rig = new VehicleRig( car, {
			curve,
			duration: 7.5,
			groundHeightFn: ( x, z ) => 0.35 * Math.sin( z * 0.12 ) + 0.15 * Math.cos( x * 0.2 )
		} );

		const stateA = rig.apply( 3.2 );
		const snapCarPos = car.position.clone();
		const snapCarQuat = car.quaternion.clone();
		const snapChassisRot = rig.chassisPivot.rotation.clone();
		const snapSteerFL = rig.steerPivotFL.rotation.y;
		const snapSteerFR = rig.steerPivotFR.rotation.y;
		const snapSpinFL = rig.spinPivotFL.rotation.x;
		const snapSpinRR = rig.spinPivotRR.rotation.x;

		// Jump to a completely different timestamp
		const stateMid = rig.apply( 0.5 );
		assert.ok( stateMid.position.distanceTo( snapCarPos ) > 1.0 );

		// Seek back to 3.2 using a reusable target object
		const reusableTarget = { position: new Vector3() };
		const stateB = rig.apply( 3.2, reusableTarget );

		assert.equal( stateB, reusableTarget );
		assert.deepStrictEqual( stateB.position.toArray(), stateA.position.toArray() );
		assert.equal( stateB.heading, stateA.heading );
		assert.equal( stateB.speed, stateA.speed );
		assert.equal( stateB.acceleration, stateA.acceleration );
		assert.equal( stateB.curvature, stateA.curvature );
		assert.equal( stateB.wheelSpinAngle, stateA.wheelSpinAngle );
		assert.equal( stateB.steerAngleL, stateA.steerAngleL );
		assert.equal( stateB.steerAngleR, stateA.steerAngleR );
		assert.equal( stateB.bodyRoll, stateA.bodyRoll );
		assert.equal( stateB.bodyPitch, stateA.bodyPitch );
		assert.equal( stateB.braking, stateA.braking );

		assert.deepStrictEqual( car.position.toArray(), snapCarPos.toArray() );
		assert.deepStrictEqual( car.quaternion.toArray(), snapCarQuat.toArray() );
		assert.deepStrictEqual( rig.chassisPivot.rotation.toArray(), snapChassisRot.toArray() );
		assert.equal( rig.steerPivotFL.rotation.y, snapSteerFL );
		assert.equal( rig.steerPivotFR.rotation.y, snapSteerFR );
		assert.equal( rig.spinPivotFL.rotation.x, snapSpinFL );
		assert.equal( rig.spinPivotRR.rotation.x, snapSpinRR );

		// Idempotent dispose restores vehicleGroup cleanly
		rig.dispose();
		rig.dispose();
		assert.equal( rig.chassisPivot, null );
		assert.ok( car.getObjectByName( 'Car_Tire_FL' ), 'Car tire preserved after rig.dispose()' );

		car.dispose();

	} );

} );
