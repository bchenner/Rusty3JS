/**
 * 3D Gaussian Splatting (3DGS) Cloud Loader, Procedural Diorama & Back-to-Front Sorter for Rusty3JS v0.8.0.
 *
 * Brings real 3D Gaussian Splatting scenes cleanly into both WebGL and WebGPU renderers using
 * standard Three.js `InstancedMesh` camera-facing oriented Gaussian billboards:
 * - **Antimatter15 `.splat` binary parser (`parseSplatBuffer`):** 32-byte little-endian format.
 * - **INRIA 3DGS `.ply` parser (`parseGaussianPly`):** Supports both `ascii` and `binary_little_endian`
 *   headers with SH-DC to RGB conversion, sigmoid opacity, exponential scale, and unit quaternion normalization.
 * - **Procedural 3DGS Dioramas (`createProceduralSplatScene`):** Zero-download artistic splat scenes
 *   (`NEON_GARDEN`, `CRYSTAL_CAVERN`, `GOLDEN_ARCH`) for instant testing and showcases.
 * - **O(N) Depth Sorter (`sortSplatsByDepth`):** Dispatches to Rust/WASM (`RustyWasm.wasmSortSplatsByDepth`)
 *   when available, with an exact O(N) 16-bit 2-pass Radix Sort pure-JS fallback.
 * - **Zero-Allocation Renderer (`GaussianSplatCloud`):** Projects each 3D rotated Gaussian ellipsoid
 *   onto the camera plane via analytical 2x2 covariance eigendecomposition with zero per-frame allocations.
 *
 * @module GaussianSplatCloud
 */

import {
	AdditiveBlending,
	Box3,
	Color,
	DataTexture,
	DoubleSide,
	Group,
	InstancedMesh,
	LinearFilter,
	Matrix4,
	MeshBasicMaterial,
	NormalBlending,
	PlaneGeometry,
	RGBAFormat,
	UnsignedByteType,
	Vector3
} from 'three';

import * as RustyWasm from '../wasm/RustyWasmCore.js';

const SH_C0 = 0.28209479177387814;

// Module-scoped scratch math objects for zero per-frame allocations
const _invCloudMatrix = new Matrix4();
const _camWorldPos = new Vector3();
const _camLocalPos = new Vector3();
const _camWorldFwd = new Vector3();
const _camWorldRight = new Vector3();
const _camWorldUp = new Vector3();
const _camLocalFwd = new Vector3();
const _camLocalRight = new Vector3();
const _camLocalUp = new Vector3();
const _scratchColor = new Color();
const _scratchMin = new Vector3();
const _scratchMax = new Vector3();

let _splatSortBridgeOverride = undefined;

/**
 * Sets or clears a custom Rust/WASM bridge for back-to-front splat depth sorting (`null` forces pure JS).
 *
 * @param {?Function} fn - Bridge `( positions, count, camX, camY, camZ, fwdX, fwdY, fwdZ ) => Uint32Array|null`, or `null`.
 */
export function setSplatSortWasmBridge( fn ) {

	_splatSortBridgeOverride = typeof fn === 'function' ? fn : null;

}

/**
 * Returns the active splat-sorting WASM bridge function, or `null` when using pure JS fallback.
 *
 * @return {?Function} Active WASM bridge function or `null`.
 */
export function getSplatSortWasmBridge() {

	if ( _splatSortBridgeOverride !== undefined ) return _splatSortBridgeOverride;
	return typeof RustyWasm.wasmSortSplatsByDepth === 'function' ? RustyWasm.wasmSortSplatsByDepth : null;

}

/**
 * Clamps a numeric value to `[ lo, hi ]`.
 *
 * @private
 * @param {number} v - Value.
 * @param {number} lo - Minimum.
 * @param {number} hi - Maximum.
 * @return {number} Clamped number.
 */
function _clamp( v, lo, hi ) {

	return v < lo ? lo : ( v > hi ? hi : v );

}

/**
 * Deterministic Mulberry32 PRNG factory.
 *
 * @private
 * @param {number} seed - Initial integer seed.
 * @return {Function} Uniform `[ 0, 1 )` generator.
 */
function _mulberry32( seed ) {

	let a = seed >>> 0;
	return function () {

		a = ( a + 0x6D2B79F5 ) >>> 0;
		let t = Math.imul( a ^ ( a >>> 15 ), 1 | a );
		t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t;
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296.0;

	};

}

/**
 * Extracts raw bytes and `DataView` bounds from an `ArrayBuffer` or `ArrayBufferView`.
 *
 * @private
 * @param {(ArrayBuffer|ArrayBufferView)} input - Binary buffer.
 * @return {{ buffer: ArrayBuffer, byteOffset: number, byteLength: number }} Normalized slice.
 */
function _toBufferSlice( input ) {

	if ( input instanceof ArrayBuffer ) {

		return { buffer: input, byteOffset: 0, byteLength: input.byteLength };

	}

	if ( ArrayBuffer.isView( input ) ) {

		return { buffer: input.buffer, byteOffset: input.byteOffset, byteLength: input.byteLength };

	}

	throw new Error( 'GaussianSplatCloud: Expected an ArrayBuffer or TypedArray.' );

}

/**
 * Parses the standard Antimatter15 32-byte binary `.splat` format:
 * - Bytes `0..11`: `3x float32` position `( x, y, z )`
 * - Bytes `12..23`: `3x float32` scale `( sx, sy, sz )`
 * - Bytes `24..27`: `4x uint8` color + alpha `( r, g, b, a )`
 * - Bytes `28..31`: `4x uint8` quantized quaternion `( w, x, y, z )` mapped via `( b - 128 ) / 128`
 *
 * @param {(ArrayBuffer|ArrayBufferView)} arrayBuffer - Binary `.splat` data.
 * @return {{ count: number, positions: Float32Array, scales: Float32Array, colors: Float32Array, opacities: Float32Array, rotations: Float32Array }} Parsed Gaussian splat buffers.
 */
export function parseSplatBuffer( arrayBuffer ) {

	const { buffer, byteOffset, byteLength } = _toBufferSlice( arrayBuffer );
	const stride = 32;
	const count = Math.floor( byteLength / stride );

	const positions = new Float32Array( count * 3 );
	const scales = new Float32Array( count * 3 );
	const colors = new Float32Array( count * 3 );
	const opacities = new Float32Array( count );
	const rotations = new Float32Array( count * 4 );

	const view = new DataView( buffer, byteOffset, byteLength );
	const bytes = new Uint8Array( buffer, byteOffset, byteLength );
	const inv255 = 1.0 / 255.0;

	for ( let i = 0; i < count; i ++ ) {

		const o = i * stride;
		const i3 = i * 3;
		const i4 = i * 4;

		positions[ i3 ] = view.getFloat32( o, true );
		positions[ i3 + 1 ] = view.getFloat32( o + 4, true );
		positions[ i3 + 2 ] = view.getFloat32( o + 8, true );

		scales[ i3 ] = Math.abs( view.getFloat32( o + 12, true ) );
		scales[ i3 + 1 ] = Math.abs( view.getFloat32( o + 16, true ) );
		scales[ i3 + 2 ] = Math.abs( view.getFloat32( o + 20, true ) );

		colors[ i3 ] = bytes[ o + 24 ] * inv255;
		colors[ i3 + 1 ] = bytes[ o + 25 ] * inv255;
		colors[ i3 + 2 ] = bytes[ o + 26 ] * inv255;
		opacities[ i ] = bytes[ o + 27 ] * inv255;

		// Antimatter15 stores [ rot_w, rot_x, rot_y, rot_z ] as ( u8 - 128 ) / 128 -> Three.js [ x, y, z, w ]
		const rw = ( bytes[ o + 28 ] - 128 ) / 128.0;
		const rx = ( bytes[ o + 29 ] - 128 ) / 128.0;
		const ry = ( bytes[ o + 30 ] - 128 ) / 128.0;
		const rz = ( bytes[ o + 31 ] - 128 ) / 128.0;
		const qLen = Math.hypot( rx, ry, rz, rw );

		if ( qLen > 1e-6 ) {

			const invQ = 1.0 / qLen;
			rotations[ i4 ] = rx * invQ;
			rotations[ i4 + 1 ] = ry * invQ;
			rotations[ i4 + 2 ] = rz * invQ;
			rotations[ i4 + 3 ] = rw * invQ;

		} else {

			rotations[ i4 ] = 0;
			rotations[ i4 + 1 ] = 0;
			rotations[ i4 + 2 ] = 0;
			rotations[ i4 + 3 ] = 1;

		}

	}

	return { count, positions, scales, colors, opacities, rotations };

}

