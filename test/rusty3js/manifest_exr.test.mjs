import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { FloatType, HalfFloatType } from '../../src/Three.js';
import { EXRSequenceWriter, formatFrameFilename } from '../../examples/jsm/offline/EXRSequenceWriter.js';
import * as OfflineBarrel from '../../examples/jsm/offline/Offline.js';
import { renderManifest } from '../../examples/jsm/offline/HeadlessRunner.js';

const REPO_ROOT = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), '../..' );
const CLI_PATH = path.join( REPO_ROOT, 'bin', 'rusty3js-render.mjs' );

function assertOpenEXRMagic( buf, label ) {

	assert.ok( buf.byteLength > 64, `${ label }: expected non-trivial OpenEXR payload` );
	assert.strictEqual( buf[ 0 ], 0x76, `${ label }: EXR magic byte 0` );
	assert.strictEqual( buf[ 1 ], 0x2f, `${ label }: EXR magic byte 1` );
	assert.strictEqual( buf[ 2 ], 0x31, `${ label }: EXR magic byte 2` );
	assert.strictEqual( buf[ 3 ], 0x01, `${ label }: EXR magic byte 3` );

}

function makeTwoShotManifest( renderer = 'webgpu' ) {

	return {
		name: 'Test Film',
		width: 1280,
		height: 720,
		fps: 24,
		renderer,
		quality: {
			temporalSamples: 2,
			spatialSamples: 2,
			shutterAngle: 180,
			bitrate: 25000000
		},
		shots: [
			{
				id: 'shot_01_intro',
				durationFrames: 60,
				look: 'PIXAR_WARM'
			},
			{
				id: 'shot_02_finale',
				durationFrames: 45,
				look: 'BLADE_RUNNER_NOIR',
				quality: {
					bitrate: 42000000
				}
			}
		]
	};

}

