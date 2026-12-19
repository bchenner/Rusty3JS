#!/usr/bin/env node
/**
 * Rusty3JS headless offline render CLI.
 *
 * Usage:
 *   rusty3js-render video      <pagePath> <out.mp4>          --from 0 --to 119 [--root .] [--webgl] [--bitrate 25000000]
 *   rusty3js-render stills     <pagePath> <outDir>           --frames 0,30,60 [--root .] [--webgl]
 *   rusty3js-render manifest   <film.json> <out.mp4>         --page <pagePath> [--root .] [--max-chunk-frames 300] [--keep-chunks] [--verbose]
 *   rusty3js-render storyboard <film.json> <out.html|out.svg> --page <pagePath> [--frames-per-shot 3] [--root .] [--webgl]
 *   rusty3js-render blueprint  <movie.json> <out.mp4>        [--root .] [--page /examples/rusty3js_blueprint_player.html] [--samples 4] [--with-audio] [--with-sfx] [--with-voiceover] [--audio-style CINEMA_PULSE|EXPLAINER_BEAT|AMBIENT_PAD] [--with-captions] [--caption-style STUDIO_CLEAN|VIRAL_POP|CINEMA_SUBTITLE|DOC_LOWER_THIRD] [--karaoke] [--bitrate 24000000] [--webgl] [--verbose]
 */

import fs from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { renderManifest, renderStills, renderVideo } from '../examples/jsm/offline/HeadlessRunner.js';
import { generateSynthTrack, muxAudioVideo } from '../examples/jsm/offline/AudioTrackMuxer.js';
import { scoreMovieBlueprint } from '../examples/jsm/offline/BlueprintAudioScorer.js';
import { CAPTION_STYLES, burnCaptions } from '../examples/jsm/offline/CaptionBurner.js';

const REPO_ROOT = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), '..' );
const DEFAULT_BLUEPRINT_PAGE = '/examples/rusty3js_blueprint_player.html';
const VALID_AUDIO_STYLES = [ 'CINEMA_PULSE', 'EXPLAINER_BEAT', 'AMBIENT_PAD' ];

let _threeHookRegistered = false;

/**
 * Registers a local Node ESM resolution hook mapping `'three'`, `'three/webgpu'`,
 * `'three/tsl'`, and `'three/addons/*'` directly to this repository checkout when
 * invoked in plain Node without `--import loader.mjs`.
 *
 * @return {Promise<boolean>} Whether the hook is registered and available.
 */
async function ensureThreeImportHook() {

	if ( _threeHookRegistered ) return true;

	const threeEntry = path.join( REPO_ROOT, 'src', 'Three.js' );

	if ( ! existsSync( threeEntry ) ) return false;

	const mod = await import( 'node:module' );

	if ( typeof mod.registerHooks !== 'function' ) return false;

	const exact = {
		'three': pathToFileURL( threeEntry ).href,
		'three/webgpu': pathToFileURL( path.join( REPO_ROOT, 'src', 'Three.WebGPU.js' ) ).href,
		'three/tsl': pathToFileURL( path.join( REPO_ROOT, 'src', 'Three.TSL.js' ) ).href
	};

	mod.registerHooks( {

		resolve( specifier, context, nextResolve ) {

			if ( exact[ specifier ] ) {

				return { url: exact[ specifier ], shortCircuit: true };

			}

			if ( specifier.startsWith( 'three/addons/' ) ) {

				const rel = specifier.slice( 'three/addons/'.length );
				return { url: pathToFileURL( path.join( REPO_ROOT, 'examples', 'jsm', rel ) ).href, shortCircuit: true };

			}

			return nextResolve( specifier, context );

		}

	} );

	_threeHookRegistered = true;
	return true;

}

/**
 * Lazily imports a module that depends on `'three'`, falling back to the local
 * repository resolution hook when running in plain Node.
 *
 * @param {string} modulePath - Relative module specifier from `bin/rusty3js-render.mjs`.
 * @return {Promise<Object>} Loaded module namespace.
 */
async function importWithThreeFallback( modulePath ) {

	try {

		return await import( modulePath );

	} catch ( err ) {

		if ( err && err.code === 'ERR_MODULE_NOT_FOUND' ) {

			if ( await ensureThreeImportHook() ) {

				return await import( modulePath );

			}

		}

		throw err;

	}

}

