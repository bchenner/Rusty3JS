/**
 * Procedural 3D World-Kit Prop Library for Rusty3JS v0.8.0.
 *
 * Provides 19 parametric, multi-part, shadowed, grounded (`y = 0`) 3D props across
 * 4 cinematic themes (`VOXEL_BLOCK`, `FANTASY_MEDIEVAL`, `SCIFI_CORRIDOR`, `MODERN_STUDIO`),
 * powered by crisp procedural 16x16 pixel-art `DataTexture` maps (`NearestFilter`, 100%
 * headless Node + Browser identical) and studio PBR materials. Every animated prop exposes
 * a pure-time deterministic `evaluate( timeSeconds )` method and every returned `Group`
 * provides leak-free `.dispose()`.
 *
 * 100% WebGL + WebGPU safe — imports strictly from `'three'`.
 *
 * @module WorldKitLibrary
 */

import {
	BoxGeometry,
	ConeGeometry,
	CylinderGeometry,
	DataTexture,
	DodecahedronGeometry,
	DoubleSide,
	Group,
	Mesh,
	MeshPhysicalMaterial,
	MeshStandardMaterial,
	NearestFilter,
	OctahedronGeometry,
	PlaneGeometry,
	PointLight,
	RepeatWrapping,
	RGBAFormat,
	SphereGeometry,
	SRGBColorSpace,
	TorusGeometry,
	UnsignedByteType
} from 'three';

/**
 * Frozen enum of the 4 supported World-Kit themes.
 *
 * @constant
 * @type {Readonly<{ VOXEL_BLOCK: string, FANTASY_MEDIEVAL: string, SCIFI_CORRIDOR: string, MODERN_STUDIO: string }>}
 */
export const WORLD_KIT_THEMES = Object.freeze( {
	VOXEL_BLOCK: 'VOXEL_BLOCK',
	FANTASY_MEDIEVAL: 'FANTASY_MEDIEVAL',
	SCIFI_CORRIDOR: 'SCIFI_CORRIDOR',
	MODERN_STUDIO: 'MODERN_STUDIO'
} );

const THEME_PROP_TYPES = Object.freeze( {
	VOXEL_BLOCK: Object.freeze( [
		'GRASS_BLOCK',
		'COBBLESTONE',
		'OAK_TREE',
		'TORCH',
		'NETHER_PORTAL',
		'VOXEL_HERO'
	] ),
	FANTASY_MEDIEVAL: Object.freeze( [
		'STONE_ARCH',
		'TORCH_SCONCE',
		'TREASURE_CHEST',
		'BROAD_SWORD',
		'CRYSTAL_PEDESTAL'
	] ),
	SCIFI_CORRIDOR: Object.freeze( [
		'HOLO_CONSOLE',
		'NEON_PILLAR',
		'ENERGY_CORE',
		'CRYO_POD'
	] ),
	MODERN_STUDIO: Object.freeze( [
		'CINEMA_CAMERA_PROP',
		'SOFTBOX_STAND',
		'BOOM_MIC',
		'NEON_SIGN_FRAME'
	] )
} );

/**
 * Deterministic 2D integer hash returning `[0, 1)`.
 *
 * @private
 * @param {number} x - Grid X coordinate.
 * @param {number} y - Grid Y coordinate.
 * @param {number} seed - Integer seed.
 * @return {number} Deterministic float in `[0, 1)`.
 */
function _hash2D( x, y, seed ) {

	let h = ( Math.imul( x | 0, 374761393 ) + Math.imul( y | 0, 668265263 ) + Math.imul( seed | 0, 1442695041 ) ) | 0;
	h = Math.imul( h ^ ( h >>> 13 ), 1274126177 );
	return ( ( h ^ ( h >>> 16 ) ) >>> 0 ) / 4294967296;

}

/**
 * Clamps an integer channel value to `[0, 255]`.
 *
 * @private
 * @param {number} v - Channel value.
 * @return {number} Clamped 8-bit integer.
 */
function _clampByte( v ) {

	const r = Math.round( v );
	return r < 0 ? 0 : ( r > 255 ? 255 : r );

}

/**
 * Writes an RGBA pixel into a 16x16 pixel-art `Uint8Array` (origin at bottom-left, UV convention).
 *
 * @private
 * @param {Uint8Array} buf - Target `16 * 16 * 4` RGBA buffer.
 * @param {number} x - Pixel X in `[0, 15]`.
 * @param {number} y - Pixel Y in `[0, 15]` (`15` = top row, `0` = bottom row).
 * @param {number} r - Red `[0..255]`.
 * @param {number} g - Green `[0..255]`.
 * @param {number} b - Blue `[0..255]`.
 * @param {number} [a=255] - Alpha `[0..255]`.
 */
function _setPixel16( buf, x, y, r, g, b, a = 255 ) {

	const idx = ( y * 16 + x ) * 4;
	buf[ idx ] = _clampByte( r );
	buf[ idx + 1 ] = _clampByte( g );
	buf[ idx + 2 ] = _clampByte( b );
	buf[ idx + 3 ] = _clampByte( a );

}

/**
 * Creates a crisp 16x16 `NearestFilter` procedural pixel-art `DataTexture` that works
 * identically in headless Node environments and WebGL/WebGPU browsers.
 *
 * @private
 * @param {string} kind - Pixel-art texture pattern identifier.
 * @param {number} seed - Deterministic integer seed.
 * @param {Set<DataTexture>} ownedTextures - Tracking set for `.dispose()`.
 * @return {DataTexture} Configured pixel-art texture.
 */
function _createVoxelTexture( kind, seed, ownedTextures ) {

	const size = 16;
	const data = new Uint8Array( size * size * 4 );

	for ( let y = 0; y < size; y ++ ) {

		for ( let x = 0; x < size; x ++ ) {

			const n = _hash2D( x, y, seed );
			const n2 = _hash2D( x, y, seed + 17 );

			if ( kind === 'grassTop' ) {

				const shade = n < 0.25 ? - 18 : ( n > 0.78 ? 18 : ( n2 - 0.5 ) * 16 );
				_setPixel16( data, x, y, 88 + shade, 162 + shade * 1.15, 62 + shade * 0.7 );

			} else if ( kind === 'dirt' ) {

				const pebble = n > 0.88 ? 26 : ( n < 0.14 ? - 22 : ( n2 - 0.5 ) * 18 );
				_setPixel16( data, x, y, 126 + pebble, 88 + pebble * 0.8, 58 + pebble * 0.6 );

			} else if ( kind === 'grassSide' ) {

				const overhang = 11 + Math.floor( _hash2D( x, 0, seed + 5 ) * 3 );

				if ( y >= overhang ) {

					const shade = ( n - 0.5 ) * 26;
					const edgeDark = y === overhang ? - 16 : 0;
					_setPixel16( data, x, y, 86 + shade + edgeDark, 158 + shade + edgeDark, 58 + shade * 0.6 );

				} else {

					const pebble = n > 0.88 ? 24 : ( n < 0.16 ? - 20 : ( n2 - 0.5 ) * 18 );
					_setPixel16( data, x, y, 124 + pebble, 86 + pebble * 0.8, 56 + pebble * 0.6 );

				}

			} else if ( kind === 'cobblestone' ) {

				const row = Math.floor( y / 4 );
				const offsetX = ( row % 2 ) * 4;
				const localX = ( x + offsetX ) % 8;
				const localY = y % 4;
				const isMortar = localX === 0 || localY === 0;
				const isHighlight = localY === 3 && localX > 0;
				const stoneHash = _hash2D( Math.floor( ( x + offsetX ) / 8 ), row, seed + 31 );
				const base = 108 + ( stoneHash - 0.5 ) * 34 + ( n - 0.5 ) * 14;

				if ( isMortar ) {

					_setPixel16( data, x, y, 56, 58, 62 );

				} else if ( isHighlight ) {

					_setPixel16( data, x, y, base + 22, base + 22, base + 24 );

				} else {

					_setPixel16( data, x, y, base, base + 1, base + 3 );

				}

			} else if ( kind === 'oakBark' ) {

				const streak = _hash2D( x, Math.floor( y / 3 ), seed + 9 );
				const darkGroove = ( x % 4 === 0 && streak < 0.55 ) ? - 26 : 0;
				const v = ( streak - 0.5 ) * 24 + ( n - 0.5 ) * 12 + darkGroove;
				_setPixel16( data, x, y, 102 + v, 76 + v * 0.78, 48 + v * 0.55 );

			} else if ( kind === 'oakPlanks' ) {

				const plankRow = Math.floor( y / 4 );
				const seamY = y % 4 === 0;
				const jointX = ( ( x + ( plankRow % 2 ) * 8 ) % 16 ) === 0;
				const plankTone = ( _hash2D( plankRow, 0, seed + 21 ) - 0.5 ) * 18;
				const grain = ( _hash2D( Math.floor( x / 2 ), y, seed + 43 ) - 0.5 ) * 14;

				if ( seamY || jointX ) {

					_setPixel16( data, x, y, 98, 72, 42 );

				} else {

					const d = plankTone + grain;
					_setPixel16( data, x, y, 168 + d, 132 + d * 0.85, 82 + d * 0.6 );

				}

			} else if ( kind === 'oakLeaves' ) {

				const cluster = _hash2D( Math.floor( x / 2 ), Math.floor( y / 2 ), seed + 7 );
				const darkPocket = n < 0.18;

				if ( darkPocket ) {

					_setPixel16( data, x, y, 32, 74, 28 );

				} else {

					const d = ( cluster - 0.5 ) * 36 + ( n - 0.5 ) * 18;
					_setPixel16( data, x, y, 56 + d * 0.6, 128 + d, 46 + d * 0.5 );

				}

			} else if ( kind === 'lavaGlow' ) {

				const vein = Math.sin( x * 0.55 + y * 0.35 + seed ) * Math.cos( y * 0.5 - x * 0.25 );
				const hot = vein + ( n - 0.5 ) * 0.6;

				if ( hot > 0.35 ) {

					_setPixel16( data, x, y, 255, 224, 96 );

				} else if ( hot > - 0.1 ) {

					_setPixel16( data, x, y, 245, 118, 22 );

				} else {

					_setPixel16( data, x, y, 118, 34, 16 );

				}

			} else if ( kind === 'amethystPortal' ) {

				const dx = x - 7.5;
				const dy = y - 7.5;
				const dist = Math.hypot( dx, dy );
				const angle = Math.atan2( dy, dx );
				const swirl = Math.sin( dist * 0.9 - angle * 2.0 + seed ) * 0.5 + 0.5;
				const bright = swirl * 0.75 + n * 0.25;
				_setPixel16(
					data,
					x,
					y,
					112 + bright * 130,
					26 + bright * 74,
					192 + bright * 63,
					210 + Math.round( bright * 40 )
				);

			} else if ( kind === 'obsidian' ) {

				const glint = n > 0.86 ? 34 : ( n < 0.18 ? - 12 : ( n2 - 0.5 ) * 14 );
				_setPixel16( data, x, y, 28 + glint * 0.9, 22 + glint * 0.65, 44 + glint * 1.25 );

			} else if ( kind === 'heroFace' ) {

				const d = ( n - 0.5 ) * 10;

				if ( y >= 12 || ( y === 11 && ( x <= 2 || x >= 13 ) ) ) {

					// Hair fringe
					_setPixel16( data, x, y, 66 + d, 44 + d * 0.8, 30 + d * 0.6 );

				} else if ( y >= 7 && y <= 8 && ( x === 3 || x === 4 || x === 11 || x === 12 ) ) {

					// Pixel eyes (sclera + cobalt iris)
					const isIris = x === 4 || x === 11;
					if ( isIris ) {

						_setPixel16( data, x, y, 42, 118, 198 );

					} else {

						_setPixel16( data, x, y, 238, 242, 248 );

					}

				} else if ( y === 5 && x >= 6 && x <= 9 ) {

					// Nose bridge
					_setPixel16( data, x, y, 186, 134, 102 );

				} else if ( y === 3 && x >= 5 && x <= 10 ) {

					// Mouth / determined smile
					_setPixel16( data, x, y, 132, 76, 62 );

				} else {

					// Warm skin tone
					_setPixel16( data, x, y, 218 + d, 168 + d * 0.8, 132 + d * 0.7 );

				}

			} else if ( kind === 'heroTunic' ) {

				const d = ( n - 0.5 ) * 14;

				if ( y >= 2 && y <= 3 ) {

					// Leather belt & brass buckle
					if ( x >= 6 && x <= 9 ) {

						_setPixel16( data, x, y, 218, 176, 68 );

					} else {

						_setPixel16( data, x, y, 78 + d * 0.5, 52 + d * 0.4, 34 + d * 0.3 );

					}

				} else if ( y >= 13 && x >= 6 && x <= 9 ) {

					// Collar V-notch
					_setPixel16( data, x, y, 206, 158, 124 );

				} else {

					// Teal adventurer tunic
					_setPixel16( data, x, y, 36 + d * 0.7, 156 + d, 162 + d );

				}

			} else {

				// Neutral pixel stone fallback
				const v = 120 + ( n - 0.5 ) * 28;
				_setPixel16( data, x, y, v, v, v );

			}

		}

	}

	const tex = new DataTexture( data, size, size, RGBAFormat, UnsignedByteType );
	tex.magFilter = NearestFilter;
	tex.minFilter = NearestFilter;
	tex.generateMipmaps = false;
	tex.colorSpace = SRGBColorSpace;
	tex.wrapS = RepeatWrapping;
	tex.wrapT = RepeatWrapping;
	tex.needsUpdate = true;

	ownedTextures.add( tex );
	return tex;

}

