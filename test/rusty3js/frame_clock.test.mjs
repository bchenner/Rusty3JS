import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { Color, NodeFrame, NoToneMapping, PerspectiveCamera, Scene, SRGBColorSpace } from 'three/webgpu';

import { createCinemaPipeline } from '../../examples/jsm/cine/CinemaPipeline.js';
import { FrameClock } from '../../examples/jsm/offline/FrameClock.js';
import { OfflineAccumulatorWebGPU } from '../../examples/jsm/offline/OfflineAccumulatorWebGPU.js';

// A renderer that draws nothing. Like the real one it updates a pass once per frame of its node system.
function createRenderer() {

	const nodeFrame = new NodeFrame();
	const pass = { getUpdateBeforeType: () => 'frame', updateReference: () => pass, updateBefore: ( frame ) => updates.push( { id: frame.frameId, time: frame.time, deltaTime: frame.deltaTime } ) };
	const updates = [];
	let target = null, running = false;

	// The first render starts it, and it counts a frame at once
	const start = () => {

		if ( running === false ) nodeFrame.update();
		running = true;

	};

	return {
		_nodes: { nodeFrame },
		_animation: { start },
		updates,
		autoClear: true,
		dithering: false,
		toneMapping: NoToneMapping,
		outputColorSpace: SRGBColorSpace,
		xr: { enabled: false },
		shadowMap: { enabled: false },
		hasFeature: () => false,
		getDrawingBufferSize: ( size ) => size.set( 8, 8 ),
		getRenderTarget: () => target,
		setRenderTarget: ( value ) => target = value,
		getClearColor: ( color ) => color.copy( new Color( 0 ) ),
		getClearAlpha: () => 1,
		setClearColor: () => {},
		clear: () => {},
		render: () => {

			start();
			nodeFrame.updateBeforeNode( pass );

		}
	};

}

const round = ( values ) => values.map( ( value ) => Number( value.toFixed( 6 ) ) );

describe( 'FrameClock', () => {

	it( 'updates the passes of the second frame when the first one starts the animation loop', () => {

		const renderer = createRenderer();

		FrameClock.of( renderer ).run( ( clock ) => {

			for ( const index of [ 0, 1, 2 ] ) {

				clock.set( index / 30, 1 / 30, index );
				renderer.render();

			}

		} );

		assert.deepStrictEqual( round( renderer.updates.map( ( u ) => u.time * 30 ) ), [ 0, 1, 2 ] );

	} );

	it( 'updates passes in every set(), also without a tick of the display in between', () => {

		const renderer = createRenderer();

		renderer.render();
		renderer.render();
		assert.strictEqual( renderer.updates.length, 1, 'without the clock the second render shows the first picture' );

		FrameClock.of( renderer ).run( ( clock ) => {

			for ( const index of [ 0, 1, 2, 2, 1, 0 ] ) {

				clock.set( index / 30, 1 / 30, index );
				renderer.render();

			}

		} );

		assert.strictEqual( renderer.updates.length, 7 );
		assert.deepStrictEqual( round( renderer.updates.slice( 1 ).map( ( u ) => u.time * 30 ) ), [ 0, 1, 2, 2, 1, 0 ] );
		assert.strictEqual( new Set( renderer.updates.map( ( u ) => u.id ) ).size, 7 );

	} );

	it( 'gives the same frame numbers whenever a render starts', () => {

		const ids = [ 0, 47 ].map( ( ticks ) => {

			const renderer = createRenderer();
			const clock = FrameClock.of( renderer );

			for ( let frame = 0; frame < 4; frame ++ ) {

				for ( let i = 0; i < ticks; i ++ ) renderer._nodes.nodeFrame.update();

				clock.run( () => {

					clock.set( frame, 1, frame );
					renderer.render();

				} );

			}

			return renderer.updates.map( ( u ) => u.id );

		} );

		assert.deepStrictEqual( ids[ 0 ], ids[ 1 ] );
		assert.strictEqual( ids[ 0 ][ 3 ] - ids[ 0 ][ 0 ], 3 );

	} );

	it( 'keeps the noise pattern of a frame that is rendered again', () => {

		const renderer = createRenderer();

		FrameClock.of( renderer ).run( ( clock ) => {

			for ( const index of [ 5, 900, 5 ] ) {

				clock.set( 0, 1, index );
				renderer.render();

			}

		} );

		const [ first, , again ] = renderer.updates.map( ( u ) => u.id );

		for ( const period of [ 4, 6, 64 ] ) assert.strictEqual( first % period, again % period );

	} );

	it( 'gives the counter back, after errors and promises too', async () => {

		const renderer = createRenderer();
		const clock = FrameClock.of( renderer );
		const { nodeFrame } = renderer._nodes;

		renderer.render();
		Object.assign( nodeFrame, { frameId: 12, time: 3, deltaTime: 0.5 } );

		const check = () => assert.deepStrictEqual( [ nodeFrame.frameId, nodeFrame.time, nodeFrame.deltaTime ], [ 12, 3, 0.5 ] );

		assert.strictEqual( clock.run( () => clock.run( () => clock.set( 1, 1, 1 ) ) ?? 'done' ), 'done' );
		check();

		assert.throws( () => clock.run( () => {

			clock.set( 1, 1, 1 );
			throw new Error( 'stop' );

		} ), /stop/ );
		check();

		assert.strictEqual( await clock.run( async () => {

			clock.set( 1, 1, 1 );
			await null;
			nodeFrame.update();
			return 'later';

		} ), 'later' );
		check();

	} );

	it( 'does nothing for renderers without a node system', () => {

		assert.strictEqual( FrameClock.of( {} ).run( ( clock ) => clock.set( 1, 1, 1 ) ?? 'done' ), 'done' );

	} );

} );

