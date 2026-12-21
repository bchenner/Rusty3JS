/**
 * Studio-grade 2D Facial Animation System for 3D Characters built on {@link Surface2DAnimation}.
 *
 * Inspired by LEGO Movie, Spider-Verse, Nintendo (Zelda / Animal Crossing / Splatoon),
 * Pixar vector rigs, and Unreal Engine OLED visor faces. Supports 5 iconic studio styles,
 * 12 calibrated emotional expressions with smooth keyframed blending, all 15 canonical
 * Oculus / Preston Blair visemes with native Rusty3JS `LipSyncTrack` integration,
 * 3D world-space `lookAtWorld` pupil gaze projection, deterministic pure-time `autoBlink`
 * and `autoSaccades`, stepped-FPS stop-motion mode, and one-call character head attachment.
 *
 * Pure core Three.js (`three`) — zero `three/webgpu` or `three/tsl` imports.
 *
 * @module Animated2DFaceRig
 */

import {
	Matrix4,
	Vector3
} from 'three';

import {
	SURFACE_2D_PROJECTIONS,
	Surface2DAnimation
} from './Surface2DAnimation.js';

import {
	LipSyncTrack,
	VISEMES,
	wordToVisemes
} from '../animation/LipSync.js';

const TWO_PI = Math.PI * 2;
const EPS = 1e-6;

const _vTarget = /*@__PURE__*/ new Vector3();
const _vLocal = /*@__PURE__*/ new Vector3();
const _vHeadPos = /*@__PURE__*/ new Vector3();
const _mInvWorld = /*@__PURE__*/ new Matrix4();

/**
 * Recursively freezes a plain configuration object tree.
 *
 * @private
 * @param {Object} obj - Object to freeze.
 * @return {Object} Deeply frozen object.
 */
function _deepFreeze( obj ) {

	if ( obj === null || typeof obj !== 'object' ) return obj;

	const keys = Object.keys( obj );

	for ( let i = 0; i < keys.length; i ++ ) {

		_deepFreeze( obj[ keys[ i ] ] );

	}

	return Object.freeze( obj );

}

/**
 * Clamps a numeric value to `[min, max]`.
 *
 * @private
 * @param {number} v - Input value.
 * @param {number} min - Lower bound.
 * @param {number} max - Upper bound.
 * @return {number} Clamped value.
 */
function _clamp( v, min, max ) {

	return v < min ? min : ( v > max ? max : v );

}

/**
 * Linear interpolation helper.
 *
 * @private
 * @param {number} a - Start value.
 * @param {number} b - End value.
 * @param {number} t - Interpolation factor.
 * @return {number} Interpolated scalar.
 */
function _lerp( a, b, t ) {

	return a + ( b - a ) * t;

}

/**
 * Smooth cubic Hermite ease-in-out in `[0, 1]`.
 *
 * @private
 * @param {number} u - Normalized parameter.
 * @return {number} Smoothly eased scalar in `[0, 1]`.
 */
function _smoothstep( u ) {

	const t = _clamp( u, 0, 1 );
	return t * t * ( 3 - 2 * t );

}

/**
 * Deterministic 32-bit integer hash returning a uniform scalar in `[0, 1)`.
 * Pure function of `(seed, index, salt)` for exact random-seek determinism.
 *
 * @private
 * @param {number} seed - Base seed integer.
 * @param {number} index - Epoch or event index.
 * @param {number} salt - Channel salt.
 * @return {number} Deterministic scalar in `[0, 1)`.
 */
function _hash01( seed, index, salt ) {

	let h = ( ( seed | 0 ) ^ Math.imul( index | 0, 374761393 ) ^ Math.imul( salt | 0, 668265263 ) ) >>> 0;
	h = Math.imul( h ^ ( h >>> 13 ), 1274126177 ) >>> 0;
	h = ( h ^ ( h >>> 16 ) ) >>> 0;
	return h / 4294967296;

}

/**
 * Evaluates a single natural asymmetric eyelid blink pulse centered at `centerTime`.
 *
 * @private
 * @param {number} t - Timeline time in seconds.
 * @param {number} centerTime - Peak closed timestamp.
 * @param {number} duration - Total blink duration in seconds.
 * @return {number} Blink closure amount in `[0, 1]`.
 */
function _evaluateBlinkPulse( t, centerTime, duration ) {

	const closeDur = duration * 0.38;
	const openDur = duration * 0.62;
	const start = centerTime - closeDur;
	const end = centerTime + openDur;

	if ( t <= start || t >= end ) return 0;

	if ( t <= centerTime ) {

		const u = ( t - start ) / Math.max( EPS, closeDur );
		return _smoothstep( u );

	}

	const u = ( end - t ) / Math.max( EPS, openDur );
	return _smoothstep( u );

}

/**
 * Deeply frozen catalog of 5 iconic studio 2D facial animation styles.
 *
 * @constant
 * @type {Readonly<Object<string, Readonly<Object>>>}
 */
const FACE_2D_STYLES = _deepFreeze( {
	PIXAR_VECTOR: {
		id: 'PIXAR_VECTOR',
		label: 'Pixar Vector',
		defaultEmissive: false,
		defaultStepFps: 0,
		eyeSpacing: 0.185,
		eyeY: 0.44,
		mouthY: 0.68,
		browOffsetY: 0.155,
		palette: {
			sclera: '#fcfdff',
			irisDark: '#164e8c',
			iris: '#2d8bf0',
			irisLight: '#8ad4ff',
			pupil: '#111622',
			catchlight: '#ffffff',
			lash: '#1c1722',
			brow: '#3b2418',
			nose: 'rgba(130, 82, 66, 0.38)',
			mouthOutline: '#2a151b',
			mouthInterior: '#6a182b',
			teeth: '#ffffff',
			tongue: '#e8647a',
			blush: 'rgba(255, 118, 138, 0.45)',
			sweat: '#6bd8ff',
			sparkle: '#ffd94a',
			anger: '#f03e4d'
		}
	},
	ANIME_CEL: {
		id: 'ANIME_CEL',
		label: 'Anime Cel',
		defaultEmissive: false,
		defaultStepFps: 0,
		eyeSpacing: 0.195,
		eyeY: 0.45,
		mouthY: 0.70,
		browOffsetY: 0.175,
		palette: {
			sclera: '#ffffff',
			irisDark: '#231942',
			iris: '#5e548e',
			irisLight: '#be95c4',
			pupil: '#120d26',
			catchlight: '#ffffff',
			lash: '#12101a',
			brow: '#251e30',
			nose: 'rgba(90, 58, 52, 0.45)',
			mouthOutline: '#24141c',
			mouthInterior: '#88243d',
			teeth: '#ffffff',
			tongue: '#f2798f',
			blush: 'rgba(255, 114, 146, 0.55)',
			blushStroke: 'rgba(235, 76, 118, 0.78)',
			sweat: '#7de2ff',
			sparkle: '#ffe159',
			anger: '#ff2f4e'
		}
	},
	LEGO_MINIFIG: {
		id: 'LEGO_MINIFIG',
		label: 'LEGO Minifig',
		defaultEmissive: false,
		defaultStepFps: 12,
		eyeSpacing: 0.17,
		eyeY: 0.43,
		mouthY: 0.66,
		browOffsetY: 0.145,
		palette: {
			eye: '#0e0f12',
			catchlight: '#ffffff',
			brow: '#111216',
			mouthOutline: '#0e0f12',
			mouthInterior: '#2b0d14',
			teeth: '#ffffff',
			tongue: '#e53946',
			blush: 'rgba(255, 128, 142, 0.42)',
			sweat: '#58c8ff',
			sparkle: '#ffd43b',
			anger: '#e53935'
		}
	},
	ROBOT_LED: {
		id: 'ROBOT_LED',
		label: 'Robot OLED Visor',
		defaultEmissive: true,
		defaultStepFps: 0,
		eyeSpacing: 0.19,
		eyeY: 0.43,
		mouthY: 0.68,
		browOffsetY: 0.135,
		palette: {
			visorBg: '#09111f',
			visorBorder: '#1b3554',
			scanline: 'rgba(0, 240, 255, 0.08)',
			ledPrimary: '#00f2ff',
			ledSecondary: '#ffaa2b',
			ledGlow: 'rgba(0, 242, 255, 0.30)',
			ledAngry: '#ff4757',
			ledHappy: '#2ef2c2',
			blush: 'rgba(255, 94, 142, 0.45)',
			sweat: '#55e6ff',
			sparkle: '#ffe66d',
			anger: '#ff4757'
		}
	},
	MINIMAL_MOTION: {
		id: 'MINIMAL_MOTION',
		label: 'Minimal Motion',
		defaultEmissive: false,
		defaultStepFps: 0,
		eyeSpacing: 0.175,
		eyeY: 0.44,
		mouthY: 0.66,
		browOffsetY: 0.14,
		palette: {
			sclera: '#ffffff',
			eye: '#182238',
			pupil: '#182238',
			catchlight: '#ffffff',
			brow: '#182238',
			mouthOutline: '#182238',
			mouthInterior: '#182238',
			teeth: '#ffffff',
			tongue: '#ff6b7a',
			blush: 'rgba(255, 134, 134, 0.50)',
			sweat: '#54c6ff',
			sparkle: '#ffd147',
			anger: '#ff4d5a'
		}
	}
} );

/**
 * Deeply frozen catalog of 12 calibrated 2D facial expression presets.
 *
 * Sign conventions:
 * - `leftEyeOpen` / `rightEyeOpen`: `0` = closed, `1` = neutral open, `> 1` = wide open.
 * - `eyeSquash`: positive = cheerful cheek-raise bottom flatten; negative = tense/lowered upper lid.
 * - `leftBrowY` / `rightBrowY`: positive = raised brows, negative = furrowed low brows.
 * - `leftBrowTilt` / `rightBrowTilt`: negative = inner corners down (angry/determined); positive = inner corners up (sad/worried/arched).
 * - `mouthCurve`: `+1` = bright smile, `0` = flat, `-1` = deep frown.
 * - `mouthOpen`: `0` = closed line, `1` = full open mouth.
 * - `mouthWidth`: normalized mouth span `[0.3..1.0]`.
 *
 * @constant
 * @type {Readonly<Object<string, Readonly<{
 *   leftEyeOpen: number,
 *   rightEyeOpen: number,
 *   eyeSquash: number,
 *   leftBrowY: number,
 *   rightBrowY: number,
 *   leftBrowTilt: number,
 *   rightBrowTilt: number,
 *   mouthCurve: number,
 *   mouthOpen: number,
 *   mouthWidth: number,
 *   pupilScale: number,
 *   blush: number,
 *   emotionBadge: ?string
 * }>>>}
 */
