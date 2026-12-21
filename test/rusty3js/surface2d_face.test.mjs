import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
	BoxGeometry,
	Group,
	Mesh,
	MeshStandardMaterial,
	SphereGeometry,
	SRGBColorSpace,
	Vector3
} from 'three';

import {
	SURFACE_2D_PROJECTIONS,
	createConformalSurfaceGeometry,
	Surface2DAnimation
} from '../../examples/jsm/2d/Surface2DAnimation.js';

import {
	FACE_2D_STYLES,
	FACE_2D_EXPRESSIONS,
	VISEME_2D_SHAPES,
	Animated2DFaceRig,
	attach2DFaceToCharacter
} from '../../examples/jsm/2d/Animated2DFaceRig.js';

import { Stage2D } from '../../examples/jsm/2d/Stage2D.js';
import { LipSyncTrack, VISEMES } from '../../examples/jsm/animation/LipSync.js';
import { buildStylizedCharacter } from '../../examples/jsm/animation/StylizedCharacterBuilder.js';

const __dirname = path.dirname( fileURLToPath( import.meta.url ) );
const REPO_ROOT = path.resolve( __dirname, '../..' );

function assertClose( actual, expected, eps = 1e-5, message = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, eps=${ eps }`
	);

}

function buffersEqual( a, b ) {

	if ( ! a || ! b || a.length !== b.length ) return false;

	for ( let i = 0; i < a.length; i ++ ) {

		if ( a[ i ] !== b[ i ] ) return false;

	}

	return true;

}

function countDifferentPixels( a, b ) {

	let diff = 0;

	for ( let i = 0; i < a.length; i += 4 ) {

		if (
			a[ i ] !== b[ i ] ||
			a[ i + 1 ] !== b[ i + 1 ] ||
			a[ i + 2 ] !== b[ i + 2 ] ||
			a[ i + 3 ] !== b[ i + 3 ]
		) {

			diff += 1;

		}

	}

	return diff;

}

describe( 'Surface2D & Animated2DFaceRig import purity', () => {

	it( 'contains ZERO three/webgpu or three/tsl imports in both modules', () => {

		const files = [
			path.join( REPO_ROOT, 'examples/jsm/2d/Surface2DAnimation.js' ),
			path.join( REPO_ROOT, 'examples/jsm/2d/Animated2DFaceRig.js' )
		];

		for ( const filePath of files ) {

			const src = fs.readFileSync( filePath, 'utf8' );
			assert.strictEqual( /from\s+['"]three\/(webgpu|tsl)['"]/.test( src ), false, `${ path.basename( filePath ) } must not import three/webgpu or three/tsl` );
			assert.strictEqual( /import\s*\(\s*['"]three\/(webgpu|tsl)['"]\s*\)/.test( src ), false, `${ path.basename( filePath ) } must not dynamically import three/webgpu or three/tsl` );

		}

	} );

} );

describe( 'createConformalSurfaceGeometry & SURFACE_2D_PROJECTIONS', () => {

	it( 'exports frozen SURFACE_2D_PROJECTIONS enum with all 6 projection modes', () => {

		assert.strictEqual( Object.isFrozen( SURFACE_2D_PROJECTIONS ), true );
		assert.deepStrictEqual( Object.keys( SURFACE_2D_PROJECTIONS ).sort(), [
			'CYLINDRICAL_PATCH',
			'ELLIPSOIDAL_PATCH',
			'EMISSIVE_SCREEN',
			'FLAT_PLANE',
			'MATERIAL_MAP',
			'SPHERICAL_PATCH'
		] );

		assert.throws( () => {

			SURFACE_2D_PROJECTIONS.CUSTOM = 'CUSTOM';

		}, TypeError );

	} );

	it( 'builds spherical, ellipsoidal, cylindrical, and flat conformal geometries hugging exact radii + offset with outward normals and [0..1] UVs', () => {

		// 1. SPHERICAL_PATCH
		const radius = 0.20;
		const offset = 0.005;
		const sphGeo = createConformalSurfaceGeometry( {
			projection: SURFACE_2D_PROJECTIONS.SPHERICAL_PATCH,
			radius,
			surfaceOffset: offset,
			arcHorizontal: 1.2,
			arcVertical: 1.0,
			segmentsX: 16,
			segmentsY: 12
		} );

		const pos = sphGeo.attributes.position;
		const norm = sphGeo.attributes.normal;
		const uv = sphGeo.attributes.uv;
		assert.strictEqual( pos.count, 17 * 13 );

		let minU = Infinity;
		let maxU = - Infinity;
		let minV = Infinity;
		let maxV = - Infinity;

		for ( let i = 0; i < pos.count; i ++ ) {

			const x = pos.getX( i );
			const y = pos.getY( i );
			const z = pos.getZ( i );
			const nx = norm.getX( i );
			const ny = norm.getY( i );
			const nz = norm.getZ( i );
			const u = uv.getX( i );
			const v = uv.getY( i );

			assertClose( Math.hypot( x, y, z ), radius + offset, 1e-5, 'spherical vertex radius' );
			assertClose( Math.hypot( nx, ny, nz ), 1, 1e-5, 'spherical unit normal' );
			assert.ok( x * nx + y * ny + z * nz > 0, 'spherical normal must face strictly outward' );
			assert.ok( u >= 0 && u <= 1 && v >= 0 && v <= 1, 'UV within [0..1]' );

			if ( u < minU ) minU = u;
			if ( u > maxU ) maxU = u;
			if ( v < minV ) minV = v;
			if ( v > maxV ) maxV = v;

		}

		assertClose( minU, 0, 1e-6 );
		assertClose( maxU, 1, 1e-6 );
		assertClose( minV, 0, 1e-6 );
		assertClose( maxV, 1, 1e-6 );
		sphGeo.dispose();

		// 2. ELLIPSOIDAL_PATCH
		const rx = 0.14;
		const ry = 0.18;
		const rz = 0.16;
		const ellGeo = createConformalSurfaceGeometry( {
			projection: SURFACE_2D_PROJECTIONS.ELLIPSOIDAL_PATCH,
			radiusX: rx,
			radiusY: ry,
			radiusZ: rz,
			surfaceOffset: offset,
			segmentsX: 14,
			segmentsY: 10
		} );

		const ePos = ellGeo.attributes.position;
		const eNorm = ellGeo.attributes.normal;

		for ( let i = 0; i < ePos.count; i ++ ) {

			const nx = eNorm.getX( i );
			const ny = eNorm.getY( i );
			const nz = eNorm.getZ( i );
			assertClose( Math.hypot( nx, ny, nz ), 1, 1e-5, 'ellipsoid unit normal' );

			// Removing normal * surfaceOffset must land strictly on (x/rx)^2 + (y/ry)^2 + (z/rz)^2 = 1
			const bx = ePos.getX( i ) - nx * offset;
			const by = ePos.getY( i ) - ny * offset;
			const bz = ePos.getZ( i ) - nz * offset;
			const implicit = ( bx / rx ) ** 2 + ( by / ry ) ** 2 + ( bz / rz ) ** 2;
			assertClose( implicit, 1, 1e-5, 'ellipsoid base surface implicit equation' );

		}

		ellGeo.dispose();

		// 3. CYLINDRICAL_PATCH
		const cylGeo = createConformalSurfaceGeometry( {
			projection: SURFACE_2D_PROJECTIONS.CYLINDRICAL_PATCH,
			radius: 0.12,
			height: 0.22,
			surfaceOffset: 0.004,
			segmentsX: 12,
			segmentsY: 6
		} );

		const cPos = cylGeo.attributes.position;
		const cNorm = cylGeo.attributes.normal;

		for ( let i = 0; i < cPos.count; i ++ ) {

			assertClose( Math.hypot( cPos.getX( i ), cPos.getZ( i ) ), 0.124, 1e-5, 'cylinder XZ radius' );
			assertClose( cNorm.getY( i ), 0, 1e-6, 'cylinder normal Y must be 0' );
			assertClose( Math.hypot( cNorm.getX( i ), cNorm.getZ( i ) ), 1, 1e-5, 'cylinder unit normal' );

		}

		cylGeo.dispose();

		// 4. FLAT_PLANE
		const flatGeo = createConformalSurfaceGeometry( {
			projection: SURFACE_2D_PROJECTIONS.FLAT_PLANE,
			width: 0.5,
			height: 0.3,
			surfaceOffset: 0.006,
			segmentsX: 4,
			segmentsY: 4
		} );

		const fPos = flatGeo.attributes.position;
		const fNorm = flatGeo.attributes.normal;

		for ( let i = 0; i < fPos.count; i ++ ) {

			assertClose( fPos.getZ( i ), 0.006, 1e-6, 'flat plane Z equals surfaceOffset' );
			assertClose( fNorm.getZ( i ), 1, 1e-6, 'flat plane normal +Z' );

		}

		assertClose( flatGeo.boundingBox.max.x - flatGeo.boundingBox.min.x, 0.5, 1e-5 );
		assertClose( flatGeo.boundingBox.max.y - flatGeo.boundingBox.min.y, 0.3, 1e-5 );
		flatGeo.dispose();

	} );

} );

describe( 'Surface2DAnimation', () => {

	it( 'renders procedural Canvas2D callbacks to a headless RGBA DataTexture with stepped-FPS quantization and dirty-frame caching', () => {

		const surface = new Surface2DAnimation( {
			width: 128,
			height: 128,
			fps: 12,
			draw( ctx, t ) {

				const x = 24 + ( t * 60 ) % 70;
				ctx.fillStyle = '#38bdf8';
				ctx.beginPath();
				ctx.arc( x, 64, 22, 0, Math.PI * 2 );
				ctx.fill();

			}
		} );

		assert.strictEqual( surface.isSurface2DAnimation, true );
		assert.strictEqual( surface.mode, 'procedural' );
		assert.strictEqual( surface.texture.isDataTexture, true );
		assert.strictEqual( surface.texture.colorSpace, SRGBColorSpace );
		assert.strictEqual( surface.texture.flipY, true );

		// Three timestamps inside quantized frame 0 at 12fps -> only 1 actual draw + 2 cache hits
		const r0 = surface.evaluate( 0.00 );
		assert.strictEqual( r0.frameIndex, 0 );
		assert.strictEqual( r0.redrawn, true );
		assert.strictEqual( surface.drawCount, 1 );
		assert.strictEqual( surface.cacheHits, 0 );

		const frame0Pixels = new Uint8Array( surface.getPixelBuffer() );
		const cov0 = surface.getAlphaCoverage();
		assert.ok( cov0 > 0.05 && cov0 < 0.3, `expected valid circle alpha coverage, got ${ cov0 }` );

		const r0b = surface.evaluate( 0.03 );
		const r0c = surface.evaluate( 0.07 );
		assert.strictEqual( r0b.frameIndex, 0 );
		assert.strictEqual( r0b.cacheHit, true );
		assert.strictEqual( r0c.cacheHit, true );
		assert.strictEqual( surface.drawCount, 1 );
		assert.strictEqual( surface.cacheHits, 2 );

		// Stepping into frame 2 triggers redraw and produces distinct RGBA pixels
		const r2 = surface.evaluate( 0.18 );
		assert.strictEqual( r2.frameIndex, 2 );
		assert.strictEqual( r2.redrawn, true );
		assert.strictEqual( surface.drawCount, 2 );
		assert.ok( countDifferentPixels( frame0Pixels, surface.getPixelBuffer() ) > 50 );

		// markDirty() forces redraw even at identical timestamp
		surface.markDirty();
		const r2Dirty = surface.evaluate( 0.18 );
		assert.strictEqual( r2Dirty.redrawn, true );
		assert.strictEqual( surface.drawCount, 3 );

		surface.dispose();

	} );

	it( 'steps sprite-sheet / flipbook UV offset and repeat accurately with loop and clamping', () => {

		const fbLoop = new Surface2DAnimation( {
			flipbook: {
				cols: 4,
				rows: 2,
				frameCount: 8,
				fps: 8,
				loop: true
			}
		} );

		assert.strictEqual( fbLoop.mode, 'flipbook' );
		assertClose( fbLoop.texture.repeat.x, 0.25, 1e-6 );
		assertClose( fbLoop.texture.repeat.y, 0.5, 1e-6 );

		// Frame 0 -> top-left cell (col 0, row 0) => u=0, v=0.5 (flipY=true)
		fbLoop.evaluate( 0.0 );
		assert.strictEqual( fbLoop.currentFrame, 0 );
		assertClose( fbLoop.texture.offset.x, 0.0, 1e-6 );
		assertClose( fbLoop.texture.offset.y, 0.5, 1e-6 );

		// Frame 1 -> (col 1, row 0) => u=0.25, v=0.5
		fbLoop.evaluate( 0.125 );
		assert.strictEqual( fbLoop.currentFrame, 1 );
		assertClose( fbLoop.texture.offset.x, 0.25, 1e-6 );
		assertClose( fbLoop.texture.offset.y, 0.5, 1e-6 );

		// Frame 4 -> (col 0, row 1) => u=0.0, v=0.0
		fbLoop.evaluate( 0.5 );
		assert.strictEqual( fbLoop.currentFrame, 4 );
		assertClose( fbLoop.texture.offset.x, 0.0, 1e-6 );
		assertClose( fbLoop.texture.offset.y, 0.0, 1e-6 );

		// Frame 7 -> (col 3, row 1) => u=0.75, v=0.0
		fbLoop.evaluate( 0.875 );
		assert.strictEqual( fbLoop.currentFrame, 7 );
		assertClose( fbLoop.texture.offset.x, 0.75, 1e-6 );
		assertClose( fbLoop.texture.offset.y, 0.0, 1e-6 );

		// Looping wraps cleanly back to frame 0 at t=1.0
		fbLoop.evaluate( 1.0 );
		assert.strictEqual( fbLoop.currentFrame, 0 );

		// Manual frame lock
		fbLoop.setFrame( 5 );
		fbLoop.evaluate( 0.0 );
		assert.strictEqual( fbLoop.currentFrame, 5 );
		assertClose( fbLoop.texture.offset.x, 0.25, 1e-6 );
		assertClose( fbLoop.texture.offset.y, 0.0, 1e-6 );

		fbLoop.dispose();

		// Non-looping flipbook clamps at last frame
		const fbClamp = new Surface2DAnimation( {
			flipbook: { cols: 2, rows: 2, frameCount: 4, fps: 4, loop: false }
		} );
		fbClamp.evaluate( 5.0 );
		assert.strictEqual( fbClamp.currentFrame, 3 );
		fbClamp.dispose();

	} );

	it( 'supports live Stage2D renderTarget attachment and keyframed frame sequences', () => {

		const stage = new Stage2D( { width: 256, height: 256 } );
		stage.camera2D
			.addKeyframe( 0, { x: 0, y: 0, zoom: 1 } )
			.addKeyframe( 2, { x: 200, y: 0, zoom: 2 } );

		const rtSurface = new Surface2DAnimation( {
			width: 256,
			height: 256,
			stage2D: stage
		} );

		assert.strictEqual( rtSurface.mode, 'stage2d' );
		assert.ok( rtSurface.renderTarget && rtSurface.renderTarget.isWebGLRenderTarget );
		assert.strictEqual( rtSurface.texture, rtSurface.renderTarget.texture );

		// Mock WebGLRenderer verifying target save/restore and exact scene/camera render call
		const prevSentinel = { id: 'previousRT' };
		let activeTarget = prevSentinel;
		let renderCalls = 0;
		let renderedScene = null;
		let renderedCamera = null;

		const mockRenderer = {
			getRenderTarget() {

				return activeTarget;

			},
			setRenderTarget( rt ) {

				activeTarget = rt;

			},
			clear() {},
			render( sc, cam ) {

				renderCalls += 1;
				renderedScene = sc;
				renderedCamera = cam;

			}
		};

		rtSurface.evaluate( 1.0, mockRenderer );
		assert.strictEqual( renderCalls, 1 );
		assert.strictEqual( renderedScene, stage.scene );
		assert.strictEqual( renderedCamera, stage.camera );
		assert.strictEqual( activeTarget, prevSentinel, 'renderStage must restore previous renderTarget' );
		assertClose( stage.camera2D.x, 100, 1e-6 );

		rtSurface.dispose();
		stage.dispose();

		// Keyframed 2D frame sequence mode
		const seqSurface = new Surface2DAnimation( {
			width: 64,
			height: 64,
			frames: [
				{ time: 0.0, draw: ( ctx ) => {

					ctx.fillStyle = '#ff0000';
					ctx.fillRect( 8, 8, 20, 20 );

				} },
				{ time: 0.5, draw: ( ctx ) => {

					ctx.fillStyle = '#00ff00';
					ctx.fillRect( 32, 32, 24, 24 );

				} }
			]
		} );

		assert.strictEqual( seqSurface.mode, 'sequence' );
		seqSurface.evaluate( 0.2 );
		const pA = new Uint8Array( seqSurface.getPixelBuffer() );
		seqSurface.evaluate( 0.8 );
		const pB = new Uint8Array( seqSurface.getPixelBuffer() );
		seqSurface.evaluate( 0.2 );
		const pA2 = new Uint8Array( seqSurface.getPixelBuffer() );

		assert.ok( countDifferentPixels( pA, pB ) > 200 );
		assert.strictEqual( buffersEqual( pA, pA2 ), true, 'sequence seeking must be bit-identical' );
		seqSurface.dispose();

	} );

	it( 'attaches conformal patch to 3D mesh with anti-z-fighting settings, supports MATERIAL_MAP & EMISSIVE_SCREEN, and disposes cleanly', () => {

		const surface = new Surface2DAnimation( {
			width: 128,
			height: 128,
			emissive: true,
			emissiveIntensity: 1.8,
			draw( ctx ) {

				ctx.fillStyle = '#00ffcc';
				ctx.fillRect( 20, 20, 88, 88 );

			}
		} );
		surface.evaluate( 0 );

		// 1. Conformal spherical patch attached to sphere mesh
		const sphere = new Mesh( new SphereGeometry( 0.25, 24, 18 ), new MeshStandardMaterial() );
		const patch = surface.attachToMesh( sphere, {
			projection: SURFACE_2D_PROJECTIONS.SPHERICAL_PATCH,
			surfaceOffset: 0.004
		} );

		assert.strictEqual( patch.parent, sphere );
		assert.strictEqual( patch.material.transparent, true );
		assert.strictEqual( patch.material.depthWrite, false );
		assert.strictEqual( patch.material.alphaTest, 0.01 );
		assert.strictEqual( patch.material.polygonOffset, true );
		assert.strictEqual( patch.material.polygonOffsetFactor, - 2 );
		assert.strictEqual( patch.material.polygonOffsetUnits, - 2 );
		assert.strictEqual( patch.material.map, surface.texture );
		assert.strictEqual( patch.material.emissiveMap, surface.texture );
		assertClose( patch.material.emissiveIntensity, 1.8, 1e-6 );

		// 2. MATERIAL_MAP & EMISSIVE_SCREEN binding on a screen box
		const screenBox = new Mesh( new BoxGeometry( 1, 0.6, 0.1 ), new MeshStandardMaterial() );
		const returnedTarget = surface.attachToMesh( screenBox, { mode: SURFACE_2D_PROJECTIONS.EMISSIVE_SCREEN } );
		assert.strictEqual( returnedTarget, screenBox );
		assert.strictEqual( screenBox.material.map, surface.texture );
		assert.strictEqual( screenBox.material.emissiveMap, surface.texture );

		// Dispose detaches patch, restores material maps, and is idempotent
		surface.dispose();
		assert.strictEqual( patch.parent, null );
		assert.strictEqual( screenBox.material.map, null );
		assert.strictEqual( screenBox.material.emissiveMap, null );
		assert.doesNotThrow( () => surface.dispose() );

		sphere.geometry.dispose();
		sphere.material.dispose();
		screenBox.geometry.dispose();
		screenBox.material.dispose();

	} );

} );

describe( 'Animated2DFaceRig presets & rendering', () => {

	it( 'exports deeply frozen FACE_2D_STYLES (5), FACE_2D_EXPRESSIONS (12), and VISEME_2D_SHAPES (all 15 LipSync visemes)', () => {

		assert.strictEqual( Object.isFrozen( FACE_2D_STYLES ), true );
		assert.deepStrictEqual( Object.keys( FACE_2D_STYLES ).sort(), [
			'ANIME_CEL',
			'LEGO_MINIFIG',
			'MINIMAL_MOTION',
			'PIXAR_VECTOR',
			'ROBOT_LED'
		] );

		for ( const key of Object.keys( FACE_2D_STYLES ) ) {

			assert.strictEqual( Object.isFrozen( FACE_2D_STYLES[ key ] ), true );
			assert.strictEqual( Object.isFrozen( FACE_2D_STYLES[ key ].palette ), true );

		}

		assert.strictEqual( FACE_2D_STYLES.ROBOT_LED.defaultEmissive, true );

		const expectedExprs = [
			'ANGRY',
			'DETERMINED',
			'EXCITED',
			'HAPPY',
			'NEUTRAL',
			'SAD',
			'SLEEPY',
			'SMUG',
			'SURPRISED',
			'WINK_LEFT',
			'WINK_RIGHT',
			'WORRIED'
		];
		assert.strictEqual( Object.isFrozen( FACE_2D_EXPRESSIONS ), true );
		assert.deepStrictEqual( Object.keys( FACE_2D_EXPRESSIONS ).sort(), expectedExprs );

		const requiredExprFields = [
			'leftEyeOpen', 'rightEyeOpen', 'eyeSquash',
			'leftBrowY', 'rightBrowY', 'leftBrowTilt', 'rightBrowTilt',
			'mouthCurve', 'mouthOpen', 'mouthWidth', 'pupilScale', 'blush', 'emotionBadge'
		];

		for ( const key of expectedExprs ) {

			const expr = FACE_2D_EXPRESSIONS[ key ];
			assert.strictEqual( Object.isFrozen( expr ), true );

			for ( const f of requiredExprFields ) {

				assert.ok( Object.prototype.hasOwnProperty.call( expr, f ), `${ key } missing field ${ f }` );

			}

		}

		assert.strictEqual( Object.isFrozen( VISEME_2D_SHAPES ), true );
		assert.deepStrictEqual( Object.keys( VISEME_2D_SHAPES ).sort(), Array.from( VISEMES ).sort() );
		assert.strictEqual( Object.keys( VISEME_2D_SHAPES ).length, 15 );

		for ( const code of VISEMES ) {

			const shape = VISEME_2D_SHAPES[ code ];
			assert.strictEqual( Object.isFrozen( shape ), true );

			for ( const f of [ 'open', 'width', 'round', 'teeth', 'tongue', 'lipPress' ] ) {

				assert.strictEqual( typeof shape[ f ], 'number', `${ code }.${ f } must be numeric` );

			}

		}

	} );

	it( 'renders real, distinct RGBA pixels across all 5 studio styles and enables emissive by default for ROBOT_LED', () => {

		const styleKeys = Object.keys( FACE_2D_STYLES );
		const snapshots = new Map();

		for ( const style of styleKeys ) {

			const rig = new Animated2DFaceRig( {
				style,
				width: 192,
				height: 192,
				autoBlink: false,
				autoSaccades: false,
				expression: 'EXCITED'
			} );

			if ( style === 'ROBOT_LED' ) {

				assert.strictEqual( rig.surface.emissive, true, 'ROBOT_LED must enable emissive glow by default' );

			}

			rig.evaluate( 0.5 );
			const cov = rig.surface.getAlphaCoverage();
			assert.ok( cov > 0.04, `${ style } must produce visible pixel coverage (got ${ cov })` );
			snapshots.set( style, new Uint8Array( rig.surface.getPixelBuffer() ) );
			rig.dispose();

		}

		// Every pair of styles must produce genuinely distinct RGBA pixels
		for ( let i = 0; i < styleKeys.length; i ++ ) {

			for ( let j = i + 1; j < styleKeys.length; j ++ ) {

				const diff = countDifferentPixels( snapshots.get( styleKeys[ i ] ), snapshots.get( styleKeys[ j ] ) );
				assert.ok( diff > 200, `${ styleKeys[ i ] } vs ${ styleKeys[ j ] } must render distinct pixels (diff=${ diff })` );

			}

		}

	} );

	it( 'renders all 12 expressions cleanly and smoothly interpolates keyframed expression transitions', () => {

		const rig = new Animated2DFaceRig( {
			style: 'ANIME_CEL',
			width: 192,
			height: 192,
			autoBlink: false,
			autoSaccades: false
		} );

		const exprNames = Object.keys( FACE_2D_EXPRESSIONS );
		const exprPixels = new Map();

		for ( const name of exprNames ) {

			rig.setExpression( name, 1 );
			const state = rig.evaluate( 0 );
			assert.strictEqual( state.expression, name );
			assert.ok( rig.surface.getAlphaCoverage() > 0.04, `expression ${ name } has visible pixels` );
			exprPixels.set( name, new Uint8Array( rig.surface.getPixelBuffer() ) );

		}

		assert.ok( countDifferentPixels( exprPixels.get( 'HAPPY' ), exprPixels.get( 'ANGRY' ) ) > 200 );
		assert.ok( countDifferentPixels( exprPixels.get( 'WINK_LEFT' ), exprPixels.get( 'WINK_RIGHT' ) ) > 200 );

		// Smooth keyframed expression transition from NEUTRAL (t=0) to SURPRISED (t=1.0 over 0.4s)
		rig.addExpressionKeyframe( 0.0, 'NEUTRAL', 0 );
		rig.addExpressionKeyframe( 1.0, 'SURPRISED', 0.4 );

		const sBefore = rig.evaluate( 0.5 );
		const sMid = rig.evaluate( 1.2 );
		const sAfter = rig.evaluate( 1.5 );

		assertClose( sBefore.mouthOpen, FACE_2D_EXPRESSIONS.NEUTRAL.mouthOpen, 1e-6 );
		assertClose( sAfter.mouthOpen, FACE_2D_EXPRESSIONS.SURPRISED.mouthOpen, 1e-6 );
		assert.ok(
			sMid.mouthOpen > sBefore.mouthOpen + 0.1 && sMid.mouthOpen < sAfter.mouthOpen - 0.1,
			`midpoint mouthOpen (${ sMid.mouthOpen }) must smoothly interpolate between NEUTRAL and SURPRISED`
		);

		rig.dispose();

	} );

	it( 'articulates all 15 visemes and integrates natively with LipSyncTrack and spoken text', () => {

		const rig = new Animated2DFaceRig( {
			style: 'PIXAR_VECTOR',
			width: 192,
			height: 192,
			autoBlink: false,
			autoSaccades: false
		} );

		const visemePixels = new Map();

		for ( const code of VISEMES ) {

			rig.setViseme( code, 1 );
			const res = rig.evaluate( 0 );
			assert.strictEqual( res.viseme, code );
			visemePixels.set( code, new Uint8Array( rig.surface.getPixelBuffer() ) );

		}

		assert.ok( countDifferentPixels( visemePixels.get( 'sil' ), visemePixels.get( 'aa' ) ) > 100 );
		assert.ok( countDifferentPixels( visemePixels.get( 'aa' ), visemePixels.get( 'ou' ) ) > 100 );
		assert.ok( countDifferentPixels( visemePixels.get( 'PP' ), visemePixels.get( 'oh' ) ) > 100 );

		// Clear manual override and bind a real Rusty3JS LipSyncTrack
		rig.setViseme( null );
		const track = new LipSyncTrack( {
			words: [
				{ word: 'hello', start: 0.2, end: 0.8 },
				{ word: 'world', start: 1.0, end: 1.7 }
			]
		} );
		rig.setLipSyncTrack( track );

		const sSilent0 = rig.evaluate( 0.0 );
		const sSpeech1 = rig.evaluate( 0.5 );
		const sSpeech2 = rig.evaluate( 1.35 );
		const sSilentEnd = rig.evaluate( 2.2 );

		assert.strictEqual( sSilent0.viseme, 'sil' );
		assert.strictEqual( sSilentEnd.viseme, 'sil' );
		assert.notStrictEqual( sSpeech1.viseme, 'sil' );
		assert.notStrictEqual( sSpeech2.viseme, 'sil' );
		assert.ok( sSpeech1.mouthOpen > 0.1, `expected open mouth during speech (got ${ sSpeech1.mouthOpen })` );

		// Convenience direct text speech helper
		rig.setVisemeSequence( 'amazing world' );
		const sText = rig.evaluate( 0.25 );
		assert.notStrictEqual( sText.viseme, 'sil' );
		assert.ok( sText.mouthOpen > 0.05 );

		rig.dispose();

	} );

	it( 'guarantees deterministic autoBlink, stepped-FPS caching, and bit-identical random-seek pixel buffers (t=1.2 -> 0.4 -> 1.2)', () => {

		const track = new LipSyncTrack( {
			words: [
				{ word: 'awesome', start: 0.2, end: 1.0 },
				{ word: 'cinema', start: 1.1, end: 1.9 }
			]
		} );

		const rig = new Animated2DFaceRig( {
			style: 'LEGO_MINIFIG',
			width: 192,
			height: 192,
			autoBlink: true,
			blinkInterval: 2.0,
			blinkDuration: 0.16,
			autoSaccades: true,
			seed: 4242,
			lipSyncTrack: track
		} );

		rig.addExpressionKeyframe( 0.0, 'NEUTRAL', 0 );
		rig.addExpressionKeyframe( 0.8, 'HAPPY', 0.3 );
		rig.addExpressionKeyframe( 1.5, 'EXCITED', 0.3 );

		// Scan 6s timeline to verify automatic blinks fire cleanly and return to 0 between blinks
		let maxBlink = 0;
		let minBlink = 1;

		for ( let i = 0; i <= 300; i ++ ) {

			const b = rig.evaluateAutoBlink( i * 0.02 );
			if ( b > maxBlink ) maxBlink = b;
			if ( b < minBlink ) minBlink = b;

		}

		assert.ok( maxBlink > 0.85, `autoBlink must reach near-closed peak (got ${ maxBlink })` );
		assert.strictEqual( minBlink, 0, 'autoBlink must rest at 0 between blinks' );

		// Pure-time seek invariance: t=1.2 -> t=0.4 -> t=1.2 gives bit-identical state & pixels
		const stateA = rig.evaluate( 1.2 );
		const pixelsA = new Uint8Array( rig.surface.getPixelBuffer() );

		const stateMid = rig.evaluate( 0.4 );
		assert.strictEqual( stateMid.time, 0.4 );
		assert.strictEqual( stateMid.expression, 'NEUTRAL' );
		const pixelsMid = new Uint8Array( rig.surface.getPixelBuffer() );
		assert.ok( countDifferentPixels( pixelsA, pixelsMid ) > 100 );

		const stateB = rig.evaluate( 1.2 );
		const pixelsB = new Uint8Array( rig.surface.getPixelBuffer() );

		assert.deepStrictEqual( stateB, stateA, 'state at t=1.2 must match bit-for-bit after backward seek' );
		assert.strictEqual( buffersEqual( pixelsA, pixelsB ), true, 'RGBA pixel buffer at t=1.2 must be bit-for-bit identical' );

		rig.dispose();

		// Stepped-FPS mode (12fps LEGO/Spider-Verse feel)
		const steppedRig = new Animated2DFaceRig( {
			style: 'LEGO_MINIFIG',
			width: 128,
			height: 128,
			stepFps: 12
		} );
		const f0 = steppedRig.evaluate( 0.01 );
		const f0Again = steppedRig.evaluate( 0.05 );
		const f1 = steppedRig.evaluate( 0.10 );
		assert.strictEqual( f0.frameIndex, 0 );
		assert.strictEqual( f0Again.frameIndex, 0 );
		assert.strictEqual( f1.frameIndex, 1 );
		assert.strictEqual( steppedRig.surface.drawCount, 2 );
		assert.strictEqual( steppedRig.surface.cacheHits, 1 );
		steppedRig.dispose();

	} );

	it( 'projects 3D world-space lookAtWorld targets into local 2D pupil gaze offsets', () => {

		const head = new Group();
		head.position.set( 1, 2, 0 );
		head.updateMatrixWorld( true );

		const rig = new Animated2DFaceRig( {
			style: 'PIXAR_VECTOR',
			width: 192,
			height: 192,
			autoBlink: false,
			autoSaccades: false
		} );

		// Straight ahead (+Z from head at (1, 2, 0))
		const gCenter = rig.lookAtWorld( new Vector3( 1, 2, 5 ), head );
		assertClose( gCenter.gazeX, 0, 1e-6 );
		assertClose( gCenter.gazeY, 0, 1e-6 );
		rig.evaluate( 0 );
		const pxCenter = new Uint8Array( rig.surface.getPixelBuffer() );

		// Target to head's +X and +Y
		const gRightUp = rig.lookAtWorld( new Vector3( 3.5, 3.8, 4 ), head );
		assert.ok( gRightUp.gazeX > 0.5, `expected positive gazeX, got ${ gRightUp.gazeX }` );
		assert.ok( gRightUp.gazeY > 0.4, `expected positive gazeY, got ${ gRightUp.gazeY }` );
		rig.evaluate( 0 );
		const pxRightUp = new Uint8Array( rig.surface.getPixelBuffer() );
		assert.ok( countDifferentPixels( pxCenter, pxRightUp ) > 50, 'pupil gaze movement must visibly shift rendered pixels' );

		// Target to head's -X and -Y
		const gLeftDown = rig.lookAtWorld( new Vector3( - 1.5, 0.2, 4 ), head );
		assert.ok( gLeftDown.gazeX < - 0.5, `expected negative gazeX, got ${ gLeftDown.gazeX }` );
		assert.ok( gLeftDown.gazeY < - 0.4, `expected negative gazeY, got ${ gLeftDown.gazeY }` );

		// Rotated head (+90 deg Y => local +Z points along world +X, local +X points along world -Z)
		head.rotation.y = Math.PI * 0.5;
		head.updateMatrixWorld( true );

		const gRotFront = rig.lookAtWorld( new Vector3( 6, 2, 0 ), head );
		assertClose( gRotFront.gazeX, 0, 1e-5 );
		assertClose( gRotFront.gazeY, 0, 1e-5 );

		const gRotRight = rig.lookAtWorld( new Vector3( 5, 2, - 2.5 ), head );
		assert.ok( gRotRight.gazeX > 0.5, `expected positive local gazeX after head rotation, got ${ gRotRight.gazeX }` );

		rig.dispose();

	} );

	it( 'attach2DFaceToCharacter auto-locates heads on bare meshes, custom rigs, and StylizedCharacterBuilder with hide3DFeatures', () => {

		// 1. Bare SphereGeometry head mesh
		const bareHead = new Mesh( new SphereGeometry( 0.16, 20, 16 ), new MeshStandardMaterial() );
		const bareRig = attach2DFaceToCharacter( bareHead, { style: 'MINIMAL_MOTION', width: 128, height: 128 } );
		assert.strictEqual( bareRig.headObject, bareHead );
		assert.strictEqual( bareRig.mesh.parent, bareHead );
		assert.ok( bareRig.surface.getAlphaCoverage() > 0.04 );
		bareRig.dispose();
		bareHead.geometry.dispose();
		bareHead.material.dispose();

		// 2. Custom { parts: { head } } rig with hide3DFeatures: true
		const customHead = new Group();
		customHead.name = 'Head';
		const cranium = new Mesh( new SphereGeometry( 0.15, 16, 12 ), new MeshStandardMaterial() );
		cranium.name = 'HeadMesh';
		const oldEyeL = new Mesh( new SphereGeometry( 0.02 ), new MeshStandardMaterial() );
		oldEyeL.name = 'eyeL';
		const oldMouth = new Mesh( new BoxGeometry( 0.05, 0.02, 0.02 ), new MeshStandardMaterial() );
		oldMouth.name = 'MouthMesh';
		customHead.add( cranium, oldEyeL, oldMouth );

		const customRig = attach2DFaceToCharacter( { parts: { head: customHead } }, {
			style: 'ROBOT_LED',
			width: 128,
			height: 128,
			hide3DFeatures: true
		} );

		assert.strictEqual( customRig.headObject, customHead );
		assert.strictEqual( customRig.mesh.parent, customHead );
		assert.strictEqual( cranium.visible, true, 'cranium mesh must remain visible' );
		assert.strictEqual( oldEyeL.visible, false, '3D eye must be hidden' );
		assert.strictEqual( oldMouth.visible, false, '3D mouth must be hidden' );
		assert.strictEqual( customRig.mesh.visible, true, 'attached 2D face patch must stay visible' );
		assert.strictEqual( customRig.mesh.material.emissiveMap, customRig.texture );

		customRig.dispose( { restore3DFeatures: true } );
		assert.strictEqual( oldEyeL.visible, true, 'dispose({ restore3DFeatures: true }) restores hidden 3D eye' );
		assert.strictEqual( oldMouth.visible, true );

		cranium.geometry.dispose();
		cranium.material.dispose();
		oldEyeL.geometry.dispose();
		oldEyeL.material.dispose();
		oldMouth.geometry.dispose();
		oldMouth.material.dispose();

		// 3. Full StylizedCharacterBuilder rig integration
		const charRig = buildStylizedCharacter( { archetype: 'PIXAR_HERO' } );
		const faceRig = attach2DFaceToCharacter( charRig, {
			style: 'PIXAR_VECTOR',
			width: 128,
			height: 128,
			hide3DFeatures: true
		} );

		assert.strictEqual( faceRig.headObject, charRig.bones.head );
		assert.strictEqual( faceRig.mesh.parent, charRig.bones.head );
		assert.ok( faceRig.hiddenFeatures.length >= 4, 'must hide existing 3D eyes/brows/mouth on stylized character' );

		const state = faceRig.evaluate( 0.25 );
		assert.strictEqual( state.expression, 'NEUTRAL' );
		assert.ok( faceRig.surface.getAlphaCoverage() > 0.04 );

		faceRig.dispose();
		charRig.dispose();

	} );

} );
