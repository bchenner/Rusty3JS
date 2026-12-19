/**
 * Pure-Node zero-`'three'` studio audio director that analyzes any `MovieBlueprint`
 * JSON document (raw or validated) and synthesizes a fully scored, foley-layered,
 * broadcast-safe 16-bit stereo RIFF/WAVE soundtrack.
 *
 * Pairs directly with {@link SoundFXSynth}, {@link AudioTrackMuxer}, and
 * {@link AudioReactiveDriver}:
 * - `BLUEPRINT_AUDIO_MOODS`: deeply frozen catalog mapping interior/exterior set
 *   presets and cinema looks to curated music, ambience, and transition SFX profiles.
 * - `extractAudioCuesFromBlueprint`: pure analyzer extracting exact timeline duration,
 *   resolved mood configuration, timed `SoundFXSynth` event cues (slate clicks,
 *   camera shot cut whooshes, title-card/caption UI pops, dramatic emotion sub-impacts),
 *   and stereo-panned normalized dialogue voiceover lines.
 * - `scoreMovieBlueprint`: full mastering renderer layering procedural music, ambient
 *   beds, timed foley/SFX, and optional stereo-panned formant voiceover speech with
 *   smooth mastering soft-clipping and optional WAV file output.
 *
 * @module BlueprintAudioScorer
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { encodeWavBuffer } from './AudioTrackMuxer.js';
import { SFX_PRESETS, generateFootstepEvents, renderSoundscapeFromEvents } from './SoundFXSynth.js';

const _TWO_PI = Math.PI * 2;
const _DEFAULT_SAMPLE_RATE = 44100;
const _FORMANT_NATIVE_RATE = 22050;
const _VOWELS = 'aeiouy';

const _DRAMATIC_EMOTIONS = Object.freeze( new Set( [
	'surprised',
	'angry',
	'shocked',
	'furious',
	'fear',
	'terrified',
	'dramatic',
	'intense'
] ) );

// Formant synthesis profiles per Oculus / Preston Blair viseme code:
// [ f1, bw1, a1, f2, bw2, a2, f3, bw3, a3, voiceGain, noiseGain, noiseFreq, noiseBW, durationWeight ]
const _FORMANT_PROFILES = Object.freeze( {
	sil: Object.freeze( [ 300, 100, 0.00, 1000, 150, 0.00, 2400, 200, 0.00, 0.00, 0.00, 3500, 1000, 1.0 ] ),
	aa: Object.freeze( [ 760, 90, 1.00, 1220, 110, 0.42, 2500, 160, 0.10, 0.90, 0.00, 3500, 1000, 1.45 ] ),
	E: Object.freeze( [ 620, 85, 0.78, 1850, 110, 0.80, 2550, 150, 0.14, 0.85, 0.00, 3500, 1000, 1.35 ] ),
	ih: Object.freeze( [ 290, 65, 0.46, 2320, 110, 0.98, 2950, 160, 0.16, 0.82, 0.00, 3500, 1000, 1.35 ] ),
	oh: Object.freeze( [ 410, 75, 0.68, 820, 95, 0.84, 2400, 150, 0.05, 0.88, 0.00, 3500, 1000, 1.40 ] ),
	ou: Object.freeze( [ 295, 65, 1.00, 720, 90, 0.30, 2250, 140, 0.04, 0.86, 0.00, 3500, 1000, 1.40 ] ),
	SS: Object.freeze( [ 300, 100, 0.00, 1200, 150, 0.00, 2500, 200, 0.00, 0.00, 0.48, 4600, 850, 0.90 ] ),
	CH: Object.freeze( [ 300, 100, 0.00, 1200, 150, 0.00, 2500, 200, 0.00, 0.00, 0.44, 3800, 950, 0.85 ] ),
	FF: Object.freeze( [ 280, 80, 0.25, 1500, 150, 0.15, 2500, 200, 0.00, 0.12, 0.30, 2750, 1700, 0.85 ] ),
	TH: Object.freeze( [ 280, 80, 0.20, 1500, 150, 0.15, 2500, 200, 0.00, 0.10, 0.28, 3050, 1650, 0.80 ] ),
	PP: Object.freeze( [ 250, 70, 1.00, 700, 100, 0.14, 2200, 160, 0.02, 0.13, 0.00, 3500, 1000, 0.65 ] ),
	DD: Object.freeze( [ 350, 80, 0.55, 1750, 120, 0.48, 2550, 160, 0.10, 0.45, 0.06, 3600, 1200, 0.65 ] ),
	kk: Object.freeze( [ 400, 90, 0.55, 1450, 130, 0.45, 2400, 160, 0.08, 0.40, 0.08, 3100, 1300, 0.65 ] ),
	nn: Object.freeze( [ 280, 70, 0.80, 1520, 110, 0.38, 2450, 150, 0.08, 0.55, 0.00, 3500, 1000, 0.75 ] ),
	RR: Object.freeze( [ 430, 80, 0.70, 1280, 110, 0.55, 1750, 140, 0.22, 0.72, 0.00, 3500, 1000, 0.80 ] )
} );

// Distinct speaker fundamental frequencies (Hz) so alternating cast voices are clearly separated
const _SPEAKER_PITCH_PALETTE = Object.freeze( [ 142, 186, 126, 208, 162, 116 ] );

/**
 * Recursively freezes an object graph so exported catalogs are strictly immutable.
 *
 * @private
 * @param {any} value - Value to deep-freeze.
 * @return {any} Deeply frozen value.
 */
function _deepFreeze( value ) {

	if ( value !== null && typeof value === 'object' && ! Object.isFrozen( value ) ) {

		Object.freeze( value );
		const keys = Object.keys( value );

		for ( let i = 0; i < keys.length; i ++ ) {

			_deepFreeze( value[ keys[ i ] ] );

		}

	}

	return value;

}

/**
 * Deeply frozen mapping from `MovieBlueprint` `set.preset` and `look` keys to curated
 * default studio audio mood configurations (`musicStyle`, `bpm`, `musicGain`,
 * `ambientPreset`, `ambientGain`, `transitionSfx`, `accentSfx`).
 *
 * @constant
 * @type {Readonly<Object<string, Readonly<Object>>>}
 */
