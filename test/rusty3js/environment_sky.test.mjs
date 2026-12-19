import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	BackSide,
	BufferAttribute,
	BufferGeometry,
	DirectionalLight,
	Mesh,
	MeshBasicMaterial,
	MeshBasicNodeMaterial,
	PerspectiveCamera,
	WGSLNodeBuilder,
	WebGPUCoordinateSystem
} from 'three/webgpu';
import { float, vec3, vec4 } from 'three/tsl';

import { generateCode } from '../unit/tsl/code.js';

import {
	STUDIO_HDRI_PRESETS,
	StudioHDRIEnvironment,
	createStudioEnvironmentTexture
} from '../../examples/jsm/environments/StudioHDRIEnvironment.js';
import {
	SKY_TIME_PRESETS,
	PhysicalSkyNode,
	physicalSky
} from '../../examples/jsm/tsl/display/PhysicalSkyNode.js';
import { volumetricFog } from '../../examples/jsm/tsl/display/VolumetricFogNode.js';
import { cinePost } from '../../examples/jsm/tsl/display/CinePostNode.js';

function assertClose( actual, expected, eps = 1e-5, message ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, eps=${ eps }`
	);

}

function createWGSLRenderer() {

	return {
		backend: {
			isWebGPUBackend: true,
			compatibilityMode: false,
			utils: {
				getTextureSampleData: () => ( { primarySamples: 1 } )
			}
		},
		coordinateSystem: WebGPUCoordinateSystem,
		reversedDepthBuffer: false,
		debug: { diagnostics: { keywords: false } }
	};

}

describe( 'StudioHDRIEnvironment', () => {

	const EXPECTED_PRESETS = [
		'SOFTBOX_GALLERY',
		'WARM_STUDIO',
		'COOL_PRODUCT',
		'GOLDEN_HOUR',
		'NIGHT_NEON',
		'OVERCAST_DAY'
	];

	it( 'exports six deeply frozen physically calibrated studio IBL presets', () => {

		assert.deepStrictEqual( Object.keys( STUDIO_HDRI_PRESETS ), EXPECTED_PRESETS );
		assert.strictEqual( Object.isFrozen( STUDIO_HDRI_PRESETS ), true );

		for ( const key of EXPECTED_PRESETS ) {

			const preset = STUDIO_HDRI_PRESETS[ key ];
			assert.strictEqual( preset.name, key );
			assert.strictEqual( Object.isFrozen( preset ), true );
			assert.strictEqual( Object.isFrozen( preset.dome ), true );
			assert.strictEqual( Object.isFrozen( preset.panels ), true );
			assert.ok( preset.panels.length >= 4, `${ key } defines at least 4 light panels` );

		}

	} );

	it( 'builds HDR emissive light-panel geometry (> 1.0 linear RGB) for all 6 presets', () => {

		for ( const key of EXPECTED_PRESETS ) {

			const env = new StudioHDRIEnvironment( key );
			const preset = STUDIO_HDRI_PRESETS[ key ];

			assert.strictEqual( env.isStudioHDRIEnvironment, true );
			assert.strictEqual( env.presetName, key );
			assert.strictEqual( env.children.length, 1 + preset.panels.length );

			const dome = env.children.find( ( c ) => c.userData.role === 'dome' );
			assert.ok( dome && dome.isMesh, `${ key } has an enclosure dome mesh` );
			assert.ok( dome.material instanceof MeshBasicMaterial );
			assert.strictEqual( dome.material.side, BackSide );
			assert.strictEqual( dome.material.vertexColors, true );
			assert.strictEqual( dome.material.toneMapped, false );
			assert.ok( dome.geometry.getAttribute( 'color' ), `${ key } dome has linear HDR vertex colors` );

			const panels = env.children.filter( ( c ) => c.userData.role === 'panel' );
			assert.strictEqual( panels.length, preset.panels.length );

			let maxRadiance = 0;

			for ( const panel of panels ) {

				assert.ok( panel.material instanceof MeshBasicMaterial );
				assert.strictEqual( panel.material.toneMapped, false );

				const c = panel.material.color;
				const peak = Math.max( c.r, c.g, c.b );
				if ( peak > maxRadiance ) maxRadiance = peak;

			}

			assert.ok( maxRadiance > 1.0, `${ key } must contain HDR panel radiance > 1.0 (got ${ maxRadiance })` );

			if ( key === 'GOLDEN_HOUR' ) {

				const sunDisk = panels.find( ( p ) => p.name === 'sun_glow_disk' );
				assert.ok( sunDisk, 'GOLDEN_HOUR includes sun_glow_disk panel' );
				assert.ok( sunDisk.userData.intensity > 12, 'GOLDEN_HOUR sun disk intensity > 12' );
				assert.ok( sunDisk.material.color.r > 12, 'GOLDEN_HOUR sun disk linear HDR red channel > 12' );
				assert.ok( sunDisk.material.color.r > sunDisk.material.color.g && sunDisk.material.color.g > sunDisk.material.color.b );

			}

			if ( key === 'NIGHT_NEON' ) {

				const cyanPanel = panels.find( ( p ) => p.name === 'neon_cyan_sign' );
				const magentaPanel = panels.find( ( p ) => p.name === 'neon_magenta_sign' );
				assert.ok( cyanPanel && cyanPanel.material.color.b > cyanPanel.material.color.r * 5 );
				assert.ok( magentaPanel && magentaPanel.material.color.r > magentaPanel.material.color.g * 5 );

			}

			if ( key === 'OVERCAST_DAY' ) {

				assert.ok( maxRadiance > 1.0 && maxRadiance < 3.0, 'OVERCAST_DAY remains soft with zero harsh specular spikes' );

			}

			env.dispose();

		}

	} );

	it( 'supports setPreset, rotationY, exposure, saturation, and rejects unknown presets safely', () => {

		const env = new StudioHDRIEnvironment( 'SOFTBOX_GALLERY', {
			exposure: 1.0,
			rotationY: Math.PI / 4,
			saturation: 1.0
		} );

		assertClose( env.rotation.y, Math.PI / 4 );
		assertClose( env.rotationY, Math.PI / 4 );

		const baseKey = env.children.find( ( c ) => c.name === 'key_softbox_warm' );
		const baseR = baseKey.material.color.r;
		const baseG = baseKey.material.color.g;
		const baseB = baseKey.material.color.b;

		// Exposure linearly scales panel HDR radiance
		env.setPreset( 'softbox_gallery', { exposure: 2.0, rotationY: Math.PI / 2 } );
		assert.strictEqual( env.presetName, 'SOFTBOX_GALLERY' );
		assertClose( env.rotation.y, Math.PI / 2 );

		const scaledKey = env.children.find( ( c ) => c.name === 'key_softbox_warm' );
		assertClose( scaledKey.material.color.r, baseR * 2.0, 1e-4 );
		assertClose( scaledKey.material.color.g, baseG * 2.0, 1e-4 );
		assertClose( scaledKey.material.color.b, baseB * 2.0, 1e-4 );

		// Saturation = 0 neutralizes chromatic channels to equal luminance
		env.setPreset( 'NIGHT_NEON', { exposure: 1.0, saturation: 0.0 } );
		assert.strictEqual( env.presetName, 'NIGHT_NEON' );
		const desatCyan = env.children.find( ( c ) => c.name === 'neon_cyan_sign' );
		assertClose( desatCyan.material.color.r, desatCyan.material.color.g, 1e-4 );
		assertClose( desatCyan.material.color.g, desatCyan.material.color.b, 1e-4 );

		// Unknown preset throws and leaves current scene intact
		const prevChildrenCount = env.children.length;
		assert.throws( () => new StudioHDRIEnvironment( 'UNKNOWN_STUDIO' ) );
		assert.throws( () => new StudioHDRIEnvironment( '' ) );
		assert.throws( () => new StudioHDRIEnvironment( null ) );
		assert.throws( () => env.setPreset( 'NOT_A_PRESET' ) );
		assert.strictEqual( env.presetName, 'NIGHT_NEON' );
		assert.strictEqual( env.children.length, prevChildrenCount );

		env.dispose();

	} );

	it( 'disposes all internal geometries and materials cleanly and integrates with generatePMREM & createStudioEnvironmentTexture', () => {

		const env = new StudioHDRIEnvironment( 'COOL_PRODUCT' );

		const disposedGeometries = new Set();
		const disposedMaterials = new Set();

		for ( const child of env.children ) {

			if ( child.isMesh ) {

				const geom = child.geometry;
				const mat = child.material;

				if ( ! geom._wrappedForTest ) {

					const origDispose = geom.dispose.bind( geom );
					geom._wrappedForTest = true;
					geom.dispose = () => {

						disposedGeometries.add( geom );
						origDispose();

					};

				}

				if ( ! mat._wrappedForTest ) {

					const origDispose = mat.dispose.bind( mat );
					mat._wrappedForTest = true;
					mat.dispose = () => {

						disposedMaterials.add( mat );
						origDispose();

					};

				}

			}

		}

		const expectedMatCount = env.children.length;
		env.dispose();
		assert.strictEqual( env.children.length, 0 );
		assert.strictEqual( disposedMaterials.size, expectedMatCount );
		assert.ok( disposedGeometries.size >= 2 );

		// Idempotent second dispose
		env.dispose();

		// Test generatePMREM and createStudioEnvironmentTexture lifecycle with a mock PMREMGenerator
		const calls = [];
		let rtDisposed = 0;

		class MockPMREMGenerator {

			constructor( renderer ) {

				calls.push( { op: 'construct', renderer } );

			}

			fromScene( scene, sigma ) {

				calls.push( { op: 'fromScene', scene, sigma } );
				return {
					texture: { isTexture: true, name: 'mockPMREMTexture' },
					dispose() {

						rtDisposed ++;

					}
				};

			}

			dispose() {

				calls.push( { op: 'disposeGenerator' } );

			}

		}

		const mockRenderer = { isWebGPURenderer: true };
		const handle = createStudioEnvironmentTexture( mockRenderer, 'WARM_STUDIO', {
			exposure: 1.25,
			sigma: 0.06,
			PMREMGenerator: MockPMREMGenerator
		} );

		assert.strictEqual( calls.length, 3 );
		assert.strictEqual( calls[ 0 ].op, 'construct' );
		assert.strictEqual( calls[ 0 ].renderer, mockRenderer );
		assert.strictEqual( calls[ 1 ].op, 'fromScene' );
		assert.strictEqual( calls[ 1 ].scene, handle.environmentScene );
		assertClose( calls[ 1 ].sigma, 0.06 );
		assert.strictEqual( calls[ 2 ].op, 'disposeGenerator' );
		assert.strictEqual( handle.texture, handle.renderTarget.texture );
		assert.strictEqual( handle.environmentScene.presetName, 'WARM_STUDIO' );

		handle.dispose();
		handle.dispose(); // idempotent
		assert.strictEqual( rtDisposed, 1 );
		assert.strictEqual( handle.environmentScene.children.length, 0 );

		// generatePMREM requires renderer
		assert.throws( () => new StudioHDRIEnvironment().generatePMREM( null ), TypeError );

	} );

} );

describe( 'PhysicalSkyNode (WebGPU TSL)', () => {

	const EXPECTED_SKY_PRESETS = [
		'DAWN',
		'MORNING',
		'NOON',
		'GOLDEN_HOUR',
		'TWILIGHT',
		'NIGHT'
	];

	it( 'exports six frozen SKY_TIME_PRESETS with complete atmospheric parameters', () => {

		assert.deepStrictEqual( Object.keys( SKY_TIME_PRESETS ), EXPECTED_SKY_PRESETS );
		assert.strictEqual( Object.isFrozen( SKY_TIME_PRESETS ), true );

		for ( const key of EXPECTED_SKY_PRESETS ) {

			const p = SKY_TIME_PRESETS[ key ];
			assert.strictEqual( p.name, key );
			assert.strictEqual( Object.isFrozen( p ), true );
			assert.strictEqual( Object.isFrozen( p.horizonTint ), true );
			assert.strictEqual( typeof p.sunElevationDeg, 'number' );
			assert.strictEqual( typeof p.sunAzimuthDeg, 'number' );
			assert.strictEqual( typeof p.turbidity, 'number' );
			assert.strictEqual( typeof p.rayleigh, 'number' );
			assert.strictEqual( typeof p.mieCoefficient, 'number' );
			assert.strictEqual( typeof p.mieDirectionalG, 'number' );
			assert.strictEqual( typeof p.exposure, 'number' );
			assert.strictEqual( typeof p.starIntensity, 'number' );
			assert.strictEqual( p.horizonTint.length, 3 );

		}

		assert.ok( SKY_TIME_PRESETS.NOON.sunElevationDeg > 50 );
		assert.strictEqual( SKY_TIME_PRESETS.NOON.starIntensity, 0 );
		assert.ok( SKY_TIME_PRESETS.NIGHT.sunElevationDeg < - 15 );
		assert.ok( SKY_TIME_PRESETS.NIGHT.starIntensity >= 0.8 );

	} );

	it( 'initializes defaults, applies presets, and updates sunDirection via setSunAngles', () => {

		const sky = physicalSky();
		assert.ok( sky instanceof PhysicalSkyNode );
		assert.strictEqual( sky.isPhysicalSkyNode, true );
		assert.strictEqual( PhysicalSkyNode.type, 'PhysicalSkyNode' );

		assertClose( sky.sunDirection.value.length(), 1.0, 1e-6 );
		assertClose( sky.turbidity.value, 2.5 );
		assertClose( sky.rayleigh.value, 2.0 );
		assertClose( sky.mieCoefficient.value, 0.005 );
		assertClose( sky.mieDirectionalG.value, 0.82 );
		assertClose( sky.sunIntensity.value, 22.0 );
		assertClose( sky.sunDiskSize.value, 0.9994 );
		assertClose( sky.groundColor.value.x, 0.08 );
		assertClose( sky.groundColor.value.y, 0.09 );
		assertClose( sky.groundColor.value.z, 0.11 );
		assertClose( sky.horizonHaze.value, 0.35 );
		assertClose( sky.starIntensity.value, 0.0 );
		assertClose( sky.exposure.value, 1.0 );

		// Cardinal angles and elevation accuracy
		assert.strictEqual( sky.setSunAngles( 30, 90 ), sky );
		assertClose( sky.sunDirection.value.length(), 1.0, 1e-6 );
		assertClose( sky.sunDirection.value.y, Math.sin( 30 * Math.PI / 180 ), 1e-6 );
		assertClose( sky.sunDirection.value.x, Math.cos( 30 * Math.PI / 180 ), 1e-6 );
		assertClose( sky.sunDirection.value.z, 0.0, 1e-6 );

		sky.setSunAngles( 0, 180 );
		assertClose( sky.sunDirection.value.x, 0.0, 1e-6 );
		assertClose( sky.sunDirection.value.y, 0.0, 1e-6 );
		assertClose( sky.sunDirection.value.z, 1.0, 1e-6 );

		// Preset application and unknown preset rejection
		for ( const key of EXPECTED_SKY_PRESETS ) {

			assert.strictEqual( sky.applyPreset( key ), sky );
			const p = SKY_TIME_PRESETS[ key ];
			assert.strictEqual( sky.presetName, key );
			assertClose( sky.turbidity.value, p.turbidity );
			assertClose( sky.rayleigh.value, p.rayleigh );
			assertClose( sky.mieCoefficient.value, p.mieCoefficient );
			assertClose( sky.mieDirectionalG.value, p.mieDirectionalG );
			assertClose( sky.exposure.value, p.exposure );
			assertClose( sky.starIntensity.value, p.starIntensity );
			assertClose( sky.sunDirection.value.y, Math.sin( p.sunElevationDeg * Math.PI / 180 ), 1e-6 );

		}

		assert.throws( () => sky.applyPreset( 'UNKNOWN_TIME' ) );
		assert.throws( () => sky.applyPreset( '' ) );
		assert.throws( () => sky.applyPreset( null ) );

	} );

	it( 'setTimeOfDay(0..24) produces a strictly monotonic diurnal elevation curve and activates night starfield', () => {

		const sky = physicalSky();
		const elevations = [];
		const starValues = [];

		for ( let h = 0; h <= 24; h ++ ) {

			sky.setTimeOfDay( h );
			assertClose( sky.sunDirection.value.length(), 1.0, 1e-6 );
			elevations.push( sky.sunDirection.value.y );
			starValues.push( sky.starIntensity.value );

		}

		// Strictly monotonically increasing from midnight (0h) to solar noon (12h)
		for ( let h = 1; h <= 12; h ++ ) {

			assert.ok(
				elevations[ h ] > elevations[ h - 1 ],
				`Expected elevation to rise between ${ h - 1 }h (${ elevations[ h - 1 ] }) and ${ h }h (${ elevations[ h ] })`
			);

		}

		// Strictly monotonically decreasing from solar noon (12h) back to midnight (24h)
		for ( let h = 13; h <= 24; h ++ ) {

			assert.ok(
				elevations[ h ] < elevations[ h - 1 ],
				`Expected elevation to fall between ${ h - 1 }h (${ elevations[ h - 1 ] }) and ${ h }h (${ elevations[ h ] })`
			);

		}

		// Periodic boundary & key astronomical milestones
		assertClose( elevations[ 0 ], elevations[ 24 ], 1e-6, '0h and 24h wrap smoothly' );
		assertClose( elevations[ 6 ], 0.0, 1e-6, '6h sunrise crosses horizon' );
		assertClose( elevations[ 18 ], 0.0, 1e-6, '18h sunset crosses horizon' );
		assert.ok( elevations[ 12 ] > 0.9, '12h noon reaches high sun elevation' );
		assert.ok( elevations[ 0 ] < - 0.9, '0h midnight is deep below horizon' );

		// Starfield off during daytime and strongly active at night
		assertClose( starValues[ 12 ], 0.0, 1e-6, 'Stars off at noon' );
		assertClose( starValues[ 10 ], 0.0, 1e-6, 'Stars off mid-morning' );
		assert.ok( starValues[ 0 ] >= 0.8, 'Stars active at midnight' );
		assert.ok( starValues[ 22 ] >= 0.8, 'Stars active late night' );
		assert.ok( starValues[ 19 ] > 0.2 && starValues[ 19 ] <= 0.85, 'Stars emerge during evening twilight' );

		// Horizon turbidity peaks near dawn/golden hour compared to clear noon
		sky.setTimeOfDay( 12 );
		const noonTurbidity = sky.turbidity.value;
		sky.setTimeOfDay( 17.5 );
		const goldenTurbidity = sky.turbidity.value;
		assert.ok( goldenTurbidity > noonTurbidity, 'Golden hour turbidity exceeds clear noon' );

	} );

	it( 'syncSunLight shifts position, warm-vs-noon color temperature, and moonlight intensity realistically', () => {

		const sky = physicalSky();
		const sunLight = new DirectionalLight();

		// Noon: crisp white-blue, strong intensity
		sky.applyPreset( 'NOON' ).syncSunLight( sunLight, 60 );
		assertClose( sunLight.position.length(), 60, 1e-4 );
		assertClose( sunLight.position.y, sky.sunDirection.value.y * 60, 1e-4 );
		const noonR = sunLight.color.r;
		const noonB = sunLight.color.b;
		const noonIntensity = sunLight.intensity;
		assert.ok( noonB >= noonR, `Noon sunlight should be crisp white-blue (r=${ noonR }, b=${ noonB })` );

		// Golden hour: warm amber (R >> B), lower intensity than noon
		sky.applyPreset( 'GOLDEN_HOUR' ).syncSunLight( sunLight, 50 );
		assertClose( sunLight.position.length(), 50, 1e-4 );
		const goldenR = sunLight.color.r;
		const goldenG = sunLight.color.g;
		const goldenB = sunLight.color.b;
		const goldenIntensity = sunLight.intensity;
		assert.ok( goldenR > goldenG && goldenG > goldenB, 'Golden hour sunlight is warm amber (R > G > B)' );
		assert.ok( goldenR / goldenB > noonR / noonB * 2.0, 'Golden hour is significantly warmer than noon' );
		assert.ok( goldenIntensity < noonIntensity, 'Golden hour sun is softer than noon' );

		// Night: dim cool moonlight (B > G > R)
		sky.applyPreset( 'NIGHT' ).syncSunLight( sunLight, 40 );
		assertClose( sunLight.position.length(), 40, 1e-4 );
		assert.ok( sunLight.color.b > sunLight.color.g && sunLight.color.g > sunLight.color.r, 'Night light is cool blue moonlight' );
		assert.ok( sunLight.intensity < 0.5 && sunLight.intensity < goldenIntensity, 'Night moonlight is dim' );

	} );

	it( 'syncVolumetricFog keeps VolumetricFogNode sunDirection, sunColor, and ambientColor synchronized', () => {

		const cam = new PerspectiveCamera( 50, 16 / 9, 0.1, 200 );
		const fog = volumetricFog( vec4( 0.2, 0.2, 0.2, 1.0 ), float( 0.5 ), cam );
		const sky = physicalSky( { preset: 'GOLDEN_HOUR' } );

		assert.strictEqual( sky.syncVolumetricFog( fog ), sky );
		assertClose( fog.sunDirection.value.x, sky.sunDirection.value.x, 1e-6 );
		assertClose( fog.sunDirection.value.y, sky.sunDirection.value.y, 1e-6 );
		assertClose( fog.sunDirection.value.z, sky.sunDirection.value.z, 1e-6 );
		assert.ok( fog.sunColor.value.x > fog.sunColor.value.z * 2.0, 'Golden hour fog sunColor is warm amber' );

		sky.applyPreset( 'NOON' ).syncVolumetricFog( fog );
		assertClose( fog.sunDirection.value.y, sky.sunDirection.value.y, 1e-6 );
		assert.ok( fog.ambientColor.value.z > fog.ambientColor.value.x, 'Noon fog ambientColor is cool blue sky' );

		sky.applyPreset( 'NIGHT' ).syncVolumetricFog( fog );
		assert.ok( fog.ambientColor.value.x < 0.15 && fog.ambientColor.value.z > fog.ambientColor.value.x, 'Night fog ambientColor is deep indigo' );

	} );

	it( 'compiles cleanly to valid WGSL across daytime, night, custom direction, composed post, and GLSL modes', () => {

		const mockWebGPURenderer = createWGSLRenderer();

		// 1. Daytime NOON compilation to WGSL
		const wgslDay = generateCode(
			() => physicalSky( { preset: 'NOON' } ),
			'wgsl',
			mockWebGPURenderer
		);

		assert.ok( typeof wgslDay === 'string' && wgslDay.length > 200, 'Daytime WGSL should be non-empty' );
		assert.ok( wgslDay.includes( 'exp(' ), 'WGSL includes Beer-Lambert atmospheric extinction exp()' );
		assert.ok( wgslDay.includes( 'pow(' ), 'WGSL includes Henyey-Greenstein and zenith/horizon pow()' );
		assert.ok( wgslDay.includes( 'smoothstep(' ), 'WGSL includes solar disk and horizon smoothstep()' );
		assert.ok( wgslDay.includes( '0.1031' ), 'WGSL includes deterministic procedural starfield hash' );

		// 2. Night mode compilation to WGSL (sun below horizon, starfield enabled)
		const wgslNight = generateCode(
			() => physicalSky( { preset: 'NIGHT' } ),
			'wgsl',
			mockWebGPURenderer
		);

		assert.ok( typeof wgslNight === 'string' && wgslNight.length > 200, 'Night WGSL should be non-empty' );
		assert.ok( wgslNight.includes( '0.1031' ), 'Night WGSL includes procedural starfield hash' );

		// 3. Golden hour with explicit custom directionNode
		const wgslCustomDir = generateCode(
			() => physicalSky( {
				preset: 'GOLDEN_HOUR',
				directionNode: vec3( 0.0, 0.25, - 0.968 )
			} ),
			'wgsl',
			mockWebGPURenderer
		);
		assert.ok( wgslCustomDir.includes( 'exp(' ) && wgslCustomDir.includes( 'pow(' ) );

		// 4. Composed into CinePostNode
		const wgslComposed = generateCode(
			() => cinePost( physicalSky( { preset: 'DAWN' } ), { halationStrength: 0.25 } ),
			'wgsl',
			mockWebGPURenderer
		);
		assert.ok( wgslComposed.includes( 'exp(' ) && wgslComposed.includes( '0.2126' ) );

		// 5. GLSL fallback compilation
		const glslCode = generateCode(
			() => physicalSky( { preset: 'TWILIGHT' } ),
			'glsl'
		);
		assert.ok( glslCode.includes( 'exp(' ) && glslCode.includes( 'pow(' ) );

		// 6. Sky-dome mesh compilation with active camera uses positionWorld - cameraPosition
		const domeGeom = new BufferGeometry();
		domeGeom.setAttribute( 'position', new BufferAttribute( new Float32Array( 9 ), 3 ) );
		const domeMesh = new Mesh( domeGeom, new MeshBasicNodeMaterial() );
		const domeBuilder = new WGSLNodeBuilder( domeMesh, mockWebGPURenderer );
		domeBuilder.camera = new PerspectiveCamera();
		domeBuilder.setShaderStage( 'fragment' );
		const domeFlow = domeBuilder.flowStagesNode( physicalSky( { preset: 'NOON' } ) );
		assert.ok( domeFlow.code.includes( 'v_positionWorld' ) && domeFlow.code.includes( 'cameraPosition' ) );

		// 7. scene.backgroundNode compilation uses positionWorldDirection (translation-independent)
		const bgMat = new MeshBasicNodeMaterial();
		bgMat.name = 'Background.material';
		const bgMesh = new Mesh( domeGeom, bgMat );
		bgMesh.name = 'Background.mesh';
		const bgBuilder = new WGSLNodeBuilder( bgMesh, mockWebGPURenderer );
		bgBuilder.camera = new PerspectiveCamera();
		bgBuilder.setShaderStage( 'fragment' );
		const bgFlow = bgBuilder.flowStagesNode( physicalSky( { preset: 'NIGHT' } ) );
		assert.ok( bgFlow.code.includes( 'positionWorldDirection' ) );

		domeGeom.dispose();
		domeMesh.material.dispose();
		bgMat.dispose();

	} );

} );
