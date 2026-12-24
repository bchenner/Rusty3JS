/**
 * CC0 Real-World Scanned PBR Material & 360-Degree HDRI Asset Library for Rusty3JS.
 *
 * Bridges public-domain (CC0 1.0) photogrammetry texture & HDRI libraries (**Poly Haven**
 * and **ambientCG**) into Three.js `MeshPhysicalMaterial` and equirectangular HDR environment
 * textures, with automatic local disk caching in Node.js, strict physical albedo calibration
 * (`30..240` sRGB for dielectrics), and seamless procedural fallback when offline.
 *
 * Pure core Three.js (`three`) — zero `three/webgpu` or `three/tsl` imports. Runs cleanly
 * in WebGL2 (PatchWork Animate), WebGPU, and Node.js.
 *
 * @module StudioAssetLibrary
 */

import {
	DataTexture,
	EquirectangularReflectionMapping,
	FloatType,
	LinearFilter,
	LinearMipmapLinearFilter,
	LinearSRGBColorSpace,
	MeshPhysicalMaterial,
	NoColorSpace,
	RGBAFormat,
	RepeatWrapping,
	SRGBColorSpace,
	TextureLoader,
	Vector2
} from 'three';

import { createMicroPBRMaterial } from './MicroDetailPBR.js';

const POLYHAVEN_API_BASE = 'https://api.polyhaven.com';
const AMBIENTCG_API_BASE = 'https://ambientcg.com/api/v2/full_json';
const VALID_RESOLUTIONS = [ '1k', '2k', '4k', '8k' ];

function _deepFreeze( obj ) {

	if ( ! obj || typeof obj !== 'object' ) return obj;
	Object.freeze( obj );
	const keys = Object.keys( obj );

	for ( let i = 0; i < keys.length; i ++ ) {

		_deepFreeze( obj[ keys[ i ] ] );

	}

	return obj;

}

function _clamp( v, lo, hi ) {

	return v < lo ? lo : ( v > hi ? hi : v );

}

function _linearToSrgbByte( c ) {

	const lin = _clamp( c, 0, 1 );
	const s = lin <= 0.0031308 ? lin * 12.92 : 1.055 * Math.pow( lin, 1 / 2.4 ) - 0.055;
	return _clamp( Math.round( s * 255 ), 0, 255 );

}

function _srgbByteToLinear( b ) {

	const s = _clamp( b / 255, 0, 1 );
	return s <= 0.04045 ? s / 12.92 : Math.pow( ( s + 0.055 ) / 1.055, 2.4 );

}

/**
 * Curated CC0 real-world scanned PBR material catalog (Poly Haven IDs + physical defaults
 * + automatic offline `MicroDetailPBR` fallback presets).
 *
 * @constant
 */
const STUDIO_SCANNED_MATERIALS = _deepFreeze( {
	WEATHERED_CONCRETE: {
		id: 'WEATHERED_CONCRETE',
		polyHavenId: 'concrete_wall_008',
		category: 'CONCRETE',
		fallback: 'BOARD_FORMED_CONCRETE',
		roughness: 1.0,
		metalness: 0.0,
		normalScale: 1.05,
		displacementScale: 0.018
	},
	RAW_PLANK_CONCRETE: {
		id: 'RAW_PLANK_CONCRETE',
		polyHavenId: 'concrete_layers_02',
		category: 'CONCRETE',
		fallback: 'BOARD_FORMED_CONCRETE',
		roughness: 1.0,
		metalness: 0.0,
		normalScale: 1.15,
		displacementScale: 0.022
	},
	TRAVERTINE_STONE: {
		id: 'TRAVERTINE_STONE',
		polyHavenId: 'stone_tiles_02',
		category: 'STONE',
		fallback: 'TRAVERTINE_ASHLAR',
		roughness: 1.0,
		metalness: 0.0,
		normalScale: 1.0,
		displacementScale: 0.015
	},
	DARK_WALNUT_PLANKS: {
		id: 'DARK_WALNUT_PLANKS',
		polyHavenId: 'dark_wood',
		category: 'WOOD',
		fallback: 'DARK_WALNUT_WOOD',
		roughness: 1.0,
		metalness: 0.0,
		normalScale: 0.9,
		displacementScale: 0.01
	},
	OAK_PARQUET: {
		id: 'OAK_PARQUET',
		polyHavenId: 'wood_floor_deck',
		category: 'WOOD',
		fallback: 'DARK_WALNUT_WOOD',
		roughness: 1.0,
		metalness: 0.0,
		normalScale: 0.95,
		displacementScale: 0.012
	},
	AGED_BRICK_WALL: {
		id: 'AGED_BRICK_WALL',
		polyHavenId: 'red_brick',
		category: 'BRICK',
		fallback: 'TRAVERTINE_ASHLAR',
		roughness: 1.0,
		metalness: 0.0,
		normalScale: 1.25,
		displacementScale: 0.028
	},
	WET_COBBLESTONE: {
		id: 'WET_COBBLESTONE',
		polyHavenId: 'cobblestone_05',
		category: 'STONE',
		fallback: 'TRAVERTINE_ASHLAR',
		roughness: 0.85,
		metalness: 0.0,
		normalScale: 1.3,
		displacementScale: 0.032
	},
	HAMMERED_IRON: {
		id: 'HAMMERED_IRON',
		polyHavenId: 'metal_plate',
		category: 'METAL',
		fallback: 'HAMMERED_ANTIQUE_BRONZE',
		roughness: 1.0,
		metalness: 0.92,
		normalScale: 1.0,
		displacementScale: 0.012
	},
	RUSTY_STEEL: {
		id: 'RUSTY_STEEL',
		polyHavenId: 'rusty_metal_02',
		category: 'METAL',
		fallback: 'HAMMERED_ANTIQUE_BRONZE',
		roughness: 1.0,
		metalness: 0.78,
		normalScale: 1.15,
		displacementScale: 0.018
	},
	BRUSHED_METAL: {
		id: 'BRUSHED_METAL',
		polyHavenId: 'blue_metal_plate',
		category: 'METAL',
		fallback: 'BRUSHED_TITANIUM',
		roughness: 1.0,
		metalness: 0.94,
		normalScale: 0.85,
		displacementScale: 0.008
	},
	WOVEN_FABRIC: {
		id: 'WOVEN_FABRIC',
		polyHavenId: 'fabric_pattern_07',
		category: 'FABRIC',
		fallback: 'CARBON_FIBER_TWILL',
		roughness: 1.0,
		metalness: 0.0,
		normalScale: 1.0,
		displacementScale: 0.01
	},
	MOSSY_ROCK: {
		id: 'MOSSY_ROCK',
		polyHavenId: 'rock_07',
		category: 'STONE',
		fallback: 'TRAVERTINE_ASHLAR',
		roughness: 1.0,
		metalness: 0.0,
		normalScale: 1.35,
		displacementScale: 0.035
	}
} );

