import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, describe, it } from 'node:test';

import { BoxGeometry, BufferAttribute, BufferGeometry, PlaneGeometry, SphereGeometry } from 'three';
import { bevelMesh, displaceMesh, smoothMesh, solidifyMesh, subdivideMesh } from '../../examples/jsm/scene/GeometryModifiers.js';
import { setRustyWasmEnabled, wasmDisplaceMeshFbm, wasmRecomputeSmoothNormals, wasmSmoothTaubinMesh, wasmSubdivideMesh } from '../../examples/jsm/wasm/RustyWasmCore.js';

function createRandom( seed ) {

	return ( count ) => {

		seed = seed * 16807 % 2147483647;
		return seed % count;

	};

}

/** A closed box with uneven points and without texture coordinates. */
function createLump( seed ) {

	const random = createRandom( seed ), moves = new Map();
	const geometry = new BoxGeometry( 2, 1, 1, 5, 3, 4 );
	const { array } = geometry.attributes.position;

	for ( let i = 0; i < array.length; i += 3 ) {

		const key = Array.from( array.subarray( i, i + 3 ), ( v ) => v.toFixed( 3 ) ).join();
		if ( ! moves.has( key ) ) moves.set( key, [ random( 100 ) / 1000, random( 100 ) / 1000, random( 100 ) / 1000 ] );
		moves.get( key ).forEach( ( move, k ) => ( array[ i + k ] += move ) );

	}

	geometry.deleteAttribute( 'uv' );
	geometry.clearGroups(); // keeps the triangles in their order
	return geometry;

}

/** Random triangles between a few points, so that edges have any number of faces and some faces occur twice. */
function createSoup( seed ) {

	const random = createRandom( seed ), geometry = new BufferGeometry(), index = [];
	const count = 4 + random( 20 );
	geometry.setAttribute( 'position', new BufferAttribute( Float32Array.from( { length: count * 3 }, () => random( 1000 ) / 500 - 1 ), 3 ) );
	if ( random( 2 ) === 0 ) geometry.setAttribute( 'uv', new BufferAttribute( Float32Array.from( { length: count * 2 }, () => random( 5 ) / 4 ), 2 ) );
	for ( let i = 1 + random( 40 ); i > 0; i -- ) index.push( random( count ), random( count ), random( count ) );
	index.push( 0, 1, 2, 2, 1, 0 );
	return geometry.setIndex( index );

}

const MODIFIERS = {
	loop: ( geometry ) => subdivideMesh( geometry, { levels: 2 } ),
	catmullClark: ( geometry ) => subdivideMesh( geometry, { levels: 2, algorithm: 'catmull-clark' } ),
	smooth: ( geometry ) => smoothMesh( geometry, { iterations: 3 } ),
	displace: ( geometry ) => displaceMesh( geometry, { strength: 0.1, frequency: 2.5, octaves: 3, seed: 7 } ),
	solidify: ( geometry ) => solidifyMesh( geometry, { thickness: 0.1, offset: 0.3 } )
};

// Of the first JavaScript version, for the lump, a box and a sheet with a texture
const GOLDEN = {
	loop: [ 'f3526a0df392', '5f7f90a3987a', '80286575ff00' ],
	catmullClark: [ '63c4e18c7858', 'f8fb80bb411c', 'cf65722bebf1' ],
	smooth: [ 'd3e7cb6124f6', '7cac4a32b444', '2c7ccad20b40' ],
	displace: [ 'f68cae62de63', '621d7c4945b2', '67b635067dbc' ],
	solidify: [ '9351afed906b', '01eb15a03252', '948510f1498b' ]
};

function getArrays( geometry ) {

	return [ ...Object.values( geometry.attributes ), geometry.index ].map( ( attribute ) => attribute.array );

}

function hash( geometry ) {

	const sum = createHash( 'sha256' );
	for ( const array of getArrays( geometry ) ) sum.update( new Uint8Array( array.buffer, array.byteOffset, array.byteLength ) );
	return sum.digest( 'hex' ).slice( 0, 12 );

}

/** How much of the texture the widest triangle covers in each direction. */
function getWidestTriangle( geometry ) {

	const { uv } = geometry.attributes, { index } = geometry;
	const widest = [ 0, 0 ];

	for ( let i = 0; i < index.count; i += 3 ) {

		for ( let k = 0; k < 2; k ++ ) {

			const values = [ 0, 1, 2 ].map( ( j ) => uv.getComponent( index.getX( i + j ), k ) );
			widest[ k ] = Math.max( widest[ k ], Math.max( ...values ) - Math.min( ...values ) );

		}

	}

	return widest;

}

