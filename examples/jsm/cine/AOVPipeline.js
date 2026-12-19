import { Color, HalfFloatType, RedFormat, RGFormat } from 'three/webgpu';
import {
	diffuseColor,
	metalness,
	mrt,
	normalView,
	output,
	pass,
	roughness,
	velocity
} from 'three/tsl';

import { EXRExporter } from '../exporters/EXRExporter.js';

const _textEncoder = new TextEncoder();
const _f32View = new Float32Array( 1 );
const _u32View = new Uint32Array( _f32View.buffer );

/**
 * Supported standardized AOV pass names exposed by {@link AOVPipeline#getPassTexture}.
 *
 * @type {ReadonlyArray<string>}
 */
export const AOV_CHANNELS = /*@__PURE__*/ Object.freeze( [
	'beauty',
	'albedo',
	'normal',
	'roughness',
	'metalness',
	'depth',
	'velocity'
] );

/**
 * Deterministic 32-bit MurmurHash3 (`x86_32`) implementation matching the Cryptomatte
 * specification for hashing UTF-8 object and material names into 32-bit unsigned IDs.
 *
 * Reference: Austin Appleby, MurmurHash3_x86_32; Psyop Cryptomatte Specification v1.2.0.
 *
 * @param {string} str - UTF-8 string to hash (e.g. mesh name or material name).
 * @param {number} [seed=0] - Optional 32-bit seed value (Cryptomatte uses `0`).
 * @return {number} Unsigned 32-bit MurmurHash3 digest (`0 .. 0xFFFFFFFF`).
 */
export function murmurHash3( str, seed = 0 ) {

	const bytes = _textEncoder.encode( String( str ) );
	const len = bytes.length;
	const nblocks = len >>> 2;

	const c1 = 0xcc9e2d51;
	const c2 = 0x1b873593;

	let h1 = seed >>> 0;

	// Body: process 4-byte little-endian blocks
	for ( let i = 0; i < nblocks; i ++ ) {

		const offset = i << 2;
		let k1 = ( bytes[ offset ] ) |
			( bytes[ offset + 1 ] << 8 ) |
			( bytes[ offset + 2 ] << 16 ) |
			( bytes[ offset + 3 ] << 24 );

		k1 = Math.imul( k1, c1 );
		k1 = ( k1 << 15 ) | ( k1 >>> 17 );
		k1 = Math.imul( k1, c2 );

		h1 ^= k1;
		h1 = ( h1 << 13 ) | ( h1 >>> 19 );
		h1 = ( Math.imul( h1, 5 ) + 0xe6546b64 ) | 0;

	}

	// Tail: remaining 1..3 bytes
	const tailOffset = nblocks << 2;
	let k1 = 0;

	switch ( len & 3 ) {

		case 3:
			k1 ^= bytes[ tailOffset + 2 ] << 16;
		case 2:
			k1 ^= bytes[ tailOffset + 1 ] << 8;
		case 1:
			k1 ^= bytes[ tailOffset ];
			k1 = Math.imul( k1, c1 );
			k1 = ( k1 << 15 ) | ( k1 >>> 17 );
			k1 = Math.imul( k1, c2 );
			h1 ^= k1;

	}

	// Finalization avalanche (fmix32)
	h1 ^= len;
	h1 ^= h1 >>> 16;
	h1 = Math.imul( h1, 0x85ebca6b );
	h1 ^= h1 >>> 13;
	h1 = Math.imul( h1, 0xc2b2ae35 );
	h1 ^= h1 >>> 16;

	return h1 >>> 0;

}

/**
 * Converts a 32-bit MurmurHash3 integer into a Cryptomatte-compliant IEEE-754 float32 ID,
 * avoiding NaN, infinity, and denormal exponents (`0` and `255`).
 *
 * @param {number} hash - Unsigned 32-bit hash integer from `murmurHash3()`.
 * @return {number} Finite float32 Cryptomatte ID value.
 */
export function cryptomatteHashToFloat( hash ) {

	let bits = hash >>> 0;
	const exponent = ( bits >>> 23 ) & 0xff;

	if ( exponent === 0 || exponent === 255 ) {

		bits = ( bits ^ ( 1 << 23 ) ) >>> 0;

	}

	_u32View[ 0 ] = bits;

	return _f32View[ 0 ];

}

