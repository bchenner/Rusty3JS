import { Color, LightingModel, MeshToonNodeMaterial, Vector3 } from 'three/webgpu';
import {
	BRDF_Lambert,
	Fn,
	clamp,
	diffuseColor,
	dot,
	float,
	floor,
	fract,
	max,
	mix,
	nodeObject,
	normalView,
	normalize,
	positionViewDirection,
	pow,
	select,
	smoothstep,
	uniform,
	vec3
} from 'three/tsl';

/**
 * Converts a color, vector, hex number, array, or scalar into a fresh `Vector3`.
 *
 * @private
 * @param {any} value - Input color/vector value.
 * @param {number} r - Fallback R component.
 * @param {number} g - Fallback G component.
 * @param {number} b - Fallback B component.
 * @return {Vector3} Fresh `Vector3` instance.
 */
function _toColorVector3( value, r, g, b ) {

	if ( value === undefined || value === null ) return new Vector3( r, g, b );
	if ( value.isVector3 ) return value.clone();
	if ( value.isColor ) return new Vector3( value.r, value.g, value.b );
	if ( typeof value === 'number' ) {

		const c = new Color( value );
		return new Vector3( c.r, c.g, c.b );

	}

	if ( Array.isArray( value ) ) {

		return new Vector3(
			value[ 0 ] !== undefined ? value[ 0 ] : r,
			value[ 1 ] !== undefined ? value[ 1 ] : g,
			value[ 2 ] !== undefined ? value[ 2 ] : b
		);

	}

	return new Vector3(
		value.x !== undefined ? value.x : r,
		value.y !== undefined ? value.y : g,
		value.z !== undefined ? value.z : b
	);

}

/**
 * Wraps a scalar or `Node` in a live `UniformNode<float>`.
 *
 * @private
 * @param {any} value - Initial scalar or node.
 * @param {number} fallback - Default value.
 * @return {Node<float>} Uniform or passed node.
 */
function _toUniformFloat( value, fallback ) {

	if ( value && value.isNode ) return value;

	return uniform( value !== undefined ? value : fallback );

}

/**
 * Wraps a color/vector or `Node` in a live `UniformNode<vec3>`.
 *
 * @private
 * @param {any} value - Initial color/vector/hex/array or node.
 * @param {number} r - Default R.
 * @param {number} g - Default G.
 * @param {number} b - Default B.
 * @return {Node<vec3>} Uniform or passed node.
 */
function _toUniformColor( value, r, g, b ) {

	if ( value && value.isNode ) return value;

	return uniform( _toColorVector3( value, r, g, b ) );

}

/**
 * Computes a multi-band stepped cel lighting ramp with warm/cool studio shadow tinting.
 *
 * Shifts shadowed regions smoothly toward a stylized `shadowColor` (e.g. cool violet/blue)
 * through `midColor` up to warm `litColor`, avoiding muddy desaturated dark grays.
 *
 * @tsl
 * @function
 * @param {(Node<float>|number)} ndotl - Surface `dot(N, L)` value in `[-1, 1]`.
 * @param {Object} [options={}] - Ramp configuration options.
 * @param {(number|Node<float>)} [options.bands=3] - Number of discrete cel bands (`>= 2`).
 * @param {(number|Node<float>)} [options.softness=0.06] - Terminator feather width (`0.005` crisp comic to `0.45` painterly).
 * @param {(number|Node<float>)} [options.wrap=0.0] - Diffuse terminator wrap in `[0, 1]`.
 * @param {(number|Node<float>)} [options.midPoint=0.5] - Pivot position in `(0, 1)` for `midColor`.
 * @param {(Color|Vector3|Array<number>|number|Node<vec3>)} [options.litColor=[1.0, 0.98, 0.94]] - Highlight band tint.
 * @param {(Color|Vector3|Array<number>|number|Node<vec3>)} [options.midColor=[0.72, 0.68, 0.74]] - Midtone band tint.
 * @param {(Color|Vector3|Array<number>|number|Node<vec3>)} [options.shadowColor=[0.22, 0.24, 0.42]] - Cool stylized shadow tint.
 * @return {Node<vec3>} Stylized warm/cool RGB lighting ramp factor.
 */