const BLUEPRINT_AUDIO_MOODS = _deepFreeze( {

	// Interior studio sets
	EXPLAINER_DESK_STUDIO: {
		id: 'EXPLAINER_DESK_STUDIO',
		musicStyle: 'EXPLAINER_BEAT',
		bpm: 118,
		musicGain: 0.28,
		ambientPreset: null,
		ambientGain: 0.0,
		transitionSfx: 'WHOOSH_TRANSITION',
		accentSfx: 'UI_POP'
	},
	PODCAST_LOUNGE: {
		id: 'PODCAST_LOUNGE',
		musicStyle: 'EXPLAINER_BEAT',
		bpm: 112,
		musicGain: 0.26,
		ambientPreset: null,
		ambientGain: 0.0,
		transitionSfx: 'WHOOSH_TRANSITION',
		accentSfx: 'UI_POP'
	},
	ARCHITECT_LOFT: {
		id: 'ARCHITECT_LOFT',
		musicStyle: 'AMBIENT_PAD',
		bpm: 100,
		musicGain: 0.28,
		ambientPreset: null,
		ambientGain: 0.0,
		transitionSfx: 'WHOOSH_TRANSITION',
		accentSfx: 'UI_POP'
	},
	CYBERPUNK_CONTROL_ROOM: {
		id: 'CYBERPUNK_CONTROL_ROOM',
		musicStyle: 'CINEMA_PULSE',
		bpm: 124,
		musicGain: 0.34,
		ambientPreset: 'RAIN_BED',
		ambientGain: 0.26,
		transitionSfx: 'WHOOSH_TRANSITION',
		accentSfx: 'UI_POP'
	},
	GALLERY_ATELIER: {
		id: 'GALLERY_ATELIER',
		musicStyle: 'AMBIENT_PAD',
		bpm: 96,
		musicGain: 0.28,
		ambientPreset: null,
		ambientGain: 0.0,
		transitionSfx: 'WHOOSH_TRANSITION',
		accentSfx: 'UI_POP'
	},

	// Exterior worlds & biome aliases
	COASTAL_PIER: {
		id: 'COASTAL_PIER',
		musicStyle: 'AMBIENT_PAD',
		bpm: 94,
		musicGain: 0.30,
		ambientPreset: 'OCEAN_SURF',
		ambientGain: 0.32,
		transitionSfx: 'WHOOSH_TRANSITION',
		accentSfx: 'UI_POP'
	},
	COASTAL_SUNSET_BAY: {
		id: 'COASTAL_SUNSET_BAY',
		musicStyle: 'AMBIENT_PAD',
		bpm: 94,
		musicGain: 0.30,
		ambientPreset: 'OCEAN_SURF',
		ambientGain: 0.32,
		transitionSfx: 'WHOOSH_TRANSITION',
		accentSfx: 'UI_POP'
	},
	CYBERPUNK_RAIN_AVENUE: {
		id: 'CYBERPUNK_RAIN_AVENUE',
		musicStyle: 'CINEMA_PULSE',
		bpm: 124,
		musicGain: 0.34,
		ambientPreset: 'RAIN_BED',
		ambientGain: 0.30,
		transitionSfx: 'WHOOSH_TRANSITION',
		accentSfx: 'UI_POP'
	},
	ALPINE_VALLEY: {
		id: 'ALPINE_VALLEY',
		musicStyle: 'AMBIENT_PAD',
		bpm: 92,
		musicGain: 0.32,
		ambientPreset: null,
		ambientGain: 0.0,
		transitionSfx: 'WHOOSH_TRANSITION',
		accentSfx: 'UI_POP'
	},
	ALPINE_OVERLOOK: {
		id: 'ALPINE_OVERLOOK',
		musicStyle: 'AMBIENT_PAD',
		bpm: 92,
		musicGain: 0.32,
		ambientPreset: null,
		ambientGain: 0.0,
		transitionSfx: 'WHOOSH_TRANSITION',
		accentSfx: 'UI_POP'
	},
	DESERT_CANYON: {
		id: 'DESERT_CANYON',
		musicStyle: 'CINEMA_PULSE',
		bpm: 116,
		musicGain: 0.34,
		ambientPreset: null,
		ambientGain: 0.0,
		transitionSfx: 'WHOOSH_TRANSITION',
		accentSfx: 'UI_POP'
	},
	URBAN_PLAZA_DAWN: {
		id: 'URBAN_PLAZA_DAWN',
		musicStyle: 'EXPLAINER_BEAT',
		bpm: 114,
		musicGain: 0.30,
		ambientPreset: null,
		ambientGain: 0.0,
		transitionSfx: 'WHOOSH_TRANSITION',
		accentSfx: 'UI_POP'
	},

	// Cinema look presets
	PIXAR_WARM: {
		id: 'PIXAR_WARM',
		musicStyle: 'EXPLAINER_BEAT',
		bpm: 116,
		musicGain: 0.28,
		ambientPreset: null,
		ambientGain: 0.0,
		transitionSfx: 'WHOOSH_TRANSITION',
		accentSfx: 'UI_POP'
	},
	BLADE_RUNNER_NOIR: {
		id: 'BLADE_RUNNER_NOIR',
		musicStyle: 'CINEMA_PULSE',
		bpm: 122,
		musicGain: 0.34,
		ambientPreset: 'RAIN_BED',
		ambientGain: 0.28,
		transitionSfx: 'WHOOSH_TRANSITION',
		accentSfx: 'UI_POP'
	},
	SPIDERVERSE_COMIC: {
		id: 'SPIDERVERSE_COMIC',
		musicStyle: 'EXPLAINER_BEAT',
		bpm: 128,
		musicGain: 0.34,
		ambientPreset: null,
		ambientGain: 0.0,
		transitionSfx: 'WHOOSH_TRANSITION',
		accentSfx: 'UI_POP'
	},
	ANIME_GOLDEN_HOUR: {
		id: 'ANIME_GOLDEN_HOUR',
		musicStyle: 'AMBIENT_PAD',
		bpm: 98,
		musicGain: 0.30,
		ambientPreset: null,
		ambientGain: 0.0,
		transitionSfx: 'WHOOSH_TRANSITION',
		accentSfx: 'UI_POP'
	},
	STUDIO_PRODUCT: {
		id: 'STUDIO_PRODUCT',
		musicStyle: 'EXPLAINER_BEAT',
		bpm: 118,
		musicGain: 0.28,
		ambientPreset: null,
		ambientGain: 0.0,
		transitionSfx: 'WHOOSH_TRANSITION',
		accentSfx: 'UI_POP'
	},
	HORROR_DESAT: {
		id: 'HORROR_DESAT',
		musicStyle: 'CINEMA_PULSE',
		bpm: 96,
		musicGain: 0.30,
		ambientPreset: 'RAIN_BED',
		ambientGain: 0.24,
		transitionSfx: 'WHOOSH_TRANSITION',
		accentSfx: 'SUB_IMPACT'
	},

	// Universal fallback mood
	DEFAULT: {
		id: 'DEFAULT',
		musicStyle: 'CINEMA_PULSE',
		bpm: 118,
		musicGain: 0.30,
		ambientPreset: null,
		ambientGain: 0.0,
		transitionSfx: 'WHOOSH_TRANSITION',
		accentSfx: 'UI_POP'
	}

} );

/**
 * Clamps a numeric value to `[min, max]`.
 *
 * @private
 * @param {number} value - Input value.
 * @param {number} min - Lower bound.
 * @param {number} max - Upper bound.
 * @return {number} Clamped value.
 */
function _clamp( value, min, max ) {

	return value < min ? min : ( value > max ? max : value );

}

/**
 * Smooth C1 soft-knee mastering limiter that stays linear below `threshold`
 * and saturates via `Math.tanh` strictly inside `(-ceiling, +ceiling)`.
 *
 * @private
 * @param {number} x - Input sample.
 * @param {number} [threshold=0.86] - Linear knee threshold.
 * @param {number} [ceiling=0.992] - Asymptotic peak ceiling (`< 1.0`).
 * @return {number} Finite soft-limited sample in `[-ceiling, ceiling]`.
 */
function _softLimit( x, threshold = 0.86, ceiling = 0.992 ) {

	if ( ! Number.isFinite( x ) ) return 0;

	const absX = x < 0 ? - x : x;
	if ( absX <= threshold ) return x;

	const headroom = ceiling - threshold;
	const limited = threshold + headroom * Math.tanh( ( absX - threshold ) / headroom );
	return x < 0 ? - limited : limited;

}

/**
 * Deterministic 32-bit FNV-1a string hash.
 *
 * @private
 * @param {string} text - Input string.
 * @return {number} Unsigned 32-bit hash.
 */
function _hashString( text ) {

	let h = 2166136261;

	for ( let i = 0; i < text.length; i ++ ) {

		h ^= text.charCodeAt( i );
		h = Math.imul( h, 16777619 );

	}

	return h >>> 0;

}

/**
 * Deterministic Mulberry32 PRNG producing values in `[0, 1)`.
 *
 * @private
 * @param {number} seed - Unsigned integer seed.
 * @return {Function} Next-sample generator.
 */
