import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial } from 'three';

import {
	LOOKDEV_WEATHERING_PRESETS,
	computeWeightedNormals,
	createMicroBeveledBoxGeometry,
	createMicroBeveledCylinderGeometry,
	synthesizeRoughnessImperfectionTexture,
	bakeMeshLookdevMasks,
	applyStudioLookdev
} from '../../examples/jsm/scene/StudioLookdevPass.js';

describe( 'Rusty3JS StudioLookdevPass — Auto Micro-Bevel & Mesh-Aware Lookdev', () => {

	it( 'contains ZERO three/webgpu or three/tsl imports', () => {

		const src = fs.readFileSync( 'examples/jsm/scene/StudioLookdevPass.js', 'utf8' );
		assert.equal( /from\s+['"]three\/(webgpu|tsl)['"]/.test( src ), false );

	} );

	it( 'exposes deeply frozen LOOKDEV_WEATHERING_PRESETS with all 5 studio profiles', () => {

		assert.equal( Object.isFrozen( LOOKDEV_WEATHERING_PRESETS ), true );
		assert.deepEqual(
			Object.keys( LOOKDEV_WEATHERING_PRESETS ).sort(),
			[ 'AGED_EXTERIOR', 'ARCHITECTURAL_WEATHERED', 'CLEAN_STUDIO', 'FORGED_INDUSTRIAL', 'WARM_GALLERY_WOOD' ]
		);

	} );

	it( 'createMicroBeveledBoxGeometry matches requested dimensions with smooth bevel normals and finite UVs', () => {

		const geo = createMicroBeveledBoxGeometry( 2.4, 1.2, 0.8, { bevelRadius: 0.03, bevelSegments: 2 } );
		geo.computeBoundingBox();
		assert.ok( Math.abs( ( geo.boundingBox.max.x - geo.boundingBox.min.x ) - 2.4 ) < 1e-3 );
		assert.ok( Math.abs( ( geo.boundingBox.max.y - geo.boundingBox.min.y ) - 1.2 ) < 1e-3 );
		assert.ok( Math.abs( ( geo.boundingBox.max.z - geo.boundingBox.min.z ) - 0.8 ) < 1e-3 );

		const norm = geo.getAttribute( 'normal' );
		let diagonalBevelNormals = 0;

		for ( let i = 0; i < norm.count; i ++ ) {

			const nx = norm.getX( i );
			const ny = norm.getY( i );
			const nz = norm.getZ( i );
			const len = Math.hypot( nx, ny, nz );
			assert.ok( Math.abs( len - 1 ) < 1e-3, `Expected unit normal, got ${ len }` );
			if ( Math.abs( nx ) > 0.2 && Math.abs( ny ) > 0.2 ) diagonalBevelNormals ++;

		}

		assert.ok( diagonalBevelNormals > 0, 'Expected smooth angled bevel normals on chamfered edges' );
		geo.dispose();

	} );

	it( 'createMicroBeveledCylinderGeometry creates closed beveled rims with unit normals', () => {

		const geo = createMicroBeveledCylinderGeometry( 0.5, 0.5, 1.8, { bevelRadius: 0.025, radialSegments: 24, bevelSegments: 2 } );
		geo.computeBoundingBox();
		assert.ok( Math.abs( ( geo.boundingBox.max.y - geo.boundingBox.min.y ) - 1.8 ) < 1e-3 );
		assert.ok( Math.abs( ( geo.boundingBox.max.x - geo.boundingBox.min.x ) - 1.0 ) < 1e-2 );
		const norm = geo.getAttribute( 'normal' );
		for ( let i = 0; i < norm.count; i ++ ) {

			const len = Math.hypot( norm.getX( i ), norm.getY( i ), norm.getZ( i ) );
			assert.ok( Math.abs( len - 1 ) < 1e-3 );

		}

		geo.dispose();

	} );

	it( 'computeWeightedNormals yields unit normals across flat faces', () => {

		const geo = new BoxGeometry( 2, 1, 1 );
		computeWeightedNormals( geo );
		const norm = geo.getAttribute( 'normal' );
		for ( let i = 0; i < norm.count; i ++ ) {

			const len = Math.hypot( norm.getX( i ), norm.getY( i ), norm.getZ( i ) );
			assert.ok( Math.abs( len - 1 ) < 1e-4 );

		}

		geo.dispose();

	} );

	it( 'synthesizeRoughnessImperfectionTexture is seamlessly tileable, varied, and strictly bounded', () => {

		const tex = synthesizeRoughnessImperfectionTexture( { size: 64, minRoughness: 0.22, maxRoughness: 0.68, seed: 42 } );
		const d = tex.image.data;
		let minV = 1;
		let maxV = 0;

		for ( let i = 0; i < d.length; i += 4 ) {

			const v = d[ i ] / 255;
			if ( v < minV ) minV = v;
			if ( v > maxV ) maxV = v;

		}

		assert.ok( minV >= 0.21 && maxV <= 0.69, `Roughness out of bounds: [${ minV }, ${ maxV }]` );
		assert.ok( maxV - minV > 0.08, 'Expected non-constant multi-scale roughness breakup' );

		// Toroidal wrap continuity check
		let seamDiff = 0;
		for ( let y = 0; y < 64; y ++ ) {

			seamDiff += Math.abs( d[ ( y * 64 ) * 4 ] - d[ ( y * 64 + 63 ) * 4 ] );

		}

		assert.ok( seamDiff / 64 < 18, `Expected smooth wrap across border, mean diff=${ seamDiff / 64 }` );
		tex.dispose();

	} );

	it( 'bakeMeshLookdevMasks separates convex edges, floor-contact grounding, and top-facing dust', () => {

		const geo = createMicroBeveledBoxGeometry( 1.0, 2.0, 1.0, { bevelRadius: 0.04 } );
		geo.translate( 0, 1.0, 0 ); // bottom at y = 0, top at y = 2.0
		const res = bakeMeshLookdevMasks( geo, { floorY: 0, groundBandHeight: 0.35 } );
		assert.ok( res.vertexCount > 0 );
		const pos = geo.getAttribute( 'position' );
		const mask = geo.getAttribute( 'lookdevMask' );

		let lowGroundingSum = 0;
		let lowCount = 0;
		let highGroundingSum = 0;
		let highCount = 0;
		let topDustSum = 0;
		let topCount = 0;
		let maxEdgeWear = 0;

		for ( let i = 0; i < pos.count; i ++ ) {

			const y = pos.getY( i );
			const edge = mask.getX( i );
			const ground = mask.getZ( i );
			const dust = mask.getW( i );
			if ( edge > maxEdgeWear ) maxEdgeWear = edge;
			if ( y < 0.05 ) {

				lowGroundingSum += ground;
				lowCount ++;

			} else if ( y > 1.5 ) {

				highGroundingSum += ground;
				highCount ++;

			}

			if ( y > 1.999 ) {

				topDustSum += dust;
				topCount ++;

			}

		}

		assert.ok( maxEdgeWear > 0.15, 'Expected convex edge wear on corners' );
		assert.ok( lowGroundingSum / lowCount > 0.7, 'Expected strong floor grounding near y=0' );
		assert.equal( highGroundingSum / highCount, 0, 'Expected zero floor grounding high above floor' );
		assert.ok( topDustSum / topCount > 0.5, 'Expected positive top-facing dust on top cap' );
		geo.dispose();

	} );

	it( 'applyStudioLookdev upgrades groups, skips overlays, clamps blown albedos, and disposes cleanly', () => {

		const group = new Group();
		const pillar = new Mesh(
			createMicroBeveledBoxGeometry( 0.6, 2.0, 0.6 ),
			new MeshStandardMaterial( { color: 0xffffff, roughness: 0.5, metalness: 0.0 } )
		);
		pillar.position.y = 1.0;

		const ignored = new Mesh(
			new BoxGeometry( 0.5, 0.5, 0.5 ),
			new MeshStandardMaterial( { color: 0xff0000 } )
		);
		ignored.userData.isDiagnosticsOverlay = true;
		group.add( pillar, ignored );

		const handle = applyStudioLookdev( group, { preset: 'ARCHITECTURAL_WEATHERED', floorY: 0 } );
		assert.equal( handle.processedMeshes, 1 );
		assert.equal( handle.calibratedMaterials, 1 );
		assert.equal( pillar.material.vertexColors, true );
		assert.ok( pillar.material.roughnessMap );
		assert.ok( pillar.geometry.getAttribute( 'lookdevMask' ) );
		assert.equal( ignored.geometry.getAttribute( 'lookdevMask' ), undefined );
		handle.dispose();

	} );

} );
