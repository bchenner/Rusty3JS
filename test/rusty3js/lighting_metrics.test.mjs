import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	BoxGeometry,
	Group,
	Mesh,
	MeshStandardMaterial,
	Scene
} from 'three';

import {
	LIGHTING_TARGETS,
	evaluateLightingQuality,
	auditSceneAlbedos
} from '../../examples/jsm/cine/LightingMetrics.js';

const REC709_R = 0.2126;
const REC709_G = 0.7152;
const REC709_B = 0.0722;

/**
 * Exact IEC 61966-2-1 sRGB-to-linear transfer for analytic test assertions.
 *
 * @param {number} c - Display sRGB signal in `[0, 1]`.
 * @return {number} Linear light value.
 */
function srgbToLinear( c ) {

	return c <= 0.04045
		? c / 12.92
		: Math.pow( ( c + 0.055 ) / 1.055, 2.4 );

}

/**
 * Exact IEC 61966-2-1 linear-to-sRGB transfer for constructing synthetic 8-bit frames.
 *
 * @param {number} c - Linear light value in `[0, 1]`.
 * @return {number} Display sRGB signal in `[0, 1]`.
 */
function linearToSRGB( c ) {

	if ( c <= 0 ) return 0;
	if ( c >= 1 ) return 1;
	return c <= 0.0031308
		? c * 12.92
		: 1.055 * Math.pow( c, 1.0 / 2.4 ) - 0.055;

}

/**
 * Converts a normalized display RGB triplet `[0..1]` into exact 8-bit quantized bytes
 * and returns its exact post-quantization linear Rec.709 luminance.
 *
 * @param {number} r - Display red `[0..1]`.
 * @param {number} g - Display green `[0..1]`.
 * @param {number} b - Display blue `[0..1]`.
 * @return {{ r8: number, g8: number, b8: number, linearLuma: number }} Quantized bytes and linear luma.
 */
function quantizeDisplayRGB( r, g, b ) {

	const r8 = Math.round( r * 255 );
	const g8 = Math.round( g * 255 );
	const b8 = Math.round( b * 255 );
	const linearLuma =
		REC709_R * srgbToLinear( r8 / 255 ) +
		REC709_G * srgbToLinear( g8 / 255 ) +
		REC709_B * srgbToLinear( b8 / 255 );

	return { r8, g8, b8, linearLuma };

}

/**
 * Asserts two floating-point values are within `eps`.
 *
 * @param {number} actual - Computed value.
 * @param {number} expected - Analytic expected value.
 * @param {number} [eps=1e-4] - Absolute tolerance.
 * @param {string} [message=''] - Assertion context.
 */
