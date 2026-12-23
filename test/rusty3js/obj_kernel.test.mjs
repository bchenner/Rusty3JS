import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, describe, it } from 'node:test';

import { OBJLoader } from '../../examples/jsm/loaders/OBJLoader.js';
import { setRustyWasmEnabled, wasmParseOBJ } from '../../examples/jsm/wasm/RustyWasmCore.js';

function summary( group ) {

	return group.children.map( ( { type, name, material, geometry } ) => ( {
		type, name,
		materials: [ material ].flat().map( ( { type, name, flatShading, vertexColors } ) => ( { type, name, flatShading, vertexColors } ) ),
		groups: geometry.groups,
		attributes: Object.fromEntries( Object.entries( geometry.attributes ).map( ( [ key, attribute ] ) => [ key, attribute.array ] ) )
	} ) );

}

function parseBoth( text ) {

	setRustyWasmEnabled( true );
	const kernel = new OBJLoader().parse( text );
	setRustyWasmEnabled( false );
	const js = new OBJLoader().parse( text );
	setRustyWasmEnabled( true );

	assert.deepEqual( kernel.materialLibraries, js.materialLibraries );
	assert.deepEqual( summary( kernel ), summary( js ) );
	return kernel;

}

const square = 'v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nvt 0 0\nvt 1 0.5\nvn 0 0 1\n';

describe( 'OBJLoader kernel', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	it( 'reads whole files as the JavaScript parser does', () => {

		for ( const name of [ 'female02/female02', 'female02/female02_vertex_colors', 'walt/WaltHead', 'tree' ] ) {

			const text = readFileSync( new URL( `../../examples/models/obj/${ name }.obj`, import.meta.url ), 'utf8' );
			assert.notEqual( wasmParseOBJ( text ), null, name );
			assert.ok( parseBoth( text ).children.length > 0 );

		}

	} );

	it( 'keeps objects, groups, materials and smoothing', () => {

		const group = parseBoth( square + 'mtllib a b.mtl\r\nf -4 -3 -2 -1\no é中\nf 1/1 2/2 3/1\nf 1 2 3\nusemtl x\nf 1//1 2//1 3//1\ns off\nusemtl y\nf 1/1/1 2/1/1 3/2/1\n  g  last one \nf 3 2 1\n' );

		assert.deepEqual( group.children.map( ( mesh ) => mesh.name ), [ 'é中', 'last one' ] );
		assert.deepEqual( group.materialLibraries, [ 'a b.mtl' ] );
		assert.equal( group.children[ 0 ].material.length, 2 );
		// Faces without texture coordinates get zeros
		assert.deepEqual( Array.from( group.children[ 0 ].geometry.attributes.uv.array.subarray( 0, 24 ) ), [ ...new Array( 12 ).fill( 0 ), 0, 0, 1, 0.5, 0, 0, ...new Array( 6 ).fill( 0 ) ] );

	} );

	it( 'reads point clouds with and without colors', () => {

		assert.equal( parseBoth( 'v 1 2 3\nv 4 5 6' ).children[ 0 ].type, 'Points' );
		assert.ok( parseBoth( 'v 1 2 3 0.5 0.6 0.7\nv 4 5 6 1 0 0' ).children[ 0 ].geometry.attributes.color );

	} );

	it( 'leaves unusual files to the JavaScript parser', () => {

		const files = [
			square + 'f 1 2 3\nl 1 2 3',
			square + 'p 1 2',
			square + 'o two \\\nlines\nf 1 2 3',
			square + 'f 1 2 9',
			square + 'f 0 1 2',
			square + 'f 1/1 2 3',
			square + 'f 1/1/1/1 2 3',
			'v 1 2\nv nan 1 2',
			'v 1 2 3 0.5 0.6 \nv 1 2 3'
		];

		for ( const text of files ) {

			assert.equal( wasmParseOBJ( text ), null, text );
			parseBoth( text );

		}

	} );

	it( 'reads numbers as parseFloat() does', () => {

		// The last eight lie on or next to the middle of two doubles, or on a power of two
		const numbers = [
			'0', '-0', '+2.', '.5', '-1E-3', '1e5', '0.30000001192092896', '-123456.789012345', '4.37114e-08', '1234567890123456789',
			'9007199254740993', '9007199254740993e-3', '9007199254740995e-1', '9007199254740994999e-3',
			'1.0000000000000000', '0.12500000000000000', '9007199254740991500e-3', '9007199254740991750e-3'
		];

		for ( const number of numbers ) {

			const { vertices } = wasmParseOBJ( `v ${ number } 1 1` );
			assert.ok( Object.is( vertices[ 0 ], parseFloat( number ) ), number );

		}

		for ( const number of [ 'nan', '1.5f', '1e', '-', '1e400', '12345678901234567890' ] ) assert.equal( wasmParseOBJ( `v ${ number } 1 1` ), null, number );

	} );

} );
