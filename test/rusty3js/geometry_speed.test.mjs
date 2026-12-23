import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import * as THREE from 'three';
import { DecalGeometry } from 'three/addons/geometries/DecalGeometry.js';
import * as BufferGeometryUtils from 'three/addons/utils/BufferGeometryUtils.js';
import * as GeometryCompressionUtils from 'three/addons/utils/GeometryCompressionUtils.js';
import { LoftGeometry } from 'three/addons/geometries/LoftGeometry.js';
import { TessellateModifier } from 'three/addons/modifiers/TessellateModifier.js';
import { MeshSurfaceSampler } from 'three/addons/math/MeshSurfaceSampler.js';

function mulberry32( seed ) {

	let a = seed >>> 0;

	return function () {

		a |= 0;
		a = ( a + 0x6D2B79F5 ) | 0;
		let t = Math.imul( a ^ ( a >>> 15 ), 1 | a );
		t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t;
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

}

class CustomOffsetBufferAttribute extends THREE.BufferAttribute {

	constructor( array, itemSize, offset = 0.25 ) {

		super( array, itemSize, false );
		this.customOffset = offset;

	}

	getX( index ) {

		return this.array[ index * this.itemSize ] + this.customOffset;

	}

	getY( index ) {

		return this.array[ index * this.itemSize + 1 ] - this.customOffset;

	}

	getZ( index ) {

		return this.array[ index * this.itemSize + 2 ] + this.customOffset * 0.5;

	}

	getW( index ) {

		return this.array[ index * this.itemSize + 3 ] - this.customOffset * 0.5;

	}

	getComponent( index, component ) {

		return this.array[ index * this.itemSize + component ] + ( component % 2 === 0 ? this.customOffset : - this.customOffset );

	}

}

class CustomIndexAttribute extends THREE.BufferAttribute {

	constructor( array ) {

		super( array, 1, false );

	}

	getX( index ) {

		return this.array[ this.count - 1 - index ];

	}

}

function updateHashFloat64( hash, value ) {

	const buf = Buffer.allocUnsafe( 8 );
	buf.writeDoubleLE( Number.isNaN( value ) ? NaN : value, 0 );
	hash.update( buf );

}

function hashTypedArray( hash, arr ) {

	hash.update( `TA:${ arr.constructor.name }:${ arr.length }:${ arr.byteLength };` );
	hash.update( new Uint8Array( arr.buffer, arr.byteOffset, arr.byteLength ) );

}

function hashAttribute( hash, attr ) {

	if ( attr === null ) {

		hash.update( 'ATTR:null;' );
		return;

	}

	if ( attr === undefined ) {

		hash.update( 'ATTR:undefined;' );
		return;

	}

	hash.update( `ATTR:${ attr.constructor.name }:${ attr.itemSize }:${ attr.count }:${ attr.normalized }:${ attr.gpuType }:${ attr.isPacked }:${ attr.packingMethod }:${ attr.bytes };` );

	if ( attr.isInterleavedBufferAttribute ) {

		hash.update( `IBA:${ attr.offset }:${ attr.data.stride }:${ attr.data.count };` );
		hashTypedArray( hash, attr.data.array );

	} else {

		hashTypedArray( hash, attr.array );

	}

}

function hashGeometry( geometry ) {

	const hash = crypto.createHash( 'sha256' );

	if ( geometry === null ) {

		hash.update( 'GEO:null' );
		return hash.digest( 'hex' );

	}

	const attrNames = Object.keys( geometry.attributes );
	hash.update( `ATTRS:[${ attrNames.join( ',' ) }];` );

	for ( const name of attrNames ) {

		hash.update( `K:${ name }=` );
		hashAttribute( hash, geometry.attributes[ name ] );

	}

	hash.update( 'INDEX=' );
	hashAttribute( hash, geometry.index );

	const morphNames = Object.keys( geometry.morphAttributes );
	hash.update( `MORPHS:${ geometry.morphTargetsRelative }:[${ morphNames.join( ',' ) }];` );

	for ( const name of morphNames ) {

		const list = geometry.morphAttributes[ name ];
		hash.update( `MK:${ name }:${ list.length }=` );

		for ( let i = 0; i < list.length; i ++ ) {

			hashAttribute( hash, list[ i ] );

		}

	}

	hash.update( `GROUPS:${ JSON.stringify( geometry.groups ) };` );

	if ( geometry.boundingBox !== null ) {

		hash.update( 'BB:' );
		updateHashFloat64( hash, geometry.boundingBox.min.x );
		updateHashFloat64( hash, geometry.boundingBox.min.y );
		updateHashFloat64( hash, geometry.boundingBox.min.z );
		updateHashFloat64( hash, geometry.boundingBox.max.x );
		updateHashFloat64( hash, geometry.boundingBox.max.y );
		updateHashFloat64( hash, geometry.boundingBox.max.z );

	}

	if ( geometry.boundingSphere !== null ) {

		hash.update( 'BS:' );
		updateHashFloat64( hash, geometry.boundingSphere.center.x );
		updateHashFloat64( hash, geometry.boundingSphere.center.y );
		updateHashFloat64( hash, geometry.boundingSphere.center.z );
		updateHashFloat64( hash, geometry.boundingSphere.radius );

	}

	return hash.digest( 'hex' );

}

function captureConsole( fn ) {

	const errors = [];
	const warns = [];
	const origError = console.error;
	const origWarn = console.warn;
	console.error = ( ...args ) => errors.push( args.map( String ).join( ' ' ) );
	console.warn = ( ...args ) => warns.push( args.map( String ).join( ' ' ) );

	try {

		const result = fn();
		return { result, errors, warns, threw: null };

	} catch ( err ) {

		return { result: null, errors, warns, threw: `${ err.name }: ${ err.message }` };

	} finally {

		console.error = origError;
		console.warn = origWarn;

	}

}

function hashResultWithLogs( fn, resultHasher ) {

	const { result, errors, warns, threw } = captureConsole( fn );
	const hash = crypto.createHash( 'sha256' );
	hash.update( `THREW:${ threw };` );
	hash.update( `ERR:${ JSON.stringify( errors ) };` );
	hash.update( `WARN:${ JSON.stringify( warns ) };` );

	if ( threw === null ) {

		hash.update( `RES:${ resultHasher( result ) }` );

	}

	return hash.digest( 'hex' );

}

function makeRandomTriangleSoup( triCount, seed, { withNormal = true, withColor = false, withUv = true, withUv1 = false, scale = 2.0, nanEvery = 0 } = {} ) {

	const rng = mulberry32( seed );
	const vCount = triCount * 3;
	const pos = new Float32Array( vCount * 3 );
	const nrm = withNormal ? new Float32Array( vCount * 3 ) : null;
	const col = withColor ? new Float32Array( vCount * 3 ) : null;
	const uv = withUv ? new Float32Array( vCount * 2 ) : null;
	const uv1 = withUv1 ? new Float32Array( vCount * 2 ) : null;

	for ( let i = 0; i < vCount; i ++ ) {

		pos[ i * 3 + 0 ] = ( rng() * 2 - 1 ) * scale;
		pos[ i * 3 + 1 ] = ( rng() * 2 - 1 ) * scale;
		pos[ i * 3 + 2 ] = ( rng() * 2 - 1 ) * scale;

		if ( nanEvery > 0 && i % nanEvery === 0 ) {

			pos[ i * 3 + ( i % 3 ) ] = NaN;

		}

		if ( nrm ) {

			const nx = rng() * 2 - 1;
			const ny = rng() * 2 - 1;
			const nz = rng() * 2 - 1;
			const len = Math.sqrt( nx * nx + ny * ny + nz * nz ) || 1;
			nrm[ i * 3 + 0 ] = nx / len;
			nrm[ i * 3 + 1 ] = ny / len;
			nrm[ i * 3 + 2 ] = nz / len;

		}

		if ( col ) {

			col[ i * 3 + 0 ] = rng();
			col[ i * 3 + 1 ] = rng();
			col[ i * 3 + 2 ] = rng();

		}

		if ( uv ) {

			uv[ i * 2 + 0 ] = rng() * 2 - 0.5;
			uv[ i * 2 + 1 ] = rng() * 2 - 0.5;

		}

		if ( uv1 ) {

			uv1[ i * 2 + 0 ] = rng();
			uv1[ i * 2 + 1 ] = rng();

		}

	}

	const g = new THREE.BufferGeometry();
	g.setAttribute( 'position', new THREE.BufferAttribute( pos, 3 ) );
	if ( nrm ) g.setAttribute( 'normal', new THREE.BufferAttribute( nrm, 3 ) );
	if ( col ) g.setAttribute( 'color', new THREE.BufferAttribute( col, 3 ) );
	if ( uv ) g.setAttribute( 'uv', new THREE.BufferAttribute( uv, 2 ) );
	if ( uv1 ) g.setAttribute( 'uv1', new THREE.BufferAttribute( uv1, 2 ) );
	return g;

}

function makeInterleavedGeometry( baseGeo ) {

	const g = new THREE.BufferGeometry();
	const pos = baseGeo.attributes.position;
	const nrm = baseGeo.attributes.normal;
	const uv = baseGeo.attributes.uv;
	const count = pos.count;
	const stride = ( nrm ? 6 : 3 ) + ( uv ? 2 : 0 );
	const data = new Float32Array( count * stride );

	for ( let i = 0; i < count; i ++ ) {

		let o = i * stride;
		data[ o ++ ] = pos.getX( i );
		data[ o ++ ] = pos.getY( i );
		data[ o ++ ] = pos.getZ( i );

		if ( nrm ) {

			data[ o ++ ] = nrm.getX( i );
			data[ o ++ ] = nrm.getY( i );
			data[ o ++ ] = nrm.getZ( i );

		}

		if ( uv ) {

			data[ o ++ ] = uv.getX( i );
			data[ o ++ ] = uv.getY( i );

		}

	}

	const ib = new THREE.InterleavedBuffer( data, stride );
	let offset = 0;
	g.setAttribute( 'position', new THREE.InterleavedBufferAttribute( ib, 3, offset ) );
	offset += 3;

	if ( nrm ) {

		g.setAttribute( 'normal', new THREE.InterleavedBufferAttribute( ib, 3, offset ) );
		offset += 3;

	}

	if ( uv ) {

		g.setAttribute( 'uv', new THREE.InterleavedBufferAttribute( ib, 2, offset ) );

	}

	if ( baseGeo.index ) g.setIndex( baseGeo.index.clone() );
	return g;

}

const CASES = {

	// ===== 1. DecalGeometry =====

	'decal:indexed_torus_local_transformed': () => hashResultWithLogs( () => {

		const geo = new THREE.TorusGeometry( 2, 0.7, 16, 20 );
		const mesh = new THREE.Mesh( geo );
		mesh.position.set( 0.3, - 0.5, 0.2 );
		mesh.rotation.set( 0.4, 0.7, - 0.2 );
		mesh.scale.set( 1.1, 0.9, 1.2 );
		mesh.updateMatrixWorld( true );
		return new DecalGeometry(
			mesh,
			new THREE.Vector3( 1.9, 0.1, 0.6 ),
			new THREE.Euler( 0.3, - 0.5, 0.2 ),
			new THREE.Vector3( 1.4, 1.2, 1.3 )
		);

	}, hashGeometry ),

	'decal:indexed_torus_full_hit': () => hashResultWithLogs( () => {

		const geo = new THREE.TorusGeometry( 1, 0.3, 12, 12 );
		const mesh = new THREE.Mesh( geo );
		mesh.updateMatrixWorld( true );
		return new DecalGeometry(
			mesh,
			new THREE.Vector3( 0, 0, 0 ),
			new THREE.Euler( 0.1, 0.2, 0.3 ),
			new THREE.Vector3( 10, 10, 10 )
		);

	}, hashGeometry ),

	'decal:non_indexed_random_soup_no_normals': () => hashResultWithLogs( () => {

		const geo = makeRandomTriangleSoup( 150, 101, { withNormal: false, scale: 1.5 } );
		const mesh = new THREE.Mesh( geo );
		mesh.rotation.set( 0.2, 0.5, 0.1 );
		mesh.updateMatrixWorld( true );
		return new DecalGeometry(
			mesh,
			new THREE.Vector3( 0.1, - 0.2, 0.15 ),
			new THREE.Euler( - 0.3, 0.4, 0.6 ),
			new THREE.Vector3( 1.1, 0.9, 1.2 )
		);

	}, hashGeometry ),

	'decal:non_indexed_random_soup_with_normals_and_nan': () => hashResultWithLogs( () => {

		const geo = makeRandomTriangleSoup( 120, 102, { withNormal: true, scale: 1.4, nanEvery: 17 } );
		const mesh = new THREE.Mesh( geo );
		mesh.updateMatrixWorld( true );
		return new DecalGeometry(
			mesh,
			new THREE.Vector3( 0, 0, 0 ),
			new THREE.Euler( 0.5, - 0.2, 0.1 ),
			new THREE.Vector3( 1.0, 1.0, 1.0 )
		);

	}, hashGeometry ),

	'decal:empty_and_one_triangle': () => hashResultWithLogs( () => {

		const emptyMesh = new THREE.Mesh( new THREE.BufferGeometry() );
		emptyMesh.updateMatrixWorld( true );
		const dEmpty = new DecalGeometry( emptyMesh, new THREE.Vector3(), new THREE.Euler(), new THREE.Vector3( 1, 1, 1 ) );

		const triGeo = new THREE.BufferGeometry();
		triGeo.setAttribute( 'position', new THREE.Float32BufferAttribute( [ - 1, - 1, 0, 1, - 1, 0, 0, 1, 0 ], 3 ) );
		triGeo.setAttribute( 'normal', new THREE.Float32BufferAttribute( [ 0, 0, 1, 0, 0, 1, 0, 0, 1 ], 3 ) );
		const triMesh = new THREE.Mesh( triGeo );
		triMesh.updateMatrixWorld( true );
		const dTri = new DecalGeometry( triMesh, new THREE.Vector3( 0, 0, 0 ), new THREE.Euler(), new THREE.Vector3( 1, 1, 1 ) );

		return [ dEmpty, dTri ];

	}, ( [ a, b ] ) => `${ hashGeometry( a ) }:${ hashGeometry( b ) }` ),

	'decal:interleaved_normalized_and_custom_subclass': () => hashResultWithLogs( () => {

		const base = new THREE.TorusGeometry( 1.2, 0.4, 8, 8 );
		const interMesh = new THREE.Mesh( makeInterleavedGeometry( base ) );
		interMesh.updateMatrixWorld( true );
		const dInter = new DecalGeometry( interMesh, new THREE.Vector3( 1.0, 0, 0.3 ), new THREE.Euler( 0.2, 0.3, 0 ), new THREE.Vector3( 1.2, 1.2, 1.2 ) );

		const normGeo = new THREE.BufferGeometry();
		const posI16 = new Int16Array( [ - 20000, - 20000, 0, 20000, - 20000, 0, 0, 20000, 0, - 20000, 20000, 5000, 20000, 20000, - 5000, 0, - 20000, 10000 ] );
		const nrmI8 = new Int8Array( [ 0, 0, 127, 0, 0, 127, 0, 0, 127, 64, 64, 90, - 64, 64, 90, 0, - 90, 90 ] );
		normGeo.setAttribute( 'position', new THREE.BufferAttribute( posI16, 3, true ) );
		normGeo.setAttribute( 'normal', new THREE.BufferAttribute( nrmI8, 3, true ) );
		const normMesh = new THREE.Mesh( normGeo );
		normMesh.updateMatrixWorld( true );
		const dNorm = new DecalGeometry( normMesh, new THREE.Vector3(), new THREE.Euler( 0.1, 0.2, 0 ), new THREE.Vector3( 0.8, 0.8, 0.8 ) );

		const customGeo = new THREE.BufferGeometry();
		customGeo.setAttribute( 'position', new CustomOffsetBufferAttribute( new Float32Array( base.attributes.position.array ), 3, 0.15 ) );
		customGeo.setAttribute( 'normal', new CustomOffsetBufferAttribute( new Float32Array( base.attributes.normal.array ), 3, 0.05 ) );
		customGeo.setIndex( new CustomIndexAttribute( new Uint16Array( base.index.array ) ) );
		const customMesh = new THREE.Mesh( customGeo );
		customMesh.updateMatrixWorld( true );
		const dCustom = new DecalGeometry( customMesh, new THREE.Vector3( 1.0, 0, 0.3 ), new THREE.Euler( 0.1, - 0.2, 0.3 ), new THREE.Vector3( 1.5, 1.5, 1.5 ) );

		return [ dInter, dNorm, dCustom ];

	}, ( list ) => list.map( hashGeometry ).join( ':' ) ),

	'decal:negative_scale_integer_attrs_and_degenerate': () => hashResultWithLogs( () => {

		const geo = new THREE.BufferGeometry();
		geo.setAttribute( 'position', new THREE.BufferAttribute( new Int16Array( [ - 2, - 2, 0, 2, - 2, 0, 0, 2, 0, - 1, - 1, 1, 1, - 1, 1, 0, 1, - 1 ] ), 3, false ) );
		geo.setAttribute( 'normal', new THREE.BufferAttribute( new Int8Array( [ 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0 ] ), 3, false ) );
		const mesh = new THREE.Mesh( geo );
		mesh.scale.set( - 0.5, 0.5, 0.5 );
		mesh.rotation.set( 0.3, - 0.4, 0.2 );
		mesh.updateMatrixWorld( true );
		const d1 = new DecalGeometry( mesh, new THREE.Vector3( 0, 0, 0 ), new THREE.Euler( 0.2, 0.1, - 0.3 ), new THREE.Vector3( 1.2, 1.2, 1.2 ) );

		// Single triangle that triggers v1Out, v2Out, v3Out, and 2-out across planes
		const bigTri = new THREE.BufferGeometry();
		bigTri.setAttribute( 'position', new THREE.Float32BufferAttribute( [ - 3, - 2, - 1.5, 3, - 1, 1.5, 0.2, 3, 0.1 ], 3 ) );
		bigTri.setAttribute( 'normal', new THREE.Float32BufferAttribute( [ 0.1, 0.2, 0.97, - 0.3, 0.1, 0.94, 0.2, - 0.3, 0.93 ], 3 ) );
		const m2 = new THREE.Mesh( bigTri );
		m2.updateMatrixWorld( true );
		const d2 = new DecalGeometry( m2, new THREE.Vector3( 0, 0, 0 ), new THREE.Euler( 0.4, 0.7, - 0.5 ), new THREE.Vector3( 1.0, 1.0, 1.0 ) );

		return [ d1, d2 ];

	}, ( list ) => list.map( hashGeometry ).join( ':' ) ),

	// ===== 2. BufferGeometryUtils =====

	'bgu:computeMorphedAttributes_indexed_absolute_and_relative': () => hashResultWithLogs( () => {

		const rng = mulberry32( 201 );
		const makeCase = ( relative, withNormal, useGroups, drawStart, drawCount ) => {

			const geo = new THREE.TorusGeometry( 1.5, 0.4, 10, 12 );
			const vCount = geo.attributes.position.count;
			if ( ! withNormal ) geo.deleteAttribute( 'normal' );
			geo.morphTargetsRelative = relative;
			geo.morphAttributes.position = [];
			if ( withNormal ) geo.morphAttributes.normal = [];

			for ( let m = 0; m < 4; m ++ ) {

				const mp = new Float32Array( vCount * 3 );
				const mn = new Float32Array( vCount * 3 );

				for ( let i = 0; i < mp.length; i ++ ) {

					mp[ i ] = ( rng() * 2 - 1 ) * 0.5;
					mn[ i ] = ( rng() * 2 - 1 ) * 0.5;

				}

				geo.morphAttributes.position.push( new THREE.BufferAttribute( mp, 3 ) );
				if ( withNormal ) geo.morphAttributes.normal.push( new THREE.BufferAttribute( mn, 3 ) );

			}

			if ( useGroups ) {

				geo.addGroup( 0, 60, 0 );
				geo.addGroup( 120, 90, 1 );

			}

			if ( drawStart !== undefined ) geo.setDrawRange( drawStart, drawCount );

			const mat = useGroups ? [ new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial() ] : new THREE.MeshBasicMaterial();
			const mesh = new THREE.Mesh( geo, mat );
			mesh.morphTargetInfluences = [ 0.25, 0, - 0.4, 0.85 ];
			return BufferGeometryUtils.computeMorphedAttributes( mesh );

		};

		return [
			makeCase( false, true, false ),
			makeCase( true, true, false ),
			makeCase( false, false, false ),
			makeCase( false, true, true, 18, 150 ),
			makeCase( true, true, false, 30, 180 )
		];

	}, ( list ) => {

		const h = crypto.createHash( 'sha256' );
		for ( const r of list ) {

			hashAttribute( h, r.positionAttribute );
			hashAttribute( h, r.normalAttribute );
			hashAttribute( h, r.morphedPositionAttribute );
			hashAttribute( h, r.morphedNormalAttribute );

		}

		return h.digest( 'hex' );

	} ),

	'bgu:computeMorphedAttributes_non_indexed_interleaved_normalized_custom_skinned_nan': () => hashResultWithLogs( () => {

		const rng = mulberry32( 202 );
		// Non-indexed with NaN & groups
		const nonIdx = makeRandomTriangleSoup( 40, 203, { withNormal: true, nanEvery: 11 } );
		const vCount = nonIdx.attributes.position.count;
		const mp = new Float32Array( vCount * 3 );
		for ( let i = 0; i < mp.length; i ++ ) mp[ i ] = rng() - 0.5;
		nonIdx.morphAttributes.position = [ new THREE.BufferAttribute( mp, 3 ) ];
		nonIdx.addGroup( 3, 45, 0 );
		nonIdx.addGroup( 60, 30, 1 );
		const mNonIdx = new THREE.Mesh( nonIdx, [ new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial() ] );
		mNonIdx.morphTargetInfluences = [ 0.6 ];
		const r1 = BufferGeometryUtils.computeMorphedAttributes( mNonIdx );

		// Interleaved + normalized + custom subclass
		const base = new THREE.TorusGeometry( 1, 0.3, 6, 6 );
		const interGeo = makeInterleavedGeometry( base );
		const normMorph = new Int16Array( base.attributes.position.count * 3 );
		for ( let i = 0; i < normMorph.length; i ++ ) normMorph[ i ] = Math.floor( ( rng() * 2 - 1 ) * 32767 );
		interGeo.morphAttributes.position = [ new THREE.BufferAttribute( normMorph, 3, true ) ];
		const mInter = new THREE.Mesh( interGeo );
		mInter.morphTargetInfluences = [ 0.35 ];
		const r2 = BufferGeometryUtils.computeMorphedAttributes( mInter );

		const customGeo = new THREE.BufferGeometry();
		customGeo.setAttribute( 'position', new CustomOffsetBufferAttribute( new Float32Array( base.attributes.position.array ), 3, 0.1 ) );
		customGeo.setIndex( new CustomIndexAttribute( new Uint16Array( base.index.array ) ) );
		customGeo.morphAttributes.position = [ new CustomOffsetBufferAttribute( new Float32Array( base.attributes.position.array ), 3, 0.2 ) ];
		const mCustom = new THREE.Mesh( customGeo );
		mCustom.morphTargetInfluences = [ 0.5 ];
		const r3 = BufferGeometryUtils.computeMorphedAttributes( mCustom );

		// SkinnedMesh
		const skinGeo = new THREE.TorusGeometry( 1, 0.3, 6, 6 );
		const sv = skinGeo.attributes.position.count;
		const skinIdx = new Uint16Array( sv * 4 );
		const skinW = new Float32Array( sv * 4 );
		for ( let i = 0; i < sv; i ++ ) {

			skinIdx[ i * 4 ] = 0;
			skinIdx[ i * 4 + 1 ] = 1;
			skinW[ i * 4 ] = 0.6;
			skinW[ i * 4 + 1 ] = 0.4;

		}

		skinGeo.setAttribute( 'skinIndex', new THREE.Uint16BufferAttribute( skinIdx, 4 ) );
		skinGeo.setAttribute( 'skinWeight', new THREE.Float32BufferAttribute( skinW, 4 ) );
		const bone0 = new THREE.Bone();
		const bone1 = new THREE.Bone();
		bone0.add( bone1 );
		bone1.position.set( 0, 1, 0 );
		const skel = new THREE.Skeleton( [ bone0, bone1 ] );
		const skinned = new THREE.SkinnedMesh( skinGeo );
		skinned.add( bone0 );
		skinned.bind( skel );
		bone1.rotation.z = 0.5;
		bone0.updateMatrixWorld( true );
		skel.update();
		const r4 = BufferGeometryUtils.computeMorphedAttributes( skinned );

		return [ r1, r2, r3, r4 ];

	}, ( list ) => {

		const h = crypto.createHash( 'sha256' );
		for ( const r of list ) {

			hashAttribute( h, r.morphedPositionAttribute );
			hashAttribute( h, r.morphedNormalAttribute );

		}

		return h.digest( 'hex' );

	} ),

	'bgu:interleaveAttributes_varied': () => hashResultWithLogs( () => {

		const rng = mulberry32( 204 );
		const count = 80;
		const f1 = new THREE.BufferAttribute( Float32Array.from( { length: count }, () => rng() ), 1 );
		const f2 = new THREE.BufferAttribute( Float32Array.from( { length: count * 2 }, () => rng() ), 2 );
		const f3 = new THREE.BufferAttribute( Float32Array.from( { length: count * 3 }, () => rng() ), 3 );
		const f4 = new THREE.BufferAttribute( Float32Array.from( { length: count * 4 }, () => rng() ), 4 );
		f3.array[ 6 ] = NaN;
		const rFloat = BufferGeometryUtils.interleaveAttributes( [ f1, f2, f3, f4 ] );

		// Normalized Int8 (tests -128 -> -127 semantics!) + non-normalized Int8
		const i8a = new THREE.BufferAttribute( new Int8Array( [ - 128, - 127, 0, 127, - 64, 64 ] ), 3, true );
		const i8b = new THREE.BufferAttribute( new Int8Array( [ - 128, 127, 1, - 1 ] ), 2, false );
		const rInt8 = BufferGeometryUtils.interleaveAttributes( [ i8a, i8b ] );

		// Custom subclass
		const cAttr = new CustomOffsetBufferAttribute( new Float32Array( [ 1, 2, 3, 4, 5, 6 ] ), 3, 0.5 );
		const pAttr = new THREE.BufferAttribute( new Float32Array( [ 7, 8, 9, 10 ] ), 2 );
		const rCustom = BufferGeometryUtils.interleaveAttributes( [ cAttr, pAttr ] );

		// Mismatched types -> console.error + null
		const rMismatch = BufferGeometryUtils.interleaveAttributes( [ f3, i8a ] );

		// Empty (0 count)
		const rZero = BufferGeometryUtils.interleaveAttributes( [
			new THREE.BufferAttribute( new Float32Array( 0 ), 3 ),
			new THREE.BufferAttribute( new Float32Array( 0 ), 2 )
		] );

		// Integer non-normalized Int16
		const i16a = new THREE.BufferAttribute( new Int16Array( [ - 32768, 0, 32767, 100, - 100, 42 ] ), 3, false );
		const i16b = new THREE.BufferAttribute( new Int16Array( [ 1, 2, 3, 4 ] ), 2, false );
		const rInt16 = BufferGeometryUtils.interleaveAttributes( [ i16a, i16b ] );

		return { rFloat, rInt8, rCustom, rMismatch, rZero, rInt16 };

	}, ( r ) => {

		const h = crypto.createHash( 'sha256' );
		for ( const arr of [ r.rFloat, r.rInt8, r.rCustom, r.rZero, r.rInt16 ] ) {

			for ( const a of arr ) hashAttribute( h, a );

		}

		h.update( `MISMATCH:${ r.rMismatch }` );
		return h.digest( 'hex' );

	} ),

	'bgu:toTrianglesDrawMode_varied': () => hashResultWithLogs( () => {

		const out = [];

		// Indexed strip & fan (Uint16)
		for ( const mode of [ THREE.TriangleStripDrawMode, THREE.TriangleFanDrawMode ] ) {

			const g = new THREE.TorusGeometry( 1, 0.3, 6, 8 );
			g.addGroup( 0, 12, 0 );
			out.push( BufferGeometryUtils.toTrianglesDrawMode( g, mode ) );

		}

		// Non-indexed strip & fan (triggers index generation)
		for ( const mode of [ THREE.TriangleStripDrawMode, THREE.TriangleFanDrawMode ] ) {

			const g = makeRandomTriangleSoup( 15, 205, { withNormal: false, withUv: false } );
			out.push( BufferGeometryUtils.toTrianglesDrawMode( g, mode ) );

		}

		// Index containing 65535 -> must upgrade to Uint32BufferAttribute!
		const gBoundary = new THREE.BufferGeometry();
		gBoundary.setAttribute( 'position', new THREE.Float32BufferAttribute( new Float32Array( 12 ), 3 ) );
		gBoundary.setIndex( new THREE.Uint16BufferAttribute( [ 0, 1, 2, 65535, 3 ], 1 ) );
		out.push( BufferGeometryUtils.toTrianglesDrawMode( gBoundary, THREE.TriangleStripDrawMode ) );

		// Uint32 index
		const g32 = new THREE.BufferGeometry();
		g32.setAttribute( 'position', new THREE.Float32BufferAttribute( new Float32Array( 15 ), 3 ) );
		g32.setIndex( new THREE.Uint32BufferAttribute( [ 70000, 1, 2, 3, 4 ], 1 ) );
		out.push( BufferGeometryUtils.toTrianglesDrawMode( g32, THREE.TriangleFanDrawMode ) );

		// Custom index subclass
		const gCustom = new THREE.BufferGeometry();
		gCustom.setAttribute( 'position', new THREE.Float32BufferAttribute( new Float32Array( 15 ), 3 ) );
		gCustom.setIndex( new CustomIndexAttribute( new Uint16Array( [ 0, 1, 2, 3, 4 ] ) ) );
		out.push( BufferGeometryUtils.toTrianglesDrawMode( gCustom, THREE.TriangleStripDrawMode ) );

		// Empty (0 verts) -> triggers console.error
		const gEmpty = new THREE.BufferGeometry();
		gEmpty.setAttribute( 'position', new THREE.Float32BufferAttribute( [], 3 ) );
		out.push( BufferGeometryUtils.toTrianglesDrawMode( gEmpty, THREE.TriangleStripDrawMode ) );

		// Already TrianglesDrawMode -> console.warn
		const gTri = new THREE.BufferGeometry();
		out.push( BufferGeometryUtils.toTrianglesDrawMode( gTri, THREE.TrianglesDrawMode ) );

		// Unknown draw mode -> console.error
		const gUnk = new THREE.BufferGeometry();
		out.push( BufferGeometryUtils.toTrianglesDrawMode( gUnk, 999 ) );

		// Undefined position -> console.error
		const gNoPos = new THREE.BufferGeometry();
		out.push( BufferGeometryUtils.toTrianglesDrawMode( gNoPos, THREE.TriangleStripDrawMode ) );

		// One triangle (3 indices) and 2 indices (0 triangles)
		const gOneTri = new THREE.BufferGeometry();
		gOneTri.setAttribute( 'position', new THREE.Float32BufferAttribute( [ 0, 0, 0, 1, 0, 0, 0, 1, 0 ], 3 ) );
		out.push( BufferGeometryUtils.toTrianglesDrawMode( gOneTri, THREE.TriangleStripDrawMode ) );

		const gTwoVerts = new THREE.BufferGeometry();
		gTwoVerts.setAttribute( 'position', new THREE.Float32BufferAttribute( [ 0, 0, 0, 1, 0, 0 ], 3 ) );
		out.push( BufferGeometryUtils.toTrianglesDrawMode( gTwoVerts, THREE.TriangleFanDrawMode ) );

		return out;

	}, ( list ) => list.map( hashGeometry ).join( ':' ) ),

	'bgu:mergeGeometries_and_mergeAttributes_varied': () => hashResultWithLogs( () => {

		const out = [];

		// Multiple indexed geometries with groups and morph targets
		const g1 = new THREE.TorusGeometry( 1, 0.3, 6, 8 );
		const g2 = new THREE.TorusGeometry( 2, 0.2, 5, 7 );
		g1.morphAttributes.position = [ g1.attributes.position.clone() ];
		g2.morphAttributes.position = [ g2.attributes.position.clone() ];
		out.push( BufferGeometryUtils.mergeGeometries( [ g1, g2 ], true ) );
		out.push( BufferGeometryUtils.mergeGeometries( [ g1, g2 ], false ) );

		// Non-indexed with interleaved attributes
		const ni1 = makeInterleavedGeometry( makeRandomTriangleSoup( 10, 206, { withNormal: true, withUv: true } ) );
		const ni2 = makeInterleavedGeometry( makeRandomTriangleSoup( 8, 207, { withNormal: true, withUv: true } ) );
		out.push( BufferGeometryUtils.mergeGeometries( [ ni1, ni2 ], true ) );

		// Large index offset crossing 65535 boundary -> Uint32BufferAttribute
		const bigA = new THREE.BufferGeometry();
		bigA.setAttribute( 'position', new THREE.Float32BufferAttribute( new Float32Array( 65535 * 3 ), 3 ) );
		bigA.setIndex( new THREE.Uint16BufferAttribute( [ 0, 1, 2 ], 1 ) );
		const bigB = new THREE.BufferGeometry();
		bigB.setAttribute( 'position', new THREE.Float32BufferAttribute( new Float32Array( 9 ), 3 ) );
		bigB.setIndex( new THREE.Uint16BufferAttribute( [ 0, 1, 2 ], 1 ) );
		out.push( BufferGeometryUtils.mergeGeometries( [ bigA, bigB ], false ) );

		// Custom index subclass
		const ci1 = new THREE.BufferGeometry();
		ci1.setAttribute( 'position', new THREE.Float32BufferAttribute( [ 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1 ], 3 ) );
		ci1.setIndex( new CustomIndexAttribute( new Uint16Array( [ 0, 1, 2 ] ) ) );
		const ci2 = new THREE.BufferGeometry();
		ci2.setAttribute( 'position', new THREE.Float32BufferAttribute( [ 2, 0, 0, 3, 0, 0, 2, 1, 0 ], 3 ) );
		ci2.setIndex( new THREE.Uint16BufferAttribute( [ 0, 1, 2 ], 1 ) );
		out.push( BufferGeometryUtils.mergeGeometries( [ ci1, ci2 ], false ) );

		// Normalized interleaved attributes in mergeAttributes
		const normIB = new THREE.InterleavedBuffer( new Int8Array( [ - 128, 0, 127, 64, - 64, 32 ] ), 3 );
		const nIba1 = new THREE.InterleavedBufferAttribute( normIB, 3, 0, true );
		const nIba2 = new THREE.BufferAttribute( new Int8Array( [ 10, 20, 30 ] ), 3, true );
		const mergedNormAttr = BufferGeometryUtils.mergeAttributes( [ nIba1, nIba2 ] );

		// Error: mixed indexed / non-indexed
		const errMixed = BufferGeometryUtils.mergeGeometries( [ g1, ni1 ] );

		return { out, mergedNormAttr, errMixed };

	}, ( r ) => {

		const h = crypto.createHash( 'sha256' );
		for ( const g of r.out ) h.update( hashGeometry( g ) );
		hashAttribute( h, r.mergedNormAttr );
		h.update( `ERR:${ r.errMixed }` );
		return h.digest( 'hex' );

	} ),

	// ===== 3. GeometryCompressionUtils =====

	'gcu:compressNormals_all_methods_edge_cases': () => hashResultWithLogs( () => {

		const rng = mulberry32( 301 );
		const vCount = 120;
		const normals = new Float32Array( vCount * 3 );

		// Fill with random normals plus tricky edge cases
		for ( let i = 0; i < vCount; i ++ ) {

			const nx = rng() * 2 - 1;
			const ny = rng() * 2 - 1;
			const nz = rng() * 2 - 1;
			const len = Math.sqrt( nx * nx + ny * ny + nz * nz ) || 1;
			normals[ i * 3 + 0 ] = nx / len;
			normals[ i * 3 + 1 ] = ny / len;
			normals[ i * 3 + 2 ] = nz / len;

		}

		// Tricky normals: axes, negatives, zero, NaN, near -1 z (parseInt 1e-7 edge case!)
		const specials = [
			[ 1, 0, 0 ], [ - 1, 0, 0 ], [ 0, 1, 0 ], [ 0, - 1, 0 ], [ 0, 0, 1 ], [ 0, 0, - 1 ],
			[ 0, 0, 0 ], [ NaN, 0, 1 ], [ 0.5, - 0.5, - 0.70710677 ],
			[ 1e-7, 1e-7, - 0.999999999 ], [ 0, 0, - 1 + 1e-10 ], [ 2, - 3, 4 ]
		];

		for ( let i = 0; i < specials.length; i ++ ) {

			normals[ i * 3 + 0 ] = specials[ i ][ 0 ];
			normals[ i * 3 + 1 ] = specials[ i ][ 1 ];
			normals[ i * 3 + 2 ] = specials[ i ][ 2 ];

		}

		const results = [];

		for ( const method of [ 'DEFAULT', 'OCT1Byte', 'OCT2Byte', 'ANGLES' ] ) {

			const g = new THREE.BufferGeometry();
			g.setAttribute( 'normal', new THREE.BufferAttribute( new Float32Array( normals ), 3 ) );
			GeometryCompressionUtils.compressNormals( g, method );
			// Second call should no-op (isPacked)
			GeometryCompressionUtils.compressNormals( g, method );
			results.push( g );

		}

		// Unrecognized method -> console.error
		const gBad = new THREE.BufferGeometry();
		gBad.setAttribute( 'normal', new THREE.BufferAttribute( new Float32Array( [ 0, 0, 1 ] ), 3 ) );
		GeometryCompressionUtils.compressNormals( gBad, 'BOGUS' );
		results.push( gBad );

		return results;

	}, ( list ) => list.map( hashGeometry ).join( ':' ) ),

	'gcu:compressPositions_and_compressUvs': () => hashResultWithLogs( () => {

		const rng = mulberry32( 302 );
		const gPos = makeRandomTriangleSoup( 50, 303, { withNormal: false, withUv: false, scale: 10.0 } );
		GeometryCompressionUtils.compressPositions( gPos );

		// UVs inside [-1, 1] -> defaultEncode path
		const gUvIn = new THREE.BufferGeometry();
		const uvIn = Float32Array.from( { length: 200 }, () => rng() * 2 - 1 );
		gUvIn.setAttribute( 'uv', new THREE.BufferAttribute( uvIn, 2 ) );
		GeometryCompressionUtils.compressUvs( gUvIn );

		// UVs outside [-1, 1] -> quantizedEncodeUV path
		const gUvOut = new THREE.BufferGeometry();
		const uvOut = Float32Array.from( { length: 200 }, () => rng() * 8 - 3 );
		gUvOut.setAttribute( 'uv', new THREE.BufferAttribute( uvOut, 2 ) );
		GeometryCompressionUtils.compressUvs( gUvOut );

		// UVs with NaN -> range check fails -> quantizedEncodeUV path
		const gUvNan = new THREE.BufferGeometry();
		gUvNan.setAttribute( 'uv', new THREE.BufferAttribute( new Float32Array( [ 0, 0.5, NaN, 0.2 ] ), 2 ) );
		GeometryCompressionUtils.compressUvs( gUvNan );

		return [ gPos, gUvIn, gUvOut, gUvNan ];

	}, ( list ) => list.map( hashGeometry ).join( ':' ) ),

	// ===== 4. LoftGeometry =====

	'loft:closed_open_caps_degenerate_and_errors': () => hashResultWithLogs( () => {

		const makeSections = ( rows, cols, seed ) => {

			const rng = mulberry32( seed );
			const sections = [];

			for ( let i = 0; i < rows; i ++ ) {

				const pts = [];
				const r = 1.5 + 0.5 * Math.sin( i * 0.7 );

				for ( let j = 0; j < cols; j ++ ) {

					const a = ( j / cols ) * Math.PI * 2;
					pts.push( new THREE.Vector3(
						Math.sin( a ) * r + ( rng() - 0.5 ) * 0.05,
						i * 0.4 + ( rng() - 0.5 ) * 0.03,
						Math.cos( a ) * r + ( rng() - 0.5 ) * 0.05
					) );

				}

				sections.push( pts );

			}

			return sections;

		};

		const secs = makeSections( 14, 18, 401 );
		const g1 = new LoftGeometry( secs, { closed: true, capStart: true, capEnd: true } );
		const g2 = new LoftGeometry( secs, { closed: false, capStart: false, capEnd: false } );
		const g3 = new LoftGeometry( secs, { closed: true, capStart: false, capEnd: true } );

		// Coincident sections (totalU === 0, totalV === 0)
		const zeroSec = [
			[ new THREE.Vector3( 1, 2, 3 ), new THREE.Vector3( 1, 2, 3 ), new THREE.Vector3( 1, 2, 3 ) ],
			[ new THREE.Vector3( 1, 2, 3 ), new THREE.Vector3( 1, 2, 3 ), new THREE.Vector3( 1, 2, 3 ) ]
		];
		const g4 = new LoftGeometry( zeroSec, { closed: true, capStart: false, capEnd: false } );

		// Error cases (< 2 sections, mismatched lengths)
		const gErr1 = new LoftGeometry( [ secs[ 0 ] ] );
		const gErr2 = new LoftGeometry( [ secs[ 0 ], secs[ 1 ].slice( 0, 5 ) ] );

		return [ g1, g2, g3, g4, gErr1, gErr2 ];

	}, ( list ) => list.map( hashGeometry ).join( ':' ) ),

	// ===== 5. TessellateModifier =====

	'tessellate:indexed_nonindexed_all_attrs_ties_nan_empty': () => hashResultWithLogs( () => {

		// Indexed torus with normal + uv
		const torus = new THREE.TorusGeometry( 1.5, 0.5, 6, 8 );
		const mod1 = new TessellateModifier( 0.6, 3 );
		const r1 = mod1.modify( torus );

		// Non-indexed random soup with all 5 attributes (pos, normal, color, uv, uv1)
		const soup = makeRandomTriangleSoup( 30, 501, { withNormal: true, withColor: true, withUv: true, withUv1: true, scale: 1.0 } );
		const mod2 = new TessellateModifier( 0.8, 3 );
		const r2 = mod2.modify( soup );

		// Equilateral triangle (exact edge-length ties!) + NaN triangle + 0 iterations
		const eq = new THREE.BufferGeometry();
		eq.setAttribute( 'position', new THREE.Float32BufferAttribute( [
			0, 0, 0, 2, 0, 0, 1, Math.sqrt( 3 ), 0,
			0, 0, 0, NaN, 0, 0, 0, 2, 0
		], 3 ) );
		const r3 = new TessellateModifier( 0.9, 3 ).modify( eq );
		const r4 = new TessellateModifier( 0.1, 0 ).modify( eq );

		// Empty mesh
		const empty = new THREE.BufferGeometry();
		empty.setAttribute( 'position', new THREE.Float32BufferAttribute( [], 3 ) );
		const r5 = new TessellateModifier( 0.1, 4 ).modify( empty );

		// One triangle with non-normalized Int16 positions (exercises integer array input + all 3 split branches)
		const intGeo = new THREE.BufferGeometry();
		intGeo.setAttribute( 'position', new THREE.BufferAttribute( new Int16Array( [ 0, 0, 0, 4, 0, 0, 1, 3, 0 ] ), 3, false ) );
		const r6 = new TessellateModifier( 1.5, 3 ).modify( intGeo );

		return [ r1, r2, r3, r4, r5, r6 ];

	}, ( list ) => list.map( hashGeometry ).join( ':' ) ),

	// ===== 6. MeshSurfaceSampler =====

	'sampler:build_indexed_nonindexed_weighted_interleaved_normalized_custom_nan_empty': () => hashResultWithLogs( () => {

		const rng = mulberry32( 601 );
		const dists = [];

		// Indexed torus without weight
		const torus = new THREE.TorusGeometry( 2, 0.7, 12, 16 );
		dists.push( new MeshSurfaceSampler( new THREE.Mesh( torus ) ).build().distribution );

		// Indexed torus with color weight (itemSize = 3)
		const colors = Float32Array.from( { length: torus.attributes.position.count * 3 }, () => rng() );
		torus.setAttribute( 'color', new THREE.BufferAttribute( colors, 3 ) );
		dists.push( new MeshSurfaceSampler( new THREE.Mesh( torus ) ).setWeightAttribute( 'color' ).build().distribution );

		// Indexed with scalar weight (itemSize = 1)
		const weights = Float32Array.from( { length: torus.attributes.position.count }, () => rng() );
		torus.setAttribute( 'weight', new THREE.BufferAttribute( weights, 1 ) );
		dists.push( new MeshSurfaceSampler( new THREE.Mesh( torus ) ).setWeightAttribute( 'weight' ).build().distribution );

		// Non-indexed random soup with NaN
		const soup = makeRandomTriangleSoup( 40, 602, { withNormal: false, withUv: false, nanEvery: 23 } );
		dists.push( new MeshSurfaceSampler( new THREE.Mesh( soup ) ).build().distribution );

		// Interleaved
		const inter = makeInterleavedGeometry( torus );
		dists.push( new MeshSurfaceSampler( new THREE.Mesh( inter ) ).build().distribution );

		// Normalized Int16 position + normalized Uint8 weight
		const normGeo = new THREE.BufferGeometry();
		normGeo.setAttribute( 'position', new THREE.BufferAttribute( new Int16Array( [ 0, 0, 0, 32767, 0, 0, 0, 32767, 0 ] ), 3, true ) );
		normGeo.setAttribute( 'w', new THREE.BufferAttribute( new Uint8Array( [ 128, 255, 64 ] ), 1, true ) );
		dists.push( new MeshSurfaceSampler( new THREE.Mesh( normGeo ) ).setWeightAttribute( 'w' ).build().distribution );

		// Custom attribute subclasses
		const custGeo = new THREE.BufferGeometry();
		custGeo.setAttribute( 'position', new CustomOffsetBufferAttribute( new Float32Array( torus.attributes.position.array ), 3, 0.3 ) );
		custGeo.setAttribute( 'w', new CustomOffsetBufferAttribute( new Float32Array( weights ), 1, 0.2 ) );
		custGeo.setIndex( new CustomIndexAttribute( new Uint16Array( torus.index.array ) ) );
		dists.push( new MeshSurfaceSampler( new THREE.Mesh( custGeo ) ).setWeightAttribute( 'w' ).build().distribution );

		// Empty mesh (0 faces)
		const empty = new THREE.BufferGeometry();
		empty.setAttribute( 'position', new THREE.Float32BufferAttribute( [], 3 ) );
		dists.push( new MeshSurfaceSampler( new THREE.Mesh( empty ) ).build().distribution );

		return dists;

	}, ( dists ) => {

		const h = crypto.createHash( 'sha256' );
		for ( const d of dists ) hashTypedArray( h, d );
		return h.digest( 'hex' );

	} )

};

const GOLDENS = {
	'decal:indexed_torus_local_transformed': '364a0556bfc98954ba765ee3a052cd830005391fb8f87db46b7b76bf1b7487d5',
	'decal:indexed_torus_full_hit': '1623033734da5af452a138649e034a7e27046e2af55626efbbbe3b03a46bddf8',
	'decal:non_indexed_random_soup_no_normals': 'edb8b333d402823704e16a16d201f7432500441248a62a289494c03f1bebd6db',
	'decal:non_indexed_random_soup_with_normals_and_nan': '67e1d4752044b5c2386a1d2c8598e436f1f2d751089d6dc4d524003f149aac80',
	'decal:empty_and_one_triangle': '5495738e5594f9842e9b4a3bcda9e986893ec784e8112faa11544315acbfbbf3',
	'decal:interleaved_normalized_and_custom_subclass': '81b194ba3ad892702b8e637361aa26186ae4c43e2eca76fb31a7136ca8f41385',
	'decal:negative_scale_integer_attrs_and_degenerate': 'd49f50b74804c7e7ae7fd6c485643c0651bf5118131d3610bd1412f63533445d',
	'bgu:computeMorphedAttributes_indexed_absolute_and_relative': 'b73afaa53a025a9183eb06ad33dfed4e86a7e12ca5be909f59090e68b12b1f64',
	'bgu:computeMorphedAttributes_non_indexed_interleaved_normalized_custom_skinned_nan': '35c314a1b9b2e7ffddca1bba952f7ebfb0cc097b9cc76f125fca2827db6f3815',
	'bgu:interleaveAttributes_varied': 'b33612b56be5676a4ff63f4b9cd4d0b824f6810909683be1a9851354cae843ed',
	'bgu:toTrianglesDrawMode_varied': 'aa1628c4331799caad1469f8059230a355c004731663fb8dfdee303ced6b0bef',
	'bgu:mergeGeometries_and_mergeAttributes_varied': '78fb5d9df0aecb1ced5af25b9c89913c85cb7f78bd7488125c0fe4cee265215a',
	'gcu:compressNormals_all_methods_edge_cases': '83bffdd72ccd5394aeb059a9a83967975cfe3a9753d190c0d8c6f448ba765aae',
	'gcu:compressPositions_and_compressUvs': '480eabc84f3589a15f6479f5ab0465d346d76f6984742d4c7cb0201e98017922',
	'loft:closed_open_caps_degenerate_and_errors': '7959ceadcda46bf88a1d12a2ef31157d5b2c668dcdbf553f749fcaf3907b4105',
	'tessellate:indexed_nonindexed_all_attrs_ties_nan_empty': '139c577eb94bdc635ff0f187a8444d3cb5445c50b16eefd02d77151038b1cc5d',
	'sampler:build_indexed_nonindexed_weighted_interleaved_normalized_custom_nan_empty': '7027c94ad657bbb114e64089460fe5c5729360b0b5f2fc2f184b7d88a1f34db8'
};

for ( const [ name, fn ] of Object.entries( CASES ) ) {

	test( name, () => {

		const actual = fn();
		assert.equal( actual, GOLDENS[ name ], `Golden SHA-256 mismatch for ${ name }` );

	} );

}
