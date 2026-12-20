/**
 * UE5 Niagara-Style High-Density GPU Compute + Velocity-Stretched Particle System for Rusty3JS.
 *
 * Supports 10,000–65,536 particles driven by a true WebGPU TSL compute shader simulation
 * (`instancedArray` + `Fn(...).compute( count )` + `renderer.compute()`) alongside a 100%
 * deterministic CPU physics fallback (`evaluate( timeSeconds )` / `stepCPU( dt )`) for
 * frame-accurate offline video seeking, motion-blur accumulation, WebGL, and Node.js testing.
 *
 * Full Niagara physics stack on BOTH GPU Compute and CPU:
 * 1. Continuous 2-octave analytic divergence-free 3D curl-noise turbulence (`div(C) === 0`)
 * 2. 3D gravity / buoyancy + stable exponential aerodynamic drag
 * 3. Radial vortex swirl + central attractor force
 * 4. Physical floor-plane bounce collision (`floorY`, `bounceRestitution`, `floorFriction`, impact scatter)
 * 5. Velocity-aligned screen-space streak stretching (`positionNode` on an `InstancedMesh` of unit quads)
 * 6. Physical blackbody temperature / color-over-life curve (`colorStart -> colorMid -> colorEnd`)
 *    with incandescent hot head tapering into a silky motion-blur tail (or soft optical bokeh disc)
 *
 * Zero `pow()` calls (strictly Intel UHD / Dawn WGSL NaN-safe).
 *
 * @module GPUParticleSystem
 */

import {
	AdditiveBlending,
	Color,
	DoubleSide,
	Group,
	InstancedMesh,
	MeshBasicNodeMaterial,
	NormalBlending,
	PlaneGeometry,
	Vector3
} from 'three/webgpu';
import {
	Fn,
	If,
	cameraPosition,
	cameraWorldMatrix,
	clamp,
	cos,
	cross,
	dot,
	exp,
	float,
	hash,
	instanceIndex,
	instancedArray,
	length,
	max,
	min,
	mix,
	modelWorldMatrixInverse,
	positionGeometry,
	select,
	sin,
	smoothstep,
	sqrt,
	step,
	uint,
	uniform,
	uv,
	vec3,
	vec4
} from 'three/tsl';

const TWO_PI = Math.PI * 2;
const MAX_PARTICLE_COUNT = 65536;

// Module-scoped scratch vectors for zero per-frame allocations
const _curlOut = [ 0, 0, 0 ];
const _v1 = /*@__PURE__*/ new Vector3();

/**
 * Emitter shape enumeration matching the GPU compute shader `emitterType` uniform.
 *
 * @constant
 * @type {Readonly<{CONE: number, VORTEX_RING: number, DISC: number, RAIN_BOX: number, VOLUME_BOX: number}>}
 */
export const GPU_EMITTER_TYPES = Object.freeze( {
	CONE: 0,
	VORTEX_RING: 1,
	DISC: 2,
	RAIN_BOX: 3,
	VOLUME_BOX: 4
} );

/**
 * Recursively freezes a plain object or array.
 *
 * @private
 * @param {any} value - Value to freeze.
 * @return {any} Deeply frozen value.
 */
function _deepFreeze( value ) {

	if ( value === null || typeof value !== 'object' ) return value;

	if ( Array.isArray( value ) ) {

		for ( let i = 0; i < value.length; i ++ ) {

			_deepFreeze( value[ i ] );

		}

	} else {

		const keys = Object.keys( value );

		for ( let i = 0; i < keys.length; i ++ ) {

			_deepFreeze( value[ keys[ i ] ] );

		}

	}

	return Object.freeze( value );

}

/**
 * Normalizes a color input (hex integer, CSS string, `[r, g, b]`, `Vector3`, or `Color`)
 * into a fresh `Color`.
 *
 * @private
 * @param {any} value - Color input.
 * @param {number} fallbackHex - Fallback hex color.
 * @return {Color} Fresh `Color` instance.
 */
function _resolveColor( value, fallbackHex ) {

	const c = new Color();

	if ( value === undefined || value === null ) {

		c.setHex( fallbackHex );

	} else if ( value.isColor ) {

		c.copy( value );

	} else if ( Array.isArray( value ) ) {

		c.setRGB(
			value[ 0 ] !== undefined ? value[ 0 ] : 1.0,
			value[ 1 ] !== undefined ? value[ 1 ] : 1.0,
			value[ 2 ] !== undefined ? value[ 2 ] : 1.0
		);

	} else if ( value.isVector3 ) {

		c.setRGB( value.x, value.y, value.z );

	} else {

		c.set( value );

	}

	return c;

}

/**
 * Normalizes a 3-component vector input into a fresh `Vector3`.
 *
 * @private
 * @param {any} value - Vector input.
 * @param {Array<number>} fallback - Fallback `[x, y, z]`.
 * @return {Vector3} Fresh `Vector3`.
 */
function _resolveVec3( value, fallback ) {

	if ( value === undefined || value === null ) {

		return new Vector3( fallback[ 0 ], fallback[ 1 ], fallback[ 2 ] );

	}

	if ( value.isVector3 ) return value.clone();

	if ( Array.isArray( value ) ) {

		return new Vector3(
			Number.isFinite( value[ 0 ] ) ? value[ 0 ] : fallback[ 0 ],
			Number.isFinite( value[ 1 ] ) ? value[ 1 ] : fallback[ 1 ],
			Number.isFinite( value[ 2 ] ) ? value[ 2 ] : fallback[ 2 ]
		);

	}

	return new Vector3(
		Number.isFinite( value.x ) ? value.x : fallback[ 0 ],
		Number.isFinite( value.y ) ? value.y : fallback[ 1 ],
		Number.isFinite( value.z ) ? value.z : fallback[ 2 ]
	);

}

/**
 * Deterministic PCG 32-bit hash returning a float in `[0, 1)`, matching the TSL `hash( uint )`
 * generator (`src/nodes/math/Hash.js`) identically on CPU and GPU.
 *
 * @private
 * @param {number} seedUint - Unsigned 32-bit integer seed.
 * @return {number} Pseudo-random float in `[0, 1)`.
 */
function _pcgHash( seedUint ) {

	const state = ( Math.imul( seedUint >>> 0, 747796405 ) + 2891336453 ) >>> 0;
	const shift = ( ( state >>> 28 ) + 4 ) >>> 0;
	const xored = ( ( state >>> shift ) ^ state ) >>> 0;
	const word = Math.imul( xored, 277803737 ) >>> 0;
	const result = ( ( word >>> 22 ) ^ word ) >>> 0;
	return result / 4294967296;

}

/**
 * Evaluates the exact 2-octave analytic divergence-free 3D curl-noise velocity field
 * (`div( C ) === 0` identically) at world/local coordinate `( x, y, z )` and `time`.
 *
 * Matches the WGSL compute shader `_analyticCurlNoise3D` bit-for-bit in structure and math.
 *
 * @param {number} x - X position.
 * @param {number} y - Y position.
 * @param {number} z - Z position.
 * @param {number} [time=0.0] - Animation time phase (`time * curlSpeed`).
 * @param {number} [scale=0.65] - Spatial frequency multiplier.
 * @param {Array<number>} [out=_curlOut] - Optional 3-element output array `[cx, cy, cz]`.
 * @return {Array<number>} Divergence-free 3D curl vector `[cx, cy, cz]`.
 */
export function evaluateAnalyticCurlNoise3D( x, y, z, time = 0.0, scale = 0.65, out = _curlOut ) {

	const f1 = Math.max( 0.01, scale );
	const s1 = time;

	const ax1 = f1 * x + 0.9 * s1 + 3.1;
	const bx1 = f1 * x - 0.6 * s1 + 0.9;
	const ay1 = f1 * y + 1.0 * s1;
	const by1 = f1 * y - 0.5 * s1 + 2.3;
	const az1 = f1 * z + 0.8 * s1 + 1.7;
	const bz1 = f1 * z - 0.7 * s1;

	const cx1 = - Math.sin( ax1 ) * Math.sin( by1 ) - Math.cos( az1 ) * Math.cos( bx1 );
	const cy1 = - Math.sin( ay1 ) * Math.sin( bz1 ) - Math.cos( ax1 ) * Math.cos( by1 );
	const cz1 = - Math.sin( az1 ) * Math.sin( bx1 ) - Math.cos( ay1 ) * Math.cos( bz1 );

	const f2 = f1 * 2.13;
	const s2 = s1 * 1.47;

	const ax2 = f2 * x + 0.9 * s2 + 7.8;
	const bx2 = f2 * x - 0.6 * s2 + 3.8;
	const ay2 = f2 * y + 1.0 * s2 + 4.7;
	const by2 = f2 * y - 0.5 * s2 + 8.4;
	const az2 = f2 * z + 0.8 * s2 + 6.1;
	const bz2 = f2 * z - 0.7 * s2 + 2.9;

	const cx2 = - Math.sin( ax2 ) * Math.sin( by2 ) - Math.cos( az2 ) * Math.cos( bx2 );
	const cy2 = - Math.sin( ay2 ) * Math.sin( bz2 ) - Math.cos( ax2 ) * Math.cos( by2 );
	const cz2 = - Math.sin( az2 ) * Math.sin( bx2 ) - Math.cos( ay2 ) * Math.cos( bz2 );

	out[ 0 ] = cx1 + 0.45 * cx2;
	out[ 1 ] = cy1 + 0.45 * cy2;
	out[ 2 ] = cz1 + 0.45 * cz2;

	return out;

}

