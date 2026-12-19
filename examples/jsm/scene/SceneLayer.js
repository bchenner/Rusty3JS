/**
 * USD-inspired non-destructive scene layering, variant sets, and shot override stack.
 *
 * Allows authoring sparse layered opinions (transforms, visibility, shadows, PBR materials,
 * lights, userData, object additions, and non-destructive removals) that compose cleanly in
 * stack order and apply/revert against any Three.js `Scene` or `Object3D` hierarchy without
 * corrupting the baseline scene graph or shared materials.
 *
 * @module SceneLayer
 */

import { Euler, Quaternion, Vector3 } from 'three';

const _vec3 = /*@__PURE__*/ new Vector3();
const _euler = /*@__PURE__*/ new Euler();
const _quat = /*@__PURE__*/ new Quaternion();

function _clonePlain( value ) {

	if ( value === null || value === undefined ) return value;

	if ( typeof value !== 'object' ) return value;

	if ( value.isVector3 ) return [ value.x, value.y, value.z ];
	if ( value.isQuaternion ) return [ value.x, value.y, value.z, value.w ];
	if ( value.isEuler ) {

		return value.order && value.order !== 'XYZ'
			? [ value.x, value.y, value.z, value.order ]
			: [ value.x, value.y, value.z ];

	}

	if ( value.isColor ) return [ value.r, value.g, value.b ];

	if ( Array.isArray( value ) ) {

		return value.map( ( item ) => _clonePlain( item ) );

	}

	const out = {};

	for ( const key of Object.keys( value ) ) {

		out[ key ] = _clonePlain( value[ key ] );

	}

	return out;

}

function _normalizeVec3( value ) {

	if ( value === undefined || value === null ) return undefined;

	if ( typeof value === 'number' ) return [ value, value, value ];
	if ( value.isVector3 ) return [ value.x, value.y, value.z ];
	if ( Array.isArray( value ) ) return [ Number( value[ 0 ] ) || 0, Number( value[ 1 ] ) || 0, Number( value[ 2 ] ) || 0 ];

	if ( typeof value === 'object' ) {

		return [ Number( value.x ) || 0, Number( value.y ) || 0, Number( value.z ) || 0 ];

	}

	return undefined;

}

function _normalizeRotation( value ) {

	if ( value === undefined || value === null ) return undefined;

	if ( value.isEuler ) {

		return value.order && value.order !== 'XYZ'
			? [ value.x, value.y, value.z, value.order ]
			: [ value.x, value.y, value.z ];

	}

	if ( Array.isArray( value ) ) {

		const out = [ Number( value[ 0 ] ) || 0, Number( value[ 1 ] ) || 0, Number( value[ 2 ] ) || 0 ];
		if ( typeof value[ 3 ] === 'string' ) out.push( value[ 3 ] );
		return out;

	}

	if ( typeof value === 'object' ) {

		const out = [ Number( value.x ) || 0, Number( value.y ) || 0, Number( value.z ) || 0 ];
		if ( typeof value.order === 'string' ) out.push( value.order );
		return out;

	}

	return undefined;

}

function _normalizeQuaternion( value ) {

	if ( value === undefined || value === null ) return undefined;

	if ( value.isQuaternion ) return [ value.x, value.y, value.z, value.w ];
	if ( Array.isArray( value ) ) return [ Number( value[ 0 ] ) || 0, Number( value[ 1 ] ) || 0, Number( value[ 2 ] ) || 0, value[ 3 ] !== undefined ? Number( value[ 3 ] ) : 1 ];

	if ( typeof value === 'object' ) {

		return [ Number( value.x ) || 0, Number( value.y ) || 0, Number( value.z ) || 0, value.w !== undefined ? Number( value.w ) : 1 ];

	}

	return undefined;

}

function _normalizeColorValue( value ) {

	if ( value === undefined || value === null ) return undefined;
	if ( value.isColor ) return [ value.r, value.g, value.b ];
	if ( Array.isArray( value ) ) return [ Number( value[ 0 ] ) || 0, Number( value[ 1 ] ) || 0, Number( value[ 2 ] ) || 0 ];
	if ( typeof value === 'number' || typeof value === 'string' ) return value;

	if ( typeof value === 'object' && value.r !== undefined ) {

		return [ Number( value.r ) || 0, Number( value.g ) || 0, Number( value.b ) || 0 ];

	}

	return value;

}

function _applyColorValue( targetColor, value ) {

	if ( ! targetColor || ! targetColor.isColor || value === undefined || value === null ) return;

	if ( value.isColor ) {

		targetColor.copy( value );

	} else if ( Array.isArray( value ) ) {

		targetColor.setRGB( value[ 0 ], value[ 1 ], value[ 2 ] );

	} else if ( typeof value === 'number' || typeof value === 'string' ) {

		targetColor.set( value );

	} else if ( typeof value === 'object' && value.r !== undefined ) {

		targetColor.setRGB( value.r, value.g, value.b );

	}

}

