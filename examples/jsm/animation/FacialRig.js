import {
	MathUtils,
	Vector3
} from 'three';

const _TWO_PI = Math.PI * 2;

const _MANUAL_CHANNEL_SPECS = Object.freeze( {
	jawOpen: Object.freeze( { min: 0, max: 1 } ),
	blinkL: Object.freeze( { min: 0, max: 1 } ),
	blinkR: Object.freeze( { min: 0, max: 1 } ),
	browUpL: Object.freeze( { min: 0, max: 1 } ),
	browUpR: Object.freeze( { min: 0, max: 1 } ),
	browFurrow: Object.freeze( { min: 0, max: 1 } ),
	smile: Object.freeze( { min: 0, max: 1 } ),
	frown: Object.freeze( { min: 0, max: 1 } ),
	eyeLookX: Object.freeze( { min: - 1, max: 1 } ),
	eyeLookY: Object.freeze( { min: - 1, max: 1 } ),
	headNod: Object.freeze( { min: - 1, max: 1 } ),
	headTilt: Object.freeze( { min: - 1, max: 1 } )
} );

const _VISEME_CODES = Object.freeze( [
	'sil', 'PP', 'FF', 'TH', 'DD', 'kk', 'CH', 'SS', 'nn', 'RR', 'aa', 'E', 'ih', 'oh', 'ou'
] );

function _deepFreeze( obj ) {

	if ( obj && typeof obj === 'object' && ! Object.isFrozen( obj ) ) {

		Object.freeze( obj );
		const keys = Object.keys( obj );

		for ( let i = 0; i < keys.length; i ++ ) {

			_deepFreeze( obj[ keys[ i ] ] );

		}

	}

	return obj;

}

function _hashSeed( seed ) {

	if ( typeof seed === 'number' && Number.isFinite( seed ) ) {

		return seed | 0;

	}

	const str = String( seed !== undefined ? seed : 42 );
	let h = 2166136261;

	for ( let i = 0; i < str.length; i ++ ) {

		h ^= str.charCodeAt( i );
		h = Math.imul( h, 16777619 );

	}

	return h | 0;

}

function _hashIntToUnit( i, seed, salt ) {

	let h = (
		Math.imul( i | 0, 0x27D4EB2D ) ^
		Math.imul( seed | 0, 0x165667B1 ) ^
		Math.imul( salt | 0, 0x9E3779B9 )
	) | 0;
	h = Math.imul( h ^ ( h >>> 15 ), 0x85EBCA6B );
	h = Math.imul( h ^ ( h >>> 13 ), 0xC2B2AE35 );
	h = ( h ^ ( h >>> 16 ) ) >>> 0;

	return h / 4294967296;

}

function _smoothNoise1D( x, seed, salt ) {

	const i0 = Math.floor( x );
	const f = x - i0;
	const u = f * f * f * ( f * ( f * 6.0 - 15.0 ) + 10.0 );
	const v0 = _hashIntToUnit( i0, seed, salt ) * 2.0 - 1.0;
	const v1 = _hashIntToUnit( i0 + 1, seed, salt ) * 2.0 - 1.0;

	return v0 + ( v1 - v0 ) * u;

}

function _quinticStep( u ) {

	const t = MathUtils.clamp( u, 0, 1 );
	return t * t * t * ( t * ( t * 6.0 - 15.0 ) + 10.0 );

}

function _screenBlend( a, b ) {

	const ca = MathUtils.clamp( a, 0, 1 );
	const cb = MathUtils.clamp( b, 0, 1 );
	return 1.0 - ( 1.0 - ca ) * ( 1.0 - cb );

}

function _createEmotion( name, overrides, stylizedBase ) {

	return {
		name,
		jawOpen: overrides.jawOpen ?? 0,
		blinkL: overrides.blinkL ?? 0,
		blinkR: overrides.blinkR ?? 0,
		browUpL: overrides.browUpL ?? 0,
		browUpR: overrides.browUpR ?? 0,
		browFurrow: overrides.browFurrow ?? 0,
		browInnerUp: overrides.browInnerUp ?? 0,
		smile: overrides.smile ?? 0,
		frown: overrides.frown ?? 0,
		smirk: overrides.smirk ?? 0,
		squint: overrides.squint ?? 0,
		eyeWide: overrides.eyeWide ?? 0,
		noseSneer: overrides.noseSneer ?? 0,
		mouthPucker: overrides.mouthPucker ?? 0,
		lipRound: overrides.lipRound ?? 0,
		lipWide: overrides.lipWide ?? 0,
		eyeLookX: overrides.eyeLookX ?? 0,
		eyeLookY: overrides.eyeLookY ?? 0,
		headNod: overrides.headNod ?? 0,
		headTilt: overrides.headTilt ?? 0,
		stylizedBase
	};

}

/**
 * Deeply frozen library of 8 studio facial emotion presets calibrated for both
 * Apple ARKit 52-blendshape rigs and Rusty3JS `StylizedCharacterBuilder` characters.
 *
 * @constant
 * @type {Readonly<Object>}
 */
const FACIAL_EMOTIONS = _deepFreeze( {
	neutral: _createEmotion( 'neutral', {}, 'neutral' ),
	happy: _createEmotion( 'happy', {
		smile: 0.85,
		browUpL: 0.28,
		browUpR: 0.28,
		browInnerUp: 0.20,
		squint: 0.35,
		jawOpen: 0.10,
		headNod: 0.02
	}, 'happy' ),
	sad: _createEmotion( 'sad', {
		frown: 0.78,
		browInnerUp: 0.75,
		browUpL: 0.15,
		browUpR: 0.15,
		browFurrow: 0.25,
		blinkL: 0.18,
		blinkR: 0.18,
		headNod: 0.08,
		headTilt: 0.05
	}, 'neutral' ),
	angry: _createEmotion( 'angry', {
		browFurrow: 0.90,
		frown: 0.65,
		squint: 0.55,
		noseSneer: 0.60,
		jawOpen: 0.08,
		blinkL: 0.15,
		blinkR: 0.15,
		headNod: 0.05
	}, 'serious' ),
	surprised: _createEmotion( 'surprised', {
		browUpL: 0.95,
		browUpR: 0.95,
		browInnerUp: 0.90,
		eyeWide: 0.85,
		jawOpen: 0.55,
		lipRound: 0.45,
		headNod: - 0.06
	}, 'surprised' ),
	skeptical: _createEmotion( 'skeptical', {
		browUpL: 0.75,
		browUpR: 0.0,
		browFurrow: 0.45,
		squint: 0.35,
		blinkR: 0.22,
		smirk: 0.40,
		frown: 0.15,
		headTilt: - 0.09
	}, 'focused' ),
	confident: _createEmotion( 'confident', {
		smile: 0.52,
		smirk: 0.25,
		browUpL: 0.18,
		browUpR: 0.18,
		squint: 0.18,
		headNod: - 0.05,
		headTilt: 0.04
	}, 'happy' ),
	thinking: _createEmotion( 'thinking', {
		browFurrow: 0.50,
		browUpL: 0.30,
		browUpR: 0.05,
		browInnerUp: 0.35,
		squint: 0.28,
		mouthPucker: 0.45,
		eyeLookX: 0.25,
		eyeLookY: 0.22,
		headNod: - 0.03,
		headTilt: 0.10
	}, 'focused' )
} );

