import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
	BLUEPRINT_SCHEMA_VERSION,
	SUPPORTED_BLUEPRINT_SCHEMA_VERSIONS,
	validateMovieBlueprint,
	compileMovieBlueprint
} from '../../examples/jsm/scene/MovieBlueprint.js';

import {
	evaluatePreflightShots,
	formatPreflightConsoleTable,
	formatPreflightHTMLReport
} from '../../examples/jsm/offline/PreflightShotQA.js';

const __dirname = path.dirname( fileURLToPath( import.meta.url ) );
const REPO_ROOT = path.resolve( __dirname, '..', '..' );
const QA_CLI = path.join( REPO_ROOT, 'bin', 'rusty3js-qa.mjs' );

function crc32( buf ) {

	let c = 0xffffffff;

	for ( let i = 0; i < buf.length; i ++ ) {

		c ^= buf[ i ];

		for ( let k = 0; k < 8; k ++ ) {

			c = ( c & 1 ) ? ( 0xedb88320 ^ ( c >>> 1 ) ) : ( c >>> 1 );

		}

	}

	return ( c ^ 0xffffffff ) >>> 0;

}

function encodePNG( rgba, width, height ) {

	const raw = Buffer.alloc( height * ( 1 + width * 4 ) );

	for ( let y = 0; y < height; y ++ ) {

		const rowStart = y * ( 1 + width * 4 );
		raw[ rowStart ] = 0;
		Buffer.from( rgba.buffer, rgba.byteOffset + y * width * 4, width * 4 ).copy( raw, rowStart + 1 );

	}

	const makeChunk = ( type, data ) => {

		const len = Buffer.alloc( 4 );
		len.writeUInt32BE( data.length, 0 );
		const t = Buffer.from( type, 'ascii' );
		const crcBuf = Buffer.alloc( 4 );
		crcBuf.writeUInt32BE( crc32( Buffer.concat( [ t, data ] ) ), 0 );
		return Buffer.concat( [ len, t, data, crcBuf ] );

	};

	const ihdr = Buffer.alloc( 13 );
	ihdr.writeUInt32BE( width, 0 );
	ihdr.writeUInt32BE( height, 4 );
	ihdr[ 8 ] = 8;
	ihdr[ 9 ] = 6;
	ihdr[ 10 ] = 0;
	ihdr[ 11 ] = 0;
	ihdr[ 12 ] = 0;

	return Buffer.concat( [
		Buffer.from( [ 137, 80, 78, 71, 13, 10, 26, 10 ] ),
		makeChunk( 'IHDR', ihdr ),
		makeChunk( 'IDAT', zlib.deflateSync( raw ) ),
		makeChunk( 'IEND', Buffer.alloc( 0 ) )
	] );

}

function makeStudioPortraitFrame( width, height ) {

	const buf = new Uint8Array( width * height * 4 );

	for ( let y = 0; y < height; y ++ ) {

		for ( let x = 0; x < width; x ++ ) {

			const inSub = x >= width * 0.3 && x < width * 0.7 && y >= height * 0.3 && y < height * 0.7;
			let r, g, b;

			if ( inSub ) {

				const keySide = x < width * 0.5;
				r = keySide ? 215 : 88;
				g = keySide ? 185 : 82;
				b = keySide ? 160 : 94;

			} else {

				r = 36;
				g = 42;
				b = 58;

			}

			const o = ( y * width + x ) * 4;
			buf[ o ] = r;
			buf[ o + 1 ] = g;
			buf[ o + 2 ] = b;
			buf[ o + 3 ] = 255;

		}

	}

	return buf;

}