function _normalizeOpinion( opinion ) {

	if ( ! opinion || typeof opinion !== 'object' ) return {};

	const out = {};

	if ( opinion.position !== undefined ) out.position = _normalizeVec3( opinion.position );
	if ( opinion.rotation !== undefined ) out.rotation = _normalizeRotation( opinion.rotation );
	if ( opinion.quaternion !== undefined ) out.quaternion = _normalizeQuaternion( opinion.quaternion );
	if ( opinion.scale !== undefined ) out.scale = _normalizeVec3( opinion.scale );
	if ( opinion.visible !== undefined ) out.visible = Boolean( opinion.visible );
	if ( opinion.castShadow !== undefined ) out.castShadow = Boolean( opinion.castShadow );
	if ( opinion.receiveShadow !== undefined ) out.receiveShadow = Boolean( opinion.receiveShadow );
	if ( opinion.removed !== undefined ) out.removed = Boolean( opinion.removed );

	if ( opinion.material && typeof opinion.material === 'object' ) {

		const mat = {};
		if ( opinion.material.color !== undefined ) mat.color = _normalizeColorValue( opinion.material.color );
		if ( opinion.material.roughness !== undefined ) mat.roughness = opinion.material.roughness;
		if ( opinion.material.metalness !== undefined ) mat.metalness = opinion.material.metalness;
		if ( opinion.material.emissive !== undefined ) mat.emissive = _normalizeColorValue( opinion.material.emissive );
		if ( opinion.material.emissiveIntensity !== undefined ) mat.emissiveIntensity = opinion.material.emissiveIntensity;
		if ( opinion.material.opacity !== undefined ) mat.opacity = opinion.material.opacity;
		if ( opinion.material.transparent !== undefined ) mat.transparent = Boolean( opinion.material.transparent );
		out.material = mat;

	}

	if ( opinion.light && typeof opinion.light === 'object' ) {

		const light = {};
		if ( opinion.light.color !== undefined ) light.color = _normalizeColorValue( opinion.light.color );
		if ( opinion.light.intensity !== undefined ) light.intensity = opinion.light.intensity;
		if ( opinion.light.distance !== undefined ) light.distance = opinion.light.distance;
		if ( opinion.light.angle !== undefined ) light.angle = opinion.light.angle;
		if ( opinion.light.penumbra !== undefined ) light.penumbra = opinion.light.penumbra;
		if ( opinion.light.decay !== undefined ) light.decay = opinion.light.decay;
		if ( opinion.light.groundColor !== undefined ) light.groundColor = _normalizeColorValue( opinion.light.groundColor );
		out.light = light;

	}

	if ( opinion.userData && typeof opinion.userData === 'object' ) {

		out.userData = _clonePlain( opinion.userData );

	}

	return out;

}

function _mergeOpinions( base, patch ) {

	const out = base ? _clonePlain( base ) : {};
	const norm = _normalizeOpinion( patch );

	for ( const key of Object.keys( norm ) ) {

		if ( key === 'material' || key === 'light' || key === 'userData' ) {

			out[ key ] = Object.assign( {}, out[ key ] || {}, _clonePlain( norm[ key ] ) );

		} else {

			out[ key ] = _clonePlain( norm[ key ] );

		}

	}

	return out;

}

function _normalizeAddition( spec ) {

	if ( ! spec || typeof spec !== 'object' ) return {};

	const out = {};

	for ( const key of Object.keys( spec ) ) {

		if ( key === 'object' && spec.object && spec.object.isObject3D ) {

			out.object = spec.object;

		} else if ( key === 'position' || key === 'scale' ) {

			out[ key ] = _normalizeVec3( spec[ key ] );

		} else if ( key === 'rotation' ) {

			out[ key ] = _normalizeRotation( spec[ key ] );

		} else if ( key === 'quaternion' ) {

			out[ key ] = _normalizeQuaternion( spec[ key ] );

		} else if ( key === 'material' || key === 'light' ) {

			const norm = _normalizeOpinion( { [ key ]: spec[ key ] } );
			out[ key ] = norm[ key ];

		} else {

			out[ key ] = _clonePlain( spec[ key ] );

		}

	}

	return out;

}

function _serializeAddition( spec ) {

	const out = {};

	for ( const key of Object.keys( spec ) ) {

		if ( key === 'object' ) continue;
		out[ key ] = _clonePlain( spec[ key ] );

	}

	return out;

}

function _findObjectByPath( root, targetPath ) {

	if ( ! root || ! targetPath ) return null;

	if ( targetPath.indexOf( '/' ) === - 1 ) {

		if ( root.name === targetPath ) return root;
		return root.getObjectByName( targetPath ) || null;

	}

	const segments = targetPath.split( '/' ).filter( ( s ) => s.length > 0 );
	if ( segments.length === 0 ) return null;

	// Try walking directly from root (or matching root.name on segment 0)
	let startIndex = 0;
	let current = root;

	if ( root.name === segments[ 0 ] ) {

		startIndex = 1;

	} else {

		let direct = null;

		for ( let i = 0; i < root.children.length; i ++ ) {

			if ( root.children[ i ].name === segments[ 0 ] ) {

				direct = root.children[ i ];
				break;

			}

		}

		if ( direct ) {

			current = direct;
			startIndex = 1;

		} else {

			const anywhere = root.getObjectByName( segments[ 0 ] );
			if ( ! anywhere ) return null;
			current = anywhere;
			startIndex = 1;

		}

	}

	for ( let i = startIndex; i < segments.length; i ++ ) {

		const seg = segments[ i ];
		let next = null;

		for ( let j = 0; j < current.children.length; j ++ ) {

			if ( current.children[ j ].name === seg ) {

				next = current.children[ j ];
				break;

			}

		}

		if ( ! next ) return null;
		current = next;

	}

	return current;

}

