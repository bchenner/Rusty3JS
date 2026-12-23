import {
	BufferAttribute,
	BufferGeometry,
	Float32BufferAttribute,
	FloatType,
	InstancedBufferAttribute,
	InterleavedBuffer,
	InterleavedBufferAttribute,
	MathUtils,
	TriangleFanDrawMode,
	TriangleStripDrawMode,
	TrianglesDrawMode,
	Uint16BufferAttribute,
	Uint32BufferAttribute,
	Vector3,
	Vector4,
} from 'three';

import { wasmCreasedNormals, wasmWeldVertices } from '../wasm/RustyWasmCore.js';

/**
 * @module BufferGeometryUtils
 * @three_import import * as BufferGeometryUtils from 'three/addons/utils/BufferGeometryUtils.js';
 */

/**
 * Computes vertex tangents using the MikkTSpace algorithm. MikkTSpace generates the same tangents consistently,
 * and is used in most modelling tools and normal map bakers. Use MikkTSpace for materials with normal maps,
 * because inconsistent tangents may lead to subtle visual issues in the normal map, particularly around mirrored
 * UV seams.
 *
 * In comparison to this method, {@link BufferGeometry#computeTangents} (a custom algorithm) generates tangents that
 * probably will not match the tangents in other software. The custom algorithm is sufficient for general use with a
 * custom material, and may be faster than MikkTSpace.
 *
 * Returns the original BufferGeometry. Indexed geometries will be de-indexed. Requires position, normal, and uv attributes.
 * Tangents are stored like the normals: normalized Int8 or Int16 when the normals are, Float32 otherwise.
 *
 * @param {BufferGeometry} geometry - The geometry to compute tangents for.
 * @param {Object} MikkTSpace - Instance of `examples/jsm/libs/mikktspace.module.js`, or `mikktspace` npm package.
 * The bundled JavaScript implementation is ready immediately. Await `MikkTSpace.ready` before using a WebAssembly implementation.
 * @param {boolean} [negateSign=true] - Whether to negate the sign component (.w) of each tangent.
 * Required for normal map conventions in some formats, including glTF.
 * @return {BufferGeometry} The updated geometry.
 */
function computeMikkTSpaceTangents( geometry, MikkTSpace, negateSign = true ) {

	if ( ! MikkTSpace || ! MikkTSpace.isReady ) {

		throw new Error( 'THREE.BufferGeometryUtils: Initialized MikkTSpace library required.' );

	}

	if ( ! geometry.hasAttribute( 'position' ) || ! geometry.hasAttribute( 'normal' ) || ! geometry.hasAttribute( 'uv' ) ) {

		throw new Error( 'THREE.BufferGeometryUtils: Tangents require "position", "normal", and "uv" attributes.' );

	}

	function getAttributeArray( attribute ) {

		if ( attribute.normalized || attribute.isInterleavedBufferAttribute ) {

			const dstArray = new Float32Array( attribute.count * attribute.itemSize );

			for ( let i = 0, j = 0; i < attribute.count; i ++ ) {

				dstArray[ j ++ ] = attribute.getX( i );
				dstArray[ j ++ ] = attribute.getY( i );

				if ( attribute.itemSize > 2 ) {

					dstArray[ j ++ ] = attribute.getZ( i );

				}

			}

			return dstArray;

		}

		if ( attribute.array instanceof Float32Array ) {

			return attribute.array;

		}

		return new Float32Array( attribute.array );

	}

	// MikkTSpace algorithm requires non-indexed input.

	const _geometry = geometry.index ? geometry.toNonIndexed() : geometry;

	// Compute vertex tangents.

	const tangents = MikkTSpace.generateTangents(

		getAttributeArray( _geometry.attributes.position ),
		getAttributeArray( _geometry.attributes.normal ),
		getAttributeArray( _geometry.attributes.uv )

	);

	// Texture coordinate convention of glTF differs from the apparent
	// default of the MikkTSpace library; .w component must be flipped.

	if ( negateSign ) {

		for ( let i = 3; i < tangents.length; i += 4 ) {

			tangents[ i ] *= - 1;

		}

	}

	//

	// Quantized normals get tangents of the same precision.

	const normal = _geometry.attributes.normal;
	const normalArray = normal.array;

	if ( normal.normalized && ( normalArray instanceof Int8Array || normalArray instanceof Int16Array ) ) {

		const quantized = new normalArray.constructor( tangents.length );

		for ( let i = 0; i < tangents.length; i ++ ) {

			quantized[ i ] = MathUtils.normalize( tangents[ i ], quantized );

		}

		_geometry.setAttribute( 'tangent', new BufferAttribute( quantized, 4, true ) );

	} else {

		_geometry.setAttribute( 'tangent', new BufferAttribute( tangents, 4 ) );

	}

	if ( geometry !== _geometry ) {

		geometry.copy( _geometry );

	}

	return geometry;

}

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

/**
 * Merges a set of geometries into a single instance. All geometries must have compatible attributes.
 *
 * @param {Array<BufferGeometry>} geometries - The geometries to merge.
 * @param {boolean} [useGroups=false] - Whether to use groups or not.
 * @return {?BufferGeometry} The merged geometry. Returns `null` if the merge does not succeed.
 */