async function loadStoryboarder() {

	return await importWithThreeFallback( '../examples/jsm/cine/Storyboarder.js' );

}

async function loadMovieBlueprint() {

	return await importWithThreeFallback( '../examples/jsm/scene/MovieBlueprint.js' );

}

const USAGE = [
	'Usage:',
	'  rusty3js-render video <pagePath> <out.mp4> --from 0 --to 119 [--root .] [--webgl] [--bitrate 25000000]',
	'  rusty3js-render stills <pagePath> <outDir> --frames 0,30,60 [--root .] [--webgl]',
	'  rusty3js-render manifest <film.json> <out.mp4> --page <pagePath> [--root .] [--max-chunk-frames 300] [--keep-chunks] [--verbose]',
	'  rusty3js-render storyboard <film.json> <out.html|out.svg> --page <pagePath> [--frames-per-shot 3] [--root .] [--webgl]',
	'  rusty3js-render blueprint <movie.json> <out.mp4> [--root .] [--page /examples/rusty3js_blueprint_player.html] [--samples 4] [--with-audio] [--with-sfx] [--with-voiceover] [--audio-style CINEMA_PULSE|EXPLAINER_BEAT|AMBIENT_PAD] [--with-captions] [--caption-style STUDIO_CLEAN|VIRAL_POP|CINEMA_SUBTITLE|DOC_LOWER_THIRD] [--karaoke] [--bitrate 24000000] [--webgl] [--verbose]'
].join( '\n' );

/**
 * Checks whether `targetPath` resides strictly inside `parentDir`.
 *
 * @param {string} targetPath - Resolved file path.
 * @param {string} parentDir - Resolved directory path.
 * @return {boolean} `true` if `targetPath` is inside `parentDir`.
 */
function isPathInsideDir( targetPath, parentDir ) {

	const rel = path.relative( parentDir, targetPath );
	return rel.length > 0 && rel !== '..' && ! rel.startsWith( '..' + path.sep ) && ! path.isAbsolute( rel );

}

/**
 * Computes deterministic timing and resolution metadata from a validated, normalized
 * MovieBlueprint object (mirroring `compileMovieBlueprint` frame planning).
 *
 * @param {Object} normalized - Normalized blueprint returned by `validateMovieBlueprint`.
 * @return {{ fps: number, width: number, height: number, totalFrames: number, duration: number }} Timing and resolution summary.
 */
function computeBlueprintTiming( normalized ) {

	const fps = Math.max( 1, Number( normalized.fps || 30 ) );
	const width = Math.max( 160, Number( normalized.width || 1280 ) );
	const height = Math.max( 90, Number( normalized.height || 720 ) );

	let totalFrames = 0;

	if ( Array.isArray( normalized.shots ) && normalized.shots.length > 0 ) {

		for ( let i = 0; i < normalized.shots.length; i ++ ) {

			const shot = normalized.shots[ i ];
			const frames = Number.isInteger( shot.durationFrames ) && shot.durationFrames > 0
				? shot.durationFrames
				: Math.max( 1, Math.round( ( shot.duration || 0 ) * fps ) );
			totalFrames += frames;

		}

	} else if ( Array.isArray( normalized.dialogue ) && normalized.dialogue.length > 0 ) {

		const hasTwoActorBlocking = Boolean(
			( normalized.blocking && Array.isArray( normalized.blocking.actors ) && normalized.blocking.actors.length === 2 ) ||
			( Array.isArray( normalized.cast ) && normalized.cast.length >= 2 )
		);

		if ( hasTwoActorBlocking ) {

			const sortedBeats = normalized.dialogue.slice().sort( ( a, b ) => a.start - b.start );
			let timelineCursor = 0;

			for ( let i = 0; i < sortedBeats.length; i ++ ) {

				const beat = sortedBeats[ i ];

				if ( beat.start > timelineCursor + ( 0.5 / fps ) ) {

					const gapDur = beat.start - timelineCursor;
					totalFrames += Math.max( 1, Math.round( gapDur * fps ) );
					timelineCursor = beat.start;

				}

				const beatFrames = Number.isInteger( beat.durationFrames ) && beat.durationFrames > 0
					? beat.durationFrames
					: Math.max( 1, Math.round( ( beat.duration || 0 ) * fps ) );
				totalFrames += beatFrames;
				timelineCursor = Math.max( timelineCursor, beat.start + beat.duration );

			}

		} else {

			for ( let i = 0; i < normalized.dialogue.length; i ++ ) {

				const beat = normalized.dialogue[ i ];
				const beatFrames = Number.isInteger( beat.durationFrames ) && beat.durationFrames > 0
					? beat.durationFrames
					: Math.max( 1, Math.round( ( beat.duration || 0 ) * fps ) );
				totalFrames += beatFrames;

			}

		}

	} else {

		const totalDurationSec = typeof normalized.duration === 'number' && Number.isFinite( normalized.duration ) && normalized.duration > 0
			? normalized.duration
			: 4.0;
		totalFrames = Math.max( 2, Math.round( totalDurationSec * fps ) );

	}

	totalFrames = Math.max( 1, totalFrames );

	return {
		fps,
		width,
		height,
		totalFrames,
		duration: totalFrames / fps
	};

}

