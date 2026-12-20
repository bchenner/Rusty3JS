/**
 * Diegetic 3D World-Space Environmental Lyric Director for Rusty3JS v0.7.0.
 *
 * Replaces flat 2D screen-glued captions with physically embedded 3D environmental typography
 * inspired by After Effects 3D Camera Tracker, Mocha Pro Planar Tracking, Element 3D, and
 * arXiv trajectory-aligned video text integration:
 *
 * - **6 World-Space Environmental Placements (`DIEGETIC_PLACEMENTS`):**
 *   `FLOATING_3D_SIGN` (extruded multi-layer 3D glowing neon sign over street/set),
 *   `ROAD_SURFACE` (projected flat onto wet asphalt receding into perspective vanishing point),
 *   `BUILDING_WALL` (perspective-pinned onto an architectural facade/alley wall),
 *   `SKY_MONOLITH` (monumental towering cinema titles behind horizon/skyline),
 *   `PLANAR_QUAD` (Mocha-style 4-corner arbitrary perspective pin),
 *   `WORLD_STAGE` (custom 3D world position/rotation/scale inside any native 3D Rusty3JS scene).
 * - **Real 3D Extruded Depth Slabs:** Stacks subtle metallic/neon back-bevel layers so angled
 *   3D camera views show genuine physical thickness instead of a paper-thin billboard!
 * - **Camera-Tracked World Anchoring:** Accepts a `CameraMotionTrack` (tracked from an existing
 *   MP4 via Rust/WASM LK optical flow) so lyrics move physically WITH the real camera!
 * - **Live 3D Scene Relighting (`enableSceneLights`):** In native 3D Rusty3JS scenes, mounts
 *   paired dynamic `PointLight`s matching the active lyric's glow color & beat intensity so
 *   the lyrics physically illuminate 3D cars, buildings, and wet roads!
 *
 * 100% WebGL + WebGPU safe (imports strictly from `'three'`).
 *
 * @module DiegeticLyric3D
 */

import {
	Color,
	DoubleSide,
	Group,
	Mesh,
	MeshBasicMaterial,
	PlaneGeometry,
	PointLight
} from 'three';

import { LYRIC_EDIT_STYLES, LyricVideoDirector } from './LyricVideoDirector.js';

/**
 * Frozen catalog of 6 physical 3D environmental lyric placements.
 *
 * @constant
 * @type {Readonly<Object<string, Object>>}
 */
export const DIEGETIC_PLACEMENTS = Object.freeze( {
	FLOATING_3D_SIGN: Object.freeze( {
		id: 'FLOATING_3D_SIGN',
		label: 'Floating 3D Extruded Neon Sign (Over Street / Subject)',
		position: [ 0.0, 1.38, - 1.35 ],
		rotation: [ - 0.06, - 0.14, 0.0 ],
		scale: 0.94,
		extrusionLayers: 6,
		extrusionDepth: 0.22,
		cameraTrackGain: 1.0,
		parallaxYaw: 0.14,
		lightIntensity: 18.0
	} ),
	ROAD_SURFACE: Object.freeze( {
		id: 'ROAD_SURFACE',
		label: 'Wet Asphalt Street Projection (Perspective Vanishing Point)',
		position: [ 0.0, - 2.35, - 1.2 ],
		rotation: [ - 1.18, 0.0, 0.0 ],
		scale: 1.08,
		extrusionLayers: 1,
		extrusionDepth: 0.0,
		cameraTrackGain: 1.15,
		parallaxYaw: 0.03,
		lightIntensity: 14.0
	} ),
	BUILDING_WALL: Object.freeze( {
		id: 'BUILDING_WALL',
		label: 'Architectural Wall / Alley Graffiti Pin (Perspective Wall)',
		position: [ - 1.55, 0.85, - 1.55 ],
		rotation: [ 0.04, 0.56, - 0.02 ],
		scale: 0.84,
		extrusionLayers: 3,
		extrusionDepth: 0.08,
		cameraTrackGain: 1.0,
		parallaxYaw: 0.06,
		lightIntensity: 15.0
	} ),
	SKY_MONOLITH: Object.freeze( {
		id: 'SKY_MONOLITH',
		label: 'Monumental Sky Horizon Monolith (Behind Skyline)',
		position: [ 0.0, 1.95, - 3.6 ],
		rotation: [ 0.05, 0.0, 0.0 ],
		scale: 1.24,
		extrusionLayers: 6,
		extrusionDepth: 0.26,
		cameraTrackGain: 0.45,
		parallaxYaw: 0.04,
		lightIntensity: 24.0
	} ),
	PLANAR_QUAD: Object.freeze( {
		id: 'PLANAR_QUAD',
		label: 'Mocha-Style 4-Corner Planar Perspective Pin',
		position: [ 0.0, 0.0, - 1.0 ],
		rotation: [ 0.0, 0.0, 0.0 ],
		scale: 1.0,
		extrusionLayers: 1,
		extrusionDepth: 0.0,
		cameraTrackGain: 1.0,
		parallaxYaw: 0.0,
		lightIntensity: 12.0
	} ),
	WORLD_STAGE: Object.freeze( {
		id: 'WORLD_STAGE',
		label: 'Custom 3D World Coordinates (Native 3D Scene)',
		position: [ 0.0, 1.4, 0.0 ],
		rotation: [ 0.0, 0.0, 0.0 ],
		scale: 1.0,
		extrusionLayers: 5,
		extrusionDepth: 0.16,
		cameraTrackGain: 0.0,
		parallaxYaw: 0.0,
		lightIntensity: 20.0
	} )
} );

