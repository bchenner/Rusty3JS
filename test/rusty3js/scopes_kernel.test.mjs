import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { analyzeColorScopes, computeVectorscope } from '../../examples/jsm/cine/ColorGradingScopes.js';
import { evaluateLightingQuality } from '../../examples/jsm/cine/LightingMetrics.js';
import { setRustyWasmEnabled, wasmCountScopes, wasmMeasureLight } from '../../examples/jsm/wasm/RustyWasmCore.js';

/** Random numbers from 0 to 1 that are the same each time. */
function createRandom( seed ) {

	return () => ( seed = ( seed * 48271 ) % 2147483647 ) / 2147483647;

}

/** A frame of noise, of one colour, of almost the same greys or of soft colours. */
function createFrame( w, h, kind, random = createRandom( 7 ) ) {

	const colour = [ random() * 256, random() * 256, random() * 256, 255 ];

	return new Uint8Array( w * h * 4 ).map( ( _, i ) => [
		random() * 256,
		colour[ i % 4 ],
		60 + ( i >> 2 ) % 3,
		128 + 110 * Math.sin( i / w / 7 + i % 4 ) + 16 * random()
	][ kind ] );

}

/** Runs a function with the kernels and without them. */
function both( run ) {

	setRustyWasmEnabled( true );
	const kernel = run();
	setRustyWasmEnabled( false );
	const js = run();
	setRustyWasmEnabled( true );
	return [ kernel, js ];

}

/** The largest difference between two results of the same shape. */
function difference( a, b ) {

	if ( typeof a !== 'object' ) return a === b ? 0 : Math.abs( a - b );
	assert.deepEqual( Object.keys( a ), Object.keys( b ) );
	return Object.keys( a ).reduce( ( most, key ) => Math.max( most, difference( a[ key ], b[ key ] ) ), 0 );

}

