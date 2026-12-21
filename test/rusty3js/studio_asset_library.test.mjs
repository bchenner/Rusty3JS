import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { MeshPhysicalMaterial } from 'three';

import {
	STUDIO_SCANNED_MATERIALS,
	STUDIO_SCANNED_HDRIS,
	resolvePolyHavenTextureUrls,
	resolvePolyHavenHDRIUrl,
	resolveAmbientCGUrls,
	searchPolyHavenAssets,
	calibrateMaterialAlbedo,
	createProceduralStudioHDRI,
	loadScannedMaterial,
	loadScannedHDRI,
	downloadStudioPack
} from '../../examples/jsm/scene/StudioAssetLibrary.js';

function createMockFetch( routeMap ) {

	const calls = [];
	const fn = async ( url ) => {

		calls.push( url );
		for ( const [ pattern, payload ] of Object.entries( routeMap ) ) {

			if ( url.includes( pattern ) ) {

				if ( payload instanceof Uint8Array ) {

					return { ok: true, status: 200, arrayBuffer: async () => payload.buffer };

				}

				return { ok: true, status: 200, json: async () => payload };

			}

		}

		return { ok: false, status: 404, json: async () => ( {} ) };

	};

	fn.calls = calls;
	return fn;

}

describe( 'Rusty3JS StudioAssetLibrary — CC0 Scanned PBR & HDRI Bridge', () => {

	it( 'contains ZERO three/webgpu or three/tsl imports', () => {

		const src = fs.readFileSync( 'examples/jsm/scene/StudioAssetLibrary.js', 'utf8' );
		assert.equal( /from\s+['"]three\/(webgpu|tsl)['"]/.test( src ), false );

	} );

	it( 'exposes deeply frozen STUDIO_SCANNED_MATERIALS (12) and STUDIO_SCANNED_HDRIS (8)', () => {

		assert.equal( Object.isFrozen( STUDIO_SCANNED_MATERIALS ), true );
		assert.equal( Object.isFrozen( STUDIO_SCANNED_HDRIS ), true );
		assert.equal( Object.keys( STUDIO_SCANNED_MATERIALS ).length, 12 );
		assert.equal( Object.keys( STUDIO_SCANNED_HDRIS ).length, 8 );
		assert.equal( Object.isFrozen( STUDIO_SCANNED_MATERIALS.WEATHERED_CONCRETE ), true );
		assert.equal( Object.isFrozen( STUDIO_SCANNED_HDRIS.STUDIO_SOFTBOX ), true );

	} );

	it( 'resolves Poly Haven texture URLs across separate Rough+AO and packed ARM bundles', async () => {

		const mockFetch = createMockFetch( {
			'/files/concrete_wall_008': {
				Diffuse: { '2k': { jpg: { url: 'https://dl.polyhaven.org/concrete_diff_2k.jpg' } } },
				nor_gl: { '2k': { jpg: { url: 'https://dl.polyhaven.org/concrete_nor_gl_2k.jpg' } } },
				arm: { '2k': { jpg: { url: 'https://dl.polyhaven.org/concrete_arm_2k.jpg' } } },
				Displacement: { '2k': { png: { url: 'https://dl.polyhaven.org/concrete_disp_2k.png' } } }
			}
		} );

		const res = await resolvePolyHavenTextureUrls( 'concrete_wall_008', { resolution: '2k', fetchFn: mockFetch } );
		assert.equal( res.albedoUrl, 'https://dl.polyhaven.org/concrete_diff_2k.jpg' );
		assert.equal( res.normalUrl, 'https://dl.polyhaven.org/concrete_nor_gl_2k.jpg' );
		assert.equal( res.armUrl, 'https://dl.polyhaven.org/concrete_arm_2k.jpg' );
		assert.equal( res.displacementUrl, 'https://dl.polyhaven.org/concrete_disp_2k.png' );

	} );

	it( 'resolves Poly Haven HDRI and ambientCG URLs cleanly', async () => {

		const mockFetch = createMockFetch( {
			'/files/studio_small_09': {
				hdri: { '2k': { hdr: { url: 'https://dl.polyhaven.org/studio_small_09_2k.hdr' } } }
			},
			'ambientcg.com/api/v2': {
				foundAssets: [ {
					downloadFolders: {
						default: {
							downloadFiletypeCategories: {
								zip: { downloads: [ { attribute: '2K-JPG', downloadLink: 'https://ambientcg.com/get?file=Concrete034_2K-JPG.zip' } ] }
							}
						}
					}
				} ]
			}
		} );

		const hdri = await resolvePolyHavenHDRIUrl( 'studio_small_09', { resolution: '2k', fetchFn: mockFetch } );
		assert.equal( hdri.url, 'https://dl.polyhaven.org/studio_small_09_2k.hdr' );
		assert.equal( hdri.format, 'hdr' );

		const acg = await resolveAmbientCGUrls( 'Concrete034', { resolution: '2k', fetchFn: mockFetch } );
		assert.equal( acg.downloadUrl, 'https://ambientcg.com/get?file=Concrete034_2K-JPG.zip' );

	} );

	it( 'clamps dielectric pure-black and blown-white albedos to [30..240] sRGB while preserving metals', () => {

		const blackDielectric = new MeshPhysicalMaterial( { color: 0x000000, metalness: 0.0 } );
		const rBlack = calibrateMaterialAlbedo( blackDielectric );
		assert.equal( rBlack.clamped, true );
		assert.ok( rBlack.calibratedLuminance >= 29.5 && rBlack.calibratedLuminance <= 31 );

		const whiteDielectric = new MeshPhysicalMaterial( { color: 0xffffff, metalness: 0.0 } );
		const rWhite = calibrateMaterialAlbedo( whiteDielectric );
		assert.equal( rWhite.clamped, true );
		assert.ok( rWhite.calibratedLuminance <= 241 );

		const goldMetal = new MeshPhysicalMaterial( { color: 0xffffff, metalness: 0.95 } );
		const rMetal = calibrateMaterialAlbedo( goldMetal );
		assert.equal( rMetal.isMetallic, true );
		assert.equal( rMetal.clamped, false );

	} );

	it( 'caches downloaded PBR maps on local disk in Node and hits cache on second load', async () => {

		const tmpDir = fs.mkdtempSync( path.join( os.tmpdir(), 'rusty3js-assets-' ) );

		try {

			const fakeJpg = new Uint8Array( [ 0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4 ] );
			const mockFetch = createMockFetch( {
				'/files/concrete_wall_008': {
					Diffuse: { '2k': { jpg: { url: 'https://cdn.example/diff.jpg' } } },
					nor_gl: { '2k': { jpg: { url: 'https://cdn.example/nor.jpg' } } }
				},
				'cdn.example/diff.jpg': fakeJpg,
				'cdn.example/nor.jpg': fakeJpg
			} );

			const first = await loadScannedMaterial( 'WEATHERED_CONCRETE', { cacheDir: tmpDir, fetchFn: mockFetch } );
			assert.equal( first.source, 'polyhaven' );
			assert.equal( first.cached, false );
			assert.ok( fs.existsSync( first.localFiles.albedo ) );
			first.dispose();

			const second = await loadScannedMaterial( 'WEATHERED_CONCRETE', { cacheDir: tmpDir, fetchFn: mockFetch } );
			assert.equal( second.cached, true );
			second.dispose();

		} finally {

			fs.rmSync( tmpDir, { recursive: true, force: true } );

		}

	} );

	it( 'gracefully falls back to calibrated MicroDetailPBR and multi-softbox HDRI when offline', async () => {

		const failFetch = async () => {

			throw new Error( 'network offline' );

		};

		const matRes = await loadScannedMaterial( 'TRAVERTINE_STONE', { fetchFn: failFetch, fallbackSize: 64 } );
		assert.equal( matRes.source, 'procedural_fallback' );
		assert.ok( matRes.material.isMeshPhysicalMaterial );
		assert.ok( matRes.textures.map );
		matRes.dispose();

		const hdriRes = await loadScannedHDRI( 'STUDIO_SOFTBOX', { fetchFn: failFetch, fallbackWidth: 64, fallbackHeight: 32 } );
		assert.equal( hdriRes.source, 'procedural_fallback' );
		assert.ok( hdriRes.texture.isDataTexture );
		hdriRes.dispose();

		const searchOffline = await searchPolyHavenAssets( 'concrete', { offlineOnly: true } );
		assert.ok( searchOffline.length >= 2 );

		const procHdri = createProceduralStudioHDRI( { mood: 'GOLDEN_HOUR', width: 64, height: 32 } );
		let peak = 0;
		for ( let i = 0; i < procHdri.image.data.length; i += 4 ) {

			if ( procHdri.image.data[ i ] > peak ) peak = procHdri.image.data[ i ];

		}

		assert.ok( peak > 2.0, `Expected HDR dynamic range > 2.0, got ${ peak }` );
		procHdri.dispose();

	} );

	it( 'downloadStudioPack writes manifest.json cleanly offline', async () => {

		const tmpDir = fs.mkdtempSync( path.join( os.tmpdir(), 'rusty3js-pack-' ) );

		try {

			const pack = await downloadStudioPack( [ 'WEATHERED_CONCRETE' ], {
				outDir: tmpDir,
				hdris: [ 'STUDIO_SOFTBOX' ],
				fetchFn: async () => {

					throw new Error( 'offline' );

				}
			} );
			assert.ok( fs.existsSync( pack.manifestPath ) );
			const manifest = JSON.parse( fs.readFileSync( pack.manifestPath, 'utf8' ) );
			assert.equal( manifest.materials.WEATHERED_CONCRETE.source, 'procedural_fallback' );
			assert.equal( manifest.hdris.STUDIO_SOFTBOX.source, 'procedural_fallback' );

		} finally {

			fs.rmSync( tmpDir, { recursive: true, force: true } );

		}

	} );

} );
