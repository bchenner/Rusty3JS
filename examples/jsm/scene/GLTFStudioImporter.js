/**
 * One-call studio importer and calibration pipeline for Blender, Mixamo, VRM,
 * ReadyPlayerMe, and general glTF assets (`{ scene, animations, cameras, asset }`
 * or raw `Object3D` hierarchies).
 *
 * Runs pure JavaScript with zero Node-only or WebGPU-only dependencies so it works
 * identically across Node.js headless pipelines, WebGL, and WebGPU runtimes.
 *
 * @module GLTFStudioImporter
 */

import {
	Box3,
	Matrix4,
	Vector3
} from 'three';

import {
	inspectAsset,
	prepareAssetForStudio
} from './AssetInspector.js';

import {
	detectHumanoidBoneMap,
	retargetClip,
	createHumanoidBoneMasks
} from '../animation/RigRetargeter.js';

import { FacialRig } from '../animation/FacialRig.js';

// Module-scoped scratch objects to avoid per-call allocations
const _mParentInv = /*@__PURE__*/ new Matrix4();
const _vWorldDelta = /*@__PURE__*/ new Vector3();
const _vLocalDelta = /*@__PURE__*/ new Vector3();
const _vCenter = /*@__PURE__*/ new Vector3();
const _vOrigin = /*@__PURE__*/ new Vector3();

const _REFLECTIVE_EXEMPT_RE = /\b(glass|glasses|eyeglass|eyeglasses|sunglass|sunglasses|mirror|mirrors|chrome|chromium|crystal|windshield|lens|visor)\b/;

const _ROLE_RULES_PRIMARY = [
	{ role: 'emissive', re: /\b(emissive|emission|neon|glow|glowing|led|bulb|hologram|laser|luminaire)\b/ },
	{ role: 'glass', re: /\b(glass|glasses|eyeglass|eyeglasses|sunglass|sunglasses|window|windshield|crystal|visor|glazing|acrylic|plexiglass|lens|cornea)\b/ },
	{ role: 'hair', re: /\b(hair|hairs|fur|beard|mustache|moustache|eyebrow|eyebrows|brow|brows|eyelash|eyelashes|lash|lashes|ponytail|braid|braids|bangs|wig|scalp)\b/ },
	{ role: 'skin', re: /\b(skin|flesh|epidermis|dermal)\b/ },
	{ role: 'metal', re: /\b(metal|metallic|steel|iron|gold|silver|copper|brass|bronze|chrome|chromium|aluminum|aluminium|titanium|nickel|alloy|tin|pewter|wire|chain|bolt|screw|buckle|zipper|armor|armour|blade|sword)\b/ },
	{ role: 'wood', re: /\b(wood|wooden|oak|walnut|pine|birch|cedar|maple|mahogany|teak|bamboo|timber|plank|planks|lumber|plywood|bark|log|logs|parquet|hardwood)\b/ },
	{ role: 'fabric', re: /\b(fabric|cloth|clothing|textile|cotton|wool|denim|silk|linen|velvet|satin|canvas|felt|nylon|polyester|fleece|knit|jersey|tweed|leather|suede|shirt|tshirt|jacket|coat|hoodie|sweater|pants|trouser|trousers|jeans|shorts|skirt|dress|suit|vest|cape|cloak|scarf|tie|glove|gloves|sock|socks|hat|cap|beanie|outfit|garment|curtain|rug|carpet|upholstery|cushion|pillow|bedsheet|blanket)\b/ },
	{ role: 'concrete', re: /\b(concrete|cement|stone|brick|bricks|asphalt|plaster|stucco|mortar|marble|granite|slate|limestone|sandstone|masonry|cobble|cobblestone|pavement|sidewalk|rock|boulder|terrazzo)\b/ }
];

