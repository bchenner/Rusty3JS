#!/usr/bin/env node
/**
 * Rusty3JS studio video & visual regression QA CLI.
 *
 * Zero external or 'three' dependencies — runs directly via `node bin/rusty3js-qa.mjs`.
 *
 * Usage:
 *   rusty3js-qa check   <media.mp4>              [--min-fps 24] [--require-bt709] [--require-audio] [--sample-frames 5] [--json]
 *   rusty3js-qa compare <imageA.png> <imageB.png> [--min-psnr 38] [--min-ssim 0.96] [--diff heatmap.png] [--json]
 *
 * Exit codes:
 *   0 — QA passed
 *   1 — QA failed or runtime error
 *   2 — Invalid CLI usage
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { probeMedia } from '../examples/jsm/offline/AudioTrackMuxer.js';
import {
	computeDiffHeatmapRGBA,
	computeMAE,
	computeMSE,
	computePSNR,
	computeSSIM,
	evaluateShotQA
} from '../examples/jsm/offline/FrameQualityMetrics.js';
import {
	evaluatePreflightShots,
	formatPreflightConsoleTable,
	formatPreflightHTMLReport
} from '../examples/jsm/offline/PreflightShotQA.js';
import {
	DEFAULT_REGRESSION_THRESHOLDS,
	evaluateVisualRegressionSuite,
	formatRegressionConsoleTable,
	formatRegressionHTMLReport
} from '../examples/jsm/offline/VisualRegressionQA.js';

const USAGE = [
	'Usage:',
	'  rusty3js-qa check     <media.mp4>                   [--min-fps 24] [--require-bt709] [--require-audio] [--sample-frames 5] [--max-clipped 0.15] [--max-crushed 0.35] [--json]',
	'  rusty3js-qa compare   <imageA.png> <imageB.png>     [--min-psnr 38] [--min-ssim 0.96] [--diff heatmap.png] [--gain 6] [--json]',
	'  rusty3js-qa preflight <stillsDir|img1.png,...>      [--target STUDIO_PORTRAIT] [--min-score 55] [--html report.html] [--json]',
	'  rusty3js-qa regress   <baselineDir> <candidateDir>  [--min-psnr 34] [--min-ssim 0.94] [--diff-dir diffs] [--html report.html] [--json]'
].join( '\n' );

const argv = process.argv.slice( 2 );
const mode = argv[ 0 ];

/**
 * Reads a CLI option supporting both `--flag value` and `--flag=value` syntax.
 *
 * @param {string} flag - Flag name including leading `--`.
 * @param {(string|undefined)} fallback - Default value when flag is absent.
 * @return {(string|undefined)} Option value or fallback.
 */
function getOpt( flag, fallback ) {

	const eqPrefix = `${ flag }=`;

	for ( let i = 0; i < argv.length; i ++ ) {

		const token = argv[ i ];

		if ( token === flag ) {

			return i + 1 < argv.length && ! argv[ i + 1 ].startsWith( '--' ) ? argv[ i + 1 ] : fallback;

		}

		if ( token.startsWith( eqPrefix ) ) {

			const value = token.slice( eqPrefix.length );
			return value.length > 0 ? value : fallback;

		}

	}

	return fallback;

}

/**
 * Checks whether a boolean CLI flag is enabled (`--flag`, `--flag=true`, or `--flag=1`).
 *
 * @param {string} flag - Flag name including leading `--`.
 * @return {boolean} Whether the flag is active.
 */
function hasFlag( flag ) {

	const eqPrefix = `${ flag }=`;

	for ( let i = 0; i < argv.length; i ++ ) {

		const token = argv[ i ];

		if ( token === flag ) return true;

		if ( token.startsWith( eqPrefix ) ) {

			const value = token.slice( eqPrefix.length ).toLowerCase();
			return value === 'true' || value === '1';

		}

	}

	return false;

}

/**
 * Parses a required numeric option and exits with code 2 on invalid input.
 *
 * @param {string} flag - Flag name for error reporting.
 * @param {number} defaultVal - Default numeric value.
 * @param {Object} [bounds={}] - Optional `{ min, integer }` constraints.
 * @return {number} Validated numeric value.
 */