function _createMulberry32( seed ) {

	let state = seed >>> 0;

	return function next() {

		state = ( state + 0x6D2B79F5 ) | 0;
		let t = Math.imul( state ^ ( state >>> 15 ), 1 | state );
		t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t;
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

}

/**
 * Resolves a mood profile from `BLUEPRINT_AUDIO_MOODS` using optional explicit mood
 * override, `blueprint.set.preset`, `blueprint.look`, and keyword fallbacks.
 *
 * @private
 * @param {Object} blueprint - Raw or validated MovieBlueprint object.
 * @param {Object} [options={}] - Optional mood override options.
 * @return {Readonly<Object>} Resolved frozen mood descriptor from `BLUEPRINT_AUDIO_MOODS`.
 */
function _resolveBlueprintMood( blueprint, options = {} ) {

	const candidates = [];

	if ( typeof options.mood === 'string' && options.mood.trim().length > 0 ) {

		candidates.push( options.mood.trim().toUpperCase() );

	}

	if ( blueprint.set && typeof blueprint.set.preset === 'string' && blueprint.set.preset.trim().length > 0 ) {

		candidates.push( blueprint.set.preset.trim().toUpperCase() );

	}

	if ( typeof blueprint.look === 'string' && blueprint.look.trim().length > 0 ) {

		candidates.push( blueprint.look.trim().toUpperCase() );

	}

	for ( let i = 0; i < candidates.length; i ++ ) {

		const key = candidates[ i ];

		if ( Object.prototype.hasOwnProperty.call( BLUEPRINT_AUDIO_MOODS, key ) ) {

			return BLUEPRINT_AUDIO_MOODS[ key ];

		}

	}

	// Keyword heuristic fallback for custom set / look names
	const combined = candidates.join( ' ' );

	if ( combined.includes( 'COAST' ) || combined.includes( 'OCEAN' ) || combined.includes( 'BEACH' ) || combined.includes( 'PIER' ) ) {

		return BLUEPRINT_AUDIO_MOODS.COASTAL_PIER;

	}

	if ( combined.includes( 'RAIN' ) || combined.includes( 'CYBER' ) || combined.includes( 'NOIR' ) ) {

		return BLUEPRINT_AUDIO_MOODS.CYBERPUNK_CONTROL_ROOM;

	}

	if ( combined.includes( 'PODCAST' ) ) {

		return BLUEPRINT_AUDIO_MOODS.PODCAST_LOUNGE;

	}

	if ( combined.includes( 'EXPLAINER' ) || combined.includes( 'STUDIO' ) ) {

		return BLUEPRINT_AUDIO_MOODS.EXPLAINER_DESK_STUDIO;

	}

	if ( combined.includes( 'ALPINE' ) || combined.includes( 'MOUNTAIN' ) || combined.includes( 'VALLEY' ) ) {

		return BLUEPRINT_AUDIO_MOODS.ALPINE_VALLEY;

	}

	if ( combined.includes( 'DESERT' ) || combined.includes( 'CANYON' ) || combined.includes( 'MESA' ) ) {

		return BLUEPRINT_AUDIO_MOODS.DESERT_CANYON;

	}

	return BLUEPRINT_AUDIO_MOODS.DEFAULT;

}

/**
 * Extracts a positive numeric duration in seconds from a shot or dialogue beat object.
 *
 * @private
 * @param {Object} item - Shot or dialogue beat descriptor.
 * @param {number} fps - Blueprint frames per second.
 * @return {number} Duration in seconds (`>= 0`).
 */
function _resolveItemDuration( item, fps ) {

	if ( ! item || typeof item !== 'object' ) return 0;

	if ( Number.isInteger( item.durationFrames ) && item.durationFrames > 0 ) {

		return item.durationFrames / fps;

	}

	if ( typeof item.duration === 'number' && Number.isFinite( item.duration ) && item.duration > 0 ) {

		return item.duration;

	}

	if ( typeof item.durationSeconds === 'number' && Number.isFinite( item.durationSeconds ) && item.durationSeconds > 0 ) {

		return item.durationSeconds;

	}

	if (
		typeof item.start === 'number' && Number.isFinite( item.start ) &&
		typeof item.end === 'number' && Number.isFinite( item.end ) &&
		item.end > item.start
	) {

		return item.end - item.start;

	}

	return 0;

}

/**
 * Checks whether a timestamp already has a nearby event of the same SFX preset type.
 *
 * @private
 * @param {Array<Object>} events - Accumulated events list.
 * @param {string} type - SFX preset type.
 * @param {number} time - Candidate event timestamp in seconds.
 * @param {number} [minSpacing=0.12] - Minimum spacing threshold in seconds.
 * @return {boolean} `true` if a matching event already exists within `minSpacing`.
 */
function _hasNearbyEvent( events, type, time, minSpacing = 0.12 ) {

	for ( let i = 0; i < events.length; i ++ ) {

		const ev = events[ i ];
		if ( ev.type === type && Math.abs( ev.time - time ) < minSpacing ) return true;

	}

	return false;

}

/**
 * Pure deterministic analyzer inspecting any raw or validated `MovieBlueprint` JSON
 * object to compute exact film duration, resolved studio mood, timed `SoundFXSynth`
 * foley/SFX events, and stereo-panned normalized dialogue voiceover lines.
 *
 * @param {Object} blueprint - Raw or validated `MovieBlueprint` JSON object.
 * @param {Object} [options={}] - Optional analysis overrides.
 * @param {string} [options.mood] - Optional explicit mood key from {@link BLUEPRINT_AUDIO_MOODS}.
 * @param {boolean} [options.includeSlateClick] - Emit a `SHUTTER_CLICK` slate intro at `t = 0`.
 * @param {boolean} [options.includeCaptionPops=false] - Force `UI_POP` accents on dialogue lines even when `blueprint.captions` is absent.
 * @param {number} [options.cutPreRollSeconds=0.12] - Pre-roll offset in seconds so camera cut whooshes crest directly on the edit frame.
 * @param {number} [options.duration] - Optional explicit duration override in seconds.
 * @return {{ duration: number, mood: Readonly<Object>, events: Array<Object>, voiceoverLines: Array<{ speaker: string, text: string, start: number, duration: number, pan: number }> }} Extracted audio cues.
 */
function extractAudioCuesFromBlueprint( blueprint, options = {} ) {

	if ( ! blueprint || typeof blueprint !== 'object' || Array.isArray( blueprint ) ) {

		throw new Error( 'extractAudioCuesFromBlueprint: Expected a MovieBlueprint object.' );

	}

	const fps = typeof blueprint.fps === 'number' && Number.isFinite( blueprint.fps ) && blueprint.fps > 0
		? blueprint.fps
		: 30;
	const cutPreRoll = typeof options.cutPreRollSeconds === 'number' && Number.isFinite( options.cutPreRollSeconds ) && options.cutPreRollSeconds >= 0
		? options.cutPreRollSeconds
		: 0.12;

	const mood = _resolveBlueprintMood( blueprint, options );

	// 1. Pre-register cast actor stereo pans (strictly alternating -0.25 / +0.25 per actor)
	const speakerPanMap = new Map();
	let nextSpeakerIdx = 0;

	const getSpeakerPan = ( speakerId ) => {

		const key = speakerId || 'narrator';

		if ( ! speakerPanMap.has( key ) ) {

			const pan = ( nextSpeakerIdx & 1 ) === 0 ? - 0.25 : 0.25;
			speakerPanMap.set( key, pan );
			nextSpeakerIdx ++;

		}

		return speakerPanMap.get( key );

	};

	if ( Array.isArray( blueprint.cast ) ) {

		for ( let i = 0; i < blueprint.cast.length; i ++ ) {

			const member = blueprint.cast[ i ];

			if ( member && typeof member.id === 'string' && member.id.trim().length > 0 ) {

				getSpeakerPan( member.id.trim() );

			}

		}

	}

	// 2. Analyze explicit shots timeline
	const shotSegments = [];
	let shotsDuration = 0;

	if ( Array.isArray( blueprint.shots ) && blueprint.shots.length > 0 ) {

		let cursor = 0;

		for ( let i = 0; i < blueprint.shots.length; i ++ ) {

			const shot = blueprint.shots[ i ];
			if ( ! shot || typeof shot !== 'object' ) continue;

			const dur = _resolveItemDuration( shot, fps );
			if ( dur <= 0 ) continue;

			const start = typeof shot.start === 'number' && Number.isFinite( shot.start ) && shot.start >= 0
				? shot.start
				: cursor;
			const end = start + dur;

			shotSegments.push( {
				index: i,
				id: typeof shot.id === 'string' ? shot.id : `shot_${ i + 1 }`,
				start,
				end,
				duration: dur,
				raw: shot
			} );

			cursor = Math.max( cursor, end );

		}

		shotsDuration = cursor;

	}

	// 3. Analyze dialogue beats (sorted chronologically while keeping deterministic ordering)
	const dialogueBeats = [];
	let dialogueDuration = 0;

	if ( Array.isArray( blueprint.dialogue ) && blueprint.dialogue.length > 0 ) {

		let cursor = 0;

		for ( let i = 0; i < blueprint.dialogue.length; i ++ ) {

			const beat = blueprint.dialogue[ i ];
			if ( ! beat || typeof beat !== 'object' ) continue;

			const start = typeof beat.start === 'number' && Number.isFinite( beat.start ) && beat.start >= 0
				? beat.start
				: cursor;
			const dur = _resolveItemDuration( beat, fps );
			const end = start + dur;

			if ( dur > 0 ) {

				cursor = Math.max( cursor, end );

			}

			const rawSpeaker = typeof beat.speaker === 'string' && beat.speaker.trim().length > 0
				? beat.speaker.trim()
				: ( typeof beat.actor === 'string' && beat.actor.trim().length > 0 ? beat.actor.trim() : 'narrator' );

			const text = typeof beat.text === 'string' ? beat.text.trim() : '';
			const emotion = typeof beat.emotion === 'string' ? beat.emotion.trim().toLowerCase() : 'neutral';
			const shotName = typeof beat.shot === 'string' && beat.shot.trim().length > 0
				? beat.shot.trim().toUpperCase()
				: null;
			const emphasisOffset = typeof beat.emphasisOffset === 'number' && Number.isFinite( beat.emphasisOffset ) && beat.emphasisOffset >= 0
				? beat.emphasisOffset
				: null;

			dialogueBeats.push( {
				index: i,
				speaker: rawSpeaker,
				text,
				start,
				end,
				duration: dur,
				emotion,
				shot: shotName,
				emphasisOffset,
				raw: beat
			} );

		}

		dialogueBeats.sort( ( a, b ) => ( a.start - b.start ) || ( a.index - b.index ) );

		for ( let i = 0; i < dialogueBeats.length; i ++ ) {

			if ( dialogueBeats[ i ].end > dialogueDuration ) {

				dialogueDuration = dialogueBeats[ i ].end;

			}

		}

	}

	// 4. Resolve exact film duration
	let duration = 0;

	if ( typeof options.duration === 'number' && Number.isFinite( options.duration ) && options.duration > 0 ) {

		duration = options.duration;

	} else if ( shotsDuration > 0 ) {

		duration = Math.max( shotsDuration, dialogueDuration );

	} else if ( dialogueDuration > 0 ) {

		duration = dialogueDuration;

	} else if ( typeof blueprint.durationSeconds === 'number' && Number.isFinite( blueprint.durationSeconds ) && blueprint.durationSeconds > 0 ) {

		duration = blueprint.durationSeconds;

	} else if ( typeof blueprint.duration === 'number' && Number.isFinite( blueprint.duration ) && blueprint.duration > 0 ) {

		duration = blueprint.duration;

	} else {

		duration = 4.0;

	}

	// 5. Build normalized voiceoverLines with alternating gentle stereo pan
	const voiceoverLines = [];

	for ( let i = 0; i < dialogueBeats.length; i ++ ) {

		const beat = dialogueBeats[ i ];
		if ( beat.text.length === 0 || beat.duration <= 0 ) continue;

		voiceoverLines.push( {
			speaker: beat.speaker,
			text: beat.text,
			start: beat.start,
			duration: beat.duration,
			pan: getSpeakerPan( beat.speaker )
		} );

	}

	// 6. Build timed SoundFXSynth event list
	const events = [];
	const maxEventTime = Math.max( 0, duration - 0.01 );

	const pushEvent = ( ev ) => {

		const clampedTime = _clamp( ev.time, 0, maxEventTime );
		events.push( {
			...ev,
			time: clampedTime,
			_order: events.length
		} );

	};

	// 6a. Optional slate intro SHUTTER_CLICK
	const hasBlueprintSlate = blueprint.slate === true ||
		( blueprint.slate && typeof blueprint.slate === 'object' && blueprint.slate.enabled !== false ) ||
		blueprint.includeSlate === true;
	const includeSlateClick = options.includeSlateClick !== undefined
		? Boolean( options.includeSlateClick )
		: hasBlueprintSlate;

	if ( includeSlateClick ) {

		pushEvent( {
			type: 'SHUTTER_CLICK',
			time: 0,
			duration: SFX_PRESETS.SHUTTER_CLICK.defaultDuration,
			gain: 0.55,
			pan: 0,
			pitch: 1.0,
			reason: 'slate_intro'
		} );

	}

	// 6b. Camera shot cut transition SFX (WHOOSH_TRANSITION / mood.transitionSfx)
	const transitionType = Object.prototype.hasOwnProperty.call( SFX_PRESETS, mood.transitionSfx )
		? mood.transitionSfx
		: 'WHOOSH_TRANSITION';
	const cutTimes = [];

	if ( shotSegments.length > 1 ) {

		for ( let i = 1; i < shotSegments.length; i ++ ) {

			if ( shotSegments[ i ].start > 1e-4 && shotSegments[ i ].start < duration ) {

				cutTimes.push( shotSegments[ i ].start );

			}

		}

	} else if ( shotSegments.length === 0 && dialogueBeats.length > 0 ) {

		// Detect initial hold-to-dialogue cut when beat 0 begins after an establishing hold
		if ( dialogueBeats[ 0 ].start > ( 0.5 / fps ) && dialogueBeats[ 0 ].start < duration ) {

			cutTimes.push( dialogueBeats[ 0 ].start );

		}

		for ( let i = 1; i < dialogueBeats.length; i ++ ) {

			const prev = dialogueBeats[ i - 1 ];
			const curr = dialogueBeats[ i ];
			const isCameraCut = ( curr.shot !== null && curr.shot !== prev.shot ) ||
				( curr.speaker !== prev.speaker ) ||
				( curr.start > prev.end + ( 0.5 / fps ) );

			if ( isCameraCut && curr.start > 1e-4 && curr.start < duration ) {

				cutTimes.push( curr.start );

			}

		}

	}

	for ( let i = 0; i < cutTimes.length; i ++ ) {

		const cutTime = cutTimes[ i ];
		const startTime = Math.max( 0, cutTime - cutPreRoll );

		if ( ! _hasNearbyEvent( events, transitionType, startTime, 0.12 ) ) {

			pushEvent( {
				type: transitionType,
				time: startTime,
				duration: 0.36,
				gain: 0.56,
				pan: ( i & 1 ) === 0 ? - 0.18 : 0.18,
				pitch: 0.96 + ( i % 3 ) * 0.05,
				cutTime,
				reason: 'shot_cut'
			} );

		}

	}

	// 6c. UI_POP cues for titleCard / titleCards
	const titleCards = [];

	if ( blueprint.titleCard !== undefined && blueprint.titleCard !== null && blueprint.titleCard !== false ) {

		titleCards.push( blueprint.titleCard );

	}

	if ( Array.isArray( blueprint.titleCards ) ) {

		for ( let i = 0; i < blueprint.titleCards.length; i ++ ) {

			if ( blueprint.titleCards[ i ] !== null && blueprint.titleCards[ i ] !== false ) {

				titleCards.push( blueprint.titleCards[ i ] );

			}

		}

	}

	for ( let i = 0; i < titleCards.length; i ++ ) {

		const tc = titleCards[ i ];
		let popTime = 0.12;

		if ( tc && typeof tc === 'object' ) {

			if ( typeof tc.start === 'number' && Number.isFinite( tc.start ) && tc.start >= 0 ) {

				popTime = tc.start;

			} else if ( typeof tc.time === 'number' && Number.isFinite( tc.time ) && tc.time >= 0 ) {

				popTime = tc.time;

			} else if ( typeof tc.delay === 'number' && Number.isFinite( tc.delay ) && tc.delay >= 0 ) {

				popTime = tc.delay;

			}

		}

		if ( ! _hasNearbyEvent( events, 'UI_POP', popTime, 0.12 ) ) {

			pushEvent( {
				type: 'UI_POP',
				time: popTime,
				duration: SFX_PRESETS.UI_POP.defaultDuration,
				gain: 0.55,
				pan: 0,
				pitch: 1.08,
				reason: 'title_card'
			} );

		}

	}

	// 6d. UI_POP cues for explicit captions or explainer/podcast emphasis beats
	let emittedCaptionPops = 0;

	if ( Array.isArray( blueprint.captions ) ) {

		for ( let i = 0; i < blueprint.captions.length; i ++ ) {

			const cap = blueprint.captions[ i ];
			if ( ! cap || typeof cap !== 'object' ) continue;

			const capTime = typeof cap.start === 'number' && Number.isFinite( cap.start ) && cap.start >= 0
				? cap.start
				: ( typeof cap.time === 'number' && Number.isFinite( cap.time ) && cap.time >= 0 ? cap.time : null );

			if ( capTime !== null && capTime < duration && ! _hasNearbyEvent( events, 'UI_POP', capTime, 0.15 ) ) {

				pushEvent( {
					type: 'UI_POP',
					time: capTime,
					duration: 0.14,
					gain: 0.44,
					pan: ( i & 1 ) === 0 ? - 0.14 : 0.14,
					pitch: 1.0 + ( i % 3 ) * 0.05,
					reason: 'caption'
				} );
				emittedCaptionPops ++;

			}

		}

	} else if ( blueprint.captions && typeof blueprint.captions === 'object' && Array.isArray( blueprint.captions.cues ) ) {

		for ( let i = 0; i < blueprint.captions.cues.length; i ++ ) {

			const cap = blueprint.captions.cues[ i ];
			if ( ! cap || typeof cap !== 'object' ) continue;

			const capTime = typeof cap.start === 'number' && Number.isFinite( cap.start ) && cap.start >= 0
				? cap.start
				: ( typeof cap.time === 'number' && Number.isFinite( cap.time ) && cap.time >= 0 ? cap.time : null );

			if ( capTime !== null && capTime < duration && ! _hasNearbyEvent( events, 'UI_POP', capTime, 0.15 ) ) {

				pushEvent( {
					type: 'UI_POP',
					time: capTime,
					duration: 0.14,
					gain: 0.44,
					pan: ( i & 1 ) === 0 ? - 0.14 : 0.14,
					pitch: 1.0 + ( i % 3 ) * 0.05,
					reason: 'caption'
				} );
				emittedCaptionPops ++;

			}

		}

	} else if (
		blueprint.captions === true ||
		( blueprint.captions && typeof blueprint.captions === 'object' && blueprint.captions.enabled === true ) ||
		options.includeCaptionPops === true
	) {

		for ( let i = 0; i < voiceoverLines.length; i ++ ) {

			const line = voiceoverLines[ i ];

			if ( line.start < duration && ! _hasNearbyEvent( events, 'UI_POP', line.start, 0.15 ) ) {

				pushEvent( {
					type: 'UI_POP',
					time: line.start,
					duration: 0.14,
					gain: 0.40,
					pan: line.pan * 0.6,
					pitch: 1.0 + ( i % 3 ) * 0.05,
					reason: 'caption'
				} );
				emittedCaptionPops ++;

			}

		}

	}

	// Crisp UI_POP emphasis accents for explainer/podcast studio moods when captions didn't already trigger pops
	const isExplainerMood = mood.id === 'EXPLAINER_DESK_STUDIO' || mood.id === 'PODCAST_LOUNGE';

	if ( isExplainerMood && emittedCaptionPops === 0 ) {

		for ( let i = 0; i < dialogueBeats.length; i ++ ) {

			const beat = dialogueBeats[ i ];

			if ( beat.emphasisOffset !== null ) {

				const popTime = beat.start + Math.min( beat.emphasisOffset, Math.max( 0, beat.duration - 0.1 ) );

				if ( popTime < duration && ! _hasNearbyEvent( events, 'UI_POP', popTime, 0.20 ) ) {

					pushEvent( {
						type: 'UI_POP',
						time: popTime,
						duration: 0.14,
						gain: 0.36,
						pan: getSpeakerPan( beat.speaker ) * 0.6,
						pitch: 1.02 + ( i % 3 ) * 0.05,
						reason: 'explainer_accent'
					} );

				}

			}

		}

	}

	// 6e. Dramatic emotion beat impacts (SUB_IMPACT on surprised / angry / intense beats)
	for ( let i = 0; i < dialogueBeats.length; i ++ ) {

		const beat = dialogueBeats[ i ];
		const isDramatic = _DRAMATIC_EMOTIONS.has( beat.emotion ) || ( beat.raw && beat.raw.impact === true );

		if ( isDramatic ) {

			const impactTime = beat.emphasisOffset !== null
				? beat.start + Math.min( beat.emphasisOffset, Math.max( 0, beat.duration * 0.75 ) )
				: beat.start;

			if ( impactTime < duration && ! _hasNearbyEvent( events, 'SUB_IMPACT', impactTime, 0.35 ) ) {

				const remaining = Math.max( 0.45, duration - impactTime );
				pushEvent( {
					type: 'SUB_IMPACT',
					time: impactTime,
					duration: Math.min( 1.25, remaining ),
					gain: 0.72,
					pan: 0,
					pitch: beat.emotion === 'angry' || beat.emotion === 'furious' ? 0.92 : 1.04,
					reason: 'emotion_impact'
				} );

			}

		}

	}

	// 6f. Optional declarative footstep spans if provided on blueprint
	if ( Array.isArray( blueprint.footsteps ) ) {

		for ( let i = 0; i < blueprint.footsteps.length; i ++ ) {

			const span = blueprint.footsteps[ i ];
			if ( ! span || typeof span !== 'object' ) continue;

			const start = typeof span.start === 'number' && Number.isFinite( span.start ) && span.start >= 0 ? span.start : 0;
			const end = typeof span.end === 'number' && Number.isFinite( span.end ) && span.end > start
				? Math.min( duration, span.end )
				: duration;
			const cadence = typeof span.cadenceHz === 'number' && Number.isFinite( span.cadenceHz ) && span.cadenceHz > 0
				? span.cadenceHz
				: 1.85;

			const steps = generateFootstepEvents( start, end, cadence, {
				gain: typeof span.gain === 'number' ? span.gain : 0.48,
				panOffset: typeof span.pan === 'number' ? span.pan : 0,
				seed: ( i + 1 ) * 37
			} );

			for ( let s = 0; s < steps.length; s ++ ) {

				pushEvent( { ...steps[ s ], reason: 'footstep' } );

			}

		}

	}

	// Sort chronologically with stable tie-breaking and strip internal `_order` key
	events.sort( ( a, b ) => ( a.time - b.time ) || ( a._order - b._order ) );

	for ( let i = 0; i < events.length; i ++ ) {

		delete events[ i ]._order;

	}

	return {
		duration,
		mood,
		events,
		voiceoverLines
	};

}

/**
 * Lightweight self-contained English grapheme-to-viseme mapper (zero `'three'` dependency)
 * compatible with the 15-viseme Oculus / Preston Blair formant table.
 *
 * @private
 * @param {string} word - Single word token.
 * @return {Array<string>} Sequence of canonical viseme codes.
 */
function _wordToVisemes( word ) {

	if ( typeof word !== 'string' ) return [];

	const clean = word.toLowerCase().replace( /[^a-z]/g, '' );
	const len = clean.length;
	if ( len === 0 ) return [];

	const out = [];
	const push = ( code ) => {

		if ( out.length === 0 || out[ out.length - 1 ] !== code ) {

			out.push( code );

		}

	};

	let hasEarlierVowel = false;

	for ( let k = 0; k < len - 1; k ++ ) {

		if ( _VOWELS.includes( clean[ k ] ) ) {

			hasEarlierVowel = true;
			break;

		}

	}

	const silentTrailingE = len >= 3 && clean[ len - 1 ] === 'e' && clean[ len - 2 ] !== 'e' && hasEarlierVowel;
	let i = 0;

	while ( i < len ) {

		if ( silentTrailingE && i === len - 1 ) {

			i ++;
			continue;

		}

		const c0 = clean[ i ];
		const c1 = i + 1 < len ? clean[ i + 1 ] : '';
		const pair = c0 + c1;

		if ( pair === 'th' ) {

			push( 'TH' );
			i += 2;

		} else if ( pair === 'sh' || pair === 'ch' ) {

			push( 'CH' );
			i += 2;

		} else if ( pair === 'ph' ) {

			push( 'FF' );
			i += 2;

		} else if ( pair === 'oo' || pair === 'ou' || pair === 'ow' ) {

			push( 'ou' );
			i += 2;

		} else if ( pair === 'ee' || pair === 'ea' || pair === 'ie' ) {

			push( 'ih' );
			i += 2;

		} else if ( pair === 'oa' || pair === 'aw' || pair === 'au' ) {

			push( 'oh' );
			i += 2;

		} else if ( pair === 'ai' || pair === 'ay' || pair === 'ei' ) {

			push( 'E' );
			i += 2;

		} else if ( c0 === 'a' ) {

			push( 'aa' );
			i ++;

		} else if ( c0 === 'e' ) {

			push( 'E' );
			i ++;

		} else if ( c0 === 'i' || c0 === 'y' ) {

			push( 'ih' );
			i ++;

		} else if ( c0 === 'o' ) {

			push( 'oh' );
			i ++;

		} else if ( c0 === 'u' || c0 === 'w' ) {

			push( 'ou' );
			i ++;

		} else if ( c0 === 'p' || c0 === 'b' || c0 === 'm' ) {

			push( 'PP' );
			i ++;

		} else if ( c0 === 'f' || c0 === 'v' ) {

			push( 'FF' );
			i ++;

		} else if ( c0 === 's' || c0 === 'z' ) {

			push( 'SS' );
			i ++;

		} else if ( c0 === 'j' ) {

			push( 'CH' );
			i ++;

		} else if ( c0 === 't' || c0 === 'd' || c0 === 'l' ) {

			push( 'DD' );
			i ++;

		} else if ( c0 === 'k' || c0 === 'g' || c0 === 'c' || c0 === 'q' || c0 === 'x' ) {

			push( 'kk' );
			i ++;

		} else if ( c0 === 'n' ) {

			push( 'nn' );
			i ++;

		} else if ( c0 === 'r' ) {

			push( 'RR' );
			i ++;

		} else {

			i ++;

		}

	}

	if ( out.length === 0 ) out.push( 'aa' );
	return out;

}

/**
 * Computes normalized 2-pole bandpass resonator coefficients for center frequency `freq`
 * and bandwidth `bw` at `sampleRate`, writing `[ gain, c1, c2 ]` into `out`.
 *
 * @private
 * @param {number} freq - Center resonance frequency in Hz.
 * @param {number} bw - 3 dB bandwidth in Hz.
 * @param {number} sampleRate - Sample rate in Hz.
 * @param {Float64Array} out - Output buffer of length >= 3.
 */
function _computeResonator( freq, bw, sampleRate, out ) {

	const nyquist = sampleRate * 0.48;
	const f = _clamp( freq, 40, nyquist );
	const safeBw = Math.max( 20, bw );
	const r = Math.exp( - Math.PI * safeBw / sampleRate );
	const w0 = _TWO_PI * f / sampleRate;
	const c1 = 2 * r * Math.cos( w0 );
	const c2 = - r * r;
	const peakScale = ( 1 - r ) * Math.sqrt( Math.max( 1e-4, 1 - 2 * r * Math.cos( 2 * w0 ) + r * r ) );

	out[ 0 ] = peakScale;
	out[ 1 ] = c1;
	out[ 2 ] = c2;

}

/**
 * Synthesizes deterministic mono placeholder formant speech for a dialogue line at
 * native 22050 Hz (matching {@link synthesizeFormantSpeech} vocal-tract resonators
 * with zero `'three'` dependency).
 *
 * @private
 * @param {string} text - Spoken dialogue text.
 * @param {number} duration - Exact target duration in seconds.
 * @param {number} pitchHz - Speaker fundamental frequency F0 in Hz.
 * @param {number} seed - Deterministic integer seed.
 * @return {Float32Array} Normalized mono PCM samples at `_FORMANT_NATIVE_RATE`.
 */
function _synthesizeFormantLine( text, duration, pitchHz, seed ) {

	const sampleRate = _FORMANT_NATIVE_RATE;
	const numSamples = Math.max( 0, Math.round( duration * sampleRate ) );
	const samples = new Float32Array( numSamples );

	if ( numSamples === 0 ) return samples;

	const script = typeof text === 'string' ? text.trim() : '';
	const rawTokens = script.length > 0 ? script.split( /\s+/ ) : [];
	const wordEntries = [];

	for ( let i = 0; i < rawTokens.length; i ++ ) {

		const tok = rawTokens[ i ];
		const visemes = _wordToVisemes( tok );

		if ( visemes.length > 0 ) {

			wordEntries.push( { visemes, trailingPunct: /[.,!?;:]$/.test( tok ) } );

		}

	}

	if ( wordEntries.length === 0 ) return samples;

	const timeline = [ { viseme: 'sil', weight: 0.45 } ];

	for ( let w = 0; w < wordEntries.length; w ++ ) {

		const entry = wordEntries[ w ];

		for ( let v = 0; v < entry.visemes.length; v ++ ) {

			const code = entry.visemes[ v ];
			const profile = _FORMANT_PROFILES[ code ] || _FORMANT_PROFILES.aa;
			timeline.push( { viseme: code, weight: profile[ 13 ] } );

		}

		if ( w < wordEntries.length - 1 ) {

			timeline.push( { viseme: 'sil', weight: entry.trailingPunct ? 1.55 : 0.65 } );

		}

	}

	timeline.push( { viseme: 'sil', weight: 0.55 } );

	let totalWeight = 0;

	for ( let i = 0; i < timeline.length; i ++ ) {

		totalWeight += timeline[ i ].weight;

	}

	const segments = new Array( timeline.length );
	let cursorSample = 0;
	let accumWeight = 0;

	for ( let i = 0; i < timeline.length; i ++ ) {

		accumWeight += timeline[ i ].weight;
		const endSample = i === timeline.length - 1
			? numSamples
			: Math.min( numSamples, Math.round( ( accumWeight / totalWeight ) * numSamples ) );

		segments[ i ] = {
			viseme: timeline[ i ].viseme,
			start: cursorSample,
			end: Math.max( cursorSample, endSample )
		};
		cursorSample = segments[ i ].end;

	}

	let f1y1 = 0, f1y2 = 0;
	let f2y1 = 0, f2y2 = 0;
	let f3y1 = 0, f3y2 = 0;
	let ny1 = 0, ny2 = 0;

	const cF1 = new Float64Array( 3 );
	const cF2 = new Float64Array( 3 );
	const cF3 = new Float64Array( 3 );
	const cNoise = new Float64Array( 3 );

	const rng = _createMulberry32( ( _hashString( script ) ^ Math.trunc( seed ) ^ 0x9E3779B9 ) >>> 0 );
	const invSR = 1 / sampleRate;
	const invDur = duration > 0 ? 1 / duration : 1;
	const pulseWidth = 0.085;
	const pulseMean = pulseWidth * 0.5;
	let glottalPhase = 0;
	let maxAbs = 0;

	for ( let segIdx = 0; segIdx < segments.length; segIdx ++ ) {

		const seg = segments[ segIdx ];
		const segLen = seg.end - seg.start;
		if ( segLen <= 0 ) continue;

		const profile = _FORMANT_PROFILES[ seg.viseme ] || _FORMANT_PROFILES.sil;
		const a1 = profile[ 2 ];
		const a2 = profile[ 5 ];
		const a3 = profile[ 8 ];
		const voiceGain = profile[ 9 ];
		const noiseGain = profile[ 10 ];

		_computeResonator( profile[ 0 ], profile[ 1 ], sampleRate, cF1 );
		_computeResonator( profile[ 3 ], profile[ 4 ], sampleRate, cF2 );
		_computeResonator( profile[ 6 ], profile[ 7 ], sampleRate, cF3 );
		_computeResonator( profile[ 11 ], profile[ 12 ], sampleRate, cNoise );

		const fadeSamples = Math.min( Math.floor( segLen * 0.25 ), Math.round( 0.008 * sampleRate ) );

		for ( let n = seg.start; n < seg.end; n ++ ) {

			const localIdx = n - seg.start;
			const t = n * invSR;

			let env = 1;

			if ( fadeSamples > 0 ) {

				if ( localIdx < fadeSamples ) {

					env = 0.5 * ( 1 - Math.cos( Math.PI * localIdx / fadeSamples ) );

				} else if ( localIdx >= segLen - fadeSamples ) {

					const rem = segLen - 1 - localIdx;
					env = 0.5 * ( 1 - Math.cos( Math.PI * rem / fadeSamples ) );

				}

			}

			const f0 = pitchHz * ( 1 + 0.07 * Math.sin( _TWO_PI * 0.55 * t ) - 0.06 * ( t * invDur ) );
			glottalPhase += f0 * invSR;
			if ( glottalPhase >= 1 ) glottalPhase -= Math.floor( glottalPhase );

			const pulse = glottalPhase < pulseWidth
				? 0.5 * ( 1 - Math.cos( ( _TWO_PI * glottalPhase ) / pulseWidth ) ) - pulseMean
				: - pulseMean;

			const excVoice = pulse * voiceGain * env;
			const excNoise = ( rng() * 2 - 1 ) * noiseGain * env;

			const y1 = cF1[ 0 ] * excVoice + cF1[ 1 ] * f1y1 + cF1[ 2 ] * f1y2;
			f1y2 = f1y1;
			f1y1 = y1;

			const y2 = cF2[ 0 ] * excVoice + cF2[ 1 ] * f2y1 + cF2[ 2 ] * f2y2;
			f2y2 = f2y1;
			f2y1 = y2;

			const y3 = cF3[ 0 ] * excVoice + cF3[ 1 ] * f3y1 + cF3[ 2 ] * f3y2;
			f3y2 = f3y1;
			f3y1 = y3;

			const yn = cNoise[ 0 ] * excNoise + cNoise[ 1 ] * ny1 + cNoise[ 2 ] * ny2;
			ny2 = ny1;
			ny1 = yn;

			const sample = y1 * a1 + y2 * a2 + y3 * a3 + yn;
			samples[ n ] = sample;

			const absVal = sample < 0 ? - sample : sample;
			if ( absVal > maxAbs ) maxAbs = absVal;

		}

	}

	if ( maxAbs > 1e-6 ) {

		const normScale = 0.82 / maxAbs;

		for ( let i = 0; i < numSamples; i ++ ) {

			samples[ i ] = _clamp( samples[ i ] * normScale, - 1, 1 );

		}

	}

	return samples;

}

/**
 * Smoothly resamples a mono PCM `Float32Array` from `srcRate` to `dstRate` using
 * Catmull-Rom cubic interpolation with clamped boundary handling.
 *
 * @private
 * @param {Float32Array} input - Source mono samples.
 * @param {number} srcRate - Source sample rate in Hz.
 * @param {number} dstRate - Destination sample rate in Hz.
 * @return {Float32Array} Smoothly resampled mono samples.
 */
function _resampleSmooth( input, srcRate, dstRate ) {

	const srcLen = input.length;
	if ( srcLen === 0 || srcRate === dstRate ) return input;

	const dstLen = Math.max( 1, Math.round( ( srcLen * dstRate ) / srcRate ) );
	const out = new Float32Array( dstLen );
	const ratio = srcRate / dstRate;
	const lastIdx = srcLen - 1;

	for ( let i = 0; i < dstLen; i ++ ) {

		const pos = i * ratio;
		const i1 = Math.min( lastIdx, Math.floor( pos ) );
		const frac = pos - i1;

		if ( frac <= 1e-7 || i1 >= lastIdx ) {

			out[ i ] = input[ i1 ];
			continue;

		}

		const i0 = i1 > 0 ? i1 - 1 : 0;
		const i2 = i1 + 1 <= lastIdx ? i1 + 1 : lastIdx;
		const i3 = i1 + 2 <= lastIdx ? i1 + 2 : lastIdx;

		const y0 = input[ i0 ];
		const y1 = input[ i1 ];
		const y2 = input[ i2 ];
		const y3 = input[ i3 ];

		const a0 = - 0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3;
		const a1 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
		const a2 = - 0.5 * y0 + 0.5 * y2;
		const a3 = y1;

		out[ i ] = ( ( a0 * frac + a1 ) * frac + a2 ) * frac + a3;

	}

	return out;

}

/**
 * Scores a `MovieBlueprint` JSON object into a fully layered, broadcast-safe stereo
 * 16-bit RIFF/WAVE soundtrack combining procedural music, ambient environmental beds,
 * timed foley/SFX events, and optional stereo-panned placeholder formant voiceover.
 *
 * @param {Object} blueprint - Raw or validated `MovieBlueprint` JSON object.
 * @param {Object} [options={}] - Scoring and mastering options.
 * @param {number} [options.sampleRate=44100] - Audio sample rate in Hz.
 * @param {string|null} [options.musicStyle] - Override music preset (`'CINEMA_PULSE'`, `'EXPLAINER_BEAT'`, `'AMBIENT_PAD'`, or `null` to mute music).
 * @param {number} [options.bpm] - Override music tempo in BPM.
 * @param {number} [options.musicGain] - Override background music mix gain (`>= 0`).
 * @param {string|null} [options.ambientPreset] - Override ambient bed preset (`'RAIN_BED'`, `'OCEAN_SURF'`, or `null` to disable ambience).
 * @param {number} [options.ambientGain] - Override ambient bed mix gain (`>= 0`).
 * @param {number} [options.sfxGain=0.75] - Master gain applied to timed SFX events (`>= 0`).
 * @param {boolean} [options.includeVoiceoverSynth=false] - Mix stereo-panned formant speech for every dialogue line.
 * @param {number} [options.voiceoverGain=0.55] - Voiceover mix gain when `includeVoiceoverSynth` is enabled (`>= 0`).
 * @param {boolean} [options.includeSlateClick] - Emit optional `SHUTTER_CLICK` slate intro at `t = 0`.
 * @param {boolean} [options.includeCaptionPops] - Force `UI_POP` accents at dialogue caption boundaries.
 * @param {string} [options.mood] - Optional explicit mood key override from {@link BLUEPRINT_AUDIO_MOODS}.
 * @param {number} [options.seed=42] - Deterministic master PRNG seed.
 * @param {string|null} [options.outputPath=null] - Optional destination WAV file path written to disk.
 * @return {{ wav: Uint8Array, left: Float32Array, right: Float32Array, sampleRate: number, duration: number, mood: Readonly<Object>, eventCount: number, voiceoverLineCount: number, peak: number, outputPath: ?string }} Scored stereo soundtrack bundle.
 */
function scoreMovieBlueprint( blueprint, options = {} ) {

	const cues = extractAudioCuesFromBlueprint( blueprint, {
		mood: options.mood,
		includeSlateClick: options.includeSlateClick,
		includeCaptionPops: options.includeCaptionPops,
		cutPreRollSeconds: options.cutPreRollSeconds,
		duration: options.duration
	} );

	const sampleRate = options.sampleRate !== undefined ? Math.round( options.sampleRate ) : _DEFAULT_SAMPLE_RATE;
	const musicStyle = options.musicStyle !== undefined
		? ( options.musicStyle === null ? null : String( options.musicStyle ).trim().toUpperCase() )
		: cues.mood.musicStyle;
	const bpm = options.bpm !== undefined ? options.bpm : cues.mood.bpm;
	const musicGain = options.musicGain !== undefined ? options.musicGain : cues.mood.musicGain;
	const ambientPreset = options.ambientPreset !== undefined
		? ( options.ambientPreset === null ? null : String( options.ambientPreset ).trim().toUpperCase() )
		: cues.mood.ambientPreset;
	const ambientGain = options.ambientGain !== undefined ? options.ambientGain : cues.mood.ambientGain;
	const sfxGain = options.sfxGain !== undefined ? options.sfxGain : 0.75;
	const includeVoiceoverSynth = options.includeVoiceoverSynth !== undefined ? Boolean( options.includeVoiceoverSynth ) : false;
	const voiceoverGain = options.voiceoverGain !== undefined ? options.voiceoverGain : 0.55;
	const seed = options.seed !== undefined
		? options.seed
		: ( blueprint.set && typeof blueprint.set.seed === 'number' && Number.isFinite( blueprint.set.seed ) ? blueprint.set.seed : 42 );
	const outputPath = options.outputPath !== undefined && options.outputPath !== null ? options.outputPath : null;

	if ( ! Number.isFinite( sampleRate ) || sampleRate <= 0 ) {

		throw new Error( `scoreMovieBlueprint: Invalid sampleRate (${ sampleRate }); expected a positive finite number.` );

	}

	if ( ! Number.isFinite( voiceoverGain ) || voiceoverGain < 0 ) {

		throw new Error( `scoreMovieBlueprint: Invalid voiceoverGain (${ voiceoverGain }); expected a non-negative finite number.` );

	}

	if ( outputPath !== null && ( typeof outputPath !== 'string' || outputPath.length === 0 ) ) {

		throw new Error( 'scoreMovieBlueprint: options.outputPath must be a non-empty string or null.' );

	}

	// Render music + ambient bed + timed SFX events via SoundFXSynth
	const soundscape = renderSoundscapeFromEvents( cues.events, {
		duration: cues.duration,
		sampleRate,
		musicStyle,
		musicGain,
		bpm,
		ambientPreset,
		ambientGain,
		sfxGain,
		seed,
		softLimit: true,
		bitDepth: 16,
		outputPath: null
	} );

	const left = soundscape.left;
	const right = soundscape.right;
	const numSamples = left.length;
	let peak = soundscape.peak;
	let wav = soundscape.wav;
	let voiceoverLineCount = 0;

	if ( includeVoiceoverSynth && cues.voiceoverLines.length > 0 && numSamples > 0 ) {

		const speakerPitchMap = new Map();
		let nextPitchIdx = 0;

		const getSpeakerPitch = ( speaker ) => {

			if ( ! speakerPitchMap.has( speaker ) ) {

				const basePitch = _SPEAKER_PITCH_PALETTE[ nextPitchIdx % _SPEAKER_PITCH_PALETTE.length ];
				speakerPitchMap.set( speaker, basePitch );
				nextPitchIdx ++;

			}

			return speakerPitchMap.get( speaker );

		};

		// Gentle background bed ducking during active speech lines so dialogue stays crisp
		const duckMask = new Float32Array( numSamples );
		duckMask.fill( 1.0 );
		const rampSamples = Math.max( 1, Math.round( 0.03 * sampleRate ) );

		for ( let i = 0; i < cues.voiceoverLines.length; i ++ ) {

			const line = cues.voiceoverLines[ i ];
			const startSample = Math.max( 0, Math.round( line.start * sampleRate ) );
			const endSample = Math.min( numSamples, Math.round( ( line.start + line.duration ) * sampleRate ) );
			if ( startSample >= endSample ) continue;

			const span = endSample - startSample;
			const fade = Math.min( rampSamples, Math.floor( span * 0.25 ) );

			for ( let s = startSample; s < endSample; s ++ ) {

				const local = s - startSample;
				let weight = 1.0;

				if ( fade > 0 ) {

					if ( local < fade ) {

						weight = 0.5 * ( 1 - Math.cos( Math.PI * local / fade ) );

					} else if ( local >= span - fade ) {

						weight = 0.5 * ( 1 - Math.cos( Math.PI * ( span - 1 - local ) / fade ) );

					}

				}

				const targetGain = 1.0 - 0.22 * weight;
				if ( targetGain < duckMask[ s ] ) duckMask[ s ] = targetGain;

			}

		}

		for ( let i = 0; i < numSamples; i ++ ) {

			left[ i ] *= duckMask[ i ];
			right[ i ] *= duckMask[ i ];

		}

		// Synthesize, smoothly resample, equal-power pan, and mix each voiceover line
		for ( let i = 0; i < cues.voiceoverLines.length; i ++ ) {

			const line = cues.voiceoverLines[ i ];
			const startSample = Math.round( line.start * sampleRate );
			if ( startSample >= numSamples ) continue;

			const pitchHz = getSpeakerPitch( line.speaker );
			const lineSeed = ( Math.trunc( seed ) + Math.imul( i + 1, 2654435761 ) ) >>> 0;
			const nativeSpeech = _synthesizeFormantLine( line.text, line.duration, pitchHz, lineSeed );
			const resampled = _resampleSmooth( nativeSpeech, _FORMANT_NATIVE_RATE, sampleRate );

			const clampedPan = _clamp( line.pan, - 1, 1 );
			const panTheta = ( clampedPan + 1 ) * 0.25 * Math.PI;
			const panGainL = clampedPan >= 1 ? 0 : Math.cos( panTheta );
			const panGainR = clampedPan <= - 1 ? 0 : Math.sin( panTheta );
			const gainL = panGainL * voiceoverGain;
			const gainR = panGainR * voiceoverGain;

			const copyLen = Math.min( resampled.length, numSamples - startSample );

			for ( let j = 0; j < copyLen; j ++ ) {

				const s = resampled[ j ];
				left[ startSample + j ] += s * gainL;
				right[ startSample + j ] += s * gainR;

			}

			voiceoverLineCount ++;

		}

		// Final mastering stereo soft-clip ceiling & peak measurement
		peak = 0;

		for ( let i = 0; i < numSamples; i ++ ) {

			const l = _softLimit( left[ i ] );
			const r = _softLimit( right[ i ] );
			left[ i ] = l;
			right[ i ] = r;

			const absL = l < 0 ? - l : l;
			const absR = r < 0 ? - r : r;
			if ( absL > peak ) peak = absL;
			if ( absR > peak ) peak = absR;

		}

		wav = encodeWavBuffer( [ left, right ], sampleRate, 16 );

	}

	if ( outputPath !== null ) {

		mkdirSync( path.dirname( path.resolve( outputPath ) ), { recursive: true } );
		writeFileSync( outputPath, wav );

	}

	return {
		wav,
		left,
		right,
		sampleRate,
		duration: soundscape.duration,
		mood: cues.mood,
		eventCount: soundscape.eventCount,
		voiceoverLineCount,
		peak,
		outputPath
	};

}

export {
	BLUEPRINT_AUDIO_MOODS,
	extractAudioCuesFromBlueprint,
	scoreMovieBlueprint
};
