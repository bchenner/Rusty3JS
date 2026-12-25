import { Mesh, Raycaster } from 'three';

const LEAF_SIZE = 8;
const SMALL = 450; // three.js tests 150 triangles in less time than it takes to use a tree

// Node n has its box at boxes[ 6 * n ] and its triangles in `order`, from first[ n ] on. children[ n ] is 0 for a node
// that no ray has entered yet, - 1 for a leaf, else the first of two child nodes.

class TriangleTree {

	constructor( geometry ) {

		const { index } = geometry, { position } = geometry.attributes;
		const corners = index !== null ? index.count : position.count;
		const triangles = Math.ceil( corners / 3 );

		const boxes = new Float32Array( triangles * 6 );
		const root = [ Infinity, Infinity, Infinity, - Infinity, - Infinity, - Infinity ];

		for ( let t = 0, o = 0; t < triangles; t ++, o += 6 ) {

			let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = - Infinity, y1 = - Infinity, z1 = - Infinity;
			let finite = 3 * t + 3 <= corners;

			for ( let i = 3 * t; i < 3 * t + 3 && finite; i ++ ) {

				const v = index !== null ? index.getX( i ) : i;
				const x = position.getX( v ), y = position.getY( v ), z = position.getZ( v );

				if ( x < x0 ) x0 = x;
				if ( y < y0 ) y0 = y;
				if ( z < z0 ) z0 = z;
				if ( x > x1 ) x1 = x;
				if ( y > y1 ) y1 = y;
				if ( z > z1 ) z1 = z;
				finite = Number.isFinite( x + y + z );

			}

			// Slightly too large, so that no rounding can hide a triangle from three.js. A triangle that cannot be
			// placed is close to every ray.
			const pad = finite ? 1e-6 * Math.max( - x0, - y0, - z0, x1, y1, z1 ) : Infinity;

			boxes[ o ] = finite ? x0 - pad : - pad;
			boxes[ o + 1 ] = finite ? y0 - pad : - pad;
			boxes[ o + 2 ] = finite ? z0 - pad : - pad;
			boxes[ o + 3 ] = finite ? x1 + pad : pad;
			boxes[ o + 4 ] = finite ? y1 + pad : pad;
			boxes[ o + 5 ] = finite ? z1 + pad : pad;

			grow( root, 0, boxes, o );

		}

		this.triangleBoxes = boxes;
		this.order = Uint32Array.from( { length: triangles }, ( _, t ) => t );
		this.boxes = root;
		this.first = [ 0 ];
		this.count = [ triangles ];
		this.children = [ triangles > LEAF_SIZE ? 0 : - 1 ];

	}

	// Halves the box around the middles of the triangles along its longest side.

	split( node ) {

		const { order, triangleBoxes, first, count, children } = this;
		const start = first[ node ], end = start + count[ node ];

		let axis = 0, size = - Infinity, middle = 0;

		for ( let k = 0; k < 3; k ++ ) {

			let low = Infinity, high = - Infinity;

			for ( let i = start; i < end; i ++ ) {

				const o = 6 * order[ i ] + k, m = triangleBoxes[ o ] + triangleBoxes[ o + 3 ];
				if ( m < low ) low = m;
				if ( m > high ) high = m;

			}

			if ( high - low > size ) {

				axis = k;
				size = high - low;
				middle = ( low + high ) / 2;

			}

		}

		let i = start, j = end;

		while ( i < j ) {

			const t = order[ i ], o = 6 * t + axis;

			if ( triangleBoxes[ o ] + triangleBoxes[ o + 3 ] < middle ) {

				i ++;

			} else {

				j --;
				order[ i ] = order[ j ];
				order[ j ] = t;

			}

		}

		if ( i === start || i === end ) {

			children[ node ] = - 1; // all in the same place

		} else {

			children[ node ] = first.length;
			this.add( start, i );
			this.add( i, end );

		}

	}

	add( start, end ) {

		const o = this.boxes.length;
		this.boxes.push( Infinity, Infinity, Infinity, - Infinity, - Infinity, - Infinity );
		for ( let i = start; i < end; i ++ ) grow( this.boxes, o, this.triangleBoxes, 6 * this.order[ i ] );

		this.first.push( start );
		this.count.push( end - start );
		this.children.push( end - start > LEAF_SIZE ? 0 : - 1 );

	}

