import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import { computeSolidVoxels } from '../../examples/jsm/lighting/vxgi/VXGISceneCollector.js';
import { setRustyWasmEnabled, wasmIsSolid } from '../../examples/jsm/wasm/RustyWasmCore.js';

const GRID = { boundsMin: new THREE.Vector3( - 3, - 3, - 3 ), voxelSize: 6 / 40, gridSize: new THREE.Vector3( 40, 44, 48 ) };

function fill( ...objects ) {

	const scene = new THREE.Scene();
	scene.add( ...objects );
	scene.updateMatrixWorld( true );

	const run = () => {

		const target = new Uint8Array( 40 * 44 * 48 );
		computeSolidVoxels( scene, { ...GRID, layers: new THREE.Layers(), exclude: new Set() }, target );
		return target;

	};

	const actual = run();

	setRustyWasmEnabled( false );

	try {

		assert.deepEqual( actual, run() );

	} finally {

		setRustyWasmEnabled( true );

	}

	return actual.reduce( ( sum, bits ) => sum + bits.toString( 2 ).replaceAll( '0', '' ).length, 0 );

}

function mesh( geometry, x = 0, material = new THREE.MeshStandardMaterial() ) {

	const object = new THREE.Mesh( geometry, material );
	object.position.set( x, 0.3 * x, 0.1 );
	object.rotation.set( x, 0.4, 0 );
	return object;

}

test( 'the solid voxel kernels fill closed meshes like the JavaScript version', () => {

	const instances = new THREE.InstancedMesh( new THREE.IcosahedronGeometry( 0.4, 1 ), new THREE.MeshStandardMaterial(), 3 );
	for ( let i = 0; i < 3; i ++ ) instances.setMatrixAt( i, new THREE.Matrix4().makeTranslation( i - 1, 2, i * 0.3 ) );

	assert.ok( fill( mesh( new THREE.TorusKnotGeometry( 1, 0.3, 80, 12 ) ), mesh( new THREE.SphereGeometry( 0.8, 24, 12 ).toNonIndexed(), 2 ), instances ) > 1000 );

	// one box, partly outside the grid
	assert.ok( fill( mesh( new THREE.BoxGeometry( 1, 2, 3 ), 2.6 ) ) > 1000 );

	// from - 1 to 1, the box holds the centers of the sub-voxels 27 to 52 on each axis
	assert.equal( fill( new THREE.Mesh( new THREE.BoxGeometry( 2, 2, 2 ), new THREE.MeshStandardMaterial() ) ), 26 ** 3 );

} );

test( 'open, inverted and unreadable meshes stay empty', () => {

	const open = new THREE.SphereGeometry( 1, 12, 8 );
	open.setIndex( Array.from( open.index.array ).slice( 0, - 3 ) );

	const inverted = new THREE.BoxGeometry( 1, 1, 1 );
	inverted.setIndex( Array.from( inverted.index.array ).reverse() );

	assert.equal( wasmIsSolid( open.attributes.position.array, open.index.array ), false );
	assert.equal( wasmIsSolid( inverted.attributes.position.array, inverted.index.array ), false );
	assert.equal( wasmIsSolid( new Float32Array( [ 0, 0, NaN ] ), null ), null );
	assert.equal( wasmIsSolid( new Float32Array( 9 ), new Uint16Array( [ 0, 1, 7 ] ) ), null );
	assert.equal( fill( mesh( open ), mesh( inverted, 1 ), mesh( new THREE.BoxGeometry(), 2, new THREE.MeshStandardMaterial( { transparent: true } ) ) ), 0 );

} );

test( 'interleaved positions are filled by the JavaScript version', () => {

	const plain = new THREE.BoxGeometry( 2, 2, 2 );
	const interleaved = plain.clone();
	const buffer = new THREE.InterleavedBuffer( plain.attributes.position.array.slice(), 3 );
	interleaved.setAttribute( 'position', new THREE.InterleavedBufferAttribute( buffer, 3, 0 ) );

	assert.equal( fill( mesh( interleaved ) ), fill( mesh( plain ) ) );

} );