/**
 * Creates a tracked builder context for leak-free `.dispose()`, shadow config,
 * pixel-art textures, and calibrated studio PBR helper materials.
 *
 * @private
 * @param {string} theme - Canonical theme ID from {@link WORLD_KIT_THEMES}.
 * @param {string} type - Prop type identifier.
 * @param {Object} options - Caller prop options.
 * @return {Object} Builder context utilities.
 */
function _createKitContext( theme, type, options ) {

	const opts = options || {};
	const castShadow = opts.castShadow !== undefined ? Boolean( opts.castShadow ) : true;
	const receiveShadow = opts.receiveShadow !== undefined ? Boolean( opts.receiveShadow ) : true;
	const scale = opts.scale !== undefined ? Math.max( 1e-3, Number( opts.scale ) ) : 1.0;
	const seed = opts.seed !== undefined ? ( Number( opts.seed ) | 0 ) : 1;

	const group = new Group();
	group.name = `${ theme }_${ type }`;
	group.castShadow = castShadow;
	group.receiveShadow = receiveShadow;
	group.userData = {
		kitTheme: theme,
		kitType: type,
		seed
	};

	const ownedGeometries = new Set();
	const ownedMaterials = new Set();
	const ownedTextures = new Set();
	const materialCache = new Map();

	function trackGeo( geo ) {

		ownedGeometries.add( geo );
		return geo;

	}

	function createStdMaterial( key, params ) {

		if ( materialCache.has( key ) ) return materialCache.get( key );

		const mat = new MeshStandardMaterial( params );
		mat.name = `WorldKit_${ theme }_${ key }`;
		materialCache.set( key, mat );
		ownedMaterials.add( mat );
		return mat;

	}

	function createPhysMaterial( key, params ) {

		if ( materialCache.has( key ) ) return materialCache.get( key );

		const mat = new MeshPhysicalMaterial( params );
		mat.name = `WorldKit_${ theme }_${ key }`;
		materialCache.set( key, mat );
		ownedMaterials.add( mat );
		return mat;

	}

	function getVoxelTex( kind, seedOffset = 0 ) {

		return _createVoxelTexture( kind, seed + seedOffset, ownedTextures );

	}

	function makeMesh( geo, mat, name, shadowOverride ) {

		ownedGeometries.add( geo );
		const mesh = new Mesh( geo, mat );
		mesh.name = name;
		mesh.castShadow = shadowOverride && shadowOverride.castShadow !== undefined ? shadowOverride.castShadow : castShadow;
		mesh.receiveShadow = shadowOverride && shadowOverride.receiveShadow !== undefined ? shadowOverride.receiveShadow : receiveShadow;
		return mesh;

	}

	function finalize( evaluator = null ) {

		if ( scale !== 1.0 ) {

			group.scale.setScalar( scale );

		}

		group.evaluate = typeof evaluator === 'function'
			? ( timeSeconds, evalOptions ) => {

				const t = Number.isFinite( timeSeconds ) ? timeSeconds : 0;
				evaluator( t, evalOptions || {} );
				return group;

			}
			: () => group;

		group.dispose = () => {

			for ( const geo of ownedGeometries ) geo.dispose();
			for ( const mat of ownedMaterials ) mat.dispose();
			for ( const tex of ownedTextures ) tex.dispose();

			ownedGeometries.clear();
			ownedMaterials.clear();
			ownedTextures.clear();
			materialCache.clear();

		};

		return group;

	}

	return {
		opts,
		group,
		seed,
		castShadow,
		receiveShadow,
		trackGeo,
		createStdMaterial,
		createPhysMaterial,
		getVoxelTex,
		makeMesh,
		finalize
	};

}

/**
 * Resolves a theme string or object with `.id` against {@link WORLD_KIT_THEMES}.
 *
 * @private
 * @param {string|Object} theme - Theme identifier.
 * @return {string} Valid theme string.
 */
function _resolveTheme( theme ) {

	const key = typeof theme === 'string'
		? theme.toUpperCase()
		: ( theme && typeof theme.id === 'string' ? theme.id.toUpperCase() : '' );

	if ( Object.prototype.hasOwnProperty.call( WORLD_KIT_THEMES, key ) ) {

		return WORLD_KIT_THEMES[ key ];

	}

	const valid = Object.keys( WORLD_KIT_THEMES ).join( ', ' );
	throw new RangeError( `WorldKitLibrary: unknown theme "${ theme }". Expected one of: ${ valid }.` );

}

/**
 * Builds a procedural `VOXEL_BLOCK` theme prop (`GRASS_BLOCK`, `COBBLESTONE`, `OAK_TREE`,
 * `TORCH`, `NETHER_PORTAL`, `VOXEL_HERO`) with crisp 16x16 pixel-art `DataTexture` maps.
 *
 * @param {string} type - Voxel prop type identifier.
 * @param {Object} [options={}] - Builder options (`{ size, scale, seed, castShadow, receiveShadow, enableLight }`).
 * @return {Group} Grounded 3D prop group with `evaluate( timeSeconds )` and `dispose()`.
 */
