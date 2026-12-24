import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { Vector3 } from 'three';
import { LDrawLoader } from 'three/addons/loaders/LDrawLoader.js';
import { LDrawConditionalLineMaterial } from 'three/addons/materials/LDrawConditionalLineMaterial.js';

const COLORS = [ 1, 2, 4 ].map( ( code ) => `0 !COLOUR Color${ code } CODE ${ code } VALUE #C91A09 EDGE #333333` );
const IDENTITY = '0 0 0 1 0 0 0 1 0 0 0 1';

function parse( text, smoothNormals = true ) {

	const loader = new LDrawLoader();
	loader.setConditionalLineMaterial( LDrawConditionalLineMaterial );
	loader.smoothNormals = smoothNormals;
	return new Promise( ( resolve, reject ) => loader.parse( text, resolve, reject ) );

}

function meshesOf( group ) {

	const meshes = [];
	group.traverse( ( object ) => {

		if ( object.isMesh ) meshes.push( object );

	} );
	return meshes;

}

// A model of one part, the part with the given lines, and files the part uses
function model( part, files = {}, certified = true ) {

	const file = ( name, type, lines, isCertified ) => [ `0 FILE ${ name }`, `0 ${ name }`, `0 !LDRAW_ORG ${ type }`, ...( isCertified ? [ '0 BFC CERTIFY CCW' ] : [] ), ...lines, '' ].join( '\n' );
	return [
		file( 'main.ldr', 'Model', [ ...COLORS, `1 4 ${ IDENTITY } part.dat` ], true ),
		file( 'part.dat', 'Part', part, true ),
		...Object.entries( files ).map( ( [ name, lines ] ) => file( name, 'Primitive', lines, certified ) )
	].join( '\n' );

}

// Two quads that meet at x = 1 with a bend of 45 degrees
const BENT = [ '4 16 0 0 0 1 0 0 1 0 1 0 0 1', '4 16 1 0 0 2 1 0 2 1 1 1 0 1' ];

function normalsAt( mesh, x ) {

	const { position, normal } = mesh.geometry.attributes;
	const found = new Set();
	for ( let i = 0; i < position.count; i ++ ) {

		if ( Math.abs( position.getX( i ) - x ) < 1e-6 ) found.add( [ normal.getX( i ), normal.getY( i ), normal.getZ( i ) ].map( ( v ) => ( v + 0 ).toFixed( 4 ) ).join() );

	}

	return found;

}

test( 'LDrawLoader - faces share normals over a soft edge, not over a line or a sharp bend', async () => {

	const [ soft ] = meshesOf( await parse( model( BENT ) ) );
	assert.equal( soft.geometry.attributes.position.count, 12 );
	assert.equal( normalsAt( soft, 1 ).size, 1 );
	assert.equal( normalsAt( soft, 0 ).size, 1 );
	const shared = [ ...normalsAt( soft, 1 ) ][ 0 ].split( ',' ).map( Number );
	assert.ok( Math.abs( Math.hypot( ...shared ) - 1 ) < 1e-3 );
	assert.ok( Math.abs( shared[ 0 ] ) > 0.3 && Math.abs( shared[ 1 ] ) > 0.9 );

	const [ hard ] = meshesOf( await parse( model( [ ...BENT, '2 24 1 0 0 1 0 1' ] ) ) );
	assert.equal( normalsAt( hard, 1 ).size, 2 );

	const [ flat ] = meshesOf( await parse( model( BENT ), false ) );
	assert.equal( normalsAt( flat, 1 ).size, 2 );

	const [ sharp ] = meshesOf( await parse( model( [ BENT[ 0 ], '4 16 1 0 0 1.1 1 0 1.1 1 1 1 0 1' ] ) ) );
	assert.equal( normalsAt( sharp, 1 ).size, 2 );

} );

test( 'LDrawLoader - a face edge that is a part of a longer line is hard in parts of several colors', async () => {

	const line = '2 24 1 0 -3 1 0 5';
	const other = '3 1 5 5 5 6 5 5 5 6 5';
	const [ one ] = meshesOf( await parse( model( [ `1 16 ${ IDENTITY } bent.dat`, line ], { 'bent.dat': BENT } ) ) );
	const [ several ] = meshesOf( await parse( model( [ `1 16 ${ IDENTITY } bent.dat`, line ], { 'bent.dat': [ ...BENT, other ] } ) ) );
	assert.equal( normalsAt( one, 1 ).size, 1, 'the slow check is for several colors only' );
	assert.equal( normalsAt( several, 1 ).size, 2 );

} );

