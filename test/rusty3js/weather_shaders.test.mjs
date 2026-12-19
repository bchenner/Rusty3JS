import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	Color,
	DirectionalLight,
	LightsNode,
	Mesh,
	MeshPhysicalNodeMaterial,
	MeshStandardMaterial,
	MeshStandardNodeMaterial,
	NoToneMapping,
	PerspectiveCamera,
	PlaneGeometry,
	SRGBColorSpace,
	Scene,
	SphereGeometry,
	WGSLNodeBuilder,
	WebGPUCoordinateSystem
} from 'three/webgpu';
import {
	context,
	float,
	positionWorld,
	sin,
	vec3,
	vec4
} from 'three/tsl';

import {
	RAIN_SURFACE_PRESETS,
	rainRipplesNormalNode,
	createRainPuddleMaterial
} from '../../examples/jsm/tsl/materials/RainPuddleRipplesNode.js';
import {
	ACCUMULATION_PRESETS,
	accumulationMaskNode,
	applyTopAccumulation
} from '../../examples/jsm/tsl/materials/SnowAccumulationNode.js';

const EXPECTED_RAIN_PRESETS = [
	'WET_ASPHALT',
	'RAINY_COBBLESTONE',
	'MONSOON_CONCRETE',
	'NIGHT_NEON_STREET'
];

