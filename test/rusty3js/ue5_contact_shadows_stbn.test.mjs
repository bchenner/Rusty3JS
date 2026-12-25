import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	Data3DTexture,
	DataTexture,
	DepthTexture,
	DirectionalLight,
	LinearFilter,
	Mesh,
	MeshBasicNodeMaterial,
	NearestFilter,
	NoToneMapping,
	PerspectiveCamera,
	PlaneGeometry,
	RepeatWrapping,
	RGBAFormat,
	SRGBColorSpace,
	Scene,
	SpotLight,
	UnsignedByteType,
	Vector2,
	Vector3,
	WGSLNodeBuilder,
	WebGPUCoordinateSystem
} from 'three/webgpu';
import { context, float, screenCoordinate, screenUV, texture, texture3D, uniform, vec2, vec3, vec4 } from 'three/tsl';

import { generateCode } from '../unit/tsl/code.js';

import { CineCamera } from '../../examples/jsm/cine/CineCamera.js';
import { AreaLightShadowRig } from '../../examples/jsm/lights/AreaLightShadowRig.js';
import {
	generateSTBNTile,
	createSTBNTexture,
	sampleSTBN,
	interleavedGradientNoise
} from '../../examples/jsm/tsl/display/BlueNoiseSTBN.js';
import {
	ScreenSpaceContactShadowsNode,
	contactShadows
} from '../../examples/jsm/tsl/display/ScreenSpaceContactShadowsNode.js';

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
 * Verifies generated WGSL is non-empty, free of `undefined`/`NaN`, and emits
 * zero unguarded `pow(...)` calls.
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

function createLinearDataTexture2D() {

	const tex = new DataTexture( new Uint8Array( 4 * 4 * 4 ), 4, 4 );
	tex.minFilter = LinearFilter;
	tex.magFilter = LinearFilter;
	tex.needsUpdate = true;
	return tex;

}

function measureSTBNChannelStats( data, size, depth, channel ) {

	const sliceCount = size * size;
	let madX = 0;
	let madY = 0;
	let madT = 0;
	let sumMean3 = 0;
	let sumSqMean3 = 0;
	let minPairT = 1.0;
	let count = 0;

	for ( let t = 0; t < depth; t ++ ) {

		const tc = t * sliceCount;
		const tp = ( ( t + 1 ) % depth ) * sliceCount;
		let pairT = 0;

		for ( let y = 0; y < size; y ++ ) {

			const ym = ( ( y + size - 1 ) % size ) * size;
			const yc = y * size;
			const yp = ( ( y + 1 ) % size ) * size;

			for ( let x = 0; x < size; x ++ ) {

				const xm = ( x + size - 1 ) % size;
				const xp = ( x + 1 ) % size;

				const v = data[ ( tc + yc + x ) * 4 + channel ] / 255.0;
				const vx = data[ ( tc + yc + xp ) * 4 + channel ] / 255.0;
				const vy = data[ ( tc + yp + x ) * 4 + channel ] / 255.0;
				const vt = data[ ( tp + yc + x ) * 4 + channel ] / 255.0;

				madX += Math.abs( v - vx );
				madY += Math.abs( v - vy );
				const dT = Math.abs( v - vt );
				madT += dT;
				pairT += dT;

				const m3 = (
					data[ ( tc + ym + xm ) * 4 + channel ] +
					data[ ( tc + ym + x ) * 4 + channel ] +
					data[ ( tc + ym + xp ) * 4 + channel ] +
					data[ ( tc + yc + xm ) * 4 + channel ] +
					data[ ( tc + yc + x ) * 4 + channel ] +
					data[ ( tc + yc + xp ) * 4 + channel ] +
					data[ ( tc + yp + xm ) * 4 + channel ] +
					data[ ( tc + yp + x ) * 4 + channel ] +
					data[ ( tc + yp + xp ) * 4 + channel ]
				) / ( 9.0 * 255.0 );

				sumMean3 += m3;
				sumSqMean3 += m3 * m3;
				count ++;

			}

		}

		pairT /= sliceCount;
		if ( pairT < minPairT ) minPairT = pairT;

	}

	const mean3 = sumMean3 / count;
	const var3 = sumSqMean3 / count - mean3 * mean3;
	const whiteVar3 = ( 1.0 / 12.0 ) / 9.0;

	return {
		madX: madX / count,
		madY: madY / count,
		madT: madT / count,
		minPairT,
		var3,
		var3Ratio: var3 / whiteVar3
	};

}

