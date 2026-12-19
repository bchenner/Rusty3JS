import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
	computeMSE,
	computePSNR,
	computeSSIM,
	computeMAE,
	computeDiffHeatmapRGBA,
	detectBlankOrCorruptFrame,
	evaluateShotQA
} from '../../examples/jsm/offline/FrameQualityMetrics.js';
import { probeMedia } from '../../examples/jsm/offline/AudioTrackMuxer.js';

const __dirname = path.dirname( fileURLToPath( import.meta.url ) );
const REPO_ROOT = path.resolve( __dirname, '..', '..' );
const QA_CLI = path.join( REPO_ROOT, 'bin', 'rusty3js-qa.mjs' );

function assertClose( actual, expected, eps = 1e-5, message = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, diff=${ Math.abs( actual - expected ) }, eps=${ eps }`
	);

}

/**
 * Generates a deterministic textured mid-range RGBA test frame (channel values in `[40..210]`
 * so uniform shifts up to ±30 never clip or saturate).
 *
 * @param {number} width - Frame width.
 * @param {number} height - Frame height.
 * @return {Uint8Array} Deterministic RGBA buffer.
 */
function makeTexturedFrame( width, height ) {

	const rgba = new Uint8Array( width * height * 4 );

	for ( let y = 0; y < height; y ++ ) {

		const v = y / Math.max( 1, height - 1 );

		for ( let x = 0; x < width; x ++ ) {

			const u = x / Math.max( 1, width - 1 );
			const wave = 0.5 + 0.5 * Math.sin( x * 0.45 ) * Math.cos( y * 0.35 );
			const r = Math.round( 45 + u * 115 + wave * 35 );
			const g = Math.round( 50 + v * 110 + ( 1 - wave ) * 30 );
			const b = Math.round( 55 + ( 1 - u ) * 90 + v * 40 );

			const idx = ( y * width + x ) * 4;
			rgba[ idx ] = r;
			rgba[ idx + 1 ] = g;
			rgba[ idx + 2 ] = b;
			rgba[ idx + 3 ] = 255;

		}

	}

	return rgba;

}

/**
 * Creates a uniform solid-color RGBA buffer.
 *
 * @param {number} width - Frame width.
 * @param {number} height - Frame height.
 * @param {number} r - Red channel `[0..255]`.
 * @param {number} g - Green channel `[0..255]`.
 * @param {number} b - Blue channel `[0..255]`.
 * @param {number} [a=255] - Alpha channel `[0..255]`.
 * @return {Uint8Array} Solid RGBA buffer.
 */
function makeSolidFrame( width, height, r, g, b, a = 255 ) {

	const rgba = new Uint8Array( width * height * 4 );

	for ( let i = 0; i < rgba.length; i += 4 ) {

		rgba[ i ] = r;
		rgba[ i + 1 ] = g;
		rgba[ i + 2 ] = b;
		rgba[ i + 3 ] = a;

	}

	return rgba;

}

/**
 * Encodes a raw RGBA buffer to a lossless PNG on disk using `ffmpeg`.
 *
 * @param {Uint8Array} rgba - Raw RGBA pixels.
 * @param {number} width - Image width.
 * @param {number} height - Image height.
 * @param {string} outPath - Output PNG file path.
 */
function encodePngViaFfmpeg( rgba, width, height, outPath ) {

	const res = spawnSync( 'ffmpeg', [
		'-hide_banner',
		'-loglevel', 'error',
		'-y',
		'-f', 'rawvideo',
		'-pix_fmt', 'rgba',
		'-s', `${ width }x${ height }`,
		'-i', 'pipe:0',
		'-frames:v', '1',
		outPath
	], { input: Buffer.from( rgba.buffer, rgba.byteOffset, rgba.byteLength ) } );

	assert.equal( res.status, 0, `ffmpeg PNG encode failed: ${ res.stderr ? res.stderr.toString( 'utf8' ) : '' }` );

}

describe( 'Rusty3JS FrameQualityMetrics — MSE, PSNR, MAE & SSIM', () => {

	it( 'returns exact identity values (MSE=0, PSNR=Infinity, MAE=0, SSIM=1.0) for identical frames', () => {

		const w = 64;
		const h = 48;
		const frame = makeTexturedFrame( w, h );
		const copy = new Uint8Array( frame );

		assert.equal( computeMSE( frame, copy ), 0 );
		assert.equal( computePSNR( frame, copy ), Infinity );

		const mae = computeMAE( frame, copy );
		assert.equal( mae.mae, 0 );
		assert.equal( mae.maxAbsDiff, 0 );
		assert.equal( mae.changedPixelFraction, 0 );
		assert.equal( mae.changedPixels, 0 );
		assert.equal( mae.pixelCount, w * h );

		const ssim = computeSSIM( frame, copy, w, h );
		assert.equal( ssim.ssim, 1.0 );
		assert.equal( ssim.minBlockSSIM, 1.0 );
		assert.ok( ssim.blocksEvaluated > 0 );

	} );

	it( 'computes exact MSE=100, PSNR=20*log10(255/10), and MAE=10 for a uniform +10 RGB shift', () => {

		const w = 48;
		const h = 32;
		const a = makeTexturedFrame( w, h );
		const b = new Uint8Array( a.length );

		for ( let i = 0; i < a.length; i += 4 ) {

			b[ i ] = a[ i ] + 10;
			b[ i + 1 ] = a[ i + 1 ] + 10;
			b[ i + 2 ] = a[ i + 2 ] + 10;
			b[ i + 3 ] = 255;

		}

		const mse = computeMSE( a, b );
		const psnr = computePSNR( a, b );
		const expectedPsnr = 20 * Math.log10( 255 / 10 ); // ~28.1308036 dB

		assertClose( mse, 100, 1e-9, 'exact MSE for uniform +10 shift' );
		assertClose( psnr, expectedPsnr, 1e-9, 'exact PSNR for uniform +10 shift' );
		assertClose( psnr, 28.1308036, 1e-5, 'PSNR ≈ 28.13 dB' );

		const mae = computeMAE( a, b );
		assertClose( mae.mae, 10, 1e-9, 'exact MAE' );
		assert.equal( mae.maxAbsDiff, 10 );
		assert.equal( mae.changedPixelFraction, 1.0 );

		// SSIM stays fairly high because local structure/contrast is preserved despite brightness shift
		const ssim = computeSSIM( a, b, w, h );
		assert.ok( ssim.ssim > 0.90 && ssim.ssim < 1.0, `Expected high but < 1 SSIM for +10 shift, got ${ ssim.ssim }` );

	} );

	it( 'respects changedPixelFraction threshold and includeAlpha option in computeMAE / computeMSE', () => {

		// 4 pixels total
		const a = new Uint8Array( [
			100, 100, 100, 255, // delta 0
			100, 100, 100, 255, // delta 2 (not > 2)
			100, 100, 100, 255, // delta 5 (> 2)
			100, 100, 100, 200 // RGB delta 0, alpha delta 55
		] );
		const b = new Uint8Array( [
			100, 100, 100, 255,
			102, 100, 100, 255,
			105, 100, 100, 255,
			100, 100, 100, 255
		] );

		const maeRGB = computeMAE( a, b );
		assert.equal( maeRGB.maxAbsDiff, 5 );
		assert.equal( maeRGB.changedPixels, 1 );
		assertClose( maeRGB.changedPixelFraction, 0.25, 1e-9 );
		assertClose( maeRGB.mae, ( 2 + 5 ) / ( 4 * 3 ), 1e-9 );

		const maeAlpha = computeMAE( a, b, { includeAlpha: true } );
		assert.equal( maeAlpha.maxAbsDiff, 55 );
		assert.equal( maeAlpha.changedPixels, 2 );
		assertClose( maeAlpha.changedPixelFraction, 0.5, 1e-9 );

		const mseRGB = computeMSE( a, b );
		assertClose( mseRGB, ( 4 + 25 ) / 12, 1e-9 );
		const mseAlpha = computeMSE( a, b, { includeAlpha: true } );
		assertClose( mseAlpha, ( 4 + 25 + 55 * 55 ) / 16, 1e-9 );

	} );

	it( 'returns low / negative SSIM for inverted structured images and handles edge dimensions', () => {

		const w = 64;
		const h = 48;
		const a = new Uint8Array( w * h * 4 );
		const inv = new Uint8Array( w * h * 4 );

		// High-contrast checkerboard/sinusoid pattern for strong local variance
		for ( let y = 0; y < h; y ++ ) {

			for ( let x = 0; x < w; x ++ ) {

				const val = Math.round( 127.5 + 110 * Math.sin( x * 0.7 ) * Math.cos( y * 0.7 ) );
				const idx = ( y * w + x ) * 4;
				a[ idx ] = val;
				a[ idx + 1 ] = val;
				a[ idx + 2 ] = val;
				a[ idx + 3 ] = 255;

				inv[ idx ] = 255 - val;
				inv[ idx + 1 ] = 255 - val;
				inv[ idx + 2 ] = 255 - val;
				inv[ idx + 3 ] = 255;

			}

		}

		const ssim = computeSSIM( a, inv, w, h );
		assert.ok( ssim.ssim < 0.0, `Expected negative SSIM for inverted high-contrast image, got ${ ssim.ssim }` );
		assert.ok( ssim.minBlockSSIM < - 0.5, `Expected strongly negative minBlockSSIM, got ${ ssim.minBlockSSIM }` );

		// Small non-multiple-of-8 dimensions still evaluate cleanly
		const tinyA = makeTexturedFrame( 5, 5 );
		const tinySSIM = computeSSIM( tinyA, tinyA, 5, 5 );
		assert.equal( tinySSIM.ssim, 1.0 );
		assert.equal( tinySSIM.blocksEvaluated, 1 );

	} );

	it( 'throws RangeError on mismatched or invalid buffer lengths', () => {

		const a = new Uint8Array( 16 );
		const b = new Uint8Array( 32 );
		const bad = new Uint8Array( 10 );

		assert.throws( () => computeMSE( a, b ), RangeError );
		assert.throws( () => computePSNR( a, b ), RangeError );
		assert.throws( () => computeMAE( a, b ), RangeError );
		assert.throws( () => computeMSE( bad, bad ), RangeError );
		assert.throws( () => computeSSIM( a, b, 2, 2 ), RangeError );

	} );

} );

describe( 'Rusty3JS FrameQualityMetrics — Diff Heatmap & Blank/Corrupt Detection', () => {

	it( 'computeDiffHeatmapRGBA maps identical pixels to deep indigo and high-diff pixels to bright red', () => {

		const w = 16;
		const h = 8;
		const a = makeSolidFrame( w, h, 40, 80, 120, 255 );
		const b = new Uint8Array( a );

		// Mutate right half of frame to create maximum visual regression
		for ( let y = 0; y < h; y ++ ) {

			for ( let x = w / 2; x < w; x ++ ) {

				const idx = ( y * w + x ) * 4;
				b[ idx ] = 255;
				b[ idx + 1 ] = 255;
				b[ idx + 2 ] = 255;

			}

		}

		const heatmap = computeDiffHeatmapRGBA( a, b, w, h, { gain: 6.0 } );

		assert.ok( heatmap instanceof Uint8ClampedArray );
		assert.equal( heatmap.length, w * h * 4 );

		// Left side (zero diff): deep indigo (18, 16, 56, 255)
		const zeroIdx = 0;
		assert.equal( heatmap[ zeroIdx ], 18 );
		assert.equal( heatmap[ zeroIdx + 1 ], 16 );
		assert.equal( heatmap[ zeroIdx + 2 ], 56 );
		assert.equal( heatmap[ zeroIdx + 3 ], 255 );
		assert.ok( heatmap[ zeroIdx + 2 ] > heatmap[ zeroIdx ] && heatmap[ zeroIdx + 2 ] > heatmap[ zeroIdx + 1 ] );

		// Right side (large diff): bright red (255, 32, 32, 255)
		const hotIdx = ( w / 2 ) * 4;
		assert.equal( heatmap[ hotIdx ], 255 );
		assert.equal( heatmap[ hotIdx + 1 ], 32 );
		assert.equal( heatmap[ hotIdx + 2 ], 32 );
		assert.equal( heatmap[ hotIdx + 3 ], 255 );

	} );

	it( 'detectBlankOrCorruptFrame flags all-black, all-white, solid gray, and NaN float frames while passing natural frames', () => {

		const w = 32;
		const h = 24;

		const black = makeSolidFrame( w, h, 0, 0, 0, 255 );
		const blackRes = detectBlankOrCorruptFrame( black, w, h );
		assert.equal( blackRes.ok, false );
		assert.equal( blackRes.isBlank, true );
		assert.equal( blackRes.isAllBlack, true );
		assert.equal( blackRes.isAllWhite, false );
		assert.equal( blackRes.isFlat, true );
		assert.equal( blackRes.hasNonFinite, false );
		assertClose( blackRes.meanLuma, 0, 1e-9 );
		assertClose( blackRes.stdLuma, 0, 1e-9 );
		assert.ok( blackRes.reasons.length >= 1 );

		const white = makeSolidFrame( w, h, 255, 255, 255, 255 );
		const whiteRes = detectBlankOrCorruptFrame( white, w, h );
		assert.equal( whiteRes.ok, false );
		assert.equal( whiteRes.isBlank, true );
		assert.equal( whiteRes.isAllBlack, false );
		assert.equal( whiteRes.isAllWhite, true );
		assert.equal( whiteRes.isFlat, true );
		assertClose( whiteRes.meanLuma, 1.0, 1e-6 );
		assertClose( whiteRes.stdLuma, 0, 1e-9 );

		const gray = makeSolidFrame( w, h, 128, 128, 128, 255 );
		const grayRes = detectBlankOrCorruptFrame( gray, w, h );
		assert.equal( grayRes.ok, false );
		assert.equal( grayRes.isBlank, true );
		assert.equal( grayRes.isAllBlack, false );
		assert.equal( grayRes.isAllWhite, false );
		assert.equal( grayRes.isFlat, true );
		assert.ok( grayRes.reasons.some( ( r ) => r.includes( 'flat' ) ) );

		// Corrupt Float32Array containing NaN
		const floatFrame = new Float32Array( w * h * 4 );

		for ( let i = 0; i < w * h; i ++ ) {

			const v = ( i % w ) / w;
			floatFrame[ i * 4 ] = v;
			floatFrame[ i * 4 + 1 ] = 0.5;
			floatFrame[ i * 4 + 2 ] = 1 - v;
			floatFrame[ i * 4 + 3 ] = 1.0;

		}

		floatFrame[ 40 ] = NaN;
		floatFrame[ 81 ] = Infinity;

		const corruptRes = detectBlankOrCorruptFrame( floatFrame, w, h );
		assert.equal( corruptRes.ok, false );
		assert.equal( corruptRes.hasNonFinite, true );
		assert.ok( corruptRes.reasons.some( ( r ) => r.includes( 'non-finite' ) ) );

		// Healthy natural textured frame passes
		const natural = makeTexturedFrame( w, h );
		const naturalRes = detectBlankOrCorruptFrame( natural, w, h );
		assert.equal( naturalRes.ok, true );
		assert.equal( naturalRes.isBlank, false );
		assert.equal( naturalRes.isAllBlack, false );
		assert.equal( naturalRes.isAllWhite, false );
		assert.equal( naturalRes.isFlat, false );
		assert.equal( naturalRes.hasNonFinite, false );
		assert.equal( naturalRes.reasons.length, 0 );
		assert.ok( naturalRes.meanLuma > 0.2 && naturalRes.meanLuma < 0.8 );
		assert.ok( naturalRes.stdLuma > 0.05 );

	} );

} );

describe( 'Rusty3JS FrameQualityMetrics — evaluateShotQA Integrated Audit', () => {

	it( 'passes healthy shots with and without golden reference, and fails regressed or blown/blank shots', () => {

		const w = 64;
		const h = 48;
		const golden = makeTexturedFrame( w, h );

		// 1. Standalone pass without reference
		const solo = evaluateShotQA( golden, w, h );
		assert.equal( solo.passed, true );
		assert.equal( solo.blankCheck.ok, true );
		assert.equal( solo.comparison, null );
		assert.equal( solo.failures.length, 0 );
		assert.ok( solo.scopes && solo.scopes.summary );
		assert.ok( solo.scopes.summary.dynamicRangeStops > 1.0 );

		// 2. Golden reference pass (tiny +1 imperceptible noise => PSNR ≈ 48.13 dB, SSIM > 0.999)
		const nearIdentical = new Uint8Array( golden );

		for ( let i = 0; i < nearIdentical.length; i += 4 ) {

			nearIdentical[ i ] += 1;
			nearIdentical[ i + 1 ] += 1;
			nearIdentical[ i + 2 ] += 1;

		}

		const passRef = evaluateShotQA( nearIdentical, w, h, {
			referenceRGBA: golden,
			minPSNR: 35,
			minSSIM: 0.95
		} );
		assert.equal( passRef.passed, true );
		assert.equal( passRef.failures.length, 0 );
		assert.ok( passRef.comparison.psnr > 45 );
		assert.ok( passRef.comparison.ssim > 0.99 );

		// 3. Golden reference fail (major visual regression: inverted + shifted)
		const regressed = new Uint8Array( golden.length );

		for ( let i = 0; i < golden.length; i += 4 ) {

			regressed[ i ] = 255 - golden[ i ];
			regressed[ i + 1 ] = 255 - golden[ i + 1 ];
			regressed[ i + 2 ] = 255 - golden[ i + 2 ];
			regressed[ i + 3 ] = 255;

		}

		const failRef = evaluateShotQA( regressed, w, h, {
			referenceRGBA: golden,
			minPSNR: 35,
			minSSIM: 0.95
		} );
		assert.equal( failRef.passed, false );
		assert.ok( failRef.comparison.psnr < 20 );
		assert.ok( failRef.comparison.ssim < 0.5 );
		assert.ok( failRef.failures.some( ( f ) => f.includes( 'PSNR' ) ) );
		assert.ok( failRef.failures.some( ( f ) => f.includes( 'SSIM' ) ) );

		// 4. Excessive highlight clipping failure
		const clipped = makeTexturedFrame( w, h );

		for ( let i = 0; i < ( clipped.length / 2 ); i += 4 ) {

			clipped[ i ] = 255;
			clipped[ i + 1 ] = 255;
			clipped[ i + 2 ] = 255;

		}

		const failClip = evaluateShotQA( clipped, w, h, { maxClippedHigh: 0.15 } );
		assert.equal( failClip.passed, false );
		assert.ok( failClip.failures.some( ( f ) => f.includes( 'Highlight clipping' ) ) );

		// 5. All-black frame fails blank check
		const failBlank = evaluateShotQA( makeSolidFrame( w, h, 0, 0, 0, 255 ), w, h );
		assert.equal( failBlank.passed, false );
		assert.equal( failBlank.blankCheck.isAllBlack, true );
		assert.ok( failBlank.failures.length >= 1 );

	} );

} );

describe( 'Rusty3JS CLI — bin/rusty3js-qa.mjs (Zero-Dependency Direct Execution)', () => {

	it( 'prints usage and exits with code 2 on missing or invalid arguments (no --import loader required)', () => {

		const noArgs = spawnSync( process.execPath, [ QA_CLI ], { encoding: 'utf8' } );
		assert.equal( noArgs.status, 2 );
		assert.ok( noArgs.stderr.includes( 'Usage:' ) );
		assert.ok( noArgs.stderr.includes( 'rusty3js-qa check' ) );
		assert.ok( noArgs.stderr.includes( 'rusty3js-qa compare' ) );

		const badCmd = spawnSync( process.execPath, [ QA_CLI, 'unknown' ], { encoding: 'utf8' } );
		assert.equal( badCmd.status, 2 );

		const missingCompareArg = spawnSync( process.execPath, [ QA_CLI, 'compare', 'only_one.png' ], { encoding: 'utf8' } );
		assert.equal( missingCompareArg.status, 2 );

	} );

	it( 'compare subcommand evaluates exact PSNR/SSIM on ffmpeg-generated PNGs and writes valid diff heatmap PNG', () => {

		const tmpDir = mkdtempSync( path.join( os.tmpdir(), 'rusty3js-qa-cmp-' ) );

		try {

			const w = 64;
			const h = 48;
			const frameA = makeTexturedFrame( w, h );
			const frameB = new Uint8Array( frameA.length );

			for ( let i = 0; i < frameA.length; i += 4 ) {

				frameB[ i ] = frameA[ i ] + 10;
				frameB[ i + 1 ] = frameA[ i + 1 ] + 10;
				frameB[ i + 2 ] = frameA[ i + 2 ] + 10;
				frameB[ i + 3 ] = 255;

			}

			const pngA = path.join( tmpDir, 'a.png' );
			const pngB = path.join( tmpDir, 'b.png' );
			const heatmapPng = path.join( tmpDir, 'diff_heatmap.png' );

			encodePngViaFfmpeg( frameA, w, h, pngA );
			encodePngViaFfmpeg( frameB, w, h, pngB );

			// 1. Pass with relaxed threshold + write heatmap PNG
			const passRun = spawnSync( process.execPath, [
				QA_CLI, 'compare', pngA, pngB,
				'--min-psnr', '25',
				'--min-ssim', '0.85',
				'--diff', heatmapPng,
				'--json'
			], { encoding: 'utf8' } );

			assert.equal( passRun.status, 0, `Expected exit 0, stderr: ${ passRun.stderr }` );

			const passReport = JSON.parse( passRun.stdout );
			const expectedPsnr = 20 * Math.log10( 255 / 10 );
			const expectedSsim = computeSSIM( frameA, frameB, w, h ).ssim;

			assert.equal( passReport.passed, true );
			assert.equal( passReport.width, w );
			assert.equal( passReport.height, h );
			assertClose( passReport.mse, 100, 1e-6, 'CLI compare exact MSE' );
			assertClose( passReport.psnr, expectedPsnr, 1e-5, 'CLI compare exact PSNR' );
			assertClose( passReport.ssim, expectedSsim, 1e-6, 'CLI compare exact SSIM' );
			assertClose( passReport.mae, 10, 1e-6, 'CLI compare exact MAE' );
			assert.equal( passReport.changedPixelFraction, 1.0 );

			assert.ok( existsSync( heatmapPng ), 'Diff heatmap PNG must be written' );
			const heatmapProbe = probeMedia( heatmapPng );
			assert.equal( heatmapProbe.width, w );
			assert.equal( heatmapProbe.height, h );

			// 2. Fail with strict default-like threshold (min-psnr 38 > 28.13)
			const failRun = spawnSync( process.execPath, [
				QA_CLI, 'compare', pngA, pngB,
				'--min-psnr', '38',
				'--min-ssim', '0.96',
				'--json'
			], { encoding: 'utf8' } );

			assert.equal( failRun.status, 1 );
			const failReport = JSON.parse( failRun.stdout );
			assert.equal( failReport.passed, false );
			assert.ok( failReport.failures.some( ( f ) => f.includes( 'PSNR' ) ) );

			// 3. Identical PNGs pass strict thresholds with mse=0, ssim=1.0
			const sameRun = spawnSync( process.execPath, [
				QA_CLI, 'compare', pngA, pngA,
				'--min-psnr', '38',
				'--min-ssim', '0.96',
				'--json'
			], { encoding: 'utf8' } );

			assert.equal( sameRun.status, 0 );
			const sameReport = JSON.parse( sameRun.stdout );
			assert.equal( sameReport.passed, true );
			assert.equal( sameReport.identical, true );
			assert.equal( sameReport.mse, 0 );
			assert.equal( sameReport.ssim, 1.0 );

		} finally {

			rmSync( tmpDir, { recursive: true, force: true } );

		}

	} );

	it( 'check subcommand audits real BT.709 video+audio MP4s and catches low-FPS / missing-audio / blank-frame failures', () => {

		const tmpDir = mkdtempSync( path.join( os.tmpdir(), 'rusty3js-qa-chk-' ) );

		try {

			const goodMp4 = path.join( tmpDir, 'good_bt709.mp4' );
			const badMp4 = path.join( tmpDir, 'bad_black.mp4' );

			// Generate valid 30fps well-exposed BT.709 textured video (matching CaptureServer H.264 VUI tags) + AAC audio
			const genGood = spawnSync( 'ffmpeg', [
				'-hide_banner', '-loglevel', 'error', '-y',
				'-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=30:duration=1',
				'-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=1',
				'-vf', 'eq=contrast=0.68:saturation=0.65',
				'-c:v', 'libx264', '-pix_fmt', 'yuv420p',
				'-bsf:v', 'h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0',
				'-c:a', 'aac', '-b:a', '128k',
				'-shortest',
				goodMp4
			], { encoding: 'utf8' } );
			assert.equal( genGood.status, 0, `ffmpeg good MP4 failed: ${ genGood.stderr }` );

			// Generate failing 12fps all-black silent video without BT.709 tags
			const genBad = spawnSync( 'ffmpeg', [
				'-hide_banner', '-loglevel', 'error', '-y',
				'-f', 'lavfi', '-i', 'color=c=black:size=160x120:rate=12:duration=1',
				'-c:v', 'libx264', '-pix_fmt', 'yuv420p',
				badMp4
			], { encoding: 'utf8' } );
			assert.equal( genBad.status, 0, `ffmpeg bad MP4 failed: ${ genBad.stderr }` );

			// 1. Good MP4 passes full studio audit (JSON mode)
			const goodRun = spawnSync( process.execPath, [
				QA_CLI, 'check', goodMp4,
				'--min-fps', '24',
				'--require-bt709',
				'--require-audio',
				'--sample-frames', '3',
				'--json'
			], { encoding: 'utf8' } );

			assert.equal( goodRun.status, 0, `Expected good MP4 to pass, stdout=${ goodRun.stdout }, stderr=${ goodRun.stderr }` );
			const goodReport = JSON.parse( goodRun.stdout );
			assert.equal( goodReport.passed, true );
			assert.equal( goodReport.media.width, 160 );
			assert.equal( goodReport.media.height, 120 );
			assert.ok( goodReport.media.fps >= 29.9 );
			assert.equal( goodReport.media.colorPrimaries, 'bt709' );
			assert.equal( goodReport.media.colorTransfer, 'bt709' );
			assert.equal( goodReport.media.colorSpace, 'bt709' );
			assert.equal( goodReport.media.hasAudio, true );
			assert.equal( goodReport.frames.length, 3 );
			assert.ok( goodReport.frames.every( ( f ) => f.passed && ! f.isBlank ) );

			// 1b. Good MP4 human-readable summary mode
			const goodPretty = spawnSync( process.execPath, [
				QA_CLI, 'check', goodMp4,
				'--min-fps', '24',
				'--require-bt709',
				'--require-audio',
				'--sample-frames', '2'
			], { encoding: 'utf8' } );
			assert.equal( goodPretty.status, 0 );
			assert.ok( goodPretty.stdout.includes( 'PASS [check]' ) );
			assert.ok( goodPretty.stdout.includes( 'bt709' ) );

			// 2. Bad MP4 fails FPS, BT.709, audio, and blank/black frame checks
			const badRun = spawnSync( process.execPath, [
				QA_CLI, 'check', badMp4,
				'--min-fps', '24',
				'--require-bt709',
				'--require-audio',
				'--sample-frames', '3',
				'--json'
			], { encoding: 'utf8' } );

			assert.equal( badRun.status, 1 );
			const badReport = JSON.parse( badRun.stdout );
			assert.equal( badReport.passed, false );
			assert.ok( badReport.failures.some( ( f ) => f.includes( 'Framerate' ) ) );
			assert.ok( badReport.failures.some( ( f ) => f.includes( 'BT.709' ) ) );
			assert.ok( badReport.failures.some( ( f ) => f.includes( 'audio' ) ) );
			assert.ok( badReport.frames.every( ( f ) => f.isAllBlack && ! f.passed ) );

		} finally {

			rmSync( tmpDir, { recursive: true, force: true } );

		}

	} );

} );
