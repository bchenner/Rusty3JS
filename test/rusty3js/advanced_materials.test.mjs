import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	AdditiveBlending,
	Color,
	DirectionalLight,
	DoubleSide,
	LightsNode,
	Mesh,
	MeshBasicNodeMaterial,
	MeshPhysicalNodeMaterial,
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
	normalLocal,
	normalWorld,
	positionWorld,
	vec3,
	vec4
} from 'three/tsl';

import {
	GLASS_PRESETS,
	createCrystalGlassMaterial
} from '../../examples/jsm/tsl/materials/GlassRefractionNode.js';
import {
	HOLOGRAM_PRESETS,
	createHologramMaterial
} from '../../examples/jsm/tsl/materials/HologramShaderNode.js';
import {
	BIOME_MATERIAL_PRESETS,
	triplanarFbmNode,
	createTerrainBiomeMaterial
} from '../../examples/jsm/tsl/materials/TriplanarBlendNode.js';
import { buildTerrain } from '../../examples/jsm/scene/TerrainGenerator.js';

const EXPECTED_GLASS_PRESETS = [
	'OPTICAL_CRYSTAL',
	'FROSTED_ARCHITECTURAL',
	'DICHROIC_PRISM',
	'SMOKED_STUDIO'
];

const EXPECTED_HOLOGRAM_PRESETS = [
	'CYAN_HUD',
	'AMBER_TACTICAL',
	'CRIMSON_ALERT',
	'EMERALD_DATA'
];