/**
 * Computes bilinearly distorted 3D plane vertex positions matching a Mocha-style 4-corner
 * normalized screen quad `[[x0,y0], [x1,y1], [x2,y2], [x3,y3]]` (TL, TR, BL, BR in `[-1, 1]`).
 *
 * @param {PlaneGeometry} geometry - Plane geometry to update in place.
 * @param {Array<[number, number]>} corners - Four `[ ndcX, ndcY ]` corners (TL, TR, BL, BR).
 * @param {number} halfW - Frustum half-width at the plane's Z depth.
 * @param {number} halfH - Frustum half-height at the plane's Z depth.
 */
function _applyPlanarCorners( geometry, corners, halfW, halfH ) {

	if ( ! Array.isArray( corners ) || corners.length < 4 ) return;
	const [ tl, tr, bl, br ] = corners;
	const pos = geometry.attributes.position;
	const uv = geometry.attributes.uv;

	for ( let i = 0; i < pos.count; i ++ ) {

		const u = uv.getX( i );
		const v = uv.getY( i ); // 1 = top, 0 = bottom in PlaneGeometry
		const topX = tl[ 0 ] + ( tr[ 0 ] - tl[ 0 ] ) * u;
		const topY = tl[ 1 ] + ( tr[ 1 ] - tl[ 1 ] ) * u;
		const botX = bl[ 0 ] + ( br[ 0 ] - bl[ 0 ] ) * u;
		const botY = bl[ 1 ] + ( br[ 1 ] - bl[ 1 ] ) * u;
		const nx = botX + ( topX - botX ) * v;
		const ny = botY + ( topY - botY ) * v;
		pos.setXYZ( i, nx * halfW, ny * halfH, 0 );

	}

	pos.needsUpdate = true;

}

/**
 * Diegetic 3D World-Space Environmental Lyric Rig (`Group` subclass).
 *
 * @augments Group
 */
export class DiegeticLyric3D extends Group {