/**
 * Frozen canonical list of all 52 Apple ARKit facial blendshape names.
 *
 * @constant
 * @type {ReadonlyArray<string>}
 */
const ARKIT_BLENDSHAPES = Object.freeze( [
	'eyeBlinkLeft',
	'eyeBlinkRight',
	'eyeLookDownLeft',
	'eyeLookDownRight',
	'eyeLookInLeft',
	'eyeLookInRight',
	'eyeLookOutLeft',
	'eyeLookOutRight',
	'eyeLookUpLeft',
	'eyeLookUpRight',
	'eyeSquintLeft',
	'eyeSquintRight',
	'eyeWideLeft',
	'eyeWideRight',
	'jawForward',
	'jawLeft',
	'jawRight',
	'jawOpen',
	'mouthClose',
	'mouthFunnel',
	'mouthPucker',
	'mouthLeft',
	'mouthRight',
	'mouthSmileLeft',
	'mouthSmileRight',
	'mouthFrownLeft',
	'mouthFrownRight',
	'mouthDimpleLeft',
	'mouthDimpleRight',
	'mouthStretchLeft',
	'mouthStretchRight',
	'mouthRollLower',
	'mouthRollUpper',
	'mouthShrugLower',
	'mouthShrugUpper',
	'mouthPressLeft',
	'mouthPressRight',
	'mouthLowerDownLeft',
	'mouthLowerDownRight',
	'mouthUpperUpLeft',
	'mouthUpperUpRight',
	'browDownLeft',
	'browDownRight',
	'browInnerUp',
	'browOuterUpLeft',
	'browOuterUpRight',
	'cheekPuff',
	'cheekSquintLeft',
	'cheekSquintRight',
	'noseSneerLeft',
	'noseSneerRight',
	'tongueOut'
] );

const _SACCADE_SLOT_DURATION = 1.35;
const _SACCADE_DART_DURATION = 0.055;

function _saccadeBoundary( slotIndex, seedInt ) {

	const jitter = 0.15 + 0.70 * _hashIntToUnit( slotIndex, seedInt, 101 );
	return ( slotIndex + jitter ) * _SACCADE_SLOT_DURATION;

}

function _saccadeFixationTarget( cellIndex, seedInt, out ) {

	const modeRoll = _hashIntToUnit( cellIndex, seedInt, 211 );
	const ux = _hashIntToUnit( cellIndex, seedInt, 307 ) * 2.0 - 1.0;
	const uy = _hashIntToUnit( cellIndex, seedInt, 409 ) * 2.0 - 1.0;

	if ( modeRoll < 0.45 ) {

		// Natural eye-contact fixation near center
		out.x = ux * 0.12;
		out.y = uy * 0.08;

	} else {

		// Glancing micro-saccade across natural oculomotor field
		out.x = ux * 0.65;
		out.y = uy * 0.36;

	}

}

const _saccadePrev = { x: 0, y: 0 };
const _saccadeCurr = { x: 0, y: 0 };

function _buildMeshBinding( mesh, blendshapeMap ) {

	const dict = mesh.morphTargetDictionary;
	const lowerLookup = Object.create( null );
	const dictKeys = Object.keys( dict );

	for ( let i = 0; i < dictKeys.length; i ++ ) {

		const key = dictKeys[ i ];
		lowerLookup[ key.toLowerCase() ] = dict[ key ];

	}

	const arkitIndices = Object.create( null );
	const controlledSet = new Set();

	for ( let i = 0; i < ARKIT_BLENDSHAPES.length; i ++ ) {

		const canonical = ARKIT_BLENDSHAPES[ i ];
		let idx = undefined;

		if ( blendshapeMap && blendshapeMap[ canonical ] !== undefined ) {

			const mapped = blendshapeMap[ canonical ];
			idx = typeof mapped === 'number' ? mapped : dict[ mapped ];

		}

		if ( idx === undefined ) {

			idx = dict[ canonical ];

		}

		if ( idx === undefined ) {

			idx = lowerLookup[ canonical.toLowerCase() ];

		}

		if ( typeof idx === 'number' && idx >= 0 ) {

			arkitIndices[ canonical ] = idx;
			controlledSet.add( idx );

		}

	}

	const visemeIndices = Object.create( null );

	for ( let i = 0; i < _VISEME_CODES.length; i ++ ) {

		const code = _VISEME_CODES[ i ];
		let idx = dict[ 'viseme_' + code ];

		if ( idx === undefined ) {

			idx = dict[ code ];

		}

		if ( typeof idx === 'number' && idx >= 0 ) {

			visemeIndices[ code ] = idx;
			controlledSet.add( idx );

		}

	}

	return {
		mesh,
		arkitIndices,
		visemeIndices,
		controlledIndices: Array.from( controlledSet )
	};

}

function _setMorphWeight( binding, name, value ) {

	const idx = binding.arkitIndices[ name ];

	if ( idx === undefined ) return;

	const influences = binding.mesh.morphTargetInfluences;

	if ( idx >= 0 && idx < influences.length ) {

		influences[ idx ] = MathUtils.clamp( value, 0, 1 );

	}

}

/**
 * Unified studio facial performance controller supporting both Apple ARKit 52-blendshape
 * `SkinnedMesh`/`Mesh` hierarchies and Rusty3JS `StylizedCharacterBuilder` procedural rigs.
 *
 * Combines weighted emotional states, `LipSyncTrack` visemes, `AutoBlink` eyelids,
 * `IdleBreathing`, pure-time deterministic eye saccades with realistic fixation holds,
 * subtle conversational head micro-motion, and direct manual channel overrides.
 *
 * @three_import import { FacialRig, FACIAL_EMOTIONS, ARKIT_BLENDSHAPES } from 'three/addons/animation/FacialRig.js';
 */
class FacialRig {

