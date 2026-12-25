import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { FloatType, HalfFloatType, UnsignedByteType } from 'three';
import { UltraHDRLoader } from 'three/addons/loaders/UltraHDRLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { TGALoader } from 'three/addons/loaders/TGALoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { IESLoader } from 'three/addons/loaders/IESLoader.js';
import { setRustyWasmEnabled } from 'three/addons/wasm/RustyWasmCore.js';

const ROOT = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), '../..' );

function readSampleBuffer( relPath ) {

	const buf = fs.readFileSync( path.join( ROOT, relPath ) );
	return buf.buffer.slice( buf.byteOffset, buf.byteOffset + buf.byteLength );

}

function sha256Bytes( view ) {

	const bytes = new Uint8Array( view.buffer, view.byteOffset, view.byteLength );
	return crypto.createHash( 'sha256' ).update( bytes ).digest( 'hex' );

}

function sha256Json( obj ) {

	return crypto.createHash( 'sha256' ).update( JSON.stringify( obj ) ).digest( 'hex' );

}

function float64Hex( arr ) {

	const f64 = new Float64Array( arr );
	return sha256Bytes( f64 );

}

function fingerprintTypedArray( arr ) {

	if ( ! arr ) return null;
	return {
		cls: arr.constructor.name,
		len: arr.length,
		byteLen: arr.byteLength,
		sha256: sha256Bytes( arr )
	};

}

function fingerprintTextureResult( res ) {

	const meta = {};
	for ( const key of Object.keys( res ).sort() ) {

		if ( key === 'data' ) continue;
		meta[ key ] = res[ key ];

	}

	return sha256Json( {
		meta,
		data: fingerprintTypedArray( res.data )
	} );

}

function fingerprintAttribute( attr ) {

	if ( ! attr ) return null;
	return {
		attrCls: attr.constructor.name,
		itemSize: attr.itemSize,
		normalized: attr.normalized,
		count: attr.count,
		array: fingerprintTypedArray( attr.array )
	};

}

function fingerprintGeometry( geo ) {

	const attrs = {};
	for ( const key of Object.keys( geo.attributes ).sort() ) {

		attrs[ key ] = fingerprintAttribute( geo.attributes[ key ] );

	}

	const morphAttrs = {};
	for ( const key of Object.keys( geo.morphAttributes ).sort() ) {

		morphAttrs[ key ] = geo.morphAttributes[ key ].map( fingerprintAttribute );

	}

	const bs = geo.boundingSphere ? {
		center: float64Hex( [ geo.boundingSphere.center.x, geo.boundingSphere.center.y, geo.boundingSphere.center.z ] ),
		radius: float64Hex( [ geo.boundingSphere.radius ] )
	} : null;

	const bb = geo.boundingBox ? {
		min: float64Hex( [ geo.boundingBox.min.x, geo.boundingBox.min.y, geo.boundingBox.min.z ] ),
		max: float64Hex( [ geo.boundingBox.max.x, geo.boundingBox.max.y, geo.boundingBox.max.z ] )
	} : null;

	return {
		index: fingerprintAttribute( geo.index ),
		attributes: attrs,
		morphAttributes: morphAttrs,
		morphTargetsRelative: geo.morphTargetsRelative,
		groups: geo.groups,
		boundingSphere: bs,
		boundingBox: bb
	};

}

function fingerprintMaterial( mat ) {

	if ( ! mat ) return null;
	if ( Array.isArray( mat ) ) return mat.map( fingerprintMaterial );
	return {
		type: mat.type,
		name: mat.name,
		color: mat.color ? float64Hex( [ mat.color.r, mat.color.g, mat.color.b ] ) : null,
		emissive: mat.emissive ? float64Hex( [ mat.emissive.r, mat.emissive.g, mat.emissive.b ] ) : null,
		specular: mat.specular ? float64Hex( [ mat.specular.r, mat.specular.g, mat.specular.b ] ) : null,
		shininess: mat.shininess ?? null,
		opacity: mat.opacity,
		transparent: mat.transparent,
		side: mat.side,
		vertexColors: mat.vertexColors,
		flatShading: mat.flatShading ?? null,
		hasMap: !! mat.map,
		hasNormalMap: !! mat.normalMap,
		hasBumpMap: !! mat.bumpMap,
		hasSpecularMap: !! mat.specularMap,
		hasAlphaMap: !! mat.alphaMap
	};

}

function fingerprintObject3D( obj ) {

	const node = {
		type: obj.type,
		name: obj.name,
		visible: obj.visible,
		pos: float64Hex( [ obj.position.x, obj.position.y, obj.position.z ] ),
		quat: float64Hex( [ obj.quaternion.x, obj.quaternion.y, obj.quaternion.z, obj.quaternion.w ] ),
		rot: float64Hex( [ obj.rotation.x, obj.rotation.y, obj.rotation.z ] ),
		rotOrder: obj.rotation.order,
		scale: float64Hex( [ obj.scale.x, obj.scale.y, obj.scale.z ] ),
		up: float64Hex( [ obj.up.x, obj.up.y, obj.up.z ] ),
		children: obj.children.map( fingerprintObject3D )
	};

	if ( obj.geometry ) node.geometry = fingerprintGeometry( obj.geometry );
	if ( obj.material ) node.material = fingerprintMaterial( obj.material );
	if ( obj.morphTargetDictionary ) node.morphTargetDictionary = obj.morphTargetDictionary;
	if ( obj.morphTargetInfluences ) node.morphTargetInfluences = float64Hex( obj.morphTargetInfluences );

	if ( obj.isSkinnedMesh ) {

		node.bindMode = obj.bindMode;
		node.bindMatrix = float64Hex( obj.bindMatrix.elements );
		if ( obj.skeleton ) {

			node.skeleton = {
				bones: obj.skeleton.bones.map( ( b ) => b.name ),
				boneInverses: obj.skeleton.boneInverses.map( ( m ) => float64Hex( m.elements ) )
			};

		}

	}

	if ( obj.isLight ) {

		node.lightColor = float64Hex( [ obj.color.r, obj.color.g, obj.color.b ] );
		node.intensity = float64Hex( [ obj.intensity ] );

	}

	if ( obj.isCamera ) {

		node.fov = obj.fov ?? null;
		node.near = obj.near ?? null;
		node.far = obj.far ?? null;

	}

	return node;

}

function fingerprintFBXScene( group ) {

	const animations = ( group.animations || [] ).map( ( clip ) => ( {
		name: clip.name,
		duration: float64Hex( [ clip.duration ] ),
		tracks: clip.tracks.map( ( track ) => ( {
			cls: track.constructor.name,
			name: track.name,
			times: fingerprintTypedArray( track.times ),
			values: fingerprintTypedArray( track.values )
		} ) )
	} ) );

	return sha256Json( {
		scene: fingerprintObject3D( group ),
		animations
	} );

}

// ---------------------------------------------------------------------------
// UltraHDR helpers & synthetic container builder
// ---------------------------------------------------------------------------

