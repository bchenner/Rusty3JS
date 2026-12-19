import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	Color,
	DirectionalLight,
	LightsNode,
	Mesh,
	MeshBasicMaterial,
	MeshBasicNodeMaterial,
	MeshPhysicalNodeMaterial,
	MeshStandardNodeMaterial,
	NoToneMapping,
	PerspectiveCamera,
	PlaneGeometry,
	SRGBColorSpace,
	Scene,
	Vector3,
	WGSLNodeBuilder,
	WebGPUCoordinateSystem
} from 'three/webgpu';
import { context, positionWorld, vec3, vec4 } from 'three/tsl';

import {
	WATER_PRESETS,
	gerstnerWavesNode,
	causticsPatternNode,
	createWaterMaterial
} from '../../examples/jsm/tsl/materials/WaterSurfaceNode.js';
import {
	CLOTH_PIN_MODES,
	clothFlutterNode,
	applyClothFlutter
} from '../../examples/jsm/tsl/materials/ClothFlutterNode.js';
import {
	foliageWindNode,
	applyFoliageWind
} from '../../examples/jsm/tsl/materials/FoliageWindNode.js';

const EXPECTED_WATER_PRESETS = [
	'OCEAN_GOLDEN',
	'POOL_STUDIO',
	'POND_STILL',
	'STORM_CHOP'
];

