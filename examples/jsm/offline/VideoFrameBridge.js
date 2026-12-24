/**
 * Node-Only Frame-Exact Existing Video & Audio Bridge for Rusty3JS v0.6.0.
 *
 * Enables taking ANY existing AI-generated video clip (`.mp4`, `.mov`, `.webm`) and song
 * (`.mp3`, `.wav`, `.m4a`, `.flac`) into Rusty3JS with zero HTML `<video>` seek drift:
 * - `probeMedia( filePath )` — Reads exact resolution, fps, duration, and audio presence via `ffprobe`
 * - `extractAudioToWav( inputPath, outWavPath )` — Converts any song or video audio track to clean
 *   44.1 kHz PCM WAV for Rust/WASM `BeatGridAnalyzer` + `AudioReactiveDriver`
 * - `extractVideoFrames( inputPath, outDir )` — Extracts deterministic numbered JPEG/PNG frames via FFmpeg
 * - `createVideoClipServer( clipDirs )` — Serves frame-exact `/clips/<id>/<frame>.jpg` over localhost HTTP
 *   so headless Chrome renders beat-locked video edits with bit-exact frame timing!
 *
 * @module VideoFrameBridge
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
	CameraMotionTrack,
	extractScenePalette,
	extractSubjectMatte,
	trackFrameMotion
} from '../scene/VideoMotionTracker.js';

const MATTE_BATCH = 256; // mattes that are encoded together

/**
 * Probes any video or audio file via `ffprobe` and returns structured media metadata.
 *
 * @param {string} filePath - Path to video or audio file.
 * @param {Object} [options={}] - `{ ffprobePath = 'ffprobe' }`.
 * @return {{
 *   filePath: string,
 *   width: number,
 *   height: number,
 *   fps: number,
 *   duration: number,
 *   frameCount: number,
 *   hasVideo: boolean,
 *   hasAudio: boolean
 * }} Probed media metadata.
 */
export function probeMedia( filePath, options = {} ) {

	const ffprobe = ( options && options.ffprobePath ) || 'ffprobe';
	const res = spawnSync(
		ffprobe,
		[ '-v', 'error', '-show_streams', '-show_format', '-print_format', 'json', filePath ],
		{ encoding: 'utf8' }
	);

	if ( res.status !== 0 ) {

		throw new Error( `VideoFrameBridge.probeMedia failed for "${ filePath }": ${ res.stderr || res.error?.message || 'ffprobe error' }` );

	}

	const parsed = JSON.parse( res.stdout );
	const streams = Array.isArray( parsed.streams ) ? parsed.streams : [];
	const vStream = streams.find( ( s ) => s.codec_type === 'video' ) || null;
	const aStream = streams.find( ( s ) => s.codec_type === 'audio' ) || null;

	let fps = 30;

	if ( vStream ) {

		const rateStr = vStream.avg_frame_rate && vStream.avg_frame_rate !== '0/0'
			? vStream.avg_frame_rate
			: ( vStream.r_frame_rate || '30/1' );
		const [ num, den ] = String( rateStr ).split( '/' ).map( Number );
		if ( Number.isFinite( num ) && Number.isFinite( den ) && den > 0 ) fps = num / den;

	}

	const duration = Number( ( vStream && vStream.duration ) || ( parsed.format && parsed.format.duration ) || 0 ) || 0;
	const width = vStream ? ( Number( vStream.width ) || 0 ) : 0;
	const height = vStream ? ( Number( vStream.height ) || 0 ) : 0;
	const frameCount = vStream && Number( vStream.nb_frames ) > 0
		? Number( vStream.nb_frames )
		: Math.max( 1, Math.round( duration * fps ) );

	return {
		filePath,
		width,
		height,
		fps,
		duration,
		frameCount,
		hasVideo: vStream !== null,
		hasAudio: aStream !== null
	};

}

/**
 * Extracts and normalizes any audio or video file's soundtrack into a clean PCM16 WAV file
 * ready for Rust/WASM `analyzeBeatGrid()` and `AudioReactiveDriver.fromWavBuffer()`.
 *
 * @param {string} inputPath - Input `.mp3`, `.wav`, `.m4a`, `.flac`, or `.mp4` path.
 * @param {string} outWavPath - Destination `.wav` file path.
 * @param {Object} [options={}] - `{ sampleRate = 44100, channels = 1, ffmpegPath = 'ffmpeg' }`.
 * @return {{ wavPath: string, sampleRate: number, channels: number, bytes: number }} Extraction summary.
 */
