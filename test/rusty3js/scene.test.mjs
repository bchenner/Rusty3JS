import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

import {
	Box2,
	Box3,
	BoxGeometry,
	Color,
	Euler,
	Group,
	InstancedMesh,
	Mesh,
	MeshStandardMaterial,
	Object3D,
	PerspectiveCamera,
	PlaneGeometry,
	PointLight,
	Quaternion,
	Scene,
	SpotLight,
	SRGBColorSpace,
	Vector3
} from '../../src/Three.js';

import {
	SceneLayer,
	SceneLayerStack,
	Mulberry32,
	valueNoise2D,
	fbm2D,
	createNoise2D,
	poissonDiskSample,
	ProceduralScatter,
	registerSockets,
	getSockets,
	getSocket,
	snapSocketToSocket,
	snapToSurface,
	snapToGrid,
	snapAngle,
	ProxyHeroManager,
	GreyboxSetAdapter,
	fromGreyboxJSON,
	toGreyboxJSON,
	greyboxToThree,
	threeToGreybox
} from '../../examples/jsm/scene/Scene.js';

const EXAMPLE_ROOM_PATH = 'D:/Code/ugc-content-pipeline/greybox-three/examples/sets/example_room.json';

const EXAMPLE_ROOM_FALLBACK = {
	name: 'example_room',
	description: 'A generic living room, 7 x 6 m inside',
	world_color: [ 0.62, 0.64, 0.67 ],
	ground: { size: [ 30, 30 ], shade: 0.44 },
	blocks: [
		{ name: 'WallBack', pos: [ 0, 3.075, 0 ], size: [ 7.3, 0.15, 2.7 ], shade: 0.7 },
		{ name: 'WindowGlass', pos: [ - 1.6, - 3.11, 0.9 ], size: [ 1.2, 0.02, 1.2 ], shade: 0.95, emit: 0.55, shadow: false, collide: false },
		{ name: 'Door', pos: [ 3.05, 1.66, 0 ], size: [ 0.9, 0.05, 2.05 ], rgb: [ 0.45, 0.28, 0.14 ], key: 'brown: the front door' },
		{ name: 'Rug', pos: [ 0, 0.6, 0 ], size: [ 3.0, 2.2, 0.01 ], shade: 0.52, collide: false },
		{ name: 'Table', pos: [ 0, 0.6, 0 ], size: [ 1.4, 0.9, 0.75 ], shade: 0.8 },
		{ name: 'StoolMaya', pos: [ - 1.05, 0.6, 0 ], size: [ 0.42, 0.42, 0.46 ], shape: 'cylinder', shade: 0.5 }
	],
	lights: [
		{ name: 'KEY', kind: 'key', type: 'spot', pos: [ - 1.6, - 2.6, 2.45 ], aim: [ 0.2, 0.8, 0.7 ], color: [ 1.0, 0.93, 0.82 ], note: 'window light' },
		{ name: 'LAMP', kind: 'practical', pos: [ 1.8, 2.75, 1.45 ], color: [ 1.0, 0.8, 0.55 ], power: 2.0 }
	],
	marks: { MAYA_STOOL: [ - 1.05, 0.6, 0, 90 ], DAN_STOOL: [ 1.05, 0.6, 0, - 90 ], DOOR_OUT: [ 4.3, 1.1, 0, - 90 ] }
};

function approxEqual( a, b, eps = 1e-5, msg ) {

	assert.ok( Math.abs( a - b ) <= eps, msg || `expected ${ a } ≈ ${ b } (diff ${ Math.abs( a - b ) } > ${ eps })` );

}

function approxVec3( a, b, eps = 1e-5 ) {

	approxEqual( a.x, b.x, eps, `x mismatch: ${ a.x } vs ${ b.x }` );
	approxEqual( a.y, b.y, eps, `y mismatch: ${ a.y } vs ${ b.y }` );
	approxEqual( a.z, b.z, eps, `z mismatch: ${ a.z } vs ${ b.z }` );

}