/**
 * Maps a 32-bit object/material hash to a deterministic, visually distinct RGB preview `Color`
 * suitable for Cryptomatte ID visualization passes.
 *
 * @param {number} hash - Unsigned 32-bit hash digest.
 * @return {Color} Deterministic RGB preview color (`0x000000` for hash `0`).
 */
export function idToColor( hash ) {

	const h32 = hash >>> 0;

	if ( h32 === 0 ) {

		return new Color( 0, 0, 0 );

	}

	// Golden-ratio hue dispersion + stratified saturation/lightness for crisp visual separation
	const hue = ( h32 * 0.6180339887498949 ) % 1;
	const saturation = 0.55 + ( ( ( h32 >>> 16 ) & 0xff ) / 255 ) * 0.35;
	const lightness = 0.40 + ( ( ( h32 >>> 24 ) & 0xff ) / 255 ) * 0.30;

	return new Color().setHSL( hue, saturation, lightness );

}

/**
 * Populates deterministic Cryptomatte object/material ID hashes (`userData.objectIdHash`),
 * float32 IDs (`userData.objectIdFloat`), and preview RGB colors (`userData.objectIdColor`)
 * across all meshes in `scene`, returning a Cryptomatte manifest `{ [name]: hexHash }`.
 *
 * @param {Scene} scene - Scene or root `Object3D` to traverse.
 * @param {('object'|'material')} [mode='object'] - ID grouping mode (`'object'` or `'material'`).
 * @return {Object<string, string>} Deterministic Cryptomatte manifest mapping names to 8-character lowercase hex hashes.
 */
export function assignObjectIds( scene, mode = 'object' ) {

	if ( mode !== 'object' && mode !== 'material' ) {

		throw new Error( `AOVPipeline.assignObjectIds: Invalid mode "${ mode }". Expected "object" or "material".` );

	}

	const manifest = {};
	const unnamedMaterials = new Map();
	let meshIndex = 0;
	let unnamedMatCounter = 0;

	scene.traverse( ( object ) => {

		if ( object.isMesh !== true ) return;

		let name;

		if ( mode === 'object' ) {

			name = object.name && object.name.length > 0 ? object.name : `object_${ meshIndex }`;

		} else {

			const mat = Array.isArray( object.material ) ? object.material[ 0 ] : object.material;

			if ( mat && mat.name && mat.name.length > 0 ) {

				name = mat.name;

			} else if ( mat ) {

				name = unnamedMaterials.get( mat );

				if ( name === undefined ) {

					name = `material_${ unnamedMatCounter ++ }`;
					unnamedMaterials.set( mat, name );

				}

			} else {

				name = `material_none_${ meshIndex }`;

			}

		}

		meshIndex ++;

		const hash = murmurHash3( name, 0 );
		const hexHash = hash.toString( 16 ).padStart( 8, '0' );

		object.userData.objectIdName = name;
		object.userData.objectIdHash = hash;
		object.userData.objectIdFloat = cryptomatteHashToFloat( hash );
		object.userData.objectIdColor = idToColor( hash );

		manifest[ name ] = hexHash;

	} );

	return manifest;

}

const _AOV_TO_MRT_KEY = Object.freeze( {
	beauty: 'output',
	output: 'output',
	albedo: 'albedo',
	diffuseColor: 'albedo',
	normal: 'normal',
	normalView: 'normal',
	roughness: 'roughness',
	metalness: 'metalness',
	velocity: 'velocity'
} );

/**
 * Standardized WebGPU MRT AOV capture, Cryptomatte ID manifest builder, and OpenEXR exporter.
 *
 * Configures a WebGPU `MRTNode` on a `PassNode` capturing Beauty (`output`), Albedo (`diffuseColor`),
 * View Normal (`normalView`), Roughness, Metalness, Velocity, and linearized Depth (`getLinearDepthNode()`)
 * within WebGPU's 32-byte per-sample color attachment budget:
 * `output (rgba16f: 8B) + albedo (rgba16f: 8B) + normal (rgba16f: 8B) + roughness (r16f: 2B) + metalness (r16f: 2B) + velocity (rg16f: 4B) = 32B`.
 *
 * @three_import import { AOVPipeline, murmurHash3, idToColor, assignObjectIds } from 'three/addons/cine/AOVPipeline.js';
 */
