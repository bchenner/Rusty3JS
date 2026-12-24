/**
 * World-space triangles of the meshes of a scene, for `WebGPUPathTracer.js` and `IrradianceProbeVolume.js`.
 *
 * The meshes are listed first and calculated together, in WebAssembly (Schrimp, `rust/rusty3js-wasm/smp/scene.smp`) or
 * in JavaScript, with the same result. Meshes with a skeleton or morph targets are taken in their current pose.
 *
 * @module SceneTriangles
 */

import { Matrix3, Matrix4, Vector3 } from 'three';
import { wasmPlaceTriangles } from '../wasm/RustyWasmCore.js';

const DRAW_FIELDS = 30; // numbers per draw, as `FIELDS` in scene.smp

const _matrix = new Matrix4();
const _normalMatrix = new Matrix3();
const _vector = new Vector3();

/**
 * Tells whether a skeleton or morph targets move the vertices of a mesh now.
 *
 * @private
 * @param {Object} mesh - The mesh.
 * @return {boolean} Whether the vertices are not where the geometry has them.
 */
function _isDeformed( mesh ) {

	if ( mesh.isSkinnedMesh === true && mesh.skeleton && mesh.geometry.attributes.skinIndex && mesh.geometry.attributes.skinWeight ) return true;

	const influences = mesh.morphTargetInfluences;
	return Boolean( mesh.geometry.morphAttributes && mesh.geometry.morphAttributes.position && influences && influences.some( ( influence ) => influence !== 0 ) );

}

/**
 * The numbers of an attribute as a plain array.
 *
 * @private
 * @param {BufferAttribute|InterleavedBufferAttribute} attribute - The attribute.
 * @param {number} size - How many numbers of each vertex are needed: 2 or 3.
 * @return {Float32Array} The numbers, `size` per vertex.
 */
function _numbersOf( attribute, size ) {

	const { array, count } = attribute;
	if ( array instanceof Float32Array && attribute.itemSize === size && ! attribute.isInterleavedBufferAttribute ) return array.subarray( 0, count * size );

	const numbers = new Float32Array( count * size );

	for ( let i = 0; i < count; i ++ ) {

		numbers[ i * size ] = attribute.getX( i );
		numbers[ i * size + 1 ] = attribute.getY( i );
		if ( size === 3 ) numbers[ i * size + 2 ] = attribute.getZ( i );

	}

	return numbers;

}

/**
 * The points or normals of a mesh in its current pose, before its world matrix.
 *
 * @private
 * @param {Object} mesh - The mesh.
 * @param {string} name - `'position'` or `'normal'`.
 * @return {Float32Array} Three numbers per vertex.
 */
function _posed( mesh, name ) {

	const count = mesh.geometry.attributes[ name ].count;
	const numbers = new Float32Array( count * 3 );

	for ( let i = 0; i < count; i ++ ) mesh.getVertexAttribute( name, i, _vector ).toArray( numbers, i * 3 );

	return numbers;

}

/**
 * Arrays one after the other.
 *
 * @private
 * @param {Function} Type - The type of the result.
 * @param {Array<TypedArray>} arrays - The arrays.
 * @param {number} length - The length of the result.
 * @return {TypedArray} The joined arrays.
 */
function _join( Type, arrays, length ) {

	const joined = new Type( length );
	let at = 0;

	for ( const array of arrays ) {

		joined.set( array, at );
		at += array.length;

	}

	return joined;

}

/**
 * Collects meshes and makes world-space triangles of them.
 */
class SceneTriangles {

	/**
	 * @param {Object} [options={}] - What to make besides the points.
	 * @param {boolean} [options.shading=false] - Also make normals, texture coordinates and areas.
	 */
	constructor( { shading = false } = {} ) {

		this.shading = shading;

		this._draws = [];
		this._data = [];
		this._dataLength = 0;
		this._indices = [];
		this._indexLength = 0;
		this._shapes = new Map();
		this._most = 0;

	}

	/**
	 * Adds a mesh, or a part of it.
	 *
	 * @param {Object} mesh - The mesh.
	 * @param {Matrix4} matrix - Its world matrix.
	 * @param {number} start - The first index (or vertex, without an index) of the part.
	 * @param {number} end - The end of the part.
	 * @param {boolean} [flip=false] - Turns the triangles over.
	 * @param {number} [push=0] - Moves each triangle along its normal by this distance.
	 */
	add( mesh, matrix, start, end, flip = false, push = 0 ) {

		const shape = this._shapeOf( mesh );
		const { drawRange } = mesh.geometry;
		const from = Math.max( 0, start, drawRange ? drawRange.start : 0 );
		const to = Math.min( shape.corners, end, drawRange ? drawRange.start + drawRange.count : Infinity );
		const triangles = Math.max( 0, Math.floor( ( to - from ) / 3 ) );
		const m = matrix.elements;

		_normalMatrix.getNormalMatrix( matrix );

		this._draws.push(
			m[ 0 ], m[ 1 ], m[ 2 ], m[ 4 ], m[ 5 ], m[ 6 ], m[ 8 ], m[ 9 ], m[ 10 ], m[ 12 ], m[ 13 ], m[ 14 ],
			..._normalMatrix.elements,
			shape.points, shape.vertices, shape.normals, shape.uvs, shape.index,
			from, triangles, flip ? 1 : 0, push
		);

		this._most += triangles;

	}

