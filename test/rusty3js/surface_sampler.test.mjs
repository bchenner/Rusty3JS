/**
 * Rusty3JS: MeshSurfaceSampler picks the first face whose sum of areas is larger than the random number.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { MeshSurfaceSampler } from '../../examples/jsm/math/MeshSurfaceSampler.js';

test( 'MeshSurfaceSampler finds the face for any random number, also with faces that never count', () => {

	const geometry = new THREE.TorusKnotGeometry( 1, 0.3, 30, 7 ).toNonIndexed(), { position } = geometry.attributes;
	geometry.setAttribute( 'weight', new THREE.BufferAttribute( Float32Array.from( { length: position.count }, ( _, i ) => [ 0, 1, 0, 0, 5000, 1e-4 ][ Math.floor( i / 3 ) % 6 ] ), 1 ) );

	for ( const name of [ null, 'weight' ] ) {

		let numbers = [];
		const sampler = new MeshSurfaceSampler( new THREE.Mesh( geometry ) ).setWeightAttribute( name ).setRandomGenerator( () => numbers.shift() ).build();
		const { distribution } = sampler, total = distribution.at( - 1 ), point = new THREE.Vector3(), corner = new THREE.Vector3();

		for ( const x of [ 0, 1e-12, 0.9999999, 1, ...Array.from( { length: 2000 }, ( _, i ) => i / 2000 ), ...Array.from( distribution, ( v ) => v / total ) ] ) {

			// With these numbers the point is the last corner of the face
			numbers = [ x, 0, 0 ];
			sampler.sample( point );
			const face = distribution.findIndex( ( v ) => v > x * total );
			assert.ok( point.equals( corner.fromBufferAttribute( position, 3 * ( face < 0 ? distribution.length - 1 : face ) + 2 ) ), `${ name } ${ x }` );

		}

	}

} );