/**
 * Curated CC0 360-degree HDRI environment lighting catalog (Poly Haven IDs + studio moods).
 *
 * @constant
 */
const STUDIO_SCANNED_HDRIS = _deepFreeze( {
	STUDIO_SOFTBOX: {
		id: 'STUDIO_SOFTBOX',
		polyHavenId: 'studio_small_09',
		mood: 'STUDIO',
		defaultIntensity: 1.0
	},
	PHOTO_LOFT: {
		id: 'PHOTO_LOFT',
		polyHavenId: 'photo_studio_loft_hall',
		mood: 'STUDIO',
		defaultIntensity: 0.95
	},
	WARM_STUDIO: {
		id: 'WARM_STUDIO',
		polyHavenId: 'brown_photostudio_02',
		mood: 'STUDIO',
		defaultIntensity: 1.0
	},
	OVERCAST_DAYLIGHT: {
		id: 'OVERCAST_DAYLIGHT',
		polyHavenId: 'kloofendal_48d_partly_cloudy_puresky',
		mood: 'DAYLIGHT',
		defaultIntensity: 0.9
	},
	GOLDEN_DAWN: {
		id: 'GOLDEN_DAWN',
		polyHavenId: 'kiara_1_dawn',
		mood: 'GOLDEN_HOUR',
		defaultIntensity: 1.0
	},
	VENICE_SUNSET: {
		id: 'VENICE_SUNSET',
		polyHavenId: 'venice_sunset',
		mood: 'SUNSET',
		defaultIntensity: 0.95
	},
	FOUNDRY_WORKSHOP: {
		id: 'FOUNDRY_WORKSHOP',
		polyHavenId: 'industrial_workshop_foundry',
		mood: 'INDUSTRIAL',
		defaultIntensity: 0.85
	},
	NIGHT_SKY: {
		id: 'NIGHT_SKY',
		polyHavenId: 'moonless_golf',
		mood: 'NIGHT',
		defaultIntensity: 0.6
	}
} );

function _normalizeResolution( res ) {

	const key = String( res || '2k' ).toLowerCase();
	return VALID_RESOLUTIONS.includes( key ) ? key : '2k';

}

function _isNodeEnv() {

	return typeof process !== 'undefined' && Boolean( process.versions && process.versions.node );

}

async function _fetchJsonWithTimeout( url, options = {} ) {

	const fetchFn = typeof options.fetchFn === 'function' ? options.fetchFn : globalThis.fetch;

	if ( typeof fetchFn !== 'function' ) {

		throw new Error( 'StudioAssetLibrary: fetch is not available in this runtime.' );

	}

	const timeoutMs = Number.isFinite( options.timeoutMs ) && options.timeoutMs > 0 ? options.timeoutMs : 8000;
	const controller = typeof AbortController === 'function' ? new AbortController() : null;
	let timer = null;

	if ( controller ) {

		timer = setTimeout( () => controller.abort(), timeoutMs );

	}

	try {

		const response = await fetchFn( url, {
			headers: { 'User-Agent': 'Rusty3JS/0.10.0 (CC0 StudioAssetLibrary)' },
			signal: controller ? controller.signal : undefined
		} );

		if ( ! response || ! response.ok ) {

			const status = response ? response.status : 'NO_RESPONSE';
			throw new Error( `StudioAssetLibrary: HTTP ${ status } fetching ${ url }` );

		}

		return await response.json();

	} finally {

		if ( timer !== null ) clearTimeout( timer );

	}

}

function _extractMapUrl( mapSection, resolution, preferredFormats = [ 'jpg', 'png', 'exr' ] ) {

	if ( ! mapSection || typeof mapSection !== 'object' ) return null;

	const order = [ resolution, '2k', '1k', '4k' ];

	for ( let r = 0; r < order.length; r ++ ) {

		const bucket = mapSection[ order[ r ] ];
		if ( ! bucket || typeof bucket !== 'object' ) continue;

		for ( let f = 0; f < preferredFormats.length; f ++ ) {

			const entry = bucket[ preferredFormats[ f ] ];
			if ( entry && typeof entry.url === 'string' && entry.url.length > 0 ) {

				return { url: entry.url, resolution: order[ r ], format: preferredFormats[ f ] };

			}

		}

		const fallbackKey = Object.keys( bucket )[ 0 ];
		if ( fallbackKey && bucket[ fallbackKey ] && typeof bucket[ fallbackKey ].url === 'string' ) {

			return { url: bucket[ fallbackKey ].url, resolution: order[ r ], format: fallbackKey };

		}

	}

	return null;

}

