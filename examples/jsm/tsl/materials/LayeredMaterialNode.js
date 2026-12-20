/**
 * UE5 Substrate / OpenPBR Compositional Multi-Layer Material System for Rusty3JS WebGPU.
 *
 * Stacks physically based material slabs vertically — such as metallic flake paint,
 * Beer-Lambert absorbing clearcoat, upward-facing studio dust, porous rain wetness,
 * bronze verdigris patina, chipped edge wear, iron rust, and organic moss — with
 * Schlick Fresnel interface attenuation and analytical Kulla-Conty multi-scattering
 * energy compensation (`arXiv:2512.23696`).
 *
 * Designed strictly for zero WGSL `pow()` / `log2()` NaN hazards on all WebGPU drivers.
 *
 * @module LayeredMaterialNode
 */

import { Color, MeshPhysicalNodeMaterial, Vector3 } from 'three/webgpu';
import {
	Fn,
	clamp,
	dot,
	exp,
	float,
	floor,
	fract,
	max,
	mix,
	normalView,
	normalWorld,
	positionViewDirection,
	positionWorld,
	sin,
	smoothstep,
	uniform,
	vec3
} from 'three/tsl';

import { kullaContyEnergyCompensation } from '../display/AgXColorNode.js';

const _SUPPORTED_LAYER_TYPES = Object.freeze( [
	'paint',
	'coat',
	'dust',
	'wet',
	'patina',
	'wear',
	'rust',
	'moss'
] );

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

function _cloneConfig( value ) {

	if ( value === null || typeof value !== 'object' ) return value;

	if ( Array.isArray( value ) ) {

		return value.map( ( item ) => _cloneConfig( item ) );

	}

	const out = {};
	const keys = Object.keys( value );

	for ( let i = 0; i < keys.length; i ++ ) {

		const key = keys[ i ];
		out[ key ] = _cloneConfig( value[ key ] );

	}

	return out;

}

function _toLinearColorVec3( value, fallbackHex = 0x808080 ) {

	const c = new Color();

	if ( value && value.isColor ) {

		c.copy( value );

	} else if ( value && value.isVector3 ) {

		return new Vector3( value.x, value.y, value.z );

	} else if ( Array.isArray( value ) && value.length >= 3 ) {

		return new Vector3( value[ 0 ], value[ 1 ], value[ 2 ] );

	} else if ( value !== undefined && value !== null ) {

		c.set( value );

	} else {

		c.setHex( fallbackHex );

	}

	return new Vector3( c.r, c.g, c.b );

}

/**
 * Deterministic 3D world-space smooth value noise in `[ 0, 1 ]` with zero textures and zero `pow()` calls.
 *
 * @private
 * @tsl
 */
const _hash3D = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const h = dot( p, vec3( 127.1, 311.7, 74.7 ) );
	return fract( sin( h ).mul( 43758.5453123 ) );

}, { p: 'vec3', return: 'float' } );

const _valueNoise3D = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const i = floor( p ).toVar();
	const f = fract( p ).toVar();
	const u = f.mul( f ).mul( vec3( 3.0 ).sub( f.mul( 2.0 ) ) ).toVar();

	const n000 = _hash3D( i );
	const n100 = _hash3D( i.add( vec3( 1.0, 0.0, 0.0 ) ) );
	const n010 = _hash3D( i.add( vec3( 0.0, 1.0, 0.0 ) ) );
	const n110 = _hash3D( i.add( vec3( 1.0, 1.0, 0.0 ) ) );
	const n001 = _hash3D( i.add( vec3( 0.0, 0.0, 1.0 ) ) );
	const n101 = _hash3D( i.add( vec3( 1.0, 0.0, 1.0 ) ) );
	const n011 = _hash3D( i.add( vec3( 0.0, 1.0, 1.0 ) ) );
	const n111 = _hash3D( i.add( vec3( 1.0, 1.0, 1.0 ) ) );

	const nx00 = mix( n000, n100, u.x );
	const nx10 = mix( n010, n110, u.x );
	const nx01 = mix( n001, n101, u.x );
	const nx11 = mix( n011, n111, u.x );

	const nxy0 = mix( nx00, nx10, u.y );
	const nxy1 = mix( nx01, nx11, u.y );

	return mix( nxy0, nxy1, u.z );

}, { p: 'vec3', return: 'float' } );

const _fbm2Octave3D = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const a = _valueNoise3D( p );
	const b = _valueNoise3D( p.mul( 2.13 ).add( vec3( 17.3, 9.1, 31.7 ) ) );
	return a.mul( 0.65 ).add( b.mul( 0.35 ) );

}, { p: 'vec3', return: 'float' } );

