import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { BufferAttribute, BufferGeometry, InterleavedBuffer, InterleavedBufferAttribute, SphereGeometry, TorusKnotGeometry } from 'three';
import { mergeVertices, toCreasedNormals } from '../../examples/jsm/utils/BufferGeometryUtils.js';
import { initRustyWasm, setRustyWasmEnabled, wasmCreasedNormals, wasmWeldVertices } from '../../examples/jsm/wasm/RustyWasmCore.js';

const bytes = ( array ) => Buffer.from( array.buffer, array.byteOffset, array.byteLength );

function random( seed ) {

	return () => {

		seed = ( Math.imul( seed, 1664525 ) + 1013904223 ) | 0;
		return ( seed >>> 0 ) / 4294967296;

	};

}

function assertSameGeometry( actual, expected, label ) {

	assert.deepEqual( Object.keys( actual.attributes ), Object.keys( expected.attributes ), label );

	for ( const name in expected.attributes ) {

		const a = actual.attributes[ name ], b = expected.attributes[ name ];
		assert.equal( a.array.constructor, b.array.constructor, `${ label }: ${ name } type` );
		assert.equal( a.normalized, b.normalized, `${ label }: ${ name } normalized` );
		assert.ok( bytes( a.array ).equals( bytes( b.array ) ), `${ label }: ${ name } bytes` );

	}

	assert.equal( actual.index === null, expected.index === null, label );

	if ( expected.index !== null ) {

		assert.equal( actual.index.array.constructor, expected.index.array.constructor, `${ label }: index type` );
		assert.ok( bytes( actual.index.array ).equals( bytes( expected.index.array ) ), `${ label }: index bytes` );

	}

	for ( const name in expected.morphAttributes ) {

		expected.morphAttributes[ name ].forEach( ( morph, i ) => assert.ok( bytes( actual.morphAttributes[ name ][ i ].array ).equals( bytes( morph.array ) ), `${ label }: morph ${ name }` ) );

	}

}

// Runs `fn` on fresh copies of the geometry with the kernels on and off, and compares the results.
function assertParity( geometry, fn, label ) {

	setRustyWasmEnabled( false );
	const expected = fn( geometry.clone() );
	setRustyWasmEnabled( true );
	const actual = fn( geometry.clone() );
	assertSameGeometry( actual, expected, label );
	return expected;

}

function triangleSoup( rand, triangles, grid, special = [] ) {

	const vertices = triangles * 3;
	const position = new Float32Array( vertices * 3 );
	const uv = new Float32Array( vertices * 2 );

	for ( let i = 0; i < position.length; i ++ ) {

		// few distinct coordinates, some of them just next to a quantization boundary
		position[ i ] = Math.floor( rand() * grid ) / grid - 0.5 + ( rand() < 0.3 ? ( rand() - 0.5 ) * 3e-4 : 0 );
		if ( special.length > 0 && rand() < 0.05 ) position[ i ] = special[ Math.floor( rand() * special.length ) ];

	}

	for ( let i = 0; i < uv.length; i ++ ) uv[ i ] = Math.floor( rand() * 3 ) / 2;

	const geometry = new BufferGeometry();
	geometry.setAttribute( 'position', new BufferAttribute( position, 3 ) );
	geometry.setAttribute( 'uv', new BufferAttribute( uv, 2 ) );
	return geometry;

}