/**
 * Resolves direct CC0 PBR texture map URLs from Poly Haven's public API.
 *
 * Supports both separate `Rough` + `AO` maps and channel-packed `arm` (`R=AO, G=Roughness, B=Metalness`) maps.
 *
 * @param {string} polyHavenId - Poly Haven material ID (e.g. `'concrete_wall_008'`).
 * @param {Object} [options={}] - Resolution and fetch options.
 * @param {string} [options.resolution='2k'] - Preferred resolution (`'1k'`, `'2k'`, `'4k'`, `'8k'`).
 * @param {Function} [options.fetchFn] - Optional injectable `fetch` function for testing/mocking.
 * @param {number} [options.timeoutMs=8000] - Request timeout in milliseconds.
 * @return {Promise<Object>} Resolved map URL bundle `{ polyHavenId, resolution, albedoUrl, normalUrl, roughnessUrl, aoUrl, armUrl, displacementUrl, metalnessUrl }`.
 */
async function resolvePolyHavenTextureUrls( polyHavenId, options = {} ) {

	const resolution = _normalizeResolution( options.resolution );
	const data = await _fetchJsonWithTimeout( `${ POLYHAVEN_API_BASE }/files/${ encodeURIComponent( polyHavenId ) }`, options );

	const albedo = _extractMapUrl( data.Diffuse || data.albedo || data.col_01, resolution, [ 'jpg', 'png' ] );
	const normal = _extractMapUrl( data.nor_gl || data.Normal, resolution, [ 'jpg', 'png', 'exr' ] );
	const rough = _extractMapUrl( data.Rough || data.rough_ao, resolution, [ 'jpg', 'png' ] );
	const ao = _extractMapUrl( data.AO || data.ao, resolution, [ 'jpg', 'png' ] );
	const arm = _extractMapUrl( data.arm || data.ARM, resolution, [ 'jpg', 'png' ] );
	const disp = _extractMapUrl( data.Displacement || data.bump, resolution, [ 'png', 'jpg', 'exr' ] );
	const metal = _extractMapUrl( data.Metal || data.metal, resolution, [ 'jpg', 'png' ] );

	return {
		polyHavenId,
		resolution: ( albedo && albedo.resolution ) || resolution,
		albedoUrl: albedo ? albedo.url : null,
		normalUrl: normal ? normal.url : null,
		roughnessUrl: rough ? rough.url : null,
		aoUrl: ao ? ao.url : null,
		armUrl: arm ? arm.url : null,
		displacementUrl: disp ? disp.url : null,
		metalnessUrl: metal ? metal.url : null
	};

}

/**
 * Resolves a direct CC0 360-degree `.hdr` or `.exr` URL from Poly Haven's public API.
 *
 * @param {string} polyHavenId - Poly Haven HDRI ID (e.g. `'studio_small_09'`).
 * @param {Object} [options={}] - Resolution, format, and fetch options.
 * @param {string} [options.resolution='2k'] - Preferred resolution (`'1k'`, `'2k'`, `'4k'`).
 * @param {string} [options.format='hdr'] - Preferred format (`'hdr'` or `'exr'`).
 * @param {Function} [options.fetchFn] - Optional injectable `fetch` function.
 * @return {Promise<{ polyHavenId: string, resolution: string, format: string, url: string }>} Resolved HDRI download info.
 */
async function resolvePolyHavenHDRIUrl( polyHavenId, options = {} ) {

	const resolution = _normalizeResolution( options.resolution );
	const prefFormat = String( options.format || 'hdr' ).toLowerCase();
	const formats = prefFormat === 'exr' ? [ 'exr', 'hdr' ] : [ 'hdr', 'exr' ];
	const data = await _fetchJsonWithTimeout( `${ POLYHAVEN_API_BASE }/files/${ encodeURIComponent( polyHavenId ) }`, options );

	const found = _extractMapUrl( data.hdri, resolution, formats );

	if ( ! found ) {

		throw new Error( `StudioAssetLibrary: No HDRI download found for "${ polyHavenId }".` );

	}

	return {
		polyHavenId,
		resolution: found.resolution,
		format: found.format,
		url: found.url
	};

}

/**
 * Queries ambientCG's public CC0 v2 JSON API for a PBR material archive URL.
 *
 * @param {string} assetId - ambientCG asset ID (e.g. `'Concrete034'`).
 * @param {Object} [options={}] - Resolution and fetch options.
 * @return {Promise<{ assetId: string, resolution: string, downloadUrl: (string|null) }>} Resolved archive info.
 */
async function resolveAmbientCGUrls( assetId, options = {} ) {

	const resUpper = _normalizeResolution( options.resolution ).toUpperCase();
	const url = `${ AMBIENTCG_API_BASE }?id=${ encodeURIComponent( assetId ) }&include=downloadData`;
	const data = await _fetchJsonWithTimeout( url, options );

	const asset = data && Array.isArray( data.foundAssets ) ? data.foundAssets[ 0 ] : null;
	const downloads = asset && asset.downloadFolders && asset.downloadFolders.default && asset.downloadFolders.default.downloadFiletypeCategories
		? asset.downloadFolders.default.downloadFiletypeCategories.zip?.downloads || []
		: [];

	const match = downloads.find( ( d ) => String( d.attribute || '' ).toUpperCase().includes( resUpper ) ) || downloads[ 0 ] || null;

	return {
		assetId,
		resolution: resUpper.toLowerCase(),
		downloadUrl: match ? match.downloadLink : null
	};

}

/**
 * Searches Poly Haven's live CC0 asset catalog or filters the curated offline catalog.
 *
 * @param {string} query - Search keyword (e.g. `'concrete'`, `'studio'`, `'wood'`).
 * @param {Object} [options={}] - Search options.
 * @param {('textures'|'hdris')} [options.type='textures'] - Asset type.
 * @param {boolean} [options.offlineOnly=false] - Skip live API and search curated catalog only.
 * @param {number} [options.limit=20] - Maximum returned results.
 * @param {Function} [options.fetchFn] - Optional injectable `fetch`.
 * @return {Promise<Array<{ id: string, name: string, source: string, categories: Array<string> }>>} Matching assets.
 */
