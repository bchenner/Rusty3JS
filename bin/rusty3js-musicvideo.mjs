#!/usr/bin/env node
/**
 * Rusty3JS Multi-Format Beat-Synced Lyric Music Video & AMV CLI (v0.7.0).
 *
 * Turns existing generated video clip(s) (`.mp4`, `.mov`, `.webm`) — OR a pure procedural
 * 3D cinema world — + a song + lyrics (`.lrc`, `.srt`, `.vtt`, Whisper `.json`, or bar JSON)
 * into ANY of the 9 popular lyric music-video formats in one command:
 *
 *   AMV_KHANTRAST | TRACKED_WORLD | WORLD_3D_FLYTHROUGH | SCRAPBOOK_COLLAGE |
 *   PRACTICAL_RAIN_GLASS | VIRAL_VELOCITY | KINETIC_CHOREOGRAPHY |
 *   MOOD_LOOP_LOFI | COMIC_MANGA_STORY
 *
 * Usage:
 *   rusty3js-musicvideo analyze <audioOrVideo> [--json]
 *   rusty3js-musicvideo edit <video.mp4|none> <audio> <lyrics> <out.mp4> [--format AMV_KHANTRAST] [--aspect 16:9|9:16|1:1] [options]
 *   rusty3js-musicvideo render <recipe.json> <out.mp4> [options]
 */

import fs from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { initRustyWasm, isRustyWasmReady } from '../examples/jsm/wasm/RustyWasmCore.js';
import { parseWavBuffer } from '../examples/jsm/fx/AudioReactiveDriver.js';
import { analyzeBeatGrid } from '../examples/jsm/fx/BeatGridAnalyzer.js';
import { muxAudioVideo } from '../examples/jsm/offline/AudioTrackMuxer.js';
import { renderStills, renderVideo } from '../examples/jsm/offline/HeadlessRunner.js';
import {
	createVideoClipServer,
	extractAudioToWav,
	extractVideoFrames,
	extractVideoPalette,
	extractVideoSubjectMattes,
	probeMedia,
	trackVideoFileCamera
} from '../examples/jsm/offline/VideoFrameBridge.js';
import { LYRIC_FORMAT_PRESETS, resolveAspectPreset } from '../examples/jsm/scene/LyricFormatTemplates.js';

const REPO_ROOT = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), '..' );
const DEFAULT_PLAYER_PAGE = '/examples/rusty3js_music_video_player.html';

const VALID_FORMATS = Object.keys( LYRIC_FORMAT_PRESETS );
const VALID_WORLD_3D_THEMES = [
	'NEON_TUNNEL',
	'CELESTIAL_ATLAS',
	'ARCHITECTURAL_HALL',
	'CYBER_RAIN_ROOFTOP'
];

const VALID_ENVIRONMENTS = [
	'NEON_WET_STREET',
	'WALL_GRAFFITI_NEON',
	'ROAD_PROJECTION',
	'HOLOGRAM_STAGE',
	'SKY_MONOLITH',
	'SUNLIT_BILLBOARD',
	'FLAT_OVERLAY'
];

const VALID_PLACEMENTS = [
	'FLOATING_3D_SIGN',
	'ROAD_SURFACE',
	'BUILDING_WALL',
	'SKY_MONOLITH',
	'PLANAR_QUAD',
	'WORLD_STAGE'
];

const VALID_STYLES = [
	'VIRAL_KINETIC',
	'NEON_SABER',
	'GLITCH_VHS',
	'LIQUID_WAVE',
	'HANDWRITTEN_LOFI',
	'KARAOKE_SWEEP',
	'EDITORIAL_MAGAZINE',
	'THREE_D_FLY',
	'AMV_KHANTRAST',
	'MANGA_PANEL',
	'SCRAPBOOK_COLLAGE',
	'KINETIC_POSTER',
	'LOFI_SERIF',
	'PRACTICAL_INK'
];

const VALID_FX_PRESETS = [
	'CLEAN_POP',
	'HYPERPOP_GLITCH',
	'RETRO_VHS',
	'NEON_CLUB',
	'DREAMY_LIQUID',
	'INDIE_FILM',
	'HYPE_DROP',
	'AMV_KHANTRAST',
	'MANGA_IMPACT',
	'SCRAPBOOK_PAPER',
	'RAIN_GLASS_MACRO',
	'RETRO_CRT_LOFI'
];

const VALID_CUT_MODES = [
	'ENERGY_ADAPTIVE',
	'EVERY_BAR',
	'EVERY_2_BARS',
	'EVERY_BEAT',
	'DROP_STACCATO'
];

const VALID_VELOCITY_MODES = [
	'NORMAL',
	'BEAT_RAMP',
	'AMV_SNAP',
	'SLOW_MO',
	'HALF_TIME',
	'PULSE_FREEZE'
];

const VALID_VISUALIZERS = [
	'RADIAL_RING',
	'LINEAR_BARS',
	'MIRROR_WAVE',
	'ORBIT_HALO',
	'NONE'
];

