import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	BoxGeometry,
	BufferAttribute,
	BufferGeometry,
	Color,
	DataTexture,
	PerspectiveCamera,
	PlaneGeometry,
	SphereGeometry,
	Vector2,
	Vector3
} from 'three';
import { float, texture, uniform, vec3, vec4 } from 'three/tsl';

import {
	SSS_PROFILES,
	SeparableSSSNode,
	computeSeparableSSSKernel,
	separableSSS,
	StylizedToonLightingModel,
	StylizedToonNodeMaterial,
	stylizedRamp,
	createStylizedToonMaterial,
	halftoneShadow,
	crossHatchShadow,
	comicChromaticPrint,
	InkOutlineNode,
	inkOutline,
	computeCurvatureAttribute,
	curvatureWearNode
} from 'rusty3js/stylized';

/**
 * Creates a small dummy 2x2 RGBA DataTexture for TSL node instantiation tests.
 *
 * @return {DataTexture} Dummy texture.
 */
function createDummyTexture() {

	const data = new Uint8Array( 2 * 2 * 4 );
	const tex = new DataTexture( data, 2, 2 );
	tex.needsUpdate = true;

	return tex;

}

/**
 * Builds an open V-shaped folded mesh along Z with upward-facing triangle winding.
 * Positive `valleyY < wallY` yields a concave V-trough (`\_/`); `valleyY > wallY` yields a convex ridge (`/\`).
 *
 * @param {number} valleyY - Height along the center crease (`x = 0`).
 * @param {number} wallY - Height along the left/right edges (`x = ±1`).
 * @return {BufferGeometry} Folded V mesh geometry.
 */
function createFoldedVMesh( valleyY, wallY ) {

	const positions = new Float32Array( [
		// z = -1 row: left, center crease, right
		- 1, wallY, - 1,
		0, valleyY, - 1,
		1, wallY, - 1,
		// z = 0 row: left, center crease, right
		- 1, wallY, 0,
		0, valleyY, 0,
		1, wallY, 0,
		// z = +1 row: left, center crease, right
		- 1, wallY, 1,
		0, valleyY, 1,
		1, wallY, 1
	] );

	// Counter-clockwise winding viewed from +Y so face normals point upward (+Y)
	const indices = [
		// Back strip (z = -1 to 0)
		0, 3, 4,
		0, 4, 1,
		1, 4, 5,
		1, 5, 2,
		// Front strip (z = 0 to +1)
		3, 6, 7,
		3, 7, 4,
		4, 7, 8,
		4, 8, 5
	];

	const geometry = new BufferGeometry();
	geometry.setAttribute( 'position', new BufferAttribute( positions, 3 ) );
	geometry.setIndex( indices );
	geometry.computeVertexNormals();

	return geometry;

}

