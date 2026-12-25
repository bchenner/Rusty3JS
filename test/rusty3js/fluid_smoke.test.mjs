import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { FluidSmokeGrid } from '../../examples/jsm/fx/FluidSmokeGrid.js';
import { setRustyWasmEnabled } from '../../examples/jsm/wasm/RustyWasmCore.js';

// Widths with and without cells left over after groups of four, and an obstacle that touches the edge.
function simulate( preset, nx, ny, seconds ) {

	const grid = new FluidSmokeGrid( { preset, nx, ny } );
	grid.addObstacleCircle( 0.95, 0.6, 0.2 );
	grid.evaluate( seconds );

	const fields = [ grid.u, grid.v, grid.dens, grid.temp ].map( field => field.slice() );
	grid.dispose();
	return fields;

}

const sizes = [[ 'RISING_SMOKE', 45, 33 ], [ 'CAMPFIRE_TURBULENCE', 46, 50 ], [ 'INK_IN_WATER', 47, 40 ], [ 'WIND_TUNNEL_WAKE', 64, 5 ], [ 'RISING_SMOKE', 4, 4 ]];

describe( 'Smoke kernel (Schrimp)', () => {

	it( 'moves smoke as the kernel did that it replaced', () => {

		const hashes = sizes.map( size => {

			const hash = createHash( 'sha1' );
			simulate( ...size, 0.8 ).forEach( field => hash.update( field ) );
			return hash.digest( 'hex' ).slice( 0, 12 );

		} );

		assert.deepEqual( hashes, [ 'ab501caf0277', 'e5b4f7598c2d', '3e37d71480e0', 'b06e8dd8f8b9', '174d1c4f0044' ] );

	} );

	it( 'moves it the same way as the JavaScript version', () => {

		for ( const size of sizes ) {

			const fast = simulate( ...size, 0.3 );
			setRustyWasmEnabled( false );
			const slow = simulate( ...size, 0.3 );
			setRustyWasmEnabled( true );

			fast.forEach( ( field, i ) => assert.ok( field.every( ( value, j ) => Math.abs( value - slow[ i ][ j ] ) < 1e-3 ), `${ size } field ${ i }` ) );
			assert.notDeepEqual( fast, slow ); // the kernel did run

		}

	} );

} );
