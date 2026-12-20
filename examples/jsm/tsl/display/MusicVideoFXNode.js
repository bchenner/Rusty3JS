/**
 * WebGPU TSL Music-Video Post-Processing FX & Text-Behind-Subject Compositor for Rusty3JS v0.6.0.
 *
 * Implements the most iconic After Effects, CapCut Pro, and DaVinci Resolve music-video effects
 * in a single live-uniform WebGPU node graph (ZERO `pow()` hazards):
 * - **Beat Zoom-Punch:** Elastic radial zoom kick locked to downbeats & chorus drops
 * - **RGB Split & VHS Tracking Glitch:** Horizontal RGB chromatic separation, VHS scanlines, and
 *   beat-triggered horizontal glitch tearing
 * - **Liquid Wave Distortion:** After Effects *Turbulent Displace*-style organic wave warp
 * - **Flash-Hit Strobe Cut:** Crisp musical exposure flash decaying smoothly on beat cuts & drops
 * - **Warm Film Light-Leaks, Grain & Vignette:** Organic drifting lens leaks & subtle film grit
 * - **Text-Behind-Subject Compositor (`compositeBehindSubjectNode`):** 3-layer GPU sandwich
 *   placing animated lyrics cleanly behind a foreground subject matte mask!
 *
 * @module MusicVideoFXNode
 */

import { Color, Node, Vector3 } from 'three/webgpu';
import {
	Fn,
	clamp,
	convertToTexture,
	cos,
	dot,
	float,
	floor,
	fract,
	max,
	mix,
	nodeObject,
	screenUV,
	sin,
	smoothstep,
	uniform,
	vec2,
	vec3,
	vec4
} from 'three/tsl';

/**
 * Frozen catalog of 7 signature music-video FX look presets.
 *
 * @constant
 * @type {Readonly<Object<string, Object>>}
 */
export const MUSIC_VIDEO_FX_PRESETS = Object.freeze( {
	CLEAN_POP: Object.freeze( {
		id: 'CLEAN_POP',
		zoomPunch: 0.055,
		rgbSplit: 0.0018,
		glitchAmount: 0.0,
		vhsScanlines: 0.0,
		liquidWarp: 0.0,
		flashOnCut: 0.24,
		lightLeakStrength: 0.16,
		lightLeakTint: [ 1.0, 0.52, 0.24 ],
		grainAmount: 0.018,
		vignetteAmount: 0.22
	} ),
	HYPERPOP_GLITCH: Object.freeze( {
		id: 'HYPERPOP_GLITCH',
		zoomPunch: 0.10,
		rgbSplit: 0.0062,
		glitchAmount: 0.30,
		vhsScanlines: 0.16,
		liquidWarp: 0.005,
		flashOnCut: 0.45,
		lightLeakStrength: 0.18,
		lightLeakTint: [ 1.0, 0.18, 0.72 ],
		grainAmount: 0.032,
		vignetteAmount: 0.28
	} ),
	RETRO_VHS: Object.freeze( {
		id: 'RETRO_VHS',
		zoomPunch: 0.04,
		rgbSplit: 0.0042,
		glitchAmount: 0.20,
		vhsScanlines: 0.34,
		liquidWarp: 0.0035,
		flashOnCut: 0.20,
		lightLeakStrength: 0.30,
		lightLeakTint: [ 1.0, 0.45, 0.15 ],
		grainAmount: 0.052,
		vignetteAmount: 0.36
	} ),
	NEON_CLUB: Object.freeze( {
		id: 'NEON_CLUB',
		zoomPunch: 0.085,
		rgbSplit: 0.0030,
		glitchAmount: 0.08,
		vhsScanlines: 0.05,
		liquidWarp: 0.0,
		flashOnCut: 0.36,
		lightLeakStrength: 0.26,
		lightLeakTint: [ 0.18, 0.82, 1.0 ],
		grainAmount: 0.020,
		vignetteAmount: 0.28
	} ),
	DREAMY_LIQUID: Object.freeze( {
		id: 'DREAMY_LIQUID',
		zoomPunch: 0.035,
		rgbSplit: 0.0022,
		glitchAmount: 0.0,
		vhsScanlines: 0.0,
		liquidWarp: 0.011,
		flashOnCut: 0.16,
		lightLeakStrength: 0.36,
		lightLeakTint: [ 0.96, 0.56, 0.86 ],
		grainAmount: 0.022,
		vignetteAmount: 0.24
	} ),
	INDIE_FILM: Object.freeze( {
		id: 'INDIE_FILM',
		zoomPunch: 0.025,
		rgbSplit: 0.0014,
		glitchAmount: 0.0,
		vhsScanlines: 0.0,
		liquidWarp: 0.0,
		flashOnCut: 0.12,
		lightLeakStrength: 0.24,
		lightLeakTint: [ 1.0, 0.62, 0.28 ],
		grainAmount: 0.042,
		vignetteAmount: 0.32
	} ),
	HYPE_DROP: Object.freeze( {
		id: 'HYPE_DROP',
		zoomPunch: 0.12,
		rgbSplit: 0.0072,
		glitchAmount: 0.36,
		vhsScanlines: 0.12,
		liquidWarp: 0.006,
		flashOnCut: 0.55,
		lightLeakStrength: 0.22,
		lightLeakTint: [ 1.0, 0.28, 0.36 ],
		grainAmount: 0.026,
		vignetteAmount: 0.30
	} )
} );

