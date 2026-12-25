import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';

import { BoxGeometry, BufferAttribute, BufferGeometry, Color, Mesh, MeshStandardMaterial, PlaneGeometry, PointLight, Scene, TorusGeometry, TorusKnotGeometry } from 'three';
import { IrradianceProbeVolume } from '../../examples/jsm/cine/IrradianceProbeVolume.js';
import { bakeHighToLowNormalMap, bakeMeshMaps } from '../../examples/jsm/scene/MeshTextureBaker.js';

const hash = ( bytes ) => createHash( 'sha1' ).update( bytes ).digest( 'hex' ).slice( 0, 12 );

function bumpyTorus( segments, tubularSegments ) {

	const geometry = new TorusGeometry( 1, 0.4, segments, tubularSegments );
	const { position, normal } = geometry.attributes;

	for ( let i = 0; i < position.count; i ++ ) {

		const k = 0.02 * Math.sin( position.getX( i ) * 11 ) * Math.sin( position.getY( i ) * 13 );
		position.setXYZ( i, position.getX( i ) + normal.getX( i ) * k, position.getY( i ) + normal.getY( i ) * k, position.getZ( i ) + normal.getZ( i ) * k );

	}

	geometry.computeVertexNormals();
	return geometry;

}

describe( 'Ray kernel (Schrimp)', () => {

	it( 'bakes the same bytes as the kernel it replaced', () => {

		const { buffers, coveredTexels, backend } = bakeMeshMaps( new TorusKnotGeometry( 1, 0.3, 100, 16 ), { size: 48 } );

		assert.equal( backend, 'wasm' );
		assert.equal( coveredTexels, 48 * 48 );
		assert.deepEqual( [ buffers.aoRGBA, buffers.bentRGBA, buffers.thickRGBA ].map( hash ), [ '95c42001d6b0', 'e901ee1f72c5', '10b1bef53269' ] );

		const normals = bakeHighToLowNormalMap( new TorusGeometry( 1, 0.4, 12, 24 ), bumpyTorus( 40, 90 ), { size: 48 } );

		assert.equal( hash( normals.normalRGBA ), '1a543a8e06a7' );

	} );

	it( 'agrees with the JavaScript version', () => {

		const geometry = bumpyTorus( 16, 40 ), options = { size: 32, samples: 12, maxDistance: 2 };
		const a = bakeMeshMaps( geometry, options ), b = bakeMeshMaps( geometry, { ...options, useWasm: false } );

		assert.equal( b.backend, 'js' );
		assert.equal( a.coveredTexels, b.coveredTexels );

		for ( const name of [ 'aoRGBA', 'bentRGBA', 'thickRGBA' ] ) {

			const far = a.buffers[ name ].filter( ( v, i ) => Math.abs( v - b.buffers[ name ][ i ] ) > 2 ).length;
			assert.ok( far < a.buffers[ name ].length / 100, `${ name }: ${ far } bytes differ` );

		}

	} );

	it( 'bakes meshes with missing vertices, copies of a triangle and numbers that are not finite', () => {

		const bake = ( position, uv, index ) => {

			const geometry = new BufferGeometry();
			geometry.setAttribute( 'position', new BufferAttribute( new Float32Array( position ), 3 ) );
			geometry.setAttribute( 'normal', new BufferAttribute( new Float32Array( position.map( ( _, i ) => i % 3 === 2 ? 1 : 0 ) ), 3 ) );
			geometry.setAttribute( 'uv', new BufferAttribute( new Float32Array( uv ), 2 ) );
			geometry.setIndex( index );
			return bakeMeshMaps( geometry, { size: 16, dilation: 0 } );

		};

		const square = [ 0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0 ], uv = [ 0, 0, 1, 0, 1, 1, 0, 1 ];
		const roof = [ ...square, ...square.map( ( v, i ) => i % 3 === 2 ? 0.1 : v ) ], both = [ ...uv, ...uv.map( () => 0 ) ];

		assert.equal( bake( square, uv, [ 0, 1, 9 ] ).coveredTexels, 0 );
		assert.equal( bake( square, uv, [ 0, 1, 2, 0, 2, 9 ] ).coveredTexels, 136 );
		assert.ok( bake( square, uv, [ 0, 1, 2, 0, 2, 3 ] ).buffers.aoRGBA.every( ( v ) => v === 255 ) );
		assert.equal( bake( square.with( 0, NaN ), uv, [ 0, 1, 2, 0, 2, 3 ] ).coveredTexels, 256 );

		// 300 roofs at the same place, close above the middle of the square
		const index = [ 0, 1, 2, 0, 2, 3, ...Array.from( { length: 300 }, () => [ 4, 5, 6, 4, 6, 7 ] ).flat() ];
		assert.ok( bake( roof, both, index ).buffers.aoRGBA[ 4 * ( 8 * 16 + 8 ) ] < 20 );

	} );

	it( 'bakes light probes with the first of several surfaces at the same place', () => {

		const bake = ( ...colors ) => {

			const scene = new Scene(), light = new PointLight( 0xffffff, 30 );
			light.position.set( 0.3, 1.5, 0.2 );
			scene.add( light );

			for ( const color of colors ) {

				const floor = new Mesh( new PlaneGeometry( 4, 4, 3, 3 ).rotateX( - Math.PI / 2 ), new MeshStandardMaterial( { color } ) );
				floor.position.y = - 1;
				scene.add( floor );

			}

			scene.add( new Mesh( new BoxGeometry( 0.5, 0.5, 0.5 ), new MeshStandardMaterial( { color: new Color( 0.5, 0.5, 0.5 ) } ) ) );
			scene.updateMatrixWorld( true );

			const volume = new IrradianceProbeVolume( { resolution: [ 4, 4, 4 ] } );
			assert.equal( volume.bakeFromScene( scene, { autoFitBounds: true, raysPerProbe: 64 } ).backend, 'wasm' );
			return volume.shData;

		};

		const red = bake( 0xff0000 ), green = bake( 0x00ff00 );

		assert.notDeepEqual( red, green );
		assert.deepEqual( bake( 0xff0000, 0x00ff00 ), red );
		assert.deepEqual( bake( 0x00ff00, 0xff0000 ), green );
		assert.deepEqual( bake( 0xff0000, ...new Array( 40 ).fill( 0x00ff00 ) ), red );

	} );

	it( 'bakes light probes with every triangle of a large scene', () => {

		const scene = new Scene();
		scene.add( new Mesh( new PlaneGeometry( 4, 4, 240, 240 ).rotateX( - Math.PI / 2 ), new MeshStandardMaterial( { color: 0xffffff } ) ) );

		const volume = new IrradianceProbeVolume( { resolution: [ 2, 2, 2 ] } );
		assert.equal( volume.bakeFromScene( scene, { raysPerProbe: 8, bounces: 1 } ).triangleCount, 115200 );

	} );

} );