const _ROLE_RULES_SECONDARY = [
	{ role: 'skin', re: /\b(face|head|body|torso|hand|hands|arm|arms|leg|legs|neck|ear|ears|nose|lip|lips|cheek|cheeks|eyelid|eyelids|finger|fingers)\b/ },
	{ role: 'glass', re: /\b(mirror|mirrors)\b/ }
];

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
 * Deeply frozen catalog of studio calibration profiles for imported glTF assets.
 *
 * - `CHARACTER_HERO`: Humanoid hero characters scaled to `1.75m`, grounded at `y = 0`,
 *   centered on X/Z, curvature-baked, with automatic rig detection and `FacialRig` setup.
 * - `PROP_STUDIO`: General studio props preserving authored scale, grounded and centered,
 *   curvature-baked, with firefly-safe roughness clamping.
 * - `ENVIRONMENT_SET`: Architectural/environment sets preserving authored world placement
 *   (`centerXZ: false`), grounded to `y = 0`, skipping curvature bake for large meshes.
 * - `PRODUCT_PACKSHOT`: Tabletop hero packshot products scaled to `0.50m` with glossy-friendly
 *   roughness floor (`0.06`).
 *
 * @constant
 * @type {Readonly<Object<string, Readonly<Object>>>}
 */
const STUDIO_IMPORT_PROFILES = /*@__PURE__*/ _deepFreeze( {
	CHARACTER_HERO: {
		targetHeight: 1.75,
		groundToY: 0,
		centerXZ: true,
		minRoughness: 0.14,
		enableCurvature: true,
		detectRig: true,
		buildFacialRig: true,
		castShadow: true,
		receiveShadow: true
	},
	PROP_STUDIO: {
		targetHeight: null,
		groundToY: 0,
		centerXZ: true,
		minRoughness: 0.12,
		enableCurvature: true,
		detectRig: false,
		buildFacialRig: false,
		castShadow: true,
		receiveShadow: true
	},
	ENVIRONMENT_SET: {
		targetHeight: null,
		groundToY: 0,
		centerXZ: false,
		minRoughness: 0.18,
		enableCurvature: false,
		detectRig: false,
		buildFacialRig: false,
		castShadow: true,
		receiveShadow: true
	},
	PRODUCT_PACKSHOT: {
		targetHeight: 0.50,
		groundToY: 0,
		centerXZ: true,
		minRoughness: 0.06,
		enableCurvature: true,
		detectRig: false,
		buildFacialRig: false,
		castShadow: true,
		receiveShadow: true
	}
} );

/**
 * Unwraps a `GLTFLoader` result (`{ scene }`), Rusty3JS rig handle (`{ root }`),
 * or raw Three.js `Object3D`.
 *
 * @private
 * @param {Object3D|Object} gltfOrObject - Input glTF result or `Object3D`.
 * @return {Object3D} Resolved root `Object3D`.
 */
function _resolveRootObject( gltfOrObject ) {

	if ( gltfOrObject ) {

		if ( gltfOrObject.isObject3D === true ) return gltfOrObject;
		if ( gltfOrObject.scene && gltfOrObject.scene.isObject3D === true ) return gltfOrObject.scene;
		if ( gltfOrObject.root && gltfOrObject.root.isObject3D === true ) return gltfOrObject.root;

	}

	throw new TypeError( 'GLTFStudioImporter: Expected a Three.js Object3D or glTF result containing a .scene Object3D.' );

}

/**
 * Invokes `callback` for a single material or every non-null element of a material array.
 *
 * @private
 * @param {Material|Array<Material>|null|undefined} materialOrArray - Material slot.
 * @param {Function} callback - Visitor callback.
 */
function _forEachMaterial( materialOrArray, callback ) {

	if ( ! materialOrArray ) return;

	if ( Array.isArray( materialOrArray ) ) {

		for ( let i = 0; i < materialOrArray.length; i ++ ) {

			if ( materialOrArray[ i ] ) callback( materialOrArray[ i ] );

		}

	} else {

		callback( materialOrArray );

	}

}

/**
 * Collects all `Texture` instances referenced on a material's enumerable properties.
 *
 * @private
 * @param {Material} material - Source material.
 * @param {Set<Texture>} outTextures - Destination set.
 */
function _collectMaterialTextures( material, outTextures ) {

	const keys = Object.keys( material );

	for ( let i = 0; i < keys.length; i ++ ) {

		const value = material[ keys[ i ] ];

		if ( value && value.isTexture === true ) {

			outTextures.add( value );

		}

	}

}

/**
 * Splits CamelCase, digits, and punctuation into space-delimited lowercase tokens.
 *
 * @private
 * @param {string} raw - Mesh or material name.
 * @return {string} Normalized token string.
 */