function _snapshotMaterialProps( material ) {

	if ( ! material ) return null;

	const snap = {};

	if ( material.color && material.color.isColor ) snap.color = [ material.color.r, material.color.g, material.color.b ];
	if ( 'roughness' in material ) snap.roughness = material.roughness;
	if ( 'metalness' in material ) snap.metalness = material.metalness;
	if ( material.emissive && material.emissive.isColor ) snap.emissive = [ material.emissive.r, material.emissive.g, material.emissive.b ];
	if ( 'emissiveIntensity' in material ) snap.emissiveIntensity = material.emissiveIntensity;
	if ( 'opacity' in material ) snap.opacity = material.opacity;
	if ( 'transparent' in material ) snap.transparent = material.transparent;

	return snap;

}

function _restoreMaterialProps( material, snap ) {

	if ( ! material || ! snap ) return;

	if ( snap.color && material.color && material.color.isColor ) {

		material.color.setRGB( snap.color[ 0 ], snap.color[ 1 ], snap.color[ 2 ] );

	}

	if ( snap.roughness !== undefined && 'roughness' in material ) material.roughness = snap.roughness;
	if ( snap.metalness !== undefined && 'metalness' in material ) material.metalness = snap.metalness;

	if ( snap.emissive && material.emissive && material.emissive.isColor ) {

		material.emissive.setRGB( snap.emissive[ 0 ], snap.emissive[ 1 ], snap.emissive[ 2 ] );

	}

	if ( snap.emissiveIntensity !== undefined && 'emissiveIntensity' in material ) material.emissiveIntensity = snap.emissiveIntensity;
	if ( snap.opacity !== undefined && 'opacity' in material ) material.opacity = snap.opacity;

	if ( snap.transparent !== undefined && 'transparent' in material ) {

		const changed = material.transparent !== snap.transparent;
		material.transparent = snap.transparent;
		if ( changed ) material.needsUpdate = true;

	}

}

function _applyMaterialOpinion( material, matOpinion ) {

	if ( ! material || ! matOpinion ) return;

	if ( matOpinion.color !== undefined && material.color && material.color.isColor ) {

		_applyColorValue( material.color, matOpinion.color );

	}

	if ( matOpinion.roughness !== undefined && 'roughness' in material ) {

		material.roughness = matOpinion.roughness;

	}

	if ( matOpinion.metalness !== undefined && 'metalness' in material ) {

		material.metalness = matOpinion.metalness;

	}

	if ( matOpinion.emissive !== undefined && material.emissive && material.emissive.isColor ) {

		_applyColorValue( material.emissive, matOpinion.emissive );

	}

	if ( matOpinion.emissiveIntensity !== undefined && 'emissiveIntensity' in material ) {

		material.emissiveIntensity = matOpinion.emissiveIntensity;

	}

	if ( matOpinion.opacity !== undefined && 'opacity' in material ) {

		material.opacity = matOpinion.opacity;

		if ( matOpinion.transparent === undefined && matOpinion.opacity < 1 && ! material.transparent ) {

			material.transparent = true;
			material.needsUpdate = true;

		}

	}

	if ( matOpinion.transparent !== undefined && 'transparent' in material ) {

		const nextTransparent = Boolean( matOpinion.transparent );

		if ( material.transparent !== nextTransparent ) {

			material.transparent = nextTransparent;
			material.needsUpdate = true;

		}

	}

}

function _applyOpinionToObject( obj, opinion, clonedMaterials ) {

	if ( ! obj || ! opinion ) return;

	if ( opinion.position !== undefined ) {

		_vec3.set( opinion.position[ 0 ], opinion.position[ 1 ], opinion.position[ 2 ] );
		obj.position.copy( _vec3 );

	}

	if ( opinion.quaternion !== undefined ) {

		_quat.set( opinion.quaternion[ 0 ], opinion.quaternion[ 1 ], opinion.quaternion[ 2 ], opinion.quaternion[ 3 ] );
		obj.quaternion.copy( _quat );

	} else if ( opinion.rotation !== undefined ) {

		const order = opinion.rotation[ 3 ] || obj.rotation.order;
		_euler.set( opinion.rotation[ 0 ], opinion.rotation[ 1 ], opinion.rotation[ 2 ], order );
		obj.rotation.copy( _euler );

	}

	if ( opinion.scale !== undefined ) {

		obj.scale.set( opinion.scale[ 0 ], opinion.scale[ 1 ], opinion.scale[ 2 ] );

	}

	if ( opinion.visible !== undefined ) {

		obj.visible = Boolean( opinion.visible );

	}

	if ( opinion.castShadow !== undefined ) {

		obj.castShadow = Boolean( opinion.castShadow );

	}

	if ( opinion.receiveShadow !== undefined ) {

		obj.receiveShadow = Boolean( opinion.receiveShadow );

	}

	if ( opinion.material && obj.material ) {

		if ( Array.isArray( obj.material ) ) {

			const nextMats = obj.material.map( ( m ) => {

				const cloned = m.clone();
				if ( clonedMaterials ) clonedMaterials.push( cloned );
				_applyMaterialOpinion( cloned, opinion.material );
				return cloned;

			} );

			obj.material = nextMats;

		} else {

			const cloned = obj.material.clone();
			if ( clonedMaterials ) clonedMaterials.push( cloned );
			_applyMaterialOpinion( cloned, opinion.material );
			obj.material = cloned;

		}

	}

	if ( opinion.light && obj.isLight ) {

		const l = opinion.light;

		if ( l.color !== undefined && obj.color && obj.color.isColor ) {

			_applyColorValue( obj.color, l.color );

		}

		if ( l.intensity !== undefined ) obj.intensity = l.intensity;
		if ( l.distance !== undefined && 'distance' in obj ) obj.distance = l.distance;
		if ( l.angle !== undefined && 'angle' in obj ) obj.angle = l.angle;
		if ( l.penumbra !== undefined && 'penumbra' in obj ) obj.penumbra = l.penumbra;
		if ( l.decay !== undefined && 'decay' in obj ) obj.decay = l.decay;

		if ( l.groundColor !== undefined && obj.groundColor && obj.groundColor.isColor ) {

			_applyColorValue( obj.groundColor, l.groundColor );

		}

	}

	if ( opinion.userData && typeof opinion.userData === 'object' ) {

		obj.userData = Object.assign( {}, obj.userData, _clonePlain( opinion.userData ) );

	}

}

