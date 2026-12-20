/**
 * Deterministic 2D Eulerian Navier-Stokes Smoke, Ink & Fire Fluid Grid for Rusty3JS v0.8.0.
 *
 * Implements Jos Stam (SIGGRAPH 1999) Stable Fluids + Fedkiw et al. (SIGGRAPH 2001) Vorticity
 * Confinement with thermal buoyancy, circular solid obstacles, blackbody/tinted RGBA texture
 * synthesis, and pure-time deterministic timeline seeking (`evaluate( timeSeconds )`).
 *
 * Automatically accelerates stepping through Rust/WebAssembly (`RustyWasm.wasmStepFluidSmoke2D`,
 * `vfx.rs::step_fluid_smoke_2d`) when available, with a 100% numerically equivalent pure-JavaScript
 * fallback using preallocated scratch buffers (zero per-step heap allocations).
 *
 * 100% WebGL + WebGPU safe (imports strictly from `'three'` and `'../wasm/RustyWasmCore.js'`).
 *
 * @module FluidSmokeGrid
 */

import {
	Color,
	DataTexture,
	DoubleSide,
	Group,
	LinearFilter,
	Mesh,
	MeshBasicMaterial,
	PlaneGeometry,
	RGBAFormat,
	SRGBColorSpace,
	UnsignedByteType
} from 'three';

import * as RustyWasm from '../wasm/RustyWasmCore.js';

const _tmpColor = /*@__PURE__*/ new Color();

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
 * Converts a hex integer, CSS string, `[ r, g, b ]` array, or `Color` into a `[ r, g, b ]` array in `[0, 1]`.
 *
 * @private
 * @param {any} input - Color input.
 * @param {number} fallbackHex - Default hex color.
 * @return {Array<number>} `[ r, g, b ]` sRGB-space floats in `[0, 1]`.
 */
function _parseColorRGB( input, fallbackHex ) {

	if ( Array.isArray( input ) && input.length >= 3 ) {

		return [
			Math.max( 0, Math.min( 1, Number( input[ 0 ] ) || 0 ) ),
			Math.max( 0, Math.min( 1, Number( input[ 1 ] ) || 0 ) ),
			Math.max( 0, Math.min( 1, Number( input[ 2 ] ) || 0 ) )
		];

	}

	if ( input !== undefined && input !== null ) {

		if ( input.isColor ) {

			_tmpColor.copy( input );

		} else {

			_tmpColor.set( input );

		}

	} else {

		_tmpColor.setHex( fallbackHex );

	}

	return [ _tmpColor.r, _tmpColor.g, _tmpColor.b ];

}

/**
 * Frozen catalog of 4 production-tuned 2D Eulerian smoke, ink, fire, and wind-tunnel presets.
 *
 * @constant
 * @type {Readonly<Object<string, Object>>}
 */
export const FLUID_PRESETS = /*@__PURE__*/ _deepFreeze( {

	RISING_SMOKE: {
		id: 'RISING_SMOKE',
		name: 'RISING_SMOKE',
		label: 'Buoyant Rising Smoke Plume',
		vorticity: 4.8,
		buoyancy: 18.0,
		dissipation: 0.22,
		colorMode: 'tinted',
		smokeColor: 0xd0d8e2,
		hotColor: 0xffa04a,
		defaultEmitters: [
			{ x: 0.50, y: 0.12, radius: 0.075, density: 1.65, temperature: 1.40, vx: 0.0, vy: 14.0 }
		],
		defaultObstacles: []
	},

	INK_IN_WATER: {
		id: 'INK_IN_WATER',
		name: 'INK_IN_WATER',
		label: 'Colliding Ink Plumes in Water',
		vorticity: 6.5,
		buoyancy: 2.0,
		dissipation: 0.06,
		colorMode: 'tinted',
		smokeColor: 0x1e60ff,
		hotColor: 0x38e8ff,
		defaultEmitters: [
			{ x: 0.22, y: 0.50, radius: 0.065, density: 1.90, temperature: 0.35, vx: 22.0, vy: 1.5 },
			{ x: 0.78, y: 0.50, radius: 0.065, density: 1.90, temperature: 0.35, vx: - 22.0, vy: - 1.5 }
		],
		defaultObstacles: []
	},

	CAMPFIRE_TURBULENCE: {
		id: 'CAMPFIRE_TURBULENCE',
		name: 'CAMPFIRE_TURBULENCE',
		label: 'Blackbody Campfire Turbulence & Soot',
		vorticity: 7.5,
		buoyancy: 28.0,
		dissipation: 0.36,
		colorMode: 'blackbody',
		smokeColor: 0x2d2927,
		hotColor: 0xffdf70,
		defaultEmitters: [
			{ x: 0.50, y: 0.10, radius: 0.095, density: 1.85, temperature: 2.20, vx: 0.0, vy: 18.0 }
		],
		defaultObstacles: []
	},

	WIND_TUNNEL_WAKE: {
		id: 'WIND_TUNNEL_WAKE',
		name: 'WIND_TUNNEL_WAKE',
		label: 'Von Karman Cylinder Wind-Tunnel Wake',
		vorticity: 8.0,
		buoyancy: 0.0,
		dissipation: 0.12,
		colorMode: 'tinted',
		smokeColor: 0x94d2ff,
		hotColor: 0xffffff,
		defaultEmitters: [
			{ x: 0.08, y: 0.50, radius: 0.075, density: 1.85, temperature: 0.25, vx: 34.0, vy: 0.0 }
		],
		defaultObstacles: [
			{ cx: 0.34, cy: 0.50, radius: 0.085 }
		]
	}

} );

