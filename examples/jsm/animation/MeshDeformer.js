/**
 * Non-Destructive Real-Time & Offline Cinema Mesh Deformer Stack for Rusty3JS.
 *
 * Unifies Blender's SimpleDeform analytical space warps (Barr 1984: `BEND`, `TWIST`,
 * `TAPER`, `STRETCH`), Autodesk Maya's tri-variate Bernstein-Bézier Free-Form
 * Deformation cage (Sederberg & Parry 1986: `Lattice3D` / `LATTICE_FFD`), and
 * Pixar / *Spider-Man: Into the Spider-Verse* directional trailing action smears
 * (`SMEAR_MOTION`) in a single zero-allocation in-place modifier pipeline.
 *
 * 100% WebGL + WebGPU safe (imports strictly from `'three'`), non-destructive rest
 * buffer snapshots, zero per-frame heap allocations in `evaluate( timeSeconds, dynamicOverrides )`,
 * and in-place smooth vertex normal recomputation.
 *
 * @module MeshDeformer
 */

import {
	Box3,
	MathUtils,
	Vector3
} from 'three';

// Module-scoped scratch vectors for zero-allocation evaluation
const _vAxis = /*@__PURE__*/ new Vector3();
const _vOrthoU = /*@__PURE__*/ new Vector3();
const _vOrthoW = /*@__PURE__*/ new Vector3();
const _vCenter = /*@__PURE__*/ new Vector3();
const _vDir = /*@__PURE__*/ new Vector3();
const _vOffset = /*@__PURE__*/ new Vector3();

/**
 * Frozen enumeration of all supported non-destructive mesh deformation modes.
 *
 * @constant
 * @type {Readonly<{BEND: string, TWIST: string, TAPER: string, STRETCH: string, SMEAR_MOTION: string, LATTICE_FFD: string}>}
 */
export const DEFORM_MODES = Object.freeze( {
	BEND: 'BEND',
	TWIST: 'TWIST',
	TAPER: 'TAPER',
	STRETCH: 'STRETCH',
	SMEAR_MOTION: 'SMEAR_MOTION',
	LATTICE_FFD: 'LATTICE_FFD'
} );

/**
 * Computes exact binomial coefficient `C( n, k )` for Bernstein polynomial weights.
 *
 * @private
 * @param {number} n - Polynomial degree.
 * @param {number} k - Basis index `0 .. n`.
 * @return {number} Binomial coefficient.
 */
function _binomial( n, k ) {

	if ( k < 0 || k > n ) return 0;
	if ( k === 0 || k === n ) return 1;
	const kk = Math.min( k, n - k );
	let res = 1;

	for ( let i = 1; i <= kk; i ++ ) {

		res = ( res * ( n - kk + i ) ) / i;

	}

	return res;

}

/**
 * Precomputes binomial coefficients `C( count - 1, i )` into a `Float64Array`.
 *
 * @private
 * @param {number} count - Number of control points along an axis (`>= 2`).
 * @return {Float64Array} Binomial coefficient table.
 */
function _buildBinomialTable( count ) {

	const deg = count - 1;
	const table = new Float64Array( count );

	for ( let i = 0; i < count; i ++ ) {

		table[ i ] = _binomial( deg, i );

	}

	return table;

}

/**
 * Evaluates all Bernstein basis functions of degree `count - 1` at `t in [ 0, 1 ]`
 * into preallocated `out` with zero heap allocations.
 *
 * @private
 * @param {number} t - Parameter in `[ 0, 1 ]`.
 * @param {number} count - Control point count along axis.
 * @param {Float64Array} binom - Precomputed binomial coefficients.
 * @param {Float64Array} out - Output basis array of length `count`.
 */
function _evalBernsteinBasis( t, count, binom, out ) {

	const deg = count - 1;
	const tc = MathUtils.clamp( t, 0, 1 );
	const omt = 1 - tc;

	for ( let i = 0; i < count; i ++ ) {

		out[ i ] = binom[ i ] * Math.pow( omt, deg - i ) * Math.pow( tc, i );

	}

}

/**
 * Reads a vector-like value (`Vector3`, `[ x, y, z ]`, `{ x, y, z }`) into `out`.
 *
 * @private
 * @param {any} input - Vector-like source.
 * @param {number} fx - Fallback X.
 * @param {number} fy - Fallback Y.
 * @param {number} fz - Fallback Z.
 * @param {Vector3} out - Target vector.
 * @return {Vector3} Populated `out`.
 */
function _readVec3( input, fx, fy, fz, out ) {

	if ( input && input.isVector3 ) {

		return out.copy( input );

	}

	if ( Array.isArray( input ) && input.length >= 3 ) {

		return out.set(
			Number.isFinite( input[ 0 ] ) ? input[ 0 ] : fx,
			Number.isFinite( input[ 1 ] ) ? input[ 1 ] : fy,
			Number.isFinite( input[ 2 ] ) ? input[ 2 ] : fz
		);

	}

	if ( input && typeof input === 'object' && 'x' in input ) {

		return out.set(
			Number.isFinite( input.x ) ? input.x : fx,
			Number.isFinite( input.y ) ? input.y : fy,
			Number.isFinite( input.z ) ? input.z : fz
		);

	}

	return out.set( fx, fy, fz );

}

/**
 * Resolves a canonical axis name (`'x'`, `'y'`, or `'z'`) from string or vector input.
 *
 * @private
 * @param {any} axis - Requested axis.
 * @return {string} Canonical lowercase axis `'x'`, `'y'`, or `'z'`.
 */
function _resolveAxisKey( axis ) {

	if ( typeof axis === 'string' ) {

		const a = axis.trim().toLowerCase();
		if ( a === 'x' || a === 'y' || a === 'z' ) return a;

	}

	return 'y';

}

/**
 * Builds an orthonormal right-handed deformation basis `( eU, eAxis, eW )` aligned
 * to `axisKey` (`'x' | 'y' | 'z'`) with optional bend-direction hint `dirHint`.
 *
 * @private
 * @param {string} axisKey - Primary deformation axis (`'x'`, `'y'`, `'z'`).
 * @param {?Vector3} dirHint - Optional preferred transverse direction for `eU`.
 * @param {Vector3} eAxis - Output primary axis unit vector.
 * @param {Vector3} eU - Output primary transverse unit vector.
 * @param {Vector3} eW - Output secondary transverse unit vector.
 */
function _buildAxisBasis( axisKey, dirHint, eAxis, eU, eW ) {

	if ( axisKey === 'x' ) {

		eAxis.set( 1, 0, 0 );
		eU.set( 0, 1, 0 );

	} else if ( axisKey === 'z' ) {

		eAxis.set( 0, 0, 1 );
		eU.set( 0, 1, 0 );

	} else {

		eAxis.set( 0, 1, 0 );
		eU.set( 1, 0, 0 );

	}

	if ( dirHint && dirHint.lengthSq() > 1e-8 ) {

		// Project direction hint orthogonal to eAxis
		const dot = dirHint.dot( eAxis );
		_vDir.copy( dirHint ).addScaledVector( eAxis, - dot );

		if ( _vDir.lengthSq() > 1e-8 ) {

			eU.copy( _vDir ).normalize();

		}

	}

	eW.crossVectors( eAxis, eU ).normalize();

}