/**
 * TSL 2-octave analytic divergence-free 3D curl-noise evaluator (`div(C) === 0`).
 * Identical formulation to {@link evaluateAnalyticCurlNoise3D}.
 *
 * @private
 */
const _analyticCurlNoise3D = /*@__PURE__*/ Fn( ( [ pos, phase, scale ] ) => {

	const f1 = max( scale, float( 0.01 ) ).toConst();
	const s1 = phase.toConst();

	const ax1 = f1.mul( pos.x ).add( s1.mul( 0.9 ) ).add( 3.1 );
	const bx1 = f1.mul( pos.x ).sub( s1.mul( 0.6 ) ).add( 0.9 );
	const ay1 = f1.mul( pos.y ).add( s1 );
	const by1 = f1.mul( pos.y ).sub( s1.mul( 0.5 ) ).add( 2.3 );
	const az1 = f1.mul( pos.z ).add( s1.mul( 0.8 ) ).add( 1.7 );
	const bz1 = f1.mul( pos.z ).sub( s1.mul( 0.7 ) );

	const cx1 = sin( ax1 ).mul( sin( by1 ) ).negate().sub( cos( az1 ).mul( cos( bx1 ) ) );
	const cy1 = sin( ay1 ).mul( sin( bz1 ) ).negate().sub( cos( ax1 ).mul( cos( by1 ) ) );
	const cz1 = sin( az1 ).mul( sin( bx1 ) ).negate().sub( cos( ay1 ).mul( cos( bz1 ) ) );

	const f2 = f1.mul( 2.13 ).toConst();
	const s2 = s1.mul( 1.47 ).toConst();

	const ax2 = f2.mul( pos.x ).add( s2.mul( 0.9 ) ).add( 7.8 );
	const bx2 = f2.mul( pos.x ).sub( s2.mul( 0.6 ) ).add( 3.8 );
	const ay2 = f2.mul( pos.y ).add( s2 ).add( 4.7 );
	const by2 = f2.mul( pos.y ).sub( s2.mul( 0.5 ) ).add( 8.4 );
	const az2 = f2.mul( pos.z ).add( s2.mul( 0.8 ) ).add( 6.1 );
	const bz2 = f2.mul( pos.z ).sub( s2.mul( 0.7 ) ).add( 2.9 );

	const cx2 = sin( ax2 ).mul( sin( by2 ) ).negate().sub( cos( az2 ).mul( cos( bx2 ) ) );
	const cy2 = sin( ay2 ).mul( sin( bz2 ) ).negate().sub( cos( ax2 ).mul( cos( by2 ) ) );
	const cz2 = sin( az2 ).mul( sin( bx2 ) ).negate().sub( cos( ay2 ).mul( cos( bz2 ) ) );

	return vec3(
		cx1.add( cx2.mul( 0.45 ) ),
		cy1.add( cy2.mul( 0.45 ) ),
		cz1.add( cz2.mul( 0.45 ) )
	);

}, { pos: 'vec3', phase: 'float', scale: 'float', return: 'vec3' } );

/**
 * Deeply frozen catalog of 5 Niagara-calibrated high-density GPU particle presets.
 *
 * @constant
 * @type {Readonly<Object<string, Object>>}
 */
export const GPU_PARTICLE_PRESETS = /*@__PURE__*/ _deepFreeze( {

	MOLTEN_FORGE_SPARKS: {
		id: 'MOLTEN_FORGE_SPARKS',
		name: 'MOLTEN_FORGE_SPARKS',
		label: 'Molten Forge Sparks (Floor-Bouncing Velocity Streaks)',
		count: 16384,
		emitterType: GPU_EMITTER_TYPES.CONE,
		emitterRadius: 0.42,
		emitterHeight: 0.25,
		initialSpeedMin: 4.5,
		initialSpeedMax: 11.5,
		spreadAngle: 0.68,
		lifetimeMin: 1.1,
		lifetimeMax: 2.6,
		gravity: [ 0.0, - 9.8, 0.0 ],
		drag: 0.55,
		curlScale: 0.72,
		curlStrength: 4.8,
		curlSpeed: 1.6,
		vortexStrength: 1.1,
		attractorPos: [ 0.0, 1.2, 0.0 ],
		attractorStrength: 0.0,
		enableFloorCollision: true,
		floorY: 0.0,
		bounceRestitution: 0.58,
		floorFriction: 0.22,
		baseSize: 0.022,
		velocityStretch: 0.058,
		maxStretch: 0.65,
		colorStart: 0xfff8dc, // ~4500K incandescent white-gold
		colorMid: 0xff7c14, // molten orange
		colorEnd: 0x9e1806, // cooling crimson ember
		emissiveIntensity: 3.2,
		opacity: 0.95,
		blending: 'additive'
	},

	ARCANE_ENERGY_VORTEX: {
		id: 'ARCANE_ENERGY_VORTEX',
		name: 'ARCANE_ENERGY_VORTEX',
		label: 'Arcane Cyan-Magenta Orbital Vortex Ribbons',
		count: 20000,
		emitterType: GPU_EMITTER_TYPES.VORTEX_RING,
		emitterRadius: 2.2,
		emitterHeight: 1.8,
		initialSpeedMin: 1.8,
		initialSpeedMax: 4.4,
		spreadAngle: 0.45,
		lifetimeMin: 1.8,
		lifetimeMax: 3.8,
		gravity: [ 0.0, 0.35, 0.0 ],
		drag: 0.42,
		curlScale: 0.58,
		curlStrength: 3.8,
		curlSpeed: 1.35,
		vortexStrength: 9.2,
		attractorPos: [ 0.0, 1.6, 0.0 ],
		attractorStrength: 4.4,
		enableFloorCollision: false,
		floorY: - 10.0,
		bounceRestitution: 0.0,
		floorFriction: 0.0,
		baseSize: 0.028,
		velocityStretch: 0.072,
		maxStretch: 0.85,
		colorStart: 0xe6ffff, // electric white-cyan
		colorMid: 0x26d8ff, // bright arcane cyan
		colorEnd: 0xc228ff, // luminous magenta-violet
		emissiveIntensity: 2.8,
		opacity: 0.90,
		blending: 'additive'
	},

	CINEMA_EMBER_STORM: {
		id: 'CINEMA_EMBER_STORM',
		name: 'CINEMA_EMBER_STORM',
		label: 'Turbulent Rising Embers & Warm Ash Streaks',
		count: 10000,
		emitterType: GPU_EMITTER_TYPES.DISC,
		emitterRadius: 3.4,
		emitterHeight: 0.4,
		initialSpeedMin: 0.9,
		initialSpeedMax: 2.8,
		spreadAngle: 0.42,
		lifetimeMin: 2.2,
		lifetimeMax: 5.0,
		gravity: [ 0.75, 1.85, 0.35 ],
		drag: 0.85,
		curlScale: 0.52,
		curlStrength: 4.2,
		curlSpeed: 1.1,
		vortexStrength: 0.85,
		attractorPos: [ 0.0, 2.5, 0.0 ],
		attractorStrength: 0.0,
		enableFloorCollision: true,
		floorY: 0.0,
		bounceRestitution: 0.30,
		floorFriction: 0.35,
		baseSize: 0.030,
		velocityStretch: 0.042,
		maxStretch: 0.38,
		colorStart: 0xffeea8,
		colorMid: 0xff6814,
		colorEnd: 0x701608,
		emissiveIntensity: 2.5,
		opacity: 0.92,
		blending: 'additive'
	},

	STORM_RAIN_SHEETS: {
		id: 'STORM_RAIN_SHEETS',
		name: 'STORM_RAIN_SHEETS',
		label: 'High-Speed Slanted Backlit Storm Rain Sheets',
		count: 18000,
		emitterType: GPU_EMITTER_TYPES.RAIN_BOX,
		emitterRadius: 9.0,
		emitterHeight: 11.0,
		initialSpeedMin: 12.0,
		initialSpeedMax: 18.0,
		spreadAngle: 0.08,
		lifetimeMin: 0.75,
		lifetimeMax: 1.35,
		gravity: [ - 2.6, - 22.0, 0.85 ],
		drag: 0.12,
		curlScale: 0.25,
		curlStrength: 1.1,
		curlSpeed: 0.8,
		vortexStrength: 0.0,
		attractorPos: [ 0.0, 0.0, 0.0 ],
		attractorStrength: 0.0,
		enableFloorCollision: true,
		floorY: 0.0,
		bounceRestitution: 0.16,
		floorFriction: 0.45,
		baseSize: 0.012,
		velocityStretch: 0.048,
		maxStretch: 1.10,
		colorStart: 0xe2f0ff,
		colorMid: 0x9ec4e8,
		colorEnd: 0x6c90b8,
		emissiveIntensity: 1.35,
		opacity: 0.42,
		blending: 'normal'
	},

	VOLUMETRIC_DUST_MOTES: {
		id: 'VOLUMETRIC_DUST_MOTES',
		name: 'VOLUMETRIC_DUST_MOTES',
		label: 'Soft Optical Bokeh Floating Dust Motes',
		count: 8000,
		emitterType: GPU_EMITTER_TYPES.VOLUME_BOX,
		emitterRadius: 5.5,
		emitterHeight: 4.5,
		initialSpeedMin: 0.04,
		initialSpeedMax: 0.18,
		spreadAngle: 1.0,
		lifetimeMin: 4.5,
		lifetimeMax: 9.0,
		gravity: [ 0.02, 0.04, 0.01 ],
		drag: 1.6,
		curlScale: 0.42,
		curlStrength: 0.48,
		curlSpeed: 0.35,
		vortexStrength: 0.08,
		attractorPos: [ 0.0, 2.0, 0.0 ],
		attractorStrength: 0.0,
		enableFloorCollision: false,
		floorY: - 10.0,
		bounceRestitution: 0.0,
		floorFriction: 0.0,
		baseSize: 0.044,
		velocityStretch: 0.0,
		maxStretch: 0.08,
		colorStart: 0xfff4d8,
		colorMid: 0xe6d4b5,
		colorEnd: 0xb09e82,
		emissiveIntensity: 1.15,
		opacity: 0.45,
		blending: 'additive'
	}

} );