describe( 'Schrimp geometry kernels match BufferGeometryUtils', async () => {

	assert.ok( await initRustyWasm(), 'the WASM module loads' );
	afterEach( () => setRustyWasmEnabled( true ) );

	it( 'runs the kernels instead of falling back', () => {

		const { position, normal, uv } = new SphereGeometry( 1, 16, 12 ).toNonIndexed().attributes;
		const welded = wasmWeldVertices( [ position, normal, uv ], position.count, null, 1e4, 0.5 );
		assert.ok( welded !== null && welded.sourceIndices.length < position.count );
		assert.equal( wasmCreasedNormals( position.array, 0.5, 1e4 ).length, position.array.length );

	} );

	it( 'welds modelled meshes to the same vertices and index', () => {

		for ( const geometry of [ new SphereGeometry( 1, 40, 30 ), new TorusKnotGeometry( 1, 0.3, 120, 16 ) ] ) {

			assertParity( geometry, mergeVertices, 'indexed' );
			assertParity( geometry.toNonIndexed(), mergeVertices, 'non-indexed' );
			assertParity( geometry.toNonIndexed(), ( g ) => mergeVertices( g, 0.05 ), 'coarse tolerance' );

		}

	} );

	it( 'welds random triangle soups, including NaN, Infinity and signed zero', () => {

		const rand = random( 7 );
		const special = [ NaN, Infinity, - Infinity, - 0, 0, 1e30, - 1e30, 1e-30 ];

		for ( let i = 0; i < 60; i ++ ) {

			const geometry = triangleSoup( rand, 1 + Math.floor( rand() * 300 ), 2 + Math.floor( rand() * 12 ), i % 2 ? special : [] );
			const tolerance = [ 1e-4, 1e-2, 0.3, 0, 1e-9 ][ i % 5 ];
			const merged = assertParity( geometry, ( g ) => mergeVertices( g, tolerance ), `soup ${ i }` );
			assertParity( merged, ( g ) => mergeVertices( g, 0.1 ), `indexed soup ${ i }` );

		}

	} );

	it( 'keeps morph targets and 32-bit indices', () => {

		const geometry = triangleSoup( random( 3 ), 30000, 90 );
		geometry.morphAttributes.position = [ new BufferAttribute( geometry.attributes.position.array.map( ( v ) => v * 2 ), 3 ) ];
		const merged = assertParity( geometry, mergeVertices, 'large' );
		assert.ok( merged.index.array instanceof Uint32Array );

	} );

	it( 'leaves unsupported attributes to JavaScript', () => {

		const interleaved = new InterleavedBuffer( new Float32Array( [ 0, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1 ] ), 4 );
		const geometry = new BufferGeometry();
		geometry.setAttribute( 'position', new InterleavedBufferAttribute( interleaved, 3, 0 ) );
		geometry.setAttribute( 'weight', new InterleavedBufferAttribute( interleaved, 1, 3 ) );
		assert.equal( wasmWeldVertices( Object.values( geometry.attributes ), 3, null, 1e4, 0.5 ), null );
		assert.equal( mergeVertices( geometry ).attributes.position.count, 2 );

		const packed = new BufferGeometry();
		packed.setAttribute( 'position', new BufferAttribute( new Float32Array( 9 ), 3 ) );
		packed.setAttribute( 'color', new BufferAttribute( new Uint8Array( [ 1, 2, 3, 1, 2, 3, 9, 9, 9 ] ), 3, true ) );
		assert.equal( wasmWeldVertices( Object.values( packed.attributes ), 3, null, 1e4, 0.5 ), null );
		assert.equal( mergeVertices( packed ).attributes.position.count, 2 );

	} );

	it( 'refuses bad input without trapping, and still works afterwards', () => {

		const position = new BufferAttribute( new Float32Array( 9 ), 3 );
		assert.equal( wasmWeldVertices( [ position ], 3, new BufferAttribute( new Uint32Array( [ 0, 1, 99 ] ), 1 ), 1e4, 0.5 ), null );
		assert.equal( wasmWeldVertices( [], 0, null, 1e4, 0.5 ), null );
		assert.equal( wasmCreasedNormals( new Float32Array( 0 ), 0.5, 1e4 ), null );
		assert.equal( wasmCreasedNormals( new Float32Array( 7 ), 0.5, 1e4 ), null );
		assert.equal( wasmWeldVertices( [ position ], 3, null, 1e4, 0.5 ).sourceIndices.length, 1 );

	} );

	it( 'computes bit-identical creased normals', () => {

		const rand = random( 11 );
		const special = [ NaN, Infinity, - 0, 0, 1e30, 1e-30 ];

		for ( const angle of [ 0, 0.2, Math.PI / 3, Math.PI / 2, Math.PI ] ) {

			assertParity( new TorusKnotGeometry( 1, 0.3, 90, 12 ), ( g ) => toCreasedNormals( g, angle ), `knot ${ angle }` );

		}

		for ( let i = 0; i < 60; i ++ ) {

			const geometry = triangleSoup( rand, 1 + Math.floor( rand() * 300 ), 2 + Math.floor( rand() * 12 ), i % 2 ? special : [] );
			assertParity( geometry, ( g ) => toCreasedNormals( g, 1.1, [ 1e-4, 1e-2, 0 ][ i % 3 ] ), `soup ${ i }` );

		}

	} );

} );