function mergeGeometries( geometries, useGroups = false ) {

	const isIndexed = geometries[ 0 ].index !== null;

	const attributesUsed = new Set( Object.keys( geometries[ 0 ].attributes ) );
	const morphAttributesUsed = new Set( Object.keys( geometries[ 0 ].morphAttributes ) );

	const attributes = {};
	const morphAttributes = {};

	const morphTargetsRelative = geometries[ 0 ].morphTargetsRelative;

	const mergedGeometry = new BufferGeometry();
	mergedGeometry.morphTargetsRelative = morphTargetsRelative;

	let offset = 0;

	for ( let i = 0; i < geometries.length; ++ i ) {

		const geometry = geometries[ i ];
		let attributesCount = 0;
		let morphAttributesCount = 0;

		// ensure that all geometries are indexed, or none

		if ( isIndexed !== ( geometry.index !== null ) ) {

			console.error( 'THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index ' + i + '. All geometries must have compatible attributes; make sure index attribute exists among all geometries, or in none of them.' );
			return null;

		}

		// gather attributes, exit early if they're different

		for ( const name in geometry.attributes ) {

			if ( ! attributesUsed.has( name ) ) {

				console.error( 'THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index ' + i + '. All geometries must have compatible attributes; make sure "' + name + '" attribute exists among all geometries, or in none of them.' );
				return null;

			}

			if ( attributes[ name ] === undefined ) attributes[ name ] = [];

			attributes[ name ].push( geometry.attributes[ name ] );

			attributesCount ++;

		}

		// ensure geometries have the same number of attributes

		if ( attributesCount !== attributesUsed.size ) {

			console.error( 'THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index ' + i + '. Make sure all geometries have the same number of attributes.' );
			return null;

		}

		// gather morph attributes, exit early if they're different

		if ( morphTargetsRelative !== geometry.morphTargetsRelative ) {

			console.error( 'THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index ' + i + '. .morphTargetsRelative must be consistent throughout all geometries.' );
			return null;

		}

		for ( const name in geometry.morphAttributes ) {

			if ( ! morphAttributesUsed.has( name ) ) {

				console.error( 'THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index ' + i + '.  .morphAttributes must be consistent throughout all geometries.' );
				return null;

			}

			if ( geometry.morphAttributes[ name ].length !== geometries[ 0 ].morphAttributes[ name ].length ) {

				console.error( 'THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index ' + i + '. All geometries must have the same number of morph targets for the "' + name + '" morph attribute.' );
				return null;

			}

			if ( morphAttributes[ name ] === undefined ) morphAttributes[ name ] = [];

			morphAttributes[ name ].push( geometry.morphAttributes[ name ] );

			morphAttributesCount ++;

		}

		// ensure geometries have the same number of morph attributes

		if ( morphAttributesCount !== morphAttributesUsed.size ) {

			console.error( 'THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index ' + i + '. Make sure all geometries have the same number of morph attributes.' );
			return null;

		}

		if ( useGroups ) {

			let count;

			if ( isIndexed ) {

				count = geometry.index.count;

			} else if ( geometry.attributes.position !== undefined ) {

				count = geometry.attributes.position.count;

			} else {

				console.error( 'THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index ' + i + '. The geometry must have either an index or a position attribute' );
				return null;

			}

			mergedGeometry.addGroup( offset, count, i );

			offset += count;

		}

	}

	// merge indices

	if ( isIndexed ) {

		let totalIndexCount = 0;
		let indexOffset = 0;
		let needsUint32 = false;
		const indexArrays = new Array( geometries.length );

		for ( let i = 0; i < geometries.length; ++ i ) {

			const src = _toPlainIndex( geometries[ i ].index );
			indexArrays[ i ] = src;
			totalIndexCount += src.length;

			if ( ! needsUint32 ) {

				for ( let j = 0; j < src.length; ++ j ) {

					if ( src[ j ] + indexOffset >= 65535 ) {

						needsUint32 = true;
						break;

					}

				}

			}

			indexOffset += geometries[ i ].attributes.position.count;

		}

		const mergedIndex = needsUint32 ? new Uint32Array( totalIndexCount ) : new Uint16Array( totalIndexCount );
		indexOffset = 0;

		for ( let i = 0, write = 0; i < geometries.length; ++ i ) {

			const src = indexArrays[ i ];

			for ( let j = 0; j < src.length; ++ j ) {

				mergedIndex[ write ++ ] = src[ j ] + indexOffset;

			}

			indexOffset += geometries[ i ].attributes.position.count;

		}

		mergedGeometry.setIndex(
			needsUint32
				? new Uint32BufferAttribute( mergedIndex.buffer, 1 )
				: new Uint16BufferAttribute( mergedIndex.buffer, 1 )
		);

	}

	// merge attributes

	for ( const name in attributes ) {

		const mergedAttribute = mergeAttributes( attributes[ name ] );

		if ( ! mergedAttribute ) {

			console.error( 'THREE.BufferGeometryUtils: .mergeGeometries() failed while trying to merge the ' + name + ' attribute.' );
			return null;

		}

		mergedGeometry.setAttribute( name, mergedAttribute );

	}

	// merge morph attributes

	for ( const name in morphAttributes ) {

		const numMorphTargets = morphAttributes[ name ][ 0 ].length;
		if ( numMorphTargets === 0 ) continue;

		mergedGeometry.morphAttributes = mergedGeometry.morphAttributes || {};
		mergedGeometry.morphAttributes[ name ] = [];

		for ( let i = 0; i < numMorphTargets; ++ i ) {

			const morphAttributesToMerge = [];

			for ( let j = 0; j < morphAttributes[ name ].length; ++ j ) {

				morphAttributesToMerge.push( morphAttributes[ name ][ j ][ i ] );

			}

			const mergedMorphAttribute = mergeAttributes( morphAttributesToMerge );

			if ( ! mergedMorphAttribute ) {

				console.error( 'THREE.BufferGeometryUtils: .mergeGeometries() failed while trying to merge the ' + name + ' morphAttribute.' );
				return null;

			}

			mergedGeometry.morphAttributes[ name ].push( mergedMorphAttribute );

		}

	}

	return mergedGeometry;

}

/**
 * Merges a set of attributes into a single instance. All attributes must have compatible properties and types.
 * Instances of {@link InterleavedBufferAttribute} are not supported.
 *
 * @param {Array<BufferAttribute>} attributes - The attributes to merge.
 * @return {?BufferAttribute} The merged attribute. Returns `null` if the merge does not succeed.
 */