const USAGE = [
	'Rusty3JS Multi-Format Beat-Synced Lyric Music Video & AMV CLI (v0.7.0)',
	'',
	'Usage:',
	'  rusty3js-musicvideo analyze <audioOrVideoPath> [--json]',
	'  rusty3js-musicvideo edit <video.mp4|none> <audioPath> <lyricsPath> <out.mp4> [options]',
	'  rusty3js-musicvideo render <recipe.json> <out.mp4> [options]',
	'',
	'Options for edit / render:',
	`  --format <name>      Turnkey lyric format (${ VALID_FORMATS.join( '|' ) })`,
	`  --world3d <theme>    3D world theme for WORLD_3D_FLYTHROUGH (${ VALID_WORLD_3D_THEMES.join( '|' ) })`,
	'  --aspect <ratio>     Aspect ratio preset (16:9|9:16|1:1|4:5|21:9) [default: 16:9]',
	`  --env <preset>       3D environmental lyric integration (${ VALID_ENVIRONMENTS.join( '|' ) })`,
	`  --placement <mode>   3D world-space placement (${ VALID_PLACEMENTS.join( '|' ) })`,
	`  --style <name>       Lyric typography style (${ VALID_STYLES.join( '|' ) })`,
	`  --fx <name>          Music-video FX preset (${ VALID_FX_PRESETS.join( '|' ) })`,
	`  --cut <mode>         Beat cut strategy (${ VALID_CUT_MODES.join( '|' ) })`,
	`  --velocity <mode>    Speed-ramp mode (${ VALID_VELOCITY_MODES.join( '|' ) })`,
	`  --visualizer <mode>  Audio visualizer (${ VALID_VISUALIZERS.join( '|' ) })`,
	'  --artist-tag <text>  Optional giant background wall word for AMV_KHANTRAST (default: emphasis word)',
	'  --matte <mask.mp4>   External foreground subject matte video for Text-Behind-Subject (repeatable)',
	'  --auto-matte         Auto-generate foreground subject mattes via Rust/WASM (auto-on for AMV_KHANTRAST)',
	'  --no-auto-matte      Disable automatic Rust/WASM foreground subject matte generation',
	'  --auto-palette       Auto-match typography colors to clip grade via Rust/WASM',
	'  --no-auto-palette    Disable automatic palette matching',
	'  --no-track-camera    Skip Rust/WASM LK optical-flow camera tracking on input clips',
	'  --clip <videoPath>   Additional input video clip (repeatable for multi-clip beat edits)',
	'  --width <px>         Output width (overrides --aspect)',
	'  --height <px>        Output height (overrides --aspect)',
	'  --fps <n>            Output framerate [default: 30]',
	'  --duration <sec>     Trim output duration in seconds (default: song duration)',
	'  --dim <0..0.85>      Background dim factor for lyric contrast',
	'  --beat-zoom <float>  Beat zoom-punch amplitude',
	'  --bitrate <bps>      H.264 encode bitrate [default: 24000000]',
	'  --save-recipe <path> Save generated MusicVideoRecipe JSON to disk',
	'  --stills <f1,f2,...> Also capture PNG stills at specific frame indices',
	'  --stills-dir <dir>   Output directory for --stills PNGs',
	'  --no-audio           Skip muxing the song audio into the final MP4',
	'  --webgl              Use WebGL fallback instead of WebGPU',
	'  --root <dir>         Workspace root serving player assets [default: Rusty3JS repo root]',
	'  --verbose            Log browser & pipeline diagnostics'
].join( '\n' );

/**
 * Extracts a single `--flag value` option from an argv array.
 *
 * @param {Array<string>} argv - Argument list.
 * @param {string} flag - Flag name (e.g. `'--style'`).
 * @param {any} [fallback=undefined] - Fallback value when absent.
 * @return {any} Option string or fallback.
 */
function getOpt( argv, flag, fallback = undefined ) {

	const idx = argv.indexOf( flag );
	if ( idx === - 1 || idx + 1 >= argv.length ) return fallback;
	return argv[ idx + 1 ];

}

/**
 * Extracts all repeated occurrences of `--flag value` from an argv array.
 *
 * @param {Array<string>} argv - Argument list.
 * @param {string} flag - Flag name (e.g. `'--clip'`).
 * @return {Array<string>} Collected option values.
 */
function getAllOpts( argv, flag ) {

	const out = [];

	for ( let i = 0; i < argv.length - 1; i ++ ) {

		if ( argv[ i ] === flag ) out.push( argv[ i + 1 ] );

	}

	return out;

}

/**
 * Checks whether a boolean flag is present in argv.
 *
 * @param {Array<string>} argv - Argument list.
 * @param {string} flag - Flag name.
 * @return {boolean} True when present.
 */
function hasFlag( argv, flag ) {

	return argv.includes( flag );

}

/**
 * Analyzes any audio or video file (`.wav`, `.mp3`, `.m4a`, `.flac`, `.mp4`, ...) using
 * FFmpeg PCM extraction (when needed) and Rust/WASM `analyzeBeatGrid()`.
 *
 * @param {string} mediaPath - Path to audio or video file.
 * @param {Object} [options={}] - `{ tmpDir, verbose }`.
 * @return {Promise<{ beatGrid: Object, wavPath: string, cleanupWav: boolean, backend: string }>} Beat-grid result.
 */