export function extractAudioToWav( inputPath, outWavPath, options = {} ) {

	const opts = options || {};
	const ffmpeg = opts.ffmpegPath || 'ffmpeg';
	const sampleRate = Math.max( 8000, Math.floor( opts.sampleRate || 44100 ) );
	const channels = opts.channels === 2 ? 2 : 1;

	fs.mkdirSync( path.dirname( path.resolve( outWavPath ) ), { recursive: true } );

	const res = spawnSync(
		ffmpeg,
		[
			'-y',
			'-v', 'error',
			'-i', inputPath,
			'-vn',
			'-acodec', 'pcm_s16le',
			'-ar', String( sampleRate ),
			'-ac', String( channels ),
			outWavPath
		],
		{ encoding: 'utf8' }
	);

	if ( res.status !== 0 ) {

		throw new Error( `VideoFrameBridge.extractAudioToWav failed: ${ res.stderr || res.error?.message || 'ffmpeg error' }` );

	}

	const stat = fs.statSync( outWavPath );
	return { wavPath: outWavPath, sampleRate, channels, bytes: stat.size };

}

/**
 * Extracts deterministic 0-indexed frame files (`000000.jpg`, `000001.jpg`, ...) from an existing video
 * using FFmpeg so offline browser rendering gets exact frame accuracy with zero `<video>` drift.
 *
 * @param {string} inputPath - Path to existing `.mp4` / `.mov` / `.webm` video.
 * @param {string} outDir - Output directory for numbered frames.
 * @param {Object} [options={}] - `{ fps = 30, width = null, height = null, format = 'jpg', quality = 3, maxSeconds = null, ffmpegPath = 'ffmpeg' }`.
 * @return {{ outDir: string, format: string, fps: number, frameCount: number, pattern: string }} Extraction metadata.
 */
export function extractVideoFrames( inputPath, outDir, options = {} ) {

	const opts = options || {};
	const ffmpeg = opts.ffmpegPath || 'ffmpeg';
	const fps = Math.max( 1, Number( opts.fps ) || 30 );
	const format = opts.format === 'png' ? 'png' : 'jpg';
	const quality = Math.min( 31, Math.max( 1, Math.floor( opts.quality || 3 ) ) );

	fs.mkdirSync( outDir, { recursive: true } );

	const vfParts = [ `fps=${ fps }` ];

	if ( opts.width && opts.height ) {

		vfParts.push( `scale=${ Math.floor( opts.width ) }:${ Math.floor( opts.height ) }:force_original_aspect_ratio=increase,crop=${ Math.floor( opts.width ) }:${ Math.floor( opts.height ) }` );

	} else if ( opts.width ) {

		vfParts.push( `scale=${ Math.floor( opts.width ) }:-2` );

	}

	const args = [ '-y', '-v', 'error', '-i', inputPath ];

	if ( opts.maxSeconds !== undefined && opts.maxSeconds !== null && Number( opts.maxSeconds ) > 0 ) {

		args.push( '-t', String( Number( opts.maxSeconds ) ) );

	}

	args.push( '-vf', vfParts.join( ',' ), '-start_number', '0' );
	if ( format === 'jpg' ) args.push( '-q:v', String( quality ) );
	args.push( path.join( outDir, `%06d.${ format }` ) );

	const res = spawnSync( ffmpeg, args, { encoding: 'utf8' } );

	if ( res.status !== 0 ) {

		throw new Error( `VideoFrameBridge.extractVideoFrames failed for "${ inputPath }": ${ res.stderr || res.error?.message || 'ffmpeg error' }` );

	}

	const files = fs.readdirSync( outDir ).filter( ( f ) => f.endsWith( `.${ format }` ) );
	return {
		outDir,
		format,
		fps,
		frameCount: files.length,
		pattern: `%06d.${ format }`
	};

}