function mergeAttributes( attributes ) {

	let TypedArray;
	let itemSize;
	let normalized;
	let gpuType = - 1;
	let arrayLength = 0;

	for ( let i = 0; i < attributes.length; ++ i ) {

		const attribute = attributes[ i ];

		if ( TypedArray === undefined ) TypedArray = attribute.array.constructor;
		if ( TypedArray !== attribute.array.constructor ) {

			console.error( 'THREE.BufferGeometryUtils: .mergeAttributes() failed. BufferAttribute.array must be of consistent array types across matching attributes.' );
			return null;

		}

		if ( itemSize === undefined ) itemSize = attribute.itemSize;
		if ( itemSize !== attribute.itemSize ) {

			console.error( 'THREE.BufferGeometryUtils: .mergeAttributes() failed. BufferAttribute.itemSize must be consistent across matching attributes.' );
			return null;

		}

		if ( normalized === undefined ) normalized = attribute.normalized;
		if ( normalized !== attribute.normalized ) {

			console.error( 'THREE.BufferGeometryUtils: .mergeAttributes() failed. BufferAttribute.normalized must be consistent across matching attributes.' );
			return null;

		}

		const attributeGpuType = attribute.isInterleavedBufferAttribute ? FloatType : attribute.gpuType;

		if ( gpuType === - 1 ) gpuType = attributeGpuType;
		if ( gpuType !== attributeGpuType ) {

			console.error( 'THREE.BufferGeometryUtils: .mergeAttributes() failed. BufferAttribute.gpuType must be consistent across matching attributes.' );
			return null;

		}

		arrayLength += attribute.count * itemSize;

	}

	const array = new TypedArray( arrayLength );
	const result = new BufferAttribute( array, itemSize, normalized );
	let offset = 0;

	for ( let i = 0; i < attributes.length; ++ i ) {

		const attribute = attributes[ i ];
		if ( attribute.isInterleavedBufferAttribute ) {

			const tupleOffset = offset / itemSize;
			for ( let j = 0, l = attribute.count; j < l; j ++ ) {

				for ( let c = 0; c < itemSize; c ++ ) {

					const value = attribute.getComponent( j, c );
					result.setComponent( j + tupleOffset, c, value );

				}

			}

		} else {

			array.set( attribute.array, offset );

		}

		offset += attribute.count * itemSize;

	}

	if ( gpuType !== undefined ) {

		result.gpuType = gpuType;

	}

	return result;

}

/**
 * Performs a deep clone of the given buffer attribute.
 *
 * @param {BufferAttribute} attribute - The attribute to clone.
 * @return {BufferAttribute} The cloned attribute.
 */
function deepCloneAttribute( attribute ) {

	if ( attribute.isInterleavedBufferAttribute ) {

		return deinterleaveAttribute( attribute );

	}

	if ( attribute.isInstancedBufferAttribute ) {

		return new InstancedBufferAttribute().copy( attribute );

	}

	return new BufferAttribute().copy( attribute );

}

/**
 * Interleaves a set of attributes and returns a new array of corresponding attributes that share a
 * single {@link InterleavedBuffer} instance. All attributes must have compatible types.
 *
 * @param {Array<BufferAttribute>} attributes - The attributes to interleave.
 * @return {?Array<InterleavedBufferAttribute>} An array of interleaved attributes. If interleave does not succeed, the method returns `null`.
 */
function interleaveAttributes( attributes ) {

	// Interleaves the provided attributes into an InterleavedBuffer and returns
	// a set of InterleavedBufferAttributes for each attribute
	let TypedArray;
	let arrayLength = 0;
	let stride = 0;

	// calculate the length and type of the interleavedBuffer
	for ( let i = 0, l = attributes.length; i < l; ++ i ) {

		const attribute = attributes[ i ];

		if ( TypedArray === undefined ) TypedArray = attribute.array.constructor;
		if ( TypedArray !== attribute.array.constructor ) {

			console.error( 'AttributeBuffers of different types cannot be interleaved' );
			return null;

		}

		arrayLength += attribute.array.length;
		stride += attribute.itemSize;

	}

	// Create the set of buffer attributes
	const interleavedArray = new TypedArray( arrayLength );
	const interleavedBuffer = new InterleavedBuffer( interleavedArray, stride );
	let offset = 0;
	const res = [];
	const getters = [ 'getX', 'getY', 'getZ', 'getW' ];
	const setters = [ 'setX', 'setY', 'setZ', 'setW' ];

	for ( let j = 0, l = attributes.length; j < l; j ++ ) {

		const attribute = attributes[ j ];
		const itemSize = attribute.itemSize;
		const count = attribute.count;
		const attrOffset = offset;
		const iba = new InterleavedBufferAttribute( interleavedBuffer, itemSize, attrOffset, attribute.normalized );
		res.push( iba );

		offset += itemSize;

		// Move the data for each attribute into the new interleavedBuffer
		// at the appropriate offset
		if ( attribute.isBufferAttribute && ! attribute.isInterleavedBufferAttribute && ! attribute.normalized &&
			itemSize <= 4 && ( attribute.constructor === BufferAttribute || attribute.constructor === Float32BufferAttribute ) ) {

			const src = attribute.array;

			for ( let c = 0, s = 0, d = attrOffset; c < count; c ++, s += itemSize, d += stride ) {

				for ( let k = 0; k < itemSize; k ++ ) {

					interleavedArray[ d + k ] = src[ s + k ];

				}

			}

		} else {

			for ( let c = 0; c < count; c ++ ) {

				for ( let k = 0; k < itemSize; k ++ ) {

					iba[ setters[ k ] ]( c, attribute[ getters[ k ] ]( c ) );

				}

			}

		}

	}

	return res;

}

