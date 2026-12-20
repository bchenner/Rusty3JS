/**
 * Agent-Ready Music Video & Beat-Synced Lyric Edit Composer for Rusty3JS v0.6.0.
 *
 * Turns an existing generated video (or list of clips) + a song + lyrics into a complete,
 * beat-locked music video edit from a single declarative JSON recipe:
 * - `planBeatSyncedEdit( beatGrid, clips, options )` — Rhythm-elastic auto-cut planner inspired
 *   by *BEAT* (arXiv 2026): slower 2-bar cuts during intros/verses, rapid 1-bar / half-bar cuts
 *   + velocity speed-ramps + flash/glitch FX hits right on chorus drops!
 * - `validateMusicVideoRecipe( recipe )` — Validates & normalizes a declarative MusicVideoRecipe JSON
 * - `compileMusicVideo( recipe, options )` — Builds a self-contained Three.js `Scene` + `OrthographicCamera`
 *   + `VideoPlateClip` + `LyricVideoDirector` + optional `AudioSpectrumVisualizer`, exposing pure-time
 *   deterministic `evaluateFrame( frameIndex )` & `evaluateTime( timeSeconds )` (100% WebGL + WebGPU safe!).
 *
 * @module MusicVideoComposer
 */

import {
	Color,
	OrthographicCamera,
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
	SPECTRUM_MODES,
	AudioSpectrumVisualizer
} from '../mograph/AudioSpectrumVisualizer.js';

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

	const width = json.width !== undefined ? Math.floor( Number( json.width ) ) : 1280;
	const height = json.height !== undefined ? Math.floor( Number( json.height ) ) : 720;
	const fps = json.fps !== undefined ? Number( json.fps ) : 30;

	if ( ! Number.isFinite( width ) || width < 160 || width % 2 !== 0 ) errors.push( 'width must be an even integer >= 160.' );
	if ( ! Number.isFinite( height ) || height < 90 || height % 2 !== 0 ) errors.push( 'height must be an even integer >= 90.' );
	if ( ! Number.isFinite( fps ) || fps < 12 || fps > 120 ) errors.push( 'fps must be in [12, 120].' );

	const styleKey = String( json.style || 'VIRAL_KINETIC' ).trim().toUpperCase();

	if ( ! LYRIC_EDIT_STYLES[ styleKey ] ) {

		errors.push( `Unknown lyric style "${ json.style }". Available: ${ Object.keys( LYRIC_EDIT_STYLES ).join( ', ' ) }.` );

	}

	const cutModeKey = String( json.cutMode || 'ENERGY_ADAPTIVE' ).trim().toUpperCase();

	if ( ! CUT_MODES.includes( cutModeKey ) ) {

		errors.push( `Unknown cutMode "${ json.cutMode }". Available: ${ CUT_MODES.join( ', ' ) }.` );

	}

	const velocityKey = String( json.velocityMode || 'BEAT_RAMP' ).trim().toUpperCase();

	if ( ! VELOCITY_MODES[ velocityKey ] ) {

		errors.push( `Unknown velocityMode "${ json.velocityMode }". Available: ${ Object.keys( VELOCITY_MODES ).join( ', ' ) }.` );

	}

	let visualizer = null;

	if ( json.visualizer && json.visualizer !== 'NONE' && json.visualizer !== false ) {

		const vKey = String( typeof json.visualizer === 'string' ? json.visualizer : ( json.visualizer.mode || 'RADIAL_RING' ) ).trim().toUpperCase();

		if ( ! SPECTRUM_MODES.includes( vKey ) ) {

			errors.push( `Unknown visualizer mode "${ vKey }". Available: ${ SPECTRUM_MODES.join( ', ' ) }.` );

		} else {

			visualizer = typeof json.visualizer === 'object'
				? Object.assign( {}, json.visualizer, { mode: vKey } )
				: { mode: vKey };

		}

	}

	if ( ! json.lyrics ) warnings.push( 'No lyrics supplied; video will edit clips & beat FX without lyric overlay.' );

	if ( errors.length > 0 ) return { valid: false, errors, warnings, normalized: null };

	const normalized = {
		title: String( json.title || 'Rusty3JS Music Video' ),
		width,
		height,
		fps,
		duration: json.duration !== undefined ? Number( json.duration ) : null,
		bpm: json.bpm !== undefined ? Number( json.bpm ) : null,
		style: styleKey,
		styleOverrides: json.styleOverrides || {},
		cutMode: cutModeKey,
		velocityMode: velocityKey,
		fxPreset: String( json.fxPreset || ( json.fx && json.fx.preset ) || 'CLEAN_POP' ).trim().toUpperCase(),
		fx: Object.assign( {}, json.fx || {} ),
		visualizer,
		dimBackground: json.dimBackground !== undefined ? Number( json.dimBackground ) : 0.16,
		beatZoomAmount: json.beatZoomAmount !== undefined ? Number( json.beatZoomAmount ) : 0.045,
		textBehindSubject: Boolean( json.textBehindSubject ),
		clips: Array.isArray( json.clips ) ? json.clips.slice() : [],
		lyrics: json.lyrics || '',
		audio: json.audio || null,
		beatGrid: json.beatGrid || null
	};

	return { valid: true, errors, warnings, normalized };

}