/**
 * Starts a tiny zero-dependency local HTTP server exposing extracted frame sequences at
 * `/clips/<clipId>/<frameIndex>.<ext>` for deterministic browser texture loading.
 *
 * @param {Object<string, { dir: string, format?: string }>} clipMap - Map of `clipId -> { dir, format }`.
 * @param {Object} [options={}] - `{ host = '127.0.0.1', port = 0 }`.
 * @return {Promise<{ url: string, port: number, close: Function }>} Running local clip server handle.
 */
export function createVideoClipServer( clipMap, options = {} ) {

	const host = ( options && options.host ) || '127.0.0.1';
	const port = ( options && options.port ) || 0;

	return new Promise( ( resolve, reject ) => {

		const server = http.createServer( ( req, res ) => {

			res.setHeader( 'Access-Control-Allow-Origin', '*' );
			res.setHeader( 'Cache-Control', 'public, max-age=3600' );

			const cleanUrl = ( req.url || '/' ).split( '?' )[ 0 ];
			const m = /^\/clips\/([^/]+)\/(\d+)\.(jpg|jpeg|png)$/i.exec( cleanUrl );

			if ( ! m ) {

				res.writeHead( 404 );
				res.end( 'Not found' );
				return;

			}

			const clipId = decodeURIComponent( m[ 1 ] );
			const frameIdx = Math.max( 0, parseInt( m[ 2 ], 10 ) );
			const entry = clipMap && clipMap[ clipId ];

			if ( ! entry || ! entry.dir ) {

				res.writeHead( 404 );
				res.end( 'Unknown clip' );
				return;

			}

			const ext = entry.format === 'png' ? 'png' : 'jpg';
			const padded = String( frameIdx ).padStart( 6, '0' );
			const filePath = path.join( entry.dir, `${ padded }.${ ext }` );

			if ( ! fs.existsSync( filePath ) ) {

				res.writeHead( 404 );
				res.end( 'Frame out of range' );
				return;

			}

			res.writeHead( 200, { 'Content-Type': ext === 'png' ? 'image/png' : 'image/jpeg' } );
			fs.createReadStream( filePath ).pipe( res );

		} );

		server.on( 'error', reject );
		server.listen( port, host, () => {

			const addr = server.address();
			const actualPort = typeof addr === 'object' && addr ? addr.port : port;
			resolve( {
				url: `http://${ host }:${ actualPort }`,
				port: actualPort,
				close: () => new Promise( ( done ) => server.close( () => done() ) )
			} );

		} );

	} );

}

/**
 * Decodes a video and calls a function for each frame. The frames go through a temporary file and are read one by one,
 * so that long videos need no more memory than short ones.
 *
 * @private
 * @param {string} ffmpeg - Path to the ffmpeg binary.
 * @param {Array<string>} args - Options for ffmpeg, with the input and the size of the frames.
 * @param {number} frameBytes - The bytes of an RGBA frame.
 * @param {Function} onFrame - Called with the pixels of a frame, those of the frame before (`null` for the first one) and
 * its number. The arrays are used again for the next frames.
 * @return {number} The number of frames.
 */
function _forEachFrame( ffmpeg, args, frameBytes, onFrame ) {

	const dir = fs.mkdtempSync( path.join( os.tmpdir(), 'rusty3js-frames-' ) );

	try {

		const rawPath = path.join( dir, 'frames.raw' );
		const res = spawnSync( ffmpeg, [ ...args, '-f', 'rawvideo', '-pix_fmt', 'rgba', rawPath ], { encoding: 'utf8' } );
		if ( res.status !== 0 ) throw new Error( res.stderr || res.error?.message || 'ffmpeg error' );

		const file = fs.openSync( rawPath, 'r' );

		try {

			const frameCount = Math.floor( fs.fstatSync( file ).size / frameBytes );
			let current = new Uint8Array( frameBytes );
			let previous = new Uint8Array( frameBytes );

			for ( let i = 0; i < frameCount; i ++ ) {

				[ current, previous ] = [ previous, current ];
				fs.readSync( file, current, 0, frameBytes, i * frameBytes );
				onFrame( current, i > 0 ? previous : null, i );

			}

			return frameCount;

		} finally {

			fs.closeSync( file );

		}

	} finally {

		fs.rmSync( dir, { recursive: true, force: true } );

	}

}