export function buildVoxelProp( type, options = {} ) {

	const key = typeof type === 'string' ? type.toUpperCase() : '';
	const ctx = _createKitContext( WORLD_KIT_THEMES.VOXEL_BLOCK, key, options );
	const { group, opts } = ctx;

	if ( key === 'GRASS_BLOCK' ) {

		const s = opts.size !== undefined ? Math.max( 0.1, Number( opts.size ) ) : 1.0;
		const texTop = ctx.getVoxelTex( 'grassTop', 1 );
		const texSide = ctx.getVoxelTex( 'grassSide', 2 );
		const texDirt = ctx.getVoxelTex( 'dirt', 3 );

		const matTop = ctx.createStdMaterial( 'grassTop', { map: texTop, roughness: 0.9, metalness: 0.0 } );
		const matSide = ctx.createStdMaterial( 'grassSide', { map: texSide, roughness: 0.9, metalness: 0.0 } );
		const matDirt = ctx.createStdMaterial( 'dirt', { map: texDirt, roughness: 0.94, metalness: 0.0 } );

		const block = ctx.makeMesh(
			new BoxGeometry( s, s, s ),
			[ matSide, matSide, matTop, matDirt, matSide, matSide ],
			'GrassBlock'
		);
		block.position.y = s * 0.5;
		group.add( block );

		return ctx.finalize();

	}

	if ( key === 'COBBLESTONE' ) {

		const s = opts.size !== undefined ? Math.max( 0.1, Number( opts.size ) ) : 1.0;
		const texCobble = ctx.getVoxelTex( 'cobblestone', 11 );
		const matCobble = ctx.createStdMaterial( 'cobblestone', { map: texCobble, roughness: 0.88, metalness: 0.04 } );

		const block = ctx.makeMesh( new BoxGeometry( s, s, s ), matCobble, 'CobblestoneBlock' );
		block.position.y = s * 0.5;
		group.add( block );

		return ctx.finalize();

	}

	if ( key === 'OAK_TREE' ) {

		const blockSize = opts.blockSize !== undefined ? Math.max( 0.2, Number( opts.blockSize ) ) : 0.65;
		const trunkHeight = opts.trunkHeight !== undefined ? Math.max( 2, Math.round( Number( opts.trunkHeight ) ) ) : 4;

		const texBark = ctx.getVoxelTex( 'oakBark', 21 );
		const texLeaves = ctx.getVoxelTex( 'oakLeaves', 23 );
		const matBark = ctx.createStdMaterial( 'oakBark', { map: texBark, roughness: 0.92, metalness: 0.0 } );
		const matLeaves = ctx.createStdMaterial( 'oakLeaves', { map: texLeaves, roughness: 0.86, metalness: 0.0 } );

		const cubeGeo = ctx.trackGeo( new BoxGeometry( blockSize, blockSize, blockSize ) );

		// Vertical trunk blocks
		for ( let y = 0; y < trunkHeight; y ++ ) {

			const trunk = ctx.makeMesh( cubeGeo, matBark, `OakTrunk_${ y }` );
			trunk.position.y = ( y + 0.5 ) * blockSize;
			group.add( trunk );

		}

		// Multi-tier blocky oak canopy (lower 5x5 skirt, mid 5x5 core, upper 3x3 crown, top 1x1 crest)
		const canopyLayers = [
			{ dy: trunkHeight - 1, radius: 2, trimCorners: true },
			{ dy: trunkHeight, radius: 2, trimCorners: false },
			{ dy: trunkHeight + 1, radius: 1, trimCorners: false },
			{ dy: trunkHeight + 2, radius: 1, trimCorners: true }
		];

		for ( let l = 0; l < canopyLayers.length; l ++ ) {

			const layer = canopyLayers[ l ];
			const r = layer.radius;

			for ( let ix = - r; ix <= r; ix ++ ) {

				for ( let iz = - r; iz <= r; iz ++ ) {

					if ( layer.trimCorners && Math.abs( ix ) === r && Math.abs( iz ) === r ) continue;
					if ( layer.dy < trunkHeight && ix === 0 && iz === 0 ) continue;

					const leaf = ctx.makeMesh( cubeGeo, matLeaves, `OakLeaf_${ l }_${ ix }_${ iz }` );
					leaf.position.set( ix * blockSize, ( layer.dy + 0.5 ) * blockSize, iz * blockSize );
					group.add( leaf );

				}

			}

		}

		return ctx.finalize();

	}

	if ( key === 'TORCH' ) {

		const texWood = ctx.getVoxelTex( 'oakPlanks', 31 );
		const texLava = ctx.getVoxelTex( 'lavaGlow', 33 );

		const matStick = ctx.createStdMaterial( 'torchStick', { map: texWood, roughness: 0.88, metalness: 0.0 } );
		const matChar = ctx.createStdMaterial( 'torchChar', { color: 0x2a2420, roughness: 0.92, metalness: 0.05 } );
		const matEmber = ctx.createStdMaterial( 'torchEmber', {
			map: texLava,
			emissive: 0xff8c1a,
			emissiveMap: texLava,
			emissiveIntensity: 2.2,
			roughness: 0.4
		} );
		const matFlame = ctx.createStdMaterial( 'torchFlame', {
			color: 0xffde59,
			emissive: 0xffae19,
			emissiveIntensity: 2.8,
			roughness: 0.3,
			transparent: true,
			opacity: 0.92
		} );

		const stick = ctx.makeMesh( new BoxGeometry( 0.14, 0.72, 0.14 ), matStick, 'VoxelTorchStick' );
		stick.position.y = 0.36;
		group.add( stick );

		const collar = ctx.makeMesh( new BoxGeometry( 0.16, 0.08, 0.16 ), matChar, 'VoxelTorchCollar' );
		collar.position.y = 0.74;
		group.add( collar );

		const head = ctx.makeMesh( new BoxGeometry( 0.16, 0.14, 0.16 ), matEmber, 'VoxelTorchHead' );
		head.position.y = 0.85;
		group.add( head );

		const flame = ctx.makeMesh( new BoxGeometry( 0.11, 0.16, 0.11 ), matFlame, 'VoxelTorchFlame', { castShadow: false } );
		flame.position.y = 1.00;
		group.add( flame );

		let light = null;

		if ( opts.enableLight !== false ) {

			light = new PointLight( 0xffa640, 3.2, 7.5, 2.0 );
			light.position.set( 0, 1.04, 0 );
			group.add( light );

		}

		return ctx.finalize( ( t ) => {

			const f1 = Math.sin( t * 11.3 );
			const f2 = Math.sin( t * 19.7 + 1.4 );
			const flicker = 0.88 + 0.12 * ( 0.6 * f1 + 0.4 * f2 );

			flame.scale.set( 0.9 + 0.16 * f1, 0.85 + 0.25 * flicker, 0.9 - 0.14 * f2 );
			flame.position.y = 0.99 + 0.03 * f2;
			flame.rotation.y = t * 1.4;
			matEmber.emissiveIntensity = 1.9 + 0.6 * flicker;
			matFlame.emissiveIntensity = 2.4 + 0.9 * flicker;

			if ( light ) light.intensity = 2.8 + 0.9 * flicker;

		} );

	}

	if ( key === 'NETHER_PORTAL' ) {

		const b = opts.blockSize !== undefined ? Math.max( 0.25, Number( opts.blockSize ) ) : 0.65;
		const texObsidian = ctx.getVoxelTex( 'obsidian', 41 );
		const texPortal = ctx.getVoxelTex( 'amethystPortal', 43 );

		const matObsidian = ctx.createStdMaterial( 'obsidian', {
			map: texObsidian,
			roughness: 0.42,
			metalness: 0.22
		} );
		const matPortal = ctx.createStdMaterial( 'portalSwirl', {
			map: texPortal,
			color: 0xd86bff,
			emissive: 0xa228ff,
			emissiveMap: texPortal,
			emissiveIntensity: 2.1,
			roughness: 0.25,
			transparent: true,
			opacity: 0.82,
			side: DoubleSide
		} );
		const matSpark = ctx.createStdMaterial( 'portalSpark', {
			color: 0xf4a8ff,
			emissive: 0xd255ff,
			emissiveIntensity: 2.6,
			roughness: 0.3
		} );

		const blockGeo = ctx.trackGeo( new BoxGeometry( b, b, b ) );
		const cols = 4;
		const rows = 5;
		const halfX = ( cols - 1 ) * 0.5;

		for ( let iy = 0; iy < rows; iy ++ ) {

			for ( let ix = 0; ix < cols; ix ++ ) {

				const isBorder = iy === 0 || iy === rows - 1 || ix === 0 || ix === cols - 1;
				if ( ! isBorder ) continue;

				const block = ctx.makeMesh( blockGeo, matObsidian, `Obsidian_${ ix }_${ iy }` );
				block.position.set( ( ix - halfX ) * b, ( iy + 0.5 ) * b, 0 );
				group.add( block );

			}

		}

		// Translucent glowing amethyst vortex core
		const portalCore = ctx.makeMesh(
			new BoxGeometry( ( cols - 2 ) * b * 0.98, ( rows - 2 ) * b * 0.98, b * 0.24 ),
			matPortal,
			'PortalVortexCore',
			{ castShadow: false }
		);
		portalCore.position.y = ( rows * 0.5 ) * b;
		group.add( portalCore );

		// Orbiting voxel sparks
		const sparkGeo = ctx.trackGeo( new BoxGeometry( b * 0.14, b * 0.14, b * 0.14 ) );
		const sparks = [];

		for ( let i = 0; i < 6; i ++ ) {

			const spark = ctx.makeMesh( sparkGeo, matSpark, `PortalSpark_${ i }`, { castShadow: false } );
			group.add( spark );
			sparks.push( spark );

		}

		let light = null;

		if ( opts.enableLight !== false ) {

			light = new PointLight( 0xb544ff, 4.0, 9.0, 2.0 );
			light.position.set( 0, rows * 0.5 * b, 0.3 );
			group.add( light );

		}

		return ctx.finalize( ( t ) => {

			const pulse = 0.85 + 0.15 * Math.sin( t * 3.4 );
			matPortal.emissiveIntensity = 1.85 + 0.7 * pulse;
			portalCore.scale.z = 0.9 + 0.22 * Math.sin( t * 4.5 );

			for ( let i = 0; i < sparks.length; i ++ ) {

				const phase = t * 1.8 + i * ( ( Math.PI * 2 ) / sparks.length );
				sparks[ i ].position.set(
					Math.cos( phase ) * b * 0.85,
					( rows * 0.5 ) * b + Math.sin( phase * 1.4 ) * b * 1.05,
					Math.sin( phase * 2.0 ) * b * 0.55
				);
				sparks[ i ].rotation.set( phase, phase * 0.7, 0 );

			}

			if ( light ) light.intensity = 3.5 + 1.2 * pulse;

		} );

	}

	if ( key === 'VOXEL_HERO' ) {

		// Articulated Minecraft-style blocky hero (total height ~ 1.88 units, grounded at y = 0)
		const texFace = ctx.getVoxelTex( 'heroFace', 51 );
		const texTunic = ctx.getVoxelTex( 'heroTunic', 53 );

		const matFace = ctx.createStdMaterial( 'heroFace', { map: texFace, roughness: 0.78, metalness: 0.02 } );
		const matSkin = ctx.createStdMaterial( 'heroSkin', { color: 0xd8a884, roughness: 0.78, metalness: 0.02 } );
		const matHair = ctx.createStdMaterial( 'heroHair', { color: 0x422c1e, roughness: 0.86, metalness: 0.02 } );
		const matTunic = ctx.createStdMaterial( 'heroTunic', { map: texTunic, roughness: 0.82, metalness: 0.04 } );
		const matTunicSolid = ctx.createStdMaterial( 'heroTunicSolid', { color: 0x249ca2, roughness: 0.82, metalness: 0.04 } );
		const matPants = ctx.createStdMaterial( 'heroPants', { color: 0x2f3b6e, roughness: 0.86, metalness: 0.03 } );
		const matBoots = ctx.createStdMaterial( 'heroBoots', { color: 0x3b2b20, roughness: 0.9, metalness: 0.08 } );
		const matDiamond = ctx.createStdMaterial( 'diamondSword', {
			color: 0x49f2e4,
			emissive: 0x126668,
			emissiveIntensity: 0.55,
			roughness: 0.22,
			metalness: 0.58
		} );
		const matHilt = ctx.createStdMaterial( 'swordHilt', { color: 0x6b4728, roughness: 0.82, metalness: 0.1 } );
		const matGuard = ctx.createStdMaterial( 'swordGuard', { color: 0xd9a838, roughness: 0.35, metalness: 0.82 } );

		// Root body container for walk bob
		const bodyRig = new Group();
		bodyRig.name = 'VoxelHeroRig';
		group.add( bodyRig );

		// Legs (hip pivot at y = 0.72)
		const legGeo = ctx.trackGeo( new BoxGeometry( 0.23, 0.56, 0.24 ) );
		const bootGeo = ctx.trackGeo( new BoxGeometry( 0.24, 0.16, 0.27 ) );

		const leftLegPivot = new Group();
		leftLegPivot.name = 'LeftLegPivot';
		leftLegPivot.position.set( - 0.13, 0.72, 0 );
		const leftLeg = ctx.makeMesh( legGeo, matPants, 'LeftLeg' );
		leftLeg.position.y = - 0.28;
		const leftBoot = ctx.makeMesh( bootGeo, matBoots, 'LeftBoot' );
		leftBoot.position.set( 0, - 0.64, 0.015 );
		leftLegPivot.add( leftLeg, leftBoot );
		bodyRig.add( leftLegPivot );

		const rightLegPivot = new Group();
		rightLegPivot.name = 'RightLegPivot';
		rightLegPivot.position.set( 0.13, 0.72, 0 );
		const rightLeg = ctx.makeMesh( legGeo, matPants, 'RightLeg' );
		rightLeg.position.y = - 0.28;
		const rightBoot = ctx.makeMesh( bootGeo, matBoots, 'RightBoot' );
		rightBoot.position.set( 0, - 0.64, 0.015 );
		rightLegPivot.add( rightLeg, rightBoot );
		bodyRig.add( rightLegPivot );

		// Torso (y: 0.72 .. 1.40)
		const torso = ctx.makeMesh(
			new BoxGeometry( 0.50, 0.68, 0.26 ),
			[ matTunicSolid, matTunicSolid, matTunicSolid, matTunicSolid, matTunic, matTunicSolid ],
			'HeroTorso'
		);
		torso.position.y = 1.06;
		bodyRig.add( torso );

		// Backpack detail
		const pack = ctx.makeMesh( new BoxGeometry( 0.34, 0.42, 0.14 ), matBoots, 'HeroBackpack' );
		pack.position.set( 0, 1.08, - 0.19 );
		bodyRig.add( pack );

		// Head (neck pivot at y = 1.40)
		const headPivot = new Group();
		headPivot.name = 'HeadPivot';
		headPivot.position.set( 0, 1.40, 0 );
		const head = ctx.makeMesh(
			new BoxGeometry( 0.46, 0.46, 0.46 ),
			[ matHair, matHair, matHair, matSkin, matFace, matHair ],
			'HeroHead'
		);
		head.position.y = 0.23;
		headPivot.add( head );
		bodyRig.add( headPivot );

		// Arms (shoulder pivots at y = 1.34)
		const upperArmGeo = ctx.trackGeo( new BoxGeometry( 0.20, 0.34, 0.22 ) );
		const foreArmGeo = ctx.trackGeo( new BoxGeometry( 0.19, 0.30, 0.20 ) );

		const leftArmPivot = new Group();
		leftArmPivot.name = 'LeftArmPivot';
		leftArmPivot.position.set( - 0.36, 1.34, 0 );
		const leftSleeve = ctx.makeMesh( upperArmGeo, matTunicSolid, 'LeftSleeve' );
		leftSleeve.position.y = - 0.14;
		const leftHand = ctx.makeMesh( foreArmGeo, matSkin, 'LeftHand' );
		leftHand.position.y = - 0.44;
		leftArmPivot.add( leftSleeve, leftHand );
		bodyRig.add( leftArmPivot );

		const rightArmPivot = new Group();
		rightArmPivot.name = 'RightArmPivot';
		rightArmPivot.position.set( 0.36, 1.34, 0 );
		const rightSleeve = ctx.makeMesh( upperArmGeo, matTunicSolid, 'RightSleeve' );
		rightSleeve.position.y = - 0.14;
		const rightHand = ctx.makeMesh( foreArmGeo, matSkin, 'RightHand' );
		rightHand.position.y = - 0.44;
		rightArmPivot.add( rightSleeve, rightHand );

		// Stepped pixel-art voxel sword held in right hand
		const swordGroup = new Group();
		swordGroup.name = 'VoxelHeroSword';
		swordGroup.position.set( 0, - 0.52, 0.14 );
		swordGroup.rotation.x = Math.PI * 0.36;

		const pommel = ctx.makeMesh( new BoxGeometry( 0.09, 0.09, 0.09 ), matGuard, 'SwordPommel' );
		pommel.position.y = - 0.14;
		const grip = ctx.makeMesh( new BoxGeometry( 0.06, 0.18, 0.06 ), matHilt, 'SwordGrip' );
		grip.position.y = - 0.02;
		const guard = ctx.makeMesh( new BoxGeometry( 0.24, 0.07, 0.08 ), matGuard, 'SwordGuard' );
		guard.position.y = 0.09;
		const blade = ctx.makeMesh( new BoxGeometry( 0.11, 0.54, 0.045 ), matDiamond, 'SwordBlade' );
		blade.position.y = 0.39;
		const tip = ctx.makeMesh( new BoxGeometry( 0.07, 0.10, 0.045 ), matDiamond, 'SwordTip' );
		tip.position.y = 0.70;
		swordGroup.add( pommel, grip, guard, blade, tip );
		rightArmPivot.add( swordGroup );
		bodyRig.add( rightArmPivot );

		group.userData.parts = {
			bodyRig,
			headPivot,
			torso,
			leftArmPivot,
			rightArmPivot,
			leftLegPivot,
			rightLegPivot,
			swordGroup
		};

		return ctx.finalize( ( t, evalOpts ) => {

			const mode = evalOpts.mode || opts.mode || 'walk';
			const speed = evalOpts.speed !== undefined ? Number( evalOpts.speed ) : 5.2;

			if ( mode === 'idle' ) {

				const breath = Math.sin( t * 2.4 );
				bodyRig.position.y = Math.abs( breath ) * 0.02;
				leftLegPivot.rotation.x = 0;
				rightLegPivot.rotation.x = 0;
				leftArmPivot.rotation.set( 0.06 * breath, 0, 0.05 );
				rightArmPivot.rotation.set( - 0.18 + 0.06 * breath, 0, - 0.05 );
				headPivot.rotation.set( 0.03 * breath, Math.sin( t * 1.1 ) * 0.22, 0 );
				return;

			}

			if ( mode === 'swing' ) {

				const phase = ( t * 2.2 ) % 1.0;
				const swingAngle = Math.sin( phase * Math.PI * 2 ) * 1.25 - 0.65;
				bodyRig.position.y = Math.max( 0, Math.sin( phase * Math.PI * 2 ) ) * 0.06;
				bodyRig.rotation.y = Math.sin( phase * Math.PI * 2 ) * 0.24;
				rightArmPivot.rotation.set( swingAngle, 0, - 0.15 );
				leftArmPivot.rotation.set( - swingAngle * 0.35, 0, 0.12 );
				leftLegPivot.rotation.x = 0.24;
				rightLegPivot.rotation.x = - 0.24;
				headPivot.rotation.set( 0, - bodyRig.rotation.y * 0.5, 0 );
				return;

			}

			// Default heroic walk cycle with rhythmic sword flourish
			const stride = Math.sin( t * speed );
			const bob = Math.abs( Math.cos( t * speed ) ) * 0.055;
			const flourish = Math.pow( Math.max( 0, Math.sin( t * 1.35 ) ), 6 ) * 1.05;

			bodyRig.position.y = bob;
			bodyRig.rotation.y = stride * 0.06;
			leftLegPivot.rotation.x = stride * 0.62;
			rightLegPivot.rotation.x = - stride * 0.62;
			leftArmPivot.rotation.set( - stride * 0.55, 0, 0.06 );
			rightArmPivot.rotation.set( stride * 0.42 - 0.28 - flourish, 0, - 0.06 );
			headPivot.rotation.set( 0.04 * Math.sin( t * speed * 2 ), Math.sin( t * 1.2 ) * 0.16, 0 );

		} );

	}

	const valid = THEME_PROP_TYPES.VOXEL_BLOCK.join( ', ' );
	throw new RangeError( `WorldKitLibrary.buildVoxelProp: unknown type "${ type }". Expected one of: ${ valid }.` );

}

