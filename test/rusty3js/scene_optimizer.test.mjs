import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import * as THREE from 'three';
import { SceneOptimizer } from '../../examples/jsm/utils/SceneOptimizer.js';
import { buildProceduralCity } from '../../examples/jsm/scene/ProceduralCityGenerator.js';

const standard = ( options ) => new THREE.MeshStandardMaterial( options );
const box = ( material = standard(), geometry = new THREE.BoxGeometry() ) => new THREE.Mesh( geometry, material );

function optimize( ...objects ) {

	const scene = new THREE.Scene();
	scene.add( ...objects );
	new SceneOptimizer( scene ).toBatchedMesh();
	return scene;

}

function all( scene, flag ) {

	const found = [];
	scene.traverse( ( object ) => object[ flag ] && found.push( object ) );
	return found;

}

describe( 'SceneOptimizer', () => {

	it( 'keeps place, colour and shadows of the meshes in a batch', () => {

		const a = box( standard( { color: 0xff0000 } ) ), b = box( standard( { color: 0x0000ff } ) );
		const group = new THREE.Group();
		group.position.y = 5;
		group.add( b );
		a.position.x = 3;
		for ( const mesh of [ a, b ] ) mesh.castShadow = mesh.receiveShadow = true;

		const scene = optimize( a, group );
		const [ batch ] = all( scene, 'isBatchedMesh' );

		assert.equal( scene.children.length, 1 );
		assert.equal( batch.instanceCount, 2 );
		assert.equal( batch._geometryCount, 1 );
		assert.ok( batch.castShadow && batch.receiveShadow );
		assert.deepEqual( batch.getMatrixAt( 0, new THREE.Matrix4() ).elements.slice( 12, 15 ), [ 3, 0, 0 ] );
		assert.deepEqual( batch.getMatrixAt( 1, new THREE.Matrix4() ).elements.slice( 12, 15 ), [ 0, 5, 0 ] );
		assert.equal( batch.getColorAt( 1, new THREE.Color() ).getHex(), 0x0000ff );

	} );

	it( 'batches geometries with and without an index, and with other UVs', () => {

		const flat = () => new THREE.BoxGeometry().toNonIndexed();
		const other = new THREE.BoxGeometry();
		other.attributes.uv.array.fill( 0.5 );

		const batches = all( optimize( box(), box( standard(), flat() ), box( standard(), other ), box( standard(), flat() ) ), 'isBatchedMesh' );

		assert.deepEqual( batches.map( ( batch ) => batch._geometryCount ), [ 2, 1 ] );

	} );

	it( 'leaves alone what a batch can not show', () => {

		const hidden = box(), mirrored = box(), level = new THREE.LOD(), bone = new THREE.Bone(), watched = box();
		hidden.visible = false;
		mirrored.scale.x = - 1;
		level.addLevel( box(), 0 );
		bone.add( box() );
		watched.onBeforeRender = () => {};

		const objects = [
			box(), hidden, mirrored, level, bone, watched,
			box( [ standard() ] ),
			new THREE.InstancedMesh( new THREE.BoxGeometry(), standard(), 9 ),
			new THREE.SkinnedMesh( new THREE.BoxGeometry(), standard() ),
			box( new THREE.ShaderMaterial() )
		];

		assert.deepEqual( optimize( ...objects ).children, objects );

	} );

	it( 'tells materials apart by all their properties', () => {

		const bright = { emissive: 0xffffff, emissiveIntensity: 9 };
		const changed = standard();
		changed.onBeforeCompile = () => {};

		const scene = optimize( box(), box( standard( bright ) ), box( changed ), box( changed ), box( standard( { envMapIntensity: 0.1 } ) ) );
		const batches = all( scene, 'isBatchedMesh' );

		assert.equal( scene.children.length, 4 );
		assert.equal( batches.length, 1 );
		assert.equal( batches[ 0 ].material, changed );
		assert.equal( all( optimize( box( new THREE.MeshNormalMaterial() ), box( new THREE.MeshNormalMaterial() ) ), 'isBatchedMesh' ).length, 1 );

	} );

	it( 'keeps what hangs below a batched mesh, and empty objects of the user', () => {

		const parent = box(), lamp = new THREE.PointLight(), target = new THREE.Object3D();
		const balls = [ 0, 1 ].map( () => box( standard( { roughness: 0.1 } ), new THREE.SphereGeometry() ) );
		parent.position.x = 4;
		parent.add( lamp, ...balls );

		const scene = optimize( parent, box(), target );
		scene.updateMatrixWorld();

		assert.equal( target.parent, scene );
		assert.equal( all( scene, 'isBatchedMesh' ).length, 2 );
		assert.equal( new THREE.Vector3().setFromMatrixPosition( lamp.matrixWorld ).x, 4 );

	} );

	it( 'does not turn a batch inside out below a mirrored group', () => {

		const mirror = new THREE.Group();
		mirror.scale.z = - 1;
		for ( const x of [ 0, 2 ] ) {

			const mesh = box();
			mesh.position.set( x, 0, 1 );
			mesh.scale.z = - 1;
			mirror.add( mesh );

		}

		const scene = optimize( mirror );
		const [ batch ] = all( scene, 'isBatchedMesh' );
		scene.updateMatrixWorld();

		assert.ok( batch.matrixWorld.determinant() > 0 );
		assert.deepEqual( batch.getMatrixAt( 1, new THREE.Matrix4() ).elements.slice( 12, 15 ), [ 2, 0, - 1 ] );

	} );

	it( 'reduces the draw calls of a city without losing a triangle', () => {

		const triangles = ( scene ) => {

			let sum = 0;
			scene.traverse( ( { isMesh, isBatchedMesh, isInstancedMesh, geometry, count, _instanceInfo, _geometryInfo } ) => {

				if ( isBatchedMesh ) for ( const { geometryIndex } of _instanceInfo ) sum += _geometryInfo[ geometryIndex ].count / 3;
				else if ( isMesh ) sum += ( geometry.index || geometry.attributes.position ).count / 3 * ( isInstancedMesh ? count : 1 );

			} );
			return sum;

		};

		const city = buildProceduralCity( { blocksX: 2, blocksZ: 2, seed: 3 } );
		const scene = new THREE.Scene();
		scene.add( city.isObject3D ? city : city.group );

		const meshes = all( scene, 'isMesh' ).length, before = triangles( scene );
		new SceneOptimizer( scene ).toBatchedMesh();

		assert.equal( triangles( scene ), before );
		assert.ok( all( scene, 'isMesh' ).length < meshes / 5, `${ meshes } meshes became ${ all( scene, 'isMesh' ).length }` );

	} );

} );