function assertClose( actual, expected, eps = 1e-4, message = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, diff=${ Math.abs( actual - expected ) }, eps=${ eps }`
	);

}

/**
 * Builds a synthetic Well-Sculpted Studio Portrait 8-bit sRGB RGBA frame:
 * - Dark studio backdrop (~0.10 display luma)
 * - Grounded dark shadow trough (~0.06 display luma, ~10% of frame)
 * - Centered subject occupying `[0.22..0.78] x [0.20..0.80]` (cleanly fills center 40% box
 *   while leaving outer 20% ring 100% backdrop):
 *   - Left lit half: warm key (~0.78 display luma)
 *   - Right shadow half: cool fill (~0.35 display luma)
 * - Zero highlight clipping.
 *
 * @param {number} width - Frame width.
 * @param {number} height - Frame height.
 * @return {{ rgba: Uint8Array, expectedKeyToFill: number }} Frame buffer and exact analytic linear Key:Fill ratio.
 */
function makeStudioPortraitFrame( width, height ) {

	const rgba = new Uint8Array( width * height * 4 );

	const bg = quantizeDisplayRGB( 0.098, 0.100, 0.108 ); // ~0.100 display luma, subtly cool backdrop
	const trough = quantizeDisplayRGB( 0.058, 0.060, 0.064 ); // ~0.060 grounded dark shadow trough
	const warmLit = quantizeDisplayRGB( 0.840, 0.770, 0.675 ); // ~0.778 display luma, warm key (R > B)
	const coolShadow = quantizeDisplayRGB( 0.310, 0.350, 0.425 ); // ~0.347 display luma, cool shadow (B > R)

	const subX0 = Math.floor( width * 0.22 );
	const subX1 = Math.ceil( width * 0.78 );
	const subY0 = Math.floor( height * 0.20 );
	const subY1 = Math.ceil( height * 0.80 );
	const midX = Math.floor( width * 0.50 );
	const troughY0 = Math.floor( height * 0.88 );

	for ( let y = 0; y < height; y ++ ) {

		for ( let x = 0; x < width; x ++ ) {

			let px = bg;

			if ( x >= subX0 && x < subX1 && y >= subY0 && y < subY1 ) {

				px = x < midX ? warmLit : coolShadow;

			} else if ( y >= troughY0 ) {

				px = trough;

			}

			const idx = ( y * width + x ) * 4;
			rgba[ idx ] = px.r8;
			rgba[ idx + 1 ] = px.g8;
			rgba[ idx + 2 ] = px.b8;
			rgba[ idx + 3 ] = 255;

		}

	}

	return {
		rgba,
		expectedKeyToFill: warmLit.linearLuma / coolShadow.linearLuma
	};

}

describe( 'Rusty3JS LightingMetrics — LIGHTING_TARGETS Catalog', () => {

	it( 'exports deeply frozen LIGHTING_TARGETS with all 4 studio cinematography presets', () => {

		assert.equal( Object.isFrozen( LIGHTING_TARGETS ), true );

		const expectedKeys = [
			'STUDIO_PORTRAIT',
			'CINEMA_DRAMATIC',
			'COMMERCIAL_SOFT',
			'NOIR_HIGH_CONTRAST'
		];
		assert.deepEqual( Object.keys( LIGHTING_TARGETS ), expectedKeys );

		for ( const key of expectedKeys ) {

			const preset = LIGHTING_TARGETS[ key ];
			assert.equal( Object.isFrozen( preset ), true, `Expected ${ key } preset to be frozen` );
			assert.equal( preset.id, key );
			assert.ok( preset.keyToFillMin < preset.keyToFillIdeal && preset.keyToFillIdeal < preset.keyToFillMax );
			assert.ok( preset.shadowFloorMin < preset.shadowFloorMax );
			assert.ok( preset.subjectSepMinStops < preset.subjectSepIdealStops );

		}

		assert.equal( LIGHTING_TARGETS.STUDIO_PORTRAIT.keyToFillIdeal, 4.8 );
		assert.equal( LIGHTING_TARGETS.CINEMA_DRAMATIC.keyToFillIdeal, 8.0 );
		assert.equal( LIGHTING_TARGETS.COMMERCIAL_SOFT.keyToFillIdeal, 3.2 );
		assert.equal( LIGHTING_TARGETS.NOIR_HIGH_CONTRAST.keyToFillIdeal, 14.0 );

		// Mutating frozen catalog or nested preset throws in strict mode
		assert.throws( () => {

			LIGHTING_TARGETS.STUDIO_PORTRAIT.keyToFillIdeal = 999;

		}, TypeError );

	} );

} );

describe( 'Rusty3JS LightingMetrics — evaluateLightingQuality Photometric Evaluation', () => {

	it( 'flags Flat / Milky frame (luma 0.58..0.68) with score < 55, FLAT_LIGHTING + MILKY_SHADOWS, and reduced fill/HDRI', () => {

		const w = 120;
		const h = 90;
		const rgba = new Uint8Array( w * h * 4 );

		for ( let y = 0; y < h; y ++ ) {

			for ( let x = 0; x < w; x ++ ) {

				const u = x / ( w - 1 );
				const v = y / ( h - 1 );
				const luma = 0.58 + 0.10 * ( 0.6 * u + 0.4 * v );
				const byte = Math.round( luma * 255 );
				const idx = ( y * w + x ) * 4;
				rgba[ idx ] = byte;
				rgba[ idx + 1 ] = byte;
				rgba[ idx + 2 ] = byte;
				rgba[ idx + 3 ] = 255;

			}

		}

		const report = evaluateLightingQuality( rgba, w, h, { target: 'STUDIO_PORTRAIT' } );

		assert.equal( report.target, 'STUDIO_PORTRAIT' );
		assert.equal( report.passed, false );
		assert.ok( report.score < 55, `Expected flat/milky score < 55, got ${ report.score }` );
		assert.ok( report.grade === 'D' || report.grade === 'F' );
		assert.ok( report.keyToFillRatio < LIGHTING_TARGETS.STUDIO_PORTRAIT.keyToFillMin );
		assert.ok( report.shadowFloorLuma >= 0.57 );
		assertClose( report.warmCoolContrast, 0, 1e-6, 'Neutral monochrome frame warmCoolContrast = 0' );

		const codes = report.diagnostics.map( ( d ) => d.code );
		assert.ok( codes.includes( 'FLAT_LIGHTING' ), `Expected FLAT_LIGHTING diagnostic, got ${ codes }` );
		assert.ok( codes.includes( 'MILKY_SHADOWS' ), `Expected MILKY_SHADOWS diagnostic, got ${ codes }` );
		assert.ok( codes.includes( 'LOW_SUBJECT_SEPARATION' ), `Expected LOW_SUBJECT_SEPARATION diagnostic, got ${ codes }` );
		assert.ok( codes.includes( 'LOW_MIDTONE_CONTRAST' ), `Expected LOW_MIDTONE_CONTRAST diagnostic, got ${ codes }` );

		assert.ok(
			report.suggestedAdjustments.fillMultiplier < 1.0,
			`Expected fillMultiplier < 1.0, got ${ report.suggestedAdjustments.fillMultiplier }`
		);
		assert.ok(
			report.suggestedAdjustments.hdriMultiplier < 1.0,
			`Expected hdriMultiplier < 1.0, got ${ report.suggestedAdjustments.hdriMultiplier }`
		);

	} );

	it( 'grades Well-Sculpted Studio Portrait >= 85 (A/A+), passed=true, warmCoolContrast > 0, and exact physical linear Key:Fill', () => {

		const w = 120;
		const h = 100;
		const { rgba, expectedKeyToFill } = makeStudioPortraitFrame( w, h );

		const report = evaluateLightingQuality( rgba, w, h );

		assert.equal( report.target, 'STUDIO_PORTRAIT' );
		assert.equal( report.passed, true );
		assert.ok( report.score >= 85, `Expected portrait score >= 85, got ${ report.score }` );
		assert.ok( report.grade === 'A' || report.grade === 'A+', `Expected grade A or A+, got ${ report.grade }` );

		// Physical linear Key:Fill (~5.7:1) instead of broken gamma-encoded ratio (~2.24:1)
		assert.ok( expectedKeyToFill > 5.0 && expectedKeyToFill < 6.5 );
		assertClose( report.keyToFillRatio, expectedKeyToFill, 1e-3, 'Exact linear Key:Fill ratio' );
		assertClose( report.keyToFillStops, Math.log2( expectedKeyToFill ), 1e-3, 'Exact Key:Fill stops' );

		assert.ok( report.subjectSeparationStops > 1.3, `Expected strong positive subject separation, got ${ report.subjectSeparationStops }` );
		assertClose( report.absSubjectSeparationStops, Math.abs( report.subjectSeparationStops ), 1e-9 );
		assert.ok( report.shadowFloorLuma >= 0.05 && report.shadowFloorLuma <= 0.07 );
		assert.equal( report.clippedPercent, 0 );
		assert.equal( report.crushedPercent, 0 );
		assert.ok( report.midtoneContrastStops >= LIGHTING_TARGETS.STUDIO_PORTRAIT.minMidtoneContrastStops );
		assert.ok( report.warmCoolContrast > 0, `Expected positive warmCoolContrast, got ${ report.warmCoolContrast }` );
		assert.equal( report.diagnostics.length, 0 );

		// Neutral adjustments when already on target
		assert.equal( report.suggestedAdjustments.keyMultiplier, 1 );
		assert.equal( report.suggestedAdjustments.fillMultiplier, 1 );
		assert.equal( report.suggestedAdjustments.hdriMultiplier, 1 );
		assert.equal( report.suggestedAdjustments.exposureEV, 0 );
		assert.equal( report.suggestedAdjustments.flareThresholdDelta, 0 );

	} );

	it( 'flags Over-Flared / Clipped frame (> 15% white) with OVER_EXPOSED_FLARE, flareThresholdDelta > 0, and exposureEV < 0', () => {

		const w = 100;
		const h = 100;
		const { rgba } = makeStudioPortraitFrame( w, h );

		// Blow out top 22% of the frame with intense pure white lens flare / clipping
		for ( let y = 0; y < 22; y ++ ) {

			for ( let x = 0; x < w; x ++ ) {

				const idx = ( y * w + x ) * 4;
				rgba[ idx ] = 255;
				rgba[ idx + 1 ] = 255;
				rgba[ idx + 2 ] = 255;
				rgba[ idx + 3 ] = 255;

			}

		}

		const report = evaluateLightingQuality( rgba, w, h, { target: 'STUDIO_PORTRAIT' } );

		assert.ok( report.clippedPercent > 15, `Expected clippedPercent > 15%, got ${ report.clippedPercent }` );
		assertClose( report.clippedPercent, 22, 1e-6 );
		assert.ok( report.highlightP99Luma >= 0.99 );

		const flareDiag = report.diagnostics.find( ( d ) => d.code === 'OVER_EXPOSED_FLARE' );
		assert.ok( flareDiag, 'Expected OVER_EXPOSED_FLARE diagnostic' );
		assert.equal( flareDiag.severity, 'error' );

		assert.ok(
			report.suggestedAdjustments.flareThresholdDelta > 0,
			`Expected flareThresholdDelta > 0, got ${ report.suggestedAdjustments.flareThresholdDelta }`
		);
		assert.ok(
			report.suggestedAdjustments.exposureEV < 0,
			`Expected exposureEV < 0, got ${ report.suggestedAdjustments.exposureEV }`
		);

	} );

	it( 'separates hemispherical Key:Fill via normalRGBA + keyDirection + subjectMask within < 5% of analytic ratio', () => {

		const w = 96;
		const h = 96;
		const rgba = new Uint8Array( w * h * 4 );
		const normalU8 = new Uint8Array( w * h * 4 );
		const normalF32 = new Float32Array( w * h * 4 );
		const subjectMask = new Uint8Array( w * h );

		// Key light direction from upper-right-front
		const rawKey = [ 0.75, 0.35, 0.56 ];
		const kLen = Math.hypot( rawKey[ 0 ], rawKey[ 1 ], rawKey[ 2 ] );
		const keyDir = [ rawKey[ 0 ] / kLen, rawKey[ 1 ] / kLen, rawKey[ 2 ] / kLen ];

		// Analytic linear diffuse model on a visible sphere:
		// lit hemisphere (dot > 0.25) = L_lit = 0.54 linear; shadow hemisphere (dot < -0.05) = L_fill = 0.09 linear => exact ratio 6.0
		// Plus a distracting neutral transition band & ultra-bright background that would fool unmasked quantile ratios!
		const litLinear = 0.54;
		const shadowLinear = 0.09;
		const midLinear = 0.22;
		const analyticRatio = litLinear / shadowLinear; // 6.0 exact

		const litByte = Math.round( linearToSRGB( litLinear ) * 255 );
		const shadByte = Math.round( linearToSRGB( shadowLinear ) * 255 );
		const midByte = Math.round( linearToSRGB( midLinear ) * 255 );

		const cx = w * 0.5;
		const cy = h * 0.5;
		const radius = 32;

		for ( let y = 0; y < h; y ++ ) {

			for ( let x = 0; x < w; x ++ ) {

				const pIdx = y * w + x;
				const idx = pIdx * 4;
				const dx = ( x + 0.5 - cx ) / radius;
				const dy = - ( y + 0.5 - cy ) / radius;
				const r2 = dx * dx + dy * dy;

				if ( r2 <= 1.0 ) {

					subjectMask[ pIdx ] = 255;

					const nz = Math.sqrt( Math.max( 0, 1.0 - r2 ) );
					const nx = dx;
					const ny = dy;
					const ndotl = nx * keyDir[ 0 ] + ny * keyDir[ 1 ] + nz * keyDir[ 2 ];

					normalF32[ idx ] = nx;
					normalF32[ idx + 1 ] = ny;
					normalF32[ idx + 2 ] = nz;
					normalF32[ idx + 3 ] = 1.0;

					normalU8[ idx ] = Math.round( ( nx * 0.5 + 0.5 ) * 255 );
					normalU8[ idx + 1 ] = Math.round( ( ny * 0.5 + 0.5 ) * 255 );
					normalU8[ idx + 2 ] = Math.round( ( nz * 0.5 + 0.5 ) * 255 );
					normalU8[ idx + 3 ] = 255;

					let byteVal = midByte;
					if ( ndotl > 0.25 ) byteVal = litByte;
					else if ( ndotl < - 0.05 ) byteVal = shadByte;

					rgba[ idx ] = byteVal;
					rgba[ idx + 1 ] = byteVal;
					rgba[ idx + 2 ] = byteVal;
					rgba[ idx + 3 ] = 255;

				} else {

					// Dark background outside subjectMask
					rgba[ idx ] = 24;
					rgba[ idx + 1 ] = 24;
					rgba[ idx + 2 ] = 24;
					rgba[ idx + 3 ] = 255;

				}

			}

		}

		// 1. 8-bit encoded world-normal RGBA buffer
		const reportU8 = evaluateLightingQuality( rgba, w, h, {
			target: 'STUDIO_PORTRAIT',
			subjectMask,
			normalRGBA: normalU8,
			keyDirection: keyDir
		} );

		const relErrU8 = Math.abs( reportU8.keyToFillRatio - analyticRatio ) / analyticRatio;
		assert.ok(
			relErrU8 < 0.05,
			`Expected 8-bit normalRGBA Key:Fill (${ reportU8.keyToFillRatio }) within 5% of analytic ${ analyticRatio } (err=${ ( relErrU8 * 100 ).toFixed( 2 ) }%)`
		);

		// 2. Float32Array world-normal RGBA buffer with non-unit keyDirection (auto-normalized)
		const reportF32 = evaluateLightingQuality( rgba, w, h, {
			target: 'STUDIO_PORTRAIT',
			subjectMask,
			normalRGBA: normalF32,
			keyDirection: [ rawKey[ 0 ] * 5, rawKey[ 1 ] * 5, rawKey[ 2 ] * 5 ]
		} );

		const relErrF32 = Math.abs( reportF32.keyToFillRatio - analyticRatio ) / analyticRatio;
		assert.ok(
			relErrF32 < 0.05,
			`Expected Float32 normalRGBA Key:Fill (${ reportF32.keyToFillRatio }) within 5% of analytic ${ analyticRatio } (err=${ ( relErrF32 * 100 ).toFixed( 2 ) }%)`
		);

		// Verify linear Float32 framebuffer matches 8-bit sRGB framebuffer for identical physical scene
		const linearRGBA = new Float32Array( w * h * 4 );

		for ( let i = 0; i < rgba.length; i += 4 ) {

			linearRGBA[ i ] = srgbToLinear( rgba[ i ] / 255 );
			linearRGBA[ i + 1 ] = srgbToLinear( rgba[ i + 1 ] / 255 );
			linearRGBA[ i + 2 ] = srgbToLinear( rgba[ i + 2 ] / 255 );
			linearRGBA[ i + 3 ] = 1.0;

		}

		const reportLinear = evaluateLightingQuality( linearRGBA, w, h, {
			target: 'STUDIO_PORTRAIT',
			subjectMask,
			normalRGBA: normalF32,
			keyDirection: keyDir
		} );

		assertClose( reportLinear.keyToFillRatio, reportF32.keyToFillRatio, 1e-3, 'Float32 linear auto-detect matches 8-bit sRGB' );

	} );

	it( 'handles silhouette separation, crushed blacks, custom targets, Uint8ClampedArray, and validation errors', () => {

		const w = 64;
		const h = 64;

		// Backlit silhouette: bright backdrop (0.70), crushed black subject (0.004)
		const silhouette = new Uint8ClampedArray( w * h * 4 );

		for ( let y = 0; y < h; y ++ ) {

			for ( let x = 0; x < w; x ++ ) {

				const inCenter = x >= 16 && x < 48 && y >= 16 && y < 48;
				const v = inCenter ? 1 : 178;
				const idx = ( y * w + x ) * 4;
				silhouette[ idx ] = v;
				silhouette[ idx + 1 ] = v;
				silhouette[ idx + 2 ] = v;
				silhouette[ idx + 3 ] = 255;

			}

		}

		const silReport = evaluateLightingQuality( silhouette, w, h, {
			target: { id: 'CUSTOM_SILHOUETTE', maxCrushedPercent: 5.0 }
		} );

		assert.equal( silReport.target, 'CUSTOM_SILHOUETTE' );
		assert.ok( silReport.subjectSeparationStops < - 4.0, `Expected negative silhouette separation, got ${ silReport.subjectSeparationStops }` );
		assertClose( silReport.absSubjectSeparationStops, Math.abs( silReport.subjectSeparationStops ), 1e-9 );
		assert.ok( silReport.crushedPercent > 20 );
		assert.ok( silReport.diagnostics.some( ( d ) => d.code === 'CRUSHED_BLACKS' ) );
		assert.ok( silReport.suggestedAdjustments.hdriMultiplier > 1.0 );

		// Input validation
		assert.throws( () => evaluateLightingQuality( null, 10, 10 ), TypeError );
		assert.throws( () => evaluateLightingQuality( new Uint8Array( 40 ), 0, 10 ), RangeError );
		assert.throws( () => evaluateLightingQuality( new Uint8Array( 40 ), 10, 10 ), RangeError );
		assert.throws( () => evaluateLightingQuality( silhouette, w, h, { target: 'UNKNOWN_TARGET' } ), RangeError );
		assert.throws( () => evaluateLightingQuality( silhouette, w, h, { stride: 0 } ), RangeError );
		assert.throws( () => evaluateLightingQuality( silhouette, w, h, { subjectMask: new Uint8Array( 10 ) } ), RangeError );
		assert.throws( () => evaluateLightingQuality( silhouette, w, h, { normalRGBA: new Uint8Array( 10 ) } ), RangeError );

	} );

	it( 'differentiates preset strictness across COMMERCIAL_SOFT vs NOIR_HIGH_CONTRAST and handles auto-stride > 500k pixels', () => {

		const w = 100;
		const h = 100;
		const rgba = new Float32Array( w * h * 4 );

		// High-contrast Noir frame: key linear 0.65, fill linear 0.048 (~13.5:1), dark backdrop 0.004, shadow trough 0.002
		const subX0 = 22;
		const subX1 = 78;
		const subY0 = 20;
		const subY1 = 80;

		for ( let y = 0; y < h; y ++ ) {

			for ( let x = 0; x < w; x ++ ) {

				let lum = 0.004;

				if ( x >= subX0 && x < subX1 && y >= subY0 && y < subY1 ) {

					lum = x < 50 ? 0.65 : 0.048;

				} else if ( y >= 88 ) {

					lum = 0.002;

				}

				const idx = ( y * w + x ) * 4;
				rgba[ idx ] = lum;
				rgba[ idx + 1 ] = lum;
				rgba[ idx + 2 ] = lum;
				rgba[ idx + 3 ] = 1.0;

			}

		}

		const noirReport = evaluateLightingQuality( rgba, w, h, { target: 'NOIR_HIGH_CONTRAST' } );
		const softReport = evaluateLightingQuality( rgba, w, h, { target: 'COMMERCIAL_SOFT' } );

		assertClose( noirReport.keyToFillRatio, 0.65 / 0.048, 1e-2, 'Noir linear ratio ~13.54:1' );
		assert.equal( noirReport.passed, true );
		assert.ok( noirReport.score >= 90, `Expected Noir score >= 90, got ${ noirReport.score }` );
		assert.ok( noirReport.score > softReport.score + 15, `Expected Noir (${ noirReport.score }) >> Commercial Soft (${ softReport.score })` );
		assert.ok( softReport.diagnostics.some( ( d ) => d.code === 'EXCESSIVE_KEY_FILL_RATIO' ) );

		// Auto-stride (> 500k pixels) and explicit stride determinism
		const bigW = 800;
		const bigH = 640; // 512,000 pixels > 500,000 => auto stride = 2
		const { rgba: bigFrame } = makeStudioPortraitFrame( bigW, bigH );
		const autoStrideReport = evaluateLightingQuality( bigFrame, bigW, bigH );
		const explicitStride2Report = evaluateLightingQuality( bigFrame, bigW, bigH, { stride: 2 } );

		assert.deepEqual( autoStrideReport, explicitStride2Report );
		assert.equal( autoStrideReport.passed, true );
		assert.ok( autoStrideReport.score >= 85 );

	} );

} );

describe( 'Rusty3JS LightingMetrics — auditSceneAlbedos PBR Albedo Auditor', () => {

	it( 'flags chalky 0xf5f5f5 plaster, ignores metallic chrome and neon bars, and passes calibrated 0xb8afa2 Macbeth plaster', () => {

		const geo = new BoxGeometry( 1, 1, 1 );

		// 1. Scene with chalky plaster wall + chrome pillar + emissive neon bar + dark velvet
		const badScene = new Scene();

		const chalkyMat = new MeshStandardMaterial( {
			name: 'ChalkyPlasterMat',
			color: 0xf5f5f5,
			roughness: 0.9,
			metalness: 0.0
		} );
		const wallMesh = new Mesh( geo, chalkyMat );
		wallMesh.name = 'PlasterWall';
		badScene.add( wallMesh );

		// Duplicate mesh sharing the same chalky material (must only be audited once!)
		const wallMesh2 = new Mesh( geo, chalkyMat );
		wallMesh2.name = 'PlasterWallDuplicate';
		badScene.add( wallMesh2 );

		// Conductor / metallic chrome (metalness: 0.95) — MUST be ignored even at pure white
		const chromeMat = new MeshStandardMaterial( {
			name: 'ChromeMat',
			color: 0xffffff,
			metalness: 0.95,
			roughness: 0.05
		} );
		const chromeMesh = new Mesh( geo, chromeMat );
		chromeMesh.name = 'ChromePillar';
		badScene.add( chromeMesh );

		// Active emissive neon bar (emissiveIntensity: 3.0) — MUST be ignored
		const neonMat = new MeshStandardMaterial( {
			name: 'NeonBarMat',
			color: 0xffffff,
			emissive: 0x00e5ff,
			emissiveIntensity: 3.0
		} );
		const neonMesh = new Mesh( geo, neonMat );
		neonMesh.name = 'NeonBar';
		badScene.add( neonMesh );

		// Unrealistically dark black absorber (0x050505) — MUST be flagged UNREALISTIC_BLACK_ALBEDO
		const voidBlackMat = new MeshStandardMaterial( {
			name: 'VoidBlackMat',
			color: 0x050505,
			roughness: 0.85,
			metalness: 0.0
		} );
		const darkGroup = new Group();
		const voidMesh = new Mesh( geo, voidBlackMat );
		voidMesh.name = 'BlackBackdrop';
		darkGroup.add( voidMesh );
		badScene.add( darkGroup );

		const badAudit = auditSceneAlbedos( badScene );

		assert.equal( badAudit.passed, false );
		assert.equal( badAudit.checkedCount, 2, 'Should check only unique dielectric non-emissive materials (chalky + void black)' );
		assert.equal( badAudit.chalkyMaterials.length, 1 );
		assert.equal( badAudit.chalkyMaterials[ 0 ].name, 'ChalkyPlasterMat' );
		assert.equal( badAudit.chalkyMaterials[ 0 ].meshName, 'PlasterWall' );
		assert.equal( badAudit.chalkyMaterials[ 0 ].hex, '#f5f5f5' );
		assert.ok( badAudit.chalkyMaterials[ 0 ].linearLuma > 0.90 );

		assert.equal( badAudit.overlyDarkMaterials.length, 1 );
		assert.equal( badAudit.overlyDarkMaterials[ 0 ].name, 'VoidBlackMat' );
		assert.equal( badAudit.overlyDarkMaterials[ 0 ].meshName, 'BlackBackdrop' );
		assert.equal( badAudit.overlyDarkMaterials[ 0 ].hex, '#050505' );
		assert.ok( badAudit.overlyDarkMaterials[ 0 ].linearLuma < 0.01 );

		const issueCodes = badAudit.issues.map( ( i ) => i.code );
		assert.ok( issueCodes.includes( 'CHALKY_ALBEDO' ) );
		assert.ok( issueCodes.includes( 'UNREALISTIC_BLACK_ALBEDO' ) );

		// 2. Calibrated studio scene with 0xb8afa2 Macbeth plaster + chrome + neon + realistic charcoal (0x2a2a2a)
		const goodScene = new Scene();

		const macbethPlaster = new MeshStandardMaterial( {
			name: 'MacbethPlaster',
			color: 0xb8afa2,
			roughness: 0.85,
			metalness: 0.0
		} );
		const goodWall = new Mesh( geo, macbethPlaster );
		goodWall.name = 'CalibratedPlasterWall';
		goodScene.add( goodWall );

		const realisticCharcoal = new MeshStandardMaterial( {
			name: 'CharcoalCloth',
			color: 0x2a2a2a,
			roughness: 0.95,
			metalness: 0.0
		} );
		const charcoalProp = new Mesh( geo, realisticCharcoal );
		charcoalProp.name = 'CharcoalCurtain';
		goodScene.add( charcoalProp );

		goodScene.add( chromeMesh.clone() );
		goodScene.add( neonMesh.clone() );

		const goodAudit = auditSceneAlbedos( goodScene );

		assert.equal( goodAudit.passed, true );
		assert.equal( goodAudit.checkedCount, 2 );
		assert.equal( goodAudit.chalkyMaterials.length, 0 );
		assert.equal( goodAudit.overlyDarkMaterials.length, 0 );
		assert.equal( goodAudit.issues.length, 0 );
		assert.ok( goodAudit.meanLinearAlbedo > 0.20 && goodAudit.meanLinearAlbedo < 0.30 );

		// Single Macbeth plaster scene exact meanLinearAlbedo verification
		const plasterOnly = new Scene();
		plasterOnly.add( new Mesh( geo, macbethPlaster ) );
		const plasterAudit = auditSceneAlbedos( plasterOnly );
		assert.equal( plasterAudit.passed, true );
		assert.equal( plasterAudit.checkedCount, 1 );
		assert.ok( plasterAudit.meanLinearAlbedo > 0.40 && plasterAudit.meanLinearAlbedo < 0.48 );

		// Invalid root throws TypeError
		assert.throws( () => auditSceneAlbedos( null ), TypeError );

	} );

	it( 'supports multi-material arrays, zero-intensity emissives, custom thresholds, and plain mock hierarchies', () => {

		const geo = new BoxGeometry( 1, 1, 1 );
		const scene = new Scene();

		// Material with non-black emissive color but emissiveIntensity === 0 MUST be audited
		const disabledEmissiveChalk = new MeshStandardMaterial( {
			name: 'DisabledEmissiveWall',
			color: 0xf0f0f0,
			emissive: 0xffaa00,
			emissiveIntensity: 0
		} );
		const okMat = new MeshStandardMaterial( {
			name: 'MidGreyMat',
			color: 0x808080
		} );

		const multiMesh = new Mesh( geo, [ disabledEmissiveChalk, okMat ] );
		multiMesh.name = 'MultiMatBox';
		scene.add( multiMesh );

		const audit = auditSceneAlbedos( scene );
		assert.equal( audit.passed, false );
		assert.equal( audit.checkedCount, 2 );
		assert.equal( audit.chalkyMaterials.length, 1 );
		assert.equal( audit.chalkyMaterials[ 0 ].name, 'DisabledEmissiveWall' );

		// Raising maxLinearAlbedo to 0.95 allows the bright plaster cleanly
		const relaxedAudit = auditSceneAlbedos( scene, { maxLinearAlbedo: 0.95 } );
		assert.equal( relaxedAudit.passed, true );
		assert.equal( relaxedAudit.checkedCount, 2 );

		// Plain object hierarchy without Three.js Color.getHexString() still computes accurate hex & linear luma
		const mockRoot = {
			name: 'MockRoot',
			children: [
				{
					name: 'MockWall',
					material: {
						name: 'MockPlaster',
						color: { r: 0.45, g: 0.45, b: 0.45 },
						metalness: 0,
						emissiveIntensity: 0
					},
					children: []
				}
			]
		};

		const mockAudit = auditSceneAlbedos( mockRoot );
		assert.equal( mockAudit.passed, true );
		assert.equal( mockAudit.checkedCount, 1 );
		assertClose( mockAudit.meanLinearAlbedo, 0.45, 1e-6 );

	} );

} );