const FACE_2D_EXPRESSIONS = _deepFreeze( {
	NEUTRAL: {
		leftEyeOpen: 1.0,
		rightEyeOpen: 1.0,
		eyeSquash: 0.0,
		leftBrowY: 0.0,
		rightBrowY: 0.0,
		leftBrowTilt: 0.0,
		rightBrowTilt: 0.0,
		mouthCurve: 0.15,
		mouthOpen: 0.0,
		mouthWidth: 0.55,
		pupilScale: 1.0,
		blush: 0.0,
		emotionBadge: null
	},
	HAPPY: {
		leftEyeOpen: 0.85,
		rightEyeOpen: 0.85,
		eyeSquash: 0.35,
		leftBrowY: 0.25,
		rightBrowY: 0.25,
		leftBrowTilt: 0.15,
		rightBrowTilt: 0.15,
		mouthCurve: 0.90,
		mouthOpen: 0.28,
		mouthWidth: 0.85,
		pupilScale: 1.06,
		blush: 0.35,
		emotionBadge: null
	},
	EXCITED: {
		leftEyeOpen: 1.15,
		rightEyeOpen: 1.15,
		eyeSquash: 0.18,
		leftBrowY: 0.55,
		rightBrowY: 0.55,
		leftBrowTilt: 0.22,
		rightBrowTilt: 0.22,
		mouthCurve: 1.0,
		mouthOpen: 0.72,
		mouthWidth: 0.95,
		pupilScale: 1.18,
		blush: 0.50,
		emotionBadge: 'sparkle'
	},
	SAD: {
		leftEyeOpen: 0.72,
		rightEyeOpen: 0.72,
		eyeSquash: - 0.15,
		leftBrowY: - 0.15,
		rightBrowY: - 0.15,
		leftBrowTilt: 0.55,
		rightBrowTilt: 0.55,
		mouthCurve: - 0.75,
		mouthOpen: 0.08,
		mouthWidth: 0.48,
		pupilScale: 0.92,
		blush: 0.0,
		emotionBadge: null
	},
	ANGRY: {
		leftEyeOpen: 0.78,
		rightEyeOpen: 0.78,
		eyeSquash: - 0.25,
		leftBrowY: - 0.42,
		rightBrowY: - 0.42,
		leftBrowTilt: - 0.75,
		rightBrowTilt: - 0.75,
		mouthCurve: - 0.65,
		mouthOpen: 0.38,
		mouthWidth: 0.72,
		pupilScale: 0.82,
		blush: 0.15,
		emotionBadge: 'angerVein'
	},
	SURPRISED: {
		leftEyeOpen: 1.30,
		rightEyeOpen: 1.30,
		eyeSquash: - 0.10,
		leftBrowY: 0.75,
		rightBrowY: 0.75,
		leftBrowTilt: 0.18,
		rightBrowTilt: 0.18,
		mouthCurve: - 0.05,
		mouthOpen: 0.88,
		mouthWidth: 0.42,
		pupilScale: 0.72,
		blush: 0.0,
		emotionBadge: null
	},
	SMUG: {
		leftEyeOpen: 0.68,
		rightEyeOpen: 0.88,
		eyeSquash: 0.12,
		leftBrowY: - 0.12,
		rightBrowY: 0.42,
		leftBrowTilt: - 0.20,
		rightBrowTilt: 0.32,
		mouthCurve: 0.62,
		mouthOpen: 0.05,
		mouthWidth: 0.70,
		pupilScale: 0.95,
		blush: 0.10,
		emotionBadge: null
	},
	WORRIED: {
		leftEyeOpen: 0.92,
		rightEyeOpen: 0.92,
		eyeSquash: - 0.08,
		leftBrowY: 0.22,
		rightBrowY: 0.22,
		leftBrowTilt: 0.68,
		rightBrowTilt: 0.68,
		mouthCurve: - 0.48,
		mouthOpen: 0.18,
		mouthWidth: 0.50,
		pupilScale: 0.85,
		blush: 0.0,
		emotionBadge: 'sweatDrop'
	},
	WINK_LEFT: {
		leftEyeOpen: 0.0,
		rightEyeOpen: 1.0,
		eyeSquash: 0.25,
		leftBrowY: - 0.05,
		rightBrowY: 0.28,
		leftBrowTilt: 0.10,
		rightBrowTilt: 0.18,
		mouthCurve: 0.82,
		mouthOpen: 0.20,
		mouthWidth: 0.78,
		pupilScale: 1.05,
		blush: 0.35,
		emotionBadge: null
	},
	WINK_RIGHT: {
		leftEyeOpen: 1.0,
		rightEyeOpen: 0.0,
		eyeSquash: 0.25,
		leftBrowY: 0.28,
		rightBrowY: - 0.05,
		leftBrowTilt: 0.18,
		rightBrowTilt: 0.10,
		mouthCurve: 0.82,
		mouthOpen: 0.20,
		mouthWidth: 0.78,
		pupilScale: 1.05,
		blush: 0.35,
		emotionBadge: null
	},
	SLEEPY: {
		leftEyeOpen: 0.30,
		rightEyeOpen: 0.30,
		eyeSquash: - 0.10,
		leftBrowY: - 0.22,
		rightBrowY: - 0.22,
		leftBrowTilt: 0.20,
		rightBrowTilt: 0.20,
		mouthCurve: - 0.05,
		mouthOpen: 0.12,
		mouthWidth: 0.38,
		pupilScale: 0.90,
		blush: 0.12,
		emotionBadge: null
	},
	DETERMINED: {
		leftEyeOpen: 0.75,
		rightEyeOpen: 0.75,
		eyeSquash: - 0.15,
		leftBrowY: - 0.28,
		rightBrowY: - 0.28,
		leftBrowTilt: - 0.52,
		rightBrowTilt: - 0.52,
		mouthCurve: - 0.15,
		mouthOpen: 0.04,
		mouthWidth: 0.60,
		pupilScale: 0.88,
		blush: 0.0,
		emotionBadge: null
	}
} );

/**
 * Deeply frozen 2D mouth articulation shapes for all 15 canonical Oculus / Preston Blair
 * visemes from `examples/jsm/animation/LipSync.js`.
 *
 * @constant
 * @type {Readonly<Object<string, Readonly<{
 *   open: number,
 *   width: number,
 *   round: number,
 *   teeth: number,
 *   tongue: number,
 *   lipPress: number
 * }>>>}
 */
const VISEME_2D_SHAPES = _deepFreeze( {
	sil: { open: 0.00, width: 0.52, round: 0.00, teeth: 0.00, tongue: 0.00, lipPress: 0.00 },
	PP: { open: 0.00, width: 0.56, round: 0.05, teeth: 0.00, tongue: 0.00, lipPress: 1.00 },
	FF: { open: 0.14, width: 0.64, round: 0.05, teeth: 0.95, tongue: 0.00, lipPress: 0.65 },
	TH: { open: 0.24, width: 0.62, round: 0.05, teeth: 0.70, tongue: 0.90, lipPress: 0.15 },
	DD: { open: 0.28, width: 0.64, round: 0.05, teeth: 0.55, tongue: 0.55, lipPress: 0.00 },
	kk: { open: 0.34, width: 0.58, round: 0.12, teeth: 0.35, tongue: 0.35, lipPress: 0.00 },
	CH: { open: 0.28, width: 0.48, round: 0.50, teeth: 0.65, tongue: 0.20, lipPress: 0.00 },
	SS: { open: 0.16, width: 0.78, round: 0.05, teeth: 0.95, tongue: 0.10, lipPress: 0.10 },
	nn: { open: 0.26, width: 0.60, round: 0.05, teeth: 0.45, tongue: 0.65, lipPress: 0.00 },
	RR: { open: 0.30, width: 0.46, round: 0.58, teeth: 0.25, tongue: 0.45, lipPress: 0.00 },
	aa: { open: 0.96, width: 0.76, round: 0.15, teeth: 0.75, tongue: 0.75, lipPress: 0.00 },
	E: { open: 0.58, width: 0.88, round: 0.05, teeth: 0.85, tongue: 0.45, lipPress: 0.00 },
	ih: { open: 0.36, width: 0.92, round: 0.00, teeth: 0.90, tongue: 0.35, lipPress: 0.00 },
	oh: { open: 0.72, width: 0.44, round: 0.85, teeth: 0.20, tongue: 0.30, lipPress: 0.00 },
	ou: { open: 0.42, width: 0.32, round: 0.98, teeth: 0.05, tongue: 0.15, lipPress: 0.00 }
} );

const _EXPR_NUMERIC_KEYS = [
	'leftEyeOpen',
	'rightEyeOpen',
	'eyeSquash',
	'leftBrowY',
	'rightBrowY',
	'leftBrowTilt',
	'rightBrowTilt',
	'mouthCurve',
	'mouthOpen',
	'mouthWidth',
	'pupilScale',
	'blush'
];

const _FEATURE_3D_PATTERN = /^(eye|sclera|pupil|eyeglint|lid|upperlid|lowerlid|upperlash|lowerlash|brow|mouth|upperlip|lowerlip|upperteeth|cheekblush|sculptedmouth)/i;
const _CRANIUM_PATTERN = /(sculptedheadmesh|headmesh|cranium)/i;

/**
 * Resolves a style preset from {@link FACE_2D_STYLES}.
 *
 * @private
 * @param {string} styleName - Style identifier.
 * @return {Object} Frozen style descriptor.
 */
function _resolveStyle( styleName ) {

	if ( typeof styleName === 'string' && Object.prototype.hasOwnProperty.call( FACE_2D_STYLES, styleName ) ) {

		return FACE_2D_STYLES[ styleName ];

	}

	const upper = typeof styleName === 'string' ? styleName.toUpperCase() : '';

	if ( Object.prototype.hasOwnProperty.call( FACE_2D_STYLES, upper ) ) {

		return FACE_2D_STYLES[ upper ];

	}

	throw new Error( `Animated2DFaceRig: Unknown face style "${ styleName }".` );

}

/**
 * Resolves an expression preset from {@link FACE_2D_EXPRESSIONS}.
 *
 * @private
 * @param {string} name - Expression preset key.
 * @return {{ key: string, preset: Object }} Normalized key and frozen preset.
 */
function _resolveExpression( name ) {

	if ( typeof name === 'string' && Object.prototype.hasOwnProperty.call( FACE_2D_EXPRESSIONS, name ) ) {

		return { key: name, preset: FACE_2D_EXPRESSIONS[ name ] };

	}

	const upper = typeof name === 'string' ? name.toUpperCase() : '';

	if ( Object.prototype.hasOwnProperty.call( FACE_2D_EXPRESSIONS, upper ) ) {

		return { key: upper, preset: FACE_2D_EXPRESSIONS[ upper ] };

	}

	throw new Error( `Animated2DFaceRig: Unknown expression "${ name }".` );

}

/**
 * Draws anime/comic emotion badges (`sweatDrop`, `sparkle`, `angerVein`, `blush`).
 *
 * @private
 * @param {CanvasRenderingContext2D} ctx - 2D canvas context.
 * @param {number} W - Canvas width.
 * @param {number} H - Canvas height.
 * @param {Object} pose - Resolved face pose.
 * @param {Object} pal - Active style palette.
 * @param {boolean} hatchBlush - Draw diagonal anime blush hatch lines when `true`.
 */
function _drawBlushAndBadges( ctx, W, H, pose, pal, hatchBlush ) {

	const cx = W * 0.5;
	const blush = _clamp( pose.blush + ( pose.emotionBadge === 'blush' ? 0.55 : 0 ), 0, 1 );

	if ( blush > 0.03 ) {

		const bx = W * 0.255;
		const by = H * 0.575;
		const rx = W * 0.068;
		const ry = H * 0.034;

		ctx.save();
		ctx.globalAlpha = blush * 0.85;
		ctx.fillStyle = pal.blush || 'rgba(255, 118, 138, 0.45)';

		for ( let side = - 1; side <= 1; side += 2 ) {

			ctx.beginPath();
			ctx.ellipse( cx + side * bx, by, rx, ry, 0, 0, TWO_PI );
			ctx.fill();

			if ( hatchBlush ) {

				ctx.strokeStyle = pal.blushStroke || 'rgba(235, 76, 118, 0.78)';
				ctx.lineWidth = Math.max( 2, W * 0.006 );
				ctx.lineCap = 'round';

				for ( let k = - 1; k <= 1; k ++ ) {

					const hx = cx + side * bx + k * W * 0.025;
					ctx.beginPath();
					ctx.moveTo( hx - W * 0.008, by + H * 0.015 );
					ctx.lineTo( hx + W * 0.008, by - H * 0.015 );
					ctx.stroke();

				}

			}

		}

		ctx.restore();

	}

	const badge = pose.emotionBadge;

	if ( ! badge || badge === 'blush' ) return;

	ctx.save();

	if ( badge === 'sweatDrop' ) {

		const sx = cx + W * 0.32;
		const sy = H * 0.25;
		const sr = W * 0.038;

		ctx.fillStyle = pal.sweat || '#6bd8ff';
		ctx.strokeStyle = '#1b3d5c';
		ctx.lineWidth = Math.max( 2, W * 0.006 );
		ctx.beginPath();
		ctx.moveTo( sx, sy - sr * 1.45 );
		ctx.quadraticCurveTo( sx + sr * 1.15, sy + sr * 0.2, sx, sy + sr * 1.1 );
		ctx.quadraticCurveTo( sx - sr * 1.15, sy + sr * 0.2, sx, sy - sr * 1.45 );
		ctx.closePath();
		ctx.fill();
		ctx.stroke();

		ctx.fillStyle = '#ffffff';
		ctx.beginPath();
		ctx.ellipse( sx - sr * 0.24, sy + sr * 0.15, sr * 0.2, sr * 0.36, - 0.25, 0, TWO_PI );
		ctx.fill();

	} else if ( badge === 'sparkle' ) {

		ctx.fillStyle = pal.sparkle || '#ffd94a';
		const stars = [
			{ x: cx + W * 0.33, y: H * 0.24, r: W * 0.044 },
			{ x: cx - W * 0.34, y: H * 0.28, r: W * 0.032 }
		];

		for ( let i = 0; i < stars.length; i ++ ) {

			const st = stars[ i ];
			const inner = st.r * 0.26;
			ctx.beginPath();
			ctx.moveTo( st.x, st.y - st.r );
			ctx.lineTo( st.x + inner, st.y - inner );
			ctx.lineTo( st.x + st.r, st.y );
			ctx.lineTo( st.x + inner, st.y + inner );
			ctx.lineTo( st.x, st.y + st.r );
			ctx.lineTo( st.x - inner, st.y + inner );
			ctx.lineTo( st.x - st.r, st.y );
			ctx.lineTo( st.x - inner, st.y - inner );
			ctx.closePath();
			ctx.fill();

		}

	} else if ( badge === 'angerVein' ) {

		const ax = cx + W * 0.31;
		const ay = H * 0.23;
		const ar = W * 0.042;
		const gap = ar * 0.22;

		ctx.strokeStyle = pal.anger || '#f03e4d';
		ctx.lineWidth = Math.max( 3, W * 0.011 );
		ctx.lineCap = 'round';

		const signs = [
			[ - 1, - 1 ],
			[ 1, - 1 ],
			[ 1, 1 ],
			[ - 1, 1 ]
		];

		for ( let i = 0; i < 4; i ++ ) {

			const sx = signs[ i ][ 0 ];
			const sy = signs[ i ][ 1 ];
			ctx.beginPath();
			ctx.moveTo( ax + sx * ar, ay + sy * gap );
			ctx.quadraticCurveTo( ax + sx * gap, ay + sy * gap, ax + sx * gap, ay + sy * ar );
			ctx.stroke();

		}

	}

	ctx.restore();

}

