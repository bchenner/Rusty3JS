import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { compareFrames, computeDiffHeatmapRGBA, computeMAE, computeMSE, computePSNR, computeSSIM, detectBlankOrCorruptFrame } from '../../examples/jsm/offline/FrameQualityMetrics.js';
import { setRustyWasmEnabled, wasmCompareFrames, wasmComputeDiffHeatmap, wasmComputeSSIM, wasmDetectBlank } from '../../examples/jsm/wasm/RustyWasmCore.js';

/** Random numbers from 0 to 1 that are the same each time. */
function createRandom( seed ) {

	return () => ( seed = ( seed * 48271 ) % 2147483647 ) / 2147483647;

}

/** Two frames: smooth or full of noise, and the second one with up to `change` more or less in each colour. */
function createFrames( w, h, seed, change = 20 ) {

	const random = createRandom( seed + 1 ), noise = seed % 3 * 60;
	const a = new Uint8ClampedArray( w * h * 4 ), b = new Uint8ClampedArray( w * h * 4 );

	for ( let i = 0; i < a.length; i ++ ) {

		a[ i ] = 128 + 90 * Math.sin( i / w / 9 ) + ( random() - 0.5 ) * noise;
		b[ i ] = random() < 0.3 ? a[ i ] : a[ i ] + ( random() - 0.5 ) * 2 * change;

	}

	return [ a, b ];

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

function close( actual, expected, tolerance, message ) {

	assert.ok( Math.abs( actual - expected ) <= tolerance, `${ message }: ${ actual }, not ${ expected }` );

}

describe( 'Frame metrics kernels', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	it( 'counts differences exactly', () => {

		for ( let i = 0; i < 60; i ++ ) {

			const w = 1 + i * 17 % 71, h = 1 + i * 5 % 23;
			const [ a, b ] = createFrames( w, h, i, i % 2 ? 4 : 120 );
			const options = { threshold: [ 0, 2, 2.5, 40, 300 ][ i % 5 ], includeAlpha: i % 4 > 1 };

			const [ kernel, js ] = both( () => compareFrames( a, b, options ) );
			assert.deepEqual( kernel, js, `${ w } x ${ h }` );

		}

	} );

	it( 'has room for the sums of black against white', () => {

		const w = 640, h = 400, black = new Uint8Array( w * h * 4 ), white = new Uint8Array( w * h * 4 ).fill( 255 );

		for ( const includeAlpha of [ false, true ] ) {

			assert.notEqual( wasmCompareFrames( black, white, 2, includeAlpha ), null );
			assert.deepEqual( compareFrames( black, white, { includeAlpha } ), { mse: 65025, psnr: 0, mae: 255, maxAbsDiff: 255, changedPixelFraction: 1, changedPixels: w * h, pixelCount: w * h } );

		}

		for ( const windowSize of [ 8, 28, 29, 64, 1000 ] ) {

			const half = black.slice().fill( 255, w * 4, w * 4 * 200 );
			const [ kernel, js ] = both( () => computeSSIM( half, white, w, h, { windowSize, stride: 16 } ) );
			close( kernel.ssim, js.ssim, 1e-6, `window of ${ windowSize }` );
			close( kernel.minBlockSSIM, js.minBlockSSIM, 1e-6, `window of ${ windowSize }` );

		}

	} );

	it( 'gives the numbers of compareFrames one by one as well', () => {

		const [ a, b ] = createFrames( 33, 21, 2 );
		const { mse, psnr, ...others } = compareFrames( a, b );

		assert.equal( computeMSE( a, b ), mse );
		assert.equal( computePSNR( a, b ), psnr );
		assert.deepEqual( computeMAE( a, b ), others );
		close( psnr, 10 * Math.log10( 65025 / mse ), 1e-12, 'psnr' );

		assert.deepEqual( compareFrames( a, a ), { mse: 0, psnr: Infinity, mae: 0, maxAbsDiff: 0, changedPixelFraction: 0, changedPixels: 0, pixelCount: 33 * 21 } );

	} );

	it( 'compares frames of floats too', () => {

		const a = new Float32Array( [ 0, 0.5, 1, 1 ] ), b = new Float32Array( [ 0.5, 0.5, 0, 1 ] );
		const { mse, psnr, mae, maxAbsDiff, changedPixels } = compareFrames( a, b, { threshold: 0.1 } );

		close( mse, 1.25 / 3, 1e-12, 'mse' );
		close( psnr, 10 * Math.log10( 2.4 ), 1e-12, 'psnr' );
		assert.deepEqual( [ mae, maxAbsDiff, changedPixels ], [ 0.5, 1, 1 ] );
		assert.throws( () => compareFrames( a, b, { threshold: - 1 } ), /compareFrames: threshold/ );
		assert.throws( () => computePSNR( a, b, { maxValue: 0 } ), /computePSNR: maxValue/ );

	} );

	it( 'gives the structural similarity of JavaScript', () => {

		for ( let i = 0; i < 60; i ++ ) {

			const w = 1 + i * 17 % 71, h = 1 + i * 11 % 41;
			const [ a, b ] = createFrames( w, h, i, 5 + i % 4 * 30 );
			const options = { windowSize: [ 8, 8, 11, 7, 1, 16 ][ i % 6 ], stride: [ 4, 8, 5, 1, 3, 4 ][ i % 6 ] };

			const [ kernel, js ] = both( () => computeSSIM( a, b, w, h, options ) );
			const name = `${ w } x ${ h }, window of ${ options.windowSize }`;
			assert.equal( kernel.blocksEvaluated, js.blocksEvaluated, name );
			close( kernel.ssim, js.ssim, 1e-6, name );
			close( kernel.minBlockSSIM, js.minBlockSSIM, 1e-6, name );

			assert.equal( computeSSIM( a, a, w, h, options ).ssim, 1 );

		}

	} );

	it( 'draws the same map of differences', () => {

		for ( let i = 0; i < 20; i ++ ) {

			const w = 1 + i * 7 % 37, h = 1 + i * 5 % 13;
			const [ a, b ] = createFrames( w, h, i, 60 );
			const [ kernel, js ] = both( () => computeDiffHeatmapRGBA( a, b, w, h, { gain: 1 + i % 4 * 3 } ) );
			assert.deepEqual( kernel, js );

		}

	} );

	it( 'measures the brightness of a frame', () => {

		for ( let i = 0; i < 40; i ++ ) {

			const w = 1 + i * 17 % 71, h = 1 + i * 5 % 23;
			const [ a ] = createFrames( w, h, i );
			const [ kernel, js ] = both( () => detectBlankOrCorruptFrame( a, w, h, { stride: 1 + i % 3 } ) );

			close( kernel.meanLuma, js.meanLuma, 1e-12, `mean of ${ w } x ${ h }` );
			close( kernel.stdLuma, js.stdLuma, 1e-9, `deviation of ${ w } x ${ h }` );
			assert.equal( kernel.ok, js.ok );

		}

		const grey = new Uint8Array( 61 * 7 * 4 ).fill( 77 );
		assert.equal( wasmDetectBlank( grey, 61, 7 ).stdLuma, 0 );
		assert.equal( detectBlankOrCorruptFrame( grey, 61, 7 ).isFlat, true );

	} );

	it( 'takes frames at any place in memory and leaves other input to JavaScript', () => {

		const w = 24, h = 16, [ a, b ] = createFrames( w, h, 1 );
		const shifted = new Uint8Array( a.length + 3 );
		shifted.set( a, 3 );
		const view = shifted.subarray( 3 ), colours = new Uint8ClampedArray( 1024 );

		assert.deepEqual( wasmCompareFrames( view, Buffer.from( b ) ), wasmCompareFrames( a, b ) );
		assert.deepEqual( wasmComputeSSIM( view, b, w, h, 8, 4, 0.01, 0.03, 255 ), wasmComputeSSIM( a, b, w, h, 8, 4, 0.01, 0.03, 255 ) );
		assert.deepEqual( wasmDetectBlank( view, w, h ), wasmDetectBlank( a, w, h ) );

		assert.equal( wasmCompareFrames( new Float32Array( a ), b ), null );
		assert.equal( wasmCompareFrames( a, b.subarray( 4 ) ), null );
		assert.equal( wasmComputeSSIM( a, b, w, h + 1, 8, 4, 0.01, 0.03, 255 ), null );
		assert.equal( wasmComputeDiffHeatmap( a, b.subarray( 4 ), colours ), null );
		assert.equal( wasmDetectBlank( a, w, h, 0 ), null );

		setRustyWasmEnabled( false );
		assert.equal( wasmCompareFrames( a, b ), null );
		assert.equal( wasmComputeSSIM( a, b, w, h, 8, 4, 0.01, 0.03, 255 ), null );
		assert.equal( wasmComputeDiffHeatmap( a, b, colours ), null );
		assert.equal( wasmDetectBlank( a, w, h ), null );

	} );

} );
