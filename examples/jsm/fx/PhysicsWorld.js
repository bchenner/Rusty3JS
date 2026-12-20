/**
 * Deterministic XPBD (Extended Position Based Dynamics, Müller & Macklin 2020) Physics Engine
 * for Rusty3JS offline cinema rendering and real-time playback.
 *
 * Provides cloth/strand simulation (`ClothBody`), volume-preserving squishy meshes (`SoftBody`),
 * 3D rigid-body impulse + positional collision dynamics (`RigidBody`), and an offline-deterministic
 * timeline world (`PhysicsWorld`) with periodic keyframe snapshot caching and sub-frame interpolation
 * compatible with `OfflineAccumulatorWebGPU` multi-sample motion blur.
 *
 * Supports optional Rust/WebAssembly acceleration via `setPhysicsWasmBridge( bridge )` with a
 * 100% numerically equivalent pure-JavaScript fallback.
 *
 * 100% WebGL + WebGPU safe (imports exclusively from `'three'`).
 *
 * @module PhysicsWorld
 */

import {
	Box3,
	DoubleSide,
	DynamicDrawUsage,
	Euler,
	IcosahedronGeometry,
	Matrix4,
	Mesh,
	MeshStandardMaterial,
	PlaneGeometry,
	Quaternion,
	Sphere,
	Vector3
} from 'three';
import {
	wasmXpbdStepCloth,
	wasmXpbdStepRigidBodies
} from '../wasm/RustyWasmCore.js';

const _DEFAULT_PHYSICS_WASM_BRIDGE = Object.freeze( {
	stepCloth: wasmXpbdStepCloth,
	stepRigidBodies: wasmXpbdStepRigidBodies
} );

const CONSTRAINT_ITERATIONS = 2;
const RESTITUTION_VEL_THRESHOLD = 0.25;
const POSITIONAL_SLOP = 1e-5;
const RIGID_LINEAR_DAMPING = 0.005;
const RIGID_ANGULAR_DAMPING = 0.04;

// Module-scoped scratch objects (zero per-frame heap allocations)
const _v1 = /*@__PURE__*/ new Vector3();
const _v2 = /*@__PURE__*/ new Vector3();
const _q1 = /*@__PURE__*/ new Quaternion();
const _q2 = /*@__PURE__*/ new Quaternion();
const _e1 = /*@__PURE__*/ new Euler();
const _m1 = /*@__PURE__*/ new Matrix4();
const _mInv = /*@__PURE__*/ new Matrix4();
const _box3 = /*@__PURE__*/ new Box3();

// Reusable scratch arrays for JS fallback solver (avoid per-step allocations)
let _lambdaDistScratch = new Float32Array( 0 );
let _lambdaBendScratch = new Float32Array( 0 );
const _rotI = new Float32Array( 9 );
const _rotJ = new Float32Array( 9 );
const _invII = new Float32Array( 3 );
const _invIJ = new Float32Array( 3 );
const _hI = new Float32Array( 3 );
const _hJ = new Float32Array( 3 );
const _cornersX = new Float32Array( 8 );
const _cornersY = new Float32Array( 8 );
const _cornersZ = new Float32Array( 8 );
const _contactOut = new Float32Array( 7 );
const _identityMat3 = new Float32Array( [ 1, 0, 0, 0, 1, 0, 0, 0, 1 ] );

/**
 * Optional Rust/WebAssembly bridge wired via `setPhysicsWasmBridge( bridge )`.
 *
 * @private
 * @type {?Object}
 */
let _wasmBridge = _DEFAULT_PHYSICS_WASM_BRIDGE;

/**
 * Registers an optional Rust/WebAssembly physics bridge (e.g. from `RustyWasmCore.js`).
 *
 * Accepts either:
 * - High-level bridge `{ stepCloth( state ) => boolean, stepRigidBodies( state ) => boolean }`, or
 * - Raw WASM exports `{ memory, wasm_alloc, wasm_dealloc, xpbd_step_cloth, xpbd_step_rigid_bodies }`.
 *
 * Pass `null` to restore the pure-JavaScript fallback.
 *
 * @param {?Object} bridge - WASM bridge object or `null`.
 */
function setPhysicsWasmBridge( bridge ) {

	_wasmBridge = bridge || null;

}

/**
 * Returns the currently registered physics WASM bridge, or `null` if using pure-JS fallback.
 *
 * @return {?Object} Active WASM bridge or `null`.
 */
function getPhysicsWasmBridge() {

	return _wasmBridge;

}

/**
 * Reads a 3D vector from an Array `[x, y, z]` or `{ x, y, z }` object into `target`.
 *
 * @private
 * @param {Array<number>|Object|undefined} input - Vector source.
 * @param {number} fx - Fallback X.
 * @param {number} fy - Fallback Y.
 * @param {number} fz - Fallback Z.
 * @param {Vector3} target - Destination Vector3.
 * @return {Vector3} Populated `target`.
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
 * Checks if a 4x4 matrix is exact identity.
 *
 * @private
 * @param {Matrix4} mat - Matrix to inspect.
 * @return {boolean} `true` if `mat` is identity.
 */
function _isIdentityMatrix4( mat ) {

	const e = mat.elements;
	return e[ 0 ] === 1 && e[ 1 ] === 0 && e[ 2 ] === 0 && e[ 3 ] === 0
		&& e[ 4 ] === 0 && e[ 5 ] === 1 && e[ 6 ] === 0 && e[ 7 ] === 0
		&& e[ 8 ] === 0 && e[ 9 ] === 0 && e[ 10 ] === 1 && e[ 11 ] === 0
		&& e[ 12 ] === 0 && e[ 13 ] === 0 && e[ 14 ] === 0 && e[ 15 ] === 1;

}

/**
 * Welds coincident geometry vertices into unique physics particles while recording
 * the per-vertex lookup mapping and particle-space triangle indices.
 *
 * @private
 * @param {Object} geometry - Three.js `BufferGeometry`.
 * @param {Matrix4} worldMatrix - Initial transform into world space.
 * @return {{ particlePositions: Float32Array, particleCount: number, vertexToParticle: Uint32Array, triangles: Uint32Array }} Welded topology.
 */
function _weldGeometryToParticles( geometry, worldMatrix ) {

	const posAttr = geometry.getAttribute( 'position' );
	const vCount = posAttr.count;
	const vertexToParticle = new Uint32Array( vCount );
	const keyToIdx = new Map();
	const uniqueCoords = [];
	const applyXform = ! _isIdentityMatrix4( worldMatrix );

	for ( let i = 0; i < vCount; i ++ ) {

		_v1.fromBufferAttribute( posAttr, i );
		if ( applyXform ) _v1.applyMatrix4( worldMatrix );

		const qx = Math.round( _v1.x * 1e4 );
		const qy = Math.round( _v1.y * 1e4 );
		const qz = Math.round( _v1.z * 1e4 );
		const key = `${ qx },${ qy },${ qz }`;

		let pIdx = keyToIdx.get( key );

		if ( pIdx === undefined ) {

			pIdx = uniqueCoords.length / 3;
			keyToIdx.set( key, pIdx );
			uniqueCoords.push( _v1.x, _v1.y, _v1.z );

		}

		vertexToParticle[ i ] = pIdx;

	}

	const indexAttr = geometry.getIndex();
	const rawTriCount = indexAttr ? Math.floor( indexAttr.count / 3 ) : Math.floor( vCount / 3 );
	const triangles = new Uint32Array( rawTriCount * 3 );

	if ( indexAttr ) {

		const idxArr = indexAttr.array;

		for ( let t = 0; t < rawTriCount; t ++ ) {

			const o = t * 3;
			triangles[ o ] = vertexToParticle[ idxArr[ o ] ];
			triangles[ o + 1 ] = vertexToParticle[ idxArr[ o + 1 ] ];
			triangles[ o + 2 ] = vertexToParticle[ idxArr[ o + 2 ] ];

		}

	} else {

		for ( let t = 0; t < rawTriCount; t ++ ) {

			const o = t * 3;
			triangles[ o ] = vertexToParticle[ o ];
			triangles[ o + 1 ] = vertexToParticle[ o + 1 ];
			triangles[ o + 2 ] = vertexToParticle[ o + 2 ];

		}

	}

	return {
		particlePositions: new Float32Array( uniqueCoords ),
		particleCount: uniqueCoords.length / 3,
		vertexToParticle,
		triangles
	};

}

/**
 * Extracts unique surface edges and dihedral opposite-vertex bending edges from particle triangles.
 *
 * @private
 * @param {Uint32Array} triangles - Particle-space triangle indices.
 * @return {{ edges: Array<number>, bendEdges: Array<number> }} Flat index pairs `[i1, i2, ...]`.
 */
function _extractMeshEdgesAndBends( triangles ) {

	const edgeMap = new Map();
	const edges = [];
	const bendSet = new Set();
	const bendEdges = [];
	const triCount = triangles.length / 3;

	const registerEdge = ( a, b, opp ) => {

		if ( a === b ) return;
		const lo = a < b ? a : b;
		const hi = a < b ? b : a;
		const key = lo * 4294967296 + hi;
		const existingOpp = edgeMap.get( key );

		if ( existingOpp === undefined ) {

			edgeMap.set( key, opp );
			edges.push( lo, hi );

		} else if ( existingOpp !== opp ) {

			const blo = existingOpp < opp ? existingOpp : opp;
			const bhi = existingOpp < opp ? opp : existingOpp;
			const bKey = blo * 4294967296 + bhi;

			if ( ! bendSet.has( bKey ) ) {

				bendSet.add( bKey );
				bendEdges.push( blo, bhi );

			}

		}

	};

	for ( let t = 0; t < triCount; t ++ ) {

		const o = t * 3;
		const a = triangles[ o ];
		const b = triangles[ o + 1 ];
		const c = triangles[ o + 2 ];
		registerEdge( a, b, c );
		registerEdge( b, c, a );
		registerEdge( c, a, b );

	}

	return { edges, bendEdges };

}

/**
 * Recomputes smooth area-weighted vertex normals and updates bounding sphere in-place
 * with zero per-frame allocations.
 *
 * @private
 * @param {Object} geometry - Three.js `BufferGeometry`.
 * @param {Float32Array} particlePositions - World-space particle positions.
 * @param {number} surfaceParticleCount - Number of surface particles.
 * @param {Uint32Array} vertexToParticle - Mapping from geometry vertex to particle index.
 * @param {Uint32Array} triangles - Particle-space triangles.
 * @param {Float32Array} particleNormals - Pre-allocated scratch normal array (`surfaceParticleCount * 3`).
 * @param {Object} mesh - Target `Mesh` (used for inverse world transform if non-identity).
 */
function _syncSurfaceMeshInPlace(
	geometry,
	particlePositions,
	surfaceParticleCount,
	vertexToParticle,
	triangles,
	particleNormals,
	mesh
) {

	const posAttr = geometry.getAttribute( 'position' );
	let normAttr = geometry.getAttribute( 'normal' );

	if ( ! normAttr ) {

		geometry.computeVertexNormals();
		normAttr = geometry.getAttribute( 'normal' );

	}

	const posArr = posAttr.array;
	const normArr = normAttr.array;
	const vCount = posAttr.count;

	// Accumulate smooth normals in particle space
	particleNormals.fill( 0 );
	const triCount = triangles.length / 3;

	for ( let t = 0; t < triCount; t ++ ) {

		const to = t * 3;
		const i0 = triangles[ to ] * 3;
		const i1 = triangles[ to + 1 ] * 3;
		const i2 = triangles[ to + 2 ] * 3;

		const ax = particlePositions[ i0 ];
		const ay = particlePositions[ i0 + 1 ];
		const az = particlePositions[ i0 + 2 ];
		const e1x = particlePositions[ i1 ] - ax;
		const e1y = particlePositions[ i1 + 1 ] - ay;
		const e1z = particlePositions[ i1 + 2 ] - az;
		const e2x = particlePositions[ i2 ] - ax;
		const e2y = particlePositions[ i2 + 1 ] - ay;
		const e2z = particlePositions[ i2 + 2 ] - az;

		const nx = e1y * e2z - e1z * e2y;
		const ny = e1z * e2x - e1x * e2z;
		const nz = e1x * e2y - e1y * e2x;

		particleNormals[ i0 ] += nx;
		particleNormals[ i0 + 1 ] += ny;
		particleNormals[ i0 + 2 ] += nz;
		particleNormals[ i1 ] += nx;
		particleNormals[ i1 + 1 ] += ny;
		particleNormals[ i1 + 2 ] += nz;
		particleNormals[ i2 ] += nx;
		particleNormals[ i2 + 1 ] += ny;
		particleNormals[ i2 + 2 ] += nz;

	}

	for ( let i = 0; i < surfaceParticleCount; i ++ ) {

		const o = i * 3;
		const nx = particleNormals[ o ];
		const ny = particleNormals[ o + 1 ];
		const nz = particleNormals[ o + 2 ];
		const len = Math.sqrt( nx * nx + ny * ny + nz * nz );

		if ( len > 1e-12 ) {

			const inv = 1 / len;
			particleNormals[ o ] = nx * inv;
			particleNormals[ o + 1 ] = ny * inv;
			particleNormals[ o + 2 ] = nz * inv;

		} else {

			particleNormals[ o ] = 0;
			particleNormals[ o + 1 ] = 1;
			particleNormals[ o + 2 ] = 0;

		}

	}

	mesh.updateMatrixWorld( true );
	const hasXform = ! _isIdentityMatrix4( mesh.matrixWorld );

	let minX = Infinity;
	let minY = Infinity;
	let minZ = Infinity;
	let maxX = - Infinity;
	let maxY = - Infinity;
	let maxZ = - Infinity;

	if ( hasXform ) {

		_mInv.copy( mesh.matrixWorld ).invert();

		for ( let v = 0; v < vCount; v ++ ) {

			const po = vertexToParticle[ v ] * 3;
			const vo = v * 3;

			_v1.set( particlePositions[ po ], particlePositions[ po + 1 ], particlePositions[ po + 2 ] )
				.applyMatrix4( _mInv );
			posArr[ vo ] = _v1.x;
			posArr[ vo + 1 ] = _v1.y;
			posArr[ vo + 2 ] = _v1.z;

			if ( _v1.x < minX ) minX = _v1.x;
			if ( _v1.y < minY ) minY = _v1.y;
			if ( _v1.z < minZ ) minZ = _v1.z;
			if ( _v1.x > maxX ) maxX = _v1.x;
			if ( _v1.y > maxY ) maxY = _v1.y;
			if ( _v1.z > maxZ ) maxZ = _v1.z;

			_v2.set( particleNormals[ po ], particleNormals[ po + 1 ], particleNormals[ po + 2 ] )
				.transformDirection( _mInv );
			normArr[ vo ] = _v2.x;
			normArr[ vo + 1 ] = _v2.y;
			normArr[ vo + 2 ] = _v2.z;

		}

	} else {

		for ( let v = 0; v < vCount; v ++ ) {

			const po = vertexToParticle[ v ] * 3;
			const vo = v * 3;

			const px = particlePositions[ po ];
			const py = particlePositions[ po + 1 ];
			const pz = particlePositions[ po + 2 ];
			posArr[ vo ] = px;
			posArr[ vo + 1 ] = py;
			posArr[ vo + 2 ] = pz;

			if ( px < minX ) minX = px;
			if ( py < minY ) minY = py;
			if ( pz < minZ ) minZ = pz;
			if ( px > maxX ) maxX = px;
			if ( py > maxY ) maxY = py;
			if ( pz > maxZ ) maxZ = pz;

			normArr[ vo ] = particleNormals[ po ];
			normArr[ vo + 1 ] = particleNormals[ po + 1 ];
			normArr[ vo + 2 ] = particleNormals[ po + 2 ];

		}

	}

	posAttr.needsUpdate = true;
	normAttr.needsUpdate = true;

	if ( geometry.boundingSphere === null ) {

		geometry.boundingSphere = new Sphere();

	}

	if ( vCount > 0 && Number.isFinite( minX ) ) {

		const cx = 0.5 * ( minX + maxX );
		const cy = 0.5 * ( minY + maxY );
		const cz = 0.5 * ( minZ + maxZ );
		let maxR2 = 0;

		for ( let v = 0; v < vCount; v ++ ) {

			const vo = v * 3;
			const dx = posArr[ vo ] - cx;
			const dy = posArr[ vo + 1 ] - cy;
			const dz = posArr[ vo + 2 ] - cz;
			const r2 = dx * dx + dy * dy + dz * dz;
			if ( r2 > maxR2 ) maxR2 = r2;

		}

		geometry.boundingSphere.center.set( cx, cy, cz );
		geometry.boundingSphere.radius = Math.sqrt( maxR2 );

	} else {

		geometry.boundingSphere.center.set( 0, 0, 0 );
		geometry.boundingSphere.radius = 0;

	}

}

// ---------------------------------------------------------------------------
// Pure-JS XPBD Kernels (1-to-1 mathematical mirror of rust/rusty3js-wasm/src/physics.rs)
// ---------------------------------------------------------------------------

function _jsApplySurfaceFriction( pos, o, prevX, prevY, prevZ, nx, ny, nz, penetration, friction ) {

	if ( friction <= 0 || penetration <= 0 ) return;

	const dx = pos[ o ] - prevX;
	const dy = pos[ o + 1 ] - prevY;
	const dz = pos[ o + 2 ] - prevZ;
	const dn = dx * nx + dy * ny + dz * nz;
	const tx = dx - dn * nx;
	const ty = dy - dn * ny;
	const tz = dz - dn * nz;
	const tLen = Math.sqrt( tx * tx + ty * ty + tz * tz );

	if ( tLen > 1e-8 ) {

		const maxF = friction * penetration;
		const scale = tLen <= maxF ? 1.0 : maxF / tLen;
		pos[ o ] -= tx * scale;
		pos[ o + 1 ] -= ty * scale;
		pos[ o + 2 ] -= tz * scale;

	}

}