function _tokenizeName( raw ) {

	if ( ! raw ) return '';

	return String( raw )
		.replace( /([a-z0-9])([A-Z])/g, '$1 $2' )
		.replace( /([A-Z]+)([A-Z][a-z])/g, '$1 $2' )
		.replace( /([a-zA-Z])(\d)/g, '$1 $2' )
		.replace( /(\d)([a-zA-Z])/g, '$1 $2' )
		.replace( /[^a-zA-Z0-9]+/g, ' ' )
		.toLowerCase()
		.trim();

}

/**
 * Checks whether a material (or any mesh referencing it) represents intentional mirror-smooth
 * glass, mirror, or chrome that should bypass roughness floor clamping.
 *
 * @private
 * @param {Material} material - Target material.
 * @param {Array<string>} meshNames - Names of meshes referencing the material.
 * @return {boolean} True when the material should keep mirror-like roughness.
 */
function _isReflectiveExempt( material, meshNames ) {

	if ( typeof material.transmission === 'number' && Number.isFinite( material.transmission ) && material.transmission > 0.5 ) {

		return true;

	}

	const matTokens = _tokenizeName( material.name );

	if ( matTokens && _REFLECTIVE_EXEMPT_RE.test( matTokens ) ) {

		return true;

	}

	for ( let i = 0; i < meshNames.length; i ++ ) {

		const meshTokens = _tokenizeName( meshNames[ i ] );

		if ( meshTokens && _REFLECTIVE_EXEMPT_RE.test( meshTokens ) ) {

			return true;

		}

	}

	return false;

}

/**
 * Infers a canonical Rusty3JS `userData.role` tag (`skin`, `hair`, `metal`, `wood`, `fabric`,
 * `glass`, `emissive`, `concrete`) from mesh and material names, with safe PBR property fallbacks.
 *
 * @private
 * @param {Object3D} mesh - Mesh node being evaluated.
 * @return {?string} Inferred canonical role, or `null` when ambiguous.
 */
function _inferMaterialRole( mesh ) {

	const nameParts = [];

	if ( mesh.name ) nameParts.push( _tokenizeName( mesh.name ) );

	const materials = [];

	_forEachMaterial( mesh.material, ( mat ) => {

		materials.push( mat );
		if ( mat.name ) nameParts.push( _tokenizeName( mat.name ) );

	} );

	const combined = nameParts.filter( Boolean ).join( ' ' );

	if ( combined ) {

		for ( let i = 0; i < _ROLE_RULES_PRIMARY.length; i ++ ) {

			if ( _ROLE_RULES_PRIMARY[ i ].re.test( combined ) ) {

				return _ROLE_RULES_PRIMARY[ i ].role;

			}

		}

		for ( let i = 0; i < _ROLE_RULES_SECONDARY.length; i ++ ) {

			if ( _ROLE_RULES_SECONDARY[ i ].re.test( combined ) ) {

				return _ROLE_RULES_SECONDARY[ i ].role;

			}

		}

	}

	// Safe PBR property fallbacks when mesh/material names are generic
	for ( let i = 0; i < materials.length; i ++ ) {

		const mat = materials[ i ];

		if (
			typeof mat.emissiveIntensity === 'number' &&
			mat.emissiveIntensity > 0.5 &&
			mat.emissive &&
			( mat.emissive.r + mat.emissive.g + mat.emissive.b ) > 0.1
		) {

			return 'emissive';

		}

		if ( typeof mat.transmission === 'number' && Number.isFinite( mat.transmission ) && mat.transmission > 0.5 ) {

			return 'glass';

		}

		if ( typeof mat.metalness === 'number' && Number.isFinite( mat.metalness ) && mat.metalness >= 0.85 ) {

			return 'metal';

		}

	}

	return null;

}

/**
 * Checks whether a hierarchy contains any non-empty morph target bindings suitable for `FacialRig`.
 *
 * @private
 * @param {Object3D} root - Scene hierarchy root.
 * @return {boolean} True when at least one mesh has morph targets.
 */
function _hasMorphTargets( root ) {

	let found = false;

	root.traverse( ( node ) => {

		if ( found ) return;

		if (
			Array.isArray( node.morphTargetInfluences ) &&
			node.morphTargetInfluences.length > 0 &&
			node.morphTargetDictionary &&
			typeof node.morphTargetDictionary === 'object' &&
			Object.keys( node.morphTargetDictionary ).length > 0
		) {

			found = true;

		}

	} );

	return found;

}

