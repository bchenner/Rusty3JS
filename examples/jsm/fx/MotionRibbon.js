/**
 * Pure-time deterministic 3D kinetic motion ribbon / sword slash / light trail mesh generator.
 *
 * Unlike stateful ring-buffer trails that corrupt on random-access frame seeking or sub-frame
 * motion-blur accumulation, `MotionRibbon` evaluates an analytical `samplePosition(t, target)`
 * callback or Three.js `Curve` backward across `[ max(minTime, time - trailDuration), time ]`.
 * Seeking to any timestamp yields bit-for-bit identical vertices, normals, colors, and bounds
 * with zero per-frame allocations.
 *
 * 100% WebGL + WebGPU safe (imports exclusively from `'three'`).
 *
 * @module MotionRibbon
 */

import {
	AdditiveBlending,
	BufferAttribute,
	BufferGeometry,
	Color,
	DoubleSide,
	DynamicDrawUsage,
	MathUtils,
	Matrix4,
	Mesh,
	MeshBasicMaterial,
	NormalBlending,
	Quaternion,
	Sphere,
	Vector3
} from 'three';

// Module-scoped scratch objects (zero per-frame heap allocations)
const _vSample = /*@__PURE__*/ new Vector3();
const _vPoint = /*@__PURE__*/ new Vector3();
const _vTangent = /*@__PURE__*/ new Vector3();
const _vPrevTangent = /*@__PURE__*/ new Vector3();
const _vCurvature = /*@__PURE__*/ new Vector3();
const _vSide = /*@__PURE__*/ new Vector3();
const _vNormal = /*@__PURE__*/ new Vector3();
const _vToCam = /*@__PURE__*/ new Vector3();
const _vRefUp = /*@__PURE__*/ new Vector3();
const _vCamWorld = /*@__PURE__*/ new Vector3();
const _vCamLocal = /*@__PURE__*/ new Vector3();
const _mInvWorld = /*@__PURE__*/ new Matrix4();
const _qTransport = /*@__PURE__*/ new Quaternion();

function _evaluateTaper( taperCurve, age ) {

	const a = MathUtils.clamp( age, 0, 1 );

	if ( typeof taperCurve === 'function' ) {

		const v = taperCurve( a );
		return Number.isFinite( v ) ? Math.max( 0, v ) : 0;

	}

	if ( taperCurve === 'constant' ) {

		return 1.0;

	}

	if ( taperCurve === 'linear' ) {

		return 1.0 - a;

	}

	if ( taperCurve === 'flame' ) {

		const s = 1.0 - a;
		const swell = 0.85 + 0.35 * Math.sin( Math.min( 1.0, a * 4.0 ) * Math.PI * 0.5 );
		return Math.pow( s, 1.8 ) * swell;

	}

	// Default 'smooth': C1 Hermite smoothstep from 1 (head) to 0 (tail)
	const s = 1.0 - a;
	return s * s * ( 3.0 - 2.0 * s );

}

function _defaultSamplePosition( t, target ) {

	return target.set( t, 0, 0 );

}

/**
 * Pure-time deterministic 3D kinetic motion ribbon mesh (`Mesh` subclass).
 *
 * Pre-allocates an indexed `BufferGeometry` (`position`, `normal`, `uv`, `color`) once in
 * the constructor and updates vertex attributes in-place inside {@link MotionRibbon#evaluate}
 * with zero per-frame allocations.
 *
 * @augments Mesh
 * @three_import import { MotionRibbon } from 'three/addons/fx/MotionRibbon.js';
 */
class MotionRibbon extends Mesh {