/**
 * Builds a procedural `FANTASY_MEDIEVAL` theme prop (`STONE_ARCH`, `TORCH_SCONCE`,
 * `TREASURE_CHEST`, `BROAD_SWORD`, `CRYSTAL_PEDESTAL`).
 *
 * @param {string} type - Fantasy prop type identifier.
 * @param {Object} [options={}] - Builder options (`{ scale, seed, castShadow, receiveShadow, enableLight }`).
 * @return {Group} Grounded 3D prop group with `evaluate( timeSeconds )` and `dispose()`.
 */
export function buildFantasyProp( type, options = {} ) {

	const key = typeof type === 'string' ? type.toUpperCase() : '';
	const ctx = _createKitContext( WORLD_KIT_THEMES.FANTASY_MEDIEVAL, key, options );
	const { group, opts } = ctx;

	if ( key === 'STONE_ARCH' ) {

		const matStone = ctx.createStdMaterial( 'ashlarStone', { color: 0x7c7f85, roughness: 0.9, metalness: 0.04 } );
		const matStoneDark = ctx.createStdMaterial( 'plinthStone', { color: 0x5c6068, roughness: 0.92, metalness: 0.05 } );
		const matTrim = ctx.createStdMaterial( 'carvedTrim', { color: 0x94989e, roughness: 0.84, metalness: 0.06 } );

		const span = opts.span !== undefined ? Math.max( 1.2, Number( opts.span ) ) : 2.6;
		const pillarH = opts.pillarHeight !== undefined ? Math.max( 1.2, Number( opts.pillarHeight ) ) : 2.4;
		const halfSpan = span * 0.5;

		// Left and right stepped plinths, columns, and capitals
		const plinthGeo = ctx.trackGeo( new BoxGeometry( 0.72, 0.34, 0.72 ) );
		const pillarGeo = ctx.trackGeo( new BoxGeometry( 0.52, pillarH, 0.56 ) );
		const capGeo = ctx.trackGeo( new BoxGeometry( 0.68, 0.22, 0.68 ) );

		for ( let side = - 1; side <= 1; side += 2 ) {

			const x = side * halfSpan;
			const plinth = ctx.makeMesh( plinthGeo, matStoneDark, `ArchPlinth_${ side }` );
			plinth.position.set( x, 0.17, 0 );
			group.add( plinth );

			const pillar = ctx.makeMesh( pillarGeo, matStone, `ArchPillar_${ side }` );
			pillar.position.set( x, 0.34 + pillarH * 0.5, 0 );
			group.add( pillar );

			const cap = ctx.makeMesh( capGeo, matTrim, `ArchCapital_${ side }` );
			cap.position.set( x, 0.34 + pillarH + 0.11, 0 );
			group.add( cap );

		}

		// Curved voussoir arch ring (11 radial carved stones + enlarged keystone)
		const archCenterY = 0.34 + pillarH + 0.14;
		const archRadius = halfSpan;
		const segments = 11;
		const voussoirGeo = ctx.trackGeo( new BoxGeometry( 0.44, 0.48, 0.56 ) );

		for ( let i = 0; i < segments; i ++ ) {

			const frac = i / ( segments - 1 );
			const angle = Math.PI * ( 1 - frac );
			const isKeystone = i === Math.floor( segments / 2 );
			const mat = isKeystone ? matTrim : ( i % 2 === 0 ? matStone : matStoneDark );
			const stone = ctx.makeMesh( voussoirGeo, mat, isKeystone ? 'ArchKeystone' : `ArchVoussoir_${ i }` );
			stone.position.set(
				Math.cos( angle ) * archRadius,
				archCenterY + Math.sin( angle ) * archRadius,
				0
			);
			stone.rotation.z = angle - Math.PI * 0.5;
			if ( i % 2 === 1 ) stone.scale.z = 0.97; // neighbours overlap, and would flicker in the same plane
			if ( isKeystone ) stone.scale.set( 1.18, 1.32, 1.12 );
			group.add( stone );

		}

		return ctx.finalize();

	}

	if ( key === 'TORCH_SCONCE' ) {

		const matIron = ctx.createStdMaterial( 'wroughtIron', { color: 0x35383d, roughness: 0.58, metalness: 0.85 } );
		const matWood = ctx.createStdMaterial( 'sconceWood', { color: 0x5c3c24, roughness: 0.88, metalness: 0.04 } );
		const matBrass = ctx.createStdMaterial( 'sconceBrass', { color: 0xb88b3b, roughness: 0.38, metalness: 0.86 } );
		const matFlameOuter = ctx.createStdMaterial( 'sconceFlameOuter', {
			color: 0xff7b1c,
			emissive: 0xff5a00,
			emissiveIntensity: 2.5,
			roughness: 0.3,
			transparent: true,
			opacity: 0.88
		} );
		const matFlameCore = ctx.createStdMaterial( 'sconceFlameCore', {
			color: 0xfff08a,
			emissive: 0xffd23f,
			emissiveIntensity: 3.2,
			roughness: 0.25
		} );

		// Floor-grounded wrought-iron mounting post/backplate assembly (y >= 0)
		const backplate = ctx.makeMesh( new BoxGeometry( 0.24, 0.72, 0.06 ), matIron, 'SconceBackplate' );
		backplate.position.set( 0, 0.36, - 0.16 );
		group.add( backplate );

		const bracketArm = ctx.makeMesh( new BoxGeometry( 0.08, 0.08, 0.28 ), matIron, 'SconceArm' );
		bracketArm.position.set( 0, 0.44, - 0.04 );
		group.add( bracketArm );

		const ring = ctx.makeMesh( new TorusGeometry( 0.09, 0.022, 8, 16 ), matIron, 'SconceRing' );
		ring.position.set( 0, 0.44, 0.08 );
		ring.rotation.x = Math.PI * 0.5;
		group.add( ring );

		const torchGroup = new Group();
		torchGroup.name = 'SconceTorch';
		torchGroup.position.set( 0, 0.44, 0.08 );
		torchGroup.rotation.x = 0.26;

		const handle = ctx.makeMesh( new CylinderGeometry( 0.055, 0.036, 0.62, 10 ), matWood, 'TorchHandle' );
		handle.position.y = 0.08;
		const cup = ctx.makeMesh( new CylinderGeometry( 0.10, 0.06, 0.14, 10 ), matBrass, 'TorchCup' );
		cup.position.y = 0.42;
		const flameOuter = ctx.makeMesh( new ConeGeometry( 0.095, 0.28, 10 ), matFlameOuter, 'TorchFlameOuter', { castShadow: false } );
		flameOuter.position.y = 0.62;
		const flameCore = ctx.makeMesh( new ConeGeometry( 0.052, 0.18, 8 ), matFlameCore, 'TorchFlameCore', { castShadow: false } );
		flameCore.position.y = 0.58;

		torchGroup.add( handle, cup, flameOuter, flameCore );
		group.add( torchGroup );

		let light = null;

		if ( opts.enableLight !== false ) {

			light = new PointLight( 0xff9238, 3.8, 9.0, 2.0 );
			light.position.set( 0, 1.08, 0.24 );
			group.add( light );

		}

		return ctx.finalize( ( t ) => {

			const f1 = Math.sin( t * 12.6 );
			const f2 = Math.cos( t * 18.9 + 0.8 );
			const pulse = 0.85 + 0.15 * ( 0.6 * f1 + 0.4 * f2 );

			flameOuter.scale.set( 0.92 + 0.12 * f1, 0.86 + 0.24 * pulse, 0.92 + 0.12 * f2 );
			flameCore.scale.set( 0.94 + 0.1 * f2, 0.9 + 0.2 * pulse, 0.94 + 0.1 * f1 );
			matFlameOuter.emissiveIntensity = 2.2 + 0.8 * pulse;
			matFlameCore.emissiveIntensity = 2.9 + 0.9 * pulse;
			if ( light ) light.intensity = 3.2 + 1.1 * pulse;

		} );

	}

	if ( key === 'TREASURE_CHEST' ) {

		const matOak = ctx.createStdMaterial( 'chestOak', { color: 0x6b4426, roughness: 0.82, metalness: 0.04 } );
		const matBrass = ctx.createStdMaterial( 'chestBrass', { color: 0xcfa03e, roughness: 0.32, metalness: 0.88 } );
		const matGold = ctx.createStdMaterial( 'chestGold', {
			color: 0xffd147,
			emissive: 0x4a3104,
			emissiveIntensity: 0.35,
			roughness: 0.22,
			metalness: 0.95
		} );
		const matRuby = ctx.createStdMaterial( 'chestRuby', {
			color: 0xe61c46,
			emissive: 0x66061b,
			emissiveIntensity: 0.6,
			roughness: 0.18,
			metalness: 0.2
		} );

		// Chest lower body (1.16w x 0.56h x 0.72d)
		const baseBody = ctx.makeMesh( new BoxGeometry( 1.16, 0.54, 0.72 ), matOak, 'ChestBase' );
		baseBody.position.y = 0.27;
		group.add( baseBody );

		// Forged brass bands & lock clasp
		const bandGeo = ctx.trackGeo( new BoxGeometry( 0.09, 0.56, 0.76 ) );
		for ( let side = - 1; side <= 1; side += 2 ) {

			const band = ctx.makeMesh( bandGeo, matBrass, `ChestBand_${ side }` );
			band.position.set( side * 0.42, 0.28, 0 );
			group.add( band );

		}

		const lockPlate = ctx.makeMesh( new BoxGeometry( 0.18, 0.22, 0.06 ), matBrass, 'ChestLockPlate' );
		lockPlate.position.set( 0, 0.46, 0.37 );
		group.add( lockPlate );

		// Gold treasure mound & faceted gems visible when lid opens
		const goldMound = ctx.makeMesh( new SphereGeometry( 0.42, 14, 10 ), matGold, 'TreasureMound' );
		goldMound.scale.set( 1.25, 0.38, 0.72 );
		goldMound.position.set( 0, 0.52, 0 );
		group.add( goldMound );

		const gemGeo = ctx.trackGeo( new OctahedronGeometry( 0.08, 0 ) );
		const gems = [];
		const gemOffsets = [[ - 0.24, 0.62, 0.08 ], [ 0.05, 0.66, - 0.04 ], [ 0.26, 0.61, 0.06 ]];

		for ( let i = 0; i < gemOffsets.length; i ++ ) {

			const gem = ctx.makeMesh( gemGeo, matRuby, `TreasureGem_${ i }` );
			gem.position.set( gemOffsets[ i ][ 0 ], gemOffsets[ i ][ 1 ], gemOffsets[ i ][ 2 ] );
			group.add( gem );
			gems.push( gem );

		}

		// Hinged arched lid pivoting at back top edge (y = 0.54, z = -0.36)
		const lidPivot = new Group();
		lidPivot.name = 'ChestLidPivot';
		lidPivot.position.set( 0, 0.54, - 0.36 );

		const lidArch = ctx.makeMesh(
			new CylinderGeometry( 0.36, 0.36, 1.16, 14, 1, false, 0, Math.PI ),
			matOak,
			'ChestLidArch'
		);
		lidArch.rotation.z = Math.PI * 0.5;
		lidArch.rotation.y = Math.PI * 0.5;
		lidArch.position.set( 0, 0, 0.36 );
		lidPivot.add( lidArch );

		const lidBandGeo = ctx.trackGeo( new CylinderGeometry( 0.38, 0.38, 0.09, 14, 1, false, 0, Math.PI ) );
		for ( let side = - 1; side <= 1; side += 2 ) {

			const lBand = ctx.makeMesh( lidBandGeo, matBrass, `ChestLidBand_${ side }` );
			lBand.rotation.z = Math.PI * 0.5;
			lBand.rotation.y = Math.PI * 0.5;
			lBand.position.set( side * 0.42, 0, 0.36 );
			lidPivot.add( lBand );

		}

		group.add( lidPivot );
		group.userData.lidPivot = lidPivot;

		return ctx.finalize( ( t, evalOpts ) => {

			const openAmount = evalOpts.open !== undefined
				? Math.max( 0, Math.min( 1, Number( evalOpts.open ) ) )
				: ( 0.5 + 0.5 * Math.sin( t * 1.1 ) );

			lidPivot.rotation.x = - openAmount * 1.15;
			matGold.emissiveIntensity = 0.25 + 0.45 * openAmount;

			for ( let i = 0; i < gems.length; i ++ ) {

				gems[ i ].rotation.y = t * 1.6 + i;

			}

		} );

	}

	if ( key === 'BROAD_SWORD' ) {

		const matSteel = ctx.createStdMaterial( 'forgedSteel', { color: 0xd4dce4, roughness: 0.24, metalness: 0.94 } );
		const matFuller = ctx.createStdMaterial( 'bladeFuller', { color: 0x8994a0, roughness: 0.36, metalness: 0.9 } );
		const matBrass = ctx.createStdMaterial( 'swordBrass', { color: 0xcfa03e, roughness: 0.3, metalness: 0.9 } );
		const matLeather = ctx.createStdMaterial( 'swordLeather', { color: 0x4f2c1b, roughness: 0.88, metalness: 0.04 } );
		const matRuby = ctx.createStdMaterial( 'pommelRuby', { color: 0xd81b3a, emissive: 0x450510, emissiveIntensity: 0.5, roughness: 0.2, metalness: 0.15 } );
		const matStone = ctx.createStdMaterial( 'swordStone', { color: 0x626770, roughness: 0.9, metalness: 0.05 } );

		const withPedestal = opts.withPedestal !== false;
		const swordOffsetY = withPedestal ? 0.32 : 0.0;

		if ( withPedestal ) {

			const rock = ctx.makeMesh( new DodecahedronGeometry( 0.48, 0 ), matStone, 'SwordStoneBase' );
			rock.scale.set( 1.2, 0.52, 1.0 );
			rock.position.y = 0.20;
			group.add( rock );

		}

		const sword = new Group();
		sword.name = 'BroadSwordAssembly';
		sword.position.y = swordOffsetY;

		// Pointed down into stone (pommel high) when withPedestal, or pommel at y = 0 when standalone
		const bladeLen = 1.15;
		const blade = ctx.makeMesh( new BoxGeometry( 0.13, bladeLen, 0.032 ), matSteel, 'BroadSwordBlade' );
		blade.position.y = 0.62;
		const fuller = ctx.makeMesh( new BoxGeometry( 0.04, bladeLen * 0.78, 0.038 ), matFuller, 'BroadSwordFuller' );
		fuller.position.y = 0.60;
		const tip = ctx.makeMesh( new ConeGeometry( 0.078, 0.24, 4 ), matSteel, 'BroadSwordTip' );
		tip.rotation.y = Math.PI * 0.25;
		tip.scale.set( 1.0, 1.0, 0.34 );
		tip.position.y = 0.62 + bladeLen * 0.5 + 0.12;

		const guard = ctx.makeMesh( new BoxGeometry( 0.44, 0.075, 0.085 ), matBrass, 'BroadSwordGuard' );
		guard.position.y = 0.04;
		const grip = ctx.makeMesh( new CylinderGeometry( 0.034, 0.038, 0.30, 10 ), matLeather, 'BroadSwordGrip' );
		grip.position.y = - 0.14;
		const pommel = ctx.makeMesh( new OctahedronGeometry( 0.068, 0 ), matBrass, 'BroadSwordPommel' );
		pommel.position.y = - 0.32;
		const gem = ctx.makeMesh( new OctahedronGeometry( 0.036, 0 ), matRuby, 'BroadSwordGem' );
		gem.position.set( 0, - 0.32, 0.042 );

		sword.add( blade, fuller, tip, guard, grip, pommel, gem );

		if ( withPedestal ) {

			// Blade planted upright in the stone (tip buried, hilt skyward)
			sword.rotation.z = Math.PI;
			sword.position.y = 1.24;

		} else {

			// Grounded with pommel resting at y = 0
			sword.position.y = 0.39;

		}

		group.add( sword );
		return ctx.finalize();

	}

	if ( key === 'CRYSTAL_PEDESTAL' ) {

		const accent = opts.crystalColor !== undefined ? opts.crystalColor : 0x4de8ff;
		const matMarble = ctx.createStdMaterial( 'altarMarble', { color: 0xb8bec6, roughness: 0.64, metalness: 0.06 } );
		const matGold = ctx.createStdMaterial( 'altarGold', { color: 0xd9a840, roughness: 0.28, metalness: 0.92 } );
		const matCrystal = ctx.createPhysMaterial( 'arcaneCrystal', {
			color: accent,
			emissive: accent,
			emissiveIntensity: 1.4,
			roughness: 0.14,
			metalness: 0.1,
			transmission: 0.55,
			ior: 1.52,
			thickness: 0.4,
			transparent: true,
			opacity: 0.92
		} );

		// Stepped octagonal pedestal
		const base1 = ctx.makeMesh( new CylinderGeometry( 0.66, 0.74, 0.18, 8 ), matMarble, 'PedestalTier1' );
		base1.position.y = 0.09;
		const base2 = ctx.makeMesh( new CylinderGeometry( 0.48, 0.56, 0.16, 8 ), matMarble, 'PedestalTier2' );
		base2.position.y = 0.26;
		const shaft = ctx.makeMesh( new CylinderGeometry( 0.30, 0.36, 0.78, 8 ), matMarble, 'PedestalShaft' );
		shaft.position.y = 0.73;
		const cap = ctx.makeMesh( new CylinderGeometry( 0.46, 0.34, 0.16, 8 ), matMarble, 'PedestalCap' );
		cap.position.y = 1.20;
		const trimRing = ctx.makeMesh( new TorusGeometry( 0.38, 0.032, 8, 24 ), matGold, 'PedestalTrimRing' );
		trimRing.rotation.x = Math.PI * 0.5;
		trimRing.position.y = 1.28;
		group.add( base1, base2, shaft, cap, trimRing );

		// Levitating arcane crystal & orbiting rune halo
		const crystal = ctx.makeMesh( new OctahedronGeometry( 0.28, 0 ), matCrystal, 'LevitatingCrystal' );
		crystal.scale.set( 0.75, 1.45, 0.75 );
		crystal.position.y = 1.84;
		group.add( crystal );

		const halo = ctx.makeMesh( new TorusGeometry( 0.42, 0.022, 8, 32 ), matGold, 'CrystalHalo' );
		halo.position.y = 1.84;
		group.add( halo );

		let light = null;

		if ( opts.enableLight !== false ) {

			light = new PointLight( accent, 3.2, 8.0, 2.0 );
			light.position.set( 0, 1.84, 0 );
			group.add( light );

		}

		return ctx.finalize( ( t ) => {

			const hover = Math.sin( t * 2.2 ) * 0.10;
			const pulse = 0.8 + 0.2 * Math.sin( t * 3.8 );

			crystal.position.y = 1.84 + hover;
			crystal.rotation.y = t * 1.1;
			halo.position.y = 1.84 + hover * 0.6;
			halo.rotation.set( 0.55 + Math.sin( t * 1.4 ) * 0.3, t * 1.6, 0.25 );
			matCrystal.emissiveIntensity = 1.1 + 0.85 * pulse;
			if ( light ) light.intensity = 2.6 + 1.2 * pulse;

		} );

	}

	const valid = THEME_PROP_TYPES.FANTASY_MEDIEVAL.join( ', ' );
	throw new RangeError( `WorldKitLibrary.buildFantasyProp: unknown type "${ type }". Expected one of: ${ valid }.` );

}