/**
 * Computes exact world-space `Box3` bounds for `root`, applies optional uniform `targetHeight`
 * scaling, optionally centers X/Z at `(0, *, 0)`, and shifts `root.position.y` so
 * `Box3.min.y === groundToY` (default `0`).
 *
 * @param {Object3D|Object} root - Root `Object3D` hierarchy (or glTF result / rig handle).
 * @param {Object} [options={}] - Normalization configuration.
 * @param {?number} [options.targetHeight=null] - Desired world-space Y height in meters; skips scaling when `null` or `<= 0`.
 * @param {?number} [options.groundToY=0] - Target world Y elevation for `Box3.min.y` (pass `null` or `false` to skip grounding).
 * @param {boolean} [options.centerXZ=true] - When `true`, shifts X/Z so bounding-box center sits at `(0, *, 0)`.
 * @return {{ scaleFactor: number, originalBounds: Box3, finalBounds: Box3, height: number }} World bounds and scale summary.
 */
function normalizeAssetScaleAndGround( root, options = {} ) {

	const targetRoot = _resolveRootObject( root );
	const targetHeight = options.targetHeight !== undefined ? options.targetHeight : null;
	const groundToY = options.groundToY !== undefined ? options.groundToY : 0;
	const centerXZ = options.centerXZ !== undefined ? Boolean( options.centerXZ ) : true;
	const shouldGround = typeof groundToY === 'number' && Number.isFinite( groundToY );

	targetRoot.updateMatrixWorld( true );

	const originalBounds = new Box3().setFromObject( targetRoot );
	let scaleFactor = 1;

	if ( ! originalBounds.isEmpty() ) {

		const originalHeight = originalBounds.max.y - originalBounds.min.y;

		if (
			typeof targetHeight === 'number' &&
			Number.isFinite( targetHeight ) &&
			targetHeight > 0 &&
			originalHeight > 1e-6
		) {

			scaleFactor = targetHeight / originalHeight;
			targetRoot.scale.multiplyScalar( scaleFactor );
			targetRoot.updateMatrixWorld( true );

		}

		const workingBounds = scaleFactor !== 1
			? new Box3().setFromObject( targetRoot )
			: originalBounds;

		if ( ( centerXZ || shouldGround ) && ! workingBounds.isEmpty() ) {

			workingBounds.getCenter( _vCenter );

			const dx = centerXZ ? - _vCenter.x : 0;
			const dy = shouldGround ? ( groundToY - workingBounds.min.y ) : 0;
			const dz = centerXZ ? - _vCenter.z : 0;

			if ( dx !== 0 || dy !== 0 || dz !== 0 ) {

				_vWorldDelta.set( dx, dy, dz );

				if ( targetRoot.parent ) {

					targetRoot.parent.updateMatrixWorld( true );
					_mParentInv.copy( targetRoot.parent.matrixWorld ).invert();
					_vLocalDelta.copy( _vWorldDelta ).applyMatrix4( _mParentInv ).sub(
						_vOrigin.setFromMatrixPosition( _mParentInv )
					);
					targetRoot.position.add( _vLocalDelta );

				} else {

					targetRoot.position.add( _vWorldDelta );

				}

				targetRoot.updateMatrixWorld( true );

			}

		}

	}

	const finalBounds = new Box3().setFromObject( targetRoot );
	const height = finalBounds.isEmpty() ? 0 : ( finalBounds.max.y - finalBounds.min.y );

	return {
		scaleFactor,
		originalBounds,
		finalBounds,
		height
	};

}

/**
 * Traverses all meshes in `root` to sanitize materials for studio look-dev and GI/SSR stability:
 * clamps ultra-low mirror roughness `< minRoughness` (preserving intentional glass/mirror/chrome),
 * calibrates `envMapIntensity`, sets shadow flags, and heuristically assigns missing
 * `userData.role` tags (`skin`, `hair`, `metal`, `wood`, `fabric`, `glass`, `emissive`, `concrete`).
 *
 * @param {Object3D|Object} root - Root `Object3D` hierarchy (or glTF result / rig handle).
 * @param {Object} [options={}] - Material sanitization options.
 * @param {(number|boolean|null)} [options.minRoughness=0.12] - Minimum PBR roughness clamp for non-reflective materials (set `false` or `null` to skip).
 * @param {number} [options.envMapIntensity] - Explicit `envMapIntensity` to apply to PBR materials (defaults to ensuring valid finite value `?? 1.0`).
 * @param {?boolean} [options.castShadow=true] - Shadow casting flag applied to meshes (pass `null` to skip).
 * @param {?boolean} [options.receiveShadow=true] - Shadow receiving flag applied to meshes (pass `null` to skip).
 * @param {boolean} [options.assignRoles=true] - When `true`, assigns heuristic `userData.role` tags to meshes lacking one.
 * @return {{ meshCount: number, materialCount: number, roughnessClampedCount: number, rolesAssigned: Object<string, number> }} Sanitization summary report.
 */
