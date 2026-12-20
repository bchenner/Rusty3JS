/**
 * Agent-Ready Music Video & Beat-Synced Lyric Edit Composer for Rusty3JS v0.7.0.
 *
 * Turns an existing generated video (or list of clips) + a song + lyrics into ANY of the
 * 9 popular lyric music video formats from a single declarative JSON recipe:
 * - `planBeatSyncedEdit( beatGrid, clips, options )` — Rhythm-elastic auto-cut planner inspired
 *   by *BEAT* (arXiv 2026): slower 2-bar cuts during intros/verses, rapid 1-bar / half-bar cuts
 *   + velocity speed-ramps + flash/glitch FX hits right on chorus drops!
 * - `validateMusicVideoRecipe( recipe )` — Validates & normalizes a declarative MusicVideoRecipe JSON
 *   (including all 9 `LYRIC_FORMAT_PRESETS` and 4 `WORLD_3D_THEMES`).
 * - `compileMusicVideo( recipe, options )` — Builds a self-contained Three.js stage supporting:
 *   1. **Khantrast 3-Layer Depth Sandwich (`AMV_KHANTRAST`)**: background plate (`Z=-2`) ->
 *      giant slanted repeating wall behind subject (`Z=0`) -> foreground subject cutout (`Z=+1.5`) ->
 *      bordered callout badge & sweeping accent ribbons in front (`Z=+2.2`)!
 *   2. **Dual-Pass 3D Environmental Stage (`TRACKED_WORLD`)**: camera-tracked `DiegeticLyric3D`
 *      composited through WebGPU `EnvironmentalLyricNode` (neon light spill, reflections, bump, shadows).
 *   3. **Full 3D World Fly-Through (`WORLD_3D_FLYTHROUGH`)**: procedural 3D cinema worlds via
 *      `LyricWorld3DStage` (`NEON_TUNNEL`, `CELESTIAL_ATLAS`, `ARCHITECTURAL_HALL`, `CYBER_RAIN_ROOFTOP`).
 *   4. **Scrapbook, Practical Rain-Glass, Viral Velocity, Kinetic Poster, Lofi CRT, Manga Comic**.
 *
 * 100% WebGL + WebGPU safe (imports strictly from `'three'` and WebGL-safe addons).
 *
 * @module MusicVideoComposer
 */

import {
	Color,
	OrthographicCamera,
	PerspectiveCamera,
	Scene
} from 'three';

import { BeatGrid, analyzeBeatGrid } from '../fx/BeatGridAnalyzer.js';
import {
	VELOCITY_MODES,
	VideoPlateClip,
	resolveClipFrame,
	synthesizeProceduralPlateRGBA
} from './VideoPlateClip.js';
import {
	LYRIC_EDIT_STYLES,
	LyricVideoDirector,
	parseLyrics
} from '../mograph/LyricVideoDirector.js';
import {
	DIEGETIC_PLACEMENTS,
	DiegeticLyric3D
} from '../mograph/DiegeticLyric3D.js';
import {
	SPECTRUM_MODES,
	AudioSpectrumVisualizer
} from '../mograph/AudioSpectrumVisualizer.js';
import { CameraMotionTrack } from './VideoMotionTracker.js';
import { WORLD_3D_THEMES, LyricWorld3DStage } from './LyricWorld3DStage.js';
import { LYRIC_FORMAT_PRESETS } from './LyricFormatTemplates.js';

const ENV_PRESET_DEFAULT_PLACEMENTS = Object.freeze( {
	NEON_WET_STREET: 'FLOATING_3D_SIGN',
	WALL_GRAFFITI_NEON: 'BUILDING_WALL',
	ROAD_PROJECTION: 'ROAD_SURFACE',
	HOLOGRAM_STAGE: 'FLOATING_3D_SIGN',
	SKY_MONOLITH: 'SKY_MONOLITH',
	SUNLIT_BILLBOARD: 'BUILDING_WALL',
	FLAT_OVERLAY: null
} );

/**
 * Frozen beat-aligned cutting strategies for {@link planBeatSyncedEdit}.
 *
 * @constant
 * @type {Readonly<Array<string>>}
 */
export const CUT_MODES = Object.freeze( [
	'ENERGY_ADAPTIVE',
	'EVERY_BAR',
	'EVERY_2_BARS',
	'EVERY_BEAT',
	'DROP_STACCATO'
] );

