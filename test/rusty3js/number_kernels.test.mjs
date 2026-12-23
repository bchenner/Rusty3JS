import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, describe, it } from 'node:test';

import { LUTCubeLoader } from '../../examples/jsm/loaders/LUTCubeLoader.js';
import { parseNumbers } from '../../examples/jsm/wasm/RustyNumbers.js';
import { setRustyWasmEnabled, wasmParseNumbers, wasmParseTriples } from '../../examples/jsm/wasm/RustyWasmCore.js';

const odd = [ 'nan', 'INF', '-inf', 'Infinity', '1e400', '-0', '1.', '.5', '+3', '--4', '5abc', '0x10', '1e', '12345678901234567890123', '0.1234567890123456789012', '4.9e-324', '7 8' ];

/**
 * A list of numbers in the notations that exporters write.
 *
 * @param {number} count - The number of items.
 * @param {number} [oddEvery=0] - Puts an unusual item at each of these places; 0 for none.
 * @return {Array<string>} The items.
 */
function items( count, oddEvery = 0 ) {

	return Array.from( { length: count }, ( _, i ) => {

		if ( oddEvery > 0 && i % oddEvery === 1 ) return odd[ ( i / oddEvery | 0 ) % odd.length ];

		const value = Math.sin( i * 12.9898 ) * 43758.5453;
		return [ value.toFixed( 6 ), String( value ), value.toExponential( 8 ), String( i ), ( value / 1e9 ).toPrecision( 9 ) ][ i % 5 ];

	} );

}

describe( 'number list kernels', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	it( 'reads the same numbers as parseFloat() and parseInt()', () => {

		for ( const oddEvery of [ 0, 97 ] ) {

			// more than the 4096 numbers that one call of the kernel reads
			const list = items( 20000, oddEvery );

			assert.deepEqual( parseNumbers( list.join( ',' ), { commas: true } ), list.map( ( item ) => parseFloat( item ) ) );
			assert.deepEqual( parseNumbers( list.join( ' , ' ), { commas: true, integers: true } ), list.map( ( item ) => parseInt( item ) ) );

			const text = ' \n' + list.join( ' \t\r\n' ) + '\n ';
			const words = text.trim().split( /\s+/ );

			assert.deepEqual( parseNumbers( text ), words.map( ( item ) => parseFloat( item ) ) );
			assert.deepEqual( parseNumbers( text, { integers: true } ), words.map( ( item ) => parseInt( item ) ) );

		}

	} );

	it( 'keeps empty items between commas', () => {

		const text = '1,,2, ,3,' + '4,'.repeat( 400 );

		assert.deepEqual( parseNumbers( text, { commas: true } ), text.split( ',' ).map( ( item ) => parseFloat( item ) ) );

	} );

	it( 'reads plain lists in the kernel and leaves lists of unusual items to JavaScript', () => {

		assert.equal( wasmParseNumbers( items( 5000 ).join( ' ' ) ).length, 5000 );
		assert.equal( wasmParseNumbers( 'nan '.repeat( 5000 ) ), null );
		assert.equal( wasmParseNumbers( '   ' ), null );
		assert.deepEqual( parseNumbers( 'nan '.repeat( 5000 ) ), new Array( 5000 ).fill( NaN ) );
		assert.deepEqual( parseNumbers( 'x'.repeat( 1e6 ) + ' 1 2' ), [ NaN, 1, 2 ] );

	} );

	it( 'gives the same numbers without WASM', () => {

		const text = items( 3000, 50 ).join( ' ' );
		const kernel = parseNumbers( text );
		setRustyWasmEnabled( false );

		assert.equal( wasmParseNumbers( text ), null );
		assert.deepEqual( parseNumbers( text ), kernel );

	} );

	it( 'reads LUT files as the regular expression does', () => {

		const file = readFileSync( new URL( '../../examples/luts/Clayton 33.CUBE', import.meta.url ), 'utf8' );
		const small = 'TITLE "small"\n# 1 2 3\nLUT_3D_SIZE 2\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 1 1 1\n\n' +
			'0 0 0\n1 0 0  \n0.5 1e-1 0\r\n1 1 0\n0 0 1\n1 0 1\n 9 9 9\n1 2\n1 2 3 4\n0 1 1\n1 1 1';

		for ( const text of [ file, small ] ) {

			setRustyWasmEnabled( true );
			assert.notEqual( wasmParseTriples( text ), null );
			const kernel = new LUTCubeLoader().parse( text );
			setRustyWasmEnabled( false );
			const js = new LUTCubeLoader().parse( text );

			assert.equal( kernel.size, js.size );
			assert.deepEqual( kernel.texture3D.image.data, js.texture3D.image.data );

		}

	} );

} );