function sanitizeStudioMaterials( root, options = {} ) {

	const targetRoot = _resolveRootObject( root );
	const minRoughness = options.minRoughness !== undefined ? options.minRoughness : 0.12;
	const hasExplicitEnvIntensity = typeof options.envMapIntensity === 'number' && Number.isFinite( options.envMapIntensity );
	const targetEnvIntensity = hasExplicitEnvIntensity ? options.envMapIntensity : 1.0;
	const castShadow = options.castShadow !== undefined ? options.castShadow : true;
	const receiveShadow = options.receiveShadow !== undefined ? options.receiveShadow : true;
	const assignRoles = options.assignRoles !== undefined ? Boolean( options.assignRoles ) : true;

	const shouldClampRoughness = typeof minRoughness === 'number' && Number.isFinite( minRoughness ) && minRoughness > 0;

	const materialMeshNames = new Map();
	const rolesAssigned = {};
	let meshCount = 0;
	let roughnessClampedCount = 0;

	targetRoot.traverse( ( node ) => {

		if ( node.isMesh !== true ) return;

		meshCount ++;

		if ( typeof castShadow === 'boolean' ) node.castShadow = castShadow;
		if ( typeof receiveShadow === 'boolean' ) node.receiveShadow = receiveShadow;

		if ( assignRoles ) {

			if ( ! node.userData ) node.userData = {};

			if ( ! node.userData.role ) {

				const inferred = _inferMaterialRole( node );

				if ( inferred !== null ) {

					node.userData.role = inferred;
					rolesAssigned[ inferred ] = ( rolesAssigned[ inferred ] || 0 ) + 1;

				}

			}

		}

		_forEachMaterial( node.material, ( material ) => {

			let names = materialMeshNames.get( material );

			if ( ! names ) {

				names = [];
				materialMeshNames.set( material, names );

			}

			if ( node.name ) names.push( node.name );

		} );

	} );

	for ( const [ material, meshNames ] of materialMeshNames.entries() ) {

		let modified = false;

		if (
			shouldClampRoughness &&
			typeof material.roughness === 'number' &&
			Number.isFinite( material.roughness ) &&
			material.roughness < minRoughness &&
			! _isReflectiveExempt( material, meshNames )
		) {

			material.roughness = minRoughness;
			roughnessClampedCount ++;
			modified = true;

		}

		if ( material.isMeshStandardMaterial || material.isMeshPhysicalMaterial || 'envMapIntensity' in material ) {

			if ( hasExplicitEnvIntensity ) {

				if ( material.envMapIntensity !== targetEnvIntensity ) {

					material.envMapIntensity = targetEnvIntensity;
					modified = true;

				}

			} else if ( typeof material.envMapIntensity !== 'number' || ! Number.isFinite( material.envMapIntensity ) ) {

				material.envMapIntensity = targetEnvIntensity;
				modified = true;

			}

		}

		if ( modified ) {

			material.needsUpdate = true;

		}

	}

	return {
		meshCount,
		materialCount: materialMeshNames.size,
		roughnessClampedCount,
		rolesAssigned
	};

}

/**
 * Resolves the requested profile name/object into a canonical profile key and base settings.
 *
 * @private
 * @param {string|Object} requestedProfile - Profile key (`'AUTO'`, `'CHARACTER_HERO'`, etc.) or config object.
 * @param {Object3D} root - Resolved asset root for `'AUTO'` rig inspection.
 * @param {Object} options - Caller options.
 * @return {{ profileName: string, baseProfile: Object, precomputedRigMap: ?Object }} Resolved profile configuration.
 */
