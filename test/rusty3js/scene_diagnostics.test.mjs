import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	BackSide,
	Bone,
	BoxGeometry,
	BufferAttribute,
	Group,
	InstancedMesh,
	Line,
	LineBasicMaterial,
	Matrix4,
	Mesh,
	MeshBasicMaterial,
	MeshStandardMaterial,
	PerspectiveCamera,
	PlaneGeometry,
	Points,
	PointsMaterial,
	Scene,
	Skeleton,
	SkinnedMesh,
	SphereGeometry,
	Sprite,
	SpriteMaterial,
	TorusKnotGeometry,
	Vector3
} from 'three';

import {
	DIAGNOSTIC_SEVERITY,
	trianglesIntersect3D,
	detectCameraBlockage,
	auditCameraTrackBlockage,
	detectMeshPhasing,
	auditAnimationPhasing,
	diagnoseSceneIntegrity,
	SceneDiagnosticsOverlay
} from '../../examples/jsm/scene/SceneDiagnostics.js';

function makeBox( name, w, h, d, x = 0, y = 0, z = 0, matOptions = {} ) {

	const geo = new BoxGeometry( w, h, d );
	const mat = new MeshStandardMaterial( { color: 0xcccccc, ...matOptions } );
	const mesh = new Mesh( geo, mat );
	mesh.name = name;
	mesh.position.set( x, y, z );
	return mesh;

}

function makeArchway( name = 'Archway' ) {

	const group = new Group();
	group.name = name;

	// Concave U-shaped archway: opening spans x in [-1, 1], y in [0, 2.5], z in [-0.5, 0.5]
	const leftPillar = makeBox( 'LeftPillar', 0.5, 3.0, 1.0, - 1.25, 1.5, 0 );
	const rightPillar = makeBox( 'RightPillar', 0.5, 3.0, 1.0, 1.25, 1.5, 0 );
	const topLintel = makeBox( 'TopLintel', 3.0, 0.5, 1.0, 0, 2.75, 0 );

	group.add( leftPillar, rightPillar, topLintel );
	return group;

}

describe( 'Rusty3JS SceneDiagnostics — trianglesIntersect3D() exact narrowphase primitive', () => {

	it( 'detects crossing, coplanar, touching, disjoint, and degenerate 3D triangles accurately', () => {

		// 1. Cleanly piercing perpendicular triangles
		const a0 = new Vector3( - 1, 0, 0 );
		const a1 = new Vector3( 1, 0, 0 );
		const a2 = new Vector3( 0, 0, 2 );

		const b0 = new Vector3( 0, - 1, 0.5 );
		const b1 = new Vector3( 0, 1, 0.5 );
		const b2 = new Vector3( 0, 0, 1.5 );

		assert.strictEqual( trianglesIntersect3D( a0, a1, a2, b0, b1, b2 ), true );

		// 2. Disjoint separated triangles (parallel planes)
		const c0 = [ - 1, 0.5, 0 ];
		const c1 = [ 1, 0.5, 0 ];
		const c2 = [ 0, 0.5, 2 ];
		assert.strictEqual( trianglesIntersect3D( a0, a1, a2, c0, c1, c2 ), false );

		// 3. Coplanar overlapping triangles (XY plane)
		assert.strictEqual(
			trianglesIntersect3D(
				[ 0, 0, 0 ], [ 2, 0, 0 ], [ 0, 2, 0 ],
				[ 0.5, 0.5, 0 ], [ 2.5, 0.5, 0 ], [ 0.5, 2.5, 0 ]
			),
			true
		);

		// 4. Coplanar one-inside-another triangles
		assert.strictEqual(
			trianglesIntersect3D(
				[ - 2, - 2, 0 ], [ 4, - 2, 0 ], [ - 2, 4, 0 ],
				[ 0, 0, 0 ], [ 0.5, 0, 0 ], [ 0, 0.5, 0 ]
			),
			true
		);

		// 5. Coplanar disjoint triangles
		assert.strictEqual(
			trianglesIntersect3D(
				[ 0, 0, 0 ], [ 1, 0, 0 ], [ 0, 1, 0 ],
				[ 2, 0, 0 ], [ 3, 0, 0 ], [ 2, 1, 0 ]
			),
			false
		);

		// 6. Non-coplanar whose planes intersect, but segments miss each other
		assert.strictEqual(
			trianglesIntersect3D(
				[ - 1, 0, 0 ], [ 1, 0, 0 ], [ 0, 0, 1 ],
				[ 0, - 1, 3 ], [ 0, 1, 3 ], [ 0, 0, 4 ]
			),
			false
		);

		// 7. Degenerate zero-area triangle returns false cleanly
		assert.strictEqual(
			trianglesIntersect3D(
				[ 0, 0, 0 ], [ 0, 0, 0 ], [ 0, 0, 0 ],
				[ - 1, - 1, 0 ], [ 1, - 1, 0 ], [ 0, 1, 0 ]
			),
			false
		);

	} );

} );