function parseNumericOpt( flag, defaultVal, bounds = {} ) {

	const raw = getOpt( flag, undefined );

	if ( raw === undefined ) return defaultVal;

	const num = Number( raw );

	if ( ! Number.isFinite( num ) ) {

		console.error( `Error: ${ flag } must be a finite number (received "${ raw }").\n\n${ USAGE }` );
		process.exit( 2 );

	}

	if ( bounds.integer && ! Number.isInteger( num ) ) {

		console.error( `Error: ${ flag } must be an integer (received "${ raw }").\n\n${ USAGE }` );
		process.exit( 2 );

	}

	if ( bounds.min !== undefined && num < bounds.min ) {

		console.error( `Error: ${ flag } must be >= ${ bounds.min } (received "${ raw }").\n\n${ USAGE }` );
		process.exit( 2 );

	}

	return num;

}

/**
 * Decodes a single raw RGBA frame from an image or video at an optional timestamp via `ffmpeg`.
 *
 * @param {string} mediaPath - Path to image or video file.
 * @param {number} width - Expected frame width in pixels.
 * @param {number} height - Expected frame height in pixels.
 * @param {Object} [options={}] - Decode options `{ timestamp, frameIndex, fps, ffmpegPath }`.
 * @return {Uint8Array} Raw RGBA frame buffer of exact length `width * height * 4`.
 */
function decodeRawRGBAFrame( mediaPath, width, height, options = {} ) {

	const ffmpegPath = options.ffmpegPath || process.env.FFMPEG_PATH || 'ffmpeg';
	const expectedBytes = width * height * 4;
	const maxBuffer = Math.max( 64 * 1024 * 1024, expectedBytes * 2 );

	const runFfmpeg = ( args ) => {

		const res = spawnSync( ffmpegPath, args, { maxBuffer } );

		if ( res.error ) {

			throw new Error( `Failed to spawn "${ ffmpegPath }": ${ res.error.message }` );

		}

		if ( res.status !== 0 ) {

			const stderrText = res.stderr ? res.stderr.toString( 'utf8' ).trim() : '';
			throw new Error( `ffmpeg decode failed (exit ${ res.status }): ${ stderrText }` );

		}

		return res.stdout;

	};

	const baseFlags = [ '-hide_banner', '-loglevel', 'error' ];
	const outFlags = [ '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1' ];

	if ( options.timestamp === undefined || options.timestamp <= 0 ) {

		const buf = runFfmpeg( [ ...baseFlags, '-i', mediaPath, ...outFlags ] );

		if ( ! buf || buf.length < expectedBytes ) {

			throw new Error( `ffmpeg decoded ${ buf ? buf.length : 0 } bytes, expected ${ expectedBytes } (${ width }x${ height } RGBA) for "${ mediaPath }".` );

		}

		return new Uint8Array( buf.buffer, buf.byteOffset, expectedBytes );

	}

	// Fast input seek first
	const tsStr = options.timestamp.toFixed( 6 );
	let buf = runFfmpeg( [ ...baseFlags, '-ss', tsStr, '-i', mediaPath, ...outFlags ] );

	// Fallback if input seek overshot EOF on the final frame due to timescale rounding
	if ( ! buf || buf.length < expectedBytes ) {

		const frameStep = 1 / Math.max( options.fps || 24, 1 );
		const nudgedTs = Math.max( 0, options.timestamp - frameStep ).toFixed( 6 );
		buf = runFfmpeg( [ ...baseFlags, '-ss', nudgedTs, '-i', mediaPath, ...outFlags ] );

	}

	if ( ! buf || buf.length < expectedBytes ) {

		buf = runFfmpeg( [ ...baseFlags, '-i', mediaPath, ...outFlags ] );

	}

	if ( ! buf || buf.length < expectedBytes ) {

		throw new Error( `ffmpeg decoded ${ buf ? buf.length : 0 } bytes at t=${ tsStr }s, expected ${ expectedBytes } (${ width }x${ height } RGBA) for "${ mediaPath }".` );

	}

	return new Uint8Array( buf.buffer, buf.byteOffset, expectedBytes );

}

/**
 * Writes an RGBA pixel buffer to a PNG file via `ffmpeg`.
 *
 * @param {Uint8ClampedArray|Uint8Array} rgba - Raw RGBA pixels.
 * @param {number} width - Image width in pixels.
 * @param {number} height - Image height in pixels.
 * @param {string} outputPath - Destination PNG path.
 * @param {string} [ffmpegPath] - Optional ffmpeg binary path.
 */
