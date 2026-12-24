import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, describe, it } from 'node:test';

import { FRACTURE_PATTERNS, fractureBoxVoronoi } from '../../examples/jsm/fx/VoronoiFracture.js';
import { setRustyWasmEnabled, wasmFractureVoronoiBox } from '../../examples/jsm/wasm/RustyWasmCore.js';

/** One text for all numbers of the pieces. */
function digest( broken ) {

	const hash = createHash( 'sha256' );

	for ( const { geometry, centroid, volume, index } of broken.shards ) {

		for ( const name of [ 'position', 'normal', 'uv' ] ) hash.update( new Uint8Array( geometry.attributes[ name ].array.buffer ) );
		hash.update( JSON.stringify( [ centroid, volume, index ] ) );

	}

	return hash.digest( 'hex' ).slice( 0, 16 );

}

/** Breaks a box with the kernel and without it. */
function both( options ) {

	setRustyWasmEnabled( true );
	const kernel = fractureBoxVoronoi( options );
	setRustyWasmEnabled( false );
	const js = fractureBoxVoronoi( options );
	setRustyWasmEnabled( true );
	return [ kernel, js ];

}

describe( 'Fracture kernel', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	it( 'gives exactly the pieces of the JavaScript version', () => {

		for ( const pattern of Object.keys( FRACTURE_PATTERNS ) ) {

			for ( let seed = 1; seed <= 8; seed ++ ) {

				const size = [ 0.7 + seed % 3, 2.1, seed % 2 ? 0.2 : 1.5 ];
				const [ kernel, js ] = both( { size, shardCount: 1 + seed * 7 % 60, pattern, seed } );
				assert.equal( kernel.backend, 'wasm' );
				assert.equal( js.backend, 'js' );
				assert.equal( digest( kernel ), digest( js ), `${ pattern } ${ seed }` );

			}

		}

	} );

	it( 'fills the box without gaps', () => {

		const { shards } = fractureBoxVoronoi( { size: [ 3, 2, 0.5 ], shardCount: 300, seed: 5 } );
		assert.equal( shards.length, 300 );
		assert.ok( Math.abs( shards.reduce( ( sum, { volume } ) => sum + volume, 0 ) - 3 ) < 1e-5 );

		for ( const { geometry, volume } of shards ) {

			// The volume below each triangle adds up to that of the piece only when its surface is closed
			const p = geometry.attributes.position.array;
			let sum = 0;

			for ( let i = 0; i < p.length; i += 9 ) {

				const [ ax, ay, az, bx, by, bz, cx, cy, cz ] = p.subarray( i, i + 9 );
				sum += ( ax * ( by * cz - bz * cy ) + ay * ( bz * cx - bx * cz ) + az * ( bx * cy - by * cx ) ) / 6;

			}

			assert.ok( Math.abs( sum - volume ) < 1e-6 );

		}

	} );

	it( 'keeps every corner when a piece has very many', () => {

		// The piece in the middle has a side for each of the seeds around it
		const seeds = [ 0, 0, 0 ];

		for ( let i = 0; i < 700; i ++ ) {

			const y = 1 - ( i + 0.5 ) / 350, r = Math.sqrt( 1 - y * y ), angle = i * 2.399963229728653;
			seeds.push( r * Math.cos( angle ), y, r * Math.sin( angle ) );

		}

		const broken = wasmFractureVoronoiBox( 4, 4, 4, new Float32Array( seeds ), 701 );
		assert.ok( broken.shardCounts[ 0 ] > 3000 );
		assert.equal( broken.shardCounts.reduce( ( a, b ) => a + b ), broken.vertexCount );
		assert.equal( broken.positions.length, broken.vertexCount * 3 );
		assert.ok( Math.abs( broken.volumes.reduce( ( a, b ) => a + b ) - 64 ) < 1e-3 );

	} );

	it( 'leaves wrong input to JavaScript', () => {

		assert.equal( wasmFractureVoronoiBox( 1, 1, 1, new Float32Array( 0 ), 0 ), null );
		assert.equal( wasmFractureVoronoiBox( 1, 1, 1, new Float32Array( 5 ), 2 ), null );
		assert.equal( wasmFractureVoronoiBox( 1, 1, 1, null, 2 ), null );
		assert.equal( wasmFractureVoronoiBox( 1, 1, 1, [ 0, 0, 0 ], 1 ).vertexCount, 36 );

	} );

} );
