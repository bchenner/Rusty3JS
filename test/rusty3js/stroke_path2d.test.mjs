import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	Color,
	CubicBezierCurve,
	DoubleSide,
	EllipseCurve,
	Group,
	MeshBasicMaterial,
	QuadraticBezierCurve,
	SplineCurve,
	Vector2,
	Vector3
} from 'three';

import {
	ARROW_STYLES,
	LINE_CAPS,
	parseSVGPathData,
	StrokePath2D,
	createArrow2D,
	createSVGIcon2D
} from '../../examples/jsm/2d/StrokePath2D.js';

function assertClose( actual, expected, eps = 1e-4, msg = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ msg ? msg + ': ' : '' }expected ${ expected } (±${ eps }), got ${ actual }`
	);

}

function assertFiniteGeometry( geometry, label = 'geometry' ) {

	assert.ok( geometry, `${ label } must exist` );

	for ( const name of Object.keys( geometry.attributes ) ) {

		const attr = geometry.attributes[ name ];
		const arr = attr.array;

		for ( let i = 0; i < arr.length; i ++ ) {

			assert.ok( Number.isFinite( arr[ i ] ), `${ label }.attributes.${ name }[${ i }] must be finite, got ${ arr[ i ] }` );

		}

	}

	if ( geometry.index ) {

		const idx = geometry.index.array;
		const maxVert = geometry.attributes.position.count;

		for ( let i = 0; i < idx.length; i ++ ) {

			assert.ok( Number.isFinite( idx[ i ] ) && idx[ i ] >= 0 && idx[ i ] < maxVert, `${ label }.index[${ i }] out of bounds` );

		}

	}

	if ( geometry.boundingBox ) {

		for ( const v of [ geometry.boundingBox.min, geometry.boundingBox.max ] ) {

			assert.ok( Number.isFinite( v.x ) && Number.isFinite( v.y ) && Number.isFinite( v.z ), `${ label }.boundingBox must be finite` );

		}

	}

	if ( geometry.boundingSphere ) {

		const s = geometry.boundingSphere;
		assert.ok(
			Number.isFinite( s.center.x ) && Number.isFinite( s.center.y ) && Number.isFinite( s.center.z ) && Number.isFinite( s.radius ),
			`${ label }.boundingSphere must be finite`
		);

	}

}

function snapshotStrokeState( stroke ) {

	const rGeo = stroke.ribbonMesh.geometry;
	const state = {
		trimStart: stroke.trimStart,
		trimEnd: stroke.trimEnd,
		ribbonVisible: stroke.ribbonMesh.visible,
		ribbonDrawRange: { ...rGeo.drawRange },
		ribbonPos: Array.from( rGeo.attributes.position.array ),
		ribbonNorm: Array.from( rGeo.attributes.normal.array ),
		ribbonUV: Array.from( rGeo.attributes.uv.array ),
		ribbonIdx: Array.from( rGeo.index.array )
	};

	if ( stroke.capsMesh ) {

		const cGeo = stroke.capsMesh.geometry;
		state.capsVisible = stroke.capsMesh.visible;
		state.capsDrawRange = { ...cGeo.drawRange };
		state.capsPos = Array.from( cGeo.attributes.position.array );

	}

	if ( stroke.arrowEndMesh ) {

		state.arrowEnd = {
			visible: stroke.arrowEndMesh.visible,
			x: stroke.arrowEndMesh.position.x,
			y: stroke.arrowEndMesh.position.y,
			z: stroke.arrowEndMesh.position.z,
			rz: stroke.arrowEndMesh.rotation.z
		};

	}

	if ( stroke.arrowStartMesh ) {

		state.arrowStart = {
			visible: stroke.arrowStartMesh.visible,
			x: stroke.arrowStartMesh.position.x,
			y: stroke.arrowStartMesh.position.y,
			z: stroke.arrowStartMesh.position.z,
			rz: stroke.arrowStartMesh.rotation.z
		};

	}

	return state;

}

// ---------------------------------------------------------------------------
// 1. parseSVGPathData
// ---------------------------------------------------------------------------

describe( 'parseSVGPathData', () => {

	it( 'parses square M/H/V/Z with exact perimeter 400 and respects flipY, scale, and center', () => {

		const sq = parseSVGPathData( 'M 0 0 H 100 V 100 H 0 Z' );

		assert.strictEqual( sq.subpaths.length, 1 );
		assert.strictEqual( sq.subpaths[ 0 ].closed, true );
		assertClose( sq.subpaths[ 0 ].length, 400, 1e-6, 'subpath length' );
		assertClose( sq.totalLength, 400, 1e-6, 'total length' );

		// Default flipY=true converts SVG Y-down [0, 100] to Three.js Y-up [-100, 0]
		assertClose( sq.bounds.minX, 0, 1e-6 );
		assertClose( sq.bounds.maxX, 100, 1e-6 );
		assertClose( sq.bounds.minY, - 100, 1e-6 );
		assertClose( sq.bounds.maxY, 0, 1e-6 );
		assertClose( sq.bounds.width, 100, 1e-6 );
		assertClose( sq.bounds.height, 100, 1e-6 );

		// flipY=false retains raw SVG Y-down coordinates
		const raw = parseSVGPathData( 'M 0 0 H 100 V 100 H 0 Z', { flipY: false } );
		assertClose( raw.bounds.minY, 0, 1e-6 );
		assertClose( raw.bounds.maxY, 100, 1e-6 );

		// center=true + scale=2
		const centered = parseSVGPathData( 'M 0 0 H 100 V 100 H 0 Z', { center: true, scale: 2 } );
		assertClose( centered.totalLength, 800, 1e-6 );
		assertClose( centered.bounds.minX, - 100, 1e-6 );
		assertClose( centered.bounds.maxX, 100, 1e-6 );
		assertClose( centered.bounds.minY, - 100, 1e-6 );
		assertClose( centered.bounds.maxY, 100, 1e-6 );

	} );

	it( 'parses relative commands m/l/h/v/z, implicit lineto, compact signs, decimals, and exponents', () => {

		// Relative square with implicit lineto after m
		const rel = parseSVGPathData( 'm 10 20 100 0 v 100 h -100 z', { flipY: false } );
		assert.strictEqual( rel.subpaths.length, 1 );
		assert.strictEqual( rel.subpaths[ 0 ].closed, true );
		assertClose( rel.totalLength, 400, 1e-6 );
		assertClose( rel.bounds.minX, 10, 1e-6 );
		assertClose( rel.bounds.maxX, 110, 1e-6 );
		assertClose( rel.bounds.minY, 20, 1e-6 );
		assertClose( rel.bounds.maxY, 120, 1e-6 );

		// Compact concatenated numbers & scientific notation
		const compact = parseSVGPathData( 'M10-20L30.5.5l1e1-2e0', { flipY: false } );
		assert.strictEqual( compact.subpaths.length, 1 );
		const pts = compact.subpaths[ 0 ].points;
		assert.strictEqual( pts.length, 3 );
		assertClose( pts[ 0 ].x, 10, 1e-6 );
		assertClose( pts[ 0 ].y, - 20, 1e-6 );
		assertClose( pts[ 1 ].x, 30.5, 1e-6 );
		assertClose( pts[ 1 ].y, 0.5, 1e-6 );
		assertClose( pts[ 2 ].x, 40.5, 1e-6 );
		assertClose( pts[ 2 ].y, - 1.5, 1e-6 );

	} );

	it( 'parses cubic C/c and smooth cubic S/s with exact control-point reflection', () => {

		// Symmetric S-wave using C followed by S (absolute)
		const absCurve = parseSVGPathData( 'M 0 0 C 20 40 40 40 60 0 S 100 -40 120 0', { flipY: false, curveSegments: 32 } );
		// Equivalent using relative c followed by s
		const relCurve = parseSVGPathData( 'm 0 0 c 20 40 40 40 60 0 s 40 -40 60 0', { flipY: false, curveSegments: 32 } );

		assert.strictEqual( absCurve.subpaths[ 0 ].points.length, relCurve.subpaths[ 0 ].points.length );
		assertClose( absCurve.totalLength, relCurve.totalLength, 1e-6 );

		const pts = absCurve.subpaths[ 0 ].points;
		// Endpoint must be exact (120, 0)
		assertClose( pts[ pts.length - 1 ].x, 120, 1e-6 );
		assertClose( pts[ pts.length - 1 ].y, 0, 1e-6 );
		// Reflected smooth cubic creates antisymmetric wave: maxY === -minY
		assertClose( absCurve.bounds.maxY, - absCurve.bounds.minY, 1e-4 );
		assert.ok( absCurve.bounds.maxY > 25, 'cubic peak must rise above chord' );

		// Standalone S (not preceded by C/S) uses current point as first control point
		const soloS = parseSVGPathData( 'M 0 0 S 50 50 100 0', { flipY: false, curveSegments: 16 } );
		const equivC = parseSVGPathData( 'M 0 0 C 0 0 50 50 100 0', { flipY: false, curveSegments: 16 } );
		assertClose( soloS.totalLength, equivC.totalLength, 1e-6 );

	} );

	it( 'parses quadratic Q/q and smooth quadratic T/t with exact control-point reflection', () => {

		const absQuad = parseSVGPathData( 'M 0 0 Q 25 50 50 0 T 100 0', { flipY: false, curveSegments: 32 } );
		const relQuad = parseSVGPathData( 'm 0 0 q 25 50 50 0 t 50 0', { flipY: false, curveSegments: 32 } );

		assertClose( absQuad.totalLength, relQuad.totalLength, 1e-6 );
		// First arch apex is at y = +25 (0.5 * 50), second reflected arch apex is at y = -25
		assertClose( absQuad.bounds.maxY, 25, 1e-3 );
		assertClose( absQuad.bounds.minY, - 25, 1e-3 );

		// Standalone T without prior Q/T degenerates to a straight line
		const soloT = parseSVGPathData( 'M 0 0 T 100 0', { flipY: false, curveSegments: 16 } );
		assertClose( soloT.totalLength, 100, 1e-5 );

	} );

	it( 'parses W3C elliptical arcs A/a with exact circle arc length, compact flags, rotation, and radius scaling', () => {

		// Semicircle of radius 50: exact arc length = pi * 50
		const semi = parseSVGPathData( 'M 0 50 A 50 50 0 0 1 100 50', { curveSegments: 32, flipY: true } );
		assertClose( semi.totalLength, Math.PI * 50, 0.05, 'semicircle arc length' );

		// With flipY=true, SVG Y-down (50, 0) top of semicircle maps to y=0 while endpoints are at y=-50
		assertClose( semi.bounds.minX, 0, 1e-5 );
		assertClose( semi.bounds.maxX, 100, 1e-5 );
		assertClose( semi.bounds.minY, - 50, 1e-5 );
		assertClose( semi.bounds.maxY, 0, 1e-3 );

		// Full circle via two relative arcs with unseparated compact binary flags (10100 -> 1, 0, 100)
		const fullCircle = parseSVGPathData( 'M 0 50 a50 50 0 10100 0 50 50 0 10-100 0', { curveSegments: 32 } );
		assertClose( fullCircle.totalLength, 2 * Math.PI * 50, 0.1, 'full circle circumference' );

		// Small arc + large arc on same chord sum to full circumference 2*pi*R
		const smallArc = parseSVGPathData( 'M 0 0 A 100 100 0 0 1 100 0', { curveSegments: 32 } );
		const largeArc = parseSVGPathData( 'M 0 0 A 100 100 0 1 1 100 0', { curveSegments: 32 } );
		assertClose( smallArc.totalLength + largeArc.totalLength, 2 * Math.PI * 100, 0.25, 'small + large arc sum' );
		assert.ok( largeArc.totalLength > smallArc.totalLength * 3, 'large arc must be substantially longer than small arc' );

		// Rotated elliptical arc & radii too small (auto-scaled per W3C F.6.6)
		const rotated = parseSVGPathData( 'M 0 0 A 10 5 45 0 1 100 0', { curveSegments: 24, flipY: false } );
		const rPts = rotated.subpaths[ 0 ].points;
		assertClose( rPts[ 0 ].x, 0, 1e-6 );
		assertClose( rPts[ 0 ].y, 0, 1e-6 );
		assertClose( rPts[ rPts.length - 1 ].x, 100, 1e-6 );
		assertClose( rPts[ rPts.length - 1 ].y, 0, 1e-6 );
		assert.ok( rotated.totalLength > 100, 'scaled elliptical arc must curve beyond straight chord' );

		// Zero radius falls back to straight line per W3C F.6.2
		const degArc = parseSVGPathData( 'M 0 0 A 0 50 0 0 1 80 60', { flipY: false } );
		assertClose( degArc.totalLength, 100, 1e-6 );

	} );

	it( 'handles multi-subpath SVG strings and empty strings gracefully', () => {

		const multi = parseSVGPathData( 'M 0 0 L 50 0 M 0 20 L 50 20' );
		assert.strictEqual( multi.subpaths.length, 2 );
		assertClose( multi.subpaths[ 0 ].length, 50, 1e-6 );
		assertClose( multi.subpaths[ 1 ].length, 50, 1e-6 );
		assertClose( multi.totalLength, 100, 1e-6 );

		// Continuation command immediately after Z starts a new subpath at the previous subpath's start point
		const afterZ = parseSVGPathData( 'M 10 20 L 60 20 Z L 10 70', { flipY: false } );
		assert.strictEqual( afterZ.subpaths.length, 2 );
		assert.strictEqual( afterZ.subpaths[ 0 ].closed, true );
		assert.strictEqual( afterZ.subpaths[ 1 ].closed, false );
		assertClose( afterZ.subpaths[ 1 ].points[ 0 ].x, 10, 1e-6 );
		assertClose( afterZ.subpaths[ 1 ].points[ 0 ].y, 20, 1e-6 );
		assertClose( afterZ.subpaths[ 1 ].length, 50, 1e-6 );

		const empty = parseSVGPathData( '' );
		assert.strictEqual( empty.subpaths.length, 0 );
		assert.strictEqual( empty.totalLength, 0 );
		assert.deepStrictEqual( empty.bounds, { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 } );

	} );

} );

// ---------------------------------------------------------------------------
// 2. StrokePath2D
// ---------------------------------------------------------------------------

describe( 'StrokePath2D', () => {

	it( 'builds valid finite non-NaN ribbon and cap geometry with proper MeshBasicMaterial settings', () => {

		const stroke = new StrokePath2D( 'M 0 0 L 100 0 L 100 100', {
			strokeWidth: 8,
			color: 0x38bdf8,
			opacity: 0.85,
			lineCap: LINE_CAPS.ROUND
		} );

		assert.ok( stroke instanceof Group );
		assert.strictEqual( stroke.isStrokePath2D, true );
		assert.ok( stroke.material instanceof MeshBasicMaterial );
		assert.strictEqual( stroke.material.side, DoubleSide );
		assert.strictEqual( stroke.material.transparent, true );
		assert.strictEqual( stroke.material.depthWrite, false );
		assertClose( stroke.material.opacity, 0.85, 1e-6 );

		assert.ok( stroke.ribbonMesh.visible );
		assert.ok( stroke.ribbonMesh.geometry.drawRange.count > 0 );
		assertFiniteGeometry( stroke.ribbonMesh.geometry, 'ribbonMesh' );

		assert.ok( stroke.capsMesh && stroke.capsMesh.visible );
		assert.ok( stroke.capsMesh.geometry.drawRange.count > 0 );
		assertFiniteGeometry( stroke.capsMesh.geometry, 'capsMesh' );

		stroke.dispose();

	} );

	it( 'accepts point arrays ([x,y], {x,y}, Vector2, Vector3) and Three.js Curves', () => {

		const fromTuples = new StrokePath2D( [[ 0, 0 ], [ 50, 0 ], [ 100, 0 ]] );
		assertClose( fromTuples.totalLength, 100, 1e-6 );
		assertFiniteGeometry( fromTuples.ribbonMesh.geometry );

		const fromObjects = new StrokePath2D( [ { x: 0, y: 0 }, new Vector2( 30, 40 ), new Vector3( 30, 90, 5 ) ] );
		assertClose( fromObjects.totalLength, 100, 1e-6 );
		assertFiniteGeometry( fromObjects.ribbonMesh.geometry );

		const cubic = new StrokePath2D( new CubicBezierCurve(
			new Vector2( 0, 0 ),
			new Vector2( 30, 80 ),
			new Vector2( 70, - 80 ),
			new Vector2( 100, 0 )
		) );
		assert.ok( cubic.totalLength > 100 );
		assertFiniteGeometry( cubic.ribbonMesh.geometry );

		const quad = new StrokePath2D( new QuadraticBezierCurve(
			new Vector2( 0, 0 ),
			new Vector2( 50, 60 ),
			new Vector2( 100, 0 )
		) );
		assert.ok( quad.totalLength > 100 );
		assertFiniteGeometry( quad.ribbonMesh.geometry );

		const spline = new StrokePath2D( new SplineCurve( [
			new Vector2( 0, 0 ),
			new Vector2( 40, 30 ),
			new Vector2( 80, - 20 ),
			new Vector2( 120, 10 )
		] ) );
		assert.ok( spline.totalLength > 120 );
		assertFiniteGeometry( spline.ribbonMesh.geometry );

		const ellipse = new StrokePath2D( new EllipseCurve( 0, 0, 50, 50, 0, Math.PI, false, 0 ), { curveSegments: 48 } );
		assertClose( ellipse.totalLength, Math.PI * 50, 0.1 );
		assertFiniteGeometry( ellipse.ribbonMesh.geometry );

		fromTuples.dispose();
		fromObjects.dispose();
		cubic.dispose();
		quad.dispose();
		spline.dispose();
		ellipse.dispose();

	} );

	it( 'getPointAndTangentAt(0.5) returns exact midpoint and unit tangent, and setTrim(0, 0.5) aligns arrowEndMesh exactly', () => {

		// Diagonal line from (0, 0) to (60, 80): length 100, unit tangent (0.6, 0.8)
		const diag = new StrokePath2D( [[ 0, 0 ], [ 60, 80 ]], {
			strokeWidth: 6,
			arrowStart: true,
			arrowEnd: true,
			arrowStyle: ARROW_STYLES.TRIANGLE
		} );

		const mid = diag.getPointAndTangentAt( 0.5 );
		assertClose( mid.x, 30, 1e-6, 'mid.x' );
		assertClose( mid.y, 40, 1e-6, 'mid.y' );
		assertClose( mid.tx, 0.6, 1e-6, 'mid.tx' );
		assertClose( mid.ty, 0.8, 1e-6, 'mid.ty' );
		assertClose( Math.hypot( mid.tx, mid.ty ), 1.0, 1e-6, 'unit tangent' );
		assertClose( mid.angle, Math.atan2( 0.8, 0.6 ), 1e-6, 'mid.angle' );

		diag.setTrim( 0, 0.5 );
		assert.ok( diag.arrowEndMesh.visible );
		assertClose( diag.arrowEndMesh.position.x, mid.x, 1e-6, 'arrowEndMesh.x' );
		assertClose( diag.arrowEndMesh.position.y, mid.y, 1e-6, 'arrowEndMesh.y' );
		assertClose( diag.arrowEndMesh.rotation.z, mid.angle, 1e-6, 'arrowEndMesh.rotation.z' );

		assert.ok( diag.arrowStartMesh.visible );
		assertClose( diag.arrowStartMesh.position.x, 0, 1e-6 );
		assertClose( diag.arrowStartMesh.position.y, 0, 1e-6 );
		assertClose( diag.arrowStartMesh.rotation.z, mid.angle + Math.PI, 1e-6 );

		// Smooth semicircular arc: exact midpoint (0, 50) with horizontal unit tangent (-1, 0)
		const arc = new StrokePath2D( new EllipseCurve( 0, 0, 50, 50, 0, Math.PI, false, 0 ), {
			curveSegments: 32,
			arrowEnd: true
		} );
		const arcMid = arc.getPointAndTangentAt( 0.5 );
		assertClose( arcMid.x, 0, 1e-5, 'arc mid.x' );
		assertClose( arcMid.y, 50, 1e-5, 'arc mid.y' );
		assertClose( arcMid.tx, - 1, 1e-5, 'arc mid.tx' );
		assertClose( arcMid.ty, 0, 1e-5, 'arc mid.ty' );
		assertClose( Math.abs( arcMid.angle ), Math.PI, 1e-5, 'arc mid.angle' );

		arc.setTrim( 0, 0.5 );
		assertClose( arc.arrowEndMesh.position.x, arcMid.x, 1e-5 );
		assertClose( arc.arrowEndMesh.position.y, arcMid.y, 1e-5 );
		assertClose( arc.arrowEndMesh.rotation.z, arcMid.angle, 1e-5 );

		diag.dispose();
		arc.dispose();

	} );

	it( 'hides cleanly when setTrim(0.5, 0.5) or end <= start and restores cleanly on re-trim', () => {

		const stroke = new StrokePath2D( 'M 0 0 L 100 0', {
			arrowStart: true,
			arrowEnd: true,
			lineCap: LINE_CAPS.ROUND
		} );

		stroke.setTrim( 0.5, 0.5 );
		assert.strictEqual( stroke.ribbonMesh.visible, false );
		assert.strictEqual( stroke.ribbonMesh.geometry.drawRange.count, 0 );
		assert.strictEqual( stroke.capsMesh.visible, false );
		assert.strictEqual( stroke.arrowStartMesh.visible, false );
		assert.strictEqual( stroke.arrowEndMesh.visible, false );
		assertFiniteGeometry( stroke.ribbonMesh.geometry );

		// Inverted range also hides cleanly
		stroke.setTrim( 0.8, 0.2 );
		assert.strictEqual( stroke.ribbonMesh.visible, false );
		assert.strictEqual( stroke.arrowEndMesh.visible, false );

		// Restores visibly and clamps out-of-range inputs
		stroke.setTrim( - 0.5, 1.5 );
		assert.strictEqual( stroke.trimStart, 0 );
		assert.strictEqual( stroke.trimEnd, 1 );
		assert.strictEqual( stroke.ribbonMesh.visible, true );
		assert.strictEqual( stroke.arrowStartMesh.visible, true );
		assert.strictEqual( stroke.arrowEndMesh.visible, true );

		stroke.dispose();

	} );

	it( 'is bit-for-bit identical across arbitrary random-seek setTrim(0.75) -> setTrim(0.2) -> setTrim(0.75)', () => {

		const stroke = new StrokePath2D( 'M 0 0 C 40 80 80 -80 120 0 S 180 60 220 0', {
			strokeWidth: 7,
			arrowStart: true,
			arrowEnd: true,
			arrowStyle: ARROW_STYLES.CHEVRON,
			lineCap: LINE_CAPS.ROUND
		} );

		stroke.setTrim( 0.75 );
		const snapA = snapshotStrokeState( stroke );

		stroke.setTrim( 0.2 );
		const snapMid = snapshotStrokeState( stroke );
		assert.notDeepStrictEqual( snapA.ribbonPos, snapMid.ribbonPos );

		stroke.setTrim( 0.75 );
		const snapB = snapshotStrokeState( stroke );

		assert.deepStrictEqual( snapB, snapA );

		// Also verify 2-arg window seek determinism
		stroke.setTrim( 0.15, 0.82 );
		const winA = snapshotStrokeState( stroke );
		stroke.setTrim( 0.5, 0.5 );
		stroke.setTrim( 0.15, 0.82 );
		const winB = snapshotStrokeState( stroke );
		assert.deepStrictEqual( winB, winA );

		stroke.dispose();

	} );

	it( 'supports bevel fallback at sharp hairpin corners, all arrow styles, line caps, setColor, and setOpacity', () => {

		// Extreme sharp hairpin corner exceeding miterLimit -> bevel join without NaN or spike
		const hairpin = new StrokePath2D( [[ 0, 0 ], [ 100, 0 ], [ 0, 1 ]], {
			strokeWidth: 10,
			miterLimit: 2
		} );
		assertFiniteGeometry( hairpin.ribbonMesh.geometry, 'hairpin' );
		const box = hairpin.ribbonMesh.geometry.boundingBox;
		assert.ok( box.max.x < 120, `bevel fallback must prevent miter spike, max.x=${ box.max.x }` );

		// Exact 180-degree reversal
		const foldback = new StrokePath2D( [[ 0, 0 ], [ 100, 0 ], [ 0, 0 ]], { strokeWidth: 8 } );
		assertFiniteGeometry( foldback.ribbonMesh.geometry, 'foldback' );

		// Closed square miter join
		const closedSq = new StrokePath2D( 'M 0 0 H 100 V 100 H 0 Z', { strokeWidth: 10, lineCap: LINE_CAPS.ROUND } );
		assertFiniteGeometry( closedSq.ribbonMesh.geometry, 'closedSq' );
		assert.strictEqual( closedSq.capsMesh.visible, false, 'fully drawn closed loop has no open caps' );
		closedSq.setTrim( 0, 0.6 );
		assert.strictEqual( closedSq.capsMesh.visible, true, 'partially trimmed closed loop shows round caps' );

		// Square cap extends beyond butt cap by strokeWidth / 2 on each end
		const buttLine = new StrokePath2D( [[ 0, 0 ], [ 100, 0 ]], { strokeWidth: 10, lineCap: LINE_CAPS.BUTT } );
		const squareLine = new StrokePath2D( [[ 0, 0 ], [ 100, 0 ]], { strokeWidth: 10, lineCap: LINE_CAPS.SQUARE } );
		assert.strictEqual( buttLine.capsMesh, null );
		assert.strictEqual( squareLine.capsMesh, null );
		assertClose( buttLine.ribbonMesh.geometry.boundingBox.min.x, 0, 1e-5 );
		assertClose( buttLine.ribbonMesh.geometry.boundingBox.max.x, 100, 1e-5 );
		assertClose( squareLine.ribbonMesh.geometry.boundingBox.min.x, - 5, 1e-5 );
		assertClose( squareLine.ribbonMesh.geometry.boundingBox.max.x, 105, 1e-5 );

		// All arrowhead styles
		for ( const style of [ ARROW_STYLES.TRIANGLE, ARROW_STYLES.CHEVRON, ARROW_STYLES.DOT ] ) {

			const a = new StrokePath2D( [[ 0, 0 ], [ 80, 0 ]], {
				arrowStart: true,
				arrowEnd: true,
				arrowStyle: style,
				arrowSize: 20
			} );
			assertFiniteGeometry( a.arrowStartMesh.geometry, `arrowStart:${ style }` );
			assertFiniteGeometry( a.arrowEndMesh.geometry, `arrowEnd:${ style }` );
			a.dispose();

		}

		// setColor / setOpacity / idempotent dispose
		hairpin.setColor( '#ff5500' ).setOpacity( 0.4 );
		const expectedColor = new Color( '#ff5500' );
		assertClose( hairpin.material.color.r, expectedColor.r, 1e-5 );
		assertClose( hairpin.material.color.g, expectedColor.g, 1e-5 );
		assertClose( hairpin.material.color.b, expectedColor.b, 1e-5 );
		assertClose( hairpin.material.opacity, 0.4, 1e-6 );

		hairpin.dispose();
		hairpin.dispose();
		foldback.dispose();
		closedSq.dispose();
		buttLine.dispose();
		squareLine.dispose();

	} );

	it( 'handles multi-subpath boundaries and empty/degenerate paths gracefully', () => {

		const multi = new StrokePath2D( 'M 0 0 L 100 0 M 0 50 L 100 50', {
			flipY: true,
			arrowStart: true,
			arrowEnd: true
		} );

		// Trimming exclusively the second subpath [0.5, 1.0] places arrowStartMesh at (0, -50)
		multi.setTrim( 0.5, 1.0 );
		assertClose( multi.arrowStartMesh.position.x, 0, 1e-5 );
		assertClose( multi.arrowStartMesh.position.y, - 50, 1e-5 );
		assertClose( multi.arrowEndMesh.position.x, 100, 1e-5 );
		assertClose( multi.arrowEndMesh.position.y, - 50, 1e-5 );
		assertFiniteGeometry( multi.ribbonMesh.geometry, 'multiSubpath' );

		const empty = new StrokePath2D( '', { arrowEnd: true } );
		assert.strictEqual( empty.totalLength, 0 );
		assert.strictEqual( empty.ribbonMesh.visible, false );
		assert.strictEqual( empty.arrowEndMesh.visible, false );
		const fallback = empty.getPointAndTangentAt( 0.5 );
		assertClose( Math.hypot( fallback.tx, fallback.ty ), 1, 1e-6 );
		assertFiniteGeometry( empty.ribbonMesh.geometry, 'empty' );

		multi.dispose();
		empty.dispose();

	} );

} );

// ---------------------------------------------------------------------------
// 3. createArrow2D
// ---------------------------------------------------------------------------

describe( 'createArrow2D', () => {

	it( 'creates curved explainer arrow bowing above chord with curvature: 0.3 connecting from -> to', () => {

		const arrow = createArrow2D( [ 0, 0 ], [ 100, 0 ], {
			curvature: 0.3,
			strokeWidth: 5,
			color: 0x22c55e,
			arrowStyle: ARROW_STYLES.TRIANGLE
		} );

		assert.ok( arrow instanceof StrokePath2D );
		assert.strictEqual( arrow.arrowEnd, true );
		assert.strictEqual( arrow.arrowStart, false );
		assert.ok( arrow.arrowEndMesh && arrow.arrowEndMesh.visible );
		assert.strictEqual( arrow.arrowStartMesh, null );
		assertFiniteGeometry( arrow.ribbonMesh.geometry, 'curvedArrow' );

		const start = arrow.getPointAndTangentAt( 0 );
		const mid = arrow.getPointAndTangentAt( 0.5 );
		const end = arrow.getPointAndTangentAt( 1 );

		assertClose( start.x, 0, 1e-5, 'start.x' );
		assertClose( start.y, 0, 1e-5, 'start.y' );
		assertClose( end.x, 100, 1e-5, 'end.x' );
		assertClose( end.y, 0, 1e-5, 'end.y' );

		// Bows cleanly above the horizontal chord (y > 0) and is horizontal at apex
		assertClose( mid.x, 50, 1e-4, 'mid.x' );
		assertClose( mid.y, 15, 0.25, 'mid.y apex height' );
		assert.ok( mid.y > 10, 'curved arrow with positive curvature must bow above chord' );
		assertClose( mid.angle, 0, 1e-4, 'tangent horizontal at symmetric apex' );
		assert.ok( arrow.totalLength > 100, 'curved arrow length exceeds straight chord' );

		// Negative curvature bows below chord
		const negArrow = createArrow2D( [ 0, 0 ], [ 100, 0 ], { curvature: - 0.3 } );
		const negMid = negArrow.getPointAndTangentAt( 0.5 );
		assert.ok( negMid.y < - 10, 'negative curvature must bow below chord' );

		// Straight arrow (curvature: 0) with Vector2 / object endpoints & bidirectional arrows
		const straight = createArrow2D( new Vector2( 10, 20 ), { x: 110, y: 20 }, {
			trimEnd: 0.5,
			arrowStart: true,
			arrowStyle: ARROW_STYLES.CHEVRON
		} );
		assertClose( straight.totalLength, 100, 1e-6 );
		assertClose( straight.arrowStartMesh.position.x, 10, 1e-6 );
		assertClose( straight.arrowStartMesh.position.y, 20, 1e-6 );
		assertClose( straight.arrowEndMesh.position.x, 60, 1e-6 );
		assertClose( straight.arrowEndMesh.position.y, 20, 1e-6 );

		arrow.dispose();
		negArrow.dispose();
		straight.dispose();

	} );

} );

// ---------------------------------------------------------------------------
// 4. createSVGIcon2D
// ---------------------------------------------------------------------------

describe( 'createSVGIcon2D', () => {

	it( 'normalizes and centers multi-path SVG icons to target size, animates staggered setTrim, and disposes cleanly', () => {

		// Checkmark-in-box icon in raw 24x24 viewBox coordinates (offset at x:[10,34], y:[10,34])
		const icon = createSVGIcon2D( [
			{ d: 'M 10 10 H 34 V 34 H 10 Z', strokeColor: 0x38bdf8, strokeWidth: 5, fillColor: 0x0f172a },
			'M 15 22 L 20 27 L 29 17'
		], {
			size: 120,
			strokeWidth: 6,
			color: 0xffffff,
			stagger: 1.0
		} );

		assert.ok( icon instanceof Group );
		assert.strictEqual( icon.isSVGIcon2D, true );
		assert.strictEqual( icon.paths.length, 2 );
		assert.strictEqual( icon.fills.length, 1 );

		// Normalized bounds: max dimension === 120, centered at (0, 0)
		assertClose( icon.bounds.width, 120, 1e-5 );
		assertClose( icon.bounds.height, 120, 1e-5 );
		assertClose( icon.bounds.minX, - 60, 1e-5 );
		assertClose( icon.bounds.maxX, 60, 1e-5 );
		assertClose( icon.bounds.minY, - 60, 1e-5 );
		assertClose( icon.bounds.maxY, 60, 1e-5 );

		// Sequential stagger (stagger=1.0 across 2 paths):
		// Path 0 occupies [0, 0.5], Path 1 occupies [0.5, 1.0]
		icon.setTrim( 0, 0.25 );
		assertClose( icon.paths[ 0 ].trimEnd, 0.5, 1e-6 );
		assertClose( icon.paths[ 1 ].trimEnd, 0, 1e-6 );
		assert.strictEqual( icon.paths[ 0 ].ribbonMesh.visible, true );
		assert.strictEqual( icon.paths[ 1 ].ribbonMesh.visible, false );

		icon.setTrim( 0, 0.5 );
		assertClose( icon.paths[ 0 ].trimEnd, 1.0, 1e-6 );
		assertClose( icon.paths[ 1 ].trimEnd, 0, 1e-6 );

		icon.setTrim( 0, 0.75 );
		assertClose( icon.paths[ 0 ].trimEnd, 1.0, 1e-6 );
		assertClose( icon.paths[ 1 ].trimEnd, 0.5, 1e-6 );
		assert.strictEqual( icon.paths[ 1 ].ribbonMesh.visible, true );

		// Random-seek determinism on staggered icon
		const snapPath1A = snapshotStrokeState( icon.paths[ 1 ] );
		icon.setTrim( 0, 0 );
		assert.strictEqual( icon.fills[ 0 ].visible, false );
		icon.setTrim( 0, 0.75 );
		const snapPath1B = snapshotStrokeState( icon.paths[ 1 ] );
		assert.deepStrictEqual( snapPath1B, snapPath1A );
		assert.strictEqual( icon.fills[ 0 ].visible, true );

		// Unison mode (stagger=0)
		const unison = createSVGIcon2D( [
			'M 0 0 L 20 0',
			'M 0 10 L 20 10',
			'M 0 20 L 20 20'
		], { size: 100, stagger: 0 } );

		unison.setTrim( 0, 0.4 );
		for ( const p of unison.paths ) {

			assertClose( p.trimStart, 0, 1e-6 );
			assertClose( p.trimEnd, 0.4, 1e-6 );
			assertFiniteGeometry( p.ribbonMesh.geometry );

		}

		// Color, opacity, and idempotent dispose
		icon.setColor( 0xffaa00 ).setOpacity( 0.6 );
		assertClose( icon.paths[ 0 ].material.opacity, 0.6, 1e-6 );
		assertClose( icon.paths[ 1 ].material.opacity, 0.6, 1e-6 );
		assertClose( icon.fills[ 0 ].material.opacity, 0.6, 1e-6 );

		icon.dispose();
		icon.dispose();
		unison.dispose();

	} );

	it( 'preserves aspect ratio on rectangular icons and supports partial overlap stagger', () => {

		// 200x100 wide rectangle normalized into size=80 -> 80x40 centered at (0, 0)
		const wide = createSVGIcon2D( [
			'M 0 0 H 200 V 100 H 0 Z',
			'M 20 50 H 180',
			'M 100 10 V 90'
		], {
			size: 80,
			stagger: 0.5
		} );

		assertClose( wide.bounds.width, 80, 1e-5 );
		assertClose( wide.bounds.height, 40, 1e-5 );
		assertClose( wide.bounds.minX, - 40, 1e-5 );
		assertClose( wide.bounds.maxX, 40, 1e-5 );
		assertClose( wide.bounds.minY, - 20, 1e-5 );
		assertClose( wide.bounds.maxY, 20, 1e-5 );

		// With N=3, stagger=0.5: span=0.5, step=0.25 -> windows [0,0.5], [0.25,0.75], [0.5,1.0]
		wide.setTrim( 0, 0.5 );
		assertClose( wide.paths[ 0 ].trimEnd, 1.0, 1e-6 );
		assertClose( wide.paths[ 1 ].trimEnd, 0.5, 1e-6 );
		assertClose( wide.paths[ 2 ].trimEnd, 0.0, 1e-6 );

		wide.dispose();

	} );

} );