	/**
	 * Constructs a diegetic 3D environmental lyric object.
	 *
	 * @param {Object} [options={}] - Configuration options.
	 * @param {string} [options.placement='FLOATING_3D_SIGN'] - Key in {@link DIEGETIC_PLACEMENTS}.
	 * @param {string} [options.style='NEON_SABER'] - Key in `LYRIC_EDIT_STYLES`.
	 * @param {Object} [options.styleOverrides={}] - Optional lyric typography overrides.
	 * @param {any} [options.lyrics=''] - Lyrics input (LRC, Enhanced LRC, SRT, VTT, Whisper JSON, cues).
	 * @param {?Object} [options.beatGrid=null] - Analyzed `BeatGrid`.
	 * @param {?Object} [options.cameraTrack=null] - Optional `CameraMotionTrack` from `VideoMotionTracker`.
	 * @param {Array<[number, number]>} [options.planarCorners=null] - 4 corners `[TL, TR, BL, BR]` in NDC `[-1, 1]` for `PLANAR_QUAD`.
	 * @param {Array<number>} [options.position=null] - Optional `[x, y, z]` world override.
	 * @param {Array<number>} [options.rotation=null] - Optional `[rx, ry, rz]` Euler override.
	 * @param {number} [options.scale=null] - Optional uniform scale override.
	 * @param {number} [options.planeWidth=14.4] - Base world plane width.
	 * @param {number} [options.planeHeight=8.1] - Base world plane height.
	 * @param {number} [options.canvasWidth=1280] - Lyric canvas horizontal resolution.
	 * @param {number} [options.canvasHeight=720] - Lyric canvas vertical resolution.
	 * @param {boolean} [options.enableSceneLights=false] - Attach real live `PointLight` emitters for native 3D scene relighting.
	 * @param {number} [options.fps=30] - Timeline framerate for camera-track frame lookup.
	 */
	constructor( options = {} ) {

		super();
		this.isDiegeticLyric3D = true;
		this.name = 'Rusty3JS_DiegeticLyric3D';

		const opts = options || {};
		const placeKey = String( opts.placement || 'FLOATING_3D_SIGN' ).trim().toUpperCase();
		const cfg = DIEGETIC_PLACEMENTS[ placeKey ] || DIEGETIC_PLACEMENTS.FLOATING_3D_SIGN;

		this.placementName = cfg.id;
		this.placementConfig = Object.assign( {}, cfg );
		this.fps = Math.max( 1, Number( opts.fps ) || 30 );
		this.cameraTrack = opts.cameraTrack || null;
		this.planeWidth = Number( opts.planeWidth ) || 14.4;
		this.planeHeight = Number( opts.planeHeight ) || 8.1;

		// Inner container transformed by placement + tracked camera motion
		this.rigGroup = new Group();
		this.rigGroup.name = 'DiegeticLyricRig';
		this.add( this.rigGroup );

		// Underlying deterministic high-DPI Canvas2D lyric renderer
		this.director = new LyricVideoDirector( {
			lyrics: opts.lyrics || '',
			style: opts.style || 'NEON_SABER',
			styleOverrides: opts.styleOverrides || {},
			beatGrid: opts.beatGrid || null,
			canvasWidth: opts.canvasWidth || 1280,
			canvasHeight: opts.canvasHeight || 720,
			planeWidth: this.planeWidth,
			planeHeight: this.planeHeight,
			zIndex: 0
		} );

		// Make front plane DoubleSide so angled 3D perspective views never backface-cull
		this.director.material.side = DoubleSide;
		this.rigGroup.add( this.director );

		// Build physical 3D extruded bevel layers behind the front glowing face!
		this._extrusionMeshes = [];
		this._extrusionMaterials = [];
		this._extrusionGeo = new PlaneGeometry( this.planeWidth, this.planeHeight, 4, 4 );
		this._rebuildExtrusion( cfg.extrusionLayers, cfg.extrusionDepth );

		// Optional Mocha-style 4-corner planar quad warp
		if ( opts.planarCorners && Array.isArray( opts.planarCorners ) && opts.planarCorners.length >= 4 ) {

			this.setPlanarCorners( opts.planarCorners );

		}

		// Optional real dynamic 3D PointLights so glowing lyrics physically illuminate native 3D scenes!
		this.sceneLights = [];

		if ( opts.enableSceneLights ) {

			const glowColor = new Color( this.director.style.glowColor || this.director.style.accentColor || '#00e5ff' );
			const lLeft = new PointLight( glowColor, cfg.lightIntensity, 18.0, 1.6 );
			const lRight = new PointLight( glowColor, cfg.lightIntensity, 18.0, 1.6 );
			lLeft.position.set( - this.planeWidth * 0.24, 0, 1.1 );
			lRight.position.set( this.planeWidth * 0.24, 0, 1.1 );
			this.rigGroup.add( lLeft );
			this.rigGroup.add( lRight );
			this.sceneLights.push( lLeft, lRight );

		}

		// Store base transform (respecting explicit overrides)
		this._basePos = Array.isArray( opts.position ) ? opts.position.slice( 0, 3 ) : cfg.position.slice();
		this._baseRot = Array.isArray( opts.rotation ) ? opts.rotation.slice( 0, 3 ) : cfg.rotation.slice();
		this._baseScale = opts.scale !== undefined && opts.scale !== null ? Number( opts.scale ) : cfg.scale;
		this._applyBaseTransform();

		this._tmpGlowColor = new Color();

	}

