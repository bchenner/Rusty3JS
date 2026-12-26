/**
 * Zero-dependency headless Chrome driver (via native Node WebSocket CDP) for deterministic
 * Rusty3JS offline video and still rendering on both WebGPU and WebGL.
 *
 * Drives any HTML page that sets `window.__rusty3js` with:
 * `{ width, height, fps, canvas, prepareFrame?(f), renderFrameSync(f), capturePng?(f) }`
 *
 * @module HeadlessRunner
 */

import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { concatMp4Chunks, createFileIngest, remuxAnnexBToMp4 } from './CaptureServer.js';
import { mulberry32 } from './Sampling.js';

const MIME_TYPES = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.webp': 'image/webp',
	'.svg': 'image/svg+xml',
	'.glb': 'model/gltf-binary',
	'.gltf': 'model/gltf+json',
	'.hdr': 'application/octet-stream',
	'.exr': 'application/octet-stream',
	'.wasm': 'application/wasm',
	'.woff2': 'font/woff2',
	'.ttf': 'font/ttf'
};

/**
 * Removes a folder whose files may still be in use for a moment, such as the profile of a browser that was just killed.
 * The `maxRetries` option of `rmSync()` does not wait on Windows: it gives up at once.
 *
 * @param {string} folder - The folder to remove.
 * @param {number} [tries=20] - How often to try, with 100 ms between two tries.
 * @return {boolean} Whether the folder is gone.
 */
function removeFolder( folder, tries = 20 ) {

	for ( let i = 0; i < tries; i ++ ) {

		// blocks on purpose: this also runs while the process exits
		if ( i > 0 ) Atomics.wait( new Int32Array( new SharedArrayBuffer( 4 ) ), 0, 0, 100 );

		try {

			rmSync( folder, { recursive: true, force: true } );
			return true;

		} catch {}

	}

	return false;

}

/**
 * Resolves a Chrome/Chromium executable path across Windows, macOS, and Linux.
 *
 * @param {string} [override] - Explicit executable path.
 * @return {string} Chrome binary path.
 */