function writeRGBAPng( rgba, width, height, outputPath, ffmpegPath ) {

	const bin = ffmpegPath || process.env.FFMPEG_PATH || 'ffmpeg';
	const absOut = path.resolve( outputPath );
	mkdirSync( path.dirname( absOut ), { recursive: true } );

	const inputBuf = Buffer.from( rgba.buffer, rgba.byteOffset, rgba.byteLength );
	const res = spawnSync( bin, [
		'-hide_banner',
		'-loglevel', 'error',
		'-y',
		'-f', 'rawvideo',
		'-pix_fmt', 'rgba',
		'-s', `${ width }x${ height }`,
		'-i', 'pipe:0',
		'-frames:v', '1',
		absOut
	], { input: inputBuf } );

	if ( res.error ) {

		throw new Error( `Failed to spawn "${ bin }": ${ res.error.message }` );

	}

	if ( res.status !== 0 ) {

		const stderrText = res.stderr ? res.stderr.toString( 'utf8' ).trim() : '';
		throw new Error( `ffmpeg PNG encode failed (exit ${ res.status }): ${ stderrText }` );

	}

}

/**
 * Computes evenly spaced sample `{ frameIndex, timestamp }` targets across a video stream.
 *
 * @param {number} sampleFrames - Requested number of samples.
 * @param {number} frameCount - Total probed frame count (may be `0`).
 * @param {number} duration - Total probed duration in seconds.
 * @param {number} fps - Probed frames per second.
 * @return {Array<{ frameIndex: number, timestamp: number }>} Ordered sample points.
 */
function buildSamplePlan( sampleFrames, frameCount, duration, fps ) {

	if ( sampleFrames <= 0 ) return [];

	const plan = [];

	if ( frameCount > 0 && fps > 0 ) {

		const count = Math.min( sampleFrames, frameCount );

		if ( count === 1 ) {

			const frameIndex = Math.floor( ( frameCount - 1 ) * 0.5 );
			plan.push( { frameIndex, timestamp: frameIndex / fps } );
			return plan;

		}

		for ( let k = 0; k < count; k ++ ) {

			const frameIndex = Math.round( ( k / ( count - 1 ) ) * ( frameCount - 1 ) );
			plan.push( { frameIndex, timestamp: frameIndex / fps } );

		}

		return plan;

	}

	if ( duration > 0 ) {

		const count = sampleFrames;
		const safeMaxTime = fps > 0 ? Math.max( 0, duration - ( 1 / fps ) ) : duration * 0.95;

		for ( let k = 0; k < count; k ++ ) {

			const frac = count === 1 ? 0.5 : k / ( count - 1 );
			const timestamp = frac * safeMaxTime;
			const frameIndex = fps > 0 ? Math.round( timestamp * fps ) : k;
			plan.push( { frameIndex, timestamp } );

		}

		return plan;

	}

	plan.push( { frameIndex: 0, timestamp: 0 } );
	return plan;

}

/**
 * Runs the `check` subcommand on a media file.
 *
 * @param {string} mediaPath - Path to video/media file.
 * @return {number} Exit code (`0` on pass, `1` on failure).
 */
