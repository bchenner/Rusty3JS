#!/usr/bin/env node
/**
 * Rusty3JS headless offline render CLI.
 *
 * Usage:
 *   rusty3js-render video    <pagePath> <out.mp4> --from 0 --to 119 [--root .] [--webgl] [--bitrate 25000000]
 *   rusty3js-render stills   <pagePath> <outDir>  --frames 0,30,60 [--root .] [--webgl]
 *   rusty3js-render manifest <film.json> <out.mp4> --page <pagePath> [--root .] [--max-chunk-frames 300] [--keep-chunks] [--verbose]
 */

import path from 'node:path';
import { renderManifest, renderStills, renderVideo } from '../examples/jsm/offline/HeadlessRunner.js';

const USAGE = [
	'Usage:',
	'  rusty3js-render video    <pagePath> <out.mp4> --from 0 --to 119 [--root .] [--webgl] [--bitrate 25000000]',
	'  rusty3js-render stills   <pagePath> <outDir>  --frames 0,30,60 [--root .] [--webgl]',
	'  rusty3js-render manifest <film.json> <out.mp4> --page <pagePath> [--root .] [--max-chunk-frames 300] [--keep-chunks] [--verbose]'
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

if ( ! [ 'video', 'stills', 'manifest' ].includes( mode ) || ! argv[ 1 ] || ! argv[ 2 ] || argv[ 1 ].startsWith( '--' ) || argv[ 2 ].startsWith( '--' ) ) {

	console.error( USAGE );
	process.exit( 2 );

}

const rootDir = path.resolve( getOpt( '--root', process.cwd() ) );
const webgpu = ! hasFlag( '--webgl' );
const verbose = hasFlag( '--verbose' );
const chromePath = getOpt( '--chrome', undefined );

try {

	if ( mode === 'video' ) {

		const pagePath = argv[ 1 ];
		const outTarget = argv[ 2 ];
		const fromFrame = Number( getOpt( '--from', '0' ) );
		const toFrame = Number( getOpt( '--to', '119' ) );
		const bitrate = Number( getOpt( '--bitrate', '25000000' ) );
		const res = await renderVideo( {
			rootDir,
			pagePath,
			outputPath: outTarget,
			fromFrame,
			toFrame,
			bitrate,
			webgpu,
			chromePath,
			verbose
		} );

		console.log( `Rendered ${ res.frames } frames -> ${ res.outputPath } in ${ ( res.totalWallMs / 1000 ).toFixed( 2 ) }s (${ res.fpsTotal.toFixed( 1 ) } fps total, ${ res.fps.toFixed( 1 ) } fps steady)` );

	} else if ( mode === 'stills' ) {

		const pagePath = argv[ 1 ];
		const outTarget = argv[ 2 ];
		const frames = getOpt( '--frames', '0' ).split( ',' ).map( Number );
		const files = await renderStills( {
			rootDir,
			pagePath,
			outDir: outTarget,
			frames,
			webgpu,
			chromePath,
			verbose
		} );

		console.log( `Rendered ${ files.length } stills -> ${ path.resolve( outTarget ) }` );

	} else {

		const manifestPath = argv[ 1 ];
		const outputPath = argv[ 2 ];
		const pagePath = getOpt( '--page', '' );

		if ( ! pagePath ) {

			console.error( 'Error: "manifest" subcommand requires --page <pagePath>.\n\n' + USAGE );
			process.exit( 2 );

		}

		const maxChunkFrames = Number( getOpt( '--max-chunk-frames', '300' ) );
		const keepChunks = hasFlag( '--keep-chunks' );
		const bitrateOpt = getOpt( '--bitrate', undefined );
		const bitrate = bitrateOpt !== undefined ? Number( bitrateOpt ) : undefined;
		const webgpuOverride = hasFlag( '--webgl' ) ? false : ( hasFlag( '--webgpu' ) ? true : undefined );

		const res = await renderManifest( {
			manifestPath,
			rootDir,
			pagePath,
			outputPath,
			maxChunkFrames,
			keepChunks,
			webgpu: webgpuOverride,
			bitrate,
			chromePath,
			verbose,
			onChunkProgress: ( info ) => {

				if ( verbose ) {

					console.log( `[manifest] chunk ${ info.chunkIndex + 1 }/${ info.totalChunks } (${ info.chunk.chunkId }, frames ${ info.chunk.fromFrame }..${ info.chunk.toFrame }) -> ${ info.outputPath }` );

				}

			}
		} );

		console.log( `Rendered manifest "${ res.manifestName }" (${ res.totalFrames } frames across ${ res.chunks.length } chunk(s)) -> ${ res.outputPath } in ${ ( res.totalWallMs / 1000 ).toFixed( 2 ) }s (${ res.fpsTotal.toFixed( 1 ) } fps total)` );

	}

} catch ( err ) {

	console.error( err.stack || err.message || err );
	process.exit( 1 );

}