const EXPECTED_BIOME_PRESETS = [
	'COASTAL_ISLAND',
	'ALPINE_PEAKS',
	'DESERT_CANYON',
	'MOSSY_HIGHLANDS'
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
 * @param {BufferGeometry} [geometry=null] - Optional geometry (defaults to `SphereGeometry`).
 * @return {{vertexShader: string, fragmentShader: string, builder: WGSLNodeBuilder}} Compiled WGSL shaders and builder.
 */
function compileMaterialToWGSL( material, geometry = null ) {

	const ownGeo = geometry === null;
	const geo = ownGeo ? new SphereGeometry( 2.0, 24, 16 ) : geometry;

	const mesh = new Mesh( geo, material );
	mesh.position.set( 1.5, 1.0, - 2.0 );
	mesh.updateMatrixWorld( true );

	const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 200 );
	camera.position.set( 0, 4, 10 );
	camera.lookAt( 0, 1, 0 );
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

describe( 'Rusty3JS GlassRefractionNode (Crystal & Architectural Glass)', () => {

	it( 'exports deeply frozen GLASS_PRESETS with all 4 calibrated optical presets', () => {

		assert.strictEqual( Object.isFrozen( GLASS_PRESETS ), true );
		assert.deepStrictEqual( Object.keys( GLASS_PRESETS ), EXPECTED_GLASS_PRESETS );

		for ( const key of EXPECTED_GLASS_PRESETS ) {

			const preset = GLASS_PRESETS[ key ];
			assert.ok( preset, `Missing glass preset ${ key }` );
			assert.strictEqual( preset.name, key );
			assert.strictEqual( Object.isFrozen( preset ), true );
			assert.ok( preset.ior >= 1.45 && preset.ior <= 2.0 );
			assert.ok( preset.opacity > 0 && preset.opacity <= 1 );
			assert.ok( preset.fresnelPower >= 1.0 );
			assert.ok( preset.frostScale > 0 );

		}

		assertClose( GLASS_PRESETS.OPTICAL_CRYSTAL.ior, 1.75 );
		assertClose( GLASS_PRESETS.FROSTED_ARCHITECTURAL.ior, 1.52 );
		assertClose( GLASS_PRESETS.SMOKED_STUDIO.ior, 1.52 );
		assert.ok( GLASS_PRESETS.FROSTED_ARCHITECTURAL.frostAmount > GLASS_PRESETS.OPTICAL_CRYSTAL.frostAmount );
		assert.ok( GLASS_PRESETS.DICHROIC_PRISM.iridescence > GLASS_PRESETS.SMOKED_STUDIO.iridescence );

	} );

	it( 'compiles all 4 GLASS_PRESETS to full lit vertex+fragment WGSL with zero pow() hazards and live uniforms', () => {

		const expectedUniformKeys = [
			'tint',
			'frostAmount',
			'frostScale',
			'dispersion',
			'iridescence',
			'opacity',
			'fresnelPower'
		];

		for ( const key of EXPECTED_GLASS_PRESETS ) {

			const preset = GLASS_PRESETS[ key ];
			const mat = createCrystalGlassMaterial( { preset: key } );

			assert.ok( mat instanceof MeshPhysicalNodeMaterial, `${ key } must return MeshPhysicalNodeMaterial` );
			assert.strictEqual( mat.name, `Rusty3JS_GLASS_${ key }` );
			assert.strictEqual( mat.userData.glassPreset, key );
			assert.strictEqual( mat.transparent, true );
			assertClose( mat.ior, preset.ior );
			assertClose( mat.clearcoat, preset.clearcoat );
			assert.ok( mat.colorNode && mat.colorNode.isNode, `${ key } attaches colorNode` );
			assert.ok( mat.emissiveNode && mat.emissiveNode.isNode, `${ key } attaches emissiveNode` );
			assert.ok( mat.roughnessNode && mat.roughnessNode.isNode, `${ key } attaches roughnessNode` );
			assert.ok( mat.opacityNode && mat.opacityNode.isNode, `${ key } attaches opacityNode` );

			const u = mat.userData.glassUniforms;
			assert.ok( u, `${ key } exposes glassUniforms` );
			assert.deepStrictEqual( Object.keys( u ), expectedUniformKeys );
			assert.strictEqual( u.tint.value.getHex(), new Color( preset.tint ).getHex() );
			assertClose( u.frostAmount.value, preset.frostAmount );
			assertClose( u.frostScale.value, preset.frostScale );
			assertClose( u.dispersion.value, preset.dispersion );
			assertClose( u.iridescence.value, preset.iridescence );
			assertClose( u.opacity.value, preset.opacity );
			assertClose( u.fresnelPower.value, preset.fresnelPower );

			// Verify live uniform mutations
			u.frostAmount.value = 0.35;
			u.iridescence.value = 0.65;
			u.fresnelPower.value = 5.0;
			assertClose( u.frostAmount.value, 0.35 );
			assertClose( u.iridescence.value, 0.65 );
			assertClose( u.fresnelPower.value, 5.0 );

			const { vertexShader, fragmentShader, builder } = compileMaterialToWGSL( mat );
			assert.ok( vertexShader.length > 200, `${ key } vertex WGSL must be substantial` );
			assert.ok( fragmentShader.length > 400, `${ key } fragment WGSL must be substantial` );
			assertNoUnguardedPow( vertexShader, `Glass[${ key }].vertex`, { forbidAnyPow: true } );
			assertNoUnguardedPow( fragmentShader, `Glass[${ key }].fragment` );

			assert.ok( fragmentShader.includes( 'exp(' ), `${ key } fragment WGSL emits Beer-Lambert exp()` );
			assert.ok( fragmentShader.includes( 'cos(' ), `${ key } fragment WGSL emits spectral iridescence cos()` );
			assert.ok( fragmentShader.includes( '0.1031' ), `${ key } fragment WGSL emits 3D frost value noise hash` );
			assert.ok( fragmentShader.includes( 'v_positionViewDirection' ), `${ key } fragment WGSL evaluates view-dependent Schlick Fresnel` );

			// Every live glassUniform must be actively bound in the fragment shader
			for ( const uKey of expectedUniformKeys ) {

				assert.ok(
					builder.uniforms.fragment.some( ( entry ) => entry.node === u[ uKey ] ),
					`Glass[${ key }] binds ${ uKey } uniform in fragment stage`
				);

			}

			// Glass's own TSL node sub-expressions must emit ZERO pow() calls
			const glassNodesWgsl = compileNodeToWGSL(
				() => vec4( mat.colorNode.add( mat.emissiveNode ), mat.roughnessNode.add( mat.opacityNode ) ),
				'fragment'
			);
			assertNoUnguardedPow( glassNodesWgsl, `Glass[${ key }].nodes`, { forbidAnyPow: true } );

			mat.dispose();

		}

		// Case-insensitive string overload, custom overrides, and invalid preset checks
		const custom = createCrystalGlassMaterial( '  dichroic_prism ', {
			ior: 1.82,
			frostAmount: 0.12,
			dispersion: 0.30
		} );
		assert.strictEqual( custom.userData.glassPreset, 'DICHROIC_PRISM' );
		assertClose( custom.ior, 1.82 );
		assertClose( custom.userData.glassUniforms.frostAmount.value, 0.12 );
		assertClose( custom.userData.glassUniforms.dispersion.value, 0.30 );
		custom.dispose();

		assert.throws( () => createCrystalGlassMaterial( { preset: 'OBSIDIAN_MIRROR' } ), /Unknown glass preset/ );
		assert.throws( () => createCrystalGlassMaterial( { preset: '' } ), /non-empty string/ );

	} );

} );

describe( 'Rusty3JS HologramShaderNode (Sci-Fi Holographic Projection)', () => {

	it( 'exports deeply frozen HOLOGRAM_PRESETS with all 4 sci-fi projection presets', () => {

		assert.strictEqual( Object.isFrozen( HOLOGRAM_PRESETS ), true );
		assert.deepStrictEqual( Object.keys( HOLOGRAM_PRESETS ), EXPECTED_HOLOGRAM_PRESETS );

		for ( const key of EXPECTED_HOLOGRAM_PRESETS ) {

			const preset = HOLOGRAM_PRESETS[ key ];
			assert.ok( preset, `Missing hologram preset ${ key }` );
			assert.strictEqual( preset.name, key );
			assert.strictEqual( Object.isFrozen( preset ), true );
			assert.ok( preset.scanlineDensity > 0 && preset.scanlineSpeed > 0 );
			assert.ok( preset.glitchAmount >= 0 );
			assert.ok( preset.opacity > 0 && preset.opacity <= 1 );

		}

		assert.ok( HOLOGRAM_PRESETS.CRIMSON_ALERT.glitchAmount > HOLOGRAM_PRESETS.EMERALD_DATA.glitchAmount );

	} );

	it( 'compiles all 4 HOLOGRAM_PRESETS to vertex+fragment WGSL with setTime(t), live uniforms, and zero pow()', () => {

		const expectedUniformKeys = [
			'time',
			'color',
			'rimColor',
			'scanlineDensity',
			'scanlineSpeed',
			'glitchAmount',
			'fresnelStrength',
			'opacity',
			'hexScale',
			'hexIntensity'
		];

		for ( const key of EXPECTED_HOLOGRAM_PRESETS ) {

			const preset = HOLOGRAM_PRESETS[ key ];
			const mat = createHologramMaterial( { preset: key } );

			assert.ok( mat instanceof MeshBasicNodeMaterial, `${ key } must return MeshBasicNodeMaterial` );
			assert.strictEqual( mat.name, `Rusty3JS_HOLOGRAM_${ key }` );
			assert.strictEqual( mat.userData.hologramPreset, key );
			assert.strictEqual( mat.transparent, true );
			assert.strictEqual( mat.blending, AdditiveBlending );
			assert.strictEqual( mat.side, DoubleSide );
			assert.strictEqual( mat.depthWrite, false );
			assert.ok( mat.positionNode && mat.positionNode.isNode, `${ key } attaches positionNode` );
			assert.ok( mat.colorNode && mat.colorNode.isNode, `${ key } attaches colorNode` );
			assert.ok( mat.opacityNode && mat.opacityNode.isNode, `${ key } attaches opacityNode` );

			const u = mat.userData.hologramUniforms;
			assert.ok( u, `${ key } exposes hologramUniforms` );
			assert.deepStrictEqual( Object.keys( u ), expectedUniformKeys );
			assertClose( u.time.value, 0.0 );
			assert.strictEqual( u.color.value.getHex(), new Color( preset.color ).getHex() );
			assert.strictEqual( u.rimColor.value.getHex(), new Color( preset.rimColor ).getHex() );
			assertClose( u.scanlineDensity.value, preset.scanlineDensity );
			assertClose( u.scanlineSpeed.value, preset.scanlineSpeed );
			assertClose( u.glitchAmount.value, preset.glitchAmount );
			assertClose( u.fresnelStrength.value, preset.fresnelStrength );
			assertClose( u.opacity.value, preset.opacity );
			assert.strictEqual( typeof mat.userData.setTime, 'function' );

			mat.userData.setTime( 3.625 );
			assertClose( u.time.value, 3.625 );

			const { vertexShader, fragmentShader, builder } = compileMaterialToWGSL( mat );
			assert.ok( vertexShader.length > 200, `${ key } vertex WGSL must be substantial` );
			assert.ok( fragmentShader.length > 300, `${ key } fragment WGSL must be substantial` );
			assertNoUnguardedPow( vertexShader, `Hologram[${ key }].vertex`, { forbidAnyPow: true } );
			assertNoUnguardedPow( fragmentShader, `Hologram[${ key }].fragment`, { forbidAnyPow: true } );

			assert.ok( vertexShader.includes( 'sin(' ) && vertexShader.includes( 'cos(' ), `${ key } vertex WGSL emits glitch wave jitter` );
			assert.ok( vertexShader.includes( '0.1031' ), `${ key } vertex WGSL emits deterministic glitch hash` );
			assert.ok( fragmentShader.includes( 'sin(' ), `${ key } fragment WGSL emits CRT scanlines` );
			assert.ok( fragmentShader.includes( 'sqrt(' ), `${ key } fragment WGSL emits guarded hex/dot interference` );
			assert.ok( fragmentShader.includes( 'v_positionViewDirection' ), `${ key } fragment WGSL evaluates view-dependent cubic Fresnel rim glow` );

			// Confirm time & glitchAmount bind in BOTH vertex and fragment stages
			assert.ok(
				builder.uniforms.vertex.some( ( entry ) => entry.node === u.time ),
				`Hologram[${ key }] binds time uniform in vertex stage`
			);
			assert.ok(
				builder.uniforms.vertex.some( ( entry ) => entry.node === u.glitchAmount ),
				`Hologram[${ key }] binds glitchAmount uniform in vertex stage`
			);

			for ( const uKey of expectedUniformKeys ) {

				assert.ok(
					builder.uniforms.fragment.some( ( entry ) => entry.node === u[ uKey ] ),
					`Hologram[${ key }] binds ${ uKey } uniform in fragment stage`
				);

			}

			mat.dispose();

		}

		// Case-insensitive string overload, custom overrides, and invalid preset rejection
		const customHolo = createHologramMaterial( ' amber_tactical ', {
			time: 1.5,
			glitchAmount: 0.42,
			scanlineDensity: 52.0
		} );
		assert.strictEqual( customHolo.userData.hologramPreset, 'AMBER_TACTICAL' );
		assertClose( customHolo.userData.hologramUniforms.time.value, 1.5 );
		assertClose( customHolo.userData.hologramUniforms.glitchAmount.value, 0.42 );
		assertClose( customHolo.userData.hologramUniforms.scanlineDensity.value, 52.0 );
		customHolo.dispose();

		assert.throws( () => createHologramMaterial( { preset: 'ULTRAVIOLET_BEAM' } ), /Unknown hologram preset/ );
		assert.throws( () => createHologramMaterial( { preset: '' } ), /non-empty string/ );

	} );

} );

describe( 'Rusty3JS TriplanarBlendNode (UV-Free Triplanar Biome Terrain)', () => {

	it( 'exports deeply frozen BIOME_MATERIAL_PRESETS with all 4 world-space biome presets', () => {

		assert.strictEqual( Object.isFrozen( BIOME_MATERIAL_PRESETS ), true );
		assert.deepStrictEqual( Object.keys( BIOME_MATERIAL_PRESETS ), EXPECTED_BIOME_PRESETS );

		for ( const key of EXPECTED_BIOME_PRESETS ) {

			const preset = BIOME_MATERIAL_PRESETS[ key ];
			assert.ok( preset, `Missing biome preset ${ key }` );
			assert.strictEqual( preset.name, key );
			assert.strictEqual( Object.isFrozen( preset ), true );
			assert.ok( preset.snowLevel > preset.shoreLevel );
			assert.ok( preset.cliffSlope > 0.2 && preset.cliffSlope < 0.95 );
			assert.ok( preset.detailScale > 0 );

		}

	} );

	it( 'standalone triplanarFbmNode compiles cleanly to WGSL with cubic normal weights and zero pow()', () => {

		// 1. Explicit worldPosNode + normalLocal in standalone fragment snippet
		const fbmExplicit = triplanarFbmNode( positionWorld, normalLocal, { scale: 0.45, octaves: 4 } );
		assert.strictEqual( fbmExplicit.isNode, true );
		assertClose( fbmExplicit.uniforms.scale.value, 0.45 );

		fbmExplicit.uniforms.scale.value = 0.8;
		assertClose( fbmExplicit.uniforms.scale.value, 0.8 );

		const explicitWgsl = compileNodeToWGSL( () => fbmExplicit, 'fragment' );
		assertNoUnguardedPow( explicitWgsl, 'triplanarFbmNode(explicit)', { forbidAnyPow: true } );
		assert.ok( explicitWgsl.includes( 'abs(' ), 'triplanarFbmNode uses abs(normal) blending weights' );
		assert.ok( explicitWgsl.includes( 'for (' ), 'triplanarFbmNode emits multi-octave 2D fBm loop' );
		assert.ok( explicitWgsl.includes( '0.1031' ), 'triplanarFbmNode uses deterministic hash-without-sine' );

		// 2. Options-only & zero-arg overloads
		const fbmOptionsOnly = triplanarFbmNode( { scale: 0.25, octaves: 3 } );
		assert.strictEqual( fbmOptionsOnly.isNode, true );
		assertClose( fbmOptionsOnly.uniforms.scale.value, 0.25 );
		const optWgsl = compileNodeToWGSL( () => fbmOptionsOnly, 'fragment' );
		assertNoUnguardedPow( optWgsl, 'triplanarFbmNode(optionsOnly)', { forbidAnyPow: true } );

		// 3. Full lit MeshStandardNodeMaterial compile with world normalWorld
		const rockMat = new MeshStandardNodeMaterial( { roughness: 0.85 } );
		const triNode = triplanarFbmNode( positionWorld, normalWorld, { scale: 0.5, octaves: 4 } );
		rockMat.colorNode = vec3( triNode );
		const { vertexShader, fragmentShader, builder } = compileMaterialToWGSL( rockMat );
		assertNoUnguardedPow( vertexShader, 'TriplanarRock.vertex', { forbidAnyPow: true } );
		assertNoUnguardedPow( fragmentShader, 'TriplanarRock.fragment' );
		assert.ok( fragmentShader.includes( 'abs(' ) && fragmentShader.includes( 'for (' ) );
		assert.ok( builder.uniforms.fragment.some( ( entry ) => entry.node === triNode.uniforms.scale ) );
		rockMat.dispose();

	} );

	it( 'compiles all 4 BIOME_MATERIAL_PRESETS on TerrainGenerator geometry with live biomeUniforms and zero pow() hazards', () => {

		const expectedUniformKeys = [
			'shoreLevel',
			'snowLevel',
			'cliffSlope',
			'detailScale',
			'shoreColor',
			'meadowColor',
			'rockColor',
			'snowColor'
		];

		const terrain = buildTerrain( {
			preset: 'COASTAL_ISLAND',
			width: 32,
			depth: 32,
			segmentsX: 16,
			segmentsZ: 16,
			seed: 42
		} );

		for ( const key of EXPECTED_BIOME_PRESETS ) {

			const preset = BIOME_MATERIAL_PRESETS[ key ];
			const mat = createTerrainBiomeMaterial( { preset: key } );

			assert.ok( mat instanceof MeshStandardNodeMaterial, `${ key } must return MeshStandardNodeMaterial` );
			assert.strictEqual( mat.name, `Rusty3JS_BIOME_${ key }` );
			assert.strictEqual( mat.userData.biomePreset, key );
			assert.ok( mat.colorNode && mat.colorNode.isNode, `${ key } attaches colorNode` );
			assert.ok( mat.roughnessNode && mat.roughnessNode.isNode, `${ key } attaches roughnessNode` );

			const u = mat.userData.biomeUniforms;
			assert.ok( u, `${ key } exposes biomeUniforms` );
			assert.deepStrictEqual( Object.keys( u ), expectedUniformKeys );
			assertClose( u.shoreLevel.value, preset.shoreLevel );
			assertClose( u.snowLevel.value, preset.snowLevel );
			assertClose( u.cliffSlope.value, preset.cliffSlope );
			assertClose( u.detailScale.value, preset.detailScale );
			assert.strictEqual( u.shoreColor.value.getHex(), new Color( preset.shoreColor ).getHex() );
			assert.strictEqual( u.meadowColor.value.getHex(), new Color( preset.meadowColor ).getHex() );
			assert.strictEqual( u.rockColor.value.getHex(), new Color( preset.rockColor ).getHex() );
			assert.strictEqual( u.snowColor.value.getHex(), new Color( preset.snowColor ).getHex() );

			// Live uniform updates
			u.shoreLevel.value = 1.75;
			u.snowLevel.value = 9.25;
			u.cliffSlope.value = 0.62;
			u.detailScale.value = 0.45;
			assertClose( u.shoreLevel.value, 1.75 );
			assertClose( u.snowLevel.value, 9.25 );
			assertClose( u.cliffSlope.value, 0.62 );
			assertClose( u.detailScale.value, 0.45 );

			const { vertexShader, fragmentShader, builder } = compileMaterialToWGSL( mat, terrain.geometry );
			assert.ok( vertexShader.length > 200, `${ key } vertex WGSL must be substantial` );
			assert.ok( fragmentShader.length > 400, `${ key } fragment WGSL must be substantial` );
			assertNoUnguardedPow( vertexShader, `Biome[${ key }].vertex`, { forbidAnyPow: true } );
			assertNoUnguardedPow( fragmentShader, `Biome[${ key }].fragment` );

			assert.ok( fragmentShader.includes( 'abs(' ), `${ key } fragment WGSL emits triplanar normal weights` );
			assert.ok( fragmentShader.includes( 'for (' ), `${ key } fragment WGSL emits multi-octave 2D fBm loops` );
			assert.ok( fragmentShader.includes( 'smoothstep(' ), `${ key } fragment WGSL emits smooth biome transitions` );
			assert.ok( fragmentShader.includes( '0.1031' ), `${ key } fragment WGSL emits deterministic 2D hash` );
			assert.ok( fragmentShader.includes( 'normalWorld' ), `${ key } fragment WGSL evaluates world-space normal slope` );

			// Confirm all 8 biomeUniforms bind in fragment stage
			for ( const uKey of expectedUniformKeys ) {

				assert.ok(
					builder.uniforms.fragment.some( ( entry ) => entry.node === u[ uKey ] ),
					`Biome[${ key }] binds ${ uKey } uniform in fragment stage`
				);

			}

			// Biome's own colorNode and roughnessNode must emit ZERO pow() calls
			const biomeNodesWgsl = compileNodeToWGSL(
				() => vec4( mat.colorNode, mat.roughnessNode ),
				'fragment'
			);
			assertNoUnguardedPow( biomeNodesWgsl, `Biome[${ key }].nodes`, { forbidAnyPow: true } );

			mat.dispose();

		}

		terrain.dispose();

		// Case-insensitive string overload, overrides, and invalid preset rejection
		const customBiome = createTerrainBiomeMaterial( '  alpine_peaks ', {
			shoreLevel: 0.4,
			snowLevel: 5.5,
			cliffSlope: 0.78
		} );
		assert.strictEqual( customBiome.userData.biomePreset, 'ALPINE_PEAKS' );
		assertClose( customBiome.userData.biomeUniforms.shoreLevel.value, 0.4 );
		assertClose( customBiome.userData.biomeUniforms.snowLevel.value, 5.5 );
		assertClose( customBiome.userData.biomeUniforms.cliffSlope.value, 0.78 );
		customBiome.dispose();

		assert.throws( () => createTerrainBiomeMaterial( { preset: 'VOLCANIC_MARS' } ), /Unknown biome preset/ );
		assert.throws( () => createTerrainBiomeMaterial( { preset: '' } ), /non-empty string/ );

	} );

} );