export async function analyzeAudioFile( mediaPath, options = {} ) {

	const absMedia = path.resolve( mediaPath );

	if ( ! existsSync( absMedia ) ) {

		throw new Error( `Audio/media file not found: "${ absMedia }"` );

	}

	try {

		await initRustyWasm();

	} catch {

		// Pure JS fallback remains active

	}

	let wavPath = absMedia;
	let cleanupWav = false;

	if ( path.extname( absMedia ).toLowerCase() !== '.wav' ) {

		const dir = options.tmpDir || await fs.mkdtemp( path.join( os.tmpdir(), 'rusty3js-mv-wav-' ) );
		wavPath = path.join( dir, 'track_44100_mono.wav' );
		extractAudioToWav( absMedia, wavPath, { sampleRate: 44100, channels: 1 } );
		cleanupWav = ! options.tmpDir;

	}

	const rawBuf = await fs.readFile( wavPath );
	const ab = rawBuf.buffer.slice( rawBuf.byteOffset, rawBuf.byteOffset + rawBuf.byteLength );
	const decoded = parseWavBuffer( ab );
	const beatGrid = analyzeBeatGrid( decoded.samples, decoded.sampleRate );

	return {
		beatGrid,
		wavPath,
		cleanupWav,
		backend: beatGrid.backend || ( isRustyWasmReady() ? 'wasm' : 'js' )
	};

}

/**
 * Reads a lyrics file (`.lrc`, `.srt`, `.vtt`, Whisper `.json`, or plain text) from disk.
 *
 * @param {string} lyricsPath - Path to lyrics file (or `''` / `'none'` for instrumental).
 * @return {Promise<string|Object|Array>} Parsed JSON object/array or raw lyric text.
 */
export async function readLyricsInput( lyricsPath ) {

	if ( ! lyricsPath || lyricsPath === '-' || lyricsPath.toLowerCase() === 'none' ) return '';
	const absPath = path.resolve( lyricsPath );

	if ( ! existsSync( absPath ) ) {

		throw new Error( `Lyrics file not found: "${ absPath }"` );

	}

	const raw = await fs.readFile( absPath, 'utf8' );

	if ( path.extname( absPath ).toLowerCase() === '.json' ) {

		return JSON.parse( raw );

	}

	return raw;

}

/**
 * Builds a complete `MusicVideoRecipe` JSON payload ready for `rusty3js_music_video_player.html`.
 *
 * @param {Object} params - Recipe builder options.
 * @return {Object} Declarative `MusicVideoRecipe` object.
 */
export function buildEditRecipe( params ) {

	const {
		title = 'Rusty3JS Beat-Synced Lyric Edit',
		format = null,
		world3DTheme = null,
		width = 1280,
		height = 720,
		fps = 30,
		duration = null,
		environment = 'NEON_WET_STREET',
		placement = null,
		style = 'NEON_SABER',
		fxPreset = 'CLEAN_POP',
		cutMode = 'ENERGY_ADAPTIVE',
		velocityMode = 'BEAT_RAMP',
		visualizer = 'NONE',
		dimBackground = 0.08,
		beatZoomAmount = 0.045,
		textBehindSubject = false,
		artistTag = '',
		palette = null,
		clips = [],
		cameraTracks = null,
		lyrics = '',
		beatGrid = null,
		clipServerUrl = null
	} = params;

	const recipe = {
		title,
		width,
		height,
		fps,
		duration: duration !== null ? duration : ( beatGrid ? beatGrid.duration : 10.0 ),
		bpm: beatGrid ? beatGrid.bpm : 124,
		environment,
		style,
		fxPreset,
		cutMode,
		velocityMode,
		visualizer: visualizer === 'NONE' || visualizer === false ? false : visualizer,
		dimBackground,
		beatZoomAmount,
		textBehindSubject: Boolean( textBehindSubject ),
		clips,
		lyrics,
		beatGrid: beatGrid && typeof beatGrid.toJSON === 'function' ? beatGrid.toJSON() : beatGrid
	};

	if ( format ) recipe.format = format;
	if ( world3DTheme ) recipe.world3DTheme = world3DTheme;
	if ( placement ) recipe.placement = placement;
	if ( artistTag ) recipe.artistTag = artistTag;
	if ( palette ) recipe.palette = palette;
	if ( cameraTracks ) recipe.cameraTracks = cameraTracks;
	if ( clipServerUrl ) recipe.clipServerUrl = clipServerUrl;
	return recipe;

}

/**
 * Renders a prepared recipe JSON + extracted clip directory map via WebGPU `HeadlessRunner`,
 * optionally capturing PNG stills and muxing the soundtrack into the final MP4.
 *
 * @param {Object} opts - Render execution options.
 * @return {Promise<Object>} Render summary telemetry.
 */
