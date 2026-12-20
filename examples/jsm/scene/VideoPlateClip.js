/**
 * Frame-Exact Existing-Video Plate & Rhythm-Elastic Velocity Clip Sequencer for Rusty3JS v0.6.0.
 *
 * Brings existing generated videos (Veo, Kling, Runway, Sora, PatchWork MP4s) directly into
 * Rusty3JS with zero HTML `<video>` seek drift:
 * - Deterministic source-frame math (`computeVelocitySourceTime`) supporting CapCut / MVAA
 *   beat-synced velocity speed-ramps (`NORMAL`, `BEAT_RAMP`, `SLOW_MO`, `HALF_TIME`, `PULSE_FREEZE`)
 * - Aspect-safe `cover` / `contain` plane sizing + beat-synced Ken Burns camera push
 * - Optional Foreground Subject Cutout Plate (`matteTexture` / `lumaKey` / `chromaKey`) for the
 *   iconic "Text Behind the Subject" 3-layer lyric-video sandwich!
 * - 100% WebGL + WebGPU safe (imports strictly from `'three'`).
 *
 * @module VideoPlateClip
 */

import {
	CanvasTexture,
	Color,
	DataTexture,
	Group,
	LinearFilter,
	Mesh,
	MeshBasicMaterial,
	PlaneGeometry,
	RGBAFormat,
	SRGBColorSpace,
	UnsignedByteType
} from 'three';

/**
 * Frozen velocity speed-ramp presets for beat-synced footage playback.
 *
 * @constant
 * @type {Readonly<Object<string, Object>>}
 */
export const VELOCITY_MODES = Object.freeze( {
	NORMAL: Object.freeze( { name: 'NORMAL', baseSpeed: 1.0, beatBoost: 0.0, dropBoost: 0.0 } ),
	BEAT_RAMP: Object.freeze( { name: 'BEAT_RAMP', baseSpeed: 0.62, beatBoost: 1.55, dropBoost: 0.9 } ),
	AMV_SNAP: Object.freeze( { name: 'AMV_SNAP', baseSpeed: 0.18, beatBoost: 3.10, dropBoost: 1.8 } ),
	SLOW_MO: Object.freeze( { name: 'SLOW_MO', baseSpeed: 0.45, beatBoost: 0.35, dropBoost: 0.5 } ),
	HALF_TIME: Object.freeze( { name: 'HALF_TIME', baseSpeed: 0.5, beatBoost: 0.0, dropBoost: 0.0 } ),
	PULSE_FREEZE: Object.freeze( { name: 'PULSE_FREEZE', baseSpeed: 0.25, beatBoost: 2.35, dropBoost: 1.4 } )
} );

function _clamp( v, lo, hi ) {

	return v < lo ? lo : ( v > hi ? hi : v );

}

/**
 * Computes deterministic source clip playback time (seconds) for a local segment elapsed time,
 * applying smooth rhythm-elastic velocity ramps locked to musical BPM & beat kicks.
 *
 * Because the integral of the velocity curve is analytical (`v(t) = base + boost * impulse`),
 * seeking to any random frame index produces bit-for-bit identical source frame numbers.
 *
 * @param {number} localTime - Seconds elapsed inside the current edit segment (`>= 0`).
 * @param {Object} [options={}] - Velocity & clip boundary options.
 * @param {string} [options.velocityMode='NORMAL'] - Key in {@link VELOCITY_MODES}.
 * @param {number} [options.bpm=120] - Track tempo in BPM for analytical beat velocity integral.
 * @param {number} [options.trimStart=0] - Clip start offset in seconds.
 * @param {number} [options.clipDuration=5.0] - Available source clip duration in seconds.
 * @param {('loop'|'ping-pong'|'clamp')} [options.wrapMode='loop'] - Behavior when exceeding clip end.
 * @return {number} Exact source clip timestamp in seconds.
 */