function runCheck( mediaPath ) {

	const minFps = parseNumericOpt( '--min-fps', 24, { min: 0 } );
	const requireBt709 = hasFlag( '--require-bt709' );
	const requireAudio = hasFlag( '--require-audio' );
	const sampleFrames = parseNumericOpt( '--sample-frames', 5, { min: 0, integer: true } );
	const maxClippedHigh = parseNumericOpt( '--max-clipped', 0.15, { min: 0 } );
	const maxCrushedLow = parseNumericOpt( '--max-crushed', 0.35, { min: 0 } );
	const jsonMode = hasFlag( '--json' );

	const absPath = path.resolve( mediaPath );
	const warnings = [];
	const failures = [];

	if ( ! existsSync( absPath ) ) {

		failures.push( `Media file not found: ${ absPath }` );

		if ( jsonMode ) {

			console.log( JSON.stringify( { command: 'check', mediaPath: absPath, passed: false, warnings, failures }, null, 2 ) );

		} else {

			console.error( `FAIL [check] ${ absPath }\n  - ${ failures[ 0 ] }` );

		}

		return 1;

	}

	const probe = probeMedia( absPath );
	const streams = Array.isArray( probe.raw && probe.raw.streams ) ? probe.raw.streams : [];
	const videoStream = streams.find( ( s ) => s && s.codec_type === 'video' ) || null;
	const audioStream = streams.find( ( s ) => s && s.codec_type === 'audio' ) || null;

	const pixFmt = videoStream && typeof videoStream.pix_fmt === 'string' ? videoStream.pix_fmt : null;
	const colorPrimaries = videoStream && typeof videoStream.color_primaries === 'string' ? videoStream.color_primaries : null;
	const colorTransfer = videoStream && typeof videoStream.color_transfer === 'string' ? videoStream.color_transfer : null;
	const colorSpace = videoStream && typeof videoStream.color_space === 'string' ? videoStream.color_space : null;
	const colorRange = videoStream && typeof videoStream.color_range === 'string' ? videoStream.color_range : null;

	const mediaInfo = {
		path: absPath,
		videoCodec: probe.videoCodec,
		pixelFormat: pixFmt,
		colorPrimaries,
		colorTransfer,
		colorSpace,
		colorRange,
		width: probe.width,
		height: probe.height,
		fps: probe.fps,
		duration: probe.duration,
		frameCount: probe.frameCount,
		hasAudio: audioStream !== null,
		audioCodec: probe.audioCodec,
		audioChannels: audioStream ? Number( audioStream.channels ) || 0 : 0,
		audioSampleRate: audioStream ? Number( audioStream.sample_rate ) || 0 : 0
	};

	if ( ! videoStream || ! probe.videoCodec || probe.width <= 0 || probe.height <= 0 ) {

		failures.push( 'No valid video stream found.' );

	}

	if ( probe.frameCount <= 0 && probe.duration <= 0 ) {

		failures.push( 'Media has zero duration and zero frames.' );

	}

	if ( videoStream && probe.fps < minFps - 1e-6 ) {

		failures.push( `Framerate ${ probe.fps.toFixed( 3 ) } fps is below minimum ${ minFps } fps.` );

	}

	const isBt709 = colorPrimaries === 'bt709' && colorSpace === 'bt709' && colorTransfer === 'bt709';

	if ( requireBt709 && ! isBt709 ) {

		failures.push(
			`BT.709 color tags required but found primaries=${ colorPrimaries || 'unknown' }, transfer=${ colorTransfer || 'unknown' }, space=${ colorSpace || 'unknown' }.`
		);

	} else if ( videoStream && ! isBt709 ) {

		warnings.push(
			`Color metadata is not fully tagged BT.709 (primaries=${ colorPrimaries || 'unknown' }, transfer=${ colorTransfer || 'unknown' }, space=${ colorSpace || 'unknown' }).`
		);

	}

	if ( requireAudio && ! audioStream ) {

		failures.push( 'No audio stream found (--require-audio).' );

	}

	const frameReports = [];

	if ( videoStream && probe.width > 0 && probe.height > 0 && sampleFrames > 0 ) {

		const plan = buildSamplePlan( sampleFrames, probe.frameCount, probe.duration, probe.fps );

		for ( let i = 0; i < plan.length; i ++ ) {

			const sample = plan[ i ];
			const rgba = decodeRawRGBAFrame( absPath, probe.width, probe.height, {
				timestamp: sample.timestamp,
				frameIndex: sample.frameIndex,
				fps: probe.fps
			} );

			const qa = evaluateShotQA( rgba, probe.width, probe.height, {
				maxClippedHigh,
				maxCrushedLow
			} );

			const tag = `[frame ${ sample.frameIndex } @ ${ sample.timestamp.toFixed( 2 ) }s]`;

			for ( let j = 0; j < qa.failures.length; j ++ ) {

				failures.push( `${ tag } ${ qa.failures[ j ] }` );

			}

			for ( let j = 0; j < qa.warnings.length; j ++ ) {

				warnings.push( `${ tag } ${ qa.warnings[ j ] }` );

			}

			frameReports.push( {
				sampleIndex: i,
				frameIndex: sample.frameIndex,
				timestamp: sample.timestamp,
				passed: qa.passed,
				meanLuma: qa.blankCheck.meanLuma,
				stdLuma: qa.blankCheck.stdLuma,
				isBlank: qa.blankCheck.isBlank,
				isAllBlack: qa.blankCheck.isAllBlack,
				isAllWhite: qa.blankCheck.isAllWhite,
				isFlat: qa.blankCheck.isFlat,
				hasNonFinite: qa.blankCheck.hasNonFinite,
				clippedHighFraction: qa.scopes.summary.clippedHighFraction,
				crushedLowFraction: qa.scopes.summary.crushedLowFraction,
				dynamicRangeStops: qa.scopes.summary.dynamicRangeStops,
				contrastRatio: qa.scopes.summary.contrastRatio,
				meanSaturation: qa.scopes.summary.meanSaturation,
				maxSaturation: qa.scopes.summary.maxSaturation,
				warnings: qa.warnings,
				failures: qa.failures
			} );

		}

	}

	const passed = failures.length === 0;
	const report = {
		command: 'check',
		passed,
		media: mediaInfo,
		thresholds: {
			minFps,
			requireBt709,
			requireAudio,
			sampleFrames,
			maxClippedHigh,
			maxCrushedLow
		},
		frames: frameReports,
		warnings,
		failures
	};

	if ( jsonMode ) {

		console.log( JSON.stringify( report, null, 2 ) );

	} else {

		const status = passed ? 'PASS' : 'FAIL';
		const audioDesc = audioStream
			? `${ probe.audioCodec } (${ mediaInfo.audioChannels }ch @ ${ mediaInfo.audioSampleRate }Hz)`
			: 'none';
		const colorDesc = `primaries=${ colorPrimaries || 'unknown' } transfer=${ colorTransfer || 'unknown' } space=${ colorSpace || 'unknown' } range=${ colorRange || 'unknown' }`;

		console.log( `${ status } [check] ${ absPath }` );
		console.log( `  Video:  ${ probe.width }x${ probe.height } @ ${ probe.fps.toFixed( 2 ) } fps | codec=${ probe.videoCodec || 'none' } | pix_fmt=${ pixFmt || 'unknown' } | frames=${ probe.frameCount } (${ probe.duration.toFixed( 2 ) }s)` );
		console.log( `  Color:  ${ colorDesc }` );
		console.log( `  Audio:  ${ audioDesc }` );
		console.log( `  Frames: ${ frameReports.length } sampled` );

		for ( let i = 0; i < frameReports.length; i ++ ) {

			const f = frameReports[ i ];
			const fStatus = f.passed ? 'OK  ' : 'FAIL';
			console.log(
				`    [${ fStatus }] #${ f.frameIndex } (${ f.timestamp.toFixed( 2 ) }s) ` +
				`luma=${ f.meanLuma.toFixed( 3 ) }±${ f.stdLuma.toFixed( 3 ) } ` +
				`DR=${ f.dynamicRangeStops.toFixed( 2 ) }EV ` +
				`clip=${ ( f.clippedHighFraction * 100 ).toFixed( 1 ) }% ` +
				`crush=${ ( f.crushedLowFraction * 100 ).toFixed( 1 ) }% ` +
				`sat=${ ( f.meanSaturation * 100 ).toFixed( 1 ) }%`
			);

		}

		if ( warnings.length > 0 ) {

			console.log( `  Warnings (${ warnings.length }):` );

			for ( let i = 0; i < warnings.length; i ++ ) {

				console.log( `    - ${ warnings[ i ] }` );

			}

		}

		if ( failures.length > 0 ) {

			console.log( `  Failures (${ failures.length }):` );

			for ( let i = 0; i < failures.length; i ++ ) {

				console.log( `    - ${ failures[ i ] }` );

			}

		}

	}

	return passed ? 0 : 1;

}