/**
 * Returns byte size for a standard PLY scalar property type.
 *
 * @private
 * @param {string} type - PLY type token.
 * @return {number} Byte width.
 */
function _plyTypeSize( type ) {

	switch ( type ) {

		case 'char':
		case 'int8':
		case 'uchar':
		case 'uint8':
			return 1;
		case 'short':
		case 'int16':
		case 'ushort':
		case 'uint16':
			return 2;
		case 'int':
		case 'int32':
		case 'uint':
		case 'uint32':
		case 'float':
		case 'float32':
			return 4;
		case 'double':
		case 'float64':
			return 8;
		default:
			return 4;

	}

}

/**
 * Reads a scalar value of the specified PLY type from a little-endian `DataView`.
 *
 * @private
 * @param {DataView} view - Binary data view.
 * @param {number} offset - Byte offset.
 * @param {string} type - PLY scalar type.
 * @return {number} Decoded numeric value.
 */
function _readPlyScalarLE( view, offset, type ) {

	switch ( type ) {

		case 'char':
		case 'int8':
			return view.getInt8( offset );
		case 'uchar':
		case 'uint8':
			return view.getUint8( offset );
		case 'short':
		case 'int16':
			return view.getInt16( offset, true );
		case 'ushort':
		case 'uint16':
			return view.getUint16( offset, true );
		case 'int':
		case 'int32':
			return view.getInt32( offset, true );
		case 'uint':
		case 'uint32':
			return view.getUint32( offset, true );
		case 'double':
		case 'float64':
			return view.getFloat64( offset, true );
		case 'float':
		case 'float32':
		default:
			return view.getFloat32( offset, true );

	}

}

/**
 * Decodes ASCII header lines from a byte array without requiring `TextDecoder` on older runtimes.
 *
 * @private
 * @param {Uint8Array} bytes - Source byte array.
 * @param {number} maxLen - Maximum bytes to inspect.
 * @return {string} ASCII header string.
 */
function _bytesToAscii( bytes, maxLen ) {

	const len = Math.min( bytes.length, maxLen );
	let out = '';

	for ( let i = 0; i < len; i ++ ) {

		out += String.fromCharCode( bytes[ i ] );

	}

	return out;

}

/**
 * Parses standard INRIA 3D Gaussian Splatting `.ply` files (supporting both `ascii` and
 * `binary_little_endian` formats):
 * - Positions: `x, y, z`
 * - SH-DC color: `f_dc_0..2` converted via `0.5 + 0.28209479 * f_dc` (with `red, green, blue` fallback)
 * - Opacity: `opacity` via sigmoid `1 / ( 1 + exp( -o ) )`
 * - Scale: `scale_0..2` via `exp( s )`
 * - Rotation: `rot_0..3` normalized to unit quaternion `[ x, y, z, w ]`
 *
 * @param {(ArrayBuffer|ArrayBufferView|string)} arrayBufferOrText - Raw `.ply` buffer or ASCII text.
 * @return {{ count: number, positions: Float32Array, scales: Float32Array, colors: Float32Array, opacities: Float32Array, rotations: Float32Array }} Parsed Gaussian splat buffers.
 */