	/**
	 * Constructs a new unified facial performance rig.
	 *
	 * @param {?Object} target - A `StylizedCharacterBuilder` rig handle, a morph-target `Mesh`/`SkinnedMesh`, or a `Group`/`Object3D` containing morph-target meshes.
	 * @param {Object} [options={}] - Facial rig configuration.
	 * @param {number|string} [options.seed=42] - Deterministic seed for eye saccades and conversational head micro-motion.
	 * @param {number} [options.maxJawAngle=0.38] - Maximum jaw X-rotation in radians at `jawOpen === 1` for stylized rigs.
	 * @param {number} [options.saccadeAmplitude=1.0] - Global scale multiplier for eye saccade amplitude.
	 * @param {number} [options.headMotionScale=1.0] - Global scale multiplier for conversational head nod/tilt micro-motion.
	 * @param {?Object3D} [options.headBone=null] - Optional explicit head bone override for ARKit rigs.
	 * @param {?Object} [options.blendshapeMap=null] - Optional mapping from canonical ARKit blendshape names to custom morph target names or indices.
	 */
	constructor( target, options = {} ) {

		/**
		 * Target character rig, mesh, or object hierarchy.
		 *
		 * @type {?Object}
		 */
		this.target = target || null;

		/**
		 * Auto-detected target backend mode (`'stylized'`, `'arkit'`, or `'none'`).
		 *
		 * @type {string}
		 */
		this.mode = 'none';

		/**
		 * Deterministic seed for eye saccades and head micro-motion.
		 *
		 * @type {number|string}
		 * @default 42
		 */
		this.seed = options.seed !== undefined ? options.seed : 42;

		/**
		 * Maximum jaw opening angle in radians for stylized character rigs.
		 *
		 * @type {number}
		 * @default 0.38
		 */
		this.maxJawAngle = options.maxJawAngle !== undefined ? options.maxJawAngle : 0.38;

		/**
		 * Eye saccade amplitude multiplier.
		 *
		 * @type {number}
		 * @default 1.0
		 */
		this.saccadeAmplitude = options.saccadeAmplitude !== undefined ? options.saccadeAmplitude : 1.0;

		/**
		 * Head micro-motion amplitude multiplier.
		 *
		 * @type {number}
		 * @default 1.0
		 */
		this.headMotionScale = options.headMotionScale !== undefined ? options.headMotionScale : 1.0;

		/**
		 * Active emotion weights map (`{ [emotionName]: weight }`).
		 *
		 * @type {Object<string, number>}
		 */
		this.emotionWeights = { neutral: 1.0 };

		/**
		 * Collected morph-target meshes when operating in `'arkit'` mode.
		 *
		 * @type {Array<Object3D>}
		 */
		this.morphMeshes = [];

		this._morphBindings = [];
		this._manualChannels = Object.create( null );
		this._stylizedBind = null;
		this._headBone = options.headBone || null;
		this._headBindEuler = null;
		this._blendshapeMap = options.blendshapeMap || null;

		this._initTarget( target );

	}

	_initTarget( target ) {

		if ( ! target ) {

			this.mode = 'none';
			return;

		}

		// Mode (b): Rusty3JS StylizedCharacterBuilder procedural character rig
		if ( target.face && typeof target.setExpression === 'function' ) {

			this.mode = 'stylized';

			const face = target.face;
			const jawBone = ( target.bones && target.bones.jaw ) || face.jawPivot || null;
			const headBone = this._headBone || ( target.bones && target.bones.head ) || null;
			const mouthMesh = jawBone && typeof jawBone.getObjectByName === 'function'
				? jawBone.getObjectByName( 'MouthMesh' )
				: null;

			const pupilDepth = face.pupilL ? Math.abs( face.pupilL.position.z ) : 0.017;
			const fallbackHeight = typeof target.height === 'number' && target.height > 0 ? target.height : 1.72;
			const browRange = Math.max( 0.008, pupilDepth > 1e-4 ? pupilDepth * 1.85 : fallbackHeight * 0.018 );
			const pupilRangeX = Math.max( 0.002, pupilDepth * 0.42 );
			const pupilRangeY = Math.max( 0.002, pupilDepth * 0.34 );

			this._headBone = headBone;
			this._headBindEuler = headBone ? headBone.rotation.clone() : null;

			this._stylizedBind = {
				face,
				jawBone,
				mouthMesh,
				browLPos: face.browL ? face.browL.position.clone() : new Vector3(),
				browRPos: face.browR ? face.browR.position.clone() : new Vector3(),
				browLRotZ: face.browL ? face.browL.rotation.z : 0,
				browRRotZ: face.browR ? face.browR.rotation.z : 0,
				lidLOpenRotX: face.lidL ? face.lidL.rotation.x : - 1.05,
				lidROpenRotX: face.lidR ? face.lidR.rotation.x : - 1.05,
				lidClosedRotX: 0.04,
				pupilLPos: face.pupilL ? face.pupilL.position.clone() : new Vector3(),
				pupilRPos: face.pupilR ? face.pupilR.position.clone() : new Vector3(),
				jawRotX: jawBone ? jawBone.rotation.x : 0,
				mouthPos: mouthMesh ? mouthMesh.position.clone() : null,
				mouthScale: mouthMesh ? mouthMesh.scale.clone() : null,
				mouthRotZ: mouthMesh ? mouthMesh.rotation.z : 0,
				browRange,
				pupilRangeX,
				pupilRangeY
			};

			return;

		}

		// Mode (a): ARKit morph-target Mesh/SkinnedMesh or Object3D/Group hierarchy
		const collected = [];
		const seen = new Set();

		const inspect = ( obj ) => {

			if ( ! obj || seen.has( obj ) ) return;
			seen.add( obj );

			if ( Array.isArray( obj.morphTargetInfluences ) && obj.morphTargetDictionary && typeof obj.morphTargetDictionary === 'object' ) {

				collected.push( obj );

			}

			if ( ! this._headBone && obj.isBone && /^(mixamorig:?|cc_base_)?head$/i.test( obj.name || '' ) ) {

				this._headBone = obj;

			}

		};

		if ( typeof target.traverse === 'function' ) {

			target.traverse( inspect );

		} else {

			inspect( target );

		}

		if ( this._headBone ) {

			this._headBindEuler = this._headBone.rotation.clone();

		}

		if ( collected.length > 0 ) {

			this.mode = 'arkit';
			this.morphMeshes = collected;

			for ( let i = 0; i < collected.length; i ++ ) {

				this._morphBindings.push( _buildMeshBinding( collected[ i ], this._blendshapeMap ) );

			}

		}

	}