describe( 'Rusty3JS SceneDiagnostics — Camera Blockage Detection', () => {

	it( '1. reports CLEAR when camera sightline to hero subject is unobstructed (even with backdrop wall behind hero)', () => {

		const scene = new Scene();
		const hero = makeBox( 'Hero', 1, 2, 1, 0, 1, 0 );
		const backdrop = makeBox( 'BackdropWall', 10, 5, 0.2, 0, 2.5, - 0.8 );
		const floor = makeBox( 'Floor', 20, 0.2, 20, 0, - 0.1, 0 );
		scene.add( hero, backdrop, floor );

		const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
		camera.position.set( 0, 1.5, 6 );
		camera.lookAt( 0, 1, 0 );

		const report = detectCameraBlockage( scene, camera, hero );

		assert.strictEqual( report.blocked, false );
		assert.strictEqual( report.lensInsideSolid, false );
		assert.strictEqual( report.severity, DIAGNOSTIC_SEVERITY.CLEAR );
		assert.strictEqual( report.occludedFraction, 0 );
		assert.strictEqual( report.blockedRayCount, 0 );
		assert.strictEqual( report.clearRayCount, report.totalRays );
		assert.ok( report.totalRays >= 9 && report.totalRays <= 13 );
		assert.strictEqual( report.blockers.length, 0 );
		assert.strictEqual( report.suggestedFix, 'Clear' );
		assert.ok( report.lensClearance > 4.0 );
		assert.ok( report.summary.includes( 'CLEAR' ) );

	} );

	it( '2. detects WallPillar directly between camera and hero as BLOCKED with high occludedFraction', () => {

		const scene = new Scene();
		const hero = makeBox( 'Hero', 1, 2, 1, 0, 1, 0 );
		const pillar = makeBox( 'WallPillar', 2.5, 4, 0.5, 0, 2, 3 );
		scene.add( hero, pillar );

		const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
		camera.position.set( 0, 1.5, 6 );
		camera.lookAt( 0, 1, 0 );

		const report = detectCameraBlockage( scene, camera, hero );

		assert.strictEqual( report.blocked, true );
		assert.strictEqual( report.lensInsideSolid, false );
		assert.strictEqual( report.severity, DIAGNOSTIC_SEVERITY.BLOCKED );
		assert.ok( report.occludedFraction > 0.7, `Expected occludedFraction > 0.7, got ${ report.occludedFraction }` );
		assert.strictEqual( report.blockers.length, 1 );
		assert.strictEqual( report.blockers[ 0 ].name, 'WallPillar' );
		assert.strictEqual( report.blockers[ 0 ].object, pillar );
		assert.strictEqual( report.blockers[ 0 ].uuid, pillar.uuid );
		assert.ok( Math.abs( report.blockers[ 0 ].minDistance - 2.75 ) < 0.25 );
		assert.ok( report.suggestedFix.includes( 'WallPillar' ) );
		assert.ok( report.suggestedFix.includes( 'Hero' ) );

		// Rays array contains valid hit info
		const blockedRay = report.rays.find( ( r ) => r.blocked );
		assert.ok( blockedRay );
		assert.strictEqual( blockedRay.blockerName, 'WallPillar' );
		assert.strictEqual( blockedRay.hitPoint.length, 3 );
		assert.ok( blockedRay.hitDistance < 3.5 );

	} );

	it( '3. handles PARTIAL_OCCLUSION vs BLOCKED threshold, ignore exclusions, and skips transparent non-depthWrite VFX & helpers', () => {

		const scene = new Scene();
		const hero = makeBox( 'Hero', 2.0, 2.0, 1.0, 0, 1, 0 );

		// Small obstacle positioned inside the right edge of the sightline cone (clips ~1-2 of 13 rays)
		const cornerPost = makeBox( 'CornerPost', 0.22, 0.45, 0.2, 0.42, 1.0, 2.5 );

		// Transparent non-depthWrite VFX fog sheet directly in front of Hero -> MUST be ignored!
		const vfxFog = makeBox( 'VolumetricFog', 6, 4, 0.1, 0, 1.5, 3.5, {
			transparent: true,
			opacity: 0.35,
			depthWrite: false
		} );

		// Invisible wall directly in front -> MUST be ignored!
		const hiddenWall = makeBox( 'HiddenWall', 6, 4, 0.2, 0, 1.5, 4.0 );
		hiddenWall.visible = false;

		// userData.ignoreCameraBlockage -> MUST be ignored!
		const flaggedGlass = makeBox( 'StudioWindow', 6, 4, 0.1, 0, 1.5, 4.5 );
		flaggedGlass.userData.ignoreCameraBlockage = true;

		// Non-mesh helpers (Sprite, Points, Line) directly in front -> MUST be ignored!
		const sprite = new Sprite( new SpriteMaterial( { color: 0xffffff } ) );
		sprite.position.set( 0, 1, 3 );
		sprite.scale.set( 5, 5, 1 );

		const pts = new Points( new BoxGeometry( 4, 4, 0.1 ), new PointsMaterial( { size: 0.2 } ) );
		pts.position.set( 0, 1, 3.2 );

		const line = new Line( new BoxGeometry( 4, 4, 0.1 ), new LineBasicMaterial() );
		line.position.set( 0, 1, 3.3 );

		scene.add( hero, cornerPost, vfxFog, hiddenWall, flaggedGlass, sprite, pts, line );

		const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
		camera.position.set( 0, 1, 6 );
		camera.lookAt( 0, 1, 0 );

		// Default blockThreshold = 0.25 -> partial occlusion only (not blocked)
		const partialReport = detectCameraBlockage( scene, camera, hero );
		assert.ok( partialReport.blockedRayCount > 0 && partialReport.occludedFraction < 0.25,
			`Expected partial occlusion fraction in (0, 0.25), got ${ partialReport.occludedFraction }` );
		assert.strictEqual( partialReport.blocked, false );
		assert.strictEqual( partialReport.severity, DIAGNOSTIC_SEVERITY.PARTIAL_OCCLUSION );
		assert.strictEqual( partialReport.blockers.length, 1 );
		assert.strictEqual( partialReport.blockers[ 0 ].name, 'CornerPost' );

		// Stricter blockThreshold = 0.05 -> flips to BLOCKED
		const strictReport = detectCameraBlockage( scene, camera, hero, { blockThreshold: 0.05 } );
		assert.strictEqual( strictReport.blocked, true );
		assert.strictEqual( strictReport.severity, DIAGNOSTIC_SEVERITY.BLOCKED );

		// Explicit options.ignore excludes CornerPost completely -> CLEAR
		const ignoredReport = detectCameraBlockage( scene, camera, hero, { ignore: [ cornerPost ] } );
		assert.strictEqual( ignoredReport.blocked, false );
		assert.strictEqual( ignoredReport.severity, DIAGNOSTIC_SEVERITY.CLEAR );
		assert.strictEqual( ignoredReport.blockers.length, 0 );

	} );

	it( '4. detects camera buried inside a FrontSide solid cube as LENS_INSIDE_GEOMETRY (and ignores BackSide sky dome)', () => {

		const scene = new Scene();
		const hero = makeBox( 'Hero', 1, 2, 1, 0, 1, 0 );

		// Inverted BackSide sky dome enclosing the entire scene -> MUST NOT trigger LENS_INSIDE_GEOMETRY
		const skyDome = new Mesh(
			new SphereGeometry( 50, 16, 12 ),
			new MeshBasicMaterial( { color: 0x87ceeb, side: BackSide } )
		);
		skyDome.name = 'SkyDome';
		scene.add( skyDome, hero );

		const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
		camera.position.set( 0, 1.5, 6 );
		camera.lookAt( 0, 1, 0 );

		const skyOnlyReport = detectCameraBlockage( scene, camera, hero );
		assert.strictEqual( skyOnlyReport.lensInsideSolid, false );
		assert.strictEqual( skyOnlyReport.blocked, false );
		assert.strictEqual( skyOnlyReport.severity, DIAGNOSTIC_SEVERITY.CLEAR );

		// Now place a solid FrontSide cube directly enclosing camera.position
		const solidCube = makeBox( 'SolidWallBlock', 2, 2, 2, 0, 1.5, 6 );
		scene.add( solidCube );

		const buriedReport = detectCameraBlockage( scene, camera, hero );
		assert.strictEqual( buriedReport.lensInsideSolid, true );
		assert.strictEqual( buriedReport.blocked, true );
		assert.strictEqual( buriedReport.lensClearance, 0 );
		assert.strictEqual( buriedReport.occludedFraction, 1 );
		assert.strictEqual( buriedReport.severity, DIAGNOSTIC_SEVERITY.LENS_INSIDE_GEOMETRY );
		assert.strictEqual( buriedReport.blockers[ 0 ].name, 'SolidWallBlock' );
		assert.ok( buriedReport.suggestedFix.includes( 'SolidWallBlock' ) );

	} );

	it( 'supports Vector3, [x, y, z], Array<Object3D>, and null (near-lens forward probe) targets', () => {

		const scene = new Scene();
		const heroA = makeBox( 'HeroA', 1, 1, 1, - 2, 1, 0 );
		const heroB = makeBox( 'HeroB', 1, 1, 1, 2, 1, 0 );
		const nearCard = makeBox( 'NearCard', 1, 1, 0.04, 0, 1, 4.9 );
		scene.add( heroA, heroB, nearCard );

		const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
		camera.position.set( 0, 1, 5.0 );
		camera.lookAt( 0, 1, 0 );

		// null target detects near-lens obstruction at 0.08m (< minClearance 0.15m)
		const nearReport = detectCameraBlockage( scene, camera, null );
		assert.strictEqual( nearReport.blocked, true );
		assert.ok( nearReport.lensClearance < 0.15 );
		assert.strictEqual( nearReport.blockers[ 0 ].name, 'NearCard' );

		// Remove near card and test Vector3, tuple, and multi-subject array
		scene.remove( nearCard );
		const vecReport = detectCameraBlockage( scene, camera, new Vector3( 0, 1, 0 ) );
		assert.strictEqual( vecReport.blocked, false );
		assert.strictEqual( vecReport.totalRays, 1 );

		const tupleReport = detectCameraBlockage( scene, camera, [ 0, 1, 0 ] );
		assert.strictEqual( tupleReport.blocked, false );
		assert.strictEqual( tupleReport.totalRays, 1 );

		const multiReport = detectCameraBlockage( scene, camera, [ heroA, heroB ] );
		assert.strictEqual( multiReport.blocked, false );
		assert.ok( multiReport.totalRays >= 18 );

	} );

	it( '5. audits animated camera track sweep and identifies exact blocked frame range', () => {

		const scene = new Scene();
		const hero = makeBox( 'Hero', 1, 2, 1, 0, 1, 0 );
		const pillar = makeBox( 'CenterPillar', 1.2, 4, 0.6, 0, 2, 3 );
		scene.add( hero, pillar );

		const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );

		// Dolly camera horizontally from x = -4 to x = +4 across t in [0, 1]
		// Passes directly behind CenterPillar near t = 0.5!
		const audit = auditCameraTrackBlockage(
			scene,
			camera,
			hero,
			( t ) => {

				camera.position.set( - 4 + t * 8, 1.5, 6 );
				camera.lookAt( 0, 1, 0 );

			},
			{ startTime: 0, endTime: 1, sampleCount: 11 }
		);

		assert.strictEqual( audit.passed, false );
		assert.strictEqual( audit.totalFrames, 11 );
		assert.ok( audit.blockedFrameCount >= 1 && audit.blockedFrameCount < 11 );
		assert.ok( audit.maxOccludedFraction > 0.7 );
		assert.ok( audit.worstFrame !== null );
		assert.strictEqual( audit.worstFrame.primaryBlocker, 'CenterPillar' );
		assert.strictEqual( audit.worstFrame.frame, 5 ); // t = 0.5 (x = 0)
		assert.strictEqual( audit.blockedFrames.some( ( f ) => f.frame === 5 ), true );
		assert.strictEqual( audit.blockedFrames.some( ( f ) => f.frame === 0 ), false );
		assert.strictEqual( audit.blockedFrames.some( ( f ) => f.frame === 10 ), false );
		assert.ok( audit.summary.includes( 'FAIL' ) );

	} );

	it( 'avoids false lensInsideSolid on diagonal open planes and resolves named parent group for unnamed child meshes', () => {

		const scene = new Scene();
		const hero = makeBox( 'Hero', 1, 1, 1, 0, 1, 0 );

		// Large diagonal open plane whose world AABB contains camera.position (camera is NOT inside a closed solid!)
		const diagPlane = new Mesh(
			new PlaneGeometry( 10, 10 ),
			new MeshStandardMaterial()
		);
		diagPlane.name = 'DiagonalBackdrop';
		diagPlane.position.set( 0, 1, - 3 );
		diagPlane.rotation.set( Math.PI / 4, Math.PI / 4, 0 );
		scene.add( hero, diagPlane );

		const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
		camera.position.set( 0, 1, 5 );
		camera.lookAt( 0, 1, 0 );

		const openRep = detectCameraBlockage( scene, camera, hero );
		assert.strictEqual( openRep.lensInsideSolid, false );
		assert.strictEqual( openRep.blocked, false );

		// Named Group containing an unnamed child Mesh blocking the camera
		const wallGroup = new Group();
		wallGroup.name = 'UnnamedChildWallGroup';
		const unnamedMesh = new Mesh( new BoxGeometry( 2, 3, 0.4 ), new MeshStandardMaterial() );
		unnamedMesh.position.set( 0, 1, 2.5 );
		wallGroup.add( unnamedMesh );
		scene.add( wallGroup );

		const groupRep = detectCameraBlockage( scene, camera, hero );
		assert.strictEqual( groupRep.blocked, true );
		assert.strictEqual( groupRep.blockers[ 0 ].name, 'UnnamedChildWallGroup' );
		assert.strictEqual( groupRep.blockers[ 0 ].object, wallGroup );

	} );

} );

