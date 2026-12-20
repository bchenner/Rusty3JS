import {
	Color,
	MeshPhysicalMaterial,
	MeshPhysicalNodeMaterial
} from 'three/webgpu';
import {
	clamp,
	float,
	max,
	uniform,
	vec3
} from 'three/tsl';

import {
	architecturalPlasterNodes,
	asphaltPuddleNodes,
	brushedMetalNodes,
	ceramicTileNodes,
	fabricWeaveNodes,
	polishedConcreteNodes,
	proceduralFbm3D,
	proceduralNoise3D,
	weatheredPaintNodes,
	woodPlankNodes,
	worldSpaceUVScale
} from '../tsl/materials/ProceduralPBRNodes.js';

/**
 * Recursively freezes a plain object or array.
 *
 * @private
 * @param {any} value - Value to freeze.
 * @return {any} Deeply frozen value.
 */
function _deepFreeze( value ) {

	if ( value === null || typeof value !== 'object' ) return value;

	if ( Array.isArray( value ) ) {

		for ( let i = 0; i < value.length; i ++ ) {

			_deepFreeze( value[ i ] );

		}

	} else {

		const keys = Object.keys( value );

		for ( let i = 0; i < keys.length; i ++ ) {

			_deepFreeze( value[ keys[ i ] ] );

		}

	}

	return Object.freeze( value );

}

/**
 * Normalizes a hex integer, CSS string, `[ r, g, b ]` array, `Vector3`, or `Color`
 * into a fresh Three.js `Color`.
 *
 * @private
 * @param {any} value - Color input.
 * @param {number} fallbackHex - Fallback sRGB hex integer.
 * @return {Color} Resolved `Color` instance.
 */
function _resolveColor( value, fallbackHex ) {

	const c = new Color();

	if ( value === undefined || value === null ) {

		c.setHex( fallbackHex );

	} else if ( value.isColor ) {

		c.copy( value );

	} else if ( Array.isArray( value ) ) {

		c.setRGB(
			value[ 0 ] !== undefined ? value[ 0 ] : 0.5,
			value[ 1 ] !== undefined ? value[ 1 ] : 0.5,
			value[ 2 ] !== undefined ? value[ 2 ] : 0.5
		);

	} else if ( value.isVector3 ) {

		c.setRGB( value.x, value.y, value.z );

	} else {

		c.set( value );

	}

	return c;

}

/**
 * Resolves a case-insensitive preset name to its canonical key in {@link STUDIO_MATERIAL_PRESETS}.
 *
 * @private
 * @param {string} presetName - Requested preset name.
 * @return {string} Canonical uppercase preset key.
 */
function _resolvePresetKey( presetName ) {

	if ( typeof presetName !== 'string' || presetName.trim().length === 0 ) {

		throw new Error( 'MaterialLibrary: Preset name must be a non-empty string.' );

	}

	const key = presetName.trim().toUpperCase();

	if ( ! STUDIO_MATERIAL_PRESETS[ key ] ) {

		const available = Object.keys( STUDIO_MATERIAL_PRESETS ).sort().join( ', ' );
		throw new Error( `MaterialLibrary: Unknown studio material preset "${ presetName }". Available presets: ${ available }.` );

	}

	return key;

}

/**
 * Resolves renderer target mode (`'webgpu'` or `'webgl'`).
 *
 * @private
 * @param {Object} overrides - User override options.
 * @return {('webgpu'|'webgl')} Canonical renderer type.
 */
function _resolveRendererType( overrides ) {

	const raw = overrides.rendererType !== undefined
		? overrides.rendererType
		: ( overrides.mode !== undefined ? overrides.mode : 'webgpu' );

	if ( typeof raw !== 'string' ) {

		throw new Error( `MaterialLibrary: Invalid rendererType "${ String( raw ) }". Expected 'webgpu', 'webgl', or 'standard'.` );

	}

	const normalized = raw.trim().toLowerCase();

	if ( normalized === 'webgpu' ) return 'webgpu';
	if ( normalized === 'webgl' || normalized === 'standard' ) return 'webgl';

	throw new Error( `MaterialLibrary: Unknown rendererType "${ raw }". Expected 'webgpu', 'webgl', or 'standard'.` );

}

