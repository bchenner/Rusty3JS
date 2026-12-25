import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { Matrix3, Matrix4, Quaternion, Vector3 } from 'three';
import { GaussianSplatPLYLoader } from '../../examples/jsm/loaders/GaussianSplatPLYLoader.js';
import { KSPLATLoader } from '../../examples/jsm/loaders/KSPLATLoader.js';
import { SPLATLoader } from '../../examples/jsm/loaders/SPLATLoader.js';
import { SPZLoader } from '../../examples/jsm/loaders/SPZLoader.js';
import { writeCovariance } from '../../examples/jsm/utils/GaussianSplatUtils.js';

// The checksums come from the original three.js loaders.

const SH_COMPONENTS = [ 0, 9, 24, 45 ];

function checksum( geometry ) {

	const hash = createHash( 'sha1' );

	for ( const name of Object.keys( geometry.attributes ).sort() ) {

		const { array } = geometry.attributes[ name ];
		hash.update( name + array.constructor.name );
		hash.update( new Uint8Array( array.buffer, array.byteOffset, array.byteLength ) );

	}

	return hash.digest( 'hex' ).slice( 0, 12 );

}

function createRandom( seed ) {

	return () => ( seed = ( Math.imul( seed, 1103515245 ) + 12345 ) & 0x7fffffff ) / 0x7fffffff;

}

function readModel( path ) {

	const { buffer, byteOffset, byteLength } = fs.readFileSync( new URL( '../../examples/models/' + path, import.meta.url ) );

	return buffer.slice( byteOffset, byteOffset + byteLength );

}

// One section with full buckets of 16 splats and partly filled buckets
function createKSPLAT( level, count, degree, partialBuckets, storedBuckets = partialBuckets ) {

	const random = createRandom( 7 );
	const fullBuckets = Math.floor( ( count - partialBuckets.reduce( ( a, b ) => a + b, 0 ) ) / 16 );
	const buckets = fullBuckets + partialBuckets.length;
	const [ centerBytes, valueBytes, shBytes ] = [[ 4, 4, 4 ], [ 2, 2, 2 ], [ 2, 2, 1 ]][ level ];
	const splatBytes = centerBytes * 3 + valueBytes * 7 + 4 + SH_COMPONENTS[ degree ] * shBytes;
	const view = new DataView( new ArrayBuffer( 5120 + partialBuckets.length * 4 + buckets * 12 + splatBytes * count ) );

	view.setUint8( 1, 1 );
	for ( const [ offset, value ] of [[ 4, 1 ], [ 8, 1 ], [ 12, count ], [ 16, count ], [ 20, level ]] ) view.setUint32( offset, value, true );
	view.setFloat32( 36, - 1.25, true );
	view.setFloat32( 40, 1.75, true );

	for ( const [ offset, value ] of [[ 0, count ], [ 4, count ], [ 8, 16 ], [ 12, buckets ], [ 20, 12 ], [ 32, fullBuckets ], [ 36, partialBuckets.length ], [ 40, degree ]] ) view.setUint32( 4096 + offset, value, true );
	view.setFloat32( 4096 + 16, 5, true );

	let offset = 5120;

	const writeFloats = ( n, bytes ) => {

		for ( let i = 0; i < n; i ++, offset += bytes ) {

			if ( bytes === 4 ) view.setFloat32( offset, random() * 4 - 2, true );
			else if ( bytes === 2 ) view.setUint16( offset, random() * 0x4400, true );
			else view.setUint8( offset, random() * 256 );

		}

	};

	for ( const length of storedBuckets ) {

		view.setUint32( offset, length, true );
		offset += 4;

	}

	writeFloats( buckets * 3, 4 );

	for ( let i = 0; i < count; i ++ ) {

		writeFloats( 3, centerBytes );
		writeFloats( 7, valueBytes );
		writeFloats( 4, 1 );
		writeFloats( SH_COMPONENTS[ degree ], shBytes );

	}

	return view.buffer;

}

function createPLY( count, degree ) {

	const random = createRandom( 11 );
	const names = [ 'x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2' ];
	for ( let i = 0; i < SH_COMPONENTS[ degree ]; i ++ ) names.push( 'f_rest_' + i );
	names.push( 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3' );

	const header = `ply\nformat binary_little_endian 1.0\nelement vertex ${ count }\n${ names.map( ( name ) => `property float ${ name }\n` ).join( '' ) }end_header\n`;
	const values = Float32Array.from( { length: count * names.length }, () => random() * 4 - 2 );

	return Uint8Array.from( [ ...Buffer.from( header ), ...new Uint8Array( values.buffer ) ] ).buffer;

}

test( 'writeCovariance equals the math classes', () => {

	const random = createRandom( 3 );
	const matrix = new Matrix4(), rotationScale = new Matrix3(), covariance = new Matrix3();
	const actual = new Float32Array( 6 );

	for ( let i = 0; i < 2000; i ++ ) {

		const s = [ random(), random() * 10, random() * 1e-3 ];
		const q = i === 0 ? [ 0, 0, 0, 0 ] : [ random() - 0.5, random() - 0.5, random() - 0.5, random() - 0.5 ];

		matrix.compose( new Vector3(), new Quaternion( ...q ).normalize(), new Vector3( ...s ) );
		rotationScale.setFromMatrix4( matrix );
		covariance.multiplyMatrices( rotationScale, rotationScale.clone().transpose() );
		const e = covariance.elements;

		writeCovariance( actual, 0, ...s, ...q );
		assert.deepEqual( actual, new Float32Array( [ e[ 0 ], e[ 1 ], e[ 2 ], e[ 4 ], e[ 5 ], e[ 8 ] ] ) );

	}

} );

test( 'splat files load as before', async () => {

	assert.equal( checksum( new SPLATLoader().parse( readModel( 'splat/millipede.splat' ) ) ), '96dff90de5d0' );
	assert.equal( checksum( new SPZLoader().parse( readModel( 'spz/lion.v3.spz' ) ) ), '21dab2fac594' );
	assert.equal( checksum( await new SPZLoader().parse( readModel( 'spz/splat_lab.v4.spz' ) ) ), '53d8c9e88a70' );

} );

test( 'KSPLAT sections with full and partly filled buckets load as before', () => {

	const expected = [[ '7545201e39e1', 'b7a235323162' ], [ '0142b4e5c2a7', '63b8308ba6ef' ], [ '9ad34e2886e9', '3ae91c438d5f' ]];

	expected.forEach( ( checksums, level ) => [ 1, 3 ].forEach( ( degree, i ) => {

		assert.equal( checksum( new KSPLATLoader().parse( createKSPLAT( level, 100, degree, [ 7, 0, 13 ] ) ) ), checksums[ i ], `level ${ level }, degree ${ degree }` );

	} ) );

	assert.throws( () => new KSPLATLoader().parse( createKSPLAT( 1, 100, 1, [ 7, 13 ], [ 7, 12 ] ) ), /Invalid KSPLAT bucket data/ );

} );

test( 'splat PLY files longer than one block of rows load as before', () => {

	const checksums = [ '1c963dc70610', '5609d2acc11f', 'f113aa372f0b', '1a036686d34e' ];

	checksums.forEach( ( expected, degree ) => assert.equal( checksum( new GaussianSplatPLYLoader().parse( createPLY( 1500, degree ) ) ), expected, `degree ${ degree }` ) );

} );
