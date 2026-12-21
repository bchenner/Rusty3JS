import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	BufferAttribute,
	ClampToEdgeWrapping,
	Color,
	DataTexture,
	DirectionalLight,
	LightsNode,
	LinearFilter,
	LinearMipmapLinearFilter,
	Mesh,
	MeshPhysicalNodeMaterial,
	MeshStandardNodeMaterial,
	NoToneMapping,
	PerspectiveCamera,
	PlaneGeometry,
	RGBAFormat,
	RepeatWrapping,
	SRGBColorSpace,
	Scene,
	SphereGeometry,
	Texture,
	UnsignedByteType,
	Vector2,
	WGSLNodeBuilder,
	WebGPUCoordinateSystem
} from 'three/webgpu';
import {
	context,
	normalMap,
	uv,
	vec4
} from 'three/tsl';

import {
	HEX_TILING_PRESETS,
	evaluateHexLatticeCPU,
	hexTileTextureNode,
	hexTileNormalNode,
	parallaxOcclusionUVNode,
	applyHexTilingToNodeMaterial
} from '../../examples/jsm/tsl/materials/HexTilingNode.js';

const EXPECTED_PRESETS = [
	'ARCHITECTURAL_STONE',
	'ORGANIC_TERRAIN',
	'WOOD_PLANKS_SUBTLE',
	'INDUSTRIAL_METAL',
	'FINE_PLASTER'
];

const EXPECTED_PRESET_FIELDS = [
	'scale',
	'rotStrength',
	'contrastBoost',
	'blendSharpness',
	'macroBreakupStrength',
	'macroScale',
	'pomScale',
	'pomSteps'
];