async function searchPolyHavenAssets( query = '', options = {} ) {

	const q = String( query || '' ).trim().toLowerCase();
	const type = options.type === 'hdris' ? 'hdris' : 'textures';
	const limit = Math.max( 1, Math.floor( options.limit || 20 ) );

	const filterOffline = () => {

		const catalog = type === 'hdris' ? STUDIO_SCANNED_HDRIS : STUDIO_SCANNED_MATERIALS;
		const items = Object.values( catalog ).filter( ( item ) => {

			if ( ! q ) return true;
			const hay = `${ item.id } ${ item.polyHavenId } ${ item.category || item.mood || '' }`.toLowerCase();
			return hay.includes( q );

		} );

		return items.slice( 0, limit ).map( ( item ) => ( {
			id: item.polyHavenId,
			studioKey: item.id,
			name: item.id,
			source: 'curated_offline',
			categories: [ item.category || item.mood || type ]
		} ) );

	};

	if ( options.offlineOnly ) return filterOffline();

	try {

		const data = await _fetchJsonWithTimeout( `${ POLYHAVEN_API_BASE }/assets?t=${ type }`, options );
		const results = [];
		const keys = Object.keys( data || {} );

		for ( let i = 0; i < keys.length && results.length < limit; i ++ ) {

			const id = keys[ i ];
			const entry = data[ id ] || {};
			const cats = Array.isArray( entry.categories ) ? entry.categories : [];
			const tags = Array.isArray( entry.tags ) ? entry.tags : [];
			const hay = `${ id } ${ entry.name || '' } ${ cats.join( ' ' ) } ${ tags.join( ' ' ) }`.toLowerCase();

			if ( ! q || hay.includes( q ) ) {

				results.push( {
					id,
					name: entry.name || id,
					source: 'polyhaven',
					categories: cats
				} );

			}

		}

		return results;

	} catch {

		return filterOffline();

	}

}

/**
 * Validates and clamps a dielectric material's diffuse albedo into physically plausible
 * studio sRGB reflectance bounds (`[30..240]` sRGB by default; avoids impossible pure black
 * or blown-out 100% reflectance white). Preserves metallic `F0` colors unchanged.
 *
 * @param {Object} material - Three.js `Material` with a `.color` property.
 * @param {Object} [options={}] - Calibration bounds.
 * @param {number} [options.minSrgb=30] - Minimum sRGB luminance byte for dielectrics.
 * @param {number} [options.maxSrgb=240] - Maximum sRGB luminance byte for dielectrics.
 * @param {boolean} [options.mutate=true] - Apply clamped color directly onto `material.color`.
 * @return {{ clamped: boolean, isMetallic: boolean, originalLuminance: number, calibratedLuminance: number }} Diagnostic report.
 */
function calibrateMaterialAlbedo( material, options = {} ) {

	const minSrgb = options.minSrgb !== undefined ? _clamp( Number( options.minSrgb ), 0, 255 ) : 30;
	const maxSrgb = options.maxSrgb !== undefined ? _clamp( Number( options.maxSrgb ), minSrgb, 255 ) : 240;
	const mutate = options.mutate !== false;

	if ( ! material || ! material.color ) {

		return { clamped: false, isMetallic: false, originalLuminance: 0, calibratedLuminance: 0 };

	}

	const isMetallic = typeof material.metalness === 'number' && material.metalness >= 0.5;
	const rS = _linearToSrgbByte( material.color.r );
	const gS = _linearToSrgbByte( material.color.g );
	const bS = _linearToSrgbByte( material.color.b );
	const origLum = 0.2126 * rS + 0.7152 * gS + 0.0722 * bS;

	if ( isMetallic ) {

		return { clamped: false, isMetallic: true, originalLuminance: origLum, calibratedLuminance: origLum };

	}

	let newR = rS;
	let newG = gS;
	let newB = bS;
	let clamped = false;

	if ( origLum < minSrgb ) {

		clamped = true;

		if ( origLum < 1e-3 ) {

			newR = minSrgb;
			newG = minSrgb;
			newB = minSrgb;

		} else {

			const scale = minSrgb / origLum;
			newR = _clamp( Math.round( rS * scale ), minSrgb, maxSrgb );
			newG = _clamp( Math.round( gS * scale ), minSrgb, maxSrgb );
			newB = _clamp( Math.round( bS * scale ), minSrgb, maxSrgb );

		}

	} else if ( origLum > maxSrgb ) {

		clamped = true;
		const scale = maxSrgb / origLum;
		newR = _clamp( Math.round( rS * scale ), 0, maxSrgb );
		newG = _clamp( Math.round( gS * scale ), 0, maxSrgb );
		newB = _clamp( Math.round( bS * scale ), 0, maxSrgb );

	}

	const calLum = 0.2126 * newR + 0.7152 * newG + 0.0722 * newB;

	if ( clamped && mutate ) {

		material.color.setRGB(
			_srgbByteToLinear( newR ),
			_srgbByteToLinear( newG ),
			_srgbByteToLinear( newB )
		);

	}

	return {
		clamped,
		isMetallic: false,
		originalLuminance: origLum,
		calibratedLuminance: calLum
	};

}

function _parseRepeat( repeat ) {

	if ( Array.isArray( repeat ) && repeat.length >= 2 ) return [ Number( repeat[ 0 ] ) || 1, Number( repeat[ 1 ] ) || 1 ];
	if ( typeof repeat === 'number' && Number.isFinite( repeat ) ) return [ repeat, repeat ];
	if ( repeat && typeof repeat === 'object' ) return [ Number( repeat.x ) || 1, Number( repeat.y ) || 1 ];
	return [ 1, 1 ];

}