	/**
	 * Sets a single target facial emotion with optional blend weight.
	 *
	 * @param {string} emotionName - Key from {@link FACIAL_EMOTIONS}.
	 * @param {number} [weight=1.0] - Emotion blend weight in `[0, 1]`.
	 * @return {FacialRig} A reference to this rig.
	 */
	setEmotion( emotionName, weight = 1.0 ) {

		if ( ! Object.prototype.hasOwnProperty.call( FACIAL_EMOTIONS, emotionName ) ) {

			throw new Error( `FacialRig: Unknown emotion "${ emotionName }".` );

		}

		const w = MathUtils.clamp( Number.isFinite( weight ) ? weight : 1.0, 0, 1 );
		this.emotionWeights = {};
		this.emotionWeights[ emotionName ] = w;

		return this;

	}

	/**
	 * Sets multiple weighted facial emotions simultaneously (e.g. `{ happy: 0.6, surprised: 0.3 }`).
	 *
	 * @param {Object<string, number>} weights - Map of emotion names from {@link FACIAL_EMOTIONS} to weights in `[0, 1]`.
	 * @return {FacialRig} A reference to this rig.
	 */
	setEmotionWeights( weights ) {

		if ( ! weights || typeof weights !== 'object' ) {

			this.emotionWeights = { neutral: 1.0 };
			return this;

		}

		const next = {};
		const keys = Object.keys( weights );
		let hasAny = false;

		for ( let i = 0; i < keys.length; i ++ ) {

			const name = keys[ i ];

			if ( ! Object.prototype.hasOwnProperty.call( FACIAL_EMOTIONS, name ) ) {

				throw new Error( `FacialRig: Unknown emotion "${ name }".` );

			}

			const raw = weights[ name ];
			const w = MathUtils.clamp( Number.isFinite( raw ) ? raw : 0, 0, 1 );

			if ( w > 0 ) {

				next[ name ] = w;
				hasAny = true;

			}

		}

		this.emotionWeights = hasAny ? next : { neutral: 1.0 };

		return this;

	}

	/**
	 * Sets a direct manual override for a facial performance channel.
	 * Pass `null` or `undefined` as `value` to clear the override for that channel.
	 *
	 * Supported channels: `jawOpen`, `blinkL`, `blinkR`, `browUpL`, `browUpR`, `browFurrow`,
	 * `smile`, `frown`, `eyeLookX`, `eyeLookY`, `headNod`, `headTilt`.
	 *
	 * @param {string} channel - Manual channel name.
	 * @param {?number} value - Target channel value (clamped to channel range), or `null` to clear.
	 * @return {FacialRig} A reference to this rig.
	 */
	setManualChannel( channel, value ) {

		const spec = _MANUAL_CHANNEL_SPECS[ channel ];

		if ( ! spec ) {

			throw new Error( `FacialRig: Unknown manual channel "${ channel }".` );

		}

		if ( value === null || value === undefined ) {

			delete this._manualChannels[ channel ];
			return this;

		}

		const safeVal = Number.isFinite( value ) ? MathUtils.clamp( value, spec.min, spec.max ) : 0;
		this._manualChannels[ channel ] = safeVal;

		return this;

	}

	/**
	 * Clears a single manual channel override.
	 *
	 * @param {string} channel - Manual channel name to release.
	 * @return {FacialRig} A reference to this rig.
	 */
	clearManualChannel( channel ) {

		delete this._manualChannels[ channel ];
		return this;

	}

	/**
	 * Clears all manual channel overrides.
	 *
	 * @return {FacialRig} A reference to this rig.
	 */
	clearManualChannels() {

		this._manualChannels = Object.create( null );
		return this;

	}

	/**
	 * Evaluates pure-time deterministic eye micro-saccades with realistic fixation holds
	 * and rapid ballistic darts. Zero temporal state; random-access scrubbing is bit-for-bit identical.
	 *
	 * @param {number} time - Timeline timestamp in seconds.
	 * @param {number|string} [seed=this.seed] - Deterministic seed.
	 * @return {{ eyeLookX: number, eyeLookY: number, fixationIndex: number, inSaccade: boolean }} Evaluated gaze offsets in `[-1, 1]`.
	 */
	evaluateEyeSaccades( time, seed = this.seed ) {

		const t = Number.isFinite( time ) ? time : 0;
		const seedInt = _hashSeed( seed );
		const approxSlot = Math.floor( t / _SACCADE_SLOT_DURATION );

		// Locate exact active fixation cell [tStart, tEnd) in O(1)
		let cell = approxSlot;
		let tStart = _saccadeBoundary( cell, seedInt );

		if ( t < tStart ) {

			cell -= 1;
			tStart = _saccadeBoundary( cell, seedInt );

		} else {

			const tNext = _saccadeBoundary( cell + 1, seedInt );

			if ( t >= tNext ) {

				cell += 1;
				tStart = tNext;

			}

		}

		const tEnd = _saccadeBoundary( cell + 1, seedInt );
		const cellDur = Math.max( 1e-4, tEnd - tStart );
		const dartDur = Math.min( _SACCADE_DART_DURATION, cellDur * 0.35 );
		const localT = t - tStart;

		_saccadeFixationTarget( cell - 1, seedInt, _saccadePrev );
		_saccadeFixationTarget( cell, seedInt, _saccadeCurr );

		const inSaccade = localT < dartDur;
		let gx = _saccadeCurr.x;
		let gy = _saccadeCurr.y;

		if ( inSaccade ) {

			const u = _quinticStep( localT / dartDur );
			gx = _saccadePrev.x + ( _saccadeCurr.x - _saccadePrev.x ) * u;
			gy = _saccadePrev.y + ( _saccadeCurr.y - _saccadePrev.y ) * u;

		}

		// Subtle physiological micro-drift during fixation holds
		const p1 = _hashIntToUnit( 17, seedInt, 503 ) * _TWO_PI;
		const p2 = _hashIntToUnit( 31, seedInt, 601 ) * _TWO_PI;
		const driftX = 0.014 * Math.sin( t * 1.13 + p1 ) + 0.008 * Math.sin( t * 2.47 + p2 );
		const driftY = 0.010 * Math.sin( t * 0.89 + p2 ) + 0.006 * Math.sin( t * 1.93 + p1 );

		const amp = Math.max( 0, this.saccadeAmplitude );
		const eyeLookX = MathUtils.clamp( ( gx + driftX ) * amp, - 1, 1 );
		const eyeLookY = MathUtils.clamp( ( gy + driftY ) * amp, - 1, 1 );

		return {
			eyeLookX,
			eyeLookY,
			fixationIndex: cell,
			inSaccade
		};

	}