function _toFloatU( v, fb ) {

	if ( v && v.isNode ) return v;
	return uniform( v !== undefined ? Number( v ) : fb );

}

function _toVec3U( v, fb ) {

	if ( v && v.isNode ) return v;
	if ( v && v.isColor ) return uniform( new Vector3( v.r, v.g, v.b ) );
	if ( v && v.isVector3 ) return uniform( v.clone() );
	if ( Array.isArray( v ) && v.length >= 3 ) return uniform( new Vector3( v[ 0 ], v[ 1 ], v[ 2 ] ) );
	if ( typeof v === 'number' || typeof v === 'string' ) {

		const c = new Color( v );
		return uniform( new Vector3( c.r, c.g, c.b ) );

	}

	return uniform( new Vector3( fb[ 0 ], fb[ 1 ], fb[ 2 ] ) );

}

/**
 * WebGPU TSL Music-Video Post-FX Node (`Node` subclass).
 *
 * @augments Node
 */
export class MusicVideoFXNode extends Node {

	static get type() {

		return 'MusicVideoFXNode';

	}

	/**
	 * Constructs a live-uniform music-video FX node.
	 *
	 * @param {Node<vec4>} inputNode - Upstream rendered scene or video plate color node.
	 * @param {Object} [options={}] - FX preset & tuning options.
	 */
	constructor( inputNode, options = {} ) {

		super( 'vec4' );
		this.isMusicVideoFXNode = true;

		const opts = options || {};
		const presetKey = String( opts.preset || 'CLEAN_POP' ).trim().toUpperCase();
		const preset = MUSIC_VIDEO_FX_PRESETS[ presetKey ] || MUSIC_VIDEO_FX_PRESETS.CLEAN_POP;

		this.presetName = preset.id;
		this.inputNode = nodeObject( inputNode );
		this.uvNode = opts.uvNode ? nodeObject( opts.uvNode ) : null;

		this.time = _toFloatU( opts.time, 0.0 );
		this.zoomPunch = _toFloatU( opts.zoomPunch, 0.0 );
		this.rgbSplit = _toFloatU( opts.rgbSplit, preset.rgbSplit );
		this.glitchAmount = _toFloatU( opts.glitchAmount, preset.glitchAmount );
		this.vhsScanlines = _toFloatU( opts.vhsScanlines, preset.vhsScanlines );
		this.liquidWarp = _toFloatU( opts.liquidWarp, preset.liquidWarp );
		this.flashAmount = _toFloatU( opts.flashAmount, 0.0 );
		this.flashColor = _toVec3U( opts.flashColor, [ 1.0, 0.98, 0.95 ] );
		this.lightLeakStrength = _toFloatU( opts.lightLeakStrength, preset.lightLeakStrength );
		this.lightLeakTint = _toVec3U( opts.lightLeakTint, preset.lightLeakTint );
		this.grainAmount = _toFloatU( opts.grainAmount, preset.grainAmount );
		this.vignetteAmount = _toFloatU( opts.vignetteAmount, preset.vignetteAmount );

		this._presetConfig = Object.assign( {}, preset, opts );

	}