/**
 * Builds a procedural `SCIFI_CORRIDOR` theme prop (`HOLO_CONSOLE`, `NEON_PILLAR`,
 * `ENERGY_CORE`, `CRYO_POD`).
 *
 * @param {string} type - Sci-Fi prop type identifier.
 * @param {Object} [options={}] - Builder options (`{ scale, seed, accentColor, castShadow, receiveShadow, enableLight }`).
 * @return {Group} Grounded 3D prop group with `evaluate( timeSeconds )` and `dispose()`.
 */
export function buildSciFiProp( type, options = {} ) {

	const key = typeof type === 'string' ? type.toUpperCase() : '';
	const ctx = _createKitContext( WORLD_KIT_THEMES.SCIFI_CORRIDOR, key, options );
	const { group, opts } = ctx;
	const accent = opts.accentColor !== undefined ? opts.accentColor : 0x00e5ff;

	if ( key === 'HOLO_CONSOLE' ) {

		const matHull = ctx.createStdMaterial( 'consoleHull', { color: 0x353c48, roughness: 0.42, metalness: 0.78 } );
		const matDark = ctx.createStdMaterial( 'consoleDark', { color: 0x1e232c, roughness: 0.55, metalness: 0.65 } );
		const matNeon = ctx.createStdMaterial( 'consoleNeon', {
			color: accent,
			emissive: accent,
			emissiveIntensity: 2.0,
			roughness: 0.2
		} );
		const matHolo = ctx.createStdMaterial( 'consoleHolo', {
			color: accent,
			emissive: accent,
			emissiveIntensity: 2.2,
			roughness: 0.15,
			transparent: true,
			opacity: 0.48,
			side: DoubleSide
		} );

		// Armored console pedestal & angled control deck
		const base = ctx.makeMesh( new BoxGeometry( 1.28, 0.16, 0.74 ), matDark, 'ConsoleBase' );
		base.position.y = 0.08;
		const stand = ctx.makeMesh( new BoxGeometry( 0.92, 0.82, 0.52 ), matHull, 'ConsoleStand' );
		stand.position.y = 0.57;
		const deck = ctx.makeMesh( new BoxGeometry( 1.38, 0.14, 0.78 ), matHull, 'ConsoleDeck' );
		deck.position.set( 0, 1.02, 0.06 );
		deck.rotation.x = 0.22;
		const keyboard = ctx.makeMesh( new BoxGeometry( 1.04, 0.03, 0.34 ), matDark, 'ConsoleKeypad' );
		keyboard.position.set( 0, 1.06, 0.22 );
		keyboard.rotation.x = 0.22;
		const strip = ctx.makeMesh( new BoxGeometry( 1.06, 0.025, 0.045 ), matNeon, 'ConsoleStatusStrip' );
		strip.position.set( 0, 1.13, - 0.02 );
		strip.rotation.x = 0.22;
		const emitter = ctx.makeMesh( new CylinderGeometry( 0.18, 0.24, 0.08, 16 ), matDark, 'HoloEmitter' );
		emitter.position.set( 0, 1.14, - 0.12 );
		group.add( base, stand, deck, keyboard, strip, emitter );

		// Floating holographic projection (core + dual gyro rings + screen pane)
		const holoGroup = new Group();
		holoGroup.name = 'HoloProjection';
		holoGroup.position.set( 0, 1.62, - 0.12 );

		const holoCore = ctx.makeMesh( new OctahedronGeometry( 0.18, 0 ), matHolo, 'HoloCore', { castShadow: false } );
		const holoRingA = ctx.makeMesh( new TorusGeometry( 0.32, 0.016, 8, 32 ), matNeon, 'HoloRingA', { castShadow: false } );
		const holoRingB = ctx.makeMesh( new TorusGeometry( 0.42, 0.012, 8, 32 ), matHolo, 'HoloRingB', { castShadow: false } );
		const holoScreen = ctx.makeMesh( new PlaneGeometry( 1.05, 0.52 ), matHolo, 'HoloScreen', { castShadow: false } );
		holoScreen.position.set( 0, 0.04, - 0.22 );
		holoGroup.add( holoCore, holoRingA, holoRingB, holoScreen );
		group.add( holoGroup );

		return ctx.finalize( ( t ) => {

			holoGroup.position.y = 1.62 + Math.sin( t * 2.6 ) * 0.05;
			holoCore.rotation.set( t * 0.9, t * 1.4, 0 );
			holoRingA.rotation.set( Math.PI * 0.35, t * 1.8, t * 0.7 );
			holoRingB.rotation.set( - Math.PI * 0.25, - t * 1.2, 0 );
			matHolo.emissiveIntensity = 1.8 + 0.65 * Math.sin( t * 5.2 );

		} );

	}

	if ( key === 'NEON_PILLAR' ) {

		const height = opts.height !== undefined ? Math.max( 1.2, Number( opts.height ) ) : 3.2;
		const matArmor = ctx.createStdMaterial( 'pillarArmor', { color: 0x2d333d, roughness: 0.46, metalness: 0.82 } );
		const matRib = ctx.createStdMaterial( 'pillarRib', { color: 0x4c5666, roughness: 0.34, metalness: 0.88 } );
		const matNeon = ctx.createStdMaterial( 'pillarNeon', {
			color: accent,
			emissive: accent,
			emissiveIntensity: 2.4,
			roughness: 0.2
		} );

		const base = ctx.makeMesh( new CylinderGeometry( 0.44, 0.52, 0.28, 8 ), matRib, 'PillarBase' );
		base.position.y = 0.14;
		const shaft = ctx.makeMesh( new CylinderGeometry( 0.32, 0.32, height - 0.56, 8 ), matArmor, 'PillarShaft' );
		shaft.position.y = height * 0.5;
		const cap = ctx.makeMesh( new CylinderGeometry( 0.52, 0.44, 0.28, 8 ), matRib, 'PillarCap' );
		cap.position.y = height - 0.14;
		group.add( base, shaft, cap );

		// Structural rib collars
		const collarGeo = ctx.trackGeo( new CylinderGeometry( 0.38, 0.38, 0.12, 8 ) );
		for ( let i = 1; i <= 3; i ++ ) {

			const collar = ctx.makeMesh( collarGeo, matRib, `PillarCollar_${ i }` );
			collar.position.y = ( height * i ) / 4;
			group.add( collar );

		}

		// 4 vertical neon corridor light strips
		const stripGeo = ctx.trackGeo( new BoxGeometry( 0.055, height - 0.68, 0.055 ) );
		for ( let i = 0; i < 4; i ++ ) {

			const angle = ( i * Math.PI ) * 0.5 + Math.PI * 0.25;
			const strip = ctx.makeMesh( stripGeo, matNeon, `PillarNeonStrip_${ i }`, { castShadow: false } );
			strip.position.set( Math.cos( angle ) * 0.33, height * 0.5, Math.sin( angle ) * 0.33 );
			group.add( strip );

		}

		return ctx.finalize( ( t ) => {

			matNeon.emissiveIntensity = 2.0 + 0.65 * Math.sin( t * 3.0 );

		} );

	}

	if ( key === 'ENERGY_CORE' ) {

		const matChassis = ctx.createStdMaterial( 'reactorChassis', { color: 0x2a313c, roughness: 0.42, metalness: 0.85 } );
		const matSteel = ctx.createStdMaterial( 'reactorSteel', { color: 0x627082, roughness: 0.3, metalness: 0.9 } );
		const matGlass = ctx.createPhysMaterial( 'reactorGlass', {
			color: 0xd6f4ff,
			roughness: 0.12,
			metalness: 0.05,
			transmission: 0.78,
			ior: 1.46,
			thickness: 0.2,
			transparent: true,
			opacity: 0.36
		} );
		const matPlasma = ctx.createStdMaterial( 'reactorPlasma', {
			color: accent,
			emissive: accent,
			emissiveIntensity: 3.0,
			roughness: 0.15
		} );

		// Armored base & top collector cap
		const base = ctx.makeMesh( new CylinderGeometry( 0.68, 0.82, 0.30, 12 ), matChassis, 'ReactorBase' );
		base.position.y = 0.15;
		const topCap = ctx.makeMesh( new CylinderGeometry( 0.58, 0.68, 0.26, 12 ), matChassis, 'ReactorCap' );
		topCap.position.y = 2.18;
		group.add( base, topCap );

		// 3 outer structural containment struts
		const strutGeo = ctx.trackGeo( new BoxGeometry( 0.12, 1.88, 0.16 ) );
		for ( let i = 0; i < 3; i ++ ) {

			const a = ( i * Math.PI * 2 ) / 3;
			const strut = ctx.makeMesh( strutGeo, matSteel, `ReactorStrut_${ i }` );
			strut.position.set( Math.cos( a ) * 0.60, 1.18, Math.sin( a ) * 0.60 );
			strut.rotation.y = - a;
			group.add( strut );

		}

		// Glass containment tube
		const tube = ctx.makeMesh( new CylinderGeometry( 0.46, 0.46, 1.76, 20 ), matGlass, 'ReactorTube', { castShadow: false } );
		tube.position.y = 1.18;
		group.add( tube );

		// Central plasma sphere & counter-rotating gyro coils
		const coreSphere = ctx.makeMesh( new SphereGeometry( 0.26, 18, 14 ), matPlasma, 'PlasmaSphere', { castShadow: false } );
		coreSphere.position.y = 1.18;
		const coilA = ctx.makeMesh( new TorusGeometry( 0.36, 0.032, 10, 32 ), matSteel, 'ReactorCoilA' );
		coilA.position.y = 1.18;
		const coilB = ctx.makeMesh( new TorusGeometry( 0.31, 0.024, 10, 32 ), matPlasma, 'ReactorCoilB', { castShadow: false } );
		coilB.position.y = 1.18;
		group.add( coreSphere, coilA, coilB );

		let light = null;

		if ( opts.enableLight !== false ) {

			light = new PointLight( accent, 4.5, 10.0, 2.0 );
			light.position.set( 0, 1.18, 0 );
			group.add( light );

		}

		return ctx.finalize( ( t ) => {

			const pulse = 0.85 + 0.15 * Math.sin( t * 5.0 );
			coreSphere.scale.setScalar( 0.92 + 0.14 * pulse );
			coilA.rotation.set( t * 1.4, t * 1.9, 0 );
			coilB.rotation.set( - t * 2.1, t * 1.1, Math.PI * 0.25 );
			matPlasma.emissiveIntensity = 2.4 + 1.2 * pulse;
			if ( light ) light.intensity = 3.8 + 1.5 * pulse;

		} );

	}

	if ( key === 'CRYO_POD' ) {

		const matWhite = ctx.createStdMaterial( 'cryoShell', { color: 0xd0d7e0, roughness: 0.36, metalness: 0.42 } );
		const matMetal = ctx.createStdMaterial( 'cryoMetal', { color: 0x3b4452, roughness: 0.44, metalness: 0.82 } );
		const matGlass = ctx.createPhysMaterial( 'cryoGlass', {
			color: 0xbceeff,
			roughness: 0.16,
			metalness: 0.05,
			transmission: 0.72,
			ior: 1.48,
			thickness: 0.18,
			transparent: true,
			opacity: 0.44
		} );
		const matCryoGlow = ctx.createStdMaterial( 'cryoGlow', {
			color: 0x62e6ff,
			emissive: 0x26c8ff,
			emissiveIntensity: 2.0,
			roughness: 0.2
		} );

		// Heavy base platform & top canopy cap
		const base = ctx.makeMesh( new CylinderGeometry( 0.66, 0.74, 0.28, 16 ), matMetal, 'CryoBase' );
		base.position.y = 0.14;
		const topCap = ctx.makeMesh( new CylinderGeometry( 0.60, 0.66, 0.28, 16 ), matWhite, 'CryoTopCap' );
		topCap.position.y = 2.26;
		group.add( base, topCap );

		// Ribbed metallic rear spine
		const spine = ctx.makeMesh( new BoxGeometry( 0.52, 1.94, 0.28 ), matWhite, 'CryoSpine' );
		spine.position.set( 0, 1.22, - 0.44 );
		group.add( spine );

		// Frosted cylindrical stasis chamber
		const chamber = ctx.makeMesh( new CylinderGeometry( 0.50, 0.50, 1.84, 20 ), matGlass, 'CryoChamber', { castShadow: false } );
		chamber.position.y = 1.20;
		group.add( chamber );

		// Internal cryo emitter rings
		const ringGeo = ctx.trackGeo( new TorusGeometry( 0.42, 0.024, 8, 28 ) );
		const ringBot = ctx.makeMesh( ringGeo, matCryoGlow, 'CryoRingBottom', { castShadow: false } );
		ringBot.rotation.x = Math.PI * 0.5;
		ringBot.position.y = 0.36;
		const ringTop = ctx.makeMesh( ringGeo, matCryoGlow, 'CryoRingTop', { castShadow: false } );
		ringTop.rotation.x = Math.PI * 0.5;
		ringTop.position.y = 2.04;
		const scanRing = ctx.makeMesh( new TorusGeometry( 0.44, 0.016, 8, 28 ), matCryoGlow, 'CryoScanRing', { castShadow: false } );
		scanRing.rotation.x = Math.PI * 0.5;
		scanRing.position.y = 1.20;
		group.add( ringBot, ringTop, scanRing );

		return ctx.finalize( ( t ) => {

			scanRing.position.y = 1.20 + Math.sin( t * 1.4 ) * 0.72;
			matCryoGlow.emissiveIntensity = 1.6 + 0.7 * ( 0.5 + 0.5 * Math.sin( t * 2.8 ) );

		} );

	}

	const valid = THEME_PROP_TYPES.SCIFI_CORRIDOR.join( ', ' );
	throw new RangeError( `WorldKitLibrary.buildSciFiProp: unknown type "${ type }". Expected one of: ${ valid }.` );

}

