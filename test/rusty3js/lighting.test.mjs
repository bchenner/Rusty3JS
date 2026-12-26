import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	BoxGeometry,
	DataTexture,
	DepthTexture,
	DirectionalLight,
	FloatType,
	Group,
	HalfFloatType,
	LessEqualCompare,
	Mesh,
	MeshStandardMaterial,
	NormalBlending,
	PerspectiveCamera,
	PointLight,
	RGBAFormat,
	Scene,
	SpotLight,
	Vector3,
	Vector4,
	WebGPUCoordinateSystem
} from 'three/webgpu';
import { uniform, vec3 } from 'three/tsl';

import { generateCode } from '../unit/tsl/code.js';

import { CinematicGI, GI_PRESETS } from '../../examples/jsm/lighting/CinematicGI.js';
import {
	PCSSShadowFilter,
	PCSSShadowNode,
	createPCSSFilter
} from '../../examples/jsm/tsl/shadows/PCSSShadowNode.js';
import { AreaShadowFilter } from '../../examples/jsm/tsl/shadows/AreaShadowFilter.js';
import { AreaLightShadowRig } from '../../examples/jsm/lights/AreaLightShadowRig.js';
import {
	ALL_CHANNELS,
	LightLinkingManager,
	channelsToMask,
	matchesLightChannel,
	matchesShadowChannel,
	setLightChannels,
	setShadowChannels
} from '../../examples/jsm/lights/LightLinking.js';
import {
	AOV_CHANNELS,
	AOVPipeline,
	assignObjectIds,
	cryptomatteHashToFloat,
	idToColor,
	murmurHash3
} from '../../examples/jsm/cine/AOVPipeline.js';

function createWGSLRenderer( reversedDepthBuffer = false ) {

	return {
		backend: {
			isWebGPUBackend: true,
			compatibilityMode: false,
			utils: {
				getTextureSampleData: () => ( { primarySamples: 1 } )
			}
		},
		coordinateSystem: WebGPUCoordinateSystem,
		reversedDepthBuffer,
		hasCompatibility: () => true,
		debug: { diagnostics: { keywords: false } }
	};

}

