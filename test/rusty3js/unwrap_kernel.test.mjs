import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { BufferGeometry, CylinderGeometry, Float32BufferAttribute, IcosahedronGeometry, Mesh, PlaneGeometry, SphereGeometry, TorusKnotGeometry, Vector3 } from 'three';
import { unwrapUVs } from '../../examples/jsm/utils/unwrapUVs.js';
import { setRustyWasmEnabled, wasmCheckChart, wasmSolveLSCM } from '../../examples/jsm/wasm/RustyWasmCore.js';

const bytes = ( array ) => Buffer.from( array.buffer, array.byteOffset, array.byteLength );

function random( seed ) {

	return () => {

		seed = ( Math.imul( seed, 1664525 ) + 1013904223 ) | 0;
		return ( seed >>> 0 ) / 4294967296;

	};

}

function bumpy( geometry, amount ) {

	const position = geometry.attributes.position;

	for ( let i = 0; i < position.count; i ++ ) {

		const x = position.getX( i ), y = position.getY( i ), z = position.getZ( i );
		const s = 1 + amount * ( Math.sin( x * 5 ) + Math.sin( y * 7 + 1 ) + Math.sin( z * 6 + 2 ) );
		position.setXYZ( i, x * s, y * s, z * s );

	}

	return geometry;

}

function soup( triangles ) {

	const next = random( 9 );
	const geometry = new BufferGeometry();
	geometry.setAttribute( 'position', new Float32BufferAttribute( Array.from( { length: triangles * 9 }, () => next() * 4 ), 3 ) );
	return geometry;

}

const GEOMETRIES = {
	sphere: () => new SphereGeometry( 1, 24, 18 ),
	bumpySphere: () => bumpy( new SphereGeometry( 1, 32, 24 ), 0.08 ),
	bumpyIcosahedron: () => bumpy( new IcosahedronGeometry( 1, 6 ), 0.05 ),
	knot: () => new TorusKnotGeometry( 1, 0.3, 80, 10 ),
	cylinder: () => new CylinderGeometry( 0.5, 1, 2, 24, 4 ),
	soup: () => soup( 80 )
};

const OPTIONS = {
	lightmap: { mode: 'lightmap' },
	normal: { mode: 'normal' },
	inputUVs: { mode: 'lightmap', useInputUVs: true },
	smallAtlas: { mode: 'normal', resolution: 128, padding: 1 }
};

function run( geometry, options ) {

	const mesh = new Mesh( geometry );
	const result = unwrapUVs( mesh, options );
	if ( result === null ) return null;

	const [ { sourceVertices, faceCharts } ] = result.meshes;
	return {
		...result, meshes: null,
		buffers: [ sourceVertices, faceCharts, mesh.geometry.index.array, mesh.geometry.attributes[ result.attribute ].array ].map( bytes )
	};

}

// A height field over a grid, with its own plan as UVs.
function grid( size, height ) {

	const geometry = new PlaneGeometry( 1, 1, size, size ), { position } = geometry.attributes;
	const positions = [], uv = [], triangles = [];

	for ( let i = 0; i < position.count; i ++ ) {

		const x = position.getX( i ), y = position.getY( i );
		positions.push( new Vector3( x, y, Math.sin( x * 4 ) * Math.cos( y * 3 ) * height ) );
		uv.push( [ x, y ] );

	}

	for ( let i = 0; i < geometry.index.count; i += 3 ) triangles.push( Array.from( geometry.index.array.subarray( i, i + 3 ) ) );
	return { positions, uv, triangles };

}

describe( 'Schrimp UV unwrap kernels', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	for ( const [ name, create ] of Object.entries( GEOMETRIES ) ) {

		for ( const [ label, options ] of Object.entries( OPTIONS ) ) {

			it( `unwraps ${ name } (${ label }) to the same bytes as JavaScript`, () => {

				setRustyWasmEnabled( false );
				const expected = run( create(), options );
				setRustyWasmEnabled( true );
				assert.deepEqual( run( create(), options ), expected );

			} );

		}

	}

	it( 'accepts a valid chart and rejects flipped, stretched, uneven and overlapping ones', () => {

		const { positions, uv, triangles } = grid( 8, 0 );
		const check = ( changed ) => wasmCheckChart( positions, triangles, uv.map( changed ), 1, 1.5, 2 );

		const valid = check( ( p ) => p );
		assert.equal( valid.valid, true );
		assert.ok( Math.abs( valid.area - 1 ) < 1e-12 );
		assert.ok( Math.abs( valid.maxStretch - 1 ) < 1e-6 );

		assert.equal( check( ( [ u, v ] ) => [ - u, v ] ).valid, false, 'flipped' );
		assert.equal( check( ( [ u, v ] ) => [ u * 2, v ] ).valid, false, 'stretched' );
		assert.equal( check( ( [ u, v ] ) => [ Math.exp( u * 3 ) * Math.cos( v * 3 ), Math.exp( u * 3 ) * Math.sin( v * 3 ) ] ).valid, false, 'uneven' );
		assert.equal( check( ( [ u, v ] ) => [ NaN, u + v ] ).valid, false, 'not finite' );

		// A ring that goes around more than once has only correct triangles, but covers itself.
		const strip = grid( 64, 0 );
		const wrap = ( turns ) => strip.uv.map( ( [ u, v ] ) => {

			const angle = u * Math.PI * 2 * turns, radius = 8 - v;
			return [ Math.cos( angle ) * radius, Math.sin( angle ) * radius ];

		} );
		const around = ( turns ) => wasmCheckChart( strip.positions, strip.triangles, wrap( turns ), 1, 1e6, 1e6 ).valid;
		assert.equal( around( 0.9 ), true );
		assert.equal( around( 1.1 ), false );

	} );

	it( 'solves a chart to a conformal map and reports a failure', () => {

		const { positions, uv, triangles } = grid( 16, 0.3 );
		const solution = wasmSolveLSCM( positions, triangles, uv );
		const area = 1.2;
		assert.equal( solution.length, uv.length );
		assert.ok( wasmCheckChart( positions, triangles, solution, area, 1.5, 4 ).valid );
		assert.ok( wasmCheckChart( positions, triangles, solution, area, 100, 100 ).maxStretch < wasmCheckChart( positions, triangles, uv, area, 100, 100 ).maxStretch );
		assert.equal( wasmSolveLSCM( positions, triangles, uv.map( () => [ 0, 0 ] ) ), null );

	} );

	it( 'returns null without kernels', () => {

		const { positions, uv, triangles } = grid( 2, 0 );
		setRustyWasmEnabled( false );
		assert.equal( wasmCheckChart( positions, triangles, uv, 1, 2, 2 ), null );
		assert.equal( wasmSolveLSCM( positions, triangles, uv ), null );

	} );

} );
