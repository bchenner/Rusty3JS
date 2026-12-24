import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import * as THREE from 'three';
import { Lattice3D, MeshDeformer } from '../../examples/jsm/animation/MeshDeformer.js';
import { setRustyWasmEnabled, wasmLatticeDeform } from '../../examples/jsm/wasm/RustyWasmCore.js';

const shapes = {
	sphere: () => new THREE.SphereGeometry( 1, 32, 16 ),
	'sphere without index': () => new THREE.SphereGeometry( 1, 32, 16 ).toNonIndexed(),
	knot: () => new THREE.TorusKnotGeometry( 1, 0.4, 90, 13 ),
	box: () => new THREE.BoxGeometry( 1, 2, 1, 3, 4, 5 ),
	'flat ball': () => new THREE.IcosahedronGeometry( 1, 0 )
};

const normalAt = ( { attributes: { normal } }, i ) => new THREE.Vector3().fromBufferAttribute( normal, i );
const largestDifference = ( a, b ) => a.reduce( ( most, x, i ) => Math.max( most, Math.abs( x - b[ i ] ) ), 0 );

function lattice( nx, ny, nz ) {

	const cage = new Lattice3D( nx, ny, nz );
	for ( let i = 0; i < nx * ny * nz; i ++ ) if ( i % 3 ) cage.setControlOffset( Math.floor( i / ny / nz ), Math.floor( i / nz ) % ny, i % nz, Math.sin( i ) / 3, Math.cos( i * 2 ) / 3, Math.sin( i * 3 ) / 3 );
	return cage;

}

describe( 'MeshDeformer', () => {

	it( 'leaves the normals of an undeformed mesh as they are', () => {

		for ( const [ name, make ] of Object.entries( shapes ) ) {

			const geometry = make(), normals = geometry.attributes.normal.array.slice();
			new MeshDeformer( geometry ).addModifier( { mode: 'TWIST', amount: 0 } ).evaluate( 0 );
			assert.ok( largestDifference( normals, geometry.attributes.normal.array ) < 1e-6, name );

		}

	} );

	it( 'keeps smooth surfaces smooth across seams, and edges sharp', () => {

		for ( const [ name, make ] of Object.entries( shapes ) ) {

			const geometry = make(), rest = geometry.clone(), { position } = rest.attributes;
			new MeshDeformer( geometry ).addModifier( { mode: 'TWIST', amount: 1.2 } ).addModifier( { mode: 'BEND', amount: 0.7 } ).evaluate( 0 );

			for ( let a = 0; a < position.count; a ++ ) for ( let b = 0; b < a; b ++ ) {

				if ( new THREE.Vector3().fromBufferAttribute( position, a ).distanceTo( new THREE.Vector3().fromBufferAttribute( position, b ) ) > 1e-6 ) continue;

				const before = normalAt( rest, a ).dot( normalAt( rest, b ) ), after = normalAt( geometry, a ).dot( normalAt( geometry, b ) );
				assert.ok( before > 0.9999 ? after > 0.9999 : after < 0.99, `${ name }: ${ before } became ${ after }` );

			}

		}

	} );

	it( 'computes the normals that a twisted sphere has', () => {

		const geometry = new THREE.SphereGeometry( 1, 128, 64 ), rest = geometry.clone(), twist = 0.8;
		new MeshDeformer( geometry ).addModifier( { mode: 'TWIST', amount: twist } ).evaluate( 0 );

		for ( let i = 0; i < rest.attributes.position.count; i ++ ) {

			// p' = R( k y ) p, so n' = R( k y ) ( n - y axis * k * n . ( axis x p ) )

			const p = new THREE.Vector3().fromBufferAttribute( rest.attributes.position, i );
			if ( Math.abs( p.y ) > 0.99 ) continue;

			const k = twist / 2, y = p.y;
			const n = normalAt( rest, i );
			n.y -= k * ( - n.x * p.z + n.z * p.x );
			const exact = new THREE.Vector3( n.x * Math.cos( k * y ) - n.z * Math.sin( k * y ), n.y, n.x * Math.sin( k * y ) + n.z * Math.cos( k * y ) ).normalize();

			assert.ok( exact.angleTo( normalAt( geometry, i ) ) < 0.02 );

		}

	} );

	it( 'deforms interleaved and quantized geometries', () => {

		const plain = shapes.sphere(), packed = plain.clone();
		const both = new Float32Array( plain.attributes.position.count * 6 );
		const buffer = new THREE.InterleavedBuffer( both, 6 );
		packed.setAttribute( 'position', new THREE.InterleavedBufferAttribute( buffer, 3, 0 ) );
		for ( let i = 0; i < buffer.count; i ++ ) packed.attributes.position.setXYZ( i, ...plain.attributes.position.array.subarray( i * 3, i * 3 + 3 ) );
		packed.setAttribute( 'normal', new THREE.BufferAttribute( Int16Array.from( plain.attributes.normal.array, ( x ) => Math.round( x * 32767 ) ), 3, true ) );

		for ( const geometry of [ plain, packed ] ) new MeshDeformer( geometry ).addModifier( { mode: 'STRETCH', amount: 1.5 } ).evaluate( 0 );

		assert.ok( largestDifference( plain.attributes.position.array, packed.attributes.position.array ) < 1e-6 );
		assert.ok( largestDifference( plain.attributes.normal.array, packed.attributes.normal.array ) < 1e-3 );

	} );

	it( 'gives the same with WASM and with JavaScript', () => {

		const points = new Float32Array( 21 ), offsets = new Float32Array( 24 );
		assert.equal( wasmLatticeDeform( points, offsets, [ 2, 2, 2 ], [ 0, 0, 0 ], [ 1, 1, 1 ], 1 ), true );
		assert.equal( wasmLatticeDeform( points, offsets, [ 2, 2, 3 ], [ 0, 0, 0 ], [ 1, 1, 1 ], 1 ), false );

		for ( const [ name, make ] of Object.entries( shapes ) ) for ( const counts of [[ 2, 2, 2 ], [ 4, 3, 5 ], [ 6, 2, 3 ]] ) {

			const [ a, b ] = [ true, false ].map( ( enabled ) => {

				setRustyWasmEnabled( enabled );

				try {

					const geometry = make();
					new MeshDeformer( geometry ).addModifier( { mode: 'LATTICE_FFD', amount: 0.8, lattice: lattice( ...counts ) } ).evaluate( 0 );
					return geometry.attributes;

				} finally {

					setRustyWasmEnabled( true );

				}

			} );

			assert.ok( largestDifference( a.position.array, b.position.array ) < 1e-6, name );
			assert.ok( largestDifference( a.normal.array, b.normal.array ) < 1e-4, `${ name } ${ largestDifference( a.normal.array, b.normal.array ) }` );

		}

	} );

} );