/**
 * Pure multiplication Schlick Fresnel `( 1 - cosTheta )^5` with zero `pow()` calls.
 *
 * @private
 * @tsl
 */
const _schlickFresnelScalar = /*@__PURE__*/ Fn( ( [ f0, cosTheta ] ) => {

	const om = clamp( float( 1.0 ).sub( cosTheta ), float( 0.0 ), float( 1.0 ) ).toVar();
	const om2 = om.mul( om );
	const om5 = om2.mul( om2 ).mul( om );
	return f0.add( float( 1.0 ).sub( f0 ).mul( om5 ) );

}, { f0: 'float', cosTheta: 'float', return: 'float' } );

/**
 * Deeply frozen catalog of 6 cinema-ready UE5 Substrate / OpenPBR layered material presets.
 *
 * @constant
 * @type {Object<string, Object>}
 */
const SUBSTRATE_PRESETS = _deepFreeze( {

	CAR_PAINT_METALLIC: {
		name: 'CAR_PAINT_METALLIC',
		label: 'Metallic Automotive Clearcoat',
		description: 'Deep crimson metallic flake substrate under a glossy dielectric lacquer coat with subtle Beer-Lambert depth.',
		energyCompensation: true,
		base: {
			color: '#7a0f1c',
			roughness: 0.28,
			metalness: 0.86,
			ior: 1.5
		},
		layers: [
			{
				type: 'paint',
				amount: 0.42,
				color: '#b51a2e',
				roughness: 0.22,
				metalness: 0.58,
				noiseScale: 18.0,
				noiseContrast: 0.35
			},
			{
				type: 'coat',
				amount: 1.0,
				roughness: 0.04,
				ior: 1.54,
				thickness: 0.35,
				absorption: [ 0.14, 0.55, 0.52 ]
			}
		]
	},

	WEATHERED_BRONZE_PATINA: {
		name: 'WEATHERED_BRONZE_PATINA',
		label: 'Weathered Bronze with Verdigris Patina',
		description: 'Aged cast bronze metal with oxidized turquoise patina in sheltered areas and fine studio dust on top faces.',
		energyCompensation: true,
		base: {
			color: '#7c5632',
			roughness: 0.34,
			metalness: 0.92,
			ior: 1.5
		},
		layers: [
			{
				type: 'patina',
				amount: 0.62,
				color: '#3f8a75',
				roughness: 0.74,
				noiseScale: 3.2,
				threshold: 0.36
			},
			{
				type: 'wear',
				amount: 0.32,
				color: '#c49356',
				roughness: 0.22,
				metalness: 0.96,
				noiseScale: 5.5
			},
			{
				type: 'dust',
				amount: 0.22,
				color: '#9c9385',
				roughness: 0.9,
				slopeMin: 0.45,
				slopeMax: 0.92,
				noiseScale: 4.0
			}
		]
	},

	WET_COBBLESTONE_COAT: {
		name: 'WET_COBBLESTONE_COAT',
		label: 'Wet Porous Cobblestone',
		description: 'Rough porous slate stone darkened by rain saturation, mossy crevices, and a glossy water film.',
		energyCompensation: true,
		base: {
			color: '#52565c',
			roughness: 0.86,
			metalness: 0.0,
			ior: 1.5
		},
		layers: [
			{
				type: 'moss',
				amount: 0.36,
				color: '#355429',
				roughness: 0.88,
				slopeMin: 0.25,
				slopeMax: 0.85,
				noiseScale: 2.8
			},
			{
				type: 'wet',
				amount: 0.82,
				porosity: 0.78,
				roughness: 0.06,
				ior: 1.333,
				noiseScale: 2.1
			}
		]
	},

	CHIPPED_PAINT_METAL: {
		name: 'CHIPPED_PAINT_METAL',
		label: 'Chipped Industrial Paint over Brushed Steel',
		description: 'Brushed bare steel base with industrial enamel paint, chipped edge wear revealing metal, and faint rust rims.',
		energyCompensation: true,
		base: {
			color: '#9aa2ab',
			roughness: 0.3,
			metalness: 0.94,
			ior: 1.5
		},
		layers: [
			{
				type: 'paint',
				amount: 0.88,
				color: '#34586e',
				roughness: 0.44,
				metalness: 0.05,
				noiseScale: 3.6,
				noiseContrast: 0.55
			},
			{
				type: 'wear',
				amount: 0.48,
				color: '#b8c0c9',
				roughness: 0.24,
				metalness: 0.95,
				noiseScale: 6.4
			},
			{
				type: 'rust',
				amount: 0.3,
				color: '#7a3418',
				roughness: 0.84,
				noiseScale: 4.8,
				threshold: 0.48
			}
		]
	},

	DUSTY_STUDIO_CLAY: {
		name: 'DUSTY_STUDIO_CLAY',
		label: 'Dusty Terracotta Sculpting Clay',
		description: 'Matte hand-sculpted terracotta clay with soft upward-settling studio dust and subtle burnished ridge highlights.',
		energyCompensation: true,
		base: {
			color: '#a85c3e',
			roughness: 0.78,
			metalness: 0.0,
			ior: 1.5
		},
		layers: [
			{
				type: 'wear',
				amount: 0.2,
				color: '#c77c5c',
				roughness: 0.54,
				metalness: 0.0,
				noiseScale: 4.2
			},
			{
				type: 'dust',
				amount: 0.42,
				color: '#cfc5b4',
				roughness: 0.94,
				slopeMin: 0.35,
				slopeMax: 0.88,
				noiseScale: 3.5
			}
		]
	},

	FROSTED_GLASS_COAT: {
		name: 'FROSTED_GLASS_COAT',
		label: 'Frosted Architectural Ice Glaze',
		description: 'Cool satin architectural mineral base with crystalline rime dust and an optically smooth ice clearcoat.',
		energyCompensation: true,
		base: {
			color: '#9bc4d9',
			roughness: 0.24,
			metalness: 0.08,
			ior: 1.52
		},
		layers: [
			{
				type: 'dust',
				amount: 0.38,
				color: '#e4f2fa',
				roughness: 0.68,
				slopeMin: 0.15,
				slopeMax: 0.82,
				noiseScale: 7.2
			},
			{
				type: 'coat',
				amount: 0.92,
				roughness: 0.05,
				ior: 1.31,
				thickness: 0.25,
				absorption: [ 0.28, 0.1, 0.04 ]
			}
		]
	}

} );

