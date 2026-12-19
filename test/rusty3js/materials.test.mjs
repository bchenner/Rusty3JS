import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	BoxGeometry,
	Color,
	Group,
	Mesh,
	MeshPhysicalMaterial,
	MeshPhysicalNodeMaterial,
	MeshStandardMaterial,
	PerspectiveCamera,
	Scene,
	WebGPUCoordinateSystem,
	WGSLNodeBuilder
} from 'three/webgpu';
import { positionWorld, vec4 } from 'three/tsl';

import { generateCode } from '../unit/tsl/code.js';

import {
	proceduralHash3,
	proceduralNoise3D,
	proceduralFbm3D,
	proceduralVoronoi3D,
	worldSpaceUVScale,
	brushedMetalNodes,
	architecturalPlasterNodes,
	polishedConcreteNodes,
	woodPlankNodes,
	ceramicTileNodes,
	fabricWeaveNodes,
	asphaltPuddleNodes,
	weatheredPaintNodes
} from '../../examples/jsm/tsl/materials/ProceduralPBRNodes.js';

import {
	STUDIO_MATERIAL_PRESETS,
	listStudioMaterials,
	createStudioMaterial,
	applyStudioMaterialsByRole
} from '../../examples/jsm/cine/MaterialLibrary.js';

import { computeCurvatureAttribute } from '../../examples/jsm/tsl/stylized/CurvatureMask.js';
import { fromGreyboxJSON } from '../../examples/jsm/scene/GreyboxSetAdapter.js';
import * as CineWebGPUBarrel from '../../examples/jsm/cine/CineWebGPU.js';
import * as CineBarrel from '../../examples/jsm/cine/Cine.js';

const EXPECTED_PRESETS = [
	'ASPHALT_WET',
	'BRUSHED_GOLD',
	'BRUSHED_STEEL',
	'CONCRETE_STUDIO',
	'FABRIC_VELVET',
	'FROSTED_GLASS',
	'NEON_LIGHT_BAR',
	'PLASTER_COOL',
	'PLASTER_WARM',
	'STUDIO_SKIN',
	'TILE_CERAMIC',
	'WEATHERED_METAL',
	'WOOD_OAK',
	'WOOD_WALNUT'
];

function createWGSLRenderer() {

	return {
		backend: {
			isWebGPUBackend: true,
			compatibilityMode: false,
			utils: {
				getTextureSampleData: () => ( { primarySamples: 1 } )
			}
		},
		coordinateSystem: WebGPUCoordinateSystem,
		reversedDepthBuffer: false,
		debug: { diagnostics: { keywords: false } }
	};

}