/**
 * Shared cartoon/anime/LEGO vector mouth painter with full viseme articulation
 * (`open`, `width`, `round`, `teeth`, `tongue`, `lipPress`, `curve`).
 *
 * @private
 * @param {CanvasRenderingContext2D} ctx - 2D canvas context.
 * @param {number} W - Canvas width.
 * @param {number} H - Canvas height.
 * @param {Object} pose - Resolved face pose.
 * @param {Object} pal - Active style palette.
 * @param {Object} opts - Style-specific mouth geometry parameters.
 */
function _drawVectorMouth( ctx, W, H, pose, pal, opts ) {

	const cx = W * 0.5;
	const cy = H * opts.mouthY;
	const widthNorm = _clamp( pose.mouthWidth, 0.25, 1.05 );
	const round = _clamp( pose.mouthRound, 0, 1 );
	const open = _clamp( pose.mouthOpen, 0, 1 );
	const curve = _clamp( pose.mouthCurve, - 1, 1 );
	const teeth = _clamp( pose.mouthTeeth, 0, 1 );
	const tongue = _clamp( pose.mouthTongue, 0, 1 );
	const lipPress = _clamp( pose.mouthLipPress, 0, 1 );

	const halfW = W * ( 0.075 + widthNorm * 0.125 ) * ( 1 - round * 0.34 );
	const strokeW = Math.max( 2.5, W * opts.outlineWidth );

	ctx.save();
	ctx.lineCap = 'round';
	ctx.lineJoin = 'round';

	// Closed or tightly pressed lip shape (sil, PP, subtle smiles/frowns)
	if ( open < 0.08 ) {

		const bendY = curve * H * 0.055 * ( 1 - lipPress * 0.55 );
		const cornerY = cy - bendY * 0.35;
		const midY = cy + bendY * 0.85;

		ctx.strokeStyle = pal.mouthOutline || '#1a141a';
		ctx.lineWidth = strokeW * ( 1 + lipPress * 0.45 );
		ctx.beginPath();
		ctx.moveTo( cx - halfW, cornerY );
		ctx.quadraticCurveTo( cx, midY, cx + halfW, cornerY );
		ctx.stroke();

		// Pressed bilabial corners for PP
		if ( lipPress > 0.5 ) {

			const tick = W * 0.014;
			ctx.lineWidth = strokeW * 0.7;
			ctx.beginPath();
			ctx.moveTo( cx - halfW - tick * 0.3, cornerY - tick );
			ctx.lineTo( cx - halfW - tick * 0.3, cornerY + tick );
			ctx.moveTo( cx + halfW + tick * 0.3, cornerY - tick );
			ctx.lineTo( cx + halfW + tick * 0.3, cornerY + tick );
			ctx.stroke();

		}

		ctx.restore();
		return;

	}

	// Open articulated mouth cavity
	const halfH = H * ( 0.022 + open * 0.095 ) * ( 1 + round * 0.25 );
	const topCurveY = cy - halfH * 0.65 + curve * H * 0.015;
	const botCurveY = cy + halfH * 1.15 + curve * H * 0.018;
	const cornerY = cy - curve * H * 0.024 * ( 1 - round * 0.7 );

	const buildMouthPath = () => {

		ctx.beginPath();

		if ( round > 0.65 ) {

			ctx.ellipse( cx, cy + halfH * 0.12, halfW * 0.82, halfH * 0.92, 0, 0, TWO_PI );

		} else {

			ctx.moveTo( cx - halfW, cornerY );
			ctx.quadraticCurveTo( cx, topCurveY, cx + halfW, cornerY );
			ctx.bezierCurveTo(
				cx + halfW * 0.92, botCurveY,
				cx - halfW * 0.92, botCurveY,
				cx - halfW, cornerY
			);
			ctx.closePath();

		}

	};

	buildMouthPath();
	ctx.fillStyle = pal.mouthInterior || '#6a182b';
	ctx.fill();

	// Clip teeth and tongue cleanly inside mouth cavity
	ctx.save();
	buildMouthPath();
	ctx.clip();

	// Upper teeth strip
	if ( teeth > 0.12 ) {

		const teethH = halfH * ( 0.42 + teeth * 0.24 );
		ctx.fillStyle = pal.teeth || '#ffffff';
		ctx.fillRect( cx - halfW * 1.1, cornerY - halfH * 0.95, halfW * 2.2, teethH + halfH * 0.48 );

	}

	// Lower rounded tongue hump
	if ( tongue > 0.12 && halfH > H * 0.024 ) {

		ctx.fillStyle = pal.tongue || '#e8647a';
		ctx.beginPath();
		ctx.ellipse( cx, cy + halfH * 0.85, halfW * 0.66, halfH * ( 0.46 + tongue * 0.28 ), 0, 0, TWO_PI );
		ctx.fill();

	}

	ctx.restore();

	// Crisp outer mouth border
	buildMouthPath();
	ctx.strokeStyle = pal.mouthOutline || '#1a141a';
	ctx.lineWidth = strokeW;
	ctx.stroke();

	ctx.restore();

}

/**
 * Paints the `PIXAR_VECTOR` studio face style.
 *
 * @private
 * @param {CanvasRenderingContext2D} ctx - 2D canvas context.
 * @param {number} W - Canvas width.
 * @param {number} H - Canvas height.
 * @param {Object} pose - Resolved face pose.
 * @param {Object} style - Style descriptor.
 * @param {Object} pal - Merged color palette.
 */
function _drawPixarFace( ctx, W, H, pose, style, pal ) {

	const cx = W * 0.5;
	const eyeSpan = W * style.eyeSpacing;
	const eyeY = H * style.eyeY;
	const baseRx = W * 0.095;
	const baseRy = H * 0.105;

	_drawBlushAndBadges( ctx, W, H, pose, pal, false );

	const sides = [
		{ sign: - 1, open: pose.leftEyeOpen, browY: pose.leftBrowY, browTilt: pose.leftBrowTilt },
		{ sign: 1, open: pose.rightEyeOpen, browY: pose.rightBrowY, browTilt: pose.rightBrowTilt }
	];

	for ( let i = 0; i < 2; i ++ ) {

		const s = sides[ i ];
		const ex = cx + s.sign * eyeSpan;
		const open = _clamp( s.open, 0, 1.4 );
		const rx = baseRx;
		const ry = baseRy * _clamp( open, 0.14, 1.35 );

		// Eyes
		if ( open < 0.14 ) {

			ctx.save();
			ctx.strokeStyle = pal.lash;
			ctx.lineWidth = Math.max( 3, W * 0.015 );
			ctx.lineCap = 'round';
			const happyArc = pose.eyeSquash > 0.1 || pose.mouthCurve > 0.4;
			const arch = happyArc ? - H * 0.036 : H * 0.022;
			ctx.beginPath();
			ctx.moveTo( ex - rx * 0.92, eyeY + H * 0.008 );
			ctx.quadraticCurveTo( ex, eyeY + arch, ex + rx * 0.92, eyeY + H * 0.008 );
			ctx.stroke();
			ctx.restore();

		} else {

			const squashBot = _clamp( pose.eyeSquash, 0, 0.6 ) * ry * 0.42;

			const traceEye = () => {

				ctx.beginPath();
				ctx.moveTo( ex - rx, eyeY );
				ctx.bezierCurveTo( ex - rx * 0.9, eyeY - ry * 1.15, ex + rx * 0.9, eyeY - ry * 1.15, ex + rx, eyeY );
				ctx.bezierCurveTo( ex + rx * 0.88, eyeY + ry - squashBot, ex - rx * 0.88, eyeY + ry - squashBot, ex - rx, eyeY );
				ctx.closePath();

			};

			// Sclera
			traceEye();
			ctx.fillStyle = pal.sclera;
			ctx.fill();

			// Clip iris & pupil cleanly inside eye aperture
			ctx.save();
			traceEye();
			ctx.clip();

			// Upper eyelid soft ambient shadow
			ctx.fillStyle = 'rgba(42, 56, 84, 0.16)';
			ctx.fillRect( ex - rx * 1.1, eyeY - ry * 1.2, rx * 2.2, ry * 0.45 );

			const gx = ex + pose.gazeX * rx * 0.36;
			const gy = eyeY - pose.gazeY * ry * 0.30;
			const irisR = baseRx * 0.62 * _clamp( pose.pupilScale, 0.68, 1.25 );

			// Glossy radial iris gradient
			const irisGrad = ctx.createRadialGradient( gx, gy + irisR * 0.18, irisR * 0.1, gx, gy, irisR );
			irisGrad.addColorStop( 0, pal.irisLight );
			irisGrad.addColorStop( 0.55, pal.iris );
			irisGrad.addColorStop( 1, pal.irisDark );

			ctx.fillStyle = irisGrad;
			ctx.beginPath();
			ctx.arc( gx, gy, irisR, 0, TWO_PI );
			ctx.fill();

			// Crisp pupil
			const pupilR = irisR * 0.48 * _clamp( pose.pupilScale, 0.72, 1.2 );
			ctx.fillStyle = pal.pupil;
			ctx.beginPath();
			ctx.arc( gx, gy, pupilR, 0, TWO_PI );
			ctx.fill();

			// Dual specular catchlights
			ctx.fillStyle = pal.catchlight;
			ctx.beginPath();
			ctx.ellipse( gx - irisR * 0.34, gy - irisR * 0.34, irisR * 0.25, irisR * 0.19, - 0.35, 0, TWO_PI );
			ctx.fill();

			ctx.beginPath();
			ctx.arc( gx + irisR * 0.32, gy + irisR * 0.30, irisR * 0.11, 0, TWO_PI );
			ctx.fill();

			ctx.restore();

			// Crisp tapered upper eyelash arc + soft lower rim
			ctx.save();
			ctx.strokeStyle = pal.lash;
			ctx.lineCap = 'round';
			ctx.lineWidth = Math.max( 3, W * 0.015 );
			ctx.beginPath();
			ctx.moveTo( ex - rx * 1.03, eyeY );
			ctx.bezierCurveTo( ex - rx * 0.85, eyeY - ry * 1.18, ex + rx * 0.85, eyeY - ry * 1.18, ex + rx * 1.03, eyeY );
			ctx.stroke();

			ctx.lineWidth = Math.max( 1.5, W * 0.005 );
			ctx.globalAlpha = 0.55;
			ctx.beginPath();
			ctx.moveTo( ex - rx * 0.78, eyeY + ry * 0.45 );
			ctx.quadraticCurveTo( ex, eyeY + ry - squashBot * 0.75, ex + rx * 0.78, eyeY + ry * 0.45 );
			ctx.stroke();
			ctx.restore();

		}

		// Expressive tapered eyebrow
		const by = eyeY - H * style.browOffsetY - s.browY * H * 0.058;
		const tiltAngle = s.sign * ( - s.browTilt * 0.40 );
		const bw = W * 0.105;
		const bh = H * 0.018;

		ctx.save();
		ctx.translate( ex, by );
		ctx.rotate( tiltAngle );
		ctx.fillStyle = pal.brow;
		ctx.beginPath();
		ctx.moveTo( - bw, bh * 0.35 );
		ctx.quadraticCurveTo( 0, - bh * 1.45, bw, bh * 0.15 );
		ctx.quadraticCurveTo( 0, bh * 0.15, - bw, bh * 0.35 );
		ctx.closePath();
		ctx.fill();
		ctx.restore();

	}

	// Subtle stylized nose shadow curve
	ctx.save();
	ctx.strokeStyle = pal.nose;
	ctx.lineWidth = Math.max( 2, W * 0.007 );
	ctx.lineCap = 'round';
	ctx.beginPath();
	ctx.moveTo( cx - W * 0.022, H * 0.555 );
	ctx.quadraticCurveTo( cx, H * 0.578, cx + W * 0.022, H * 0.555 );
	ctx.stroke();
	ctx.restore();

	_drawVectorMouth( ctx, W, H, pose, pal, { mouthY: style.mouthY, outlineWidth: 0.010 } );

}

/**
 * Paints the `ANIME_CEL` studio face style.
 *
 * @private
 * @param {CanvasRenderingContext2D} ctx - 2D canvas context.
 * @param {number} W - Canvas width.
 * @param {number} H - Canvas height.
 * @param {Object} pose - Resolved face pose.
 * @param {Object} style - Style descriptor.
 * @param {Object} pal - Merged color palette.
 */
