import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	AgXToneMapping,
	Color,
	DataTexture,
	DepthTexture,
	FogExp2,
	PerspectiveCamera,
	Scene,
	WebGPUCoordinateSystem
} from 'three/webgpu';
import { float, texture, vec3, vec4 } from 'three/tsl';

import { generateCode } from '../unit/tsl/code.js';

import { CineCamera } from '../../examples/jsm/cine/CineCamera.js';
import { StudioLightRig } from '../../examples/jsm/cine/StudioLightRig.js';
import { cinePost } from '../../examples/jsm/tsl/display/CinePostNode.js';
import { LOOK_PRESETS, getLookPreset, applyLookPreset } from '../../examples/jsm/cine/LookPresets.js';
import { VolumetricFogNode, volumetricFog } from '../../examples/jsm/tsl/display/VolumetricFogNode.js';
import { AnamorphicFlareNode, anamorphicFlare } from '../../examples/jsm/tsl/display/AnamorphicFlareNode.js';
import * as AnimationBarrel from '../../examples/jsm/animation/Animation.js';
import * as CineWebGPUBarrel from '../../examples/jsm/cine/CineWebGPU.js';
import * as OfflineWebGPUBarrel from '../../examples/jsm/offline/OfflineWebGPU.js';
import {
	DEFAULT_MANIFEST_QUALITY,
	VALID_RENDERERS,
	validateShotManifest,
	resolveShotAtFrame,
	createShotManifestPlan
} from '../../examples/jsm/offline/ShotManifest.js';