describe( 'CinematicGI & GI_PRESETS', () => {

	it( 'defines PREVIEW, STUDIO, and ULTRA presets with expected fidelity tiers', () => {

		assert.strictEqual( GI_PRESETS.PREVIEW.enableGTAO, true );
		assert.strictEqual( GI_PRESETS.PREVIEW.gtaoResolutionScale, 0.5 );
		assert.strictEqual( GI_PRESETS.PREVIEW.enableSSGI, true );
		assert.strictEqual( GI_PRESETS.PREVIEW.ssgiResolutionScale, 0.5 );
		assert.ok( GI_PRESETS.PREVIEW.ssgiStepCount < GI_PRESETS.STUDIO.ssgiStepCount );
		assert.strictEqual( GI_PRESETS.PREVIEW.enableVXGI, false );

		assert.strictEqual( GI_PRESETS.STUDIO.enableGTAO, true );
		assert.strictEqual( GI_PRESETS.STUDIO.gtaoResolutionScale, 1 );
		assert.strictEqual( GI_PRESETS.STUDIO.ssgiSliceCount, 2 );
		assert.strictEqual( GI_PRESETS.STUDIO.ssgiStepCount, 12 );
		assert.strictEqual( GI_PRESETS.STUDIO.enableSSR, true );
		assert.strictEqual( GI_PRESETS.STUDIO.ssrStochastic, true );
		assert.strictEqual( GI_PRESETS.STUDIO.enableDenoise, true );
		assert.strictEqual( GI_PRESETS.STUDIO.enableVXGI, false );

		assert.strictEqual( GI_PRESETS.ULTRA.enableGTAO, true );
		assert.strictEqual( GI_PRESETS.ULTRA.gtaoResolutionScale, 1 );
		assert.strictEqual( GI_PRESETS.ULTRA.ssgiSliceCount, 4 );
		assert.strictEqual( GI_PRESETS.ULTRA.ssgiStepCount, 16 );
		assert.strictEqual( GI_PRESETS.ULTRA.enableSSR, true );
		assert.strictEqual( GI_PRESETS.ULTRA.ssrStochastic, true );
		assert.strictEqual( GI_PRESETS.ULTRA.ssrBinaryRefine, true );
		assert.strictEqual( GI_PRESETS.ULTRA.enableVXGI, true );
		assert.strictEqual( GI_PRESETS.ULTRA.vxgiResolution, 128 );
		assert.strictEqual( GI_PRESETS.ULTRA.enableDenoise, true );

	} );

	it( 'builds complete MRT + GTAO + SSGI + SSR + SVGF graph for studio preset and supports live tuning', () => {

		const scene = new Scene();
		const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );

		const gi = new CinematicGI( scene, camera );
		assert.strictEqual( gi.presetName, 'studio' );

		const graph = gi.buildOutputNode();

		assert.ok( graph.outputNode && graph.outputNode.isNode );
		assert.ok( graph.scenePass && graph.scenePass.isPassNode );
		assert.ok( graph.aoNode && graph.aoNode.isNode );
		assert.ok( graph.giNode && graph.giNode.isNode );
		assert.ok( graph.ssrNode && graph.ssrNode.isNode );
		assert.ok( graph.denoiseNode && graph.denoiseNode.isDenoiseNode );
		assert.strictEqual( graph.vxgiNode, null );

		// Verify MRT outputs match specification
		const mrtNode = graph.scenePass.getMRT();
		assert.ok( mrtNode.has( 'output' ) );
		assert.ok( mrtNode.has( 'diffuseColor' ) );
		assert.ok( mrtNode.has( 'normal' ) );
		assert.ok( mrtNode.has( 'metalness' ) );
		assert.ok( mrtNode.has( 'roughness' ) );
		assert.ok( mrtNode.has( 'velocity' ) );

		// G-buffer targets blend, so a transparent volume writing alpha 0 keeps the surface behind it
		assert.strictEqual( mrtNode.getBlendMode( 'normal' ).blending, NormalBlending );
		assert.strictEqual( mrtNode.getBlendMode( 'diffuseColor' ).blending, NormalBlending );

		// Verify preset pass parameters wired to r188 nodes
		assert.strictEqual( graph.aoNode.resolutionScale, 1 );
		assert.strictEqual( graph.giNode.sliceCount.value, 2 );
		assert.strictEqual( graph.giNode.stepCount.value, 12 );
		assert.strictEqual( graph.ssrNode.stochastic, true );

		// Live intensity setters propagate to uniforms and sub-nodes
		gi.giIntensity = 1.75;
		gi.ssrIntensity = 0.65;
		gi.aoIntensity = 1.4;
		assert.strictEqual( gi.giIntensity, 1.75 );
		assert.strictEqual( gi.ssrIntensity, 0.65 );
		assert.strictEqual( gi.aoIntensity, 1.4 );
		assert.strictEqual( graph.ssrNode.intensity.value, 0.65 );
		assert.strictEqual( graph.aoNode.scale.value, 1.4 );
		assert.strictEqual( graph.giNode.aoIntensity.value, 1.4 );

		gi.dispose();
		assert.strictEqual( gi.scenePass, null );
		assert.strictEqual( gi.outputNode, null );

		// Double dispose is safe
		gi.dispose();

	} );

	it( 'builds PREVIEW and ULTRA presets (including 128^3 VXGI and SSR binaryRefine)', () => {

		const scene = new Scene();
		const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );

		const preview = new CinematicGI( scene, camera, { preset: 'preview' } );
		const pGraph = preview.buildOutputNode();
		assert.strictEqual( pGraph.aoNode.resolutionScale, 0.5 );
		assert.strictEqual( pGraph.giNode.resolutionScale, 0.5 );
		assert.strictEqual( pGraph.giNode.sliceCount.value, 1 );
		assert.strictEqual( pGraph.giNode.stepCount.value, 6 );
		assert.strictEqual( pGraph.ssrNode, null );
		assert.strictEqual( pGraph.denoiseNode, null );
		assert.strictEqual( pGraph.vxgiNode, null );
		preview.dispose();

		const ultra = new CinematicGI( scene, camera, { preset: 'ultra' } );
		const uGraph = ultra.buildOutputNode();
		assert.strictEqual( uGraph.giNode.sliceCount.value, 4 );
		assert.strictEqual( uGraph.giNode.stepCount.value, 16 );
		assert.strictEqual( uGraph.ssrNode.stochastic, true );
		assert.strictEqual( uGraph.ssrNode.binaryRefine, true );
		assert.ok( uGraph.vxgiNode && uGraph.vxgiNode.isNode );
		assert.strictEqual( uGraph.vxgiNode.volume.resolution, 128 );
		assert.ok( uGraph.denoiseNode && uGraph.denoiseNode.isDenoiseNode );
		ultra.dispose();

		assert.throws( () => new CinematicGI( scene, camera, { preset: 'nonexistent' } ) );

	} );

	it( 'flushes temporal history on notifyCameraCut and deterministically rotates noise on applySubSampleSeed', () => {

		const scene = new Scene();
		const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
		const gi = new CinematicGI( scene, camera, { preset: 'ultra' } );
		const graph = gi.buildOutputNode();

		// Rotate seed for sample 3, frame seed 17
		gi.applySubSampleSeed( 3, 17 );
		const dirA = graph.giNode._temporalDirection.value;
		const offA = graph.giNode._temporalOffset.value;
		const ssrA = graph.ssrNode._noiseIndex.value;
		const vxgiA = graph.vxgiNode._frame.value;
		const seedUniformA = gi.subSampleSeedNode.value;

		assert.ok( dirA >= 0 && dirA < 1 );
		assert.ok( offA >= 0 && offA < 1 );
		assert.ok( ssrA > 0 );

		// Different sample rotates to a different pattern
		gi.applySubSampleSeed( 4, 17 );
		assert.notStrictEqual( graph.giNode._temporalDirection.value, dirA );
		assert.notStrictEqual( graph.ssrNode._noiseIndex.value, ssrA );
		assert.notStrictEqual( gi.subSampleSeedNode.value, seedUniformA );

		// Same (sampleIndex, seed) is 100% deterministic
		gi.applySubSampleSeed( 3, 17 );
		assert.strictEqual( graph.giNode._temporalDirection.value, dirA );
		assert.strictEqual( graph.giNode._temporalOffset.value, offA );
		assert.strictEqual( graph.ssrNode._noiseIndex.value, ssrA );
		assert.strictEqual( graph.vxgiNode._frame.value, vxgiA );
		assert.strictEqual( gi.subSampleSeedNode.value, seedUniformA );

		// Simulate valid denoiser history before camera cut
		graph.denoiseNode._historyValid.value = true;
		graph.ssrDenoiseNode._historyValid.value = true;

		gi.notifyCameraCut();
		assert.strictEqual( graph.denoiseNode._historyValid.value, false );
		assert.strictEqual( graph.ssrDenoiseNode._historyValid.value, false );
		assert.strictEqual( graph.giNode._temporalDirection.value, 0 );
		assert.strictEqual( graph.giNode._temporalOffset.value, 0 );
		assert.strictEqual( graph.ssrNode._noiseIndex.value, 0 );
		assert.strictEqual( graph.vxgiNode._frame.value, 0 );

		gi.dispose();

	} );

} );