describe( 'BlueNoiseSTBN (Spatiotemporal Blue Noise & IGN)', () => {

	it( 'generateSTBNTile is deterministic, caches default singleton, stays in [0, 255], and outperforms white noise spatially and temporally', () => {

		const tileDefaultA = generateSTBNTile();
		const tileDefaultB = generateSTBNTile( { size: 64, depth: 16, seed: 42 } );
		assert.strictEqual( tileDefaultA, tileDefaultB, 'Default (64, 16, 42) tile is cached as a singleton' );
		assert.strictEqual( tileDefaultA.size, 64 );
		assert.strictEqual( tileDefaultA.depth, 16 );
		assert.strictEqual( tileDefaultA.seed, 42 );
		assert.ok( tileDefaultA.data instanceof Uint8Array );
		assert.strictEqual( tileDefaultA.data.length, 64 * 64 * 16 * 4 );

		// Uncached regeneration with identical seed is bit-identical
		const tileFreshA = generateSTBNTile( { size: 64, depth: 16, seed: 42, cache: false } );
		assert.notStrictEqual( tileFreshA, tileDefaultA );
		assert.deepStrictEqual( tileFreshA.data, tileDefaultA.data, 'Same seed produces bit-identical STBN tile' );

		// Warm synthesis performance check (~13 ms isolated; generous headroom under parallel test workers)
		const t0 = performance.now();
		const tileAlt = generateSTBNTile( { size: 64, depth: 16, seed: 1337, cache: false } );
		const elapsedMs = performance.now() - t0;
		assert.ok( elapsedMs < 250, `Warm 64x64x16 STBN synthesis should be fast (got ${ elapsedMs.toFixed( 2 ) } ms)` );

		// Different seeds produce distinct distributions
		let diffCount = 0;

		for ( let i = 0; i < 1024; i ++ ) {

			if ( tileAlt.data[ i ] !== tileDefaultA.data[ i ] ) diffCount ++;

		}

		assert.ok( diffCount > 900, 'Different seed produces distinct STBN values' );

		// Verify bounds [0, 255] and full dynamic range across all 4 channels
		for ( let ch = 0; ch < 4; ch ++ ) {

			let minB = 255;
			let maxB = 0;

			for ( let i = ch; i < tileDefaultA.data.length; i += 4 ) {

				const b = tileDefaultA.data[ i ];
				if ( b < minB ) minB = b;
				if ( b > maxB ) maxB = b;

			}

			assert.ok( minB <= 2 && maxB >= 253, `Channel ${ ch } spans full [0, 255] range (min=${ minB }, max=${ maxB })` );

		}

		// Statistical superiority over uniform white noise across all 4 RGBA channels
		const whiteNoiseMAD = 1.0 / 3.0;

		for ( let ch = 0; ch < 4; ch ++ ) {

			const s = measureSTBNChannelStats( tileDefaultA.data, 64, 16, ch );
			assert.ok(
				s.var3Ratio < 0.50,
				`Channel ${ ch } 3x3 spatial mean variance ratio (${ s.var3Ratio.toFixed( 4 ) }) must be < 0.50x white noise`
			);
			assert.ok(
				s.madX > 0.36 && s.madY > 0.36,
				`Channel ${ ch } adjacent spatial MAD (${ s.madX.toFixed( 4 ) }, ${ s.madY.toFixed( 4 ) }) must exceed 0.36 (white noise = ${ whiteNoiseMAD.toFixed( 4 ) })`
			);
			assert.ok(
				s.madT > 0.36 && s.minPairT > 0.36,
				`Channel ${ ch } temporal frame-to-frame MAD (${ s.madT.toFixed( 4 ) }, minPair=${ s.minPairT.toFixed( 4 ) }) must exceed 0.36`
			);

		}

		// Verify R & G decorrelation and (B, A) 2D anti-clustering
		const totalVoxels = 64 * 64 * 16;
		let sR = 0, sG = 0, sRR = 0, sGG = 0, sRG = 0;
		let dist2DX = 0, dist2DT = 0;
		const sliceCount = 64 * 64;

		for ( let i = 0; i < totalVoxels; i ++ ) {

			const off = i * 4;
			const r = tileDefaultA.data[ off ] / 255.0;
			const g = tileDefaultA.data[ off + 1 ] / 255.0;
			sR += r;
			sG += g;
			sRR += r * r;
			sGG += g * g;
			sRG += r * g;

			const t = ( i / sliceCount ) | 0;
			const p = i - t * sliceCount;
			const y = ( p / 64 ) | 0;
			const x = p - y * 64;
			const offX = ( t * sliceCount + y * 64 + ( ( x + 1 ) & 63 ) ) * 4;
			const offT = ( ( ( t + 1 ) & 15 ) * sliceCount + p ) * 4;

			const b0 = tileDefaultA.data[ off + 2 ] / 255.0;
			const a0 = tileDefaultA.data[ off + 3 ] / 255.0;
			dist2DX += Math.hypot( b0 - tileDefaultA.data[ offX + 2 ] / 255.0, a0 - tileDefaultA.data[ offX + 3 ] / 255.0 );
			dist2DT += Math.hypot( b0 - tileDefaultA.data[ offT + 2 ] / 255.0, a0 - tileDefaultA.data[ offT + 3 ] / 255.0 );

		}

		const mR = sR / totalVoxels;
		const mG = sG / totalVoxels;
		const corrRG = ( sRG / totalVoxels - mR * mG ) / Math.sqrt( ( sRR / totalVoxels - mR * mR ) * ( sGG / totalVoxels - mG * mG ) );
		assert.ok( Math.abs( corrRG ) < 0.05, `R and G scalar STBN channels must be decorrelated (corr=${ corrRG.toFixed( 4 ) })` );

		// Expected 2D Euclidean distance of uniform white noise on [0,1]^2 is ~0.5214
		assert.ok( dist2DX / totalVoxels > 0.56, `(B, A) 2D spatial neighbor distance (${ ( dist2DX / totalVoxels ).toFixed( 4 ) }) must exceed 2D white noise (0.5214)` );
		assert.ok( dist2DT / totalVoxels > 0.58, `(B, A) 2D temporal neighbor distance (${ ( dist2DT / totalVoxels ).toFixed( 4 ) }) must exceed 2D white noise (0.5214)` );

	} );

	it( 'createSTBNTexture builds a valid toroidal Data3DTexture with singleton caching', () => {

		const texA = createSTBNTexture();
		const texB = createSTBNTexture();
		assert.strictEqual( texA, texB, 'Default STBN Data3DTexture is cached as a singleton' );
		assert.ok( texA instanceof Data3DTexture );
		assert.strictEqual( texA.isData3DTexture, true );
		assert.strictEqual( texA.format, RGBAFormat );
		assert.strictEqual( texA.type, UnsignedByteType );
		assert.strictEqual( texA.minFilter, NearestFilter );
		assert.strictEqual( texA.magFilter, NearestFilter );
		assert.strictEqual( texA.wrapS, RepeatWrapping );
		assert.strictEqual( texA.wrapT, RepeatWrapping );
		assert.strictEqual( texA.wrapR, RepeatWrapping );
		assert.strictEqual( texA.generateMipmaps, false );
		assert.ok( texA.version > 0, 'needsUpdate increments texture version' );
		assert.strictEqual( texA.image.width, 64 );
		assert.strictEqual( texA.image.height, 64 );
		assert.strictEqual( texA.image.depth, 16 );

		const customTex = createSTBNTexture( { size: 32, depth: 8, seed: 99, cache: false } );
		assert.notStrictEqual( customTex, texA );
		assert.strictEqual( customTex.image.width, 32 );
		assert.strictEqual( customTex.image.height, 32 );
		assert.strictEqual( customTex.image.depth, 8 );
		customTex.dispose();

	} );

	it( 'sampleSTBN and interleavedGradientNoise compile cleanly to WGSL with zero pow() hazards', () => {

		const mockRenderer = createWGSLRenderer();
		const frameUniform = uniform( 0.0 );

		// 1. Default STBN texture sampling (NearestFilter -> textureLoad in WGSL)
		const wgslSTBN = generateCode(
			() => sampleSTBN( screenUV, frameUniform, { resolution: new Vector2( 1920, 1080 ) } ),
			'wgsl',
			mockRenderer
		);
		assertNoUnguardedPow( wgslSTBN, 'sampleSTBN default' );
		assert.ok( ! wgslSTBN.includes( 'pow(' ), 'sampleSTBN emits zero pow() calls' );
		assert.ok( wgslSTBN.includes( 'textureLoad(' ) || wgslSTBN.includes( 'textureSampleLevel(' ), 'sampleSTBN emits explicit-level 3D texture fetch' );

		// 2. Custom filterable 3D texture -> emits textureSampleLevel(
		const customLinearSTBN = createSTBNTexture( { size: 16, depth: 8, seed: 7, cache: false } );
		customLinearSTBN.minFilter = LinearFilter;
		customLinearSTBN.magFilter = LinearFilter;
		const wgslSTBNLinear = generateCode(
			() => sampleSTBN( screenUV, frameUniform, { texture: texture3D( customLinearSTBN ), resolution: vec2( 1280.0, 720.0 ) } ),
			'wgsl',
			mockRenderer
		);
		assertNoUnguardedPow( wgslSTBNLinear, 'sampleSTBN linear 3D texture' );
		assert.ok( ! wgslSTBNLinear.includes( 'pow(' ) );
		assert.ok( wgslSTBNLinear.includes( 'textureSampleLevel(' ), 'LinearFilter 3D STBN compiles to textureSampleLevel()' );

		// 3. Analytical Jimenez IGN (with and without frameIndexNode)
		const wgslIGNStatic = generateCode(
			() => vec4( interleavedGradientNoise( screenCoordinate.xy ), 0.0, 0.0, 1.0 ),
			'wgsl',
			mockRenderer
		);
		assertNoUnguardedPow( wgslIGNStatic, 'interleavedGradientNoise static' );
		assert.ok( ! wgslIGNStatic.includes( 'pow(' ), 'interleavedGradientNoise emits zero pow() calls' );
		assert.ok( wgslIGNStatic.includes( '52.9829189' ), 'IGN emits exact Jimenez constant 52.9829189' );
		assert.ok( wgslIGNStatic.includes( '0.06711056' ) && wgslIGNStatic.includes( '0.00583715' ) );

		const wgslIGNTemporal = generateCode(
			() => vec4( interleavedGradientNoise( screenCoordinate.xy, frameUniform ), 0.0, 0.0, 1.0 ),
			'wgsl',
			mockRenderer
		);
		assertNoUnguardedPow( wgslIGNTemporal, 'interleavedGradientNoise temporal' );
		assert.ok( ! wgslIGNTemporal.includes( 'pow(' ) );
		assert.ok( wgslIGNTemporal.includes( '5.588238' ), 'Temporal IGN emits golden frame offset 5.588238' );

		// 4. Full WGSLNodeBuilder.build() for sampleSTBN
		const geom = new PlaneGeometry( 2, 2 );
		const mat = new MeshBasicNodeMaterial();
		mat.colorNode = sampleSTBN( screenUV, uniform( 3.0 ), { resolution: new Vector2( 1280, 720 ) } );
		const mesh = new Mesh( geom, mat );
		const builder = new WGSLNodeBuilder( mesh, mockRenderer );
		builder.scene = new Scene();
		builder.camera = new PerspectiveCamera();
		builder.build();

		assert.ok( builder.vertexShader.length > 80 && ! builder.vertexShader.includes( 'undefined' ) );
		assert.ok( builder.fragmentShader.length > 120 );
		assertNoUnguardedPow( builder.fragmentShader, 'sampleSTBN full WGSLNodeBuilder.build()' );
		assert.ok( ! builder.fragmentShader.includes( 'pow(' ) );

		geom.dispose();
		mat.dispose();
		customLinearSTBN.dispose();

	} );

} );