describe( 'Rusty3JS SeparableSSSNode & SSS_PROFILES', () => {

	it( 'exposes all 5 physically fitted 7-tap profiles with normalized RGB energy (~1.0)', () => {

		const expectedProfiles = [ 'SKIN', 'MARBLE', 'WAX', 'JADE', 'FOLIAGE' ];

		for ( const name of expectedProfiles ) {

			const profile = SSS_PROFILES[ name ];
			assert.ok( profile, `Missing SSS profile: ${ name }` );
			assert.equal( profile.name, name );
			assert.equal( profile.kernel.length, 7, `${ name } kernel must have 7 taps` );
			assert.equal( profile.kernel[ 3 ].offset, 0.0, `${ name } center tap offset must be 0` );

			let sumR = 0;
			let sumG = 0;
			let sumB = 0;

			for ( let i = 0; i < 7; i ++ ) {

				const tap = profile.kernel[ i ];
				const mirror = profile.kernel[ 6 - i ];

				assert.ok( Math.abs( tap.offset + mirror.offset ) < 1e-12, `${ name } tap ${ i } offset symmetry` );

				for ( let c = 0; c < 3; c ++ ) {

					assert.ok( tap.weight[ c ] >= 0 && Number.isFinite( tap.weight[ c ] ) );
					assert.ok( Math.abs( tap.weight[ c ] - mirror.weight[ c ] ) < 1e-12, `${ name } tap ${ i } weight symmetry` );

				}

				sumR += tap.weight[ 0 ];
				sumG += tap.weight[ 1 ];
				sumB += tap.weight[ 2 ];

			}

			assert.ok( Math.abs( sumR - 1.0 ) < 1e-6, `${ name } R channel sum expected 1.0, got ${ sumR }` );
			assert.ok( Math.abs( sumG - 1.0 ) < 1e-6, `${ name } G channel sum expected 1.0, got ${ sumG }` );
			assert.ok( Math.abs( sumB - 1.0 ) < 1e-6, `${ name } B channel sum expected 1.0, got ${ sumB }` );

		}

	} );

	it( 'preserves physical per-channel dispersion order across SKIN, JADE, and FOLIAGE', () => {

		// SKIN: red scatters farthest (largest outer taps, smallest center tap), blue narrowest
		const skinOuterR = SSS_PROFILES.SKIN.kernel[ 0 ].weight[ 0 ];
		const skinOuterG = SSS_PROFILES.SKIN.kernel[ 0 ].weight[ 1 ];
		const skinOuterB = SSS_PROFILES.SKIN.kernel[ 0 ].weight[ 2 ];
		assert.ok( skinOuterR > skinOuterG && skinOuterG > skinOuterB );
		assert.ok( SSS_PROFILES.SKIN.kernel[ 3 ].weight[ 2 ] > SSS_PROFILES.SKIN.kernel[ 3 ].weight[ 0 ] );

		// JADE: green scatters farthest, red narrowest
		const jadeOuterR = SSS_PROFILES.JADE.kernel[ 0 ].weight[ 0 ];
		const jadeOuterG = SSS_PROFILES.JADE.kernel[ 0 ].weight[ 1 ];
		const jadeOuterB = SSS_PROFILES.JADE.kernel[ 0 ].weight[ 2 ];
		assert.ok( jadeOuterG > jadeOuterB && jadeOuterB > jadeOuterR );

		// FOLIAGE: green scatters widest, blue tightly absorbed by chlorophyll
		const foliageOuterR = SSS_PROFILES.FOLIAGE.kernel[ 0 ].weight[ 0 ];
		const foliageOuterG = SSS_PROFILES.FOLIAGE.kernel[ 0 ].weight[ 1 ];
		const foliageOuterB = SSS_PROFILES.FOLIAGE.kernel[ 0 ].weight[ 2 ];
		assert.ok( foliageOuterG > foliageOuterR && foliageOuterR > foliageOuterB );

	} );

	it( 'computeSeparableSSSKernel builds normalized 7-tap custom kernels', () => {

		const kernel = computeSeparableSSSKernel( [ 0.9, 0.5, 0.25 ], [ 1.0, 0.8, 0.6 ] );
		assert.equal( kernel.length, 7 );

		const sums = [ 0, 0, 0 ];

		for ( const tap of kernel ) {

			sums[ 0 ] += tap.weight[ 0 ];
			sums[ 1 ] += tap.weight[ 1 ];
			sums[ 2 ] += tap.weight[ 2 ];

		}

		for ( let c = 0; c < 3; c ++ ) {

			assert.ok( Math.abs( sums[ c ] - 1.0 ) < 1e-6 );

		}

	} );

	it( 'instantiates SeparableSSSNode in two-pass and single-pass modes with live uniforms', () => {

		const colorTex = texture( createDummyTexture() );
		const depthTex = texture( createDummyTexture() );
		const maskTex = texture( createDummyTexture() );
		const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );

		// Two-pass default (H + V)
		const twoPassNode = separableSSS( colorTex, depthTex, {
			profile: 'SKIN',
			sssWidth: 0.02,
			followSurface: 1.2,
			strengthMaskNode: maskTex,
			subSampleSeed: 3,
			camera
		} );

		assert.ok( twoPassNode instanceof SeparableSSSNode );
		assert.equal( twoPassNode.isNode, true );
		assert.equal( twoPassNode.isSeparableSSSNode, true );
		assert.equal( twoPassNode.twoPass, true );
		assert.equal( twoPassNode.profile, SSS_PROFILES.SKIN );
		assert.equal( twoPassNode.sssWidth.value, 0.02 );
		assert.equal( twoPassNode.followSurface.value, 1.2 );
		assert.equal( twoPassNode.subSampleSeed.value, 3 );

		const builtTwoPass = twoPassNode.setup();
		assert.ok( builtTwoPass && builtTwoPass.isNode === true );
		twoPassNode.dispose();

		// Single-pass directional composition
		const singlePassNode = separableSSS( colorTex, depthTex, {
			profile: 'JADE',
			direction: new Vector2( 1, 0 ),
			strengthMaskNode: float( 0.75 )
		} );

		assert.equal( singlePassNode.twoPass, false );
		assert.equal( singlePassNode.profile, SSS_PROFILES.JADE );
		assert.equal( singlePassNode.directionNode.isNode, true );

		const builtSinglePass = singlePassNode.setup();
		assert.ok( builtSinglePass && builtSinglePass.isNode === true );
		singlePassNode.dispose();

	} );

} );