/**
 * Active Rust/WASM 2D fluid solver bridge (`null` forces pure-JS fallback).
 *
 * @private
 * @type {?Function}
 */
let _fluidWasmBridge = typeof RustyWasm.wasmStepFluidSmoke2D === 'function'
	? RustyWasm.wasmStepFluidSmoke2D
	: null;

/**
 * Registers or clears the Rust/WebAssembly 2D fluid smoke solver bridge.
 * Pass `null` to force the numerically equivalent pure-JavaScript fallback.
 *
 * @param {?Function} fn - WASM bridge `( state ) => boolean`, or `null`.
 */
export function setFluidWasmBridge( fn ) {

	_fluidWasmBridge = typeof fn === 'function' ? fn : null;

}

/**
 * Returns the active Rust/WebAssembly 2D fluid smoke solver bridge, or `null` when using pure JS.
 *
 * @return {?Function} Active WASM bridge function or `null`.
 */
export function getFluidWasmBridge() {

	return _fluidWasmBridge;

}

/**
 * Resolves a preset key case-insensitively against {@link FLUID_PRESETS}.
 *
 * @private
 * @param {string} [presetName='RISING_SMOKE'] - Preset name.
 * @return {string} Canonical uppercase preset key.
 */
function _resolveFluidPresetKey( presetName = 'RISING_SMOKE' ) {

	if ( typeof presetName !== 'string' || presetName.trim().length === 0 ) {

		throw new Error( 'FluidSmokeGrid: Preset name must be a non-empty string.' );

	}

	const key = presetName.trim().toUpperCase();

	if ( ! FLUID_PRESETS[ key ] ) {

		const available = Object.keys( FLUID_PRESETS ).join( ', ' );
		throw new Error( `FluidSmokeGrid: Unknown fluid preset "${ presetName }". Available presets: ${ available }.` );

	}

	return key;

}

/**
 * Clamped bilinear field lookup matching `rust/rusty3js-wasm/src/vfx.rs::sample_bilinear`.
 *
 * @private
 * @param {Float32Array} field - Flat `nx * ny` scalar field.
 * @param {number} nx - Grid width.
 * @param {number} ny - Grid height.
 * @param {number} x - Floating-point column coordinate.
 * @param {number} y - Floating-point row coordinate.
 * @return {number} Bilinearly interpolated value.
 */
function _sampleBilinear( field, nx, ny, x, y ) {

	const maxX = nx - 1.5;
	const maxY = ny - 1.5;
	const cx = x < 0.5 ? 0.5 : ( x > maxX ? maxX : x );
	const cy = y < 0.5 ? 0.5 : ( y > maxY ? maxY : y );
	const x0 = Math.floor( cx );
	const y0 = Math.floor( cy );
	const x1 = x0 + 1 < nx ? x0 + 1 : nx - 1;
	const y1 = y0 + 1 < ny ? y0 + 1 : ny - 1;
	const fx = cx - x0;
	const fy = cy - y0;
	const r0 = y0 * nx;
	const r1 = y1 * nx;
	const v00 = field[ r0 + x0 ];
	const v10 = field[ r0 + x1 ];
	const v01 = field[ r1 + x0 ];
	const v11 = field[ r1 + x1 ];
	const vx0 = v00 + ( v10 - v00 ) * fx;
	const vx1 = v01 + ( v11 - v01 ) * fx;
	return vx0 + ( vx1 - vx0 ) * fy;

}

/**
 * Pure-JS Jos Stam Stable Fluids + Vorticity Confinement 2D solver numerically matching
 * `rust/rusty3js-wasm/src/vfx.rs::step_fluid_smoke_2d`.
 *
 * @private
 * @param {Object} state - Solver state `{ nx, ny, dt, vorticity, buoyancy, dissipation, u, v, dens, temp, solid }`.
 * @param {Object} scratch - Preallocated scratch `Float32Array` buffers.
 */
