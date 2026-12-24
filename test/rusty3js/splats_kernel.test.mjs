import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { PerspectiveCamera } from 'three';

import { createProceduralSplatScene, GaussianSplatCloud, sortSplatsByDepth } from '../../examples/jsm/scene/GaussianSplatCloud.js';
import { setRustyWasmEnabled, wasmLoadSplats, wasmSortSplatsByDepth } from '../../examples/jsm/wasm/RustyWasmCore.js';

/** Random numbers from 0 to 1 that are the same each time. */
function createRandom( seed ) {

	return () => ( seed = ( seed * 48271 ) % 2147483647 ) / 2147483647;

}

/** Splats of all shapes, from round ones to thin needles and flat discs. */
function createSplats( count, seed ) {

	const random = createRandom( seed ), rotations = new Float32Array( count * 4 );

	for ( let i = 0; i < count; i ++ ) {

		const q = Array.from( { length: 4 }, () => random() - 0.5 ), length = Math.hypot( ...q );
		rotations.set( q.map( ( v ) => v / length ), i * 4 );

	}

	return {
		count,
		positions: new Float32Array( count * 3 ).map( () => random() * 20 - 10 ),
		scales: new Float32Array( count * 3 ).map( () => 0.002 * 500 ** random() ),
		colors: new Float32Array( count * 3 ).map( random ),
		opacities: new Float32Array( count ).map( random ),
		rotations
	};

}

function createCamera( x, y, z ) {

	const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
	camera.position.set( x, y, z );
	camera.lookAt( 0, 0, 0 );
	return camera;

}

/** Runs a function with the kernels and without them. */
function both( run ) {

	setRustyWasmEnabled( true );
	const kernel = run();
	setRustyWasmEnabled( false );
	const js = run();
	setRustyWasmEnabled( true );
	return [ kernel, js ];

}

