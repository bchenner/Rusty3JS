/**
 * Deterministic pure-time GPU atmospheric particle FX system for offline cinema rendering.
 *
 * Unlike `dt`-integrated game particle systems, every particle's position, velocity,
 * orientation, scale, and fade is evaluated as an exact analytical function of `timeSeconds`.
 * Seeking forward, backward, or jumping across sub-frame motion-blur samples yields
 * bit-for-bit identical instance matrices with zero per-frame heap allocations.
 *
 * 100% WebGL + WebGPU safe (imports exclusively from `'three'`).
 *
 * @module DeterministicParticles
 */

import {
	AdditiveBlending,
	Box3,
	Color,
	DataTexture,
	DoubleSide,
	Euler,
	InstancedMesh,
	LinearFilter,
	Matrix4,
	MeshBasicMaterial,
	NormalBlending,
	PlaneGeometry,
	Quaternion,
	RGBAFormat,
	Sphere,
	UnsignedByteType,
	Vector3
} from 'three';

let _softParticleMap = null;

/**
 * Lazily constructs a shared 32x32 procedural radial Gaussian soft-glow sprite texture
 * (100% DOM-free, identical on Node, WebGL, and WebGPU) so particles render as optical
 * bokeh discs and tapered streaks rather than hard squares.
 *
 * @private
 * @return {DataTexture} Cached RGBA soft-glow sprite texture.
 */
function _getSoftParticleMap() {

	if ( _softParticleMap !== null ) return _softParticleMap;

	const size = 32;
	const data = new Uint8Array( size * size * 4 );

	for ( let y = 0; y < size; y ++ ) {

		const dy = ( ( y + 0.5 ) / size ) * 2 - 1;

		for ( let x = 0; x < size; x ++ ) {

			const dx = ( ( x + 0.5 ) / size ) * 2 - 1;
			const r = Math.hypot( dx, dy );
			const edge = r >= 1 ? 0 : ( r <= 0.45 ? 1 : 1 - ( r - 0.45 ) / 0.55 );
			const smooth = edge * edge * ( 3 - 2 * edge );
			const core = Math.exp( - 3.6 * r * r );
			const alpha = Math.max( 0, Math.min( 255, Math.round( core * smooth * 255 ) ) );

			const idx = ( y * size + x ) * 4;
			data[ idx ] = 255;
			data[ idx + 1 ] = 255;
			data[ idx + 2 ] = 255;
			data[ idx + 3 ] = alpha;

		}

	}

	const tex = new DataTexture( data, size, size, RGBAFormat, UnsignedByteType );
	tex.minFilter = LinearFilter;
	tex.magFilter = LinearFilter;
	tex.generateMipmaps = false;
	tex.needsUpdate = true;
	_softParticleMap = tex;

	return tex;

}

const TWO_PI = Math.PI * 2;

// Module-scoped scratch objects (zero per-frame heap allocations)
const _up = /*@__PURE__*/ new Vector3( 0, 1, 0 );
const _forward = /*@__PURE__*/ new Vector3( 0, 0, 1 );
const _pos = /*@__PURE__*/ new Vector3();
const _vel = /*@__PURE__*/ new Vector3();
const _dir = /*@__PURE__*/ new Vector3();
const _scale = /*@__PURE__*/ new Vector3();
const _quat = /*@__PURE__*/ new Quaternion();
const _qSpin = /*@__PURE__*/ new Quaternion();
const _camPos = /*@__PURE__*/ new Vector3();
const _camQuat = /*@__PURE__*/ new Quaternion();
const _toCam = /*@__PURE__*/ new Vector3();
const _basisX = /*@__PURE__*/ new Vector3();
const _basisZ = /*@__PURE__*/ new Vector3();
const _euler = /*@__PURE__*/ new Euler();
const _mat4 = /*@__PURE__*/ new Matrix4();
const _rotMat = /*@__PURE__*/ new Matrix4();
const _color = /*@__PURE__*/ new Color();
const _tmpVec = /*@__PURE__*/ new Vector3();

/**
 * Recursively freezes a plain configuration object or array.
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
 * Hashes a numeric or string seed to an unsigned 32-bit integer.
 *
 * @private
 * @param {number|string} seed - Input seed.
 * @return {number} Unsigned 32-bit hash.
 */
function _hashSeed( seed ) {

	if ( typeof seed === 'number' && Number.isFinite( seed ) ) {

		return seed >>> 0;

	}

	const str = String( seed !== undefined ? seed : 0 );
	let h = 2166136261;

	for ( let i = 0; i < str.length; i ++ ) {

		h ^= str.charCodeAt( i );
		h = Math.imul( h, 16777619 );

	}

	return h >>> 0;

}

/**
 * Deterministic Mulberry32 PRNG producing floats in `[0, 1)`.
 *
 * @private
 * @param {number|string} [seed=1337] - Numeric or string seed.
 * @return {Function} PRNG callable returning numbers in `[0, 1)`.
 */