function findChromeExecutable( override ) {

	if ( override && existsSync( override ) ) return override;
	if ( process.env.RUSTY3JS_CHROME && existsSync( process.env.RUSTY3JS_CHROME ) ) return process.env.RUSTY3JS_CHROME;
	if ( process.env.CHROME_PATH && existsSync( process.env.CHROME_PATH ) ) return process.env.CHROME_PATH;

	const candidates = process.platform === 'win32'
		? [
			'C:/Program Files/Google/Chrome/Application/chrome.exe',
			'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
			path.join( process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe' ),
			'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
		]
		: process.platform === 'darwin'
			? [
				'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
				'/Applications/Chromium.app/Contents/MacOS/Chromium'
			]
			: [
				'/usr/bin/google-chrome',
				'/usr/bin/chromium',
				'/usr/bin/chromium-browser'
			];

	for ( const c of candidates ) {

		if ( c && existsSync( c ) ) return c;

	}

	throw new Error( 'Rusty3JS.HeadlessRunner: Chrome executable not found. Set RUSTY3JS_CHROME or pass chromePath.' );

}

/**
 * Launches headless Chrome and connects via native Chrome DevTools Protocol (WebSocket).
 *
 * @param {Object} options - Browser launch options.
 * @param {number} [options.width=1920] - Window width.
 * @param {number} [options.height=1080] - Window height.
 * @param {boolean} [options.webgpu=true] - Enable WebGPU (`--enable-unsafe-webgpu` + D3D11 on Windows).
 * @param {string} [options.angle] - Override `--use-angle` backend (default `'d3d11'` on Windows WebGPU, `'vulkan'` on WebGL).
 * @param {string} [options.chromePath] - Explicit Chrome executable path.
 * @param {boolean} [options.verbose=false] - Log browser console warnings/errors.
 * @return {Promise<Object>} CDP client `{ send, evaluate, close }`.
 */
async function launchHeadlessChrome( options = {} ) {

	const width = options.width ?? 1920;
	const height = options.height ?? 1080;
	const webgpu = options.webgpu ?? true;
	const angle = options.angle ?? ( process.platform === 'win32' ? 'd3d11' : 'vulkan' );
	const exe = findChromeExecutable( options.chromePath );
	const profile = mkdtempSync( path.join( os.tmpdir(), 'rusty3js-chrome-' ) );

	const args = [
		'--headless=new',
		'--remote-debugging-port=0',
		`--user-data-dir=${ profile }`,
		`--window-size=${ width },${ height }`,
		`--use-angle=${ angle }`,
		'--enable-gpu',
		'--ignore-gpu-blocklist',
		'--enable-unsafe-swiftshader',
		'--disable-background-timer-throttling',
		'--disable-renderer-backgrounding',
		'--disable-backgrounding-occluded-windows',
		'--no-first-run',
		'--mute-audio',
		'--no-sandbox',
		// a new profile otherwise downloads its extensions and components during the render
		'--disable-extensions',
		'--disable-default-apps',
		'--disable-component-update',
		'--disable-background-networking',
		'--disable-sync'
	];

	if ( webgpu ) {

		args.push( '--enable-unsafe-webgpu' );

	}

	args.push( 'about:blank' );

	const proc = spawn( exe, args, { stdio: [ 'ignore', 'ignore', 'pipe' ] } );

	let closed = false;
	const close = () => {

		if ( closed ) return;
		closed = true;

		try {

			if ( process.platform === 'win32' ) {

				spawnSync( 'taskkill', [ '/T', '/F', '/PID', String( proc.pid ) ], { stdio: 'ignore' } );

			} else {

				proc.kill( 'SIGKILL' );

			}

		} catch {}

		removeFolder( profile );

	};

	const wsBrowser = await new Promise( ( resolve, reject ) => {

		let buf = '';
		const timer = setTimeout( () => reject( new Error( `Rusty3JS.HeadlessRunner: Chrome did not start in 30s: ${ buf.slice( - 500 ) }` ) ), 30000 );

		proc.stderr.on( 'data', ( d ) => {

			buf += d.toString();
			const m = /DevTools listening on (ws:\/\/\S+)/.exec( buf );

			if ( m ) {

				clearTimeout( timer );
				resolve( m[ 1 ] );

			}

		} );

		proc.on( 'exit', ( code ) => {

			clearTimeout( timer );
			reject( new Error( `Rusty3JS.HeadlessRunner: Chrome exited ${ code }: ${ buf.slice( - 500 ) }` ) );

		} );

	} );

	const port = new URL( wsBrowser ).port;
	const targetRes = await fetch( `http://127.0.0.1:${ port }/json/new?about:blank`, { method: 'PUT' } );
	const target = await targetRes.json();

	const ws = new WebSocket( target.webSocketDebuggerUrl );
	await new Promise( ( resolve, reject ) => {

		ws.onopen = resolve;
		ws.onerror = reject;

	} );

	let idCounter = 0;
	const pending = new Map();
	const errors = [];
	let lost = null;

	// without this a caller waits forever when Chrome or its page dies
	const fail = ( reason ) => {

		lost ??= new Error( `Rusty3JS.HeadlessRunner: ${ reason }` );
		for ( const { reject } of pending.values() ) reject( lost );
		pending.clear();

	};

	ws.onclose = () => fail( 'Chrome closed the connection.' );

	ws.onmessage = ( ev ) => {

		const msg = JSON.parse( ev.data );

		if ( msg.id && pending.has( msg.id ) ) {

			const { resolve, reject } = pending.get( msg.id );
			pending.delete( msg.id );

			if ( msg.error ) reject( new Error( msg.error.message ) );
			else resolve( msg.result );

		} else if ( msg.method === 'Inspector.targetCrashed' ) {

			fail( 'the page crashed.' );

		} else if ( msg.method === 'Runtime.exceptionThrown' ) {

			const text = msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text;
			errors.push( text );
			if ( options.verbose ) console.error( '[Rusty3JS page error]', text );

		} else if ( msg.method === 'Runtime.consoleAPICalled' && options.verbose ) {

			const text = msg.params.args.map( ( a ) => a.value ?? a.description ).join( ' ' );
			if ( [ 'error', 'warning' ].includes( msg.params.type ) ) {

				console.error( `[Rusty3JS console.${ msg.params.type }]`, text );

			}

		}

	};

	const send = ( method, params = {} ) => new Promise( ( resolve, reject ) => {

		if ( lost ) {

			reject( lost );
			return;

		}

		const id = ++ idCounter;
		pending.set( id, { resolve, reject } );
		ws.send( JSON.stringify( { id, method, params } ) );

	} );

	const evaluate = async ( expression ) => {

		const r = await send( 'Runtime.evaluate', {
			expression,
			awaitPromise: true,
			returnByValue: true
		} );

		if ( r.exceptionDetails ) {

			throw new Error( r.exceptionDetails.exception?.description ?? r.exceptionDetails.text );

		}

		return r.result ? r.result.value : undefined;

	};

	await send( 'Runtime.enable' );
	await send( 'Page.enable' );

	// the same random numbers in every page: a second render, or another part of the video, gets the same noise, flakes and scatter
	await send( 'Page.addScriptToEvaluateOnNewDocument', { source: `Math.random = ( ${ mulberry32 } )( 1 );` } );

	return {
		send,
		evaluate,
		errors,
		close: () => {

			ws.onclose = null; // closing on purpose is not a failure

			try {

				ws.close();

			} catch {}

			close();

		}
	};

}

/**
 * Answers a request with a file, or with the part of it that a `Range` header asks for. The file is read
 * from the disk while it is sent, so its size does not matter.
 *
 * @private
 * @param {http.IncomingMessage} req - The request.
 * @param {http.ServerResponse} res - The answer.
 * @param {string} file - Path of the file.
 */
function sendFile( req, res, file ) {

	const { size } = statSync( file );
	const type = MIME_TYPES[ path.extname( file ).toLowerCase() ] || 'application/octet-stream';
	const range = /^bytes=(?=.*\d)(\d*)-(\d*)$/.exec( req.headers.range || '' );

	let start = 0;
	let end = size - 1;

	if ( range !== null ) {

		if ( range[ 1 ] === '' ) start = Math.max( 0, size - Number( range[ 2 ] ) );
		else {

			start = Number( range[ 1 ] );
			if ( range[ 2 ] !== '' ) end = Math.min( end, Number( range[ 2 ] ) );

		}

		if ( start > end ) {

			res.writeHead( 416, { 'content-range': `bytes */${ size }` } ).end();
			return;

		}

	}

	const headers = { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': end - start + 1 };
	if ( range !== null ) headers[ 'content-range' ] = `bytes ${ start }-${ end }/${ size }`;

	res.writeHead( range !== null ? 206 : 200, headers );

	if ( req.method === 'HEAD' || size === 0 ) res.end();
	else pipeline( createReadStream( file, { start, end, highWaterMark: 1 << 20 } ), res, () => {} );

}

/**
 * Starts a combined static file + ordered binary ingest HTTP server (`TCP_NODELAY`) serving `rootDir`.
 *
 * @param {Object} options - Server options.
 * @param {string} options.rootDir - Directory served at `/`.
 * @param {string} [options.h264Path] - If provided, enables `POST /ingest` streaming to this `.h264` file.
 * @return {Promise<Object>} `{ server, baseUrl, ingest, close }`.
 */
async function startRenderServer( { rootDir, h264Path } ) {

	const absRoot = path.resolve( rootDir );
	const ingest = h264Path ? createFileIngest( h264Path ) : null;

	// Also allow serving Rusty3JS repo assets under /__rusty3js/ when rendering external pages
	const repoRoot = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), '../../..' );

	const server = http.createServer( ( req, res ) => {

		const urlPath = decodeURIComponent( new URL( req.url, 'http://127.0.0.1' ).pathname );

		if ( ingest && req.method === 'POST' && urlPath === '/__rusty3js_ingest' ) {

			ingest.handle( req, res );
			return;

		}

		let targetFile;

		if ( urlPath.startsWith( '/__rusty3js/' ) ) {

			targetFile = path.resolve( repoRoot, urlPath.slice( '/__rusty3js/'.length ) );
			if ( ! targetFile.startsWith( repoRoot + path.sep ) ) return res.writeHead( 403 ).end();

		} else {

			targetFile = path.resolve( absRoot, '.' + urlPath );
			if ( targetFile !== absRoot && ! targetFile.startsWith( absRoot + path.sep ) ) return res.writeHead( 403 ).end();

		}

		if ( existsSync( targetFile ) && statSync( targetFile ).isDirectory() ) {

			targetFile = path.join( targetFile, 'index.html' );

		}

		if ( existsSync( targetFile ) && statSync( targetFile ).isFile() ) {

			sendFile( req, res, targetFile );
			return;

		}

		res.writeHead( 404 ).end( `Not found: ${ urlPath }` );

	} );

	server.on( 'connection', ( sock ) => sock.setNoDelay( true ) );

	await new Promise( ( resolve ) => server.listen( 0, '127.0.0.1', resolve ) );
	const { port } = server.address();

	return {
		server,
		baseUrl: `http://127.0.0.1:${ port }`,
		ingest,
		async close() {

			if ( server.closeAllConnections ) server.closeAllConnections();
			await new Promise( ( resolve ) => server.close( () => resolve() ) );

		}
	};

}