/**
 * Runs the `compare` subcommand on two image files.
 *
 * @param {string} imageAPath - Path to reference/first image.
 * @param {string} imageBPath - Path to candidate/second image.
 * @return {number} Exit code (`0` on pass, `1` on failure).
 */
function runCompare( imageAPath, imageBPath ) {

	const minPsnr = parseNumericOpt( '--min-psnr', 38, { min: 0 } );
	const minSsim = parseNumericOpt( '--min-ssim', 0.96 );
	const diffPath = getOpt( '--diff', undefined );
	const gain = parseNumericOpt( '--gain', 6.0, { min: 0.0001 } );
	const jsonMode = hasFlag( '--json' );

	const absA = path.resolve( imageAPath );
	const absB = path.resolve( imageBPath );
	const failures = [];

	if ( ! existsSync( absA ) ) failures.push( `Image A not found: ${ absA }` );
	if ( ! existsSync( absB ) ) failures.push( `Image B not found: ${ absB }` );

	if ( failures.length > 0 ) {

		if ( jsonMode ) {

			console.log( JSON.stringify( { command: 'compare', imageA: absA, imageB: absB, passed: false, failures }, null, 2 ) );

		} else {

			console.error( `FAIL [compare]\n  - ${ failures.join( '\n  - ' ) }` );

		}

		return 1;

	}

	const probeA = probeMedia( absA );
	const probeB = probeMedia( absB );

	if ( probeA.width <= 0 || probeA.height <= 0 ) {

		failures.push( `Image A has invalid dimensions (${ probeA.width }x${ probeA.height }).` );

	}

	if ( probeB.width <= 0 || probeB.height <= 0 ) {

		failures.push( `Image B has invalid dimensions (${ probeB.width }x${ probeB.height }).` );

	}

	if ( failures.length === 0 && ( probeA.width !== probeB.width || probeA.height !== probeB.height ) ) {

		failures.push( `Image dimension mismatch: ${ probeA.width }x${ probeA.height } vs ${ probeB.width }x${ probeB.height }.` );

	}

	if ( failures.length > 0 ) {

		if ( jsonMode ) {

			console.log( JSON.stringify( { command: 'compare', imageA: absA, imageB: absB, passed: false, failures }, null, 2 ) );

		} else {

			console.error( `FAIL [compare] ${ absA } vs ${ absB }\n  - ${ failures.join( '\n  - ' ) }` );

		}

		return 1;

	}

	const width = probeA.width;
	const height = probeA.height;

	const rgbaA = decodeRawRGBAFrame( absA, width, height );
	const rgbaB = decodeRawRGBAFrame( absB, width, height );

	const mse = computeMSE( rgbaA, rgbaB );
	const psnr = computePSNR( rgbaA, rgbaB );
	const ssimRes = computeSSIM( rgbaA, rgbaB, width, height );
	const maeRes = computeMAE( rgbaA, rgbaB );
	const identical = mse === 0;

	let resolvedDiffPath = null;

	if ( diffPath ) {

		const heatmap = computeDiffHeatmapRGBA( rgbaA, rgbaB, width, height, { gain } );
		resolvedDiffPath = path.resolve( diffPath );
		writeRGBAPng( heatmap, width, height, resolvedDiffPath );

	}

	if ( Number.isNaN( psnr ) || psnr < minPsnr ) {

		const psnrStr = Number.isFinite( psnr ) ? psnr.toFixed( 2 ) : String( psnr );
		failures.push( `PSNR ${ psnrStr } dB is below minimum ${ minPsnr } dB.` );

	}

	if ( Number.isNaN( ssimRes.ssim ) || ssimRes.ssim < minSsim ) {

		const ssimStr = Number.isFinite( ssimRes.ssim ) ? ssimRes.ssim.toFixed( 4 ) : String( ssimRes.ssim );
		failures.push( `SSIM ${ ssimStr } is below minimum ${ minSsim }.` );

	}

	const passed = failures.length === 0;
	const report = {
		command: 'compare',
		passed,
		identical,
		imageA: absA,
		imageB: absB,
		width,
		height,
		mse,
		psnr: Number.isFinite( psnr ) ? psnr : null,
		psnrDisplay: psnr === Infinity ? 'Infinity' : ( Number.isFinite( psnr ) ? psnr.toFixed( 2 ) : 'NaN' ),
		ssim: ssimRes.ssim,
		minBlockSSIM: ssimRes.minBlockSSIM,
		blocksEvaluated: ssimRes.blocksEvaluated,
		mae: maeRes.mae,
		maxAbsDiff: maeRes.maxAbsDiff,
		changedPixelFraction: maeRes.changedPixelFraction,
		changedPixels: maeRes.changedPixels,
		pixelCount: maeRes.pixelCount,
		diffPath: resolvedDiffPath,
		thresholds: {
			minPsnr,
			minSsim
		},
		failures
	};

	if ( jsonMode ) {

		console.log( JSON.stringify( report, null, 2 ) );

	} else {

		const status = passed ? 'PASS' : 'FAIL';
		const psnrLabel = psnr === Infinity ? 'Infinity dB (identical)' : `${ psnr.toFixed( 2 ) } dB`;

		console.log( `${ status } [compare] ${ width }x${ height }` );
		console.log( `  A:       ${ absA }` );
		console.log( `  B:       ${ absB }` );
		console.log( `  PSNR:    ${ psnrLabel } (min ${ minPsnr } dB)` );
		console.log( `  SSIM:    ${ ssimRes.ssim.toFixed( 5 ) } (min block ${ ssimRes.minBlockSSIM.toFixed( 5 ) }, min ${ minSsim })` );
		console.log( `  MAE:     ${ maeRes.mae.toFixed( 3 ) } / 255 | maxDiff=${ maeRes.maxAbsDiff } | changed=${ ( maeRes.changedPixelFraction * 100 ).toFixed( 2 ) }%` );

		if ( resolvedDiffPath ) {

			console.log( `  Heatmap: ${ resolvedDiffPath }` );

		}

		if ( failures.length > 0 ) {

			console.log( `  Failures (${ failures.length }):` );

			for ( let i = 0; i < failures.length; i ++ ) {

				console.log( `    - ${ failures[ i ] }` );

			}

		}

	}

	return passed ? 0 : 1;

}

