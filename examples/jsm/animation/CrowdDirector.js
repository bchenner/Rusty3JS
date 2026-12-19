/**
 * High-level choreographed crowd flow and pedestrian / audience director
 * wrapping {@link CrowdInstancer} with four 100% pure-time deterministic
 * crowd formations (`AVENUE_LANES`, `PLAZA_MILLING`, `STADIUM_WAVE`, `PROCESSION_ARC`).
 *
 * Every agent transform and articulated limb pose is computed analytically from
 * `time` with zero per-frame heap allocations, guaranteeing bit-for-bit identical
 * results across arbitrary random-access timeline seeks.
 *
 * @module CrowdDirector
 */

import {
	CapsuleGeometry,
	CatmullRomCurve3,
	CylinderGeometry,
	DynamicDrawUsage,
	Group,
	InstancedMesh,
	MathUtils,
	Matrix4,
	MeshStandardMaterial,
	Quaternion,
	SphereGeometry,
	Vector3
} from 'three';

import { CrowdInstancer } from './CrowdInstancer.js';

const TWO_PI = Math.PI * 2;

const DEFAULT_WARDROBE_PALETTE = Object.freeze( [
	0x2b4c7e,
	0xc85a32,
	0x3a6b52,
	0xd49a3a,
	0x6e3b5c,
	0x3e4856,
	0xb84a5a,
	0x4d7c8a
] );

const DEFAULT_SKIN_PALETTE = Object.freeze( [
	0xf4c7a1,
	0xe5b18a,
	0xc98f65,
	0x9d6442,
	0x6f432b,
	0xf0cfb3
] );

const DEFAULT_TROUSER_PALETTE = Object.freeze( [
	0x222831,
	0x2d3748,
	0x3b3a36,
	0x1f2937,
	0x374151
] );

/**
 * Frozen enumeration of built-in choreographed crowd formations.
 *
 * @constant
 * @type {Readonly<{AVENUE_LANES: string, PLAZA_MILLING: string, STADIUM_WAVE: string, PROCESSION_ARC: string}>}
 */
const CROWD_FORMATIONS = Object.freeze( {
	AVENUE_LANES: 'AVENUE_LANES',
	PLAZA_MILLING: 'PLAZA_MILLING',
	STADIUM_WAVE: 'STADIUM_WAVE',
	PROCESSION_ARC: 'PROCESSION_ARC'
} );

// Module-scoped scratch objects for zero-allocation pure-time evaluation
const _vPos = /*@__PURE__*/ new Vector3();
const _vTmpA = /*@__PURE__*/ new Vector3();
const _vTmpB = /*@__PURE__*/ new Vector3();
const _vTan = /*@__PURE__*/ new Vector3();
const _vScale = /*@__PURE__*/ new Vector3();
const _vXAxis = /*@__PURE__*/ new Vector3( 1, 0, 0 );
const _vYAxis = /*@__PURE__*/ new Vector3( 0, 1, 0 );
const _vZAxis = /*@__PURE__*/ new Vector3( 0, 0, 1 );

const _qYaw = /*@__PURE__*/ new Quaternion();
const _qPitch = /*@__PURE__*/ new Quaternion();
const _qRoll = /*@__PURE__*/ new Quaternion();
const _qAgent = /*@__PURE__*/ new Quaternion();
const _qArm = /*@__PURE__*/ new Quaternion();

const _mAgent = /*@__PURE__*/ new Matrix4();
const _mPart = /*@__PURE__*/ new Matrix4();
const _mArmLocal = /*@__PURE__*/ new Matrix4();

const _scratchState = {
	position: /*@__PURE__*/ new Vector3(),
	heading: 0,
	yaw: 0,
	speed: 0,
	scale: 1,
	bob: 0,
	walkPhase: 0,
	cheer: 0,
	pitch: 0,
	roll: 0,
	armSwing: 0,
	row: 0,
	col: 0,
	lane: 0
};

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