describe( 'Rusty3JS SceneLayer & SceneLayerStack', () => {

	it( 'composes sparse overrides, active flags, and variants in weak-to-strong stack order', () => {

		const base = new SceneLayer( 'base' );
		base.setOverride( 'Table', {
			position: [ 1, 0, 2 ],
			material: { color: '#cc8844', roughness: 0.8, metalness: 0.1 },
			userData: { department: 'layout', tag: 'base' }
		} );

		const lookdev = new SceneLayer( 'lookdev' );
		lookdev.setOverride( 'Table', {
			material: { roughness: 0.25, emissive: '#112233', emissiveIntensity: 0.5 },
			userData: { tag: 'lookdev' }
		} );
		lookdev.defineVariant( 'timeOfDay', 'day', {
			overrides: { KEY: { light: { intensity: 3.0, color: '#fff4e0' } } }
		} );
		lookdev.defineVariant( 'timeOfDay', 'night', {
			overrides: { KEY: { light: { intensity: 0.6, color: '#4466aa' } } },
			additions: [ { id: 'moon', name: 'MoonFill', asset: 'fillLight', position: [ 0, 8, 0 ] } ]
		} );

		const shot01 = new SceneLayer( 'shot01', { active: false } );
		shot01.setOverride( 'Table', { position: [ 5, 0, 0 ], castShadow: false } );

		const stack = new SceneLayerStack( [ base, lookdev, shot01 ] );
		stack.setVariant( 'timeOfDay', 'night' );

		const c1 = stack.compose();
		assert.deepEqual( c1.activeLayers, [ 'base', 'lookdev' ] );
		assert.deepEqual( c1.overrides.Table.position, [ 1, 0, 2 ] );
		assert.equal( c1.overrides.Table.material.color, '#cc8844' );
		assert.equal( c1.overrides.Table.material.roughness, 0.25 );
		assert.equal( c1.overrides.Table.material.metalness, 0.1 );
		assert.equal( c1.overrides.Table.material.emissiveIntensity, 0.5 );
		assert.deepEqual( c1.overrides.Table.userData, { department: 'layout', tag: 'lookdev' } );
		assert.equal( c1.overrides.KEY.light.intensity, 0.6 );
		assert.equal( c1.additions.length, 1 );
		assert.equal( c1.additions[ 0 ].name, 'MoonFill' );

		// Enable shot01 and switch variant to day
		assert.equal( stack.setLayerActive( 'shot01', true ), true );
		stack.setVariant( 'timeOfDay', 'day' );

		const c2 = stack.compose();
		assert.deepEqual( c2.overrides.Table.position, [ 5, 0, 0 ] );
		assert.equal( c2.overrides.Table.castShadow, false );
		assert.equal( c2.overrides.KEY.light.intensity, 3.0 );
		assert.equal( c2.additions.length, 0 );

		// Removing layer restores prior composition
		const removed = stack.removeLayer( 'shot01' );
		assert.equal( removed.name, 'shot01' );
		assert.deepEqual( stack.compose().overrides.Table.position, [ 1, 0, 2 ] );

	} );

	it( 'applies and reverts overrides, shared materials, lights, additions, and removals non-destructively', () => {

		const scene = new Scene();
		const room = new Group();
		room.name = 'Room';
		scene.add( room );

		const sharedMat = new MeshStandardMaterial( { color: 0x808080, roughness: 0.9, metalness: 0.0, opacity: 1.0 } );
		const table = new Mesh( new BoxGeometry( 1, 1, 1 ), sharedMat );
		table.name = 'Table';
		table.position.set( 1, 0, - 1 );
		table.castShadow = true;
		table.receiveShadow = true;
		table.userData = { orig: true };

		const chair = new Mesh( new BoxGeometry( 0.5, 0.5, 0.5 ), sharedMat );
		chair.name = 'Chair';
		chair.position.set( 2, 0, 0 );

		const clutter = new Mesh( new BoxGeometry( 0.2, 0.2, 0.2 ), new MeshStandardMaterial( { color: 0x333333 } ) );
		clutter.name = 'Clutter';

		const keyLight = new SpotLight( 0xffffff, 2.0, 20, Math.PI / 4 );
		keyLight.name = 'KEY';
		keyLight.position.set( 0, 5, 5 );

		room.add( table, chair, clutter );
		scene.add( keyLight );

		const shotLayer = new SceneLayer( 'shot02' );
		shotLayer.setOverride( 'Room/Table', {
			position: [ 3, 1, - 2 ],
			rotation: [ 0, Math.PI / 2, 0 ],
			scale: [ 2, 1, 2 ],
			castShadow: false,
			material: {
				color: '#ff2200',
				roughness: 0.15,
				metalness: 0.85,
				emissive: '#220000',
				emissiveIntensity: 0.4,
				opacity: 0.5
			},
			userData: { shot: 's02' }
		} );
		shotLayer.setOverride( 'KEY', {
			light: { color: '#4488ff', intensity: 4.5, distance: 35, angle: Math.PI / 6 }
		} );
		shotLayer.setOverride( 'Clutter', { removed: true } );
		shotLayer.addObject( {
			id: 'heroVase',
			name: 'HeroVase',
			parent: 'Room',
			asset: 'vase',
			position: [ 3, 1.5, - 2 ]
		} );

		const stack = new SceneLayerStack( [ shotLayer ] );
		stack.captureBaseline( scene );

		const resolver = {
			vase: () => new Mesh( new BoxGeometry( 0.2, 0.4, 0.2 ), new MeshStandardMaterial( { color: 0x00ff88 } ) )
		};

		const report = stack.applyTo( scene, resolver );
		assert.equal( report.appliedOverrides, 3 );
		assert.equal( report.appliedAdditions, 1 );
		assert.deepEqual( report.removedObjects, [ 'Clutter' ] );
		assert.equal( report.missingTargets.length, 0 );

		// Table overridden, while Chair sharing original material is untouched!
		approxVec3( table.position, new Vector3( 3, 1, - 2 ) );
		approxEqual( table.rotation.y, Math.PI / 2 );
		approxVec3( table.scale, new Vector3( 2, 1, 2 ) );
		assert.equal( table.castShadow, false );
		approxEqual( table.material.roughness, 0.15 );
		approxEqual( table.material.metalness, 0.85 );
		approxEqual( table.material.emissiveIntensity, 0.4 );
		approxEqual( table.material.opacity, 0.5 );
		assert.equal( table.material.transparent, true );
		assert.equal( table.userData.orig, true );
		assert.equal( table.userData.shot, 's02' );

		assert.strictEqual( chair.material, sharedMat );
		approxEqual( chair.material.roughness, 0.9 );
		assert.equal( chair.material.transparent, false );

		// Light overridden
		approxEqual( keyLight.intensity, 4.5 );
		approxEqual( keyLight.distance, 35 );
		approxEqual( keyLight.angle, Math.PI / 6 );

		// Clutter detached, HeroVase added under Room
		assert.equal( scene.getObjectByName( 'Clutter' ), undefined );
		const vase = room.getObjectByName( 'HeroVase' );
		assert.ok( vase );
		approxVec3( vase.position, new Vector3( 3, 1.5, - 2 ) );

		// Revert restores exact baseline state, original material ref, and original sibling order
		assert.equal( stack.revert( scene ), true );
		approxVec3( table.position, new Vector3( 1, 0, - 1 ) );
		approxEqual( table.rotation.y, 0 );
		approxVec3( table.scale, new Vector3( 1, 1, 1 ) );
		assert.equal( table.castShadow, true );
		assert.strictEqual( table.material, sharedMat );
		approxEqual( table.material.roughness, 0.9 );
		assert.equal( table.material.transparent, false );
		assert.deepEqual( table.userData, { orig: true } );

		approxEqual( keyLight.intensity, 2.0 );
		approxEqual( keyLight.distance, 20 );
		approxEqual( keyLight.angle, Math.PI / 4 );

		assert.equal( room.getObjectByName( 'HeroVase' ), undefined );
		assert.strictEqual( room.children[ 0 ], table );
		assert.strictEqual( room.children[ 1 ], chair );
		assert.strictEqual( room.children[ 2 ], clutter );

	} );

	it( 'round-trips SceneLayerStack cleanly through toJSON and fromJSON', () => {

		const layer = new SceneLayer( 'look' );
		layer.setOverride( 'Wall', { visible: false, material: { color: [ 0.2, 0.3, 0.4 ], roughness: 0.5 } } );
		layer.addObject( { id: 'p1', name: 'Prop1', asset: 'crate', position: [ 1, 2, 3 ] } );
		layer.defineVariant( 'mood', 'warm', { overrides: { KEY: { light: { intensity: 2.5 } } } } );

		const stack = new SceneLayerStack( [ layer ] );
		stack.setVariant( 'mood', 'warm' );

		const jsonStr = JSON.stringify( stack.toJSON() );
		const restored = SceneLayerStack.fromJSON( jsonStr );

		assert.deepEqual( restored.toJSON(), stack.toJSON() );
		assert.deepEqual( restored.compose(), stack.compose() );

	} );

	it( 'handles repeated applyTo after toggling layers/variants and removing layer-added objects cleanly', () => {

		const scene = new Scene();
		const box = new Mesh( new BoxGeometry( 1, 1, 1 ), new MeshStandardMaterial( { color: 0x444444 } ) );
		box.name = 'Box';
		scene.add( box );

		const addLayer = new SceneLayer( 'additions' );
		addLayer.addObject( { id: 'tempProp', name: 'TempProp', asset: 'prop', position: [ 1, 2, 3 ] } );

		const overrideLayer = new SceneLayer( 'override' );
		overrideLayer.setOverride( 'TempProp', { removed: true } );
		overrideLayer.setOverride( 'Box', { position: [ 5, 0, 0 ] } );

		const stack = new SceneLayerStack( [ addLayer, overrideLayer ] );
		const resolver = () => new Mesh( new BoxGeometry( 0.5, 0.5, 0.5 ), new MeshStandardMaterial() );

		// Apply with overrideLayer removing the added TempProp
		stack.applyTo( scene, resolver );
		assert.equal( scene.getObjectByName( 'TempProp' ), undefined );
		approxVec3( box.position, new Vector3( 5, 0, 0 ) );

		// Disable overrideLayer and re-apply -> TempProp appears and Box returns to baseline
		stack.setLayerActive( 'override', false );
		stack.applyTo( scene, resolver );
		assert.ok( scene.getObjectByName( 'TempProp' ) );
		approxVec3( box.position, new Vector3( 0, 0, 0 ) );

		// Re-enable overrideLayer, apply, then revert -> TempProp must NOT leak back into scene
		stack.setLayerActive( 'override', true );
		stack.applyTo( scene, resolver );
		assert.equal( scene.getObjectByName( 'TempProp' ), undefined );
		stack.revert( scene );
		assert.equal( scene.getObjectByName( 'TempProp' ), undefined );
		approxVec3( box.position, new Vector3( 0, 0, 0 ) );

	} );

} );