const _PRESET_NAMES = Object.freeze( Object.keys( SUBSTRATE_PRESETS ) );

function _resolveConfig( presetOrConfig, overrides ) {

	let resolved;
	let presetName = null;

	if ( typeof presetOrConfig === 'string' ) {

		const key = presetOrConfig.trim().toUpperCase();
		const preset = SUBSTRATE_PRESETS[ key ];

		if ( ! preset ) {

			throw new Error( `LayeredMaterialNode: Unknown substrate preset "${ presetOrConfig }". Available presets: ${ _PRESET_NAMES.join( ', ' ) }.` );

		}

		presetName = preset.name;
		resolved = _cloneConfig( preset );

	} else if ( presetOrConfig && typeof presetOrConfig === 'object' ) {

		resolved = _cloneConfig( presetOrConfig );
		presetName = typeof resolved.name === 'string' ? resolved.name : null;

	} else {

		resolved = {
			base: { color: '#808080', roughness: 0.5, metalness: 0.0, ior: 1.5 },
			layers: []
		};

	}

	if ( overrides && typeof overrides === 'object' ) {

		if ( overrides.base && typeof overrides.base === 'object' ) {

			resolved.base = Object.assign( {}, resolved.base || {}, overrides.base );

		}

		if ( Array.isArray( overrides.layers ) ) {

			resolved.layers = _cloneConfig( overrides.layers );

		}

		if ( overrides.energyCompensation !== undefined ) {

			resolved.energyCompensation = Boolean( overrides.energyCompensation );

		}

		if ( overrides.noiseScale !== undefined ) {

			resolved.noiseScale = overrides.noiseScale;

		}

	}

	resolved.base = resolved.base || {};
	resolved.layers = Array.isArray( resolved.layers ) ? resolved.layers : [];

	return { config: resolved, presetName };

}

/**
 * Evaluates a single physical slab layer on top of an incoming substrate state
 * `( albedo, roughness, metalness, clearcoat, clearcoatRoughness, ior )`.
 *
 * @private
 * @param {Object} state - Current TSL node state.
 * @param {Object} layerSpec - Plain layer descriptor.
 * @param {number} index - Layer stack index.
 * @param {Object} contextNodes - Shared view/world geometry nodes (`nDotV`, `worldPos`, `worldNormal`, `globalNoiseScale`).
 * @return {{ state: Object, uniforms: Object }} Updated TSL state and live uniform handles.
 */
