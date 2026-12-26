import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	AgXToneMapping,
	Color,
	DataTexture,
	DepthTexture,
	HalfFloatType,
	LinearFilter,
	Mesh,
	MeshBasicNodeMaterial,
	NoToneMapping,
	PerspectiveCamera,
	PlaneGeometry,
	SRGBColorSpace,
	Scene,
	StandardNodeLibrary,
	Vector2,
	Vector3,
	WGSLNodeBuilder,
	WebGPUCoordinateSystem
} from 'three/webgpu';
import { context, float, texture, vec4 } from 'three/tsl';

import { generateCode } from '../unit/tsl/code.js';

import { CineCamera } from '../../examples/jsm/cine/CineCamera.js';
import { createFilmLUT } from '../../examples/jsm/cine/CubeLUTLoader.js';
import { OfflineAccumulatorWebGPU } from '../../examples/jsm/offline/OfflineAccumulatorWebGPU.js';
import {
	ScreenSpaceSunShaftsNode,
	sunShafts
} from '../../examples/jsm/tsl/display/ScreenSpaceSunShaftsNode.js';
import {
	CinemaPipeline,
	createCinemaPipeline
} from '../../examples/jsm/cine/CinemaPipeline.js';

function assertClose( actual, expected, eps = 1e-5, message = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, eps=${ eps }`
	);

}

function createMockWebGPURenderer( options = {} ) {

	let currentTarget = null;
	const clearColor = new Color( 0x000000 );
	let clearAlpha = 1;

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
		samples: 1,
		currentSamples: 1,
		autoClear: true,
		dithering: false,
		toneMapping: options.toneMapping !== undefined ? options.toneMapping : NoToneMapping,
		toneMappingExposure: 1.0,
		outputColorSpace: SRGBColorSpace,
		lighting: { enabled: false },
		shadowMap: { enabled: false },
		xr: { enabled: false },
		contextNode: context(),
		library: new StandardNodeLibrary(),
		debug: { diagnostics: { keywords: false } },
		getOutputBufferType: () => HalfFloatType,
		getRenderTarget: () => currentTarget,
		setRenderTarget: ( target ) => {

			currentTarget = target;

		},
		getClearColor: ( target ) => target.copy( clearColor ),
		setClearColor: ( c, a ) => {

			clearColor.set( c );
			if ( a !== undefined ) clearAlpha = a;

		},
		getClearAlpha: () => clearAlpha,
		getDrawingBufferSize: ( target ) => target.set( 1280, 720 ),
		getPixelRatio: () => 1,
		getMRT: () => null,
		hasFeature: options.hasFeature || ( ( name ) => name === 'rg11b10ufloat-renderable' ),
		clear: () => {},
		render: () => {}
	};

}

/**
 * Verifies that every `pow( base, exp )` emitted in generated WGSL guards its base
 * with `max(...)`, `clamp(...)`, or a strictly positive numeric literal (directly or
 * via an earlier `var`/`let` assignment in the same shader) so Intel UHD WebGPU
 * never produces `pow(0, y)` NaNs.
 *
 * @param {string} wgsl - Generated WGSL shader code.
 * @param {string} label - Diagnostic label.
 */
function assertNoUnguardedPow( wgsl, label ) {

	assert.ok( typeof wgsl === 'string' && wgsl.length > 0, `${ label } must produce non-empty WGSL` );
	assert.ok( ! wgsl.includes( 'undefined' ), `${ label } WGSL must not contain undefined` );
	assert.ok( ! wgsl.includes( 'NaN' ), `${ label } WGSL must not contain NaN` );

	// Exclude Three.js core built-in sRGBTransferOETF helper (which uses mix-masked pow(color, vec3<f32>(0.41666)))
	const checkedWgsl = wgsl.replace( /\bpow\s*\(\s*color\s*,\s*vec3<f32>\(\s*0\.41666\s*\)\s*\)/g, '/*sRGBTransferOETF*/' );

	const regex = /\bpow\s*\(/g;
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
		const isDirectlyGuarded = /\bmax\s*\(/.test( trimmed ) || /\bclamp\s*\(/.test( trimmed );

		// Also recognize guarded local variable (e.g. `nodeVar0 = max( ... ); pow( nodeVar0, ... )`)
		let isVarGuarded = false;

		if ( ! isPositiveLiteral && ! isDirectlyGuarded && /^[A-Za-z_][A-Za-z0-9_]*$/.test( trimmed ) ) {

			const assignRegex = new RegExp( `\\b${ trimmed }\\b[^=\\n]*=\\s*[^;\\n]*\\b(?:max|clamp)\\s*\\(` );
			isVarGuarded = assignRegex.test( checkedWgsl.slice( 0, match.index ) );

		}

		assert.ok(
			isPositiveLiteral || isDirectlyGuarded || isVarGuarded,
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

function compileOutputNodeToWGSL( outputNode, renderer, scene, camera ) {

	const geom = new PlaneGeometry( 2, 2 );
	const mat = new MeshBasicNodeMaterial();
	mat.fragmentNode = outputNode;
	const mesh = new Mesh( geom, mat );

	const builder = new WGSLNodeBuilder( mesh, renderer );
	builder.scene = scene;
	builder.camera = camera;
	builder.build();

	const vertexShader = builder.vertexShader;
	const fragmentShader = builder.fragmentShader;

	geom.dispose();
	mat.dispose();

	return { vertexShader, fragmentShader };

}

describe( 'ScreenSpaceSunShaftsNode (WebGPU TSL Radial God-Rays)', () => {

	it( 'initializes default live uniforms, clamps compile-time samples to [8, 48], and rotates sub-sample seeds deterministically', () => {

		const colorNode = texture( createDummyTexture2D() );
		const depthNode = texture( new DepthTexture( 4, 4 ) );

		const shafts = sunShafts( colorNode, depthNode );
		assert.ok( shafts instanceof ScreenSpaceSunShaftsNode );
		assert.strictEqual( shafts.isScreenSpaceSunShaftsNode, true );
		assert.strictEqual( ScreenSpaceSunShaftsNode.type, 'ScreenSpaceSunShaftsNode' );
		assert.strictEqual( shafts.samples, 24 );
		assertClose( shafts.lightScreenPos.value.x, 0.5 );
		assertClose( shafts.lightScreenPos.value.y, 0.72 );
		assertClose( shafts.density.value, 0.92 );
		assertClose( shafts.decay.value, 0.94 );
		assertClose( shafts.weight.value, 0.36 );
		assertClose( shafts.exposure.value, 0.55 );
		assertClose( shafts.depthThreshold.value, 0.996 );
		assertClose( shafts.shaftTint.value.x, 1.0 );
		assertClose( shafts.shaftTint.value.y, 0.88 );
		assertClose( shafts.shaftTint.value.z, 0.68 );
		assertClose( shafts.visibility.value, 1.0 );
		assertClose( shafts.jitterSeed.value, 0.0 );

		// Sample clamping [8, 48]
		const low = sunShafts( colorNode, depthNode, { samples: 2 } );
		assert.strictEqual( low.samples, 8 );

		const high = sunShafts( colorNode, depthNode, { samples: 128 } );
		assert.strictEqual( high.samples, 48 );

		const custom = new ScreenSpaceSunShaftsNode( colorNode, depthNode, {
			samples: 36,
			lightScreenPos: new Vector2( 0.25, 0.3 ),
			shaftTint: '#ffd28a',
			exposure: 0.75
		} );
		assert.strictEqual( custom.samples, 36 );
		assertClose( custom.lightScreenPos.value.x, 0.25 );
		assertClose( custom.lightScreenPos.value.y, 0.3 );
		assertClose( custom.exposure.value, 0.75 );
		assert.ok( custom.shaftTint.value.x > custom.shaftTint.value.z );

		// Deterministic MRQ sub-sample seed rotation
		const seed0 = shafts.applySubSampleSeed( 0, 5 );
		const seed1 = shafts.applySubSampleSeed( 1, 5 );
		const seed0Frame6 = shafts.applySubSampleSeed( 0, 6 );
		const seed0Repeat = shafts.applySubSampleSeed( 0, 5 );

		assert.strictEqual( seed0, seed0Repeat );
		assert.notStrictEqual( seed0, seed1 );
		assert.notStrictEqual( seed0, seed0Frame6 );
		assertClose( shafts.jitterSeed.value, seed0Repeat );

	} );

	it( 'syncSunFromWorld projects 3D sun directions & window positions accurately and smoothly fades visibility behind camera', () => {

		const colorNode = texture( createDummyTexture2D() );
		const depthNode = texture( new DepthTexture( 4, 4 ) );
		const shafts = sunShafts( colorNode, depthNode );

		const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 500 );
		camera.position.set( 0, 2, 10 );
		camera.lookAt( 0, 2, 0 );
		camera.updateMatrixWorld( true );
		camera.updateProjectionMatrix();

		// 1. Sun straight ahead (-Z) -> exact screen center (0.5, 0.5), full visibility = 1
		assert.strictEqual( shafts.syncSunFromWorld( new Vector3( 0, 0, - 1 ), camera, true ), shafts );
		assertClose( shafts.lightScreenPos.value.x, 0.5, 1e-4 );
		assertClose( shafts.lightScreenPos.value.y, 0.5, 1e-4 );
		assertClose( shafts.visibility.value, 1.0, 1e-5 );

		// 2. Sun upper-right in front of camera -> u > 0.5, v < 0.5 (WebGPU top-left screenUV), high visibility
		shafts.syncSunFromWorld( [ 0.25, 0.25, - 1.0 ], camera, true );
		assert.ok( shafts.lightScreenPos.value.x > 0.55 && shafts.lightScreenPos.value.x < 1.0 );
		assert.ok( shafts.lightScreenPos.value.y > 0.0 && shafts.lightScreenPos.value.y < 0.45 );
		assertClose( shafts.visibility.value, 1.0, 1e-4 );

		// 3. Sun strictly behind camera (+Z) -> visibility drops to 0.0 with finite coordinates
		shafts.syncSunFromWorld( new Vector3( 0, 0.2, 1.0 ), camera, true );
		assertClose( shafts.visibility.value, 0.0, 1e-6 );
		assert.ok( Number.isFinite( shafts.lightScreenPos.value.x ) );
		assert.ok( Number.isFinite( shafts.lightScreenPos.value.y ) );

		// 4. Sun perpendicular (90 deg off forward) -> visibility = 0.0
		shafts.syncSunFromWorld( new Vector3( 1, 0, 0 ), camera, true );
		assertClose( shafts.visibility.value, 0.0, 1e-6 );

		// 5. Window / local world light position (isDirection = false)
		const windowPos = new Vector3( - 2, 3.5, - 4 );
		shafts.syncSunFromWorld( windowPos, camera, false );
		assert.ok( shafts.lightScreenPos.value.x < 0.5 && shafts.lightScreenPos.value.x > 0.0 );
		assert.ok( shafts.lightScreenPos.value.y < 0.5 && shafts.lightScreenPos.value.y > 0.0 );
		assert.ok( shafts.visibility.value > 0.9 );

		// Turn camera away from the window -> visibility smoothly drops to 0
		camera.lookAt( 0, 2, 20 );
		camera.updateMatrixWorld( true );
		shafts.syncSunFromWorld( windowPos, camera, false );
		assertClose( shafts.visibility.value, 0.0, 1e-6 );

	} );

	it( 'compiles cleanly to WGSL across standard depth, reversed depth, and null-depth modes with ZERO pow() hazards', () => {

		const mockRenderer = createMockWebGPURenderer();
		const reversedRenderer = createMockWebGPURenderer( { reversedDepthBuffer: true } );
		const colorTex = createDummyTexture2D();
		const depthTex = new DepthTexture( 4, 4 );

		// 1. Standard depth buffer with 24 samples
		const wgslStd = generateCode(
			() => sunShafts( texture( colorTex ), texture( depthTex ), { samples: 24 } ),
			'wgsl',
			mockRenderer
		);
		assertNoUnguardedPow( wgslStd, 'ScreenSpaceSunShaftsNode standard depth' );
		assert.ok( ! wgslStd.includes( 'pow(' ), 'ScreenSpaceSunShaftsNode must emit zero pow() calls' );
		assert.ok( wgslStd.includes( 'for (' ), 'Emits radial march loop' );
		assert.ok( wgslStd.includes( 'smoothstep(' ), 'Emits depth-occlusion smoothstep mask' );
		assert.ok( wgslStd.includes( '52.9829189' ), 'Emits IGN temporal dithering' );

		// 2. Reversed depth buffer with custom 32 samples
		const wgslRev = generateCode(
			() => sunShafts( texture( colorTex ), texture( depthTex ), { samples: 32, exposure: 0.7 } ),
			'wgsl',
			reversedRenderer
		);
		assertNoUnguardedPow( wgslRev, 'ScreenSpaceSunShaftsNode reversed depth' );
		assert.ok( ! wgslRev.includes( 'pow(' ), 'Reversed-depth sun shafts must emit zero pow() calls' );
		assert.ok( wgslRev.includes( '32' ), 'Compiles custom sample count 32' );

		// 3. Procedural color node + scalar depth / null depth fallback
		const wgslNoDepth = generateCode(
			() => sunShafts( vec4( 1.0, 0.9, 0.7, 1.0 ), null, { samples: 12 } ),
			'wgsl',
			mockRenderer
		);
		assertNoUnguardedPow( wgslNoDepth, 'ScreenSpaceSunShaftsNode null depth fallback' );
		assert.ok( ! wgslNoDepth.includes( 'pow(' ) );

		const wgslScalarDepth = generateCode(
			() => sunShafts( texture( colorTex ), float( 1.0 ), { samples: 16 } ),
			'wgsl',
			mockRenderer
		);
		assertNoUnguardedPow( wgslScalarDepth, 'ScreenSpaceSunShaftsNode scalar depth' );
		assert.ok( ! wgslScalarDepth.includes( 'pow(' ) );

		// 4. Full WGSLNodeBuilder.build() (vertex + fragment shaders)
		const { vertexShader, fragmentShader } = compileOutputNodeToWGSL(
			sunShafts( texture( colorTex ), texture( depthTex ), { samples: 24 } ),
			mockRenderer,
			new Scene(),
			new PerspectiveCamera()
		);
		assert.ok( vertexShader.length > 80 && ! vertexShader.includes( 'undefined' ) );
		assert.ok( fragmentShader.length > 250 );
		assert.ok( ! fragmentShader.includes( 'pow(' ), 'Full WGSLNodeBuilder fragment shader contains zero pow() calls' );
		assertNoUnguardedPow( fragmentShader, 'ScreenSpaceSunShaftsNode full build' );

		colorTex.dispose();
		depthTex.dispose();

	} );

} );

describe( 'CinemaPipeline & createCinemaPipeline (Unified One-Call WebGPU Composer)', () => {

	it( 'builds minimal cinePost-only pipeline, compiles to WGSL, runs renderFrame(), and disposes cleanly', () => {

		const renderer = createMockWebGPURenderer();
		const scene = new Scene();
		const camera = new CineCamera( { focalLength: 50, fStop: 2.8, focusDistance: 5.0 } );

		const cinema = createCinemaPipeline( renderer, scene, camera, { cinePost: true } );
		assert.ok( cinema instanceof CinemaPipeline );
		assert.strictEqual( cinema.isCinemaPipeline, true );
		assert.ok( cinema.nodes.scenePass && cinema.nodes.scenePass.isPassNode );
		assert.strictEqual( cinema.nodes.gi, null );
		assert.strictEqual( cinema.nodes.volumetricFog, null );
		assert.strictEqual( cinema.nodes.sunShafts, null );
		assert.strictEqual( cinema.nodes.bokehDoF, null );
		assert.strictEqual( cinema.nodes.anamorphicFlare, null );
		assert.strictEqual( cinema.nodes.lensEffects, null );
		assert.ok( cinema.nodes.cinePost && cinema.nodes.cinePost.isCinePostNode );
		assert.strictEqual( cinema.nodes.lutPost, null );
		assert.strictEqual( cinema.accumulator, null );
		assert.ok( cinema.renderPipeline && cinema.renderPipeline.isRenderPipeline );
		assert.strictEqual( cinema.renderPipeline.outputColorTransform, true );
		assert.strictEqual( cinema.outputNode, cinema.nodes.cinePost );

		// Compile minimal pipeline outputNode with WGSLNodeBuilder
		const { vertexShader, fragmentShader } = compileOutputNodeToWGSL( cinema.outputNode, renderer, scene, camera );
		assert.ok( vertexShader.length > 80 && ! vertexShader.includes( 'undefined' ) );
		assert.ok( fragmentShader.length > 200 );
		assertNoUnguardedPow( fragmentShader, 'Minimal CinemaPipeline outputNode WGSL' );

		// Test renderFrame() in single-pass mode (mock renderPipeline.render)
		let pipelineRenderCalls = 0;
		cinema.renderPipeline.render = () => {

			pipelineRenderCalls ++;

		};

		let updateCalledWith = null;
		const stats = cinema.renderFrame( 15, ( t, f ) => {

			updateCalledWith = { t, f };

		} );

		assert.strictEqual( pipelineRenderCalls, 1 );
		assert.strictEqual( stats.samples, 1 );
		assert.strictEqual( stats.frameIndex, 15 );
		assert.strictEqual( updateCalledWith.f, 15 );
		assertClose( updateCalledWith.t, 15 / 30 );
		assertClose( cinema.nodes.cinePost.frameSeed.value, 15 );

		// Lazy setLUT() on a pipeline initially created without a LUT
		assert.strictEqual( cinema.setLUT( 'FUJI_3513', 0.65 ), cinema );
		assert.ok( cinema.nodes.lutPost && cinema.nodes.lutPost.isLUTPostNode );
		assert.strictEqual( cinema.outputNode, cinema.nodes.lutPost );
		assert.strictEqual( cinema.renderPipeline.outputColorTransform, false );
		assertClose( cinema.nodes.lutPost.intensity.value, 0.65 );
		assert.strictEqual( cinema.currentLUT, 'FUJI_3513' );

		// Dispose and verify double-dispose is safe
		cinema.dispose();
		assert.strictEqual( cinema.renderPipeline, null );
		assert.strictEqual( cinema.outputNode, null );
		assert.strictEqual( cinema.nodes.scenePass, null );
		assert.strictEqual( cinema.nodes.cinePost, null );
		assert.strictEqual( cinema.nodes.lutPost, null );
		cinema.dispose();

	} );

	it( 'assembles the full UE5-style stack, supports live hot-swapping, and compiles cleanly via WGSLNodeBuilder', () => {

		const renderer = createMockWebGPURenderer();
		const scene = new Scene();
		const camera = new CineCamera( { focalLength: 50, fStop: 2.8, focusDistance: 6.0, near: 0.1, far: 300 } );
		camera.position.set( 0, 2, 10 );
		camera.lookAt( 0, 2, 0 );
		camera.updateMatrixWorld( true );

		const cinema = createCinemaPipeline( renderer, scene, camera, {
			gi: 'preview',
			volumetricFog: true,
			sunShafts: true,
			bokehDoF: true,
			anamorphicFlare: true,
			lensEffects: true,
			look: 'PIXAR_WARM',
			lens: 'PANAVISION_C_SERIES_40',
			lut: 'KODAK_2383'
		} );

		// 1. Verify every stage of the linear-HDR -> display chain is wired
		assert.ok( cinema.nodes.gi && cinema.nodes.gi.isCinematicGI );
		assert.strictEqual( cinema.nodes.gi.presetName, 'preview' );
		assert.strictEqual( cinema.nodes.scenePass, cinema.nodes.gi.scenePass );
		assert.ok( cinema.nodes.volumetricFog && cinema.nodes.volumetricFog.isVolumetricFogNode );
		assert.ok( cinema.nodes.sunShafts && cinema.nodes.sunShafts.isScreenSpaceSunShaftsNode );
		assert.ok( cinema.nodes.bokehDoF && cinema.nodes.bokehDoF.isBokehDoFNode );
		assert.ok( cinema.nodes.anamorphicFlare && cinema.nodes.anamorphicFlare.isAnamorphicFlareNode );
		assert.ok( cinema.nodes.lensEffects && cinema.nodes.lensEffects.isLensEffectsNode );
		assert.ok( cinema.nodes.cinePost && cinema.nodes.cinePost.isCinePostNode );
		assert.ok( cinema.nodes.lutPost && cinema.nodes.lutPost.isLUTPostNode );

		// Verify LUTPostNode runs after RenderOutputNode with outputColorTransform disabled
		assert.strictEqual( cinema.outputNode, cinema.nodes.lutPost );
		assert.strictEqual( cinema.nodes.lutPost.inputNode.isRenderOutputNode, true );
		assert.strictEqual( cinema.renderPipeline.outputColorTransform, false );
		assertClose( cinema.nodes.lutPost.intensity.value, 0.75 );

		// Verify PIXAR_WARM look + PANAVISION_C_SERIES_40 lens applied
		assert.strictEqual( cinema.currentLook, 'PIXAR_WARM' );
		assert.strictEqual( cinema.currentLens, 'PANAVISION_C_SERIES_40' );
		assert.strictEqual( cinema.currentLUT, 'KODAK_2383' );
		assert.strictEqual( renderer.toneMapping, AgXToneMapping );
		assert.strictEqual( camera.sensorPreset, 'ANAMORPHIC_2X' );
		assert.strictEqual( camera.focalLength, 40 );
		assertClose( camera.anamorphicSqueeze, 2.0 );
		assertClose( cinema.nodes.anamorphicFlare.intensity.value, 0.52 );
		assert.ok( cinema.nodes.anamorphicFlare.streakTint.value.z > cinema.nodes.anamorphicFlare.streakTint.value.x );
		assertClose( cinema.nodes.lensEffects.distortion.value, - 0.068 );
		assertClose( cinema.nodes.bokehDoF.focalLength.value, 40 );

		// 2. Full WGSLNodeBuilder compilation of the assembled outputNode & RenderPipeline context (with AgX + sRGB + 3D LUT)
		const { vertexShader, fragmentShader } = compileOutputNodeToWGSL( cinema.outputNode, renderer, scene, camera );
		assert.ok( vertexShader.length > 80 && ! vertexShader.includes( 'undefined' ) );
		assert.ok( fragmentShader.length > 300 );
		assert.ok( fragmentShader.includes( 'textureSampleLevel(' ), 'Full stack outputNode compiles 3D LUT lookup' );
		assertNoUnguardedPow( fragmentShader, 'Full UE5 CinemaPipeline outputNode WGSL' );

		// Compile RenderPipeline quad material directly with active AgX + sRGB context
		cinema.renderPipeline._update();
		const rpBuilder = new WGSLNodeBuilder( cinema.renderPipeline._quadMesh, renderer );
		rpBuilder.scene = scene;
		rpBuilder.camera = camera;
		rpBuilder.build();
		assert.ok( rpBuilder.fragmentShader.includes( 'textureSampleLevel(' ), 'RenderPipeline fragment shader compiles 3D LUT' );
		assertNoUnguardedPow( rpBuilder.fragmentShader, 'Full UE5 CinemaPipeline RenderPipeline AgX+LUT WGSL' );

		// Also compile intermediate RTT-isolated stages directly so every stage's WGSL is verified
		for ( const stageName of [ 'volumetricFog', 'sunShafts', 'bokehDoF', 'anamorphicFlare', 'lensEffects', 'cinePost' ] ) {

			const stageCompiled = compileOutputNodeToWGSL( cinema.nodes[ stageName ], renderer, scene, camera );
			assertNoUnguardedPow( stageCompiled.fragmentShader, `Full UE5 CinemaPipeline stage ${ stageName }` );

		}

		// 3. Runtime hot-swapping: setLook, setLens, setLUT, notifyCameraCut, syncFrame
		assert.strictEqual( cinema.setLook( 'BLADE_RUNNER_NOIR' ), cinema );
		assert.strictEqual( cinema.currentLook, 'BLADE_RUNNER_NOIR' );
		assertClose( renderer.toneMappingExposure, 0.92 );
		assertClose( cinema.nodes.cinePost.vignetteIntensity.value, 0.52 );
		assertClose( cinema.nodes.volumetricFog.baseDensity.value, 0.048 );

		assert.strictEqual( cinema.setLens( 'ZEISS_MASTER_PRIME_50' ), cinema );
		assert.strictEqual( cinema.currentLens, 'ZEISS_MASTER_PRIME_50' );
		assert.strictEqual( camera.focalLength, 50 );
		assertClose( camera.fStop, 1.3 );
		assertClose( cinema.nodes.anamorphicFlare.intensity.value, 0.0 );
		assertClose( cinema.nodes.lensEffects.distortion.value, - 0.002 );
		assertClose( cinema.nodes.bokehDoF.focalLength.value, 50 );
		assertClose( cinema.nodes.bokehDoF.fStop.value, 1.3 );

		const lutNodeRef = cinema.nodes.lutPost;
		const prevLutTex = lutNodeRef.lutTexture;
		assert.strictEqual( cinema.setLUT( 'NOIR_SILVER', 0.9 ), cinema );
		assert.strictEqual( cinema.nodes.lutPost, lutNodeRef, 'setLUT hot-swaps in place without recreating node' );
		assert.notStrictEqual( lutNodeRef.lutTexture, prevLutTex );
		assertClose( lutNodeRef.intensity.value, 0.9 );
		assert.strictEqual( cinema.currentLUT, 'NOIR_SILVER' );

		// Hot-swap to custom caller-supplied LUT bundle
		const customBundle = createFilmLUT( 'TEAL_ORANGE', 9 );
		cinema.setLUT( customBundle, 0.5 );
		assert.strictEqual( lutNodeRef.lutTexture, customBundle.texture );
		assertClose( lutNodeRef.lutSize.value, 9 );
		assertClose( lutNodeRef.intensity.value, 0.5 );

		// Disable LUT cleanly without recompiling
		cinema.setLUT( null );
		assertClose( lutNodeRef.intensity.value, 0.0 );
		assert.strictEqual( cinema.currentLUT, null );

		// Camera cut forwards to CinematicGI
		cinema.nodes.gi.applySubSampleSeed( 3, 9 );
		const prevCuts = cinema.nodes.gi._cutCount;
		assert.strictEqual( cinema.notifyCameraCut(), cinema );
		assert.strictEqual( cinema.nodes.gi._cutCount, prevCuts + 1 );
		assert.strictEqual( cinema.nodes.gi.giNode._temporalDirection.value, 0 );

		// syncFrame updates cinePost.frameSeed, bokehDoF, volumetricFog, and sunShafts
		camera.focusDistance = 12.5;
		camera.position.set( 1, 3, 8 );
		camera.lookAt( 1, 3, 0 );
		camera.updateMatrixWorld( true );

		assert.strictEqual( cinema.syncFrame( 42, { sunDirection: [ 0.0, 0.0, - 1.0 ] } ), cinema );
		assertClose( cinema.nodes.cinePost.frameSeed.value, 42 );
		assertClose( cinema.nodes.bokehDoF.focusDistance.value, 12.5 );
		assertClose( cinema.nodes.volumetricFog.worldMatrix.value.elements[ 12 ], 1.0 );
		assertClose( cinema.nodes.sunShafts.lightScreenPos.value.x, 0.5, 1e-4 );
		assertClose( cinema.nodes.sunShafts.lightScreenPos.value.y, 0.5, 1e-4 );
		assertClose( cinema.nodes.sunShafts.visibility.value, 1.0, 1e-4 );

		// Sun behind camera fades shafts visibility to 0 via syncFrame
		cinema.syncFrame( 43, { sunDirection: [ 0.0, 0.0, 1.0 ] } );
		assertClose( cinema.nodes.sunShafts.visibility.value, 0.0, 1e-6 );

		// Clean dispose
		cinema.dispose();
		assert.strictEqual( cinema.nodes.gi, null );
		assert.strictEqual( cinema.nodes.lutPost, null );
		assert.strictEqual( cinema.renderPipeline, null );
		assert.strictEqual( cinema.outputNode, null );

		customBundle.texture.dispose();

	} );

	it( 'wires OfflineAccumulatorWebGPU with automatic sub-sample seed hooks and shared CinePost resolve uniforms', () => {

		const renderer = createMockWebGPURenderer();
		const scene = new Scene();
		const camera = new CineCamera( { focalLength: 50, fStop: 2.0, focusDistance: 4.0 } );

		const userSubSamples = [];
		const cinema = createCinemaPipeline( renderer, scene, camera, {
			gi: 'preview',
			volumetricFog: true,
			sunShafts: true,
			bokehDoF: true,
			cinePost: true,
			lut: 'KODAK_2383',
			lens: 'PANAVISION_C_SERIES_40',
			accumulator: {
				temporalSamples: 2,
				spatialSamples: 2,
				fps: 24,
				onSubSample: ( sample ) => userSubSamples.push( sample.sampleIndex )
			}
		} );

		assert.ok( cinema.accumulator instanceof OfflineAccumulatorWebGPU );
		assert.strictEqual( cinema.accumulator.totalSamples, 4 );
		assert.strictEqual( cinema.accumulator.apertureBlades, 7, 'Lens profile configures accumulator apertureBlades' );
		assertClose( cinema.accumulator.anamorphicSqueeze, 2.0, 1e-6, 'Lens profile configures accumulator squeeze' );

		// Exercise onSubSample hook directly across sub-samples
		cinema.syncFrame( 7 );
		cinema.accumulator.onSubSample( { sampleIndex: 0 } );
		const giDir0 = cinema.nodes.gi.giNode._temporalDirection.value;
		const fogSeed0 = cinema.nodes.volumetricFog.subSampleSeed.value;
		const shaftSeed0 = cinema.nodes.sunShafts.jitterSeed.value;

		camera.focusDistance = 9.5;
		cinema.accumulator.onSubSample( { sampleIndex: 1 } );
		const giDir1 = cinema.nodes.gi.giNode._temporalDirection.value;
		const fogSeed1 = cinema.nodes.volumetricFog.subSampleSeed.value;
		const shaftSeed1 = cinema.nodes.sunShafts.jitterSeed.value;

		assert.notStrictEqual( giDir0, giDir1, 'GI temporal direction rotates per sub-sample' );
		assert.notStrictEqual( fogSeed0, fogSeed1, 'VolumetricFog jitter seed rotates per sub-sample' );
		assert.notStrictEqual( shaftSeed0, shaftSeed1, 'SunShafts jitter seed rotates per sub-sample' );
		assertClose( cinema.nodes.bokehDoF.focusDistance.value, 9.5, 1e-5, 'BokehDoF syncs camera per sub-sample' );
		assert.deepStrictEqual( userSubSamples, [ 0, 1 ] );

		// Verify accumulator.postNode shares exact live UniformNodes with cinema.nodes.cinePost
		const accumPost = cinema.accumulator.postNode( vec4( 0.5, 0.5, 0.5, 1.0 ) );
		assert.strictEqual( accumPost.saturation, cinema.nodes.cinePost.saturation );
		assert.strictEqual( accumPost.frameSeed, cinema.nodes.cinePost.frameSeed );

		// Execute full renderFrame() through OfflineAccumulatorWebGPU + _samplePipeline + LUT resolve
		let sampleRenderCount = 0;
		cinema._samplePipeline.render = () => {

			sampleRenderCount ++;

		};

		let updateCount = 0;
		const frameStats = cinema.renderFrame( 12, () => {

			updateCount ++;

		} );
		assert.strictEqual( frameStats.samples, 4 );
		assert.strictEqual( updateCount, 4 );
		assert.strictEqual( sampleRenderCount, 4 );
		assertClose( cinema.nodes.cinePost.frameSeed.value, 12 );
		assert.ok( cinema._lutResolveQuad !== null && cinema._lutResolveQuad.material !== null );

		// Compile the accumulated LUT resolve quad material to WGSL
		const resolveBuilder = new WGSLNodeBuilder( cinema._lutResolveQuad, renderer );
		resolveBuilder.scene = scene;
		resolveBuilder.camera = camera;
		resolveBuilder.build();
		assert.ok( resolveBuilder.fragmentShader.includes( 'textureSampleLevel(' ) );
		assertNoUnguardedPow( resolveBuilder.fragmentShader, 'Accumulated LUT resolve quad WGSL' );

		cinema.dispose();
		assert.strictEqual( cinema.accumulator, null );

		// Config-object GI option + validation errors
		const giObjCinema = createCinemaPipeline( renderer, scene, camera, {
			gi: { preset: 'studio', giIntensity: 1.4, ssrIntensity: 0.75, aoIntensity: 1.2 },
			cinePost: false
		} );
		assert.strictEqual( giObjCinema.nodes.gi.presetName, 'studio' );
		assertClose( giObjCinema.nodes.gi.giIntensity, 1.4 );
		assertClose( giObjCinema.nodes.gi.ssrIntensity, 0.75 );
		assertClose( giObjCinema.nodes.gi.aoIntensity, 1.2 );
		assert.strictEqual( giObjCinema.nodes.cinePost, null );
		giObjCinema.dispose();

		assert.throws( () => new CinemaPipeline( null, scene, camera ) );
		assert.throws( () => new CinemaPipeline( renderer, null, camera ) );
		assert.throws( () => new CinemaPipeline( renderer, scene, null ) );

	} );

	it( 'focuses the first frame after a cut with the lens of the new shot', () => {

		const camera = new CineCamera( { focalLength: 85, fStop: 8, focusDistance: 40, aspect: 16 / 9 } );
		const cinema = createCinemaPipeline( createMockWebGPURenderer(), new Scene(), camera, {
			accumulator: { temporalSamples: 4, spatialSamples: 2, fps: 24, jitterScale: 0 }
		} );

		// The new shot is wide open and its subject stands 3 m in front of the camera
		const subject = new Vector3( 0, 0, - 3 );
		const seen = [];
		let lensOffset = 0;
		cinema._samplePipeline.render = () => {

			lensOffset = Math.max( lensOffset, camera.position.length() );
			seen.push( subject.clone().project( camera ) );

		};

		const stats = cinema.renderFrame( 5, () => {

			camera.fStop = 1.4;
			camera.focusDistance = 3;

		} );

		assert.strictEqual( seen.length, 8 );
		assert.ok( lensOffset > 0.02 && lensOffset <= 0.085 / 1.4 / 2, `the samples use the open aperture, ${ lensOffset }` );
		for ( const p of seen ) assert.ok( Math.hypot( p.x, p.y ) < 1e-6, `the subject stays in place, ${ p.x }, ${ p.y }` );
		assert.strictEqual( stats.focusDistance, 3 );
		cinema.dispose();

	} );

} );