/**
 * Frozen catalog of 14 physically calibrated studio material presets for WebGPU procedural
 * PBR (`MeshPhysicalNodeMaterial` + `ProceduralPBRNodes`) and WebGL fallback (`MeshPhysicalMaterial`).
 *
 * @constant
 * @type {Object<string, Object>}
 */
export const STUDIO_MATERIAL_PRESETS = /*@__PURE__*/ _deepFreeze( {

	PLASTER_WARM: {
		name: 'PLASTER_WARM',
		label: 'Warm Gallery Plaster',
		category: 'architectural',
		procedural: 'plaster',
		color: 0xc4b8aa,
		roughness: 0.86,
		metalness: 0.0,
		ior: 1.5,
		specularIntensity: 0.35,
		proceduralOptions: {
			variation: 0.08,
			scale: 2.4
		}
	},

	PLASTER_COOL: {
		name: 'PLASTER_COOL',
		label: 'Cool Studio Drywall',
		category: 'architectural',
		procedural: 'plaster',
		color: 0xb6bec7,
		roughness: 0.84,
		metalness: 0.0,
		ior: 1.5,
		specularIntensity: 0.35,
		proceduralOptions: {
			variation: 0.06,
			scale: 2.6
		}
	},

	CONCRETE_STUDIO: {
		name: 'CONCRETE_STUDIO',
		label: 'Polished Studio Concrete',
		category: 'architectural',
		procedural: 'concrete',
		color: 0x6f7378,
		roughness: 0.42,
		metalness: 0.0,
		ior: 1.52,
		specularIntensity: 0.65,
		clearcoat: 0.12,
		clearcoatRoughness: 0.32,
		proceduralOptions: {
			variation: 0.18,
			scale: 1.6
		}
	},

	WOOD_OAK: {
		name: 'WOOD_OAK',
		label: 'Satin Oak Hardwood Planks',
		category: 'wood',
		procedural: 'wood',
		color: 0xa67c52,
		roughness: 0.46,
		metalness: 0.0,
		ior: 1.5,
		specularIntensity: 0.55,
		clearcoat: 0.18,
		clearcoatRoughness: 0.36,
		proceduralOptions: {
			grainColor: 0x6b4728,
			plankWidth: 0.22,
			plankLength: 1.4,
			scale: 1.0
		}
	},

	WOOD_WALNUT: {
		name: 'WOOD_WALNUT',
		label: 'Dark Walnut Planks',
		category: 'wood',
		procedural: 'wood',
		color: 0x5c3c26,
		roughness: 0.40,
		metalness: 0.0,
		ior: 1.5,
		specularIntensity: 0.60,
		clearcoat: 0.24,
		clearcoatRoughness: 0.28,
		proceduralOptions: {
			grainColor: 0x2e1a0e,
			plankWidth: 0.20,
			plankLength: 1.5,
			scale: 1.0
		}
	},

	TILE_CERAMIC: {
		name: 'TILE_CERAMIC',
		label: 'Architectural Ceramic Tile',
		category: 'architectural',
		procedural: 'tile',
		color: 0xc2beb6,
		roughness: 0.18,
		metalness: 0.0,
		ior: 1.54,
		specularIntensity: 0.85,
		clearcoat: 0.45,
		clearcoatRoughness: 0.12,
		proceduralOptions: {
			groutColor: 0x6c6a66,
			tileSize: 0.4,
			groutWidth: 0.025,
			scale: 1.0
		}
	},

	BRUSHED_STEEL: {
		name: 'BRUSHED_STEEL',
		label: 'Anisotropic Brushed Steel',
		category: 'metal',
		procedural: 'brushedMetal',
		color: 0xc8cfd6,
		roughness: 0.24,
		metalness: 0.94,
		anisotropy: 0.65,
		proceduralOptions: {
			roughnessVariation: 0.10,
			streakScale: 28,
			anisotropyStretch: 14,
			scale: 1.0
		}
	},

	BRUSHED_GOLD: {
		name: 'BRUSHED_GOLD',
		label: 'Anisotropic Brushed Gold',
		category: 'metal',
		procedural: 'brushedMetal',
		color: 0xd9b15f,
		roughness: 0.22,
		metalness: 0.96,
		anisotropy: 0.62,
		proceduralOptions: {
			roughnessVariation: 0.09,
			streakScale: 30,
			anisotropyStretch: 15,
			scale: 1.0
		}
	},

	WEATHERED_METAL: {
		name: 'WEATHERED_METAL',
		label: 'Weathered Painted Machinery Metal',
		category: 'metal',
		procedural: 'weatheredPaint',
		color: 0x4c606c,
		roughness: 0.55,
		metalness: 0.35,
		ior: 1.5,
		specularIntensity: 0.6,
		proceduralOptions: {
			underColor: 0xa4acb4,
			dirtColor: 0x231e19,
			wearAmount: 0.55,
			dirtAmount: 0.35,
			useCurvature: false,
			scale: 1.0
		}
	},

	FABRIC_VELVET: {
		name: 'FABRIC_VELVET',
		label: 'Upholstery Velvet Cloth',
		category: 'fabric',
		procedural: 'fabric',
		color: 0x5c2434,
		roughness: 0.88,
		metalness: 0.0,
		specularIntensity: 0.20,
		sheen: 0.85,
		sheenRoughness: 0.42,
		sheenColor: 0xb86d80,
		proceduralOptions: {
			threadScale: 45,
			sheenStrength: 0.18,
			scale: 1.0
		}
	},

	ASPHALT_WET: {
		name: 'ASPHALT_WET',
		label: 'Wet Noir Exterior Asphalt',
		category: 'exterior',
		procedural: 'asphalt',
		color: 0x26282c,
		roughness: 0.38,
		metalness: 0.0,
		ior: 1.333,
		specularIntensity: 0.85,
		clearcoat: 0.45,
		clearcoatRoughness: 0.08,
		proceduralOptions: {
			wetness: 0.45,
			puddleScale: 0.45,
			scale: 1.0
		}
	},

	NEON_LIGHT_BAR: {
		name: 'NEON_LIGHT_BAR',
		label: 'HDR Cinema Neon Light Bar',
		category: 'emissive',
		procedural: 'neon',
		color: 0xeafaff,
		emissive: 0x4de8ff,
		emissiveIntensity: 6.0,
		roughness: 0.16,
		metalness: 0.0,
		ior: 1.49,
		clearcoat: 0.8,
		clearcoatRoughness: 0.08,
		proceduralOptions: {
			scale: 1.0
		}
	},

	FROSTED_GLASS: {
		name: 'FROSTED_GLASS',
		label: 'Transmissive Frosted Architectural Glass',
		category: 'glass',
		procedural: 'frostedGlass',
		color: 0xeaf2f6,
		roughness: 0.24,
		metalness: 0.0,
		transmission: 0.88,
		ior: 1.52,
		thickness: 0.18,
		attenuationColor: 0xdaf0f4,
		attenuationDistance: 1.8,
		specularIntensity: 1.0,
		proceduralOptions: {
			scale: 1.0
		}
	},

	STUDIO_SKIN: {
		name: 'STUDIO_SKIN',
		label: 'Calibrated Studio Skin (SSS Ready)',
		category: 'organic',
		procedural: 'skin',
		color: 0xd9a184,
		roughness: 0.44,
		metalness: 0.0,
		ior: 1.4,
		specularIntensity: 0.48,
		clearcoat: 0.08,
		clearcoatRoughness: 0.35,
		sheen: 0.18,
		sheenRoughness: 0.65,
		sheenColor: 0xffd7c2,
		sssProfile: 'SKIN',
		proceduralOptions: {
			scale: 1.0
		}
	}

} );