describe( 'Splat kernels', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	it( 'sorts exactly as the JavaScript version does', () => {

		for ( const count of [ 1, 2, 3, 4, 5, 63, 64, 1000, 4097 ] ) {

			const { positions } = createSplats( count, count ), forward = [ 0.48, - 0.6, 0.64 ];
			if ( count === 64 ) positions.fill( 2 );
			if ( count === 1000 ) positions[ 30 ] = NaN;
			const [ kernel, js ] = both( () => sortSplatsByDepth( positions, count, [ 1, 2, 3 ], forward ) );
			assert.equal( kernel.backend, 'wasm' );
			assert.equal( js.backend, 'js' );
			assert.deepEqual( kernel.order, js.order );
			assert.deepEqual( Uint32Array.from( js.order ).sort(), Uint32Array.from( { length: count }, ( _, i ) => i ) );

		}

	} );

	it( 'keeps near splats in order when some are very far away', () => {

		const random = createRandom( 3 ), count = 3000;
		const positions = new Float32Array( count * 3 ).map( ( _, i ) => i % 3 === 2 ? - 5 * random() : random() );
		positions[ 2 ] = - 5000;

		for ( const { order } of both( () => sortSplatsByDepth( positions, count, [ 0, 0, 0 ], [ 0, 0, - 1 ] ) ) ) {

			assert.equal( order[ 0 ], 0 );
			for ( let i = 1; i < count; i ++ ) assert.ok( positions[ order[ i ] * 3 + 2 ] > positions[ order[ i - 1 ] * 3 + 2 ] - 0.0025 );

		}

	} );

	it( 'covers each ellipsoid as seen from the camera', () => {

		const data = createSplats( 2051, 9 ), camera = createCamera( 7, 4, 9 );
		const clouds = both( () => {

			const cloud = new GaussianSplatCloud( data, { splatScale: 1.3, opacityScale: 1.2, minOpacity: 0.1, maxSplatSize: 0.8 } );
			cloud.updateForCamera( camera );
			return cloud;

		} );

		const right = [ ...camera.matrixWorld.elements ].slice( 0, 3 ), up = [ ...camera.matrixWorld.elements ].slice( 4, 7 );
		const dot = ( a, b ) => a[ 0 ] * b[ 0 ] + a[ 1 ] * b[ 1 ] + a[ 2 ] * b[ 2 ];

		for ( const cloud of clouds ) {

			const { order } = sortSplatsByDepth( data.positions, data.count, camera.position, [ - camera.matrixWorld.elements[ 8 ], - camera.matrixWorld.elements[ 9 ], - camera.matrixWorld.elements[ 10 ] ] );
			const matrices = cloud.instancedMesh.instanceMatrix.array, colours = cloud.instancedMesh.instanceColor.array;

			for ( let i = 0; i < data.count; i ++ ) {

				const index = order[ i ], m = matrices.subarray( i * 16, i * 16 + 16 );
				const [ x, y, z, w ] = data.rotations.subarray( index * 4 ), scales = data.scales.subarray( index * 3, index * 3 + 3 );
				const axes = [
					[ 1 - 2 * ( y * y + z * z ), 2 * ( x * y + w * z ), 2 * ( x * z - w * y ) ],
					[ 2 * ( x * y - w * z ), 1 - 2 * ( x * x + z * z ), 2 * ( y * z + w * x ) ],
					[ 2 * ( x * z + w * y ), 2 * ( y * z - w * x ), 1 - 2 * ( x * x + y * y ) ]
				];

				// How far the ellipsoid reaches in a direction of the screen, and how far the ellipse does
				const shown = Math.min( 1, data.opacities[ index ] * 1.2 ), grow = shown < 0.1 ? 0 : 1.3 * ( 0.35 + 0.65 * Math.sqrt( shown ) );
				const reach = ( d ) => grow * Math.hypot( ...axes.map( ( axis, k ) => dot( axis, d ) * scales[ k ] ) );
				const columns = [ m.subarray( 0, 3 ), m.subarray( 4, 7 ) ], sizes = columns.map( ( column ) => Math.hypot( ...column ) );
				assert.deepEqual( [ ...m.subarray( 12 ) ], [ ...data.positions.subarray( index * 3, index * 3 + 3 ), 1 ] );
				for ( let k = 0; k < 3; k ++ ) assert.ok( Math.abs( colours[ i * 3 + k ] - data.colors[ index * 3 + k ] * ( 0.35 + 0.65 * shown ) ) < 1e-6 );
				if ( Math.max( ...sizes ) > 0.799 || Math.min( ...sizes ) < 0.0025 ) continue; // cut to the largest or smallest size

				for ( let angle = 0; angle < 3; angle += 0.4 ) {

					const d = right.map( ( r, k ) => r * Math.cos( angle ) + up[ k ] * Math.sin( angle ) );
					assert.ok( Math.abs( Math.hypot( ...columns.map( ( column ) => dot( column, d ) ) ) - reach( d ) ) < 2e-6, `splat ${ index }` );

				}

			}

		}

	} );

	it( 'gives the same picture with and without the kernel', () => {

		for ( const preset of [ 'NEON_GARDEN', 'CRYSTAL_CAVERN', 'GOLDEN_ARCH' ] ) {

			const data = createProceduralSplatScene( { preset, count: 3000, seed: 4 } );
			const [ a, b ] = both( () => {

				const cloud = new GaussianSplatCloud( data );
				cloud.updateForCamera( createCamera( 3, 2, 6 ) );
				return cloud.instancedMesh;

			} );

			const outer = ( m, i, j, k ) => m[ i + j ] * m[ i + k ] + m[ i + 4 + j ] * m[ i + 4 + k ]; // the same for both directions of an axis

			for ( let i = 0; i < data.count * 16; i += 16 ) {

				for ( let j = 0; j < 3; j ++ ) for ( let k = j; k < 3; k ++ ) assert.ok( Math.abs( outer( a.instanceMatrix.array, i, j, k ) - outer( b.instanceMatrix.array, i, j, k ) ) < 1e-6 );
				for ( let j = 12; j < 16; j ++ ) assert.equal( a.instanceMatrix.array[ i + j ], b.instanceMatrix.array[ i + j ] );

			}

			for ( let i = 0; i < data.count * 3; i ++ ) assert.ok( Math.abs( a.instanceColor.array[ i ] - b.instanceColor.array[ i ] ) < 1e-6 );

		}

	} );

	it( 'works again only when something has changed', () => {

		for ( const on of [ true, false ] ) {

			setRustyWasmEnabled( on );
			const data = createSplats( 500, 2 ), camera = createCamera( 0, 3, 9 ), cloud = new GaussianSplatCloud( data );
			const changes = ( change ) => {

				change();
				const { version } = cloud.instancedMesh.instanceMatrix;
				cloud.updateForCamera( camera );
				return cloud.instancedMesh.instanceMatrix.version - version;

			};

			assert.equal( changes( () => {} ), 1 );
			assert.equal( changes( () => {} ), 0 );
			assert.equal( changes( () => camera.position.setX( 2 ) ), 1 );
			assert.equal( changes( () => cloud.position.setX( 1 ) ), 1 );
			assert.equal( changes( () => ( cloud.splatScale = 2 ) ), 1 );
			assert.equal( changes( () => ( cloud.opacityScale = 0.5 ) ), 1 );
			assert.equal( changes( () => {} ), 0 );

			data.positions[ 0 ] = 77;
			assert.equal( changes( () => cloud.setSplatData( data ) ), 1 );
			assert.ok( cloud.instancedMesh.instanceMatrix.array.includes( 77 ) );

			// The kernels may come and go
			setRustyWasmEnabled( ! on );
			assert.equal( changes( () => camera.position.setX( 3 ) ), 1 );
			cloud.dispose();
			cloud.dispose();

		}

	} );

	it( 'frees its memory', () => {

		const splats = new Float32Array( 16 * 1000 ).fill( 1 ), order = new Uint32Array( 1000 ), view = new Float64Array( 13 ).fill( 1 );
		const starts = new Set();

		for ( let i = 0; i < 20; i ++ ) {

			const kept = wasmLoadSplats( splats );
			starts.add( kept.start );
			assert.equal( kept.pack( order, view, new Float32Array( 16000 ), new Float32Array( 3000 ) ), true );
			kept.dispose();
			assert.equal( kept.pack( order, view, new Float32Array( 16000 ), new Float32Array( 3000 ) ), false );

		}

		assert.ok( starts.size < 3 );

	} );

	it( 'leaves wrong input to JavaScript', () => {

		assert.equal( wasmLoadSplats( new Float32Array( 0 ) ), null );
		assert.equal( wasmSortSplatsByDepth( new Float32Array( 5 ), 2, 0, 0, 0, 0, 0, 1 ), null );
		assert.equal( wasmSortSplatsByDepth( null, 2, 0, 0, 0, 0, 0, 1 ), null );
		assert.deepEqual( wasmSortSplatsByDepth( [ 0, 0, 1, 0, 0, 2 ], 2, 0, 0, 0, 0, 0, 1 ), new Uint32Array( [ 1, 0 ] ) );
		assert.equal( new GaussianSplatCloud( { positions: new Float32Array( 0 ) } ).updateForCamera( createCamera( 0, 0, 1 ) ).count, 0 );

	} );

} );
