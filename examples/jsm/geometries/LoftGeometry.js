import {
	BufferAttribute,
	BufferGeometry,
	Float32BufferAttribute,
	ShapeUtils,
	Uint16BufferAttribute,
	Uint32BufferAttribute,
	Vector2,
	Vector3
} from 'three';

const _vector = /*@__PURE__*/ new Vector3();

/**
 * This class can be used to generate a geometry by lofting (skinning) a surface
 * through a series of cross sections. Each section is an array of points in 3D
 * space and all sections must have the same number of points.
 *
 * `LoftGeometry` is the general case of geometries like {@link LatheGeometry}
 * (which revolves a fixed profile around an axis) or {@link TubeGeometry}
 * (which sweeps a circular section along a path): the sections can have any
 * shape, and can change shape, size, position and orientation from one
 * section to the next.
 *
 * Sections wind around the loft so the resulting face normals point outwards
 * when each section is ordered counterclockwise as seen from the end of the
 * loft, looking back towards the start. If the surface appears inside out,
 * reverse the point order of each section.
 *
 * ```js
 * const sections = [];
 *
 * for ( let i = 0; i <= 10; i ++ ) {
 *
 * 	const points = [];
 * 	const radius = 2 + Math.sin( i * 0.8 );
 *
 * 	for ( let j = 0; j < 32; j ++ ) {
 *
 * 		const angle = j / 32 * Math.PI * 2;
 * 		points.push( new THREE.Vector3( Math.sin( angle ) * radius, i, Math.cos( angle ) * radius ) );
 *
 * 	}
 *
 * 	sections.push( points );
 *
 * }
 *
 * const geometry = new LoftGeometry( sections, { capStart: true, capEnd: true } );
 * const material = new THREE.MeshStandardMaterial( { color: 0x00ff00 } );
 * const mesh = new THREE.Mesh( geometry, material );
 * scene.add( mesh );
 * ```
 *
 * @augments BufferGeometry
 * @three_import import { LoftGeometry } from 'three/addons/geometries/LoftGeometry.js';
 */
class LoftGeometry extends BufferGeometry {

