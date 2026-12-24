import { BufferAttribute } from 'three';

/**
 * What can differ between the faces that meet at a vertex: texture coordinates, vertex colors and materials. Modifiers
 * that weld vertices keep them apart in this form, and put them back on their result with `applyCorners()`.
 *
 * @private
 * @typedef {Object} CornerData
 * @property {Array<{ name: string, itemSize: number }>} layout - The attributes.
 * @property {number} size - Number of values of a corner, for all attributes together.
 * @property {Float32Array} values - The values of each corner of the triangles.
 * @property {?Int32Array} materials - The material of each triangle, `-1` for none, or `null` for a mesh without groups.
 */

const NAMES = [ 'uv', 'uv1', 'uv2', 'uv3', 'color' ];
const TOLERANCE = 1e-5; // values that differ less are the same

/**
 * Reads the data of a mesh.
 *
 * @private
 * @param {BufferGeometry} geometry - The mesh.
 * @param {Array<string>} [without=[]] - Attributes to leave out.
 * @return {?CornerData} The data, or `null` if the mesh has none.
 */
function readCorners( geometry, without = [] ) {

	const { attributes, groups, index } = geometry;
	const vertexCount = attributes.position.count;
	const cornerCount = Math.floor( ( index ? index.count : vertexCount ) / 3 ) * 3;
	const layout = [];
	let size = 0;

	for ( const name of NAMES ) {

		if ( without.includes( name ) || attributes[ name ] === undefined || attributes[ name ].count !== vertexCount ) continue;
		layout.push( { name, itemSize: attributes[ name ].itemSize } );
		size += attributes[ name ].itemSize;

	}

	if ( size === 0 && groups.length === 0 ) return null;

	const values = new Float32Array( cornerCount * size );
	let start = 0;

	for ( const { name, itemSize } of layout ) {

		for ( let c = 0; c < cornerCount; c ++ ) {

			const vertex = index ? index.getX( c ) : c;
			for ( let k = 0; k < itemSize; k ++ ) values[ c * size + start + k ] = attributes[ name ].getComponent( vertex, k );

		}

		start += itemSize;

	}

	let materials = null;

	if ( groups.length > 0 ) {

		materials = new Int32Array( cornerCount / 3 ).fill( - 1 );
		for ( const group of groups ) materials.fill( group.materialIndex || 0, Math.ceil( group.start / 3 ), Math.floor( ( group.start + group.count ) / 3 ) );

	}

	return { layout, size, values, materials };

}

/**
 * Makes the data of a mesh whose corners look like those of another one.
 *
 * @private
 * @param {?CornerData} data - The data of the other mesh.
 * @param {ArrayLike<number>} corners - The corner of the other mesh for each corner of the triangles. The first one of a
 * triangle has its material.
 * @return {?CornerData} The data, or `null` if the other mesh has none.
 */
function takeCorners( data, corners ) {

	if ( data === null ) return null;

	const { layout, size, materials } = data;
	const values = new Float32Array( corners.length * size );

	for ( let c = 0; c < corners.length; c ++ ) {

		for ( let k = 0; k < size; k ++ ) values[ c * size + k ] = data.values[ corners[ c ] * size + k ];

	}

	return { layout, size, values, materials: materials && Int32Array.from( { length: corners.length / 3 }, ( _, t ) => materials[ Math.floor( corners[ t * 3 ] / 3 ) ] ) };

}

/**
 * Numbers the corners so that two of them have the same number if they belong to the same vertex and have the same values.
 *
 * @private
 * @param {CornerData} data - The data.
 * @param {ArrayLike<number>} vertices - The vertex of each corner.
 * @return {{ groups: Uint32Array, count: number, split: boolean }} The number of each corner, how many there are, and
 * whether a vertex has more than one.
 */
