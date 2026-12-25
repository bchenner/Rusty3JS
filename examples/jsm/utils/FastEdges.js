import {
	BufferAttribute,
	EdgesGeometry,
	MathUtils,
	WireframeGeometry
} from 'three';

/**
 * @module FastEdges
 * @three_import import * as FastEdges from 'three/addons/utils/FastEdges.js';
 */

/**
 * Makes the same `EdgesGeometry` as its constructor, about 20 times faster and with much less memory. The constructor
 * writes the position of each corner as text, which takes seconds for a few hundred thousand triangles.
 *
 * @param {BufferGeometry} geometry - The geometry, with triangles.
 * @param {number} [thresholdAngle=1] - An edge is only part of the result when the angle in degrees between the normals of
 * its two faces is larger than this.
 * @return {EdgesGeometry} The edges, two points for each.
 */
function createEdgesGeometry( geometry, thresholdAngle = 1 ) {

	const result = new EdgesGeometry( null, thresholdAngle );
	result.parameters.geometry = geometry;

	const thresholdDot = Math.cos( MathUtils.DEG2RAD * thresholdAngle );
	const corners = _readCorners( geometry );
	const position = _readPositions( geometry.attributes.position );
	const points = _numberPoints( position, 1e4 );
	const normals = new Float64Array( corners.length );
	const edges = new PairTable( corners.length );
	const pairs = [];

	for ( let i = 0; i + 2 < corners.length; i += 3 ) {

		const a = points[ corners[ i ] ], b = points[ corners[ i + 1 ] ], c = points[ corners[ i + 2 ] ];
		if ( a === b || b === c || c === a ) continue;

		_writeNormal( position, corners, i, normals );

		for ( let j = 0; j < 3; j ++ ) {

			const from = i + j, to = i + ( j + 1 ) % 3, p = points[ corners[ from ] ], q = points[ corners[ to ] ];
			const place = edges.find( q, p ), sibling = edges.values[ place ];

			if ( sibling > 0 ) {

				// The value is one more than the first corner of the edge
				const o = Math.floor( ( sibling - 1 ) / 3 ) * 3;
				if ( normals[ i ] * normals[ o ] + normals[ i + 1 ] * normals[ o + 1 ] + normals[ i + 2 ] * normals[ o + 2 ] <= thresholdDot ) pairs.push( corners[ from ], corners[ to ] );
				edges.values[ place ] = CLOSED;

			} else {

				const own = edges.find( p, q );
				if ( edges.values[ own ] === FREE ) edges.add( own, p, q, from + 1 );

			}

		}

	}

	// Edges with one face
	for ( let e = 0; e < edges.count; e ++ ) {

		const corner = edges.values[ edges.places[ e ] ] - 1;
		if ( corner >= 0 ) pairs.push( corners[ corner ], corners[ corner - corner % 3 + ( corner + 1 ) % 3 ] );

	}

	return _setPairs( result, position, pairs );

}

/**
 * Makes the same `WireframeGeometry` as its constructor, about 20 times faster and with much less memory.
 *
 * @param {BufferGeometry} geometry - The geometry, with triangles.
 * @return {WireframeGeometry} All edges, two points for each.
 */
function createWireframeGeometry( geometry ) {

	const result = new WireframeGeometry( null );
	result.parameters.geometry = geometry;

	const corners = _readCorners( geometry );
	const position = _readPositions( geometry.attributes.position );
	const points = _numberPoints( position );
	const groups = geometry.index !== null && geometry.groups.length > 0 ? geometry.groups : [ { start: 0, count: corners.length } ];
	const edges = new PairTable( corners.length );
	const pairs = [];

	for ( const { start, count } of groups ) {

		for ( let i = start, end = Math.min( corners.length, start + count ); i < end && i + 2 < corners.length; i += 3 ) {

			for ( let j = 0; j < 3; j ++ ) {

				const from = corners[ i + j ], to = corners[ i + ( j + 1 ) % 3 ], p = Math.min( points[ from ], points[ to ] ), q = Math.max( points[ from ], points[ to ] );
				const place = edges.find( p, q );
				if ( edges.values[ place ] !== FREE ) continue;

				edges.add( place, p, q, CLOSED );
				pairs.push( from, to );

			}

		}

	}

	return _setPairs( result, position, pairs );

}

