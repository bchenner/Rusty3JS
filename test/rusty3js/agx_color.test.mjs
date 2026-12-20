import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	Color,
	Data3DTexture,
	DataTexture,
	LinearFilter,
	Mesh,
	MeshBasicNodeMaterial,
	NoToneMapping,
	Node,
	PerspectiveCamera,
	PlaneGeometry,
	RGBAFormat,
	SRGBColorSpace,
	Scene,
	WGSLNodeBuilder,
	WebGPUCoordinateSystem
} from 'three/webgpu';
import { context, float, texture, texture3D, uniform, vec3, vec4 } from 'three/tsl';

import { generateCode } from '../unit/tsl/code.js';

import {
	AGX_LOOKS,
	AgXColorNode,
	agxToneMapping,
	evaluateAgXRGB,
	kullaContyEnergyCompensation
} from '../../examples/jsm/tsl/display/AgXColorNode.js';
import { CinePostNode, cinePost } from '../../examples/jsm/tsl/display/CinePostNode.js';
import { lut3D } from '../../examples/jsm/tsl/display/LUT3DNode.js';
import {
	FILM_LUT_PRESETS,
	createFilmLUT,
	parseCubeLUT,
	sampleLUT3D,
	serializeCubeLUT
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
 * Verifies that every `pow( base, exp )` and `log2( x )` emitted in generated WGSL
 * guards its base with `max(...)`, `clamp(...)`, or a strictly positive literal so
 * WebGPU drivers (including Intel UHD) never encounter `pow(0, y)`, `pow(-x, y)`, or `log2(<=0)` NaNs.
 *
 * @param {string} wgsl - Generated WGSL shader code.
 * @param {string} label - Diagnostic label.
 */
function assertWGSLMathSafe( wgsl, label ) {

	assert.ok( typeof wgsl === 'string' && wgsl.length > 0, `${ label } must produce non-empty WGSL` );
	assert.ok( ! wgsl.includes( 'undefined' ), `${ label } WGSL must not contain undefined` );
	assert.ok( ! wgsl.includes( 'NaN' ), `${ label } WGSL must not contain NaN` );

	// Exclude Three.js core built-in sRGBTransferOETF helper (which uses mix-masked pow(color, vec3<f32>(0.41666)))
	const checkedWgsl = wgsl.replace( /\bpow\s*\(\s*color\s*,\s*vec3<f32>\(\s*0\.41666\s*\)\s*\)/g, '/*sRGBTransferOETF*/' );

	for ( const fnName of [ 'pow', 'log2' ] ) {

		const regex = new RegExp( `\\b${ fnName }\\s*\\(`, 'g' );
		let match;

		while ( ( match = regex.exec( checkedWgsl ) ) !== null ) {

			let depth = 1;
			let i = match.index + match[ 0 ].length;
			let arg0 = '';

			while ( i < checkedWgsl.length && depth > 0 ) {

				const ch = checkedWgsl[ i ];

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
				`${ label } emitted potentially unguarded ${ fnName }( ${ trimmed } ) in WGSL`
			);

		}

	}

}

function compileToWGSL( outputNode, renderer ) {

	const geom = new PlaneGeometry( 2, 2 );
	const mat = new MeshBasicNodeMaterial();
	mat.fragmentNode = outputNode;
	const mesh = new Mesh( geom, mat );

	const builder = new WGSLNodeBuilder( mesh, renderer );
	builder.scene = new Scene();
	builder.camera = new PerspectiveCamera();
	builder.build();

	const vertexShader = builder.vertexShader;
	const fragmentShader = builder.fragmentShader;

	geom.dispose();
	mat.dispose();

	return { vertexShader, fragmentShader };

}

function createDummyTexture2D() {

	const tex = new DataTexture( new Uint8Array( 4 * 4 * 4 ), 4, 4 );
	tex.minFilter = LinearFilter;
	tex.magFilter = LinearFilter;
	tex.needsUpdate = true;
	return tex;

}

describe( 'AgXColorNode & AGX_LOOKS (Blender 4.x AgX Filmic Color Management)', () => {

	const EXPECTED_LOOKS = [
		'BASE',
		'PUNCHY',
		'HIGH_CONTRAST',
		'LOW_CONTRAST',
		'GOLDEN',
		'GREYSCALE'
	];

	it( 'exports six deeply frozen Blender 4.x AGX_LOOKS with exact CDL parameters', () => {

		assert.deepStrictEqual( Object.keys( AGX_LOOKS ), EXPECTED_LOOKS );
		assert.strictEqual( Object.isFrozen( AGX_LOOKS ), true );

		for ( const key of EXPECTED_LOOKS ) {

			const look = AGX_LOOKS[ key ];
			assert.strictEqual( look.name, key );
			assert.strictEqual( Object.isFrozen( look ), true );
			assert.strictEqual( Object.isFrozen( look.slope ), true );
			assert.strictEqual( Object.isFrozen( look.offset ), true );
			assert.strictEqual( Object.isFrozen( look.power ), true );
			assert.strictEqual( look.slope.length, 3 );
			assert.strictEqual( look.offset.length, 3 );
			assert.strictEqual( look.power.length, 3 );
			assert.strictEqual( typeof look.saturation, 'number' );

		}

		// Verify exact Blender 4.0 Punchy look and key look signatures
		assert.deepStrictEqual( AGX_LOOKS.BASE.slope, [ 1, 1, 1 ] );
		assert.deepStrictEqual( AGX_LOOKS.BASE.power, [ 1, 1, 1 ] );
		assertClose( AGX_LOOKS.BASE.saturation, 1.0 );

		assert.deepStrictEqual( AGX_LOOKS.PUNCHY.slope, [ 1, 1, 1 ] );
		assert.deepStrictEqual( AGX_LOOKS.PUNCHY.offset, [ 0, 0, 0 ] );
		assert.deepStrictEqual( AGX_LOOKS.PUNCHY.power, [ 1.35, 1.35, 1.35 ] );
		assertClose( AGX_LOOKS.PUNCHY.saturation, 1.4 );

		assert.deepStrictEqual( AGX_LOOKS.HIGH_CONTRAST.power, [ 1.5, 1.5, 1.5 ] );
		assertClose( AGX_LOOKS.HIGH_CONTRAST.saturation, 1.15 );

		assert.deepStrictEqual( AGX_LOOKS.LOW_CONTRAST.power, [ 0.82, 0.82, 0.82 ] );
		assertClose( AGX_LOOKS.LOW_CONTRAST.saturation, 0.95 );

		assert.deepStrictEqual( AGX_LOOKS.GOLDEN.slope, [ 1.03, 1.0, 0.94 ] );
		assert.deepStrictEqual( AGX_LOOKS.GOLDEN.power, [ 1.18, 1.18, 1.22 ] );
		assertClose( AGX_LOOKS.GOLDEN.saturation, 1.18 );

		assert.deepStrictEqual( AGX_LOOKS.GREYSCALE.power, [ 1.15, 1.15, 1.15 ] );
		assertClose( AGX_LOOKS.GREYSCALE.saturation, 0.0 );

	} );

	it( 'evaluateAgXRGB desaturates intense saturated highlights cleanly toward white and maps mid-grey 0.18 accurately', () => {

		// 1. Pure black stays exact [0, 0, 0]
		const blackLin = evaluateAgXRGB( 0, 0, 0 );
		assert.deepStrictEqual( blackLin, [ 0, 0, 0 ] );
		const blackSRGB = evaluateAgXRGB( 0, 0, 0, { applySRGBOutput: true } );
		assert.deepStrictEqual( blackSRGB, [ 0, 0, 0 ] );

		// Negative out-of-gamut inputs clamp cleanly without NaN
		const neg = evaluateAgXRGB( - 5.0, - 0.1, 0.0 );
		assert.deepStrictEqual( neg, [ 0, 0, 0 ] );

		// 2. Mid-grey 0.18 maps cleanly (~0.215 display linear, ~0.497 sRGB display) with neutral balance
		const greyLinear = evaluateAgXRGB( 0.18, 0.18, 0.18 );
		assert.ok( greyLinear[ 0 ] > 0.18 && greyLinear[ 0 ] < 0.25, `Linear mid-grey 0.18 mapped to ${ greyLinear[ 0 ] }` );
		assertClose( greyLinear[ 0 ], greyLinear[ 1 ], 1e-3, 'Mid-grey linear stays neutral (R≈G)' );
		assertClose( greyLinear[ 1 ], greyLinear[ 2 ], 1e-3, 'Mid-grey linear stays neutral (G≈B)' );

		const greySRGB = evaluateAgXRGB( 0.18, 0.18, 0.18, { applySRGBOutput: true } );
		assert.ok( greySRGB[ 0 ] > 0.46 && greySRGB[ 0 ] < 0.53, `sRGB mid-grey 0.18 mapped to ${ greySRGB[ 0 ] }` );
		assertClose( greySRGB[ 0 ], greySRGB[ 1 ], 1e-3, 'Mid-grey sRGB stays neutral' );

		// 3. Saturated HDR red [20, 0, 0] rolls cleanly toward warm white instead of clipping pure [1, 0, 0]
		const hotRedLin = evaluateAgXRGB( 20, 0, 0 );
		assert.ok( hotRedLin[ 0 ] > 0.95, `Hot red R should approach 1.0 (got ${ hotRedLin[ 0 ] })` );
		assert.ok( hotRedLin[ 1 ] > 0.45 && hotRedLin[ 2 ] > 0.45, `Hot red [20,0,0] must roll toward warm white (got [${ hotRedLin.join( ', ' ) }])` );
		assert.ok( hotRedLin[ 0 ] > hotRedLin[ 1 ], 'Hot red retains warm tint while rolling toward white' );

		const extremeRedLin = evaluateAgXRGB( 100, 0, 0 );
		assert.ok( extremeRedLin[ 1 ] > hotRedLin[ 1 ] && extremeRedLin[ 1 ] > 0.80, 'Extreme HDR red [100,0,0] desaturates even closer to white' );

		const hotGreen = evaluateAgXRGB( 0, 20, 0 );
		assert.ok( hotGreen[ 1 ] > 0.90 && hotGreen[ 0 ] > 0.50 && hotGreen[ 2 ] > 0.50, 'Hot green [0,20,0] rolls cleanly toward pastel white' );

		const hotBlue = evaluateAgXRGB( 0, 0, 20 );
		assert.ok( hotBlue[ 2 ] > 0.90 && hotBlue[ 0 ] > 0.50 && hotBlue[ 1 ] > 0.50, 'Hot blue [0,0,20] rolls cleanly toward cool white' );

		// 4. Neutral grey ramp is strictly monotonically increasing from 0 to 16
		let prev = - 1;
		const levels = [ 0.0, 0.005, 0.02, 0.08, 0.18, 0.5, 1.0, 2.5, 6.0, 12.0, 16.0 ];

		for ( const v of levels ) {

			const out = evaluateAgXRGB( v, v, v );
			assert.ok( out[ 0 ] > prev, `Monotonic AgX ramp failed at v=${ v }: prev=${ prev }, curr=${ out[ 0 ] }` );
			assert.ok( out[ 0 ] >= 0 && out[ 0 ] <= 1, 'Output strictly within [0, 1]' );
			prev = out[ 0 ];

		}

		// 5. All 6 Blender looks produce their expected colorimetric signatures
		const punchyGrey = evaluateAgXRGB( 0.18, 0.18, 0.18, { look: 'PUNCHY' } );
		const highGrey = evaluateAgXRGB( 0.18, 0.18, 0.18, { look: 'HIGH_CONTRAST' } );
		const lowGrey = evaluateAgXRGB( 0.18, 0.18, 0.18, { look: 'LOW_CONTRAST' } );
		assert.ok( highGrey[ 0 ] < punchyGrey[ 0 ] && punchyGrey[ 0 ] < greyLinear[ 0 ], 'HIGH_CONTRAST < PUNCHY < BASE at mid-grey' );
		assert.ok( lowGrey[ 0 ] > greyLinear[ 0 ], 'LOW_CONTRAST lifts mid-grey above BASE' );

		const baseMidRed = evaluateAgXRGB( 0.6, 0.2, 0.15, { look: 'BASE', applySRGBOutput: true } );
		const punchyMidRed = evaluateAgXRGB( 0.6, 0.2, 0.15, { look: 'PUNCHY', applySRGBOutput: true } );
		const baseRatio = ( baseMidRed[ 0 ] - baseMidRed[ 2 ] ) / baseMidRed[ 0 ];
		const punchyRatio = ( punchyMidRed[ 0 ] - punchyMidRed[ 2 ] ) / punchyMidRed[ 0 ];
		assert.ok( punchyRatio > baseRatio, 'PUNCHY increases chromatic purity on midtones over BASE' );

		const goldenNeutral = evaluateAgXRGB( 0.25, 0.25, 0.25, { look: 'GOLDEN' } );
		assert.ok( goldenNeutral[ 0 ] > goldenNeutral[ 1 ] && goldenNeutral[ 1 ] > goldenNeutral[ 2 ], 'GOLDEN shifts neutral midtones warm (R > G > B)' );

		const greyscaleColor = evaluateAgXRGB( 0.85, 0.2, 0.1, { look: 'GREYSCALE' } );
		assertClose( greyscaleColor[ 0 ], greyscaleColor[ 1 ], 1e-6, 'GREYSCALE produces exact monochrome R===G' );
		assertClose( greyscaleColor[ 1 ], greyscaleColor[ 2 ], 1e-6, 'GREYSCALE produces exact monochrome G===B' );

		// Exposure scaling + target reuse + unknown look rejection
		const expHigh = evaluateAgXRGB( 0.18, 0.18, 0.18, { exposure: 2.0 } );
		const expLow = evaluateAgXRGB( 0.18, 0.18, 0.18, { exposure: 0.5 } );
		assert.ok( expHigh[ 0 ] > greyLinear[ 0 ] && expLow[ 0 ] < greyLinear[ 0 ] );

		const scratch = [ 0, 0, 0 ];
		const ret = evaluateAgXRGB( 0.5, 0.3, 0.2, { target: scratch } );
		assert.strictEqual( ret, scratch );

		assert.throws( () => evaluateAgXRGB( 0.5, 0.5, 0.5, { look: 'NONEXISTENT_LOOK' } ) );

	} );

	it( 'AgXColorNode supports live uniforms, .setLook() hot-swapping, and compiles cleanly to WGSL with zero pow/log2 hazards', () => {

		const mockRenderer = createWGSLRenderer();
		const colorTex = createDummyTexture2D();

		const node = agxToneMapping( texture( colorTex ), {
			look: 'BASE',
			exposure: 1.25
		} );

		assert.ok( node instanceof AgXColorNode );
		assert.ok( node instanceof Node );
		assert.strictEqual( node.isAgXColorNode, true );
		assert.strictEqual( AgXColorNode.type, 'AgXColorNode' );
		assert.strictEqual( node.lookName, 'BASE' );
		assert.strictEqual( node.applySRGBOutput, false );
		assertClose( node.exposure.value, 1.25 );
		assertClose( node.lookPower.value.x, 1.0 );
		assertClose( node.lookSaturation.value, 1.0 );

		// Hot-swap all 6 looks via .setLook() without shader recompilation
		for ( const key of EXPECTED_LOOKS ) {

			assert.strictEqual( node.setLook( key.toLowerCase() ), node );
			const p = AGX_LOOKS[ key ];
			assert.strictEqual( node.lookName, key );
			assertClose( node.lookSlope.value.x, p.slope[ 0 ] );
			assertClose( node.lookSlope.value.z, p.slope[ 2 ] );
			assertClose( node.lookOffset.value.x, p.offset[ 0 ] );
			assertClose( node.lookPower.value.x, p.power[ 0 ] );
			assertClose( node.lookPower.value.z, p.power[ 2 ] );
			assertClose( node.lookSaturation.value, p.saturation );

		}

		// Unknown look throws without corrupting active lookName
		assert.throws( () => node.setLook( 'BOGUS_LOOK' ) );
		assert.strictEqual( node.lookName, 'GREYSCALE' );

		// 1. Default linear output (applySRGBOutput: false) via generateCode
		const wgslLinear = generateCode(
			() => agxToneMapping( vec4( 20.0, 0.0, 0.0, 1.0 ), { look: 'PUNCHY', exposure: 1.0 } ),
			'wgsl',
			mockRenderer
		);
		assertWGSLMathSafe( wgslLinear, 'AgXColorNode linear output' );
		assert.ok( wgslLinear.includes( 'log2(' ), 'AgX WGSL emits log2 encoding' );
		assert.ok( wgslLinear.includes( '0.842479' ), 'AgX WGSL embeds exact Blender inset matrix' );
		assert.ok( wgslLinear.includes( '1.196879' ), 'AgX WGSL embeds exact Blender outset matrix' );
		assert.ok( wgslLinear.includes( '12.47393' ), 'AgX WGSL embeds exact minEv (-12.47393)' );
		assert.ok( wgslLinear.includes( '4.026069' ), 'AgX WGSL embeds exact maxEv (4.026069)' );
		assert.ok( wgslLinear.includes( '15.5' ) && wgslLinear.includes( '40.14' ) && wgslLinear.includes( '31.96' ), 'AgX WGSL embeds 6th-order sigmoid polynomial' );
		assert.ok( wgslLinear.includes( '2.2' ), 'Linear output mode applies 2.2 EOTF' );

		// 2. Display sRGB output (applySRGBOutput: true) with vec3 input
		const wgslSRGB = generateCode(
			() => agxToneMapping( vec3( 0.5, 0.3, 0.2 ), { look: 'GOLDEN', applySRGBOutput: true } ),
			'wgsl',
			mockRenderer
		);
		assertWGSLMathSafe( wgslSRGB, 'AgXColorNode applySRGBOutput=true vec3 input' );
		assert.ok( wgslSRGB.includes( 'log2(' ) );

		// 3. Full WGSLNodeBuilder.build() (vertex + fragment shaders)
		const { vertexShader, fragmentShader } = compileToWGSL(
			agxToneMapping( texture( colorTex ), { look: 'PUNCHY', exposure: 1.1 } ),
			mockRenderer
		);
		assert.ok( vertexShader.length > 80 && ! vertexShader.includes( 'undefined' ) );
		assert.ok( fragmentShader.length > 300 );
		assertWGSLMathSafe( fragmentShader, 'AgXColorNode full WGSLNodeBuilder.build()' );

		// 4. GLSL fallback compilation
		const glslCode = generateCode(
			() => agxToneMapping( vec4( 2.0, 0.5, 0.1, 1.0 ), { look: 'PUNCHY' } ),
			'glsl'
		);
		assert.ok( glslCode.includes( 'log2(' ) && glslCode.includes( '0.842479' ) );

		colorTex.dispose();

	} );

} );

describe( 'kullaContyEnergyCompensation (OpenPBR / Kulla-Conty Multi-Scattering TSL)', () => {

	it( 'compiles cleanly to WGSL & GLSL with ZERO pow() calls and handles vec3, Color, float, and numeric inputs', () => {

		const mockRenderer = createWGSLRenderer();

		// 1. Metallic vec3 F0 (gold) with TSL uniform inputs
		const wgslMetal = generateCode(
			() => {

				const r = uniform( 0.75 );
				const f0 = vec3( 1.0, 0.766, 0.336 );
				const nov = uniform( 0.65 );
				const comp = kullaContyEnergyCompensation( r, f0, nov );
				return vec4( comp, 1.0 );

			},
			'wgsl',
			mockRenderer
		);
		assertWGSLMathSafe( wgslMetal, 'kullaContyEnergyCompensation metal vec3' );
		assert.ok( ! wgslMetal.includes( 'pow(' ), 'kullaContyEnergyCompensation must emit ZERO pow() calls' );
		assert.ok( ! wgslMetal.includes( 'textureSample' ), 'kullaContyEnergyCompensation requires ZERO external LUT textures' );

		// 2. Dielectric scalar F0 (0.04) and raw JS numbers
		const wgslDielectric = generateCode(
			() => vec4( kullaContyEnergyCompensation( 0.5, float( 0.04 ), 0.8 ), 1.0 ),
			'wgsl',
			mockRenderer
		);
		assertWGSLMathSafe( wgslDielectric, 'kullaContyEnergyCompensation dielectric float' );
		assert.ok( ! wgslDielectric.includes( 'pow(' ) );

		// 3. Full WGSLNodeBuilder.build() (vertex + fragment shaders)
		const { vertexShader, fragmentShader } = compileToWGSL(
			vec4( kullaContyEnergyCompensation( float( 0.8 ), new Color( 0.95, 0.64, 0.54 ), float( 0.5 ) ), 1.0 ),
			mockRenderer
		);
		assert.ok( vertexShader.length > 80 && ! vertexShader.includes( 'undefined' ) );
		assert.ok( fragmentShader.length > 150 );
		assert.ok( ! fragmentShader.includes( 'pow(' ), 'Full WGSLNodeBuilder build emits ZERO pow() calls' );
		assertWGSLMathSafe( fragmentShader, 'kullaContyEnergyCompensation full WGSLNodeBuilder.build()' );

		// 4. GLSL fallback compilation
		const glslCode = generateCode(
			() => vec4( kullaContyEnergyCompensation( uniform( 0.6 ), vec3( 0.9, 0.7, 0.4 ), uniform( 0.7 ) ), 1.0 ),
			'glsl'
		);
		assert.ok( glslCode.length > 100 && ! glslCode.includes( 'pow(' ) );

	} );

} );

describe( 'CinePostNode with Optional Blender AgX Tone Mapping', () => {

	it( 'defaults to toneMappingMode="none" (100% backward compatible) and wires opt-in toneMappingMode="agx" cleanly before grain & vignette', () => {

		const mockRenderer = createWGSLRenderer();
		const colorTex = createDummyTexture2D();

		// 1. Default mode stays 'none' and emits zero AgX log2 code
		const defaultPost = cinePost( texture( colorTex ) );
		assert.ok( defaultPost instanceof CinePostNode );
		assert.strictEqual( defaultPost.toneMappingMode, 'none' );
		assert.strictEqual( defaultPost.agxLook, 'BASE' );
		assertClose( defaultPost.agxExposure.value, 1.0 );

		const wgslDefault = generateCode( () => cinePost( vec4( 0.5, 0.4, 0.3, 1.0 ) ), 'wgsl', mockRenderer );
		assertWGSLMathSafe( wgslDefault, 'CinePostNode default toneMappingMode=none' );
		assert.ok( ! wgslDefault.includes( 'log2(' ), 'Default CinePostNode omits AgX log2 when toneMappingMode is none' );

		// 2. Opt-in toneMappingMode: 'agx' with agxLook + agxExposure + live setAgXLook()
		const agxPost = cinePost( texture( colorTex ), {
			toneMappingMode: 'agx',
			agxLook: 'PUNCHY',
			agxExposure: 1.3,
			grainIntensity: 0.02,
			vignetteIntensity: 0.35
		} );
		assert.strictEqual( agxPost.toneMappingMode, 'agx' );
		assert.strictEqual( agxPost.agxLook, 'PUNCHY' );
		assertClose( agxPost.agxExposure.value, 1.3 );
		assertClose( agxPost._agxLookPower.value.x, 1.35 );
		assertClose( agxPost._agxLookSaturation.value, 1.4 );

		// Live AgX look switching without shader recompilation
		assert.strictEqual( agxPost.setAgXLook( 'GOLDEN' ), agxPost );
		assert.strictEqual( agxPost.agxLook, 'GOLDEN' );
		assertClose( agxPost._agxLookSlope.value.x, 1.03 );
		assertClose( agxPost._agxLookSlope.value.z, 0.94 );
		assertClose( agxPost._agxLookSaturation.value, 1.18 );

		// Validation errors
		assert.throws( () => cinePost( vec4( 1, 1, 1, 1 ), { toneMappingMode: 'invalid_mode' } ) );
		assert.throws( () => cinePost( vec4( 1, 1, 1, 1 ), { toneMappingMode: 'agx', agxLook: 'UNKNOWN' } ) );
		assert.throws( () => agxPost.setAgXLook( 'UNKNOWN' ) );

		// 3. Full WGSLNodeBuilder compilation of CinePostNode with toneMappingMode: 'agx'
		const { vertexShader, fragmentShader } = compileToWGSL( agxPost, mockRenderer );
		assert.ok( vertexShader.length > 80 && ! vertexShader.includes( 'undefined' ) );
		assert.ok( fragmentShader.includes( 'log2(' ), 'CinePostNode toneMappingMode=agx compiles AgX log2 encoding' );
		assert.ok( fragmentShader.includes( '0.842479' ), 'CinePostNode toneMappingMode=agx embeds AgX inset matrix' );
		assert.ok( fragmentShader.includes( 'smoothstep(' ), 'CinePostNode retains vignette & split-tone stages' );
		assertWGSLMathSafe( fragmentShader, 'CinePostNode toneMappingMode=agx full build' );

		colorTex.dispose();

	} );

} );

describe( 'CubeLUTLoader Blender AgX Presets (BLENDER_AGX & BLENDER_AGX_PUNCHY)', () => {

	it( 'exposes deeply frozen BLENDER_AGX and BLENDER_AGX_PUNCHY presets with monotonic ramps, gamut bounds, highlight rolloff, and distinctness', () => {

		const agxKeys = [ 'BLENDER_AGX', 'BLENDER_AGX_PUNCHY' ];
		const luts = {};

		for ( const key of agxKeys ) {

			const preset = FILM_LUT_PRESETS[ key ];
			assert.ok( preset, `FILM_LUT_PRESETS.${ key } must exist` );
			assert.strictEqual( preset.name, key );
			assert.strictEqual( Object.isFrozen( preset ), true );
			assert.strictEqual( Object.isFrozen( preset.matrix ), true );
			assert.strictEqual( Object.isFrozen( preset.shadowTint ), true );
			assert.strictEqual( Object.isFrozen( preset.highlightTint ), true );

			const { lut, texture: tex } = createFilmLUT( key, 17 );
			assert.strictEqual( lut.size, 17 );
			assert.strictEqual( lut.title, preset.title );
			assert.strictEqual( lut.data.length, 17 * 17 * 17 * 3 );
			assert.ok( tex instanceof Data3DTexture );
			assert.strictEqual( tex.format, RGBAFormat );
			assert.strictEqual( tex.magFilter, LinearFilter );
			assert.strictEqual( tex.minFilter, LinearFilter );
			assert.strictEqual( tex.generateMipmaps, false );

			// Every LUT entry must be finite and within [0, 1]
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

			// Saturated bright red [1, 0, 0] rolls smoothly toward warm white via AgX inset/outset
			const brightRed = sampleLUT3D( lut, 1.0, 0.0, 0.0 );
			assert.ok( brightRed[ 0 ] > 0.95 && brightRed[ 1 ] > 0.50 && brightRed[ 2 ] > 0.50, `${ key } rolls bright red toward warm white (got [${ brightRed.join( ', ' ) }])` );

			// Round-trip .cube serialization
			const text = serializeCubeLUT( lut );
			const reparsed = parseCubeLUT( text );
			assert.strictEqual( reparsed.size, lut.size );
			assertClose( reparsed.data[ 100 ], lut.data[ 100 ], 1e-6 );

			// WGSL integration with lut3D()
			const wgsl = generateCode(
				() => lut3D( vec4( 0.5, 0.4, 0.3, 1.0 ), texture3D( tex ), lut.size, float( 1.0 ) ),
				'wgsl',
				createWGSLRenderer()
			);
			assertWGSLMathSafe( wgsl, `CubeLUTLoader ${ key } + lut3D WGSL` );
			assert.ok( wgsl.includes( 'textureSampleLevel(' ) );

			luts[ key ] = { lut, tex };

		}

		// BLENDER_AGX_PUNCHY has deeper contrast at mid-gray than BLENDER_AGX
		const baseMid = sampleLUT3D( luts.BLENDER_AGX.lut, 0.45, 0.45, 0.45 );
		const punchyMid = sampleLUT3D( luts.BLENDER_AGX_PUNCHY.lut, 0.45, 0.45, 0.45 );
		assert.ok( punchyMid[ 0 ] < baseMid[ 0 ], 'BLENDER_AGX_PUNCHY deepens midtone contrast relative to BLENDER_AGX' );

		// Pairwise distinctness across all presets in FILM_LUT_PRESETS
		const patches = [
			[ 0.20, 0.20, 0.20 ],
			[ 0.50, 0.50, 0.50 ],
			[ 0.80, 0.80, 0.80 ],
			[ 0.80, 0.35, 0.25 ],
			[ 0.25, 0.65, 0.30 ],
			[ 0.20, 0.40, 0.80 ]
		];
		const allKeys = Object.keys( FILM_LUT_PRESETS );
		const allBundles = {};

		for ( const k of allKeys ) {

			allBundles[ k ] = createFilmLUT( k, 17 );

		}

		for ( let a = 0; a < allKeys.length; a ++ ) {

			for ( let b = a + 1; b < allKeys.length; b ++ ) {

				let maxDiff = 0;

				for ( const [ r, g, bl ] of patches ) {

					const outA = sampleLUT3D( allBundles[ allKeys[ a ] ].lut, r, g, bl );
					const outB = sampleLUT3D( allBundles[ allKeys[ b ] ].lut, r, g, bl );

					for ( let c = 0; c < 3; c ++ ) {

						maxDiff = Math.max( maxDiff, Math.abs( outA[ c ] - outB[ c ] ) );

					}

				}

				assert.ok( maxDiff > 0.03, `Expected distinct LUTs for ${ allKeys[ a ] } vs ${ allKeys[ b ] } (maxDiff=${ maxDiff })` );

			}

		}

		for ( const k of allKeys ) allBundles[ k ].texture.dispose();
		for ( const k of agxKeys ) luts[ k ].tex.dispose();

	} );

} );
