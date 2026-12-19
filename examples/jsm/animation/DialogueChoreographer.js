import {
	Euler,
	MathUtils,
	Matrix4,
	Quaternion,
	Vector3
} from 'three';

import { PoseLibrary, STANDARD_POSES } from './PoseLibrary.js';
import { FacialRig, FACIAL_EMOTIONS } from './FacialRig.js';
import { AutoBlink, IdleBreathing, LipSyncTrack, wordToVisemes } from './LipSync.js';

const _MAX_GAZE_YAW = /*@__PURE__*/ MathUtils.degToRad( 40 );
const _MAX_GAZE_PITCH = /*@__PURE__*/ MathUtils.degToRad( 25 );

// Module-scoped scratch objects (zero per-frame heap allocations)
const _vLocalTarget = /*@__PURE__*/ new Vector3();
const _vOriginLocal = /*@__PURE__*/ new Vector3();
const _qPoseNeck = /*@__PURE__*/ new Quaternion();
const _qPoseHead = /*@__PURE__*/ new Quaternion();
const _qDelta = /*@__PURE__*/ new Quaternion();
const _eNeck = /*@__PURE__*/ new Euler( 0, 0, 0, 'YXZ' );
const _eHead = /*@__PURE__*/ new Euler( 0, 0, 0, 'YXZ' );
const _eDelta = /*@__PURE__*/ new Euler( 0, 0, 0, 'YXZ' );
const _mParentInv = /*@__PURE__*/ new Matrix4();
const _gazePrevOut = { yaw: 0, pitch: 0 };
const _gazeCurrOut = { yaw: 0, pitch: 0 };

const _EMOTION_ALIASES = Object.freeze( {
	focused: 'thinking',
	serious: 'angry',
	excited: 'happy',
	calm: 'neutral',
	worried: 'sad'
} );

const _CORE_BONE_KEYS = Object.freeze( [
	'hips', 'spine', 'chest', 'neck', 'head', 'jaw',
	'shoulderL', 'upperArmL', 'forearmL', 'handL',
	'shoulderR', 'upperArmR', 'forearmR', 'handR',
	'thighL', 'shinL', 'footL',
	'thighR', 'shinR', 'footR'
] );

function _quatFromYXZ( x, y, z ) {

	const c1 = Math.cos( x * 0.5 );
	const c2 = Math.cos( y * 0.5 );
	const c3 = Math.cos( z * 0.5 );
	const s1 = Math.sin( x * 0.5 );
	const s2 = Math.sin( y * 0.5 );
	const s3 = Math.sin( z * 0.5 );

	const qx = s1 * c2 * c3 + c1 * s2 * s3;
	const qy = c1 * s2 * c3 - s1 * c2 * s3;
	const qz = c1 * c2 * s3 - s1 * s2 * c3;
	const qw = c1 * c2 * c3 + s1 * s2 * s3;

	const len = Math.hypot( qx, qy, qz, qw ) || 1;
	return { x: qx / len, y: qy / len, z: qz / len, w: qw / len };

}

function _buildDialoguePose( name, eulerMap, hipsOffset, expression, description ) {

	const bones = {};

	for ( let i = 0; i < _CORE_BONE_KEYS.length; i ++ ) {

		const key = _CORE_BONE_KEYS[ i ];
		const e = eulerMap[ key ];
		bones[ key ] = e ? _quatFromYXZ( e[ 0 ], e[ 1 ], e[ 2 ] ) : { x: 0, y: 0, z: 0, w: 1 };

	}

	return {
		name,
		bones,
		hipsOffset: {
			x: hipsOffset ? hipsOffset.x : 0,
			y: hipsOffset ? hipsOffset.y : 0,
			z: hipsOffset ? hipsOffset.z : 0
		},
		hipsOffsetSpace: 'delta',
		referenceHeight: 1.72,
		expression: expression ? { name: expression.name, weight: expression.weight ?? 1 } : null,
		metadata: {
			builtIn: true,
			description: description || ''
		}
	};

}

const _WAVE_HELLO_POSE = _buildDialoguePose(
	'WAVE_HELLO',
	{
		hips: [ 0, - 0.06, 0.03 ],
		spine: [ - 0.02, - 0.04, - 0.02 ],
		chest: [ - 0.03, - 0.06, - 0.02 ],
		neck: [ - 0.02, 0.04, - 0.03 ],
		head: [ - 0.03, 0.06, - 0.07 ],
		shoulderR: [ 0, 0, - 0.22 ],
		upperArmR: [ - 0.35, - 0.15, - 2.18 ],
		forearmR: [ - 0.58, - 0.18, 0.28 ],
		handR: [ 0.12, 0, - 0.16 ],
		shoulderL: [ 0, 0, 0.04 ],
		upperArmL: [ - 0.10, 0.08, 0.16 ],
		forearmL: [ - 0.36, 0, 0 ],
		thighL: [ - 0.05, 0.08, 0.05 ],
		shinL: [ 0.10, 0, 0 ],
		thighR: [ 0.04, - 0.06, - 0.04 ],
		shinR: [ 0.08, 0, 0 ]
	},
	{ x: - 0.01, y: - 0.01, z: 0 },
	{ name: 'happy', weight: 0.85 },
	'Friendly greeting wave with raised right arm.'
);