class AOVPipeline {

	/**
	 * Constructs a new WebGPU AOV pipeline.
	 *
	 * @param {Scene} scene - The scene to capture AOVs from.
	 * @param {Camera} camera - The camera rendering the scene.
	 * @param {Object} [options] - Pipeline configuration options.
	 * @param {?PassNode} [options.passNode=null] - Optional existing `PassNode` to attach MRT outputs to.
	 * @param {Object} [options.passOptions] - Optional render target options forwarded to `pass()`.
	 * @param {('object'|'material')} [options.idMode='object'] - Default Cryptomatte ID mode.
	 * @param {boolean} [options.autoAssignIds=true] - Whether to automatically populate object IDs and manifest on construction.
	 */
	constructor( scene, camera, options = {} ) {

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isAOVPipeline = true;

		/**
		 * Target scene.
		 *
		 * @type {Scene}
		 */
		this.scene = scene;

		/**
		 * Target camera.
		 *
		 * @type {Camera}
		 */
		this.camera = camera;

		/**
		 * Active Cryptomatte ID grouping mode (`'object'` or `'material'`).
		 *
		 * @type {('object'|'material')}
		 */
		this.idMode = options.idMode !== undefined ? options.idMode : 'object';

		/**
		 * Underlying WebGPU `PassNode`.
		 *
		 * @type {PassNode}
		 */
		this.passNode = options.passNode !== undefined && options.passNode !== null
			? options.passNode
			: pass( scene, camera, { type: HalfFloatType, ...( options.passOptions || {} ) } );

		/**
		 * Configured `MRTNode` capturing all standardized shading AOVs.
		 *
		 * @type {MRTNode}
		 */
		this.mrtNode = mrt( {
			output: output,
			albedo: diffuseColor,
			normal: normalView,
			roughness: roughness,
			metalness: metalness,
			velocity: velocity
		} );

		this.passNode.setMRT( this.mrtNode );

		// Register MRT attachments and configure compact HalfFloat formats (total = 32 bytes/sample)
		const albedoTex = this.passNode.getTexture( 'albedo' );
		albedoTex.type = HalfFloatType;

		const normalTex = this.passNode.getTexture( 'normal' );
		normalTex.type = HalfFloatType;

		const roughnessTex = this.passNode.getTexture( 'roughness' );
		roughnessTex.format = RedFormat;
		roughnessTex.type = HalfFloatType;

		const metalnessTex = this.passNode.getTexture( 'metalness' );
		metalnessTex.format = RedFormat;
		metalnessTex.type = HalfFloatType;

		const velocityTex = this.passNode.getTexture( 'velocity' );
		velocityTex.format = RGFormat;
		velocityTex.type = HalfFloatType;

		/**
		 * Cached `EXRExporter` instance.
		 *
		 * @private
		 * @type {EXRExporter}
		 */
		this._exrExporter = new EXRExporter();

		/**
		 * Cryptomatte ID manifest `{ [name]: hexHash }`.
		 *
		 * @type {Object<string, string>}
		 */
		this.manifest = {};

		if ( options.autoAssignIds !== false && scene !== null && scene !== undefined ) {

			this.assignIds( this.idMode );

		}

	}

	/**
	 * Returns the TSL texture or depth node for the requested standardized AOV channel.
	 *
	 * Supported names: `'beauty'` (or `'output'`), `'albedo'` (or `'diffuseColor'`),
	 * `'normal'` (or `'normalView'`), `'roughness'`, `'metalness'`, `'depth'`, `'rawDepth'`,
	 * and `'velocity'`.
	 *
	 * @param {string} name - Requested AOV channel name.
	 * @return {Node} The corresponding TSL texture or linear depth node.
	 */
	getPassTexture( name ) {

		if ( name === 'depth' ) {

			return this.passNode.getLinearDepthNode();

		}

		if ( name === 'rawDepth' ) {

			return this.passNode.getTextureNode( 'depth' );

		}

		const mrtKey = _AOV_TO_MRT_KEY[ name ];

		if ( mrtKey === undefined ) {

			throw new Error( `AOVPipeline.getPassTexture: Unknown AOV channel "${ name }". Expected one of: ${ AOV_CHANNELS.join( ', ' ) }.` );

		}

		return this.passNode.getTextureNode( mrtKey );

	}