const stylizedRamp = ( ndotl, options = {} ) => {

	const opts = options || {};
	const ndotlNode = float( nodeObject( ndotl ) );
	const bandsNode = float( opts.bands !== undefined ? nodeObject( opts.bands ) : 3.0 );
	const softnessNode = float( opts.softness !== undefined ? nodeObject( opts.softness ) : 0.06 );
	const wrapNode = float( opts.wrap !== undefined ? nodeObject( opts.wrap ) : 0.0 );
	const midPointNode = float( opts.midPoint !== undefined ? nodeObject( opts.midPoint ) : 0.5 );

	const litColorNode = opts.litColor && opts.litColor.isNode
		? vec3( opts.litColor )
		: vec3( _toColorVector3( opts.litColor, 1.0, 0.98, 0.94 ) );
	const midColorNode = opts.midColor && opts.midColor.isNode
		? vec3( opts.midColor )
		: vec3( _toColorVector3( opts.midColor, 0.72, 0.68, 0.74 ) );
	const shadowColorNode = opts.shadowColor && opts.shadowColor.isNode
		? vec3( opts.shadowColor )
		: vec3( _toColorVector3( opts.shadowColor, 0.22, 0.24, 0.42 ) );

	const rampFn = Fn( () => {

		const wrapped = clamp( ndotlNode.add( wrapNode ).div( float( 1.0 ).add( max( wrapNode, float( 0.0 ) ) ) ), 0.0, 1.0 );

		// Continuous monotonic multi-band cel quantization
		const steps = max( bandsNode.sub( 1.0 ), float( 1.0 ) );
		const scaled = wrapped.mul( steps );
		const bandIndex = floor( scaled );
		const bandFrac = fract( scaled );
		const halfSoft = clamp( softnessNode.mul( 0.5 ), 0.001, 0.499 );
		const steppedFrac = smoothstep( float( 0.5 ).sub( halfSoft ), float( 0.5 ).add( halfSoft ), bandFrac );
		const cel = clamp( bandIndex.add( steppedFrac ).div( steps ), 0.0, 1.0 );

		// 3-stop warm/cool shadow-tint ramp
		const pivot = clamp( midPointNode, 0.05, 0.95 );
		const lowerT = clamp( cel.div( pivot ), 0.0, 1.0 );
		const upperT = clamp( cel.sub( pivot ).div( float( 1.0 ).sub( pivot ) ), 0.0, 1.0 );

		const lowerColor = mix( shadowColorNode, midColorNode, lowerT );
		const upperColor = mix( midColorNode, litColorNode, upperT );

		return select( cel.lessThan( pivot ), lowerColor, upperColor );

	} );

	return rampFn();

};

/**
 * Custom TSL lighting model implementing multi-band painterly / comic cel shading with
 * warm/cool shadow tinting, crisp graphic specular highlight bands, and light-masked
 * grazing rim illumination.
 *
 * @augments LightingModel
 */
class StylizedToonLightingModel extends LightingModel {

	/**
	 * Constructs a new stylized toon lighting model.
	 *
	 * @param {Object} uniforms - Collection of live TSL uniform nodes controlling the shading style.
	 */
	constructor( uniforms ) {

		super();

		/**
		 * Live TSL uniforms controlling the cel ramp, specular band, and rim light.
		 *
		 * @type {Object}
		 */
		this.uniforms = uniforms;

	}