function _resolveAdditionObject( addition, scene, assetResolver ) {

	if ( addition.object && addition.object.isObject3D ) {

		return addition.object;

	}

	if ( typeof assetResolver === 'function' ) {

		return assetResolver( addition, scene ) || null;

	}

	if ( assetResolver && typeof assetResolver === 'object' ) {

		const key = addition.asset !== undefined ? addition.asset : ( addition.type !== undefined ? addition.type : ( addition.name || addition.id ) );
		const entry = assetResolver instanceof Map ? assetResolver.get( key ) : assetResolver[ key ];

		if ( typeof entry === 'function' ) return entry( addition, scene ) || null;
		if ( entry && entry.isObject3D ) return entry.clone( true );

	}

	return null;

}

/**
 * A single non-destructive scene layer holding sparse object overrides, object additions,
 * and named USD-style variant sets.
 */
class SceneLayer {

	/**
	 * Constructs a new `SceneLayer`.
	 *
	 * @param {string} [name='layer'] - Human-readable layer identifier.
	 * @param {Object} [options={}] - Initial layer configuration.
	 * @param {boolean} [options.active=true] - Whether this layer participates in composition.
	 * @param {Object} [options.overrides] - Map of object name/path to sparse override opinions.
	 * @param {Array<Object>} [options.additions] - List of object addition specs.
	 * @param {Object} [options.variants] - Map of variantSetName -> { variantName -> { overrides, additions } }.
	 * @param {Object} [options.selectedVariants] - Map of variantSetName -> selectedVariantName.
	 */
	constructor( name = 'layer', options = {} ) {

		/**
		 * Layer name.
		 *
		 * @type {string}
		 */
		this.name = String( name );

		/**
		 * Whether this layer is active during composition.
		 *
		 * @type {boolean}
		 */
		this.active = options.active !== undefined ? Boolean( options.active ) : true;

		/**
		 * Map of object name or slash-separated path to sparse override opinions.
		 *
		 * @type {Object<string, Object>}
		 */
		this.overrides = {};

		/**
		 * List of object addition descriptors.
		 *
		 * @type {Array<Object>}
		 */
		this.additions = [];

		/**
		 * Named variant sets: `{ [variantSet]: { [variantName]: { overrides, additions } } }`.
		 *
		 * @type {Object<string, Object<string, Object>>}
		 */
		this.variants = {};

		/**
		 * Currently selected variant name per variant set.
		 *
		 * @type {Object<string, string>}
		 */
		this.selectedVariants = {};

		if ( options.overrides && typeof options.overrides === 'object' ) {

			for ( const target of Object.keys( options.overrides ) ) {

				this.setOverride( target, options.overrides[ target ] );

			}

		}

		if ( Array.isArray( options.additions ) ) {

			for ( let i = 0; i < options.additions.length; i ++ ) {

				this.addObject( options.additions[ i ] );

			}

		}

		if ( options.variants && typeof options.variants === 'object' ) {

			for ( const setName of Object.keys( options.variants ) ) {

				const setDef = options.variants[ setName ];
				if ( ! setDef || typeof setDef !== 'object' ) continue;

				for ( const variantName of Object.keys( setDef ) ) {

					this.defineVariant( setName, variantName, setDef[ variantName ] );

				}

			}

		}

		if ( options.selectedVariants && typeof options.selectedVariants === 'object' ) {

			for ( const setName of Object.keys( options.selectedVariants ) ) {

				this.selectVariant( setName, options.selectedVariants[ setName ] );

			}

		}

	}

	/**
	 * Merges a sparse override opinion for the named target object or path.
	 *
	 * @param {string} target - Object name or slash-delimited hierarchy path.
	 * @param {Object} opinion - Sparse property overrides.
	 * @return {SceneLayer} This layer for chaining.
	 */
	setOverride( target, opinion ) {

		this.overrides[ target ] = _mergeOpinions( this.overrides[ target ], opinion );
		return this;

	}

	/**
	 * Returns the override opinion for a target, or `null` if none exists.
	 *
	 * @param {string} target - Object name or path.
	 * @return {Object|null} The override opinion or `null`.
	 */
	getOverride( target ) {

		return this.overrides[ target ] || null;

	}

	/**
	 * Deletes an override entry from this layer.
	 *
	 * @param {string} target - Object name or path.
	 * @return {boolean} `true` if an entry was removed.
	 */
	removeOverride( target ) {

		if ( Object.prototype.hasOwnProperty.call( this.overrides, target ) ) {

			delete this.overrides[ target ];
			return true;

		}

		return false;

	}

	/**
	 * Appends an object addition specification to this layer.
	 *
	 * @param {Object} addition - Addition descriptor (`name`, `asset`, `parent`, transforms, etc.).
	 * @return {SceneLayer} This layer for chaining.
	 */
	addObject( addition ) {

		this.additions.push( _normalizeAddition( addition ) );
		return this;

	}