describe( 'Rusty3JS ProceduralScatter', () => {

	it( 'Mulberry32 is deterministic and works both called directly and with new', () => {

		const r1 = Mulberry32( 1337 );
		const r2 = new Mulberry32( 1337 );
		const r3 = Mulberry32( 'custom-seed' );
		const r4 = Mulberry32( 'custom-seed' );

		for ( let i = 0; i < 64; i ++ ) {

			const a = r1();
			const b = r2.next();
			assert.equal( a, b );
			assert.ok( a >= 0 && a < 1 );
			assert.equal( r3(), r4() );

		}

		assert.notEqual( Mulberry32( 1 )(), Mulberry32( 2 )() );

	} );

	it( 'valueNoise2D, fbm2D, and createNoise2D are deterministic, smooth, and bounded in [0, 1]', () => {

		const noiseFn = createNoise2D( 99, { scale: 0.2, octaves: 3 } );

		for ( let i = 0; i < 50; i ++ ) {

			const x = i * 0.37 - 5;
			const y = i * 0.29 - 3;
			const n1 = valueNoise2D( x, y, 42 );
			const n2 = valueNoise2D( x, y, 42 );
			assert.equal( n1, n2 );
			assert.ok( n1 >= 0 && n1 <= 1 );

			const near = valueNoise2D( x + 0.001, y + 0.001, 42 );
			assert.ok( Math.abs( n1 - near ) < 0.05, 'expected smooth continuity' );

			const f = fbm2D( x, y, { seed: 42, octaves: 4 } );
			assert.ok( f >= 0 && f <= 1 );

			const c = noiseFn( x, y );
			assert.ok( c >= 0 && c <= 1 );

		}

	} );

	it( 'poissonDiskSample strictly enforces minDistance, bounds, maxPoints, determinism, and densityMask', () => {

		const bounds = new Box3( new Vector3( - 10, 0, - 10 ), new Vector3( 10, 0, 10 ) );
		const minDistance = 1.5;

		const ptsA = poissonDiskSample( { bounds, minDistance, seed: 777, k: 30 } );
		const ptsB = poissonDiskSample( { bounds, minDistance, seed: 777, k: 30 } );

		assert.ok( ptsA.length > 50, `expected dense packing, got ${ ptsA.length }` );
		assert.equal( ptsA.length, ptsB.length );

		for ( let i = 0; i < ptsA.length; i ++ ) {

			assert.equal( ptsA[ i ].x, ptsB[ i ].x );
			assert.equal( ptsA[ i ].y, ptsB[ i ].y );
			assert.ok( ptsA[ i ].x >= - 10 && ptsA[ i ].x <= 10 );
			assert.ok( ptsA[ i ].y >= - 10 && ptsA[ i ].y <= 10 );

			for ( let j = i + 1; j < ptsA.length; j ++ ) {

				const d = ptsA[ i ].distanceTo( ptsA[ j ] );
				assert.ok( d >= minDistance - 1e-12, `Poisson violation: d=${ d } < ${ minDistance }` );

			}

		}

		// Respects maxPoints and Box2 bounds
		const capped = poissonDiskSample( {
			bounds: new Box2( new Vector2FromPool( 0, 0 ), new Vector2FromPool( 10, 10 ) ),
			minDistance: 0.5,
			maxPoints: 15,
			seed: 12
		} );
		assert.equal( capped.length, 15 );

		// Density mask blocks x < 0 completely
		const masked = poissonDiskSample( {
			bounds: { minX: - 10, maxX: 10, minZ: - 10, maxZ: 10 },
			minDistance: 1.5,
			seed: 55,
			densityMask: ( x ) => ( x >= 0 ? 1 : 0 )
		} );
		assert.ok( masked.length > 10 );
		for ( const p of masked ) {

			assert.ok( p.x >= 0, `expected masked point x >= 0, got ${ p.x }` );

		}

	} );

	it( 'ProceduralScatter.scatter snaps to tilted surfaces, aligns normals, filters slope/height/excludeZones/frustum, and builds InstancedMeshes', () => {

		// Build a 45-degree sloped ramp along +Z (facing +Y/+Z)
		const rampGeo = new PlaneGeometry( 20, 20 );
		rampGeo.rotateX( - Math.PI / 2 );
		const ramp = new Mesh( rampGeo, new MeshStandardMaterial() );
		ramp.rotation.x = Math.PI / 6; // 30 deg slope
		ramp.position.set( 0, 2, 0 );
		ramp.updateMatrixWorld( true );

		const expectedNormal = new Vector3( 0, 1, 0 ).applyEuler( ramp.rotation ).normalize();

		const excludeBox = new Box3( new Vector3( - 9, - 10, - 9 ), new Vector3( - 3, 10, - 3 ) );
		const excludeSphere = { center: new Vector3( 0, 2, 0 ), radius: 2.5 };

		const transforms = ProceduralScatter.scatter( {
			targets: [ ramp ],
			minDistance: 1.4,
			seed: 2026,
			alignToNormal: true,
			scaleMin: 0.75,
			scaleMax: 1.5,
			sinkOffset: 0.1,
			excludeZones: [ excludeBox, excludeSphere ],
			output: 'transforms'
		} );

		assert.ok( transforms.length > 10 );

		const localUp = new Vector3();

		for ( const t of transforms ) {

			// Normal aligns with ramp normal
			approxVec3( t.normal, expectedNormal, 1e-4 );
			localUp.set( 0, 1, 0 ).applyQuaternion( t.quaternion );
			approxVec3( localUp, expectedNormal, 1e-4 );

			// Uniform scale within [scaleMin, scaleMax]
			assert.ok( t.scale.x >= 0.75 && t.scale.x <= 1.5 );
			approxEqual( t.scale.x, t.scale.y );
			approxEqual( t.scale.y, t.scale.z );

			// Position lies on ramp plane shifted by -sinkOffset along normal
			const planeDist = t.position.clone().sub( ramp.position ).dot( expectedNormal );
			approxEqual( planeDist, - 0.1, 1e-4 );

			// None inside exclude zones (check pre-sink surface point)
			const surfacePt = t.position.clone().addScaledVector( expectedNormal, 0.1 );
			assert.equal( excludeBox.containsPoint( surfacePt ), false );
			assert.ok( surfacePt.distanceTo( excludeSphere.center ) > excludeSphere.radius - 1e-6 );

		}

		// Slope mask rejecting 30-degree ramp (maxSlope = 15 deg) yields 0 instances
		const tooSteep = ProceduralScatter.scatter( {
			targets: [ ramp ],
			minDistance: 1.5,
			seed: 2026,
			maxSlope: Math.PI / 12,
			output: 'transforms'
		} );
		assert.equal( tooSteep.length, 0 );

		// Frustum culling & frustumMargin
		const cam = new PerspectiveCamera( 45, 1, 0.5, 15 );
		cam.position.set( 0, 5, 10 );
		cam.lookAt( 0, 0, 0 );
		cam.updateMatrixWorld( true );
		cam.updateProjectionMatrix();

		const fullGround = ProceduralScatter.scatter( {
			bounds: { minX: - 20, maxX: 20, minZ: - 20, maxZ: 20 },
			minDistance: 2.0,
			seed: 42,
			output: 'transforms'
		} );
		const tightCulled = ProceduralScatter.scatter( {
			bounds: { minX: - 20, maxX: 20, minZ: - 20, maxZ: 20 },
			minDistance: 2.0,
			seed: 42,
			frustumCamera: cam,
			frustumMargin: 0,
			output: 'transforms'
		} );
		const marginCulled = ProceduralScatter.scatter( {
			bounds: { minX: - 20, maxX: 20, minZ: - 20, maxZ: 20 },
			minDistance: 2.0,
			seed: 42,
			frustumCamera: cam,
			frustumMargin: 3.0,
			output: 'transforms'
		} );

		assert.ok( tightCulled.length > 0 && tightCulled.length < fullGround.length );
		assert.ok( marginCulled.length > tightCulled.length && marginCulled.length <= fullGround.length );

		// InstancedMesh output with multiple prototypes
		const protoA = { geometry: new BoxGeometry( 0.5, 0.5, 0.5 ), material: new MeshStandardMaterial(), weight: 2, name: 'RockA' };
		const protoB = { geometry: new BoxGeometry( 0.3, 0.8, 0.3 ), material: new MeshStandardMaterial(), weight: 1, name: 'BushB' };

		const instanced = ProceduralScatter.scatter( {
			targets: [ ramp ],
			minDistance: 1.4,
			seed: 2026,
			alignToNormal: true,
			scaleMin: 0.75,
			scaleMax: 1.5,
			sinkOffset: 0.1,
			excludeZones: [ excludeBox, excludeSphere ],
			prototypes: [ protoA, protoB ]
		} );

		assert.equal( instanced.length, 2 );
		assert.ok( instanced[ 0 ] instanceof InstancedMesh );
		assert.ok( instanced[ 1 ] instanceof InstancedMesh );
		assert.equal( instanced[ 0 ].count + instanced[ 1 ].count, transforms.length );

	} );

	it( 'supports heightRange filtering, partial alignToNormal blending, exact seed reproducibility, and empty densityMask', () => {

		const rampGeo = new PlaneGeometry( 16, 16 );
		rampGeo.rotateX( - Math.PI / 2 );
		const ramp = new Mesh( rampGeo, new MeshStandardMaterial() );
		ramp.rotation.x = Math.PI / 6; // spans y in [-4, +4] across z in [-8, +8]
		ramp.updateMatrixWorld( true );

		const opts = {
			targets: [ ramp ],
			minDistance: 1.2,
			seed: 9001,
			heightRange: [ 0.5, 2.5 ],
			alignToNormal: 0.5,
			output: 'transforms'
		};

		const runA = ProceduralScatter.scatter( opts );
		const runB = ProceduralScatter.scatter( opts );

		assert.ok( runA.length > 5 );
		assert.equal( runA.length, runB.length );

		const rampNormal = new Vector3( 0, 1, 0 ).applyEuler( ramp.rotation ).normalize();
		const worldUp = new Vector3( 0, 1, 0 );

		for ( let i = 0; i < runA.length; i ++ ) {

			assert.ok( runA[ i ].position.y >= 0.5 - 1e-5 && runA[ i ].position.y <= 2.5 + 1e-5 );
			assert.deepEqual( runA[ i ].matrix.elements, runB[ i ].matrix.elements );

			// Partial alignment sits strictly between worldUp and rampNormal
			const up = new Vector3( 0, 1, 0 ).applyQuaternion( runA[ i ].quaternion );
			const angleToUp = Math.acos( Math.min( 1, Math.max( - 1, up.dot( worldUp ) ) ) );
			const angleToNormal = Math.acos( Math.min( 1, Math.max( - 1, up.dot( rampNormal ) ) ) );
			approxEqual( angleToUp, angleToNormal, 1e-3 );

		}

		// Zero density mask produces empty array cleanly
		const empty = poissonDiskSample( {
			bounds: { minX: 0, maxX: 5, minZ: 0, maxZ: 5 },
			minDistance: 0.5,
			seed: 1,
			densityMask: () => 0
		} );
		assert.equal( empty.length, 0 );

	} );

} );

