import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	Box3,
	BoxGeometry,
	CatmullRomCurve3,
	MeshStandardMaterial,
	Vector3
} from 'three';

import { PCGScatterVolume } from '../../examples/jsm/scene/PCGScatterVolume.js';

describe( 'UE5 PCGScatterVolume (Spline, Sightline & Hierarchical Set-Dressing)', () => {

	it( 'deterministically excludes spline corridors and places tangent-aligned props along both road edges', () => {

		const roadCurve = new CatmullRomCurve3( [
			new Vector3( - 16, 0, 0 ),
			new Vector3( - 5, 0, 3 ),
			new Vector3( 5, 0, - 3 ),
			new Vector3( 16, 0, 0 )
		] );

		const build = () => new PCGScatterVolume( {
			bounds: { minX: - 18, maxX: 18, minZ: - 18, maxZ: 18 },
			seed: 1337
		} )
			.excludeSpline( roadCurve, 4.0 )
			.addSpecies( 'tree', { minDistance: 2.2, maxCount: 80, priority: 10 } )
			.addSpecies( 'lantern', { scatterInArea: false, scaleRange: [ 1, 1 ] } )
			.includeAlongSpline( 'lantern', roadCurve, {
				spacing: 5.0,
				sideOffset: 'both',
				offset: 2.4,
				alignToTangent: true
			} )
			.evaluate();

		const runA = build();
		const runB = build();

		assert.ok( runA.species.tree.length >= 15, 'Should place trees outside road corridor' );
		assert.ok( runA.species.lantern.length >= 8, 'Should place lanterns along both road edges' );
		assert.strictEqual( runA.species.tree.length, runB.species.tree.length, 'Deterministic count' );

		// Bit-identical coordinates across repeated evaluations
		for ( let i = 0; i < runA.species.tree.length; i ++ ) {

			assert.strictEqual( runA.species.tree[ i ].position.x, runB.species.tree[ i ].position.x );
			assert.strictEqual( runA.species.tree[ i ].position.z, runB.species.tree[ i ].position.z );

		}

		// Verify ZERO trees violate the 2.0m half-width road spline exclusion
		const roadSamples = roadCurve.getSpacedPoints( 120 );

		for ( const tree of runA.species.tree ) {

			let minDist = Infinity;

			for ( const p of roadSamples ) {

				const d = Math.hypot( tree.position.x - p.x, tree.position.z - p.z );
				if ( d < minDist ) minDist = d;

			}

			assert.ok( minDist >= 1.9, `Tree placed inside road exclusion corridor (dist=${ minDist.toFixed( 3 ) })` );

		}

	} );

	it( 'strictly enforces excludeCameraCorridor so zero props obstruct cinema sightlines', () => {

		const camPos = new Vector3( 0, 2, 12 );
		const targetPos = new Vector3( 0, 1, 0 );

		const pcg = new PCGScatterVolume( {
			bounds: new Box3( new Vector3( - 12, - 5, - 12 ), new Vector3( 12, 5, 14 ) ),
			seed: 99
		} )
			.excludeCameraCorridor( camPos, targetPos, 2.5, { cameraClearance: 3.0, targetClearance: 2.5 } )
			.excludeZone( new Vector3( - 6, 0, - 6 ), 2.5 )
			.addSpecies( 'pillar', { minDistance: 1.4, maxCount: 150 } );

		const res = pcg.evaluate();
		assert.ok( res.species.pillar.length >= 20 );
		assert.ok( res.rejected.corridor > 0, 'Must actively reject sightline obstructions' );
		assert.ok( res.rejected.zone > 0, 'Must actively reject zone exclusions' );

		for ( const inst of res.species.pillar ) {

			const x = inst.position.x;
			const z = inst.position.z;

			// Segment (0, 12) -> (0, 0) along X=0, Z in [0, 12]
			const clampedZ = Math.min( 12, Math.max( 0, z ) );
			const segDist = Math.hypot( x, z - clampedZ );
			assert.ok( segDist >= 2.49, `Prop intruded camera sightline corridor: dist=${ segDist.toFixed( 3 ) }` );

			const camDist = Math.hypot( x - camPos.x, z - camPos.z );
			assert.ok( camDist >= 2.99, `Prop intruded camera clearance: dist=${ camDist.toFixed( 3 ) }` );

			const zoneDist = Math.hypot( x + 6, z + 6 );
			assert.ok( zoneDist >= 2.49, `Prop intruded circular zone exclusion: dist=${ zoneDist.toFixed( 3 ) }` );

		}

	} );

	it( 'respects terrain slope, altitude, sinkOffset, avoidSpecies, preferNearSpecies, and builds InstancedMeshes', () => {

		// Steep cliff for x > 6 (slope > 55 deg), gentle rolling meadow elsewhere
		const heightFn = ( x, z ) => {

			if ( x > 6 ) return ( x - 6 ) * 2.2;
			return Math.sin( x * 0.25 ) * 0.5 + Math.cos( z * 0.25 ) * 0.5;

		};

		const geom = new BoxGeometry( 0.5, 1, 0.5 );
		const mat = new MeshStandardMaterial( { color: 0x448844 } );

		const pcg = new PCGScatterVolume( {
			bounds: { minX: - 12, maxX: 12, minZ: - 12, maxZ: 12 },
			seed: 2026,
			heightFn
		} )
			.addSpecies( 'boulder', {
				minDistance: 3.5,
				maxCount: 16,
				priority: 20,
				maxSlopeDeg: 30,
				sinkOffset: 0.15,
				geometry: geom,
				material: mat
			} )
			.addSpecies( 'tree', {
				minDistance: 2.4,
				maxCount: 30,
				priority: 10,
				maxSlopeDeg: 28,
				avoidSpecies: [ { name: 'boulder', radius: 1.8 } ],
				geometry: geom,
				material: mat
			} )
			.addSpecies( 'fern', {
				minDistance: 0.8,
				maxCount: 40,
				priority: 1,
				maxSlopeDeg: 35,
				preferNearSpecies: [ { name: 'boulder', minRadius: 0.6, maxRadius: 2.5 } ],
				geometry: geom,
				material: mat
			} );

		const { group, meshes, result } = pcg.buildInstancedMeshes();

		assert.ok( result.species.boulder.length >= 4 );
		assert.ok( result.species.tree.length >= 6 );
		assert.ok( result.species.fern.length >= 4 );

		// No boulder placed on the steep cliff (x > 6.2) and all grounded with sinkOffset=0.15
		for ( const b of result.species.boulder ) {

			assert.ok( b.position.x <= 6.2, `Boulder placed on steep cliff at x=${ b.position.x }` );
			const expectedY = heightFn( b.position.x, b.position.z ) - 0.15;
			assert.ok( Math.abs( b.position.y - expectedY ) < 1e-4 );

		}

		// Every tree respects avoidSpecies(boulder, 1.8m)
		for ( const t of result.species.tree ) {

			for ( const b of result.species.boulder ) {

				const d = Math.hypot( t.position.x - b.position.x, t.position.z - b.position.z );
				assert.ok( d >= 1.79, `Tree violated avoidSpecies distance to boulder: ${ d.toFixed( 3 ) }` );

			}

		}

		// Every fern lies within [0.6, 2.5] of at least one boulder
		for ( const f of result.species.fern ) {

			const ok = result.species.boulder.some( ( b ) => {

				const d = Math.hypot( f.position.x - b.position.x, f.position.z - b.position.z );
				return d >= 0.59 && d <= 2.51;

			} );
			assert.strictEqual( ok, true, 'Fern must cluster near a boulder' );

		}

		// InstancedMesh batch assembly verified
		assert.strictEqual( group.children.length, 3 );
		assert.strictEqual( meshes.boulder.count, result.species.boulder.length );
		assert.strictEqual( meshes.tree.count, result.species.tree.length );
		assert.strictEqual( meshes.fern.count, result.species.fern.length );

		geom.dispose();
		mat.dispose();

	} );

} );