	/**
	 * Applies a named preset from {@link MUSIC_VIDEO_FX_PRESETS} live without shader recompilation.
	 *
	 * @param {string} presetName - Preset key.
	 * @return {MusicVideoFXNode} This node for chaining.
	 */
	setPreset( presetName ) {

		const key = String( presetName || 'CLEAN_POP' ).trim().toUpperCase();
		const p = MUSIC_VIDEO_FX_PRESETS[ key ] || MUSIC_VIDEO_FX_PRESETS.CLEAN_POP;
		this.presetName = p.id;
		this._presetConfig = Object.assign( {}, p );

		if ( this.rgbSplit.isUniformNode ) this.rgbSplit.value = p.rgbSplit;
		if ( this.glitchAmount.isUniformNode ) this.glitchAmount.value = p.glitchAmount;
		if ( this.vhsScanlines.isUniformNode ) this.vhsScanlines.value = p.vhsScanlines;
		if ( this.liquidWarp.isUniformNode ) this.liquidWarp.value = p.liquidWarp;
		if ( this.lightLeakStrength.isUniformNode ) this.lightLeakStrength.value = p.lightLeakStrength;
		if ( this.lightLeakTint.isUniformNode ) this.lightLeakTint.value.set( p.lightLeakTint[ 0 ], p.lightLeakTint[ 1 ], p.lightLeakTint[ 2 ] );
		if ( this.grainAmount.isUniformNode ) this.grainAmount.value = p.grainAmount;
		if ( this.vignetteAmount.isUniformNode ) this.vignetteAmount.value = p.vignetteAmount;
		return this;

	}

	/**
	 * Updates all beat-reactive uniforms deterministically from `beatState` and optional `cutFlash` impulse.
	 *
	 * @param {Object} [beatState={}] - `BeatGrid.sample()` output.
	 * @param {number} [cutFlash=0] - Normalized cut flash decay in `[ 0, 1 ]`.
	 * @return {MusicVideoFXNode} This node for chaining.
	 */
	syncBeat( beatState = {}, cutFlash = 0 ) {

		const p = this._presetConfig;
		const t = Number( beatState && beatState.time ) || 0;
		const kick = Number( beatState && beatState.beatKick ) || 0;
		const downbeat = Number( beatState && beatState.downbeatKick ) || 0;
		const drop = Number( beatState && beatState.dropKick ) || 0;
		const flash = Math.max( 0, Math.min( 1, Number( cutFlash ) || 0 ) );

		if ( this.time.isUniformNode ) this.time.value = t;
		if ( this.zoomPunch.isUniformNode ) this.zoomPunch.value = ( p.zoomPunch || 0 ) * ( kick * 0.65 + downbeat * 0.55 + drop * 0.85 );
		if ( this.rgbSplit.isUniformNode ) this.rgbSplit.value = ( p.rgbSplit || 0 ) * ( 0.40 + kick * 0.55 + drop * 0.75 );
		if ( this.glitchAmount.isUniformNode ) this.glitchAmount.value = ( p.glitchAmount || 0 ) * ( 0.20 + drop * 1.10 + flash * 0.75 );
		if ( this.flashAmount.isUniformNode ) this.flashAmount.value = ( p.flashOnCut || 0 ) * Math.max( flash, drop * 0.65 );
		return this;

	}