describe( 'Rusty3JS CurvatureMask', () => {

	it( 'marks BoxGeometry convex corners > 0.5 and cavity === 0 across split face vertices', () => {

		const box = new BoxGeometry( 1, 1, 1 );
		const attr = computeCurvatureAttribute( box );

		const curvAttr = box.getAttribute( 'aCurvature' );
		const cavAttr = box.getAttribute( 'aCavity' );

		assert.equal( attr, curvAttr );
		assert.equal( curvAttr.count, box.getAttribute( 'position' ).count );
		assert.equal( cavAttr.count, box.getAttribute( 'position' ).count );

		for ( let i = 0; i < curvAttr.count; i ++ ) {

			const curv = curvAttr.getX( i );
			const cav = cavAttr.getX( i );
			assert.ok( curv > 0.5, `Expected convex box corner > 0.5 at vertex ${ i }, got ${ curv }` );
			assert.ok( curv <= 1.0 );
			assert.equal( cav, 0.0 );

		}

	} );

	it( 'welds non-indexed BoxGeometry vertices seamlessly with identical convex curvature', () => {

		const nonIndexedBox = new BoxGeometry( 2, 2, 2 ).toNonIndexed();
		computeCurvatureAttribute( nonIndexedBox );

		const curvAttr = nonIndexedBox.getAttribute( 'aCurvature' );
		assert.equal( curvAttr.count, nonIndexedBox.getAttribute( 'position' ).count );

		for ( let i = 0; i < curvAttr.count; i ++ ) {

			assert.ok( curvAttr.getX( i ) > 0.6, `Expected non-indexed box corner > 0.6, got ${ curvAttr.getX( i ) }` );

		}

	} );

	it( 'computes flat PlaneGeometry curvature === 0.5 and cavity === 0', () => {

		const plane = new PlaneGeometry( 4, 4, 4, 4 );
		computeCurvatureAttribute( plane );

		const curvAttr = plane.getAttribute( 'aCurvature' );
		const cavAttr = plane.getAttribute( 'aCavity' );

		for ( let i = 0; i < curvAttr.count; i ++ ) {

			assert.ok( Math.abs( curvAttr.getX( i ) - 0.5 ) < 1e-5, `Expected flat plane 0.5, got ${ curvAttr.getX( i ) }` );
			assert.equal( cavAttr.getX( i ), 0.0 );

		}

	} );

	it( 'detects concave valley < 0.5 (with cavity > 0) on a V-trough mesh and convex ridge > 0.5 on inverted V', () => {

		// Concave V-trough: center crease at y = 0, walls at y = 1
		const trough = createFoldedVMesh( 0.0, 1.0 );
		computeCurvatureAttribute( trough );

		const troughCurv = trough.getAttribute( 'aCurvature' );
		const troughCav = trough.getAttribute( 'aCavity' );

		// Center valley vertices are indices 1, 4, 7 (x = 0, y = 0)
		for ( const idx of [ 1, 4, 7 ] ) {

			assert.ok( troughCurv.getX( idx ) < 0.45, `Expected concave valley < 0.45 at idx ${ idx }, got ${ troughCurv.getX( idx ) }` );
			assert.ok( troughCav.getX( idx ) > 0.1, `Expected cavity > 0.1 at idx ${ idx }, got ${ troughCav.getX( idx ) }` );

		}

		// Convex ridge: center ridge at y = 1, slopes down to y = 0
		const ridge = createFoldedVMesh( 1.0, 0.0 );
		computeCurvatureAttribute( ridge );

		const ridgeCurv = ridge.getAttribute( 'aCurvature' );
		const ridgeCav = ridge.getAttribute( 'aCavity' );

		for ( const idx of [ 1, 4, 7 ] ) {

			assert.ok( ridgeCurv.getX( idx ) > 0.55, `Expected convex ridge > 0.55 at idx ${ idx }, got ${ ridgeCurv.getX( idx ) }` );
			assert.equal( ridgeCav.getX( idx ), 0.0 );

		}

	} );

	it( 'is scale-invariant on spheres and creates valid curvatureWearNode TSL masks', () => {

		const smallSphere = new SphereGeometry( 1, 16, 12 );
		const largeSphere = new SphereGeometry( 10, 16, 12 );

		computeCurvatureAttribute( smallSphere );
		computeCurvatureAttribute( largeSphere );

		const cSmall = smallSphere.getAttribute( 'aCurvature' );
		const cLarge = largeSphere.getAttribute( 'aCurvature' );

		for ( let i = 0; i < cSmall.count; i ++ ) {

			assert.ok( cSmall.getX( i ) > 0.5 );
			assert.ok( Math.abs( cSmall.getX( i ) - cLarge.getX( i ) ) < 1e-4 );

		}

		const masks = curvatureWearNode( {
			noiseScale: 6.0,
			edgeThreshold: 0.3,
			cavityThreshold: 0.2,
			dustThreshold: 0.6
		} );

		assert.equal( masks.edgeWear.isNode, true );
		assert.equal( masks.cavityDirt.isNode, true );
		assert.equal( masks.topDust.isNode, true );
		assert.equal( masks.curvature.isNode, true );
		assert.equal( masks.uniforms.noiseScale.value, 6.0 );

	} );

	it( 'separates flat face centers (0.5) from convex corners (>0.8) on subdivided BoxGeometry, supports smoothing, and handles empty geometry', () => {

		const subBox = new BoxGeometry( 2, 2, 2, 4, 4, 4 );
		computeCurvatureAttribute( subBox );

		const pos = subBox.getAttribute( 'position' );
		const curv = subBox.getAttribute( 'aCurvature' );

		let centerFlatCount = 0;
		let cornerConvexCount = 0;

		for ( let i = 0; i < pos.count; i ++ ) {

			const ax = Math.abs( pos.getX( i ) );
			const ay = Math.abs( pos.getY( i ) );
			const az = Math.abs( pos.getZ( i ) );

			// Exact face center (2 rings from box edges): must be flat 0.5
			if ( ( ax > 0.99 && ay < 0.01 && az < 0.01 ) || ( ay > 0.99 && ax < 0.01 && az < 0.01 ) || ( az > 0.99 && ax < 0.01 && ay < 0.01 ) ) {

				assert.ok( Math.abs( curv.getX( i ) - 0.5 ) < 1e-5, `Expected flat face center 0.5, got ${ curv.getX( i ) }` );
				centerFlatCount ++;

			}

			// Exact corner: strongly convex
			if ( ax > 0.99 && ay > 0.99 && az > 0.99 ) {

				assert.ok( curv.getX( i ) > 0.8, `Expected convex corner > 0.8, got ${ curv.getX( i ) }` );
				cornerConvexCount ++;

			}

		}

		assert.equal( centerFlatCount, 6 );
		assert.equal( cornerConvexCount, 24 );

		// Smoothing diffuses curvature outward while keeping corners > face centers
		const smoothedBox = new BoxGeometry( 2, 2, 2, 6, 6, 6 );
		computeCurvatureAttribute( smoothedBox, { smoothingIterations: 1 } );
		const sPos = smoothedBox.getAttribute( 'position' );
		const sCurv = smoothedBox.getAttribute( 'aCurvature' );

		for ( let i = 0; i < sPos.count; i ++ ) {

			const ax = Math.abs( sPos.getX( i ) );
			const ay = Math.abs( sPos.getY( i ) );
			const az = Math.abs( sPos.getZ( i ) );

			if ( ( ax > 0.99 && ay < 0.01 && az < 0.01 ) || ( ay > 0.99 && ax < 0.01 && az < 0.01 ) || ( az > 0.99 && ax < 0.01 && ay < 0.01 ) ) {

				assert.ok( Math.abs( sCurv.getX( i ) - 0.5 ) < 1e-5 );

			}

		}

		// Empty geometry must not throw
		const empty = new BufferGeometry();
		const emptyAttr = computeCurvatureAttribute( empty );
		assert.equal( emptyAttr.count, 0 );
		assert.equal( empty.getAttribute( 'aCavity' ).count, 0 );

	} );

} );