function _drawAnimeFace( ctx, W, H, pose, style, pal ) {

	const cx = W * 0.5;
	const eyeSpan = W * style.eyeSpacing;
	const eyeY = H * style.eyeY;
	const baseRx = W * 0.096;
	const baseRy = H * 0.132;

	_drawBlushAndBadges( ctx, W, H, pose, pal, true );

	const sides = [
		{ sign: - 1, open: pose.leftEyeOpen, browY: pose.leftBrowY, browTilt: pose.leftBrowTilt },
		{ sign: 1, open: pose.rightEyeOpen, browY: pose.rightBrowY, browTilt: pose.rightBrowTilt }
	];

	for ( let i = 0; i < 2; i ++ ) {

		const s = sides[ i ];
		const ex = cx + s.sign * eyeSpan;
		const open = _clamp( s.open, 0, 1.4 );
		const rx = baseRx;
		const ry = baseRy * _clamp( open, 0.14, 1.32 );

		if ( open < 0.14 ) {

			ctx.save();
			ctx.strokeStyle = pal.lash;
			ctx.lineWidth = Math.max( 3.5, W * 0.017 );
			ctx.lineCap = 'round';
			const arch = pose.mouthCurve > 0.35 ? - H * 0.042 : H * 0.022;
			ctx.beginPath();
			ctx.moveTo( ex - rx, eyeY + H * 0.008 );
			ctx.quadraticCurveTo( ex, eyeY + arch, ex + rx, eyeY + H * 0.008 );
			ctx.stroke();
			ctx.restore();

		} else {

			const squashBot = _clamp( pose.eyeSquash, 0, 0.55 ) * ry * 0.38;

			const traceAnimeEye = () => {

				ctx.beginPath();
				ctx.moveTo( ex - rx, eyeY - ry * 0.05 );
				ctx.bezierCurveTo( ex - rx * 0.72, eyeY - ry * 1.05, ex + rx * 0.72, eyeY - ry * 1.05, ex + rx, eyeY - ry * 0.05 );
				ctx.bezierCurveTo( ex + rx * 0.85, eyeY + ry * 0.95 - squashBot, ex - rx * 0.85, eyeY + ry * 0.95 - squashBot, ex - rx, eyeY - ry * 0.05 );
				ctx.closePath();

			};

			traceAnimeEye();
			ctx.fillStyle = pal.sclera;
			ctx.fill();

			ctx.save();
			traceAnimeEye();
			ctx.clip();

			const gx = ex + pose.gazeX * rx * 0.34;
			const gy = eyeY - pose.gazeY * ry * 0.25;
			const irisRx = baseRx * 0.68 * _clamp( pose.pupilScale, 0.70, 1.2 );
			const irisRy = baseRy * 0.72 * _clamp( pose.pupilScale, 0.70, 1.2 );

			// Multi-tone vertical anime cel iris gradient
			const grad = ctx.createLinearGradient( gx, gy - irisRy, gx, gy + irisRy );
			grad.addColorStop( 0.0, pal.irisDark );
			grad.addColorStop( 0.45, pal.iris );
			grad.addColorStop( 0.82, pal.irisLight );
			grad.addColorStop( 1.0, '#ffffff' );

			ctx.fillStyle = grad;
			ctx.beginPath();
			ctx.ellipse( gx, gy, irisRx, irisRy, 0, 0, TWO_PI );
			ctx.fill();

			// Crisp upper shadow band inside iris
			ctx.fillStyle = pal.irisDark;
			ctx.globalAlpha = 0.55;
			ctx.fillRect( gx - irisRx, gy - irisRy, irisRx * 2, irisRy * 0.52 );
			ctx.globalAlpha = 1;

			// Vertical anime pupil
			ctx.fillStyle = pal.pupil;
			ctx.beginPath();
			ctx.ellipse( gx, gy + irisRy * 0.05, irisRx * 0.38, irisRy * 0.44, 0, 0, TWO_PI );
			ctx.fill();

			// Bright anime specular catchlights
			ctx.fillStyle = pal.catchlight;
			ctx.beginPath();
			ctx.ellipse( gx - irisRx * 0.36, gy - irisRy * 0.38, irisRx * 0.28, irisRy * 0.20, - 0.3, 0, TWO_PI );
			ctx.fill();

			ctx.beginPath();
			ctx.arc( gx + irisRx * 0.34, gy + irisRy * 0.34, irisRx * 0.14, 0, TWO_PI );
			ctx.fill();

			ctx.restore();

			// Signature sharp arched anime upper eyelash with winged outer tip
			ctx.save();
			ctx.fillStyle = pal.lash;
			ctx.beginPath();
			ctx.moveTo( ex - rx * 1.06, eyeY - ry * 0.06 );
			ctx.bezierCurveTo( ex - rx * 0.7, eyeY - ry * 1.18, ex + rx * 0.7, eyeY - ry * 1.18, ex + rx * 1.12, eyeY - ry * 0.14 );
			ctx.lineTo( ex + rx * 1.0, eyeY + ry * 0.04 );
			ctx.bezierCurveTo( ex + rx * 0.68, eyeY - ry * 0.85, ex - rx * 0.68, eyeY - ry * 0.85, ex - rx * 0.96, eyeY + ry * 0.04 );
			ctx.closePath();
			ctx.fill();

			// Double-eyelid crease & delicate lower lid accent
			ctx.strokeStyle = pal.lash;
			ctx.lineWidth = Math.max( 1.5, W * 0.005 );
			ctx.lineCap = 'round';
			ctx.beginPath();
			ctx.moveTo( ex - rx * 0.58, eyeY - ry * 1.12 );
			ctx.quadraticCurveTo( ex, eyeY - ry * 1.28, ex + rx * 0.58, eyeY - ry * 1.12 );
			ctx.stroke();

			ctx.beginPath();
			ctx.moveTo( ex - rx * 0.42, eyeY + ry * 0.88 - squashBot * 0.8 );
			ctx.quadraticCurveTo( ex, eyeY + ry * 0.98 - squashBot * 0.8, ex + rx * 0.42, eyeY + ry * 0.88 - squashBot * 0.8 );
			ctx.stroke();
			ctx.restore();

		}

		// Delicate anime eyebrow
		const by = eyeY - H * style.browOffsetY - s.browY * H * 0.055;
		const tiltAngle = s.sign * ( - s.browTilt * 0.42 );
		const bw = W * 0.095;

		ctx.save();
		ctx.translate( ex, by );
		ctx.rotate( tiltAngle );
		ctx.strokeStyle = pal.brow;
		ctx.lineWidth = Math.max( 2.5, W * 0.011 );
		ctx.lineCap = 'round';
		ctx.beginPath();
		ctx.moveTo( - bw, H * 0.008 );
		ctx.quadraticCurveTo( 0, - H * 0.018, bw, H * 0.006 );
		ctx.stroke();
		ctx.restore();

	}

	// Minimalist anime nose dot/shadow
	ctx.save();
	ctx.fillStyle = pal.nose;
	ctx.beginPath();
	ctx.moveTo( cx, H * 0.565 );
	ctx.lineTo( cx + W * 0.012, H * 0.588 );
	ctx.lineTo( cx - W * 0.006, H * 0.592 );
	ctx.closePath();
	ctx.fill();
	ctx.restore();

	_drawVectorMouth( ctx, W, H, pose, pal, { mouthY: style.mouthY, outlineWidth: 0.008 } );

}

/**
 * Paints the `LEGO_MINIFIG` iconic graphic vector face style.
 *
 * @private
 * @param {CanvasRenderingContext2D} ctx - 2D canvas context.
 * @param {number} W - Canvas width.
 * @param {number} H - Canvas height.
 * @param {Object} pose - Resolved face pose.
 * @param {Object} style - Style descriptor.
 * @param {Object} pal - Merged color palette.
 */
function _drawLegoFace( ctx, W, H, pose, style, pal ) {

	const cx = W * 0.5;
	const eyeSpan = W * style.eyeSpacing;
	const eyeY = H * style.eyeY;
	const baseRx = W * 0.058;
	const baseRy = H * 0.066;

	_drawBlushAndBadges( ctx, W, H, pose, pal, false );

	const sides = [
		{ sign: - 1, open: pose.leftEyeOpen, browY: pose.leftBrowY, browTilt: pose.leftBrowTilt },
		{ sign: 1, open: pose.rightEyeOpen, browY: pose.rightBrowY, browTilt: pose.rightBrowTilt }
	];

	for ( let i = 0; i < 2; i ++ ) {

		const s = sides[ i ];
		const ex = cx + s.sign * eyeSpan;
		const open = _clamp( s.open, 0, 1.4 );

		if ( open < 0.14 ) {

			// Classic bold LEGO wink/blink curved arc
			ctx.save();
			ctx.strokeStyle = pal.eye;
			ctx.lineWidth = Math.max( 4, W * 0.022 );
			ctx.lineCap = 'round';
			const arch = pose.mouthCurve > 0.25 ? - H * 0.036 : H * 0.024;
			ctx.beginPath();
			ctx.moveTo( ex - baseRx * 1.15, eyeY + H * 0.006 );
			ctx.quadraticCurveTo( ex, eyeY + arch, ex + baseRx * 1.15, eyeY + H * 0.006 );
			ctx.stroke();
			ctx.restore();

		} else {

			const gx = ex + pose.gazeX * W * 0.026;
			const gy = eyeY - pose.gazeY * H * 0.022;
			const rx = baseRx * _clamp( 0.85 + pose.pupilScale * 0.15, 0.78, 1.15 );
			const ry = baseRy * _clamp( open, 0.28, 1.25 );

			// Bold jet-black circular/oval LEGO eye
			ctx.fillStyle = pal.eye;
			ctx.beginPath();
			ctx.ellipse( gx, gy, rx, ry, 0, 0, TWO_PI );
			ctx.fill();

			// Bright white offset catchlight dot
			ctx.fillStyle = pal.catchlight;
			ctx.beginPath();
			ctx.arc( gx + rx * 0.28, gy - ry * 0.30, rx * 0.34, 0, TWO_PI );
			ctx.fill();

			if ( pose.pupilScale > 1.05 || open > 1.15 ) {

				ctx.beginPath();
				ctx.arc( gx - rx * 0.28, gy + ry * 0.32, rx * 0.16, 0, TWO_PI );
				ctx.fill();

			}

		}

		// Classic LEGO crisp arched vector eyebrow
		const by = eyeY - H * style.browOffsetY - s.browY * H * 0.055;
		const tiltAngle = s.sign * ( - s.browTilt * 0.44 );
		const bw = W * 0.088;

		ctx.save();
		ctx.translate( ex, by );
		ctx.rotate( tiltAngle );
		ctx.strokeStyle = pal.brow;
		ctx.lineWidth = Math.max( 4, W * 0.022 );
		ctx.lineCap = 'round';
		ctx.beginPath();
		ctx.moveTo( - bw, H * 0.012 );
		ctx.quadraticCurveTo( 0, - H * 0.026, bw, H * 0.012 );
		ctx.stroke();
		ctx.restore();

	}

	_drawVectorMouth( ctx, W, H, pose, pal, { mouthY: style.mouthY, outlineWidth: 0.018 } );

}

/**
 * Traces a rounded-rectangle subpath without relying on newer `ctx.roundRect` browser APIs.
 *
 * @private
 * @param {CanvasRenderingContext2D} ctx - 2D canvas context.
 * @param {number} x - Left X coordinate.
 * @param {number} y - Top Y coordinate.
 * @param {number} w - Width.
 * @param {number} h - Height.
 * @param {number} r - Corner radius.
 */
function _roundedRectPath( ctx, x, y, w, h, r ) {

	const rad = _clamp( r, 0, Math.min( Math.abs( w ), Math.abs( h ) ) * 0.5 );
	ctx.beginPath();
	ctx.moveTo( x + rad, y );
	ctx.lineTo( x + w - rad, y );
	ctx.quadraticCurveTo( x + w, y, x + w, y + rad );
	ctx.lineTo( x + w, y + h - rad );
	ctx.quadraticCurveTo( x + w, y + h, x + w - rad, y + h );
	ctx.lineTo( x + rad, y + h );
	ctx.quadraticCurveTo( x, y + h, x, y + h - rad );
	ctx.lineTo( x, y + rad );
	ctx.quadraticCurveTo( x, y, x + rad, y );
	ctx.closePath();

}

/**
 * Paints the `ROBOT_LED` emissive OLED visor face style.
 *
 * @private
 * @param {CanvasRenderingContext2D} ctx - 2D canvas context.
 * @param {number} W - Canvas width.
 * @param {number} H - Canvas height.
 * @param {Object} pose - Resolved face pose.
 * @param {Object} style - Style descriptor.
 * @param {Object} pal - Merged color palette.
 */
