import {
	BufferAttribute,
	Float32BufferAttribute,
	Triangle,
	Uint16BufferAttribute,
	Uint32BufferAttribute,
	Vector2,
	Vector3
} from 'three';

const _face = new Triangle();
const _color = new Vector3();
const _uva = new Vector2(), _uvb = new Vector2(), _uvc = new Vector2();

/**
 * Utility class for sampling weighted random points on the surface of a mesh.
 *
 * Building the sampler is a one-time O(n) operation. Once built, any number of
 * random samples may be selected in O(logn) time. Memory usage is O(n).
 *
 * References:
 * - {@link http://www.joesfer.com/?p=84}
 * - {@link https://stackoverflow.com/a/4322940/1314762}
 *
 * ```js
 * const sampler = new MeshSurfaceSampler( surfaceMesh )
 * 	.setWeightAttribute( 'color' )
 * 	.build();
 *
 * const mesh = new THREE.InstancedMesh( sampleGeometry, sampleMaterial, 100 );
 *
 * const position = new THREE.Vector3();
 * const matrix = new THREE.Matrix4();
 *
 * // Sample randomly from the surface, creating an instance of the sample geometry at each sample point.
 *
 * for ( let i = 0; i < 100; i ++ ) {
 *
 * 	sampler.sample( position );
 * 	matrix.makeTranslation( position.x, position.y, position.z );
 * 	mesh.setMatrixAt( i, matrix );
 *
 * }
 *
 * scene.add( mesh );
 * ```
 *
 * @three_import import { MeshSurfaceSampler } from 'three/addons/math/MeshSurfaceSampler.js';
 */
class MeshSurfaceSampler {

	/**
	 * Constructs a mesh surface sampler.
	 *
	 * @param {Mesh} mesh - Surface mesh from which to sample.
	 */
	constructor( mesh ) {

		this.geometry = mesh.geometry;
		this.randomFunction = Math.random;

		this.indexAttribute = this.geometry.index;
		this.positionAttribute = this.geometry.getAttribute( 'position' );
		this.normalAttribute = this.geometry.getAttribute( 'normal' );
		this.colorAttribute = this.geometry.getAttribute( 'color' );
		this.uvAttribute = this.geometry.getAttribute( 'uv' );
		this.weightAttribute = null;

		this.distribution = null;
		this._firstFaces = null;

	}

	/**
	 * Specifies a vertex attribute to be used as a weight when sampling from the surface.
	 * Faces with higher weights are more likely to be sampled, and those with weights of
	 * zero will not be sampled at all. For vector attributes, only .x is used in sampling.
	 *
	 * If no weight attribute is selected, sampling is randomly distributed by area.
	 *
	 * @param {string} name - The attribute name.
	 * @return {MeshSurfaceSampler} A reference to this sampler.
	 */
	setWeightAttribute( name ) {

		this.weightAttribute = name ? this.geometry.getAttribute( name ) : null;

		return this;

	}