function _configureTexture( tex, isSrgb, repeatX, repeatY, anisotropy ) {

	if ( ! tex ) return null;
	tex.wrapS = RepeatWrapping;
	tex.wrapT = RepeatWrapping;
	tex.repeat.set( repeatX, repeatY );
	tex.anisotropy = anisotropy;
	tex.generateMipmaps = true;
	tex.minFilter = LinearMipmapLinearFilter;
	tex.magFilter = LinearFilter;
	tex.colorSpace = isSrgb ? SRGBColorSpace : NoColorSpace;
	tex.needsUpdate = true;
	return tex;

}

async function _loadTextureUrlBrowser( url, isSrgb, repeatX, repeatY, anisotropy ) {

	if ( ! url || typeof TextureLoader !== 'function' ) return null;

	const loader = new TextureLoader();
	loader.setCrossOrigin( 'anonymous' );

	const tex = await new Promise( ( resolve, reject ) => {

		loader.load( url, resolve, undefined, reject );

	} );

	return _configureTexture( tex, isSrgb, repeatX, repeatY, anisotropy );

}

async function _cacheFileInNode( url, localFilePath, fetchFn, timeoutMs ) {

	const fs = await import( 'node:fs/promises' );
	const pathMod = await import( 'node:path' );

	try {

		const st = await fs.stat( localFilePath );
		if ( st && st.size > 0 ) return { localPath: localFilePath, fromCache: true };

	} catch { /* cache miss */ }

	const fn = typeof fetchFn === 'function' ? fetchFn : globalThis.fetch;
	if ( typeof fn !== 'function' ) throw new Error( 'No fetch function available for disk cache.' );

	const controller = typeof AbortController === 'function' ? new AbortController() : null;
	const timer = controller ? setTimeout( () => controller.abort(), timeoutMs || 8000 ) : null;

	try {

		const res = await fn( url, {
			headers: { 'User-Agent': 'Rusty3JS/0.10.0 (CC0 StudioAssetLibrary)' },
			signal: controller ? controller.signal : undefined
		} );

		if ( ! res || ! res.ok ) throw new Error( `HTTP ${ res ? res.status : 'ERR' } downloading ${ url }` );
		const buf = Buffer.from( await res.arrayBuffer() );
		await fs.mkdir( pathMod.dirname( localFilePath ), { recursive: true } );
		await fs.writeFile( localFilePath, buf );
		return { localPath: localFilePath, fromCache: false };

	} finally {

		if ( timer !== null ) clearTimeout( timer );

	}

}

/**
 * Creates a calibrated equirectangular HDR studio softbox `DataTexture` fallback (float RGBA)
 * with realistic warm overhead key softbox, cool fill bounce, rim accent strip, and grounded floor —
 * dramatically richer for metallic/roughness reflections than a flat 2-color gradient.
 *
 * @param {Object} [options={}] - Environment preset options.
 * @param {string} [options.mood='STUDIO'] - Studio lighting mood (`'STUDIO'`, `'DAYLIGHT'`, `'GOLDEN_HOUR'`, `'INDUSTRIAL'`, `'NIGHT'`).
 * @param {number} [options.width=128] - Equirectangular width.
 * @param {number} [options.height=64] - Equirectangular height.
 * @param {number} [options.exposure=1.0] - Global luminance multiplier.
 * @return {DataTexture} Equirectangular HDR `DataTexture`.
 */
