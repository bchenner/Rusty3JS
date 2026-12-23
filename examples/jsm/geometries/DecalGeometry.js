import {
	BufferAttribute,
	BufferGeometry,
	Euler,
	Float32BufferAttribute,
	Matrix3,
	Matrix4,
	Mesh,
	Uint16BufferAttribute,
	Uint32BufferAttribute,
	Vector3
} from 'three';

const _clipA = /*@__PURE__*/ new Float64Array( 192 * 6 );
const _clipB = /*@__PURE__*/ new Float64Array( 192 * 6 );
const _normalMatrix = /*@__PURE__*/ new Matrix3();
const _projectorMatrix = /*@__PURE__*/ new Matrix4();
const _projectorMatrixInverse = /*@__PURE__*/ new Matrix4();

function _toPlain3( attr ) {

	if ( attr.isBufferAttribute && ! attr.isInterleavedBufferAttribute && ! attr.normalized && attr.itemSize === 3 &&
		( attr.constructor === BufferAttribute || attr.constructor === Float32BufferAttribute ) ) {

		return attr.array;

	}

	const count = attr.count;
	const out = new Float64Array( count * 3 );

	for ( let i = 0, o = 0; i < count; i ++, o += 3 ) {

		out[ o ] = attr.getX( i );
		out[ o + 1 ] = attr.getY( i );
		out[ o + 2 ] = attr.getZ( i );

	}

	return out;

}

function _toPlainIndex( attr ) {

	if ( attr.isBufferAttribute && ! attr.isInterleavedBufferAttribute && ! attr.normalized && attr.itemSize === 1 &&
		( attr.constructor === BufferAttribute || attr.constructor === Uint16BufferAttribute || attr.constructor === Uint32BufferAttribute ) ) {

		return attr.array;

	}

	const count = attr.count;
	const out = new Uint32Array( count );

	for ( let i = 0; i < count; i ++ ) out[ i ] = attr.getX( i );

	return out;

}

function _copyVert( dst, d, src, s ) {

	dst[ d ] = src[ s ]; dst[ d + 1 ] = src[ s + 1 ]; dst[ d + 2 ] = src[ s + 2 ];
	dst[ d + 3 ] = src[ s + 3 ]; dst[ d + 4 ] = src[ s + 4 ]; dst[ d + 5 ] = src[ s + 5 ];

}

function _lerpVert( dst, d, src, a, b, t, hasNormal ) {

	dst[ d ] = src[ a ] + t * ( src[ b ] - src[ a ] );
	dst[ d + 1 ] = src[ a + 1 ] + t * ( src[ b + 1 ] - src[ a + 1 ] );
	dst[ d + 2 ] = src[ a + 2 ] + t * ( src[ b + 2 ] - src[ a + 2 ] );

	if ( hasNormal ) {

		dst[ d + 3 ] = src[ a + 3 ] + t * ( src[ b + 3 ] - src[ a + 3 ] );
		dst[ d + 4 ] = src[ a + 4 ] + t * ( src[ b + 4 ] - src[ a + 4 ] );
		dst[ d + 5 ] = src[ a + 5 ] + t * ( src[ b + 5 ] - src[ a + 5 ] );

	}

}