/**
 * Returns a new, non-interleaved version of the given attribute.
 *
 * @param {InterleavedBufferAttribute} attribute - The interleaved attribute.
 * @return {BufferAttribute} The non-interleaved attribute.
 */
function deinterleaveAttribute( attribute ) {

	const cons = attribute.data.array.constructor;
	const count = attribute.count;
	const itemSize = attribute.itemSize;
	const normalized = attribute.normalized;

	const array = new cons( count * itemSize );
	let newAttribute;
	if ( attribute.data.isInstancedInterleavedBuffer ) {

		newAttribute = new InstancedBufferAttribute( array, itemSize, normalized, attribute.data.meshPerAttribute );

	} else {

		newAttribute = new BufferAttribute( array, itemSize, normalized );

	}

	for ( let i = 0; i < count; i ++ ) {

		newAttribute.setX( i, attribute.getX( i ) );

		if ( itemSize >= 2 ) {

			newAttribute.setY( i, attribute.getY( i ) );

		}

		if ( itemSize >= 3 ) {

			newAttribute.setZ( i, attribute.getZ( i ) );

		}

		if ( itemSize >= 4 ) {

			newAttribute.setW( i, attribute.getW( i ) );

		}

	}

	return newAttribute;

}

/**
 * Deinterleaves all attributes on the given geometry.
 *
 * @param {BufferGeometry} geometry - The geometry to deinterleave.
 */
function deinterleaveGeometry( geometry ) {

	const attributes = geometry.attributes;
	const morphAttributes = geometry.morphAttributes;
	const attrMap = new Map();

	for ( const key in attributes ) {

		const attr = attributes[ key ];
		if ( attr.isInterleavedBufferAttribute ) {

			if ( ! attrMap.has( attr ) ) {

				attrMap.set( attr, deinterleaveAttribute( attr ) );

			}

			attributes[ key ] = attrMap.get( attr );

		}

	}

	for ( const key in morphAttributes ) {

		const morphAttribute = morphAttributes[ key ];

		for ( let i = 0, l = morphAttribute.length; i < l; i ++ ) {

			const attr = morphAttribute[ i ];
			if ( attr.isInterleavedBufferAttribute ) {

				if ( ! attrMap.has( attr ) ) {

					attrMap.set( attr, deinterleaveAttribute( attr ) );

				}

				morphAttribute[ i ] = attrMap.get( attr );

			}

		}

	}

}

/**
 * Returns the amount of bytes used by all attributes to represent the geometry.
 *
 * @param {BufferGeometry} geometry - The geometry.
 * @return {number} The estimate bytes used.
 */
function estimateBytesUsed( geometry ) {

	// Return the estimated memory used by this geometry in bytes
	// Calculate using itemSize, count, and BYTES_PER_ELEMENT to account
	// for InterleavedBufferAttributes.
	let mem = 0;
	for ( const name in geometry.attributes ) {

		const attr = geometry.getAttribute( name );
		mem += attr.count * attr.itemSize * attr.array.BYTES_PER_ELEMENT;

	}

	const indices = geometry.getIndex();
	mem += indices ? indices.count * indices.itemSize * indices.array.BYTES_PER_ELEMENT : 0;
	return mem;

}

const _hashFloat64 = new Float64Array( 1 );
const _hashInt32 = new Int32Array( _hashFloat64.buffer );

/**
 * Returns a new geometry with vertices for which all similar vertex attributes (within tolerance) are merged.
 *
 * @param {BufferGeometry} geometry - The geometry to merge vertices for.
 * @param {number} [tolerance=1e-4] - The tolerance value.
 * @return {BufferGeometry} - The new geometry with merged vertices.
 */
function mergeVertices( geometry, tolerance = 1e-4 ) {

	tolerance = Math.max( tolerance, Number.EPSILON );

	const indices = geometry.getIndex();
	const attributes = Object.values( geometry.attributes );

	let stride = 0;
	for ( const attr of attributes ) stride += attr.itemSize;

	const sourceCount = attributes.length > 0 ? attributes[ 0 ].count : 0;
	const vertexCount = indices ? indices.count : sourceCount;

	// quantize source attributes to the tolerance grid
	const halfTolerance = tolerance * 0.5;
	const hashMultiplier = Math.pow( 10, Math.log10( 1 / tolerance ) );
	const hashAdditive = halfTolerance * hashMultiplier;

	const welded = wasmWeldVertices( attributes, sourceCount, indices, hashMultiplier, hashAdditive );
	if ( welded !== null ) return createMergedGeometry( geometry, welded.indices, welded.sourceIndices );

	const quantized = new Float64Array( sourceCount * stride );
	let offset = 0;

	for ( const attr of attributes ) {

		const itemSize = attr.itemSize;

		for ( let i = 0; i < sourceCount; i ++ ) {

			for ( let k = 0; k < itemSize; k ++ ) {

				const v = Math.trunc( attr.getComponent( i, k ) * hashMultiplier + hashAdditive ) + 0;
				quantized[ i * stride + offset + k ] = v === v ? v : 0.5;

			}

		}

		offset += itemSize;

	}

	// deduplicate via open-addressed hash table (0xffffffff means empty)
	let tableSize = 1;
	while ( tableSize < sourceCount * 2 ) tableSize <<= 1;
	const tableMask = tableSize - 1;
	const table = new Uint32Array( tableSize ).fill( 0xffffffff );

	const remap = new Uint32Array( sourceCount ).fill( 0xffffffff );
	const sourceIndicesAll = new Uint32Array( sourceCount );
	const newIndices = new Uint32Array( vertexCount );
	let nextIndex = 0;

	for ( let i = 0; i < vertexCount; i ++ ) {

		const index = indices ? indices.getX( i ) : i;
		let merged = remap[ index ];

		if ( merged === 0xffffffff ) {

			const base = index * stride;
			let hash = 0x811c9dc5 | 0;

			for ( let k = 0; k < stride; k ++ ) {

				_hashFloat64[ 0 ] = quantized[ base + k ];
				hash ^= _hashInt32[ 0 ] ^ _hashInt32[ 1 ];
				hash = Math.imul( hash, 0x9e3779b1 );
				hash ^= hash >>> 16;

			}

			hash = Math.imul( hash, 0x85ebca6b );
			hash ^= hash >>> 13;
			hash = Math.imul( hash, 0xc2b2ae35 );
			hash ^= hash >>> 16;

			let slot = hash & tableMask;

			while ( true ) {

				const entry = table[ slot ];

				if ( entry === 0xffffffff ) {

					sourceIndicesAll[ nextIndex ] = index;
					merged = nextIndex ++;
					table[ slot ] = index;
					break;

				}

				const otherBase = entry * stride;
				let match = true;

				for ( let k = 0; k < stride; k ++ ) {

					if ( quantized[ otherBase + k ] !== quantized[ base + k ] ) {

						match = false;
						break;

					}

				}

				if ( match ) {

					merged = remap[ entry ];
					break;

				}

				slot = ( slot + 1 ) & tableMask;

			}

			remap[ index ] = merged;

		}

		newIndices[ i ] = merged;

	}

	return createMergedGeometry( geometry, newIndices, sourceIndicesAll.subarray( 0, nextIndex ) );

}