/**
 * Recomputes smooth area-weighted vertex normals directly into `normArr` with zero
 * heap allocations, gracefully preserving `restNormArr` on degenerate triangles.
 *
 * @private
 * @param {Float32Array} posArr - Current deformed position buffer (`3 * vertexCount`).
 * @param {Float32Array} normArr - Output normal buffer (`3 * vertexCount`).
 * @param {?(Uint16Array|Uint32Array)} indexArr - Optional triangle index buffer.
 * @param {Float32Array} restNormArr - Snapshotted rest normals used as fallback.
 */
function _recomputeNormalsInPlace( posArr, normArr, indexArr, restNormArr ) {

	const vertCount = ( posArr.length / 3 ) | 0;

	if ( indexArr !== null ) {

		normArr.fill( 0 );

		for ( let i = 0, il = indexArr.length; i < il; i += 3 ) {

			const iA = indexArr[ i ] * 3;
			const iB = indexArr[ i + 1 ] * 3;
			const iC = indexArr[ i + 2 ] * 3;

			const ax = posArr[ iA ];
			const ay = posArr[ iA + 1 ];
			const az = posArr[ iA + 2 ];
			const bx = posArr[ iB ];
			const by = posArr[ iB + 1 ];
			const bz = posArr[ iB + 2 ];
			const cx = posArr[ iC ];
			const cy = posArr[ iC + 1 ];
			const cz = posArr[ iC + 2 ];

			const cbX = cx - bx;
			const cbY = cy - by;
			const cbZ = cz - bz;
			const abX = ax - bx;
			const abY = ay - by;
			const abZ = az - bz;

			const nx = cbY * abZ - cbZ * abY;
			const ny = cbZ * abX - cbX * abZ;
			const nz = cbX * abY - cbY * abX;

			normArr[ iA ] += nx;
			normArr[ iA + 1 ] += ny;
			normArr[ iA + 2 ] += nz;
			normArr[ iB ] += nx;
			normArr[ iB + 1 ] += ny;
			normArr[ iB + 2 ] += nz;
			normArr[ iC ] += nx;
			normArr[ iC + 1 ] += ny;
			normArr[ iC + 2 ] += nz;

		}

		for ( let v = 0; v < vertCount; v ++ ) {

			const o = v * 3;
			const nx = normArr[ o ];
			const ny = normArr[ o + 1 ];
			const nz = normArr[ o + 2 ];
			const lenSq = nx * nx + ny * ny + nz * nz;

			if ( lenSq > 1e-16 ) {

				const inv = 1 / Math.sqrt( lenSq );
				normArr[ o ] = nx * inv;
				normArr[ o + 1 ] = ny * inv;
				normArr[ o + 2 ] = nz * inv;

			} else {

				normArr[ o ] = restNormArr[ o ];
				normArr[ o + 1 ] = restNormArr[ o + 1 ];
				normArr[ o + 2 ] = restNormArr[ o + 2 ];

			}

		}

	} else {

		// Non-indexed triangle soup: compute per-triangle face normals cleanly
		for ( let v = 0; v + 2 < vertCount; v += 3 ) {

			const iA = v * 3;
			const iB = iA + 3;
			const iC = iA + 6;

			const cbX = posArr[ iC ] - posArr[ iB ];
			const cbY = posArr[ iC + 1 ] - posArr[ iB + 1 ];
			const cbZ = posArr[ iC + 2 ] - posArr[ iB + 2 ];
			const abX = posArr[ iA ] - posArr[ iB ];
			const abY = posArr[ iA + 1 ] - posArr[ iB + 1 ];
			const abZ = posArr[ iA + 2 ] - posArr[ iB + 2 ];

			let nx = cbY * abZ - cbZ * abY;
			let ny = cbZ * abX - cbX * abZ;
			let nz = cbX * abY - cbY * abX;
			const lenSq = nx * nx + ny * ny + nz * nz;

			if ( lenSq > 1e-16 ) {

				const inv = 1 / Math.sqrt( lenSq );
				nx *= inv;
				ny *= inv;
				nz *= inv;
				normArr[ iA ] = nx;
				normArr[ iA + 1 ] = ny;
				normArr[ iA + 2 ] = nz;
				normArr[ iB ] = nx;
				normArr[ iB + 1 ] = ny;
				normArr[ iB + 2 ] = nz;
				normArr[ iC ] = nx;
				normArr[ iC + 1 ] = ny;
				normArr[ iC + 2 ] = nz;

			} else {

				normArr[ iA ] = restNormArr[ iA ];
				normArr[ iA + 1 ] = restNormArr[ iA + 1 ];
				normArr[ iA + 2 ] = restNormArr[ iA + 2 ];
				normArr[ iB ] = restNormArr[ iB ];
				normArr[ iB + 1 ] = restNormArr[ iB + 1 ];
				normArr[ iB + 2 ] = restNormArr[ iB + 2 ];
				normArr[ iC ] = restNormArr[ iC ];
				normArr[ iC + 1 ] = restNormArr[ iC + 1 ];
				normArr[ iC + 2 ] = restNormArr[ iC + 2 ];

			}

		}

	}

}

/**
 * Regular `( nx, ny, nz )` trivariate Bernstein-Bézier Free-Form Deformation (FFD)
 * control cage (Sederberg & Parry 1986; Autodesk Maya FFD Lattice / Blender Lattice).
 *
 * Defaults to a `3 x 3 x 3` cage (tri-quadratic; `4 x 4 x 4` yields exact tri-cubic
 * Bézier volume deformation). Zero heap allocations during `evaluateOffset` and
 * `evaluatePoint` when `target` is supplied.
 */
export class Lattice3D {