const _DEFAULT_ROLE_MAP = /*@__PURE__*/ Object.freeze( {
	floor: 'CONCRETE_STUDIO',
	wall: 'PLASTER_WARM',
	ceiling: 'PLASTER_COOL',
	table: 'WOOD_OAK',
	desk: 'WOOD_WALNUT',
	pillar: 'CONCRETE_STUDIO',
	column: 'CONCRETE_STUDIO',
	window: 'FROSTED_GLASS',
	glass: 'FROSTED_GLASS',
	neon: 'NEON_LIGHT_BAR',
	light_bar: 'NEON_LIGHT_BAR',
	tile: 'TILE_CERAMIC',
	asphalt: 'ASPHALT_WET',
	road: 'ASPHALT_WET',
	street: 'ASPHALT_WET',
	metal: 'BRUSHED_STEEL',
	steel: 'BRUSHED_STEEL',
	gold: 'BRUSHED_GOLD',
	brass: 'BRUSHED_GOLD',
	velvet: 'FABRIC_VELVET',
	fabric: 'FABRIC_VELVET',
	couch: 'FABRIC_VELVET',
	sofa: 'FABRIC_VELVET',
	curtain: 'FABRIC_VELVET'
} );

const _FORWARDED_PHYSICAL_PROPS = [
	'clearcoat',
	'clearcoatRoughness',
	'sheen',
	'sheenRoughness',
	'anisotropy',
	'anisotropyRotation',
	'transmission',
	'ior',
	'thickness',
	'attenuationDistance',
	'specularIntensity',
	'envMapIntensity',
	'opacity',
	'transparent',
	'side',
	'wireframe',
	'depthWrite',
	'depthTest',
	'polygonOffset',
	'polygonOffsetFactor',
	'polygonOffsetUnits'
];