describe( 'Rusty3JS SceneDiagnostics — Mesh Phasing / Interpenetration & Floor Sinking', () => {

	it( '6. detects two intersecting cubes with accurate penetration depth, contact center, and separation normal', () => {

		const scene = new Scene();
		// CubeA: x in [-0.5, 0.5], y in [0, 1], z in [-0.5, 0.5]
		const cubeA = makeBox( 'CubeA', 1, 1, 1, 0, 0.5, 0 );
		// CubeB: x in [0.1, 1.1], y in [0.1, 1.1], z in [-0.4, 0.6] -> overlaps 0.4m along X
		const cubeB = makeBox( 'CubeB', 1, 1, 1, 0.6, 0.6, 0.1 );
		scene.add( cubeA, cubeB );

		const report = detectMeshPhasing( scene );

		assert.strictEqual( report.hasPhasing, true );
		assert.strictEqual( report.pairCount, 1 );
		assert.strictEqual( report.floorSinkCount, 0 );

		const pair = report.pairs[ 0 ];
		assert.strictEqual( pair.nameA, 'CubeA' );
		assert.strictEqual( pair.nameB, 'CubeB' );
		assert.ok( pair.intersectionCount > 0 );
		assert.ok( Math.abs( pair.penetrationDepth - 0.4 ) < 0.05,
			`Expected penetrationDepth ~0.4, got ${ pair.penetrationDepth }` );
		assert.ok( pair.contactCenter[ 0 ] >= 0.05 && pair.contactCenter[ 0 ] <= 0.55 );
		assert.deepStrictEqual( pair.separationNormal, [ 1, 0, 0 ] );
		assert.strictEqual( pair.severity, DIAGNOSTIC_SEVERITY.DEEP_EMBED );

		// Also verify aligned coplanar-face overlap (exact same Y/Z extents, sliding along X by 0.35m)
		const sceneAligned = new Scene();
		const box1 = makeBox( 'Box1', 1, 1, 1, 0, 0.5, 0 );
		const box2 = makeBox( 'Box2', 1, 1, 1, 0.65, 0.5, 0 );
		sceneAligned.add( box1, box2 );

		const alignedRep = detectMeshPhasing( sceneAligned );
		assert.strictEqual( alignedRep.hasPhasing, true );
		assert.strictEqual( alignedRep.pairCount, 1 );
		assert.ok( Math.abs( alignedRep.pairs[ 0 ].penetrationDepth - 0.35 ) < 0.05 );

		// Complete enclosure (small cube completely buried inside large cube)
		const sceneBuried = new Scene();
		sceneBuried.add( makeBox( 'OuterVault', 3, 3, 3, 0, 1.5, 0 ) );
		sceneBuried.add( makeBox( 'InnerRelic', 0.4, 0.4, 0.4, 0, 1.5, 0 ) );
		const buriedRep = detectMeshPhasing( sceneBuried );
		assert.strictEqual( buriedRep.hasPhasing, true );
		assert.strictEqual( buriedRep.pairs[ 0 ].severity, DIAGNOSTIC_SEVERITY.DEEP_EMBED );

	} );

	it( '7. reports ZERO false positives for flush resting contact on a solid floor or PlaneGeometry floor (y = 0)', () => {

		// Case A: Solid floor slab top at y = 0, box height 1 at y = 0.5 (bottom flush at y = 0)
		const sceneA = new Scene();
		const floorSlab = makeBox( 'StudioFloor', 20, 0.2, 20, 0, - 0.1, 0 );
		floorSlab.userData.isFloor = true;
		const crate = makeBox( 'Crate', 1, 1, 1, 0, 0.5, 0 );
		// Adjacent crate touching flush side-by-side at x = 0.5
		const crateNext = makeBox( 'CrateNext', 1, 1, 1, 1.0, 0.5, 0 );
		sceneA.add( floorSlab, crate, crateNext );

		const repA = detectMeshPhasing( sceneA, { floorY: 0 } );
		assert.strictEqual( repA.hasPhasing, false );
		assert.strictEqual( repA.pairCount, 0 );
		assert.strictEqual( repA.floorSinkCount, 0 );

		// Case B: Zero-thickness PlaneGeometry floor at y = 0
		const sceneB = new Scene();
		const planeFloor = new Mesh(
			new PlaneGeometry( 20, 20 ),
			new MeshStandardMaterial( { color: 0x808080 } )
		);
		planeFloor.name = 'GroundPlane';
		planeFloor.rotation.x = - Math.PI / 2;
		const crateOnPlane = makeBox( 'CrateOnPlane', 1, 1, 1, 0, 0.5, 0 );
		sceneB.add( planeFloor, crateOnPlane );

		const repB = detectMeshPhasing( sceneB, { floorY: 0 } );
		assert.strictEqual( repB.hasPhasing, false );
		assert.strictEqual( repB.pairCount, 0 );
		assert.strictEqual( repB.floorSinkCount, 0 );

		// Case C: Crate slicing THROUGH PlaneGeometry floor -> MUST detect phasing!
		crateOnPlane.position.y = 0.2; // spans y in [-0.3, 0.7] across y = 0 plane
		const repSlicing = detectMeshPhasing( sceneB );
		assert.strictEqual( repSlicing.hasPhasing, true );
		assert.strictEqual( repSlicing.pairCount, 1 );
		assert.ok( Math.abs( repSlicing.pairs[ 0 ].penetrationDepth - 0.3 ) < 0.05 );

	} );

	it( '8. reports ZERO false positives for sphere floating cleanly inside concave U-shaped archway (overlapping outer AABBs)', () => {

		const scene = new Scene();
		const archway = makeArchway( 'StoneArchway' );

		// Sphere floating cleanly inside the hollow opening (x in [-0.45, 0.45], y in [0.75, 1.65], z in [-0.45, 0.45])
		// Outer Box3 of StoneArchway is x in [-1.5, 1.5], y in [0, 3], z in [-0.5, 0.5] -> 100% overlapping AABB!
		const sphere = new Mesh(
			new SphereGeometry( 0.45, 16, 12 ),
			new MeshStandardMaterial( { color: 0x44aaff } )
		);
		sphere.name = 'FloatingOrb';
		sphere.position.set( 0, 1.2, 0 );

		scene.add( archway, sphere );

		const cleanReport = detectMeshPhasing( scene );
		assert.strictEqual( cleanReport.hasPhasing, false );
		assert.strictEqual( cleanReport.pairCount, 0 );

		// Now shift the sphere so it genuinely slices into the LeftPillar (x in [-1.5, -1.0])
		sphere.position.set( - 0.9, 1.2, 0 );
		const hitReport = detectMeshPhasing( scene );
		assert.strictEqual( hitReport.hasPhasing, true );
		assert.strictEqual( hitReport.pairCount, 1 );
		assert.strictEqual( hitReport.pairs[ 0 ].nameA, 'StoneArchway' );
		assert.strictEqual( hitReport.pairs[ 0 ].nameB, 'FloatingOrb' );
		assert.ok( hitReport.pairs[ 0 ].penetrationDepth > 0.3 );

	} );

	it( 'handles rotated separated cubes (overlapping AABBs, no intersection), flush box on concave shelf, high-poly stride cap, and empty scene', () => {

		// 1. Two 45-degree rotated cubes whose world AABBs overlap, yet true 3D geometry is cleanly separated
		const rotScene = new Scene();
		const rotA = makeBox( 'RotA', 1, 1, 1, 0, 0.5, 0 );
		rotA.rotation.y = Math.PI / 4;
		const rotB = makeBox( 'RotB', 1, 1, 1, 1.15, 0.5, 1.15 );
		rotB.rotation.y = Math.PI / 4;
		rotScene.add( rotA, rotB );

		// World AABBs overlap: half-diagonal is 0.707, so rotA spans [-0.707, 0.707], rotB spans [0.443, 1.857]
		// True face-to-face distance along diagonal is sqrt(1.15^2 + 1.15^2) - 1.0 = 0.626m (cleanly separated!)
		const rotClearRep = detectMeshPhasing( rotScene );
		assert.strictEqual( rotClearRep.hasPhasing, false );
		assert.strictEqual( rotClearRep.pairCount, 0 );

		// Move rotB in so it actually slices into rotA
		rotB.position.set( 0.5, 0.5, 0.5 );
		const rotHitRep = detectMeshPhasing( rotScene );
		assert.strictEqual( rotHitRep.hasPhasing, true );
		assert.strictEqual( rotHitRep.pairCount, 1 );

		// 2. Box resting flush at y = 0 inside a concave U-shelf (shelf walls extend to y = 2 -> overlapping outer AABBs on all 3 axes!)
		const shelfScene = new Scene();
		const shelf = new Group();
		shelf.name = 'ConcaveShelf';
		shelf.add( makeBox( 'ShelfFloor', 2.2, 0.1, 1.0, 0, - 0.05, 0 ) );
		shelf.add( makeBox( 'ShelfLeft', 0.1, 2.0, 1.0, - 1.05, 1.0, 0 ) );
		shelf.add( makeBox( 'ShelfRight', 0.1, 2.0, 1.0, 1.05, 1.0, 0 ) );
		const bookBox = makeBox( 'BookBox', 0.8, 0.8, 0.8, 0, 0.4, 0 ); // bottom flush at y = 0!
		shelfScene.add( shelf, bookBox );

		const shelfRep = detectMeshPhasing( shelfScene );
		assert.strictEqual( shelfRep.hasPhasing, false );
		assert.strictEqual( shelfRep.pairCount, 0 );

		// 3. High-poly mesh (> maxTrianglesPerMesh) triggers uniform stride sampling and stays fast & accurate
		const denseScene = new Scene();
		const hiSphere = new Mesh( new SphereGeometry( 1, 96, 64 ), new MeshStandardMaterial() ); // ~12,000 tris
		hiSphere.name = 'DenseSphere';
		hiSphere.position.set( 0, 1, 0 );
		const post = makeBox( 'Post', 0.5, 2, 0.5, 0.7, 1, 0 );
		denseScene.add( hiSphere, post );

		const denseRep = detectMeshPhasing( denseScene, { maxTrianglesPerMesh: 2000 } );
		assert.strictEqual( denseRep.hasPhasing, true );
		assert.strictEqual( denseRep.pairCount, 1 );

		// 4. Empty scene passes cleanly without errors
		const emptyScene = new Scene();
		const cam = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
		cam.position.set( 0, 1, 5 );
		const emptyDiag = diagnoseSceneIntegrity( emptyScene, cam, { floorY: 0 } );
		assert.strictEqual( emptyDiag.passed, true );
		assert.strictEqual( emptyDiag.issueCount, 0 );
		assert.strictEqual( emptyDiag.blockage.severity, DIAGNOSTIC_SEVERITY.CLEAR );
		assert.strictEqual( emptyDiag.phasing.hasPhasing, false );

	} );

	it( 'compares detailed meshes as it compares simple ones', () => {

		const material = new MeshStandardMaterial();
		const place = ( geometry, x, y = 0, z = 0 ) => {

			const mesh = new Mesh( geometry, material );
			mesh.position.set( x, y, z );
			return mesh;

		};

		// Many triangles that cross
		const knot = new TorusKnotGeometry( 1, 0.3, 100, 20 );
		const crossing = detectMeshPhasing( [ place( knot, 0 ), place( knot, 0.4 ) ] );
		assert.strictEqual( crossing.pairs[ 0 ].intersectionCount, 693 );
		assert.ok( Math.abs( crossing.pairs[ 0 ].penetrationDepth - 1.5985351204872131 ) < 1e-9 );
		assert.ok( Math.abs( crossing.pairs[ 0 ].contactCenter[ 0 ] - 0.22002813905739393 ) < 1e-9 );

		// Close to each other, and one inside of the other
		const ball = new SphereGeometry( 1, 200, 120 );
		assert.strictEqual( detectMeshPhasing( [ place( ball, 0 ), place( ball, 1.5, 1.5, 0.5 ) ] ).pairCount, 0 );
		const inside = detectMeshPhasing( [ place( ball, 0 ), place( new SphereGeometry( 0.2, 12, 8 ), 0.3, 0.2, 0.1 ) ] );
		assert.strictEqual( inside.pairs[ 0 ].severity, DIAGNOSTIC_SEVERITY.DEEP_EMBED );

	} );

	it( 'compares skinned meshes in their pose', () => {

		const geometry = new BoxGeometry( 0.4, 2, 0.4, 1, 8, 1 );
		const { position } = geometry.attributes;
		const indices = new Uint16Array( position.count * 4 ), weights = new Float32Array( position.count * 4 );

		for ( let i = 0; i < position.count; i ++ ) {

			indices[ 4 * i ] = position.getY( i ) > 0 ? 1 : 0;
			weights[ 4 * i ] = 1;

		}

		geometry.setAttribute( 'skinIndex', new BufferAttribute( indices, 4 ) );
		geometry.setAttribute( 'skinWeight', new BufferAttribute( weights, 4 ) );

		const mesh = new SkinnedMesh( geometry, new MeshStandardMaterial() );
		const root = new Bone(), upper = new Bone();
		root.add( upper );
		mesh.add( root );
		mesh.bind( new Skeleton( [ root, upper ] ) );

		const scene = new Scene();
		scene.add( mesh, makeBox( 'Lamp', 0.4, 0.4, 0.4, 0.7, 0, 0 ) );
		assert.strictEqual( detectMeshPhasing( scene ).pairCount, 0 );

		upper.rotation.z = - Math.PI / 2;
		assert.strictEqual( detectMeshPhasing( scene ).pairCount, 1 );

	} );

	it( 'groups sub-meshes under logical parents by default, respects includeSelfParts, VFX, ignorePhasing, and InstancedMesh', () => {

		const scene = new Scene();

		// Character group with overlapping torso + arm (normal character joint overlap)
		const character = new Group();
		character.name = 'HeroCharacter';
		character.add( makeBox( 'Torso', 0.6, 1.0, 0.4, 0, 1.0, 0 ) );
		character.add( makeBox( 'RightArm', 0.5, 0.25, 0.25, 0.35, 1.2, 0 ) );
		scene.add( character );

		// Transparent non-depthWrite VFX aura overlapping character -> skipped
		const aura = makeBox( 'MagicAura', 2, 2, 2, 0, 1, 0, {
			transparent: true,
			opacity: 0.2,
			depthWrite: false
		} );
		scene.add( aura );

		// Default: internal parts of HeroCharacter do NOT self-collide
		const groupedRep = detectMeshPhasing( scene );
		assert.strictEqual( groupedRep.hasPhasing, false );

		// includeSelfParts: true DOES catch Torso <-> RightArm overlap
		const selfPartsRep = detectMeshPhasing( scene, { includeSelfParts: true } );
		assert.strictEqual( selfPartsRep.hasPhasing, true );
		assert.strictEqual( selfPartsRep.pairCount, 1 );

		// InstancedMesh intersecting another mesh
		const instScene = new Scene();
		const instMesh = new InstancedMesh(
			new BoxGeometry( 1, 1, 1 ),
			new MeshStandardMaterial(),
			2
		);
		instMesh.name = 'InstancedCrates';
		instMesh.setMatrixAt( 0, new Matrix4().makeTranslation( 0, 0.5, 0 ) );
		instMesh.setMatrixAt( 1, new Matrix4().makeTranslation( 5, 0.5, 0 ) );
		const obstacle = makeBox( 'Obstacle', 1, 1, 1, 5.4, 0.6, 0.1 );
		instScene.add( instMesh, obstacle );

		const instRep = detectMeshPhasing( instScene );
		assert.strictEqual( instRep.hasPhasing, true );
		assert.strictEqual( instRep.pairCount, 1 );

	} );

	it( '9. detects floor-sinking objects below floorY while excluding flat floor planes', () => {

		const scene = new Scene();

		// Flat floor plane slightly below y=0 (thickness 0 < 0.05 and matches /floor|ground|terrain/i) -> excluded
		const floor = new Mesh( new PlaneGeometry( 20, 20 ), new MeshStandardMaterial() );
		floor.name = 'FloorPlane';
		floor.rotation.x = - Math.PI / 2;
		floor.position.y = - 0.03;

		// Healthy crate sitting at y = 0.5 (min.y = 0)
		const goodCrate = makeBox( 'GoodCrate', 1, 1, 1, - 3, 0.5, 0 );

		// Sunk crate centered at y = -0.3 (height 1 -> min.y = -0.8 -> sinkDepth = 0.8)
		const sunkCrate = makeBox( 'SunkCrate', 1, 1, 1, 3, - 0.3, 0 );

		scene.add( floor, goodCrate, sunkCrate );

		const report = detectMeshPhasing( scene, { floorY: 0, floorTolerance: 0.02 } );

		assert.strictEqual( report.hasPhasing, true );
		assert.strictEqual( report.floorSinkCount, 1 );
		assert.strictEqual( report.floorSinking.length, 1 );
		assert.strictEqual( report.floorSinking[ 0 ].name, 'SunkCrate' );
		assert.strictEqual( report.floorSinking[ 0 ].object, sunkCrate );
		assert.strictEqual( report.floorSinking[ 0 ].floorY, 0 );
		assert.ok( Math.abs( report.floorSinking[ 0 ].lowestY - ( - 0.8 ) ) < 1e-5 );
		assert.ok( Math.abs( report.floorSinking[ 0 ].sinkDepth - 0.8 ) < 1e-5 );

	} );

} );

