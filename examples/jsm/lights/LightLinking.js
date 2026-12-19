import { lights } from 'three/tsl';

/**
 * Default 32-bit channel bitmask matching all 32 light/shadow channels (`0xFFFFFFFF`).
 *
 * @type {number}
 */
export const ALL_CHANNELS = 0xffffffff;

/**
 * Converts a channel list (indices `0..31`) or numeric bitmask into an unsigned 32-bit bitmask.
 *
 * @param {(number|Iterable<number>|string)} maskOrChannels - Bitmask integer, iterable of channel indices `[0..31]`, or `'all'` / `'none'`.
 * @return {number} Unsigned 32-bit channel bitmask.
 */
export function channelsToMask( maskOrChannels ) {

	if ( maskOrChannels === 'all' || maskOrChannels === undefined || maskOrChannels === null ) {

		return ALL_CHANNELS;

	}

	if ( maskOrChannels === 'none' ) {

		return 0;

	}

	if ( typeof maskOrChannels === 'number' ) {

		return maskOrChannels >>> 0;

	}

	if ( typeof maskOrChannels[ Symbol.iterator ] === 'function' ) {

		let mask = 0;

		for ( const ch of maskOrChannels ) {

			if ( ! Number.isInteger( ch ) || ch < 0 || ch > 31 ) {

				throw new RangeError( `LightLinking: Channel index must be an integer in [0, 31], got ${ ch }.` );

			}

			mask = ( mask | ( 1 << ch ) ) >>> 0;

		}

		return mask >>> 0;

	}

	throw new TypeError( 'LightLinking: Expected a 32-bit integer mask or iterable of channel indices [0..31].' );

}

/**
 * Assigns a 32-bit `lightChannels` bitmask on an `Object3D` or `Light` via `userData.lightChannels`.
 *
 * @param {Object3D} target - Mesh, group, or light to tag.
 * @param {(number|Iterable<number>|string)} maskOrChannels - Channel bitmask or array of channel indices `[0..31]`.
 * @param {boolean} [recursive=false] - When `true`, assigns the mask to all descendants as well.
 * @return {Object3D} The target object for chaining.
 */
export function setLightChannels( target, maskOrChannels, recursive = false ) {

	const mask = channelsToMask( maskOrChannels );

	if ( recursive === true && typeof target.traverse === 'function' ) {

		target.traverse( ( child ) => {

			child.userData.lightChannels = mask;

		} );

	} else {

		target.userData.lightChannels = mask;

	}

	return target;

}

/**
 * Assigns a 32-bit `shadowChannels` bitmask on an `Object3D` or `Light` via `userData.shadowChannels`.
 *
 * @param {Object3D} target - Mesh, group, or light to tag.
 * @param {(number|Iterable<number>|string)} maskOrChannels - Channel bitmask or array of channel indices `[0..31]`.
 * @param {boolean} [recursive=false] - When `true`, assigns the mask to all descendants as well.
 * @return {Object3D} The target object for chaining.
 */
export function setShadowChannels( target, maskOrChannels, recursive = false ) {

	const mask = channelsToMask( maskOrChannels );

	if ( recursive === true && typeof target.traverse === 'function' ) {

		target.traverse( ( child ) => {

			child.userData.shadowChannels = mask;

		} );

	} else {

		target.userData.shadowChannels = mask;

	}

	return target;

}

/**
 * Resolves the effective 32-bit channel bitmask for an `Object3D`, walking ancestors when
 * `userData[ property ]` is unset on the object itself and defaulting to `ALL_CHANNELS`.
 *
 * @private
 * @param {Object3D} target - Object or light.
 * @param {string} property - UserData key (`'lightChannels'` or `'shadowChannels'`).
 * @return {number} Unsigned 32-bit channel bitmask.
 */
function _resolveChannelMask( target, property ) {

	let node = target;

	while ( node !== null && node !== undefined ) {

		if ( node.userData !== undefined && node.userData[ property ] !== undefined ) {

			return node.userData[ property ] >>> 0;

		}

		node = node.parent;

	}

	return ALL_CHANNELS;

}