function runPreflight( targetInput ) {

	const jsonOut = hasFlag( '--json' );
	const targetProfile = getOpt( '--target', 'STUDIO_PORTRAIT' );
	const minScore = parseNumericOpt( '--min-score', 55, { min: 0 } );
	const htmlPath = getOpt( '--html', undefined );

	const imageFiles = [];
	const parts = String( targetInput ).split( ',' ).map( ( s ) => s.trim() ).filter( Boolean );

	for ( let i = 0; i < parts.length; i ++ ) {

		const abs = path.resolve( parts[ i ] );

		if ( ! existsSync( abs ) ) {

			throw new Error( `Preflight target not found: ${ abs }` );

		}

		const st = statSync( abs );

		if ( st.isDirectory() ) {

			const entries = readdirSync( abs )
				.filter( ( f ) => /\.(png|jpe?g|webp)$/i.test( f ) )
				.sort();

			for ( let j = 0; j < entries.length; j ++ ) {

				imageFiles.push( path.join( abs, entries[ j ] ) );

			}

		} else {

			imageFiles.push( abs );

		}

	}

	if ( imageFiles.length === 0 ) {

		throw new Error( `No PNG/JPEG still images found in "${ targetInput }".` );

	}

	const shotFrames = [];

	for ( let i = 0; i < imageFiles.length; i ++ ) {

		const imgPath = imageFiles[ i ];
		const info = probeMedia( imgPath );
		const rgba = decodeRawRGBAFrame( imgPath, info.width, info.height );
		let dataUrl = null;

		if ( htmlPath ) {

			const ext = path.extname( imgPath ).toLowerCase();
			const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/png';
			dataUrl = `data:${ mime };base64,${ readFileSync( imgPath ).toString( 'base64' ) }`;

		}

		shotFrames.push( {
			shotId: path.basename( imgPath, path.extname( imgPath ) ),
			frameIndex: i,
			rgba,
			width: info.width,
			height: info.height,
			dataUrl
		} );

	}

	const report = evaluatePreflightShots( shotFrames, {
		target: targetProfile,
		minScore
	} );

	if ( htmlPath ) {

		const absHtml = path.resolve( htmlPath );
		mkdirSync( path.dirname( absHtml ), { recursive: true } );
		writeFileSync( absHtml, formatPreflightHTMLReport( report, { title: `Rusty3JS Pre-Flight QA — ${ path.basename( targetInput ) }` } ), 'utf8' );

	}

	if ( jsonOut ) {

		const clean = Object.assign( {}, report, {
			shots: report.shots.map( ( s ) => Object.assign( {}, s, { dataUrl: undefined } ) )
		} );
		console.log( JSON.stringify( clean, null, 2 ) );

	} else {

		console.log( formatPreflightConsoleTable( report ) );
		if ( htmlPath ) console.log( `  HTML Contact Sheet: ${ path.resolve( htmlPath ) }` );

	}

	return report.passed ? 0 : 1;

}