	_evaluateBlendedEmotions() {

		const out = {
			jawOpen: 0,
			blinkL: 0,
			blinkR: 0,
			browUpL: 0,
			browUpR: 0,
			browFurrow: 0,
			browInnerUp: 0,
			smile: 0,
			frown: 0,
			smirk: 0,
			squint: 0,
			eyeWide: 0,
			noseSneer: 0,
			mouthPucker: 0,
			lipRound: 0,
			lipWide: 0,
			eyeLookX: 0,
			eyeLookY: 0,
			headNod: 0,
			headTilt: 0,
			dominantEmotion: 'neutral',
			dominantWeight: 0,
			stylizedBase: 'neutral'
		};

		const keys = Object.keys( this.emotionWeights );
		let nonNeutralSum = 0;

		for ( let i = 0; i < keys.length; i ++ ) {

			const name = keys[ i ];
			const w = this.emotionWeights[ name ];

			if ( name !== 'neutral' && w > 0 ) {

				nonNeutralSum += w;

			}

		}

		const normScale = nonNeutralSum > 1.0 ? ( 1.0 / nonNeutralSum ) : 1.0;

		for ( let i = 0; i < keys.length; i ++ ) {

			const name = keys[ i ];
			const rawW = this.emotionWeights[ name ];

			if ( rawW <= 0 || name === 'neutral' ) continue;

			const w = rawW * normScale;
			const e = FACIAL_EMOTIONS[ name ];

			if ( ! e ) continue;

			if ( w > out.dominantWeight ) {

				out.dominantWeight = w;
				out.dominantEmotion = name;
				out.stylizedBase = e.stylizedBase;

			}

			out.jawOpen += e.jawOpen * w;
			out.blinkL += e.blinkL * w;
			out.blinkR += e.blinkR * w;
			out.browUpL += e.browUpL * w;
			out.browUpR += e.browUpR * w;
			out.browFurrow += e.browFurrow * w;
			out.browInnerUp += e.browInnerUp * w;
			out.smile += e.smile * w;
			out.frown += e.frown * w;
			out.smirk += e.smirk * w;
			out.squint += e.squint * w;
			out.eyeWide += e.eyeWide * w;
			out.noseSneer += e.noseSneer * w;
			out.mouthPucker += e.mouthPucker * w;
			out.lipRound += e.lipRound * w;
			out.lipWide += e.lipWide * w;
			out.eyeLookX += e.eyeLookX * w;
			out.eyeLookY += e.eyeLookY * w;
			out.headNod += e.headNod * w;
			out.headTilt += e.headTilt * w;

		}

		return out;

	}

