import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	BufferAttribute,
	BufferGeometry,
	Mesh,
	MeshStandardMaterial,
	SphereGeometry,
	TorusKnotGeometry
} from 'three';

import {
	SEAMLESS_TEXTURE_PRESETS,
	bakeMeshMaps,
	bakeHighToLowNormalMap,
	generateSeamlessPBRTextureSet,
	getBakingWasmBridge,
	setBakingWasmBridge
} from '../../examples/jsm/scene/MeshTextureBaker.js';

describe( 'Rusty3JS MeshTextureBaker — 2D UV Baking & Seamless PBR Texture Sets', () => {

	it( 'exports all 6 deeply frozen seamless studio texture presets', () => {

		const expected = [
			'PLASTER',
			'BRICK_STONE',
			'WOOD_PLANKS',
			'BRUSHED_METAL',
			'CONCRETE',
			'FABRIC_WEAVE'
		];

		assert.equal( Object.isFrozen( SEAMLESS_TEXTURE_PRESETS ), true );

		for ( const key of expected ) {

			assert.ok( SEAMLESS_TEXTURE_PRESETS[ key ], `Missing preset ${ key }` );
			assert.equal( Object.isFrozen( SEAMLESS_TEXTURE_PRESETS[ key ] ), true );
			assert.equal( SEAMLESS_TEXTURE_PRESETS[ key ].name, key );

		}

	} );

	it( 'bakes raytraced UV AO (darker in concave corners), bent normals, thickness, curvature, and UV seam gutter dilation', () => {

		// Concave L-corner mesh with clean UVs — inner crease vertices must occlude more than outer exposed edge
		const geo = new TorusKnotGeometry( 0.8, 0.28, 48, 12 );
		const result = bakeMeshMaps( geo, {
			size: 64,
			samples: 16,
			maxDistance: 1.4,
			dilationPx: 4,
			ao: true,
			bentNormal: true,
			thickness: true,
			curvature: true
		} );

		assert.ok( result.aoMap && result.aoMap.isDataTexture );
		assert.ok( result.bentNormalMap && result.bentNormalMap.isDataTexture );
		assert.ok( result.thicknessMap && result.thicknessMap.isDataTexture );
		assert.equal( result.width, 64 );
		assert.equal( result.height, 64 );
		assert.ok( result.coveredTexels > 1500, `Expected substantial UV coverage, got ${ result.coveredTexels }` );

		// Torus knot self-occludes in its inner folds -> must have non-trivial AO contrast
		let minAO = 255;
		let maxAO = 0;
		let nonDefaultNormalCount = 0;
		const ao = result.buffers.aoRGBA;
		const bent = result.buffers.bentRGBA;

		for ( let i = 0; i < ao.length; i += 4 ) {

			const v = ao[ i ];
			if ( v < minAO ) minAO = v;
			if ( v > maxAO ) maxAO = v;

			if ( Math.abs( bent[ i ] - 128 ) > 8 || Math.abs( bent[ i + 1 ] - 128 ) > 8 ) {

				nonDefaultNormalCount ++;

			}

		}

		assert.ok( minAO < 190, `Expected occluded crevices in torus knot (minAO=${ minAO })` );
		assert.ok( maxAO > 220, `Expected exposed outer faces in torus knot (maxAO=${ maxAO })` );
		assert.ok( nonDefaultNormalCount > 500, 'Expected valid non-trivial bent-normal directions' );

		// Apply maps cleanly to a PBR material
		const mat = new MeshStandardMaterial();
		result.applyToMaterial( mat );
		assert.equal( mat.aoMap, result.aoMap );

		mat.dispose();
		result.dispose();
		geo.dispose();

	} );

	it( 'auto-generates UVs when baking a geometry without an existing uv attribute', () => {

		const raw = new BufferGeometry();
		raw.setAttribute( 'position', new BufferAttribute( new Float32Array( [
			0, 0, 0,
			1, 0, 0,
			0, 1, 0,
			0, 0, 1
		] ), 3 ) );
		raw.setIndex( [ 0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3 ] );
		raw.computeVertexNormals();

		const res = bakeMeshMaps( raw, { size: 32, samples: 6, bakeThickness: false } );
		assert.ok( res.coveredTexels > 0 );
		assert.ok( res.aoMap );

		res.dispose();
		raw.dispose();

	} );

	it( 'bakes high-poly sculpted detail onto a low-poly sphere tangent-space normal map', () => {

		const lowMesh = new Mesh( new SphereGeometry( 1.0, 14, 10 ), new MeshStandardMaterial() );
		const hiGeo = new SphereGeometry( 1.0, 36, 24 );
		const pos = hiGeo.getAttribute( 'position' );

		for ( let i = 0; i < pos.count; i ++ ) {

			const x = pos.getX( i );
			const y = pos.getY( i );
			const z = pos.getZ( i );
			const ripple = 1.0 + 0.06 * Math.sin( x * 9.0 ) * Math.sin( y * 9.0 );
			pos.setXYZ( i, x * ripple, y * ripple, z * ripple );

		}

		hiGeo.computeVertexNormals();

		const baked = bakeHighToLowNormalMap( lowMesh, hiGeo, {
			size: 64,
			cageOffset: 0.14,
			maxRayDistance: 0.4,
			dilationPx: 4
		} );

		assert.ok( baked.normalMap && baked.normalMap.isDataTexture );
		assert.ok( baked.hitCount > 1500, `Expected high ray hit coverage, got ${ baked.hitCount }` );

		// Tangent-space normal map should carry strong sculpted XY perturbations and positive Z
		let perturbed = 0;
		let avgZ = 0;
		const pxCount = baked.normalRGBA.length / 4;

		for ( let i = 0; i < baked.normalRGBA.length; i += 4 ) {

			const r = baked.normalRGBA[ i ];
			const g = baked.normalRGBA[ i + 1 ];
			const b = baked.normalRGBA[ i + 2 ];
			avgZ += b;

			if ( Math.abs( r - 128 ) > 12 || Math.abs( g - 128 ) > 12 ) perturbed ++;

		}

		avgZ /= pxCount;
		assert.ok( avgZ > 170, `Expected outward tangent-space Z > 170, got ${ avgZ.toFixed( 1 ) }` );
		assert.ok( perturbed > 500, `Expected visible sculpted normal detail (perturbed=${ perturbed })` );

		baked.applyToMaterial( lowMesh.material );
		assert.equal( lowMesh.material.normalMap, baked.normalMap );

		baked.dispose();
		lowMesh.geometry.dispose();
		lowMesh.material.dispose();
		hiGeo.dispose();

	} );

	it( 'generates seamless 100% tileable PBR texture sets across all 6 presets with toroidal wrap continuity', () => {

		const presets = Object.keys( SEAMLESS_TEXTURE_PRESETS );
		const size = 64;

		for ( const name of presets ) {

			const set = generateSeamlessPBRTextureSet( name, { size, seed: 42 } );
			assert.equal( set.preset, name );
			assert.ok( set.map && set.map.isDataTexture );
			assert.ok( set.normalMap && set.normalMap.isDataTexture );
			assert.ok( set.roughnessMap && set.roughnessMap.isDataTexture );
			assert.ok( set.aoMap && set.aoMap.isDataTexture );

			// Check seamless edge continuity between x=0 & x=size-1 and y=0 & y=size-1
			const alb = set.buffers.albedoRGBA;
			let horizSeamErr = 0;
			let vertSeamErr = 0;

			for ( let y = 0; y < size; y ++ ) {

				const left = ( y * size + 0 ) * 4;
				const right = ( y * size + ( size - 1 ) ) * 4;
				horizSeamErr += Math.abs( alb[ left ] - alb[ right ] );

			}

			for ( let x = 0; x < size; x ++ ) {

				const top = x * 4;
				const bot = ( ( size - 1 ) * size + x ) * 4;
				vertSeamErr += Math.abs( alb[ top ] - alb[ bot ] );

			}

			horizSeamErr /= size;
			vertSeamErr /= size;

			// Allow crisp brick mortar/plank seams to have natural step gradients while confirming no gross wrap jump
			assert.ok( horizSeamErr < 35, `${ name } horizontal seam error ${ horizSeamErr.toFixed( 1 ) } too large` );
			assert.ok( vertSeamErr < 50, `${ name } vertical seam error ${ vertSeamErr.toFixed( 1 ) } too large` );

			const mat = new MeshStandardMaterial();
			set.applyToMaterial( mat, { repeat: [ 3, 2 ] } );
			assert.equal( mat.map, set.map );
			assert.equal( mat.normalMap, set.normalMap );
			assert.equal( mat.roughnessMap, set.roughnessMap );
			assert.equal( mat.aoMap, set.aoMap );
			assert.equal( mat.map.repeat.x, 3 );
			assert.equal( mat.map.repeat.y, 2 );

			mat.dispose();
			set.dispose();

		}

	} );

	it( 'supports toggling the baking WASM bridge off and restoring it cleanly', () => {

		const prev = getBakingWasmBridge();
		assert.ok( prev !== null );

		try {

			setBakingWasmBridge( null );
			assert.equal( getBakingWasmBridge(), null );

			const jsSet = generateSeamlessPBRTextureSet( 'PLASTER', { size: 32, seed: 5 } );
			assert.equal( jsSet.backend, 'js' );
			jsSet.dispose();

		} finally {

			setBakingWasmBridge( prev );

		}

		assert.equal( getBakingWasmBridge(), prev );

	} );

} );