	/**
	 * Constructs a new `Lattice3D` FFD control cage.
	 *
	 * @param {(number|Object)} [nx=3] - Control points along X (`>= 2`), or options object `{ nx, ny, nz, bounds }`.
	 * @param {number} [ny=3] - Control points along Y (`>= 2`).
	 * @param {number} [nz=3] - Control points along Z (`>= 2`).
	 * @param {?Box3} [bounds=null] - Optional explicit spatial `Box3` cage bounds.
	 */
	constructor( nx = 3, ny = 3, nz = 3, bounds = null ) {

		let rx = nx;
		let ry = ny;
		let rz = nz;
		let rBounds = bounds;

		if ( nx && typeof nx === 'object' ) {

			rx = nx.nx !== undefined ? nx.nx : 3;
			ry = nx.ny !== undefined ? nx.ny : 3;
			rz = nx.nz !== undefined ? nx.nz : 3;
			rBounds = nx.bounds || null;

		}

		/**
		 * Runtime type discriminator.
		 *
		 * @type {boolean}
		 * @readonly
		 */
		this.isLattice3D = true;

		/**
		 * Number of control points along X.
		 *
		 * @type {number}
		 * @readonly
		 */
		this.nx = Math.max( 2, Math.round( Number( rx ) || 3 ) );

		/**
		 * Number of control points along Y.
		 *
		 * @type {number}
		 * @readonly
		 */
		this.ny = Math.max( 2, Math.round( Number( ry ) || 3 ) );

		/**
		 * Number of control points along Z.
		 *
		 * @type {number}
		 * @readonly
		 */
		this.nz = Math.max( 2, Math.round( Number( rz ) || 3 ) );

		/**
		 * Spatial bounding box mapped to normalized cage coordinates `( u, v, w ) in [ 0, 1 ]^3`.
		 * Defaults to unit cube `[ 0, 1 ]^3` until explicitly configured via `setBounds`.
		 *
		 * @type {Box3}
		 */
		this.bounds = new Box3( new Vector3( 0, 0, 0 ), new Vector3( 1, 1, 1 ) );

		/**
		 * Whether caller explicitly bound this lattice to world/local `Box3` bounds.
		 *
		 * @private
		 * @type {boolean}
		 */
		this._hasExplicitBounds = false;

		if ( rBounds && rBounds.isBox3 && ! rBounds.isEmpty() ) {

			this.bounds.copy( rBounds );
			this._hasExplicitBounds = true;

		}

		const total = this.nx * this.ny * this.nz;

		/**
		 * Flat control point displacement offset buffer (`[ dx, dy, dz, ... ]`).
		 *
		 * @private
		 * @type {Float32Array}
		 */
		this._offsets = new Float32Array( total * 3 );

		/**
		 * Precomputed binomial coefficient tables along X, Y, Z.
		 *
		 * @private
		 * @type {Float64Array}
		 */
		this._binomX = _buildBinomialTable( this.nx );
		this._binomY = _buildBinomialTable( this.ny );
		this._binomZ = _buildBinomialTable( this.nz );

		/**
		 * Preallocated Bernstein basis scratch buffers for zero-allocation evaluation.
		 *
		 * @private
		 * @type {Float64Array}
		 */
		this._bu = new Float64Array( this.nx );
		this._bv = new Float64Array( this.ny );
		this._bw = new Float64Array( this.nz );

	}

	/**
	 * Computes the flat offset index for control point `( ix, iy, iz )`.
	 *
	 * @private
	 * @param {number} ix - X index in `[ 0, nx - 1 ]`.
	 * @param {number} iy - Y index in `[ 0, ny - 1 ]`.
	 * @param {number} iz - Z index in `[ 0, nz - 1 ]`.
	 * @return {number} Flat float offset (`index * 3`), or `-1` if out of range.
	 */
	_indexOf( ix, iy, iz ) {

		const cx = Math.round( ix );
		const cy = Math.round( iy );
		const cz = Math.round( iz );

		if ( cx < 0 || cx >= this.nx || cy < 0 || cy >= this.ny || cz < 0 || cz >= this.nz ) {

			return - 1;

		}

		return ( ( cx * this.ny + cy ) * this.nz + cz ) * 3;

	}

	/**
	 * Sets explicit spatial bounding box for this FFD lattice cage.
	 *
	 * @param {(Box3|Vector3|Array<number>)} boxOrMin - `Box3` or min corner vector.
	 * @param {(Vector3|Array<number>)} [max] - Max corner vector when first argument is min corner.
	 * @return {Lattice3D} This lattice for chaining.
	 */
	setBounds( boxOrMin, max ) {

		if ( boxOrMin && boxOrMin.isBox3 ) {

			this.bounds.copy( boxOrMin );
			this._hasExplicitBounds = true;

		} else if ( boxOrMin && max ) {

			_readVec3( boxOrMin, 0, 0, 0, this.bounds.min );
			_readVec3( max, 1, 1, 1, this.bounds.max );
			this._hasExplicitBounds = true;

		}

		return this;

	}

	/**
	 * Sets the displacement offset `( dx, dy, dz )` of control cage node `( ix, iy, iz )`.
	 *
	 * @param {number} ix - Control index along X (`0 .. nx - 1`).
	 * @param {number} iy - Control index along Y (`0 .. ny - 1`).
	 * @param {number} iz - Control index along Z (`0 .. nz - 1`).
	 * @param {(number|Vector3|Array<number>)} dx - X offset, or vector `[ dx, dy, dz ]`.
	 * @param {number} [dy=0] - Y offset.
	 * @param {number} [dz=0] - Z offset.
	 * @return {Lattice3D} This lattice for chaining.
	 */
	setControlOffset( ix, iy, iz, dx, dy = 0, dz = 0 ) {

		const idx = this._indexOf( ix, iy, iz );
		if ( idx < 0 ) return this;

		if ( dx && typeof dx === 'object' ) {

			_readVec3( dx, 0, 0, 0, _vOffset );
			this._offsets[ idx ] = _vOffset.x;
			this._offsets[ idx + 1 ] = _vOffset.y;
			this._offsets[ idx + 2 ] = _vOffset.z;

		} else {

			this._offsets[ idx ] = Number.isFinite( dx ) ? dx : 0;
			this._offsets[ idx + 1 ] = Number.isFinite( dy ) ? dy : 0;
			this._offsets[ idx + 2 ] = Number.isFinite( dz ) ? dz : 0;

		}

		return this;

	}

	/**
	 * Adds an incremental displacement `( dx, dy, dz )` to control cage node `( ix, iy, iz )`.
	 *
	 * @param {number} ix - Control index along X.
	 * @param {number} iy - Control index along Y.
	 * @param {number} iz - Control index along Z.
	 * @param {number} dx - Delta X offset.
	 * @param {number} [dy=0] - Delta Y offset.
	 * @param {number} [dz=0] - Delta Z offset.
	 * @return {Lattice3D} This lattice for chaining.
	 */
	addControlOffset( ix, iy, iz, dx, dy = 0, dz = 0 ) {

		const idx = this._indexOf( ix, iy, iz );
		if ( idx < 0 ) return this;

		this._offsets[ idx ] += Number.isFinite( dx ) ? dx : 0;
		this._offsets[ idx + 1 ] += Number.isFinite( dy ) ? dy : 0;
		this._offsets[ idx + 2 ] += Number.isFinite( dz ) ? dz : 0;
		return this;

	}

	/**
	 * Reads the current displacement offset of control node `( ix, iy, iz )` into `target`.
	 *
	 * @param {number} ix - Control index along X.
	 * @param {number} iy - Control index along Y.
	 * @param {number} iz - Control index along Z.
	 * @param {Vector3} [target=new Vector3()] - Destination vector.
	 * @return {Vector3} Populated offset vector.
	 */
	getControlOffset( ix, iy, iz, target = new Vector3() ) {

		const idx = this._indexOf( ix, iy, iz );
		if ( idx < 0 ) return target.set( 0, 0, 0 );

		return target.set(
			this._offsets[ idx ],
			this._offsets[ idx + 1 ],
			this._offsets[ idx + 2 ]
		);

	}

	/**
	 * Resets all control cage displacement offsets to `( 0, 0, 0 )`.
	 *
	 * @return {Lattice3D} This lattice for chaining.
	 */
	reset() {

		this._offsets.fill( 0 );
		return this;

	}

