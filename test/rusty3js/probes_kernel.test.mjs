import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { initRustyWasm, setRustyWasmEnabled, wasmBakeIrradianceProbesSH } from '../../examples/jsm/wasm/RustyWasmCore.js';
import { bakeIrradianceProbesJS } from '../../examples/jsm/cine/IrradianceProbeVolume.js';

/**
 * A room of 4 x 4 x 4 with a red wall on the left, a green one on the right, and a lamp below the ceiling.
 *
 * @param {Object} [changes] - What is different from the standard bake.
 * @return {Object} Parameters of the bakers.
 */
function room( changes = {} ) {

	const grey = [ 0.8, 0.8, 0.8 ];
	const walls = [
		[[ - 2, 0, 2 ], [ 2, 0, 2 ], [ 2, 0, - 2 ], [ - 2, 0, - 2 ], grey ],
		[[ - 2, 4, - 2 ], [ 2, 4, - 2 ], [ 2, 4, 2 ], [ - 2, 4, 2 ], grey ],
		[[ - 2, 0, - 2 ], [ 2, 0, - 2 ], [ 2, 4, - 2 ], [ - 2, 4, - 2 ], grey ],
		[[ - 2, 0, 2 ], [ - 2, 0, - 2 ], [ - 2, 4, - 2 ], [ - 2, 4, 2 ], [ 0.88, 0.08, 0.06 ]],
		[[ 2, 0, - 2 ], [ 2, 0, 2 ], [ 2, 4, 2 ], [ 2, 4, - 2 ], [ 0.08, 0.85, 0.1 ]]
	];

	return {
		triPositions: Float32Array.from( walls.flatMap( ( [ a, b, c, d ] ) => [ a, b, c, a, c, d ].flat() ) ),
		triColors: Float32Array.from( walls.flatMap( ( w ) => [ ...w[ 4 ], ...w[ 4 ] ] ) ),
		triEmissives: new Float32Array( 30 ), triCount: 10,
		dirLights: Float32Array.of( 0.3, 1, 0.8, 0.5, 0.4, 0.3 ), dirCount: 1,
		pointLights: Float32Array.of( 0, 3.6, 0, 35, 33, 30, 0, 1, 1, 1.5, 3, 4, 5, 6 ), pointCount: 2,
		skyTop: Float32Array.of( 0.1, 0.2, 0.4 ), skyBottom: Float32Array.of( 0.1, 0.1, 0.1 ),
		minX: - 2, minY: 0, minZ: - 2, maxX: 2, maxY: 4, maxZ: 2, nx: 4, ny: 4, nz: 4, raysPerProbe: 64, bounces: 3,
		...changes
	};

}

/**
 * @param {Float32Array} a - Numbers.
 * @param {Float32Array} b - As many numbers.
 * @param {number} share - The largest difference allowed, as a share of the largest number.
 */
function assertClose( a, b, share ) {

	assert.equal( a.length, b.length );

	let gap = 0, top = 0;
	a.forEach( ( v, i ) => {

		gap = Math.max( gap, Math.abs( v - b[ i ] ) );
		top = Math.max( top, Math.abs( v ) );

	} );

	assert.ok( top > 0 && gap <= share * top, `${ gap } of ${ top }` );

}