	/**
	 * Removes an addition by `id` or `name`.
	 *
	 * @param {string} nameOrId - Addition identifier or name.
	 * @return {boolean} `true` if an addition was removed.
	 */
	removeAddition( nameOrId ) {

		const idx = this.additions.findIndex( ( a ) => a.id === nameOrId || a.name === nameOrId );

		if ( idx !== - 1 ) {

			this.additions.splice( idx, 1 );
			return true;

		}

		return false;

	}

	/**
	 * Defines a named variant within a variant set on this layer.
	 *
	 * @param {string} variantSet - Name of the variant set (e.g. `'timeOfDay'`).
	 * @param {string} variantName - Name of the variant option (e.g. `'dusk'`).
	 * @param {Object|SceneLayer} payload - Variant opinions (`{ overrides, additions }` or `SceneLayer`).
	 * @return {SceneLayer} This layer for chaining.
	 */
	defineVariant( variantSet, variantName, payload ) {

		if ( ! this.variants[ variantSet ] ) {

			this.variants[ variantSet ] = {};

		}

		const normalizedOverrides = {};
		const srcOverrides = payload && payload.overrides ? payload.overrides : {};

		for ( const target of Object.keys( srcOverrides ) ) {

			normalizedOverrides[ target ] = _normalizeOpinion( srcOverrides[ target ] );

		}

		const srcAdditions = payload && Array.isArray( payload.additions ) ? payload.additions : [];
		const normalizedAdditions = srcAdditions.map( ( a ) => _normalizeAddition( a ) );

		this.variants[ variantSet ][ variantName ] = {
			overrides: normalizedOverrides,
			additions: normalizedAdditions
		};

		return this;

	}

	/**
	 * Selects (or clears when `null`/`undefined`) the active variant for a variant set.
	 *
	 * @param {string} variantSet - Variant set name.
	 * @param {string|null|undefined} variantName - Variant option name, or `null` to clear.
	 * @return {SceneLayer} This layer for chaining.
	 */
	selectVariant( variantSet, variantName ) {

		if ( variantName === null || variantName === undefined ) {

			delete this.selectedVariants[ variantSet ];

		} else {

			this.selectedVariants[ variantSet ] = String( variantName );

		}

		return this;

	}

	/**
	 * Returns a deep clone of this `SceneLayer`.
	 *
	 * @return {SceneLayer} Cloned layer.
	 */
	clone() {

		return SceneLayer.fromJSON( this.toJSON() );

	}

	/**
	 * Serializes this layer into a plain JSON-compatible object.
	 *
	 * @return {Object} Serialized layer data.
	 */
	toJSON() {

		const variantsOut = {};

		for ( const setName of Object.keys( this.variants ) ) {

			variantsOut[ setName ] = {};

			for ( const variantName of Object.keys( this.variants[ setName ] ) ) {

				const v = this.variants[ setName ][ variantName ];
				variantsOut[ setName ][ variantName ] = {
					overrides: _clonePlain( v.overrides || {} ),
					additions: ( v.additions || [] ).map( ( a ) => _serializeAddition( a ) )
				};

			}

		}

		return {
			name: this.name,
			active: this.active,
			overrides: _clonePlain( this.overrides ),
			additions: this.additions.map( ( a ) => _serializeAddition( a ) ),
			variants: variantsOut,
			selectedVariants: Object.assign( {}, this.selectedVariants )
		};

	}

	/**
	 * Deserializes a `SceneLayer` from a plain object or JSON string.
	 *
	 * @param {Object|string} json - Serialized layer object or JSON string.
	 * @return {SceneLayer} Reconstructed `SceneLayer`.
	 */
	static fromJSON( json ) {

		const data = typeof json === 'string' ? JSON.parse( json ) : json;

		return new SceneLayer( data.name || 'layer', {
			active: data.active,
			overrides: data.overrides,
			additions: data.additions,
			variants: data.variants,
			selectedVariants: data.selectedVariants
		} );

	}

}

/**
 * Ordered stack of `SceneLayer`s that composes active layers and variant selections into
 * a resolved scene state, applies overrides non-destructively to a Three.js scene, and
 * reverts cleanly to a captured baseline.
 *
 * Strength order: later layers in `this.layers` override earlier layers.
 */
class SceneLayerStack {

	/**
	 * Constructs a new `SceneLayerStack`.
	 *
	 * @param {Array<SceneLayer|Object>} [layers=[]] - Optional initial layers in weak-to-strong order.
	 */
	constructor( layers = [] ) {

		/**
		 * Ordered layers from weakest (index 0) to strongest (last index).
		 *
		 * @type {Array<SceneLayer>}
		 */
		this.layers = [];

		/**
		 * Stack-level variant selections (`variantSet -> variantName`).
		 *
		 * @type {Object<string, string>}
		 */
		this.selectedVariants = {};

		/**
		 * Baseline snapshots per scene (`WeakMap<Object3D, Map<string, Object>>`).
		 *
		 * @private
		 * @type {WeakMap<Object, Map<string, Object>>}
		 */
		this._baselines = new WeakMap();

		/**
		 * Active applied-change records per scene for exact reversal.
		 *
		 * @private
		 * @type {WeakMap<Object, Object>}
		 */
		this._applied = new WeakMap();

		for ( let i = 0; i < layers.length; i ++ ) {

			this.addLayer( layers[ i ] );

		}

	}