const _PRESENTING_LEFT_POSE = /*@__PURE__*/ ( () => {

	const mirrored = PoseLibrary.mirrorPose( STANDARD_POSES.PRESENTING_RIGHT );

	if ( mirrored ) {

		mirrored.name = 'PRESENTING_LEFT';
		mirrored.metadata = { builtIn: true, description: 'Open welcoming presenter gesture to character left.' };

	}

	return mirrored;

} )();

function _hashSeed( seed ) {

	if ( typeof seed === 'number' && Number.isFinite( seed ) ) {

		return seed >>> 0;

	}

	const str = String( seed !== undefined ? seed : 42 );
	let h = 2166136261;

	for ( let i = 0; i < str.length; i ++ ) {

		h ^= str.charCodeAt( i );
		h = Math.imul( h, 16777619 );

	}

	return h >>> 0;

}

function _hashActorSeed( baseSeed, actorId, index ) {

	let h = _hashSeed( baseSeed ) ^ Math.imul( ( index + 1 ) | 0, 0x9E3779B9 );
	const str = String( actorId );

	for ( let i = 0; i < str.length; i ++ ) {

		h ^= str.charCodeAt( i );
		h = Math.imul( h, 16777619 );

	}

	h = Math.imul( h ^ ( h >>> 15 ), 0x85EBCA6B );
	h = Math.imul( h ^ ( h >>> 13 ), 0xC2B2AE35 );

	return ( h ^ ( h >>> 16 ) ) >>> 0;

}

function _seedToUnit( hashInt ) {

	return ( hashInt >>> 0 ) / 4294967296;

}

function _cubicSmoothstep( u ) {

	const t = MathUtils.clamp( u, 0, 1 );
	return t * t * ( 3 - 2 * t );

}

function _resolveEmotionName( name ) {

	if ( typeof name !== 'string' || name.length === 0 ) return 'neutral';

	if ( Object.prototype.hasOwnProperty.call( FACIAL_EMOTIONS, name ) ) {

		return name;

	}

	const lower = name.toLowerCase();

	if ( Object.prototype.hasOwnProperty.call( FACIAL_EMOTIONS, lower ) ) {

		return lower;

	}

	if ( Object.prototype.hasOwnProperty.call( _EMOTION_ALIASES, lower ) ) {

		return _EMOTION_ALIASES[ lower ];

	}

	return 'neutral';

}

function _parseGazeTarget( value ) {

	if ( ! value ) return null;

	if ( value.isVector3 ) {

		return value.clone();

	}

	if ( Array.isArray( value ) && value.length >= 3 ) {

		return new Vector3(
			Number.isFinite( value[ 0 ] ) ? value[ 0 ] : 0,
			Number.isFinite( value[ 1 ] ) ? value[ 1 ] : 0,
			Number.isFinite( value[ 2 ] ) ? value[ 2 ] : 0
		);

	}

	if ( typeof value === 'object' && typeof value.x === 'number' ) {

		return new Vector3(
			Number.isFinite( value.x ) ? value.x : 0,
			Number.isFinite( value.y ) ? value.y : 0,
			Number.isFinite( value.z ) ? value.z : 0
		);

	}

	return null;

}