/**
 * Renders a deterministic video MP4 from a Rusty3JS scene HTML page using in-page WebCodecs H.264
 * and lossless FFmpeg `-c:v copy` remuxing.
 *
 * @param {Object} options - Render options.
 * @param {string} options.rootDir - Workspace root directory to serve over `http://127.0.0.1`.
 * @param {string} options.pagePath - Relative URL path to the scene HTML page (e.g. `'/examples/rusty3js_showcase.html'`).
 * @param {string} options.outputPath - Destination MP4 path.
 * @param {number} [options.fromFrame=0] - Start frame (inclusive).
 * @param {number} [options.toFrame=119] - End frame (inclusive).
 * @param {number} [options.width] - Override width (defaults to `window.__rusty3js.width`).
 * @param {number} [options.height] - Override height (defaults to `window.__rusty3js.height`).
 * @param {number} [options.fps] - Override fps (defaults to `window.__rusty3js.fps || 30`).
 * @param {number} [options.bitrate=25000000] - VideoEncoder bitrate in bps.
 * @param {boolean} [options.webgpu=true] - Launch Chrome with WebGPU enabled.
 * @param {string} [options.hardwareAcceleration='prefer-hardware'] - WebCodecs hardware preference.
 * @param {string} [options.angle] - Override ANGLE backend.
 * @param {string} [options.chromePath] - Explicit Chrome executable path.
 * @param {boolean} [options.verbose=false] - Log console output.
 * @return {Promise<Object>} Render telemetry & output path.
 */