function _jsXpbdStepCloth( state ) {

	const pos = state.positions;
	const prevPos = state.prevPositions;
	const vel = state.velocities;
	const invMass = state.invMasses;
	const particleCount = state.particleCount;
	const distIdx = state.distIdx;
	const distRest = state.distRest;
	const distComp = state.distCompliance;
	const distCount = state.distCount;
	const bendIdx = state.bendIdx;
	const bendRest = state.bendRest;
	const bendCount = state.bendCount;
	const bendCompliance = state.bendCompliance;
	const spheres = state.spheres;
	const sphereCount = state.sphereCount;
	const capsules = state.capsules;
	const capsuleCount = state.capsuleCount;
	const boxes = state.boxes;
	const boxCount = state.boxCount;
	const groundY = state.groundY;
	const hasGround = state.hasGround;
	const gx = state.gx;
	const gy = state.gy;
	const gz = state.gz;
	const windX = state.windX;
	const windY = state.windY;
	const windZ = state.windZ;
	const windTurb = Math.max( 0, state.windTurb );
	const simTime = state.simTime;
	const drag = Math.max( 0, state.drag );
	const mu = Math.max( 0, Math.min( 2, state.friction ) );
	const dt = state.dt;
	const substeps = state.substeps;

	if ( particleCount <= 0 || substeps <= 0 || ! Number.isFinite( dt ) || dt <= 0 ) return;

	const dtSub = dt / substeps;
	if ( dtSub <= 1e-8 ) return;

	const invDtSub = 1 / dtSub;
	const invDtSubSq = invDtSub * invDtSub;
	const dragFactor = 1 / ( 1 + drag * dtSub );
	const alphaBend = Math.max( 0, bendCompliance ) * invDtSubSq;

	if ( _lambdaDistScratch.length < distCount ) {

		_lambdaDistScratch = new Float32Array( distCount );

	}

	if ( _lambdaBendScratch.length < bendCount ) {

		_lambdaBendScratch = new Float32Array( bendCount );

	}

	const lambdaDist = _lambdaDistScratch;
	const lambdaBend = _lambdaBendScratch;

	for ( let step = 0; step < substeps; step ++ ) {

		const tSub = simTime + step * dtSub;

		// 1 & 2. External forces (gravity + deterministic spatial wind turbulence + drag) & predict
		for ( let i = 0; i < particleCount; i ++ ) {

			const o = i * 3;
			const px = pos[ o ];
			const py = pos[ o + 1 ];
			const pz = pos[ o + 2 ];
			prevPos[ o ] = px;
			prevPos[ o + 1 ] = py;
			prevPos[ o + 2 ] = pz;

			if ( invMass[ i ] > 0 ) {

				let ax = gx + windX;
				let ay = gy + windY;
				let az = gz + windZ;

				if ( windTurb > 0 ) {

					const phase1 = px * 1.7 + pz * 1.3 + tSub * 3.1;
					const phase2 = py * 2.1 - px * 1.1 + tSub * 2.3;
					const phase3 = pz * 1.9 + py * 1.5 - tSub * 2.7;
					ax += windTurb * ( Math.sin( phase1 ) * 0.65 + Math.cos( phase2 ) * 0.35 );
					ay += windTurb * ( Math.sin( phase2 ) * 0.45 + Math.cos( phase3 ) * 0.25 );
					az += windTurb * ( Math.sin( phase3 ) * 0.65 + Math.cos( phase1 ) * 0.35 );

				}

				const vx = ( vel[ o ] + ax * dtSub ) * dragFactor;
				const vy = ( vel[ o + 1 ] + ay * dtSub ) * dragFactor;
				const vz = ( vel[ o + 2 ] + az * dtSub ) * dragFactor;

				vel[ o ] = vx;
				vel[ o + 1 ] = vy;
				vel[ o + 2 ] = vz;

				pos[ o ] = px + vx * dtSub;
				pos[ o + 1 ] = py + vy * dtSub;
				pos[ o + 2 ] = pz + vz * dtSub;

			}

		}

		// 3 & 4. Zero per-substep Lagrange multipliers and solve XPBD constraints
		for ( let c = 0; c < distCount; c ++ ) lambdaDist[ c ] = 0;
		for ( let b = 0; b < bendCount; b ++ ) lambdaBend[ b ] = 0;

		for ( let iter = 0; iter < CONSTRAINT_ITERATIONS; iter ++ ) {

			// Distance constraints
			for ( let c = 0; c < distCount; c ++ ) {

				const i1 = distIdx[ c * 2 ];
				const i2 = distIdx[ c * 2 + 1 ];
				if ( i1 >= particleCount || i2 >= particleCount ) continue;

				const w1 = invMass[ i1 ];
				const w2 = invMass[ i2 ];
				const wSum = w1 + w2;
				if ( wSum <= 0 ) continue;

				const o1 = i1 * 3;
				const o2 = i2 * 3;
				const dx = pos[ o1 ] - pos[ o2 ];
				const dy = pos[ o1 + 1 ] - pos[ o2 + 1 ];
				const dz = pos[ o1 + 2 ] - pos[ o2 + 2 ];
				const len = Math.sqrt( dx * dx + dy * dy + dz * dz );
				if ( len <= 1e-7 ) continue;

				const cVal = len - distRest[ c ];
				const alpha = Math.max( 0, distComp[ c ] ) * invDtSubSq;
				const denom = wSum + alpha;
				if ( denom <= 1e-12 ) continue;

				const dLambda = ( - cVal - alpha * lambdaDist[ c ] ) / denom;
				lambdaDist[ c ] += dLambda;

				const invLen = dLambda / len;
				const corrX = dx * invLen;
				const corrY = dy * invLen;
				const corrZ = dz * invLen;

				if ( w1 > 0 ) {

					pos[ o1 ] += corrX * w1;
					pos[ o1 + 1 ] += corrY * w1;
					pos[ o1 + 2 ] += corrZ * w1;

				}

				if ( w2 > 0 ) {

					pos[ o2 ] -= corrX * w2;
					pos[ o2 + 1 ] -= corrY * w2;
					pos[ o2 + 2 ] -= corrZ * w2;

				}

			}

			// Bending constraints
			for ( let b = 0; b < bendCount; b ++ ) {

				const i1 = bendIdx[ b * 2 ];
				const i2 = bendIdx[ b * 2 + 1 ];
				if ( i1 >= particleCount || i2 >= particleCount ) continue;

				const w1 = invMass[ i1 ];
				const w2 = invMass[ i2 ];
				const wSum = w1 + w2;
				if ( wSum <= 0 ) continue;

				const o1 = i1 * 3;
				const o2 = i2 * 3;
				const dx = pos[ o1 ] - pos[ o2 ];
				const dy = pos[ o1 + 1 ] - pos[ o2 + 1 ];
				const dz = pos[ o1 + 2 ] - pos[ o2 + 2 ];
				const len = Math.sqrt( dx * dx + dy * dy + dz * dz );
				if ( len <= 1e-7 ) continue;

				const cVal = len - bendRest[ b ];
				const denom = wSum + alphaBend;
				if ( denom <= 1e-12 ) continue;

				const dLambda = ( - cVal - alphaBend * lambdaBend[ b ] ) / denom;
				lambdaBend[ b ] += dLambda;

				const invLen = dLambda / len;
				const corrX = dx * invLen;
				const corrY = dy * invLen;
				const corrZ = dz * invLen;

				if ( w1 > 0 ) {

					pos[ o1 ] += corrX * w1;
					pos[ o1 + 1 ] += corrY * w1;
					pos[ o1 + 2 ] += corrZ * w1;

				}

				if ( w2 > 0 ) {

					pos[ o2 ] -= corrX * w2;
					pos[ o2 + 1 ] -= corrY * w2;
					pos[ o2 + 2 ] -= corrZ * w2;

				}

			}

		}

		// 5. Project free particles against sphere, capsule, AABB box, and ground colliders
		for ( let i = 0; i < particleCount; i ++ ) {

			if ( invMass[ i ] <= 0 ) continue;

			const o = i * 3;
			const prevX = prevPos[ o ];
			const prevY = prevPos[ o + 1 ];
			const prevZ = prevPos[ o + 2 ];

			// Spheres: [cx, cy, cz, r]
			for ( let s = 0; s < sphereCount; s ++ ) {

				const so = s * 4;
				const cx = spheres[ so ];
				const cy = spheres[ so + 1 ];
				const cz = spheres[ so + 2 ];
				const r = spheres[ so + 3 ];
				if ( r <= 0 ) continue;

				const dx = pos[ o ] - cx;
				const dy = pos[ o + 1 ] - cy;
				const dz = pos[ o + 2 ] - cz;
				const distSq = dx * dx + dy * dy + dz * dz;

				if ( distSq < r * r ) {

					let nx = 0;
					let ny = 1;
					let nz = 0;
					let pen = r;

					if ( distSq > 1e-12 ) {

						const dist = Math.sqrt( distSq );
						const invD = 1 / dist;
						nx = dx * invD;
						ny = dy * invD;
						nz = dz * invD;
						pen = r - dist;

					}

					pos[ o ] = cx + nx * r;
					pos[ o + 1 ] = cy + ny * r;
					pos[ o + 2 ] = cz + nz * r;
					_jsApplySurfaceFriction( pos, o, prevX, prevY, prevZ, nx, ny, nz, pen, mu );

				}

			}

			// Capsules: [ax, ay, az, bx, by, bz, r]
			for ( let c = 0; c < capsuleCount; c ++ ) {

				const co = c * 7;
				const ax = capsules[ co ];
				const ay = capsules[ co + 1 ];
				const az = capsules[ co + 2 ];
				const bx = capsules[ co + 3 ];
				const by = capsules[ co + 4 ];
				const bz = capsules[ co + 5 ];
				const r = capsules[ co + 6 ];
				if ( r <= 0 ) continue;

				const abx = bx - ax;
				const aby = by - ay;
				const abz = bz - az;
				const abLenSq = abx * abx + aby * aby + abz * abz;
				let t = 0;

				if ( abLenSq > 1e-12 ) {

					t = ( ( pos[ o ] - ax ) * abx + ( pos[ o + 1 ] - ay ) * aby + ( pos[ o + 2 ] - az ) * abz ) / abLenSq;
					if ( t < 0 ) t = 0;
					else if ( t > 1 ) t = 1;

				}

				const cx = ax + abx * t;
				const cy = ay + aby * t;
				const cz = az + abz * t;
				const dx = pos[ o ] - cx;
				const dy = pos[ o + 1 ] - cy;
				const dz = pos[ o + 2 ] - cz;
				const distSq = dx * dx + dy * dy + dz * dz;

				if ( distSq < r * r ) {

					let nx = 0;
					let ny = 1;
					let nz = 0;
					let pen = r;

					if ( distSq > 1e-12 ) {

						const dist = Math.sqrt( distSq );
						const invD = 1 / dist;
						nx = dx * invD;
						ny = dy * invD;
						nz = dz * invD;
						pen = r - dist;

					}

					pos[ o ] = cx + nx * r;
					pos[ o + 1 ] = cy + ny * r;
					pos[ o + 2 ] = cz + nz * r;
					_jsApplySurfaceFriction( pos, o, prevX, prevY, prevZ, nx, ny, nz, pen, mu );

				}

			}

			// AABB Boxes: [minX, minY, minZ, maxX, maxY, maxZ]
			for ( let k = 0; k < boxCount; k ++ ) {

				const ko = k * 6;
				const minX = boxes[ ko ];
				const minY = boxes[ ko + 1 ];
				const minZ = boxes[ ko + 2 ];
				const maxX = boxes[ ko + 3 ];
				const maxY = boxes[ ko + 4 ];
				const maxZ = boxes[ ko + 5 ];

				const px = pos[ o ];
				const py = pos[ o + 1 ];
				const pz = pos[ o + 2 ];

				if ( px > minX && px < maxX && py > minY && py < maxY && pz > minZ && pz < maxZ ) {

					const dMinX = px - minX;
					const dMaxX = maxX - px;
					const dMinY = py - minY;
					const dMaxY = maxY - py;
					const dMinZ = pz - minZ;
					const dMaxZ = maxZ - pz;

					let pen = dMinX;
					let axis = 0;

					if ( dMaxX < pen ) {

						pen = dMaxX;
						axis = 1;

					}

					if ( dMinY < pen ) {

						pen = dMinY;
						axis = 2;

					}

					if ( dMaxY < pen ) {

						pen = dMaxY;
						axis = 3;

					}

					if ( dMinZ < pen ) {

						pen = dMinZ;
						axis = 4;

					}

					if ( dMaxZ < pen ) {

						pen = dMaxZ;
						axis = 5;

					}

					let nx = 0;
					let ny = 0;
					let nz = 0;

					if ( axis === 0 ) {

						pos[ o ] = minX;
						nx = - 1;

					} else if ( axis === 1 ) {

						pos[ o ] = maxX;
						nx = 1;

					} else if ( axis === 2 ) {

						pos[ o + 1 ] = minY;
						ny = - 1;

					} else if ( axis === 3 ) {

						pos[ o + 1 ] = maxY;
						ny = 1;

					} else if ( axis === 4 ) {

						pos[ o + 2 ] = minZ;
						nz = - 1;

					} else {

						pos[ o + 2 ] = maxZ;
						nz = 1;

					}

					_jsApplySurfaceFriction( pos, o, prevX, prevY, prevZ, nx, ny, nz, pen, mu );

				}

			}

			// Ground plane y >= groundY
			if ( hasGround && pos[ o + 1 ] < groundY ) {

				const pen = groundY - pos[ o + 1 ];
				pos[ o + 1 ] = groundY;
				_jsApplySurfaceFriction( pos, o, prevX, prevY, prevZ, 0, 1, 0, pen, mu );

			}

		}

		// 6. Update velocities from XPBD positional difference
		for ( let i = 0; i < particleCount; i ++ ) {

			const o = i * 3;

			if ( invMass[ i ] > 0 ) {

				vel[ o ] = ( pos[ o ] - prevPos[ o ] ) * invDtSub;
				vel[ o + 1 ] = ( pos[ o + 1 ] - prevPos[ o + 1 ] ) * invDtSub;
				vel[ o + 2 ] = ( pos[ o + 2 ] - prevPos[ o + 2 ] ) * invDtSub;

			} else {

				vel[ o ] = 0;
				vel[ o + 1 ] = 0;
				vel[ o + 2 ] = 0;

			}

		}

	}

}

function _quatToMat3( qx, qy, qz, qw, out ) {

	const x2 = qx + qx;
	const y2 = qy + qy;
	const z2 = qz + qz;
	const xx = qx * x2;
	const xy = qx * y2;
	const xz = qx * z2;
	const yy = qy * y2;
	const yz = qy * z2;
	const zz = qz * z2;
	const wx = qw * x2;
	const wy = qw * y2;
	const wz = qw * z2;
	out[ 0 ] = 1 - ( yy + zz );
	out[ 1 ] = xy - wz;
	out[ 2 ] = xz + wy;
	out[ 3 ] = xy + wz;
	out[ 4 ] = 1 - ( xx + zz );
	out[ 5 ] = yz - wx;
	out[ 6 ] = xz - wy;
	out[ 7 ] = yz + wx;
	out[ 8 ] = 1 - ( xx + yy );

}

function _bodyLocalInvInertia( shape, hx, hy, hz, invM, out ) {

	if ( invM <= 0 ) {

		out[ 0 ] = 0;
		out[ 1 ] = 0;
		out[ 2 ] = 0;
		return;

	}

	if ( shape === 0 ) {

		const r = Math.max( 1e-4, hx );
		const invI = ( 2.5 * invM ) / ( r * r );
		out[ 0 ] = invI;
		out[ 1 ] = invI;
		out[ 2 ] = invI;

	} else {

		const ex = Math.max( 1e-4, hx );
		const ey = Math.max( 1e-4, hy );
		const ez = Math.max( 1e-4, hz );
		out[ 0 ] = ( 3.0 * invM ) / ( ey * ey + ez * ez );
		out[ 1 ] = ( 3.0 * invM ) / ( ex * ex + ez * ez );
		out[ 2 ] = ( 3.0 * invM ) / ( ex * ex + ey * ey );

	}

}

function _boxWorldAABBHalfExtents( rot, hx, hy, hz, out ) {

	out[ 0 ] = Math.abs( rot[ 0 ] ) * hx + Math.abs( rot[ 1 ] ) * hy + Math.abs( rot[ 2 ] ) * hz;
	out[ 1 ] = Math.abs( rot[ 3 ] ) * hx + Math.abs( rot[ 4 ] ) * hy + Math.abs( rot[ 5 ] ) * hz;
	out[ 2 ] = Math.abs( rot[ 6 ] ) * hx + Math.abs( rot[ 7 ] ) * hy + Math.abs( rot[ 8 ] ) * hz;

}

function _detectSphereBoxContact( sx, sy, sz, radius, bx, by, bz, bhx, bhy, bhz, out ) {

	const minX = bx - bhx;
	const maxX = bx + bhx;
	const minY = by - bhy;
	const maxY = by + bhy;
	const minZ = bz - bhz;
	const maxZ = bz + bhz;

	const cx = sx < minX ? minX : ( sx > maxX ? maxX : sx );
	const cy = sy < minY ? minY : ( sy > maxY ? maxY : sy );
	const cz = sz < minZ ? minZ : ( sz > maxZ ? maxZ : sz );

	const dx = sx - cx;
	const dy = sy - cy;
	const dz = sz - cz;
	const distSq = dx * dx + dy * dy + dz * dz;

	if ( distSq > 1e-12 ) {

		if ( distSq >= radius * radius ) return false;

		const dist = Math.sqrt( distSq );
		const invD = 1 / dist;
		out[ 0 ] = dx * invD;
		out[ 1 ] = dy * invD;
		out[ 2 ] = dz * invD;
		out[ 3 ] = radius - dist;
		out[ 4 ] = cx;
		out[ 5 ] = cy;
		out[ 6 ] = cz;
		return true;

	}

	// Sphere center is inside AABB
	const dLx = sx - minX;
	const dRx = maxX - sx;
	const dLy = sy - minY;
	const dRy = maxY - sy;
	const dLz = sz - minZ;
	const dRz = maxZ - sz;

	let minD = dLx;
	let axis = 0;

	if ( dRx < minD ) {

		minD = dRx;
		axis = 1;

	}

	if ( dLy < minD ) {

		minD = dLy;
		axis = 2;

	}

	if ( dRy < minD ) {

		minD = dRy;
		axis = 3;

	}

	if ( dLz < minD ) {

		minD = dLz;
		axis = 4;

	}

	if ( dRz < minD ) {

		minD = dRz;
		axis = 5;

	}

	let nx = 0;
	let ny = 0;
	let nz = 0;
	let fx = sx;
	let fy = sy;
	let fz = sz;

	if ( axis === 0 ) {

		nx = - 1;
		fx = minX;

	} else if ( axis === 1 ) {

		nx = 1;
		fx = maxX;

	} else if ( axis === 2 ) {

		ny = - 1;
		fy = minY;

	} else if ( axis === 3 ) {

		ny = 1;
		fy = maxY;

	} else if ( axis === 4 ) {

		nz = - 1;
		fz = minZ;

	} else {

		nz = 1;
		fz = maxZ;

	}

	out[ 0 ] = nx;
	out[ 1 ] = ny;
	out[ 2 ] = nz;
	out[ 3 ] = radius + minD;
	out[ 4 ] = fx;
	out[ 5 ] = fy;
	out[ 6 ] = fz;
	return true;

}

function _mulWorldInvInertiaX( shape, invILocal, rot, vx, vy, vz ) {

	if ( shape === 0 ) return vx * invILocal[ 0 ];
	const lx = ( rot[ 0 ] * vx + rot[ 3 ] * vy + rot[ 6 ] * vz ) * invILocal[ 0 ];
	const ly = ( rot[ 1 ] * vx + rot[ 4 ] * vy + rot[ 7 ] * vz ) * invILocal[ 1 ];
	const lz = ( rot[ 2 ] * vx + rot[ 5 ] * vy + rot[ 8 ] * vz ) * invILocal[ 2 ];
	return rot[ 0 ] * lx + rot[ 1 ] * ly + rot[ 2 ] * lz;

}

function _mulWorldInvInertiaY( shape, invILocal, rot, vx, vy, vz ) {

	if ( shape === 0 ) return vy * invILocal[ 0 ];
	const lx = ( rot[ 0 ] * vx + rot[ 3 ] * vy + rot[ 6 ] * vz ) * invILocal[ 0 ];
	const ly = ( rot[ 1 ] * vx + rot[ 4 ] * vy + rot[ 7 ] * vz ) * invILocal[ 1 ];
	const lz = ( rot[ 2 ] * vx + rot[ 5 ] * vy + rot[ 8 ] * vz ) * invILocal[ 2 ];
	return rot[ 3 ] * lx + rot[ 4 ] * ly + rot[ 5 ] * lz;

}

function _mulWorldInvInertiaZ( shape, invILocal, rot, vx, vy, vz ) {

	if ( shape === 0 ) return vz * invILocal[ 0 ];
	const lx = ( rot[ 0 ] * vx + rot[ 3 ] * vy + rot[ 6 ] * vz ) * invILocal[ 0 ];
	const ly = ( rot[ 1 ] * vx + rot[ 4 ] * vy + rot[ 7 ] * vz ) * invILocal[ 1 ];
	const lz = ( rot[ 2 ] * vx + rot[ 5 ] * vy + rot[ 8 ] * vz ) * invILocal[ 2 ];
	return rot[ 6 ] * lx + rot[ 7 ] * ly + rot[ 8 ] * lz;

}