/**
 * Builds a procedural `MODERN_STUDIO` theme prop (`CINEMA_CAMERA_PROP`, `SOFTBOX_STAND`,
 * `BOOM_MIC`, `NEON_SIGN_FRAME`).
 *
 * @param {string} type - Modern studio equipment prop type identifier.
 * @param {Object} [options={}] - Builder options (`{ scale, seed, accentColor, castShadow, receiveShadow }`).
 * @return {Group} Grounded 3D prop group with `evaluate( timeSeconds )` and `dispose()`.
 */
export function buildStudioEquipProp( type, options = {} ) {

	const key = typeof type === 'string' ? type.toUpperCase() : '';
	const ctx = _createKitContext( WORLD_KIT_THEMES.MODERN_STUDIO, key, options );
	const { group, opts } = ctx;

	if ( key === 'CINEMA_CAMERA_PROP' ) {

		const matBody = ctx.createStdMaterial( 'camBody', { color: 0x22252b, roughness: 0.48, metalness: 0.45 } );
		const matCarbon = ctx.createStdMaterial( 'camCarbon', { color: 0x2d323b, roughness: 0.4, metalness: 0.6 } );
		const matChrome = ctx.createStdMaterial( 'camChrome', { color: 0xcbd2da, roughness: 0.22, metalness: 0.92 } );
		const matRingRed = ctx.createStdMaterial( 'camRingRed', { color: 0xd92626, roughness: 0.35, metalness: 0.65 } );
		const matLens = ctx.createPhysMaterial( 'camLensGlass', {
			color: 0x1a385c,
			roughness: 0.08,
			metalness: 0.1,
			clearcoat: 1.0,
			clearcoatRoughness: 0.06
		} );
		const matTally = ctx.createStdMaterial( 'camTally', {
			color: 0xff2233,
			emissive: 0xff1122,
			emissiveIntensity: 2.6,
			roughness: 0.25
		} );

		// 3 splayed tripod legs reaching from y = 0 to fluid head at y = 1.26
		const legGeo = ctx.trackGeo( new CylinderGeometry( 0.022, 0.018, 1.38, 8 ) );
		for ( let i = 0; i < 3; i ++ ) {

			const a = ( i * Math.PI * 2 ) / 3;
			const leg = ctx.makeMesh( legGeo, matCarbon, `TripodLeg_${ i }` );
			leg.position.set( Math.cos( a ) * 0.27, 0.63, Math.sin( a ) * 0.27 );
			leg.rotation.z = Math.cos( a ) * 0.38;
			leg.rotation.x = - Math.sin( a ) * 0.38;
			group.add( leg );

		}

		const spider = ctx.makeMesh( new CylinderGeometry( 0.11, 0.13, 0.12, 12 ), matBody, 'TripodHead' );
		spider.position.y = 1.28;
		group.add( spider );

		// Panning camera head assembly
		const headGroup = new Group();
		headGroup.name = 'CinemaCameraHead';
		headGroup.position.set( 0, 1.44, 0 );

		const camBody = ctx.makeMesh( new BoxGeometry( 0.26, 0.26, 0.40 ), matBody, 'CameraBody' );
		const battery = ctx.makeMesh( new BoxGeometry( 0.20, 0.20, 0.11 ), matCarbon, 'VMountBattery' );
		battery.position.set( 0, 0, - 0.25 );
		const topHandle = ctx.makeMesh( new BoxGeometry( 0.06, 0.05, 0.32 ), matCarbon, 'TopHandle' );
		topHandle.position.set( 0, 0.21, 0 );
		const handlePostF = ctx.makeMesh( new BoxGeometry( 0.05, 0.09, 0.05 ), matChrome, 'HandlePostFront' );
		handlePostF.position.set( 0, 0.16, 0.11 );
		const handlePostR = ctx.makeMesh( new BoxGeometry( 0.05, 0.09, 0.05 ), matChrome, 'HandlePostRear' );
		handlePostR.position.set( 0, 0.16, - 0.11 );

		// Stepped cinema prime lens + red focus ring + matte box
		const lensBarrel = ctx.makeMesh( new CylinderGeometry( 0.09, 0.095, 0.24, 18 ), matBody, 'CinemaLens' );
		lensBarrel.rotation.x = Math.PI * 0.5;
		lensBarrel.position.set( 0, - 0.01, 0.30 );
		const focusRing = ctx.makeMesh( new CylinderGeometry( 0.096, 0.096, 0.032, 18 ), matRingRed, 'FocusRing' );
		focusRing.rotation.x = Math.PI * 0.5;
		focusRing.position.set( 0, - 0.01, 0.32 );
		const lensGlass = ctx.makeMesh( new CylinderGeometry( 0.075, 0.075, 0.02, 18 ), matLens, 'LensElement' );
		lensGlass.rotation.x = Math.PI * 0.5;
		lensGlass.position.set( 0, - 0.01, 0.42 );
		const matteBox = ctx.makeMesh( new BoxGeometry( 0.32, 0.22, 0.12 ), matBody, 'MatteBox' );
		matteBox.position.set( 0, - 0.01, 0.45 );
		const tally = ctx.makeMesh( new SphereGeometry( 0.022, 10, 8 ), matTally, 'TallyLight', { castShadow: false } );
		tally.position.set( 0, 0.15, 0.19 );

		headGroup.add( camBody, battery, topHandle, handlePostF, handlePostR, lensBarrel, focusRing, lensGlass, matteBox, tally );
		group.add( headGroup );

		return ctx.finalize( ( t ) => {

			const blink = Math.sin( t * 4.0 ) > - 0.25 ? 2.8 : 0.4;
			matTally.emissiveIntensity = blink;
			headGroup.rotation.y = Math.sin( t * 0.65 ) * 0.18;

		} );

	}

	if ( key === 'SOFTBOX_STAND' ) {

		const matBlack = ctx.createStdMaterial( 'softboxBlack', { color: 0x1e2126, roughness: 0.62, metalness: 0.32 } );
		const matChrome = ctx.createStdMaterial( 'standChrome', { color: 0xd0d7df, roughness: 0.24, metalness: 0.92 } );
		const matDiffuser = ctx.createStdMaterial( 'softboxDiffuser', {
			color: 0xffffff,
			emissive: 0xfff6e8,
			emissiveIntensity: 2.2,
			roughness: 0.8
		} );

		// 3-leg light stand base
		const legGeo = ctx.trackGeo( new CylinderGeometry( 0.018, 0.018, 0.72, 8 ) );
		for ( let i = 0; i < 3; i ++ ) {

			const a = ( i * Math.PI * 2 ) / 3;
			const leg = ctx.makeMesh( legGeo, matBlack, `StandLeg_${ i }` );
			leg.position.set( Math.cos( a ) * 0.26, 0.18, Math.sin( a ) * 0.26 );
			leg.rotation.z = Math.cos( a ) * 1.05;
			leg.rotation.x = - Math.sin( a ) * 1.05;
			group.add( leg );

		}

		// Telescoping chrome vertical riser + locking collars
		const mast = ctx.makeMesh( new CylinderGeometry( 0.024, 0.032, 2.05, 10 ), matChrome, 'SoftboxMast' );
		mast.position.y = 1.08;
		const knob1 = ctx.makeMesh( new CylinderGeometry( 0.044, 0.044, 0.08, 10 ), matBlack, 'LockCollar1' );
		knob1.position.y = 1.12;
		const knob2 = ctx.makeMesh( new CylinderGeometry( 0.040, 0.040, 0.08, 10 ), matBlack, 'LockCollar2' );
		knob2.position.y = 1.72;
		group.add( mast, knob1, knob2 );

		// Softbox housing tilted gently downward toward subject
		const headGroup = new Group();
		headGroup.name = 'SoftboxHead';
		headGroup.position.set( 0, 2.16, 0 );
		headGroup.rotation.x = 0.28;

		const hood = ctx.makeMesh( new CylinderGeometry( 0.56, 0.16, 0.46, 4 ), matBlack, 'SoftboxHood' );
		hood.rotation.x = Math.PI * 0.5;
		hood.rotation.y = Math.PI * 0.25;
		hood.position.z = 0.16;

		const diffuser = ctx.makeMesh( new PlaneGeometry( 0.76, 0.76 ), matDiffuser, 'SoftboxDiffuser', { castShadow: false } );
		diffuser.position.z = 0.395;

		headGroup.add( hood, diffuser );
		group.add( headGroup );

		return ctx.finalize();

	}

	if ( key === 'BOOM_MIC' ) {

		const matBlack = ctx.createStdMaterial( 'boomBlack', { color: 0x22262c, roughness: 0.48, metalness: 0.55 } );
		const matChrome = ctx.createStdMaterial( 'boomChrome', { color: 0xcad1da, roughness: 0.26, metalness: 0.9 } );
		const matBlimp = ctx.createStdMaterial( 'micBlimp', { color: 0x767c84, roughness: 0.94, metalness: 0.04 } );

		// Weighted studio boom base + vertical mast
		const base = ctx.makeMesh( new CylinderGeometry( 0.34, 0.38, 0.08, 16 ), matBlack, 'BoomWeightedBase' );
		base.position.y = 0.04;
		const mast = ctx.makeMesh( new CylinderGeometry( 0.024, 0.028, 1.78, 10 ), matChrome, 'BoomMast' );
		mast.position.y = 0.93;
		const knuckle = ctx.makeMesh( new SphereGeometry( 0.06, 12, 10 ), matBlack, 'BoomKnuckle' );
		knuckle.position.y = 1.82;
		group.add( base, mast, knuckle );

		// Angled carbon boom pole + counterweight + shockmount + fuzzy blimp windscreen
		const armPivot = new Group();
		armPivot.name = 'BoomArmPivot';
		armPivot.position.set( 0, 1.82, 0 );
		armPivot.rotation.x = - 0.36;

		const pole = ctx.makeMesh( new CylinderGeometry( 0.015, 0.015, 2.20, 10 ), matBlack, 'BoomPole' );
		pole.rotation.x = Math.PI * 0.5;
		pole.position.z = 0.45;
		const weight = ctx.makeMesh( new CylinderGeometry( 0.055, 0.055, 0.14, 12 ), matBlack, 'BoomCounterweight' );
		weight.rotation.x = Math.PI * 0.5;
		weight.position.z = - 0.62;
		const cradle = ctx.makeMesh( new TorusGeometry( 0.068, 0.012, 8, 16 ), matChrome, 'ShockMount' );
		cradle.position.set( 0, - 0.09, 1.54 );
		const blimp = ctx.makeMesh( new CylinderGeometry( 0.068, 0.068, 0.34, 14 ), matBlimp, 'MicBlimp' );
		blimp.rotation.x = Math.PI * 0.5;
		blimp.position.set( 0, - 0.09, 1.54 );
		const capF = ctx.makeMesh( new SphereGeometry( 0.068, 12, 10 ), matBlimp, 'BlimpCapFront' );
		capF.position.set( 0, - 0.09, 1.71 );
		const capR = ctx.makeMesh( new SphereGeometry( 0.068, 12, 10 ), matBlimp, 'BlimpCapRear' );
		capR.position.set( 0, - 0.09, 1.37 );

		armPivot.add( pole, weight, cradle, blimp, capF, capR );
		group.add( armPivot );

		return ctx.finalize();

	}

	if ( key === 'NEON_SIGN_FRAME' ) {

		const w = opts.width !== undefined ? Math.max( 0.8, Number( opts.width ) ) : 2.6;
		const h = opts.height !== undefined ? Math.max( 0.5, Number( opts.height ) ) : 1.35;
		const accent = opts.accentColor !== undefined ? opts.accentColor : 0xff2ec4;
		const secondary = opts.secondaryColor !== undefined ? opts.secondaryColor : 0x00e5ff;

		const matFrame = ctx.createStdMaterial( 'signFrame', { color: 0x262b34, roughness: 0.44, metalness: 0.82 } );
		const matBacking = ctx.createStdMaterial( 'signBacking', { color: 0x12151c, roughness: 0.68, metalness: 0.3 } );
		const matNeonA = ctx.createStdMaterial( 'signNeonOuter', {
			color: accent,
			emissive: accent,
			emissiveIntensity: 2.5,
			roughness: 0.2
		} );
		const matNeonB = ctx.createStdMaterial( 'signNeonInner', {
			color: secondary,
			emissive: secondary,
			emissiveIntensity: 2.2,
			roughness: 0.2
		} );

		// Grounded support feet + backing panel centered at y = h * 0.5 + 0.16
		const centerY = h * 0.5 + 0.16;
		const footGeo = ctx.trackGeo( new BoxGeometry( 0.18, 0.16, 0.42 ) );
		for ( let side = - 1; side <= 1; side += 2 ) {

			const foot = ctx.makeMesh( footGeo, matFrame, `SignFoot_${ side }` );
			foot.position.set( side * ( w * 0.36 ), 0.08, 0 );
			group.add( foot );

		}

		const backing = ctx.makeMesh( new BoxGeometry( w, h, 0.08 ), matBacking, 'SignBacking' );
		backing.position.y = centerY;
		group.add( backing );

		// Outer structural aluminum frame rails
		const topRail = ctx.makeMesh( new BoxGeometry( w + 0.12, 0.08, 0.14 ), matFrame, 'FrameTop' );
		topRail.position.y = centerY + h * 0.5 + 0.02;
		const botRail = ctx.makeMesh( new BoxGeometry( w + 0.12, 0.08, 0.14 ), matFrame, 'FrameBottom' );
		botRail.position.y = centerY - h * 0.5 - 0.02;
		const leftRail = ctx.makeMesh( new BoxGeometry( 0.08, h + 0.12, 0.14 ), matFrame, 'FrameLeft' );
		leftRail.position.set( - w * 0.5 - 0.02, centerY, 0 );
		const rightRail = ctx.makeMesh( new BoxGeometry( 0.08, h + 0.12, 0.14 ), matFrame, 'FrameRight' );
		rightRail.position.set( w * 0.5 + 0.02, centerY, 0 );
		group.add( topRail, botRail, leftRail, rightRail );

		// Dual glowing neon border tubes mounted in front of backing
		const buildTubeBorder = ( bw, bh, mat, zOff, prefix ) => {

			const r = 0.024;
			const tTop = ctx.makeMesh( new CylinderGeometry( r, r, bw, 10 ), mat, `${ prefix }Top`, { castShadow: false } );
			tTop.rotation.z = Math.PI * 0.5;
			tTop.position.set( 0, centerY + bh * 0.5, zOff );
			const tBot = ctx.makeMesh( new CylinderGeometry( r, r, bw, 10 ), mat, `${ prefix }Bot`, { castShadow: false } );
			tBot.rotation.z = Math.PI * 0.5;
			tBot.position.set( 0, centerY - bh * 0.5, zOff );
			const tL = ctx.makeMesh( new CylinderGeometry( r, r, bh, 10 ), mat, `${ prefix }Left`, { castShadow: false } );
			tL.position.set( - bw * 0.5, centerY, zOff );
			const tR = ctx.makeMesh( new CylinderGeometry( r, r, bh, 10 ), mat, `${ prefix }Right`, { castShadow: false } );
			tR.position.set( bw * 0.5, centerY, zOff );
			group.add( tTop, tBot, tL, tR );

		};

		buildTubeBorder( w - 0.14, h - 0.14, matNeonA, 0.075, 'NeonOuter' );
		buildTubeBorder( w - 0.34, h - 0.34, matNeonB, 0.075, 'NeonInner' );

		return ctx.finalize( ( t ) => {

			const hum = 0.92 + 0.08 * Math.sin( t * 14.0 );
			const flicker = Math.sin( t * 23.0 ) > 0.96 ? 0.65 : 1.0;
			matNeonA.emissiveIntensity = 2.5 * hum * flicker;
			matNeonB.emissiveIntensity = 2.2 * ( 0.9 + 0.1 * Math.cos( t * 6.5 ) );

		} );

	}

	const valid = THEME_PROP_TYPES.MODERN_STUDIO.join( ', ' );
	throw new RangeError( `WorldKitLibrary.buildStudioEquipProp: unknown type "${ type }". Expected one of: ${ valid }.` );

}

