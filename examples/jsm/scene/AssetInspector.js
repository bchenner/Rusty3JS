import {
	Box3,
	Matrix4,
	Vector3
} from 'three';

import { computeCurvatureAttribute } from '../tsl/stylized/CurvatureMask.js';
import { setLightChannels } from '../lights/LightLinking.js';

const _mParentInv = /*@__PURE__*/ new Matrix4();
const _vWorldDelta = /*@__PURE__*/ new Vector3();
const _vLocalDelta = /*@__PURE__*/ new Vector3();
const _vOrigin = /*@__PURE__*/ new Vector3();

/**
 * Frozen diagnostic severity levels returned by {@link inspectAsset}.
 *
 * @constant
 * @type {Readonly<{ ERROR: 'error', WARN: 'warn', INFO: 'info' }>}
 */
const INSPECT_SEVERITY = Object.freeze( {
	ERROR: 'error',
	WARN: 'warn',
	INFO: 'info'
} );

function _resolveRootObject( rootOrRig ) {

	if ( rootOrRig && rootOrRig.root && rootOrRig.root.isObject3D ) {

		return rootOrRig.root;

	}

	return rootOrRig;

}

function _getGeometryTriangleCount( geometry ) {

	const index = geometry.getIndex();
	const posAttr = geometry.getAttribute( 'position' );
	const rawCount = index !== null ? index.count : ( posAttr ? posAttr.count : 0 );

	if ( rawCount <= 0 ) return 0;

	const drawRange = geometry.drawRange;
	const effectiveCount = ( drawRange && Number.isFinite( drawRange.count ) )
		? Math.min( rawCount, Math.max( 0, drawRange.count ) )
		: rawCount;

	return Math.floor( effectiveCount / 3 );

}

function _getTextureDimensions( texture ) {

	const img = texture ? texture.image : null;

	if ( ! img ) return { width: 0, height: 0 };

	const width = Number( img.naturalWidth || img.videoWidth || img.width || 0 );
	const height = Number( img.naturalHeight || img.videoHeight || img.height || 0 );

	return {
		width: Number.isFinite( width ) ? width : 0,
		height: Number.isFinite( height ) ? height : 0
	};

}

function _collectMaterialTextures( material, outTextures ) {

	const keys = Object.keys( material );

	for ( let i = 0; i < keys.length; i ++ ) {

		const value = material[ keys[ i ] ];

		if ( value && value.isTexture === true ) {

			outTextures.add( value );

		}

	}

}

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
 * Runs an offline pre-flight audit on an imported glTF, USD, or procedural scene hierarchy.
 *
 * Inspects geometry budgets, draw calls, unique resource counts, world bounds, and common
 * production hazards (`ZERO_SCALE`, `NEGATIVE_SCALE`, `MISSING_NORMALS`, `MISSING_UVS`,
 * `MIRROR_ROUGHNESS`, `OVERSIZED_TEXTURE`, `HIGH_TRIANGLE_COUNT`, `HIGH_DRAW_CALLS`,
 * and `FAR_FROM_ORIGIN`).
 *
 * @param {Object3D|Object} root - Root `Object3D` hierarchy (or character rig handle) to inspect.
 * @param {Object} [options={}] - Budget and validation thresholds.
 * @param {number} [options.maxTriangles=500000] - Maximum triangle budget before emitting `HIGH_TRIANGLE_COUNT`.
 * @param {number} [options.maxDrawCalls=300] - Maximum estimated draw calls before emitting `HIGH_DRAW_CALLS`.
 * @param {number} [options.maxTextureSize=4096] - Maximum texture width or height in pixels before emitting `OVERSIZED_TEXTURE`.
 * @param {number} [options.minRoughness=0.04] - Minimum safe PBR roughness before emitting `MIRROR_ROUGHNESS`.
 * @param {number} [options.maxOriginDistance=500] - Maximum bounding-box center distance from origin before emitting `FAR_FROM_ORIGIN`.
 * @return {{ summary: Object, boundingBox: Box3, size: Vector3, center: Vector3, issues: Array<Object>, passed: boolean }} Structured inspection report.
 */
