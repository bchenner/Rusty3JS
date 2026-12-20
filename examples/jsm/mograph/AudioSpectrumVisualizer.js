/**
 * Zero-Asset Beat-Synced Audio Spectrum Visualizer for Rusty3JS v0.6.0 (WebGL + WebGPU).
 *
 * Single-draw-call `InstancedMesh` music visualizer supporting 4 signature music-video layouts:
 * - `RADIAL_RING` — Circular frequency crown pulsing around a central subject or title
 * - `LINEAR_BARS` — Classic bottom equalizer bars synced to sub-bass, mid, and treble energy
 * - `MIRROR_WAVE` — Symmetric center-mirrored soundbar ribbon
 * - `ORBIT_HALO` — Rotating 3D orbital equalizer ring for 3D lyric-fly scenes
 *
 * 100% pure-time deterministic (`evaluate( timeSeconds, beatState, audioSample )`) with zero
 * per-frame allocations.
 *
 * @module AudioSpectrumVisualizer
 */

import {
	BoxGeometry,
	Color,
	Group,
	InstancedMesh,
	Matrix4,
	MeshBasicMaterial,
	Quaternion,
	Vector3
} from 'three';

/**
 * Supported visualizer layout modes.
 *
 * @constant
 * @type {Readonly<Array<string>>}
 */
export const SPECTRUM_MODES = Object.freeze( [
	'RADIAL_RING',
	'LINEAR_BARS',
	'MIRROR_WAVE',
	'ORBIT_HALO'
] );

const _pos = /*@__PURE__*/ new Vector3();
const _quat = /*@__PURE__*/ new Quaternion();
const _scl = /*@__PURE__*/ new Vector3();
const _mat = /*@__PURE__*/ new Matrix4();
const _axisZ = /*@__PURE__*/ new Vector3( 0, 0, 1 );
const _axisY = /*@__PURE__*/ new Vector3( 0, 1, 0 );
const _cTmp = /*@__PURE__*/ new Color();

/**
 * Single-draw-call audio-reactive music spectrum visualizer (`Group` subclass).
 *
 * @augments Group
 */
export class AudioSpectrumVisualizer extends Group {

	/**
	 * Constructs a beat-synced audio spectrum visualizer.
	 *
	 * @param {Object} [options={}] - Visualizer options.
	 * @param {('RADIAL_RING'|'LINEAR_BARS'|'MIRROR_WAVE'|'ORBIT_HALO')} [options.mode='RADIAL_RING'] - Layout style.
	 * @param {number} [options.barCount=48] - Number of frequency bars (`8..128`).
	 * @param {number} [options.radius=2.6] - Ring/halo radius (used by `RADIAL_RING` & `ORBIT_HALO`).
	 * @param {number} [options.width=11.0] - Horizontal span (used by `LINEAR_BARS` & `MIRROR_WAVE`).
	 * @param {number} [options.barWidth=0.11] - Individual bar thickness.
	 * @param {number} [options.maxBarHeight=1.5] - Maximum bar height at peak amplitude.
	 * @param {number|string} [options.colorStart=0x00e5ff] - Low-frequency gradient start color.
	 * @param {number|string} [options.colorEnd=0xff2e63] - High-frequency gradient end color.
	 * @param {number} [options.opacity=0.88] - Bar material opacity.
	 */
	constructor( options = {} ) {

		super();
		this.isAudioSpectrumVisualizer = true;
		this.name = 'Rusty3JS_AudioSpectrumVisualizer';

		const opts = options || {};
		const reqMode = String( opts.mode || 'RADIAL_RING' ).trim().toUpperCase();
		this.mode = SPECTRUM_MODES.includes( reqMode ) ? reqMode : 'RADIAL_RING';
		this.barCount = Math.min( 128, Math.max( 8, Math.floor( opts.barCount || 48 ) ) );
		this.radius = Number( opts.radius ) || 2.6;
		this.spanWidth = Number( opts.width ) || 11.0;
		this.barWidth = Number( opts.barWidth ) || 0.11;
		this.maxBarHeight = Number( opts.maxBarHeight ) || 1.5;
		this.colorStart = new Color( opts.colorStart !== undefined ? opts.colorStart : 0x00e5ff );
		this.colorEnd = new Color( opts.colorEnd !== undefined ? opts.colorEnd : 0xff2e63 );

		const geo = new BoxGeometry( this.barWidth, 1.0, this.barWidth * 0.45 );
		this.material = new MeshBasicMaterial( {
			color: 0xffffff,
			transparent: true,
			opacity: opts.opacity !== undefined ? opts.opacity : 0.88,
			depthWrite: false,
			toneMapped: false
		} );
		this.mesh = new InstancedMesh( geo, this.material, this.barCount );

		for ( let i = 0; i < this.barCount; i ++ ) {

			const u = this.barCount > 1 ? i / ( this.barCount - 1 ) : 0;
			_cTmp.copy( this.colorStart ).lerp( this.colorEnd, u );
			this.mesh.setColorAt( i, _cTmp );

		}

		if ( this.mesh.instanceColor ) this.mesh.instanceColor.needsUpdate = true;
		this.add( this.mesh );
		this.evaluate( 0 );

	}