describe( 'Rusty3JS SceneDiagnostics — auditAnimationPhasing, diagnoseSceneIntegrity, and SceneDiagnosticsOverlay', () => {

	it( '10. audits animated phasing frames, runs unified diagnoseSceneIntegrity, and builds/updates/disposes SceneDiagnosticsOverlay without self-detection', () => {

		const scene = new Scene();
		const wall = makeBox( 'StudioWall', 0.6, 3, 2, 0, 1.5, 0 );
		const mover = makeBox( 'MovingProp', 1, 1, 1, - 3, 0.5, 0 );
		scene.add( wall, mover );

		// Sweep MovingProp across x = -3 .. +3 through StudioWall at x = 0
		const animAudit = auditAnimationPhasing(
			scene,
			( t ) => {

				mover.position.x = - 3 + t * 6;

			},
			{ startTime: 0, endTime: 1, sampleCount: 13 }
		);

		assert.strictEqual( animAudit.passed, false );
		assert.strictEqual( animAudit.totalFrames, 13 );
		assert.ok( animAudit.phasingFrameCount >= 1 && animAudit.phasingFrameCount < 13 );
		assert.ok( animAudit.worstFrame !== null );
		assert.strictEqual( animAudit.worstFrame.frame, 6 ); // t = 0.5, x = 0 (center of wall)
		assert.ok( animAudit.maxPenetrationDepth >= 0.5 );
		assert.ok( animAudit.summary.includes( 'FAIL' ) );

		// Set up a scene with BOTH a camera blocker and a phasing pair + floor sink
		const diagScene = new Scene();
		const hero = makeBox( 'Hero', 1, 2, 1, 0, 1, 0 );
		const blocker = makeBox( 'PillarBlocker', 2, 4, 0.5, 0, 2, 3 );
		const phasingProp = makeBox( 'PhasingCrate', 1, 1, 1, 0.4, 0.5, 0.1 );
		const sunkProp = makeBox( 'SunkProp', 1, 1, 1, 4, - 0.3, 0 );
		diagScene.add( hero, blocker, phasingProp, sunkProp );

		const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
		camera.position.set( 0, 1.5, 6 );
		camera.lookAt( 0, 1, 0 );

		const unified = diagnoseSceneIntegrity( diagScene, camera, {
			target: hero,
			floorY: 0
		} );

		assert.strictEqual( unified.passed, false );
		assert.strictEqual( unified.blockage.blocked, true );
		assert.strictEqual( unified.phasing.hasPhasing, true );
		assert.strictEqual( unified.phasing.pairCount, 1 );
		assert.strictEqual( unified.phasing.floorSinkCount, 1 );
		assert.strictEqual( unified.issueCount, 3 );
		assert.ok( unified.summary.includes( 'FAIL' ) );

		// Build & mount SceneDiagnosticsOverlay directly into diagScene
		const overlay = new SceneDiagnosticsOverlay();
		assert.strictEqual( overlay.userData.isDiagnosticsOverlay, true );

		overlay.updateFromReport( unified );
		assert.ok( overlay.children.length > 0 );
		assert.ok( overlay.children.some( ( c ) => c.name === 'BlockedSightlines' ) );
		assert.ok( overlay.children.some( ( c ) => c.name.startsWith( 'BlockageHitMarker_' ) ) );
		assert.ok( overlay.children.some( ( c ) => c.name.startsWith( 'PhasingContactMarker_' ) ) );
		assert.ok( overlay.children.some( ( c ) => c.name.startsWith( 'FloorSinkMarker_' ) ) );

		diagScene.add( overlay );

		// Re-running diagnostics with overlay inside scene MUST produce IDENTICAL counts (zero self-detection!)
		const recheck = diagnoseSceneIntegrity( diagScene, camera, {
			target: hero,
			floorY: 0
		} );
		assert.strictEqual( recheck.issueCount, unified.issueCount );
		assert.strictEqual( recheck.blockage.blockers.length, unified.blockage.blockers.length );
		assert.strictEqual( recheck.phasing.pairCount, unified.phasing.pairCount );
		assert.strictEqual( recheck.phasing.floorSinkCount, unified.phasing.floorSinkCount );

		// Verify clear() & dispose() clean up cleanly
		overlay.clear();
		assert.strictEqual( overlay.children.length, 0 );

		// Re-update with clear scene report -> green ClearSightlines only
		const cleanScene = new Scene();
		const cleanHero = makeBox( 'CleanHero', 1, 1, 1, 0, 0.5, 0 );
		cleanScene.add( cleanHero, overlay );
		const cleanReport = diagnoseSceneIntegrity( cleanScene, camera, { target: cleanHero, floorY: 0 } );
		assert.strictEqual( cleanReport.passed, true );
		assert.strictEqual( cleanReport.issueCount, 0 );

		overlay.updateFromReport( cleanReport );
		assert.ok( overlay.children.some( ( c ) => c.name === 'ClearSightlines' ) );
		assert.ok( ! overlay.children.some( ( c ) => c.name === 'BlockedSightlines' ) );

		overlay.dispose();
		assert.strictEqual( overlay.children.length, 0 );

	} );

} );
