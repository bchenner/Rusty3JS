import { wasmGroupPoints, wasmWeldPoints } from './RustyWasmCore.js';

/**
 * Copies the coordinates of a position attribute.
 *
 * @param {BufferAttribute|InterleavedBufferAttribute} attribute - The attribute, with three components.
 * @return {Float64Array} The coordinates.
 */
function getPoints( attribute ) {

	if ( attribute.isInterleavedBufferAttribute !== true && attribute.normalized !== true && attribute.itemSize === 3 && attribute.array.length === attribute.count * 3 ) {

		return new Float64Array( attribute.array );

	}

	const points = new Float64Array( attribute.count * 3 );

	for ( let i = 0, o = 0; i < attribute.count; i ++ ) {

		points[ o ++ ] = attribute.getX( i );
		points[ o ++ ] = attribute.getY( i );
		points[ o ++ ] = attribute.getZ( i );

	}

	return points;

}

function createTable( count ) {

	return new Uint32Array( 2 ** Math.ceil( Math.log2( count * 2 + 2 ) ) );

}

// Finds the slot of a cell, or the free slot where it belongs. The table holds group numbers + 1.
function findSlot( table, keys, x, y, z ) {

	const mask = table.length - 1;
	let hash = Math.imul( x | 0, 0x9e3779b1 );
	hash = Math.imul( hash ^ ( hash >>> 15 ) ^ ( y | 0 ), 0x85ebca6b );
	hash = Math.imul( hash ^ ( hash >>> 13 ) ^ ( z | 0 ), 0xc2b2ae35 );

	let slot = ( hash ^ ( hash >>> 16 ) ) & mask;

	while ( table[ slot ] !== 0 ) {

		const k = table[ slot ] * 3 - 3;
		if ( keys[ k ] === x && keys[ k + 1 ] === y && keys[ k + 2 ] === z ) break;
		slot = ( slot + 1 ) & mask;

	}

	return slot;

}

/**
 * Groups the points whose coordinates are equal after `Math.round( coordinate * scale + offset )`. Long lists use
 * the Schrimp kernel.
 *
 * @param {Float64Array} points - The coordinates, see `getPoints()`.
 * @param {number} scale - Steps of the grid per unit.
 * @param {number} [offset=0] - Moves the grid, in steps.
 * @return {{ groups: Uint32Array, count: number }} The group of each point, and the number of groups. Groups are
 * numbered in the order of their first point.
 */
function groupPoints( points, scale, offset = 0 ) {

	const result = wasmGroupPoints( points, scale, offset );
	if ( result !== null ) return result;

	const groups = new Uint32Array( points.length / 3 );
	const table = createTable( groups.length );
	const keys = new Float64Array( points.length );
	const round = ( value ) => {

		const rounded = Math.round( value * scale + offset );
		return rounded === rounded ? rounded : 0.5; // all NaN values are equal

	};

	let count = 0;

	for ( let i = 0; i < groups.length; i ++ ) {

		const x = round( points[ 3 * i ] ), y = round( points[ 3 * i + 1 ] ), z = round( points[ 3 * i + 2 ] );
		const slot = findSlot( table, keys, x, y, z );

		if ( table[ slot ] === 0 ) {

			keys[ 3 * count ] = x;
			keys[ 3 * count + 1 ] = y;
			keys[ 3 * count + 2 ] = z;
			table[ slot ] = ++ count;

		}

		groups[ i ] = table[ slot ] - 1;

	}

	return { groups, count };

}

/**
 * Groups each point with the first point of a group that is not further away than the tolerance. If there are
 * several, the first one in the same cell of a grid wins, then the closest one. Long lists use the Schrimp kernel.
 *
 * @param {Float64Array} points - The coordinates, see `getPoints()`.
 * @param {number} tolerance - The distance.
 * @return {{ groups: Uint32Array, count: number }} The group of each point, and the number of groups. Groups are
 * numbered in the order of their first point.
 */
function weldPoints( points, tolerance ) {

	const result = wasmWeldPoints( points, tolerance );
	if ( result !== null ) return result;

	const inverse = 1 / tolerance, limit = tolerance * tolerance;
	const groups = new Uint32Array( points.length / 3 );
	const table = createTable( groups.length ); // the last group of each cell + 1
	const cells = new Float64Array( points.length ), firsts = new Float64Array( points.length );
	const next = new Uint32Array( groups.length ); // makes a ring of the groups of a cell
	let count = 0;

	for ( let i = 0; i < groups.length; i ++ ) {

		const x = points[ 3 * i ], y = points[ 3 * i + 1 ], z = points[ 3 * i + 2 ];
		const cx = Math.floor( x * inverse ), cy = Math.floor( y * inverse ), cz = Math.floor( z * inverse );
		const finite = x - x + y - y + z - z === 0;
		let found = 0, home = 0;

		if ( finite ) {

			home = findSlot( table, cells, cx, cy, cz );
			let best = limit;

			// n = 0 is the cell itself, and the others follow in the order of their coordinates

			for ( let n = 0; n < 27; n ++ ) {

				const c = n === 0 ? 13 : n <= 13 ? n - 1 : n;
				const slot = n === 0 ? home : findSlot( table, cells, cx + ( c / 9 | 0 ) - 1, cy + ( ( c / 3 | 0 ) % 3 ) - 1, cz + c % 3 - 1 );
				const last = table[ slot ];
				if ( last === 0 ) continue;

				let id = last;

				do {

					id = next[ id - 1 ];
					const dx = firsts[ 3 * id - 3 ] - x, dy = firsts[ 3 * id - 2 ] - y, dz = firsts[ 3 * id - 1 ] - z;
					const distance = dx * dx + dy * dy + dz * dz;

					if ( distance <= best ) {

						best = distance;
						found = id;
						if ( n === 0 ) break;

					}

				} while ( id !== last );

				if ( n === 0 && found !== 0 ) break;

			}

		}

		if ( found === 0 ) {

			firsts.set( [ x, y, z ], 3 * count );
			cells.set( [ cx, cy, cz ], 3 * count );
			found = ++ count;
			next[ count - 1 ] = count;

			if ( finite ) {

				const last = table[ home ];

				if ( last !== 0 ) {

					next[ count - 1 ] = next[ last - 1 ];
					next[ last - 1 ] = count;

				}

				table[ home ] = count;

			}

		}

		groups[ i ] = found - 1;

	}

	return { groups, count };

}

/**
 * Computes the mean of the values in each group.
 *
 * @param {TypedArray} values - The values, `itemSize` for each point.
 * @param {number} itemSize - The number of values for each point.
 * @param {Uint32Array} groups - The group of each point.
 * @param {number} count - The number of groups.
 * @return {Float32Array} The means.
 */
function averageGroups( values, itemSize, groups, count ) {

	const sums = new Float64Array( count * itemSize ).fill( - 0 ); // unlike 0, - 0 + x is x for x = - 0 too
	const sizes = new Uint32Array( count );

	for ( let i = 0; i < groups.length; i ++ ) {

		for ( let k = 0; k < itemSize; k ++ ) sums[ groups[ i ] * itemSize + k ] += values[ i * itemSize + k ];
		sizes[ groups[ i ] ] ++;

	}

	const means = new Float32Array( sums.length );

	for ( let i = 0; i < count; i ++ ) {

		const inverse = 1 / sizes[ i ];
		for ( let k = 0; k < itemSize; k ++ ) means[ i * itemSize + k ] = sums[ i * itemSize + k ] * inverse;

	}

	return means;

}

export { averageGroups, getPoints, groupPoints, weldPoints };
