import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	Color,
	DataTexture,
	DepthTexture,
	FloatType,
	LinearFilter,
	Mesh,
	MeshBasicNodeMaterial,
	NoToneMapping,
	PerspectiveCamera,
	PlaneGeometry,
	SRGBColorSpace,
	Scene,
	Vector3,
	WGSLNodeBuilder,
	WebGPUCoordinateSystem
} from 'three/webgpu';
import { context, float, texture, texture3D, vec3, vec4 } from 'three/tsl';

import { generateCode } from '../unit/tsl/code.js';

import { CineCamera } from '../../examples/jsm/cine/CineCamera.js';
import { createFilmLUT, parseCubeLUT } from '../../examples/jsm/cine/CubeLUTLoader.js';
import { cinePost } from '../../examples/jsm/tsl/display/CinePostNode.js';
import { LUTPostNode, lutGrade } from '../../examples/jsm/tsl/display/LUTPostNode.js';
import { BokehDoFNode, bokehDoF } from '../../examples/jsm/tsl/display/BokehDoFNode.js';
import {
	computeHistogram,
	computeWaveform,
	computeRGBParade,
	computeVectorscope,
	analyzeColorScopes,
	generateScopesSVG
} from '../../examples/jsm/cine/ColorGradingScopes.js';

function assertClose( actual, expected, eps = 1e-5, message = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, eps=${ eps }`
	);

}

function createWGSLRenderer( options = {} ) {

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
		reversedDepthBuffer: Boolean( options.reversedDepthBuffer ),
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
		hasFeature: options.hasFeature || ( () => false )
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

function createDummyTexture2D() {

	const tex = new DataTexture( new Uint8Array( 4 * 4 * 4 ), 4, 4 );
	tex.minFilter = LinearFilter;
	tex.magFilter = LinearFilter;
	tex.needsUpdate = true;
	return tex;

}

function fillSolidRGBA8( width, height, r, g, b, a = 255 ) {

	const buf = new Uint8Array( width * height * 4 );

	for ( let i = 0; i < width * height; i ++ ) {

		const off = i * 4;
		buf[ off ] = r;
		buf[ off + 1 ] = g;
		buf[ off + 2 ] = b;
		buf[ off + 3 ] = a;

	}

	return buf;

}

describe( 'LUTPostNode (WebGPU TSL 3D LUT Color Grading)', () => {

	it( 'accepts createFilmLUT bundles, Data3DTextures, Texture3DNodes, and parsed .cube LUTs with live uniform controls', () => {

		const kodak = createFilmLUT( 'KODAK_2383', 17 );
		const noir = createFilmLUT( 'NOIR_SILVER', 9 );
		const input = vec4( 0.5, 0.4, 0.3, 1.0 );

		// 1. Direct { lut, texture } bundle from createFilmLUT
		const gradeBundle = lutGrade( input, kodak );
		assert.ok( gradeBundle instanceof LUTPostNode );
		assert.strictEqual( gradeBundle.isLUTPostNode, true );
		assert.strictEqual( LUTPostNode.type, 'LUTPostNode' );
		assert.strictEqual( gradeBundle.lutTexture, kodak.texture );
		assertClose( gradeBundle.intensity.value, 1.0 );
		assertClose( gradeBundle.lutSize.value, 17 );
		assertClose( gradeBundle.inputGain.value, 1.0 );
		assertClose( gradeBundle.domainMin.value.x, 0.0 );
		assertClose( gradeBundle.domainMax.value.z, 1.0 );
		assert.strictEqual( gradeBundle.encodeLog, false );

		// Live uniform mutations without shader recompilation
		gradeBundle.intensity.value = 0.65;
		gradeBundle.inputGain.value = 1.25;
		gradeBundle.domainMin.value.set( 0.02, 0.02, 0.02 );
		gradeBundle.domainMax.value.set( 0.98, 0.98, 0.98 );
		assertClose( gradeBundle.intensity.value, 0.65 );
		assertClose( gradeBundle.inputGain.value, 1.25 );
		assertClose( gradeBundle.domainMin.value.x, 0.02 );
		assertClose( gradeBundle.domainMax.value.y, 0.98 );

		// Hot-swap LUT live via setLUT
		assert.strictEqual( gradeBundle.setLUT( noir ), gradeBundle );
		assert.strictEqual( gradeBundle.lutTexture, noir.texture );
		assertClose( gradeBundle.lutSize.value, 9 );

		// 2. Direct Data3DTexture + custom options + encodeLog: true
		const gradeTex = new LUTPostNode( input, noir.texture, {
			intensity: 0.8,
			inputGain: 1.5,
			domainMin: new Color( 0.0, 0.0, 0.0 ),
			domainMax: new Vector3( 1.0, 1.0, 1.0 ),
			encodeLog: true
		} );
		assertClose( gradeTex.intensity.value, 0.8 );
		assertClose( gradeTex.lutSize.value, 9 );
		assertClose( gradeTex.inputGain.value, 1.5 );
		assert.strictEqual( gradeTex.encodeLog, true );

		// 3. Explicit Texture3DNode
		const tex3DNode = texture3D( kodak.texture );
		const gradeNode = lutGrade( input, tex3DNode, { intensity: 0.5 } );
		assert.strictEqual( gradeNode.lutNode, tex3DNode );
		assertClose( gradeNode.lutSize.value, 17 );
		assertClose( gradeNode.intensity.value, 0.5 );

		// 4. Parsed .cube LUT descriptor directly from parseCubeLUT
		const cubeText = [
			'TITLE "Custom Domain Test"',
			'LUT_3D_SIZE 2',
			'DOMAIN_MIN -0.1 0.0 0.05',
			'DOMAIN_MAX 1.2 1.0 1.5',
			'0 0 0',
			'1 0 0',
			'0 1 0',
			'1 1 0',
			'0 0 1',
			'1 0 1',
			'0 1 1',
			'1 1 1'
		].join( '\n' );
		const parsed = parseCubeLUT( cubeText );
		const gradeParsed = lutGrade( input, parsed );
		assertClose( gradeParsed.lutSize.value, 2 );
		assertClose( gradeParsed.domainMin.value.x, - 0.1 );
		assertClose( gradeParsed.domainMax.value.z, 1.5 );

		// Invalid LUT input throws TypeError
		assert.throws( () => lutGrade( input, null ), TypeError );
		assert.throws( () => lutGrade( input, {} ), TypeError );

		gradeParsed.lutTexture.dispose();
		kodak.texture.dispose();
		noir.texture.dispose();

	} );

	it( 'compiles KODAK_2383 and NOIR_SILVER cleanly to WGSL with encodeLog off/on and zero unguarded pow() hazards', () => {

		const mockRenderer = createWGSLRenderer();
		const kodak = createFilmLUT( 'KODAK_2383', 17 );
		const noir = createFilmLUT( 'NOIR_SILVER', 17 );
		const colorTex = createDummyTexture2D();

		// 1. KODAK_2383 with encodeLog: false (default half-texel-centered 3D UV)
		const wgslKodak = generateCode(
			() => lutGrade( texture( colorTex ), kodak, { intensity: 0.9, encodeLog: false } ),
			'wgsl',
			mockRenderer
		);
		assertNoUnguardedPow( wgslKodak, 'LUTPostNode KODAK_2383 encodeLog=false' );
		assert.ok( wgslKodak.includes( 'textureSampleLevel(' ), 'KODAK_2383 LUT compiles to textureSampleLevel()' );
		assert.ok( wgslKodak.includes( '0.5' ), 'KODAK_2383 LUT emits half-texel-centered 0.5 offset' );
		assert.ok( ! wgslKodak.includes( 'log2(' ), 'encodeLog=false does not emit log2() shaper' );

		// 2. NOIR_SILVER with encodeLog: true (ARRI-style guarded log2 shaper)
		const wgslNoirLog = generateCode(
			() => lutGrade( vec3( 0.35, 0.25, 0.18 ), noir.texture, { intensity: 1.0, encodeLog: true, inputGain: 1.1 } ),
			'wgsl',
			mockRenderer
		);
		assertNoUnguardedPow( wgslNoirLog, 'LUTPostNode NOIR_SILVER encodeLog=true' );
		assert.ok( wgslNoirLog.includes( 'textureSampleLevel(' ), 'NOIR_SILVER LUT compiles to textureSampleLevel()' );
		assert.ok( wgslNoirLog.includes( 'log2(' ), 'encodeLog=true emits log2() shaper' );
		assert.ok( wgslNoirLog.includes( 'max(' ), 'encodeLog=true guards log2 base with max()' );

		// 3. FloatType 3D LUT when float32-filterable is enabled
		const floatLUT = createFilmLUT( 'KODAK_2383', 9, { type: FloatType } );
		const floatRenderer = createWGSLRenderer( { hasFeature: ( name ) => name === 'float32-filterable' } );
		const wgslFloat = generateCode(
			() => lutGrade( vec4( 0.6, 0.4, 0.2, 1.0 ), floatLUT ),
			'wgsl',
			floatRenderer
		);
		assertNoUnguardedPow( wgslFloat, 'LUTPostNode FloatType WGSL' );
		assert.ok( wgslFloat.includes( 'textureSampleLevel(' ) );

		// 4. Full WGSLNodeBuilder.build() (vertex + fragment shaders)
		const geom = new PlaneGeometry( 2, 2 );
		const mat = new MeshBasicNodeMaterial();
		mat.colorNode = lutGrade( texture( colorTex ), kodak, { intensity: 0.85, encodeLog: true } );
		const mesh = new Mesh( geom, mat );
		const builder = new WGSLNodeBuilder( mesh, mockRenderer );
		builder.scene = new Scene();
		builder.camera = new PerspectiveCamera();
		builder.build();

		assert.ok( builder.vertexShader.length > 80 && ! builder.vertexShader.includes( 'undefined' ) );
		assert.ok( builder.fragmentShader.includes( 'textureSampleLevel(' ) );
		assertNoUnguardedPow( builder.fragmentShader, 'LUTPostNode full WGSLNodeBuilder.build()' );

		geom.dispose();
		mat.dispose();
		colorTex.dispose();
		floatLUT.texture.dispose();
		kodak.texture.dispose();
		noir.texture.dispose();

	} );

} );

describe( 'BokehDoFNode (WebGPU TSL Physical CoC Vogel-Spiral Bokeh DoF)', () => {

	it( 'initializes defaults, clamps samples to [8, 32], syncs CineCamera & PerspectiveCamera live', () => {

		const colorNode = texture( createDummyTexture2D() );
		const depthNode = texture( createDummyTexture2D() );

		// 1. Default values with null camera
		const defDoF = bokehDoF( colorNode, depthNode );
		assert.ok( defDoF instanceof BokehDoFNode );
		assert.strictEqual( defDoF.isBokehDoFNode, true );
		assert.strictEqual( BokehDoFNode.type, 'BokehDoFNode' );
		assertClose( defDoF.focusDistance.value, 5.0 );
		assertClose( defDoF.focalLength.value, 50.0 );
		assertClose( defDoF.fStop.value, 2.8 );
		assertClose( defDoF.sensorHeight.value, 24.0 );
		assertClose( defDoF.cameraNear.value, 0.1 );
		assertClose( defDoF.cameraFar.value, 200.0 );
		assertClose( defDoF.maxBlurRadius.value, 0.022 );
		assertClose( defDoF.bokehGain.value, 1.35 );
		assertClose( defDoF.bokehThreshold.value, 0.85 );
		assertClose( defDoF.aspect.value, 16 / 9 );
		assert.strictEqual( defDoF.samples, 16 );

		// 2. Compile-time sample count clamping [8, 32]
		const lowSamples = bokehDoF( colorNode, depthNode, null, { samples: 2 } );
		assert.strictEqual( lowSamples.samples, 8 );

		const highSamples = bokehDoF( colorNode, depthNode, null, { samples: 128 } );
		assert.strictEqual( highSamples.samples, 32 );

		const customSamples = bokehDoF( colorNode, depthNode, { samples: 24, maxBlurRadius: 0.03 } );
		assert.strictEqual( customSamples.samples, 24 );
		assertClose( customSamples.maxBlurRadius.value, 0.03 );

		// 3. Seeded from CineCamera + live syncCamera() updates
		const cineCam = new CineCamera( {
			sensorPreset: 'SUPER_35',
			focalLength: 85,
			focusDistance: 3.2,
			fStop: 1.4,
			near: 0.25,
			far: 500,
			aspect: 2.39
		} );

		const cineDoF = bokehDoF( colorNode, depthNode, cineCam );
		assertClose( cineDoF.focusDistance.value, 3.2 );
		assertClose( cineDoF.focalLength.value, 85 );
		assertClose( cineDoF.fStop.value, 1.4 );
		assertClose( cineDoF.sensorHeight.value, 18.66 );
		assertClose( cineDoF.cameraNear.value, 0.25 );
		assertClose( cineDoF.cameraFar.value, 500 );
		assertClose( cineDoF.aspect.value, 2.39 );

		// Mutate CineCamera lens parameters and re-sync live
		cineCam.focusDistance = 11.5;
		cineCam.focalLength = 35;
		cineCam.fStop = 4.0;
		cineCam.near = 0.5;
		cineCam.far = 1200;
		cineCam.aspect = 16 / 9;
		cineCam.setSensorPreset( 'FULL_FRAME' );

		assert.strictEqual( cineDoF.syncCamera( cineCam ), cineDoF );
		assertClose( cineDoF.focusDistance.value, 11.5 );
		assertClose( cineDoF.focalLength.value, 35 );
		assertClose( cineDoF.fStop.value, 4.0 );
		assertClose( cineDoF.sensorHeight.value, 24.0 );
		assertClose( cineDoF.cameraNear.value, 0.5 );
		assertClose( cineDoF.cameraFar.value, 1200 );
		assertClose( cineDoF.aspect.value, 16 / 9 );

		// Sync from standard PerspectiveCamera
		const perspCam = new PerspectiveCamera( 50, 4 / 3, 0.2, 350 );
		cineDoF.syncCamera( perspCam );
		assertClose( cineDoF.cameraNear.value, 0.2 );
		assertClose( cineDoF.cameraFar.value, 350 );
		assertClose( cineDoF.aspect.value, 4 / 3 );
		assertClose( cineDoF.sensorHeight.value, perspCam.getFilmHeight(), 1e-4 );

		// Null-safe syncCamera
		assert.strictEqual( cineDoF.syncCamera( null ), cineDoF );

		// Live mutation of optical uniforms
		cineDoF.maxBlurRadius.value = 0.035;
		cineDoF.bokehGain.value = 2.0;
		cineDoF.bokehThreshold.value = 0.7;
		assertClose( cineDoF.maxBlurRadius.value, 0.035 );
		assertClose( cineDoF.bokehGain.value, 2.0 );
		assertClose( cineDoF.bokehThreshold.value, 0.7 );

	} );

	it( 'compiles cleanly to WGSL across sample counts, depth modes, and full cinePost + lutGrade composition with zero pow() hazards', () => {

		const mockRenderer = createWGSLRenderer();
		const reversedRenderer = createWGSLRenderer( { reversedDepthBuffer: true } );
		const colorTex = createDummyTexture2D();
		const depthTex = new DepthTexture( 4, 4 );
		const cineCam = new CineCamera( { focalLength: 50, fStop: 1.8, focusDistance: 4.5, near: 0.1, far: 250 } );
		const kodak = createFilmLUT( 'KODAK_2383', 17 );

		// 1. Standard 16-sample perspective depth with hardware DepthTexture & LinearFilter color
		const wgsl16 = generateCode(
			() => bokehDoF( texture( colorTex ), texture( depthTex ), cineCam ),
			'wgsl',
			mockRenderer
		);
		assertNoUnguardedPow( wgsl16, 'BokehDoFNode 16-sample standard depth' );
		assert.ok( ! wgsl16.includes( 'pow(' ), 'BokehDoFNode emits zero pow() calls' );
		assert.ok( wgsl16.includes( 'textureSample(' ), 'BokehDoFNode hardware-samples LinearFilter color texture' );
		assert.ok( wgsl16.includes( 'for (' ), 'BokehDoFNode compiles Vogel disk loop' );
		assert.ok( wgsl16.includes( 'smoothstep(' ), 'BokehDoFNode includes smoothstep bleed & bokeh weighting' );
		assert.ok( wgsl16.includes( 'sqrt(' ), 'BokehDoFNode includes Vogel spiral radial sqrt()' );
		assert.ok( wgsl16.includes( 'cos(' ) && wgsl16.includes( 'sin(' ), 'BokehDoFNode includes golden-angle trig offsets' );

		// 2. Custom 24-sample reversed WebGPU depth buffer
		const wgsl24Rev = generateCode(
			() => bokehDoF( texture( colorTex ), texture( depthTex ), cineCam, { samples: 24, bokehGain: 1.8 } ),
			'wgsl',
			reversedRenderer
		);
		assertNoUnguardedPow( wgsl24Rev, 'BokehDoFNode 24-sample reversed depth' );
		assert.ok( ! wgsl24Rev.includes( 'pow(' ), 'Reversed-depth BokehDoFNode emits zero pow() calls' );
		assert.ok( wgsl24Rev.includes( '24' ), 'Custom sample count 24 is compiled into loop bound' );

		// 3. Procedural colorNode via convertToTexture + linear scalar depthNode
		const wgslLinear = generateCode(
			() => bokehDoF( vec4( 0.8, 0.6, 0.4, 1.0 ), float( 12.0 ), cineCam, { samples: 8, isLinearDepth: true } ),
			'wgsl',
			mockRenderer
		);
		assertNoUnguardedPow( wgslLinear, 'BokehDoFNode procedural color + linear depth' );
		assert.ok( ! wgslLinear.includes( 'pow(' ) );

		// 4. Full composed studio post-processing chain: bokehDoF -> cinePost -> lutGrade
		const wgslComposed = generateCode(
			() => {

				const dofNode = bokehDoF( texture( colorTex ), texture( depthTex ), cineCam, { samples: 16 } );
				const postNode = cinePost( dofNode, {
					vignetteIntensity: 0.25,
					grainIntensity: 0.015,
					halationStrength: 0.12
				} );
				return lutGrade( postNode, kodak, { intensity: 0.85 } );

			},
			'wgsl',
			mockRenderer
		);
		assertNoUnguardedPow( wgslComposed, 'Composed bokehDoF + cinePost + lutGrade WGSL' );
		assert.ok( wgslComposed.includes( 'textureSampleLevel(' ), 'Composed chain retains 3D LUT textureSampleLevel()' );
		assert.ok( wgslComposed.includes( 'smoothstep(' ), 'Composed chain includes DoF + CinePost smoothstep()' );

		// 5. Full WGSLNodeBuilder.build() (vertex + fragment shaders)
		const geom = new PlaneGeometry( 2, 2 );
		const mat = new MeshBasicNodeMaterial();
		mat.colorNode = lutGrade(
			cinePost( bokehDoF( texture( colorTex ), texture( depthTex ), cineCam, { samples: 12 } ) ),
			kodak
		);
		const mesh = new Mesh( geom, mat );
		const builder = new WGSLNodeBuilder( mesh, mockRenderer );
		builder.scene = new Scene();
		builder.camera = cineCam;
		builder.build();

		assert.ok( builder.vertexShader.length > 80 && ! builder.vertexShader.includes( 'undefined' ) );
		assert.ok( builder.fragmentShader.length > 300 );
		assertNoUnguardedPow( builder.fragmentShader, 'Composed BokehDoF + CinePost + LUTPost full WGSLNodeBuilder.build()' );

		geom.dispose();
		mat.dispose();
		colorTex.dispose();
		depthTex.dispose();
		kodak.texture.dispose();

	} );

} );

describe( 'ColorGradingScopes (Pure-CPU Studio Colorist Telemetry & SVG)', () => {

	it( 'detects pure black crushing, pure white clipping, high-contrast dynamic range, and linear Float32Array HDR', () => {

		const w = 32;
		const h = 32;

		// 1. Pure black image
		const blackBuf = fillSolidRGBA8( w, h, 0, 0, 0 );
		const blackHist = computeHistogram( blackBuf, w, h, { bins: 64, stride: 1 } );
		assert.strictEqual( blackHist.r.length, 64 );
		assert.strictEqual( blackHist.luma.length, 64 );
		assertClose( blackHist.luma[ 0 ], 1.0, 1e-6 );
		assertClose( blackHist.crushedLowFraction, 1.0, 1e-6 );
		assertClose( blackHist.clippedHighFraction, 0.0, 1e-6 );
		assertClose( blackHist.contrastRatio, 1.0, 1e-6 );
		assertClose( blackHist.dynamicRangeStops, 0.0, 1e-6 );

		// 2. Pure white image (Uint8ClampedArray support)
		const whiteBuf = new Uint8ClampedArray( fillSolidRGBA8( w, h, 255, 255, 255 ) );
		const whiteHist = computeHistogram( whiteBuf, w, h, { bins: 64, stride: 1 } );
		assertClose( whiteHist.luma[ 63 ], 1.0, 1e-6 );
		assertClose( whiteHist.clippedHighFraction, 1.0, 1e-6 );
		assertClose( whiteHist.crushedLowFraction, 0.0, 1e-6 );
		assertClose( whiteHist.contrastRatio, 1.0, 1e-6 );
		assertClose( whiteHist.dynamicRangeStops, 0.0, 1e-6 );

		// 3. Split half-black / half-white high-contrast frame
		const splitBuf = new Uint8Array( w * h * 4 );

		for ( let y = 0; y < h; y ++ ) {

			for ( let x = 0; x < w; x ++ ) {

				const off = ( y * w + x ) * 4;
				const v = x < w / 2 ? 0 : 255;
				splitBuf[ off ] = v;
				splitBuf[ off + 1 ] = v;
				splitBuf[ off + 2 ] = v;
				splitBuf[ off + 3 ] = 255;

			}

		}

		const splitHist = computeHistogram( splitBuf, w, h, { bins: 32, stride: 1 } );
		assertClose( splitHist.crushedLowFraction, 0.5, 1e-6 );
		assertClose( splitHist.clippedHighFraction, 0.5, 1e-6 );
		assert.ok( splitHist.contrastRatio > 100, `Expected high contrastRatio (> 100), got ${ splitHist.contrastRatio }` );
		assert.ok( splitHist.dynamicRangeStops > 6.5, `Expected high dynamicRangeStops (> 6.5), got ${ splitHist.dynamicRangeStops }` );

		// 4. Linear Float32Array HDR buffer (half 0.04 linear, half 1.28 linear -> exact 5-stop DR = 32:1)
		const hdrBuf = new Float32Array( w * h * 4 );

		for ( let i = 0; i < w * h; i ++ ) {

			const off = i * 4;
			const v = i < ( w * h ) / 2 ? 0.04 : 1.28;
			hdrBuf[ off ] = v;
			hdrBuf[ off + 1 ] = v;
			hdrBuf[ off + 2 ] = v;
			hdrBuf[ off + 3 ] = 1.0;

		}

		const hdrHist = computeHistogram( hdrBuf, w, h, { bins: 64, stride: 1, isLinear: true } );
		assertClose( hdrHist.clippedHighFraction, 0.5, 1e-6 );
		assertClose( hdrHist.crushedLowFraction, 0.0, 1e-6 );
		assertClose( hdrHist.dynamicRangeStops, 5.0, 0.15, 'Linear HDR 0.04 vs 1.28 spans ~5.0 EV stops' );
		assertClose( hdrHist.contrastRatio, 32.0, 3.5, 'Linear HDR 0.04 vs 1.28 has ~32:1 contrast ratio' );

	} );

	it( 'verifies computeRGBParade and computeWaveform on RGB vertical gradient and R/G/B column stripes', () => {

		const w = 96;
		const h = 64;

		// Pattern A: Vertical RGB gradient (R ramps 0->1 top-to-bottom, G ramps 1->0, B constant 0.5)
		const gradBuf = new Uint8Array( w * h * 4 );

		for ( let y = 0; y < h; y ++ ) {

			const t = y / ( h - 1 );
			const r = Math.round( t * 255 );
			const g = Math.round( ( 1 - t ) * 255 );
			const b = 128;

			for ( let x = 0; x < w; x ++ ) {

				const off = ( y * w + x ) * 4;
				gradBuf[ off ] = r;
				gradBuf[ off + 1 ] = g;
				gradBuf[ off + 2 ] = b;
				gradBuf[ off + 3 ] = 255;

			}

		}

		const paradeGrad = computeRGBParade( gradBuf, w, h, { columns: 24, rows: 32, stride: 1 } );
		assert.strictEqual( paradeGrad.r.grid.length, 24 * 32 );
		assert.strictEqual( paradeGrad.g.grid.length, 24 * 32 );
		assert.strictEqual( paradeGrad.b.grid.length, 24 * 32 );

		for ( let c = 0; c < 24; c ++ ) {

			assertClose( paradeGrad.r.columnStats[ c ].min, 0.0, 0.02 );
			assertClose( paradeGrad.r.columnStats[ c ].median, 0.5, 0.05 );
			assertClose( paradeGrad.r.columnStats[ c ].max, 1.0, 0.02 );

			assertClose( paradeGrad.g.columnStats[ c ].min, 0.0, 0.02 );
			assertClose( paradeGrad.g.columnStats[ c ].median, 0.5, 0.05 );
			assertClose( paradeGrad.g.columnStats[ c ].max, 1.0, 0.02 );

			assertClose( paradeGrad.b.columnStats[ c ].min, 128 / 255, 0.01 );
			assertClose( paradeGrad.b.columnStats[ c ].median, 128 / 255, 0.01 );
			assertClose( paradeGrad.b.columnStats[ c ].max, 128 / 255, 0.01 );

		}

		// Pattern B: Left third pure Red, middle third pure Green, right third pure Blue
		const stripeBuf = new Uint8Array( w * h * 4 );

		for ( let y = 0; y < h; y ++ ) {

			for ( let x = 0; x < w; x ++ ) {

				const off = ( y * w + x ) * 4;

				if ( x < w / 3 ) {

					stripeBuf[ off ] = 255;
					stripeBuf[ off + 1 ] = 0;
					stripeBuf[ off + 2 ] = 0;

				} else if ( x < ( 2 * w ) / 3 ) {

					stripeBuf[ off ] = 0;
					stripeBuf[ off + 1 ] = 255;
					stripeBuf[ off + 2 ] = 0;

				} else {

					stripeBuf[ off ] = 0;
					stripeBuf[ off + 1 ] = 0;
					stripeBuf[ off + 2 ] = 255;

				}

				stripeBuf[ off + 3 ] = 255;

			}

		}

		const paradeStripes = computeRGBParade( stripeBuf, w, h, { columns: 24, rows: 16, stride: 1 } );
		// Column 2 (Red third): R=1, G=0, B=0
		assertClose( paradeStripes.r.columnStats[ 2 ].median, 1.0, 1e-4 );
		assertClose( paradeStripes.g.columnStats[ 2 ].median, 0.0, 1e-4 );
		assertClose( paradeStripes.b.columnStats[ 2 ].median, 0.0, 1e-4 );
		assertClose( paradeStripes.r.grid[ 15 * 24 + 2 ], 1.0, 1e-4 );

		// Column 12 (Green third): R=0, G=1, B=0
		assertClose( paradeStripes.r.columnStats[ 12 ].median, 0.0, 1e-4 );
		assertClose( paradeStripes.g.columnStats[ 12 ].median, 1.0, 1e-4 );
		assertClose( paradeStripes.b.columnStats[ 12 ].median, 0.0, 1e-4 );
		assertClose( paradeStripes.g.grid[ 15 * 24 + 12 ], 1.0, 1e-4 );

		// Column 20 (Blue third): R=0, G=0, B=1
		assertClose( paradeStripes.r.columnStats[ 20 ].median, 0.0, 1e-4 );
		assertClose( paradeStripes.g.columnStats[ 20 ].median, 0.0, 1e-4 );
		assertClose( paradeStripes.b.columnStats[ 20 ].median, 1.0, 1e-4 );
		assertClose( paradeStripes.b.grid[ 15 * 24 + 20 ], 1.0, 1e-4 );

		// Luma Waveform matches Rec.709 weights across the three primary stripes: G (0.7152) > R (0.2126) > B (0.0722)
		const wf = computeWaveform( stripeBuf, w, h, { columns: 24, rows: 32, stride: 1 } );
		assert.strictEqual( wf.grid.length, 24 * 32 );
		assertClose( wf.columnStats[ 2 ].median, 0.2126, 0.01 );
		assertClose( wf.columnStats[ 12 ].median, 0.7152, 0.01 );
		assertClose( wf.columnStats[ 20 ].median, 0.0722, 0.01 );

	} );

	it( 'verifies Vectorscope skin-tone I-line alignment, neutral gray card zero saturation, and valid standalone SVG output', () => {

		const w = 64;
		const h = 48;

		// 1. Neutral 18%/50% gray card -> near-zero saturation, scatter peak strictly at center
		const grayBuf = fillSolidRGBA8( w, h, 128, 128, 128 );
		const grayVec = computeVectorscope( grayBuf, w, h, { size: 48, stride: 1 } );
		assert.strictEqual( grayVec.grid.length, 48 * 48 );
		assertClose( grayVec.meanSaturation, 0.0, 1e-5, 'Gray card has near-zero meanSaturation' );
		assertClose( grayVec.maxSaturation, 0.0, 1e-5, 'Gray card has near-zero maxSaturation' );
		assertClose( grayVec.skinToneLineAlignment, 0.0, 1e-5 );
		assertClose( grayVec.grid[ 24 * 48 + 24 ], 1.0, 1e-5, 'Gray card plots directly at vectorscope center' );

		// 2. Warm skin-tone patch (ColorChecker Light Skin #c29682 & medium warm skin) -> high skinToneLineAlignment
		const skinBuf = fillSolidRGBA8( w, h, 204, 150, 118 );
		const skinVec = computeVectorscope( skinBuf, w, h, { size: 48, stride: 1 } );
		assert.ok( skinVec.meanSaturation > 0.15 && skinVec.meanSaturation < 0.6 );
		assert.ok( skinVec.warmChromaCount > 0 );
		assertClose( skinVec.skinToneLineAlignment, 1.0, 1e-5, 'Warm skin-tone patch aligns 100% with Rec.709 I-line' );

		// 3. Pure red / pure yellow warm-ish primaries lie outside ±18 deg of 123 deg I-line
		const yellowBuf = fillSolidRGBA8( w, h, 190, 190, 20 );
		const yellowVec = computeVectorscope( yellowBuf, w, h, { size: 48, stride: 1 } );
		assert.ok( yellowVec.meanSaturation > 0.6 );
		assertClose( yellowVec.skinToneLineAlignment, 0.0, 1e-5, 'Pure yellow does not falsely align with skin-tone I-line' );

		// 4. Unified analyzeColorScopes + generateScopesSVG standalone visualization
		const scopes = analyzeColorScopes( skinBuf, w, h, { stride: 1 } );
		assert.strictEqual( scopes.width, w );
		assert.strictEqual( scopes.height, h );
		assert.ok( scopes.histogram && scopes.waveform && scopes.rgbParade && scopes.vectorscope );
		assertClose( scopes.summary.skinToneLineAlignment, 1.0, 1e-5 );
		assertClose( scopes.summary.clippedHighFraction, 0.0, 1e-5 );

		const svg = generateScopesSVG( scopes, {
			width: 960,
			height: 540,
			title: 'Shot 04 <Hero & Skin> "Grade"'
		} );

		assert.ok( svg.startsWith( '<svg xmlns="http://www.w3.org/2000/svg"' ), 'SVG has valid XML namespace root' );
		assert.ok( svg.trim().endsWith( '</svg>' ), 'SVG closes cleanly with </svg>' );
		assert.ok( ! svg.includes( 'NaN' ), 'SVG contains zero NaN coordinates' );
		assert.ok( ! svg.includes( 'undefined' ), 'SVG contains zero undefined tokens' );
		assert.ok( svg.includes( 'LUMA WAVEFORM' ), 'SVG includes Luma Waveform panel' );
		assert.ok( svg.includes( 'RGB PARADE' ), 'SVG includes RGB Parade panel' );
		assert.ok( svg.includes( 'VECTORSCOPE' ) && svg.includes( 'I-LINE' ), 'SVG includes Vectorscope with I-line crosshair' );
		assert.ok( svg.includes( 'HISTOGRAM' ), 'SVG includes Histogram panel' );
		assert.ok( svg.includes( 'CLIP' ) && svg.includes( 'DR' ), 'SVG includes Clipping and DR stats' );
		assert.ok( svg.includes( 'Shot 04 &lt;Hero &amp; Skin&gt; &quot;Grade&quot;' ), 'SVG properly XML-escapes title text' );

		// Input validation errors
		assert.throws( () => computeHistogram( null, 8, 8 ), TypeError );
		assert.throws( () => computeHistogram( new Uint8Array( 16 ), 8, 8 ), RangeError );
		assert.throws( () => computeWaveform( grayBuf, w, h, { rows: 1 } ), RangeError );
		assert.throws( () => computeVectorscope( grayBuf, w, h, { size: 4 } ), RangeError );
		assert.throws( () => generateScopesSVG( null ), TypeError );

	} );

} );
