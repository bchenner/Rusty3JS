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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFileIngest, remuxAnnexBToMp4 } from './CaptureServer.js';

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
		'--no-sandbox'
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

		try {

			rmSync( profile, { recursive: true, force: true } );

		} catch {}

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

	ws.onmessage = ( ev ) => {

		const msg = JSON.parse( ev.data );

		if ( msg.id && pending.has( msg.id ) ) {

			const { resolve, reject } = pending.get( msg.id );
			pending.delete( msg.id );

			if ( msg.error ) reject( new Error( msg.error.message ) );
			else resolve( msg.result );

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

	return {
		send,
		evaluate,
		errors,
		close: () => {

			try {

				ws.close();

			} catch {}

			close();

		}
	};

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

			const ext = path.extname( targetFile ).toLowerCase();
			res.writeHead( 200, { 'content-type': MIME_TYPES[ ext ] || 'application/octet-stream' } );
			res.end( readFileSync( targetFile ) );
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

export {
	findChromeExecutable,
	launchHeadlessChrome,
	startRenderServer,
	renderVideo,
	renderStills
};