	/**
	 * Pure-time deterministic update of all spectrum bars from `beatState` and optional `audioSample`.
	 *
	 * @param {number} timeSeconds - Current playback time in seconds.
	 * @param {?Object} [beatState=null] - Optional `BeatGrid.sample()` output.
	 * @param {?Object} [audioSample=null] - Optional `AudioReactiveDriver.evaluate()` output (`{ bass, mid, treble, rms, onset }`).
	 * @return {AudioSpectrumVisualizer} This visualizer for chaining.
	 */
	evaluate( timeSeconds, beatState = null, audioSample = null ) {

		const t = Number( timeSeconds ) || 0;
		const kick = beatState ? ( Number( beatState.beatKick ) || 0 ) : 0;
		const drop = beatState ? ( Number( beatState.dropKick ) || 0 ) : 0;
		const energy = beatState ? ( Number( beatState.energy ) || 0.45 ) : 0.45;

		const bass = audioSample ? ( Number( audioSample.bass ) || 0 ) : Math.min( 1, kick * 0.85 + energy * 0.35 );
		const mid = audioSample ? ( Number( audioSample.mid ) || 0 ) : Math.min( 1, energy * 0.75 + kick * 0.3 );
		const treble = audioSample ? ( Number( audioSample.treble ) || 0 ) : Math.min( 1, ( beatState ? beatState.onset : 0.3 ) * 0.7 + 0.25 );

		const n = this.barCount;

		for ( let i = 0; i < n; i ++ ) {

			const u = n > 1 ? i / ( n - 1 ) : 0;
			// Symmetric spectral shaping: strong bass envelope + animated harmonic ripples
			const mirrorU = Math.abs( u * 2.0 - 1.0 );
			const bandAmp = mirrorU < 0.33
				? bass
				: ( mirrorU < 0.68 ? mid : treble );

			const ripple = 0.55 + 0.45 * Math.sin( i * 0.65 - t * 7.5 + kick * 2.2 ) * Math.cos( i * 0.28 + t * 3.1 );
			const hNorm = Math.min( 1.0, Math.max( 0.08, bandAmp * ( 0.55 + 0.55 * ripple ) + kick * 0.28 + drop * 0.32 ) );
			const h = hNorm * this.maxBarHeight;

			if ( this.mode === 'RADIAL_RING' ) {

				const ang = ( i / n ) * Math.PI * 2.0 + t * 0.22;
				const r = this.radius * ( 1.0 + kick * 0.06 ) + h * 0.5;
				_pos.set( Math.cos( ang ) * r, Math.sin( ang ) * r, 0 );
				_quat.setFromAxisAngle( _axisZ, ang - Math.PI * 0.5 );
				_scl.set( 1.0, h, 1.0 );

			} else if ( this.mode === 'ORBIT_HALO' ) {

				const ang = ( i / n ) * Math.PI * 2.0 + t * 0.45;
				const r = this.radius * ( 1.0 + kick * 0.05 );
				_pos.set( Math.cos( ang ) * r, h * 0.5, Math.sin( ang ) * r );
				_quat.setFromAxisAngle( _axisY, - ang );
				_scl.set( 1.0, h, 1.0 );

			} else if ( this.mode === 'MIRROR_WAVE' ) {

				const x = ( u - 0.5 ) * this.spanWidth;
				_pos.set( x, 0, 0 );
				_quat.identity();
				_scl.set( 1.0, h * 1.4, 1.0 );

			} else {

				// LINEAR_BARS (base-aligned along y = 0)
				const x = ( u - 0.5 ) * this.spanWidth;
				_pos.set( x, h * 0.5, 0 );
				_quat.identity();
				_scl.set( 1.0, h, 1.0 );

			}

			_mat.compose( _pos, _quat, _scl );
			this.mesh.setMatrixAt( i, _mat );

		}

		this.mesh.instanceMatrix.needsUpdate = true;
		return this;

	}

	/**
	 * Disposes owned geometry and material.
	 */
	dispose() {

		this.mesh.geometry.dispose();
		this.material.dispose();

	}

}