describe( 'Rusty3JS v0.5.0 MovieBlueprint v2 & Automated Pre-Flight Shot QA', () => {

	it( 'validates and compiles MovieBlueprint schemaVersion 2 with AgX, ContactShadows, WarmUp, SDF Sculpts, Gobos, PCG Scatter, and 2D Overlays', () => {

		assert.equal( BLUEPRINT_SCHEMA_VERSION, 1 );
		assert.deepEqual( SUPPORTED_BLUEPRINT_SCHEMA_VERSIONS, [ 1, 2 ] );

		const bpV2 = {
			schemaVersion: 2,
			title: 'Studio v2 Feature Film Test',
			fps: 24,
			width: 1280,
			height: 720,
			renderer: 'webgpu',
			look: 'PIXAR_WARM',
			agxLook: 'PUNCHY',
			contactShadows: true,
			warmUpFrames: 4,
			set: { type: 'interior', preset: 'PODCAST_LOUNGE', seed: 7 },
			cast: [
				{ id: 'hero', archetype: 'HERO_STYLIZED', spot: 'host', height: 1.75 }
			],
			sdfSculpts: [
				{ preset: 'SCIFI_HELMET', position: [ 0, 1.0, - 1.5 ], scale: 0.45, resolution: 16, color: 0x3b82f6 }
			],
			gobos: [
				{ preset: 'VENETIAN_BLINDS', position: [ 3, 4, 2 ], target: [ 0, 1, 0 ], intensity: 35, size: 64 }
			],
			pcgScatter: {
				bounds: { minX: - 3, maxX: 3, minZ: - 3, maxZ: 3 },
				seed: 19,
				species: [
					{ name: 'pebbles', minDistance: 1.2, maxCount: 6, radius: 0.12, color: 0x6b7280 }
				]
			},
			overlays2d: {
				width: 1280,
				height: 720,
				lowerThirds: [
					{ text: 'SCENE 01 — STUDIO', subtitle: 'Rusty3JS v0.5.0', start: 0, end: 2.0 }
				]
			},
			dialogue: [
				{ id: 'line_1', speaker: 'hero', shot: 'MCU_A', start: 0, duration: 2.0, text: 'Welcome to Rusty3JS v2!' }
			]
		};

		const validation = validateMovieBlueprint( bpV2 );
		assert.equal( validation.valid, true, `Expected valid v2 blueprint, got errors: ${ validation.errors.join( '; ' ) }` );
		assert.equal( validation.normalized.schemaVersion, 2 );
		assert.equal( validation.normalized.agxLook, 'PUNCHY' );
		assert.equal( validation.normalized.contactShadows, true );
		assert.equal( validation.normalized.warmUpFrames, 4 );

		const compiled = compileMovieBlueprint( bpV2 );
		assert.equal( compiled.sdfSculpts.length, 1 );
		assert.equal( compiled.gobos.length, 1 );
		assert.equal( compiled.pcgGroups.length, 1 );
		assert.ok( compiled.overlay2d !== null );
		assert.equal( compiled.cinemaOptions.agx, 'PUNCHY' );
		assert.equal( compiled.cinemaOptions.contactShadows, true );
		assert.equal( compiled.cinemaOptions.warmUpFrames, 4 );
		assert.equal( compiled.manifest.warmUpFrames, 4 );

		const f0 = compiled.evaluateFrame( 0 );
		assert.equal( f0.shotIndex, 0 );
		const f24 = compiled.evaluateFrame( 24 );
		assert.ok( Number.isFinite( f24.time ) );

		compiled.dispose();

	} );

	it( 'catches invalid MovieBlueprint v2 fields (agxLook, sdfSculpts, gobos, warmUpFrames)', () => {

		const badV2 = validateMovieBlueprint( {
			schemaVersion: 2,
			title: 'Broken V2',
			agxLook: 'NEON_TURBO_FAKE',
			warmUpFrames: - 5,
			sdfSculpts: [ { preset: 'UNKNOWN_SDF_THING' } ],
			gobos: [ { preset: 'LASER_DISCO_FAKE' } ]
		} );

		assert.equal( badV2.valid, false );
		const msg = badV2.errors.join( '\n' );
		assert.match( msg, /agxLook/ );
		assert.match( msg, /warmUpFrames/ );
		assert.match( msg, /sdfSculpts/ );
		assert.match( msg, /gobos/ );

	} );

	it( 'PreflightShotQA passes well-lit studio frames, catches black/blown shots, and generates HTML contact sheet + CLI report', () => {

		const W = 64;
		const H = 64;
		const goodRGBA = makeStudioPortraitFrame( W, H );
		const blackRGBA = new Uint8Array( W * H * 4 );
		for ( let i = 3; i < blackRGBA.length; i += 4 ) blackRGBA[ i ] = 255;

		// 1. Passing shot batch
		const passReport = evaluatePreflightShots( [
			{ shotId: 'sh010', frameIndex: 0, rgba: goodRGBA, width: W, height: H }
		], { minScore: 55 } );

		assert.equal( passReport.passed, true );
		assert.equal( passReport.passCount, 1 );
		assert.equal( passReport.failCount, 0 );
		assert.ok( passReport.shots[ 0 ].scopesSummary );

		// 2. Mixed batch catches black frame cleanly
		const mixReport = evaluatePreflightShots( [
			{ shotId: 'sh010', frameIndex: 0, rgba: goodRGBA, width: W, height: H },
			{ shotId: 'sh020', frameIndex: 24, rgba: blackRGBA, width: W, height: H }
		], { minScore: 55 } );

		assert.equal( mixReport.passed, false );
		assert.equal( mixReport.passCount, 1 );
		assert.equal( mixReport.failCount, 1 );
		assert.equal( mixReport.shots[ 1 ].status, 'FAIL' );

		const table = formatPreflightConsoleTable( mixReport );
		assert.match( table, /FAIL \[preflight\]/ );
		assert.match( table, /sh020/ );

		const html = formatPreflightHTMLReport( mixReport, { title: 'Test Contact Sheet' } );
		assert.match( html, /<!doctype html>/i );
		assert.match( html, /Test Contact Sheet/ );
		assert.match( html, /PREFLIGHT FAIL/ );

		// 3. CLI `rusty3js-qa preflight` end-to-end on real PNG directory
		const tmpDir = fs.mkdtempSync( path.join( os.tmpdir(), 'rusty3js-preflight-' ) );
		const htmlOut = path.join( tmpDir, 'report.html' );

		try {

			fs.writeFileSync( path.join( tmpDir, '0000.png' ), encodePNG( goodRGBA, W, H ) );
			const stdout = execFileSync(
				process.execPath,
				[ QA_CLI, 'preflight', tmpDir, '--min-score', '55', '--html', htmlOut, '--json' ],
				{ encoding: 'utf8' }
			);
			const parsed = JSON.parse( stdout );
			assert.equal( parsed.passed, true );
			assert.equal( parsed.totalShots, 1 );
			assert.equal( fs.existsSync( htmlOut ), true );
			const writtenHtml = fs.readFileSync( htmlOut, 'utf8' );
			assert.match( writtenHtml, /PREFLIGHT PASS/ );

		} finally {

			fs.rmSync( tmpDir, { recursive: true, force: true } );

		}

	} );

} );