	/**
	 * Processes the input geometry and prepares to return samples. Any configuration of the
	 * geometry or sampler must occur before this method is called. Time complexity is O(n)
	 * for a surface with n faces.
	 *
	 * @return {MeshSurfaceSampler} A reference to this sampler.
	 */
	build() {

		const indexAttribute = this.indexAttribute;
		const positionAttribute = this.positionAttribute;
		const weightAttribute = this.weightAttribute;

		const totalFaces = indexAttribute ? ( indexAttribute.count / 3 ) : ( positionAttribute.count / 3 );
		const distribution = new Float32Array( totalFaces );

		const isPlain = ( attr, isIdx ) => attr.isBufferAttribute && ! attr.isInterleavedBufferAttribute && ! attr.normalized && (
			isIdx
				? ( attr.itemSize === 1 && ( attr.constructor === BufferAttribute || attr.constructor === Uint16BufferAttribute || attr.constructor === Uint32BufferAttribute ) )
				: ( attr.constructor === BufferAttribute || attr.constructor === Float32BufferAttribute )
		);

		let posArr = isPlain( positionAttribute, false ) && positionAttribute.itemSize === 3 ? positionAttribute.array : null;
		if ( posArr === null ) {

			posArr = new Float64Array( positionAttribute.count * 3 );
			for ( let i = 0, o = 0; i < positionAttribute.count; i ++, o += 3 ) {

				posArr[ o ] = positionAttribute.getX( i ); posArr[ o + 1 ] = positionAttribute.getY( i ); posArr[ o + 2 ] = positionAttribute.getZ( i );

			}

		}

		let idxArr = null;
		if ( indexAttribute ) {

			idxArr = isPlain( indexAttribute, true ) ? indexAttribute.array : new Uint32Array( indexAttribute.count );
			if ( idxArr !== indexAttribute.array ) {

				for ( let i = 0; i < indexAttribute.count; i ++ ) idxArr[ i ] = indexAttribute.getX( i );

			}

		}

		let weightArr = null, weightStride = 1;
		if ( weightAttribute ) {

			if ( isPlain( weightAttribute, false ) ) {

				weightArr = weightAttribute.array;
				weightStride = weightAttribute.itemSize;

			} else {

				weightArr = new Float64Array( weightAttribute.count );
				for ( let i = 0; i < weightAttribute.count; i ++ ) weightArr[ i ] = weightAttribute.getX( i );

			}

		}

		// Accumulate weights for each mesh face and build cumulative distribution.

		let cumulativeTotal = 0;

		for ( let i = 0, f = 0; i < totalFaces; i ++, f += 3 ) {

			const i0 = idxArr ? idxArr[ f ] : f;
			const i1 = idxArr ? idxArr[ f + 1 ] : f + 1;
			const i2 = idxArr ? idxArr[ f + 2 ] : f + 2;

			let faceWeight = weightArr
				? ( weightArr[ i0 * weightStride ] + weightArr[ i1 * weightStride ] + weightArr[ i2 * weightStride ] )
				: 1;

			const p0 = i0 * 3, p1 = i1 * 3, p2 = i2 * 3;
			const v0x = posArr[ p2 ] - posArr[ p1 ], v0y = posArr[ p2 + 1 ] - posArr[ p1 + 1 ], v0z = posArr[ p2 + 2 ] - posArr[ p1 + 2 ];
			const v1x = posArr[ p0 ] - posArr[ p1 ], v1y = posArr[ p0 + 1 ] - posArr[ p1 + 1 ], v1z = posArr[ p0 + 2 ] - posArr[ p1 + 2 ];
			const cx = v0y * v1z - v0z * v1y, cy = v0z * v1x - v0x * v1z, cz = v0x * v1y - v0y * v1x;

			faceWeight *= Math.sqrt( cx * cx + cy * cy + cz * cz ) * 0.5;
			cumulativeTotal += Math.fround( faceWeight );
			distribution[ i ] = cumulativeTotal;

		}

		// The first face that can be the answer, for each of as many equal parts of the total as there are faces

		const firstFaces = new Uint32Array( distribution.length );

		for ( let i = 0, face = 0; i < firstFaces.length; i ++ ) {

			const x = i / firstFaces.length * cumulativeTotal;
			while ( face < distribution.length - 1 && distribution[ face ] <= x ) face ++;
			firstFaces[ i ] = face;

		}

		this.distribution = distribution;
		this._firstFaces = firstFaces;
		return this;

	}

	/**
	 * Allows to set a custom random number generator. Default is `Math.random()`.
	 *
	 * @param {Function} randomFunction - A random number generator.
	 * @return {MeshSurfaceSampler} A reference to this sampler.
	 */
	setRandomGenerator( randomFunction ) {

		this.randomFunction = randomFunction;
		return this;

	}