function _applySlabLayerNodes( state, layerSpec, index, contextNodes ) {

	const spec = layerSpec || {};
	const rawType = typeof spec.type === 'string' ? spec.type.trim().toLowerCase() : 'coat';

	if ( _SUPPORTED_LAYER_TYPES.indexOf( rawType ) === - 1 ) {

		throw new Error( `LayeredMaterialNode: Unsupported layer type "${ spec.type }" at layers[${ index }]. Supported: ${ _SUPPORTED_LAYER_TYPES.join( ', ' ) }.` );

	}

	const amountU = uniform( spec.amount !== undefined ? spec.amount : 0.5 );
	const noiseScaleU = uniform( spec.noiseScale !== undefined ? spec.noiseScale : 4.0 );
	const samplePos = contextNodes.worldPos.mul( noiseScaleU ).mul( contextNodes.globalNoiseScale );
	const nDotV = contextNodes.nDotV;
	const upDot = clamp( contextNodes.worldNormal.y, float( - 1.0 ), float( 1.0 ) );

	let nextAlbedo = state.albedo;
	let nextRoughness = state.roughness;
	let nextMetalness = state.metalness;
	let nextClearcoat = state.clearcoat;
	let nextClearcoatRoughness = state.clearcoatRoughness;
	let nextIor = state.ior;

	const layerUniforms = {
		type: rawType,
		amount: amountU,
		noiseScale: noiseScaleU
	};

	if ( rawType === 'coat' ) {

		const coatRoughU = uniform( spec.roughness !== undefined ? spec.roughness : 0.05 );
		const coatIor = spec.ior !== undefined ? spec.ior : 1.5;
		const coatIorU = uniform( coatIor );
		const thicknessU = uniform( spec.thickness !== undefined ? spec.thickness : 0.25 );
		const absVec = _toLinearColorVec3( spec.absorption, 0x000000 );
		const absorptionU = uniform( spec.absorption !== undefined ? absVec : new Vector3( 0.04, 0.06, 0.08 ) );

		layerUniforms.roughness = coatRoughU;
		layerUniforms.ior = coatIorU;
		layerUniforms.thickness = thicknessU;
		layerUniforms.absorption = absorptionU;

		const amt = clamp( amountU, float( 0.0 ), float( 1.0 ) );
		const iorRatio = coatIorU.sub( 1.0 ).div( coatIorU.add( 1.0 ) );
		const f0Coat = iorRatio.mul( iorRatio );
		const fresnelCoat = _schlickFresnelScalar( f0Coat, nDotV );

		// Beer-Lambert optical transmission through tinted clearcoat slab: exp( -sigma * d / max( NoV, 0.2 ) )
		const pathLen = thicknessU.div( max( nDotV, float( 0.2 ) ) );
		const transmittance = exp( absorptionU.mul( pathLen ).negate() );

		// OpenPBR / UE5 Substrate internal reflection darkening + Fresnel transmission coupling
		const baseAttenuated = state.albedo
			.mul( transmittance )
			.mul( float( 1.0 ).sub( fresnelCoat.mul( 0.35 ) ) );

		nextAlbedo = mix( state.albedo, baseAttenuated, amt );
		nextClearcoat = max( state.clearcoat, amt );
		nextClearcoatRoughness = mix( state.clearcoatRoughness, coatRoughU, amt );
		nextIor = mix( state.ior, coatIorU, amt );

	} else if ( rawType === 'wet' ) {

		const porosityU = uniform( spec.porosity !== undefined ? spec.porosity : 0.72 );
		const wetRoughU = uniform( spec.roughness !== undefined ? spec.roughness : 0.06 );
		const wetIorU = uniform( spec.ior !== undefined ? spec.ior : 1.333 );

		layerUniforms.porosity = porosityU;
		layerUniforms.roughness = wetRoughU;
		layerUniforms.ior = wetIorU;

		const puddleNoise = _fbm2Octave3D( samplePos );
		const wetMask = clamp( amountU.mul( float( 0.65 ).add( puddleNoise.mul( 0.55 ) ) ), float( 0.0 ), float( 1.0 ) );

		// Porous dielectric absorption darkening (water fills surface micro-pores -> deeper saturated albedo)
		const darkFactor = float( 1.0 ).sub( state.metalness ).mul( porosityU ).mul( wetMask );
		const darkenedAlbedo = mix( state.albedo, state.albedo.mul( state.albedo ).mul( 0.55 ).add( state.albedo.mul( 0.22 ) ), darkFactor );

		nextAlbedo = darkenedAlbedo;
		nextRoughness = mix( state.roughness, wetRoughU, wetMask.mul( 0.88 ) );
		nextClearcoat = max( state.clearcoat, wetMask.mul( 0.92 ) );
		nextClearcoatRoughness = mix( state.clearcoatRoughness, wetRoughU, wetMask );
		nextIor = mix( state.ior, wetIorU, wetMask );

	} else if ( rawType === 'dust' ) {

		const dustColorU = uniform( _toLinearColorVec3( spec.color, 0xc7bfb0 ) );
		const dustRoughU = uniform( spec.roughness !== undefined ? spec.roughness : 0.92 );
		const slopeMinU = uniform( spec.slopeMin !== undefined ? spec.slopeMin : 0.35 );
		const slopeMaxU = uniform( spec.slopeMax !== undefined ? spec.slopeMax : 0.9 );

		layerUniforms.color = dustColorU;
		layerUniforms.roughness = dustRoughU;
		layerUniforms.slopeMin = slopeMinU;
		layerUniforms.slopeMax = slopeMaxU;

		const nVal = _fbm2Octave3D( samplePos );
		const upMask = smoothstep( slopeMinU, slopeMaxU, upDot );
		const dustMask = clamp( upMask.mul( amountU ).mul( float( 0.55 ).add( nVal.mul( 0.7 ) ) ), float( 0.0 ), float( 1.0 ) );

		nextAlbedo = mix( state.albedo, dustColorU, dustMask );
		nextRoughness = mix( state.roughness, dustRoughU, dustMask );
		nextMetalness = mix( state.metalness, float( 0.0 ), dustMask );
		nextClearcoat = state.clearcoat.mul( float( 1.0 ).sub( dustMask.mul( 0.85 ) ) );

	} else if ( rawType === 'paint' ) {

		const paintColorU = uniform( _toLinearColorVec3( spec.color, 0x3b6ea5 ) );
		const paintRoughU = uniform( spec.roughness !== undefined ? spec.roughness : 0.35 );
		const paintMetalU = uniform( spec.metalness !== undefined ? spec.metalness : 0.0 );
		const noiseContrastU = uniform( spec.noiseContrast !== undefined ? spec.noiseContrast : 0.25 );

		layerUniforms.color = paintColorU;
		layerUniforms.roughness = paintRoughU;
		layerUniforms.metalness = paintMetalU;
		layerUniforms.noiseContrast = noiseContrastU;

		const nVal = _fbm2Octave3D( samplePos );
		const modulated = mix( float( 1.0 ), smoothstep( float( 0.25 ), float( 0.75 ), nVal ), clamp( noiseContrastU, float( 0.0 ), float( 1.0 ) ) );
		const paintMask = clamp( amountU.mul( modulated ), float( 0.0 ), float( 1.0 ) );

		nextAlbedo = mix( state.albedo, paintColorU, paintMask );
		nextRoughness = mix( state.roughness, paintRoughU, paintMask );
		nextMetalness = mix( state.metalness, paintMetalU, paintMask );

	} else if ( rawType === 'patina' ) {

		const patinaColorU = uniform( _toLinearColorVec3( spec.color, 0x428c76 ) );
		const patinaRoughU = uniform( spec.roughness !== undefined ? spec.roughness : 0.76 );
		const thresholdU = uniform( spec.threshold !== undefined ? spec.threshold : 0.38 );

		layerUniforms.color = patinaColorU;
		layerUniforms.roughness = patinaRoughU;
		layerUniforms.threshold = thresholdU;

		const nVal = _fbm2Octave3D( samplePos );
		// Patina accumulates preferentially in sheltered and upward crevices
		const creviceBias = float( 0.55 ).add( clamp( upDot, float( 0.0 ), float( 1.0 ) ).mul( 0.35 ) );
		const rawMask = smoothstep( thresholdU, thresholdU.add( 0.38 ), nVal.mul( creviceBias ).add( 0.15 ) );
		const patinaMask = clamp( rawMask.mul( amountU ), float( 0.0 ), float( 1.0 ) );

		nextAlbedo = mix( state.albedo, patinaColorU, patinaMask );
		nextRoughness = mix( state.roughness, patinaRoughU, patinaMask );
		nextMetalness = mix( state.metalness, float( 0.06 ), patinaMask );
		nextClearcoat = state.clearcoat.mul( float( 1.0 ).sub( patinaMask.mul( 0.7 ) ) );

	} else if ( rawType === 'wear' ) {

		const wearColorU = uniform( _toLinearColorVec3( spec.color, 0xc9ced4 ) );
		const wearRoughU = uniform( spec.roughness !== undefined ? spec.roughness : 0.24 );
		const wearMetalU = uniform( spec.metalness !== undefined ? spec.metalness : 0.92 );

		layerUniforms.color = wearColorU;
		layerUniforms.roughness = wearRoughU;
		layerUniforms.metalness = wearMetalU;

		const nVal = _fbm2Octave3D( samplePos );
		// Grazing edge + high-frequency noise approximation for exposed ridges & bevels
		const grazing = float( 1.0 ).sub( nDotV );
		const edgeWeight = grazing.mul( grazing ).mul( 0.65 ).add( nVal.mul( 0.55 ) );
		const wearMask = clamp( smoothstep( float( 0.42 ), float( 0.85 ), edgeWeight ).mul( amountU ), float( 0.0 ), float( 1.0 ) );

		nextAlbedo = mix( state.albedo, wearColorU, wearMask );
		nextRoughness = mix( state.roughness, wearRoughU, wearMask );
		nextMetalness = mix( state.metalness, wearMetalU, wearMask );
		nextClearcoat = state.clearcoat.mul( float( 1.0 ).sub( wearMask.mul( 0.8 ) ) );

	} else if ( rawType === 'rust' ) {

		const rustColorU = uniform( _toLinearColorVec3( spec.color, 0x7c3416 ) );
		const rustRoughU = uniform( spec.roughness !== undefined ? spec.roughness : 0.86 );
		const thresholdU = uniform( spec.threshold !== undefined ? spec.threshold : 0.45 );

		layerUniforms.color = rustColorU;
		layerUniforms.roughness = rustRoughU;
		layerUniforms.threshold = thresholdU;

		const nVal = _fbm2Octave3D( samplePos );
		const rustMask = clamp( smoothstep( thresholdU, thresholdU.add( 0.3 ), nVal ).mul( amountU ), float( 0.0 ), float( 1.0 ) );

		nextAlbedo = mix( state.albedo, rustColorU, rustMask );
		nextRoughness = mix( state.roughness, rustRoughU, rustMask );
		nextMetalness = mix( state.metalness, float( 0.04 ), rustMask );
		nextClearcoat = state.clearcoat.mul( float( 1.0 ).sub( rustMask.mul( 0.9 ) ) );

	} else if ( rawType === 'moss' ) {

		const mossColorU = uniform( _toLinearColorVec3( spec.color, 0x385928 ) );
		const mossRoughU = uniform( spec.roughness !== undefined ? spec.roughness : 0.9 );
		const slopeMinU = uniform( spec.slopeMin !== undefined ? spec.slopeMin : 0.25 );
		const slopeMaxU = uniform( spec.slopeMax !== undefined ? spec.slopeMax : 0.85 );

		layerUniforms.color = mossColorU;
		layerUniforms.roughness = mossRoughU;
		layerUniforms.slopeMin = slopeMinU;
		layerUniforms.slopeMax = slopeMaxU;

		const nVal = _fbm2Octave3D( samplePos );
		const upMask = smoothstep( slopeMinU, slopeMaxU, upDot );
		const patchMask = smoothstep( float( 0.35 ), float( 0.72 ), nVal );
		const mossMask = clamp( upMask.mul( patchMask ).mul( amountU ), float( 0.0 ), float( 1.0 ) );

		nextAlbedo = mix( state.albedo, mossColorU, mossMask );
		nextRoughness = mix( state.roughness, mossRoughU, mossMask );
		nextMetalness = mix( state.metalness, float( 0.0 ), mossMask );
		nextClearcoat = state.clearcoat.mul( float( 1.0 ).sub( mossMask.mul( 0.85 ) ) );

	}

	return {
		state: {
			albedo: nextAlbedo,
			roughness: clamp( nextRoughness, float( 0.02 ), float( 1.0 ) ),
			metalness: clamp( nextMetalness, float( 0.0 ), float( 1.0 ) ),
			clearcoat: clamp( nextClearcoat, float( 0.0 ), float( 1.0 ) ),
			clearcoatRoughness: clamp( nextClearcoatRoughness, float( 0.02 ), float( 1.0 ) ),
			ior: clamp( nextIor, float( 1.0 ), float( 2.333 ) )
		},
		uniforms: layerUniforms
	};

}