	/**
	 * Evaluates only the trivariate Bernstein-Bézier displacement offset at normalized
	 * lattice coordinates `( u, v, w ) in [ 0, 1 ]^3` with zero heap allocations.
	 *
	 * @param {number} u - Normalized X coordinate in `[ 0, 1 ]`.
	 * @param {number} v - Normalized Y coordinate in `[ 0, 1 ]`.
	 * @param {number} w - Normalized Z coordinate in `[ 0, 1 ]`.
	 * @param {Vector3} [target=new Vector3()] - Output vector receiving displacement offset.
	 * @return {Vector3} Populated displacement vector.
	 */
	evaluateOffset( u, v, w, target = new Vector3() ) {

		const nx = this.nx;
		const ny = this.ny;
		const nz = this.nz;
		const bu = this._bu;
		const bv = this._bv;
		const bw = this._bw;
		const offsets = this._offsets;

		_evalBernsteinBasis( u, nx, this._binomX, bu );
		_evalBernsteinBasis( v, ny, this._binomY, bv );
		_evalBernsteinBasis( w, nz, this._binomZ, bw );

		let ox = 0;
		let oy = 0;
		let oz = 0;
		let ptr = 0;

		for ( let i = 0; i < nx; i ++ ) {

			const bi = bu[ i ];

			for ( let j = 0; j < ny; j ++ ) {

				const bij = bi * bv[ j ];

				for ( let k = 0; k < nz; k ++ ) {

					const weight = bij * bw[ k ];
					ox += weight * offsets[ ptr ];
					oy += weight * offsets[ ptr + 1 ];
					oz += weight * offsets[ ptr + 2 ];
					ptr += 3;

				}

			}

		}

		return target.set( ox, oy, oz );

	}

	/**
	 * Evaluates the full deformed 3D position at normalized cage coordinates `( u, v, w )`
	 * (`restPoint( u, v, w ) + BernsteinOffset( u, v, w )`).
	 * Zero heap allocations when `target` is passed.
	 *
	 * @param {number} u - Normalized X coordinate in `[ 0, 1 ]`.
	 * @param {number} v - Normalized Y coordinate in `[ 0, 1 ]`.
	 * @param {number} w - Normalized Z coordinate in `[ 0, 1 ]`.
	 * @param {Vector3} [target=new Vector3()] - Destination vector.
	 * @return {Vector3} Deformed 3D position.
	 */
	evaluatePoint( u, v, w, target = new Vector3() ) {

		this.evaluateOffset( u, v, w, target );

		const min = this.bounds.min;
		const max = this.bounds.max;
		const rx = min.x + u * ( max.x - min.x );
		const ry = min.y + v * ( max.y - min.y );
		const rz = min.z + w * ( max.z - min.z );

		return target.set( rx + target.x, ry + target.y, rz + target.z );

	}

	/**
	 * Creates a deep clone of this `Lattice3D` including bounds and control offsets.
	 *
	 * @return {Lattice3D} Cloned lattice instance.
	 */
	clone() {

		const copy = new Lattice3D(
			this.nx,
			this.ny,
			this.nz,
			this._hasExplicitBounds ? this.bounds : null
		);
		copy._offsets.set( this._offsets );
		return copy;

	}

}

/**
 * Non-destructive ordered mesh deformer stack operating in-place on a `BufferGeometry`
 * with zero per-frame allocations during `evaluate( timeSeconds, dynamicOverrides )`.
 */
export class MeshDeformer {

	/**
	 * Constructs a `MeshDeformer` by snapshotting the target geometry's rest `position`
	 * and `normal` buffers once.
	 *
	 * @param {(BufferGeometry|Object)} geometryOrMesh - Target `BufferGeometry` or `Mesh` containing `.geometry`.
	 * @param {Object} [options={}] - Optional deformer configuration.
	 * @param {boolean} [options.recomputeNormals=true] - Recompute smooth vertex normals on every `evaluate()`.
	 * @param {boolean} [options.updateBounds=true] - Update existing `boundingBox` / `boundingSphere` in place.
	 */
	constructor( geometryOrMesh, options = {} ) {

		const geometry = ( geometryOrMesh && geometryOrMesh.isMesh )
			? geometryOrMesh.geometry
			: geometryOrMesh;

		if ( ! geometry || ! geometry.isBufferGeometry ) {

			throw new Error( 'MeshDeformer: Expected a valid BufferGeometry or Mesh with BufferGeometry.' );

		}

		const posAttr = geometry.getAttribute( 'position' );

		if ( ! posAttr || posAttr.itemSize !== 3 ) {

			throw new Error( 'MeshDeformer: Geometry must have a 3-component "position" attribute.' );

		}

		let normAttr = geometry.getAttribute( 'normal' );

		if ( ! normAttr || normAttr.count !== posAttr.count ) {

			geometry.computeVertexNormals();
			normAttr = geometry.getAttribute( 'normal' );

		}

		/**
		 * Runtime type discriminator.
		 *
		 * @type {boolean}
		 * @readonly
		 */
		this.isMeshDeformer = true;

		/**
		 * Target `BufferGeometry` mutated in-place during `evaluate()`.
		 *
		 * @type {BufferGeometry}
		 */
		this.geometry = geometry;

		/**
		 * Ordered array of registered deformation modifiers.
		 *
		 * @type {Array<Object>}
		 */
		this.modifiers = [];

		/**
		 * Whether to recompute smooth vertex normals in place during `evaluate()`.
		 *
		 * @type {boolean}
		 */
		this.recomputeNormals = options.recomputeNormals !== undefined ? Boolean( options.recomputeNormals ) : true;

		/**
		 * Whether to update `geometry.boundingBox` and `geometry.boundingSphere` in place when present.
		 *
		 * @type {boolean}
		 */
		this.updateBounds = options.updateBounds !== undefined ? Boolean( options.updateBounds ) : true;

		/**
		 * Immutable snapshot of rest vertex positions.
		 *
		 * @private
		 * @type {Float32Array}
		 */
		this._restPositions = new Float32Array( posAttr.array );

		/**
		 * Immutable snapshot of rest vertex normals.
		 *
		 * @private
		 * @type {Float32Array}
		 */
		this._restNormals = new Float32Array( normAttr.array );

		/**
		 * Cached rest bounding box computed once from `_restPositions`.
		 *
		 * @type {Box3}
		 */
		this.restBounds = new Box3();
		this.restCenter = new Vector3();
		this.restSize = new Vector3();

		let minX = Infinity;
		let minY = Infinity;
		let minZ = Infinity;
		let maxX = - Infinity;
		let maxY = - Infinity;
		let maxZ = - Infinity;
		const rp = this._restPositions;

		for ( let i = 0; i < rp.length; i += 3 ) {

			const x = rp[ i ];
			const y = rp[ i + 1 ];
			const z = rp[ i + 2 ];
			if ( x < minX ) minX = x;
			if ( y < minY ) minY = y;
			if ( z < minZ ) minZ = z;
			if ( x > maxX ) maxX = x;
			if ( y > maxY ) maxY = y;
			if ( z > maxZ ) maxZ = z;

		}

		if ( rp.length > 0 ) {

			this.restBounds.min.set( minX, minY, minZ );
			this.restBounds.max.set( maxX, maxY, maxZ );
			this.restBounds.getCenter( this.restCenter );
			this.restBounds.getSize( this.restSize );

		}

		/**
		 * Cached rest bounding sphere radius for zero-alloc `resetToRest()`.
		 *
		 * @private
		 * @type {number}
		 */
		let maxDistSq = 0;
		const rcx = this.restCenter.x;
		const rcy = this.restCenter.y;
		const rcz = this.restCenter.z;

		for ( let i = 0; i < rp.length; i += 3 ) {

			const dx = rp[ i ] - rcx;
			const dy = rp[ i + 1 ] - rcy;
			const dz = rp[ i + 2 ] - rcz;
			const dSq = dx * dx + dy * dy + dz * dz;
			if ( dSq > maxDistSq ) maxDistSq = dSq;

		}

		this._restBoundingRadius = Math.sqrt( maxDistSq );
		this._nextId = 1;
		this._disposed = false;

	}