function _drawRobotLedFace( ctx, W, H, pose, style, pal ) {

	const cx = W * 0.5;
	const eyeSpan = W * style.eyeSpacing;
	const eyeY = H * style.eyeY;
	const mouthY = H * style.mouthY;

	// Dark rounded OLED visor backing plate
	const padX = W * 0.07;
	const padY = H * 0.11;
	const vw = W - padX * 2;
	const vh = H - padY * 2;
	const vr = Math.min( vw, vh ) * 0.24;

	ctx.save();
	ctx.fillStyle = pal.visorBg;
	_roundedRectPath( ctx, padX, padY, vw, vh, vr );
	ctx.fill();

	ctx.strokeStyle = pal.visorBorder;
	ctx.lineWidth = Math.max( 2.5, W * 0.010 );
	ctx.stroke();

	// Subtle horizontal OLED scanline grid inside visor
	ctx.save();
	_roundedRectPath( ctx, padX, padY, vw, vh, vr );
	ctx.clip();

	ctx.fillStyle = pal.scanline;
	const scanStep = Math.max( 6, Math.round( H / 32 ) );

	for ( let sy = Math.floor( padY ); sy < padY + vh; sy += scanStep ) {

		ctx.fillRect( padX, sy, vw, Math.max( 1, Math.round( scanStep * 0.22 ) ) );

	}

	ctx.restore();

	// Select dynamic LED color by mood
	let ledColor = pal.ledPrimary;

	if ( pose.leftBrowTilt < - 0.45 && pose.rightBrowTilt < - 0.45 ) {

		ledColor = pal.ledAngry || '#ff4757';

	} else if ( pose.mouthCurve > 0.72 && pose.eyeSquash > 0.2 ) {

		ledColor = pal.ledHappy || pal.ledPrimary;

	} else if ( pose.emotionBadge === 'sweatDrop' ) {

		ledColor = pal.ledSecondary || '#ffaa2b';

	}

	const sides = [
		{ sign: - 1, open: pose.leftEyeOpen, browTilt: pose.leftBrowTilt },
		{ sign: 1, open: pose.rightEyeOpen, browTilt: pose.rightBrowTilt }
	];

	const baseW = W * 0.145;
	const baseH = H * 0.135;

	for ( let i = 0; i < 2; i ++ ) {

		const s = sides[ i ];
		const ex = cx + s.sign * eyeSpan + pose.gazeX * W * 0.036;
		const ey = eyeY - pose.gazeY * H * 0.028;
		const open = _clamp( s.open, 0, 1.35 );

		// Two-pass emissive bloom halo + crisp bright LED core
		for ( let pass = 0; pass < 2; pass ++ ) {

			const isGlow = pass === 0;
			ctx.save();
			ctx.globalAlpha = isGlow ? 0.30 : 1.0;
			ctx.fillStyle = ledColor;
			ctx.strokeStyle = ledColor;
			ctx.lineCap = 'round';
			ctx.lineJoin = 'round';

			const grow = isGlow ? 1.20 : 1.0;

			if ( pose.emotionBadge === 'xEyes' ) {

				const r = baseW * 0.38 * grow;
				ctx.lineWidth = Math.max( 4, W * ( isGlow ? 0.030 : 0.018 ) );
				ctx.beginPath();
				ctx.moveTo( ex - r, ey - r );
				ctx.lineTo( ex + r, ey + r );
				ctx.moveTo( ex + r, ey - r );
				ctx.lineTo( ex - r, ey + r );
				ctx.stroke();

			} else if ( pose.emotionBadge === 'heart' ) {

				const r = baseW * 0.44 * grow;
				ctx.beginPath();
				ctx.moveTo( ex, ey + r * 0.78 );
				ctx.bezierCurveTo( ex - r * 1.35, ey - r * 0.05, ex - r * 0.75, ey - r * 1.05, ex, ey - r * 0.25 );
				ctx.bezierCurveTo( ex + r * 0.75, ey - r * 1.05, ex + r * 1.35, ey - r * 0.05, ex, ey + r * 0.78 );
				ctx.closePath();
				ctx.fill();

			} else if ( open < 0.14 ) {

				// Blink or joyful wink OLED arc/bar
				ctx.lineWidth = Math.max( 4, W * ( isGlow ? 0.032 : 0.019 ) );
				const arch = pose.mouthCurve > 0.45 ? - H * 0.038 : 0;
				ctx.beginPath();
				ctx.moveTo( ex - baseW * 0.48 * grow, ey );
				ctx.quadraticCurveTo( ex, ey + arch, ex + baseW * 0.48 * grow, ey );
				ctx.stroke();

			} else if ( pose.eyeSquash > 0.24 && pose.mouthCurve > 0.65 ) {

				// Joyful glowing happy arc ^ ^
				ctx.lineWidth = Math.max( 5, W * ( isGlow ? 0.038 : 0.022 ) );
				ctx.beginPath();
				ctx.moveTo( ex - baseW * 0.48 * grow, ey + baseH * 0.16 );
				ctx.quadraticCurveTo( ex, ey - baseH * 0.56 * grow, ex + baseW * 0.48 * grow, ey + baseH * 0.16 );
				ctx.stroke();

			} else {

				// Crisp glowing OLED eye pill with angry/sad eyelid slant cutout
				const ew = baseW * grow;
				const eh = baseH * _clamp( open, 0.22, 1.25 ) * grow;
				const er = Math.min( ew, eh ) * 0.38;

				_roundedRectPath( ctx, ex - ew * 0.5, ey - eh * 0.5, ew, eh, er );
				ctx.fill();

				// Slant mask in visor background color for angry/sad/sleepy LED lids
				if ( ! isGlow && Math.abs( s.browTilt ) > 0.28 ) {

					ctx.fillStyle = pal.visorBg;
					const drop = Math.abs( s.browTilt ) * eh * 0.52;
					ctx.beginPath();

					if ( s.browTilt < 0 ) {

						// Angry inner slant down
						const innerX = ex - s.sign * ew * 0.55;
						const outerX = ex + s.sign * ew * 0.55;
						ctx.moveTo( innerX, ey - eh * 0.55 );
						ctx.lineTo( outerX, ey - eh * 0.55 );
						ctx.lineTo( innerX, ey - eh * 0.55 + drop );
						ctx.closePath();

					} else {

						// Sad outer slant down
						const innerX = ex - s.sign * ew * 0.55;
						const outerX = ex + s.sign * ew * 0.55;
						ctx.moveTo( innerX, ey - eh * 0.55 );
						ctx.lineTo( outerX, ey - eh * 0.55 );
						ctx.lineTo( outerX, ey - eh * 0.55 + drop );
						ctx.closePath();

					}

					ctx.fill();

				}

			}

			ctx.restore();

		}

	}

	// Animated 9-bar LED audio equalizer / waveform mouth
	const barCount = 9;
	const mouthSpan = W * ( 0.24 + _clamp( pose.mouthWidth, 0.3, 1.0 ) * 0.24 ) * ( 1 - pose.mouthRound * 0.28 );
	const barGap = mouthSpan / barCount;
	const barW = Math.max( 4, barGap * 0.58 );
	const open = _clamp( pose.mouthOpen, 0, 1 );
	const curve = _clamp( pose.mouthCurve, - 1, 1 );

	for ( let b = 0; b < barCount; b ++ ) {

		const norm = barCount > 1 ? ( b / ( barCount - 1 ) ) * 2 - 1 : 0; // [-1..1]
		const bx = cx + norm * ( mouthSpan * 0.5 - barW * 0.5 );
		const arcOffset = ( 1 - norm * norm ) * curve * H * 0.032;
		const by = mouthY + arcOffset;

		const centerEnv = Math.cos( norm * Math.PI * 0.5 );
		const harmonic = 0.72 + 0.28 * Math.sin( pose.wavePhase * 11.0 + b * 1.35 );
		const barH = Math.max(
			H * 0.018,
			H * ( 0.020 + open * 0.135 * ( 0.35 + 0.65 * centerEnv ) * ( open > 0.08 ? harmonic : 1 ) )
		);

		ctx.save();
		ctx.fillStyle = ledColor;
		ctx.globalAlpha = 0.28;
		_roundedRectPath( ctx, bx - barW * 0.65, by - barH * 0.62, barW * 1.3, barH * 1.24, barW * 0.5 );
		ctx.fill();

		ctx.globalAlpha = 1.0;
		_roundedRectPath( ctx, bx - barW * 0.5, by - barH * 0.5, barW, barH, barW * 0.42 );
		ctx.fill();
		ctx.restore();

	}

	_drawBlushAndBadges( ctx, W, H, pose, pal, false );
	ctx.restore();

}

/**
 * Paints the `MINIMAL_MOTION` Kurzgesagt / Duolingo flat geometric face style.
 *
 * @private
 * @param {CanvasRenderingContext2D} ctx - 2D canvas context.
 * @param {number} W - Canvas width.
 * @param {number} H - Canvas height.
 * @param {Object} pose - Resolved face pose.
 * @param {Object} style - Style descriptor.
 * @param {Object} pal - Merged color palette.
 */
function _drawMinimalMotionFace( ctx, W, H, pose, style, pal ) {

	const cx = W * 0.5;
	const eyeSpan = W * style.eyeSpacing;
	const eyeY = H * style.eyeY;
	const eyeR = W * 0.072;

	_drawBlushAndBadges( ctx, W, H, pose, pal, false );

	const sides = [
		{ sign: - 1, open: pose.leftEyeOpen, browY: pose.leftBrowY, browTilt: pose.leftBrowTilt },
		{ sign: 1, open: pose.rightEyeOpen, browY: pose.rightBrowY, browTilt: pose.rightBrowTilt }
	];

	for ( let i = 0; i < 2; i ++ ) {

		const s = sides[ i ];
		const ex = cx + s.sign * eyeSpan;
		const open = _clamp( s.open, 0, 1.4 );

		if ( open < 0.14 ) {

			ctx.save();
			ctx.strokeStyle = pal.eye;
			ctx.lineWidth = Math.max( 4, W * 0.022 );
			ctx.lineCap = 'round';
			const arch = pose.mouthCurve > 0.3 ? - H * 0.032 : 0;
			ctx.beginPath();
			ctx.moveTo( ex - eyeR * 0.9, eyeY );
			ctx.quadraticCurveTo( ex, eyeY + arch, ex + eyeR * 0.9, eyeY );
			ctx.stroke();
			ctx.restore();

		} else {

			const rx = eyeR;
			const ry = eyeR * _clamp( open, 0.22, 1.25 );

			// Crisp flat white circle sclera + bold flat geometric pupil
			ctx.fillStyle = pal.sclera;
			ctx.beginPath();
			ctx.ellipse( ex, eyeY, rx, ry, 0, 0, TWO_PI );
			ctx.fill();

			ctx.save();
			ctx.beginPath();
			ctx.ellipse( ex, eyeY, rx, ry, 0, 0, TWO_PI );
			ctx.clip();

			const gx = ex + pose.gazeX * rx * 0.38;
			const gy = eyeY - pose.gazeY * ry * 0.32;
			const pr = eyeR * 0.54 * _clamp( pose.pupilScale, 0.72, 1.2 );

			ctx.fillStyle = pal.pupil;
			ctx.beginPath();
			ctx.arc( gx, gy, pr, 0, TWO_PI );
			ctx.fill();

			ctx.fillStyle = pal.catchlight;
			ctx.beginPath();
			ctx.arc( gx - pr * 0.32, gy - pr * 0.32, pr * 0.26, 0, TWO_PI );
			ctx.fill();

			ctx.restore();

			ctx.strokeStyle = pal.eye;
			ctx.lineWidth = Math.max( 2.5, W * 0.010 );
			ctx.beginPath();
			ctx.ellipse( ex, eyeY, rx, ry, 0, 0, TWO_PI );
			ctx.stroke();

		}

		// Clean rounded pill eyebrow
		const by = eyeY - H * style.browOffsetY - s.browY * H * 0.052;
		const tiltAngle = s.sign * ( - s.browTilt * 0.38 );
		const bw = W * 0.082;

		ctx.save();
		ctx.translate( ex, by );
		ctx.rotate( tiltAngle );
		ctx.strokeStyle = pal.brow;
		ctx.lineWidth = Math.max( 5, W * 0.025 );
		ctx.lineCap = 'round';
		ctx.beginPath();
		ctx.moveTo( - bw, 0 );
		ctx.lineTo( bw, 0 );
		ctx.stroke();
		ctx.restore();

	}

	_drawVectorMouth( ctx, W, H, pose, pal, { mouthY: style.mouthY, outlineWidth: 0.016 } );

}

/**
 * Finds the best cranium sub-mesh inside a composite head `Group`/`Bone` (e.g.
 * `StylizedCharacterBuilder`'s `HeadMesh` or `HeroCharacterStudio`'s `SculptedHeadMesh`)
 * so face patch radii fit the cranium snugly rather than being inflated by hair or ears.
 *
 * @private
 * @param {Object3D} headObject - Target head object or bone.
 * @return {?Mesh} Cranium mesh if found, else `null`.
 */
function _findCraniumMesh( headObject ) {

	if ( headObject.isMesh && headObject.geometry ) return headObject;

	let found = null;

	headObject.traverse( ( child ) => {

		if ( found || ! child.isMesh || ! child.geometry ) return;

		if ( _CRANIUM_PATTERN.test( child.name || '' ) ) {

			found = child;

		}

	} );

	return found;

}

/**
 * Dedicated artist-grade 2D Facial Animation Rig for 3D characters, built on
 * {@link Surface2DAnimation}.
 *
 * Evaluates purely deterministically from `timeSeconds` so arbitrary timeline seeking
 * (forward, backward, or frame-exact offline rendering) produces bit-identical state
 * and pixel output.
 *
 * @three_import import { Animated2DFaceRig, FACE_2D_STYLES, FACE_2D_EXPRESSIONS, VISEME_2D_SHAPES, attach2DFaceToCharacter } from 'three/addons/2d/Animated2DFaceRig.js';
 */