function inspectAsset( root, options = {} ) {

	const targetRoot = _resolveRootObject( root );
	const maxTriangles = options.maxTriangles !== undefined ? options.maxTriangles : 500000;
	const maxDrawCalls = options.maxDrawCalls !== undefined ? options.maxDrawCalls : 300;
	const maxTextureSize = options.maxTextureSize !== undefined ? options.maxTextureSize : 4096;
	const minRoughness = options.minRoughness !== undefined ? options.minRoughness : 0.04;
	const maxOriginDistance = options.maxOriginDistance !== undefined ? options.maxOriginDistance : 500;

	targetRoot.updateMatrixWorld( true );

	const uniqueGeometries = new Set();
	const uniqueMaterials = new Set();
	const uniqueTextures = new Set();
	const checkedGeometries = new Set();
	const checkedMaterials = new Set();
	const checkedTextures = new Set();
	const issues = [];

	let nodeCount = 0;
	let meshCount = 0;
	let skinnedMeshCount = 0;
	let instancedMeshCount = 0;
	let boneCount = 0;
	let lightCount = 0;
	let triangles = 0;
	let vertices = 0;
	let drawCalls = 0;

	targetRoot.traverse( ( node ) => {

		nodeCount ++;

		// Transform scale diagnostics
		const sx = node.scale.x;
		const sy = node.scale.y;
		const sz = node.scale.z;
		const nodeName = node.name || node.type;

		if ( Math.abs( sx ) <= 1e-6 || Math.abs( sy ) <= 1e-6 || Math.abs( sz ) <= 1e-6 ) {

			issues.push( {
				code: 'ZERO_SCALE',
				severity: INSPECT_SEVERITY.ERROR,
				message: `Node "${ nodeName }" has near-zero scale (${ sx.toFixed( 4 ) }, ${ sy.toFixed( 4 ) }, ${ sz.toFixed( 4 ) }).`,
				object: node,
				nodeName
			} );

		} else if ( sx * sy * sz < - 1e-12 ) {

			issues.push( {
				code: 'NEGATIVE_SCALE',
				severity: INSPECT_SEVERITY.WARN,
				message: `Node "${ nodeName }" has negative determinant scale (${ sx.toFixed( 3 ) }, ${ sy.toFixed( 3 ) }, ${ sz.toFixed( 3 ) }), which flips triangle winding and normals.`,
				object: node,
				nodeName
			} );

		}

		if ( node.isBone === true ) boneCount ++;
		if ( node.isLight === true ) lightCount ++;

		if ( node.isMesh === true ) {

			meshCount ++;
			if ( node.isSkinnedMesh === true ) skinnedMeshCount ++;
			if ( node.isInstancedMesh === true ) instancedMeshCount ++;

			const geometry = node.geometry;

			if ( geometry ) {

				uniqueGeometries.add( geometry );

				const instanceMultiplier = node.isInstancedMesh === true ? Math.max( 0, node.count ) : 1;
				const triCount = _getGeometryTriangleCount( geometry );
				const posAttr = geometry.getAttribute( 'position' );
				const vertCount = posAttr ? posAttr.count : 0;

				triangles += triCount * instanceMultiplier;
				vertices += vertCount * instanceMultiplier;

				const groupCount = Array.isArray( node.material ) && Array.isArray( geometry.groups ) && geometry.groups.length > 0
					? geometry.groups.length
					: 1;
				drawCalls += groupCount;

				if ( ! checkedGeometries.has( geometry ) ) {

					checkedGeometries.add( geometry );

					if ( ! geometry.getAttribute( 'normal' ) ) {

						issues.push( {
							code: 'MISSING_NORMALS',
							severity: INSPECT_SEVERITY.ERROR,
							message: `Mesh "${ nodeName }" geometry is missing a "normal" attribute.`,
							object: node,
							nodeName
						} );

					}

					if ( ! geometry.getAttribute( 'uv' ) ) {

						issues.push( {
							code: 'MISSING_UVS',
							severity: INSPECT_SEVERITY.INFO,
							message: `Mesh "${ nodeName }" geometry is missing a "uv" attribute.`,
							object: node,
							nodeName
						} );

					}

				}

			} else {

				drawCalls ++;

			}

			_forEachMaterial( node.material, ( material ) => {

				uniqueMaterials.add( material );

				if ( ! checkedMaterials.has( material ) ) {

					checkedMaterials.add( material );

					const matName = material.name || material.type;

					if (
						typeof material.roughness === 'number' &&
						Number.isFinite( material.roughness ) &&
						material.roughness < minRoughness
					) {

						issues.push( {
							code: 'MIRROR_ROUGHNESS',
							severity: INSPECT_SEVERITY.WARN,
							message: `Material "${ matName }" has roughness ${ material.roughness.toFixed( 3 ) } (< ${ minRoughness }), risking GI/SSR fireflies.`,
							object: material,
							nodeName: matName
						} );

					}

					const matTextures = new Set();
					_collectMaterialTextures( material, matTextures );

					for ( const texture of matTextures ) {

						uniqueTextures.add( texture );

						if ( ! checkedTextures.has( texture ) ) {

							checkedTextures.add( texture );
							const { width, height } = _getTextureDimensions( texture );

							if ( width > maxTextureSize || height > maxTextureSize ) {

								const texName = texture.name || matName;
								issues.push( {
									code: 'OVERSIZED_TEXTURE',
									severity: INSPECT_SEVERITY.WARN,
									message: `Texture "${ texName }" dimensions (${ width }x${ height }) exceed maxTextureSize (${ maxTextureSize }).`,
									object: texture,
									nodeName: texName
								} );

							}

						}

					}

				}

			} );

		} else if ( node.isPoints === true || node.isLine === true || node.isSprite === true ) {

			drawCalls ++;

		}

	} );

	if ( triangles > maxTriangles ) {

		issues.push( {
			code: 'HIGH_TRIANGLE_COUNT',
			severity: INSPECT_SEVERITY.WARN,
			message: `Total triangle count (${ triangles }) exceeds budget (${ maxTriangles }).`,
			object: targetRoot,
			nodeName: targetRoot.name || targetRoot.type
		} );

	}

	if ( drawCalls > maxDrawCalls ) {

		issues.push( {
			code: 'HIGH_DRAW_CALLS',
			severity: INSPECT_SEVERITY.WARN,
			message: `Estimated draw calls (${ drawCalls }) exceed budget (${ maxDrawCalls }).`,
			object: targetRoot,
			nodeName: targetRoot.name || targetRoot.type
		} );

	}

	const boundingBox = new Box3().setFromObject( targetRoot );
	const size = new Vector3();
	const center = new Vector3();

	if ( ! boundingBox.isEmpty() ) {

		boundingBox.getSize( size );
		boundingBox.getCenter( center );

		const originDistance = center.length();

		if ( Number.isFinite( originDistance ) && originDistance > maxOriginDistance ) {

			issues.push( {
				code: 'FAR_FROM_ORIGIN',
				severity: INSPECT_SEVERITY.INFO,
				message: `Asset bounding-box center is ${ originDistance.toFixed( 1 ) } units from world origin (> ${ maxOriginDistance }).`,
				object: targetRoot,
				nodeName: targetRoot.name || targetRoot.type
			} );

		}

	}

	let errors = 0;
	let warnings = 0;
	let infos = 0;

	for ( let i = 0; i < issues.length; i ++ ) {

		const sev = issues[ i ].severity;
		if ( sev === INSPECT_SEVERITY.ERROR ) errors ++;
		else if ( sev === INSPECT_SEVERITY.WARN ) warnings ++;
		else infos ++;

	}

	return {
		summary: {
			nodes: nodeCount,
			meshes: meshCount,
			skinnedMeshes: skinnedMeshCount,
			instancedMeshes: instancedMeshCount,
			geometries: uniqueGeometries.size,
			triangles,
			vertices,
			materials: uniqueMaterials.size,
			textures: uniqueTextures.size,
			lights: lightCount,
			bones: boneCount,
			drawCalls,
			errors,
			warnings,
			infos
		},
		boundingBox,
		size,
		center,
		issues,
		passed: errors === 0
	};

}