export function parseGaussianPly( arrayBufferOrText ) {

	let isString = false;
	let fullText = '';
	let bytes = null;
	let headerText = '';
	let bodyByteOffset = 0;

	if ( typeof arrayBufferOrText === 'string' ) {

		isString = true;
		fullText = arrayBufferOrText;
		const endMarkerIdx = fullText.indexOf( 'end_header' );

		if ( endMarkerIdx === - 1 ) {

			throw new Error( 'parseGaussianPly: Missing "end_header" in PLY text.' );

		}

		let nlIdx = fullText.indexOf( '\n', endMarkerIdx );
		if ( nlIdx === - 1 ) nlIdx = fullText.length - 1;
		headerText = fullText.slice( 0, nlIdx + 1 );
		bodyByteOffset = nlIdx + 1;

	} else {

		const slice = _toBufferSlice( arrayBufferOrText );
		bytes = new Uint8Array( slice.buffer, slice.byteOffset, slice.byteLength );
		const probeLen = Math.min( bytes.length, 65536 );
		const probeText = _bytesToAscii( bytes, probeLen );
		const endMarkerIdx = probeText.indexOf( 'end_header' );

		if ( endMarkerIdx === - 1 ) {

			throw new Error( 'parseGaussianPly: Missing "end_header" in PLY binary header.' );

		}

		let nlIdx = probeText.indexOf( '\n', endMarkerIdx );
		if ( nlIdx === - 1 ) nlIdx = probeText.length - 1;
		headerText = probeText.slice( 0, nlIdx + 1 );
		bodyByteOffset = nlIdx + 1;

	}

	const headerLines = headerText.split( /\r?\n/ );
	let format = 'ascii';
	let vertexCount = 0;
	let inVertexElement = false;
	const props = [];
	let byteCursor = 0;

	for ( let i = 0; i < headerLines.length; i ++ ) {

		const line = headerLines[ i ].trim();
		if ( line.length === 0 || line.startsWith( 'comment' ) ) continue;

		const tokens = line.split( /\s+/ );

		if ( tokens[ 0 ] === 'format' ) {

			format = tokens[ 1 ] || 'ascii';

		} else if ( tokens[ 0 ] === 'element' ) {

			if ( tokens[ 1 ] === 'vertex' ) {

				vertexCount = Math.max( 0, parseInt( tokens[ 2 ], 10 ) || 0 );
				inVertexElement = true;

			} else {

				inVertexElement = false;

			}

		} else if ( tokens[ 0 ] === 'property' && inVertexElement && tokens[ 1 ] !== 'list' ) {

			const type = tokens[ 1 ];
			const name = tokens[ 2 ];
			const size = _plyTypeSize( type );
			props.push( { name, type, index: props.length, offset: byteCursor, size } );
			byteCursor += size;

		}

	}

	const propMap = new Map();

	for ( let i = 0; i < props.length; i ++ ) {

		propMap.set( props[ i ].name, props[ i ] );

	}

	const pX = propMap.get( 'x' );
	const pY = propMap.get( 'y' );
	const pZ = propMap.get( 'z' );
	const pFdc0 = propMap.get( 'f_dc_0' );
	const pFdc1 = propMap.get( 'f_dc_1' );
	const pFdc2 = propMap.get( 'f_dc_2' );
	const pRed = propMap.get( 'red' );
	const pGreen = propMap.get( 'green' );
	const pBlue = propMap.get( 'blue' );
	const pOpacity = propMap.get( 'opacity' );
	const pScale0 = propMap.get( 'scale_0' );
	const pScale1 = propMap.get( 'scale_1' );
	const pScale2 = propMap.get( 'scale_2' );
	const pRot0 = propMap.get( 'rot_0' );
	const pRot1 = propMap.get( 'rot_1' );
	const pRot2 = propMap.get( 'rot_2' );
	const pRot3 = propMap.get( 'rot_3' );

	const positions = new Float32Array( vertexCount * 3 );
	const scales = new Float32Array( vertexCount * 3 );
	const colors = new Float32Array( vertexCount * 3 );
	const opacities = new Float32Array( vertexCount );
	const rotations = new Float32Array( vertexCount * 4 );

	const isBinaryLE = format === 'binary_little_endian';

	if ( isBinaryLE && bytes !== null ) {

		const view = new DataView( bytes.buffer, bytes.byteOffset + bodyByteOffset, bytes.byteLength - bodyByteOffset );
		const rowStride = byteCursor;
		const availableCount = rowStride > 0 ? Math.min( vertexCount, Math.floor( view.byteLength / rowStride ) ) : 0;

		for ( let i = 0; i < availableCount; i ++ ) {

			const rowOff = i * rowStride;
			const i3 = i * 3;
			const i4 = i * 4;

			positions[ i3 ] = pX ? _readPlyScalarLE( view, rowOff + pX.offset, pX.type ) : 0;
			positions[ i3 + 1 ] = pY ? _readPlyScalarLE( view, rowOff + pY.offset, pY.type ) : 0;
			positions[ i3 + 2 ] = pZ ? _readPlyScalarLE( view, rowOff + pZ.offset, pZ.type ) : 0;

			if ( pFdc0 && pFdc1 && pFdc2 ) {

				colors[ i3 ] = _clamp( 0.5 + SH_C0 * _readPlyScalarLE( view, rowOff + pFdc0.offset, pFdc0.type ), 0.0, 1.0 );
				colors[ i3 + 1 ] = _clamp( 0.5 + SH_C0 * _readPlyScalarLE( view, rowOff + pFdc1.offset, pFdc1.type ), 0.0, 1.0 );
				colors[ i3 + 2 ] = _clamp( 0.5 + SH_C0 * _readPlyScalarLE( view, rowOff + pFdc2.offset, pFdc2.type ), 0.0, 1.0 );

			} else if ( pRed && pGreen && pBlue ) {

				const rRaw = _readPlyScalarLE( view, rowOff + pRed.offset, pRed.type );
				const gRaw = _readPlyScalarLE( view, rowOff + pGreen.offset, pGreen.type );
				const bRaw = _readPlyScalarLE( view, rowOff + pBlue.offset, pBlue.type );
				const div = ( pRed.type === 'uchar' || pRed.type === 'uint8' ) ? ( 1.0 / 255.0 ) : 1.0;
				colors[ i3 ] = _clamp( rRaw * div, 0.0, 1.0 );
				colors[ i3 + 1 ] = _clamp( gRaw * div, 0.0, 1.0 );
				colors[ i3 + 2 ] = _clamp( bRaw * div, 0.0, 1.0 );

			} else {

				colors[ i3 ] = 0.85;
				colors[ i3 + 1 ] = 0.85;
				colors[ i3 + 2 ] = 0.85;

			}

			if ( pOpacity ) {

				const rawOp = _readPlyScalarLE( view, rowOff + pOpacity.offset, pOpacity.type );
				opacities[ i ] = 1.0 / ( 1.0 + Math.exp( - _clamp( rawOp, - 30.0, 30.0 ) ) );

			} else {

				opacities[ i ] = 1.0;

			}

			scales[ i3 ] = pScale0 ? Math.exp( _clamp( _readPlyScalarLE( view, rowOff + pScale0.offset, pScale0.type ), - 12.0, 6.0 ) ) : 0.05;
			scales[ i3 + 1 ] = pScale1 ? Math.exp( _clamp( _readPlyScalarLE( view, rowOff + pScale1.offset, pScale1.type ), - 12.0, 6.0 ) ) : 0.05;
			scales[ i3 + 2 ] = pScale2 ? Math.exp( _clamp( _readPlyScalarLE( view, rowOff + pScale2.offset, pScale2.type ), - 12.0, 6.0 ) ) : 0.05;

			if ( pRot0 && pRot1 && pRot2 && pRot3 ) {

				const rw = _readPlyScalarLE( view, rowOff + pRot0.offset, pRot0.type );
				const rx = _readPlyScalarLE( view, rowOff + pRot1.offset, pRot1.type );
				const ry = _readPlyScalarLE( view, rowOff + pRot2.offset, pRot2.type );
				const rz = _readPlyScalarLE( view, rowOff + pRot3.offset, pRot3.type );
				const qLen = Math.hypot( rx, ry, rz, rw );

				if ( qLen > 1e-6 ) {

					const invQ = 1.0 / qLen;
					rotations[ i4 ] = rx * invQ;
					rotations[ i4 + 1 ] = ry * invQ;
					rotations[ i4 + 2 ] = rz * invQ;
					rotations[ i4 + 3 ] = rw * invQ;

				} else {

					rotations[ i4 + 3 ] = 1.0;

				}

			} else {

				rotations[ i4 + 3 ] = 1.0;

			}

		}

		return { count: availableCount, positions, scales, colors, opacities, rotations };

	}

	// ASCII PLY body
	const bodyText = isString
		? fullText.slice( bodyByteOffset )
		: _bytesToAscii( bytes.subarray( bodyByteOffset ), bytes.length - bodyByteOffset );
	const bodyLines = bodyText.split( /\r?\n/ );
	let parsed = 0;

	for ( let lineIdx = 0; lineIdx < bodyLines.length && parsed < vertexCount; lineIdx ++ ) {

		const trimmed = bodyLines[ lineIdx ].trim();
		if ( trimmed.length === 0 ) continue;

		const vals = trimmed.split( /\s+/ );
		const i = parsed;
		const i3 = i * 3;
		const i4 = i * 4;

		positions[ i3 ] = pX ? ( parseFloat( vals[ pX.index ] ) || 0 ) : 0;
		positions[ i3 + 1 ] = pY ? ( parseFloat( vals[ pY.index ] ) || 0 ) : 0;
		positions[ i3 + 2 ] = pZ ? ( parseFloat( vals[ pZ.index ] ) || 0 ) : 0;

		if ( pFdc0 && pFdc1 && pFdc2 ) {

			colors[ i3 ] = _clamp( 0.5 + SH_C0 * ( parseFloat( vals[ pFdc0.index ] ) || 0 ), 0.0, 1.0 );
			colors[ i3 + 1 ] = _clamp( 0.5 + SH_C0 * ( parseFloat( vals[ pFdc1.index ] ) || 0 ), 0.0, 1.0 );
			colors[ i3 + 2 ] = _clamp( 0.5 + SH_C0 * ( parseFloat( vals[ pFdc2.index ] ) || 0 ), 0.0, 1.0 );

		} else if ( pRed && pGreen && pBlue ) {

			const rRaw = parseFloat( vals[ pRed.index ] ) || 0;
			const gRaw = parseFloat( vals[ pGreen.index ] ) || 0;
			const bRaw = parseFloat( vals[ pBlue.index ] ) || 0;
			const div = ( pRed.type === 'uchar' || pRed.type === 'uint8' || rRaw > 1.0 || gRaw > 1.0 || bRaw > 1.0 ) ? ( 1.0 / 255.0 ) : 1.0;
			colors[ i3 ] = _clamp( rRaw * div, 0.0, 1.0 );
			colors[ i3 + 1 ] = _clamp( gRaw * div, 0.0, 1.0 );
			colors[ i3 + 2 ] = _clamp( bRaw * div, 0.0, 1.0 );

		} else {

			colors[ i3 ] = 0.85;
			colors[ i3 + 1 ] = 0.85;
			colors[ i3 + 2 ] = 0.85;

		}

		if ( pOpacity ) {

			const rawOp = parseFloat( vals[ pOpacity.index ] ) || 0;
			opacities[ i ] = 1.0 / ( 1.0 + Math.exp( - _clamp( rawOp, - 30.0, 30.0 ) ) );

		} else {

			opacities[ i ] = 1.0;

		}

		scales[ i3 ] = pScale0 ? Math.exp( _clamp( parseFloat( vals[ pScale0.index ] ) || - 3.0, - 12.0, 6.0 ) ) : 0.05;
		scales[ i3 + 1 ] = pScale1 ? Math.exp( _clamp( parseFloat( vals[ pScale1.index ] ) || - 3.0, - 12.0, 6.0 ) ) : 0.05;
		scales[ i3 + 2 ] = pScale2 ? Math.exp( _clamp( parseFloat( vals[ pScale2.index ] ) || - 3.0, - 12.0, 6.0 ) ) : 0.05;

		if ( pRot0 && pRot1 && pRot2 && pRot3 ) {

			const rw = parseFloat( vals[ pRot0.index ] ) || 0;
			const rx = parseFloat( vals[ pRot1.index ] ) || 0;
			const ry = parseFloat( vals[ pRot2.index ] ) || 0;
			const rz = parseFloat( vals[ pRot3.index ] ) || 0;
			const qLen = Math.hypot( rx, ry, rz, rw );

			if ( qLen > 1e-6 ) {

				const invQ = 1.0 / qLen;
				rotations[ i4 ] = rx * invQ;
				rotations[ i4 + 1 ] = ry * invQ;
				rotations[ i4 + 2 ] = rz * invQ;
				rotations[ i4 + 3 ] = rw * invQ;

			} else {

				rotations[ i4 + 3 ] = 1.0;

			}

		} else {

			rotations[ i4 + 3 ] = 1.0;

		}

		parsed ++;

	}

	return { count: parsed, positions, scales, colors, opacities, rotations };

}

/**
 * Writes a normalized quaternion aligned from axis-angle `( ax, ay, az, angle )` into `rotations`.
 *
 * @private
 * @param {Float32Array} rotations - Target quaternion array.
 * @param {number} index - Splat index.
 * @param {number} ax - Axis X.
 * @param {number} ay - Axis Y.
 * @param {number} az - Axis Z.
 * @param {number} angle - Angle in radians.
 */