	// The triangles whose boxes the ray enters, in the order of the geometry.

	find( ray, found ) {

		const { order, triangleBoxes, boxes, first, count, children } = this;

		found.length = 0;
		_stack.length = 0;
		if ( hitsBox( ray, boxes, 0 ) ) _stack.push( 0 );

		while ( _stack.length > 0 ) {

			const node = _stack.pop();
			if ( children[ node ] === 0 ) this.split( node );

			const child = children[ node ];

			if ( child > 0 ) {

				if ( hitsBox( ray, boxes, 6 * child ) ) _stack.push( child );
				if ( hitsBox( ray, boxes, 6 * child + 6 ) ) _stack.push( child + 1 );

			} else {

				for ( let i = first[ node ], end = i + count[ node ]; i < end; i ++ ) {

					if ( hitsBox( ray, triangleBoxes, 6 * order[ i ] ) ) found.push( order[ i ] );

				}

			}

		}

		return found.sort( ascending );

	}

}

const _stack = [];
const _found = [];

function ascending( a, b ) {

	return a - b;

}

function grow( box, o, other, p ) {

	for ( let k = 0; k < 3; k ++ ) {

		if ( other[ p + k ] < box[ o + k ] ) box[ o + k ] = other[ p + k ];
		if ( other[ p + k + 3 ] > box[ o + k + 3 ] ) box[ o + k + 3 ] = other[ p + k + 3 ];

	}

}

function hitsBox( ray, boxes, o ) {

	const { origin, direction } = ray;
	let near = 0, far = Infinity;

	for ( let k = 0; k < 3; k ++ ) {

		const from = k === 0 ? origin.x : ( k === 1 ? origin.y : origin.z );
		const along = k === 0 ? direction.x : ( k === 1 ? direction.y : direction.z );
		const low = boxes[ o + k ] - from, high = boxes[ o + k + 3 ] - from;

		if ( along === 0 ) {

			if ( low > 0 || high < 0 ) return false;

		} else {

			const a = low / along, b = high / along;
			near = Math.max( near, Math.min( a, b ) );
			far = Math.min( far, Math.max( a, b ) );
			if ( near > far ) return false;

		}

	}

	return true;

}

function versionOf( attribute ) {

	if ( ! attribute ) return - 1;
	return attribute.isInterleavedBufferAttribute ? attribute.data.version : attribute.version;

}

function canUseTree( mesh ) {

	if ( mesh.isMesh !== true || mesh.raycast !== Mesh.prototype.raycast ) return false;

	const { geometry, material } = mesh, { position } = geometry.attributes;
	const corners = geometry.index !== null ? geometry.index.count : ( position !== undefined ? position.count : 0 );

	if ( corners < SMALL || position === undefined || geometry.drawRange.start % 3 !== 0 ) return false;
	if ( mesh._computeIntersections !== Mesh.prototype._computeIntersections || Object.keys( geometry.morphAttributes ).length > 0 ) return false;

	// Groups in another order would change the order of hits at the same distance.
	return ! Array.isArray( material ) || geometry.groups.every( ( { start }, i, groups ) =>
		start % 3 === 0 && ( i === 0 || start >= groups[ i - 1 ].start + groups[ i - 1 ].count ) );

}

/**
 * A `Raycaster` for many rays against the same meshes. It gives the same hits, but keeps the triangles of each geometry
 * in a tree and lets three.js test only those close to a ray. The tree grows where rays go, so that even a single ray
 * does not take longer than without it.
 *
 * Trees are kept as long as the raycaster. Set `needsUpdate` on the attributes of a geometry that changes. Skinned,
 * instanced, batched and morphed meshes and other objects are tested as usual.
 *
 * ```js
 * const raycaster = new TreeRaycaster();
 * raycaster.set( origin, direction );
 * const hits = raycaster.intersectObject( terrain );
 * ```
 *
 * @augments Raycaster
 * @three_import import { TreeRaycaster } from 'three/addons/utils/TreeRaycaster.js';
 */
class TreeRaycaster extends Raycaster {

