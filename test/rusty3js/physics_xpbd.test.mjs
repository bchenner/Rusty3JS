import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import {
	BoxGeometry,
	Mesh,
	MeshStandardMaterial,
	Object3D,
	SphereGeometry,
	Vector3
} from 'three';

import {
	PhysicsWorld,
	ClothBody,
	SoftBody,
	RigidBody,
	setPhysicsWasmBridge,
	getPhysicsWasmBridge
} from '../../examples/jsm/fx/PhysicsWorld.js';

const kernels = getPhysicsWasmBridge();

function assertAllFinite( typedArray, label ) {

	for ( let i = 0; i < typedArray.length; i ++ ) {

		assert.ok(
			Number.isFinite( typedArray[ i ] ),
			`${ label } contains non-finite value ${ typedArray[ i ] } at index ${ i }`
		);

	}

}

function assertUnitNormals( normalArray, label ) {

	for ( let i = 0; i < normalArray.length; i += 3 ) {

		const nx = normalArray[ i ];
		const ny = normalArray[ i + 1 ];
		const nz = normalArray[ i + 2 ];
		const len = Math.sqrt( nx * nx + ny * ny + nz * nz );
		assert.ok(
			Math.abs( len - 1 ) < 1e-4,
			`${ label } normal at vertex ${ i / 3 } is not unit length (len=${ len })`
		);

	}

}