class Animated2DFaceRig {

	/**
	 * Constructs a new `Animated2DFaceRig`.
	 *
	 * @param {Object} [options={}] - Face rig configuration.
	 * @param {string} [options.style='PIXAR_VECTOR'] - Style preset key from {@link FACE_2D_STYLES}.
	 * @param {string} [options.expression='NEUTRAL'] - Initial expression key from {@link FACE_2D_EXPRESSIONS}.
	 * @param {number} [options.width=512] - 2D face texture width in pixels.
	 * @param {number} [options.height=512] - 2D face texture height in pixels.
	 * @param {string} [options.projection='SPHERICAL_PATCH'] - Default surface projection from {@link SURFACE_2D_PROJECTIONS}.
	 * @param {number} [options.stepFps=0] - Optional stepped frame rate (e.g. `12` for LEGO / Spider-Verse feel, `0` = continuous).
	 * @param {boolean} [options.emissive] - Emissive glow flag (defaults to `true` for `ROBOT_LED`, `false` otherwise).
	 * @param {number} [options.emissiveIntensity] - Emissive intensity when `emissive` is enabled.
	 * @param {Object} [options.palette={}] - Optional color overrides merged onto the active style palette.
	 * @param {boolean} [options.autoBlink=true] - Enables deterministic pure-time blinking + occasional double-blinks.
	 * @param {number} [options.blinkInterval=3.4] - Mean seconds between automatic blinks.
	 * @param {number} [options.blinkDuration=0.15] - Total blink duration in seconds.
	 * @param {boolean} [options.autoSaccades=true] - Enables subtle deterministic micro-saccades.
	 * @param {number} [options.seed=1337] - Deterministic seed for `autoBlink` and `autoSaccades`.
	 * @param {?Object} [options.lipSyncTrack=null] - Optional Rusty3JS `LipSyncTrack` instance.
	 * @param {?(string|Array<any>)} [options.visemeSequence=null] - Optional spoken text or viseme array.
	 * @param {number} [options.maxYawRad=0.65] - Horizontal angular range (radians) mapping `lookAtWorld` to `gazeX = ±1`.
	 * @param {number} [options.maxPitchRad=0.45] - Vertical angular range (radians) mapping `lookAtWorld` to `gazeY = ±1`.
	 */
	constructor( options = {} ) {

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isAnimated2DFaceRig = true;

		const stylePreset = _resolveStyle( options.style ?? 'PIXAR_VECTOR' );

		/**
		 * Active style identifier from {@link FACE_2D_STYLES}.
		 *
		 * @type {string}
		 */
		this.styleName = stylePreset.id;
		this._stylePreset = stylePreset;

		/**
		 * Merged active color palette (style defaults + user overrides).
		 *
		 * @type {Object}
		 */
		this.palette = { ...stylePreset.palette, ...( options.palette || {} ) };

		/**
		 * Default surface projection mode when calling `attachToHead()`.
		 *
		 * @type {string}
		 */
		this.projection = options.projection ?? SURFACE_2D_PROJECTIONS.SPHERICAL_PATCH;

		/**
		 * Stepped frame rate (`0` = continuous, e.g. `12` for LEGO / Spider-Verse feel).
		 *
		 * @type {number}
		 */
		this.stepFps = ( typeof options.stepFps === 'number' && Number.isFinite( options.stepFps ) && options.stepFps >= 0 )
			? options.stepFps
			: ( typeof options.fps === 'number' && Number.isFinite( options.fps ) && options.fps >= 0 ? options.fps : 0 );

		/**
		 * Enables deterministic automatic blinking.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.autoBlink = options.autoBlink !== false;

		/**
		 * Mean interval between automatic blinks in seconds.
		 *
		 * @type {number}
		 * @default 3.4
		 */
		this.blinkInterval = Math.max( 0.4, options.blinkInterval ?? 3.4 );

		/**
		 * Total blink close+open duration in seconds.
		 *
		 * @type {number}
		 * @default 0.15
		 */
		this.blinkDuration = _clamp( options.blinkDuration ?? 0.15, 0.05, 0.5 );

		/**
		 * Enables deterministic micro-saccades for lifelike eyes.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.autoSaccades = options.autoSaccades !== false;

		/**
		 * Deterministic seed controlling `autoBlink` and `autoSaccades`.
		 *
		 * @type {number}
		 * @default 1337
		 */
		this.seed = ( typeof options.seed === 'number' && Number.isFinite( options.seed ) ) ? ( options.seed | 0 ) : 1337;

		/**
		 * Horizontal angular limit (radians) for `lookAtWorld`.
		 *
		 * @type {number}
		 * @default 0.65
		 */
		this.maxYawRad = options.maxYawRad ?? 0.65;

		/**
		 * Vertical angular limit (radians) for `lookAtWorld`.
		 *
		 * @type {number}
		 * @default 0.45
		 */
		this.maxPitchRad = options.maxPitchRad ?? 0.45;

		/**
		 * Attached 3D head `Object3D` once `attachToHead()` is called.
		 *
		 * @type {?Object3D}
		 */
		this.headObject = null;

		/**
		 * Attached conformal 2D face patch `Mesh` once `attachToHead()` is called.
		 *
		 * @type {?Mesh}
		 */
		this.mesh = null;

		/**
		 * Optional list of 3D facial feature nodes hidden by `attach2DFaceToCharacter(..., { hide3DFeatures: true })`.
		 *
		 * @type {Array<Object3D>}
		 */
		this.hiddenFeatures = [];

		const resolvedExpr = _resolveExpression( options.expression ?? 'NEUTRAL' );
		this._baseExpression = resolvedExpr.key;
		this._baseExpressionWeight = _clamp( options.expressionWeight ?? 1, 0, 1 );
		this._expressionKeyframes = [];

		this._lipSyncTrack = options.lipSyncTrack ?? null;
		this._visemeSequence = null;
		this._visemeSeqFps = 8;
		this._manualViseme = null;
		this._manualVisemeIntensity = 0;

		this._gazeX = 0;
		this._gazeY = 0;
		this._emotionBadgeOverride = options.emotionBadge ?? null;

		this._currentPose = {
			leftEyeOpen: 1,
			rightEyeOpen: 1,
			eyeSquash: 0,
			leftBrowY: 0,
			rightBrowY: 0,
			leftBrowTilt: 0,
			rightBrowTilt: 0,
			mouthCurve: 0.15,
			mouthOpen: 0,
			mouthWidth: 0.55,
			mouthRound: 0,
			mouthTeeth: 0,
			mouthTongue: 0,
			mouthLipPress: 0,
			pupilScale: 1,
			blush: 0,
			gazeX: 0,
			gazeY: 0,
			emotionBadge: null,
			wavePhase: 0
		};

		const useEmissive = options.emissive !== undefined ? Boolean( options.emissive ) : Boolean( stylePreset.defaultEmissive );
		const emissiveIntensity = options.emissiveIntensity ?? ( useEmissive ? 1.4 : 1.0 );

		/**
		 * Underlying {@link Surface2DAnimation} managing the 2D canvas/DataTexture,
		 * stepped-FPS cache, and 3D mesh attachment.
		 *
		 * @type {Surface2DAnimation}
		 */
		this.surface = new Surface2DAnimation( {
			width: options.width ?? 512,
			height: options.height ?? 512,
			pixelRatio: options.pixelRatio ?? 1,
			fps: this.stepFps,
			emissive: useEmissive,
			emissiveIntensity,
			emissiveColor: options.emissiveColor ?? 0xffffff,
			unlit: options.unlit ?? false,
			anisotropy: options.anisotropy ?? 4,
			mipmaps: options.mipmaps !== false,
			draw: ( ctx ) => this._paintFace( ctx )
		} );

		if ( options.visemeSequence ) {

			this.setVisemeSequence( options.visemeSequence );

		}

	}

	/**
	 * Direct getter for the animated 2D face `Texture`.
	 *
	 * @type {?Texture}
	 */
	get texture() {

		return this.surface ? this.surface.texture : null;

	}

	/**
	 * Switches the active visual style preset (`PIXAR_VECTOR`, `ANIME_CEL`, `LEGO_MINIFIG`,
	 * `ROBOT_LED`, `MINIMAL_MOTION`) and optionally merges palette color overrides.
	 *
	 * @param {string} styleName - Style preset key from {@link FACE_2D_STYLES}.
	 * @param {Object} [paletteOverrides={}] - Optional color overrides.
	 * @return {Animated2DFaceRig} A reference to this face rig.
	 */
	setStyle( styleName, paletteOverrides = {} ) {

		const stylePreset = _resolveStyle( styleName );
		this.styleName = stylePreset.id;
		this._stylePreset = stylePreset;
		this.palette = { ...stylePreset.palette, ...( paletteOverrides || {} ) };
		this.surface.emissive = Boolean( stylePreset.defaultEmissive );
		this.surface.markDirty();
		return this;

	}

	/**
	 * Sets the base facial expression preset and optional blend weight from `NEUTRAL`.
	 *
	 * @param {string} name - Expression key from {@link FACE_2D_EXPRESSIONS}.
	 * @param {number} [weight=1] - Blend factor in `[0..1]` (`0` = `NEUTRAL`, `1` = full target expression).
	 * @return {Animated2DFaceRig} A reference to this face rig.
	 */
	setExpression( name, weight = 1 ) {

		const resolved = _resolveExpression( name );
		this._baseExpression = resolved.key;
		this._baseExpressionWeight = _clamp( Number.isFinite( weight ) ? weight : 1, 0, 1 );
		this.surface.markDirty();
		return this;

	}

	/**
	 * Adds a deterministic keyframed expression change at `timeSeconds` with smooth
	 * transition blending over `transitionDuration` seconds.
	 *
	 * @param {number} timeSeconds - Timestamp when the transition begins (in seconds).
	 * @param {string} name - Target expression key from {@link FACE_2D_EXPRESSIONS}.
	 * @param {number} [transitionDuration=0.18] - Smooth blend duration in seconds (`0` = instant cut).
	 * @return {Animated2DFaceRig} A reference to this face rig.
	 */
	addExpressionKeyframe( timeSeconds, name, transitionDuration = 0.18 ) {

		if ( typeof timeSeconds !== 'number' || ! Number.isFinite( timeSeconds ) ) {

			throw new Error( `Animated2DFaceRig.addExpressionKeyframe(): Invalid timeSeconds (${ timeSeconds }).` );

		}

		const resolved = _resolveExpression( name );
		const dur = Math.max( 0, Number.isFinite( transitionDuration ) ? transitionDuration : 0.18 );

		const entry = {
			time: timeSeconds,
			name: resolved.key,
			preset: resolved.preset,
			transitionDuration: dur
		};

		const keys = this._expressionKeyframes;
		let replaced = false;

		for ( let i = 0; i < keys.length; i ++ ) {

			if ( Math.abs( keys[ i ].time - timeSeconds ) <= 1e-9 ) {

				keys[ i ] = entry;
				replaced = true;
				break;

			}

		}

		if ( ! replaced ) {

			keys.push( entry );
			keys.sort( ( a, b ) => a.time - b.time );

		}

		this.surface.markDirty();
		return this;

	}

	/**
	 * Clears all registered expression keyframes.
	 *
	 * @return {Animated2DFaceRig} A reference to this face rig.
	 */
	clearExpressionKeyframes() {

		this._expressionKeyframes.length = 0;
		this.surface.markDirty();
		return this;

	}

	/**
	 * Binds a Rusty3JS `LipSyncTrack` (or any evaluator implementing `.evaluate( t )`)
	 * to drive live 2D mouth viseme articulation.
	 *
	 * @param {?Object} lipSyncTrack - `LipSyncTrack` instance or `null` to detach.
	 * @return {Animated2DFaceRig} A reference to this face rig.
	 */
	setLipSyncTrack( lipSyncTrack ) {

		this._lipSyncTrack = lipSyncTrack ?? null;
		this.surface.markDirty();
		return this;

	}

	/**
	 * Sets an explicit manual viseme override from {@link VISEME_2D_SHAPES}.
	 * Pass `null` or `intensity = 0` to clear the override and return to track/expression mouth.
	 *
	 * @param {?string} visemeCode - Canonical viseme code (`'sil'`, `'PP'`, `'aa'`, `'oh'`, etc.) or `null`.
	 * @param {number} [intensity=1] - Articulation blend weight in `[0..1]`.
	 * @return {Animated2DFaceRig} A reference to this face rig.
	 */
	setViseme( visemeCode, intensity = 1 ) {

		if ( visemeCode === null || visemeCode === undefined ) {

			this._manualViseme = null;
			this._manualVisemeIntensity = 0;
			this.surface.markDirty();
			return this;

		}

		if ( ! Object.prototype.hasOwnProperty.call( VISEME_2D_SHAPES, visemeCode ) ) {

			throw new Error( `Animated2DFaceRig.setViseme(): Unknown viseme code "${ visemeCode }".` );

		}

		this._manualViseme = visemeCode;
		this._manualVisemeIntensity = _clamp( Number.isFinite( intensity ) ? intensity : 1, 0, 1 );
		this.surface.markDirty();
		return this;

	}