	/**
	 * Evaluates direct punctual light contributions with stepped warm/cool cel diffuse,
	 * crisp graphic specular highlight band, and light-direction-masked grazing rim light.
	 *
	 * @param {Object} lightData - Direct light data from the lighting context.
	 */
	direct( { lightDirection, lightColor, reflectedLight } ) {

		const u = this.uniforms;
		const ndotl = dot( normalView, lightDirection );

		// 1. Multi-band stepped cel diffuse with warm/cool shadow-tint ramp
		const rampTint = stylizedRamp( ndotl, {
			bands: u.bands,
			softness: u.softness,
			wrap: u.wrap,
			midPoint: u.midPoint,
			litColor: u.litColor,
			midColor: u.midColor,
			shadowColor: u.shadowColor
		} );

		const diffuseIrradiance = rampTint.mul( lightColor );
		reflectedLight.directDiffuse.addAssign( diffuseIrradiance.mul( BRDF_Lambert( { diffuseColor: diffuseColor.rgb } ) ) );

		// 2. Crisp graphic specular highlight band (restricted to lit hemisphere)
		const litMask = smoothstep( float( 0.0 ), float( 0.12 ), ndotl );
		const halfVector = normalize( lightDirection.add( positionViewDirection ) );
		const ndoth = max( dot( normalView, halfVector ), float( 0.0 ) );
		const specSoft = max( u.specularSoftness, float( 0.001 ) );
		const specBand = smoothstep( u.specularThreshold.sub( specSoft ), u.specularThreshold.add( specSoft ), ndoth ).mul( litMask );

		reflectedLight.directSpecular.addAssign( u.specularColor.mul( specBand ).mul( u.specularIntensity ).mul( lightColor ) );

		// 3. Grazing-angle stylized rim light masked by light direction (lit silhouettes only)
		const ndotv = clamp( dot( normalView, positionViewDirection ), 0.0, 1.0 );
		const fresnel = pow( float( 1.0 ).sub( ndotv ), max( u.rimPower, float( 0.01 ) ) );
		const rimLightMask = smoothstep( float( 0.0 ), float( 0.25 ), ndotl );
		const rimSignal = fresnel.mul( rimLightMask );
		const rimSoft = max( u.rimSoftness, float( 0.001 ) );
		const rimBand = smoothstep( u.rimThreshold.sub( rimSoft ), u.rimThreshold.add( rimSoft ), rimSignal );

		reflectedLight.directSpecular.addAssign( u.rimColor.mul( rimBand ).mul( u.rimIntensity ).mul( lightColor ) );

	}

	/**
	 * Evaluates indirect ambient / hemisphere illumination tinted cleanly into the stylized palette.
	 *
	 * @param {NodeBuilder} builder - The current node builder.
	 */
	indirect( builder ) {

		const { ambientOcclusion, irradiance, reflectedLight } = builder.context;
		const diffuseIrradiance = irradiance.mul( ambientOcclusion ).mul( this.uniforms.ambientTint );

		reflectedLight.indirectDiffuse.addAssign( diffuseIrradiance.mul( BRDF_Lambert( { diffuseColor: diffuseColor.rgb } ) ) );

	}

}

const _STYLIZED_KEYS = new Set( [
	'bands',
	'softness',
	'wrap',
	'midPoint',
	'litColor',
	'midColor',
	'shadowColor',
	'specularThreshold',
	'specularSoftness',
	'specularColor',
	'specularIntensity',
	'rimColor',
	'rimPower',
	'rimThreshold',
	'rimSoftness',
	'rimIntensity',
	'ambientTint'
] );

/**
 * Node material implementing WebGPU TSL painterly / comic toon shading via
 * {@link StylizedToonLightingModel}.
 *
 * @augments MeshToonNodeMaterial
 * @three_import import { createStylizedToonMaterial, StylizedToonNodeMaterial } from 'three/addons/tsl/stylized/StylizedToonNode.js';
 */
class StylizedToonNodeMaterial extends MeshToonNodeMaterial {

	static get type() {

		return 'StylizedToonNodeMaterial';

	}