function _clipPlane( src, vertCount, dst, px, py, pz, s, hasNormal ) {

	let out = 0;

	for ( let i = 0; i < vertCount; i += 3 ) {

		const a = i * 6;
		const b = a + 6;
		const c = a + 12;

		const d1 = src[ a ] * px + src[ a + 1 ] * py + src[ a + 2 ] * pz - s;
		const d2 = src[ b ] * px + src[ b + 1 ] * py + src[ b + 2 ] * pz - s;
		const d3 = src[ c ] * px + src[ c + 1 ] * py + src[ c + 2 ] * pz - s;

		const v1Out = d1 > 0;
		const v2Out = d2 > 0;
		const v3Out = d3 > 0;
		const total = ( v1Out ? 1 : 0 ) + ( v2Out ? 1 : 0 ) + ( v3Out ? 1 : 0 );

		if ( total === 0 ) {

			for ( let k = 0; k < 18; k ++ ) dst[ out + k ] = src[ a + k ];
			out += 18;

		} else if ( total === 1 ) {

			if ( v2Out ) {

				const s3 = d2 / ( d2 - d1 );
				const s4 = d2 / ( d2 - d3 );
				_lerpVert( dst, out, src, b, a, s3, hasNormal );
				_copyVert( dst, out + 6, src, c );
				_copyVert( dst, out + 12, src, a );
				_copyVert( dst, out + 18, src, c );
				_copyVert( dst, out + 24, dst, out );
				_lerpVert( dst, out + 30, src, b, c, s4, hasNormal );

			} else {

				const vo = v1Out ? a : c;
				const vA = v1Out ? b : a;
				const vB = v1Out ? c : b;
				const dO = v1Out ? d1 : d3;
				const s3 = dO / ( dO - ( v1Out ? d2 : d1 ) );
				const s4 = dO / ( dO - ( v1Out ? d3 : d2 ) );
				_copyVert( dst, out, src, vA );
				_copyVert( dst, out + 6, src, vB );
				_lerpVert( dst, out + 12, src, vo, vA, s3, hasNormal );
				_lerpVert( dst, out + 18, src, vo, vB, s4, hasNormal );
				_copyVert( dst, out + 24, dst, out + 12 );
				_copyVert( dst, out + 30, src, vB );

			}

			out += 36;

		} else if ( total === 2 ) {

			const k0 = ! v1Out ? a : ( ! v2Out ? b : c );
			const k1 = ! v1Out ? b : ( ! v2Out ? c : a );
			const k2 = ! v1Out ? c : ( ! v2Out ? a : b );
			const d0 = ! v1Out ? d1 : ( ! v2Out ? d2 : d3 );
			const s2 = d0 / ( d0 - ( ! v1Out ? d2 : ( ! v2Out ? d3 : d1 ) ) );
			const s3 = d0 / ( d0 - ( ! v1Out ? d3 : ( ! v2Out ? d1 : d2 ) ) );

			_copyVert( dst, out, src, k0 );
			_lerpVert( dst, out + 6, src, k0, k1, s2, hasNormal );
			_lerpVert( dst, out + 12, src, k0, k2, s3, hasNormal );
			out += 18;

		}

	}

	return out / 6;

}

function _writeNormal( dst, offset, nrmArr, idx, nm ) {

	const nx = nrmArr[ idx ], ny = nrmArr[ idx + 1 ], nz = nrmArr[ idx + 2 ];
	const tx = nm[ 0 ] * nx + nm[ 3 ] * ny + nm[ 6 ] * nz;
	const ty = nm[ 1 ] * nx + nm[ 4 ] * ny + nm[ 7 ] * nz;
	const tz = nm[ 2 ] * nx + nm[ 5 ] * ny + nm[ 8 ] * nz;
	const invL = 1 / ( Math.sqrt( tx * tx + ty * ty + tz * tz ) || 1 );
	dst[ offset ] = tx * invL;
	dst[ offset + 1 ] = ty * invL;
	dst[ offset + 2 ] = tz * invL;

}

/**
 * This class can be used to create a decal mesh that serves different kinds of purposes e.g.
 * adding unique details to models, performing dynamic visual environmental changes or covering seams.
 *
 * Please not that decal projections can be distorted when used around corners. More information at
 * this GitHub issue: [Decal projections without distortions](https://github.com/mrdoob/three.js/issues/21187).
 *
 * Reference: [How to project decals](http://blog.wolfire.com/2009/06/how-to-project-decals/)
 *
 * ```js
 * const geometry = new DecalGeometry( mesh, position, orientation, size );
 * const material = new THREE.MeshBasicMaterial( { color: 0x00ff00 } );
 * const mesh = new THREE.Mesh( geometry, material );
 * scene.add( mesh );
 * ```
 *
 * @augments BufferGeometry
 * @three_import import { DecalGeometry } from 'three/addons/geometries/DecalGeometry.js';
 */