	/**
	 * Configures speech directly from either a plain English text string (converted via
	 * `wordToVisemes` into a deterministic `LipSyncTrack`) OR an explicit array of viseme
	 * entries (`[ 'PP', 'aa', 'oh' ]` or `[ { viseme, start, end, intensity } ]`).
	 *
	 * @param {(string|Array<any>|null)} visemesOrText - Spoken text, viseme array, or `null` to clear.
	 * @param {Object} [options={}] - Timing configuration (`startTime`, `duration`, `fps`, `wordsPerSecond`).
	 * @return {Animated2DFaceRig} A reference to this face rig.
	 */
	setVisemeSequence( visemesOrText, options = {} ) {

		if ( ! visemesOrText ) {

			this._visemeSequence = null;
			this.surface.markDirty();
			return this;

		}

		if ( typeof visemesOrText === 'string' ) {

			const wordsRaw = visemesOrText.trim().split( /\s+/ ).filter( Boolean );
			const wps = Math.max( 0.5, options.wordsPerSecond ?? 2.8 );
			let cursor = options.startTime ?? 0;
			const wordEntries = [];

			for ( let i = 0; i < wordsRaw.length; i ++ ) {

				const w = wordsRaw[ i ];
				const vis = wordToVisemes( w );
				const dur = Math.max( 0.16, vis.length / ( wps * 3.2 ) );
				wordEntries.push( { word: w, start: cursor, end: cursor + dur, visemes: vis } );
				cursor += dur + 0.05;

			}

			this._lipSyncTrack = new LipSyncTrack( { words: wordEntries } );
			this._visemeSequence = null;
			this.surface.markDirty();
			return this;

		}

		if ( Array.isArray( visemesOrText ) ) {

			this._visemeSequence = visemesOrText.slice();
			this._visemeSeqFps = Math.max( 1, options.fps ?? 8 );
			this.surface.markDirty();

		}

		return this;

	}

	/**
	 * Sets an explicit emotion badge override (`'blush'`, `'sweatDrop'`, `'sparkle'`,
	 * `'angerVein'`, `'heart'`, `'xEyes'`, or `null` to follow the active expression preset).
	 *
	 * @param {?string} badgeName - Emotion badge identifier or `null`.
	 * @return {Animated2DFaceRig} A reference to this face rig.
	 */
	setEmotionBadge( badgeName ) {

		this._emotionBadgeOverride = badgeName ?? null;
		this.surface.markDirty();
		return this;

	}

	/**
	 * Sets normalized 2D pupil gaze offsets in `[-1..1]`.
	 *
	 * @param {number} x - Horizontal gaze (`-1` viewer-left, `+1` viewer-right).
	 * @param {number} y - Vertical gaze (`-1` down, `+1` up).
	 * @return {Animated2DFaceRig} A reference to this face rig.
	 */
	setGaze( x, y ) {

		const nx = _clamp( Number.isFinite( x ) ? x : 0, - 1, 1 );
		const ny = _clamp( Number.isFinite( y ) ? y : 0, - 1, 1 );

		if ( nx !== this._gazeX || ny !== this._gazeY ) {

			this._gazeX = nx;
			this._gazeY = ny;
			this.surface.markDirty();

		}

		return this;

	}

	/**
	 * Computes normalized 2D pupil gaze offsets `(gazeX, gazeY)` from any 3D world-space
	 * target position relative to the 3D head's world transform, and applies them immediately.
	 *
	 * @param {(Vector3|Object|Array<number>)} worldPos - 3D target point in world space (or an `Object3D`).
	 * @param {?Object3D} [headObject=this.headObject] - 3D head node whose local `+Z` is forward.
	 * @return {{ gazeX: number, gazeY: number }} Computed normalized 2D gaze coordinates.
	 */
	lookAtWorld( worldPos, headObject = this.headObject ) {

		const head = headObject || this.headObject || this.mesh;

		if ( ! worldPos ) {

			return { gazeX: this._gazeX, gazeY: this._gazeY };

		}

		if ( worldPos.isObject3D ) {

			worldPos.updateWorldMatrix( true, false );
			worldPos.getWorldPosition( _vTarget );

		} else if ( worldPos.isVector3 ) {

			_vTarget.copy( worldPos );

		} else if ( Array.isArray( worldPos ) ) {

			_vTarget.set( worldPos[ 0 ] || 0, worldPos[ 1 ] || 0, worldPos[ 2 ] || 0 );

		} else {

			_vTarget.set( worldPos.x || 0, worldPos.y || 0, worldPos.z || 0 );

		}

		if ( head && head.isObject3D ) {

			head.updateWorldMatrix( true, false );
			_mInvWorld.copy( head.matrixWorld ).invert();
			_vLocal.copy( _vTarget ).applyMatrix4( _mInvWorld );

			// Offset relative to attached face patch center when present
			if ( this.mesh && this.mesh.parent === head ) {

				_vLocal.sub( this.mesh.position );

			}

		} else {

			_vHeadPos.set( 0, 0, 0 );
			_vLocal.copy( _vTarget ).sub( _vHeadPos );

		}

		const forwardZ = Math.max( 0.05, _vLocal.z );
		const yaw = Math.atan2( _vLocal.x, forwardZ );
		const horizDist = Math.hypot( _vLocal.x, forwardZ );
		const pitch = Math.atan2( _vLocal.y, Math.max( 0.05, horizDist ) );

		const gazeX = _clamp( yaw / Math.max( EPS, this.maxYawRad ), - 1, 1 );
		const gazeY = _clamp( pitch / Math.max( EPS, this.maxPitchRad ), - 1, 1 );

		this.setGaze( gazeX, gazeY );

		return { gazeX, gazeY };

	}

	/**
	 * Pure-time deterministic automatic blink evaluator (periodic blinks + occasional natural
	 * double-blinks computed solely from `timeSeconds` and `this.seed`).
	 *
	 * @param {number} timeSeconds - Timeline timestamp in seconds.
	 * @return {number} Blink closure amount in `[0..1]`.
	 */
	evaluateAutoBlink( timeSeconds ) {

		if ( ! this.autoBlink ) return 0;

		const interval = this.blinkInterval;
		const dur = this.blinkDuration;
		const epoch = Math.floor( timeSeconds / interval );
		let maxBlink = 0;

		for ( let e = epoch - 1; e <= epoch + 1; e ++ ) {

			const hPos = _hash01( this.seed, e, 11 );
			const hDouble = _hash01( this.seed, e, 29 );
			const center = ( e + 0.22 + hPos * 0.56 ) * interval;

			const b1 = _evaluateBlinkPulse( timeSeconds, center, dur );
			if ( b1 > maxBlink ) maxBlink = b1;

			// Natural ~22% double-blink cadence
			if ( hDouble < 0.22 ) {

				const b2 = _evaluateBlinkPulse( timeSeconds, center + dur * 1.55, dur * 0.88 );
				if ( b2 > maxBlink ) maxBlink = b2;

			}

		}

		return maxBlink;

	}

	/**
	 * Pure-time deterministic subtle micro-saccade gaze offset evaluator.
	 *
	 * @param {number} timeSeconds - Timeline timestamp in seconds.
	 * @param {{ x: number, y: number }} out - Output target object.
	 * @return {{ x: number, y: number }} Micro-saccade offset in normalized gaze units.
	 */
	_evaluateSaccades( timeSeconds, out ) {

		if ( ! this.autoSaccades ) {

			out.x = 0;
			out.y = 0;
			return out;

		}

		const period = 1.25;
		const idx = Math.floor( timeSeconds / period );
		const localT = timeSeconds - idx * period;
		const transition = 0.065;

		const prevX = ( _hash01( this.seed, idx - 1, 71 ) * 2 - 1 ) * 0.075;
		const prevY = ( _hash01( this.seed, idx - 1, 97 ) * 2 - 1 ) * 0.045;
		const nextX = ( _hash01( this.seed, idx, 71 ) * 2 - 1 ) * 0.075;
		const nextY = ( _hash01( this.seed, idx, 97 ) * 2 - 1 ) * 0.045;

		const u = localT < transition ? _smoothstep( localT / transition ) : 1;
		out.x = _lerp( prevX, nextX, u );
		out.y = _lerp( prevY, nextY, u );
		return out;

	}

	_evaluateExpressionAt( timeSeconds, outPose ) {

		const keys = this._expressionKeyframes;
		const neutral = FACE_2D_EXPRESSIONS.NEUTRAL;

		if ( keys.length === 0 ) {

			const preset = FACE_2D_EXPRESSIONS[ this._baseExpression ] || neutral;
			const w = this._baseExpressionWeight;

			for ( let i = 0; i < _EXPR_NUMERIC_KEYS.length; i ++ ) {

				const k = _EXPR_NUMERIC_KEYS[ i ];
				outPose[ k ] = _lerp( neutral[ k ], preset[ k ], w );

			}

			outPose.emotionBadge = w >= 0.5 ? preset.emotionBadge : neutral.emotionBadge;
			return this._baseExpression;

		}

		if ( keys.length === 1 || timeSeconds <= keys[ 0 ].time ) {

			const p = keys[ 0 ].preset;

			for ( let i = 0; i < _EXPR_NUMERIC_KEYS.length; i ++ ) {

				const k = _EXPR_NUMERIC_KEYS[ i ];
				outPose[ k ] = p[ k ];

			}

			outPose.emotionBadge = p.emotionBadge;
			return keys[ 0 ].name;

		}

		// Find latest keyframe at or before timeSeconds
		let activeIdx = 0;

		for ( let i = 0; i < keys.length; i ++ ) {

			if ( keys[ i ].time <= timeSeconds + 1e-9 ) {

				activeIdx = i;

			} else {

				break;

			}

		}

		const curr = keys[ activeIdx ];
		const prev = activeIdx > 0 ? keys[ activeIdx - 1 ] : null;
		const elapsed = timeSeconds - curr.time;

		if ( prev && curr.transitionDuration > EPS && elapsed >= 0 && elapsed < curr.transitionDuration ) {

			const e = _smoothstep( elapsed / curr.transitionDuration );

			for ( let i = 0; i < _EXPR_NUMERIC_KEYS.length; i ++ ) {

				const k = _EXPR_NUMERIC_KEYS[ i ];
				outPose[ k ] = _lerp( prev.preset[ k ], curr.preset[ k ], e );

			}

			outPose.emotionBadge = e >= 0.5 ? curr.preset.emotionBadge : prev.preset.emotionBadge;
			return e >= 0.5 ? curr.name : prev.name;

		}

		for ( let i = 0; i < _EXPR_NUMERIC_KEYS.length; i ++ ) {

			const k = _EXPR_NUMERIC_KEYS[ i ];
			outPose[ k ] = curr.preset[ k ];

		}

		outPose.emotionBadge = curr.preset.emotionBadge;
		return curr.name;

	}

	_evaluateVisemeAt( timeSeconds, outVis ) {

		outVis.code = 'sil';
		outVis.speechWeight = 0;
		outVis.open = 0;
		outVis.width = 0.52;
		outVis.round = 0;
		outVis.teeth = 0;
		outVis.tongue = 0;
		outVis.lipPress = 0;

		// 1. Explicit manual viseme override takes priority
		if ( this._manualViseme !== null && this._manualVisemeIntensity > 0 ) {

			const shape = VISEME_2D_SHAPES[ this._manualViseme ] || VISEME_2D_SHAPES.sil;
			const w = this._manualVisemeIntensity;
			outVis.code = this._manualViseme;
			outVis.speechWeight = this._manualViseme === 'sil' ? 0 : w;
			outVis.open = shape.open * w;
			outVis.width = shape.width;
			outVis.round = shape.round * w;
			outVis.teeth = shape.teeth * w;
			outVis.tongue = shape.tongue * w;
			outVis.lipPress = shape.lipPress * w;
			return;

		}

		// 2. Native Rusty3JS LipSyncTrack evaluation (co-articulated blend of all 15 visemes!)
		if ( this._lipSyncTrack && typeof this._lipSyncTrack.evaluate === 'function' ) {

			const state = this._lipSyncTrack.evaluate( timeSeconds );

			if ( state && state.visemes ) {

				let sumW = 0;
				let openAcc = 0;
				let widthAcc = 0;
				let roundAcc = 0;
				let teethAcc = 0;
				let tongueAcc = 0;
				let pressAcc = 0;

				for ( let i = 1; i < VISEMES.length; i ++ ) {

					const code = VISEMES[ i ];
					const w = state.visemes[ code ] || 0;

					if ( w > 0 ) {

						const shape = VISEME_2D_SHAPES[ code ];
						sumW += w;
						openAcc += w * shape.open;
						widthAcc += w * shape.width;
						roundAcc += w * shape.round;
						teethAcc += w * shape.teeth;
						tongueAcc += w * shape.tongue;
						pressAcc += w * shape.lipPress;

					}

				}

				outVis.code = state.dominant || 'sil';

				if ( sumW > EPS ) {

					const inv = 1 / sumW;
					const clampedSum = _clamp( sumW, 0, 1 );
					outVis.speechWeight = clampedSum;
					outVis.open = _clamp( openAcc * inv * clampedSum, 0, 1 );
					outVis.width = widthAcc * inv;
					outVis.round = _clamp( roundAcc * inv * clampedSum, 0, 1 );
					outVis.teeth = _clamp( teethAcc * inv * clampedSum, 0, 1 );
					outVis.tongue = _clamp( tongueAcc * inv * clampedSum, 0, 1 );
					outVis.lipPress = _clamp( pressAcc * inv * clampedSum, 0, 1 );

				}

			}

			return;

		}

		// 3. Explicit viseme array sequence
		if ( this._visemeSequence && this._visemeSequence.length > 0 ) {

			const seq = this._visemeSequence;
			let code = 'sil';
			let intensity = 1;

			if ( typeof seq[ 0 ] === 'string' ) {

				const idx = Math.floor( timeSeconds * this._visemeSeqFps + 1e-9 );
				if ( idx >= 0 && idx < seq.length ) code = seq[ idx ];

			} else {

				for ( let i = 0; i < seq.length; i ++ ) {

					const item = seq[ i ];
					if ( ! item ) continue;
					const start = item.start ?? item.time ?? 0;
					const end = item.end ?? ( start + ( item.duration ?? ( 1 / this._visemeSeqFps ) ) );

					if ( timeSeconds >= start && timeSeconds < end ) {

						code = item.viseme || 'sil';
						intensity = item.intensity ?? 1;
						break;

					}

				}

			}

			const shape = VISEME_2D_SHAPES[ code ] || VISEME_2D_SHAPES.sil;
			outVis.code = code;
			outVis.speechWeight = code === 'sil' ? 0 : _clamp( intensity, 0, 1 );
			outVis.open = shape.open * outVis.speechWeight;
			outVis.width = shape.width;
			outVis.round = shape.round * outVis.speechWeight;
			outVis.teeth = shape.teeth * outVis.speechWeight;
			outVis.tongue = shape.tongue * outVis.speechWeight;
			outVis.lipPress = shape.lipPress * outVis.speechWeight;

		}

	}