async function executeMusicVideoRender( opts ) {

	const {
		recipe,
		clipDirs,
		audioPath,
		outputPath,
		rootDir,
		bitrate,
		useWebgpu,
		chromePath,
		stillsFrames,
		stillsDir,
		noAudio,
		verbose
	} = opts;

	const absOut = path.resolve( outputPath );
	await fs.mkdir( path.dirname( absOut ), { recursive: true } );

	const clipServer = Object.keys( clipDirs ).length > 0
		? await createVideoClipServer( clipDirs )
		: null;

	let stagedDir = null;
	let tmpRenderDir = null;

	try {

		const finalRecipe = Object.assign( {}, recipe );
		if ( clipServer ) finalRecipe.clipServerUrl = clipServer.url;

		// Stage recipe JSON inside rootDir so HeadlessRunner's static server exposes it cleanly
		stagedDir = await fs.mkdtemp( path.join( rootDir, '.rusty3js-mv-recipe-' ) );
		const stagedRecipePath = path.join( stagedDir, 'recipe.json' );
		await fs.writeFile( stagedRecipePath, JSON.stringify( finalRecipe, null, 2 ), 'utf8' );

		const recipeRelUrl = '/' + path.relative( rootDir, stagedRecipePath ).replace( /\\/g, '/' );
		const q = new URLSearchParams( {
			recipe: recipeRelUrl,
			headless: '1',
			w: String( finalRecipe.width ),
			h: String( finalRecipe.height )
		} );
		if ( clipServer ) q.set( 'clipBase', clipServer.url );

		const pagePath = `${ DEFAULT_PLAYER_PAGE }?${ q.toString() }`;
		const totalFrames = Math.max( 1, Math.round( finalRecipe.duration * finalRecipe.fps ) );
		const willMuxAudio = ! noAudio && Boolean( audioPath && existsSync( audioPath ) );

		tmpRenderDir = willMuxAudio ? await fs.mkdtemp( path.join( os.tmpdir(), 'rusty3js-mv-mux-' ) ) : null;
		const videoOutPath = willMuxAudio ? path.join( tmpRenderDir, 'video_only.mp4' ) : absOut;

		if ( verbose ) {

			console.log( `[musicvideo] rendering ${ totalFrames } frames (${ finalRecipe.width }x${ finalRecipe.height } @ ${ finalRecipe.fps }fps, format=${ finalRecipe.format || 'CUSTOM' }, style=${ finalRecipe.style }, fx=${ finalRecipe.fxPreset })...` );

		}

		const renderStats = await renderVideo( {
			rootDir,
			pagePath,
			outputPath: videoOutPath,
			fromFrame: 0,
			toFrame: totalFrames - 1,
			width: finalRecipe.width,
			height: finalRecipe.height,
			fps: finalRecipe.fps,
			bitrate,
			webgpu: useWebgpu,
			chromePath,
			verbose
		} );

		let writtenStills = [];

		if ( Array.isArray( stillsFrames ) && stillsFrames.length > 0 ) {

			const outStillsDir = path.resolve( stillsDir || path.join( path.dirname( absOut ), 'stills' ) );
			writtenStills = await renderStills( {
				rootDir,
				pagePath,
				outDir: outStillsDir,
				frames: stillsFrames,
				width: finalRecipe.width,
				height: finalRecipe.height,
				webgpu: useWebgpu,
				chromePath,
				verbose
			} );

		}

		if ( willMuxAudio ) {

			if ( verbose ) console.log( `[musicvideo] muxing soundtrack "${ audioPath }" -> "${ absOut }"...` );
			muxAudioVideo( {
				videoPath: videoOutPath,
				audioTracks: [ { path: path.resolve( audioPath ) } ],
				outputPath: absOut,
				videoCopy: true,
				shortest: true,
				faststart: true
			} );

		}

		return {
			outputPath: absOut,
			totalFrames,
			width: finalRecipe.width,
			height: finalRecipe.height,
			fps: finalRecipe.fps,
			audioMuxed: willMuxAudio,
			stills: writtenStills,
			renderStats
		};

	} finally {

		if ( clipServer ) await clipServer.close();
		if ( stagedDir ) await fs.rm( stagedDir, { recursive: true, force: true } );
		if ( tmpRenderDir ) await fs.rm( tmpRenderDir, { recursive: true, force: true } );

	}

}

/**
 * Main CLI runner.
 *
 * @param {Array<string>} argv - CLI arguments (`process.argv.slice(2)`).
 * @return {Promise<void>}
 */