/**
 * Numbers the edges of triangles in the order in which they come first. An edge has the same number in both directions.
 *
 * @param {Uint32Array} corners - Three vertices for each triangle.
 * @return {{ count: number, edges: Uint32Array, uses: Uint32Array, first: Uint32Array, second: Uint32Array }} How many
 * edges there are, the edge from each corner to the next one of its triangle, and for each edge how often it is used and
 * the first two corners where it starts.
 */
function numberEdges( corners ) {

	const table = new PairTable( corners.length );
	const edges = new Uint32Array( corners.length ), uses = new Uint32Array( corners.length );
	const first = new Uint32Array( corners.length ), second = new Uint32Array( corners.length );

	for ( let i = 0; i + 2 < corners.length; i += 3 ) {

		for ( let j = 0; j < 3; j ++ ) {

			const corner = i + j, a = corners[ corner ], b = corners[ i + ( j + 1 ) % 3 ], p = a < b ? a : b, q = a < b ? b : a;
			const edge = table.number( p, q ), use = uses[ edge ] ++;
			edges[ corner ] = edge;
			if ( use === 0 ) first[ edge ] = corner;
			else if ( use === 1 ) second[ edge ] = corner;

		}

	}

	return { count: table.count, edges, uses, first, second };

}

// What the table of edges has for a pair of points that it does not know, and for an edge that has both of its faces
const FREE = 0, CLOSED = - 1;

/**
 * A hash table for pairs of whole numbers.
 */
class PairTable {

	/**
	 * Makes an empty table.
	 *
	 * @param {number} capacity - The most pairs it will hold.
	 */
	constructor( capacity ) {

		const size = MathUtils.ceilPowerOfTwo( Math.max( 4, capacity * 1.5 ) );
		this.mask = size - 1;
		this.from = new Uint32Array( size );
		this.to = new Uint32Array( size );
		this.values = new Int32Array( size );
		this.places = new Uint32Array( capacity );
		this.count = 0;

	}

	/**
	 * Finds a pair, or the place where it can be added.
	 *
	 * @param {number} p - The first point.
	 * @param {number} q - The second point.
	 * @return {number} The place in `values`.
	 */
	find( p, q ) {

		const { from, to, values, mask } = this;
		let place = Math.imul( p, 0x9e3779b1 ) + Math.imul( q, 0x85ebca77 );
		place = ( place ^ place >>> 15 ) & mask;
		while ( values[ place ] !== FREE && ( from[ place ] !== p || to[ place ] !== q ) ) place = place + 1 & mask;

		return place;

	}

	/**
	 * Adds a pair at a place that `find()` gave.
	 *
	 * @param {number} place - The place.
	 * @param {number} p - The first point.
	 * @param {number} q - The second point.
	 * @param {number} value - What to keep for it.
	 */
	add( place, p, q, value ) {

		this.from[ place ] = p;
		this.to[ place ] = q;
		this.values[ place ] = value;
		this.places[ this.count ++ ] = place;

	}

	/**
	 * Numbers pairs in the order in which they come first.
	 *
	 * @param {number} p - The first number of the pair.
	 * @param {number} q - The second number of the pair.
	 * @return {number} The number of the pair, from 0 on. It is new when `count` grows.
	 */
	number( p, q ) {

		const place = this.find( p, q );
		if ( this.values[ place ] === FREE ) this.add( place, p, q, this.count + 1 );

		return this.values[ place ] - 1;

	}

}

/**
 * Lists the vertices of all triangles.
 *
 * @private
 * @param {BufferGeometry} geometry - The geometry.
 * @return {Uint32Array} Three vertices for each triangle.
 */
function _readCorners( { index, attributes } ) {

	const corners = new Uint32Array( ( index ?? attributes.position ).count );
	for ( let i = 0; i < corners.length; i ++ ) corners[ i ] = index === null ? i : index.getX( i );

	return corners;

}

/**
 * Reads the positions of all vertices.
 *
 * @private
 * @param {BufferAttribute} attribute - The positions, of any type.
 * @return {Float64Array} x, y and z of each vertex.
 */