/**
 * Builds composable UE5 Substrate / OpenPBR TSL material nodes from a preset name or layer stack config.
 *
 * @param {(string|Object)} [presetOrConfig='CAR_PAINT_METALLIC'] - Preset key in `SUBSTRATE_PRESETS` or custom `{ base, layers, energyCompensation }` object.
 * @param {Object} [overrides={}] - Optional overrides merged onto the base or layer stack.
 * @return {{
 *   colorNode: Node<vec3>,
 *   roughnessNode: Node<float>,
 *   metalnessNode: Node<float>,
 *   clearcoatNode: Node<float>,
 *   clearcoatRoughnessNode: Node<float>,
 *   iorNode: Node<float>,
 *   energyCompensationNode: Node<vec3>,
 *   uniforms: Object,
 *   layerUniforms: Array<Object>,
 *   presetName: ?string
 * }} Compiled TSL material graph outputs and live uniforms.
 */
function buildLayeredMaterialNodes( presetOrConfig = 'CAR_PAINT_METALLIC', overrides = {} ) {

	const { config, presetName } = _resolveConfig( presetOrConfig, overrides );
	const base = config.base;

	const baseColorU = uniform( _toLinearColorVec3( base.color, 0x808080 ) );
	const baseRoughnessU = uniform( base.roughness !== undefined ? base.roughness : 0.45 );
	const baseMetalnessU = uniform( base.metalness !== undefined ? base.metalness : 0.0 );
	const baseClearcoatU = uniform( base.clearcoat !== undefined ? base.clearcoat : 0.0 );
	const baseClearcoatRoughU = uniform( base.clearcoatRoughness !== undefined ? base.clearcoatRoughness : 0.08 );
	const baseIorU = uniform( base.ior !== undefined ? base.ior : 1.5 );
	const globalNoiseScaleU = uniform( config.noiseScale !== undefined ? config.noiseScale : 1.0 );

	const nDotV = clamp( dot( normalView, positionViewDirection ), float( 0.0 ), float( 1.0 ) );
	const contextNodes = {
		nDotV,
		worldPos: positionWorld,
		worldNormal: normalWorld,
		globalNoiseScale: globalNoiseScaleU
	};

	let state = {
		albedo: baseColorU,
		roughness: clamp( baseRoughnessU, float( 0.02 ), float( 1.0 ) ),
		metalness: clamp( baseMetalnessU, float( 0.0 ), float( 1.0 ) ),
		clearcoat: clamp( baseClearcoatU, float( 0.0 ), float( 1.0 ) ),
		clearcoatRoughness: clamp( baseClearcoatRoughU, float( 0.02 ), float( 1.0 ) ),
		ior: clamp( baseIorU, float( 1.0 ), float( 2.333 ) )
	};

	const layerUniforms = [];

	for ( let i = 0; i < config.layers.length; i ++ ) {

		const step = _applySlabLayerNodes( state, config.layers[ i ], i, contextNodes );
		state = step.state;
		layerUniforms.push( step.uniforms );

	}

	// OpenPBR / Kulla-Conty multi-scattering microfacet energy compensation (arXiv:2512.23696)
	const dielectricF0 = vec3( 0.04 );
	const surfaceF0 = mix( dielectricF0, state.albedo, state.metalness );
	const energyCompensationNode = config.energyCompensation !== false
		? kullaContyEnergyCompensation( state.roughness, surfaceF0, nDotV )
		: vec3( 1.0 );

	// Preserve rough-metal specular brightness without blowing out dielectrics
	const roughMetalWeight = state.metalness.mul( state.roughness ).mul( 0.42 );
	const compensatedColor = clamp(
		state.albedo.mul( mix( vec3( 1.0 ), energyCompensationNode, roughMetalWeight ) ),
		vec3( 0.0 ),
		vec3( 1.0 )
	);

	return {
		colorNode: compensatedColor,
		roughnessNode: state.roughness,
		metalnessNode: state.metalness,
		clearcoatNode: state.clearcoat,
		clearcoatRoughnessNode: state.clearcoatRoughness,
		iorNode: state.ior,
		energyCompensationNode,
		uniforms: {
			baseColor: baseColorU,
			baseRoughness: baseRoughnessU,
			baseMetalness: baseMetalnessU,
			baseClearcoat: baseClearcoatU,
			baseClearcoatRoughness: baseClearcoatRoughU,
			baseIor: baseIorU,
			noiseScale: globalNoiseScaleU
		},
		layerUniforms,
		presetName
	};

}