	/**
	 * Rebuilds deterministic Cryptomatte IDs and manifest across the pipeline's scene.
	 *
	 * @param {('object'|'material')} [mode=this.idMode] - Grouping mode.
	 * @return {Object<string, string>} The generated Cryptomatte manifest.
	 */
	assignIds( mode = this.idMode ) {

		this.idMode = mode;
		this.manifest = assignObjectIds( this.scene, mode );

		return this.manifest;

	}

	/**
	 * Serializes the Cryptomatte manifest to deterministic, key-sorted JSON suitable for
	 * compositing suites (Nuke, Blender, Fusion, DaVinci Resolve).
	 *
	 * @param {boolean} [pretty=true] - Whether to pretty-print with 2-space indentation.
	 * @return {string} Cryptomatte manifest JSON string.
	 */
	exportManifestJSON( pretty = true ) {

		const sorted = {};
		const keys = Object.keys( this.manifest ).sort();

		for ( let i = 0; i < keys.length; i ++ ) {

			const key = keys[ i ];
			sorted[ key ] = this.manifest[ key ];

		}

		return pretty === true ? JSON.stringify( sorted, null, 2 ) : JSON.stringify( sorted );

	}

	/**
	 * Exports a rendered AOV `RenderTarget` attachment (or `DataTexture`) to a binary OpenEXR
	 * `Uint8Array` via `EXRExporter`.
	 *
	 * Supports both:
	 * - `exportAOVToEXR( renderer, renderTarget, options )` (WebGPU / WebGL render target)
	 * - `exportAOVToEXR( dataTexture, options )` (CPU `DataTexture` direct export)
	 *
	 * When `options.aov` is provided (e.g. `'beauty'`, `'albedo'`, `'normal'`), the matching
	 * `textureIndex` inside `renderTarget.textures` is resolved automatically.
	 *
	 * @async
	 * @param {(WebGPURenderer|WebGLRenderer|DataTexture)} renderer - Renderer instance or a `DataTexture`.
	 * @param {(RenderTarget|Object)} [renderTarget=this.passNode.renderTarget] - Source render target (or options object when exporting a `DataTexture`).
	 * @param {Object} [options] - OpenEXR export options (`type`, `compression`, `textureIndex`, `aov`).
	 * @return {Promise<Uint8Array>} Binary OpenEXR file buffer.
	 */
	async exportAOVToEXR( renderer, renderTarget, options = {} ) {

		// Direct DataTexture overload
		if ( renderer && renderer.isDataTexture === true ) {

			const dtOptions = renderTarget || {};
			const exrOptions = {
				type: dtOptions.type !== undefined ? dtOptions.type : HalfFloatType,
				...dtOptions
			};

			return this._exrExporter.parse( renderer, exrOptions );

		}

		const target = renderTarget !== undefined && renderTarget !== null ? renderTarget : this.passNode.renderTarget;
		const exrOptions = {
			type: options.type !== undefined ? options.type : HalfFloatType,
			...options
		};

		if ( exrOptions.textureIndex === undefined && typeof options.aov === 'string' && target && Array.isArray( target.textures ) ) {

			const mrtKey = _AOV_TO_MRT_KEY[ options.aov ] || options.aov;
			const idx = target.textures.findIndex( ( tex ) => tex && tex.name === mrtKey );

			if ( idx === - 1 ) {

				throw new Error( `AOVPipeline.exportAOVToEXR: AOV "${ options.aov }" not found in renderTarget textures.` );

			}

			exrOptions.textureIndex = idx;

		}

		return this._exrExporter.parse( renderer, target, exrOptions );

	}

	/**
	 * Disposes the underlying `PassNode` and its MRT render targets.
	 */
	dispose() {

		if ( this.passNode !== null ) {

			this.passNode.dispose();
			this.passNode = null;

		}

	}

}

export { AOVPipeline };
export default AOVPipeline;
