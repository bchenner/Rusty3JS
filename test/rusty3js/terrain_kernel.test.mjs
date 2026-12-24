import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { BufferAttribute, BufferGeometry } from 'three';

import { poissonDiskSample, valueNoise2D } from '../../examples/jsm/scene/ProceduralScatter.js';
import { TERRAIN_PRESETS, buildTerrain } from '../../examples/jsm/scene/TerrainGenerator.js';
import { setRustyWasmEnabled, wasmGenerateTerrainHeightfield, wasmPoissonDiskSample2D } from '../../examples/jsm/wasm/RustyWasmCore.js';

/** Runs a function with the kernels and without them. */
function both( run ) {

	setRustyWasmEnabled( true );
	const kernel = run();
	setRustyWasmEnabled( false );
	const js = run();
	setRustyWasmEnabled( true );
	return [ kernel, js ];

}

/** The settings of a flat piece of land, and changes to them. */
function createParams( changes ) {

	return {
		width: 10, depth: 8, segmentsX: 9, segmentsZ: 7, heightScale: 3, frequency: 0.3, octaves: 4, lacunarity: 2, gain: 0.5, ridgeWeight: 0, terraceSteps: 0, terraceSharpness: 0,
		plinthFlatness: 0, plinthRadius: 0, islandFalloff: 0, seaLevel: 0, rockSlopeStart: 0.3, rockSlopeEnd: 0.6, snowAltStart: 0.8, snowAltEnd: 1, baseSeed: 1, ridgeSeed: 2, detailSeed: 3,
		vertexColors: true, palette: new Float32Array( 18 ).fill( 0.5 ), ...changes
	};

}

