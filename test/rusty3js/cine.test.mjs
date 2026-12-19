import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	CatmullRomCurve3,
	Color,
	MathUtils,
	Object3D,
	PerspectiveCamera,
	Vector3
} from '../../src/Three.js';
import { vec4 } from '../../src/Three.TSL.js';
import { generateCode } from '../unit/tsl/code.js';

import { CineCamera, SENSOR_PRESETS } from '../../examples/jsm/cine/CineCamera.js';
import { CameraRig } from '../../examples/jsm/cine/CameraRig.js';
import { StudioLightRig, STUDIO_LIGHT_PRESETS } from '../../examples/jsm/cine/StudioLightRig.js';
import { AreaLightShadowRig } from '../../examples/jsm/lights/AreaLightShadowRig.js';
import { LightBlocker } from '../../examples/jsm/lights/LightBlocker.js';
import { CinePostNode, cinePost } from '../../examples/jsm/tsl/display/CinePostNode.js';
import * as CineBarrel from '../../examples/jsm/cine/Cine.js';
import { OfflineAccumulatorBase } from '../../examples/jsm/offline/OfflineAccumulator.js';

function assertClose( actual, expected, eps = 1e-6, message ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, eps=${ eps }`
	);

}

describe( 'Cine.js barrel exports', () => {

	it( 're-exports all Phase 2 cinema and studio lighting classes', () => {

		assert.strictEqual( CineBarrel.CineCamera, CineCamera );
		assert.strictEqual( CineBarrel.SENSOR_PRESETS, SENSOR_PRESETS );
		assert.strictEqual( CineBarrel.CameraRig, CameraRig );
		assert.strictEqual( CineBarrel.StudioLightRig, StudioLightRig );
		assert.strictEqual( CineBarrel.AreaLightShadowRig, AreaLightShadowRig );
		assert.strictEqual( CineBarrel.LightBlocker, LightBlocker );

	} );

} );

describe( 'CineCamera', () => {

	it( 'defines all six cinema sensor presets with physical dimensions', () => {

		assert.deepStrictEqual( SENSOR_PRESETS.FULL_FRAME, { width: 36, height: 24, anamorphicSqueeze: 1 } );
		assert.deepStrictEqual( SENSOR_PRESETS.SUPER_35, { width: 24.89, height: 18.66, anamorphicSqueeze: 1 } );
		assert.deepStrictEqual( SENSOR_PRESETS.ARRI_ALEXA_65, { width: 54.12, height: 25.58, anamorphicSqueeze: 1 } );
		assert.deepStrictEqual( SENSOR_PRESETS.RED_MONSTRO_8K, { width: 40.96, height: 21.6, anamorphicSqueeze: 1 } );
		assert.deepStrictEqual( SENSOR_PRESETS.SIXTEEN_MM, { width: 10.26, height: 7.49, anamorphicSqueeze: 1 } );
		assert.deepStrictEqual( SENSOR_PRESETS.ANAMORPHIC_2X, { width: 36, height: 24, anamorphicSqueeze: 2 } );

	} );

	it( 'initializes defaults, extends PerspectiveCamera, and updates sensor presets', () => {

		const cam = new CineCamera();

		assert.ok( cam instanceof PerspectiveCamera );
		assert.strictEqual( cam.isCineCamera, true );
		assert.strictEqual( cam.isPerspectiveCamera, true );
		assert.strictEqual( cam.sensorPreset, 'FULL_FRAME' );
		assert.strictEqual( cam.sensorWidth, 36 );
		assert.strictEqual( cam.sensorHeight, 24 );
		assert.strictEqual( cam.focalLength, 50 );
		assert.strictEqual( cam.focusDistance, 5 );
		assert.strictEqual( cam.fStop, 2.8 );
		assert.strictEqual( cam.iso, 100 );
		assert.strictEqual( cam.shutterAngle, 180 );
		assert.strictEqual( cam.fps, 30 );
		assert.strictEqual( cam.anamorphicSqueeze, 1 );
		assert.strictEqual( cam.focusBreathing, 0.15 );
		assert.strictEqual( cam.apertureBlades, 7 );
		assert.strictEqual( cam.apertureRotation, 0 );
		assert.strictEqual( cam.focus, 5 );
		assert.strictEqual( cam.filmGauge, 36 );

		cam.setSensorPreset( 'ANAMORPHIC_2X' );
		assert.strictEqual( cam.sensorPreset, 'ANAMORPHIC_2X' );
		assert.strictEqual( cam.anamorphicSqueeze, 2.0 );

		cam.setSensorPreset( 'SUPER_35' );
		assert.strictEqual( cam.sensorWidth, 24.89 );
		assert.strictEqual( cam.sensorHeight, 18.66 );
		assert.strictEqual( cam.anamorphicSqueeze, 1.0 );
		assert.strictEqual( cam.filmGauge, 24.89 );

		assert.throws( () => cam.setSensorPreset( 'NON_EXISTENT' ) );

	} );

	it( 'computes exact vertical FOV and monotonic focus breathing', () => {

		const cam = new CineCamera( {
			sensorPreset: 'FULL_FRAME',
			focalLength: 50,
			focusDistance: 5,
			focusBreathing: 0
		} );

		const expectedFov = MathUtils.RAD2DEG * 2 * Math.atan( 12 / 50 );
		assertClose( cam.fov, expectedFov, 1e-9, 'Vertical FOV with zero breathing' );

		cam.focusBreathing = 0.5;
		cam.focusDistance = 10;
		cam.updateLens();
		const fovFar = cam.fov;

		cam.focusDistance = 0.5;
		cam.updateLens();
		const fovClose = cam.fov;

		assert.ok( fovClose < fovFar, 'Focusing closer should narrow FOV under focus breathing' );
		assert.ok( fovFar < expectedFov, 'Finite focus distance with breathing should slightly narrow FOV vs infinity' );

		// Anamorphic 2x keeps vertical FOV identical while widening physical horizontal FOV
		const spherical = new CineCamera( { sensorPreset: 'FULL_FRAME', focalLength: 50, focusBreathing: 0 } );
		const anamorphic = new CineCamera( { sensorPreset: 'ANAMORPHIC_2X', focalLength: 50, focusBreathing: 0 } );
		assertClose( anamorphic.fov, spherical.fov, 1e-9, 'Anamorphic vertical FOV stays exact' );
		assert.ok( anamorphic.getHorizontalFOV() > spherical.getHorizontalFOV(), 'Anamorphic 2x widens horizontal FOV' );

	} );

	it( 'computes shutter speed, Frostbite EV100, exposure, aperture radius, and CoC accurately', () => {

		const cam = new CineCamera( {
			focalLength: 50,
			focusDistance: 5,
			fStop: 2.0,
			iso: 100,
			shutterAngle: 180,
			fps: 24
		} );

		assertClose( cam.getShutterSpeed(), 1 / 48, 1e-12, '180 deg at 24fps = 1/48s' );

		// Unit reference: f/1, 1s (360 deg @ 1fps), ISO 100 -> EV100 = 0
		const refCam = new CineCamera( { fStop: 1, iso: 100, shutterAngle: 360, fps: 1 } );
		assertClose( refCam.getEV100(), 0, 1e-12, 'f/1, 1s, ISO 100 => EV100 = 0' );
		assertClose( refCam.getExposure(), 1 / 1.2, 1e-12, 'EV100 = 0 => exposure = 1/1.2' );

		// Doubling ISO drops EV100 by 1 stop and doubles exposure
		const iso200 = new CineCamera( { fStop: 1, iso: 200, shutterAngle: 360, fps: 1 } );
		assertClose( iso200.getEV100(), - 1, 1e-12, 'Doubling ISO reduces EV100 by 1' );
		assertClose( iso200.getExposure(), refCam.getExposure() * 2, 1e-12, 'Doubling ISO doubles exposure' );

		// Doubling fStop raises EV100 by 2 stops and quarters exposure
		const f2 = new CineCamera( { fStop: 2, iso: 100, shutterAngle: 360, fps: 1 } );
		assertClose( f2.getEV100(), 2, 1e-12, 'Doubling f-stop adds 2 stops to EV100' );
		assertClose( f2.getExposure(), refCam.getExposure() / 4, 1e-12, 'Doubling f-stop quarters exposure' );

		// applyExposure writes renderer.toneMappingExposure
		const mockRenderer = { toneMappingExposure: 1 };
		const applied = cam.applyExposure( mockRenderer );
		assertClose( applied, cam.getExposure(), 1e-12 );
		assertClose( mockRenderer.toneMappingExposure, cam.getExposure(), 1e-12 );

		// Aperture radius: 50mm / (2 * f/2.0) = 0.0125m
		assertClose( cam.getApertureRadius(), 0.0125, 1e-12, '50mm f/2.0 aperture radius' );

		// Circle of Confusion: 0 at exact focus distance, exact formula away from focus
		assertClose( cam.getCircleOfConfusion( 5.0 ), 0, 1e-12, 'CoC is zero at focal plane' );
		const f = 0.05;
		const expectedCoC = ( Math.abs( 10 - 5 ) / 10 ) * ( f * f ) / ( 2.0 * ( 5 - f ) ) * 1000;
		assertClose( cam.getCircleOfConfusion( 10.0 ), expectedCoC, 1e-12, 'CoC at 10m' );

		// Clone preserves CineCamera parameters
		const clone = cam.clone();
		assert.ok( clone instanceof CineCamera );
		assert.strictEqual( clone.fStop, cam.fStop );
		assert.strictEqual( clone.apertureBlades, cam.apertureBlades );
		assert.strictEqual( clone.sensorPreset, cam.sensorPreset );

	} );

	it( 'integrates seamlessly with OfflineAccumulatorBase.getFramePlan()', () => {

		const cam = new CineCamera( {
			sensorPreset: 'ANAMORPHIC_2X',
			focalLength: 50,
			focusDistance: 4,
			fStop: 2.0,
			apertureBlades: 7,
			apertureRotation: 0.25
		} );

		const accum = new OfflineAccumulatorBase( { temporalSamples: 2, spatialSamples: 2 } );
		const plan = accum.getFramePlan( 0, cam );

		assertClose( plan.apertureRadius, cam.getApertureRadius(), 1e-12 );
		assert.strictEqual( plan.focusDistance, 4 );
		assert.strictEqual( plan.samples.length, 4 );

	} );

} );

describe( 'CameraRig', () => {

	it( 'evaluates spline rail paths with easing and target tracking deterministically', () => {

		const cam = new CineCamera();
		const positionCurve = new CatmullRomCurve3( [
			new Vector3( 0, 1, 10 ),
			new Vector3( 5, 2, 5 ),
			new Vector3( 0, 3, 0 )
		] );
		const targetCurve = new CatmullRomCurve3( [
			new Vector3( 0, 0, 0 ),
			new Vector3( 0, 1, 0 ),
			new Vector3( 0, 2, 0 )
		] );

		const rig = new CameraRig( cam, {
			positionCurve,
			targetCurve,
			duration: 4,
			easing: ( u ) => u * u * ( 3 - 2 * u )
		} );

		rig.evaluate( 0 );
		assertClose( cam.position.x, 0, 1e-6 );
		assertClose( cam.position.y, 1, 1e-6 );
		assertClose( cam.position.z, 10, 1e-6 );

		rig.evaluate( 2 );
		const midPos = cam.position.clone();
		const midQuat = cam.quaternion.clone();

		// Evaluate end, past end (clamped), and jump back to t=2 -> bit-for-bit identical
		rig.evaluate( 4 );
		assertClose( cam.position.y, 3, 1e-6 );

		rig.evaluate( 99 );
		assertClose( cam.position.y, 3, 1e-6, 'Clamps past duration when loop=false' );

		rig.evaluate( 2 );
		assert.strictEqual( cam.position.x, midPos.x );
		assert.strictEqual( cam.position.y, midPos.y );
		assert.strictEqual( cam.position.z, midPos.z );
		assert.strictEqual( cam.quaternion.x, midQuat.x );
		assert.strictEqual( cam.quaternion.y, midQuat.y );
		assert.strictEqual( cam.quaternion.z, midQuat.z );
		assert.strictEqual( cam.quaternion.w, midQuat.w );

	} );

	it( 'supports crane arm kinematics, head pan/tilt, and automatic rack focus', () => {

		const cam = new CineCamera( { focusBreathing: 0.25 } );
		const pivot = new Vector3( 1, 2, 3 );
		const subject = new Object3D();
		subject.position.set( 1, 2, 3 );
		subject.updateMatrixWorld( true );

		const rig = new CameraRig( cam, {
			mode: 'crane',
			pivot,
			armLength: 6,
			duration: 2,
			boomAngleFn: ( u ) => u * ( Math.PI / 4 ),
			swingAngleFn: ( u ) => u * Math.PI,
			headPitch: 0.1,
			headYaw: - 0.05,
			rackFocus: { enabled: true, target: subject, offset: 0.25 }
		} );

		for ( const t of [ 0, 0.5, 1.0, 1.5, 2.0 ] ) {

			rig.evaluate( t );
			assertClose( cam.position.distanceTo( pivot ), 6, 1e-6, `Crane radius stays exact at t=${ t }` );
			assertClose( cam.focusDistance, 6.25, 1e-6, `Rack focus = distance + offset at t=${ t }` );

		}

		// Explicit focusFn overrides rackFocus and updates CineCamera.fov via updateLens()
		rig.focusFn = ( t ) => 1.0 + t * 4.0;
		rig.evaluate( 0 );
		const fovNear = cam.fov;
		assertClose( cam.focusDistance, 1.0, 1e-9 );

		rig.evaluate( 2 );
		const fovFar = cam.fov;
		assertClose( cam.focusDistance, 9.0, 1e-9 );
		assert.ok( fovNear < fovFar, 'focusFn triggers updateLens() with focus breathing' );

	} );

	it( 'generates deterministic, smooth, zero-drift procedural handheld micro-shake', () => {

		const cam = new CineCamera();
		const targetPos = new Vector3( 0, 0, 0 );
		const baseCurve = new CatmullRomCurve3( [
			new Vector3( 0, 0, 5 ),
			new Vector3( 0, 0, 5 )
		] );

		const rig = new CameraRig( cam, {
			positionCurve: baseCurve,
			targetPosition: targetPos,
			handheld: {
				enabled: true,
				seed: 42,
				amplitudePos: 0.05,
				amplitudeRot: 0.02,
				frequency: 2.0
			}
		} );

		rig.evaluate( 1.234 );
		const p1 = cam.position.clone();
		const q1 = cam.quaternion.clone();

		// Offset should be non-zero and bounded by amplitude
		const displacement = p1.distanceTo( new Vector3( 0, 0, 5 ) );
		assert.ok( displacement > 0 && displacement <= 0.05 * Math.sqrt( 3 ) + 1e-9 );

		// Small dt yields smooth small change (C1 cubic value noise)
		rig.evaluate( 1.235 );
		const pStep = cam.position.clone();
		assert.ok( pStep.distanceTo( p1 ) < 0.01, 'Handheld motion is smooth across sub-frame steps' );

		// Jumping back to t=1.234 is bit-for-bit reproducible (zero drift)
		rig.evaluate( 1.234 );
		assert.strictEqual( cam.position.x, p1.x );
		assert.strictEqual( cam.position.y, p1.y );
		assert.strictEqual( cam.position.z, p1.z );
		assert.strictEqual( cam.quaternion.x, q1.x );
		assert.strictEqual( cam.quaternion.y, q1.y );
		assert.strictEqual( cam.quaternion.z, q1.z );
		assert.strictEqual( cam.quaternion.w, q1.w );

		// Different seed produces distinct shake
		rig.handheld.seed = 9999;
		rig.evaluate( 1.234 );
		assert.ok( cam.position.distanceTo( p1 ) > 1e-5, 'Different handheld seed produces distinct offset' );

		// Static handheld camera (no positionCurve) also has zero drift across repeated evaluations
		const staticCam = new CineCamera();
		staticCam.position.set( 0, 1.6, 4 );
		const staticRig = new CameraRig( staticCam, {
			targetPosition: targetPos,
			handheld: { enabled: true, seed: 7, amplitudePos: 0.04, amplitudeRot: 0.01, frequency: 1.5 }
		} );
		staticRig.evaluate( 0.5 );
		const sp = staticCam.position.clone();
		staticRig.evaluate( 2.0 );
		staticRig.evaluate( 0.5 );
		assert.strictEqual( staticCam.position.x, sp.x );
		assert.strictEqual( staticCam.position.y, sp.y );
		assert.strictEqual( staticCam.position.z, sp.z );

	} );

	it( 'returns null safely from createFrameGuideOverlay in Node without DOM', () => {

		const cam = new PerspectiveCamera();
		const rig = new CameraRig( cam );

		assert.strictEqual( rig.createFrameGuideOverlay( {}, { aspect: 9 / 16 } ), null );
		assert.strictEqual( CameraRig.createFrameGuideOverlay( {}, { aspect: 16 / 9 } ), null );

	} );

} );

describe( 'CinePostNode (WebGPU TSL)', () => {

	it( 'constructs with live uniform controls and supports runtime mutation', () => {

		const input = vec4( 0.5, 0.4, 0.3, 1.0 );
		const post = cinePost( input, {
			slope: new Vector3( 1.05, 1.0, 0.95 ),
			offset: [ 0.01, 0.0, - 0.01 ],
			power: new Vector3( 1.1, 1.0, 0.95 ),
			saturation: 1.15,
			shadowTint: new Color( 0.02, 0.04, 0.08 ),
			highlightTint: [ 0.08, 0.05, 0.02 ],
			splitBalance: 0.45,
			splitStrength: 0.35,
			halationStrength: 0.25,
			halationThreshold: 0.9,
			grainIntensity: 0.03,
			frameSeed: 7,
			vignetteIntensity: 0.4,
			vignetteRoundness: 1.1,
			vignetteSmoothness: 0.5
		} );

		assert.ok( post instanceof CinePostNode );
		assert.strictEqual( post.isCinePostNode, true );
		assert.strictEqual( CinePostNode.type, 'CinePostNode' );

		assertClose( post.slope.value.x, 1.05, 1e-6 );
		assertClose( post.offset.value.z, - 0.01, 1e-6 );
		assertClose( post.power.value.x, 1.1, 1e-6 );
		assertClose( post.saturation.value, 1.15, 1e-6 );
		assertClose( post.splitBalance.value, 0.45, 1e-6 );
		assertClose( post.splitStrength.value, 0.35, 1e-6 );
		assertClose( post.halationStrength.value, 0.25, 1e-6 );
		assertClose( post.halationThreshold.value, 0.9, 1e-6 );
		assertClose( post.halationTint.value.x, 1.0, 1e-6 );
		assertClose( post.halationTint.value.y, 0.22, 1e-6 );
		assertClose( post.halationTint.value.z, 0.08, 1e-6 );
		assertClose( post.grainIntensity.value, 0.03, 1e-6 );
		assertClose( post.frameSeed.value, 7, 1e-6 );
		assertClose( post.vignetteIntensity.value, 0.4, 1e-6 );
		assertClose( post.vignetteRoundness.value, 1.1, 1e-6 );
		assertClose( post.vignetteSmoothness.value, 0.5, 1e-6 );

		// Live mutation without rebuild
		post.saturation.value = 0.85;
		post.frameSeed.value = 12;
		post.slope.value.set( 1.2, 1.1, 1.0 );
		assertClose( post.saturation.value, 0.85, 1e-6 );
		assertClose( post.frameSeed.value, 12, 1e-6 );
		assertClose( post.slope.value.x, 1.2, 1e-6 );

	} );

	it( 'compiles cleanly to valid WGSL and GLSL with and without external halationNode', () => {

		const wgslInline = generateCode(
			() => cinePost( vec4( 0.5, 0.4, 0.3, 1.0 ), { grainIntensity: 0.04, vignetteIntensity: 0.3 } ),
			'wgsl'
		);
		assert.ok( wgslInline.includes( 'pow(' ), 'WGSL includes CDL pow()' );
		assert.ok( wgslInline.includes( 'smoothstep(' ), 'WGSL includes split-toning / vignette smoothstep()' );
		assert.ok( wgslInline.includes( '0.2126' ), 'WGSL includes Rec.709 luminance coefficients' );

		const wgslExternalHalation = generateCode(
			() => cinePost( vec4( 0.5, 0.4, 0.3, 1.0 ), {
				halationNode: vec4( 0.2, 0.1, 0.05, 1.0 ),
				halationStrength: 0.5
			} ),
			'wgsl'
		);
		assert.ok( wgslExternalHalation.includes( 'vec4<f32>( 0.2, 0.1, 0.05, 1.0 )' ), 'WGSL integrates external halationNode' );

		const glslInline = generateCode(
			() => cinePost( vec4( 0.5, 0.4, 0.3, 1.0 ), { splitStrength: 0.2, halationStrength: 0.3 } ),
			'glsl'
		);
		assert.ok( glslInline.includes( 'pow(' ), 'GLSL fallback compiles cleanly' );

		// Default invocation without options argument compiles cleanly
		const wgslDefault = generateCode( () => cinePost( vec4( 0.5, 0.5, 0.5, 1.0 ) ), 'wgsl' );
		assert.ok( wgslDefault.includes( 'vec4<f32>(' ), 'WGSL default cinePost(input) compiles cleanly' );

	} );

} );

describe( 'StudioLightRig', () => {

	it( 'supports all five studio lighting presets, aiming, azimuth/elevation, and contrast ratio', () => {

		const rig = new StudioLightRig( { shadowMapSize: 2048 } );

		assert.strictEqual( rig.isStudioLightRig, true );
		assert.strictEqual( rig.keyLight.castShadow, true );
		assert.strictEqual( rig.keyLight.shadow.mapSize.width, 2048 );
		assert.ok( rig.eyeCatchLight !== null );

		const presetNames = [ 'THREE_POINT', 'REMBRANDT', 'DRAMATIC_RIM', 'SOFT_COMMERCIAL', 'HIGH_KEY' ];

		for ( const name of presetNames ) {

			assert.ok( STUDIO_LIGHT_PRESETS[ name ], `Preset ${ name } exists` );
			rig.setPreset( name );
			assert.strictEqual( rig.preset, name );
			assertClose( rig.keyLight.intensity, STUDIO_LIGHT_PRESETS[ name ].key.intensity, 1e-6 );
			assertClose( rig.fillLight.intensity, STUDIO_LIGHT_PRESETS[ name ].fill.intensity, 1e-6 );
			assertClose( rig.rimLight.intensity, STUDIO_LIGHT_PRESETS[ name ].rim.intensity, 1e-6 );

		}

		assert.throws( () => rig.setPreset( 'UNKNOWN_PRESET' ) );

		// aimAt fits distance and shadow camera frustum around target & subjectRadius
		const target = new Vector3( 2, 1, - 3 );
		rig.aimAt( target, 2.0 );
		assertClose( rig.keyLight.target.position.distanceTo( target ), 0, 1e-9 );
		assertClose( rig.keyLight.position.distanceTo( target ), 2.0 * rig.distanceFactor, 1e-6 );
		assertClose( rig.keyLight.shadow.camera.right, 3.0, 1e-6 );
		assertClose( rig.keyLight.shadow.camera.left, - 3.0, 1e-6 );

		// setKeyAzimuthElevation places key light at exact spherical angle
		rig.setKeyAzimuthElevation( 90, 0 );
		assertClose( rig.keyLight.position.x, target.x + 2.0 * rig.distanceFactor, 1e-6 );
		assertClose( rig.keyLight.position.y, target.y, 1e-6 );
		assertClose( rig.keyLight.position.z, target.z, 1e-6 );

		// setContrastRatio enforces exact key / fill intensity ratio
		rig.setContrastRatio( 8 );
		assertClose( rig.keyLight.intensity / rig.fillLight.intensity, 8, 1e-9 );

		rig.dispose();

	} );

} );

describe( 'AreaLightShadowRig', () => {

	it( 'jitters shadow spotlight across area surface, syncs properties, and creates OfflineAccumulator callback', () => {

		const rig = new AreaLightShadowRig( {
			color: 0xffeedd,
			intensity: 6,
			width: 4,
			height: 2,
			targetDistance: 5,
			shadowIntensityScale: 0.5
		} );

		assert.strictEqual( rig.isAreaLightShadowRig, true );
		assert.strictEqual( rig.areaLight.isRectAreaLight, true );
		assert.strictEqual( rig.shadowLight.isSpotLight, true );
		assert.strictEqual( rig.shadowLight.castShadow, true );
		assertClose( rig.shadowLight.intensity, 3, 1e-9 );
		assertClose( rig.shadowLight.target.position.z, - 5, 1e-9 );

		// lookAt aims local -Z toward target
		rig.position.set( 0, 4, 4 );
		rig.lookAt( 0, 0, 0 );
		const forward = new Vector3( 0, 0, - 1 ).applyQuaternion( rig.quaternion );
		const expectedDir = new Vector3( 0, - 4, - 4 ).normalize();
		assertClose( forward.dot( expectedDir ), 1.0, 1e-6, 'lookAt aims emission -Z at target' );

		// applySubSample maps [0, 1]^2 to [-w/2, w/2] x [-h/2, h/2]
		rig.applySubSample( 0, 0 );
		assertClose( rig.shadowLight.position.x, - 2, 1e-9 );
		assertClose( rig.shadowLight.position.y, - 1, 1e-9 );
		assertClose( rig.shadowLight.position.z, 0, 1e-9 );

		rig.applySubSample( 1, 1 );
		assertClose( rig.shadowLight.position.x, 2, 1e-9 );
		assertClose( rig.shadowLight.position.y, 1, 1e-9 );

		rig.applySubSample( 0.5, 0.5 );
		assertClose( rig.shadowLight.position.x, 0, 1e-9 );
		assertClose( rig.shadowLight.position.y, 0, 1e-9 );

		// createJitterCallback integrates with OfflineAccumulator lightJitters
		const jitterCb = rig.createJitterCallback();
		jitterCb( 0.75, 0.25 );
		assertClose( rig.shadowLight.position.x, 1.0, 1e-9 );
		assertClose( rig.shadowLight.position.y, - 0.5, 1e-9 );

		rig.resetSubSample();
		assertClose( rig.shadowLight.position.length(), 0, 1e-9 );

		// sync propagates areaLight changes to shadowLight
		rig.areaLight.color.setHex( 0x3366ff );
		rig.areaLight.intensity = 10;
		rig.sync();
		assert.strictEqual( rig.shadowLight.color.getHex(), 0x3366ff );
		assertClose( rig.shadowLight.intensity, 5, 1e-9 );

		rig.dispose();

	} );

} );

describe( 'LightBlocker', () => {

	it( 'configures flag (shadow-only invisible) and bounce (matte reflector) modes', () => {

		const flag = new LightBlocker( { mode: 'flag', width: 3, height: 2 } );

		assert.strictEqual( flag.isLightBlocker, true );
		assert.strictEqual( flag.mode, 'flag' );
		assert.strictEqual( flag.castShadow, true );
		assert.strictEqual( flag.receiveShadow, false );
		assert.strictEqual( flag.material.colorWrite, false );
		assert.strictEqual( flag.material.depthWrite, false );

		// Toggle to bounce mode
		flag.setMode( 'bounce' );
		assert.strictEqual( flag.mode, 'bounce' );
		assert.strictEqual( flag.castShadow, true );
		assert.strictEqual( flag.receiveShadow, true );
		assert.strictEqual( flag.material.colorWrite, true );
		assert.strictEqual( flag.material.depthWrite, true );
		assert.ok( flag.material.roughness >= 0.9 );
		assert.ok( flag.material.emissiveIntensity > 0 );

		// Resize geometry cleanly
		flag.setSize( 4, 2.5 );
		assert.strictEqual( flag.width, 4 );
		assert.strictEqual( flag.height, 2.5 );
		assert.strictEqual( flag.geometry.parameters.width, 4 );
		assert.strictEqual( flag.geometry.parameters.height, 2.5 );

		assert.throws( () => flag.setMode( 'invalid' ) );

		flag.dispose();

	} );

} );