describe( 'EXRSequenceWriter & formatFrameFilename', () => {

	it( 'formats deterministic zero-padded frame filenames and validates inputs', () => {

		assert.strictEqual( formatFrameFilename( 'beauty', 42 ), 'beauty_0042.exr' );
		assert.strictEqual( formatFrameFilename( 'frame', 0, 4, 'exr' ), 'frame_0000.exr' );
		assert.strictEqual( formatFrameFilename( 'normal', 7, 6, '.exr' ), 'normal_000007.exr' );
		assert.strictEqual( formatFrameFilename( 'frame', 12345, 4 ), 'frame_12345.exr' );
		assert.strictEqual( formatFrameFilename( '', 5, 4, 'exr' ), '0005.exr' );

		assert.throws( () => formatFrameFilename( 'beauty', - 1 ), RangeError );
		assert.throws( () => formatFrameFilename( 'beauty', 1.5 ), RangeError );
		assert.throws( () => formatFrameFilename( 'beauty', 0, - 2 ), RangeError );

		// Re-exported through rusty3js/offline barrel
		assert.strictEqual( OfflineBarrel.formatFrameFilename, formatFrameFilename );
		assert.strictEqual( OfflineBarrel.EXRSequenceWriter, EXRSequenceWriter );

	} );

	it( 'writes real OpenEXR files via writeFloatRGBA, tracks AOV summary, and writes Cryptomatte manifest', async () => {

		const tmpDir = mkdtempSync( path.join( os.tmpdir(), 'rusty3js-exr-' ) );

		try {

			const writer = new EXRSequenceWriter( {
				outDir: tmpDir,
				prefix: 'shot',
				pad: 4,
				aovs: [ 'beauty', 'normal' ]
			} );

			assert.strictEqual( writer.isEXRSequenceWriter, true );

			const width = 4;
			const height = 4;
			const hdrPixels = new Float32Array( width * height * 4 );

			for ( let i = 0; i < hdrPixels.length; i += 4 ) {

				hdrPixels[ i ] = 2.5; // Scene-linear HDR R > 1.0
				hdrPixels[ i + 1 ] = 0.75;
				hdrPixels[ i + 2 ] = 0.125;
				hdrPixels[ i + 3 ] = 1.0;

			}

			// HalfFloat EXR (default) + Float32 EXR across multiple AOV subdirectories
			const b0 = await writer.writeFloatRGBA( 'beauty', 0, hdrPixels, width, height, { type: HalfFloatType } );
			const b1 = await writer.writeFloatRGBA( 'beauty', 1, hdrPixels, width, height, { type: FloatType } );
			const n0 = await writer.writeFloatRGBA( 'normal', 0, hdrPixels, width, height );

			const beauty0Path = path.join( tmpDir, 'beauty', 'shot_0000.exr' );
			const beauty1Path = path.join( tmpDir, 'beauty', 'shot_0001.exr' );
			const normal0Path = path.join( tmpDir, 'normal', 'shot_0000.exr' );

			assert.strictEqual( b0.filePath, beauty0Path );
			assert.strictEqual( b1.filePath, beauty1Path );
			assert.strictEqual( n0.filePath, normal0Path );

			const beauty0Bytes = readFileSync( beauty0Path );
			const beauty1Bytes = readFileSync( beauty1Path );
			const normal0Bytes = readFileSync( normal0Path );

			assertOpenEXRMagic( beauty0Bytes, 'beauty_0000.exr' );
			assertOpenEXRMagic( beauty1Bytes, 'beauty_0001.exr' );
			assertOpenEXRMagic( normal0Bytes, 'normal_0000.exr' );

			// Also verify writeFrameBuffer accepts Uint8Array, ArrayBuffer, and Buffer
			const rawCopy = new Uint8Array( beauty0Bytes );
			const abCopy = rawCopy.buffer.slice( rawCopy.byteOffset, rawCopy.byteOffset + rawCopy.byteLength );
			const a0 = await writer.writeFrameBuffer( 'albedo', 0, abCopy );
			const a1 = await writer.writeFrameBuffer( 'albedo', 1, Buffer.from( beauty0Bytes ) );

			assertOpenEXRMagic( readFileSync( a0.filePath ), 'albedo_0000.exr' );
			assertOpenEXRMagic( readFileSync( a1.filePath ), 'albedo_0001.exr' );

			// Overwriting an existing frame updates summary without double counting
			await writer.writeFrameBuffer( 'albedo', 1, rawCopy );

			// Cryptomatte manifest (sorted deterministic JSON from object)
			const cryptoRes = await writer.writeCryptomatteManifest( {
				ZebraMesh: 'deadbeef',
				AlphaMesh: '01234567'
			} );

			const cryptoPath = path.join( tmpDir, 'cryptomatte_manifest.json' );
			assert.strictEqual( cryptoRes.filePath, cryptoPath );
			const cryptoRaw = readFileSync( cryptoPath, 'utf8' );
			const cryptoParsed = JSON.parse( cryptoRaw );
			assert.deepStrictEqual( Object.keys( cryptoParsed ), [ 'AlphaMesh', 'ZebraMesh' ] );
			assert.strictEqual( cryptoParsed.AlphaMesh, '01234567' );
			assert.strictEqual( cryptoParsed.ZebraMesh, 'deadbeef' );

			// Pre-serialized JSON string support with custom filename
			const customCrypto = await writer.writeCryptomatteManifest( '{"Hero":"cafe0001"}', 'crypto_hero.json' );
			assert.strictEqual( readFileSync( customCrypto.filePath, 'utf8' ), '{"Hero":"cafe0001"}' );

			// Verify summary matches exact on-disk file counts & byte sizes
			const summary = writer.getSummary();
			assert.strictEqual( summary.outDir, tmpDir );
			assert.strictEqual( summary.totalFiles, 5 );
			assert.strictEqual( writer.framesWritten.length, 5 );
			assert.strictEqual( summary.aovs.beauty.count, 2 );
			assert.strictEqual( summary.aovs.beauty.bytes, statSync( beauty0Path ).size + statSync( beauty1Path ).size );
			assert.strictEqual( summary.aovs.normal.count, 1 );
			assert.strictEqual( summary.aovs.normal.bytes, statSync( normal0Path ).size );
			assert.strictEqual( summary.aovs.albedo.count, 2 );
			assert.strictEqual(
				summary.totalBytes,
				summary.aovs.beauty.bytes + summary.aovs.normal.bytes + summary.aovs.albedo.bytes
			);

		} finally {

			rmSync( tmpDir, { recursive: true, force: true } );

		}

	} );

	it( 'supports injected fsModule without touching disk and rejects invalid inputs', async () => {

		const dirs = [];
		const written = new Map();
		const mockFs = {
			async mkdir( dirPath ) {

				dirs.push( dirPath );

			},
			async writeFile( filePath, data ) {

				written.set( filePath, data );

			}
		};

		const writer = new EXRSequenceWriter( {
			outDir: '/virtual/exr',
			prefix: 'aov',
			pad: 3,
			fsModule: mockFs
		} );

		const payload = new Uint8Array( [ 0x76, 0x2f, 0x31, 0x01, 0x02, 0x00 ] );
		const res = await writer.writeFrameBuffer( 'depth', 9, payload );

		assert.strictEqual( res.filename, 'aov_009.exr' );
		assert.strictEqual( dirs.length, 1 );
		assert.strictEqual( written.size, 1 );
		assert.strictEqual( writer.getSummary().totalFiles, 1 );
		assert.strictEqual( writer.getSummary().totalBytes, 6 );

		assert.throws( () => new EXRSequenceWriter( { outDir: '' } ) );
		await assert.rejects( () => writer.writeFrameBuffer( '../escape', 0, payload ) );
		await assert.rejects( () => writer.writeFloatRGBA( 'beauty', 0, new Float32Array( 8 ), 4, 4 ), RangeError );

	} );

} );

