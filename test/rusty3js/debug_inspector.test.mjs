import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	AxesHelper,
	Bone,
	Box3,
	Box3Helper,
	BoxGeometry,
	BufferGeometry,
	CameraHelper,
	DataTexture,
	DirectionalLight,
	DirectionalLightHelper,
	Float32BufferAttribute,
	GridHelper,
	Group,
	HemisphereLight,
	HemisphereLightHelper,
	InstancedMesh,
	Matrix4,
	Mesh,
	MeshStandardMaterial,
	PerspectiveCamera,
	PointLight,
	PointLightHelper,
	Scene,
	Skeleton,
	SkeletonHelper,
	SkinnedMesh,
	SpotLight,
	SpotLightHelper,
	Uint16BufferAttribute,
	Vector3
} from 'three';

import {
	StudioDebugInspector,
	collectSceneStats,
	formatSceneStatsText
} from '../../examples/jsm/cine/DebugOverlay.js';

import { CineCamera } from '../../examples/jsm/cine/CineCamera.js';
import { StudioLightRig } from '../../examples/jsm/cine/StudioLightRig.js';
import { buildFurnishedStudio } from '../../examples/jsm/scene/InteriorDecorator.js';
import { buildStylizedCharacter } from '../../examples/jsm/animation/StylizedCharacterBuilder.js';

function manualCountSceneTriangles( root ) {

	let tris = 0;

	root.traverse( ( obj ) => {

		if ( ! obj.isMesh || ! obj.geometry ) return;

		const pos = obj.geometry.getAttribute( 'position' );
		if ( ! pos ) return;

		const instances = obj.isInstancedMesh ? obj.count : 1;
		const verts = obj.geometry.index ? obj.geometry.index.count : pos.count;
		tris += Math.floor( verts / 3 ) * instances;

	} );

	return tris;

}