function _jsResolveRigidPairContact(
	i, j, nx, ny, nz, pen, cpx, cpy, cpz,
	pos, vel, quat, angVel, invMass, restitution, friction, shapeType, halfExtents
) {

	const imI = invMass[ i ];
	const imJ = invMass[ j ];
	const wSum = imI + imJ;
	if ( wSum <= 0 || pen <= 0 ) return;

	const oi = i * 3;
	const oj = j * 3;

	// 1. Positional separation
	const corrPen = Math.max( 0, pen - POSITIONAL_SLOP );

	if ( corrPen > 0 ) {

		const corr = corrPen / wSum;

		if ( imI > 0 ) {

			const si = corr * imI;
			pos[ oi ] -= nx * si;
			pos[ oi + 1 ] -= ny * si;
			pos[ oi + 2 ] -= nz * si;

		}

		if ( imJ > 0 ) {

			const sj = corr * imJ;
			pos[ oj ] += nx * sj;
			pos[ oj + 1 ] += ny * sj;
			pos[ oj + 2 ] += nz * sj;

		}

	}

	// 2. Contact lever arms & world inverse inertias
	const rix = cpx - pos[ oi ];
	const riy = cpy - pos[ oi + 1 ];
	const riz = cpz - pos[ oi + 2 ];
	const rjx = cpx - pos[ oj ];
	const rjy = cpy - pos[ oj + 1 ];
	const rjz = cpz - pos[ oj + 2 ];

	const qi = i * 4;
	const qj = j * 4;
	const shapeI = shapeType[ i ];
	const shapeJ = shapeType[ j ];
	_quatToMat3( quat[ qi ], quat[ qi + 1 ], quat[ qi + 2 ], quat[ qi + 3 ], _rotI );
	_quatToMat3( quat[ qj ], quat[ qj + 1 ], quat[ qj + 2 ], quat[ qj + 3 ], _rotJ );
	_bodyLocalInvInertia( shapeI, halfExtents[ oi ], halfExtents[ oi + 1 ], halfExtents[ oi + 2 ], imI, _invII );
	_bodyLocalInvInertia( shapeJ, halfExtents[ oj ], halfExtents[ oj + 1 ], halfExtents[ oj + 2 ], imJ, _invIJ );

	const wix = angVel[ oi ];
	const wiy = angVel[ oi + 1 ];
	const wiz = angVel[ oi + 2 ];
	const wjx = angVel[ oj ];
	const wjy = angVel[ oj + 1 ];
	const wjz = angVel[ oj + 2 ];

	const rvx = ( vel[ oj ] + ( wjy * rjz - wjz * rjy ) ) - ( vel[ oi ] + ( wiy * riz - wiz * riy ) );
	const rvy = ( vel[ oj + 1 ] + ( wjz * rjx - wjx * rjz ) ) - ( vel[ oi + 1 ] + ( wiz * rix - wix * riz ) );
	const rvz = ( vel[ oj + 2 ] + ( wjx * rjy - wjy * rjx ) ) - ( vel[ oi + 2 ] + ( wix * riy - wiy * rix ) );

	const vn = rvx * nx + rvy * ny + rvz * nz;
	if ( vn >= 0 ) return;

	// Effective normal mass
	const rixnX = riy * nz - riz * ny;
	const rixnY = riz * nx - rix * nz;
	const rixnZ = rix * ny - riy * nx;
	const rjxnX = rjy * nz - rjz * ny;
	const rjxnY = rjz * nx - rjx * nz;
	const rjxnZ = rjx * ny - rjy * nx;

	const irinX = _mulWorldInvInertiaX( shapeI, _invII, _rotI, rixnX, rixnY, rixnZ );
	const irinY = _mulWorldInvInertiaY( shapeI, _invII, _rotI, rixnX, rixnY, rixnZ );
	const irinZ = _mulWorldInvInertiaZ( shapeI, _invII, _rotI, rixnX, rixnY, rixnZ );
	const irjnX = _mulWorldInvInertiaX( shapeJ, _invIJ, _rotJ, rjxnX, rjxnY, rjxnZ );
	const irjnY = _mulWorldInvInertiaY( shapeJ, _invIJ, _rotJ, rjxnX, rjxnY, rjxnZ );
	const irjnZ = _mulWorldInvInertiaZ( shapeJ, _invIJ, _rotJ, rjxnX, rjxnY, rjxnZ );

	const atiX = irinY * riz - irinZ * riy;
	const atiY = irinZ * rix - irinX * riz;
	const atiZ = irinX * riy - irinY * rix;
	const atjX = irjnY * rjz - irjnZ * rjy;
	const atjY = irjnZ * rjx - irjnX * rjz;
	const atjZ = irjnX * rjy - irjnY * rjx;

	const kN = wSum + ( atiX + atjX ) * nx + ( atiY + atjY ) * ny + ( atiZ + atjZ ) * nz;
	if ( kN <= 1e-12 ) return;

	const eBase = Math.max( 0, Math.min( 1, 0.5 * ( restitution[ i ] + restitution[ j ] ) ) );
	const e = - vn < RESTITUTION_VEL_THRESHOLD ? 0 : eBase;
	const jN = - ( 1 + e ) * vn / kN;
	const jnx = jN * nx;
	const jny = jN * ny;
	const jnz = jN * nz;

	if ( imI > 0 ) {

		vel[ oi ] -= jnx * imI;
		vel[ oi + 1 ] -= jny * imI;
		vel[ oi + 2 ] -= jnz * imI;
		const txI = riy * jnz - riz * jny;
		const tyI = riz * jnx - rix * jnz;
		const tzI = rix * jny - riy * jnx;
		angVel[ oi ] -= _mulWorldInvInertiaX( shapeI, _invII, _rotI, txI, tyI, tzI );
		angVel[ oi + 1 ] -= _mulWorldInvInertiaY( shapeI, _invII, _rotI, txI, tyI, tzI );
		angVel[ oi + 2 ] -= _mulWorldInvInertiaZ( shapeI, _invII, _rotI, txI, tyI, tzI );

	}

	if ( imJ > 0 ) {

		vel[ oj ] += jnx * imJ;
		vel[ oj + 1 ] += jny * imJ;
		vel[ oj + 2 ] += jnz * imJ;
		const txJ = rjy * jnz - rjz * jny;
		const tyJ = rjz * jnx - rjx * jnz;
		const tzJ = rjx * jny - rjy * jnx;
		angVel[ oj ] += _mulWorldInvInertiaX( shapeJ, _invIJ, _rotJ, txJ, tyJ, tzJ );
		angVel[ oj + 1 ] += _mulWorldInvInertiaY( shapeJ, _invIJ, _rotJ, txJ, tyJ, tzJ );
		angVel[ oj + 2 ] += _mulWorldInvInertiaZ( shapeJ, _invIJ, _rotJ, txJ, tyJ, tzJ );

	}

	// 3. Coulomb tangential friction impulse
	const mu = Math.sqrt( Math.max( 0, friction[ i ] ) * Math.max( 0, friction[ j ] ) );

	if ( mu > 0 && jN > 0 ) {

		const wix2 = angVel[ oi ];
		const wiy2 = angVel[ oi + 1 ];
		const wiz2 = angVel[ oi + 2 ];
		const wjx2 = angVel[ oj ];
		const wjy2 = angVel[ oj + 1 ];
		const wjz2 = angVel[ oj + 2 ];

		const rvx2 = ( vel[ oj ] + ( wjy2 * rjz - wjz2 * rjy ) ) - ( vel[ oi ] + ( wiy2 * riz - wiz2 * riy ) );
		const rvy2 = ( vel[ oj + 1 ] + ( wjz2 * rjx - wjx2 * rjz ) ) - ( vel[ oi + 1 ] + ( wiz2 * rix - wix2 * riz ) );
		const rvz2 = ( vel[ oj + 2 ] + ( wjx2 * rjy - wjy2 * rjx ) ) - ( vel[ oi + 2 ] + ( wix2 * riy - wiy2 * rix ) );
		const vn2 = rvx2 * nx + rvy2 * ny + rvz2 * nz;

		const txRaw = rvx2 - vn2 * nx;
		const tyRaw = rvy2 - vn2 * ny;
		const tzRaw = rvz2 - vn2 * nz;
		const tLen = Math.sqrt( txRaw * txRaw + tyRaw * tyRaw + tzRaw * tzRaw );

		if ( tLen > 1e-6 ) {

			const invT = 1 / tLen;
			const tx = txRaw * invT;
			const ty = tyRaw * invT;
			const tz = tzRaw * invT;

			const rixtX = riy * tz - riz * ty;
			const rixtY = riz * tx - rix * tz;
			const rixtZ = rix * ty - riy * tx;
			const rjxtX = rjy * tz - rjz * ty;
			const rjxtY = rjz * tx - rjx * tz;
			const rjxtZ = rjx * ty - rjy * tx;

			const iritX = _mulWorldInvInertiaX( shapeI, _invII, _rotI, rixtX, rixtY, rixtZ );
			const iritY = _mulWorldInvInertiaY( shapeI, _invII, _rotI, rixtX, rixtY, rixtZ );
			const iritZ = _mulWorldInvInertiaZ( shapeI, _invII, _rotI, rixtX, rixtY, rixtZ );
			const irjtX = _mulWorldInvInertiaX( shapeJ, _invIJ, _rotJ, rjxtX, rjxtY, rjxtZ );
			const irjtY = _mulWorldInvInertiaY( shapeJ, _invIJ, _rotJ, rjxtX, rjxtY, rjxtZ );
			const irjtZ = _mulWorldInvInertiaZ( shapeJ, _invIJ, _rotJ, rjxtX, rjxtY, rjxtZ );

			const ftiX = iritY * riz - iritZ * riy;
			const ftiY = iritZ * rix - iritX * riz;
			const ftiZ = iritX * riy - iritY * rix;
			const ftjX = irjtY * rjz - irjtZ * rjy;
			const ftjY = irjtZ * rjx - irjtX * rjz;
			const ftjZ = irjtX * rjy - irjtY * rjx;

			const kT = wSum + ( ftiX + ftjX ) * tx + ( ftiY + ftjY ) * ty + ( ftiZ + ftjZ ) * tz;

			if ( kT > 1e-12 ) {

				const maxJt = mu * jN;
				let jT = - tLen / kT;
				if ( jT < - maxJt ) jT = - maxJt;
				else if ( jT > maxJt ) jT = maxJt;

				const jtx = jT * tx;
				const jty = jT * ty;
				const jtz = jT * tz;

				if ( imI > 0 ) {

					vel[ oi ] -= jtx * imI;
					vel[ oi + 1 ] -= jty * imI;
					vel[ oi + 2 ] -= jtz * imI;
					const tauIx = riy * jtz - riz * jty;
					const tauIy = riz * jtx - rix * jtz;
					const tauIz = rix * jty - riy * jtx;
					angVel[ oi ] -= _mulWorldInvInertiaX( shapeI, _invII, _rotI, tauIx, tauIy, tauIz );
					angVel[ oi + 1 ] -= _mulWorldInvInertiaY( shapeI, _invII, _rotI, tauIx, tauIy, tauIz );
					angVel[ oi + 2 ] -= _mulWorldInvInertiaZ( shapeI, _invII, _rotI, tauIx, tauIy, tauIz );

				}

				if ( imJ > 0 ) {

					vel[ oj ] += jtx * imJ;
					vel[ oj + 1 ] += jty * imJ;
					vel[ oj + 2 ] += jtz * imJ;
					const tauJx = rjy * jtz - rjz * jty;
					const tauJy = rjz * jtx - rjx * jtz;
					const tauJz = rjx * jty - rjy * jtx;
					angVel[ oj ] += _mulWorldInvInertiaX( shapeJ, _invIJ, _rotJ, tauJx, tauJy, tauJz );
					angVel[ oj + 1 ] += _mulWorldInvInertiaY( shapeJ, _invIJ, _rotJ, tauJx, tauJy, tauJz );
					angVel[ oj + 2 ] += _mulWorldInvInertiaZ( shapeJ, _invIJ, _rotJ, tauJx, tauJy, tauJz );

				}

			}

		}

	}

}