function _resolveProfile( requestedProfile, root, options ) {

	if ( typeof requestedProfile === 'string' ) {

		const normalized = requestedProfile.trim().toUpperCase();

		if ( normalized === 'AUTO' ) {

			const autoRigMap = detectHumanoidBoneMap( root, options.customAliases );
			const threshold = typeof options.autoRigCoverageThreshold === 'number' && Number.isFinite( options.autoRigCoverageThreshold )
				? options.autoRigCoverageThreshold
				: 0.45;

			if ( autoRigMap.coverage >= threshold ) {

				return {
					profileName: 'CHARACTER_HERO',
					baseProfile: STUDIO_IMPORT_PROFILES.CHARACTER_HERO,
					precomputedRigMap: autoRigMap
				};

			}

			return {
				profileName: 'PROP_STUDIO',
				baseProfile: STUDIO_IMPORT_PROFILES.PROP_STUDIO,
				precomputedRigMap: autoRigMap
			};

		}

		if ( Object.prototype.hasOwnProperty.call( STUDIO_IMPORT_PROFILES, normalized ) ) {

			return {
				profileName: normalized,
				baseProfile: STUDIO_IMPORT_PROFILES[ normalized ],
				precomputedRigMap: null
			};

		}

		throw new Error(
			`GLTFStudioImporter: Unknown profile "${ requestedProfile }". Expected "AUTO" or one of: ${ Object.keys( STUDIO_IMPORT_PROFILES ).join( ', ' ) }.`
		);

	}

	if ( requestedProfile && typeof requestedProfile === 'object' ) {

		const keys = Object.keys( STUDIO_IMPORT_PROFILES );

		for ( let i = 0; i < keys.length; i ++ ) {

			if ( STUDIO_IMPORT_PROFILES[ keys[ i ] ] === requestedProfile ) {

				return {
					profileName: keys[ i ],
					baseProfile: requestedProfile,
					precomputedRigMap: null
				};

			}

		}

		return {
			profileName: 'CUSTOM',
			baseProfile: { ...STUDIO_IMPORT_PROFILES.PROP_STUDIO, ...requestedProfile },
			precomputedRigMap: null
		};

	}

	return {
		profileName: 'PROP_STUDIO',
		baseProfile: STUDIO_IMPORT_PROFILES.PROP_STUDIO,
		precomputedRigMap: null
	};

}

/**
 * One-call studio importer turning any `GLTFLoader` result (`{ scene, animations, cameras, asset }`),
 * Rusty3JS rig handle, or raw Three.js `Object3D` into a studio-ready character or prop.
 *
 * Executes pre-audit (`inspectAsset`), geometry/curvature preparation (`prepareAssetForStudio`),
 * scale normalization & grounding (`normalizeAssetScaleAndGround`), PBR material sanitization &
 * `userData.role` tagging (`sanitizeStudioMaterials`), automatic humanoid rig & bone-mask discovery
 * (`detectHumanoidBoneMap` + `createHumanoidBoneMasks`), optional external clip retargeting
 * (`retargetClip`), optional `FacialRig` binding, and post-audit verification (`inspectAsset`).
 *
 * @param {Object3D|Object} gltfOrObject - Loaded glTF result (`{ scene, animations }`), character rig handle, or `Object3D`.
 * @param {Object} [options={}] - Studio import configuration and profile overrides.
 * @param {(string|Object)} [options.profile='PROP_STUDIO'] - Profile key (`'AUTO'`, `'CHARACTER_HERO'`, `'PROP_STUDIO'`, `'ENVIRONMENT_SET'`, `'PRODUCT_PACKSHOT'`) or custom profile object. `'AUTO'` upgrades to `'CHARACTER_HERO'` when a humanoid rig with `coverage >= 0.45` is detected.
 * @param {?number} [options.targetHeight] - Override profile world target height in meters.
 * @param {?number} [options.groundToY] - Override profile ground elevation Y.
 * @param {boolean} [options.centerXZ] - Override profile X/Z origin centering.
 * @param {(number|boolean|null)} [options.minRoughness] - Override profile minimum PBR roughness clamp.
 * @param {(boolean|Object)} [options.enableCurvature] - Override profile vertex curvature baking (`aCurvature` / `aCavity`).
 * @param {boolean} [options.detectRig] - Override profile humanoid skeleton detection.
 * @param {boolean} [options.buildFacialRig] - Override profile `FacialRig` initialization.
 * @param {?boolean} [options.castShadow] - Override profile mesh `castShadow` flag.
 * @param {?boolean} [options.receiveShadow] - Override profile mesh `receiveShadow` flag.
 * @param {number} [options.envMapIntensity] - Explicit `envMapIntensity` passed to {@link sanitizeStudioMaterials}.
 * @param {boolean} [options.assignRoles=true] - Enable heuristic `userData.role` tagging when missing.
 * @param {boolean} [options.computeMissingNormals=true] - Compute missing vertex normals via `prepareAssetForStudio`.
 * @param {?(number|Iterable<number>|string)} [options.lightChannel=null] - Optional 32-bit light channel assignment.
 * @param {Object} [options.customAliases] - Optional custom bone alias overrides passed to `detectHumanoidBoneMap`.
 * @param {number} [options.autoRigCoverageThreshold=0.45] - Minimum bone coverage for `'AUTO'` profile character upgrade.
 * @param {Array<AnimationClip>} [options.retargetClips] - Optional external animation clips to retarget onto this asset.
 * @param {Object3D|Object} [options.retargetSourceRoot] - Source rest-pose skeleton root required when `options.retargetClips` is provided.
 * @param {Object} [options.retargetOptions] - Optional options forwarded to `retargetClip`.
 * @param {Object} [options.facialRigOptions] - Optional options forwarded to `new FacialRig()`.
 * @param {Object} [options.auditOptions] - Optional budget thresholds forwarded to `inspectAsset`.
 * @return {{ root: Object3D, profile: string, rigMap: ?Object, masks: ?Object, facialRig: ?FacialRig, animations: Array<AnimationClip>, bounds: Object, materialReport: Object, auditBefore: Object, auditAfter: Object, dispose: Function }} Prepared studio asset bundle.
 */