/**
 * Unified dispatcher building any World-Kit prop given `( theme, type, options )`.
 *
 * @param {string|Object} theme - Theme identifier from {@link WORLD_KIT_THEMES}.
 * @param {string} type - Prop type identifier within the selected theme.
 * @param {Object} [options={}] - Optional prop configuration.
 * @return {Group} Grounded 3D prop group with `userData.kitTheme`, `userData.kitType`, `evaluate()`, and `dispose()`.
 */
export function buildWorldKitProp( theme, type, options = {} ) {

	const resolved = _resolveTheme( theme );

	switch ( resolved ) {

		case WORLD_KIT_THEMES.VOXEL_BLOCK:
			return buildVoxelProp( type, options );

		case WORLD_KIT_THEMES.FANTASY_MEDIEVAL:
			return buildFantasyProp( type, options );

		case WORLD_KIT_THEMES.SCIFI_CORRIDOR:
			return buildSciFiProp( type, options );

		case WORLD_KIT_THEMES.MODERN_STUDIO:
			return buildStudioEquipProp( type, options );

	}

	throw new RangeError( `WorldKitLibrary.buildWorldKitProp: unsupported theme "${ theme }".` );

}

/**
 * Lists all available prop type identifiers for a given theme, or returns a map of
 * all themes to their prop type arrays when `theme` is omitted.
 *
 * @param {string|Object|undefined} [theme] - Optional theme from {@link WORLD_KIT_THEMES}.
 * @return {Array<string>|Object<string, Array<string>>} Prop type list for the theme, or full theme catalog map.
 */
export function listWorldKitProps( theme ) {

	if ( theme === undefined || theme === null ) {

		return {
			VOXEL_BLOCK: THEME_PROP_TYPES.VOXEL_BLOCK.slice(),
			FANTASY_MEDIEVAL: THEME_PROP_TYPES.FANTASY_MEDIEVAL.slice(),
			SCIFI_CORRIDOR: THEME_PROP_TYPES.SCIFI_CORRIDOR.slice(),
			MODERN_STUDIO: THEME_PROP_TYPES.MODERN_STUDIO.slice()
		};

	}

	const resolved = _resolveTheme( theme );
	return THEME_PROP_TYPES[ resolved ].slice();

}