// Builds the mergeVertices() result from the merged index and the source vertex of each merged vertex.
function createMergedGeometry( geometry, newIndices, sourceIndices ) {

	const buffers = new Map();
	const result = geometry.clone();
	for ( const name in geometry.attributes ) {

		result.setAttribute( name, remapAttribute( geometry.attributes[ name ], sourceIndices, buffers ) );

	}

	for ( const name in geometry.morphAttributes ) {

		result.morphAttributes[ name ] = geometry.morphAttributes[ name ].map( attribute => remapAttribute( attribute, sourceIndices, buffers ) );

	}

	// indices

	result.setIndex( sourceIndices.length > 65535 ? new Uint32BufferAttribute( newIndices.buffer, 1 ) : new Uint16BufferAttribute( newIndices, 1 ) );

	return result;

}

/**
 * Converts the given geometry to the `TrianglesDrawMode` draw mode, which
 * corresponds to the `gl.TRIANGLES` primitive in WebGL. The conversion only
 * rewrites the index, so the geometry is modified in place and returned.
 *
 * @param {BufferGeometry} geometry - The geometry to convert.
 * @param {number} drawMode - The current draw mode.
 * @return {BufferGeometry} The converted geometry using `TrianglesDrawMode`.
 */
function toTrianglesDrawMode( geometry, drawMode ) {

	if ( drawMode === TrianglesDrawMode ) {

		console.warn( 'THREE.BufferGeometryUtils.toTrianglesDrawMode(): Geometry already defined as triangles.' );
		return geometry;

	}

	if ( drawMode === TriangleFanDrawMode || drawMode === TriangleStripDrawMode ) {

		const index = geometry.getIndex();
		let src = null;
		let count;

		if ( index === null ) {

			const position = geometry.getAttribute( 'position' );

			if ( position === undefined ) {

				console.error( 'THREE.BufferGeometryUtils.toTrianglesDrawMode(): Undefined position attribute. Processing not possible.' );
				return geometry;

			}

			count = position.count;

		} else {

			src = _toPlainIndex( index );
			count = index.count;

		}

		const numberOfTriangles = count - 2;

		if ( numberOfTriangles > 0 ) {

			let needsUint32 = false;

			if ( src === null ) {

				needsUint32 = ( count - 1 ) >= 65535;

			} else {

				for ( let i = 0; i < count; i ++ ) {

					if ( src[ i ] >= 65535 ) {

						needsUint32 = true;
						break;

					}

				}

			}

			const newIndices = needsUint32 ? new Uint32Array( numberOfTriangles * 3 ) : new Uint16Array( numberOfTriangles * 3 );

			if ( drawMode === TriangleFanDrawMode ) {

				// gl.TRIANGLE_FAN

				const i0 = src !== null ? src[ 0 ] : 0;

				for ( let i = 1, o = 0; i <= numberOfTriangles; i ++, o += 3 ) {

					newIndices[ o ] = i0;
					newIndices[ o + 1 ] = src !== null ? src[ i ] : i;
					newIndices[ o + 2 ] = src !== null ? src[ i + 1 ] : i + 1;

				}

			} else {

				// gl.TRIANGLE_STRIP

				for ( let i = 0, o = 0; i < numberOfTriangles; i ++, o += 3 ) {

					const a = src !== null ? src[ i ] : i;
					const b = src !== null ? src[ i + 1 ] : i + 1;
					const c = src !== null ? src[ i + 2 ] : i + 2;

					if ( ( i & 1 ) === 0 ) {

						newIndices[ o ] = a;
						newIndices[ o + 1 ] = b;
						newIndices[ o + 2 ] = c;

					} else {

						newIndices[ o ] = c;
						newIndices[ o + 1 ] = b;
						newIndices[ o + 2 ] = a;

					}

				}

			}

			geometry.setIndex(
				needsUint32
					? new Uint32BufferAttribute( newIndices.buffer, 1 )
					: new Uint16BufferAttribute( newIndices.buffer, 1 )
			);

		} else {

			if ( numberOfTriangles !== 0 ) {

				console.error( 'THREE.BufferGeometryUtils.toTrianglesDrawMode(): Unable to generate correct amount of triangles.' );

			}

			geometry.setIndex( new Uint16BufferAttribute( [], 1 ) );

		}

		geometry.clearGroups();

		return geometry;

	} else {

		console.error( 'THREE.BufferGeometryUtils.toTrianglesDrawMode(): Unknown draw mode:', drawMode );
		return geometry;

	}

}