const PRESET_NAMES = Object.freeze( Object.keys( GPU_PARTICLE_PRESETS ) );

/**
 * Resolves a preset name case-insensitively against {@link GPU_PARTICLE_PRESETS}.
 *
 * @private
 * @param {string} [presetName='MOLTEN_FORGE_SPARKS'] - Preset name.
 * @return {string} Canonical uppercase preset key.
 */
function _resolveParticlePresetKey( presetName = 'MOLTEN_FORGE_SPARKS' ) {

	if ( typeof presetName !== 'string' || presetName.trim().length === 0 ) {

		throw new Error( `GPUParticleSystem: Preset name must be a non-empty string. Available presets: ${ PRESET_NAMES.join( ', ' ) }.` );

	}

	const key = presetName.trim().toUpperCase();

	if ( ! GPU_PARTICLE_PRESETS[ key ] ) {

		throw new Error( `GPUParticleSystem: Unknown preset "${ presetName }". Available presets: ${ PRESET_NAMES.join( ', ' ) }.` );

	}

	return key;

}

/**
 * Resolves blending option (`'additive'`, `'normal'`, or Three.js blending constant).
 *
 * @private
 * @param {(string|number)} value - Blending selector.
 * @return {number} Three.js blending constant.
 */
function _resolveBlending( value ) {

	if ( typeof value === 'number' ) return value;
	if ( typeof value === 'string' && value.toLowerCase() === 'normal' ) return NormalBlending;
	return AdditiveBlending;

}

/**
 * UE5 Niagara-style High-Density GPU Compute + Velocity-Stretched Particle System.
 *
 * Extends `Group` and owns a single `InstancedMesh` of unit quads (`PlaneGeometry( 1, 1 )`)
 * rendered with a velocity-aligned screen-space streak vertex shader (`positionNode`) and
 * blackbody temperature-over-life fragment shader (`colorNode` + `opacityNode`).
 *
 * Supports true WebGPU Compute execution (`await system.warmUpGPU( renderer, steps, dt )`,
 * `system.stepGPU( renderer, dt )`) AND 100% deterministic CPU physics (`system.evaluate( t )`,
 * `system.stepCPU( dt )`) sharing identical `StorageInstancedBufferAttribute` buffers.
 *
 * @augments Group
 */
export class GPUParticleSystem extends Group {

	/**
	 * Constructs a new GPU compute + deterministic CPU particle system.
	 *
	 * @param {(string|Object)} [presetOrOptions={}] - Preset name from {@link GPU_PARTICLE_PRESETS} or configuration options.
	 * @param {Object} [overrides] - Optional overrides when the first argument is a preset name string.
	 */
	constructor( presetOrOptions = {}, overrides = undefined ) {

		super();

		let opts;

		if ( typeof presetOrOptions === 'string' ) {

			opts = Object.assign( {}, overrides || {}, { preset: presetOrOptions } );

		} else {

			opts = presetOrOptions || {};

		}

		const presetKey = _resolveParticlePresetKey( opts.preset !== undefined ? opts.preset : 'MOLTEN_FORGE_SPARKS' );
		const preset = GPU_PARTICLE_PRESETS[ presetKey ];

		/**
		 * Type guard flag for `GPUParticleSystem`.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isGPUParticleSystem = true;
		this.type = 'GPUParticleSystem';
		this.name = opts.name || `GPUParticleSystem_${ presetKey }`;

		/**
		 * Active preset key.
		 *
		 * @type {string}
		 */
		this.presetName = presetKey;

		const requestedCount = opts.count !== undefined ? opts.count : preset.count;
		const count = Number.isFinite( requestedCount )
			? Math.max( 1, Math.min( MAX_PARTICLE_COUNT, Math.floor( requestedCount ) ) )
			: preset.count;

		/**
		 * Number of simulated particles (up to 65,536).
		 *
		 * @type {number}
		 * @readonly
		 */
		this.count = count;

		/**
		 * Deterministic unsigned 32-bit PRNG seed.
		 *
		 * @type {number}
		 */
		this.seed = ( ( Number.isFinite( opts.seed ) ? opts.seed : 1337 ) >>> 0 );

		this._gpuInitialized = false;
		this._disposed = false;
		this._simTime = 0.0;
		this._baseStep = 0;
		this._baseStepDt = 1 / 60;
		this._isFractionalState = false;
		this._snapPosLife = null;
		this._snapVelSize = null;
		this._snapMeta = null;

		// Live physics & shading configuration uniforms (shared by compute shaders, render material & CPU fallback)
		const grav = _resolveVec3( opts.gravity, preset.gravity );
		const attrPos = _resolveVec3( opts.attractorPos, preset.attractorPos );
		const colStart = _resolveColor( opts.colorStart, preset.colorStart );
		const colMid = _resolveColor( opts.colorMid, preset.colorMid );
		const colEnd = _resolveColor( opts.colorEnd, preset.colorEnd );

		this.uniforms = {
			dt: uniform( 1 / 60 ),
			time: uniform( 0.0 ),
			seed: uniform( this.seed, 'uint' ),
			emitterType: uniform( opts.emitterType !== undefined ? opts.emitterType : preset.emitterType ),
			emitterRadius: uniform( opts.emitterRadius !== undefined ? opts.emitterRadius : preset.emitterRadius ),
			emitterHeight: uniform( opts.emitterHeight !== undefined ? opts.emitterHeight : preset.emitterHeight ),
			initialSpeedMin: uniform( opts.initialSpeedMin !== undefined ? opts.initialSpeedMin : preset.initialSpeedMin ),
			initialSpeedMax: uniform( opts.initialSpeedMax !== undefined ? opts.initialSpeedMax : preset.initialSpeedMax ),
			spreadAngle: uniform( opts.spreadAngle !== undefined ? opts.spreadAngle : preset.spreadAngle ),
			lifetimeMin: uniform( opts.lifetimeMin !== undefined ? opts.lifetimeMin : preset.lifetimeMin ),
			lifetimeMax: uniform( opts.lifetimeMax !== undefined ? opts.lifetimeMax : preset.lifetimeMax ),
			gravity: uniform( grav ),
			drag: uniform( opts.drag !== undefined ? opts.drag : preset.drag ),
			curlScale: uniform( opts.curlScale !== undefined ? opts.curlScale : preset.curlScale ),
			curlStrength: uniform( opts.curlStrength !== undefined ? opts.curlStrength : preset.curlStrength ),
			curlSpeed: uniform( opts.curlSpeed !== undefined ? opts.curlSpeed : preset.curlSpeed ),
			vortexStrength: uniform( opts.vortexStrength !== undefined ? opts.vortexStrength : preset.vortexStrength ),
			attractorPos: uniform( attrPos ),
			attractorStrength: uniform( opts.attractorStrength !== undefined ? opts.attractorStrength : preset.attractorStrength ),
			enableFloorCollision: uniform( ( opts.enableFloorCollision !== undefined ? opts.enableFloorCollision : preset.enableFloorCollision ) ? 1.0 : 0.0 ),
			floorY: uniform( opts.floorY !== undefined ? opts.floorY : preset.floorY ),
			bounceRestitution: uniform( opts.bounceRestitution !== undefined ? opts.bounceRestitution : preset.bounceRestitution ),
			floorFriction: uniform( opts.floorFriction !== undefined ? opts.floorFriction : preset.floorFriction ),
			baseSize: uniform( opts.baseSize !== undefined ? opts.baseSize : preset.baseSize ),
			velocityStretch: uniform( opts.velocityStretch !== undefined ? opts.velocityStretch : preset.velocityStretch ),
			maxStretch: uniform( opts.maxStretch !== undefined ? opts.maxStretch : preset.maxStretch ),
			colorStart: uniform( colStart ),
			colorMid: uniform( colMid ),
			colorEnd: uniform( colEnd ),
			emissiveIntensity: uniform( opts.emissiveIntensity !== undefined ? opts.emissiveIntensity : preset.emissiveIntensity ),
			opacity: uniform( opts.opacity !== undefined ? opts.opacity : preset.opacity )
		};

		// 16-byte aligned vec4 GPU storage buffers (shared between compute kernels, vertex shader, and CPU fallback)
		// posLifeBuffer: ( px, py, pz, lifeNorm )
		// velSizeBuffer: ( vx, vy, vz, sizeMult )
		// metaBuffer:    ( age, lifetime, randSeed, spawnCycle )
		this.posLifeBuffer = instancedArray( count, 'vec4' );
		this.velSizeBuffer = instancedArray( count, 'vec4' );
		this.metaBuffer = instancedArray( count, 'vec4' );

		// Build WebGPU TSL compute kernels
		this._buildComputeNodes();

		// Build velocity-stretched InstancedMesh quad renderer
		const blending = _resolveBlending( opts.blending !== undefined ? opts.blending : preset.blending );
		this._buildRenderMesh( blending, opts );

		// Initialize deterministic CPU state so frame 0 is immediately valid without requiring GPU warmup
		this._resetCPUState();

	}

