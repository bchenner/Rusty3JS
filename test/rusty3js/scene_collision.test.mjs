import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	BoxGeometry,
	CapsuleGeometry,
	Group,
	Mesh,
	MeshStandardMaterial,
	PerspectiveCamera,
	Scene,
	SphereGeometry,
	Vector3
} from 'three';

import {
	COLLISION_MODES,
	COLLISION_SHAPES,
	COLLISION_LAYERS,
	CollisionBody,
	SceneCollisionSystem
} from '../../examples/jsm/fx/SceneCollisionSystem.js';

function assertClose( actual, expected, eps = 1e-4, label = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ label || 'Expected close values' }: actual=${ actual }, expected=${ expected }, eps=${ eps }`
	);

}

function makeBoxMesh( w, h, d, x = 0, y = 0, z = 0 ) {

	const mesh = new Mesh( new BoxGeometry( w, h, d ), new MeshStandardMaterial() );
	mesh.position.set( x, y, z );
	return mesh;

}

function makeSphereMesh( radius, x = 0, y = 0, z = 0 ) {

	const mesh = new Mesh( new SphereGeometry( radius, 16, 12 ), new MeshStandardMaterial() );
	mesh.position.set( x, y, z );
	return mesh;

}

function makeCapsuleMesh( radius, height, x = 0, y = 0, z = 0 ) {

	const mesh = new Mesh( new CapsuleGeometry( radius, height, 4, 8 ), new MeshStandardMaterial() );
	mesh.position.set( x, y, z );
	return mesh;

}

describe( 'SceneCollisionSystem Constants & Master Toggle', () => {

	it( 'exposes frozen COLLISION_MODES, COLLISION_SHAPES, and COLLISION_LAYERS bitmasks', () => {

		assert.ok( Object.isFrozen( COLLISION_MODES ) );
		assert.ok( Object.isFrozen( COLLISION_SHAPES ) );
		assert.ok( Object.isFrozen( COLLISION_LAYERS ) );

		assert.deepEqual( COLLISION_MODES, {
			STATIC: 'STATIC',
			DYNAMIC: 'DYNAMIC',
			KINEMATIC: 'KINEMATIC'
		} );

		assert.deepEqual( COLLISION_SHAPES, {
			AUTO: 'AUTO',
			BOX: 'BOX',
			SPHERE: 'SPHERE',
			CAPSULE: 'CAPSULE'
		} );

		assert.deepEqual( COLLISION_LAYERS, {
			NONE: 0,
			DEFAULT: 1,
			ENVIRONMENT: 2,
			CHARACTER: 4,
			PROP: 8,
			CAMERA: 16,
			VFX: 32,
			ALL: 0xFFFF
		} );

	} );

	it( 'defaults to enabled=false where step(), evaluate(), and resolveCameraCollision() are zero-overhead no-ops', () => {

		const sys = new SceneCollisionSystem( { floorY: 0 } );
		assert.equal( sys.isEnabled(), false );

		const ball = makeSphereMesh( 0.5, 0, 3, 0 );
		const wall = makeBoxMesh( 0.5, 4, 4, 2, 2, 0 );
		const character = makeCapsuleMesh( 0.3, 1.0, 1.9, 1.0, 0 );

		const ballBody = sys.registerObject( ball, { mode: COLLISION_MODES.DYNAMIC, velocity: [ 4, 0, 0 ] } );
		sys.registerObject( wall, { mode: COLLISION_MODES.STATIC, layer: COLLISION_LAYERS.ENVIRONMENT } );
		sys.registerObject( character, { mode: COLLISION_MODES.KINEMATIC } );

		assert.ok( ballBody instanceof CollisionBody );
		assert.equal( ballBody.shape, COLLISION_SHAPES.SPHERE );

		const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
		camera.position.set( 5, 2, 0 );
		const target = new Vector3( 0, 2, 0 );

		// While disabled: step(), evaluate(), and camera collision must leave everything untouched
		sys.step( 1 / 60 );
		sys.step( 0.5 );
		assertClose( ball.position.x, 0, 1e-9, 'Disabled step ball X' );
		assertClose( ball.position.y, 3, 1e-9, 'Disabled step ball Y' );
		assertClose( character.position.x, 1.9, 1e-9, 'Disabled step kinematic X' );

		sys.evaluate( 1.5 );
		assertClose( ball.position.x, 0, 1e-9, 'Disabled evaluate ball X' );
		assertClose( ball.position.y, 3, 1e-9, 'Disabled evaluate ball Y' );
		assert.equal( sys.getContacts().length, 0 );

		const camResOff = sys.resolveCameraCollision( camera, target );
		assert.equal( camResOff.adjusted, false );
		assertClose( camResOff.distance, 5.0, 1e-6, 'Disabled camera distance' );
		assertClose( camera.position.x, 5.0, 1e-9, 'Disabled camera X' );

		// Toggle ON via toggle() and setEnabled()
		assert.equal( sys.toggle(), true );
		assert.equal( sys.isEnabled(), true );

		sys.step( 1 / 60 );
		assert.ok( ball.position.y < 3.0, 'Dynamic ball falls once enabled' );
		assert.ok( character.position.x < 1.9, 'Kinematic character pushed out of wall once enabled' );

		const camResOn = sys.resolveCameraCollision( camera, target );
		assert.equal( camResOn.adjusted, true );
		assert.ok( camera.position.x < 1.75, 'Camera pulled in front of wall once enabled' );

		sys.setEnabled( false );
		assert.equal( sys.isEnabled(), false );
		const savedY = ball.position.y;
		sys.step( 0.5 );
		assertClose( ball.position.y, savedY, 1e-9, 'Re-disabled step is a no-op' );

		sys.dispose();

	} );

} );

describe( 'Per-Object Toggle & Collision Layer / Mask Filtering', () => {

	it( 'allows ghosted objects (setObjectCollisionEnabled(false)) to pass through a wall while sibling collides and bounces', () => {

		const sys = new SceneCollisionSystem( {
			enabled: true,
			gravity: [ 0, 0, 0 ]
		} );

		// Solid wall spanning X in [-0.25, +0.25]
		const wall = makeBoxMesh( 0.5, 4, 10, 0, 1, 0 );
		sys.registerObject( wall, { mode: COLLISION_MODES.STATIC, restitution: 0.8 } );

		const ghostMesh = makeSphereMesh( 0.35, - 2.0, 1, - 1.5 );
		const solidMesh = makeSphereMesh( 0.35, - 2.0, 1, 1.5 );

		const ghostBody = sys.registerObject( ghostMesh, {
			mode: COLLISION_MODES.DYNAMIC,
			restitution: 0.8,
			linearDamping: 0,
			velocity: [ 5, 0, 0 ]
		} );

		const solidBody = sys.registerObject( solidMesh, {
			mode: COLLISION_MODES.DYNAMIC,
			restitution: 0.8,
			linearDamping: 0,
			velocity: [ 5, 0, 0 ]
		} );

		sys.setObjectCollisionEnabled( ghostMesh, false );
		assert.equal( ghostBody.isCollisionEnabled(), false );
		assert.equal( solidBody.isCollisionEnabled(), true );

		sys.evaluate( 0.8 );

		// Ghost traveled unhindered to x = -2 + 5 * 0.8 = +2.0 (right through the wall!)
		assertClose( ghostMesh.position.x, 2.0, 1e-3, 'Ghost passes cleanly through wall' );
		assertClose( ghostBody.velocity.x, 5.0, 1e-3, 'Ghost retains velocity' );

		// Solid ball hit wall at x = -0.25 - 0.35 = -0.60 and bounced back toward -X
		assert.ok( solidMesh.position.x <= - 0.60 + 1e-3, `Solid ball blocked by wall (x=${ solidMesh.position.x })` );
		assert.ok( solidBody.velocity.x < - 2.0, `Solid ball reflected backward (vx=${ solidBody.velocity.x })` );

		sys.dispose();

	} );

	it( 'filters collisions cleanly using bitmask layers and masks', () => {

		const sys = new SceneCollisionSystem( {
			enabled: true,
			gravity: [ 0, 0, 0 ]
		} );

		// Incompatible pair: VFX (mask VFX) moving directly into PROP (mask PROP)
		const vfxA = makeSphereMesh( 0.4, - 1.5, 1, - 2 );
		const propB = makeSphereMesh( 0.4, 1.5, 1, - 2 );

		sys.registerObject( vfxA, {
			mode: COLLISION_MODES.DYNAMIC,
			layer: COLLISION_LAYERS.VFX,
			mask: COLLISION_LAYERS.VFX,
			linearDamping: 0,
			velocity: [ 4, 0, 0 ]
		} );

		sys.registerObject( propB, {
			mode: COLLISION_MODES.DYNAMIC,
			layer: COLLISION_LAYERS.PROP,
			mask: COLLISION_LAYERS.PROP,
			linearDamping: 0,
			velocity: [ - 4, 0, 0 ]
		} );

		// Compatible pair: PROP <-> CHARACTER moving head-on
		const propC = makeSphereMesh( 0.4, - 1.5, 1, 2 );
		const charD = makeSphereMesh( 0.4, 1.5, 1, 2 );

		const bodyC = sys.registerObject( propC, {
			mode: COLLISION_MODES.DYNAMIC,
			layer: COLLISION_LAYERS.PROP,
			mask: COLLISION_LAYERS.CHARACTER,
			restitution: 0.9,
			linearDamping: 0,
			velocity: [ 4, 0, 0 ]
		} );

		const bodyD = sys.registerObject( charD, {
			mode: COLLISION_MODES.DYNAMIC,
			layer: COLLISION_LAYERS.CHARACTER,
			mask: COLLISION_LAYERS.PROP,
			restitution: 0.9,
			linearDamping: 0,
			velocity: [ - 4, 0, 0 ]
		} );

		sys.evaluate( 0.8 );

		// Incompatible spheres swapped sides completely unhindered
		assertClose( vfxA.position.x, 1.7, 1e-3, 'Incompatible VFX passed through PROP' );
		assertClose( propB.position.x, - 1.7, 1e-3, 'Incompatible PROP passed through VFX' );

		// Compatible spheres collided near x = 0 and rebounded back to their own sides
		assert.ok( propC.position.x < - 0.5, `Compatible PROP rebounded left (x=${ propC.position.x })` );
		assert.ok( charD.position.x > 0.5, `Compatible CHARACTER rebounded right (x=${ charD.position.x })` );
		assert.ok( bodyC.velocity.x < - 2.5, 'Compatible PROP reversed velocity' );
		assert.ok( bodyD.velocity.x > 2.5, 'Compatible CHARACTER reversed velocity' );

		sys.dispose();

	} );

} );

describe( 'Dynamic Floor Bounce & Box-on-Box Stacking', () => {

	it( 'bounces a falling sphere off floorY with restitution and settles cleanly without sinking', () => {

		const sys = new SceneCollisionSystem( {
			enabled: true,
			gravity: [ 0, - 9.81, 0 ],
			floorY: 0.0,
			floorRestitution: 0.7,
			floorFriction: 0.5
		} );

		const sphere = makeSphereMesh( 0.5, 0, 3.0, 0 );
		const body = sys.registerObject( sphere, {
			mode: COLLISION_MODES.DYNAMIC,
			restitution: 0.7,
			linearDamping: 0.01
		} );

		let bouncedUpward = false;
		let minObservedY = Infinity;
		let peakAfterBounce = 0;
		let hitFloorOnce = false;

		for ( let i = 0; i < 360; i ++ ) {

			sys.step( 1 / 60 );
			if ( sphere.position.y < minObservedY ) minObservedY = sphere.position.y;

			if ( ! hitFloorOnce && sys.getContacts().length > 0 ) {

				hitFloorOnce = true;

			}

			if ( hitFloorOnce && body.velocity.y > 1.0 ) {

				bouncedUpward = true;

			}

			if ( bouncedUpward && sphere.position.y > peakAfterBounce ) {

				peakAfterBounce = sphere.position.y;

			}

		}

		assert.ok( hitFloorOnce, 'Sphere must detect floor contact' );
		assert.ok( bouncedUpward, 'Sphere must rebound upward with positive velocity after floor hit' );
		assert.ok( peakAfterBounce > 1.2, `Sphere must visibly bounce upward (peak=${ peakAfterBounce })` );
		assert.ok( minObservedY >= 0.5 - 1e-4, `Sphere must never sink below floorY + radius (minY=${ minObservedY })` );

		// Settled cleanly on floor after 6 seconds
		assertClose( sphere.position.y, 0.5, 1e-3, 'Settled sphere rests on floorY + radius' );
		assert.ok( Math.abs( body.velocity.y ) < 0.05, `Settled sphere vertical speed near zero (vy=${ body.velocity.y })` );

		sys.dispose();

	} );

	it( 'stacks dynamic boxes stably on top of a static plinth without sinking or jitter', () => {

		const sys = new SceneCollisionSystem( {
			enabled: true,
			gravity: [ 0, - 9.81, 0 ],
			floorY: 0.0
		} );

		// Static plinth spanning Y in [0, 1.0]
		const plinth = makeBoxMesh( 3, 1, 3, 0, 0.5, 0 );
		sys.registerObject( plinth, { mode: COLLISION_MODES.STATIC, restitution: 0.1, friction: 0.8 } );

		// Two 1m cubes dropped neatly onto the plinth
		const box1 = makeBoxMesh( 1, 1, 1, 0, 1.8, 0 );
		const box2 = makeBoxMesh( 1, 1, 1, 0, 3.1, 0 );

		const body1 = sys.registerObject( box1, { mode: COLLISION_MODES.DYNAMIC, restitution: 0.1, friction: 0.8 } );
		const body2 = sys.registerObject( box2, { mode: COLLISION_MODES.DYNAMIC, restitution: 0.1, friction: 0.8 } );

		sys.evaluate( 2.5 );

		// Box 1 rests cleanly on plinth top (y = 1.0 + 0.5 = 1.5), Box 2 on Box 1 top (y = 2.0 + 0.5 = 2.5)
		assertClose( box1.position.y, 1.5, 5e-3, 'Bottom stacked box rests cleanly on plinth' );
		assertClose( box2.position.y, 2.5, 5e-3, 'Top stacked box rests cleanly on bottom box' );
		assert.ok( Math.abs( body1.velocity.y ) < 0.02, `Box 1 settled stably (vy=${ body1.velocity.y })` );
		assert.ok( Math.abs( body2.velocity.y ) < 0.02, `Box 2 settled stably (vy=${ body2.velocity.y })` );

		sys.dispose();

	} );

} );

describe( 'Exact 3D Narrowphase Shapes, Impulses & Contact Reporting', () => {

	it( 'resolves dynamic sphere-box and capsule-box collisions with zero penetration, impulse reflection, and onCollision/getContacts reporting', () => {

		const recorded = [];
		const sys = new SceneCollisionSystem( {
			enabled: true,
			gravity: [ 0, 0, 0 ],
			onCollision: ( contact ) => {

				recorded.push( {
					bodyA: contact.bodyA,
					bodyB: contact.bodyB,
					normal: contact.normal.clone(),
					penetration: contact.penetration,
					point: contact.point.clone(),
					relativeSpeed: contact.relativeSpeed
				} );

			}
		} );

		// Static wall at X in [2.0, 2.6]
		const wall = makeBoxMesh( 0.6, 4, 8, 2.3, 1.5, 0 );
		const wallBody = sys.registerObject( wall, { mode: COLLISION_MODES.STATIC, restitution: 0.8 } );

		// Dynamic sphere approaching wall
		const sphere = makeSphereMesh( 0.4, 0.5, 1.5, - 1.5 );
		const sphereBody = sys.registerObject( sphere, {
			mode: COLLISION_MODES.DYNAMIC,
			restitution: 0.8,
			linearDamping: 0,
			velocity: [ 6, 0, 0 ]
		} );

		// Dynamic capsule approaching same wall
		const capsule = makeCapsuleMesh( 0.35, 1.0, 0.5, 1.5, 1.5 );
		const capsuleBody = sys.registerObject( capsule, {
			mode: COLLISION_MODES.DYNAMIC,
			restitution: 0.8,
			linearDamping: 0,
			velocity: [ 6, 0, 0 ]
		} );

		assert.equal( capsuleBody.shape, COLLISION_SHAPES.CAPSULE );
		assertClose( capsuleBody.radius, 0.35, 1e-6, 'Auto-detected CapsuleGeometry radius' );
		assertClose( capsuleBody.halfHeight, 0.5, 1e-6, 'Auto-detected CapsuleGeometry halfHeight' );

		let sawSphereContactInGetContacts = false;
		let sawCapsuleContactInGetContacts = false;

		for ( let i = 0; i < 40; i ++ ) {

			sys.step( 1 / 60 );

			// Zero penetration invariant after every step
			assert.ok( sphere.position.x <= 2.0 - 0.4 + 1e-4, `Sphere must not penetrate wall (x=${ sphere.position.x })` );
			assert.ok( capsule.position.x <= 2.0 - 0.35 + 1e-4, `Capsule must not penetrate wall (x=${ capsule.position.x })` );

			const contacts = sys.getContacts();

			for ( let c = 0; c < contacts.length; c ++ ) {

				const rec = contacts[ c ];

				if ( ( rec.bodyA === sphereBody && rec.bodyB === wallBody ) || ( rec.bodyA === wallBody && rec.bodyB === sphereBody ) ) {

					sawSphereContactInGetContacts = true;
					assertClose( rec.normal.length(), 1.0, 1e-5, 'Unit contact normal' );
					assert.ok( rec.relativeSpeed > 3.0, 'Reported relative impact speed' );

				}

				if ( ( rec.bodyA === capsuleBody && rec.bodyB === wallBody ) || ( rec.bodyA === wallBody && rec.bodyB === capsuleBody ) ) {

					sawCapsuleContactInGetContacts = true;
					assertClose( rec.normal.length(), 1.0, 1e-5, 'Unit capsule contact normal' );
					assert.ok( rec.relativeSpeed > 3.0, 'Reported capsule relative impact speed' );

				}

			}

		}

		assert.ok( sawSphereContactInGetContacts, 'getContacts() reported sphere-wall collision' );
		assert.ok( sawCapsuleContactInGetContacts, 'getContacts() reported capsule-wall collision' );
		assert.ok( recorded.length >= 2, 'onCollision callback fired for both collisions' );

		// Both must have bounced back in -X direction
		assert.ok( sphereBody.velocity.x < - 3.5, `Sphere rebounded backward (vx=${ sphereBody.velocity.x })` );
		assert.ok( capsuleBody.velocity.x < - 3.5, `Capsule rebounded backward (vx=${ capsuleBody.velocity.x })` );

		sys.dispose();

	} );

	it( 'handles capsule-sphere, capsule-capsule, rotated OBB box collisions, and body handle helpers', () => {

		const sys = new SceneCollisionSystem( {
			enabled: true,
			gravity: [ 0, 0, 0 ]
		} );

		// Capsule vs Capsule head-on
		const capA = makeCapsuleMesh( 0.3, 0.8, - 1.0, 1.0, 0 );
		const capB = makeCapsuleMesh( 0.3, 0.8, 1.0, 1.0, 0 );
		const bodyA = sys.registerObject( capA, { mode: COLLISION_MODES.DYNAMIC, restitution: 0.9, linearDamping: 0 } );
		const bodyB = sys.registerObject( capB, { mode: COLLISION_MODES.DYNAMIC, restitution: 0.9, linearDamping: 0 } );
		bodyA.applyImpulse( 4, 0, 0 );
		bodyB.setVelocity( - 4, 0, 0 );

		// Capsule vs Sphere
		const capC = makeCapsuleMesh( 0.3, 0.8, - 1.0, 1.0, 5 );
		const sphD = makeSphereMesh( 0.3, 1.0, 1.3, 5 );
		const bodyC = sys.registerObject( capC, { mode: COLLISION_MODES.DYNAMIC, restitution: 0.8, linearDamping: 0, velocity: [ 4, 0, 0 ] } );
		const bodyD = sys.registerObject( sphD, { mode: COLLISION_MODES.DYNAMIC, restitution: 0.8, linearDamping: 0, velocity: [ - 4, 0, 0 ] } );

		// Rotated 45-degree static OBB ramp/wall vs sphere
		const angledWall = makeBoxMesh( 0.4, 3, 4, 1.5, 1.0, - 5 );
		angledWall.rotation.y = Math.PI / 4;
		sys.registerObject( angledWall, { mode: COLLISION_MODES.STATIC, restitution: 0.9 } );

		const obbSphere = makeSphereMesh( 0.35, - 0.5, 1.0, - 5 );
		const obbSphereBody = sys.registerObject( obbSphere, {
			mode: COLLISION_MODES.DYNAMIC,
			restitution: 0.9,
			linearDamping: 0,
			velocity: [ 5, 0, 0 ]
		} );

		sys.evaluate( 0.6 );

		assert.ok( bodyA.velocity.x < - 2.0 && bodyB.velocity.x > 2.0, 'Capsule-capsule elastic rebound' );
		assert.ok( bodyC.velocity.x < - 2.0 && bodyD.velocity.x > 2.0, 'Capsule-sphere elastic rebound' );

		// Sphere hitting 45-degree rotated OBB wall along +X deflects diagonally into Z!
		assert.ok( Math.abs( obbSphereBody.velocity.z ) > 2.0, `Rotated OBB deflected sphere into Z (vz=${ obbSphereBody.velocity.z })` );

		// Mode switching and unregister via handle
		bodyA.setMode( COLLISION_MODES.STATIC );
		assert.equal( bodyA.mode, COLLISION_MODES.STATIC );
		assert.equal( bodyA.invMass, 0 );
		assert.equal( bodyA.unregister(), true );
		assert.equal( sys.getBody( capA ), null );

		sys.dispose();

	} );

	it( 'resolves rotated OBB box-box, OBB capsule-box, and tilted box vs floorY accurately', () => {

		const sys = new SceneCollisionSystem( {
			enabled: true,
			gravity: [ 0, - 9.81, 0 ],
			floorY: 0.0,
			floorRestitution: 0.2
		} );

		// Dynamic box tilted 45 deg on Z: lowest corner is at y - sqrt(2) * 0.5 ~= y - 0.7071
		const tiltedBox = makeBoxMesh( 1, 1, 1, - 4, 2.0, 0 );
		tiltedBox.rotation.z = Math.PI / 4;
		sys.registerObject( tiltedBox, { mode: COLLISION_MODES.DYNAMIC, restitution: 0.1 } );

		// 45-degree rotated static OBB wall vs dynamic box and vertical capsule
		const obbWall = makeBoxMesh( 0.5, 4, 6, 2.0, 2.0, 0 );
		obbWall.rotation.y = Math.PI / 4;
		sys.registerObject( obbWall, { mode: COLLISION_MODES.STATIC, restitution: 0.8 } );

		const dynBox = makeBoxMesh( 0.6, 0.6, 0.6, 0.0, 2.0, - 1.0 );
		dynBox.rotation.y = Math.PI / 6;
		const dynBoxBody = sys.registerObject( dynBox, {
			mode: COLLISION_MODES.DYNAMIC,
			restitution: 0.8,
			linearDamping: 0,
			velocity: [ 6, 0, 0 ]
		} );

		const dynCap = makeCapsuleMesh( 0.3, 0.8, 0.0, 2.0, 1.0 );
		const dynCapBody = sys.registerObject( dynCap, {
			mode: COLLISION_MODES.DYNAMIC,
			restitution: 0.8,
			linearDamping: 0,
			velocity: [ 6, 0, 0 ]
		} );

		// Mid-flight check after angled OBB impact (before floor friction arrests horizontal sliding)
		sys.evaluate( 0.4 );
		assert.ok( Math.abs( dynBoxBody.velocity.z ) > 1.5, `Rotated OBB-OBB deflected box into Z (vz=${ dynBoxBody.velocity.z })` );
		assert.ok( Math.abs( dynCapBody.velocity.z ) > 1.5, `Rotated OBB-Capsule deflected capsule into Z (vz=${ dynCapBody.velocity.z })` );

		// Settled check at t = 1.6s: tilted box corner rests right on floorY = 0 (center.y == sqrt(2)/2 ~= 0.7071)
		sys.evaluate( 1.6 );
		assertClose( tiltedBox.position.y, Math.SQRT1_2, 5e-3, 'Tilted OBB corner rests cleanly on floorY' );
		assert.ok( Math.abs( dynBox.position.z - ( - 1.0 ) ) > 1.0, 'OBB-deflected box displaced significantly in Z' );

		sys.dispose();

	} );

} );

describe( 'Kinematic Anti-Phasing & Kinematic-Dynamic Pushing', () => {

	it( 'prevents a kinematic character from phasing through static walls or floorY when enabled, and allows free phasing when disabled', () => {

		const sys = new SceneCollisionSystem( {
			enabled: true,
			floorY: 0.0
		} );

		// Static wall at X in [1.0, 1.5]
		const wall = makeBoxMesh( 0.5, 4, 8, 1.25, 2, 0 );
		sys.registerObject( wall, { mode: COLLISION_MODES.STATIC } );

		// Vertical capsule character: radius = 0.3, halfHeight = 0.5 (total bottom = center.y - 0.8)
		const character = makeCapsuleMesh( 0.3, 1.0, 0.0, 0.8, 0.0 );
		sys.registerObject( character, {
			mode: COLLISION_MODES.KINEMATIC,
			preventPhasing: true
		} );

		// Attempt to move diagonally INTO wall (+X = 1.3) and slide along +Z = 1.2 while dipping below floor (Y = 0.2)
		character.position.set( 1.3, 0.2, 1.2 );
		sys.step( 1 / 60 );

		// Clamped cleanly to wall front face (1.0 - 0.3 = 0.7) and floor (0.0 + 0.8 = 0.8), while sliding smoothly in Z!
		assertClose( character.position.x, 0.7, 1e-3, 'Kinematic clamped to wall surface along MTV' );
		assertClose( character.position.y, 0.8, 1e-3, 'Kinematic clamped to floorY along MTV' );
		assertClose( character.position.z, 1.2, 1e-3, 'Kinematic slides freely along wall tangent Z' );

		// Turning master switch OFF lets kinematic character phase freely through wall & floor!
		sys.setEnabled( false );
		character.position.set( 1.3, 0.2, 1.2 );
		sys.step( 1 / 60 );
		assertClose( character.position.x, 1.3, 1e-9, 'Disabled system allows wall phasing' );
		assertClose( character.position.y, 0.2, 1e-9, 'Disabled system allows floor phasing' );

		sys.dispose();

	} );

	it( 'pushes dynamic props realistically using kinematic finite-difference velocity', () => {

		const sys = new SceneCollisionSystem( {
			enabled: true,
			gravity: [ 0, 0, 0 ]
		} );

		const pusher = makeBoxMesh( 0.6, 1.0, 1.0, 0.0, 1.0, 0.0 );
		const prop = makeSphereMesh( 0.4, 0.85, 1.0, 0.0 );

		sys.registerObject( pusher, { mode: COLLISION_MODES.KINEMATIC, restitution: 0.5 } );
		const propBody = sys.registerObject( prop, { mode: COLLISION_MODES.DYNAMIC, restitution: 0.5, linearDamping: 0 } );

		// Animate kinematic pusher forward across several frames
		for ( let i = 1; i <= 10; i ++ ) {

			pusher.position.x = i * 0.08;
			sys.step( 1 / 60 );

		}

		assert.ok( propBody.velocity.x > 3.0, `Kinematic motion launched dynamic prop (vx=${ propBody.velocity.x })` );
		assert.ok( prop.position.x > pusher.position.x + 0.3 + 0.4 - 1e-3, 'Dynamic prop stayed cleanly outside pusher' );

		sys.dispose();

	} );

	it( 'respects automatic centerOffset for hierarchical character Groups with feet at local y = 0', () => {

		const sys = new SceneCollisionSystem( {
			enabled: true,
			floorY: 0.0
		} );

		// Character rig Group whose child body spans local Y in [0, 1.8]
		const rig = new Group();
		const torso = makeBoxMesh( 0.5, 1.8, 0.4, 0, 0.9, 0 );
		rig.add( torso );
		rig.position.set( 0, 0, 0 );

		const rigBody = sys.registerObject( rig, {
			mode: COLLISION_MODES.KINEMATIC,
			shape: COLLISION_SHAPES.CAPSULE,
			preventPhasing: true
		} );

		assertClose( rigBody.centerOffset.y, 0.9, 1e-5, 'Auto centerOffset.y for feet-at-origin Group' );

		// Try pushing character feet below floor (y = -0.6)
		rig.position.set( 0, - 0.6, 0 );
		sys.step( 1 / 60 );
		assertClose( rig.position.y, 0.0, 1e-3, 'Group character feet clamped cleanly to floorY = 0' );

		sys.dispose();

	} );

} );

describe( 'Toggleable Camera Collision Spring-Arm & registerSceneStatic()', () => {

	it( 'pulls camera forward with cameraRadius clearance when a wall blocks the sightline, and leaves camera untouched when disabled or clear', () => {

		const sys = new SceneCollisionSystem( { enabled: false } );

		const room = new Scene();
		const roomGroup = new Group();
		room.add( roomGroup );

		// Wall spanning X in [2.0, 2.5], centered at X = 2.25
		const wall = makeBoxMesh( 0.5, 4, 6, 2.25, 2, 0 );
		const hiddenDecor = makeBoxMesh( 0.5, 4, 6, 1.0, 2, 0 );
		hiddenDecor.visible = false;
		roomGroup.add( wall, hiddenDecor );

		const staticBodies = sys.registerSceneStatic( room );
		assert.equal( staticBodies.length, 1, 'registerSceneStatic registers visible meshes and skips hidden meshes' );
		assert.equal( staticBodies[ 0 ].mode, COLLISION_MODES.STATIC );
		assert.equal( staticBodies[ 0 ].layer, COLLISION_LAYERS.ENVIRONMENT );

		const target = new Vector3( 0, 2, 0 );
		const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
		camera.position.set( 5, 2, 0 );

		// 1. Master switch OFF -> untouched
		const resDisabled = sys.resolveCameraCollision( camera, target, { cameraRadius: 0.22 } );
		assert.equal( resDisabled.adjusted, false );
		assertClose( resDisabled.distance, 5.0, 1e-6 );
		assertClose( camera.position.x, 5.0, 1e-9 );

		// 2. Master switch ON, but per-call options.enabled=false -> untouched
		sys.setEnabled( true );
		const resCallOff = sys.resolveCameraCollision( camera, target, { enabled: false, cameraRadius: 0.22 } );
		assert.equal( resCallOff.adjusted, false );
		assertClose( camera.position.x, 5.0, 1e-9 );

		// 3. Master switch ON -> pulled cleanly to wall front face (2.0) minus cameraRadius (0.22) = 1.78
		const resBlocked = sys.resolveCameraCollision( camera, target, { cameraRadius: 0.22 } );
		assert.equal( resBlocked.adjusted, true );
		assertClose( resBlocked.distance, 1.78, 1e-3, 'Camera pulled forward with exact cameraRadius clearance' );
		assertClose( camera.position.x, 1.78, 1e-3, 'Camera X updated to safe clearance position' );
		assertClose( resBlocked.position.x, 1.78, 1e-3, 'Returned position matches camera.position' );
		assert.equal( resBlocked.hitBody, staticBodies[ 0 ] );

		// 4. Clear sightline on opposite side (-X) -> untouched
		camera.position.set( - 5, 2, 0 );
		const resClear = sys.resolveCameraCollision( camera, target, { cameraRadius: 0.22 } );
		assert.equal( resClear.adjusted, false );
		assertClose( resClear.distance, 5.0, 1e-6 );
		assertClose( camera.position.x, - 5.0, 1e-9 );

		// 5. Capsule pillar blocking sightline on +Z
		const pillar = makeCapsuleMesh( 0.4, 3.0, 0, 2, 3.0 );
		sys.registerObject( pillar, { mode: COLLISION_MODES.STATIC, layer: COLLISION_LAYERS.ENVIRONMENT } );
		camera.position.set( 0, 2, 6.0 );
		const resPillar = sys.resolveCamera( camera, target, { cameraRadius: 0.22 } );
		assert.equal( resPillar.adjusted, true );
		// Pillar surface at Z = 3.0 - 0.4 = 2.6 -> clearance at 2.6 - 0.22 = 2.38
		assertClose( camera.position.z, 2.38, 1e-3, 'Camera pulled in front of static capsule pillar' );

		// 6. Static sphere obstacle on -Z + disabled wall ignored + back-wall behind target ignored
		const boulder = makeSphereMesh( 0.5, 0, 2, - 3.0 );
		const boulderBody = sys.registerObject( boulder, { mode: COLLISION_MODES.STATIC, layer: COLLISION_LAYERS.ENVIRONMENT } );
		camera.position.set( 0, 2, - 6.0 );
		const resSphere = sys.resolveCameraCollision( camera, target, { cameraRadius: 0.22 } );
		assert.equal( resSphere.adjusted, true );
		assertClose( camera.position.z, - 2.28, 1e-3, 'Camera pulled in front of static sphere' );

		// Disabling boulder lets camera see straight through
		boulderBody.setCollisionEnabled( false );
		camera.position.set( 0, 2, - 6.0 );
		const resSphereOff = sys.resolveCameraCollision( camera, target, { cameraRadius: 0.22 } );
		assert.equal( resSphereOff.adjusted, false );
		assertClose( camera.position.z, - 6.0, 1e-6 );

		// Character standing close to a back wall (at X = 2.0) looking AWAY (-X) must not trigger false clamp
		const backTarget = new Vector3( 1.9, 2, 0 );
		camera.position.set( - 3.0, 2, 0 );
		const resMovingAway = sys.resolveCameraCollision( camera, backTarget, { cameraRadius: 0.22 } );
		assert.equal( resMovingAway.adjusted, false, 'Wall behind target does not clamp camera moving away' );
		assertClose( camera.position.x, - 3.0, 1e-6 );

		sys.dispose();

	} );

} );

describe( 'Bit-for-Bit Offline Determinism & Snapshot Cache', () => {

	it( 'produces identical positions & velocities (< 1e-6) at evaluate(1.25) after random forward/backward seeks (0.2 -> 2.0 -> 0.5 -> 1.25)', () => {

		const sys = new SceneCollisionSystem( {
			enabled: true,
			gravity: [ 0, - 9.81, 0 ],
			floorY: 0.0,
			floorRestitution: 0.65,
			floorFriction: 0.4
		} );

		const plinth = makeBoxMesh( 2.0, 0.8, 2.0, 0, 0.4, 0 );
		const wall = makeBoxMesh( 0.4, 4.0, 6.0, 2.2, 2.0, 0 );
		const ballA = makeSphereMesh( 0.35, - 0.3, 2.8, 0.1 );
		const boxB = makeBoxMesh( 0.6, 0.6, 0.6, 0.4, 2.2, - 0.1 );
		const capC = makeCapsuleMesh( 0.25, 0.6, - 1.2, 1.8, 0.0 );

		sys.registerObject( plinth, { mode: COLLISION_MODES.STATIC } );
		sys.registerObject( wall, { mode: COLLISION_MODES.STATIC, restitution: 0.7 } );

		const bodyA = sys.registerObject( ballA, {
			mode: COLLISION_MODES.DYNAMIC,
			mass: 1.5,
			restitution: 0.75,
			velocity: [ 3.2, 0.5, - 0.4 ]
		} );

		const bodyB = sys.registerObject( boxB, {
			mode: COLLISION_MODES.DYNAMIC,
			mass: 2.0,
			restitution: 0.4,
			velocity: [ 1.5, 0, 0.2 ]
		} );

		const bodyC = sys.registerObject( capC, {
			mode: COLLISION_MODES.DYNAMIC,
			mass: 1.0,
			restitution: 0.5,
			velocity: [ 2.4, 1.0, 0.1 ]
		} );

		const snapshotState = () => ( {
			aPos: ballA.position.clone(),
			aVel: bodyA.velocity.clone(),
			bPos: boxB.position.clone(),
			bVel: bodyB.velocity.clone(),
			cPos: capC.position.clone(),
			cVel: bodyC.velocity.clone()
		} );

		// Reference forward evaluation at t = 1.25
		sys.evaluate( 1.25 );
		const ref = snapshotState();

		// Random forward & backward timeline seeks (exercising 0.5s keyframe snapshot cache)
		sys.evaluate( 0.2 );
		sys.evaluate( 2.0 );
		sys.evaluate( 0.5 );
		sys.evaluate( 1.25 );
		const afterSeeks = snapshotState();

		for ( const key of [ 'aPos', 'aVel', 'bPos', 'bVel', 'cPos', 'cVel' ] ) {

			assertClose( afterSeeks[ key ].x, ref[ key ].x, 1e-6, `${ key }.x determinism` );
			assertClose( afterSeeks[ key ].y, ref[ key ].y, 1e-6, `${ key }.y determinism` );
			assertClose( afterSeeks[ key ].z, ref[ key ].z, 1e-6, `${ key }.z determinism` );

		}

		// Sub-frame seek determinism (non-integer step count)
		sys.evaluate( 1.255 );
		const subRef = snapshotState();
		sys.evaluate( 0.1 );
		sys.evaluate( 1.8 );
		sys.evaluate( 1.255 );
		const subAfter = snapshotState();

		for ( const key of [ 'aPos', 'aVel', 'bPos', 'bVel', 'cPos', 'cVel' ] ) {

			assertClose( subAfter[ key ].x, subRef[ key ].x, 1e-6, `Sub-frame ${ key }.x determinism` );
			assertClose( subAfter[ key ].y, subRef[ key ].y, 1e-6, `Sub-frame ${ key }.y determinism` );
			assertClose( subAfter[ key ].z, subRef[ key ].z, 1e-6, `Sub-frame ${ key }.z determinism` );

		}

		// reset() restores exact t = 0 state
		sys.reset();
		assertClose( ballA.position.x, - 0.3, 1e-9, 'reset() restores ballA X' );
		assertClose( ballA.position.y, 2.8, 1e-9, 'reset() restores ballA Y' );
		assertClose( bodyA.velocity.x, 3.2, 1e-9, 'reset() restores ballA velocity X' );

		// Re-evaluating after reset() matches reference identically
		sys.evaluate( 1.25 );
		const afterReset = snapshotState();
		assertClose( afterReset.aPos.x, ref.aPos.x, 1e-6, 'Post-reset evaluate matches reference X' );
		assertClose( afterReset.aPos.y, ref.aPos.y, 1e-6, 'Post-reset evaluate matches reference Y' );
		assertClose( afterReset.bPos.y, ref.bPos.y, 1e-6, 'Post-reset evaluate matches reference boxB Y' );

		sys.clear();
		assert.equal( sys.getBodies().length, 0 );

	} );

} );

describe( 'Search for pairs that touch', () => {

	it( 'gives exactly what a test of all pairs gives', () => {

		const system = new SceneCollisionSystem( { enabled: true, floorY: 0 } );

		for ( let i = 0; i < 200; i ++ ) {

			const mesh = makeBoxMesh( 1, 1 + i % 3 / 2, 1, i % 6 * 1.1, 1 + Math.floor( i / 36 ) * 1.4, Math.floor( i / 6 ) % 6 * 1.1 );

			system.registerObject( mesh, {
				shape: [ 'BOX', 'SPHERE', 'CAPSULE' ][ i % 3 ],
				mode: i % 17 === 0 ? 'STATIC' : i % 23 === 0 ? 'KINEMATIC' : 'DYNAMIC',
				velocity: [ i % 5 - 2, 0, i % 7 - 3 ],
				linearDamping: 0
			} );

		}

		system.evaluate( 1.5 );

		// The hash comes from the version that tested all pairs

		const positions = Float64Array.from( system.getBodies().flatMap( ( { position } ) => position.toArray() ) );
		assert.equal( system.getContacts().length, 235 );
		assert.equal( createHash( 'sha1' ).update( positions ).digest( 'hex' ).slice( 0, 12 ), '48608e08d38b' );

	} );

} );