function _createMulberry32( seed ) {

	let state = _hashSeed( seed );

	return function next() {

		state = ( state + 0x6D2B79F5 ) | 0;
		let t = Math.imul( state ^ ( state >>> 15 ), 1 | state );
		t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t;
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

}

function _validateFormation( formation ) {

	if (
		formation === CROWD_FORMATIONS.AVENUE_LANES ||
		formation === CROWD_FORMATIONS.PLAZA_MILLING ||
		formation === CROWD_FORMATIONS.STADIUM_WAVE ||
		formation === CROWD_FORMATIONS.PROCESSION_ARC
	) {

		return formation;

	}

	throw new Error(
		`CrowdDirector: Unknown formation "${ formation }". Expected one of: ${ Object.values( CROWD_FORMATIONS ).join( ', ' ) }.`
	);

}

function _buildDefaultArcCurve( radius, arcAngle ) {

	const segments = 8;
	const points = new Array( segments + 1 );
	const halfAngle = arcAngle * 0.5;

	for ( let i = 0; i <= segments; i ++ ) {

		const a = - halfAngle + ( i / segments ) * arcAngle;
		points[ i ] = new Vector3( Math.sin( a ) * radius, 0, Math.cos( a ) * radius );

	}

	return new CatmullRomCurve3( points, false, 'centripetal' );

}

function _distributeCountsByWeight( total, weights ) {

	const k = weights.length;
	const counts = new Array( k ).fill( 1 );
	const remaining = total - k;

	if ( remaining <= 0 ) {

		// Cap to exact total when total <= k
		for ( let i = 0; i < k; i ++ ) {

			counts[ i ] = i < total ? 1 : 0;

		}

		return counts;

	}

	let weightSum = 0;

	for ( let i = 0; i < k; i ++ ) {

		weightSum += weights[ i ];

	}

	const remainders = new Array( k );
	let added = 0;

	for ( let i = 0; i < k; i ++ ) {

		const exact = remaining * ( weights[ i ] / weightSum );
		const floorVal = Math.floor( exact );
		counts[ i ] += floorVal;
		added += floorVal;
		remainders[ i ] = { idx: i, frac: exact - floorVal };

	}

	const leftover = remaining - added;
	remainders.sort( ( a, b ) => b.frac - a.frac );

	for ( let i = 0; i < leftover; i ++ ) {

		counts[ remainders[ i ].idx ] += 1;

	}

	return counts;

}

/**
 * High-level choreographed crowd flow and pedestrian / audience director.
 *
 * Builds or wraps a {@link CrowdInstancer} with stylized multi-part GPU-instanced
 * crowd figures and drives them with 100% pure-time deterministic choreographies
 * (`AVENUE_LANES`, `PLAZA_MILLING`, `STADIUM_WAVE`, `PROCESSION_ARC`).
 *
 * @three_import import { CrowdDirector, CROWD_FORMATIONS } from 'three/addons/animation/CrowdDirector.js';
 */
class CrowdDirector {

	/**
	 * Constructs a new choreographed crowd director.
	 *
	 * @param {Object} [options={}] - Director configuration options.
	 * @param {number} [options.count=40] - Number of crowd agents (defaults to `rows * cols` for `STADIUM_WAVE` when omitted).
	 * @param {string} [options.formation='AVENUE_LANES'] - Choreography formation from {@link CROWD_FORMATIONS}.
	 * @param {(number|string)} [options.seed=42] - Deterministic PRNG seed.
	 * @param {number} [options.length=30] - Avenue length along Z for `AVENUE_LANES`.
	 * @param {number} [options.width=8] - Corridor / street width across X for `AVENUE_LANES`.
	 * @param {number} [options.laneOffset=3.2] - Half-distance from street centerline to each sidewalk curb in `AVENUE_LANES`.
	 * @param {number} [options.radius=6] - Plaza radius for `PLAZA_MILLING` or default arc radius for `PROCESSION_ARC`.
	 * @param {number} [options.rows=4] - Number of tiered spectator rows for `STADIUM_WAVE`.
	 * @param {number} [options.cols=10] - Number of spectator columns per row for `STADIUM_WAVE`.
	 * @param {number} [options.walkSpeed=1.35] - Base walking speed in meters per second.
	 * @param {number} [options.speedVariance] - Fractional per-agent walking speed variance.
	 * @param {Array<number>} [options.scaleRange=[0.9, 1.12]] - Per-agent uniform scale `[min, max]` range.
	 * @param {number} [options.bobAmplitude=0.055] - Walk-cycle vertical bounce amplitude in meters.
	 * @param {number} [options.bobFrequency=1.85] - Walk-cycle step frequency in cycles per second.
	 * @param {number} [options.swayAmplitude=0.045] - Lateral walk sway amplitude in radians.
	 * @param {number} [options.strideLean=0.08] - Forward walking pitch lean in radians.
	 * @param {number} [options.waveSpeed=0.5] - Travelling Mexican-wave sweeps per second for `STADIUM_WAVE`.
	 * @param {number} [options.waveAmplitude=0.42] - Peak vertical cheer lift in meters for `STADIUM_WAVE`.
	 * @param {number} [options.waveWidth=0.14] - Normalized crest width for `STADIUM_WAVE`.
	 * @param {number} [options.tierRise=0.55] - Vertical rise per stadium tier row in meters.
	 * @param {number} [options.rowSpacing=1.15] - Depth spacing between stadium rows in meters.
	 * @param {number} [options.seatSpacing=0.95] - Horizontal seat spacing between columns in meters.
	 * @param {?Curve} [options.curve=null] - Custom {@link CatmullRomCurve3} / {@link Curve} for `PROCESSION_ARC`.
	 * @param {number} [options.arcAngle=Math.PI] - Semicircular sweep angle in radians when building the default `PROCESSION_ARC` curve.
	 * @param {number} [options.laneWidth] - Lateral formation width for `PROCESSION_ARC`.
	 * @param {boolean} [options.loop=true] - Whether agents wrap seamlessly around `PROCESSION_ARC`.
	 * @param {?Function} [options.groundHeight=null] - Optional terrain height callback `( x, z ) => y`.
	 * @param {Array<(Color|number|string)>} [options.palette] - Per-agent wardrobe color palette.
	 * @param {Array<(Color|number|string)>} [options.skinPalette] - Per-agent head/skin color palette.
	 * @param {Array<(Color|number|string)>} [options.trouserPalette] - Per-agent lower-body color palette.
	 * @param {number} [options.colorVariance=0.05] - Subtle HSL lightness jitter applied to palette colors.
	 * @param {?(Material|Object)} [options.materials=null] - Optional single `Material` or `{ torso, head, legs, arms }` overrides.
	 * @param {?CrowdInstancer} [options.instancer=null] - Optional pre-existing {@link CrowdInstancer} to wrap instead of generating default figures.
	 */
	constructor( options = {} ) {

		/**
		 * Type-check flag.
		 *
		 * @type {boolean}
		 * @readonly
		 */
		this.isCrowdDirector = true;

		/**
		 * Active crowd choreography formation.
		 *
		 * @type {string}
		 */
		this.formation = _validateFormation( options.formation ?? CROWD_FORMATIONS.AVENUE_LANES );

		/**
		 * Deterministic PRNG seed.
		 *
		 * @type {(number|string)}
		 */
		this.seed = options.seed ?? 42;

		/**
		 * Tiered row count for `STADIUM_WAVE`.
		 *
		 * @type {number}
		 */
		this.rows = Math.max( 1, Math.floor( options.rows ?? 4 ) );

		const defaultCount = this.formation === CROWD_FORMATIONS.STADIUM_WAVE
			? this.rows * Math.max( 1, Math.floor( options.cols ?? 10 ) )
			: 40;

		const requestedCount = options.instancer
			? ( options.count !== undefined ? Math.min( Math.max( 0, Math.floor( options.count ) ), options.instancer.count ) : options.instancer.count )
			: ( options.count !== undefined ? Math.max( 0, Math.floor( options.count ) ) : defaultCount );

		/**
		 * Number of simulated crowd agents.
		 *
		 * @type {number}
		 */
		this.count = requestedCount;

		/**
		 * Column count per tier row for `STADIUM_WAVE`.
		 *
		 * @type {number}
		 */
		this.cols = options.cols !== undefined
			? Math.max( 1, Math.floor( options.cols ) )
			: ( this.formation === CROWD_FORMATIONS.STADIUM_WAVE
				? Math.max( 1, Math.ceil( Math.max( 1, this.count ) / this.rows ) )
				: 10 );

		/**
		 * Avenue corridor length along Z for `AVENUE_LANES`.
		 *
		 * @type {number}
		 */
		this.length = Math.max( 1, options.length ?? 30 );

		/**
		 * Street width across X for `AVENUE_LANES`.
		 *
		 * @type {number}
		 */
		this.width = Math.max( 1, options.width ?? 8 );

		/**
		 * Lateral curb center offset from street centerline (`x = ±laneOffset`) for `AVENUE_LANES`.
		 *
		 * @type {number}
		 */
		this.laneOffset = Math.max( 0.5, options.laneOffset ?? 3.2 );

		/**
		 * Plaza strolling radius (`PLAZA_MILLING`) or semicircular sweep radius (`PROCESSION_ARC`).
		 *
		 * @type {number}
		 */
		this.radius = Math.max( 1, options.radius ?? 6 );

		/**
		 * Base pedestrian walking speed in meters per second.
		 *
		 * @type {number}
		 */
		this.walkSpeed = Math.max( 0, options.walkSpeed ?? 1.35 );

		/**
		 * Travelling stadium wave sweeps per second (`STADIUM_WAVE`).
		 *
		 * @type {number}
		 */
		this.waveSpeed = options.waveSpeed ?? 0.5;

		/**
		 * Peak vertical cheer jump amplitude in meters (`STADIUM_WAVE`).
		 *
		 * @type {number}
		 */
		this.waveAmplitude = options.waveAmplitude ?? 0.42;

		this._waveWidth = Math.max( 0.04, options.waveWidth ?? 0.14 );
		this._tierRise = options.tierRise ?? 0.55;
		this._rowSpacing = options.rowSpacing ?? 1.15;
		this._seatSpacing = options.seatSpacing ?? 0.95;

		this._bobAmplitude = options.bobAmplitude ?? 0.055;
		this._bobFrequency = options.bobFrequency ?? 1.85;
		this._swayAmplitude = options.swayAmplitude ?? 0.045;
		this._strideLean = options.strideLean ?? 0.08;
		this._scaleRange = Array.isArray( options.scaleRange ) ? options.scaleRange.slice( 0, 2 ) : [ 0.9, 1.12 ];

		this._speedVariance = options.speedVariance !== undefined
			? Math.max( 0, options.speedVariance )
			: ( this.formation === CROWD_FORMATIONS.AVENUE_LANES ? 0.22 : 0.0 );

		this._arcAngle = options.arcAngle ?? Math.PI;
		this._arcLaneWidth = options.laneWidth !== undefined ? Math.max( 0, options.laneWidth ) : Math.min( 1.2, this.width * 0.15 );
		this._loop = options.loop ?? true;
		this._groundHeightFn = typeof options.groundHeight === 'function' ? options.groundHeight : null;

		/**
		 * Root {@link Group} containing all managed crowd `InstancedMesh` parts.
		 * Add directly to any Three.js {@link Scene}.
		 *
		 * @type {Group}
		 */
		this.group = new Group();
		this.group.name = 'CrowdDirector';

		this._ownedGeometries = [];
		this._ownedMaterials = [];
		this._ownedMeshes = [];
		this._partRoles = [];
		this._disposed = false;

		/**
		 * Procession path curve used by `PROCESSION_ARC`, or `null` for other formations.
		 *
		 * @type {?Curve}
		 */
		this.curve = null;
		this._curveLength = 1;

		if ( this.formation === CROWD_FORMATIONS.PROCESSION_ARC ) {

			this.curve = options.curve || _buildDefaultArcCurve( this.radius, this._arcAngle );
			this._curveLength = Math.max( 1e-6, this.curve.getLength() );

		}

		/**
		 * Underlying {@link CrowdInstancer} managing instanced meshes and palettes.
		 *
		 * @type {CrowdInstancer}
		 */
		this.instancer = options.instancer
			? this._wrapExternalInstancer( options.instancer, options )
			: this._buildDefaultInstancer( options );

		if ( this.curve !== null ) {

			this.instancer.setPath( this.curve, {
				speed: this.walkSpeed,
				speedVariance: this._speedVariance,
				laneWidth: this._arcLaneWidth,
				loop: this._loop
			} );

		}

		if ( this._groundHeightFn !== null ) {

			this.instancer.setGroundHeight( this._groundHeightFn );

		}

		// Per-agent precomputed deterministic state buffers (SoA layout, zero GC in evaluate)
		const n = this.count;
		this._agentScale = new Float64Array( n );
		this._agentWalkPhase = new Float64Array( n );
		this._agentSpeedFactor = new Float64Array( n );
		this._agentSide = new Int8Array( n );
		this._agentDir = new Int8Array( n );
		this._agentLaneIndex = new Int32Array( n );
		this._agentLaneX = new Float64Array( n );
		this._agentStartS = new Float64Array( n );

		// Plaza milling orbital parameters
		this._plazaIsFigure8 = new Uint8Array( n );
		this._plazaRx = new Float64Array( n );
		this._plazaRz = new Float64Array( n );
		this._plazaOmega = new Float64Array( n );
		this._plazaTheta0 = new Float64Array( n );

		// Stadium seating parameters
		this._seatRow = new Int32Array( n );
		this._seatCol = new Int32Array( n );
		this._seatX = new Float64Array( n );
		this._seatY = new Float64Array( n );
		this._seatZ = new Float64Array( n );
		this._seatYaw = new Float64Array( n );

		// Procession arc parameters
		this._arcU0 = new Float64Array( n );
		this._arcLateral = new Float64Array( n );

		this._initChoreography();
		this.evaluate( 0 );

	}

	_wrapExternalInstancer( instancer, options ) {

		for ( let i = 0; i < instancer.meshes.length; i ++ ) {

			const mesh = instancer.meshes[ i ];

			if ( ! mesh.parent ) {

				this.group.add( mesh );

			}

			this._partRoles.push( 'generic' );

		}

		if ( options.palette ) {

			instancer.setPalette( options.palette, { colorVariance: options.colorVariance ?? 0.05 } );

		}

		return instancer;

	}

	_buildDefaultInstancer( options ) {

		const count = this.count;
		const matsOpt = options.materials ?? null;
		const palette = options.palette ?? DEFAULT_WARDROBE_PALETTE;
		const skinPalette = options.skinPalette ?? DEFAULT_SKIN_PALETTE;
		const trouserPalette = options.trouserPalette ?? DEFAULT_TROUSER_PALETTE;
		const colorVariance = options.colorVariance ?? 0.05;

		const resolveMat = ( key, roughness ) => {

			if ( matsOpt ) {

				if ( matsOpt.isMaterial ) return matsOpt;
				if ( matsOpt[ key ] && matsOpt[ key ].isMaterial ) return matsOpt[ key ];
				if ( key === 'torso' && matsOpt.body && matsOpt.body.isMaterial ) return matsOpt.body;

			}

			const mat = new MeshStandardMaterial( {
				color: 0xffffff,
				roughness,
				metalness: 0.05
			} );
			this._ownedMaterials.push( mat );
			return mat;

		};

		const torsoGeo = new CapsuleGeometry( 0.16, 0.48, 4, 8 );
		const headGeo = new SphereGeometry( 0.135, 10, 8 );
		const legsGeo = new CylinderGeometry( 0.13, 0.11, 0.72, 8 );
		const armGeo = new CapsuleGeometry( 0.052, 0.36, 4, 6 );
		armGeo.translate( 0, - 0.18, 0 );

		this._ownedGeometries.push( torsoGeo, headGeo, legsGeo, armGeo );

		const torsoMat = resolveMat( 'torso', 0.78 );
		const headMat = resolveMat( 'head', 0.68 );
		const legsMat = resolveMat( 'legs', 0.85 );
		const armMat = matsOpt && ! matsOpt.isMaterial && matsOpt.arms && matsOpt.arms.isMaterial
			? matsOpt.arms
			: torsoMat;

		const meshCapacity = Math.max( 1, count );
		const torsoMesh = new InstancedMesh( torsoGeo, torsoMat, meshCapacity );
		const headMesh = new InstancedMesh( headGeo, headMat, meshCapacity );
		const legsMesh = new InstancedMesh( legsGeo, legsMat, meshCapacity );
		const leftArmMesh = new InstancedMesh( armGeo, armMat, meshCapacity );
		const rightArmMesh = new InstancedMesh( armGeo, armMat, meshCapacity );

		torsoMesh.name = 'CrowdTorso';
		headMesh.name = 'CrowdHead';
		legsMesh.name = 'CrowdLegs';
		leftArmMesh.name = 'CrowdLeftArm';
		rightArmMesh.name = 'CrowdRightArm';

		const meshes = [ torsoMesh, headMesh, legsMesh, leftArmMesh, rightArmMesh ];

		for ( let i = 0; i < meshes.length; i ++ ) {

			meshes[ i ].count = count;
			meshes[ i ].instanceMatrix.setUsage( DynamicDrawUsage );
			this.group.add( meshes[ i ] );
			this._ownedMeshes.push( meshes[ i ] );

		}

		this._partRoles.push( 'torso', 'head', 'legs', 'leftArm', 'rightArm' );

		const parts = [
			{ mesh: torsoMesh, offset: new Vector3( 0, 1.05, 0 ), palette },
			{ mesh: headMesh, offset: new Vector3( 0, 1.56, 0 ), palette: skinPalette },
			{ mesh: legsMesh, offset: new Vector3( 0, 0.36, 0 ), palette: trouserPalette },
			{ mesh: leftArmMesh, offset: new Vector3( - 0.225, 1.24, 0 ), palette },
			{ mesh: rightArmMesh, offset: new Vector3( 0.225, 1.24, 0 ), palette }
		];

		return new CrowdInstancer( parts, {
			count,
			seed: this.seed,
			scaleRange: this._scaleRange,
			bobAmplitude: this._bobAmplitude,
			bobFrequency: this._bobFrequency,
			swayAmplitude: this._swayAmplitude,
			strideLean: this._strideLean,
			palette,
			colorVariance
		} );

	}

	_initChoreography() {

		const n = this.count;

		if ( n === 0 ) return;

		const rng = _createMulberry32( _hashSeed( this.seed ) ^ 0xA5A5A5A5 );
		const sMin = this._scaleRange[ 0 ] ?? 1;
		const sMax = this._scaleRange[ 1 ] ?? sMin;

		for ( let i = 0; i < n; i ++ ) {

			this._agentScale[ i ] = sMin + rng() * ( sMax - sMin );
			this._agentWalkPhase[ i ] = rng() * TWO_PI;
			const speedRand = rng() * 2 - 1;
			this._agentSpeedFactor[ i ] = Math.max( 0.2, 1 + speedRand * this._speedVariance );

		}

		if ( this.formation === CROWD_FORMATIONS.AVENUE_LANES ) {

			this._initAvenueLanes( rng );

		} else if ( this.formation === CROWD_FORMATIONS.PLAZA_MILLING ) {

			this._initPlazaMilling( rng );

		} else if ( this.formation === CROWD_FORMATIONS.STADIUM_WAVE ) {

			this._initStadiumWave( rng );

		} else if ( this.formation === CROWD_FORMATIONS.PROCESSION_ARC ) {

			this._initProcessionArc( rng );

		}

	}

	_initAvenueLanes( rng ) {

		const n = this.count;
		const length = this.length;
		const laneOffset = this.laneOffset;
		const halfWidth = this.width * 0.5;

		// Keep bidirectional sidewalk lanes cleanly separated on each curb without intruding on roadway center
		const maxSpread = Math.min( laneOffset * 0.45, Math.max( 0.25, Math.abs( halfWidth - laneOffset ) ) );
		const subLaneHalf = Math.min( 0.45, maxSpread * 0.65 );
		const jitterHalf = Math.max( 0.05, subLaneHalf * 0.35 );

		// Four dedicated sub-lanes: right-outer (+Z), left-outer (-Z), right-inner (-Z), left-inner (+Z)
		const subLaneCounts = [ 0, 0, 0, 0 ];
		const subLaneSlot = new Int32Array( n );

		for ( let i = 0; i < n; i ++ ) {

			const lane = i % 4;
			subLaneSlot[ i ] = subLaneCounts[ lane ];
			subLaneCounts[ lane ] += 1;

		}

		for ( let i = 0; i < n; i ++ ) {

			const lane = i % 4;
			const side = ( lane === 0 || lane === 2 ) ? 1 : - 1;
			const dir = ( lane === 0 || lane === 3 ) ? 1 : - 1;
			const outerSign = ( lane === 0 || lane === 1 ) ? 1 : - 1;

			const slotCount = Math.max( 1, subLaneCounts[ lane ] );
			const stratifiedU = ( subLaneSlot[ i ] + 0.15 + rng() * 0.7 ) / slotCount;

			this._agentSide[ i ] = side;
			this._agentDir[ i ] = dir;
			this._agentLaneIndex[ i ] = lane;
			this._agentLaneX[ i ] = side * ( laneOffset + outerSign * subLaneHalf ) + ( rng() * 2 - 1 ) * jitterHalf;
			this._agentStartS[ i ] = stratifiedU * length;

		}

	}

	_initPlazaMilling( rng ) {

		const n = this.count;
		const radius = this.radius;
		const aspect = 0.85;
		const fig8Aspect = 0.9;

		if ( n <= 3 ) {

			const rx = radius * 0.85;
			const rz = rx * fig8Aspect;
			const omega = ( this.walkSpeed / Math.max( 0.5, rx ) );
			const phaseBase = rng() * TWO_PI;

			for ( let i = 0; i < n; i ++ ) {

				const offset = n === 2 ? i * Math.PI * 0.5 : ( i / n ) * TWO_PI;
				this._plazaIsFigure8[ i ] = 1;
				this._plazaRx[ i ] = rx;
				this._plazaRz[ i ] = rz;
				this._plazaOmega[ i ] = omega;
				this._plazaTheta0[ i ] = phaseBase + offset;
				this._agentLaneIndex[ i ] = 0;

			}

			return;

		}

		// Odd inner figure-8 population guarantees zero simultaneous crossing at origin (0, 0)
		const nFig8 = n >= 8 ? 3 : 1;
		const rem = n - nFig8;
		const rMax = radius * 0.95;

		// Select concentric ring count k maximizing worst-case pairwise clearance across all time
		const maxK = Math.min( 12, rem );
		let bestScore = - 1;
		let bestK = 1;
		let bestDr = rMax * 0.4;
		let bestRingCounts = null;

		for ( let k = 1; k <= maxK; k ++ ) {

			const dr = rMax / ( k + 1.353 );
			const rx0 = 1.15 * dr;
			const rx1 = ( rx0 / aspect ) + dr;
			const weights = new Array( k );

			for ( let j = 0; j < k; j ++ ) {

				weights[ j ] = rx1 + j * dr;

			}

			const ringCounts = _distributeCountsByWeight( rem, weights );

			const fig8PairMin = nFig8 > 1 ? 0.77 * rx0 : Infinity;
			const radialClearance = dr * aspect;
			let minChord = Infinity;

			for ( let j = 0; j < k; j ++ ) {

				const c = ringCounts[ j ];

				if ( c > 1 ) {

					const rj = weights[ j ];
					const chord = 2 * rj * aspect * Math.sin( Math.PI / c );
					if ( chord < minChord ) minChord = chord;

				}

			}

			const score = Math.min( fig8PairMin, radialClearance, minChord );

			if ( score > bestScore ) {

				bestScore = score;
				bestK = k;
				bestDr = dr;
				bestRingCounts = ringCounts;

			}

		}

		// Populate central figure-8 strollers
		const rx0 = 1.15 * bestDr;
		const rz0 = rx0 * fig8Aspect;
		const fig8Base = rng() * TWO_PI;
		const fig8Omega = this.walkSpeed / Math.max( 0.5, rx0 * 1.15 );

		let cursor = 0;

		for ( let i = 0; i < nFig8; i ++ ) {

			this._plazaIsFigure8[ cursor ] = 1;
			this._plazaRx[ cursor ] = rx0;
			this._plazaRz[ cursor ] = rz0;
			this._plazaOmega[ cursor ] = fig8Omega;
			this._plazaTheta0[ cursor ] = fig8Base + ( i / nFig8 ) * TWO_PI;
			this._agentLaneIndex[ cursor ] = 0;
			cursor ++;

		}

		// Populate alternating CW/CCW concentric elliptical plaza rings
		const rx1 = ( rx0 / aspect ) + bestDr;

		for ( let j = 0; j < bestK; j ++ ) {

			const ringCount = bestRingCounts[ j ];
			const rx = rx1 + j * bestDr;
			const rz = rx * aspect;
			const dir = ( j % 2 === 0 ) ? 1 : - 1;
			const ringSpeedMul = 0.88 + rng() * 0.24;
			const omega = dir * ( this.walkSpeed * ringSpeedMul ) / Math.max( 0.5, rx );
			const ringBase = rng() * TWO_PI;

			for ( let slot = 0; slot < ringCount; slot ++ ) {

				this._plazaIsFigure8[ cursor ] = 0;
				this._plazaRx[ cursor ] = rx;
				this._plazaRz[ cursor ] = rz;
				this._plazaOmega[ cursor ] = omega;
				this._plazaTheta0[ cursor ] = ringBase + ( slot / ringCount ) * TWO_PI;
				this._agentLaneIndex[ cursor ] = j + 1;
				cursor ++;

			}

		}

	}

	_initStadiumWave( rng ) {

		const n = this.count;
		const cols = this.cols;
		const seatSpacing = this._seatSpacing;
		const rowSpacing = this._rowSpacing;
		const tierRise = this._tierRise;

		for ( let i = 0; i < n; i ++ ) {

			const row = Math.floor( i / cols );
			const col = i % cols;

			this._seatRow[ i ] = row;
			this._seatCol[ i ] = col;
			this._seatX[ i ] = ( col - ( cols - 1 ) * 0.5 ) * seatSpacing;
			this._seatY[ i ] = row * tierRise;
			this._seatZ[ i ] = - row * rowSpacing;
			this._seatYaw[ i ] = ( rng() * 2 - 1 ) * 0.08;
			this._agentLaneIndex[ i ] = row;

		}

	}

	_initProcessionArc( rng ) {

		const n = this.count;
		const halfLane = this._arcLaneWidth * 0.5;

		for ( let i = 0; i < n; i ++ ) {

			this._arcU0[ i ] = ( i + 0.5 ) / n;
			const rankSide = ( i % 2 === 0 ) ? 1 : - 1;
			const jitter = ( rng() * 2 - 1 ) * halfLane * 0.2;
			this._arcLateral[ i ] = halfLane > 0 ? rankSide * halfLane * 0.55 + jitter : 0;
			this._agentLaneIndex[ i ] = i % 2;

		}

	}

	/**
	 * Registers a terrain height callback `( x, z ) => y` that offsets every agent's
	 * base vertical elevation.
	 *
	 * @param {?Function} heightFn - Terrain height function `( x, z ) => number`, or `null` to clear.
	 * @return {CrowdDirector} A reference to this instance.
	 */
	setGroundHeight( heightFn ) {

		this._groundHeightFn = typeof heightFn === 'function' ? heightFn : null;
		this.instancer.setGroundHeight( this._groundHeightFn );
		return this;

	}

	/**
	 * Updates the wardrobe color palette on the underlying {@link CrowdInstancer}.
	 *
	 * @param {?Array<(Color|number|string)>} palette - Color palette array.
	 * @param {Object} [options={}] - Palette options forwarded to {@link CrowdInstancer#setPalette}.
	 * @return {CrowdDirector} A reference to this instance.
	 */
	setPalette( palette, options = {} ) {

		this.instancer.setPalette( palette, options );
		return this;

	}

	_computeAgentState( i, time, out ) {

		const formation = this.formation;
		const groundFn = this._groundHeightFn;
		const scale = this._agentScale[ i ];
		const walkBase = this._agentWalkPhase[ i ];

		let x = 0;
		let y = 0;
		let z = 0;
		let fwdX = 0;
		let fwdZ = 1;
		let speed = 0;
		let bob = 0;
		let pitch = 0;
		let roll = 0;
		let armSwing = 0;
		let cheer = 0;
		let walkPhase = walkBase;
		let row = 0;
		let col = 0;

		if ( formation === CROWD_FORMATIONS.AVENUE_LANES ) {

			const length = this.length;
			const dir = this._agentDir[ i ];
			const speedFactor = this._agentSpeedFactor[ i ];
			speed = this.walkSpeed * speedFactor;

			const rawS = this._agentStartS[ i ] + dir * speed * time;
			const wrappedS = ( ( rawS % length ) + length ) % length;

			walkPhase = walkBase + time * this._bobFrequency * Math.PI * Math.max( 0.25, speedFactor );
			const motionGain = this.walkSpeed > 1e-6 ? MathUtils.clamp( speed / this.walkSpeed, 0, 1.5 ) : 0;

			x = this._agentLaneX[ i ] + Math.sin( walkPhase * 0.25 ) * 0.035;
			z = wrappedS - length * 0.5;
			y = groundFn ? groundFn( x, z ) : 0;

			bob = Math.abs( Math.sin( walkPhase ) ) * this._bobAmplitude * motionGain;
			roll = Math.sin( walkPhase ) * this._swayAmplitude * motionGain;
			pitch = ( this._strideLean + Math.cos( 2 * walkPhase ) * this._strideLean * 0.15 ) * motionGain;
			armSwing = Math.sin( walkPhase ) * 0.45 * motionGain;
			fwdX = 0;
			fwdZ = dir;
			y += bob;

		} else if ( formation === CROWD_FORMATIONS.PLAZA_MILLING ) {

			const rx = this._plazaRx[ i ];
			const rz = this._plazaRz[ i ];
			const omega = this._plazaOmega[ i ];
			const theta = this._plazaTheta0[ i ] + omega * time;

			let vx;
			let vz;

			if ( this._plazaIsFigure8[ i ] === 1 ) {

				const sinT = Math.sin( theta );
				const cosT = Math.cos( theta );
				x = rx * sinT;
				z = rz * sinT * cosT;
				vx = rx * cosT * omega;
				vz = rz * Math.cos( 2 * theta ) * omega;

			} else {

				const cosT = Math.cos( theta );
				const sinT = Math.sin( theta );
				x = rx * cosT;
				z = rz * sinT;
				vx = - rx * sinT * omega;
				vz = rz * cosT * omega;

			}

			speed = Math.hypot( vx, vz );

			if ( speed > 1e-7 ) {

				fwdX = vx / speed;
				fwdZ = vz / speed;

			}

			const speedRatio = this.walkSpeed > 1e-6 ? MathUtils.clamp( speed / this.walkSpeed, 0, 1.5 ) : 0;
			walkPhase = walkBase + time * this._bobFrequency * Math.PI * Math.max( 0.35, speedRatio );

			y = groundFn ? groundFn( x, z ) : 0;
			bob = Math.abs( Math.sin( walkPhase ) ) * this._bobAmplitude * speedRatio;
			roll = Math.sin( walkPhase ) * this._swayAmplitude * speedRatio;
			pitch = ( this._strideLean + Math.cos( 2 * walkPhase ) * this._strideLean * 0.15 ) * speedRatio;
			armSwing = Math.sin( walkPhase ) * 0.42 * speedRatio;
			y += bob;

		} else if ( formation === CROWD_FORMATIONS.STADIUM_WAVE ) {

			row = this._seatRow[ i ];
			col = this._seatCol[ i ];
			x = this._seatX[ i ];
			z = this._seatZ[ i ];
			const baseY = this._seatY[ i ] + ( groundFn ? groundFn( x, z ) : 0 );

			const cols = this.cols;
			const colU = cols > 1 ? col / cols : 0;
			const crestU = ( ( time * this.waveSpeed ) % 1 + 1 ) % 1;

			let dist = colU - crestU;
			if ( dist > 0.5 ) dist -= 1;
			else if ( dist < - 0.5 ) dist += 1;

			const w = this._waveWidth;
			cheer = Math.exp( - ( dist * dist ) / ( 2 * w * w ) );
			bob = cheer * this.waveAmplitude;
			y = baseY + bob;

			const yaw = this._seatYaw[ i ];
			fwdX = Math.sin( yaw );
			fwdZ = Math.cos( yaw );

			pitch = - cheer * 0.12;
			roll = Math.sin( time * 2.2 + walkBase ) * 0.025;
			armSwing = - cheer * Math.PI * 0.85;
			walkPhase = walkBase + time * 2.2;
			speed = 0;

		} else if ( formation === CROWD_FORMATIONS.PROCESSION_ARC ) {

			const curve = this.curve;
			const speedFactor = this._agentSpeedFactor[ i ];
			const agentSpeed = this.walkSpeed * speedFactor;
			const uRaw = this._arcU0[ i ] + ( agentSpeed / this._curveLength ) * time;
			let u;
			let moving = agentSpeed > 1e-6;

			if ( this._loop ) {

				u = ( ( uRaw % 1 ) + 1 ) % 1;

			} else {

				if ( uRaw <= 0 || uRaw >= 1 ) moving = false;
				u = MathUtils.clamp( uRaw, 0, 1 );

			}

			curve.getPointAt( u, _vPos );

			const du = 0.001;
			const closed = this._loop && Boolean( curve.closed );
			const u1 = closed ? ( ( u - du ) % 1 + 1 ) % 1 : Math.max( 0, u - du );
			const u2 = closed ? ( ( u + du ) % 1 + 1 ) % 1 : Math.min( 1, u + du );

			curve.getPointAt( u1, _vTmpA );
			curve.getPointAt( u2, _vTmpB );
			_vTan.subVectors( _vTmpB, _vTmpA );

			const horizLen = Math.hypot( _vTan.x, _vTan.z );

			if ( horizLen > 1e-7 ) {

				fwdX = _vTan.x / horizLen;
				fwdZ = _vTan.z / horizLen;

			}

			const lat = this._arcLateral[ i ];
			x = _vPos.x + fwdZ * lat;
			z = _vPos.z - fwdX * lat;
			y = groundFn ? groundFn( x, z ) : _vPos.y;

			speed = moving ? agentSpeed : 0;
			const motionGain = this.walkSpeed > 1e-6 ? MathUtils.clamp( speed / this.walkSpeed, 0, 1.5 ) : 0;
			walkPhase = walkBase + time * this._bobFrequency * Math.PI * Math.max( 0.25, speedFactor );

			bob = Math.abs( Math.sin( walkPhase ) ) * this._bobAmplitude * motionGain;
			roll = Math.sin( walkPhase ) * this._swayAmplitude * motionGain;
			pitch = ( this._strideLean + Math.cos( 2 * walkPhase ) * this._strideLean * 0.15 ) * motionGain;
			armSwing = Math.sin( walkPhase ) * 0.45 * motionGain;
			y += bob;

		}

		const yaw = Math.atan2( fwdX, fwdZ );

		if ( ! out.position ) {

			out.position = new Vector3();

		}

		out.position.set( x, y, z );
		out.heading = yaw;
		out.yaw = yaw;
		out.speed = speed;
		out.scale = scale;
		out.bob = bob;
		out.walkPhase = walkPhase;
		out.cheer = cheer;
		out.pitch = pitch;
		out.roll = roll;
		out.armSwing = armSwing;
		out.row = row;
		out.col = col;
		out.lane = this._agentLaneIndex[ i ];

		return out;

	}

	/**
	 * Purely computes the deterministic state of agent `index` at `time` seconds.
	 *
	 * Pass a reusable `target` object (`{ position: new Vector3() }`) to achieve
	 * zero heap allocations in tight loops.
	 *
	 * @param {number} index - Agent index in `[0, count - 1]`.
	 * @param {number} time - Timeline timestamp in seconds.
	 * @param {?Object} [target=null] - Optional output state object to populate.
	 * @return {Object} Agent state `{ position, heading, yaw, speed, scale, bob, walkPhase, cheer, pitch, roll, armSwing, row, col, lane }`.
	 */
	getAgentState( index, time, target = null ) {

		if ( ! Number.isInteger( index ) || index < 0 || index >= this.count ) {

			throw new RangeError( `CrowdDirector: Agent index ${ index } out of range [0, ${ this.count - 1 }].` );

		}

		const out = target || {
			position: new Vector3(),
			heading: 0,
			yaw: 0,
			speed: 0,
			scale: 1,
			bob: 0,
			walkPhase: 0,
			cheer: 0,
			pitch: 0,
			roll: 0,
			armSwing: 0,
			row: 0,
			col: 0,
			lane: 0
		};

		return this._computeAgentState( index, time, out );

	}

	/**
	 * Purely evaluates every agent transform and articulated limb pose at `time` seconds
	 * with zero per-frame heap allocations, updating the underlying {@link CrowdInstancer}
	 * `InstancedMesh` buffers and setting `instanceMatrix.needsUpdate = true`.
	 *
	 * @param {number} time - Timeline timestamp in seconds.
	 * @return {CrowdDirector} A reference to this instance.
	 */
	evaluate( time ) {

		const n = this.count;
		const parts = this.instancer.parts;
		const partCount = parts.length;
		const roles = this._partRoles;
		const isWave = this.formation === CROWD_FORMATIONS.STADIUM_WAVE;

		if ( n === 0 || partCount === 0 || this._disposed ) return this;

		for ( let i = 0; i < n; i ++ ) {

			this._computeAgentState( i, time, _scratchState );

			_qYaw.setFromAxisAngle( _vYAxis, _scratchState.yaw );
			_qPitch.setFromAxisAngle( _vXAxis, _scratchState.pitch );
			_qRoll.setFromAxisAngle( _vZAxis, _scratchState.roll );
			_qAgent.copy( _qYaw ).multiply( _qPitch ).multiply( _qRoll );

			const s = _scratchState.scale;
			_vScale.set( s, s, s );
			_mAgent.compose( _scratchState.position, _qAgent, _vScale );

			const armAngle = _scratchState.armSwing;

			for ( let p = 0; p < partCount; p ++ ) {

				const part = parts[ p ];
				const role = roles[ p ];

				if ( role === 'leftArm' || role === 'rightArm' ) {

					const angle = isWave ? armAngle : ( role === 'leftArm' ? armAngle : - armAngle );
					_qArm.setFromAxisAngle( _vXAxis, angle );
					_mArmLocal.compose( part.offset, _qArm, part.scale );
					_mPart.multiplyMatrices( _mAgent, _mArmLocal );
					part.mesh.setMatrixAt( i, _mPart );

				} else if ( part.hasLocalTransform ) {

					_mPart.multiplyMatrices( _mAgent, part.localMatrix );
					part.mesh.setMatrixAt( i, _mPart );

				} else {

					part.mesh.setMatrixAt( i, _mAgent );

				}

			}

		}

		for ( let p = 0; p < partCount; p ++ ) {

			parts[ p ].mesh.instanceMatrix.needsUpdate = true;

		}

		return this;

	}

	/**
	 * Disposes all geometries, materials, and `InstancedMesh` GPU buffers owned by
	 * this director and clears {@link CrowdDirector#group}.
	 */
	dispose() {

		if ( this._disposed ) return;
		this._disposed = true;

		for ( let i = 0; i < this._ownedMeshes.length; i ++ ) {

			this._ownedMeshes[ i ].dispose();

		}

		for ( let i = 0; i < this._ownedGeometries.length; i ++ ) {

			this._ownedGeometries[ i ].dispose();

		}

		for ( let i = 0; i < this._ownedMaterials.length; i ++ ) {

			this._ownedMaterials[ i ].dispose();

		}

		this._ownedMeshes.length = 0;
		this._ownedGeometries.length = 0;
		this._ownedMaterials.length = 0;
		this.group.clear();

	}

}

export { CROWD_FORMATIONS, CrowdDirector };