describe( 'light probe kernel', () => {

	before( async () => {

		await initRustyWasm();

	} );

	after( () => setRustyWasmEnabled( true ) );

	it( 'finds the exact light of a sky of one colour', () => {

		const none = { triPositions: new Float32Array(), triColors: new Float32Array(), triEmissives: new Float32Array(), triCount: 0, dirCount: 0, pointCount: 0 };
		const sky = Float32Array.of( 1, 0.5, 0.25 );
		const light = wasmBakeIrradianceProbesSH( room( { ...none, skyTop: sky, skyBottom: sky, nx: 1, ny: 1, nz: 1 } ) );

		assert.equal( light.length, 28 );
		sky.forEach( ( v, i ) => assert.ok( Math.abs( light[ i ] - v * Math.PI ) < 1e-5 ) );
		assert.ok( light.subarray( 3, 27 ).every( ( v ) => Math.abs( v ) < 0.02 ) );
		assert.equal( light[ 27 ], 1 );

	} );

	it( 'gives the same light as JavaScript, with the colours of the walls', () => {

		for ( const changes of [ { bounces: 1 }, { bounces: 2 }, {}, { nx: 1, ny: 5, nz: 2, raysPerProbe: 33, bounces: 4 } ] ) {

			assertClose( wasmBakeIrradianceProbesSH( room( changes ) ), bakeIrradianceProbesJS( room( changes ) ), 2e-5 );

		}

		// How much light arrives from the left, for each colour: the coefficients of 1 and of x
		const light = wasmBakeIrradianceProbesSH( room( { dirCount: 0, pointCount: 1 } ) );
		const from = ( x, side ) => [ 0, 1, 2 ].map( ( k ) => light[ 28 * ( x + 4 * ( 2 + 4 * 2 ) ) + k ] + side * light[ 28 * ( x + 4 * ( 2 + 4 * 2 ) ) + 9 + k ] );
		const red = from( 0, - 1 ), green = from( 3, 1 );
		assert.ok( red[ 0 ] > 1.5 * red[ 1 ], `${ red }` );
		assert.ok( green[ 1 ] > 1.5 * green[ 0 ], `${ green }` );

	} );

	it( 'gives the same light when there are too many rays to keep what they hit', () => {

		// Other rays, so not exactly the same: 0.0022 apart, and 0.17 without the second bounce
		const many = { triCount: 4, pointCount: 0, nx: 2, ny: 2, nz: 2, raysPerProbe: 400000, bounces: 2 }, light = wasmBakeIrradianceProbesSH( room( many ) );
		assertClose( light, wasmBakeIrradianceProbesSH( room( { ...many, raysPerProbe: 40000 } ) ), 5e-3 );

	} );

	it( 'leaves out triangles without a surface', () => {

		const p = room(), flat = [ 0, 1, 0, 1, 1, 0, 2, 1, 0 ], broken = [ NaN, 1, 0, 1, 1, 0, 2, 2, 0 ];
		const more = room( {
			triPositions: Float32Array.of( ...flat, ...p.triPositions, ...broken ), triCount: 12,
			triColors: Float32Array.of( 1, 1, 1, ...p.triColors, 1, 1, 1 ), triEmissives: new Float32Array( 36 ).fill( 9, 0, 3 ).fill( 9, 33 )
		} );

		assert.deepEqual( wasmBakeIrradianceProbesSH( more ), wasmBakeIrradianceProbesSH( p ) );

		const none = wasmBakeIrradianceProbesSH( room( { triPositions: Float32Array.from( [ ...flat, ...broken ] ), triCount: 2 } ) );
		assert.deepEqual( none, wasmBakeIrradianceProbesSH( room( { triCount: 0 } ) ) );

	} );

	it( 'knows which probes are behind a surface', () => {

		// The room seen from outside: all of its walls turned round
		const p = room();
		for ( let t = 0; t < 10; t ++ ) for ( let k = 0; k < 3; k ++ ) [ p.triPositions[ 9 * t + 3 + k ], p.triPositions[ 9 * t + 6 + k ] ] = [ p.triPositions[ 9 * t + 6 + k ], p.triPositions[ 9 * t + 3 + k ] ];

		const trust = ( light ) => Array.from( { length: 64 }, ( _, i ) => light[ 28 * i + 27 ] );
		assert.ok( trust( wasmBakeIrradianceProbesSH( p ) ).every( ( v ) => v < 0.2 ) );
		assert.ok( trust( wasmBakeIrradianceProbesSH( room() ) ).every( ( v ) => v === 1 ) );

	} );

	it( 'does not run without probes, without rays or when WASM is off', () => {

		assert.equal( wasmBakeIrradianceProbesSH( room( { nx: 0 } ) ), null );
		assert.equal( wasmBakeIrradianceProbesSH( room( { raysPerProbe: 0 } ) ), null );

		setRustyWasmEnabled( false );
		assert.equal( wasmBakeIrradianceProbesSH( room() ), null );
		setRustyWasmEnabled( true );

	} );

} );