/**
 * Calculates the morphed attributes of a morphed/skinned BufferGeometry.
 *
 * Helpful for Raytracing or Decals (i.e. a `DecalGeometry` applied to a morphed Object with a `BufferGeometry`
 * will use the original `BufferGeometry`, not the morphed/skinned one, generating an incorrect result.
 * Using this function to create a shadow `Object3`D the `DecalGeometry` can be correctly generated).
 * If the geometry has no normal attribute, both returned normal attributes are `undefined`.
 *
 * @param {Mesh|Line|Points} object - The 3D object to compute morph attributes for.
 * @return {Object} An object with original position/normal attributes and morphed ones.
 */
function computeMorphedAttributes( object ) {

	const _vA = new Vector3();
	const _direction = new Vector4();

	const geometry = object.geometry;
	const material = object.material;
	const index = geometry.index;
	const positionAttribute = geometry.attributes.position;
	const morphPosition = geometry.morphAttributes.position;
	const morphTargetsRelative = geometry.morphTargetsRelative;
	const normalAttribute = geometry.attributes.normal;
	const morphNormal = geometry.morphAttributes.normal;
	const morphInfluences = object.morphTargetInfluences;

	const groups = geometry.groups;
	const drawRange = geometry.drawRange;
	const vertexCount = positionAttribute.count;
	const maxVertexCount = normalAttribute !== undefined ? Math.max( vertexCount, normalAttribute.count ) : vertexCount;
	const visited = new Uint8Array( maxVertexCount );

	const idxArr = index !== null ? _toPlainIndex( index ) : null;
	const rangeLimit = index !== null ? index.count : vertexCount;

	function markRange( start, end ) {

		if ( idxArr !== null ) {

			for ( let i = start; i < end; i += 3 ) {

				visited[ idxArr[ i ] ] = 1;
				visited[ idxArr[ i + 1 ] ] = 1;
				visited[ idxArr[ i + 2 ] ] = 1;

			}

		} else {

			for ( let i = start; i < end; i += 3 ) {

				visited[ i ] = 1;
				visited[ i + 1 ] = 1;
				visited[ i + 2 ] = 1;

			}

		}

	}

	if ( Array.isArray( material ) ) {

		for ( let i = 0, il = groups.length; i < il; i ++ ) {

			const group = groups[ i ];
			const start = Math.max( group.start, drawRange.start );
			const end = Math.min( rangeLimit, Math.min( ( group.start + group.count ), ( drawRange.start + drawRange.count ) ) );
			markRange( start, end );

		}

	} else {

		const start = Math.max( 0, drawRange.start );
		const end = Math.min( rangeLimit, ( drawRange.start + drawRange.count ) );
		markRange( start, end );

	}

	function computeAttribute( attribute, morphAttribute, isNormal ) {

		const count = attribute.count;
		const srcArr = _toPlain3( attribute );
		const out = new Float32Array( count * attribute.itemSize );

		const activeMorphs = [];
		const activeInfluences = [];

		if ( morphAttribute && morphInfluences ) {

			for ( let i = 0, il = morphAttribute.length; i < il; i ++ ) {

				const influence = morphInfluences[ i ];
				if ( influence === 0 ) continue;
				activeMorphs.push( _toPlain3( morphAttribute[ i ] ) );
				activeInfluences.push( influence );

			}

		}

		const mCount = activeMorphs.length;
		const isSkinned = object.isSkinnedMesh === true;

		for ( let v = 0; v < count; v ++ ) {

			if ( ! visited[ v ] ) continue;

			const v3 = v * 3;
			let vx = srcArr[ v3 ];
			let vy = srcArr[ v3 + 1 ];
			let vz = srcArr[ v3 + 2 ];

			if ( mCount > 0 ) {

				let mx = 0, my = 0, mz = 0;

				for ( let m = 0; m < mCount; m ++ ) {

					const w = activeInfluences[ m ];
					const ma = activeMorphs[ m ];

					if ( morphTargetsRelative ) {

						mx += ma[ v3 ] * w;
						my += ma[ v3 + 1 ] * w;
						mz += ma[ v3 + 2 ] * w;

					} else {

						mx += ( ma[ v3 ] - vx ) * w;
						my += ( ma[ v3 + 1 ] - vy ) * w;
						mz += ( ma[ v3 + 2 ] - vz ) * w;

					}

				}

				vx += mx;
				vy += my;
				vz += mz;

			}

			if ( isSkinned ) {

				if ( isNormal ) {

					_vA.copy( object.applyBoneTransform( v, _direction.set( vx, vy, vz, 0 ) ) );

				} else {

					_vA.set( vx, vy, vz );
					object.applyBoneTransform( v, _vA );

				}

				vx = _vA.x;
				vy = _vA.y;
				vz = _vA.z;

			}

			out[ v3 ] = vx;
			out[ v3 + 1 ] = vy;
			out[ v3 + 2 ] = vz;

		}

		return new Float32BufferAttribute( out.buffer, 3 );

	}

	const morphedPositionAttribute = computeAttribute( positionAttribute, morphPosition, false );
	const morphedNormalAttribute = ( normalAttribute !== undefined ) ? computeAttribute( normalAttribute, morphNormal, true ) : undefined;

	return {

		positionAttribute: positionAttribute,
		normalAttribute: normalAttribute,
		morphedPositionAttribute: morphedPositionAttribute,
		morphedNormalAttribute: morphedNormalAttribute

	};

}

/**
 * Merges the {@link BufferGeometry#groups} for the given geometry.
 *
 * @param {BufferGeometry} geometry - The geometry to modify.
 * @return {BufferGeometry} - The updated geometry
 */
