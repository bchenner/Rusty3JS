import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { BufferAttribute, IcosahedronGeometry, InterleavedBuffer, InterleavedBufferAttribute, TorusKnotGeometry } from 'three';
import { setRustyWasmEnabled, wasmGroupPoints, wasmWeldPoints } from '../../examples/jsm/wasm/RustyWasmCore.js';
import { averageGroups, getPoints, groupPoints, weldPoints } from '../../examples/jsm/wasm/RustyWeld.js';
import { analyzeMeshTopology } from '../../examples/jsm/scene/TopologyTools.js';

// The rules in their simplest form: a string for each cell of the grid.

function groupWithStrings( points, scale, offset ) {

	const ids = new Map(), groups = [];

	for ( let i = 0; i < points.length; i += 3 ) {

		const key = Array.from( points.subarray( i, i + 3 ), ( v ) => `${ Math.round( v * scale + offset ) }` ).join();
		if ( ! ids.has( key ) ) ids.set( key, ids.size );
		groups.push( ids.get( key ) );

	}

	return { groups: Uint32Array.from( groups ), count: ids.size };

}

function weldWithStrings( points, tolerance ) {

	const cells = new Map(), firsts = [], groups = [];

	for ( let i = 0; i < points.length; i += 3 ) {

		const point = points.subarray( i, i + 3 );
		const cell = Array.from( point, ( v ) => Math.floor( v * ( 1 / tolerance ) ) );
		const near = ( id ) => firsts[ id ].reduce( ( sum, v, k ) => sum + ( v - point[ k ] ) * ( v - point[ k ] ), 0 );
		let found;

		if ( point.every( Number.isFinite ) ) {

			found = ( cells.get( cell.join() ) || [] ).find( ( id ) => near( id ) <= tolerance * tolerance );
			let best = tolerance * tolerance;

			for ( let n = 0; n < 27; n ++ ) {

				if ( found !== undefined && n === 0 ) break;

				for ( const id of cells.get( [ cell[ 0 ] + Math.floor( n / 9 ) - 1, cell[ 1 ] + Math.floor( n / 3 ) % 3 - 1, cell[ 2 ] + n % 3 - 1 ].join() ) || [] ) {

					if ( near( id ) <= best ) {

						best = near( id );
						found = id;

					}

				}

			}

		}

		if ( found === undefined ) {

			found = firsts.push( point ) - 1;
			if ( point.every( Number.isFinite ) ) cells.set( cell.join(), ( cells.get( cell.join() ) || [] ).concat( found ) );

		}

		groups.push( found );

	}

	return { groups: Uint32Array.from( groups ), count: firsts.length };

}

/**
 * Points on a coarse grid, some of them moved by about the tolerance, with a few unusual values.
 *
 * @param {number} count - The number of points.
 * @param {number} seed - Selects the points.
 * @return {Float64Array} The coordinates.
 */
function createPoints( count, seed ) {

	const random = () => ( seed = seed * 16807 % 2147483647 ) / 2147483647;
	const unusual = [ NaN, Infinity, - Infinity, - 0, 1e300, 0.49999999999999994, 4503599627370497 ];

	return Float64Array.from( { length: count * 3 }, () => {

		if ( random() < 0.01 ) return unusual[ Math.floor( random() * unusual.length ) ];
		return Math.floor( random() * 6 - 3 ) / 7 + ( random() < 0.5 ? ( random() - 0.5 ) * 2e-3 : 0 );

	} );

}

describe( 'Weld kernels (Schrimp)', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	it( 'group points as strings of their coordinates do, with and without WASM', () => {

		for ( let seed = 1; seed < 30; seed ++ ) {

			const points = createPoints( seed * 40, seed );
			const grouped = groupWithStrings( points, 1e3, seed % 2 ? 0.1337 : 0 ), welded = weldWithStrings( points, 1e-3 );

			for ( const enabled of [ true, false ] ) {

				setRustyWasmEnabled( enabled );
				assert.equal( wasmGroupPoints( points, 1, 0 ) !== null, enabled );
				assert.equal( wasmWeldPoints( points, 1 ) !== null, enabled );
				assert.deepEqual( groupPoints( points, 1e3, seed % 2 ? 0.1337 : 0 ), grouped );
				assert.deepEqual( weldPoints( points, 1e-3 ), welded );

			}

		}

	} );

	it( 'weld points across the borders of cells, and to the closest group', () => {

		const line = ( ...xs ) => Float64Array.from( xs.flatMap( ( x ) => [ x, 0, 0 ] ) );

		assert.deepEqual( weldPoints( line( 0.999, 1.001, 3, 3.9, 4.05, 9 ), 1 ).groups, Uint32Array.of( 0, 0, 1, 1, 2, 3 ) );
		assert.deepEqual( weldPoints( line( 0.5, 2.4, 1.4 ), 1 ).groups, Uint32Array.of( 0, 1, 0 ) );
		assert.deepEqual( weldPoints( new Float64Array( 0 ), 1 ), { groups: new Uint32Array( 0 ), count: 0 } );
		assert.deepEqual( groupPoints( new Float64Array( 0 ), 1 ), { groups: new Uint32Array( 0 ), count: 0 } );

	} );

	it( 'read interleaved and normalized attributes, and average groups', () => {

		const buffer = new InterleavedBuffer( new Float32Array( [ 1, 2, 3, 9, 4, 5, 6, 9 ] ), 4 );
		assert.deepEqual( getPoints( new InterleavedBufferAttribute( buffer, 3, 0 ) ), Float64Array.of( 1, 2, 3, 4, 5, 6 ) );
		assert.deepEqual( getPoints( new BufferAttribute( new Int8Array( [ 127, - 127, 0 ] ), 3, true ) ), Float64Array.of( 1, - 1, 0 ) );

		const means = averageGroups( [ 1, - 0, 3, - 0, 10, 20 ], 2, Uint32Array.of( 0, 0, 1 ), 2 );
		assert.deepEqual( means, Float32Array.of( 2, - 0, 10, 20 ) );

	} );

	it( 'find the same mesh behind split and joined vertices', () => {

		for ( const enabled of [ true, false ] ) {

			setRustyWasmEnabled( enabled );
			const joined = new TorusKnotGeometry( 1, 0.3, 64, 12 );
			const reports = [ joined, joined.toNonIndexed() ].map( ( geometry ) => analyzeMeshTopology( geometry ) );

			for ( const report of reports ) {

				assert.equal( report.weldedVertexCount, 64 * 12 );
				assert.equal( report.isWatertight, true );

			}

			assert.equal( analyzeMeshTopology( new IcosahedronGeometry( 1, 9 ) ).weldedVertexCount, 1002 );

		}

	} );

} );