/**
 * Applies studio look-dev and pipeline preparation fixes to a scene hierarchy:
 * enables shadows, clamps ultra-low mirror roughness, computes missing vertex normals,
 * optionally bakes signed vertex curvature (`aCurvature` / `aCavity`), normalizes height,
 * centers XZ / grounds sole to `y = 0`, and assigns 32-bit `lightChannels`.
 *
 * @param {Object3D|Object} root - Root `Object3D` hierarchy (or character rig handle) to prepare.
 * @param {Object} [options={}] - Studio preparation options.
 * @param {?boolean} [options.castShadow=true] - Shadow-casting flag applied to meshes (set `null` to skip).
 * @param {?boolean} [options.receiveShadow=true] - Shadow-receiving flag applied to meshes (set `null` to skip).
 * @param {(number|boolean|null)} [options.clampRoughness=0.04] - Minimum roughness clamp for PBR materials (set `false` or `null` to skip).
 * @param {boolean} [options.computeMissingNormals=true] - Calls `computeVertexNormals()` on geometries lacking a `normal` attribute.
 * @param {(boolean|Object)} [options.computeCurvature=false] - When truthy, computes `aCurvature` / `aCavity` vertex attributes via `computeCurvatureAttribute()`.
 * @param {boolean} [options.groundToFloor=false] - Translates `root` vertically so its world bounding-box bottom sits at `y = 0`.
 * @param {boolean} [options.centerXZ=false] - Translates `root` horizontally so its world bounding-box center sits at `(0, *, 0)`.
 * @param {?number} [options.targetHeight=null] - Uniformly scales `root` so its bounding-box Y size matches `targetHeight`.
 * @param {?(number|Iterable<number>|string)} [options.lightChannel=null] - Optional light channel mask or channel index list passed to `setLightChannels()`.
 * @return {{ modifiedMeshes: number, modifiedMaterials: number, computedCurvatures: number, scaleFactor: number, offsetApplied: Vector3 }} Summary of applied studio adjustments.
 */