async function renderVideo( options ) {

	const absOut = path.resolve( options.outputPath );
	const h264Path = `${ absOut }.h264`;
	const srv = await startRenderServer( { rootDir: options.rootDir, h264Path } );
	const angle = options.angle ?? ( options.webgpu === false ? 'vulkan' : 'd3d11' );
	let cdp = null;

	try {

		cdp = await launchHeadlessChrome( {
			width: options.width ?? 1920,
			height: options.height ?? 1080,
			webgpu: options.webgpu ?? true,
			angle,
			chromePath: options.chromePath,
			verbose: options.verbose ?? false
		} );

		const pageUrl = `${ srv.baseUrl }${ options.pagePath.startsWith( '/' ) ? '' : '/' }${ options.pagePath }`;
		await cdp.send( 'Page.navigate', { url: pageUrl } );

		// Wait for scene page to register window.__rusty3js
		for ( let i = 0; ; i ++ ) {

			const ready = await cdp.evaluate( 'Boolean( window.__rusty3js )' );
			if ( ready ) break;
			if ( i > 1200 ) throw new Error( `Rusty3JS.HeadlessRunner: timed out waiting for window.__rusty3js on ${ pageUrl }` );
			await new Promise( ( r ) => setTimeout( r, 100 ) );

		}

		const meta = await cdp.evaluate( `({
			width: window.__rusty3js.width || document.querySelector('canvas')?.width || 1920,
			height: window.__rusty3js.height || document.querySelector('canvas')?.height || 1080,
			fps: window.__rusty3js.fps || 30
		})` );

		const width = options.width ?? meta.width;
		const height = options.height ?? meta.height;
		const fps = options.fps ?? meta.fps;
		const fromFrame = options.fromFrame ?? 0;
		const toFrame = options.toFrame ?? 119;
		const count = toFrame - fromFrame + 1;
		const bitrate = options.bitrate ?? 25_000_000;
		const hwPref = options.hardwareAcceleration ?? 'prefer-hardware';

		const tWall0 = performance.now();

		const stats = await cdp.evaluate( `(async () => {
			const { WebCodecsRecorder } = await import('/__rusty3js/examples/jsm/offline/WebCodecsRecorder.js');
			const api = window.__rusty3js;
			const canvas = api.canvas || document.querySelector('canvas');
			const recorder = new WebCodecsRecorder({
				canvas,
				width: ${ width },
				height: ${ height },
				fps: ${ fps },
				bitrate: ${ bitrate },
				hardwareAcceleration: ${ JSON.stringify( hwPref ) },
				ingestUrl: ${ JSON.stringify( `${ srv.baseUrl }/__rusty3js_ingest` ) }
			});
			await recorder.init();
			return await recorder.recordFrames({
				startFrame: ${ fromFrame },
				count: ${ count },
				prepareFrame: api.prepareFrame ? (f) => api.prepareFrame(f) : undefined,
				renderFrameSync: (f) => api.renderFrameSync(f)
			});
		})()` );

		const ingestStats = await srv.ingest.close();

		// D3D11 Chrome MediaFoundation emits TV range; Vulkan headless-shell emits PC full range
		const isSw = hwPref === 'prefer-software';
		const fullRange = options.fullRange !== undefined
			? options.fullRange
			: ( angle === 'vulkan' && ! isSw );

		const remux = remuxAnnexBToMp4( {
			inputPath: h264Path,
			outputPath: absOut,
			fps,
			fullRange,
			softwareEncoder: isSw
		} );

		const totalWallMs = performance.now() - tWall0;

		return {
			outputPath: absOut,
			width,
			height,
			fps,
			frames: count,
			totalWallMs,
			fpsTotal: ( count / totalWallMs ) * 1000,
			...stats,
			...ingestStats,
			remuxMs: remux.remuxMs
		};

	} finally {

		if ( cdp ) cdp.close();
		await srv.close();

	}

}