describe( 'Rusty3JS Stylized Toon, Halftone/Hatch & Ink Outline TSL Nodes', () => {

	it( 'instantiates stylizedRamp and createStylizedToonMaterial with custom lighting model', () => {

		const rampNode = stylizedRamp( uniform( 0.5 ), {
			bands: 4,
			softness: 0.04,
			litColor: new Color( 0xfff8ee ),
			midColor: [ 0.7, 0.65, 0.72 ],
			shadowColor: new Vector3( 0.2, 0.22, 0.4 )
		} );
		assert.equal( rampNode.isNode, true );

		const material = createStylizedToonMaterial( {
			color: 0xe86a58,
			bands: 3,
			softness: 0.05,
			specularThreshold: 0.94,
			specularSoftness: 0.015,
			specularColor: 0xfff5e0,
			rimColor: 0xaad8ff,
			rimPower: 3.5,
			rimThreshold: 0.4
		} );

		assert.ok( material instanceof StylizedToonNodeMaterial );
		assert.equal( material.isMeshToonNodeMaterial, true );
		assert.equal( material.isStylizedToonNodeMaterial, true );
		assert.equal( material.lights, true );
		assert.equal( material.toonUniforms.bands.value, 3 );
		assert.equal( material.toonUniforms.specularThreshold.value, 0.94 );
		assert.equal( material.toonUniforms.rimPower.value, 3.5 );

		const model = material.setupLightingModel();
		assert.ok( model instanceof StylizedToonLightingModel );
		assert.equal( typeof model.direct, 'function' );
		assert.equal( typeof model.indirect, 'function' );

		material.dispose();

	} );

	it( 'instantiates halftoneShadow, crossHatchShadow, and comicChromaticPrint TSL nodes', () => {

		const colorTex = texture( createDummyTexture() );
		const depthTex = texture( createDummyTexture() );
		const luma = uniform( 0.35 );

		const halftone = halftoneShadow( colorTex, luma, {
			dotScale: 96,
			dotAngle: Math.PI / 6,
			shadowThreshold: 0.6,
			dotColor: 0x101228,
			dotIntensity: 0.9
		} );
		assert.equal( halftone.isNode, true );

		const halftoneUv = halftoneShadow( vec4( vec3( 0.5 ), 1.0 ), null, { space: 'uv' } );
		assert.equal( halftoneUv.isNode, true );

		const hatch = crossHatchShadow( colorTex, luma, {
			lineScale: 120,
			lineWidth: 0.16,
			inkColor: [ 0.05, 0.04, 0.08 ],
			intensity: 0.8
		} );
		assert.equal( hatch.isNode, true );

		const printCmyk = comicChromaticPrint( colorTex, depthTex, {
			focusDepth: 0.4,
			focusRange: 0.2,
			maxOffset: 0.005,
			mode: 'cmyk'
		} );
		assert.equal( printCmyk.isNode, true );

		const printRgb = comicChromaticPrint( colorTex, null, { mode: 'rgb' } );
		assert.equal( printRgb.isNode, true );

	} );

	it( 'instantiates InkOutlineNode with depth, normal, objectId, and organic wobble uniforms', () => {

		const colorTex = texture( createDummyTexture() );
		const depthTex = texture( createDummyTexture() );
		const normalTex = texture( createDummyTexture() );
		const objectIdTex = texture( createDummyTexture() );

		const outline = inkOutline( colorTex, depthTex, normalTex, {
			objectIdNode: objectIdTex,
			thickness: 2.0,
			minThickness: 0.75,
			maxThickness: 3.5,
			depthThreshold: 0.025,
			normalThreshold: 0.4,
			wobbleStrength: 0.8,
			wobbleScale: 45.0,
			inkColor: 0x0a0814,
			opacity: 0.95
		} );

		assert.ok( outline instanceof InkOutlineNode );
		assert.equal( outline.isNode, true );
		assert.equal( outline.isInkOutlineNode, true );
		assert.equal( outline.thickness.value, 2.0 );
		assert.equal( outline.minThickness.value, 0.75 );
		assert.equal( outline.maxThickness.value, 3.5 );
		assert.equal( outline.depthThreshold.value, 0.025 );
		assert.equal( outline.normalThreshold.value, 0.4 );
		assert.equal( outline.wobbleStrength.value, 0.8 );
		assert.equal( outline.wobbleScale.value, 45.0 );
		assert.equal( outline.opacity.value, 0.95 );

		const built = outline.setup();
		assert.ok( built && built.isNode === true );

		// Also verify depth-only / null-optional instantiation
		const depthOnly = inkOutline( colorTex, depthTex, null );
		assert.equal( depthOnly.normalNode, null );
		assert.equal( depthOnly.objectIdNode, null );
		assert.ok( depthOnly.setup().isNode === true );

	} );

} );