	/**
	 * Constructs a new pure-time deterministic motion ribbon mesh.
	 *
	 * @param {Object} [options={}] - Ribbon configuration options.
	 * @param {?Function} [options.samplePosition=null] - Pure-time trajectory callback `( t, targetVector3 ) => targetVector3`.
	 * @param {?Object} [options.curve=null] - Alternative Three.js `Curve` instance sampled over `curveDuration`.
	 * @param {number} [options.curveDuration=1.0] - Duration in seconds mapping `[0, curveDuration]` to curve parameter `u` in `[0, 1]`.
	 * @param {boolean} [options.curveLoop=false] - Whether `curve` sampling wraps periodically past `curveDuration`.
	 * @param {number} [options.segments=32] - Number of ribbon quad segments along the trail (`(segments + 1) * 2` vertices).
	 * @param {number} [options.trailDuration=0.35] - Temporal length of the ribbon trail in seconds.
	 * @param {number} [options.minTime=0] - Earliest timestamp sampled for the trail tail (`Math.max( minTime, time - trailDuration )`).
	 * @param {number} [options.width=0.18] - Full ribbon width at maximum taper in world units.
	 * @param {string|Function} [options.taperCurve='smooth'] - Width taper profile (`'linear'`, `'smooth'`, `'flame'`, `'constant'`, or `( age ) => number`).
	 * @param {boolean} [options.billboard=true] - Faces ribbon normals toward `camera` when passed to `evaluate( time, camera )`, falling back to Frenet / parallel-transport frame when omitted.
	 * @param {number|string|Color} [options.colorStart=0x38bdf8] - Leading-edge (head) vertex color.
	 * @param {number|string|Color} [options.colorEnd=0x0b1020] - Trailing-edge (tail) vertex color.
	 * @param {number} [options.opacity=0.9] - Default material opacity when using the built-in material.
	 * @param {boolean} [options.additive=true] - Uses `AdditiveBlending` when `true`, `NormalBlending` when `false`.
	 * @param {?Object} [options.material=null] - Optional custom Three.js material (preserved on `dispose()`).
	 */
	constructor( options = {} ) {

		const segments = Math.max( 1, Math.floor(
			( typeof options.segments === 'number' && Number.isFinite( options.segments ) )
				? options.segments
				: 32
		) );

		const sampleCount = segments + 1;
		const vertexCount = sampleCount * 2;
		const indexCount = segments * 6;

		// Pre-allocate indexed BufferGeometry once (zero per-frame allocations)
		const geometry = new BufferGeometry();

		const positions = new Float32Array( vertexCount * 3 );
		const normals = new Float32Array( vertexCount * 3 );
		const uvs = new Float32Array( vertexCount * 2 );
		const colors = new Float32Array( vertexCount * 3 );

		for ( let i = 0; i < sampleCount; i ++ ) {

			const age = i / segments;
			const uvOffset = i * 4;
			uvs[ uvOffset ] = age;
			uvs[ uvOffset + 1 ] = 0;
			uvs[ uvOffset + 2 ] = age;
			uvs[ uvOffset + 3 ] = 1;

		}

		const IndexArray = vertexCount > 65535 ? Uint32Array : Uint16Array;
		const indices = new IndexArray( indexCount );

		for ( let i = 0; i < segments; i ++ ) {

			const a = i * 2;
			const b = a + 1;
			const c = a + 2;
			const d = a + 3;
			const idxOffset = i * 6;

			indices[ idxOffset ] = a;
			indices[ idxOffset + 1 ] = b;
			indices[ idxOffset + 2 ] = c;
			indices[ idxOffset + 3 ] = b;
			indices[ idxOffset + 4 ] = d;
			indices[ idxOffset + 5 ] = c;

		}

		const posAttr = new BufferAttribute( positions, 3 );
		posAttr.setUsage( DynamicDrawUsage );

		const normAttr = new BufferAttribute( normals, 3 );
		normAttr.setUsage( DynamicDrawUsage );

		const uvAttr = new BufferAttribute( uvs, 2 );

		const colorAttr = new BufferAttribute( colors, 3 );
		colorAttr.setUsage( DynamicDrawUsage );

		geometry.setAttribute( 'position', posAttr );
		geometry.setAttribute( 'normal', normAttr );
		geometry.setAttribute( 'uv', uvAttr );
		geometry.setAttribute( 'color', colorAttr );
		geometry.setIndex( new BufferAttribute( indices, 1 ) );
		geometry.boundingSphere = new Sphere();

		const opacity = ( typeof options.opacity === 'number' && Number.isFinite( options.opacity ) )
			? MathUtils.clamp( options.opacity, 0, 1 )
			: 0.9;
		const additive = options.additive !== undefined ? Boolean( options.additive ) : true;
		const ownsMaterial = ! options.material;

		const material = options.material || new MeshBasicMaterial( {
			color: 0xffffff,
			vertexColors: true,
			transparent: true,
			opacity,
			blending: additive ? AdditiveBlending : NormalBlending,
			depthWrite: false,
			side: DoubleSide
		} );

		super( geometry, material );

		/**
		 * Type guard flag identifying `MotionRibbon` instances.
		 *
		 * @type {boolean}
		 * @readonly
		 */
		this.isMotionRibbon = true;

		/**
		 * Object type string.
		 *
		 * @type {string}
		 */
		this.type = 'MotionRibbon';

		/**
		 * Number of segments along the ribbon spine.
		 *
		 * @type {number}
		 * @readonly
		 */
		this.segments = segments;

		/**
		 * Pure-time position sampler callback `( t, target ) => target`, or `null` when using `curve`.
		 *
		 * @type {?Function}
		 */
		this.samplePosition = typeof options.samplePosition === 'function' ? options.samplePosition : null;

		/**
		 * Optional Three.js `Curve` trajectory sampled across `curveDuration`.
		 *
		 * @type {?Object}
		 */
		this.curve = ( options.curve && typeof options.curve.getPoint === 'function' ) ? options.curve : null;

		/**
		 * Duration in seconds spanning `[0, 1]` along `this.curve`.
		 *
		 * @type {number}
		 * @default 1.0
		 */
		this.curveDuration = ( typeof options.curveDuration === 'number' && Number.isFinite( options.curveDuration ) && options.curveDuration > 0 )
			? options.curveDuration
			: 1.0;

		/**
		 * Whether `curve` sampling loops periodically when `t > curveDuration`.
		 *
		 * @type {boolean}
		 * @default false
		 */
		this.curveLoop = Boolean( options.curveLoop );

		/**
		 * Trail lookback duration in seconds.
		 *
		 * @type {number}
		 * @default 0.35
		 */
		this.trailDuration = ( typeof options.trailDuration === 'number' && Number.isFinite( options.trailDuration ) )
			? Math.max( 0, options.trailDuration )
			: 0.35;

		/**
		 * Earliest allowed sample timestamp for the trailing tail.
		 *
		 * @type {number}
		 * @default 0
		 */
		this.minTime = ( typeof options.minTime === 'number' && ! Number.isNaN( options.minTime ) )
			? options.minTime
			: 0;

		/**
		 * Ribbon base width in world units.
		 *
		 * @type {number}
		 * @default 0.18
		 */
		this.width = ( typeof options.width === 'number' && Number.isFinite( options.width ) )
			? Math.max( 0, options.width )
			: 0.18;

		/**
		 * Taper profile (`'linear'`, `'smooth'`, `'flame'`, `'constant'`, or custom function).
		 *
		 * @type {string|Function}
		 * @default 'smooth'
		 */
		this.taperCurve = options.taperCurve !== undefined ? options.taperCurve : 'smooth';

		/**
		 * Enables camera-facing billboarding when a `camera` is provided to `evaluate()`.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.billboard = options.billboard !== undefined ? Boolean( options.billboard ) : true;

		/**
		 * Leading-edge (head) vertex color.
		 *
		 * @type {Color}
		 */
		this.colorStart = new Color( options.colorStart !== undefined ? options.colorStart : 0x38bdf8 );

		/**
		 * Trailing-edge (tail) vertex color.
		 *
		 * @type {Color}
		 */
		this.colorEnd = new Color( options.colorEnd !== undefined ? options.colorEnd : 0x0b1020 );

		/**
		 * Built-in material opacity.
		 *
		 * @type {number}
		 * @default 0.9
		 */
		this.opacity = opacity;

		/**
		 * Built-in additive blending flag.
		 *
		 * @type {boolean}
		 * @default true
		 */
		this.additive = additive;

		this._ownsMaterial = ownsMaterial;
		this._disposed = false;

		// Pre-allocated spine scratch buffers (zero per-frame allocations)
		this._spinePositions = new Float32Array( sampleCount * 3 );
		this._spineTangents = new Float32Array( sampleCount * 3 );

		this.castShadow = false;
		this.receiveShadow = false;

		// Initialize valid finite vertex data & bounding sphere
		this.evaluate( this.minTime > - Infinity ? this.minTime : 0 );

	}

