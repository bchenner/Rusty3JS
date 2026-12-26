import {
	Color,
	ColorManagement,
	Matrix3,
	SRGBColorSpace,
	Vector2,
	Vector3
} from 'three';
import { printRows } from '../wasm/RustyNumbers.js';

/**
 * An exporter for OBJ.
 *
 * `OBJExporter` is not able to export material data into MTL files so only geometry data are supported.
 *
 * ```js
 * const exporter = new OBJExporter();
 * const data = exporter.parse( scene );
 * ```
 *
 * @three_import import { OBJExporter } from 'three/addons/exporters/OBJExporter.js';
 */
class OBJExporter {

	/**
	 * Parses the given 3D object and generates the OBJ output.
	 *
	 * If the 3D object is composed of multiple children and geometry, they are merged into a single mesh in the file.
	 *
	 * @param {Object3D} object - The 3D object to export.
	 * @return {string} The exported OBJ.
	 */
	parse( object ) {

		let output = '';

		let indexVertex = 0;
		let indexVertexUvs = 0;
		let indexNormals = 0;

		const vertex = new Vector3();
		const color = new Color();
		const normal = new Vector3();
		const uv = new Vector2();

		function parseMesh( mesh ) {

			let nbVertex = 0;
			let nbNormals = 0;
			let nbVertexUvs = 0;

			const geometry = mesh.geometry;

			const normalMatrixWorld = new Matrix3();

			// shortcuts
			const vertices = geometry.getAttribute( 'position' );
			const normals = geometry.getAttribute( 'normal' );
			const uvs = geometry.getAttribute( 'uv' );
			const colors = geometry.getAttribute( 'color' );
			const indices = geometry.getIndex();

			// name of the mesh object
			output += 'o ' + mesh.name + '\n';

			// name of the mesh material
			if ( mesh.material && mesh.material.name ) {

				output += 'usemtl ' + mesh.material.name + '\n';

			}

			// vertices

			if ( vertices !== undefined ) {

				const columns = colors !== undefined ? 6 : 3;
				const values = new Float64Array( vertices.count * columns );

				for ( let i = 0, l = vertices.count; i < l; i ++, nbVertex ++ ) {

					vertex.fromBufferAttribute( vertices, i );

					// transform the vertex to world space
					vertex.applyMatrix4( mesh.matrixWorld );
					vertex.toArray( values, i * columns );

					if ( colors !== undefined ) {

						color.fromBufferAttribute( colors, i );

						ColorManagement.workingToColorSpace( color, SRGBColorSpace );
						color.toArray( values, i * columns + 3 );

					}

				}

				// transform the vertices to export format
				output += printRows( colors !== undefined ? 'v # # # # # #\n' : 'v # # #\n', values );

			}

			// uvs

			if ( uvs !== undefined ) {

				const values = new Float64Array( uvs.count * 2 );

				for ( let i = 0, l = uvs.count; i < l; i ++, nbVertexUvs ++ ) {

					uv.fromBufferAttribute( uvs, i ).toArray( values, i * 2 );

				}

				// transform the uvs to export format
				output += printRows( 'vt # #\n', values );

			}

			// normals

			if ( normals !== undefined ) {

				normalMatrixWorld.getNormalMatrix( mesh.matrixWorld );

				const values = new Float64Array( normals.count * 3 );

				for ( let i = 0, l = normals.count; i < l; i ++, nbNormals ++ ) {

					normal.fromBufferAttribute( normals, i );

					// transform the normal to world space
					normal.applyMatrix3( normalMatrixWorld ).normalize().toArray( values, i * 3 );

				}

				// transform the normals to export format
				output += printRows( 'vn # # #\n', values );

			}

			// faces

			let starts = [ indexVertex ], number = '#';
			if ( uvs ) starts.push( indexVertexUvs );
			if ( normals ) starts.push( indexNormals );

			if ( starts.every( ( start ) => start === indexVertex ) ) {

				starts = [ indexVertex ];
				number = '=';

			}

			const corners = Math.ceil( ( indices !== null ? indices.count : vertices.count ) / 3 ) * 3;
			const values = new Float64Array( corners * starts.length );

			for ( let i = 0, n = 0; i < corners; i ++ ) {

				const j = ( indices !== null ? indices.getX( i ) : i ) + 1;

				for ( let k = 0; k < starts.length; k ++ ) values[ n ++ ] = starts[ k ] + j;

			}

			// transform the faces to export format
			const corner = '#' + ( normals || uvs ? '/' + ( uvs ? number : '' ) + ( normals ? '/' + number : '' ) : '' );
			output += printRows( `f ${ corner } ${ corner } ${ corner }\n`, values );

			// update index
			indexVertex += nbVertex;
			indexVertexUvs += nbVertexUvs;
			indexNormals += nbNormals;

		}

		function parseLine( line ) {

			let nbVertex = 0;

			const geometry = line.geometry;
			const type = line.type;

			// shortcuts
			const vertices = geometry.getAttribute( 'position' );
			const indices = geometry.getIndex();

			// name of the line object
			output += 'o ' + line.name + '\n';

			if ( vertices !== undefined ) {

				for ( let i = 0, l = vertices.count; i < l; i ++, nbVertex ++ ) {

					vertex.fromBufferAttribute( vertices, i );

					// transform the vertex to world space
					vertex.applyMatrix4( line.matrixWorld );

					// transform the vertex to export format
					output += 'v ' + vertex.x + ' ' + vertex.y + ' ' + vertex.z + '\n';

				}

			}

			if ( type === 'Line' ) {

				output += 'l ';

				if ( indices !== null ) {

					for ( let i = 0, l = indices.count; i < l; i ++ ) {

						const j = indices.getX( i ) + 1;

						output += ( indexVertex + j ) + ' ';

					}

				} else {

					for ( let j = 1, l = vertices.count; j <= l; j ++ ) {

						output += ( indexVertex + j ) + ' ';

					}

				}

				output += '\n';

			}

			if ( type === 'LineSegments' ) {

				if ( indices !== null ) {

					for ( let i = 0, l = indices.count - 1; i < l; i += 2 ) {

						const j = indices.getX( i ) + 1;
						const k = indices.getX( i + 1 ) + 1;

						output += 'l ' + ( indexVertex + j ) + ' ' + ( indexVertex + k ) + '\n';

					}

				} else {

					for ( let j = 1, k = j + 1, l = vertices.count; j < l; j += 2, k = j + 1 ) {

						output += 'l ' + ( indexVertex + j ) + ' ' + ( indexVertex + k ) + '\n';

					}

				}

			}

			// update index
			indexVertex += nbVertex;

		}

		function parsePoints( points ) {

			let nbVertex = 0;

			const geometry = points.geometry;

			const vertices = geometry.getAttribute( 'position' );
			const colors = geometry.getAttribute( 'color' );

			output += 'o ' + points.name + '\n';

			if ( vertices !== undefined ) {

				for ( let i = 0, l = vertices.count; i < l; i ++, nbVertex ++ ) {

					vertex.fromBufferAttribute( vertices, i );
					vertex.applyMatrix4( points.matrixWorld );

					output += 'v ' + vertex.x + ' ' + vertex.y + ' ' + vertex.z;

					if ( colors !== undefined ) {

						color.fromBufferAttribute( colors, i );

						ColorManagement.workingToColorSpace( color, SRGBColorSpace );

						output += ' ' + color.r + ' ' + color.g + ' ' + color.b;

					}

					output += '\n';

				}

				output += 'p ';

				for ( let j = 1, l = vertices.count; j <= l; j ++ ) {

					output += ( indexVertex + j ) + ' ';

				}

				output += '\n';

			}

			// update index
			indexVertex += nbVertex;

		}

		object.traverse( function ( child ) {

			if ( child.isMesh === true ) {

				parseMesh( child );

			}

			if ( child.isLine === true ) {

				parseLine( child );

			}

			if ( child.isPoints === true ) {

				parsePoints( child );

			}

		} );

		return output;

	}

}

export { OBJExporter };
