import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { buildBVH_SAH, intersectBVHRay } from '../../examples/jsm/cine/WebGPUPathTracer.js';
import { setRustyWasmEnabled, wasmBuildBVHSah } from '../../examples/jsm/wasm/RustyWasmCore.js';

const INNER = 0x80000000;

/** Random numbers from 0 to 1 that are the same each time. */
function createRandom( seed ) {

	return () => ( seed = ( seed * 48271 ) % 2147483647 ) / 2147483647;

}

/** Triangles of a size around random places, places of a lattice or one place. */
function createTriangles( count, seed ) {

	const random = createRandom( seed + 1 ), size = [ 0, 0.4, 3 ][ seed % 3 ], places = seed % 4;
	const verts = new Float32Array( count * 9 );

	for ( let i = 0; i < verts.length; i += 9 ) {

		const centre = [ random() * 10, random() * 10, random() * 10 ].map( ( v ) => places === 1 ? Math.round( v / 3 ) : places === 2 ? 0 : v );
		for ( let k = 0; k < 9; k ++ ) verts[ i + k ] = centre[ k % 3 ] + ( random() - 0.5 ) * size;

	}

	return verts;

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

/** Checks that each triangle is in one leaf and inside of all boxes above it, and returns the depth of the tree. */
function check( { nodes, nodesU32, triOrder }, verts, leaf ) {

	const found = new Uint8Array( triOrder.length );
	let deepest = 0;

	const visit = ( node, depth ) => {

		const first = nodesU32[ node * 8 + 3 ], last = nodesU32[ node * 8 + 7 ];
		deepest = Math.max( deepest, depth );
		if ( last >= INNER ) return [ ...visit( first, depth + 1 ), ...visit( last - INNER, depth + 1 ) ].map( inside );
		assert.ok( last > 0 && last <= leaf, `${ last } triangles in a leaf` );
		return Array.from( triOrder.subarray( first, first + last ), ( triangle ) => {

			found[ triangle ] ++;
			return triangle;

		} ).map( inside );

		function inside( triangle ) {

			for ( let k = 0; k < 9; k ++ ) {

				const v = verts[ triangle * 9 + k ];
				assert.ok( nodes[ node * 8 + k % 3 ] <= v && nodes[ node * 8 + k % 3 + 4 ] >= v );

			}

			return triangle;

		}

	};

	visit( 0, 0 );
	assert.ok( found.every( ( times ) => times === 1 ) );
	return deepest;

}

describe( 'Path tracer tree kernel', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	it( 'builds the same tree as the JavaScript version', () => {

		for ( let i = 0; i < 60; i ++ ) {

			const count = 1 + i * 37 % 500, verts = createTriangles( count, i ), leaf = 1 + i % 8;
			if ( count > 20 && i % 5 === 0 ) [ verts[ 40 ], verts[ 50 ], verts[ 60 ] ] = [ NaN, Infinity, 1e30 ];
			const [ kernel, js ] = both( () => buildBVH_SAH( verts, count, leaf ) );
			assert.equal( kernel.backend, 'wasm' );
			assert.equal( js.backend, 'js' );
			assert.deepEqual( kernel.nodesU32, js.nodesU32 );
			assert.deepEqual( kernel.triOrder, js.triOrder );
			assert.equal( kernel.nodes.length, kernel.nodeCount * 8 );
			if ( count <= 20 || i % 5 !== 0 ) check( kernel, verts, leaf );

		}

	} );

	it( 'stays flat enough for the stack of the shader', () => {

		// Each triangle is much smaller and nearer to the corner than the one before
		const count = 3000, verts = new Float32Array( count * 9 );
		for ( let i = 0; i < count; i ++ ) for ( let k = 0; k < 9; k ++ ) verts[ i * 9 + k ] = 1000 * 0.97 ** i * ( 1 + ( k % 4 ) / 100 );
		const [ kernel, js ] = both( () => buildBVH_SAH( verts, count, 1 ) );
		assert.deepEqual( kernel.nodesU32, js.nodesU32 );
		assert.ok( check( kernel, verts, 1 ) < 48 );

		// All in the same place
		const [ same ] = both( () => buildBVH_SAH( new Float32Array( 9000 ).fill( 3 ), 1000, 4 ) );
		assert.ok( check( same, new Float32Array( 9000 ).fill( 3 ), 4 ) < 12 );

	} );

	it( 'lets rays find the nearest triangle', () => {

		const verts = createTriangles( 400, 8 ), tree = buildBVH_SAH( verts, 400, 4 ), random = createRandom( 8 );
		const single = Array.from( { length: 400 }, ( _, i ) => verts.slice( i * 9, i * 9 + 9 ) ).map( ( triangle ) => [ buildBVH_SAH( triangle, 1, 4 ), triangle ] );
		let hits = 0;

		for ( let i = 0; i < 100; i ++ ) {

			const from = [ random() * 10, random() * 10, random() * 10 ], to = [ random() - 0.5, random() - 0.5, random() - 0.5 ], length = Math.hypot( ...to );
			const direction = to.map( ( v ) => v / length );
			const expected = Math.min( ...single.map( ( [ one, triangle ] ) => intersectBVHRay( one, triangle, from, direction )?.t ?? Infinity ) );
			assert.equal( intersectBVHRay( tree, verts, from, direction )?.t ?? Infinity, expected );
			if ( expected < Infinity ) hits ++;

		}

		assert.ok( hits > 30, `${ hits } hits` );

	} );

	it( 'leaves wrong input to JavaScript', () => {

		assert.equal( wasmBuildBVHSah( null ), null );
		assert.equal( wasmBuildBVHSah( new Float32Array( 0 ) ), null );
		assert.equal( wasmBuildBVHSah( new Float32Array( 9 ), 2 ), null );
		assert.equal( wasmBuildBVHSah( [ 0, 0, 0, 1, 0, 0, 0, 1, 0 ] ).nodeCount, 1 );

	} );

} );