function _jsXpbdStepRigidBodies( state ) {

	const pos = state.pos;
	const vel = state.vel;
	const quat = state.quat;
	const angVel = state.angVel;
	const invMass = state.invMass;
	const restitution = state.restitution;
	const friction = state.friction;
	const shapeType = state.shapeType;
	const halfExtents = state.halfExtents;
	const bodyCount = state.bodyCount;
	const gx = state.gx;
	const gy = state.gy;
	const gz = state.gz;
	const groundY = state.groundY;
	const hasGround = state.hasGround;
	const dt = state.dt;
	const substeps = state.substeps;

	if ( bodyCount <= 0 || substeps <= 0 || ! Number.isFinite( dt ) || dt <= 0 ) return;

	const dtSub = dt / substeps;
	if ( dtSub <= 1e-8 ) return;

	const linDamp = 1 / ( 1 + RIGID_LINEAR_DAMPING * dtSub );
	const angDamp = 1 / ( 1 + RIGID_ANGULAR_DAMPING * dtSub );

	for ( let step = 0; step < substeps; step ++ ) {

		// 1. Gravity, damping, linear & quaternion angular integration
		for ( let i = 0; i < bodyCount; i ++ ) {

			if ( invMass[ i ] <= 0 ) continue;

			const o = i * 3;
			const q = i * 4;

			const vx = ( vel[ o ] + gx * dtSub ) * linDamp;
			const vy = ( vel[ o + 1 ] + gy * dtSub ) * linDamp;
			const vz = ( vel[ o + 2 ] + gz * dtSub ) * linDamp;
			vel[ o ] = vx;
			vel[ o + 1 ] = vy;
			vel[ o + 2 ] = vz;

			const wx = angVel[ o ] * angDamp;
			const wy = angVel[ o + 1 ] * angDamp;
			const wz = angVel[ o + 2 ] * angDamp;
			angVel[ o ] = wx;
			angVel[ o + 1 ] = wy;
			angVel[ o + 2 ] = wz;

			pos[ o ] += vx * dtSub;
			pos[ o + 1 ] += vy * dtSub;
			pos[ o + 2 ] += vz * dtSub;

			const qx = quat[ q ];
			const qy = quat[ q + 1 ];
			const qz = quat[ q + 2 ];
			const qw = quat[ q + 3 ];
			const halfDt = 0.5 * dtSub;
			const nqx = qx + halfDt * ( wx * qw + wy * qz - wz * qy );
			const nqy = qy + halfDt * ( - wx * qz + wy * qw + wz * qx );
			const nqz = qz + halfDt * ( wx * qy - wy * qx + wz * qw );
			const nqw = qw + halfDt * ( - wx * qx - wy * qy - wz * qz );
			const qLen = Math.sqrt( nqx * nqx + nqy * nqy + nqz * nqz + nqw * nqw );

			if ( qLen > 1e-8 ) {

				const invQ = 1 / qLen;
				quat[ q ] = nqx * invQ;
				quat[ q + 1 ] = nqy * invQ;
				quat[ q + 2 ] = nqz * invQ;
				quat[ q + 3 ] = nqw * invQ;

			} else {

				quat[ q ] = 0;
				quat[ q + 1 ] = 0;
				quat[ q + 2 ] = 0;
				quat[ q + 3 ] = 1;

			}

		}

		// 2. Pair collisions (sphere-sphere, sphere-AABB, AABB-AABB)
		for ( let i = 0; i < bodyCount; i ++ ) {

			const imI = invMass[ i ];
			const oi = i * 3;
			const qi = i * 4;
			const shapeI = shapeType[ i ];

			if ( shapeI === 1 ) {

				_quatToMat3( quat[ qi ], quat[ qi + 1 ], quat[ qi + 2 ], quat[ qi + 3 ], _rotI );
				_boxWorldAABBHalfExtents( _rotI, halfExtents[ oi ], halfExtents[ oi + 1 ], halfExtents[ oi + 2 ], _hI );

			} else {

				_rotI.set( _identityMat3 );
				_hI[ 0 ] = halfExtents[ oi ];
				_hI[ 1 ] = halfExtents[ oi ];
				_hI[ 2 ] = halfExtents[ oi ];

			}

			for ( let j = i + 1; j < bodyCount; j ++ ) {

				const imJ = invMass[ j ];
				if ( imI <= 0 && imJ <= 0 ) continue;

				const oj = j * 3;
				const qj = j * 4;
				const shapeJ = shapeType[ j ];

				if ( shapeI === 0 && shapeJ === 0 ) {

					// Sphere vs Sphere
					const dx = pos[ oj ] - pos[ oi ];
					const dy = pos[ oj + 1 ] - pos[ oi + 1 ];
					const dz = pos[ oj + 2 ] - pos[ oi + 2 ];
					const rI = halfExtents[ oi ];
					const rJ = halfExtents[ oj ];
					const rSum = rI + rJ;
					const distSq = dx * dx + dy * dy + dz * dz;

					if ( distSq < rSum * rSum ) {

						let nx = 0;
						let ny = 1;
						let nz = 0;
						let pen = rSum;

						if ( distSq > 1e-12 ) {

							const dist = Math.sqrt( distSq );
							const invD = 1 / dist;
							nx = dx * invD;
							ny = dy * invD;
							nz = dz * invD;
							pen = rSum - dist;

						}

						const cDist = rI - 0.5 * pen;
						_jsResolveRigidPairContact(
							i, j, nx, ny, nz, pen,
							pos[ oi ] + nx * cDist,
							pos[ oi + 1 ] + ny * cDist,
							pos[ oi + 2 ] + nz * cDist,
							pos, vel, quat, angVel, invMass, restitution, friction, shapeType, halfExtents
						);

					}

				} else if ( shapeI === 0 && shapeJ === 1 ) {

					// Sphere i vs Box j
					_quatToMat3( quat[ qj ], quat[ qj + 1 ], quat[ qj + 2 ], quat[ qj + 3 ], _rotJ );
					_boxWorldAABBHalfExtents( _rotJ, halfExtents[ oj ], halfExtents[ oj + 1 ], halfExtents[ oj + 2 ], _hJ );

					if ( _detectSphereBoxContact(
						pos[ oi ], pos[ oi + 1 ], pos[ oi + 2 ], halfExtents[ oi ],
						pos[ oj ], pos[ oj + 1 ], pos[ oj + 2 ], _hJ[ 0 ], _hJ[ 1 ], _hJ[ 2 ],
						_contactOut
					) ) {

						_jsResolveRigidPairContact(
							i, j,
							- _contactOut[ 0 ], - _contactOut[ 1 ], - _contactOut[ 2 ],
							_contactOut[ 3 ],
							_contactOut[ 4 ], _contactOut[ 5 ], _contactOut[ 6 ],
							pos, vel, quat, angVel, invMass, restitution, friction, shapeType, halfExtents
						);

					}

				} else if ( shapeI === 1 && shapeJ === 0 ) {

					// Box i vs Sphere j
					if ( _detectSphereBoxContact(
						pos[ oj ], pos[ oj + 1 ], pos[ oj + 2 ], halfExtents[ oj ],
						pos[ oi ], pos[ oi + 1 ], pos[ oi + 2 ], _hI[ 0 ], _hI[ 1 ], _hI[ 2 ],
						_contactOut
					) ) {

						_jsResolveRigidPairContact(
							i, j,
							_contactOut[ 0 ], _contactOut[ 1 ], _contactOut[ 2 ],
							_contactOut[ 3 ],
							_contactOut[ 4 ], _contactOut[ 5 ], _contactOut[ 6 ],
							pos, vel, quat, angVel, invMass, restitution, friction, shapeType, halfExtents
						);

					}

				} else {

					// Box i vs Box j (AABB-AABB)
					_quatToMat3( quat[ qj ], quat[ qj + 1 ], quat[ qj + 2 ], quat[ qj + 3 ], _rotJ );
					_boxWorldAABBHalfExtents( _rotJ, halfExtents[ oj ], halfExtents[ oj + 1 ], halfExtents[ oj + 2 ], _hJ );

					const dx = pos[ oj ] - pos[ oi ];
					const dy = pos[ oj + 1 ] - pos[ oi + 1 ];
					const dz = pos[ oj + 2 ] - pos[ oi + 2 ];
					const ox = ( _hI[ 0 ] + _hJ[ 0 ] ) - Math.abs( dx );
					const oy = ( _hI[ 1 ] + _hJ[ 1 ] ) - Math.abs( dy );
					const oz = ( _hI[ 2 ] + _hJ[ 2 ] ) - Math.abs( dz );

					if ( ox > 0 && oy > 0 && oz > 0 ) {

						let nx = 0;
						let ny = 0;
						let nz = 0;
						let pen = 0;

						if ( ox <= oy && ox <= oz ) {

							nx = dx >= 0 ? 1 : - 1;
							pen = ox;

						} else if ( oy <= oz ) {

							ny = dy >= 0 ? 1 : - 1;
							pen = oy;

						} else {

							nz = dz >= 0 ? 1 : - 1;
							pen = oz;

						}

						const cpx = 0.5 * ( Math.max( pos[ oi ] - _hI[ 0 ], pos[ oj ] - _hJ[ 0 ] ) + Math.min( pos[ oi ] + _hI[ 0 ], pos[ oj ] + _hJ[ 0 ] ) );
						const cpy = 0.5 * ( Math.max( pos[ oi + 1 ] - _hI[ 1 ], pos[ oj + 1 ] - _hJ[ 1 ] ) + Math.min( pos[ oi + 1 ] + _hI[ 1 ], pos[ oj + 1 ] + _hJ[ 1 ] ) );
						const cpz = 0.5 * ( Math.max( pos[ oi + 2 ] - _hI[ 2 ], pos[ oj + 2 ] - _hJ[ 2 ] ) + Math.min( pos[ oi + 2 ] + _hI[ 2 ], pos[ oj + 2 ] + _hJ[ 2 ] ) );

						_jsResolveRigidPairContact(
							i, j, nx, ny, nz, pen, cpx, cpy, cpz,
							pos, vel, quat, angVel, invMass, restitution, friction, shapeType, halfExtents
						);

					}

				}

			}

		}

		// 3. Ground plane collisions (bounce restitution, Coulomb friction, rolling angular coupling)
		if ( hasGround ) {

			for ( let i = 0; i < bodyCount; i ++ ) {

				const im = invMass[ i ];
				if ( im <= 0 ) continue;

				const o = i * 3;
				const q = i * 4;
				const mu = Math.max( 0, friction[ i ] );

				if ( shapeType[ i ] === 0 ) {

					const r = Math.max( 1e-4, halfExtents[ o ] );
					const bottom = pos[ o + 1 ] - r;

					if ( bottom < groundY ) {

						pos[ o + 1 ] = groundY + r;

						const vn = vel[ o + 1 ];
						let jN = 0;

						if ( vn < 0 ) {

							const e = - vn < RESTITUTION_VEL_THRESHOLD ? 0 : Math.max( 0, Math.min( 1, restitution[ i ] ) );
							jN = - ( 1 + e ) * vn / im;
							vel[ o + 1 ] += jN * im;

						}

						const vcx = vel[ o ] + angVel[ o + 2 ] * r;
						const vcz = vel[ o + 2 ] - angVel[ o ] * r;
						const vtLen = Math.sqrt( vcx * vcx + vcz * vcz );
						const jNEff = Math.max( jN, Math.max( 0, - gy ) * dtSub / im );

						if ( mu > 0 && vtLen > 1e-6 && jNEff > 0 ) {

							const invVt = 1 / vtLen;
							const tx = vcx * invVt;
							const tz = vcz * invVt;
							const invI = ( 2.5 * im ) / ( r * r );
							const kT = im + r * r * invI;
							const maxJt = mu * jNEff;
							let jT = - vtLen / kT;
							if ( jT < - maxJt ) jT = - maxJt;
							else if ( jT > maxJt ) jT = maxJt;
							const jtx = jT * tx;
							const jtz = jT * tz;

							vel[ o ] += jtx * im;
							vel[ o + 2 ] += jtz * im;
							angVel[ o ] += ( - r * jtz ) * invI;
							angVel[ o + 2 ] += ( r * jtx ) * invI;

						}

						if ( mu > 0 ) {

							const rollDamp = 1 / ( 1 + 0.35 * mu * dtSub );
							angVel[ o ] *= rollDamp;
							angVel[ o + 1 ] *= rollDamp;
							angVel[ o + 2 ] *= rollDamp;

						}

					}

				} else {

					// Rotated 3D box vs ground y = groundY
					const hx = Math.max( 1e-4, halfExtents[ o ] );
					const hy = Math.max( 1e-4, halfExtents[ o + 1 ] );
					const hz = Math.max( 1e-4, halfExtents[ o + 2 ] );
					_quatToMat3( quat[ q ], quat[ q + 1 ], quat[ q + 2 ], quat[ q + 3 ], _rotI );

					const axx = _rotI[ 0 ] * hx;
					const axy = _rotI[ 3 ] * hx;
					const axz = _rotI[ 6 ] * hx;
					const ayx = _rotI[ 1 ] * hy;
					const ayy = _rotI[ 4 ] * hy;
					const ayz = _rotI[ 7 ] * hy;
					const azx = _rotI[ 2 ] * hz;
					const azy = _rotI[ 5 ] * hz;
					const azz = _rotI[ 8 ] * hz;

					const px = pos[ o ];
					const py = pos[ o + 1 ];
					const pz = pos[ o + 2 ];

					let minY = Infinity;
					let idx = 0;

					for ( let sx = - 1; sx <= 1; sx += 2 ) {

						for ( let sy = - 1; sy <= 1; sy += 2 ) {

							for ( let sz = - 1; sz <= 1; sz += 2 ) {

								const cx = px + sx * axx + sy * ayx + sz * azx;
								const cy = py + sx * axy + sy * ayy + sz * azy;
								const cz = pz + sx * axz + sy * ayz + sz * azz;
								_cornersX[ idx ] = cx;
								_cornersY[ idx ] = cy;
								_cornersZ[ idx ] = cz;
								if ( cy < minY ) minY = cy;
								idx ++;

							}

						}

					}

					if ( minY < groundY ) {

						const pen = groundY - minY;
						pos[ o + 1 ] += pen;

						let sumX = 0;
						let sumY = 0;
						let sumZ = 0;
						let count = 0;

						for ( let k = 0; k < 8; k ++ ) {

							if ( _cornersY[ k ] <= groundY + 1e-3 ) {

								sumX += _cornersX[ k ];
								sumY += _cornersY[ k ] + pen;
								sumZ += _cornersZ[ k ];
								count ++;

							}

						}

						const invC = count > 0 ? 1 / count : 1;
						const rx = sumX * invC - pos[ o ];
						const ry = sumY * invC - pos[ o + 1 ];
						const rz = sumZ * invC - pos[ o + 2 ];

						_bodyLocalInvInertia( 1, hx, hy, hz, im, _invII );
						const wx = angVel[ o ];
						const wy = angVel[ o + 1 ];
						const wz = angVel[ o + 2 ];
						const vcx = vel[ o ] + ( wy * rz - wz * ry );
						const vcy = vel[ o + 1 ] + ( wz * rx - wx * rz );
						const vcz = vel[ o + 2 ] + ( wx * ry - wy * rx );

						let jN = 0;

						if ( vcy < 0 ) {

							// r x (0, 1, 0) = (-rz, 0, rx)
							const irnX = _mulWorldInvInertiaX( 1, _invII, _rotI, - rz, 0, rx );
							const irnZ = _mulWorldInvInertiaZ( 1, _invII, _rotI, - rz, 0, rx );
							// ((irn) x r).y = irnZ * rx - irnX * rz
							const kN = im + ( irnZ * rx - irnX * rz );

							if ( kN > 1e-12 ) {

								const e = - vcy < RESTITUTION_VEL_THRESHOLD ? 0 : Math.max( 0, Math.min( 1, restitution[ i ] ) );
								jN = - ( 1 + e ) * vcy / kN;
								vel[ o + 1 ] += jN * im;
								const tauNx = - rz * jN;
								const tauNz = rx * jN;
								angVel[ o ] += _mulWorldInvInertiaX( 1, _invII, _rotI, tauNx, 0, tauNz );
								angVel[ o + 1 ] += _mulWorldInvInertiaY( 1, _invII, _rotI, tauNx, 0, tauNz );
								angVel[ o + 2 ] += _mulWorldInvInertiaZ( 1, _invII, _rotI, tauNx, 0, tauNz );

							}

						}

						const vtLen = Math.sqrt( vcx * vcx + vcz * vcz );
						const jNEff = Math.max( jN, Math.max( 0, - gy ) * dtSub / im );

						if ( mu > 0 && vtLen > 1e-6 && jNEff > 0 ) {

							const invVt = 1 / vtLen;
							const tx = vcx * invVt;
							const tz = vcz * invVt;
							// r x (tx, 0, tz) = (ry * tz, rz * tx - rx * tz, -ry * tx)
							const rxtX = ry * tz;
							const rxtY = rz * tx - rx * tz;
							const rxtZ = - ry * tx;
							const irtX = _mulWorldInvInertiaX( 1, _invII, _rotI, rxtX, rxtY, rxtZ );
							const irtY = _mulWorldInvInertiaY( 1, _invII, _rotI, rxtX, rxtY, rxtZ );
							const irtZ = _mulWorldInvInertiaZ( 1, _invII, _rotI, rxtX, rxtY, rxtZ );
							const angTx = irtY * rz - irtZ * ry;
							const angTz = irtX * ry - irtY * rx;
							const kT = im + angTx * tx + angTz * tz;

							if ( kT > 1e-12 ) {

								const maxJt = mu * jNEff;
								let jT = - vtLen / kT;
								if ( jT < - maxJt ) jT = - maxJt;
								else if ( jT > maxJt ) jT = maxJt;
								const jtx = jT * tx;
								const jtz = jT * tz;
								vel[ o ] += jtx * im;
								vel[ o + 2 ] += jtz * im;
								const tauTx = ry * jtz;
								const tauTy = rz * jtx - rx * jtz;
								const tauTz = - ry * jtx;
								angVel[ o ] += _mulWorldInvInertiaX( 1, _invII, _rotI, tauTx, tauTy, tauTz );
								angVel[ o + 1 ] += _mulWorldInvInertiaY( 1, _invII, _rotI, tauTx, tauTy, tauTz );
								angVel[ o + 2 ] += _mulWorldInvInertiaZ( 1, _invII, _rotI, tauTx, tauTy, tauTz );

							}

						}

						if ( count >= 2 ) {

							const stab = 1 / ( 1 + 4.0 * dtSub );
							angVel[ o ] *= stab;
							angVel[ o + 1 ] *= stab;
							angVel[ o + 2 ] *= stab;

						}

					}

				}

			}

		}

	}

}

// ---------------------------------------------------------------------------
// Raw WASM linear-memory marshaling helpers (for Option B raw exports bridges)
// ---------------------------------------------------------------------------

function _rawWasmAlloc( exp, byteLength ) {

	const size = Math.max( 8, byteLength );
	const ptr = exp.wasm_alloc( size );
	if ( ! ptr ) throw new Error( `PhysicsWorld: Failed to allocate ${ size } bytes in WASM linear memory.` );
	return ptr;

}

function _rawWasmDealloc( exp, ptr, byteLength ) {

	if ( ptr ) exp.wasm_dealloc( ptr, Math.max( 8, byteLength ) );

}

function _rawWasmStepCloth( exp, state ) {

	const n = state.particleCount;
	const m = state.distCount;
	const b = state.bendCount;
	const s = state.sphereCount;
	const c = state.capsuleCount;
	const k = state.boxCount;

	const posBytes = n * 3 * 4;
	const imBytes = n * 4;
	const distIdxBytes = m * 2 * 4;
	const distF32Bytes = m * 4;
	const bendIdxBytes = b * 2 * 4;
	const bendF32Bytes = b * 4;
	const sphBytes = s * 4 * 4;
	const capBytes = c * 7 * 4;
	const boxBytes = k * 6 * 4;

	const pPos = _rawWasmAlloc( exp, posBytes );
	const pPrev = _rawWasmAlloc( exp, posBytes );
	const pVel = _rawWasmAlloc( exp, posBytes );
	const pIm = _rawWasmAlloc( exp, imBytes );
	const pDistIdx = m > 0 ? _rawWasmAlloc( exp, distIdxBytes ) : 0;
	const pDistRest = m > 0 ? _rawWasmAlloc( exp, distF32Bytes ) : 0;
	const pDistComp = m > 0 ? _rawWasmAlloc( exp, distF32Bytes ) : 0;
	const pBendIdx = b > 0 ? _rawWasmAlloc( exp, bendIdxBytes ) : 0;
	const pBendRest = b > 0 ? _rawWasmAlloc( exp, bendF32Bytes ) : 0;
	const pSph = s > 0 ? _rawWasmAlloc( exp, sphBytes ) : 0;
	const pCap = c > 0 ? _rawWasmAlloc( exp, capBytes ) : 0;
	const pBox = k > 0 ? _rawWasmAlloc( exp, boxBytes ) : 0;

	try {

		const buf = exp.memory.buffer;
		new Float32Array( buf, pPos, n * 3 ).set( state.positions.subarray( 0, n * 3 ) );
		new Float32Array( buf, pPrev, n * 3 ).set( state.prevPositions.subarray( 0, n * 3 ) );
		new Float32Array( buf, pVel, n * 3 ).set( state.velocities.subarray( 0, n * 3 ) );
		new Float32Array( buf, pIm, n ).set( state.invMasses.subarray( 0, n ) );

		if ( m > 0 ) {

			new Uint32Array( buf, pDistIdx, m * 2 ).set( state.distIdx.subarray( 0, m * 2 ) );
			new Float32Array( buf, pDistRest, m ).set( state.distRest.subarray( 0, m ) );
			new Float32Array( buf, pDistComp, m ).set( state.distCompliance.subarray( 0, m ) );

		}

		if ( b > 0 ) {

			new Uint32Array( buf, pBendIdx, b * 2 ).set( state.bendIdx.subarray( 0, b * 2 ) );
			new Float32Array( buf, pBendRest, b ).set( state.bendRest.subarray( 0, b ) );

		}

		if ( s > 0 ) new Float32Array( buf, pSph, s * 4 ).set( state.spheres.subarray( 0, s * 4 ) );
		if ( c > 0 ) new Float32Array( buf, pCap, c * 7 ).set( state.capsules.subarray( 0, c * 7 ) );
		if ( k > 0 ) new Float32Array( buf, pBox, k * 6 ).set( state.boxes.subarray( 0, k * 6 ) );

		exp.xpbd_step_cloth(
			pPos, pPrev, pVel, pIm, n,
			pDistIdx, pDistRest, pDistComp, m,
			pBendIdx, pBendRest, b, state.bendCompliance,
			pSph, s, pCap, c, pBox, k,
			state.groundY, state.hasGround ? 1 : 0,
			state.gx, state.gy, state.gz,
			state.windX, state.windY, state.windZ, state.windTurb,
			state.simTime, state.drag, state.friction,
			state.dt, state.substeps
		);

		const outBuf = exp.memory.buffer;
		state.positions.set( new Float32Array( outBuf, pPos, n * 3 ) );
		state.prevPositions.set( new Float32Array( outBuf, pPrev, n * 3 ) );
		state.velocities.set( new Float32Array( outBuf, pVel, n * 3 ) );
		return true;

	} finally {

		if ( pBox ) _rawWasmDealloc( exp, pBox, boxBytes );
		if ( pCap ) _rawWasmDealloc( exp, pCap, capBytes );
		if ( pSph ) _rawWasmDealloc( exp, pSph, sphBytes );
		if ( pBendRest ) _rawWasmDealloc( exp, pBendRest, bendF32Bytes );
		if ( pBendIdx ) _rawWasmDealloc( exp, pBendIdx, bendIdxBytes );
		if ( pDistComp ) _rawWasmDealloc( exp, pDistComp, distF32Bytes );
		if ( pDistRest ) _rawWasmDealloc( exp, pDistRest, distF32Bytes );
		if ( pDistIdx ) _rawWasmDealloc( exp, pDistIdx, distIdxBytes );
		_rawWasmDealloc( exp, pIm, imBytes );
		_rawWasmDealloc( exp, pVel, posBytes );
		_rawWasmDealloc( exp, pPrev, posBytes );
		_rawWasmDealloc( exp, pPos, posBytes );

	}

}

function _rawWasmStepRigidBodies( exp, state ) {

	const n = state.bodyCount;
	const vec3Bytes = n * 3 * 4;
	const quatBytes = n * 4 * 4;
	const scalarBytes = n * 4;

	const pPos = _rawWasmAlloc( exp, vec3Bytes );
	const pVel = _rawWasmAlloc( exp, vec3Bytes );
	const pQuat = _rawWasmAlloc( exp, quatBytes );
	const pAngVel = _rawWasmAlloc( exp, vec3Bytes );
	const pIm = _rawWasmAlloc( exp, scalarBytes );
	const pRest = _rawWasmAlloc( exp, scalarBytes );
	const pFric = _rawWasmAlloc( exp, scalarBytes );
	const pShape = _rawWasmAlloc( exp, scalarBytes );
	const pHalf = _rawWasmAlloc( exp, vec3Bytes );

	try {

		const buf = exp.memory.buffer;
		new Float32Array( buf, pPos, n * 3 ).set( state.pos.subarray( 0, n * 3 ) );
		new Float32Array( buf, pVel, n * 3 ).set( state.vel.subarray( 0, n * 3 ) );
		new Float32Array( buf, pQuat, n * 4 ).set( state.quat.subarray( 0, n * 4 ) );
		new Float32Array( buf, pAngVel, n * 3 ).set( state.angVel.subarray( 0, n * 3 ) );
		new Float32Array( buf, pIm, n ).set( state.invMass.subarray( 0, n ) );
		new Float32Array( buf, pRest, n ).set( state.restitution.subarray( 0, n ) );
		new Float32Array( buf, pFric, n ).set( state.friction.subarray( 0, n ) );
		new Uint32Array( buf, pShape, n ).set( state.shapeType.subarray( 0, n ) );
		new Float32Array( buf, pHalf, n * 3 ).set( state.halfExtents.subarray( 0, n * 3 ) );

		exp.xpbd_step_rigid_bodies(
			pPos, pVel, pQuat, pAngVel,
			pIm, pRest, pFric, pShape, pHalf, n,
			state.gx, state.gy, state.gz,
			state.groundY, state.hasGround ? 1 : 0,
			state.dt, state.substeps
		);

		const outBuf = exp.memory.buffer;
		state.pos.set( new Float32Array( outBuf, pPos, n * 3 ) );
		state.vel.set( new Float32Array( outBuf, pVel, n * 3 ) );
		state.quat.set( new Float32Array( outBuf, pQuat, n * 4 ) );
		state.angVel.set( new Float32Array( outBuf, pAngVel, n * 3 ) );
		return true;

	} finally {

		_rawWasmDealloc( exp, pHalf, vec3Bytes );
		_rawWasmDealloc( exp, pShape, scalarBytes );
		_rawWasmDealloc( exp, pFric, scalarBytes );
		_rawWasmDealloc( exp, pRest, scalarBytes );
		_rawWasmDealloc( exp, pIm, scalarBytes );
		_rawWasmDealloc( exp, pAngVel, vec3Bytes );
		_rawWasmDealloc( exp, pQuat, quatBytes );
		_rawWasmDealloc( exp, pVel, vec3Bytes );
		_rawWasmDealloc( exp, pPos, vec3Bytes );

	}

}

function _dispatchClothStep( state ) {

	if ( _wasmBridge !== null ) {

		if ( typeof _wasmBridge.stepCloth === 'function' ) {

			if ( _wasmBridge.stepCloth( state ) === true ) return;

		} else if (
			typeof _wasmBridge.xpbd_step_cloth === 'function'
			&& _wasmBridge.memory
			&& typeof _wasmBridge.wasm_alloc === 'function'
			&& typeof _wasmBridge.wasm_dealloc === 'function'
		) {

			if ( _rawWasmStepCloth( _wasmBridge, state ) === true ) return;

		}

	}

	_jsXpbdStepCloth( state );

}

function _dispatchRigidStep( state ) {

	if ( _wasmBridge !== null ) {

		if ( typeof _wasmBridge.stepRigidBodies === 'function' ) {

			if ( _wasmBridge.stepRigidBodies( state ) === true ) return;

		} else if (
			typeof _wasmBridge.xpbd_step_rigid_bodies === 'function'
			&& _wasmBridge.memory
			&& typeof _wasmBridge.wasm_alloc === 'function'
			&& typeof _wasmBridge.wasm_dealloc === 'function'
		) {

			if ( _rawWasmStepRigidBodies( _wasmBridge, state ) === true ) return;

		}

	}

	_jsXpbdStepRigidBodies( state );

}