	setup() {

		const texNode = convertToTexture( this.inputNode );
		const baseUv = this.uvNode || screenUV;
		const timeU = this.time;
		const zoomU = this.zoomPunch;
		const rgbU = this.rgbSplit;
		const glitchU = this.glitchAmount;
		const scanU = this.vhsScanlines;
		const liquidU = this.liquidWarp;
		const flashU = this.flashAmount;
		const flashColU = this.flashColor;
		const leakU = this.lightLeakStrength;
		const leakColU = this.lightLeakTint;
		const grainU = this.grainAmount;
		const vigU = this.vignetteAmount;

		const build = Fn( () => {

			// 1. Beat Zoom-Punch toward frame center
			const centered = baseUv.sub( vec2( 0.5, 0.5 ) );
			const zoomScale = float( 1.0 ).div( float( 1.0 ).add( clamp( zoomU, float( 0.0 ), float( 0.45 ) ) ) );
			let uv = centered.mul( zoomScale ).add( vec2( 0.5, 0.5 ) );

			// 2. Turbulent Liquid Wave Distortion (organic After Effects wave displacement)
			const wX = sin( uv.y.mul( 14.0 ).add( timeU.mul( 3.2 ) ) ).mul( cos( uv.x.mul( 8.0 ).sub( timeU.mul( 2.1 ) ) ) );
			const wY = cos( uv.x.mul( 12.0 ).add( timeU.mul( 2.7 ) ) ).mul( sin( uv.y.mul( 9.0 ).add( timeU.mul( 1.9 ) ) ) );
			uv = uv.add( vec2( wX, wY ).mul( liquidU ) );

			// 3. VHS / Hyperpop horizontal band glitch tear (100% deterministic hash, zero pow())
			const bandY = floor( uv.y.mul( 22.0 ) );
			const timeTick = floor( timeU.mul( 24.0 ) );
			const gHash = fract( sin( bandY.mul( 127.1 ).add( timeTick.mul( 311.7 ) ) ).mul( 43758.5453 ) );
			const tearMask = smoothstep( float( 0.84 ), float( 0.96 ), gHash );
			const tearOff = gHash.sub( 0.5 ).mul( 0.09 ).mul( tearMask ).mul( glitchU );
			uv = vec2( clamp( uv.x.add( tearOff ), float( 0.001 ), float( 0.999 ) ), clamp( uv.y, float( 0.001 ), float( 0.999 ) ) );

			// 4. Chromatic RGB Split (edge-biased radial spread so center lyrics stay crisp!)
			const rDist = dot( centered, centered );
			const split = rgbU.mul( float( 0.42 ).add( rDist.mul( 1.25 ) ) ).add( tearMask.mul( glitchU ).mul( 0.008 ) );
			const uvR = vec2( clamp( uv.x.add( split ), float( 0.001 ), float( 0.999 ) ), uv.y );
			const uvB = vec2( clamp( uv.x.sub( split ), float( 0.001 ), float( 0.999 ) ), uv.y );

			const colCenter = texNode.sample( uv );
			const rChan = texNode.sample( uvR ).r;
			const gChan = colCenter.g;
			const bChan = texNode.sample( uvB ).b;
			let rgb = vec3( rChan, gChan, bChan );

			// 5. VHS CRT Scanlines
			const scanWave = sin( baseUv.y.mul( 720.0 ).add( timeU.mul( 8.0 ) ) ).mul( 0.5 ).add( 0.5 );
			rgb = rgb.mul( float( 1.0 ).sub( scanU.mul( 0.28 ).mul( float( 1.0 ).sub( scanWave ) ) ) );

			// 6. Drifting Organic Film Light-Leak Overlay
			const leakCenter = vec2(
				float( 0.5 ).add( sin( timeU.mul( 0.75 ) ).mul( 0.42 ) ),
				float( 0.5 ).add( cos( timeU.mul( 0.55 ) ).mul( 0.38 ) )
			);
			const ld = baseUv.sub( leakCenter );
			const leakGlow = float( 1.0 ).sub( smoothstep( float( 0.0 ), float( 0.72 ), dot( ld, ld ) ) );
			const edgeBias = smoothstep( float( 0.12 ), float( 0.65 ), dot( centered, centered ) );
			rgb = rgb.add( leakColU.mul( leakGlow.mul( 0.55 ).add( edgeBias.mul( 0.45 ) ) ).mul( leakU ).mul( 0.55 ) );

			// 7. Rhythmic Cut / Drop Flash-Hit Exposure Pulse
			rgb = mix( rgb, rgb.add( flashColU.mul( 0.95 ) ), clamp( flashU, float( 0.0 ), float( 0.85 ) ) );

			// 8. Fine Film Grain & Optical Vignette (cuts away digital sterile look)
			const grainHash = fract( sin( dot( baseUv.mul( 480.0 ).add( vec2( timeU.mul( 13.7 ), timeU.mul( 7.3 ) ) ), vec2( 12.9898, 78.233 ) ) ).mul( 43758.5453 ) );
			rgb = rgb.add( vec3( grainHash.sub( 0.5 ).mul( grainU ) ) );

			const vig = float( 1.0 ).sub( smoothstep( float( 0.18 ), float( 0.78 ), rDist ).mul( vigU ) );
			rgb = max( rgb.mul( vig ), vec3( 0.0 ) );

			return vec4( rgb, colCenter.a );

		} );

		return build();

	}

}

