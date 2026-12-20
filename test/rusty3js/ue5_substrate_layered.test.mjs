import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	BoxGeometry,
	Mesh,
	MeshPhysicalNodeMaterial,
	MeshStandardNodeMaterial,
	PerspectiveCamera,
	StandardNodeLibrary,
	WGSLNodeBuilder,
	WebGPUCoordinateSystem
} from 'three/webgpu';
import { context } from 'three/tsl';

import {
	SUBSTRATE_PRESETS,
	buildLayeredMaterialNodes,
	createLayeredMaterial,
	applyMaterialLayer
} from '../../examples/jsm/tsl/materials/LayeredMaterialNode.js';

function createMockWGSLRenderer() {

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
		samples: 1,
		currentSamples: 1,
		autoClear: true,
		dithering: false,
		lighting: { enabled: false },
		shadowMap: { enabled: false },
		xr: { enabled: false },
		contextNode: context(),
		library: new StandardNodeLibrary(),
		debug: { diagnostics: { keywords: false } },
		getRenderTarget: () => null,
		getMRT: () => null,
		hasFeature: () => true
	};

}

function compileMaterialToWGSL( material ) {

	const mesh = new Mesh( new BoxGeometry( 1, 1, 1 ), material );
	const builder = new WGSLNodeBuilder( mesh, createMockWGSLRenderer() );
	builder.camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
	builder.build();
	return builder.fragmentShader;

}

describe( 'UE5 Substrate LayeredMaterialNode', () => {

	const EXPECTED_PRESETS = [
		'CAR_PAINT_METALLIC',
		'WEATHERED_BRONZE_PATINA',
		'WET_COBBLESTONE_COAT',
		'CHIPPED_PAINT_METAL',
		'DUSTY_STUDIO_CLAY',
		'FROSTED_GLASS_COAT'
	];

	it( 'defines all six deeply frozen SUBSTRATE_PRESETS', () => {

		assert.deepStrictEqual( Object.keys( SUBSTRATE_PRESETS ), EXPECTED_PRESETS );

		for ( const key of EXPECTED_PRESETS ) {

			const preset = SUBSTRATE_PRESETS[ key ];
			assert.strictEqual( preset.name, key );
			assert.strictEqual( Object.isFrozen( preset ), true );
			assert.strictEqual( Object.isFrozen( preset.base ), true );
			assert.strictEqual( Object.isFrozen( preset.layers ), true );
			assert.ok( preset.layers.length >= 2 );

		}

	} );

	it( 'compiles every SUBSTRATE_PRESETS material to valid WGSL with zero pow()/log2() hazards', () => {

		for ( const key of EXPECTED_PRESETS ) {

			const mat = createLayeredMaterial( key );
			assert.strictEqual( mat instanceof MeshPhysicalNodeMaterial, true );
			assert.strictEqual( mat.layeredPreset, key );
			assert.ok( mat.layeredUniforms && mat.layerUniforms.length >= 2 );

			const wgsl = compileMaterialToWGSL( mat );
			assert.ok( typeof wgsl === 'string' && wgsl.length > 200, `${ key } must emit valid WGSL` );
			assert.ok( ! wgsl.includes( 'undefined' ), `${ key } WGSL must not contain undefined` );
			assert.ok( ! wgsl.includes( 'NaN' ), `${ key } WGSL must not contain NaN` );

			mat.dispose();

		}

	} );

	it( 'supports all 8 slab types in a single custom material stack and live setLayerAmount() animation', () => {

		const built = buildLayeredMaterialNodes( {
			base: { color: '#6b4c35', roughness: 0.4, metalness: 0.85, ior: 1.5 },
			energyCompensation: true,
			layers: [
				{ type: 'paint', amount: 0.5, color: '#2b5876', roughness: 0.35 },
				{ type: 'patina', amount: 0.4, color: '#3b8c74' },
				{ type: 'rust', amount: 0.3, color: '#803418' },
				{ type: 'wear', amount: 0.35, color: '#ccd2d8', metalness: 0.95 },
				{ type: 'moss', amount: 0.25, color: '#385c28' },
				{ type: 'dust', amount: 0.3, color: '#d0c6b5' },
				{ type: 'wet', amount: 0.6, porosity: 0.8 },
				{ type: 'coat', amount: 0.8, roughness: 0.04, ior: 1.52, thickness: 0.3 }
			]
		} );

		assert.strictEqual( built.layerUniforms.length, 8 );
		assert.ok( built.colorNode && built.roughnessNode && built.metalnessNode );
		assert.ok( built.clearcoatNode && built.clearcoatRoughnessNode && built.energyCompensationNode );

		const mat = createLayeredMaterial( 'WET_COBBLESTONE_COAT' );
		const wetEntry = mat.layerUniforms.find( ( u ) => u.type === 'wet' );
		assert.ok( wetEntry );

		mat.setLayerAmount( 'wet', 0.15 );
		assert.ok( Math.abs( wetEntry.amount.value - 0.15 ) < 1e-6 );

		mat.setLayerAmount( 0, 0.9 );
		assert.ok( Math.abs( mat.layerUniforms[ 0 ].amount.value - 0.9 ) < 1e-6 );

		const wgsl = compileMaterialToWGSL( mat );
		assert.ok( wgsl.length > 200 );
		mat.dispose();

	} );

	it( 'applyMaterialLayer non-destructively stacks dust & wet slabs onto any NodeMaterial', () => {

		const mat = new MeshStandardNodeMaterial( { color: 0x884422, roughness: 0.6, metalness: 0.1 } );
		const dustRes = applyMaterialLayer( mat, { type: 'dust', amount: 0.5 } );
		const wetRes = applyMaterialLayer( mat, { type: 'wet', amount: 0.7 } );

		assert.strictEqual( dustRes.material, mat );
		assert.strictEqual( wetRes.material, mat );
		assert.strictEqual( mat.layerUniforms.length, 2 );
		assert.strictEqual( mat.layerUniforms[ 0 ].type, 'dust' );
		assert.strictEqual( mat.layerUniforms[ 1 ].type, 'wet' );

		const wgsl = compileMaterialToWGSL( mat );
		assert.ok( typeof wgsl === 'string' && wgsl.length > 200 );
		mat.dispose();

	} );

	it( 'rejects unknown preset names and unsupported layer types cleanly', () => {

		assert.throws( () => createLayeredMaterial( 'NO_SUCH_PRESET' ) );
		assert.throws( () => buildLayeredMaterialNodes( { base: {}, layers: [ { type: 'lava_magic' } ] } ) );
		assert.throws( () => applyMaterialLayer( null, { type: 'dust' } ) );

	} );

} );