// ---------------------------------------------------------------------------
// ClothBody
// ---------------------------------------------------------------------------

/**
 * XPBD Cloth / Cape / Curtain / Flag body with structural, shear, and bending constraints,
 * vertex/edge/object pinning, deterministic wind turbulence, and zero-allocation geometry sync.
 */
class ClothBody {

	/**
	 * Constructs a new XPBD cloth body.
	 *
	 * @param {Object} [options={}] - Cloth configuration.
	 * @param {number} [options.width=2] - Width of the generated `PlaneGeometry`.
	 * @param {number} [options.height=2] - Height of the generated `PlaneGeometry`.
	 * @param {number} [options.segmentsX=16] - Horizontal subdivisions of the generated `PlaneGeometry`.
	 * @param {number} [options.segmentsY=16] - Vertical subdivisions of the generated `PlaneGeometry`.
	 * @param {Array<number>|Vector3} [options.position=[0,3,0]] - Initial world center position (for generated cloth).
	 * @param {Array<number>|Euler} [options.rotation=[0,0,0]] - Initial Euler rotation (for generated cloth).
	 * @param {number} [options.mass=1.0] - Total cloth mass in kg.
	 * @param {number} [options.stretchCompliance=0.0001] - XPBD structural stretch compliance (`0` = inextensible).
	 * @param {number} [options.shearCompliance=0.002] - XPBD diagonal shear compliance.
	 * @param {number} [options.bendCompliance=0.5] - XPBD 2-hop / dihedral bending compliance.
	 * @param {number} [options.drag=0.15] - Aerodynamic damping factor.
	 * @param {number} [options.friction=0.35] - Coulomb surface collision friction.
	 * @param {Object} [options.wind] - Initial wind `{ direction, strength, turbulence }`.
	 * @param {?Object} [options.material=null] - Optional custom Three.js material.
	 * @param {?Object} [options.mesh=null] - Optional existing Three.js `Mesh` to wrap instead of generating a plane.
	 */
	constructor( options = {} ) {

		this.isClothBody = true;
		this.mass = ( typeof options.mass === 'number' && Number.isFinite( options.mass ) && options.mass > 0 ) ? options.mass : 1.0;
		this.stretchCompliance = ( typeof options.stretchCompliance === 'number' && Number.isFinite( options.stretchCompliance ) ) ? Math.max( 0, options.stretchCompliance ) : 0.0001;
		this.shearCompliance = ( typeof options.shearCompliance === 'number' && Number.isFinite( options.shearCompliance ) ) ? Math.max( 0, options.shearCompliance ) : 0.002;
		this.bendCompliance = ( typeof options.bendCompliance === 'number' && Number.isFinite( options.bendCompliance ) ) ? Math.max( 0, options.bendCompliance ) : 0.5;
		this.drag = ( typeof options.drag === 'number' && Number.isFinite( options.drag ) ) ? Math.max( 0, options.drag ) : 0.15;
		this.friction = ( typeof options.friction === 'number' && Number.isFinite( options.friction ) ) ? Math.max( 0, options.friction ) : 0.35;

		this.windDirection = new Vector3( 1, 0, 0 );
		this.windStrength = 0;
		this.windTurbulence = 0;
		this._windX = 0;
		this._windY = 0;
		this._windZ = 0;

		this._pinnedAttachments = [];
		this._ownsGeometry = false;
		this._ownsMaterial = false;
		this._disposed = false;
		this._isGrid = false;
		this.segmentsX = 0;
		this.segmentsY = 0;

		if ( options.mesh ) {

			this.mesh = options.mesh;
			this.geometry = options.mesh.geometry;
			this.mesh.updateMatrixWorld( true );

			const welded = _weldGeometryToParticles( this.geometry, this.mesh.matrixWorld );
			this.particleCount = welded.particleCount;
			this.positions = welded.particlePositions;
			this._vertexToParticle = welded.vertexToParticle;
			this._triangles = welded.triangles;

			const { edges, bendEdges } = _extractMeshEdgesAndBends( this._triangles );
			this._buildConstraintsFromLists( edges, bendEdges, null );

		} else {

			const width = ( typeof options.width === 'number' && Number.isFinite( options.width ) && options.width > 0 ) ? options.width : 2;
			const height = ( typeof options.height === 'number' && Number.isFinite( options.height ) && options.height > 0 ) ? options.height : 2;
			const segX = Math.max( 1, Math.floor( Number.isFinite( options.segmentsX ) ? options.segmentsX : 16 ) );
			const segY = Math.max( 1, Math.floor( Number.isFinite( options.segmentsY ) ? options.segmentsY : 16 ) );

			this._isGrid = true;
			this.segmentsX = segX;
			this.segmentsY = segY;

			const geometry = new PlaneGeometry( width, height, segX, segY );
			this._ownsGeometry = true;

			const posVec = _readVec3( options.position, 0, 3, 0, _v1 );

			if ( Array.isArray( options.rotation ) ) {

				_e1.set(
					Number.isFinite( options.rotation[ 0 ] ) ? options.rotation[ 0 ] : 0,
					Number.isFinite( options.rotation[ 1 ] ) ? options.rotation[ 1 ] : 0,
					Number.isFinite( options.rotation[ 2 ] ) ? options.rotation[ 2 ] : 0
				);

			} else if ( options.rotation && typeof options.rotation === 'object' ) {

				_e1.set(
					Number.isFinite( options.rotation.x ) ? options.rotation.x : 0,
					Number.isFinite( options.rotation.y ) ? options.rotation.y : 0,
					Number.isFinite( options.rotation.z ) ? options.rotation.z : 0
				);

			} else {

				_e1.set( 0, 0, 0 );

			}

			_q1.setFromEuler( _e1 );
			_m1.compose( posVec, _q1, _v2.set( 1, 1, 1 ) );

			const posAttr = geometry.getAttribute( 'position' );
			const vCount = posAttr.count;
			this.particleCount = vCount;
			this.positions = new Float32Array( vCount * 3 );
			this._vertexToParticle = new Uint32Array( vCount );

			for ( let i = 0; i < vCount; i ++ ) {

				_v1.fromBufferAttribute( posAttr, i ).applyMatrix4( _m1 );
				const o = i * 3;
				this.positions[ o ] = _v1.x;
				this.positions[ o + 1 ] = _v1.y;
				this.positions[ o + 2 ] = _v1.z;
				posAttr.setXYZ( i, _v1.x, _v1.y, _v1.z );
				this._vertexToParticle[ i ] = i;

			}

			const idxArr = geometry.getIndex().array;
			this._triangles = new Uint32Array( idxArr.length );
			this._triangles.set( idxArr );

			const material = options.material || new MeshStandardMaterial( {
				color: 0xd9463e,
				roughness: 0.75,
				metalness: 0.05,
				side: DoubleSide
			} );
			this._ownsMaterial = ! options.material;

			this.geometry = geometry;
			this.mesh = new Mesh( geometry, material );
			this.mesh.name = options.name || 'ClothBody';
			this._buildGridConstraints( segX, segY );

		}

		const posAttr = this.geometry.getAttribute( 'position' );
		if ( posAttr ) posAttr.setUsage( DynamicDrawUsage );
		const normAttr = this.geometry.getAttribute( 'normal' );
		if ( normAttr ) normAttr.setUsage( DynamicDrawUsage );

		this.prevPositions = new Float32Array( this.positions );
		this.velocities = new Float32Array( this.particleCount * 3 );
		this.invMasses = new Float32Array( this.particleCount );
		this._defaultInvMass = this.particleCount / this.mass;
		this.invMasses.fill( this._defaultInvMass );
		this._particleNormals = new Float32Array( this.particleCount * 3 );

		if ( options.wind ) {

			this.setWind( options.wind );

		}

		this.syncGeometry();

	}

	_buildGridConstraints( segX, segY ) {

		const cols = segX + 1;
		const rows = segY + 1;
		const distPairs = [];
		const distComps = [];
		const bendPairs = [];

		// Structural edges
		for ( let iy = 0; iy < rows; iy ++ ) {

			for ( let ix = 0; ix < cols; ix ++ ) {

				const idx = iy * cols + ix;

				if ( ix < segX ) {

					distPairs.push( idx, idx + 1 );
					distComps.push( this.stretchCompliance );

				}

				if ( iy < segY ) {

					distPairs.push( idx, idx + cols );
					distComps.push( this.stretchCompliance );

				}

			}

		}

		// Shear diagonal edges
		for ( let iy = 0; iy < segY; iy ++ ) {

			for ( let ix = 0; ix < segX; ix ++ ) {

				const a = iy * cols + ix;
				const b = a + 1;
				const c = a + cols;
				const d = c + 1;
				distPairs.push( a, d, b, c );
				distComps.push( this.shearCompliance, this.shearCompliance );

			}

		}

		// 2-hop isometric bending edges
		for ( let iy = 0; iy < rows; iy ++ ) {

			for ( let ix = 0; ix < cols; ix ++ ) {

				const idx = iy * cols + ix;

				if ( ix + 2 < cols ) {

					bendPairs.push( idx, idx + 2 );

				}

				if ( iy + 2 < rows ) {

					bendPairs.push( idx, idx + cols * 2 );

				}

			}

		}

		this._buildConstraintsFromLists( distPairs, bendPairs, distComps );

	}

	_buildConstraintsFromLists( distPairs, bendPairs, explicitComps ) {

		const distCount = distPairs.length / 2;
		const bendCount = bendPairs.length / 2;
		const pos = this.positions;

		this.distCount = distCount;
		this.distIdx = new Uint32Array( distPairs );
		this.distRest = new Float32Array( distCount );
		this.distCompliance = new Float32Array( distCount );

		for ( let c = 0; c < distCount; c ++ ) {

			const o1 = this.distIdx[ c * 2 ] * 3;
			const o2 = this.distIdx[ c * 2 + 1 ] * 3;
			const dx = pos[ o1 ] - pos[ o2 ];
			const dy = pos[ o1 + 1 ] - pos[ o2 + 1 ];
			const dz = pos[ o1 + 2 ] - pos[ o2 + 2 ];
			this.distRest[ c ] = Math.sqrt( dx * dx + dy * dy + dz * dz );
			this.distCompliance[ c ] = explicitComps ? explicitComps[ c ] : this.stretchCompliance;

		}

		this.bendCount = bendCount;
		this.bendIdx = new Uint32Array( bendPairs );
		this.bendRest = new Float32Array( bendCount );

		for ( let b = 0; b < bendCount; b ++ ) {

			const o1 = this.bendIdx[ b * 2 ] * 3;
			const o2 = this.bendIdx[ b * 2 + 1 ] * 3;
			const dx = pos[ o1 ] - pos[ o2 ];
			const dy = pos[ o1 + 1 ] - pos[ o2 + 1 ];
			const dz = pos[ o1 + 2 ] - pos[ o2 + 2 ];
			this.bendRest[ b ] = Math.sqrt( dx * dx + dy * dy + dz * dz );

		}

	}

	/**
	 * Resolves a geometry vertex index (or particle index) to a valid particle index.
	 *
	 * @private
	 * @param {number} idx - Vertex or particle index.
	 * @return {number} Valid particle index or `-1`.
	 */
	_resolveParticleIndex( idx ) {

		if ( idx < 0 || ! Number.isInteger( idx ) ) return - 1;
		if ( idx < this._vertexToParticle.length ) return this._vertexToParticle[ idx ];
		if ( idx < this.particleCount ) return idx;
		return - 1;

	}

	/**
	 * Pins a vertex so it remains immovable (inverse mass = `0`).
	 *
	 * @param {number} idx - Vertex index to pin.
	 * @return {ClothBody} This instance for chaining.
	 */
	pinVertex( idx ) {

		const p = this._resolveParticleIndex( idx );

		if ( p >= 0 ) {

			this.invMasses[ p ] = 0;
			const o = p * 3;
			this.velocities[ o ] = 0;
			this.velocities[ o + 1 ] = 0;
			this.velocities[ o + 2 ] = 0;

		}

		return this;

	}

	/**
	 * Releases a previously pinned vertex back to dynamic simulation.
	 *
	 * @param {number} idx - Vertex index to unpin.
	 * @return {ClothBody} This instance for chaining.
	 */
	unpinVertex( idx ) {

		const p = this._resolveParticleIndex( idx );

		if ( p >= 0 ) {

			this.invMasses[ p ] = this._defaultInvMass;

			for ( let i = this._pinnedAttachments.length - 1; i >= 0; i -- ) {

				if ( this._pinnedAttachments[ i ].particleIdx === p ) {

					this._pinnedAttachments.splice( i, 1 );

				}

			}

		}

		return this;

	}

	/**
	 * Pins an entire edge of the cloth (`'top'`, `'bottom'`, `'left'`, or `'right'`).
	 *
	 * @param {'top'|'bottom'|'left'|'right'} edge - Edge identifier.
	 * @return {ClothBody} This instance for chaining.
	 */
	pinEdge( edge ) {

		if ( this._isGrid ) {

			const cols = this.segmentsX + 1;
			const rows = this.segmentsY + 1;

			if ( edge === 'top' ) {

				for ( let ix = 0; ix < cols; ix ++ ) this.pinVertex( ix );

			} else if ( edge === 'bottom' ) {

				const base = ( rows - 1 ) * cols;
				for ( let ix = 0; ix < cols; ix ++ ) this.pinVertex( base + ix );

			} else if ( edge === 'left' ) {

				for ( let iy = 0; iy < rows; iy ++ ) this.pinVertex( iy * cols );

			} else if ( edge === 'right' ) {

				for ( let iy = 0; iy < rows; iy ++ ) this.pinVertex( iy * cols + ( cols - 1 ) );

			} else {

				throw new Error( `ClothBody.pinEdge: Unknown edge "${ edge }". Expected 'top', 'bottom', 'left', or 'right'.` );

			}

			return this;

		}

		// Arbitrary wrapped mesh: pin extremal vertices along axis
		let minX = Infinity;
		let maxX = - Infinity;
		let minY = Infinity;
		let maxY = - Infinity;

		for ( let i = 0; i < this.particleCount; i ++ ) {

			const x = this.positions[ i * 3 ];
			const y = this.positions[ i * 3 + 1 ];
			if ( x < minX ) minX = x;
			if ( x > maxX ) maxX = x;
			if ( y < minY ) minY = y;
			if ( y > maxY ) maxY = y;

		}

		const eps = 1e-3;

		for ( let i = 0; i < this.particleCount; i ++ ) {

			const x = this.positions[ i * 3 ];
			const y = this.positions[ i * 3 + 1 ];

			if (
				( edge === 'top' && Math.abs( y - maxY ) <= eps )
				|| ( edge === 'bottom' && Math.abs( y - minY ) <= eps )
				|| ( edge === 'left' && Math.abs( x - minX ) <= eps )
				|| ( edge === 'right' && Math.abs( x - maxX ) <= eps )
			) {

				this.invMasses[ i ] = 0;

			}

		}

		return this;

	}

	/**
	 * Pins a cloth vertex directly to an animated Three.js `Object3D` (bone, rig socket, or prop)
	 * at an optional local offset.
	 *
	 * @param {number} vertexIdx - Vertex index to attach.
	 * @param {Object} object3D - Target Three.js `Object3D`.
	 * @param {Array<number>|Vector3} [localOffset=[0,0,0]] - Local offset in `object3D` space.
	 * @return {ClothBody} This instance for chaining.
	 */
	pinToObject( vertexIdx, object3D, localOffset ) {

		const p = this._resolveParticleIndex( vertexIdx );
		if ( p < 0 || ! object3D ) return this;

		this.pinVertex( vertexIdx );
		const offset = _readVec3( localOffset, 0, 0, 0, new Vector3() );

		// Update existing attachment for this particle if present
		for ( let i = 0; i < this._pinnedAttachments.length; i ++ ) {

			if ( this._pinnedAttachments[ i ].particleIdx === p ) {

				this._pinnedAttachments[ i ].object = object3D;
				this._pinnedAttachments[ i ].offset.copy( offset );
				this._syncPinnedAttachments();
				return this;

			}

		}

		this._pinnedAttachments.push( { particleIdx: p, object: object3D, offset } );
		this._syncPinnedAttachments();
		return this;

	}

	/**
	 * Updates world positions of all vertices attached via `pinToObject`.
	 *
	 * @private
	 */
	_syncPinnedAttachments() {

		const attachments = this._pinnedAttachments;
		if ( attachments.length === 0 ) return;

		for ( let i = 0; i < attachments.length; i ++ ) {

			const att = attachments[ i ];
			const obj = att.object;
			if ( typeof obj.updateMatrixWorld === 'function' ) obj.updateMatrixWorld( true );

			_v1.copy( att.offset ).applyMatrix4( obj.matrixWorld );
			const o = att.particleIdx * 3;
			this.positions[ o ] = _v1.x;
			this.positions[ o + 1 ] = _v1.y;
			this.positions[ o + 2 ] = _v1.z;
			this.prevPositions[ o ] = _v1.x;
			this.prevPositions[ o + 1 ] = _v1.y;
			this.prevPositions[ o + 2 ] = _v1.z;
			this.velocities[ o ] = 0;
			this.velocities[ o + 1 ] = 0;
			this.velocities[ o + 2 ] = 0;

		}

	}

	/**
	 * Configures deterministic wind direction, strength, and spatial turbulence.
	 *
	 * @param {Object} [config={}] - Wind parameters.
	 * @param {Array<number>|Vector3} [config.direction=[1,0,0]] - Wind direction vector.
	 * @param {number} [config.strength=0] - Base wind acceleration magnitude (m/s^2).
	 * @param {number} [config.turbulence=0] - Deterministic spatial gust amplitude (m/s^2).
	 * @return {ClothBody} This instance for chaining.
	 */
	setWind( config = {} ) {

		if ( config.direction !== undefined ) {

			_readVec3( config.direction, 1, 0, 0, this.windDirection );

		}

		if ( typeof config.strength === 'number' && Number.isFinite( config.strength ) ) {

			this.windStrength = config.strength;

		}

		if ( typeof config.turbulence === 'number' && Number.isFinite( config.turbulence ) ) {

			this.windTurbulence = Math.max( 0, config.turbulence );

		}

		const len = this.windDirection.length();

		if ( len > 1e-8 ) {

			const scale = this.windStrength / len;
			this._windX = this.windDirection.x * scale;
			this._windY = this.windDirection.y * scale;
			this._windZ = this.windDirection.z * scale;

		} else {

			this._windX = 0;
			this._windY = 0;
			this._windZ = 0;

		}

		return this;

	}

	/**
	 * Writes the current simulated particle position for `idx` into `target`.
	 *
	 * @param {number} idx - Vertex or particle index.
	 * @param {Vector3} [target] - Optional output `Vector3`.
	 * @return {Vector3} World-space vertex position.
	 */
	getVertexPosition( idx, target = new Vector3() ) {

		const p = this._resolveParticleIndex( idx );
		if ( p < 0 ) return target.set( 0, 0, 0 );

		const o = p * 3;
		return target.set( this.positions[ o ], this.positions[ o + 1 ], this.positions[ o + 2 ] );

	}

	/**
	 * Updates `position` and smooth `normal` buffer attributes in-place with zero heap allocations.
	 *
	 * @return {ClothBody} This instance for chaining.
	 */
	syncGeometry() {

		_syncSurfaceMeshInPlace(
			this.geometry,
			this.positions,
			this.particleCount,
			this._vertexToParticle,
			this._triangles,
			this._particleNormals,
			this.mesh
		);
		return this;

	}

	/**
	 * Disposes owned GPU geometry and default material.
	 */
	dispose() {

		if ( this._disposed ) return;
		if ( this._ownsGeometry && this.geometry ) this.geometry.dispose();
		if ( this._ownsMaterial && this.mesh && this.mesh.material ) this.mesh.material.dispose();
		this._disposed = true;

	}

}

