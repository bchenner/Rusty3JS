import test from 'node:test';
import assert from 'node:assert/strict';
import { BoxGeometry, CylinderGeometry, ExtrudeGeometry, Shape, Triangle, Vector2, Vector3 } from 'three';
import { bevelMesh } from 'three/addons/scene/GeometryModifiers.js';

const cornersOf = ( geometry ) => geometry.index ? [ ...geometry.index.array ] : Array.from( geometry.attributes.position.array, ( _, i ) => i ).slice( 0, geometry.attributes.position.count );

function trianglesOf( geometry ) {

	const { position, uv } = geometry.attributes;
	const corners = cornersOf( geometry );
	const triangles = [];

	for ( let i = 0; i < corners.length; i += 3 ) {

		const vertices = corners.slice( i, i + 3 );
		triangles.push( {
			triangle: new Triangle( ...vertices.map( ( v ) => new Vector3().fromBufferAttribute( position, v ) ) ),
			uvs: uv ? vertices.map( ( v ) => new Vector2().fromBufferAttribute( uv, v ) ) : null
		} );

	}

	return triangles;

}

// The texture coordinate of the point of a mesh that is closest to a point
function textureAt( source, point ) {

	const closest = new Vector3();
	const found = source.map( ( { triangle, uvs } ) => ( { triangle, uvs, distance: triangle.closestPointToPoint( point, closest ).distanceTo( point ), uv: triangle.getInterpolation( closest, ...uvs, new Vector2() ) } ) );
	const least = Math.min( ...found.map( ( { distance } ) => distance ) );
	return found.filter( ( { distance } ) => distance < least + 1e-5 ).map( ( { uv } ) => uv );

}

const L = () => new ExtrudeGeometry( new Shape( [[ 0, 0 ], [ 2, 0 ], [ 2, 1 ], [ 1, 1 ], [ 1, 2 ], [ 0, 2 ]].map( ( [ x, y ] ) => new Vector2( x, y ) ) ), { depth: 1, bevelEnabled: false } );

test( 'bevelMesh keeps the texture where faces stay and never smears it over a seam', () => {

	for ( const [ name, geometry ] of Object.entries( { box: new BoxGeometry( 1, 1.5, 2 ), boxes: new BoxGeometry( 2, 2, 2, 2, 3, 2 ), cylinder: new CylinderGeometry( 0.5, 0.5, 1, 24 ), L: L() } ) ) {

		geometry.clearGroups(); // keeps the triangles in their order
		const source = trianglesOf( geometry );
		const steepest = ( triangles ) => Math.max( ...triangles.flatMap( ( { triangle: { a, b, c }, uvs } ) => [[ a, b, 0, 1 ], [ b, c, 1, 2 ], [ c, a, 2, 0 ]].map( ( [ p, q, i, j ] ) => uvs[ i ].distanceTo( uvs[ j ] ) / p.distanceTo( q ) ) ) );

		for ( const segments of [ 1, 2, 3 ] ) {

			const label = `${ name }, ${ segments } segments`;
			const triangles = trianglesOf( bevelMesh( geometry, { width: 0.1, segments } ) );
			assert.ok( triangles[ 0 ].uvs !== null, label );

			// faces of the source keep their texture coordinates
			for ( const { triangle, uvs } of triangles.slice( 0, source.length ) ) {

				[ triangle.a, triangle.b, triangle.c ].forEach( ( point, i ) => {

					assert.ok( textureAt( source, point ).some( ( uv ) => uv.distanceTo( uvs[ i ] ) < 1e-4 ), label );

				} );

			}

			assert.ok( steepest( triangles ) < steepest( source ) * 2.5, `${ label }: ${ steepest( triangles ) }` );

		}

	}

} );

test( 'bevelMesh gives texture coordinates without a seam to an edge without one', () => {

	const geometry = new BoxGeometry( 1, 1, 1 );
	const { position, uv } = geometry.attributes;
	for ( let i = 0; i < position.count; i ++ ) uv.setXY( i, position.getX( i ) * 0.3 + position.getZ( i ) * 0.2, position.getY( i ) * 0.4 - position.getZ( i ) * 0.1 );

	const beveled = bevelMesh( geometry, { width: 0.1, segments: 3 } );
	delete geometry.attributes.uv;
	const plain = bevelMesh( geometry, { width: 0.1, segments: 3 } );
	assert.equal( plain.attributes.uv, undefined );
	assert.ok( beveled.attributes.uv );
	assert.equal( beveled.attributes.position.count, plain.attributes.position.count, 'no vertex is doubled for a seam' );
	assert.deepEqual( beveled.attributes.position.array, plain.attributes.position.array );
	assert.deepEqual( beveled.attributes.normal.array, plain.attributes.normal.array );

} );