/**
 * Generates a beat-locked edit decision list (`cuts[]`) across the song duration using
 * rhythm-elastic pacing (`ENERGY_ADAPTIVE` cuts slower on verses, faster on chorus drops!).
 *
 * @param {BeatGrid} beatGrid - Analyzed song `BeatGrid`.
 * @param {Array<Object>} clips - Input video clip descriptors (`[{ id, src?, duration?, fps?, frameCount?, trimStart?, velocityMode?, matteClipId? }]`).
 * @param {Object} [options={}] - `{ cutMode = 'ENERGY_ADAPTIVE', duration = beatGrid.duration, defaultVelocity = 'BEAT_RAMP' }`.
 * @return {Array<{
 *   index: number,
 *   clipId: string,
 *   clip: Object,
 *   start: number,
 *   end: number,
 *   barIndex: number,
 *   section: string,
 *   isDropCut: boolean,
 *   velocityMode: string,
 *   flashStrength: number,
 *   zoomBoost: number
 * }>} Ordered beat-aligned edit decision list.
 */
export function planBeatSyncedEdit( beatGrid, clips, options = {} ) {

	if ( ! beatGrid || ! beatGrid.isBeatGrid ) {

		throw new Error( 'planBeatSyncedEdit: valid BeatGrid instance is required.' );

	}

	const clipList = Array.isArray( clips ) && clips.length > 0
		? clips.map( ( c, i ) => Object.assign( {
			id: c.id || `clip_${ i }`,
			fps: c.fps || 30,
			duration: c.duration || 5.0,
			trimStart: c.trimStart || 0,
			wrapMode: c.wrapMode || 'loop'
		}, c ) )
		: [ { id: 'procedural_0', fps: 30, duration: 8.0, trimStart: 0, wrapMode: 'loop' } ];

	const opts = options || {};
	const cutModeReq = String( opts.cutMode || 'ENERGY_ADAPTIVE' ).trim().toUpperCase();
	const cutMode = CUT_MODES.includes( cutModeReq ) ? cutModeReq : 'ENERGY_ADAPTIVE';
	const totalDur = Math.max( 0.5, Number( opts.duration ) || beatGrid.duration || 10.0 );
	const defaultVelocity = opts.defaultVelocity || 'BEAT_RAMP';
	const beatPeriod = 60.0 / beatGrid.bpm;
	const barDur = beatPeriod * beatGrid.beatsPerBar;

	// Build candidate musical cut timestamps strictly on beats/bars
	const cutTimes = [ 0 ];
	const state = {};
	const numBars = Math.max( 1, Math.ceil( totalDur / barDur ) );

	for ( let b = 0; b < numBars; b ++ ) {

		const tBar = beatGrid.getBarTime( b );
		if ( tBar >= totalDur - 0.15 ) break;

		beatGrid.sample( tBar + 0.05, state );
		const isDrop = state.section === 'drop' || state.dropKick > 0.35;

		if ( cutMode === 'EVERY_BEAT' ) {

			for ( let k = 0; k < beatGrid.beatsPerBar; k ++ ) {

				const tb = tBar + k * beatPeriod;
				if ( tb > cutTimes[ cutTimes.length - 1 ] + 0.18 && tb < totalDur - 0.15 ) cutTimes.push( tb );

			}

		} else if ( cutMode === 'EVERY_BAR' ) {

			if ( tBar > cutTimes[ cutTimes.length - 1 ] + 0.25 ) cutTimes.push( tBar );

		} else if ( cutMode === 'EVERY_2_BARS' ) {

			if ( b % 2 === 0 && tBar > cutTimes[ cutTimes.length - 1 ] + 0.25 ) cutTimes.push( tBar );

		} else if ( cutMode === 'DROP_STACCATO' ) {

			if ( isDrop ) {

				// Half-bar staccato cuts on chorus drop!
				const tHalf = tBar + barDur * 0.5;
				if ( tBar > cutTimes[ cutTimes.length - 1 ] + 0.2 ) cutTimes.push( tBar );
				if ( tHalf < totalDur - 0.15 && tHalf > cutTimes[ cutTimes.length - 1 ] + 0.2 ) cutTimes.push( tHalf );

			} else if ( b % 2 === 0 && tBar > cutTimes[ cutTimes.length - 1 ] + 0.25 ) {

				cutTimes.push( tBar );

			}

		} else {

			// ENERGY_ADAPTIVE (BEAT arXiv 2026): 2-bar cuts on calm intro/verse, 1-bar on buildup/drop, half-bar on strong drop bar!
			if ( isDrop ) {

				if ( tBar > cutTimes[ cutTimes.length - 1 ] + 0.2 ) cutTimes.push( tBar );

				if ( state.dropKick > 0.4 ) {

					const tHalf = tBar + barDur * 0.5;
					if ( tHalf < totalDur - 0.15 && tHalf > cutTimes[ cutTimes.length - 1 ] + 0.2 ) cutTimes.push( tHalf );

				}

			} else if ( state.section === 'buildup' ) {

				if ( tBar > cutTimes[ cutTimes.length - 1 ] + 0.2 ) cutTimes.push( tBar );

			} else if ( b % 2 === 0 && tBar > cutTimes[ cutTimes.length - 1 ] + 0.25 ) {

				cutTimes.push( tBar );

			}

		}

	}

	const cuts = [];

	for ( let i = 0; i < cutTimes.length; i ++ ) {

		const start = cutTimes[ i ];
		const end = i + 1 < cutTimes.length ? cutTimes[ i + 1 ] : totalDur;
		if ( end <= start + 0.05 ) continue;

		beatGrid.sample( start + 0.03, state );
		const clip = clipList[ i % clipList.length ];
		const isDropCut = state.section === 'drop' || state.dropKick > 0.35;
		const velMode = clip.velocityMode || ( isDropCut ? defaultVelocity : ( state.section === 'intro' ? 'SLOW_MO' : 'NORMAL' ) );

		// Stagger trimStart cleanly when cycling through a single clip so every cut shows a fresh moment!
		const cycleIdx = Math.floor( i / clipList.length );
		const autoTrim = clip.trimStart !== undefined && clip.trimStart > 0
			? clip.trimStart
			: ( ( cycleIdx * 1.35 ) % Math.max( 0.5, ( clip.duration || 5.0 ) * 0.75 ) );

		cuts.push( {
			index: cuts.length,
			clipId: clip.id,
			clip: Object.assign( {}, clip, { trimStart: autoTrim, velocityMode: velMode } ),
			start,
			end,
			barIndex: state.barIndex,
			section: state.section,
			isDropCut,
			velocityMode: velMode,
			flashStrength: i === 0 ? 0.0 : ( isDropCut ? 1.0 : 0.45 ),
			zoomBoost: isDropCut ? 0.055 : 0.015
		} );

	}

	return cuts;

}

