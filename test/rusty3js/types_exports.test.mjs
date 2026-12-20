import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), '../..' );
const TYPES_DIR = path.join( ROOT, 'types', 'rusty3js' );

const BARRELS = [
	{
		name: 'offline',
		jsPath: 'examples/jsm/offline/Offline.js',
		dtsFile: 'offline.d.ts'
	},
	{
		name: 'offline-webgpu',
		jsPath: 'examples/jsm/offline/OfflineWebGPU.js',
		dtsFile: 'offline-webgpu.d.ts'
	},
	{
		name: 'cine',
		jsPath: 'examples/jsm/cine/Cine.js',
		dtsFile: 'cine.d.ts'
	},
	{
		name: 'cine-webgpu',
		jsPath: 'examples/jsm/cine/CineWebGPU.js',
		dtsFile: 'cine-webgpu.d.ts'
	},
	{
		name: 'animation',
		jsPath: 'examples/jsm/animation/Animation.js',
		dtsFile: 'animation.d.ts'
	},
	{
		name: 'scene',
		jsPath: 'examples/jsm/scene/Scene.js',
		dtsFile: 'scene.d.ts'
	},
	{
		name: 'stylized',
		jsPath: 'examples/jsm/tsl/stylized/Stylized.js',
		dtsFile: 'stylized.d.ts'
	},
	{
		name: 'fx',
		jsPath: 'examples/jsm/fx/FX.js',
		dtsFile: 'fx.d.ts'
	},
	{
		name: 'mograph',
		jsPath: 'examples/jsm/mograph/MoGraph.js',
		dtsFile: 'mograph.d.ts'
	},
	{
		name: '2d',
		jsPath: 'examples/jsm/2d/TwoD.js',
		dtsFile: '2d.d.ts'
	},
	{
		name: '2d-webgpu',
		jsPath: 'examples/jsm/2d/TwoDWebGPU.js',
		dtsFile: '2d-webgpu.d.ts'
	},
	{
		name: 'wasm',
		jsPath: 'examples/jsm/wasm/RustyWasmCore.js',
		dtsFile: 'wasm.d.ts'
	}
];

const NODE_OFFLINE_MODULES = [
	'examples/jsm/offline/CaptureServer.js',
	'examples/jsm/offline/HeadlessRunner.js',
	'examples/jsm/offline/AudioTrackMuxer.js',
	'examples/jsm/offline/SoundFXSynth.js',
	'examples/jsm/offline/BlueprintAudioScorer.js',
	'examples/jsm/offline/CaptionBurner.js',
	'examples/jsm/offline/RenderQueue.js',
	'examples/jsm/offline/FrameQualityMetrics.js',
	'examples/jsm/offline/VideoFrameBridge.js'
];

/**
 * Strips line and block comments from TypeScript declaration source while preserving
 * string literals and newlines.
 *
 * @param {string} source - Raw `.d.ts` source text.
 * @return {string} Comment-stripped source text.
 */
function stripComments( source ) {

	let out = '';
	let i = 0;
	let inQuote = null;

	while ( i < source.length ) {

		const ch = source[ i ];
		const next = source[ i + 1 ];

		if ( inQuote !== null ) {

			out += ch;

			if ( ch === '\\' && i + 1 < source.length ) {

				out += next;
				i += 2;
				continue;

			}

			if ( ch === inQuote ) {

				inQuote = null;

			}

			i ++;
			continue;

		}

		if ( ch === '\'' || ch === '"' || ch === '`' ) {

			inQuote = ch;
			out += ch;
			i ++;
			continue;

		}

		if ( ch === '/' && next === '/' ) {

			i += 2;

			while ( i < source.length && source[ i ] !== '\n' ) i ++;

			continue;

		}

		if ( ch === '/' && next === '*' ) {

			i += 2;

			while ( i + 1 < source.length && ! ( source[ i ] === '*' && source[ i + 1 ] === '/' ) ) {

				if ( source[ i ] === '\n' ) out += '\n';
				i ++;

			}

			i += 2;
			continue;

		}

		out += ch;
		i ++;

	}

	return out;

}

/**
 * Verifies balanced `{}`, `()`, `[]`, and string literals in a `.d.ts` source file.
 *
 * @param {string} source - Raw `.d.ts` text.
 * @param {string} filename - File label for diagnostics.
 */