function _readPositions( attribute ) {

	const position = new Float64Array( attribute.count * 3 );

	for ( let i = 0; i < attribute.count; i ++ ) {

		position[ 3 * i ] = attribute.getX( i );
		position[ 3 * i + 1 ] = attribute.getY( i );
		position[ 3 * i + 2 ] = attribute.getZ( i );

	}

	return position;

}

/**
 * Gives vertices at the same place the same number.
 *
 * @private
 * @param {Float64Array} position - x, y and z of each vertex.
 * @param {number} [precision=0] - Positions are rounded to one divided by this, or not at all.
 * @return {Uint32Array} The first vertex at the place of each vertex.
 */
function _numberPoints( position, precision = 0 ) {

	const count = position.length / 3, points = new Uint32Array( count );
	const keys = new Float64Array( position.length ), bits = new Int32Array( keys.buffer );
	for ( let i = 0; i < keys.length; i ++ ) keys[ i ] = ( precision > 0 ? Math.round( position[ i ] * precision ) : position[ i ] ) + 0; // no -0

	const mask = MathUtils.ceilPowerOfTwo( Math.max( 4, count * 1.5 ) ) - 1, table = new Uint32Array( mask + 1 );

	for ( let i = 0; i < count; i ++ ) {

		let hash = 0;

		for ( let k = 6 * i; k < 6 * i + 6; k ++ ) {

			hash = Math.imul( hash ^ bits[ k ], 0x9e3779b1 );
			hash ^= hash >>> 15;

		}

		let place = hash & mask;

		for ( ; table[ place ] !== 0; place = place + 1 & mask ) {

			// The bits are the same for all numbers, and for things that are not numbers
			const o = 6 * ( table[ place ] - 1 ), p = 6 * i;
			if ( bits[ o ] === bits[ p ] && bits[ o + 1 ] === bits[ p + 1 ] && bits[ o + 2 ] === bits[ p + 2 ] && bits[ o + 3 ] === bits[ p + 3 ] && bits[ o + 4 ] === bits[ p + 4 ] && bits[ o + 5 ] === bits[ p + 5 ] ) break;

		}

		if ( table[ place ] === 0 ) table[ place ] = i + 1;
		points[ i ] = table[ place ] - 1;

	}

	return points;

}

/**
 * Writes the normal of a triangle to the place of its corners, as `Triangle.getNormal()` computes it.
 *
 * @private
 * @param {Float64Array} position - x, y and z of each vertex.
 * @param {Uint32Array} corners - The vertices of all triangles.
 * @param {number} i - The first corner of the triangle.
 * @param {Float64Array} normals - Receives the normal. It stays 0 for a triangle without an area.
 */
function _writeNormal( position, corners, i, normals ) {

	const a = 3 * corners[ i ], b = 3 * corners[ i + 1 ], c = 3 * corners[ i + 2 ];
	const ux = position[ c ] - position[ b ], uy = position[ c + 1 ] - position[ b + 1 ], uz = position[ c + 2 ] - position[ b + 2 ];
	const vx = position[ a ] - position[ b ], vy = position[ a + 1 ] - position[ b + 1 ], vz = position[ a + 2 ] - position[ b + 2 ];
	const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
	const lengthSq = x * x + y * y + z * z;
	if ( ! ( lengthSq > 0 ) ) return;

	const scale = 1 / Math.sqrt( lengthSq );
	normals[ i ] = x * scale;
	normals[ i + 1 ] = y * scale;
	normals[ i + 2 ] = z * scale;

}

/**
 * Sets the positions of a geometry made of lines.
 *
 * @private
 * @param {BufferGeometry} geometry - The geometry.
 * @param {Float64Array} position - x, y and z of each vertex.
 * @param {Array<number>} pairs - The two vertices of each line.
 * @return {BufferGeometry} The geometry.
 */
function _setPairs( geometry, position, pairs ) {

	const lines = new Float32Array( pairs.length * 3 );

	for ( let i = 0; i < pairs.length; i ++ ) {

		lines[ 3 * i ] = position[ 3 * pairs[ i ] ];
		lines[ 3 * i + 1 ] = position[ 3 * pairs[ i ] + 1 ];
		lines[ 3 * i + 2 ] = position[ 3 * pairs[ i ] + 2 ];

	}

	return geometry.setAttribute( 'position', new BufferAttribute( lines, 3 ) );

}

export { createEdgesGeometry, createWireframeGeometry, numberEdges, PairTable };
