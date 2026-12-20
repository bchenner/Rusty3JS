/**
 * WebGPU TSL Environmental Diegetic Lyric Compositor for Rusty3JS v0.7.0.
 *
 * Integrates 3D world-space lyrics (`DiegeticLyric3D`) physically INTO any existing video plate
 * so the lyrics inhabit the environment AND actively affect it — implementing professional
 * After Effects / Mocha / Nuke compositing techniques in one zero-`pow()` WebGPU pass:
 *
 * 1. **Real Environmental Light Spill / Relighting:** Multi-radius 2-ring Gaussian neon bloom
 *    casts colored bounce light directly onto surrounding video pixels (car metal, bricks, mist,
 *    puddles) modulated by actual surface luminance (`0.28 + 1.15 * videoLuma`).
 * 2. **Rippled Wet-Ground / Puddle Mirror Reflection:** Reflects glowing 3D lyrics below
 *    `groundHorizonY`, warping the reflection across real video surface gradients + animated rain
 *    ripples and blending onto wet roads / glossy floors.
 * 3. **Surface Bump Displacement & Shadow Inheritance:** Computes luminance Sobel gradients from
 *    the real video plate to displace wall/road lyrics around bricks & cracks and inherit scene
 *    shadows (`surfaceBlend`).
 * 4. **Directional Cast Shadow Catcher:** Projects a soft grounded shadow from floating 3D lyrics
 *    directly onto the real video environment behind/below them.
 * 5. **Beat-Triggered Environmental Shockwave:** Subtle radial air-refraction & puddle-ripple wave
 *    emanating from the glowing lyrics on heavy kicks & chorus drops.
 * 6. **Atmospheric Depth Haze, Light-Wrap & Foreground Occlusion:** Veils distant titles into sky
 *    fog and supports foreground matte/depth occlusion with authentic Hollywood silhouette light-wrap.
 *
 * @module EnvironmentalLyricNode
 */