// ---------------------------------------------------------------------------
// SoftBody
// ---------------------------------------------------------------------------

/**
 * XPBD tetrahedral/centroid-spring + surface-distance squishy soft-body mesh
 * (bouncy balls, plush cushions, stylized props) with `stiffness` and `volumeCompliance`.
 */
class SoftBody {

	/**
	 * Constructs a new XPBD squishy soft body.
	 *
	 * @param {Object} [options={}] - Soft-body configuration.
	 * @param {?Object} [options.geometry=null] - Optional custom closed `BufferGeometry`.
	 * @param {?Object} [options.mesh=null] - Optional existing `Mesh` to wrap.
	 * @param {?Object} [options.material=null] - Optional custom Three.js material.
	 * @param {number} [options.radius=0.6] - Radius of default `IcosahedronGeometry`.
	 * @param {number} [options.detail=1] - Subdivision detail of default `IcosahedronGeometry`.
	 * @param {Array<number>|Vector3} [options.position=[0,2,0]] - Initial world center position.
	 * @param {Array<number>|Euler} [options.rotation=[0,0,0]] - Initial Euler rotation.
	 * @param {number} [options.mass=1.0] - Total mass in kg.
	 * @param {number} [options.stiffness=0.85] - Surface edge stiffness in `[0, 1]`.
	 * @param {number} [options.volumeCompliance=0.0005] - XPBD compliance for internal centroid + antipodal volume springs.
	 * @param {number} [options.bendCompliance=0.004] - XPBD surface dihedral bending compliance.
	 * @param {number} [options.drag=0.04] - Low aerodynamic damping so squishy impacts rebound cleanly.
	 * @param {number} [options.friction=0.4] - Surface collision friction.
	 */
	constructor( options = {} ) {

		this.isSoftBody = true;
		this.mass = ( typeof options.mass === 'number' && Number.isFinite( options.mass ) && options.mass > 0 ) ? options.mass : 1.0;
		this.stiffness = ( typeof options.stiffness === 'number' && Number.isFinite( options.stiffness ) ) ? Math.max( 0, Math.min( 1, options.stiffness ) ) : 0.85;
		this.volumeCompliance = ( typeof options.volumeCompliance === 'number' && Number.isFinite( options.volumeCompliance ) ) ? Math.max( 0, options.volumeCompliance ) : 0.0005;
		this.bendCompliance = ( typeof options.bendCompliance === 'number' && Number.isFinite( options.bendCompliance ) ) ? Math.max( 0, options.bendCompliance ) : 0.004;
		this.drag = ( typeof options.drag === 'number' && Number.isFinite( options.drag ) ) ? Math.max( 0, options.drag ) : 0.04;
		this.friction = ( typeof options.friction === 'number' && Number.isFinite( options.friction ) ) ? Math.max( 0, options.friction ) : 0.4;

		this._windX = 0;
		this._windY = 0;
		this._windZ = 0;
		this.windTurbulence = 0;
		this._ownsGeometry = false;
		this._ownsMaterial = false;
		this._disposed = false;

		let worldMatrix = _m1.identity();

		if ( options.mesh ) {

			this.mesh = options.mesh;
			this.geometry = options.mesh.geometry;
			this.mesh.updateMatrixWorld( true );
			worldMatrix = this.mesh.matrixWorld;

		} else {

			const radius = ( typeof options.radius === 'number' && Number.isFinite( options.radius ) && options.radius > 0 ) ? options.radius : 0.6;
			const detail = Math.max( 0, Math.floor( Number.isFinite( options.detail ) ? options.detail : 1 ) );
			const geometry = options.geometry || new IcosahedronGeometry( radius, detail );
			this._ownsGeometry = ! options.geometry;

			const posVec = _readVec3( options.position, 0, 2, 0, _v1 );

			if ( Array.isArray( options.rotation ) ) {

				_e1.set(
					Number.isFinite( options.rotation[ 0 ] ) ? options.rotation[ 0 ] : 0,
					Number.isFinite( options.rotation[ 1 ] ) ? options.rotation[ 1 ] : 0,
					Number.isFinite( options.rotation[ 2 ] ) ? options.rotation[ 2 ] : 0
				);

			} else if ( options.rotation && typeof options.rotation === 'object' ) {

				_e1.set(
					Number.isFinite( options.rotation.x ) ? options.rotation.x : 0,
					Number.isFinite( options.rotation.y ) ? options.rotation.y : 0,
					Number.isFinite( options.rotation.z ) ? options.rotation.z : 0
				);

			} else {

				_e1.set( 0, 0, 0 );

			}

			_q1.setFromEuler( _e1 );
			worldMatrix.compose( posVec, _q1, _v2.set( 1, 1, 1 ) );

			const material = options.material || new MeshStandardMaterial( {
				color: 0x38bdf8,
				roughness: 0.35,
				metalness: 0.08
			} );
			this._ownsMaterial = ! options.material;

			this.geometry = geometry;
			this.mesh = new Mesh( geometry, material );
			this.mesh.name = options.name || 'SoftBody';

		}

		const posAttr = this.geometry.getAttribute( 'position' );
		if ( posAttr ) posAttr.setUsage( DynamicDrawUsage );
		const normAttr = this.geometry.getAttribute( 'normal' );
		if ( normAttr ) normAttr.setUsage( DynamicDrawUsage );

		const welded = _weldGeometryToParticles( this.geometry, worldMatrix );
		const surfCount = welded.particleCount;
		this.surfaceParticleCount = surfCount;
		// Extra internal centroid core particle at index `surfCount`
		this.particleCount = surfCount + 1;
		this._centroidIndex = surfCount;
		this._vertexToParticle = welded.vertexToParticle;
		this._triangles = welded.triangles;

		this.positions = new Float32Array( this.particleCount * 3 );
		this.positions.set( welded.particlePositions );

		// Compute initial centroid
		let cx = 0;
		let cy = 0;
		let cz = 0;

		for ( let i = 0; i < surfCount; i ++ ) {

			cx += this.positions[ i * 3 ];
			cy += this.positions[ i * 3 + 1 ];
			cz += this.positions[ i * 3 + 2 ];

		}

		if ( surfCount > 0 ) {

			cx /= surfCount;
			cy /= surfCount;
			cz /= surfCount;

		}

		this.positions[ surfCount * 3 ] = cx;
		this.positions[ surfCount * 3 + 1 ] = cy;
		this.positions[ surfCount * 3 + 2 ] = cz;

		this.prevPositions = new Float32Array( this.positions );
		this.velocities = new Float32Array( this.particleCount * 3 );
		this.invMasses = new Float32Array( this.particleCount );

		const surfaceTotalMass = this.mass * 0.65;
		const coreMass = this.mass * 0.35;
		const surfInvMass = surfCount > 0 ? surfCount / surfaceTotalMass : 0;

		for ( let i = 0; i < surfCount; i ++ ) this.invMasses[ i ] = surfInvMass;
		this.invMasses[ surfCount ] = coreMass > 0 ? 1 / coreMass : 0;

		this._particleNormals = new Float32Array( surfCount * 3 );

		// Build surface edges, dihedral bending constraints, centroid radial spokes, and antipodal chords
		const { edges, bendEdges } = _extractMeshEdgesAndBends( this._triangles );
		const s = 1 - this.stiffness;
		const edgeCompliance = s * s * 0.005;

		const distPairs = [];
		const distComps = [];

		// 1. Surface structural edges
		for ( let i = 0; i < edges.length; i += 2 ) {

			distPairs.push( edges[ i ], edges[ i + 1 ] );
			distComps.push( edgeCompliance );

		}

		// 2. Internal centroid radial spokes (pseudo-tetrahedral core springs)
		for ( let i = 0; i < surfCount; i ++ ) {

			distPairs.push( i, surfCount );
			distComps.push( this.volumeCompliance );

		}

		// 3. Internal antipodal cross-chords (prevents inversion / pancaking under heavy impact)
		const chordSet = new Set();

		for ( let i = 0; i < surfCount; i ++ ) {

			const oi = i * 3;
			const ix = this.positions[ oi ];
			const iy = this.positions[ oi + 1 ];
			const iz = this.positions[ oi + 2 ];
			let farIdx = - 1;
			let maxD2 = - 1;

			for ( let j = 0; j < surfCount; j ++ ) {

				if ( j === i ) continue;
				const oj = j * 3;
				const dx = this.positions[ oj ] - ix;
				const dy = this.positions[ oj + 1 ] - iy;
				const dz = this.positions[ oj + 2 ] - iz;
				const d2 = dx * dx + dy * dy + dz * dz;

				if ( d2 > maxD2 ) {

					maxD2 = d2;
					farIdx = j;

				}

			}

			if ( farIdx >= 0 ) {

				const lo = i < farIdx ? i : farIdx;
				const hi = i < farIdx ? farIdx : i;
				const key = lo * 4294967296 + hi;

				if ( ! chordSet.has( key ) ) {

					chordSet.add( key );
					distPairs.push( lo, hi );
					distComps.push( this.volumeCompliance );

				}

			}

		}

		const distCount = distPairs.length / 2;
		this.distCount = distCount;
		this.distIdx = new Uint32Array( distPairs );
		this.distRest = new Float32Array( distCount );
		this.distCompliance = new Float32Array( distComps );

		for ( let c = 0; c < distCount; c ++ ) {

			const o1 = this.distIdx[ c * 2 ] * 3;
			const o2 = this.distIdx[ c * 2 + 1 ] * 3;
			const dx = this.positions[ o1 ] - this.positions[ o2 ];
			const dy = this.positions[ o1 + 1 ] - this.positions[ o2 + 1 ];
			const dz = this.positions[ o1 + 2 ] - this.positions[ o2 + 2 ];
			this.distRest[ c ] = Math.sqrt( dx * dx + dy * dy + dz * dz );

		}

		const bendCount = bendEdges.length / 2;
		this.bendCount = bendCount;
		this.bendIdx = new Uint32Array( bendEdges );
		this.bendRest = new Float32Array( bendCount );

		for ( let b = 0; b < bendCount; b ++ ) {

			const o1 = this.bendIdx[ b * 2 ] * 3;
			const o2 = this.bendIdx[ b * 2 + 1 ] * 3;
			const dx = this.positions[ o1 ] - this.positions[ o2 ];
			const dy = this.positions[ o1 + 1 ] - this.positions[ o2 + 1 ];
			const dz = this.positions[ o1 + 2 ] - this.positions[ o2 + 2 ];
			this.bendRest[ b ] = Math.sqrt( dx * dx + dy * dy + dz * dz );

		}

		this.restVolume = this.getVolume();
		this.syncGeometry();

	}

	/**
	 * Computes the current world center of mass of the soft body.
	 *
	 * @param {Vector3} [target] - Optional output `Vector3`.
	 * @return {Vector3} World center position.
	 */
	getCenter( target = new Vector3() ) {

		const n = this.surfaceParticleCount;
		if ( n === 0 ) return target.set( 0, 0, 0 );

		let cx = 0;
		let cy = 0;
		let cz = 0;

		for ( let i = 0; i < n; i ++ ) {

			const o = i * 3;
			cx += this.positions[ o ];
			cy += this.positions[ o + 1 ];
			cz += this.positions[ o + 2 ];

		}

		const inv = 1 / n;
		return target.set( cx * inv, cy * inv, cz * inv );

	}

	/**
	 * Computes the exact enclosed volume of the soft-body surface mesh using the divergence theorem.
	 *
	 * @return {number} Enclosed volume in cubic world units.
	 */
	getVolume() {

		const tris = this._triangles;
		const triCount = tris.length / 3;
		if ( triCount === 0 ) return 0;

		const pos = this.positions;
		const co = this._centroidIndex * 3;
		const cx = pos[ co ];
		const cy = pos[ co + 1 ];
		const cz = pos[ co + 2 ];

		let vol6 = 0;

		for ( let t = 0; t < triCount; t ++ ) {

			const to = t * 3;
			const i0 = tris[ to ] * 3;
			const i1 = tris[ to + 1 ] * 3;
			const i2 = tris[ to + 2 ] * 3;

			const x0 = pos[ i0 ] - cx;
			const y0 = pos[ i0 + 1 ] - cy;
			const z0 = pos[ i0 + 2 ] - cz;
			const x1 = pos[ i1 ] - cx;
			const y1 = pos[ i1 + 1 ] - cy;
			const z1 = pos[ i1 + 2 ] - cz;
			const x2 = pos[ i2 ] - cx;
			const y2 = pos[ i2 + 1 ] - cy;
			const z2 = pos[ i2 + 2 ] - cz;

			vol6 += x0 * ( y1 * z2 - z1 * y2 )
				+ y0 * ( z1 * x2 - x1 * z2 )
				+ z0 * ( x1 * y2 - y1 * x2 );

		}

		return Math.abs( vol6 ) / 6;

	}

	/**
	 * Applies an instantaneous impulse evenly across all free particles of the soft body.
	 *
	 * @param {Array<number>|Vector3} impulse - World-space impulse vector.
	 * @return {SoftBody} This instance for chaining.
	 */
	applyImpulse( impulse ) {

		_readVec3( impulse, 0, 0, 0, _v1 );
		const dvx = _v1.x / this.mass;
		const dvy = _v1.y / this.mass;
		const dvz = _v1.z / this.mass;

		for ( let i = 0; i < this.particleCount; i ++ ) {

			if ( this.invMasses[ i ] <= 0 ) continue;
			const o = i * 3;
			this.velocities[ o ] += dvx;
			this.velocities[ o + 1 ] += dvy;
			this.velocities[ o + 2 ] += dvz;

		}

		return this;

	}

	/**
	 * Updates `position` and smooth `normal` buffer attributes in-place with zero heap allocations.
	 *
	 * @return {SoftBody} This instance for chaining.
	 */
	syncGeometry() {

		_syncSurfaceMeshInPlace(
			this.geometry,
			this.positions,
			this.surfaceParticleCount,
			this._vertexToParticle,
			this._triangles,
			this._particleNormals,
			this.mesh
		);
		return this;

	}

	/**
	 * Disposes owned GPU geometry and default material.
	 */
	dispose() {

		if ( this._disposed ) return;
		if ( this._ownsGeometry && this.geometry ) this.geometry.dispose();
		if ( this._ownsMaterial && this.mesh && this.mesh.material ) this.mesh.material.dispose();
		this._disposed = true;

	}

}

// ---------------------------------------------------------------------------
// RigidBody
// ---------------------------------------------------------------------------

/**
 * Wraps any Three.js `Object3D` as a dynamic or static/kinematic `'sphere'` or `'box'` rigid body
 * with deterministic impulse response, friction, and rolling angular coupling.
 */
class RigidBody {

	/**
	 * Constructs a rigid body wrapping a Three.js `Object3D`.
	 *
	 * @param {Object} object - Three.js `Object3D` (or an options object containing `{ object, ... }`).
	 * @param {Object} [options={}] - Rigid-body parameters.
	 * @param {'sphere'|'box'} [options.shape] - Collider shape (`'sphere'` or `'box'`; inferred from geometry if omitted).
	 * @param {number} [options.radius] - Sphere radius (used when `shape === 'sphere'`).
	 * @param {Array<number>|Vector3} [options.halfExtents] - Box half-extents `[hx, hy, hz]` (used when `shape === 'box'`).
	 * @param {Array<number>|Vector3} [options.size] - Alternative full box dimensions `[w, h, d]`.
	 * @param {number} [options.mass=1.0] - Body mass in kg (`0` or `Infinity` creates a static/immovable body).
	 * @param {boolean} [options.isStatic=false] - Force static immovable body (`invMass = 0`).
	 * @param {boolean} [options.kinematic=false] - Kinematic body driven externally by `object.position` / `object.quaternion`.
	 * @param {number} [options.restitution=0.5] - Bounce restitution in `[0, 1]`.
	 * @param {number} [options.friction=0.4] - Coulomb friction coefficient.
	 * @param {Array<number>|Vector3} [options.velocity=[0,0,0]] - Initial linear velocity.
	 * @param {Array<number>|Vector3} [options.angularVelocity=[0,0,0]] - Initial angular velocity.
	 */
	constructor( object, options = {} ) {

		let obj = object;
		let opts = options;

		if ( object && ! object.isObject3D && object.object ) {

			obj = object.object;
			opts = object;

		}

		if ( ! obj || ! obj.isObject3D ) {

			throw new Error( 'RigidBody: Expected a Three.js Object3D as the first argument.' );

		}

		this.isRigidBody = true;
		this.object = obj;

		// Infer shape from geometry when not specified
		let shape = opts.shape;

		if ( ! shape ) {

			const geoType = obj.geometry ? obj.geometry.type : '';
			shape = ( geoType === 'BoxGeometry' || opts.halfExtents || opts.size ) ? 'box' : 'sphere';

		}

		if ( shape !== 'sphere' && shape !== 'box' ) {

			throw new Error( `RigidBody: Unsupported shape "${ shape }". Expected 'sphere' or 'box'.` );

		}

		this.shape = shape;
		this.halfExtents = new Vector3( 0.5, 0.5, 0.5 );

		if ( shape === 'sphere' ) {

			let r = 0.5;

			if ( typeof opts.radius === 'number' && Number.isFinite( opts.radius ) && opts.radius > 0 ) {

				r = opts.radius;

			} else if ( obj.geometry && obj.geometry.parameters && typeof obj.geometry.parameters.radius === 'number' ) {

				r = obj.geometry.parameters.radius;

			} else if ( obj.geometry ) {

				if ( ! obj.geometry.boundingSphere ) obj.geometry.computeBoundingSphere();
				if ( obj.geometry.boundingSphere && obj.geometry.boundingSphere.radius > 0 ) {

					r = obj.geometry.boundingSphere.radius;

				}

			}

			this.radius = r;
			this.halfExtents.set( r, r, r );

		} else {

			if ( opts.halfExtents ) {

				_readVec3( opts.halfExtents, 0.5, 0.5, 0.5, this.halfExtents );

			} else if ( opts.size ) {

				_readVec3( opts.size, 1, 1, 1, this.halfExtents ).multiplyScalar( 0.5 );

			} else if ( obj.geometry && obj.geometry.parameters && obj.geometry.parameters.width !== undefined ) {

				const p = obj.geometry.parameters;
				this.halfExtents.set(
					Math.max( 1e-4, ( p.width || 1 ) * 0.5 ),
					Math.max( 1e-4, ( p.height || 1 ) * 0.5 ),
					Math.max( 1e-4, ( p.depth || 1 ) * 0.5 )
				);

			} else if ( obj.geometry ) {

				if ( ! obj.geometry.boundingBox ) obj.geometry.computeBoundingBox();

				if ( obj.geometry.boundingBox ) {

					obj.geometry.boundingBox.getSize( this.halfExtents ).multiplyScalar( 0.5 );

				}

			}

			this.radius = this.halfExtents.length();

		}

		const kinematic = Boolean( opts.kinematic );
		const rawMass = opts.mass !== undefined ? opts.mass : 1.0;
		const isStatic = Boolean( opts.isStatic ) || kinematic || ! Number.isFinite( rawMass ) || rawMass <= 0;

		this.kinematic = kinematic;
		this.isStatic = isStatic;
		this.mass = isStatic ? 0 : rawMass;
		this.invMass = isStatic ? 0 : ( 1 / rawMass );

		this.restitution = ( typeof opts.restitution === 'number' && Number.isFinite( opts.restitution ) )
			? Math.max( 0, Math.min( 1, opts.restitution ) )
			: 0.5;
		this.friction = ( typeof opts.friction === 'number' && Number.isFinite( opts.friction ) )
			? Math.max( 0, opts.friction )
			: 0.4;

		this.position = obj.position.clone();
		this.quaternion = obj.quaternion.clone();
		this.velocity = _readVec3( opts.velocity, 0, 0, 0, new Vector3() );
		this.angularVelocity = _readVec3( opts.angularVelocity, 0, 0, 0, new Vector3() );

	}