describe( 'Modeling kernels', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	for ( const enabled of [ true, false ] ) {

		const name = enabled ? 'WASM' : 'JavaScript';

		it( `gives the surfaces of the first version (${ name })`, () => {

			setRustyWasmEnabled( enabled );
			const box = new BoxGeometry( 2, 1, 1, 3, 2, 1 ).deleteAttribute( 'uv' );
			const sheet = new PlaneGeometry( 1, 1, 7, 5 );
			const hashes = {};

			for ( const [ modifier, modify ] of Object.entries( MODIFIERS ) ) hashes[ modifier ] = [ createLump( 5 ), box, sheet ].map( ( geometry ) => hash( modify( geometry ) ) );

			assert.deepEqual( hashes, GOLDEN );

		} );

		it( `keeps the seams of a texture (${ name })`, () => {

			setRustyWasmEnabled( enabled );
			const sphere = new SphereGeometry( 1, 24, 16 ), box = new BoxGeometry( 1, 1, 1 );
			const same = { smooth: 1, displace: 1, loop: 4, catmullClark: 2 };

			for ( const [ modifier, parts ] of Object.entries( same ) ) {

				const [ across, along ] = getWidestTriangle( MODIFIERS[ modifier ]( sphere ) );
				assert.ok( across <= 1 / 24 / parts + 1e-6 && along <= 1 / 16 / parts + 1e-6, `${ modifier }: ${ across } x ${ along }` );

			}

			// Every side of a box shows the whole picture
			const { attributes, index } = subdivideMesh( box, { levels: 0 } );
			const corners = Array.from( index.array, ( i ) => [ attributes.uv.getX( i ), attributes.uv.getY( i ) ] );
			assert.deepEqual( corners, Array.from( box.index.array, ( i ) => [ box.attributes.uv.getX( i ), box.attributes.uv.getY( i ) ] ) );

			// A seam is no opening that needs a rim
			const solid = solidifyMesh( sphere, { thickness: 0.1 } );
			assert.equal( solid.index.count, 2 * subdivideMesh( sphere, { levels: 0 } ).index.count );

		} );

	}

	it( 'gives the same as JavaScript for any mesh', () => {

		for ( let seed = 1; seed <= 150; seed ++ ) {

			const soup = createSoup( seed * 7919 );

			for ( const [ modifier, modify ] of Object.entries( MODIFIERS ) ) {

				setRustyWasmEnabled( true );
				const kernel = modify( soup );
				setRustyWasmEnabled( false );
				assert.deepEqual( getArrays( kernel ), getArrays( modify( soup ) ), `${ modifier }, mesh ${ seed }` );

			}

		}

	} );

	it( 'leaves wrong input to the JavaScript version', () => {

		const points = new Float32Array( 9 ), wrong = new Uint32Array( [ 0, 1, 3 ] ), right = new Uint32Array( [ 0, 1, 2 ] );
		const uvs = new Float32Array( 6 );

		assert.equal( wasmSubdivideMesh( points, wrong, 1 ), null );
		assert.equal( wasmSubdivideMesh( points, right, 1, false, { uvs: uvs.subarray( 2 ), corners: null, points: null } ), null );
		assert.equal( wasmSubdivideMesh( points, right, 1, false, { uvs, corners: wrong, points: right } ), null );
		assert.equal( wasmSubdivideMesh( points, right, 1, false, { uvs, corners: right, points: wrong } ), null );
		assert.equal( wasmSubdivideMesh( points, right, 40 ), null );
		assert.equal( wasmSmoothTaubinMesh( points, wrong, 1, 0.5, - 0.5 ), null );
		assert.equal( wasmRecomputeSmoothNormals( points, wrong ), null );
		assert.equal( wasmDisplaceMeshFbm( points, uvs, 1, 1, 1, 1 ), null );

		setRustyWasmEnabled( false );
		assert.equal( wasmSubdivideMesh( points, right, 1 ), null );

	} );

	it( 'bevels the same with and without WASM', () => {

		const lump = createLump( 11 );
		const kernel = bevelMesh( lump, { width: 0.02, segments: 2 } );
		setRustyWasmEnabled( false );
		assert.deepEqual( getArrays( kernel ), getArrays( bevelMesh( lump, { width: 0.02, segments: 2 } ) ) );

	} );

} );