	_rebuildExtrusion( layerCount, depth ) {

		for ( let i = 0; i < this._extrusionMeshes.length; i ++ ) {

			this.rigGroup.remove( this._extrusionMeshes[ i ] );
			this._extrusionMaterials[ i ].dispose();

		}

		this._extrusionMeshes.length = 0;
		this._extrusionMaterials.length = 0;

		const count = Math.max( 0, Math.min( 10, Math.floor( layerCount || 0 ) ) );
		if ( count <= 1 || depth <= 0.001 ) return;

		const accent = new Color( this.director.style.accentColor || this.director.style.glowColor || '#00e5ff' );

		for ( let i = 1; i < count; i ++ ) {

			const frac = i / ( count - 1 );
			const shade = 0.55 - frac * 0.38;
			const mat = new MeshBasicMaterial( {
				map: this.director.texture,
				color: accent.clone().multiplyScalar( shade ),
				transparent: true,
				opacity: 0.78 - frac * 0.35,
				depthWrite: false,
				side: DoubleSide,
				toneMapped: false
			} );
			const mesh = new Mesh( this._extrusionGeo, mat );
			mesh.position.z = - frac * depth;
			mesh.renderOrder = - i;
			this.rigGroup.add( mesh );
			this._extrusionMeshes.push( mesh );
			this._extrusionMaterials.push( mat );

		}

	}

	_applyBaseTransform() {

		this.rigGroup.position.set( this._basePos[ 0 ], this._basePos[ 1 ], this._basePos[ 2 ] );
		this.rigGroup.rotation.set( this._baseRot[ 0 ], this._baseRot[ 1 ], this._baseRot[ 2 ] );
		this.rigGroup.scale.setScalar( this._baseScale );

	}

	/**
	 * Hot-swaps the 3D environmental placement mode (`FLOATING_3D_SIGN`, `ROAD_SURFACE`,
	 * `BUILDING_WALL`, `SKY_MONOLITH`, `PLANAR_QUAD`, `WORLD_STAGE`) live.
	 *
	 * @param {string} placementName - Key in {@link DIEGETIC_PLACEMENTS}.
	 * @return {DiegeticLyric3D} This rig for chaining.
	 */
	setPlacement( placementName ) {

		const key = String( placementName || 'FLOATING_3D_SIGN' ).trim().toUpperCase();
		const cfg = DIEGETIC_PLACEMENTS[ key ] || DIEGETIC_PLACEMENTS.FLOATING_3D_SIGN;
		this.placementName = cfg.id;
		this.placementConfig = Object.assign( {}, cfg );
		this._basePos = cfg.position.slice();
		this._baseRot = cfg.rotation.slice();
		this._baseScale = cfg.scale;
		this._rebuildExtrusion( cfg.extrusionLayers, cfg.extrusionDepth );
		this._applyBaseTransform();
		return this;

	}

	/**
	 * Switches the underlying lyric typography style (`LYRIC_EDIT_STYLES`) and syncs extrusion tint.
	 *
	 * @param {string} styleName - Style preset key.
	 * @param {Object} [overrides={}] - Style overrides.
	 * @return {DiegeticLyric3D} This rig for chaining.
	 */
	setStyle( styleName, overrides = {} ) {

		this.director.setStyle( styleName, overrides );
		this._rebuildExtrusion( this.placementConfig.extrusionLayers, this.placementConfig.extrusionDepth );
		return this;

	}

	/**
	 * Pins the 3D lyric mesh to a Mocha-style 4-corner perspective quad `[TL, TR, BL, BR]` in NDC `[-1, 1]`.
	 *
	 * @param {Array<[number, number]>} corners - Four `[ ndcX, ndcY ]` screen-space corners.
	 * @return {DiegeticLyric3D} This rig for chaining.
	 */
	setPlanarCorners( corners ) {

		const halfW = this.planeWidth * 0.5;
		const halfH = this.planeHeight * 0.5;
		_applyPlanarCorners( this.director.mesh.geometry, corners, halfW, halfH );
		_applyPlanarCorners( this._extrusionGeo, corners, halfW, halfH );
		return this;

	}