// Helper to avoid adding Vector2 to top imports unless needed; verify Box2 accepts plain {x,y} or Vector2
function Vector2FromPool( x, y ) {

	return { x, y };

}

describe( 'Rusty3JS KitPlacement & ProxyHeroManager', () => {

	it( 'discovers socket_* children and registered sockets, and snaps sockets exactly in world space', () => {

		const target = new Group();
		target.name = 'CorridorA';
		target.position.set( 4, 1, - 3 );
		target.rotation.set( 0, Math.PI / 3, 0 );

		const targetSocket = new Object3D();
		targetSocket.name = 'socket_out';
		targetSocket.position.set( 0, 0, - 2 );
		targetSocket.rotation.set( 0, Math.PI / 6, 0 );
		target.add( targetSocket );

		const pieceParent = new Group();
		pieceParent.position.set( - 5, 2, 1 );
		pieceParent.rotation.set( 0, - Math.PI / 4, 0 );

		const piece = new Group();
		piece.name = 'CorridorB';
		piece.scale.set( 1.5, 1.5, 1.5 );
		pieceParent.add( piece );

		const pieceSocket = new Object3D();
		pieceSocket.name = 'socket_in';
		pieceSocket.position.set( 1, 0, 2 );
		pieceSocket.rotation.set( 0, - Math.PI / 2, 0 );
		piece.add( pieceSocket );

		// Discover sockets with and without prefix
		assert.ok( getSockets( target ).socket_out );
		assert.ok( getSocket( target, 'out' ) );
		assert.ok( getSocket( piece, 'socket_in' ) );

		// Snap with flipForward + yawOffset
		const res = snapSocketToSocket( piece, 'in', target, 'out', { flipForward: true, yawOffset: Math.PI / 4 } );

		const tPos = targetSocket.getWorldPosition( new Vector3() );
		const pPos = pieceSocket.getWorldPosition( new Vector3() );
		approxVec3( pPos, tPos, 1e-5 );

		const expectedSocketQuat = targetSocket.getWorldQuaternion( new Quaternion() )
			.multiply( new Quaternion().setFromAxisAngle( new Vector3( 0, 1, 0 ), Math.PI + Math.PI / 4 ) );
		const actualSocketQuat = pieceSocket.getWorldQuaternion( new Quaternion() );
		approxEqual( Math.abs( actualSocketQuat.dot( expectedSocketQuat ) ), 1, 1e-5 );

		// Returned world transform matches piece's actual world transform
		approxVec3( res.position, piece.getWorldPosition( new Vector3() ), 1e-5 );
		approxEqual( Math.abs( res.quaternion.dot( piece.getWorldQuaternion( new Quaternion() ) ) ), 1, 1e-5 );

		// Programmatic registerSockets with forward vector
		const plug = new Mesh( new BoxGeometry( 1, 1, 1 ), new MeshStandardMaterial() );
		registerSockets( plug, {
			mount: { position: [ 0, - 0.5, 0 ], forward: [ 0, 0, - 1 ] }
		} );
		assert.ok( getSocket( plug, 'mount' ) );

		const plugRes = snapSocketToSocket( plug, 'mount', target, 'out', { flipForward: false } );
		const plugMountWorld = getSocket( plug, 'mount' ).position.clone().applyMatrix4( plug.matrixWorld );
		approxVec3( plugMountWorld, tPos, 1e-5 );
		assert.ok( plugRes.position.isVector3 );

	} );

	it( 'snapToSurface aligns Box3 bottom pivot flush on flat and sloped surfaces', () => {

		const crate = new Mesh( new BoxGeometry( 1, 2, 1 ), new MeshStandardMaterial() );
		snapToSurface( crate, new Vector3( 2, 0.5, - 3 ), new Vector3( 0, 1, 0 ), { offset: 0.1, yaw: Math.PI / 4 } );

		const box = new Box3().setFromObject( crate );
		approxEqual( box.min.y, 0.6, 1e-5 );
		approxEqual( crate.position.x, 2, 1e-5 );
		approxEqual( crate.position.z, - 3, 1e-5 );
		approxEqual( crate.rotation.y, Math.PI / 4, 1e-5 );

		// Sloped 45-degree surface with alignNormal = true
		const slopeNormal = new Vector3( 0, 1, 1 ).normalize();
		const hitPt = new Vector3( 1, 1, 1 );
		snapToSurface( crate, hitPt, slopeNormal, { alignNormal: true, offset: 0 } );

		const localUp = new Vector3( 0, 1, 0 ).applyQuaternion( crate.quaternion );
		approxVec3( localUp, slopeNormal, 1e-5 );

		// Bottom center of crate in local space is (0, -1, 0); in world space it must land exactly on hitPt
		const bottomWorld = new Vector3( 0, - 1, 0 ).applyMatrix4( crate.matrixWorld );
		approxVec3( bottomWorld, hitPt, 1e-5 );

	} );

	it( 'snapToGrid and snapAngle quantize positions, Object3Ds, and rotations cleanly', () => {

		const v = snapToGrid( new Vector3( 1.26, - 0.1, 2.74 ), 0.5 );
		assert.equal( v.x, 1.5 );
		assert.ok( Object.is( v.y, 0 ) );
		assert.equal( v.z, 2.5 );

		const obj = new Object3D();
		obj.position.set( 3.1, 1.8, - 2.4 );
		obj.rotation.set( 0, 0.82, 0 );
		snapToGrid( obj, [ 1, 0, 0.5 ], Math.PI / 4 );
		assert.equal( obj.position.x, 3 );
		assert.equal( obj.position.y, 1.8 ); // Y step = 0 preserves Y
		assert.equal( obj.position.z, - 2.5 );
		approxEqual( obj.rotation.y, Math.PI / 4 );

		approxEqual( snapAngle( 1.6, Math.PI / 2 ), Math.PI / 2 );

	} );

	it( 'ProxyHeroManager swaps proxy <-> hero preserving transforms, visibility, shadows, sibling order, and async loaders', async () => {

		const scene = new Scene();
		const before = new Object3D();
		const after = new Object3D();

		const proxy = new Mesh( new BoxGeometry( 1, 1, 1 ), new MeshStandardMaterial() );
		proxy.name = 'Table';
		proxy.position.set( 2, 0.5, - 4 );
		proxy.rotation.set( 0.1, 0.7, - 0.2 );
		proxy.scale.set( 1.2, 1.0, 0.8 );
		proxy.visible = false;
		proxy.castShadow = true;
		proxy.receiveShadow = false;

		const heroGroup = new Group();
		const heroChildA = new Mesh( new BoxGeometry( 1, 0.2, 1 ), new MeshStandardMaterial() );
		const heroChildB = new Mesh( new BoxGeometry( 0.1, 1, 0.1 ), new MeshStandardMaterial() );
		heroChildA.castShadow = false;
		heroChildA.receiveShadow = true;
		heroGroup.add( heroChildA, heroChildB );

		scene.add( before, proxy, after );

		const mgr = new ProxyHeroManager();
		mgr.register( 'table', proxy, heroGroup );

		assert.equal( mgr.size, 1 );
		assert.equal( mgr.getMode( 'table' ), 'proxy' );

		// Swap to hero
		const activeHero = mgr.useHero( 'table' );
		assert.strictEqual( activeHero, heroGroup );
		assert.strictEqual( scene.children[ 1 ], heroGroup );
		assert.equal( proxy.parent, null );
		assert.equal( heroGroup.name, 'Table' );
		approxVec3( heroGroup.position, new Vector3( 2, 0.5, - 4 ) );
		approxVec3( heroGroup.scale, new Vector3( 1.2, 1.0, 0.8 ) );
		assert.equal( heroGroup.visible, false );
		assert.equal( heroGroup.castShadow, true );
		assert.equal( heroGroup.receiveShadow, false );
		assert.equal( heroChildA.castShadow, true );
		assert.equal( heroChildA.receiveShadow, false );

		// Edit hero and swap back to proxy -> edits must transfer!
		heroGroup.position.set( 9, 1, 3 );
		heroGroup.visible = true;
		heroGroup.receiveShadow = true;

		const activeProxy = mgr.toggle( 'table' );
		assert.strictEqual( activeProxy, proxy );
		assert.strictEqual( scene.children[ 1 ], proxy );
		approxVec3( proxy.position, new Vector3( 9, 1, 3 ) );
		assert.equal( proxy.visible, true );
		assert.equal( proxy.receiveShadow, true );

		// Async lazy hero loader
		const lazyProxy = new Mesh( new BoxGeometry( 0.5, 0.5, 0.5 ), new MeshStandardMaterial() );
		lazyProxy.position.set( - 1, 0, 2 );
		scene.add( lazyProxy );

		let loadCount = 0;
		mgr.register( 'lamp', lazyProxy, async () => {

			loadCount ++;
			return new Mesh( new BoxGeometry( 0.4, 1.2, 0.4 ), new MeshStandardMaterial() );

		} );

		await mgr.setAllModeAsync( 'hero' );
		assert.equal( loadCount, 1 );
		assert.equal( mgr.getMode( 'lamp' ), 'hero' );
		approxVec3( mgr.getActive( 'lamp' ).position, new Vector3( - 1, 0, 2 ) );

		// Subsequent swaps reuse cached hero without re-invoking loader
		mgr.useAllProxy();
		await mgr.setAllModeAsync( 'hero' );
		assert.equal( loadCount, 1 );

	} );

} );