/**
 * Returns the alphabetically sorted list of all available studio material preset names.
 *
 * @return {Array<string>} Sorted preset names from {@link STUDIO_MATERIAL_PRESETS}.
 */
export function listStudioMaterials() {

	return Object.keys( STUDIO_MATERIAL_PRESETS ).sort();

}

/**
 * Builds the procedural WebGPU TSL node outputs for a studio material preset.
 *
 * @private
 * @param {Object} preset - Preset definition from {@link STUDIO_MATERIAL_PRESETS}.
 * @param {Object} params - Resolved scalar/color/procedural parameters.
 * @return {{colorNode: Node<vec3>, roughnessNode: Node<float>, metalnessNode?: Node<float>, emissiveNode?: Node<vec3>}} Procedural PBR nodes.
 */
function _buildProceduralNodes( preset, params ) {

	const pOpts = preset.proceduralOptions || {};
	const overrides = params.overrides;
	const scale = params.scale;

	switch ( preset.procedural ) {

		case 'plaster':
			return architecturalPlasterNodes( {
				baseColor: params.color,
				roughness: params.roughness,
				variation: overrides.variation !== undefined ? overrides.variation : pOpts.variation,
				scale
			} );

		case 'concrete':
			return polishedConcreteNodes( {
				baseColor: params.color,
				roughness: params.roughness,
				variation: overrides.variation !== undefined ? overrides.variation : pOpts.variation,
				scale
			} );

		case 'wood':
			return woodPlankNodes( {
				baseColor: params.color,
				grainColor: overrides.grainColor !== undefined ? overrides.grainColor : pOpts.grainColor,
				plankWidth: overrides.plankWidth !== undefined ? overrides.plankWidth : pOpts.plankWidth,
				plankLength: overrides.plankLength !== undefined ? overrides.plankLength : pOpts.plankLength,
				roughness: params.roughness,
				scale
			} );

		case 'tile':
			return ceramicTileNodes( {
				tileColor: overrides.tileColor !== undefined ? overrides.tileColor : params.color,
				groutColor: overrides.groutColor !== undefined ? overrides.groutColor : pOpts.groutColor,
				tileSize: overrides.tileSize !== undefined ? overrides.tileSize : pOpts.tileSize,
				groutWidth: overrides.groutWidth !== undefined ? overrides.groutWidth : pOpts.groutWidth,
				roughness: params.roughness,
				scale
			} );

		case 'brushedMetal':
			return brushedMetalNodes( {
				baseColor: params.color,
				roughness: params.roughness,
				roughnessVariation: overrides.roughnessVariation !== undefined ? overrides.roughnessVariation : pOpts.roughnessVariation,
				metalness: params.metalness,
				streakScale: overrides.streakScale !== undefined ? overrides.streakScale : pOpts.streakScale,
				anisotropyStretch: overrides.anisotropyStretch !== undefined ? overrides.anisotropyStretch : pOpts.anisotropyStretch,
				axis: overrides.axis,
				scale
			} );

		case 'weatheredPaint':
			return weatheredPaintNodes( {
				paintColor: overrides.paintColor !== undefined ? overrides.paintColor : params.color,
				underColor: overrides.underColor !== undefined ? overrides.underColor : pOpts.underColor,
				dirtColor: overrides.dirtColor !== undefined ? overrides.dirtColor : pOpts.dirtColor,
				roughness: params.roughness,
				wearAmount: overrides.wearAmount !== undefined ? overrides.wearAmount : pOpts.wearAmount,
				dirtAmount: overrides.dirtAmount !== undefined ? overrides.dirtAmount : pOpts.dirtAmount,
				useCurvature: overrides.useCurvature !== undefined ? Boolean( overrides.useCurvature ) : Boolean( pOpts.useCurvature ),
				scale
			} );

		case 'fabric':
			return fabricWeaveNodes( {
				baseColor: params.color,
				threadScale: overrides.threadScale !== undefined ? overrides.threadScale : pOpts.threadScale,
				roughness: params.roughness,
				sheenStrength: overrides.sheenStrength !== undefined ? overrides.sheenStrength : pOpts.sheenStrength,
				scale
			} );

		case 'asphalt': {

			const asphalt = asphaltPuddleNodes( {
				baseColor: params.color,
				wetness: overrides.wetness !== undefined ? overrides.wetness : pOpts.wetness,
				puddleScale: overrides.puddleScale !== undefined ? overrides.puddleScale : pOpts.puddleScale,
				scale
			} );

			if ( overrides.roughness !== undefined ) {

				const ratio = params.roughness / Math.max( preset.roughness, 0.05 );
				return {
					colorNode: asphalt.colorNode,
					roughnessNode: clamp( asphalt.roughnessNode.mul( uniform( ratio ) ), float( 0.03 ), float( 0.99 ) )
				};

			}

			return asphalt;

		}

		case 'neon': {

			const p = worldSpaceUVScale( scale );
			const phosphor = proceduralNoise3D( p.mul( 4.0 ) );
			const colorNode = uniform( params.color.clone() );
			const roughnessNode = clamp(
				uniform( params.roughness ).add( phosphor.sub( 0.5 ).mul( 0.05 ) ),
				float( 0.04 ),
				float( 0.85 )
			);
			const emissiveNode = uniform( params.emissive.clone() )
				.mul( uniform( params.emissiveIntensity ) )
				.mul( float( 0.94 ).add( phosphor.mul( 0.12 ) ) );

			return { colorNode, roughnessNode, emissiveNode };

		}

		case 'frostedGlass': {

			const p = worldSpaceUVScale( scale );
			const frostMicro = proceduralFbm3D( p.mul( 16.0 ), 3 );
			const frostFine = proceduralNoise3D( p.mul( 48.0 ) );
			const colorNode = max( uniform( params.color.clone() ).mul( float( 0.97 ).add( frostMicro.mul( 0.06 ) ) ), vec3( 0.0 ) );
			const roughnessNode = clamp(
				uniform( params.roughness )
					.add( frostMicro.sub( 0.5 ).mul( 0.12 ) )
					.add( frostFine.sub( 0.5 ).mul( 0.06 ) ),
				float( 0.04 ),
				float( 0.85 )
			);

			return { colorNode, roughnessNode };

		}

		case 'skin': {

			const p = worldSpaceUVScale( scale );
			const dermalTone = proceduralFbm3D( p.mul( 3.8 ), 3 );
			const pores = proceduralNoise3D( p.mul( 68.0 ) );
			const dermalMod = vec3(
				float( 0.96 ).add( dermalTone.mul( 0.09 ) ),
				float( 0.95 ).add( dermalTone.mul( 0.08 ) ),
				float( 0.94 ).add( dermalTone.mul( 0.08 ) )
			);
			const colorNode = max( uniform( params.color.clone() ).mul( dermalMod ), vec3( 0.0 ) );
			const roughnessNode = clamp(
				uniform( params.roughness )
					.add( pores.sub( 0.5 ).mul( 0.10 ) )
					.add( dermalTone.sub( 0.5 ).mul( 0.06 ) ),
				float( 0.18 ),
				float( 0.88 )
			);

			return { colorNode, roughnessNode };

		}

		default:
			throw new Error( `MaterialLibrary: Unsupported procedural type "${ preset.procedural }".` );

	}

}