/**
 * Decodes an existing video clip into small raw RGBA frames via FFmpeg and runs
 * Rust/WASM Pyramidal Lucas-Kanade optical-flow + RANSAC camera motion tracking across
 * every frame pair in one fast pass.
 *
 * @param {string} inputPath - Path to existing `.mp4` / `.mov` / `.webm` video.
 * @param {Object} [options={}] - `{ fps = 30, trackWidth = 256, trackHeight = 144, maxFeatures = 96, maxSeconds = null, smoothing = 0.45, ffmpegPath = 'ffmpeg' }`.
 * @return {CameraMotionTrack} Cumulative tracked camera trajectory ready for `DiegeticLyric3D`.
 */
export function trackVideoFileCamera( inputPath, options = {} ) {

	const opts = options || {};
	const ffmpeg = opts.ffmpegPath || 'ffmpeg';
	const fps = Math.max( 1, Number( opts.fps ) || 30 );
	const w = Math.max( 64, Math.floor( opts.trackWidth || 256 ) );
	const h = Math.max( 64, Math.floor( opts.trackHeight || 144 ) );
	const maxFeatures = Math.max( 16, Math.min( 192, Math.floor( opts.maxFeatures || 96 ) ) );

	const args = [ '-v', 'error', '-i', inputPath ];

	if ( opts.maxSeconds !== undefined && opts.maxSeconds !== null && Number( opts.maxSeconds ) > 0 ) {

		args.push( '-t', String( Number( opts.maxSeconds ) ) );

	}

	args.push( '-vf', `fps=${ fps },scale=${ w }:${ h }:flags=bilinear` );

	const deltas = [];
	let backend = 'js';

	try {

		_forEachFrame( ffmpeg, args, w * h * 4, ( curr, prev ) => {

			if ( prev === null ) return;

			const d = trackFrameMotion( prev, curr, w, h, { maxFeatures, useWasm: opts.useWasm !== false } );
			backend = d.backend;
			deltas.push( d );

		} );

	} catch ( err ) {

		throw new Error( `VideoFrameBridge.trackVideoFileCamera failed for "${ inputPath }": ${ err.message }`, { cause: err } );

	}

	return CameraMotionTrack.fromDeltas( deltas, {
		fps,
		smoothing: opts.smoothing !== undefined ? opts.smoothing : 0.45,
		backend
	} );

}

/**
 * Samples a representative midpoint frame from an existing video via FFmpeg and extracts its
 * art-directed 4-color scene palette (dominant, primaryAccent, secondaryAccent, ink) via Rust/WASM.
 *
 * @param {string} inputPath - Path to existing video clip.
 * @param {Object} [options={}] - `{ sampleTime = 0.5, sampleWidth = 256, sampleHeight = 144, ffmpegPath = 'ffmpeg' }`.
 * @return {Object} Harmonized palette returned by `extractScenePalette()`.
 */
export function extractVideoPalette( inputPath, options = {} ) {

	const opts = options || {};
	const ffmpeg = opts.ffmpegPath || 'ffmpeg';
	const w = Math.max( 32, Math.floor( opts.sampleWidth || 256 ) );
	const h = Math.max( 32, Math.floor( opts.sampleHeight || 144 ) );
	const ss = opts.sampleTime !== undefined ? Math.max( 0, Number( opts.sampleTime ) ) : 0.5;

	const res = spawnSync( ffmpeg, [
		'-v', 'error',
		'-ss', String( ss ),
		'-i', inputPath,
		'-frames:v', '1',
		'-vf', `scale=${ w }:${ h }:flags=bilinear`,
		'-f', 'rawvideo',
		'-pix_fmt', 'rgba',
		'pipe:1'
	], { maxBuffer: 32 * 1024 * 1024 } );

	if ( res.status !== 0 || ! res.stdout || res.stdout.length < w * h * 4 ) {

		// Fallback to frame 0 if seek exceeded short clip duration
		const res0 = spawnSync( ffmpeg, [
			'-v', 'error',
			'-i', inputPath,
			'-frames:v', '1',
			'-vf', `scale=${ w }:${ h }:flags=bilinear`,
			'-f', 'rawvideo',
			'-pix_fmt', 'rgba',
			'pipe:1'
		], { maxBuffer: 32 * 1024 * 1024 } );

		if ( res0.status !== 0 || ! res0.stdout || res0.stdout.length < w * h * 4 ) {

			throw new Error( `VideoFrameBridge.extractVideoPalette failed for "${ inputPath }"` );

		}

		return extractScenePalette( new Uint8Array( res0.stdout.buffer, res0.stdout.byteOffset, w * h * 4 ), w, h );

	}

	return extractScenePalette( new Uint8Array( res.stdout.buffer, res.stdout.byteOffset, w * h * 4 ), w, h );

}