function mergeGroups( geometry ) {

	if ( geometry.groups.length === 0 ) {

		console.warn( 'THREE.BufferGeometryUtils.mergeGroups(): No groups are defined. Nothing to merge.' );
		return geometry;

	}

	let groups = geometry.groups;

	// sort groups by material index

	groups = groups.sort( ( a, b ) => {

		if ( a.materialIndex !== b.materialIndex ) return a.materialIndex - b.materialIndex;

		return a.start - b.start;

	} );

	// create index for non-indexed geometries

	if ( geometry.getIndex() === null ) {

		const positionAttribute = geometry.getAttribute( 'position' );
		const indices = [];

		for ( let i = 0; i < positionAttribute.count; i += 3 ) {

			indices.push( i, i + 1, i + 2 );

		}

		geometry.setIndex( indices );

	}

	// sort index

	const index = geometry.getIndex();

	const newIndices = [];

	for ( let i = 0; i < groups.length; i ++ ) {

		const group = groups[ i ];

		if ( group.count === Infinity ) group.count = index.count - group.start;

		const groupStart = group.start;
		const groupLength = groupStart + group.count;

		for ( let j = groupStart; j < groupLength; j ++ ) {

			newIndices.push( index.getX( j ) );

		}

	}

	geometry.dispose(); // Required to force buffer recreation
	geometry.setIndex( newIndices );

	// update groups indices

	let start = 0;

	for ( let i = 0; i < groups.length; i ++ ) {

		const group = groups[ i ];

		group.start = start;
		start += group.count;

	}

	// merge groups

	let currentGroup = groups[ 0 ];

	geometry.groups = [ currentGroup ];

	for ( let i = 1; i < groups.length; i ++ ) {

		const group = groups[ i ];

		if ( currentGroup.materialIndex === group.materialIndex ) {

			currentGroup.count += group.count;

		} else {

			currentGroup = group;
			geometry.groups.push( currentGroup );

		}

	}

	return geometry;

}

/**
 * Modifies the supplied geometry if it is non-indexed, otherwise creates a new,
 * non-indexed geometry. Returns the geometry with smooth normals everywhere except
 * faces that meet at an angle greater than the crease angle.
 *
 * @param {BufferGeometry} geometry - The geometry to modify.
 * @param {number} [creaseAngle=Math.PI/3] - The crease angle in radians.
 * @param {number} [tolerance=1e-4] - The tolerance value.
 * @return {BufferGeometry} - The updated geometry
 */