test( 'LDrawLoader - both sides of faces of files without a certified winding', async () => {

	const lines = [ `1 16 ${ IDENTITY } bent.dat` ];
	const [ certified ] = meshesOf( await parse( model( lines, { 'bent.dat': BENT } ) ) );
	assert.equal( certified.geometry.attributes.position.count, 12 );

	const [ both ] = meshesOf( await parse( model( lines, { 'bent.dat': BENT }, false ) ) );
	const { position, normal } = both.geometry.attributes;
	assert.equal( position.count, 24 );
	assert.deepEqual( both.geometry.groups.map( ( group ) => group.count ), [ 24 ] );

	// Every triangle has an area and looks where its normals look, half of them to each side
	const a = new Vector3(), b = new Vector3(), c = new Vector3(), n = new Vector3();
	let up = 0;
	for ( let i = 0; i < 24; i += 3 ) {

		a.fromBufferAttribute( position, i );
		b.fromBufferAttribute( position, i + 1 ).sub( a );
		c.fromBufferAttribute( position, i + 2 ).sub( a );
		b.cross( c );
		assert.ok( b.length() > 0.5 );
		assert.ok( b.dot( n.fromBufferAttribute( normal, i ) ) > 0.5 );
		if ( b.y > 0 ) up ++;

	}

	assert.equal( up, 4 );

} );

test( 'LDrawLoader - a file used twice is placed twice, mirrored copies keep their front', async () => {

	const quad = [ '4 16 0 0 0 1 0 0 1 0 1 0 0 1', '2 24 0 0 0 1 0 0', '5 24 0 0 0 1 0 0 0 1 0 0 0 1' ];
	const [ mesh ] = meshesOf( await parse( model( [
		'1 16 10 0 0 1 0 0 0 1 0 0 0 1 quad.dat',
		'1 2 20 0 0 -1 0 0 0 1 0 0 0 1 quad.dat'
	], { 'quad.dat': quad } ) ) );
	const { position, normal } = mesh.geometry.attributes;
	assert.equal( position.count, 12 );
	assert.equal( mesh.geometry.groups.length, 2 );
	assert.equal( mesh.material.length, 2 );

	const xs = Array.from( { length: 12 }, ( _, i ) => position.getX( i ) );
	assert.deepEqual( [ ...new Set( xs ) ].sort( ( a, b ) => a - b ), [ 10, 11, 19, 20 ] );
	const signs = new Set( Array.from( { length: 12 }, ( _, i ) => Math.sign( normal.getY( i ) ) ) );
	assert.equal( signs.size, 1 );

	const lines = [];
	mesh.parent.traverse( ( object ) => {

		if ( object.isLineSegments ) lines.push( object );

	} );
	assert.deepEqual( lines.map( ( line ) => line.geometry.attributes.position.count ), [ 4, 4 ] );
	const conditional = lines.find( ( line ) => line.isConditionalLine ).geometry.attributes;
	assert.deepEqual( [ ...conditional.control0.array ], [ 20, 1, 0, 20, 1, 0, 10, 1, 0, 10, 1, 0 ], 'color 2 comes before color 24' );
	assert.deepEqual( [ ...conditional.control1.array ], [ 20, 0, 1, 20, 0, 1, 10, 0, 1, 10, 0, 1 ] );
	assert.deepEqual( [ ...conditional.direction.array ], [ - 1, 0, 0, - 1, 0, 0, 1, 0, 0, 1, 0, 0 ] );

} );

test( 'LDrawLoader - sample models have the vertices and normals of the original loader', async () => {

	const folder = new URL( '../../examples/models/ldraw/officialLibrary/models/', import.meta.url );
	const expected = {
		'6156-1-WindowBrick.mpd_Packed.mpd': { smooth: '637fe28b65f43814', flat: 'a3e0b7c5a1992989' },
		'30051-1-X-wingFighter-Mini.mpd_Packed.mpd': { smooth: '597c7bfa3f1cd817', flat: '3d33e1e987325623' }
	};

	for ( const [ name, hashes ] of Object.entries( expected ) ) {

		const text = fs.readFileSync( new URL( name, folder ), 'utf8' );

		for ( const smooth of [ true, false ] ) {

			const hash = createHash( 'sha1' );
			( await parse( text, smooth ) ).traverse( ( object ) => {

				for ( const attribute of Object.values( object.geometry?.attributes || {} ) ) hash.update( new Uint8Array( attribute.array.buffer ) );

			} );
			assert.equal( hash.digest( 'hex' ).slice( 0, 16 ), hashes[ smooth ? 'smooth' : 'flat' ], `${ name } smooth: ${ smooth }` );

		}

	}

} );
