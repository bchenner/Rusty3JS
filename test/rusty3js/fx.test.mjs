import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	AdditiveBlending,
	BoxGeometry,
	InstancedMesh,
	Matrix4,
	MeshBasicMaterial,
	NormalBlending,
	PerspectiveCamera,
	Quaternion,
	Vector3
} from 'three';

import {
	DeterministicParticles,
	PARTICLE_PRESETS,
	AudioReactiveDriver,
	parseWavBuffer,
	analyzePCMToEnvelope
} from '../../examples/jsm/fx/FX.js';

function assertClose( actual, expected, eps = 1e-5, message = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, eps=${ eps }`
	);

}

/**
 * Writes an ASCII string into a DataView at `offset`.
 *
 * @param {DataView} view - Target DataView.
 * @param {number} offset - Byte offset.
 * @param {string} text - ASCII characters.
 */
function writeAscii( view, offset, text ) {

	for ( let i = 0; i < text.length; i ++ ) {

		view.setUint8( offset + i, text.charCodeAt( i ) );

	}

}

/**
 * Synthesizes an in-memory standard RIFF/WAVE ArrayBuffer from per-channel Float32 sample arrays.
 * Supports 8-bit unsigned PCM, 16-bit signed PCM, 24-bit signed PCM, and 32-bit IEEE float,
 * plus an optional extra `JUNK` chunk to verify RIFF chunk skipping and alignment.
 *
 * @param {Array<Float32Array>} channels - Array of equal-length channel arrays in `[-1, 1]`.
 * @param {Object} [options={}] - WAV encoding parameters.
 * @return {ArrayBuffer} Valid WAV file bytes.
 */
function encodeWav( channels, options = {} ) {

	const sampleRate = options.sampleRate || 44100;
	const bitsPerSample = options.bitsPerSample || 16;
	const isFloat = Boolean( options.isFloat );
	const includeJunkChunk = Boolean( options.includeJunkChunk );

	const numChannels = channels.length;
	const numFrames = channels[ 0 ].length;
	const bytesPerSample = bitsPerSample >> 3;
	const blockAlign = numChannels * bytesPerSample;
	const byteRate = sampleRate * blockAlign;
	const dataSize = numFrames * blockAlign;
	const dataPad = dataSize & 1;

	const junkPayloadSize = includeJunkChunk ? 5 : 0; // Intentionally odd to test RIFF even-byte padding
	const junkChunkSize = includeJunkChunk ? 8 + junkPayloadSize + ( junkPayloadSize & 1 ) : 0;

	const totalSize = 12 + 24 + junkChunkSize + 8 + dataSize + dataPad;
	const buffer = new ArrayBuffer( totalSize );
	const view = new DataView( buffer );

	// RIFF header
	writeAscii( view, 0, 'RIFF' );
	view.setUint32( 4, totalSize - 8, true );
	writeAscii( view, 8, 'WAVE' );

	// fmt chunk
	let offset = 12;
	writeAscii( view, offset, 'fmt ' );
	view.setUint32( offset + 4, 16, true );
	view.setUint16( offset + 8, isFloat ? 3 : 1, true );
	view.setUint16( offset + 10, numChannels, true );
	view.setUint32( offset + 12, sampleRate, true );
	view.setUint32( offset + 16, byteRate, true );
	view.setUint16( offset + 20, blockAlign, true );
	view.setUint16( offset + 22, bitsPerSample, true );
	offset += 24;

	if ( includeJunkChunk ) {

		writeAscii( view, offset, 'JUNK' );
		view.setUint32( offset + 4, junkPayloadSize, true );
		offset += junkChunkSize;

	}

	// data chunk
	writeAscii( view, offset, 'data' );
	view.setUint32( offset + 4, dataSize, true );
	offset += 8;

	for ( let i = 0; i < numFrames; i ++ ) {

		for ( let ch = 0; ch < numChannels; ch ++ ) {

			const clamped = Math.max( - 1, Math.min( 1, channels[ ch ][ i ] ) );

			if ( isFloat && bitsPerSample === 32 ) {

				view.setFloat32( offset, clamped, true );

			} else if ( bitsPerSample === 8 ) {

				const u8 = Math.max( 0, Math.min( 255, Math.round( clamped * 128 + 128 ) ) );
				view.setUint8( offset, u8 );

			} else if ( bitsPerSample === 16 ) {

				const i16 = Math.max( - 32768, Math.min( 32767, Math.round( clamped * 32767 ) ) );
				view.setInt16( offset, i16, true );

			} else if ( bitsPerSample === 24 ) {

				const i24 = Math.max( - 8388608, Math.min( 8388607, Math.round( clamped * 8388607 ) ) );
				view.setUint8( offset, i24 & 0xff );
				view.setUint8( offset + 1, ( i24 >> 8 ) & 0xff );
				view.setUint8( offset + 2, ( i24 >> 16 ) & 0xff );

			}

			offset += bytesPerSample;

		}

	}

	return buffer;

}

/**
 * Generates a mono sine wave Float32Array.
 *
 * @param {number} freqHz - Sine frequency in Hz.
 * @param {number} durationSec - Duration in seconds.
 * @param {number} [sampleRate=44100] - Sample rate in Hz.
 * @param {number} [amplitude=0.8] - Peak amplitude.
 * @return {Float32Array} Synthesized PCM samples.
 */
function makeSineSamples( freqHz, durationSec, sampleRate = 44100, amplitude = 0.8 ) {

	const count = Math.round( durationSec * sampleRate );
	const out = new Float32Array( count );
	const omega = 2 * Math.PI * freqHz / sampleRate;

	for ( let i = 0; i < count; i ++ ) {

		out[ i ] = amplitude * Math.sin( omega * i );

	}

	return out;

}

describe( 'FX Barrel Exports', () => {

	it( 'exports all DeterministicParticles and AudioReactiveDriver symbols cleanly', () => {

		assert.strictEqual( typeof DeterministicParticles, 'function' );
		assert.strictEqual( typeof PARTICLE_PRESETS, 'object' );
		assert.strictEqual( typeof AudioReactiveDriver, 'function' );
		assert.strictEqual( typeof parseWavBuffer, 'function' );
		assert.strictEqual( typeof analyzePCMToEnvelope, 'function' );

	} );

} );

describe( 'DeterministicParticles & PARTICLE_PRESETS', () => {

	const EXPECTED_PRESETS = [
		'DUST_MOTES',
		'RAIN_STREAKS',
		'SNOW_FLURRIES',
		'EMBERS_SPARKS',
		'FIREFLIES',
		'COMIC_SPEED_LINES'
	];

	it( 'defines all 6 deeply frozen cinema FX presets with calibrated signatures', () => {

		assert.deepStrictEqual( Object.keys( PARTICLE_PRESETS ), EXPECTED_PRESETS );
		assert.strictEqual( Object.isFrozen( PARTICLE_PRESETS ), true );

		for ( const key of EXPECTED_PRESETS ) {

			const preset = PARTICLE_PRESETS[ key ];
			assert.strictEqual( preset.name, key );
			assert.strictEqual( Object.isFrozen( preset ), true );
			assert.strictEqual( Object.isFrozen( preset.bounds ), true );
			assert.strictEqual( Object.isFrozen( preset.palette ), true );

			const fx = new DeterministicParticles( { preset: key, count: 48, seed: 42 } );
			assert.strictEqual( fx.isDeterministicParticles, true );
			assert.strictEqual( fx.presetName, key );
			assert.ok( fx.mesh instanceof InstancedMesh );
			assert.strictEqual( fx.mesh.count, 48 );
			assert.strictEqual( fx.mesh.castShadow, false );
			assert.strictEqual( fx.mesh.frustumCulled, false );
			assert.ok( fx.mesh.instanceColor !== null, `${ key } should populate instanceColor` );
			assert.strictEqual( fx.mesh.instanceColor.count, 48 );

			fx.evaluate( 1.25 );
			fx.dispose();

		}

		// Verify signature aesthetic calibration
		assert.strictEqual( PARTICLE_PRESETS.DUST_MOTES.velocityStretch, false );
		assert.strictEqual( PARTICLE_PRESETS.DUST_MOTES.blending, AdditiveBlending );
		assert.strictEqual( PARTICLE_PRESETS.RAIN_STREAKS.velocityStretch, true );
		assert.ok( PARTICLE_PRESETS.RAIN_STREAKS.velocity[ 1 ] < - 10 );
		assert.strictEqual( PARTICLE_PRESETS.SNOW_FLURRIES.blending, NormalBlending );
		assert.ok( PARTICLE_PRESETS.SNOW_FLURRIES.spinSpeed > 1 );
		assert.strictEqual( PARTICLE_PRESETS.EMBERS_SPARKS.lifespanFade, true );
		assert.ok( PARTICLE_PRESETS.EMBERS_SPARKS.velocity[ 1 ] > 1 );
		assert.ok( PARTICLE_PRESETS.FIREFLIES.pulseAmount >= 0.7 );
		assert.strictEqual( PARTICLE_PRESETS.COMIC_SPEED_LINES.velocityStretch, true );
		assert.strictEqual( PARTICLE_PRESETS.COMIC_SPEED_LINES.radialMode, true );
		assert.ok( Math.abs( PARTICLE_PRESETS.COMIC_SPEED_LINES.velocity[ 2 ] ) >= 15 );

	} );

	it( 'throws a descriptive error on unknown preset names', () => {

		assert.throws(
			() => new DeterministicParticles( { preset: 'NON_EXISTENT_FX' } ),
			/Unknown preset/
		);

	} );

	it( 'guarantees exact bit-for-bit determinism across random forward/backward seeks and seeds', () => {

		const fx = new DeterministicParticles( {
			preset: 'EMBERS_SPARKS',
			count: 120,
			seed: 2026
		} );

		// Evaluate at t = 2.7 and capture exact IEEE-754 bit pattern
		fx.evaluate( 2.7 );
		const snapA = new Float32Array( fx.mesh.instanceMatrix.array );
		const bitsA = new Uint32Array( snapA.buffer );

		// Jump backward to t = 0.3 and verify matrices actually changed
		fx.evaluate( 0.3 );
		const snapB = new Float32Array( fx.mesh.instanceMatrix.array );
		let diffCount = 0;

		for ( let i = 0; i < snapA.length; i ++ ) {

			if ( snapA[ i ] !== snapB[ i ] ) diffCount ++;

		}

		assert.ok( diffCount > 500, 'Seeking to a different timestamp must change particle transforms' );

		// Jump far forward and negative, then return to t = 2.7
		fx.evaluate( 48.125 );
		fx.evaluate( - 3.5 );
		fx.evaluate( 2.7 );

		const snapA2 = new Float32Array( fx.mesh.instanceMatrix.array );
		const bitsA2 = new Uint32Array( snapA2.buffer );

		assert.deepStrictEqual( bitsA2, bitsA, 'Returning to t = 2.7 must be bit-for-bit identical' );

		// Second independent instance with same seed produces identical bits
		const fxSame = new DeterministicParticles( {
			preset: 'EMBERS_SPARKS',
			count: 120,
			seed: 2026
		} );
		fxSame.evaluate( 2.7 );
		const bitsSame = new Uint32Array( new Float32Array( fxSame.mesh.instanceMatrix.array ).buffer );
		assert.deepStrictEqual( bitsSame, bitsA );

		// Different seed produces distinct matrices
		const fxDiff = new DeterministicParticles( {
			preset: 'EMBERS_SPARKS',
			count: 120,
			seed: 9999
		} );
		fxDiff.evaluate( 2.7 );
		let seedDiffs = 0;

		for ( let i = 0; i < snapA.length; i ++ ) {

			if ( snapA[ i ] !== fxDiff.mesh.instanceMatrix.array[ i ] ) seedDiffs ++;

		}

		assert.ok( seedDiffs > 500 );

		fx.dispose();
		fxSame.dispose();
		fxDiff.dispose();

	} );

	it( 'aligns velocityStretch local +Y strictly with analytical velocity v(t) and stretches with speed', () => {

		const fx = new DeterministicParticles( {
			preset: 'RAIN_STREAKS',
			count: 64,
			seed: 77,
			turbulence: 0.35,
			velocityStretch: true,
			stretchFactor: 1.5
		} );

		const t = 1.6;
		const h = 1e-4;
		fx.evaluate( t );

		const mat = new Matrix4();
		const pos = new Vector3();
		const quat = new Quaternion();
		const scale = new Vector3();
		const localY = new Vector3();
		const expectedDir = new Vector3();

		let verifiedAnalyticalDerivative = 0;

		for ( let i = 0; i < fx.count; i ++ ) {

			const st = fx.getParticleState( i, t );
			fx.mesh.getMatrixAt( i, mat );
			mat.decompose( pos, quat, scale );

			// Check local +Y column aligns strictly with normalize(velocity)
			localY.set( 0, 1, 0 ).applyQuaternion( quat ).normalize();
			expectedDir.copy( st.velocity ).normalize();
			const dot = localY.dot( expectedDir );
			assert.ok( dot > 0.9999, `Particle ${ i } local Y dot velocity = ${ dot }` );

			// Verify scaleY > scaleX when visible and moving fast
			if ( st.fade > 0.1 ) {

				assert.ok( scale.y > scale.x * 5, 'Fast rain streaks must stretch along Y' );

			}

			// Verify analytical velocity equals central finite difference away from wrap seams
			const stPrev = fx.getParticleState( i, t - h );
			const stNext = fx.getParticleState( i, t + h );
			const dx = stNext.position.x - stPrev.position.x;
			const dy = stNext.position.y - stPrev.position.y;
			const dz = stNext.position.z - stPrev.position.z;

			if ( Math.abs( dx ) < 1 && Math.abs( dy ) < 1 && Math.abs( dz ) < 1 ) {

				assertClose( dx / ( 2 * h ), st.velocity.x, 1e-2, 'dX/dt matches analytical vx' );
				assertClose( dy / ( 2 * h ), st.velocity.y, 1e-2, 'dY/dt matches analytical vy' );
				assertClose( dz / ( 2 * h ), st.velocity.z, 1e-2, 'dZ/dt matches analytical vz' );
				verifiedAnalyticalDerivative ++;

			}

		}

		assert.ok( verifiedAnalyticalDerivative >= 40 );

		// With camera passed, cylindrical billboarding still preserves exact local +Y === normalize(velocity)
		const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
		camera.position.set( 4, 3, 9 );
		camera.lookAt( 0, 4, 0 );
		fx.evaluate( t, camera );

		for ( let i = 0; i < 16; i ++ ) {

			const st = fx.getParticleState( i, t );
			fx.mesh.getMatrixAt( i, mat );
			mat.decompose( pos, quat, scale );
			localY.set( 0, 1, 0 ).applyQuaternion( quat ).normalize();
			expectedDir.copy( st.velocity ).normalize();
			assert.ok( localY.dot( expectedDir ) > 0.9999 );

		}

		// Doubling stretchFactor increases stretched length
		const fxLong = new DeterministicParticles( {
			preset: 'RAIN_STREAKS',
			count: 64,
			seed: 77,
			turbulence: 0.35,
			velocityStretch: true,
			stretchFactor: 3.0
		} );
		const stShort = fx.getParticleState( 3, t );
		const stLong = fxLong.getParticleState( 3, t );
		assert.ok( stLong.scale.y > stShort.scale.y * 1.8 );

		fx.dispose();
		fxLong.dispose();

	} );

	it( 'billboards toward camera.quaternion when !velocityStretch and camera is provided', () => {

		const fx = new DeterministicParticles( {
			preset: 'DUST_MOTES',
			count: 16,
			seed: 12
		} );

		const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
		camera.position.set( 5, 3, 6 );
		camera.lookAt( 0, 2, 0 );
		camera.updateMatrixWorld();

		fx.evaluate( 1.0, camera );

		const mat = new Matrix4();
		const pos = new Vector3();
		const quat = new Quaternion();
		const scale = new Vector3();
		const camQuat = new Quaternion();
		camera.getWorldQuaternion( camQuat );

		for ( let i = 0; i < fx.count; i ++ ) {

			fx.mesh.getMatrixAt( i, mat );
			mat.decompose( pos, quat, scale );
			assert.ok( Math.abs( quat.dot( camQuat ) ) > 0.9999 );

		}

		fx.dispose();

	} );

	it( 'keeps all particles strictly within bounds, supports setBounds, and fades near seams', () => {

		const bounds = { min: [ - 4, 1, - 3 ], max: [ 4, 7, 5 ] };
		const fx = new DeterministicParticles( {
			preset: 'SNOW_FLURRIES',
			count: 100,
			bounds,
			seed: 515
		} );

		const timestamps = [ - 12.4, 0, 0.75, 5.2, 123.45 ];

		for ( const t of timestamps ) {

			for ( let i = 0; i < fx.count; i ++ ) {

				const st = fx.getParticleState( i, t );
				assert.ok( st.position.x >= bounds.min[ 0 ] && st.position.x <= bounds.max[ 0 ] );
				assert.ok( st.position.y >= bounds.min[ 1 ] && st.position.y <= bounds.max[ 1 ] );
				assert.ok( st.position.z >= bounds.min[ 2 ] && st.position.z <= bounds.max[ 2 ] );

			}

		}

		// Update bounds dynamically
		fx.setBounds( [ 10, 20, 30 ], [ 14, 24, 34 ] );
		assert.deepStrictEqual( fx.bounds.min, [ 10, 20, 30 ] );
		assert.deepStrictEqual( fx.bounds.max, [ 14, 24, 34 ] );
		assertClose( fx.mesh.boundingBox.min.x, 10 );
		assertClose( fx.mesh.boundingBox.max.z, 34 );

		for ( let i = 0; i < fx.count; i ++ ) {

			const st = fx.getParticleState( i, 3.3 );
			assert.ok( st.position.x >= 10 && st.position.x <= 14 );
			assert.ok( st.position.y >= 20 && st.position.y <= 24 );
			assert.ok( st.position.z >= 30 && st.position.z <= 34 );

		}

		// Verify edge wrap smooth fade drops scale to near-zero right at seam
		const seamFx = new DeterministicParticles( {
			preset: 'RAIN_STREAKS',
			count: 1,
			bounds: { min: [ 0, 0, 0 ], max: [ 10, 10, 10 ] },
			velocity: [ 0, 1, 0 ],
			turbulence: 0,
			edgeFade: 0.15,
			seed: 1
		} );

		// Find time when particle 0 is right near y = 0 seam vs center y = 5
		const st0 = seamFx.getParticleState( 0, 0 );
		const vy = st0.velocity.y;
		const timeToSeam = - st0.position.y / vy;
		const timeToCenter = ( 5 - st0.position.y ) / vy;

		const atSeam = seamFx.getParticleState( 0, timeToSeam + 1e-4 );
		const atCenter = seamFx.getParticleState( 0, timeToCenter );

		assert.ok( atSeam.fade < 0.01, `Fade near seam should approach 0 (got ${ atSeam.fade })` );
		assertClose( atCenter.fade, 1.0, 1e-4, 'Fade at volume interior should be 1' );

		fx.dispose();
		seamFx.dispose();

	} );

	it( 'applies setWind deterministically to particle velocity and positions', () => {

		const fx = new DeterministicParticles( {
			preset: 'DUST_MOTES',
			count: 20,
			seed: 88,
			turbulence: 0
		} );

		const before = fx.getParticleState( 5, 2.0 );
		fx.setWind( 3.5, - 0.5, 1.25 );
		const after = fx.getParticleState( 5, 2.0 );

		assertClose( after.velocity.x - before.velocity.x, 3.5, 1e-5 );
		assertClose( after.velocity.y - before.velocity.y, - 0.5, 1e-5 );
		assertClose( after.velocity.z - before.velocity.z, 1.25, 1e-5 );
		assert.ok( ! after.position.equals( before.position ) );

		// Resetting wind returns exact original state
		fx.setWind( 0, 0, 0 );
		const restored = fx.getParticleState( 5, 2.0 );
		assertClose( restored.position.x, before.position.x, 1e-6 );
		assertClose( restored.position.y, before.position.y, 1e-6 );
		assertClose( restored.position.z, before.position.z, 1e-6 );

		fx.dispose();

	} );

	it( 'disposes owned resources cleanly without disposing user-provided geometry/material', () => {

		const customGeo = new BoxGeometry( 0.1, 0.1, 0.1 );
		const customMat = new MeshBasicMaterial( { color: 0xff0000 } );
		let geoDisposed = 0;
		let matDisposed = 0;
		customGeo.addEventListener( 'dispose', () => geoDisposed ++ );
		customMat.addEventListener( 'dispose', () => matDisposed ++ );

		const fxCustom = new DeterministicParticles( {
			count: 10,
			geometry: customGeo,
			material: customMat
		} );
		fxCustom.dispose();

		assert.strictEqual( geoDisposed, 0, 'User geometry must not be disposed by particle system' );
		assert.strictEqual( matDisposed, 0, 'User material must not be disposed by particle system' );
		customGeo.dispose();
		customMat.dispose();

		// Owned defaults ARE disposed
		const fxOwned = new DeterministicParticles( { count: 10 } );
		let ownedGeoDisposed = 0;
		let ownedMatDisposed = 0;
		fxOwned.mesh.geometry.addEventListener( 'dispose', () => ownedGeoDisposed ++ );
		fxOwned.mesh.material.addEventListener( 'dispose', () => ownedMatDisposed ++ );

		fxOwned.dispose();
		assert.strictEqual( ownedGeoDisposed, 1 );
		assert.strictEqual( ownedMatDisposed, 1 );

	} );

} );

describe( 'parseWavBuffer', () => {

	it( 'accurately decodes 16-bit signed PCM mono WAV and skips extra RIFF chunks', () => {

		const sampleRate = 44100;
		const src = makeSineSamples( 440, 0.25, sampleRate, 0.75 );
		const wavBuffer = encodeWav( [ src ], {
			sampleRate,
			bitsPerSample: 16,
			includeJunkChunk: true
		} );

		const decoded = parseWavBuffer( wavBuffer );
		assert.strictEqual( decoded.sampleRate, sampleRate );
		assert.strictEqual( decoded.numChannels, 1 );
		assert.strictEqual( decoded.bitsPerSample, 16 );
		assertClose( decoded.duration, 0.25, 1e-4 );
		assert.strictEqual( decoded.samples.length, src.length );

		for ( let i = 0; i < 200; i ++ ) {

			assertClose( decoded.samples[ i ], src[ i ], 1e-4 );

		}

	} );

	it( 'accurately decodes 32-bit IEEE float, 24-bit PCM, and 8-bit unsigned PCM WAVs', () => {

		const sampleRate = 48000;
		const src = makeSineSamples( 1000, 0.05, sampleRate, 0.9 );

		// 32-bit IEEE float
		const wav32f = encodeWav( [ src ], { sampleRate, bitsPerSample: 32, isFloat: true } );
		const dec32f = parseWavBuffer( wav32f );
		assert.strictEqual( dec32f.bitsPerSample, 32 );
		for ( let i = 0; i < 100; i ++ ) {

			assertClose( dec32f.samples[ i ], src[ i ], 1e-6 );

		}

		// 24-bit signed PCM
		const wav24 = encodeWav( [ src ], { sampleRate, bitsPerSample: 24 } );
		const dec24 = parseWavBuffer( wav24 );
		assert.strictEqual( dec24.bitsPerSample, 24 );
		for ( let i = 0; i < 100; i ++ ) {

			assertClose( dec24.samples[ i ], src[ i ], 1e-5 );

		}

		// 8-bit unsigned PCM
		const wav8 = encodeWav( [ src ], { sampleRate, bitsPerSample: 8 } );
		const dec8 = parseWavBuffer( wav8 );
		assert.strictEqual( dec8.bitsPerSample, 8 );
		for ( let i = 0; i < 100; i ++ ) {

			assertClose( dec8.samples[ i ], src[ i ], 0.02 );

		}

	} );

	it( 'cleanly downmixes stereo WAV to mono and handles Uint8Array slices with non-zero byteOffset', () => {

		const left = new Float32Array( [ 0.8, 1.0, - 0.6, 0.0 ] );
		const right = new Float32Array( [ - 0.2, - 1.0, - 0.2, 0.4 ] );
		const wavBuffer = encodeWav( [ left, right ], { sampleRate: 22050, bitsPerSample: 32, isFloat: true } );

		// Wrap inside a larger Uint8Array with leading padding so byteOffset > 0
		const padded = new Uint8Array( wavBuffer.byteLength + 16 );
		padded.set( new Uint8Array( wavBuffer ), 11 );
		const sliced = padded.subarray( 11, 11 + wavBuffer.byteLength );

		const decoded = parseWavBuffer( sliced );
		assert.strictEqual( decoded.numChannels, 2 );
		assert.strictEqual( decoded.samples.length, 4 );
		assertClose( decoded.samples[ 0 ], 0.3, 1e-6 );
		assertClose( decoded.samples[ 1 ], 0.0, 1e-6 );
		assertClose( decoded.samples[ 2 ], - 0.4, 1e-6 );
		assertClose( decoded.samples[ 3 ], 0.2, 1e-6 );

	} );

	it( 'throws descriptive errors on invalid, truncated, or unsupported WAV buffers', () => {

		assert.throws( () => parseWavBuffer( null ), /Expected an ArrayBuffer/ );
		assert.throws( () => parseWavBuffer( new Uint8Array( 4 ) ), /Buffer too small/ );

		const badHeader = new Uint8Array( 44 );
		badHeader.set( [ 0x4f, 0x67, 0x67, 0x53 ] ); // 'OggS'
		assert.throws( () => parseWavBuffer( badHeader ), /Invalid WAV header/ );

		// Valid RIFF/WAVE header with unsupported ADPCM format (code 2)
		const wavValid = encodeWav( [ new Float32Array( 16 ) ], { bitsPerSample: 16 } );
		const dv = new DataView( wavValid );
		dv.setUint16( 20, 2, true );
		assert.throws( () => parseWavBuffer( wavValid ), /Unsupported WAV format/ );

	} );

} );

describe( 'analyzePCMToEnvelope & AudioReactiveDriver', () => {

	it( 'achieves mathematically accurate bass (100 Hz), mid (1000 Hz), and treble (5000 Hz) band separation', () => {

		const sampleRate = 44100;
		const duration = 0.5;

		// 100 Hz Bass WAV
		const bassWav = encodeWav( [ makeSineSamples( 100, duration, sampleRate, 0.8 ) ], { sampleRate, bitsPerSample: 16 } );
		const bassDriver = AudioReactiveDriver.fromWavBuffer( bassWav, { hopFps: 60, fftSize: 1024 } );
		const bassMidSample = bassDriver.evaluate( 0.25 );

		assert.ok( bassMidSample.bass > 0.85, `100 Hz should dominate bass (got ${ bassMidSample.bass })` );
		assert.ok( bassMidSample.bass > bassMidSample.mid * 10, `100 Hz bass (${ bassMidSample.bass }) >> mid (${ bassMidSample.mid })` );
		assert.ok( bassMidSample.bass > bassMidSample.treble * 50, `100 Hz bass (${ bassMidSample.bass }) >> treble (${ bassMidSample.treble })` );

		// 1000 Hz Mid WAV
		const midWav = encodeWav( [ makeSineSamples( 1000, duration, sampleRate, 0.8 ) ], { sampleRate, bitsPerSample: 16 } );
		const midDriver = AudioReactiveDriver.fromWavBuffer( midWav, { hopFps: 60, fftSize: 1024 } );
		const midSample = midDriver.evaluate( 0.25 );

		assert.ok( midSample.mid > 0.85, `1000 Hz should dominate mid (got ${ midSample.mid })` );
		assert.ok( midSample.mid > midSample.bass * 10, `1000 Hz mid (${ midSample.mid }) >> bass (${ midSample.bass })` );
		assert.ok( midSample.mid > midSample.treble * 10, `1000 Hz mid (${ midSample.mid }) >> treble (${ midSample.treble })` );

		// 5000 Hz Treble WAV
		const trebleWav = encodeWav( [ makeSineSamples( 5000, duration, sampleRate, 0.8 ) ], { sampleRate, bitsPerSample: 16 } );
		const trebleDriver = AudioReactiveDriver.fromWavBuffer( trebleWav, { hopFps: 60, fftSize: 1024 } );
		const trebleSample = trebleDriver.evaluate( 0.25 );

		assert.ok( trebleSample.treble > 0.85, `5000 Hz should dominate treble (got ${ trebleSample.treble })` );
		assert.ok( trebleSample.treble > trebleSample.bass * 50, `5000 Hz treble (${ trebleSample.treble }) >> bass (${ trebleSample.bass })` );
		assert.ok( trebleSample.treble > trebleSample.mid * 10, `5000 Hz treble (${ trebleSample.treble }) >> mid (${ trebleSample.mid })` );

	} );

	it( 'detects percussive beat onset transients and gates silence cleanly with speechGate', () => {

		const sampleRate = 44100;
		const duration = 1.5;
		const totalSamples = Math.round( duration * sampleRate );
		const pcm = new Float32Array( totalSamples );

		// 0.00s - 0.35s: pure silence
		// 0.40s: sharp percussive broadband beat click (~20 ms exponentially decaying burst)
		const clickStart = Math.round( 0.40 * sampleRate );
		const clickLen = Math.round( 0.025 * sampleRate );

		for ( let i = 0; i < clickLen; i ++ ) {

			const env = Math.exp( - i / ( 0.004 * sampleRate ) );
			const tone = Math.sin( 2 * Math.PI * 180 * i / sampleRate )
				+ 0.7 * Math.sin( 2 * Math.PI * 1200 * i / sampleRate )
				+ 0.5 * Math.sin( 2 * Math.PI * 4200 * i / sampleRate );
			pcm[ clickStart + i ] = Math.max( - 1, Math.min( 1, 0.6 * env * tone ) );

		}

		// 0.60s - 0.90s: pure silence
		// 1.00s - 1.35s: sustained voice-band tone (600 Hz, amplitude 0.7)
		const voiceStart = Math.round( 1.00 * sampleRate );
		const voiceEnd = Math.round( 1.35 * sampleRate );

		for ( let i = voiceStart; i < voiceEnd; i ++ ) {

			pcm[ i ] = 0.7 * Math.sin( 2 * Math.PI * 600 * ( i - voiceStart ) / sampleRate );

		}

		const wav = encodeWav( [ pcm ], { sampleRate, bitsPerSample: 16 } );
		const driver = AudioReactiveDriver.fromWavBuffer( wav, {
			hopFps: 60,
			fftSize: 1024,
			speechThreshold: 0.08
		} );

		// Silence region (t = 0.15s and t = 0.75s)
		const silenceEarly = driver.evaluate( 0.15 );
		const silenceMid = driver.evaluate( 0.75 );
		assertClose( silenceEarly.rms, 0, 1e-6 );
		assertClose( silenceEarly.onset, 0, 1e-6 );
		assertClose( silenceEarly.speechGate, 0, 1e-6 );
		assertClose( silenceMid.rms, 0, 1e-6 );
		assertClose( silenceMid.speechGate, 0, 1e-6 );

		// Onset spike around beat click (t = 0.39s - 0.43s)
		let maxClickOnset = 0;

		for ( let t = 0.38; t <= 0.44; t += 0.005 ) {

			const s = driver.evaluate( t );
			if ( s.onset > maxClickOnset ) maxClickOnset = s.onset;

		}

		assert.ok( maxClickOnset > 0.75, `Beat transient should produce sharp onset spike (got ${ maxClickOnset })` );

		// Sustained speech region (t = 1.15s)
		const activeSpeech = driver.evaluate( 1.15 );
		assert.ok( activeSpeech.rms > 0.4 );
		assertClose( activeSpeech.speechGate, 1.0, 1e-4 );

	} );

	it( 'supports random-access determinism, linear interpolation, driveProperty, and JSON round-trip', () => {

		const envelope = {
			fps: 10,
			duration: 0.3,
			frameCount: 4,
			frames: {
				rms: new Float32Array( [ 0.0, 0.4, 0.8, 0.2 ] ),
				peak: new Float32Array( [ 0.0, 0.5, 1.0, 0.3 ] ),
				bass: new Float32Array( [ 0.2, 0.6, 1.0, 0.4 ] ),
				mid: new Float32Array( [ 0.1, 0.3, 0.5, 0.1 ] ),
				treble: new Float32Array( [ 0.0, 0.2, 0.4, 0.0 ] ),
				onset: new Float32Array( [ 0.0, 1.0, 0.0, 0.0 ] ),
				speechGate: new Float32Array( [ 0.0, 0.5, 1.0, 0.0 ] )
			}
		};

		const driver = new AudioReactiveDriver( envelope );

		// Linear interpolation at exact midpoint between frame 1 (t=0.1) and frame 2 (t=0.2)
		const mid = driver.evaluate( 0.15 );
		assertClose( mid.rms, 0.6, 1e-6 );
		assertClose( mid.peak, 0.75, 1e-6 );
		assertClose( mid.bass, 0.8, 1e-6 );
		assertClose( mid.onset, 0.5, 1e-6 );
		assertClose( mid.speechGate, 0.75, 1e-6 );
		assertClose( mid.timeSeconds, 0.15, 1e-6 );

		// Clamping outside [0, duration]
		const beforeStart = driver.evaluate( - 5.0 );
		assertClose( beforeStart.timeSeconds, 0, 1e-6 );
		assertClose( beforeStart.bass, 0.2, 1e-6 );

		const pastEnd = driver.evaluate( 99.0 );
		assertClose( pastEnd.timeSeconds, 0.3, 1e-6 );
		assertClose( pastEnd.bass, 0.4, 1e-6 );

		// Random seeks reproduce exact values
		assert.deepStrictEqual( driver.evaluate( 0.15 ), mid );

		// driveProperty with linear, gamma curve, and inverted output range
		assertClose( driver.driveProperty( 0.15, 'bass', 1.0, 5.0, 1.0 ), 1.0 + 4.0 * 0.8, 1e-5 );
		assertClose( driver.driveProperty( 0.15, 'bass', 0.0, 10.0, 2.0 ), 10.0 * ( 0.8 * 0.8 ), 1e-5 );
		assertClose( driver.driveProperty( 0.15, 'onset', 100.0, 50.0, 1.0 ), 75.0, 1e-5 );

		assert.throws(
			() => driver.driveProperty( 0.1, 'nonexistentBand', 0, 1 ),
			/Unknown band/
		);

		// toJSON() / fromJSON() round-trip via JSON.stringify
		const jsonString = JSON.stringify( driver.toJSON() );
		const restored = AudioReactiveDriver.fromJSON( jsonString );

		assert.strictEqual( restored.fps, driver.fps );
		assert.strictEqual( restored.duration, driver.duration );
		assert.strictEqual( restored.frameCount, driver.frameCount );

		for ( const t of [ 0, 0.05, 0.15, 0.225, 0.3 ] ) {

			const a = driver.evaluate( t );
			const b = restored.evaluate( t );
			assert.deepStrictEqual( b, a );

		}

		// Also works with raw PCM constructor option
		const pcm = makeSineSamples( 1000, 0.2, 44100, 0.6 );
		const fromRaw = new AudioReactiveDriver( { samples: pcm, sampleRate: 44100, hopFps: 30 } );
		assert.strictEqual( fromRaw.fps, 30 );
		assert.ok( fromRaw.evaluate( 0.1 ).mid > 0.85 );

	} );

	it( 'handles empty PCM arrays cleanly without throwing', () => {

		const env = analyzePCMToEnvelope( new Float32Array( 0 ), 44100 );
		assert.strictEqual( env.frameCount, 0 );
		assert.strictEqual( env.duration, 0 );

		const driver = new AudioReactiveDriver( env );
		const s = driver.evaluate( 0.5 );
		assert.strictEqual( s.rms, 0 );
		assert.strictEqual( s.bass, 0 );
		assert.strictEqual( driver.driveProperty( 0.5, 'bass', 2, 10 ), 2 );

	} );

} );
