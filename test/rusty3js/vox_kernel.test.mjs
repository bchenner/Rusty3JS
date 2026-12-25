import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, it } from 'node:test';

import { VOXLoader, buildMesh } from '../../examples/jsm/loaders/VOXLoader.js';
import { setRustyWasmEnabled, wasmBuildVoxelMesh } from '../../examples/jsm/wasm/RustyWasmCore.js';

function hash( { geometry, material } ) {

	const sha = createHash( 'sha256' );

	for ( const { array } of [ ...Object.values( geometry.attributes ), geometry.index ] ) {

		sha.update( array.constructor.name );
		sha.update( new Uint8Array( array.buffer, array.byteOffset, array.byteLength ) );

	}

	return `${ geometry.attributes.position.count } ${ material.vertexColors } ${ sha.digest( 'hex' ).slice( 0, 16 ) }`;

}

function buildBoth( chunk ) {

	setRustyWasmEnabled( true );
	const kernel = hash( buildMesh( chunk ) );
	setRustyWasmEnabled( false );
	assert.equal( hash( buildMesh( chunk ) ), kernel );
	return kernel;

}

const golden = {
	teapot: '88444 true 152f9f0d9aea89e7',
	monu10: '22096 true e0a9edb5feac507b',
	menger: '718896 true 051b1a2a7a01f588'
};

describe( 'VOXLoader mesher kernel', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	for ( const name of [ 'teapot', 'monu10', 'menger' ] ) {

		it( `builds ${ name }.vox as the JavaScript version does`, () => {

			const bytes = readFileSync( new URL( `../../examples/models/vox/${ name }.vox`, import.meta.url ) );
			const { chunks } = new VOXLoader().parse( bytes.buffer.slice( bytes.byteOffset, bytes.byteOffset + bytes.byteLength ) );
			assert.equal( buildBoth( chunks[ 0 ] ), golden[ name ] );

		} );

	}

	it( 'handles odd sizes, voxels outside the model and black palettes', () => {

		const data = [];
		for ( let i = 0; i < 400; i ++ ) data.push( i * 7 % 5, i * 11 % 9, i * 3 % 4, i % 3 );

		const size = { x: 5, y: 9, z: 4 };
		assert.match( buildBoth( { data: new Uint8Array( data ), size, palette: [ 0, 0xff112233, 0xff0000ff ] } ), / true / );
		assert.match( buildBoth( { data: new Uint8Array( data ), size, palette: [] } ), / false / );
		buildBoth( { data: Uint8Array.of( 200, 200, 200, 1, 0, 0, 0, 5 ), size, palette: [] } );

	} );

	it( 'leaves empty and oversized models to JavaScript', () => {

		const palette = new Float32Array( 768 );
		assert.equal( wasmBuildVoxelMesh( new Uint8Array( 0 ), { x: 1, y: 1, z: 1 }, palette ), null );
		assert.equal( wasmBuildVoxelMesh( new Uint8Array( 4 ), { x: 257, y: 1, z: 1 }, palette ), null );

	} );

} );