describe( 'Rusty3JS DebugOverlay — collectSceneStats() & formatSceneStatsText()', () => {

	it( 'handles empty and null scenes cleanly and extracts WebGL & WebGPU rendererInfo', () => {

		const nullStats = collectSceneStats( null );
		assert.strictEqual( nullStats.nodes, 0 );
		assert.strictEqual( nullStats.meshes, 0 );
		assert.strictEqual( nullStats.triangles, 0 );
		assert.strictEqual( nullStats.rendererInfo, null );

		const emptyScene = new Scene();
		const emptyStats = collectSceneStats( emptyScene );
		assert.strictEqual( emptyStats.nodes, 1 );
		assert.strictEqual( emptyStats.meshes, 0 );
		assert.strictEqual( emptyStats.lights, 0 );
		assert.strictEqual( emptyStats.bones, 0 );
		assert.strictEqual( emptyStats.cameras, 0 );
		assert.strictEqual( emptyStats.drawCallEstimate, 0 );
		assert.strictEqual( emptyStats.rendererInfo, null );

		// WebGLRenderer-style info (calls + memory)
		const webglMock = {
			info: {
				render: { calls: 17, triangles: 4320, lines: 0, points: 0 },
				memory: { geometries: 11, textures: 3 }
			}
		};
		const webglStats = collectSceneStats( emptyScene, webglMock );
		assert.deepStrictEqual( webglStats.rendererInfo, {
			calls: 17,
			triangles: 4320,
			geometries: 11,
			textures: 3
		} );

		// WebGPURenderer-style info (per-frame drawCalls distinct from cumulative calls)
		const webgpuMock = {
			info: {
				render: { calls: 999, frameCalls: 1, drawCalls: 24, triangles: 8192 },
				memory: { geometries: 14, textures: 5 }
			}
		};
		const webgpuStats = collectSceneStats( emptyScene, webgpuMock );
		assert.deepStrictEqual( webgpuStats.rendererInfo, {
			calls: 24,
			triangles: 8192,
			geometries: 14,
			textures: 5
		} );

	} );

	it( 'accurately counts regular, instanced, skinned, hidden, textured meshes, bones, lights, shadows, and cameras', () => {

		const scene = new Scene();

		const sharedBoxGeo = new BoxGeometry( 1, 1, 1 ); // 12 tris, 24 verts
		const texAlbedo = new DataTexture( new Uint8Array( [ 255, 255, 255, 255 ] ), 1, 1 );
		const texEnv = new DataTexture( new Uint8Array( [ 128, 128, 128, 255 ] ), 1, 1 );
		scene.environment = texEnv;

		const sharedMat = new MeshStandardMaterial( { color: 0xffffff, map: texAlbedo } );

		const meshVisible = new Mesh( sharedBoxGeo, sharedMat );
		meshVisible.name = 'VisibleCube';
		meshVisible.castShadow = true;
		meshVisible.receiveShadow = true;
		scene.add( meshVisible );

		const meshHidden = new Mesh( sharedBoxGeo, sharedMat );
		meshHidden.name = 'HiddenCube';
		meshHidden.visible = false;
		meshHidden.castShadow = false;
		meshHidden.receiveShadow = true;
		scene.add( meshHidden );

		const instanced = new InstancedMesh( sharedBoxGeo, sharedMat, 5 );
		instanced.name = 'InstancedCubes';
		instanced.castShadow = true;
		instanced.receiveShadow = false;
		const m = new Matrix4();

		for ( let i = 0; i < 5; i ++ ) {

			m.makeTranslation( i * 2, 0, 0 );
			instanced.setMatrixAt( i, m );

		}

		scene.add( instanced );

		// Single-triangle SkinnedMesh with a 2-bone Skeleton
		const skinnedGeo = new BufferGeometry();
		skinnedGeo.setAttribute( 'position', new Float32BufferAttribute( [ 0, 0, 0, 1, 0, 0, 0, 1, 0 ], 3 ) );
		skinnedGeo.setAttribute( 'skinIndex', new Uint16BufferAttribute( [ 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0 ], 4 ) );
		skinnedGeo.setAttribute( 'skinWeight', new Float32BufferAttribute( [ 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0 ], 4 ) );

		const skinnedMat = new MeshStandardMaterial( { color: 0x00ff88 } );
		const skinnedMesh = new SkinnedMesh( skinnedGeo, skinnedMat );
		skinnedMesh.name = 'SkinnedTriangle';
		skinnedMesh.castShadow = true;
		skinnedMesh.receiveShadow = true;

		const rootBone = new Bone();
		rootBone.name = 'RootBone';
		const childBone = new Bone();
		childBone.name = 'ChildBone';
		childBone.position.set( 0, 1, 0 );
		rootBone.add( childBone );
		skinnedMesh.add( rootBone );
		skinnedMesh.bind( new Skeleton( [ rootBone, childBone ] ) );
		scene.add( skinnedMesh );

		// Lights: 3 total (2 shadow-casting)
		const dirLight = new DirectionalLight( 0xffffff, 2 );
		dirLight.castShadow = true;
		dirLight.position.set( 3, 5, 2 );
		scene.add( dirLight, dirLight.target );

		const pointLight = new PointLight( 0xffaa66, 1.5, 10 );
		pointLight.castShadow = true;
		pointLight.position.set( - 2, 2, 1 );
		scene.add( pointLight );

		const spotLight = new SpotLight( 0x88ccff, 1.0, 12, Math.PI / 4 );
		spotLight.castShadow = false;
		spotLight.position.set( 0, 4, - 3 );
		scene.add( spotLight, spotLight.target );

		// Cameras: 2 total
		const camA = new CineCamera( { focalLength: 50 } );
		const camB = new PerspectiveCamera( 60, 16 / 9, 0.1, 100 );
		scene.add( camA, camB );

		const stats = collectSceneStats( scene );

		assert.strictEqual( stats.meshes, 4 );
		assert.strictEqual( stats.instancedMeshes, 1 );
		assert.strictEqual( stats.skinnedMeshes, 1 );
		assert.strictEqual( stats.lights, 3 );
		assert.strictEqual( stats.shadowLights, 2 );
		assert.strictEqual( stats.shadowCasters, 3 ); // meshVisible + instanced + skinnedMesh
		assert.strictEqual( stats.shadowReceivers, 3 ); // meshVisible + meshHidden + skinnedMesh
		assert.strictEqual( stats.cameras, 2 );
		assert.strictEqual( stats.bones, 2 );
		assert.strictEqual( stats.geometries, 2 ); // sharedBoxGeo + skinnedGeo
		assert.strictEqual( stats.materials, 2 ); // sharedMat + skinnedMat
		assert.strictEqual( stats.textures, 2 ); // texAlbedo + texEnv

		// Triangles: 12 (visible) + 12 (hidden) + 5*12 (instanced) + 1 (skinned) = 85
		assert.strictEqual( stats.triangles, 85 );
		// Vertices: 24 + 24 + 5*24 + 3 = 171
		assert.strictEqual( stats.vertices, 171 );
		// Draw call estimate excludes hidden mesh: visible (1) + instanced (1) + skinned (1) = 3
		assert.strictEqual( stats.drawCallEstimate, 3 );

		sharedBoxGeo.dispose();
		skinnedGeo.dispose();
		sharedMat.dispose();
		skinnedMat.dispose();
		texAlbedo.dispose();
		texEnv.dispose();
		dirLight.dispose();
		pointLight.dispose();
		spotLight.dispose();

	} );

	it( 'measures a rich EXPLAINER_DESK_STUDIO + StylizedCharacter + CineCamera + StudioLightRig scene and strictly excludes StudioDebugInspector helpers', () => {

		const scene = new Scene();

		const studio = buildFurnishedStudio( 'EXPLAINER_DESK_STUDIO', { seed: 42 } );
		scene.add( studio.root );

		const character = buildStylizedCharacter( { archetype: 'EXPLAINER_HOST', name: 'HostCharacter' } );
		character.root.position.copy( studio.actorSpots.host.position );
		character.root.rotation.y = studio.actorSpots.host.rotationY;
		scene.add( character.root );

		const mainCamera = new CineCamera( { focalLength: 50, fStop: 2.8 } );
		mainCamera.name = 'MainCineCam';
		mainCamera.position.copy( studio.cameraAnchors.medium.position );
		mainCamera.lookAt( studio.cameraAnchors.medium.target );
		scene.add( mainCamera );

		const secondaryCamera = new CineCamera( { focalLength: 85, fStop: 2.0 } );
		secondaryCamera.name = 'CloseUpCineCam';
		secondaryCamera.position.copy( studio.cameraAnchors.closeUp.position );
		secondaryCamera.lookAt( studio.cameraAnchors.closeUp.target );
		scene.add( secondaryCamera );

		const accentRig = new StudioLightRig( { preset: 'REMBRANDT', subjectRadius: 1.5, eyeCatchLight: true } );
		accentRig.name = 'AccentLightRig';
		scene.add( accentRig );

		// Add a PointLight and HemisphereLight too (PointLightHelper & HemisphereLightHelper contain Meshes!)
		const practicalPoint = new PointLight( 0xffcc88, 2.0, 6 );
		practicalPoint.name = 'PracticalLampLight';
		practicalPoint.castShadow = true;
		practicalPoint.position.set( 1.2, 1.5, - 0.5 );
		scene.add( practicalPoint );

		const hemiLight = new HemisphereLight( 0xdbeaff, 0x3b2f26, 0.4 );
		hemiLight.name = 'StudioBounceHemi';
		scene.add( hemiLight );

		// Baseline stats BEFORE attaching StudioDebugInspector
		const expectedTriangles = manualCountSceneTriangles( scene );
		const baseline = collectSceneStats( scene );

		assert.strictEqual( baseline.triangles, expectedTriangles );
		assert.ok( baseline.meshes >= 55, `Expected rich furnished studio + character meshes, got ${ baseline.meshes }` );
		assert.ok( baseline.triangles > 5000, `Expected >5000 triangles, got ${ baseline.triangles }` );
		assert.ok( baseline.vertices > 5000 );
		assert.strictEqual( baseline.bones, 25 ); // 20 humanoid bones + 5 scarf bones
		assert.strictEqual( baseline.cameras, 2 );
		// studio.lightRig (4: 1 shadow) + accentRig (4: 1 shadow) + practicalPoint (1: shadow) + hemiLight (1) = 10 lights, 3 shadow
		assert.strictEqual( baseline.lights, 10 );
		assert.strictEqual( baseline.shadowLights, 3 );
		assert.ok( baseline.shadowCasters > 30 );
		assert.ok( baseline.shadowReceivers > 40 );
		assert.ok( baseline.geometries > 20 );
		assert.ok( baseline.materials >= 10 );
		assert.strictEqual( baseline.drawCallEstimate, baseline.meshes );

		// Attach StudioDebugInspector with EVERY layer turned ON (including Mesh-based PointLightHelper/HemisphereLightHelper/RectAreaLightHelper!)
		const inspector = new StudioDebugInspector( scene, {
			showLights: true,
			showShadowFrustums: true,
			showSkeletons: true,
			showCameraFrustums: true,
			showBounds: true,
			showGrid: true,
			activeCamera: mainCamera
		} );
		scene.add( inspector );
		inspector.rebuild( mainCamera );
		inspector.update();

		// Sanity-check that inspector actually added rich helper children including PointLightHelper meshes
		assert.ok( inspector.lightHelpersGroup.children.length >= 10 );
		assert.strictEqual( inspector.shadowFrustumsGroup.children.length, 3 );
		assert.strictEqual( inspector.skeletonHelpersGroup.children.length, 1 );
		assert.strictEqual( inspector.cameraHelpersGroup.children.length, 1 );
		assert.ok( inspector.boundsHelpersGroup.children.length >= 4 );

		// Both collectSceneStats( scene ) and inspector.getStats() MUST match baseline identically!
		const statsDirect = collectSceneStats( scene );
		const statsViaInspector = inspector.getStats();

		assert.deepStrictEqual( statsDirect, baseline );
		assert.deepStrictEqual( statsViaInspector, baseline );

		// Format HUD overlay text with and without live renderer telemetry
		const hudNoGpu = formatSceneStatsText( statsViaInspector );
		const hudLinesNoGpu = hudNoGpu.split( '\n' );
		assert.strictEqual( hudLinesNoGpu.length, 3 );
		assert.ok( hudLinesNoGpu[ 0 ].includes( `Meshes: ${ baseline.meshes }` ) );
		assert.ok( hudLinesNoGpu[ 0 ].includes( 'Tris: ' ) );
		assert.ok( hudLinesNoGpu[ 0 ].includes( 'Lights: 10 (3 shadow)' ) );
		assert.ok( hudLinesNoGpu[ 0 ].includes( 'Bones: 25' ) );
		assert.ok( hudLinesNoGpu[ 0 ].includes( `Est. Calls: ${ baseline.drawCallEstimate }` ) );
		assert.ok( hudLinesNoGpu[ 1 ].includes( 'Shadows: ' ) );
		assert.ok( hudLinesNoGpu[ 2 ].includes( 'Cameras: 2' ) );

		const mockRenderer = {
			info: {
				render: { drawCalls: 64, triangles: 18420 },
				memory: { geometries: 42, textures: 4 }
			}
		};
		const statsWithGpu = inspector.getStats( mockRenderer );
		const hudWithGpu = formatSceneStatsText( statsWithGpu );
		const hudLinesWithGpu = hudWithGpu.split( '\n' );
		assert.strictEqual( hudLinesWithGpu.length, 4 );
		assert.ok( hudLinesWithGpu[ 3 ].includes( 'Calls: 64' ) );
		assert.ok( hudLinesWithGpu[ 3 ].includes( 'Tris: 18,420' ) );
		assert.ok( hudLinesWithGpu[ 3 ].includes( 'Geos: 42' ) );
		assert.ok( hudLinesWithGpu[ 3 ].includes( 'Tex: 4' ) );

		// Graceful formatting for minimal stats object without shadowLights
		const minimalHud = formatSceneStatsText( {
			meshes: 42,
			triangles: 18420,
			lights: 4,
			bones: 27,
			drawCallEstimate: 38
		} );
		assert.ok( minimalHud.includes( 'Meshes: 42 | Tris: 18,420 | Lights: 4 | Bones: 27 | Est. Calls: 38' ) );
		assert.strictEqual( minimalHud.includes( 'undefined' ), false );
		assert.strictEqual( minimalHud.includes( 'NaN' ), false );

		inspector.dispose();
		accentRig.dispose();
		practicalPoint.dispose();
		hemiLight.dispose();
		character.dispose();
		studio.dispose();

	} );

} );

