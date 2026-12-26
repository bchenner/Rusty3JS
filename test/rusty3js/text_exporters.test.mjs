import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { BoxGeometry, BufferAttribute, Mesh, MeshStandardMaterial, Scene, SphereGeometry, TorusGeometry } from 'three';

import { OBJExporter } from '../../examples/jsm/exporters/OBJExporter.js';
import { PLYExporter } from '../../examples/jsm/exporters/PLYExporter.js';
import { STLExporter } from '../../examples/jsm/exporters/STLExporter.js';
import { printRows } from '../../examples/jsm/wasm/RustyNumbers.js';
import { setRustyWasmEnabled, wasmPrintRows } from '../../examples/jsm/wasm/RustyWasmCore.js';

/**
 * Numbers of all kinds: every power of two and of ten with its neighbours, whole numbers, and any bits.
 *
 * @return {Float64Array} The numbers.
 */
function numbers() {

	const values = [ 0, - 0, NaN, Infinity, - Infinity, Number.MAX_VALUE, 5e-324, 2.225073858507201e-308, 0.1 + 0.2, 1 / 3, 1.5e-7, 9.999999999999999e-7, 999999999999999900000 ];

	for ( let e = - 1074; e <= 1023; e ++ ) values.push( 2 ** e, 2 ** e * ( 1 + 2 ** - 52 ), - ( 2 ** e ) * ( 1 - 2 ** - 53 ) );
	for ( let e = - 324; e <= 308; e ++ ) values.push( Number( `1e${ e }` ), Number( `-1.2345678901234567e${ e }` ) );

	const bits = new Uint32Array( 40000 );
	for ( let i = 0, state = 1; i < bits.length; i ++ ) bits[ i ] = state = Math.imul( state, 1664525 ) + 1013904223;
	values.push( ...new Float64Array( bits.buffer ), ...bits, ...Array.from( bits, ( v ) => Math.fround( v / 7e8 ) ) );

	return new Float64Array( values );

}

describe( 'text of numbers', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	it( 'the kernel writes each number as String() does', () => {

		const values = numbers();
		assert.deepEqual( wasmPrintRows( '#\n', values ).split( '\n' ), [ ...Array.from( values, String ), '' ] );

	} );

	it( 'the kernel writes seven digits as toPrecision( 7 ) does, ties too', () => {

		const values = numbers().filter( ( value ) => value === 0 || ( Math.abs( value ) > 1.1e-45 && Math.abs( value ) < 9e14 ) );
		const ties = Array.from( { length: 5000 }, ( _, i ) => ( i * 7993 + 0.5 ) / 2 ** ( i % 24 ) );
		const all = new Float64Array( [ ...values, ...ties ] );
		assert.deepEqual( wasmPrintRows( '~\n', all ).split( '\n' ), [ ...Array.from( all, ( value ) => value.toPrecision( 7 ) ), '' ] );

		assert.equal( wasmPrintRows( '~\n', new Float64Array( [ 1, 1e20 ] ) ), null, 'JavaScript writes very large numbers' );

	} );

	it( 'rows are the same with and without the kernel', () => {

		const values = Float64Array.from( { length: 90000 }, ( _, i ) => i / 8 );
		const text = wasmPrintRows( 'f #/=/= ~ #\n', values );

		setRustyWasmEnabled( false );
		assert.equal( wasmPrintRows( '#', values ), null );
		assert.equal( printRows( 'f #/=/= ~ #\n', values ), text );
		assert.equal( text.slice( 0, 49 ), 'f 0/0/0 0.1250000 0.25\nf 0.375/0.375/0.375 0.5000' );
		assert.equal( printRows( '#', new Float64Array( 0 ) ), '' );

	} );

	it( 'OBJ, STL and PLY files are the same with and without the kernel', () => {

		const mesh = ( geometry, ...without ) => {

			without.forEach( ( name ) => geometry.deleteAttribute( name ) );
			const object = new Mesh( geometry, new MeshStandardMaterial() );
			object.position.set( 0.3, 1, 2 );
			object.rotation.set( 0.2, 0.7, 0 );
			return object;

		};

		const coloured = new SphereGeometry( 1, 20, 20 );
		coloured.setAttribute( 'color', new BufferAttribute( new Uint8Array( coloured.attributes.position.count * 3 ).map( ( _, i ) => i * 37 ), 3, true ) );

		const scene = new Scene();
		scene.add( mesh( new SphereGeometry() ), mesh( new BoxGeometry(), 'uv' ), mesh( coloured ), mesh( new TorusGeometry().toNonIndexed(), 'normal' ) );
		scene.updateMatrixWorld( true );

		const write = () => [ new OBJExporter().parse( scene ), new STLExporter().parse( scene ), new PLYExporter().parse( scene ) ];
		const texts = write();
		setRustyWasmEnabled( false );
		assert.deepEqual( write(), texts );

		const lines = texts[ 0 ].split( '\n' );
		assert.equal( lines.filter( ( line ) => /^v( -?\d[\d.e-]*){3}$/.test( line ) ).length, 561 + 24 + 3456 );
		assert.equal( lines.filter( ( line ) => /^v( -?\d[\d.e-]*){6}$/.test( line ) ).length, 441 );
		assert.ok( lines.includes( 'f 562//562 564//564 563//563' ), 'a mesh without uvs' );
		assert.ok( lines.includes( 'f 586/562/586 607/583/607 608/584/608' ), 'fewer uvs than vertices before it' );

	} );

} );