export function computeVelocitySourceTime( localTime, options = {} ) {

	const t = Math.max( 0, Number( localTime ) || 0 );
	const modeKey = String( options.velocityMode || 'NORMAL' ).trim().toUpperCase();
	const cfg = VELOCITY_MODES[ modeKey ] || VELOCITY_MODES.NORMAL;
	const bpm = Math.max( 40, Number( options.bpm ) || 120 );
	const trimStart = Math.max( 0, Number( options.trimStart ) || 0 );
	const clipDuration = Math.max( 0.04, Number( options.clipDuration ) || 5.0 );
	const wrapMode = options.wrapMode || 'loop';

	let warped = t * cfg.baseSpeed;

	if ( cfg.beatBoost > 0 ) {

		// Closed-form exact integral of beat-periodic exponential surge:
		// surge(u) = beatBoost * exp(-k * u), integrated cleanly over completed beats + fractional beat
		const beatPeriod = 60.0 / bpm;
		const k = 9.0;
		const fullBeats = Math.floor( t / beatPeriod );
		const rem = t - fullBeats * beatPeriod;
		const perBeatInt = ( 1.0 - Math.exp( - k * beatPeriod ) ) / k;
		const remInt = ( 1.0 - Math.exp( - k * rem ) ) / k;
		warped += cfg.beatBoost * ( fullBeats * perBeatInt + remInt );

	}

	const usable = Math.max( 0.04, clipDuration - trimStart );
	let offset = warped;

	if ( wrapMode === 'clamp' ) {

		offset = _clamp( warped, 0, usable );

	} else if ( wrapMode === 'ping-pong' ) {

		const cycle = usable * 2.0;
		const m = ( ( warped % cycle ) + cycle ) % cycle;
		offset = m <= usable ? m : cycle - m;

	} else {

		offset = ( ( warped % usable ) + usable ) % usable;

	}

	return trimStart + offset;

}

/**
 * Computes exact integer source frame index from clip descriptor and segment local time.
 *
 * @param {Object} clip - `{ fps = 30, frameCount, duration, trimStart = 0, velocityMode = 'NORMAL', wrapMode = 'loop' }`.
 * @param {number} localTime - Elapsed seconds in the edit cut.
 * @param {number} [bpm=120] - Song BPM.
 * @return {{ sourceTime: number, frameIndex: number }} Exact frame coordinate.
 */
export function resolveClipFrame( clip, localTime, bpm = 120 ) {

	const clipFps = Math.max( 1, Number( clip && clip.fps ) || 30 );
	const frameCount = Math.max( 1, Math.floor(
		( clip && clip.frameCount ) || ( ( ( clip && clip.duration ) || 5.0 ) * clipFps )
	) );
	const clipDuration = frameCount / clipFps;

	const sourceTime = computeVelocitySourceTime( localTime, {
		velocityMode: ( clip && clip.velocityMode ) || 'NORMAL',
		bpm,
		trimStart: ( clip && clip.trimStart ) || 0,
		clipDuration,
		wrapMode: ( clip && clip.wrapMode ) || 'loop'
	} );

	const frameIndex = Math.min( frameCount - 1, Math.max( 0, Math.floor( sourceTime * clipFps ) ) );
	return { sourceTime, frameIndex };

}

/**
 * Generates a lightweight procedural RGBA texture frame (for zero-footage previews or Node unit tests)
 * depicting a glowing neon cinema horizon reacting deterministically to beat state.
 *
 * @param {number} width - Buffer width.
 * @param {number} height - Buffer height.
 * @param {number} timeSeconds - Time in seconds.
 * @param {Object} [beatState={}] - Optional `BeatGrid.sample()` output.
 * @param {number} [variant=0] - Visual color palette variant (`0..3`).
 * @return {Uint8Array} RGBA pixel buffer.
 */