function prepareAssetForStudio( root, options = {} ) {

	const targetRoot = _resolveRootObject( root );
	const castShadow = options.castShadow !== undefined ? options.castShadow : true;
	const receiveShadow = options.receiveShadow !== undefined ? options.receiveShadow : true;
	const clampRoughness = options.clampRoughness !== undefined ? options.clampRoughness : 0.04;
	const computeMissingNormals = options.computeMissingNormals !== undefined ? options.computeMissingNormals : true;
	const computeCurvature = options.computeCurvature !== undefined ? options.computeCurvature : false;
	const groundToFloor = options.groundToFloor === true;
	const centerXZ = options.centerXZ === true;
	const targetHeight = options.targetHeight !== undefined ? options.targetHeight : null;
	const lightChannel = options.lightChannel !== undefined ? options.lightChannel : null;

	const processedGeometriesNormals = new Set();
	const processedGeometriesCurvature = new Set();
	const processedMaterials = new Set();

	let modifiedMeshes = 0;
	let modifiedMaterials = 0;
	let computedCurvatures = 0;

	const shouldClampRoughness = typeof clampRoughness === 'number' && Number.isFinite( clampRoughness ) && clampRoughness > 0;
	const curvatureOptions = ( computeCurvature && typeof computeCurvature === 'object' ) ? computeCurvature : undefined;

	targetRoot.traverse( ( node ) => {

		if ( node.isMesh !== true ) return;

		let meshChanged = false;

		if ( typeof castShadow === 'boolean' && node.castShadow !== castShadow ) {

			node.castShadow = castShadow;
			meshChanged = true;

		}

		if ( typeof receiveShadow === 'boolean' && node.receiveShadow !== receiveShadow ) {

			node.receiveShadow = receiveShadow;
			meshChanged = true;

		}

		const geometry = node.geometry;

		if ( geometry ) {

			if ( computeMissingNormals === true && ! geometry.getAttribute( 'normal' ) && geometry.getAttribute( 'position' ) ) {

				if ( ! processedGeometriesNormals.has( geometry ) ) {

					geometry.computeVertexNormals();
					processedGeometriesNormals.add( geometry );

				}

				meshChanged = true;

			}

			if ( computeCurvature && geometry.getAttribute( 'position' ) ) {

				if ( ! processedGeometriesCurvature.has( geometry ) ) {

					computeCurvatureAttribute( geometry, curvatureOptions );
					processedGeometriesCurvature.add( geometry );
					computedCurvatures ++;

				}

				meshChanged = true;

			}

		}

		if ( shouldClampRoughness ) {

			_forEachMaterial( node.material, ( material ) => {

				if ( processedMaterials.has( material ) ) return;

				processedMaterials.add( material );

				if (
					typeof material.roughness === 'number' &&
					Number.isFinite( material.roughness ) &&
					material.roughness < clampRoughness
				) {

					material.roughness = clampRoughness;
					material.needsUpdate = true;
					modifiedMaterials ++;

				}

			} );

		}

		if ( lightChannel !== null ) meshChanged = true;

		if ( meshChanged ) modifiedMeshes ++;

	} );

	if ( lightChannel !== null ) {

		setLightChannels( targetRoot, lightChannel, true );

	}

	// Apply uniform height normalization before grounding / centering so final bounds are exact
	let scaleFactor = 1;
	const offsetApplied = new Vector3();

	if ( typeof targetHeight === 'number' && Number.isFinite( targetHeight ) && targetHeight > 0 ) {

		targetRoot.updateMatrixWorld( true );
		const boxBeforeScale = new Box3().setFromObject( targetRoot );

		if ( ! boxBeforeScale.isEmpty() ) {

			const currentHeight = boxBeforeScale.max.y - boxBeforeScale.min.y;

			if ( currentHeight > 1e-6 ) {

				scaleFactor = targetHeight / currentHeight;
				targetRoot.scale.multiplyScalar( scaleFactor );
				targetRoot.updateMatrixWorld( true );

			}

		}

	}

	if ( groundToFloor || centerXZ ) {

		targetRoot.updateMatrixWorld( true );
		const bounds = new Box3().setFromObject( targetRoot );

		if ( ! bounds.isEmpty() ) {

			const center = bounds.getCenter( _vOrigin );
			const dx = centerXZ ? - center.x : 0;
			const dy = groundToFloor ? - bounds.min.y : 0;
			const dz = centerXZ ? - center.z : 0;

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

			offsetApplied.copy( _vWorldDelta );
			targetRoot.updateMatrixWorld( true );

		}

	}

	return {
		modifiedMeshes,
		modifiedMaterials,
		computedCurvatures,
		scaleFactor,
		offsetApplied
	};

}