/**
 * Compiles a validated `MusicVideoRecipe` into an executable, deterministic Rusty3JS scene
 * (100% WebGL + WebGPU compatible!) with frame-exact clip lookup, beat-locked kinetic lyrics,
 * optional audio spectrum visualizer, and FX telemetry for `MusicVideoFXNode`.
 *
 * @param {Object} recipeJson - Declarative `MusicVideoRecipe` JSON.
 * @param {Object} [options={}] - `{ beatGrid, audioDriver, frameLoader, proceduralFallback = true }`.
 * @return {{
 *   recipe: Object,
 *   scene: Scene,
 *   camera: OrthographicCamera,
 *   beatGrid: BeatGrid,
 *   cuts: Array<Object>,
 *   videoPlate: VideoPlateClip,
 *   lyricDirector: LyricVideoDirector,
 *   visualizer: ?AudioSpectrumVisualizer,
 *   duration: number,
 *   totalFrames: number,
 *   evaluateTime: Function,
 *   evaluateFrame: Function,
 *   prepareFrameAsync: Function,
 *   dispose: Function
 * }} Compiled music-video player handle.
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

	// 2. Plan rhythm-elastic beat-locked clip cuts
	const cuts = planBeatSyncedEdit( beatGrid, recipe.clips, {
		cutMode: recipe.cutMode,
		duration,
		defaultVelocity: recipe.velocityMode
	} );

	// 3. Build 16:9 / 9:16 exact aspect-matched orthographic music-video stage
	const aspect = recipe.width / recipe.height;
	const stageHeight = 9.0;
	const stageWidth = stageHeight * aspect;

	const scene = new Scene();
	scene.background = new Color( 0x07090f );

	const camera = new OrthographicCamera(
		- stageWidth * 0.5,
		stageWidth * 0.5,
		stageHeight * 0.5,
		- stageHeight * 0.5,
		0.1,
		50
	);
	camera.position.set( 0, 0, 10 );
	camera.lookAt( 0, 0, 0 );

	const videoPlate = new VideoPlateClip( {
		width: stageWidth,
		height: stageHeight,
		fit: 'cover',
		zBackground: - 2.0,
		zForeground: 1.5,
		beatZoomAmount: recipe.beatZoomAmount,
		dimBackground: recipe.dimBackground,
		frameLoader: opts.frameLoader || null
	} );
	scene.add( videoPlate );

	let visualizer = null;

	if ( recipe.visualizer ) {

		visualizer = new AudioSpectrumVisualizer( Object.assign( {
			mode: recipe.visualizer.mode,
			barCount: 48,
			radius: Math.min( stageWidth, stageHeight ) * 0.30,
			width: stageWidth * 0.78,
			maxBarHeight: stageHeight * 0.16
		}, recipe.visualizer ) );
		visualizer.position.z = - 0.35;
		if ( visualizer.mode === 'LINEAR_BARS' ) visualizer.position.y = - stageHeight * 0.44;
		scene.add( visualizer );

	}

	const normalizedLyrics = parseLyrics( recipe.lyrics, { beatGrid } );
	const lyricDirector = new LyricVideoDirector( {
		lyrics: normalizedLyrics,
		style: recipe.style,
		styleOverrides: recipe.styleOverrides,
		beatGrid,
		canvasWidth: recipe.width,
		canvasHeight: recipe.height,
		planeWidth: stageWidth,
		planeHeight: stageHeight,
		zIndex: 0.5
	} );
	scene.add( lyricDirector );

	const audioDriver = opts.audioDriver || null;
	const useProceduralBackdrop = opts.proceduralFallback !== false && ! opts.frameLoader;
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

	function evaluateTime( timeSeconds ) {

		const t = Math.max( 0, Number( timeSeconds ) || 0 );
		const beatState = beatGrid.sample( t, beatScratch );
		const audioSample = audioDriver ? audioDriver.evaluate( t, audioScratch ) : null;
		const activeCut = _findCut( t );
		const localTime = Math.max( 0, t - activeCut.start );
		const cutFlash = activeCut.flashStrength * Math.exp( - localTime * 11.0 );

		const clipFrame = resolveClipFrame( activeCut.clip, localTime, beatGrid.bpm );

		if ( useProceduralBackdrop ) {

			const rgba = synthesizeProceduralPlateRGBA( 64, 36, t, beatState, activeCut.index );
			videoPlate.setFrame( { data: rgba, width: 64, height: 36 } );

		}

		videoPlate.evaluate( beatState, { zoomBoost: activeCut.zoomBoost * beatState.beatKick } );
		const lyricState = lyricDirector.evaluate( t, beatState );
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

		if ( opts.frameLoader ) {

			await videoPlate.loadClipFrame( activeCut.clipId, clipFrame.frameIndex, activeCut.clip.matteClipId || null );

		}

		return evaluateTime( t );

	}

	function dispose() {

		videoPlate.dispose();
		lyricDirector.dispose();
		if ( visualizer ) visualizer.dispose();

	}

	return {
		recipe,
		scene,
		camera,
		beatGrid,
		cuts,
		videoPlate,
		lyricDirector,
		visualizer,
		duration,
		totalFrames,
		evaluateTime,
		evaluateFrame,
		prepareFrameAsync,
		dispose
	};

}