	/**
	 * Constructs a new loft geometry.
	 *
	 * @param {Array<Array<Vector3>>} sections - The cross sections to skin. At least
	 * two sections are required and all sections must have the same number of points.
	 * @param {Object} [options={}] - The loft options.
	 * @param {boolean} [options.closed=true] - Whether each section is treated as a
	 * closed ring (e.g. a fuselage) or an open strip (e.g. a ribbon).
	 * @param {boolean} [options.capStart=false] - Whether the first section is closed
	 * with a cap or not.
	 * @param {boolean} [options.capEnd=false] - Whether the last section is closed
	 * with a cap or not.
	 */
	constructor( sections = [], options = {} ) {

		super();

		this.type = 'LoftGeometry';

		const { closed = true, capStart = false, capEnd = false } = options;

		/**
		 * Holds the constructor parameters that have been
		 * used to generate the geometry. Any modification
		 * after instantiation does not change the geometry.
		 *
		 * @type {Object}
		 */
		this.parameters = {
			sections: sections,
			closed: closed,
			capStart: capStart,
			capEnd: capEnd
		};

		const rows = sections.length;

		if ( rows < 2 ) {

			console.error( 'THREE.LoftGeometry: At least two sections are required.' );
			return;

		}

		const columns = sections[ 0 ].length;

		for ( let i = 1; i < rows; i ++ ) {

			if ( sections[ i ].length !== columns ) {

				console.error( 'THREE.LoftGeometry: All sections must have the same number of points.' );
				return;

			}

		}

		// closed sections repeat their first point so the surface can wrap
		// around with continuous uvs

		const pointsPerRow = closed ? columns + 1 : columns;
		const wallVerts = rows * pointsPerRow;
		const wallIndices = pointsPerRow > 1 ? ( rows - 1 ) * ( pointsPerRow - 1 ) * 6 : 0;

		const caps = [];
		if ( capStart === true ) caps.push( prepareCap( 0 ) );
		if ( capEnd === true ) caps.push( prepareCap( rows - 1 ) );

		let totalVerts = wallVerts;
		let totalIndices = wallIndices;
		for ( let c = 0; c < caps.length; c ++ ) {

			totalVerts += columns;
			totalIndices += caps[ c ].faces.length * 3;

		}

		// buffers

		const needsUint32 = totalIndices > 0 && totalVerts - 1 >= 65535;
		const indices = needsUint32 ? new Uint32Array( totalIndices ) : new Uint16Array( totalIndices );
		const vertices = new Float32Array( totalVerts * 3 );
		const uvs = new Float32Array( totalVerts * 2 );

		// uvs follow arc length so uneven sections and points map evenly

		const rowU = new Float64Array( rows );

		for ( let i = 1; i < rows; i ++ ) {

			let distance = 0;
			const curr = sections[ i ], prev = sections[ i - 1 ];

			for ( let j = 0; j < columns; j ++ ) {

				const dx = curr[ j ].x - prev[ j ].x, dy = curr[ j ].y - prev[ j ].y, dz = curr[ j ].z - prev[ j ].z;
				distance += Math.sqrt( dx * dx + dy * dy + dz * dz );

			}

			rowU[ i ] = rowU[ i - 1 ] + distance / columns;

		}

		const totalU = rowU[ rows - 1 ];

		// generate vertices and uvs

		const colV = new Float64Array( pointsPerRow );
		let vo = 0, uo = 0;

		for ( let i = 0; i < rows; i ++ ) {

			const section = sections[ i ];
			colV[ 0 ] = 0;

			for ( let j = 1; j < pointsPerRow; j ++ ) {

				const a = section[ j % columns ], b = section[ ( j - 1 ) % columns ];
				const dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
				colV[ j ] = colV[ j - 1 ] + Math.sqrt( dx * dx + dy * dy + dz * dz );

			}

			const totalV = colV[ pointsPerRow - 1 ];
			const uVal = totalU > 0 ? rowU[ i ] / totalU : i / ( rows - 1 );

			for ( let j = 0; j < pointsPerRow; j ++ ) {

				const point = section[ j % columns ];
				vertices[ vo ++ ] = point.x; vertices[ vo ++ ] = point.y; vertices[ vo ++ ] = point.z;
				uvs[ uo ++ ] = uVal; uvs[ uo ++ ] = totalV > 0 ? colV[ j ] / totalV : j / ( pointsPerRow - 1 );

			}

		}

		// generate indices

		let io = 0;

		for ( let i = 0; i < rows - 1; i ++ ) {

			const row0 = i * pointsPerRow, row1 = row0 + pointsPerRow;

			for ( let j = 0; j < pointsPerRow - 1; j ++ ) {

				const a = row0 + j, b = a + 1, c = row1 + j + 1, d = row1 + j;
				indices[ io ++ ] = a; indices[ io ++ ] = b; indices[ io ++ ] = d;
				indices[ io ++ ] = b; indices[ io ++ ] = c; indices[ io ++ ] = d;

			}

		}

		// generate caps

		for ( let c = 0; c < caps.length; c ++ ) {

			const indexOffset = vo / 3;
			const { points, contour, faces, minX, minY, width, height } = caps[ c ];

			for ( let i = 0; i < columns; i ++ ) {

				const point = points[ i ];
				vertices[ vo ++ ] = point.x; vertices[ vo ++ ] = point.y; vertices[ vo ++ ] = point.z;
				uvs[ uo ++ ] = ( contour[ i ].x - minX ) / width; uvs[ uo ++ ] = ( contour[ i ].y - minY ) / height;

			}

			for ( let i = 0; i < faces.length; i ++ ) {

				const face = faces[ i ];
				indices[ io ++ ] = indexOffset + face[ 0 ];
				indices[ io ++ ] = indexOffset + face[ 1 ];
				indices[ io ++ ] = indexOffset + face[ 2 ];

			}

		}

		// compute vertex normals directly in typed arrays

		const normals = new Float32Array( totalVerts * 3 );

		for ( let i = 0; i < totalIndices; i += 3 ) {

			const vA = indices[ i ] * 3, vB = indices[ i + 1 ] * 3, vC = indices[ i + 2 ] * 3;
			const cbX = vertices[ vC ] - vertices[ vB ], cbY = vertices[ vC + 1 ] - vertices[ vB + 1 ], cbZ = vertices[ vC + 2 ] - vertices[ vB + 2 ];
			const abX = vertices[ vA ] - vertices[ vB ], abY = vertices[ vA + 1 ] - vertices[ vB + 1 ], abZ = vertices[ vA + 2 ] - vertices[ vB + 2 ];
			const nx = cbY * abZ - cbZ * abY, ny = cbZ * abX - cbX * abZ, nz = cbX * abY - cbY * abX;

			normals[ vA ] += nx; normals[ vA + 1 ] += ny; normals[ vA + 2 ] += nz;
			normals[ vB ] += nx; normals[ vB + 1 ] += ny; normals[ vB + 2 ] += nz;
			normals[ vC ] += nx; normals[ vC + 1 ] += ny; normals[ vC + 2 ] += nz;

		}

		for ( let i = 0, len = normals.length; i < len; i += 3 ) {

			const nx = normals[ i ], ny = normals[ i + 1 ], nz = normals[ i + 2 ];
			const invL = 1 / ( Math.sqrt( nx * nx + ny * ny + nz * nz ) || 1 );
			normals[ i ] = nx * invL; normals[ i + 1 ] = ny * invL; normals[ i + 2 ] = nz * invL;

		}

		// the seam vertices of closed sections are duplicated so their computed
		// normals must be averaged to achieve smooth shading across the seam

		if ( closed === true ) {

			for ( let i = 0; i < rows; i ++ ) {

				const a = ( i * pointsPerRow ) * 3;
				const b = ( i * pointsPerRow + ( pointsPerRow - 1 ) ) * 3;
				const sx = normals[ a ] + normals[ b ], sy = normals[ a + 1 ] + normals[ b + 1 ], sz = normals[ a + 2 ] + normals[ b + 2 ];
				const invL = 1 / ( Math.sqrt( sx * sx + sy * sy + sz * sz ) || 1 );

				normals[ a ] = normals[ b ] = sx * invL;
				normals[ a + 1 ] = normals[ b + 1 ] = sy * invL;
				normals[ a + 2 ] = normals[ b + 2 ] = sz * invL;

			}

		}

		// build geometry

		this.setIndex( needsUint32 ? new Uint32BufferAttribute( indices.buffer, 1 ) : new Uint16BufferAttribute( indices.buffer, 1 ) );
		this.setAttribute( 'position', new Float32BufferAttribute( vertices.buffer, 3 ) );
		this.setAttribute( 'uv', new Float32BufferAttribute( uvs.buffer, 2 ) );
		this.setAttribute( 'normal', new BufferAttribute( normals, 3 ) );

		function prepareCap( sectionIndex ) {

			const section = sections[ sectionIndex ];

			// compute the centroid of the section and the normal of its plane
			// via Newell's method

			const centroid = new Vector3();
			const normal = new Vector3();

			for ( let i = 0; i < columns; i ++ ) {

				const p = section[ i ];
				const q = section[ ( i + 1 ) % columns ];

				centroid.add( p );

				normal.x += ( p.y - q.y ) * ( p.z + q.z );
				normal.y += ( p.z - q.z ) * ( p.x + q.x );
				normal.z += ( p.x - q.x ) * ( p.y + q.y );

			}

			centroid.divideScalar( columns );
			normal.normalize();

			// make sure the cap faces away from the rest of the surface

			const neighbor = sections[ sectionIndex === 0 ? 1 : rows - 2 ];

			_vector.set( 0, 0, 0 );

			for ( let i = 0; i < columns; i ++ ) _vector.add( neighbor[ i ] );

			_vector.divideScalar( columns ).sub( centroid );

			if ( normal.dot( _vector ) > 0 ) normal.negate();

			// project the section onto the cap plane

			const tangent = new Vector3( 1, 0, 0 );

			if ( Math.abs( normal.x ) > 0.9 ) tangent.set( 0, 1, 0 );

			const bitangent = new Vector3().crossVectors( normal, tangent ).normalize();
			tangent.crossVectors( bitangent, normal );

			const contour = [];
			const points = section.slice();

			for ( let i = 0; i < columns; i ++ ) {

				_vector.subVectors( points[ i ], centroid );
				contour.push( new Vector2( _vector.dot( tangent ), _vector.dot( bitangent ) ) );

			}

			// triangulateShape() expects contours in counterclockwise order

			if ( ShapeUtils.isClockWise( contour ) === true ) {

				contour.reverse();
				points.reverse();

			}

			const faces = ShapeUtils.triangulateShape( contour, [] );

			// compute the bounding box of the contour for uv generation

			const min = new Vector2( Infinity, Infinity );
			const max = new Vector2( - Infinity, - Infinity );

			for ( let i = 0; i < columns; i ++ ) {

				min.min( contour[ i ] );
				max.max( contour[ i ] );

			}

			const width = Math.max( max.x - min.x, Number.EPSILON );
			const height = Math.max( max.y - min.y, Number.EPSILON );

			return { points, contour, faces, minX: min.x, minY: min.y, width, height };

		}

	}

	copy( source ) {

		super.copy( source );

		this.parameters = Object.assign( {}, source.parameters );

		return this;

	}

}

export { LoftGeometry };