function createProceduralStudioHDRI( options = {} ) {

	const width = Math.max( 32, Math.floor( options.width || 128 ) );
	const height = Math.max( 16, Math.floor( options.height || 64 ) );
	const mood = String( options.mood || 'STUDIO' ).toUpperCase();
	const exposure = Number.isFinite( options.exposure ) ? options.exposure : 1.0;

	const data = new Float32Array( width * height * 4 );

	const palettes = {
		STUDIO: { sky: [ 0.24, 0.27, 0.32 ], floor: [ 0.08, 0.08, 0.09 ], key: [ 5.8, 5.4, 4.9 ], rim: [ 2.6, 3.2, 4.4 ] },
		DAYLIGHT: { sky: [ 0.48, 0.62, 0.85 ], floor: [ 0.14, 0.13, 0.11 ], key: [ 8.5, 8.1, 7.2 ], rim: [ 1.8, 2.2, 2.9 ] },
		GOLDEN_HOUR: { sky: [ 0.35, 0.42, 0.62 ], floor: [ 0.11, 0.09, 0.07 ], key: [ 9.5, 5.6, 2.6 ], rim: [ 1.6, 2.1, 3.6 ] },
		SUNSET: { sky: [ 0.30, 0.25, 0.48 ], floor: [ 0.09, 0.07, 0.06 ], key: [ 8.8, 4.1, 1.9 ], rim: [ 1.8, 1.4, 2.8 ] },
		INDUSTRIAL: { sky: [ 0.14, 0.16, 0.20 ], floor: [ 0.06, 0.05, 0.05 ], key: [ 6.2, 4.4, 2.6 ], rim: [ 2.2, 2.9, 3.8 ] },
		NIGHT: { sky: [ 0.04, 0.06, 0.12 ], floor: [ 0.02, 0.02, 0.03 ], key: [ 1.6, 2.1, 3.4 ], rim: [ 0.8, 1.1, 1.8 ] }
	};
	const pal = palettes[ mood ] || palettes.STUDIO;

	for ( let y = 0; y < height; y ++ ) {

		const v = ( y + 0.5 ) / height; // 0 = bottom, 1 = top (DataTexture flipY = false)
		const theta = ( 1 - v ) * Math.PI; // 0 = zenith, PI = nadir
		const sinT = Math.sin( theta );
		const dirY = Math.cos( theta );

		for ( let x = 0; x < width; x ++ ) {

			const u = ( x + 0.5 ) / width;
			const phi = u * Math.PI * 2;
			const dirX = sinT * Math.cos( phi );
			const dirZ = sinT * Math.sin( phi );

			const upT = _clamp( dirY * 0.5 + 0.5, 0, 1 );
			const hemi = upT * upT * ( 3 - 2 * upT );
			let r = pal.floor[ 0 ] + ( pal.sky[ 0 ] - pal.floor[ 0 ] ) * hemi;
			let g = pal.floor[ 1 ] + ( pal.sky[ 1 ] - pal.floor[ 1 ] ) * hemi;
			let b = pal.floor[ 2 ] + ( pal.sky[ 2 ] - pal.floor[ 2 ] ) * hemi;

			// Softbox 1: High-angle warm key panel (creates crisp rectangular specular reflections on metals/glass!)
			const kDot = dirX * 0.52 + dirY * 0.68 + dirZ * 0.52;
			if ( kDot > 0.74 ) {

				const kW = Math.pow( _clamp( ( kDot - 0.74 ) / 0.26, 0, 1 ), 1.6 );
				r += pal.key[ 0 ] * kW;
				g += pal.key[ 1 ] * kW;
				b += pal.key[ 2 ] * kW;

			}

			// Softbox 2: Opposing cool vertical rim strip light
			const rDot = dirX * - 0.74 + dirY * 0.34 + dirZ * - 0.58;
			if ( rDot > 0.78 ) {

				const rW = Math.pow( _clamp( ( rDot - 0.78 ) / 0.22, 0, 1 ), 1.4 );
				r += pal.rim[ 0 ] * rW;
				g += pal.rim[ 1 ] * rW;
				b += pal.rim[ 2 ] * rW;

			}

			// Subtle overhead soft bounce ring
			if ( dirY > 0.85 ) {

				const topW = ( dirY - 0.85 ) / 0.15;
				r += pal.sky[ 0 ] * 1.4 * topW;
				g += pal.sky[ 1 ] * 1.4 * topW;
				b += pal.sky[ 2 ] * 1.4 * topW;

			}

			const o = ( y * width + x ) * 4;
			data[ o ] = r * exposure;
			data[ o + 1 ] = g * exposure;
			data[ o + 2 ] = b * exposure;
			data[ o + 3 ] = 1.0;

		}

	}

	const tex = new DataTexture( data, width, height, RGBAFormat, FloatType );
	tex.mapping = EquirectangularReflectionMapping;
	tex.colorSpace = LinearSRGBColorSpace;
	tex.magFilter = LinearFilter;
	tex.minFilter = LinearFilter;
	tex.needsUpdate = true;
	return tex;

}

/**
 * Loads a real-world CC0 scanned PBR material from Poly Haven (or explicit custom URLs),
 * caching map files locally when running in Node.js and seamlessly falling back to a calibrated
 * procedural `MicroDetailPBR` material if offline.
 *
 * @param {(string|Object)} nameOrConfig - Key in {@link STUDIO_SCANNED_MATERIALS}, raw Poly Haven ID, or explicit URL bundle `{ albedoUrl, normalUrl, roughnessUrl, aoUrl, displacementUrl, metalnessUrl }`.
 * @param {Object} [options={}] - Loading & material options.
 * @return {Promise<{ material: MeshPhysicalMaterial, textures: Object, source: string, assetId: string, resolution: string, cached: boolean, urls: Object, dispose: Function }>} Loaded material handle.
 */