/**
 * Creates a ready-to-render WebGPU `MeshPhysicalNodeMaterial` driven by UE5 Substrate / OpenPBR
 * multi-slab layering, complete with live uniform controls for runtime animation.
 *
 * @param {(string|Object)} [presetOrConfig='CAR_PAINT_METALLIC'] - Preset key in `SUBSTRATE_PRESETS` or custom config object.
 * @param {Object} [overrides={}] - Optional base, layer, or `MeshPhysicalNodeMaterial` parameter overrides.
 * @return {MeshPhysicalNodeMaterial} Configured physical node material with `.layeredUniforms`, `.layerUniforms`, and `.setLayerAmount()`.
 */
function createLayeredMaterial( presetOrConfig = 'CAR_PAINT_METALLIC', overrides = {} ) {

	const built = buildLayeredMaterialNodes( presetOrConfig, overrides );
	const mat = new MeshPhysicalNodeMaterial();

	mat.name = built.presetName ? `Rusty3JS_Substrate_${ built.presetName }` : 'Rusty3JS_Substrate_Custom';
	mat.colorNode = built.colorNode;
	mat.roughnessNode = built.roughnessNode;
	mat.metalnessNode = built.metalnessNode;
	mat.clearcoatNode = built.clearcoatNode;
	mat.clearcoatRoughnessNode = built.clearcoatRoughnessNode;
	mat.ior = built.uniforms.baseIor.value;

	if ( overrides && overrides.side !== undefined ) mat.side = overrides.side;
	if ( overrides && overrides.transparent !== undefined ) mat.transparent = Boolean( overrides.transparent );
	if ( overrides && overrides.opacity !== undefined ) mat.opacity = overrides.opacity;

	mat.layeredPreset = built.presetName;
	mat.layeredUniforms = built.uniforms;
	mat.layerUniforms = built.layerUniforms;
	mat.energyCompensationNode = built.energyCompensationNode;

	/**
	 * Updates a layer's blend amount live by numeric stack index or layer type name.
	 *
	 * @param {(number|string)} indexOrType - Layer index or type string (e.g. `'wet'`, `'dust'`).
	 * @param {number} amount - Target amount in `[ 0, 1 ]`.
	 * @return {MeshPhysicalNodeMaterial} This material for chaining.
	 */
	mat.setLayerAmount = function ( indexOrType, amount ) {

		const clamped = Math.min( 1, Math.max( 0, Number( amount ) || 0 ) );

		if ( typeof indexOrType === 'number' ) {

			const entry = this.layerUniforms[ indexOrType ];
			if ( entry && entry.amount ) entry.amount.value = clamped;

		} else if ( typeof indexOrType === 'string' ) {

			const target = indexOrType.trim().toLowerCase();

			for ( let i = 0; i < this.layerUniforms.length; i ++ ) {

				const entry = this.layerUniforms[ i ];
				if ( entry.type === target && entry.amount ) entry.amount.value = clamped;

			}

		}

		return this;

	};

	return mat;

}