/**
 * Validates and normalizes a declarative `MusicVideoRecipe` JSON object.
 *
 * @param {Object} json - Raw music-video recipe JSON.
 * @return {{ valid: boolean, errors: Array<string>, warnings: Array<string>, normalized: ?Object }} Validation result.
 */
export function validateMusicVideoRecipe( json ) {

	const errors = [];
	const warnings = [];

	if ( ! json || typeof json !== 'object' ) {

		return { valid: false, errors: [ 'Recipe must be a non-null object.' ], warnings, normalized: null };

	}

	// Optional high-level format preset (fills any omitted fields cleanly!)
	let formatKey = null;
	let formatPreset = null;

	if ( json.format !== undefined && json.format !== null && String( json.format ).trim() !== '' ) {

		formatKey = String( json.format ).trim().toUpperCase();
		formatPreset = LYRIC_FORMAT_PRESETS[ formatKey ] || null;

		if ( ! formatPreset ) {

			errors.push( `Unknown lyric format "${ json.format }". Available: ${ Object.keys( LYRIC_FORMAT_PRESETS ).join( ', ' ) }.` );

		}

	}

	const width = json.width !== undefined ? Math.floor( Number( json.width ) ) : 1280;
	const height = json.height !== undefined ? Math.floor( Number( json.height ) ) : 720;
	const fps = json.fps !== undefined ? Number( json.fps ) : 30;

	if ( ! Number.isFinite( width ) || width < 160 || width % 2 !== 0 ) errors.push( 'width must be an even integer >= 160.' );
	if ( ! Number.isFinite( height ) || height < 90 || height % 2 !== 0 ) errors.push( 'height must be an even integer >= 90.' );
	if ( ! Number.isFinite( fps ) || fps < 12 || fps > 120 ) errors.push( 'fps must be in [12, 120].' );

	const defaultStyle = formatPreset ? formatPreset.style : 'VIRAL_KINETIC';
	const styleKey = String( json.style !== undefined ? json.style : defaultStyle ).trim().toUpperCase();

	if ( ! LYRIC_EDIT_STYLES[ styleKey ] ) {

		errors.push( `Unknown lyric style "${ json.style }". Available: ${ Object.keys( LYRIC_EDIT_STYLES ).join( ', ' ) }.` );

	}

	const defaultCut = formatPreset ? formatPreset.cutMode : 'ENERGY_ADAPTIVE';
	const cutModeKey = String( json.cutMode !== undefined ? json.cutMode : defaultCut ).trim().toUpperCase();

	if ( ! CUT_MODES.includes( cutModeKey ) ) {

		errors.push( `Unknown cutMode "${ json.cutMode }". Available: ${ CUT_MODES.join( ', ' ) }.` );

	}

	const defaultVel = formatPreset ? formatPreset.velocityMode : 'BEAT_RAMP';
	const velocityKey = String( json.velocityMode !== undefined ? json.velocityMode : defaultVel ).trim().toUpperCase();

	if ( ! VELOCITY_MODES[ velocityKey ] ) {

		errors.push( `Unknown velocityMode "${ json.velocityMode }". Available: ${ Object.keys( VELOCITY_MODES ).join( ', ' ) }.` );

	}

	const rawVis = json.visualizer !== undefined ? json.visualizer : ( formatPreset ? formatPreset.visualizer : false );
	let visualizer = null;

	if ( rawVis && rawVis !== 'NONE' && rawVis !== false ) {

		const vKey = String( typeof rawVis === 'string' ? rawVis : ( rawVis.mode || 'RADIAL_RING' ) ).trim().toUpperCase();

		if ( ! SPECTRUM_MODES.includes( vKey ) ) {

			errors.push( `Unknown visualizer mode "${ vKey }". Available: ${ SPECTRUM_MODES.join( ', ' ) }.` );

		} else {

			visualizer = typeof rawVis === 'object'
				? Object.assign( {}, rawVis, { mode: vKey } )
				: { mode: vKey };

		}

	}

	const defaultEnv = formatPreset ? formatPreset.environment : 'NEON_WET_STREET';
	const envKey = String( json.environment !== undefined ? json.environment : defaultEnv ).trim().toUpperCase();

	if ( ! Object.prototype.hasOwnProperty.call( ENV_PRESET_DEFAULT_PLACEMENTS, envKey ) ) {

		errors.push( `Unknown environment preset "${ json.environment }". Available: ${ Object.keys( ENV_PRESET_DEFAULT_PLACEMENTS ).join( ', ' ) }.` );

	}

	const defaultPlacement = formatPreset && formatPreset.placement !== undefined
		? formatPreset.placement
		: ( ENV_PRESET_DEFAULT_PLACEMENTS[ envKey ] || null );
	const placementKey = json.placement
		? String( json.placement ).trim().toUpperCase()
		: defaultPlacement;

	if ( placementKey && ! DIEGETIC_PLACEMENTS[ placementKey ] ) {

		errors.push( `Unknown 3D lyric placement "${ json.placement }". Available: ${ Object.keys( DIEGETIC_PLACEMENTS ).join( ', ' ) }.` );

	}

	const rawWorld3D = json.world3DTheme !== undefined
		? json.world3DTheme
		: ( formatPreset ? formatPreset.world3DTheme : null );
	let world3DTheme = null;

	if ( rawWorld3D !== null && rawWorld3D !== undefined && String( rawWorld3D ).trim() !== '' ) {

		world3DTheme = String( rawWorld3D ).trim().toUpperCase();

		if ( ! WORLD_3D_THEMES[ world3DTheme ] ) {

			errors.push( `Unknown world3DTheme "${ rawWorld3D }". Available: ${ Object.keys( WORLD_3D_THEMES ).join( ', ' ) }.` );

		}

	} else if ( formatKey === 'WORLD_3D_FLYTHROUGH' ) {

		world3DTheme = 'NEON_TUNNEL';

	}

	if ( ! json.lyrics ) warnings.push( 'No lyrics supplied; video will edit clips & beat FX without lyric overlay.' );

	if ( errors.length > 0 ) return { valid: false, errors, warnings, normalized: null };

	const defaultFx = formatPreset ? formatPreset.fxPreset : 'CLEAN_POP';
	const defaultDim = formatPreset ? formatPreset.dimBackground : ( envKey === 'FLAT_OVERLAY' ? 0.16 : 0.08 );
	const defaultBeatZoom = formatPreset ? formatPreset.beatZoomAmount : 0.045;
	const defaultBehind = formatPreset ? formatPreset.textBehindSubject : ( styleKey === 'AMV_KHANTRAST' );

	const normalized = {
		title: String( json.title || 'Rusty3JS Music Video' ),
		format: formatKey,
		width,
		height,
		fps,
		duration: json.duration !== undefined ? Number( json.duration ) : null,
		bpm: json.bpm !== undefined ? Number( json.bpm ) : null,
		style: styleKey,
		styleOverrides: json.styleOverrides || {},
		environment: envKey,
		placement: placementKey,
		world3DTheme,
		planarCorners: Array.isArray( json.planarCorners ) ? json.planarCorners : null,
		envOptions: Object.assign( {}, json.envOptions || {} ),
		cutMode: cutModeKey,
		velocityMode: velocityKey,
		fxPreset: String( json.fxPreset || ( json.fx && json.fx.preset ) || defaultFx ).trim().toUpperCase(),
		fx: Object.assign( {}, json.fx || {} ),
		visualizer,
		dimBackground: json.dimBackground !== undefined ? Number( json.dimBackground ) : defaultDim,
		beatZoomAmount: json.beatZoomAmount !== undefined ? Number( json.beatZoomAmount ) : defaultBeatZoom,
		textBehindSubject: json.textBehindSubject !== undefined ? Boolean( json.textBehindSubject ) : defaultBehind,
		artistTag: json.artistTag ? String( json.artistTag ) : '',
		palette: json.palette && typeof json.palette === 'object' ? Object.assign( {}, json.palette ) : null,
		clips: Array.isArray( json.clips ) ? json.clips.slice() : [],
		cameraTracks: json.cameraTracks || null,
		lyrics: json.lyrics || '',
		audio: json.audio || null,
		beatGrid: json.beatGrid || null
	};

	return { valid: true, errors, warnings, normalized };

}