function makeUltraHDRDOMShims( sdrRGBA, sdrW, sdrH, gmRGBA, gmW, gmH ) {

	const capturedBlobs = [];
	const origDOMParser = globalThis.DOMParser;
	const origCreateIB = globalThis.createImageBitmap;
	const origDocument = globalThis.document;

	globalThis.DOMParser = class {

		parseFromString( xmlStr ) {

			const hasDir = xmlStr.includes( 'Container:Directory' );
			const attrs = {};
			const descMatch = /<rdf:Description\b([\s\S]*?)(?:\/>|>)/.exec( xmlStr );
			if ( descMatch ) {

				const attrRe = /([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g;
				let m;
				while ( ( m = attrRe.exec( descMatch[ 1 ] ) ) !== null ) {

					attrs[ m[ 1 ] ] = m[ 2 ];

				}

			}

			return {
				getElementsByTagName( tag ) {

					if ( tag === 'Container:Directory' ) return hasDir ? [ {} ] : [];
					if ( tag === 'rdf:Description' ) {

						return [ {
							getAttribute( k ) {

								return Object.prototype.hasOwnProperty.call( attrs, k ) ? attrs[ k ] : null;

							}
						} ];

					}

					return [];

				}
			};

		}

	};

	let callIdx = 0;
	globalThis.createImageBitmap = async ( blob ) => {

		const ab = await blob.arrayBuffer();
		capturedBlobs.push( sha256Bytes( new Uint8Array( ab ) ) );
		const idx = callIdx ++;
		if ( idx === 0 ) return { width: sdrW, height: sdrH, _rgba: sdrRGBA };
		return { width: gmW, height: gmH, _rgba: gmRGBA };

	};

	globalThis.document = {
		createElement() {

			let currentImg = null;
			return {
				width: 0,
				height: 0,
				getContext() {

					return {
						drawImage( img ) {

							currentImg = img;

						},
						getImageData() {

							return {
								width: currentImg.width,
								height: currentImg.height,
								data: currentImg._rgba
							};

						}
					};

				}
			};

		}
	};

	return {
		capturedBlobs,
		restore() {

			globalThis.DOMParser = origDOMParser;
			globalThis.createImageBitmap = origCreateIB;
			globalThis.document = origDocument;

		}
	};

}

function makeAllPairsGrid() {

	// 256 x 256 = 65,536 pixels covering every (sdr, gainmap) pair across RGB channels
	const w = 256, h = 256;
	const sdr = new Uint8ClampedArray( w * h * 4 );
	const gm = new Uint8ClampedArray( w * h * 4 );
	for ( let y = 0; y < h; y ++ ) {

		for ( let x = 0; x < w; x ++ ) {

			const i = ( y * w + x ) * 4;
			sdr[ i ] = y;
			sdr[ i + 1 ] = ( y + 85 ) & 255;
			sdr[ i + 2 ] = ( y + 170 ) & 255;
			sdr[ i + 3 ] = 255;
			gm[ i ] = x;
			gm[ i + 1 ] = ( x + 43 ) & 255;
			gm[ i + 2 ] = ( x + 199 ) & 255;
			gm[ i + 3 ] = 255;

		}

	}

	return { w, h, sdr, gm };

}

function makeOddPatternRGBA( w, h, seed ) {

	const data = new Uint8ClampedArray( w * h * 4 );
	for ( let i = 0; i < data.length; i ++ ) {

		data[ i ] = ( ( i * 73 + seed * 31 ) ^ ( i >> 2 ) ) & 255;

	}

	return data;

}

function buildSyntheticUltraHDR( { mode = 'xmp', xmpAttrs = {}, isoParams = null, includeMPF = true } = {} ) {

	const enc = new TextEncoder();
	const parts = [];
	const pushBytes = ( arr ) => parts.push( arr );

	// SOI
	pushBytes( new Uint8Array( [ 0xff, 0xd8 ] ) );

	if ( mode === 'xmp' ) {

		const attrPairs = Object.entries( xmpAttrs ).map( ( [ k, v ] ) => `${ k }="${ v }"` ).join( ' ' );
		const xml = `<x:xmpmeta><rdf:RDF><rdf:Description ${ attrPairs }/></rdf:RDF></x:xmpmeta>`;
		const payload = enc.encode( 'http://ns.adobe.com/xap/1.0/\0' + xml );
		const segLen = payload.length + 2;
		const hdr = new Uint8Array( [ 0xff, 0xe1, ( segLen >> 8 ) & 0xff, segLen & 0xff ] );
		pushBytes( hdr );
		pushBytes( payload );

	} else if ( mode === 'iso' ) {

		const ns = enc.encode( 'urn:iso:std:iso:ts:21496:-1\0' );
		const useCommon = isoParams.useCommonDenominator;
		const isoBuf = new ArrayBuffer( useCommon ? 5 + 32 : 5 + 56 );
		const dv = new DataView( isoBuf );
		dv.setUint16( 0, 0, false );
		dv.setUint16( 2, 0, false );
		const flags = ( isoParams.backward ? 0x4 : 0 ) | ( useCommon ? 0x8 : 0 );
		dv.setUint8( 4, flags );
		let o = 5;
		if ( useCommon ) {

			const D = isoParams.denom;
			dv.setUint32( o, D, false ); o += 4;
			dv.setUint32( o, Math.round( Math.pow( 2, isoParams.hdrCapacityMin ) * D ), false ); o += 4;
			dv.setUint32( o, Math.round( Math.pow( 2, isoParams.hdrCapacityMax ) * D ), false ); o += 4;
			dv.setInt32( o, Math.round( isoParams.gainMapMin * D ), false ); o += 4;
			dv.setInt32( o, Math.round( isoParams.gainMapMax * D ), false ); o += 4;
			dv.setUint32( o, Math.round( isoParams.gamma * D ), false ); o += 4;
			dv.setInt32( o, Math.round( ( isoParams.offsetSDR / 255.0 ) * D ), false ); o += 4;
			dv.setInt32( o, Math.round( ( isoParams.offsetHDR / 255.0 ) * D ), false );

		} else {

			const D = 10000;
			dv.setUint32( o, Math.round( Math.pow( 2, isoParams.hdrCapacityMin ) * D ), false ); o += 4;
			dv.setUint32( o, D, false ); o += 4;
			dv.setUint32( o, Math.round( Math.pow( 2, isoParams.hdrCapacityMax ) * D ), false ); o += 4;
			dv.setUint32( o, D, false ); o += 4;
			dv.setInt32( o, Math.round( isoParams.gainMapMin * D ), false ); o += 4;
			dv.setUint32( o, D, false ); o += 4;
			dv.setInt32( o, Math.round( isoParams.gainMapMax * D ), false ); o += 4;
			dv.setUint32( o, D, false ); o += 4;
			dv.setUint32( o, Math.round( isoParams.gamma * D ), false ); o += 4;
			dv.setUint32( o, D, false ); o += 4;
			dv.setInt32( o, Math.round( ( isoParams.offsetSDR / 255.0 ) * D ), false ); o += 4;
			dv.setUint32( o, D, false ); o += 4;
			dv.setInt32( o, Math.round( ( isoParams.offsetHDR / 255.0 ) * D ), false ); o += 4;
			dv.setUint32( o, D, false );

		}

		// Note: UltraHDRLoader checks section[2 + j] === isoNameSpace.charCodeAt(j),
		// where section starts at 0xFF 0xE2, so section[2..3] is length bytes!
		// Wait: in real JPEG APP2, bytes 0..1 are 0xFF 0xE2, 2..3 are length, 4.. are payload.
		// Check UltraHDRLoader line 213: section[ 2 + j ]! Wait - let's check both!
		// Actually for synthetic ISO test, placing length bytes 2..3 then checking how UltraHDRLoader reads it:
		// Line 157: section = bytes.subarray( offset, segmentEnd ) -> section[0]=0xff, section[1]=0xe2, section[2..3]=len!
		// Line 213 checks section[ 2 + j ] against 'urn:iso:...' which can only match if bytes 2..3 were 'ur' (0x7572)!
		// Let's keep that in mind and NOT use ISO segment length hack unless valid; we can test _parseISOMetadata directly!
		const segLen = ns.length + isoBuf.byteLength + 2;
		pushBytes( new Uint8Array( [ 0xff, 0xe2, ( segLen >> 8 ) & 0xff, segLen & 0xff ] ) );
		pushBytes( ns );
		pushBytes( new Uint8Array( isoBuf ) );

	}

	if ( includeMPF ) {

		// Build APP2 MPF segment: sectionData starts at offset+2 (length bytes), header at +2 is 0x4d504600 ("MPF\0")
		// endian at +6 is 0x49492a00 (LE), mpfBytesOffset = 60, total sectionData length >= 84
		const mpfPayload = new Uint8Array( 86 );
		const mpfView = new DataView( mpfPayload.buffer );
		const segLen = mpfPayload.length + 2;
		const mpfHeader = new Uint8Array( [ 0xff, 0xe2, ( segLen >> 8 ) & 0xff, segLen & 0xff ] );
		const primaryPayload = new Uint8Array( [ 0xff, 0xd8, 0x11, 0x22, 0x33, 0xff, 0xd9 ] );
		const gainmapPayload = new Uint8Array( [ 0xff, 0xd8, 0xaa, 0xbb, 0xcc, 0xdd, 0xff, 0xd9 ] );

		let beforeMpf = 0;
		for ( const p of parts ) beforeMpf += p.length;
		const sectionOffset = beforeMpf + 2;
		const primaryTotalSize = beforeMpf + mpfHeader.length + mpfPayload.length + primaryPayload.length;
		const gainmapAbsOffset = primaryTotalSize;
		const gainmapRelOffset = gainmapAbsOffset - sectionOffset - 6;

		// sectionData = subarray starting at byte 2 (the length field)
		// so byte 2 in sectionData = byte 0 in mpfPayload!
		mpfView.setUint32( 0, 0x4d504600, false ); // sectionData.getUint32(2, false)
		mpfView.setUint32( 4, 0x49492a00, false ); // sectionData.getUint32(6) -> LE
		mpfView.setUint32( 58, primaryTotalSize, true ); // sectionData offset 60
		mpfView.setUint32( 62, 0, true ); // sectionData offset 64
		mpfView.setUint32( 74, gainmapPayload.length, true ); // sectionData offset 76
		mpfView.setUint32( 78, gainmapRelOffset, true ); // sectionData offset 80

		pushBytes( mpfHeader );
		pushBytes( mpfPayload );
		pushBytes( primaryPayload );
		pushBytes( gainmapPayload );

	} else {

		pushBytes( new Uint8Array( [ 0xff, 0xd9 ] ) );

	}

	let totalLen = 0;
	for ( const p of parts ) totalLen += p.length;
	const out = new Uint8Array( totalLen );
	let pos = 0;
	for ( const p of parts ) {

		out.set( p, pos );
		pos += p.length;

	}

	return out.buffer;

}

async function runUltraHDRParse( buffer, dataType, sdrRGBA, sdrW, sdrH, gmRGBA, gmW, gmH ) {

	const shims = makeUltraHDRDOMShims( sdrRGBA, sdrW, sdrH, gmRGBA, gmW, gmH );
	try {

		const loader = new UltraHDRLoader();
		loader.setDataType( dataType );
		const result = await new Promise( ( resolve, reject ) => {

			try {

				loader.parse( buffer, ( texData ) => resolve( texData ) );

			} catch ( err ) {

				reject( err );

			}

		} );
		return {
			resultHash: fingerprintTextureResult( result ),
			blobs: shims.capturedBlobs
		};

	} finally {

		shims.restore();

	}

}

// ---------------------------------------------------------------------------
// HDR synthetic builders
// ---------------------------------------------------------------------------

function buildHDR( {
	w, h, rle = true,
	gamma = null, exposure = null, comments = [],
	pixels = null, truncateBytes = 0,
	badWidth = null, badScanlineHeader = false, badRunCount = null
} ) {

	let hdr = '#?RADIANCE\n';
	for ( const c of comments ) hdr += `# ${ c }\n`;
	if ( gamma !== null ) hdr += `GAMMA=${ gamma }\n`;
	if ( exposure !== null ) hdr += `EXPOSURE=${ exposure }\n`;
	hdr += 'FORMAT=32-bit_rle_rgbe\n\n';
	hdr += `-Y ${ h } +X ${ w }\n`;

	const headerBytes = new TextEncoder().encode( hdr );
	const px = pixels || new Uint8Array( w * h * 4 );
	if ( ! pixels ) {

		for ( let i = 0; i < w * h; i ++ ) {

			px[ i * 4 + 0 ] = ( i * 37 + 11 ) & 255;
			px[ i * 4 + 1 ] = ( i * 73 + 29 ) & 255;
			px[ i * 4 + 2 ] = ( i * 19 + 53 ) & 255;
			px[ i * 4 + 3 ] = ( i * 7 ) & 255; // covers all exponents including 0 and > 144 (clamped in half float)

		}

	}

	let bodyBytes;
	if ( ! rle ) {

		// Ensure first pixel doesn't accidentally look like an RLE marker (2, 2, <128)
		if ( w >= 8 && px[ 0 ] === 2 && px[ 1 ] === 2 && ( px[ 2 ] & 0x80 ) === 0 ) {

			px[ 0 ] = 3;

		}

		bodyBytes = px;

	} else {

		const chunks = [];
		for ( let y = 0; y < h; y ++ ) {

			const encW = ( y === 0 && badWidth !== null ) ? badWidth : w;
			if ( y === 1 && badScanlineHeader ) {

				chunks.push( 3, 3, ( encW >> 8 ) & 0xff, encW & 0xff );

			} else {

				chunks.push( 2, 2, ( encW >> 8 ) & 0xff, encW & 0xff );

			}

			for ( let c = 0; c < 4; c ++ ) {

				if ( y === 0 && c === 0 && badRunCount !== null ) {

					chunks.push( badRunCount );
					if ( badRunCount > 128 ) chunks.push( 42 );
					continue;

				}

				// Mix literal runs and RLE runs
				let x = 0;
				while ( x < w ) {

					const val = px[ ( y * w + x ) * 4 + c ];
					let run = 1;
					while ( x + run < w && run < 127 && px[ ( y * w + x + run ) * 4 + c ] === val ) run ++;
					if ( run >= 3 ) {

						chunks.push( 128 + run, val );
						x += run;

					} else {

						let lit = 1;
						while ( x + lit < w && lit < 128 ) {

							const vNext = px[ ( y * w + x + lit ) * 4 + c ];
							if ( x + lit + 2 < w && px[ ( y * w + x + lit + 1 ) * 4 + c ] === vNext && px[ ( y * w + x + lit + 2 ) * 4 + c ] === vNext ) break;
							lit ++;

						}

						chunks.push( lit );
						for ( let k = 0; k < lit; k ++ ) chunks.push( px[ ( y * w + x + k ) * 4 + c ] );
						x += lit;

					}

				}

			}

		}

		bodyBytes = new Uint8Array( chunks );

	}

	const totalLen = Math.max( 0, headerBytes.length + bodyBytes.length - truncateBytes );
	const out = new Uint8Array( totalLen );
	out.set( headerBytes.subarray( 0, Math.min( headerBytes.length, totalLen ) ), 0 );
	if ( totalLen > headerBytes.length ) {

		out.set( bodyBytes.subarray( 0, totalLen - headerBytes.length ), headerBytes.length );

	}

	return out.buffer;

}

// ---------------------------------------------------------------------------
// PLY binary synthetic builder
// ---------------------------------------------------------------------------

function writeScalar( dv, offset, type, value, le ) {

	switch ( type ) {

		case 'int8': case 'char': dv.setInt8( offset, value ); return 1;
		case 'uint8': case 'uchar': dv.setUint8( offset, value ); return 1;
		case 'int16': case 'short': dv.setInt16( offset, value, le ); return 2;
		case 'uint16': case 'ushort': dv.setUint16( offset, value, le ); return 2;
		case 'int32': case 'int': dv.setInt32( offset, value, le ); return 4;
		case 'uint32': case 'uint': dv.setUint32( offset, value, le ); return 4;
		case 'float32': case 'float': dv.setFloat32( offset, value, le ); return 4;
		case 'float64': case 'double': dv.setFloat64( offset, value, le ); return 8;

	}

}

function scalarSize( type ) {

	switch ( type ) {

		case 'int8': case 'char': case 'uint8': case 'uchar': return 1;
		case 'int16': case 'short': case 'uint16': case 'ushort': return 2;
		case 'int32': case 'int': case 'uint32': case 'uint': case 'float32': case 'float': return 4;
		case 'float64': case 'double': return 8;

	}

}

function buildBinaryPLY( { littleEndian = true, crlf = false, elements, truncateBytes = 0 } ) {

	const nl = crlf ? '\r\n' : '\n';
	const lines = [
		'ply',
		`format ${ littleEndian ? 'binary_little_endian' : 'binary_big_endian' } 1.0`,
		'comment synthetic test'
	];

	let bodySize = 0;
	for ( const el of elements ) {

		lines.push( `element ${ el.name } ${ el.rows.length }` );
		for ( const prop of el.properties ) {

			if ( prop.list ) {

				lines.push( `property list ${ prop.countType } ${ prop.itemType } ${ prop.name }` );

			} else {

				lines.push( `property ${ prop.type } ${ prop.name }` );

			}

		}

		for ( const row of el.rows ) {

			for ( let p = 0; p < el.properties.length; p ++ ) {

				const prop = el.properties[ p ];
				if ( prop.list ) {

					bodySize += scalarSize( prop.countType ) + row[ p ].length * scalarSize( prop.itemType );

				} else {

					bodySize += scalarSize( prop.type );

				}

			}

		}

	}

	lines.push( 'end_header' );
	const headerBytes = new TextEncoder().encode( lines.join( nl ) + nl );
	const fullBuf = new ArrayBuffer( headerBytes.length + bodySize );
	new Uint8Array( fullBuf ).set( headerBytes, 0 );
	const dv = new DataView( fullBuf, headerBytes.length );

	let off = 0;
	for ( const el of elements ) {

		for ( const row of el.rows ) {

			for ( let p = 0; p < el.properties.length; p ++ ) {

				const prop = el.properties[ p ];
				if ( prop.list ) {

					const arr = row[ p ];
					off += writeScalar( dv, off, prop.countType, arr.length, littleEndian );
					for ( let k = 0; k < arr.length; k ++ ) {

						off += writeScalar( dv, off, prop.itemType, arr[ k ], littleEndian );

					}

				} else {

					off += writeScalar( dv, off, prop.type, row[ p ], littleEndian );

				}

			}

		}

	}

	if ( truncateBytes > 0 ) {

		return fullBuf.slice( 0, fullBuf.byteLength - truncateBytes );

	}

	return fullBuf;

}

// ---------------------------------------------------------------------------
// TGA synthetic builder
// ---------------------------------------------------------------------------

function buildTGA( {
	idLength = 0,
	colormapType = 0,
	imageType = 2,
	colormapIndex = 0,
	colormapLength = 0,
	colormapSize = 0,
	width = 7,
	height = 5,
	pixelSize = 24,
	flags = 0x20,
	palette = null,
	rawPixels = null,
	rle = false
} ) {

	const bpp = pixelSize >> 3;
	const pxCount = width * height;
	const pixels = rawPixels || new Uint8Array( pxCount * bpp );

	if ( ! rawPixels ) {

		for ( let p = 0; p < pxCount; p ++ ) {

			// Create runs of repeated pixels every few pixels to exercise RLE + raw packets
			const grp = ( p % 5 < 3 ) ? ( p - ( p % 5 ) ) : p;
			for ( let b = 0; b < bpp; b ++ ) {

				if ( colormapType === 1 ) {

					pixels[ p ] = colormapIndex + ( ( grp * 3 + 1 ) % colormapLength );

				} else {

					pixels[ p * bpp + b ] = ( grp * 37 + b * 67 + 19 ) & 255;

				}

			}

		}

	}

	let body;
	if ( rle ) {

		const out = [];
		let p = 0;
		while ( p < pxCount ) {

			// Check for RLE run
			let run = 1;
			while ( p + run < pxCount && run < 128 ) {

				let same = true;
				for ( let b = 0; b < bpp; b ++ ) {

					if ( pixels[ ( p + run ) * bpp + b ] !== pixels[ p * bpp + b ] ) {

						same = false;
						break;

					}

				}

				if ( ! same ) break;
				run ++;

			}

			if ( run >= 2 ) {

				out.push( 0x80 | ( run - 1 ) );
				for ( let b = 0; b < bpp; b ++ ) out.push( pixels[ p * bpp + b ] );
				p += run;

			} else {

				let lit = 1;
				while ( p + lit < pxCount && lit < 128 ) {

					let nextSame = true;
					if ( p + lit + 1 < pxCount ) {

						for ( let b = 0; b < bpp; b ++ ) {

							if ( pixels[ ( p + lit + 1 ) * bpp + b ] !== pixels[ ( p + lit ) * bpp + b ] ) {

								nextSame = false;
								break;

							}

						}

					} else {

						nextSame = false;

					}

					if ( nextSame ) break;
					lit ++;

				}

				out.push( lit - 1 );
				for ( let k = 0; k < lit; k ++ ) {

					for ( let b = 0; b < bpp; b ++ ) out.push( pixels[ ( p + k ) * bpp + b ] );

				}

				p += lit;

			}

		}

		body = new Uint8Array( out );

	} else {

		body = pixels;

	}

	const palBytes = palette ? palette : new Uint8Array( colormapType ? colormapLength * ( colormapSize >> 3 ) : 0 );
	if ( ! palette && colormapType ) {

		for ( let i = 0; i < palBytes.length; i ++ ) palBytes[ i ] = ( i * 53 + 17 ) & 255;

	}

	const total = 18 + idLength + palBytes.length + body.length;
	const buf = new Uint8Array( total );
	buf[ 0 ] = idLength;
	buf[ 1 ] = colormapType;
	buf[ 2 ] = imageType;
	buf[ 3 ] = colormapIndex & 0xff;
	buf[ 4 ] = ( colormapIndex >> 8 ) & 0xff;
	buf[ 5 ] = colormapLength & 0xff;
	buf[ 6 ] = ( colormapLength >> 8 ) & 0xff;
	buf[ 7 ] = colormapSize;
	buf[ 12 ] = width & 0xff;
	buf[ 13 ] = ( width >> 8 ) & 0xff;
	buf[ 14 ] = height & 0xff;
	buf[ 15 ] = ( height >> 8 ) & 0xff;
	buf[ 16 ] = pixelSize;
	buf[ 17 ] = flags;

	let off = 18;
	for ( let i = 0; i < idLength; i ++ ) buf[ off ++ ] = 65 + ( i % 26 );
	buf.set( palBytes, off );
	off += palBytes.length;
	buf.set( body, off );

	return buf.buffer;

}

// ---------------------------------------------------------------------------
// Golden SHA-256 values recorded against the original untouched loaders
// ---------------------------------------------------------------------------

const GOLDENS = {
	'ultrahdr.sample.spruit_sunrise_4k.half': 'a0d724af7b74d71a6193fa692dbf241076071c6955aca8d5d4358226c35d1845',
	'ultrahdr.sample.spruit_sunrise_4k.float': '27eca6e1c1c759d18ce74f3f9fd7fc47137a022bda97122664459da0904cce58',
	'ultrahdr.sample.royal_esplanade_2k.half': '4d05fb5783101486dad3a74182ffaf3f6c9d225ac91382ec242880e21d7b2cd4',
	'ultrahdr.sample.royal_esplanade_2k.float': '64c368a04e87bf668e91e975e1edcda135dec0c80cdfb83432608f306a842566',
	'ultrahdr.synth.gamma1_allpairs.half': 'edc5ac57e253ebc0a6b66ac18f0dbaa5f8b2f84c292ef1704f35bd273e4f8325',
	'ultrahdr.synth.gamma1_allpairs.float': 'd529a6dccd41e1dbde7abe0d3a3875394b5b6a1d2c6cfc09d9f4efbaf41fc714',
	'ultrahdr.synth.gamma14_allpairs.half': '86dcd5cc5e2124771dd2e31a82848f76d4e54211b8bf433c3f6ee62890dd185b',
	'ultrahdr.synth.gamma14_allpairs.float': 'f4ff7ad4ded9424d5cc0ffd0748d2e0c9259f7c54a6bebd7e205bdc52d4c6ada',
	'ultrahdr.synth.gamma065_odd13x7.half': '7b310d9d8bb1765ebce52499cc6de5f83109a3e012d04f9e42e5bb1f01fe9886',
	'ultrahdr.synth.gamma065_odd13x7.float': '00594d156c3dc67dd463d074c04f1d1e83b10f7ed3bda33f104a0d8fd3fdbffd',
	'ultrahdr.synth.zero_boost_clamp.half': '19040a19d82e6cb86d36fa9289a5b07160a5dd18bf9988e06a62ab74c3c99578',
	'ultrahdr.synth.zero_boost_clamp.float': '9487f4554d9c0b5634ad136312992607a7c2a3e2e12f4fadfa251b84ca4f19c6',
	'ultrahdr.iso.common_true': '4ff1f833b559debe4ab82e739d69cf533dc979ff7fccc5079945e1b7d890c7a6',
	'ultrahdr.iso.common_false': '405a2a46622f7f0568aafeee9e101109f6cac121272e2d47bd3e71bd3aa9cb27',
	'hdr.sample.san_giuseppe_bridge_2k.half': '320660f28c513ca74e7050ef54d8874729ae27d88a1fca39dba59004d01c8fcb',
	'hdr.sample.san_giuseppe_bridge_2k.float': '22ff713321fb806df12e2649af90f35cee7e866871fcb7f4c0016bcd279f4346',
	'hdr.sample.spruit_sunrise_1k.half': '9d62522554c85fa7bb40a1e57da5321739b3244ee12a023f74a581511e146a69',
	'hdr.sample.spruit_sunrise_1k.float': '8a8426cdc67ba05450916dc1131ad4299a82ab46bb1ffa4279eb8fc7b65ab018',
	'hdr.sample.memorial.half': 'b43eec742c123cfaf2658e752df327b0f4f0873bae53facc94cef6a5cca3ec3c',
	'hdr.sample.memorial.float': '53f7a79b23ba24f767bfad4955b7d8bccbefd5f2c9c3f3936e91663f7862e04e',
	'hdr.synth.flat_small_5x3.half': 'd0a8e6692dafe7038a7b6c4c3b260e65d05e1b980993dfa8bb0184360978648a',
	'hdr.synth.flat_small_5x3.float': 'b6424bd0e809fa34231ecd96465f8a8fbbb3e8ba26d7ab4f88a9a47d90ab6437',
	'hdr.synth.flat_wide_11x7.half': 'db420dd5981bcdc2e9a0616177d3e860be76ba9963a9c01373a1a6d6e97e714f',
	'hdr.synth.flat_wide_11x7.float': '56269a2138842cf281f6c5ca03c13d3f8d3fa1c87684fc2ad25953f161b3190f',
	'hdr.synth.rle_odd_17x9_headers.half': 'b9807d7c2cc5eb35ca30bb055442ab781c2b302d4e34ae279e0626bc39e03f00',
	'hdr.synth.rle_odd_17x9_headers.float': '0fb26912e1264b96558ba9f58492e8d60feb8cf1fdb01cc9d7d597ab1d9cf6da',
	'hdr.synth.rle_all_exponents_16x16.half': '49801bd3b3fd7a1b7b7631eedc5562f282b04ade7d62ca169b25bdf117f990f4',
	'hdr.synth.rle_all_exponents_16x16.float': '639521c42760f6ea34759a3411c447c80517be9bc43a12914d275c86365d7d37',
	'hdr.synth.rle_truncated_mid.half': '1985fe779e4c6e28a6d88432cbe25c2268d2caacf6c25556dabfda57d8126ca3',
	'hdr.synth.rle_truncated_mid.float': '59157614d7ec1072f4001139a5ebdfa2d1ed207b26a8925951a72fefe7b9b489',
	'hdr.synth.flat_truncated.half': 'b0b2fddd48ecc95a7c901ab1b1f37e82bc4020c2a98feace71330dc002853185',
	'hdr.synth.flat_truncated.float': 'a7f402f560044975820ef509cf45e517e5f1afd77b740b612142fe837cee24b3',
	'ply.sample.Lucy100k': '4ec93705d9f34f42d7f9fd773e67da3ea9063a0f2087ccdf9153bcd1feef86d4',
	'ply.sample.dolphins_be': 'c77485117e244927de49b4d4de50db31e1a546e73ab04f9f87131c82821b0bfb',
	'ply.sample.dolphins_colored': '41def71ae4d4286ded49c91b380cc40a714d80ce552145b12778d47a6091d58e',
	'ply.synth.full_le': 'ae83b6f858b93d90584aacef718a98d83a9c89af9235b398df24f4ee3f95405f',
	'ply.synth.full_be': 'ae83b6f858b93d90584aacef718a98d83a9c89af9235b398df24f4ee3f95405f',
	'ply.synth.face_uv_color_f64': 'f2fa6eeb0537dce26419028e7d412ba60896ed997433949551d08d460ea2f28c',
	'ply.synth.mappings_custom': '5e9fc8f4fb9417f0f7d049ed7035dc7ba1d5cfacbb62634f3f8d5f3e744a9878',
	'ply.synth.uint32_index': 'e34a43d753e6a221dfb53580ae86a2805974b43bd6d221653576f8521efd2bae',
	'tga.sample.crate_color8': 'cd73f49b5d1de861975d86995c7aba8949cf639c51bb8daa6c8ec093c2ae3c2a',
	'tga.sample.crate_grey8': '17cb83239d80425b58a87eef741e090b145cf41c7b6d6ee585a07d743aadb164',
	'tga.sample.windmill_diffuse': '567fefdf6ac2ece3e59615f23f7651ac1952211978c0a3c2de037a082f7151f7',
	'tga.synth.idx8_raw.BL': '3c7c92362db16dc78744c705516971d8c09b4ead61255a91efbb70849190f4ee',
	'tga.synth.idx8_rle.BL': '3c7c92362db16dc78744c705516971d8c09b4ead61255a91efbb70849190f4ee',
	'tga.synth.rgb16_raw.BL': '84d7c6006bb7496269404b5071731f2b5f14a2734e1c781f8219ca18742164c7',
	'tga.synth.rgb16_rle.BL': '84d7c6006bb7496269404b5071731f2b5f14a2734e1c781f8219ca18742164c7',
	'tga.synth.rgb24_raw.BL': '80272805e9e365ae2e7bb52d6dd7fd525514e10a61b09b89e8e40818dac7ef4f',
	'tga.synth.rgb24_rle.BL': '80272805e9e365ae2e7bb52d6dd7fd525514e10a61b09b89e8e40818dac7ef4f',
	'tga.synth.rgb32_raw.BL': '5d28d6fd9d5cfb363a9b7ce3971b6f579a7f2d1965527ecd3d48f4cf238221c1',
	'tga.synth.rgb32_rle.BL': '5d28d6fd9d5cfb363a9b7ce3971b6f579a7f2d1965527ecd3d48f4cf238221c1',
	'tga.synth.grey8_raw.BL': 'b670192de041744c28d5d06f1f5e24e24101023165d3a9bf6231a1218e08d001',
	'tga.synth.grey8_rle.BL': 'b670192de041744c28d5d06f1f5e24e24101023165d3a9bf6231a1218e08d001',
	'tga.synth.grey16_raw.BL': '515b27968ba092b5725ef1f67aa21a9e3881bc1aa30a3eaaa4e961d576325eaa',
	'tga.synth.grey16_rle.BL': '515b27968ba092b5725ef1f67aa21a9e3881bc1aa30a3eaaa4e961d576325eaa',
	'tga.synth.idx8_raw.BR': '42261d9f7bd50c5420319266e9bef98737d337a1727ec0df608bc4d297622ad5',
	'tga.synth.idx8_rle.BR': '42261d9f7bd50c5420319266e9bef98737d337a1727ec0df608bc4d297622ad5',
	'tga.synth.rgb16_raw.BR': '41a62f2f3739916041e4f9ef9aee94c2495324fbfb785351936e289f2891cd40',
	'tga.synth.rgb16_rle.BR': '41a62f2f3739916041e4f9ef9aee94c2495324fbfb785351936e289f2891cd40',
	'tga.synth.rgb24_raw.BR': '2d0ef4cf2bbebb6e0d80f8033040d14a5bbc561deb0eed1d0a3d0d5c8558fe5b',
	'tga.synth.rgb24_rle.BR': '2d0ef4cf2bbebb6e0d80f8033040d14a5bbc561deb0eed1d0a3d0d5c8558fe5b',
	'tga.synth.rgb32_raw.BR': 'f477ffa36c8fea56c51da5c1baa5dabefafb5db01fdb7229c5d34f39cfb5b3f5',
	'tga.synth.rgb32_rle.BR': 'f477ffa36c8fea56c51da5c1baa5dabefafb5db01fdb7229c5d34f39cfb5b3f5',
	'tga.synth.grey8_raw.BR': '9e7787f989ec4cc820e377cdc47de315837bfcd00bce2847f700c2f8429e878d',
	'tga.synth.grey8_rle.BR': '9e7787f989ec4cc820e377cdc47de315837bfcd00bce2847f700c2f8429e878d',
	'tga.synth.grey16_raw.BR': '3798096c4f3efda14bdb080bd96665b0273d869279683e6e9b91c42b219bebe1',
	'tga.synth.grey16_rle.BR': '3798096c4f3efda14bdb080bd96665b0273d869279683e6e9b91c42b219bebe1',
	'tga.synth.idx8_raw.UL': '713948887b70b50d5952996b09e58255bf6708b561e8db9d12229f76ee38153e',
	'tga.synth.idx8_rle.UL': '713948887b70b50d5952996b09e58255bf6708b561e8db9d12229f76ee38153e',
	'tga.synth.rgb16_raw.UL': '6559845e4cc30afb8963302f9a318303bc7910132e4d34c285549286cb2cf2af',
	'tga.synth.rgb16_rle.UL': '6559845e4cc30afb8963302f9a318303bc7910132e4d34c285549286cb2cf2af',
	'tga.synth.rgb24_raw.UL': '62918bfc15ad9baa75bb82d650818528e8416195a52e25e445b67a1375b78e07',
	'tga.synth.rgb24_rle.UL': '62918bfc15ad9baa75bb82d650818528e8416195a52e25e445b67a1375b78e07',
	'tga.synth.rgb32_raw.UL': 'fde2a8eea120709ba4f6fa1921ee1288e38bbbf982e3c6b06ba16b1063e339b3',
	'tga.synth.rgb32_rle.UL': 'fde2a8eea120709ba4f6fa1921ee1288e38bbbf982e3c6b06ba16b1063e339b3',
	'tga.synth.grey8_raw.UL': '6904db9ec0d99d6d3235adf1edca7d891bfa6850e5556129641f64b4a408e0f8',
	'tga.synth.grey8_rle.UL': '6904db9ec0d99d6d3235adf1edca7d891bfa6850e5556129641f64b4a408e0f8',
	'tga.synth.grey16_raw.UL': '3c41d5a034f7f633b9e7952a166ab5d2ad11f282f130521b29f32e7cdc230b00',
	'tga.synth.grey16_rle.UL': '3c41d5a034f7f633b9e7952a166ab5d2ad11f282f130521b29f32e7cdc230b00',
	'tga.synth.idx8_raw.UR': '4f373fd4a8b2380f70f7aa47fc1cf06fd5c8f38b1be8ce5cbad76eb50035f9c7',
	'tga.synth.idx8_rle.UR': '4f373fd4a8b2380f70f7aa47fc1cf06fd5c8f38b1be8ce5cbad76eb50035f9c7',
	'tga.synth.rgb16_raw.UR': 'b585e42babf876e71d2fbdafb92672cc0155e87d3b2a052303ec0617c7df0a8f',
	'tga.synth.rgb16_rle.UR': 'b585e42babf876e71d2fbdafb92672cc0155e87d3b2a052303ec0617c7df0a8f',
	'tga.synth.rgb24_raw.UR': '94540a22f053f2c5d70d5a4dcefcc3f065f9447522a93cc8b389d2c02628f89c',
	'tga.synth.rgb24_rle.UR': '94540a22f053f2c5d70d5a4dcefcc3f065f9447522a93cc8b389d2c02628f89c',
	'tga.synth.rgb32_raw.UR': 'dfb3fb75e7d92db9844d90f96ce658474f583f97266b3b81bb6237bc0be69888',
	'tga.synth.rgb32_rle.UR': 'dfb3fb75e7d92db9844d90f96ce658474f583f97266b3b81bb6237bc0be69888',
	'tga.synth.grey8_raw.UR': 'ca060e5e7df88f54ed71ee43cf8522b785c7c41107a57e9e276b28f1b07c521c',
	'tga.synth.grey8_rle.UR': 'ca060e5e7df88f54ed71ee43cf8522b785c7c41107a57e9e276b28f1b07c521c',
	'tga.synth.grey16_raw.UR': '8af16a383aaad24a51f7a834cc2d9bf78424bbf30f17438daf11dfaf4da4269d',
	'tga.synth.grey16_rle.UR': '8af16a383aaad24a51f7a834cc2d9bf78424bbf30f17438daf11dfaf4da4269d',
	'fbx.sample.mixamo': 'cf3c78d52e46323e68739ff3204cc46a3ac2c2d61e63607d17ea86474ce72a96',
	'fbx.sample.mixamo_trimmed': 'cf3c78d52e46323e68739ff3204cc46a3ac2c2d61e63607d17ea86474ce72a96',
	'fbx.sample.samba_dancing': '04cfa87cd1d921e4c4e23b6860a113af3334dd7f44ae6c3d67c1385b6ba4909b',
	'fbx.sample.stanford_bunny': '520bf4ef8810e5e5fed11973dadea524fb42a50aa1d70502b82608bd16ba0702',
	'fbx.sample.ball_anims_asc': '132a8c42b1c19e928f9053506a4199e15d06635f6d6723f1b58837187ff45ce9'
};

function checkGolden( key, actual ) {

	assert.equal( actual, GOLDENS[ key ], `Golden mismatch for ${ key }` );

}

// ---------------------------------------------------------------------------
// 1. UltraHDRLoader
// ---------------------------------------------------------------------------

describe( 'UltraHDRLoader golden parity', () => {

	const grid = makeAllPairsGrid();

	it( 'matches golden hashes for repo UltraHDR sample files (HalfFloat & Float32)', async () => {

		for ( const [ name, rel ] of [
			[ 'spruit_sunrise_4k', 'examples/textures/equirectangular/spruit_sunrise_4k.hdr.jpg' ],
			[ 'royal_esplanade_2k', 'examples/textures/equirectangular/royal_esplanade_2k.hdr.jpg' ]
		] ) {

			const ab = readSampleBuffer( rel );
			for ( const [ typeName, dt ] of [[ 'half', HalfFloatType ], [ 'float', FloatType ]] ) {

				const res = await runUltraHDRParse( ab, dt, grid.sdr, grid.w, grid.h, grid.gm, grid.w, grid.h );
				checkGolden( `ultrahdr.sample.${ name }.${ typeName }`, sha256Json( res ) );

			}

		}

	} );

	it( 'matches golden hashes for synthetic gainmap edge cases (gamma!=1, negative min, clamps, odd sizes, ISO metadata)', async () => {

		const cases = [
			{
				id: 'gamma1_allpairs',
				w: grid.w, h: grid.h, sdr: grid.sdr, gm: grid.gm,
				attrs: {
					'hdrgm:Version': '1.0',
					'hdrgm:GainMapMin': '-1.5',
					'hdrgm:GainMapMax': '6.0',
					'hdrgm:Gamma': '1.0',
					'hdrgm:OffsetSDR': '0.015625',
					'hdrgm:OffsetHDR': '0.015625',
					'hdrgm:HDRCapacityMin': '0.0',
					'hdrgm:HDRCapacityMax': '6.0'
				}
			},
			{
				id: 'gamma14_allpairs',
				w: grid.w, h: grid.h, sdr: grid.sdr, gm: grid.gm,
				attrs: {
					'hdrgm:Version': '1.0',
					'hdrgm:GainMapMin': '-0.5',
					'hdrgm:GainMapMax': '12.0',
					'hdrgm:Gamma': '1.4',
					'hdrgm:OffsetSDR': '0.0',
					'hdrgm:OffsetHDR': '0.5',
					'hdrgm:HDRCapacityMin': '0.0',
					'hdrgm:HDRCapacityMax': '12.0'
				}
			},
			{
				id: 'gamma065_odd13x7',
				w: 13, h: 7, sdr: makeOddPatternRGBA( 13, 7, 1 ), gm: makeOddPatternRGBA( 13, 7, 2 ),
				attrs: {
					'hdrgm:Version': '1.0',
					'hdrgm:GainMapMin': '0.0',
					'hdrgm:GainMapMax': '4.5',
					'hdrgm:Gamma': '0.65',
					'hdrgm:OffsetSDR': '0.015625',
					'hdrgm:OffsetHDR': '0.015625',
					'hdrgm:HDRCapacityMin': '0.0',
					'hdrgm:HDRCapacityMax': '4.5'
				}
			},
			{
				id: 'zero_boost_clamp',
				w: 17, h: 9, sdr: makeOddPatternRGBA( 17, 9, 3 ), gm: makeOddPatternRGBA( 17, 9, 4 ),
				attrs: {
					'hdrgm:Version': '1.0',
					'hdrgm:GainMapMin': '0.0',
					'hdrgm:GainMapMax': '0.0',
					'hdrgm:Gamma': '1.0',
					'hdrgm:OffsetSDR': '0.0',
					'hdrgm:OffsetHDR': '2.0',
					'hdrgm:HDRCapacityMin': '0.0',
					'hdrgm:HDRCapacityMax': '2.0'
				}
			}
		];

		for ( const c of cases ) {

			const ab = buildSyntheticUltraHDR( { mode: 'xmp', xmpAttrs: c.attrs } );
			for ( const [ typeName, dt ] of [[ 'half', HalfFloatType ], [ 'float', FloatType ]] ) {

				const res = await runUltraHDRParse( ab, dt, c.sdr, c.w, c.h, c.gm, c.w, c.h );
				checkGolden( `ultrahdr.synth.${ c.id }.${ typeName }`, sha256Json( res ) );

			}

		}

		// Direct _parseISOMetadata check for both useCommonDenominator=true and false
		const loader = new UltraHDRLoader();
		for ( const useCommon of [ true, false ] ) {

			const isoBuf = new ArrayBuffer( useCommon ? 5 + 32 : 5 + 56 );
			const dv = new DataView( isoBuf );
			dv.setUint8( 4, ( useCommon ? 0x8 : 0 ) | 0x4 );
			let o = 5;
			if ( useCommon ) {

				const D = 1000;
				dv.setUint32( o, D, false ); o += 4;
				dv.setUint32( o, 1000, false ); o += 4;
				dv.setUint32( o, 8000, false ); o += 4;
				dv.setInt32( o, - 500, false ); o += 4;
				dv.setInt32( o, 4500, false ); o += 4;
				dv.setUint32( o, 1200, false ); o += 4;
				dv.setInt32( o, 16, false ); o += 4;
				dv.setInt32( o, 32, false );

			} else {

				dv.setUint32( o, 1, false ); o += 4; dv.setUint32( o, 1, false ); o += 4;
				dv.setUint32( o, 8, false ); o += 4; dv.setUint32( o, 1, false ); o += 4;
				dv.setInt32( o, - 1, false ); o += 4; dv.setUint32( o, 2, false ); o += 4;
				dv.setInt32( o, 9, false ); o += 4; dv.setUint32( o, 2, false ); o += 4;
				dv.setUint32( o, 6, false ); o += 4; dv.setUint32( o, 5, false ); o += 4;
				dv.setInt32( o, 1, false ); o += 4; dv.setUint32( o, 64, false ); o += 4;
				dv.setInt32( o, 2, false ); o += 4; dv.setUint32( o, 64, false );

			}

			const meta = {};
			loader._parseISOMetadata( new Uint8Array( isoBuf ), meta );
			checkGolden( `ultrahdr.iso.common_${ useCommon }`, sha256Json( meta ) );

		}

	} );

	it( 'throws exact errors on malformed UltraHDR files', async () => {

		const shims = makeUltraHDRDOMShims(
			makeOddPatternRGBA( 8, 4, 1 ), 8, 4,
			makeOddPatternRGBA( 4, 4, 2 ), 4, 4
		);
		try {

			const loader = new UltraHDRLoader();
			assert.throws(
				() => loader.parse( new Uint8Array( [ 0xff, 0xd8, 0xff, 0xd9 ] ).buffer, () => {} ),
				{ message: 'THREE.UltraHDRLoader: Not a valid UltraHDR image' }
			);

			const noMpf = buildSyntheticUltraHDR( {
				mode: 'xmp',
				xmpAttrs: { 'hdrgm:Version': '1.0' },
				includeMPF: false
			} );
			assert.throws(
				() => loader.parse( noMpf, () => {} ),
				{ message: 'THREE.UltraHDRLoader: Could not parse UltraHDR images' }
			);

			const errMsg = await new Promise( ( resolve ) => {

				loader._applyGainmapToSDR(
					{
						gainMapMin: 0, gainMapMax: 1, gamma: 1,
						offsetSDR: 0, offsetHDR: 0, hdrCapacityMin: 0, hdrCapacityMax: 1
					},
					new Uint8Array( [ 1 ] ),
					new Uint8Array( [ 2 ] ),
					() => resolve( null ),
					( err ) => resolve( String( err ) )
				);

			} );
			assert.equal( errMsg, 'THREE.UltraHDRLoader Error: Aspect ratio mismatch between SDR and Gainmap images' );

		} finally {

			shims.restore();

		}

	} );

} );

// ---------------------------------------------------------------------------
// 2. HDRLoader
// ---------------------------------------------------------------------------

describe( 'HDRLoader golden parity', () => {

	it( 'matches golden hashes for repo HDR sample files (HalfFloat & Float32)', () => {

		const files = [
			[ 'san_giuseppe_bridge_2k', 'examples/textures/equirectangular/san_giuseppe_bridge_2k.hdr' ],
			[ 'spruit_sunrise_1k', 'examples/textures/equirectangular/spruit_sunrise_1k.hdr' ],
			[ 'memorial', 'examples/textures/memorial.hdr' ]
		];

		for ( const [ name, rel ] of files ) {

			const ab = readSampleBuffer( rel );
			for ( const [ typeName, dt ] of [[ 'half', HalfFloatType ], [ 'float', FloatType ]] ) {

				const loader = new HDRLoader().setDataType( dt );
				const res = loader.parse( ab );
				checkGolden( `hdr.sample.${ name }.${ typeName }`, fingerprintTextureResult( res ) );

			}

		}

	} );

	it( 'matches golden hashes for synthetic HDR edge cases (non-RLE, gamma/exposure, odd sizes, all exponents, truncated)', () => {

		// Build a 16x16 RLE image that hits all 256 exponents with various mantissas (including overflow > 65504)
		const allExpPx = new Uint8Array( 16 * 16 * 4 );
		for ( let e = 0; e < 256; e ++ ) {

			allExpPx[ e * 4 + 0 ] = e;
			allExpPx[ e * 4 + 1 ] = 255 - e;
			allExpPx[ e * 4 + 2 ] = ( e * 13 ) & 255;
			allExpPx[ e * 4 + 3 ] = e;

		}

		const cases = [
			[ 'flat_small_5x3', buildHDR( { w: 5, h: 3, rle: false, gamma: 2.2, exposure: 0.5, comments: [ 'small flat' ] } ) ],
			[ 'flat_wide_11x7', buildHDR( { w: 11, h: 7, rle: false, gamma: 1.8, exposure: 2.5 } ) ],
			[ 'rle_odd_17x9_headers', buildHDR( { w: 17, h: 9, rle: true, gamma: 2.2, exposure: 0.25, comments: [ 'c1', 'c2' ] } ) ],
			[ 'rle_all_exponents_16x16', buildHDR( { w: 16, h: 16, rle: true, pixels: allExpPx } ) ],
			[ 'rle_truncated_mid', buildHDR( { w: 17, h: 9, rle: true, truncateBytes: 80 } ) ],
			[ 'flat_truncated', buildHDR( { w: 11, h: 7, rle: false, truncateBytes: 15 } ) ]
		];

		for ( const [ id, ab ] of cases ) {

			for ( const [ typeName, dt ] of [[ 'half', HalfFloatType ], [ 'float', FloatType ]] ) {

				const loader = new HDRLoader().setDataType( dt );
				const res = loader.parse( ab );
				checkGolden( `hdr.synth.${ id }.${ typeName }`, fingerprintTextureResult( res ) );

			}

		}

	} );

	it( 'throws exact errors on malformed HDR files', () => {

		const loader = new HDRLoader();
		const enc = ( s ) => new TextEncoder().encode( s ).buffer;

		assert.throws( () => loader.parse( new ArrayBuffer( 0 ) ), { message: 'THREE.HDRLoader: Read Error: no header found' } );
		assert.throws( () => loader.parse( enc( 'BADHEADER\n' ) ), { message: 'THREE.HDRLoader: Bad File Format: bad initial token' } );
		assert.throws( () => loader.parse( enc( '#?RADIANCE\n-Y 2 +X 2\n' ) ), { message: 'THREE.HDRLoader: Bad File Format: missing format specifier' } );
		assert.throws( () => loader.parse( enc( '#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n' ) ), { message: 'THREE.HDRLoader: Bad File Format: missing image size specifier' } );
		assert.throws( () => loader.parse( buildHDR( { w: 16, h: 2, rle: true, badWidth: 15 } ) ), { message: 'THREE.HDRLoader: Bad File Format: wrong scanline width' } );
		assert.throws( () => loader.parse( buildHDR( { w: 16, h: 2, rle: true, badScanlineHeader: true } ) ), { message: 'THREE.HDRLoader: Bad File Format: bad rgbe scanline format' } );
		assert.throws( () => loader.parse( buildHDR( { w: 16, h: 2, rle: true, badRunCount: 0 } ) ), { message: 'THREE.HDRLoader: Bad File Format: bad scanline data' } );
		assert.throws( () => loader.parse( buildHDR( { w: 16, h: 2, rle: true, badRunCount: 128 + 100 } ) ), { message: 'THREE.HDRLoader: Bad File Format: bad scanline data' } );

		// Truncated right before 2nd scanline header (< 4 bytes remaining)
		const twoLines = new Uint8Array( buildHDR( { w: 16, h: 2, rle: true } ) );
		// Find header end + first scanline + 2 bytes of second scanline header
		const hdrStr = new TextDecoder().decode( twoLines.subarray( 0, 128 ) );
		const bodyStart = hdrStr.indexOf( '+X 16\n' ) + '+X 16\n'.length;
		// Build exact 1 scanline + 2 stray bytes
		const oneLine = new Uint8Array( buildHDR( { w: 16, h: 1, rle: true } ) );
		const oneBody = oneLine.subarray( bodyStart );
		const truncHdr = new TextEncoder().encode( '#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 2 +X 16\n' );
		const truncBuf = new Uint8Array( truncHdr.length + oneBody.length + 2 );
		truncBuf.set( truncHdr, 0 );
		truncBuf.set( oneBody, truncHdr.length );
		truncBuf[ truncHdr.length + oneBody.length ] = 2;
		truncBuf[ truncHdr.length + oneBody.length + 1 ] = 2;
		assert.throws( () => loader.parse( truncBuf.buffer ), { message: 'THREE.HDRLoader: Read Error: ' } );

		const badTypeLoader = new HDRLoader().setDataType( 9999 );
		assert.throws(
			() => badTypeLoader.parse( buildHDR( { w: 5, h: 3, rle: false } ) ),
			{ message: 'THREE.HDRLoader: Unsupported type: 9999' }
		);

	} );

	it( 'gives the same picture or the same error with and without WASM for cut off and damaged files', () => {

		const whole = new Uint8Array( buildHDR( { w: 19, h: 4, rle: true } ) );
		const start = new TextDecoder().decode( whole ).indexOf( '+X 19\n' ) + 6;
		let pictures = 0, errors = 0;

		const read = ( file, type, enabled ) => {

			setRustyWasmEnabled( enabled );

			try {

				return new HDRLoader().setDataType( type ).parse( file.slice().buffer ).data;

			} catch ( error ) {

				return error.message;

			} finally {

				setRustyWasmEnabled( true );

			}

		};

		for ( let i = start; i < whole.length; i ++ ) {

			const damaged = whole.slice();
			damaged[ i ] ^= 1 + i * 37 % 255;

			for ( const file of [ whole.subarray( 0, i ), damaged ] ) {

				for ( const type of [ HalfFloatType, FloatType ] ) {

					const expected = read( file, type, false );
					assert.deepEqual( read( file, type, true ), expected );
					if ( typeof expected === 'string' ) errors ++; else pictures ++;

				}

			}

		}

		assert.ok( pictures > 0 && errors > 0, `${ pictures } pictures, ${ errors } errors` );

	} );

} );

// ---------------------------------------------------------------------------
// 3. PLYLoader
// ---------------------------------------------------------------------------

describe( 'PLYLoader golden parity', () => {

	it( 'matches golden hashes for repo PLY sample files', () => {

		const loader = new PLYLoader();
		for ( const [ name, rel ] of [
			[ 'Lucy100k', 'examples/models/ply/binary/Lucy100k.ply' ],
			[ 'dolphins_be', 'examples/models/ply/binary/dolphins_be.ply' ],
			[ 'dolphins_colored', 'examples/models/ply/ascii/dolphins_colored.ply' ]
		] ) {

			const geo = loader.parse( readSampleBuffer( rel ) );
			checkGolden( `ply.sample.${ name }`, sha256Json( fingerprintGeometry( geo ) ) );

		}

	} );

	it( 'matches golden hashes for synthetic binary PLY edge cases (BE/LE, quads, colors, texcoord, custom props, >65535 verts, CRLF)', () => {

		// 1. LE & BE with normals, UVs, uchar vertex colors, extra unused property, mixed tris/quads/pentagons
		for ( const [ tag, le, crlf ] of [[ 'le', true, false ], [ 'be', false, true ]] ) {

			const ab = buildBinaryPLY( {
				littleEndian: le,
				crlf,
				elements: [
					{
						name: 'vertex',
						properties: [
							{ name: 'x', type: 'float32' },
							{ name: 'unused_tag', type: 'int16' },
							{ name: 'y', type: 'float32' },
							{ name: 'z', type: 'float32' },
							{ name: 'nx', type: 'float32' },
							{ name: 'ny', type: 'float32' },
							{ name: 'nz', type: 'float32' },
							{ name: 's', type: 'float32' },
							{ name: 't', type: 'float32' },
							{ name: 'red', type: 'uchar' },
							{ name: 'green', type: 'uchar' },
							{ name: 'blue', type: 'uchar' }
						],
						rows: Array.from( { length: 7 }, ( _, i ) => [
							i * 0.5 - 1.0, i * 10, Math.sin( i ), Math.cos( i ),
							0, 1, 0, i / 6, 1 - i / 6,
							( i * 41 ) & 255, ( i * 83 ) & 255, ( i * 127 ) & 255
						] )
					},
					{
						name: 'face',
						properties: [
							{ name: 'vertex_indices', list: true, countType: 'uchar', itemType: 'int32' }
						],
						rows: [
							[[ 0, 1, 2 ]],
							[[ 0, 2, 3, 4 ]],
							[[ 1, 2, 3, 4, 5 ]], // pentagon ignored
							[[ 3, 4, 5, 6 ]]
						]
					}
				]
			} );

			const geo = new PLYLoader().parse( ab );
			checkGolden( `ply.synth.full_${ tag }`, sha256Json( fingerprintGeometry( geo ) ) );

		}

		// 2. Face colors (ushort) + face texcoord (float32) + vertex_index (not vertex_indices) on tris & quads
		{

			const ab = buildBinaryPLY( {
				littleEndian: true,
				elements: [
					{
						name: 'vertex',
						properties: [
							{ name: 'px', type: 'float64' },
							{ name: 'py', type: 'float64' },
							{ name: 'pz', type: 'float64' }
						],
						rows: [
							[ 0, 0, 0 ], [ 1, 0, 0 ], [ 1, 1, 0 ], [ 0, 1, 0 ], [ 0.5, 0.5, 1 ]
						]
					},
					{
						name: 'face',
						properties: [
							{ name: 'vertex_index', list: true, countType: 'uint16', itemType: 'uint16' },
							{ name: 'texcoord', list: true, countType: 'uchar', itemType: 'float32' },
							{ name: 'red', type: 'ushort' },
							{ name: 'green', type: 'ushort' },
							{ name: 'blue', type: 'ushort' }
						],
						rows: [
							[[ 0, 1, 2, 3 ], [ 0, 0, 1, 0, 1, 1, 0, 1 ], 65535, 32768, 1000 ],
							[[ 0, 1, 4 ], [ 0, 0, 1, 0, 0.5, 1 ], 12345, 54321, 9999 ]
						]
					}
				]
			} );

			const geo = new PLYLoader().parse( ab );
			checkGolden( 'ply.synth.face_uv_color_f64', sha256Json( fingerprintGeometry( geo ) ) );

		}

		// 3. Float vertex colors + setPropertyNameMapping + setCustomPropertyNameMapping (uniform & mixed types)
		{

			const ab = buildBinaryPLY( {
				littleEndian: true,
				elements: [
					{
						name: 'vertex',
						properties: [
							{ name: 'x', type: 'float' },
							{ name: 'y', type: 'float' },
							{ name: 'z', type: 'float' },
							{ name: 'my_r', type: 'float' },
							{ name: 'my_g', type: 'float' },
							{ name: 'my_b', type: 'float' },
							{ name: 'ca', type: 'int8' },
							{ name: 'cb', type: 'int8' },
							{ name: 'mx_a', type: 'uint16' },
							{ name: 'mx_b', type: 'float32' }
						],
						rows: [
							[ 0, 0, 0, 0.2, 0.4, 0.8, - 5, 10, 300, 1.25 ],
							[ 1, 0, 0, 0.5, 0.1, 0.9, 12, - 3, 400, 2.5 ],
							[ 0, 1, 0, 1.0, 0.7, 0.0, 0, 127, 500, - 3.75 ]
						]
					},
					{
						name: 'face',
						properties: [
							{ name: 'vertex_indices', list: true, countType: 'uint32', itemType: 'uint32' }
						],
						rows: [[[ 0, 1, 2 ]]]
					}
				]
			} );

			const loader = new PLYLoader();
			loader.setPropertyNameMapping( { my_r: 'red', my_g: 'green', my_b: 'blue' } );
			loader.setCustomPropertyNameMapping( {
				customPair: [ 'ca', 'cb' ],
				customMixed: [ 'mx_a', 'mx_b' ]
			} );
			const geo = loader.parse( ab );
			checkGolden( 'ply.synth.mappings_custom', sha256Json( fingerprintGeometry( geo ) ) );

		}

		// 4. >= 65535 vertices triggering Uint32BufferAttribute index (vs < 65535 Uint16BufferAttribute)
		{

			const vCount = 65540;
			const header = `ply\nformat binary_little_endian 1.0\nelement vertex ${ vCount }\nproperty float x\nproperty float y\nproperty float z\nelement face 2\nproperty list uchar int vertex_indices\nend_header\n`;
			const hBytes = new TextEncoder().encode( header );
			const ab = new ArrayBuffer( hBytes.length + vCount * 12 + 2 * 13 );
			new Uint8Array( ab ).set( hBytes, 0 );
			const dv = new DataView( ab, hBytes.length );
			let off = 0;
			for ( let i = 0; i < vCount; i ++ ) {

				dv.setFloat32( off, i * 0.001, true ); off += 4;
				dv.setFloat32( off, ( i & 7 ) * 0.1, true ); off += 4;
				dv.setFloat32( off, 0, true ); off += 4;

			}

			// Face 0: 0, 1, 2; Face 1: 65535, 65536, 65537
			dv.setUint8( off ++, 3 ); dv.setInt32( off, 0, true ); off += 4; dv.setInt32( off, 1, true ); off += 4; dv.setInt32( off, 2, true ); off += 4;
			dv.setUint8( off ++, 3 ); dv.setInt32( off, 65535, true ); off += 4; dv.setInt32( off, 65536, true ); off += 4; dv.setInt32( off, 65537, true );

			const geo = new PLYLoader().parse( ab );
			checkGolden( 'ply.synth.uint32_index', sha256Json( fingerprintGeometry( geo ) ) );

		}

	} );

	it( 'throws exact error on truncated binary PLY file', () => {

		const trunc = buildBinaryPLY( {
			littleEndian: true,
			elements: [
				{
					name: 'vertex',
					properties: [ { name: 'x', type: 'float' }, { name: 'y', type: 'float' }, { name: 'z', type: 'float' } ],
					rows: [[ 1, 2, 3 ], [ 4, 5, 6 ], [ 7, 8, 9 ]]
				}
			],
			truncateBytes: 5
		} );

		assert.throws( () => new PLYLoader().parse( trunc ), RangeError );

	} );

} );

// ---------------------------------------------------------------------------
// 4. TGALoader
// ---------------------------------------------------------------------------

describe( 'TGALoader golden parity', () => {

	it( 'matches golden hashes for repo TGA sample files', () => {

		const loader = new TGALoader();
		for ( const [ name, rel ] of [
			[ 'crate_color8', 'examples/textures/crate_color8.tga' ],
			[ 'crate_grey8', 'examples/textures/crate_grey8.tga' ],
			[ 'windmill_diffuse', 'manual/examples/resources/models/windmill_2/windmill_diffuse.tga' ]
		] ) {

			const res = loader.parse( readSampleBuffer( rel ) );
			checkGolden( `tga.sample.${ name }`, fingerprintTextureResult( res ) );

		}

	} );

	it( 'matches golden hashes for every TGA origin, bit depth, image type, RLE/raw, colormap_index, and odd size', () => {

		const loader = new TGALoader();
		const origins = [
			[ 'BL', 0x00 ],
			[ 'BR', 0x10 ],
			[ 'UL', 0x20 ],
			[ 'UR', 0x30 ]
		];

		const formats = [
			{ id: 'idx8_raw', imageType: 1, colormapType: 1, colormapIndex: 5, colormapLength: 32, colormapSize: 24, pixelSize: 8, rle: false },
			{ id: 'idx8_rle', imageType: 9, colormapType: 1, colormapIndex: 5, colormapLength: 32, colormapSize: 24, pixelSize: 8, rle: true },
			{ id: 'rgb16_raw', imageType: 2, pixelSize: 16, rle: false },
			{ id: 'rgb16_rle', imageType: 10, pixelSize: 16, rle: true },
			{ id: 'rgb24_raw', imageType: 2, pixelSize: 24, rle: false },
			{ id: 'rgb24_rle', imageType: 10, pixelSize: 24, rle: true },
			{ id: 'rgb32_raw', imageType: 2, pixelSize: 32, rle: false },
			{ id: 'rgb32_rle', imageType: 10, pixelSize: 32, rle: true },
			{ id: 'grey8_raw', imageType: 3, pixelSize: 8, rle: false },
			{ id: 'grey8_rle', imageType: 11, pixelSize: 8, rle: true },
			{ id: 'grey16_raw', imageType: 3, pixelSize: 16, rle: false },
			{ id: 'grey16_rle', imageType: 11, pixelSize: 16, rle: true }
		];

		for ( const [ origName, origFlag ] of origins ) {

			for ( const fmt of formats ) {

				const ab = buildTGA( {
					...fmt,
					idLength: 7,
					width: 7,
					height: 5,
					flags: origFlag
				} );
				const res = loader.parse( ab );
				checkGolden( `tga.synth.${ fmt.id }.${ origName }`, fingerprintTextureResult( res ) );

			}

		}

	} );

	it( 'throws exact errors on malformed TGA files', () => {

		const loader = new TGALoader();

		// Type 0: no data
		assert.throws(
			() => loader.parse( buildTGA( { imageType: 0, width: 4, height: 4, pixelSize: 24 } ) ),
			{ message: 'THREE.TGALoader: No data.' }
		);
		// Invalid type
		assert.throws(
			() => loader.parse( buildTGA( { imageType: 99, width: 4, height: 4, pixelSize: 24 } ) ),
			{ message: 'THREE.TGALoader: Invalid type 99' }
		);
		// Invalid colormap for indexed
		assert.throws(
			() => loader.parse( buildTGA( { imageType: 1, colormapType: 0, width: 4, height: 4, pixelSize: 8 } ) ),
			{ message: 'THREE.TGALoader: Invalid type colormap data for indexed type.' }
		);
		// Invalid colormap for RGB
		assert.throws(
			() => loader.parse( buildTGA( { imageType: 2, colormapType: 1, colormapLength: 16, colormapSize: 24, width: 4, height: 4, pixelSize: 24 } ) ),
			{ message: 'THREE.TGALoader: Invalid type colormap data for colormap type.' }
		);
		// Invalid dimensions
		assert.throws(
			() => loader.parse( buildTGA( { imageType: 2, width: 0, height: 4, pixelSize: 24 } ) ),
			{ message: 'THREE.TGALoader: Invalid image size.' }
		);
		// Invalid pixel size
		assert.throws(
			() => loader.parse( buildTGA( { imageType: 2, width: 4, height: 4, pixelSize: 12 } ) ),
			{ message: 'THREE.TGALoader: Invalid pixel size 12' }
		);
		// Unsupported grey pixel size (24-bit grey)
		assert.throws(
			() => loader.parse( buildTGA( { imageType: 3, width: 4, height: 4, pixelSize: 24 } ) ),
			{ message: 'THREE.TGALoader: Format not supported.' }
		);
		// Truncated ArrayBuffer (< 18 bytes): preserve exact original behavior
		assert.throws(
			() => loader.parse( new ArrayBuffer( 4 ) ),
			{ message: 'THREE.TGALoader: No data.' }
		);
		assert.throws(
			() => loader.parse( new ArrayBuffer( 2 ) ),
			{ message: 'THREE.TGALoader: Invalid type undefined' }
		);

	} );

} );

// ---------------------------------------------------------------------------
// 5. FBXLoader
// ---------------------------------------------------------------------------

describe( 'FBXLoader golden parity', () => {

	it( 'matches golden hashes for repo FBX sample files', () => {

		const origWarn = console.warn;
		const origErr = console.error;
		const files = [
			[ 'mixamo', 'examples/models/fbx/mixamo.fbx', false ],
			[ 'mixamo_trimmed', 'examples/models/fbx/mixamo.fbx', true ],
			[ 'samba_dancing', 'examples/models/fbx/Samba Dancing.fbx', false ],
			[ 'stanford_bunny', 'examples/models/fbx/stanford-bunny.fbx', false ],
			[ 'ball_anims_asc', 'examples/models/fbx/ball_anims_asc_2018.fbx', false ]
		];

		for ( const [ name, rel, trim ] of files ) {

			const ab = readSampleBuffer( rel );
			const loader = new FBXLoader();
			loader.trimAnimationClips = trim;
			console.warn = () => {};

			console.error = () => {};

			let group;
			try {

				group = loader.parse( ab, '' );

			} finally {

				console.warn = origWarn;
				console.error = origErr;

			}

			checkGolden( `fbx.sample.${ name }`, fingerprintFBXScene( group ) );

		}

	} );

	it( 'throws exact errors on malformed FBX files', () => {

		const loader = new FBXLoader();
		assert.throws(
			() => loader.parse( new TextEncoder().encode( 'K_invalid_fbx' ).buffer, '' ),
			{ message: 'THREE.FBXLoader: Unknown format.' }
		);
		assert.throws(
			() => loader.parse( new TextEncoder().encode( 'not an fbx file' ).buffer, '' ),
			{ message: 'THREE.FBXLoader: Cannot find the version number for the file given.' }
		);
		assert.throws(
			() => loader.parse( new TextEncoder().encode( '; FBX 6.1.0 project file\nFBXHeaderExtension:  {\n\tFBXVersion: 6100\n}\n' ).buffer, '' ),
			{ message: 'THREE.FBXLoader: FBX version not supported, FileVersion: 6100' }
		);

		// Binary FBX with version < 6400
		const bin = new Uint8Array( 64 );
		bin.set( new TextEncoder().encode( 'Kaydara FBX Binary  \0' ), 0 );
		new DataView( bin.buffer ).setUint32( 23, 6100, true );
		assert.throws(
			() => loader.parse( bin.buffer, '' ),
			{ message: 'THREE.FBXLoader: FBX version not supported, FileVersion: 6100' }
		);

	} );

} );

describe( 'IESLoader golden parity', () => {

	it( 'matches golden hashes for the sample lamps in all texture types', () => {

		const golden = {
			'007cfb11e343e2f42e3b476be4ab684e.ies': '88da91c00ee19d0558c23e45d1fc2c4f3cb831dbb0bb45ca7a2e58bcf63effe1',
			'02a7562c650498ebb301153dbbf59207.ies': '3d55cb17418cd5455fde00fd113359c8cf175fc80fd2f9d6b79d4e57dde6a387',
			'06b4cfdc8805709e767b5e2e904be8ad.ies': '7ce3ce2ea52b115926440d281d7e85d27e43d893e71432ebbe25fb07ac93730f',
			'1a936937a49c63374e6d4fbed9252b29.ies': 'bfb796c962063e76a39a3b7b1d45fd07dcc29d34f02c9d9d19ee625cf314c7f3'
		};

		for ( const file in golden ) {

			const text = fs.readFileSync( path.join( ROOT, 'examples/ies', file ), 'utf8' );
			const hash = crypto.createHash( 'sha256' );

			for ( const type of [ HalfFloatType, FloatType, UnsignedByteType ] ) {

				const loader = new IESLoader();
				loader.type = type;
				const { data } = loader.parse( text ).image;
				hash.update( new Uint8Array( data.buffer, data.byteOffset, data.byteLength ) );

			}

			assert.equal( hash.digest( 'hex' ), golden[ file ], file );

		}

	} );

} );