/**
 * Generates per-frame foreground subject matte PNG sequences (`000000.png`, ...) for an existing video
 * using Rust/WASM `extractSubjectMatte()` so Khantrast-style "Giant Lyrics Behind Subject" works
 * automatically without requiring manual rotoscoping!
 *
 * @param {string} inputPath - Path to existing `.mp4` / `.mov` / `.webm` video.
 * @param {string} outDir - Destination directory for numbered grayscale matte PNGs.
 * @param {Object} [options={}] - `{ fps = 30, matteWidth = 320, matteHeight = 180, sensitivity = 1.15, maxSeconds = null, ffmpegPath = 'ffmpeg' }`.
 * @return {{ outDir: string, format: 'png', fps: number, frameCount: number, backend: string }} Matte extraction metadata.
 */
export function extractVideoSubjectMattes( inputPath, outDir, options = {} ) {

	const opts = options || {};
	const ffmpeg = opts.ffmpegPath || 'ffmpeg';
	const fps = Math.max( 1, Number( opts.fps ) || 30 );
	const w = Math.max( 64, Math.floor( opts.matteWidth || 320 ) );
	const h = Math.max( 64, Math.floor( opts.matteHeight || 180 ) );
	const sensitivity = opts.sensitivity !== undefined ? Number( opts.sensitivity ) : 1.15;

	fs.mkdirSync( outDir, { recursive: true } );

	const decArgs = [ '-v', 'error', '-i', inputPath ];
	if ( opts.maxSeconds !== undefined && opts.maxSeconds !== null && Number( opts.maxSeconds ) > 0 ) {

		decArgs.push( '-t', String( Number( opts.maxSeconds ) ) );

	}

	decArgs.push( '-vf', `fps=${ fps },scale=${ w }:${ h }:flags=bilinear` );

	const frameBytes = w * h * 4;
	const batch = Buffer.allocUnsafe( MATTE_BATCH * frameBytes );
	let backend = 'js';

	// Encodes the mattes in the batch to numbered PNGs in one fast FFmpeg invocation
	const encode = ( first, count ) => {

		const enc = spawnSync( ffmpeg, [
			'-y', '-v', 'error',
			'-f', 'rawvideo',
			'-pix_fmt', 'rgba',
			'-s', `${ w }x${ h }`,
			'-r', String( fps ),
			'-i', 'pipe:0',
			'-start_number', String( first ),
			path.join( outDir, '%06d.png' )
		], { input: batch.subarray( 0, count * frameBytes ), encoding: 'utf8' } );

		if ( enc.status !== 0 ) throw new Error( enc.stderr || enc.error?.message || 'ffmpeg error' );

	};

	let frameCount;

	try {

		frameCount = _forEachFrame( ffmpeg, decArgs, frameBytes, ( curr, prev, i ) => {

			const res = extractSubjectMatte( curr, prev, w, h, { sensitivity, useWasm: opts.useWasm !== false } );
			backend = res.backend;
			batch.set( res.matteRGBA, ( i % MATTE_BATCH ) * frameBytes );
			if ( i % MATTE_BATCH === MATTE_BATCH - 1 ) encode( i + 1 - MATTE_BATCH, MATTE_BATCH );

		} );

		if ( frameCount % MATTE_BATCH > 0 ) encode( frameCount - frameCount % MATTE_BATCH, frameCount % MATTE_BATCH );

	} catch ( err ) {

		throw new Error( `VideoFrameBridge.extractVideoSubjectMattes failed for "${ inputPath }": ${ err.message }`, { cause: err } );

	}

	return { outDir, format: 'png', fps, frameCount, backend };

}