const EXPECTED_CLOTH_PIN_MODES = [
	'LEFT',
	'RIGHT',
	'TOP',
	'BOTTOM',
	'TOP_CORNERS'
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
 * on a subdivided mesh with active camera and `DirectionalLight`, returning both WGSL shaders.
 *
 * @param {NodeMaterial} material - Node material to compile.
 * @param {BufferGeometry} [geometry=null] - Optional geometry (defaults to XZ-rotated `PlaneGeometry`).
 * @return {{vertexShader: string, fragmentShader: string, builder: WGSLNodeBuilder}} Compiled WGSL shaders and builder.
 */
function compileMaterialToWGSL( material, geometry = null ) {

	const ownGeo = geometry === null;
	const geo = ownGeo ? new PlaneGeometry( 10, 10, 8, 8 ) : geometry;

	if ( ownGeo ) geo.rotateX( - Math.PI / 2 );

	const mesh = new Mesh( geo, material );
	mesh.position.set( 3.0, 0.0, - 2.0 );
	mesh.updateMatrixWorld( true );

	const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 200 );
	camera.position.set( 0, 5, 12 );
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

describe( 'Rusty3JS WaterSurfaceNode (Gerstner Waves & Caustics)', () => {

	it( 'exports deeply frozen WATER_PRESETS with all 4 physically tuned presets', () => {

		assert.deepStrictEqual( Object.keys( WATER_PRESETS ), EXPECTED_WATER_PRESETS );
		assert.strictEqual( Object.isFrozen( WATER_PRESETS ), true );

		for ( const key of EXPECTED_WATER_PRESETS ) {

			const preset = WATER_PRESETS[ key ];
			assert.ok( preset, `Missing preset ${ key }` );
			assert.strictEqual( preset.name, key );
			assert.strictEqual( Object.isFrozen( preset ), true );
			assert.strictEqual( Object.isFrozen( preset.waves ), true );
			assert.strictEqual( preset.waves.length, 4 );
			assert.strictEqual( Object.isFrozen( preset.waves[ 0 ] ), true );
			assert.ok( preset.amplitude > 0 && preset.choppiness > 0 && preset.speed > 0 );
			assert.ok( preset.opacity > 0 && preset.opacity <= 1 );

		}

		assert.ok( WATER_PRESETS.STORM_CHOP.amplitude > WATER_PRESETS.OCEAN_GOLDEN.amplitude );
		assert.ok( WATER_PRESETS.OCEAN_GOLDEN.amplitude > WATER_PRESETS.POOL_STUDIO.amplitude );
		assert.ok( WATER_PRESETS.POOL_STUDIO.amplitude > WATER_PRESETS.POND_STILL.amplitude );

	} );

	it( 'gerstnerWavesNode builds 4-wave displacement, analytical normal, foam mask, and compiles to NaN-safe WGSL', () => {

		const waves = gerstnerWavesNode( {
			time: 1.25,
			amplitude: 0.42,
			choppiness: 0.8,
			speed: 1.15
		} );

		assert.strictEqual( waves.positionNode.isNode, true );
		assert.strictEqual( waves.normalNode.isNode, true );
		assert.strictEqual( waves.foamMaskNode.isNode, true );
		assertClose( waves.uniforms.time.value, 1.25 );
		assertClose( waves.uniforms.amplitude.value, 0.42 );
		assertClose( waves.uniforms.choppiness.value, 0.8 );
		assertClose( waves.uniforms.speed.value, 1.15 );

		waves.uniforms.time.value = 3.5;
		assertClose( waves.uniforms.time.value, 3.5 );

		const posWgsl = compileNodeToWGSL( () => waves.positionNode, 'vertex' );
		const normFoamWgsl = compileNodeToWGSL( () => vec4( waves.normalNode, waves.foamMaskNode ), 'fragment' );

		assertNoUnguardedPow( posWgsl, 'gerstnerWavesNode.positionNode', { forbidAnyPow: true } );
		assertNoUnguardedPow( normFoamWgsl, 'gerstnerWavesNode.normal+foam', { forbidAnyPow: true } );
		assert.ok( posWgsl.includes( 'sin(' ) && posWgsl.includes( 'cos(' ), 'positionNode WGSL emits sin/cos Gerstner waves' );
		assert.ok( normFoamWgsl.includes( 'cross(' ), 'normalNode WGSL computes analytical tangent/binormal cross product' );

	} );

	it( 'createWaterMaterial builds valid MeshPhysicalNodeMaterial for all 4 WATER_PRESETS and compiles full lit vertex+fragment WGSL', () => {

		for ( const key of EXPECTED_WATER_PRESETS ) {

			const preset = WATER_PRESETS[ key ];
			const mat = createWaterMaterial( { preset: key } );

			assert.ok( mat instanceof MeshPhysicalNodeMaterial, `${ key } must return MeshPhysicalNodeMaterial` );
			assert.strictEqual( mat.name, `Rusty3JS_WATER_${ key }` );
			assert.strictEqual( mat.userData.waterPreset, key );
			assert.ok( mat.positionNode && mat.positionNode.isNode, `${ key } attaches positionNode` );
			assert.ok( mat.normalNode && mat.normalNode.isNode, `${ key } attaches normalNode` );
			assert.ok( mat.colorNode && mat.colorNode.isNode, `${ key } attaches colorNode` );
			assert.ok( mat.roughnessNode && mat.roughnessNode.isNode, `${ key } attaches roughnessNode` );
			assert.ok( mat.opacityNode && mat.opacityNode.isNode, `${ key } attaches opacityNode` );

			const u = mat.userData.waterUniforms;
			assert.ok( u, `${ key } exposes waterUniforms` );
			assertClose( u.time.value, 0.0 );
			assertClose( u.amplitude.value, preset.amplitude );
			assertClose( u.choppiness.value, preset.choppiness );
			assert.strictEqual( u.deepColor.value.getHex(), new Color( preset.deepColor ).getHex() );
			assert.strictEqual( u.shallowColor.value.getHex(), new Color( preset.shallowColor ).getHex() );
			assert.strictEqual( u.foamColor.value.getHex(), new Color( preset.foamColor ).getHex() );
			assertClose( u.foamThreshold.value, preset.foamThreshold );
			assertClose( u.opacity.value, preset.opacity );
			assert.strictEqual( typeof mat.userData.setTime, 'function' );

			mat.userData.setTime( 4.75 );
			assertClose( u.time.value, 4.75 );

			const { vertexShader, fragmentShader, builder } = compileMaterialToWGSL( mat );
			assert.ok( vertexShader.length > 200, `${ key } vertex WGSL must be substantial` );
			assert.ok( fragmentShader.length > 400, `${ key } fragment WGSL must be substantial` );
			assertNoUnguardedPow( vertexShader, `Water[${ key }].vertex`, { forbidAnyPow: true } );
			assertNoUnguardedPow( fragmentShader, `Water[${ key }].fragment` );

			assert.ok( vertexShader.includes( 'sin(' ) && vertexShader.includes( 'cos(' ), `${ key } vertex WGSL displaces with Gerstner trig` );
			assert.ok( fragmentShader.includes( 'cross(' ), `${ key } fragment WGSL computes analytical normal cross product` );
			assert.ok( fragmentShader.includes( 'exp(' ), `${ key } fragment WGSL includes Beer-Lambert exp() attenuation` );

			// Confirm the live time uniform is bound in BOTH vertex and fragment stages
			assert.ok( builder.uniforms.vertex.some( ( entry ) => entry.node === u.time ), `${ key } binds time uniform in vertex stage` );
			assert.ok( builder.uniforms.fragment.some( ( entry ) => entry.node === u.time ), `${ key } binds time uniform in fragment stage` );

			// Confirm water's own color/opacity/normal nodes emit ZERO pow() calls
			const colorWgsl = compileNodeToWGSL( () => vec4( mat.colorNode, mat.opacityNode ), 'fragment' );
			const normalWgsl = compileNodeToWGSL( () => mat.normalNode, 'fragment' );
			assertNoUnguardedPow( colorWgsl, `Water[${ key }].colorNode`, { forbidAnyPow: true } );
			assertNoUnguardedPow( normalWgsl, `Water[${ key }].normalNode`, { forbidAnyPow: true } );

			mat.dispose();

		}

		// Case-insensitive string preset overload + overrides + invalid preset rejection
		const customPool = createWaterMaterial( '  pool_studio ', {
			amplitude: 0.12,
			foamThreshold: 0.65,
			opacity: 0.75
		} );
		assert.strictEqual( customPool.userData.waterPreset, 'POOL_STUDIO' );
		assertClose( customPool.userData.waterUniforms.amplitude.value, 0.12 );
		assertClose( customPool.userData.waterUniforms.foamThreshold.value, 0.65 );
		assertClose( customPool.userData.waterUniforms.opacity.value, 0.75 );
		customPool.dispose();

		assert.throws( () => createWaterMaterial( { preset: 'LAVA_OCEAN' } ), /Unknown water preset/ );
		assert.throws( () => createWaterMaterial( { preset: '' } ), /non-empty string/ );

	} );

	it( 'causticsPatternNode compiles cleanly to WGSL in chromatic and scalar modes and exposes live uniforms', () => {

		// 1. Chromatic vec3 caustics (default)
		const chromaCaustics = causticsPatternNode( positionWorld, {
			time: 0.5,
			scale: 1.8,
			speed: 1.2,
			intensity: 1.4,
			dispersion: 0.03
		} );
		assert.strictEqual( chromaCaustics.isNode, true );
		assertClose( chromaCaustics.uniforms.time.value, 0.5 );
		assertClose( chromaCaustics.uniforms.scale.value, 1.8 );
		assertClose( chromaCaustics.uniforms.speed.value, 1.2 );
		assertClose( chromaCaustics.uniforms.intensity.value, 1.4 );
		assertClose( chromaCaustics.uniforms.dispersion.value, 0.03 );

		chromaCaustics.setTime( 2.25 );
		assertClose( chromaCaustics.uniforms.time.value, 2.25 );

		const chromaWgsl = compileNodeToWGSL( () => chromaCaustics, 'fragment' );
		assertNoUnguardedPow( chromaWgsl, 'causticsPatternNode(chromatic)', { forbidAnyPow: true } );
		assert.ok( chromaWgsl.includes( 'for (' ), 'caustics WGSL includes Voronoi 3x3 neighborhood loop' );
		assert.ok( chromaWgsl.includes( '0.1031' ), 'caustics WGSL uses deterministic hash-without-sine' );
		assert.ok( chromaWgsl.includes( 'sqrt(' ), 'caustics WGSL computes guarded cellular Euclidean distances' );

		// 2. Monochrome float caustics (options-only overload)
		const monoCaustics = causticsPatternNode( { chromatic: false, scale: 2.5, time: 1.0 } );
		assert.strictEqual( monoCaustics.isNode, true );
		assertClose( monoCaustics.uniforms.scale.value, 2.5 );

		const monoWgsl = compileNodeToWGSL( () => monoCaustics, 'fragment' );
		assertNoUnguardedPow( monoWgsl, 'causticsPatternNode(monochrome)', { forbidAnyPow: true } );
		assert.ok( monoWgsl.includes( 'for (' ) );

		// 3. Projected onto a lit pool floor MeshPhysicalNodeMaterial (full vertex + fragment build)
		const floorMat = new MeshPhysicalNodeMaterial( { color: 0x206078, roughness: 0.35 } );
		floorMat.emissiveNode = causticsPatternNode( positionWorld, { scale: 1.5, intensity: 0.85 } );
		const { vertexShader, fragmentShader } = compileMaterialToWGSL( floorMat );
		assertNoUnguardedPow( vertexShader, 'CausticsFloor.vertex', { forbidAnyPow: true } );
		assertNoUnguardedPow( fragmentShader, 'CausticsFloor.fragment' );
		assert.ok( fragmentShader.includes( '0.1031' ) && fragmentShader.includes( 'for (' ) );
		floorMat.dispose();

	} );

} );

describe( 'Rusty3JS ClothFlutterNode', () => {

	it( 'exports frozen CLOTH_PIN_MODES and exposes live uniforms from clothFlutterNode', () => {

		assert.strictEqual( Object.isFrozen( CLOTH_PIN_MODES ), true );
		assert.deepStrictEqual( Object.keys( CLOTH_PIN_MODES ), EXPECTED_CLOTH_PIN_MODES );

		for ( const mode of EXPECTED_CLOTH_PIN_MODES ) {

			assert.strictEqual( CLOTH_PIN_MODES[ mode ], mode );

		}

		const flutter = clothFlutterNode( {
			pinMode: 'TOP_CORNERS',
			time: 0.75,
			windSpeed: 4.0,
			windStrength: 0.24,
			waveFrequency: 7.5,
			gustStrength: 0.45,
			windDirection: new Vector3( 0.8, 0.1, 0.5 )
		} );

		assert.strictEqual( flutter.positionNode.isNode, true );
		assert.strictEqual( flutter.wrinkleFactorNode.isNode, true );
		assertClose( flutter.uniforms.time.value, 0.75 );
		assertClose( flutter.uniforms.windSpeed.value, 4.0 );
		assertClose( flutter.uniforms.windStrength.value, 0.24 );
		assertClose( flutter.uniforms.waveFrequency.value, 7.5 );
		assertClose( flutter.uniforms.gustStrength.value, 0.45 );
		assertClose( flutter.uniforms.windDirection.value.x, 0.8 );
		assertClose( flutter.uniforms.windDirection.value.y, 0.1 );
		assertClose( flutter.uniforms.windDirection.value.z, 0.5 );

		assert.throws( () => clothFlutterNode( { pinMode: 'CENTER_ONLY' } ), /Unknown pinMode/ );
		assert.throws( () => clothFlutterNode( { pinMode: '' } ), /non-empty string/ );

	} );

	it( 'compiles all 5 CLOTH_PIN_MODES cleanly to lit vertex+fragment WGSL via applyClothFlutter and supports Standard/Physical/Basic materials', () => {

		const flagGeo = new PlaneGeometry( 3, 2, 16, 10 );

		for ( const mode of EXPECTED_CLOTH_PIN_MODES ) {

			const mat = new MeshPhysicalNodeMaterial( { color: 0xb82032, roughness: 0.85 } );
			const returned = applyClothFlutter( mat, {
				pinMode: mode,
				windSpeed: 3.6,
				windStrength: 0.22,
				waveFrequency: 5.5,
				gustStrength: 0.4,
				windDirection: [ 1.0, 0.0, 0.2 ]
			} );

			assert.strictEqual( returned, mat );
			assert.strictEqual( mat.userData.clothPinMode, mode );
			assert.ok( mat.positionNode && mat.positionNode.isNode );
			assert.ok( mat.colorNode && mat.colorNode.isNode );
			assert.ok( mat.roughnessNode && mat.roughnessNode.isNode );
			assert.ok( mat.userData.clothUniforms );
			assert.strictEqual( typeof mat.userData.setTime, 'function' );

			mat.userData.setTime( 6.125 );
			assertClose( mat.userData.clothUniforms.time.value, 6.125 );

			const { vertexShader, fragmentShader, builder } = compileMaterialToWGSL( mat, flagGeo );
			assert.ok( vertexShader.length > 200, `Cloth[${ mode }] vertex WGSL non-empty` );
			assert.ok( fragmentShader.length > 200, `Cloth[${ mode }] fragment WGSL non-empty` );
			assertNoUnguardedPow( vertexShader, `Cloth[${ mode }].vertex`, { forbidAnyPow: true } );
			assertNoUnguardedPow( fragmentShader, `Cloth[${ mode }].fragment` );
			assert.ok( vertexShader.includes( 'sin(' ) && vertexShader.includes( 'cos(' ), `Cloth[${ mode }] vertex WGSL emits travelling waves` );
			assert.ok(
				builder.uniforms.vertex.some( ( entry ) => entry.node === mat.userData.clothUniforms.time ),
				`Cloth[${ mode }] binds time uniform in vertex stage`
			);
			assert.ok(
				builder.uniforms.fragment.some( ( entry ) => entry.node === mat.userData.clothUniforms.time ),
				`Cloth[${ mode }] binds time uniform in fragment wrinkle stage`
			);

			mat.dispose();

		}

		// MeshStandardNodeMaterial (preserving pre-existing colorNode) and MeshBasicNodeMaterial
		const stdMat = new MeshStandardNodeMaterial( { roughness: 0.7 } );
		stdMat.colorNode = vec3( 0.2, 0.4, 0.8 );
		applyClothFlutter( stdMat, { pinMode: 'top' } );
		const stdShaders = compileMaterialToWGSL( stdMat, flagGeo );
		assertNoUnguardedPow( stdShaders.vertexShader, 'Cloth[Standard].vertex', { forbidAnyPow: true } );
		assertNoUnguardedPow( stdShaders.fragmentShader, 'Cloth[Standard].fragment' );
		stdMat.dispose();

		const basicMat = new MeshBasicNodeMaterial( { color: 0xf0d890 } );
		applyClothFlutter( basicMat, { pinMode: 'LEFT', modulateShading: false } );
		assert.strictEqual( basicMat.colorNode, null );
		const basicShaders = compileMaterialToWGSL( basicMat, flagGeo );
		assertNoUnguardedPow( basicShaders.vertexShader, 'Cloth[Basic].vertex', { forbidAnyPow: true } );
		assertNoUnguardedPow( basicShaders.fragmentShader, 'Cloth[Basic].fragment', { forbidAnyPow: true } );
		basicMat.dispose();

		// Non-NodeMaterial must throw TypeError
		assert.throws( () => applyClothFlutter( new MeshBasicMaterial() ), TypeError );
		assert.throws( () => applyClothFlutter( null ), TypeError );

		flagGeo.dispose();

	} );

} );

describe( 'Rusty3JS FoliageWindNode', () => {

	it( 'foliageWindNode exposes all 8 live uniforms and compiles standalone WGSL with zero pow() hazards', () => {

		const wind = foliageWindNode( {
			time: 0.5,
			windSpeed: 2.1,
			windStrength: 0.32,
			bendStiffness: 0.65,
			flutterAmplitude: 0.06,
			flutterFrequency: 6.2,
			heightScale: 3.5,
			windDirection: [ 0.7, 0.0, - 0.7 ]
		} );

		assert.strictEqual( wind.positionNode.isNode, true );
		assertClose( wind.uniforms.time.value, 0.5 );
		assertClose( wind.uniforms.windSpeed.value, 2.1 );
		assertClose( wind.uniforms.windStrength.value, 0.32 );
		assertClose( wind.uniforms.bendStiffness.value, 0.65 );
		assertClose( wind.uniforms.flutterAmplitude.value, 0.06 );
		assertClose( wind.uniforms.flutterFrequency.value, 6.2 );
		assertClose( wind.uniforms.heightScale.value, 3.5 );
		assertClose( wind.uniforms.windDirection.value.x, 0.7 );
		assertClose( wind.uniforms.windDirection.value.y, 0.0 );
		assertClose( wind.uniforms.windDirection.value.z, - 0.7 );

		const wgsl = compileNodeToWGSL( () => wind.positionNode, 'vertex' );
		assertNoUnguardedPow( wgsl, 'foliageWindNode.positionNode', { forbidAnyPow: true } );
		assert.ok( wgsl.includes( 'sin(' ) && wgsl.includes( 'cos(' ), 'foliageWindNode emits multi-scale wind trig' );

	} );

	it( 'applyFoliageWind wires positionNode onto NodeMaterials, updates setTime(t), and compiles full lit vertex+fragment WGSL', () => {

		const bladeGeo = new PlaneGeometry( 0.4, 2.4, 2, 8 );
		bladeGeo.translate( 0, 1.2, 0 ); // Root sits cleanly at y = 0

		const mats = [
			new MeshPhysicalNodeMaterial( { color: 0x3b7a38, roughness: 0.62 } ),
			new MeshStandardNodeMaterial( { color: 0x4c8f44, roughness: 0.58 } ),
			new MeshBasicNodeMaterial( { color: 0x5aa84f } )
		];

		for ( const mat of mats ) {

			const returned = applyFoliageWind( mat, {
				windSpeed: 2.0,
				windStrength: 0.28,
				bendStiffness: 0.4,
				flutterAmplitude: 0.05,
				flutterFrequency: 5.8,
				heightScale: 2.4,
				windDirection: new Vector3( 1.0, 0.0, 0.4 )
			} );

			assert.strictEqual( returned, mat );
			assert.ok( mat.positionNode && mat.positionNode.isNode );
			assert.ok( mat.userData.foliageUniforms );
			assert.strictEqual( typeof mat.userData.setTime, 'function' );

			mat.userData.setTime( 9.5 );
			assertClose( mat.userData.foliageUniforms.time.value, 9.5 );

			const { vertexShader, fragmentShader, builder } = compileMaterialToWGSL( mat, bladeGeo );
			assert.ok( vertexShader.length > 200, `${ mat.type } foliage vertex WGSL non-empty` );
			assert.ok( fragmentShader.length > 100, `${ mat.type } foliage fragment WGSL non-empty` );
			assertNoUnguardedPow( vertexShader, `Foliage[${ mat.type }].vertex`, { forbidAnyPow: true } );
			assertNoUnguardedPow( fragmentShader, `Foliage[${ mat.type }].fragment` );
			assert.ok( vertexShader.includes( 'sin(' ) && vertexShader.includes( 'cos(' ) );
			assert.ok(
				builder.uniforms.vertex.some( ( entry ) => entry.node === mat.userData.foliageUniforms.time ),
				`Foliage[${ mat.type }] binds time uniform in vertex stage`
			);

			mat.dispose();

		}

		// Non-NodeMaterial must throw TypeError
		assert.throws( () => applyFoliageWind( new MeshBasicMaterial() ), TypeError );
		assert.throws( () => applyFoliageWind( null ), TypeError );

		bladeGeo.dispose();

	} );

} );