	/**
	 * Appends a deformation modifier to the ordered stack.
	 *
	 * @param {Object} config - Modifier specification.
	 * @param {string} config.mode - One of {@link DEFORM_MODES} (`'BEND'`, `'TWIST'`, `'TAPER'`, `'STRETCH'`, `'SMEAR_MOTION'`, `'LATTICE_FFD'`).
	 * @param {string} [config.axis='y'] - Primary deformation axis (`'x'`, `'y'`, or `'z'`).
	 * @param {(number|Function)} [config.amount] - Deformation magnitude (radians for `BEND`/`TWIST`, factor for `TAPER`/`STRETCH`/`SMEAR_MOTION`, blend weight for `LATTICE_FFD`), or pure-time `( timeSeconds ) => number`.
	 * @param {(Vector3|Array<number>|Object)} [config.center] - Local deformation pivot (defaults to rest geometry center).
	 * @param {(Vector3|Array<number>|Object)} [config.direction] - Bend direction hint or velocity/motion direction for `SMEAR_MOTION`.
	 * @param {?Lattice3D} [config.lattice=null] - {@link Lattice3D} cage for `LATTICE_FFD`.
	 * @param {?number} [config.speed=null] - Optional explicit speed scalar for `SMEAR_MOTION`.
	 * @param {number} [config.taper=0.28] - Trailing perpendicular taper for `SMEAR_MOTION`.
	 * @param {number} [config.falloff=1.65] - Trailing falloff exponent for `SMEAR_MOTION`.
	 * @param {number} [config.bulge=0.0] - Optional parabolic waist bulge/pinch for `STRETCH`.
	 * @param {?Array<number>} [config.limits=null] - Optional `[ minFrac, maxFrac ]` axial limits in `[ 0, 1 ]` for `BEND`/`TWIST`.
	 * @param {string} [config.name] - Optional unique modifier identifier for keyed overrides.
	 * @param {boolean} [config.enabled=true] - Whether modifier is active.
	 * @return {MeshDeformer} This `MeshDeformer` for fluent chaining.
	 */
	addModifier( config ) {

		if ( this._disposed ) {

			throw new Error( 'MeshDeformer: Cannot addModifier() after dispose().' );

		}

		if ( ! config || typeof config !== 'object' ) {

			throw new Error( 'MeshDeformer: addModifier() expects a configuration object.' );

		}

		const modeKey = typeof config.mode === 'string' ? config.mode.trim().toUpperCase() : '';

		if ( ! DEFORM_MODES[ modeKey ] ) {

			throw new Error( `MeshDeformer: Unknown deform mode "${ config.mode }".` );

		}

		const id = this._nextId ++;
		const defaultAmount = ( modeKey === DEFORM_MODES.LATTICE_FFD || modeKey === DEFORM_MODES.SMEAR_MOTION ) ? 1.0 : 0.0;
		const hasCenter = config.center !== undefined && config.center !== null;
		const hasDirection = ( config.direction !== undefined && config.direction !== null )
			|| ( config.velocity !== undefined && config.velocity !== null );

		const centerVec = new Vector3().copy( this.restCenter );
		if ( hasCenter ) {

			_readVec3( config.center, this.restCenter.x, this.restCenter.y, this.restCenter.z, centerVec );

		}

		const dirVec = new Vector3( 0, 0, 0 );
		if ( hasDirection ) {

			_readVec3( config.direction !== undefined ? config.direction : config.velocity, 0, 0, 0, dirVec );

		}

		const entry = {
			id,
			name: typeof config.name === 'string' && config.name.length > 0 ? config.name : `${ modeKey }_${ id }`,
			mode: modeKey,
			axis: _resolveAxisKey( config.axis ),
			amount: config.amount !== undefined ? config.amount : defaultAmount,
			hasCenter,
			center: centerVec,
			hasDirection,
			direction: dirVec,
			lattice: config.lattice && config.lattice.isLattice3D ? config.lattice : null,
			speed: Number.isFinite( config.speed ) ? config.speed : null,
			taper: Number.isFinite( config.taper ) ? config.taper : 0.28,
			falloff: Number.isFinite( config.falloff ) ? Math.max( 0.25, config.falloff ) : 1.65,
			bulge: Number.isFinite( config.bulge ) ? config.bulge : 0.0,
			limits: Array.isArray( config.limits ) && config.limits.length >= 2 ? [ config.limits[ 0 ], config.limits[ 1 ] ] : null,
			enabled: config.enabled !== undefined ? Boolean( config.enabled ) : true
		};

		this.modifiers.push( entry );
		return this;

	}

	/**
	 * Resolves a modifier entry by zero-based index or modifier `name`.
	 *
	 * @param {(number|string)} indexOrName - Zero-based index or modifier name.
	 * @return {?Object} Matching modifier entry, or `null` if not found.
	 */
	getModifier( indexOrName ) {

		if ( typeof indexOrName === 'number' ) {

			const idx = Math.trunc( indexOrName );
			return ( idx >= 0 && idx < this.modifiers.length ) ? this.modifiers[ idx ] : null;

		}

		for ( let i = 0; i < this.modifiers.length; i ++ ) {

			if ( this.modifiers[ i ].name === indexOrName ) return this.modifiers[ i ];

		}

		return null;

	}

	/**
	 * Removes a modifier from the stack by index or name.
	 *
	 * @param {(number|string)} indexOrName - Zero-based index or modifier name.
	 * @return {MeshDeformer} This `MeshDeformer` for chaining.
	 */
	removeModifier( indexOrName ) {

		if ( typeof indexOrName === 'number' ) {

			const idx = Math.trunc( indexOrName );
			if ( idx >= 0 && idx < this.modifiers.length ) this.modifiers.splice( idx, 1 );
			return this;

		}

		for ( let i = 0; i < this.modifiers.length; i ++ ) {

			if ( this.modifiers[ i ].name === indexOrName ) {

				this.modifiers.splice( i, 1 );
				return this;

			}

		}

		return this;

	}

	/**
	 * Enables or disables a modifier by index or name.
	 *
	 * @param {(number|string)} indexOrName - Zero-based index or modifier name.
	 * @param {boolean} enabled - Active state.
	 * @return {MeshDeformer} This `MeshDeformer` for chaining.
	 */
	setModifierEnabled( indexOrName, enabled ) {

		const mod = this.getModifier( indexOrName );
		if ( mod ) mod.enabled = Boolean( enabled );
		return this;

	}

	/**
	 * Clears all modifiers from the stack.
	 *
	 * @return {MeshDeformer} This `MeshDeformer` for chaining.
	 */
	clearModifiers() {

		this.modifiers.length = 0;
		return this;

	}

