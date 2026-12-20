import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	BoxGeometry,
	Group,
	Mesh,
	MeshBasicMaterial,
	Vector3
} from 'three';

import {
	RichText2D,
	FlexContainer2D,
	FlowDiagram2D
} from '../../examples/jsm/2d/LayoutAndText2D.js';

import {
	PUPPET_2D_ARCHETYPES,
	solveIK2D,
	Puppet2D
} from '../../examples/jsm/2d/Puppet2D.js';

import { LipSyncTrack } from '../../examples/jsm/animation/LipSync.js';

function assertClose( actual, expected, eps = 1e-5, message = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, eps=${ eps }`
	);

}

function snapshotPuppet( puppet, evalResult ) {

	puppet.updateMatrixWorld( true );
	const partStates = {};
	const keys = Object.keys( puppet.parts );

	for ( let i = 0; i < keys.length; i ++ ) {

		const k = keys[ i ];
		const obj = puppet.parts[ k ];
		partStates[ k ] = {
			px: obj.position.x,
			py: obj.position.y,
			pz: obj.position.z,
			rz: obj.rotation.z,
			sx: obj.scale.x,
			sy: obj.scale.y,
			visible: obj.visible
		};

	}

	return {
		evalResult,
		parts: partStates,
		handL: [ puppet.ikTargets.handL.x, puppet.ikTargets.handL.y ],
		handR: [ puppet.ikTargets.handR.x, puppet.ikTargets.handR.y ],
		footL: [ puppet.ikTargets.footL.x, puppet.ikTargets.footL.y ],
		footR: [ puppet.ikTargets.footR.x, puppet.ikTargets.footR.y ]
	};

}

function snapshotFlowDiagram( diagram, evalResult ) {

	return {
		visibleNodes: evalResult.visibleNodes,
		completedEdges: evalResult.completedEdges,
		nodes: diagram.nodes.map( ( n ) => ( {
			id: n.id,
			visible: n.group.visible,
			sx: n.group.scale.x,
			sy: n.group.scale.y
		} ) ),
		edges: diagram.edges.map( ( e ) => ( {
			from: e.from,
			to: e.to,
			visible: e.arrow.visible,
			trimStart: e.arrow.trimStart,
			trimEnd: e.arrow.trimEnd,
			progress: e.progress
		} ) )
	};

}

// ===========================================================================
// Part A — RichText2D, FlexContainer2D, FlowDiagram2D
// ===========================================================================

describe( 'Rusty3JS 2D — RichText2D (Multi-Span Typography & Reveal)', () => {

	it( 'measures plain text deterministically in headless Node with positive geometry dimensions', () => {

		const rt = new RichText2D( 'Hello Rusty3JS 2D engine!', {
			fontSize: 40,
			maxWidth: 800,
			padding: 12
		} );

		assert.ok( rt instanceof Group );
		assert.equal( rt.isRichText2D, true );
		assert.ok( rt.measuredWidth > 24 );
		assert.ok( rt.measuredHeight > 24 );
		assert.equal( rt.totalWords, 4 );
		assert.equal( rt.totalChars, 'Hello Rusty3JS 2D engine!'.length );
		assert.equal( rt.lines.length, 1 );

		const size = rt.getSize();
		assert.equal( size.width, rt.measuredWidth );
		assert.equal( size.height, rt.measuredHeight );
		assert.deepEqual( rt.userData.size2D, size );

		// Backing PlaneGeometry matches measuredWidth x measuredHeight
		assertClose( rt.mesh.geometry.parameters.width, rt.measuredWidth, 1e-6 );
		assertClose( rt.mesh.geometry.parameters.height, rt.measuredHeight, 1e-6 );

		// Deterministic across identical instances
		const rt2 = new RichText2D( 'Hello Rusty3JS 2D engine!', {
			fontSize: 40,
			maxWidth: 800,
			padding: 12
		} );
		assert.deepEqual( rt2.getSize(), size );

		rt.dispose();
		rt2.dispose();

	} );

	it( 'wraps long text within maxWidth and respects explicit newline breaks', () => {

		const longCopy = 'Determinism and zero allocation math make studio motion graphics effortless to render offline.';
		const wide = new RichText2D( longCopy, { fontSize: 32, maxWidth: 2000, padding: 8 } );
		const narrow = new RichText2D( longCopy, { fontSize: 32, maxWidth: 280, padding: 8 } );

		assert.equal( wide.lines.length, 1 );
		assert.ok( narrow.lines.length >= 4, `Expected >= 4 wrapped lines, got ${ narrow.lines.length }` );
		assert.ok( narrow.measuredWidth <= 320 );
		assert.ok( narrow.measuredHeight > wide.measuredHeight * 3 );
		assert.equal( narrow.totalWords, wide.totalWords );

		// Explicit hard newline breaks
		const multiline = new RichText2D( 'Line One\nLine Two\nLine Three', { fontSize: 30, maxWidth: 900 } );
		assert.equal( multiline.lines.length, 3 );
		assert.equal( multiline.lines[ 0 ].text, 'Line One' );
		assert.equal( multiline.lines[ 1 ].text, 'Line Two' );
		assert.equal( multiline.lines[ 2 ].text, 'Line Three' );

		wide.dispose();
		narrow.dispose();
		multiline.dispose();

	} );

	it( 'supports inline styled spans with bold, italic, scale, color, and highlightBg pill padding', () => {

		const plain = new RichText2D( 'Ship fast explainers today', {
			fontSize: 36,
			maxWidth: 900,
			padding: 10
		} );

		const styled = new RichText2D( [
			{ text: 'Ship ' },
			{ text: 'fast', bold: true, color: '#0f172a', highlightBg: '#facc15', scale: 1.25 },
			{ text: ' explainers ', italic: true, color: '#38bdf8' },
			{ text: 'today', bold: true }
		], {
			fontSize: 36,
			maxWidth: 900,
			padding: 10
		} );

		assert.equal( styled.totalWords, 4 );
		assert.ok( styled.measuredWidth > plain.measuredWidth, 'Bold + scaled + highlight pill should widen line' );
		assert.ok( styled.measuredHeight > plain.measuredHeight, '1.25x span scale should increase line height' );

		// Check highlightBg metadata is preserved on wrapped line tokens
		const highlightedTokens = styled.lines[ 0 ].tokens.filter( ( t ) => t.highlightBg === '#facc15' );
		assert.equal( highlightedTokens.length, 1 );
		assert.equal( highlightedTokens[ 0 ].text, 'fast' );
		assert.equal( highlightedTokens[ 0 ].bold, true );

		// setContent dynamically re-measures and updates geometry
		styled.setContent( 'Short' );
		assert.equal( styled.totalWords, 1 );
		assert.ok( styled.measuredWidth < plain.measuredWidth );

		plain.dispose();
		styled.dispose();

	} );

	it( 'animates deterministic word-by-word and character-by-character typewriter reveal via setRevealProgress', () => {

		const rt = new RichText2D( 'One Two Three Four', { fontSize: 36, maxWidth: 600 } );

		rt.setRevealProgress( 0, 'word' );
		assert.equal( rt.visibleWords, 0 );
		assert.equal( rt.revealedText, '' );
		assert.equal( rt.mesh.visible, false );

		rt.setRevealProgress( 0.5, 'word' );
		assert.equal( rt.visibleWords, 2 );
		assert.equal( rt.revealedText, 'One Two' );
		assert.equal( rt.mesh.visible, true );

		rt.setRevealProgress( 0.75, 'word' );
		assert.equal( rt.visibleWords, 3 );
		assert.equal( rt.revealedText, 'One Two Three' );

		rt.setRevealProgress( 1.0, 'word' );
		assert.equal( rt.visibleWords, 4 );
		assert.equal( rt.revealedText, 'One Two Three Four' );

		// Character mode scrubs accurately forward and backward
		rt.setRevealProgress( 5 / 18, 'char' );
		assert.equal( rt.visibleChars, 5 );
		assert.equal( rt.revealedText, 'One T' );

		rt.setRevealProgress( 0, 'char' );
		assert.equal( rt.visibleChars, 0 );
		assert.equal( rt.mesh.visible, false );

		rt.setOpacity( 0.45 );
		assertClose( rt.mesh.material.opacity, 0.45, 1e-6 );

		rt.dispose();
		rt.dispose(); // Idempotent dispose

	} );

} );

describe( 'Rusty3JS 2D — FlexContainer2D (2D Flexbox HStack / VStack)', () => {

	function makeSizedBox( w, h ) {

		const g = new Group();
		g.userData.size2D = { width: w, height: h };
		return g;

	}

	it( 'computes exact horizontal row (HStack) layout with gap, padding, and alignItems', () => {

		const row = new FlexContainer2D( {
			direction: 'row',
			gap: 20,
			padding: 10,
			alignItems: 'center',
			justifyContent: 'center',
			zStep: 0.02
		} );

		const a = makeSizedBox( 100, 40 );
		const b = makeSizedBox( 60, 80 );
		const c = makeSizedBox( 40, 20 );

		row.addChild( a ).addChild( b ).addChild( c );
		const layout = row.computeLayout();

		// Total width = 10 + 100 + 20 + 60 + 20 + 40 + 10 = 260
		// Total height = 10 + 80 + 10 = 100
		assertClose( layout.width, 260, 1e-6 );
		assertClose( layout.height, 100, 1e-6 );
		assert.deepEqual( row.getSize(), { width: 260, height: 100 } );

		// Inner left = -130 + 10 = -120
		// a center = -120 + 50 = -70; b center = -120 + 100 + 20 + 30 = +30; c center = -120 + 180 + 20 + 20 = +100
		assertClose( a.position.x, - 70, 1e-6 );
		assertClose( b.position.x, 30, 1e-6 );
		assertClose( c.position.x, 100, 1e-6 );
		assertClose( a.position.y, 0, 1e-6 );
		assertClose( b.position.y, 0, 1e-6 );
		assertClose( c.position.y, 0, 1e-6 );

		// Monotonic Z step
		assertClose( a.position.z, 0.02, 1e-6 );
		assertClose( b.position.z, 0.04, 1e-6 );
		assertClose( c.position.z, 0.06, 1e-6 );

		// alignItems: 'start' aligns top edges to innerTop (+40)
		row.alignItems = 'start';
		row.computeLayout();
		assertClose( a.position.y, 40 - 20, 1e-6 );
		assertClose( b.position.y, 40 - 40, 1e-6 );
		assertClose( c.position.y, 40 - 10, 1e-6 );

		// alignItems: 'end' aligns bottom edges to innerBottom (-40)
		row.alignItems = 'end';
		row.computeLayout();
		assertClose( a.position.y, - 40 + 20, 1e-6 );
		assertClose( b.position.y, - 40 + 40, 1e-6 );
		assertClose( c.position.y, - 40 + 10, 1e-6 );

	} );

	it( 'computes exact vertical column (VStack) layout with object padding and space-between', () => {

		const col = new FlexContainer2D( {
			direction: 'column',
			gap: 10,
			padding: { top: 20, right: 15, bottom: 30, left: 25 },
			alignItems: 'start',
			justifyContent: 'space-between',
			width: 300,
			height: 400
		} );

		const topItem = makeSizedBox( 120, 50 );
		const midItem = makeSizedBox( 180, 60 );
		const botItem = makeSizedBox( 80, 40 );

		col.addChild( topItem ).addChild( midItem ).addChild( botItem );
		const res = col.computeLayout();

		assertClose( res.width, 300, 1e-6 );
		assertClose( res.height, 400, 1e-6 );

		// innerTop = +200 - 20 = +180, innerBottom = -200 + 30 = -170, innerH = 350
		// sumH = 50 + 60 + 40 = 150 -> space-between effectiveGap = (350 - 150) / 2 = 100
		assertClose( topItem.position.y, 180 - 25, 1e-6 ); // top edge pinned to +180
		assertClose( midItem.position.y, 180 - 50 - 100 - 30, 1e-6 ); // 0
		assertClose( botItem.position.y, - 170 + 20, 1e-6 ); // bottom edge pinned to -170

		// alignItems: 'start' -> left edges pinned to innerLeft = -150 + 25 = -125
		assertClose( res.itemRects[ 0 ].left, - 125, 1e-6 );
		assertClose( res.itemRects[ 1 ].left, - 125, 1e-6 );
		assertClose( res.itemRects[ 2 ].left, - 125, 1e-6 );

		// removeChild updates layout
		col.removeChild( midItem );
		const afterRemove = col.computeLayout();
		assert.equal( afterRemove.itemRects.length, 2 );
		assertClose( afterRemove.itemRects[ 0 ].top, 180, 1e-6 );
		assertClose( afterRemove.itemRects[ 1 ].bottom, - 170, 1e-6 );

	} );

	it( 'supports nested HStack inside VStack and auto-reads Box3, sizeOverride, and RichText2D.getSize()', () => {

		const hstack = new FlexContainer2D( { direction: 'row', gap: 16, padding: 8 } );
		const meshBox = new Mesh( new BoxGeometry( 80, 50, 2 ), new MeshBasicMaterial() );
		const overrideGroup = new Group();
		hstack.addChild( meshBox );
		hstack.addChild( overrideGroup, { width: 120, height: 60 } );

		const title = new RichText2D( 'Architecture Overview', { fontSize: 32, maxWidth: 600 } );
		const titleSize = title.getSize();

		const vstack = new FlexContainer2D( { direction: 'column', gap: 24, padding: 20 } );
		vstack.addChild( title );
		vstack.addChild( hstack );

		const layout = vstack.computeLayout();

		// Nested HStack auto-sized: width = 8 + 80 + 16 + 120 + 8 = 232, height = 8 + 60 + 8 = 76
		assertClose( hstack.measuredWidth, 232, 1e-6 );
		assertClose( hstack.measuredHeight, 76, 1e-6 );

		// Outer VStack auto-sized around title & hstack
		const expectedW = Math.max( titleSize.width, 232 ) + 40;
		const expectedH = titleSize.height + 24 + 76 + 40;
		assertClose( layout.width, expectedW, 1e-5 );
		assertClose( layout.height, expectedH, 1e-5 );

		// Title sits above HStack (+Y up)
		assert.ok( title.position.y > hstack.position.y );

		meshBox.geometry.dispose();
		meshBox.material.dispose();
		title.dispose();

	} );

	it( 'handles row justifyContent modes (start, center, end, space-between) and empty containers', () => {

		const empty = new FlexContainer2D( { padding: 12 } );
		const emptyLayout = empty.computeLayout();
		assertClose( emptyLayout.width, 24, 1e-6 );
		assertClose( emptyLayout.height, 24, 1e-6 );
		assert.equal( emptyLayout.itemRects.length, 0 );

		const row = new FlexContainer2D( {
			direction: 'row',
			gap: 10,
			padding: 20,
			width: 400,
			height: 100,
			justifyContent: 'start'
		} );

		const a = makeSizedBox( 60, 40 );
		const b = makeSizedBox( 80, 40 );
		row.addChild( a ).addChild( b );

		// innerLeft = -200 + 20 = -180, innerRight = +200 - 20 = +180 (innerW = 360)
		// justifyContent: 'start' -> a left at -180, b follows after gap 10
		let res = row.computeLayout();
		assertClose( res.itemRects[ 0 ].left, - 180, 1e-6 );
		assertClose( res.itemRects[ 1 ].left, - 180 + 60 + 10, 1e-6 );

		// justifyContent: 'end' -> b right pinned to +180
		row.justifyContent = 'end';
		res = row.computeLayout();
		assertClose( res.itemRects[ 1 ].right, 180, 1e-6 );
		assertClose( res.itemRects[ 0 ].right, 180 - 80 - 10, 1e-6 );

		// justifyContent: 'space-between' -> a left at -180, b right at +180
		row.justifyContent = 'space-between';
		res = row.computeLayout();
		assertClose( res.itemRects[ 0 ].left, - 180, 1e-6 );
		assertClose( res.itemRects[ 1 ].right, 180, 1e-6 );

	} );

} );

describe( 'Rusty3JS 2D — FlowDiagram2D (Perimeter Clipping, Spring Pop-In & Trim Arrows)', () => {

	it( 'clips edge anchor points accurately onto source and target box perimeters', () => {

		const diagram = new FlowDiagram2D( {
			nodes: [
				{ id: 'A', label: 'Ingest', sublabel: 'JSON / Audio', x: 0, y: 0, width: 200, height: 80, enterTime: 0.2 },
				{ id: 'B', label: 'Process', x: 400, y: 0, width: 200, height: 80, enterTime: 0.5 },
				{ id: 'C', label: 'Output', x: 400, y: - 240, width: 200, height: 80, enterTime: 0.8 },
				{ id: 'D', label: 'Diagonal', x: 300, y: 300, width: 200, height: 80, enterTime: 1.0 }
			],
			edges: [
				{ from: 'A', to: 'B', enterTime: 0.4, drawDuration: 0.5 },
				{ from: 'B', to: 'C', enterTime: 0.7, drawDuration: 0.4 },
				{ from: 'A', to: 'D', enterTime: 0.9, drawDuration: 0.5, curvature: 0.2 }
			]
		} );

		assert.ok( diagram instanceof Group );
		assert.equal( diagram.nodeMap.size, 4 );
		assert.deepEqual( diagram.nodeMap.get( 'A' ).userData.size2D, { width: 200, height: 80 } );
		assert.equal( diagram.edges.length, 3 );

		// Horizontal edge A(0,0,200x80) -> B(400,0,200x80): right edge of A is (100,0), left edge of B is (300,0)
		const eAB = diagram.edges[ 0 ];
		assertClose( eAB.start[ 0 ], 100, 1e-5 );
		assertClose( eAB.start[ 1 ], 0, 1e-5 );
		assertClose( eAB.end[ 0 ], 300, 1e-5 );
		assertClose( eAB.end[ 1 ], 0, 1e-5 );

		// Vertical edge B(400,0,200x80) -> C(400,-240,200x80): bottom edge of B is (400,-40), top edge of C is (400,-200)
		const eBC = diagram.edges[ 1 ];
		assertClose( eBC.start[ 0 ], 400, 1e-5 );
		assertClose( eBC.start[ 1 ], - 40, 1e-5 );
		assertClose( eBC.end[ 0 ], 400, 1e-5 );
		assertClose( eBC.end[ 1 ], - 200, 1e-5 );

		// Diagonal edge A(0,0,200x80) -> D(300,300,200x80): exits top edge of A at (40,40), enters bottom edge of D at (260,260)
		const eAD = diagram.edges[ 2 ];
		assertClose( eAD.start[ 0 ], 40, 1e-5 );
		assertClose( eAD.start[ 1 ], 40, 1e-5 );
		assertClose( eAD.end[ 0 ], 260, 1e-5 );
		assertClose( eAD.end[ 1 ], 260, 1e-5 );

		diagram.dispose();

	} );

	it( 'evaluates spring pop-in with overshoot, arrow setTrim draw-on, random-seek determinism, and clean dispose', () => {

		const diagram = new FlowDiagram2D( {
			nodes: [
				{ id: 'src', label: 'Source', x: - 200, y: 0, enterTime: 0.5 },
				{ id: 'dst', label: 'Target', x: 200, y: 0, enterTime: 1.0 }
			],
			edges: [
				{ from: 'src', to: 'dst', enterTime: 1.2, drawDuration: 0.6, curvature: 0.15 }
			]
		} );

		// Before any enterTime: everything hidden
		const r0 = diagram.evaluate( 0.1 );
		assert.equal( r0.visibleNodes, 0 );
		assert.equal( diagram.nodeMap.get( 'src' ).visible, false );
		assert.equal( diagram.edges[ 0 ].arrow.visible, false );
		assertClose( diagram.edges[ 0 ].arrow.trimEnd, 0, 1e-6 );

		// Sample across spring pop-in window for 'src' to verify underdamped overshoot > 1.0
		let peakScale = 0;

		for ( let dt = 0.02; dt <= 0.6; dt += 0.02 ) {

			diagram.evaluate( 0.5 + dt );
			const s = diagram.nodeMap.get( 'src' ).scale.x;
			if ( s > peakScale ) peakScale = s;

		}

		assert.ok( peakScale > 1.05, `Expected spring overshoot > 1.05, got ${ peakScale }` );

		// Mid-draw on edge at t = 1.5 (50% elapsed of 0.6s drawDuration)
		const rMid = diagram.evaluate( 1.5 );
		const edge = diagram.edges[ 0 ];
		assert.equal( rMid.visibleNodes, 2 );
		assert.equal( edge.arrow.visible, true );
		assertClose( edge.arrow.trimStart, 0, 1e-6 );
		assert.ok( edge.arrow.trimEnd > 0.3 && edge.arrow.trimEnd < 0.99 );

		// Settled state at t = 4.0
		const rEnd = diagram.evaluate( 4.0 );
		assert.equal( rEnd.completedEdges, 1 );
		assertClose( diagram.nodeMap.get( 'src' ).scale.x, 1, 1e-3 );
		assertClose( edge.arrow.trimEnd, 1, 1e-6 );

		// Bit-for-bit determinism across random forward/backward seeks
		const snapMidA = snapshotFlowDiagram( diagram, diagram.evaluate( 1.5 ) );
		diagram.evaluate( 0.0 );
		diagram.evaluate( 3.2 );
		diagram.evaluate( 0.68 );
		const snapMidB = snapshotFlowDiagram( diagram, diagram.evaluate( 1.5 ) );
		assert.deepEqual( snapMidA, snapMidB );

		diagram.dispose();
		diagram.dispose(); // Idempotent

	} );

} );

// ===========================================================================
// Part B — solveIK2D, PUPPET_2D_ARCHETYPES, Puppet2D
// ===========================================================================

describe( 'Rusty3JS 2D — solveIK2D (Analytical Two-Bone 2D IK)', () => {

	it( 'reaches arbitrary reachable targets across all quadrants within < 1e-6', () => {

		const cases = [
			[ 0, 0, 80, 60, 70, 60, 1 ],
			[ 0, 0, 80, 60, 70, 60, - 1 ],
			[ 25, - 40, - 55, 30, 80, 75, 1 ],
			[ - 10, 50, - 90, - 35, 95, 65, - 1 ],
			[ 100, 200, 150, 120, 60, 90, 1 ],
			[ 0, 0, 20, - 5, 50, 50, - 1 ]
		];

		for ( let i = 0; i < cases.length; i ++ ) {

			const [ rx, ry, tx, ty, l1, l2, bend ] = cases[ i ];
			const sol = solveIK2D( rx, ry, tx, ty, l1, l2, bend );

			const endErr = Math.hypot( sol.endX - tx, sol.endY - ty );
			assert.ok( endErr < 1e-6, `Case ${ i }: end error ${ endErr } exceeded 1e-6` );

			const seg1Len = Math.hypot( sol.elbowX - rx, sol.elbowY - ry );
			const seg2Len = Math.hypot( sol.endX - sol.elbowX, sol.endY - sol.elbowY );
			assertClose( seg1Len, l1, 1e-6, `Case ${ i } bone 1 length` );
			assertClose( seg2Len, l2, 1e-6, `Case ${ i } bone 2 length` );

			// Verify forward kinematics consistency from returned angles
			const fkElbowX = rx + l1 * Math.cos( sol.angle1 );
			const fkElbowY = ry + l1 * Math.sin( sol.angle1 );
			const fkEndX = fkElbowX + l2 * Math.cos( sol.angle1 + sol.angle2 );
			const fkEndY = fkElbowY + l2 * Math.sin( sol.angle1 + sol.angle2 );
			assertClose( fkElbowX, sol.elbowX, 1e-9 );
			assertClose( fkElbowY, sol.elbowY, 1e-9 );
			assertClose( fkEndX, sol.endX, 1e-9 );
			assertClose( fkEndY, sol.endY, 1e-9 );

		}

	} );

	it( 'obeys bendDir polarity flip while landing on the exact same end-effector position', () => {

		const pos = solveIK2D( 0, 0, 100, 0, 80, 80, 1 );
		const neg = solveIK2D( 0, 0, 100, 0, 80, 80, - 1 );

		assertClose( pos.endX, 100, 1e-9 );
		assertClose( pos.endY, 0, 1e-9 );
		assertClose( neg.endX, 100, 1e-9 );
		assertClose( neg.endY, 0, 1e-9 );

		// Elbows mirror strictly across the X axis
		assertClose( pos.elbowX, neg.elbowX, 1e-9 );
		assertClose( pos.elbowY, - neg.elbowY, 1e-9 );
		assert.ok( pos.elbowY > 0, 'bendDir = +1 should bend CCW (+Y)' );
		assert.ok( neg.elbowY < 0, 'bendDir = -1 should bend CW (-Y)' );

	} );

	it( 'clamps gracefully beyond maximum reach and inside minimum folded reach', () => {

		// Beyond maximum reach (dist = 500 > 60 + 40 = 100)
		const far = solveIK2D( 10, 20, 310, 420, 60, 40, 1 );
		const farDist = Math.hypot( far.endX - 10, far.endY - 20 );
		assertClose( farDist, 100, 1e-6 );
		assertClose( far.angle2, 0, 1e-9 );
		assertClose( far.endX, 10 + 100 * ( 300 / 500 ), 1e-6 );
		assertClose( far.endY, 20 + 100 * ( 400 / 500 ), 1e-6 );

		// Folded minimum reach with len1 > len2 (dist = 5 < |90 - 40| = 50)
		const folded1 = solveIK2D( 0, 0, 5, 0, 90, 40, 1 );
		assertClose( Math.hypot( folded1.endX, folded1.endY ), 50, 1e-6 );
		assertClose( folded1.endX, 50, 1e-6 );
		assertClose( folded1.endY, 0, 1e-6 );

		// Folded minimum reach with len1 < len2 (dist = 5 < |40 - 90| = 50)
		const folded2 = solveIK2D( 0, 0, 5, 0, 40, 90, - 1 );
		assertClose( Math.hypot( folded2.endX, folded2.endY ), 50, 1e-6 );
		assertClose( folded2.endX, 50, 1e-6 );
		assertClose( folded2.endY, 0, 1e-6 );

		// Zero-distance coincident target with equal bones
		const zero = solveIK2D( 12, - 8, 12, - 8, 50, 50, 1 );
		assertClose( zero.endX, 12, 1e-6 );
		assertClose( zero.endY, - 8, 1e-6 );

	} );

} );

describe( 'Rusty3JS 2D — Puppet2D & PUPPET_2D_ARCHETYPES', () => {

	it( 'exports deeply frozen PUPPET_2D_ARCHETYPES with all 3 flat-vector styles', () => {

		assert.ok( Object.isFrozen( PUPPET_2D_ARCHETYPES ) );
		assert.deepEqual(
			Object.keys( PUPPET_2D_ARCHETYPES ),
			[ 'EXPLAINER_MASCOT', 'KURZGESAGT_BIRD', 'FLAT_PRESENTER' ]
		);

		for ( const key of Object.keys( PUPPET_2D_ARCHETYPES ) ) {

			const spec = PUPPET_2D_ARCHETYPES[ key ];
			assert.equal( spec.id, key );
			assert.ok( Object.isFrozen( spec ) );
			assert.ok( Object.isFrozen( spec.proportions ) );
			assert.ok( Object.isFrozen( spec.palette ) );

		}

	} );

	it( 'builds all 3 archetypes with all required parts and strictly non-colliding monotonic Z layers', () => {

		const requiredParts = [
			'hips', 'torso', 'head',
			'eyeL', 'eyeR', 'lidL', 'lidR', 'mouth',
			'upperArmL', 'forearmL', 'upperArmR', 'forearmR',
			'thighL', 'shinL', 'thighR', 'shinR'
		];

		for ( const archetype of Object.keys( PUPPET_2D_ARCHETYPES ) ) {

			const puppet = new Puppet2D( { archetype, height: 360, zStep: 0.05 } );
			assert.ok( puppet instanceof Group );
			assert.equal( puppet.archetype, archetype );

			for ( const partName of requiredParts ) {

				assert.ok( puppet.parts[ partName ], `${ archetype } missing part "${ partName }"` );

			}

			assert.ok( puppet.ikTargets.handL && puppet.ikTargets.handR );
			assert.ok( puppet.ikTargets.footL && puppet.ikTargets.footR );

			puppet.updateMatrixWorld( true );

			// Every single mesh in the puppet must have a strictly unique world Z coordinate
			const meshZs = [];
			const tmpPos = new Vector3();

			puppet.traverse( ( obj ) => {

				if ( obj.isMesh ) {

					obj.getWorldPosition( tmpPos );
					meshZs.push( { name: obj.name, z: tmpPos.z } );

				}

			} );

			assert.ok( meshZs.length >= 16, `${ archetype } should have rich multi-layer cutout meshes` );

			meshZs.sort( ( a, b ) => a.z - b.z );

			for ( let i = 1; i < meshZs.length; i ++ ) {

				const dz = meshZs[ i ].z - meshZs[ i - 1 ].z;
				assert.ok(
					dz >= 0.049,
					`${ archetype }: Z collision between ${ meshZs[ i - 1 ].name } (${ meshZs[ i - 1 ].z }) and ${ meshZs[ i ].name } (${ meshZs[ i ].z })`
				);

			}

			// Verify canonical back-to-front anatomical ordering:
			// back arm < back leg < torso < front leg < head < eyes/lids/mouth < front arm
			const worldZ = ( obj ) => {

				obj.getWorldPosition( tmpPos );
				return tmpPos.z;

			};

			assert.ok( worldZ( puppet.parts.upperArmL ) < worldZ( puppet.parts.thighL ) );
			assert.ok( worldZ( puppet.parts.thighL ) < worldZ( puppet.parts.torso ) );
			assert.ok( worldZ( puppet.parts.torso ) < worldZ( puppet.parts.thighR ) );
			assert.ok( worldZ( puppet.parts.thighR ) < worldZ( puppet.parts.head ) );
			assert.ok( worldZ( puppet.parts.head ) < worldZ( puppet.parts.eyeL ) );
			assert.ok( worldZ( puppet.parts.eyeR ) < worldZ( puppet.parts.lidL ) );
			assert.ok( worldZ( puppet.parts.lidR ) < worldZ( puppet.parts.mouth ) );
			assert.ok( worldZ( puppet.parts.mouth ) < worldZ( puppet.parts.upperArmR ) );

			puppet.dispose();

		}

	} );

	it( 'places hands cleanly onto reachable IK targets even with tilted torso', () => {

		const puppet = new Puppet2D( { archetype: 'FLAT_PRESENTER', height: 400 } );

		// Slightly tilt torso and shift hips to ensure parent transform compensation is exact
		puppet.parts.hips.position.set( 12, 145, 0 );
		puppet.parts.torso.rotation.z = 0.15;

		const targetR = { x: 115, y: 265 };
		const targetL = { x: - 105, y: 240 };

		puppet.setHandTarget( 'right', targetR.x, targetR.y, - 1 );
		puppet.setHandTarget( 'left', targetL.x, targetL.y, 1 );
		puppet.updateMatrixWorld( true );

		const handRWorld = new Vector3();
		const handLWorld = new Vector3();
		puppet._endEffectors.handR.getWorldPosition( handRWorld );
		puppet._endEffectors.handL.getWorldPosition( handLWorld );

		assertClose( handRWorld.x, targetR.x, 1e-5, 'Right hand X' );
		assertClose( handRWorld.y, targetR.y, 1e-5, 'Right hand Y' );
		assertClose( handLWorld.x, targetL.x, 1e-5, 'Left hand X' );
		assertClose( handLWorld.y, targetL.y, 1e-5, 'Left hand Y' );

		puppet.dispose();

	} );

	it( 'evaluates expressions, blink, lip-sync, gestures, and bit-for-bit random-seek determinism', () => {

		const puppet = new Puppet2D( { archetype: 'KURZGESAGT_BIRD', height: 360, seed: 42 } );

		// Expressions update brows & eyes cleanly
		puppet.setExpression( 'surprised', 1 );
		assert.ok( puppet.parts.eyeL.scale.y > 1.1 );
		puppet.setExpression( 'focused', 1 );
		assert.ok( puppet.parts.eyeL.scale.y < 0.9 );
		puppet.setExpression( 'happy', 1 );
		puppet.setExpression( 'neutral', 1 );
		assertClose( puppet.parts.eyeL.scale.y, 1, 1e-6 );

		// Blink hides/reveals eyelids cleanly
		puppet.setBlink( 0 );
		assert.equal( puppet.parts.lidL.visible, false );
		puppet.setBlink( 0.85 );
		assert.equal( puppet.parts.lidL.visible, true );
		assertClose( puppet.parts.lidL.scale.y, 0.85, 1e-6 );

		// LipSyncTrack integration: speech open during active vowel word, closed during silence
		const track = new LipSyncTrack( {
			words: [
				{ word: 'awesome', start: 0.5, end: 1.1 },
				{ word: 'world', start: 1.6, end: 2.1 }
			]
		} );

		const rSilent = puppet.evaluate( 0.05, { gesture: 'idle', lipSyncTrack: track } );
		const rTalking = puppet.evaluate( 0.65, { gesture: 'present_right', lipSyncTrack: track } );
		const rAfter = puppet.evaluate( 3.0, { gesture: 'idle', lipSyncTrack: track } );

		assertClose( rSilent.jawOpen, 0, 1e-5 );
		assert.ok( rTalking.jawOpen > 0.25, `Expected talking jawOpen > 0.25, got ${ rTalking.jawOpen }` );
		assertClose( rAfter.jawOpen, 0, 1e-5 );

		// Present_right raises right hand to the right of torso; present_left mirrors to left
		puppet.evaluate( 1.25, { gesture: 'present_right' } );
		const presentRightX = puppet.ikTargets.handR.x;
		puppet.evaluate( 1.25, { gesture: 'present_left' } );
		const presentLeftX = puppet.ikTargets.handL.x;
		assert.ok( presentRightX > 100 );
		assert.ok( presentLeftX < - 100 );

		// Wave & walk gestures run cleanly and seek bit-for-bit deterministically
		const gestures = [ 'idle', 'wave', 'present_right', 'present_left', 'walk' ];

		for ( const gesture of gestures ) {

			const snapA = snapshotPuppet( puppet, puppet.evaluate( 1.73, { gesture, lipSyncTrack: track } ) );
			puppet.evaluate( 0.12, { gesture: 'walk', lipSyncTrack: track } );
			puppet.evaluate( 5.42, { gesture: 'wave' } );
			puppet.evaluate( 0.0, { gesture: 'idle' } );
			const snapB = snapshotPuppet( puppet, puppet.evaluate( 1.73, { gesture, lipSyncTrack: track } ) );
			assert.deepEqual( snapA, snapB, `Random-seek mismatch for gesture "${ gesture }"` );

		}

		puppet.dispose();
		puppet.dispose(); // Idempotent dispose

	} );

	it( 'triggers deterministic AutoBlink, supports direct applyLipSync and custom palettes, and composes inside FlexContainer2D', () => {

		const puppet = new Puppet2D( {
			archetype: 'EXPLAINER_MASCOT',
			height: 320,
			seed: 7,
			palette: { body: '#ec4899' }
		} );

		assert.equal( puppet.palette.body, '#ec4899' );

		// Scanning [0..8s] deterministically triggers at least one AutoBlink closure peak
		let maxBlink = 0;

		for ( let t = 0; t <= 8.0; t += 0.04 ) {

			const state = puppet.evaluate( t, { gesture: 'idle' } );
			if ( state.blink > maxBlink ) maxBlink = state.blink;

		}

		assert.ok( maxBlink > 0.5, `Expected deterministic AutoBlink peak > 0.5, got ${ maxBlink }` );

		// Direct applyLipSync with track and null reset
		const track = new LipSyncTrack( {
			words: [ { word: 'alpha', start: 0.2, end: 0.8 } ]
		} );
		const lipState = puppet.applyLipSync( track, 0.35 );
		assert.ok( lipState && lipState.jawOpen > 0.2 );
		assert.equal( puppet.applyLipSync( null, 0.35 ), null );

		// Puppet2D works cleanly as a child of FlexContainer2D via getSize()
		const stage = new FlexContainer2D( { direction: 'row', gap: 32 } );
		const caption = new RichText2D( 'Meet the Explainer Mascot!', { fontSize: 34, maxWidth: 420 } );
		stage.addChild( puppet ).addChild( caption );
		const layout = stage.computeLayout();

		assertClose( layout.width, puppet.getSize().width + 32 + caption.getSize().width, 1e-5 );
		assert.ok( puppet.position.x < caption.position.x );

		caption.dispose();
		puppet.dispose();

	} );

} );