function runRegress( baselineDir, candidateDir ) {

	const jsonOut = hasFlag( '--json' );
	const minPSNR = parseNumericOpt( '--min-psnr', DEFAULT_REGRESSION_THRESHOLDS.minPSNR, { min: 0 } );
	const minSSIM = parseNumericOpt( '--min-ssim', DEFAULT_REGRESSION_THRESHOLDS.minSSIM );
	const maxMAE = parseNumericOpt( '--max-mae', DEFAULT_REGRESSION_THRESHOLDS.maxMAE, { min: 0 } );
	const diffDir = getOpt( '--diff-dir', undefined );
	const htmlPath = getOpt( '--html', undefined );

	const absBase = path.resolve( baselineDir );
	const absCand = path.resolve( candidateDir );

	if ( ! existsSync( absBase ) ) throw new Error( `Baseline directory not found: ${ absBase }` );
	if ( ! existsSync( absCand ) ) throw new Error( `Candidate directory not found: ${ absCand }` );

	const baseFiles = readdirSync( absBase ).filter( ( f ) => /\.(png|jpe?g|webp)$/i.test( f ) ).sort();
	if ( baseFiles.length === 0 ) throw new Error( `No baseline images found in "${ absBase }".` );

	const pairs = [];

	for ( let i = 0; i < baseFiles.length; i ++ ) {

		const file = baseFiles[ i ];
		const bPath = path.join( absBase, file );
		const cPath = path.join( absCand, file );

		if ( ! existsSync( cPath ) ) {

			throw new Error( `Missing candidate image "${ file }" in "${ absCand }".` );

		}

		const bInfo = probeMedia( bPath );
		const cInfo = probeMedia( cPath );
		const bRGBA = decodeRawRGBAFrame( bPath, bInfo.width, bInfo.height );
		const cRGBA = decodeRawRGBAFrame( cPath, cInfo.width, cInfo.height );

		let baseDataUrl = null;
		let candDataUrl = null;

		if ( htmlPath ) {

			const ext = path.extname( file ).toLowerCase();
			const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/png';
			baseDataUrl = `data:${ mime };base64,${ readFileSync( bPath ).toString( 'base64' ) }`;
			candDataUrl = `data:${ mime };base64,${ readFileSync( cPath ).toString( 'base64' ) }`;

		}

		pairs.push( {
			name: file,
			baseline: { name: file, rgba: bRGBA, width: bInfo.width, height: bInfo.height, dataUrl: baseDataUrl },
			candidate: { name: file, rgba: cRGBA, width: cInfo.width, height: cInfo.height, dataUrl: candDataUrl }
		} );

	}

	const report = evaluateVisualRegressionSuite( pairs, { minPSNR, minSSIM, maxMAE } );

	if ( diffDir ) {

		const absDiff = path.resolve( diffDir );
		mkdirSync( absDiff, { recursive: true } );

		for ( let i = 0; i < report.results.length; i ++ ) {

			const r = report.results[ i ];
			if ( r.diffHeatmapRGBA && r.width > 0 && r.height > 0 ) {

				const outPng = path.join( absDiff, `${ path.basename( r.name, path.extname( r.name ) ) }_diff.png` );
				writeRGBAPng( r.diffHeatmapRGBA, r.width, r.height, outPng );

			}

		}

	}

	if ( htmlPath ) {

		const absHtml = path.resolve( htmlPath );
		mkdirSync( path.dirname( absHtml ), { recursive: true } );
		writeFileSync( absHtml, formatRegressionHTMLReport( report, { title: `Rusty3JS Visual Regression — ${ path.basename( absCand ) }` } ), 'utf8' );

	}

	if ( jsonOut ) {

		const clean = Object.assign( {}, report, {
			results: report.results.map( ( r ) => Object.assign( {}, r, {
				diffHeatmapRGBA: undefined,
				baselineDataUrl: undefined,
				candidateDataUrl: undefined
			} ) )
		} );
		console.log( JSON.stringify( clean, null, 2 ) );

	} else {

		console.log( formatRegressionConsoleTable( report ) );
		if ( htmlPath ) console.log( `  HTML Diff Report: ${ path.resolve( htmlPath ) }` );

	}

	return report.passed ? 0 : 1;

}