	/**
	 * Pure-time evaluation of the complete facial performance: emotion blend, optional
	 * `LipSyncTrack` speech visemes, optional `AutoBlink`, optional `IdleBreathing`,
	 * deterministic eye saccades, subtle conversational head nod/tilt, and manual overrides.
	 * Applies results directly to the bound ARKit morph meshes or `StylizedCharacterBuilder` rig.
	 *
	 * @param {number} time - Timeline timestamp in seconds.
	 * @param {Object} [options={}] - Evaluation layer options.
	 * @param {?Object} [options.lipSyncTrack=null] - Optional `LipSyncTrack` instance (or object with `.evaluate(time)`).
	 * @param {?Object} [options.autoBlink=null] - Optional `AutoBlink` instance (or object with `.evaluate(time)`).
	 * @param {?Object} [options.idleBreathing=null] - Optional `IdleBreathing` instance (or object with `.evaluate(time)`).
	 * @param {boolean} [options.saccades=true] - Enable deterministic eye micro-saccades.
	 * @param {boolean} [options.headMicroMotion=true] - Enable subtle deterministic head nod/tilt micro-motion.
	 * @return {Object} Snapshot of all evaluated facial channels and sub-evaluator outputs.
	 */
	evaluate( time, options = {} ) {

		const t = Number.isFinite( time ) ? time : 0;
		const lipSyncTrack = options.lipSyncTrack || null;
		const autoBlink = options.autoBlink || null;
		const idleBreathing = options.idleBreathing || null;
		const saccadesEnabled = options.saccades !== undefined ? options.saccades : true;
		const headMicroMotionEnabled = options.headMicroMotion !== undefined ? options.headMicroMotion : true;

		// 1. Blended emotion baseline
		const ch = this._evaluateBlendedEmotions();

		// 2. LipSyncTrack visemes & mouth shaping
		let lipSyncState = null;
		let speechActivity = 0;

		if ( lipSyncTrack && typeof lipSyncTrack.evaluate === 'function' ) {

			lipSyncState = lipSyncTrack.evaluate( t );
			ch.jawOpen = _screenBlend( ch.jawOpen, lipSyncState.jawOpen || 0 );
			ch.lipRound = _screenBlend( ch.lipRound, lipSyncState.lipRound || 0 );
			ch.lipWide = _screenBlend( ch.lipWide, lipSyncState.lipWide || 0 );
			const sil = lipSyncState.visemes && typeof lipSyncState.visemes.sil === 'number'
				? lipSyncState.visemes.sil
				: 1.0;
			speechActivity = MathUtils.clamp( 1.0 - sil, 0, 1 );

		}

		// 3. AutoBlink eyelid closure
		let blinkValue = 0;

		if ( autoBlink && typeof autoBlink.evaluate === 'function' ) {

			blinkValue = MathUtils.clamp( autoBlink.evaluate( t ), 0, 1 );
			ch.blinkL = _screenBlend( ch.blinkL, blinkValue );
			ch.blinkR = _screenBlend( ch.blinkR, blinkValue );

		}

		// 4. IdleBreathing subtle head cadence
		let breathingState = null;

		if ( idleBreathing && typeof idleBreathing.evaluate === 'function' ) {

			breathingState = idleBreathing.evaluate( t );
			ch.headNod += breathingState.headNod || 0;

		}

		// 5. Pure-time deterministic eye saccades
		let saccadeState = null;

		if ( saccadesEnabled ) {

			saccadeState = this.evaluateEyeSaccades( t, this.seed );
			ch.eyeLookX = MathUtils.clamp( ch.eyeLookX + saccadeState.eyeLookX, - 1, 1 );
			ch.eyeLookY = MathUtils.clamp( ch.eyeLookY + saccadeState.eyeLookY, - 1, 1 );

		}

		// 6. Subtle deterministic conversational head nod & tilt micro-motion
		if ( headMicroMotionEnabled ) {

			const seedInt = _hashSeed( this.seed );
			const scale = Math.max( 0, this.headMotionScale );
			const idleNod = ( _smoothNoise1D( t * 0.42, seedInt, 701 ) * 0.020 + Math.sin( t * 1.45 + 0.4 ) * 0.006 ) * scale;
			const idleTilt = ( _smoothNoise1D( t * 0.31, seedInt, 809 ) * 0.026 + Math.sin( t * 0.92 + 1.3 ) * 0.008 ) * scale;
			const speechNod = speechActivity * ( _smoothNoise1D( t * 2.1, seedInt, 907 ) * 0.032 + 0.012 * Math.sin( t * 5.2 ) ) * scale;
			const speechTilt = speechActivity * ( _smoothNoise1D( t * 1.4, seedInt, 991 ) * 0.022 ) * scale;

			ch.headNod += idleNod + speechNod;
			ch.headTilt += idleTilt + speechTilt;

		}

		// 7. Clamp combined channels cleanly
		ch.jawOpen = MathUtils.clamp( ch.jawOpen, 0, 1 );
		ch.blinkL = MathUtils.clamp( ch.blinkL, 0, 1 );
		ch.blinkR = MathUtils.clamp( ch.blinkR, 0, 1 );
		ch.browUpL = MathUtils.clamp( ch.browUpL, 0, 1 );
		ch.browUpR = MathUtils.clamp( ch.browUpR, 0, 1 );
		ch.browFurrow = MathUtils.clamp( ch.browFurrow, 0, 1 );
		ch.browInnerUp = MathUtils.clamp( ch.browInnerUp, 0, 1 );
		ch.smile = MathUtils.clamp( ch.smile, 0, 1 );
		ch.frown = MathUtils.clamp( ch.frown, 0, 1 );
		ch.smirk = MathUtils.clamp( ch.smirk, 0, 1 );
		ch.squint = MathUtils.clamp( ch.squint, 0, 1 );
		ch.eyeWide = MathUtils.clamp( ch.eyeWide, 0, 1 );
		ch.noseSneer = MathUtils.clamp( ch.noseSneer, 0, 1 );
		ch.mouthPucker = MathUtils.clamp( ch.mouthPucker, 0, 1 );
		ch.lipRound = MathUtils.clamp( ch.lipRound, 0, 1 );
		ch.lipWide = MathUtils.clamp( ch.lipWide, 0, 1 );
		ch.eyeLookX = MathUtils.clamp( ch.eyeLookX, - 1, 1 );
		ch.eyeLookY = MathUtils.clamp( ch.eyeLookY, - 1, 1 );
		ch.headNod = MathUtils.clamp( ch.headNod, - 1, 1 );
		ch.headTilt = MathUtils.clamp( ch.headTilt, - 1, 1 );

		// 8. Apply direct manual channel overrides
		const manualKeys = Object.keys( this._manualChannels );

		for ( let i = 0; i < manualKeys.length; i ++ ) {

			const k = manualKeys[ i ];
			ch[ k ] = this._manualChannels[ k ];

		}

		// 9. Apply to bound backend
		if ( this.mode === 'stylized' ) {

			this._applyToStylized( ch );

		} else if ( this.mode === 'arkit' ) {

			this._applyToARKit( ch, lipSyncState );

		}

		return {
			time: t,
			mode: this.mode,
			dominantEmotion: ch.dominantEmotion,
			jawOpen: ch.jawOpen,
			blinkL: ch.blinkL,
			blinkR: ch.blinkR,
			browUpL: ch.browUpL,
			browUpR: ch.browUpR,
			browFurrow: ch.browFurrow,
			browInnerUp: ch.browInnerUp,
			smile: ch.smile,
			frown: ch.frown,
			smirk: ch.smirk,
			squint: ch.squint,
			eyeWide: ch.eyeWide,
			noseSneer: ch.noseSneer,
			mouthPucker: ch.mouthPucker,
			lipRound: ch.lipRound,
			lipWide: ch.lipWide,
			eyeLookX: ch.eyeLookX,
			eyeLookY: ch.eyeLookY,
			headNod: ch.headNod,
			headTilt: ch.headTilt,
			blink: blinkValue,
			saccade: saccadeState,
			lipSync: lipSyncState,
			breathing: breathingState
		};

	}