function assertClose( actual, expected, eps = 1e-5, message ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, eps=${ eps }`
	);

}

describe( 'Rusty3JS Studio Material Library', () => {

	it( 'lists all 14 sorted studio presets and freezes STUDIO_MATERIAL_PRESETS deeply', () => {

		const listed = listStudioMaterials();
		assert.deepStrictEqual( listed, EXPECTED_PRESETS );
		assert.strictEqual( listed.length, 14 );

		// Mutating returned array must not affect subsequent calls
		listed.push( 'MUTATED' );
		assert.strictEqual( listStudioMaterials().length, 14 );

		assert.strictEqual( Object.isFrozen( STUDIO_MATERIAL_PRESETS ), true );

		for ( const key of EXPECTED_PRESETS ) {

			const preset = STUDIO_MATERIAL_PRESETS[ key ];
			assert.ok( preset, `Missing preset ${ key }` );
			assert.strictEqual( preset.name, key );
			assert.strictEqual( Object.isFrozen( preset ), true );
			assert.strictEqual( Object.isFrozen( preset.proceduralOptions ), true );

		}

	} );

	it( 'creates all 14 presets cleanly in both webgpu and webgl/standard modes', () => {

		for ( const key of EXPECTED_PRESETS ) {

			const preset = STUDIO_MATERIAL_PRESETS[ key ];

			// 1. Default WebGPU procedural node material
			const gpuMat = createStudioMaterial( key );
			assert.ok( gpuMat instanceof MeshPhysicalNodeMaterial, `${ key } webgpu must return MeshPhysicalNodeMaterial` );
			assert.strictEqual( gpuMat.name, `Rusty3JS_${ key }` );
			assert.strictEqual( gpuMat.userData.rusty3jsMaterialPreset, key );
			assert.strictEqual( gpuMat.userData.rusty3jsRendererType, 'webgpu' );
			assert.ok( gpuMat.colorNode && gpuMat.colorNode.isNode, `${ key } must attach colorNode` );
			assert.ok( gpuMat.roughnessNode && gpuMat.roughnessNode.isNode, `${ key } must attach roughnessNode` );
			assertClose( gpuMat.roughness, preset.roughness );
			assertClose( gpuMat.metalness, preset.metalness );

			// 2. WebGL calibrated fallback material
			const glMat = createStudioMaterial( key, { rendererType: 'webgl' } );
			assert.ok( glMat instanceof MeshPhysicalMaterial, `${ key } webgl must return MeshPhysicalMaterial` );
			assert.strictEqual( glMat.isMeshPhysicalNodeMaterial, undefined );
			assert.strictEqual( glMat.name, `Rusty3JS_${ key }` );
			assert.strictEqual( glMat.userData.rusty3jsMaterialPreset, key );
			assert.strictEqual( glMat.userData.rusty3jsRendererType, 'webgl' );
			assert.strictEqual( glMat.color.getHex(), new Color( preset.color ).getHex() );
			assertClose( glMat.roughness, preset.roughness );
			assertClose( glMat.metalness, preset.metalness );

			gpuMat.dispose();
			glMat.dispose();

		}

		// Verify signature physical properties on hero presets
		const steel = createStudioMaterial( 'BRUSHED_STEEL' );
		assert.ok( steel.metalnessNode && steel.metalnessNode.isNode );
		assert.ok( steel.metalness >= 0.9 );
		assert.ok( steel.anisotropy > 0.5 );

		const weathered = createStudioMaterial( 'WEATHERED_METAL' );
		assert.ok( weathered.metalnessNode && weathered.metalnessNode.isNode );

		const velvet = createStudioMaterial( 'FABRIC_VELVET' );
		assert.ok( velvet.sheen >= 0.8 );

		const neon = createStudioMaterial( 'NEON_LIGHT_BAR' );
		assert.ok( neon.emissiveNode && neon.emissiveNode.isNode );
		assert.ok( neon.emissiveIntensity >= 4.0 );

		const glass = createStudioMaterial( 'FROSTED_GLASS' );
		assert.ok( glass.transmission >= 0.8 );
		assertClose( glass.ior, 1.52 );

		const skin = createStudioMaterial( 'STUDIO_SKIN' );
		assert.strictEqual( skin.userData.sssProfile, 'SKIN' );
		assert.strictEqual( skin.userData.sssEnabled, true );

		// mode: 'standard' alias resolves to webgl MeshPhysicalMaterial
		const standardMat = createStudioMaterial( 'WOOD_OAK', { mode: 'standard' } );
		assert.ok( standardMat instanceof MeshPhysicalMaterial );
		assert.strictEqual( standardMat.userData.rusty3jsRendererType, 'webgl' );

		steel.dispose();
		weathered.dispose();
		velvet.dispose();
		neon.dispose();
		glass.dispose();
		skin.dispose();
		standardMat.dispose();

	} );

	it( 'supports case-insensitive names, overrides, and throws descriptive errors for invalid inputs', () => {

		const customGpu = createStudioMaterial( '  wood_oak  ', {
			color: '#cc8844',
			roughness: 0.31,
			metalness: 0.05,
			scale: 2.25
		} );
		assert.strictEqual( customGpu.userData.rusty3jsMaterialPreset, 'WOOD_OAK' );
		assert.strictEqual( customGpu.color.getHex(), new Color( '#cc8844' ).getHex() );
		assertClose( customGpu.roughness, 0.31 );
		assertClose( customGpu.metalness, 0.05 );
		assertClose( customGpu.userData.rusty3jsMaterialScale, 2.25 );

		const customNeon = createStudioMaterial( 'neon_light_bar', {
			color: 0xff2288,
			emissiveIntensity: 9.5,
			rendererType: 'webgl'
		} );
		assert.strictEqual( customNeon.emissive.getHex(), 0xff2288 );
		assertClose( customNeon.emissiveIntensity, 9.5 );

		const customCurv = createStudioMaterial( 'weathered_metal', { useCurvature: true } );
		assert.ok( customCurv.colorNode && customCurv.colorNode.isNode );
		assert.ok( customCurv.metalnessNode && customCurv.metalnessNode.isNode );

		assert.throws( () => createStudioMaterial( 'NON_EXISTENT_MATERIAL' ), /Unknown studio material preset/ );
		assert.throws( () => createStudioMaterial( '' ), /non-empty string/ );
		assert.throws( () => createStudioMaterial( null ), /non-empty string/ );
		assert.throws( () => createStudioMaterial( 'PLASTER_WARM', { rendererType: 'vulkan' } ), /Unknown rendererType/ );

		customGpu.dispose();
		customNeon.dispose();
		customCurv.dispose();

	} );

	it( 'applyStudioMaterialsByRole dresses a greybox room hierarchy and shares one material per preset', () => {

		const room = new Group();
		room.name = 'greybox_gallery';

		const boxGeo = new BoxGeometry( 1, 1, 1 );
		const baseMat = new MeshStandardMaterial( { color: 0x808080 } );

		const makeBlock = ( name, role ) => {

			const mesh = new Mesh( boxGeo, baseMat );
			mesh.name = name;

			if ( role ) mesh.userData.role = role;

			room.add( mesh );
			return mesh;

		};

		const floor = makeBlock( 'floor_main' );
		const wallNorth = makeBlock( 'Wall_North' );
		const wallSouth = makeBlock( 'wall_south' );
		const wallEast = makeBlock( 'wall_east' );
		const ceiling = makeBlock( 'ceiling_panel' );
		const table = makeBlock( 'hero_table' );
		const pillarA = makeBlock( 'pillar_01' );
		const pillarB = makeBlock( 'column_02' );
		const windowMesh = makeBlock( 'skylight_pane', 'window' );
		const neon = makeBlock( 'NEON_SIGN_BAR' );
		const untouched = makeBlock( 'mystery_prop_01' );

		const result = applyStudioMaterialsByRole(
			room,
			{
				floor: 'WOOD_OAK',
				wall: 'PLASTER_WARM',
				ceiling: 'PLASTER_COOL',
				table: { preset: 'WOOD_WALNUT', scale: 1.5 },
				'/pillar|column/i': 'CONCRETE_STUDIO',
				window: 'FROSTED_GLASS',
				neon: 'NEON_LIGHT_BAR'
			},
			{ rendererType: 'webgpu' }
		);

		assert.strictEqual( result.assignedCount, 10 );
		assert.strictEqual( result.materials.size, 7 );

		// Walls must share the exact same PLASTER_WARM instance
		assert.strictEqual( wallNorth.material, wallSouth.material );
		assert.strictEqual( wallNorth.material, wallEast.material );
		assert.strictEqual( wallNorth.material.userData.rusty3jsMaterialPreset, 'PLASTER_WARM' );

		// Both regex-matched pillar & column must share one CONCRETE_STUDIO instance
		assert.strictEqual( pillarA.material, pillarB.material );
		assert.strictEqual( pillarA.material.userData.rusty3jsMaterialPreset, 'CONCRETE_STUDIO' );

		// Distinct roles receive expected presets and per-role overrides
		assert.strictEqual( floor.material.userData.rusty3jsMaterialPreset, 'WOOD_OAK' );
		assert.strictEqual( ceiling.material.userData.rusty3jsMaterialPreset, 'PLASTER_COOL' );
		assert.strictEqual( table.material.userData.rusty3jsMaterialPreset, 'WOOD_WALNUT' );
		assertClose( table.material.userData.rusty3jsMaterialScale, 1.5 );
		assert.strictEqual( windowMesh.material.userData.rusty3jsMaterialPreset, 'FROSTED_GLASS' );
		assert.strictEqual( neon.material.userData.rusty3jsMaterialPreset, 'NEON_LIGHT_BAR' );

		// Unmatched prop keeps its original material untouched
		assert.strictEqual( untouched.material, baseMat );

		// Map with RegExp keys and webgl fallback mode
		const regexResult = applyStudioMaterialsByRole(
			room,
			new Map( [
				[ /^wall_/i, 'PLASTER_COOL' ],
				[ /prop/i, 'BRUSHED_GOLD' ]
			] ),
			{ rendererType: 'webgl' }
		);
		assert.strictEqual( regexResult.assignedCount, 4 );
		assert.ok( wallNorth.material instanceof MeshPhysicalMaterial );
		assert.strictEqual( wallNorth.material, wallSouth.material );
		assert.strictEqual( untouched.material.userData.rusty3jsMaterialPreset, 'BRUSHED_GOLD' );

		// Also verify one-line dressing of a real GreyboxSetAdapter room
		const { group: greyboxRoom } = fromGreyboxJSON( {
			name: 'loft_studio',
			blocks: [
				{ name: 'floor', pos: [ 0, 0, 0 ], size: [ 8, 8, 0.1 ] },
				{ name: 'wall_back', pos: [ 0, 4, 0 ], size: [ 8, 0.2, 3.5 ] },
				{ name: 'wall_left', pos: [ - 4, 0, 0 ], size: [ 0.2, 8, 3.5 ] },
				{ name: 'work_table', pos: [ 0, 0, 0 ], size: [ 2, 1, 0.75 ] }
			]
		} );

		const greyboxRes = applyStudioMaterialsByRole( greyboxRoom, undefined, { rendererType: 'webgpu' } );
		assert.strictEqual( greyboxRes.assignedCount, 4 );

		const gbWalls = [];
		greyboxRoom.traverse( ( o ) => {

			if ( o.isMesh && o.name.startsWith( 'wall_' ) ) gbWalls.push( o );

		} );
		assert.strictEqual( gbWalls.length, 2 );
		assert.strictEqual( gbWalls[ 0 ].material, gbWalls[ 1 ].material );
		assert.strictEqual( gbWalls[ 0 ].material.userData.rusty3jsMaterialPreset, 'PLASTER_WARM' );

		// Clean up
		boxGeo.dispose();
		baseMat.dispose();
		for ( const m of result.materials.values() ) m.dispose();
		for ( const m of regexResult.materials.values() ) m.dispose();
		for ( const m of greyboxRes.materials.values() ) m.dispose();

	} );

	it( 're-exports studio material API from CineWebGPU without polluting WebGL-safe Cine barrel', () => {

		assert.strictEqual( CineWebGPUBarrel.STUDIO_MATERIAL_PRESETS, STUDIO_MATERIAL_PRESETS );
		assert.strictEqual( CineWebGPUBarrel.listStudioMaterials, listStudioMaterials );
		assert.strictEqual( CineWebGPUBarrel.createStudioMaterial, createStudioMaterial );
		assert.strictEqual( CineWebGPUBarrel.applyStudioMaterialsByRole, applyStudioMaterialsByRole );

		// Cine.js must stay WebGL-bundle safe and not re-export WebGPU MaterialLibrary
		assert.strictEqual( CineBarrel.createStudioMaterial, undefined );

	} );

} );

describe( 'Rusty3JS ProceduralPBRNodes WGSL Compilation', () => {

	it( 'compiles core 3D procedural noise primitives cleanly to WGSL', () => {

		const renderer = createWGSLRenderer();

		const wgslHash = generateCode( () => proceduralHash3( positionWorld ), 'wgsl', renderer );
		assert.ok( wgslHash.includes( '0.1031' ), 'proceduralHash3 WGSL contains deterministic hash constant' );

		const wgslNoise = generateCode( () => proceduralNoise3D( positionWorld ), 'wgsl', renderer );
		assert.ok( wgslNoise.includes( 'floor(' ) && wgslNoise.includes( 'mix(' ), 'proceduralNoise3D WGSL contains trilinear interpolation' );

		const wgslFbm = generateCode( () => proceduralFbm3D( positionWorld, 5 ), 'wgsl', renderer );
		assert.ok( wgslFbm.includes( 'for (' ) && wgslFbm.includes( '2.03' ), 'proceduralFbm3D WGSL contains octave loop' );

		const wgslVoronoi = generateCode( () => proceduralVoronoi3D( positionWorld ), 'wgsl', renderer );
		assert.ok( wgslVoronoi.includes( 'for (' ) && wgslVoronoi.includes( 'sqrt(' ), 'proceduralVoronoi3D WGSL contains 3x3x3 cell loop and sqrt' );

		const wgslScaled = generateCode( () => worldSpaceUVScale( 2.5 ), 'wgsl', renderer );
		assert.ok( wgslScaled.length > 20, 'worldSpaceUVScale compiles cleanly to WGSL' );

	} );

	it( 'compiles every procedural PBR node graph to valid WGSL', () => {

		const renderer = createWGSLRenderer();

		const graphs = [
			[ 'brushedMetalNodes', () => {

				const n = brushedMetalNodes( { baseColor: 0xc8cfd6, roughness: 0.24, metalness: 0.94 } );
				return vec4( n.colorNode, n.roughnessNode.add( n.metalnessNode ) );

			} ],
			[ 'architecturalPlasterNodes', () => {

				const n = architecturalPlasterNodes( { baseColor: 0xe6dcd0, roughness: 0.84, variation: 0.08, scale: 2.5 } );
				return vec4( n.colorNode, n.roughnessNode );

			} ],
			[ 'polishedConcreteNodes', () => {

				const n = polishedConcreteNodes( { baseColor: 0x878b90, roughness: 0.42, variation: 0.18, scale: 1.6 } );
				return vec4( n.colorNode, n.roughnessNode );

			} ],
			[ 'woodPlankNodes', () => {

				const n = woodPlankNodes( { baseColor: 0xa67c52, grainColor: 0x6b4728, plankWidth: 0.22, plankLength: 1.4 } );
				return vec4( n.colorNode, n.roughnessNode );

			} ],
			[ 'ceramicTileNodes', () => {

				const n = ceramicTileNodes( { tileColor: 0xd8d5ce, groutColor: 0x6c6a66, tileSize: 0.4, groutWidth: 0.025 } );
				return vec4( n.colorNode, n.roughnessNode );

			} ],
			[ 'fabricWeaveNodes', () => {

				const n = fabricWeaveNodes( { baseColor: 0x5c2434, threadScale: 45, roughness: 0.88 } );
				return vec4( n.colorNode, n.roughnessNode );

			} ],
			[ 'asphaltPuddleNodes', () => {

				const n = asphaltPuddleNodes( { baseColor: 0x26282c, wetness: 0.45, puddleScale: 0.45 } );
				return vec4( n.colorNode, n.roughnessNode );

			} ],
			[ 'weatheredPaintNodes (noise fallback)', () => {

				const n = weatheredPaintNodes( { paintColor: 0x4c606c, underColor: 0xa4acb4, useCurvature: false } );
				return vec4( n.colorNode, n.roughnessNode.add( n.metalnessNode ) );

			} ]
		];

		for ( const [ label, factory ] of graphs ) {

			const wgsl = generateCode( factory, 'wgsl', renderer );
			assert.ok( typeof wgsl === 'string' && wgsl.length > 100, `${ label } should emit substantial WGSL` );
			assert.ok( ! wgsl.includes( 'undefined' ), `${ label } WGSL must not contain undefined` );
			assert.ok( ! wgsl.includes( 'NaN' ), `${ label } WGSL must not contain NaN` );

		}

	} );

	it( 'compiles every WebGPU studio preset node graph and curvature-enabled weatheredPaintNodes to WGSL', () => {

		const renderer = createWGSLRenderer();

		for ( const key of EXPECTED_PRESETS ) {

			const mat = createStudioMaterial( key, { rendererType: 'webgpu' } );

			const wgsl = generateCode( () => {

				let rgb = mat.colorNode;
				if ( mat.emissiveNode ) rgb = rgb.add( mat.emissiveNode );

				let alpha = mat.roughnessNode;
				if ( mat.metalnessNode ) alpha = alpha.add( mat.metalnessNode );

				return vec4( rgb, alpha );

			}, 'wgsl', renderer );

			assert.ok( wgsl.length > 80, `Preset ${ key } should compile to non-empty WGSL` );
			assert.ok( ! wgsl.includes( 'undefined' ) && ! wgsl.includes( 'NaN' ), `Preset ${ key } WGSL must be clean` );

			mat.dispose();

		}

		// Verify curvature-driven weatheredPaintNodes compiles clean WGSL with aCurvature binding
		const box = new BoxGeometry( 1, 1, 1 );
		computeCurvatureAttribute( box );
		const curvMat = createStudioMaterial( 'WEATHERED_METAL', { useCurvature: true } );
		const mesh = new Mesh( box, curvMat );
		const cam = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
		cam.updateMatrixWorld( true );
		const scene = new Scene();
		scene.add( mesh );

		const curvBuilder = new WGSLNodeBuilder( mesh, renderer, scene );
		curvBuilder.camera = cam;
		curvBuilder.scene = scene;
		curvBuilder.material = curvMat;
		curvBuilder.setShaderStage( 'fragment' );
		curvBuilder.context.setupNormal = () => positionWorld;

		const curvFlow = curvBuilder.flowStagesNode( vec4( curvMat.colorNode, curvMat.roughnessNode.add( curvMat.metalnessNode ) ) );
		const curvCode = curvBuilder.getCodes( 'fragment' ) + curvFlow.code;

		assert.ok( curvCode.length > 200, 'Curvature weatheredPaintNodes should emit substantial WGSL' );
		assert.ok( ! curvCode.includes( 'undefined' ) && ! curvCode.includes( 'NaN' ) );
		assert.ok( curvBuilder.attributes.some( ( attr ) => attr.name === 'aCurvature' ), 'WGSL builder must bind aCurvature vertex attribute' );

		box.dispose();
		curvMat.dispose();

	} );

} );
