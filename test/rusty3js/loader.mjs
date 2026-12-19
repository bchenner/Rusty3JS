/**
 * Node ESM module resolution hook for Rusty3JS unit tests.
 * Maps bare `'three'`, `'three/webgpu'`, `'three/tsl'`, `'three/addons/*'`, and `'rusty3js*'`
 * imports directly to `src/` and `examples/jsm/` without requiring a pre-built `build/` folder.
 *
 * Usage:
 *   node --import ./test/rusty3js/loader.mjs --test test/rusty3js/*.test.mjs
 */

import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), '../..' );

const EXACT = {
	'three': pathToFileURL( path.join( ROOT, 'src/Three.js' ) ).href,
	'three/webgpu': pathToFileURL( path.join( ROOT, 'src/Three.WebGPU.js' ) ).href,
	'three/tsl': pathToFileURL( path.join( ROOT, 'src/Three.TSL.js' ) ).href,
	'rusty3js': pathToFileURL( path.join( ROOT, 'src/Three.js' ) ).href,
	'rusty3js/webgpu': pathToFileURL( path.join( ROOT, 'src/Three.WebGPU.js' ) ).href,
	'rusty3js/tsl': pathToFileURL( path.join( ROOT, 'src/Three.TSL.js' ) ).href,
	'rusty3js/offline': pathToFileURL( path.join( ROOT, 'examples/jsm/offline/Offline.js' ) ).href,
	'rusty3js/cine': pathToFileURL( path.join( ROOT, 'examples/jsm/cine/Cine.js' ) ).href,
	'rusty3js/animation': pathToFileURL( path.join( ROOT, 'examples/jsm/animation/Animation.js' ) ).href,
	'rusty3js/scene': pathToFileURL( path.join( ROOT, 'examples/jsm/scene/Scene.js' ) ).href,
	'rusty3js/stylized': pathToFileURL( path.join( ROOT, 'examples/jsm/tsl/stylized/Stylized.js' ) ).href
};

registerHooks( {

	resolve( specifier, context, nextResolve ) {

		if ( EXACT[ specifier ] ) {

			return { url: EXACT[ specifier ], shortCircuit: true };

		}

		if ( specifier.startsWith( 'three/addons/' ) ) {

			const rel = specifier.slice( 'three/addons/'.length );
			return { url: pathToFileURL( path.join( ROOT, 'examples/jsm', rel ) ).href, shortCircuit: true };

		}

		if ( specifier.startsWith( 'rusty3js/addons/' ) ) {

			const rel = specifier.slice( 'rusty3js/addons/'.length );
			return { url: pathToFileURL( path.join( ROOT, 'examples/jsm', rel ) ).href, shortCircuit: true };

		}

		return nextResolve( specifier, context );

	}

} );