function _writeQuatAxisAngle( rotations, index, ax, ay, az, angle ) {

	const len = Math.hypot( ax, ay, az ) || 1.0;
	const half = angle * 0.5;
	const s = Math.sin( half ) / len;
	const i4 = index * 4;
	rotations[ i4 ] = ax * s;
	rotations[ i4 + 1 ] = ay * s;
	rotations[ i4 + 2 ] = az * s;
	rotations[ i4 + 3 ] = Math.cos( half );

}

/**
 * Generates a rich, deterministic procedural 3D Gaussian splat diorama so users and showcases
 * can render luminous 3DGS clouds with zero external asset downloads.
 *
 * Supported presets:
 * - `'NEON_GARDEN'` (default): Bioluminescent cyber-sakura tree, glowing lantern orbs, mist pond, and floating petals.
 * - `'CRYSTAL_CAVERN'`: Towering amethyst & aqua crystal spires rising around a luminous geode basin.
 * - `'GOLDEN_ARCH'`: Sunlit monumental golden arch over a warm marble promenade with cypress silhouettes.
 *
 * @param {Object} [options={}] - Diorama generation options.
 * @param {string} [options.preset='NEON_GARDEN'] - Scene preset (`'NEON_GARDEN'`, `'CRYSTAL_CAVERN'`, `'GOLDEN_ARCH'`).
 * @param {number} [options.count=4000] - Number of 3D Gaussians to synthesize.
 * @param {number} [options.seed=1337] - Deterministic PRNG seed.
 * @param {number} [options.scale=1.0] - Uniform world-space scale multiplier.
 * @return {{ count: number, positions: Float32Array, scales: Float32Array, colors: Float32Array, opacities: Float32Array, rotations: Float32Array, preset: string }} Procedural splat cloud buffers.
 */
export function createProceduralSplatScene( options = {} ) {

	const opts = options || {};
	const presetKey = String( opts.preset || opts.style || 'NEON_GARDEN' ).trim().toUpperCase();
	const preset = ( presetKey === 'CRYSTAL_CAVERN' || presetKey === 'GOLDEN_ARCH' ) ? presetKey : 'NEON_GARDEN';
	const count = Math.max( 1, Math.floor( Number( opts.count ) || 4000 ) );
	const seed = opts.seed !== undefined ? ( opts.seed >>> 0 ) : 1337;
	const sc = Number( opts.scale ) || 1.0;

	const rng = _mulberry32( seed );
	const positions = new Float32Array( count * 3 );
	const scales = new Float32Array( count * 3 );
	const colors = new Float32Array( count * 3 );
	const opacities = new Float32Array( count );
	const rotations = new Float32Array( count * 4 );

	const setSplat = ( i, px, py, pz, sx, sy, sz, r, g, b, op, ax, ay, az, ang ) => {

		const i3 = i * 3;
		positions[ i3 ] = px * sc;
		positions[ i3 + 1 ] = py * sc;
		positions[ i3 + 2 ] = pz * sc;
		scales[ i3 ] = sx * sc;
		scales[ i3 + 1 ] = sy * sc;
		scales[ i3 + 2 ] = sz * sc;
		colors[ i3 ] = _clamp( r, 0.0, 1.0 );
		colors[ i3 + 1 ] = _clamp( g, 0.0, 1.0 );
		colors[ i3 + 2 ] = _clamp( b, 0.0, 1.0 );
		opacities[ i ] = _clamp( op, 0.05, 1.0 );
		_writeQuatAxisAngle( rotations, i, ax, ay, az, ang );

	};

	for ( let i = 0; i < count; i ++ ) {

		const u = i / count;

		if ( preset === 'CRYSTAL_CAVERN' ) {

			if ( u < 0.36 ) {

				// Ring of glowing amethyst & cyan crystal spires
				const spireIdx = Math.floor( rng() * 14 );
				const baseAngle = ( spireIdx / 14 ) * Math.PI * 2.0 + 0.21;
				const ringR = 1.6 + ( spireIdx % 3 ) * 0.85;
				const hNorm = rng();
				const spireH = 2.6 + ( spireIdx % 4 ) * 0.75;
				const taper = ( 1.0 - hNorm * 0.78 ) * 0.38;
				const theta = rng() * Math.PI * 2.0;
				const rad = taper * Math.sqrt( rng() );
				const tilt = ( spireIdx % 2 === 0 ? 1 : - 1 ) * 0.16;

				const px = Math.cos( baseAngle ) * ringR + Math.cos( theta ) * rad + Math.cos( baseAngle ) * hNorm * tilt;
				const py = - 1.2 + hNorm * spireH;
				const pz = Math.sin( baseAngle ) * ringR + Math.sin( theta ) * rad + Math.sin( baseAngle ) * hNorm * tilt;

				const isCyan = ( spireIdx % 3 === 0 );
				const cr = isCyan ? ( 0.12 + hNorm * 0.30 ) : ( 0.56 + hNorm * 0.38 );
				const cg = isCyan ? ( 0.68 + hNorm * 0.28 ) : ( 0.20 + hNorm * 0.26 );
				const cb = isCyan ? ( 0.88 + hNorm * 0.12 ) : ( 0.86 + hNorm * 0.14 );

				setSplat( i, px, py, pz, 0.09 + rng() * 0.08, 0.22 + rng() * 0.14, 0.09 + rng() * 0.08, cr, cg, cb, 0.72 + rng() * 0.26, Math.sin( baseAngle ), 0, Math.cos( baseAngle ), tilt );

			} else if ( u < 0.68 ) {

				// Luminous mineral geode basin floor
				const a = rng() * Math.PI * 2.0;
				const r = Math.sqrt( rng() ) * 4.2;
				const ripple = Math.sin( r * 2.4 ) * 0.12;
				const glow = Math.exp( - r * r * 0.22 );
				setSplat(
					i,
					Math.cos( a ) * r, - 1.25 + ripple + ( rng() - 0.5 ) * 0.15, Math.sin( a ) * r,
					0.24 + rng() * 0.16, 0.06 + rng() * 0.04, 0.24 + rng() * 0.16,
					0.12 + glow * 0.35, 0.24 + glow * 0.65, 0.42 + glow * 0.55,
					0.65 + rng() * 0.25,
					0, 1, 0, a
				);

			} else {

				// Hanging crystal canopy & floating bioluminescent spores
				const a = rng() * Math.PI * 2.0;
				const r = 0.5 + rng() * 3.8;
				const y = 0.4 + rng() * 2.8;
				setSplat(
					i,
					Math.cos( a ) * r, y, Math.sin( a ) * r,
					0.06 + rng() * 0.07, 0.06 + rng() * 0.07, 0.06 + rng() * 0.07,
					0.45 + rng() * 0.50, 0.72 + rng() * 0.25, 0.95,
					0.55 + rng() * 0.40,
					rng() - 0.5, rng() - 0.5, rng() - 0.5, rng() * Math.PI
				);

			}

		} else if ( preset === 'GOLDEN_ARCH' ) {

			if ( u < 0.44 ) {

				// Monumental golden semicircular triumphal arch
				const theta = rng() * Math.PI;
				const archR = 2.4 + ( rng() - 0.5 ) * 0.55;
				const depthOff = ( rng() - 0.5 ) * 0.65;
				const px = Math.cos( theta ) * archR;
				const py = - 0.6 + Math.sin( theta ) * archR;
				const pz = depthOff;
				const warm = 0.72 + 0.28 * Math.sin( theta );
				setSplat(
					i, px, py, pz,
					0.16 + rng() * 0.10, 0.12 + rng() * 0.08, 0.14 + rng() * 0.09,
					0.95 * warm, 0.74 * warm, 0.26 + rng() * 0.16,
					0.78 + rng() * 0.22,
					0, 0, 1, theta
				);

			} else if ( u < 0.74 ) {

				// Sunlit warm marble promenade & reflections
				const px = ( rng() - 0.5 ) * 7.2;
				const pz = ( rng() - 0.5 ) * 6.5;
				const pathBoost = Math.exp( - px * px * 0.28 );
				setSplat(
					i, px, - 1.15 + ( rng() - 0.5 ) * 0.08, pz,
					0.26 + rng() * 0.15, 0.05 + rng() * 0.03, 0.26 + rng() * 0.15,
					0.48 + pathBoost * 0.42, 0.36 + pathBoost * 0.36, 0.24 + pathBoost * 0.22,
					0.68 + rng() * 0.24,
					0, 1, 0, rng() * Math.PI
				);

			} else {

				// Flanking emerald cypress clusters & golden sunbeam motes
				if ( rng() < 0.62 ) {

					const side = rng() < 0.5 ? - 1 : 1;
					const treeIdx = Math.floor( rng() * 3 );
					const cx = side * ( 2.8 + treeIdx * 0.55 );
					const cz = - 1.8 + treeIdx * 1.65;
					const hNorm = rng();
					const rad = ( 1.0 - hNorm * 0.72 ) * 0.55 * Math.sqrt( rng() );
					const a = rng() * Math.PI * 2.0;
					setSplat(
						i,
						cx + Math.cos( a ) * rad, - 1.0 + hNorm * 2.5, cz + Math.sin( a ) * rad,
						0.12 + rng() * 0.08, 0.18 + rng() * 0.09, 0.12 + rng() * 0.08,
						0.12 + hNorm * 0.16, 0.42 + hNorm * 0.26, 0.22 + rng() * 0.12,
						0.75 + rng() * 0.22,
						0, 1, 0, a
					);

				} else {

					// Sunbeam dust motes
					setSplat(
						i,
						( rng() - 0.5 ) * 5.2, - 0.4 + rng() * 3.4, ( rng() - 0.5 ) * 4.0,
						0.05 + rng() * 0.07, 0.05 + rng() * 0.07, 0.05 + rng() * 0.07,
						1.0, 0.88, 0.52,
						0.48 + rng() * 0.42,
						1, 0, 0, rng() * Math.PI
					);

				}

			}

		} else {

			// NEON_GARDEN — Bioluminescent cyber-sakura tree, glowing lanterns, reflective mist pond
			if ( u < 0.16 ) {

				// Twisting sculptural tree trunk & roots
				const h = rng();
				const twist = h * 2.2;
				const trunkR = ( 0.34 - h * 0.18 ) * Math.sqrt( rng() );
				const a = rng() * Math.PI * 2.0;
				const bendX = Math.sin( twist ) * 0.24 * h;
				const bendZ = Math.cos( twist ) * 0.18 * h;
				setSplat(
					i,
					bendX + Math.cos( a ) * trunkR, - 1.3 + h * 2.35, bendZ + Math.sin( a ) * trunkR,
					0.10 + rng() * 0.06, 0.18 + rng() * 0.09, 0.10 + rng() * 0.06,
					0.24 + h * 0.14, 0.14 + h * 0.08, 0.30 + h * 0.18,
					0.82 + rng() * 0.18,
					0, 0, 1, Math.sin( twist ) * 0.3
				);

			} else if ( u < 0.58 ) {

				// Lush glowing neon sakura & electric-cyan canopy cloud
				const lobeIdx = Math.floor( rng() * 5 );
				const lobeA = ( lobeIdx / 5 ) * Math.PI * 2.0;
				const lobeR = lobeIdx === 0 ? 0.0 : 1.15;
				const cx = Math.cos( lobeA ) * lobeR;
				const cy = 1.15 + ( lobeIdx === 0 ? 0.45 : ( lobeIdx % 2 ) * 0.22 );
				const cz = Math.sin( lobeA ) * lobeR;

				const phi = Math.acos( 2.0 * rng() - 1.0 );
				const theta = rng() * Math.PI * 2.0;
				const rad = ( 0.55 + rng() * 0.85 ) * Math.cbrt( rng() );
				const px = cx + rad * Math.sin( phi ) * Math.cos( theta ) * 1.25;
				const py = cy + rad * Math.cos( phi ) * 0.72;
				const pz = cz + rad * Math.sin( phi ) * Math.sin( theta ) * 1.25;

				const cyanMix = rng() < 0.26 ? 1.0 : 0.0;
				const r = cyanMix > 0 ? ( 0.18 + rng() * 0.18 ) : ( 0.88 + rng() * 0.12 );
				const g = cyanMix > 0 ? ( 0.78 + rng() * 0.22 ) : ( 0.28 + rng() * 0.32 );
				const b = cyanMix > 0 ? ( 0.96 ) : ( 0.68 + rng() * 0.28 );

				setSplat(
					i, px, py, pz,
					0.13 + rng() * 0.11, 0.09 + rng() * 0.08, 0.13 + rng() * 0.11,
					r, g, b,
					0.66 + rng() * 0.32,
					rng() - 0.5, rng() - 0.5, rng() - 0.5, rng() * Math.PI
				);

			} else if ( u < 0.84 ) {

				// Reflective twilight pond & mossy stepping stones
				const a = rng() * Math.PI * 2.0;
				const r = Math.sqrt( rng() ) * 4.4;
				const px = Math.cos( a ) * r;
				const pz = Math.sin( a ) * r;
				const refl = Math.exp( - r * r * 0.26 );
				const ripple = Math.sin( r * 3.1 + a * 2.0 ) * 0.04;
				setSplat(
					i, px, - 1.32 + ripple, pz,
					0.24 + rng() * 0.15, 0.04 + rng() * 0.03, 0.24 + rng() * 0.15,
					0.12 + refl * 0.42, 0.18 + refl * 0.32, 0.34 + refl * 0.48,
					0.62 + rng() * 0.28,
					0, 1, 0, a
				);

			} else {

				// Floating golden lantern orbs & drifting glowing light petals
				const lanternIdx = Math.floor( rng() * 8 );
				const isOrb = rng() < 0.45;

				if ( isOrb ) {

					const a = ( lanternIdx / 8 ) * Math.PI * 2.0 + 0.35;
					const rr = 1.9 + ( lanternIdx % 2 ) * 0.85;
					const lx = Math.cos( a ) * rr + ( rng() - 0.5 ) * 0.18;
					const ly = - 0.15 + ( lanternIdx % 3 ) * 0.55 + ( rng() - 0.5 ) * 0.18;
					const lz = Math.sin( a ) * rr + ( rng() - 0.5 ) * 0.18;
					setSplat(
						i, lx, ly, lz,
						0.09 + rng() * 0.06, 0.09 + rng() * 0.06, 0.09 + rng() * 0.06,
						1.0, 0.78 + rng() * 0.18, 0.28 + rng() * 0.20,
						0.85 + rng() * 0.15,
						0, 1, 0, 0
					);

				} else {

					const a = rng() * Math.PI * 2.0;
					const rr = 0.6 + rng() * 3.6;
					setSplat(
						i,
						Math.cos( a ) * rr, - 0.9 + rng() * 3.2, Math.sin( a ) * rr,
						0.05 + rng() * 0.05, 0.03 + rng() * 0.03, 0.05 + rng() * 0.05,
						0.96, 0.46 + rng() * 0.34, 0.84,
						0.55 + rng() * 0.40,
						rng() - 0.5, rng() - 0.5, rng() - 0.5, rng() * Math.PI
					);

				}

			}

		}

	}

	return { count, positions, scales, colors, opacities, rotations, preset };

}

