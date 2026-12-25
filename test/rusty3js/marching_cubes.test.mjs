import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, describe, it } from 'node:test';
import { Color, MeshBasicMaterial } from 'three';

import { MarchingCubes } from '../../examples/jsm/objects/MarchingCubes.js';
import { setRustyWasmEnabled, wasmBlurField, wasmMarchCubes } from '../../examples/jsm/wasm/RustyWasmCore.js';

function hash( cubes ) {

	const { count } = cubes.geometry.drawRange;
	const sha = createHash( 'sha256' );

	for ( const name of [ 'position', 'normal', 'uv', 'color' ] ) {

		const attribute = cubes.geometry.getAttribute( name );
		if ( attribute === undefined ) continue;
		const { array } = attribute;
		sha.update( name );
		sha.update( new Uint8Array( array.buffer, 0, Math.min( array.length, count * attribute.itemSize ) * 4 ) );

	}

	sha.update( new Uint8Array( cubes.field.buffer ) );
	return `${ count } ${ sha.digest( 'hex' ).slice( 0, 16 ) }`;

}

function build( { size = 30, uvs = false, colors = false, flat = false, blur = null, max = 10000 } ) {

	const material = new MeshBasicMaterial();
	material.flatShading = flat;

	const cubes = new MarchingCubes( size, material, uvs, colors, max );
	cubes.reset();
	cubes.addBall( 0.5, 0.45, 0.5, 0.6, 12 );
	cubes.addBall( 0.3, 0.6, 0.55, 0.4, 14, new Color( 0.9, 0.2, 0.1 ) );
	cubes.addBall( 0.62, 0.7, 0.4, 0.5, 12, [ 0.1, 0.3, 0.8 ] );
	cubes.addBall( 0.55, 0.5, 0.62, - 0.1, 12, 0x00ff00 );
	cubes.addPlaneY( 2, 12 );
	cubes.addPlaneX( 0.4, 12 );
	cubes.addPlaneZ( 0.3, 12 );
	if ( blur !== null ) cubes.blur( blur );
	cubes.update();
	return cubes;

}

// Numbers of vertices and hashes of what the addon of three.js r187 makes
const GOLDEN = [
	[ 'balls and planes', {}, '13143 21d48169eb59f5e6' ],
	[ 'colors and texture coordinates', { uvs: true, colors: true }, '13143 439c96911f27adf6' ],
	[ 'flat shading', { flat: true, size: 21 }, '5835 c94bec2a9cc2a7ba' ],
	[ 'a blurred field', { blur: 1, colors: true }, '12795 1cf9530d5ddcc6da' ],
	[ 'a strongly blurred field', { blur: 1.7, size: 17 }, '3393 254a7da7b9c8c1aa' ],
	[ 'more triangles than there is room for', { max: 100, uvs: true }, '13143 8bd4c83fb064488a' ],
	[ 'a grid without inner cubes', { size: 3, blur: 1 }, '0 85f651b978e2ef2b' ]
];

describe( 'MarchingCubes', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	for ( const [ name, settings, golden ] of GOLDEN ) {

		it( `makes the triangles of the original: ${ name }`, ( t ) => {

			t.mock.method( console, 'warn', () => {} );

			for ( const enabled of [ true, false ] ) {

				setRustyWasmEnabled( enabled );
				assert.equal( hash( build( settings ) ), golden, `WASM ${ enabled }` );

			}

		} );

	}

	it( 'has the kernels', () => {

		const { field, positionArray, normalArray } = build( {} );
		const none = new Float32Array( 0 );
		assert.equal( wasmBlurField( field.slice(), 30, 1 ), true );
		assert.equal( wasmBlurField( field.slice(), 31, 1 ), false );
		assert.equal( wasmMarchCubes( [ field, none, new Int32Array( 256 ), new Int32Array( 4096 ).fill( - 1 ) ], [ positionArray, normalArray, none, none ], 30, 80, false ), 0 );
		assert.equal( wasmMarchCubes( [ field, none, new Int32Array( 256 ), new Int32Array( 1 ) ], [ positionArray, normalArray, none, none ], 30, 80, false ), - 1 );

	} );

	it( 'takes the normals from the field as it is now, also without a reset', () => {

		for ( const enabled of [ true, false ] ) {

			setRustyWasmEnabled( enabled );

			const twice = new MarchingCubes( 24, new MeshBasicMaterial() ), once = new MarchingCubes( 24, new MeshBasicMaterial() );
			twice.addBall( 0.4, 0.5, 0.5, 0.5, 12 );
			twice.update();

			for ( const cubes of [ twice, once ] ) {

				if ( cubes === once ) cubes.addBall( 0.4, 0.5, 0.5, 0.5, 12 );
				cubes.addBall( 0.6, 0.5, 0.5, 0.5, 12 );
				cubes.update();

			}

			assert.equal( hash( twice ), hash( once ) );

		}

	} );

	it( 'shows the colors of balls that were added before colors were enabled', () => {

		const balls = ( cubes ) => {

			cubes.addBall( 0.4, 0.5, 0.5, 0.5, 12, new Color( 1, 0, 0 ) );
			cubes.addBall( 0.6, 0.5, 0.5, 0.5, 12, new Color( 0, 0, 1 ) );

		};

		const late = new MarchingCubes( 24, new MeshBasicMaterial(), false, true ), early = new MarchingCubes( 24, new MeshBasicMaterial(), false, true );
		balls( early );
		early.update();

		late.enableColors = false;
		balls( late );
		late.update();
		late.enableColors = true;
		late.update();
		assert.equal( hash( late ), hash( early ) );

	} );

} );
