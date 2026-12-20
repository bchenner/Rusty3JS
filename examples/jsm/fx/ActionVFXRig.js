/**
 * Pure-Time Deterministic Action & Anime Cinema VFX Rig for Rusty3JS v0.8.0.
 *
 * Provides 5 production-ready stylized combat & cinematic VFX presets with zero accumulated
 * frame state (100% reproducible on arbitrary timeline seeks and multi-sample motion blur):
 * - `SWORD_SLASH`: Sweeping glowing crescent anime katana arc ribbon with white-hot core,
 *   colored outer energy aura, and tangential trailing spark motes.
 * - `SHOCKWAVE_RING`: Expanding ground/air torus shockwave ring, radial pressure wave, and
 *   ballistic dust/spark burst fading smoothly via `smoothstep`.
 * - `ENERGY_BEAM`: Pulsing core plasma cylinder, outer sheath, muzzle flash, and counter-twisting
 *   3D helical energy ribbons.
 * - `LIGHTNING_BOLT`: Deterministic midpoint-displaced jagged 3D crossed-ribbon lightning bolt
 *   with branching secondary forks refreshing on quantized time ticks (`stepFps = 15`).
 * - `IMPACT_BURST`: Stylized radial anime hit-flash, tapered outward speed-spikes, shock halo,
 *   and velocity-aligned radial spark streaks.
 *
 * Includes an optional synchronized dynamic `PointLight` (`enableLight = true`) whose intensity
 * peaks at impact and drops cleanly to `0` outside `[ triggerTime, triggerTime + duration ]`.
 *
 * 100% WebGL + WebGPU safe (imports strictly from `'three'`).
 *
 * @module ActionVFXRig
 */

import {
	AdditiveBlending,
	BufferAttribute,
	BufferGeometry,
	Color,
	CylinderGeometry,
	DoubleSide,
	DynamicDrawUsage,
	Group,
	IcosahedronGeometry,
	InstancedMesh,
	MathUtils,
	Matrix4,
	Mesh,
	MeshBasicMaterial,
	OctahedronGeometry,
	PointLight,
	Quaternion,
	TorusGeometry,
	Vector3
} from 'three';

const TWO_PI = Math.PI * 2;
const UP_AXIS = /*@__PURE__*/ new Vector3( 0, 1, 0 );
const Z_AXIS = /*@__PURE__*/ new Vector3( 0, 0, 1 );

// Module-scoped scratch objects (zero per-frame heap allocations)
const _vPos = /*@__PURE__*/ new Vector3();
const _vDir = /*@__PURE__*/ new Vector3();
const _vScale = /*@__PURE__*/ new Vector3();
const _vTan = /*@__PURE__*/ new Vector3();
const _vRight = /*@__PURE__*/ new Vector3();
const _vUp = /*@__PURE__*/ new Vector3();
const _vRef = /*@__PURE__*/ new Vector3();
const _qRot = /*@__PURE__*/ new Quaternion();
const _mInst = /*@__PURE__*/ new Matrix4();
const _cTmp = /*@__PURE__*/ new Color();

/**
 * Recursively freezes a plain object or array.
 *
 * @private
 * @param {any} value - Object to freeze.
 * @return {any} Deeply frozen object.
 */
function _deepFreeze( value ) {

	if ( value === null || typeof value !== 'object' ) return value;

	if ( Array.isArray( value ) ) {

		for ( let i = 0; i < value.length; i ++ ) _deepFreeze( value[ i ] );

	} else {

		const keys = Object.keys( value );
		for ( let i = 0; i < keys.length; i ++ ) _deepFreeze( value[ keys[ i ] ] );

	}

	return Object.freeze( value );

}

/**
 * Frozen catalog of 5 cinema & anime action VFX presets.
 *
 * @constant
 * @type {Readonly<Object<string, Object>>}
 */
export const ACTION_VFX_PRESETS = /*@__PURE__*/ _deepFreeze( {
	SWORD_SLASH: {
		id: 'SWORD_SLASH',
		name: 'SWORD_SLASH',
		label: 'Anime Katana Crescent Slash',
		duration: 0.45,
		primaryColor: 0x38bdf8,
		coreColor: 0xffffff,
		secondaryColor: 0x6366f1,
		radius: 2.2,
		arcAngle: Math.PI * 1.15,
		ribbonWidth: 0.48,
		sparkCount: 28,
		lightIntensity: 14.0,
		lightDistance: 8.5
	},
	SHOCKWAVE_RING: {
		id: 'SHOCKWAVE_RING',
		name: 'SHOCKWAVE_RING',
		label: 'Expanding Radial Shockwave Ring',
		duration: 0.75,
		primaryColor: 0xf59e0b,
		coreColor: 0xfff7ed,
		secondaryColor: 0xea580c,
		maxRadius: 4.5,
		ringThickness: 0.16,
		sparkCount: 36,
		lightIntensity: 18.0,
		lightDistance: 12.0
	},
	ENERGY_BEAM: {
		id: 'ENERGY_BEAM',
		name: 'ENERGY_BEAM',
		label: 'Helical Core Plasma Energy Beam',
		duration: 1.4,
		primaryColor: 0x22d3ee,
		coreColor: 0xffffff,
		secondaryColor: 0x3b82f6,
		length: 10.0,
		beamRadius: 0.24,
		helixCount: 2,
		helixRadius: 0.56,
		helixTurns: 3.5,
		lightIntensity: 20.0,
		lightDistance: 14.0
	},
	LIGHTNING_BOLT: {
		id: 'LIGHTNING_BOLT',
		name: 'LIGHTNING_BOLT',
		label: 'Midpoint-Displaced 3D Lightning Bolt',
		duration: 0.55,
		primaryColor: 0x60a5fa,
		coreColor: 0xf8fafc,
		secondaryColor: 0xa855f7,
		length: 6.5,
		jitterAmount: 0.68,
		forkCount: 4,
		stepFps: 15,
		lightIntensity: 24.0,
		lightDistance: 16.0
	},
	IMPACT_BURST: {
		id: 'IMPACT_BURST',
		name: 'IMPACT_BURST',
		label: 'Stylized Anime Radial Impact Burst',
		duration: 0.5,
		primaryColor: 0xfb923c,
		coreColor: 0xffffff,
		secondaryColor: 0xef4444,
		burstRadius: 2.6,
		spikeCount: 22,
		sparkCount: 32,
		lightIntensity: 22.0,
		lightDistance: 12.0
	}
} );

/**
 * Deterministic Mulberry32 PRNG returning floats in `[0, 1)`.
 *
 * @private
 * @param {number} seed - Integer seed.
 * @return {Function} Next-float PRNG closure.
 */
