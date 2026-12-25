import test from 'node:test';
import assert from 'node:assert/strict';
import { Vector3 } from 'three';
import { ConvexGeometry } from '../../examples/jsm/geometries/ConvexGeometry.js';
import { ConvexHull } from '../../examples/jsm/math/ConvexHull.js';
import { setRustyWasmEnabled, wasmConvexHull } from '../../examples/jsm/wasm/RustyWasmCore.js';

function createPoints( count, create ) {

	let seed = 99;
	const random = () => ( seed = ( Math.imul( seed, 1103515245 ) + 12345 ) & 0x7fffffff ) / 0x7fffffff;

	return Array.from( { length: count }, () => create( random ) );

}

const SHAPES = {
	cube: ( r ) => new Vector3( r(), r(), r() ),
	sphere: ( r ) => new Vector3( r() - 0.5, r() - 0.5, r() - 0.5 ).normalize(),
	grid: ( r ) => new Vector3( Math.floor( r() * 6 ), Math.floor( r() * 6 ), Math.floor( r() * 6 ) ),
	'nearly flat': ( r ) => new Vector3( r(), r(), r() * 1e-12 )
};

// Everything a caller can see of the hull
function describe( points ) {

	const hull = new ConvexHull().setFromPoints( points );
	const ids = new Map( points.map( ( point, i ) => [ point, i ] ) );
	const faces = new Map( hull.faces.map( ( face, i ) => [ face, i ] ) );

	return [ hull.tolerance, hull.vertices.length, hull.faces.map( ( face ) => {

		const edges = [ face.edge, face.edge.next, face.edge.prev ];

		return [ face.mark, face.outside, face.area, face.constant, ...face.normal, ...face.midpoint, edges.map( ( edge ) => {

			assert.equal( edge.twin.twin, edge );
			assert.equal( edge.head(), edge.twin.tail() );

			return [ ids.get( edge.vertex.point ), faces.get( edge.twin.face ) ];

		} ) ];

	} ) ];

}

for ( const [ name, create ] of Object.entries( SHAPES ) ) {

	test( `the hull kernel finds the faces of the JavaScript version: ${ name }`, () => {

		const points = createPoints( 2000, create );
		assert.notEqual( wasmConvexHull( Float64Array.from( points.flatMap( ( point ) => [ ...point ] ) ) ), null );
		const actual = describe( points );

		setRustyWasmEnabled( false );

		try {

			assert.deepEqual( actual, describe( points ) );

		} finally {

			setRustyWasmEnabled( true );

		}

	} );

}

test( 'the hull of a point cloud encloses it', () => {

	const points = createPoints( 3000, SHAPES.cube );
	const hull = new ConvexHull().setFromPoints( points );

	assert.ok( points.every( ( point ) => hull.faces.every( ( face ) => face.distanceToPoint( point ) < 1e-12 ) ) );
	assert.equal( new ConvexGeometry( points ).attributes.position.count, hull.faces.length * 3 );

} );

test( 'the hull kernel refuses input that has no hull', () => {

	assert.equal( wasmConvexHull( new Float64Array( 9 ) ), null );
	assert.equal( wasmConvexHull( new Float64Array( 1500 ).fill( 1 ) ), null );
	assert.equal( wasmConvexHull( Float64Array.from( { length: 1500 }, ( _, i ) => i === 700 ? NaN : Math.sin( i ) ) ), null );

} );