/**
 * Creates a physically calibrated studio PBR material from {@link STUDIO_MATERIAL_PRESETS}.
 *
 * In `'webgpu'` mode (default), returns a `MeshPhysicalNodeMaterial` driven by pure-TSL
 * world-space procedural PBR nodes from `ProceduralPBRNodes.js` (zero external textures).
 * In `'webgl'` (or `'standard'`) mode, returns a physically calibrated `MeshPhysicalMaterial`
 * with matching PBR parameters for WebGL / greybox scenes.
 *
 * @param {string} presetName - Case-insensitive preset key from {@link STUDIO_MATERIAL_PRESETS}.
 * @param {Object} [overrides={}] - Optional material and procedural parameter overrides.
 * @param {('webgpu'|'webgl'|'standard')} [overrides.rendererType='webgpu'] - Target renderer backend.
 * @param {(number|string|Color|Array<number>)} [overrides.color] - Base albedo color override.
 * @param {number} [overrides.roughness] - Surface roughness override.
 * @param {number} [overrides.metalness] - Metalness override.
 * @param {number} [overrides.scale] - World-space procedural pattern scale override.
 * @param {(number|string|Color|Array<number>)} [overrides.emissive] - Emissive color override.
 * @param {number} [overrides.emissiveIntensity] - Emissive HDR intensity override.
 * @param {boolean} [overrides.useCurvature] - Enable `curvatureWearNode` on curvature-aware presets (e.g. `WEATHERED_METAL`).
 * @return {(MeshPhysicalNodeMaterial|MeshPhysicalMaterial)} Configured studio PBR material.
 */