async function loadScannedMaterial( nameOrConfig, options = {} ) {

	const resolution = _normalizeResolution( options.resolution );
	const [ repeatX, repeatY ] = _parseRepeat( options.repeat );
	const anisotropy = Math.max( 1, Math.floor( options.anisotropy || 8 ) );
	const offlineFallback = options.offlineFallback !== false;

	const isCustomObj = nameOrConfig && typeof nameOrConfig === 'object';
	const catalogEntry = ! isCustomObj && typeof nameOrConfig === 'string'
		? STUDIO_SCANNED_MATERIALS[ nameOrConfig.toUpperCase() ] || null
		: null;
	const assetId = isCustomObj
		? ( nameOrConfig.id || 'custom_pbr' )
		: ( catalogEntry ? catalogEntry.polyHavenId : String( nameOrConfig || 'concrete_wall_008' ) );
	const fallbackPreset = ( catalogEntry && catalogEntry.fallback ) || options.fallbackPreset || 'BOARD_FORMED_CONCRETE';

	const normalScaleVal = options.normalScale !== undefined
		? Number( options.normalScale )
		: ( catalogEntry ? catalogEntry.normalScale : 1.0 );
	const dispScaleVal = options.displacementScale !== undefined
		? Number( options.displacementScale )
		: ( catalogEntry ? catalogEntry.displacementScale : 0.015 );
	const metalnessVal = options.metalness !== undefined
		? Number( options.metalness )
		: ( catalogEntry ? catalogEntry.metalness : 0.0 );
	const roughnessVal = options.roughness !== undefined
		? Number( options.roughness )
		: ( catalogEntry ? catalogEntry.roughness : 1.0 );

	let urls = null;
	const source = isCustomObj ? 'custom' : 'polyhaven';
	let cached = false;
	const localFiles = {};

	try {

		if ( options.offlineOnly ) {

			throw new Error( 'offlineOnly requested' );

		}

		urls = isCustomObj
			? {
				polyHavenId: assetId,
				resolution,
				albedoUrl: nameOrConfig.albedoUrl || null,
				normalUrl: nameOrConfig.normalUrl || null,
				roughnessUrl: nameOrConfig.roughnessUrl || null,
				aoUrl: nameOrConfig.aoUrl || null,
				armUrl: nameOrConfig.armUrl || null,
				displacementUrl: nameOrConfig.displacementUrl || null,
				metalnessUrl: nameOrConfig.metalnessUrl || null
			}
			: await resolvePolyHavenTextureUrls( assetId, {
				resolution,
				fetchFn: options.fetchFn,
				timeoutMs: options.timeoutMs
			} );

		// Node.js disk cache for offline studio pipelines
		if ( _isNodeEnv() && options.cacheDir ) {

			const pathMod = await import( 'node:path' );
			const fs = await import( 'node:fs/promises' );
			const baseDir = pathMod.join( options.cacheDir, assetId, urls.resolution || resolution );
			await fs.mkdir( baseDir, { recursive: true } );
			await fs.writeFile( pathMod.join( baseDir, 'meta.json' ), JSON.stringify( urls, null, 2 ) );

			const mapEntries = [
				[ 'albedo', urls.albedoUrl ],
				[ 'normal', urls.normalUrl ],
				[ 'roughness', urls.roughnessUrl ],
				[ 'ao', urls.aoUrl ],
				[ 'arm', urls.armUrl ],
				[ 'displacement', urls.displacementUrl ],
				[ 'metalness', urls.metalnessUrl ]
			];

			let allFromCache = true;
			let cachedAny = false;

			for ( let i = 0; i < mapEntries.length; i ++ ) {

				const [ key, mapUrl ] = mapEntries[ i ];
				if ( ! mapUrl ) continue;
				const ext = pathMod.extname( new URL( mapUrl ).pathname ) || '.jpg';
				const target = pathMod.join( baseDir, `${ key }${ ext }` );
				const res = await _cacheFileInNode( mapUrl, target, options.fetchFn, options.timeoutMs );
				localFiles[ key ] = res.localPath;
				cachedAny = true;
				if ( ! res.fromCache ) allFromCache = false;

			}

			cached = cachedAny && allFromCache;

		}

		// Load GPU textures in browser environment (or create calibrated material metadata in Node)
		const textures = {};

		if ( typeof document !== 'undefined' ) {

			const loadMap = async ( u, isSrgb ) => u ? await _loadTextureUrlBrowser( u, isSrgb, repeatX, repeatY, anisotropy ) : null;
			const useArm = ! urls.roughnessUrl && Boolean( urls.armUrl );

			const [ map, normalMap, roughnessMap, aoMap, metalnessMap, displacementMap ] = await Promise.all( [
				loadMap( urls.albedoUrl, true ),
				loadMap( urls.normalUrl, false ),
				loadMap( useArm ? urls.armUrl : urls.roughnessUrl, false ),
				loadMap( urls.roughnessUrl ? urls.aoUrl : null, false ),
				loadMap( urls.metalnessUrl, false ),
				loadMap( options.useDisplacement ? urls.displacementUrl : null, false )
			] );

			textures.map = map;
			textures.normalMap = normalMap;
			textures.roughnessMap = roughnessMap;
			// Poly Haven ARM texture: R = AO, G = Roughness, B = Metalness — compatible with Three.js!
			textures.aoMap = useArm ? roughnessMap : aoMap;
			textures.metalnessMap = metalnessMap || ( useArm && metalnessVal > 0.05 ? roughnessMap : null );
			textures.displacementMap = displacementMap;

		}

		const mat = new MeshPhysicalMaterial( {
			name: `Scanned_${ assetId }`,
			color: 0xffffff,
			roughness: roughnessVal,
			metalness: metalnessVal,
			map: textures.map || null,
			normalMap: textures.normalMap || null,
			normalScale: new Vector2( normalScaleVal, normalScaleVal ),
			roughnessMap: textures.roughnessMap || null,
			aoMap: textures.aoMap || null,
			aoMapIntensity: 0.72,
			metalnessMap: textures.metalnessMap || null,
			displacementMap: textures.displacementMap || null,
			displacementScale: textures.displacementMap ? dispScaleVal : 0
		} );
		mat.userData.scannedAssetId = assetId;
		mat.userData.scannedUrls = urls;
		mat.userData.localFiles = localFiles;

		if ( options.calibrateAlbedo !== false ) {

			calibrateMaterialAlbedo( mat );

		}

		return {
			material: mat,
			textures,
			source,
			assetId,
			resolution: urls.resolution || resolution,
			cached,
			urls,
			localFiles,
			dispose() {

				const unique = new Set( Object.values( textures ).filter( Boolean ) );
				for ( const t of unique ) t.dispose();
				mat.dispose();

			}
		};

	} catch ( err ) {

		if ( ! offlineFallback ) throw err;

		// Seamless procedural MicroDetailPBR studio fallback (never breaks offline builds!)
		const fallbackMat = createMicroPBRMaterial( fallbackPreset, {
			size: options.fallbackSize || 512,
			repeat: [ repeatX, repeatY ],
			anisotropy,
			normalScale: normalScaleVal,
			seed: options.seed || 42
		} );
		fallbackMat.userData.scannedAssetId = assetId;
		fallbackMat.userData.fallbackReason = err && err.message ? err.message : 'offline';

		if ( options.calibrateAlbedo !== false ) {

			calibrateMaterialAlbedo( fallbackMat );

		}

		return {
			material: fallbackMat,
			textures: {
				map: fallbackMat.map,
				normalMap: fallbackMat.normalMap,
				roughnessMap: fallbackMat.roughnessMap,
				aoMap: fallbackMat.aoMap
			},
			source: 'procedural_fallback',
			assetId,
			resolution,
			cached: false,
			urls: null,
			localFiles: {},
			dispose() {

				fallbackMat.dispose();

			}
		};

	}

}

