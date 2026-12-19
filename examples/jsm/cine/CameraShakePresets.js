import {
	Euler,
	Quaternion,
	Vector3
} from 'three';

const _TWO_PI = Math.PI * 2;
const _GOLDEN_RATIO = 1.61803398875;

const _baseScratch = {
	position: /*@__PURE__*/ new Vector3(),
	rotation: /*@__PURE__*/ new Euler( 0, 0, 0, 'YXZ' )
};
const _traumaScratch = {
	position: /*@__PURE__*/ new Vector3(),
	rotation: /*@__PURE__*/ new Euler( 0, 0, 0, 'YXZ' )
};
const _basePos = /*@__PURE__*/ new Vector3();
const _baseQuat = /*@__PURE__*/ new Quaternion();
const _localOffset = /*@__PURE__*/ new Vector3();
const _shakeQuat = /*@__PURE__*/ new Quaternion();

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

function _hash1D( i, seed ) {

	let h = ( Math.imul( i | 0, 0x27D4EB2D ) ^ Math.imul( seed | 0, 0x165667B1 ) ) | 0;
	h = Math.imul( h ^ ( h >>> 15 ), 0x85EBCA6B );
	h = Math.imul( h ^ ( h >>> 13 ), 0xC2B2AE35 );
	h = ( h ^ ( h >>> 16 ) ) >>> 0;

	return ( h / 2147483647.5 ) - 1.0;

}

function _smoothNoise1D( x, seed ) {

	const i0 = Math.floor( x );
	const f = x - i0;
	// C2-continuous quintic Hermite curve for smooth sub-frame motion blur derivatives
	const u = f * f * f * ( f * ( f * 6.0 - 15.0 ) + 10.0 );
	const v0 = _hash1D( i0, seed );
	const v1 = _hash1D( i0 + 1, seed );

	return v0 + ( v1 - v0 ) * u;

}

function _fbm1D( x, octaves, lacunarity, persistence, seed ) {

	let sum = 0.0;
	let amp = 1.0;
	let freq = 1.0;
	let norm = 0.0;

	for ( let o = 0; o < octaves; o ++ ) {

		sum += amp * _smoothNoise1D( x * freq, ( seed + o * 1013 ) | 0 );
		norm += amp;
		amp *= persistence;
		freq *= lacunarity;

	}

	return norm > 0 ? ( sum / norm ) : 0.0;

}

function _evaluateAxisChannel( time, frequency, octaves, lacunarity, persistence, harmonicWeight, harmonicFreq, seed ) {

	const fbm = _fbm1D( time * frequency, octaves, lacunarity, persistence, seed );

	if ( harmonicWeight <= 0 || harmonicFreq <= 0 ) {

		return fbm;

	}

	const phase1 = _hash1D( 19, seed ) * Math.PI;
	const phase2 = _hash1D( 43, ( seed + 3571 ) | 0 ) * Math.PI;
	const harmonic = 0.72 * Math.sin( _TWO_PI * harmonicFreq * time + phase1 ) +
		0.28 * Math.sin( _TWO_PI * harmonicFreq * _GOLDEN_RATIO * time + phase2 );

	return ( 1.0 - harmonicWeight ) * fbm + harmonicWeight * harmonic;

}

/**
 * Deeply frozen library of 7 physically motivated cinema camera shake presets.
 *
 * All presets are pure-time deterministic and C2-smooth for clean compatibility with
 * random-access timeline scrubbing and `OfflineAccumulator` sub-frame motion blur.
 *
 * @constant
 * @type {Readonly<Object>}
 */
