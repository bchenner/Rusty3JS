import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	BufferAttribute,
	BufferGeometry,
	ClampToEdgeWrapping,
	Color,
	Data3DTexture,
	FloatType,
	LinearFilter,
	Mesh,
	MeshBasicNodeMaterial,
	NoToneMapping,
	PerspectiveCamera,
	PlaneGeometry,
	RGBAFormat,
	SRGBColorSpace,
	Scene,
	UnsignedByteType,
	Vector2,
	WGSLNodeBuilder,
	WebGPUCoordinateSystem
} from 'three/webgpu';
import { context, float, texture3D, vec3, vec4 } from 'three/tsl';

import { generateCode } from '../unit/tsl/code.js';

import { physicalSky } from '../../examples/jsm/tsl/display/PhysicalSkyNode.js';
import { lut3D } from '../../examples/jsm/tsl/display/LUT3DNode.js';
import {
	CLOUD_PRESETS,
	VolumetricCloudsNode,
	volumetricClouds
} from '../../examples/jsm/tsl/display/VolumetricCloudsNode.js';
import {
	FILM_LUT_PRESETS,
	parseCubeLUT,
	serializeCubeLUT,
	createLUTTexture3D,
	createFilmLUT,
	sampleLUT3D
} from '../../examples/jsm/cine/CubeLUTLoader.js';

function assertClose( actual, expected, eps = 1e-5, message = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, eps=${ eps }`
	);

}

function createWGSLRenderer() {

	return {
		isRenderer: true,
		backend: {
			isWebGPUBackend: true,
			compatibilityMode: false,
			capabilities: {
				getUniformBufferLimit: () => 65536
			},
			utils: {
				getTextureSampleData: () => ( { primarySamples: 1 } )
			}
		},
		coordinateSystem: WebGPUCoordinateSystem,
		reversedDepthBuffer: false,
		logarithmicDepthBuffer: false,
		depth: true,
		currentSamples: 1,
		toneMapping: NoToneMapping,
		outputColorSpace: SRGBColorSpace,
		lighting: { enabled: false },
		shadowMap: { enabled: false },
		contextNode: context(),
		library: {
			fromMaterial: ( mat ) => mat
		},
		debug: { diagnostics: { keywords: false } },
		getRenderTarget: () => null,
		getMRT: () => null,
		hasFeature: () => false
	};

}

/**
 * Verifies that every `pow( base, exp )` emitted in generated WGSL guards its base
 * with `max(...)`, `clamp(...)`, or a strictly positive numeric literal so Intel UHD
 * WebGPU never produces `pow(0, y)` NaNs.
 *
 * @param {string} wgsl - Generated WGSL shader code.
 * @param {string} label - Diagnostic label.
 */
function assertNoUnguardedPow( wgsl, label ) {

	assert.ok( typeof wgsl === 'string' && wgsl.length > 0, `${ label } must produce non-empty WGSL` );
	assert.ok( ! wgsl.includes( 'undefined' ), `${ label } WGSL must not contain undefined` );
	assert.ok( ! wgsl.includes( 'NaN' ), `${ label } WGSL must not contain NaN` );

	const regex = /\bpow\s*\(/g;
	let match;

	while ( ( match = regex.exec( wgsl ) ) !== null ) {

		let depth = 1;
		let i = match.index + match[ 0 ].length;
		let arg0 = '';

		while ( i < wgsl.length && depth > 0 ) {

			const ch = wgsl[ i ];

			if ( ch === '(' ) {

				depth ++;

			} else if ( ch === ')' ) {

				depth --;
				if ( depth === 0 ) break;

			} else if ( ch === ',' && depth === 1 ) {

				break;

			}

			arg0 += ch;
			i ++;

		}

		const trimmed = arg0.trim();
		const isPositiveLiteral = /^[0-9]*\.?[0-9]+([eE][+-]?[0-9]+)?f?$/.test( trimmed ) && parseFloat( trimmed ) > 0;
		const isGuarded = /\bmax\s*\(/.test( trimmed ) || /\bclamp\s*\(/.test( trimmed );

		assert.ok(
			isPositiveLiteral || isGuarded,
			`${ label } emitted potentially unguarded pow( ${ trimmed }, ... ) in WGSL`
		);

	}

}

function buildIdentityCubeText( size, options = {} ) {

	const title = options.title !== undefined ? options.title : 'Identity LUT';
	const dMin = options.domainMin || [ 0, 0, 0 ];
	const dMax = options.domainMax || [ 1, 1, 1 ];
	const lines = [
		'# Test comment header',
		'',
		`TITLE "${ title }"`,
		`LUT_3D_SIZE ${ size } # inline comment`,
		`DOMAIN_MIN ${ dMin[ 0 ] } ${ dMin[ 1 ] } ${ dMin[ 2 ] }`,
		`DOMAIN_MAX ${ dMax[ 0 ] } ${ dMax[ 1 ] } ${ dMax[ 2 ] }`,
		''
	];

	const inv = 1 / ( size - 1 );

	for ( let b = 0; b < size; b ++ ) {

		for ( let g = 0; g < size; g ++ ) {

			for ( let r = 0; r < size; r ++ ) {

				lines.push( `${ ( r * inv ).toFixed( 6 ) } ${ ( g * inv ).toFixed( 6 ) } ${ ( b * inv ).toFixed( 6 ) }` );

			}

		}

	}

	return lines.join( '\n' ) + '\n';

}