describe( 'HeadlessRunner.renderManifest', () => {

	it( 'throws a clear error listing all validation errors for an invalid manifest', async () => {

		await assert.rejects(
			() => renderManifest( {
				manifest: { name: '', width: 0, height: - 10, fps: 0, shots: [] },
				pagePath: '/examples/demo.html',
				outputPath: path.join( os.tmpdir(), 'invalid.mp4' )
			} ),
			( err ) => {

				assert.ok( err instanceof Error );
				assert.ok( err.message.includes( '"name"' ) );
				assert.ok( err.message.includes( '"shots"' ) );
				return true;

			}
		);

	} );

	it( 'plans and renders multi-chunk manifests sequentially, preserves query params, concats losslessly, and cleans up temp chunks', async () => {

		const tmpDir = mkdtempSync( path.join( os.tmpdir(), 'rusty3js-manifest-' ) );

		try {

			const manifestPath = path.join( tmpDir, 'film.json' );
			const outputPath = path.join( tmpDir, 'out', 'final.mp4' );
			writeFileSync( manifestPath, JSON.stringify( makeTwoShotManifest( 'webgpu' ), null, 2 ) );

			const renderCalls = [];
			const progressEvents = [];
			const concatCalls = [];
			let activeRenders = 0;

			const mockRenderChunk = async ( opts ) => {

				// Verify strict sequential execution (never overlapping)
				activeRenders ++;
				assert.strictEqual( activeRenders, 1, 'Chunks must render sequentially' );

				await new Promise( ( r ) => setTimeout( r, 2 ) );
				renderCalls.push( opts );
				writeFileSync( opts.outputPath, `FAKE_MP4_${ opts.fromFrame }_${ opts.toFrame }` );

				activeRenders --;

				return {
					outputPath: opts.outputPath,
					frames: opts.toFrame - opts.fromFrame + 1,
					totalWallMs: 10
				};

			};

			const mockConcatChunks = ( chunkPaths, finalOut ) => {

				concatCalls.push( { chunkPaths: chunkPaths.slice(), finalOut } );
				const combined = chunkPaths.map( ( p ) => readFileSync( p, 'utf8' ) ).join( '|' );
				writeFileSync( finalOut, combined );
				return { concatMs: 3, outputPath: finalOut };

			};

			const res = await renderManifest( {
				manifestPath,
				rootDir: tmpDir,
				pagePath: '/examples/scene.html?foo=1&mode=cine',
				outputPath,
				maxChunkFrames: 40,
				renderChunk: mockRenderChunk,
				concatChunks: mockConcatChunks,
				onChunkProgress: ( ev ) => progressEvents.push( ev )
			} );

			// 60 frames (shot_01) -> [0..39], [40..59]; 45 frames (shot_02) -> [60..99], [100..104]
			assert.strictEqual( renderCalls.length, 4 );
			assert.strictEqual( progressEvents.length, 4 );
			assert.strictEqual( concatCalls.length, 1 );

			const expected = [
				{ shot: 'shot_01_intro', from: 0, to: 39, bitrate: 25000000, chunkId: 'chunk_000_shot_01_intro_0_39' },
				{ shot: 'shot_01_intro', from: 40, to: 59, bitrate: 25000000, chunkId: 'chunk_001_shot_01_intro_40_59' },
				{ shot: 'shot_02_finale', from: 60, to: 99, bitrate: 42000000, chunkId: 'chunk_002_shot_02_finale_60_99' },
				{ shot: 'shot_02_finale', from: 100, to: 104, bitrate: 42000000, chunkId: 'chunk_003_shot_02_finale_100_104' }
			];

			for ( let i = 0; i < expected.length; i ++ ) {

				const call = renderCalls[ i ];
				const exp = expected[ i ];
				assert.strictEqual( call.fromFrame, exp.from );
				assert.strictEqual( call.toFrame, exp.to );
				assert.strictEqual( call.width, 1280 );
				assert.strictEqual( call.height, 720 );
				assert.strictEqual( call.fps, 24 );
				assert.strictEqual( call.bitrate, exp.bitrate );
				assert.strictEqual( call.webgpu, true );
				assert.strictEqual(
					call.pagePath,
					`/examples/scene.html?foo=1&mode=cine&shot=${ exp.shot }&chunk=${ exp.chunkId }`
				);
				assert.strictEqual( progressEvents[ i ].chunkIndex, i );
				assert.strictEqual( progressEvents[ i ].totalChunks, 4 );

			}

			// Concat received all 4 ordered chunk paths inside .rusty3js-chunks
			assert.strictEqual( concatCalls[ 0 ].finalOut, path.resolve( outputPath ) );
			assert.strictEqual( concatCalls[ 0 ].chunkPaths.length, 4 );
			assert.strictEqual(
				readFileSync( outputPath, 'utf8' ),
				'FAKE_MP4_0_39|FAKE_MP4_40_59|FAKE_MP4_60_99|FAKE_MP4_100_104'
			);

			// Temp chunk dir is cleaned up by default (keepChunks: false)
			const chunkDir = path.join( path.dirname( outputPath ), '.rusty3js-chunks' );
			assert.strictEqual( existsSync( chunkDir ), false );

			// Return payload telemetry
			assert.strictEqual( res.outputPath, path.resolve( outputPath ) );
			assert.strictEqual( res.manifestName, 'Test Film' );
			assert.strictEqual( res.totalFrames, 105 );
			assert.strictEqual( res.fps, 24 );
			assert.strictEqual( res.chunks.length, 4 );
			assert.ok( res.totalWallMs >= 0 );
			assert.ok( res.fpsTotal > 0 );

		} finally {

			rmSync( tmpDir, { recursive: true, force: true } );

		}

	} );

	it( 'respects webgl renderer, keepChunks: true, and single-chunk direct copy/move without concat', async () => {

		const tmpDir = mkdtempSync( path.join( os.tmpdir(), 'rusty3js-manifest-keep-' ) );

		try {

			// 1) Multi-chunk with keepChunks: true and renderer: 'webgl'
			const outKeep = path.join( tmpDir, 'keep', 'film.mp4' );
			const webglFlags = [];
			let concatCount = 0;

			await renderManifest( {
				manifest: makeTwoShotManifest( 'webgl' ),
				rootDir: tmpDir,
				pagePath: '/scene.html',
				outputPath: outKeep,
				maxChunkFrames: 100,
				keepChunks: true,
				renderChunk: async ( opts ) => {

					webglFlags.push( opts.webgpu );
					writeFileSync( opts.outputPath, `CHUNK_${ opts.fromFrame }` );
					return { frames: opts.toFrame - opts.fromFrame + 1 };

				},
				concatChunks: ( chunkPaths, finalOut ) => {

					concatCount ++;
					writeFileSync( finalOut, chunkPaths.map( ( p ) => readFileSync( p, 'utf8' ) ).join( '+' ) );
					return { concatMs: 1, outputPath: finalOut };

				}
			} );

			assert.deepStrictEqual( webglFlags, [ false, false ] );
			assert.strictEqual( concatCount, 1 );

			const keptDir = path.join( path.dirname( outKeep ), '.rusty3js-chunks' );
			assert.strictEqual( existsSync( keptDir ), true );
			assert.strictEqual( existsSync( path.join( keptDir, 'chunk_000_shot_01_intro_0_59.mp4' ) ), true );
			assert.strictEqual( existsSync( path.join( keptDir, 'chunk_001_shot_02_finale_60_104.mp4' ) ), true );

			// 2) Single-chunk manifest bypasses concatChunks and moves directly to outputPath
			const singleManifest = {
				name: 'Single Shot',
				width: 640,
				height: 360,
				fps: 30,
				shots: [ { id: 'only_shot', durationFrames: 30 } ]
			};

			const outSingle = path.join( tmpDir, 'single', 'only.mp4' );
			let singleConcatCalled = false;

			const singleRes = await renderManifest( {
				manifest: singleManifest,
				rootDir: tmpDir,
				pagePath: '/single.html?v=2#top',
				outputPath: outSingle,
				maxChunkFrames: 300,
				renderChunk: async ( opts ) => {

					assert.strictEqual( opts.pagePath, '/single.html?v=2&shot=only_shot&chunk=chunk_000_only_shot_0_29#top' );
					writeFileSync( opts.outputPath, 'SINGLE_CHUNK_PAYLOAD' );
					return { frames: 30 };

				},
				concatChunks: () => {

					singleConcatCalled = true;

				}
			} );

			assert.strictEqual( singleConcatCalled, false );
			assert.strictEqual( singleRes.chunks.length, 1 );
			assert.strictEqual( readFileSync( outSingle, 'utf8' ), 'SINGLE_CHUNK_PAYLOAD' );
			assert.strictEqual( existsSync( path.join( path.dirname( outSingle ), '.rusty3js-chunks' ) ), false );

		} finally {

			rmSync( tmpDir, { recursive: true, force: true } );

		}

	} );

} );

