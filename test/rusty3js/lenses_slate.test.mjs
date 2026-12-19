import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	DataTexture,
	PerspectiveCamera
} from 'three/webgpu';
import { texture } from 'three/tsl';

import { CineCamera, SENSOR_PRESETS } from '../../examples/jsm/cine/CineCamera.js';
import {
	CINEMA_LENS_PROFILES,
	listCinemaLenses,
	getCinemaLensProfile,
	applyCinemaLens
} from '../../examples/jsm/cine/LensPresetLibrary.js';
import {
	formatSlateMetadata,
	generateSlateSVG,
	generateSlateHTML
} from '../../examples/jsm/cine/CinemaSlateGenerator.js';
import { validateShotManifest } from '../../examples/jsm/offline/ShotManifest.js';
import { lensEffects } from '../../examples/jsm/tsl/display/LensEffectsNode.js';
import { anamorphicFlare } from '../../examples/jsm/tsl/display/AnamorphicFlareNode.js';
import { bokehDoF } from '../../examples/jsm/tsl/display/BokehDoFNode.js';
import { cinePost } from '../../examples/jsm/tsl/display/CinePostNode.js';

function assertClose( actual, expected, eps = 1e-5, message ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, eps=${ eps }`
	);

}

function createDummyTexture() {

	const tex = new DataTexture( new Uint8Array( 2 * 2 * 4 ), 2, 2 );
	tex.needsUpdate = true;
	return tex;

}

function makeSampleShotManifest() {

	return {
		name: 'Solaris Echo',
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
			{ id: 'orbit_dock', path: 'sets/orbit_dock.glb' },
			{ id: 'bridge_deck', path: 'sets/bridge_deck.glb' }
		],
		shots: [
			{
				id: 'shot_01_docking',
				durationFrames: 48,
				look: 'BLADE_RUNNER_NOIR',
				set: 'orbit_dock',
				camera: {
					preset: 'ANAMORPHIC_2X',
					focalLength: 40,
					fStop: 2.0,
					focusDistance: 7.5
				},
				meta: {
					notes: 'Anamorphic push-in toward docking bay.'
				}
			},
			{
				id: 'shot_02_portrait',
				durationFrames: 72,
				look: 'PIXAR_WARM',
				set: 'bridge_deck',
				camera: {
					preset: 'FULL_FRAME',
					focalLength: 85,
					fStop: 1.4,
					focusDistance: 2.2
				},
				meta: {
					notes: 'Tight hero portrait on Leica 85mm.'
				}
			},
			{
				id: 'shot_03_vista',
				durationFrames: 36,
				look: 'ANIME_GOLDEN_HOUR',
				set: 'bridge_deck',
				camera: {
					preset: 'ARRI_ALEXA_65',
					focalLength: 24,
					fStop: 1.8,
					focusDistance: 12.0
				},
				meta: {
					notes: 'Large-format wide skyline reveal.'
				}
			}
		]
	};

}

describe( 'LensPresetLibrary — CINEMA_LENS_PROFILES & getCinemaLensProfile', () => {

	const EXPECTED_LENSES = [
		'ZEISS_MASTER_PRIME_35',
		'ZEISS_MASTER_PRIME_50',
		'COOKE_S4_50',
		'PANAVISION_C_SERIES_40',
		'LEICA_SUMMILUX_85',
		'ARRI_SIGNATURE_24',
		'VINTAGE_HELIOS_58',
		'MACRO_100'
	];

	it( 'exports deeply frozen catalog of all 8 iconic cinema lenses with valid optical metadata', () => {

		assert.strictEqual( Object.isFrozen( CINEMA_LENS_PROFILES ), true );
		assert.deepStrictEqual( Object.keys( CINEMA_LENS_PROFILES ), EXPECTED_LENSES );

		const listed = listCinemaLenses();
		assert.deepStrictEqual( listed, EXPECTED_LENSES );
		listed.push( 'MUTATED_LENS' );
		assert.strictEqual( listCinemaLenses().length, 8 );

		for ( const key of EXPECTED_LENSES ) {

			const profile = CINEMA_LENS_PROFILES[ key ];
			assert.ok( profile, `Missing lens profile ${ key }` );
			assert.strictEqual( profile.name, key );
			assert.strictEqual( Object.isFrozen( profile ), true );
			assert.strictEqual( Object.isFrozen( profile.lensEffects ), true );
			assert.strictEqual( Object.isFrozen( profile.anamorphicFlare ), true );
			assert.strictEqual( Object.isFrozen( profile.anamorphicFlare.streakTint ), true );
			assert.strictEqual( Object.isFrozen( profile.bokeh ), true );
			assert.strictEqual( Object.isFrozen( profile.coating ), true );
			assert.strictEqual( Object.isFrozen( profile.coating.gain ), true );

			assert.ok( SENSOR_PRESETS[ profile.sensorPreset ], `${ key } uses valid SENSOR_PRESETS key` );
			assert.ok( profile.focalLength >= 14 && profile.focalLength <= 200 );
			assert.ok( profile.tStop >= 0.95 && profile.tStop <= 16 );
			assert.strictEqual( profile.fStop, profile.tStop );
			assert.ok( profile.focusBreathing >= 0 && profile.focusBreathing <= 1 );
			assert.ok( profile.apertureBlades >= 5 && profile.apertureBlades <= 16 );
			assert.strictEqual( profile.anamorphicFlare.streakTint.length, 3 );
			assert.strictEqual( profile.coating.gain.length, 3 );

		}

	} );

	it( 'captures distinct authentic optical signatures across anamorphic, modern, classic, portrait, vintage, and macro lenses', () => {

		const panavision = CINEMA_LENS_PROFILES.PANAVISION_C_SERIES_40;
		const zeiss50 = CINEMA_LENS_PROFILES.ZEISS_MASTER_PRIME_50;
		const zeiss35 = CINEMA_LENS_PROFILES.ZEISS_MASTER_PRIME_35;
		const cooke50 = CINEMA_LENS_PROFILES.COOKE_S4_50;
		const leica85 = CINEMA_LENS_PROFILES.LEICA_SUMMILUX_85;
		const arri24 = CINEMA_LENS_PROFILES.ARRI_SIGNATURE_24;
		const helios58 = CINEMA_LENS_PROFILES.VINTAGE_HELIOS_58;
		const macro100 = CINEMA_LENS_PROFILES.MACRO_100;

		// Panavision C-Series 40mm: 2x anamorphic squeeze, cobalt-blue horizontal streaks, strong barrel distortion
		assert.strictEqual( panavision.sensorPreset, 'ANAMORPHIC_2X' );
		assert.strictEqual( panavision.anamorphicSqueeze, 2.0 );
		assert.ok( panavision.anamorphicFlare.intensity > 0.35 );
		assert.ok( panavision.anamorphicFlare.stretch > 0.20 );
		assert.ok( panavision.anamorphicFlare.streakTint[ 2 ] > panavision.anamorphicFlare.streakTint[ 0 ], 'Panavision streak is blue-dominant' );
		assert.ok( panavision.lensEffects.distortion < - 0.04, 'Panavision exhibits pronounced barrel mumps' );

		// Zeiss Master Prime 50mm & 35mm: near-zero rectilinear distortion, virtually zero focus breathing, zero anamorphic flare
		assert.ok( Math.abs( zeiss50.lensEffects.distortion ) < 0.005 );
		assert.ok( zeiss50.focusBreathing <= 0.02 );
		assert.strictEqual( zeiss50.anamorphicFlare.intensity, 0.0 );
		assert.strictEqual( zeiss35.anamorphicFlare.intensity, 0.0 );
		assert.strictEqual( zeiss35.focalLength, 35 );
		assert.strictEqual( zeiss50.tStop, 1.3 );

		// Cooke S4 50mm: warm amber coating ("Cooke Look"), warmer than Zeiss 50
		assert.ok( cooke50.coating.warmth > 0 );
		assert.ok( cooke50.coating.gain[ 0 ] > cooke50.coating.gain[ 2 ], 'Cooke coating favors warm red over blue' );
		assert.ok( cooke50.lensEffects.bloomStrength > zeiss50.lensEffects.bloomStrength );
		assert.strictEqual( cooke50.anamorphicFlare.intensity, 0.0 );

		// Leica Summilux-C 85mm: fast T1.4 portrait prime, subtle telephoto pincushion, high bokehGain
		assert.strictEqual( leica85.focalLength, 85 );
		assert.strictEqual( leica85.tStop, 1.4 );
		assert.ok( leica85.lensEffects.distortion > 0, '85mm portrait prime has slight pincushion' );
		assert.ok( leica85.bokeh.bokehGain > zeiss50.bokeh.bokehGain );

		// ARRI Signature Prime 24mm: Large-Format ALEXA 65 gate, 11-blade iris
		assert.strictEqual( arri24.sensorPreset, 'ARRI_ALEXA_65' );
		assert.strictEqual( arri24.focalLength, 24 );
		assert.strictEqual( arri24.apertureBlades, 11 );

		// Vintage Helios 58mm: pronounced swirly bokeh, heavy corner CA, dreamy veiling glare, warm amber streaks
		assert.ok( helios58.bokeh.swirl > 0.5, 'Vintage Helios has signature swirly bokeh character' );
		assert.ok( helios58.lensEffects.chromaticAberration > zeiss50.lensEffects.chromaticAberration * 5 );
		assert.ok( helios58.lensEffects.bloomStrength > 0.25 );
		assert.ok( helios58.anamorphicFlare.intensity > 0 );
		assert.ok( helios58.anamorphicFlare.streakTint[ 0 ] > helios58.anamorphicFlare.streakTint[ 2 ], 'Helios flare is warm amber' );

		// Macro 100mm: flat-field near-zero distortion and apochromatic minimal CA
		assert.strictEqual( macro100.focalLength, 100 );
		assert.strictEqual( macro100.tStop, 2.8 );
		assert.ok( Math.abs( macro100.lensEffects.distortion ) <= 0.002 );
		assert.ok( macro100.lensEffects.chromaticAberration <= 0.0005 );

	} );

	it( 'deep-clones profiles on case-insensitive lookup and throws informative error for unknown lenses', () => {

		const a = getCinemaLensProfile( 'cooke_s4_50' );
		const b = getCinemaLensProfile( '  Panavision-C-Series-40  ' );

		assert.strictEqual( a.name, 'COOKE_S4_50' );
		assert.strictEqual( b.name, 'PANAVISION_C_SERIES_40' );
		assert.strictEqual( Object.isFrozen( a ), false );

		// Mutating returned deep clone must not affect catalog or subsequent lookups
		a.focalLength = 999;
		a.lensEffects.distortion = 0.5;
		a.anamorphicFlare.streakTint[ 0 ] = 0.0;
		a.coating.gain[ 0 ] = 2.5;

		const fresh = getCinemaLensProfile( 'COOKE_S4_50' );
		assert.strictEqual( fresh.focalLength, 50 );
		assertClose( fresh.lensEffects.distortion, CINEMA_LENS_PROFILES.COOKE_S4_50.lensEffects.distortion, 1e-9 );
		assertClose( fresh.coating.gain[ 0 ], CINEMA_LENS_PROFILES.COOKE_S4_50.coating.gain[ 0 ], 1e-9 );

		// Unknown lens errors list available lenses
		assert.throws(
			() => getCinemaLensProfile( 'NONEXISTENT_LENS_99' ),
			( err ) => {

				assert.ok( err instanceof Error );
				assert.ok( err.message.includes( 'NONEXISTENT_LENS_99' ) );
				assert.ok( err.message.includes( 'ZEISS_MASTER_PRIME_50' ) );
				assert.ok( err.message.includes( 'PANAVISION_C_SERIES_40' ) );
				return true;

			}
		);

		assert.throws( () => getCinemaLensProfile( '' ), /Available lenses/ );
		assert.throws( () => getCinemaLensProfile( null ), /Available lenses/ );

	} );

} );

describe( 'LensPresetLibrary — applyCinemaLens', () => {

	it( 'drives real CineCamera, LensEffectsNode, AnamorphicFlareNode, BokehDoFNode, CinePostNode, and mock accumulator', () => {

		const colorTex = texture( createDummyTexture() );
		const depthTex = texture( createDummyTexture() );

		const camera = new CineCamera( { sensorPreset: 'FULL_FRAME', focalLength: 50, fStop: 2.8, focusDistance: 4.0 } );
		const leNode = lensEffects( colorTex );
		const flareNode = anamorphicFlare( colorTex );
		const dofNode = bokehDoF( colorTex, depthTex, camera );
		const postNode = cinePost( colorTex );
		const accumulator = { apertureBlades: 0, anamorphicSqueeze: 1.0, apertureRotation: 0 };

		// 1. Apply Panavision C-Series 40mm 2x Anamorphic
		const appliedAnamorphic = applyCinemaLens( 'PANAVISION_C_SERIES_40', {
			camera,
			lensEffects: leNode,
			anamorphicFlare: flareNode,
			bokehDoF: dofNode,
			cinePost: postNode,
			accumulator
		} );

		assert.strictEqual( appliedAnamorphic.name, 'PANAVISION_C_SERIES_40' );

		// CineCamera optics + projection synced
		assert.strictEqual( camera.sensorPreset, 'ANAMORPHIC_2X' );
		assert.strictEqual( camera.anamorphicSqueeze, 2.0 );
		assert.strictEqual( camera.focalLength, 40 );
		assert.strictEqual( camera.fStop, 2.0 );
		assertClose( camera.focusBreathing, 0.28, 1e-6 );
		assert.strictEqual( camera.apertureBlades, 7 );
		assert.ok( camera.getHorizontalFOV() > 75, '2x anamorphic squeeze widens horizontal FOV' );

		// LensEffectsNode live uniforms
		assertClose( leNode.distortion.value, - 0.068, 1e-6 );
		assertClose( leNode.distortionCubic.value, - 0.018, 1e-6 );
		assertClose( leNode.chromaticAberration.value, 0.0065, 1e-6 );
		assertClose( leNode.bloomStrength.value, 0.24, 1e-6 );
		assertClose( leNode.bloomThreshold.value, 0.95, 1e-6 );

		// AnamorphicFlareNode cobalt blue streaks
		assertClose( flareNode.intensity.value, 0.52, 1e-6 );
		assertClose( flareNode.stretch.value, 0.28, 1e-6 );
		assertClose( flareNode.streakTint.value.x, 0.36, 1e-6 );
		assertClose( flareNode.streakTint.value.y, 0.68, 1e-6 );
		assertClose( flareNode.streakTint.value.z, 1.0, 1e-6 );

		// BokehDoFNode synced with camera + bokehGain updated
		assertClose( dofNode.focalLength.value, 40, 1e-6 );
		assertClose( dofNode.fStop.value, 2.0, 1e-6 );
		assertClose( dofNode.focusDistance.value, 4.0, 1e-6 );
		assertClose( dofNode.sensorHeight.value, SENSOR_PRESETS.ANAMORPHIC_2X.height, 1e-6 );
		assertClose( dofNode.bokehGain.value, 1.65, 1e-6 );

		// CinePostNode coating tint applied to slope & saturation
		assertClose( postNode.slope.value.x, 0.985, 1e-6 );
		assertClose( postNode.slope.value.y, 0.995, 1e-6 );
		assertClose( postNode.slope.value.z, 1.028, 1e-6 );
		assertClose( postNode.saturation.value, 0.97, 1e-6 );

		// Accumulator updated
		assert.strictEqual( accumulator.apertureBlades, 7 );
		assert.strictEqual( accumulator.anamorphicSqueeze, 2.0 );

		// 2. Switch to spherical Zeiss Master Prime 50mm -> flare intensity cleanly drops to 0!
		applyCinemaLens( 'ZEISS_MASTER_PRIME_50', {
			camera,
			lensEffects: leNode,
			anamorphicFlare: flareNode,
			bokehDoF: dofNode,
			cinePost: postNode,
			accumulator
		} );

		assert.strictEqual( camera.sensorPreset, 'SUPER_35' );
		assert.strictEqual( camera.anamorphicSqueeze, 1.0 );
		assert.strictEqual( camera.focalLength, 50 );
		assert.strictEqual( camera.fStop, 1.3 );
		assert.strictEqual( camera.apertureBlades, 9 );
		assert.strictEqual( flareNode.intensity.value, 0.0 );
		assertClose( leNode.distortion.value, - 0.002, 1e-6 );
		assertClose( dofNode.focalLength.value, 50, 1e-6 );
		assertClose( dofNode.fStop.value, 1.3, 1e-6 );
		assertClose( dofNode.sensorHeight.value, SENSOR_PRESETS.SUPER_35.height, 1e-6 );
		assertClose( dofNode.bokehGain.value, 1.30, 1e-6 );
		assertClose( postNode.slope.value.x, 0.992, 1e-6 );
		assertClose( postNode.saturation.value, 1.01, 1e-6 );
		assert.strictEqual( accumulator.apertureBlades, 9 );
		assert.strictEqual( accumulator.anamorphicSqueeze, 1.0 );

		// 3. Switch to Vintage Helios 58mm -> warm amber flare streaks & blade rotation
		applyCinemaLens( 'VINTAGE_HELIOS_58', {
			camera,
			lensEffects: leNode,
			anamorphicFlare: flareNode,
			bokehDoF: dofNode,
			cinePost: postNode,
			accumulator
		} );

		assert.ok( flareNode.intensity.value > 0 );
		assert.ok( flareNode.streakTint.value.x > flareNode.streakTint.value.z, 'Helios streak tint is warm amber' );
		assertClose( accumulator.apertureRotation, 0.22, 1e-6 );
		assertClose( postNode.slope.value.x, 1.045, 1e-6 );
		assertClose( postNode.saturation.value, 0.90, 1e-6 );

	} );

	it( 'supports overrides, blendCoating/applyCoating flags, partial/empty targets, and plain PerspectiveCamera', () => {

		const colorTex = texture( createDummyTexture() );
		const depthTex = texture( createDummyTexture() );

		// Omitted / empty / null targets must succeed cleanly and return resolved profile
		const resNoTargets = applyCinemaLens( 'COOKE_S4_50' );
		assert.strictEqual( resNoTargets.name, 'COOKE_S4_50' );

		const resEmpty = applyCinemaLens( 'ARRI_SIGNATURE_24', {} );
		assert.strictEqual( resEmpty.focalLength, 24 );

		const resNulls = applyCinemaLens( 'MACRO_100', {
			camera: null,
			lensEffects: null,
			anamorphicFlare: null,
			bokehDoF: null,
			cinePost: null,
			accumulator: null
		} );
		assert.strictEqual( resNulls.focalLength, 100 );

		// Standard PerspectiveCamera compatibility + overrides
		const perspCam = new PerspectiveCamera( 50, 16 / 9, 0.1, 1000 );
		const initialFov = perspCam.fov;
		const flareNode = anamorphicFlare( colorTex );
		const dofNode = bokehDoF( colorTex, depthTex, perspCam );
		const postNode = cinePost( colorTex, { slope: [ 1.1, 1.0, 0.9 ], saturation: 1.2 } );

		const overridden = applyCinemaLens(
			'LEICA_SUMMILUX_85',
			{
				camera: perspCam,
				anamorphicFlare: flareNode,
				bokehDoF: dofNode,
				cinePost: postNode
			},
			{
				tStop: 2.0,
				anamorphicFlare: { intensity: 0.18 },
				applyCoating: false
			}
		);

		assert.strictEqual( overridden.tStop, 2.0 );
		assert.strictEqual( overridden.fStop, 2.0 );
		assert.ok( perspCam.fov < initialFov, '85mm focal length narrows plain PerspectiveCamera FOV' );
		assertClose( perspCam.getFocalLength(), 85, 1e-4 );
		assert.strictEqual( 'fStop' in perspCam, false, 'Does not pollute PerspectiveCamera shape' );
		assertClose( flareNode.intensity.value, 0.18, 1e-6, 'Override enables flare on spherical lens' );
		assertClose( dofNode.focalLength.value, 85, 1e-4 );
		assertClose( dofNode.fStop.value, 2.0, 1e-6, 'Falls back to lens profile fStop for PerspectiveCamera' );

		// applyCoating: false preserves existing CinePostNode values
		assertClose( postNode.slope.value.x, 1.1, 1e-6 );
		assertClose( postNode.saturation.value, 1.2, 1e-6 );

		// blendCoating: true multiplies coating onto existing CinePostNode grade
		applyCinemaLens( 'COOKE_S4_50', { cinePost: postNode }, { blendCoating: true } );
		assertClose( postNode.slope.value.x, 1.1 * 1.035, 1e-6 );
		assertClose( postNode.saturation.value, 1.2 * 1.04, 1e-6 );

	} );

} );

describe( 'CinemaSlateGenerator — formatSlateMetadata, generateSlateSVG & generateSlateHTML', () => {

	it( 'normalizes default metadata and extracts shot metadata directly from a real ShotManifest + shotIndex', () => {

		const defaults = formatSlateMetadata();
		assert.strictEqual( defaults.take, 1 );
		assert.strictEqual( defaults.camera, 'A-CAM' );
		assert.strictEqual( defaults.lens, '35mm T2.0' );
		assert.strictEqual( defaults.sensor, 'FULL_FRAME' );
		assert.strictEqual( defaults.fps, 30 );
		assert.strictEqual( defaults.width, 1920 );
		assert.strictEqual( defaults.height, 1080 );
		assert.strictEqual( defaults.resolution, '1920x1080' );
		assert.strictEqual( defaults.colorSpace, 'AgX -> Rec.709' );
		assert.strictEqual( defaults.lookPreset, 'PIXAR_WARM' );
		assert.strictEqual( defaults.timecode, '00:00:00:00' );
		assert.match( defaults.date, /^\d{4}-\d{2}-\d{2}$/ );
		assert.strictEqual( defaults.notes, '' );

		// Raw ShotManifest + shotIndex 0
		const rawManifest = makeSampleShotManifest();
		const m0 = formatSlateMetadata( { manifest: rawManifest, shotIndex: 0 } );
		assert.strictEqual( m0.project, 'Solaris Echo' );
		assert.strictEqual( m0.scene, 'orbit_dock' );
		assert.strictEqual( m0.shot, 'shot_01_docking' );
		assert.strictEqual( m0.lens, '40mm T2.0' );
		assert.strictEqual( m0.sensor, 'ANAMORPHIC_2X' );
		assert.strictEqual( m0.fps, 24 );
		assert.strictEqual( m0.width, 1920 );
		assert.strictEqual( m0.height, 1080 );
		assert.strictEqual( m0.lookPreset, 'BLADE_RUNNER_NOIR' );
		assert.strictEqual( m0.timecode, '00:00:00:00' );
		assert.strictEqual( m0.startFrame, 0 );
		assert.strictEqual( m0.durationFrames, 48 );
		assert.strictEqual( m0.notes, 'Anamorphic push-in toward docking bay.' );

		// Validated normalized ShotManifest + shotIndex 1 (starts at frame 48 @ 24fps => 00:00:02:00)
		const validation = validateShotManifest( rawManifest );
		assert.strictEqual( validation.valid, true );

		const m1 = formatSlateMetadata( {
			manifest: validation.normalized,
			shotIndex: 1,
			take: 3,
			director: 'D. Villeneuve',
			camera: 'B-CAM'
		} );
		assert.strictEqual( m1.project, 'Solaris Echo' );
		assert.strictEqual( m1.scene, 'bridge_deck' );
		assert.strictEqual( m1.shot, 'shot_02_portrait' );
		assert.strictEqual( m1.take, 3 );
		assert.strictEqual( m1.director, 'D. Villeneuve' );
		assert.strictEqual( m1.camera, 'B-CAM' );
		assert.strictEqual( m1.lens, '85mm T1.4' );
		assert.strictEqual( m1.sensor, 'FULL_FRAME' );
		assert.strictEqual( m1.lookPreset, 'PIXAR_WARM' );
		assert.strictEqual( m1.startFrame, 48 );
		assert.strictEqual( m1.durationFrames, 72 );
		assert.strictEqual( m1.timecode, '00:00:02:00' );

		// Shot 2 starts at frame 48 + 72 = 120 @ 24fps => 00:00:05:00
		const m2 = formatSlateMetadata( { manifest: validation, shotIndex: 2 } );
		assert.strictEqual( m2.shot, 'shot_03_vista' );
		assert.strictEqual( m2.lens, '24mm T1.8' );
		assert.strictEqual( m2.sensor, 'ARRI_ALEXA_65' );
		assert.strictEqual( m2.timecode, '00:00:05:00' );

		// Explicit overrides take precedence over manifest values
		const mOverride = formatSlateMetadata( {
			manifest: validation.normalized,
			shotIndex: 1,
			lens: 'Panavision C-Series 40mm T2.0',
			timecode: '01:02:03:04'
		} );
		assert.strictEqual( mOverride.lens, 'Panavision C-Series 40mm T2.0' );
		assert.strictEqual( mOverride.timecode, '01:02:03:04' );

		// Out-of-range shotIndex throws RangeError
		assert.throws(
			() => formatSlateMetadata( { manifest: rawManifest, shotIndex: 99 } ),
			RangeError
		);

	} );

	it( 'generates valid broadcast SVG with clapper bars, SCENE/SHOT/TAKE, tech strip, 7 SMPTE bars, grayscale wedge, and strict XML escaping', () => {

		const svg = generateSlateSVG( {
			project: 'Tom & Jerry <Directors Cut> "2026" \'A\'',
			scene: 'SC-04 & <INT>',
			shot: 'SH_12B',
			take: 4,
			director: 'A. "Ace" O\'Connor',
			camera: 'A-CAM',
			lens: '40mm T2.0 <Anamorphic>',
			sensor: 'ANAMORPHIC_2X',
			fps: 24,
			width: 1280,
			height: 720,
			colorSpace: 'AgX -> Rec.709',
			lookPreset: 'BLADE_RUNNER_NOIR',
			timecode: '01:14:22:08',
			date: '2026-12-19',
			notes: 'Check flare <intensity> & "highlights" \'ok\''
		} );

		// Root SVG with exact viewBox dimensions
		assert.ok( svg.startsWith( '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720"' ) );
		assert.ok( svg.endsWith( '</svg>' ) );

		// Angled white/black clapperboard stripes
		assert.ok( svg.includes( 'id="slate-clapper-sticks"' ) );
		assert.ok( svg.includes( '<polygon points="' ) );
		assert.ok( svg.includes( 'fill="#f2f5fa"' ) );
		assert.ok( svg.includes( 'fill="#10131a"' ) );

		// Production cells: SCENE / SHOT / TAKE
		assert.ok( svg.includes( 'id="slate-production-cells"' ) );
		assert.ok( svg.includes( '>SCENE</text>' ) );
		assert.ok( svg.includes( '>SHOT</text>' ) );
		assert.ok( svg.includes( '>TAKE</text>' ) );
		assert.ok( svg.includes( '>SH_12B</text>' ) );
		assert.ok( svg.includes( '>04</text>' ) );

		// Live timecode & technical strip
		assert.ok( svg.includes( 'id="slate-timecode"' ) );
		assert.ok( svg.includes( '>TIMECODE</text>' ) );
		assert.ok( svg.includes( '>01:14:22:08</text>' ) );
		assert.ok( svg.includes( 'id="slate-tech-strip"' ) );
		assert.ok( svg.includes( '>LENS</text>' ) );
		assert.ok( svg.includes( '>FPS</text>' ) );
		assert.ok( svg.includes( '>24 FPS</text>' ) );
		assert.ok( svg.includes( '>RES</text>' ) );
		assert.ok( svg.includes( '>1280x720</text>' ) );
		assert.ok( svg.includes( '>LOOK</text>' ) );
		assert.ok( svg.includes( '>BLADE_RUNNER_NOIR</text>' ) );
		assert.ok( svg.includes( '>COLOR</text>' ) );
		assert.ok( svg.includes( 'AgX -&gt; Rec.709' ) );

		// Authentic 7-bar SMPTE color reference bars
		assert.ok( svg.includes( 'id="slate-smpte-bars"' ) );
		const smpteColors = [ '#c0c0c0', '#c0c000', '#00c0c0', '#00c000', '#c000c0', '#c00000', '#0000c0' ];

		for ( const color of smpteColors ) {

			assert.ok( svg.includes( `fill="${ color }"` ), `Missing SMPTE color bar ${ color }` );

		}

		// 11-step grayscale step wedge (0% black -> 100% white)
		assert.ok( svg.includes( 'id="slate-grayscale-wedge"' ) );
		assert.ok( svg.includes( 'data-gray-step="0"' ) && svg.includes( 'fill="#000000"' ) );
		assert.ok( svg.includes( 'data-gray-step="50"' ) && svg.includes( 'fill="#808080"' ) );
		assert.ok( svg.includes( 'data-gray-step="100"' ) && svg.includes( 'fill="#ffffff"' ) );

		// Strict XML escaping of &, <, >, ", '
		assert.ok( svg.includes( 'TOM &amp; JERRY &lt;DIRECTORS CUT&gt; &quot;2026&quot; &#39;A&#39;' ) );
		assert.ok( svg.includes( 'SC-04 &amp; &lt;INT&gt;' ) );
		assert.ok( svg.includes( 'A. &quot;ACE&quot; O&#39;CONNOR' ) );
		assert.ok( svg.includes( '40mm T2.0 &lt;Anamorphic&gt;' ) );
		assert.ok( svg.includes( 'Check flare &lt;intensity&gt; &amp; &quot;highlights&quot; &#39;ok&#39;' ) );
		assert.strictEqual( svg.includes( '<Directors Cut>' ), false );
		assert.strictEqual( svg.includes( '<INT>' ), false );
		assert.strictEqual( svg.includes( '<intensity>' ), false );

	} );

	it( 'generates self-contained full-bleed HTML5 head-leader slate with safe JSON and manifest integration', () => {

		const rawManifest = makeSampleShotManifest();
		const html = generateSlateHTML( {
			manifest: rawManifest,
			shotIndex: 1,
			notes: 'Watch </script><img src=x onerror=alert(1)> safety!'
		} );

		assert.ok( html.startsWith( '<!DOCTYPE html>' ) );
		assert.ok( html.includes( '<html lang="en">' ) );
		assert.ok( html.includes( '<title>Solaris Echo' ) );
		assert.ok( html.includes( '<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080"' ) );
		assert.ok( html.includes( '100vw' ) && html.includes( '100vh' ) );
		assert.ok( html.includes( 'SHOT_02_PORTRAIT' ) );
		assert.ok( html.includes( '00:00:02:00' ) );
		assert.ok( html.includes( 'START F0048' ) );
		assert.ok( html.includes( 'id="slate-metadata"' ) );
		assert.ok( html.endsWith( '</html>' ) );

		// Must not allow </script> injection breakout
		assert.strictEqual( html.includes( '</script><img' ), false );
		assert.ok( html.includes( '&lt;/script&gt;&lt;img' ) );

	} );

} );
