import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import {
	BoxGeometry,
	DataTexture,
	DoubleSide,
	FrontSide,
	Mesh,
	MeshBasicMaterial,
	MeshBasicNodeMaterial,
	MeshStandardMaterial,
	PerspectiveCamera,
	PlaneGeometry,
	RGBAFormat,
	StandardNodeLibrary,
	UnsignedByteType,
	WGSLNodeBuilder,
	WebGPUCoordinateSystem
} from 'three/webgpu';
import { context, texture } from 'three/tsl';

import { initRustyWasm } from '../../examples/jsm/wasm/RustyWasmCore.js';

// Pillar 1: Action VFX, Voronoi Destruction, Fluids & Volumetric Fire
import {
	FRACTURE_PATTERNS,
	generateVoronoiSeeds,
	fractureBoxVoronoi,
	FracturedBody,
	ACTION_VFX_PRESETS,
	ActionVFXRig,
	FLUID_PRESETS,
	FluidSmokeGrid,
	PhysicsWorld
} from '../../examples/jsm/fx/FX.js';
import {
	FIRE_SMOKE_PRESETS,
	volumetricFireSmokeMaterial,
	VolumetricFireEmitter,
	HAIR_SHADER_PRESETS,
	EYE_SHADER_PRESETS,
	createAnisotropicHairMaterial,
	createExpressiveEyeMaterial,
	buildExpressiveEyePair,
	BLEND_MODES,
	SPLIT_LAYOUTS,
	blendLayersNode,
	chromaKeyDespillNode,
	multiPanelCompositeNode,
	VideoCompositorNode,
	videoCompositor,
	createHoldoutMaterial,
	ShadowCatcherCompositeNode,
	shadowCatcherCompositeNode,
	ShadowCatcherStage
} from '../../examples/jsm/cine/CineWebGPU.js';

// Pillar 2: Hero Character Hair, MeshDeformer & Botanical Trees
import {
	HAIR_STYLES,
	buildHairStrandGeometry,
	StylizedHairRig,
	buildStylizedHair,
	DEFORM_MODES,
	Lattice3D,
	MeshDeformer,
	HERO_ARCHETYPES,
	OUTFIT_PRESETS,
	ACCESSORY_PRESETS,
	buildSculptedHead,
	buildLayeredOutfit,
	buildAccessory,
	buildHeroCharacter,
	VRM_HUMANOID_BONES,
	VRM_EXPRESSION_MAP,
	parseVRMExtensions,
	createVRMCharacterHandle,
	upgradeVRMHairMaterials,
	LipSyncTrack
} from '../../examples/jsm/animation/Animation.js';
import {
	BOTANICAL_TREE_PRESETS,
	buildBotanicalTree,
	computeColorStats,
	matchFrameColor,
	parseSplatBuffer,
	parseGaussianPly,
	createProceduralSplatScene,
	GaussianSplatCloud,
	PARALLAX_CAMERA_MOVES,
	synthesizeProceduralDepthMap,
	DepthParallaxStage,
	WORLD_KIT_THEMES,
	buildWorldKitProp,
	listWorldKitProps,
	SMART_MATERIAL_PRESETS,
	applySmartMaterialToMesh,
	DECAL_PRESETS,
	createDecalTexture,
	StudioDecalProjector
} from '../../examples/jsm/scene/Scene.js';

// Pillar 3 & 5: Roto Masks & Solid Extruded 3D Text
import {
	MASK_SHAPE_PRESETS,
	evaluateCubicBezier2D,
	sampleClosedMaskContour,
	createPresetMaskKnots,
	BezierMask2D
} from '../../examples/jsm/2d/TwoD.js';
import {
	TEXT_3D_MATERIALS,
	TEXT_3D_ANIMATIONS,
	buildGlyphGeometry,
	ExtrudedText3D
} from '../../examples/jsm/mograph/MoGraph.js';

// Pillar 6: Visual Regression QA & Spatial Audio Mixer
import {
	DEFAULT_REGRESSION_THRESHOLDS,
	compareFrameRegression,
	evaluateVisualRegressionSuite,
	formatRegressionConsoleTable,
	formatRegressionHTMLReport,
	ATTENUATION_MODELS,
	computeSpatialGains,
	mixSpatialAudioScene
} from '../../examples/jsm/offline/Offline.js';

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

function compileNodeToWGSL( colorNode ) {

	const mat = new MeshBasicNodeMaterial();
	mat.colorNode = colorNode;
	const mesh = new Mesh( new PlaneGeometry( 2, 2 ), mat );
	const builder = new WGSLNodeBuilder( mesh, createMockWGSLRenderer() );
	builder.camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
	builder.build();
	return builder.fragmentShader;

}

function makeDummyTexture( r, g, b, a = 255 ) {

	const data = new Uint8Array( 4 * 4 * 4 );

	for ( let i = 0; i < 16; i ++ ) {

		data[ i * 4 ] = r;
		data[ i * 4 + 1 ] = g;
		data[ i * 4 + 2 ] = b;
		data[ i * 4 + 3 ] = a;

	}

	const tex = new DataTexture( data, 4, 4, RGBAFormat, UnsignedByteType );
	tex.needsUpdate = true;
	return tex;

}