const CAMERA_SHAKE_PRESETS = _deepFreeze( {
	HANDHELD_DOC: {
		name: 'HANDHELD_DOC',
		description: 'Organic shoulder-mount documentary handheld drift with gentle operator respiration.',
		frequency: 1.4,
		octaves: 3,
		lacunarity: 2.05,
		persistence: 0.48,
		harmonicWeight: 0.22,
		harmonicFreq: 0.28,
		positionAmplitude: { x: 0.018, y: 0.022, z: 0.010 },
		rotationAmplitude: { x: 0.008, y: 0.010, z: 0.007 }
	},
	BREATHING_SUBTLE: {
		name: 'BREATHING_SUBTLE',
		description: 'Subtle calm operator breathing float for intimate close-ups and contemplative shots.',
		frequency: 0.45,
		octaves: 2,
		lacunarity: 1.9,
		persistence: 0.40,
		harmonicWeight: 0.65,
		harmonicFreq: 0.22,
		positionAmplitude: { x: 0.003, y: 0.007, z: 0.002 },
		rotationAmplitude: { x: 0.0025, y: 0.0018, z: 0.0015 }
	},
	TELEPHOTO_DRIFT: {
		name: 'TELEPHOTO_DRIFT',
		description: 'Long-lens rotational hand-steadying wander and fine micro-tremor.',
		frequency: 1.9,
		octaves: 4,
		lacunarity: 2.15,
		persistence: 0.52,
		harmonicWeight: 0.30,
		harmonicFreq: 0.35,
		positionAmplitude: { x: 0.004, y: 0.005, z: 0.002 },
		rotationAmplitude: { x: 0.014, y: 0.016, z: 0.005 }
	},
	ACTION_IMPACT: {
		name: 'ACTION_IMPACT',
		description: 'High-energy punchy physical hit jolt ideal for trauma impact events.',
		frequency: 14.0,
		octaves: 4,
		lacunarity: 2.15,
		persistence: 0.60,
		harmonicWeight: 0.25,
		harmonicFreq: 8.5,
		positionAmplitude: { x: 0.075, y: 0.090, z: 0.065 },
		rotationAmplitude: { x: 0.055, y: 0.042, z: 0.068 }
	},
	EXPLOSION_SHOCKWAVE: {
		name: 'EXPLOSION_SHOCKWAVE',
		description: 'Concussive heavy blast wave with violent rotational whip and translational heave.',
		frequency: 10.5,
		octaves: 5,
		lacunarity: 2.25,
		persistence: 0.65,
		harmonicWeight: 0.35,
		harmonicFreq: 4.2,
		positionAmplitude: { x: 0.160, y: 0.200, z: 0.180 },
		rotationAmplitude: { x: 0.095, y: 0.075, z: 0.120 }
	},
	VEHICLE_VIBRATION: {
		name: 'VEHICLE_VIBRATION',
		description: 'Periodic engine chassis hum layered over road suspension rumble.',
		frequency: 7.5,
		octaves: 3,
		lacunarity: 2.1,
		persistence: 0.50,
		harmonicWeight: 0.55,
		harmonicFreq: 22.0,
		positionAmplitude: { x: 0.008, y: 0.016, z: 0.006 },
		rotationAmplitude: { x: 0.006, y: 0.004, z: 0.007 }
	},
	EARTHQUAKE: {
		name: 'EARTHQUAKE',
		description: 'Sustained low-frequency seismic shear and multi-octave ground rumble.',
		frequency: 5.8,
		octaves: 5,
		lacunarity: 2.1,
		persistence: 0.62,
		harmonicWeight: 0.40,
		harmonicFreq: 2.6,
		positionAmplitude: { x: 0.140, y: 0.110, z: 0.090 },
		rotationAmplitude: { x: 0.048, y: 0.036, z: 0.065 }
	}
} );

function _resolvePreset( presetOrName ) {

	if ( typeof presetOrName === 'string' ) {

		const found = CAMERA_SHAKE_PRESETS[ presetOrName ];

		if ( ! found ) {

			throw new Error( `CameraShakePresets: Unknown camera shake preset "${ presetOrName }".` );

		}

		return found;

	}

	if ( presetOrName && typeof presetOrName === 'object' ) {

		return presetOrName;

	}

	throw new Error( 'CameraShakePresets: Preset must be a valid preset name or configuration object.' );

}

/**
 * Pure-time deterministic evaluator for multi-octave smooth harmonic + value-noise
 * camera shake offsets.
 *
 * Reuses `target` when supplied (`target.position` and `target.rotation`) for zero GC churn.
 *
 * @param {string|Object} presetOrName - Key from {@link CAMERA_SHAKE_PRESETS} or custom preset object.
 * @param {number} time - Evaluation time in seconds.
 * @param {number} [intensity=1.0] - Global amplitude multiplier.
 * @param {number|string} [seed=42] - Deterministic PRNG seed.
 * @param {?{ position: Vector3, rotation: Euler }} [target=null] - Optional reusable output container.
 * @return {{ position: Vector3, rotation: Euler }} Camera-local translation (meters) and `'YXZ'` Euler rotation (radians).
 */