	/**
	 * Copies the arrays of a geometry, once, and tells where they are.
	 *
	 * @private
	 * @param {Object} mesh - The mesh.
	 * @return {Object} Where its points, normals, texture coordinates and indices begin, or `-1` for those it has not.
	 */
	_shapeOf( mesh ) {

		const { geometry } = mesh;
		const deformed = _isDeformed( mesh );
		const key = deformed ? mesh : geometry;
		if ( this._shapes.has( key ) ) return this._shapes.get( key );

		const { position, normal, uv } = geometry.attributes;
		const put = ( array ) => {

			const at = this._dataLength;
			this._data.push( array );
			this._dataLength += array.length;
			return at;

		};

		const shape = {
			vertices: position.count,
			corners: geometry.index ? geometry.index.count : position.count,
			points: put( deformed ? _posed( mesh, 'position' ) : _numbersOf( position, 3 ) ),
			normals: this.shading && normal && normal.count >= position.count ? put( deformed ? _posed( mesh, 'normal' ) : _numbersOf( normal, 3 ) ) : - 1,
			uvs: this.shading && uv && uv.count >= position.count ? put( _numbersOf( uv, 2 ) ) : - 1,
			index: - 1
		};

		if ( geometry.index ) {

			shape.index = this._indexLength;
			this._indices.push( geometry.index.array.subarray( 0, geometry.index.count ) );
			this._indexLength += geometry.index.count;

		}

		this._shapes.set( key, shape );
		return shape;

	}

	/**
	 * Calculates the triangles. Triangles without an area are left out.
	 *
	 * @return {{ count: number, points: Float32Array, normals: Float32Array, uvs: Float32Array, areas: Float32Array, corners: Uint32Array, ends: Uint32Array }}
	 * The number of triangles, their points, normals, texture coordinates and areas, the first corner of each triangle in
	 * its geometry, and the number of triangles up to and with each mesh that was added.
	 */
	build() {

		const most = this._most, shaded = this.shading ? most : 0;
		const inputs = [
			Float64Array.from( this._draws ),
			_join( Float32Array, this._data, this._dataLength + 2 ), // the kernel reads up to two numbers more
			_join( Uint32Array, this._indices, this._indexLength )
		];
		const outputs = [
			new Float32Array( most * 9 ), new Float32Array( shaded * 9 ), new Float32Array( shaded * 6 ), new Float32Array( shaded ),
			new Uint32Array( most ), new Uint32Array( this._draws.length / DRAW_FIELDS )
		];

		let count = wasmPlaceTriangles( inputs, outputs );
		if ( count === null ) count = _placeTriangles( ...inputs, ...outputs );

		const [ points, normals, uvs, areas, corners, ends ] = outputs;

		return {
			count,
			points: points.subarray( 0, count * 9 ),
			normals: normals.subarray( 0, count * 9 ),
			uvs: uvs.subarray( 0, count * 6 ),
			areas: areas.subarray( 0, count ),
			corners: corners.subarray( 0, count ),
			ends
		};

	}

}

/**
 * The JavaScript version of `place_triangles()` in `scene.smp`.
 *
 * @private
 * @param {Float64Array} draws - The meshes, `DRAW_FIELDS` numbers for each.
 * @param {Float32Array} data - The points, normals and texture coordinates of the geometries.
 * @param {Uint32Array} indices - Their indices.
 * @param {Float32Array} points - Receives the points of the triangles.
 * @param {Float32Array} normals - Receives their normals, unless it is empty.
 * @param {Float32Array} uvs - Receives their texture coordinates, unless it is empty.
 * @param {Float32Array} areas - Receives their areas, unless it is empty.
 * @param {Uint32Array} corners - Receives the first corner of each triangle in its geometry.
 * @param {Uint32Array} ends - Receives the number of triangles up to and with each mesh.
 * @return {number} The number of triangles.
 */
