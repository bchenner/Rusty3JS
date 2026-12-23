import {
	BufferGeometry,
	Float32BufferAttribute
} from 'three';

/**
 * This class can be used to modify a geometry by breaking its edges if they
 * are longer than maximum length.
 *
 * ```js
 * const modifier = new TessellateModifier( 8, 6 );
 * geometry = modifier.modify( geometry );
 * ```
 *
 * @three_import import { TessellateModifier } from 'three/addons/modifiers/TessellateModifier.js';
 */
class TessellateModifier {

	/**
	 * Constructs a new Tessellate modifier.
	 *
	 * @param {number} [maxEdgeLength=0.1] - The maximum edge length.
	 * @param {number} [maxIterations=6] - The number of iterations.
	 */
	constructor( maxEdgeLength = 0.1, maxIterations = 6 ) {

		/**
		 * The maximum edge length.
		 *
		 * @type {number}
		 * @default 0.1
		 */
		this.maxEdgeLength = maxEdgeLength;

		/**
		 * The maximum number of iterations.
		 *
		 * @type {number}
		 * @default 6
		 */
		this.maxIterations = maxIterations;

	}

	/**
	 * Returns a new, modified version of the given geometry by applying a tessellation.
	 * Please note that the resulting geometry is always non-indexed.
	 *
	 * @param {BufferGeometry} geometry - The geometry to modify.
	 * @return {BufferGeometry} A new, modified geometry.
	 */
	modify( geometry ) {

		if ( geometry.index !== null ) {

			geometry = geometry.toNonIndexed();

		}

		//

		const maxIterations = this.maxIterations;
		const maxEdgeLengthSquared = this.maxEdgeLength * this.maxEdgeLength;

		const attributes = geometry.attributes;
		const names = [ 'position' ];
		const sizes = [ 3 ];
		const arrays = [ attributes.position.array ];

		for ( const [ name, size ] of [[ 'normal', 3 ], [ 'color', 3 ], [ 'uv', 2 ], [ 'uv1', 2 ]] ) {

			if ( attributes[ name ] !== undefined ) {

				names.push( name );
				sizes.push( size );
				arrays.push( attributes[ name ].array );

			}

		}

		let ownedFloat32 = false;

		for ( let iteration = 1; iteration <= maxIterations; iteration ++ ) {

			const pos = arrays[ 0 ];
			const triCount = Math.floor( pos.length / 9 );
			const modes = new Uint8Array( triCount );
			let outTris = triCount;

			for ( let t = 0, i = 0; t < triCount; t ++, i += 9 ) {

				const ax = pos[ i ], ay = pos[ i + 1 ], az = pos[ i + 2 ];
				const bx = pos[ i + 3 ], by = pos[ i + 4 ], bz = pos[ i + 5 ];
				const cx = pos[ i + 6 ], cy = pos[ i + 7 ], cz = pos[ i + 8 ];

				const abx = ax - bx, aby = ay - by, abz = az - bz;
				const bcx = bx - cx, bcy = by - cy, bcz = bz - cz;
				const acx = ax - cx, acy = ay - cy, acz = az - cz;

				const dab = abx * abx + aby * aby + abz * abz;
				const dbc = bcx * bcx + bcy * bcy + bcz * bcz;
				const dac = acx * acx + acy * acy + acz * acz;

				if ( dab > maxEdgeLengthSquared || dbc > maxEdgeLengthSquared || dac > maxEdgeLengthSquared ) {

					outTris ++;
					modes[ t ] = ( dab >= dbc && dab >= dac ) ? 1 : ( ( dbc >= dab && dbc >= dac ) ? 2 : 3 );

				}

			}

			if ( outTris === triCount ) break;

			const isFinal = iteration === maxIterations;
			ownedFloat32 = isFinal;

			for ( let a = 0; a < arrays.length; a ++ ) {

				const size = sizes[ a ];
				const s2 = size * 2, s3 = size * 3, s4 = size * 4, s5 = size * 5;
				const src = arrays[ a ];
				const dst = isFinal ? new Float32Array( outTris * s3 ) : new Float64Array( outTris * s3 );

				for ( let t = 0, i = 0, o = 0; t < triCount; t ++, i += s3 ) {

					const mode = modes[ t ];

					if ( mode === 0 ) {

						for ( let k = 0; k < s3; k ++ ) dst[ o + k ] = src[ i + k ];
						o += s3;

					} else if ( mode === 1 ) {

						for ( let k = 0; k < size; k ++ ) {

							const va = src[ i + k ], vb = src[ i + size + k ], vc = src[ i + s2 + k ];
							const vm = va + ( vb - va ) * 0.5;
							dst[ o + k ] = va; dst[ o + size + k ] = vm; dst[ o + s2 + k ] = vc;
							dst[ o + s3 + k ] = vm; dst[ o + s4 + k ] = vb; dst[ o + s5 + k ] = vc;

						}

						o += s3 * 2;

					} else if ( mode === 2 ) {

						for ( let k = 0; k < size; k ++ ) {

							const va = src[ i + k ], vb = src[ i + size + k ], vc = src[ i + s2 + k ];
							const vm = vb + ( vc - vb ) * 0.5;
							dst[ o + k ] = va; dst[ o + size + k ] = vb; dst[ o + s2 + k ] = vm;
							dst[ o + s3 + k ] = vm; dst[ o + s4 + k ] = vc; dst[ o + s5 + k ] = va;

						}

						o += s3 * 2;

					} else {

						for ( let k = 0; k < size; k ++ ) {

							const va = src[ i + k ], vb = src[ i + size + k ], vc = src[ i + s2 + k ];
							const vm = va + ( vc - va ) * 0.5;
							dst[ o + k ] = va; dst[ o + size + k ] = vb; dst[ o + s2 + k ] = vm;
							dst[ o + s3 + k ] = vm; dst[ o + s4 + k ] = vb; dst[ o + s5 + k ] = vc;

						}

						o += s3 * 2;

					}

				}

				arrays[ a ] = dst;

			}

		}

		const geometry2 = new BufferGeometry();

		for ( let a = 0; a < arrays.length; a ++ ) {

			const data = arrays[ a ];
			geometry2.setAttribute( names[ a ], new Float32BufferAttribute( ownedFloat32 ? data.buffer : data, sizes[ a ] ) );

		}

		return geometry2;

	}

}

export { TessellateModifier };