function writeMinimalPNG( filePath, width, height, rgba ) {

	const crcTable = new Uint32Array( 256 );

	for ( let n = 0; n < 256; n ++ ) {

		let c = n;

		for ( let k = 0; k < 8; k ++ ) {

			c = ( c & 1 ) ? ( 0xedb88320 ^ ( c >>> 1 ) ) : ( c >>> 1 );

		}

		crcTable[ n ] = c >>> 0;

	}

	function crc32( buf ) {

		let c = 0xffffffff;

		for ( let i = 0; i < buf.length; i ++ ) {

			c = crcTable[ ( c ^ buf[ i ] ) & 0xff ] ^ ( c >>> 8 );

		}

		return ( c ^ 0xffffffff ) >>> 0;

	}

	function chunk( type, data ) {

		const len = Buffer.alloc( 4 );
		len.writeUInt32BE( data.length, 0 );
		const t = Buffer.from( type, 'ascii' );
		const crc = Buffer.alloc( 4 );
		crc.writeUInt32BE( crc32( Buffer.concat( [ t, data ] ) ), 0 );
		return Buffer.concat( [ len, t, data, crc ] );

	}

	const ihdr = Buffer.alloc( 13 );
	ihdr.writeUInt32BE( width, 0 );
	ihdr.writeUInt32BE( height, 4 );
	ihdr[ 8 ] = 8;
	ihdr[ 9 ] = 6;
	ihdr[ 10 ] = 0;
	ihdr[ 11 ] = 0;
	ihdr[ 12 ] = 0;

	const raw = Buffer.alloc( height * ( 1 + width * 4 ) );

	for ( let y = 0; y < height; y ++ ) {

		const rowOff = y * ( 1 + width * 4 );
		raw[ rowOff ] = 0;
		Buffer.from( rgba.buffer, rgba.byteOffset + y * width * 4, width * 4 ).copy( raw, rowOff + 1 );

	}

	const idat = zlib.deflateSync( raw );
	const png = Buffer.concat( [
		Buffer.from( [ 137, 80, 78, 71, 13, 10, 26, 10 ] ),
		chunk( 'IHDR', ihdr ),
		chunk( 'IDAT', idat ),
		chunk( 'IEND', Buffer.alloc( 0 ) )
	] );
	fs.writeFileSync( filePath, png );

}

function maskCoverage( rgba ) {

	let sum = 0;

	for ( let i = 0; i < rgba.length; i += 4 ) sum += rgba[ i ] / 255;

	return sum / ( rgba.length / 4 );

}