	_sampleAt( sampleT, target ) {

		if ( this.samplePosition !== null ) {

			const returned = this.samplePosition( sampleT, target );

			if ( returned && returned !== target && typeof returned.x === 'number' ) {

				target.set( returned.x, returned.y, returned.z );

			}

			return target;

		}

		if ( this.curve !== null ) {

			const rawU = sampleT / this.curveDuration;
			const u = this.curveLoop
				? ( ( rawU % 1 ) + 1 ) % 1
				: MathUtils.clamp( rawU, 0, 1 );
			this.curve.getPoint( u, target );
			return target;

		}

		return _defaultSamplePosition( sampleT, target );

	}

	/**
	 * Pure-time evaluation of the ribbon geometry at timestamp `time`.
	 *
	 * Samples `segments + 1` points backward from `time` to `Math.max( minTime, time - trailDuration )`,
	 * computes tapered camera-facing or parallel-transported Frenet cross-sections, writes
	 * `position`, `normal`, and `color` attributes in-place, and refreshes `geometry.boundingSphere`
	 * with zero heap allocations.
	 *
	 * @param {number} time - Evaluation timestamp in seconds.
	 * @param {?Object} [camera=null] - Optional camera for billboard ribbon orientation.
	 * @return {MotionRibbon} A reference to this instance.
	 */
	evaluate( time, camera = null ) {

		const t = Number.isFinite( time ) ? time : 0;
		const segments = this.segments;
		const sampleCount = segments + 1;

		const headTime = t;
		const tailTime = t > this.minTime
			? Math.max( this.minTime, t - this.trailDuration )
			: t;
		const span = headTime - tailTime;
		const isCollapsed = span <= 1e-9;

		const spinePos = this._spinePositions;
		const spineTan = this._spineTangents;

		// Pass 1: Sample segments + 1 spine positions from head (i = 0) to tail (i = segments)
		for ( let i = 0; i < sampleCount; i ++ ) {

			const age = i / segments;
			const sampleT = headTime - span * age;
			this._sampleAt( sampleT, _vSample );

			const o = i * 3;
			spinePos[ o ] = _vSample.x;
			spinePos[ o + 1 ] = _vSample.y;
			spinePos[ o + 2 ] = _vSample.z;

		}

		// Pass 2: Compute smooth finite-difference unit tangents along spine (head -> tail direction)
		let lastValidTx = 1;
		let lastValidTy = 0;
		let lastValidTz = 0;

		for ( let i = 0; i < sampleCount; i ++ ) {

			const iPrev = i > 0 ? i - 1 : 0;
			const iNext = i < segments ? i + 1 : segments;
			const oPrev = iPrev * 3;
			const oNext = iNext * 3;

			// Tangent oriented forward along direction of motion (older -> newer)
			const dx = spinePos[ oPrev ] - spinePos[ oNext ];
			const dy = spinePos[ oPrev + 1 ] - spinePos[ oNext + 1 ];
			const dz = spinePos[ oPrev + 2 ] - spinePos[ oNext + 2 ];
			const lenSq = dx * dx + dy * dy + dz * dz;

			const o = i * 3;

			if ( lenSq > 1e-12 ) {

				const invLen = 1 / Math.sqrt( lenSq );
				lastValidTx = dx * invLen;
				lastValidTy = dy * invLen;
				lastValidTz = dz * invLen;

			}

			spineTan[ o ] = lastValidTx;
			spineTan[ o + 1 ] = lastValidTy;
			spineTan[ o + 2 ] = lastValidTz;

		}

		// Optional camera transform into ribbon local space for billboard mode
		let useBillboard = false;

		if ( this.billboard && camera !== null && camera !== undefined ) {

			if ( typeof camera.updateWorldMatrix === 'function' ) {

				camera.updateWorldMatrix( true, false );

			} else if ( typeof camera.updateMatrixWorld === 'function' ) {

				camera.updateMatrixWorld();

			}

			if ( typeof camera.getWorldPosition === 'function' ) {

				camera.getWorldPosition( _vCamWorld );

			} else if ( camera.position ) {

				_vCamWorld.copy( camera.position );

			}

			this.updateWorldMatrix( true, false );
			_mInvWorld.copy( this.matrixWorld ).invert();
			_vCamLocal.copy( _vCamWorld ).applyMatrix4( _mInvWorld );
			useBillboard = true;

		}

		const posAttr = this.geometry.attributes.position;
		const normAttr = this.geometry.attributes.normal;
		const colorAttr = this.geometry.attributes.color;
		const posArr = posAttr.array;
		const normArr = normAttr.array;
		const colArr = colorAttr.array;

		const sr = this.colorStart.r;
		const sg = this.colorStart.g;
		const sb = this.colorStart.b;
		const dr = this.colorEnd.r - sr;
		const dg = this.colorEnd.g - sg;
		const db = this.colorEnd.b - sb;

		const halfBaseWidth = isCollapsed ? 0 : ( 0.5 * this.width );

		// Pass 3: Build tapered quad strip vertices, normals, and vertex colors in-place
		for ( let i = 0; i < sampleCount; i ++ ) {

			const age = i / segments;
			const o = i * 3;

			_vPoint.set( spinePos[ o ], spinePos[ o + 1 ], spinePos[ o + 2 ] );
			_vTangent.set( spineTan[ o ], spineTan[ o + 1 ], spineTan[ o + 2 ] );

			if ( useBillboard ) {

				_vToCam.subVectors( _vCamLocal, _vPoint );

				if ( _vToCam.lengthSq() > 1e-10 ) {

					_vToCam.normalize();

				} else {

					_vToCam.set( 0, 0, 1 );

				}

				_vSide.crossVectors( _vTangent, _vToCam );

				if ( _vSide.lengthSq() < 1e-10 ) {

					if ( Math.abs( _vTangent.y ) < 0.99 ) {

						_vRefUp.set( 0, 1, 0 );

					} else {

						_vRefUp.set( 1, 0, 0 );

					}

					_vSide.crossVectors( _vTangent, _vRefUp );

				}

				_vSide.normalize();
				_vNormal.crossVectors( _vSide, _vTangent );

				if ( _vNormal.lengthSq() > 1e-10 ) {

					_vNormal.normalize();

				} else {

					_vNormal.copy( _vToCam );

				}

				if ( _vNormal.dot( _vToCam ) < 0 ) {

					_vNormal.negate();

				}

			} else if ( i === 0 ) {

				// Initialize twist-free Frenet / parallel-transport frame at head
				let hasCurvature = false;

				if ( sampleCount >= 2 ) {

					_vCurvature.set(
						spineTan[ 0 ] - spineTan[ 3 ],
						spineTan[ 1 ] - spineTan[ 4 ],
						spineTan[ 2 ] - spineTan[ 5 ]
					);
					_vCurvature.addScaledVector( _vTangent, - _vCurvature.dot( _vTangent ) );

					if ( _vCurvature.lengthSq() > 1e-10 ) {

						_vSide.copy( _vCurvature ).normalize();
						_vNormal.crossVectors( _vSide, _vTangent ).normalize();
						hasCurvature = true;

					}

				}

				if ( ! hasCurvature ) {

					if ( Math.abs( _vTangent.y ) < 0.99 ) {

						_vRefUp.set( 0, 1, 0 );

					} else {

						_vRefUp.set( 1, 0, 0 );

					}

					_vSide.crossVectors( _vTangent, _vRefUp ).normalize();
					_vNormal.crossVectors( _vSide, _vTangent ).normalize();

				}

				_vPrevTangent.copy( _vTangent );

			} else {

				// Parallel-transport previous normal cleanly onto current tangent
				_qTransport.setFromUnitVectors( _vPrevTangent, _vTangent );
				_vNormal.applyQuaternion( _qTransport );
				_vNormal.addScaledVector( _vTangent, - _vNormal.dot( _vTangent ) );

				if ( _vNormal.lengthSq() > 1e-10 ) {

					_vNormal.normalize();

				} else {

					if ( Math.abs( _vTangent.y ) < 0.99 ) {

						_vRefUp.set( 0, 1, 0 );

					} else {

						_vRefUp.set( 1, 0, 0 );

					}

					_vNormal.crossVectors( _vTangent, _vRefUp ).normalize();

				}

				_vSide.crossVectors( _vTangent, _vNormal ).normalize();
				_vPrevTangent.copy( _vTangent );

			}

			const taper = _evaluateTaper( this.taperCurve, age );
			const halfW = halfBaseWidth * taper;

			const sx = _vSide.x * halfW;
			const sy = _vSide.y * halfW;
			const sz = _vSide.z * halfW;

			const v0 = i * 6;
			const v1 = v0 + 3;

			// Left/top edge vertex (uv.y = 0)
			posArr[ v0 ] = _vPoint.x + sx;
			posArr[ v0 + 1 ] = _vPoint.y + sy;
			posArr[ v0 + 2 ] = _vPoint.z + sz;

			// Right/bottom edge vertex (uv.y = 1)
			posArr[ v1 ] = _vPoint.x - sx;
			posArr[ v1 + 1 ] = _vPoint.y - sy;
			posArr[ v1 + 2 ] = _vPoint.z - sz;

			// Surface normals
			normArr[ v0 ] = _vNormal.x;
			normArr[ v0 + 1 ] = _vNormal.y;
			normArr[ v0 + 2 ] = _vNormal.z;

			normArr[ v1 ] = _vNormal.x;
			normArr[ v1 + 1 ] = _vNormal.y;
			normArr[ v1 + 2 ] = _vNormal.z;

			// Vertex color gradient from colorStart (head) to colorEnd (tail)
			const r = sr + dr * age;
			const g = sg + dg * age;
			const b = sb + db * age;

			colArr[ v0 ] = r;
			colArr[ v0 + 1 ] = g;
			colArr[ v0 + 2 ] = b;

			colArr[ v1 ] = r;
			colArr[ v1 + 1 ] = g;
			colArr[ v1 + 2 ] = b;

		}

		posAttr.needsUpdate = true;
		normAttr.needsUpdate = true;
		colorAttr.needsUpdate = true;
		this.geometry.computeBoundingSphere();

		return this;

	}

	/**
	 * Disposes owned GPU geometry and default material (user-supplied custom materials are preserved).
	 */
	dispose() {

		if ( this._disposed ) return;

		if ( this.geometry ) {

			this.geometry.dispose();

		}

		if ( this._ownsMaterial && this.material ) {

			this.material.dispose();

		}

		this._disposed = true;

	}

}

export { MotionRibbon };
