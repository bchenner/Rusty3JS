#!/usr/bin/env node
/**
 * Rusty3JS headless offline render CLI.
 *
 * Usage:
 *   rusty3js-render video  <pagePath> <out.mp4> --from 0 --to 119 [--root .] [--webgl] [--bitrate 25000000]
 *   rusty3js-render stills <pagePath> <outDir>  --frames 0,30,60 [--root .] [--webgl]
 */

import path from 'node:path';
import { renderStills, renderVideo } from '../examples/jsm/offline/HeadlessRunner.js';

const argv = process.argv.slice( 2 );
const mode = argv[ 0 ];

function getOpt( flag, fallback ) {

	const idx = argv.indexOf( flag );
	return idx >= 0 && argv[ idx + 1 ] ? argv[ idx + 1 ] : fallback;

}

const hasFlag = ( flag ) => argv.includes( flag );

if ( ! [ 'video', 'stills' ].includes( mode ) || ! argv[ 1 ] || ! argv[ 2 ] ) {

	console.error( 'Usage:\n  rusty3js-render video  <pagePath> <out.mp4> --from 0 --to 119 [--root .] [--webgl] [--bitrate 25000000]\n  rusty3js-render stills <pagePath> <outDir>  --frames 0,30,60 [--root .] [--webgl]' );
	process.exit( 2 );

}

const pagePath = argv[ 1 ];
const outTarget = argv[ 2 ];
const rootDir = path.resolve( getOpt( '--root', process.cwd() ) );
const webgpu = ! hasFlag( '--webgl' );
const verbose = hasFlag( '--verbose' );

try {

	if ( mode === 'video' ) {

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
			verbose
		} );

		console.log( `Rendered ${ res.frames } frames -> ${ res.outputPath } in ${ ( res.totalWallMs / 1000 ).toFixed( 2 ) }s (${ res.fpsTotal.toFixed( 1 ) } fps total, ${ res.fps.toFixed( 1 ) } fps steady)` );

	} else {

		const frames = getOpt( '--frames', '0' ).split( ',' ).map( Number );
		const files = await renderStills( {
			rootDir,
			pagePath,
			outDir: outTarget,
			frames,
			webgpu,
			verbose
		} );

		console.log( `Rendered ${ files.length } stills -> ${ path.resolve( outTarget ) }` );

	}

} catch ( err ) {

	console.error( err.stack || err.message || err );
	process.exit( 1 );

}