function assertClose( actual, expected, eps = 1e-4, message = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, eps=${ eps }`
	);

}

describe( 'ClothBody XPBD Simulation', () => {

	it( 'keeps pinned top edge fixed while bottom drapes smoothly under gravity with updated normals and zero NaNs', () => {

		const world = new PhysicsWorld( {
			gravity: [ 0, - 9.81, 0 ],
			groundY: 0,
			fixedDt: 1 / 120,
			substeps: 4
		} );

		// Start horizontal so the cloth must swing & drape down smoothly under gravity
		const cloth = new ClothBody( {
			width: 2.0,
			height: 1.6,
			segmentsX: 8,
			segmentsY: 8,
			position: [ 0, 3.0, 0 ],
			rotation: [ - Math.PI / 2, 0, 0 ],
			stretchCompliance: 0.0001,
			bendCompliance: 0.5,
			drag: 1.5
		} );
		cloth.pinEdge( 'top' );
		world.addCloth( cloth );

		const cols = cloth.segmentsX + 1;
		const rows = cloth.segmentsY + 1;
		const initialTop = [];
		const initialBottomY = [];

		for ( let ix = 0; ix < cols; ix ++ ) {

			initialTop.push( cloth.getVertexPosition( ix, new Vector3() ) );
			initialBottomY.push( cloth.getVertexPosition( ( rows - 1 ) * cols + ix, new Vector3() ).y );

		}

		const initialNormals = new Float32Array( cloth.geometry.getAttribute( 'normal' ).array );

		world.evaluate( 2.0 );

		const posAttr = cloth.geometry.getAttribute( 'position' );
		const normAttr = cloth.geometry.getAttribute( 'normal' );
		assertAllFinite( posAttr.array, 'Cloth positions' );
		assertAllFinite( normAttr.array, 'Cloth normals' );
		assertUnitNormals( normAttr.array, 'Cloth' );

		// Top pinned edge must remain strictly immobilized
		const v = new Vector3();

		for ( let ix = 0; ix < cols; ix ++ ) {

			cloth.getVertexPosition( ix, v );
			assertClose( v.x, initialTop[ ix ].x, 1e-6, `Pinned vertex ${ ix } X` );
			assertClose( v.y, initialTop[ ix ].y, 1e-6, `Pinned vertex ${ ix } Y` );
			assertClose( v.z, initialTop[ ix ].z, 1e-6, `Pinned vertex ${ ix } Z` );

		}

		// Bottom edge must have draped smoothly downward to ~y = 3.0 - 1.6 = 1.4 without over-stretching
		let avgBottomY = 0;

		for ( let ix = 0; ix < cols; ix ++ ) {

			cloth.getVertexPosition( ( rows - 1 ) * cols + ix, v );
			avgBottomY += v.y;

		}

		avgBottomY /= cols;
		assert.ok(
			avgBottomY < initialBottomY[ 0 ] - 1.3 && avgBottomY > initialBottomY[ 0 ] - 1.75,
			`Expected bottom edge to drape smoothly to ~1.4m (start=${ initialBottomY[ 0 ] }, now=${ avgBottomY })`
		);

		// Smooth normals must have rotated away from initial flat plane normal
		let maxNormalDiff = 0;

		for ( let i = 0; i < initialNormals.length; i ++ ) {

			maxNormalDiff = Math.max( maxNormalDiff, Math.abs( normAttr.array[ i ] - initialNormals[ i ] ) );

		}

		assert.ok( maxNormalDiff > 0.5, `Normals should update as cloth drapes (maxDiff=${ maxNormalDiff })` );

		world.dispose();

	} );

	it( 'deflects hanging cloth sideways under deterministic wind and turbulence', () => {

		// Hanging curtain oriented in YZ plane so +X wind blows directly across its broadside face
		const worldCalm = new PhysicsWorld( { gravity: [ 0, - 9.81, 0 ], groundY: 0 } );
		const clothCalm = new ClothBody( {
			width: 1.8,
			height: 1.8,
			segmentsX: 8,
			segmentsY: 8,
			position: [ 0, 3.0, 0 ],
			rotation: [ 0, Math.PI / 2, 0 ],
			drag: 0.2
		} );
		clothCalm.pinEdge( 'top' );
		worldCalm.addCloth( clothCalm );

		const worldWind = new PhysicsWorld( { gravity: [ 0, - 9.81, 0 ], groundY: 0 } );
		const clothWind = new ClothBody( {
			width: 1.8,
			height: 1.8,
			segmentsX: 8,
			segmentsY: 8,
			position: [ 0, 3.0, 0 ],
			rotation: [ 0, Math.PI / 2, 0 ],
			drag: 0.2
		} );
		clothWind.pinEdge( 'top' );
		clothWind.setWind( { direction: [ 1, 0, 0.2 ], strength: 8.5, turbulence: 2.0 } );
		worldWind.addCloth( clothWind );

		worldCalm.evaluate( 0.9 );
		worldWind.evaluate( 0.9 );

		const cols = clothWind.segmentsX + 1;
		const rows = clothWind.segmentsY + 1;
		const vCalm = new Vector3();
		const vWind = new Vector3();

		let avgCalmX = 0;
		let avgWindX = 0;

		for ( let ix = 0; ix < cols; ix ++ ) {

			const idx = ( rows - 1 ) * cols + ix;
			clothCalm.getVertexPosition( idx, vCalm );
			clothWind.getVertexPosition( idx, vWind );
			avgCalmX += vCalm.x;
			avgWindX += vWind.x;

		}

		avgCalmX /= cols;
		avgWindX /= cols;

		assert.ok(
			avgWindX - avgCalmX > 0.6,
			`Wind should deflect bottom of cloth sideways in +X (calm=${ avgCalmX }, wind=${ avgWindX })`
		);
		assertAllFinite( clothWind.geometry.getAttribute( 'position' ).array, 'Wind cloth positions' );

		worldCalm.dispose();
		worldWind.dispose();

	} );

	it( 'prevents cloth penetration against sphere, capsule, and box colliders', () => {

		const world = new PhysicsWorld( { gravity: [ 0, - 9.81, 0 ], groundY: 0 } );

		const sphereCenter = new Vector3( - 0.65, 1.3, 0 );
		const sphereRadius = 0.55;
		world.addSphereCollider( sphereCenter, sphereRadius );

		const capA = new Vector3( 0.65, 1.25, - 0.5 );
		const capB = new Vector3( 0.65, 1.25, 0.5 );
		const capRadius = 0.42;
		world.addCapsuleCollider( capA, capB, capRadius );

		const boxMin = new Vector3( - 0.3, 0.1, - 0.3 );
		const boxMax = new Vector3( 0.3, 0.65, 0.3 );
		world.addBoxCollider( boxMin, boxMax );

		// Drop a horizontal cloth sheet right onto the sphere + capsule + box colliders
		const cloth = new ClothBody( {
			width: 2.6,
			height: 2.0,
			segmentsX: 14,
			segmentsY: 12,
			position: [ 0, 2.3, 0 ],
			rotation: [ - Math.PI / 2, 0, 0 ],
			stretchCompliance: 0.0001,
			bendCompliance: 0.01,
			friction: 0.45
		} );
		world.addCloth( cloth );

		world.evaluate( 1.0 );

		const pos = cloth.positions;
		assertAllFinite( pos, 'Collider cloth positions' );
		assertUnitNormals( cloth.geometry.getAttribute( 'normal' ).array, 'Collider cloth' );

		const ab = new Vector3().subVectors( capB, capA );
		const abLenSq = ab.lengthSq();
		const p = new Vector3();
		const closest = new Vector3();

		let contactedSphereOrCapsule = 0;

		for ( let i = 0; i < cloth.particleCount; i ++ ) {

			p.set( pos[ i * 3 ], pos[ i * 3 + 1 ], pos[ i * 3 + 2 ] );

			// Ground constraint
			assert.ok( p.y >= - 1e-4, `Particle ${ i } penetrated ground: y=${ p.y }` );

			// Sphere non-penetration
			const dSphere = p.distanceTo( sphereCenter );
			assert.ok(
				dSphere >= sphereRadius - 1e-3,
				`Particle ${ i } penetrated sphere collider: dist=${ dSphere } < r=${ sphereRadius }`
			);
			if ( dSphere <= sphereRadius + 0.08 ) contactedSphereOrCapsule ++;

			// Capsule non-penetration
			const t = Math.max( 0, Math.min( 1, p.clone().sub( capA ).dot( ab ) / abLenSq ) );
			closest.copy( capA ).addScaledVector( ab, t );
			const dCap = p.distanceTo( closest );
			assert.ok(
				dCap >= capRadius - 1e-3,
				`Particle ${ i } penetrated capsule collider: dist=${ dCap } < r=${ capRadius }`
			);
			if ( dCap <= capRadius + 0.08 ) contactedSphereOrCapsule ++;

			// Box non-penetration (must not sit strictly deep inside AABB)
			const insideBox = p.x > boxMin.x + 1e-3 && p.x < boxMax.x - 1e-3
				&& p.y > boxMin.y + 1e-3 && p.y < boxMax.y - 1e-3
				&& p.z > boxMin.z + 1e-3 && p.z < boxMax.z - 1e-3;
			assert.strictEqual( insideBox, false, `Particle ${ i } penetrated AABB box collider` );

		}

		assert.ok(
			contactedSphereOrCapsule >= 10,
			`Cloth should drape directly onto sphere/capsule colliders (contacts=${ contactedSphereOrCapsule })`
		);

		world.dispose();

	} );

	it( 'supports pinToObject attachment to an animated Three.js Object3D', () => {

		const anchor = new Object3D();
		anchor.position.set( 0, 3.0, 0 );
		const localOffset = new Vector3( 0.2, 0.1, 0 );

		const world = new PhysicsWorld( {
			gravity: [ 0, - 9.81, 0 ],
			groundY: 0,
			onBeforeStep: ( simTime ) => {

				anchor.position.set( Math.sin( simTime * 2.0 ) * 1.2, 3.0, 0 );

			}
		} );

		const cloth = new ClothBody( {
			width: 1.0,
			height: 1.0,
			segmentsX: 4,
			segmentsY: 4,
			position: [ 0, 2.5, 0 ]
		} );
		cloth.pinToObject( 0, anchor, localOffset );
		cloth.pinToObject( 4, anchor, new Vector3( 1.2, 0.1, 0 ) );
		world.addCloth( cloth );

		world.evaluate( 0.5 );

		const expectedX = Math.sin( ( 0.5 - world.fixedDt ) * 2.0 ) * 1.2 + localOffset.x;
		const v0 = cloth.getVertexPosition( 0, new Vector3() );
		assertClose( v0.x, expectedX, 0.03, 'pinToObject vertex follows animated anchor X' );
		assertClose( v0.y, 3.1, 1e-4, 'pinToObject vertex follows animated anchor Y' );

		world.dispose();

	} );

} );

describe( 'RigidBody 3D Collision & Impulse Solver', () => {

	it( 'bounces a falling sphere on ground according to restitution and settles cleanly', () => {

		const makeDropWorld = ( restitution ) => {

			const world = new PhysicsWorld( {
				gravity: [ 0, - 9.81, 0 ],
				groundY: 0,
				fixedDt: 1 / 120,
				substeps: 4
			} );
			const mesh = new Mesh( new SphereGeometry( 0.5, 12, 8 ), new MeshStandardMaterial() );
			mesh.position.set( 0, 3.0, 0 );
			const rb = new RigidBody( mesh, {
				shape: 'sphere',
				radius: 0.5,
				mass: 1.0,
				restitution,
				friction: 0.4
			} );
			world.addRigidBody( rb );
			return { world, mesh, rb };

		};

		const high = makeDropWorld( 0.75 );
		const low = makeDropWorld( 0.25 );

		let highHitGround = false;
		let highBounceApex = 0;
		let lowHitGround = false;
		let lowBounceApex = 0;

		for ( let i = 0; i < 240; i ++ ) {

			high.world.step( 1 / 120 );
			low.world.step( 1 / 120 );

			assert.ok( high.mesh.position.y >= 0.5 - 1e-4, 'High restitution sphere must not penetrate ground' );
			assert.ok( low.mesh.position.y >= 0.5 - 1e-4, 'Low restitution sphere must not penetrate ground' );

			if ( ! highHitGround && high.rb.velocity.y > 0.5 ) highHitGround = true;
			if ( highHitGround && high.mesh.position.y > highBounceApex ) highBounceApex = high.mesh.position.y;

			if ( ! lowHitGround && low.rb.velocity.y > 0.2 ) lowHitGround = true;
			if ( lowHitGround && low.mesh.position.y > lowBounceApex ) lowBounceApex = low.mesh.position.y;

		}

		// Theoretical first bounce apex: 0.5 + e^2 * (3.0 - 0.5)
		// e = 0.75 -> ~1.906m; e = 0.25 -> ~0.656m
		assert.ok( highHitGround, 'High restitution sphere should bounce upward' );
		assert.ok( highBounceApex > 1.65 && highBounceApex < 2.05, `Expected high bounce apex ~1.9m (got ${ highBounceApex })` );
		assert.ok( lowBounceApex < highBounceApex - 0.8, `Lower restitution (${ lowBounceApex }) must bounce significantly lower than higher restitution (${ highBounceApex })` );

		// Advance further and verify sphere settles cleanly on ground
		high.world.evaluate( 8.0 );
		assertClose( high.mesh.position.y, 0.5, 1e-3, 'Sphere should settle cleanly at y = groundY + radius' );
		assert.ok( Math.abs( high.rb.velocity.y ) < 0.05, `Settled sphere vy should be near zero (got ${ high.rb.velocity.y })` );

	} );

	it( 'couples ground Coulomb friction to sphere rolling angular velocity', () => {

		const world = new PhysicsWorld( { gravity: [ 0, - 9.81, 0 ], groundY: 0 } );
		const mesh = new Mesh( new SphereGeometry( 0.5, 12, 8 ), new MeshStandardMaterial() );
		mesh.position.set( 0, 0.5, 0 );

		const rb = new RigidBody( mesh, {
			shape: 'sphere',
			radius: 0.5,
			mass: 1.0,
			restitution: 0.1,
			friction: 0.6
		} );
		rb.applyImpulse( [ 4.0, 0, 0 ] );
		world.addRigidBody( rb );

		world.evaluate( 0.5 );

		assert.ok( mesh.position.x > 0.5, 'Sphere should roll forward in +X' );
		assert.ok( rb.angularVelocity.z < - 1.0, `Forward +X rolling should induce negative Z angular velocity (got ${ rb.angularVelocity.z })` );
		assert.ok( Math.abs( mesh.quaternion.w ) < 0.99, 'Quaternion should rotate smoothly while rolling' );

	} );

	it( 'exchanges momentum and separates two colliding spheres without overlap', () => {

		const world = new PhysicsWorld( {
			gravity: [ 0, 0, 0 ],
			groundY: null,
			fixedDt: 1 / 120,
			substeps: 4
		} );

		const meshA = new Mesh( new SphereGeometry( 0.5, 12, 8 ), new MeshStandardMaterial() );
		meshA.position.set( - 1.5, 1.0, 0 );
		const rbA = new RigidBody( meshA, {
			shape: 'sphere',
			radius: 0.5,
			mass: 1.0,
			restitution: 1.0,
			friction: 0.0,
			velocity: [ 4.0, 0, 0 ]
		} );

		const meshB = new Mesh( new SphereGeometry( 0.5, 12, 8 ), new MeshStandardMaterial() );
		meshB.position.set( 0.0, 1.0, 0 );
		const rbB = new RigidBody( meshB, {
			shape: 'sphere',
			radius: 0.5,
			mass: 1.0,
			restitution: 1.0,
			friction: 0.0,
			velocity: [ 0, 0, 0 ]
		} );

		world.addRigidBody( rbA );
		world.addRigidBody( rbB );

		let minDist = Infinity;

		for ( let i = 0; i < 80; i ++ ) {

			world.step( 1 / 120 );
			const d = meshA.position.distanceTo( meshB.position );
			if ( d < minDist ) minDist = d;

		}

		// Non-overlap check
		assert.ok( minDist >= 1.0 - 1e-3, `Colliding spheres must not overlap (minDist=${ minDist })` );

		// Equal-mass elastic momentum transfer: A nearly stops, B moves at ~4 m/s
		assert.ok( Math.abs( rbA.velocity.x ) < 0.15, `Sphere A should transfer momentum (vx=${ rbA.velocity.x })` );
		assert.ok( rbB.velocity.x > 3.7, `Sphere B should gain momentum (vx=${ rbB.velocity.x })` );
		assert.ok( meshB.position.x > 1.0, 'Sphere B should travel forward in +X after impact' );

	} );

	it( 'blocks falling dynamic spheres and boxes with static box obstacles', () => {

		const world = new PhysicsWorld( { gravity: [ 0, - 9.81, 0 ], groundY: 0 } );

		const platformMesh = new Mesh( new BoxGeometry( 3.0, 1.0, 3.0 ), new MeshStandardMaterial() );
		platformMesh.position.set( 0, 1.0, 0 ); // Top surface at y = 1.5
		const platform = new RigidBody( platformMesh, {
			shape: 'box',
			halfExtents: [ 1.5, 0.5, 1.5 ],
			mass: 0,
			restitution: 0.3,
			friction: 0.5
		} );
		world.addRigidBody( platform );

		const sphereMesh = new Mesh( new SphereGeometry( 0.4, 12, 8 ), new MeshStandardMaterial() );
		sphereMesh.position.set( - 0.5, 3.2, 0 );
		const sphere = new RigidBody( sphereMesh, {
			shape: 'sphere',
			radius: 0.4,
			mass: 1.0,
			restitution: 0.35,
			friction: 0.4
		} );
		world.addRigidBody( sphere );

		const boxMesh = new Mesh( new BoxGeometry( 0.6, 0.6, 0.6 ), new MeshStandardMaterial() );
		boxMesh.position.set( 0.6, 3.2, 0 );
		const dynBox = new RigidBody( boxMesh, {
			shape: 'box',
			halfExtents: [ 0.3, 0.3, 0.3 ],
			mass: 1.0,
			restitution: 0.2,
			friction: 0.5
		} );
		world.addRigidBody( dynBox );

		world.evaluate( 2.5 );

		// Static platform must remain unmoved
		assertClose( platformMesh.position.y, 1.0, 1e-6, 'Static platform must stay fixed' );

		// Sphere must rest on top of platform (y = 1.5 + 0.4 = 1.9), never fall through to ground
		assert.ok(
			sphereMesh.position.y >= 1.9 - 0.02,
			`Sphere should be blocked by static box platform at y>=1.9 (got ${ sphereMesh.position.y })`
		);

		// Dynamic box must rest on top of platform (y = 1.5 + 0.3 = 1.8)
		assert.ok(
			boxMesh.position.y >= 1.8 - 0.02,
			`Dynamic box should be blocked by static box platform at y>=1.8 (got ${ boxMesh.position.y })`
		);

	} );

} );

describe( 'SoftBody XPBD Squishy Mesh', () => {

	it( 'bounces on ground and preserves approximate volume without exploding or NaNs', () => {

		const world = new PhysicsWorld( {
			gravity: [ 0, - 9.81, 0 ],
			groundY: 0,
			fixedDt: 1 / 120,
			substeps: 4
		} );

		const soft = new SoftBody( {
			radius: 0.6,
			detail: 1,
			position: [ 0, 2.2, 0 ],
			mass: 1.0,
			stiffness: 0.85,
			volumeCompliance: 0.0004,
			drag: 0.03
		} );
		world.addSoftBody( soft );

		const restVolume = soft.restVolume;
		assert.ok( restVolume > 0.6 && restVolume < 1.0, `Expected icosphere restVolume ~0.75-0.9 (got ${ restVolume })` );

		const center = new Vector3();
		let minCenterY = Infinity;
		let maxPostBounceY = - Infinity;
		let hitLowest = false;
		let minVolumeRatio = Infinity;
		let maxVolumeRatio = 0;

		for ( let i = 0; i < 180; i ++ ) {

			world.step( 1 / 120 );
			soft.getCenter( center );
			const volRatio = soft.getVolume() / restVolume;

			if ( volRatio < minVolumeRatio ) minVolumeRatio = volRatio;
			if ( volRatio > maxVolumeRatio ) maxVolumeRatio = volRatio;

			if ( center.y < minCenterY ) {

				minCenterY = center.y;

			} else if ( ! hitLowest && minCenterY < 0.72 && center.y > minCenterY + 0.03 ) {

				hitLowest = true;

			}

			if ( hitLowest && center.y > maxPostBounceY ) {

				maxPostBounceY = center.y;

			}

		}

		assertAllFinite( soft.positions, 'SoftBody positions' );
		assertAllFinite( soft.geometry.getAttribute( 'normal' ).array, 'SoftBody normals' );
		assertUnitNormals( soft.geometry.getAttribute( 'normal' ).array, 'SoftBody' );

		assert.ok( hitLowest, `SoftBody should squash on ground and rebound upward (minY=${ minCenterY })` );
		assert.ok(
			maxPostBounceY > minCenterY + 0.12,
			`SoftBody should visibly bounce back up (minY=${ minCenterY }, postBounceY=${ maxPostBounceY })`
		);

		// Volume preservation check (must not collapse or explode)
		assert.ok(
			minVolumeRatio > 0.55 && maxVolumeRatio < 1.35,
			`SoftBody volume should stay bounded (minRatio=${ minVolumeRatio }, maxRatio=${ maxVolumeRatio })`
		);

		// After settling, volume should remain close to rest volume
		const finalVolRatio = soft.getVolume() / restVolume;
		assert.ok(
			finalVolRatio > 0.75 && finalVolRatio < 1.25,
			`SoftBody final volume ratio should remain close to 1.0 (got ${ finalVolRatio })`
		);

		world.dispose();

	} );

} );

describe( 'PhysicsWorld Cinema Timeline Bit-for-Bit Determinism & WASM Bridge', () => {

	it( 'produces bit-for-bit identical states across evaluate(1.2) -> evaluate(0.4) -> evaluate(1.2) and sub-frame motion blur seeks', () => {

		const world = new PhysicsWorld( {
			gravity: [ 0, - 9.81, 0 ],
			groundY: 0,
			fixedDt: 1 / 120,
			substeps: 4,
			snapshotIntervalSteps: 30
		} );

		world.addSphereCollider( [ 0, 1.4, 0.3 ], 0.45 );

		const cloth = new ClothBody( {
			width: 1.6,
			height: 1.6,
			segmentsX: 8,
			segmentsY: 8,
			position: [ 0, 2.8, 0 ]
		} );
		cloth.pinEdge( 'top' );
		cloth.setWind( { direction: [ 0.8, 0, 0.6 ], strength: 6.0, turbulence: 2.5 } );
		world.addCloth( cloth );

		const soft = new SoftBody( {
			radius: 0.5,
			detail: 1,
			position: [ 2.2, 2.0, 0 ]
		} );
		world.addSoftBody( soft );

		const rbMesh = new Mesh( new SphereGeometry( 0.4, 12, 8 ), new MeshStandardMaterial() );
		rbMesh.position.set( - 2.0, 2.6, 0 );
		const rb = new RigidBody( rbMesh, {
			shape: 'sphere',
			radius: 0.4,
			mass: 1.0,
			restitution: 0.7,
			friction: 0.4,
			velocity: [ 1.2, 0, 0.4 ]
		} );
		world.addRigidBody( rb );

		// Capture at t = 1.2
		world.evaluate( 1.2 );
		const clothSnap12 = new Float32Array( cloth.geometry.getAttribute( 'position' ).array );
		const clothBits12 = new Uint32Array( clothSnap12.buffer );
		const softSnap12 = new Float32Array( soft.geometry.getAttribute( 'position' ).array );
		const softBits12 = new Uint32Array( softSnap12.buffer );
		const rbPos12 = rbMesh.position.clone();
		const rbQuat12 = rbMesh.quaternion.clone();

		// Seek backward to t = 0.4 and confirm state genuinely moved
		world.evaluate( 0.4 );
		const clothSnap04 = new Float32Array( cloth.geometry.getAttribute( 'position' ).array );
		let maxDiff04 = 0;

		for ( let i = 0; i < clothSnap12.length; i ++ ) {

			maxDiff04 = Math.max( maxDiff04, Math.abs( clothSnap12[ i ] - clothSnap04[ i ] ) );

		}

		assert.ok( maxDiff04 > 0.05, `Seeking back to t=0.4 should differ from t=1.2 (maxDiff=${ maxDiff04 })` );

		// Seek forward again to t = 1.2 -> must be bit-for-bit identical!
		world.evaluate( 1.2 );
		const clothSnap12Again = new Float32Array( cloth.geometry.getAttribute( 'position' ).array );
		const clothBits12Again = new Uint32Array( clothSnap12Again.buffer );
		const softSnap12Again = new Float32Array( soft.geometry.getAttribute( 'position' ).array );
		const softBits12Again = new Uint32Array( softSnap12Again.buffer );

		assert.deepStrictEqual( clothBits12Again, clothBits12, 'Cloth positions at t=1.2 must be bit-for-bit identical' );
		assert.deepStrictEqual( softBits12Again, softBits12, 'SoftBody positions at t=1.2 must be bit-for-bit identical' );
		assertClose( rbMesh.position.x, rbPos12.x, 1e-6, 'RigidBody X identical at t=1.2' );
		assertClose( rbMesh.position.y, rbPos12.y, 1e-6, 'RigidBody Y identical at t=1.2' );
		assertClose( rbMesh.position.z, rbPos12.z, 1e-6, 'RigidBody Z identical at t=1.2' );
		assertClose( rbMesh.quaternion.x, rbQuat12.x, 1e-6, 'RigidBody qx identical at t=1.2' );
		assertClose( rbMesh.quaternion.y, rbQuat12.y, 1e-6, 'RigidBody qy identical at t=1.2' );
		assertClose( rbMesh.quaternion.z, rbQuat12.z, 1e-6, 'RigidBody qz identical at t=1.2' );
		assertClose( rbMesh.quaternion.w, rbQuat12.w, 1e-6, 'RigidBody qw identical at t=1.2' );

		// Sub-frame motion-blur timestamp determinism: evaluate(1.203) -> evaluate(0.405) -> evaluate(1.203)
		world.evaluate( 1.203 );
		const subClothA = new Uint32Array( new Float32Array( cloth.geometry.getAttribute( 'position' ).array ).buffer );
		const subRbA = rbMesh.position.clone();

		world.evaluate( 0.405 );
		world.evaluate( 1.203 );
		const subClothB = new Uint32Array( new Float32Array( cloth.geometry.getAttribute( 'position' ).array ).buffer );

		assert.deepStrictEqual( subClothB, subClothA, 'Sub-frame motion blur seek t=1.203 must be bit-for-bit identical' );
		assertClose( rbMesh.position.x, subRbA.x, 1e-6 );
		assertClose( rbMesh.position.y, subRbA.y, 1e-6 );
		assertClose( rbMesh.position.z, subRbA.z, 1e-6 );

		// Reset restores exact t = 0 state and re-evaluating t = 1.2 from scratch is STILL bit-identical
		world.reset();
		assertClose( rbMesh.position.x, - 2.0, 1e-6 );
		assertClose( rbMesh.position.y, 2.6, 1e-6 );
		world.evaluate( 1.2 );
		const clothBitsAfterReset = new Uint32Array( new Float32Array( cloth.geometry.getAttribute( 'position' ).array ).buffer );
		assert.deepStrictEqual( clothBitsAfterReset, clothBits12, 'Re-evaluating t=1.2 after reset() must be bit-for-bit identical' );

		world.dispose();

	} );

	it( 'dispatches to optional setPhysicsWasmBridge hook and falls back cleanly when unset', () => {

		let clothCalls = 0;
		let rigidCalls = 0;

		const mockBridge = {
			stepCloth: () => {

				clothCalls ++;
				return false; // Fall through to pure-JS solver

			},
			stepRigidBodies: () => {

				rigidCalls ++;
				return false; // Fall through to pure-JS solver

			}
		};

		try {

			setPhysicsWasmBridge( mockBridge );
			assert.strictEqual( getPhysicsWasmBridge(), mockBridge );

			const world = new PhysicsWorld( { fixedDt: 1 / 60, substeps: 2 } );
			const cloth = new ClothBody( { width: 1, height: 1, segmentsX: 2, segmentsY: 2 } );
			cloth.pinEdge( 'top' );
			world.addCloth( cloth );

			const mesh = new Mesh( new SphereGeometry( 0.5, 8, 6 ), new MeshStandardMaterial() );
			mesh.position.set( 0, 2, 0 );
			world.addRigidBody( new RigidBody( mesh, { radius: 0.5 } ) );

			world.step( 1 / 30 ); // 2 fixed steps

			assert.strictEqual( clothCalls, 2 );
			assert.strictEqual( rigidCalls, 2 );
			assert.ok( mesh.position.y < 2, 'Pure-JS fallback must advance physics when bridge returns false' );

			world.dispose();

		} finally {

			setPhysicsWasmBridge( null );
			assert.strictEqual( getPhysicsWasmBridge(), null );

		}

	} );

	// Cloth in the wind, a soft ball and 27 tumbling bodies, over the ground and all kinds of colliders.
	function simulateAll( seconds, bridge ) {

		setPhysicsWasmBridge( bridge );
		const world = new PhysicsWorld( { fixedDt: 1 / 60, substeps: 4 } );
		world.addSphereCollider( new Vector3( - 0.6, 1.2, 0 ), 0.5 );
		world.addCapsuleCollider( new Vector3( 0.7, 1, - 0.5 ), new Vector3( 0.7, 1.2, 0.5 ), 0.3 );
		world.addBoxCollider( new Vector3( - 0.2, 0, - 0.3 ), new Vector3( 0.3, 0.7, 0.3 ) );

		const cloth = new ClothBody( { width: 2.4, height: 2, segmentsX: 13, segmentsY: 11, position: [ 0, 2.1, 0 ], rotation: [ - 1.4, 0, 0.1 ] } );
		cloth.pinVertex( 0 );
		cloth.setWind( { direction: [ 1, 0, 0.3 ], strength: 4, turbulence: 1.5 } );
		world.addCloth( cloth );

		const ball = new SoftBody( { radius: 0.5, detail: 2, position: [ 3, 1.5, 0 ] } );
		world.addSoftBody( ball );

		const meshes = [];

		for ( let i = 0; i < 27; i ++ ) {

			const mesh = new Mesh( i % 3 === 0 ? new SphereGeometry( 0.2, 8, 6 ) : new BoxGeometry( 0.4, 0.3, 0.5 ) );
			mesh.position.set( - 4 + ( i % 3 ) * 0.37, 0.6 + Math.floor( i / 9 ) * 0.6, ( Math.floor( i / 3 ) % 3 ) * 0.41 );
			mesh.rotation.set( i * 0.3, i * 0.7, 0 );
			world.addRigidBody( new RigidBody( mesh, { mass: 1 + i % 4, velocity: [ 0.5 - ( i % 3 ) * 0.5, 0, 0.1 * ( i % 5 ) ], isStatic: i === 13 } ) );
			meshes.push( mesh );

		}

		world.evaluate( seconds );

		const results = [ Float32Array.from( cloth.positions ), Float32Array.from( ball.positions ), new Float32Array( meshes.flatMap( mesh => [ ...mesh.position.toArray(), ...mesh.quaternion.toArray() ] ) ) ];
		world.dispose();
		setPhysicsWasmBridge( null );
		return results;

	}

	it( 'moves cloth, soft and rigid bodies as the kernels did that the Schrimp ones replaced', () => {

		const hashes = simulateAll( 1.5, kernels ).map( array => createHash( 'sha1' ).update( array ).digest( 'hex' ).slice( 0, 12 ) );
		assert.deepEqual( hashes, [ 'a370aa3d5853', '6b9c59e882f5', 'ea634626431d' ] );

	} );

	it( 'moves them the same way with WASM and with JavaScript', () => {

		const fast = simulateAll( 0.3, kernels );
		simulateAll( 0.3, null ).forEach( ( array, i ) => assert.ok( array.every( ( value, j ) => Math.abs( value - fast[ i ][ j ] ) < 1e-3 ), `body ${ i }` ) );
		assert.notDeepEqual( simulateAll( 0.3, null ), fast ); // the kernels did run

	} );

} );