/**
 * Non-destructively stacks an additional UE5 Substrate slab layer (`dust`, `wet`, `coat`,
 * `patina`, `wear`, `rust`, `moss`, or `paint`) on top of an existing `NodeMaterial`.
 *
 * @param {MeshPhysicalNodeMaterial|MeshStandardNodeMaterial} material - Target Three.js WebGPU node material.
 * @param {Object} layerConfig - Slab layer descriptor (`{ type, amount, color, roughness, ... }`).
 * @return {{ material: Object, uniforms: Object }} The mutated material and new layer's live uniforms.
 */
function applyMaterialLayer( material, layerConfig ) {

	if ( ! material || typeof material !== 'object' ) {

		throw new Error( 'applyMaterialLayer: material is required.' );

	}

	const existingAlbedo = material.colorNode
		? material.colorNode
		: uniform( _toLinearColorVec3( material.color, 0xffffff ) );
	const existingRoughness = material.roughnessNode
		? material.roughnessNode
		: uniform( material.roughness !== undefined ? material.roughness : 0.5 );
	const existingMetalness = material.metalnessNode
		? material.metalnessNode
		: uniform( material.metalness !== undefined ? material.metalness : 0.0 );
	const existingClearcoat = material.clearcoatNode
		? material.clearcoatNode
		: uniform( material.clearcoat !== undefined ? material.clearcoat : 0.0 );
	const existingClearcoatRoughness = material.clearcoatRoughnessNode
		? material.clearcoatRoughnessNode
		: uniform( material.clearcoatRoughness !== undefined ? material.clearcoatRoughness : 0.08 );
	const existingIor = uniform( material.ior !== undefined ? material.ior : 1.5 );

	const nDotV = clamp( dot( normalView, positionViewDirection ), float( 0.0 ), float( 1.0 ) );
	const contextNodes = {
		nDotV,
		worldPos: positionWorld,
		worldNormal: normalWorld,
		globalNoiseScale: uniform( 1.0 )
	};

	const index = Array.isArray( material.layerUniforms ) ? material.layerUniforms.length : 0;
	const step = _applySlabLayerNodes(
		{
			albedo: existingAlbedo,
			roughness: existingRoughness,
			metalness: existingMetalness,
			clearcoat: existingClearcoat,
			clearcoatRoughness: existingClearcoatRoughness,
			ior: existingIor
		},
		layerConfig,
		index,
		contextNodes
	);

	material.colorNode = step.state.albedo;
	material.roughnessNode = step.state.roughness;
	material.metalnessNode = step.state.metalness;

	if ( 'clearcoatNode' in material || material.isMeshPhysicalNodeMaterial ) {

		material.clearcoatNode = step.state.clearcoat;
		material.clearcoatRoughnessNode = step.state.clearcoatRoughness;

	}

	if ( ! Array.isArray( material.layerUniforms ) ) {

		material.layerUniforms = [];

	}

	material.layerUniforms.push( step.uniforms );
	material.needsUpdate = true;

	return {
		material,
		uniforms: step.uniforms
	};

}

export {
	SUBSTRATE_PRESETS,
	buildLayeredMaterialNodes,
	createLayeredMaterial,
	applyMaterialLayer
};

export default createLayeredMaterial;
