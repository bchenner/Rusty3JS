import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	DirectionalLight,
	LightsNode,
	Mesh,
	MeshBasicNodeMaterial,
	NoToneMapping,
	PerspectiveCamera,
	PlaneGeometry,
	SRGBColorSpace,
	Scene,
	WGSLNodeBuilder,
	WebGPUCoordinateSystem
} from 'three/webgpu';
import { context, vec3 } from 'three/tsl';

import {
	GOBO_PRESETS,
	createGoboTexture,
	GoboLightProjector
} from '../../examples/jsm/lights/GoboLightProjector.js';

import {
	computeLightingAdjustments,
	applyLightingAdjustments,
	autoTuneSceneLighting
} from '../../examples/jsm/cine/AutoLightingTuner.js';

import { StudioLightRig } from '../../examples/jsm/cine/StudioLightRig.js';

import {
	shorelineFoamNode,
	createWaterMaterial
} from '../../examples/jsm/tsl/materials/WaterSurfaceNode.js';

function createWGSLRenderer() {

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
		lighting: { enabled: true },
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

function makeExposureFrame( width, height, exposureGain ) {

	const rgba = new Uint8Array( width * height * 4 );

	for ( let y = 0; y < height; y ++ ) {

		for ( let x = 0; x < width; x ++ ) {

			const inSubject = x >= width * 0.3 && x < width * 0.7 && y >= height * 0.3 && y < height * 0.7;
			const base = inSubject ? ( x < width * 0.5 ? 175 : 75 ) : 34;
			const v = Math.min( 255, Math.max( 0, Math.round( base * exposureGain ) ) );
			const o = ( y * width + x ) * 4;
			rgba[ o ] = v;
			rgba[ o + 1 ] = Math.round( v * 0.96 );
			rgba[ o + 2 ] = Math.round( v * 0.92 );
			rgba[ o + 3 ] = 255;

		}

	}

	return rgba;

}

describe( 'Rusty3JS v0.5.0 Cinema Lighting Gobos, Auto-Tuner & Shoreline Water Foam', () => {

	it( 'generates all 6 cinema gobo light-cookie textures with non-trivial contrast and optical defocus blur', () => {

		const expected = [
			'VENETIAN_BLINDS',
			'DAPPLED_FOLIAGE',
			'WINDOW_MULLIONS',
			'CATHEDRAL_ARCH',
			'SOFTBOX_GRID',
			'CONCRETE_SLATS'
		];

		assert.equal( Object.isFrozen( GOBO_PRESETS ), true );

		for ( const preset of expected ) {

			const handle = createGoboTexture( preset, { size: 64 } );
			assert.ok( handle.texture && handle.texture.isDataTexture );
			assert.equal( handle.size, 64 );
			assert.equal( handle.preset, preset );

			let minV = 255;
			let maxV = 0;
			const data = handle.data;

			for ( let i = 0; i < data.length; i += 4 ) {

				const v = data[ i ];
				if ( v < minV ) minV = v;
				if ( v > maxV ) maxV = v;

			}

			assert.ok( maxV - minV > 120, `${ preset } gobo must have crisp light/shadow pattern (range ${ minV }..${ maxV })` );
			handle.dispose();

		}

		// Projector attaches SpotLight + map + target cleanly
		const proj = new GoboLightProjector( {
			preset: 'VENETIAN_BLINDS',
			textureSize: 64,
			position: [ 4, 5, 3 ],
			target: [ 0, 1, 0 ],
			intensity: 45
		} );

		assert.equal( proj.isGoboLightProjector, true );
		assert.equal( proj.preset, 'VENETIAN_BLINDS' );
		assert.ok( proj.light && proj.light.isSpotLight );
		assert.ok( proj.light.map && proj.light.map.isDataTexture );

		proj.setPreset( 'DAPPLED_FOLIAGE', { size: 64 } );
		assert.equal( proj.preset, 'DAPPLED_FOLIAGE' );
		proj.aimAt( [ 1, 0.5, - 1 ] );
		assert.equal( proj.light.target.position.x, 1 );

		proj.dispose();

	} );

	it( 'AutoLightingTuner diagnoses blown highlights, crushed blacks, and converges a closed-loop session', async () => {

		// 1. Over-exposed blown highlights -> reduces exposure & key
		const blownAdj = computeLightingAdjustments( {
			score: 42,
			grade: 'F',
			clippedPercent: 24.0,
			crushedPercent: 0.2,
			shadowFloorLuma: 0.08,
			keyToFillRatio: 4.0,
			absSubjectSeparationStops: 1.2,
			highlightP99Luma: 1.0
		}, 'STUDIO_PORTRAIT' );

		assert.ok( blownAdj.exposureGain < 0.95, `Expected exposureGain < 0.95 for blown frame, got ${ blownAdj.exposureGain }` );
		assert.ok( blownAdj.keyGain < 0.98 );
		assert.equal( blownAdj.converged, false );

		// 2. Crushed blacks & flat ratio -> lifts fill/env and adjusts key
		const crushedAdj = computeLightingAdjustments( {
			score: 38,
			grade: 'F',
			clippedPercent: 0.0,
			crushedPercent: 28.0,
			shadowFloorLuma: 0.002,
			keyToFillRatio: 1.2,
			absSubjectSeparationStops: 0.2,
			highlightP99Luma: 0.22
		}, 'STUDIO_PORTRAIT' );

		assert.ok( crushedAdj.exposureGain > 1.05 );
		assert.ok( crushedAdj.rimGain > 1.05 );
		assert.ok( crushedAdj.actions.length >= 3 );

		// 3. applyLightingAdjustments scales StudioLightRig + renderer exposure safely
		const rig = new StudioLightRig( { preset: 'THREE_POINT' } );
		const initKey = rig.keyLight.intensity;
		const mockRenderer = { toneMappingExposure: 1.0 };
		applyLightingAdjustments( rig, { exposureGain: 0.8, keyGain: 1.25, fillGain: 0.9, rimGain: 1.1, envGain: 1.0 }, mockRenderer );
		assert.ok( Math.abs( rig.keyLight.intensity - initKey * 1.25 ) < 1e-5 );
		assert.ok( Math.abs( mockRenderer.toneMappingExposure - 0.8 ) < 1e-5 );
		rig.dispose();

		// 4. Closed-loop autoTuneSceneLighting converges a severely over-exposed synthetic camera
		const simRenderer = { toneMappingExposure: 2.3 };
		const simRig = new StudioLightRig( { preset: 'THREE_POINT' } );

		const result = await autoTuneSceneLighting( {
			lights: simRig,
			renderer: simRenderer,
			target: 'STUDIO_PORTRAIT',
			maxIterations: 6,
			targetScore: 70,
			captureFrame: () => ( {
				rgba: makeExposureFrame( 64, 64, simRenderer.toneMappingExposure ),
				width: 64,
				height: 64
			} )
		} );

		assert.ok( result.iterations >= 1 && result.iterations <= 6 );
		assert.ok( result.finalScore >= result.initialScore, `Expected finalScore (${ result.finalScore }) >= initialScore (${ result.initialScore })` );
		assert.ok( simRenderer.toneMappingExposure < 2.3, 'Expected closed-loop tuner to pull down over-exposed exposure' );
		simRig.dispose();

	} );

	it( 'WaterSurfaceNode shorelineFoamNode compiles cleanly to WGSL with zero negative-base pow() hazards', () => {

		const foam = shorelineFoamNode( 0.25, {
			depthThreshold: 1.2,
			strength: 0.9
		} );

		assert.ok( foam && foam.isNode );

		const mat = createWaterMaterial( 'OCEAN_GOLDEN', {
			shorelineFoam: {
				shoreCenter: [ 0, 0 ],
				islandRadius: 4.5,
				depthThreshold: 1.25,
				strength: 0.92
			}
		} );

		assert.ok( mat.userData.waterUniforms.shoreline );

		// Compile full WebGPU WGSL shader via WGSLNodeBuilder
		const scene = new Scene();
		const sun = new DirectionalLight( 0xffffff, 2.5 );
		sun.position.set( 4, 8, 5 );
		scene.add( sun );

		const mesh = new Mesh( new PlaneGeometry( 12, 12, 8, 8 ), mat );
		mesh.rotation.x = - Math.PI / 2;
		scene.add( mesh );

		const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
		camera.position.set( 0, 4, 8 );
		camera.lookAt( 0, 0, 0 );

		const renderer = createWGSLRenderer();
		const builder = new WGSLNodeBuilder( mesh, renderer );
		builder.scene = scene;
		builder.camera = camera;
		builder.lightsNode = new LightsNode().setLights( [ sun ] );
		builder.build();

		assert.ok( builder.vertexShader && builder.vertexShader.length > 200 );
		assert.ok( builder.fragmentShader && builder.fragmentShader.length > 200 );

		// Verify isolated shorelineFoamNode WGSL emits zero pow() calls
		const basicMat = new MeshBasicNodeMaterial();
		basicMat.colorNode = vec3( foam, foam, foam );
		const basicMesh = new Mesh( mesh.geometry, basicMat );
		const basicBuilder = new WGSLNodeBuilder( basicMesh, renderer );
		basicBuilder.scene = scene;
		basicBuilder.camera = camera;
		basicBuilder.build();

		assert.equal( /\bpow\s*\(/.test( basicBuilder.fragmentShader ), false, 'shorelineFoamNode WGSL must emit zero pow() calls' );

		basicMat.dispose();
		mat.dispose();
		mesh.geometry.dispose();

	} );

} );