	/**
	 * Constructs a new raycaster.
	 *
	 * @param {Vector3} [origin] - The origin of the ray.
	 * @param {Vector3} [direction] - The normalized direction of the ray.
	 * @param {number} [near=0] - Hits closer than this are left out.
	 * @param {number} [far=Infinity] - Hits farther away than this are left out.
	 */
	constructor( origin, direction, near, far ) {

		super( origin, direction, near, far );

		this._trees = new WeakMap();
		this._standIns = new WeakMap();

	}

	/**
	 * Like {@link Raycaster#intersectObject}.
	 *
	 * @param {Object3D} object - The object to test.
	 * @param {boolean} [recursive=true] - Whether to test all descendants, too.
	 * @param {Array<Object>} [intersects=[]] - Receives the hits.
	 * @return {Array<Object>} The hits, the closest first.
	 */
	intersectObject( object, recursive = true, intersects = [] ) {

		this._intersect( object, intersects, recursive );
		return intersects.sort( byDistance );

	}

	/**
	 * Like {@link Raycaster#intersectObjects}.
	 *
	 * @param {Array<Object3D>} objects - The objects to test.
	 * @param {boolean} [recursive=true] - Whether to test all descendants, too.
	 * @param {Array<Object>} [intersects=[]] - Receives the hits.
	 * @return {Array<Object>} The hits, the closest first.
	 */
	intersectObjects( objects, recursive = true, intersects = [] ) {

		for ( const object of objects ) this._intersect( object, intersects, recursive );
		return intersects.sort( byDistance );

	}

	/**
	 * Finds the triangles of a geometry that a ray can hit, without testing them.
	 *
	 * @param {BufferGeometry} geometry - The geometry.
	 * @param {Ray} ray - The ray in the space of the geometry.
	 * @return {Array<number>} The triangles in the order of the geometry. The array is used again for the next ray.
	 */
	findTriangles( geometry, ray ) {

		return this._getTree( geometry ).find( ray, _found );

	}

	_intersect( object, intersects, recursive ) {

		let propagate = true;

		if ( object.layers.test( this.layers ) ) {

			const target = canUseTree( object ) ? this._getStandIn( object ) : object;
			propagate = object.raycast.call( target, this, intersects ) !== false;

		}

		if ( propagate && recursive === true ) {

			for ( const child of object.children ) this._intersect( child, intersects, true );

		}

	}

	// The mesh, except that it tests only the triangles close to a ray.

	_getStandIn( mesh ) {

		let standIn = this._standIns.get( mesh );

		if ( standIn === undefined ) {

			standIn = Object.create( mesh, { _computeIntersections: { value: ( raycaster, intersects, ray ) => {

				const { index, drawRange } = mesh.geometry;
				const { start, count } = drawRange;
				const corners = index !== null ? index.count : mesh.geometry.attributes.position.count;
				const end = Math.min( corners, start + count );

				try {

					for ( const triangle of this._getTree( mesh.geometry ).find( ray, _found ) ) {

						if ( 3 * triangle < start || 3 * triangle >= end ) continue;

						drawRange.start = 3 * triangle;
						drawRange.count = Math.min( 3, end - drawRange.start );
						mesh._computeIntersections( raycaster, intersects, ray );

					}

				} finally {

					drawRange.start = start;
					drawRange.count = count;

				}

			} } } );

			this._standIns.set( mesh, standIn );

		}

		return standIn;

	}

	_getTree( geometry ) {

		const { index } = geometry, { position, normal } = geometry.attributes;
		const old = this._trees.get( geometry );

		// Moved vertices without `needsUpdate` are not seen, as when rendering, unless the normals were computed again.
		if ( old !== undefined && old.position === position && old.index === index && old.positionVersion === versionOf( position ) &&
			old.indexVersion === versionOf( index ) && old.normalVersion === versionOf( normal ) ) return old.tree;

		const tree = new TriangleTree( geometry );

		this._trees.set( geometry, {
			tree, position, index,
			positionVersion: versionOf( position ), indexVersion: versionOf( index ), normalVersion: versionOf( normal )
		} );

		return tree;

	}

}

function byDistance( a, b ) {

	return a.distance - b.distance;

}

export { TreeRaycaster };