	/**
	 * Resolves the active dynamic override object for modifier `mod` at stack index `index`
	 * with zero heap allocations.
	 *
	 * @private
	 * @param {Object} mod - Modifier entry.
	 * @param {number} index - Modifier index in stack.
	 * @param {?Object} dynamicOverrides - Caller override map, array, or flat override object.
	 * @return {?Object} Resolved per-modifier override object or `null`.
	 */
	_resolveOverride( mod, index, dynamicOverrides ) {

		if ( ! dynamicOverrides || typeof dynamicOverrides !== 'object' ) return null;

		if ( Array.isArray( dynamicOverrides ) ) {

			return dynamicOverrides[ index ] || null;

		}

		if ( mod.name && dynamicOverrides[ mod.name ] && typeof dynamicOverrides[ mod.name ] === 'object' ) {

			return dynamicOverrides[ mod.name ];

		}

		if ( dynamicOverrides[ mod.mode ] && typeof dynamicOverrides[ mod.mode ] === 'object' ) {

			return dynamicOverrides[ mod.mode ];

		}

		return dynamicOverrides;

	}

	/**
	 * Evaluates the ordered non-destructive modifier stack at pure time `timeSeconds`,
	 * updating vertex positions and smooth vertex normals in-place with zero per-frame
	 * heap allocations.
	 *
	 * @param {number} [timeSeconds=0] - Evaluation time in seconds (passed to callable `amount` curves).
	 * @param {?(Object|Array<Object>)} [dynamicOverrides=null] - Optional per-frame overrides:
	 *   flat `{ amount, direction, velocity, speed }`, keyed by modifier `name` or `mode`
	 *   (`{ BEND: { amount }, SMEAR_MOTION: { direction, speed } }`), or positional array.
	 * @return {MeshDeformer} This `MeshDeformer` for chaining.
	 */
	evaluate( timeSeconds = 0, dynamicOverrides = null ) {

		if ( this._disposed || ! this.geometry ) return this;

		const t = Number.isFinite( timeSeconds ) ? timeSeconds : 0;
		const posAttr = this.geometry.getAttribute( 'position' );
		const normAttr = this.geometry.getAttribute( 'normal' );
		const posArr = posAttr.array;
		const normArr = normAttr.array;
		const restPos = this._restPositions;
		const restNorm = this._restNormals;
		const vertCount = ( posArr.length / 3 ) | 0;

		// Non-destructive reset to exact rest positions before applying stack in order
		posArr.set( restPos );

		const mods = this.modifiers;
		const sizeX = Math.max( 1e-4, this.restSize.x );
		const sizeY = Math.max( 1e-4, this.restSize.y );
		const sizeZ = Math.max( 1e-4, this.restSize.z );
		const minB = this.restBounds.min;
		const maxB = this.restBounds.max;

		for ( let m = 0; m < mods.length; m ++ ) {

			const mod = mods[ m ];
			const ov = this._resolveOverride( mod, m, dynamicOverrides );

			const enabled = ( ov && ov.enabled !== undefined ) ? Boolean( ov.enabled ) : mod.enabled;
			if ( ! enabled ) continue;

			// Resolve amount (supports dynamic override, callable pure-time curve, or static number)
			let amountRaw = ( ov && ov.amount !== undefined ) ? ov.amount : mod.amount;
			if ( typeof amountRaw === 'function' ) amountRaw = amountRaw( t, mod );
			const amount = Number.isFinite( amountRaw ) ? amountRaw : 0;

			// Resolve pivot center
			if ( ov && ov.center !== undefined && ov.center !== null ) {

				_readVec3( ov.center, this.restCenter.x, this.restCenter.y, this.restCenter.z, _vCenter );

			} else if ( mod.hasCenter ) {

				_vCenter.copy( mod.center );

			} else {

				_vCenter.copy( this.restCenter );

			}

			const cx = _vCenter.x;
			const cy = _vCenter.y;
			const cz = _vCenter.z;

			if ( mod.mode === DEFORM_MODES.BEND ) {

				if ( Math.abs( amount ) < 1e-6 ) continue;

				const axisKey = ( ov && ov.axis !== undefined ) ? _resolveAxisKey( ov.axis ) : mod.axis;
				const span = axisKey === 'x' ? sizeX : ( axisKey === 'z' ? sizeZ : sizeY );

				let dirHint = null;

				if ( ov && ov.direction !== undefined && ov.direction !== null ) {

					_readVec3( ov.direction, 0, 0, 0, _vDir );
					dirHint = _vDir;

				} else if ( mod.hasDirection ) {

					dirHint = mod.direction;

				}

				_buildAxisBasis( axisKey, dirHint, _vAxis, _vOrthoU, _vOrthoW );

				const axX = _vAxis.x;
				const axY = _vAxis.y;
				const axZ = _vAxis.z;
				const uX = _vOrthoU.x;
				const uY = _vOrthoU.y;
				const uZ = _vOrthoU.z;
				const wX = _vOrthoW.x;
				const wY = _vOrthoW.y;
				const wZ = _vOrthoW.z;

				const limits = ( ov && Array.isArray( ov.limits ) && ov.limits.length >= 2 ) ? ov.limits : mod.limits;
				const hasLimits = limits !== null;
				const minAxisCoord = axisKey === 'x' ? minB.x : ( axisKey === 'z' ? minB.z : minB.y );
				const centerAxisCoord = axisKey === 'x' ? cx : ( axisKey === 'z' ? cz : cy );
				const sMinLim = hasLimits ? ( minAxisCoord + limits[ 0 ] * span - centerAxisCoord ) : - Infinity;
				const sMaxLim = hasLimits ? ( minAxisCoord + limits[ 1 ] * span - centerAxisCoord ) : Infinity;
				const effSpan = hasLimits ? Math.max( 1e-4, sMaxLim - sMinLim ) : span;

				const k = amount / effSpan;
				const R = 1 / k;

				for ( let i = 0; i < vertCount; i ++ ) {

					const o = i * 3;
					const dx = posArr[ o ] - cx;
					const dy = posArr[ o + 1 ] - cy;
					const dz = posArr[ o + 2 ] - cz;

					const s = dx * axX + dy * axY + dz * axZ;
					const u = dx * uX + dy * uY + dz * uZ;
					const w = dx * wX + dy * wY + dz * wZ;

					let sClamped = s;
					if ( sClamped < sMinLim ) sClamped = sMinLim;
					else if ( sClamped > sMaxLim ) sClamped = sMaxLim;

					const ds = s - sClamped;
					const theta = k * sClamped;
					const cosT = Math.cos( theta );
					const sinT = Math.sin( theta );
					const r = R - u;

					const uNew = R - r * cosT + ds * sinT;
					const sNew = r * sinT + ds * cosT;

					posArr[ o ] = cx + axX * sNew + uX * uNew + wX * w;
					posArr[ o + 1 ] = cy + axY * sNew + uY * uNew + wY * w;
					posArr[ o + 2 ] = cz + axZ * sNew + uZ * uNew + wZ * w;

				}

			} else if ( mod.mode === DEFORM_MODES.TWIST ) {

				if ( Math.abs( amount ) < 1e-6 ) continue;

				const axisKey = ( ov && ov.axis !== undefined ) ? _resolveAxisKey( ov.axis ) : mod.axis;
				const span = axisKey === 'x' ? sizeX : ( axisKey === 'z' ? sizeZ : sizeY );
				const invSpan = 1 / span;

				const limits = ( ov && Array.isArray( ov.limits ) && ov.limits.length >= 2 ) ? ov.limits : mod.limits;
				const hasLimits = limits !== null;
				const minAxisCoord = axisKey === 'x' ? minB.x : ( axisKey === 'z' ? minB.z : minB.y );
				const centerAxisCoord = axisKey === 'x' ? cx : ( axisKey === 'z' ? cz : cy );
				const sMinLim = hasLimits ? ( minAxisCoord + limits[ 0 ] * span - centerAxisCoord ) : - Infinity;
				const sMaxLim = hasLimits ? ( minAxisCoord + limits[ 1 ] * span - centerAxisCoord ) : Infinity;

				for ( let i = 0; i < vertCount; i ++ ) {

					const o = i * 3;
					const dx = posArr[ o ] - cx;
					const dy = posArr[ o + 1 ] - cy;
					const dz = posArr[ o + 2 ] - cz;

					let s = axisKey === 'x' ? dx : ( axisKey === 'z' ? dz : dy );
					if ( s < sMinLim ) s = sMinLim;
					else if ( s > sMaxLim ) s = sMaxLim;

					const theta = amount * s * invSpan;
					const cosT = Math.cos( theta );
					const sinT = Math.sin( theta );

					if ( axisKey === 'x' ) {

						posArr[ o + 1 ] = cy + dy * cosT - dz * sinT;
						posArr[ o + 2 ] = cz + dy * sinT + dz * cosT;

					} else if ( axisKey === 'z' ) {

						posArr[ o ] = cx + dx * cosT - dy * sinT;
						posArr[ o + 1 ] = cy + dx * sinT + dy * cosT;

					} else {

						posArr[ o ] = cx + dx * cosT - dz * sinT;
						posArr[ o + 2 ] = cz + dx * sinT + dz * cosT;

					}

				}

			} else if ( mod.mode === DEFORM_MODES.TAPER ) {

				if ( Math.abs( amount ) < 1e-6 ) continue;

				const axisKey = ( ov && ov.axis !== undefined ) ? _resolveAxisKey( ov.axis ) : mod.axis;
				const span = axisKey === 'x' ? sizeX : ( axisKey === 'z' ? sizeZ : sizeY );
				const invSpan = 1 / span;

				for ( let i = 0; i < vertCount; i ++ ) {

					const o = i * 3;
					const dx = posArr[ o ] - cx;
					const dy = posArr[ o + 1 ] - cy;
					const dz = posArr[ o + 2 ] - cz;

					const s = axisKey === 'x' ? dx : ( axisKey === 'z' ? dz : dy );
					const scale = Math.max( 0.02, 1 + amount * ( s * invSpan ) );

					if ( axisKey === 'x' ) {

						posArr[ o + 1 ] = cy + dy * scale;
						posArr[ o + 2 ] = cz + dz * scale;

					} else if ( axisKey === 'z' ) {

						posArr[ o ] = cx + dx * scale;
						posArr[ o + 1 ] = cy + dy * scale;

					} else {

						posArr[ o ] = cx + dx * scale;
						posArr[ o + 2 ] = cz + dz * scale;

					}

				}

			} else if ( mod.mode === DEFORM_MODES.STRETCH ) {

				if ( Math.abs( amount ) < 1e-6 ) continue;

				const axisKey = ( ov && ov.axis !== undefined ) ? _resolveAxisKey( ov.axis ) : mod.axis;
				const span = axisKey === 'x' ? sizeX : ( axisKey === 'z' ? sizeZ : sizeY );
				const invHalfSpan = 2 / span;
				const bulge = ( ov && Number.isFinite( ov.bulge ) ) ? ov.bulge : mod.bulge;

				const k = Math.max( 0.08, 1 + amount );
				const invSqrtK = 1 / Math.sqrt( k );

				for ( let i = 0; i < vertCount; i ++ ) {

					const o = i * 3;
					const dx = posArr[ o ] - cx;
					const dy = posArr[ o + 1 ] - cy;
					const dz = posArr[ o + 2 ] - cz;

					const s = axisKey === 'x' ? dx : ( axisKey === 'z' ? dz : dy );
					let perpScale = invSqrtK;

					if ( Math.abs( bulge ) > 1e-6 ) {

						const normS = MathUtils.clamp( s * invHalfSpan, - 1, 1 );
						const waist = 1 - normS * normS;
						perpScale = Math.max( 0.05, invSqrtK * ( 1 + bulge * ( invSqrtK - 1 ) * waist ) );

					}

					if ( axisKey === 'x' ) {

						posArr[ o ] = cx + dx * k;
						posArr[ o + 1 ] = cy + dy * perpScale;
						posArr[ o + 2 ] = cz + dz * perpScale;

					} else if ( axisKey === 'z' ) {

						posArr[ o ] = cx + dx * perpScale;
						posArr[ o + 1 ] = cy + dy * perpScale;
						posArr[ o + 2 ] = cz + dz * k;

					} else {

						posArr[ o ] = cx + dx * perpScale;
						posArr[ o + 1 ] = cy + dy * k;
						posArr[ o + 2 ] = cz + dz * perpScale;

					}

				}

			} else if ( mod.mode === DEFORM_MODES.SMEAR_MOTION ) {

				// Pixar / Spider-Verse trailing action smear along -velocityDirection
				if ( ov && ( ov.direction !== undefined || ov.velocity !== undefined ) ) {

					const rawDir = ov.direction !== undefined ? ov.direction : ov.velocity;

					if ( typeof rawDir === 'function' ) {

						rawDir( t, _vDir );

					} else {

						_readVec3( rawDir, 0, 0, 0, _vDir );

					}

				} else {

					_vDir.copy( mod.direction );

				}

				const dirLen = _vDir.length();
				if ( dirLen < 1e-6 ) continue;

				const invDirLen = 1 / dirLen;
				const vx = _vDir.x * invDirLen;
				const vy = _vDir.y * invDirLen;
				const vz = _vDir.z * invDirLen;

				const explicitSpeed = ( ov && Number.isFinite( ov.speed ) ) ? ov.speed : mod.speed;
				const effectiveSpeed = explicitSpeed !== null ? explicitSpeed : dirLen;
				const smearStrength = Math.max( 0, amount * Math.abs( effectiveSpeed ) );
				if ( smearStrength < 1e-6 ) continue;

				const taper = ( ov && Number.isFinite( ov.taper ) ) ? ov.taper : mod.taper;
				const falloff = ( ov && Number.isFinite( ov.falloff ) ) ? Math.max( 0.25, ov.falloff ) : mod.falloff;

				// Projected half-extent along motion axis for scale-invariant smear falloff
				const halfExtent = Math.max(
					1e-4,
					0.5 * ( Math.abs( vx ) * sizeX + Math.abs( vy ) * sizeY + Math.abs( vz ) * sizeZ )
				);
				const invHalfExtent = 1 / halfExtent;
				const taperAmt = MathUtils.clamp( taper, 0, 0.85 ) * Math.min( 1, smearStrength * 0.45 );

				for ( let i = 0; i < vertCount; i ++ ) {

					const o = i * 3;
					const dx = posArr[ o ] - cx;
					const dy = posArr[ o + 1 ] - cy;
					const dz = posArr[ o + 2 ] - cz;

					// Projection onto velocity direction (+1 = leading edge, -1 = trailing edge)
					const proj = dx * vx + dy * vy + dz * vz;
					const s = MathUtils.clamp( proj * invHalfExtent, - 1, 1 );

					// Leading face stays crisp (0 smear); trailing wake ramps smoothly to 1
					const rawTrail = MathUtils.clamp( ( 0.35 - s ) / 1.35, 0, 1 );
					if ( rawTrail <= 1e-6 ) continue;

					// Surface normal facing check boosts trailing back-faces for authentic 2D smear arcs
					const nDotV = restNorm[ o ] * vx + restNorm[ o + 1 ] * vy + restNorm[ o + 2 ] * vz;
					const normBoost = 0.65 + 0.35 * MathUtils.clamp( - nDotV, 0, 1 );
					const trailFactor = Math.pow( rawTrail, falloff ) * normBoost;

					// Stretch trailing vertices along -velocityDirection proportional to speed
					const stretchDist = smearStrength * trailFactor;

					// Subtle comic-book perpendicular wake taper toward the motion centerline
					const perpX = dx - proj * vx;
					const perpY = dy - proj * vy;
					const perpZ = dz - proj * vz;
					const perpScale = 1 - taperAmt * trailFactor;

					const newProj = proj - stretchDist;
					posArr[ o ] = cx + newProj * vx + perpX * perpScale;
					posArr[ o + 1 ] = cy + newProj * vy + perpY * perpScale;
					posArr[ o + 2 ] = cz + newProj * vz + perpZ * perpScale;

				}

			} else if ( mod.mode === DEFORM_MODES.LATTICE_FFD ) {

				const lattice = ( ov && ov.lattice && ov.lattice.isLattice3D ) ? ov.lattice : mod.lattice;
				if ( ! lattice || Math.abs( amount ) < 1e-6 ) continue;

				const lMin = lattice._hasExplicitBounds ? lattice.bounds.min : minB;
				const lMax = lattice._hasExplicitBounds ? lattice.bounds.max : maxB;
				const lMinX = lMin.x;
				const lMinY = lMin.y;
				const lMinZ = lMin.z;
				const invSpanX = 1 / Math.max( 1e-4, lMax.x - lMinX );
				const invSpanY = 1 / Math.max( 1e-4, lMax.y - lMinY );
				const invSpanZ = 1 / Math.max( 1e-4, lMax.z - lMinZ );

				for ( let i = 0; i < vertCount; i ++ ) {

					const o = i * 3;
					const px = posArr[ o ];
					const py = posArr[ o + 1 ];
					const pz = posArr[ o + 2 ];

					const u = MathUtils.clamp( ( px - lMinX ) * invSpanX, 0, 1 );
					const v = MathUtils.clamp( ( py - lMinY ) * invSpanY, 0, 1 );
					const w = MathUtils.clamp( ( pz - lMinZ ) * invSpanZ, 0, 1 );

					lattice.evaluateOffset( u, v, w, _vOffset );

					posArr[ o ] = px + _vOffset.x * amount;
					posArr[ o + 1 ] = py + _vOffset.y * amount;
					posArr[ o + 2 ] = pz + _vOffset.z * amount;

				}

			}

		}

		posAttr.needsUpdate = true;

		if ( this.recomputeNormals ) {

			const indexAttr = this.geometry.index;
			_recomputeNormalsInPlace( posArr, normArr, indexAttr ? indexAttr.array : null, restNorm );
			normAttr.needsUpdate = true;

		}

		// Update existing bounding volumes in place without allocating
		if ( this.updateBounds && ( this.geometry.boundingBox !== null || this.geometry.boundingSphere !== null ) ) {

			let bMinX = Infinity;
			let bMinY = Infinity;
			let bMinZ = Infinity;
			let bMaxX = - Infinity;
			let bMaxY = - Infinity;
			let bMaxZ = - Infinity;

			for ( let i = 0; i < posArr.length; i += 3 ) {

				const x = posArr[ i ];
				const y = posArr[ i + 1 ];
				const z = posArr[ i + 2 ];
				if ( x < bMinX ) bMinX = x;
				if ( y < bMinY ) bMinY = y;
				if ( z < bMinZ ) bMinZ = z;
				if ( x > bMaxX ) bMaxX = x;
				if ( y > bMaxY ) bMaxY = y;
				if ( z > bMaxZ ) bMaxZ = z;

			}

			if ( this.geometry.boundingBox !== null && posArr.length > 0 ) {

				this.geometry.boundingBox.min.set( bMinX, bMinY, bMinZ );
				this.geometry.boundingBox.max.set( bMaxX, bMaxY, bMaxZ );

			}

			if ( this.geometry.boundingSphere !== null && posArr.length > 0 ) {

				const scx = ( bMinX + bMaxX ) * 0.5;
				const scy = ( bMinY + bMaxY ) * 0.5;
				const scz = ( bMinZ + bMaxZ ) * 0.5;
				let maxR2 = 0;

				for ( let i = 0; i < posArr.length; i += 3 ) {

					const dx = posArr[ i ] - scx;
					const dy = posArr[ i + 1 ] - scy;
					const dz = posArr[ i + 2 ] - scz;
					const d2 = dx * dx + dy * dy + dz * dz;
					if ( d2 > maxR2 ) maxR2 = d2;

				}

				this.geometry.boundingSphere.center.set( scx, scy, scz );
				this.geometry.boundingSphere.radius = Math.sqrt( maxR2 );

			}

		}

		return this;

	}