	/**
	 * Adds a `SceneLayer` (or plain layer descriptor) to the stack.
	 *
	 * @param {SceneLayer|Object} layer - Layer instance or plain descriptor.
	 * @param {number} [index] - Optional insertion index (defaults to top/strongest).
	 * @return {SceneLayer} The added `SceneLayer`.
	 */
	addLayer( layer, index ) {

		const instance = layer instanceof SceneLayer ? layer : SceneLayer.fromJSON( layer );

		if ( typeof index === 'number' && index >= 0 && index <= this.layers.length ) {

			this.layers.splice( index, 0, instance );

		} else {

			this.layers.push( instance );

		}

		return instance;

	}

	/**
	 * Removes a layer from the stack by name or reference.
	 *
	 * @param {string|SceneLayer} nameOrLayer - Layer name or instance.
	 * @return {SceneLayer|null} The removed layer, or `null` if not found.
	 */
	removeLayer( nameOrLayer ) {

		const idx = typeof nameOrLayer === 'string'
			? this.layers.findIndex( ( l ) => l.name === nameOrLayer )
			: this.layers.indexOf( nameOrLayer );

		if ( idx === - 1 ) return null;

		return this.layers.splice( idx, 1 )[ 0 ];

	}

	/**
	 * Looks up a layer in the stack by name.
	 *
	 * @param {string} name - Layer name.
	 * @return {SceneLayer|null} The matching layer or `null`.
	 */
	getLayer( name ) {

		for ( let i = 0; i < this.layers.length; i ++ ) {

			if ( this.layers[ i ].name === name ) return this.layers[ i ];

		}

		return null;

	}

	/**
	 * Enables or disables a named layer in the stack.
	 *
	 * @param {string} name - Layer name.
	 * @param {boolean} active - New active state.
	 * @return {boolean} `true` if the layer was found and updated.
	 */
	setLayerActive( name, active ) {

		const layer = this.getLayer( name );
		if ( ! layer ) return false;

		layer.active = Boolean( active );
		return true;

	}

	/**
	 * Selects a variant for a variant set across the stack (or on a specific named layer).
	 *
	 * @param {string} variantSet - Variant set name.
	 * @param {string|null|undefined} variantName - Variant option name, or `null` to clear.
	 * @param {string} [layerName] - Optional specific layer name to target.
	 * @return {SceneLayerStack} This stack for chaining.
	 */
	setVariant( variantSet, variantName, layerName ) {

		if ( layerName !== undefined ) {

			const layer = this.getLayer( layerName );
			if ( layer ) layer.selectVariant( variantSet, variantName );
			return this;

		}

		if ( variantName === null || variantName === undefined ) {

			delete this.selectedVariants[ variantSet ];

		} else {

			this.selectedVariants[ variantSet ] = String( variantName );

		}

		for ( let i = 0; i < this.layers.length; i ++ ) {

			if ( this.layers[ i ].variants[ variantSet ] ) {

				this.layers[ i ].selectVariant( variantSet, variantName );

			}

		}

		return this;

	}

	/**
	 * Composes all active layers and their active variants in weak-to-strong order.
	 *
	 * @return {{ overrides: Object<string, Object>, additions: Array<Object>, activeLayers: Array<string>, selectedVariants: Object<string, string> }} Composed scene opinions.
	 */
	compose() {

		const overrides = {};
		const additionsMap = new Map();
		const additionsOrder = [];
		const activeLayers = [];
		const resolvedVariants = Object.assign( {}, this.selectedVariants );

		const accumulateAdditions = ( list ) => {

			for ( let i = 0; i < list.length; i ++ ) {

				const spec = _normalizeAddition( list[ i ] );
				const key = spec.id !== undefined ? spec.id : ( spec.name !== undefined ? spec.name : `__anon_${ additionsOrder.length }` );

				if ( ! additionsMap.has( key ) ) {

					additionsOrder.push( key );
					additionsMap.set( key, spec );

				} else {

					const prev = additionsMap.get( key );
					const merged = Object.assign( {}, prev, spec );

					if ( prev.material || spec.material ) {

						merged.material = Object.assign( {}, prev.material || {}, spec.material || {} );

					}

					if ( prev.light || spec.light ) {

						merged.light = Object.assign( {}, prev.light || {}, spec.light || {} );

					}

					if ( prev.userData || spec.userData ) {

						merged.userData = Object.assign( {}, prev.userData || {}, spec.userData || {} );

					}

					additionsMap.set( key, merged );

				}

			}

		};

		const accumulateOverrides = ( srcOverrides ) => {

			for ( const target of Object.keys( srcOverrides ) ) {

				overrides[ target ] = _mergeOpinions( overrides[ target ], srcOverrides[ target ] );

			}

		};

		for ( let i = 0; i < this.layers.length; i ++ ) {

			const layer = this.layers[ i ];
			if ( ! layer.active ) continue;

			activeLayers.push( layer.name );

			// 1. Layer base opinions
			accumulateOverrides( layer.overrides );
			accumulateAdditions( layer.additions );

			// 2. Selected variants on this layer
			for ( const setName of Object.keys( layer.variants ) ) {

				const variantChoice = Object.prototype.hasOwnProperty.call( layer.selectedVariants, setName )
					? layer.selectedVariants[ setName ]
					: this.selectedVariants[ setName ];

				if ( ! variantChoice ) continue;

				const variantDef = layer.variants[ setName ][ variantChoice ];
				if ( ! variantDef ) continue;

				resolvedVariants[ setName ] = variantChoice;

				if ( variantDef.overrides ) accumulateOverrides( variantDef.overrides );
				if ( variantDef.additions ) accumulateAdditions( variantDef.additions );

			}

		}

		const additions = additionsOrder.map( ( key ) => additionsMap.get( key ) );

		return {
			overrides,
			additions,
			activeLayers,
			selectedVariants: resolvedVariants
		};

	}