	_applyToStylized( ch ) {

		const target = this.target;
		const bind = this._stylizedBind;

		if ( ! target || ! bind ) return;

		// Synchronize base StylizedCharacterBuilder expression & blink state
		target.setExpression( ch.stylizedBase, ch.dominantWeight );
		target.setBlink( ( ch.blinkL + ch.blinkR ) * 0.5 );

		const face = bind.face;

		// Independent left/right eyebrows + furrow tilt
		if ( face.browL ) {

			const offsetL = ( ch.browUpL * 0.95 + ch.browInnerUp * 0.25 - ch.browFurrow * 0.55 ) * bind.browRange;
			const tiltL = ( ch.browFurrow * 0.42 ) - ( ch.browInnerUp * 0.32 + ch.browUpL * 0.14 );
			face.browL.position.y = bind.browLPos.y + offsetL;
			face.browL.rotation.z = bind.browLRotZ + tiltL;

		}

		if ( face.browR ) {

			const offsetR = ( ch.browUpR * 0.95 + ch.browInnerUp * 0.25 - ch.browFurrow * 0.55 ) * bind.browRange;
			const tiltR = - ( ( ch.browFurrow * 0.42 ) - ( ch.browInnerUp * 0.32 + ch.browUpR * 0.14 ) );
			face.browR.position.y = bind.browRPos.y + offsetR;
			face.browR.rotation.z = bind.browRRotZ + tiltR;

		}

		// Independent left/right eyelids (blink + squint - eyeWide)
		if ( face.lidL ) {

			const lidL = MathUtils.clamp( ch.blinkL + ch.squint * 0.28 * ( 1 - ch.blinkL ) - ch.eyeWide * 0.22 * ( 1 - ch.blinkL ), - 0.25, 1 );
			face.lidL.rotation.x = MathUtils.lerp( bind.lidLOpenRotX, bind.lidClosedRotX, lidL );

		}

		if ( face.lidR ) {

			const lidR = MathUtils.clamp( ch.blinkR + ch.squint * 0.28 * ( 1 - ch.blinkR ) - ch.eyeWide * 0.22 * ( 1 - ch.blinkR ), - 0.25, 1 );
			face.lidR.rotation.x = MathUtils.lerp( bind.lidROpenRotX, bind.lidClosedRotX, lidR );

		}

		// Pupil eye saccades hugging the spherical sclera
		const shiftX = ch.eyeLookX * bind.pupilRangeX;
		const shiftY = ch.eyeLookY * bind.pupilRangeY;
		const zCurve = Math.sqrt( Math.max( 0.65, 1.0 - 0.16 * ( ch.eyeLookX * ch.eyeLookX + ch.eyeLookY * ch.eyeLookY ) ) );

		if ( face.pupilL ) {

			face.pupilL.position.set(
				bind.pupilLPos.x + shiftX,
				bind.pupilLPos.y + shiftY,
				bind.pupilLPos.z * zCurve
			);

		}

		if ( face.pupilR ) {

			face.pupilR.position.set(
				bind.pupilRPos.x + shiftX,
				bind.pupilRPos.y + shiftY,
				bind.pupilRPos.z * zCurve
			);

		}

		// Articulated jaw rotation
		if ( bind.jawBone ) {

			bind.jawBone.rotation.x = bind.jawRotX + ch.jawOpen * this.maxJawAngle;

		}

		// Stylized mouth shaping (smile/frown/smirk/viseme rounding & width)
		if ( bind.mouthMesh && bind.mouthPos && bind.mouthScale ) {

			const scaleX = MathUtils.clamp(
				1.0 + ch.smile * 0.34 + ch.lipWide * 0.28 + ch.smirk * 0.14 - ch.lipRound * 0.34 - ch.mouthPucker * 0.38 - ch.frown * 0.16,
				0.45,
				1.65
			);
			const scaleY = MathUtils.clamp(
				1.0 + ch.jawOpen * 0.85 + ch.smile * 0.18 + ch.lipRound * 0.45 - ch.frown * 0.22 - ch.mouthPucker * 0.10,
				0.50,
				2.20
			);
			bind.mouthMesh.scale.set(
				bind.mouthScale.x * scaleX,
				bind.mouthScale.y * scaleY,
				bind.mouthScale.z
			);
			bind.mouthMesh.position.x = bind.mouthPos.x + ch.smirk * bind.browRange * 0.35;
			bind.mouthMesh.position.y = bind.mouthPos.y + ( ch.smile * 0.35 - ch.frown * 0.40 - ch.jawOpen * 0.20 ) * bind.browRange * 0.45;
			bind.mouthMesh.rotation.z = bind.mouthRotZ + ch.smirk * 0.18;

		}

		// Head conversational nod & tilt
		if ( this._headBone && this._headBindEuler ) {

			this._headBone.rotation.x = this._headBindEuler.x + ch.headNod;
			this._headBone.rotation.z = this._headBindEuler.z + ch.headTilt;

		}

	}

	_applyToARKit( ch, lipSyncState ) {

		const lipVisemes = lipSyncState && lipSyncState.visemes ? lipSyncState.visemes : null;
		const visPP = lipVisemes ? ( lipVisemes.PP || 0 ) : 0;
		const visFF = lipVisemes ? ( lipVisemes.FF || 0 ) : 0;
		const visAA = lipVisemes ? ( lipVisemes.aa || 0 ) : 0;

		const lookOutL = Math.max( 0, ch.eyeLookX );
		const lookInR = Math.max( 0, ch.eyeLookX );
		const lookInL = Math.max( 0, - ch.eyeLookX );
		const lookOutR = Math.max( 0, - ch.eyeLookX );
		const lookUp = Math.max( 0, ch.eyeLookY );
		const lookDown = Math.max( 0, - ch.eyeLookY );

		const browInnerUp = MathUtils.clamp( Math.max( ch.browInnerUp, ( ch.browUpL + ch.browUpR ) * 0.45 ), 0, 1 );
		const browDownL = MathUtils.clamp( ch.browFurrow * ( 1.0 - ch.browUpL * 0.65 ), 0, 1 );
		const browDownR = MathUtils.clamp( ch.browFurrow * ( 1.0 - ch.browUpR * 0.65 ), 0, 1 );
		const smileL = MathUtils.clamp( ch.smile + ch.smirk * 0.75, 0, 1 );
		const smileR = MathUtils.clamp( ch.smile + ch.smirk * 0.15, 0, 1 );
		const cheekSquint = MathUtils.clamp( ch.squint * 0.70 + ch.smile * 0.35, 0, 1 );
		const mouthFunnel = MathUtils.clamp( ch.lipRound * 0.85, 0, 1 );
		const mouthPucker = MathUtils.clamp( Math.max( ch.mouthPucker, ch.lipRound * 0.65 ), 0, 1 );
		const mouthStretch = MathUtils.clamp( ch.lipWide * 0.85, 0, 1 );
		const mouthClose = MathUtils.clamp( visPP * 0.85, 0, 1 );
		const mouthPress = MathUtils.clamp( visPP * 0.60, 0, 1 );
		const mouthRollLower = MathUtils.clamp( visFF * 0.75, 0, 1 );
		const mouthUpperUp = MathUtils.clamp( visFF * 0.35 + ch.noseSneer * 0.30, 0, 1 );
		const mouthLowerDown = MathUtils.clamp( ch.jawOpen * 0.45 + visAA * 0.35, 0, 1 );

		for ( let m = 0; m < this._morphBindings.length; m ++ ) {

			const binding = this._morphBindings[ m ];
			const influences = binding.mesh.morphTargetInfluences;
			const indices = binding.controlledIndices;

			// Zero all controlled indices for clean random-access scrubbing
			for ( let i = 0; i < indices.length; i ++ ) {

				const idx = indices[ i ];

				if ( idx >= 0 && idx < influences.length ) {

					influences[ idx ] = 0;

				}

			}

			// Eyes
			_setMorphWeight( binding, 'eyeBlinkLeft', ch.blinkL );
			_setMorphWeight( binding, 'eyeBlinkRight', ch.blinkR );
			_setMorphWeight( binding, 'eyeWideLeft', ch.eyeWide * ( 1.0 - ch.blinkL ) );
			_setMorphWeight( binding, 'eyeWideRight', ch.eyeWide * ( 1.0 - ch.blinkR ) );
			_setMorphWeight( binding, 'eyeSquintLeft', ch.squint * ( 1.0 - ch.blinkL * 0.5 ) );
			_setMorphWeight( binding, 'eyeSquintRight', ch.squint * ( 1.0 - ch.blinkR * 0.5 ) );
			_setMorphWeight( binding, 'eyeLookOutLeft', lookOutL );
			_setMorphWeight( binding, 'eyeLookInRight', lookInR );
			_setMorphWeight( binding, 'eyeLookInLeft', lookInL );
			_setMorphWeight( binding, 'eyeLookOutRight', lookOutR );
			_setMorphWeight( binding, 'eyeLookUpLeft', lookUp );
			_setMorphWeight( binding, 'eyeLookUpRight', lookUp );
			_setMorphWeight( binding, 'eyeLookDownLeft', lookDown );
			_setMorphWeight( binding, 'eyeLookDownRight', lookDown );

			// Jaw
			_setMorphWeight( binding, 'jawOpen', ch.jawOpen );

			// Brows
			_setMorphWeight( binding, 'browOuterUpLeft', ch.browUpL );
			_setMorphWeight( binding, 'browOuterUpRight', ch.browUpR );
			_setMorphWeight( binding, 'browInnerUp', browInnerUp );
			_setMorphWeight( binding, 'browDownLeft', browDownL );
			_setMorphWeight( binding, 'browDownRight', browDownR );

			// Mouth, Cheeks & Nose
			_setMorphWeight( binding, 'mouthSmileLeft', smileL );
			_setMorphWeight( binding, 'mouthSmileRight', smileR );
			_setMorphWeight( binding, 'mouthFrownLeft', ch.frown );
			_setMorphWeight( binding, 'mouthFrownRight', ch.frown );
			_setMorphWeight( binding, 'mouthDimpleLeft', MathUtils.clamp( ch.smile * 0.35 + ch.smirk * 0.30, 0, 1 ) );
			_setMorphWeight( binding, 'mouthDimpleRight', MathUtils.clamp( ch.smile * 0.35, 0, 1 ) );
			_setMorphWeight( binding, 'mouthFunnel', mouthFunnel );
			_setMorphWeight( binding, 'mouthPucker', mouthPucker );
			_setMorphWeight( binding, 'mouthStretchLeft', mouthStretch );
			_setMorphWeight( binding, 'mouthStretchRight', mouthStretch );
			_setMorphWeight( binding, 'mouthClose', mouthClose );
			_setMorphWeight( binding, 'mouthPressLeft', mouthPress );
			_setMorphWeight( binding, 'mouthPressRight', mouthPress );
			_setMorphWeight( binding, 'mouthRollLower', mouthRollLower );
			_setMorphWeight( binding, 'mouthUpperUpLeft', mouthUpperUp );
			_setMorphWeight( binding, 'mouthUpperUpRight', mouthUpperUp );
			_setMorphWeight( binding, 'mouthLowerDownLeft', mouthLowerDown );
			_setMorphWeight( binding, 'mouthLowerDownRight', mouthLowerDown );
			_setMorphWeight( binding, 'cheekSquintLeft', cheekSquint );
			_setMorphWeight( binding, 'cheekSquintRight', cheekSquint );
			_setMorphWeight( binding, 'noseSneerLeft', ch.noseSneer );
			_setMorphWeight( binding, 'noseSneerRight', ch.noseSneer );

			// Direct Oculus viseme blendshapes if also present on mesh
			if ( lipVisemes ) {

				for ( let i = 0; i < _VISEME_CODES.length; i ++ ) {

					const code = _VISEME_CODES[ i ];
					const idx = binding.visemeIndices[ code ];

					if ( idx !== undefined && idx >= 0 && idx < influences.length ) {

						influences[ idx ] = MathUtils.clamp( lipVisemes[ code ] || 0, 0, 1 );

					}

				}

			}

		}

		// Optional head bone nod & tilt for skinned ARKit characters
		if ( this._headBone && this._headBindEuler ) {

			this._headBone.rotation.x = this._headBindEuler.x + ch.headNod;
			this._headBone.rotation.z = this._headBindEuler.z + ch.headTilt;

		}

	}

