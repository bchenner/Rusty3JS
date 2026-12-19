import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	BoxGeometry,
	CatmullRomCurve3,
	Color,
	DataTexture,
	DynamicDrawUsage,
	Matrix4,
	MeshStandardMaterial,
	Quaternion,
	Vector3
} from 'three';

import {
	CLONER_MODES,
	FALLOFF_SHAPES,
	Cloner,
	FalloffField,
	PlainEffector,
	StepEffector,
	NoiseEffector,
	AudioEffector,
	AnimatedSplineTube,
	ProgressArc3D,
	Callout3D,
	BarChart3D
} from '../../examples/jsm/mograph/MoGraph.js';

import { AudioReactiveDriver } from '../../examples/jsm/fx/FX.js';

function assertClose( actual, expected, eps = 1e-4, message = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, eps=${ eps }`
	);

}

function snapshotCloner( cloner ) {

	const matrices = new Float32Array( cloner.instancedMesh.instanceMatrix.array );
	const colors = cloner.instancedMesh.instanceColor
		? new Float32Array( cloner.instancedMesh.instanceColor.array )
		: null;
	return { matrices, colors };

}

function assertExactSnapshots( snapA, snapB, label = 'Cloner snapshot' ) {

	assert.equal( snapA.matrices.length, snapB.matrices.length, `${ label }: matrix buffer length mismatch` );

	for ( let i = 0; i < snapA.matrices.length; i ++ ) {

		assert.strictEqual(
			snapA.matrices[ i ],
			snapB.matrices[ i ],
			`${ label }: matrix element ${ i } differed (${ snapA.matrices[ i ] } vs ${ snapB.matrices[ i ] })`
		);

	}

	if ( snapA.colors && snapB.colors ) {

		assert.equal( snapA.colors.length, snapB.colors.length, `${ label }: color buffer length mismatch` );

		for ( let i = 0; i < snapA.colors.length; i ++ ) {

			assert.strictEqual(
				snapA.colors[ i ],
				snapB.colors[ i ],
				`${ label }: color element ${ i } differed (${ snapA.colors[ i ] } vs ${ snapB.colors[ i ] })`
			);

		}

	}

}

/**
 * Encodes a mono 16-bit PCM RIFF/WAVE ArrayBuffer for deterministic audio tests.
 *
 * @param {Float32Array} samples - Normalized mono samples in `[-1, 1]`.
 * @param {number} [sampleRate=44100] - Sample rate in Hz.
 * @return {ArrayBuffer} Valid WAV buffer.
 */
function encodeMonoWav16( samples, sampleRate = 44100 ) {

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

describe( 'Phase 16 — Rusty3JS MoGraph Toolkit (Cloner & Effectors)', () => {

	it( 'exports frozen CLONER_MODES and FALLOFF_SHAPES enums', () => {

		assert.ok( Object.isFrozen( CLONER_MODES ) );
		assert.deepEqual( Object.keys( CLONER_MODES ), [ 'LINEAR', 'RADIAL', 'GRID', 'SPLINE', 'HONEYCOMB' ] );
		assert.ok( Object.isFrozen( FALLOFF_SHAPES ) );
		assert.deepEqual( Object.keys( FALLOFF_SHAPES ), [ 'INFINITE', 'SPHERE', 'BOX', 'LINEAR' ] );

	} );

	it( 'LINEAR mode places exact count centered along spacing vector', () => {

		const geo = new BoxGeometry( 0.5, 0.5, 0.5 );
		const mat = new MeshStandardMaterial();
		const cloner = new Cloner( geo, mat, {
			mode: CLONER_MODES.LINEAR,
			count: 5,
			spacing: [ 2.0, 0.5, 0 ]
		} );

		assert.equal( cloner.count, 5 );
		assert.equal( cloner.instancedMesh.count, 5 );
		assert.equal( cloner.instancedMesh.instanceMatrix.usage, DynamicDrawUsage );
		assert.ok( cloner.instancedMesh.instanceColor !== null );
		assert.equal( cloner.instancedMesh.instanceColor.usage, DynamicDrawUsage );

		const p = new Vector3();

		for ( let i = 0; i < 5; i ++ ) {

			cloner.getBasePosition( i, p );
			assertClose( p.x, ( i - 2 ) * 2.0, 1e-6 );
			assertClose( p.y, ( i - 2 ) * 0.5, 1e-6 );
			assertClose( p.z, 0, 1e-6 );

		}

		cloner.dispose();
		geo.dispose();
		mat.dispose();

	} );

	it( 'RADIAL mode places clones on exact circle radius with radial alignment', () => {

		const geo = new BoxGeometry( 0.4, 0.4, 0.4 );
		const mat = new MeshStandardMaterial();
		const cloner = new Cloner( geo, mat, {
			mode: CLONER_MODES.RADIAL,
			count: 8,
			radius: 4.0,
			startAngle: 0,
			endAngle: Math.PI * 2,
			alignToCircle: true
		} );

		assert.equal( cloner.count, 8 );

		const m = new Matrix4();
		const pos = new Vector3();
		const quat = new Quaternion();
		const scl = new Vector3();
		const localX = new Vector3();

		for ( let i = 0; i < 8; i ++ ) {

			cloner.getInstanceMatrix( i, m );
			m.decompose( pos, quat, scl );

			assertClose( Math.hypot( pos.x, pos.z ), 4.0, 1e-5, `Clone ${ i } radius` );
			assertClose( pos.y, 0, 1e-6 );

			// Local +X points radially outward
			localX.set( 1, 0, 0 ).applyQuaternion( quat );
			const radialDir = pos.clone().normalize();
			assertClose( localX.dot( radialDir ), 1.0, 1e-5, `Clone ${ i } radial alignment` );

		}

		// Partial arc [0, PI] places first at +X and last at -X
		const arcCloner = new Cloner( geo, mat, {
			mode: CLONER_MODES.RADIAL,
			count: 5,
			radius: 3.0,
			startAngle: 0,
			endAngle: Math.PI,
			alignToCircle: false
		} );
		const p0 = arcCloner.getBasePosition( 0 );
		const pLast = arcCloner.getBasePosition( 4 );
		assertClose( p0.x, 3.0, 1e-5 );
		assertClose( p0.z, 0.0, 1e-5 );
		assertClose( pLast.x, - 3.0, 1e-5 );
		assertClose( pLast.z, 0.0, 1e-5 );

		arcCloner.dispose();
		cloner.dispose();
		geo.dispose();
		mat.dispose();

	} );

	it( 'GRID mode creates exact nx*ny*nz clones centered around origin', () => {

		const geo = new BoxGeometry( 0.5, 0.5, 0.5 );
		const mat = new MeshStandardMaterial();
		const cloner = new Cloner( geo, mat, {
			mode: CLONER_MODES.GRID,
			gridCount: [ 4, 2, 3 ],
			spacing: [ 1.5, 2.0, 1.0 ]
		} );

		assert.equal( cloner.count, 24 );
		assert.equal( cloner.instancedMesh.count, 24 );

		const centroid = new Vector3();
		const p = new Vector3();

		for ( let i = 0; i < 24; i ++ ) {

			cloner.getBasePosition( i, p );
			centroid.add( p );

		}

		centroid.divideScalar( 24 );
		assertClose( centroid.x, 0, 1e-6 );
		assertClose( centroid.y, 0, 1e-6 );
		assertClose( centroid.z, 0, 1e-6 );

		// Adjacent X clones separated by exact spacing.x
		const a = cloner.getBasePosition( 0 );
		const b = cloner.getBasePosition( 1 );
		assertClose( b.x - a.x, 1.5, 1e-6 );
		assertClose( b.y - a.y, 0, 1e-6 );

		cloner.dispose();
		geo.dispose();
		mat.dispose();

	} );

	it( 'SPLINE mode distributes clones along curve and aligns +Z to curve tangent', () => {

		const curve = new CatmullRomCurve3( [
			new Vector3( 0, 0, 0 ),
			new Vector3( 2, 1.5, 0 ),
			new Vector3( 4, 0, 2 ),
			new Vector3( 6, 1, 4 )
		] );

		const geo = new BoxGeometry( 0.2, 0.2, 0.5 );
		const mat = new MeshStandardMaterial();
		const cloner = new Cloner( geo, mat, {
			mode: CLONER_MODES.SPLINE,
			count: 10,
			curve,
			alignToSpline: true
		} );

		assert.equal( cloner.count, 10 );

		const m = new Matrix4();
		const pos = new Vector3();
		const quat = new Quaternion();
		const scl = new Vector3();
		const forward = new Vector3();

		for ( let i = 0; i < 10; i ++ ) {

			const u = i / 9;
			const expectedPos = curve.getPointAt( u );
			const expectedTan = curve.getTangentAt( u ).normalize();

			cloner.getInstanceMatrix( i, m );
			m.decompose( pos, quat, scl );

			assertClose( pos.distanceTo( expectedPos ), 0, 1e-5, `Spline pos ${ i }` );

			forward.set( 0, 0, 1 ).applyQuaternion( quat );
			assertClose( forward.dot( expectedTan ), 1.0, 1e-4, `Spline tangent align ${ i }` );

		}

		// splineOffset shifts instances cleanly
		cloner.splineOffset = 0.2;
		cloner.evaluate( 0 );
		const shifted0 = cloner.getBasePosition( 0 );
		assertClose( shifted0.distanceTo( curve.getPointAt( 0.2 ) ), 0, 1e-5 );

		// Closed spline wraps seamlessly around [0, 1) without duplicating seam point
		const closedCurve = new CatmullRomCurve3( [
			new Vector3( 2, 0, 0 ),
			new Vector3( 0, 0, 2 ),
			new Vector3( - 2, 0, 0 ),
			new Vector3( 0, 0, - 2 )
		], true );
		const closedCloner = new Cloner( geo, mat, {
			mode: CLONER_MODES.SPLINE,
			count: 8,
			curve: closedCurve,
			splineOffset: 0.75
		} );
		const wrapped0 = closedCloner.getBasePosition( 0 );
		const wrapped2 = closedCloner.getBasePosition( 2 );
		assertClose( wrapped0.distanceTo( closedCurve.getPointAt( 0.75 ) ), 0, 1e-5 );
		assertClose( wrapped2.distanceTo( closedCurve.getPointAt( 0.0 ) ), 0, 1e-5 );

		closedCloner.dispose();
		cloner.dispose();
		geo.dispose();
		mat.dispose();

	} );

	it( 'HONEYCOMB mode forms an exact equilateral hexagonal stagger lattice', () => {

		const geo = new BoxGeometry( 0.4, 0.4, 0.4 );
		const mat = new MeshStandardMaterial();
		const spacing = 2.0;
		const cloner = new Cloner( geo, mat, {
			mode: CLONER_MODES.HONEYCOMB,
			gridCount: [ 4, 1, 4 ],
			spacing: [ spacing, spacing, spacing ]
		} );

		assert.equal( cloner.count, 16 );

		const row0Col0 = cloner.getBasePosition( 0 );
		const row0Col1 = cloner.getBasePosition( 1 );
		const row1Col0 = cloner.getBasePosition( 4 );

		assertClose( row0Col1.x - row0Col0.x, spacing, 1e-6 );
		assertClose( row1Col0.x - row0Col0.x, spacing * 0.5, 1e-6 );
		assertClose( row1Col0.z - row0Col0.z, spacing * Math.sqrt( 3 ) * 0.5, 1e-5 );
		assertClose( row0Col0.distanceTo( row1Col0 ), spacing, 1e-5 );

		// Also supports count-only initialization
		const countCloner = new Cloner( geo, mat, {
			mode: CLONER_MODES.HONEYCOMB,
			count: 11,
			spacing: [ 1.0, 1.0, 1.0 ]
		} );
		assert.equal( countCloner.count, 11 );

		countCloner.dispose();
		cloner.dispose();
		geo.dispose();
		mat.dispose();

	} );

	it( 'FalloffField samples INFINITE, SPHERE, BOX, LINEAR shapes and invert accurately', () => {

		const inf = new FalloffField( { shape: FALLOFF_SHAPES.INFINITE } );
		assert.equal( inf.sample( new Vector3( 100, - 50, 20 ) ), 1 );
		inf.invert = true;
		assert.equal( inf.sample( new Vector3( 100, - 50, 20 ) ), 0 );

		const sphere = new FalloffField( {
			shape: FALLOFF_SHAPES.SPHERE,
			position: [ 1, 0, 0 ],
			size: 2.0,
			feather: 0.5
		} );
		assertClose( sphere.sample( new Vector3( 1, 0, 0 ) ), 1.0, 1e-6 );
		assertClose( sphere.sample( new Vector3( 2.0, 0, 0 ) ), 1.0, 1e-6 ); // inner core (normDist = 0.5)
		assertClose( sphere.sample( new Vector3( 2.5, 0, 0 ) ), 0.5, 1e-6 ); // mid feather (normDist = 0.75)
		assertClose( sphere.sample( new Vector3( 3.0, 0, 0 ) ), 0.0, 1e-6 ); // outer edge
		assertClose( sphere.sample( new Vector3( 5.0, 0, 0 ) ), 0.0, 1e-6 );

		sphere.invert = true;
		assertClose( sphere.sample( new Vector3( 1, 0, 0 ) ), 0.0, 1e-6 );
		assertClose( sphere.sample( new Vector3( 5, 0, 0 ) ), 1.0, 1e-6 );

		const box = new FalloffField( {
			shape: FALLOFF_SHAPES.BOX,
			position: [ 0, 0, 0 ],
			size: [ 2, 4, 2 ],
			feather: 0.5
		} );
		assertClose( box.sample( new Vector3( 0, 0, 0 ) ), 1.0, 1e-6 );
		assertClose( box.sample( new Vector3( 1.5, 0, 0 ) ), 0.5, 1e-6 ); // normDist = 0.75
		assertClose( box.sample( new Vector3( 2.5, 0, 0 ) ), 0.0, 1e-6 );
		assertClose( box.sample( new Vector3( 0, 3.0, 0 ) ), 0.5, 1e-6 ); // normDist = 3/4 = 0.75

		const linear = new FalloffField( {
			shape: FALLOFF_SHAPES.LINEAR,
			position: [ 0, 0, 0 ],
			size: 2.0,
			feather: 1.0,
			direction: [ 1, 0, 0 ]
		} );
		assertClose( linear.sample( new Vector3( - 3, 0, 0 ) ), 1.0, 1e-6 );
		assertClose( linear.sample( new Vector3( 0, 0, 0 ) ), 0.5, 1e-6 );
		assertClose( linear.sample( new Vector3( 3, 0, 0 ) ), 0.0, 1e-6 );

		linear.invert = true;
		assertClose( linear.sample( new Vector3( - 3, 0, 0 ) ), 0.0, 1e-6 );
		assertClose( linear.sample( new Vector3( 3, 0, 0 ) ), 1.0, 1e-6 );

	} );

	it( 'PlainEffector, StepEffector, and NoiseEffector are bit-for-bit deterministic across random seeks', () => {

		const geo = new BoxGeometry( 0.5, 0.5, 0.5 );
		const mat = new MeshStandardMaterial();
		const cloner = new Cloner( geo, mat, {
			mode: CLONER_MODES.GRID,
			gridCount: [ 4, 1, 4 ],
			spacing: [ 1.2, 1.2, 1.2 ],
			baseColor: 0x222222
		} );

		const plain = new PlainEffector( {
			position: [ 0, 1.5, 0 ],
			rotation: [ 0, 0.4, 0 ],
			scale: [ 0.25, 0.25, 0.25 ],
			color: 0x38bdf8,
			colorBlend: 0.5,
			falloff: new FalloffField( {
				shape: FALLOFF_SHAPES.SPHERE,
				position: [ 0, 0, 0 ],
				size: 2.5,
				feather: 0.6
			} )
		} );

		const step = new StepEffector( {
			position: [ 0, 2.0, 0 ],
			rotation: [ 0.5, 0, 0 ],
			scale: [ 0.5, 0.5, 0.5 ],
			timeOffset: 0.2,
			duration: 1.0,
			stagger: 0.08,
			easing: 'cubicOut',
			colorStart: 0x1d4ed8,
			colorEnd: 0xf97316
		} );

		const noise = new NoiseEffector( {
			positionAmp: [ 0.3, 0.8, 0.3 ],
			rotationAmp: [ 0.4, 0.6, 0.2 ],
			scaleAmp: [ 0.15, 0.15, 0.15 ],
			frequency: 0.7,
			speed: 1.2,
			seed: 4242
		} );

		cloner.addEffector( plain ).addEffector( step ).addEffector( noise );

		// Random-access seek sequence: 2.5 -> 0.2 -> 2.5
		cloner.evaluate( 2.5 );
		const snapAt25A = snapshotCloner( cloner );

		cloner.evaluate( 0.2 );
		const snapAt02 = snapshotCloner( cloner );

		cloner.evaluate( 2.5 );
		const snapAt25B = snapshotCloner( cloner );

		assertExactSnapshots( snapAt25A, snapAt25B, 'Stacked effectors seek 2.5 -> 0.2 -> 2.5' );

		// Confirm t = 0.2 and t = 2.5 actually differ
		let diffCount = 0;

		for ( let i = 0; i < snapAt25A.matrices.length; i ++ ) {

			if ( snapAt25A.matrices[ i ] !== snapAt02.matrices[ i ] ) diffCount ++;

		}

		assert.ok( diffCount > 0, 'Expected transforms to evolve between t=0.2 and t=2.5' );

		// Verify StepEffector wave ordering standalone: clone 0 leads clone 15 at mid-wave
		cloner.clearEffectors().addEffector( step );
		cloner.evaluate( 0.6 );
		const m0 = new Matrix4();
		const m15 = new Matrix4();
		const p0 = new Vector3();
		const p15 = new Vector3();
		const qTmp = new Quaternion();
		const sTmp = new Vector3();
		cloner.getInstanceMatrix( 0, m0 );
		cloner.getInstanceMatrix( 15, m15 );
		m0.decompose( p0, qTmp, sTmp );
		m15.decompose( p15, qTmp, sTmp );
		assert.ok( p0.y > p15.y + 0.5, `Expected clone 0 (y=${ p0.y }) to lead clone 15 (y=${ p15.y })` );

		// Verify removeEffector restores base state
		cloner.removeEffector( step );
		cloner.evaluate( 0.6 );
		cloner.getInstanceMatrix( 0, m0 );
		m0.decompose( p0, qTmp, sTmp );
		assertClose( p0.y, 0, 1e-6 );

		// Verify NoiseEffector seed produces distinct deterministic fields
		const noiseSeedA = new NoiseEffector( { positionAmp: [ 1, 1, 1 ], seed: 100 } );
		const noiseSeedB = new NoiseEffector( { positionAmp: [ 1, 1, 1 ], seed: 200 } );
		cloner.clearEffectors().addEffector( noiseSeedA ).evaluate( 1.0 );
		const snapSeedA = snapshotCloner( cloner );
		cloner.clearEffectors().addEffector( noiseSeedB ).evaluate( 1.0 );
		const snapSeedB = snapshotCloner( cloner );
		let seedDiff = 0;

		for ( let i = 0; i < snapSeedA.matrices.length; i ++ ) {

			if ( snapSeedA.matrices[ i ] !== snapSeedB.matrices[ i ] ) seedDiff ++;

		}

		assert.ok( seedDiff > 0, 'Different NoiseEffector seeds must yield distinct fields' );

		cloner.dispose();
		geo.dispose();
		mat.dispose();

	} );

	it( 'AudioEffector driven by a real AudioReactiveDriver synthetic WAV beat reacts & stays deterministic', () => {

		// Synthesize 2.0s mono WAV: strong 80Hz bass kick burst during [0.35s, 0.75s], silence elsewhere
		const sampleRate = 22050;
		const totalSamples = sampleRate * 2;
		const pcm = new Float32Array( totalSamples );

		for ( let i = 0; i < totalSamples; i ++ ) {

			const t = i / sampleRate;

			if ( t >= 0.35 && t <= 0.75 ) {

				const env = Math.sin( ( ( t - 0.35 ) / 0.40 ) * Math.PI );
				pcm[ i ] = Math.sin( 2 * Math.PI * 80 * t ) * env * 0.95;

			}

		}

		const wavBuffer = encodeMonoWav16( pcm, sampleRate );
		const driver = AudioReactiveDriver.fromWavBuffer( wavBuffer, { hopFps: 60, fftSize: 1024 } );

		const geo = new BoxGeometry( 0.5, 0.5, 0.5 );
		const mat = new MeshStandardMaterial();
		const cloner = new Cloner( geo, mat, {
			mode: CLONER_MODES.LINEAR,
			count: 6,
			spacing: [ 1.0, 0, 0 ],
			baseColor: 0x111111
		} );

		const audioEff = new AudioEffector( {
			driver,
			band: 'bass',
			positionAmp: [ 0, 2.0, 0 ],
			scaleAmp: [ 0.5, 1.5, 0.5 ],
			colorTarget: 0xff3366,
			colorBlend: 1.0,
			threshold: 0.05,
			sensitivity: 1.2
		} );

		cloner.addEffector( audioEff );

		// Evaluate at bass beat peak (t = 0.55s)
		cloner.evaluate( 0.55 );
		const peakSnapA = snapshotCloner( cloner );
		const mPeak = new Matrix4();
		const posPeak = new Vector3();
		const qPeak = new Quaternion();
		const sclPeak = new Vector3();
		cloner.getInstanceMatrix( 0, mPeak );
		mPeak.decompose( posPeak, qPeak, sclPeak );
		const colPeak = cloner.getInstanceColor( 0, new Color() );

		// Evaluate during silence (t = 1.50s)
		cloner.evaluate( 1.50 );
		const mSilent = new Matrix4();
		const posSilent = new Vector3();
		const qSilent = new Quaternion();
		const sclSilent = new Vector3();
		cloner.getInstanceMatrix( 0, mSilent );
		mSilent.decompose( posSilent, qSilent, sclSilent );
		const colSilent = cloner.getInstanceColor( 0, new Color() );

		assert.ok( posPeak.y > 0.8, `Expected strong Y lift on bass peak, got ${ posPeak.y }` );
		assert.ok( sclPeak.y > 1.5, `Expected strong Y scale boost on bass peak, got ${ sclPeak.y }` );
		assert.ok( colPeak.r > colSilent.r + 0.2, 'Expected color to shift toward red target on bass peak' );
		assertClose( posSilent.y, 0, 1e-5, 'Expected zero displacement during silence' );
		assertClose( sclSilent.y, 1.0, 1e-5, 'Expected unit scale during silence' );

		// Seek back to 0.55s — must be bit-for-bit identical!
		cloner.evaluate( 0.55 );
		const peakSnapB = snapshotCloner( cloner );
		assertExactSnapshots( peakSnapA, peakSnapB, 'AudioEffector seek 0.55 -> 1.50 -> 0.55' );

		cloner.dispose();
		geo.dispose();
		mat.dispose();

	} );

} );

describe( 'Phase 16 — Motion Graphic Primitives (Explainer & Broadcast)', () => {

	it( 'AnimatedSplineTube updates drawRange without geometry rebuild and aligns arrowhead to curve tangent', () => {

		const curve = new CatmullRomCurve3( [
			new Vector3( 0, 0, 0 ),
			new Vector3( 1.5, 2.0, 0.5 ),
			new Vector3( 3.5, 1.0, - 1.0 ),
			new Vector3( 5.0, 3.0, 0.0 )
		] );

		const tube = new AnimatedSplineTube( curve, {
			tubularSegments: 80,
			radius: 0.06,
			radialSegments: 10,
			arrowhead: true
		} );

		const initialGeoRef = tube.tubeGeometry;

		tube.setProgress( 0 );
		assert.equal( tube.tubeGeometry.drawRange.count, 0 );
		assert.equal( tube.tubeMesh.visible, false );
		assert.equal( tube.arrowheadMesh.visible, false );

		tube.setProgress( 0.25 );
		const count25 = tube.tubeGeometry.drawRange.count;
		tube.setProgress( 0.5 );
		const count50 = tube.tubeGeometry.drawRange.count;
		tube.setProgress( 1.0 );
		const count100 = tube.tubeGeometry.drawRange.count;

		assert.strictEqual( tube.tubeGeometry, initialGeoRef, 'TubeGeometry must never be rebuilt on setProgress' );
		assert.ok( count25 > 0 && count50 > count25 && count100 > count50 );
		assert.equal( count100, 80 * 10 * 6 );

		// Check arrowhead position and tangent orientation at p = 0.62
		tube.setProgress( 0.62 );
		assert.equal( tube.arrowheadMesh.visible, true );

		const expectedPos = curve.getPointAt( 0.62 );
		const expectedTan = curve.getTangentAt( 0.62 ).normalize();
		const arrowAxis = new Vector3( 0, 1, 0 ).applyQuaternion( tube.arrowheadMesh.quaternion );

		assertClose( tube.arrowheadMesh.position.distanceTo( expectedPos ), 0, 1e-5 );
		assertClose( arrowAxis.dot( expectedTan ), 1.0, 1e-5, 'Arrowhead +Y must align with curve tangent' );

		tube.dispose();
		assert.equal( tube.tubeGeometry, null );
		assert.equal( tube.arrowheadGeometry, null );

	} );

	it( 'ProgressArc3D sweeps drawRange smoothly with zero rebuilds and positions end-cap accurately', () => {

		const arc = new ProgressArc3D( {
			startAngle: Math.PI * 0.5,
			maxAngle: Math.PI * 2,
			innerRadius: 0.7,
			outerRadius: 1.0,
			depth: 0.16,
			segments: 96,
			showTrack: true
		} );

		const initialGeo = arc.arcGeometry;
		assert.ok( arc.trackMesh !== null );

		arc.setProgress( 0 );
		assert.equal( arc.arcGeometry.drawRange.count, 0 );
		assert.equal( arc.arcMesh.visible, false );
		assert.equal( arc.endCapMesh.visible, false );

		arc.setProgress( 0.25 );
		const r25 = arc.arcGeometry.drawRange.count;
		assert.equal( arc.endCapMesh.visible, true );
		assertClose( arc.endCapMesh.rotation.z, Math.PI * 0.5 + Math.PI * 0.5, 1e-4 );

		arc.setProgress( 0.75 );
		const r75 = arc.arcGeometry.drawRange.count;
		assertClose( arc.endCapMesh.rotation.z, Math.PI * 0.5 + Math.PI * 1.5, 1e-4 );

		arc.setProgress( 1.0 );
		const r100 = arc.arcGeometry.drawRange.count;
		assert.equal( arc.endCapMesh.visible, false, 'Full closed circle hides interior seam caps' );

		assert.strictEqual( arc.arcGeometry, initialGeo );
		assert.ok( r25 > 0 && r75 > r25 && r100 > r75 );

		// Clockwise gauge (negative maxAngle) also works cleanly
		const cwArc = new ProgressArc3D( {
			startAngle: 0,
			maxAngle: - Math.PI,
			segments: 48,
			showTrack: false
		} );
		assert.equal( cwArc.trackMesh, null );
		cwArc.setProgress( 0.5 );
		assertClose( cwArc.endCapMesh.rotation.z, - Math.PI * 0.5, 1e-4 );

		cwArc.dispose();
		arc.dispose();
		assert.equal( arc.arcGeometry, null );
		assert.equal( arc.trackGeometry, null );

	} );

	it( 'Callout3D sequences pin pop -> leader elbow draw -> card fade/scale in headless Node', () => {

		const callout = new Callout3D( {
			anchorPoint: [ 0, 0, 0 ],
			elbowPoint: [ 0.8, 0.9, 0 ],
			cardPoint: [ 2.0, 0.9, 0 ],
			title: 'TURBINE CORE',
			subtitle: '14,200 RPM'
		} );

		// Headless Node gracefully creates a valid DataTexture fallback
		assert.ok( callout.cardTexture instanceof DataTexture );

		// Reveal 0.0: everything hidden
		callout.setReveal( 0 );
		assert.equal( callout.pinMesh.visible, false );
		assert.equal( callout.leaderSeg1.visible, false );
		assert.equal( callout.leaderSeg2.visible, false );
		assert.equal( callout.cardGroup.visible, false );
		assertClose( callout.cardMaterial.opacity, 0, 1e-6 );

		// Reveal 0.15: pin popping in, leader & card still hidden
		callout.setReveal( 0.15 );
		assert.equal( callout.pinMesh.visible, true );
		assert.ok( callout.pinMesh.scale.x > 0 );
		assert.equal( callout.leaderSeg1.visible, false );
		assert.equal( callout.cardGroup.visible, false );

		// Reveal 0.45: pin full, leader actively drawing, card still hidden
		callout.setReveal( 0.45 );
		assertClose( callout.pinMesh.scale.x, 1.0, 1e-5 );
		assert.equal( callout.leaderSeg1.visible, true );
		assert.ok( callout.leaderSeg1.scale.y > 0 );
		assert.equal( callout.cardGroup.visible, false );

		// Reveal 0.80: full leader visible, card actively fading & scaling in
		callout.setReveal( 0.80 );
		assert.equal( callout.leaderSeg2.visible, true );
		assert.equal( callout.cardGroup.visible, true );
		assert.ok( callout.cardGroup.scale.x > 0 && callout.cardGroup.scale.x < 1 );
		assert.ok( callout.cardMaterial.opacity > 0 && callout.cardMaterial.opacity < callout.cardOpacity );

		// Reveal 1.0: full state
		callout.setReveal( 1.0 );
		assertClose( callout.pinMesh.scale.x, 1.0, 1e-6 );
		assertClose( callout.leaderSeg1.scale.y, callout._seg1Length, 1e-5 );
		assertClose( callout.leaderSeg2.scale.y, callout._seg2Length, 1e-5 );
		assertClose( callout.cardGroup.scale.x, 1.0, 1e-6 );
		assertClose( callout.cardMaterial.opacity, callout.cardOpacity, 1e-6 );

		// Pure-time seek back to 0.45 matches identically
		callout.setReveal( 0.45 );
		const seg1LenA = callout.leaderSeg1.scale.y;
		callout.setReveal( 1.0 );
		callout.setReveal( 0.45 );
		assert.strictEqual( callout.leaderSeg1.scale.y, seg1LenA );

		callout.dispose();
		assert.equal( callout.cardTexture, null );

	} );

	it( 'BarChart3D animates monotonic staggered height progression and disposes cleanly', () => {

		const chart = new BarChart3D( {
			values: [ 25, 50, 100, 75 ],
			labels: [ 'Q1', 'Q2', 'Q3', 'Q4' ],
			colors: [ 0x38bdf8, 0x818cf8, 0x34d399, 0xfbbf24 ],
			width: 6.0,
			depth: 0.8,
			maxHeight: 4.0,
			barGap: 0.25,
			basePlate: true,
			stagger: 0.1
		} );

		assert.equal( chart.bars.length, 4 );
		assert.ok( chart.basePlateMesh !== null );
		assert.equal( chart.bars[ 2 ].userData.label, 'Q3' );

		// Monotonic height progression across timeline samples
		const samples = [ 0.0, 0.15, 0.35, 0.6, 0.9, 1.2, 1.8 ];
		const prev = [ - 1, - 1, - 1, - 1 ];

		for ( const t of samples ) {

			chart.evaluate( t, 1.2 );

			for ( let i = 0; i < 4; i ++ ) {

				const h = chart.bars[ i ].scale.y;
				assert.ok( h >= prev[ i ] - 1e-7, `Bar ${ i } decreased at t=${ t }: ${ h } < ${ prev[ i ] }` );
				prev[ i ] = h;

			}

		}

		// At t = 0 all bars are height 0
		chart.evaluate( 0, 1.2 );

		for ( let i = 0; i < 4; i ++ ) {

			assertClose( chart.bars[ i ].scale.y, 0, 1e-6 );
			assert.equal( chart.bars[ i ].visible, false );

		}

		// Mid-animation stagger: bar 0 is strictly further through its fraction than bar 3
		chart.evaluate( 0.35, 1.2 );
		const frac0 = chart.getBarHeight( 0 ) / 1.0; // targetHeight = 1.0
		const frac3 = chart.getBarHeight( 3 ) / 3.0; // targetHeight = 3.0
		assert.ok( frac0 > frac3, `Expected bar 0 fraction (${ frac0 }) > bar 3 fraction (${ frac3 })` );

		// At completion all bars reach exact proportional target heights
		chart.evaluate( 2.0, 1.2 );
		assertClose( chart.bars[ 0 ].scale.y, 1.0, 1e-5 );
		assertClose( chart.bars[ 1 ].scale.y, 2.0, 1e-5 );
		assertClose( chart.bars[ 2 ].scale.y, 4.0, 1e-5 );
		assertClose( chart.bars[ 3 ].scale.y, 3.0, 1e-5 );

		// Random-access seek determinism
		chart.evaluate( 0.55, 1.2 );
		const midA = Array.from( chart.barHeights );
		chart.evaluate( 0.0, 1.2 );
		chart.evaluate( 0.55, 1.2 );
		assert.deepEqual( Array.from( chart.barHeights ), midA );

		chart.dispose();
		assert.equal( chart.bars.length, 0 );
		assert.equal( chart._barGeometry, null );
		assert.equal( chart._basePlateGeometry, null );

	} );

} );