/**
 * Renders lossless PNG stills for specific frame indices from a Rusty3JS scene page.
 *
 * @param {Object} options - Still render options.
 * @param {string} options.rootDir - Workspace root directory.
 * @param {string} options.pagePath - Relative URL path to HTML page.
 * @param {string} options.outDir - Output directory for `<frame>.png` files.
 * @param {Array<number>} options.frames - Frame indices to capture.
 * @param {number} [options.width=1920] - Window width.
 * @param {number} [options.height=1080] - Window height.
 * @param {boolean} [options.webgpu=true] - Launch Chrome with WebGPU enabled.
 * @param {string} [options.angle] - Override ANGLE backend.
 * @param {string} [options.chromePath] - Explicit Chrome executable path.
 * @param {boolean} [options.verbose=false] - Log console output.
 * @return {Promise<Array<string>>} Written PNG paths.
 */
async function renderStills( options ) {

	const outDir = path.resolve( options.outDir );
	mkdirSync( outDir, { recursive: true } );
	const srv = await startRenderServer( { rootDir: options.rootDir } );
	const angle = options.angle ?? ( options.webgpu === false ? 'vulkan' : 'd3d11' );
	let cdp = null;

	try {

		cdp = await launchHeadlessChrome( {
			width: options.width ?? 1920,
			height: options.height ?? 1080,
			webgpu: options.webgpu ?? true,
			angle,
			chromePath: options.chromePath,
			verbose: options.verbose ?? false
		} );

		const pageUrl = `${ srv.baseUrl }${ options.pagePath.startsWith( '/' ) ? '' : '/' }${ options.pagePath }`;
		await cdp.send( 'Page.navigate', { url: pageUrl } );

		for ( let i = 0; ; i ++ ) {

			const ready = await cdp.evaluate( 'Boolean( window.__rusty3js )' );
			if ( ready ) break;
			if ( i > 1200 ) throw new Error( `Rusty3JS.HeadlessRunner: timed out waiting for window.__rusty3js on ${ pageUrl }` );
			await new Promise( ( r ) => setTimeout( r, 100 ) );

		}

		const written = [];

		for ( const f of options.frames ) {

			const dataUrl = await cdp.evaluate( `(async () => {
				const api = window.__rusty3js;
				if (api.capturePng) return await api.capturePng(${ f });
				if (api.prepareFrame) await api.prepareFrame(${ f });
				api.renderFrameSync(${ f });
				const canvas = api.canvas || document.querySelector('canvas');
				return canvas.toDataURL('image/png');
			})()` );

			const pngPath = path.join( outDir, `${ f }.png` );
			writeFileSync( pngPath, Buffer.from( dataUrl.slice( dataUrl.indexOf( ',' ) + 1 ), 'base64' ) );
			written.push( pngPath );

		}

		return written;

	} finally {

		if ( cdp ) cdp.close();
		await srv.close();

	}

}