	/**
	 * Constructs the WebGPU TSL `computeInit` and `computeUpdate` Niagara physics kernels.
	 *
	 * @private
	 */
	_buildComputeNodes() {

		const u = this.uniforms;
		const posLifeBuffer = this.posLifeBuffer;
		const velSizeBuffer = this.velSizeBuffer;
		const metaBuffer = this.metaBuffer;
		const count = this.count;

		// Helper TSL inline generator for spawning a particle given deterministic uint hash base
		const computeSpawnState = ( hBase ) => {

			const r0 = hash( hBase );
			const r1 = hash( hBase.add( uint( 1 ) ) );
			const r2 = hash( hBase.add( uint( 2 ) ) );
			const r3 = hash( hBase.add( uint( 3 ) ) );
			const r4 = hash( hBase.add( uint( 4 ) ) );
			const r5 = hash( hBase.add( uint( 5 ) ) );
			const r6 = hash( hBase.add( uint( 6 ) ) );

			const angle = r0.mul( TWO_PI ).toConst();
			const ca = cos( angle );
			const sa = sin( angle );
			const radDisc = sqrt( r1 ).mul( u.emitterRadius ).toConst();
			const speed = mix( u.initialSpeedMin, u.initialSpeedMax, r3 ).toConst();
			const lifetime = max( mix( u.lifetimeMin, u.lifetimeMax, r4 ), float( 0.05 ) ).toConst();
			const sizeMult = float( 0.55 ).add( r5.mul( 0.95 ) ).toConst();

			const px = float( 0.0 ).toVar();
			const py = float( 0.0 ).toVar();
			const pz = float( 0.0 ).toVar();
			const vx = float( 0.0 ).toVar();
			const vy = float( 0.0 ).toVar();
			const vz = float( 0.0 ).toVar();

			// Default / CONE (0) & DISC (2): disc/fountain launch
			const coneTheta = r2.mul( u.spreadAngle );
			const sinTheta = sin( coneTheta );
			const cosTheta = cos( coneTheta );
			const azim = r6.mul( TWO_PI );

			px.assign( ca.mul( radDisc ) );
			py.assign( r2.mul( u.emitterHeight ) );
			pz.assign( sa.mul( radDisc ) );
			vx.assign( cos( azim ).mul( sinTheta ).mul( speed ) );
			vy.assign( cosTheta.mul( speed ) );
			vz.assign( sin( azim ).mul( sinTheta ).mul( speed ) );

			// VORTEX_RING (1): orbital shell around attractor
			If( u.emitterType.greaterThan( 0.5 ).and( u.emitterType.lessThan( 1.5 ) ), () => {

				const ringR = mix( float( 0.35 ), float( 1.0 ), sqrt( r1 ) ).mul( u.emitterRadius );
				px.assign( ca.mul( ringR ) );
				py.assign( u.attractorPos.y.add( r2.sub( 0.5 ).mul( u.emitterHeight ) ) );
				pz.assign( sa.mul( ringR ) );
				vx.assign( sa.negate().mul( speed ) );
				vy.assign( r6.sub( 0.5 ).mul( speed ).mul( 0.45 ) );
				vz.assign( ca.mul( speed ) );

			} );

			// RAIN_BOX (3): overhead storm sheet falling along slanted gravity
			If( u.emitterType.greaterThan( 2.5 ).and( u.emitterType.lessThan( 3.5 ) ), () => {

				px.assign( r0.sub( 0.5 ).mul( 2.0 ).mul( u.emitterRadius ) );
				py.assign( mix( float( 0.55 ), float( 1.0 ), r1 ).mul( u.emitterHeight ) );
				pz.assign( r2.sub( 0.5 ).mul( 2.0 ).mul( u.emitterRadius ) );

				const gravLen = max( length( u.gravity ), float( 1e-4 ) );
				const gDir = u.gravity.div( gravLen );
				vx.assign( gDir.x.mul( speed ).add( r5.sub( 0.5 ).mul( u.spreadAngle ).mul( speed ) ) );
				vy.assign( gDir.y.mul( speed ) );
				vz.assign( gDir.z.mul( speed ).add( r6.sub( 0.5 ).mul( u.spreadAngle ).mul( speed ) ) );

			} );

			// VOLUME_BOX (4): ambient soft-bokeh dust volume
			If( u.emitterType.greaterThan( 3.5 ), () => {

				px.assign( r0.sub( 0.5 ).mul( 2.0 ).mul( u.emitterRadius ) );
				py.assign( r1.mul( u.emitterHeight ) );
				pz.assign( r2.sub( 0.5 ).mul( 2.0 ).mul( u.emitterRadius ) );

				const dirX = r3.sub( 0.5 ).mul( 2.0 );
				const dirY = r5.sub( 0.5 ).mul( 2.0 );
				const dirZ = r6.sub( 0.5 ).mul( 2.0 );
				const dirVec = vec3( dirX, dirY, dirZ );
				const dirLen = max( length( dirVec ), float( 1e-4 ) );
				const velInit = dirVec.div( dirLen ).mul( speed );
				vx.assign( velInit.x );
				vy.assign( velInit.y );
				vz.assign( velInit.z );

			} );

			return {
				pos: vec3( px, py, pz ),
				vel: vec3( vx, vy, vz ),
				lifetime,
				sizeMult,
				randSeed: r5
			};

		};

		// 1. Compute Init Kernel — deterministically populates & staggers initial particle lifecycles
		this.computeInit = Fn( () => {

			const hBase = instanceIndex.mul( uint( 1664525 ) )
				.add( u.seed.mul( uint( 1013904223 ) ) )
				.toConst();

			const spawn = computeSpawnState( hBase );
			const stagger = hash( hBase.add( uint( 7 ) ) ).toConst();
			const initAge = stagger.mul( spawn.lifetime ).toConst();

			posLifeBuffer.element( instanceIndex ).assign( vec4( spawn.pos, stagger ) );
			velSizeBuffer.element( instanceIndex ).assign( vec4( spawn.vel, spawn.sizeMult ) );
			metaBuffer.element( instanceIndex ).assign( vec4( initAge, spawn.lifetime, spawn.randSeed, float( 1.0 ) ) );

		} )().compute( count ).setName( 'GPUParticleSystem_Init' );

		// 2. Compute Update Kernel — full Niagara physics stack + floor bounce + respawn
		this.computeUpdate = Fn( () => {

			const dt = clamp( u.dt, float( 0.0 ), float( 0.05 ) ).toConst();

			const pData = posLifeBuffer.element( instanceIndex ).toConst();
			const vData = velSizeBuffer.element( instanceIndex ).toConst();
			const mData = metaBuffer.element( instanceIndex ).toConst();

			const pos = vec3( pData.xyz ).toVar();
			const vel = vec3( vData.xyz ).toVar();
			const sizeMult = float( vData.w ).toVar();
			const age = float( mData.x ).add( dt ).toVar();
			const lifetime = max( float( mData.y ), float( 0.05 ) ).toVar();
			const randSeed = float( mData.z ).toVar();
			const cycle = float( mData.w ).toVar();

			// Respawn deterministically when particle exceeds lifetime
			If( age.greaterThanEqual( lifetime ), () => {

				const nextCycle = cycle.add( 1.0 ).toConst();
				const hRespawn = instanceIndex.mul( uint( 1664525 ) )
					.add( u.seed.mul( uint( 1013904223 ) ) )
					.add( nextCycle.toUint().mul( uint( 374761393 ) ) )
					.toConst();

				const fresh = computeSpawnState( hRespawn );
				pos.assign( fresh.pos );
				vel.assign( fresh.vel );
				sizeMult.assign( fresh.sizeMult );
				age.assign( age.sub( lifetime ).min( fresh.lifetime.mul( 0.25 ) ) );
				lifetime.assign( fresh.lifetime );
				randSeed.assign( fresh.randSeed );
				cycle.assign( nextCycle );

			} ).Else( () => {

				// 1. Continuous 2-octave divergence-free 3D analytic curl-noise turbulence
				const curlForce = _analyticCurlNoise3D( pos, u.time.mul( u.curlSpeed ), u.curlScale ).mul( u.curlStrength );

				// 2. Radial vortex swirl + central attractor force around attractorPos
				const rel = pos.sub( u.attractorPos ).toConst();
				const rXZ = max( length( vec3( rel.x, float( 0.0 ), rel.z ) ), float( 0.08 ) ).toConst();
				const tangent = vec3( rel.z.negate().div( rXZ ), float( 0.0 ), rel.x.div( rXZ ) );
				const vortexAccel = tangent.mul( u.vortexStrength.div( float( 0.45 ).add( rXZ ) ) );

				const r3 = max( length( rel ), float( 0.12 ) ).toConst();
				const attractAccel = rel.div( r3 ).negate().mul( u.attractorStrength.div( float( 0.35 ).add( r3.mul( r3 ) ) ) );

				// 3. Gravity + forces + stable exponential aerodynamic drag
				const totalAccel = u.gravity.add( curlForce ).add( vortexAccel ).add( attractAccel );
				vel.addAssign( totalAccel.mul( dt ) );

				const dragFactor = exp( max( u.drag, float( 0.0 ) ).mul( dt ).negate() );
				vel.mulAssign( dragFactor );

				// Semi-implicit Euler position integration
				pos.addAssign( vel.mul( dt ) );

				// 4. Physical floor-plane bounce collision with restitution, friction, and impact scatter
				If( u.enableFloorCollision.greaterThan( 0.5 ).and( pos.y.lessThan( u.floorY ) ), () => {

					pos.y.assign( u.floorY );

					If( vel.y.lessThan( 0.0 ), () => {

						const impactSpeed = vel.y.negate().toConst();
						const bounceSeed = instanceIndex.mul( uint( 747796405 ) )
							.add( cycle.mul( 100.0 ).toUint().mul( uint( 2891336453 ) ) )
							.add( u.seed )
							.toConst();
						const scatterX = hash( bounceSeed ).sub( 0.5 ).mul( 2.0 );
						const scatterZ = hash( bounceSeed.add( uint( 17 ) ) ).sub( 0.5 ).mul( 2.0 );
						const scatterAmp = impactSpeed.mul( 0.24 ).mul( max( u.bounceRestitution, float( 0.0 ) ) );

						const keepTangential = clamp( float( 1.0 ).sub( u.floorFriction ), float( 0.0 ), float( 1.0 ) );
						vel.y.assign( impactSpeed.mul( max( u.bounceRestitution, float( 0.0 ) ) ) );
						vel.x.assign( vel.x.mul( keepTangential ).add( scatterX.mul( scatterAmp ) ) );
						vel.z.assign( vel.z.mul( keepTangential ).add( scatterZ.mul( scatterAmp ) ) );
						cycle.addAssign( 0.01 );

					} );

				} );

			} );

			const lifeNorm = clamp( age.div( lifetime ), float( 0.0 ), float( 1.0 ) );

			posLifeBuffer.element( instanceIndex ).assign( vec4( pos, lifeNorm ) );
			velSizeBuffer.element( instanceIndex ).assign( vec4( vel, sizeMult ) );
			metaBuffer.element( instanceIndex ).assign( vec4( age, lifetime, randSeed, cycle ) );

		} )().compute( count ).setName( 'GPUParticleSystem_Update' );

	}

