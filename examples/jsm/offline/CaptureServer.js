/**
 * Node-side ordered binary Annex-B ingest server & lossless FFmpeg MP4 remuxer for Rusty3JS.
 *
 * Uses `TCP_NODELAY` and writes incoming WebCodecs batches directly to disk before performing
 * a fast lossless `-c:v copy` remux with exact H.264 VUI framerate/color-range metadata and
 * concat-safe MP4 timescale (`15360`).
 *
 * @module CaptureServer
 */

import { spawnSync } from 'node:child_process';
import { createWriteStream, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';

/**
 * Creates an ordered binary ingest sink that streams sequenced HTTP POST chunks (`x-seq: 0, 1, ...`)
 * strictly in order to a file on disk.
 *
 * @param {string} filePath - Destination raw bitstream file path (e.g. `.h264`).
 * @return {Object} Ingest controller with `handle( req, res )`, `close()`, and `stats()`.
 */
function createFileIngest( filePath ) {

	mkdirSync( path.dirname( path.resolve( filePath ) ), { recursive: true } );

	const ws = createWriteStream( filePath );
	let nextSeq = 0;
	let totalBytes = 0;
	const pending = new Map();
	let flushing = false;
	let fatalErr = null;

	ws.on( 'error', ( err ) => {

		fatalErr = err;

	} );

	async function drainQueue() {

		if ( flushing ) return;
		flushing = true;

		try {

			while ( pending.has( nextSeq ) ) {

				const item = pending.get( nextSeq );
				pending.delete( nextSeq );
				nextSeq ++;
				totalBytes += item.buf.length;

				if ( ! ws.write( item.buf ) ) {

					await new Promise( ( resolve ) => ws.once( 'drain', resolve ) );

				}

				item.resolve();

			}

		} catch ( err ) {

			fatalErr = err;

			for ( const item of pending.values() ) {

				item.reject( err );

			}

			pending.clear();

		} finally {

			flushing = false;

		}

	}

	return {

		/**
		 * HTTP request handler for `POST /ingest`.
		 *
		 * @param {http.IncomingMessage} req - Incoming HTTP request.
		 * @param {http.ServerResponse} res - HTTP response.
		 */
		handle( req, res ) {

			const seqHeader = req.headers[ 'x-seq' ];
			const seq = Number( seqHeader );

			if ( ! Number.isInteger( seq ) || seq < 0 ) {

				res.writeHead( 400 ).end( `invalid x-seq header: ${ seqHeader }` );
				return;

			}

			const parts = [];
			req.on( 'data', ( chunk ) => parts.push( chunk ) );
			req.on( 'end', () => {

				if ( fatalErr ) {

					res.writeHead( 500 ).end( String( fatalErr.message || fatalErr ) );
					return;

				}

				const buf = Buffer.concat( parts );
				const done = new Promise( ( resolve, reject ) => {

					pending.set( seq, { buf, resolve, reject } );

				} );

				drainQueue();

				done.then(
					() => res.writeHead( 200 ).end( 'ok' ),
					( err ) => res.writeHead( 500 ).end( String( err.message || err ) )
				);

			} );

		},

		/**
		 * Flushes and closes the destination file stream.
		 *
		 * @return {Promise<Object>} Final byte and batch counts.
		 */
		async close() {

			if ( pending.size > 0 ) {

				throw new Error( `Rusty3JS.CaptureServer: closed with ${ pending.size } out-of-order pending chunks (expected seq=${ nextSeq })` );

			}

			await new Promise( ( resolve, reject ) => {

				ws.end( ( err ) => ( err ? reject( err ) : resolve() ) );

			} );

			if ( fatalErr ) throw fatalErr;

			return { chunks: nextSeq, totalBytes };

		},

		/**
		 * Returns current ingest statistics.
		 *
		 * @return {Object} Current chunks written and byte total.
		 */
		stats() {

			return { chunks: nextSeq, totalBytes, pending: pending.size };

		}

	};

}

/**
 * Losslessly remuxes a raw Annex-B H.264 bitstream into a standards-compliant MP4 container
 * with exact framerate VUI timing, BT.709 color tags, `+faststart`, and concat-safe timescale.
 *
 * @param {Object} options - Remux parameters.
 * @param {string} options.inputPath - Raw Annex-B `.h264` file path.
 * @param {string} options.outputPath - Output `.mp4` path.
 * @param {number} [options.fps=30] - Output framerate.
 * @param {boolean} [options.fullRange=false] - Whether encoder emitted full-range (PC 0-255) YUV.
 * @param {boolean} [options.softwareEncoder=false] - True when encoded by OpenH264 (omits conflicting `fixed_frame_rate_flag=1`).
 * @param {number} [options.timescale=15360] - MP4 video track timescale for seamless `ffmpeg -f concat -c copy`.
 * @param {string} [options.ffmpegPath='ffmpeg'] - Path to ffmpeg binary.
 * @param {boolean} [options.removeInput=true] - Delete intermediate `.h264` file after successful remux.
 * @return {Object} Result containing `remuxMs` and `outputPath`.
 */
function remuxAnnexBToMp4( options ) {

	const t0 = performance.now();
	const fps = options.fps ?? 30;
	const fullRange = options.fullRange ?? false;
	const softwareEncoder = options.softwareEncoder ?? false;
	const timescale = options.timescale ?? 15360;
	const ffmpegPath = options.ffmpegPath ?? 'ffmpeg';
	const removeInput = options.removeInput ?? true;

	mkdirSync( path.dirname( path.resolve( options.outputPath ) ), { recursive: true } );

	// H.264 VUI uses tick_rate = 2 * fps (field-rate convention).
	// OpenH264 sets low_delay_hrd_flag=1 which conflicts with fixed_frame_rate_flag=1 in h264_metadata.
	const fixed = softwareEncoder ? '' : ':fixed_frame_rate_flag=1';
	const bsf = `h264_metadata=tick_rate=${ fps * 2 }${ fixed }:video_full_range_flag=${ fullRange ? 1 : 0 }:colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1`;

	const res = spawnSync( ffmpegPath, [
		'-hide_banner', '-loglevel', 'error', '-y',
		'-fflags', '+genpts', '-r', String( fps ), '-f', 'h264', '-i', options.inputPath,
		'-c:v', 'copy', '-bsf:v', bsf,
		'-video_track_timescale', String( timescale ),
		'-movflags', '+faststart',
		options.outputPath
	], { encoding: 'utf8' } );

	if ( res.status !== 0 ) {

		throw new Error( `Rusty3JS.CaptureServer: ffmpeg remux failed (exit ${ res.status }): ${ ( res.stderr || '' ).trim() }` );

	}

	if ( removeInput ) {

		rmSync( options.inputPath, { force: true } );

	}

	return { remuxMs: performance.now() - t0, outputPath: options.outputPath };

}

/**
 * Losslessly concatenates multiple MP4 chunk files created by `remuxAnnexBToMp4`.
 *
 * @param {Array<string>} inputPaths - Ordered MP4 chunk file paths.
 * @param {string} outputPath - Final concatenated MP4 path.
 * @param {string} [ffmpegPath='ffmpeg'] - Path to ffmpeg binary.
 * @return {Object} Result containing `concatMs` and `outputPath`.
 */
function concatMp4Chunks( inputPaths, outputPath, ffmpegPath = 'ffmpeg' ) {

	const t0 = performance.now();
	const absOut = path.resolve( outputPath );
	mkdirSync( path.dirname( absOut ), { recursive: true } );

	const listPath = `${ absOut }.concat.txt`;
	const lines = inputPaths.map( ( p ) => `file '${ path.resolve( p ).replace( /\\/g, '/' ).replace( /'/g, '\'\\\'\'' ) }'\n` );
	writeFileSync( listPath, lines.join( '' ) );

	try {

		const res = spawnSync( ffmpegPath, [
			'-hide_banner', '-loglevel', 'error', '-y',
			'-f', 'concat', '-safe', '0', '-i', listPath,
			'-c', 'copy', '-movflags', '+faststart',
			absOut
		], { encoding: 'utf8' } );

		if ( res.status !== 0 ) {

			throw new Error( `Rusty3JS.CaptureServer: ffmpeg concat failed (exit ${ res.status }): ${ ( res.stderr || '' ).trim() }` );

		}

	} finally {

		rmSync( listPath, { force: true } );

	}

	return { concatMs: performance.now() - t0, outputPath: absOut };

}

/**
 * Standalone localhost HTTP ingest server with `TCP_NODELAY` and CORS preflight caching.
 */
class CaptureServer {

	/**
	 * Constructs a new CaptureServer.
	 *
	 * @param {Object} options - Server options.
	 * @param {string} options.outputPath - Final MP4 output path.
	 * @param {number} [options.port=0] - Port to bind (0 = ephemeral).
	 * @param {string} [options.host='127.0.0.1'] - Bind host.
	 * @param {string} [options.ffmpegPath='ffmpeg'] - Path to ffmpeg binary.
	 */
	constructor( options ) {

		this.outputPath = path.resolve( options.outputPath );
		this.h264Path = `${ this.outputPath }.h264`;
		this.port = options.port ?? 0;
		this.host = options.host ?? '127.0.0.1';
		this.ffmpegPath = options.ffmpegPath ?? 'ffmpeg';

		this._ingest = null;
		this._server = null;
		this.url = null;

	}

	/**
	 * Starts listening on `127.0.0.1` with `TCP_NODELAY` enabled.
	 *
	 * @return {Promise<string>} Full POST ingest URL.
	 */
	async start() {

		this._ingest = createFileIngest( this.h264Path );

		this._server = http.createServer( ( req, res ) => {

			res.setHeader( 'access-control-allow-origin', '*' );
			res.setHeader( 'access-control-allow-headers', 'x-seq, content-type' );
			res.setHeader( 'access-control-allow-methods', 'POST, OPTIONS' );
			res.setHeader( 'access-control-max-age', '600' );

			if ( req.method === 'OPTIONS' ) {

				res.writeHead( 204 ).end();
				return;

			}

			if ( req.method === 'POST' && req.url === '/ingest' ) {

				this._ingest.handle( req, res );
				return;

			}

			res.writeHead( 404 ).end();

		} );

		this._server.on( 'connection', ( sock ) => sock.setNoDelay( true ) );

		await new Promise( ( resolve ) => {

			this._server.listen( this.port, this.host, resolve );

		} );

		const addr = this._server.address();
		this.port = addr.port;
		this.url = `http://${ this.host }:${ this.port }/ingest`;
		return this.url;

	}

	/**
	 * Closes the ingest stream, shuts down the HTTP server, and remuxes the recorded stream to MP4.
	 *
	 * @param {Object} [remuxOptions] - Passed through to `remuxAnnexBToMp4` (`fps`, `fullRange`, `softwareEncoder`).
	 * @return {Promise<Object>} Combined ingest + remux summary.
	 */
	async finish( remuxOptions = {} ) {

		const ingestStats = await this._ingest.close();
		await this.close();

		const remux = remuxAnnexBToMp4( {
			inputPath: this.h264Path,
			outputPath: this.outputPath,
			ffmpegPath: this.ffmpegPath,
			...remuxOptions
		} );

		return { ...ingestStats, ...remux };

	}

	/**
	 * Shuts down the HTTP server immediately (closing keep-alive sockets so Node exits cleanly).
	 *
	 * @return {Promise<void>}
	 */
	async close() {

		if ( ! this._server ) return;

		const srv = this._server;
		this._server = null;

		if ( srv.closeAllConnections ) srv.closeAllConnections();

		await new Promise( ( resolve ) => srv.close( () => resolve() ) );

	}

}

export { CaptureServer, createFileIngest, remuxAnnexBToMp4, concatMp4Chunks };