describe( 'Rusty3JS GreyboxSetAdapter', () => {

	it( 'converts coordinates faithfully between greybox Z-up and Three.js Y-up', () => {

		const t = greyboxToThree( [ 1.5, 2.75, 0.9 ] );
		approxVec3( t, new Vector3( 1.5, 0.9, - 2.75 ) );

		const g = threeToGreybox( t );
		assert.deepEqual( g, [ 1.5, 2.75, 0.9 ] );

		// Zero does not become -0
		const zero = threeToGreybox( greyboxToThree( [ 0, 0, 0 ] ) );
		assert.ok( Object.is( zero[ 0 ], 0 ) );
		assert.ok( Object.is( zero[ 1 ], 0 ) );
		assert.ok( Object.is( zero[ 2 ], 0 ) );

	} );

	it( 'parses and round-trips real greybox example_room.json faithfully and integrates with SceneLayerStack', () => {

		const raw = existsSync( EXAMPLE_ROOM_PATH )
			? JSON.parse( readFileSync( EXAMPLE_ROOM_PATH, 'utf8' ) )
			: EXAMPLE_ROOM_FALLBACK;

		const { group, layer, metadata } = fromGreyboxJSON( raw );

		assert.equal( group.name, raw.name );
		assert.equal( metadata.name, raw.name );
		assert.deepEqual( metadata.world_color, raw.world_color );
		assert.ok( layer instanceof SceneLayer );

		// Check specific real example_room.json objects
		const wallBack = group.getObjectByName( 'WallBack' );
		assert.ok( wallBack && wallBack.isMesh );
		approxVec3( wallBack.position, new Vector3( 0, 0, - 3.075 ) );
		assert.equal( wallBack.castShadow, true );

		const windowGlass = group.getObjectByName( 'WindowGlass' );
		assert.ok( windowGlass && windowGlass.isMesh );
		approxVec3( windowGlass.position, new Vector3( - 1.6, 0.9, 3.11 ) );
		assert.equal( windowGlass.castShadow, false );
		assert.equal( windowGlass.userData.collide, false );
		approxEqual( windowGlass.material.emissiveIntensity, 0.55 );

		const door = group.getObjectByName( 'Door' );
		assert.ok( door && door.isMesh );
		assert.equal( door.userData.key, raw.blocks.find( ( b ) => b.name === 'Door' ).key );
		const doorRgb = new Color().copy( door.material.color ).getRGB( { r: 0, g: 0, b: 0 }, SRGBColorSpace );
		approxEqual( doorRgb.r, 0.45, 0.005 );
		approxEqual( doorRgb.g, 0.28, 0.005 );
		approxEqual( doorRgb.b, 0.14, 0.005 );

		const stool = group.getObjectByName( 'StoolMaya' );
		assert.ok( stool && stool.isMesh );
		assert.equal( stool.userData.greybox.shape, 'cylinder' );

		const keyLight = group.getObjectByName( 'KEY' );
		assert.ok( keyLight instanceof SpotLight );
		approxVec3( keyLight.position, new Vector3( - 1.6, 2.45, 2.6 ) );
		approxVec3( keyLight.target.position, new Vector3( 0.2, 0.7, - 0.8 ) );

		const lampLight = group.getObjectByName( 'LAMP' );
		assert.ok( lampLight instanceof PointLight );
		approxEqual( lampLight.intensity, 2.0 );

		// Full round-trip back to greybox JSON
		const exported = toGreyboxJSON( group, metadata );

		assert.equal( exported.name, raw.name );
		assert.equal( exported.description, raw.description );
		assert.deepEqual( exported.world_color, raw.world_color );
		assert.deepEqual( exported.ground, raw.ground );
		assert.equal( exported.blocks.length, raw.blocks.length );

		for ( let i = 0; i < raw.blocks.length; i ++ ) {

			const src = raw.blocks[ i ];
			const dst = exported.blocks[ i ];
			assert.equal( dst.name, src.name );
			assert.deepEqual( dst.pos, src.pos );
			assert.deepEqual( dst.size, src.size );

			if ( src.shape ) assert.equal( dst.shape, src.shape );
			if ( src.shade !== undefined ) approxEqual( dst.shade, src.shade, 0.002 );
			if ( src.rgb ) {

				approxEqual( dst.rgb[ 0 ], src.rgb[ 0 ], 0.002 );
				approxEqual( dst.rgb[ 1 ], src.rgb[ 1 ], 0.002 );
				approxEqual( dst.rgb[ 2 ], src.rgb[ 2 ], 0.002 );

			}

			if ( src.emit !== undefined ) approxEqual( dst.emit, src.emit, 0.002 );
			if ( src.shadow === false ) assert.equal( dst.shadow, false );
			if ( src.collide !== undefined ) assert.equal( dst.collide, src.collide );
			if ( src.key !== undefined ) assert.equal( dst.key, src.key );

		}

		assert.equal( exported.lights.length, raw.lights.length );
		assert.equal( exported.lights[ 0 ].name, 'KEY' );
		assert.equal( exported.lights[ 0 ].kind, 'key' );
		assert.equal( exported.lights[ 0 ].type, 'spot' );
		assert.deepEqual( exported.lights[ 0 ].pos, raw.lights[ 0 ].pos );
		assert.deepEqual( exported.lights[ 0 ].aim, raw.lights[ 0 ].aim );
		assert.equal( exported.lights[ 0 ].note, raw.lights[ 0 ].note );

		assert.equal( exported.lights[ 1 ].name, 'LAMP' );
		assert.equal( exported.lights[ 1 ].kind, 'practical' );
		assert.deepEqual( exported.lights[ 1 ].pos, raw.lights[ 1 ].pos );
		approxEqual( exported.lights[ 1 ].power, 2.0, 0.002 );

		assert.deepEqual( exported.marks, raw.marks );

		// SceneLayerStack integration: override Table & LAMP on imported group, export modified JSON, then revert
		const shot = new SceneLayer( 'shot_close' );
		shot.setOverride( 'Table', { position: [ 0.5, 0, - 1.2 ], rotation: new Euler( 0, Math.PI / 2, 0, 'YXZ' ) } );
		shot.setOverride( 'LAMP', { light: { intensity: 4.5 } } );

		const stack = new SceneLayerStack( [ layer, shot ] );
		stack.captureBaseline( group );
		stack.applyTo( group );

		const modified = GreyboxSetAdapter.toGreyboxJSON( group );
		const modTable = modified.blocks.find( ( b ) => b.name === 'Table' );
		const modLamp = modified.lights.find( ( l ) => l.name === 'LAMP' );
		assert.deepEqual( modTable.pos, [ 0.5, 1.2, 0 ] );
		assert.equal( modTable.yaw, 90 );
		approxEqual( modLamp.power, 4.5, 0.002 );

		// Revert restores original greybox positions
		stack.revert( group );
		const reverted = GreyboxSetAdapter.toGreyboxJSON( group );
		const revTable = reverted.blocks.find( ( b ) => b.name === 'Table' );
		assert.deepEqual( revTable.pos, [ 0, 0.6, 0 ] );
		assert.equal( revTable.yaw, undefined );

	} );

	it( 'round-trips all block shapes, yaw/rot angles, fill lights, and ground=false', () => {

		const customSet = {
			name: 'shape_test',
			world_color: [ 0.4, 0.45, 0.5 ],
			ground: false,
			blocks: [
				{ name: 'BoxTilted', pos: [ 1, 2, 0.5 ], size: [ 2, 1, 1.5 ], yaw: 45, rot: [ 15, - 20 ], shade: 0.6 },
				{ name: 'CylProp', pos: [ - 1, 0, 0 ], size: [ 0.6, 0.6, 1.2 ], shape: 'cylinder', shade: 0.7 },
				{ name: 'SphereProp', pos: [ 0, - 2, 0 ], size: [ 0.8, 0.8, 0.8 ], shape: 'sphere', rgb: [ 0.9, 0.4, 0.6 ], key: 'pink: marker' },
				{ name: 'CapsuleProp', pos: [ 2, - 1, 0 ], size: [ 0.4, 0.4, 1.4 ], shape: 'capsule', shade: 0.5 },
				{ name: 'PlaneProp', pos: [ 0, 0, 2 ], size: [ 2, 0.01, 1 ], shape: 'plane', shade: 0.8, collide: false }
			],
			lights: [
				{ name: 'SUN', kind: 'key', type: 'sun', pos: [ - 12, - 8, 10 ], aim: [ 0, 0, 0 ], color: [ 1.0, 0.95, 0.85 ] },
				{ name: 'FILL', kind: 'fill', pos: [ 8, 6, 4 ], aim: [ 0, 0, 1 ], color: [ 0.7, 0.8, 1.0 ], power: 0.6 }
			],
			marks: { START: [ 0, - 3, 0, 180 ] }
		};

		const { group, metadata } = fromGreyboxJSON( JSON.stringify( customSet ) );
		assert.equal( group.getObjectByName( 'GROUND' ), undefined );
		assert.equal( metadata.ground, false );

		const out = toGreyboxJSON( group, metadata );
		assert.equal( out.ground, false );
		assert.equal( out.blocks.length, 5 );
		assert.equal( out.blocks[ 0 ].yaw, 45 );
		assert.deepEqual( out.blocks[ 0 ].rot, [ 15, - 20 ] );
		assert.equal( out.blocks[ 1 ].shape, 'cylinder' );
		assert.equal( out.blocks[ 2 ].shape, 'sphere' );
		assert.equal( out.blocks[ 3 ].shape, 'capsule' );
		assert.equal( out.blocks[ 4 ].shape, 'plane' );
		assert.equal( out.lights.length, 2 );
		assert.equal( out.lights[ 0 ].type, 'sun' );
		assert.equal( out.lights[ 1 ].kind, 'fill' );
		approxEqual( out.lights[ 1 ].power, 0.6, 0.002 );
		assert.deepEqual( out.marks.START, [ 0, - 3, 0, 180 ] );

	} );

} );