/**
 * Factory helper wrapping `inputNode` in a {@link MusicVideoFXNode}.
 *
 * @tsl
 * @function
 * @param {Node<vec4>} inputNode - Upstream color node.
 * @param {Object} [options={}] - FX preset & uniform options.
 * @return {MusicVideoFXNode} Live WebGPU music-video FX node.
 */
export function musicVideoFX( inputNode, options = {} ) {

	return new MusicVideoFXNode( inputNode, options );

}

/**
 * Pure-TSL 3-layer **Text-Behind-Subject** GPU compositor (zero `pow()` hazards).
 *
 * Sandwiches animated lyrics (`lyricOverlayNode`) cleanly between the background video plate
 * (`bgVideoNode`) and the foreground subject cutout defined by `subjectMatteNode` (`[0, 1]` mask).
 *
 * @tsl
 * @function
 * @param {Node<vec4>} bgVideoNode - Full background video plate color node.
 * @param {Node<vec4>} lyricOverlayNode - Transparent RGBA kinetic lyric overlay node.
 * @param {Node<float>|Node<vec4>} subjectMatteNode - Foreground subject matte mask (`0 = background`, `1 = foreground subject`).
 * @param {Object} [options={}] - `{ matteThreshold = 0.35, matteSoftness = 0.18, lyricOpacity = 1.0 }`.
 * @return {Node<vec4>} Composited Text-Behind-Subject color node.
 */
export function compositeBehindSubjectNode( bgVideoNode, lyricOverlayNode, subjectMatteNode, options = {} ) {

	const opts = options || {};
	const bg = nodeObject( bgVideoNode );
	const lyr = nodeObject( lyricOverlayNode );
	const rawMask = nodeObject( subjectMatteNode );
	const thresh = _toFloatU( opts.matteThreshold, 0.35 );
	const soft = _toFloatU( opts.matteSoftness, 0.18 );
	const opacity = _toFloatU( opts.lyricOpacity, 1.0 );

	const build = Fn( () => {

		const maskScalar = rawMask.r !== undefined ? rawMask.r : rawMask;
		const fgMask = smoothstep( thresh.sub( soft.mul( 0.5 ) ), thresh.add( soft.mul( 0.5 ) ), maskScalar );
		const lyricAlpha = clamp( lyr.a.mul( opacity ), float( 0.0 ), float( 1.0 ) );
		// Step 1: Blend lyrics over background video
		const withLyrics = mix( bg.rgb, lyr.rgb, lyricAlpha );
		// Step 2: Restore foreground subject cleanly ON TOP of lyrics!
		const finalRGB = mix( withLyrics, bg.rgb, fgMask );
		return vec4( finalRGB, float( 1.0 ) );

	} );

	return build();

}
