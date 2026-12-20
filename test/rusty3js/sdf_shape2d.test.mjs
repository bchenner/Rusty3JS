import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	Color,
	DoubleSide,
	Mesh,
	MeshBasicNodeMaterial,
	NoToneMapping,
	OrthographicCamera,
	PerspectiveCamera,
	PlaneGeometry,
	SRGBColorSpace,
	Scene,
	Vector2,
	Vector4,
	WGSLNodeBuilder,
	WebGPUCoordinateSystem
} from 'three/webgpu';
import {
	context,
	vec4
} from 'three/tsl';

import {
	SDF_GRADIENT_MODES,
	SDF_SHAPE_TYPES,
	SDFShape2D,
	createSDFShapeMaterial
} from '../../examples/jsm/2d/SDFShape2D.js';

const EXPECTED_SHAPE_TYPES = [
	'ROUNDED_RECT',
	'CIRCLE',
	'PILL',
	'RING',
	'POLYGON',
	'STAR'
];

const EXPECTED_UNIFORM_KEYS = [
	'quadSize',
	'shapeSize',
	'shapeType',
	'cornerRadius',
	'strokeWidth',
	'fillColor',
	'fillColorEnd',
	'gradientMode',
	'gradientAngle',
	'strokeColor',
	'opacity',
	'ringThickness',
	'arcStart',
	'arcEnd',
	'polygonSides',
	'innerRadiusRatio',
	'shadowColor',
	'shadowOpacity',
	'shadowBlur',
	'shadowOffset',
	'clipBounds',
	'aaPixels'
];