	/**
	 * Selects a random point on the surface of the input geometry, returning the
	 * position and optionally the normal vector, color and UV Coordinate at that point.
	 * Time complexity is O(log n) for a surface with n faces.
	 *
	 * @param {Vector3} targetPosition - The target object holding the sampled position.
	 * @param {Vector3} targetNormal - The target object holding the sampled normal.
	 * @param {Color} targetColor - The target object holding the sampled color.
	 * @param {Vector2} targetUV -  The target object holding the sampled uv coordinates.
	 * @return {MeshSurfaceSampler} A reference to this sampler.
	 */
	sample( targetPosition, targetNormal, targetColor, targetUV ) {

		const faceIndex = this._sampleFaceIndex();
		return this._sampleFace( faceIndex, targetPosition, targetNormal, targetColor, targetUV );

	}

	// private

	_sampleFaceIndex() {

		const cumulativeTotal = this.distribution[ this.distribution.length - 1 ];
		return this._findFace( this.randomFunction() * cumulativeTotal );

	}

	_findFace( x ) {

		const { distribution, _firstFaces } = this, last = distribution.length - 1;
		if ( ! ( x < distribution[ last ] ) ) return last;

		let face = _firstFaces[ Math.min( last, Math.floor( x / distribution[ last ] * distribution.length ) ) ];
		while ( distribution[ face ] <= x ) face ++;
		while ( face > 0 && distribution[ face - 1 ] > x ) face --;

		return face;

	}

	_sampleFace( faceIndex, targetPosition, targetNormal, targetColor, targetUV ) {

		let u = this.randomFunction();
		let v = this.randomFunction();

		if ( u + v > 1 ) {

			u = 1 - u;
			v = 1 - v;

		}

		// get the vertex attribute indices
		const indexAttribute = this.indexAttribute;
		let i0 = faceIndex * 3;
		let i1 = faceIndex * 3 + 1;
		let i2 = faceIndex * 3 + 2;
		if ( indexAttribute ) {

			i0 = indexAttribute.getX( i0 );
			i1 = indexAttribute.getX( i1 );
			i2 = indexAttribute.getX( i2 );

		}

		_face.a.fromBufferAttribute( this.positionAttribute, i0 );
		_face.b.fromBufferAttribute( this.positionAttribute, i1 );
		_face.c.fromBufferAttribute( this.positionAttribute, i2 );

		targetPosition
			.set( 0, 0, 0 )
			.addScaledVector( _face.a, u )
			.addScaledVector( _face.b, v )
			.addScaledVector( _face.c, 1 - ( u + v ) );

		if ( targetNormal !== undefined ) {

			if ( this.normalAttribute !== undefined ) {

				_face.a.fromBufferAttribute( this.normalAttribute, i0 );
				_face.b.fromBufferAttribute( this.normalAttribute, i1 );
				_face.c.fromBufferAttribute( this.normalAttribute, i2 );
				targetNormal.set( 0, 0, 0 ).addScaledVector( _face.a, u ).addScaledVector( _face.b, v ).addScaledVector( _face.c, 1 - ( u + v ) ).normalize();

			} else {

				_face.getNormal( targetNormal );

			}

		}

		if ( targetColor !== undefined && this.colorAttribute !== undefined ) {

			_face.a.fromBufferAttribute( this.colorAttribute, i0 );
			_face.b.fromBufferAttribute( this.colorAttribute, i1 );
			_face.c.fromBufferAttribute( this.colorAttribute, i2 );

			_color
				.set( 0, 0, 0 )
				.addScaledVector( _face.a, u )
				.addScaledVector( _face.b, v )
				.addScaledVector( _face.c, 1 - ( u + v ) );

			targetColor.r = _color.x;
			targetColor.g = _color.y;
			targetColor.b = _color.z;

		}

		if ( targetUV !== undefined && this.uvAttribute !== undefined ) {

			_uva.fromBufferAttribute( this.uvAttribute, i0 );
			_uvb.fromBufferAttribute( this.uvAttribute, i1 );
			_uvc.fromBufferAttribute( this.uvAttribute, i2 );
			targetUV.set( 0, 0 ).addScaledVector( _uva, u ).addScaledVector( _uvb, v ).addScaledVector( _uvc, 1 - ( u + v ) );

		}

		return this;

	}

}

export { MeshSurfaceSampler };