export function createStudioMaterial( presetName, overrides = {} ) {

	const canonicalName = _resolvePresetKey( presetName );
	const preset = STUDIO_MATERIAL_PRESETS[ canonicalName ];
	const opts = overrides || {};
	const rendererType = _resolveRendererType( opts );

	const color = _resolveColor( opts.color, preset.color );
	const roughness = opts.roughness !== undefined ? opts.roughness : preset.roughness;
	const metalness = opts.metalness !== undefined ? opts.metalness : preset.metalness;
	const defaultScale = preset.proceduralOptions && preset.proceduralOptions.scale !== undefined
		? preset.proceduralOptions.scale
		: 1.0;
	const scale = opts.scale !== undefined ? opts.scale : defaultScale;

	let emissive = null;

	if ( opts.emissive !== undefined ) {

		emissive = _resolveColor( opts.emissive, 0x000000 );

	} else if ( preset.emissive !== undefined ) {

		emissive = opts.color !== undefined && preset.procedural === 'neon'
			? color.clone()
			: _resolveColor( preset.emissive, 0x000000 );

	}

	const emissiveIntensity = opts.emissiveIntensity !== undefined
		? opts.emissiveIntensity
		: ( preset.emissiveIntensity !== undefined ? preset.emissiveIntensity : 1.0 );

	const materialParams = {
		color,
		roughness,
		metalness
	};

	if ( emissive !== null ) {

		materialParams.emissive = emissive;
		materialParams.emissiveIntensity = emissiveIntensity;

	}

	if ( opts.sheenColor !== undefined || preset.sheenColor !== undefined ) {

		materialParams.sheenColor = _resolveColor(
			opts.sheenColor !== undefined ? opts.sheenColor : preset.sheenColor,
			0xffffff
		);

	}

	if ( opts.attenuationColor !== undefined || preset.attenuationColor !== undefined ) {

		materialParams.attenuationColor = _resolveColor(
			opts.attenuationColor !== undefined ? opts.attenuationColor : preset.attenuationColor,
			0xffffff
		);

	}

	if ( opts.specularColor !== undefined ) {

		materialParams.specularColor = _resolveColor( opts.specularColor, 0xffffff );

	}

	for ( let i = 0; i < _FORWARDED_PHYSICAL_PROPS.length; i ++ ) {

		const prop = _FORWARDED_PHYSICAL_PROPS[ i ];

		if ( opts[ prop ] !== undefined ) {

			materialParams[ prop ] = opts[ prop ];

		} else if ( preset[ prop ] !== undefined ) {

			materialParams[ prop ] = preset[ prop ];

		}

	}

	let material;

	if ( rendererType === 'webgpu' ) {

		material = new MeshPhysicalNodeMaterial( materialParams );

		const nodes = _buildProceduralNodes( preset, {
			color,
			roughness,
			metalness,
			scale,
			emissive: emissive || new Color( 0x000000 ),
			emissiveIntensity,
			overrides: opts
		} );

		if ( nodes.colorNode ) material.colorNode = nodes.colorNode;
		if ( nodes.roughnessNode ) material.roughnessNode = nodes.roughnessNode;
		if ( nodes.metalnessNode ) material.metalnessNode = nodes.metalnessNode;
		if ( nodes.emissiveNode ) material.emissiveNode = nodes.emissiveNode;

	} else {

		material = new MeshPhysicalMaterial( materialParams );

	}

	material.name = opts.name !== undefined ? opts.name : `Rusty3JS_${ canonicalName }`;
	material.userData.rusty3jsMaterialPreset = canonicalName;
	material.userData.rusty3jsRendererType = rendererType;
	material.userData.rusty3jsMaterialScale = scale;

	if ( preset.sssProfile ) {

		material.userData.sssProfile = preset.sssProfile;
		material.userData.sssEnabled = true;

	}

	return material;

}