test( 'bevelMesh makes no spikes where convex and concave edges meet', () => {

	const source = trianglesOf( L() );
	const point = new Vector3();

	for ( const segments of [ 1, 3, 4, 7 ] ) {

		const beveled = bevelMesh( L(), { width: 0.2, segments } );

		for ( const { triangle } of trianglesOf( beveled ) ) {

			for ( const vertex of [ triangle.a, triangle.b, triangle.c ] ) {

				const distance = Math.min( ...source.map( ( { triangle } ) => triangle.closestPointToPoint( vertex, point ).distanceTo( vertex ) ) );
				assert.ok( distance < 0.12, `${ segments } segments: ${ distance } from the L` );

			}

		}

		const { min, max } = beveled.boundingBox;
		assert.ok( min.x > - 1e-6 && min.y > - 1e-6 && min.z > - 1e-6 && max.x < 2 + 1e-6 && max.y < 2 + 1e-6 && max.z < 1 + 1e-6 );

	}

} );

test( 'bevelMesh rounds the corners of a room like those of a box', () => {

	const room = new BoxGeometry( 1, 1, 1 );
	const index = room.index.array;
	for ( let i = 0; i < index.length; i += 3 ) [ index[ i ], index[ i + 1 ] ] = [ index[ i + 1 ], index[ i ] ];

	const pointsOf = ( geometry ) => {

		const points = new Set();
		for ( const { triangle } of trianglesOf( geometry ) ) for ( const { x, y, z } of [ triangle.a, triangle.b, triangle.c ] ) points.add( [ x, y, z ].map( ( v ) => ( Math.round( v * 1e4 ) + 0 ) ).join() );
		return [ ...points ].sort();

	};

	for ( const segments of [ 1, 2, 4, 5 ] ) {

		assert.deepEqual( pointsOf( bevelMesh( room, { width: 0.2, segments } ) ), pointsOf( bevelMesh( new BoxGeometry( 1, 1, 1 ), { width: 0.2, segments } ) ), `${ segments } segments` );

	}

} );

test( 'bevelMesh gives a cylinder the asked width, however many sides it has', () => {

	// Width of the rounded rim on the cap and on the wall of a cylinder with a radius and a height of 1
	function widthsOf( sides, width ) {

		const { position } = bevelMesh( new CylinderGeometry( 1, 1, 1, sides ), { width, segments: 3 } ).attributes;
		let cap = 0;
		let wall = 0;

		for ( let i = 0; i < position.count; i ++ ) {

			const radius = Math.hypot( position.getX( i ), position.getZ( i ) );
			if ( position.getY( i ) > 0.5 - 1e-6 ) cap = Math.max( cap, radius );
			if ( radius > 1 - 1e-6 ) wall = Math.max( wall, position.getY( i ) );

		}

		return [ 1 - cap, 0.5 - wall ];

	}

	for ( const width of [ 0.02, 0.1, 0.3 ] ) {

		for ( const sides of [ 20, 24, 48, 200 ] ) {

			// The cap moves by the width from the sides of the polygon, which is up to 1.3 % more at its corners
			const [ cap, wall ] = widthsOf( sides, width );
			assert.ok( cap > width - 1e-5 && cap < width / Math.cos( Math.PI / sides ) + 1e-5, `cap ${ cap } for ${ width } and ${ sides } sides` );
			assert.ok( Math.abs( wall - width ) < 1e-5, `wall ${ wall } for ${ width } and ${ sides } sides` );

		}

	}

	// No room: the rims at both ends leave a tenth of the wall
	const { max } = bevelMesh( new CylinderGeometry( 1, 1, 0.1, 48 ), { width: 0.3, segments: 3 } ).boundingBox;
	assert.ok( Math.abs( max.y - 0.05 ) < 1e-6 );

} );