function createWGSLRenderer( enableLighting = false ) {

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
 * Verifies a generated WGSL shader string contains zero `undefined`, zero `NaN`,
 * zero unguarded `pow( 0, y )` calls, and zero literal `atan2( 0, 0 )` hazards.
 *
 * @param {string} wgsl - Generated WGSL source code.
 * @param {string} label - Diagnostic label for assertion messages.
 * @param {Object} [options={}] - Validation flags.
 * @param {boolean} [options.forbidAnyPow=false] - Rejects any `pow(` call when `true`.
 */
function assertWGSLSafe( wgsl, label, options = {} ) {

	assert.ok( typeof wgsl === 'string' && wgsl.length > 0, `${ label } must produce non-empty WGSL` );
	assert.ok( ! wgsl.includes( 'undefined' ), `${ label } WGSL must not contain undefined` );
	assert.ok( ! wgsl.includes( 'NaN' ), `${ label } WGSL must not contain NaN` );
	assert.ok( ! /\bpow\s*\(\s*0(?:\.0*)?\s*f?\s*,/.test( wgsl ), `${ label } WGSL must not contain pow(0, ...)` );
	assert.ok( ! /\batan2\s*\(\s*0(?:\.0*)?\s*f?\s*,\s*0(?:\.0*)?\s*f?\s*\)/.test( wgsl ), `${ label } WGSL must not contain atan2(0, 0)` );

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
 * Compiles a standalone TSL node expression against a `PlaneGeometry` to WGSL.
 *
 * @param {Function} createNode - Factory returning a TSL `Node`.
 * @param {('vertex'|'fragment')} [stage='fragment'] - Target shader stage.
 * @return {string} Generated WGSL snippet.
 */
function compileNodeToWGSL( createNode, stage = 'fragment' ) {

	const geometry = new PlaneGeometry( 200, 120, 1, 1 );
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
 * Compiles an `SDFShape2D` mesh (or arbitrary `Mesh` + `NodeMaterial`) into full
 * vertex and fragment WGSL shaders via `WGSLNodeBuilder`.
 *
 * @param {Mesh} mesh - Mesh to compile.
 * @param {boolean} [useOrtho=true] - Uses 2D pixel `OrthographicCamera` when `true`.
 * @return {{vertexShader: string, fragmentShader: string, builder: WGSLNodeBuilder}} Compiled WGSL outputs.
 */
function compileMeshToWGSL( mesh, useOrtho = true ) {

	mesh.updateMatrixWorld( true );

	const camera = useOrtho
		? new OrthographicCamera( - 960, 960, 540, - 540, - 100, 100 )
		: new PerspectiveCamera( 50, 16 / 9, 0.1, 1000 );
	camera.position.set( 0, 0, 10 );
	camera.lookAt( 0, 0, 0 );
	camera.updateMatrixWorld( true );

	const scene = new Scene();
	scene.add( mesh );

	const renderer = createWGSLRenderer( false );
	const builder = new WGSLNodeBuilder( mesh, renderer );
	builder.camera = camera;
	builder.scene = scene;
	builder.material = mesh.material;
	builder.build();

	return {
		vertexShader: builder.vertexShader,
		fragmentShader: builder.fragmentShader,
		builder
	};

}

describe( 'Rusty3JS SDFShape2D', () => {

	it( 'exports deeply frozen SDF_SHAPE_TYPES with all 6 vector primitives and SDF_GRADIENT_MODES', () => {

		assert.deepStrictEqual( Object.keys( SDF_SHAPE_TYPES ), EXPECTED_SHAPE_TYPES );
		assert.strictEqual( Object.isFrozen( SDF_SHAPE_TYPES ), true );
		assert.strictEqual( SDF_SHAPE_TYPES.ROUNDED_RECT, 0 );
		assert.strictEqual( SDF_SHAPE_TYPES.CIRCLE, 1 );
		assert.strictEqual( SDF_SHAPE_TYPES.PILL, 2 );
		assert.strictEqual( SDF_SHAPE_TYPES.RING, 3 );
		assert.strictEqual( SDF_SHAPE_TYPES.POLYGON, 4 );
		assert.strictEqual( SDF_SHAPE_TYPES.STAR, 5 );

		assert.throws( () => {

			SDF_SHAPE_TYPES.CIRCLE = 99;

		}, TypeError );

		assert.strictEqual( Object.isFrozen( SDF_GRADIENT_MODES ), true );
		assert.strictEqual( SDF_GRADIENT_MODES.SOLID, 0 );
		assert.strictEqual( SDF_GRADIENT_MODES.LINEAR, 1 );
		assert.strictEqual( SDF_GRADIENT_MODES.RADIAL, 2 );

	} );

	it( 'createSDFShapeMaterial configures MeshBasicNodeMaterial and exposes all 22 live uniforms', () => {

		const mat = createSDFShapeMaterial( {
			type: 'ROUNDED_RECT',
			width: 320,
			height: 160,
			cornerRadius: 24,
			strokeWidth: 4,
			fillColor: 0x3b82f6,
			fillColorEnd: 0x9333ea,
			gradientMode: 'linear',
			gradientAngle: Math.PI / 4,
			strokeColor: 0xffffff,
			opacity: 0.92,
			ringThickness: 18,
			arcStart: 0.25,
			arcEnd: Math.PI * 1.5,
			polygonSides: 5,
			innerRadiusRatio: 0.42,
			shadowColor: 0x050816,
			shadowOpacity: 0.45,
			shadowBlur: 20,
			shadowOffsetX: 4,
			shadowOffsetY: - 10,
			clipBounds: [ 0.1, 0.2, 0.9, 0.8 ],
			aaPixels: 1.5
		} );

		assert.ok( mat instanceof MeshBasicNodeMaterial );
		assert.strictEqual( mat.transparent, true );
		assert.strictEqual( mat.depthWrite, false );
		assert.strictEqual( mat.side, DoubleSide );
		assert.ok( mat.colorNode && mat.colorNode.isNode );
		assert.ok( mat.opacityNode && mat.opacityNode.isNode );

		const u = mat.userData.sdfUniforms;
		assert.ok( u, 'material.userData.sdfUniforms must exist' );

		for ( const key of EXPECTED_UNIFORM_KEYS ) {

			assert.ok( u[ key ] && u[ key ].isUniformNode, `Missing live uniform "${ key }"` );

		}

		assert.ok( u.shapeSize.value instanceof Vector2 );
		assert.ok( u.quadSize.value instanceof Vector2 );
		assert.ok( u.shadowOffset.value instanceof Vector2 );
		assert.ok( u.clipBounds.value instanceof Vector4 );
		assert.ok( u.fillColor.value instanceof Color );
		assert.ok( u.fillColorEnd.value instanceof Color );
		assert.ok( u.strokeColor.value instanceof Color );
		assert.ok( u.shadowColor.value instanceof Color );

		assertClose( u.shapeSize.value.x, 320 );
		assertClose( u.shapeSize.value.y, 160 );
		assert.ok( u.quadSize.value.x > 320 && u.quadSize.value.y > 160, 'quadSize includes stroke/shadow padding' );
		assertClose( u.shapeType.value, SDF_SHAPE_TYPES.ROUNDED_RECT );
		assertClose( u.cornerRadius.value, 24 );
		assertClose( u.strokeWidth.value, 4 );
		assert.strictEqual( u.fillColor.value.getHex(), 0x3b82f6 );
		assert.strictEqual( u.fillColorEnd.value.getHex(), 0x9333ea );
		assertClose( u.gradientMode.value, SDF_GRADIENT_MODES.LINEAR );
		assertClose( u.gradientAngle.value, Math.PI / 4 );
		assert.strictEqual( u.strokeColor.value.getHex(), 0xffffff );
		assertClose( u.opacity.value, 0.92 );
		assertClose( u.ringThickness.value, 18 );
		assertClose( u.arcStart.value, 0.25 );
		assertClose( u.arcEnd.value, Math.PI * 1.5 );
		assertClose( u.polygonSides.value, 5 );
		assertClose( u.innerRadiusRatio.value, 0.42 );
		assert.strictEqual( u.shadowColor.value.getHex(), 0x050816 );
		assertClose( u.shadowOpacity.value, 0.45 );
		assertClose( u.shadowBlur.value, 20 );
		assertClose( u.shadowOffset.value.x, 4 );
		assertClose( u.shadowOffset.value.y, - 10 );
		assertClose( u.clipBounds.value.x, 0.1 );
		assertClose( u.clipBounds.value.y, 0.2 );
		assertClose( u.clipBounds.value.z, 0.9 );
		assertClose( u.clipBounds.value.w, 0.8 );
		assertClose( u.aaPixels.value, 1.5 );

		mat.dispose();

		assert.throws( () => createSDFShapeMaterial( { type: 'HEXADECAGON' } ), /Unknown shape type/ );
		assert.throws( () => createSDFShapeMaterial( { type: 99 } ), /Invalid shape type/ );
		assert.throws( () => createSDFShapeMaterial( { gradientMode: 'conic' } ), /Unknown gradient mode/ );
		assert.throws( () => createSDFShapeMaterial( { gradientMode: 7 } ), /Invalid gradient mode/ );

	} );

	it( 'compiles cleanly into vertex & fragment WGSL across all 6 shape types with zero NaN or pow(0) hazards', () => {

		const configs = [
			{
				type: 'ROUNDED_RECT',
				width: 260,
				height: 140,
				cornerRadius: 20,
				fillColor: 0x1e293b,
				fillColorEnd: 0x38bdf8,
				gradientMode: 'linear',
				gradientAngle: 0.5,
				strokeWidth: 3,
				strokeColor: 0xf8fafc,
				shadowOpacity: 0.4,
				shadowBlur: 18,
				shadowOffsetY: - 8
			},
			{
				type: 'CIRCLE',
				width: 180,
				height: 180,
				fillColor: 0xf43f5e,
				fillColorEnd: 0xfb923c,
				gradientMode: 'radial',
				strokeWidth: 4,
				strokeColor: 0xffffff,
				shadowOpacity: 0.35,
				shadowBlur: 14
			},
			{
				type: 'PILL',
				width: 240,
				height: 64,
				fillColor: 0x10b981,
				gradientMode: 'solid',
				strokeWidth: 2,
				strokeColor: 0xecfdf5
			},
			{
				type: 'RING',
				width: 160,
				height: 160,
				ringThickness: 18,
				arcStart: Math.PI * 0.5,
				arcEnd: Math.PI * 1.85,
				fillColor: 0x6366f1,
				fillColorEnd: 0x06b6d4,
				gradientMode: 'linear',
				shadowOpacity: 0.3,
				shadowBlur: 12
			},
			{
				type: 'POLYGON',
				width: 180,
				height: 180,
				polygonSides: 6,
				cornerRadius: 10,
				fillColor: 0xf59e0b,
				strokeWidth: 3,
				strokeColor: 0x78350f
			},
			{
				type: 'STAR',
				width: 200,
				height: 200,
				polygonSides: 5,
				innerRadiusRatio: 0.44,
				fillColor: 0xfacc15,
				fillColorEnd: 0xf97316,
				gradientMode: 'radial',
				strokeWidth: 2.5,
				strokeColor: 0xffffff,
				shadowOpacity: 0.45,
				shadowBlur: 16,
				shadowOffsetX: 3,
				shadowOffsetY: - 6
			}
		];

		for ( const cfg of configs ) {

			const shape = new SDFShape2D( cfg );
			shape.setClipReveal( 0.72, 'left-to-right' );

			assert.ok( shape instanceof Mesh );
			assert.strictEqual( shape.isSDFShape2D, true );
			assert.strictEqual( shape.sdfUniforms.shapeType.value, SDF_SHAPE_TYPES[ cfg.type ] );

			const { vertexShader, fragmentShader, builder } = compileMeshToWGSL( shape, true );

			assert.ok( vertexShader.length > 120, `${ cfg.type } vertex WGSL must be substantial` );
			assert.ok( fragmentShader.length > 600, `${ cfg.type } fragment WGSL must be substantial` );

			assertWGSLSafe( vertexShader, `SDFShape2D[${ cfg.type }].vertex`, { forbidAnyPow: true } );
			assertWGSLSafe( fragmentShader, `SDFShape2D[${ cfg.type }].fragment`, { forbidAnyPow: true } );

			assert.ok( fragmentShader.includes( 'fwidth(' ), `${ cfg.type } fragment WGSL uses fwidth() for resolution-independent AA` );
			assert.ok( fragmentShader.includes( 'smoothstep(' ), `${ cfg.type } fragment WGSL uses smoothstep() for crisp edges` );
			assert.ok( fragmentShader.includes( 'atan2(' ), `${ cfg.type } fragment WGSL emits guarded atan2 for polygon/star folding` );
			assert.ok( fragmentShader.includes( '1e-8' ), `${ cfg.type } fragment WGSL guards atan2 against (0, 0)` );

			// Verify all 22 live uniforms are bound in the compiled fragment stage
			const boundFragmentUniforms = new Set( builder.uniforms.fragment.map( ( entry ) => entry.node ) );

			for ( const key of EXPECTED_UNIFORM_KEYS ) {

				assert.ok(
					boundFragmentUniforms.has( shape.sdfUniforms[ key ] ),
					`${ cfg.type } must bind live uniform "${ key }" in fragment WGSL`
				);

			}

			// Verify custom colorNode + opacityNode emit ZERO pow() calls
			const customFragWgsl = compileNodeToWGSL(
				() => vec4( shape.material.colorNode, shape.material.opacityNode ),
				'fragment'
			);
			assertWGSLSafe( customFragWgsl, `SDFShape2D[${ cfg.type }].customNodes`, { forbidAnyPow: true } );

			// Also verify non-fragment fallback (no fwidth emitted in vertex stage)
			const customVertWgsl = compileNodeToWGSL(
				() => vec4( shape.material.colorNode, shape.material.opacityNode ),
				'vertex'
			);
			assertWGSLSafe( customVertWgsl, `SDFShape2D[${ cfg.type }].vertexFallback`, { forbidAnyPow: true } );
			assert.ok( ! customVertWgsl.includes( 'fwidth(' ), `${ cfg.type } vertex fallback must not emit fwidth()` );

			shape.dispose();

		}

		// Also verify PerspectiveCamera compilation (e.g. 2.5D motion-graphics cards in 3D space)
		const card3D = new SDFShape2D( {
			type: 'ROUNDED_RECT',
			width: 300,
			height: 180,
			fillColor: 0x0f172a,
			strokeWidth: 2,
			strokeColor: 0x38bdf8,
			shadowOpacity: 0.5,
			shadowBlur: 24
		} );
		const perspShaders = compileMeshToWGSL( card3D, false );
		assertWGSLSafe( perspShaders.vertexShader, 'SDFShape2D[Perspective].vertex', { forbidAnyPow: true } );
		assertWGSLSafe( perspShaders.fragmentShader, 'SDFShape2D[Perspective].fragment', { forbidAnyPow: true } );
		card3D.dispose();

	} );

	it( 'compiles cleanly across all gradient modes (solid, linear, radial), drop shadow, and clip reveals via createSDFShapeMaterial', () => {

		for ( const mode of [ 'solid', 'linear', 'radial' ] ) {

			const mat = createSDFShapeMaterial( {
				type: 'POLYGON',
				width: 220,
				height: 220,
				polygonSides: 8,
				fillColor: 0x0ea5e9,
				fillColorEnd: 0xa855f7,
				gradientMode: mode,
				gradientAngle: Math.PI * 0.35,
				strokeWidth: 4,
				strokeColor: 0xf8fafc,
				shadowOpacity: 0.45,
				shadowBlur: 18,
				shadowOffset: [ 4, - 8 ],
				clipBounds: [ 0.05, 0.05, 0.95, 0.95 ]
			} );

			// POLYGON defaults to sharp corners (0) when cornerRadius is omitted
			assertClose( mat.userData.sdfUniforms.cornerRadius.value, 0 );
			assertClose( mat.userData.sdfUniforms.gradientMode.value, SDF_GRADIENT_MODES[ mode.toUpperCase() ] );

			const geo = new PlaneGeometry(
				mat.userData.sdfUniforms.quadSize.value.x,
				mat.userData.sdfUniforms.quadSize.value.y
			);
			const mesh = new Mesh( geo, mat );
			const { vertexShader, fragmentShader } = compileMeshToWGSL( mesh, true );

			assertWGSLSafe( vertexShader, `createSDFShapeMaterial[${ mode }].vertex`, { forbidAnyPow: true } );
			assertWGSLSafe( fragmentShader, `createSDFShapeMaterial[${ mode }].fragment`, { forbidAnyPow: true } );

			geo.dispose();
			mat.dispose();

		}

	} );

	it( 'sizes PlaneGeometry with automatic non-clipping padding and honors explicit padding', () => {

		// Auto-padding with stroke + soft offset drop shadow
		const shadowed = new SDFShape2D( {
			width: 200,
			height: 120,
			strokeWidth: 8,
			shadowOpacity: 0.5,
			shadowBlur: 20,
			shadowOffsetX: 6,
			shadowOffsetY: - 10
		} );

		const u = shadowed.sdfUniforms;
		// Required reach: stroke(4) + offset(10) + blur*2(40) + aa(2.5) -> ceil(56.5) = 57
		assert.ok( u.quadSize.value.x >= 200 + 57 * 2, 'quad width covers stroke + shadow blur + offset' );
		assert.ok( u.quadSize.value.y >= 120 + 57 * 2, 'quad height covers stroke + shadow blur + offset' );

		shadowed.geometry.computeBoundingBox();
		const box = shadowed.geometry.boundingBox;
		assertClose( box.max.x - box.min.x, u.quadSize.value.x );
		assertClose( box.max.y - box.min.y, u.quadSize.value.y );
		shadowed.dispose();

		// Explicit padding override
		const fixedPad = new SDFShape2D( {
			width: 150,
			height: 90,
			padding: 32
		} );
		assertClose( fixedPad.sdfUniforms.quadSize.value.x, 150 + 64 );
		assertClose( fixedPad.sdfUniforms.quadSize.value.y, 90 + 64 );
		fixedPad.geometry.computeBoundingBox();
		assertClose( fixedPad.geometry.boundingBox.max.x - fixedPad.geometry.boundingBox.min.x, 214 );
		assertClose( fixedPad.geometry.boundingBox.max.y - fixedPad.geometry.boundingBox.min.y, 154 );
		fixedPad.dispose();

	} );

	it( 'live animation methods mutate uniforms accurately with zero shader rebuilds or geometry reallocation', () => {

		const shape = new SDFShape2D( {
			type: 'ROUNDED_RECT',
			width: 200,
			height: 120,
			cornerRadius: 16,
			fillColor: 0x222222
		} );

		const initialGeo = shape.geometry;
		const initialPosArray = shape.geometry.attributes.position.array;
		const initialMat = shape.material;
		const initialMatVersion = shape.material.version;
		const u = shape.sdfUniforms;

		// 1. setSize updates shapeSize, quadSize, and existing PlaneGeometry vertices in-place
		assert.strictEqual( shape.setSize( 360, 180 ), shape );
		assertClose( u.shapeSize.value.x, 360 );
		assertClose( u.shapeSize.value.y, 180 );
		assert.ok( u.quadSize.value.x > 360 && u.quadSize.value.y > 180 );
		assertClose( shape.geometry.boundingBox.max.x - shape.geometry.boundingBox.min.x, u.quadSize.value.x );
		assertClose( shape.geometry.boundingBox.max.y - shape.geometry.boundingBox.min.y, u.quadSize.value.y );
		assertClose( shape.scale.x, 1 );
		assertClose( shape.scale.y, 1 );

		// 2. setCornerRadius
		assert.strictEqual( shape.setCornerRadius( 28 ), shape );
		assertClose( u.cornerRadius.value, 28 );
		shape.setCornerRadius( - 10 );
		assertClose( u.cornerRadius.value, 0 );

		// 3. setFill (solid, implicit linear, explicit radial, angle)
		shape.setFill( 0xef4444 );
		assert.strictEqual( u.fillColor.value.getHex(), 0xef4444 );
		assert.strictEqual( u.fillColorEnd.value.getHex(), 0xef4444 );
		assertClose( u.gradientMode.value, SDF_GRADIENT_MODES.SOLID );

		shape.setFill( 0x3b82f6, 0xec4899 );
		assert.strictEqual( u.fillColor.value.getHex(), 0x3b82f6 );
		assert.strictEqual( u.fillColorEnd.value.getHex(), 0xec4899 );
		assertClose( u.gradientMode.value, SDF_GRADIENT_MODES.LINEAR );

		shape.setFill( 0x10b981, 0x06b6d4, 'radial', Math.PI / 3 );
		assert.strictEqual( u.fillColor.value.getHex(), 0x10b981 );
		assert.strictEqual( u.fillColorEnd.value.getHex(), 0x06b6d4 );
		assertClose( u.gradientMode.value, SDF_GRADIENT_MODES.RADIAL );
		assertClose( u.gradientAngle.value, Math.PI / 3 );

		// 4. setStroke updates width, color, and auto-expands quad padding
		const quadBeforeStroke = u.quadSize.value.x;
		shape.setStroke( 12, 0xfef08a );
		assertClose( u.strokeWidth.value, 12 );
		assert.strictEqual( u.strokeColor.value.getHex(), 0xfef08a );
		assert.ok( u.quadSize.value.x > quadBeforeStroke, 'quad expands to fit newly added stroke' );

		// 5. setShadow updates shadow uniforms and auto-expands quad padding
		const quadBeforeShadow = u.quadSize.value.x;
		shape.setShadow( {
			blur: 24,
			offsetX: 5,
			offsetY: - 12,
			opacity: 0.6,
			color: 0x020617
		} );
		assertClose( u.shadowBlur.value, 24 );
		assertClose( u.shadowOffset.value.x, 5 );
		assertClose( u.shadowOffset.value.y, - 12 );
		assertClose( u.shadowOpacity.value, 0.6 );
		assert.strictEqual( u.shadowColor.value.getHex(), 0x020617 );
		assert.ok( u.quadSize.value.x > quadBeforeShadow, 'quad expands to fit newly enabled soft drop shadow' );
		assertClose( shape.geometry.boundingBox.max.x - shape.geometry.boundingBox.min.x, u.quadSize.value.x );

		// 6. setShapeType + setArc + setProgress (radial progress ring)
		shape.setShapeType( 'RING' );
		assertClose( u.shapeType.value, SDF_SHAPE_TYPES.RING );

		shape.setArc( Math.PI * 0.5, Math.PI * 1.5, 22 );
		assertClose( u.arcStart.value, Math.PI * 0.5 );
		assertClose( u.arcEnd.value, Math.PI * 1.5 );
		assertClose( u.ringThickness.value, 22 );

		shape.setProgress( 0.75 );
		assertClose( u.arcStart.value, Math.PI * 0.5 );
		assertClose( u.arcEnd.value, Math.PI * 0.5 + 0.75 * Math.PI * 2 );

		shape.setProgress( 1.5 ); // clamps to 1.0
		assertClose( u.arcEnd.value, Math.PI * 0.5 + Math.PI * 2 );

		shape.setProgress( - 0.25 ); // clamps to 0.0
		assertClose( u.arcEnd.value, Math.PI * 0.5 );

		// 7. setPolygon
		shape.setShapeType( 'STAR' ).setPolygon( 7, 0.38 );
		assertClose( u.shapeType.value, SDF_SHAPE_TYPES.STAR );
		assertClose( u.polygonSides.value, 7 );
		assertClose( u.innerRadiusRatio.value, 0.38 );

		// 8. setClipReveal across all 5 directions + clamping
		shape.setClipReveal( 0.4, 'left-to-right' );
		assertClose( u.clipBounds.value.x, 0 );
		assertClose( u.clipBounds.value.y, 0 );
		assertClose( u.clipBounds.value.z, 0.4 );
		assertClose( u.clipBounds.value.w, 1 );

		shape.setClipReveal( 0.3, 'right-to-left' );
		assertClose( u.clipBounds.value.x, 0.7 );
		assertClose( u.clipBounds.value.y, 0 );
		assertClose( u.clipBounds.value.z, 1 );
		assertClose( u.clipBounds.value.w, 1 );

		shape.setClipReveal( 0.6, 'bottom-to-top' );
		assertClose( u.clipBounds.value.x, 0 );
		assertClose( u.clipBounds.value.y, 0 );
		assertClose( u.clipBounds.value.z, 1 );
		assertClose( u.clipBounds.value.w, 0.6 );

		shape.setClipReveal( 0.25, 'top-to-bottom' );
		assertClose( u.clipBounds.value.x, 0 );
		assertClose( u.clipBounds.value.y, 0.75 );
		assertClose( u.clipBounds.value.z, 1 );
		assertClose( u.clipBounds.value.w, 1 );

		shape.setClipReveal( 0.5, 'center-out' );
		assertClose( u.clipBounds.value.x, 0.25 );
		assertClose( u.clipBounds.value.y, 0.25 );
		assertClose( u.clipBounds.value.z, 0.75 );
		assertClose( u.clipBounds.value.w, 0.75 );

		shape.setClipReveal( 2.0, 'left-to-right' ); // clamps to 1
		assertClose( u.clipBounds.value.z, 1 );

		assert.throws( () => shape.setClipReveal( 0.5, 'diagonal-spin' ), /Unknown clip reveal direction/ );

		// 9. setOpacity with clamping
		shape.setOpacity( 0.65 );
		assertClose( u.opacity.value, 0.65 );
		shape.setOpacity( - 0.5 );
		assertClose( u.opacity.value, 0 );
		shape.setOpacity( 1.8 );
		assertClose( u.opacity.value, 1 );

		// Confirm ZERO geometry reallocation and ZERO shader rebuild!
		assert.strictEqual( shape.geometry, initialGeo, 'geometry reference must remain identical (zero reallocation)' );
		assert.strictEqual( shape.geometry.attributes.position.array, initialPosArray, 'vertex buffer array must be updated in-place' );
		assert.strictEqual( shape.material, initialMat, 'material reference must remain identical' );
		assert.strictEqual( shape.material.version, initialMatVersion, 'material.version must not increment (zero shader rebuild)' );

		shape.dispose();

	} );

	it( 'dispose() releases geometry and material cleanly and tolerates repeated calls', () => {

		const shape = new SDFShape2D( { type: 'CIRCLE', width: 100, height: 100 } );

		let geoDisposed = 0;
		let matDisposed = 0;

		const origGeoDispose = shape.geometry.dispose.bind( shape.geometry );
		const origMatDispose = shape.material.dispose.bind( shape.material );

		shape.geometry.dispose = () => {

			geoDisposed ++;
			origGeoDispose();

		};

		shape.material.dispose = () => {

			matDisposed ++;
			origMatDispose();

		};

		shape.dispose();
		assert.strictEqual( geoDisposed, 1 );
		assert.strictEqual( matDisposed, 1 );

		assert.doesNotThrow( () => shape.dispose() );

	} );

} );