	/**
	 * Constructs a new stylized toon node material.
	 *
	 * @param {Object} [options={}] - Material and stylized toon shading options.
	 */
	constructor( options = {} ) {

		const opts = options || {};
		const baseParams = {};

		for ( const key of Object.keys( opts ) ) {

			if ( _STYLIZED_KEYS.has( key ) === false ) {

				baseParams[ key ] = opts[ key ];

			}

		}

		super( baseParams );

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isStylizedToonNodeMaterial = true;

		/**
		 * Live TSL uniform nodes controlling the stylized toon lighting model.
		 *
		 * @type {Object}
		 */
		this.toonUniforms = {
			bands: _toUniformFloat( opts.bands, 3.0 ),
			softness: _toUniformFloat( opts.softness, 0.06 ),
			wrap: _toUniformFloat( opts.wrap, 0.0 ),
			midPoint: _toUniformFloat( opts.midPoint, 0.5 ),
			litColor: _toUniformColor( opts.litColor, 1.0, 0.98, 0.94 ),
			midColor: _toUniformColor( opts.midColor, 0.72, 0.68, 0.74 ),
			shadowColor: _toUniformColor( opts.shadowColor, 0.22, 0.24, 0.42 ),
			specularThreshold: _toUniformFloat( opts.specularThreshold, 0.92 ),
			specularSoftness: _toUniformFloat( opts.specularSoftness, 0.02 ),
			specularColor: _toUniformColor( opts.specularColor, 1.0, 0.98, 0.92 ),
			specularIntensity: _toUniformFloat( opts.specularIntensity, 0.65 ),
			rimColor: _toUniformColor( opts.rimColor, 0.95, 0.97, 1.0 ),
			rimPower: _toUniformFloat( opts.rimPower, 3.0 ),
			rimThreshold: _toUniformFloat( opts.rimThreshold, 0.45 ),
			rimSoftness: _toUniformFloat( opts.rimSoftness, 0.05 ),
			rimIntensity: _toUniformFloat( opts.rimIntensity, 0.75 ),
			ambientTint: _toUniformColor( opts.ambientTint, 0.85, 0.86, 0.95 )
		};

	}

	/**
	 * Creates the stylized toon lighting model for this material.
	 *
	 * @return {StylizedToonLightingModel} The configured lighting model.
	 */
	setupLightingModel() {

		return new StylizedToonLightingModel( this.toonUniforms );

	}

}

/**
 * Factory creating a configured {@link StylizedToonNodeMaterial} for WebGPU TSL
 * painterly / comic toon shading.
 *
 * @param {Object} [options={}] - Material and stylized toon configuration options.
 * @param {(number|Node<float>)} [options.bands=3] - Number of stepped cel bands.
 * @param {(number|Node<float>)} [options.softness=0.06] - Terminator feather width.
 * @param {(Color|Vector3|Array<number>|number|Node<vec3>)} [options.litColor] - Highlight band tint.
 * @param {(Color|Vector3|Array<number>|number|Node<vec3>)} [options.midColor] - Midtone band tint.
 * @param {(Color|Vector3|Array<number>|number|Node<vec3>)} [options.shadowColor] - Cool shadow band tint.
 * @param {(number|Node<float>)} [options.specularThreshold=0.92] - Blinn-Phong `N.H` specular cutoff.
 * @param {(number|Node<float>)} [options.specularSoftness=0.02] - Specular band edge softness.
 * @param {(Color|Vector3|Array<number>|number|Node<vec3>)} [options.specularColor] - Specular highlight tint.
 * @param {(Color|Vector3|Array<number>|number|Node<vec3>)} [options.rimColor] - Grazing silhouette rim light tint.
 * @param {(number|Node<float>)} [options.rimPower=3.0] - Fresnel rim falloff exponent.
 * @param {(number|Node<float>)} [options.rimThreshold=0.45] - Rim light step threshold.
 * @return {StylizedToonNodeMaterial} Configured stylized toon node material.
 */
function createStylizedToonMaterial( options = {} ) {

	return new StylizedToonNodeMaterial( options );

}

export default StylizedToonNodeMaterial;
export {
	StylizedToonLightingModel,
	StylizedToonNodeMaterial,
	stylizedRamp,
	createStylizedToonMaterial
};