	_paintFace( ctx ) {

		const W = this.surface.width;
		const H = this.surface.height;
		const pose = this._currentPose;
		const style = this._stylePreset;
		const pal = this.palette;

		switch ( this.styleName ) {

			case 'ANIME_CEL':
				_drawAnimeFace( ctx, W, H, pose, style, pal );
				break;

			case 'LEGO_MINIFIG':
				_drawLegoFace( ctx, W, H, pose, style, pal );
				break;

			case 'ROBOT_LED':
				_drawRobotLedFace( ctx, W, H, pose, style, pal );
				break;

			case 'MINIMAL_MOTION':
				_drawMinimalMotionFace( ctx, W, H, pose, style, pal );
				break;

			default:
				_drawPixarFace( ctx, W, H, pose, style, pal );
				break;

		}

	}

	/**
	 * Automatically measures `headObject` (works seamlessly on bare `SphereGeometry`,
	 * `CapsuleGeometry`, `StylizedCharacterBuilder` head bones, or `HeroCharacterStudio` heads),
	 * builds and parents a curved conformal face patch cleanly onto the front face with zero
	 * z-fighting, and returns the attached patch mesh.
	 *
	 * @param {Object3D} headObject - Target 3D head mesh, group, or bone.
	 * @param {Object} [options={}] - Optional attachment overrides forwarded to `Surface2DAnimation.attachToMesh()`.
	 * @return {Object3D} Attached conformal face patch `Mesh` (or `headObject` in `MATERIAL_MAP` mode).
	 */
	attachToHead( headObject, options = {} ) {

		if ( ! headObject || ! headObject.isObject3D ) {

			throw new Error( 'Animated2DFaceRig.attachToHead(): Expected a valid Three.js Object3D.' );

		}

		const craniumMesh = options.measureTarget ?? _findCraniumMesh( headObject );
		const projection = options.projection ?? options.mode ?? this.projection;

		const patchOptions = {
			...options,
			projection,
			measureTarget: craniumMesh,
			arcHorizontal: options.arcHorizontal ?? 1.22,
			arcVertical: options.arcVertical ?? 1.02,
			surfaceOffset: options.surfaceOffset ?? 0.004,
			name: options.name || `Animated2DFace_${ this.styleName }`
		};

		// Never leak 2D canvas pixel dimensions (`width`/`height`, e.g. 512x512) into 3D patch meter dimensions!
		if ( options.patchWidth !== undefined ) patchOptions.width = options.patchWidth;
		else delete patchOptions.width;
		if ( options.patchHeight !== undefined ) patchOptions.height = options.patchHeight;
		else delete patchOptions.height;

		const patchMesh = this.surface.attachToMesh( headObject, patchOptions );

		this.headObject = headObject;
		this.mesh = patchMesh;

		// Render initial face frame immediately so the texture is ready on frame 0
		this.evaluate( options.initialTime ?? 0 );

		return patchMesh;

	}

	/**
	 * Pure-time deterministic evaluation of expression, lip-sync viseme, automatic blink,
	 * micro-saccades, gaze, and 2D texture update at `timeSeconds`.
	 *
	 * Guarantees bit-identical state and pixel buffer output across arbitrary forward/backward
	 * timeline seeks.
	 *
	 * @param {number} [timeSeconds=0] - Timeline timestamp in seconds.
	 * @return {{
	 *   time: number,
	 *   expression: string,
	 *   viseme: string,
	 *   blinkAmount: number,
	 *   gazeX: number,
	 *   gazeY: number,
	 *   mouthOpen: number,
	 *   frameIndex: number
	 * }} Evaluated face state snapshot.
	 */
	evaluate( timeSeconds = 0 ) {

		const t = ( typeof timeSeconds === 'number' && Number.isFinite( timeSeconds ) ) ? timeSeconds : 0;
		const evalTime = this.stepFps > 0 ? Math.floor( t * this.stepFps + 1e-9 ) / this.stepFps : t;

		const pose = this._currentPose;
		const exprName = this._evaluateExpressionAt( evalTime, pose );

		const vis = {
			code: 'sil',
			speechWeight: 0,
			open: 0,
			width: 0.52,
			round: 0,
			teeth: 0,
			tongue: 0,
			lipPress: 0
		};
		this._evaluateVisemeAt( evalTime, vis );

		const blinkAmount = this.evaluateAutoBlink( evalTime );
		const saccade = { x: 0, y: 0 };
		this._evaluateSaccades( evalTime, saccade );

		// Apply blink multiplicatively onto both eyes (preserving winks!)
		pose.leftEyeOpen = _clamp( pose.leftEyeOpen * ( 1 - blinkAmount ), 0, 1.4 );
		pose.rightEyeOpen = _clamp( pose.rightEyeOpen * ( 1 - blinkAmount ), 0, 1.4 );

		// Combine explicit gaze with deterministic micro-saccades
		pose.gazeX = _clamp( this._gazeX + saccade.x, - 1, 1 );
		pose.gazeY = _clamp( this._gazeY + saccade.y, - 1, 1 );

		// Blend resting expression mouth with active speech viseme articulation
		const sw = vis.speechWeight;

		if ( sw > EPS ) {

			pose.mouthOpen = _lerp( pose.mouthOpen, vis.open, sw );
			pose.mouthWidth = _lerp( pose.mouthWidth, vis.width, sw );
			pose.mouthRound = vis.round;
			pose.mouthTeeth = vis.teeth;
			pose.mouthTongue = vis.tongue;
			pose.mouthLipPress = vis.lipPress;

		} else {

			pose.mouthRound = pose.mouthOpen > 0.7 && pose.mouthWidth < 0.5 ? 0.72 : 0.0;
			pose.mouthTeeth = pose.mouthOpen > 0.16 && pose.mouthCurve > 0.25 ? 0.75 : ( pose.mouthOpen > 0.3 ? 0.45 : 0 );
			pose.mouthTongue = pose.mouthOpen > 0.28 ? 0.65 : 0;
			pose.mouthLipPress = 0;

		}

		if ( this._emotionBadgeOverride !== null ) {

			pose.emotionBadge = this._emotionBadgeOverride;

		}

		pose.wavePhase = evalTime;

		const surfaceRes = this.surface.evaluate( t );

		return {
			time: t,
			expression: exprName,
			viseme: vis.code,
			blinkAmount,
			gazeX: pose.gazeX,
			gazeY: pose.gazeY,
			mouthOpen: pose.mouthOpen,
			frameIndex: surfaceRes.frameIndex
		};

	}

	/**
	 * Disposes the underlying {@link Surface2DAnimation}, detaches the conformal face patch,
	 * and restores any 3D features hidden by `attach2DFaceToCharacter()` if requested.
	 *
	 * @param {Object} [options={}] - Disposal options.
	 * @param {boolean} [options.restore3DFeatures=false] - When `true`, restores `.visible = true` on hidden 3D face parts.
	 */
	dispose( options = {} ) {

		if ( options.restore3DFeatures === true ) {

			for ( let i = 0; i < this.hiddenFeatures.length; i ++ ) {

				this.hiddenFeatures[ i ].visible = true;

			}

		}

		this.hiddenFeatures.length = 0;

		if ( this.surface ) {

			this.surface.dispose();

		}

		this.mesh = null;
		this.headObject = null;
		this._lipSyncTrack = null;
		this._visemeSequence = null;

	}

}

/**
 * Resolves the head `Object3D` node from a Rusty3JS character rig (`StylizedCharacterBuilder`,
 * `HeroCharacterStudio`, custom `{ parts: { head } }` wrapper) or a Three.js scene subtree / mesh.
 *
 * @private
 * @param {Object} characterOrHead - Character rig handle or Three.js `Object3D`.
 * @return {Object3D} Resolved head `Object3D`.
 */
function _resolveHeadNode( characterOrHead ) {

	if ( ! characterOrHead ) {

		throw new Error( 'attach2DFaceToCharacter(): Expected a character rig or Three.js Object3D.' );

	}

	if ( characterOrHead.parts && characterOrHead.parts.head && characterOrHead.parts.head.isObject3D ) {

		return characterOrHead.parts.head;

	}

	if ( characterOrHead.bones && characterOrHead.bones.head && characterOrHead.bones.head.isObject3D ) {

		return characterOrHead.bones.head;

	}

	if ( characterOrHead.head ) {

		if ( characterOrHead.head.isObject3D ) return characterOrHead.head;
		if ( characterOrHead.head.group && characterOrHead.head.group.isObject3D ) return characterOrHead.head.group;

	}

	const searchRoot = characterOrHead.isObject3D
		? characterOrHead
		: ( characterOrHead.root && characterOrHead.root.isObject3D ? characterOrHead.root : null );

	if ( ! searchRoot ) {

		throw new Error( 'attach2DFaceToCharacter(): Could not locate a valid Three.js head Object3D.' );

	}

	if ( searchRoot.isMesh ) return searchRoot;

	let exactHead = null;
	let fallbackHead = null;

	searchRoot.traverse( ( child ) => {

		if ( child === searchRoot ) return;
		const name = child.name || '';

		if ( ! exactHead && /^(head|headbone|mixamorighead)$/i.test( name ) ) {

			exactHead = child;

		} else if ( ! fallbackHead && _CRANIUM_PATTERN.test( name ) ) {

			fallbackHead = child;

		}

	} );

	return exactHead || fallbackHead || searchRoot;

}

/**
 * One-call convenience factory that automatically locates the head node on any character rig
 * (`character.parts?.head`, `character.bones?.head`, `character.head`, named `head`/`Head`
 * child, or a standalone head mesh), optionally hides existing 3D eyes/brows/mouth when
 * `hide3DFeatures: true`, creates an {@link Animated2DFaceRig}, and attaches it cleanly!
 *
 * @param {Object} characterOrHead - Character rig object or Three.js head `Object3D`.
 * @param {Object} [options={}] - Options forwarded to {@link Animated2DFaceRig} and `attachToHead()`.
 * @param {boolean} [options.hide3DFeatures=false] - Hides existing 3D eye, lid, lash, brow, lip, and mouth meshes on the head.
 * @return {Animated2DFaceRig} Configured and attached face rig (with `.mesh`, `.headObject`, `.hiddenFeatures`, `.surface`, `.texture`).
 */
function attach2DFaceToCharacter( characterOrHead, options = {} ) {

	const headNode = _resolveHeadNode( characterOrHead );
	const hiddenFeatures = [];

	if ( options.hide3DFeatures === true ) {

		headNode.traverse( ( child ) => {

			if ( child === headNode ) return;
			if ( child.userData && child.userData.isSurface2DPatch ) return;

			const name = child.name || '';

			if ( _FEATURE_3D_PATTERN.test( name ) && child.visible ) {

				child.visible = false;
				hiddenFeatures.push( child );

			}

		} );

	}

	const rig = new Animated2DFaceRig( options );
	rig.hiddenFeatures = hiddenFeatures;
	rig.attachToHead( headNode, options );

	return rig;

}

export {
	FACE_2D_STYLES,
	FACE_2D_EXPRESSIONS,
	VISEME_2D_SHAPES,
	Animated2DFaceRig,
	attach2DFaceToCharacter
};