	/**
	 * Pure-time deterministic evaluation of the 3D environmental lyric rig, camera-track anchoring,
	 * beat-synced 3D extrusion depth kick, and dynamic 3D scene relighting lights.
	 *
	 * @param {number} timeSeconds - Playback time in seconds.
	 * @param {?Object} [beatState=null] - `BeatGrid.sample()` output.
	 * @param {Object} [options={}] - `{ sourceFrame = null, cutStartFrame = 0 }`.
	 * @return {{
	 *   lyricState: Object,
	 *   placement: string,
	 *   glowColor: [number, number, number],
	 *   glowIntensity: number,
	 *   cameraOffset: { offsetX: number, offsetY: number, scale: number, rot: number }
	 * }} Deterministic evaluated environmental lyric state.
	 */
	evaluate( timeSeconds, beatState = null, options = {} ) {

		const t = Math.max( 0, Number( timeSeconds ) || 0 );
		const lyricState = this.director.evaluate( t, beatState );
		const kick = beatState ? ( Number( beatState.beatKick ) || 0 ) : 0;
		const drop = beatState ? ( Number( beatState.dropKick ) || 0 ) : 0;
		const cfg = this.placementConfig;

		// Camera-tracked world lock relative to active lyric cue start (or cut start)
		let camOff = { offsetX: 0, offsetY: 0, scale: 1, rot: 0, confidence: 0 };

		if ( this.cameraTrack && typeof this.cameraTrack.sampleRelative === 'function' && cfg.cameraTrackGain > 0 ) {

			const curFrame = options.sourceFrame !== undefined && options.sourceFrame !== null
				? Number( options.sourceFrame )
				: t * this.fps;
			const anchorFrame = lyricState.activeCue
				? Math.max( Number( options.cutStartFrame ) || 0, Math.round( lyricState.activeCue.start * this.fps ) )
				: ( Number( options.cutStartFrame ) || 0 );
			camOff = this.cameraTrack.sampleRelative( curFrame, anchorFrame );

		}

		// World-space parallax & gentle environmental breathing
		const g = cfg.cameraTrackGain;
		const tx = this._basePos[ 0 ] + camOff.offsetX * this.planeWidth * 0.72 * g;
		const ty = this._basePos[ 1 ] - camOff.offsetY * this.planeHeight * 0.72 * g;
		const tz = this._basePos[ 2 ] + kick * 0.14 + drop * 0.28;

		const yawWave = Math.sin( t * 0.85 ) * ( cfg.parallaxYaw || 0 );
		const rx = this._baseRot[ 0 ];
		const ry = this._baseRot[ 1 ] + yawWave + camOff.offsetX * 0.35 * g;
		const rz = this._baseRot[ 2 ] + camOff.rot * 0.75 * g;
		const sc = this._baseScale * ( 1.0 + ( camOff.scale - 1.0 ) * g );

		this.rigGroup.position.set( tx, ty, tz );
		this.rigGroup.rotation.set( rx, ry, rz );
		this.rigGroup.scale.setScalar( Math.max( 0.25, sc ) );

		// Sync active neon glow color & intensity for GPU EnvironmentalLyricNode + native 3D PointLights
		const activeStyle = LYRIC_EDIT_STYLES[ lyricState.style ] || this.director.style;
		const hexStr = activeStyle.accentColor || activeStyle.glowColor || '#00e5ff';
		this._tmpGlowColor.set( hexStr );

		const hasVisibleLyric = Boolean( lyricState.activeCue && lyricState.opacity > 0.01 );
		const glowIntensity = hasVisibleLyric ? lyricState.opacity * ( 0.72 + kick * 0.45 + drop * 0.65 ) : 0.0;

		for ( let i = 0; i < this.sceneLights.length; i ++ ) {

			this.sceneLights[ i ].color.copy( this._tmpGlowColor );
			this.sceneLights[ i ].intensity = cfg.lightIntensity * glowIntensity;

		}

		return {
			lyricState,
			placement: this.placementName,
			glowColor: [ this._tmpGlowColor.r, this._tmpGlowColor.g, this._tmpGlowColor.b ],
			glowIntensity,
			cameraOffset: camOff
		};

	}

	/**
	 * Disposes owned geometries, materials, lights, and underlying `LyricVideoDirector`.
	 */
	dispose() {

		this.director.dispose();
		this._extrusionGeo.dispose();

		for ( let i = 0; i < this._extrusionMaterials.length; i ++ ) {

			this._extrusionMaterials[ i ].dispose();

		}

		this._extrusionMeshes.length = 0;
		this._extrusionMaterials.length = 0;

	}

}