function evaluateShakeOffset( presetOrName, time, intensity = 1.0, seed = 42, target = null ) {

	const preset = _resolvePreset( presetOrName );

	const out = target || {
		position: new Vector3(),
		rotation: new Euler( 0, 0, 0, 'YXZ' )
	};

	if ( ! out.position || ! out.position.isVector3 ) {

		out.position = new Vector3();

	}

	if ( ! out.rotation || ! out.rotation.isEuler ) {

		out.rotation = new Euler( 0, 0, 0, 'YXZ' );

	}

	const t = Number.isFinite( time ) ? time : 0;
	const scale = Number.isFinite( intensity ) ? intensity : 0;

	if ( scale === 0 ) {

		out.position.set( 0, 0, 0 );
		out.rotation.set( 0, 0, 0, 'YXZ' );
		return out;

	}

	const frequency = preset.frequency !== undefined ? preset.frequency : 1.5;
	const octaves = Math.max( 1, Math.min( 8, Math.round( preset.octaves !== undefined ? preset.octaves : 3 ) ) );
	const lacunarity = preset.lacunarity !== undefined ? preset.lacunarity : 2.0;
	const persistence = preset.persistence !== undefined ? preset.persistence : 0.5;
	const harmonicWeight = Math.max( 0, Math.min( 1, preset.harmonicWeight !== undefined ? preset.harmonicWeight : 0 ) );
	const harmonicFreq = preset.harmonicFreq !== undefined ? preset.harmonicFreq : 0;
	const posAmp = preset.positionAmplitude || { x: 0, y: 0, z: 0 };
	const rotAmp = preset.rotationAmplitude || { x: 0, y: 0, z: 0 };

	const seedInt = _hashSeed( seed );

	const px = _evaluateAxisChannel( t, frequency, octaves, lacunarity, persistence, harmonicWeight, harmonicFreq, ( seedInt + 17 ) | 0 ) * ( posAmp.x || 0 ) * scale;
	const py = _evaluateAxisChannel( t, frequency, octaves, lacunarity, persistence, harmonicWeight, harmonicFreq, ( seedInt + 131 ) | 0 ) * ( posAmp.y || 0 ) * scale;
	const pz = _evaluateAxisChannel( t, frequency, octaves, lacunarity, persistence, harmonicWeight, harmonicFreq, ( seedInt + 257 ) | 0 ) * ( posAmp.z || 0 ) * scale;

	const rx = _evaluateAxisChannel( t, frequency, octaves, lacunarity, persistence, harmonicWeight, harmonicFreq, ( seedInt + 521 ) | 0 ) * ( rotAmp.x || 0 ) * scale;
	const ry = _evaluateAxisChannel( t, frequency, octaves, lacunarity, persistence, harmonicWeight, harmonicFreq, ( seedInt + 769 ) | 0 ) * ( rotAmp.y || 0 ) * scale;
	const rz = _evaluateAxisChannel( t, frequency, octaves, lacunarity, persistence, harmonicWeight, harmonicFreq, ( seedInt + 1031 ) | 0 ) * ( rotAmp.z || 0 ) * scale;

	out.position.set( px, py, pz );
	out.rotation.set( rx, ry, rz, 'YXZ' );

	return out;

}

/**
 * Pure-time deterministic cinema camera shake and impact trauma controller.
 *
 * Combines a continuous ambient shake preset with any number of scheduled pure-time
 * trauma events using the quadratic cinema trauma envelope `(amount * exp(-(t - triggerTime) / decay))^2`.
 * 100% deterministic across random-access frame seeks and `OfflineAccumulator` sub-frame sampling.
 *
 * @three_import import { CameraShakeController, CAMERA_SHAKE_PRESETS, evaluateShakeOffset } from 'three/addons/cine/CameraShakePresets.js';
 */
class CameraShakeController {

