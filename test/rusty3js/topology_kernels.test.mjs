import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { BoxGeometry, BufferAttribute, CylinderGeometry, Group, Mesh, SphereGeometry, TorusKnotGeometry } from 'three';
import { EdgeSplitModifier } from '../../examples/jsm/modifiers/EdgeSplitModifier.js';
import { mergeVertices } from '../../examples/jsm/utils/BufferGeometryUtils.js';
import { SeamStitchGenerator } from '../../examples/jsm/utils/SeamStitchGenerator.js';
import { NO_EDGE, groupHalfEdges, weldExact } from '../../examples/jsm/wasm/RustyTopology.js';
import { setRustyWasmEnabled, wasmEdgeSplit, wasmGroupHalfEdges } from '../../examples/jsm/wasm/RustyWasmCore.js';

function random( seed ) {

	return () => {

		seed = ( Math.imul( seed, 1664525 ) + 1013904223 ) | 0;
		return ( seed >>> 0 ) / 4294967296;

	};

}

// Runs `fn` with the kernels off and on, compares the results and returns them.
function parity( fn, label ) {

	setRustyWasmEnabled( false );
	const expected = fn();
	setRustyWasmEnabled( true );
	assert.deepEqual( fn(), expected, label );
	return expected;

}

function welded( geometry ) {

	geometry.deleteAttribute( 'normal' );
	geometry.deleteAttribute( 'uv' );
	return mergeVertices( geometry );

}

describe( 'Schrimp topology kernels', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	it( 'numbers exactly equal vertices in order of appearance', () => {

		const tiny = 2 ** - 149;
		const values = [ 1, 0, 0, 0, 1, - 0, 0, tiny, NaN, NaN, 1 + 2 ** - 23, 3e38, 3e38, Infinity, tiny, - tiny ];
		const attribute = new BufferAttribute( new Float32Array( values ), 1 );
		assert.deepEqual( parity( () => Array.from( weldExact( [ attribute ] ) ) ), [ 0, 1, 1, 1, 0, 1, 1, 2, 3, 3, 4, 5, 5, 6, 2, 7 ] );

		const next = random( 4 );
		const position = new BufferAttribute( Float32Array.from( { length: 3000 }, () => Math.floor( next() * 5 ) / 3 ), 3 );
		const uv = new BufferAttribute( Float32Array.from( { length: 2000 }, () => Math.floor( next() * 2 ) ), 2 );
		assert.ok( new Set( parity( () => Array.from( weldExact( [ position, uv ] ) ) ) ).size > new Set( weldExact( [ position ] ) ).size );

	} );

	it( 'groups half edges in both directions and keeps the order', () => {

		const start = Uint32Array.of( 7, 2, 7, NO_EDGE, 9, 5, 7 );
		const end = Uint32Array.of( 9, 7, 2, 3, 7, 5, 9 );
		const { first, next } = parity( () => groupHalfEdges( start, end ) );
		assert.deepEqual( Array.from( first ), [ 0, 1, 5 ] );
		assert.deepEqual( Array.from( next ), [ 4, 2, NO_EDGE, NO_EDGE, 6, NO_EDGE, NO_EDGE ] );

		for ( const vertices of [ 3, 40, 3000 ] ) {

			const pick = random( vertices );
			const a = Uint32Array.from( { length: 5000 }, () => pick() < 0.05 ? NO_EDGE : Math.floor( pick() * vertices ) );
			const b = Uint32Array.from( { length: 5000 }, () => Math.floor( pick() * vertices ) );
			parity( () => groupHalfEdges( a, b ), `${ vertices } vertices` );

		}

		// All edges of a fan share one vertex.
		const rim = Uint32Array.from( { length: 60000 }, ( _, i ) => i + 1 );
		assert.equal( parity( () => groupHalfEdges( new Uint32Array( 60000 ), rim ) ).first.length, 60000 );

	} );

	it( 'finds the seams of an atlas', () => {

		const seams = ( root ) => {

			const generator = new SeamStitchGenerator( null );
			generator.channel = 0;
			generator.setGeometry( root );
			return generator._seams;

		};

		// A side of 16 segments and 4 rows is cut along one line. Its caps meet it at a sharp edge.
		const cylinder = new Mesh( new CylinderGeometry( 1, 1, 2, 16, 4 ) );
		assert.equal( parity( () => seams( cylinder ) ).length, 4 * 8 );

		const scene = new Group();
		scene.add( new Mesh( new SphereGeometry( 1, 40, 30 ) ), new Mesh( new TorusKnotGeometry( 1, 0.3, 60, 12 ) ), new Mesh( new BoxGeometry( 1, 1, 1, 4, 4, 4 ) ) );
		scene.children.forEach( ( mesh, i ) => mesh.position.setScalar( 5000 + i ) );
		assert.ok( parity( () => seams( scene ) ).length > 0 );

	} );

	it( 'splits sharp edges', () => {

		const modifier = new EdgeSplitModifier();
		const split = ( geometry, angle, keep ) => {

			const { index, attributes } = modifier.modify( geometry, angle, keep );
			return [ index.array, ...Object.values( attributes ).map( ( attribute ) => attribute.array ) ];

		};

		const box = welded( new BoxGeometry( 1, 1, 1 ) );
		assert.equal( new Set( parity( () => split( box, 1 ) )[ 0 ] ).size, 24 );
		assert.equal( new Set( parity( () => split( box, 2 ) )[ 0 ] ).size, 8 );

		for ( const angle of [ 0, 0.1, 0.5, 1.2 ] ) {

			for ( const keep of [ true, false ] ) {

				parity( () => split( new SphereGeometry( 1, 24, 12 ), angle, keep ), `sphere ${ angle }` );
				parity( () => split( new TorusKnotGeometry( 1, 0.3, 50, 6 ).toNonIndexed(), angle, keep ), `knot ${ angle }` );

			}

		}

	} );

	it( 'returns null when the JavaScript version must run', () => {

		assert.equal( wasmGroupHalfEdges( new Uint32Array( 0 ), new Uint32Array( 0 ) ), null );
		assert.equal( wasmGroupHalfEdges( new Uint32Array( 3 ), new Uint32Array( 2 ) ), null );
		assert.equal( wasmEdgeSplit( new Float32Array( 9 ), Uint16Array.of( 0, 1, 3 ), 0.5 ), null );
		assert.equal( wasmEdgeSplit( new Float64Array( 9 ), Uint16Array.of( 0, 1, 2 ), 0.5 ), null );

		setRustyWasmEnabled( false );
		assert.equal( wasmGroupHalfEdges( new Uint32Array( 3 ), new Uint32Array( 3 ) ), null );
		assert.equal( wasmEdgeSplit( new Float32Array( 9 ), Uint16Array.of( 0, 1, 2 ), 0.5 ), null );

	} );

} );