describe( 'VolumetricCloudsNode (WebGPU TSL)', () => {

	const EXPECTED_CLOUD_PRESETS = [
		'CUMULUS_FAIR',
		'GOLDEN_STRATUS',
		'STORM_OVERCAST',
		'SUNSET_WISPS',
		'MOONLIT_NIGHT'
	];

	it( 'exports five deeply frozen CLOUD_PRESETS with complete cloud layer parameters', () => {

		assert.deepStrictEqual( Object.keys( CLOUD_PRESETS ), EXPECTED_CLOUD_PRESETS );
		assert.strictEqual( Object.isFrozen( CLOUD_PRESETS ), true );

		for ( const key of EXPECTED_CLOUD_PRESETS ) {

			const p = CLOUD_PRESETS[ key ];
			assert.strictEqual( p.name, key );
			assert.strictEqual( Object.isFrozen( p ), true );
			assert.strictEqual( Object.isFrozen( p.windDirection ), true );
			assert.strictEqual( Object.isFrozen( p.sunDirection ), true );
			assert.strictEqual( Object.isFrozen( p.sunColor ), true );
			assert.strictEqual( Object.isFrozen( p.ambientColor ), true );
			assert.strictEqual( p.windDirection.length, 2 );
			assert.strictEqual( p.sunDirection.length, 3 );
			assert.strictEqual( p.sunColor.length, 3 );
			assert.strictEqual( p.ambientColor.length, 3 );
			assert.ok( p.coverage >= 0 && p.coverage <= 1, `${ key } coverage in [0, 1]` );
			assert.ok( p.cloudTop > p.cloudBottom, `${ key } cloudTop > cloudBottom` );
			assert.ok( p.density > 0 && p.scale > 0 && p.exposure > 0, `${ key } positive physical parameters` );

		}

		assert.ok( CLOUD_PRESETS.STORM_OVERCAST.coverage > CLOUD_PRESETS.SUNSET_WISPS.coverage );
		assert.ok( CLOUD_PRESETS.SUNSET_WISPS.cloudBottom > CLOUD_PRESETS.STORM_OVERCAST.cloudBottom );

	} );

	it( 'initializes defaults, clamps compile-time steps/lightSteps, applies all 5 presets, and updates time deterministically', () => {

		const clouds = volumetricClouds();
		assert.ok( clouds instanceof VolumetricCloudsNode );
		assert.strictEqual( clouds.isVolumetricCloudsNode, true );
		assert.strictEqual( VolumetricCloudsNode.type, 'VolumetricCloudsNode' );
		assert.strictEqual( clouds.skyNode, null );

		// Default uniforms and static step counts
		assert.strictEqual( clouds.steps, 16 );
		assert.strictEqual( clouds.lightSteps, 4 );
		assertClose( clouds.time.value, 0.0 );
		assertClose( clouds.coverage.value, 0.48 );
		assertClose( clouds.density.value, 0.95 );
		assertClose( clouds.softness.value, 0.35 );
		assertClose( clouds.cloudBottom.value, 1.6 );
		assertClose( clouds.cloudTop.value, 4.2 );
		assertClose( clouds.windDirection.value.x, 1.0 );
		assertClose( clouds.windDirection.value.y, 0.35 );
		assertClose( clouds.windSpeed.value, 0.06 );
		assertClose( clouds.sunDirection.value.length(), 1.0, 1e-6 );
		assertClose( clouds.silverLining.value, 0.75 );
		assertClose( clouds.scale.value, 0.28 );
		assertClose( clouds.exposure.value, 1.0 );

		// Compile-time clamping of steps [4, 48] and lightSteps [1, 8]
		const lowClamp = volumetricClouds( null, { steps: 1, lightSteps: 0 } );
		assert.strictEqual( lowClamp.steps, 4 );
		assert.strictEqual( lowClamp.lightSteps, 1 );

		const highClamp = volumetricClouds( { steps: 120, lightSteps: 32 } );
		assert.strictEqual( highClamp.steps, 48 );
		assert.strictEqual( highClamp.lightSteps, 8 );
		assert.strictEqual( highClamp.skyNode, null );

		// Pure-time deterministic wind clock via setTime(t)
		assert.strictEqual( clouds.setTime( 12.5 ), clouds );
		assertClose( clouds.time.value, 12.5 );
		clouds.setTime( 0.0 );
		assertClose( clouds.time.value, 0.0 );

		// Apply all 5 presets and verify uniform updates
		for ( const key of EXPECTED_CLOUD_PRESETS ) {

			assert.strictEqual( clouds.applyPreset( key ), clouds );
			const p = CLOUD_PRESETS[ key ];
			assert.strictEqual( clouds.presetName, key );
			assertClose( clouds.coverage.value, p.coverage );
			assertClose( clouds.density.value, p.density );
			assertClose( clouds.softness.value, p.softness );
			assertClose( clouds.cloudBottom.value, p.cloudBottom );
			assertClose( clouds.cloudTop.value, p.cloudTop );
			assertClose( clouds.windDirection.value.x, p.windDirection[ 0 ] );
			assertClose( clouds.windDirection.value.y, p.windDirection[ 1 ] );
			assertClose( clouds.windSpeed.value, p.windSpeed );
			assertClose( clouds.sunDirection.value.length(), 1.0, 1e-6 );
			assertClose( clouds.sunColor.value.x, p.sunColor[ 0 ] );
			assertClose( clouds.sunColor.value.y, p.sunColor[ 1 ] );
			assertClose( clouds.sunColor.value.z, p.sunColor[ 2 ] );
			assertClose( clouds.ambientColor.value.x, p.ambientColor[ 0 ] );
			assertClose( clouds.ambientColor.value.y, p.ambientColor[ 1 ] );
			assertClose( clouds.ambientColor.value.z, p.ambientColor[ 2 ] );
			assertClose( clouds.silverLining.value, p.silverLining );
			assertClose( clouds.scale.value, p.scale );
			assertClose( clouds.exposure.value, p.exposure );

		}

		// Case-insensitive preset + explicit overrides in constructor
		const custom = volumetricClouds( null, {
			preset: 'golden_stratus',
			coverage: 0.72,
			windDirection: new Vector2( - 0.5, 0.8 ),
			sunColor: new Color( 0.9, 0.4, 0.2 )
		} );
		assert.strictEqual( custom.presetName, 'GOLDEN_STRATUS' );
		assertClose( custom.coverage.value, 0.72 );
		assertClose( custom.windDirection.value.x, - 0.5 );
		assertClose( custom.windDirection.value.y, 0.8 );
		assertClose( custom.sunColor.value.x, 0.9 );
		assertClose( custom.density.value, CLOUD_PRESETS.GOLDEN_STRATUS.density );

		// Unknown presets throw without mutating existing presetName
		const prevPreset = clouds.presetName;
		assert.throws( () => clouds.applyPreset( 'UNKNOWN_CLOUD' ) );
		assert.throws( () => clouds.applyPreset( '' ) );
		assert.throws( () => clouds.applyPreset( null ) );
		assert.strictEqual( clouds.presetName, prevPreset );

	} );

	it( 'syncToSky( physicalSky() ) adapts sunDirection, warm amber sunset rims, crisp noon tops, and moonlit night tones', () => {

		const sky = physicalSky( { preset: 'NOON' } );
		const clouds = volumetricClouds( sky );

		// Constructor auto-syncs to passed PhysicalSkyNode
		assertClose( clouds.sunDirection.value.x, sky.sunDirection.value.x, 1e-6 );
		assertClose( clouds.sunDirection.value.y, sky.sunDirection.value.y, 1e-6 );
		assertClose( clouds.sunDirection.value.z, sky.sunDirection.value.z, 1e-6 );

		// Noon: crisp white tops (all channels near 1.0) + clear cool blue sky ambient
		assert.ok( clouds.sunColor.value.x > 0.92 && clouds.sunColor.value.y > 0.94 && clouds.sunColor.value.z > 0.95 );
		assert.ok( clouds.ambientColor.value.z > clouds.ambientColor.value.x, 'Noon cloud ambient is cool sky blue' );
		const noonWarmthRatio = clouds.sunColor.value.x / clouds.sunColor.value.z;

		// Golden hour: warm amber sunset cloud rims (R > G > B)
		sky.applyPreset( 'GOLDEN_HOUR' );
		assert.strictEqual( clouds.syncToSky( sky ), clouds );
		assertClose( clouds.sunDirection.value.x, sky.sunDirection.value.x, 1e-6 );
		assertClose( clouds.sunDirection.value.y, sky.sunDirection.value.y, 1e-6 );
		assertClose( clouds.sunDirection.value.z, sky.sunDirection.value.z, 1e-6 );
		const gSun = clouds.sunColor.value;
		assert.ok( gSun.x > gSun.y && gSun.y > gSun.z, 'Golden hour cloud sunColor is warm amber (R > G > B)' );
		assert.ok( ( gSun.x / gSun.z ) > noonWarmthRatio * 2.5, 'Golden hour rim is dramatically warmer than noon' );

		// Night: silver-blue moonlit clouds (B > G > R) and deep indigo ambient
		sky.applyPreset( 'NIGHT' );
		clouds.syncToSky( sky );
		assertClose( clouds.sunDirection.value.y, sky.sunDirection.value.y, 1e-6 );
		const nSun = clouds.sunColor.value;
		const nAmb = clouds.ambientColor.value;
		assert.ok( nSun.z > nSun.y && nSun.y > nSun.x, 'Night cloud lighting is cool silver-blue moonlight (B > G > R)' );
		assert.ok( nAmb.x < 0.12 && nAmb.z > nAmb.x, 'Night cloud ambient is deep indigo' );

		// Null-safe syncToSky
		assert.strictEqual( clouds.syncToSky( null ), clouds );

	} );

	it( 'compiles cleanly to valid WGSL standalone and composited over physicalSky() with zero unguarded pow(0, y) hazards', () => {

		const mockRenderer = createWGSLRenderer();

		// 1. Standalone volumetricClouds() (skyNode === null) -> returns vec4( cloudRGB, cloudAlpha )
		const wgslStandalone = generateCode(
			() => volumetricClouds( null, { preset: 'CUMULUS_FAIR', steps: 16, lightSteps: 4 } ),
			'wgsl',
			mockRenderer
		);

		assertNoUnguardedPow( wgslStandalone, 'VolumetricCloudsNode standalone' );
		assert.ok( wgslStandalone.includes( 'exp(' ), 'Standalone WGSL includes Beer-Powder exp()' );
		assert.ok( wgslStandalone.includes( 'pow(' ), 'Standalone WGSL includes dual-lobe Henyey-Greenstein pow()' );
		assert.ok( wgslStandalone.includes( '0.1031' ), 'Standalone WGSL includes hash-without-sine 3D fBm' );
		assert.ok( wgslStandalone.includes( '6371' ), 'Standalone WGSL includes curved Earth-shell radius 6371 km' );
		assert.ok( wgslStandalone.includes( 'smoothstep(' ), 'Standalone WGSL includes cumulus shaping & horizon smoothstep()' );

		// 2. Composited directly over PhysicalSkyNode (GOLDEN_HOUR + GOLDEN_STRATUS)
		const wgslComposited = generateCode(
			() => {

				const sky = physicalSky( { preset: 'GOLDEN_HOUR' } );
				return volumetricClouds( sky, { preset: 'GOLDEN_STRATUS', steps: 12, lightSteps: 3 } ).syncToSky( sky );

			},
			'wgsl',
			mockRenderer
		);

		assertNoUnguardedPow( wgslComposited, 'VolumetricCloudsNode + PhysicalSkyNode GOLDEN_HOUR' );
		assert.ok( wgslComposited.includes( 'exp(' ) && wgslComposited.includes( 'pow(' ) );
		assert.ok( wgslComposited.includes( '6371' ) );

		// 3. Composited over PhysicalSkyNode NIGHT + MOONLIT_NIGHT
		const wgslNight = generateCode(
			() => {

				const sky = physicalSky( { preset: 'NIGHT' } );
				return volumetricClouds( sky, { preset: 'MOONLIT_NIGHT' } ).syncToSky( sky );

			},
			'wgsl',
			mockRenderer
		);

		assertNoUnguardedPow( wgslNight, 'VolumetricCloudsNode + PhysicalSkyNode NIGHT' );

		// 4. Composited over vec3 color node with custom directionNode
		const wgslCustomDir = generateCode(
			() => volumetricClouds( vec3( 0.15, 0.35, 0.72 ), {
				preset: 'SUNSET_WISPS',
				directionNode: vec3( 0.0, 0.35, - 0.936 )
			} ),
			'wgsl',
			mockRenderer
		);
		assertNoUnguardedPow( wgslCustomDir, 'VolumetricCloudsNode vec3 sky + custom direction' );

		// 5. GLSL fallback compilation
		const glslCode = generateCode(
			() => volumetricClouds( physicalSky( { preset: 'NOON' } ), { preset: 'STORM_OVERCAST' } ),
			'glsl'
		);
		assert.ok( glslCode.includes( 'exp(' ) && glslCode.includes( 'pow(' ) );

		// 6. Direct WGSLNodeBuilder verification: sky-dome mesh vs scene.backgroundNode
		const domeGeom = new BufferGeometry();
		domeGeom.setAttribute( 'position', new BufferAttribute( new Float32Array( 9 ), 3 ) );

		const domeMesh = new Mesh( domeGeom, new MeshBasicNodeMaterial() );
		const domeBuilder = new WGSLNodeBuilder( domeMesh, mockRenderer );
		domeBuilder.camera = new PerspectiveCamera();
		domeBuilder.setShaderStage( 'fragment' );
		const domeFlow = domeBuilder.flowStagesNode( volumetricClouds( physicalSky( { preset: 'NOON' } ) ) );
		assert.ok( domeFlow.code.includes( 'v_positionWorld' ) && domeFlow.code.includes( 'cameraPosition' ) );
		assertNoUnguardedPow( domeBuilder.getCodes( 'fragment' ) + '\n' + domeFlow.code, 'VolumetricCloudsNode sky-dome WGSLNodeBuilder' );

		const bgMat = new MeshBasicNodeMaterial();
		bgMat.name = 'Background.material';
		const bgMesh = new Mesh( domeGeom, bgMat );
		bgMesh.name = 'Background.mesh';
		const bgBuilder = new WGSLNodeBuilder( bgMesh, mockRenderer );
		bgBuilder.camera = new PerspectiveCamera();
		bgBuilder.setShaderStage( 'fragment' );
		const bgFlow = bgBuilder.flowStagesNode( volumetricClouds( physicalSky( { preset: 'DAWN' } ) ) );
		assert.ok( bgFlow.code.includes( 'positionWorldDirection' ) );
		assertNoUnguardedPow( bgBuilder.getCodes( 'fragment' ) + '\n' + bgFlow.code, 'VolumetricCloudsNode background WGSLNodeBuilder' );

		// 7. Full WGSLNodeBuilder.build() (vertex + fragment shaders) with non-shadowed inner light loop
		const fullGeom = new PlaneGeometry( 2, 2 );
		const fullMat = new MeshBasicNodeMaterial();
		fullMat.name = 'Background.material';
		const fullSky = physicalSky( { preset: 'GOLDEN_HOUR' } );
		fullMat.colorNode = volumetricClouds( fullSky, { preset: 'GOLDEN_STRATUS', steps: 16, lightSteps: 4 } ).syncToSky( fullSky );
		const fullMesh = new Mesh( fullGeom, fullMat );
		fullMesh.name = 'Background.mesh';
		const fullBuilder = new WGSLNodeBuilder( fullMesh, mockRenderer );
		fullBuilder.scene = new Scene();
		fullBuilder.camera = new PerspectiveCamera();
		fullBuilder.build();
		assert.ok( fullBuilder.vertexShader.length > 100 && ! fullBuilder.vertexShader.includes( 'undefined' ) );
		assert.ok( fullBuilder.fragmentShader.includes( 'var li : i32' ), 'Inner light loop uses distinct variable name li' );
		assertNoUnguardedPow( fullBuilder.fragmentShader, 'VolumetricCloudsNode full WGSLNodeBuilder.build()' );

		fullGeom.dispose();
		fullMat.dispose();
		domeGeom.dispose();
		domeMesh.material.dispose();
		bgMat.dispose();

	} );

} );