/**
 * Compiles a role matcher string or `RegExp` into a predicate function.
 *
 * @private
 * @param {(string|RegExp)} matcher - Substring pattern, `/regex/flags` string, or `RegExp`.
 * @return {Function} Predicate taking a candidate string and returning `boolean`.
 */
function _compileRoleMatcher( matcher ) {

	if ( matcher instanceof RegExp ) {

		return ( candidate ) => matcher.test( candidate );

	}

	if ( typeof matcher === 'string' ) {

		const regexLiteral = /^\/(.+)\/([gimsuy]*)$/.exec( matcher );

		if ( regexLiteral ) {

			const compiled = new RegExp( regexLiteral[ 1 ], regexLiteral[ 2 ].replace( /g/g, '' ) );
			return ( candidate ) => compiled.test( candidate );

		}

		const needle = matcher.toLowerCase();
		return ( candidate ) => candidate.toLowerCase().includes( needle );

	}

	throw new Error( 'MaterialLibrary: Role matcher must be a string or RegExp.' );

}

/**
 * Normalizes a role-map specification (plain Object, Map, or Array of rule objects)
 * into an ordered list of compiled matching rules.
 *
 * @private
 * @param {(Object|Map|Array<Object>|null|undefined)} roleMap - User role map.
 * @return {Array<{key: string, test: Function, preset: string, overrides: Object}>} Compiled rules.
 */
function _normalizeRoleRules( roleMap ) {

	const source = roleMap === undefined || roleMap === null ? _DEFAULT_ROLE_MAP : roleMap;
	const entries = [];

	if ( Array.isArray( source ) ) {

		for ( let i = 0; i < source.length; i ++ ) {

			const entry = source[ i ];

			if ( ! entry || entry.match === undefined || ! entry.preset ) {

				throw new Error( `MaterialLibrary: Role rule at index ${ i } must include "match" and "preset".` );

			}

			entries.push( {
				key: String( entry.match ),
				test: _compileRoleMatcher( entry.match ),
				preset: _resolvePresetKey( entry.preset ),
				overrides: entry.overrides || {}
			} );

		}

		return entries;

	}

	const pairs = source instanceof Map ? Array.from( source.entries() ) : Object.entries( source );

	for ( let i = 0; i < pairs.length; i ++ ) {

		const [ matcher, spec ] = pairs[ i ];

		if ( typeof spec === 'string' ) {

			entries.push( {
				key: String( matcher ),
				test: _compileRoleMatcher( matcher ),
				preset: _resolvePresetKey( spec ),
				overrides: {}
			} );

		} else if ( spec && typeof spec === 'object' && typeof spec.preset === 'string' ) {

			const ruleOverrides = { ...spec };
			delete ruleOverrides.preset;

			entries.push( {
				key: String( matcher ),
				test: _compileRoleMatcher( matcher ),
				preset: _resolvePresetKey( spec.preset ),
				overrides: ruleOverrides
			} );

		} else {

			throw new Error( `MaterialLibrary: Role "${ String( matcher ) }" must map to a preset name string or { preset, ...overrides } object.` );

		}

	}

	return entries;

}

/**
 * Computes a deterministic cache key so meshes sharing the same preset and effective
 * overrides share a single GPU material instance.
 *
 * @private
 * @param {string} preset - Canonical preset name.
 * @param {Object} overrides - Rule-specific overrides.
 * @return {string} Deterministic material cache key.
 */
