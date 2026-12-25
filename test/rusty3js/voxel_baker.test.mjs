import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, describe, it } from 'node:test';

import {
	BoxGeometry,
	Color,
	DataTexture,
	InstancedMesh,
	Matrix4,
	Mesh,
	MeshBasicMaterial,
	MeshStandardMaterial,
	PlaneGeometry,
	Scene,
	SphereGeometry,
	TorusKnotGeometry
} from 'three/webgpu';

import { LightProbeGrid } from '../../examples/jsm/lighting/LightProbeGrid.js';
import { LightProbeGridVoxelBaker } from '../../examples/jsm/lighting/LightProbeGridVoxelBaker.js';
import { setRustyWasmEnabled, wasmFloodFillAir, wasmVoxelizeTriangles } from '../../examples/jsm/wasm/RustyWasmCore.js';

function hash( array ) {

	if ( array === null ) return null;
	return createHash( 'sha256' ).update( new Uint8Array( array.buffer, array.byteOffset, array.byteLength ) ).digest( 'hex' ).slice( 0, 16 );

}

function createScene( { emissive = true, room = false, scale = 1 } = {} ) {

	const scene = new Scene();

	const texels = new Uint8Array( 16 * 16 * 4 );
	for ( let i = 0; i < texels.length; i ++ ) texels[ i ] = ( i * 73 + ( i >> 3 ) * 31 ) & 255;
	const map = new DataTexture( texels, 16, 16 );

	const knot = new Mesh( new TorusKnotGeometry( 0.6, 0.2, 160, 24 ), new MeshStandardMaterial( { map, color: 0xffcc88, metalness: 0.3 } ) );
	knot.rotation.set( 0.3, 0.7, 0.1 );
	scene.add( knot );

	const cut = new Mesh( new SphereGeometry( 0.4, 24, 16 ), new MeshStandardMaterial( { map, alphaTest: 0.5, transparent: true, opacity: 0.9 } ) );
	cut.position.set( - 1, 0.6, 0.4 );
	scene.add( cut );

	// Reaches out of the grid on all sides
	const floor = new Mesh( new PlaneGeometry( 9, 9, 3, 3 ).rotateX( - Math.PI / 2 ), new MeshStandardMaterial( { color: 0x446688 } ) );
	floor.position.y = - 1.2;
	scene.add( floor );

	const boxes = new InstancedMesh( new BoxGeometry( 0.2, 0.3, 0.1 ).toNonIndexed(), new MeshStandardMaterial( { color: 0x33ff77 } ), 12 );
	for ( let i = 0; i < 12; i ++ ) boxes.setMatrixAt( i, new Matrix4().makeRotationY( i ).setPosition( Math.cos( i ) * 1.3, i * 0.2 - 1, Math.sin( i ) * 1.3 ) );
	scene.add( boxes );

	if ( emissive ) {

		const lamp = new Mesh( new SphereGeometry( 0.2, 16, 12 ), new MeshStandardMaterial( { color: 0x222222, emissive: 0xffaa33, emissiveIntensity: 7.3, emissiveMap: map } ) );
		lamp.position.set( 0.9, 0.9, - 0.7 );
		const sign = new Mesh( new PlaneGeometry( 0.7, 0.3 ), new MeshBasicMaterial( { color: 0x3355ff } ) );
		sign.position.set( - 0.4, 1.1, - 0.9 );
		scene.add( lamp, sign );

	}

	if ( room ) scene.add( new Mesh( new BoxGeometry( 1.9, 1.9, 1.9 ), new MeshStandardMaterial() ) );

	// One point, one line, and a triangle with a missing coordinate
	const odd = new PlaneGeometry( 1, 1 );
	odd.attributes.position.array.set( [ 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 1, 1, 1 ] );
	scene.add( new Mesh( odd, new MeshStandardMaterial( { color: 0xff0000 } ) ) );

	scene.scale.setScalar( scale );
	return scene;

}