describe( 'CubeLUTLoader (.cube 3D LUT + Procedural Film Stocks)', () => {

	const EXPECTED_FILM_PRESETS = [
		'KODAK_2383',
		'FUJI_3513',
		'ARRI_LOGC_REC709',
		'BLEACH_BYPASS',
		'TEAL_ORANGE',
		'NOIR_SILVER',
		'BLENDER_AGX',
		'BLENDER_AGX_PUNCHY'
	];

	it( 'parseCubeLUT parses TITLE, comments, blank lines, DOMAIN_MIN/MAX, scientific notation, and validates errors strictly', () => {

		const cubeText = [
			'# Adobe / DaVinci Resolve 3D LUT',
			'',
			'TITLE "Cinema #1 Warm Look" # trailing title comment',
			'LUT_3D_SIZE 2',
			'DOMAIN_MIN -0.1 0.0 0.05 # lower domain',
			'DOMAIN_MAX 1.2 1.0 1.5',
			'',
			'# 8 corners in R-fastest, G-middle, B-slowest order',
			'0.0e0  0.000  0.000',
			'1.0    0.0    0.0  # red corner',
			'0.0    1.0    0.0',
			'1.0    1.0    0.0',
			'0.0    0.0    1.0',
			'1.0    0.0    1.0',
			'0.0    1.0    1.0',
			'1.0e0  1.0    1.0'
		].join( '\r\n' );

		const parsed = parseCubeLUT( cubeText );
		assert.strictEqual( parsed.title, 'Cinema #1 Warm Look' );
		assert.strictEqual( parsed.size, 2 );
		assert.deepStrictEqual( parsed.domainMin, [ - 0.1, 0.0, 0.05 ] );
		assert.deepStrictEqual( parsed.domainMax, [ 1.2, 1.0, 1.5 ] );
		assert.ok( parsed.data instanceof Float32Array );
		assert.strictEqual( parsed.data.length, 2 * 2 * 2 * 3 );

		// Verify R-fastest ordering: index 1 is (R=1, G=0, B=0), index 2 is (R=0, G=1, B=0), index 4 is (R=0, G=0, B=1)
		assertClose( parsed.data[ 3 ], 1.0 );
		assertClose( parsed.data[ 4 ], 0.0 );
		assertClose( parsed.data[ 5 ], 0.0 );
		assertClose( parsed.data[ 6 ], 0.0 );
		assertClose( parsed.data[ 7 ], 1.0 );
		assertClose( parsed.data[ 14 ], 1.0 );

		// Malformed / truncated .cube files must throw
		assert.throws( () => parseCubeLUT( null ), TypeError );
		assert.throws( () => parseCubeLUT( 123 ), TypeError );
		assert.throws( () => parseCubeLUT( '# Missing size\n0 0 0\n' ) );
		assert.throws( () => parseCubeLUT( 'LUT_1D_SIZE 4\n0 0 0\n1 1 1\n' ) );
		assert.throws( () => parseCubeLUT( 'LUT_3D_SIZE 1\n0 0 0\n' ) );
		assert.throws( () => parseCubeLUT( 'LUT_3D_SIZE 2.5\n0 0 0\n' ) );
		assert.throws( () => parseCubeLUT( 'LUT_3D_SIZE 2\nDOMAIN_MIN 1 0 0\nDOMAIN_MAX 0.5 1 1\n' + '0 0 0\n'.repeat( 8 ) ) );

		// Truncated (7 entries instead of 8)
		assert.throws( () => parseCubeLUT( 'LUT_3D_SIZE 2\n' + '0 0 0\n'.repeat( 7 ) ) );

		// Extra entry (9 entries instead of 8)
		assert.throws( () => parseCubeLUT( 'LUT_3D_SIZE 2\n' + '0 0 0\n'.repeat( 9 ) ) );

		// Malformed row (only 2 values or NaN token)
		assert.throws( () => parseCubeLUT( 'LUT_3D_SIZE 2\n0 0\n' + '0 0 0\n'.repeat( 7 ) ) );
		assert.throws( () => parseCubeLUT( 'LUT_3D_SIZE 2\n0 abc 0\n' + '0 0 0\n'.repeat( 7 ) ) );

	} );

	it( 'serializeCubeLUT -> parseCubeLUT performs an exact lossless round-trip', () => {

		const { lut } = createFilmLUT( 'KODAK_2383', 9 );
		const customLUT = {
			title: 'Custom Resolve Export',
			size: lut.size,
			domainMin: [ - 0.05, 0.0, 0.02 ],
			domainMax: [ 1.15, 1.0, 1.08 ],
			data: lut.data
		};

		const cubeText = serializeCubeLUT( customLUT );
		assert.ok( cubeText.includes( 'TITLE "Custom Resolve Export"' ) );
		assert.ok( cubeText.includes( 'LUT_3D_SIZE 9' ) );
		assert.ok( cubeText.includes( 'DOMAIN_MIN' ) );
		assert.ok( cubeText.includes( 'DOMAIN_MAX' ) );

		const reparsed = parseCubeLUT( cubeText );
		assert.strictEqual( reparsed.title, customLUT.title );
		assert.strictEqual( reparsed.size, customLUT.size );

		for ( let c = 0; c < 3; c ++ ) {

			assertClose( reparsed.domainMin[ c ], customLUT.domainMin[ c ], 1e-6 );
			assertClose( reparsed.domainMax[ c ], customLUT.domainMax[ c ], 1e-6 );

		}

		assert.strictEqual( reparsed.data.length, customLUT.data.length );

		for ( let i = 0; i < customLUT.data.length; i ++ ) {

			assertClose( reparsed.data[ i ], customLUT.data[ i ], 1e-6, `Round-trip mismatch at index ${ i }` );

		}

	} );

	it( 'sampleLUT3D delivers exact trilinear interpolation on identity, custom-domain, and non-linear 3D LUTs', () => {

		// 1. Identity LUT (size 5) must reproduce arbitrary fractional RGB identically
		const identity = parseCubeLUT( buildIdentityCubeText( 5 ) );
		const probes = [
			[ 0.0, 0.0, 0.0 ],
			[ 1.0, 1.0, 1.0 ],
			[ 0.5, 0.5, 0.5 ],
			[ 0.13, 0.47, 0.89 ],
			[ 0.725, 0.19, 0.333 ],
			[ 0.99, 0.01, 0.505 ]
		];

		const reusableTarget = [ 0, 0, 0 ];

		for ( const [ r, g, b ] of probes ) {

			const out = sampleLUT3D( identity, r, g, b, reusableTarget );
			assert.strictEqual( out, reusableTarget, 'Reuses caller-provided target array' );
			assertClose( out[ 0 ], r, 1e-5, `Identity R at (${ r },${ g },${ b })` );
			assertClose( out[ 1 ], g, 1e-5, `Identity G at (${ r },${ g },${ b })` );
			assertClose( out[ 2 ], b, 1e-5, `Identity B at (${ r },${ g },${ b })` );

		}

		// Out-of-range inputs clamp cleanly to domain endpoints
		const clampedLow = sampleLUT3D( identity, - 0.5, - 2.0, 0.25 );
		assertClose( clampedLow[ 0 ], 0.0 );
		assertClose( clampedLow[ 1 ], 0.0 );
		assertClose( clampedLow[ 2 ], 0.25 );

		const clampedHigh = sampleLUT3D( identity, 1.8, 0.5, 5.0 );
		assertClose( clampedHigh[ 0 ], 1.0 );
		assertClose( clampedHigh[ 1 ], 0.5 );
		assertClose( clampedHigh[ 2 ], 1.0 );

		// 2. Non-linear 2x2x2 LUT with asymmetric corner values verified against closed-form trilinear formula
		const corners = [
			// z=0, y=0: x=0, x=1
			[ 0.00, 0.10, 0.20 ], [ 0.80, 0.15, 0.25 ],
			// z=0, y=1: x=0, x=1
			[ 0.10, 0.90, 0.30 ], [ 0.70, 0.85, 0.40 ],
			// z=1, y=0: x=0, x=1
			[ 0.20, 0.05, 0.95 ], [ 0.60, 0.20, 0.80 ],
			// z=1, y=1: x=0, x=1
			[ 0.30, 0.75, 0.85 ], [ 1.00, 0.95, 0.90 ]
		];
		const nonLinearLUT = {
			title: 'NonLinear2',
			size: 2,
			domainMin: [ 0.2, 0.0, - 0.5 ],
			domainMax: [ 1.2, 2.0, 0.5 ],
			data: Float32Array.from( corners.flat() )
		};

		const tx = 0.25;
		const ty = 0.60;
		const tz = 0.80;
		const inR = 0.2 + tx * ( 1.2 - 0.2 );
		const inG = 0.0 + ty * ( 2.0 - 0.0 );
		const inB = - 0.5 + tz * ( 0.5 - ( - 0.5 ) );

		const sampled = sampleLUT3D( nonLinearLUT, inR, inG, inB );

		for ( let c = 0; c < 3; c ++ ) {

			const c00 = corners[ 0 ][ c ] * ( 1 - tx ) + corners[ 1 ][ c ] * tx;
			const c10 = corners[ 2 ][ c ] * ( 1 - tx ) + corners[ 3 ][ c ] * tx;
			const c01 = corners[ 4 ][ c ] * ( 1 - tx ) + corners[ 5 ][ c ] * tx;
			const c11 = corners[ 6 ][ c ] * ( 1 - tx ) + corners[ 7 ][ c ] * tx;
			const expected = ( c00 * ( 1 - ty ) + c10 * ty ) * ( 1 - tz ) + ( c01 * ( 1 - ty ) + c11 * ty ) * tz;
			assertClose( sampled[ c ], expected, 1e-6, `Exact trilinear channel ${ c }` );

		}

	} );

	it( 'createLUTTexture3D packs UnsignedByteType and FloatType Data3DTextures with linear clamp settings', () => {

		const lut = parseCubeLUT( buildIdentityCubeText( 4, { title: 'Pack Test' } ) );
		const lastOff = ( 4 * 4 * 4 - 1 ) * 4;

		// Default UnsignedByteType Data3DTexture (universally hardware-filterable on WebGPU)
		const byteTex = createLUTTexture3D( lut );
		assert.ok( byteTex instanceof Data3DTexture );
		assert.strictEqual( byteTex.isData3DTexture, true );
		assert.strictEqual( byteTex.name, 'Pack Test' );
		assert.strictEqual( byteTex.format, RGBAFormat );
		assert.strictEqual( byteTex.type, UnsignedByteType );
		assert.strictEqual( byteTex.magFilter, LinearFilter );
		assert.strictEqual( byteTex.minFilter, LinearFilter );
		assert.strictEqual( byteTex.wrapS, ClampToEdgeWrapping );
		assert.strictEqual( byteTex.wrapT, ClampToEdgeWrapping );
		assert.strictEqual( byteTex.wrapR, ClampToEdgeWrapping );
		assert.strictEqual( byteTex.generateMipmaps, false );
		assert.ok( byteTex.version > 0, 'needsUpdate increments texture version' );
		assert.strictEqual( byteTex.image.width, 4 );
		assert.strictEqual( byteTex.image.height, 4 );
		assert.strictEqual( byteTex.image.depth, 4 );
		assert.ok( byteTex.image.data instanceof Uint8Array );
		assert.strictEqual( byteTex.image.data.length, 4 * 4 * 4 * 4 );
		assert.strictEqual( byteTex.image.data[ 0 ], 0 );
		assert.strictEqual( byteTex.image.data[ 3 ], 255 );
		assert.strictEqual( byteTex.image.data[ lastOff ], 255 );
		assert.strictEqual( byteTex.image.data[ lastOff + 3 ], 255 );

		// Explicit FloatType Data3DTexture
		const floatTex = createLUTTexture3D( lut, { type: FloatType } );
		assert.strictEqual( floatTex.type, FloatType );
		assert.strictEqual( floatTex.format, RGBAFormat );
		assert.strictEqual( floatTex.magFilter, LinearFilter );
		assert.strictEqual( floatTex.minFilter, LinearFilter );
		assert.strictEqual( floatTex.generateMipmaps, false );
		assert.ok( floatTex.image.data instanceof Float32Array );
		assert.strictEqual( floatTex.image.data.length, 4 * 4 * 4 * 4 );
		assertClose( floatTex.image.data[ lastOff ], 1.0 );
		assertClose( floatTex.image.data[ lastOff + 1 ], 1.0 );
		assertClose( floatTex.image.data[ lastOff + 2 ], 1.0 );
		assertClose( floatTex.image.data[ lastOff + 3 ], 1.0 );

		// Unsupported texture type throws
		assert.throws( () => createLUTTexture3D( lut, { type: 999999 } ) );

		floatTex.dispose();
		byteTex.dispose();

	} );

	it( 'exports six frozen FILM_LUT_PRESETS and synthesizes distinct cinema print stocks & valid Data3DTextures', () => {

		assert.deepStrictEqual( Object.keys( FILM_LUT_PRESETS ), EXPECTED_FILM_PRESETS );
		assert.strictEqual( Object.isFrozen( FILM_LUT_PRESETS ), true );

		const results = {};

		for ( const key of EXPECTED_FILM_PRESETS ) {

			const preset = FILM_LUT_PRESETS[ key ];
			assert.strictEqual( preset.name, key );
			assert.strictEqual( Object.isFrozen( preset ), true );
			assert.strictEqual( Object.isFrozen( preset.matrix ), true );
			assert.strictEqual( Object.isFrozen( preset.shadowTint ), true );
			assert.strictEqual( Object.isFrozen( preset.highlightTint ), true );

			const { lut, texture } = createFilmLUT( key, 17 );
			assert.strictEqual( lut.size, 17 );
			assert.strictEqual( lut.title, preset.title );
			assert.strictEqual( lut.data.length, 17 * 17 * 17 * 3 );
			assert.ok( texture instanceof Data3DTexture );
			assert.strictEqual( texture.image.width, 17 );
			assert.strictEqual( texture.image.height, 17 );
			assert.strictEqual( texture.image.depth, 17 );
			assert.strictEqual( texture.format, RGBAFormat );
			assert.strictEqual( texture.magFilter, LinearFilter );
			assert.strictEqual( texture.minFilter, LinearFilter );
			assert.strictEqual( texture.generateMipmaps, false );

			// Every entry must be finite and within [0, 1]
			for ( let i = 0; i < lut.data.length; i ++ ) {

				const v = lut.data[ i ];
				assert.ok( Number.isFinite( v ) && v >= 0.0 && v <= 1.0, `${ key } entry ${ i } out of [0, 1]: ${ v }` );

			}

			// Neutral gray diagonal must have strictly monotonic luminance
			let prevLuma = - 1;

			for ( let step = 0; step <= 10; step ++ ) {

				const g = step / 10;
				const rgb = sampleLUT3D( lut, g, g, g );
				const luma = 0.2126 * rgb[ 0 ] + 0.7152 * rgb[ 1 ] + 0.0722 * rgb[ 2 ];
				assert.ok( luma > prevLuma, `${ key } neutral luminance must increase monotonically at g=${ g }` );
				prevLuma = luma;

			}

			results[ key ] = { lut, texture };

		}

		// Verify colorimetric signatures across all 6 stocks
		const kodakShadow = sampleLUT3D( results.KODAK_2383.lut, 0.20, 0.20, 0.20 );
		const kodakHigh = sampleLUT3D( results.KODAK_2383.lut, 0.80, 0.80, 0.80 );
		assert.ok( kodakShadow[ 2 ] > kodakShadow[ 0 ], 'KODAK_2383 shadows carry cyan-teal bias (B > R)' );
		assert.ok( kodakHigh[ 0 ] > kodakHigh[ 2 ], 'KODAK_2383 highlights carry warm golden bias (R > B)' );

		const fujiGreen = sampleLUT3D( results.FUJI_3513.lut, 0.25, 0.65, 0.25 );
		const kodakGreen = sampleLUT3D( results.KODAK_2383.lut, 0.25, 0.65, 0.25 );
		assert.ok( fujiGreen[ 1 ] > kodakGreen[ 1 ], 'FUJI_3513 accentuates emerald greens over KODAK_2383' );

		const arriMid = sampleLUT3D( results.ARRI_LOGC_REC709.lut, 0.50, 0.50, 0.50 );
		const arriHigh = sampleLUT3D( results.ARRI_LOGC_REC709.lut, 0.80, 0.80, 0.80 );
		assertClose( arriMid[ 0 ], arriMid[ 1 ], 1e-4, 'ARRI_LOGC_REC709 preserves neutral mid-gray balance' );
		assertClose( arriMid[ 1 ], arriMid[ 2 ], 1e-4, 'ARRI_LOGC_REC709 preserves neutral mid-gray balance' );
		assertClose( arriHigh[ 0 ], arriHigh[ 2 ], 1e-4, 'ARRI_LOGC_REC709 preserves neutral highlight balance' );

		const bleachColor = sampleLUT3D( results.BLEACH_BYPASS.lut, 0.85, 0.25, 0.20 );
		const kodakColor = sampleLUT3D( results.KODAK_2383.lut, 0.85, 0.25, 0.20 );
		const bleachSpread = Math.max( ...bleachColor ) - Math.min( ...bleachColor );
		const kodakSpread = Math.max( ...kodakColor ) - Math.min( ...kodakColor );
		assert.ok( bleachSpread < kodakSpread * 0.55, 'BLEACH_BYPASS heavily desaturates chromatic colors' );

		const toShadow = sampleLUT3D( results.TEAL_ORANGE.lut, 0.22, 0.22, 0.22 );
		const toHigh = sampleLUT3D( results.TEAL_ORANGE.lut, 0.78, 0.78, 0.78 );
		assert.ok( ( toShadow[ 2 ] - toShadow[ 0 ] ) > ( kodakShadow[ 2 ] - kodakShadow[ 0 ] ), 'TEAL_ORANGE has stronger shadow teal split' );
		assert.ok( ( toHigh[ 0 ] - toHigh[ 2 ] ) > ( kodakHigh[ 0 ] - kodakHigh[ 2 ] ), 'TEAL_ORANGE has stronger warm orange highlight split' );

		const noirRed = sampleLUT3D( results.NOIR_SILVER.lut, 0.80, 0.20, 0.20 );
		const noirBlue = sampleLUT3D( results.NOIR_SILVER.lut, 0.20, 0.20, 0.80 );
		const noirHigh = sampleLUT3D( results.NOIR_SILVER.lut, 0.80, 0.80, 0.80 );
		assert.ok( Math.max( ...noirRed ) - Math.min( ...noirRed ) < 0.04, 'NOIR_SILVER renders saturated red nearly monochrome' );
		assert.ok( Math.max( ...noirBlue ) - Math.min( ...noirBlue ) < 0.04, 'NOIR_SILVER renders saturated blue nearly monochrome' );
		assert.ok( noirHigh[ 0 ] > noirHigh[ 2 ], 'NOIR_SILVER imparts warm selenium highlight tint (R > B)' );

		// Pairwise distinctness across all 6 film stocks on a multi-color patch chart
		const patches = [
			[ 0.20, 0.20, 0.20 ],
			[ 0.50, 0.50, 0.50 ],
			[ 0.80, 0.80, 0.80 ],
			[ 0.80, 0.35, 0.25 ],
			[ 0.25, 0.65, 0.30 ],
			[ 0.20, 0.40, 0.80 ]
		];

		for ( let a = 0; a < EXPECTED_FILM_PRESETS.length; a ++ ) {

			for ( let b = a + 1; b < EXPECTED_FILM_PRESETS.length; b ++ ) {

				const keyA = EXPECTED_FILM_PRESETS[ a ];
				const keyB = EXPECTED_FILM_PRESETS[ b ];
				let maxDiff = 0;

				for ( const [ r, g, bl ] of patches ) {

					const outA = sampleLUT3D( results[ keyA ].lut, r, g, bl );
					const outB = sampleLUT3D( results[ keyB ].lut, r, g, bl );

					for ( let c = 0; c < 3; c ++ ) {

						maxDiff = Math.max( maxDiff, Math.abs( outA[ c ] - outB[ c ] ) );

					}

				}

				assert.ok( maxDiff > 0.03, `Expected distinct transforms between ${ keyA } and ${ keyB } (maxDiff=${ maxDiff })` );

			}

		}

		// Case-insensitive lookup and invalid argument handling
		const lowerLookup = createFilmLUT( 'kodak_2383', 5 );
		assert.strictEqual( lowerLookup.lut.size, 5 );
		assert.strictEqual( lowerLookup.lut.title, FILM_LUT_PRESETS.KODAK_2383.title );
		lowerLookup.texture.dispose();

		assert.throws( () => createFilmLUT( 'UNKNOWN_STOCK' ) );
		assert.throws( () => createFilmLUT( '' ) );
		assert.throws( () => createFilmLUT( 'KODAK_2383', 1 ), RangeError );
		assert.throws( () => createFilmLUT( 'KODAK_2383', 4.5 ), RangeError );

		// Verify Data3DTexture integrates cleanly with Three.js WebGPU TSL lut3D() node
		const lutWgsl = generateCode(
			() => lut3D( vec4( 0.5, 0.4, 0.3, 1.0 ), texture3D( results.KODAK_2383.texture ), results.KODAK_2383.lut.size, float( 1.0 ) ),
			'wgsl',
			createWGSLRenderer()
		);
		assertNoUnguardedPow( lutWgsl, 'CubeLUTLoader + Lut3DNode WGSL' );
		assert.ok( lutWgsl.includes( 'textureSampleLevel(' ), 'Default UnsignedByteType LUT compiles to hardware textureSampleLevel()' );

		// Verify FloatType LUT also compiles cleanly when float32-filterable is available
		const floatLutResult = createFilmLUT( 'TEAL_ORANGE', 5, { type: FloatType } );
		const floatRenderer = createWGSLRenderer();
		floatRenderer.hasFeature = ( name ) => name === 'float32-filterable';
		const floatLutWgsl = generateCode(
			() => lut3D( vec4( 0.5, 0.4, 0.3, 1.0 ), texture3D( floatLutResult.texture ), floatLutResult.lut.size, float( 1.0 ) ),
			'wgsl',
			floatRenderer
		);
		assertNoUnguardedPow( floatLutWgsl, 'CubeLUTLoader FloatType + Lut3DNode WGSL' );
		assert.ok( floatLutWgsl.includes( 'textureSampleLevel(' ), 'FloatType LUT compiles to textureSampleLevel() with float32-filterable' );
		floatLutResult.texture.dispose();

		for ( const key of EXPECTED_FILM_PRESETS ) {

			results[ key ].texture.dispose();

		}

	} );

} );