	/**
	 * Restores the target geometry's `position` and `normal` attributes to their exact
	 * snapshotted rest pose with zero allocations.
	 *
	 * @return {MeshDeformer} This `MeshDeformer` for chaining.
	 */
	resetToRest() {

		if ( this._disposed || ! this.geometry ) return this;

		const posAttr = this.geometry.getAttribute( 'position' );
		const normAttr = this.geometry.getAttribute( 'normal' );

		posAttr.array.set( this._restPositions );
		posAttr.needsUpdate = true;

		normAttr.array.set( this._restNormals );
		normAttr.needsUpdate = true;

		if ( this.geometry.boundingBox !== null ) {

			this.geometry.boundingBox.copy( this.restBounds );

		}

		if ( this.geometry.boundingSphere !== null ) {

			this.geometry.boundingSphere.center.copy( this.restCenter );
			this.geometry.boundingSphere.radius = this._restBoundingRadius;

		}

		return this;

	}

	/**
	 * Releases internal rest-pose snapshots and detaches the deformer from the target
	 * geometry (leaving the caller's external `BufferGeometry` intact). Idempotent.
	 */
	dispose() {

		if ( this._disposed ) return;
		this._disposed = true;
		this.modifiers.length = 0;
		this._restPositions = null;
		this._restNormals = null;
		this.geometry = null;

	}

}