/**
 * Extracts `( x, y, z )` from a `Vector3`-like object or 3-element numeric array.
 *
 * @private
 * @param {(Object|Array<number>)} v - Input 3D vector.
 * @param {number} dx - Fallback X.
 * @param {number} dy - Fallback Y.
 * @param {number} dz - Fallback Z.
 * @return {Array<number>} `[ x, y, z ]` tuple.
 */
function _unpackVec3( v, dx, dy, dz ) {

	if ( ! v ) return [ dx, dy, dz ];
	if ( Array.isArray( v ) || ArrayBuffer.isView( v ) ) {

		return [
			Number( v[ 0 ] ) || 0,
			Number( v[ 1 ] ) || 0,
			Number( v[ 2 ] ) || 0
		];

	}

	return [
		v.x !== undefined ? Number( v.x ) : dx,
		v.y !== undefined ? Number( v.y ) : dy,
		v.z !== undefined ? Number( v.z ) : dz
	];

}

/**
 * Sorts `count` 3D Gaussian splats back-to-front (descending depth along `cameraForward`).
 *
 * Dispatches to Rust/WASM (`RustyWasm.wasmSortSplatsByDepth` or bridge registered via
 * {@link setSplatSortWasmBridge}) when available, falling back to an exact O(N) 16-bit
 * 2-pass LSD Radix Sort in pure JavaScript.
 *
 * @param {Float32Array} positions - Packed `[ x0, y0, z0, ... ]` splat centers.
 * @param {number} count - Number of splats to sort.
 * @param {(Vector3|Array<number>)} cameraPos - Camera position in splat space.
 * @param {(Vector3|Array<number>)} cameraForward - Camera forward view direction in splat space.
 * @param {Object} [options={}] - Sorting options.
 * @param {boolean} [options.useWasm=true] - Allow Rust/WASM acceleration when available.
 * @param {?Object} [options.scratch=null] - Optional preallocated typed-array scratch pool for zero-allocation hot loops.
 * @return {{ order: Uint32Array, backend: string }} Back-to-front sorted splat index permutation and backend identifier.
 */