// Validate CLI subcommand and positional arguments
if ( mode === 'check' || mode === 'preflight' ) {

	if ( ! argv[ 1 ] || argv[ 1 ].startsWith( '--' ) ) {

		console.error( USAGE );
		process.exit( 2 );

	}

} else if ( mode === 'compare' || mode === 'regress' ) {

	if ( ! argv[ 1 ] || ! argv[ 2 ] || argv[ 1 ].startsWith( '--' ) || argv[ 2 ].startsWith( '--' ) ) {

		console.error( USAGE );
		process.exit( 2 );

	}

} else {

	console.error( USAGE );
	process.exit( 2 );

}

try {

	const exitCode = mode === 'check'
		? runCheck( argv[ 1 ] )
		: ( mode === 'preflight'
			? runPreflight( argv[ 1 ] )
			: ( mode === 'regress' ? runRegress( argv[ 1 ], argv[ 2 ] ) : runCompare( argv[ 1 ], argv[ 2 ] ) ) );

	process.exit( exitCode );

} catch ( err ) {

	if ( hasFlag( '--json' ) ) {

		console.log( JSON.stringify( {
			command: mode,
			passed: false,
			failures: [ err && err.message ? err.message : String( err ) ]
		}, null, 2 ) );

	} else {

		console.error( err && err.stack ? err.stack : String( err ) );

	}

	process.exit( 1 );

}