describe( 'rusty3js-render CLI manifest & flag parsing', () => {

	it( 'prints updated usage with manifest subcommand and handles --flag=value validation without Chrome', () => {

		const helpRes = spawnSync( process.execPath, [ CLI_PATH ], { encoding: 'utf8' } );
		assert.strictEqual( helpRes.status, 2 );
		assert.ok( helpRes.stderr.includes( 'manifest <film.json>' ) );
		assert.ok( helpRes.stderr.includes( 'video' ) );
		assert.ok( helpRes.stderr.includes( 'stills' ) );

		// Missing --page fails with exit 2
		const noPage = spawnSync( process.execPath, [ CLI_PATH, 'manifest', 'film.json', 'out.mp4', '--max-chunk-frames=120' ], { encoding: 'utf8' } );
		assert.strictEqual( noPage.status, 2 );
		assert.ok( noPage.stderr.includes( '--page' ) );

		// Invalid manifest file exercises plain-Node ShotManifest loading & --page=... parsing
		const tmpDir = mkdtempSync( path.join( os.tmpdir(), 'rusty3js-cli-' ) );

		try {

			const badManifestPath = path.join( tmpDir, 'bad.json' );
			writeFileSync( badManifestPath, JSON.stringify( { name: '', shots: [] } ) );

			const badRes = spawnSync(
				process.execPath,
				[ CLI_PATH, 'manifest', badManifestPath, path.join( tmpDir, 'out.mp4' ), '--page=/scene.html?foo=1', '--max-chunk-frames=100' ],
				{ encoding: 'utf8' }
			);

			assert.strictEqual( badRes.status, 1 );
			assert.ok( badRes.stderr.includes( 'Invalid shot manifest' ), `unexpected stderr: ${ badRes.stderr }` );

		} finally {

			rmSync( tmpDir, { recursive: true, force: true } );

		}

	} );

} );