/**
 * Compiles a validated `MusicVideoRecipe` into an executable, deterministic Rusty3JS stage
 * (100% WebGL + WebGPU compatible!) supporting all 9 lyric video formats:
 * - Khantrast 3-Layer Depth Sandwich (`AMV_KHANTRAST` with behind-subject wall + foreground badge)
 * - Dual-Pass 3D Environmental Signage (`TRACKED_WORLD` + `EnvironmentalLyricNode`)
 * - Full 3D World Camera-Fly-Through (`WORLD_3D_FLYTHROUGH` + `LyricWorld3DStage`)
 * - Scrapbook, Practical Rain Glass, Viral Velocity, Kinetic Poster, Lofi CRT, and Manga Comic!
 *
 * @param {Object} recipeJson - Declarative `MusicVideoRecipe` JSON.
 * @param {Object} [options={}] - `{ beatGrid, audioDriver, frameLoader, proceduralFallback = true }`.
 * @return {Object} Compiled music-video player handle.
 */
export function compileMusicVideo( recipeJson, options = {} ) {

	const check = validateMusicVideoRecipe( recipeJson );

	if ( ! check.valid ) {

		throw new Error( `Invalid MusicVideoRecipe: ${ check.errors.join( ' | ' ) }` );

	}

	const recipe = check.normalized;
	const opts = options || {};

	// 1. Resolve BeatGrid (explicit option, embedded JSON, PCM buffer, or clean synthetic BPM grid)
	let beatGrid = null;

	if ( opts.beatGrid && opts.beatGrid.isBeatGrid ) {

		beatGrid = opts.beatGrid;

	} else if ( recipe.beatGrid ) {

		beatGrid = recipe.beatGrid.isBeatGrid ? recipe.beatGrid : BeatGrid.fromJSON( recipe.beatGrid );

	} else if ( opts.pcm instanceof Float32Array ) {

		beatGrid = analyzeBeatGrid( opts.pcm, opts.sampleRate || 44100 );

	} else {

		const fallbackBpm = recipe.bpm || 124;
		const dur = recipe.duration || 12.0;
		const period = 60 / fallbackBpm;
		const beats = [];
		const bars = [];

		for ( let i = 0; i * period < dur; i ++ ) {

			beats.push( i * period );
			if ( i % 4 === 0 ) bars.push( i * period );

		}

		beatGrid = new BeatGrid( {
			bpm: fallbackBpm,
			confidence: 1.0,
			beatsPerBar: 4,
			downbeatOffset: 0,
			duration: dur,
			frameRate: 30,
			backend: 'synthetic',
			beats,
			bars,
			drops: bars.length >= 3 ? [ { time: bars[ 2 ], barIndex: 2, energyJump: 0.4, strength: 0.9 } ] : [],
			sections: [
				{ label: 'verse', start: 0, end: Math.min( dur, bars[ 2 ] || dur * 0.5 ), energy: 0.45 },
				{ label: 'drop', start: Math.min( dur, bars[ 2 ] || dur * 0.5 ), end: dur, energy: 0.88 }
			]
		} );

	}

	const duration = recipe.duration !== null && recipe.duration > 0 ? recipe.duration : Math.max( 1.0, beatGrid.duration || 10.0 );
	const totalFrames = Math.max( 1, Math.round( duration * recipe.fps ) );
	const aspect = recipe.width / recipe.height;

	// 2. Plan rhythm-elastic beat-locked clip cuts
	const cuts = planBeatSyncedEdit( beatGrid, recipe.clips, {
		cutMode: recipe.cutMode,
		duration,
		defaultVelocity: recipe.velocityMode
	} );

	const normalizedLyrics = parseLyrics( recipe.lyrics, { beatGrid } );
	const isWorld3D = Boolean( recipe.world3DTheme || recipe.format === 'WORLD_3D_FLYTHROUGH' );
	const isEnvironmental = ! isWorld3D && recipe.environment !== 'FLAT_OVERLAY';

	// 3A. Format #2 — Full 3D World Camera-Fly-Through Typography (`LyricWorld3DStage`)
	let world3D = null;

	if ( isWorld3D ) {

		world3D = new LyricWorld3DStage( {
			theme: recipe.world3DTheme || 'NEON_TUNNEL',
			lyrics: normalizedLyrics,
			beatGrid,
			aspect,
			duration,
			palette: recipe.palette
		} );

	}

	// 3B. Footage Plate Stage (always built unless pure 3D World)
	const stageHeight = 9.0;
	const stageWidth = stageHeight * aspect;
	const cameraTracks = {};

	if ( recipe.cameraTracks && typeof recipe.cameraTracks === 'object' ) {

		for ( const cid of Object.keys( recipe.cameraTracks ) ) {

			const tr = recipe.cameraTracks[ cid ];
			cameraTracks[ cid ] = tr && tr.isCameraMotionTrack ? tr : CameraMotionTrack.fromJSON( tr );

		}

	}

	const videoScene = isWorld3D ? world3D.scene : new Scene();
	if ( ! isWorld3D ) videoScene.background = new Color( 0x07090f );

	const videoCamera = isWorld3D
		? world3D.camera
		: new OrthographicCamera(
			- stageWidth * 0.5,
			stageWidth * 0.5,
			stageHeight * 0.5,
			- stageHeight * 0.5,
			0.1,
			50
		);

	if ( ! isWorld3D ) {

		videoCamera.position.set( 0, 0, 10 );
		videoCamera.lookAt( 0, 0, 0 );

	}

	const videoPlate = isWorld3D ? null : new VideoPlateClip( {
		width: stageWidth,
		height: stageHeight,
		fit: 'cover',
		zBackground: - 2.0,
		zForeground: 1.5,
		beatZoomAmount: recipe.beatZoomAmount,
		dimBackground: recipe.dimBackground,
		frameLoader: opts.frameLoader || null
	} );
	if ( videoPlate ) videoScene.add( videoPlate );

	// Dual-pass 3D perspective stage for environmental lyrics
	const lyricScene = isEnvironmental ? new Scene() : videoScene;
	if ( isEnvironmental ) lyricScene.background = null;

	const lyricCamera = isEnvironmental
		? new PerspectiveCamera( 46, aspect, 0.1, 100 )
		: videoCamera;

	if ( isEnvironmental ) {

		lyricCamera.position.set( 0, 0, 11.2 );
		lyricCamera.lookAt( 0, 0, 0 );

	}

	let visualizer = null;

	if ( recipe.visualizer && ! isWorld3D ) {

		visualizer = new AudioSpectrumVisualizer( Object.assign( {
			mode: recipe.visualizer.mode,
			barCount: 48,
			radius: Math.min( stageWidth, stageHeight ) * 0.30,
			width: stageWidth * 0.78,
			maxBarHeight: stageHeight * 0.15
		}, recipe.visualizer ) );
		visualizer.position.z = isEnvironmental ? - 2.4 : - 0.35;
		if ( visualizer.mode === 'LINEAR_BARS' ) visualizer.position.y = - stageHeight * 0.42;
		lyricScene.add( visualizer );

	}

	let diegeticLyric = null;
	let lyricDirector = null;
	let bgLyricDirector = null;
	let fgLyricDirector = null;
	const isDualLayerAmv = ! isWorld3D && ! isEnvironmental && recipe.style === 'AMV_KHANTRAST';

	if ( isWorld3D ) {

		// Lightweight mirror director for telemetry / HUD style readout
		lyricDirector = new LyricVideoDirector( {
			lyrics: normalizedLyrics,
			style: recipe.style,
			styleOverrides: recipe.styleOverrides,
			beatGrid,
			canvasWidth: 160,
			canvasHeight: 90,
			planeWidth: 1,
			planeHeight: 1
		} );

	} else if ( isEnvironmental ) {

		diegeticLyric = new DiegeticLyric3D( {
			placement: recipe.placement || 'FLOATING_3D_SIGN',
			style: recipe.style,
			styleOverrides: recipe.styleOverrides,
			lyrics: normalizedLyrics,
			beatGrid,
			planarCorners: recipe.planarCorners,
			planeWidth: stageWidth * 0.92,
			planeHeight: stageHeight * 0.92,
			canvasWidth: recipe.width,
			canvasHeight: recipe.height,
			fps: recipe.fps
		} );
		if ( recipe.palette ) diegeticLyric.director.applyScenePalette( recipe.palette );
		lyricDirector = diegeticLyric.director;
		lyricScene.add( diegeticLyric );

	} else if ( isDualLayerAmv ) {

		// KHANTRAST 3-LAYER DEPTH SANDWICH:
		// Z=-2.0: Background Footage -> Z=0.0: Giant Slanted Stacked Wall (BEHIND character!)
		// -> Z=+1.5: Foreground Subject Cutout (videoPlate.foregroundMesh)
		// -> Z=+2.2: Bordered PANIC!-style Callout Badge + Sweeping Accent Ribbons (IN FRONT!)
		bgLyricDirector = new LyricVideoDirector( {
			lyrics: normalizedLyrics,
			style: 'AMV_KHANTRAST',
			styleOverrides: recipe.styleOverrides,
			renderLayer: 'background',
			artistTag: recipe.artistTag,
			beatGrid,
			canvasWidth: recipe.width,
			canvasHeight: recipe.height,
			planeWidth: stageWidth,
			planeHeight: stageHeight,
			zIndex: 0.0
		} );
		fgLyricDirector = new LyricVideoDirector( {
			lyrics: normalizedLyrics,
			style: 'AMV_KHANTRAST',
			styleOverrides: recipe.styleOverrides,
			renderLayer: 'foreground',
			artistTag: recipe.artistTag,
			beatGrid,
			canvasWidth: recipe.width,
			canvasHeight: recipe.height,
			planeWidth: stageWidth,
			planeHeight: stageHeight,
			zIndex: 2.2
		} );

		if ( recipe.palette ) {

			bgLyricDirector.applyScenePalette( recipe.palette );
			fgLyricDirector.applyScenePalette( recipe.palette );

		}

		videoScene.add( bgLyricDirector );
		videoScene.add( fgLyricDirector );
		lyricDirector = bgLyricDirector;

	} else {

		lyricDirector = new LyricVideoDirector( {
			lyrics: normalizedLyrics,
			style: recipe.style,
			styleOverrides: recipe.styleOverrides,
			artistTag: recipe.artistTag,
			beatGrid,
			canvasWidth: recipe.width,
			canvasHeight: recipe.height,
			planeWidth: stageWidth,
			planeHeight: stageHeight,
			zIndex: recipe.textBehindSubject ? 0.0 : 2.0
		} );
		if ( recipe.palette ) lyricDirector.applyScenePalette( recipe.palette );
		videoScene.add( lyricDirector );

	}

	const scene = videoScene;
	const camera = videoCamera;

	const audioDriver = opts.audioDriver || null;
	const useProceduralBackdrop = ! isWorld3D && opts.proceduralFallback !== false && ! opts.frameLoader;
	const beatScratch = {};
	const audioScratch = {};

	function _findCut( t ) {

		for ( let i = 0; i < cuts.length; i ++ ) {

			if ( t >= cuts[ i ].start && ( t < cuts[ i ].end || i === cuts.length - 1 ) ) {

				return cuts[ i ];

			}

		}

		return cuts[ 0 ];

	}

	function setStyle( styleName, overrides = {} ) {

		if ( diegeticLyric ) {

			diegeticLyric.setStyle( styleName, overrides );

		} else if ( bgLyricDirector && fgLyricDirector ) {

			bgLyricDirector.setStyle( styleName, overrides );
			fgLyricDirector.setStyle( styleName, overrides );
			const isKhantrast = bgLyricDirector.styleName === 'AMV_KHANTRAST';
			bgLyricDirector.renderLayer = isKhantrast ? 'background' : 'all';
			fgLyricDirector.visible = isKhantrast;

		} else if ( lyricDirector ) {

			lyricDirector.setStyle( styleName, overrides );

		}

	}

	function applyScenePalette( palette ) {

		if ( world3D ) world3D.applyScenePalette( palette );
		if ( diegeticLyric ) diegeticLyric.director.applyScenePalette( palette );
		if ( bgLyricDirector ) bgLyricDirector.applyScenePalette( palette );
		if ( fgLyricDirector ) fgLyricDirector.applyScenePalette( palette );
		if ( lyricDirector && lyricDirector !== bgLyricDirector && ( ! diegeticLyric || lyricDirector !== diegeticLyric.director ) ) {

			lyricDirector.applyScenePalette( palette );

		}

	}

	function evaluateTime( timeSeconds ) {

		const t = Math.max( 0, Number( timeSeconds ) || 0 );
		const beatState = beatGrid.sample( t, beatScratch );
		const audioSample = audioDriver ? audioDriver.evaluate( t, audioScratch ) : null;
		const activeCut = _findCut( t );
		const localTime = Math.max( 0, t - activeCut.start );
		const cutFlash = activeCut.flashStrength * Math.exp( - localTime * 11.0 );

		const clipFrame = resolveClipFrame( activeCut.clip, localTime, beatGrid.bpm );

		if ( videoPlate ) {

			if ( useProceduralBackdrop ) {

				const rgba = synthesizeProceduralPlateRGBA( 64, 36, t, beatState, activeCut.index );
				videoPlate.setFrame( { data: rgba, width: 64, height: 36 } );

			}

			videoPlate.evaluate( beatState, { zoomBoost: activeCut.zoomBoost * beatState.beatKick } );

		}

		let lyricState = null;
		let envState = null;
		let worldState = null;

		if ( world3D ) {

			worldState = world3D.evaluate( t, beatState );
			lyricState = lyricDirector.evaluate( t, beatState );

		} else if ( diegeticLyric ) {

			diegeticLyric.cameraTrack = cameraTracks[ activeCut.clipId ] || null;
			envState = diegeticLyric.evaluate( t, beatState, {
				sourceFrame: clipFrame.frameIndex,
				cutStartFrame: Math.round( ( activeCut.clip.trimStart || 0 ) * ( activeCut.clip.fps || recipe.fps ) )
			} );
			lyricState = envState.lyricState;

		} else if ( bgLyricDirector && fgLyricDirector ) {

			lyricState = bgLyricDirector.evaluate( t, beatState );
			if ( fgLyricDirector.visible ) fgLyricDirector.evaluate( t, beatState );

		} else {

			lyricState = lyricDirector.evaluate( t, beatState );

		}

		if ( visualizer ) visualizer.evaluate( t, beatState, audioSample );

		return {
			time: t,
			beatState: Object.assign( {}, beatState ),
			activeCut,
			cutFlash,
			clipId: activeCut.clipId,
			sourceFrame: clipFrame.frameIndex,
			sourceTime: clipFrame.sourceTime,
			lyricState,
			envState,
			worldState,
			format: recipe.format,
			environment: recipe.environment,
			fxPreset: recipe.fxPreset
		};

	}

	function evaluateFrame( frameIndex ) {

		return evaluateTime( Math.max( 0, frameIndex ) / recipe.fps );

	}

	async function prepareFrameAsync( frameIndex ) {

		const t = Math.max( 0, frameIndex ) / recipe.fps;
		const activeCut = _findCut( t );
		const localTime = Math.max( 0, t - activeCut.start );
		const clipFrame = resolveClipFrame( activeCut.clip, localTime, beatGrid.bpm );

		if ( videoPlate && opts.frameLoader ) {

			await videoPlate.loadClipFrame( activeCut.clipId, clipFrame.frameIndex, activeCut.clip.matteClipId || null );

		}

		return evaluateTime( t );

	}

	function dispose() {

		if ( videoPlate ) videoPlate.dispose();
		if ( world3D ) world3D.dispose();
		if ( diegeticLyric ) {

			diegeticLyric.dispose();

		} else if ( bgLyricDirector && fgLyricDirector ) {

			bgLyricDirector.dispose();
			fgLyricDirector.dispose();

		} else if ( lyricDirector ) {

			lyricDirector.dispose();

		}

		if ( visualizer ) visualizer.dispose();

	}

	return {
		recipe,
		isEnvironmental,
		isWorld3D,
		isDualLayerAmv,
		scene,
		camera,
		videoScene,
		videoCamera,
		lyricScene,
		lyricCamera,
		world3D,
		beatGrid,
		cuts,
		videoPlate,
		diegeticLyric,
		lyricDirector,
		bgLyricDirector,
		fgLyricDirector,
		visualizer,
		cameraTracks,
		duration,
		totalFrames,
		setStyle,
		applyScenePalette,
		evaluateTime,
		evaluateFrame,
		prepareFrameAsync,
		dispose
	};

}