	/**
	 * Applies a linear impulse (and optional off-center torque impulse) to this rigid body.
	 *
	 * @param {Array<number>|Vector3} vec3 - World-space impulse vector (`mass * deltaV`).
	 * @param {Array<number>|Vector3} [worldPoint] - Optional world-space point of application for angular torque.
	 * @return {RigidBody} This instance for chaining.
	 */
	applyImpulse( vec3, worldPoint ) {

		if ( this.invMass <= 0 ) return this;

		_readVec3( vec3, 0, 0, 0, _v1 );
		this.velocity.addScaledVector( _v1, this.invMass );

		if ( worldPoint !== undefined && worldPoint !== null ) {

			_readVec3( worldPoint, this.position.x, this.position.y, this.position.z, _v2 );
			_v2.sub( this.position );

			const tauX = _v2.y * _v1.z - _v2.z * _v1.y;
			const tauY = _v2.z * _v1.x - _v2.x * _v1.z;
			const tauZ = _v2.x * _v1.y - _v2.y * _v1.x;
			const shapeCode = this.shape === 'sphere' ? 0 : 1;

			_quatToMat3( this.quaternion.x, this.quaternion.y, this.quaternion.z, this.quaternion.w, _rotI );
			_bodyLocalInvInertia( shapeCode, this.halfExtents.x, this.halfExtents.y, this.halfExtents.z, this.invMass, _invII );

			this.angularVelocity.x += _mulWorldInvInertiaX( shapeCode, _invII, _rotI, tauX, tauY, tauZ );
			this.angularVelocity.y += _mulWorldInvInertiaY( shapeCode, _invII, _rotI, tauX, tauY, tauZ );
			this.angularVelocity.z += _mulWorldInvInertiaZ( shapeCode, _invII, _rotI, tauX, tauY, tauZ );

		}

		return this;

	}

	/**
	 * Copies simulated rigid-body transform into `this.object.position` and `this.object.quaternion`.
	 *
	 * @return {RigidBody} This instance for chaining.
	 */
	syncObject() {

		this.object.position.copy( this.position );
		this.object.quaternion.copy( this.quaternion );
		return this;

	}

	/**
	 * Reads current `this.object.position` and `this.object.quaternion` into rigid-body state
	 * (used for externally animated kinematic bodies).
	 *
	 * @return {RigidBody} This instance for chaining.
	 */
	syncFromObject() {

		this.position.copy( this.object.position );
		this.quaternion.copy( this.object.quaternion );
		return this;

	}

}

// ---------------------------------------------------------------------------
// PhysicsWorld
// ---------------------------------------------------------------------------

/**
 * Studio Offline-Deterministic XPBD Physics World managing cloth, soft bodies,
 * rigid bodies, primitive colliders, and periodic keyframe snapshot caching so
 * `evaluate( timeSeconds )` yields bit-for-bit identical transforms on arbitrary
 * forward/backward/sub-frame seeks.
 */
class PhysicsWorld {

	/**
	 * Constructs a deterministic XPBD physics world.
	 *
	 * @param {Object} [options={}] - World configuration.
	 * @param {Array<number>|Vector3} [options.gravity=[0,-9.81,0]] - Gravity acceleration vector.
	 * @param {?number} [options.groundY=0] - Ground plane Y height (`null` disables ground plane).
	 * @param {boolean} [options.hasGround] - Explicit ground plane toggle (defaults to `groundY !== null`).
	 * @param {number} [options.fixedDt=1/120] - Fixed simulation step duration in seconds.
	 * @param {number} [options.substeps=4] - Number of XPBD substeps per fixed step.
	 * @param {number} [options.snapshotIntervalSteps=30] - Fixed-step spacing between cached timeline snapshots.
	 * @param {number} [options.maxSnapshots=240] - Maximum cached timeline snapshots (step 0 is always retained).
	 * @param {?Function} [options.onBeforeStep=null] - Optional deterministic hook `( simTime, dt ) => void` invoked before each fixed step.
	 */
	constructor( options = {} ) {

		this.isPhysicsWorld = true;
		this.gravity = _readVec3( options.gravity, 0, - 9.81, 0, new Vector3() );

		if ( options.groundY === null || options.hasGround === false ) {

			this.groundY = 0;
			this.hasGround = false;

		} else {

			this.groundY = ( typeof options.groundY === 'number' && Number.isFinite( options.groundY ) ) ? options.groundY : 0;
			this.hasGround = true;

		}

		this.fixedDt = ( typeof options.fixedDt === 'number' && Number.isFinite( options.fixedDt ) && options.fixedDt > 0 )
			? options.fixedDt
			: ( 1 / 120 );
		this.substeps = Math.max( 1, Math.floor( Number.isFinite( options.substeps ) ? options.substeps : 4 ) );
		this.snapshotIntervalSteps = Math.max( 1, Math.floor( Number.isFinite( options.snapshotIntervalSteps ) ? options.snapshotIntervalSteps : 30 ) );
		this.maxSnapshots = Math.max( 2, Math.floor( Number.isFinite( options.maxSnapshots ) ? options.maxSnapshots : 240 ) );
		this.onBeforeStep = typeof options.onBeforeStep === 'function' ? options.onBeforeStep : null;

		this.cloths = [];
		this.softBodies = [];
		this.rigidBodies = [];
		this.colliders = [];

		this.time = 0;
		this._currentStep = 0;
		this._accumulator = 0;

		// Deterministic snapshot cache keyed by integer step index
		this._snapshots = new Map();
		this._hasInitialSnapshot = false;

		// Sub-frame interpolation cache for motion-blur sampling
		this._displayIsInterpolated = false;
		this._interpStep = - 1;
		this._interpSnapA = null;
		this._interpSnapB = null;

		// Reusable packed collider buffers (zero per-step allocations)
		this._sphereBuf = new Float32Array( 0 );
		this._capsuleBuf = new Float32Array( 0 );
		this._boxBuf = new Float32Array( 0 );
		this._sphereCount = 0;
		this._capsuleCount = 0;
		this._boxCount = 0;

		// Reusable packed rigid-body buffers (zero per-step allocations)
		this._rbCapacity = 0;
		this._rbPos = new Float32Array( 0 );
		this._rbVel = new Float32Array( 0 );
		this._rbQuat = new Float32Array( 0 );
		this._rbAngVel = new Float32Array( 0 );
		this._rbInvMass = new Float32Array( 0 );
		this._rbRestitution = new Float32Array( 0 );
		this._rbFriction = new Float32Array( 0 );
		this._rbShapeType = new Uint32Array( 0 );
		this._rbHalfExtents = new Float32Array( 0 );

		// Reusable dispatch parameter objects (zero per-step allocations)
		this._clothDispatchState = {
			positions: null,
			prevPositions: null,
			velocities: null,
			invMasses: null,
			particleCount: 0,
			distIdx: null,
			distRest: null,
			distCompliance: null,
			distCount: 0,
			bendIdx: null,
			bendRest: null,
			bendCount: 0,
			bendCompliance: 0,
			spheres: null,
			sphereCount: 0,
			capsules: null,
			capsuleCount: 0,
			boxes: null,
			boxCount: 0,
			groundY: 0,
			hasGround: true,
			gx: 0,
			gy: - 9.81,
			gz: 0,
			windX: 0,
			windY: 0,
			windZ: 0,
			windTurb: 0,
			simTime: 0,
			drag: 0,
			friction: 0,
			dt: 0,
			substeps: 4
		};

		this._rigidDispatchState = {
			pos: null,
			vel: null,
			quat: null,
			angVel: null,
			invMass: null,
			restitution: null,
			friction: null,
			shapeType: null,
			halfExtents: null,
			bodyCount: 0,
			gx: 0,
			gy: - 9.81,
			gz: 0,
			groundY: 0,
			hasGround: true,
			dt: 0,
			substeps: 4
		};

	}

	/**
	 * Invalidates cached future snapshots when scene topology changes before simulation.
	 *
	 * @private
	 */
	_invalidateCache() {

		this._snapshots.clear();
		this._hasInitialSnapshot = false;
		this._displayIsInterpolated = false;
		this._interpStep = - 1;
		this._interpSnapA = null;
		this._interpSnapB = null;

	}

	/**
	 * Adds a sphere collider for cloth and soft-body collision projection.
	 *
	 * @param {Array<number>|Vector3|Object} center - Sphere center `[cx, cy, cz]`, `Vector3`, or `{ center, radius }`.
	 * @param {number} [radius=0.5] - Sphere radius.
	 * @return {Object} Collider descriptor handle.
	 */
	addSphereCollider( center, radius = 0.5 ) {

		let cInput = center;
		let r = radius;

		if ( center && typeof center === 'object' && ! Array.isArray( center ) && center.center !== undefined ) {

			cInput = center.center;
			if ( typeof center.radius === 'number' ) r = center.radius;

		}

		const collider = {
			type: 'sphere',
			center: _readVec3( cInput, 0, 0, 0, new Vector3() ),
			radius: Math.max( 0, Number.isFinite( r ) ? r : 0.5 )
		};
		this.colliders.push( collider );
		return collider;

	}

	/**
	 * Adds a capsule collider defined by segment endpoints `pointA -> pointB` and `radius`.
	 *
	 * @param {Array<number>|Vector3|Object} pointA - Start point or `{ a, b, radius }`.
	 * @param {Array<number>|Vector3} [pointB] - End point.
	 * @param {number} [radius=0.35] - Capsule radius.
	 * @return {Object} Collider descriptor handle.
	 */
	addCapsuleCollider( pointA, pointB, radius = 0.35 ) {

		let aInput = pointA;
		let bInput = pointB;
		let r = radius;

		if ( pointA && typeof pointA === 'object' && ! Array.isArray( pointA ) && ( pointA.a !== undefined || pointA.pointA !== undefined ) ) {

			aInput = pointA.a !== undefined ? pointA.a : pointA.pointA;
			bInput = pointA.b !== undefined ? pointA.b : pointA.pointB;
			if ( typeof pointA.radius === 'number' ) r = pointA.radius;

		}

		const collider = {
			type: 'capsule',
			a: _readVec3( aInput, 0, 0, 0, new Vector3() ),
			b: _readVec3( bInput, 0, 1, 0, new Vector3() ),
			radius: Math.max( 0, Number.isFinite( r ) ? r : 0.35 )
		};
		this.colliders.push( collider );
		return collider;

	}

	/**
	 * Adds an axis-aligned box collider (`[minX, minY, minZ]` to `[maxX, maxY, maxZ]`).
	 *
	 * @param {Array<number>|Vector3|Box3|Object} min - Minimum corner, `Box3`, or `{ min, max }` / `{ center, halfExtents }`.
	 * @param {Array<number>|Vector3} [max] - Maximum corner.
	 * @return {Object} Collider descriptor handle.
	 */
	addBoxCollider( min, max ) {

		const minV = new Vector3();
		const maxV = new Vector3();

		if ( min && typeof min === 'object' && ! Array.isArray( min ) && min.min !== undefined && min.max !== undefined ) {

			_readVec3( min.min, - 0.5, - 0.5, - 0.5, minV );
			_readVec3( min.max, 0.5, 0.5, 0.5, maxV );

		} else if ( min && typeof min === 'object' && ! Array.isArray( min ) && min.center !== undefined && min.halfExtents !== undefined ) {

			_readVec3( min.center, 0, 0, 0, _v1 );
			_readVec3( min.halfExtents, 0.5, 0.5, 0.5, _v2 );
			minV.subVectors( _v1, _v2 );
			maxV.addVectors( _v1, _v2 );

		} else {

			_readVec3( min, - 0.5, - 0.5, - 0.5, minV );
			_readVec3( max, 0.5, 0.5, 0.5, maxV );

		}

		// Ensure min <= max per axis
		_box3.min.set( Math.min( minV.x, maxV.x ), Math.min( minV.y, maxV.y ), Math.min( minV.z, maxV.z ) );
		_box3.max.set( Math.max( minV.x, maxV.x ), Math.max( minV.y, maxV.y ), Math.max( minV.z, maxV.z ) );

		const collider = {
			type: 'box',
			min: _box3.min.clone(),
			max: _box3.max.clone()
		};
		this.colliders.push( collider );
		return collider;

	}

	/**
	 * Removes a previously added collider handle.
	 *
	 * @param {Object} collider - Collider handle returned by `add*Collider`.
	 * @return {boolean} `true` if removed.
	 */
	removeCollider( collider ) {

		const idx = this.colliders.indexOf( collider );
		if ( idx < 0 ) return false;
		this.colliders.splice( idx, 1 );
		return true;

	}

	/**
	 * Registers a {@link ClothBody} with this physics world.
	 *
	 * @param {ClothBody} cloth - Cloth body instance.
	 * @return {ClothBody} The registered cloth body.
	 */
	addCloth( cloth ) {

		if ( ! cloth || ! cloth.isClothBody ) {

			throw new Error( 'PhysicsWorld.addCloth: Expected a ClothBody instance.' );

		}

		if ( this.cloths.indexOf( cloth ) === - 1 ) {

			this.cloths.push( cloth );
			if ( this._currentStep === 0 ) this._invalidateCache();

		}

		return cloth;

	}

	/**
	 * Registers a {@link SoftBody} with this physics world.
	 *
	 * @param {SoftBody} softBody - Soft body instance.
	 * @return {SoftBody} The registered soft body.
	 */
	addSoftBody( softBody ) {

		if ( ! softBody || ! softBody.isSoftBody ) {

			throw new Error( 'PhysicsWorld.addSoftBody: Expected a SoftBody instance.' );

		}

		if ( this.softBodies.indexOf( softBody ) === - 1 ) {

			this.softBodies.push( softBody );
			if ( this._currentStep === 0 ) this._invalidateCache();

		}

		return softBody;

	}

	/**
	 * Registers a {@link RigidBody} with this physics world.
	 *
	 * @param {RigidBody} rigidBody - Rigid body instance.
	 * @return {RigidBody} The registered rigid body.
	 */
	addRigidBody( rigidBody ) {

		if ( ! rigidBody || ! rigidBody.isRigidBody ) {

			throw new Error( 'PhysicsWorld.addRigidBody: Expected a RigidBody instance.' );

		}

		if ( this.rigidBodies.indexOf( rigidBody ) === - 1 ) {

			this.rigidBodies.push( rigidBody );
			if ( this._currentStep === 0 ) this._invalidateCache();

		}

		return rigidBody;

	}

	/**
	 * Removes a registered {@link ClothBody}.
	 *
	 * @param {ClothBody} cloth - Cloth body to remove.
	 * @return {boolean} `true` if removed.
	 */
	removeCloth( cloth ) {

		const idx = this.cloths.indexOf( cloth );
		if ( idx < 0 ) return false;
		this.cloths.splice( idx, 1 );
		this._invalidateCache();
		return true;

	}

	/**
	 * Removes a registered {@link SoftBody}.
	 *
	 * @param {SoftBody} softBody - Soft body to remove.
	 * @return {boolean} `true` if removed.
	 */
	removeSoftBody( softBody ) {

		const idx = this.softBodies.indexOf( softBody );
		if ( idx < 0 ) return false;
		this.softBodies.splice( idx, 1 );
		this._invalidateCache();
		return true;

	}

	/**
	 * Removes a registered {@link RigidBody}.
	 *
	 * @param {RigidBody} rigidBody - Rigid body to remove.
	 * @return {boolean} `true` if removed.
	 */
	removeRigidBody( rigidBody ) {

		const idx = this.rigidBodies.indexOf( rigidBody );
		if ( idx < 0 ) return false;
		this.rigidBodies.splice( idx, 1 );
		this._invalidateCache();
		return true;

	}

	/**
	 * Captures a deep, exact IEEE-754 snapshot of all bodies at `stepIndex`.
	 *
	 * @private
	 * @param {number} stepIndex - Integer simulation step index.
	 * @return {Object} Snapshot object.
	 */
	_captureSnapshot( stepIndex ) {

		const cloths = new Array( this.cloths.length );

		for ( let i = 0; i < this.cloths.length; i ++ ) {

			const c = this.cloths[ i ];
			cloths[ i ] = {
				positions: new Float32Array( c.positions ),
				prevPositions: new Float32Array( c.prevPositions ),
				velocities: new Float32Array( c.velocities ),
				invMasses: new Float32Array( c.invMasses )
			};

		}

		const softBodies = new Array( this.softBodies.length );

		for ( let i = 0; i < this.softBodies.length; i ++ ) {

			const s = this.softBodies[ i ];
			softBodies[ i ] = {
				positions: new Float32Array( s.positions ),
				prevPositions: new Float32Array( s.prevPositions ),
				velocities: new Float32Array( s.velocities ),
				invMasses: new Float32Array( s.invMasses )
			};

		}

		const rigidBodies = new Float32Array( this.rigidBodies.length * 13 );

		for ( let i = 0; i < this.rigidBodies.length; i ++ ) {

			const rb = this.rigidBodies[ i ];
			const o = i * 13;
			rigidBodies[ o ] = rb.position.x;
			rigidBodies[ o + 1 ] = rb.position.y;
			rigidBodies[ o + 2 ] = rb.position.z;
			rigidBodies[ o + 3 ] = rb.velocity.x;
			rigidBodies[ o + 4 ] = rb.velocity.y;
			rigidBodies[ o + 5 ] = rb.velocity.z;
			rigidBodies[ o + 6 ] = rb.quaternion.x;
			rigidBodies[ o + 7 ] = rb.quaternion.y;
			rigidBodies[ o + 8 ] = rb.quaternion.z;
			rigidBodies[ o + 9 ] = rb.quaternion.w;
			rigidBodies[ o + 10 ] = rb.angularVelocity.x;
			rigidBodies[ o + 11 ] = rb.angularVelocity.y;
			rigidBodies[ o + 12 ] = rb.angularVelocity.z;

		}

		return { step: stepIndex, cloths, softBodies, rigidBodies };

	}

	/**
	 * Restores exact bit-for-bit body state from a captured snapshot.
	 *
	 * @private
	 * @param {Object} snap - Snapshot created by `_captureSnapshot`.
	 */
	_restoreSnapshot( snap ) {

		for ( let i = 0; i < this.cloths.length; i ++ ) {

			const c = this.cloths[ i ];
			const sc = snap.cloths[ i ];
			if ( ! sc ) continue;
			c.positions.set( sc.positions );
			c.prevPositions.set( sc.prevPositions );
			c.velocities.set( sc.velocities );
			c.invMasses.set( sc.invMasses );

		}

		for ( let i = 0; i < this.softBodies.length; i ++ ) {

			const s = this.softBodies[ i ];
			const ss = snap.softBodies[ i ];
			if ( ! ss ) continue;
			s.positions.set( ss.positions );
			s.prevPositions.set( ss.prevPositions );
			s.velocities.set( ss.velocities );
			s.invMasses.set( ss.invMasses );

		}

		const rbArr = snap.rigidBodies;

		for ( let i = 0; i < this.rigidBodies.length; i ++ ) {

			const rb = this.rigidBodies[ i ];
			const o = i * 13;
			if ( o + 12 >= rbArr.length ) continue;
			rb.position.set( rbArr[ o ], rbArr[ o + 1 ], rbArr[ o + 2 ] );
			rb.velocity.set( rbArr[ o + 3 ], rbArr[ o + 4 ], rbArr[ o + 5 ] );
			rb.quaternion.set( rbArr[ o + 6 ], rbArr[ o + 7 ], rbArr[ o + 8 ], rbArr[ o + 9 ] );
			rb.angularVelocity.set( rbArr[ o + 10 ], rbArr[ o + 11 ], rbArr[ o + 12 ] );

		}

		this._currentStep = snap.step;
		this.time = snap.step * this.fixedDt;
		this._displayIsInterpolated = false;

	}

	/**
	 * Stores a snapshot in the periodic cache, evicting oldest non-zero entries if capacity is exceeded.
	 *
	 * @private
	 * @param {number} stepIndex - Integer step index.
	 */
	_storeSnapshot( stepIndex ) {

		if ( this._snapshots.has( stepIndex ) ) return;

		if ( this._snapshots.size >= this.maxSnapshots ) {

			let evictKey = - 1;

			for ( const key of this._snapshots.keys() ) {

				if ( key !== 0 ) {

					evictKey = key;
					break;

				}

			}

			if ( evictKey >= 0 ) this._snapshots.delete( evictKey );

		}

		this._snapshots.set( stepIndex, this._captureSnapshot( stepIndex ) );

	}