function createWGSLRenderer( enableLighting = true ) {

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
		lighting: { enabled: enableLighting },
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

function assertClose( actual, expected, eps = 1e-6, message = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, eps=${ eps }`
	);

}

/**
 * Verifies that generated WGSL code is non-empty, free of `undefined`/`NaN`,
 * and contains zero unguarded `pow( x, y )` NaN hazards.
 *
 * @param {string} wgsl - Generated WGSL source code.
 * @param {string} label - Diagnostic label.
 * @param {Object} [options={}] - Validation options.
 * @param {boolean} [options.forbidAnyPow=false] - Reject any `pow(` occurrence outright.
 */
function assertNoUnguardedPow( wgsl, label, options = {} ) {

	assert.ok( typeof wgsl === 'string' && wgsl.length > 0, `${ label } must produce non-empty WGSL` );
	assert.ok( ! wgsl.includes( 'undefined' ), `${ label } WGSL must not contain undefined` );
	assert.ok( ! wgsl.includes( 'NaN' ), `${ label } WGSL must not contain NaN` );

	const regex = /\bpow\s*\(/g;
	let match;

	while ( ( match = regex.exec( wgsl ) ) !== null ) {

		if ( options.forbidAnyPow ) {

			assert.fail( `${ label } must not emit pow() in WGSL (found at index ${ match.index })` );

		}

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

/**
 * Creates a filterable mipmapped test `Texture` for WGSL compilation tests.
 *
 * @param {string} name - Diagnostic texture name.
 * @param {boolean} [mipmapped=true] - Whether texture uses linear mipmaps.
 * @return {Texture} Configured test texture.
 */
function createTestTexture( name, mipmapped = true ) {

	const data = new Uint8Array( 4 * 4 * 4 );

	for ( let i = 0; i < data.length; i += 4 ) {

		data[ i ] = 128;
		data[ i + 1 ] = 128;
		data[ i + 2 ] = 255;
		data[ i + 3 ] = 255;

	}

	const tex = new DataTexture( data, 4, 4, RGBAFormat, UnsignedByteType );
	tex.name = name;
	tex.wrapS = RepeatWrapping;
	tex.wrapT = RepeatWrapping;
	tex.magFilter = LinearFilter;
	tex.minFilter = mipmapped ? LinearMipmapLinearFilter : LinearFilter;
	tex.generateMipmaps = mipmapped;
	return tex;

}

/**
 * Compiles a standalone TSL fragment node expression to WGSL.
 *
 * @param {Function} createNode - Factory returning a TSL `Node`.
 * @param {('vertex'|'fragment')} [stage='fragment'] - Target shader stage.
 * @return {string} Generated WGSL code snippet.
 */
function compileNodeToWGSL( createNode, stage = 'fragment' ) {

	const geometry = new PlaneGeometry( 4, 4, 4, 4 );
	const renderer = createWGSLRenderer( false );
	const builder = new WGSLNodeBuilder( { geometry }, renderer );
	builder.setShaderStage( stage );

	const flow = builder.flowStagesNode( createNode() );
	const globalVars = builder.getVars( stage, true );

	const code = [
		globalVars,
		builder.getCodes( stage ),
		flow.vars,
		flow.code,
		flow.result
	].filter( Boolean ).join( '\n' );

	geometry.dispose();

	return code;

}

/**
 * Compiles a full lit WebGPU NodeMaterial (both vertex and fragment stages) with
 * `WGSLNodeBuilder` on a 3D mesh with active camera and directional light.
 *
 * @param {NodeMaterial} material - Node material to compile.
 * @param {BufferGeometry} [geometry=null] - Optional custom geometry.
 * @return {{vertexShader: string, fragmentShader: string, builder: WGSLNodeBuilder}} Compiled shaders & builder.
 */
function compileMaterialToWGSL( material, geometry = null ) {

	const ownGeo = geometry === null;
	const geo = ownGeo ? new SphereGeometry( 2.0, 24, 16 ) : geometry;

	const mesh = new Mesh( geo, material );
	mesh.position.set( 1.0, 0.5, - 2.0 );
	mesh.updateMatrixWorld( true );

	const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 200 );
	camera.position.set( 0, 3, 8 );
	camera.lookAt( 0, 0, 0 );
	camera.updateMatrixWorld( true );

	const scene = new Scene();
	scene.add( mesh );

	const sun = new DirectionalLight( 0xfff4e0, 2.0 );
	sun.position.set( 6, 12, 8 );
	scene.add( sun );

	const renderer = createWGSLRenderer( true );
	const builder = new WGSLNodeBuilder( mesh, renderer );
	builder.camera = camera;
	builder.scene = scene;
	builder.material = material;
	builder.lightsNode = new LightsNode().setLights( [ sun ] );
	builder.build();

	if ( ownGeo ) geo.dispose();

	return {
		vertexShader: builder.vertexShader,
		fragmentShader: builder.fragmentShader,
		builder
	};

}

/**
 * Deterministic PRNG (Mulberry32) for reproducible 500-point lattice verification.
 *
 * @param {number} seed - Integer seed.
 * @return {Function} Generator yielding floats in `[0, 1)`.
 */
function createSeededRandom( seed ) {

	let a = seed >>> 0;

	return () => {

		a |= 0;
		a = ( a + 0x6D2B79F5 ) | 0;
		let t = Math.imul( a ^ ( a >>> 15 ), 1 | a );
		t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t;
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

}

describe( 'Rusty3JS HexTilingNode (Heitz-Neyret & Mikkelsen Hex-Tiling + POM)', () => {

	it( 'exports deeply frozen HEX_TILING_PRESETS with all 5 artist-calibrated presets and valid bounds', () => {

		assert.strictEqual( Object.isFrozen( HEX_TILING_PRESETS ), true );
		assert.deepStrictEqual( Object.keys( HEX_TILING_PRESETS ), EXPECTED_PRESETS );

		for ( const key of EXPECTED_PRESETS ) {

			const preset = HEX_TILING_PRESETS[ key ];
			assert.ok( preset, `Missing hex-tiling preset ${ key }` );
			assert.strictEqual( preset.name, key );
			assert.strictEqual( Object.isFrozen( preset ), true );

			for ( const field of EXPECTED_PRESET_FIELDS ) {

				assert.strictEqual( typeof preset[ field ], 'number', `${ key }.${ field } must be numeric` );
				assert.ok( Number.isFinite( preset[ field ] ), `${ key }.${ field } must be finite` );

			}

			assert.ok( preset.scale > 0, `${ key }.scale must be positive` );
			assert.ok( preset.rotStrength >= 0 && preset.rotStrength <= 1, `${ key }.rotStrength in [0, 1]` );
			assert.ok( preset.contrastBoost >= 0 && preset.contrastBoost <= 1, `${ key }.contrastBoost in [0, 1]` );
			assert.ok( preset.blendSharpness >= 1 && preset.blendSharpness <= 12, `${ key }.blendSharpness in [1, 12]` );
			assert.ok( preset.macroBreakupStrength >= 0 && preset.macroBreakupStrength <= 1, `${ key }.macroBreakupStrength in [0, 1]` );
			assert.ok( preset.macroScale > 0, `${ key }.macroScale must be positive` );
			assert.ok( preset.pomScale >= 0 && preset.pomScale <= 0.2, `${ key }.pomScale in sane range` );
			assert.ok( Number.isInteger( preset.pomSteps ) && preset.pomSteps >= 2 && preset.pomSteps <= 32, `${ key }.pomSteps integer in [2, 32]` );

		}

		// Domain differentiation sanity checks
		assert.ok( HEX_TILING_PRESETS.ORGANIC_TERRAIN.rotStrength > HEX_TILING_PRESETS.WOOD_PLANKS_SUBTLE.rotStrength );
		assert.ok( HEX_TILING_PRESETS.ARCHITECTURAL_STONE.pomScale > HEX_TILING_PRESETS.FINE_PLASTER.pomScale );
		assert.ok( HEX_TILING_PRESETS.WOOD_PLANKS_SUBTLE.rotStrength <= 0.1 );

	} );

	it( 'evaluateHexLatticeCPU satisfies all barycentric, rotation, and variance invariants across 500 random (u, v) points', () => {

		const rand = createSeededRandom( 20261221 );
		const maxInvNorm = Math.sqrt( 3.0 ) + 1e-6;
		const sharpnessValues = [ 1.0, 2.0, 4.0, 8.0 ];
		const rotStrengthValues = [ 0.0, 0.25, 0.7, 1.0 ];

		for ( let i = 0; i < 500; i ++ ) {

			const u = ( rand() - 0.5 ) * 200.0;
			const v = ( rand() - 0.5 ) * 200.0;
			const scale = 0.5 + rand() * 5.0;
			const blendSharpness = sharpnessValues[ i % sharpnessValues.length ];
			const rotStrength = rotStrengthValues[ ( i >> 2 ) % rotStrengthValues.length ];

			const res = evaluateHexLatticeCPU( u, v, { scale, rotStrength, blendSharpness } );

			// Exact structure
			assert.strictEqual( res.v1.length, 2 );
			assert.strictEqual( res.v2.length, 2 );
			assert.strictEqual( res.v3.length, 2 );
			assert.strictEqual( res.uv1.length, 2 );
			assert.strictEqual( res.uv2.length, 2 );
			assert.strictEqual( res.uv3.length, 2 );

			// Integer lattice vertices
			assert.ok( Number.isInteger( res.v1[ 0 ] ) && Number.isInteger( res.v1[ 1 ] ) );
			assert.ok( Number.isInteger( res.v2[ 0 ] ) && Number.isInteger( res.v2[ 1 ] ) );
			assert.ok( Number.isInteger( res.v3[ 0 ] ) && Number.isInteger( res.v3[ 1 ] ) );

			// Barycentric weight bounds and strict partition of unity
			assert.ok( res.w1 >= 0 && res.w1 <= 1, `w1 out of [0,1]: ${ res.w1 }` );
			assert.ok( res.w2 >= 0 && res.w2 <= 1, `w2 out of [0,1]: ${ res.w2 }` );
			assert.ok( res.w3 >= 0 && res.w3 <= 1, `w3 out of [0,1]: ${ res.w3 }` );
			assertClose( res.w1 + res.w2 + res.w3, 1.0, 1e-6, `Weight sum at sample ${ i }` );

			// Histogram-preserving variance renormalization bounds: 1 <= invNorm <= sqrt(3)
			const expectedInvNorm = 1.0 / Math.sqrt( res.w1 * res.w1 + res.w2 * res.w2 + res.w3 * res.w3 );
			assertClose( res.invNorm, expectedInvNorm, 1e-9, `invNorm formula at sample ${ i }` );
			assert.ok( res.invNorm >= 1.0 - 1e-6 && res.invNorm <= maxInvNorm, `invNorm out of [1, sqrt(3)]: ${ res.invNorm }` );

			// Rotation angle bounds bounded strictly by PI * rotStrength
			const maxAngle = Math.PI * rotStrength + 1e-9;
			assert.ok( Math.abs( res.rot1 ) <= maxAngle, `rot1 exceeds bound: ${ res.rot1 }` );
			assert.ok( Math.abs( res.rot2 ) <= maxAngle, `rot2 exceeds bound: ${ res.rot2 }` );
			assert.ok( Math.abs( res.rot3 ) <= maxAngle, `rot3 exceeds bound: ${ res.rot3 }` );

			if ( rotStrength === 0.0 ) {

				assertClose( res.rot1, 0.0, 1e-12 );
				assertClose( res.rot2, 0.0, 1e-12 );
				assertClose( res.rot3, 0.0, 1e-12 );

			}

		}

	} );

	it( 'evaluateHexLatticeCPU is deterministic and produces non-periodic cell hashes across integer tile shifts (u + k, v + m)', () => {

		const baseU = 0.37;
		const baseV = 0.61;
		const baseA = evaluateHexLatticeCPU( baseU, baseV, { scale: 1.0, rotStrength: 1.0, blendSharpness: 4.0 } );
		const baseB = evaluateHexLatticeCPU( baseU, baseV, { scale: 1.0, rotStrength: 1.0, blendSharpness: 4.0 } );

		assert.deepStrictEqual( baseA, baseB, 'Identical coordinates must produce bit-identical results' );

		const signatures = new Set();
		const rotSet = new Set();

		for ( let k = - 3; k <= 3; k ++ ) {

			for ( let m = - 3; m <= 3; m ++ ) {

				const shifted = evaluateHexLatticeCPU( baseU + k, baseV + m, {
					scale: 1.0,
					rotStrength: 1.0,
					blendSharpness: 4.0
				} );

				const sig = `${ shifted.v1[ 0 ] },${ shifted.v1[ 1 ] }|${ shifted.rot1.toFixed( 6 ) }|${ shifted.uv1[ 0 ].toFixed( 6 ) },${ shifted.uv1[ 1 ].toFixed( 6 ) }`;
				signatures.add( sig );
				rotSet.add( shifted.rot1.toFixed( 5 ) );

				if ( k !== 0 || m !== 0 ) {

					const sameRot = Math.abs( shifted.rot1 - baseA.rot1 ) < 1e-6 &&
						Math.abs( shifted.rot2 - baseA.rot2 ) < 1e-6 &&
						Math.abs( shifted.rot3 - baseA.rot3 ) < 1e-6;
					assert.strictEqual( sameRot, false, `Tile shift (${ k }, ${ m }) must not repeat identical cell rotations` );

				}

			}

		}

		assert.strictEqual( signatures.size, 49, 'All 49 integer tile shifts must produce unique stochastic cell hashes' );
		assert.ok( rotSet.size >= 40, 'Cell rotations across 49 tile shifts must be widely decorrelated' );

	} );

	it( 'evaluateHexLatticeCPU preserves exact vertex, triangle-centroid, and shared-edge continuity', () => {

		// 1. Exact lattice vertex (0, 0): w1 = 1, w2 = w3 = 0, invNorm = 1
		const atOrigin = evaluateHexLatticeCPU( 0.0, 0.0, { scale: 1.0, blendSharpness: 4.0 } );
		assertClose( atOrigin.w1, 1.0, 1e-6 );
		assertClose( atOrigin.w2, 0.0, 1e-6 );
		assertClose( atOrigin.w3, 0.0, 1e-6 );
		assertClose( atOrigin.invNorm, 1.0, 1e-6 );

		// 2. Exact lower equilateral triangle centroid: (u, v) = (1/2, sqrt(3)/6) -> skewed (1/3, 1/3)
		const atCentroid = evaluateHexLatticeCPU( 0.5, Math.sqrt( 3.0 ) / 6.0, { scale: 1.0, blendSharpness: 4.0 } );
		assertClose( atCentroid.w1, 1.0 / 3.0, 1e-6 );
		assertClose( atCentroid.w2, 1.0 / 3.0, 1e-6 );
		assertClose( atCentroid.w3, 1.0 / 3.0, 1e-6 );
		assertClose( atCentroid.invNorm, Math.sqrt( 3.0 ), 1e-6 );

		// 3. Continuity across shared diagonal fx + fy = 1 (skewed point (0.4, 0.6) +/- eps)
		const eps = 1e-5;
		const sxLower = 0.4 - eps;
		const syLower = 0.6 - eps;
		const uLower = sxLower + 0.5 * syLower;
		const vLower = ( Math.sqrt( 3.0 ) / 2.0 ) * syLower;

		const sxUpper = 0.4 + eps;
		const syUpper = 0.6 + eps;
		const uUpper = sxUpper + 0.5 * syUpper;
		const vUpper = ( Math.sqrt( 3.0 ) / 2.0 ) * syUpper;

		const resLower = evaluateHexLatticeCPU( uLower, vLower, { scale: 1.0, blendSharpness: 4.0 } );
		const resUpper = evaluateHexLatticeCPU( uUpper, vUpper, { scale: 1.0, blendSharpness: 4.0 } );

		// Disappearing opposite vertices (0,0) and (1,1) both vanish to ~0 at the shared edge
		assert.ok( resLower.w1 < 1e-5, `Lower triangle opposite vertex weight must vanish at edge: ${ resLower.w1 }` );
		assert.ok( resUpper.w1 < 1e-5, `Upper triangle opposite vertex weight must vanish at edge: ${ resUpper.w1 }` );
		// Remaining two shared vertices (1,0) and (0,1) match continuously across the diagonal
		assertClose( resLower.w2, resUpper.w2, 1e-3, 'Shared vertex v2 weight must be continuous across diagonal' );
		assertClose( resLower.w3, resUpper.w3, 1e-3, 'Shared vertex v3 weight must be continuous across diagonal' );

	} );

	it( 'compiles hexTileTextureNode to valid WGSL with textureSampleGrad, zero pow() hazards, and live uniforms', () => {

		const albedoTex = createTestTexture( 'StoneAlbedo', true );
		const hexNode = hexTileTextureNode( albedoTex, uv(), {
			preset: 'ARCHITECTURAL_STONE',
			scale: 3.5,
			contrastBoost: 0.88
		} );

		assert.strictEqual( hexNode.isNode, true );
		assertClose( hexNode.uniforms.scale.value, 3.5 );
		assertClose( hexNode.uniforms.rotStrength.value, HEX_TILING_PRESETS.ARCHITECTURAL_STONE.rotStrength );
		assertClose( hexNode.uniforms.contrastBoost.value, 0.88 );

		// Verify live uniform mutations
		hexNode.uniforms.scale.value = 5.0;
		hexNode.uniforms.rotStrength.value = 0.75;
		hexNode.uniforms.contrastBoost.value = 0.92;
		assertClose( hexNode.uniforms.scale.value, 5.0 );
		assertClose( hexNode.uniforms.rotStrength.value, 0.75 );
		assertClose( hexNode.uniforms.contrastBoost.value, 0.92 );

		const standaloneWgsl = compileNodeToWGSL( () => hexNode, 'fragment' );
		assertNoUnguardedPow( standaloneWgsl, 'hexTileTextureNode(standalone)', { forbidAnyPow: true } );
		assert.ok( standaloneWgsl.includes( 'textureSampleGrad(' ), 'hexTileTextureNode must use explicit textureSampleGrad()' );
		assert.ok( standaloneWgsl.includes( 'dpdx(' ) && standaloneWgsl.includes( 'dpdy(' ), 'hexTileTextureNode computes screen-space UV gradients' );
		assert.ok( standaloneWgsl.includes( '0.1031' ), 'hexTileTextureNode uses deterministic hash-without-sine' );
		assert.ok( standaloneWgsl.includes( 'sqrt(' ), 'hexTileTextureNode computes variance renormalization sqrt()' );

		// Full lit material compile + uniform binding verification
		const mat = new MeshStandardNodeMaterial();
		const matHex = hexTileTextureNode( albedoTex, uv(), { scale: 2.0, mean: new Color( 0.4, 0.38, 0.35 ) } );
		mat.colorNode = matHex;
		const { vertexShader, fragmentShader, builder } = compileMaterialToWGSL( mat );
		assertNoUnguardedPow( vertexShader, 'hexTileTextureNode.vertex', { forbidAnyPow: true } );
		assertNoUnguardedPow( fragmentShader, 'hexTileTextureNode.fragment' );
		assert.ok( fragmentShader.includes( 'textureSampleGrad(' ) );
		assert.ok( builder.uniforms.fragment.some( ( entry ) => entry.node === matHex.uniforms.scale ) );
		assert.ok( builder.uniforms.fragment.some( ( entry ) => entry.node === matHex.uniforms.rotStrength ) );
		assert.ok( builder.uniforms.fragment.some( ( entry ) => entry.node === matHex.uniforms.contrastBoost ) );
		assert.ok( builder.uniforms.fragment.some( ( entry ) => entry.node === matHex.uniforms.blendSharpness ) );

		// Non-mipmapped DataTexture + 2-arg options overload
		const linearDataTex = createTestTexture( 'LinearData', false );
		const twoArgNode = hexTileTextureNode( linearDataTex, { scale: 4.0, rotStrength: 0.5 } );
		assertClose( twoArgNode.uniforms.scale.value, 4.0 );
		const twoArgWgsl = compileNodeToWGSL( () => twoArgNode, 'fragment' );
		assertNoUnguardedPow( twoArgWgsl, 'hexTileTextureNode(2arg)', { forbidAnyPow: true } );

		mat.dispose();
		albedoTex.dispose();
		linearDataTex.dispose();

	} );

	it( 'compiles hexTileNormalNode with tangent counter-rotation across tangent, encoded, and view spaces with zero pow()', () => {

		const normalTex = createTestTexture( 'StoneNormal', true );

		// 1. Standalone tangent-space unit normal
		const nTangent = hexTileNormalNode( normalTex, uv(), {
			scale: 2.5,
			rotStrength: 1.0,
			contrastBoost: 0.85,
			normalScale: new Vector2( 1.2, 1.2 )
		} );
		assert.strictEqual( nTangent.isNode, true );
		const tangentWgsl = compileNodeToWGSL( () => nTangent, 'fragment' );
		assertNoUnguardedPow( tangentWgsl, 'hexTileNormalNode(tangent)', { forbidAnyPow: true } );
		assert.ok( tangentWgsl.includes( 'textureSampleGrad(' ), 'hexTileNormalNode uses textureSampleGrad()' );
		assert.ok( tangentWgsl.includes( 'cos(' ) && tangentWgsl.includes( 'sin(' ), 'hexTileNormalNode emits cell rotation & normal counter-rotation trig' );
		assert.ok( tangentWgsl.includes( 'sqrt(' ), 'hexTileNormalNode re-normalizes & preserves variance cleanly' );

		// 2. Encoded [0, 1] space fed into normalMap() on lit material
		const matEncoded = new MeshStandardNodeMaterial();
		const nEncoded = hexTileNormalNode( normalTex, uv(), {
			scale: 2.0,
			rotStrength: 0.8,
			space: 'encoded'
		} );
		matEncoded.normalNode = normalMap( nEncoded );
		const encodedBuild = compileMaterialToWGSL( matEncoded );
		assertNoUnguardedPow( encodedBuild.vertexShader, 'hexTileNormalNode(encoded).vertex', { forbidAnyPow: true } );
		assertNoUnguardedPow( encodedBuild.fragmentShader, 'hexTileNormalNode(encoded).fragment' );
		assert.ok( encodedBuild.fragmentShader.includes( 'textureSampleGrad(' ) );
		assert.ok( encodedBuild.builder.uniforms.fragment.some( ( entry ) => entry.node === nEncoded.uniforms.rotStrength ) );

		// 3. View-space normal output directly assigned to material.normalNode + 2-arg overload
		const matView = new MeshStandardNodeMaterial();
		const nView = hexTileNormalNode( normalTex, { scale: 3.0, space: 'view' } );
		matView.normalNode = nView;
		const viewBuild = compileMaterialToWGSL( matView );
		assertNoUnguardedPow( viewBuild.vertexShader, 'hexTileNormalNode(view).vertex', { forbidAnyPow: true } );
		assertNoUnguardedPow( viewBuild.fragmentShader, 'hexTileNormalNode(view).fragment' );
		assert.ok( viewBuild.fragmentShader.includes( 'TBNViewMatrix' ) );

		matEncoded.dispose();
		matView.dispose();
		normalTex.dispose();

	} );

	it( 'compiles parallaxOcclusionUVNode to valid WGSL ray-march loop with and without vertex tangents and zero pow()', () => {

		const heightTex = createTestTexture( 'BrickHeight', true );
		const albedoTex = createTestTexture( 'BrickAlbedo', true );

		// 1. Standalone fragment snippet compile
		const pomStandalone = parallaxOcclusionUVNode( heightTex, uv(), { scale: 0.03, steps: 10 } );
		assert.strictEqual( pomStandalone.isNode, true );
		assertClose( pomStandalone.uniforms.scale.value, 0.03 );
		const standaloneWgsl = compileNodeToWGSL( () => pomStandalone, 'fragment' );
		assertNoUnguardedPow( standaloneWgsl, 'parallaxOcclusionUVNode(standalone)', { forbidAnyPow: true } );
		assert.ok( standaloneWgsl.includes( 'for (' ), 'POM must emit ray-march for-loop' );
		assert.ok( standaloneWgsl.includes( 'textureSampleGrad(' ), 'POM must use uniform-safe textureSampleGrad() inside ray-march loop' );

		// 2. Full lit material compile WITHOUT precomputed vertex tangent attribute (uses tangentView/bitangentView/normalView)
		const matNoTan = new MeshStandardNodeMaterial();
		const pomUV = parallaxOcclusionUVNode( heightTex, uv(), { scale: 0.028, steps: 12 } );
		matNoTan.colorNode = hexTileTextureNode( albedoTex, pomUV, { scale: 2.0 } );
		const buildNoTan = compileMaterialToWGSL( matNoTan );
		assertNoUnguardedPow( buildNoTan.vertexShader, 'POM(noTangent).vertex', { forbidAnyPow: true } );
		assertNoUnguardedPow( buildNoTan.fragmentShader, 'POM(noTangent).fragment' );
		assert.ok( buildNoTan.fragmentShader.includes( 'for (' ) );
		assert.ok( buildNoTan.fragmentShader.includes( 'v_positionViewDirection' ) );
		assert.ok( buildNoTan.builder.uniforms.fragment.some( ( entry ) => entry.node === pomUV.uniforms.scale ) );

		// 3. Full lit material compile WITH precomputed vertex tangent attribute AND normalNode
		const geoWithTangents = new PlaneGeometry( 4, 4, 4, 4 );
		const count = geoWithTangents.attributes.position.count;
		const tangents = new Float32Array( count * 4 );

		for ( let i = 0; i < count; i ++ ) {

			tangents[ i * 4 ] = 1.0;
			tangents[ i * 4 + 1 ] = 0.0;
			tangents[ i * 4 + 2 ] = 0.0;
			tangents[ i * 4 + 3 ] = 1.0;

		}

		geoWithTangents.setAttribute( 'tangent', new BufferAttribute( tangents, 4 ) );

		const matWithTan = new MeshStandardNodeMaterial();
		const pomWithTan = parallaxOcclusionUVNode( heightTex, { scale: 0.025, steps: 8, invertHeight: true } );
		matWithTan.colorNode = hexTileTextureNode( albedoTex, pomWithTan );
		matWithTan.normalNode = hexTileNormalNode( heightTex, pomWithTan, { space: 'view' } );
		const buildWithTan = compileMaterialToWGSL( matWithTan, geoWithTangents );
		assertNoUnguardedPow( buildWithTan.vertexShader, 'POM(withTangent).vertex', { forbidAnyPow: true } );
		assertNoUnguardedPow( buildWithTan.fragmentShader, 'POM(withTangent).fragment' );
		assert.ok( buildWithTan.fragmentShader.includes( 'v_tangentView' ) );

		geoWithTangents.dispose();
		matNoTan.dispose();
		matWithTan.dispose();
		heightTex.dispose();
		albedoTex.dispose();

	} );

	it( 'applyHexTilingToNodeMaterial upgrades MeshStandardNodeMaterial & MeshPhysicalNodeMaterial across all 5 presets with full 5-map PBR + POM', () => {

		const expectedLiveUniforms = [
			'scale',
			'rotStrength',
			'contrastBoost',
			'macroBreakup',
			'pomScale',
			'blendSharpness',
			'macroScale'
		];

		for ( let idx = 0; idx < EXPECTED_PRESETS.length; idx ++ ) {

			const key = EXPECTED_PRESETS[ idx ];
			const preset = HEX_TILING_PRESETS[ key ];

			const mapTex = createTestTexture( `${ key }_albedo`, true );
			const normTex = createTestTexture( `${ key }_normal`, true );
			const roughTex = createTestTexture( `${ key }_roughness`, true );
			const aoTex = createTestTexture( `${ key }_ao`, true );
			const heightTex = createTestTexture( `${ key }_height`, true );

			// Intentionally start with ClampToEdgeWrapping to verify autoRepeat upgrade
			mapTex.wrapS = ClampToEdgeWrapping;
			mapTex.wrapT = ClampToEdgeWrapping;

			const mat = ( idx % 2 === 0 )
				? new MeshPhysicalNodeMaterial( { roughness: 0.85, metalness: 0.05 } )
				: new MeshStandardNodeMaterial( { roughness: 0.78, metalness: 0.1 } );

			const upgraded = applyHexTilingToNodeMaterial( mat, {
				map: mapTex,
				normalMap: normTex,
				roughnessMap: roughTex,
				aoMap: aoTex,
				heightMap: heightTex
			}, { preset: key } );

			assert.strictEqual( upgraded, mat, `${ key } must return the upgraded material instance` );
			assert.strictEqual( mapTex.wrapS, RepeatWrapping, `${ key } auto-enables RepeatWrapping on wrapS` );
			assert.strictEqual( mapTex.wrapT, RepeatWrapping, `${ key } auto-enables RepeatWrapping on wrapT` );
			assert.strictEqual( mat.userData.hexTilingPreset, key );
			assert.ok( mat.colorNode && mat.colorNode.isNode );
			assert.ok( mat.normalNode && mat.normalNode.isNode );
			assert.ok( mat.roughnessNode && mat.roughnessNode.isNode );
			assert.ok( mat.aoNode && mat.aoNode.isNode );

			const u = mat.userData.hexTilingUniforms;
			assert.ok( u, `${ key } exposes material.userData.hexTilingUniforms` );
			assert.deepStrictEqual( Object.keys( u ), expectedLiveUniforms );
			assertClose( u.scale.value, preset.scale );
			assertClose( u.rotStrength.value, preset.rotStrength );
			assertClose( u.contrastBoost.value, preset.contrastBoost );
			assertClose( u.macroBreakup.value, preset.macroBreakupStrength );
			assertClose( u.pomScale.value, preset.pomScale );
			assertClose( u.blendSharpness.value, preset.blendSharpness );
			assertClose( u.macroScale.value, preset.macroScale );

			// Live uniform mutation check
			u.scale.value = preset.scale * 1.5;
			u.rotStrength.value = 0.6;
			u.contrastBoost.value = 0.9;
			u.macroBreakup.value = 0.2;
			u.pomScale.value = 0.02;
			assertClose( u.scale.value, preset.scale * 1.5 );
			assertClose( u.rotStrength.value, 0.6 );
			assertClose( u.contrastBoost.value, 0.9 );
			assertClose( u.macroBreakup.value, 0.2 );
			assertClose( u.pomScale.value, 0.02 );

			const { vertexShader, fragmentShader, builder } = compileMaterialToWGSL( mat );
			assert.ok( vertexShader.length > 200, `${ key } vertex WGSL must be substantial` );
			assert.ok( fragmentShader.length > 800, `${ key } fragment WGSL must be substantial` );
			assertNoUnguardedPow( vertexShader, `HexMaterial[${ key }].vertex`, { forbidAnyPow: true } );
			assertNoUnguardedPow( fragmentShader, `HexMaterial[${ key }].fragment` );

			assert.ok( fragmentShader.includes( 'textureSampleGrad(' ), `${ key } emits textureSampleGrad()` );
			assert.ok( fragmentShader.includes( 'for (' ), `${ key } emits POM ray-march loop` );
			assert.ok( fragmentShader.includes( '0.1031' ), `${ key } emits deterministic hash-without-sine` );
			assert.ok( fragmentShader.includes( '0.06' ) && fragmentShader.includes( '0.92' ), `${ key } clamps roughness to [0.06, 0.92]` );

			// Verify all 7 live uniforms are actively bound in the fragment shader
			for ( const uKey of expectedLiveUniforms ) {

				assert.ok(
					builder.uniforms.fragment.some( ( entry ) => entry.node === u[ uKey ] ),
					`HexMaterial[${ key }] binds ${ uKey } uniform in fragment stage`
				);

			}

			// Verify our own color/roughness/ao sub-expressions emit ZERO pow() calls
			const hexNodesWgsl = compileNodeToWGSL(
				() => vec4( mat.colorNode.rgb, mat.roughnessNode.add( mat.aoNode ) ),
				'fragment'
			);
			assertNoUnguardedPow( hexNodesWgsl, `HexMaterial[${ key }].nodes`, { forbidAnyPow: true } );

			mat.dispose();
			mapTex.dispose();
			normTex.dispose();
			roughTex.dispose();
			aoTex.dispose();
			heightTex.dispose();

		}

	} );

	it( 'applyHexTilingToNodeMaterial supports partial maps, material map fallback, and string preset overload', () => {

		const mapTex = createTestTexture( 'FallbackAlbedo', true );
		const normTex = createTestTexture( 'FallbackNormal', true );

		const mat = new MeshStandardNodeMaterial( {
			color: 0xd8c8b0,
			map: mapTex,
			normalMap: normTex,
			roughness: 0.65
		} );

		applyHexTilingToNodeMaterial( mat, {}, '  wood_planks_subtle ', {
			scale: 2.75,
			macroBreakup: 0.14
		} );

		assert.strictEqual( mat.userData.hexTilingPreset, 'WOOD_PLANKS_SUBTLE' );
		assertClose( mat.userData.hexTilingUniforms.scale.value, 2.75 );
		assertClose( mat.userData.hexTilingUniforms.macroBreakup.value, 0.14 );
		assert.ok( mat.colorNode && mat.colorNode.isNode );
		assert.ok( mat.normalNode && mat.normalNode.isNode );
		assert.strictEqual( mat.roughnessNode, null, 'Unprovided roughnessMap leaves roughnessNode untouched' );
		assert.strictEqual( mat.aoNode, null, 'Unprovided aoMap leaves aoNode untouched' );

		const { vertexShader, fragmentShader } = compileMaterialToWGSL( mat );
		assertNoUnguardedPow( vertexShader, 'PartialHex.vertex', { forbidAnyPow: true } );
		assertNoUnguardedPow( fragmentShader, 'PartialHex.fragment' );
		assert.ok( fragmentShader.includes( 'textureSampleGrad(' ) );
		assert.ok( ! fragmentShader.includes( 'for (' ), 'No POM ray-march loop when heightMap is omitted' );

		mat.dispose();
		mapTex.dispose();
		normTex.dispose();

	} );

	it( 'rejects invalid textures, invalid materials, and unknown or empty preset names cleanly', () => {

		const validTex = new Texture();
		const validMat = new MeshStandardNodeMaterial();

		assert.throws( () => hexTileTextureNode( null ), /Expected a valid THREE\.Texture/ );
		assert.throws( () => hexTileTextureNode( {} ), /Expected a valid THREE\.Texture/ );
		assert.throws( () => hexTileNormalNode( undefined ), /Expected a valid THREE\.Texture/ );
		assert.throws( () => parallaxOcclusionUVNode( 42 ), /Expected a valid THREE\.Texture/ );
		assert.throws( () => applyHexTilingToNodeMaterial( null, { map: validTex } ), /Expected a valid Three\.js NodeMaterial/ );
		assert.throws( () => applyHexTilingToNodeMaterial( {}, { map: validTex } ), /Expected a valid Three\.js NodeMaterial/ );
		assert.throws( () => applyHexTilingToNodeMaterial( validMat, { map: validTex }, { preset: 'NO_SUCH_PRESET' } ), /Unknown hex-tiling preset/ );
		assert.throws( () => applyHexTilingToNodeMaterial( validMat, { map: validTex }, { preset: '' } ), /non-empty string/ );
		assert.throws( () => evaluateHexLatticeCPU( 0.5, 0.5, { preset: 'UNKNOWN_LATTICE' } ), /Unknown hex-tiling preset/ );

		validTex.dispose();
		validMat.dispose();

	} );

} );