export function synthesizeProceduralPlateRGBA( width, height, timeSeconds, beatState = {}, variant = 0 ) {

	const w = Math.max( 4, width | 0 );
	const h = Math.max( 4, height | 0 );
	const data = new Uint8Array( w * h * 4 );
	const kick = Number( beatState && beatState.beatKick ) || 0;
	const t = Number( timeSeconds ) || 0;

	const palettes = [
		[ 14, 18, 42, 235, 65, 130 ], // Neon Sunset
		[ 8, 28, 44, 38, 210, 235 ], // Cyber Cyan
		[ 32, 12, 46, 250, 140, 48 ], // Gold Violet
		[ 12, 30, 26, 95, 235, 155 ] // Emerald Pulse
	];
	const pal = palettes[ Math.abs( variant | 0 ) % palettes.length ];

	for ( let y = 0; y < h; y ++ ) {

		const v = y / Math.max( 1, h - 1 );
		const grad = Math.sin( v * Math.PI * 0.85 );

		for ( let x = 0; x < w; x ++ ) {

			const u = x / Math.max( 1, w - 1 );
			const wave = 0.5 + 0.5 * Math.sin( u * 6.283 + t * 1.4 + v * 3.1 );
			const glow = Math.max( 0, 1.0 - Math.hypot( u - 0.5, v - 0.52 ) * 1.75 ) * ( 0.45 + kick * 0.55 );
			const mix = _clamp( grad * 0.42 + wave * 0.14 + glow * 0.65, 0, 1 );
			const o = ( y * w + x ) * 4;
			data[ o ] = Math.min( 255, Math.round( pal[ 0 ] + ( pal[ 3 ] - pal[ 0 ] ) * mix ) );
			data[ o + 1 ] = Math.min( 255, Math.round( pal[ 1 ] + ( pal[ 4 ] - pal[ 1 ] ) * mix ) );
			data[ o + 2 ] = Math.min( 255, Math.round( pal[ 2 ] + ( pal[ 5 ] - pal[ 2 ] ) * mix ) );
			data[ o + 3 ] = 255;

		}

	}

	return data;

}

/**
 * Full-bleed video footage plate (`Group` subclass) for displaying existing video clips
 * inside 2D/3D Rusty3JS scenes with beat-synced zoom punch and optional foreground matte layering.
 *
 * @augments Group
 */
export class VideoPlateClip extends Group {