/**
 * Formats an {@link inspectAsset} report into a concise, human-readable CLI summary string.
 *
 * @param {Object} report - Report returned by {@link inspectAsset}.
 * @return {string} Formatted multi-line diagnostic report.
 */
function formatInspectReport( report ) {

	const s = report.summary;
	const status = report.passed ? 'PASS' : 'FAIL';
	const lines = [
		`Asset Inspection: ${ status } (${ s.errors } errors, ${ s.warnings } warnings, ${ s.infos } info)`,
		`  Hierarchy : ${ s.nodes } nodes | ${ s.meshes } meshes (${ s.skinnedMeshes } skinned) | ${ s.bones } bones | ${ s.lights } lights`,
		`  Geometry  : ${ s.geometries } unique | ${ s.triangles } tris | ${ s.vertices } verts | ${ s.drawCalls } draw calls`,
		`  Resources : ${ s.materials } materials | ${ s.textures } textures`,
		`  Bounds    : size (${ report.size.x.toFixed( 2 ) }, ${ report.size.y.toFixed( 2 ) }, ${ report.size.z.toFixed( 2 ) }) | center (${ report.center.x.toFixed( 2 ) }, ${ report.center.y.toFixed( 2 ) }, ${ report.center.z.toFixed( 2 ) })`
	];

	if ( report.issues.length === 0 ) {

		lines.push( '  Issues    : none' );

	} else {

		lines.push( `  Issues (${ report.issues.length }):` );

		for ( let i = 0; i < report.issues.length; i ++ ) {

			const issue = report.issues[ i ];
			const tag = String( issue.severity || 'info' ).toUpperCase();
			lines.push( `    [${ tag }] ${ issue.code }: ${ issue.message }` );

		}

	}

	return lines.join( '\n' );

}

export {
	INSPECT_SEVERITY,
	inspectAsset,
	prepareAssetForStudio,
	formatInspectReport
};