function assertBalancedDelimiters( source, filename ) {

	const cleaned = stripComments( source );
	const stack = [];
	const pairs = { '}': '{', ')': '(', ']': '[' };
	let inQuote = null;
	let line = 1;

	for ( let i = 0; i < cleaned.length; i ++ ) {

		const ch = cleaned[ i ];

		if ( ch === '\n' ) line ++;

		if ( inQuote !== null ) {

			if ( ch === '\\' ) {

				i ++;
				continue;

			}

			if ( ch === inQuote ) inQuote = null;
			continue;

		}

		if ( ch === '\'' || ch === '"' || ch === '`' ) {

			inQuote = ch;
			continue;

		}

		if ( ch === '{' || ch === '(' || ch === '[' ) {

			stack.push( { ch, line } );

		} else if ( ch === '}' || ch === ')' || ch === ']' ) {

			const top = stack.pop();
			assert.ok(
				top && top.ch === pairs[ ch ],
				`${ filename }:${ line } unexpected closing "${ ch }" (stack top: ${ top ? `${ top.ch }@${ top.line }` : 'empty' })`
			);

		}

	}

	assert.equal( inQuote, null, `${ filename }: unterminated string literal (${ inQuote })` );
	assert.equal(
		stack.length,
		0,
		`${ filename }: unclosed delimiter(s): ${ stack.map( ( s ) => `${ s.ch }@${ s.line }` ).join( ', ' ) }`
	);

}

/**
 * Resolves a relative TypeScript `.d.ts` module specifier (`'./cine'`, `'./cine.js'`, `'./cine.d.ts'`)
 * to an absolute `.d.ts` file path.
 *
 * @param {string} fromFile - Absolute path of importing `.d.ts` file.
 * @param {string} specifier - Relative module specifier.
 * @return {string} Absolute `.d.ts` file path.
 */
function resolveDtsPath( fromFile, specifier ) {

	const dir = path.dirname( fromFile );
	let base = specifier;

	if ( base.endsWith( '.js' ) ) {

		base = base.slice( 0, - 3 ) + '.d.ts';

	} else if ( ! base.endsWith( '.d.ts' ) ) {

		base = base + '.d.ts';

	}

	return path.resolve( dir, base );

}

/**
 * Extracts all exported runtime value symbols and type/interface names from a `.d.ts` file,
 * recursively following `export * from '...'` and named `export { ... }` re-exports.
 *
 * @param {string} dtsPath - Absolute path to the `.d.ts` file.
 * @param {Set<string>} [visited] - Visited file paths to guard against cycles.
 * @return {{ valueExports: Set<string>, typeExports: Set<string>, starReExports: string[] }} Parsed export sets.
 */
function parseDtsExports( dtsPath, visited = new Set() ) {

	const absPath = path.resolve( dtsPath );
	const valueExports = new Set();
	const typeExports = new Set();
	const starReExports = [];

	if ( visited.has( absPath ) ) {

		return { valueExports, typeExports, starReExports };

	}

	visited.add( absPath );

	const raw = readFileSync( absPath, 'utf8' );
	const cleaned = stripComments( raw );

	// 1. Direct runtime declarations: export declare (abstract)? (class|function|const|let|var|enum|namespace) Name
	const valueDeclRe = /^\s*export\s+(?:declare\s+)?(?:abstract\s+)?(?:class|function|const|let|var|enum|namespace)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm;
	let match;

	while ( ( match = valueDeclRe.exec( cleaned ) ) !== null ) {

		valueExports.add( match[ 1 ] );

	}

	// 2. Type / interface declarations: export (declare)? (interface|type) Name
	const typeDeclRe = /^\s*export\s+(?:declare\s+)?(?:interface|type)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm;

	while ( ( match = typeDeclRe.exec( cleaned ) ) !== null ) {

		typeExports.add( match[ 1 ] );

	}

	// 3. Named re-exports: export (type)? { A, B as C } (from '...')?
	const namedExportRe = /^\s*export\s+(type\s+)?\{([^}]*)\}(?:\s*from\s*['"]([^'"]+)['"])?/gm;

	while ( ( match = namedExportRe.exec( cleaned ) ) !== null ) {

		const isTypeOnly = Boolean( match[ 1 ] );
		const body = match[ 2 ];
		const entries = body.split( ',' );

		for ( let i = 0; i < entries.length; i ++ ) {

			const item = entries[ i ].trim();
			if ( item.length === 0 ) continue;

			const isItemType = isTypeOnly || /^type\s+/.test( item );
			const normalized = item.replace( /^type\s+/, '' ).trim();
			const aliasParts = normalized.split( /\s+as\s+/ );
			const exportedName = ( aliasParts[ 1 ] || aliasParts[ 0 ] ).trim();

			if ( ! /^[A-Za-z_$][A-Za-z0-9_$]*$/.test( exportedName ) ) continue;

			if ( isItemType ) {

				typeExports.add( exportedName );

			} else {

				valueExports.add( exportedName );

			}

		}

	}

	// 4. Wildcard re-exports: export * from './cine.js' (excluding namespace `export * as ns from ...`)
	const starRe = /^\s*export\s+\*\s+from\s+['"]([^'"]+)['"]/gm;

	while ( ( match = starRe.exec( cleaned ) ) !== null ) {

		const spec = match[ 1 ];
		starReExports.push( spec );

		if ( spec.startsWith( '.' ) ) {

			const targetPath = resolveDtsPath( absPath, spec );
			assert.ok( existsSync( targetPath ), `${ absPath }: re-export target "${ spec }" not found at ${ targetPath }` );
			const nested = parseDtsExports( targetPath, visited );

			for ( const sym of nested.valueExports ) valueExports.add( sym );
			for ( const sym of nested.typeExports ) typeExports.add( sym );

		}

	}

	return { valueExports, typeExports, starReExports };

}