describe( 'Rusty3JS DebugOverlay — StudioDebugInspector Gizmos, Visibility, Update & Disposal', () => {

	it( 'builds expected gizmos per layer, excludes activeCamera cleanly, and toggles layers without rebuilding', () => {

		const scene = new Scene();

		const studio = buildFurnishedStudio( 'EXPLAINER_DESK_STUDIO', { seed: 7 } );
		scene.add( studio.root );

		const host = buildStylizedCharacter( { archetype: 'EXPLAINER_HOST', name: 'HostActor' } );
		host.root.position.copy( studio.actorSpots.host.position );
		scene.add( host.root );

		// Named standalone prop
		const heroPropGeo = new BoxGeometry( 0.4, 0.4, 0.4 );
		const heroPropMat = new MeshStandardMaterial( { color: 0xff6600 } );
		const heroProp = new Mesh( heroPropGeo, heroPropMat );
		heroProp.name = 'HeroCubeProp';
		heroProp.position.set( 0, 0.2, 1.2 );
		scene.add( heroProp );

		// Unnamed stray mesh (must NOT get a Box3Helper in boundsHelpersGroup)
		const strayMesh = new Mesh( heroPropGeo, heroPropMat );
		scene.add( strayMesh );

		// Additional PointLight + HemisphereLight to cover all light helper branches
		const ptLight = new PointLight( 0xffe0b2, 1.5, 8 );
		ptLight.name = 'FillBulb';
		ptLight.castShadow = true;
		ptLight.position.set( - 1.5, 2.2, 0.5 );
		scene.add( ptLight );

		const hemi = new HemisphereLight( 0xffffff, 0x444444, 0.5 );
		hemi.name = 'AmbientBounce';
		scene.add( hemi );

		// Primary & secondary cameras
		const activeCam = new CineCamera( { focalLength: 35 } );
		activeCam.name = 'ActiveViewportCam';
		activeCam.position.set( 0, 1.6, 4.2 );
		activeCam.lookAt( 0, 1.1, 0 );
		scene.add( activeCam );

		const bCam = new CineCamera( { focalLength: 85 } );
		bCam.name = 'BCamCloseUp';
		bCam.position.set( 1.6, 1.5, 2.1 );
		bCam.lookAt( 0, 1.3, 0.5 );
		scene.add( bCam );

		// Construct with default options
		const inspector = new StudioDebugInspector( scene, { gridSize: 16, gridDivisions: 32 } );
		scene.add( inspector );

		assert.ok( inspector instanceof Group );
		assert.strictEqual( inspector.isStudioDebugInspector, true );
		assert.strictEqual( inspector.type, 'StudioDebugInspector' );

		// Default visibility checks
		assert.strictEqual( inspector.lightHelpersGroup.visible, true );
		assert.strictEqual( inspector.shadowFrustumsGroup.visible, false );
		assert.strictEqual( inspector.skeletonHelpersGroup.visible, true );
		assert.strictEqual( inspector.ikHelpersGroup.visible, true );
		assert.strictEqual( inspector.cameraHelpersGroup.visible, true );
		assert.strictEqual( inspector.boundsHelpersGroup.visible, false );
		assert.strictEqual( inspector.gridHelper.visible, false );

		// Grid & axes checks
		assert.ok( inspector.gridHelper instanceof GridHelper );
		assert.ok( inspector.axesHelper instanceof AxesHelper );
		assert.strictEqual( inspector.axesHelper.parent, inspector.gridHelper );

		// Before excluding activeCam, both cameras have helpers
		assert.strictEqual( inspector.cameraHelpersGroup.children.length, 2 );

		// Rebuild excluding activeCam
		inspector.rebuild( activeCam );
		assert.strictEqual( inspector.cameraHelpersGroup.children.length, 1 );
		assert.ok( inspector.cameraHelpersGroup.children[ 0 ] instanceof CameraHelper );
		assert.strictEqual( inspector.cameraHelpersGroup.children[ 0 ].camera, bCam );

		// Passing rebuild() without args preserves excluded activeCam
		inspector.rebuild();
		assert.strictEqual( inspector.cameraHelpersGroup.children.length, 1 );
		assert.strictEqual( inspector.cameraHelpersGroup.children[ 0 ].camera, bCam );

		// Passing rebuild( null ) clears exclusion and shows both cameras
		inspector.rebuild( null );
		assert.strictEqual( inspector.cameraHelpersGroup.children.length, 2 );
		inspector.rebuild( activeCam );
		assert.strictEqual( inspector.cameraHelpersGroup.children.length, 1 );

		// Verify light helper types created for StudioLightRig (2 Directional, 1 Spot, 1 RectArea) + Point + Hemisphere
		const lightChildren = inspector.lightHelpersGroup.children;
		assert.strictEqual( lightChildren.length, 6 );
		assert.strictEqual( lightChildren.filter( ( h ) => h instanceof DirectionalLightHelper ).length, 2 );
		assert.strictEqual( lightChildren.filter( ( h ) => h instanceof SpotLightHelper ).length, 1 );
		assert.strictEqual( lightChildren.filter( ( h ) => h instanceof PointLightHelper ).length, 1 );
		assert.strictEqual( lightChildren.filter( ( h ) => h instanceof HemisphereLightHelper ).length, 1 );
		assert.strictEqual( lightChildren.filter( ( h ) => h.type === 'RectAreaLightHelper' ).length, 1 );

		// Verify shadow frustum helpers (keyLight + ptLight = 2 shadow-casting lights)
		assert.strictEqual( inspector.shadowFrustumsGroup.children.length, 2 );
		assert.ok( inspector.shadowFrustumsGroup.children.every( ( h ) => h instanceof CameraHelper ) );

		// Verify SkeletonHelper & IK gizmos for HostActor (1 skeleton + 5 targets + 4 poles = 9 IK gizmos)
		assert.strictEqual( inspector.skeletonHelpersGroup.children.length, 1 );
		assert.ok( inspector.skeletonHelpersGroup.children[ 0 ] instanceof SkeletonHelper );
		assert.strictEqual( inspector.skeletonHelpersGroup.children[ 0 ].bones.length, 25 );
		assert.strictEqual( inspector.ikHelpersGroup.children.length, 9 );

		// Verify Box3Helper bounds for HostActor, HeroCubeProp, and furnished studio props (excluding unnamed strayMesh)
		assert.ok( inspector.boundsHelpersGroup.children.length >= 5 );
		assert.ok( inspector.boundsHelpersGroup.children.every( ( h ) => h instanceof Box3Helper ) );
		const boundNames = inspector.boundsHelpersGroup.children.map( ( h ) => h.name );
		assert.ok( boundNames.includes( 'BoundsHelper_HostActor' ) );
		assert.ok( boundNames.includes( 'BoundsHelper_HeroCubeProp' ) );
		assert.strictEqual( boundNames.some( ( n ) => n === 'BoundsHelper_' ), false );

		// Layer visibility toggles MUST NOT rebuild helpers (preserve exact object identities!)
		const firstLightHelper = inspector.lightHelpersGroup.children[ 0 ];
		const firstShadowHelper = inspector.shadowFrustumsGroup.children[ 0 ];
		const firstSkelHelper = inspector.skeletonHelpersGroup.children[ 0 ];
		const firstCamHelper = inspector.cameraHelpersGroup.children[ 0 ];
		const firstBoundHelper = inspector.boundsHelpersGroup.children[ 0 ];

		// Independently hide lights while showing shadowFrustums
		inspector.setLayerVisibility( { lights: false, shadowFrustums: true, bounds: true, grid: true } );
		assert.strictEqual( inspector.lightHelpersGroup.visible, false );
		assert.strictEqual( inspector.shadowFrustumsGroup.visible, true );
		assert.strictEqual( inspector.skeletonHelpersGroup.visible, true ); // untouched
		assert.strictEqual( inspector.cameraHelpersGroup.visible, true ); // untouched
		assert.strictEqual( inspector.boundsHelpersGroup.visible, true );
		assert.strictEqual( inspector.gridHelper.visible, true );

		// Toggle skeletons and cameras off
		inspector.setLayerVisibility( { skeletons: false, cameraFrustums: false } );
		assert.strictEqual( inspector.skeletonHelpersGroup.visible, false );
		assert.strictEqual( inspector.ikHelpersGroup.visible, false );
		assert.strictEqual( inspector.cameraHelpersGroup.visible, false );
		assert.strictEqual( inspector.gridHelper.visible, true ); // untouched

		// Same helper instances preserved (zero rebuilds)
		assert.strictEqual( inspector.lightHelpersGroup.children[ 0 ], firstLightHelper );
		assert.strictEqual( inspector.shadowFrustumsGroup.children[ 0 ], firstShadowHelper );
		assert.strictEqual( inspector.skeletonHelpersGroup.children[ 0 ], firstSkelHelper );
		assert.strictEqual( inspector.cameraHelpersGroup.children[ 0 ], firstCamHelper );
		assert.strictEqual( inspector.boundsHelpersGroup.children[ 0 ], firstBoundHelper );

		inspector.dispose();
		heroPropGeo.dispose();
		heroPropMat.dispose();
		ptLight.dispose();
		hemi.dispose();
		host.dispose();
		studio.dispose();

	} );

	it( 'update() synchronizes moved lights, shadow cameras, skeletons, IK targets, secondary cameras, and dynamic bounds', () => {

		const scene = new Scene();

		const rig = new StudioLightRig( { preset: 'THREE_POINT', subjectRadius: 1.5 } );
		scene.add( rig );

		const character = buildStylizedCharacter( { archetype: 'EXPLAINER_HOST', name: 'AnimatedActor' } );
		scene.add( character.root );

		const cam = new CineCamera( { focalLength: 50 } );
		cam.name = 'MovingCam';
		cam.position.set( 0, 1.5, 4 );
		cam.lookAt( 0, 1, 0 );
		scene.add( cam );

		const inspector = new StudioDebugInspector( scene, {
			showLights: true,
			showShadowFrustums: true,
			showSkeletons: true,
			showCameraFrustums: true,
			showBounds: true,
			showGrid: true
		} );
		scene.add( inspector );

		const actorBoundsHelper = inspector.boundsHelpersGroup.children.find( ( h ) => h.name === 'BoundsHelper_AnimatedActor' );
		const handLGizmo = inspector.ikHelpersGroup.children.find( ( h ) => h.name === 'IKTargetGizmo_TargetHandL' );
		const shadowHelper = inspector.shadowFrustumsGroup.children[ 0 ];
		const skelHelper = inspector.skeletonHelpersGroup.children[ 0 ];
		const camHelper = inspector.cameraHelpersGroup.children[ 0 ];

		assert.ok( actorBoundsHelper && handLGizmo && shadowHelper && skelHelper && camHelper );

		const initialBoundsCenterX = actorBoundsHelper.position.x;
		const initialHandY = handLGizmo.position.y;
		const initialShadowPos = rig.keyLight.shadow.camera.position.clone();
		const initialCamPosAttr = Array.from( camHelper.geometry.getAttribute( 'position' ).array );

		// Mutate scene transforms & lens parameters
		character.root.position.set( 2.5, 0, - 1.0 );
		character.targets.handL.position.y += 0.65;
		character.updateIK();

		rig.setKeyAzimuthElevation( - 75, 55 );

		cam.focalLength = 135;
		cam.updateLens();

		// Call inspector.update()
		inspector.update();

		// Bounds center & half-extents match exact post-pose world Box3 (moved ~+2.5 on X with raised left arm)
		const expectedBox = new Box3().setFromObject( character.root );
		const expectedCenter = expectedBox.getCenter( new Vector3() );
		const expectedHalfSize = expectedBox.getSize( new Vector3() ).multiplyScalar( 0.5 );
		assert.ok( actorBoundsHelper.position.distanceTo( expectedCenter ) < 1e-5 );
		assert.ok( actorBoundsHelper.scale.distanceTo( expectedHalfSize ) < 1e-5 );
		assert.ok( Math.abs( ( actorBoundsHelper.position.x - initialBoundsCenterX ) - 2.5 ) < 0.2 );
		// IK target gizmo tracked elevated hand target in world space
		assert.ok( Math.abs( ( handLGizmo.position.y - initialHandY ) - 0.65 ) < 1e-4 );
		// Shadow camera synchronized to moved keyLight position
		const keyWorldPos = new Vector3().setFromMatrixPosition( rig.keyLight.matrixWorld );
		assert.ok( rig.keyLight.shadow.camera.position.distanceTo( keyWorldPos ) < 1e-5 );
		assert.ok( rig.keyLight.shadow.camera.position.distanceTo( initialShadowPos ) > 0.5 );
		// CameraHelper frustum geometry updated after focalLength change (50mm -> 135mm)
		const updatedCamPosAttr = Array.from( camHelper.geometry.getAttribute( 'position' ).array );
		const maxVertexDiff = updatedCamPosAttr.reduce( ( acc, val, idx ) => Math.max( acc, Math.abs( val - initialCamPosAttr[ idx ] ) ), 0 );
		assert.ok( maxVertexDiff > 1.0, `Expected CameraHelper frustum geometry to update after lens zoom (maxDiff=${ maxVertexDiff })` );
		// SkeletonHelper position attribute remains finite and updated
		const skelPosArr = skelHelper.geometry.getAttribute( 'position' ).array;
		assert.ok( skelPosArr.length > 0 );
		assert.ok( skelPosArr.every( ( n ) => Number.isFinite( n ) ) );

		inspector.dispose();
		rig.dispose();
		character.dispose();

	} );

	it( 'dispose() releases all helper geometries/materials, removes itself from parent, and is safely idempotent', () => {

		const scene = new Scene();
		const rig = new StudioLightRig( { preset: 'SOFT_COMMERCIAL' } );
		const character = buildStylizedCharacter( { archetype: 'CHIBI_MASCOT', name: 'Mascot' } );
		const cam = new CineCamera( { focalLength: 35 } );
		scene.add( rig, character.root, cam );

		const inspector = new StudioDebugInspector( scene, {
			showLights: true,
			showShadowFrustums: true,
			showSkeletons: true,
			showCameraFrustums: true,
			showBounds: true,
			showGrid: true
		} );
		scene.add( inspector );

		// Spy on every helper's dispose() call
		const disposedCounts = new Map();
		const trackedHelpers = [
			...inspector.lightHelpersGroup.children,
			...inspector.shadowFrustumsGroup.children,
			...inspector.skeletonHelpersGroup.children,
			...inspector.ikHelpersGroup.children,
			...inspector.cameraHelpersGroup.children,
			...inspector.boundsHelpersGroup.children,
			inspector.gridHelper,
			inspector.axesHelper
		];

		assert.ok( trackedHelpers.length >= 16 );

		for ( let i = 0; i < trackedHelpers.length; i ++ ) {

			const h = trackedHelpers[ i ];
			disposedCounts.set( h, 0 );
			const orig = h.dispose.bind( h );
			h.dispose = () => {

				disposedCounts.set( h, disposedCounts.get( h ) + 1 );
				orig();

			};

		}

		assert.strictEqual( inspector.parent, scene );

		inspector.dispose();

		// Removed cleanly from parent scene
		assert.strictEqual( inspector.parent, null );
		assert.strictEqual( scene.children.includes( inspector ), false );

		// All dynamic groups emptied
		assert.strictEqual( inspector.lightHelpersGroup.children.length, 0 );
		assert.strictEqual( inspector.shadowFrustumsGroup.children.length, 0 );
		assert.strictEqual( inspector.skeletonHelpersGroup.children.length, 0 );
		assert.strictEqual( inspector.ikHelpersGroup.children.length, 0 );
		assert.strictEqual( inspector.cameraHelpersGroup.children.length, 0 );
		assert.strictEqual( inspector.boundsHelpersGroup.children.length, 0 );

		// Every single helper disposed exactly once
		for ( const [ helper, count ] of disposedCounts.entries() ) {

			assert.strictEqual( count, 1, `Expected helper "${ helper.name }" to be disposed once, got ${ count }` );

		}

		// Idempotent second dispose(), update(), and rebuild() must not throw or re-dispose
		inspector.dispose();
		inspector.update();
		inspector.rebuild();

		for ( const [ helper, count ] of disposedCounts.entries() ) {

			assert.strictEqual( count, 1, `Expected idempotent disposal on "${ helper.name }", got ${ count }` );

		}

		rig.dispose();
		character.dispose();

	} );

	it( 'deduplicates SkeletonHelpers for SkinnedMesh rigs and supports custom userData IK markers', () => {

		const scene = new Scene();

		const skinnedGeo = new BufferGeometry();
		skinnedGeo.setAttribute( 'position', new Float32BufferAttribute( [ 0, 0, 0, 0.5, 0, 0, 0, 1, 0 ], 3 ) );
		skinnedGeo.setAttribute( 'skinIndex', new Uint16BufferAttribute( [ 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0 ], 4 ) );
		skinnedGeo.setAttribute( 'skinWeight', new Float32BufferAttribute( [ 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0 ], 4 ) );
		const skinnedMat = new MeshStandardMaterial();
		const skinnedMesh = new SkinnedMesh( skinnedGeo, skinnedMat );
		skinnedMesh.name = 'SkinnedRigMesh';

		const rootBone = new Bone();
		rootBone.name = 'HipsBone';
		const spineBone = new Bone();
		spineBone.name = 'SpineBone';
		spineBone.position.set( 0, 0.5, 0 );
		rootBone.add( spineBone );
		skinnedMesh.add( rootBone );
		skinnedMesh.bind( new Skeleton( [ rootBone, spineBone ] ) );
		scene.add( skinnedMesh );

		const customTarget = new Group();
		customTarget.name = 'CustomWristGoal';
		customTarget.userData.isIKTarget = true;
		customTarget.position.set( 0.4, 1.1, 0.2 );
		scene.add( customTarget );

		const customPole = new Group();
		customPole.name = 'CustomElbowHint';
		customPole.userData.isIKPole = true;
		customPole.position.set( 0.4, 0.8, - 0.5 );
		scene.add( customPole );

		const inspector = new StudioDebugInspector( scene, { showSkeletons: true } );
		scene.add( inspector );

		// Exactly 1 deduplicated SkeletonHelper even though both SkinnedMesh and rootBone were traversed
		assert.strictEqual( inspector.skeletonHelpersGroup.children.length, 1 );
		assert.ok( inspector.skeletonHelpersGroup.children[ 0 ] instanceof SkeletonHelper );
		assert.strictEqual( inspector.skeletonHelpersGroup.children[ 0 ].bones.length, 2 );

		// Both custom IK target and pole gizmos created and positioned
		assert.strictEqual( inspector.ikHelpersGroup.children.length, 2 );
		const targetGizmo = inspector.ikHelpersGroup.children.find( ( g ) => g.userData.ikKind === 'target' );
		const poleGizmo = inspector.ikHelpersGroup.children.find( ( g ) => g.userData.ikKind === 'pole' );
		assert.ok( targetGizmo && poleGizmo );
		assert.ok( targetGizmo.position.distanceTo( customTarget.position ) < 1e-6 );
		assert.ok( poleGizmo.position.distanceTo( customPole.position ) < 1e-6 );

		inspector.dispose();
		skinnedGeo.dispose();
		skinnedMat.dispose();

	} );

} );