	/**
	 * Captures a baseline snapshot of every object currently in `scene` so subsequent
	 * `applyTo` calls can be cleanly reversed by `revert( scene )`.
	 *
	 * @param {Object} scene - Three.js `Scene` or root `Object3D`.
	 * @return {Map<string, Object>} Map of captured object baselines keyed by `uuid`.
	 */
	captureBaseline( scene ) {

		const snapshot = new Map();

		scene.traverse( ( obj ) => {

			const entry = {
				object: obj,
				parent: obj.parent,
				childIndex: obj.parent ? obj.parent.children.indexOf( obj ) : - 1,
				position: [ obj.position.x, obj.position.y, obj.position.z ],
				rotation: [ obj.rotation.x, obj.rotation.y, obj.rotation.z, obj.rotation.order ],
				scale: [ obj.scale.x, obj.scale.y, obj.scale.z ],
				visible: obj.visible,
				castShadow: obj.castShadow,
				receiveShadow: obj.receiveShadow,
				userData: _clonePlain( obj.userData ),
				material: null,
				materialProps: null,
				light: null
			};

			if ( obj.material ) {

				entry.material = Array.isArray( obj.material ) ? obj.material.slice() : obj.material;
				entry.materialProps = Array.isArray( obj.material )
					? obj.material.map( ( m ) => _snapshotMaterialProps( m ) )
					: _snapshotMaterialProps( obj.material );

			}

			if ( obj.isLight ) {

				const lSnap = {
					color: obj.color && obj.color.isColor ? [ obj.color.r, obj.color.g, obj.color.b ] : null,
					intensity: obj.intensity
				};

				if ( 'distance' in obj ) lSnap.distance = obj.distance;
				if ( 'angle' in obj ) lSnap.angle = obj.angle;
				if ( 'penumbra' in obj ) lSnap.penumbra = obj.penumbra;
				if ( 'decay' in obj ) lSnap.decay = obj.decay;

				if ( obj.groundColor && obj.groundColor.isColor ) {

					lSnap.groundColor = [ obj.groundColor.r, obj.groundColor.g, obj.groundColor.b ];

				}

				entry.light = lSnap;

			}

			snapshot.set( obj.uuid, entry );

		} );

		this._baselines.set( scene, snapshot );
		this._applied.delete( scene );

		return snapshot;

	}

	/**
	 * Applies the composed layer stack non-destructively to `scene`.
	 * Automatically captures a baseline on the first application and reverts any prior
	 * application before re-applying so toggling layers or variants stays exact.
	 *
	 * @param {Object} scene - Three.js `Scene` or root `Object3D`.
	 * @param {Function|Object|Map} [assetResolver] - Resolver creating `Object3D`s for layer additions.
	 * @return {{ appliedOverrides: number, appliedAdditions: number, removedObjects: Array<string>, missingTargets: Array<string> }} Application summary.
	 */
	applyTo( scene, assetResolver ) {

		if ( ! this._baselines.has( scene ) ) {

			this.captureBaseline( scene );

		} else if ( this._applied.has( scene ) ) {

			this.revert( scene );

		}

		const composed = this.compose();
		const appliedRecord = {
			addedObjects: [],
			removedRecords: [],
			clonedMaterials: []
		};

		let appliedAdditions = 0;
		let appliedOverrides = 0;
		const removedObjects = [];
		const missingTargets = [];
		const addedSet = new Set();

		// Pass 1: Instantiate and attach additions
		for ( let i = 0; i < composed.additions.length; i ++ ) {

			const spec = composed.additions[ i ];
			const obj = _resolveAdditionObject( spec, scene, assetResolver );
			if ( ! obj ) continue;

			if ( spec.name ) obj.name = spec.name;
			else if ( spec.id && ! obj.name ) obj.name = spec.id;

			const parent = ( spec.parent ? _findObjectByPath( scene, spec.parent ) : null ) || scene;
			parent.add( obj );

			_applyOpinionToObject( obj, _normalizeOpinion( spec ), appliedRecord.clonedMaterials );

			appliedRecord.addedObjects.push( { object: obj, parent } );
			addedSet.add( obj );
			appliedAdditions ++;

		}

		// Pass 2A: Apply non-removal overrides (so child overrides succeed even if an ancestor is removed)
		const pendingRemovals = [];

		for ( const targetPath of Object.keys( composed.overrides ) ) {

			const opinion = composed.overrides[ targetPath ];
			const obj = _findObjectByPath( scene, targetPath );

			if ( ! obj ) {

				missingTargets.push( targetPath );
				continue;

			}

			_applyOpinionToObject( obj, opinion, appliedRecord.clonedMaterials );
			appliedOverrides ++;

			if ( opinion.removed === true ) {

				pendingRemovals.push( { targetPath, object: obj } );

			}

		}

		// Pass 2B: Detach non-destructively removed objects
		for ( let i = 0; i < pendingRemovals.length; i ++ ) {

			const { targetPath, object } = pendingRemovals[ i ];

			if ( object.parent ) {

				if ( ! addedSet.has( object ) ) {

					appliedRecord.removedRecords.push( {
						object,
						parent: object.parent,
						index: object.parent.children.indexOf( object )
					} );

				}

				object.parent.remove( object );
				removedObjects.push( targetPath );

			}

		}

		scene.updateMatrixWorld( true );
		this._applied.set( scene, appliedRecord );

		return {
			appliedOverrides,
			appliedAdditions,
			removedObjects,
			missingTargets
		};

	}