function _buildMaterialCacheKey( preset, overrides ) {

	const keys = Object.keys( overrides ).sort();

	if ( keys.length === 0 ) return preset;

	const parts = [];

	for ( let i = 0; i < keys.length; i ++ ) {

		const k = keys[ i ];
		const v = overrides[ k ];
		const serialized = v && v.isColor ? `#${ v.getHexString() }` : JSON.stringify( v );
		parts.push( `${ k }=${ serialized }` );

	}

	return `${ preset }|${ parts.join( '&' ) }`;

}

/**
 * Traverses a Three.js scene or group (such as a `GreyboxSetAdapter` room or GLTF set),
 * matches each mesh's `userData.role`, `userData.greybox.role`, or `name` against `roleMap`
 * (via case-insensitive substring or `RegExp`), and assigns studio PBR materials while
 * automatically sharing one material instance per unique preset/override configuration.
 *
 * @param {Object3D} rootObject - Root scene, group, or mesh hierarchy to traverse.
 * @param {(Object|Map|Array<Object>)} [roleMap] - Mapping from role patterns (string substring, `/regex/flags`, or `RegExp`) to preset names or `{ preset, ...overrides }`. Defaults to architectural studio roles when omitted.
 * @param {Object} [options={}] - Shared `createStudioMaterial` overrides and traversal options.
 * @param {('webgpu'|'webgl'|'standard')} [options.rendererType='webgpu'] - Target renderer backend for created materials.
 * @param {Map<string, Material>} [options.materialCache] - Optional external cache map to reuse materials across multiple calls.
 * @param {boolean} [options.disposeReplaced=false] - Dispose replaced single materials on matched meshes.
 * @return {{materials: Map<string, (MeshPhysicalNodeMaterial|MeshPhysicalMaterial)>, assignedCount: number, assignments: Array<{mesh: Object3D, role: string, preset: string, material: (MeshPhysicalNodeMaterial|MeshPhysicalMaterial)}>}} Assignment summary and shared material cache.
 */
export function applyStudioMaterialsByRole( rootObject, roleMap, options = {} ) {

	if ( ! rootObject || typeof rootObject.traverse !== 'function' ) {

		throw new Error( 'MaterialLibrary: applyStudioMaterialsByRole requires a Three.js Object3D with a traverse() method.' );

	}

	const opts = options || {};
	const rules = _normalizeRoleRules( roleMap );
	const sharedOverrides = { ...opts };
	delete sharedOverrides.materialCache;
	delete sharedOverrides.disposeReplaced;

	const materials = opts.materialCache instanceof Map ? opts.materialCache : new Map();
	const disposeReplaced = opts.disposeReplaced === true;
	const assignments = [];

	rootObject.traverse( ( obj ) => {

		if ( ! obj.isMesh ) return;

		const candidates = [];

		if ( obj.userData ) {

			if ( typeof obj.userData.role === 'string' && obj.userData.role.length > 0 ) {

				candidates.push( obj.userData.role );

			}

			if ( obj.userData.greybox && typeof obj.userData.greybox.role === 'string' && obj.userData.greybox.role.length > 0 ) {

				candidates.push( obj.userData.greybox.role );

			}

		}

		if ( typeof obj.name === 'string' && obj.name.length > 0 ) {

			candidates.push( obj.name );

		}

		if ( candidates.length === 0 ) return;

		let matchedRule = null;

		for ( let r = 0; r < rules.length; r ++ ) {

			const rule = rules[ r ];

			for ( let c = 0; c < candidates.length; c ++ ) {

				if ( rule.test( candidates[ c ] ) ) {

					matchedRule = rule;
					break;

				}

			}

			if ( matchedRule !== null ) break;

		}

		if ( matchedRule === null ) return;

		const cacheKey = _buildMaterialCacheKey( matchedRule.preset, matchedRule.overrides );
		let material = materials.get( cacheKey );

		if ( ! material ) {

			const mergedOverrides = { ...sharedOverrides, ...matchedRule.overrides };
			material = createStudioMaterial( matchedRule.preset, mergedOverrides );
			materials.set( cacheKey, material );

		}

		if ( disposeReplaced && obj.material && obj.material !== material && typeof obj.material.dispose === 'function' ) {

			obj.material.dispose();

		}

		obj.material = material;
		assignments.push( {
			mesh: obj,
			role: matchedRule.key,
			preset: matchedRule.preset,
			material
		} );

	} );

	return {
		materials,
		assignedCount: assignments.length,
		assignments
	};

}