/**
 * Checks whether an object's 32-bit `lightChannels` bitmask overlaps with a light's `lightChannels`.
 *
 * @param {Object3D} object - Target mesh or object.
 * @param {Light} light - Target light.
 * @return {boolean} `true` when at least one light channel bit matches.
 */
export function matchesLightChannel( object, light ) {

	const objectMask = _resolveChannelMask( object, 'lightChannels' );
	const lightMask = _resolveChannelMask( light, 'lightChannels' );

	return ( ( objectMask & lightMask ) >>> 0 ) !== 0;

}

/**
 * Checks whether an object's 32-bit `shadowChannels` bitmask overlaps with a light's `shadowChannels`.
 *
 * @param {Object3D} object - Shadow-casting mesh or object.
 * @param {Light} light - Shadow-casting light.
 * @return {boolean} `true` when at least one shadow channel bit matches.
 */
export function matchesShadowChannel( object, light ) {

	const objectMask = _resolveChannelMask( object, 'shadowChannels' );
	const lightMask = _resolveChannelMask( light, 'shadowChannels' );

	return ( ( objectMask & lightMask ) >>> 0 ) !== 0;

}

/**
 * Returns `true` when `object` and all of its ancestors have `visible === true`.
 *
 * @private
 * @param {Object3D} object - Object to test.
 * @return {boolean} Effective visibility.
 */
function _isEffectivelyVisible( object ) {

	let node = object;

	while ( node !== null && node !== undefined ) {

		if ( node.visible === false ) return false;
		node = node.parent;

	}

	return true;

}

/**
 * Non-invasive 32-bit per-object light and shadow channel linking manager for WebGPU scenes.
 *
 * Groups meshes by their effective `lightChannels` bitmask and assigns shared `LightsNode`
 * instances (`lights( matchedLights )`) per unique `(material, mask)` pair — caching clones
 * strictly per distinct `(material, mask)` combination and never per object. Also provides
 * reversible per-light shadow caster filtering via `shadowChannels`.
 *
 * @three_import import { LightLinkingManager, setLightChannels, setShadowChannels, channelsToMask, matchesLightChannel } from 'three/addons/lights/LightLinking.js';
 */
class LightLinkingManager {

	/**
	 * Constructs a new light linking manager.
	 */
	constructor() {

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isLightLinkingManager = true;

		/**
		 * Maps linked meshes to their original `material` (single `Material` or `Array<Material>`).
		 *
		 * @private
		 * @type {Map<Mesh, (Material|Array<Material>)>}
		 */
		this._originalMaterials = new Map();

		/**
		 * Two-level cache: `originalMaterial -> Map<mask, clonedMaterial>`.
		 * Guarantees at most one cloned material per unique `(material, mask)` pair.
		 *
		 * @private
		 * @type {Map<Material, Map<number, Material>>}
		 */
		this._materialCache = new Map();

		/**
		 * Cache of shared `LightsNode` instances keyed by sorted matched light IDs.
		 *
		 * @private
		 * @type {Map<string, LightsNode>}
		 */
		this._lightsNodeCache = new Map();

		/**
		 * Tracks objects whose `castShadow` was suppressed during `applyShadowPass()`.
		 *
		 * @private
		 * @type {Map<Object3D, boolean>}
		 */
		this._shadowStates = new Map();

		/**
		 * Whether a shadow pass override is currently active.
		 *
		 * @private
		 * @type {boolean}
		 */
		this._shadowPassActive = false;

	}

	/**
	 * Returns or creates a shared `LightsNode` for a given array of matched lights.
	 *
	 * @private
	 * @param {Array<Light>} matchedLights - Lights matching a channel mask.
	 * @return {LightsNode} Shared `LightsNode` instance.
	 */
	_getSharedLightsNode( matchedLights ) {

		const key = matchedLights.map( ( light ) => light.id ).sort( ( a, b ) => a - b ).join( ',' );
		let lightsNode = this._lightsNodeCache.get( key );

		if ( lightsNode === undefined ) {

			lightsNode = lights( matchedLights.slice() );
			this._lightsNodeCache.set( key, lightsNode );

		} else {

			lightsNode.setLights( matchedLights.slice() );

		}

		return lightsNode;

	}