function _compileBeatLipSync( text, start, duration ) {

	const cleanText = typeof text === 'string' ? text.trim() : '';

	if ( cleanText.length === 0 || duration <= 0 ) {

		return new LipSyncTrack( { words: [] } );

	}

	const tokens = cleanText.split( /\s+/ );
	const items = [];
	let totalWeight = 0;

	for ( let i = 0; i < tokens.length; i ++ ) {

		const token = tokens[ i ];
		const visemes = wordToVisemes( token );
		const speechWeight = Math.max( 1, visemes.length );
		let pauseWeight = 0;

		if ( i < tokens.length - 1 ) {

			if ( /[.!?]["')\]]*$/.test( token ) ) {

				pauseWeight = 1.6;

			} else if ( /[,;:]["')\]]*$/.test( token ) ) {

				pauseWeight = 0.85;

			} else {

				pauseWeight = 0.18;

			}

		}

		items.push( { word: token, visemes, speechWeight, pauseWeight } );
		totalWeight += speechWeight + pauseWeight;

	}

	if ( items.length === 0 || totalWeight <= 0 ) {

		return new LipSyncTrack( { words: [] } );

	}

	const margin = Math.min( 0.03, duration * 0.04 );
	const usableDuration = Math.max( 1e-4, duration - margin * 2 );
	const unitDur = usableDuration / totalWeight;

	const words = [];
	let cursor = start + margin;

	for ( let i = 0; i < items.length; i ++ ) {

		const item = items[ i ];
		const wordDur = item.speechWeight * unitDur;
		const end = Math.min( start + duration - margin, cursor + wordDur );

		words.push( {
			word: item.word,
			visemes: item.visemes,
			start: cursor,
			end
		} );

		cursor = end + item.pauseWeight * unitDur;

	}

	return new LipSyncTrack( {
		words,
		coarticulation: Math.min( 0.045, usableDuration * 0.15 ),
		openness: 1.0,
		jawWeight: 1.0
	} );

}

function _extractBones( character ) {

	if ( character && character.bones && typeof character.bones === 'object' ) {

		return character.bones;

	}

	const map = {};
	const root = character && character.root ? character.root : character;

	if ( root && typeof root.traverse === 'function' ) {

		root.traverse( ( obj ) => {

			if ( obj.isBone && obj.name ) {

				const lower = obj.name.toLowerCase();

				if ( ! map[ obj.name ] ) map[ obj.name ] = obj;

				if ( /neck$/.test( lower ) && ! map.neck ) map.neck = obj;
				else if ( /head$/.test( lower ) && ! map.head ) map.head = obj;
				else if ( /chest$|spine2$/.test( lower ) && ! map.chest ) map.chest = obj;
				else if ( /jaw$/.test( lower ) && ! map.jaw ) map.jaw = obj;
				else if ( /hips$/.test( lower ) && ! map.hips ) map.hips = obj;

			}

		} );

	}

	return map;

}

function _snapshotBindPose( root ) {

	const entries = [];

	if ( root && typeof root.traverse === 'function' ) {

		root.traverse( ( obj ) => {

			if ( obj.isBone ) {

				entries.push( {
					bone: obj,
					position: obj.position.clone(),
					quaternion: obj.quaternion.clone(),
					scale: obj.scale.clone()
				} );

			}

		} );

	}

	return entries;

}

function _restoreBindPose( entries ) {

	for ( let i = 0; i < entries.length; i ++ ) {

		const entry = entries[ i ];
		entry.bone.position.copy( entry.position );
		entry.bone.quaternion.copy( entry.quaternion );
		entry.bone.scale.copy( entry.scale );

	}

}

function _registerDialoguePoses( poseLibrary ) {

	if ( ! poseLibrary.hasPose( 'WAVE_HELLO' ) ) {

		poseLibrary.registerPose( 'WAVE_HELLO', _WAVE_HELLO_POSE );

	}

	if ( _PRESENTING_LEFT_POSE && ! poseLibrary.hasPose( 'PRESENTING_LEFT' ) ) {

		poseLibrary.registerPose( 'PRESENTING_LEFT', _PRESENTING_LEFT_POSE );

	}

}

/**
 * High-level pure-time deterministic **Script-to-Animation Performance Engine** that turns
 * a plain JSON dialogue script into coordinated multi-actor studio character performances.
 *
 * Automatically constructs per-actor `FacialRig`, `PoseLibrary`, distinct seeded `AutoBlink`
 * and `IdleBreathing` evaluators, and compiled per-beat `LipSyncTrack`s. Evaluating at any
 * timestamp `time` is 100% stateless and bit-for-bit deterministic across arbitrary random seeks,
 * driving speaker lip-sync, facial expressions, smooth cubic pose crossfades, anatomically
 * clamped listener gaze turns (±40°), subtle attentive listener nods, and optional emphasis beats.
 *
 * @three_import import { DialogueChoreographer } from 'three/addons/animation/DialogueChoreographer.js';
 */
class DialogueChoreographer {

	/**
	 * Constructs a multi-actor dialogue choreographer.
	 *
	 * @param {Object<string, Object>} actors - Map of `{ [actorId]: characterRig }` or `{ [actorId]: { character, facialRig?, poseLibrary?, basePose? } }`.
	 * @param {Array<Object>} [scriptBeats=[]] - Ordered or timestamped dialogue beats `{ actor, start, duration, text, emotion?, pose?, listenerPose?, listenerEmotion?, targetActor?, gazeTarget?, emphasisOffset? }`.
	 * @param {Object} [options={}] - Choreography configuration options.
	 * @param {number} [options.poseTransitionSeconds=0.35] - Smooth cubic crossfade duration (seconds) for poses, emotions, and gaze turns.
	 * @param {number} [options.headTurnStrength=0.55] - Proportional neck/head turn gain toward the active speaker or gaze target.
	 * @param {number|string} [options.seed=42] - Base deterministic seed used to derive distinct per-actor blink, breathing, saccade, and nod cadences.
	 * @param {boolean} [options.blinkEnabled=true] - Whether automatic seeded eyelid blinking is enabled.
	 * @param {boolean} [options.breathingEnabled=true] - Whether procedural chest/shoulder/head idle breathing is enabled.
	 */
	constructor( actors = {}, scriptBeats = [], options = {} ) {

		/**
		 * Smooth cubic crossfade duration in seconds for poses, emotions, and gaze.
		 *
		 * @type {number}
		 * @default 0.35
		 */
		this.poseTransitionSeconds = ( typeof options.poseTransitionSeconds === 'number' && Number.isFinite( options.poseTransitionSeconds ) )
			? Math.max( 0, options.poseTransitionSeconds )
			: 0.35;

		/**
		 * Proportional head/neck gaze turn strength multiplier.
		 *
		 * @type {number}
		 * @default 0.55
		 */
		this.headTurnStrength = ( typeof options.headTurnStrength === 'number' && Number.isFinite( options.headTurnStrength ) )
			? Math.max( 0, options.headTurnStrength )
			: 0.55;

		/**
		 * Base deterministic PRNG seed.
		 *
		 * @type {number|string}
		 * @default 42
		 */
		this.seed = options.seed !== undefined ? options.seed : 42;

		/**
		 * Enables seeded procedural eyelid blinks.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.blinkEnabled = options.blinkEnabled !== undefined ? Boolean( options.blinkEnabled ) : true;

		/**
		 * Enables procedural idle breathing motion.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.breathingEnabled = options.breathingEnabled !== undefined ? Boolean( options.breathingEnabled ) : true;

		this._actors = Object.create( null );
		this._actorList = [];
		this._beats = [];
		this._totalDuration = 0;

		// Pre-allocated scratch buffers reused on every evaluate()
		this._blendEntries = [
			{ pose: null, weight: 0 },
			{ pose: null, weight: 0 }
		];
		this._actorPlans = [];

		this._initActors( actors );
		this._compileBeats( scriptBeats );

	}

	_initActors( actorsMap ) {

		if ( ! actorsMap || typeof actorsMap !== 'object' ) return;

		const ids = Object.keys( actorsMap );

		for ( let i = 0; i < ids.length; i ++ ) {

			const id = ids[ i ];
			const raw = actorsMap[ id ];

			if ( ! raw || typeof raw !== 'object' ) continue;

			const isDescriptor = Boolean( raw.character );
			const character = isDescriptor ? raw.character : raw;
			const root = character.root || character;
			const bones = _extractBones( character );
			const height = ( typeof character.height === 'number' && character.height > 0 ) ? character.height : 1.72;

			const actorSeed = _hashActorSeed( this.seed, id, i );
			const fracA = _seedToUnit( actorSeed ^ 0x2468ACE1 );
			const fracB = _seedToUnit( actorSeed ^ 0x55AA33CD );
			const fracC = _seedToUnit( actorSeed ^ 0x91E10DA5 );

			const poseLibrary = ( isDescriptor && raw.poseLibrary ) ? raw.poseLibrary : new PoseLibrary();
			_registerDialoguePoses( poseLibrary );

			const facialRig = ( isDescriptor && raw.facialRig )
				? raw.facialRig
				: new FacialRig( character, { seed: ( actorSeed ^ 0x13579BDF ) >>> 0 } );

			const autoBlink = new AutoBlink( {
				seed: ( actorSeed ^ 0x2468ACE0 ) >>> 0,
				minInterval: 2.1 + fracA * 0.9,
				maxInterval: 4.8 + fracA * 1.4
			} );

			const idleBreathing = new IdleBreathing( {
				seed: ( actorSeed ^ 0x55AA33CC ) >>> 0,
				rateHz: 0.22 + fracB * 0.06
			} );

			const requestedBasePose = ( isDescriptor && raw.basePose ) ? raw.basePose : 'IDLE_RELAXED';
			const basePose = poseLibrary.hasPose( requestedBasePose ) ? requestedBasePose : 'IDLE_RELAXED';

			const record = {
				id,
				character,
				root,
				bones,
				height,
				basePose,
				facialRig,
				poseLibrary,
				autoBlink,
				idleBreathing,
				nodCadenceOffset: fracC * 0.55,
				nodPhaseOffset: fracB * 1.3,
				_bindSnapshot: typeof character.resetPose === 'function' ? null : _snapshotBindPose( root ),
				_headWorldPos: new Vector3(),
				_facialEvalOptions: {
					lipSyncTrack: null,
					autoBlink: null,
					idleBreathing: null,
					saccades: true,
					headMicroMotion: true
				}
			};

			this._actors[ id ] = record;
			this._actorList.push( record );
			this._actorPlans.push( {
				prevPose: basePose,
				currPose: basePose,
				prevEmotion: 'neutral',
				currEmotion: 'neutral',
				prevGazeActorId: null,
				currGazeActorId: null,
				prevGazePos: null,
				currGazePos: null,
				alpha: 1,
				isSpeaking: false,
				breathingState: null
			} );

		}

	}

	_compileBeats( rawBeats ) {

		if ( ! Array.isArray( rawBeats ) || rawBeats.length === 0 ) return;

		const staged = [];
		let cursor = 0;

		for ( let i = 0; i < rawBeats.length; i ++ ) {

			const raw = rawBeats[ i ];

			if ( ! raw || typeof raw !== 'object' ) continue;

			const text = typeof raw.text === 'string' ? raw.text : '';
			const wordCount = text.trim().length > 0 ? text.trim().split( /\s+/ ).length : 1;
			const start = ( typeof raw.start === 'number' && Number.isFinite( raw.start ) ) ? raw.start : cursor;
			const duration = ( typeof raw.duration === 'number' && Number.isFinite( raw.duration ) && raw.duration >= 0 )
				? raw.duration
				: Math.max( 0.5, wordCount * 0.35 );
			const end = start + duration;
			cursor = Math.max( cursor, end );

			staged.push( {
				originalOrder: i,
				actor: typeof raw.actor === 'string' ? raw.actor : null,
				start,
				duration,
				end,
				text,
				emotion: raw.emotion !== undefined ? _resolveEmotionName( raw.emotion ) : 'neutral',
				pose: raw.pose !== undefined ? raw.pose : null,
				listenerPose: raw.listenerPose !== undefined ? raw.listenerPose : null,
				listenerEmotion: raw.listenerEmotion !== undefined ? _resolveEmotionName( raw.listenerEmotion ) : 'neutral',
				targetActor: typeof raw.targetActor === 'string' ? raw.targetActor : null,
				gazeTarget: _parseGazeTarget( raw.gazeTarget ),
				emphasisOffset: ( typeof raw.emphasisOffset === 'number' && Number.isFinite( raw.emphasisOffset ) )
					? raw.emphasisOffset
					: null,
				lipSyncTrack: _compileBeatLipSync( text, start, duration )
			} );

		}

		staged.sort( ( a, b ) => ( a.start - b.start ) || ( a.originalOrder - b.originalOrder ) );

		let maxEnd = 0;

		for ( let i = 0; i < staged.length; i ++ ) {

			const beat = staged[ i ];
			beat.index = i;
			delete beat.originalOrder;
			this._beats.push( beat );

			if ( beat.end > maxEnd ) {

				maxEnd = beat.end;

			}

		}

		this._totalDuration = maxEnd;

	}

	/**
	 * Returns the end timestamp (seconds) of the dialogue script.
	 *
	 * @return {number} Total script duration in seconds.
	 */
	getTotalDuration() {

		return this._totalDuration;

	}

	/**
	 * Returns the dialogue beat active at `time`, or `null` if `time` falls outside all beats.
	 *
	 * @param {number} time - Timeline timestamp in seconds.
	 * @return {?Object} Active compiled beat object or `null`.
	 */
	getActiveBeatAt( time ) {

		if ( ! Number.isFinite( time ) || this._beats.length === 0 ) return null;

		for ( let i = 0; i < this._beats.length; i ++ ) {

			const beat = this._beats[ i ];

			if ( time >= beat.start && time < beat.end ) {

				return beat;

			}

		}

		return null;

	}

	_resolveActorPoseName( actor, requestedPose ) {

		if ( ! requestedPose ) return actor.basePose;

		if ( typeof requestedPose === 'string' ) {

			if ( actor.poseLibrary.hasPose( requestedPose ) || STANDARD_POSES[ requestedPose ] ) {

				return requestedPose;

			}

			return actor.basePose;

		}

		if ( typeof requestedPose === 'object' ) {

			return requestedPose;

		}

		return actor.basePose;

	}

	_fillPlanForBeat( actor, beat, outPoseKey, outEmotionKey, outGazeActorKey, outGazePosKey, plan ) {

		if ( ! beat ) {

			plan[ outPoseKey ] = actor.basePose;
			plan[ outEmotionKey ] = 'neutral';
			plan[ outGazeActorKey ] = null;
			plan[ outGazePosKey ] = null;
			return;

		}

		if ( beat.actor === actor.id ) {

			plan[ outPoseKey ] = this._resolveActorPoseName( actor, beat.pose );
			plan[ outEmotionKey ] = beat.emotion;
			plan[ outGazeActorKey ] = ( beat.targetActor && beat.targetActor !== actor.id && this._actors[ beat.targetActor ] )
				? beat.targetActor
				: null;
			plan[ outGazePosKey ] = beat.gazeTarget;

		} else {

			plan[ outPoseKey ] = this._resolveActorPoseName( actor, beat.listenerPose );
			plan[ outEmotionKey ] = beat.listenerEmotion;
			plan[ outGazeActorKey ] = ( beat.actor && this._actors[ beat.actor ] ) ? beat.actor : null;
			plan[ outGazePosKey ] = null;

		}

	}

	_computeActorPlan( actor, time, activeBeat, plan ) {

		const trans = this.poseTransitionSeconds;
		const beats = this._beats;
		plan.isSpeaking = Boolean( activeBeat && activeBeat.actor === actor.id );

		if ( beats.length === 0 || time < beats[ 0 ].start ) {

			this._fillPlanForBeat( actor, null, 'prevPose', 'prevEmotion', 'prevGazeActorId', 'prevGazePos', plan );
			this._fillPlanForBeat( actor, null, 'currPose', 'currEmotion', 'currGazeActorId', 'currGazePos', plan );
			plan.alpha = 1;
			return;

		}

		if ( activeBeat ) {

			const idx = activeBeat.index;
			let prevBeat = null;

			if ( idx > 0 ) {

				const candidatePrev = beats[ idx - 1 ];
				const gap = activeBeat.start - candidatePrev.end;

				// Keep C0 continuity across immediate cuts or brief breath pauses (gap <= trans);
				// after longer silence gaps the actor already relaxed back to basePose.
				if ( gap <= trans ) {

					prevBeat = candidatePrev;

				}

			}

			this._fillPlanForBeat( actor, prevBeat, 'prevPose', 'prevEmotion', 'prevGazeActorId', 'prevGazePos', plan );
			this._fillPlanForBeat( actor, activeBeat, 'currPose', 'currEmotion', 'currGazeActorId', 'currGazePos', plan );

			const elapsed = time - activeBeat.start;
			plan.alpha = trans > 0 ? _cubicSmoothstep( elapsed / trans ) : 1;
			return;

		}

		// Time is in a silence gap between beats or after the final beat
		let lastEnded = null;
		let nextBeat = null;

		for ( let i = 0; i < beats.length; i ++ ) {

			if ( beats[ i ].end <= time ) {

				lastEnded = beats[ i ];

			} else if ( beats[ i ].start > time && ! nextBeat ) {

				nextBeat = beats[ i ];
				break;

			}

		}

		if ( ! lastEnded ) {

			this._fillPlanForBeat( actor, null, 'prevPose', 'prevEmotion', 'prevGazeActorId', 'prevGazePos', plan );
			this._fillPlanForBeat( actor, null, 'currPose', 'currEmotion', 'currGazeActorId', 'currGazePos', plan );
			plan.alpha = 1;
			return;

		}

		// Short breath pause between two adjacent beats: hold lastEnded cleanly until nextBeat begins
		if ( nextBeat && ( nextBeat.start - lastEnded.end ) <= trans ) {

			this._fillPlanForBeat( actor, lastEnded, 'prevPose', 'prevEmotion', 'prevGazeActorId', 'prevGazePos', plan );
			this._fillPlanForBeat( actor, lastEnded, 'currPose', 'currEmotion', 'currGazeActorId', 'currGazePos', plan );
			plan.alpha = 1;
			return;

		}

		// Long silence gap or post-script outro: relax smoothly back to basePose & neutral
		this._fillPlanForBeat( actor, lastEnded, 'prevPose', 'prevEmotion', 'prevGazeActorId', 'prevGazePos', plan );
		this._fillPlanForBeat( actor, null, 'currPose', 'currEmotion', 'currGazeActorId', 'currGazePos', plan );

		const sinceEnd = time - lastEnded.end;
		plan.alpha = trans > 0 ? _cubicSmoothstep( sinceEnd / trans ) : 1;

	}

	_computeGazeAngles( actor, targetWorldPos, out ) {

		out.yaw = 0;
		out.pitch = 0;

		if ( ! targetWorldPos ) return false;

		const neck = actor.bones.neck || null;
		const head = actor.bones.head || null;
		const refObj = ( neck && neck.parent ) ? neck.parent : ( ( head && head.parent ) ? head.parent : actor.root );

		if ( ! refObj ) return false;

		_mParentInv.copy( refObj.matrixWorld ).invert();
		_vLocalTarget.copy( targetWorldPos ).applyMatrix4( _mParentInv );
		_vOriginLocal.copy( actor._headWorldPos ).applyMatrix4( _mParentInv );
		_vLocalTarget.sub( _vOriginLocal );

		if ( _vLocalTarget.lengthSq() < 1e-8 ) return false;

		const rawYaw = Math.atan2( _vLocalTarget.x, _vLocalTarget.z );
		const horiz = Math.hypot( _vLocalTarget.x, _vLocalTarget.z );
		const rawPitch = - Math.atan2( _vLocalTarget.y, Math.max( horiz, 1e-4 ) );

		out.yaw = MathUtils.clamp( rawYaw * this.headTurnStrength, - _MAX_GAZE_YAW, _MAX_GAZE_YAW );
		out.pitch = MathUtils.clamp( rawPitch * this.headTurnStrength * 0.7, - _MAX_GAZE_PITCH, _MAX_GAZE_PITCH );

		return true;

	}

	_resolveGazeWorldPos( gazeActorId, gazePos ) {

		if ( gazePos ) return gazePos;

		if ( gazeActorId && this._actors[ gazeActorId ] ) {

			return this._actors[ gazeActorId ]._headWorldPos;

		}

		return null;

	}

	/**
	 * Pure-time deterministic evaluation of all actors at timestamp `time`.
	 *
	 * Resets each actor cleanly, applies smooth cubic-crossfaded poses, drives speaker lip-sync
	 * and facial expressions alongside per-actor blinking and idle breathing, turns listeners'
	 * neck/head yaw smoothly toward the active speaker (strictly clamped to anatomical ±40°),
	 * and layers subtle attentive listener nods.
	 *
	 * Seeking arbitrarily backward or forward produces bit-for-bit identical bone transforms,
	 * jaw rotations, eyelids, and poses.
	 *
	 * @param {number} time - Timeline timestamp in seconds.
	 * @return {{ activeBeat: ?Object, speakingActorId: ?string, actorStates: Object<string, Object> }} Evaluated performance snapshot.
	 */
	evaluate( time ) {

		const t = Number.isFinite( time ) ? time : 0;
		const activeBeat = this.getActiveBeatAt( t );
		const speakingActorId = activeBeat ? activeBeat.actor : null;
		const actorCount = this._actorList.length;

		// Pass 1: Reset poses, apply smooth cubic pose crossfades & breathing torso lift,
		// then refresh world matrices so every actor's posed head world position is exact.
		for ( let i = 0; i < actorCount; i ++ ) {

			const actor = this._actorList[ i ];
			const plan = this._actorPlans[ i ];

			if ( typeof actor.character.resetPose === 'function' ) {

				actor.character.resetPose();

			} else if ( actor._bindSnapshot ) {

				_restoreBindPose( actor._bindSnapshot );

			}

			this._computeActorPlan( actor, t, activeBeat, plan );

			// Apply body pose with smooth cubic crossfade
			if ( plan.prevPose === plan.currPose || plan.alpha >= 1 ) {

				actor.poseLibrary.applyPose( actor.character, plan.currPose, 1 );

			} else if ( plan.alpha <= 0 ) {

				actor.poseLibrary.applyPose( actor.character, plan.prevPose, 1 );

			} else {

				this._blendEntries[ 0 ].pose = plan.prevPose;
				this._blendEntries[ 0 ].weight = 1 - plan.alpha;
				this._blendEntries[ 1 ].pose = plan.currPose;
				this._blendEntries[ 1 ].weight = plan.alpha;
				actor.poseLibrary.blendPoses( actor.character, this._blendEntries );

			}

			// Evaluate and layer subtle procedural breathing onto chest & shoulders
			plan.breathingState = this.breathingEnabled ? actor.idleBreathing.evaluate( t ) : null;

			if ( plan.breathingState ) {

				const b = plan.breathingState;

				if ( actor.bones.chest ) {

					_eDelta.set( - b.chestRise * 0.85, 0, 0, 'YXZ' );
					_qDelta.setFromEuler( _eDelta );
					actor.bones.chest.quaternion.multiply( _qDelta );

				}

				if ( actor.bones.shoulderL ) {

					_eDelta.set( 0, 0, b.shoulderLift * 1.4, 'YXZ' );
					_qDelta.setFromEuler( _eDelta );
					actor.bones.shoulderL.quaternion.multiply( _qDelta );

				}

				if ( actor.bones.shoulderR ) {

					_eDelta.set( 0, 0, - b.shoulderLift * 1.4, 'YXZ' );
					_qDelta.setFromEuler( _eDelta );
					actor.bones.shoulderR.quaternion.multiply( _qDelta );

				}

			}

			if ( actor.root && typeof actor.root.updateWorldMatrix === 'function' ) {

				actor.root.updateWorldMatrix( true, true );

			}

			if ( actor.bones.head ) {

				actor.bones.head.getWorldPosition( actor._headWorldPos );
				actor._headWorldPos.y += actor.height * 0.06;

			} else if ( actor.root ) {

				actor.root.getWorldPosition( actor._headWorldPos );
				actor._headWorldPos.y += actor.height * 0.88;

			}

		}

		// Pass 2: Drive FacialRig (emotions + speaker LipSyncTrack + AutoBlink + IdleBreathing),
		// smooth anatomically clamped neck/head gaze turns, attentive listener nods, and emphasis beats.
		const actorStates = {};

		for ( let i = 0; i < actorCount; i ++ ) {

			const actor = this._actorList[ i ];
			const plan = this._actorPlans[ i ];
			const neck = actor.bones.neck || null;
			const head = actor.bones.head || null;

			if ( neck ) _qPoseNeck.copy( neck.quaternion );
			if ( head ) _qPoseHead.copy( head.quaternion );

			// Smoothly crossfade emotional expression weights
			if ( plan.prevEmotion === plan.currEmotion || plan.alpha >= 1 ) {

				actor.facialRig.setEmotion( plan.currEmotion, 1.0 );

			} else if ( plan.alpha <= 0 ) {

				actor.facialRig.setEmotion( plan.prevEmotion, 1.0 );

			} else {

				const weights = {};
				weights[ plan.prevEmotion ] = 1 - plan.alpha;
				weights[ plan.currEmotion ] = plan.alpha;
				actor.facialRig.setEmotionWeights( weights );

			}

			const evalOpts = actor._facialEvalOptions;
			evalOpts.lipSyncTrack = ( plan.isSpeaking && activeBeat ) ? activeBeat.lipSyncTrack : null;
			evalOpts.autoBlink = this.blinkEnabled ? actor.autoBlink : null;
			evalOpts.idleBreathing = this.breathingEnabled ? actor.idleBreathing : null;
			evalOpts.saccades = true;
			evalOpts.headMicroMotion = true;

			const facial = actor.facialRig.evaluate( t, evalOpts );

			// Restore posed head orientation before cleanly composing gaze + facial nod/tilt
			if ( neck ) neck.quaternion.copy( _qPoseNeck );
			if ( head ) head.quaternion.copy( _qPoseHead );

			// Resolve smooth pure-time gaze turn from prevPlan -> currPlan
			const prevTargetPos = this._resolveGazeWorldPos( plan.prevGazeActorId, plan.prevGazePos );
			const currTargetPos = this._resolveGazeWorldPos( plan.currGazeActorId, plan.currGazePos );

			const prevHasGaze = this._computeGazeAngles( actor, prevTargetPos, _gazePrevOut );
			const currHasGaze = this._computeGazeAngles( actor, currTargetPos, _gazeCurrOut );

			const pureGazeYaw = MathUtils.lerp(
				prevHasGaze ? _gazePrevOut.yaw : 0,
				currHasGaze ? _gazeCurrOut.yaw : 0,
				plan.alpha
			);
			const pureGazePitch = MathUtils.lerp(
				prevHasGaze ? _gazePrevOut.pitch : 0,
				currHasGaze ? _gazeCurrOut.pitch : 0,
				plan.alpha
			);

			// Subtle attentive listener nods while listening to an active speaker
			let listenerNod = 0;

			if ( activeBeat && ! plan.isSpeaking && activeBeat.duration > 0 ) {

				const beatLocalT = t - activeBeat.start;
				const beatProgress = beatLocalT / activeBeat.duration;
				const env = _cubicSmoothstep( beatProgress / 0.15 ) * ( 1 - _cubicSmoothstep( ( beatProgress - 0.85 ) / 0.15 ) );
				const nodPeriod = 1.55 + actor.nodCadenceOffset;
				const cycle = ( beatLocalT + actor.nodPhaseOffset ) / nodPeriod;
				const frac = cycle - Math.floor( cycle );
				const nodWave = frac < 0.38 ? Math.sin( ( frac / 0.38 ) * Math.PI ) : 0;
				listenerNod = env * ( 0.055 * nodWave * nodWave + 0.012 * Math.sin( beatLocalT * 2.1 + actor.nodPhaseOffset ) );

			}

			// Optional speaker emphasis pulse at beat.start + beat.emphasisOffset
			let emphasisPulse = 0;

			if ( activeBeat && plan.isSpeaking && activeBeat.emphasisOffset !== null ) {

				const peakT = activeBeat.start + MathUtils.clamp( activeBeat.emphasisOffset, 0, activeBeat.duration );
				const halfWidth = 0.22;
				const dist = Math.abs( t - peakT );

				if ( dist < halfWidth ) {

					emphasisPulse = 0.5 * ( 1 + Math.cos( Math.PI * ( dist / halfWidth ) ) );

				}

			}

			const emphasisNod = emphasisPulse * 0.08;

			if ( emphasisPulse > 0 && actor.bones.chest ) {

				_eDelta.set( emphasisPulse * 0.04, 0, 0, 'YXZ' );
				_qDelta.setFromEuler( _eDelta );
				actor.bones.chest.quaternion.multiply( _qDelta );

			}

			// Combine posed neck/head with anatomically clamped gaze (±40° total yaw),
			// FacialRig conversational nod/tilt, attentive listener nods, and emphasis pulse.
			if ( neck && head ) {

				_eNeck.setFromQuaternion( _qPoseNeck, 'YXZ' );
				_eHead.setFromQuaternion( _qPoseHead, 'YXZ' );

				const prevNeckYaw = prevHasGaze ? _gazePrevOut.yaw * 0.4 : _eNeck.y;
				const currNeckYaw = currHasGaze ? _gazeCurrOut.yaw * 0.4 : _eNeck.y;
				const prevHeadYaw = prevHasGaze ? _gazePrevOut.yaw * 0.6 : _eHead.y;
				const currHeadYaw = currHasGaze ? _gazeCurrOut.yaw * 0.6 : _eHead.y;

				let finalNeckYaw = MathUtils.lerp( prevNeckYaw, currNeckYaw, plan.alpha );
				let finalHeadYaw = MathUtils.lerp( prevHeadYaw, currHeadYaw, plan.alpha );

				const combinedYaw = finalNeckYaw + finalHeadYaw;

				if ( Math.abs( combinedYaw ) > _MAX_GAZE_YAW ) {

					const clampScale = _MAX_GAZE_YAW / Math.abs( combinedYaw );
					finalNeckYaw *= clampScale;
					finalHeadYaw *= clampScale;

				}

				const finalNeckPitch = MathUtils.clamp( _eNeck.x + pureGazePitch * 0.35, - _MAX_GAZE_PITCH, _MAX_GAZE_PITCH );
				const finalHeadPitch = MathUtils.clamp(
					_eHead.x + pureGazePitch * 0.65 + facial.headNod + listenerNod + emphasisNod,
					- _MAX_GAZE_PITCH,
					_MAX_GAZE_PITCH
				);
				const finalHeadRoll = _eHead.z + facial.headTilt;

				neck.quaternion.setFromEuler( _eNeck.set( finalNeckPitch, finalNeckYaw, _eNeck.z, 'YXZ' ) );
				head.quaternion.setFromEuler( _eHead.set( finalHeadPitch, finalHeadYaw, finalHeadRoll, 'YXZ' ) );

			} else if ( head ) {

				_eHead.setFromQuaternion( _qPoseHead, 'YXZ' );

				const prevHeadYaw = prevHasGaze ? _gazePrevOut.yaw : _eHead.y;
				const currHeadYaw = currHasGaze ? _gazeCurrOut.yaw : _eHead.y;
				const finalHeadYaw = MathUtils.clamp(
					MathUtils.lerp( prevHeadYaw, currHeadYaw, plan.alpha ),
					- _MAX_GAZE_YAW,
					_MAX_GAZE_YAW
				);
				const finalHeadPitch = MathUtils.clamp(
					_eHead.x + pureGazePitch + facial.headNod + listenerNod + emphasisNod,
					- _MAX_GAZE_PITCH,
					_MAX_GAZE_PITCH
				);
				const finalHeadRoll = _eHead.z + facial.headTilt;

				head.quaternion.setFromEuler( _eHead.set( finalHeadPitch, finalHeadYaw, finalHeadRoll, 'YXZ' ) );

			}

			if ( actor.root && typeof actor.root.updateWorldMatrix === 'function' ) {

				actor.root.updateWorldMatrix( true, true );

			}

			const poseLabel = typeof plan.currPose === 'string'
				? plan.currPose
				: ( plan.currPose && plan.currPose.name ? plan.currPose.name : 'custom' );

			actorStates[ actor.id ] = {
				actorId: actor.id,
				isSpeaking: plan.isSpeaking,
				role: activeBeat ? ( plan.isSpeaking ? 'speaker' : 'listener' ) : 'idle',
				pose: poseLabel,
				poseTransitionAlpha: plan.alpha,
				emotion: plan.currEmotion,
				gazeTargetActorId: plan.currGazeActorId,
				gazeYaw: pureGazeYaw,
				gazePitch: pureGazePitch,
				listenerNod,
				emphasisPulse,
				jawOpen: facial.jawOpen,
				blink: facial.blink,
				facial
			};

		}

		return {
			activeBeat,
			speakingActorId,
			actorStates
		};

	}

}

export { DialogueChoreographer };