	/**
	 * Captures the current world configuration as the authoritative `t = 0` initial state
	 * used by `reset()` and deterministic timeline replay.
	 *
	 * @return {PhysicsWorld} This instance for chaining.
	 */
	captureInitialState() {

		this._snapshots.clear();
		this._currentStep = 0;
		this.time = 0;
		this._accumulator = 0;
		this._displayIsInterpolated = false;
		this._interpStep = - 1;
		this._interpSnapA = null;
		this._interpSnapB = null;
		this._snapshots.set( 0, this._captureSnapshot( 0 ) );
		this._hasInitialSnapshot = true;
		return this;

	}

	_ensureInitialSnapshot() {

		if ( ! this._hasInitialSnapshot ) {

			this._snapshots.set( 0, this._captureSnapshot( 0 ) );
			this._hasInitialSnapshot = true;

		}

	}

	_ensureCanonicalState() {

		if ( this._displayIsInterpolated && this._interpSnapA !== null ) {

			this._restoreSnapshot( this._interpSnapA );

		}

	}

	/**
	 * Packs all active colliders into reusable flat Float32Arrays.
	 *
	 * @private
	 */
	_packColliders() {

		let sCount = 0;
		let cCount = 0;
		let bCount = 0;

		for ( let i = 0; i < this.colliders.length; i ++ ) {

			const col = this.colliders[ i ];
			if ( col.type === 'sphere' ) sCount ++;
			else if ( col.type === 'capsule' ) cCount ++;
			else if ( col.type === 'box' ) bCount ++;

		}

		if ( this._sphereBuf.length < sCount * 4 ) this._sphereBuf = new Float32Array( Math.max( 4, sCount * 4 ) );
		if ( this._capsuleBuf.length < cCount * 7 ) this._capsuleBuf = new Float32Array( Math.max( 7, cCount * 7 ) );
		if ( this._boxBuf.length < bCount * 6 ) this._boxBuf = new Float32Array( Math.max( 6, bCount * 6 ) );

		let si = 0;
		let ci = 0;
		let bi = 0;

		for ( let i = 0; i < this.colliders.length; i ++ ) {

			const col = this.colliders[ i ];

			if ( col.type === 'sphere' ) {

				this._sphereBuf[ si ++ ] = col.center.x;
				this._sphereBuf[ si ++ ] = col.center.y;
				this._sphereBuf[ si ++ ] = col.center.z;
				this._sphereBuf[ si ++ ] = col.radius;

			} else if ( col.type === 'capsule' ) {

				this._capsuleBuf[ ci ++ ] = col.a.x;
				this._capsuleBuf[ ci ++ ] = col.a.y;
				this._capsuleBuf[ ci ++ ] = col.a.z;
				this._capsuleBuf[ ci ++ ] = col.b.x;
				this._capsuleBuf[ ci ++ ] = col.b.y;
				this._capsuleBuf[ ci ++ ] = col.b.z;
				this._capsuleBuf[ ci ++ ] = col.radius;

			} else if ( col.type === 'box' ) {

				this._boxBuf[ bi ++ ] = col.min.x;
				this._boxBuf[ bi ++ ] = col.min.y;
				this._boxBuf[ bi ++ ] = col.min.z;
				this._boxBuf[ bi ++ ] = col.max.x;
				this._boxBuf[ bi ++ ] = col.max.y;
				this._boxBuf[ bi ++ ] = col.max.z;

			}

		}

		this._sphereCount = sCount;
		this._capsuleCount = cCount;
		this._boxCount = bCount;

	}

	/**
	 * Ensures flat typed-array storage for rigid-body kernel dispatch.
	 *
	 * @private
	 * @param {number} count - Active rigid body count.
	 */
	_ensureRigidBuffers( count ) {

		if ( this._rbCapacity >= count ) return;

		this._rbCapacity = count;
		this._rbPos = new Float32Array( count * 3 );
		this._rbVel = new Float32Array( count * 3 );
		this._rbQuat = new Float32Array( count * 4 );
		this._rbAngVel = new Float32Array( count * 3 );
		this._rbInvMass = new Float32Array( count );
		this._rbRestitution = new Float32Array( count );
		this._rbFriction = new Float32Array( count );
		this._rbShapeType = new Uint32Array( count );
		this._rbHalfExtents = new Float32Array( count * 3 );

	}

	/**
	 * Advances all bodies by exactly one fixed step (`this.fixedDt`) at `simTime = _currentStep * fixedDt`.
	 *
	 * @private
	 */
	_advanceSingleFixedStep() {

		const dt = this.fixedDt;
		const simTime = this._currentStep * dt;

		if ( this.onBeforeStep !== null ) {

			this.onBeforeStep( simTime, dt );

		}

		const gx = this.gravity.x;
		const gy = this.gravity.y;
		const gz = this.gravity.z;

		// Pack colliders once per fixed step if any cloth or soft bodies exist
		if ( this.cloths.length > 0 || this.softBodies.length > 0 ) {

			this._packColliders();
			const cs = this._clothDispatchState;
			cs.spheres = this._sphereBuf;
			cs.sphereCount = this._sphereCount;
			cs.capsules = this._capsuleBuf;
			cs.capsuleCount = this._capsuleCount;
			cs.boxes = this._boxBuf;
			cs.boxCount = this._boxCount;
			cs.groundY = this.groundY;
			cs.hasGround = this.hasGround;
			cs.gx = gx;
			cs.gy = gy;
			cs.gz = gz;
			cs.simTime = simTime;
			cs.dt = dt;
			cs.substeps = this.substeps;

			// Step ClothBodies
			for ( let i = 0; i < this.cloths.length; i ++ ) {

				const cloth = this.cloths[ i ];
				cloth._syncPinnedAttachments();
				cs.positions = cloth.positions;
				cs.prevPositions = cloth.prevPositions;
				cs.velocities = cloth.velocities;
				cs.invMasses = cloth.invMasses;
				cs.particleCount = cloth.particleCount;
				cs.distIdx = cloth.distIdx;
				cs.distRest = cloth.distRest;
				cs.distCompliance = cloth.distCompliance;
				cs.distCount = cloth.distCount;
				cs.bendIdx = cloth.bendIdx;
				cs.bendRest = cloth.bendRest;
				cs.bendCount = cloth.bendCount;
				cs.bendCompliance = cloth.bendCompliance;
				cs.windX = cloth._windX;
				cs.windY = cloth._windY;
				cs.windZ = cloth._windZ;
				cs.windTurb = cloth.windTurbulence;
				cs.drag = cloth.drag;
				cs.friction = cloth.friction;
				_dispatchClothStep( cs );

			}

			// Step SoftBodies
			for ( let i = 0; i < this.softBodies.length; i ++ ) {

				const sb = this.softBodies[ i ];
				cs.positions = sb.positions;
				cs.prevPositions = sb.prevPositions;
				cs.velocities = sb.velocities;
				cs.invMasses = sb.invMasses;
				cs.particleCount = sb.particleCount;
				cs.distIdx = sb.distIdx;
				cs.distRest = sb.distRest;
				cs.distCompliance = sb.distCompliance;
				cs.distCount = sb.distCount;
				cs.bendIdx = sb.bendIdx;
				cs.bendRest = sb.bendRest;
				cs.bendCount = sb.bendCount;
				cs.bendCompliance = sb.bendCompliance;
				cs.windX = sb._windX;
				cs.windY = sb._windY;
				cs.windZ = sb._windZ;
				cs.windTurb = sb.windTurbulence;
				cs.drag = sb.drag;
				cs.friction = sb.friction;
				_dispatchClothStep( cs );

			}

		}

		// Step RigidBodies
		const rbCount = this.rigidBodies.length;

		if ( rbCount > 0 ) {

			this._ensureRigidBuffers( rbCount );

			for ( let i = 0; i < rbCount; i ++ ) {

				const rb = this.rigidBodies[ i ];
				if ( rb.kinematic ) rb.syncFromObject();

				const o3 = i * 3;
				const o4 = i * 4;
				this._rbPos[ o3 ] = rb.position.x;
				this._rbPos[ o3 + 1 ] = rb.position.y;
				this._rbPos[ o3 + 2 ] = rb.position.z;
				this._rbVel[ o3 ] = rb.velocity.x;
				this._rbVel[ o3 + 1 ] = rb.velocity.y;
				this._rbVel[ o3 + 2 ] = rb.velocity.z;
				this._rbQuat[ o4 ] = rb.quaternion.x;
				this._rbQuat[ o4 + 1 ] = rb.quaternion.y;
				this._rbQuat[ o4 + 2 ] = rb.quaternion.z;
				this._rbQuat[ o4 + 3 ] = rb.quaternion.w;
				this._rbAngVel[ o3 ] = rb.angularVelocity.x;
				this._rbAngVel[ o3 + 1 ] = rb.angularVelocity.y;
				this._rbAngVel[ o3 + 2 ] = rb.angularVelocity.z;
				this._rbInvMass[ i ] = rb.invMass;
				this._rbRestitution[ i ] = rb.restitution;
				this._rbFriction[ i ] = rb.friction;
				this._rbShapeType[ i ] = rb.shape === 'sphere' ? 0 : 1;
				this._rbHalfExtents[ o3 ] = rb.halfExtents.x;
				this._rbHalfExtents[ o3 + 1 ] = rb.halfExtents.y;
				this._rbHalfExtents[ o3 + 2 ] = rb.halfExtents.z;

			}

			const rs = this._rigidDispatchState;
			rs.pos = this._rbPos;
			rs.vel = this._rbVel;
			rs.quat = this._rbQuat;
			rs.angVel = this._rbAngVel;
			rs.invMass = this._rbInvMass;
			rs.restitution = this._rbRestitution;
			rs.friction = this._rbFriction;
			rs.shapeType = this._rbShapeType;
			rs.halfExtents = this._rbHalfExtents;
			rs.bodyCount = rbCount;
			rs.gx = gx;
			rs.gy = gy;
			rs.gz = gz;
			rs.groundY = this.groundY;
			rs.hasGround = this.hasGround;
			rs.dt = dt;
			rs.substeps = this.substeps;

			_dispatchRigidStep( rs );

			for ( let i = 0; i < rbCount; i ++ ) {

				const rb = this.rigidBodies[ i ];
				const o3 = i * 3;
				const o4 = i * 4;
				rb.position.set( this._rbPos[ o3 ], this._rbPos[ o3 + 1 ], this._rbPos[ o3 + 2 ] );
				rb.velocity.set( this._rbVel[ o3 ], this._rbVel[ o3 + 1 ], this._rbVel[ o3 + 2 ] );
				rb.quaternion.set( this._rbQuat[ o4 ], this._rbQuat[ o4 + 1 ], this._rbQuat[ o4 + 2 ], this._rbQuat[ o4 + 3 ] );
				rb.angularVelocity.set( this._rbAngVel[ o3 ], this._rbAngVel[ o3 + 1 ], this._rbAngVel[ o3 + 2 ] );

			}

		}

		this._currentStep ++;
		this.time = this._currentStep * dt;

		if ( this._currentStep % this.snapshotIntervalSteps === 0 ) {

			this._storeSnapshot( this._currentStep );

		}

	}

	/**
	 * Syncs all Three.js meshes and objects from current simulated body state.
	 *
	 * @private
	 */
	_syncAllVisuals() {

		for ( let i = 0; i < this.cloths.length; i ++ ) {

			this.cloths[ i ].syncGeometry();

		}

		for ( let i = 0; i < this.softBodies.length; i ++ ) {

			this.softBodies[ i ].syncGeometry();

		}

		for ( let i = 0; i < this.rigidBodies.length; i ++ ) {

			this.rigidBodies[ i ].syncObject();

		}

	}

	/**
	 * Advances or rewinds the canonical integer-step simulation state to exact `targetStep`.
	 *
	 * @private
	 * @param {number} targetStep - Non-negative integer step index.
	 */
	_seekToStep( targetStep ) {

		this._ensureInitialSnapshot();
		this._ensureCanonicalState();

		if ( this._currentStep === targetStep ) return;

		// Pick the closest cached snapshot <= targetStep (preferring current state if closer & <= targetStep)
		let bestSnap = null;
		let bestStep = - 1;

		if ( this._currentStep <= targetStep ) {

			bestStep = this._currentStep;

		}

		for ( const [ stepKey, snap ] of this._snapshots.entries() ) {

			if ( stepKey <= targetStep && stepKey > bestStep ) {

				bestStep = stepKey;
				bestSnap = snap;

			}

		}

		if ( bestSnap !== null ) {

			this._restoreSnapshot( bestSnap );

		} else if ( this._currentStep > targetStep ) {

			// Fallback to guaranteed step 0 snapshot
			const snap0 = this._snapshots.get( 0 );
			if ( snap0 ) this._restoreSnapshot( snap0 );

		}

		while ( this._currentStep < targetStep ) {

			this._advanceSingleFixedStep();

		}

	}

	/**
	 * Applies linear / quaternion-slerp display interpolation between two adjacent step snapshots
	 * for sub-frame motion blur sampling without mutating the canonical integer-step cache.
	 *
	 * @private
	 * @param {Object} snapA - Snapshot at step `k`.
	 * @param {Object} snapB - Snapshot at step `k + 1`.
	 * @param {number} alpha - Interpolation factor in `(0, 1)`.
	 */
	_applyInterpolatedDisplay( snapA, snapB, alpha ) {

		const invAlpha = 1 - alpha;

		for ( let i = 0; i < this.cloths.length; i ++ ) {

			const c = this.cloths[ i ];
			const pa = snapA.cloths[ i ].positions;
			const pb = snapB.cloths[ i ].positions;
			const dst = c.positions;

			for ( let k = 0; k < dst.length; k ++ ) {

				dst[ k ] = pa[ k ] * invAlpha + pb[ k ] * alpha;

			}

		}

		for ( let i = 0; i < this.softBodies.length; i ++ ) {

			const s = this.softBodies[ i ];
			const pa = snapA.softBodies[ i ].positions;
			const pb = snapB.softBodies[ i ].positions;
			const dst = s.positions;

			for ( let k = 0; k < dst.length; k ++ ) {

				dst[ k ] = pa[ k ] * invAlpha + pb[ k ] * alpha;

			}

		}

		const ra = snapA.rigidBodies;
		const rb = snapB.rigidBodies;

		for ( let i = 0; i < this.rigidBodies.length; i ++ ) {

			const body = this.rigidBodies[ i ];
			const o = i * 13;

			body.position.set(
				ra[ o ] * invAlpha + rb[ o ] * alpha,
				ra[ o + 1 ] * invAlpha + rb[ o + 1 ] * alpha,
				ra[ o + 2 ] * invAlpha + rb[ o + 2 ] * alpha
			);
			body.velocity.set(
				ra[ o + 3 ] * invAlpha + rb[ o + 3 ] * alpha,
				ra[ o + 4 ] * invAlpha + rb[ o + 4 ] * alpha,
				ra[ o + 5 ] * invAlpha + rb[ o + 5 ] * alpha
			);

			_q1.set( ra[ o + 6 ], ra[ o + 7 ], ra[ o + 8 ], ra[ o + 9 ] );
			_q2.set( rb[ o + 6 ], rb[ o + 7 ], rb[ o + 8 ], rb[ o + 9 ] );
			body.quaternion.copy( _q1 ).slerp( _q2, alpha );

			body.angularVelocity.set(
				ra[ o + 10 ] * invAlpha + rb[ o + 10 ] * alpha,
				ra[ o + 11 ] * invAlpha + rb[ o + 11 ] * alpha,
				ra[ o + 12 ] * invAlpha + rb[ o + 12 ] * alpha
			);

		}

		this._displayIsInterpolated = true;
		this._syncAllVisuals();

	}

	/**
	 * Advances the simulation forward by `dt` seconds using fixed-timestep sub-stepping
	 * and syncs all Three.js meshes and rigid-body transforms.
	 *
	 * @param {number} dt - Elapsed time in seconds.
	 * @return {PhysicsWorld} This instance for chaining.
	 */
	step( dt ) {

		if ( ! Number.isFinite( dt ) || dt <= 0 ) return this;

		this._ensureInitialSnapshot();
		this._ensureCanonicalState();
		this._interpStep = - 1;
		this._interpSnapA = null;
		this._interpSnapB = null;

		this._accumulator += dt;
		let stepped = false;

		while ( this._accumulator + 1e-9 >= this.fixedDt ) {

			this._advanceSingleFixedStep();
			this._accumulator = Math.max( 0, this._accumulator - this.fixedDt );
			stepped = true;

		}

		if ( stepped ) {

			this._syncAllVisuals();

		}

		return this;

	}

	/**
	 * Deterministically evaluates the entire physics world at `timeSeconds`.
	 *
	 * Uses periodic keyframe snapshot caching and exact fixed-step replay so random seeks
	 * (forward, backward, or sub-frame motion-blur samples) produce bit-for-bit identical
	 * positions, normals, and rigid-body transforms every time.
	 *
	 * @param {number} timeSeconds - Timeline timestamp in seconds (clamped to `>= 0`).
	 * @return {PhysicsWorld} This instance for chaining.
	 */
	evaluate( timeSeconds ) {

		const t = ( typeof timeSeconds === 'number' && Number.isFinite( timeSeconds ) && timeSeconds > 0 ) ? timeSeconds : 0;
		this._ensureInitialSnapshot();
		this._accumulator = 0;

		const exactSteps = t / this.fixedDt;
		let k = Math.floor( exactSteps );
		let alpha = exactSteps - k;

		if ( alpha < 1e-9 ) {

			alpha = 0;

		} else if ( 1 - alpha < 1e-9 ) {

			k += 1;
			alpha = 0;

		}

		if ( alpha === 0 ) {

			this._seekToStep( k );
			this.time = k * this.fixedDt;
			this._syncAllVisuals();
			return this;

		}

		// Sub-frame timestamp between integer steps k and k + 1 (smooth motion-blur safe)
		if ( this._interpStep !== k || this._interpSnapA === null || this._interpSnapB === null ) {

			this._seekToStep( k );
			const snapA = this._captureSnapshot( k );
			this._advanceSingleFixedStep();
			const snapB = this._captureSnapshot( k + 1 );
			// Keep canonical timeline pinned cleanly at step k
			this._restoreSnapshot( snapA );
			this._interpStep = k;
			this._interpSnapA = snapA;
			this._interpSnapB = snapB;

		}

		this._applyInterpolatedDisplay( this._interpSnapA, this._interpSnapB, alpha );
		this.time = t;
		return this;

	}

	/**
	 * Resets all bodies back to their exact initial `t = 0` snapshot and syncs visuals.
	 *
	 * @return {PhysicsWorld} This instance for chaining.
	 */
	reset() {

		if ( this._hasInitialSnapshot ) {

			const snap0 = this._snapshots.get( 0 );
			this._snapshots.clear();
			this._snapshots.set( 0, snap0 );
			this._restoreSnapshot( snap0 );

		} else {

			this._currentStep = 0;
			this.time = 0;

		}

		this._accumulator = 0;
		this._displayIsInterpolated = false;
		this._interpStep = - 1;
		this._interpSnapA = null;
		this._interpSnapB = null;
		this._syncAllVisuals();
		return this;

	}

	/**
	 * Disposes owned cloth and soft-body GPU resources and clears snapshots.
	 */
	dispose() {

		for ( let i = 0; i < this.cloths.length; i ++ ) this.cloths[ i ].dispose();
		for ( let i = 0; i < this.softBodies.length; i ++ ) this.softBodies[ i ].dispose();
		this._snapshots.clear();
		this._interpSnapA = null;
		this._interpSnapB = null;

	}

}

export {
	PhysicsWorld,
	ClothBody,
	SoftBody,
	RigidBody,
	setPhysicsWasmBridge,
	getPhysicsWasmBridge
};