class DecalGeometry extends BufferGeometry {

	/**
	 * Constructs a new decal geometry.
	 *
	 * @param {Mesh} [mesh] - The base mesh the decal should be projected on.
	 * @param {Vector3} [position] - The position of the decal projector.
	 * @param {Euler} [orientation] - The orientation of the decal projector.
	 * @param {Vector3} [size] - The scale of the decal projector.
	 */
	constructor( mesh = new Mesh(), position = new Vector3(), orientation = new Euler(), size = new Vector3( 1, 1, 1 ) ) {

		super();

		const geometry = mesh.geometry;
		const positionAttribute = geometry.attributes.position;
		const normalAttribute = geometry.attributes.normal;
		const indexAttribute = geometry.index;

		if ( indexAttribute === null && positionAttribute === undefined ) {

			this.setAttribute( 'position', new Float32BufferAttribute( [], 3 ) );
			this.setAttribute( 'uv', new Float32BufferAttribute( [], 2 ) );
			return;

		}

		const normalMatrix = _normalMatrix.getNormalMatrix( mesh.matrixWorld );
		const projectorMatrix = _projectorMatrix.makeRotationFromEuler( orientation ).setPosition( position );
		const projectorMatrixInverse = _projectorMatrixInverse.copy( projectorMatrix ).invert();

		const posArr = _toPlain3( positionAttribute );
		const posCount = positionAttribute.count;
		const hasNormal = normalAttribute !== undefined;
		const nrmArr = hasNormal ? _toPlain3( normalAttribute ) : null;
		const idxArr = indexAttribute !== null ? _toPlainIndex( indexAttribute ) : null;
		const vertCount = indexAttribute !== null ? indexAttribute.count : posCount;

		const mw = mesh.matrixWorld.elements;
		const pi = projectorMatrixInverse.elements;
		const pm = projectorMatrix.elements;
		const nm = normalMatrix.elements;

		// transform unique positions to world space, then to projector space

		const projPos = new Float64Array( posCount * 3 );

		for ( let i = 0, len = posCount * 3; i < len; i += 3 ) {

			const x = posArr[ i ], y = posArr[ i + 1 ], z = posArr[ i + 2 ];
			const w1 = 1 / ( mw[ 3 ] * x + mw[ 7 ] * y + mw[ 11 ] * z + mw[ 15 ] );
			const wx = ( mw[ 0 ] * x + mw[ 4 ] * y + mw[ 8 ] * z + mw[ 12 ] ) * w1;
			const wy = ( mw[ 1 ] * x + mw[ 5 ] * y + mw[ 9 ] * z + mw[ 13 ] ) * w1;
			const wz = ( mw[ 2 ] * x + mw[ 6 ] * y + mw[ 10 ] * z + mw[ 14 ] ) * w1;
			const w2 = 1 / ( pi[ 3 ] * wx + pi[ 7 ] * wy + pi[ 11 ] * wz + pi[ 15 ] );
			projPos[ i ] = ( pi[ 0 ] * wx + pi[ 4 ] * wy + pi[ 8 ] * wz + pi[ 12 ] ) * w2;
			projPos[ i + 1 ] = ( pi[ 1 ] * wx + pi[ 5 ] * wy + pi[ 9 ] * wz + pi[ 13 ] ) * w2;
			projPos[ i + 2 ] = ( pi[ 2 ] * wx + pi[ 6 ] * wy + pi[ 10 ] * wz + pi[ 14 ] ) * w2;

		}

		const sizeX = size.x, sizeY = size.y, sizeZ = size.z;
		const sxP = 0.5 * Math.abs( sizeX * 1 + sizeY * 0 + sizeZ * 0 );
		const sxN = 0.5 * Math.abs( sizeX * - 1 + sizeY * 0 + sizeZ * 0 );
		const syP = 0.5 * Math.abs( sizeX * 0 + sizeY * 1 + sizeZ * 0 );
		const syN = 0.5 * Math.abs( sizeX * 0 + sizeY * - 1 + sizeZ * 0 );
		const szP = 0.5 * Math.abs( sizeX * 0 + sizeY * 0 + sizeZ * 1 );
		const szN = 0.5 * Math.abs( sizeX * 0 + sizeY * 0 + sizeZ * - 1 );
		const sFiniteCheck = ( sxP + sxN + syP + syN + szP + szN ) * 0;

		let capVerts = Math.min( Math.max( 64, vertCount ), 4096 );
		let outPos = new Float32Array( capVerts * 3 );
		let outUv = new Float32Array( capVerts * 2 );
		let outNrm = hasNormal ? new Float32Array( capVerts * 3 ) : null;
		let outCount = 0;

		for ( let t = 0; t < vertCount; t += 3 ) {

			const i0 = ( idxArr !== null ? idxArr[ t ] : t ) * 3;
			const i1 = ( idxArr !== null ? idxArr[ t + 1 ] : t + 1 ) * 3;
			const i2 = ( idxArr !== null ? idxArr[ t + 2 ] : t + 2 ) * 3;

			const p0x = projPos[ i0 ], p0y = projPos[ i0 + 1 ], p0z = projPos[ i0 + 2 ];
			const p1x = projPos[ i1 ], p1y = projPos[ i1 + 1 ], p1z = projPos[ i1 + 2 ];
			const p2x = projPos[ i2 ], p2y = projPos[ i2 + 1 ], p2z = projPos[ i2 + 2 ];

			const allFinite = ( ( p0x + p0y + p0z + p1x + p1y + p1z + p2x + p2y + p2z ) * 0 + sFiniteCheck ) === 0;
			let count = 3;

			if ( allFinite ) {

				// trivial reject against any of the 6 box planes

				if ( ( p0x - sxP > 0 && p1x - sxP > 0 && p2x - sxP > 0 ) ||
					( - p0x - sxN > 0 && - p1x - sxN > 0 && - p2x - sxN > 0 ) ||
					( p0y - syP > 0 && p1y - syP > 0 && p2y - syP > 0 ) ||
					( - p0y - syN > 0 && - p1y - syN > 0 && - p2y - syN > 0 ) ||
					( p0z - szP > 0 && p1z - szP > 0 && p2z - szP > 0 ) ||
					( - p0z - szN > 0 && - p1z - szN > 0 && - p2z - szN > 0 ) ) {

					continue;

				}

			}

			_clipA[ 0 ] = p0x; _clipA[ 1 ] = p0y; _clipA[ 2 ] = p0z;
			_clipA[ 6 ] = p1x; _clipA[ 7 ] = p1y; _clipA[ 8 ] = p1z;
			_clipA[ 12 ] = p2x; _clipA[ 13 ] = p2y; _clipA[ 14 ] = p2z;

			if ( hasNormal ) {

				_writeNormal( _clipA, 3, nrmArr, i0, nm );
				_writeNormal( _clipA, 9, nrmArr, i1, nm );
				_writeNormal( _clipA, 15, nrmArr, i2, nm );

			}

			const allInside = allFinite && ! (
				p0x - sxP > 0 || p1x - sxP > 0 || p2x - sxP > 0 ||
				- p0x - sxN > 0 || - p1x - sxN > 0 || - p2x - sxN > 0 ||
				p0y - syP > 0 || p1y - syP > 0 || p2y - syP > 0 ||
				- p0y - syN > 0 || - p1y - syN > 0 || - p2y - syN > 0 ||
				p0z - szP > 0 || p1z - szP > 0 || p2z - szP > 0 ||
				- p0z - szN > 0 || - p1z - szN > 0 || - p2z - szN > 0
			);

			if ( ! allInside ) {

				count = _clipPlane( _clipA, count, _clipB, 1, 0, 0, sxP, hasNormal );
				if ( count === 0 ) continue;
				count = _clipPlane( _clipB, count, _clipA, - 1, 0, 0, sxN, hasNormal );
				if ( count === 0 ) continue;
				count = _clipPlane( _clipA, count, _clipB, 0, 1, 0, syP, hasNormal );
				if ( count === 0 ) continue;
				count = _clipPlane( _clipB, count, _clipA, 0, - 1, 0, syN, hasNormal );
				if ( count === 0 ) continue;
				count = _clipPlane( _clipA, count, _clipB, 0, 0, 1, szP, hasNormal );
				if ( count === 0 ) continue;
				count = _clipPlane( _clipB, count, _clipA, 0, 0, - 1, szN, hasNormal );
				if ( count === 0 ) continue;

			}

			if ( outCount + count > capVerts ) {

				while ( capVerts < outCount + count ) capVerts *= 2;
				const nextPos = new Float32Array( capVerts * 3 );
				nextPos.set( outPos.subarray( 0, outCount * 3 ) );
				outPos = nextPos;
				const nextUv = new Float32Array( capVerts * 2 );
				nextUv.set( outUv.subarray( 0, outCount * 2 ) );
				outUv = nextUv;

				if ( hasNormal ) {

					const nextNrm = new Float32Array( capVerts * 3 );
					nextNrm.set( outNrm.subarray( 0, outCount * 3 ) );
					outNrm = nextNrm;

				}

			}

			for ( let k = 0; k < count; k ++ ) {

				const s = k * 6;
				const vx = _clipA[ s ], vy = _clipA[ s + 1 ], vz = _clipA[ s + 2 ];
				const uo = outCount * 2;
				outUv[ uo ] = 0.5 + ( vx / sizeX );
				outUv[ uo + 1 ] = 0.5 + ( vy / sizeY );

				const po = outCount * 3;
				const q = 1 / ( pm[ 3 ] * vx + pm[ 7 ] * vy + pm[ 11 ] * vz + pm[ 15 ] );
				outPos[ po ] = ( pm[ 0 ] * vx + pm[ 4 ] * vy + pm[ 8 ] * vz + pm[ 12 ] ) * q;
				outPos[ po + 1 ] = ( pm[ 1 ] * vx + pm[ 5 ] * vy + pm[ 9 ] * vz + pm[ 13 ] ) * q;
				outPos[ po + 2 ] = ( pm[ 2 ] * vx + pm[ 6 ] * vy + pm[ 10 ] * vz + pm[ 14 ] ) * q;

				if ( hasNormal ) {

					outNrm[ po ] = _clipA[ s + 3 ];
					outNrm[ po + 1 ] = _clipA[ s + 4 ];
					outNrm[ po + 2 ] = _clipA[ s + 5 ];

				}

				outCount ++;

			}

		}

		this.setAttribute( 'position', new Float32BufferAttribute( outPos.subarray( 0, outCount * 3 ), 3 ) );
		this.setAttribute( 'uv', new Float32BufferAttribute( outUv.subarray( 0, outCount * 2 ), 2 ) );

		if ( hasNormal && outCount > 0 ) {

			this.setAttribute( 'normal', new Float32BufferAttribute( outNrm.subarray( 0, outCount * 3 ), 3 ) );

		}

	}

}

// helper

class DecalVertex {

	constructor( position, normal = null ) {

		this.position = position;
		this.normal = normal;

	}

	clone() {

		const position = this.position.clone();
		const normal = ( this.normal !== null ) ? this.normal.clone() : null;

		return new this.constructor( position, normal );

	}

}

export { DecalGeometry, DecalVertex };
