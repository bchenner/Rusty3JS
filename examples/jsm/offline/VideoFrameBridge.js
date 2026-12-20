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
import path from 'node:path';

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
