import test from 'node:test';
import assert from 'node:assert/strict';

import { PCDLoader } from '../../examples/jsm/loaders/PCDLoader.js';
import { XYZLoader } from '../../examples/jsm/loaders/XYZLoader.js';
import { setRustyWasmEnabled, wasmParseNumbers } from '../../examples/jsm/wasm/RustyWasmCore.js';

const random = ( () => {

	let state = 7;
	return () => ( state = Math.imul( state, 48271 ) >>> 0 ) / 2 ** 32;

} )();

const item = () => [ ( random() * 20 - 10 ).toFixed( 5 ), String( random() * 1e-9 ), String( Math.floor( random() * 100 ) ) ][ Math.floor( random() * 3 ) ];
const byte = () => Math.floor( random() * 256 );
const lines = ( count, row, end = '\n' ) => Array.from( { length: count }, ( _, i ) => row( i ).join( ' ' ) + end ).join( '' );

function attributesOf( result ) {

	return Object.fromEntries( Object.entries( ( result.geometry || result ).attributes ).map( ( [ name, { array, itemSize } ] ) => [ name, { array, itemSize } ] ) );

}

function readBoth( read ) {

	const wasm = attributesOf( read() );
	setRustyWasmEnabled( false );

	try {

		assert.deepEqual( wasm, attributesOf( read() ) );

	} finally {

		setRustyWasmEnabled( true );

	}

	return wasm;

}

test( 'XYZLoader reads the same points with and without WASM', () => {

	const files = {
		points: lines( 300, () => [ item(), item(), item() ] ),
		windows: lines( 300, () => [ '', item(), item(), item(), '' ], '\r\n' ) + '\r\n',
		colors: lines( 300, () => [ item(), item(), item(), byte(), byte(), byte() ] ),
		oddColors: '1 2 3 1.5 300 -4\n',
		comments: '# a list\n1 2 3\n#1 2 3\n4 5 6',
		mixed: '1 2 3\n4 5 6 7 8 9\n1 2\n 3 4 5',
		uneven: '1 2 3\n4 5\n6 7 8 9',
		wide: '1 2 3\n1 2 3 4 5 6 7 8 9',
		words: 'a b c\n1 2 3',
		empty: ''
	};

	const counts = Object.entries( files ).map( ( [ name, text ] ) => [ name, readBoth( () => new XYZLoader().parse( text ) ).position.array.length / 3 ] );
	assert.deepEqual( Object.fromEntries( counts ), { points: 300, windows: 300, colors: 300, oddColors: 1, comments: 2, mixed: 3, uneven: 1, wide: 1, words: 2, empty: 0 } );

	assert.equal( wasmParseNumbers( files.colors, false, false, 6 ).length, 1800 );
	for ( const name of [ 'mixed', 'uneven', 'wide' ] ) assert.equal( wasmParseNumbers( files[ name ], false, false, 3 ), null );

} );

test( 'PCDLoader reads the same ASCII points with and without WASM', () => {

	const read = ( fields, types, counts, row ) => {

		const text = `VERSION .7\nFIELDS ${ fields }\nSIZE ${ fields.replaceAll( /\S+/g, '4' ) }\nTYPE ${ types }\nCOUNT ${ counts }\nWIDTH 200\nHEIGHT 1\nVIEWPOINT 0 0 0 1 0 0 0\nPOINTS 200\nDATA ascii\n${ lines( 200, row ) }`;
		return readBoth( () => new PCDLoader().parse( new TextEncoder().encode( text ).buffer ) );

	};

	const asFloat = ( rgb ) => new Float32Array( Uint32Array.of( rgb ).buffer )[ 0 ];

	const colors = read( 'x y z rgb', 'F F F F', '1 1 1 1', ( i ) => [ item(), item(), item(), asFloat( i << 16 | 255 << 8 ) ] ).color.array;
	assert.equal( colors.length, 600 );
	assert.ok( colors[ 1 ] === 1 && colors[ 2 ] === 0 && colors[ 3 * 199 ] > colors[ 3 * 100 ] );

	read( 'x y z rgb', 'F F F U', '1 1 1 1', () => [ item(), item(), item(), byte() << 16 | byte() << 8 | byte() ] );
	read( 'x _ y z', 'F U F F', '1 3 1 1', () => [ item(), 1, 2, 3, item(), item() ] );

	const all = read( 'x y z normal_x normal_y normal_z intensity label', 'F F F F F F F I', '1 1 1 1 1 1 1 1', ( i ) => [ item(), item(), item(), 0, 0, 1, item(), i ] );
	assert.deepEqual( Object.keys( all ), [ 'position', 'normal', 'intensity', 'label' ] );
	assert.ok( all.label.array instanceof Int32Array && all.label.array[ 199 ] === 199 );

} );