describe( 'ScreenSpaceContactShadowsNode (UE5 Screen-Space Contact Shadows)', () => {

	it( 'supports 3-arg and 4-arg constructors, clamps steps to [4, 32], and syncs cameras, lights, and frames live', () => {

		const colorTex = createLinearDataTexture2D();
		const depthTex = createLinearDataTexture2D();
		const colorNode = texture( colorTex );
		const depthNode = texture( depthTex );

		// 1. Default 2-arg construction via contactShadows proxy
		const defNode = contactShadows( colorNode, depthNode );
		assert.ok( defNode instanceof ScreenSpaceContactShadowsNode );
		assert.strictEqual( defNode.isScreenSpaceContactShadowsNode, true );
		assert.strictEqual( ScreenSpaceContactShadowsNode.type, 'ScreenSpaceContactShadowsNode' );
		assert.strictEqual( defNode.steps, 16 );
		assert.strictEqual( defNode.useSTBN, true );
		assert.ok( defNode.stbnTexture instanceof Data3DTexture );
		assertClose( defNode.lightDirection.value.length(), 1.0, 1e-6 );
		assertClose( defNode.maxDistance.value, 0.35 );
		assertClose( defNode.thickness.value, 0.06 );
		assertClose( defNode.bias.value, 0.008 );
		assertClose( defNode.intensity.value, 0.78 );
		assertClose( defNode.fadeDistance.value, 18.0 );
		assertClose( defNode.softness.value, 0.35 );
		assertClose( defNode.shadowColor.value.x, 0.04 );
		assertClose( defNode.shadowColor.value.y, 0.05 );
		assertClose( defNode.shadowColor.value.z, 0.08 );
		assertClose( defNode.frameIndex.value, 0.0 );

		// 2. 3-arg signature: ( colorNode, depthNode, options )
		const threeArg = contactShadows( colorNode, depthNode, {
			steps: 24,
			maxDistance: 0.5,
			thickness: 0.09,
			bias: 0.012,
			intensity: 0.9,
			fadeDistance: 25.0,
			softness: 0.5,
			shadowColor: [ 0.02, 0.03, 0.05 ],
			frameIndex: 5,
			useSTBN: false
		} );
		assert.strictEqual( threeArg.camera, null );
		assert.strictEqual( threeArg.steps, 24 );
		assert.strictEqual( threeArg.useSTBN, false );
		assert.strictEqual( threeArg.stbnTexture, null );
		assertClose( threeArg.maxDistance.value, 0.5 );
		assertClose( threeArg.thickness.value, 0.09 );
		assertClose( threeArg.bias.value, 0.012 );
		assertClose( threeArg.intensity.value, 0.9 );
		assertClose( threeArg.fadeDistance.value, 25.0 );
		assertClose( threeArg.softness.value, 0.5 );
		assertClose( threeArg.shadowColor.value.z, 0.05 );
		assertClose( threeArg.frameIndex.value, 5.0 );

		// Compile-time steps clamping to [4, 32]
		assert.strictEqual( contactShadows( colorNode, depthNode, { steps: 1 } ).steps, 4 );
		assert.strictEqual( contactShadows( colorNode, depthNode, { steps: 128 } ).steps, 32 );

		// 3. 4-arg signature with CineCamera + live syncCamera()
		const cineCam = new CineCamera( { focalLength: 50, near: 0.25, far: 300, aspect: 16 / 9 } );
		cineCam.position.set( 2.0, 1.5, 6.0 );
		cineCam.lookAt( 0.0, 0.5, 0.0 );

		const fourArg = contactShadows( colorNode, depthNode, cineCam, { steps: 16, intensity: 0.82 } );
		assert.strictEqual( fourArg.camera, cineCam );
		assertClose( fourArg.cameraNear.value, 0.25 );
		assertClose( fourArg.cameraFar.value, 300.0 );
		assertClose( fourArg.intensity.value, 0.82 );
		assertClose( fourArg.projectionMatrix.value.elements[ 0 ], cineCam.projectionMatrix.elements[ 0 ], 1e-6 );
		assertClose( fourArg.inverseProjectionMatrix.value.elements[ 0 ], cineCam.projectionMatrixInverse.elements[ 0 ], 1e-6 );
		assertClose( fourArg.viewMatrix.value.elements[ 14 ], cineCam.matrixWorldInverse.elements[ 14 ], 1e-6 );

		// Sync from a mutated PerspectiveCamera
		const perspCam = new PerspectiveCamera( 35, 2.39, 0.5, 500 );
		perspCam.position.set( - 4.0, 3.0, 8.0 );
		perspCam.lookAt( 0.0, 0.0, 0.0 );
		assert.strictEqual( fourArg.syncCamera( perspCam ), fourArg );
		assertClose( fourArg.cameraNear.value, 0.5 );
		assertClose( fourArg.cameraFar.value, 500.0 );
		assertClose( fourArg.projectionMatrix.value.elements[ 5 ], perspCam.projectionMatrix.elements[ 5 ], 1e-6 );
		assertClose( fourArg.viewMatrix.value.elements[ 12 ], perspCam.matrixWorldInverse.elements[ 12 ], 1e-6 );
		assert.strictEqual( fourArg.syncCamera( null ), fourArg );

		// 4. syncLight() across DirectionalLight, SpotLight, AreaLightShadowRig, and Vector3
		const dirLight = new DirectionalLight( 0xffffff, 3.0 );
		dirLight.position.set( 3.0, 4.0, 0.0 );
		dirLight.target.position.set( 0.0, 0.0, 0.0 );
		assert.strictEqual( fourArg.syncLight( dirLight ), fourArg );
		assertClose( fourArg.lightDirection.value.x, 0.6, 1e-5 );
		assertClose( fourArg.lightDirection.value.y, 0.8, 1e-5 );
		assertClose( fourArg.lightDirection.value.z, 0.0, 1e-5 );

		const spotLight = new SpotLight( 0xffffff, 5.0 );
		spotLight.position.set( 0.0, 6.0, 8.0 );
		spotLight.target.position.set( 0.0, 0.0, 0.0 );
		fourArg.syncLight( spotLight );
		assertClose( fourArg.lightDirection.value.x, 0.0, 1e-5 );
		assertClose( fourArg.lightDirection.value.y, 0.6, 1e-5 );
		assertClose( fourArg.lightDirection.value.z, 0.8, 1e-5 );

		const areaRig = new AreaLightShadowRig( { width: 2, height: 2, targetDistance: 5 } );
		areaRig.position.set( - 4.0, 3.0, 0.0 );
		areaRig.lookAt( 0.0, 0.0, 0.0 );
		fourArg.syncLight( areaRig );
		assertClose( fourArg.lightDirection.value.x, - 0.8, 1e-5 );
		assertClose( fourArg.lightDirection.value.y, 0.6, 1e-5 );
		assertClose( fourArg.lightDirection.value.z, 0.0, 1e-5 );

		fourArg.syncLight( new Vector3( - 3.0, 0.0, 4.0 ) );
		assertClose( fourArg.lightDirection.value.x, - 0.6, 1e-5 );
		assertClose( fourArg.lightDirection.value.y, 0.0, 1e-5 );
		assertClose( fourArg.lightDirection.value.z, 0.8, 1e-5 );

		assert.strictEqual( fourArg.syncLight( null ), fourArg );

		// 5. setFrame() live uniform update
		assert.strictEqual( fourArg.setFrame( 12 ), fourArg );
		assertClose( fourArg.frameIndex.value, 12.0 );
		fourArg.setFrame( 0 );
		assertClose( fourArg.frameIndex.value, 0.0 );

		colorTex.dispose();
		depthTex.dispose();

	} );

	it( 'compiles cleanly to valid WGSL with textureSampleLevel(, loop marching, live uniforms, STBN & IGN modes, and zero pow() hazards', () => {

		const mockRenderer = createWGSLRenderer();
		const reversedRenderer = createWGSLRenderer( { reversedDepthBuffer: true } );
		const colorTex = createLinearDataTexture2D();
		const linearDepthTex = createLinearDataTexture2D();
		const hwDepthTex = new DepthTexture( 4, 4 );
		const cam = new PerspectiveCamera( 45, 16 / 9, 0.1, 200 );
		cam.position.set( 0, 1.6, 4.5 );
		cam.lookAt( 0, 1.0, 0 );

		// 1. Default STBN mode with filterable depth texture -> emits textureSampleLevel( + loop + uniforms + zero pow()
		const wgslSTBN = generateCode(
			() => contactShadows( texture( colorTex ), texture( linearDepthTex ), cam, { steps: 16, useSTBN: true } ),
			'wgsl',
			mockRenderer
		);
		assertNoUnguardedPow( wgslSTBN, 'ScreenSpaceContactShadowsNode STBN linear depth' );
		assert.ok( ! wgslSTBN.includes( 'pow(' ), 'ScreenSpaceContactShadowsNode emits zero pow() calls' );
		assert.ok( wgslSTBN.includes( 'textureSampleLevel(' ), 'Depth march emits textureSampleLevel() for non-uniform loop safety' );
		assert.ok( wgslSTBN.includes( 'for (' ), 'Emits raymarch for-loop' );
		assert.ok( wgslSTBN.includes( 'smoothstep(' ), 'Emits smooth slab & edge vignette fade' );
		assert.ok( wgslSTBN.includes( 'var<uniform>' ) || wgslSTBN.includes( 'nodeUniform' ), 'Emits live uniforms' );

		// A fixed limit turned the check for surfaces that face away from the light off in close-ups and at 4K
		const [ , dx, dy ] = /= cross\( (\w+), (\w+) \)/.exec( wgslSTBN );
		assert.ok( wgslSTBN.includes( `dot( ${ dx }, ${ dx } ) * dot( ${ dy }, ${ dy } )` ), 'The limit for a usable normal follows the pixel size' );

		// 2. Hardware DepthTexture (standard WebGPU depth) + STBN
		const wgslHWDepth = generateCode(
			() => contactShadows( texture( colorTex ), texture( hwDepthTex ), cam, { steps: 20, useSTBN: true } ),
			'wgsl',
			mockRenderer
		);
		assertNoUnguardedPow( wgslHWDepth, 'ScreenSpaceContactShadowsNode hardware DepthTexture' );
		assert.ok( ! wgslHWDepth.includes( 'pow(' ) );
		assert.ok( wgslHWDepth.includes( 'for (' ) );
		assert.ok( wgslHWDepth.includes( '20' ), 'Custom step count 20 is compiled into raymarch loop' );

		// 3. Reversed WebGPU depth buffer
		const wgslReversed = generateCode(
			() => contactShadows( texture( colorTex ), texture( hwDepthTex ), cam, { steps: 12, useSTBN: true } ),
			'wgsl',
			reversedRenderer
		);
		assertNoUnguardedPow( wgslReversed, 'ScreenSpaceContactShadowsNode reversed depth' );
		assert.ok( ! wgslReversed.includes( 'pow(' ) );
		assert.ok( wgslReversed.includes( 'for (' ) );

		// 4. Analytical IGN fallback (useSTBN: false)
		const wgslIGN = generateCode(
			() => contactShadows( texture( colorTex ), texture( linearDepthTex ), cam, { steps: 12, useSTBN: false } ),
			'wgsl',
			mockRenderer
		);
		assertNoUnguardedPow( wgslIGN, 'ScreenSpaceContactShadowsNode IGN fallback' );
		assert.ok( ! wgslIGN.includes( 'pow(' ) );
		assert.ok( wgslIGN.includes( 'textureSampleLevel(' ) );
		assert.ok( wgslIGN.includes( '52.9829189' ), 'IGN fallback compiles analytical Jimenez noise' );
		assert.ok( wgslIGN.includes( 'for (' ) );

		// 5. vec3 input & scalar depth / null depth pass-through safety
		const wgslVec3 = generateCode(
			() => contactShadows( vec3( 0.7, 0.6, 0.5 ), float( 0.4 ), cam, { steps: 8, useSTBN: false } ),
			'wgsl',
			mockRenderer
		);
		assertNoUnguardedPow( wgslVec3, 'ScreenSpaceContactShadowsNode vec3 + scalar depth' );
		assert.ok( ! wgslVec3.includes( 'pow(' ) );

		const wgslNullDepth = generateCode(
			() => contactShadows( vec4( 0.5, 0.4, 0.3, 1.0 ), null ),
			'wgsl',
			mockRenderer
		);
		assertNoUnguardedPow( wgslNullDepth, 'ScreenSpaceContactShadowsNode null depth passthrough' );

		// 6. Full WGSLNodeBuilder.build() (vertex + fragment shaders)
		const geom = new PlaneGeometry( 2, 2 );
		const mat = new MeshBasicNodeMaterial();
		mat.colorNode = contactShadows( texture( colorTex ), texture( linearDepthTex ), cam, {
			steps: 16,
			useSTBN: true,
			intensity: 0.85,
			maxDistance: 0.4
		} );
		const mesh = new Mesh( geom, mat );
		const builder = new WGSLNodeBuilder( mesh, mockRenderer );
		builder.scene = new Scene();
		builder.camera = cam;
		builder.build();

		assert.ok( builder.vertexShader.length > 80 && ! builder.vertexShader.includes( 'undefined' ) );
		assert.ok( builder.fragmentShader.length > 300 );
		assert.ok( builder.fragmentShader.includes( 'textureSampleLevel(' ), 'Full WGSL build contains textureSampleLevel(' );
		assert.ok( builder.fragmentShader.includes( 'for (' ), 'Full WGSL build contains raymarch loop' );
		assert.ok( ! builder.fragmentShader.includes( 'pow(' ), 'Full WGSL build contains zero pow() calls' );
		assertNoUnguardedPow( builder.fragmentShader, 'ScreenSpaceContactShadowsNode full WGSLNodeBuilder.build()' );

		geom.dispose();
		mat.dispose();
		colorTex.dispose();
		linearDepthTex.dispose();
		hwDepthTex.dispose();

	} );

} );