	/**
	 * Constructs a new deterministic camera shake controller.
	 *
	 * @param {Object} [options={}] - Shake controller configuration.
	 * @param {string|Object} [options.preset='HANDHELD_DOC'] - Ambient preset name from {@link CAMERA_SHAKE_PRESETS} or custom preset object.
	 * @param {number} [options.intensity=1.0] - Global intensity multiplier for the ambient preset.
	 * @param {number|string} [options.seed=42] - Deterministic PRNG seed.
	 * @param {number} [options.positionScale=1.0] - Additional multiplier for positional shake translation.
	 * @param {number} [options.rotationScale=1.0] - Additional multiplier for rotational shake Euler angles.
	 */
	constructor( options = {} ) {

		const initialPreset = options.preset !== undefined ? options.preset : 'HANDHELD_DOC';

		/**
		 * Active ambient preset name (or `'CUSTOM'` when given an inline preset object).
		 *
		 * @type {string}
		 * @default 'HANDHELD_DOC'
		 */
		this.presetName = typeof initialPreset === 'string' ? initialPreset : ( initialPreset.name || 'CUSTOM' );

		/**
		 * Ambient shake preset intensity multiplier.
		 *
		 * @type {number}
		 * @default 1.0
		 */
		this.intensity = options.intensity !== undefined ? options.intensity : 1.0;

		/**
		 * Deterministic PRNG seed.
		 *
		 * @type {number|string}
		 * @default 42
		 */
		this.seed = options.seed !== undefined ? options.seed : 42;

		/**
		 * Positional shake multiplier applied to both ambient and trauma offsets.
		 *
		 * @type {number}
		 * @default 1.0
		 */
		this.positionScale = options.positionScale !== undefined ? options.positionScale : 1.0;

		/**
		 * Rotational shake multiplier applied to both ambient and trauma offsets.
		 *
		 * @type {number}
		 * @default 1.0
		 */
		this.rotationScale = options.rotationScale !== undefined ? options.rotationScale : 1.0;

		/**
		 * Scheduled pure-time trauma events.
		 *
		 * @type {Array<Object>}
		 */
		this.traumaEvents = [];

		this._preset = _resolvePreset( initialPreset );

	}

	/**
	 * Switches the active ambient shake preset.
	 *
	 * @param {string|Object} presetName - Key from {@link CAMERA_SHAKE_PRESETS} or custom preset object.
	 * @return {CameraShakeController} A reference to this controller.
	 */
	setPreset( presetName ) {

		this._preset = _resolvePreset( presetName );
		this.presetName = typeof presetName === 'string' ? presetName : ( presetName.name || 'CUSTOM' );
		return this;

	}

	/**
	 * Schedules a pure-time deterministic camera trauma event triggered at `triggerTime`.
	 *
	 * Contributes zero shake for `time < triggerTime`, peaks at `triggerTime`, and decays
	 * with the quadratic cinema trauma envelope `(amount * exp(-(time - triggerTime) / decaySeconds))^2`.
	 *
	 * @param {number} triggerTime - Event onset timestamp in seconds.
	 * @param {number} [amount=0.8] - Peak linear trauma impulse magnitude (typically in `(0, 1]`).
	 * @param {number} [decaySeconds=0.75] - Exponential decay time constant in seconds.
	 * @param {string|Object} [preset='ACTION_IMPACT'] - Shake preset used while this trauma event is active.
	 * @return {CameraShakeController} A reference to this controller.
	 */
	addTraumaEvent( triggerTime, amount = 0.8, decaySeconds = 0.75, preset = 'ACTION_IMPACT' ) {

		const resolved = _resolvePreset( preset );
		const safeTime = Number.isFinite( triggerTime ) ? triggerTime : 0;
		const safeAmount = Number.isFinite( amount ) ? Math.max( 0, amount ) : 0;
		const safeDecay = Number.isFinite( decaySeconds ) ? Math.max( 1e-4, decaySeconds ) : 0.75;

		this.traumaEvents.push( {
			triggerTime: safeTime,
			amount: safeAmount,
			decaySeconds: safeDecay,
			preset: resolved,
			presetName: typeof preset === 'string' ? preset : ( preset.name || 'CUSTOM' ),
			seedOffset: ( this.traumaEvents.length + 1 ) * 4099
		} );

		return this;

	}

	/**
	 * Removes all scheduled trauma events.
	 *
	 * @return {CameraShakeController} A reference to this controller.
	 */
	clearTraumaEvents() {

		this.traumaEvents.length = 0;
		return this;

	}