describe( 'Colour scope and lighting kernels', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	it( 'gives the scopes of JavaScript', () => {

		const random = createRandom( 3 ), int = ( from, to ) => from + Math.floor( random() * ( to - from + 1 ) );

		for ( let i = 0; i < 80; i ++ ) {

			const w = int( 1, 150 ), h = int( 1, 50 );
			const frame = createFrame( w, h, i % 4, random );
			const options = { stride: int( 1, 5 ), isLinear: i % 5 === 0 };

			if ( i % 3 === 0 ) {

				Object.assign( options, { bins: int( 2, 200 ), waveformColumns: int( 1, 90 ), waveformRows: int( 2, 100 ), paradeColumns: int( 1, 90 ), paradeRows: int( 2, 100 ), vectorscopeSize: int( 8, 90 ) } );

			}

			const [ kernel, js ] = both( () => analyzeColorScopes( frame, w, h, options ) );
			const name = `${ w } x ${ h } ${ JSON.stringify( options ) }`;

			assert.deepEqual( kernel.rgbParade, js.rgbParade, name );
			for ( const key of [ 'r', 'g', 'b', 'sampleCount', 'clippedHighFraction', 'crushedLowFraction' ] ) assert.deepEqual( kernel.histogram[ key ], js.histogram[ key ], name );
			assert.ok( difference( kernel, js ) < 1e-6, `${ name }: ${ difference( kernel, js ) }` );

		}

	} );

	it( 'puts every grey in the middle of the vectorscope', () => {

		const greys = new Uint8Array( 256 * 4 ).map( ( _, i ) => i >> 2 );

		for ( const size of [ 48, 64, 90 ] ) {

			const [ kernel, js ] = both( () => analyzeColorScopes( greys, 256, 1, { stride: 1, vectorscopeSize: size } ).vectorscope );
			assert.ok( difference( kernel, js ) < 1e-6 );
			assert.deepEqual( kernel.grid, computeVectorscope( greys, 256, 1, { stride: 1, size } ).grid );
			assert.equal( kernel.grid.findIndex( ( v ) => v > 0 ), size / 2 * size + size / 2 );
			assert.equal( kernel.grid.filter( ( v ) => v > 0 ).length, 1 );

		}

	} );

	it( 'gives exactly the lighting report of JavaScript', () => {

		const random = createRandom( 5 ), int = ( n ) => Math.floor( random() * n );

		for ( let i = 0; i < 80; i ++ ) {

			const w = 1 + int( 90 ), h = 1 + int( 60 );
			const frame = createFrame( w, h, i % 4, random );
			const options = {
				stride: 1 + int( 3 ),
				isLinear: i % 5 === 0,
				subjectMask: i % 3 ? null : new Uint8Array( w * h ).map( () => int( 4 ) ? 0 : 255 ),
				normalRGBA: i % 2 ? null : createFrame( w, h, 0, random ),
				keyDirection: [ random() - 0.5, random(), random() ]
			};

			const [ kernel, js ] = both( () => evaluateLightingQuality( frame, w, h, options ) );
			assert.deepEqual( kernel, js, `${ w } x ${ h }` );

		}

		const black = new Uint8Array( 40 * 30 * 4 );
		assert.deepEqual( ...both( () => evaluateLightingQuality( black, 40, 30 ) ) );

	} );

	it( 'measures a large frame with few colours', () => {

		const w = 1280, h = 720, frame = new Uint8Array( w * h * 4 );
		for ( let i = 0; i < w * h; i ++ ) frame.fill( i % 7 < 3 ? 255 : 40, i * 4, i * 4 + 4 );

		assert.deepEqual( ...both( () => evaluateLightingQuality( frame, w, h, { stride: 1 } ) ) );
		const [ kernel, js ] = both( () => analyzeColorScopes( frame, w, h, { stride: 1 } ) );
		assert.ok( difference( kernel, js ) < 1e-6 );

	} );

	it( 'takes frames at any place in memory and leaves other input to JavaScript', () => {

		const w = 30, h = 20, frame = createFrame( w, h, 3 ), shifted = new Uint8Array( frame.length + 1 );
		shifted.set( frame, 1 );
		const view = shifted.subarray( 1 );

		assert.deepEqual( analyzeColorScopes( view, w, h ), analyzeColorScopes( frame, w, h ) );
		assert.deepEqual( evaluateLightingQuality( view, w, h ), evaluateLightingQuality( Buffer.from( frame ), w, h ) );

		const mask = Array.from( { length: w * h }, ( _, i ) => i % 3 );
		assert.deepEqual( evaluateLightingQuality( frame, w, h, { subjectMask: mask } ), evaluateLightingQuality( frame, w, h, { subjectMask: new Uint8Array( mask ) } ) );

		const scopes = { stride: 1, bins: 64, columns: 8, waveBins: 128, paradeColumns: 8, size: 48, shown: new Float32Array( 256 ), light: new Float32Array( 768 ), isLinear: false };
		const light = { stride: 1, mask: null, normals: null, direction: [ 0, 0, 1 ], light: new Float64Array( 768 ), shown: new Float64Array( 768 ), plain: new Float64Array( 256 ), clip: 252, bins: new Uint32Array( 1024 ), reds: new Float64Array( 1024 ) };

		assert.notEqual( wasmCountScopes( frame, w, h, scopes ), null );
		assert.equal( wasmCountScopes( new Float32Array( frame ), w, h, scopes ), null );
		assert.equal( wasmCountScopes( frame, w, h, { ...scopes, light: new Float32Array( 3 ) } ), null );
		assert.equal( wasmCountScopes( frame, w, h, { ...scopes, stride: 0 } ), null );

		assert.notEqual( wasmMeasureLight( frame, w, h, light ), null );
		assert.equal( wasmMeasureLight( new Float32Array( frame ), w, h, light ), null );
		assert.equal( wasmMeasureLight( frame, w, h, { ...light, mask } ), null );
		assert.equal( wasmMeasureLight( frame, w, h, { ...light, plain: new Float64Array( 3 ) } ), null );

		setRustyWasmEnabled( false );
		assert.equal( wasmCountScopes( frame, w, h, scopes ), null );
		assert.equal( wasmMeasureLight( frame, w, h, light ), null );

	} );

} );