let _shotManifestPromise = null;

/**
 * Loads `./ShotManifest.js`, registering a local `'three'` -> `src/Three.js` Node hook
 * when invoked directly from the repository checkout without a preinstalled `three` package.
 *
 * @private
 * @return {Promise<Object>} ShotManifest module exports.
 */
async function _loadShotManifest() {

	if ( _shotManifestPromise !== null ) {

		return _shotManifestPromise;

	}

	_shotManifestPromise = ( async () => {

		try {

			return await import( './ShotManifest.js' );

		} catch ( err ) {

			if ( err && err.code === 'ERR_MODULE_NOT_FOUND' ) {

				const repoRoot = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), '../../..' );
				const threeEntry = path.join( repoRoot, 'src', 'Three.js' );

				if ( existsSync( threeEntry ) ) {

					const mod = await import( 'node:module' );

					if ( typeof mod.registerHooks === 'function' ) {

						const threeUrl = pathToFileURL( threeEntry ).href;

						mod.registerHooks( {

							resolve( specifier, context, nextResolve ) {

								if ( specifier === 'three' ) {

									return { url: threeUrl, shortCircuit: true };

								}

								return nextResolve( specifier, context );

							}

						} );

						return await import( './ShotManifest.js' );

					}

				}

			}

			throw err;

		}

	} )();

	try {

		return await _shotManifestPromise;

	} catch ( err ) {

		_shotManifestPromise = null;
		throw err;

	}

}

/**
 * Appends or updates query parameters on a relative URL path while preserving existing
 * query parameters and any hash fragment.
 *
 * @private
 * @param {string} pagePath - Relative URL path (with optional query string and/or hash).
 * @param {Object<string, string>} queryParams - Key-value query parameters to set.
 * @return {string} Updated page path.
 */