function _createMulberry32( seed = 1337 ) {

	let state = _hashSeed( seed );

	return function next() {

		state = ( state + 0x6D2B79F5 ) | 0;
		let t = Math.imul( state ^ ( state >>> 15 ), 1 | state );
		t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t;
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

}

/**
 * Hermite smoothstep interpolation in `[0, 1]`.
 *
 * @private
 * @param {number} edge0 - Lower threshold.
 * @param {number} edge1 - Upper threshold.
 * @param {number} x - Input value.
 * @return {number} Smoothly interpolated value in `[0, 1]`.
 */
function _smoothstep( edge0, edge1, x ) {

	if ( edge1 <= edge0 ) return x >= edge1 ? 1 : 0;
	const t = Math.max( 0, Math.min( 1, ( x - edge0 ) / ( edge1 - edge0 ) ) );
	return t * t * ( 3 - 2 * t );

}

/**
 * Wraps a scalar coordinate cleanly inside `[min, min + span)` for arbitrary positive or negative inputs.
 *
 * @private
 * @param {number} value - Unwrapped coordinate.
 * @param {number} min - Lower bound.
 * @param {number} span - Positive bound span.
 * @return {number} Wrapped coordinate inside `[min, min + span)`.
 */
function _wrapCoord( value, min, span ) {

	let rel = ( value - min ) % span;
	if ( rel < 0 ) rel += span;
	if ( rel >= span ) rel = 0;
	return min + rel;

}

/**
 * Extracts a 3D triple from an Array or Vector3-like object into `target`.
 *
 * @private
 * @param {Array<number>|Object|undefined} input - Input `[x, y, z]` or `{ x, y, z }`.
 * @param {number} fx - Fallback X.
 * @param {number} fy - Fallback Y.
 * @param {number} fz - Fallback Z.
 * @param {Vector3} target - Destination Vector3.
 * @return {Vector3} Destination Vector3.
 */
function _readVec3( input, fx, fy, fz, target ) {

	if ( Array.isArray( input ) ) {

		target.set(
			Number.isFinite( input[ 0 ] ) ? input[ 0 ] : fx,
			Number.isFinite( input[ 1 ] ) ? input[ 1 ] : fy,
			Number.isFinite( input[ 2 ] ) ? input[ 2 ] : fz
		);
		return target;

	}

	if ( input && typeof input === 'object' ) {

		target.set(
			Number.isFinite( input.x ) ? input.x : fx,
			Number.isFinite( input.y ) ? input.y : fy,
			Number.isFinite( input.z ) ? input.z : fz
		);
		return target;

	}

	target.set( fx, fy, fz );
	return target;

}

/**
 * Frozen catalog of 6 calibrated cinema atmospheric particle FX presets.
 *
 * @type {Object}
 */
const PARTICLE_PRESETS = _deepFreeze( {

	DUST_MOTES: {
		name: 'DUST_MOTES',
		label: 'Sunbeam Dust Motes',
		description: 'Slowly drifting golden sunbeam dust particles with gentle 3D sinusoidal curl turbulence and soft size pulsing.',
		count: 250,
		bounds: { min: [ - 6, 0, - 6 ], max: [ 6, 6, 6 ] },
		velocity: [ 0.04, 0.06, 0.02 ],
		velocityVariance: [ 0.04, 0.04, 0.04 ],
		turbulence: 0.28,
		turbulenceFrequency: 0.55,
		size: 0.036,
		sizeVariance: 0.5,
		aspect: [ 1, 1 ],
		pulseAmount: 0.35,
		pulseSpeed: 1.2,
		spinSpeed: 0.0,
		velocityStretch: false,
		stretchFactor: 1.0,
		billboard: true,
		radialMode: false,
		radialInnerFraction: 0.0,
		edgeFade: 0.14,
		lifespanFade: false,
		lifespan: 8.0,
		color: 0xffe4a8,
		palette: [ 0xfff0c4, 0xffe29a, 0xffd17a, 0xfff8e2 ],
		opacity: 0.72,
		blending: AdditiveBlending,
		depthWrite: false
	},

	RAIN_STREAKS: {
		name: 'RAIN_STREAKS',
		label: 'Noir Rain Streaks',
		description: 'Fast angled noir rain streaks elongated along their exact instantaneous velocity vector.',
		count: 600,
		bounds: { min: [ - 8, 0, - 8 ], max: [ 8, 10, 8 ] },
		velocity: [ - 1.4, - 14.0, - 0.5 ],
		velocityVariance: [ 0.25, 2.5, 0.25 ],
		turbulence: 0.05,
		turbulenceFrequency: 1.5,
		size: 0.015,
		sizeVariance: 0.3,
		aspect: [ 1, 2.0 ],
		pulseAmount: 0.0,
		pulseSpeed: 0.0,
		spinSpeed: 0.0,
		velocityStretch: true,
		stretchFactor: 1.8,
		billboard: false,
		radialMode: false,
		radialInnerFraction: 0.0,
		edgeFade: 0.08,
		lifespanFade: false,
		lifespan: 4.0,
		color: 0xaec8e8,
		palette: [ 0xc5daf2, 0x9abbe0, 0xdceafb, 0x86a8cf ],
		opacity: 0.58,
		blending: AdditiveBlending,
		depthWrite: false
	},

	SNOW_FLURRIES: {
		name: 'SNOW_FLURRIES',
		label: 'Snow Flurries',
		description: 'Soft fluttering snowflakes with horizontal wind drift and continuous 3D tumble rotation.',
		count: 450,
		bounds: { min: [ - 8, 0, - 8 ], max: [ 8, 8, 8 ] },
		velocity: [ 0.45, - 1.05, 0.18 ],
		velocityVariance: [ 0.25, 0.35, 0.25 ],
		turbulence: 0.48,
		turbulenceFrequency: 0.9,
		size: 0.045,
		sizeVariance: 0.55,
		aspect: [ 1, 1 ],
		pulseAmount: 0.1,
		pulseSpeed: 0.8,
		spinSpeed: 2.2,
		velocityStretch: false,
		stretchFactor: 1.0,
		billboard: false,
		radialMode: false,
		radialInnerFraction: 0.0,
		edgeFade: 0.12,
		lifespanFade: false,
		lifespan: 10.0,
		color: 0xf4f8ff,
		palette: [ 0xffffff, 0xeef5ff, 0xdceaff, 0xf8fbff ],
		opacity: 0.85,
		blending: NormalBlending,
		depthWrite: false
	},

	EMBERS_SPARKS: {
		name: 'EMBERS_SPARKS',
		label: 'Rising Embers & Sparks',
		description: 'Rising glowing embers swirling upward with warm orange-gold emissive palette and cyclic lifespan fade-in/out.',
		count: 300,
		bounds: { min: [ - 5, 0, - 5 ], max: [ 5, 7, 5 ] },
		velocity: [ 0.12, 1.65, 0.08 ],
		velocityVariance: [ 0.35, 0.75, 0.35 ],
		turbulence: 0.65,
		turbulenceFrequency: 1.4,
		size: 0.032,
		sizeVariance: 0.6,
		aspect: [ 1, 1.4 ],
		pulseAmount: 0.3,
		pulseSpeed: 4.5,
		spinSpeed: 1.6,
		velocityStretch: true,
		stretchFactor: 0.85,
		billboard: false,
		radialMode: false,
		radialInnerFraction: 0.0,
		edgeFade: 0.12,
		lifespanFade: true,
		lifespan: 3.2,
		color: 0xff7a1a,
		palette: [ 0xff4500, 0xff7b1a, 0xffb326, 0xffe066, 0xff5e0e ],
		opacity: 0.95,
		blending: AdditiveBlending,
		depthWrite: false
	},

	FIREFLIES: {
		name: 'FIREFLIES',
		label: 'Meadow Fireflies',
		description: 'Organic wandering luminous meadow particles with seeded phase-offset pulsing glow.',
		count: 140,
		bounds: { min: [ - 7, 0.2, - 7 ], max: [ 7, 4.2, 7 ] },
		velocity: [ 0.08, 0.04, 0.06 ],
		velocityVariance: [ 0.14, 0.08, 0.14 ],
		turbulence: 0.85,
		turbulenceFrequency: 0.75,
		size: 0.048,
		sizeVariance: 0.4,
		aspect: [ 1, 1 ],
		pulseAmount: 0.8,
		pulseSpeed: 2.1,
		spinSpeed: 0.0,
		velocityStretch: false,
		stretchFactor: 1.0,
		billboard: true,
		radialMode: false,
		radialInnerFraction: 0.0,
		edgeFade: 0.16,
		lifespanFade: false,
		lifespan: 6.0,
		color: 0xc8ff4d,
		palette: [ 0xd4ff5c, 0xb6ff3b, 0xeeff7a, 0x9cf542 ],
		opacity: 0.92,
		blending: AdditiveBlending,
		depthWrite: false
	},

	COMIC_SPEED_LINES: {
		name: 'COMIC_SPEED_LINES',
		label: 'Comic Action Speed Lines',
		description: 'Radial kinetic action streaks darting parallel to camera Z-axis for Spider-Verse and anime action shots.',
		count: 220,
		bounds: { min: [ - 6, - 4, - 12 ], max: [ 6, 4, 2 ] },
		velocity: [ 0, 0, 22.0 ],
		velocityVariance: [ 0.0, 0.0, 6.0 ],
		turbulence: 0.0,
		turbulenceFrequency: 0.0,
		size: 0.02,
		sizeVariance: 0.45,
		aspect: [ 1, 4.0 ],
		pulseAmount: 0.15,
		pulseSpeed: 8.0,
		spinSpeed: 0.0,
		velocityStretch: true,
		stretchFactor: 2.2,
		billboard: false,
		radialMode: true,
		radialInnerFraction: 0.34,
		edgeFade: 0.1,
		lifespanFade: false,
		lifespan: 2.0,
		color: 0xffffff,
		palette: [ 0xffffff, 0xe8f4ff, 0xfff3d6, 0xd0ecff ],
		opacity: 0.85,
		blending: AdditiveBlending,
		depthWrite: false
	}

} );

/**
 * Resolves a preset string or object into a calibrated particle preset descriptor.
 *
 * @private
 * @param {string|Object|undefined} presetInput - Preset key or custom preset object.
 * @return {Object} Resolved preset configuration.
 */
function _resolvePreset( presetInput ) {

	if ( presetInput === undefined ) {

		return PARTICLE_PRESETS.DUST_MOTES;

	}

	if ( typeof presetInput === 'string' ) {

		const trimmed = presetInput.trim();
		const found = PARTICLE_PRESETS[ trimmed ] || PARTICLE_PRESETS[ trimmed.toUpperCase() ];

		if ( ! found ) {

			const available = Object.keys( PARTICLE_PRESETS ).join( ', ' );
			throw new Error( `DeterministicParticles: Unknown preset "${ presetInput }". Expected one of: ${ available }.` );

		}

		return found;

	}

	if ( presetInput && typeof presetInput === 'object' ) {

		return { ...PARTICLE_PRESETS.DUST_MOTES, ...presetInput };

	}

	throw new Error( 'DeterministicParticles: "preset" must be a preset name string or configuration object.' );

}

/**
 * Pure-time analytical GPU instanced atmospheric particle system.
 *
 * Every particle transform is computed analytically from `timeSeconds` with zero state drift
 * and zero per-frame allocations, guaranteeing bit-for-bit reproducible offline renders
 * across arbitrary seeks and sub-frame motion-blur samples.
 */
class DeterministicParticles {

	/**
	 * Creates a deterministic atmospheric particle system.
	 *
	 * @param {Object} [options={}] - Particle system configuration.
	 * @param {string|Object} [options.preset='DUST_MOTES'] - Preset name from {@link PARTICLE_PRESETS} or custom preset object.
	 * @param {number} [options.count] - Number of particle instances.
	 * @param {Object} [options.bounds] - Volume bounds `{ min: [x,y,z], max: [x,y,z] }` or `Box3`.
	 * @param {number|string} [options.seed=1337] - Deterministic Mulberry32 seed.
	 * @param {Array<number>|Vector3} [options.velocity] - Base drift velocity `[x, y, z]`.
	 * @param {number} [options.turbulence] - 3D sinusoidal curl turbulence amplitude.
	 * @param {number} [options.turbulenceFrequency] - Base angular frequency for turbulence.
	 * @param {number} [options.size] - Base particle scale.
	 * @param {number} [options.sizeVariance] - Fractional size variation `[0, 1)`.
	 * @param {boolean} [options.velocityStretch] - Align local Y along analytical velocity `v(t)` and stretch by speed.
	 * @param {number} [options.stretchFactor] - Length multiplier proportional to speed when `velocityStretch` is true.
	 * @param {boolean} [options.billboard] - Billboard toward `camera.quaternion` when `!velocityStretch`.
	 * @param {number} [options.edgeFade] - Normalized edge fade distance near wrap boundaries `[0, 0.5]`.
	 * @param {boolean} [options.lifespanFade] - Enable analytical cyclic lifespan fade-in/out.
	 * @param {number} [options.lifespan] - Lifespan cycle duration in seconds.
	 * @param {number|string|Color} [options.color] - Base particle color (used if `palette` is not provided).
	 * @param {Array<number|string|Color>} [options.palette] - Per-particle color palette.
	 * @param {number} [options.opacity] - Default material opacity.
	 * @param {number} [options.blending] - Three.js blending mode constant.
	 * @param {Object} [options.geometry] - Optional custom `BufferGeometry`.
	 * @param {Object} [options.material] - Optional custom `Material`.
	 */
	constructor( options = {} ) {

		const preset = _resolvePreset( options.preset );

		this.isDeterministicParticles = true;
		this.presetName = preset.name || 'CUSTOM';
		this.seed = options.seed !== undefined ? options.seed : 1337;

		const rawCount = options.count !== undefined ? options.count : preset.count;
		this.count = Math.max( 1, Math.floor( Number.isFinite( rawCount ) ? rawCount : 250 ) );

		// Base drift velocity and wind offset
		this._baseVel = _readVec3(
			options.velocity,
			preset.velocity[ 0 ],
			preset.velocity[ 1 ],
			preset.velocity[ 2 ],
			new Vector3()
		);
		this._wind = new Vector3( 0, 0, 0 );

		this.turbulence = options.turbulence !== undefined ? options.turbulence : preset.turbulence;
		this.turbulenceFrequency = options.turbulenceFrequency !== undefined ? options.turbulenceFrequency : preset.turbulenceFrequency;
		this.size = options.size !== undefined ? options.size : preset.size;
		this.sizeVariance = options.sizeVariance !== undefined ? options.sizeVariance : preset.sizeVariance;
		this.velocityStretch = options.velocityStretch !== undefined ? Boolean( options.velocityStretch ) : Boolean( preset.velocityStretch );
		this.stretchFactor = options.stretchFactor !== undefined ? options.stretchFactor : preset.stretchFactor;
		this.billboard = options.billboard !== undefined ? Boolean( options.billboard ) : Boolean( preset.billboard );
		this.edgeFade = options.edgeFade !== undefined ? options.edgeFade : preset.edgeFade;
		this.lifespanFade = options.lifespanFade !== undefined ? Boolean( options.lifespanFade ) : Boolean( preset.lifespanFade );
		this.lifespan = Math.max( 1e-3, options.lifespan !== undefined ? options.lifespan : preset.lifespan );

		this._aspectX = Array.isArray( preset.aspect ) ? preset.aspect[ 0 ] : 1.0;
		this._aspectY = Array.isArray( preset.aspect ) ? preset.aspect[ 1 ] : 1.0;
		this._pulseAmount = preset.pulseAmount !== undefined ? preset.pulseAmount : 0.0;
		this._pulseSpeed = preset.pulseSpeed !== undefined ? preset.pulseSpeed : 0.0;
		this._spinSpeed = preset.spinSpeed !== undefined ? preset.spinSpeed : 0.0;
		this._radialMode = Boolean( preset.radialMode );
		this._radialInnerFraction = preset.radialInnerFraction !== undefined ? preset.radialInnerFraction : 0.3;

		this.opacity = options.opacity !== undefined ? options.opacity : preset.opacity;
		this.blending = options.blending !== undefined ? options.blending : preset.blending;

		// Volume bounds
		const boundsSource = options.bounds || preset.bounds || { min: [ - 6, 0, - 6 ], max: [ 6, 6, 6 ] };
		this._min = new Vector3();
		this._max = new Vector3();
		this._span = new Vector3();
		this.bounds = { min: [ - 6, 0, - 6 ], max: [ 6, 6, 6 ] };
		this._applyBoundsInternal( boundsSource.min, boundsSource.max );

		// Resolve color palette
		let paletteSource;

		if ( Array.isArray( options.palette ) && options.palette.length > 0 ) {

			paletteSource = options.palette;

		} else if ( options.color !== undefined ) {

			paletteSource = [ options.color ];

		} else if ( Array.isArray( preset.palette ) && preset.palette.length > 0 ) {

			paletteSource = preset.palette;

		} else {

			paletteSource = [ preset.color !== undefined ? preset.color : 0xffffff ];

		}

		const paletteColors = paletteSource.map( ( entry ) => new Color( entry ) );

		// Precompute deterministic per-particle attributes in flat typed Float32Arrays
		const count = this.count;
		const rng = _createMulberry32( this.seed );

		const velVarX = preset.velocityVariance ? preset.velocityVariance[ 0 ] : 0.05;
		const velVarY = preset.velocityVariance ? preset.velocityVariance[ 1 ] : 0.05;
		const velVarZ = preset.velocityVariance ? preset.velocityVariance[ 2 ] : 0.05;
		const baseFreq = Math.max( 0.0, this.turbulenceFrequency );
		const clampedSizeVar = Math.max( 0, Math.min( 0.95, this.sizeVariance ) );

		this._baseU = new Float32Array( count );
		this._baseV = new Float32Array( count );
		this._baseW = new Float32Array( count );
		this._velVarX = new Float32Array( count );
		this._velVarY = new Float32Array( count );
		this._velVarZ = new Float32Array( count );
		this._freqX = new Float32Array( count );
		this._freqY = new Float32Array( count );
		this._freqZ = new Float32Array( count );
		this._phaseX = new Float32Array( count );
		this._phaseY = new Float32Array( count );
		this._phaseZ = new Float32Array( count );
		this._turbAmp = new Float32Array( count );
		this._birthPhase = new Float32Array( count );
		this._lifespanScale = new Float32Array( count );
		this._pulsePhase = new Float32Array( count );
		this._pulseFreq = new Float32Array( count );
		this._sizes = new Float32Array( count );
		this._rotInitX = new Float32Array( count );
		this._rotInitY = new Float32Array( count );
		this._rotInitZ = new Float32Array( count );
		this._spinX = new Float32Array( count );
		this._spinY = new Float32Array( count );
		this._spinZ = new Float32Array( count );
		this._colors = new Float32Array( count * 3 );

		for ( let i = 0; i < count; i ++ ) {

			if ( this._radialMode ) {

				// Store radial angle in _baseU and normalized radius in _baseV
				this._baseU[ i ] = rng() * TWO_PI;
				const inner = Math.max( 0.05, Math.min( 0.9, this._radialInnerFraction ) );
				const outer = 0.96;
				this._baseV[ i ] = inner + Math.sqrt( rng() ) * ( outer - inner );
				this._baseW[ i ] = rng();

			} else {

				this._baseU[ i ] = rng();
				this._baseV[ i ] = rng();
				this._baseW[ i ] = rng();

			}

			this._velVarX[ i ] = ( rng() * 2 - 1 ) * velVarX;
			this._velVarY[ i ] = ( rng() * 2 - 1 ) * velVarY;
			this._velVarZ[ i ] = ( rng() * 2 - 1 ) * velVarZ;

			this._freqX[ i ] = baseFreq * ( 0.65 + rng() * 0.75 );
			this._freqY[ i ] = baseFreq * ( 0.65 + rng() * 0.75 );
			this._freqZ[ i ] = baseFreq * ( 0.65 + rng() * 0.75 );

			this._phaseX[ i ] = rng() * TWO_PI;
			this._phaseY[ i ] = rng() * TWO_PI;
			this._phaseZ[ i ] = rng() * TWO_PI;

			this._turbAmp[ i ] = 0.55 + rng() * 0.9;

			this._birthPhase[ i ] = rng();
			this._lifespanScale[ i ] = 0.75 + rng() * 0.5;

			this._pulsePhase[ i ] = rng() * TWO_PI;
			this._pulseFreq[ i ] = 0.75 + rng() * 0.5;

			this._sizes[ i ] = this.size * ( 1 + ( rng() * 2 - 1 ) * clampedSizeVar );

			this._rotInitX[ i ] = rng() * TWO_PI;
			this._rotInitY[ i ] = rng() * TWO_PI;
			this._rotInitZ[ i ] = rng() * TWO_PI;

			this._spinX[ i ] = ( rng() * 2 - 1 ) * this._spinSpeed;
			this._spinY[ i ] = ( rng() * 2 - 1 ) * this._spinSpeed;
			this._spinZ[ i ] = ( rng() * 2 - 1 ) * this._spinSpeed;

			const colorIndex = Math.floor( rng() * paletteColors.length );
			const c = paletteColors[ colorIndex ];
			const shade = 0.92 + rng() * 0.16;
			this._colors[ i * 3 ] = Math.min( 1, c.r * shade );
			this._colors[ i * 3 + 1 ] = Math.min( 1, c.g * shade );
			this._colors[ i * 3 + 2 ] = Math.min( 1, c.b * shade );

		}

		// Geometry & material (100% WebGL + WebGPU safe)
		this._ownsGeometry = ! options.geometry;
		this._ownsMaterial = ! options.material;

		const geometry = options.geometry || new PlaneGeometry( 1, 1 );
		const material = options.material || new MeshBasicMaterial( {
			color: 0xffffff,
			map: _getSoftParticleMap(),
			transparent: true,
			opacity: this.opacity,
			blending: this.blending,
			depthWrite: preset.depthWrite !== undefined ? Boolean( preset.depthWrite ) : false,
			side: DoubleSide
		} );

		this.mesh = new InstancedMesh( geometry, material, count );
		this.mesh.name = `DeterministicParticles_${ this.presetName }`;
		this.mesh.castShadow = false;
		this.mesh.receiveShadow = false;
		this.mesh.frustumCulled = false;

		for ( let i = 0; i < count; i ++ ) {

			_color.setRGB(
				this._colors[ i * 3 ],
				this._colors[ i * 3 + 1 ],
				this._colors[ i * 3 + 2 ]
			);
			this.mesh.setColorAt( i, _color );

		}

		if ( this.mesh.instanceColor ) {

			this.mesh.instanceColor.needsUpdate = true;

		}

		this._syncMeshBounds();
		this._disposed = false;

		// Initialize instance matrices at t = 0
		this.evaluate( 0 );

	}

	/**
	 * Internal helper to validate and store min/max bounds.
	 *
	 * @private
	 * @param {Array<number>|Vector3} minInput - Minimum corner.
	 * @param {Array<number>|Vector3} maxInput - Maximum corner.
	 */
	_applyBoundsInternal( minInput, maxInput ) {

		_readVec3( minInput, - 6, 0, - 6, this._min );
		_readVec3( maxInput, 6, 6, 6, this._max );

		// Normalize order if min > max on any axis
		if ( this._min.x > this._max.x ) {

			const tmp = this._min.x;
			this._min.x = this._max.x;
			this._max.x = tmp;

		}

		if ( this._min.y > this._max.y ) {

			const tmp = this._min.y;
			this._min.y = this._max.y;
			this._max.y = tmp;

		}

		if ( this._min.z > this._max.z ) {

			const tmp = this._min.z;
			this._min.z = this._max.z;
			this._max.z = tmp;

		}

		this._span.set(
			Math.max( this._max.x - this._min.x, 1e-6 ),
			Math.max( this._max.y - this._min.y, 1e-6 ),
			Math.max( this._max.z - this._min.z, 1e-6 )
		);

		this.bounds.min[ 0 ] = this._min.x;
		this.bounds.min[ 1 ] = this._min.y;
		this.bounds.min[ 2 ] = this._min.z;
		this.bounds.max[ 0 ] = this._max.x;
		this.bounds.max[ 1 ] = this._max.y;
		this.bounds.max[ 2 ] = this._max.z;

	}

	/**
	 * Synchronizes `mesh.boundingBox` and `mesh.boundingSphere` to current volume bounds.
	 *
	 * @private
	 */
	_syncMeshBounds() {

		if ( ! this.mesh ) return;

		if ( ! this.mesh.boundingBox ) {

			this.mesh.boundingBox = new Box3();

		}

		this.mesh.boundingBox.min.copy( this._min );
		this.mesh.boundingBox.max.copy( this._max );

		if ( ! this.mesh.boundingSphere ) {

			this.mesh.boundingSphere = new Sphere();

		}

		this.mesh.boundingBox.getBoundingSphere( this.mesh.boundingSphere );

	}

	/**
	 * Analytically evaluates particle `i` at `timeSeconds` into the supplied scratch vectors.
	 * Performs zero heap allocations.
	 *
	 * @private
	 * @param {number} i - Particle index.
	 * @param {number} t - Evaluation time in seconds.
	 * @param {boolean} hasCamera - Whether valid camera world pose is loaded into `_camPos` / `_camQuat`.
	 * @param {Vector3} outPos - Output wrapped position.
	 * @param {Vector3} outVel - Output exact analytical velocity `v(t)`.
	 * @param {Quaternion} outQuat - Output orientation quaternion.
	 * @param {Vector3} outScale - Output per-axis scale vector.
	 * @return {number} Combined visibility fade in `[0, 1]`.
	 */
	_computeParticle( i, t, hasCamera, outPos, outVel, outQuat, outScale ) {

		const minX = this._min.x;
		const minY = this._min.y;
		const minZ = this._min.z;
		const spanX = this._span.x;
		const spanY = this._span.y;
		const spanZ = this._span.z;

		// Base spawn coordinate inside bounds
		let baseX;
		let baseY;
		let baseZ;

		if ( this._radialMode ) {

			const angle = this._baseU[ i ];
			const radiusFrac = this._baseV[ i ];
			baseX = minX + spanX * ( 0.5 + 0.5 * Math.cos( angle ) * radiusFrac );
			baseY = minY + spanY * ( 0.5 + 0.5 * Math.sin( angle ) * radiusFrac );
			baseZ = minZ + this._baseW[ i ] * spanZ;

		} else {

			baseX = minX + this._baseU[ i ] * spanX;
			baseY = minY + this._baseV[ i ] * spanY;
			baseZ = minZ + this._baseW[ i ] * spanZ;

		}

		// Constant linear drift velocity + global wind
		const vx0 = this._baseVel.x + this._velVarX[ i ] + this._wind.x;
		const vy0 = this._baseVel.y + this._velVarY[ i ] + this._wind.y;
		const vz0 = this._baseVel.z + this._velVarZ[ i ] + this._wind.z;

		// Coupled 3D sinusoidal curl-like turbulence and its exact analytical time derivative
		const amp = this.turbulence * this._turbAmp[ i ];
		let turbX = 0;
		let turbY = 0;
		let turbZ = 0;
		let dTurbX = 0;
		let dTurbY = 0;
		let dTurbZ = 0;

		if ( amp !== 0 ) {

			const fx = this._freqX[ i ];
			const fy = this._freqY[ i ];
			const fz = this._freqZ[ i ];
			const px = this._phaseX[ i ];
			const py = this._phaseY[ i ];
			const pz = this._phaseZ[ i ];

			const ax = t * fx + px;
			const ay = t * fy + py;
			const az = t * fz + pz;

			const bx = ax * 1.29 + py;
			const by = ay * 1.43 + pz;
			const bz = az * 1.37 + px;

			turbX = amp * ( Math.sin( ay ) + 0.5 * Math.cos( bz ) );
			turbY = amp * ( Math.sin( az ) + 0.5 * Math.cos( bx ) );
			turbZ = amp * ( Math.sin( ax ) + 0.5 * Math.cos( by ) );

			dTurbX = amp * ( fy * Math.cos( ay ) - 0.5 * 1.37 * fz * Math.sin( bz ) );
			dTurbY = amp * ( fz * Math.cos( az ) - 0.5 * 1.29 * fx * Math.sin( bx ) );
			dTurbZ = amp * ( fx * Math.cos( ax ) - 0.5 * 1.43 * fy * Math.sin( by ) );

		}

		const rawX = baseX + vx0 * t + turbX;
		const rawY = baseY + vy0 * t + turbY;
		const rawZ = baseZ + vz0 * t + turbZ;

		// Wrap smoothly inside bounds
		const x = _wrapCoord( rawX, minX, spanX );
		const y = _wrapCoord( rawY, minY, spanY );
		const z = _wrapCoord( rawZ, minZ, spanZ );

		outPos.set( x, y, z );

		const vx = vx0 + dTurbX;
		const vy = vy0 + dTurbY;
		const vz = vz0 + dTurbZ;

		outVel.set( vx, vy, vz );

		// Smooth edge fade near wrap seams on moving axes so particles never pop
		let edgeFactor = 1.0;

		if ( this.edgeFade > 0 ) {

			const ef = Math.min( 0.49, this.edgeFade );

			if ( Math.abs( vx0 ) > 1e-5 || amp !== 0 ) {

				const ux = ( x - minX ) / spanX;
				const dx = ux < 0.5 ? ux : 1.0 - ux;
				edgeFactor *= _smoothstep( 0, ef, dx );

			}

			if ( Math.abs( vy0 ) > 1e-5 || amp !== 0 ) {

				const uy = ( y - minY ) / spanY;
				const dy = uy < 0.5 ? uy : 1.0 - uy;
				edgeFactor *= _smoothstep( 0, ef, dy );

			}

			if ( Math.abs( vz0 ) > 1e-5 || amp !== 0 ) {

				const uz = ( z - minZ ) / spanZ;
				const dz = uz < 0.5 ? uz : 1.0 - uz;
				edgeFactor *= _smoothstep( 0, ef, dz );

			}

		}

		// Cyclic analytical lifespan fade-in/out
		let lifeFactor = 1.0;

		if ( this.lifespanFade ) {

			const cycle = this.lifespan * this._lifespanScale[ i ];
			let age = ( ( t / cycle ) + this._birthPhase[ i ] ) % 1;
			if ( age < 0 ) age += 1;
			lifeFactor = _smoothstep( 0, 0.15, age ) * ( 1.0 - _smoothstep( 0.7, 1.0, age ) );

		}

		// Seeded phase-offset pulsing glow/size
		let pulseFactor = 1.0;

		if ( this._pulseAmount > 0 && this._pulseSpeed > 0 ) {

			const wave = 0.5 + 0.5 * Math.sin( t * this._pulseSpeed * this._pulseFreq[ i ] + this._pulsePhase[ i ] );
			pulseFactor = ( 1.0 - this._pulseAmount ) + this._pulseAmount * wave;

		}

		const fade = edgeFactor * lifeFactor * pulseFactor;
		const baseSize = this._sizes[ i ] * fade;

		if ( this.velocityStretch ) {

			const speed = Math.hypot( vx, vy, vz );

			if ( speed > 1e-6 ) {

				_dir.set( vx / speed, vy / speed, vz / speed );

			} else {

				_dir.copy( _up );

			}

			if ( hasCamera ) {

				// Cylindrical billboard around velocity axis: preserves local +Y === normalize(velocity)
				_toCam.subVectors( _camPos, outPos );
				const proj = _toCam.dot( _dir );
				_basisZ.copy( _toCam ).addScaledVector( _dir, - proj );

				if ( _basisZ.lengthSq() > 1e-8 ) {

					_basisZ.normalize();
					_basisX.crossVectors( _dir, _basisZ ).normalize();
					_rotMat.makeBasis( _basisX, _dir, _basisZ );
					outQuat.setFromRotationMatrix( _rotMat );

				} else {

					outQuat.setFromUnitVectors( _up, _dir );

				}

			} else {

				outQuat.setFromUnitVectors( _up, _dir );

			}

			const width = baseSize * this._aspectX;
			const length = baseSize * ( this._aspectY + speed * this.stretchFactor );
			outScale.set( width, length, width );

		} else {

			if ( hasCamera && this.billboard ) {

				outQuat.copy( _camQuat );

				if ( this._spinSpeed !== 0 ) {

					const spinAngle = this._rotInitZ[ i ] + t * this._spinZ[ i ];
					_qSpin.setFromAxisAngle( _forward, spinAngle );
					outQuat.multiply( _qSpin );

				}

			} else {

				_euler.set(
					this._rotInitX[ i ] + t * this._spinX[ i ],
					this._rotInitY[ i ] + t * this._spinY[ i ],
					this._rotInitZ[ i ] + t * this._spinZ[ i ]
				);
				outQuat.setFromEuler( _euler );

			}

			outScale.set(
				baseSize * this._aspectX,
				baseSize * this._aspectY,
				baseSize * this._aspectX
			);

		}

		return fade;

	}

	/**
	 * Evaluates every particle's analytical transform at `timeSeconds` and uploads
	 * to `this.mesh.instanceMatrix` with zero per-frame allocations.
	 *
	 * @param {number} timeSeconds - Absolute evaluation time in seconds (supports any forward, backward, or negative seek).
	 * @param {Object|null} [camera=null] - Optional camera for billboarding / velocity-aligned cylindrical facing.
	 * @return {DeterministicParticles} This instance for chaining.
	 */
	evaluate( timeSeconds, camera = null ) {

		const t = Number.isFinite( timeSeconds ) ? timeSeconds : 0;
		let hasCamera = false;

		if ( camera !== null && camera !== undefined ) {

			if ( typeof camera.updateMatrixWorld === 'function' ) {

				camera.updateMatrixWorld();

			}

			if ( typeof camera.getWorldPosition === 'function' ) {

				camera.getWorldPosition( _camPos );

			} else if ( camera.position ) {

				_camPos.copy( camera.position );

			}

			if ( typeof camera.getWorldQuaternion === 'function' ) {

				camera.getWorldQuaternion( _camQuat );

			} else if ( camera.quaternion ) {

				_camQuat.copy( camera.quaternion );

			}

			hasCamera = true;

		}

		const count = this.count;
		const mesh = this.mesh;

		for ( let i = 0; i < count; i ++ ) {

			this._computeParticle( i, t, hasCamera, _pos, _vel, _quat, _scale );
			_mat4.compose( _pos, _quat, _scale );
			mesh.setMatrixAt( i, _mat4 );

		}

		mesh.instanceMatrix.needsUpdate = true;
		return this;

	}

	/**
	 * Sets the global additive wind velocity vector applied deterministically across all particles.
	 *
	 * @param {number|Array<number>|Vector3} x - Wind X component, or `[x, y, z]` / `Vector3`.
	 * @param {number} [y=0] - Wind Y component.
	 * @param {number} [z=0] - Wind Z component.
	 * @return {DeterministicParticles} This instance for chaining.
	 */
	setWind( x, y = 0, z = 0 ) {

		if ( typeof x === 'number' ) {

			this._wind.set(
				Number.isFinite( x ) ? x : 0,
				Number.isFinite( y ) ? y : 0,
				Number.isFinite( z ) ? z : 0
			);

		} else {

			_readVec3( x, 0, 0, 0, _tmpVec );
			this._wind.copy( _tmpVec );

		}

		return this;

	}

	/**
	 * Updates the particle wrapping volume bounds and refreshes `mesh.boundingBox` / `mesh.boundingSphere`.
	 *
	 * @param {Array<number>|Vector3|Object} min - Lower corner `[x, y, z]`, `Vector3`, or `{ min, max }` / `Box3`.
	 * @param {Array<number>|Vector3} [max] - Upper corner `[x, y, z]` or `Vector3`.
	 * @return {DeterministicParticles} This instance for chaining.
	 */
	setBounds( min, max ) {

		if ( max === undefined && min && typeof min === 'object' && min.min !== undefined && min.max !== undefined ) {

			this._applyBoundsInternal( min.min, min.max );

		} else {

			this._applyBoundsInternal( min, max );

		}

		this._syncMeshBounds();
		return this;

	}

	/**
	 * Computes the exact analytical state of a single particle at `timeSeconds`.
	 * Useful for unit verification, audio-sync queries, and splash/collision triggers.
	 *
	 * @param {number} index - Particle index in `[0, count - 1]`.
	 * @param {number} timeSeconds - Evaluation time in seconds.
	 * @param {Object|null} [target=null] - Optional reusable target object `{ position, velocity, quaternion, scale, color }`.
	 * @return {Object} Analytical particle state `{ position, velocity, quaternion, scale, fade, age, speed, color, timeSeconds }`.
	 */
	getParticleState( index, timeSeconds, target = null ) {

		if ( ! Number.isInteger( index ) || index < 0 || index >= this.count ) {

			throw new RangeError( `DeterministicParticles.getParticleState: index ${ index } out of range [0, ${ this.count - 1 }].` );

		}

		const t = Number.isFinite( timeSeconds ) ? timeSeconds : 0;
		const out = target || {
			position: new Vector3(),
			velocity: new Vector3(),
			quaternion: new Quaternion(),
			scale: new Vector3(),
			color: new Color(),
			fade: 1,
			age: 0,
			speed: 0,
			timeSeconds: 0
		};

		if ( ! out.position ) out.position = new Vector3();
		if ( ! out.velocity ) out.velocity = new Vector3();
		if ( ! out.quaternion ) out.quaternion = new Quaternion();
		if ( ! out.scale ) out.scale = new Vector3();
		if ( ! out.color ) out.color = new Color();

		const fade = this._computeParticle( index, t, false, out.position, out.velocity, out.quaternion, out.scale );

		const cycle = this.lifespan * this._lifespanScale[ index ];
		let age = ( ( t / cycle ) + this._birthPhase[ index ] ) % 1;
		if ( age < 0 ) age += 1;

		out.color.setRGB(
			this._colors[ index * 3 ],
			this._colors[ index * 3 + 1 ],
			this._colors[ index * 3 + 2 ]
		);
		out.fade = fade;
		out.age = age;
		out.speed = out.velocity.length();
		out.timeSeconds = t;

		return out;

	}

	/**
	 * Disposes owned GPU geometry, material, and instanced buffers.
	 * User-supplied custom geometry or material instances are preserved.
	 */
	dispose() {

		if ( this._disposed ) return;

		if ( this._ownsGeometry && this.mesh && this.mesh.geometry ) {

			this.mesh.geometry.dispose();

		}

		if ( this._ownsMaterial && this.mesh && this.mesh.material ) {

			this.mesh.material.dispose();

		}

		if ( this.mesh && typeof this.mesh.dispose === 'function' ) {

			this.mesh.dispose();

		}

		this._disposed = true;

	}

}

export {
	DeterministicParticles,
	PARTICLE_PRESETS
};