function _stepFluidSmoke2DJS( state, scratch ) {

	const nx = state.nx;
	const ny = state.ny;
	if ( nx < 4 || ny < 4 ) return;

	const n = nx * ny;
	const u = state.u;
	const v = state.v;
	const dens = state.dens;
	const temp = state.temp;
	const solid = state.solid;
	const hasSolid = Boolean( solid && solid.length >= n );

	const rawDt = Number( state.dt ) || ( 1 / 60 );
	const stepDt = rawDt < 1e-4 ? 1e-4 : ( rawDt > 0.25 ? 0.25 : rawDt );
	const vorticity = Number( state.vorticity ) || 0;
	const buoyancy = Number( state.buoyancy ) || 0;
	const dissipation = Number( state.dissipation ) || 0;

	// 1. Thermal buoyancy (+Y upward in texture/grid coords: row 0 bottom -> row ny-1 top)
	for ( let i = 0; i < n; i ++ ) {

		if ( hasSolid && solid[ i ] > 0 ) {

			u[ i ] = 0.0;
			v[ i ] = 0.0;
			dens[ i ] = 0.0;
			temp[ i ] = 0.0;
			continue;

		}

		v[ i ] += stepDt * buoyancy * ( temp[ i ] - 0.15 * dens[ i ] );

	}

	// 2. Vorticity confinement (preserves crisp swirling smoke curls)
	if ( Math.abs( vorticity ) > 1e-4 ) {

		const curl = scratch.curl;
		curl.fill( 0 );

		for ( let y = 1; y < ny - 1; y ++ ) {

			const row = y * nx;

			for ( let x = 1; x < nx - 1; x ++ ) {

				const dvDx = 0.5 * ( v[ row + x + 1 ] - v[ row + x - 1 ] );
				const duDy = 0.5 * ( u[ ( y + 1 ) * nx + x ] - u[ ( y - 1 ) * nx + x ] );
				curl[ row + x ] = dvDx - duDy;

			}

		}

		for ( let y = 1; y < ny - 1; y ++ ) {

			const row = y * nx;

			for ( let x = 1; x < nx - 1; x ++ ) {

				const idx = row + x;
				if ( hasSolid && solid[ idx ] > 0 ) continue;

				const gx = 0.5 * ( Math.abs( curl[ idx + 1 ] ) - Math.abs( curl[ idx - 1 ] ) );
				const gy = 0.5 * ( Math.abs( curl[ ( y + 1 ) * nx + x ] ) - Math.abs( curl[ ( y - 1 ) * nx + x ] ) );
				const len = Math.sqrt( gx * gx + gy * gy ) + 1e-5;
				const nxV = gx / len;
				const nyV = gy / len;
				const w = curl[ idx ];

				u[ idx ] += stepDt * vorticity * ( nyV * w );
				v[ idx ] -= stepDt * vorticity * ( nxV * w );

			}

		}

	}

	// 3. Semi-Lagrangian velocity advection
	const uNew = scratch.uNew;
	const vNew = scratch.vNew;
	uNew.fill( 0 );
	vNew.fill( 0 );
	const velDamp = Math.exp( - stepDt * 0.15 );

	for ( let y = 1; y < ny - 1; y ++ ) {

		const row = y * nx;

		for ( let x = 1; x < nx - 1; x ++ ) {

			const idx = row + x;
			if ( hasSolid && solid[ idx ] > 0 ) continue;

			const bx = x - stepDt * u[ idx ];
			const by = y - stepDt * v[ idx ];
			uNew[ idx ] = _sampleBilinear( u, nx, ny, bx, by ) * velDamp;
			vNew[ idx ] = _sampleBilinear( v, nx, ny, bx, by ) * velDamp;

		}

	}

	u.set( uNew );
	v.set( vNew );

	// 4. Divergence-free Helmholtz-Hodge pressure projection (16 Jacobi iterations)
	const div = scratch.div;
	const p = scratch.p;
	const pNext = scratch.pNext;
	div.fill( 0 );
	p.fill( 0 );
	pNext.fill( 0 );

	for ( let y = 1; y < ny - 1; y ++ ) {

		const row = y * nx;

		for ( let x = 1; x < nx - 1; x ++ ) {

			const idx = row + x;
			if ( hasSolid && solid[ idx ] > 0 ) continue;

			div[ idx ] = - 0.5 * ( u[ idx + 1 ] - u[ idx - 1 ] + v[ idx + nx ] - v[ idx - nx ] );

		}

	}

	for ( let iter = 0; iter < 16; iter ++ ) {

		for ( let y = 1; y < ny - 1; y ++ ) {

			const row = y * nx;

			for ( let x = 1; x < nx - 1; x ++ ) {

				const idx = row + x;

				if ( hasSolid && solid[ idx ] > 0 ) {

					pNext[ idx ] = 0.0;
					continue;

				}

				pNext[ idx ] = 0.25 * ( div[ idx ] + p[ idx - 1 ] + p[ idx + 1 ] + p[ idx - nx ] + p[ idx + nx ] );

			}

		}

		p.set( pNext );

	}

	for ( let y = 1; y < ny - 1; y ++ ) {

		const row = y * nx;

		for ( let x = 1; x < nx - 1; x ++ ) {

			const idx = row + x;

			if ( hasSolid && solid[ idx ] > 0 ) {

				u[ idx ] = 0.0;
				v[ idx ] = 0.0;
				continue;

			}

			u[ idx ] -= 0.5 * ( p[ idx + 1 ] - p[ idx - 1 ] );
			v[ idx ] -= 0.5 * ( p[ idx + nx ] - p[ idx - nx ] );

		}

	}

	// 5. Semi-Lagrangian density & temperature advection + dissipation
	const dNew = scratch.dNew;
	const tNew = scratch.tNew;
	dNew.fill( 0 );
	tNew.fill( 0 );

	const clampedDiss = dissipation > 0.0 ? dissipation : 0.0;
	const decay = Math.exp( - stepDt * clampedDiss );
	const tempDecay = Math.exp( - stepDt * ( clampedDiss * 1.45 + 0.15 ) );

	for ( let y = 1; y < ny - 1; y ++ ) {

		const row = y * nx;

		for ( let x = 1; x < nx - 1; x ++ ) {

			const idx = row + x;
			if ( hasSolid && solid[ idx ] > 0 ) continue;

			const bx = x - stepDt * u[ idx ];
			const by = y - stepDt * v[ idx ];
			const dv = _sampleBilinear( dens, nx, ny, bx, by ) * decay;
			const tv = _sampleBilinear( temp, nx, ny, bx, by ) * tempDecay;
			dNew[ idx ] = dv < 0.0 ? 0.0 : ( dv > 2.5 ? 2.5 : dv );
			tNew[ idx ] = tv < 0.0 ? 0.0 : ( tv > 2.5 ? 2.5 : tv );

		}

	}

	dens.set( dNew );
	temp.set( tNew );

}