describe( 'Terrain and scatter kernels', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	it( 'makes the same terrain as the JavaScript version', () => {

		for ( const preset of Object.keys( TERRAIN_PRESETS ) ) {

			for ( const [ segmentsX, segmentsZ, octaves ] of [[ 48, 31, 5 ], [ 33, 20, 7 ], [ 1, 1, 1 ], [ 2, 1, 3 ], [ 1, 6, 2 ]] ) {

				const [ kernel, js ] = both( () => buildTerrain( { preset, segmentsX, segmentsZ, octaves, seed: segmentsX + 5, width: 70 } ) );
				assert.deepEqual( kernel.geometry.attributes, js.geometry.attributes );
				assert.deepEqual( kernel.heightField, js.heightField );
				assert.deepEqual( kernel.geometry.boundingSphere, js.geometry.boundingSphere );

			}

		}

	} );

	it( 'has the noise, normals and bounds that three.js computes', () => {

		const terrain = buildTerrain( { preset: 'ALPINE_RIDGE', segmentsX: 40, segmentsZ: 25, seed: 4 } ), { geometry } = terrain;
		const own = new BufferGeometry().setIndex( geometry.index ).setAttribute( 'position', geometry.attributes.position );
		own.computeVertexNormals();
		own.computeBoundingBox();
		own.computeBoundingSphere();
		geometry.attributes.normal.array.forEach( ( v, i ) => assert.ok( Math.abs( v - own.attributes.normal.array[ i ] ) < 1e-6 ) );
		assert.deepEqual( geometry.boundingBox, own.boundingBox );
		assert.deepEqual( geometry.boundingSphere, own.boundingSphere );

		const params = createParams( { octaves: 1, frequency: 0.7 } ), { heights, positions, slopes, normals } = wasmGenerateTerrainHeightfield( params );

		for ( let i = 0; i < heights.length; i ++ ) {

			const x = ( i % 10 / 9 - 0.5 ) * 10, z = ( Math.floor( i / 10 ) / 7 - 0.5 ) * 8;
			assert.equal( heights[ i ], Math.fround( valueNoise2D( x * 0.7, z * 0.7, 1 ) * 3 ) );
			assert.equal( positions[ i * 3 ], Math.fround( x ) );
			assert.ok( Math.abs( slopes[ i ] - Math.acos( normals[ i * 3 + 1 ] ) * 2 / Math.PI ) < 1e-6 );

		}

	} );

	it( 'keeps the shape of the last version', () => {

		const { heights, colors } = wasmGenerateTerrainHeightfield( createParams( { ridgeWeight: 0.4, terraceSteps: 4, terraceSharpness: 0.5, plinthFlatness: 0.6, plinthRadius: 0.3, islandFalloff: 0.8, palette: Float32Array.from( { length: 18 }, ( _, i ) => i / 18 ) } ) );
		assert.deepEqual( [ 0, 15, 44, 45, 79 ].map( ( i ) => heights[ i ].toFixed( 6 ) ), [ '-0.181706', '-0.049743', '0.782153', '0.824234', '-0.167425' ] );
		assert.deepEqual( [ 0, 46, 133, 239 ].map( ( i ) => colors[ i ].toFixed( 5 ) ), [ '0.09510', '0.19563', '0.58082', '0.20650' ] );

	} );

	it( 'leaves wrong terrain settings to JavaScript', () => {

		assert.equal( wasmGenerateTerrainHeightfield( createParams( { segmentsX: 0 } ) ), null );
		assert.equal( wasmGenerateTerrainHeightfield( createParams( { octaves: 0 } ) ), null );
		assert.equal( wasmGenerateTerrainHeightfield( createParams( { palette: new Float32Array( 6 ) } ) ), null );
		assert.equal( wasmGenerateTerrainHeightfield( createParams( { vertexColors: false } ) ).colors, null );

	} );

	it( 'scatters the same points as the JavaScript version', () => {

		for ( let i = 0; i < 40; i ++ ) {

			const bounds = { minX: - i, maxX: 3 + i % 7 * 6, minZ: i * 3, maxZ: i * 3 + 1 + i % 5 * 9 };
			const [ kernel, js ] = both( () => poissonDiskSample( { bounds, minDistance: 0.4 + i % 3, k: 1 + i, seed: i * 7919, maxPoints: i % 4 === 0 ? 50 : Infinity } ) );
			assert.ok( kernel.length > 0 );
			assert.deepEqual( kernel, js );

		}

	} );

	it( 'keeps the distance and leaves no room for more points', () => {

		const points = poissonDiskSample( { bounds: { minX: 0, maxX: 30, minZ: - 9, maxZ: 11 }, minDistance: 1, seed: 5 } );
		const nearest = ( x, y, self ) => points.reduce( ( least, p ) => p === self ? least : Math.min( least, Math.hypot( p.x - x, p.y - y ) ), Infinity );
		for ( const p of points ) assert.ok( p.x >= 0 && p.x <= 30 && p.y >= - 9 && p.y <= 11 && nearest( p.x, p.y, p ) >= 1 );

		let open = 0;
		for ( let x = 0; x <= 30; x += 0.5 ) for ( let y = - 9; y <= 11; y += 0.5 ) if ( nearest( x, y ) > 1.2 ) open ++;
		assert.ok( open < 10, `${ open } places are still open` );

	} );

	it( 'leaves wrong scatter settings to JavaScript', () => {

		assert.equal( wasmPoissonDiskSample2D( 0, 1, 0, 1, 0, 10, 30, 1 ), null );
		assert.equal( wasmPoissonDiskSample2D( 0, 0, 0, 1, 1, 10, 30, 1 ), null );
		assert.equal( wasmPoissonDiskSample2D( 0, 1, 0, 1, 1, 0, 30, 1 ), null );
		assert.equal( wasmPoissonDiskSample2D( 0, 1e6, 0, 1e6, 0.5, 10, 30, 1 ), null );
		assert.equal( wasmPoissonDiskSample2D( 0, NaN, 0, 1, 1, 10, 30, 1 ), null );
		assert.equal( wasmPoissonDiskSample2D( 0, 1, 0, 1, 5, 10, 30, 1 ).length, 2 );
		assert.equal( new BufferAttribute( wasmPoissonDiskSample2D( 0, 9, 0, 9, 1, 7, 30, 1 ), 2 ).count, 7 );

	} );

} );