function bake( options, size = 48, seeds = null ) {

	const grid = new LightProbeGrid( 3, 2.6, 2.8, 7, 6, 5 );
	const baker = new LightProbeGridVoxelBaker( grid, { voxelSize: 3 / size, seeds } );
	const run = {
		baker,
		result: () => [ hash( baker.voxels ), hash( baker._emissive ), hash( baker._validRGBA ), baker.stats.triangles, baker.stats.validProbes, baker._uniforms.hasEmissive.value ].join( ' ' )
	};

	if ( options.boxes ) baker.voxelizeBoxes( options.boxes ); else baker.voxelizeScene( createScene( options ) );
	return run;

}

const boxes = [
	{ x: 0, y: - 1, z: 0, w: 3, h: 0.1, d: 3, color: new Color( 0.5, 0.4, 0.3 ) },
	{ x: 0.5, y: 0, z: 0.2, w: 0.4, h: 1.4, d: 0.7, color: new Color( 0.1, 0.9, 0.3 ), emissive: new Color( 3, 0, 1 ) },
	{ x: 40, y: 0, z: 0, w: 1, h: 1, d: 1, color: new Color( 1, 1, 1 ) }
];

const cases = {
	'scene': [ {} ],
	'scene, no emissive': [ { emissive: false } ],
	'scene, coarse': [ {}, 11 ],
	'scene, seeds outside a closed room': [ { room: true }, 48, [[ 1.35, 1.2, 1.3 ]]],
	'scene, seeds inside a closed room': [ { room: true }, 48, [[ 0, 0.05, 0 ], [ - 0.8, - 0.8, 0.8 ]]],
	'scene, seeds off the grid': [ {}, 40, [[ 99, 0, - 99 ], [ - 99, 99, 0 ]]],
	'scene, large': [ { scale: 3 }, 48, [[ 0, 0, 0 ]]],
	'boxes': [ { boxes }, 48, [[ - 1, 1, 0 ]]]
};

const golden = {
	'scene': 'bad524b8c448b295 6190d2c2433db037 ad1ae4b9cea0a42a 8498 201 1',
	'scene, no emissive': 'bf76533e5c74803f  ad1ae4b9cea0a42a 8144 201 0',
	'scene, coarse': '5fbee3b00fbd8b00 e8f5dfd86937a1a1 3f19a8c5e65fcd46 8510 115 1',
	'scene, seeds outside a closed room': '1b39a520462da421 62ae345a293869c2 d85e610534e13ed6 8510 146 1',
	'scene, seeds inside a closed room': '1b39a520462da421 62ae345a293869c2 d28e49d53c1965df 8510 44 1',
	'scene, seeds off the grid': 'ab2441b30f55645c a7c824cef5ddddc8 78b88232b55d47b4 8504 190 1',
	'scene, large': 'e6a772e24e97e776  9be3a530ff58b16e 3408 116 0',
	'boxes': 'cc8a0737464efb9f 3a40c66f46975cfa 00c22b32ccf67e0b 0 202 1'
};

describe( 'LightProbeGridVoxelBaker CPU voxels', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	for ( const [ name, args ] of Object.entries( cases ) ) {

		it( name, () => {

			for ( const wasm of [ true, false ] ) {

				setRustyWasmEnabled( wasm );
				assert.equal( bake( ...args ).result(), golden[ name ], `kernels ${ wasm ? 'on' : 'off' }` );

			}

		} );

	}

	it( 'kernels refuse bad indices and hand over when disabled', () => {

		const geometries = [ { positions: new Float32Array( 9 ), index: [ 0, 1, 3 ] } ];
		const draws = [ { geometry: 0, start: 0, matrix: new Matrix4().toArray(), colors: Uint32Array.of( 0xffffffff ), emissive: null } ];
		const dims = { x: 2, y: 2, z: 2 };
		const voxelize = () => wasmVoxelizeTriangles( geometries, draws, { x: - 1, y: - 1, z: - 1 }, 1, dims, new Uint8Array( 32 ) );

		assert.equal( voxelize(), null );
		geometries[ 0 ].index = [ 0, 1, 2 ];
		assert.equal( voxelize().triangles, 1 );
		assert.deepEqual( wasmFloodFillAir( new Uint8Array( 32 ), 2, 2, 2, [ 0 ] ), new Uint8Array( 8 ).fill( 1 ) );

		setRustyWasmEnabled( false );
		assert.equal( voxelize(), null );
		assert.equal( wasmFloodFillAir( new Uint8Array( 32 ), 2, 2, 2, [ 0 ] ), null );

	} );

} );