export function sortSplatsByDepth( positions, count, cameraPos, cameraForward, options = {} ) {

	const n = Math.max( 0, Math.min( count | 0, positions ? Math.floor( positions.length / 3 ) : 0 ) );
	const opts = options || {};
	const scratch = opts.scratch || null;

	if ( n === 0 ) {

		return { order: new Uint32Array( 0 ), backend: 'js' };

	}

	const [ camX, camY, camZ ] = _unpackVec3( cameraPos, 0, 0, 10 );
	const [ fwdX, fwdY, fwdZ ] = _unpackVec3( cameraForward, 0, 0, - 1 );

	const allowWasm = opts.useWasm !== false;
	const bridge = allowWasm ? getSplatSortWasmBridge() : null;

	if ( bridge ) {

		const wasmRes = bridge( positions, n, camX, camY, camZ, fwdX, fwdY, fwdZ );

		if ( wasmRes ) {

			const orderArr = wasmRes instanceof Uint32Array
				? wasmRes
				: ( wasmRes.order instanceof Uint32Array ? wasmRes.order : null );

			if ( orderArr && orderArr.length >= n ) {

				return {
					order: orderArr.length === n ? orderArr : orderArr.subarray( 0, n ),
					backend: 'wasm'
				};

			}

		}

	}

	// Pure-JS O(N) 16-bit 2-pass LSD Radix Sort (descending camera depth = back-to-front)
	const depths = ( scratch && scratch.depths && scratch.depths.length >= n ) ? scratch.depths : new Float32Array( n );
	const keys = ( scratch && scratch.keys && scratch.keys.length >= n ) ? scratch.keys : new Uint16Array( n );
	const counts = ( scratch && scratch.counts && scratch.counts.length >= 256 ) ? scratch.counts : new Uint32Array( 256 );
	const tmpOrder = ( scratch && scratch.tmpOrder && scratch.tmpOrder.length >= n ) ? scratch.tmpOrder : new Uint32Array( n );
	const order = ( scratch && scratch.order && scratch.order.length >= n ) ? scratch.order : new Uint32Array( n );

	let minD = Infinity;
	let maxD = - Infinity;

	for ( let i = 0; i < n; i ++ ) {

		const i3 = i * 3;
		const d = ( positions[ i3 ] - camX ) * fwdX
			+ ( positions[ i3 + 1 ] - camY ) * fwdY
			+ ( positions[ i3 + 2 ] - camZ ) * fwdZ;
		depths[ i ] = d;
		if ( d < minD ) minD = d;
		if ( d > maxD ) maxD = d;

	}

	const span = maxD - minD;

	if ( ! Number.isFinite( span ) || span <= 1e-12 ) {

		for ( let i = 0; i < n; i ++ ) order[ i ] = i;
		return { order: order.length === n ? order : order.subarray( 0, n ), backend: 'js' };

	}

	// Invert depth to unsigned 16-bit key so larger depth (farther) gets smaller key -> sorted first!
	const invSpan = 65535.0 / span;

	for ( let i = 0; i < n; i ++ ) {

		const raw = ( ( maxD - depths[ i ] ) * invSpan + 0.5 ) | 0;
		keys[ i ] = raw < 0 ? 0 : ( raw > 65535 ? 65535 : raw );

	}

	// Pass 1: Low 8 bits (radix 256)
	counts.fill( 0 );

	for ( let i = 0; i < n; i ++ ) {

		counts[ keys[ i ] & 0xFF ] ++;

	}

	let acc = 0;

	for ( let b = 0; b < 256; b ++ ) {

		const c = counts[ b ];
		counts[ b ] = acc;
		acc += c;

	}

	for ( let i = 0; i < n; i ++ ) {

		const bucket = keys[ i ] & 0xFF;
		tmpOrder[ counts[ bucket ] ++ ] = i;

	}

	// Pass 2: High 8 bits (radix 256)
	counts.fill( 0 );

	for ( let i = 0; i < n; i ++ ) {

		counts[ ( keys[ tmpOrder[ i ] ] >>> 8 ) & 0xFF ] ++;

	}

	acc = 0;

	for ( let b = 0; b < 256; b ++ ) {

		const c = counts[ b ];
		counts[ b ] = acc;
		acc += c;

	}

	for ( let i = 0; i < n; i ++ ) {

		const idx = tmpOrder[ i ];
		const bucket = ( keys[ idx ] >>> 8 ) & 0xFF;
		order[ counts[ bucket ] ++ ] = idx;

	}

	return {
		order: order.length === n ? order : order.subarray( 0, n ),
		backend: 'js'
	};

}

/**
 * Generates a soft 64x64 radial Gaussian alpha falloff `DataTexture` (`exp( -r^2 * 3.8 )`).
 *
 * @private
 * @return {DataTexture} Soft Gaussian billboard texture.
 */
function _createGaussianSpriteTexture() {

	const size = 64;
	const data = new Uint8Array( size * size * 4 );

	for ( let y = 0; y < size; y ++ ) {

		const v = ( ( y + 0.5 ) / size ) * 2.0 - 1.0;

		for ( let x = 0; x < size; x ++ ) {

			const u = ( ( x + 0.5 ) / size ) * 2.0 - 1.0;
			const r2 = u * u + v * v;
			let alpha = 0.0;

			if ( r2 < 1.0 ) {

				const edgeFade = r2 > 0.85 ? ( 1.0 - r2 ) / 0.15 : 1.0;
				alpha = Math.exp( - r2 * 3.8 ) * edgeFade;

			}

			const o = ( y * size + x ) * 4;
			data[ o ] = 255;
			data[ o + 1 ] = 255;
			data[ o + 2 ] = 255;
			data[ o + 3 ] = Math.round( _clamp( alpha, 0.0, 1.0 ) * 255.0 );

		}

	}

	const tex = new DataTexture( data, size, size, RGBAFormat, UnsignedByteType );
	tex.minFilter = LinearFilter;
	tex.magFilter = LinearFilter;
	tex.generateMipmaps = false;
	tex.needsUpdate = true;
	return tex;

}

/**
 * High-performance WebGL & WebGPU compatible 3D Gaussian Splat Cloud (`Group` subclass).
 *
 * Renders all splats through a single `InstancedMesh` of camera-facing anisotropic Gaussian
 * billboards with soft radial falloff (`exp( -r^2 * 3.8 )`), per-instance RGB colors, and
 * zero-allocation back-to-front depth sorting in {@link GaussianSplatCloud#updateForCamera}.
 *
 * @augments Group
 */
export class GaussianSplatCloud extends Group {

	/**
	 * Constructs a 3D Gaussian splat cloud renderer.
	 *
	 * @param {?Object} [splatData=null] - Initial splat buffers `{ count, positions, scales, colors, opacities, rotations }`.
	 * @param {Object} [options={}] - Rendering options.
	 * @param {number} [options.splatScale=1.0] - Global billboard radius scale multiplier.
	 * @param {number} [options.opacityScale=1.0] - Global opacity multiplier.
	 * @param {number} [options.minOpacity=0.01] - Opacity cull threshold.
	 * @param {number} [options.maxSplatSize=4.0] - Maximum clamped billboard semi-axis radius.
	 * @param {number} [options.alphaTest=0.005] - Alpha test threshold for transparent falloff.
	 * @param {boolean} [options.depthWrite=false] - Material depthWrite setting.
	 * @param {boolean} [options.additive=false] - Use additive blending for glowing volumetric splats.
	 * @param {boolean} [options.useWasm=true] - Allow Rust/WASM acceleration for depth sorting.
	 * @param {number} [options.turntableSpeed=0.0] - Optional deterministic Y-axis rotation speed (rad/sec) in `evaluate( timeSeconds )`.
	 */
	constructor( splatData = null, options = {} ) {

		super();
		this.isGaussianSplatCloud = true;
		this.name = 'Rusty3JS_GaussianSplatCloud';

		const opts = options || {};
		this.splatScale = opts.splatScale !== undefined ? Number( opts.splatScale ) : 1.0;
		this.opacityScale = opts.opacityScale !== undefined ? Number( opts.opacityScale ) : 1.0;
		this.minOpacity = opts.minOpacity !== undefined ? Number( opts.minOpacity ) : 0.01;
		this.maxSplatSize = opts.maxSplatSize !== undefined ? Number( opts.maxSplatSize ) : 4.0;
		this.useWasm = opts.useWasm !== false;
		this.turntableSpeed = Number( opts.turntableSpeed ) || 0.0;

		this._gaussianTexture = _createGaussianSpriteTexture();
		this._geometry = new PlaneGeometry( 2, 2 );
		this._material = new MeshBasicMaterial( {
			map: this._gaussianTexture,
			transparent: true,
			depthWrite: Boolean( opts.depthWrite ),
			depthTest: true,
			alphaTest: opts.alphaTest !== undefined ? Number( opts.alphaTest ) : 0.005,
			side: DoubleSide,
			blending: opts.additive ? AdditiveBlending : NormalBlending
		} );

		this._mesh = null;
		this._splatData = null;
		this._count = 0;
		this._localBounds = new Box3();
		this._sortScratch = null;
		this._lastSortBackend = 'js';

		if ( splatData ) {

			this.setSplatData( splatData );

		}

	}

