import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	Box3,
	Color,
	Group,
	Mesh,
	MeshBasicMaterial,
	OrthographicCamera,
	PlaneGeometry,
	Scene,
	Vector2,
	Vector3
} from 'three';

import {
	STAGE_PRESETS,
	ParallaxLayer2D,
	Camera2D,
	Stage2D
} from '../../examples/jsm/2d/Stage2D.js';

import { evaluateEasing } from '../../examples/jsm/animation/MotionCurves.js';

function assertClose( actual, expected, eps = 1e-6, message = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, eps=${ eps }`
	);

}

/**
 * Projects a Three.js world-space point through an OrthographicCamera into top-left canvas pixels.
 *
 * @param {Vector3} worldPoint - World point.
 * @param {Camera2D} camera2D - 2D camera wrapper.
 * @return {{ x: number, y: number }} Top-left screen pixel coordinates.
 */
function projectViaThreeCamera( worldPoint, camera2D ) {

	const ndc = worldPoint.clone().project( camera2D.camera );
	return {
		x: ( ndc.x + 1 ) * 0.5 * camera2D.width,
		y: ( 1 - ndc.y ) * 0.5 * camera2D.height
	};

}

describe( 'STAGE_PRESETS', () => {

	it( 'exposes all 6 standard video stage dimensions and is deeply frozen', () => {

		const expected = {
			HD_1080P: { width: 1920, height: 1080 },
			HD_720P: { width: 1280, height: 720 },
			VERTICAL_1080P: { width: 1080, height: 1920 },
			VERTICAL_720P: { width: 720, height: 1280 },
			SQUARE_1080: { width: 1080, height: 1080 },
			UHD_4K: { width: 3840, height: 2160 }
		};

		assert.deepStrictEqual( Object.keys( STAGE_PRESETS ).sort(), Object.keys( expected ).sort() );
		assert.strictEqual( Object.isFrozen( STAGE_PRESETS ), true );

		for ( const [ name, dims ] of Object.entries( expected ) ) {

			const preset = STAGE_PRESETS[ name ];
			assert.strictEqual( preset.width, dims.width, `${ name } width` );
			assert.strictEqual( preset.height, dims.height, `${ name } height` );
			assert.strictEqual( Object.isFrozen( preset ), true, `${ name } must be frozen` );

			assert.throws( () => {

				preset.width = 999;

			}, TypeError );

		}

		assert.throws( () => {

			STAGE_PRESETS.CUSTOM = { width: 100, height: 100 };

		}, TypeError );

	} );

} );

describe( 'Camera2D', () => {

	it( 'wraps a pixel-space Three.js OrthographicCamera with exact frustum bounds', () => {

		const cam = new Camera2D();

		assert.strictEqual( cam.isCamera2D, true );
		assert.strictEqual( cam.width, 1920 );
		assert.strictEqual( cam.height, 1080 );
		assert.strictEqual( cam.x, 0 );
		assert.strictEqual( cam.y, 0 );
		assert.strictEqual( cam.zoom, 1 );
		assert.strictEqual( cam.rotation, 0 );
		assert.strictEqual( cam.origin, 'center' );

		assert.ok( cam.camera instanceof OrthographicCamera );
		assert.strictEqual( cam.camera.left, - 960 );
		assert.strictEqual( cam.camera.right, 960 );
		assert.strictEqual( cam.camera.top, 540 );
		assert.strictEqual( cam.camera.bottom, - 540 );
		assert.strictEqual( cam.camera.near, - 2000 );
		assert.strictEqual( cam.camera.far, 2000 );

		const vertical = new Camera2D( { preset: 'VERTICAL_720P', x: 50, y: - 25, zoom: 2, rotation: 0.25 } );
		assert.strictEqual( vertical.width, 720 );
		assert.strictEqual( vertical.height, 1280 );
		assert.strictEqual( vertical.camera.left, - 360 );
		assert.strictEqual( vertical.camera.top, 640 );
		assert.strictEqual( vertical.camera.position.x, 50 );
		assert.strictEqual( vertical.camera.position.y, - 25 );
		assert.strictEqual( vertical.camera.zoom, 2 );
		assertClose( vertical.camera.rotation.z, 0.25, 1e-12 );

		vertical.setSize( 1080, 1080 );
		assert.strictEqual( vertical.camera.left, - 540 );
		assert.strictEqual( vertical.camera.right, 540 );
		assert.strictEqual( vertical.camera.top, 540 );
		assert.strictEqual( vertical.camera.bottom, - 540 );

	} );

	it( 'performs exact screenToWorld <-> worldToScreen round-trip under arbitrary pan, zoom, and rotation', () => {

		const poses = [
			{ x: 0, y: 0, zoom: 1, rotation: 0 },
			{ x: 340, y: - 210, zoom: 2.5, rotation: 0 },
			{ x: - 512.75, y: 188.25, zoom: 0.4, rotation: Math.PI / 6 },
			{ x: 123.45, y: 678.9, zoom: 3.75, rotation: - 1.2345 },
			{ x: - 90, y: 45, zoom: 0.85, rotation: Math.PI * 0.5 }
		];

		const sampleScreenPoints = [
			[ 0, 0 ],
			[ 960, 540 ],
			[ 1920, 1080 ],
			[ 123.4, 876.2 ],
			[ 1600, 210.5 ]
		];

		for ( const origin of [ 'center', 'top-left' ] ) {

			const cam = new Camera2D( { width: 1920, height: 1080, origin } );
			const worldTarget = new Vector2();
			const screenTarget = new Vector2();

			for ( const pose of poses ) {

				cam.setPose( pose );

				for ( const [ sx, sy ] of sampleScreenPoints ) {

					const world = cam.screenToWorld( sx, sy, worldTarget );
					assert.strictEqual( world, worldTarget );

					const back = cam.worldToScreen( world.x, world.y, screenTarget );
					assert.strictEqual( back, screenTarget );

					assertClose( back.x, sx, 1e-6, `${ origin } round-trip x` );
					assertClose( back.y, sy, 1e-6, `${ origin } round-trip y` );

					// Verify exact agreement with Three.js OrthographicCamera projection
					const threeWorld = origin === 'top-left'
						? new Vector3( world.x - cam.width * 0.5, cam.height * 0.5 - world.y, 0 )
						: new Vector3( world.x, world.y, 0 );

					const projected = projectViaThreeCamera( threeWorld, cam );
					assertClose( projected.x, sx, 1e-6, `${ origin } Three.js projection x` );
					assertClose( projected.y, sy, 1e-6, `${ origin } Three.js projection y` );

				}

			}

		}

	} );

	it( 'maps corners accurately for center vs top-left origin at identity pose', () => {

		const centerCam = new Camera2D( { width: 1920, height: 1080, origin: 'center' } );
		assert.deepStrictEqual( centerCam.screenToWorld( 0, 0 ), new Vector2( - 960, 540 ) );
		assert.deepStrictEqual( centerCam.screenToWorld( 960, 540 ), new Vector2( 0, 0 ) );
		assert.deepStrictEqual( centerCam.screenToWorld( 1920, 1080 ), new Vector2( 960, - 540 ) );
		assert.deepStrictEqual( centerCam.worldToScreen( 0, 0 ), new Vector2( 960, 540 ) );

		const topLeftCam = new Camera2D( { width: 1920, height: 1080, origin: 'top-left' } );
		assert.deepStrictEqual( topLeftCam.screenToWorld( 0, 0 ), new Vector2( 0, 0 ) );
		assert.deepStrictEqual( topLeftCam.screenToWorld( 960, 540 ), new Vector2( 960, 540 ) );
		assert.deepStrictEqual( topLeftCam.screenToWorld( 1920, 1080 ), new Vector2( 1920, 1080 ) );
		assert.deepStrictEqual( topLeftCam.worldToScreen( 320, 180 ), new Vector2( 320, 180 ) );

	} );

	it( 'frames arbitrary rects and Box3 bounds cleanly with exact pixel padding', () => {

		const cam = new Camera2D( { width: 1920, height: 1080, origin: 'center' } );
		const wideRect = { minX: 100, minY: - 50, maxX: 500, maxY: 150 };

		// computeFitPose is pure and does not mutate camera
		const purePose = cam.computeFitPose( wideRect, 40 );
		assert.strictEqual( cam.x, 0 );
		assert.strictEqual( cam.y, 0 );
		assert.strictEqual( cam.zoom, 1 );
		assertClose( purePose.x, 300, 1e-9 );
		assertClose( purePose.y, 50, 1e-9 );
		assertClose( purePose.zoom, ( 1920 - 80 ) / 400, 1e-9 );

		// fitToBounds applies the pose
		cam.fitToBounds( wideRect, 40 );
		assertClose( cam.x, 300, 1e-9 );
		assertClose( cam.y, 50, 1e-9 );
		assertClose( cam.zoom, 4.6, 1e-9 );

		const topLeft = cam.worldToScreen( wideRect.minX, wideRect.maxY );
		const bottomRight = cam.worldToScreen( wideRect.maxX, wideRect.minY );
		const center = cam.worldToScreen( 300, 50 );

		assertClose( center.x, 960, 1e-6 );
		assertClose( center.y, 540, 1e-6 );
		assertClose( topLeft.x, 40, 1e-6, 'left padding must be exact 40px' );
		assertClose( bottomRight.x, 1920 - 40, 1e-6, 'right padding must be exact 40px' );
		assert.ok( topLeft.y >= 40 - 1e-6, 'top edge within vertical padding' );
		assert.ok( bottomRight.y <= 1080 - 40 + 1e-6, 'bottom edge within vertical padding' );

		// Tall rect should constrain vertically with exact top/bottom padding
		const tallRect = { minX: - 50, minY: 0, maxX: 50, maxY: 500 };
		cam.fitToBounds( tallRect, 40 );
		const tallTop = cam.worldToScreen( tallRect.minX, tallRect.maxY );
		const tallBottom = cam.worldToScreen( tallRect.maxX, tallRect.minY );
		assertClose( tallTop.y, 40, 1e-6, 'top padding must be exact 40px' );
		assertClose( tallBottom.y, 1080 - 40, 1e-6, 'bottom padding must be exact 40px' );

		// Box3 framing in Three.js world space
		const mesh = new Mesh( new PlaneGeometry( 600, 300 ), new MeshBasicMaterial() );
		mesh.position.set( - 200, 120, 0 );
		mesh.updateMatrixWorld( true );
		const box = new Box3().setFromObject( mesh );

		cam.fitToBounds( box, 60 );
		assertClose( cam.x, - 200, 1e-6 );
		assertClose( cam.y, 120, 1e-6 );
		assertClose( cam.zoom, Math.min( ( 1920 - 120 ) / 600, ( 1080 - 120 ) / 300 ), 1e-6 );

		// top-left origin plain rect framing
		const tlCam = new Camera2D( { width: 1920, height: 1080, origin: 'top-left' } );
		const tlRect = { minX: 200, minY: 100, maxX: 600, maxY: 300 };
		tlCam.fitToBounds( tlRect, 40 );

		const tlMin = tlCam.worldToScreen( tlRect.minX, tlRect.minY );
		const tlMax = tlCam.worldToScreen( tlRect.maxX, tlRect.maxY );
		assertClose( tlMin.x, 40, 1e-6 );
		assertClose( tlMax.x, 1880, 1e-6 );
		assert.ok( tlMin.y >= 40 - 1e-6 );
		assert.ok( tlMax.y <= 1040 + 1e-6 );

		// Empty Box3 falls back cleanly without NaN
		const emptyPose = cam.computeFitPose( new Box3(), 40 );
		assert.ok( Number.isFinite( emptyPose.x ) && Number.isFinite( emptyPose.y ) && Number.isFinite( emptyPose.zoom ) );

		mesh.geometry.dispose();
		mesh.material.dispose();

	} );

	it( 'evaluates keyframes with log-space zoom, MotionCurves easing, and bit-for-bit random-seek determinism', () => {

		const cam = new Camera2D( { width: 1920, height: 1080 } );

		// Add out-of-order and replace duplicate timestamp
		cam.addKeyframe( 2, { x: 400, y: 200, zoom: 4, rotation: Math.PI / 2, easing: 'linear' } );
		cam.addKeyframe( 0, { x: 0, y: 0, zoom: 1, rotation: 0 } );
		cam.addKeyframe( 4, { x: 100, y: - 100, zoom: 0.5, rotation: 0, easing: 'cubicInOut' } );
		cam.addKeyframe( 2, { x: 400, y: 200, zoom: 4, rotation: Math.PI / 2, easing: 'linear' } );

		const kfs = cam.getKeyframes();
		assert.strictEqual( kfs.length, 3 );
		assert.deepStrictEqual( kfs.map( ( k ) => k.time ), [ 0, 2, 4 ] );

		// Mutating returned snapshot must not affect internal keyframes
		kfs[ 0 ].x = 99999;
		assert.strictEqual( cam.getKeyframes()[ 0 ].x, 0 );

		// Clamping before start and after end
		const before = cam.evaluate( - 5 );
		assert.deepStrictEqual( before, { x: 0, y: 0, zoom: 1, rotation: 0 } );

		const after = cam.evaluate( 99 );
		assert.deepStrictEqual( after, { x: 100, y: - 100, zoom: 0.5, rotation: 0 } );

		// Log-space zoom midpoint between z=1 and z=4 at t=1.0 is geometric mean sqrt(1*4) = 2.0 (NOT 2.5!)
		const mid = cam.evaluate( 1.0 );
		assertClose( mid.x, 200, 1e-12 );
		assertClose( mid.y, 100, 1e-12 );
		assertClose( mid.zoom, 2.0, 1e-12, 'log-space zoom midpoint must equal geometric mean' );
		assertClose( mid.rotation, Math.PI / 4, 1e-12 );

		// Constant perceptual zoom velocity: equal dt intervals multiply zoom by identical ratio
		const z05 = cam.evaluate( 0.5 ).zoom;
		const z10 = cam.evaluate( 1.0 ).zoom;
		const z15 = cam.evaluate( 1.5 ).zoom;
		assertClose( z10 / z05, z15 / z10, 1e-12 );

		// Eased segment [2, 4] with cubicInOut matches evaluateEasing exactly
		const tTest = 2.6;
		const u = ( tTest - 2 ) / ( 4 - 2 );
		const e = evaluateEasing( 'cubicInOut', u );
		const easedPose = cam.evaluate( tTest );

		assertClose( easedPose.x, 400 + ( 100 - 400 ) * e, 1e-12 );
		assertClose( easedPose.y, 200 + ( - 100 - 200 ) * e, 1e-12 );
		assertClose( easedPose.zoom, Math.exp( Math.log( 4 ) + ( Math.log( 0.5 ) - Math.log( 4 ) ) * e ), 1e-12 );
		assertClose( easedPose.rotation, ( Math.PI / 2 ) * ( 1 - e ), 1e-12 );

		// Bit-for-bit determinism across random forward/backward seeks
		const seekOrderA = [ 0.0, 0.73, 1.42, 2.6, 3.85, 4.0 ];
		const snapshotsA = new Map();

		for ( const t of seekOrderA ) {

			const p = cam.evaluate( t );
			snapshotsA.set( t, {
				pose: p,
				proj: Array.from( cam.camera.projectionMatrix.elements ),
				world: Array.from( cam.camera.matrixWorld.elements )
			} );

		}

		const seekOrderB = [ 3.85, 0.73, 4.0, 1.42, 0.0, 2.6, 0.73, 3.85 ];

		for ( const t of seekOrderB ) {

			const p = cam.evaluate( t );
			const ref = snapshotsA.get( t );

			assert.strictEqual( p.x, ref.pose.x );
			assert.strictEqual( p.y, ref.pose.y );
			assert.strictEqual( p.zoom, ref.pose.zoom );
			assert.strictEqual( p.rotation, ref.pose.rotation );
			assert.deepStrictEqual( Array.from( cam.camera.projectionMatrix.elements ), ref.proj );
			assert.deepStrictEqual( Array.from( cam.camera.matrixWorld.elements ), ref.world );

		}

		// Overshooting easing keeps zoom strictly positive
		cam.clearKeyframes();
		assert.strictEqual( cam.getKeyframes().length, 0 );
		cam.addKeyframe( 0, { zoom: 1 } );
		cam.addKeyframe( 1, { zoom: 2, easing: 'backIn' } );
		const backPose = cam.evaluate( 0.2 );
		assert.ok( backPose.zoom > 0 && backPose.zoom < 1, 'backIn log-space zoom dips cleanly below 1 while staying positive' );

		// Custom easing function & outgoing easing on first keyframe
		cam.clearKeyframes();
		cam.addKeyframe( 0, { x: 0, zoom: 1, easing: ( t ) => t * t } );
		cam.addKeyframe( 2, { x: 100, zoom: 1 } );
		assertClose( cam.evaluate( 1 ).x, 25, 1e-12, 'first keyframe outgoing custom easing' );

		// Single-keyframe track and empty track
		cam.clearKeyframes();
		cam.setPose( { x: 42, y: - 17, zoom: 1.5, rotation: 0.1 } );
		assert.deepStrictEqual( cam.evaluate( 5 ), { x: 42, y: - 17, zoom: 1.5, rotation: 0.1 } );

		cam.addKeyframe( 3, { x: 10, y: 20, zoom: 2, rotation: - 0.5 } );
		assert.deepStrictEqual( cam.evaluate( 0 ), { x: 10, y: 20, zoom: 2, rotation: - 0.5 } );
		assert.deepStrictEqual( cam.evaluate( 10 ), { x: 10, y: 20, zoom: 2, rotation: - 0.5 } );

	} );

	it( 'validates invalid configuration and handles degenerate fit bounds safely', () => {

		assert.throws( () => new Camera2D( { preset: 'NON_EXISTENT' } ) );
		assert.throws( () => new Camera2D( { width: 0 } ) );
		assert.throws( () => new Camera2D( { height: - 100 } ) );
		assert.throws( () => new Camera2D( { origin: 'bottom-right' } ) );

		const cam = new Camera2D( { width: 1280, height: 720 } );
		assert.throws( () => cam.addKeyframe( 0, { easing: 'unknownEase' } ) );
		assert.throws( () => cam.addKeyframe( NaN, { x: 0 } ) );
		assert.throws( () => cam.evaluate( Infinity ) );

		const pointPose = cam.computeFitPose( { minX: 50, minY: - 25, maxX: 50, maxY: - 25 }, 40 );
		assert.deepStrictEqual( pointPose, { x: 50, y: - 25, zoom: 1 } );

		const hugePadPose = cam.computeFitPose( { minX: 0, minY: 0, maxX: 100, maxY: 100 }, 5000 );
		assert.ok( Number.isFinite( hugePadPose.zoom ) && hugePadPose.zoom > 0 );

	} );

} );

describe( 'ParallaxLayer2D', () => {

	it( 'positions layers deterministically by depthFactor and assigns monotonic Z and renderOrder', () => {

		const cam = new Camera2D( { width: 1920, height: 1080 } );
		cam.setPose( { x: 400, y: - 200 } );

		const sky = new ParallaxLayer2D( 'sky', { zIndex: 0, depthFactor: 0, baseZ: 0, zStep: 0.01 } );
		const mid = new ParallaxLayer2D( 'mid', { zIndex: 1, depthFactor: 0.5, baseZ: 10, zStep: 0.01 } );
		const hero = new ParallaxLayer2D( 'hero', { zIndex: 2, depthFactor: 1.0, baseZ: 20, zStep: 0.01 } );
		const fg = new ParallaxLayer2D( 'fg', { zIndex: 3, depthFactor: 1.5, baseZ: 30, zStep: 0.01 } );

		assert.strictEqual( sky.isParallaxLayer2D, true );
		assert.ok( sky instanceof Group );

		sky.syncCamera( cam );
		mid.syncCamera( cam );
		hero.syncCamera( cam );
		fg.syncCamera( cam );

		// depthFactor 0: locked 1:1 with camera
		assert.strictEqual( sky.position.x, 400 );
		assert.strictEqual( sky.position.y, - 200 );
		assert.strictEqual( sky.position.z, 0 );

		// depthFactor 0.5: moves at half camera pan
		assert.strictEqual( mid.position.x, 200 );
		assert.strictEqual( mid.position.y, - 100 );
		assert.strictEqual( mid.position.z, 10 );

		// depthFactor 1.0: hero plane fixed in world space
		assert.strictEqual( hero.position.x, 0 );
		assert.strictEqual( hero.position.y, 0 );
		assert.strictEqual( hero.position.z, 20 );

		// depthFactor 1.5: foreground moves faster opposite camera
		assert.strictEqual( fg.position.x, - 200 );
		assert.strictEqual( fg.position.y, 100 );
		assert.strictEqual( fg.position.z, 30 );

		// No -0 artifacts when camera returns to origin
		cam.setPose( { x: 0, y: 0 } );
		fg.syncCamera( cam );
		assert.ok( Object.is( fg.position.x, 0 ) );
		assert.ok( Object.is( fg.position.y, 0 ) );

		// Monotonic Z micro-offset and renderOrder propagation (including nested Groups)
		const g = new Group();
		const childMesh = new Mesh( new PlaneGeometry( 10, 10 ), new MeshBasicMaterial() );
		g.add( childMesh );

		const m1 = new Mesh( new PlaneGeometry( 10, 10 ), new MeshBasicMaterial() );
		const m2 = new Mesh( new PlaneGeometry( 10, 10 ), new MeshBasicMaterial() );
		const m3 = new Mesh( new PlaneGeometry( 10, 10 ), new MeshBasicMaterial() );

		mid.addItem( g );
		mid.addItem( m1 );
		mid.addItem( m2, 5 );
		mid.addItem( m3 );

		assert.strictEqual( g.position.z, 0 );
		assertClose( m1.position.z, 0.01, 1e-12 );
		assertClose( m2.position.z, 0.05, 1e-12 );
		assertClose( m3.position.z, 0.06, 1e-12 );

		assert.strictEqual( g.renderOrder, 1000 );
		assert.strictEqual( childMesh.renderOrder, 1000 );
		assert.strictEqual( m1.renderOrder, 1001 );
		assert.strictEqual( m2.renderOrder, 1005 );
		assert.strictEqual( m3.renderOrder, 1006 );

		assert.ok( g.position.z < m1.position.z && m1.position.z < m2.position.z && m2.position.z < m3.position.z );
		assert.ok( g.renderOrder < m1.renderOrder && m1.renderOrder < m2.renderOrder && m2.renderOrder < m3.renderOrder );

		childMesh.geometry.dispose();
		childMesh.material.dispose();
		m1.geometry.dispose();
		m1.material.dispose();
		m2.geometry.dispose();
		m2.material.dispose();
		m3.geometry.dispose();
		m3.material.dispose();

	} );

} );

describe( 'Stage2D', () => {

	it( 'initializes scene, camera2D, camera alias, root, layers, presets, and background', () => {

		const bgColor = new Color( 0x102030 );
		const stage = new Stage2D( {
			preset: 'HD_720P',
			background: bgColor,
			zStep: 0.05
		} );

		bgColor.setHex( 0xffffff );

		assert.strictEqual( stage.isStage2D, true );
		assert.strictEqual( stage.width, 1280 );
		assert.strictEqual( stage.height, 720 );
		assert.strictEqual( stage.origin, 'center' );
		assert.strictEqual( stage.zStep, 0.05 );
		assert.ok( stage.scene instanceof Scene );
		assert.ok( stage.camera2D instanceof Camera2D );
		assert.strictEqual( stage.camera, stage.camera2D.camera );
		assert.ok( stage.root instanceof Group );
		assert.ok( stage.layers instanceof Map );
		assert.ok( stage.scene.background instanceof Color );
		assert.strictEqual( stage.scene.background.getHex(), 0x102030 );

		stage.setSize( 1920, 1080 );
		assert.strictEqual( stage.width, 1920 );
		assert.strictEqual( stage.height, 1080 );
		assert.strictEqual( stage.camera.right, 960 );
		assert.strictEqual( stage.camera.top, 540 );

		stage.dispose();

	} );

	it( 'creates layers with strictly increasing Z and renderOrder (zero Z-fighting) and supports layer management', () => {

		const stage = new Stage2D( { width: 1920, height: 1080 } );

		const bg = stage.createLayer( 'background', { depthFactor: 0 } );
		const mid = stage.createLayer( 'midground', { depthFactor: 0.5 } );
		const main = stage.createLayer( 'main', { depthFactor: 1.0 } );
		const fg = stage.createLayer( 'foreground', { depthFactor: 1.4 } );

		assert.strictEqual( stage.getLayer( 'background' ), bg );
		assert.strictEqual( stage.getLayer( 'missing' ), null );
		assert.throws( () => stage.createLayer( 'main' ), /already exists/ );

		const items = [];
		const layerOrder = [ bg, mid, main, fg ];

		for ( const layer of layerOrder ) {

			for ( let i = 0; i < 3; i ++ ) {

				const obj = new Group();
				stage.add( obj, layer.name );
				items.push( obj );

			}

		}

		stage.evaluate( 0 );

		const worldPos = new Vector3();
		let prevZ = - Infinity;
		let prevRenderOrder = - Infinity;

		for ( const item of items ) {

			item.getWorldPosition( worldPos );
			assert.ok( worldPos.z > prevZ, `expected strictly increasing world Z (${ worldPos.z } > ${ prevZ })` );
			assert.ok( item.renderOrder > prevRenderOrder, `expected strictly increasing renderOrder (${ item.renderOrder } > ${ prevRenderOrder })` );
			prevZ = worldPos.z;
			prevRenderOrder = item.renderOrder;

		}

		// removeLayer removes from map and root
		const removed = stage.removeLayer( 'foreground' );
		assert.strictEqual( removed, fg );
		assert.strictEqual( stage.getLayer( 'foreground' ), null );
		assert.strictEqual( stage.root.children.includes( fg ), false );
		assert.strictEqual( stage.removeLayer( 'foreground' ), null );

		// Lazy default 'main' creation on fresh stage
		const simpleStage = new Stage2D();
		const autoObj = new Group();
		simpleStage.add( autoObj );
		assert.ok( simpleStage.getLayer( 'main' ) instanceof ParallaxLayer2D );
		assert.strictEqual( autoObj.parent, simpleStage.getLayer( 'main' ) );

		stage.dispose();
		simpleStage.dispose();

	} );

	it( 'syncs parallax layers deterministically on evaluate(t) across camera motion', () => {

		const stage = new Stage2D( { width: 1920, height: 1080 } );

		const skyLayer = stage.createLayer( 'sky', { depthFactor: 0 } );
		const hillsLayer = stage.createLayer( 'hills', { depthFactor: 0.5 } );
		const heroLayer = stage.createLayer( 'hero', { depthFactor: 1.0 } );
		const fgLayer = stage.createLayer( 'fg', { depthFactor: 1.5 } );

		const skyAnchor = new Group();
		skyAnchor.position.set( - 300, 200, 0 );
		skyLayer.addItem( skyAnchor );

		const hillAnchor = new Group();
		hillAnchor.position.set( 0, 0, 0 );
		hillsLayer.addItem( hillAnchor );

		const heroAnchor = new Group();
		heroAnchor.position.set( 100, - 50, 0 );
		heroLayer.addItem( heroAnchor );

		const fgAnchor = new Group();
		fgAnchor.position.set( 0, 0, 0 );
		fgLayer.addItem( fgAnchor );

		stage.camera2D
			.addKeyframe( 0, { x: 0, y: 0, zoom: 1 } )
			.addKeyframe( 2, { x: 600, y: - 300, zoom: 1, easing: 'linear' } );

		// Initial screen position of skyAnchor at t=0
		stage.evaluate( 0 );
		const skyWorld0 = new Vector3();
		skyAnchor.getWorldPosition( skyWorld0 );
		const skyScreen0 = projectViaThreeCamera( skyWorld0, stage.camera2D );

		// Evaluate at t=1 (camera at x=300, y=-150)
		const pose = stage.evaluate( 1.0 );
		assertClose( pose.x, 300, 1e-9 );
		assertClose( pose.y, - 150, 1e-9 );

		// Background layer locked to camera -> stays at exact same screen pixel!
		const skyWorld1 = new Vector3();
		skyAnchor.getWorldPosition( skyWorld1 );
		const skyScreen1 = projectViaThreeCamera( skyWorld1, stage.camera2D );
		assertClose( skyScreen1.x, skyScreen0.x, 1e-6, 'depthFactor:0 background must stay locked to viewport X' );
		assertClose( skyScreen1.y, skyScreen0.y, 1e-6, 'depthFactor:0 background must stay locked to viewport Y' );

		// Hills (depthFactor 0.5) shifted by half camera pan -> appears to drift at half speed
		const hillWorld1 = new Vector3();
		hillAnchor.getWorldPosition( hillWorld1 );
		assertClose( hillWorld1.x, 150, 1e-9 );
		assertClose( hillWorld1.y, - 75, 1e-9 );
		const hillScreen1 = projectViaThreeCamera( hillWorld1, stage.camera2D );
		assertClose( hillScreen1.x, 960 - 150, 1e-6, 'depthFactor:0.5 shifts on screen by half camera delta' );
		assertClose( hillScreen1.y, 540 - 75, 1e-6 );

		// Hero (depthFactor 1.0) stays at exact world coords (100, -50)
		const heroWorld1 = new Vector3();
		heroAnchor.getWorldPosition( heroWorld1 );
		assertClose( heroWorld1.x, 100, 1e-9 );
		assertClose( heroWorld1.y, - 50, 1e-9 );

		// Foreground (depthFactor 1.5) shifts by -0.5 * camera pan
		const fgWorld1 = new Vector3();
		fgAnchor.getWorldPosition( fgWorld1 );
		assertClose( fgWorld1.x, - 150, 1e-9 );
		assertClose( fgWorld1.y, 75, 1e-9 );

		// Seeking back to t=0 restores exact initial world positions
		stage.evaluate( 0 );
		assertClose( skyLayer.position.x, 0, 1e-12 );
		assertClose( hillsLayer.position.x, 0, 1e-12 );
		assertClose( fgLayer.position.x, 0, 1e-12 );

		stage.dispose();

	} );

	it( 'maps top-left vs center coordinates accurately and matches Three.js camera projection', () => {

		const centerStage = new Stage2D( { width: 1920, height: 1080, origin: 'center' } );
		const cPos = centerStage.toStagePosition( 120, - 80 );
		assert.strictEqual( cPos.x, 120 );
		assert.strictEqual( cPos.y, - 80 );
		assert.strictEqual( cPos.z, 0 );

		const tlStage = new Stage2D( { width: 1920, height: 1080, origin: 'top-left' } );

		const topLeft = tlStage.toStagePosition( 0, 0 );
		assert.strictEqual( topLeft.x, - 960 );
		assert.strictEqual( topLeft.y, 540 );

		const mid = tlStage.toStagePosition( 960, 540 );
		assert.strictEqual( mid.x, 0 );
		assert.strictEqual( mid.y, 0 );

		const bottomRight = tlStage.toStagePosition( 1920, 1080 );
		assert.strictEqual( bottomRight.x, 960 );
		assert.strictEqual( bottomRight.y, - 540 );

		// Placing an object via toStagePosition(x, y, obj.position) preserves Z order and lands at exact screen pixel
		const obj = new Group();
		tlStage.add( obj, 'main', 3 );
		const assignedZ = obj.position.z;
		tlStage.toStagePosition( 320, 180, obj.position );
		assert.strictEqual( obj.position.z, assignedZ, 'writing into obj.position must preserve layer Z offset' );

		tlStage.evaluate( 0 );
		const worldPos = new Vector3();
		obj.getWorldPosition( worldPos );
		const screenPos = projectViaThreeCamera( worldPos, tlStage.camera2D );
		assertClose( screenPos.x, 320, 1e-6 );
		assertClose( screenPos.y, 180, 1e-6 );

		// Resizing updates both Stage2D.toStagePosition and Camera2D frustum consistently
		tlStage.setSize( 1080, 1920 );
		const resizedCenter = tlStage.toStagePosition( 540, 960 );
		assert.strictEqual( resizedCenter.x, 0 );
		assert.strictEqual( resizedCenter.y, 0 );
		assert.deepStrictEqual( tlStage.camera2D.screenToWorld( 540, 960 ), new Vector2( 540, 960 ) );

		centerStage.dispose();
		tlStage.dispose();

	} );

	it( 'disposes cleanly and is safe to call repeatedly', () => {

		const stage = new Stage2D( { width: 1280, height: 720, background: 0x000000 } );
		const mesh = new Mesh( new PlaneGeometry( 100, 100 ), new MeshBasicMaterial() );

		let geoDisposed = 0;
		let matDisposed = 0;
		mesh.geometry.addEventListener( 'dispose', () => {

			geoDisposed += 1;

		} );
		mesh.material.addEventListener( 'dispose', () => {

			matDisposed += 1;

		} );

		stage.add( mesh, 'main' );
		stage.camera2D.addKeyframe( 0, { x: 0 } ).addKeyframe( 1, { x: 100 } );

		stage.dispose( { disposeResources: true } );

		assert.strictEqual( stage.layers.size, 0 );
		assert.strictEqual( stage.root.children.length, 0 );
		assert.strictEqual( stage.scene.children.length, 0 );
		assert.strictEqual( stage.scene.background, null );
		assert.strictEqual( stage.camera2D.getKeyframes().length, 0 );
		assert.strictEqual( geoDisposed, 1 );
		assert.strictEqual( matDisposed, 1 );

		// Second dispose call must be a safe no-op
		assert.doesNotThrow( () => stage.dispose() );

	} );

} );