const EXPECTED_ACCUMULATION_PRESETS = [
	'SNOW',
	'MOSS',
	'DUST',
	'FROST'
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

function assertClose( actual, expected, eps = 1e-5, message = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, eps=${ eps }`
	);

}

/**
 * Extracts the first argument of every `pow( base, exp )` call in a WGSL shader string
 * and asserts that no unguarded `pow( 0, y )` NaN hazard exists.
 *
 * @param {string} wgsl - Generated WGSL source code.
 * @param {string} label - Diagnostic label for assertion messages.
 * @param {Object} [options={}] - Validation flags.
 * @param {boolean} [options.forbidAnyPow=false] - When `true`, rejects any `pow(` call outright.
 */
function assertNoUnguardedPow( wgsl, label, options = {} ) {

	assert.ok( typeof wgsl === 'string' && wgsl.length > 0, `${ label } must produce non-empty WGSL` );
	assert.ok( ! wgsl.includes( 'undefined' ), `${ label } WGSL must not contain undefined` );
	assert.ok( ! wgsl.includes( 'NaN' ), `${ label } WGSL must not contain NaN` );
	assert.ok( ! /\bpow\s*\(\s*0(?:\.0*)?\s*f?\s*,/.test( wgsl ), `${ label } WGSL must not contain pow(0, ...)` );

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
 * Compiles a standalone TSL node expression against a geometry with `position`, `normal`,
 * and `uv` attributes to WGSL for targeted shader-stage verification.
 *
 * @param {Function} createNode - Factory returning a TSL `Node`.
 * @param {('vertex'|'fragment')} [stage='fragment'] - Target shader stage.
 * @return {string} Generated WGSL snippet.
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
 * Compiles a full lit WebGPU NodeMaterial (both vertex and fragment stages) with `WGSLNodeBuilder`
 * on a 3D mesh with active `PerspectiveCamera` and `DirectionalLight`, returning both WGSL shaders.
 *
 * @param {NodeMaterial} material - Node material to compile.
 * @param {BufferGeometry} [geometry=null] - Optional geometry (defaults to XZ-rotated `PlaneGeometry`).
 * @return {{vertexShader: string, fragmentShader: string, builder: WGSLNodeBuilder}} Compiled WGSL shaders and builder.
 */
function compileMaterialToWGSL( material, geometry = null ) {

	const ownGeo = geometry === null;
	const geo = ownGeo ? new PlaneGeometry( 12, 12, 8, 8 ) : geometry;

	if ( ownGeo ) geo.rotateX( - Math.PI / 2 );

	const mesh = new Mesh( geo, material );
	mesh.position.set( 2.0, 0.0, - 1.5 );
	mesh.updateMatrixWorld( true );

	const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 200 );
	camera.position.set( 0, 5, 11 );
	camera.lookAt( 0, 0, 0 );
	camera.updateMatrixWorld( true );

	const scene = new Scene();
	scene.add( mesh );

	const sun = new DirectionalLight( 0xfff4e0, 2.2 );
	sun.position.set( 8, 14, 6 );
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

describe( 'Rusty3JS RainPuddleRipplesNode', () => {

	it( 'exports deeply frozen RAIN_SURFACE_PRESETS with all 4 wet street presets', () => {

		assert.deepStrictEqual( Object.keys( RAIN_SURFACE_PRESETS ), EXPECTED_RAIN_PRESETS );
		assert.strictEqual( Object.isFrozen( RAIN_SURFACE_PRESETS ), true );

		for ( const key of EXPECTED_RAIN_PRESETS ) {

			const preset = RAIN_SURFACE_PRESETS[ key ];
			assert.ok( preset, `Missing preset ${ key }` );
			assert.strictEqual( preset.name, key );
			assert.strictEqual( typeof preset.label, 'string' );
			assert.strictEqual( Object.isFrozen( preset ), true );
			assert.ok( preset.rainIntensity > 0 );
			assert.ok( preset.puddleCoverage > 0 && preset.puddleCoverage <= 1 );
			assert.ok( preset.rippleScale > 0 && preset.rippleStrength > 0 && preset.puddleScale > 0 );
			assert.ok( preset.wetDarken > 0 && preset.wetDarken < 1 );
			assert.ok( preset.dryRoughness > preset.puddleRoughness );
			assert.ok( preset.puddleRoughness > 0 && preset.puddleRoughness <= 0.1 );

		}

		assert.ok( RAIN_SURFACE_PRESETS.MONSOON_CONCRETE.rainIntensity > RAIN_SURFACE_PRESETS.WET_ASPHALT.rainIntensity );
		assert.ok( RAIN_SURFACE_PRESETS.NIGHT_NEON_STREET.puddleRoughness < RAIN_SURFACE_PRESETS.WET_ASPHALT.puddleRoughness );

	} );

	it( 'rainRipplesNormalNode builds dual-layer cellular concentric ripples + puddle mask with zero pow() hazards', () => {

		const ripples = rainRipplesNormalNode( {
			time: 1.5,
			rainIntensity: 1.25,
			puddleCoverage: 0.55,
			rippleScale: 3.0,
			rippleStrength: 0.38,
			puddleScale: 0.32
		} );

		assert.strictEqual( ripples.normalOffset.isNode, true );
		assert.strictEqual( ripples.rippleHeight.isNode, true );
		assert.strictEqual( ripples.puddleMask.isNode, true );

		assertClose( ripples.uniforms.time.value, 1.5 );
		assertClose( ripples.uniforms.rainIntensity.value, 1.25 );
		assertClose( ripples.uniforms.puddleCoverage.value, 0.55 );
		assertClose( ripples.uniforms.rippleScale.value, 3.0 );
		assertClose( ripples.uniforms.rippleStrength.value, 0.38 );
		assertClose( ripples.uniforms.puddleScale.value, 0.32 );

		ripples.uniforms.time.value = 4.2;
		assertClose( ripples.uniforms.time.value, 4.2 );

		const wgsl = compileNodeToWGSL(
			() => vec4( ripples.normalOffset.add( vec3( ripples.rippleHeight ) ), ripples.puddleMask ),
			'fragment'
		);

		assertNoUnguardedPow( wgsl, 'rainRipplesNormalNode', { forbidAnyPow: true } );
		assert.ok( wgsl.includes( 'for (' ), 'rainRipplesNormalNode WGSL emits 3x3 Voronoi neighborhood loop' );
		assert.ok( wgsl.includes( 'sin(' ) && wgsl.includes( 'cos(' ), 'rainRipplesNormalNode WGSL emits concentric ripple trig' );
		assert.ok( wgsl.includes( 'exp(' ), 'rainRipplesNormalNode WGSL emits Gaussian ring envelope' );
		assert.ok( wgsl.includes( '0.1031' ), 'rainRipplesNormalNode WGSL uses deterministic hash-without-sine' );

	} );

	it( 'createRainPuddleMaterial compiles cleanly into vertex & fragment WGSL across all 4 presets and exposes setTime(t)', () => {

		for ( const key of EXPECTED_RAIN_PRESETS ) {

			const preset = RAIN_SURFACE_PRESETS[ key ];
			const mat = createRainPuddleMaterial( { preset: key } );

			assert.ok( mat instanceof MeshPhysicalNodeMaterial, `${ key } returns MeshPhysicalNodeMaterial` );
			assert.strictEqual( mat.name, `Rusty3JS_RAIN_${ key }` );
			assert.strictEqual( mat.userData.rainPreset, key );
			assert.ok( mat.colorNode && mat.colorNode.isNode, `${ key } attaches colorNode` );
			assert.ok( mat.roughnessNode && mat.roughnessNode.isNode, `${ key } attaches roughnessNode` );
			assert.ok( mat.clearcoatNode && mat.clearcoatNode.isNode, `${ key } attaches clearcoatNode` );
			assert.ok( mat.normalNode && mat.normalNode.isNode, `${ key } attaches normalNode` );

			const u = mat.userData.rainUniforms;
			assert.ok( u, `${ key } attaches userData.rainUniforms` );
			assertClose( u.time.value, 0.0 );
			assertClose( u.rainIntensity.value, preset.rainIntensity );
			assertClose( u.puddleCoverage.value, preset.puddleCoverage );
			assertClose( u.rippleStrength.value, preset.rippleStrength );
			assertClose( u.wetDarken.value, preset.wetDarken );
			assertClose( u.dryRoughness.value, preset.dryRoughness );
			assertClose( u.puddleRoughness.value, preset.puddleRoughness );
			assert.strictEqual( typeof mat.setTime, 'function', `${ key } attaches material.setTime(t)` );

			mat.setTime( 2.5 );
			assert.strictEqual( mat.userData.rainUniforms.time.value, 2.5 );

			const { vertexShader, fragmentShader, builder } = compileMaterialToWGSL( mat );
			assert.ok( vertexShader.length > 200, `Rain[${ key }] vertex WGSL must be substantial` );
			assert.ok( fragmentShader.length > 400, `Rain[${ key }] fragment WGSL must be substantial` );
			assertNoUnguardedPow( vertexShader, `Rain[${ key }].vertex`, { forbidAnyPow: true } );
			assertNoUnguardedPow( fragmentShader, `Rain[${ key }].fragment` );

			assert.ok( fragmentShader.includes( 'for (' ), `Rain[${ key }] fragment WGSL runs cellular ripple loop` );
			assert.ok( fragmentShader.includes( 'sin(' ) && fragmentShader.includes( 'cos(' ), `Rain[${ key }] fragment WGSL evaluates damped ripple waves` );
			assert.ok( fragmentShader.includes( 'exp(' ), `Rain[${ key }] fragment WGSL evaluates Gaussian ring envelope` );
			assert.ok(
				builder.uniforms.fragment.some( ( entry ) => entry.node === u.time ),
				`Rain[${ key }] binds live time uniform in fragment stage`
			);

			// Confirm material's own custom nodes emit ZERO pow() calls
			const customNodesWgsl = compileNodeToWGSL(
				() => vec4( mat.colorNode, mat.roughnessNode.add( mat.clearcoatNode ) ),
				'fragment'
			);
			const normalWgsl = compileNodeToWGSL( () => mat.normalNode, 'fragment' );
			assertNoUnguardedPow( customNodesWgsl, `Rain[${ key }].surfaceNodes`, { forbidAnyPow: true } );
			assertNoUnguardedPow( normalWgsl, `Rain[${ key }].normalNode`, { forbidAnyPow: true } );

			mat.dispose();

		}

		// String preset overload + explicit overrides + invalid preset rejection
		const neonCustom = createRainPuddleMaterial( '  night_neon_street ', {
			puddleCoverage: 0.8,
			rainIntensity: 1.5,
			wetDarken: 0.65
		} );
		assert.strictEqual( neonCustom.userData.rainPreset, 'NIGHT_NEON_STREET' );
		assertClose( neonCustom.userData.rainUniforms.puddleCoverage.value, 0.8 );
		assertClose( neonCustom.userData.rainUniforms.rainIntensity.value, 1.5 );
		assertClose( neonCustom.userData.rainUniforms.wetDarken.value, 0.65 );
		neonCustom.dispose();

		assert.throws( () => createRainPuddleMaterial( { preset: 'MUDDY_SWAMP' } ), /Unknown rain surface preset/ );
		assert.throws( () => createRainPuddleMaterial( { preset: '' } ), /non-empty string/ );

	} );

} );

describe( 'Rusty3JS SnowAccumulationNode', () => {

	it( 'exports deeply frozen ACCUMULATION_PRESETS with exact calibrated SNOW/MOSS/DUST/FROST parameters', () => {

		assert.deepStrictEqual( Object.keys( ACCUMULATION_PRESETS ), EXPECTED_ACCUMULATION_PRESETS );
		assert.strictEqual( Object.isFrozen( ACCUMULATION_PRESETS ), true );

		for ( const key of EXPECTED_ACCUMULATION_PRESETS ) {

			const preset = ACCUMULATION_PRESETS[ key ];
			assert.ok( preset, `Missing preset ${ key }` );
			assert.strictEqual( preset.name, key );
			assert.strictEqual( typeof preset.label, 'string' );
			assert.strictEqual( Object.isFrozen( preset ), true );
			assert.ok( preset.roughness > 0 && preset.roughness <= 1 );
			assert.ok( preset.threshold > 0 && preset.threshold < 1 );
			assert.ok( preset.softness > 0 );
			assert.ok( preset.noiseScale > 0 );

		}

		assertClose( ACCUMULATION_PRESETS.SNOW.roughness, 0.52 );
		assertClose( ACCUMULATION_PRESETS.SNOW.threshold, 0.55 );
		assert.ok( ACCUMULATION_PRESETS.SNOW.sparkleStrength > 0 );

		assertClose( ACCUMULATION_PRESETS.MOSS.roughness, 0.92 );
		assertClose( ACCUMULATION_PRESETS.MOSS.threshold, 0.45 );

		assertClose( ACCUMULATION_PRESETS.DUST.roughness, 0.88 );
		assertClose( ACCUMULATION_PRESETS.DUST.threshold, 0.62 );

		assertClose( ACCUMULATION_PRESETS.FROST.roughness, 0.28 );
		assertClose( ACCUMULATION_PRESETS.FROST.threshold, 0.35 );
		assert.ok( ACCUMULATION_PRESETS.FROST.sparkleStrength > ACCUMULATION_PRESETS.SNOW.sparkleStrength );

	} );

	it( 'accumulationMaskNode computes organic 3D-noise world-up mask and micro-crystal sparkle with zero pow() hazards', () => {

		const accum = accumulationMaskNode( {
			preset: 'FROST',
			amount: 0.9,
			threshold: 0.4,
			softness: 0.18,
			noiseScale: 2.5,
			noiseStrength: 0.28,
			sparkleStrength: 0.7
		} );

		assert.strictEqual( accum.mask.isNode, true );
		assert.strictEqual( accum.sparkle.isNode, true );
		assertClose( accum.uniforms.amount.value, 0.9 );
		assertClose( accum.uniforms.threshold.value, 0.4 );
		assertClose( accum.uniforms.softness.value, 0.18 );
		assertClose( accum.uniforms.noiseScale.value, 2.5 );
		assertClose( accum.uniforms.noiseStrength.value, 0.28 );
		assertClose( accum.uniforms.sparkleStrength.value, 0.7 );

		const wgsl = compileNodeToWGSL( () => vec4( accum.mask, accum.sparkle, float( 0.0 ), float( 1.0 ) ), 'fragment' );
		assertNoUnguardedPow( wgsl, 'accumulationMaskNode', { forbidAnyPow: true } );
		assert.ok( wgsl.includes( '0.1031' ), 'accumulationMaskNode WGSL uses deterministic 3D hash-without-sine' );
		assert.ok( wgsl.includes( 'smoothstep(' ), 'accumulationMaskNode WGSL smoothly feathers world-up threshold' );

	} );

	it( 'applyTopAccumulation compiles cleanly across all 4 presets on default and custom-colorNode materials', () => {

		const rockGeo = new SphereGeometry( 2.0, 24, 16 );

		// 1. Default MeshPhysicalNodeMaterial across all 4 presets (SNOW, MOSS, DUST, FROST)
		for ( const key of EXPECTED_ACCUMULATION_PRESETS ) {

			const preset = ACCUMULATION_PRESETS[ key ];
			const mat = new MeshPhysicalNodeMaterial( { color: 0x5d5752, roughness: 0.76, metalness: 0.15 } );
			const returned = applyTopAccumulation( mat, { preset: key } );

			assert.strictEqual( returned, mat );
			assert.strictEqual( mat.userData.accumulationPreset, key );
			assert.ok( mat.colorNode && mat.colorNode.isNode );
			assert.ok( mat.roughnessNode && mat.roughnessNode.isNode );
			assert.ok( mat.emissiveNode && mat.emissiveNode.isNode );

			const u = mat.userData.accumulationUniforms;
			assert.ok( u, `Accumulation[${ key }] exposes userData.accumulationUniforms` );
			assertClose( u.amount.value, preset.amount );
			assertClose( u.threshold.value, preset.threshold );
			assertClose( u.softness.value, preset.softness );
			assertClose( u.noiseScale.value, preset.noiseScale );
			assertClose( u.noiseStrength.value, preset.noiseStrength );
			assertClose( u.sparkleStrength.value, preset.sparkleStrength );
			assert.strictEqual( u.tintColor.value.getHex(), new Color( preset.tintColor ).getHex() );
			assertClose( u.targetRoughness.value, preset.roughness );

			// Verify live uniform mutation
			u.amount.value = 0.65;
			assertClose( u.amount.value, 0.65 );

			const { vertexShader, fragmentShader, builder } = compileMaterialToWGSL( mat, rockGeo );
			assert.ok( vertexShader.length > 200, `Accumulation[${ key }] vertex WGSL non-empty` );
			assert.ok( fragmentShader.length > 400, `Accumulation[${ key }] fragment WGSL non-empty` );
			assertNoUnguardedPow( vertexShader, `Accumulation[${ key }].vertex`, { forbidAnyPow: true } );
			assertNoUnguardedPow( fragmentShader, `Accumulation[${ key }].fragment` );
			assert.ok( fragmentShader.includes( '0.1031' ), `Accumulation[${ key }] emits 3D organic noise hash` );
			assert.ok(
				builder.uniforms.fragment.some( ( entry ) => entry.node === u.amount ),
				`Accumulation[${ key }] binds live amount uniform in fragment stage`
			);
			assert.ok(
				builder.uniforms.fragment.some( ( entry ) => entry.node === u.threshold ),
				`Accumulation[${ key }] binds live threshold uniform in fragment stage`
			);

			mat.dispose();

		}

		// 2. MeshPhysicalNodeMaterial that ALREADY has a custom procedural colorNode + roughnessNode
		const customMat = new MeshPhysicalNodeMaterial( { roughness: 0.6 } );
		const stripeSignal = sin( positionWorld.x.mul( 4.0 ) ).mul( 0.5 ).add( 0.5 );
		customMat.colorNode = vec3( stripeSignal.mul( 0.5 ).add( 0.2 ), float( 0.25 ), float( 0.18 ) );
		customMat.roughnessNode = float( 0.45 ).add( stripeSignal.mul( 0.25 ) );

		applyTopAccumulation( customMat, { preset: 'SNOW', amount: 0.85, sparkleStrength: 0.55 } );
		const customShaders = compileMaterialToWGSL( customMat, rockGeo );
		assertNoUnguardedPow( customShaders.vertexShader, 'Accumulation[CustomColorNode].vertex', { forbidAnyPow: true } );
		assertNoUnguardedPow( customShaders.fragmentShader, 'Accumulation[CustomColorNode].fragment' );
		assert.ok( customShaders.fragmentShader.includes( 'sin(' ), 'Preserves pre-existing procedural colorNode in compiled WGSL' );
		assert.ok( customShaders.fragmentShader.includes( '0.1031' ), 'Blends snow accumulation over pre-existing colorNode' );
		customMat.dispose();

		// 3. MeshStandardNodeMaterial compatibility
		const stdMat = new MeshStandardNodeMaterial( { color: 0x6b4c35, roughness: 0.82 } );
		applyTopAccumulation( stdMat, { preset: 'MOSS' } );
		const stdShaders = compileMaterialToWGSL( stdMat, rockGeo );
		assertNoUnguardedPow( stdShaders.vertexShader, 'Accumulation[Standard].vertex', { forbidAnyPow: true } );
		assertNoUnguardedPow( stdShaders.fragmentShader, 'Accumulation[Standard].fragment' );
		stdMat.dispose();

		// 4. Omitted / options-only & plain classic MeshStandardMaterial promotion
		const freshMat = applyTopAccumulation( { preset: 'FROST', amount: 0.9 } );
		assert.ok( freshMat instanceof MeshPhysicalNodeMaterial );
		assert.strictEqual( freshMat.userData.accumulationPreset, 'FROST' );
		const freshShaders = compileMaterialToWGSL( freshMat, rockGeo );
		assertNoUnguardedPow( freshShaders.vertexShader, 'Accumulation[Fresh].vertex', { forbidAnyPow: true } );
		assertNoUnguardedPow( freshShaders.fragmentShader, 'Accumulation[Fresh].fragment' );
		freshMat.dispose();

		const plainMat = new MeshStandardMaterial( { color: 0x884422, roughness: 0.72 } );
		const promoted = applyTopAccumulation( plainMat, 'DUST' );
		assert.ok( promoted instanceof MeshPhysicalNodeMaterial );
		assert.strictEqual( promoted.color.getHex(), 0x884422 );
		assert.strictEqual( promoted.userData.accumulationPreset, 'DUST' );
		const promotedShaders = compileMaterialToWGSL( promoted, rockGeo );
		assertNoUnguardedPow( promotedShaders.vertexShader, 'Accumulation[Promoted].vertex', { forbidAnyPow: true } );
		assertNoUnguardedPow( promotedShaders.fragmentShader, 'Accumulation[Promoted].fragment' );
		plainMat.dispose();
		promoted.dispose();

		// 5. Stacking accumulation on top of RainPuddleRipplesNode (frosty wet cobblestone)
		const frostyCobble = applyTopAccumulation(
			createRainPuddleMaterial( { preset: 'RAINY_COBBLESTONE' } ),
			{ preset: 'FROST', amount: 0.4 }
		);
		frostyCobble.setTime( 1.25 );
		assert.strictEqual( frostyCobble.userData.rainUniforms.time.value, 1.25 );
		const stackedShaders = compileMaterialToWGSL( frostyCobble );
		assertNoUnguardedPow( stackedShaders.vertexShader, 'StackedRainFrost.vertex', { forbidAnyPow: true } );
		assertNoUnguardedPow( stackedShaders.fragmentShader, 'StackedRainFrost.fragment' );
		frostyCobble.dispose();

		// 6. Invalid preset rejection
		assert.throws( () => applyTopAccumulation( null, { preset: 'LAVA_ASH' } ), /Unknown accumulation preset/ );
		assert.throws( () => applyTopAccumulation( null, { preset: '' } ), /non-empty string/ );

		rockGeo.dispose();

	} );

} );
