/**
 * Rusty3JS: ASCII STL files with the Schrimp kernel `parse_facets()` and without, which have to give the same geometry.
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { initRustyWasm, setRustyWasmEnabled, wasmParseFacets } from '../../examples/jsm/wasm/RustyWasmCore.js';
import { STLLoader } from '../../examples/jsm/loaders/STLLoader.js';

const facet = ( ...n ) => `  facet normal ${ n.slice( 0, 3 ).join( ' ' ) }
    outer loop
      vertex ${ n.slice( 3, 6 ).join( ' ' ) }
      vertex ${ n.slice( 6, 9 ).join( ' ' ) }
      vertex ${ n.slice( 9, 12 ).join( '\t' ) }
    endloop
  endfacet
`;

/**
 * Loads a file with and without the kernel, from a string and from bytes.
 *
 * @param {string} text - The file.
 * @param {boolean} fast - Whether the kernel has to read it.
 * @return {BufferGeometry} The geometry.
 */
function load( text, fast ) {

	const bytes = new TextEncoder().encode( text ).buffer;
	const geometries = [[ text, true ], [ bytes, true ], [ text, false ], [ bytes, false ]].map( ( [ data, enabled ] ) => {

		setRustyWasmEnabled( enabled );
		return new STLLoader().parse( data );

	} );
	setRustyWasmEnabled( true );
	assert.equal( wasmParseFacets( bytes ) !== null, fast );

	for ( const geometry of geometries ) {

		for ( const name of [ 'position', 'normal' ] ) assert.deepEqual( geometry.attributes[ name ].array, geometries[ 3 ].attributes[ name ].array );
		assert.deepEqual( geometry.groups, geometries[ 3 ].groups );
		assert.deepEqual( geometry.userData, geometries[ 3 ].userData );

	}

	return geometries[ 0 ];

}

describe( 'STLLoader with a Schrimp kernel', () => {

	before( async () => {

		await initRustyWasm();

	} );
	after( () => setRustyWasmEnabled( true ) );

	it( 'reads numbers of all lengths, more than one solid and their names', () => {

		const text = 'solid first part\r\n' + facet( 0, '-0', '1e0', 1, 2, 3, '.5', '6.', '+7', '1.5e2', '-2.25E-1', 0 ) + 'endsolid first part\n'
			+ 'solid größe\n' + facet( '6.123233995736766e-17', '1e-40', 1, '3.14159265358979323846264', '123456789012345678901', '1e25', 0, 0, 0, 1, 1, 1 )
			+ facet( '6.123233995736766e-17', 0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0 ).repeat( 900 ) + 'endsolid\n'
			+ 'solid\n\nendsolid\nsolid\nendsolid my solid\n';
		const { attributes, groups, userData } = load( text, true );

		assert.deepEqual( Array.from( attributes.position.array.slice( 0, 9 ) ), [ 1, 2, 3, 0.5, 6, 7, 150, - 0.225, 0 ].map( Math.fround ) );
		assert.deepEqual( Array.from( attributes.position.array.slice( 9, 12 ) ), [ Math.PI, 123456789012345678901, 1e25 ].map( Math.fround ) );
		assert.deepEqual( Array.from( attributes.normal.array.slice( 9, 15 ) ), [ 6.123233995736766e-17, 1e-40, 1, 6.123233995736766e-17, 1e-40, 1 ].map( Math.fround ) );
		assert.deepEqual( groups.map( ( g ) => [ g.start, g.count, g.materialIndex ] ), [[ 0, 3, 0 ], [ 3, 2703, 1 ], [ 2706, 0, 2 ], [ 2706, 0, 3 ]] );
		assert.deepEqual( userData.groupNames, [ 'first part', 'größe', '', 'endsolid' ] );

	} );

	it( 'leaves unusual files to JavaScript', () => {

		const good = facet( 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0 ), { error } = console;
		console.error = () => {};

		try {

			for ( const broken of [
				good.replace( 'normal 0', 'normal nan' ),
				good.replace( 'endloop', 'vertex 1 1 1 endloop' ),
				good.replace( '    outer loop\n', '' ),
				good.replace( 'normal 0 0 1', '' )
			] ) {

				const { attributes, groups } = load( `solid a\n${ good }${ broken }endsolid a\n`, false );
				assert.equal( attributes.position.count, groups[ 0 ].count );

			}

			// No `endsolid`: nothing of the solid counts
			assert.equal( load( `solid a\n${ good }endsolid a\nsolid b\n${ good }`, false ).attributes.position.count, 3 );
			// A name with the word `facet`
			load( `solid a facet of it\n${ good }endsolid\n`, false );
			// A name with the word `solid` before another solid
			load( `solid a\n${ good }endsolid my solid\nsolid b\n${ good }endsolid b\n`, false );

		} finally {

			console.error = error;

		}

	} );

} );
