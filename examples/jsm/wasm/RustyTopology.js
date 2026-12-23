import { wasmGroupHalfEdges, wasmWeldVertices } from './RustyWasmCore.js';

/**
 * Marks a half edge to leave out, and the end of a group, in {@link groupHalfEdges}.
 *
 * @type {number}
 * @constant
 */
const NO_EDGE = 0xffffffff;

/**
 * Numbers the vertices with exactly equal attribute values in order of appearance. `-0` equals `0` and
 * `NaN` equals `NaN`. Runs on the Schrimp kernel when it can.
 *
 * @param {Array<BufferAttribute|InterleavedBufferAttribute>} attributes - The attributes to compare.
 * @return {(Uint32Array|Array<number>)} The number of each vertex.
 */
function weldExact( attributes ) {

	const count = attributes[ 0 ].count;

	// Every Float32 is a multiple of 2 ** -149, so with this multiplier the kernel compares exact values.
	const merged = wasmWeldVertices( attributes, count, null, 2 ** 149, 0 );
	if ( merged !== null ) return merged.indices;

	const unique = new Map(), welds = [];

	for ( let i = 0; i < count; i ++ ) {

		let key = '';

		for ( const attribute of attributes ) {

			for ( let c = 0; c < attribute.itemSize; c ++ ) key += attribute.getComponent( i, c ) + ',';

		}

		if ( ! unique.has( key ) ) unique.set( key, unique.size );
		welds.push( unique.get( key ) );

	}

	return welds;

}

/**
 * Groups the half edges `start[ h ]` to `end[ h ]` that connect the same two vertices, in either
 * direction. Runs on the Schrimp kernel when it can.
 *
 * @param {Uint32Array} start - Start vertex per half edge, or `NO_EDGE` to leave it out.
 * @param {Uint32Array} end - End vertex per half edge.
 * @return {{ first: Uint32Array, next: Uint32Array }} The first half edge of each group, and for each half
 * edge the following one of its group or `NO_EDGE`. Both keep the input order.
 */
function groupHalfEdges( start, end ) {

	const groups = wasmGroupHalfEdges( start, end );
	if ( groups !== null ) return groups;

	let scale = 0;

	for ( let h = 0; h < start.length; h ++ ) if ( start[ h ] !== NO_EDGE ) scale = Math.max( scale, start[ h ] + 1, end[ h ] + 1 );

	const next = new Uint32Array( start.length ).fill( NO_EDGE );
	const first = [], last = new Map();

	for ( let h = 0; h < start.length; h ++ ) {

		if ( start[ h ] === NO_EDGE ) continue;

		const key = Math.min( start[ h ], end[ h ] ) * scale + Math.max( start[ h ], end[ h ] );
		const previous = last.get( key );

		if ( previous === undefined ) first.push( h );
		else next[ previous ] = h;

		last.set( key, h );

	}

	return { first: new Uint32Array( first ), next };

}

export { NO_EDGE, groupHalfEdges, weldExact };