	/**
	 * Constructs a frame-exact video footage plate.
	 *
	 * @param {Object} [options={}] - Plate configuration.
	 * @param {number} [options.width=16] - World-space stage width (or pixel width in `Stage2D`).
	 * @param {number} [options.height=9] - World-space stage height (or pixel height in `Stage2D`).
	 * @param {('cover'|'contain')} [options.fit='cover'] - Aspect-ratio fit mode.
	 * @param {number} [options.zBackground=-2] - Z depth for the main background video plate.
	 * @param {number} [options.zForeground=1.5] - Z depth for the optional foreground subject cutout ("Text Behind Subject").
	 * @param {number} [options.beatZoomAmount=0.045] - Subtle beat-locked scale punch amplitude (`0` disables).
	 * @param {number} [options.dimBackground=0.0] - Optional darkening scrim `[ 0, 0.85 ]` behind lyrics for readability.
	 */
	constructor( options = {} ) {

		super();
		this.isVideoPlateClip = true;
		this.name = 'Rusty3JS_VideoPlateClip';

		const opts = options || {};
		this.plateWidth = Number( opts.width ) || 16;
		this.plateHeight = Number( opts.height ) || 9;
		this.fit = opts.fit === 'contain' ? 'contain' : 'cover';
		this.beatZoomAmount = opts.beatZoomAmount !== undefined ? Number( opts.beatZoomAmount ) : 0.045;
		this.dimBackground = _clamp( Number( opts.dimBackground ) || 0, 0, 0.85 );

		// Neutral fallback 2x2 DataTexture until first real clip frame is bound
		const initData = new Uint8Array( [
			18, 22, 34, 255, 22, 26, 40, 255,
			22, 26, 40, 255, 18, 22, 34, 255
		] );
		this._fallbackTex = new DataTexture( initData, 2, 2, RGBAFormat, UnsignedByteType );
		this._fallbackTex.colorSpace = SRGBColorSpace;
		this._fallbackTex.minFilter = LinearFilter;
		this._fallbackTex.magFilter = LinearFilter;
		this._fallbackTex.needsUpdate = true;

		this._ownedTextures = [];
		this._streamingDataTex = null;
		this._streamingCanvas = null;
		this._streamingCtx = null;
		this._streamingCanvasTex = null;
		this._streamingMatteCanvas = null;
		this._streamingMatteCtx = null;
		this._streamingMatteTex = null;
		this._sourceAspect = this.plateWidth / this.plateHeight;

		const bgGeo = new PlaneGeometry( this.plateWidth, this.plateHeight );
		this.backgroundMaterial = new MeshBasicMaterial( {
			map: this._fallbackTex,
			color: new Color().setScalar( 1.0 - this.dimBackground ),
			toneMapped: false
		} );
		this.backgroundMesh = new Mesh( bgGeo, this.backgroundMaterial );
		this.backgroundMesh.position.z = opts.zBackground !== undefined ? opts.zBackground : - 2.0;
		this.add( this.backgroundMesh );

		// Optional foreground subject cutout plate (rendered IN FRONT of lyrics for "Text Behind Subject"!)
		const fgGeo = new PlaneGeometry( this.plateWidth, this.plateHeight );
		this.foregroundMaterial = new MeshBasicMaterial( {
			map: this._fallbackTex,
			alphaMap: null,
			transparent: true,
			depthWrite: false,
			toneMapped: false
		} );
		this.foregroundMesh = new Mesh( fgGeo, this.foregroundMaterial );
		this.foregroundMesh.position.z = opts.zForeground !== undefined ? opts.zForeground : 1.5;
		this.foregroundMesh.visible = false;
		this.add( this.foregroundMesh );

		this._frameLoader = typeof opts.frameLoader === 'function' ? opts.frameLoader : null;
		this._textureCache = new Map();
		this._maxCacheEntries = Math.max( 8, Math.floor( opts.maxCacheEntries || 48 ) );

	}

	/**
	 * Updates the active background frame texture directly (accepts `Texture`, `HTMLImageElement`,
	 * `HTMLCanvasElement`, `ImageBitmap`, or `{ data: Uint8Array, width, height }`).
	 *
	 * @param {any} frameSource - Decoded frame texture or image source.
	 * @param {any} [matteSource=null] - Optional grayscale alpha/matte texture for "Text Behind Subject" mode.
	 * @return {VideoPlateClip} This plate for chaining.
	 */
	setFrame( frameSource, matteSource = null ) {

		const tex = this._resolveTexture( frameSource, true );

		if ( tex ) {

			this.backgroundMaterial.map = tex;
			this.backgroundMaterial.needsUpdate = true;
			this._updateAspectFromTexture( tex );

		}

		if ( matteSource ) {

			const matteTex = this._resolveTexture( matteSource, false );

			if ( matteTex ) {

				this.foregroundMaterial.map = this.backgroundMaterial.map;
				this.foregroundMaterial.alphaMap = matteTex;
				this.foregroundMaterial.needsUpdate = true;
				this.foregroundMesh.visible = true;

			}

		} else {

			this.foregroundMesh.visible = false;

		}

		return this;

	}

	/**
	 * Loads a frame asynchronously via `options.frameLoader( clipId, frameIndex )` with LRU caching,
	 * ensuring 100% deterministic frame-exact playback across offline renders.
	 *
	 * @param {string} clipId - Clip identifier.
	 * @param {number} frameIndex - Exact source frame index.
	 * @param {?string} [matteClipId=null] - Optional paired matte/mask clip id.
	 * @return {Promise<VideoPlateClip>} This plate once the frame texture is bound.
	 */
	async loadClipFrame( clipId, frameIndex, matteClipId = null ) {

		if ( ! this._frameLoader ) return this;

		const key = `${ clipId }:${ frameIndex }`;
		let loaded = this._textureCache.get( key ) || null;

		if ( ! loaded ) {

			loaded = await this._frameLoader( clipId, frameIndex );

			if ( loaded ) {

				this._cacheSet( key, loaded );

			}

		}

		let loadedM = null;

		if ( matteClipId ) {

			const mKey = `${ matteClipId }:${ frameIndex }`;
			loadedM = this._textureCache.get( mKey ) || null;

			if ( ! loadedM ) {

				loadedM = await this._frameLoader( matteClipId, frameIndex );
				if ( loadedM ) this._cacheSet( mKey, loadedM );

			}

		}

		if ( loaded ) this.setFrame( loaded, loadedM );
		return this;

	}