describe( 'Frames rendered in one go', () => {

	const samples = ( renderer ) => renderer.updates.map( ( u ) => u.time );

	it( 'OfflineAccumulatorWebGPU updates the scene in every sub-sample', async () => {

		for ( const method of [ 'renderFrameSync', 'renderFrame' ] ) {

			const renderer = createRenderer();
			const accumulator = new OfflineAccumulatorWebGPU( renderer, { fps: 10, spatialSamples: 2, temporalSamples: 4 } );
			const times = [];

			for ( const frameIndex of [ 3, 4 ] ) {

				await accumulator[ method ]( {
					scene: new Scene(),
					camera: new PerspectiveCamera(),
					frameIndex,
					updateScene: ( time ) => void times.push( time )
				} );

			}

			assert.strictEqual( times.length, 16 );
			assert.deepStrictEqual( samples( renderer ), times );
			assert.deepStrictEqual( round( renderer.updates.map( ( u ) => u.deltaTime ) ), new Array( 16 ).fill( 0.0125 ) );

		}

	} );

	it( 'CinemaPipeline updates the scene in every frame and in every warm-up pass', () => {

		const renderer = createRenderer();
		const pipeline = createCinemaPipeline( renderer, new Scene(), new PerspectiveCamera(), { cinePost: false, fps: 10 } );

		for ( let frame = 0; frame < 3; frame ++ ) pipeline.renderFrame( frame );

		assert.deepStrictEqual( round( samples( renderer ) ), [ 0, 0.1, 0.2 ] );

		renderer.updates.length = 0;
		pipeline.notifyCameraCut( { warmUpFrames: 4 } );
		pipeline.renderFrame( 7 );

		assert.deepStrictEqual( round( samples( renderer ) ), [ 0.7, 0.7, 0.7, 0.7, 0.7 ] );

		const ids = renderer.updates.map( ( u ) => u.id );
		assert.deepStrictEqual( ids.map( ( id ) => id - ids[ 0 ] ), [ 0, 1, 2, 3, 4 ] );

	} );

} );