function assertClose( actual, expected, eps = 1e-5, message ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, eps=${ eps }`
	);

}

function createWGSLRenderer( reversedDepthBuffer = false ) {

	return {
		backend: {
			isWebGPUBackend: true,
			compatibilityMode: false,
			utils: {
				getTextureSampleData: () => ( { primarySamples: 1 } )
			}
		},
		coordinateSystem: WebGPUCoordinateSystem,
		reversedDepthBuffer,
		debug: { diagnostics: { keywords: false } }
	};

}

function createDummyColorTexture() {

	const tex = new DataTexture( new Uint8Array( 2 * 2 * 4 ), 2, 2 );
	tex.needsUpdate = true;
	return tex;

}

describe( 'LookPresets', () => {

	const EXPECTED_PRESETS = [
		'PIXAR_WARM',
		'BLADE_RUNNER_NOIR',
		'SPIDERVERSE_COMIC',
		'ANIME_GOLDEN_HOUR',
		'STUDIO_PRODUCT',
		'HORROR_DESAT'
	];

	it( 'defines all six calibrated cinema look presets with distinct aesthetic signatures', () => {

		assert.deepStrictEqual( Object.keys( LOOK_PRESETS ), EXPECTED_PRESETS );

		for ( const key of EXPECTED_PRESETS ) {

			const p = LOOK_PRESETS[ key ];
			assert.strictEqual( p.name, key );
			assert.strictEqual( p.renderer.toneMapping, AgXToneMapping );
			assert.ok( p.camera && p.lighting && p.cinePost && p.volumetricFog );
			assert.strictEqual( Object.isFrozen( p ), true );
			assert.strictEqual( Object.isFrozen( p.cinePost ), true );
			assert.strictEqual( Object.isFrozen( p.cinePost.slope ), true );

		}

		// Verify signature aesthetic calibration across presets
		assert.ok( LOOK_PRESETS.PIXAR_WARM.cinePost.saturation > 1.1 );
		assert.strictEqual( LOOK_PRESETS.BLADE_RUNNER_NOIR.camera.sensorPreset, 'ANAMORPHIC_2X' );
		assertClose( LOOK_PRESETS.BLADE_RUNNER_NOIR.camera.fStop, 1.8 );
		assert.ok( LOOK_PRESETS.BLADE_RUNNER_NOIR.cinePost.halationStrength >= 0.35 );
		assert.ok( LOOK_PRESETS.BLADE_RUNNER_NOIR.cinePost.grainIntensity >= 0.03 );

		assert.strictEqual( LOOK_PRESETS.SPIDERVERSE_COMIC.camera.shutterAngle, 90 );
		assert.ok( LOOK_PRESETS.SPIDERVERSE_COMIC.cinePost.saturation >= 1.3 );
		assert.strictEqual( LOOK_PRESETS.SPIDERVERSE_COMIC.stylized.steppedFps, 12 );
		assert.strictEqual( LOOK_PRESETS.SPIDERVERSE_COMIC.stylized.onTwos, true );
		assert.strictEqual( LOOK_PRESETS.SPIDERVERSE_COMIC.stylized.halftone.enabled, true );
		assert.strictEqual( LOOK_PRESETS.SPIDERVERSE_COMIC.stylized.inkOutline.enabled, true );

		assert.ok( LOOK_PRESETS.ANIME_GOLDEN_HOUR.cinePost.halationStrength >= 0.3 );
		assert.ok( LOOK_PRESETS.ANIME_GOLDEN_HOUR.cinePost.grainIntensity <= 0.015 );

		assert.strictEqual( LOOK_PRESETS.STUDIO_PRODUCT.lighting.rigPreset, 'SOFT_COMMERCIAL' );
		assert.ok( LOOK_PRESETS.STUDIO_PRODUCT.cinePost.grainIntensity <= 0.005 );
		assert.ok( LOOK_PRESETS.STUDIO_PRODUCT.cinePost.vignetteIntensity <= 0.12 );

		assert.ok( LOOK_PRESETS.HORROR_DESAT.cinePost.saturation <= 0.55 );
		assert.ok( LOOK_PRESETS.HORROR_DESAT.cinePost.vignetteIntensity >= 0.65 );

	} );

	it( 'getLookPreset returns deep-cloned presets and rejects unknown names', () => {

		const copy = getLookPreset( 'pixar_warm' );
		assert.strictEqual( copy.name, 'PIXAR_WARM' );

		// Mutating clone must never affect frozen LOOK_PRESETS
		copy.cinePost.slope[ 0 ] = 999;
		copy.volumetricFog.sunDirection[ 0 ] = - 99;
		assert.notStrictEqual( LOOK_PRESETS.PIXAR_WARM.cinePost.slope[ 0 ], 999 );
		assert.notStrictEqual( LOOK_PRESETS.PIXAR_WARM.volumetricFog.sunDirection[ 0 ], - 99 );

		assert.throws( () => getLookPreset( 'UNKNOWN_LOOK' ) );
		assert.throws( () => getLookPreset( '' ) );
		assert.throws( () => getLookPreset( null ) );

	} );

	it( 'applyLookPreset drives renderer, scene, camera, lightRig, cinePost, and volumetricFog cleanly', () => {

		const renderer = { toneMapping: 0, toneMappingExposure: 1 };
		const scene = new Scene();
		scene.fog = new FogExp2( 0x000000, 0.001 );
		const camera = new CineCamera();
		const lightRig = new StudioLightRig();
		const post = cinePost( vec4( 0.5, 0.5, 0.5, 1.0 ) );
		const fog = volumetricFog( vec4( 0.5, 0.5, 0.5, 1.0 ), float( 0.5 ), camera );

		const applied = applyLookPreset( 'BLADE_RUNNER_NOIR', {
			renderer,
			scene,
			camera,
			lightRig,
			cinePost: post,
			volumetricFog: fog
		} );

		assert.strictEqual( applied.name, 'BLADE_RUNNER_NOIR' );
		assert.strictEqual( renderer.toneMapping, AgXToneMapping );
		assertClose( renderer.toneMappingExposure, LOOK_PRESETS.BLADE_RUNNER_NOIR.renderer.toneMappingExposure );

		assert.ok( scene.background instanceof Color );
		assert.strictEqual( scene.background.getHex(), LOOK_PRESETS.BLADE_RUNNER_NOIR.scene.background );
		assertClose( scene.environmentIntensity, LOOK_PRESETS.BLADE_RUNNER_NOIR.scene.environmentIntensity );
		assert.strictEqual( scene.fog.color.getHex(), LOOK_PRESETS.BLADE_RUNNER_NOIR.scene.fogColor );
		assertClose( scene.fog.density, LOOK_PRESETS.BLADE_RUNNER_NOIR.scene.fogDensity );

		assert.strictEqual( camera.sensorPreset, 'ANAMORPHIC_2X' );
		assertClose( camera.focalLength, 40 );
		assertClose( camera.fStop, 1.8 );
		assertClose( camera.anamorphicSqueeze, 2.0 );

		assert.strictEqual( lightRig.preset, 'DRAMATIC_RIM' );
		assertClose( lightRig.keyLight.intensity, LOOK_PRESETS.BLADE_RUNNER_NOIR.lighting.key.intensity );
		assert.strictEqual( lightRig.rimLight.color.getHex(), LOOK_PRESETS.BLADE_RUNNER_NOIR.lighting.rim.color );

		assertClose( post.saturation.value, LOOK_PRESETS.BLADE_RUNNER_NOIR.cinePost.saturation );
		assertClose( post.halationStrength.value, LOOK_PRESETS.BLADE_RUNNER_NOIR.cinePost.halationStrength );
		assertClose( post.grainIntensity.value, LOOK_PRESETS.BLADE_RUNNER_NOIR.cinePost.grainIntensity );
		assertClose( post.vignetteIntensity.value, LOOK_PRESETS.BLADE_RUNNER_NOIR.cinePost.vignetteIntensity );
		assertClose( post.shadowTint.value.z, LOOK_PRESETS.BLADE_RUNNER_NOIR.cinePost.shadowTint[ 2 ] );

		assertClose( fog.baseDensity.value, LOOK_PRESETS.BLADE_RUNNER_NOIR.volumetricFog.baseDensity );
		assertClose( fog.anisotropy.value, LOOK_PRESETS.BLADE_RUNNER_NOIR.volumetricFog.anisotropy );
		assertClose( fog.sunDirection.value.length(), 1.0, 1e-6, 'sunDirection is normalized on applyLookPreset' );
		assertClose( fog.sunIntensity.value, LOOK_PRESETS.BLADE_RUNNER_NOIR.volumetricFog.sunIntensity );

		// Switching dynamically across all 6 presets updates every target cleanly
		for ( const key of EXPECTED_PRESETS ) {

			const p = applyLookPreset( key, { renderer, scene, camera, lightRig, cinePost: post, volumetricFog: fog } );
			assert.strictEqual( p.name, key );
			assertClose( renderer.toneMappingExposure, p.renderer.toneMappingExposure );
			assertClose( camera.focalLength, p.camera.focalLength );
			assertClose( post.saturation.value, p.cinePost.saturation );
			assertClose( fog.baseDensity.value, p.volumetricFog.baseDensity );
			assertClose( fog.sunDirection.value.length(), 1.0, 1e-6 );

		}

		lightRig.dispose();

	} );

	it( 'applyLookPreset tolerates partial, empty, or omitted targets and standard PerspectiveCamera', () => {

		// Empty / omitted targets should never throw
		assert.strictEqual( applyLookPreset( 'PIXAR_WARM' ).name, 'PIXAR_WARM' );
		assert.strictEqual( applyLookPreset( 'STUDIO_PRODUCT', {} ).name, 'STUDIO_PRODUCT' );
		assert.strictEqual( applyLookPreset( 'HORROR_DESAT', { renderer: null, camera: undefined } ).name, 'HORROR_DESAT' );

		// Standard PerspectiveCamera subset
		const persp = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
		applyLookPreset( 'STUDIO_PRODUCT', { camera: persp } );
		assertClose( persp.getFocalLength(), 85, 1e-3 );

		// Custom look object subset
		const mockRenderer = { toneMapping: 0, toneMappingExposure: 1 };
		applyLookPreset( { renderer: { toneMapping: AgXToneMapping, toneMappingExposure: 1.42 } }, { renderer: mockRenderer } );
		assert.strictEqual( mockRenderer.toneMapping, AgXToneMapping );
		assertClose( mockRenderer.toneMappingExposure, 1.42 );

	} );

} );

describe( 'VolumetricFogNode (WebGPU TSL)', () => {

	it( 'initializes defaults, camera uniforms, live mutation, and deterministic sub-sample seeds', () => {

		const cam = new PerspectiveCamera( 50, 16 / 9, 0.1, 200 );
		cam.position.set( 3, 4, 10 );
		cam.lookAt( 0, 1, 0 );
		cam.updateMatrixWorld( true );

		const fog = volumetricFog( vec4( 0.2, 0.3, 0.4, 1.0 ), float( 0.75 ), cam, {
			steps: 48,
			baseDensity: 0.04,
			heightBase: 1.5,
			heightFalloff: 0.2,
			maxDistance: 120,
			anisotropy: 0.8,
			sunDirection: [ 3, 4, 0 ],
			sunColor: new Color( 1.0, 0.7, 0.4 ),
			sunIntensity: 2.0,
			ambientColor: [ 0.2, 0.3, 0.5 ],
			ambientIntensity: 0.3,
			noiseScale: 0.25,
			noiseStrength: 0.5,
			windOffset: [ 1, 0, - 2 ],
			subSampleSeed: 3.5
		} );

		assert.ok( fog instanceof VolumetricFogNode );
		assert.strictEqual( fog.isVolumetricFogNode, true );
		assert.strictEqual( VolumetricFogNode.type, 'VolumetricFogNode' );

		assert.strictEqual( fog.steps.value, 48 );
		assertClose( fog.baseDensity.value, 0.04 );
		assertClose( fog.heightBase.value, 1.5 );
		assertClose( fog.heightFalloff.value, 0.2 );
		assertClose( fog.maxDistance.value, 120 );
		assertClose( fog.anisotropy.value, 0.8 );
		assertClose( fog.sunDirection.value.length(), 1.0, 1e-6 );
		assertClose( fog.sunDirection.value.x, 0.6, 1e-6 );
		assertClose( fog.sunDirection.value.y, 0.8, 1e-6 );
		assertClose( fog.sunColor.value.y, 0.7 );
		assertClose( fog.sunIntensity.value, 2.0 );
		assertClose( fog.ambientColor.value.z, 0.5 );
		assertClose( fog.ambientIntensity.value, 0.3 );
		assertClose( fog.noiseScale.value, 0.25 );
		assertClose( fog.noiseStrength.value, 0.5 );
		assertClose( fog.windOffset.value.z, - 2 );
		assertClose( fog.subSampleSeed.value, 3.5 );

		// Camera matrices copied into explicit uniforms
		assert.deepStrictEqual( fog.worldMatrix.value.elements, cam.matrixWorld.elements );
		assert.deepStrictEqual( fog.invProjectionMatrix.value.elements, cam.projectionMatrixInverse.elements );

		// Moving camera + updateBefore refreshes uniforms
		cam.position.set( - 5, 2, 8 );
		cam.updateMatrixWorld( true );
		fog.updateBefore();
		assertClose( fog.worldMatrix.value.elements[ 12 ], - 5, 1e-6 );
		assertClose( fog.worldMatrix.value.elements[ 13 ], 2, 1e-6 );

		// Deterministic sub-sample seed rotation
		const s0 = fog.applySubSampleSeed( 0, 10 );
		const s1 = fog.applySubSampleSeed( 1, 10 );
		const s0Repeat = fog.applySubSampleSeed( 0, 10 );
		assert.strictEqual( s0, s0Repeat );
		assert.notStrictEqual( s0, s1 );
		assert.strictEqual( fog.subSampleSeed.value, s0Repeat );

		// Calling volumetricFog( color, depth, options ) without camera works cleanly
		const fogNoCam = volumetricFog( vec4( 1, 1, 1, 1 ), float( 0.5 ), { steps: 32, anisotropy: 0.65 } );
		assert.strictEqual( fogNoCam.camera, null );
		assert.strictEqual( fogNoCam.steps.value, 32 );
		assertClose( fogNoCam.anisotropy.value, 0.65 );

	} );

	it( 'compiles cleanly to valid WGSL with WGSLNodeBuilder across standard, reversed, linear, and noise-off modes', () => {

		const cam = new CineCamera( { focalLength: 50, fStop: 2.8 } );
		cam.position.set( 0, 2, 6 );
		cam.updateMatrixWorld( true );

		const colorTex = createDummyColorTexture();
		const depthTex = new DepthTexture( 4, 4 );

		// 1. Standard WebGPU depth texture + 3D FBM noise enabled
		const wgslStandard = generateCode(
			() => volumetricFog( texture( colorTex ), texture( depthTex ), cam, {
				steps: 24,
				anisotropy: 0.72,
				noiseStrength: 0.4
			} ),
			'wgsl',
			createWGSLRenderer( false )
		);

		assert.ok( wgslStandard.length > 100, 'Generated WGSL should be non-empty' );
		assert.ok( wgslStandard.includes( 'exp(' ), 'WGSL includes exponential height falloff / Beer-Lambert exp()' );
		assert.ok( wgslStandard.includes( 'pow(' ), 'WGSL includes Henyey-Greenstein pow(..., 1.5)' );
		assert.ok( wgslStandard.includes( '52.9829189' ), 'WGSL includes interleavedGradientNoise constant' );
		assert.ok( wgslStandard.includes( '5.588238' ), 'WGSL includes temporal IGN subSampleSeed offset' );
		assert.ok( wgslStandard.includes( 'for (' ), 'WGSL includes deterministic raymarch loop' );
		assert.ok( wgslStandard.includes( '0.1031' ), 'WGSL includes 3D FBM noise hash when enableNoise=true' );

		// 2. Reversed depth buffer WebGPU
		const wgslReversed = generateCode(
			() => volumetricFog( texture( colorTex ), texture( depthTex ), cam, { steps: 64 } ),
			'wgsl',
			createWGSLRenderer( true )
		);
		assert.ok( wgslReversed.includes( 'exp(' ) && wgslReversed.includes( 'for (' ) );

		// 3. Linear depth scalar mode + noise disabled (pure analytic height fog)
		const wgslAnalyticLinear = generateCode(
			() => volumetricFog( vec4( 0.3, 0.4, 0.5, 1.0 ), float( 18.0 ), cam, {
				steps: 48,
				isLinearDepth: true,
				enableNoise: false
			} ),
			'wgsl',
			createWGSLRenderer( false )
		);
		assert.ok( wgslAnalyticLinear.includes( 'exp(' ) );
		assert.ok( ! wgslAnalyticLinear.includes( '0.1031' ), 'Omits 3D FBM noise when enableNoise=false' );

		// 4. Sky-only (null depthNode) and vec3 color input
		const wgslSky = generateCode(
			() => volumetricFog( vec3( 0.1, 0.2, 0.3 ), null, cam ),
			'wgsl',
			createWGSLRenderer( false )
		);
		assert.ok( wgslSky.includes( 'exp(' ) );

		// 5. Composed pipeline: volumetricFog -> cinePost compiles cleanly to WGSL
		const wgslComposed = generateCode(
			() => {

				const fogged = volumetricFog( texture( colorTex ), texture( depthTex ), cam, { steps: 32 } );
				return cinePost( fogged, { halationStrength: 0.3, grainIntensity: 0.02, vignetteIntensity: 0.35 } );

			},
			'wgsl',
			createWGSLRenderer( false )
		);
		assert.ok( wgslComposed.includes( '52.9829189' ) && wgslComposed.includes( '0.2126' ) );

		// 6. GLSL fallback compilation
		const glslCode = generateCode(
			() => volumetricFog( vec4( 0.4, 0.4, 0.4, 1.0 ), float( 0.6 ), cam, { steps: 16 } ),
			'glsl'
		);
		assert.ok( glslCode.includes( 'exp(' ) && glslCode.includes( 'pow(' ) );

	} );

} );

describe( 'ShotManifest', () => {

	function makeSampleManifest() {

		return {
			name: 'neon_short_film',
			width: 1920,
			height: 1080,
			fps: 24,
			renderer: 'webgpu',
			quality: {
				temporalSamples: 4,
				spatialSamples: 4,
				shutterAngle: 180,
				bitrate: 30000000
			},
			sets: [
				{ id: 'rainy_alley', path: 'sets/alley.glb' },
				{ id: 'rooftop', path: 'sets/rooftop.glb' }
			],
			shots: [
				{
					id: 'shot_01_establishing',
					durationFrames: 60,
					look: 'blade_runner_noir',
					set: 'rainy_alley',
					camera: {
						preset: 'ANAMORPHIC_2X',
						focalLength: 40,
						fStop: 1.8,
						focusDistance: 6.5,
						rail: {
							points: [[ 0, 2, 12 ], [ 0, 2, 6 ], [ 2, 2.2, 3 ]]
						},
						handheld: { enabled: true, seed: 42, amplitudePos: 0.015 }
					},
					layers: [ 'base_city', 'rain_fx' ],
					variants: { lighting: 'night_neon', weather: 'heavy_rain' }
				},
				{
					id: 'shot_02_hero_comic',
					durationFrames: 90,
					look: 'SPIDERVERSE_COMIC',
					set: 'rooftop',
					camera: {
						preset: 'SUPER_35',
						focalLength: 35,
						fStop: 4.0,
						focusDistance: 3.0,
						crane: {
							pivot: [ 0, 1.5, 0 ],
							armLength: 5.5
						}
					},
					layers: [ 'rooftop_base', 'hero_rig' ],
					variants: { costume: 'suit_v2' },
					stepFps: 12
				},
				{
					id: 'shot_03_sunset_tag',
					durationFrames: 25,
					look: 'ANIME_GOLDEN_HOUR',
					set: 'rooftop',
					camera: {
						preset: 'FULL_FRAME',
						focalLength: 55,
						fStop: 2.2,
						focusDistance: 4.0
					},
					quality: {
						bitrate: 40000000
					}
				}
			]
		};

	}

	it( 'validates and normalizes a multi-shot film manifest with exact frame ranges and totals', () => {

		assert.deepStrictEqual( VALID_RENDERERS, [ 'webgpu', 'webgl' ] );
		assert.strictEqual( DEFAULT_MANIFEST_QUALITY.shutterAngle, 180 );

		const res = validateShotManifest( makeSampleManifest() );
		assert.strictEqual( res.valid, true );
		assert.deepStrictEqual( res.errors, [] );
		assert.deepStrictEqual( res.warnings, [] );

		const m = res.normalized;
		assert.strictEqual( m.name, 'neon_short_film' );
		assert.strictEqual( m.width, 1920 );
		assert.strictEqual( m.height, 1080 );
		assert.strictEqual( m.fps, 24 );
		assert.strictEqual( m.renderer, 'webgpu' );
		assert.strictEqual( m.durationInFrames, 175 );
		assertClose( m.durationSeconds, 175 / 24, 1e-9 );

		// Shot 0: frames 0..59 (60 frames), canonicalized uppercase look preset
		assert.strictEqual( m.shots[ 0 ].startFrame, 0 );
		assert.strictEqual( m.shots[ 0 ].endFrame, 59 );
		assert.strictEqual( m.shots[ 0 ].look, 'BLADE_RUNNER_NOIR' );
		assert.strictEqual( m.shots[ 0 ].stepFps, null );
		assert.deepStrictEqual( m.shots[ 0 ].layers, [ 'base_city', 'rain_fx' ] );
		assert.deepStrictEqual( m.shots[ 0 ].variants, { lighting: 'night_neon', weather: 'heavy_rain' } );

		// Shot 1: frames 60..149 (90 frames), stepFps 12
		assert.strictEqual( m.shots[ 1 ].startFrame, 60 );
		assert.strictEqual( m.shots[ 1 ].endFrame, 149 );
		assert.strictEqual( m.shots[ 1 ].stepFps, 12 );

		// Shot 2: frames 150..174 (25 frames), per-shot bitrate override merged
		assert.strictEqual( m.shots[ 2 ].startFrame, 150 );
		assert.strictEqual( m.shots[ 2 ].endFrame, 174 );
		assert.strictEqual( m.shots[ 2 ].quality.bitrate, 40000000 );
		assert.strictEqual( m.shots[ 2 ].quality.temporalSamples, 4 );

	} );

	it( 'reports clear errors for invalid fields and warnings for non-fatal issues', () => {

		assert.strictEqual( validateShotManifest( null ).valid, false );

		const bad = validateShotManifest( {
			name: '',
			width: - 1920,
			height: 0,
			fps: - 24,
			renderer: 'metal',
			quality: { temporalSamples: 0, spatialSamples: 1.5, shutterAngle: 400, bitrate: - 10 },
			shots: [
				{ id: 'dup', durationFrames: 0, look: 'NOT_A_LOOK', camera: { preset: 'NO_SENSOR', focalLength: - 5, fStop: 0, focusDistance: - 1, rail: { points: [[ 0, 0, 0 ]] }, crane: { armLength: 0 }, handheld: 123 }, layers: 'bad', variants: [], stepFps: - 2 },
				{ id: 'dup', durationFrames: 10 }
			]
		} );

		assert.strictEqual( bad.valid, false );
		assert.strictEqual( bad.normalized, null );
		assert.ok( bad.errors.some( ( e ) => e.includes( '"name"' ) ) );
		assert.ok( bad.errors.some( ( e ) => e.includes( '"width"' ) ) );
		assert.ok( bad.errors.some( ( e ) => e.includes( '"height"' ) ) );
		assert.ok( bad.errors.some( ( e ) => e.includes( '"fps"' ) ) );
		assert.ok( bad.errors.some( ( e ) => e.includes( '"renderer"' ) ) );
		assert.ok( bad.errors.some( ( e ) => e.includes( 'Unknown look preset' ) ) );
		assert.ok( bad.errors.some( ( e ) => e.includes( 'Duplicate shot id' ) ) );
		assert.ok( bad.errors.some( ( e ) => e.includes( 'Unknown camera sensor preset' ) ) );

		// Warnings for odd H.264 dimensions, rail+crane overlap, stepFps > fps, unknown set
		const warnManifest = makeSampleManifest();
		warnManifest.width = 1921;
		warnManifest.height = 1079;
		warnManifest.shots[ 0 ].camera.crane = { pivot: [ 0, 0, 0 ], armLength: 4 };
		warnManifest.shots[ 1 ].stepFps = 48;
		warnManifest.shots[ 2 ].set = 'undeclared_set';

		const warnRes = validateShotManifest( warnManifest );
		assert.strictEqual( warnRes.valid, true );
		assert.ok( warnRes.warnings.length >= 5 );
		assert.ok( warnRes.warnings.some( ( w ) => w.includes( 'odd' ) ) );
		assert.ok( warnRes.warnings.some( ( w ) => w.includes( 'both camera.rail and camera.crane' ) ) );
		assert.ok( warnRes.warnings.some( ( w ) => w.includes( 'stepFps' ) ) );
		assert.ok( warnRes.warnings.some( ( w ) => w.includes( 'undeclared_set' ) ) );

	} );

	it( 'resolveShotAtFrame resolves exact shot index, local/global time, shot cuts, and stepped timing', () => {

		const { normalized } = validateShotManifest( makeSampleManifest() );

		// Frame 0: start of shot 0 -> isShotCut true
		const f0 = resolveShotAtFrame( normalized, 0 );
		assert.strictEqual( f0.shot.id, 'shot_01_establishing' );
		assert.strictEqual( f0.shotIndex, 0 );
		assert.strictEqual( f0.localFrame, 0 );
		assertClose( f0.localTime, 0 );
		assertClose( f0.globalTime, 0 );
		assert.strictEqual( f0.isShotCut, true );

		// Frame 59: final frame of shot 0 -> isShotCut false
		const f59 = resolveShotAtFrame( normalized, 59 );
		assert.strictEqual( f59.shotIndex, 0 );
		assert.strictEqual( f59.localFrame, 59 );
		assertClose( f59.localTime, 59 / 24, 1e-9 );
		assert.strictEqual( f59.isShotCut, false );

		// Frame 60: cut into shot 1 -> isShotCut true, localFrame 0
		const f60 = resolveShotAtFrame( normalized, 60 );
		assert.strictEqual( f60.shot.id, 'shot_02_hero_comic' );
		assert.strictEqual( f60.shotIndex, 1 );
		assert.strictEqual( f60.localFrame, 0 );
		assertClose( f60.localTime, 0 );
		assertClose( f60.globalTime, 60 / 24, 1e-9 );
		assert.strictEqual( f60.isShotCut, true );

		// Frame 61 in shot 1 (stepFps=12 at fps=24 -> on-twos holds steppedLocalTime at 0)
		const f61 = resolveShotAtFrame( normalized, 61 );
		assert.strictEqual( f61.shotIndex, 1 );
		assert.strictEqual( f61.localFrame, 1 );
		assertClose( f61.localTime, 1 / 24, 1e-9 );
		assertClose( f61.steppedLocalTime, 0, 1e-9 );
		assert.strictEqual( f61.isShotCut, false );

		// Frame 62 advances on-twos steppedLocalTime to 1/12s
		const f62 = resolveShotAtFrame( normalized, 62 );
		assertClose( f62.steppedLocalTime, 1 / 12, 1e-9 );

		// Fractional sub-frame for motion blur
		const f60Half = resolveShotAtFrame( normalized, 60.5 );
		assert.strictEqual( f60Half.shotIndex, 1 );
		assertClose( f60Half.localFrame, 0.5, 1e-9 );
		assertClose( f60Half.globalTime, 60.5 / 24, 1e-9 );
		assert.strictEqual( f60Half.isShotCut, false );

		// Final frame of film (174)
		const fLast = resolveShotAtFrame( normalized, 174 );
		assert.strictEqual( fLast.shot.id, 'shot_03_sunset_tag' );
		assert.strictEqual( fLast.shotIndex, 2 );
		assert.strictEqual( fLast.localFrame, 24 );

		// Out of range returns null
		assert.strictEqual( resolveShotAtFrame( normalized, - 1 ), null );
		assert.strictEqual( resolveShotAtFrame( normalized, 175 ), null );
		assert.throws( () => resolveShotAtFrame( normalized, Number.NaN ) );

		// Auto-normalizes raw valid manifest and rejects invalid manifest
		const rawResolved = resolveShotAtFrame( makeSampleManifest(), 60 );
		assert.strictEqual( rawResolved.shot.id, 'shot_02_hero_comic' );
		assert.strictEqual( rawResolved.isShotCut, true );
		assert.throws( () => resolveShotAtFrame( { name: 'broken', shots: [] }, 0 ) );

	} );

	it( 'createShotManifestPlan splits shots into contiguous non-crossing chunks ready for HeadlessRunner & concatMp4Chunks', () => {

		const { normalized } = validateShotManifest( makeSampleManifest() );

		// Default (unbounded maxChunkFrames): exactly 1 chunk per shot
		const perShot = createShotManifestPlan( normalized );
		assert.strictEqual( perShot.length, 3 );
		assert.strictEqual( perShot[ 0 ].shotId, 'shot_01_establishing' );
		assert.strictEqual( perShot[ 0 ].fromFrame, 0 );
		assert.strictEqual( perShot[ 0 ].toFrame, 59 );
		assert.strictEqual( perShot[ 1 ].fromFrame, 60 );
		assert.strictEqual( perShot[ 1 ].toFrame, 149 );
		assert.strictEqual( perShot[ 2 ].fromFrame, 150 );
		assert.strictEqual( perShot[ 2 ].toFrame, 174 );

		// Bounded maxChunkFrames = 50 -> [0..49], [50..59], [60..109], [110..149], [150..174]
		const chunked = createShotManifestPlan( normalized, { maxChunkFrames: 50 } );
		assert.strictEqual( chunked.length, 5 );

		const expectedRanges = [
			{ shotId: 'shot_01_establishing', fromFrame: 0, toFrame: 49, frameCount: 50 },
			{ shotId: 'shot_01_establishing', fromFrame: 50, toFrame: 59, frameCount: 10 },
			{ shotId: 'shot_02_hero_comic', fromFrame: 60, toFrame: 109, frameCount: 50 },
			{ shotId: 'shot_02_hero_comic', fromFrame: 110, toFrame: 149, frameCount: 40 },
			{ shotId: 'shot_03_sunset_tag', fromFrame: 150, toFrame: 174, frameCount: 25 }
		];

		const seenChunkIds = new Set();
		let totalFrames = 0;

		for ( let i = 0; i < chunked.length; i ++ ) {

			const job = chunked[ i ];
			const exp = expectedRanges[ i ];

			assert.ok( typeof job.chunkId === 'string' && job.chunkId.length > 0 );
			assert.strictEqual( seenChunkIds.has( job.chunkId ), false, 'chunkId must be unique' );
			seenChunkIds.add( job.chunkId );

			assert.strictEqual( job.shotId, exp.shotId );
			assert.strictEqual( job.fromFrame, exp.fromFrame );
			assert.strictEqual( job.toFrame, exp.toFrame );
			assert.strictEqual( job.frameCount, exp.frameCount );
			assert.ok( job.frameCount <= 50 );
			assert.strictEqual( job.width, 1920 );
			assert.strictEqual( job.height, 1080 );
			assert.strictEqual( job.fps, 24 );
			assert.strictEqual( job.renderer, 'webgpu' );

			if ( i > 0 ) {

				assert.strictEqual( job.fromFrame, chunked[ i - 1 ].toFrame + 1, 'Chunks must be strictly contiguous' );

			}

			totalFrames += job.frameCount;

		}

		assert.strictEqual( totalFrames, normalized.durationInFrames );
		assert.strictEqual( chunked[ 4 ].bitrate, 40000000 );

		// Invalid maxChunkFrames rejected
		assert.throws( () => createShotManifestPlan( normalized, { maxChunkFrames: 0 } ), RangeError );
		assert.throws( () => createShotManifestPlan( normalized, { maxChunkFrames: - 10 } ), RangeError );
		assert.throws( () => createShotManifestPlan( normalized, { maxChunkFrames: 12.5 } ), RangeError );

	} );

} );

describe( 'AnamorphicFlareNode & Rusty3JS barrel exports', () => {

	it( 'creates an AnamorphicFlareNode with live uniforms and compiles clean WGSL', () => {

		const colorTex = new DataTexture( new Uint8Array( 4 ), 1, 1 );
		const flare = anamorphicFlare( texture( colorTex ), {
			threshold: 1.4,
			knee: 0.4,
			intensity: 0.5,
			stretch: 0.22,
			streakTint: '#7ec8ff',
			ghostIntensity: 0.08,
			taps: 5
		} );

		assert.strictEqual( flare instanceof AnamorphicFlareNode, true );
		assert.strictEqual( flare.isAnamorphicFlareNode, true );
		assert.strictEqual( flare.taps, 5 );
		assertClose( flare.threshold.value, 1.4 );
		assertClose( flare.intensity.value, 0.5 );
		assertClose( flare.stretch.value, 0.22 );
		assertClose( flare.ghostIntensity.value, 0.08 );

		// Live mutation without rebuild
		flare.intensity.value = 0.75;
		assertClose( flare.intensity.value, 0.75 );

		// Composes into CinePostNode and compiles to valid WGSL
		const wgsl = generateCode(
			() => cinePost( flare, { vignetteIntensity: 0.25 } ),
			'wgsl',
			createWGSLRenderer( false )
		);
		assert.ok( typeof wgsl === 'string' && wgsl.length > 200 );

	} );

	it( 'exposes all studio subsystems through the Rusty3JS barrel entrypoints', () => {

		assert.strictEqual( typeof AnimationBarrel.LipSyncTrack, 'function' );
		assert.strictEqual( typeof AnimationBarrel.SquashStretchModifier, 'function' );
		assert.strictEqual( typeof AnimationBarrel.CrowdInstancer, 'function' );
		assert.strictEqual( typeof CineWebGPUBarrel.applyLookPreset, 'function' );
		assert.strictEqual( typeof CineWebGPUBarrel.volumetricFog, 'function' );
		assert.strictEqual( typeof CineWebGPUBarrel.anamorphicFlare, 'function' );
		assert.strictEqual( typeof CineWebGPUBarrel.CinematicGI, 'function' );
		assert.strictEqual( typeof CineWebGPUBarrel.separableSSS, 'function' );
		assert.strictEqual( typeof OfflineWebGPUBarrel.validateShotManifest, 'function' );
		assert.strictEqual( typeof OfflineWebGPUBarrel.OfflineAccumulatorWebGPU, 'function' );

	} );

} );
