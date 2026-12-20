import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
	CatmullRomCurve3,
	Mesh,
	BoxGeometry,
	MeshBasicMaterial,
	PerspectiveCamera,
	Vector3
} from 'three';
import { FontLoader } from '../../examples/jsm/loaders/FontLoader.js';
import {
	TYPOGRAPHY_METAPHORS,
	TYPOGRAPHY_TRANSITIONS,
	METAPHOR_TEXT_MATERIALS,
	createMetaphorMaterial,
	MetaphorText3D,
	TypographyFlowRig
} from '../../examples/jsm/mograph/MetaphorTypography3D.js';

const FONT_HELV = path.resolve( 'examples/fonts/helvetiker_bold.typeface.json' );
const FONT_SERIF = path.resolve( 'examples/fonts/gentilis_bold.typeface.json' );

function loadLocalFont( filePath ) {

	const raw = JSON.parse( fs.readFileSync( filePath, 'utf8' ) );
	return new FontLoader().parse( raw );

}

describe( 'MetaphorTypography3D — Visual Metaphors & Text-Driven Transitions', () => {

	it( 'builds individual beveled 3D glyphs with both true FontLoader fonts and zero-asset fallback', () => {

		const font = loadLocalFont( FONT_HELV );
		const serif = loadLocalFont( FONT_SERIF );

		const tFont = new MetaphorText3D( 'OVER', { font, size: 1.5, depth: 0.4 } );
		assert.equal( tFont.glyphs.length, 4 );
		assert.ok( tFont.totalWidth > 3.0 );

		// Letter 'O' must detect a genuine hollow inner counter aperture!
		const gO = tFont.findGlyph( 'O' );
		assert.ok( gO && gO.char === 'O' );
		assert.ok( gO.aperture && gO.aperture.radius > 0.15, 'Expected open portal aperture inside O' );

		// Serif lowercase support
		const tSerif = new MetaphorText3D( 'Oh please,\nbe calm', { font: serif, size: 1.0 } );
		assert.equal( tSerif.glyphs.length, 15 ); // excludes whitespace/newline
		assert.ok( tSerif.totalHeight > 2.0 );

		// Zero-asset fallback (no font passed)
		const tFallback = new MetaphorText3D( 'PANIC!', { size: 1.4 } );
		assert.equal( tFallback.glyphs.length, 6 );
		const gP = tFallback.findGlyph( 'P' );
		assert.ok( gP && gP.aperture && gP.aperture.radius > 0.1 );

		tFont.dispose();
		tSerif.dispose();
		tFallback.dispose();

	} );

	it( 'evaluates all 10 visual metaphors deterministically and supports live MELT_BLEED vertex deformation + clean reset', () => {

		const font = loadLocalFont( FONT_HELV );
		const curve = new CatmullRomCurve3( [
			new Vector3( - 6, 0, 0 ),
			new Vector3( - 2, 2, - 3 ),
			new Vector3( 2, - 1, - 5 ),
			new Vector3( 6, 1, - 2 )
		] );

		const rig = new MetaphorText3D( 'BLEED', {
			font,
			size: 1.4,
			depth: 0.35,
			echoCount: 3,
			curve,
			materialPreset: 'CRIMSON_LIQUID'
		} );

		assert.equal( Object.keys( TYPOGRAPHY_METAPHORS ).length, 10 );
		assert.equal( Object.keys( TYPOGRAPHY_TRANSITIONS ).length, 5 );
		assert.equal( Object.keys( METAPHOR_TEXT_MATERIALS ).length, 6 );

		const beat = { beatKick: 0.8, downbeatKick: 0.5, bassOnset: 0.6 };

		// Run every metaphor cleanly
		for ( const key of Object.keys( TYPOGRAPHY_METAPHORS ) ) {

			rig.evaluate( 1.5, beat, { metaphor: key, progress: 0.75, drip: 0.9, hinge: 0.85 } );
			for ( const g of rig.glyphs ) {

				assert.ok( Number.isFinite( g.mesh.position.x ) );
				assert.ok( Number.isFinite( g.mesh.position.y ) );
				assert.ok( Number.isFinite( g.mesh.scale.y ) );

			}

		}

		// Verify MELT_BLEED genuinely elongates bottom vertices downward vs rest pose
		rig.evaluate( 2.0, beat, { metaphor: 'MELT_BLEED', drip: 1.0 } );
		const firstGeo = rig.glyphs[ 0 ].geometry;
		const posArr = firstGeo.attributes.position.array;
		const baseArr = firstGeo.userData.basePositions;
		let maxDrop = 0;
		for ( let v = 1; v < posArr.length; v += 3 ) {

			const drop = baseArr[ v ] - posArr[ v ];
			if ( drop > maxDrop ) maxDrop = drop;

		}

		assert.ok( maxDrop > 0.35, `Expected MELT_BLEED downward vertex elongation > 0.35, got ${ maxDrop }` );

		// Pure-time determinism check (forward -> different state -> jump back to identical timestamp!)
		const snap = Float32Array.from( posArr );
		rig.evaluate( 0.5, beat, { metaphor: 'STATIC' } );
		// Rest pose restored cleanly!
		assert.equal( firstGeo.userData.deformedDirty, false );
		assert.equal( posArr[ 1 ], baseArr[ 1 ] );

		rig.evaluate( 2.0, beat, { metaphor: 'MELT_BLEED', drip: 1.0 } );
		for ( let i = 0; i < snap.length; i ++ ) {

			assert.ok( Math.abs( posArr[ i ] - snap[ i ] ) < 1e-6 );

		}

		// Verify OVERTHINK_ECHO activates all 3 recursive echo rings
		rig.evaluate( 1.8, beat, { metaphor: 'OVERTHINK_ECHO', progress: 0.8 } );
		assert.equal( rig.echoRings.length, 3 );
		assert.ok( rig.echoRings.every( ( r ) => r.visible === true ) );

		// Verify CLIFF_BRIDGE pivots cleanly 90 degrees (-PI/2)
		rig.evaluate( 1.0, beat, { metaphor: 'CLIFF_BRIDGE', hinge: 1.0 } );
		assert.ok( Math.abs( rig.pivotGroup.rotation.x + Math.PI * 0.5 ) < 1e-6 );

		rig.dispose();

	} );

	it( 'computes Through-the-Letter portals, Stem Wipes, Word Morphs, Mirror Reflections & Camera Rails', () => {

		const font = loadLocalFont( FONT_HELV );
		const wordA = new MetaphorText3D( 'OVER', { font, size: 2.0, depth: 0.5 } );
		const wordB = new MetaphorText3D( 'FEARLESS', { font, size: 2.0, depth: 0.5 } );
		const mirrorA = new MetaphorText3D( 'OVER', { font, size: 2.0, depth: 0.5, material: createMetaphorMaterial( 'CRYSTAL_SERIF' ) } );

		wordA.position.set( 1.0, 3.0, - 8.0 );
		wordA.evaluate( 0.0, null, { metaphor: 'STATIC' } );

		// 1. Through-the-Letter Portal flight passes straight through 'O'
		const camPos = new Vector3();
		const camTgt = new Vector3();
		const startInfo = TypographyFlowRig.computeThroughLetterPortal( wordA, 'O', 0.0, camPos, camTgt );
		const startZ = camPos.z;
		const midInfo = TypographyFlowRig.computeThroughLetterPortal( wordA, 'O', 0.62, camPos, camTgt );
		const endInfo = TypographyFlowRig.computeThroughLetterPortal( wordA, 'O', 1.0, camPos, camTgt );
		assert.ok( startZ > midInfo.portalCenter.z, 'Camera starts in front of portal letter O' );
		assert.ok( camPos.z < midInfo.portalCenter.z, 'Camera exits cleanly behind portal letter O' );
		assert.ok( startInfo.sceneBlend === 0 && endInfo.sceneBlend === 1 );
		assert.ok( midInfo.apertureRadius > 0.2 );

		// 2. Architectural Stem Wipe crosses cleanly at progress = 0.5
		const cam = new PerspectiveCamera( 45, 16 / 9, 0.1, 100 );
		cam.position.set( 0, 2, 6 );
		cam.lookAt( 0, 2, - 5 );
		const bar = new Mesh( new BoxGeometry( 0.5, 4, 0.2 ), new MeshBasicMaterial() );
		const wBefore = TypographyFlowRig.computeStemWipe( bar, 0.25, cam );
		const wPeak = TypographyFlowRig.computeStemWipe( bar, 0.50, cam );
		const wAfter = TypographyFlowRig.computeStemWipe( bar, 0.80, cam );
		assert.equal( wBefore.cutCrossed, false );
		assert.equal( wPeak.cutCrossed, true );
		assert.ok( wPeak.coverage > 0.95 );
		assert.ok( wAfter.coverage < 0.2 );

		// 3. Word-to-word 3D swarm morph
		TypographyFlowRig.computeWordMorph( wordA, wordB, 0.15 );
		assert.ok( wordA.glyphs[ 0 ].mesh.visible );
		assert.equal( wordB.glyphs[ 0 ].mesh.visible, false );

		TypographyFlowRig.computeWordMorph( wordA, wordB, 0.95 );
		assert.equal( wordA.glyphs[ 0 ].mesh.visible, false );
		assert.ok( wordB.glyphs[ 0 ].mesh.visible );

		// 4. Real 3D Mirror Reflection Sync
		TypographyFlowRig.syncMirrorReflection( wordA, mirrorA, 0.0, 1.2 );
		assert.ok( Math.abs( mirrorA.position.y + 3.0 ) < 1e-5 );
		assert.ok( mirrorA.scale.y < 0 );

		// 5. Typography Camera Rail
		const railOutP = new Vector3();
		const railOutT = new Vector3();
		TypographyFlowRig.sampleCameraRail( [
			{ pos: new Vector3( 0, 2, 6 ), target: new Vector3( 0, 2, - 4 ) },
			{ pos: new Vector3( 3, 4, 0 ), target: new Vector3( 1, 3, - 10 ) },
			{ pos: new Vector3( - 2, 3, - 6 ), target: new Vector3( 0, 2, - 16 ) }
		], 0.5, railOutP, railOutT );
		assert.ok( Number.isFinite( railOutP.x ) && Number.isFinite( railOutT.z ) );

		wordA.dispose();
		wordB.dispose();
		mirrorA.dispose();
		bar.geometry.dispose();
		bar.material.dispose();

	} );

} );
