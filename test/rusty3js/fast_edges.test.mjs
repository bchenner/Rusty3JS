/**
 * Rusty3JS: FastEdges.js makes the same lines as EdgesGeometry and WireframeGeometry of three.js.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createEdgesGeometry, createWireframeGeometry, numberEdges } from '../../examples/jsm/utils/FastEdges.js';
import { WireframeGeometry2 } from '../../examples/jsm/lines/WireframeGeometry2.js';
import { LineSegmentsGeometry } from '../../examples/jsm/lines/LineSegmentsGeometry.js';

let seed = 5;
const random = () => ( seed = seed * 16807 % 2147483647 ) / 2147483647;

/**
 * @param {Array<number>} values - The coordinates to choose from.
 * @param {boolean} indexed - Whether triangles share vertices.
 * @return {BufferGeometry} Triangles between random points, some of them without an area or with the same edges.
 */
function randomTriangles( values, indexed ) {

	const geometry = new THREE.BufferGeometry();
	geometry.setAttribute( 'position', new THREE.BufferAttribute( Float32Array.from( { length: 180 }, () => values[ Math.floor( random() * values.length ) ] ), 3 ) );
	if ( indexed ) geometry.setIndex( Array.from( { length: 300 }, () => Math.floor( random() * 60 ) ) );
	return geometry;

}

const groups = new THREE.BoxGeometry( 1, 2, 3, 2, 2, 2 );
groups.clearGroups();
groups.addGroup( 0, 30 );
groups.addGroup( 24, 60 );

const interleaved = new THREE.SphereGeometry( 1, 8, 6 );
interleaved.setAttribute( 'position', new THREE.InterleavedBufferAttribute( new THREE.InterleavedBuffer( interleaved.attributes.position.array, 3 ), 3, 0 ) );

const geometries = {
	groups,
	interleaved,
	sphere: new THREE.SphereGeometry( 2, 16, 12 ),
	loose: new THREE.TorusKnotGeometry( 1, 0.3, 40, 8 ).toNonIndexed(),
	close: randomTriangles( [ 0, - 0, 1, - 1e-5, 4e-5, 6e-5, 1e9 ], true ),
	broken: randomTriangles( [ 0, 1, 2, NaN, Infinity ], true ),
	random: randomTriangles( [ 0, 0.5, 1 ], false )
};

test( 'edges and wireframes are those of three.js, in the same order', () => {

	for ( const [ name, geometry ] of Object.entries( geometries ) ) {

		const wireframe = createWireframeGeometry( geometry );
		assert.deepEqual( wireframe.attributes.position.array, new THREE.WireframeGeometry( geometry ).attributes.position.array, name );
		assert.equal( wireframe.type, 'WireframeGeometry' );

		for ( const angle of [ undefined, 0, 30, 180 ] ) {

			const edges = createEdgesGeometry( geometry, angle ), expected = new THREE.EdgesGeometry( geometry, angle );
			assert.deepEqual( edges.attributes.position.array, expected.attributes.position.array, `${ name } ${ angle }` );
			assert.deepEqual( [ edges.type, edges.parameters.thresholdAngle, edges.parameters.geometry ], [ expected.type, expected.parameters.thresholdAngle, geometry ] );

		}

	}

} );

test( 'wide wireframes have all edges', () => {

	const { sphere } = geometries, count = new THREE.WireframeGeometry( sphere ).attributes.position.count / 2;
	assert.equal( new WireframeGeometry2( sphere ).attributes.instanceStart.count, count );
	assert.equal( new LineSegmentsGeometry().fromMesh( new THREE.Mesh( sphere ) ).attributes.instanceStart.count, count );

} );

test( 'numbers the edges of triangles in the order in which they come', () => {

	const corners = Uint32Array.from( { length: 900 }, () => Math.floor( random() * 40 ) );
	const { count, edges, uses, first, second } = numberEdges( corners );
	const expected = new Map();

	for ( let i = 0; i < corners.length; i ++ ) {

		const next = i % 3 === 2 ? i - 2 : i + 1, key = [ corners[ i ], corners[ next ] ].sort().join();
		if ( ! expected.has( key ) ) expected.set( key, [] );
		expected.get( key ).push( i );

	}

	assert.equal( count, expected.size );

	[ ...expected.values() ].forEach( ( used, edge ) => {

		assert.deepEqual( [ uses[ edge ], first[ edge ], second[ edge ] ], [ used.length, used[ 0 ], used[ 1 ] ?? 0 ] );
		for ( const corner of used ) assert.equal( edges[ corner ], edge );

	} );

} );