/**
 * Extracts chronologically ordered caption cues (`{ start, end, text, speaker? }`)
 * directly from a MovieBlueprint's `dialogue` array for `CaptionBurner`.
 *
 * @param {Object} blueprint - Validated/normalized (or raw) MovieBlueprint object.
 * @return {Array<{ start: number, end: number, text: string, speaker?: string }>} Timed caption cues.
 */
function extractBlueprintCaptionCues( blueprint ) {

	if ( ! blueprint || ! Array.isArray( blueprint.dialogue ) ) return [];

	const fps = typeof blueprint.fps === 'number' && Number.isFinite( blueprint.fps ) && blueprint.fps > 0
		? blueprint.fps
		: 30;
	const cues = [];
	let cursor = 0;

	for ( let i = 0; i < blueprint.dialogue.length; i ++ ) {

		const beat = blueprint.dialogue[ i ];
		if ( ! beat || typeof beat !== 'object' ) continue;

		const start = typeof beat.start === 'number' && Number.isFinite( beat.start ) && beat.start >= 0
			? beat.start
			: cursor;

		let duration = 0;

		if ( typeof beat.duration === 'number' && Number.isFinite( beat.duration ) && beat.duration > 0 ) {

			duration = beat.duration;

		} else if ( Number.isInteger( beat.durationFrames ) && beat.durationFrames > 0 ) {

			duration = beat.durationFrames / fps;

		}

		cursor = Math.max( cursor, start + duration );

		const rawText = typeof beat.text === 'string' ? beat.text.trim() : '';
		if ( rawText.length === 0 || duration <= 0 ) continue;

		const cue = {
			start,
			end: start + duration,
			text: rawText
		};

		const rawSpeaker = typeof beat.speaker === 'string'
			? beat.speaker.trim()
			: ( typeof beat.actor === 'string' ? beat.actor.trim() : '' );

		if ( rawSpeaker.length > 0 ) {

			cue.speaker = rawSpeaker;

		}

		cues.push( cue );

	}

	cues.sort( ( a, b ) => a.start - b.start );

	return cues;

}

/**
 * Resolves how the render HTTP server should address `absBlueprintPath`.
 *
 * @param {string} absBlueprintPath - Resolved absolute path to the blueprint JSON file.
 * @param {string} rootDir - Resolved workspace root served at `/`.
 * @param {string} [repoRoot=REPO_ROOT] - Resolved repository root served at `/__rusty3js/`.
 * @return {{ blueprintUrl: ?string, needsStaging: boolean }} Server URL path or staging indicator.
 */
function resolveBlueprintServerUrl( absBlueprintPath, rootDir, repoRoot = REPO_ROOT ) {

	const resolvedBlueprint = path.resolve( absBlueprintPath );
	const resolvedRoot = path.resolve( rootDir );
	const resolvedRepo = path.resolve( repoRoot );

	if ( isPathInsideDir( resolvedBlueprint, resolvedRoot ) ) {

		return {
			blueprintUrl: '/' + path.relative( resolvedRoot, resolvedBlueprint ).replace( /\\/g, '/' ),
			needsStaging: false
		};

	}

	if ( isPathInsideDir( resolvedBlueprint, resolvedRepo ) ) {

		return {
			blueprintUrl: '/__rusty3js/' + path.relative( resolvedRepo, resolvedBlueprint ).replace( /\\/g, '/' ),
			needsStaging: false
		};

	}

	return {
		blueprintUrl: null,
		needsStaging: true
	};

}

