import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { BoxGeometry, CircleGeometry, SphereGeometry, TorusKnotGeometry } from 'three';
import * as MikkTSpace from '../../examples/jsm/libs/mikktspace.module.js';
import { computeMikkTSpaceTangents } from '../../examples/jsm/utils/BufferGeometryUtils.js';
import { setRustyWasmEnabled, wasmTangents } from '../../examples/jsm/wasm/RustyWasmCore.js';

function both( ...args ) {

	const kernel = wasmTangents( ...args );
	assert.ok( kernel, 'the kernel runs' );

	setRustyWasmEnabled( false );
	const js = MikkTSpace.generateTangents( ...args );
	setRustyWasmEnabled( true );

	assert.deepEqual( MikkTSpace.generateTangents( ...args ), kernel );
	return [ kernel, js ];

}

/** Triangles between random points of a small grid, so that many share edges, are flat, folded over or without an area. */
function createSoup( seed ) {

	const random = () => ( seed = Math.imul( seed, 1664525 ) + 1013904223 | 0, ( seed >>> 0 ) / 4294967296 );
	const pick = ( n ) => Math.floor( random() * n );
	const flat = pick( 3 ) === 0;
	const points = Array.from( { length: 3 + pick( 20 ) }, () => [ pick( 4 ) / 3, pick( 4 ) / 3, flat ? - 0 : pick( 4 ) / 3 ] );
	const normals = points.map( () => {

		const n = flat ? [ 0, 0, 1 ] : [ random() - 0.5, random() - 0.5, random() - 0.5 ];
		return n.map( ( v ) => v / Math.hypot( ...n ) );

	} );
	const uvs = points.map( () => [ pick( 4 ) / 2, pick( 4 ) / 2 ] );
	const position = [], normal = [], uv = [];

	for ( let i = 3 + pick( 60 ) * 3; i > 0; i -- ) {

		const v = pick( points.length );
		position.push( ...points[ v ] );
		normal.push( ...normals[ v ] );
		uv.push( ...uvs[ pick( 8 ) ? v : pick( points.length ) ] );

	}

	return [ position, normal, uv ].map( ( list ) => new Float32Array( list ) );

}

describe( 'Tangent kernel', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	it( 'gives the tangents of the JavaScript version, bit for bit', () => {

		for ( const geometry of [ new BoxGeometry(), new CircleGeometry( 1, 200 ), new SphereGeometry( 1, 40, 20 ), new TorusKnotGeometry( 1, 0.3, 60, 12 ) ] ) {

			const { position, normal, uv } = geometry.toNonIndexed().attributes;
			const [ kernel, js ] = both( position.array, normal.array, uv.array );
			assert.deepEqual( kernel, js, geometry.type );

			// Tangents have a length of 1 and lie in the surface.
			for ( let i = 0; i < position.count; i ++ ) {

				const [ x, y, z, w ] = kernel.subarray( i * 4, i * 4 + 4 );
				assert.ok( Math.abs( Math.hypot( x, y, z ) - 1 ) < 1e-6 && Math.abs( w ) === 1 );
				assert.ok( Math.abs( x * normal.getX( i ) + y * normal.getY( i ) + z * normal.getZ( i ) ) < 1e-6 );

			}

		}

	} );

	it( 'gives the same tangents for broken meshes', () => {

		for ( let seed = 1; seed <= 1500; seed ++ ) {

			const [ kernel, js ] = both( ...createSoup( seed ) );
			assert.deepEqual( kernel, js, `mesh ${ seed }` );

		}

	} );

	it( 'gives a mesh the same tangents with and without the kernel', () => {

		const kernel = computeMikkTSpaceTangents( new TorusKnotGeometry( 1, 0.3, 60, 12 ), MikkTSpace );
		setRustyWasmEnabled( false );
		const js = computeMikkTSpaceTangents( new TorusKnotGeometry( 1, 0.3, 60, 12 ), MikkTSpace );

		assert.deepEqual( kernel.attributes.tangent.array, js.attributes.tangent.array );

	} );

	it( 'takes empty meshes and refuses arrays that do not belong together', () => {

		assert.equal( MikkTSpace.generateTangents( new Float32Array(), new Float32Array(), new Float32Array() ).length, 0 );
		assert.throws( () => MikkTSpace.generateTangents( new Float32Array( 9 ), new Float32Array( 9 ), new Float32Array( 8 ) ) );
		assert.equal( wasmTangents( new Float32Array( 9 ), new Float32Array( 9 ), new Float32Array( 8 ) ), null );

	} );

} );
