import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { BasicShadowMap, DepthTexture, DirectionalLight, FloatType, HalfFloatType, LessEqualCompare, PCFShadowMap, PerspectiveCamera, PointLight, Scene, SpotLight, VSMShadowMap, WebGPUCoordinateSystem } from 'three/webgpu';
import { vec3 } from 'three/tsl';

import { generateCode } from '../unit/tsl/code.js';
import { OfflineAccumulator } from '../../examples/jsm/offline/OfflineAccumulator.js';
import { OfflineAccumulatorWebGPU } from '../../examples/jsm/offline/OfflineAccumulatorWebGPU.js';
import { createPCSSFilter } from '../../examples/jsm/tsl/shadows/PCSSShadowNode.js';
import { SampledPointShadowFilter, SampledShadowFilter, useSampledShadows } from '../../examples/jsm/tsl/shadows/SampledShadowFilter.js';
import { sampleIndex, sampleNoise } from '../../examples/jsm/tsl/utils/SampleNoise.js';

const wgsl = ( callback ) => generateCode( callback, 'wgsl', {
	backend: { isWebGPUBackend: true, compatibilityMode: false, utils: { getTextureSampleData: () => ( { primarySamples: 1 } ) } },
	coordinateSystem: WebGPUCoordinateSystem,
	reversedDepthBuffer: false,
	hasCompatibility: () => true,
	debug: { diagnostics: { keywords: false } }
} );

function createScene() {

	const scene = new Scene();
	const lights = [ new DirectionalLight(), new SpotLight(), new PointLight(), new DirectionalLight(), new DirectionalLight() ];
	lights.forEach( ( light, i ) => light.castShadow = i < 4 );
	lights[ 3 ].shadow.filterNode = createPCSSFilter();
	scene.add( ...lights );
	return { scene, lights, filters: () => lights.map( ( light ) => light.shadow.filterNode ) };

}

describe( 'Noise of accumulated samples', () => {

	it( 'each sample has its own number, and the shadows get a filter that uses it', () => {

		const { scene, lights, filters } = createScene();
		const own = lights[ 3 ].shadow.filterNode;
		const renderer = {
			shadowMap: { enabled: true, type: PCFShadowMap }, autoClear: true, toneMapping: 0, _nodes: { nodeFrame: { update() {} } },
			getDrawingBufferSize: ( size ) => size.set( 8, 8 ), getRenderTarget: () => null, setRenderTarget() {}, getClearColor() {}, getClearAlpha: () => 1, setClearColor() {}, clear() {}, render() {}, hasFeature: () => false
		};

		const seen = [];
		const accumulator = new OfflineAccumulatorWebGPU( renderer, { spatialSamples: 3, temporalSamples: 2 } );
		accumulator.renderFrameSync( { scene, camera: new PerspectiveCamera(), frameIndex: 4, resolveToOutput: false, renderSample: () => seen.push( sampleIndex.value ) } );

		assert.deepStrictEqual( seen, [ 0, 1, 2, 3, 4, 5 ] );
		assert.strictEqual( sampleIndex.value, 0, 'a picture with one sample does not change' );
		assert.deepStrictEqual( filters(), [ SampledShadowFilter, SampledShadowFilter, SampledPointShadowFilter, own, null ] );

	} );

	it( 'sums the samples in 32-bit floats if the GPU can blend and filter them', () => {

		const types = ( Accumulator, names, options ) => {

			const renderer = { hasFeature: ( name ) => names.includes( name ), extensions: { has: ( name ) => names.includes( name ) } };
			const accumulator = new Accumulator( renderer, options );
			accumulator._ensureTargets( 8, 8 );
			return [ accumulator._sampleTarget.texture.type, accumulator.accumulationTarget.texture.type ];

		};

		for ( const [ Accumulator, blend, filter ] of [[ OfflineAccumulatorWebGPU, 'float32-blendable', 'float32-filterable' ], [ OfflineAccumulator, 'EXT_float_blend', 'OES_texture_float_linear' ]] ) {

			assert.deepStrictEqual( types( Accumulator, [ blend, filter ] ), [ HalfFloatType, FloatType ] );
			assert.deepStrictEqual( types( Accumulator, [ blend ] ), [ HalfFloatType, HalfFloatType ] );
			assert.deepStrictEqual( types( Accumulator, [ filter ] ), [ HalfFloatType, HalfFloatType ] );
			assert.deepStrictEqual( types( Accumulator, [ blend, filter ], { type: HalfFloatType } ), [ HalfFloatType, HalfFloatType ] );

		}

	} );

	it( 'shadow maps without noise keep their filter', () => {

		for ( const shadowMap of [ { enabled: true, type: BasicShadowMap }, { enabled: true, type: VSMShadowMap }, { enabled: false, type: PCFShadowMap } ] ) {

			const { scene, lights, filters } = createScene();
			useSampledShadows( scene, { shadowMap } );
			assert.deepStrictEqual( filters(), [ null, null, null, lights[ 3 ].shadow.filterNode, null ] );

		}

	} );

	it( 'the filters move the noise on for each sample', () => {

		const { shadow } = new DirectionalLight();
		const depthTexture = new DepthTexture( 64, 64 );
		depthTexture.compareFunction = LessEqualCompare;

		for ( const filter of [ SampledShadowFilter, createPCSSFilter() ] ) {

			const code = wgsl( () => filter( { depthTexture, shadowCoord: vec3( 0.5, 0.5, 0.4 ), shadow, depthLayer: 0 } ) );
			assert.match( code, /textureSampleCompare/ );
			assert.match( code, /vec2<f32>\( 5\.588238, 3\.14159265 \) \* / );

		}

		assert.match( wgsl( () => sampleNoise() ), /fract\( .*0\.6180339887498949/ );

	} );

} );