	/**
	 * Reverts `scene` back to its captured baseline, removing added objects, re-attaching
	 * removed objects in their original positions, and restoring all properties and materials.
	 *
	 * @param {Object} scene - Three.js `Scene` or root `Object3D`.
	 * @return {boolean} `true` if a baseline existed and was restored.
	 */
	revert( scene ) {

		const baseline = this._baselines.get( scene );
		if ( ! baseline ) return false;

		const appliedRecord = this._applied.get( scene );

		if ( appliedRecord ) {

			// Remove all layer-added objects
			for ( let i = appliedRecord.addedObjects.length - 1; i >= 0; i -- ) {

				const { object } = appliedRecord.addedObjects[ i ];
				if ( object.parent ) object.parent.remove( object );

			}

			// Re-attach removed objects in reverse order, preserving original sibling index
			for ( let i = appliedRecord.removedRecords.length - 1; i >= 0; i -- ) {

				const { object, parent, index } = appliedRecord.removedRecords[ i ];

				if ( parent && object.parent !== parent ) {

					parent.add( object );

					if ( index >= 0 && index < parent.children.length - 1 ) {

						const currentIdx = parent.children.indexOf( object );

						if ( currentIdx !== - 1 ) {

							parent.children.splice( currentIdx, 1 );
							parent.children.splice( index, 0, object );

						}

					}

				}

			}

			// Dispose temporary cloned override materials
			for ( let i = 0; i < appliedRecord.clonedMaterials.length; i ++ ) {

				const mat = appliedRecord.clonedMaterials[ i ];
				if ( mat && typeof mat.dispose === 'function' ) mat.dispose();

			}

		}

		// Restore every captured baseline property
		for ( const entry of baseline.values() ) {

			const obj = entry.object;

			obj.position.set( entry.position[ 0 ], entry.position[ 1 ], entry.position[ 2 ] );
			obj.rotation.set( entry.rotation[ 0 ], entry.rotation[ 1 ], entry.rotation[ 2 ], entry.rotation[ 3 ] );
			obj.scale.set( entry.scale[ 0 ], entry.scale[ 1 ], entry.scale[ 2 ] );
			obj.visible = entry.visible;
			obj.castShadow = entry.castShadow;
			obj.receiveShadow = entry.receiveShadow;
			obj.userData = _clonePlain( entry.userData );

			if ( entry.material ) {

				if ( Array.isArray( entry.material ) ) {

					obj.material = entry.material.slice();

					for ( let i = 0; i < obj.material.length; i ++ ) {

						_restoreMaterialProps( obj.material[ i ], entry.materialProps[ i ] );

					}

				} else {

					obj.material = entry.material;
					_restoreMaterialProps( obj.material, entry.materialProps );

				}

			}

			if ( entry.light && obj.isLight ) {

				const lSnap = entry.light;

				if ( lSnap.color && obj.color && obj.color.isColor ) {

					obj.color.setRGB( lSnap.color[ 0 ], lSnap.color[ 1 ], lSnap.color[ 2 ] );

				}

				obj.intensity = lSnap.intensity;
				if ( lSnap.distance !== undefined && 'distance' in obj ) obj.distance = lSnap.distance;
				if ( lSnap.angle !== undefined && 'angle' in obj ) obj.angle = lSnap.angle;
				if ( lSnap.penumbra !== undefined && 'penumbra' in obj ) obj.penumbra = lSnap.penumbra;
				if ( lSnap.decay !== undefined && 'decay' in obj ) obj.decay = lSnap.decay;

				if ( lSnap.groundColor && obj.groundColor && obj.groundColor.isColor ) {

					obj.groundColor.setRGB( lSnap.groundColor[ 0 ], lSnap.groundColor[ 1 ], lSnap.groundColor[ 2 ] );

				}

			}

		}

		this._applied.delete( scene );
		scene.updateMatrixWorld( true );

		return true;

	}

	/**
	 * Serializes the entire layer stack and stack-level variant selections to JSON.
	 *
	 * @return {{ layers: Array<Object>, selectedVariants: Object<string, string> }} Plain JSON object.
	 */
	toJSON() {

		return {
			layers: this.layers.map( ( layer ) => layer.toJSON() ),
			selectedVariants: Object.assign( {}, this.selectedVariants )
		};

	}

	/**
	 * Reconstructs a `SceneLayerStack` from a plain object or JSON string.
	 *
	 * @param {Object|string} json - Serialized stack object or JSON string.
	 * @return {SceneLayerStack} Reconstructed `SceneLayerStack`.
	 */
	static fromJSON( json ) {

		const data = typeof json === 'string' ? JSON.parse( json ) : json;
		const stack = new SceneLayerStack();

		if ( Array.isArray( data.layers ) ) {

			for ( let i = 0; i < data.layers.length; i ++ ) {

				stack.addLayer( SceneLayer.fromJSON( data.layers[ i ] ) );

			}

		}

		if ( data.selectedVariants && typeof data.selectedVariants === 'object' ) {

			stack.selectedVariants = Object.assign( {}, data.selectedVariants );

		}

		return stack;

	}

}

export { SceneLayer, SceneLayerStack };