import { Color, Node, Vector2, Vector3 } from 'three/webgpu';
import {
	Fn,
	abs,
	clamp,
	convertToTexture,
	cos,
	dot,
	float,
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
 * Frozen catalog of 6 cinema-grade environmental diegetic lyric integration presets.
 *
 * @constant
 * @type {Readonly<Object<string, Object>>}
 */
export const ENV_LYRIC_PRESETS = Object.freeze( {
	NEON_WET_STREET: Object.freeze( {
		id: 'NEON_WET_STREET',
		label: 'Neon Sign Over Wet Rainy Street (Spill + Puddle Reflections)',
		placement: 'FLOATING_3D_SIGN',
		recommendedStyle: 'NEON_SABER',
		lightSpillStrength: 0.78,
		lightSpillRadius: 0.078,
		reflectionStrength: 0.48,
		groundHorizonY: 0.61,
		reflectionStretch: 0.92,
		reflectionRipple: 0.0085,
		surfaceDisplace: 0.0025,
		surfaceBlend: 0.14,
		castShadowStrength: 0.30,
		castShadowOffset: [ 0.012, 0.026 ],
		shockwaveStrength: 0.005,
		hazeStrength: 0.08,
		hazeTint: [ 0.16, 0.22, 0.34 ],
		lightWrapStrength: 0.38,
		foregroundHeadlightWrap: 0.32
	} ),
	WALL_GRAFFITI_NEON: Object.freeze( {
		id: 'WALL_GRAFFITI_NEON',
		label: 'Glowing Wall Graffiti / Neon Mural (Brick Bump + Wall Spill)',
		placement: 'BUILDING_WALL',
		recommendedStyle: 'NEON_SABER',
		lightSpillStrength: 0.65,
		lightSpillRadius: 0.062,
		reflectionStrength: 0.12,
		groundHorizonY: 0.68,
		reflectionStretch: 0.8,
		reflectionRipple: 0.006,
		surfaceDisplace: 0.011,
		surfaceBlend: 0.42,
		castShadowStrength: 0.24,
		castShadowOffset: [ 0.008, 0.014 ],
		shockwaveStrength: 0.0025,
		hazeStrength: 0.06,
		hazeTint: [ 0.14, 0.16, 0.24 ],
		lightWrapStrength: 0.28,
		foregroundHeadlightWrap: 0.22
	} ),
	ROAD_PROJECTION: Object.freeze( {
		id: 'ROAD_PROJECTION',
		label: 'Wet Asphalt Street Projection (Road Grit + Puddle Sheen)',
		placement: 'ROAD_SURFACE',
		recommendedStyle: 'VIRAL_KINETIC',
		lightSpillStrength: 0.58,
		lightSpillRadius: 0.055,
		reflectionStrength: 0.36,
		groundHorizonY: 0.64,
		reflectionStretch: 0.88,
		reflectionRipple: 0.014,
		surfaceDisplace: 0.0095,
		surfaceBlend: 0.38,
		castShadowStrength: 0.14,
		castShadowOffset: [ 0.004, 0.008 ],
		shockwaveStrength: 0.0065,
		hazeStrength: 0.05,
		hazeTint: [ 0.12, 0.18, 0.28 ],
		lightWrapStrength: 0.30,
		foregroundHeadlightWrap: 0.48
	} ),
	HOLOGRAM_STAGE: Object.freeze( {
		id: 'HOLOGRAM_STAGE',
		label: '3D Holographic Stage Projection (Volumetric Bloom + Ground Shadow)',
		placement: 'FLOATING_3D_SIGN',
		recommendedStyle: 'GLITCH_VHS',
		lightSpillStrength: 0.82,
		lightSpillRadius: 0.075,
		reflectionStrength: 0.46,
		groundHorizonY: 0.60,
		reflectionStretch: 0.72,
		reflectionRipple: 0.009,
		surfaceDisplace: 0.003,
		surfaceBlend: 0.10,
		castShadowStrength: 0.38,
		castShadowOffset: [ 0.016, 0.036 ],
		shockwaveStrength: 0.007,
		hazeStrength: 0.10,
		hazeTint: [ 0.18, 0.30, 0.44 ],
		lightWrapStrength: 0.45,
		foregroundHeadlightWrap: 0.25
	} ),
	SKY_MONOLITH: Object.freeze( {
		id: 'SKY_MONOLITH',
		label: 'Monumental Sky Monolith (Atmospheric Haze + Distant Glow)',
		placement: 'SKY_MONOLITH',
		recommendedStyle: 'EDITORIAL_MAGAZINE',
		lightSpillStrength: 0.44,
		lightSpillRadius: 0.082,
		reflectionStrength: 0.28,
		groundHorizonY: 0.58,
		reflectionStretch: 0.65,
		reflectionRipple: 0.010,
		surfaceDisplace: 0.0015,
		surfaceBlend: 0.08,
		castShadowStrength: 0.12,
		castShadowOffset: [ 0.010, 0.022 ],
		shockwaveStrength: 0.002,
		hazeStrength: 0.28,
		hazeTint: [ 0.48, 0.42, 0.56 ],
		lightWrapStrength: 0.35,
		foregroundHeadlightWrap: 0.20
	} ),
	SUNLIT_BILLBOARD: Object.freeze( {
		id: 'SUNLIT_BILLBOARD',
		label: 'Daytime Architectural 3D Sign (Crisp Shadow + Sun Light-Wrap)',
		placement: 'BUILDING_WALL',
		recommendedStyle: 'EDITORIAL_MAGAZINE',
		lightSpillStrength: 0.24,
		lightSpillRadius: 0.045,
		reflectionStrength: 0.16,
		groundHorizonY: 0.66,
		reflectionStretch: 0.78,
		reflectionRipple: 0.005,
		surfaceDisplace: 0.006,
		surfaceBlend: 0.26,
		castShadowStrength: 0.48,
		castShadowOffset: [ 0.018, 0.032 ],
		shockwaveStrength: 0.0,
		hazeStrength: 0.09,
		hazeTint: [ 0.72, 0.68, 0.62 ],
		lightWrapStrength: 0.22,
		foregroundHeadlightWrap: 0.18
	} )
} );

function _toFloatU( v, fb ) {

	if ( v && v.isNode ) return v;
	return uniform( v !== undefined ? Number( v ) : fb );

}

function _toVec2U( v, fb ) {

	if ( v && v.isNode ) return v;
	if ( v && v.isVector2 ) return uniform( v.clone() );
	if ( Array.isArray( v ) && v.length >= 2 ) return uniform( new Vector2( v[ 0 ], v[ 1 ] ) );
	return uniform( new Vector2( fb[ 0 ], fb[ 1 ] ) );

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
 * WebGPU TSL Environmental Diegetic Lyric Integration Node (`Node` subclass).
 *
 * @augments Node
 */
export class EnvironmentalLyricNode extends Node {

	static get type() {

		return 'EnvironmentalLyricNode';

	}

	/**
	 * Constructs a live-uniform environmental lyric compositor node.
	 *
	 * @param {Node<vec4>} videoNode - Background existing-video plate color node.
	 * @param {Node<vec4>} lyricNode - Separate 3D diegetic lyric pass color node (RGBA over transparent background).
	 * @param {Object} [options={}] - Preset, occlusion matte, and optical tuning options.
	 */
	constructor( videoNode, lyricNode, options = {} ) {

		super( 'vec4' );
		this.isEnvironmentalLyricNode = true;

		const opts = options || {};
		const presetKey = String( opts.preset || 'NEON_WET_STREET' ).trim().toUpperCase();
		const preset = ENV_LYRIC_PRESETS[ presetKey ] || ENV_LYRIC_PRESETS.NEON_WET_STREET;

		this.presetName = preset.id;
		this.videoNode = nodeObject( videoNode );
		this.lyricNode = nodeObject( lyricNode );
		this.occlusionNode = opts.occlusionNode ? nodeObject( opts.occlusionNode ) : null;
		this.uvNode = opts.uvNode ? nodeObject( opts.uvNode ) : null;

		this.time = _toFloatU( opts.time, 0.0 );
		this.beatKick = _toFloatU( opts.beatKick, 0.0 );
		this.dropKick = _toFloatU( opts.dropKick, 0.0 );
		this.beatPhase = _toFloatU( opts.beatPhase, 0.0 );

		this.lightSpillStrength = _toFloatU( opts.lightSpillStrength, preset.lightSpillStrength );
		this.lightSpillRadius = _toFloatU( opts.lightSpillRadius, preset.lightSpillRadius );
		this.reflectionStrength = _toFloatU( opts.reflectionStrength, preset.reflectionStrength );
		this.groundHorizonY = _toFloatU( opts.groundHorizonY, preset.groundHorizonY );
		this.reflectionStretch = _toFloatU( opts.reflectionStretch, preset.reflectionStretch );
		this.reflectionRipple = _toFloatU( opts.reflectionRipple, preset.reflectionRipple );
		this.surfaceDisplace = _toFloatU( opts.surfaceDisplace, preset.surfaceDisplace );
		this.surfaceBlend = _toFloatU( opts.surfaceBlend, preset.surfaceBlend );
		this.castShadowStrength = _toFloatU( opts.castShadowStrength, preset.castShadowStrength );
		this.castShadowOffset = _toVec2U( opts.castShadowOffset, preset.castShadowOffset );
		this.shockwaveStrength = _toFloatU( opts.shockwaveStrength, preset.shockwaveStrength );
		this.hazeStrength = _toFloatU( opts.hazeStrength, preset.hazeStrength );
		this.hazeTint = _toVec3U( opts.hazeTint, preset.hazeTint );
		this.lightWrapStrength = _toFloatU( opts.lightWrapStrength, preset.lightWrapStrength );
		this.foregroundHeadlightWrap = _toFloatU( opts.foregroundHeadlightWrap, preset.foregroundHeadlightWrap );

		this._presetConfig = Object.assign( {}, preset, opts );

	}

	/**
	 * Hot-swaps an environmental preset from {@link ENV_LYRIC_PRESETS} live without shader recompilation.
	 *
	 * @param {string} presetName - Preset key.
	 * @return {EnvironmentalLyricNode} This node for chaining.
	 */
	setPreset( presetName ) {

		const key = String( presetName || 'NEON_WET_STREET' ).trim().toUpperCase();
		const p = ENV_LYRIC_PRESETS[ key ] || ENV_LYRIC_PRESETS.NEON_WET_STREET;
		this.presetName = p.id;
		this._presetConfig = Object.assign( {}, p );

		if ( this.lightSpillStrength.isUniformNode ) this.lightSpillStrength.value = p.lightSpillStrength;
		if ( this.lightSpillRadius.isUniformNode ) this.lightSpillRadius.value = p.lightSpillRadius;
		if ( this.reflectionStrength.isUniformNode ) this.reflectionStrength.value = p.reflectionStrength;
		if ( this.groundHorizonY.isUniformNode ) this.groundHorizonY.value = p.groundHorizonY;
		if ( this.reflectionStretch.isUniformNode ) this.reflectionStretch.value = p.reflectionStretch;
		if ( this.reflectionRipple.isUniformNode ) this.reflectionRipple.value = p.reflectionRipple;
		if ( this.surfaceDisplace.isUniformNode ) this.surfaceDisplace.value = p.surfaceDisplace;
		if ( this.surfaceBlend.isUniformNode ) this.surfaceBlend.value = p.surfaceBlend;
		if ( this.castShadowStrength.isUniformNode ) this.castShadowStrength.value = p.castShadowStrength;
		if ( this.castShadowOffset.isUniformNode ) this.castShadowOffset.value.set( p.castShadowOffset[ 0 ], p.castShadowOffset[ 1 ] );
		if ( this.shockwaveStrength.isUniformNode ) this.shockwaveStrength.value = p.shockwaveStrength;
		if ( this.hazeStrength.isUniformNode ) this.hazeStrength.value = p.hazeStrength;
		if ( this.hazeTint.isUniformNode ) this.hazeTint.value.set( p.hazeTint[ 0 ], p.hazeTint[ 1 ], p.hazeTint[ 2 ] );
		if ( this.lightWrapStrength.isUniformNode ) this.lightWrapStrength.value = p.lightWrapStrength;
		if ( this.foregroundHeadlightWrap.isUniformNode ) this.foregroundHeadlightWrap.value = p.foregroundHeadlightWrap;

		return this;

	}

	/**
	 * Synchronizes live beat-reactive environmental uniforms (`time`, `beatKick`, `dropKick`, `beatPhase`).
	 *
	 * @param {Object} [beatState={}] - `BeatGrid.sample()` output.
	 * @return {EnvironmentalLyricNode} This node for chaining.
	 */
	syncBeat( beatState = {} ) {

		if ( this.time.isUniformNode ) this.time.value = Number( beatState && beatState.time ) || 0;
		if ( this.beatKick.isUniformNode ) this.beatKick.value = Number( beatState && beatState.beatKick ) || 0;
		if ( this.dropKick.isUniformNode ) this.dropKick.value = Number( beatState && beatState.dropKick ) || 0;
		if ( this.beatPhase.isUniformNode ) this.beatPhase.value = Number( beatState && beatState.beatPhase ) || 0;
		return this;

	}

	setup() {

		const vidTex = convertToTexture( this.videoNode );
		const lyrTex = convertToTexture( this.lyricNode );
		const occTex = this.occlusionNode ? convertToTexture( this.occlusionNode ) : null;
		const baseUv = this.uvNode || screenUV;

		const timeU = this.time;
		const kickU = this.beatKick;
		const dropU = this.dropKick;
		const phaseU = this.beatPhase;
		const spillStrU = this.lightSpillStrength;
		const spillRadU = this.lightSpillRadius;
		const reflStrU = this.reflectionStrength;
		const horizonYU = this.groundHorizonY;
		const reflStretchU = this.reflectionStretch;
		const reflRippleU = this.reflectionRipple;
		const dispU = this.surfaceDisplace;
		const surfBlendU = this.surfaceBlend;
		const shadowStrU = this.castShadowStrength;
		const shadowOffU = this.castShadowOffset;
		const shockU = this.shockwaveStrength;
		const hazeStrU = this.hazeStrength;
		const hazeTintU = this.hazeTint;
		const wrapStrU = this.lightWrapStrength;
		const headlightWrapU = this.foregroundHeadlightWrap;

		const LUMA_W = vec3( 0.2126, 0.7152, 0.0722 );

		// Fixed 8-direction unit circle for 2-ring physical light-spill Gaussian gathering
		const dirs = [
			[ 1.0, 0.0 ],
			[ 0.7071, 0.7071 ],
			[ 0.0, 1.0 ],
			[ - 0.7071, 0.7071 ],
			[ - 1.0, 0.0 ],
			[ - 0.7071, - 0.7071 ],
			[ 0.0, - 1.0 ],
			[ 0.7071, - 0.7071 ]
		];

		const build = Fn( () => {

			// 1. Beat-triggered radial environmental shockwave / air-refraction on the video plate
			const centerDelta = baseUv.sub( vec2( 0.5, 0.45 ) );
			const radDist = dot( centerDelta, centerDelta ).add( 1e-4 ).sqrt();
			const ringPos = phaseU.mul( 0.65 ).add( 0.08 );
			const ringDist = abs( radDist.sub( ringPos ) );
			const ringEnv = float( 1.0 ).sub( smoothstep( float( 0.0 ), float( 0.14 ), ringDist ) );
			const waveAmt = sin( radDist.mul( 42.0 ).sub( phaseU.mul( 12.56 ) ) )
				.mul( ringEnv )
				.mul( shockU )
				.mul( kickU.mul( 0.65 ).add( dropU.mul( 1.15 ) ) );
			const vidUv = clamp(
				baseUv.add( centerDelta.div( radDist ).mul( waveAmt ) ),
				vec2( 0.001, 0.001 ),
				vec2( 0.999, 0.999 )
			);

			const vidCenter = vidTex.sample( vidUv );
			const vidLuma = dot( vidCenter.rgb, LUMA_W );

			// 2. Real video luminance gradients (After Effects Displacement Map surface bump!)
			const epsX = vec2( 0.0025, 0.0 );
			const epsY = vec2( 0.0, 0.0044 );
			const lR = dot( vidTex.sample( clamp( vidUv.add( epsX ), vec2( 0.001 ), vec2( 0.999 ) ) ).rgb, LUMA_W );
			const lL = dot( vidTex.sample( clamp( vidUv.sub( epsX ), vec2( 0.001 ), vec2( 0.999 ) ) ).rgb, LUMA_W );
			const lD = dot( vidTex.sample( clamp( vidUv.add( epsY ), vec2( 0.001 ), vec2( 0.999 ) ) ).rgb, LUMA_W );
			const lU = dot( vidTex.sample( clamp( vidUv.sub( epsY ), vec2( 0.001 ), vec2( 0.999 ) ) ).rgb, LUMA_W );
			const surfGrad = vec2( lR.sub( lL ), lD.sub( lU ) );

			// 3. Multi-radius Environmental Light Spill / Relighting from glowing lyrics onto the scene!
			const aspectScale = vec2( 0.5625, 1.0 ); // keep circular bloom on 16:9
			const rInner = spillRadU.mul( 0.38 );
			const rOuter = spillRadU;

			let spillAccum = vec3( 0.0, 0.0, 0.0 );
			let spillAlpha = float( 0.0 );

			for ( let i = 0; i < dirs.length; i ++ ) {

				const d = vec2( dirs[ i ][ 0 ], dirs[ i ][ 1 ] ).mul( aspectScale );
				const uvIn = clamp( baseUv.add( d.mul( rInner ) ), vec2( 0.001 ), vec2( 0.999 ) );
				const uvOut = clamp( baseUv.add( d.mul( rOuter ) ), vec2( 0.001 ), vec2( 0.999 ) );
				const sIn = lyrTex.sample( uvIn );
				const sOut = lyrTex.sample( uvOut );

				spillAccum = spillAccum
					.add( sIn.rgb.mul( sIn.a ).mul( 0.62 ) )
					.add( sOut.rgb.mul( sOut.a ).mul( 0.38 ) );
				spillAlpha = spillAlpha
					.add( sIn.a.mul( 0.62 ) )
					.add( sOut.a.mul( 0.38 ) );

			}

			spillAccum = spillAccum.div( float( dirs.length ) );
			spillAlpha = spillAlpha.div( float( dirs.length ) );

			// 4. Directional Cast Shadow Catcher onto the real video environment
			const shUv0 = clamp( baseUv.sub( shadowOffU ), vec2( 0.001 ), vec2( 0.999 ) );
			const shUv1 = clamp( shUv0.add( vec2( 0.004, 0.004 ) ), vec2( 0.001 ), vec2( 0.999 ) );
			const shUv2 = clamp( shUv0.sub( vec2( 0.004, 0.004 ) ), vec2( 0.001 ), vec2( 0.999 ) );
			const shAlpha = lyrTex.sample( shUv0 ).a.mul( 0.5 )
				.add( lyrTex.sample( shUv1 ).a.mul( 0.25 ) )
				.add( lyrTex.sample( shUv2 ).a.mul( 0.25 ) );

			let sceneRGB = vidCenter.rgb.mul( float( 1.0 ).sub( shAlpha.mul( shadowStrU ) ) );

			// Apply real colored bounce light spill modulated by video surface reflectance!
			const beatGlowBoost = float( 1.0 ).add( kickU.mul( 0.45 ) ).add( dropU.mul( 0.65 ) );
			const surfaceCatch = float( 0.28 ).add( vidLuma.mul( 1.25 ) );
			sceneRGB = sceneRGB.add( spillAccum.mul( spillStrU ).mul( surfaceCatch ).mul( beatGlowBoost ) );

			// 5. Organic Rippled Wet-Ground / Puddle Mirror Reflection below groundHorizonY (top-down WebGPU UV!)
			const belowHorizon = smoothstep( horizonYU.sub( 0.02 ), horizonYU.add( 0.05 ), baseUv.y );
			const depthBelow = max( float( 0.0 ), baseUv.y.sub( horizonYU ) );
			const mirrorY = horizonYU.sub( depthBelow.mul( reflStretchU ) );
			// Multi-frequency organic wet-asphalt micro-ripple + real video puddle gradient distortion
			const r1 = sin( baseUv.y.mul( 145.0 ).sub( timeU.mul( 5.4 ) ).add( baseUv.x.mul( 42.0 ) ) );
			const r2 = cos( baseUv.y.mul( 235.0 ).add( timeU.mul( 3.7 ) ).sub( baseUv.x.mul( 78.0 ) ) );
			const rippleWaveX = r1.mul( 0.55 ).add( r2.mul( 0.45 ) )
				.mul( reflRippleU )
				.mul( float( 0.35 ).add( depthBelow.mul( 2.4 ) ) );
			const rippleWaveY = r2.mul( reflRippleU ).mul( 0.5 );
			const reflUv = clamp(
				vec2(
					baseUv.x.add( rippleWaveX ).add( surfGrad.x.mul( 0.045 ) ),
					mirrorY.add( rippleWaveY ).add( surfGrad.y.mul( 0.028 ) )
				),
				vec2( 0.001 ),
				vec2( 0.999 )
			);

			// 5-tap anisotropic glossy vertical smear + horizontal micro-spread for realistic wet asphalt streaks
			const smearY = float( 0.016 ).add( depthBelow.mul( 0.045 ) );
			const smearX = float( 0.006 ).add( depthBelow.mul( 0.014 ) );
			const refl0 = lyrTex.sample( reflUv );
			const refl1 = lyrTex.sample( clamp( reflUv.sub( vec2( smearX, smearY ) ), vec2( 0.001 ), vec2( 0.999 ) ) );
			const refl2 = lyrTex.sample( clamp( reflUv.add( vec2( smearX, smearY ) ), vec2( 0.001 ), vec2( 0.999 ) ) );
			const refl3 = lyrTex.sample( clamp( reflUv.sub( vec2( smearX.mul( - 0.7 ), smearY.mul( 1.9 ) ) ), vec2( 0.001 ), vec2( 0.999 ) ) );
			const refl4 = lyrTex.sample( clamp( reflUv.add( vec2( smearX.mul( - 0.7 ), smearY.mul( 1.9 ) ) ), vec2( 0.001 ), vec2( 0.999 ) ) );
			const reflRGB = refl0.rgb.mul( refl0.a ).mul( 0.32 )
				.add( refl1.rgb.mul( refl1.a ).mul( 0.22 ) )
				.add( refl2.rgb.mul( refl2.a ).mul( 0.22 ) )
				.add( refl3.rgb.mul( refl3.a ).mul( 0.12 ) )
				.add( refl4.rgb.mul( refl4.a ).mul( 0.12 ) );
			const reflFade = float( 1.0 ).sub( smoothstep( float( 0.01 ), float( 0.38 ), depthBelow ) );
			const puddleSheen = float( 0.36 ).add( vidLuma.mul( 1.05 ) );
			const inMirrorRange = smoothstep( float( 0.02 ), float( 0.12 ), mirrorY );

			sceneRGB = sceneRGB.add(
				reflRGB.mul( belowHorizon ).mul( reflFade ).mul( inMirrorRange ).mul( puddleSheen ).mul( reflStrU ).mul( beatGlowBoost )
			);

			// 6. Displaced & surface-integrated foreground 3D lyric pass
			const lyricUv = clamp(
				baseUv.add( surfGrad.mul( dispU ) ),
				vec2( 0.001 ),
				vec2( 0.999 )
			);
			const lyrSample = lyrTex.sample( lyricUv );

			// Surface texture & shadow inheritance (makes wall graffiti / road paint feel physically painted)
			const inheritedRGB = lyrSample.rgb.mul( float( 0.46 ).add( vidLuma.mul( 1.12 ) ) );
			let finalLyricRGB = mix( lyrSample.rgb, inheritedRGB, surfBlendU );

			// Atmospheric depth fog veiling (sky monoliths / distant signs blend into mist)
			finalLyricRGB = mix( finalLyricRGB, hazeTintU, hazeStrU );

			// Optional foreground occlusion matte + bright headlight specular wrap
			let occFactor = float( 0.0 );

			if ( occTex !== null ) {

				const rawOcc = occTex.sample( baseUv ).r;
				occFactor = smoothstep( float( 0.30 ), float( 0.65 ), rawOcc );

			}

			// Blazing car headlights / bright scene highlights subtly wrap in front of painted/projected lyrics
			const headlightMask = smoothstep( float( 0.84 ), float( 0.98 ), vidLuma ).mul( headlightWrapU );
			const lyricVisibility = clamp( lyrSample.a.mul( float( 1.0 ).sub( occFactor ) ), float( 0.0 ), float( 1.0 ) );

			let outRGB = mix( sceneRGB, finalLyricRGB, lyricVisibility );

			// Restore bright foreground headlights slightly over projected lyrics + add light-wrap around occluded subjects
			outRGB = mix( outRGB, max( outRGB, vidCenter.rgb ), headlightMask.mul( lyricVisibility ) );
			outRGB = outRGB.add( spillAccum.mul( occFactor ).mul( wrapStrU ).mul( beatGlowBoost ) );

			// Subtle shockwave rim glow on heavy beat drops
			outRGB = outRGB.add( spillAccum.mul( ringEnv ).mul( dropU ).mul( 0.35 ) );

			return vec4( max( outRGB, vec3( 0.0 ) ), float( 1.0 ) );

		} );

		return build();

	}

}

/**
 * Factory helper wrapping a video pass node and a 3D lyric pass node in an {@link EnvironmentalLyricNode}.
 *
 * @tsl
 * @function
 * @param {Node<vec4>} videoNode - Background existing-video plate color node.
 * @param {Node<vec4>} lyricNode - Separate 3D diegetic lyric pass color node.
 * @param {Object} [options={}] - Preset, occlusion matte, and optical options.
 * @return {EnvironmentalLyricNode} Live WebGPU environmental lyric compositor node.
 */
export function environmentalLyricComposite( videoNode, lyricNode, options = {} ) {

	return new EnvironmentalLyricNode( videoNode, lyricNode, options );

}