/**
 * Builds the blueprint player page URL with `blueprint`, `headless=1`, and `samples` query parameters.
 *
 * @param {string} pagePath - Blueprint player HTML path (with optional existing query params).
 * @param {string} blueprintUrl - Server-relative blueprint JSON URL.
 * @param {number} samples - Accumulation sample budget.
 * @return {string} Target player URL path for `renderVideo`.
 */
function buildBlueprintPagePath( pagePath, blueprintUrl, samples ) {

	const hashIndex = pagePath.indexOf( '#' );
	const hash = hashIndex >= 0 ? pagePath.slice( hashIndex ) : '';
	const withoutHash = hashIndex >= 0 ? pagePath.slice( 0, hashIndex ) : pagePath;
	const sep = withoutHash.includes( '?' ) ? '&' : '?';

	return `${ withoutHash }${ sep }blueprint=${ encodeURIComponent( blueprintUrl ) }&headless=1&samples=${ encodeURIComponent( String( samples ) ) }${ hash }`;

}

/**
 * Reads a CLI option supporting both `--flag value` and `--flag=value` syntax.
 *
 * @param {Array<string>} argv - CLI argument list.
 * @param {string} flag - Flag name including leading `--`.
 * @param {(string|undefined)} fallback - Default value when flag is absent.
 * @return {(string|undefined)} Option value or fallback.
 */