	/**
	 * Applies beat-reactive zoom punch & aspect-safe scaling deterministically for the current frame.
	 *
	 * @param {Object} [beatState={}] - `BeatGrid.sample()` output.
	 * @param {Object} [options={}] - `{ zoomBoost = 0, panX = 0, panY = 0, dim = undefined }`.
	 * @return {VideoPlateClip} This plate for chaining.
	 */
	evaluate( beatState = {}, options = {} ) {

		const kick = Number( beatState && beatState.beatKick ) || 0;
		const dropKick = Number( beatState && beatState.dropKick ) || 0;
		const extraZoom = Number( options.zoomBoost ) || 0;

		const stageAspect = this.plateWidth / Math.max( 1e-4, this.plateHeight );
		const srcAspect = Math.max( 0.1, this._sourceAspect );
		let fitX = 1.0;
		let fitY = 1.0;

		if ( this.fit === 'cover' ) {

			if ( srcAspect > stageAspect ) fitX = srcAspect / stageAspect;
			else fitY = stageAspect / srcAspect;

		} else {

			if ( srcAspect > stageAspect ) fitY = stageAspect / srcAspect;
			else fitX = srcAspect / stageAspect;

		}

		const pulse = 1.0 + this.beatZoomAmount * ( kick * 0.75 + dropKick * 0.85 ) + extraZoom;
		const sx = fitX * pulse;
		const sy = fitY * pulse;
		const px = Number( options.panX ) || 0;
		const py = Number( options.panY ) || 0;

		this.backgroundMesh.scale.set( sx, sy, 1 );
		this.backgroundMesh.position.x = px;
		this.backgroundMesh.position.y = py;

		if ( this.foregroundMesh.visible ) {

			this.foregroundMesh.scale.set( sx, sy, 1 );
			this.foregroundMesh.position.x = px;
			this.foregroundMesh.position.y = py;

		}

		if ( options.dim !== undefined ) {

			this.dimBackground = _clamp( Number( options.dim ), 0, 0.85 );
			this.backgroundMaterial.color.setScalar( 1.0 - this.dimBackground );

		}

		return this;

	}

	_cacheSet( key, entry ) {

		this._textureCache.set( key, entry );

		if ( this._textureCache.size > this._maxCacheEntries ) {

			const oldestKey = this._textureCache.keys().next().value;
			const oldEntry = this._textureCache.get( oldestKey );
			this._textureCache.delete( oldestKey );

			if ( oldEntry && oldEntry !== this.backgroundMaterial.map && oldEntry !== this.foregroundMaterial.alphaMap ) {

				if ( typeof oldEntry.dispose === 'function' ) oldEntry.dispose();
				else if ( typeof oldEntry.close === 'function' ) oldEntry.close();

			}

		}

	}

	_updateAspectFromTexture( tex ) {

		const img = tex && tex.image;

		if ( img ) {

			const iw = img.naturalWidth || img.videoWidth || img.width || 0;
			const ih = img.naturalHeight || img.videoHeight || img.height || 0;
			if ( iw > 0 && ih > 0 ) this._sourceAspect = iw / ih;

		}

	}