	/**
	 * Pure-time evaluation of combined ambient shake and active trauma events at `time`.
	 * Reuses `target` when provided for zero-allocation hot loops.
	 *
	 * @param {number} time - Evaluation time in seconds.
	 * @param {?{ position: Vector3, rotation: Euler, trauma: number }} [target=null] - Optional reusable output object.
	 * @return {{ position: Vector3, rotation: Euler, trauma: number }} Evaluated camera-local shake offset and active trauma level.
	 */
	evaluate( time, target = null ) {

		const t = Number.isFinite( time ) ? time : 0;
		const out = target || {
			position: new Vector3(),
			rotation: new Euler( 0, 0, 0, 'YXZ' ),
			trauma: 0
		};

		if ( ! out.position || ! out.position.isVector3 ) {

			out.position = new Vector3();

		}

		if ( ! out.rotation || ! out.rotation.isEuler ) {

			out.rotation = new Euler( 0, 0, 0, 'YXZ' );

		}

		const posScale = Number.isFinite( this.positionScale ) ? this.positionScale : 1.0;
		const rotScale = Number.isFinite( this.rotationScale ) ? this.rotationScale : 1.0;

		// 1. Ambient shake preset layer
		evaluateShakeOffset( this._preset, t, this.intensity, this.seed, _baseScratch );

		let px = _baseScratch.position.x * posScale;
		let py = _baseScratch.position.y * posScale;
		let pz = _baseScratch.position.z * posScale;
		let rx = _baseScratch.rotation.x * rotScale;
		let ry = _baseScratch.rotation.y * rotScale;
		let rz = _baseScratch.rotation.z * rotScale;

		// 2. Pure-time causal trauma events with quadratic cinema envelope
		let totalTrauma = 0;
		const baseSeedInt = _hashSeed( this.seed );

		for ( let i = 0; i < this.traumaEvents.length; i ++ ) {

			const ev = this.traumaEvents[ i ];

			if ( t < ev.triggerTime || ev.amount <= 0 ) continue;

			const dt = t - ev.triggerTime;
			const normalizedDt = dt / ev.decaySeconds;

			if ( normalizedDt > 25 ) continue;

			const linearTrauma = ev.amount * Math.exp( - normalizedDt );
			const envelope = linearTrauma * linearTrauma;
			totalTrauma += envelope;

			evaluateShakeOffset( ev.preset, dt, envelope, ( baseSeedInt + ev.seedOffset ) | 0, _traumaScratch );

			px += _traumaScratch.position.x * posScale;
			py += _traumaScratch.position.y * posScale;
			pz += _traumaScratch.position.z * posScale;
			rx += _traumaScratch.rotation.x * rotScale;
			ry += _traumaScratch.rotation.y * rotScale;
			rz += _traumaScratch.rotation.z * rotScale;

		}

		out.position.set( px, py, pz );
		out.rotation.set( rx, ry, rz, 'YXZ' );
		out.trauma = Math.min( 1.0, totalTrauma );

		return out;

	}

	/**
	 * Evaluates shake at `time` and applies the camera-local translation and rotation offset
	 * cleanly onto any `CineCamera`, `PerspectiveCamera`, or `Object3D`.
	 *
	 * Preserves `basePosition` and `baseQuaternion` without mutating them.
	 *
	 * @param {Object3D} camera - Target `CineCamera`, `PerspectiveCamera`, or camera rig node.
	 * @param {number} time - Evaluation time in seconds.
	 * @param {?Vector3} [basePosition=null] - Unshaken reference world/local position (defaults to `camera.position`).
	 * @param {?Quaternion} [baseQuaternion=null] - Unshaken reference orientation (defaults to `camera.quaternion`).
	 * @param {?{ position: Vector3, rotation: Euler, trauma: number }} [target=null] - Optional reusable output container for the evaluated shake offset.
	 * @return {{ position: Vector3, rotation: Euler, trauma: number }} Evaluated shake offset applied to `camera`.
	 */
	applyToCamera( camera, time, basePosition = null, baseQuaternion = null, target = null ) {

		const shake = this.evaluate( time, target );

		if ( ! camera ) {

			return shake;

		}

		_basePos.copy( basePosition !== null && basePosition !== undefined ? basePosition : camera.position );
		_baseQuat.copy( baseQuaternion !== null && baseQuaternion !== undefined ? baseQuaternion : camera.quaternion );

		// Apply camera-local translation rotated into parent space by base orientation
		_localOffset.copy( shake.position ).applyQuaternion( _baseQuat );
		camera.position.copy( _basePos ).add( _localOffset );

		// Post-multiply camera-local shake rotation onto base orientation
		_shakeQuat.setFromEuler( shake.rotation );
		camera.quaternion.copy( _baseQuat ).multiply( _shakeQuat );

		if ( typeof camera.updateMatrixWorld === 'function' ) {

			camera.updateMatrixWorld( true );

		}

		return shake;

	}

}

export {
	CAMERA_SHAKE_PRESETS,
	CameraShakeController,
	evaluateShakeOffset
};
