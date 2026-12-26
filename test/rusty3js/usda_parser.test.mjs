import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { USDAParser } from '../../examples/jsm/loaders/usd/USDAParser.js';
import { setRustyWasmEnabled } from '../../examples/jsm/wasm/RustyWasmCore.js';

const read = ( ...lines ) => {

	const { specsByPath } = new USDAParser().parseData( [ '#usda 1.0', 'def Mesh "mesh" # a comment [', '{', ...lines, '}', '' ].join( '\n' ) );
	return ( name ) => specsByPath[ `/mesh.${ name }` ]?.fields.default;

};

describe( 'USDAParser', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	it( 'reads lists that end with a comma, and numbers without a digit before or after the point', () => {

		const get = read( '  point3f[] points = [', '    (0, 1, 2), # first', '    (.5, 6., +7),', '  ] (', '    interpolation = "vertex"', '  )', '  int[] faceVertexIndices = [0, 1, 2,]' );

		assert.deepEqual( get( 'points' ), [ 0, 1, 2, 0.5, 6, 7 ] );
		assert.deepEqual( get( 'faceVertexIndices' ), [ 0, 1, 2 ] );

	} );

	it( 'reads the same long lists with and without the kernel', () => {

		const points = Array.from( { length: 900 }, ( _, i ) => Number( ( Math.sin( i ) / 7 ).toPrecision( 7 ) ) );
		const row = ( i ) => `(${ points.slice( i * 3, i * 3 + 3 ).join( ', ' ) })`;
		const lines = [ `  point3f[] points = [${ Array.from( { length: 300 }, ( _, i ) => row( i ) ).join( ', ' ) }]`, '  float3[] normals = [', ...Array.from( { length: 300 }, ( _, i ) => row( i ) + ',' ), '  ]' ];

		for ( const enabled of [ true, false ] ) {

			setRustyWasmEnabled( enabled );
			assert.deepEqual( read( ...lines )( 'points' ), points );
			assert.deepEqual( read( ...lines )( 'normals' ), points );

		}

	} );

	it( 'keeps matrices, words and other lists as they are', () => {

		const get = read( '  matrix4d[] m = [((1, 0, 0, 0), (0, 1, 0, 0), (0, 0, 1, 0), (4, 5, 6, 1))]', '  token[] joints = ["a", "a/b"]', '  bool[] b = [true, false]', '  float[] f = [1, inf]', '  float[] none = []', '  string s = "x # y = z"' );

		assert.deepEqual( get( 'm' ), [[ 1, 0, 0, 0 ], [ 0, 1, 0, 0 ], [ 0, 0, 1, 0 ], [ 4, 5, 6, 1 ]] );
		assert.deepEqual( get( 'joints' ), [ 'a', 'a/b' ] );
		assert.deepEqual( get( 'b' ), [ true, false ] );
		assert.deepEqual( get( 'f' ), [ 1, 'inf' ] );
		assert.deepEqual( get( 'none' ), [] );
		assert.equal( get( 's' ), 'x # y = z' );

	} );

} );