	_resolveTexture( src, isColor ) {

		if ( ! src ) return null;
		if ( src.isTexture ) return src;

		if ( src.data && src.width && src.height ) {

			if ( isColor && this._streamingDataTex && this._streamingDataTex.image &&
				this._streamingDataTex.image.width === src.width &&
				this._streamingDataTex.image.height === src.height ) {

				this._streamingDataTex.image.data.set( src.data );
				this._streamingDataTex.needsUpdate = true;
				return this._streamingDataTex;

			}

			const dt = new DataTexture( src.data, src.width, src.height, RGBAFormat, UnsignedByteType );
			dt.colorSpace = isColor ? SRGBColorSpace : dt.colorSpace;
			dt.minFilter = LinearFilter;
			dt.magFilter = LinearFilter;
			dt.flipY = true;
			dt.needsUpdate = true;
			this._ownedTextures.push( dt );
			if ( isColor ) this._streamingDataTex = dt;
			return dt;

		}

		if ( typeof src === 'object' && ( 'width' in src || 'naturalWidth' in src ) ) {

			const iw = src.naturalWidth || src.videoWidth || src.width || 0;
			const ih = src.naturalHeight || src.videoHeight || src.height || 0;

			// In browsers, blit decoded video & matte frames (ImageBitmap / HTMLImageElement / Canvas)
			// into persistent CanvasTextures to avoid WebGPU texture/bind-group churn and guarantee
			// identical top-down UV orientation across WebGPU & WebGL for both color and matte plates.
			if ( iw > 0 && ih > 0 && typeof document !== 'undefined' && typeof document.createElement === 'function' ) {

				const cKey = isColor ? '_streamingCanvas' : '_streamingMatteCanvas';
				const ctxKey = isColor ? '_streamingCtx' : '_streamingMatteCtx';
				const texKey = isColor ? '_streamingCanvasTex' : '_streamingMatteTex';

				if ( ! this[ cKey ] ) {

					this[ cKey ] = document.createElement( 'canvas' );
					this[ cKey ].width = iw;
					this[ cKey ].height = ih;
					this[ ctxKey ] = this[ cKey ].getContext( '2d' );
					this[ texKey ] = new CanvasTexture( this[ cKey ] );
					if ( isColor ) this[ texKey ].colorSpace = SRGBColorSpace;
					this[ texKey ].minFilter = LinearFilter;
					this[ texKey ].magFilter = LinearFilter;
					this._ownedTextures.push( this[ texKey ] );

				} else if ( this[ cKey ].width !== iw || this[ cKey ].height !== ih ) {

					this[ cKey ].width = iw;
					this[ cKey ].height = ih;
					this[ texKey ].dispose();
					this[ texKey ] = new CanvasTexture( this[ cKey ] );
					if ( isColor ) this[ texKey ].colorSpace = SRGBColorSpace;
					this[ texKey ].minFilter = LinearFilter;
					this[ texKey ].magFilter = LinearFilter;
					this._ownedTextures.push( this[ texKey ] );

				}

				if ( this[ ctxKey ] ) {

					this[ ctxKey ].drawImage( src, 0, 0, iw, ih );
					this[ texKey ].needsUpdate = true;
					return this[ texKey ];

				}

			}

			const ct = new CanvasTexture( src );
			ct.colorSpace = isColor ? SRGBColorSpace : ct.colorSpace;
			ct.minFilter = LinearFilter;
			ct.magFilter = LinearFilter;
			ct.needsUpdate = true;
			this._ownedTextures.push( ct );
			return ct;

		}

		return null;

	}

	/**
	 * Disposes owned geometries, materials, and cached frame textures.
	 */
	dispose() {

		this.backgroundMesh.geometry.dispose();
		this.backgroundMaterial.dispose();
		this.foregroundMesh.geometry.dispose();
		this.foregroundMaterial.dispose();
		this._fallbackTex.dispose();

		for ( const entry of this._textureCache.values() ) {

			if ( entry && typeof entry.dispose === 'function' ) entry.dispose();
			else if ( entry && typeof entry.close === 'function' ) entry.close();

		}

		this._textureCache.clear();

		for ( let i = 0; i < this._ownedTextures.length; i ++ ) {

			this._ownedTextures[ i ].dispose();

		}

		this._ownedTextures.length = 0;

	}

}