	/**
	 * Resets all emotions, manual channel overrides, morph target weights, and stylized
	 * face/head/pupil transforms cleanly back to neutral bind pose.
	 *
	 * @return {FacialRig} A reference to this rig.
	 */
	reset() {

		this.emotionWeights = { neutral: 1.0 };
		this._manualChannels = Object.create( null );

		if ( this.mode === 'stylized' && this.target && this._stylizedBind ) {

			const bind = this._stylizedBind;
			const face = bind.face;

			this.target.setExpression( 'neutral', 0 );
			this.target.setBlink( 0 );

			if ( face.browL ) {

				face.browL.position.copy( bind.browLPos );
				face.browL.rotation.z = bind.browLRotZ;

			}

			if ( face.browR ) {

				face.browR.position.copy( bind.browRPos );
				face.browR.rotation.z = bind.browRRotZ;

			}

			if ( face.lidL ) {

				face.lidL.rotation.x = bind.lidLOpenRotX;

			}

			if ( face.lidR ) {

				face.lidR.rotation.x = bind.lidROpenRotX;

			}

			if ( face.pupilL ) {

				face.pupilL.position.copy( bind.pupilLPos );

			}

			if ( face.pupilR ) {

				face.pupilR.position.copy( bind.pupilRPos );

			}

			if ( bind.jawBone ) {

				bind.jawBone.rotation.x = bind.jawRotX;

			}

			if ( bind.mouthMesh && bind.mouthPos && bind.mouthScale ) {

				bind.mouthMesh.position.copy( bind.mouthPos );
				bind.mouthMesh.scale.copy( bind.mouthScale );
				bind.mouthMesh.rotation.z = bind.mouthRotZ;

			}

		} else if ( this.mode === 'arkit' ) {

			for ( let m = 0; m < this._morphBindings.length; m ++ ) {

				const binding = this._morphBindings[ m ];
				const influences = binding.mesh.morphTargetInfluences;
				const indices = binding.controlledIndices;

				for ( let i = 0; i < indices.length; i ++ ) {

					const idx = indices[ i ];

					if ( idx >= 0 && idx < influences.length ) {

						influences[ idx ] = 0;

					}

				}

			}

		}

		if ( this._headBone && this._headBindEuler ) {

			this._headBone.rotation.copy( this._headBindEuler );

		}

		return this;

	}

	/**
	 * Static helper for evaluating deterministic eye saccades without constructing a `FacialRig`.
	 *
	 * @param {number} time - Timeline timestamp in seconds.
	 * @param {number|string} [seed=42] - Deterministic seed.
	 * @return {{ eyeLookX: number, eyeLookY: number, fixationIndex: number, inSaccade: boolean }} Evaluated gaze offsets in `[-1, 1]`.
	 */
	static evaluateEyeSaccades( time, seed = 42 ) {

		return FacialRig.prototype.evaluateEyeSaccades.call( { seed, saccadeAmplitude: 1.0 }, time, seed );

	}

}

export {
	FACIAL_EMOTIONS,
	ARKIT_BLENDSHAPES,
	FacialRig
};