	/**
	 * Returns or creates a cached clone of `baseMaterial` configured with `lightsNode` for `mask`.
	 *
	 * @private
	 * @param {Material} baseMaterial - Original mesh material.
	 * @param {number} mask - Effective 32-bit light channel bitmask.
	 * @param {LightsNode} lightsNode - Shared `LightsNode` for this mask.
	 * @return {Material} Cached cloned material shared across all objects with `(baseMaterial, mask)`.
	 */
	_getLinkedMaterial( baseMaterial, mask, lightsNode ) {

		let maskMap = this._materialCache.get( baseMaterial );

		if ( maskMap === undefined ) {

			maskMap = new Map();
			this._materialCache.set( baseMaterial, maskMap );

		}

		let cloned = maskMap.get( mask );

		if ( cloned === undefined ) {

			cloned = baseMaterial.clone();
			cloned.name = baseMaterial.name ? `${ baseMaterial.name }_ch_${ mask.toString( 16 ) }` : `LinkedMaterial_${ mask.toString( 16 ) }`;
			cloned.lightsNode = lightsNode;
			cloned.needsUpdate = true;

			maskMap.set( mask, cloned );

		} else if ( cloned.lightsNode !== lightsNode ) {

			cloned.lightsNode = lightsNode;
			cloned.needsUpdate = true;

		}

		return cloned;

	}

	/**
	 * Applies 32-bit per-object light linking across a scene for `WebGPURenderer`.
	 *
	 * Collects all visible lights in `scene`, groups meshes by their effective `lightChannels`
	 * bitmask, and assigns a shared `LightsNode` (`lights( matchedLights )`) per unique
	 * `(material, mask)` pair. Meshes that receive every active scene light keep their original
	 * material untouched.
	 *
	 * @param {Scene} scene - Scene containing lights and meshes.
	 * @return {{ linkedMeshes: number, clonedMaterials: number, lightsNodes: number }} Linking summary statistics.
	 */
	applyWebGPU( scene ) {

		// Restore any previous links on this scene so repeated calls remain idempotent
		this.restore( scene );

		const activeLights = [];
		const meshes = [];

		scene.traverse( ( object ) => {

			if ( object.isLight === true && _isEffectivelyVisible( object ) ) {

				activeLights.push( object );

			} else if ( object.isMesh === true && object.material !== undefined && object.material !== null ) {

				meshes.push( object );

			}

		} );

		// Group meshes by their effective lightChannels bitmask
		const meshesByMask = new Map();

		for ( let i = 0; i < meshes.length; i ++ ) {

			const mesh = meshes[ i ];
			const mask = _resolveChannelMask( mesh, 'lightChannels' );
			let group = meshesByMask.get( mask );

			if ( group === undefined ) {

				group = [];
				meshesByMask.set( mask, group );

			}

			group.push( mesh );

		}

		const usedClones = new Set();
		const usedLightsNodes = new Set();
		let linkedMeshes = 0;

		for ( const [ mask, groupMeshes ] of meshesByMask.entries() ) {

			const matchedLights = [];

			for ( let i = 0; i < activeLights.length; i ++ ) {

				const light = activeLights[ i ];
				const lightMask = _resolveChannelMask( light, 'lightChannels' );

				if ( ( ( mask & lightMask ) >>> 0 ) !== 0 ) {

					matchedLights.push( light );

				}

			}

			// Optimization: if all active lights match, no selective override is needed
			if ( matchedLights.length === activeLights.length ) {

				continue;

			}

			const sharedLightsNode = this._getSharedLightsNode( matchedLights );
			usedLightsNodes.add( sharedLightsNode );

			for ( let i = 0; i < groupMeshes.length; i ++ ) {

				const mesh = groupMeshes[ i ];
				const originalMaterial = mesh.material;

				this._originalMaterials.set( mesh, originalMaterial );

				if ( Array.isArray( originalMaterial ) ) {

					const linkedArray = new Array( originalMaterial.length );

					for ( let m = 0; m < originalMaterial.length; m ++ ) {

						const linkedMat = this._getLinkedMaterial( originalMaterial[ m ], mask, sharedLightsNode );
						usedClones.add( linkedMat );
						linkedArray[ m ] = linkedMat;

					}

					mesh.material = linkedArray;

				} else {

					const linkedMat = this._getLinkedMaterial( originalMaterial, mask, sharedLightsNode );
					usedClones.add( linkedMat );
					mesh.material = linkedMat;

				}

				linkedMeshes ++;

			}

		}

		return {
			linkedMeshes,
			clonedMaterials: usedClones.size,
			lightsNodes: usedLightsNodes.size
		};

	}