function _appendQueryParams( pagePath, queryParams ) {

	const hashIndex = pagePath.indexOf( '#' );
	const hash = hashIndex >= 0 ? pagePath.slice( hashIndex ) : '';
	const withoutHash = hashIndex >= 0 ? pagePath.slice( 0, hashIndex ) : pagePath;

	const queryIndex = withoutHash.indexOf( '?' );
	const basePath = queryIndex >= 0 ? withoutHash.slice( 0, queryIndex ) : withoutHash;
	const existingQuery = queryIndex >= 0 ? withoutHash.slice( queryIndex + 1 ) : '';

	const params = new URLSearchParams( existingQuery );

	for ( const [ key, value ] of Object.entries( queryParams ) ) {

		params.set( key, String( value ) );

	}

	const qs = params.toString();
	return `${ basePath }${ qs ? `?${ qs }` : '' }${ hash }`;

}

/**
 * Renders a declarative multi-shot JSON film manifest by planning shot-aligned chunks via
 * `ShotManifest`, rendering each chunk through `renderVideo` (or an injected `renderChunk`),
 * and losslessly concatenating multi-chunk outputs via `concatMp4Chunks` (or `concatChunks`).
 *
 * @param {Object} options - Manifest render options.
 * @param {string} [options.manifestPath] - Path to JSON shot manifest file (used if `manifest` is omitted).
 * @param {Object} [options.manifest] - Pre-loaded shot manifest object.
 * @param {string} [options.rootDir] - Workspace root directory to serve over `http://127.0.0.1`.
 * @param {string} options.pagePath - Relative URL path to the scene HTML page (existing query params are preserved).
 * @param {string} options.outputPath - Final destination MP4 path.
 * @param {number} [options.maxChunkFrames=300] - Maximum frames per render chunk (positive integer or `Infinity`).
 * @param {boolean} [options.keepChunks=false] - Preserve temporary chunk MP4 files under `<outDir>/.rusty3js-chunks`.
 * @param {boolean} [options.webgpu] - Optional override for WebGPU mode (defaults to each chunk's `renderer === 'webgpu'`).
 * @param {number} [options.bitrate] - Optional override for encoder bitrate (defaults to each chunk's `bitrate`).
 * @param {string} [options.chromePath] - Explicit Chrome executable path.
 * @param {boolean} [options.verbose=false] - Log browser console warnings/errors.
 * @param {Function} [options.onChunkProgress] - Optional callback invoked after each chunk completes.
 * @param {Function} [options.renderChunk] - Optional chunk renderer function (defaults to `renderVideo`).
 * @param {Function} [options.concatChunks] - Optional MP4 concatenation function (defaults to `concatMp4Chunks`).
 * @return {Promise<Object>} Manifest render telemetry `{ outputPath, manifestName, totalFrames, fps, chunks, totalWallMs, fpsTotal }`.
 */