describe( 'Rusty3JS v0.8.0 Complete Studio Pipeline Pillars', () => {

	it( 'Pillar 1: VoronoiFracture, ActionVFXRig, FluidSmokeGrid, and VolumetricFireSmokeNode', async () => {

		await initRustyWasm();

		// VoronoiFracture patterns + FracturedBody pure-time determinism + PhysicsWorld hook
		assert.equal( Object.keys( FRACTURE_PATTERNS ).length, 5 );

		for ( const pattern of Object.keys( FRACTURE_PATTERNS ) ) {

			const seeds = generateVoronoiSeeds( [ 2, 2, 1 ], 8, { pattern, seed: 11 } );
			assert.equal( seeds.length, 24 );

		}

		const frac = fractureBoxVoronoi( { size: [ 2, 1.5, 1 ], shardCount: 10, pattern: 'BRICK_GRID', seed: 5 } );
		const totalVol = frac.shards.reduce( ( acc, s ) => acc + s.volume, 0 );
		assert.ok( Math.abs( totalVol - 3.0 ) < 0.03, `Expected volume 3.0, got ${ totalVol }` );
		for ( const s of frac.shards ) s.geometry.dispose();

		const wall = new FracturedBody( { size: [ 2, 2, 0.5 ], shardCount: 12, triggerTime: 1.0, impulseStrength: 8.0 } );
		assert.equal( wall.evaluate( 0.5 ), wall );
		const restPos = wall.children[ 0 ].position.clone();
		wall.evaluate( 1.6 );
		const explodedPosA = wall.children[ 0 ].position.clone();
		assert.ok( explodedPosA.distanceTo( restPos ) > 0.05, 'Shards must fly apart after explosionTime' );
		wall.evaluate( 0.2 );
		wall.evaluate( 1.6 );
		assert.ok( explodedPosA.distanceTo( wall.children[ 0 ].position ) < 1e-6, 'FracturedBody must scrub deterministically' );

		const phys = new PhysicsWorld( { groundY: 0 } );
		const attached = wall.attachToPhysicsWorld( phys );
		assert.equal( attached.length, wall.children.length );
		phys.evaluate( 0.2 );
		phys.dispose();
		wall.dispose();

		// ActionVFXRig all 5 presets
		assert.equal( Object.keys( ACTION_VFX_PRESETS ).length, 5 );

		for ( const preset of Object.keys( ACTION_VFX_PRESETS ) ) {

			const rig = new ActionVFXRig( { preset, triggerTime: 0.5, duration: 0.8 } );
			assert.equal( rig.evaluate( 0.1 ), rig );
			assert.equal( rig.children[ 0 ].visible, false );
			rig.evaluate( 0.9 );
			assert.equal( rig.children[ 0 ].visible, true );
			rig.dispose();

		}

		// FluidSmokeGrid all 4 presets + pure-time determinism
		assert.equal( Object.keys( FLUID_PRESETS ).length, 4 );
		const smoke = new FluidSmokeGrid( { preset: 'CAMPFIRE_TURBULENCE', nx: 40, ny: 40 } );
		smoke.addObstacleCircle( 0.5, 0.6, 0.12 );
		assert.equal( smoke.evaluate( 0.3 ), smoke );
		const snap = new Float32Array( smoke.dens );
		smoke.evaluate( 0.05 );
		smoke.evaluate( 0.3 );
		let totalDensity = 0;
		let maxDrift = 0;

		for ( let i = 0; i < snap.length; i ++ ) {

			totalDensity += snap[ i ];
			maxDrift = Math.max( maxDrift, Math.abs( snap[ i ] - smoke.dens[ i ] ) );

		}

		assert.ok( totalDensity > 0.1 );
		assert.ok( maxDrift < 1e-5, 'FluidSmokeGrid pure-time scrub must be deterministic' );
		smoke.dispose();

		// VolumetricFireSmokeNode WGSL check (0 pow()!)
		assert.equal( Object.keys( FIRE_SMOKE_PRESETS ).length, 5 );

		for ( const preset of Object.keys( FIRE_SMOKE_PRESETS ) ) {

			const mat = volumetricFireSmokeMaterial( preset );
			const wgsl = compileMaterialToWGSL( mat );
			assert.ok( wgsl.length > 200 );
			assert.equal( /\bpow\s*\(/.test( wgsl ), false, `VolumetricFireSmokeNode (${ preset }) must not emit WGSL pow()` );
			assert.equal( /NaN|undefined/.test( wgsl ), false );
			mat.dispose();

		}

		const emitter = new VolumetricFireEmitter( { preset: 'BONFIRE_PLUME', sliceCount: 5, emberCount: 16 } );
		assert.equal( emitter.evaluate( 1.25 ), emitter );
		emitter.setPreset( 'MAGIC_ARCANE_FIRE' );
		assert.equal( emitter.presetName, 'MAGIC_ARCANE_FIRE' );
		emitter.dispose();

	} );

	it( 'Pillar 2: StylizedHairBuilder (10 3-Layer Styles), HeroCharacterStudio, VRMCharacterLoader, HeroCharacterShaders, MeshDeformer & BotanicalTreeBuilder', () => {

		// Hair Builder + all 10 3-layer VRoid/Blender groom styles
		assert.equal( Object.keys( HAIR_STYLES ).length, 10 );
		const strandGeo = buildHairStrandGeometry( [[ 0, 0, 0 ], [ 0.2, 0.1, - 0.1 ], [ 0.4, - 0.3, - 0.2 ]], { segments: 10, waveAmp: 0.02, waveFreq: 2.0 } );
		assert.ok( strandGeo.attributes.position.count > 20 );
		assert.ok( strandGeo.attributes.uv.count === strandGeo.attributes.position.count );
		strandGeo.dispose();

		for ( const style of Object.keys( HAIR_STYLES ) ) {

			const rig = buildStylizedHair( { style, headRadius: 0.18 } );
			assert.ok( rig instanceof StylizedHairRig );
			assert.ok( rig.scalpCap, `${ style } must include Layer-1 base hair volume shell` );
			assert.equal( rig.evaluate( 0.75, { windStrength: 0.4 } ), rig );
			assert.ok( rig.children.length > 0 );
			rig.dispose();

		}

		// HeroCharacterStudio: all 4 archetypes, 6 outfits, 6 accessories, sculpted head & determinism
		assert.equal( Object.keys( HERO_ARCHETYPES ).length, 4 );
		assert.equal( Object.keys( OUTFIT_PRESETS ).length, 6 );
		assert.equal( Object.keys( ACCESSORY_PRESETS ).length, 6 );

		const sculptedHead = buildSculptedHead( { archetype: 'ANIME_HERO' } );
		sculptedHead.setExpression( 'happy', 0.85 );
		sculptedHead.setBlink( 0.5 );
		assert.ok( sculptedHead.group.children.length > 3 );
		sculptedHead.dispose();

		const heroChar = buildHeroCharacter( {
			archetype: 'ANIME_HERO',
			outfit: 'ANIME_JACKET',
			hairStyle: 'ANIME_SPIKY',
			accessories: [ 'HEADPHONES' ]
		} );
		assert.equal( heroChar.isHeroCharacter, true );
		assert.ok( heroChar.bones.hips && heroChar.bones.head && heroChar.bones.handL );
		heroChar.evaluate( 0.6 );
		const chestRotA = heroChar.bones.chest.rotation.x;
		heroChar.evaluate( 2.4 );
		heroChar.evaluate( 0.6 );
		assert.ok( Math.abs( heroChar.bones.chest.rotation.x - chestRotA ) < 1e-6, 'HeroCharacterStudio.evaluate must be pure-time deterministic' );
		heroChar.dispose();

		const acc = buildAccessory( 'GLASSES_ROUND' );
		assert.ok( acc.group && acc.group.children.length > 0 );
		acc.dispose();
		const outfitTest = buildLayeredOutfit( 'STREETWEAR_HOODIE', { torsoHeight: 0.5, torsoWidth: 0.34, legLength: 0.8, armLength: 0.6, footHeight: 0.08 } );
		assert.ok( outfitTest && typeof outfitTest === 'object' );

		// VRMCharacterLoader: VRM 1.0 + VRM 0.x parsing, expressions, LipSync & deterministic SpringChain
		assert.ok( Object.keys( VRM_HUMANOID_BONES ).length >= 15 );
		assert.ok( Object.keys( VRM_EXPRESSION_MAP ).length >= 10 );

		const mockScene = new Mesh( new BoxGeometry( 0.4, 1.6, 0.3 ), new MeshStandardMaterial() );
		mockScene.name = 'Hair_Front';
		mockScene.morphTargetDictionary = { aa: 0, blink: 1, happy: 2 };
		mockScene.morphTargetInfluences = [ 0, 0, 0 ];
		const vrmParsed = parseVRMExtensions( {
			scene: mockScene,
			json: {
				extensions: {
					VRMC_vrm: {
						specVersion: '1.0',
						meta: { name: 'StudioHeroVRM' },
						humanoid: { humanBones: { hips: { node: 0 } } },
						expressions: { preset: { happy: { binds: [ { node: 0, index: 2, weight: 1.0 } ] }, aa: { binds: [ { node: 0, index: 0, weight: 1.0 } ] }, blink: { binds: [ { node: 0, index: 1, weight: 1.0 } ] } } }
					}
				}
			}
		} );
		assert.equal( vrmParsed.specVersion, '1.0' );
		const vrmHandle = createVRMCharacterHandle( { scene: mockScene, json: { extensions: { VRMC_vrm: { specVersion: '1.0', meta: { name: 'StudioHeroVRM' } } } } } );
		vrmHandle.setExpression( 'happy', 0.75 );
		vrmHandle.setBlink( 0.4 );
		const lip = new LipSyncTrack( { words: [ { word: 'hello', start: 0.0, end: 0.6 } ] } );
		vrmHandle.applyLipSync( lip, 0.25 );
		vrmHandle.evaluate( 0.5 );
		const upgraded = upgradeVRMHairMaterials( mockScene, new MeshStandardMaterial( { color: 0xaa2233 } ) );
		assert.ok( upgraded.count >= 1 );
		vrmHandle.dispose();
		mockScene.geometry.dispose();

		// HeroCharacterShaders WGSL check (0 pow()!)
		assert.equal( Object.keys( HAIR_SHADER_PRESETS ).length, 5 );
		assert.equal( Object.keys( EYE_SHADER_PRESETS ).length, 5 );

		for ( const preset of Object.keys( HAIR_SHADER_PRESETS ) ) {

			const mat = createAnisotropicHairMaterial( preset );
			const wgsl = compileMaterialToWGSL( mat );
			assert.equal( /\bpow\s*\(/.test( wgsl ), false, `AnisotropicHair (${ preset }) emitted WGSL pow()` );
			mat.dispose();

		}

		for ( const preset of Object.keys( EYE_SHADER_PRESETS ) ) {

			const mat = createExpressiveEyeMaterial( preset );
			const wgsl = compileMaterialToWGSL( mat );
			assert.equal( /\bpow\s*\(/.test( wgsl ), false, `ExpressiveEye (${ preset }) emitted WGSL pow()` );
			mat.dispose();

		}

		const eyes = buildExpressiveEyePair( { preset: 'OCEAN_BLUE', eyeRadius: 0.04, separation: 0.11 } );
		eyes.setPupilDilation( 0.22 );
		eyes.lookAtTarget( [ 0.5, 0.2, 2.0 ] );
		assert.ok( eyes.leftEye && eyes.rightEye );
		eyes.dispose();

		// MeshDeformer + Lattice3D (all 6 modes)
		assert.equal( Object.keys( DEFORM_MODES ).length, 6 );
		const cyl = new BoxGeometry( 0.8, 2.4, 0.8, 4, 12, 4 );
		const restCopy = new Float32Array( cyl.attributes.position.array );
		const mesh = new Mesh( cyl, new MeshStandardMaterial() );
		const lattice = new Lattice3D( 3, 4, 3 );
		lattice.setControlOffset( 2, 3, 2, 0.45, 0.1, - 0.2 );
		const deformer = new MeshDeformer( mesh );
		deformer.addModifier( { name: 'bend', mode: 'BEND', axis: 'y', angle: 0.45 } );
		deformer.addModifier( { name: 'twist', mode: 'TWIST', axis: 'y', angle: 0.3 } );
		deformer.addModifier( { name: 'taper', mode: 'TAPER', axis: 'y', factor: 0.2 } );
		deformer.addModifier( { name: 'stretch', mode: 'STRETCH', axis: 'y', factor: 1.15 } );
		deformer.addModifier( { name: 'smear', mode: 'SMEAR_MOTION', velocity: [ 2.0, 0, 0 ], smearLength: 0.25 } );
		deformer.addModifier( { name: 'ffd', mode: 'LATTICE_FFD', lattice } );

		assert.equal( deformer.evaluate( 0.5 ), deformer );
		let maxDisp = 0;

		for ( let i = 0; i < restCopy.length; i ++ ) {

			maxDisp = Math.max( maxDisp, Math.abs( cyl.attributes.position.array[ i ] - restCopy[ i ] ) );

		}

		assert.ok( maxDisp > 0.05, `Expected noticeable deformation, got ${ maxDisp }` );
		deformer.resetToRest();
		assert.ok( Math.abs( cyl.attributes.position.array[ 0 ] - restCopy[ 0 ] ) < 1e-6 );
		deformer.dispose();
		cyl.dispose();
		mesh.material.dispose();

		// BotanicalTreeBuilder all 5 presets
		assert.equal( Object.keys( BOTANICAL_TREE_PRESETS ).length, 5 );

		for ( const preset of Object.keys( BOTANICAL_TREE_PRESETS ) ) {

			const tree = buildBotanicalTree( preset, { seed: 9, scale: 1.0 } );
			assert.ok( tree.trunkMesh && tree.foliageMesh );
			assert.ok( tree.stats.leafInstanceCount > 10 );
			assert.equal( tree.evaluate( 1.2 ), tree );

			// Leaves have a front on both sides, because a back would turn their normals around
			const { geometry, material } = tree.foliageMesh;
			assert.equal( material.side, FrontSide );
			const fronts = Array.from( { length: geometry.index.count / 3 }, ( _, i ) => [ ...geometry.index.array.subarray( i * 3, i * 3 + 3 ) ].sort( ( a, b ) => a - b ).join() );
			const cards = new Set( fronts );
			assert.equal( fronts.length, 2 * cards.size );

			const own = buildBotanicalTree( preset, { seed: 9, scale: 1.0, foliageMaterial: new MeshBasicMaterial( { side: DoubleSide } ) } );
			assert.equal( own.foliageMesh.geometry.index.count, 3 * cards.size );
			own.dispose();
			tree.dispose();

		}

	} );

	it( 'Pillar 3: VideoCompositorNode, ShadowCatcherHoldout (WGSL 0 pow), ColorMatcher & BezierMask2D', () => {

		const texA = makeDummyTexture( 220, 80, 40 );
		const texB = makeDummyTexture( 30, 190, 230 );
		const texC = makeDummyTexture( 20, 235, 30 );
		const maskTex = makeDummyTexture( 200, 200, 200 );

		// Blend modes + ChromaKey + MultiPanel + VideoCompositorNode WGSL (0 pow())
		assert.equal( Object.keys( BLEND_MODES ).length, 8 );
		assert.equal( Object.keys( SPLIT_LAYOUTS ).length, 5 );

		const comp = videoCompositor( texture( texA ) );
		assert.ok( comp instanceof VideoCompositorNode );
		comp.addLayer( texture( texB ), { name: 'screenLayer', blendMode: 'SCREEN', opacity: 0.75, maskNode: texture( maskTex ) } );
		comp.addChromaKeyLayer( texture( texC ), { name: 'keyLayer', keyColor: [ 0.05, 0.9, 0.1 ], similarity: 0.38 } );
		comp.evaluate( 0.5 );
		const compWGSL = compileNodeToWGSL( comp );
		assert.equal( /\bpow\s*\(/.test( compWGSL ), false, 'VideoCompositorNode emitted WGSL pow()' );

		for ( const layout of Object.keys( SPLIT_LAYOUTS ) ) {

			const split = multiPanelCompositeNode( [ texture( texA ), texture( texB ), texture( texC ), texture( texA ) ], { layout } );
			const splitWGSL = compileNodeToWGSL( split );
			assert.equal( /\bpow\s*\(/.test( splitWGSL ), false, `MultiPanelComposite (${ layout }) emitted WGSL pow()` );

		}

		const blendWGSL = compileNodeToWGSL( blendLayersNode( texture( texA ), texture( texB ), { blendMode: 'SOFT_LIGHT' } ) );
		assert.equal( /\bpow\s*\(/.test( blendWGSL ), false, 'blendLayersNode SOFT_LIGHT emitted WGSL pow()' );

		const keyWGSL = compileNodeToWGSL( chromaKeyDespillNode( texture( texC ), texture( texA ) ) );
		assert.equal( /\bpow\s*\(/.test( keyWGSL ), false, 'chromaKeyDespillNode emitted WGSL pow()' );

		// ShadowCatcherHoldout WGSL (0 pow()) + ShadowCatcherStage
		const holdoutMat = createHoldoutMaterial();
		assert.equal( holdoutMat.colorWrite, false );
		assert.equal( holdoutMat.depthWrite, true );
		holdoutMat.dispose();

		const scNode = shadowCatcherCompositeNode( texture( texA ), texture( texB ), texture( maskTex ) );
		assert.ok( scNode instanceof ShadowCatcherCompositeNode );
		const scWGSL = compileNodeToWGSL( scNode );
		assert.equal( /\bpow\s*\(/.test( scWGSL ), false, 'ShadowCatcherCompositeNode emitted WGSL pow()' );

		const scStage = new ShadowCatcherStage( { size: 12, floorMode: 'SHADOW_ONLY' } );
		const box = scStage.addHoldoutBox( [ 0, 1, 0 ], [ 2, 2, 1 ] );
		assert.equal( scStage.holdoutMeshes.length, 1 );
		scStage.setFloorMode( 'REFLECTIVE_WET' );
		scStage.setHoldoutDebugVisible( true );
		scStage.removeHoldoutBox( box );
		assert.equal( scStage.holdoutMeshes.length, 0 );
		scStage.dispose();

		// ColorMatcher directional shift test
		const warm = new Uint8Array( 32 * 32 * 4 );
		const cool = new Uint8Array( 32 * 32 * 4 );

		for ( let i = 0; i < 32 * 32; i ++ ) {

			warm[ i * 4 ] = 210 + ( i % 25 );
			warm[ i * 4 + 1 ] = 120 + ( i % 15 );
			warm[ i * 4 + 2 ] = 60 + ( i % 10 );
			warm[ i * 4 + 3 ] = 255;

			cool[ i * 4 ] = 45 + ( i % 15 );
			cool[ i * 4 + 1 ] = 110 + ( i % 20 );
			cool[ i * 4 + 2 ] = 205 + ( i % 25 );
			cool[ i * 4 + 3 ] = 255;

		}

		const matched = matchFrameColor( cool, warm, 32, 32, { strength: 1.0 } );
		const outStats = computeColorStats( matched.rgba, 32, 32 );
		const warmStats = computeColorStats( warm, 32, 32 );
		assert.ok( Math.abs( outStats.meanA - warmStats.meanA ) < 0.08, 'ColorMatcher should shift cool clip toward warm reference' );

		// BezierMask2D keyframes + feather + point-in-mask
		assert.equal( Object.keys( MASK_SHAPE_PRESETS ).length, 5 );
		const pt = evaluateCubicBezier2D( { x: 0, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 }, { x: 1, y: 0 }, 0.5 );
		assert.ok( Math.abs( pt.x - 0.5 ) < 1e-5 );
		const knotsA = createPresetMaskKnots( 'ELLIPSE', { cx: 0.5, cy: 0.5, rx: 0.18, ry: 0.18 } );
		const knotsB = createPresetMaskKnots( 'ROUNDED_RECT', { cx: 0.5, cy: 0.5, width: 0.65, height: 0.65 } );
		const contour = sampleClosedMaskContour( knotsA, 8 );
		assert.ok( contour.length >= 16 );

		const mask = BezierMask2D.fromPreset( 'ELLIPSE', { width: 64, height: 64, feather: 2, useCanvas: false } );
		mask.addKeyframe( 0, knotsA );
		mask.addKeyframe( 1, knotsB );
		mask.evaluate( 0.0 );
		const cov0 = maskCoverage( mask.maskRGBA );
		mask.evaluate( 1.0 );
		const cov1 = maskCoverage( mask.maskRGBA );
		assert.ok( cov1 > cov0, `Expanded rounded rect (${ cov1.toFixed( 3 ) }) should have higher coverage than smaller ellipse (${ cov0.toFixed( 3 ) })` );
		assert.equal( mask.pointInMask( 0.5, 0.5 ), true );
		assert.equal( mask.pointInMask( 0.02, 0.02 ), false );
		mask.dispose();

		texA.dispose();
		texB.dispose();
		texC.dispose();
		maskTex.dispose();

	} );

	it( 'Pillar 4: GaussianSplatCloud (.splat, .ply, procedural, WASM sort) & DepthParallaxStage', () => {

		// Procedural scene + GaussianSplatCloud
		const data = createProceduralSplatScene( { preset: 'NEON_GARDEN', count: 300, seed: 42 } );
		assert.equal( data.count, 300 );
		const cloud = new GaussianSplatCloud( data, { splatScale: 1.0 } );
		const cam = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
		cam.position.set( 0, 2, 8 );
		cam.lookAt( 0, 0, 0 );
		cam.updateMatrixWorld();
		assert.equal( cloud.evaluate( 0.5, cam ), cloud );
		assert.equal( cloud.instancedMesh.count, 300 );
		const bounds = cloud.getBounds();
		assert.ok( bounds.max.x > bounds.min.x );
		cloud.dispose();

		// Binary .splat (32 bytes per splat) parser round-trip
		const splatBuf = new ArrayBuffer( 32 * 2 );
		const dv = new DataView( splatBuf );
		dv.setFloat32( 0, 1.5, true );
		dv.setFloat32( 4, - 0.5, true );
		dv.setFloat32( 8, 2.25, true );
		dv.setFloat32( 12, 0.1, true );
		dv.setFloat32( 16, 0.2, true );
		dv.setFloat32( 20, 0.3, true );
		dv.setUint8( 24, 255 );
		dv.setUint8( 25, 128 );
		dv.setUint8( 26, 64 );
		dv.setUint8( 27, 200 );
		dv.setUint8( 28, 255 );
		dv.setUint8( 29, 128 );
		dv.setUint8( 30, 128 );
		dv.setUint8( 31, 128 );
		const parsedSplat = parseSplatBuffer( splatBuf );
		assert.equal( parsedSplat.count, 2 );
		assert.ok( Math.abs( parsedSplat.positions[ 0 ] - 1.5 ) < 1e-5 );

		// ASCII 3DGS .ply parser
		const plyText = [
			'ply',
			'format ascii 1.0',
			'element vertex 2',
			'property float x',
			'property float y',
			'property float z',
			'property float f_dc_0',
			'property float f_dc_1',
			'property float f_dc_2',
			'property float opacity',
			'property float scale_0',
			'property float scale_1',
			'property float scale_2',
			'property float rot_0',
			'property float rot_1',
			'property float rot_2',
			'property float rot_3',
			'end_header',
			'0.5 1.0 -2.0 0.8 0.2 -0.3 2.0 -2.0 -2.0 -2.0 1.0 0.0 0.0 0.0',
			'-1.0 0.0 1.5 -0.4 0.7 0.5 1.0 -1.5 -1.5 -1.5 1.0 0.0 0.0 0.0'
		].join( '\n' );
		const parsedPly = parseGaussianPly( plyText );
		assert.equal( parsedPly.count, 2 );
		assert.ok( Math.abs( parsedPly.positions[ 0 ] - 0.5 ) < 1e-5 );

		// DepthParallaxStage all 5 moves
		assert.equal( Object.keys( PARALLAX_CAMERA_MOVES ).length, 5 );
		const depth = synthesizeProceduralDepthMap( 32, 18, 'PORTRAIT_CENTER' );
		assert.equal( depth.length, 32 * 18 * 4 );

		const stage = new DepthParallaxStage( { depthSource: { data: depth, width: 32, height: 18 }, segmentsX: 16, segmentsY: 9, duration: 2.0 } );

		for ( const move of Object.keys( PARALLAX_CAMERA_MOVES ) ) {

			stage.setMove( move );
			const p0 = stage.evaluate( 0.0 );
			const p1 = stage.evaluate( 1.5 );
			assert.equal( p0.move, move );
			assert.ok( p1.progress > p0.progress );

		}

		stage.dispose();

	} );

	it( 'Pillar 5: ExtrudedText3D, WorldKitLibrary, SmartMaterialBaker & StudioDecalProjector', () => {

		// Solid beveled 3D text
		assert.equal( Object.keys( TEXT_3D_MATERIALS ).length, 6 );
		assert.equal( Object.keys( TEXT_3D_ANIMATIONS ).length, 5 );
		const gGeo = buildGlyphGeometry( 'R', { size: 1.0, depth: 0.3 } );
		assert.ok( gGeo.attributes.position.count > 24 );
		gGeo.dispose();

		const title = new ExtrudedText3D( 'RUSTY 3JS!', { materialPreset: 'CHROME_GOLD', animation: 'SPRING_POP' } );
		assert.ok( title.letterMeshes.length >= 8 );
		assert.equal( title.evaluate( 0.8 ), title );
		title.setMaterialPreset( 'NEON_EMISSIVE' );
		assert.equal( title.materialPreset, 'NEON_EMISSIVE' );
		title.dispose();

		// WorldKitLibrary all 4 themes & every single prop type
		assert.equal( Object.keys( WORLD_KIT_THEMES ).length, 4 );
		const catalog = listWorldKitProps();

		for ( const theme of Object.keys( WORLD_KIT_THEMES ) ) {

			assert.ok( catalog[ theme ].length >= 4 );

			for ( const propType of catalog[ theme ] ) {

				const prop = buildWorldKitProp( theme, propType, { seed: 7 } );
				assert.ok( prop.children.length > 0, `${ theme }/${ propType } must create geometry` );

			}

		}

		// SmartMaterialBaker all 6 presets + applySmartMaterialToMesh
		assert.equal( Object.keys( SMART_MATERIAL_PRESETS ).length, 6 );
		const crate = new Mesh( new BoxGeometry( 1, 1, 1 ), new MeshStandardMaterial() );
		const applied = applySmartMaterialToMesh( crate, 'RUSTED_INDUSTRIAL_STEEL', { width: 64, height: 64, bakeMeshAO: false } );
		assert.ok( applied.material.map && applied.material.roughnessMap && applied.material.metalnessMap );
		applied.dispose();
		crate.geometry.dispose();

		// StudioDecalProjector all 7 presets + stampDecal + stampAlongPath
		assert.equal( Object.keys( DECAL_PRESETS ).length, 7 );

		for ( const preset of Object.keys( DECAL_PRESETS ) ) {

			const tex = createDecalTexture( preset, { size: 64, seed: 3 } );
			assert.equal( tex.isTexture, true );
			assert.equal( tex.image.data.length, 64 * 64 * 4 );
			tex.dispose();

		}

		const wallMesh = new Mesh( new BoxGeometry( 4, 3, 0.2 ), new MeshStandardMaterial() );
		wallMesh.updateMatrixWorld( true );
		const projector = new StudioDecalProjector( { defaultTarget: wallMesh } );
		const stamped = projector.stampDecal( { preset: 'GRAFFITI_TAG', position: [ 0, 0, 0.1 ], normal: [ 0, 0, 1 ], width: 1.0, height: 0.6 } );
		assert.ok( stamped.isMesh );
		const trail = projector.stampAlongPath( [[ - 1, - 0.5, 0.1 ], [ 0, - 0.5, 0.1 ], [ 1, - 0.5, 0.1 ]], { preset: 'FOOTPRINT_PAIR', spacing: 0.4 } );
		assert.ok( trail.length >= 2 );
		projector.dispose();
		wallMesh.geometry.dispose();
		wallMesh.material.dispose();

	} );

	it( 'Pillar 6: VisualRegressionQA (API + CLI regress) & SpatialAudioMixer (Doppler + Stereo Pan)', () => {

		// VisualRegressionQA API with rich cinematic frame (well-lit gradient + subject contrast)
		assert.ok( DEFAULT_REGRESSION_THRESHOLDS.minPSNR > 25 );
		const W = 64;
		const H = 48;
		const baseRGBA = new Uint8Array( W * H * 4 );
		const candGood = new Uint8Array( W * H * 4 );
		const candBad = new Uint8Array( W * H * 4 );

		for ( let y = 0; y < H; y ++ ) {

			for ( let x = 0; x < W; x ++ ) {

				const nx = ( x - W * 0.5 ) / ( W * 0.28 );
				const ny = ( y - H * 0.5 ) / ( H * 0.32 );
				const inHero = ( nx * nx + ny * ny ) < 1.0;
				const o = ( y * W + x ) * 4;
				const r = inHero ? Math.round( 185 + nx * 45 ) : Math.round( 28 + ( y / H ) * 36 );
				const g = inHero ? Math.round( 142 + ny * 35 ) : Math.round( 34 + ( x / W ) * 30 );
				const b = inHero ? Math.round( 98 - nx * 25 ) : Math.round( 56 + ( y / H ) * 44 );
				baseRGBA[ o ] = Math.max( 0, Math.min( 255, r ) );
				baseRGBA[ o + 1 ] = Math.max( 0, Math.min( 255, g ) );
				baseRGBA[ o + 2 ] = Math.max( 0, Math.min( 255, b ) );
				baseRGBA[ o + 3 ] = 255;
				candGood[ o ] = baseRGBA[ o ];
				candGood[ o + 1 ] = baseRGBA[ o + 1 ];
				candGood[ o + 2 ] = baseRGBA[ o + 2 ];
				candGood[ o + 3 ] = 255;
				candBad[ o ] = 255 - baseRGBA[ o ];
				candBad[ o + 1 ] = 255 - baseRGBA[ o + 1 ];
				candBad[ o + 2 ] = 255 - baseRGBA[ o + 2 ];
				candBad[ o + 3 ] = 255;

			}

		}

		const passRes = compareFrameRegression(
			{ rgba: baseRGBA, width: W, height: H, name: 'shot_ok' },
			{ rgba: candGood, width: W, height: H },
			{ generateHeatmap: true, thresholds: { minLightingScore: 20 } }
		);
		assert.equal( passRes.passed, true );
		assert.equal( passRes.ssim, 1.0 );

		const failRes = compareFrameRegression(
			{ rgba: baseRGBA, width: W, height: H, name: 'shot_bad' },
			{ rgba: candBad, width: W, height: H },
			{ generateHeatmap: true }
		);
		assert.equal( failRes.passed, false );
		assert.ok( failRes.failures.length > 0 );
		assert.equal( failRes.diffHeatmapRGBA.length, W * H * 4 );

		const suite = evaluateVisualRegressionSuite( [
			{ name: 'shot_ok', baseline: { rgba: baseRGBA, width: W, height: H }, candidate: { rgba: candGood, width: W, height: H } },
			{ name: 'shot_bad', baseline: { rgba: baseRGBA, width: W, height: H }, candidate: { rgba: candBad, width: W, height: H } }
		], { thresholds: { minLightingScore: 20 } } );
		assert.equal( suite.passed, false );
		assert.equal( suite.passCount, 1 );
		assert.equal( suite.failCount, 1 );
		assert.ok( formatRegressionConsoleTable( suite ).includes( 'shot_bad' ) );
		assert.ok( formatRegressionHTMLReport( suite ).toLowerCase().includes( '<!doctype html>' ) );

		// CLI `bin/rusty3js-qa.mjs regress` end-to-end on real temp PNG dirs
		const tmpDir = fs.mkdtempSync( path.join( os.tmpdir(), 'rusty3js-regress-' ) );

		try {

			const dirBase = path.join( tmpDir, 'base' );
			const dirGood = path.join( tmpDir, 'good' );
			const dirDiff = path.join( tmpDir, 'diffs' );
			const htmlOut = path.join( tmpDir, 'report.html' );
			fs.mkdirSync( dirBase );
			fs.mkdirSync( dirGood );
			writeMinimalPNG( path.join( dirBase, '0001.png' ), W, H, baseRGBA );
			writeMinimalPNG( path.join( dirGood, '0001.png' ), W, H, candGood );

			const cli = spawnSync(
				process.execPath,
				[ 'bin/rusty3js-qa.mjs', 'regress', dirBase, dirGood, '--min-lighting', '20', '--diff-dir', dirDiff, '--html', htmlOut, '--json' ],
				{ encoding: 'utf8' }
			);
			assert.equal( cli.status, 0, `regress CLI failed: ${ cli.stderr }\n${ cli.stdout }` );
			const parsed = JSON.parse( cli.stdout );
			assert.equal( parsed.passed, true );
			assert.equal( parsed.total, 1 );
			assert.equal( fs.existsSync( htmlOut ), true );

		} finally {

			fs.rmSync( tmpDir, { recursive: true, force: true } );

		}

		// SpatialAudioMixer: stereo pan + Doppler flyby + stereo output bounds
		assert.equal( Object.keys( ATTENUATION_MODELS ).length, 3 );
		const gainLeft = computeSpatialGains( [ 0, 0, 0 ], [ 1, 0, 0 ], [ 0, 0, - 1 ], [ - 5, 0, - 2 ] );
		const gainRight = computeSpatialGains( [ 0, 0, 0 ], [ 1, 0, 0 ], [ 0, 0, - 1 ], [ 5, 0, - 2 ] );
		assert.ok( gainLeft.leftGain > gainLeft.rightGain, 'Left source must pan louder to left channel' );
		assert.ok( gainRight.rightGain > gainRight.leftGain, 'Right source must pan louder to right channel' );

		const sr = 22050;
		const srcSamples = new Float32Array( sr );
		for ( let i = 0; i < sr; i ++ ) srcSamples[ i ] = Math.sin( 2 * Math.PI * 440 * ( i / sr ) ) * 0.6;

		const mixed = mixSpatialAudioScene( {
			duration: 1.0,
			sampleRate: sr,
			reverbMix: 0.08,
			listenerTrack: { position: [ 0, 0, 0 ], right: [ 1, 0, 0 ], forward: [ 0, 0, - 1 ] },
			sources: [
				{
					id: 'flyby',
					samples: srcSamples,
					loop: true,
					dopplerScale: 1.0,
					positionTrack: ( t ) => [ - 10 + t * 20, 0, - 2 ]
				}
			]
		} );

		assert.equal( mixed.left.length, sr );
		assert.equal( mixed.right.length, sr );
		assert.ok( mixed.wavBuffer instanceof Uint8Array && mixed.wavBuffer.length > 44 );
		assert.ok( Number.isFinite( mixed.peakDb ) && mixed.peakDb <= 0.1 && mixed.peakDb > - 40 );

		let earlyL = 0, earlyR = 0, lateL = 0, lateR = 0;

		for ( let i = Math.floor( sr * 0.1 ); i < Math.floor( sr * 0.35 ); i ++ ) {

			earlyL += mixed.left[ i ] * mixed.left[ i ];
			earlyR += mixed.right[ i ] * mixed.right[ i ];

		}

		for ( let i = Math.floor( sr * 0.65 ); i < Math.floor( sr * 0.9 ); i ++ ) {

			lateL += mixed.left[ i ] * mixed.left[ i ];
			lateR += mixed.right[ i ] * mixed.right[ i ];

		}

		assert.ok( earlyL > earlyR, 'Flyby starting on left must be louder in left channel initially' );
		assert.ok( lateR > lateL, 'Flyby ending on right must be louder in right channel at end' );

	} );

} );
