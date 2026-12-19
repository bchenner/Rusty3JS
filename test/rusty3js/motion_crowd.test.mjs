import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	BoxGeometry,
	CatmullRomCurve3,
	Color,
	Group,
	InstancedMesh,
	Matrix4,
	MeshBasicMaterial,
	NumberKeyframeTrack,
	Object3D,
	Scene,
	Vector3,
	VectorKeyframeTrack
} from 'three';

import {
	EASINGS,
	evaluateEasing,
	createSteppedEasing,
	springEvaluate,
	springVelocity,
	springSettleTime,
	KeyframeTrackBuilder
} from '../../examples/jsm/animation/MotionCurves.js';

import {
	CROWD_FORMATIONS,
	CrowdDirector
} from '../../examples/jsm/animation/CrowdDirector.js';

import { CrowdInstancer } from '../../examples/jsm/animation/CrowdInstancer.js';
import { Sequencer } from '../../examples/jsm/animation/Sequencer.js';

function assertClose( actual, expected, eps = 1e-5, msg = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ msg ? msg + ': ' : '' }expected ${ expected } (±${ eps }), got ${ actual }`
	);

}

function snapshotDirector( director ) {

	return director.instancer.meshes.map( ( mesh ) => new Float32Array( mesh.instanceMatrix.array ) );

}

function assertExactDirectorSnapshots( snapA, snapB, label ) {

	assert.strictEqual( snapA.length, snapB.length, `${ label }: mesh count mismatch` );

	for ( let m = 0; m < snapA.length; m ++ ) {

		const a = snapA[ m ];
		const b = snapB[ m ];
		assert.strictEqual( a.length, b.length, `${ label }: mesh ${ m } length mismatch` );

		for ( let i = 0; i < a.length; i ++ ) {

			assert.strictEqual(
				a[ i ],
				b[ i ],
				`${ label }: mesh ${ m } element ${ i } differed (${ a[ i ] } vs ${ b[ i ] })`
			);

		}

	}

}

// ---------------------------------------------------------------------------
// 1. MotionCurves — EASINGS & createSteppedEasing
// ---------------------------------------------------------------------------

describe( 'MotionCurves — EASINGS & Stepped Easing', () => {

	const EXPECTED_CURVES = [
		'linear',
		'quadIn', 'quadOut', 'quadInOut',
		'cubicIn', 'cubicOut', 'cubicInOut',
		'quartIn', 'quartOut', 'quartInOut',
		'expoIn', 'expoOut', 'expoInOut',
		'sineIn', 'sineOut', 'sineInOut',
		'backIn', 'backOut', 'backInOut',
		'elasticOut', 'bounceOut',
		'snappyOut', 'cinemaEase', 'whipCurve'
	];

	it( 'exposes a frozen map of all 24 curves satisfying strict boundary and clamping invariants', () => {

		assert.strictEqual( Object.isFrozen( EASINGS ), true );
		assert.strictEqual( Object.keys( EASINGS ).length, 24 );

		for ( let i = 0; i < EXPECTED_CURVES.length; i ++ ) {

			const name = EXPECTED_CURVES[ i ];
			const fn = EASINGS[ name ];
			assert.strictEqual( typeof fn, 'function', `Missing easing "${ name }"` );

			assert.strictEqual( fn( 0 ), 0, `${ name }(0) must strictly equal 0` );
			assert.strictEqual( fn( 1 ), 1, `${ name }(1) must strictly equal 1` );
			assert.strictEqual( fn( - 0.5 ), 0, `${ name }(-0.5) must clamp to 0` );
			assert.strictEqual( fn( 1.75 ), 1, `${ name }(1.75) must clamp to 1` );

			for ( let s = 0; s <= 20; s ++ ) {

				const t = s / 20;
				const v = fn( t );
				assert.ok( Number.isFinite( v ), `${ name }(${ t }) must be finite, got ${ v }` );
				assert.strictEqual( evaluateEasing( name, t ), v, `evaluateEasing("${ name }", ${ t }) mismatch` );

			}

		}

		assert.strictEqual( evaluateEasing( null, 0.35 ), 0.35 );
		assert.strictEqual( evaluateEasing( ( t ) => t * t, 0.5 ), 0.25 );
		assert.throws( () => evaluateEasing( 'nonExistentEase', 0.5 ) );

	} );

	it( 'exhibits 12-Principles anticipation, overshoot, bounce, and cinema/whip profiles', () => {

		// backIn dips below 0 (anticipation)
		let minBackIn = Infinity;

		for ( let i = 1; i < 100; i ++ ) {

			const v = EASINGS.backIn( i / 100 );
			if ( v < minBackIn ) minBackIn = v;

		}

		assert.ok( minBackIn < - 0.05, `backIn should dip < -0.05 for anticipation, got min=${ minBackIn }` );

		// backOut overshoots above 1
		let maxBackOut = - Infinity;

		for ( let i = 1; i < 100; i ++ ) {

			const v = EASINGS.backOut( i / 100 );
			if ( v > maxBackOut ) maxBackOut = v;

		}

		assert.ok( maxBackOut > 1.05, `backOut should overshoot > 1.05, got max=${ maxBackOut }` );

		// backInOut anticipates early and overshoots late
		assert.ok( EASINGS.backInOut( 0.15 ) < 0, 'backInOut should dip < 0 early' );
		assert.ok( EASINGS.backInOut( 0.85 ) > 1, 'backInOut should overshoot > 1 late' );
		assertClose( EASINGS.backInOut( 0.5 ), 0.5, 1e-6 );

		// elasticOut overshoots > 1
		let maxElastic = - Infinity;

		for ( let i = 1; i < 100; i ++ ) {

			const v = EASINGS.elasticOut( i / 100 );
			if ( v > maxElastic ) maxElastic = v;

		}

		assert.ok( maxElastic > 1.2, `elasticOut should overshoot > 1.2, got ${ maxElastic }` );

		// bounceOut remains in [0, 1] and rebounds after first impact
		for ( let i = 0; i <= 100; i ++ ) {

			const v = EASINGS.bounceOut( i / 100 );
			assert.ok( v >= 0 && v <= 1 + 1e-12, `bounceOut(${ i / 100 }) out of [0,1]: ${ v }` );

		}

		assert.ok( EASINGS.bounceOut( 0.55 ) < EASINGS.bounceOut( 0.36 ), 'bounceOut should rebound after first bounce' );

		// snappyOut fast initial response
		assert.ok( EASINGS.snappyOut( 0.25 ) > 0.72, `snappyOut(0.25) should be fast, got ${ EASINGS.snappyOut( 0.25 ) }` );

		// cinemaEase symmetric S-curve
		assertClose( EASINGS.cinemaEase( 0.5 ), 0.5, 1e-12 );
		assertClose( EASINGS.cinemaEase( 0.2 ) + EASINGS.cinemaEase( 0.8 ), 1.0, 1e-12 );

		// whipCurve steep mid-motion swish
		assertClose( EASINGS.whipCurve( 0.5 ), 0.5, 1e-6 );
		const whipSlope = ( EASINGS.whipCurve( 0.51 ) - EASINGS.whipCurve( 0.49 ) ) / 0.02;
		assert.ok( whipSlope > 6.0, `whipCurve mid-slope should exceed 6.0, got ${ whipSlope }` );

	} );

	it( 'createSteppedEasing(4) produces discrete staircase plateaus', () => {

		const stepped = createSteppedEasing( 4 );

		assert.strictEqual( stepped( - 0.2 ), 0 );
		assert.strictEqual( stepped( 0 ), 0 );
		assert.strictEqual( stepped( 0.1 ), 0 );
		assert.strictEqual( stepped( 0.24 ), 0 );

		assert.strictEqual( stepped( 0.25 ), 0.25 );
		assert.strictEqual( stepped( 0.49 ), 0.25 );

		assert.strictEqual( stepped( 0.5 ), 0.5 );
		assert.strictEqual( stepped( 0.74 ), 0.5 );

		assert.strictEqual( stepped( 0.75 ), 0.75 );
		assert.strictEqual( stepped( 0.99 ), 0.75 );

		assert.strictEqual( stepped( 1 ), 1 );
		assert.strictEqual( stepped( 1.5 ), 1 );

		// Optional base easing composition
		const steppedQuad = createSteppedEasing( 4, 'quadIn' );
		assert.strictEqual( steppedQuad( 0.55 ), 0.25 );
		assert.strictEqual( steppedQuad( 1 ), 1 );

	} );

} );

// ---------------------------------------------------------------------------
// 2. MotionCurves — Exact Analytical Spring Evaluator
// ---------------------------------------------------------------------------

describe( 'MotionCurves — Analytical Closed-Form Spring', () => {

	function verifyDerivativeMatchesFiniteDiff( opts, sampleTimes, label ) {

		const h = 1e-6;

		for ( let i = 0; i < sampleTimes.length; i ++ ) {

			const t = sampleTimes[ i ];
			const fd = ( springEvaluate( t + h, opts ) - springEvaluate( t - h, opts ) ) / ( 2 * h );
			const analytical = springVelocity( t, opts );
			assertClose( analytical, fd, 1e-4, `${ label } dv/dt at t=${ t }` );

		}

	}

	it( 'returns exact `from` for time <= 0 and matches analytical derivatives in all 3 regimes', () => {

		const under = { from: 0, to: 10, stiffness: 180, damping: 10, mass: 1, initialVelocity: 2 };
		const critical = { from: 0, to: 10, stiffness: 100, damping: 20, mass: 1, initialVelocity: 0 };
		const over = { from: 0, to: 10, stiffness: 100, damping: 40, mass: 1, initialVelocity: - 3 };
		const veryOver = { from: 2, to: - 5, stiffness: 100, damping: 500, mass: 1, initialVelocity: 4 };

		for ( const cfg of [ under, critical, over, veryOver ] ) {

			assert.strictEqual( springEvaluate( 0, cfg ), cfg.from );
			assert.strictEqual( springEvaluate( - 0.5, cfg ), cfg.from );
			assert.strictEqual( springVelocity( 0, cfg ), cfg.initialVelocity );
			assert.strictEqual( springVelocity( - 0.5, cfg ), 0 );

		}

		const times = [ 0.01, 0.05, 0.12, 0.25, 0.5, 1.0, 2.0 ];
		verifyDerivativeMatchesFiniteDiff( under, times, 'underdamped' );
		verifyDerivativeMatchesFiniteDiff( critical, times, 'critically damped' );
		verifyDerivativeMatchesFiniteDiff( over, times, 'overdamped' );
		verifyDerivativeMatchesFiniteDiff( veryOver, times, 'strongly overdamped' );

	} );

	it( 'exhibits exact physical behavior across underdamped, critically damped, and overdamped regimes', () => {

		// Underdamped (zeta = 8 / (2 * sqrt(180)) ~= 0.298 < 1): overshoots > to then converges
		const underOpts = { from: 0, to: 1, stiffness: 180, damping: 8, mass: 1 };
		let maxUnder = - Infinity;

		for ( let i = 0; i <= 200; i ++ ) {

			const val = springEvaluate( i * 0.01, underOpts );
			if ( val > maxUnder ) maxUnder = val;

		}

		assert.ok( maxUnder > 1.2, `underdamped spring should overshoot > 1.2, got ${ maxUnder }` );
		assertClose( springEvaluate( 5.0, underOpts ), 1.0, 1e-4, 'underdamped converges to target' );

		// Critically damped (zeta = 20 / (2 * 10) = 1.0): strictly monotonic, zero overshoot
		const critOpts = { from: 0, to: 1, stiffness: 100, damping: 20, mass: 1 };
		let prevCrit = springEvaluate( 0, critOpts );

		for ( let i = 1; i <= 300; i ++ ) {

			const val = springEvaluate( i * 0.01, critOpts );
			assert.ok( val >= prevCrit - 1e-12, `critically damped must be monotonic at t=${ i * 0.01 }` );
			assert.ok( val <= 1.0 + 1e-12, `critically damped must not overshoot: ${ val }` );
			prevCrit = val;

		}

		assertClose( springEvaluate( 3.0, critOpts ), 1.0, 1e-6 );

		// Overdamped (zeta = 40 / (2 * 10) = 2.0): monotonic, zero overshoot, slower than critical
		const overOpts = { from: 0, to: 1, stiffness: 100, damping: 40, mass: 1 };
		let prevOver = springEvaluate( 0, overOpts );

		for ( let i = 1; i <= 400; i ++ ) {

			const val = springEvaluate( i * 0.01, overOpts );
			assert.ok( val >= prevOver - 1e-12, `overdamped must be monotonic at t=${ i * 0.01 }` );
			assert.ok( val <= 1.0 + 1e-12, `overdamped must not overshoot: ${ val }` );
			prevOver = val;

		}

		assert.ok(
			springEvaluate( 0.3, overOpts ) < springEvaluate( 0.3, critOpts ),
			'overdamped spring should lag behind critically damped spring'
		);
		assertClose( springEvaluate( 6.0, overOpts ), 1.0, 1e-4 );

	} );

	it( 'computes accurate springSettleTime and guarantees bit-for-bit determinism', () => {

		const threshold = 0.001;
		const configs = [
			{ name: 'underdamped', opts: { from: 0, to: 1, stiffness: 180, damping: 18, mass: 1 } },
			{ name: 'critical', opts: { from: 0, to: 1, stiffness: 100, damping: 20, mass: 1 } },
			{ name: 'overdamped', opts: { from: 0, to: 1, stiffness: 100, damping: 40, mass: 1 } }
		];

		const settleTimes = {};

		for ( let i = 0; i < configs.length; i ++ ) {

			const { name, opts } = configs[ i ];
			const tSettle = springSettleTime( opts, threshold );
			settleTimes[ name ] = tSettle;

			assert.ok( Number.isFinite( tSettle ) && tSettle > 0, `${ name } settleTime should be positive finite` );

			// Remains within threshold for all t >= tSettle
			for ( const dt of [ 0, 0.01, 0.05, 0.25, 1.0 ] ) {

				const err = Math.abs( springEvaluate( tSettle + dt, opts ) - opts.to );
				assert.ok(
					err <= threshold + 1e-9,
					`${ name } exceeded threshold at tSettle+${ dt }: err=${ err }`
				);

			}

		}

		assert.ok(
			settleTimes.overdamped > settleTimes.critical,
			'overdamped spring should take longer to settle than critically damped'
		);

		assert.strictEqual( springSettleTime( { from: 5, to: 5 }, 0.001 ), 0 );
		assert.strictEqual( springSettleTime( { from: 0, to: 1, stiffness: 100, damping: 0 }, 0.001 ), Infinity );

		// Bit-for-bit determinism across repeated arbitrary evaluations
		const opts = { from: - 3, to: 7, stiffness: 220, damping: 14, mass: 1.2, initialVelocity: 5 };
		const first = springEvaluate( 0.42, opts );
		springEvaluate( 3.1, opts );
		springEvaluate( 0.05, opts );
		const second = springEvaluate( 0.42, opts );
		assert.strictEqual( second, first );

	} );

} );

// ---------------------------------------------------------------------------
// 3. MotionCurves — KeyframeTrackBuilder
// ---------------------------------------------------------------------------

describe( 'MotionCurves — KeyframeTrackBuilder', () => {

	it( 'evaluates fluent eased scalar tracks with holds and exports NumberKeyframeTrack and Sequencer keyframes', () => {

		const builder = new KeyframeTrackBuilder( { fps: 30 } )
			.add( 0, 0 )
			.add( 1, 10, 'cubicOut' )
			.hold( 2 )
			.add( 3, 2, 'backIn' );

		assert.strictEqual( builder.length, 4 );
		assertClose( builder.duration, 3.0, 1e-9 );

		// Endpoint & clamping checks
		assertClose( builder.evaluate( - 0.5 ), 0, 1e-9 );
		assertClose( builder.evaluate( 0 ), 0, 1e-9 );
		assertClose( builder.evaluate( 0.5 ), 10 * EASINGS.cubicOut( 0.5 ), 1e-9 );
		assertClose( builder.evaluate( 1 ), 10, 1e-9 );

		// Hold plateau on [1, 2]
		assertClose( builder.evaluate( 1.25 ), 10, 1e-9 );
		assertClose( builder.evaluate( 1.75 ), 10, 1e-9 );
		assertClose( builder.evaluate( 2 ), 10, 1e-9 );

		// Anticipation overshoot above 10 on descending backIn segment [2, 3]
		assert.ok( builder.evaluate( 2.25 ) > 10, 'backIn descending from 10 to 2 should anticipate > 10' );
		assertClose( builder.evaluate( 3 ), 2, 1e-9 );
		assertClose( builder.evaluate( 4 ), 2, 1e-9 );

		// Export real Three.js NumberKeyframeTrack
		const track = builder.toKeyframeTrack( 'mesh.material.opacity', { fps: 60 } );
		assert.ok( track instanceof NumberKeyframeTrack );
		assert.strictEqual( track.name, 'mesh.material.opacity' );
		assertClose( track.times[ 0 ], 0, 1e-6 );
		assertClose( track.times[ track.times.length - 1 ], 3, 1e-6 );

		const interp = track.createInterpolant();

		for ( const t of [ 0, 0.35, 0.5, 1.0, 1.5, 2.0, 2.4, 3.0 ] ) {

			const sample = interp.evaluate( t )[ 0 ];
			assertClose( sample, builder.evaluate( t ), 0.02, `NumberKeyframeTrack sample at t=${ t }` );

		}

		// Export Sequencer keyframes and run through real Sequencer
		const seqKeys = builder.toSequencerKeyframes( { fps: 60 } );
		assert.ok( Array.isArray( seqKeys ) && seqKeys.length > 10 );

		const targetObj = { opacity: 0 };
		const seq = new Sequencer().addPropertyTrack( {
			target: targetObj,
			property: 'opacity',
			keyframes: seqKeys,
			interpolation: 'linear'
		} );

		for ( const t of [ 0, 0.5, 1.5, 2.3, 3.0 ] ) {

			seq.evaluate( t );
			assertClose( targetObj.opacity, builder.evaluate( t ), 0.02, `Sequencer playback at t=${ t }` );

		}

		seq.dispose();

	} );

	it( 'evaluates Vector3 tracks with zero-alloc target reuse and exports VectorKeyframeTrack', () => {

		const builder = new KeyframeTrackBuilder( { fps: 30 } )
			.add( 0, new Vector3( 0, 0, 0 ) )
			.add( 1, new Vector3( 10, 4, - 6 ), 'cinemaEase' )
			.hold( 1.5 )
			.add( 2.5, new Vector3( 10, 0, 0 ), 'quadInOut' );

		const scratch = new Vector3();
		const ret = builder.evaluate( 0.5, scratch );
		assert.strictEqual( ret, scratch );
		assertClose( scratch.x, 5, 1e-6 );
		assertClose( scratch.y, 2, 1e-6 );
		assertClose( scratch.z, - 3, 1e-6 );

		// Export real Three.js VectorKeyframeTrack
		const track = builder.toKeyframeTrack( 'camera.position', 60 );
		assert.ok( track instanceof VectorKeyframeTrack );
		assert.strictEqual( track.name, 'camera.position' );
		assert.strictEqual( track.getValueSize(), 3 );

		const interp = track.createInterpolant();
		const res = interp.evaluate( 1.25 );
		assertClose( res[ 0 ], 10, 1e-4 );
		assertClose( res[ 1 ], 4, 1e-4 );
		assertClose( res[ 2 ], - 6, 1e-4 );

		// Verify Sequencer integration with Vector3 property track
		const obj = new Object3D();
		const seq = new Sequencer().addPropertyTrack( {
			target: obj,
			property: 'position',
			keyframes: builder.toSequencerKeyframes( 60 )
		} );

		seq.evaluate( 0.5 );
		assertClose( obj.position.x, 5, 0.02 );
		assertClose( obj.position.y, 2, 0.02 );
		assertClose( obj.position.z, - 3, 0.02 );

		seq.dispose();

	} );

} );

// ---------------------------------------------------------------------------
// 4. CrowdDirector — All 4 Formations, Determinism & Disposal
// ---------------------------------------------------------------------------

describe( 'CrowdDirector', () => {

	it( 'exposes deeply frozen CROWD_FORMATIONS with all 4 choreographies', () => {

		assert.strictEqual( Object.isFrozen( CROWD_FORMATIONS ), true );
		assert.deepEqual( Object.keys( CROWD_FORMATIONS ).sort(), [
			'AVENUE_LANES',
			'PLAZA_MILLING',
			'PROCESSION_ARC',
			'STADIUM_WAVE'
		] );
		assert.throws( () => new CrowdDirector( { formation: 'INVALID_FORMATION' } ) );

	} );

	it( 'AVENUE_LANES creates scene hierarchy with bidirectional sidewalk pedestrians and seamless modulo wrap', () => {

		const director = new CrowdDirector( {
			formation: CROWD_FORMATIONS.AVENUE_LANES,
			count: 40,
			seed: 42,
			length: 30,
			width: 8,
			laneOffset: 3.2,
			walkSpeed: 1.35
		} );

		const scene = new Scene();
		scene.add( director.group );

		assert.ok( director.group instanceof Group );
		assert.ok( director.instancer instanceof CrowdInstancer );
		assert.strictEqual( director.group.children.length, 5 );
		assert.strictEqual( director.count, 40 );

		director.evaluate( 2.5 );

		const state = { position: new Vector3() };
		let leftCount = 0;
		let rightCount = 0;
		let forwardCount = 0;
		let backwardCount = 0;
		const speeds = new Set();
		const scales = new Set();

		for ( let i = 0; i < director.count; i ++ ) {

			director.getAgentState( i, 2.5, state );

			// Strictly bounded inside avenue length [-15, 15]
			assert.ok( state.position.z >= - 15 - 1e-5 && state.position.z <= 15 + 1e-5 );

			// Strictly on left or right curb outside roadway center
			assert.ok( Math.abs( state.position.x ) > 2.0, `agent ${ i } too close to roadway center: x=${ state.position.x }` );

			if ( state.position.x < 0 ) leftCount ++;
			else rightCount ++;

			if ( Math.cos( state.yaw ) > 0.5 ) forwardCount ++;
			else if ( Math.cos( state.yaw ) < - 0.5 ) backwardCount ++;

			speeds.add( Number( state.speed.toFixed( 4 ) ) );
			scales.add( Number( state.scale.toFixed( 4 ) ) );

		}

		assert.strictEqual( leftCount, 20 );
		assert.strictEqual( rightCount, 20 );
		assert.strictEqual( forwardCount, 20 );
		assert.strictEqual( backwardCount, 20 );
		assert.ok( speeds.size > 10, 'agents should have deterministic speed variation' );
		assert.ok( scales.size > 10, 'agents should have deterministic height/scale variation' );

		// Seamless modulo wrap after long elapsed time
		director.evaluate( 125.0 );

		for ( let i = 0; i < director.count; i ++ ) {

			director.getAgentState( i, 125.0, state );
			assert.ok( state.position.z >= - 15 - 1e-5 && state.position.z <= 15 + 1e-5 );

		}

		director.dispose();
		assert.strictEqual( director.group.children.length, 0 );

	} );

	it( 'PLAZA_MILLING guarantees bounded elliptical/figure-8 strolling with zero overlap spacing', () => {

		const radius = 6;
		const director = new CrowdDirector( {
			formation: CROWD_FORMATIONS.PLAZA_MILLING,
			count: 40,
			seed: 77,
			radius,
			walkSpeed: 1.2
		} );

		const state = { position: new Vector3() };
		const positions = Array.from( { length: director.count }, () => new Vector3() );
		let minPairDist = Infinity;

		for ( const t of [ 0.0, 1.37, 4.2, 11.8, 29.5 ] ) {

			director.evaluate( t );

			for ( let i = 0; i < director.count; i ++ ) {

				director.getAgentState( i, t, state );
				positions[ i ].copy( state.position );

				const radialDist = Math.hypot( state.position.x, state.position.z );
				assert.ok(
					radialDist <= radius + 1e-4,
					`agent ${ i } escaped plaza radius ${ radius } at t=${ t }: r=${ radialDist }`
				);
				assert.ok( state.speed > 0.1, `plaza agent ${ i } should be walking at t=${ t }` );

			}

			for ( let i = 0; i < director.count; i ++ ) {

				for ( let j = i + 1; j < director.count; j ++ ) {

					const d = Math.hypot(
						positions[ i ].x - positions[ j ].x,
						positions[ i ].z - positions[ j ].z
					);
					if ( d < minPairDist ) minPairDist = d;

				}

			}

		}

		assert.ok(
			minPairDist >= 0.75,
			`PLAZA_MILLING agents overlapped: minimum pairwise XZ spacing was ${ minPairDist }m (expected >= 0.75m)`
		);

		director.dispose();

	} );

	it( 'STADIUM_WAVE arranges tiered rows and propagates a travelling Mexican-wave crest across columns', () => {

		const director = new CrowdDirector( {
			formation: CROWD_FORMATIONS.STADIUM_WAVE,
			rows: 4,
			cols: 10,
			seed: 99,
			waveSpeed: 0.5,
			waveAmplitude: 0.45,
			tierRise: 0.6
		} );

		assert.strictEqual( director.count, 40 );

		// Verify tiered elevation increases monotonically with row
		const sRow0 = director.getAgentState( 0, 1.0 );
		const sRow3 = director.getAgentState( 30, 1.0 );
		assert.strictEqual( sRow0.row, 0 );
		assert.strictEqual( sRow3.row, 3 );
		assertClose( sRow3.position.y - sRow3.bob, ( sRow0.position.y - sRow0.bob ) + 3 * 0.6, 1e-6 );

		// Helper to locate peak cheer column in front row at timestamp t
		const findPeakCol = ( t ) => {

			let bestCol = - 1;
			let bestCheer = - 1;
			let bestLift = - 1;

			for ( let col = 0; col < 10; col ++ ) {

				const st = director.getAgentState( col, t );
				assert.ok( st.cheer >= 0 && st.cheer <= 1 + 1e-12 );

				if ( st.cheer > bestCheer ) {

					bestCheer = st.cheer;
					bestCol = col;
					bestLift = st.bob;

				}

			}

			return { bestCol, bestCheer, bestLift };

		};

		const p0 = findPeakCol( 0.0 ); // crestU = 0.0 -> col 0
		const p1 = findPeakCol( 0.4 ); // crestU = 0.2 -> col 2
		const p2 = findPeakCol( 1.0 ); // crestU = 0.5 -> col 5
		const p3 = findPeakCol( 1.6 ); // crestU = 0.8 -> col 8
		const pWrap = findPeakCol( 2.0 ); // crestU = 0.0 -> col 0

		assert.strictEqual( p0.bestCol, 0 );
		assert.strictEqual( p1.bestCol, 2 );
		assert.strictEqual( p2.bestCol, 5 );
		assert.strictEqual( p3.bestCol, 8 );
		assert.strictEqual( pWrap.bestCol, 0 );
		assertClose( p2.bestLift, 0.45, 1e-6, 'crest peak lift matches waveAmplitude' );

		// Verify opposite side of stadium is calm when crest is at col 5
		const calmAgent = director.getAgentState( 0, 1.0 );
		assert.ok( calmAgent.cheer < 0.05, `distant spectator should be seated, got cheer=${ calmAgent.cheer }` );

		director.dispose();

	} );

	it( 'PROCESSION_ARC marches agents along default semicircular sweep and custom CatmullRomCurve3', () => {

		const radius = 6;
		const arcDir = new CrowdDirector( {
			formation: CROWD_FORMATIONS.PROCESSION_ARC,
			count: 24,
			seed: 12,
			radius,
			walkSpeed: 1.4,
			laneWidth: 0.0
		} );

		assert.ok( arcDir.curve !== null );
		arcDir.evaluate( 1.5 );

		const state = { position: new Vector3() };

		for ( let i = 0; i < arcDir.count; i ++ ) {

			arcDir.getAgentState( i, 1.5, state );
			const r = Math.hypot( state.position.x, state.position.z );
			assertClose( r, radius, 0.25, `default semicircular arc agent ${ i } radial distance` );

		}

		// Custom CatmullRomCurve3 + ground height callback
		const customCurve = new CatmullRomCurve3( [
			new Vector3( 0, 0, 0 ),
			new Vector3( 5, 0, 4 ),
			new Vector3( 12, 0, 2 ),
			new Vector3( 18, 0, - 3 )
		] );

		const customDir = new CrowdDirector( {
			formation: CROWD_FORMATIONS.PROCESSION_ARC,
			count: 16,
			curve: customCurve,
			walkSpeed: 1.6,
			laneWidth: 0.8,
			groundHeight: ( x ) => 1.5 + 0.05 * x
		} );

		customDir.evaluate( 2.0 );
		const s0 = customDir.getAgentState( 0, 2.0 );
		const expectedFloor = 1.5 + 0.05 * s0.position.x;
		assert.ok(
			s0.position.y >= expectedFloor - 1e-5 && s0.position.y <= expectedFloor + 0.15,
			`custom arc agent y=${ s0.position.y } should snap to groundHeight ${ expectedFloor }`
		);

		arcDir.dispose();
		customDir.dispose();

	} );

	it( 'guarantees bit-for-bit random-seek determinism across ALL 4 formations and supports external CrowdInstancer wrapping', () => {

		const formations = Object.values( CROWD_FORMATIONS );

		for ( let f = 0; f < formations.length; f ++ ) {

			const formation = formations[ f ];
			const director = new CrowdDirector( {
				formation,
				count: 24,
				rows: 4,
				cols: 6,
				seed: 101 + f
			} );

			director.evaluate( 4.2 );
			const snapFirst = snapshotDirector( director );

			// Random seeks backward and forward
			director.evaluate( 0.5 );
			director.evaluate( 19.75 );
			director.evaluate( 0.0 );
			director.evaluate( 4.2 );
			const snapSecond = snapshotDirector( director );

			assertExactDirectorSnapshots( snapFirst, snapSecond, `${ formation } random-seek determinism` );

			// Verify dispose is clean and idempotent
			director.dispose();
			director.dispose();
			assert.strictEqual( director.group.children.length, 0 );

		}

		// Wrapping an external CrowdInstancer with custom mesh + palette
		const customMesh = new InstancedMesh( new BoxGeometry( 0.4, 1.6, 0.4 ), new MeshBasicMaterial(), 12 );
		const extInstancer = new CrowdInstancer( customMesh, { count: 12, seed: 7 } );
		const wrapped = new CrowdDirector( {
			formation: CROWD_FORMATIONS.AVENUE_LANES,
			instancer: extInstancer,
			palette: [ new Color( 0xff4433 ), new Color( 0x2288ff ) ]
		} );

		assert.strictEqual( wrapped.instancer, extInstancer );
		assert.strictEqual( wrapped.count, 12 );

		wrapped.evaluate( 3.0 );
		const mat = new Matrix4();
		const pos = new Vector3();
		customMesh.getMatrixAt( 0, mat );
		pos.setFromMatrixPosition( mat );

		const st = wrapped.getAgentState( 0, 3.0 );
		assertClose( pos.x, st.position.x, 1e-5 );
		assertClose( pos.y, st.position.y, 1e-5 );
		assertClose( pos.z, st.position.z, 1e-5 );

		wrapped.dispose();

	} );

} );