	/**
	 * Number of splats currently loaded.
	 *
	 * @type {number}
	 * @readonly
	 */
	get count() {

		return this._count;

	}

	/**
	 * Underlying `InstancedMesh` rendering the splat billboards.
	 *
	 * @type {?InstancedMesh}
	 * @readonly
	 */
	get instancedMesh() {

		return this._mesh;

	}

	/**
	 * Replaces the active Gaussian splat buffers and rebuilds the `InstancedMesh` & reusable sort scratch pool.
	 *
	 * @param {Object} data - `{ count, positions, scales, colors, opacities, rotations }`.
	 * @return {GaussianSplatCloud} This cloud for chaining.
	 */
	setSplatData( data ) {

		if ( ! data || ! data.positions ) {

			throw new Error( 'GaussianSplatCloud.setSplatData: Expected valid splat data with positions Float32Array.' );

		}

		const count = Math.max( 0, Math.min(
			data.count !== undefined ? ( data.count | 0 ) : Math.floor( data.positions.length / 3 ),
			Math.floor( data.positions.length / 3 )
		) );

		const positions = data.positions instanceof Float32Array ? data.positions : new Float32Array( data.positions );
		const scales = data.scales instanceof Float32Array ? data.scales : new Float32Array( count * 3 ).fill( 0.08 );
		const colors = data.colors instanceof Float32Array ? data.colors : new Float32Array( count * 3 ).fill( 1.0 );
		const opacities = data.opacities instanceof Float32Array ? data.opacities : new Float32Array( count ).fill( 1.0 );

		let rotations;

		if ( data.rotations instanceof Float32Array && data.rotations.length >= count * 4 ) {

			rotations = data.rotations;

		} else {

			rotations = new Float32Array( count * 4 );

			for ( let i = 0; i < count; i ++ ) rotations[ i * 4 + 3 ] = 1.0;

		}

		this._splatData = { count, positions, scales, colors, opacities, rotations };
		this._count = count;

		// Recompute local bounding box
		this._localBounds.makeEmpty();

		if ( count > 0 ) {

			let minX = Infinity;
			let minY = Infinity;
			let minZ = Infinity;
			let maxX = - Infinity;
			let maxY = - Infinity;
			let maxZ = - Infinity;

			for ( let i = 0; i < count; i ++ ) {

				const i3 = i * 3;
				const px = positions[ i3 ];
				const py = positions[ i3 + 1 ];
				const pz = positions[ i3 + 2 ];
				const r = Math.max( scales[ i3 ], scales[ i3 + 1 ], scales[ i3 + 2 ] ) * this.splatScale;
				if ( px - r < minX ) minX = px - r;
				if ( py - r < minY ) minY = py - r;
				if ( pz - r < minZ ) minZ = pz - r;
				if ( px + r > maxX ) maxX = px + r;
				if ( py + r > maxY ) maxY = py + r;
				if ( pz + r > maxZ ) maxZ = pz + r;

			}

			_scratchMin.set( minX, minY, minZ );
			_scratchMax.set( maxX, maxY, maxZ );
			this._localBounds.set( _scratchMin, _scratchMax );

		}

		// Rebuild reusable sort scratch arrays only when capacity increases
		if ( ! this._sortScratch || this._sortScratch.depths.length < count ) {

			this._sortScratch = {
				depths: new Float32Array( count ),
				keys: new Uint16Array( count ),
				counts: new Uint32Array( 256 ),
				tmpOrder: new Uint32Array( count ),
				order: new Uint32Array( count )
			};

		}

		// Rebuild InstancedMesh if capacity changed
		if ( this._mesh && this._mesh.count !== count ) {

			this.remove( this._mesh );
			this._mesh.dispose();
			this._mesh = null;

		}

		if ( count > 0 && ! this._mesh ) {

			this._mesh = new InstancedMesh( this._geometry, this._material, count );
			this._mesh.name = 'Rusty3JS_GaussianSplatInstancedMesh';
			this._mesh.frustumCulled = false;

			// Initialize instanceColor attribute once upfront so hot updates allocate zero buffers
			_scratchColor.setRGB( 1, 1, 1 );
			this._mesh.setColorAt( 0, _scratchColor );
			this.add( this._mesh );

		}

		// Pack initial default camera-facing billboards (default view down -Z from +Z)
		if ( count > 0 ) {

			_camLocalPos.set( 0, 0, 10 );
			_camLocalFwd.set( 0, 0, - 1 );
			_camLocalRight.set( 1, 0, 0 );
			_camLocalUp.set( 0, 1, 0 );
			this._packSortedInstances( _camLocalPos, _camLocalFwd, _camLocalRight, _camLocalUp );

		}

		return this;

	}