function _placeTriangles( draws, data, indices, points, normals, uvs, areas, corners, ends ) {

	const shaded = areas.length > 0;
	const at = [ 0, 0, 0 ];
	let count = 0;

	for ( let d = 0; d < ends.length; d ++ ) {

		const o = d * DRAW_FIELDS;
		const [
			ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz,
			nax, nay, naz, nbx, nby, nbz, ncx, ncy, ncz,
			firstPoint, vertices, firstNormal, firstUV, firstIndex, firstCorner, triangles, flip, push
		] = draws.subarray( o, o + DRAW_FIELDS );
		const second = flip ? 2 : 1, third = 3 - second;

		for ( let t = 0; t < triangles; t ++ ) {

			const corner = firstCorner + 3 * t;
			let i = corner, j = corner + second, k = corner + third;

			if ( firstIndex >= 0 ) {

				i = indices[ firstIndex + i ];
				j = indices[ firstIndex + j ];
				k = indices[ firstIndex + k ];

			}

			if ( i >= vertices || j >= vertices || k >= vertices ) continue;

			let x = data[ firstPoint + 3 * i ], y = data[ firstPoint + 3 * i + 1 ], z = data[ firstPoint + 3 * i + 2 ];
			let px = ax * x + bx * y + cx * z + dx, py = ay * x + by * y + cy * z + dy, pz = az * x + bz * y + cz * z + dz;
			x = data[ firstPoint + 3 * j ]; y = data[ firstPoint + 3 * j + 1 ]; z = data[ firstPoint + 3 * j + 2 ];
			let qx = ax * x + bx * y + cx * z + dx, qy = ay * x + by * y + cy * z + dy, qz = az * x + bz * y + cz * z + dz;
			x = data[ firstPoint + 3 * k ]; y = data[ firstPoint + 3 * k + 1 ]; z = data[ firstPoint + 3 * k + 2 ];
			let rx = ax * x + bx * y + cx * z + dx, ry = ay * x + by * y + cy * z + dy, rz = az * x + bz * y + cz * z + dz;

			const e1x = qx - px, e1y = qy - py, e1z = qz - pz;
			const e2x = rx - px, e2y = ry - py, e2z = rz - pz;
			let fx = e1y * e2z - e1z * e2y, fy = e1z * e2x - e1x * e2z, fz = e1x * e2y - e1y * e2x;
			const length = Math.sqrt( fx * fx + fy * fy + fz * fz );
			if ( ! ( length >= 1e-10 && length < Infinity ) ) continue;

			const part = 1 / length;
			fx *= part;
			fy *= part;
			fz *= part;

			if ( push !== 0 ) {

				const mx = fx * push, my = fy * push, mz = fz * push;
				px += mx; py += my; pz += mz;
				qx += mx; qy += my; qz += mz;
				rx += mx; ry += my; rz += mz;

			}

			const p = 9 * count;
			points[ p ] = px; points[ p + 1 ] = py; points[ p + 2 ] = pz;
			points[ p + 3 ] = qx; points[ p + 4 ] = qy; points[ p + 5 ] = qz;
			points[ p + 6 ] = rx; points[ p + 7 ] = ry; points[ p + 8 ] = rz;

			if ( shaded ) {

				at[ 0 ] = i;
				at[ 1 ] = j;
				at[ 2 ] = k;

				for ( let c = 0; c < 3; c ++ ) {

					let nx = fx, ny = fy, nz = fz;

					if ( firstNormal >= 0 ) {

						const n = firstNormal + 3 * at[ c ];
						x = data[ n ]; y = data[ n + 1 ]; z = data[ n + 2 ];
						const tx = nax * x + nbx * y + ncx * z, ty = nay * x + nby * y + ncy * z, tz = naz * x + nbz * y + ncz * z;
						const squared = tx * tx + ty * ty + tz * tz;

						if ( squared > 1e-10 ) {

							let scale = 1 / Math.sqrt( squared );
							if ( ( tx * fx + ty * fy + tz * fz ) * scale < 0 ) scale = - scale;
							nx = tx * scale;
							ny = ty * scale;
							nz = tz * scale;

						}

					}

					normals[ p + 3 * c ] = nx;
					normals[ p + 3 * c + 1 ] = ny;
					normals[ p + 3 * c + 2 ] = nz;

					const u = firstUV >= 0 ? data[ firstUV + 2 * at[ c ] ] : 0, v = firstUV >= 0 ? data[ firstUV + 2 * at[ c ] + 1 ] : 0;
					uvs[ 6 * count + 2 * c ] = Number.isFinite( u ) ? u : 0;
					uvs[ 6 * count + 2 * c + 1 ] = Number.isFinite( v ) ? v : 0;

				}

				areas[ count ] = 0.5 * length;

			}

			corners[ count ] = corner;
			count ++;

		}

		ends[ d ] = count;

	}

	return count;

}

/**
 * Calls a function for a mesh, or for each instance of an `InstancedMesh`.
 *
 * @param {Object} mesh - The mesh.
 * @param {function(Matrix4, number): void} visit - Called with the world matrix and the number of each instance.
 */
function forEachInstance( mesh, visit ) {

	if ( mesh.isInstancedMesh !== true ) {

		visit( mesh.matrixWorld, 0 );
		return;

	}

	for ( let i = 0; i < mesh.count; i ++ ) {

		mesh.getMatrixAt( i, _matrix );
		visit( _matrix.premultiply( mesh.matrixWorld ), i );

	}

}

export { SceneTriangles, forEachInstance };