	/**
	 * Constructs the unit-quad `InstancedMesh` and velocity-aligned screen-space streak
	 * WebGPU `MeshBasicNodeMaterial`.
	 *
	 * @private
	 * @param {number} blending - Three.js blending constant.
	 * @param {Object} opts - Material options.
	 */
	_buildRenderMesh( blending, opts ) {

		const u = this.uniforms;
		const posLifeAttr = this.posLifeBuffer.toAttribute();
		const velSizeAttr = this.velSizeBuffer.toAttribute();

		const material = new MeshBasicNodeMaterial( {
			transparent: true,
			depthWrite: false,
			depthTest: opts.depthTest !== undefined ? Boolean( opts.depthTest ) : true,
			side: DoubleSide,
			blending,
			toneMapped: opts.toneMapped !== undefined ? Boolean( opts.toneMapped ) : false
		} );
		material.name = `Rusty3JS_GPU_PARTICLES_${ this.presetName }`;

		// Custom Vertex Shader (positionNode): screen-space velocity-aligned ribbon stretching
		material.positionNode = Fn( () => {

			const pLocal = posLifeAttr.xyz.toConst();
			const lifeNorm = clamp( posLifeAttr.w, float( 0.0 ), float( 1.0 ) ).toConst();
			const vLocal = velSizeAttr.xyz.toConst();
			const sizeMult = max( velSizeAttr.w, float( 0.1 ) ).toConst();

			// Smooth size envelope over particle life (prevents sudden pop-in / pop-out)
			const fadeIn = smoothstep( float( 0.0 ), float( 0.07 ), lifeNorm );
			const fadeOut = float( 1.0 ).sub( smoothstep( float( 0.72 ), float( 1.0 ), lifeNorm ) );
			const alive = step( float( 0.0001 ), lifeNorm ).mul( step( lifeNorm, float( 0.9999 ) ) );
			const lifeScale = fadeIn.mul( fadeOut ).mul( alive ).toConst();

			const speed = length( vLocal ).toConst();
			const width = max( u.baseSize, float( 0.001 ) ).mul( sizeMult ).mul( lifeScale ).toConst();
			const rawLen = u.baseSize.mul( sizeMult ).add( speed.mul( max( u.velocityStretch, float( 0.0 ) ) ) );
			const stretchLen = min( rawLen, max( u.maxStretch, u.baseSize.mul( sizeMult ) ) ).mul( lifeScale ).toConst();

			// Camera position & basis in object local space (safe under arbitrary Group transforms)
			const camLocal = modelWorldMatrixInverse.mul( vec4( cameraPosition, float( 1.0 ) ) ).xyz.toConst();
			const toCam = camLocal.sub( pLocal );
			const toCamDir = toCam.div( max( length( toCam ), float( 1e-5 ) ) ).toConst();

			const camRightWorld = cameraWorldMatrix.mul( vec4( 1.0, 0.0, 0.0, 0.0 ) ).xyz;
			const camUpWorld = cameraWorldMatrix.mul( vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz;
			const camRightRaw = modelWorldMatrixInverse.mul( vec4( camRightWorld, float( 0.0 ) ) ).xyz.toConst();
			const camUpRaw = modelWorldMatrixInverse.mul( vec4( camUpWorld, float( 0.0 ) ) ).xyz.toConst();
			const camRightLocal = camRightRaw.div( max( length( camRightRaw ), float( 1e-5 ) ) ).toConst();
			const camUpLocal = camUpRaw.div( max( length( camUpRaw ), float( 1e-5 ) ) ).toConst();

			// Project 3D velocity onto screen plane perpendicular to toCamDir
			const vProj = vLocal.sub( toCamDir.mul( dot( vLocal, toCamDir ) ) ).toConst();
			const vProjLen = length( vProj ).toConst();

			// Blend smoothly to camera-up fallback when velocity is near zero or aligned with view ray
			const useVelAxis = smoothstep( float( 0.02 ), float( 0.16 ), vProjLen ).toConst();
			const velAxis = vProj.div( max( vProjLen, float( 1e-5 ) ) );
			const axisYRaw = mix( camUpLocal, velAxis, useVelAxis );
			const axisY = axisYRaw.div( max( length( axisYRaw ), float( 1e-5 ) ) ).toConst();

			const axisXRaw = cross( axisY, toCamDir );
			const axisXLen = length( axisXRaw );
			const axisX = select(
				axisXLen.greaterThan( 1e-4 ),
				axisXRaw.div( max( axisXLen, float( 1e-5 ) ) ),
				camRightLocal
			).toConst();

			// Foreshorten streak naturally when velocity points directly toward/away from camera
			const foreshorten = clamp( vProjLen.div( max( speed, float( 1e-5 ) ) ), float( 0.0 ), float( 1.0 ) );
			const stretchBlend = clamp( foreshorten.mul( useVelAxis ), float( 0.0 ), float( 1.0 ) );
			const effLen = mix( width, stretchLen, stretchBlend ).toConst();

			return pLocal
				.add( axisX.mul( positionGeometry.x.mul( width ) ) )
				.add( axisY.mul( positionGeometry.y.mul( effLen ) ) );

		} )();

		// Fragment Shading: hot incandescent head tapering into silky motion-blur tail (or soft bokeh disc)
		const texUV = uv();
		const dx = texUV.x.sub( 0.5 ).mul( 2.0 );
		const dy = texUV.y.sub( 0.5 ).mul( 2.0 );
		const vCoord = texUV.y;

		const fragLife = clamp( posLifeAttr.w, float( 0.0 ), float( 1.0 ) ).toConst();
		const fragSpeed = length( velSizeAttr.xyz ).toConst();

		// Velocity streak profile (hot rounded leading head near v=0.78 -> silky motion-blur tail toward v=0)
		const radialX = clamp( float( 1.0 ).sub( dx.mul( dx ) ), float( 0.0 ), float( 1.0 ) );
		const coreX = radialX.mul( radialX ).toConst();
		const headCap = float( 1.0 ).sub( smoothstep( float( 0.72 ), float( 1.0 ), vCoord ) );
		const tailTaper = smoothstep( float( 0.0 ), float( 0.80 ), vCoord );
		const streakShape = coreX.mul( headCap ).mul( mix( tailTaper.mul( tailTaper ), float( 1.0 ), float( 0.10 ) ) );
		const headHotspot = smoothstep( float( 0.56 ), float( 0.86 ), vCoord ).mul( headCap ).mul( coreX );

		// Soft optical Gaussian bokeh disc profile for slow / non-stretched particles
		const r2 = dx.mul( dx ).add( dy.mul( dy ) ).toConst();
		const bokehEdge = float( 1.0 ).sub( smoothstep( float( 0.22 ), float( 1.0 ), r2 ) );
		const bokehShape = exp( r2.mul( - 3.2 ) ).mul( bokehEdge );

		const streakFactor = clamp( max( u.velocityStretch, float( 0.0 ) ).mul( fragSpeed ).mul( 2.4 ), float( 0.0 ), float( 1.0 ) ).toConst();
		const shapeAlpha = mix( bokehShape, streakShape, streakFactor ).toConst();

		// Physical blackbody / temperature color-over-life curve (zero pow())
		const col0 = mix( u.colorStart, u.colorMid, smoothstep( float( 0.0 ), float( 0.45 ), fragLife ) );
		const lifeCol = mix( col0, u.colorEnd, smoothstep( float( 0.42 ), float( 0.96 ), fragLife ) );
		const finalCol = mix( lifeCol, u.colorStart, headHotspot.mul( streakFactor ).mul( 0.55 ) )
			.mul( max( u.emissiveIntensity, float( 0.0 ) ) );

		const lifeAlpha = smoothstep( float( 0.0 ), float( 0.06 ), fragLife )
			.mul( float( 1.0 ).sub( smoothstep( float( 0.68 ), float( 1.0 ), fragLife ) ) );
		const finalAlpha = clamp( shapeAlpha.mul( lifeAlpha ).mul( clamp( u.opacity, float( 0.0 ), float( 1.0 ) ) ), float( 0.0 ), float( 1.0 ) );

		material.colorNode = max( finalCol, vec3( 0.0 ) );
		material.opacityNode = finalAlpha;

		this.material = material;

		// Lean unit quad geometry (position + uv only; keeps vertex buffer slot usage minimal)
		this._geometry = new PlaneGeometry( 1, 1, 1, 1 );
		this._geometry.deleteAttribute( 'normal' );

		/**
		 * Instanced quad mesh rendering all GPU/CPU simulated particles.
		 *
		 * @type {InstancedMesh}
		 */
		this.mesh = new InstancedMesh( this._geometry, this.material, this.count );
		this.mesh.name = 'GPUParticleInstancedQuads';
		this.mesh.frustumCulled = false;
		this.mesh.renderOrder = opts.renderOrder !== undefined ? opts.renderOrder : 3;
		this.add( this.mesh );

	}

	/**
	 * Spawns a single particle `i` directly into CPU typed arrays using the exact same
	 * deterministic PCG hash and emitter geometry as `computeInit` / `computeUpdate`.
	 *
	 * @private
	 * @param {number} i - Particle index.
	 * @param {number} cycleUint - Spawn cycle integer.
	 * @param {boolean} staggerAge - Whether to stagger initial age across `[0, lifetime]`.
	 */
	_spawnParticleCPU( i, cycleUint, staggerAge ) {

		const u = this.uniforms;
		const posArr = this.posLifeBuffer.value.array;
		const velArr = this.velSizeBuffer.value.array;
		const metaArr = this.metaBuffer.value.array;

		const hBase = (
			Math.imul( i >>> 0, 1664525 ) +
			Math.imul( u.seed.value >>> 0, 1013904223 ) +
			Math.imul( cycleUint >>> 0, 374761393 )
		) >>> 0;

		const r0 = _pcgHash( hBase );
		const r1 = _pcgHash( ( hBase + 1 ) >>> 0 );
		const r2 = _pcgHash( ( hBase + 2 ) >>> 0 );
		const r3 = _pcgHash( ( hBase + 3 ) >>> 0 );
		const r4 = _pcgHash( ( hBase + 4 ) >>> 0 );
		const r5 = _pcgHash( ( hBase + 5 ) >>> 0 );
		const r6 = _pcgHash( ( hBase + 6 ) >>> 0 );

		const angle = r0 * TWO_PI;
		const ca = Math.cos( angle );
		const sa = Math.sin( angle );
		const emitterType = Math.round( u.emitterType.value );
		const emitterRadius = u.emitterRadius.value;
		const emitterHeight = u.emitterHeight.value;
		const speedMin = u.initialSpeedMin.value;
		const speedMax = u.initialSpeedMax.value;
		const spreadAngle = u.spreadAngle.value;
		const speed = speedMin + ( speedMax - speedMin ) * r3;
		const lifetime = Math.max( 0.05, u.lifetimeMin.value + ( u.lifetimeMax.value - u.lifetimeMin.value ) * r4 );
		const sizeMult = 0.55 + r5 * 0.95;

		let px = 0;
		let py = 0;
		let pz = 0;
		let vx = 0;
		let vy = 0;
		let vz = 0;

		if ( emitterType === GPU_EMITTER_TYPES.VORTEX_RING ) {

			const ringR = ( 0.35 + 0.65 * Math.sqrt( r1 ) ) * emitterRadius;
			px = ca * ringR;
			py = u.attractorPos.value.y + ( r2 - 0.5 ) * emitterHeight;
			pz = sa * ringR;
			vx = - sa * speed;
			vy = ( r6 - 0.5 ) * speed * 0.45;
			vz = ca * speed;

		} else if ( emitterType === GPU_EMITTER_TYPES.RAIN_BOX ) {

			px = ( r0 - 0.5 ) * 2.0 * emitterRadius;
			py = ( 0.55 + 0.45 * r1 ) * emitterHeight;
			pz = ( r2 - 0.5 ) * 2.0 * emitterRadius;
			const g = u.gravity.value;
			const gLen = Math.max( 1e-4, Math.hypot( g.x, g.y, g.z ) );
			vx = ( g.x / gLen ) * speed + ( r5 - 0.5 ) * spreadAngle * speed;
			vy = ( g.y / gLen ) * speed;
			vz = ( g.z / gLen ) * speed + ( r6 - 0.5 ) * spreadAngle * speed;

		} else if ( emitterType === GPU_EMITTER_TYPES.VOLUME_BOX ) {

			px = ( r0 - 0.5 ) * 2.0 * emitterRadius;
			py = r1 * emitterHeight;
			pz = ( r2 - 0.5 ) * 2.0 * emitterRadius;
			const dx = ( r3 - 0.5 ) * 2.0;
			const dy = ( r5 - 0.5 ) * 2.0;
			const dz = ( r6 - 0.5 ) * 2.0;
			const dLen = Math.max( 1e-4, Math.hypot( dx, dy, dz ) );
			vx = ( dx / dLen ) * speed;
			vy = ( dy / dLen ) * speed;
			vz = ( dz / dLen ) * speed;

		} else {

			// CONE (0) / DISC (2)
			const radDisc = Math.sqrt( r1 ) * emitterRadius;
			const coneTheta = r2 * spreadAngle;
			const sinTheta = Math.sin( coneTheta );
			const cosTheta = Math.cos( coneTheta );
			const azim = r6 * TWO_PI;

			px = ca * radDisc;
			py = r2 * emitterHeight;
			pz = sa * radDisc;
			vx = Math.cos( azim ) * sinTheta * speed;
			vy = cosTheta * speed;
			vz = Math.sin( azim ) * sinTheta * speed;

		}

		const stagger = staggerAge ? _pcgHash( ( hBase + 7 ) >>> 0 ) : 0.0;
		const age = stagger * lifetime;
		const o = i * 4;

		posArr[ o ] = px;
		posArr[ o + 1 ] = py;
		posArr[ o + 2 ] = pz;
		posArr[ o + 3 ] = stagger;

		velArr[ o ] = vx;
		velArr[ o + 1 ] = vy;
		velArr[ o + 2 ] = vz;
		velArr[ o + 3 ] = sizeMult;

		metaArr[ o ] = age;
		metaArr[ o + 1 ] = lifetime;
		metaArr[ o + 2 ] = r5;
		metaArr[ o + 3 ] = staggerAge ? 1.0 : cycleUint;

	}

	/**
	 * Resets all particles on CPU to deterministic `t = 0` initial state.
	 *
	 * @private
	 */
	_resetCPUState() {

		for ( let i = 0; i < this.count; i ++ ) {

			this._spawnParticleCPU( i, 0, true );

		}

		this._simTime = 0.0;
		this._baseStep = 0;
		this._isFractionalState = false;
		this.uniforms.time.value = 0.0;
		this.posLifeBuffer.value.needsUpdate = true;
		this.velSizeBuffer.value.needsUpdate = true;

	}

	/**
	 * Resets both CPU state and GPU compute initialization flag.
	 *
	 * @return {GPUParticleSystem} This system for chaining.
	 */
	reset() {

		if ( this._disposed ) return this;

		this._gpuInitialized = false;
		this._resetCPUState();
		return this;

	}

	/**
	 * Advances the particle system by one physics step `dt` on the CPU using the exact same
	 * Niagara physics stack as the WebGPU compute shader, and flags the shared storage
	 * attributes for GPU upload. Zero per-frame heap allocations.
	 *
	 * @param {number} [dt=1/60] - Step duration in seconds (clamped to `[0, 0.05]`).
	 * @return {GPUParticleSystem} This system for chaining.
	 */
	stepCPU( dt = 1 / 60 ) {

		if ( this._disposed ) return this;

		const safeDt = Number.isFinite( dt ) ? Math.max( 0.0, Math.min( 0.05, dt ) ) : 1 / 60;
		if ( safeDt <= 0.0 ) return this;

		const u = this.uniforms;
		const posArr = this.posLifeBuffer.value.array;
		const velArr = this.velSizeBuffer.value.array;
		const metaArr = this.metaBuffer.value.array;

		const gx = u.gravity.value.x;
		const gy = u.gravity.value.y;
		const gz = u.gravity.value.z;
		const dragFactor = Math.exp( - Math.max( 0.0, u.drag.value ) * safeDt );
		const curlScale = u.curlScale.value;
		const curlStrength = u.curlStrength.value;
		const curlPhase = this._simTime * u.curlSpeed.value;
		const vortexStrength = u.vortexStrength.value;
		const ax = u.attractorPos.value.x;
		const ay = u.attractorPos.value.y;
		const az = u.attractorPos.value.z;
		const attractorStrength = u.attractorStrength.value;
		const floorEnabled = u.enableFloorCollision.value > 0.5;
		const floorY = u.floorY.value;
		const restitution = Math.max( 0.0, u.bounceRestitution.value );
		const keepTangential = Math.max( 0.0, Math.min( 1.0, 1.0 - u.floorFriction.value ) );
		const seedUint = u.seed.value >>> 0;

		const count = this.count;

		for ( let i = 0; i < count; i ++ ) {

			const o = i * 4;
			const age = metaArr[ o ] + safeDt;
			const lifetime = Math.max( 0.05, metaArr[ o + 1 ] );
			let cycle = metaArr[ o + 3 ];

			if ( age >= lifetime ) {

				const nextCycle = Math.floor( cycle ) + 1;
				this._spawnParticleCPU( i, nextCycle, false );
				const newLifetime = metaArr[ o + 1 ];
				const remAge = Math.min( age - lifetime, newLifetime * 0.25 );
				metaArr[ o ] = remAge;
				posArr[ o + 3 ] = Math.max( 0.0, Math.min( 1.0, remAge / newLifetime ) );
				continue;

			}

			let px = posArr[ o ];
			let py = posArr[ o + 1 ];
			let pz = posArr[ o + 2 ];
			let vx = velArr[ o ];
			let vy = velArr[ o + 1 ];
			let vz = velArr[ o + 2 ];

			// 1. Divergence-free 2-octave analytic 3D curl noise
			evaluateAnalyticCurlNoise3D( px, py, pz, curlPhase, curlScale, _curlOut );
			let accX = gx + _curlOut[ 0 ] * curlStrength;
			let accY = gy + _curlOut[ 1 ] * curlStrength;
			let accZ = gz + _curlOut[ 2 ] * curlStrength;

			// 2. Radial vortex swirl + central attractor force
			if ( vortexStrength !== 0.0 || attractorStrength !== 0.0 ) {

				const rx = px - ax;
				const ry = py - ay;
				const rz = pz - az;

				if ( vortexStrength !== 0.0 ) {

					const rXZ = Math.max( 0.08, Math.hypot( rx, rz ) );
					const vMag = vortexStrength / ( 0.45 + rXZ );
					accX += ( - rz / rXZ ) * vMag;
					accZ += ( rx / rXZ ) * vMag;

				}

				if ( attractorStrength !== 0.0 ) {

					const r3 = Math.max( 0.12, Math.hypot( rx, ry, rz ) );
					const aMag = attractorStrength / ( 0.35 + r3 * r3 );
					accX -= ( rx / r3 ) * aMag;
					accY -= ( ry / r3 ) * aMag;
					accZ -= ( rz / r3 ) * aMag;

				}

			}

			// 3. Velocity integration + exponential aerodynamic drag
			vx = ( vx + accX * safeDt ) * dragFactor;
			vy = ( vy + accY * safeDt ) * dragFactor;
			vz = ( vz + accZ * safeDt ) * dragFactor;

			// Position integration
			px += vx * safeDt;
			py += vy * safeDt;
			pz += vz * safeDt;

			// 4. Physical floor-plane bounce collision with restitution, friction & scatter
			if ( floorEnabled && py < floorY ) {

				py = floorY;

				if ( vy < 0.0 ) {

					const impactSpeed = - vy;
					const bounceSeed = (
						Math.imul( i >>> 0, 747796405 ) +
						Math.imul( ( Math.floor( cycle * 100 ) >>> 0 ), 2891336453 ) +
						seedUint
					) >>> 0;
					const scatterX = ( _pcgHash( bounceSeed ) - 0.5 ) * 2.0;
					const scatterZ = ( _pcgHash( ( bounceSeed + 17 ) >>> 0 ) - 0.5 ) * 2.0;
					const scatterAmp = impactSpeed * 0.24 * restitution;

					vy = impactSpeed * restitution;
					vx = vx * keepTangential + scatterX * scatterAmp;
					vz = vz * keepTangential + scatterZ * scatterAmp;
					cycle += 0.01;

				}

			}

			posArr[ o ] = px;
			posArr[ o + 1 ] = py;
			posArr[ o + 2 ] = pz;
			posArr[ o + 3 ] = Math.max( 0.0, Math.min( 1.0, age / lifetime ) );

			velArr[ o ] = vx;
			velArr[ o + 1 ] = vy;
			velArr[ o + 2 ] = vz;

			metaArr[ o ] = age;
			metaArr[ o + 3 ] = cycle;

		}

		this._simTime += safeDt;
		u.dt.value = safeDt;
		u.time.value = this._simTime;
		this.posLifeBuffer.value.needsUpdate = true;
		this.velSizeBuffer.value.needsUpdate = true;

		return this;

	}

	/**
	 * Pure-time deterministic evaluation for offline cinema frame-accurate seeking and
	 * sub-frame motion-blur accumulation. Seeking forward, backward, or jumping arbitrarily
	 * always yields bit-for-bit identical particle positions and velocities.
	 *
	 * @param {number} timeSeconds - Absolute timeline time in seconds (`>= 0`).
	 * @param {number} [fixedDt=1/60] - Deterministic integration step size in seconds.
	 * @return {GPUParticleSystem} This system for chaining.
	 */
	evaluate( timeSeconds, fixedDt = 1 / 60 ) {

		if ( this._disposed ) return this;

		const t = Number.isFinite( timeSeconds ) ? Math.max( 0.0, timeSeconds ) : 0.0;
		const stepDt = Number.isFinite( fixedDt ) && fixedDt > 0 ? Math.min( 0.05, fixedDt ) : 1 / 60;

		// Restore base integer-step snapshot if previous call applied a fractional sub-frame offset
		if ( this._isFractionalState ) {

			this.posLifeBuffer.value.array.set( this._snapPosLife );
			this.velSizeBuffer.value.array.set( this._snapVelSize );
			this.metaBuffer.value.array.set( this._snapMeta );
			this._simTime = this._baseStep * this._baseStepDt;
			this._isFractionalState = false;

		}

		const targetStep = Math.floor( t / stepDt + 1e-9 );
		const remainder = t - targetStep * stepDt;

		if ( targetStep < this._baseStep || Math.abs( stepDt - this._baseStepDt ) > 1e-9 ) {

			this._resetCPUState();
			this._baseStepDt = stepDt;

		}

		const stepsToRun = targetStep - this._baseStep;

		for ( let s = 0; s < stepsToRun; s ++ ) {

			this.stepCPU( stepDt );

		}

		this._baseStep = targetStep;
		this._simTime = targetStep * stepDt;
		this.uniforms.time.value = this._simTime;

		if ( remainder > 1e-6 ) {

			// Lazily allocate snapshot arrays only when sub-frame fractional seeking is used
			const totalFloats = this.count * 4;

			if ( this._snapPosLife === null ) {

				this._snapPosLife = new Float32Array( totalFloats );
				this._snapVelSize = new Float32Array( totalFloats );
				this._snapMeta = new Float32Array( totalFloats );

			}

			this._snapPosLife.set( this.posLifeBuffer.value.array );
			this._snapVelSize.set( this.velSizeBuffer.value.array );
			this._snapMeta.set( this.metaBuffer.value.array );
			this._isFractionalState = true;

			this.stepCPU( remainder );

		}

		this.posLifeBuffer.value.needsUpdate = true;
		this.velSizeBuffer.value.needsUpdate = true;

		return this;

	}

	/**
	 * Executes one WebGPU compute shader simulation step on the GPU.
	 * Lazily initializes GPU particle buffers on first invocation.
	 * Falls back transparently to {@link GPUParticleSystem#stepCPU} if `renderer` has no
	 * compute capability (e.g. WebGLRenderer or headless Node.js).
	 *
	 * @param {Object} renderer - Active `WebGPURenderer` instance.
	 * @param {number} [dt=1/60] - Frame delta time in seconds (clamped to `[0, 0.05]`).
	 * @return {GPUParticleSystem} This system for chaining.
	 */
	stepGPU( renderer, dt = 1 / 60 ) {

		if ( this._disposed ) return this;

		const safeDt = Number.isFinite( dt ) ? Math.max( 0.0, Math.min( 0.05, dt ) ) : 1 / 60;

		if ( ! renderer || typeof renderer.compute !== 'function' ) {

			return this.stepCPU( safeDt );

		}

		if ( ! this._gpuInitialized ) {

			renderer.compute( this.computeInit );
			this._gpuInitialized = true;

		}

		this.uniforms.dt.value = safeDt;
		this._simTime += safeDt;
		this.uniforms.time.value = this._simTime;
		renderer.compute( this.computeUpdate );

		return this;

	}

	/**
	 * Pre-warms the GPU compute particle simulation for `steps` deterministic ticks so the
	 * first rendered frame displays fully developed turbulence, vortex ribbons, or bouncing sparks.
	 * Falls back transparently to deterministic CPU stepping when `renderer` lacks WebGPU compute.
	 *
	 * @param {Object} renderer - Active `WebGPURenderer` instance.
	 * @param {number} [steps=30] - Number of warmup ticks.
	 * @param {number} [dt=1/60] - Fixed tick duration in seconds.
	 * @return {Promise<GPUParticleSystem>} Resolves to this system when warmup completes.
	 */
	async warmUpGPU( renderer, steps = 30, dt = 1 / 60 ) {

		if ( this._disposed ) return this;

		const totalSteps = Number.isFinite( steps ) ? Math.max( 0, Math.floor( steps ) ) : 30;
		const safeDt = Number.isFinite( dt ) && dt > 0 ? Math.min( 0.05, dt ) : 1 / 60;

		const hasComputeAsync = renderer && typeof renderer.computeAsync === 'function';
		const hasComputeSync = renderer && typeof renderer.compute === 'function';

		if ( ! hasComputeAsync && ! hasComputeSync ) {

			this._resetCPUState();

			for ( let s = 0; s < totalSteps; s ++ ) {

				this.stepCPU( safeDt );

			}

			this._baseStep = totalSteps;
			this._baseStepDt = safeDt;
			return this;

		}

		this._simTime = 0.0;
		this.uniforms.time.value = 0.0;
		this.uniforms.dt.value = safeDt;

		if ( hasComputeAsync ) {

			await renderer.computeAsync( this.computeInit );

		} else {

			renderer.compute( this.computeInit );

		}

		this._gpuInitialized = true;

		for ( let s = 0; s < totalSteps; s ++ ) {

			this._simTime += safeDt;
			this.uniforms.time.value = this._simTime;

			if ( hasComputeAsync ) {

				await renderer.computeAsync( this.computeUpdate );

			} else {

				renderer.compute( this.computeUpdate );

			}

		}

		return this;

	}

	/**
	 * Switches all Niagara physics and shading parameters to a preset from
	 * {@link GPU_PARTICLE_PRESETS} and resets the simulation cleanly.
	 *
	 * @param {string} name - Preset key (case-insensitive).
	 * @param {Object} [overrides={}] - Optional per-parameter overrides.
	 * @return {GPUParticleSystem} This system for chaining.
	 */
	setPreset( name, overrides = {} ) {

		const key = _resolveParticlePresetKey( name );
		const preset = GPU_PARTICLE_PRESETS[ key ];
		const opts = overrides || {};
		const u = this.uniforms;

		this.presetName = key;

		u.emitterType.value = opts.emitterType !== undefined ? opts.emitterType : preset.emitterType;
		u.emitterRadius.value = opts.emitterRadius !== undefined ? opts.emitterRadius : preset.emitterRadius;
		u.emitterHeight.value = opts.emitterHeight !== undefined ? opts.emitterHeight : preset.emitterHeight;
		u.initialSpeedMin.value = opts.initialSpeedMin !== undefined ? opts.initialSpeedMin : preset.initialSpeedMin;
		u.initialSpeedMax.value = opts.initialSpeedMax !== undefined ? opts.initialSpeedMax : preset.initialSpeedMax;
		u.spreadAngle.value = opts.spreadAngle !== undefined ? opts.spreadAngle : preset.spreadAngle;
		u.lifetimeMin.value = opts.lifetimeMin !== undefined ? opts.lifetimeMin : preset.lifetimeMin;
		u.lifetimeMax.value = opts.lifetimeMax !== undefined ? opts.lifetimeMax : preset.lifetimeMax;

		u.gravity.value.copy( _resolveVec3( opts.gravity, preset.gravity ) );
		u.drag.value = opts.drag !== undefined ? opts.drag : preset.drag;
		u.curlScale.value = opts.curlScale !== undefined ? opts.curlScale : preset.curlScale;
		u.curlStrength.value = opts.curlStrength !== undefined ? opts.curlStrength : preset.curlStrength;
		u.curlSpeed.value = opts.curlSpeed !== undefined ? opts.curlSpeed : preset.curlSpeed;
		u.vortexStrength.value = opts.vortexStrength !== undefined ? opts.vortexStrength : preset.vortexStrength;
		u.attractorPos.value.copy( _resolveVec3( opts.attractorPos, preset.attractorPos ) );
		u.attractorStrength.value = opts.attractorStrength !== undefined ? opts.attractorStrength : preset.attractorStrength;

		const floorOn = opts.enableFloorCollision !== undefined ? opts.enableFloorCollision : preset.enableFloorCollision;
		u.enableFloorCollision.value = floorOn ? 1.0 : 0.0;
		u.floorY.value = opts.floorY !== undefined ? opts.floorY : preset.floorY;
		u.bounceRestitution.value = opts.bounceRestitution !== undefined ? opts.bounceRestitution : preset.bounceRestitution;
		u.floorFriction.value = opts.floorFriction !== undefined ? opts.floorFriction : preset.floorFriction;

		u.baseSize.value = opts.baseSize !== undefined ? opts.baseSize : preset.baseSize;
		u.velocityStretch.value = opts.velocityStretch !== undefined ? opts.velocityStretch : preset.velocityStretch;
		u.maxStretch.value = opts.maxStretch !== undefined ? opts.maxStretch : preset.maxStretch;

		u.colorStart.value.copy( _resolveColor( opts.colorStart, preset.colorStart ) );
		u.colorMid.value.copy( _resolveColor( opts.colorMid, preset.colorMid ) );
		u.colorEnd.value.copy( _resolveColor( opts.colorEnd, preset.colorEnd ) );
		u.emissiveIntensity.value = opts.emissiveIntensity !== undefined ? opts.emissiveIntensity : preset.emissiveIntensity;
		u.opacity.value = opts.opacity !== undefined ? opts.opacity : preset.opacity;

		if ( this.material ) {

			this.material.blending = _resolveBlending( opts.blending !== undefined ? opts.blending : preset.blending );
			this.material.name = `Rusty3JS_GPU_PARTICLES_${ key }`;
			this.material.needsUpdate = true;

		}

		this.reset();
		return this;

	}

	/**
	 * Reads the current CPU-side state of particle `index` into `target` (or a fresh object).
	 * Useful for programmatic camera framing, diagnostics, and unit testing.
	 *
	 * @param {number} index - Particle index in `[0, count - 1]`.
	 * @param {Object} [target] - Optional pre-allocated destination object `{ position, velocity, lifeNorm, size, age, lifetime, cycle }`.
	 * @return {Object} Particle state snapshot.
	 */
	getParticleState( index, target = undefined ) {

		const idx = Math.max( 0, Math.min( this.count - 1, Math.floor( index ) ) );
		const o = idx * 4;
		const posArr = this.posLifeBuffer.value.array;
		const velArr = this.velSizeBuffer.value.array;
		const metaArr = this.metaBuffer.value.array;

		const out = target || {
			position: new Vector3(),
			velocity: new Vector3(),
			lifeNorm: 0,
			size: 0,
			age: 0,
			lifetime: 0,
			cycle: 0
		};

		out.position.set( posArr[ o ], posArr[ o + 1 ], posArr[ o + 2 ] );
		out.velocity.set( velArr[ o ], velArr[ o + 1 ], velArr[ o + 2 ] );
		out.lifeNorm = posArr[ o + 3 ];
		out.size = velArr[ o + 3 ];
		out.age = metaArr[ o ];
		out.lifetime = metaArr[ o + 1 ];
		out.cycle = metaArr[ o + 3 ];

		return out;

	}

	/**
	 * Sets the attractor target position used by vortex swirl and radial attraction forces.
	 *
	 * @param {(number|Vector3|Array<number>)} x - X coordinate, `Vector3`, or `[x, y, z]` array.
	 * @param {number} [y] - Y coordinate when `x` is numeric.
	 * @param {number} [z] - Z coordinate when `x` is numeric.
	 * @return {GPUParticleSystem} This system for chaining.
	 */
	setAttractorPosition( x, y, z ) {

		if ( typeof x === 'number' ) {

			_v1.set( x, Number.isFinite( y ) ? y : 0, Number.isFinite( z ) ? z : 0 );

		} else if ( x && x.isVector3 ) {

			_v1.copy( x );

		} else if ( Array.isArray( x ) && x.length >= 3 ) {

			_v1.set( x[ 0 ], x[ 1 ], x[ 2 ] );

		} else {

			return this;

		}

		this.uniforms.attractorPos.value.copy( _v1 );
		return this;

	}

	/**
	 * Safely disposes all GPU geometry, node material, and storage buffer resources (idempotent).
	 */
	dispose() {

		if ( this._disposed ) return;
		this._disposed = true;

		if ( this.mesh ) {

			this.remove( this.mesh );
			this.mesh.dispose();
			this.mesh = null;

		}

		if ( this._geometry ) {

			this._geometry.dispose();
			this._geometry = null;

		}

		if ( this.material ) {

			this.material.dispose();
			this.material = null;

		}

		this._snapPosLife = null;
		this._snapVelSize = null;
		this._snapMeta = null;

	}

}

/**
 * Convenience factory creating a {@link GPUParticleSystem} from a preset key or options object.
 *
 * @param {(string|Object)} [presetOrOptions={}] - Preset name from {@link GPU_PARTICLE_PRESETS} or options object.
 * @param {Object} [overrides] - Optional overrides when the first argument is a preset name string.
 * @return {GPUParticleSystem} Configured GPU/CPU particle system.
 */
export function createGPUParticleSystem( presetOrOptions = {}, overrides = undefined ) {

	return new GPUParticleSystem( presetOrOptions, overrides );

}

export default GPUParticleSystem;