	/**
	 * Packs back-to-front sorted splat transforms & colors directly into the `InstancedMesh`
	 * buffers via analytical 3D-to-2D Gaussian ellipsoid projection with zero heap allocations.
	 *
	 * @private
	 * @param {Vector3} localPos - Camera position in cloud local space.
	 * @param {Vector3} localFwd - Unit camera forward axis in cloud local space.
	 * @param {Vector3} localRight - Unit camera right axis in cloud local space.
	 * @param {Vector3} localUp - Unit camera up axis in cloud local space.
	 * @return {{ count: number, backend: string }} Sort summary.
	 */
	_packSortedInstances( localPos, localFwd, localRight, localUp ) {

		const count = this._count;

		if ( count === 0 || ! this._mesh || ! this._splatData ) {

			return { count: 0, backend: 'js' };

		}

		const { positions, scales, colors, opacities, rotations } = this._splatData;
		const sortRes = sortSplatsByDepth( positions, count, localPos, localFwd, {
			useWasm: this.useWasm,
			scratch: this._sortScratch
		} );
		const order = sortRes.order;
		this._lastSortBackend = sortRes.backend;

		const rx = localRight.x;
		const ry = localRight.y;
		const rz = localRight.z;
		const ux = localUp.x;
		const uy = localUp.y;
		const uz = localUp.z;
		const nx = - localFwd.x;
		const ny = - localFwd.y;
		const nz = - localFwd.z;

		const splatScale = this.splatScale;
		const opScale = this.opacityScale;
		const minOp = this.minOpacity;
		const maxSize = this.maxSplatSize;
		const matArr = this._mesh.instanceMatrix.array;
		const colArr = this._mesh.instanceColor ? this._mesh.instanceColor.array : null;

		for ( let i = 0; i < count; i ++ ) {

			const idx = order[ i ];
			const i3 = idx * 3;
			const i4 = idx * 4;
			const mOff = i * 16;

			const px = positions[ i3 ];
			const py = positions[ i3 + 1 ];
			const pz = positions[ i3 + 2 ];

			const op = _clamp( opacities[ idx ] * opScale, 0.0, 1.0 );

			if ( op < minOp ) {

				// Degenerate zero-scale billboard for culled splats
				matArr[ mOff ] = 0;
				matArr[ mOff + 1 ] = 0;
				matArr[ mOff + 2 ] = 0;
				matArr[ mOff + 3 ] = 0;
				matArr[ mOff + 4 ] = 0;
				matArr[ mOff + 5 ] = 0;
				matArr[ mOff + 6 ] = 0;
				matArr[ mOff + 7 ] = 0;
				matArr[ mOff + 8 ] = 0;
				matArr[ mOff + 9 ] = 0;
				matArr[ mOff + 10 ] = 0;
				matArr[ mOff + 11 ] = 0;
				matArr[ mOff + 12 ] = px;
				matArr[ mOff + 13 ] = py;
				matArr[ mOff + 14 ] = pz;
				matArr[ mOff + 15 ] = 1;

			} else {

				const sx = scales[ i3 ];
				const sy = scales[ i3 + 1 ];
				const sz = scales[ i3 + 2 ];

				// Rotate 3D ellipsoid principal axes by unit quaternion (qx, qy, qz, qw)
				const qx = rotations[ i4 ];
				const qy = rotations[ i4 + 1 ];
				const qz = rotations[ i4 + 2 ];
				const qw = rotations[ i4 + 3 ];

				const xx = qx * qx;
				const yy = qy * qy;
				const zz = qz * qz;
				const xy = qx * qy;
				const xz = qx * qz;
				const yz = qy * qz;
				const wx = qw * qx;
				const wy = qw * qy;
				const wz = qw * qz;

				// Scaled rotation columns e0, e1, e2
				const e0x = ( 1.0 - 2.0 * ( yy + zz ) ) * sx;
				const e0y = 2.0 * ( xy + wz ) * sx;
				const e0z = 2.0 * ( xz - wy ) * sx;

				const e1x = 2.0 * ( xy - wz ) * sy;
				const e1y = ( 1.0 - 2.0 * ( xx + zz ) ) * sy;
				const e1z = 2.0 * ( yz + wx ) * sy;

				const e2x = 2.0 * ( xz + wy ) * sz;
				const e2y = 2.0 * ( yz - wx ) * sz;
				const e2z = ( 1.0 - 2.0 * ( xx + yy ) ) * sz;

				// Project ellipsoid columns onto camera plane (localRight, localUp) -> 2x2 covariance
				const r0 = e0x * rx + e0y * ry + e0z * rz;
				const r1 = e1x * rx + e1y * ry + e1z * rz;
				const r2 = e2x * rx + e2y * ry + e2z * rz;

				const u0 = e0x * ux + e0y * uy + e0z * uz;
				const u1 = e1x * ux + e1y * uy + e1z * uz;
				const u2 = e2x * ux + e2y * uy + e2z * uz;

				const covAA = r0 * r0 + r1 * r1 + r2 * r2;
				const covCC = u0 * u0 + u1 * u1 + u2 * u2;
				const covAB = r0 * u0 + r1 * u1 + r2 * u2;

				const mid = 0.5 * ( covAA + covCC );
				const halfDiff = 0.5 * ( covAA - covCC );
				const radTerm = Math.sqrt( Math.max( 0.0, halfDiff * halfDiff + covAB * covAB ) );
				const major = Math.sqrt( Math.max( 1e-6, mid + radTerm ) );
				const minor = Math.sqrt( Math.max( 1e-6, mid - radTerm ) );
				const angle = 0.5 * Math.atan2( 2.0 * covAB, covAA - covCC );

				const opRadiusMod = 0.35 + 0.65 * Math.sqrt( op );
				const scaleMajor = Math.min( maxSize, major * splatScale * opRadiusMod );
				const scaleMinor = Math.min( maxSize, minor * splatScale * opRadiusMod );

				const cosA = Math.cos( angle );
				const sinA = Math.sin( angle );

				// Oriented billboard X & Y columns in cloud local space
				matArr[ mOff ] = ( rx * cosA + ux * sinA ) * scaleMajor;
				matArr[ mOff + 1 ] = ( ry * cosA + uy * sinA ) * scaleMajor;
				matArr[ mOff + 2 ] = ( rz * cosA + uz * sinA ) * scaleMajor;
				matArr[ mOff + 3 ] = 0;

				matArr[ mOff + 4 ] = ( - rx * sinA + ux * cosA ) * scaleMinor;
				matArr[ mOff + 5 ] = ( - ry * sinA + uy * cosA ) * scaleMinor;
				matArr[ mOff + 6 ] = ( - rz * sinA + uz * cosA ) * scaleMinor;
				matArr[ mOff + 7 ] = 0;

				matArr[ mOff + 8 ] = nx;
				matArr[ mOff + 9 ] = ny;
				matArr[ mOff + 10 ] = nz;
				matArr[ mOff + 11 ] = 0;

				matArr[ mOff + 12 ] = px;
				matArr[ mOff + 13 ] = py;
				matArr[ mOff + 14 ] = pz;
				matArr[ mOff + 15 ] = 1;

			}

			// Write per-instance RGB color directly (zero allocations)
			const rCol = colors[ i3 ] * ( 0.35 + 0.65 * op );
			const gCol = colors[ i3 + 1 ] * ( 0.35 + 0.65 * op );
			const bCol = colors[ i3 + 2 ] * ( 0.35 + 0.65 * op );

			if ( colArr ) {

				const cOff = i * 3;
				colArr[ cOff ] = rCol;
				colArr[ cOff + 1 ] = gCol;
				colArr[ cOff + 2 ] = bCol;

			} else {

				_scratchColor.setRGB( rCol, gCol, bCol );
				this._mesh.setColorAt( i, _scratchColor );

			}

		}

		this._mesh.instanceMatrix.needsUpdate = true;
		if ( this._mesh.instanceColor ) this._mesh.instanceColor.needsUpdate = true;

		return { count, backend: sortRes.backend };

	}

	/**
	 * Re-sorts all Gaussian splats back-to-front relative to `camera` and repacks camera-facing
	 * oriented ellipsoid billboards with zero per-frame allocations.
	 *
	 * @param {Camera} camera - Active Three.js camera.
	 * @return {{ count: number, backend: string }} Sort count and backend (`'wasm'` or `'js'`).
	 */
	updateForCamera( camera ) {

		if ( ! camera || this._count === 0 ) {

			return { count: this._count, backend: this._lastSortBackend };

		}

		this.updateMatrixWorld( false );
		camera.updateMatrixWorld( false );

		camera.getWorldPosition( _camWorldPos );
		camera.getWorldDirection( _camWorldFwd );
		_camWorldRight.setFromMatrixColumn( camera.matrixWorld, 0 ).normalize();
		_camWorldUp.setFromMatrixColumn( camera.matrixWorld, 1 ).normalize();

		_invCloudMatrix.copy( this.matrixWorld ).invert();
		_camLocalPos.copy( _camWorldPos ).applyMatrix4( _invCloudMatrix );
		_camLocalFwd.copy( _camWorldFwd ).transformDirection( _invCloudMatrix ).normalize();
		_camLocalRight.copy( _camWorldRight ).transformDirection( _invCloudMatrix ).normalize();
		_camLocalUp.copy( _camWorldUp ).transformDirection( _invCloudMatrix ).normalize();

		return this._packSortedInstances( _camLocalPos, _camLocalFwd, _camLocalRight, _camLocalUp );

	}

	/**
	 * Pure-time deterministic evaluation supporting optional turntable rotation and camera sort.
	 *
	 * @param {number} timeSeconds - Absolute timeline timestamp in seconds.
	 * @param {?Camera} [camera=null] - Optional camera to re-sort splats against.
	 * @return {GaussianSplatCloud} This cloud for chaining.
	 */
	evaluate( timeSeconds, camera = null ) {

		const t = Number( timeSeconds ) || 0;

		if ( this.turntableSpeed !== 0 ) {

			this.rotation.y = t * this.turntableSpeed;
			this.updateMatrixWorld( false );

		}

		if ( camera ) {

			this.updateForCamera( camera );

		}

		return this;

	}

	/**
	 * Computes the bounding box of all loaded splats in world space (or local space if `matrixWorld` is identity).
	 *
	 * @param {Box3} [target=new Box3()] - Target `Box3` to populate.
	 * @return {Box3} Populated bounding box.
	 */
	getBounds( target = new Box3() ) {

		if ( this._localBounds.isEmpty() ) {

			target.makeEmpty();
			return target;

		}

		this.updateMatrixWorld( false );
		target.copy( this._localBounds ).applyMatrix4( this.matrixWorld );
		return target;

	}

	/**
	 * Disposes all GPU geometries, materials, textures, and detaches internal meshes.
	 */
	dispose() {

		if ( this._mesh ) {

			this.remove( this._mesh );
			this._mesh.dispose();
			this._mesh = null;

		}

		if ( this._geometry ) {

			this._geometry.dispose();
			this._geometry = null;

		}

		if ( this._material ) {

			this._material.dispose();
			this._material = null;

		}

		if ( this._gaussianTexture ) {

			this._gaussianTexture.dispose();
			this._gaussianTexture = null;

		}

		this._splatData = null;
		this._sortScratch = null;
		this._count = 0;

	}

}

export default GaussianSplatCloud;