function toCreasedNormals( geometry, creaseAngle = Math.PI / 3 /* 60 degrees */, tolerance = 1e-4 ) {

	tolerance = Math.max( tolerance, Number.EPSILON );

	// BufferGeometry.toNonIndexed() warns if the geometry is non-indexed
	// and returns the original geometry
	const resultGeometry = geometry.index ? geometry.toNonIndexed() : geometry;
	const posAttr = resultGeometry.attributes.position;
	const vertexCount = posAttr.count;

	let positions;

	if ( posAttr.isBufferAttribute === true && posAttr.itemSize === 3 && posAttr.normalized === false ) {

		positions = posAttr.array;

	} else {

		// flatten the position buffer so the math below operates on plain numbers
		positions = new Float64Array( vertexCount * 3 );

		for ( let i = 0; i < vertexCount; i ++ ) {

			positions[ 3 * i + 0 ] = posAttr.getX( i );
			positions[ 3 * i + 1 ] = posAttr.getY( i );
			positions[ 3 * i + 2 ] = posAttr.getZ( i );

		}

	}

	const creaseDot = Math.cos( creaseAngle );
	const hashMultiplier = ( 1 + 1e-10 ) / tolerance;
	const faceCount = vertexCount / 3;

	const creasedNormals = wasmCreasedNormals( positions, creaseDot, hashMultiplier );
	if ( creasedNormals !== null ) {

		resultGeometry.setAttribute( 'normal', new BufferAttribute( creasedNormals, 3, false ) );
		return resultGeometry;

	}

	// compute the normal of each face
	const faceNormals = new Float64Array( faceCount * 3 );
	for ( let f = 0; f < faceCount; f ++ ) {

		const f9 = 9 * f;
		const ax = positions[ f9 + 0 ], ay = positions[ f9 + 1 ], az = positions[ f9 + 2 ];
		const bx = positions[ f9 + 3 ], by = positions[ f9 + 4 ], bz = positions[ f9 + 5 ];
		const cx = positions[ f9 + 6 ], cy = positions[ f9 + 7 ], cz = positions[ f9 + 8 ];

		const v1x = cx - bx, v1y = cy - by, v1z = cz - bz;
		const v2x = ax - bx, v2y = ay - by, v2z = az - bz;

		const nx = v1y * v2z - v1z * v2y;
		const ny = v1z * v2x - v1x * v2z;
		const nz = v1x * v2y - v1y * v2x;

		const invLength = 1 / ( Math.sqrt( nx * nx + ny * ny + nz * nz ) || 1 );
		faceNormals[ 3 * f + 0 ] = nx * invLength;
		faceNormals[ 3 * f + 1 ] = ny * invLength;
		faceNormals[ 3 * f + 2 ] = nz * invLength;

	}

	// assign an id to each vertex, sharing the id between vertices with the same
	// quantized position via an open-addressed hash table (slots hold id + 1, 0 means empty)
	const vertexIds = new Int32Array( vertexCount );
	const quantized = new Float64Array( vertexCount * 3 );

	let tableSize = 1;
	while ( tableSize < vertexCount * 2 ) tableSize <<= 1;
	const tableMask = tableSize - 1;
	const table = new Int32Array( tableSize );

	let uniqueCount = 0;
	for ( let i = 0; i < vertexCount; i ++ ) {

		const i3 = 3 * i;
		const qx = Math.trunc( positions[ i3 + 0 ] * hashMultiplier );
		const qy = Math.trunc( positions[ i3 + 1 ] * hashMultiplier );
		const qz = Math.trunc( positions[ i3 + 2 ] * hashMultiplier );

		let slot = ( Math.imul( qx, 73856093 ) ^ Math.imul( qy, 19349663 ) ^ Math.imul( qz, 83492791 ) ) & tableMask;

		while ( true ) {

			const id = table[ slot ];

			if ( id === 0 ) {

				const q3 = 3 * uniqueCount;
				quantized[ q3 + 0 ] = qx;
				quantized[ q3 + 1 ] = qy;
				quantized[ q3 + 2 ] = qz;

				table[ slot ] = uniqueCount + 1;
				vertexIds[ i ] = uniqueCount ++;
				break;

			}

			const q3 = 3 * ( id - 1 );

			if ( quantized[ q3 + 0 ] === qx && quantized[ q3 + 1 ] === qy && quantized[ q3 + 2 ] === qz ) {

				vertexIds[ i ] = id - 1;
				break;

			}

			slot = ( slot + 1 ) & tableMask;

		}

	}

	// bucket the faces surrounding each unique vertex position
	const bucketOffsets = new Int32Array( uniqueCount + 1 );
	for ( let i = 0; i < vertexCount; i ++ ) bucketOffsets[ vertexIds[ i ] + 1 ] ++;
	for ( let i = 0; i < uniqueCount; i ++ ) bucketOffsets[ i + 1 ] += bucketOffsets[ i ];

	const bucketFaces = new Int32Array( vertexCount );
	const bucketCursors = bucketOffsets.slice( 0, uniqueCount );
	for ( let f = 0; f < faceCount; f ++ ) {

		const f3 = 3 * f;
		bucketFaces[ bucketCursors[ vertexIds[ f3 + 0 ] ] ++ ] = f;
		bucketFaces[ bucketCursors[ vertexIds[ f3 + 1 ] ] ++ ] = f;
		bucketFaces[ bucketCursors[ vertexIds[ f3 + 2 ] ] ++ ] = f;

	}

	// average the normals of the faces surrounding each vertex if they are within the
	// provided crease threshold
	const normalArray = new Float32Array( vertexCount * 3 );
	for ( let f = 0; f < faceCount; f ++ ) {

		const f3 = 3 * f;
		const nx = faceNormals[ f3 + 0 ];
		const ny = faceNormals[ f3 + 1 ];
		const nz = faceNormals[ f3 + 2 ];

		for ( let n = 0; n < 3; n ++ ) {

			const i = f3 + n;
			const id = vertexIds[ i ];

			let sumX = 0, sumY = 0, sumZ = 0;

			for ( let k = bucketOffsets[ id ], end = bucketOffsets[ id + 1 ]; k < end; k ++ ) {

				const o3 = 3 * bucketFaces[ k ];
				const ox = faceNormals[ o3 + 0 ];
				const oy = faceNormals[ o3 + 1 ];
				const oz = faceNormals[ o3 + 2 ];

				if ( nx * ox + ny * oy + nz * oz > creaseDot ) {

					sumX += ox;
					sumY += oy;
					sumZ += oz;

				}

			}

			const invLength = 1 / ( Math.sqrt( sumX * sumX + sumY * sumY + sumZ * sumZ ) || 1 );
			normalArray[ 3 * i + 0 ] = sumX * invLength;
			normalArray[ 3 * i + 1 ] = sumY * invLength;
			normalArray[ 3 * i + 2 ] = sumZ * invLength;

		}

	}

	resultGeometry.setAttribute( 'normal', new BufferAttribute( normalArray, 3, false ) );
	return resultGeometry;

}

/**
 * Copies attribute entries in the order specified by the source vertex indices.
 * Preserves raw values, attribute type and metadata. Reuse the same buffer map
 * across calls to preserve shared interleaved buffers for the same mapping.
 *
 * @param {BufferAttribute|InterleavedBufferAttribute} attribute - The source attribute.
 * @param {Array<number>|TypedArray} sourceIndices - The source index for each output vertex.
 * @param {Map<InterleavedBuffer, InterleavedBuffer>} [buffers] - Shared interleaved buffer copies.
 * @return {BufferAttribute|InterleavedBufferAttribute} The remapped attribute.
 */
function remapAttribute( attribute, sourceIndices, buffers = new Map() ) {

	const interleaved = attribute.isInterleavedBufferAttribute;
	const source = interleaved ? attribute.data : attribute;
	const stride = interleaved ? source.stride : attribute.itemSize;
	let data = interleaved ? buffers.get( source ) : undefined;

	if ( data === undefined ) {

		const array = new source.array.constructor( sourceIndices.length * stride );
		for ( let i = 0; i < sourceIndices.length; i ++ ) {

			for ( let j = 0; j < stride; j ++ ) array[ i * stride + j ] = source.array[ sourceIndices[ i ] * stride + j ];

		}

		data = interleaved
			? new source.constructor( array, stride, source.meshPerAttribute )
			: new attribute.constructor( array, attribute.itemSize, attribute.normalized, attribute.meshPerAttribute );
		data.setUsage( source.usage );
		if ( interleaved ) buffers.set( source, data );

	}

	const result = interleaved ? new attribute.constructor( data, attribute.itemSize, attribute.offset, attribute.normalized ) : data;
	result.name = attribute.name;
	if ( ! interleaved ) result.gpuType = attribute.gpuType;
	return result;

}

export {
	computeMikkTSpaceTangents,
	mergeGeometries,
	mergeAttributes,
	deepCloneAttribute,
	deinterleaveAttribute,
	deinterleaveGeometry,
	interleaveAttributes,
	estimateBytesUsed,
	mergeVertices,
	remapAttribute,
	toTrianglesDrawMode,
	computeMorphedAttributes,
	mergeGroups,
	toCreasedNormals
};