/**
 * Converts a coordinate that may be either normalized `[0, 1]` or grid-cell space `(> 1)`
 * into grid-cell coordinates.
 *
 * @private
 * @param {number} val - Coordinate value.
 * @param {number} dim - Grid dimension (`nx` or `ny`).
 * @return {number} Cell coordinate.
 */
function _toGridCoord( val, dim ) {

	if ( val >= 0 && val <= 1.0 ) return val * ( dim - 1 );
	return Math.max( 0, Math.min( dim - 1, val ) );

}

/**
 * Converts a radius that may be normalized `(<= 1)` or grid-cell space `(> 1)` into cells.
 *
 * @private
 * @param {number} radius - Radius value.
 * @param {number} nx - Grid width.
 * @param {number} ny - Grid height.
 * @return {number} Radius in grid cells (`>= 1`).
 */
function _toGridRadius( radius, nx, ny ) {

	const r = Number.isFinite( radius ) && radius > 0 ? radius : 0.08;
	if ( r <= 1.0 ) return Math.max( 1.0, r * Math.min( nx, ny ) );
	return Math.max( 1.0, r );

}

/**
 * Deterministic 2D Eulerian Smoke, Ink & Fire Fluid Grid mounted onto a transparent 3D plane.
 *
 * @augments Group
 */
export class FluidSmokeGrid extends Group {