	/**
	 * Restores original mesh materials previously replaced by `applyWebGPU()`.
	 *
	 * @param {?Scene} [scene=null] - Optional scene to scope restoration to; when omitted, restores all tracked meshes.
	 * @return {LightLinkingManager} A reference to this manager.
	 */
	restore( scene = null ) {

		if ( scene !== null ) {

			const sceneMeshes = new Set();
			scene.traverse( ( object ) => {

				if ( object.isMesh === true ) sceneMeshes.add( object );

			} );

			for ( const [ mesh, originalMaterial ] of this._originalMaterials.entries() ) {

				if ( sceneMeshes.has( mesh ) ) {

					mesh.material = originalMaterial;
					this._originalMaterials.delete( mesh );

				}

			}

		} else {

			for ( const [ mesh, originalMaterial ] of this._originalMaterials.entries() ) {

				mesh.material = originalMaterial;

			}

			this._originalMaterials.clear();

		}

		return this;

	}

	/**
	 * Temporarily disables `castShadow` on objects whose `shadowChannels` do not overlap with
	 * `light.userData.shadowChannels`. Pair with `restoreShadowPass()` after rendering the shadow map.
	 *
	 * @param {Light} light - Shadow-casting light currently rendering its shadow map.
	 * @param {Scene} scene - Scene being rendered into the shadow map.
	 * @return {number} Number of shadow-casting objects suppressed for this light pass.
	 */
	applyShadowPass( light, scene ) {

		if ( this._shadowPassActive === true ) {

			this.restoreShadowPass();

		}

		const lightMask = _resolveChannelMask( light, 'shadowChannels' );
		let suppressedCount = 0;

		scene.traverse( ( object ) => {

			if ( object.castShadow === true ) {

				const objectMask = _resolveChannelMask( object, 'shadowChannels' );

				if ( ( ( objectMask & lightMask ) >>> 0 ) === 0 ) {

					this._shadowStates.set( object, true );
					object.castShadow = false;
					suppressedCount ++;

				}

			}

		} );

		this._shadowPassActive = true;

		return suppressedCount;

	}

	/**
	 * Restores `castShadow` flags modified by the previous `applyShadowPass()` call.
	 *
	 * @return {LightLinkingManager} A reference to this manager.
	 */
	restoreShadowPass() {

		for ( const [ object, previousState ] of this._shadowStates.entries() ) {

			object.castShadow = previousState;

		}

		this._shadowStates.clear();
		this._shadowPassActive = false;

		return this;

	}

	/**
	 * Restores all materials and shadow states and disposes all cached cloned materials.
	 */
	dispose() {

		this.restore();
		this.restoreShadowPass();

		for ( const maskMap of this._materialCache.values() ) {

			for ( const clonedMaterial of maskMap.values() ) {

				clonedMaterial.dispose();

			}

			maskMap.clear();

		}

		this._materialCache.clear();
		this._lightsNodeCache.clear();

	}

}

export { LightLinkingManager };
export default LightLinkingManager;