/**
 * Loads a real CC0 360-degree HDRI environment texture from Poly Haven (with local disk caching
 * in Node.js and a calibrated multi-softbox procedural HDRI fallback when offline).
 *
 * @param {string} nameOrId - Key in {@link STUDIO_SCANNED_HDRIS} or raw Poly Haven HDRI ID.
 * @param {Object} [options={}] - Resolution, caching, and fallback options.
 * @return {Promise<{ texture: Object, source: string, assetId: string, resolution: string, cached: boolean, url: (string|null), localPath: (string|null), dispose: Function }>} Loaded HDRI handle.
 */
async function loadScannedHDRI( nameOrId, options = {} ) {

	const resolution = _normalizeResolution( options.resolution || '2k' );
	const offlineFallback = options.offlineFallback !== false;
	const catalogEntry = typeof nameOrId === 'string'
		? STUDIO_SCANNED_HDRIS[ nameOrId.toUpperCase() ] || null
		: null;
	const assetId = catalogEntry ? catalogEntry.polyHavenId : String( nameOrId || 'studio_small_09' );
	const mood = ( catalogEntry && catalogEntry.mood ) || options.mood || 'STUDIO';

	try {

		if ( options.offlineOnly ) throw new Error( 'offlineOnly requested' );

		const resolved = await resolvePolyHavenHDRIUrl( assetId, {
			resolution,
			format: options.format || 'hdr',
			fetchFn: options.fetchFn,
			timeoutMs: options.timeoutMs
		} );

		let localPath = null;
		let cached = false;

		if ( _isNodeEnv() && options.cacheDir ) {

			const pathMod = await import( 'node:path' );
			const target = pathMod.join( options.cacheDir, 'hdri', `${ assetId }_${ resolved.resolution }.${ resolved.format }` );
			const res = await _cacheFileInNode( resolved.url, target, options.fetchFn, options.timeoutMs );
			localPath = res.localPath;
			cached = res.fromCache;

		}

		let texture = null;

		if ( typeof document !== 'undefined' ) {

			let LoaderClass = null;

			try {

				const mod = await import( '../loaders/HDRLoader.js' );
				LoaderClass = mod.HDRLoader;

			} catch {

				const mod = await import( '../loaders/RGBELoader.js' );
				LoaderClass = mod.RGBELoader;

			}

			const loader = new LoaderClass();
			loader.setCrossOrigin( 'anonymous' );
			texture = await loader.loadAsync( resolved.url );
			texture.mapping = EquirectangularReflectionMapping;
			texture.needsUpdate = true;

		} else {

			texture = createProceduralStudioHDRI( { mood, exposure: options.exposure || 1.0 } );

		}

		return {
			texture,
			source: 'polyhaven',
			assetId,
			resolution: resolved.resolution,
			cached,
			url: resolved.url,
			localPath,
			dispose() {

				if ( texture && typeof texture.dispose === 'function' ) texture.dispose();

			}
		};

	} catch ( err ) {

		if ( ! offlineFallback ) throw err;

		const texture = createProceduralStudioHDRI( {
			mood,
			width: options.fallbackWidth || 128,
			height: options.fallbackHeight || 64,
			exposure: options.exposure || 1.0
		} );

		return {
			texture,
			source: 'procedural_fallback',
			assetId,
			resolution,
			cached: false,
			url: null,
			localPath: null,
			dispose() {

				texture.dispose();

			}
		};

	}

}

/**
 * Batch pre-downloads a pack of CC0 scanned PBR materials and HDRIs into a local directory
 * and writes a `manifest.json` so offline browser renders can load real 2K/4K scans from
 * local disk at zero network latency.
 *
 * @param {Array<string>} assetIds - Studio catalog keys or raw Poly Haven IDs.
 * @param {Object} [options={}] - Pack options (`outDir`, `resolution`, `hdris`, `fetchFn`).
 * @return {Promise<{ outDir: string, manifestPath: string, materials: Object, hdris: Object }>} Manifest summary.
 */
async function downloadStudioPack( assetIds = [], options = {} ) {

	if ( ! _isNodeEnv() ) {

		throw new Error( 'StudioAssetLibrary.downloadStudioPack: requires Node.js filesystem access.' );

	}

	const fs = await import( 'node:fs/promises' );
	const pathMod = await import( 'node:path' );
	const outDir = pathMod.resolve( options.outDir || '.rusty3js-cache/studio-pack' );
	const resolution = _normalizeResolution( options.resolution || '2k' );
	await fs.mkdir( outDir, { recursive: true } );

	const materials = {};
	const hdris = {};

	for ( let i = 0; i < assetIds.length; i ++ ) {

		const id = assetIds[ i ];
		const loaded = await loadScannedMaterial( id, {
			resolution,
			cacheDir: outDir,
			fetchFn: options.fetchFn,
			timeoutMs: options.timeoutMs,
			offlineFallback: true
		} );
		materials[ id ] = {
			assetId: loaded.assetId,
			source: loaded.source,
			resolution: loaded.resolution,
			localFiles: loaded.localFiles
		};
		loaded.dispose();

	}

	const hdriList = Array.isArray( options.hdris ) ? options.hdris : [];

	for ( let i = 0; i < hdriList.length; i ++ ) {

		const id = hdriList[ i ];
		const loaded = await loadScannedHDRI( id, {
			resolution,
			cacheDir: outDir,
			fetchFn: options.fetchFn,
			timeoutMs: options.timeoutMs,
			offlineFallback: true
		} );
		hdris[ id ] = {
			assetId: loaded.assetId,
			source: loaded.source,
			resolution: loaded.resolution,
			localPath: loaded.localPath
		};
		loaded.dispose();

	}

	const manifestPath = pathMod.join( outDir, 'manifest.json' );
	await fs.writeFile( manifestPath, JSON.stringify( { generatedAt: new Date().toISOString(), resolution, materials, hdris }, null, 2 ) );

	return { outDir, manifestPath, materials, hdris };

}

export {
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
};