export async function runCli( argv ) {

	const cmd = argv[ 0 ];

	if ( ! cmd || cmd === '-h' || cmd === '--help' || ! [ 'analyze', 'edit', 'render' ].includes( cmd ) ) {

		console.log( USAGE );
		process.exit( cmd && cmd !== '-h' && cmd !== '--help' ? 2 : 0 );

	}

	const verbose = hasFlag( argv, '--verbose' );
	const rootDir = path.resolve( getOpt( argv, '--root', REPO_ROOT ) );
	const chromePath = getOpt( argv, '--chrome', undefined );
	const useWebgpu = ! hasFlag( argv, '--webgl' );
	const t0 = performance.now();

	try {

		if ( cmd === 'analyze' ) {

			const mediaPath = argv[ 1 ];

			if ( ! mediaPath ) {

				console.error( 'Error: "analyze" requires <audioOrVideoPath>.\n\n' + USAGE );
				process.exit( 2 );

			}

			const asJson = hasFlag( argv, '--json' );
			const res = await analyzeAudioFile( mediaPath, { verbose } );

			try {

				const summary = res.beatGrid.toJSON();

				if ( asJson ) {

					console.log( JSON.stringify( summary, null, 2 ) );

				} else {

					console.log( `BeatGrid Analysis (${ res.backend.toUpperCase() }) — ${ path.basename( mediaPath ) }` );
					console.log( `  BPM:        ${ summary.bpm.toFixed( 2 ) } (confidence ${( summary.confidence * 100 ).toFixed( 1 )}%)` );
					console.log( `  Duration:   ${ summary.duration.toFixed( 2 ) }s` );
					console.log( `  Beats:      ${ summary.beats.length } | Bars: ${ summary.bars.length } (${ summary.beatsPerBar }/4)` );
					console.log( `  Drops:      ${ summary.drops.length } (${ summary.drops.map( ( d ) => `${ d.time.toFixed( 2 ) }s` ).join( ', ' ) || 'none' })` );
					console.log( `  Sections:   ${ summary.sections.map( ( s ) => `${ s.label }[${ s.start.toFixed( 1 ) }-${ s.end.toFixed( 1 ) }s]` ).join( ' -> ' ) }` );

				}

			} finally {

				if ( res.cleanupWav ) {

					await fs.rm( path.dirname( res.wavPath ), { recursive: true, force: true } );

				}

			}

			return;

		}

		if ( cmd === 'edit' ) {

			const primaryVideo = argv[ 1 ];
			const audioPath = argv[ 2 ];
			const lyricsPath = argv[ 3 ];
			const outMp4 = argv[ 4 ];

			if ( ! primaryVideo || ! audioPath || ! lyricsPath || ! outMp4 ) {

				console.error( 'Error: "edit" requires <video.mp4|none> <audioPath> <lyricsPath> <out.mp4>.\n\n' + USAGE );
				process.exit( 2 );

			}

			// Optional turnkey format preset (`--format`) sets cohesive defaults for all 9 popular lyric formats
			const formatOpt = getOpt( argv, '--format', undefined );
			const formatKey = formatOpt ? String( formatOpt ).trim().toUpperCase() : null;

			if ( formatKey && ! VALID_FORMATS.includes( formatKey ) ) {

				throw new Error( `Unknown --format "${ formatKey }". Valid: ${ VALID_FORMATS.join( ', ' ) }` );

			}

			const fmtPreset = formatKey ? LYRIC_FORMAT_PRESETS[ formatKey ] : null;

			const world3dOpt = getOpt( argv, '--world3d', undefined );
			const world3DTheme = world3dOpt
				? String( world3dOpt ).trim().toUpperCase()
				: ( fmtPreset ? fmtPreset.world3DTheme : null );

			if ( world3DTheme && ! VALID_WORLD_3D_THEMES.includes( world3DTheme ) ) {

				throw new Error( `Unknown --world3d "${ world3DTheme }". Valid: ${ VALID_WORLD_3D_THEMES.join( ', ' ) }` );

			}

			const environment = String( getOpt( argv, '--env', fmtPreset ? fmtPreset.environment : 'NEON_WET_STREET' ) ).trim().toUpperCase();
			if ( ! VALID_ENVIRONMENTS.includes( environment ) ) throw new Error( `Unknown --env "${ environment }". Valid: ${ VALID_ENVIRONMENTS.join( ', ' ) }` );

			const placementOpt = getOpt( argv, '--placement', undefined );
			const placement = placementOpt
				? String( placementOpt ).trim().toUpperCase()
				: ( fmtPreset ? fmtPreset.placement : null );
			if ( placement && ! VALID_PLACEMENTS.includes( placement ) ) throw new Error( `Unknown --placement "${ placement }". Valid: ${ VALID_PLACEMENTS.join( ', ' ) }` );

			const style = String( getOpt( argv, '--style', fmtPreset ? fmtPreset.style : 'NEON_SABER' ) ).trim().toUpperCase();
			if ( ! VALID_STYLES.includes( style ) ) throw new Error( `Unknown --style "${ style }". Valid: ${ VALID_STYLES.join( ', ' ) }` );

			const fxPreset = String( getOpt( argv, '--fx', fmtPreset ? fmtPreset.fxPreset : 'CLEAN_POP' ) ).trim().toUpperCase();
			if ( ! VALID_FX_PRESETS.includes( fxPreset ) ) throw new Error( `Unknown --fx "${ fxPreset }". Valid: ${ VALID_FX_PRESETS.join( ', ' ) }` );

			const cutMode = String( getOpt( argv, '--cut', fmtPreset ? fmtPreset.cutMode : 'ENERGY_ADAPTIVE' ) ).trim().toUpperCase();
			if ( ! VALID_CUT_MODES.includes( cutMode ) ) throw new Error( `Unknown --cut "${ cutMode }". Valid: ${ VALID_CUT_MODES.join( ', ' ) }` );

			const velocityMode = String( getOpt( argv, '--velocity', fmtPreset ? fmtPreset.velocityMode : 'BEAT_RAMP' ) ).trim().toUpperCase();
			if ( ! VALID_VELOCITY_MODES.includes( velocityMode ) ) throw new Error( `Unknown --velocity "${ velocityMode }". Valid: ${ VALID_VELOCITY_MODES.join( ', ' ) }` );

			const defaultVis = fmtPreset && fmtPreset.visualizer
				? ( typeof fmtPreset.visualizer === 'object' ? fmtPreset.visualizer.mode : String( fmtPreset.visualizer ) )
				: 'NONE';
			const visualizer = String( getOpt( argv, '--visualizer', defaultVis ) ).trim().toUpperCase();
			if ( ! VALID_VISUALIZERS.includes( visualizer ) ) throw new Error( `Unknown --visualizer "${ visualizer }". Valid: ${ VALID_VISUALIZERS.join( ', ' ) }` );

			const aspectDims = resolveAspectPreset( getOpt( argv, '--aspect', '16:9' ) );
			const widthOpt = getOpt( argv, '--width', undefined );
			const heightOpt = getOpt( argv, '--height', undefined );
			const width = widthOpt !== undefined ? Math.max( 160, Math.floor( Number( widthOpt ) ) ) : aspectDims.width;
			const height = heightOpt !== undefined ? Math.max( 90, Math.floor( Number( heightOpt ) ) ) : aspectDims.height;

			const fps = Math.max( 1, Math.floor( Number( getOpt( argv, '--fps', '30' ) ) ) );
			const durationOpt = getOpt( argv, '--duration', undefined );
			const requestedDuration = durationOpt !== undefined ? Math.max( 0.5, Number( durationOpt ) ) : null;
			const defaultDim = fmtPreset ? fmtPreset.dimBackground : ( environment === 'FLAT_OVERLAY' ? 0.16 : 0.06 );
			const dimBackground = Number( getOpt( argv, '--dim', String( defaultDim ) ) );
			const defaultBeatZoom = fmtPreset ? fmtPreset.beatZoomAmount : 0.045;
			const beatZoomAmount = Number( getOpt( argv, '--beat-zoom', String( defaultBeatZoom ) ) );
			const artistTag = getOpt( argv, '--artist-tag', '' );
			const bitrate = Number( getOpt( argv, '--bitrate', '24000000' ) );
			const saveRecipePath = getOpt( argv, '--save-recipe', undefined );
			const stillsRaw = getOpt( argv, '--stills', undefined );
			const stillsFrames = stillsRaw ? stillsRaw.split( ',' ).map( ( s ) => Math.max( 0, Math.floor( Number( s.trim() ) ) ) ).filter( Number.isFinite ) : [];
			const stillsDir = getOpt( argv, '--stills-dir', undefined );
			const noAudio = hasFlag( argv, '--no-audio' );

			const isPureWorld3D = Boolean( world3DTheme || formatKey === 'WORLD_3D_FLYTHROUGH' );
			const isNoFootage = primaryVideo === '-' || primaryVideo.toLowerCase() === 'none';

			if ( isNoFootage && ! isPureWorld3D ) {

				throw new Error( 'Input video "none" is only supported with --format WORLD_3D_FLYTHROUGH (or --world3d <theme>).' );

			}

			const videoPaths = isNoFootage
				? []
				: [ primaryVideo, ...getAllOpts( argv, '--clip' ) ].map( ( p ) => path.resolve( p ) );
			const mattePaths = getAllOpts( argv, '--matte' ).map( ( p ) => path.resolve( p ) );

			for ( const vp of videoPaths ) {

				if ( ! existsSync( vp ) ) throw new Error( `Input video clip not found: "${ vp }"` );

			}

			for ( const mp of mattePaths ) {

				if ( ! existsSync( mp ) ) throw new Error( `Input matte video not found: "${ mp }"` );

			}

			const trackCamera = ! isPureWorld3D && ! hasFlag( argv, '--no-track-camera' ) && environment !== 'FLAT_OVERLAY';
			const enableAutoMatte = ! isPureWorld3D && ! hasFlag( argv, '--no-auto-matte' ) && (
				hasFlag( argv, '--auto-matte' ) || Boolean( fmtPreset && fmtPreset.autoMatte )
			);
			const enableAutoPalette = ! isPureWorld3D && ! hasFlag( argv, '--no-auto-palette' ) && (
				hasFlag( argv, '--auto-palette' ) || Boolean( fmtPreset && fmtPreset.autoPalette )
			);

			const workDir = await fs.mkdtemp( path.join( os.tmpdir(), 'rusty3js-mv-work-' ) );

			try {

				// 1. Analyze song BeatGrid (Rust/WASM SIMD128)
				if ( verbose ) console.log( `[musicvideo] analyzing beat grid for "${ audioPath }"...` );
				const analyzed = await analyzeAudioFile( audioPath, { tmpDir: workDir, verbose } );
				const beatGrid = analyzed.beatGrid;
				const duration = requestedDuration !== null ? Math.min( requestedDuration, beatGrid.duration ) : beatGrid.duration;

				// 2. Extract frame-exact sequences, optional camera tracks, optional subject mattes & auto-palette
				const clips = [];
				const clipDirs = {};
				const cameraTracks = trackCamera ? {} : null;
				let scenePalette = null;

				for ( let i = 0; i < videoPaths.length; i ++ ) {

					const vp = videoPaths[ i ];
					const clipId = `clip_${ i }`;
					const info = probeMedia( vp );
					const frameDir = path.join( workDir, clipId );

					if ( verbose ) {

						console.log( `[musicvideo] extracting frames for ${ clipId } (${ path.basename( vp ) }, ${ info.width }x${ info.height } ${ info.duration.toFixed( 2 ) }s)...` );

					}

					const extracted = extractVideoFrames( vp, frameDir, {
						fps,
						width,
						height,
						format: 'jpg',
						quality: 2
					} );

					// Auto-palette harmonization from primary clip via Rust/WASM
					if ( i === 0 && enableAutoPalette ) {

						scenePalette = extractVideoPalette( vp, { sampleTime: Math.min( 1.0, info.duration * 0.25 ) } );

						if ( verbose ) {

							console.log( `[musicvideo] auto-palette [${ scenePalette.backend }]: accent=${ scenePalette.primaryAccentHex }, secondary=${ scenePalette.secondaryAccentHex }` );

						}

					}

					// Optional foreground subject matte (explicit --matte video OR Rust/WASM auto-matte!)
					let matteClipId = null;
					let matteFormat = null;

					if ( mattePaths[ i ] ) {

						matteClipId = `${ clipId }_matte`;
						const matteDir = path.join( workDir, matteClipId );
						const mEx = extractVideoFrames( mattePaths[ i ], matteDir, {
							fps,
							width,
							height,
							format: 'png'
						} );
						clipDirs[ matteClipId ] = { dir: matteDir, format: mEx.format };
						matteFormat = mEx.format;

					} else if ( enableAutoMatte ) {

						matteClipId = `${ clipId }_matte`;
						const matteDir = path.join( workDir, matteClipId );
						const tM0 = performance.now();
						const mRes = extractVideoSubjectMattes( vp, matteDir, {
							fps,
							matteWidth: width >= height ? 320 : 180,
							matteHeight: width >= height ? 180 : 320,
							sensitivity: 1.15
						} );
						clipDirs[ matteClipId ] = { dir: matteDir, format: mRes.format };
						matteFormat = mRes.format;

						if ( verbose ) {

							console.log( `[musicvideo] extracted ${ mRes.frameCount } auto-subject mattes for ${ clipId } [${ mRes.backend }] in ${ ( performance.now() - tM0 ).toFixed( 0 ) }ms` );

						}

					}

					if ( trackCamera ) {

						const tTr0 = performance.now();
						const tr = trackVideoFileCamera( vp, { fps, trackWidth: 256, trackHeight: 144, maxFeatures: 96 } );
						cameraTracks[ clipId ] = tr.toJSON();

						if ( verbose ) {

							console.log( `[musicvideo] tracked ${ tr.frames.length } camera frames for ${ clipId } [${ tr.backend }] in ${ ( performance.now() - tTr0 ).toFixed( 0 ) }ms` );

						}

					}

					clipDirs[ clipId ] = { dir: frameDir, format: extracted.format };
					const clipEntry = {
						id: clipId,
						src: vp,
						fps: extracted.fps,
						frameCount: extracted.frameCount,
						duration: extracted.frameCount / extracted.fps,
						format: extracted.format,
						trimStart: 0,
						wrapMode: 'loop',
						velocityMode
					};
					if ( matteClipId ) {

						clipEntry.matteClipId = matteClipId;
						clipEntry.matteFormat = matteFormat || 'png';

					}

					clips.push( clipEntry );

				}

				// 3. Read lyrics & assemble MusicVideoRecipe
				const lyrics = await readLyricsInput( lyricsPath );
				const baseTitle = isNoFootage
					? `Rusty3JS 3D World (${ world3DTheme || 'NEON_TUNNEL' })`
					: `${ path.basename( primaryVideo, path.extname( primaryVideo ) ) } — ${ formatKey || style } Lyric Edit`;

				const recipe = buildEditRecipe( {
					title: baseTitle,
					format: formatKey,
					world3DTheme,
					width,
					height,
					fps,
					duration,
					environment,
					placement,
					style,
					fxPreset,
					cutMode,
					velocityMode,
					visualizer,
					dimBackground,
					beatZoomAmount,
					textBehindSubject: Boolean( ( fmtPreset && fmtPreset.textBehindSubject ) || mattePaths.length > 0 || enableAutoMatte ),
					artistTag,
					palette: scenePalette,
					clips,
					cameraTracks,
					lyrics,
					beatGrid
				} );

				if ( saveRecipePath ) {

					const absSave = path.resolve( saveRecipePath );
					await fs.mkdir( path.dirname( absSave ), { recursive: true } );
					await fs.writeFile( absSave, JSON.stringify( recipe, null, 2 ), 'utf8' );

				}

				// 4. Render WebGPU beat-synced video + mux original song audio
				const result = await executeMusicVideoRender( {
					recipe,
					clipDirs,
					audioPath: path.resolve( audioPath ),
					outputPath: outMp4,
					rootDir,
					bitrate,
					useWebgpu,
					chromePath,
					stillsFrames,
					stillsDir,
					noAudio,
					verbose
				} );

				const sec = ( ( performance.now() - t0 ) / 1000 ).toFixed( 2 );
				console.log(
					`Rendered beat-synced music video (${ result.totalFrames } frames, ${ result.width }x${ result.height } @ ${ result.fps }fps, ` +
					`${ beatGrid.bpm.toFixed( 1 ) } BPM [${ analyzed.backend }], format=${ formatKey || 'CUSTOM' }, style=${ style }, fx=${ fxPreset }, audio=${ result.audioMuxed ? 'muxed' : 'none' }) ` +
					`-> ${ result.outputPath } in ${ sec }s`
				);

			} finally {

				await fs.rm( workDir, { recursive: true, force: true } );

			}

			return;

		}

		// cmd === 'render'
		const recipePath = argv[ 1 ];
		const outMp4 = argv[ 2 ];

		if ( ! recipePath || ! outMp4 ) {

			console.error( 'Error: "render" requires <recipe.json> <out.mp4>.\n\n' + USAGE );
			process.exit( 2 );

		}

		const absRecipe = path.resolve( recipePath );
		const rawRecipe = JSON.parse( await fs.readFile( absRecipe, 'utf8' ) );
		const recipeDir = path.dirname( absRecipe );
		const bitrate = Number( getOpt( argv, '--bitrate', '24000000' ) );
		const stillsRaw = getOpt( argv, '--stills', undefined );
		const stillsFrames = stillsRaw ? stillsRaw.split( ',' ).map( ( s ) => Math.max( 0, Math.floor( Number( s.trim() ) ) ) ).filter( Number.isFinite ) : [];
		const stillsDir = getOpt( argv, '--stills-dir', undefined );
		const noAudio = hasFlag( argv, '--no-audio' );

		const workDir = await fs.mkdtemp( path.join( os.tmpdir(), 'rusty3js-mv-render-' ) );

		try {

			const width = Math.max( 160, Math.floor( Number( rawRecipe.width || 1280 ) ) );
			const height = Math.max( 90, Math.floor( Number( rawRecipe.height || 720 ) ) );
			const fps = Math.max( 1, Math.floor( Number( rawRecipe.fps || 30 ) ) );
			const recipe = Object.assign( { width, height, fps }, rawRecipe );

			let audioFile = null;

			if ( recipe.audio ) {

				const rawAudioSrc = typeof recipe.audio === 'string' ? recipe.audio : recipe.audio.src;

				if ( rawAudioSrc ) {

					audioFile = path.isAbsolute( rawAudioSrc ) ? rawAudioSrc : path.resolve( recipeDir, rawAudioSrc );

					if ( ! recipe.beatGrid && existsSync( audioFile ) ) {

						const analyzed = await analyzeAudioFile( audioFile, { tmpDir: workDir, verbose } );
						recipe.beatGrid = analyzed.beatGrid.toJSON();
						recipe.bpm = analyzed.beatGrid.bpm;
						if ( ! recipe.duration ) recipe.duration = analyzed.beatGrid.duration;

					}

				}

			}

			const clipDirs = {};

			if ( Array.isArray( recipe.clips ) ) {

				for ( let i = 0; i < recipe.clips.length; i ++ ) {

					const c = recipe.clips[ i ];

					if ( c && c.src ) {

						const clipSrc = path.isAbsolute( c.src ) ? c.src : path.resolve( recipeDir, c.src );

						if ( existsSync( clipSrc ) ) {

							const clipId = c.id || `clip_${ i }`;
							const frameDir = path.join( workDir, clipId );
							const extracted = extractVideoFrames( clipSrc, frameDir, {
								fps,
								width,
								height,
								format: c.format || 'jpg',
								quality: 2
							} );
							clipDirs[ clipId ] = { dir: frameDir, format: extracted.format };
							c.id = clipId;
							c.fps = extracted.fps;
							c.frameCount = extracted.frameCount;
							c.duration = extracted.frameCount / extracted.fps;
							c.format = extracted.format;

							if ( c.matteSrc ) {

								const mSrc = path.isAbsolute( c.matteSrc ) ? c.matteSrc : path.resolve( recipeDir, c.matteSrc );

								if ( existsSync( mSrc ) ) {

									const matteId = c.matteClipId || `${ clipId }_matte`;
									const matteDir = path.join( workDir, matteId );
									const mEx = extractVideoFrames( mSrc, matteDir, {
										fps,
										width,
										height,
										format: 'png'
									} );
									clipDirs[ matteId ] = { dir: matteDir, format: mEx.format };
									c.matteClipId = matteId;
									c.matteFormat = mEx.format;

								}

							}

						}

					}

				}

			}

			if ( ! recipe.duration ) recipe.duration = ( recipe.beatGrid && recipe.beatGrid.duration ) || 8.0;

			const result = await executeMusicVideoRender( {
				recipe,
				clipDirs,
				audioPath: audioFile,
				outputPath: outMp4,
				rootDir,
				bitrate,
				useWebgpu,
				chromePath,
				stillsFrames,
				stillsDir,
				noAudio,
				verbose
			} );

			const sec = ( ( performance.now() - t0 ) / 1000 ).toFixed( 2 );
			console.log(
				`Rendered music video recipe "${ recipe.title || path.basename( absRecipe ) }" ` +
				`(${ result.totalFrames } frames, ${ result.width }x${ result.height } @ ${ result.fps }fps) -> ${ result.outputPath } in ${ sec }s`
			);

		} finally {

			await fs.rm( workDir, { recursive: true, force: true } );

		}

	} catch ( err ) {

		console.error( err.stack || err.message || err );
		process.exit( 1 );

	}

}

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
	DEFAULT_PLAYER_PAGE,
	VALID_FORMATS,
	VALID_WORLD_3D_THEMES,
	VALID_ENVIRONMENTS,
	VALID_PLACEMENTS,
	VALID_STYLES,
	VALID_FX_PRESETS,
	VALID_CUT_MODES,
	VALID_VELOCITY_MODES,
	VALID_VISUALIZERS
};