function prepareStudioGLTF( gltfOrObject, options = {} ) {

	const root = _resolveRootObject( gltfOrObject );
	const requestedProfile = options.profile !== undefined ? options.profile : 'PROP_STUDIO';
	const { profileName, baseProfile, precomputedRigMap } = _resolveProfile( requestedProfile, root, options );

	const targetHeight = options.targetHeight !== undefined ? options.targetHeight : baseProfile.targetHeight;
	const groundToY = options.groundToY !== undefined ? options.groundToY : baseProfile.groundToY;
	const centerXZ = options.centerXZ !== undefined ? Boolean( options.centerXZ ) : baseProfile.centerXZ;
	const minRoughness = options.minRoughness !== undefined ? options.minRoughness : baseProfile.minRoughness;
	const enableCurvature = options.enableCurvature !== undefined ? options.enableCurvature : baseProfile.enableCurvature;
	const detectRig = options.detectRig !== undefined ? Boolean( options.detectRig ) : baseProfile.detectRig;
	const buildFacialRig = options.buildFacialRig !== undefined ? Boolean( options.buildFacialRig ) : baseProfile.buildFacialRig;
	const castShadow = options.castShadow !== undefined ? options.castShadow : baseProfile.castShadow;
	const receiveShadow = options.receiveShadow !== undefined ? options.receiveShadow : baseProfile.receiveShadow;

	// 1. Pre-flight asset inspection before studio fixes
	const auditBefore = inspectAsset( root, options.auditOptions );

	// 2. Compute missing vertex normals, optional signed curvature attributes, and optional light channels
	prepareAssetForStudio( root, {
		castShadow,
		receiveShadow,
		clampRoughness: false,
		computeMissingNormals: options.computeMissingNormals !== undefined ? Boolean( options.computeMissingNormals ) : true,
		computeCurvature: enableCurvature,
		groundToFloor: false,
		centerXZ: false,
		targetHeight: null,
		lightChannel: options.lightChannel !== undefined ? options.lightChannel : null
	} );

	// 3. Normalize world height, optionally center XZ, and ground Box3.min.y to groundToY
	const bounds = normalizeAssetScaleAndGround( root, {
		targetHeight,
		groundToY,
		centerXZ
	} );

	// 4. Sanitize PBR materials (glass/mirror/chrome-aware roughness floor, envMapIntensity, shadows, roles)
	const materialReport = sanitizeStudioMaterials( root, {
		minRoughness,
		envMapIntensity: options.envMapIntensity,
		castShadow,
		receiveShadow,
		assignRoles: options.assignRoles !== undefined ? Boolean( options.assignRoles ) : true
	} );

	// 5. Humanoid rig mapping & layered bone masks
	let rigMap = null;
	let masks = null;

	if ( detectRig ) {

		rigMap = precomputedRigMap || detectHumanoidBoneMap( root, options.customAliases );

		if ( rigMap.coverage > 0 ) {

			masks = createHumanoidBoneMasks( root, { boneMap: rigMap } );

		}

	}

	// 6. Collect bundled glTF clips and optionally retarget external animation clips
	const animations = Array.isArray( gltfOrObject.animations )
		? gltfOrObject.animations.slice()
		: [];

	if ( Array.isArray( options.retargetClips ) && options.retargetClips.length > 0 ) {

		if ( ! options.retargetSourceRoot ) {

			throw new Error( 'GLTFStudioImporter: options.retargetSourceRoot is required when options.retargetClips is provided.' );

		}

		const retargetOpts = options.retargetOptions || {};
		const targetMap = rigMap || precomputedRigMap || detectHumanoidBoneMap( root, options.customAliases );
		const sourceMap = retargetOpts.sourceMap || detectHumanoidBoneMap( options.retargetSourceRoot, retargetOpts.sourceAliases );

		for ( let i = 0; i < options.retargetClips.length; i ++ ) {

			const clip = options.retargetClips[ i ];

			if ( ! clip || ! Array.isArray( clip.tracks ) ) continue;

			const retargeted = retargetClip( clip, options.retargetSourceRoot, root, {
				...retargetOpts,
				sourceMap,
				targetMap
			} );

			animations.push( retargeted );

		}

	}

	// 7. Optional FacialRig initialization when ARKit morph targets or procedural stylized face parts exist
	let facialRig = null;

	if ( buildFacialRig ) {

		const isStylizedTarget = Boolean( gltfOrObject && gltfOrObject.face && typeof gltfOrObject.setExpression === 'function' );

		if ( isStylizedTarget || _hasMorphTargets( root ) ) {

			const facialTarget = isStylizedTarget ? gltfOrObject : root;
			const facialOpts = { ...( options.facialRigOptions || {} ) };

			if ( facialOpts.headBone === undefined && rigMap && rigMap.bones && rigMap.bones.head ) {

				facialOpts.headBone = rigMap.bones.head;

			}

			const candidateRig = new FacialRig( facialTarget, facialOpts );
			facialRig = candidateRig.mode !== 'none' ? candidateRig : null;

		}

	}

	// 8. Post-preparation inspection to verify resolved warnings and errors
	const auditAfter = inspectAsset( root, options.auditOptions );

	if ( ! root.userData ) root.userData = {};
	root.userData.studioProfile = profileName;

	let disposed = false;

	/**
	 * Disposes all unique geometries, materials, textures, and skeletons under `root`,
	 * and resets any attached `FacialRig`. Safe to call multiple times.
	 */
	function dispose() {

		if ( disposed ) return;
		disposed = true;

		if ( facialRig !== null ) {

			facialRig.reset();

		}

		const geometries = new Set();
		const materials = new Set();
		const textures = new Set();
		const skeletons = new Set();

		root.traverse( ( node ) => {

			if ( node.geometry && typeof node.geometry.dispose === 'function' ) {

				geometries.add( node.geometry );

			}

			if ( node.isSkinnedMesh === true && node.skeleton && typeof node.skeleton.dispose === 'function' ) {

				skeletons.add( node.skeleton );

			}

			_forEachMaterial( node.material, ( material ) => {

				materials.add( material );
				_collectMaterialTextures( material, textures );

			} );

		} );

		for ( const skeleton of skeletons ) {

			skeleton.dispose();

		}

		for ( const texture of textures ) {

			if ( typeof texture.dispose === 'function' ) texture.dispose();

		}

		for ( const material of materials ) {

			if ( typeof material.dispose === 'function' ) material.dispose();

		}

		for ( const geometry of geometries ) {

			geometry.dispose();

		}

		root.userData.disposed = true;

	}

	return {
		root,
		profile: profileName,
		rigMap,
		masks,
		facialRig,
		animations,
		bounds,
		materialReport,
		auditBefore,
		auditAfter,
		dispose
	};

}

export {
	STUDIO_IMPORT_PROFILES,
	normalizeAssetScaleAndGround,
	sanitizeStudioMaterials,
	prepareStudioGLTF
};