function numberCorners( { size, values }, vertices ) {

	let vertexCount = 0;
	for ( let c = 0; c < vertices.length; c ++ ) vertexCount = Math.max( vertexCount, vertices[ c ] + 1 );

	// The numbers of a vertex are a list, each with the corner that it was made for
	const heads = new Int32Array( vertexCount ).fill( - 1 );
	const nexts = new Int32Array( vertices.length );
	const corners = new Uint32Array( vertices.length );
	const groups = new Uint32Array( vertices.length );
	let count = 0, split = false;

	for ( let c = 0; c < vertices.length; c ++ ) {

		let number = heads[ vertices[ c ] ];

		while ( number !== - 1 ) {

			const other = corners[ number ] * size;
			let k = 0;
			while ( k < size && Math.abs( values[ c * size + k ] - values[ other + k ] ) <= TOLERANCE ) k ++;
			if ( k === size ) break;
			number = nexts[ number ];

		}

		if ( number === - 1 ) {

			number = count ++;
			corners[ number ] = c;
			nexts[ number ] = heads[ vertices[ c ] ];
			split = split || nexts[ number ] !== - 1;
			heads[ vertices[ c ] ] = number;

		}

		groups[ c ] = number;

	}

	return { groups, count, split };

}

/**
 * Puts the data on a mesh: vertices get the attributes, and are doubled only where they differ. The triangles of each
 * material become a group.
 *
 * @private
 * @param {BufferGeometry} geometry - The mesh, with an index. It is changed.
 * @param {?CornerData} data - The data for the corners of its triangles. With `null` nothing happens.
 * @return {BufferGeometry} The mesh.
 */
function applyCorners( geometry, data ) {

	if ( data === null || geometry.index.count === 0 ) return geometry;

	const { layout, size, values, materials } = data;
	let corners = new Uint32Array( geometry.index.array );

	if ( size > 0 ) {

		const vertices = corners;
		const { groups, count, split } = numberCorners( data, vertices );
		let vertexCount = geometry.attributes.position.count;

		if ( split ) {

			const sources = new Uint32Array( count );
			for ( let c = 0; c < vertices.length; c ++ ) sources[ groups[ c ] ] = vertices[ c ];

			for ( const [ name, { array, itemSize, normalized } ] of Object.entries( geometry.attributes ) ) {

				const copy = new array.constructor( count * itemSize );

				for ( let i = 0; i < count; i ++ ) {

					for ( let k = 0; k < itemSize; k ++ ) copy[ i * itemSize + k ] = array[ sources[ i ] * itemSize + k ];

				}

				geometry.setAttribute( name, new BufferAttribute( copy, itemSize, normalized ) );

			}

			corners = groups;
			vertexCount = count;

		}

		let start = 0;

		for ( const { name, itemSize } of layout ) {

			const array = new Float32Array( vertexCount * itemSize );

			for ( let c = corners.length - 1; c >= 0; c -- ) {

				for ( let k = 0; k < itemSize; k ++ ) array[ corners[ c ] * itemSize + k ] = values[ c * size + start + k ];

			}

			geometry.setAttribute( name, new BufferAttribute( array, itemSize ) );
			start += itemSize;

		}

	}

	if ( materials !== null ) {

		// Triangles without a material come last
		const ends = new Map();
		let sorted = true;

		for ( let t = 0; t < materials.length; t ++ ) {

			if ( t > 0 && ( materials[ t ] >>> 0 ) < ( materials[ t - 1 ] >>> 0 ) ) sorted = false;
			ends.set( materials[ t ], ( ends.get( materials[ t ] ) || 0 ) + 3 );

		}

		let start = 0;

		for ( const material of [ ...ends.keys() ].sort( ( a, b ) => ( a >>> 0 ) - ( b >>> 0 ) ) ) {

			const count = ends.get( material );
			if ( material >= 0 ) geometry.addGroup( start, count, material );
			ends.set( material, start );
			start += count;

		}

		if ( ! sorted ) {

			const order = new Uint32Array( corners.length );

			for ( let t = 0; t < materials.length; t ++ ) {

				const to = ends.get( materials[ t ] );
				order[ to ] = corners[ t * 3 ];
				order[ to + 1 ] = corners[ t * 3 + 1 ];
				order[ to + 2 ] = corners[ t * 3 + 2 ];
				ends.set( materials[ t ], to + 3 );

			}

			corners = order;

		}

	}

	geometry.setIndex( new BufferAttribute( geometry.attributes.position.count <= 65535 ? new Uint16Array( corners ) : corners, 1 ) );
	return geometry;

}

export { applyCorners, numberCorners, readCorners, takeCorners };
