import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { ForestGenerator } from '../../examples/jsm/generators/ForestGenerator.js';
import { TerrainGenerator } from '../../examples/jsm/generators/TerrainGenerator.js';
import { setRustyWasmEnabled, wasmMountainField, wasmPlantTrees, wasmSlideDown } from '../../examples/jsm/wasm/RustyWasmCore.js';

/** Runs a function with the kernels and without them. */
function both( run ) {

	setRustyWasmEnabled( true );
	const kernel = run();
	setRustyWasmEnabled( false );
	const js = run();
	setRustyWasmEnabled( true );
	return [ kernel, js ];

}

describe( 'Kernels of the mountain and forest generators', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	it( 'makes the same mountains as the JavaScript', () => {

		for ( const parameters of [
			{ seed: 1, segments: 64 }, { seed: 0, segments: 33, octaves: 8, warp: 1.5, lacunarity: 2.3, gain: 0.4 }, { seed: - 5, segments: 1, octaves: 1 },
			{ seed: 3, segments: 50, frequency: 0.25, talus: 0.1, talusPasses: 40 }, { seed: 8, segments: 40, talusPasses: 0, size: 9000 }, { seed: 2, segments: 20, octaves: 2.5, talusPasses: 1.5 }
		] ) {

			const [ kernel, js ] = both( () => {

				const terrain = new TerrainGenerator( parameters );
				terrain.build();
				return { heights: terrain.heights, normals: terrain.geometry.attributes.normal.array, range: [ terrain.minY, terrain.maxY ] };

			} );
			assert.deepEqual( kernel, js, JSON.stringify( parameters ) );

		}

	} );

	it( 'plants the same trees as the JavaScript', () => {

		const terrain = new TerrainGenerator( { seed: 4, segments: 96 } ), field = new TerrainGenerator( { segments: 1, talusPasses: 0 } );
		terrain.build();
		field.build();

		for ( const [ ground, parameters, some ] of [
			[ terrain, { count: 3000 }, true ], [ terrain, { count: 2000, seed: 0, minSlope: 0.8, altitudeMin: 0, altitudeMax: 1, densityFrequency: 0.3 }, true ],
			[ terrain, { count: 100, seed: - 3, minSlope: 0 }, true ], [ terrain, { count: 50, altitudeMin: 2, altitudeMax: 3 }, false ], [ field, { count: 40 }, true ]
		] ) {

			const [ kernel, js ] = both( () => {

				const forest = new ForestGenerator( parameters );
				forest.build( ground );
				const { cull, region } = forest.mesh.geometry.attributes;
				return { count: forest.mesh.count, matrices: forest.mesh.instanceMatrix.array, cull: cull.array, region: region.array };

			} );
			assert.equal( js.count > 0, some );
			assert.deepEqual( kernel, js, JSON.stringify( parameters ) );

		}

	} );

	it( 'asks a terrain of another kind for its heights', () => {

		const terrain = { parameters: { size: 50 }, minY: 0, maxY: 10, sampleHeight: () => 3, sampleSlope: () => 1 };
		const forest = new ForestGenerator( { count: 200 } );
		forest.build( terrain );
		assert.ok( forest.mesh.count > 0 );
		assert.ok( Math.abs( forest.mesh.geometry.attributes.cull.array[ 1 ] - 2.6 ) < 1e-6 );

	} );

	it( 'leaves input that the kernels cannot take to the JavaScript', () => {

		assert.equal( wasmMountainField( Float64Array.of( - 1, 1 ), 0, [ 0, 0, 0, 1, 2, 0.5, 0, 0 ] ), null );
		assert.equal( wasmMountainField( Float64Array.of( - 1e9, 1e9 ), 5, [ 0, 0, 0, 1, 2, 0.5, 0, 0 ] ), null );
		assert.equal( wasmMountainField( Float64Array.of( NaN, 1 ), 5, [ 0, 0, 0, 1, 2, 0.5, 0, 0 ] ), null );
		assert.equal( wasmSlideDown( new Float32Array( 10 ), 3, 1, 1 ), false );
		assert.equal( wasmPlantTrees( new Float32Array( 9 ), 2, 0, 1, new Array( 10 ).fill( 1 ) ), null );
		assert.equal( wasmPlantTrees( new Float32Array( 8 ), 2, 5, 1, new Array( 10 ).fill( 1 ) ), null );

	} );

} );