function _mulberry32( seed ) {

	let a = ( seed | 0 ) >>> 0;

	return function next() {

		a = ( a + 0x6d2b79f5 ) >>> 0;
		let t = Math.imul( a ^ ( a >>> 15 ), 1 | a );
		t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t;
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

}

/**
 * C1 cubic Hermite smoothstep from `edge0` to `edge1`.
 *
 * @private
 * @param {number} edge0 - Lower threshold.
 * @param {number} edge1 - Upper threshold.
 * @param {number} x - Input value.
 * @return {number} Smoothed value in `[0, 1]`.
 */
function _smoothstep( edge0, edge1, x ) {

	if ( edge1 === edge0 ) return x >= edge1 ? 1 : 0;
	const t = MathUtils.clamp( ( x - edge0 ) / ( edge1 - edge0 ), 0, 1 );
	return t * t * ( 3 - 2 * t );

}

/**
 * Resolves a preset string or preset object to a validated key in {@link ACTION_VFX_PRESETS}.
 *
 * @private
 * @param {string|Object|undefined} preset - Preset name or preset descriptor.
 * @return {string} Validated preset key.
 */
function _resolvePresetKey( preset ) {

	if ( preset === undefined || preset === null ) return 'SWORD_SLASH';

	const raw = ( typeof preset === 'object' && preset.id ) ? preset.id : String( preset );
	const key = raw.trim().toUpperCase();

	if ( ! ACTION_VFX_PRESETS[ key ] ) {

		const available = Object.keys( ACTION_VFX_PRESETS ).join( ', ' );
		throw new Error( `ActionVFXRig: Unknown preset "${ raw }". Available presets: ${ available }.` );

	}

	return key;

}

/**
 * Reads a 3D vector into `target`.
 *
 * @private
 * @param {Array<number>|Vector3|undefined} input - Vector source.
 * @param {Vector3} target - Destination Vector3.
 * @return {boolean} `true` if `input` was valid and populated `target`.
 */
function _tryReadVec3( input, target ) {

	if ( Array.isArray( input ) && input.length >= 3 ) {

		target.set(
			Number.isFinite( input[ 0 ] ) ? input[ 0 ] : 0,
			Number.isFinite( input[ 1 ] ) ? input[ 1 ] : 0,
			Number.isFinite( input[ 2 ] ) ? input[ 2 ] : 0
		);
		return true;

	}

	if ( input && typeof input === 'object' && input.x !== undefined ) {

		target.set(
			Number.isFinite( input.x ) ? input.x : 0,
			Number.isFinite( input.y ) ? input.y : 0,
			Number.isFinite( input.z ) ? input.z : 0
		);
		return true;

	}

	return false;

}

/**
 * Pre-allocates a dynamic indexed ribbon strip geometry (`(segments + 1) * 2` vertices)
 * with `position`, `normal`, `uv`, and vertex `color` attributes.
 *
 * @private
 * @param {number} segments - Number of quad segments along the ribbon.
 * @return {BufferGeometry} Pre-allocated ribbon geometry.
 */
function _createDynamicRibbonGeometry( segments ) {

	const sampleCount = segments + 1;
	const vertCount = sampleCount * 2;
	const positions = new Float32Array( vertCount * 3 );
	const normals = new Float32Array( vertCount * 3 );
	const uvs = new Float32Array( vertCount * 2 );
	const colors = new Float32Array( vertCount * 3 );
	const indices = new Uint16Array( segments * 6 );

	for ( let i = 0; i < sampleCount; i ++ ) {

		const u = i / segments;
		const uvOff = i * 4;
		uvs[ uvOff ] = u;
		uvs[ uvOff + 1 ] = 0;
		uvs[ uvOff + 2 ] = u;
		uvs[ uvOff + 3 ] = 1;

		const nOff = i * 6;
		normals[ nOff + 1 ] = 1;
		normals[ nOff + 4 ] = 1;

	}

	for ( let i = 0; i < segments; i ++ ) {

		const a = i * 2;
		const b = a + 1;
		const c = a + 2;
		const d = a + 3;
		const o = i * 6;
		indices[ o ] = a;
		indices[ o + 1 ] = b;
		indices[ o + 2 ] = c;
		indices[ o + 3 ] = b;
		indices[ o + 4 ] = d;
		indices[ o + 5 ] = c;

	}

	const geo = new BufferGeometry();
	const posAttr = new BufferAttribute( positions, 3 );
	posAttr.setUsage( DynamicDrawUsage );
	const normAttr = new BufferAttribute( normals, 3 );
	normAttr.setUsage( DynamicDrawUsage );
	const colAttr = new BufferAttribute( colors, 3 );
	colAttr.setUsage( DynamicDrawUsage );

	geo.setAttribute( 'position', posAttr );
	geo.setAttribute( 'normal', normAttr );
	geo.setAttribute( 'uv', new BufferAttribute( uvs, 2 ) );
	geo.setAttribute( 'color', colAttr );
	geo.setIndex( new BufferAttribute( indices, 1 ) );
	return geo;

}

/**
 * Pre-allocates a dynamic 3D crossed-quad bolt geometry (`(segments + 1) * 4` vertices)
 * consisting of 2 orthogonal ribbon planes sharing the same spine so lightning remains
 * visible and volumetric from every viewing angle.
 *
 * @private
 * @param {number} segments - Number of spine segments.
 * @return {BufferGeometry} Pre-allocated crossed-ribbon geometry.
 */
function _createCrossedRibbonGeometry( segments ) {

	const sampleCount = segments + 1;
	const vertCount = sampleCount * 4;
	const positions = new Float32Array( vertCount * 3 );
	const normals = new Float32Array( vertCount * 3 );
	const uvs = new Float32Array( vertCount * 2 );
	const colors = new Float32Array( vertCount * 3 );
	const indices = new Uint16Array( segments * 12 );

	for ( let i = 0; i < sampleCount; i ++ ) {

		const u = i / segments;
		const uvOff = i * 8;
		uvs[ uvOff ] = u;
		uvs[ uvOff + 1 ] = 0;
		uvs[ uvOff + 2 ] = u;
		uvs[ uvOff + 3 ] = 1;
		uvs[ uvOff + 4 ] = u;
		uvs[ uvOff + 5 ] = 0;
		uvs[ uvOff + 6 ] = u;
		uvs[ uvOff + 7 ] = 1;

	}

	for ( let i = 0; i < segments; i ++ ) {

		const base = i * 4;
		const next = ( i + 1 ) * 4;
		const o = i * 12;

		// Plane A (right axis): vertices 0, 1
		indices[ o ] = base;
		indices[ o + 1 ] = base + 1;
		indices[ o + 2 ] = next;
		indices[ o + 3 ] = base + 1;
		indices[ o + 4 ] = next + 1;
		indices[ o + 5 ] = next;

		// Plane B (up axis): vertices 2, 3
		indices[ o + 6 ] = base + 2;
		indices[ o + 7 ] = base + 3;
		indices[ o + 8 ] = next + 2;
		indices[ o + 9 ] = base + 3;
		indices[ o + 10 ] = next + 3;
		indices[ o + 11 ] = next + 2;

	}

	const geo = new BufferGeometry();
	const posAttr = new BufferAttribute( positions, 3 );
	posAttr.setUsage( DynamicDrawUsage );
	const normAttr = new BufferAttribute( normals, 3 );
	normAttr.setUsage( DynamicDrawUsage );
	const colAttr = new BufferAttribute( colors, 3 );
	colAttr.setUsage( DynamicDrawUsage );

	geo.setAttribute( 'position', posAttr );
	geo.setAttribute( 'normal', normAttr );
	geo.setAttribute( 'uv', new BufferAttribute( uvs, 2 ) );
	geo.setAttribute( 'color', colAttr );
	geo.setIndex( new BufferAttribute( indices, 1 ) );
	return geo;

}

/**
 * Builds an elongated stylized anime 4-sided diamond speed-spike geometry oriented along `+Y`
 * with base at `y = 0` and razor-sharp tip at `y = 1`.
 *
 * @private
 * @return {BufferGeometry} Tapered diamond spike geometry.
 */
function _createAnimeSpikeGeometry() {

	const midY = 0.22;
	const r = 0.14;
	const verts = new Float32Array( [
		// Lower pyramid (base y=0 to diamond waist y=midY)
		0, 0, 0, r, midY, 0, 0, midY, r,
		0, 0, 0, 0, midY, r, - r, midY, 0,
		0, 0, 0, - r, midY, 0, 0, midY, - r,
		0, 0, 0, 0, midY, - r, r, midY, 0,
		// Upper elongated needle (waist y=midY to sharp tip y=1)
		r, midY, 0, 0, 1, 0, 0, midY, r,
		0, midY, r, 0, 1, 0, - r, midY, 0,
		- r, midY, 0, 0, 1, 0, 0, midY, - r,
		0, midY, - r, 0, 1, 0, r, midY, 0
	] );

	const geo = new BufferGeometry();
	geo.setAttribute( 'position', new BufferAttribute( verts, 3 ) );
	geo.computeVertexNormals();
	return geo;

}

/**
 * Builds a flat radial shockwave gradient ring geometry in the XZ plane (inner radius 0.35, outer 1.0)
 * with vertex colors peaking bright at the outer leading edge and fading to black inside.
 *
 * @private
 * @param {number} segments - Radial segments.
 * @param {Color} outerColor - Leading-edge color.
 * @param {Color} innerColor - Inner tail color.
 * @return {BufferGeometry} Radial gradient ring geometry.
 */
function _createRadialShockDiscGeometry( segments, outerColor, innerColor ) {

	const count = segments + 1;
	const positions = new Float32Array( count * 2 * 3 );
	const normals = new Float32Array( count * 2 * 3 );
	const colors = new Float32Array( count * 2 * 3 );
	const indices = new Uint16Array( segments * 6 );

	for ( let i = 0; i <= segments; i ++ ) {

		const a = ( i / segments ) * TWO_PI;
		const ca = Math.cos( a );
		const sa = Math.sin( a );

		const iInner = i * 2;
		const iOuter = iInner + 1;

		positions[ iInner * 3 ] = ca * 0.38;
		positions[ iInner * 3 + 1 ] = 0.01;
		positions[ iInner * 3 + 2 ] = sa * 0.38;

		positions[ iOuter * 3 ] = ca * 1.0;
		positions[ iOuter * 3 + 1 ] = 0.01;
		positions[ iOuter * 3 + 2 ] = sa * 1.0;

		normals[ iInner * 3 + 1 ] = 1;
		normals[ iOuter * 3 + 1 ] = 1;

		colors[ iInner * 3 ] = innerColor.r * 0.06;
		colors[ iInner * 3 + 1 ] = innerColor.g * 0.06;
		colors[ iInner * 3 + 2 ] = innerColor.b * 0.06;

		colors[ iOuter * 3 ] = outerColor.r;
		colors[ iOuter * 3 + 1 ] = outerColor.g;
		colors[ iOuter * 3 + 2 ] = outerColor.b;

	}

	for ( let i = 0; i < segments; i ++ ) {

		const a = i * 2;
		const b = a + 1;
		const c = a + 2;
		const d = a + 3;
		const o = i * 6;
		indices[ o ] = a;
		indices[ o + 1 ] = c;
		indices[ o + 2 ] = b;
		indices[ o + 3 ] = b;
		indices[ o + 4 ] = c;
		indices[ o + 5 ] = d;

	}

	const geo = new BufferGeometry();
	geo.setAttribute( 'position', new BufferAttribute( positions, 3 ) );
	geo.setAttribute( 'normal', new BufferAttribute( normals, 3 ) );
	geo.setAttribute( 'color', new BufferAttribute( colors, 3 ) );
	geo.setIndex( new BufferAttribute( indices, 1 ) );
	return geo;

}

/**
 * Pure-time deterministic stylized action VFX rig (`Group` subclass).
 *
 * Supports `SWORD_SLASH`, `SHOCKWAVE_RING`, `ENERGY_BEAM`, `LIGHTNING_BOLT`, and `IMPACT_BURST`
 * with an optional synchronized dynamic `PointLight`. Every call to {@link ActionVFXRig#evaluate}
 * computes geometry, instance transforms, opacity, and light intensity strictly from `timeSeconds`
 * with zero per-frame allocations.
 *
 * @augments Group
 */
export class ActionVFXRig extends Group {

	/**
	 * Constructs a new stylized action VFX rig.
	 *
	 * @param {Object} [options={}] - VFX rig configuration.
	 * @param {string|Object} [options.preset='SWORD_SLASH'] - Preset key or descriptor from {@link ACTION_VFX_PRESETS}.
	 * @param {number} [options.triggerTime=0.0] - Effect start time in seconds.
	 * @param {number} [options.duration] - Effect duration in seconds (defaults from preset).
	 * @param {number|string|Color} [options.primaryColor] - Main aura/energy color (alias `color`).
	 * @param {number|string|Color} [options.color] - Alias for `primaryColor`.
	 * @param {number|string|Color} [options.coreColor] - White-hot inner core color.
	 * @param {number|string|Color} [options.secondaryColor] - Outer accent/tail color.
	 * @param {number} [options.scale=1.0] - Uniform spatial scale factor.
	 * @param {number} [options.stepFps=15] - Quantized refresh rate in FPS for `LIGHTNING_BOLT`.
	 * @param {boolean} [options.enableLight=true] - Mounts a synchronized dynamic `PointLight`.
	 * @param {number} [options.lightIntensity] - Peak `PointLight` intensity at impact (defaults from preset).
	 * @param {number} [options.lightDistance] - `PointLight` attenuation distance (defaults from preset).
	 * @param {number} [options.lightDecay=2] - `PointLight` physical decay exponent.
	 * @param {Array<number>|Vector3} [options.startPoint] - Optional start anchor for `ENERGY_BEAM` / `LIGHTNING_BOLT`.
	 * @param {Array<number>|Vector3} [options.endPoint] - Optional target anchor for `ENERGY_BEAM` / `LIGHTNING_BOLT`.
	 * @param {boolean} [options.loop=false] - Whether to repeat periodically after `triggerTime`.
	 * @param {number} [options.seed=1337] - Deterministic PRNG seed.
	 */
	constructor( options = {} ) {

		super();

		const opts = options || {};
		const presetKey = _resolvePresetKey( opts.preset );
		const preset = ACTION_VFX_PRESETS[ presetKey ];

		this.isActionVFXRig = true;
		this.presetName = presetKey;
		this.name = opts.name || `Rusty3JS_ActionVFX_${ presetKey }`;
		this.triggerTime = Number.isFinite( opts.triggerTime ) ? opts.triggerTime : 0.0;
		this.duration = ( Number.isFinite( opts.duration ) && opts.duration > 1e-4 ) ? opts.duration : preset.duration;
		this.loop = Boolean( opts.loop );
		this.seed = Number.isFinite( opts.seed ) ? ( opts.seed | 0 ) : 1337;
		this.stepFps = ( Number.isFinite( opts.stepFps ) && opts.stepFps > 0 ) ? opts.stepFps : ( preset.stepFps || 15 );
		this.currentProgress = - 1;

		const uniformScale = ( Number.isFinite( opts.scale ) && opts.scale > 0 ) ? opts.scale : 1.0;

		const rawPrimary = opts.primaryColor !== undefined ? opts.primaryColor : ( opts.color !== undefined ? opts.color : preset.primaryColor );
		this.primaryColor = new Color( rawPrimary );
		this.coreColor = new Color( opts.coreColor !== undefined ? opts.coreColor : preset.coreColor );
		this.secondaryColor = new Color( opts.secondaryColor !== undefined ? opts.secondaryColor : preset.secondaryColor );

		this._geometries = [];
		this._materials = [];
		this._fxGroup = new Group();
		this._fxGroup.name = `${ this.name }_Visuals`;
		this._fxGroup.scale.setScalar( uniformScale );
		this.add( this._fxGroup );

		// Optional synchronized dynamic PointLight
		this.enableLight = opts.enableLight !== undefined ? Boolean( opts.enableLight ) : true;
		this.baseLightIntensity = Number.isFinite( opts.lightIntensity ) ? Math.max( 0, opts.lightIntensity ) : preset.lightIntensity;
		const lightDistance = Number.isFinite( opts.lightDistance ) ? Math.max( 0, opts.lightDistance ) : preset.lightDistance;
		const lightDecay = Number.isFinite( opts.lightDecay ) ? Math.max( 0, opts.lightDecay ) : 2;

		if ( this.enableLight ) {

			this.light = new PointLight( this.primaryColor.clone().lerp( this.coreColor, 0.35 ), 0, lightDistance, lightDecay );
			this.light.name = `${ this.name }_Light`;
			this.add( this.light );

		} else {

			this.light = null;

		}

		// Optional startPoint -> endPoint beam/lightning alignment
		const pStart = new Vector3();
		const pEnd = new Vector3();
		this._hasEndpoints = _tryReadVec3( opts.startPoint, pStart ) && _tryReadVec3( opts.endPoint, pEnd );
		let computedSpan = null;

		if ( this._hasEndpoints ) {

			const delta = pEnd.clone().sub( pStart );
			const len = delta.length();

			if ( len > 1e-4 ) {

				computedSpan = len / uniformScale;
				this._fxGroup.position.copy( pStart );
				this._fxGroup.quaternion.setFromUnitVectors( Z_AXIS, delta.multiplyScalar( 1 / len ) );

			}

		}

		// Build preset-specific pre-allocated geometry rigs
		this._state = {};

		if ( presetKey === 'SWORD_SLASH' ) {

			this._buildSwordSlash( opts, preset );

		} else if ( presetKey === 'SHOCKWAVE_RING' ) {

			this._buildShockwaveRing( opts, preset );

		} else if ( presetKey === 'ENERGY_BEAM' ) {

			this._buildEnergyBeam( opts, preset, computedSpan );

		} else if ( presetKey === 'LIGHTNING_BOLT' ) {

			this._buildLightningBolt( opts, preset, computedSpan );

		} else if ( presetKey === 'IMPACT_BURST' ) {

			this._buildImpactBurst( opts, preset );

		}

		this.evaluate( this.triggerTime - 0.01 );

	}

	/**
	 * Tracks an owned geometry for clean disposal.
	 *
	 * @private
	 * @param {BufferGeometry} geo - Geometry to track.
	 * @return {BufferGeometry} Tracked geometry.
	 */
	_ownGeometry( geo ) {

		this._geometries.push( geo );
		return geo;

	}

	/**
	 * Tracks an owned material for clean disposal.
	 *
	 * @private
	 * @param {Object} mat - Material to track.
	 * @return {Object} Tracked material.
	 */
	_ownMaterial( mat ) {

		this._materials.push( mat );
		return mat;

	}

	// -----------------------------------------------------------------------
	// Preset Builders (all allocations happen once in constructor)
	// -----------------------------------------------------------------------

	_buildSwordSlash( opts, preset ) {

		const segments = 48;
		const radius = Number.isFinite( opts.radius ) ? Math.max( 0.1, opts.radius ) : preset.radius;
		const arcAngle = Number.isFinite( opts.arcAngle ) ? opts.arcAngle : preset.arcAngle;
		const ribbonWidth = Number.isFinite( opts.ribbonWidth ) ? Math.max( 0.02, opts.ribbonWidth ) : preset.ribbonWidth;
		const sparkCount = Math.max( 4, Math.floor( Number.isFinite( opts.sparkCount ) ? opts.sparkCount : preset.sparkCount ) );

		const auraGeo = this._ownGeometry( _createDynamicRibbonGeometry( segments ) );
		const coreGeo = this._ownGeometry( _createDynamicRibbonGeometry( segments ) );

		const auraMat = this._ownMaterial( new MeshBasicMaterial( {
			color: 0xffffff,
			vertexColors: true,
			transparent: true,
			opacity: 0.92,
			blending: AdditiveBlending,
			side: DoubleSide,
			depthWrite: false
		} ) );

		const coreMat = this._ownMaterial( new MeshBasicMaterial( {
			color: 0xffffff,
			vertexColors: true,
			transparent: true,
			opacity: 1.0,
			blending: AdditiveBlending,
			side: DoubleSide,
			depthWrite: false
		} ) );

		const auraMesh = new Mesh( auraGeo, auraMat );
		auraMesh.name = 'SlashAuraRibbon';
		auraMesh.frustumCulled = false;
		this._fxGroup.add( auraMesh );

		const coreMesh = new Mesh( coreGeo, coreMat );
		coreMesh.name = 'SlashCoreRibbon';
		coreMesh.position.y = 0.008;
		coreMesh.frustumCulled = false;
		this._fxGroup.add( coreMesh );

		// Trailing spark motes
		const sparkGeo = this._ownGeometry( new OctahedronGeometry( 0.045, 0 ) );
		const sparkMat = this._ownMaterial( new MeshBasicMaterial( {
			color: this.primaryColor.clone().lerp( this.coreColor, 0.55 ),
			transparent: true,
			opacity: 0.95,
			blending: AdditiveBlending,
			depthWrite: false
		} ) );
		const sparkInst = new InstancedMesh( sparkGeo, sparkMat, sparkCount );
		sparkInst.name = 'SlashSparks';
		sparkInst.frustumCulled = false;
		this._fxGroup.add( sparkInst );

		const rng = _mulberry32( ( this.seed ^ 0x1a2b3c4d ) | 0 );
		const sparks = new Array( sparkCount );

		for ( let i = 0; i < sparkCount; i ++ ) {

			sparks[ i ] = {
				birthU: 0.06 + 0.84 * rng(),
				radialJitter: ( rng() - 0.5 ) * ribbonWidth * 1.1,
				tangentSpeed: 1.4 + 2.8 * rng(),
				radialSpeed: 0.35 + 1.35 * rng(),
				upSpeed: ( rng() - 0.3 ) * 1.4,
				size: 0.55 + 1.15 * rng(),
				lifeSpan: 0.25 + 0.45 * rng()
			};

		}

		this._state = {
			segments,
			radius,
			arcAngle,
			ribbonWidth,
			auraGeo,
			coreGeo,
			auraMat,
			coreMat,
			sparkInst,
			sparkMat,
			sparks
		};

	}

	_buildShockwaveRing( opts, preset ) {

		const maxRadius = Number.isFinite( opts.maxRadius ) ? Math.max( 0.2, opts.maxRadius ) : preset.maxRadius;
		const ringThickness = Number.isFinite( opts.ringThickness ) ? Math.max( 0.02, opts.ringThickness ) : preset.ringThickness;
		const sparkCount = Math.max( 6, Math.floor( Number.isFinite( opts.sparkCount ) ? opts.sparkCount : preset.sparkCount ) );

		const outerTorusGeo = this._ownGeometry( new TorusGeometry( 1.0, Math.min( 0.25, ringThickness / Math.max( 0.4, maxRadius * 0.3 ) ), 14, 56 ) );
		outerTorusGeo.rotateX( Math.PI * 0.5 );

		const coreTorusGeo = this._ownGeometry( new TorusGeometry( 1.0, Math.min( 0.14, ringThickness * 0.45 / Math.max( 0.4, maxRadius * 0.3 ) ), 12, 56 ) );
		coreTorusGeo.rotateX( Math.PI * 0.5 );

		const discGeo = this._ownGeometry( _createRadialShockDiscGeometry( 56, this.primaryColor, this.secondaryColor ) );

		const outerMat = this._ownMaterial( new MeshBasicMaterial( {
			color: this.primaryColor,
			transparent: true,
			opacity: 0.85,
			blending: AdditiveBlending,
			depthWrite: false
		} ) );

		const coreMat = this._ownMaterial( new MeshBasicMaterial( {
			color: this.coreColor,
			transparent: true,
			opacity: 1.0,
			blending: AdditiveBlending,
			depthWrite: false
		} ) );

		const discMat = this._ownMaterial( new MeshBasicMaterial( {
			color: 0xffffff,
			vertexColors: true,
			transparent: true,
			opacity: 0.55,
			blending: AdditiveBlending,
			side: DoubleSide,
			depthWrite: false
		} ) );

		const outerRing = new Mesh( outerTorusGeo, outerMat );
		outerRing.name = 'ShockwaveOuterRing';
		this._fxGroup.add( outerRing );

		const coreRing = new Mesh( coreTorusGeo, coreMat );
		coreRing.name = 'ShockwaveCoreRing';
		this._fxGroup.add( coreRing );

		const pressureDisc = new Mesh( discGeo, discMat );
		pressureDisc.name = 'ShockwavePressureDisc';
		this._fxGroup.add( pressureDisc );

		// Radial dust & spark burst
		const sparkGeo = this._ownGeometry( new OctahedronGeometry( 0.06, 0 ) );
		const sparkMat = this._ownMaterial( new MeshBasicMaterial( {
			color: this.secondaryColor.clone().lerp( this.coreColor, 0.45 ),
			transparent: true,
			opacity: 0.9,
			blending: AdditiveBlending,
			depthWrite: false
		} ) );
		const sparkInst = new InstancedMesh( sparkGeo, sparkMat, sparkCount );
		sparkInst.name = 'ShockwaveBurstSparks';
		sparkInst.frustumCulled = false;
		this._fxGroup.add( sparkInst );

		const rng = _mulberry32( ( this.seed ^ 0x2b4d6e8f ) | 0 );
		const sparks = new Array( sparkCount );

		for ( let i = 0; i < sparkCount; i ++ ) {

			const angle = ( i / sparkCount ) * TWO_PI + ( rng() - 0.5 ) * ( TWO_PI / sparkCount ) * 0.7;
			sparks[ i ] = {
				angle,
				cosA: Math.cos( angle ),
				sinA: Math.sin( angle ),
				speedMult: 0.65 + 0.75 * rng(),
				upVel: 0.5 + 2.2 * rng(),
				size: 0.55 + 1.15 * rng(),
				spin: ( rng() - 0.5 ) * 10.0
			};

		}

		this._state = {
			maxRadius,
			ringThickness,
			outerRing,
			coreRing,
			pressureDisc,
			outerMat,
			coreMat,
			discMat,
			sparkInst,
			sparkMat,
			sparks
		};

	}

	_buildEnergyBeam( opts, preset, computedSpan ) {

		const length = computedSpan !== null
			? computedSpan
			: ( Number.isFinite( opts.length ) ? Math.max( 0.2, opts.length ) : preset.length );
		const beamRadius = Number.isFinite( opts.beamRadius ) ? Math.max( 0.02, opts.beamRadius ) : preset.beamRadius;
		const helixCount = Math.max( 1, Math.min( 4, Math.floor( Number.isFinite( opts.helixCount ) ? opts.helixCount : preset.helixCount ) ) );
		const helixRadius = Number.isFinite( opts.helixRadius ) ? Math.max( 0.04, opts.helixRadius ) : preset.helixRadius;
		const helixTurns = Number.isFinite( opts.helixTurns ) ? opts.helixTurns : preset.helixTurns;
		const segments = 64;

		// Core & outer plasma cylinders oriented along +Z from z=0 to z=1 (scaled dynamically)
		const coreCylGeo = this._ownGeometry( new CylinderGeometry( beamRadius * 0.45, beamRadius * 0.45, 1, 18, 1, true ) );
		coreCylGeo.rotateX( Math.PI * 0.5 );
		coreCylGeo.translate( 0, 0, 0.5 );

		const sheathCylGeo = this._ownGeometry( new CylinderGeometry( beamRadius, beamRadius, 1, 22, 1, true ) );
		sheathCylGeo.rotateX( Math.PI * 0.5 );
		sheathCylGeo.translate( 0, 0, 0.5 );

		const muzzleGeo = this._ownGeometry( new IcosahedronGeometry( beamRadius * 1.45, 2 ) );

		const coreMat = this._ownMaterial( new MeshBasicMaterial( {
			color: this.coreColor,
			transparent: true,
			opacity: 0.98,
			blending: AdditiveBlending,
			side: DoubleSide,
			depthWrite: false
		} ) );

		const sheathMat = this._ownMaterial( new MeshBasicMaterial( {
			color: this.primaryColor,
			transparent: true,
			opacity: 0.55,
			blending: AdditiveBlending,
			side: DoubleSide,
			depthWrite: false
		} ) );

		const muzzleMat = this._ownMaterial( new MeshBasicMaterial( {
			color: this.coreColor,
			transparent: true,
			opacity: 0.95,
			blending: AdditiveBlending,
			depthWrite: false
		} ) );

		const coreMesh = new Mesh( coreCylGeo, coreMat );
		coreMesh.name = 'EnergyBeamCore';
		this._fxGroup.add( coreMesh );

		const sheathMesh = new Mesh( sheathCylGeo, sheathMat );
		sheathMesh.name = 'EnergyBeamSheath';
		this._fxGroup.add( sheathMesh );

		const muzzleMesh = new Mesh( muzzleGeo, muzzleMat );
		muzzleMesh.name = 'EnergyBeamMuzzle';
		this._fxGroup.add( muzzleMesh );

		const helixMat = this._ownMaterial( new MeshBasicMaterial( {
			color: 0xffffff,
			vertexColors: true,
			transparent: true,
			opacity: 0.9,
			blending: AdditiveBlending,
			side: DoubleSide,
			depthWrite: false
		} ) );

		const helices = [];

		for ( let h = 0; h < helixCount; h ++ ) {

			const hGeo = this._ownGeometry( _createDynamicRibbonGeometry( segments ) );
			const hMesh = new Mesh( hGeo, helixMat );
			hMesh.name = `EnergyBeamHelix_${ h }`;
			hMesh.frustumCulled = false;
			this._fxGroup.add( hMesh );
			helices.push( { geo: hGeo, mesh: hMesh, phase: ( h / helixCount ) * TWO_PI } );

		}

		this._state = {
			length,
			beamRadius,
			helixRadius,
			helixTurns,
			segments,
			coreMesh,
			sheathMesh,
			muzzleMesh,
			coreMat,
			sheathMat,
			muzzleMat,
			helixMat,
			helices
		};

	}

	_buildLightningBolt( opts, preset, computedSpan ) {

		const length = computedSpan !== null
			? computedSpan
			: ( Number.isFinite( opts.length ) ? Math.max( 0.25, opts.length ) : preset.length );
		const jitterAmount = Number.isFinite( opts.jitterAmount ) ? Math.max( 0.02, opts.jitterAmount ) : preset.jitterAmount;
		const forkCount = Math.max( 0, Math.min( 8, Math.floor( Number.isFinite( opts.forkCount ) ? opts.forkCount : preset.forkCount ) ) );
		const mainSegments = 32; // 2^5 for exact midpoint displacement
		const forkSegments = 8; // 2^3 for exact midpoint displacement

		const mainCoreGeo = this._ownGeometry( _createCrossedRibbonGeometry( mainSegments ) );
		const mainGlowGeo = this._ownGeometry( _createCrossedRibbonGeometry( mainSegments ) );

		const coreMat = this._ownMaterial( new MeshBasicMaterial( {
			color: 0xffffff,
			vertexColors: true,
			transparent: true,
			opacity: 1.0,
			blending: AdditiveBlending,
			side: DoubleSide,
			depthWrite: false
		} ) );

		const glowMat = this._ownMaterial( new MeshBasicMaterial( {
			color: 0xffffff,
			vertexColors: true,
			transparent: true,
			opacity: 0.62,
			blending: AdditiveBlending,
			side: DoubleSide,
			depthWrite: false
		} ) );

		const mainCoreMesh = new Mesh( mainCoreGeo, coreMat );
		mainCoreMesh.name = 'LightningMainCore';
		mainCoreMesh.frustumCulled = false;
		this._fxGroup.add( mainCoreMesh );

		const mainGlowMesh = new Mesh( mainGlowGeo, glowMat );
		mainGlowMesh.name = 'LightningMainGlow';
		mainGlowMesh.frustumCulled = false;
		this._fxGroup.add( mainGlowMesh );

		const forks = [];

		for ( let f = 0; f < forkCount; f ++ ) {

			const fCoreGeo = this._ownGeometry( _createCrossedRibbonGeometry( forkSegments ) );
			const fGlowGeo = this._ownGeometry( _createCrossedRibbonGeometry( forkSegments ) );
			const fCoreMesh = new Mesh( fCoreGeo, coreMat );
			fCoreMesh.name = `LightningForkCore_${ f }`;
			fCoreMesh.frustumCulled = false;
			const fGlowMesh = new Mesh( fGlowGeo, glowMat );
			fGlowMesh.name = `LightningForkGlow_${ f }`;
			fGlowMesh.frustumCulled = false;
			this._fxGroup.add( fCoreMesh );
			this._fxGroup.add( fGlowMesh );

			forks.push( {
				coreGeo: fCoreGeo,
				glowGeo: fGlowGeo,
				spine: new Float32Array( ( forkSegments + 1 ) * 3 )
			} );

		}

		this._state = {
			length,
			jitterAmount,
			mainSegments,
			forkSegments,
			mainSpine: new Float32Array( ( mainSegments + 1 ) * 3 ),
			mainCoreGeo,
			mainGlowGeo,
			coreMat,
			glowMat,
			forks,
			lastTick: - 1,
			lightAnchor: new Vector3( 0, 0, length * 0.5 )
		};

	}

	_buildImpactBurst( opts, preset ) {

		const burstRadius = Number.isFinite( opts.burstRadius ) ? Math.max( 0.2, opts.burstRadius ) : preset.burstRadius;
		const spikeCount = Math.max( 4, Math.floor( Number.isFinite( opts.spikeCount ) ? opts.spikeCount : preset.spikeCount ) );
		const sparkCount = Math.max( 6, Math.floor( Number.isFinite( opts.sparkCount ) ? opts.sparkCount : preset.sparkCount ) );

		// Central anime impact flash core
		const flashGeo = this._ownGeometry( new IcosahedronGeometry( 1.0, 2 ) );
		const flashMat = this._ownMaterial( new MeshBasicMaterial( {
			color: this.coreColor,
			transparent: true,
			opacity: 1.0,
			blending: AdditiveBlending,
			depthWrite: false
		} ) );
		const flashMesh = new Mesh( flashGeo, flashMat );
		flashMesh.name = 'ImpactFlashCore';
		this._fxGroup.add( flashMesh );

		// Secondary shock halo ring
		const haloGeo = this._ownGeometry( new TorusGeometry( 1.0, 0.05, 10, 48 ) );
		const haloMat = this._ownMaterial( new MeshBasicMaterial( {
			color: this.primaryColor,
			transparent: true,
			opacity: 0.85,
			blending: AdditiveBlending,
			depthWrite: false
		} ) );
		const haloMesh = new Mesh( haloGeo, haloMat );
		haloMesh.name = 'ImpactShockHalo';
		this._fxGroup.add( haloMesh );

		// Tapered anime speed-spikes
		const spikeGeo = this._ownGeometry( _createAnimeSpikeGeometry() );
		const spikeMat = this._ownMaterial( new MeshBasicMaterial( {
			color: this.primaryColor.clone().lerp( this.coreColor, 0.45 ),
			transparent: true,
			opacity: 0.96,
			blending: AdditiveBlending,
			depthWrite: false
		} ) );
		const spikeInst = new InstancedMesh( spikeGeo, spikeMat, spikeCount );
		spikeInst.name = 'ImpactSpeedSpikes';
		spikeInst.frustumCulled = false;
		this._fxGroup.add( spikeInst );

		// Radial hit-sparks
		const sparkGeo = this._ownGeometry( new OctahedronGeometry( 0.055, 0 ) );
		const sparkMat = this._ownMaterial( new MeshBasicMaterial( {
			color: this.secondaryColor.clone().lerp( this.coreColor, 0.5 ),
			transparent: true,
			opacity: 0.95,
			blending: AdditiveBlending,
			depthWrite: false
		} ) );
		const sparkInst = new InstancedMesh( sparkGeo, sparkMat, sparkCount );
		sparkInst.name = 'ImpactHitSparks';
		sparkInst.frustumCulled = false;
		this._fxGroup.add( sparkInst );

		const rng = _mulberry32( ( this.seed ^ 0x4f3e2d1c ) | 0 );
		const goldenAngle = Math.PI * ( 3 - Math.sqrt( 5 ) );
		const spikes = new Array( spikeCount );

		for ( let i = 0; i < spikeCount; i ++ ) {

			const y = 1 - ( ( i + 0.5 ) / spikeCount ) * 2;
			const rad = Math.sqrt( Math.max( 0, 1 - y * y ) );
			const theta = goldenAngle * i + ( rng() - 0.5 ) * 0.45;
			const dir = new Vector3(
				Math.cos( theta ) * rad + ( rng() - 0.5 ) * 0.2,
				y + ( rng() - 0.5 ) * 0.2,
				Math.sin( theta ) * rad + ( rng() - 0.5 ) * 0.2
			).normalize();

			spikes[ i ] = {
				dir,
				lengthMult: 0.65 + 0.85 * rng(),
				widthMult: 0.55 + 0.85 * rng(),
				speedMult: 0.65 + 0.75 * rng(),
				delay: rng() * 0.10
			};

		}

		const sparks = new Array( sparkCount );

		for ( let i = 0; i < sparkCount; i ++ ) {

			const cosT = 2 * rng() - 1;
			const sinT = Math.sqrt( Math.max( 0, 1 - cosT * cosT ) );
			const phi = TWO_PI * rng();
			const dir = new Vector3( sinT * Math.cos( phi ), cosT, sinT * Math.sin( phi ) );

			sparks[ i ] = {
				dir,
				speed: burstRadius * ( 1.4 + 2.4 * rng() ),
				gravity: 4.5 + 4.5 * rng(),
				size: 0.55 + 1.15 * rng(),
				stretch: 1.8 + 2.6 * rng()
			};

		}

		this._state = {
			burstRadius,
			flashMesh,
			flashMat,
			haloMesh,
			haloMat,
			spikeInst,
			spikeMat,
			sparkInst,
			sparkMat,
			spikes,
			sparks
		};

	}

	// -----------------------------------------------------------------------
	// Pure-Time Preset Evaluators (zero per-frame heap allocations)
	// -----------------------------------------------------------------------

	_evaluateSwordSlash( progress ) {

		const st = this._state;
		const segs = st.segments;
		const radius = st.radius;
		const arcAngle = st.arcAngle;
		const halfArc = arcAngle * 0.5;

		// Rapid ease-out katana sweep for head, trailing tail follows smoothly
		const headLead = Math.min( 1.0, progress * 1.48 );
		const oneMinusLead = 1.0 - headLead;
		const headU = 1.0 - oneMinusLead * oneMinusLead * oneMinusLead;
		const tailU = _smoothstep( 0.14, 1.0, progress );
		const spanU = Math.max( 0.0, headU - tailU );

		const fadeIn = _smoothstep( 0.0, 0.08, progress );
		const fadeOut = 1.0 - _smoothstep( 0.62, 1.0, progress );
		const env = fadeIn * fadeOut;

		const auraPos = st.auraGeo.getAttribute( 'position' ).array;
		const auraCol = st.auraGeo.getAttribute( 'color' ).array;
		const corePos = st.coreGeo.getAttribute( 'position' ).array;
		const coreCol = st.coreGeo.getAttribute( 'color' ).array;

		const pCol = this.primaryColor;
		const cCol = this.coreColor;
		const sCol = this.secondaryColor;

		for ( let i = 0; i <= segs; i ++ ) {

			const s = i / segs; // 0 = tail, 1 = head tip
			const u = tailU + s * spanU;
			const angle = - halfArc + u * arcAngle;
			const ca = Math.cos( angle );
			const sa = Math.sin( angle );

			// Crescent taper: razor sharp at tip and tail, bold anime swell toward leading third
			const crescent = Math.sin( s * Math.PI );
			const leadBias = 0.65 + 0.55 * s;
			const auraHalfW = st.ribbonWidth * 0.5 * crescent * leadBias * ( 0.55 + 0.45 * env );
			const coreHalfW = st.ribbonWidth * 0.21 * crescent * leadBias * ( 0.6 + 0.4 * env );

			const rInAura = Math.max( 0.05, radius - auraHalfW * 0.65 );
			const rOutAura = radius + auraHalfW * 1.35;
			const rInCore = Math.max( 0.05, radius - coreHalfW * 0.5 );
			const rOutCore = radius + coreHalfW * 1.1;

			// Slight graceful katana pitch lift across arc
			const yArc = Math.sin( ( u - 0.5 ) * Math.PI ) * 0.14 * radius;

			const o0 = i * 6;
			const o1 = o0 + 3;

			auraPos[ o0 ] = ca * rInAura;
			auraPos[ o0 + 1 ] = yArc;
			auraPos[ o0 + 2 ] = sa * rInAura;
			auraPos[ o1 ] = ca * rOutAura;
			auraPos[ o1 + 1 ] = yArc;
			auraPos[ o1 + 2 ] = sa * rOutAura;

			corePos[ o0 ] = ca * rInCore;
			corePos[ o0 + 1 ] = yArc;
			corePos[ o0 + 2 ] = sa * rInCore;
			corePos[ o1 ] = ca * rOutCore;
			corePos[ o1 + 1 ] = yArc;
			corePos[ o1 + 2 ] = sa * rOutCore;

			// Vertex color brightness encodes additive glow profile
			const tailFade = _smoothstep( 0.0, 0.35, s ) * env;
			const tipHot = _smoothstep( 0.55, 0.96, s );

			_cTmp.copy( sCol ).lerp( pCol, _smoothstep( 0.15, 0.75, s ) );
			auraCol[ o0 ] = _cTmp.r * tailFade * 0.35;
			auraCol[ o0 + 1 ] = _cTmp.g * tailFade * 0.35;
			auraCol[ o0 + 2 ] = _cTmp.b * tailFade * 0.35;

			_cTmp.copy( pCol ).lerp( cCol, tipHot * 0.55 );
			auraCol[ o1 ] = _cTmp.r * tailFade;
			auraCol[ o1 + 1 ] = _cTmp.g * tailFade;
			auraCol[ o1 + 2 ] = _cTmp.b * tailFade;

			_cTmp.copy( pCol ).lerp( cCol, 0.75 + 0.25 * tipHot );
			const coreBright = tailFade * ( 0.85 + 0.35 * tipHot );
			coreCol[ o0 ] = _cTmp.r * coreBright * 0.65;
			coreCol[ o0 + 1 ] = _cTmp.g * coreBright * 0.65;
			coreCol[ o0 + 2 ] = _cTmp.b * coreBright * 0.65;
			coreCol[ o1 ] = cCol.r * coreBright;
			coreCol[ o1 + 1 ] = cCol.g * coreBright;
			coreCol[ o1 + 2 ] = cCol.b * coreBright;

		}

		st.auraGeo.getAttribute( 'position' ).needsUpdate = true;
		st.auraGeo.getAttribute( 'color' ).needsUpdate = true;
		st.coreGeo.getAttribute( 'position' ).needsUpdate = true;
		st.coreGeo.getAttribute( 'color' ).needsUpdate = true;
		st.auraMat.opacity = 0.92 * env;
		st.coreMat.opacity = env;

		// Trailing tangential spark motes
		const sparks = st.sparks;

		for ( let i = 0; i < sparks.length; i ++ ) {

			const sp = sparks[ i ];

			if ( headU < sp.birthU ) {

				_vScale.set( 0, 0, 0 );
				_vPos.set( 0, 0, 0 );
				_qRot.identity();
				_mInst.compose( _vPos, _qRot, _vScale );
				st.sparkInst.setMatrixAt( i, _mInst );
				continue;

			}

			// Deterministic time elapsed since the slash head swept past birthU
			const birthProgress = Math.max( 0.0, ( 1.0 - Math.cbrt( Math.max( 0.0, 1.0 - sp.birthU ) ) ) / 1.48 );
			const age = Math.max( 0.0, progress - birthProgress );
			const lifeU = age / sp.lifeSpan;

			if ( lifeU >= 1.0 ) {

				_vScale.set( 0, 0, 0 );
				_vPos.set( 0, 0, 0 );
				_qRot.identity();
				_mInst.compose( _vPos, _qRot, _vScale );
				st.sparkInst.setMatrixAt( i, _mInst );
				continue;

			}

			const angle = - halfArc + sp.birthU * arcAngle;
			const ca = Math.cos( angle );
			const sa = Math.sin( angle );
			const tx = - sa;
			const tz = ca;
			const r0 = radius + sp.radialJitter;
			const y0 = Math.sin( ( sp.birthU - 0.5 ) * Math.PI ) * 0.14 * radius;
			const ageSec = age * this.duration;

			_vPos.set(
				ca * r0 + ( tx * sp.tangentSpeed + ca * sp.radialSpeed ) * ageSec,
				y0 + sp.upSpeed * ageSec - 2.2 * ageSec * ageSec,
				sa * r0 + ( tz * sp.tangentSpeed + sa * sp.radialSpeed ) * ageSec
			);

			_vDir.set(
				tx * sp.tangentSpeed + ca * sp.radialSpeed,
				sp.upSpeed - 4.4 * ageSec,
				tz * sp.tangentSpeed + sa * sp.radialSpeed
			);
			if ( _vDir.lengthSq() > 1e-6 ) _vDir.normalize();
			else _vDir.set( 0, 1, 0 );

			_qRot.setFromUnitVectors( UP_AXIS, _vDir );
			const sFade = ( 1.0 - _smoothstep( 0.35, 1.0, lifeU ) ) * sp.size;
			_vScale.set( sFade * 0.6, sFade * 2.4, sFade * 0.6 );
			_mInst.compose( _vPos, _qRot, _vScale );
			st.sparkInst.setMatrixAt( i, _mInst );

		}

		st.sparkInst.instanceMatrix.needsUpdate = true;
		st.sparkMat.opacity = 0.95 * ( 1.0 - _smoothstep( 0.72, 1.0, progress ) );

		// Dynamic light rides the glowing katana tip
		if ( this.light ) {

			const tipAngle = - halfArc + headU * arcAngle;
			const sx = this._fxGroup.scale.x;
			this.light.position.set(
				Math.cos( tipAngle ) * radius * sx,
				Math.sin( ( headU - 0.5 ) * Math.PI ) * 0.14 * radius * sx,
				Math.sin( tipAngle ) * radius * sx
			);
			const lightEnv = Math.sin( progress * Math.PI ) * ( 1.0 - 0.35 * progress );
			this.light.intensity = this.baseLightIntensity * Math.max( 0.0, lightEnv );

		}

	}

	_evaluateShockwaveRing( progress ) {

		const st = this._state;
		const oneMinusP = 1.0 - progress;
		const easeOut = 1.0 - oneMinusP * oneMinusP * oneMinusP;
		const curR = st.maxRadius * ( 0.08 + 0.92 * easeOut );

		const fadeIn = _smoothstep( 0.0, 0.06, progress );
		const fadeOut = 1.0 - _smoothstep( 0.28, 1.0, progress );
		const env = fadeIn * fadeOut;

		const ySquash = Math.max( 0.15, 1.0 - progress * 0.72 );
		st.outerRing.scale.set( curR, curR * ySquash, curR );
		st.coreRing.scale.set( curR * 1.02, curR * ySquash * 0.7, curR * 1.02 );
		st.pressureDisc.scale.set( curR * 1.04, 1.0, curR * 1.04 );

		st.outerMat.opacity = 0.88 * env;
		st.coreMat.opacity = 0.96 * fadeIn * ( 1.0 - _smoothstep( 0.18, 0.88, progress ) );
		st.discMat.opacity = 0.52 * env;

		// Radial dust & spark burst
		const tSec = progress * this.duration;
		const sparks = st.sparks;

		for ( let i = 0; i < sparks.length; i ++ ) {

			const sp = sparks[ i ];
			const r = curR * ( 0.45 + 0.65 * sp.speedMult );
			const y = Math.max( 0.02, sp.upVel * tSec - 3.6 * tSec * tSec );
			_vPos.set( sp.cosA * r, y, sp.sinA * r );
			_qRot.setFromAxisAngle( UP_AXIS, sp.angle + sp.spin * tSec );

			const sScale = sp.size * fadeIn * ( 1.0 - _smoothstep( 0.40, 1.0, progress ) );
			_vScale.set( sScale * 1.25, sScale * 0.65, sScale * 1.85 );
			_mInst.compose( _vPos, _qRot, _vScale );
			st.sparkInst.setMatrixAt( i, _mInst );

		}

		st.sparkInst.instanceMatrix.needsUpdate = true;
		st.sparkMat.opacity = 0.9 * env;

		if ( this.light ) {

			this.light.position.set( 0, 0.35 * this._fxGroup.scale.y, 0 );
			const peak = _smoothstep( 0.0, 0.08, progress ) * ( 1.0 - _smoothstep( 0.12, 1.0, progress ) );
			this.light.intensity = this.baseLightIntensity * peak;

		}

	}

	_evaluateEnergyBeam( progress, timeSeconds ) {

		const st = this._state;
		const shootIn = _smoothstep( 0.0, 0.12, progress );
		const powerDown = 1.0 - _smoothstep( 0.82, 1.0, progress );
		const env = shootIn * powerDown;

		const activeLen = Math.max( 0.01, st.length * shootIn );
		const pulseCore = 1.0 + 0.14 * Math.sin( timeSeconds * 42.0 ) + 0.08 * Math.sin( timeSeconds * 71.0 );
		const pulseSheath = 1.0 + 0.18 * Math.sin( timeSeconds * 29.0 + 1.1 );
		const radScale = ( 0.35 + 0.65 * powerDown );

		st.coreMesh.scale.set( radScale * pulseCore, radScale * pulseCore, activeLen );
		st.sheathMesh.scale.set( radScale * pulseSheath, radScale * pulseSheath, activeLen );
		const muzzleScale = env * ( 0.85 + 0.25 * Math.sin( timeSeconds * 53.0 ) );
		st.muzzleMesh.scale.setScalar( Math.max( 0.001, muzzleScale ) );

		st.coreMat.opacity = 0.98 * env;
		st.sheathMat.opacity = 0.56 * env;
		st.muzzleMat.opacity = 0.94 * env;
		st.helixMat.opacity = 0.92 * env;

		// Update outer twisting helix energy ribbons in-place
		const segs = st.segments;
		const turns = st.helixTurns;
		const hRadBase = st.helixRadius * radScale;
		const halfRibbonW = st.beamRadius * 0.38 * radScale;
		const pCol = this.primaryColor;
		const cCol = this.coreColor;
		const sCol = this.secondaryColor;

		for ( let h = 0; h < st.helices.length; h ++ ) {

			const helix = st.helices[ h ];
			const pos = helix.geo.getAttribute( 'position' ).array;
			const col = helix.geo.getAttribute( 'color' ).array;

			for ( let i = 0; i <= segs; i ++ ) {

				const u = i / segs;
				const z = u * activeLen;
				const theta = u * turns * TWO_PI - timeSeconds * 16.0 + helix.phase;
				const endTaper = Math.sin( u * Math.PI );
				const wave = 0.88 + 0.18 * Math.sin( u * 14.0 - timeSeconds * 22.0 + helix.phase );
				const r = hRadBase * ( 0.35 + 0.65 * endTaper ) * wave;

				const ct = Math.cos( theta );
				const stSin = Math.sin( theta );
				const cx = ct * r;
				const cy = stSin * r;

				// Ribbon width along radial vector for vibrant silhouette readability
				const w = halfRibbonW * ( 0.25 + 0.75 * endTaper );
				const o0 = i * 6;
				const o1 = o0 + 3;

				pos[ o0 ] = cx - ct * w;
				pos[ o0 + 1 ] = cy - stSin * w;
				pos[ o0 + 2 ] = z;
				pos[ o1 ] = cx + ct * w;
				pos[ o1 + 1 ] = cy + stSin * w;
				pos[ o1 + 2 ] = z;

				const bright = env * ( 0.25 + 0.75 * endTaper ) * ( 0.8 + 0.2 * Math.sin( u * 18.0 - timeSeconds * 30.0 ) );
				_cTmp.copy( sCol ).lerp( pCol, 0.5 + 0.5 * Math.sin( u * Math.PI ) );
				col[ o0 ] = _cTmp.r * bright * 0.7;
				col[ o0 + 1 ] = _cTmp.g * bright * 0.7;
				col[ o0 + 2 ] = _cTmp.b * bright * 0.7;

				_cTmp.copy( pCol ).lerp( cCol, 0.55 );
				col[ o1 ] = _cTmp.r * bright;
				col[ o1 + 1 ] = _cTmp.g * bright;
				col[ o1 + 2 ] = _cTmp.b * bright;

			}

			helix.geo.getAttribute( 'position' ).needsUpdate = true;
			helix.geo.getAttribute( 'color' ).needsUpdate = true;

		}

		if ( this.light ) {

			_vPos.set( 0, 0, activeLen * 0.28 );
			_vPos.applyMatrix4( this._fxGroup.matrix );
			this.light.position.copy( _vPos );
			const pulse = 0.86 + 0.14 * Math.sin( timeSeconds * 46.0 );
			this.light.intensity = this.baseLightIntensity * env * pulse;

		}

	}

	/**
	 * Fills `spine` (`(segments + 1) * 3` floats, where `segments` is a power of 2) using
	 * deterministic 3D midpoint displacement between `(x0, y0, z0)` and `(x1, y1, z1)`.
	 *
	 * @private
	 */
	_fillMidpointDisplacedSpine( spine, segments, x0, y0, z0, x1, y1, z1, jitter, rng ) {

		spine[ 0 ] = x0;
		spine[ 1 ] = y0;
		spine[ 2 ] = z0;
		const endOff = segments * 3;
		spine[ endOff ] = x1;
		spine[ endOff + 1 ] = y1;
		spine[ endOff + 2 ] = z1;

		// Build orthonormal basis perpendicular to chord for authentic jagged 3D lightning arcs
		_vDir.set( x1 - x0, y1 - y0, z1 - z0 );
		if ( _vDir.lengthSq() < 1e-8 ) _vDir.set( 0, 0, 1 );
		else _vDir.normalize();

		if ( Math.abs( _vDir.y ) < 0.9 ) _vRef.set( 0, 1, 0 );
		else _vRef.set( 1, 0, 0 );
		_vRight.crossVectors( _vDir, _vRef ).normalize();
		_vUp.crossVectors( _vRight, _vDir ).normalize();

		let step = segments;
		let amp = jitter;

		while ( step > 1 ) {

			const half = step >> 1;

			for ( let i = 0; i < segments; i += step ) {

				const a = i * 3;
				const b = ( i + step ) * 3;
				const m = ( i + half ) * 3;

				const offR = ( rng() * 2 - 1 ) * amp;
				const offU = ( rng() * 2 - 1 ) * amp;

				spine[ m ] = ( spine[ a ] + spine[ b ] ) * 0.5 + _vRight.x * offR + _vUp.x * offU;
				spine[ m + 1 ] = ( spine[ a + 1 ] + spine[ b + 1 ] ) * 0.5 + _vRight.y * offR + _vUp.y * offU;
				spine[ m + 2 ] = ( spine[ a + 2 ] + spine[ b + 2 ] ) * 0.5 + _vRight.z * offR + _vUp.z * offU;

			}

			step = half;
			amp *= 0.52;

		}

	}

	/**
	 * Writes a crossed-quad 3D ribbon geometry in-place along `spine`.
	 *
	 * @private
	 */
	_writeCrossedRibbonFromSpine( geo, spine, segments, baseHalfWidth, taperToTip, innerColor, outerColor, brightness ) {

		const pos = geo.getAttribute( 'position' ).array;
		const col = geo.getAttribute( 'color' ).array;

		for ( let i = 0; i <= segments; i ++ ) {

			const i3 = i * 3;
			const px = spine[ i3 ];
			const py = spine[ i3 + 1 ];
			const pz = spine[ i3 + 2 ];

			const prevIdx = Math.max( 0, i - 1 ) * 3;
			const nextIdx = Math.min( segments, i + 1 ) * 3;

			_vTan.set(
				spine[ nextIdx ] - spine[ prevIdx ],
				spine[ nextIdx + 1 ] - spine[ prevIdx + 1 ],
				spine[ nextIdx + 2 ] - spine[ prevIdx + 2 ]
			);
			if ( _vTan.lengthSq() < 1e-8 ) _vTan.set( 0, 0, 1 );
			else _vTan.normalize();

			if ( Math.abs( _vTan.y ) < 0.9 ) _vRef.set( 0, 1, 0 );
			else _vRef.set( 1, 0, 0 );
			_vRight.crossVectors( _vTan, _vRef ).normalize();
			_vUp.crossVectors( _vRight, _vTan ).normalize();

			const u = i / segments;
			const taper = taperToTip ? ( 1.0 - 0.85 * u ) : ( 0.65 + 0.35 * Math.sin( u * Math.PI ) );
			const hw = baseHalfWidth * taper;

			const rx = _vRight.x * hw;
			const ry = _vRight.y * hw;
			const rz = _vRight.z * hw;
			const ux = _vUp.x * hw;
			const uy = _vUp.y * hw;
			const uz = _vUp.z * hw;

			const vBase = i * 12; // 4 vertices * 3 floats

			// Plane A: -right, +right
			pos[ vBase ] = px - rx;
			pos[ vBase + 1 ] = py - ry;
			pos[ vBase + 2 ] = pz - rz;
			pos[ vBase + 3 ] = px + rx;
			pos[ vBase + 4 ] = py + ry;
			pos[ vBase + 5 ] = pz + rz;

			// Plane B: -up, +up
			pos[ vBase + 6 ] = px - ux;
			pos[ vBase + 7 ] = py - uy;
			pos[ vBase + 8 ] = pz - uz;
			pos[ vBase + 9 ] = px + ux;
			pos[ vBase + 10 ] = py + uy;
			pos[ vBase + 11 ] = pz + uz;

			_cTmp.copy( innerColor ).lerp( outerColor, u * 0.45 );
			const br = brightness * ( taperToTip ? ( 1.0 - 0.55 * u ) : 1.0 );

			for ( let k = 0; k < 4; k ++ ) {

				const ck = vBase + k * 3;
				col[ ck ] = _cTmp.r * br;
				col[ ck + 1 ] = _cTmp.g * br;
				col[ ck + 2 ] = _cTmp.b * br;

			}

		}

		geo.getAttribute( 'position' ).needsUpdate = true;
		geo.getAttribute( 'color' ).needsUpdate = true;

	}

	_evaluateLightningBolt( progress, elapsed ) {

		const st = this._state;
		const tick = Math.floor( Math.max( 0, elapsed ) * this.stepFps );

		const fadeIn = _smoothstep( 0.0, 0.04, progress );
		const fadeOut = 1.0 - _smoothstep( 0.72, 1.0, progress );

		// Deterministic quantized tick flicker
		const tickRng = _mulberry32( ( this.seed ^ Math.imul( tick + 1, 0x9e3779b1 ) ) | 0 );
		const tickFlicker = 0.62 + 0.38 * tickRng();
		const env = fadeIn * fadeOut * tickFlicker;

		if ( tick !== st.lastTick ) {

			st.lastTick = tick;

			// Regenerate deterministic midpoint-displaced main bolt spine
			this._fillMidpointDisplacedSpine(
				st.mainSpine,
				st.mainSegments,
				0, 0, 0,
				0, 0, st.length,
				st.jitterAmount,
				tickRng
			);

			const midIdx = ( st.mainSegments >> 1 ) * 3;
			st.lightAnchor.set( st.mainSpine[ midIdx ], st.mainSpine[ midIdx + 1 ], st.mainSpine[ midIdx + 2 ] );

			this._writeCrossedRibbonFromSpine(
				st.mainCoreGeo, st.mainSpine, st.mainSegments,
				0.045, false, this.coreColor, this.primaryColor, 1.0
			);
			this._writeCrossedRibbonFromSpine(
				st.mainGlowGeo, st.mainSpine, st.mainSegments,
				0.145, false, this.primaryColor, this.secondaryColor, 0.85
			);

			// Regenerate deterministic secondary branching forks
			for ( let f = 0; f < st.forks.length; f ++ ) {

				const fk = st.forks[ f ];
				const anchorStep = Math.max( 4, Math.min( st.mainSegments - 4, Math.floor( ( 0.22 + 0.56 * tickRng() ) * st.mainSegments ) ) );
				const a3 = anchorStep * 3;
				const sx = st.mainSpine[ a3 ];
				const sy = st.mainSpine[ a3 + 1 ];
				const sz = st.mainSpine[ a3 + 2 ];

				const forkLen = st.length * ( 0.22 + 0.24 * tickRng() );
				const splayAng = tickRng() * TWO_PI;
				const splayRad = forkLen * ( 0.48 + 0.42 * tickRng() );
				const ex = sx + Math.cos( splayAng ) * splayRad;
				const ey = sy + Math.sin( splayAng ) * splayRad;
				const ez = Math.min( st.length * 1.08, sz + forkLen * ( 0.55 + 0.35 * tickRng() ) );

				this._fillMidpointDisplacedSpine(
					fk.spine,
					st.forkSegments,
					sx, sy, sz,
					ex, ey, ez,
					st.jitterAmount * 0.42,
					tickRng
				);

				this._writeCrossedRibbonFromSpine(
					fk.coreGeo, fk.spine, st.forkSegments,
					0.028, true, this.coreColor, this.primaryColor, 0.9
				);
				this._writeCrossedRibbonFromSpine(
					fk.glowGeo, fk.spine, st.forkSegments,
					0.088, true, this.primaryColor, this.secondaryColor, 0.72
				);

			}

		}

		st.coreMat.opacity = env;
		st.glowMat.opacity = 0.65 * env;

		if ( this.light ) {

			_vPos.copy( st.lightAnchor ).applyMatrix4( this._fxGroup.matrix );
			this.light.position.copy( _vPos );
			this.light.intensity = this.baseLightIntensity * env;

		}

	}

	_evaluateImpactBurst( progress ) {

		const st = this._state;
		const radius = st.burstRadius;
		const fadeIn = _smoothstep( 0.0, 0.05, progress );
		const fadeOut = 1.0 - _smoothstep( 0.32, 1.0, progress );
		const env = fadeIn * fadeOut;

		// Central anime hit-flash pops violently in first 15%, then contracts
		const flashEnv = fadeIn * ( 1.0 - _smoothstep( 0.08, 0.42, progress ) );
		const flashScale = Math.max( 0.001, radius * 0.38 * ( 0.35 + 0.95 * _smoothstep( 0.0, 0.14, progress ) ) * ( 0.25 + 0.75 * flashEnv ) );
		st.flashMesh.scale.setScalar( flashScale );
		st.flashMat.opacity = flashEnv;

		// Expanding impact halo ring
		const oneMinusP = 1.0 - progress;
		const easeOut = 1.0 - oneMinusP * oneMinusP * oneMinusP;
		const haloR = Math.max( 0.01, radius * ( 0.12 + 0.98 * easeOut ) );
		st.haloMesh.scale.set( haloR, haloR, haloR * 0.4 );
		st.haloMat.opacity = 0.85 * fadeIn * ( 1.0 - _smoothstep( 0.22, 0.90, progress ) );

		// Tapered outward anime speed-spikes
		const spikes = st.spikes;

		for ( let i = 0; i < spikes.length; i ++ ) {

			const sp = spikes[ i ];
			const localP = MathUtils.clamp( ( progress - sp.delay ) / Math.max( 0.05, 1.0 - sp.delay ), 0, 1 );

			if ( localP <= 0 || localP >= 1 ) {

				_vScale.set( 0, 0, 0 );
				_vPos.set( 0, 0, 0 );
				_qRot.identity();
				_mInst.compose( _vPos, _qRot, _vScale );
				st.spikeInst.setMatrixAt( i, _mInst );
				continue;

			}

			const l1 = 1.0 - localP;
			const lEase = 1.0 - l1 * l1 * l1;
			const offset = radius * 0.12 + radius * 0.72 * lEase * sp.speedMult;
			const spikeLen = radius * 0.78 * sp.lengthMult * Math.sin( localP * Math.PI );
			const spikeW = radius * 0.22 * sp.widthMult * ( 1.0 - localP * 0.78 );

			_vPos.copy( sp.dir ).multiplyScalar( offset );
			_qRot.setFromUnitVectors( UP_AXIS, sp.dir );
			_vScale.set( spikeW, Math.max( 0.001, spikeLen ), spikeW );
			_mInst.compose( _vPos, _qRot, _vScale );
			st.spikeInst.setMatrixAt( i, _mInst );

		}

		st.spikeInst.instanceMatrix.needsUpdate = true;
		st.spikeMat.opacity = 0.96 * env;

		// Radial velocity-aligned hit sparks
		const tSec = progress * this.duration;
		const sparks = st.sparks;

		for ( let i = 0; i < sparks.length; i ++ ) {

			const sp = sparks[ i ];
			const vx = sp.dir.x * sp.speed;
			const vy = sp.dir.y * sp.speed;
			const vz = sp.dir.z * sp.speed;

			_vPos.set(
				vx * tSec,
				vy * tSec - 0.5 * sp.gravity * tSec * tSec,
				vz * tSec
			);
			_vDir.set( vx, vy - sp.gravity * tSec, vz );
			if ( _vDir.lengthSq() > 1e-6 ) _vDir.normalize();
			else _vDir.copy( sp.dir );

			_qRot.setFromUnitVectors( UP_AXIS, _vDir );
			const sFade = sp.size * fadeIn * ( 1.0 - _smoothstep( 0.42, 1.0, progress ) );
			_vScale.set( sFade * 0.55, sFade * sp.stretch, sFade * 0.55 );
			_mInst.compose( _vPos, _qRot, _vScale );
			st.sparkInst.setMatrixAt( i, _mInst );

		}

		st.sparkInst.instanceMatrix.needsUpdate = true;
		st.sparkMat.opacity = 0.95 * env;

		if ( this.light ) {

			this.light.position.set( 0, 0, 0 );
			const peak = _smoothstep( 0.0, 0.05, progress ) * ( 1.0 - _smoothstep( 0.08, 1.0, progress ) );
			this.light.intensity = this.baseLightIntensity * peak;

		}

	}

	/**
	 * Pure-time deterministic evaluation of the VFX rig and its dynamic `PointLight` at `timeSeconds`.
	 *
	 * Outside `[ triggerTime, triggerTime + duration ]` (when `loop === false`), hides all VFX meshes
	 * and sets `light.intensity = 0` cleanly. Seeking to any timestamp yields identical output with
	 * zero per-frame allocations.
	 *
	 * @param {number} timeSeconds - Timeline timestamp in seconds.
	 * @return {ActionVFXRig} This instance for chaining.
	 */
	evaluate( timeSeconds ) {

		const t = Number.isFinite( timeSeconds ) ? timeSeconds : 0;
		const rawElapsed = t - this.triggerTime;

		if ( rawElapsed < 0 || ( ! this.loop && rawElapsed > this.duration ) ) {

			this._fxGroup.visible = false;
			this.currentProgress = - 1;
			if ( this.light ) this.light.intensity = 0;
			return this;

		}

		const elapsed = this.loop ? ( rawElapsed % this.duration ) : rawElapsed;
		const progress = MathUtils.clamp( elapsed / this.duration, 0, 1 );
		this.currentProgress = progress;
		this._fxGroup.visible = true;

		if ( this.presetName === 'SWORD_SLASH' ) {

			this._evaluateSwordSlash( progress );

		} else if ( this.presetName === 'SHOCKWAVE_RING' ) {

			this._evaluateShockwaveRing( progress );

		} else if ( this.presetName === 'ENERGY_BEAM' ) {

			this._evaluateEnergyBeam( progress, t );

		} else if ( this.presetName === 'LIGHTNING_BOLT' ) {

			this._evaluateLightningBolt( progress, elapsed );

		} else if ( this.presetName === 'IMPACT_BURST' ) {

			this._evaluateImpactBurst( progress );

		}

		return this;

	}

	/**
	 * Disposes all owned geometries, materials, and removes child meshes & light.
	 */
	dispose() {

		for ( let i = 0; i < this._geometries.length; i ++ ) {

			this._geometries[ i ].dispose();

		}

		for ( let i = 0; i < this._materials.length; i ++ ) {

			this._materials[ i ].dispose();

		}

		this._geometries = [];
		this._materials = [];
		this._fxGroup.clear();

		if ( this.light && this.light.parent ) {

			this.light.parent.remove( this.light );

		}

		this.light = null;

	}

}

export default ActionVFXRig;