/**
 * Loads an ESM module relative to the repository root and returns its sorted named exports (excluding `default`).
 *
 * @param {string} relPath - Path relative to repository root.
 * @return {Promise<string[]>} Sorted named export list.
 */
async function loadRuntimeExports( relPath ) {

	const absPath = path.join( ROOT, relPath );
	const mod = await import( pathToFileURL( absPath ).href );
	return Object.keys( mod ).filter( ( k ) => k !== 'default' ).sort();

}

describe( 'Rusty3JS TypeScript Declarations (Phase 32)', () => {

	it( 'all 12 declaration files exist and have balanced delimiters and valid syntax', () => {

		const allDtsFiles = [ ...BARRELS.map( ( b ) => b.dtsFile ), 'index.d.ts' ];

		for ( let i = 0; i < allDtsFiles.length; i ++ ) {

			const file = allDtsFiles[ i ];
			const fullPath = path.join( TYPES_DIR, file );
			assert.ok( existsSync( fullPath ), `Missing declaration file: types/rusty3js/${ file }` );

			const content = readFileSync( fullPath, 'utf8' );
			assert.ok( content.trim().length > 0, `Declaration file is empty: ${ file }` );
			assertBalancedDelimiters( content, file );

			// Guard against lazy `export declare const X: any;` stubs
			const stripped = stripComments( content );
			const lazyAnyMatch = /^\s*export\s+declare\s+const\s+[A-Za-z_$][A-Za-z0-9_$]*\s*:\s*any\b/m.exec( stripped );
			assert.equal( lazyAnyMatch, null, `${ file }: found lazy ": any" constant stub (${ lazyAnyMatch ? lazyAnyMatch[ 0 ] : '' })` );

		}

	} );

	for ( let b = 0; b < BARRELS.length; b ++ ) {

		const barrel = BARRELS[ b ];

		it( `${ barrel.name } (${ barrel.dtsFile }) covers 100% of runtime exports in ${ barrel.jsPath }`, async () => {

			const runtimeExports = await loadRuntimeExports( barrel.jsPath );
			assert.ok( runtimeExports.length > 0, `${ barrel.jsPath } exported zero symbols` );

			const dtsPath = path.join( TYPES_DIR, barrel.dtsFile );
			const parsed = parseDtsExports( dtsPath );

			const missing = runtimeExports.filter( ( sym ) => ! parsed.valueExports.has( sym ) );
			assert.deepEqual(
				missing,
				[],
				`${ barrel.dtsFile } is missing TypeScript declarations for runtime exports: ${ missing.join( ', ' ) }`
			);

			// Also verify bidirectional parity (no phantom runtime declarations outside barrel + Node offline utilities)
			const allowedRuntime = new Set( runtimeExports );

			if ( barrel.name === 'offline' || barrel.name === 'offline-webgpu' ) {

				for ( let n = 0; n < NODE_OFFLINE_MODULES.length; n ++ ) {

					const nodeExports = await loadRuntimeExports( NODE_OFFLINE_MODULES[ n ] );

					for ( let k = 0; k < nodeExports.length; k ++ ) {

						allowedRuntime.add( nodeExports[ k ] );

					}

				}

			}

			const extra = Array.from( parsed.valueExports ).filter( ( sym ) => ! allowedRuntime.has( sym ) ).sort();
			assert.deepEqual(
				extra,
				[],
				`${ barrel.dtsFile } declares unexpected runtime exports not in JS module: ${ extra.join( ', ' ) }`
			);

		} );

	}

	it( 'offline.d.ts covers 100% of the 5 Node-only offline utility modules', async () => {

		const parsed = parseDtsExports( path.join( TYPES_DIR, 'offline.d.ts' ) );
		const missing = [];

		for ( let i = 0; i < NODE_OFFLINE_MODULES.length; i ++ ) {

			const modPath = NODE_OFFLINE_MODULES[ i ];
			const exportsList = await loadRuntimeExports( modPath );

			for ( let j = 0; j < exportsList.length; j ++ ) {

				if ( ! parsed.valueExports.has( exportsList[ j ] ) ) {

					missing.push( `${ path.basename( modPath ) }:${ exportsList[ j ] }` );

				}

			}

		}

		assert.deepEqual(
			missing,
			[],
			`offline.d.ts is missing Node-only offline utility exports: ${ missing.join( ', ' ) }`
		);

	} );

	it( 'cine-webgpu.d.ts, offline-webgpu.d.ts, and 2d-webgpu.d.ts re-export their base declarations cleanly', () => {

		const cineWebGPU = parseDtsExports( path.join( TYPES_DIR, 'cine-webgpu.d.ts' ) );
		assert.ok(
			cineWebGPU.starReExports.some( ( s ) => s === './cine' || s === './cine.js' ),
			'cine-webgpu.d.ts must re-export from ./cine(.js)'
		);

		const offlineWebGPU = parseDtsExports( path.join( TYPES_DIR, 'offline-webgpu.d.ts' ) );
		assert.ok(
			offlineWebGPU.starReExports.some( ( s ) => s === './offline' || s === './offline.js' ),
			'offline-webgpu.d.ts must re-export from ./offline(.js)'
		);

		const twoDWebGPU = parseDtsExports( path.join( TYPES_DIR, '2d-webgpu.d.ts' ) );
		assert.ok(
			twoDWebGPU.starReExports.some( ( s ) => s === './2d' || s === './2d.js' ),
			'2d-webgpu.d.ts must re-export from ./2d(.js)'
		);

	} );

	it( 'index.d.ts references all 12 subpath declaration modules', () => {

		const indexPath = path.join( TYPES_DIR, 'index.d.ts' );
		const stripped = stripComments( readFileSync( indexPath, 'utf8' ) );
		const expectedSpecs = BARRELS.map( ( b ) => b.dtsFile.replace( /\.d\.ts$/, '' ) );

		for ( let i = 0; i < expectedSpecs.length; i ++ ) {

			const stem = expectedSpecs[ i ];
			const pattern = new RegExp( `from\\s+['"]\\./${ stem }(?:\\.js)?['"]` );
			assert.ok(
				pattern.test( stripped ),
				`index.d.ts does not reference subpath module "./${ stem }.js"`
			);

		}

	} );

	it( 'all 13 .d.ts files pass strict TypeScript compiler validation when typescript is installed', async () => {

		let ts = null;

		try {

			const mod = await import( 'typescript' );
			ts = mod.default || mod;

		} catch {

			// TypeScript not installed in this environment; Node-based structural & parity checks above still ran.
			return;

		}

		const allFiles = [ ...BARRELS.map( ( b ) => b.dtsFile ), 'index.d.ts' ].map( ( f ) => path.join( TYPES_DIR, f ) );
		const configs = [
			{
				label: 'NodeNext',
				options: {
					noEmit: true,
					strict: true,
					skipLibCheck: false,
					target: ts.ScriptTarget.ES2022,
					module: ts.ModuleKind.NodeNext,
					moduleResolution: ts.ModuleResolutionKind.NodeNext
				}
			},
			{
				label: 'Bundler',
				options: {
					noEmit: true,
					strict: true,
					skipLibCheck: false,
					target: ts.ScriptTarget.ES2022,
					module: ts.ModuleKind.ESNext,
					moduleResolution: ts.ModuleResolutionKind.Bundler
				}
			}
		];

		for ( let c = 0; c < configs.length; c ++ ) {

			const { label, options } = configs[ c ];
			const program = ts.createProgram( allFiles, options );
			const diagnostics = ts.getPreEmitDiagnostics( program );
			const formatted = diagnostics.map( ( d ) => {

				const msg = ts.flattenDiagnosticMessageText( d.messageText, '\n' );

				if ( d.file && d.start !== undefined ) {

					const pos = d.file.getLineAndCharacterOfPosition( d.start );
					return `${ path.basename( d.file.fileName ) }:${ pos.line + 1 }:${ pos.character + 1 } TS${ d.code }: ${ msg }`;

				}

				return `TS${ d.code }: ${ msg }`;

			} );

			assert.deepEqual(
				formatted,
				[],
				`TypeScript (${ label }) reported diagnostics:\n${ formatted.join( '\n' ) }`
			);

		}

	} );

} );
