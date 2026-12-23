import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
	BoxGeometry, BufferAttribute, BufferGeometry, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, PlaneGeometry,
	Raycaster, SphereGeometry, TorusKnotGeometry, Vector3
} from 'three';
import { TreeRaycaster } from '../../examples/jsm/utils/TreeRaycaster.js';
import { Mulberry32 } from '../../examples/jsm/scene/ProceduralScatter.js';

const materials = [ 0, 1, 2, 0, 1, 2 ].map( ( side ) => new MeshBasicMaterial( { side } ) );

// Casts the same rays with both and compares all they return.
function compare( root, seed, tree = new TreeRaycaster(), count = 150 ) {

	const random = Mulberry32( seed ), three = new Raycaster();
	const near = ( size ) => new Vector3( random() - 0.5, random() - 0.5, random() - 0.5 ).multiplyScalar( size );
	let hits = 0;

	root.updateMatrixWorld( true );

	for ( let i = 0; i < count; i ++ ) {

		const origin = i % 5 === 0 ? near( 3 ).round() : near( 4 );
		const direction = i % 2 === 0 ? new Vector3( 0, - 1, 0 ) : near( 1 ).normalize();
		if ( i % 3 === 0 ) origin.addScaledVector( direction, - 1000 );

		three.set( origin, direction );
		tree.set( origin, direction );
		three.far = tree.far = i % 7 === 0 ? 1001 : Infinity;

		const expected = three.intersectObject( root ), found = tree.intersectObject( root );
		assert.deepEqual( found, expected );
		hits += found.length;

	}

	assert.ok( hits > count / 5, `only ${ hits } hits` );

}

describe( 'TreeRaycaster', () => {

	it( 'gives the hits of three.js', () => {

		const root = new Group();
		root.position.set( 0.1, 0.2, 0.3 );
		root.rotation.set( 0, 0.4, 0 );

		const knot = new Mesh( new TorusKnotGeometry( 1, 0.3, 80, 12 ), materials[ 0 ] );
		knot.scale.set( 1, - 1.5, 0.5 );
		const box = new Mesh( new BoxGeometry( 2, 2, 2, 8, 8, 8 ), materials );
		const ground = new Mesh( new PlaneGeometry( 4, 4, 30, 30 ).rotateX( - Math.PI / 2 ), materials[ 2 ] );
		const small = new Mesh( new SphereGeometry( 0.4, 5, 4 ).toNonIndexed(), materials[ 1 ] );
		const many = new InstancedMesh( new SphereGeometry( 0.3, 24, 16 ), materials[ 0 ], 2 );
		many.setMatrixAt( 0, new Matrix4() );
		many.setMatrixAt( 1, new Matrix4().makeTranslation( 1, 0, 0 ) );

		root.add( knot, ground, many );
		knot.add( box );
		box.add( small );
		compare( root, 1 );

		root.traverse( ( { geometry } ) => geometry && assert.deepEqual( geometry.drawRange, { start: 0, count: Infinity } ) );

	} );

	it( 'keeps to the draw range and to groups', () => {

		const geometry = new TorusKnotGeometry( 1, 0.3, 80, 12 );
		geometry.setDrawRange( 300, 2000 );
		compare( new Mesh( geometry, materials[ 2 ] ), 2 );

		const random = Mulberry32( 3 ), loose = new BufferGeometry();
		loose.setAttribute( 'position', new BufferAttribute( Float32Array.from( { length: 1503 }, () => 2 * random() - 1 ), 3 ) );
		loose.setDrawRange( 31, 460 ); // starts inside a triangle
		compare( new Mesh( loose, materials[ 2 ] ), 3 );

		geometry.setDrawRange( 0, Infinity );
		geometry.addGroup( 0, 1500, 2 );
		geometry.addGroup( 2400, 2401, 0 );
		compare( new Mesh( geometry, materials ), 4 );

		geometry.addGroup( 900, 900, 2 );
		compare( new Mesh( geometry, materials ), 5 );

	} );

	it( 'follows a geometry that changes', () => {

		const mesh = new Mesh( new PlaneGeometry( 4, 4, 30, 30 ).rotateX( - Math.PI / 2 ), materials[ 2 ] );
		const { position } = mesh.geometry.attributes, tree = new TreeRaycaster();
		const bend = ( size ) => {

			for ( let i = 0; i < position.count; i ++ ) position.setY( i, size * Math.sin( position.getX( i ) * 2 ) );

		};

		compare( mesh, 6, tree );

		bend( 0.5 );
		position.needsUpdate = true;
		compare( mesh, 7, tree );

		bend( 1 );
		mesh.geometry.computeVertexNormals();
		compare( mesh, 8, tree );

		mesh.geometry.setIndex( Array.from( mesh.geometry.index.array ).slice( 900 ) );
		compare( mesh, 9, tree );

	} );

	it( 'does not lose triangles that cannot be placed', () => {

		const mesh = new Mesh( new SphereGeometry( 1, 32, 24 ), materials[ 2 ] );
		mesh.geometry.computeBoundingSphere();
		mesh.geometry.attributes.position.setX( 200, NaN );
		compare( mesh, 10 );

	} );

} );