	/**
	 * Constructs a new 2D Eulerian fluid smoke simulation grid.
	 *
	 * @param {Object} [options={}] - Grid configuration.
	 * @param {string} [options.preset] - Optional preset key from {@link FLUID_PRESETS}.
	 * @param {number} [options.nx=64] - Horizontal simulation cell count (`>= 4`).
	 * @param {number} [options.ny=64] - Vertical simulation cell count (`>= 4`).
	 * @param {number} [options.width=4.0] - Display plane width in world units.
	 * @param {number} [options.height=4.0] - Display plane height in world units.
	 * @param {number} [options.fixedDt=1/60] - Fixed simulation step size for deterministic `evaluate()`.
	 * @param {number} [options.maxEvaluateSteps=1200] - Safety cap on steps executed per `evaluate()` seek.
	 * @param {number} [options.vorticity] - Vorticity confinement curl strength.
	 * @param {number} [options.buoyancy] - Thermal buoyancy acceleration.
	 * @param {number} [options.dissipation] - Scalar density decay rate.
	 * @param {string} [options.colorMode] - `'blackbody'` or `'tinted'` texture rendering mode.
	 * @param {(number|string|Array<number>|Color)} [options.smokeColor] - Base smoke/ink tint color.
	 * @param {(number|string|Array<number>|Color)} [options.hotColor] - High-temperature accent color.
	 * @param {boolean} [options.autoPopulatePreset=true] - Whether specifying `options.preset` auto-adds its default emitters/obstacles.
	 */
	constructor( options = {} ) {

		super();

		const opts = options || {};

		/**
		 * Type guard flag for `FluidSmokeGrid`.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isFluidSmokeGrid = true;
		this.type = 'FluidSmokeGrid';
		this.name = opts.name || 'FluidSmokeGrid';

		const hasPreset = opts.preset !== undefined && opts.preset !== null;
		const presetKey = _resolveFluidPresetKey( hasPreset ? opts.preset : 'RISING_SMOKE' );
		const preset = FLUID_PRESETS[ presetKey ];

		this.presetName = presetKey;
		this.nx = Math.max( 4, Math.floor( Number.isFinite( opts.nx ) ? opts.nx : 64 ) );
		this.ny = Math.max( 4, Math.floor( Number.isFinite( opts.ny ) ? opts.ny : 64 ) );
		this.width = Number.isFinite( opts.width ) && opts.width > 0 ? opts.width : 4.0;
		this.height = Number.isFinite( opts.height ) && opts.height > 0 ? opts.height : 4.0;

		this.fixedDt = Number.isFinite( opts.fixedDt ) && opts.fixedDt > 0 ? opts.fixedDt : ( 1 / 60 );
		this.maxEvaluateSteps = Number.isFinite( opts.maxEvaluateSteps ) && opts.maxEvaluateSteps > 0
			? Math.floor( opts.maxEvaluateSteps )
			: 1200;

		this.vorticity = Number.isFinite( opts.vorticity ) ? opts.vorticity : preset.vorticity;
		this.buoyancy = Number.isFinite( opts.buoyancy ) ? opts.buoyancy : preset.buoyancy;
		this.dissipation = Number.isFinite( opts.dissipation ) ? opts.dissipation : preset.dissipation;
		this.colorMode = opts.colorMode === 'blackbody' || opts.colorMode === 'tinted'
			? opts.colorMode
			: preset.colorMode;
		this.smokeColor = _parseColorRGB( opts.smokeColor, preset.smokeColor );
		this.hotColor = _parseColorRGB( opts.hotColor, preset.hotColor );

		const cellCount = this.nx * this.ny;
		this.u = new Float32Array( cellCount );
		this.v = new Float32Array( cellCount );
		this.dens = new Float32Array( cellCount );
		this.temp = new Float32Array( cellCount );
		this.solid = new Uint8Array( cellCount );

		this.emitters = [];
		this.obstacles = [];

		this._stepCount = 0;
		this._simTime = 0.0;
		this._configDirty = false;
		this._disposed = false;

		this._scratch = {
			curl: new Float32Array( cellCount ),
			uNew: new Float32Array( cellCount ),
			vNew: new Float32Array( cellCount ),
			div: new Float32Array( cellCount ),
			p: new Float32Array( cellCount ),
			pNext: new Float32Array( cellCount ),
			dNew: new Float32Array( cellCount ),
			tNew: new Float32Array( cellCount )
		};

		this._solverState = {
			nx: this.nx,
			ny: this.ny,
			dt: this.fixedDt,
			vorticity: this.vorticity,
			buoyancy: this.buoyancy,
			dissipation: this.dissipation,
			u: this.u,
			v: this.v,
			dens: this.dens,
			temp: this.temp,
			solid: this.solid
		};

		// Display RGBA DataTexture + transparent double-sided plane mesh
		this.textureData = new Uint8Array( cellCount * 4 );
		this.texture = new DataTexture( this.textureData, this.nx, this.ny, RGBAFormat, UnsignedByteType );
		this.texture.magFilter = LinearFilter;
		this.texture.minFilter = LinearFilter;
		this.texture.colorSpace = SRGBColorSpace;
		this.texture.generateMipmaps = false;
		this.texture.needsUpdate = true;

		this.planeGeometry = new PlaneGeometry( this.width, this.height );
		this.planeMaterial = new MeshBasicMaterial( {
			map: this.texture,
			transparent: true,
			depthWrite: false,
			side: DoubleSide
		} );
		this.mesh = new Mesh( this.planeGeometry, this.planeMaterial );
		this.mesh.name = 'FluidSmokePlane';
		this.add( this.mesh );

		const autoPopulate = opts.autoPopulatePreset !== undefined ? Boolean( opts.autoPopulatePreset ) : true;

		if ( hasPreset && autoPopulate ) {

			for ( let i = 0; i < preset.defaultEmitters.length; i ++ ) {

				this.addEmitter( preset.defaultEmitters[ i ] );

			}

			for ( let i = 0; i < preset.defaultObstacles.length; i ++ ) {

				const ob = preset.defaultObstacles[ i ];
				this.addObstacleCircle( ob.cx, ob.cy, ob.radius );

			}

		}

		if ( Array.isArray( opts.emitters ) ) {

			for ( let i = 0; i < opts.emitters.length; i ++ ) {

				this.addEmitter( opts.emitters[ i ] );

			}

		}

		if ( Array.isArray( opts.obstacles ) ) {

			for ( let i = 0; i < opts.obstacles.length; i ++ ) {

				const ob = opts.obstacles[ i ];
				this.addObstacleCircle( ob.cx, ob.cy, ob.radius );

			}

		}

		this.updateTexture();

	}

	/**
	 * Registers a continuous fluid emitter nozzle injecting density, heat, and velocity every step.
	 * Coordinates `( x, y )` and `radius` may be normalized `[0..1]` or grid-cell coordinates `(> 1)`.
	 *
	 * @param {Object} [config={}] - Emitter specification `{ x, y, radius, density, temperature, vx, vy }`.
	 * @return {Object} Normalized emitter descriptor appended to `this.emitters`.
	 */
	addEmitter( config = {} ) {

		const cfg = config || {};
		const emitter = {
			x: Number.isFinite( cfg.x ) ? cfg.x : 0.5,
			y: Number.isFinite( cfg.y ) ? cfg.y : 0.15,
			radius: Number.isFinite( cfg.radius ) && cfg.radius > 0 ? cfg.radius : 0.08,
			density: Number.isFinite( cfg.density ) ? cfg.density : 1.5,
			temperature: Number.isFinite( cfg.temperature ) ? cfg.temperature : 1.2,
			vx: Number.isFinite( cfg.vx ) ? cfg.vx : 0.0,
			vy: Number.isFinite( cfg.vy ) ? cfg.vy : 12.0
		};

		this.emitters.push( emitter );
		this._configDirty = true;
		return emitter;

	}

	/**
	 * Stamps a circular solid obstacle into `this.solid` blocking flow and generating vortex wakes.
	 * Coordinates `( cx, cy )` and `radius` may be normalized `[0..1]` or grid-cell coordinates `(> 1)`.
	 *
	 * @param {number} cx - Circle center X.
	 * @param {number} cy - Circle center Y.
	 * @param {number} radius - Circle radius.
	 * @return {FluidSmokeGrid} This grid for chaining.
	 */
	addObstacleCircle( cx, cy, radius ) {

		const gcx = _toGridCoord( Number.isFinite( cx ) ? cx : 0.5, this.nx );
		const gcy = _toGridCoord( Number.isFinite( cy ) ? cy : 0.5, this.ny );
		const gr = _toGridRadius( radius, this.nx, this.ny );
		const rSq = gr * gr;

		const x0 = Math.max( 0, Math.floor( gcx - gr ) );
		const x1 = Math.min( this.nx - 1, Math.ceil( gcx + gr ) );
		const y0 = Math.max( 0, Math.floor( gcy - gr ) );
		const y1 = Math.min( this.ny - 1, Math.ceil( gcy + gr ) );

		for ( let y = y0; y <= y1; y ++ ) {

			const dy = y - gcy;
			const dySq = dy * dy;
			const row = y * this.nx;

			for ( let x = x0; x <= x1; x ++ ) {

				const dx = x - gcx;

				if ( dx * dx + dySq <= rSq ) {

					const idx = row + x;
					this.solid[ idx ] = 1;
					this.u[ idx ] = 0.0;
					this.v[ idx ] = 0.0;
					this.dens[ idx ] = 0.0;
					this.temp[ idx ] = 0.0;

				}

			}

		}

		this.obstacles.push( { cx, cy, radius } );
		this._configDirty = true;
		return this;

	}

	/**
	 * Clears dynamic velocity, density, and temperature buffers and resets step counters to `t = 0`
	 * while preserving registered emitters and solid obstacle geometry.
	 *
	 * @return {FluidSmokeGrid} This grid for chaining.
	 */
	reset() {

		this.u.fill( 0 );
		this.v.fill( 0 );
		this.dens.fill( 0 );
		this.temp.fill( 0 );
		this._stepCount = 0;
		this._simTime = 0.0;
		this._configDirty = false;
		return this;

	}

	/**
	 * Injects density, temperature, and velocity from all registered emitters deterministically.
	 *
	 * @private
	 * @param {number} dt - Simulation step size in seconds.
	 */
	_applyEmitters( dt ) {

		const nx = this.nx;
		const ny = this.ny;
		const u = this.u;
		const v = this.v;
		const dens = this.dens;
		const temp = this.temp;
		const solid = this.solid;

		const injectScalar = Math.min( 1.0, dt * 12.0 );
		const injectVel = Math.min( 1.0, dt * 10.0 );
		const simTime = this._stepCount * dt;

		for ( let e = 0; e < this.emitters.length; e ++ ) {

			const em = this.emitters[ e ];
			const gcx = _toGridCoord( em.x, nx );
			const gcy = _toGridCoord( em.y, ny );
			const gr = _toGridRadius( em.radius, nx, ny );
			const rSq = gr * gr;

			// Deterministic harmonic curl nudge breaks artificial symmetry cleanly on vertical plumes
			const swirlX = Math.sin( simTime * 3.1 + e * 2.17 ) * 1.15;
			const swirlY = Math.cos( simTime * 2.3 + e * 1.43 ) * 0.45;

			const x0 = Math.max( 1, Math.floor( gcx - gr ) );
			const x1 = Math.min( nx - 2, Math.ceil( gcx + gr ) );
			const y0 = Math.max( 1, Math.floor( gcy - gr ) );
			const y1 = Math.min( ny - 2, Math.ceil( gcy + gr ) );

			for ( let y = y0; y <= y1; y ++ ) {

				const dy = y - gcy;
				const dySq = dy * dy;
				const row = y * nx;

				for ( let x = x0; x <= x1; x ++ ) {

					const dx = x - gcx;
					const distSq = dx * dx + dySq;
					if ( distSq > rSq ) continue;

					const idx = row + x;
					if ( solid[ idx ] > 0 ) continue;

					const falloff = 1.0 - distSq / rSq;

					const nd = dens[ idx ] + em.density * falloff * injectScalar;
					const nt = temp[ idx ] + em.temperature * falloff * injectScalar;
					dens[ idx ] = nd > 2.5 ? 2.5 : ( nd < 0.0 ? 0.0 : nd );
					temp[ idx ] = nt > 2.5 ? 2.5 : ( nt < 0.0 ? 0.0 : nt );

					u[ idx ] += ( em.vx + swirlX ) * falloff * injectVel;
					v[ idx ] += ( em.vy + swirlY ) * falloff * injectVel;

				}

			}

		}

	}

	/**
	 * Advances the 2D Eulerian Navier-Stokes fluid solver by a single step `dt` seconds.
	 * Dispatches to Rust/WASM (`RustyWasm.wasmStepFluidSmoke2D`) when active, falling back
	 * automatically to the numerically equivalent pure-JS solver.
	 *
	 * @param {number} [dt=this.fixedDt] - Step duration in seconds.
	 * @return {FluidSmokeGrid} This grid for chaining.
	 */
	step( dt = this.fixedDt ) {

		const stepDt = Number.isFinite( dt ) && dt > 0 ? dt : this.fixedDt;

		this._applyEmitters( stepDt );

		const state = this._solverState;
		state.dt = stepDt;
		state.vorticity = this.vorticity;
		state.buoyancy = this.buoyancy;
		state.dissipation = this.dissipation;

		let steppedByWasm = false;

		if ( _fluidWasmBridge !== null ) {

			steppedByWasm = Boolean( _fluidWasmBridge( state ) );

		}

		if ( ! steppedByWasm ) {

			_stepFluidSmoke2DJS( state, this._scratch );

		}

		this._stepCount ++;
		this._simTime += stepDt;
		return this;

	}

	/**
	 * Pure-time deterministic timeline evaluator: seeks cleanly to `timeSeconds` using fixed
	 * `this.fixedDt` ticks from `reset()` so seeking forward or backward to any `t` yields
	 * bit-identical swirling smoke plumes and refreshes the RGBA `DataTexture`.
	 *
	 * @param {number} timeSeconds - Timeline timestamp in seconds (`>= 0`).
	 * @return {FluidSmokeGrid} This grid for chaining.
	 */
	evaluate( timeSeconds ) {

		const t = Number.isFinite( timeSeconds ) && timeSeconds > 0 ? timeSeconds : 0.0;
		const targetSteps = Math.min( this.maxEvaluateSteps, Math.max( 0, Math.round( t / this.fixedDt ) ) );

		if ( targetSteps < this._stepCount || this._configDirty ) {

			this.reset();

		}

		const stepsToRun = targetSteps - this._stepCount;

		for ( let s = 0; s < stepsToRun; s ++ ) {

			this.step( this.fixedDt );

		}

		this.updateTexture();
		return this;

	}

	/**
	 * Rasterizes current smoke density `dens` and thermal heat `temp` fields into the RGBA
	 * `DataTexture` using either physical blackbody fire-to-soot ramping or tinted ink/smoke shading.
	 *
	 * @return {DataTexture} Updated RGBA `DataTexture`.
	 */
	updateTexture() {

		const n = this.nx * this.ny;
		const dens = this.dens;
		const temp = this.temp;
		const solid = this.solid;
		const rgba = this.textureData;
		const isBlackbody = this.colorMode === 'blackbody';

		const sr = this.smokeColor[ 0 ];
		const sg = this.smokeColor[ 1 ];
		const sb = this.smokeColor[ 2 ];
		const hr = this.hotColor[ 0 ];
		const hg = this.hotColor[ 1 ];
		const hb = this.hotColor[ 2 ];

		for ( let i = 0; i < n; i ++ ) {

			const o = i * 4;

			if ( solid[ i ] > 0 ) {

				rgba[ o ] = 0;
				rgba[ o + 1 ] = 0;
				rgba[ o + 2 ] = 0;
				rgba[ o + 3 ] = 0;
				continue;

			}

			const d = dens[ i ];
			const h = temp[ i ];

			let r;
			let g;
			let b;
			let a;

			if ( isBlackbody ) {

				// Physical blackbody emission ramp from dark soot -> ember red -> orange -> white-gold
				const tNorm = h < 0 ? 0 : ( h > 2.2 ? 1.0 : h / 2.2 );
				let fr;
				let fg;
				let fb;

				if ( tNorm < 0.30 ) {

					const k = tNorm / 0.30;
					fr = sr + ( 0.78 - sr ) * k;
					fg = sg + ( 0.14 - sg ) * k;
					fb = sb + ( 0.03 - sb ) * k;

				} else if ( tNorm < 0.65 ) {

					const k = ( tNorm - 0.30 ) / 0.35;
					fr = 0.78 + ( 1.0 - 0.78 ) * k;
					fg = 0.14 + ( 0.56 - 0.14 ) * k;
					fb = 0.03 + ( 0.08 - 0.03 ) * k;

				} else {

					const k = ( tNorm - 0.65 ) / 0.35;
					fr = 1.0;
					fg = 0.56 + ( 0.97 - 0.56 ) * k;
					fb = 0.08 + ( 0.78 - 0.08 ) * k;

				}

				const fireMix = tNorm < 0.12 ? ( tNorm / 0.12 ) : 1.0;
				const smokeShade = 0.78 + 0.28 * Math.min( 1.0, d );
				r = sr * smokeShade * ( 1.0 - fireMix ) + fr * fireMix;
				g = sg * smokeShade * ( 1.0 - fireMix ) + fg * fireMix;
				b = sb * smokeShade * ( 1.0 - fireMix ) + fb * fireMix;
				a = Math.max( d * 0.85, h * 0.75 );

			} else {

				const heatMix = h <= 0 ? 0 : ( h >= 1.8 ? 1.0 : h / 1.8 );
				const dShade = 0.75 + 0.30 * Math.min( 1.0, d );
				r = ( sr + ( hr - sr ) * heatMix ) * dShade;
				g = ( sg + ( hg - sg ) * heatMix ) * dShade;
				b = ( sb + ( hb - sb ) * heatMix ) * dShade;
				a = d * 0.92 + h * 0.16;

			}

			rgba[ o ] = Math.round( ( r < 0 ? 0 : ( r > 1 ? 1 : r ) ) * 255 );
			rgba[ o + 1 ] = Math.round( ( g < 0 ? 0 : ( g > 1 ? 1 : g ) ) * 255 );
			rgba[ o + 2 ] = Math.round( ( b < 0 ? 0 : ( b > 1 ? 1 : b ) ) * 255 );
			rgba[ o + 3 ] = Math.round( ( a < 0 ? 0 : ( a > 1 ? 1 : a ) ) * 255 );

		}

		this.texture.needsUpdate = true;
		return this.texture;

	}

	/**
	 * Disposes owned GPU texture, plane geometry, and material, and detaches child meshes.
	 */
	dispose() {

		if ( this._disposed ) return;
		this._disposed = true;

		if ( this.texture ) {

			this.texture.dispose();
			this.texture = null;

		}

		if ( this.planeGeometry ) {

			this.planeGeometry.dispose();
			this.planeGeometry = null;

		}

		if ( this.planeMaterial ) {

			this.planeMaterial.dispose();
			this.planeMaterial = null;

		}

		this.mesh = null;
		this.clear();

	}

}