function getOpt( argv, flag, fallback ) {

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
 * @param {Array<string>} argv - CLI argument list.
 * @param {string} flag - Flag name including leading `--`.
 * @return {boolean} Whether the flag is active.
 */
function hasFlag( argv, flag ) {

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
 * Executes the CLI entrypoint for the given `argv` tokens.
 *
 * @param {Array<string>} argv - CLI arguments (`process.argv.slice( 2 )`).
 * @return {Promise<void>} Resolves when command execution finishes.
 */
async function runCli( argv ) {

	if ( argv.includes( '--help' ) || argv.includes( '-h' ) ) {

		console.log( USAGE );
		process.exit( 0 );

	}

	const mode = argv[ 0 ];

	if ( ! [ 'video', 'stills', 'manifest', 'storyboard', 'blueprint' ].includes( mode ) || ! argv[ 1 ] || ! argv[ 2 ] || argv[ 1 ].startsWith( '--' ) || argv[ 2 ].startsWith( '--' ) ) {

		console.error( USAGE );
		process.exit( 2 );

	}

	const rootDir = path.resolve( getOpt( argv, '--root', process.cwd() ) );
	const webgpu = ! hasFlag( argv, '--webgl' );
	const verbose = hasFlag( argv, '--verbose' );
	const chromePath = getOpt( argv, '--chrome', undefined );

	try {

		if ( mode === 'video' ) {

			const pagePath = argv[ 1 ];
			const outTarget = argv[ 2 ];
			const fromFrame = Number( getOpt( argv, '--from', '0' ) );
			const toFrame = Number( getOpt( argv, '--to', '119' ) );
			const bitrate = Number( getOpt( argv, '--bitrate', '25000000' ) );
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
			const frames = getOpt( argv, '--frames', '0' ).split( ',' ).map( Number );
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

		} else if ( mode === 'storyboard' ) {

			const manifestPath = path.resolve( argv[ 1 ] );
			const outputPath = path.resolve( argv[ 2 ] );
			const pagePath = getOpt( argv, '--page', '' );

			if ( ! pagePath ) {

				console.error( 'Error: "storyboard" subcommand requires --page <pagePath>.\n\n' + USAGE );
				process.exit( 2 );

			}

			const framesPerShot = Math.max( 1, Math.floor( Number( getOpt( argv, '--frames-per-shot', '3' ) ) || 3 ) );
			const columns = Math.max( 1, Math.floor( Number( getOpt( argv, '--columns', String( Math.min( framesPerShot, 3 ) ) ) ) || 3 ) );
			const rawManifest = JSON.parse( await fs.readFile( manifestPath, 'utf8' ) );
			const { Storyboarder } = await loadStoryboarder();
			const board = new Storyboarder( rawManifest, { framesPerShot, columns } );
			const panels = board.planKeyframes();
			const uniqueFrames = Array.from( new Set( panels.map( ( p ) => p.frame ) ) ).sort( ( a, b ) => a - b );

			const tmpDir = await fs.mkdtemp( path.join( os.tmpdir(), 'rusty3js-sb-' ) );

			try {

				const renderedFiles = await renderStills( {
					rootDir,
					pagePath,
					outDir: tmpDir,
					frames: uniqueFrames,
					webgpu,
					chromePath,
					verbose
				} );

				const frameDataMap = new Map();

				for ( let i = 0; i < uniqueFrames.length; i ++ ) {

					const buf = await fs.readFile( renderedFiles[ i ] );
					frameDataMap.set( uniqueFrames[ i ], `data:image/png;base64,${ buf.toString( 'base64' ) }` );

				}

				const attachMap = {};

				for ( let i = 0; i < panels.length; i ++ ) {

					const panel = panels[ i ];
					const dataUri = frameDataMap.get( panel.frame );
					if ( dataUri ) attachMap[ `${ panel.shotId }:${ panel.frame }` ] = dataUri;

				}

				board.attachFrames( attachMap );

				await fs.mkdir( path.dirname( outputPath ), { recursive: true } );
				const isSvg = outputPath.toLowerCase().endsWith( '.svg' );
				const content = isSvg ? board.generateSVGContactSheet() : board.generateHTML();
				await fs.writeFile( outputPath, content, 'utf8' );

				console.log( `Rendered ${ uniqueFrames.length } storyboard keyframes across ${ panels.length } panels -> ${ outputPath }` );

			} finally {

				await fs.rm( tmpDir, { recursive: true, force: true } );

			}

		} else if ( mode === 'blueprint' ) {

			const tStart = performance.now();
			const absBlueprintPath = path.resolve( argv[ 1 ] );
			const absOutputPath = path.resolve( argv[ 2 ] );
			const pagePath = getOpt( argv, '--page', DEFAULT_BLUEPRINT_PAGE );

			const samplesRaw = getOpt( argv, '--samples', '4' );
			const samples = Number( samplesRaw );

			if ( ! Number.isInteger( samples ) || samples < 1 ) {

				throw new Error( `Invalid --samples "${ samplesRaw }": expected a positive integer.` );

			}

			const bitrateRaw = getOpt( argv, '--bitrate', '24000000' );
			const bitrate = Number( bitrateRaw );

			if ( ! Number.isFinite( bitrate ) || bitrate <= 0 ) {

				throw new Error( `Invalid --bitrate "${ bitrateRaw }": expected a positive finite number.` );

			}

			const withAudio = hasFlag( argv, '--with-audio' );
			const withSfx = hasFlag( argv, '--with-sfx' );
			const withVoiceover = hasFlag( argv, '--with-voiceover' );
			const explicitAudioStyle = getOpt( argv, '--audio-style', undefined );
			const audioStyle = ( explicitAudioStyle !== undefined ? explicitAudioStyle : 'CINEMA_PULSE' ).trim().toUpperCase();

			if ( ! VALID_AUDIO_STYLES.includes( audioStyle ) ) {

				throw new Error( `Invalid --audio-style "${ audioStyle }". Expected one of: ${ VALID_AUDIO_STYLES.join( ', ' ) }.` );

			}

			const withCaptions = hasFlag( argv, '--with-captions' );
			const captionStyle = getOpt( argv, '--caption-style', 'STUDIO_CLEAN' ).trim().toUpperCase();

			if ( ! CAPTION_STYLES[ captionStyle ] ) {

				throw new Error( `Invalid --caption-style "${ captionStyle }". Expected one of: ${ Object.keys( CAPTION_STYLES ).join( ', ' ) }.` );

			}

			const karaoke = hasFlag( argv, '--karaoke' );

			const rawText = await fs.readFile( absBlueprintPath, 'utf8' );
			let rawBlueprint;

			try {

				rawBlueprint = JSON.parse( rawText );

			} catch ( parseErr ) {

				throw new Error( `Failed to parse blueprint JSON at "${ absBlueprintPath }": ${ parseErr.message }` );

			}

			const { validateMovieBlueprint } = await loadMovieBlueprint();
			const validation = validateMovieBlueprint( rawBlueprint );

			if ( ! validation.valid || ! validation.normalized ) {

				throw new Error( `Invalid movie blueprint "${ absBlueprintPath }":\n - ${ validation.errors.join( '\n - ' ) }` );

			}

			const normalized = validation.normalized;
			const timing = computeBlueprintTiming( normalized );
			const captionCues = withCaptions ? extractBlueprintCaptionCues( normalized ) : [];
			const willBurnCaptions = withCaptions && captionCues.length > 0;

			if ( withCaptions && ! willBurnCaptions ) {

				console.warn( '[blueprint] warning: --with-captions requested, but blueprint has no non-empty dialogue cues; skipping caption burn.' );

			}

			const useWebgpu = hasFlag( argv, '--webgl' )
				? false
				: ( hasFlag( argv, '--webgpu' ) ? true : normalized.renderer !== 'webgl' );

			let stagedBlueprintDir = null;
			let tmpWorkDir = null;

			try {

				const urlResolution = resolveBlueprintServerUrl( absBlueprintPath, rootDir, REPO_ROOT );
				let blueprintUrl = urlResolution.blueprintUrl;

				if ( urlResolution.needsStaging ) {

					stagedBlueprintDir = await fs.mkdtemp( path.join( rootDir, '.rusty3js-blueprint-' ) );
					const stagedFile = path.join( stagedBlueprintDir, 'blueprint.json' );
					await fs.copyFile( absBlueprintPath, stagedFile );
					blueprintUrl = '/' + path.relative( rootDir, stagedFile ).replace( /\\/g, '/' );

				}

				const targetPagePath = buildBlueprintPagePath( pagePath, blueprintUrl, samples );
				const useBlueprintScorer = withSfx || withVoiceover;
				const needsAudioMux = withAudio || useBlueprintScorer;
				const needsPostProcess = needsAudioMux || willBurnCaptions;

				if ( needsPostProcess ) {

					tmpWorkDir = await fs.mkdtemp( path.join( os.tmpdir(), 'rusty3js-bp-' ) );

				}

				const renderOutputPath = needsPostProcess
					? path.join( tmpWorkDir, 'render.mp4' )
					: absOutputPath;

				if ( verbose ) {

					console.log( `[blueprint] "${ normalized.title }" (${ timing.totalFrames } frames, ${ timing.width }x${ timing.height } @ ${ timing.fps }fps, samples=${ samples })` );
					console.log( `[blueprint] rendering ${ targetPagePath } -> ${ renderOutputPath }` );

				}

				await renderVideo( {
					rootDir,
					pagePath: targetPagePath,
					outputPath: renderOutputPath,
					fromFrame: 0,
					toFrame: timing.totalFrames - 1,
					width: timing.width,
					height: timing.height,
					fps: timing.fps,
					bitrate,
					webgpu: useWebgpu,
					chromePath,
					verbose
				} );

				let currentVideoPath = renderOutputPath;

				if ( needsAudioMux ) {

					const synthSeed = normalized.set && typeof normalized.set.seed === 'number' && Number.isFinite( normalized.set.seed )
						? normalized.set.seed
						: 42;
					const wavPath = path.join( tmpWorkDir, 'soundtrack.wav' );

					if ( useBlueprintScorer ) {

						const scoreOptions = {
							seed: synthSeed,
							includeVoiceoverSynth: withVoiceover,
							outputPath: wavPath
						};

						if ( explicitAudioStyle !== undefined ) {

							scoreOptions.musicStyle = audioStyle;

						}

						if ( willBurnCaptions ) {

							scoreOptions.includeCaptionPops = true;

						}

						const scored = scoreMovieBlueprint( normalized, scoreOptions );

						if ( verbose ) {

							console.log( `[blueprint] scored SFX soundtrack (mood=${ scored.mood.id }, events=${ scored.eventCount }, voiceover=${ scored.voiceoverLineCount }, ${ scored.duration.toFixed( 2 ) }s, peak=${ scored.peak.toFixed( 3 ) }) and muxing audio...` );

						}

					} else {

						if ( verbose ) {

							console.log( `[blueprint] synthesizing ${ audioStyle } soundtrack (${ timing.duration.toFixed( 2 ) }s, seed=${ synthSeed }) and muxing audio...` );

						}

						const synth = generateSynthTrack( {
							duration: timing.duration,
							style: audioStyle,
							seed: synthSeed
						} );
						await fs.writeFile( wavPath, synth.wavBuffer );

					}

					const muxOutputPath = willBurnCaptions
						? path.join( tmpWorkDir, 'muxed.mp4' )
						: absOutputPath;

					muxAudioVideo( {
						videoPath: currentVideoPath,
						audioTracks: [ { path: wavPath } ],
						outputPath: muxOutputPath,
						videoCopy: true,
						shortest: true,
						faststart: true
					} );

					currentVideoPath = muxOutputPath;

				}

				if ( willBurnCaptions ) {

					if ( verbose ) {

						console.log( `[blueprint] burning ${ captionCues.length } caption cue(s) (style=${ captionStyle }, karaoke=${ karaoke })...` );

					}

					burnCaptions( {
						videoPath: currentVideoPath,
						outputPath: absOutputPath,
						cues: captionCues,
						format: 'ass',
						style: captionStyle,
						width: timing.width,
						height: timing.height,
						title: normalized.title,
						karaoke,
						audioCopy: true,
						faststart: true
					} );

				}

				const tags = [];

				if ( useBlueprintScorer ) {

					tags.push( '[sfx]' );
					if ( withVoiceover ) tags.push( '[voiceover]' );

				} else if ( withAudio ) {

					tags.push( '[audio]' );

				}

				if ( willBurnCaptions ) tags.push( '[captions]' );
				const tagStr = tags.length > 0 ? ` ${ tags.join( ' ' ) }` : '';
				const elapsedSec = ( ( performance.now() - tStart ) / 1000 ).toFixed( 2 );

				console.log( `Rendered blueprint "${ normalized.title }" (${ timing.totalFrames } frames, ${ timing.width }x${ timing.height } @ ${ timing.fps }fps) -> ${ absOutputPath }${ tagStr } in ${ elapsedSec }s` );

			} finally {

				if ( tmpWorkDir ) {

					await fs.rm( tmpWorkDir, { recursive: true, force: true } );

				}

				if ( stagedBlueprintDir ) {

					await fs.rm( stagedBlueprintDir, { recursive: true, force: true } );

				}

			}

		} else {

			const manifestPath = argv[ 1 ];
			const outputPath = argv[ 2 ];
			const pagePath = getOpt( argv, '--page', '' );

			if ( ! pagePath ) {

				console.error( 'Error: "manifest" subcommand requires --page <pagePath>.\n\n' + USAGE );
				process.exit( 2 );

			}

			const maxChunkFrames = Number( getOpt( argv, '--max-chunk-frames', '300' ) );
			const keepChunks = hasFlag( argv, '--keep-chunks' );
			const bitrateOpt = getOpt( argv, '--bitrate', undefined );
			const bitrate = bitrateOpt !== undefined ? Number( bitrateOpt ) : undefined;
			const webgpuOverride = hasFlag( argv, '--webgl' ) ? false : ( hasFlag( argv, '--webgpu' ) ? true : undefined );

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

}

/**
 * Determines whether this file was executed directly as a CLI script.
 *
 * @return {boolean} `true` when executed directly via `node bin/rusty3js-render.mjs`.
 */
function isCliEntrypoint() {

	if ( ! process.argv[ 1 ] ) return false;

	try {

		const selfPath = realpathSync( fileURLToPath( import.meta.url ) );
		const entryPath = realpathSync( process.argv[ 1 ] );

		return process.platform === 'win32'
			? selfPath.toLowerCase() === entryPath.toLowerCase()
			: selfPath === entryPath;

	} catch {

		return false;

	}

}

if ( isCliEntrypoint() ) {

	runCli( process.argv.slice( 2 ) );

}

export {
	USAGE,
	VALID_AUDIO_STYLES,
	DEFAULT_BLUEPRINT_PAGE,
	computeBlueprintTiming,
	extractBlueprintCaptionCues,
	resolveBlueprintServerUrl,
	buildBlueprintPagePath
};