describe( 'PCSSShadowNode & createPCSSFilter', () => {

	it( 'constructs PCSSShadowNode, attaches/detaches LightShadow.filterNode, and rotates sub-sample seeds', () => {

		const light = new DirectionalLight( 0xffffff, 2 );
		const pcss = new PCSSShadowNode( {
			lightSize: 0.06,
			blockerSamples: 10,
			pcfSamples: 14
		} );

		assert.strictEqual( pcss.isPCSSShadowNode, true );
		assert.strictEqual( pcss.blockerSamples, 10 );
		assert.strictEqual( pcss.pcfSamples, 14 );
		assert.strictEqual( pcss.lightSize.value, 0.06 );
		assert.strictEqual( typeof pcss.filterNode, 'function' );

		pcss.applyToLight( light );
		assert.strictEqual( light.shadow.filterNode, pcss.filterNode );

		pcss.applySubSampleSeed( 0, 5 );
		const s0 = pcss.seedNode.value;
		pcss.applySubSampleSeed( 1, 5 );
		const s1 = pcss.seedNode.value;
		assert.notStrictEqual( s0, s1 );

		pcss.applySubSampleSeed( 0, 5 );
		assert.strictEqual( pcss.seedNode.value, s0 );

		pcss.detachFromLight( light );
		assert.strictEqual( light.shadow.filterNode, null );

		assert.throws( () => pcss.applyToLight( {} ) );

	} );

	it( 'produces valid TSL nodes and compiles clean WGSL with textureLoad blocker search + uniform textureSampleCompare PCF', () => {

		const light = new DirectionalLight( 0xffffff, 2 );
		light.shadow.mapSize.set( 1024, 1024 );

		const depthTexture = new DepthTexture( 1024, 1024 );
		depthTexture.compareFunction = LessEqualCompare;

		const defaultResultNode = PCSSShadowFilter( {
			depthTexture,
			shadowCoord: vec3( 0.5, 0.5, 0.4 ),
			shadow: light.shadow,
			depthLayer: 0
		} );

		assert.ok( defaultResultNode && defaultResultNode.isNode );

		const seedUniform = uniform( 0 );
		const customFilter = createPCSSFilter( {
			lightSize: 0.05,
			blockerSamples: 6,
			pcfSamples: 8,
			seedNode: seedUniform
		} );

		const wgslStandard = generateCode( () => customFilter( {
			depthTexture,
			shadowCoord: vec3( 0.5, 0.5, 0.4 ),
			shadow: light.shadow,
			depthLayer: 0
		} ), 'wgsl', createWGSLRenderer( false ) );

		assert.ok( wgslStandard.includes( 'textureLoad(' ), 'Expected WGSL blocker search via textureLoad' );
		assert.ok( wgslStandard.includes( 'textureSampleCompare(' ), 'Expected WGSL PCF filter via textureSampleCompare' );
		assert.ok( ! wgslStandard.includes( 'textureSample(' ), 'Must not emit conflicting non-comparison textureSample on comparison depth texture' );
		assert.ok( wgslStandard.includes( 'pcssBlockerSum' ), 'Expected blocker accumulation variable in WGSL' );
		assert.ok( wgslStandard.includes( 'pcssShadowSum' ), 'Expected PCF accumulation variable in WGSL' );

		// Also verify reversed-depth WGSL codegen
		const wgslReversed = generateCode( () => customFilter( {
			depthTexture,
			shadowCoord: vec3( 0.5, 0.5, 0.4 ),
			shadow: light.shadow,
			depthLayer: 0
		} ), 'wgsl', createWGSLRenderer( true ) );

		assert.ok( wgslReversed.includes( 'textureLoad(' ) );
		assert.ok( wgslReversed.includes( 'textureSampleCompare(' ) );

		// The depth of a spot light is not a distance, so its filter needs the planes of the shadow camera
		const spot = new SpotLight( 0xffffff, 2 );
		const wgslSpot = generateCode( () => customFilter( {
			depthTexture,
			shadowCoord: vec3( 0.5, 0.5, 0.4 ),
			shadow: spot.shadow,
			depthLayer: 0
		} ), 'wgsl', createWGSLRenderer( false ) );

		// near * far / ( far - depth * ( far - near ) ), for the receiver and for every blocker
		const distance = /\( render\.(\w+) \* render\.(\w+) \) \/ \( render\.\2 - \( .+? \* \( render\.\2 - render\.\1 \)/g;
		assert.equal( wgslSpot.match( distance )?.length, 2 );
		assert.equal( wgslStandard.match( distance ), null );

	} );

} );

describe( 'AreaShadowFilter', () => {

	it( 'knows how far a point of the lamp moves the shadow in the map, and takes the share of the sample', () => {

		const rig = new AreaLightShadowRig( { width: 1.2, height: 0.5 } );
		rig.position.set( 1, 3, 2 );
		rig.lookAt( 0.2, 0, - 0.3 );
		rig.updateMatrixWorld( true );

		const { areaLight, shadowLight } = rig;
		const { shadow } = shadowLight;
		const camera = shadow.camera;
		const filter = new AreaShadowFilter( rig );
		shadow.updateMatrices( shadowLight );

		assert.strictEqual( shadow.filterNode, filter.filterNode );

		// A line from the receiver to a point of the lamp, seen by the shadow camera where it is 2.5 m away

		const receiver = new Vector3( 0.4, 0, 0.1 );
		const lamp = areaLight.localToWorld( new Vector3( 0.3 * rig.width, - 0.4 * rig.height, 0 ) );
		const center = areaLight.getWorldPosition( new Vector3() );
		const distance = ( point ) => - point.clone().applyMatrix4( camera.matrixWorldInverse ).z;
		const toMap = ( point ) => {

			const p = point.clone().project( camera );
			return [ p.x * 0.5 + 0.5, 0.5 - p.y * 0.5 ];

		};

		const blocker = receiver.clone().lerp( lamp, ( distance( receiver ) - 2.5 ) / ( distance( receiver ) - distance( lamp ) ) );
		assert.ok( Math.abs( distance( blocker ) - 2.5 ) < 1e-6 && Math.abs( distance( center ) ) < 1e-6 );

		const gap = 1 / 2.5 - 1 / distance( receiver );
		const extent = filter._updateExtent( new Vector4() );
		const from = toMap( receiver ), to = toMap( blocker );

		assert.ok( Math.abs( to[ 0 ] - from[ 0 ] - ( extent.x * 0.3 - extent.z * 0.4 ) * gap ) < 1e-6 );
		assert.ok( Math.abs( to[ 1 ] - from[ 1 ] - ( extent.y * 0.3 - extent.w * 0.4 ) * gap ) < 1e-6 );

		// One of 16 samples has a quarter of the width and of the height

		filter.setSample( 3, 16 );
		const share = filter._updateExtent( new Vector4() );
		assert.ok( share.sub( extent.multiplyScalar( 0.25 ) ).length() < 1e-12 );

		filter.dispose();
		assert.strictEqual( shadow.filterNode, null );

	} );

	it( 'compiles for standard and reversed depth', () => {

		const rig = new AreaLightShadowRig();
		const filter = new AreaShadowFilter( rig, { blockerSamples: 6, shadowSamples: 8 } );

		const depthTexture = new DepthTexture( 1024, 1024 );
		depthTexture.compareFunction = LessEqualCompare;

		for ( const reversed of [ false, true ] ) {

			const wgsl = generateCode( () => filter.filterNode( {
				depthTexture,
				shadowCoord: vec3( 0.5, 0.5, 0.4 ),
				shadow: rig.shadowLight.shadow,
				depthLayer: 0
			} ), 'wgsl', createWGSLRenderer( reversed ) );

			assert.ok( wgsl.includes( 'textureLoad(' ) );
			assert.ok( wgsl.includes( 'textureSampleCompare(' ) );

		}

	} );

} );

describe( 'LightLinking & LightLinkingManager', () => {

	it( 'converts channel indices to unsigned 32-bit bitmasks and matches light/shadow channels accurately', () => {

		assert.strictEqual( ALL_CHANNELS, 0xffffffff );
		assert.strictEqual( channelsToMask( [ 0, 2 ] ), 0b101 );
		assert.strictEqual( channelsToMask( [ 31 ] ), 0x80000000 );
		assert.strictEqual( channelsToMask( [ 0, 31 ] ), 0x80000001 );
		assert.strictEqual( channelsToMask( [] ), 0 );
		assert.strictEqual( channelsToMask( 'all' ), 0xffffffff );
		assert.strictEqual( channelsToMask( 'none' ), 0 );
		assert.strictEqual( channelsToMask( - 1 ), 0xffffffff );

		assert.throws( () => channelsToMask( [ 32 ] ), RangeError );
		assert.throws( () => channelsToMask( [ - 1 ] ), RangeError );

		const mesh = new Mesh( new BoxGeometry(), new MeshStandardMaterial() );
		const light = new PointLight();

		// Default: all channels match
		assert.strictEqual( matchesLightChannel( mesh, light ), true );
		assert.strictEqual( matchesShadowChannel( mesh, light ), true );

		setLightChannels( mesh, [ 0, 31 ] );
		setLightChannels( light, [ 31 ] );
		assert.strictEqual( matchesLightChannel( mesh, light ), true );

		setLightChannels( light, [ 1, 2 ] );
		assert.strictEqual( matchesLightChannel( mesh, light ), false );

		// Ancestor inheritance
		const group = new Group();
		const child = new Mesh( new BoxGeometry(), new MeshStandardMaterial() );
		group.add( child );
		setLightChannels( group, [ 2 ] );
		assert.strictEqual( matchesLightChannel( child, light ), true );

		setShadowChannels( mesh, [ 4 ] );
		setShadowChannels( light, [ 4, 5 ] );
		assert.strictEqual( matchesShadowChannel( mesh, light ), true );
		setShadowChannels( light, [ 5 ] );
		assert.strictEqual( matchesShadowChannel( mesh, light ), false );

	} );

	it( 'shares cloned materials strictly per distinct (material, mask) pair and restores cleanly', () => {

		const scene = new Scene();

		const keyLight = new PointLight( 0xffffff, 10 );
		const rimLight = new PointLight( 0x88ccff, 8 );
		const fillLight = new PointLight( 0xffeecc, 4 );
		setLightChannels( keyLight, [ 0 ] );
		setLightChannels( rimLight, [ 1 ] );
		setLightChannels( fillLight, [ 0, 1 ] );
		scene.add( keyLight, rimLight, fillLight );

		const sharedMat = new MeshStandardMaterial( { name: 'HeroMat', color: 0xcccccc } );
		const geom = new BoxGeometry();

		const meshA1 = new Mesh( geom, sharedMat );
		const meshA2 = new Mesh( geom, sharedMat );
		const meshB1 = new Mesh( geom, sharedMat );
		const meshB2 = new Mesh( geom, sharedMat );
		const meshAll = new Mesh( geom, sharedMat );
		const meshNone = new Mesh( geom, sharedMat );

		setLightChannels( meshA1, [ 0 ] );
		setLightChannels( meshA2, [ 0 ] );
		setLightChannels( meshB1, [ 1 ] );
		setLightChannels( meshB2, [ 1 ] );
		// meshAll keeps default ALL_CHANNELS
		setLightChannels( meshNone, [] );

		scene.add( meshA1, meshA2, meshB1, meshB2, meshAll, meshNone );

		const manager = new LightLinkingManager();
		const stats = manager.applyWebGPU( scene );

		// 5 linked meshes (A1, A2, B1, B2, None); meshAll receives every light so keeps original material
		assert.strictEqual( stats.linkedMeshes, 5 );
		// Only 3 cloned materials total: (sharedMat, ch0), (sharedMat, ch1), (sharedMat, none)
		assert.strictEqual( stats.clonedMaterials, 3 );
		assert.strictEqual( stats.lightsNodes, 3 );

		// Same (material, mask) meshes MUST share the exact same cloned material instance
		assert.strictEqual( meshA1.material, meshA2.material );
		assert.strictEqual( meshB1.material, meshB2.material );
		assert.notStrictEqual( meshA1.material, meshB1.material );
		assert.notStrictEqual( meshA1.material, sharedMat );
		assert.strictEqual( meshAll.material, sharedMat );

		// Verify matched lights per LightsNode
		assert.deepStrictEqual( meshA1.material.lightsNode.getLights(), [ keyLight, fillLight ] );
		assert.deepStrictEqual( meshB1.material.lightsNode.getLights(), [ rimLight, fillLight ] );
		assert.deepStrictEqual( meshNone.material.lightsNode.getLights(), [] );

		// Restore reverts every mesh back to its original material
		manager.restore( scene );
		assert.strictEqual( meshA1.material, sharedMat );
		assert.strictEqual( meshA2.material, sharedMat );
		assert.strictEqual( meshB1.material, sharedMat );
		assert.strictEqual( meshB2.material, sharedMat );
		assert.strictEqual( meshAll.material, sharedMat );
		assert.strictEqual( meshNone.material, sharedMat );

		manager.dispose();

	} );

	it( 'filters shadow casters per light shadowChannels and restores castShadow flags', () => {

		const scene = new Scene();
		const geom = new BoxGeometry();
		const mat = new MeshStandardMaterial();

		const casterCh0 = new Mesh( geom, mat );
		casterCh0.castShadow = true;
		setShadowChannels( casterCh0, [ 0 ] );

		const casterCh1 = new Mesh( geom, mat );
		casterCh1.castShadow = true;
		setShadowChannels( casterCh1, [ 1 ] );

		const nonCasterCh0 = new Mesh( geom, mat );
		nonCasterCh0.castShadow = false;
		setShadowChannels( nonCasterCh0, [ 0 ] );

		const keyLight = new DirectionalLight();
		setShadowChannels( keyLight, [ 0 ] );

		scene.add( casterCh0, casterCh1, nonCasterCh0, keyLight );

		const manager = new LightLinkingManager();
		const suppressed = manager.applyShadowPass( keyLight, scene );

		assert.strictEqual( suppressed, 1 );
		assert.strictEqual( casterCh0.castShadow, true );
		assert.strictEqual( casterCh1.castShadow, false );
		assert.strictEqual( nonCasterCh0.castShadow, false );

		manager.restoreShadowPass();
		assert.strictEqual( casterCh0.castShadow, true );
		assert.strictEqual( casterCh1.castShadow, true );
		assert.strictEqual( nonCasterCh0.castShadow, false );

		manager.dispose();

	} );

} );

describe( 'AOVPipeline, Cryptomatte MurmurHash3 & EXR Export', () => {

	it( 'matches canonical 32-bit MurmurHash3_x86_32 Cryptomatte test vectors', () => {

		assert.strictEqual( murmurHash3( '', 0 ), 0x00000000 );
		assert.strictEqual( murmurHash3( '', 1 ), 0x514e28b7 );
		assert.strictEqual( murmurHash3( '', 0xffffffff ), 0x81f16f39 );
		assert.strictEqual( murmurHash3( 'hello', 0 ), 0x248bfa47 );
		assert.strictEqual( murmurHash3( 'The quick brown fox jumps over the lazy dog', 0 ), 0x2e4ff723 );
		assert.strictEqual( murmurHash3( 'The quick brown fox jumps over the lazy dog', 0x9747b28c ), 0x2fa826cd );

		// Cryptomatte float32 conversion avoids NaN/Inf/denormal exponents
		assert.ok( Number.isFinite( cryptomatteHashToFloat( 0x7f800001 ) ) ); // NaN bit pattern remapped
		assert.ok( Number.isFinite( cryptomatteHashToFloat( 0x7f800000 ) ) ); // +Inf bit pattern remapped
		assert.ok( Number.isFinite( cryptomatteHashToFloat( 0x00000001 ) ) ); // denormal bit pattern remapped
		assert.ok( Number.isFinite( cryptomatteHashToFloat( murmurHash3( 'HeroCharacter', 0 ) ) ) );

		// Deterministic distinct preview colors
		const black = idToColor( 0 );
		assert.strictEqual( black.r, 0 );
		assert.strictEqual( black.g, 0 );
		assert.strictEqual( black.b, 0 );

		const c1 = idToColor( murmurHash3( 'HeroCharacter' ) );
		const c1Repeat = idToColor( murmurHash3( 'HeroCharacter' ) );
		const c2 = idToColor( murmurHash3( 'StudioFloor' ) );

		assert.strictEqual( c1.getHex(), c1Repeat.getHex() );
		assert.notStrictEqual( c1.getHex(), c2.getHex() );

	} );

	it( 'assignObjectIds populates deterministic hashes, colors, and Cryptomatte manifests in object and material modes', () => {

		function buildTestScene() {

			const s = new Scene();
			const geom = new BoxGeometry();
			const chrome = new MeshStandardMaterial( { name: 'ChromeMat' } );
			const velvet = new MeshStandardMaterial( { name: 'VelvetMat' } );

			const hero = new Mesh( geom, chrome );
			hero.name = 'HeroSculpture';
			const trim = new Mesh( geom, chrome );
			trim.name = 'ChromeTrim';
			const backdrop = new Mesh( geom, velvet );
			backdrop.name = 'StudioBackdrop';

			s.add( hero, trim, backdrop );
			return { s, hero, trim, backdrop };

		}

		const a = buildTestScene();
		const b = buildTestScene();

		const manifestA = assignObjectIds( a.s, 'object' );
		const manifestB = assignObjectIds( b.s, 'object' );

		assert.deepStrictEqual( manifestA, manifestB );
		assert.strictEqual( Object.keys( manifestA ).length, 3 );
		assert.strictEqual( manifestA.HeroSculpture, murmurHash3( 'HeroSculpture' ).toString( 16 ).padStart( 8, '0' ) );
		assert.strictEqual( a.hero.userData.objectIdHash, murmurHash3( 'HeroSculpture' ) );
		assert.ok( a.hero.userData.objectIdColor.isColor );
		assert.notStrictEqual( a.hero.userData.objectIdHash, a.trim.userData.objectIdHash );

		// Material mode groups meshes sharing ChromeMat under identical ID and manifest entry
		const matManifest = assignObjectIds( a.s, 'material' );
		assert.strictEqual( Object.keys( matManifest ).length, 2 );
		assert.strictEqual( a.hero.userData.objectIdHash, a.trim.userData.objectIdHash );
		assert.strictEqual( a.hero.userData.objectIdColor.getHex(), a.trim.userData.objectIdColor.getHex() );
		assert.notStrictEqual( a.hero.userData.objectIdHash, a.backdrop.userData.objectIdHash );
		assert.strictEqual( matManifest.ChromeMat, murmurHash3( 'ChromeMat' ).toString( 16 ).padStart( 8, '0' ) );

		assert.throws( () => assignObjectIds( a.s, 'invalid' ) );

	} );

	it( 'configures MRT AOVs, returns all standardized AOV nodes, exports sorted manifest JSON, and writes valid OpenEXR bytes', async () => {

		const scene = new Scene();
		const camera = new PerspectiveCamera( 45, 16 / 9, 0.1, 100 );
		const meshB = new Mesh( new BoxGeometry(), new MeshStandardMaterial( { name: 'MatB' } ) );
		meshB.name = 'Zebra';
		const meshA = new Mesh( new BoxGeometry(), new MeshStandardMaterial( { name: 'MatA' } ) );
		meshA.name = 'Alpha';
		scene.add( meshB, meshA );

		const pipeline = new AOVPipeline( scene, camera );

		for ( const channel of AOV_CHANNELS ) {

			const node = pipeline.getPassTexture( channel );
			assert.ok( node && node.isNode, `Expected valid TSL node for AOV "${ channel }"` );

		}

		assert.throws( () => pipeline.getPassTexture( 'doesNotExist' ) );

		// Manifest JSON has deterministically sorted keys
		const jsonStr = pipeline.exportManifestJSON( false );
		const parsed = JSON.parse( jsonStr );
		assert.deepStrictEqual( Object.keys( parsed ), [ 'Alpha', 'Zebra' ] );
		assert.strictEqual( parsed.Alpha, murmurHash3( 'Alpha' ).toString( 16 ).padStart( 8, '0' ) );

		// Verify genuine OpenEXR binary export (magic number 0x76 0x2f 0x31 0x01)
		const width = 4;
		const height = 4;
		const pixels = new Float32Array( width * height * 4 );

		for ( let i = 0; i < pixels.length; i += 4 ) {

			pixels[ i ] = 1.5; // HDR linear R > 1
			pixels[ i + 1 ] = 0.5;
			pixels[ i + 2 ] = 0.25;
			pixels[ i + 3 ] = 1.0;

		}

		const dataTexture = new DataTexture( pixels, width, height, RGBAFormat, FloatType );
		const exrHalf = await pipeline.exportAOVToEXR( dataTexture, { type: HalfFloatType } );
		assert.ok( exrHalf instanceof Uint8Array );
		assert.ok( exrHalf.byteLength > 64 );
		// OpenEXR magic header: 0x76, 0x2f, 0x31, 0x01
		assert.strictEqual( exrHalf[ 0 ], 0x76 );
		assert.strictEqual( exrHalf[ 1 ], 0x2f );
		assert.strictEqual( exrHalf[ 2 ], 0x31 );
		assert.strictEqual( exrHalf[ 3 ], 0x01 );

		const exrFloat = await pipeline.exportAOVToEXR( dataTexture, { type: FloatType } );
		assert.ok( exrFloat instanceof Uint8Array );
		assert.strictEqual( exrFloat[ 0 ], 0x76 );
		assert.strictEqual( exrFloat[ 1 ], 0x2f );
		assert.strictEqual( exrFloat[ 2 ], 0x31 );
		assert.strictEqual( exrFloat[ 3 ], 0x01 );

		pipeline.dispose();
		assert.strictEqual( pipeline.passNode, null );

	} );

} );
