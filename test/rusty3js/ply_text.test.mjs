import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { PLYLoader } from '../../examples/jsm/loaders/PLYLoader.js';
import { setRustyWasmEnabled } from '../../examples/jsm/wasm/RustyWasmCore.js';

/**
 * Reads a file with and without the kernel, and returns the arrays of the geometry as text.
 *
 * @param {string|ArrayBuffer} data - The file.
 * @return {Array<Object>} The arrays with the kernel, and without it.
 */
function read( data ) {

	return [ true, false ].map( ( enabled ) => {

		setRustyWasmEnabled( enabled );

		const loader = new PLYLoader();
		loader.setCustomPropertyNameMapping( { quality: [ 'quality' ] } );
		const geometry = loader.parse( data );

		const arrays = { index: geometry.index && geometry.index.array };
		for ( const name in geometry.attributes ) arrays[ name ] = geometry.attributes[ name ].array;
		return arrays;

	} );

}

function file( { faces = [], faceProperties = '', nl = '\n' } ) {

	const vertices = Array.from( { length: 60 }, ( _, i ) => [ ( i / 7 - 3 ).toFixed( 4 ), i % 9, ( Math.sin( i ) * 1e-7 ).toExponential( 3 ), i * 4, 255 - i, i, `.${ i }` ].join( ' ' ) );

	return [
		'ply', 'format ascii 1.0', 'comment 1 2 3',
		'element vertex 60', 'property float x', 'property double y', 'property float z',
		'property uchar red', 'property uchar green', 'property uchar blue', 'property float quality',
		`element face ${ faces.length }`, 'property list uchar int vertex_indices', ...( faceProperties ? [ faceProperties ] : [] ),
		'end_header', ...vertices, ...faces, ''
	].join( nl );

}

describe( 'text of PLYLoader', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	const faces = Array.from( { length: 50 }, ( _, i ) => [ `3 ${ i } ${ i + 1 } ${ i + 2 }`, `4 ${ i } ${ i + 1 } ${ i + 2 } ${ i + 3 }`, `5 0 1 2 3 ${ i }` ][ i % 3 ] );

	it( 'the kernel gives the same geometry', () => {

		for ( const nl of [ '\n', '\r\n' ] ) {

			const [ kernel, script ] = read( file( { faces, nl } ) );
			assert.deepEqual( kernel, script );
			assert.equal( kernel.position.length, 180 );
			assert.equal( kernel.index.length, 17 * 3 + 17 * 6 );
			assert.ok( Math.abs( kernel.quality[ 25 ] - 0.25 ) < 1e-6 );

		}

		const bytes = new TextEncoder().encode( file( { faces } ) ).buffer;
		assert.deepEqual( ...read( bytes ) );

	} );

	it( 'reads texture coordinates of faces', () => {

		const rows = faces.map( ( face ) => {

			const n = Number( face[ 0 ] ) * 2;
			return `${ face } ${ n } ${ Array.from( { length: n }, ( _, i ) => i / 8 ).join( ' ' ) }`;

		} );

		const [ kernel, script ] = read( file( { faces: rows, faceProperties: 'property list uchar float texcoord' } ) );
		assert.deepEqual( kernel, script );
		assert.equal( kernel.uv.length, ( 17 * 3 + 17 * 6 ) * 2 );

	} );

	it( 'reads the whole part of a file that is cut off', () => {

		const text = file( { faces } );
		const start = text.indexOf( 'end_header' ) + 11;

		for ( let end = start + 600; end < text.length; end += 97 ) assert.deepEqual( ...read( text.slice( 0, end ) ) );

	} );

} );