async function renderManifest( options = {} ) {

	if ( typeof options.pagePath !== 'string' || options.pagePath.trim().length === 0 ) {

		throw new Error( 'Rusty3JS.HeadlessRunner.renderManifest: "pagePath" is required.' );

	}

	if ( typeof options.outputPath !== 'string' || options.outputPath.trim().length === 0 ) {

		throw new Error( 'Rusty3JS.HeadlessRunner.renderManifest: "outputPath" is required.' );

	}

	let rawManifest;

	if ( 'manifest' in options && options.manifest !== undefined ) {

		rawManifest = options.manifest;

	} else if ( typeof options.manifestPath === 'string' && options.manifestPath.trim().length > 0 ) {

		const absManifestPath = path.resolve( options.manifestPath );
		const rawJson = readFileSync( absManifestPath, 'utf8' );

		try {

			rawManifest = JSON.parse( rawJson );

		} catch ( err ) {

			throw new Error( `Rusty3JS.HeadlessRunner.renderManifest: Failed to parse manifest JSON at "${ absManifestPath }": ${ err.message }` );

		}

	} else {

		throw new Error( 'Rusty3JS.HeadlessRunner.renderManifest: Either "manifest" or "manifestPath" is required.' );

	}

	const { validateShotManifest, createShotManifestPlan } = await _loadShotManifest();
	const validation = validateShotManifest( rawManifest );

	if ( ! validation.valid || ! validation.normalized ) {

		throw new Error( `Rusty3JS.HeadlessRunner.renderManifest: Invalid shot manifest:\n - ${ validation.errors.join( '\n - ' ) }` );

	}

	const normalized = validation.normalized;
	const maxChunkFrames = options.maxChunkFrames ?? 300;
	const keepChunks = options.keepChunks ?? false;
	const renderChunk = options.renderChunk ?? renderVideo;
	const concatChunks = options.concatChunks ?? concatMp4Chunks;

	const plan = createShotManifestPlan( normalized, { maxChunkFrames } );

	const absOut = path.resolve( options.outputPath );
	const outDir = path.dirname( absOut );
	const chunkDir = path.join( outDir, '.rusty3js-chunks' );

	mkdirSync( chunkDir, { recursive: true } );

	const tWall0 = performance.now();
	const chunkResults = [];
	const chunkPaths = [];

	try {

		for ( let i = 0; i < plan.length; i ++ ) {

			const chunk = plan[ i ];
			const chunkPath = path.join( chunkDir, `${ chunk.chunkId }.mp4` );
			const chunkPagePath = _appendQueryParams( options.pagePath, {
				shot: chunk.shotId,
				chunk: chunk.chunkId
			} );

			const chunkRenderOptions = {
				rootDir: options.rootDir,
				pagePath: chunkPagePath,
				outputPath: chunkPath,
				fromFrame: chunk.fromFrame,
				toFrame: chunk.toFrame,
				width: chunk.width,
				height: chunk.height,
				fps: chunk.fps,
				bitrate: options.bitrate !== undefined ? options.bitrate : chunk.bitrate,
				webgpu: options.webgpu !== undefined ? options.webgpu : chunk.renderer === 'webgpu',
				chromePath: options.chromePath,
				verbose: options.verbose ?? false
			};

			if ( options.angle !== undefined ) chunkRenderOptions.angle = options.angle;
			if ( options.hardwareAcceleration !== undefined ) chunkRenderOptions.hardwareAcceleration = options.hardwareAcceleration;
			if ( options.fullRange !== undefined ) chunkRenderOptions.fullRange = options.fullRange;

			const result = await renderChunk( chunkRenderOptions );

			const entry = {
				...chunk,
				outputPath: chunkPath,
				pagePath: chunkPagePath,
				result
			};

			chunkResults.push( entry );
			chunkPaths.push( chunkPath );

			if ( typeof options.onChunkProgress === 'function' ) {

				options.onChunkProgress( {
					chunkIndex: i,
					totalChunks: plan.length,
					chunk,
					outputPath: chunkPath,
					result
				} );

			}

		}

		mkdirSync( outDir, { recursive: true } );

		if ( chunkPaths.length === 1 ) {

			if ( keepChunks ) {

				copyFileSync( chunkPaths[ 0 ], absOut );

			} else {

				try {

					renameSync( chunkPaths[ 0 ], absOut );

				} catch {

					copyFileSync( chunkPaths[ 0 ], absOut );

				}

			}

		} else if ( options.ffmpegPath !== undefined ) {

			await concatChunks( chunkPaths, absOut, options.ffmpegPath );

		} else {

			await concatChunks( chunkPaths, absOut );

		}

	} finally {

		if ( ! keepChunks ) {

			rmSync( chunkDir, { recursive: true, force: true } );

		}

	}

	const totalWallMs = performance.now() - tWall0;
	const totalFrames = normalized.durationInFrames;

	return {
		outputPath: absOut,
		manifestName: normalized.name,
		totalFrames,
		fps: normalized.fps,
		chunks: chunkResults,
		totalWallMs,
		fpsTotal: totalWallMs > 0 ? ( totalFrames / totalWallMs ) * 1000 : 0
	};

}

export {
	findChromeExecutable,
	launchHeadlessChrome,
	removeFolder,
	startRenderServer,
	renderVideo,
	renderStills,
	renderManifest
};
