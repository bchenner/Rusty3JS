import * as THREE from 'three';

// Properties that do not change how a material looks, or that each instance of a batch has for itself
const _ignoredMaterialProperties = new Set( [ 'uuid', 'name', 'color', 'userData', 'version', '_listeners' ] );

/**
 * This class can be used to optimized scenes by converting
 * individual meshes into {@link BatchedMesh}. This component
 * is an experimental attempt to implement auto-batching in three.js.
 *
 * Batched meshes no longer move on their own, so optimize a scene after it has been
 * arranged. Meshes that a batch can not show (skinned, instanced, mirrored, morphing or hidden
 * meshes, meshes with several materials, with their own shaders or render callbacks, and
 * everything below a {@link Bone} or {@link LOD}) stay as they are.
 *
 * @three_import import { SceneOptimizer } from 'three/addons/utils/SceneOptimizer.js';
 */
class SceneOptimizer {

	/**
	 * Constructs a new scene optimizer.
	 *
	 * @param {Scene} scene - The scene to optimize.
	 * @param {SceneOptimizer~Options} options - The configuration options.
	 */
	constructor( scene, options = {} ) {

		this.scene = scene;
		this.debug = options.debug || false;

	}

	_bufferToHash( buffer ) {

		let hash = 0;
		if ( buffer.byteLength !== 0 ) {

			let uintArray;
			if ( buffer.buffer ) {

				uintArray = new Uint8Array(
					buffer.buffer,
					buffer.byteOffset,
					buffer.byteLength
				);

			} else {

				uintArray = new Uint8Array( buffer );

			}

			for ( let i = 0; i < buffer.byteLength; i ++ ) {

				const byte = uintArray[ i ];
				hash = ( hash << 5 ) - hash + byte;
				hash |= 0;

			}

		}

		return hash;

	}

	_getMaterialPropertiesHash( material ) {

		// Changed shaders can not be compared

		if ( material.isNodeMaterial || Object.hasOwn( material, 'onBeforeCompile' ) ) return material.uuid;

		return Object.keys( material )
			.filter( ( name ) => ! _ignoredMaterialProperties.has( name ) )
			.sort()
			.map( ( name ) => {

				const value = material[ name ];

				if ( value === null || typeof value !== 'object' ) return `${name}:${value}`;
				if ( value.isTexture ) return `${name}:${value.uuid}`;
				if ( typeof value.toArray === 'function' ) return `${name}:${value.toArray()}`;
				return `${name}:${JSON.stringify( value )}`;

			} )
			.join( '|' );

	}

	_getMeshPropertiesHash( mesh ) {

		return [ mesh.castShadow, mesh.receiveShadow, mesh.renderOrder, mesh.layers.mask, mesh.frustumCulled ].join( '_' );

	}

	_getAttributesSignature( geometry ) {

		const attributes = Object.keys( geometry.attributes )
			.sort()
			.map( ( name ) => {

				const attribute = geometry.attributes[ name ];
				return `${name}_${attribute.itemSize}_${attribute.normalized}_${attribute.array.constructor.name}`;

			} )
			.join( '|' );

		return `${geometry.index !== null}_${attributes}`;

	}

	_getGeometryHash( geometry ) {

		const indexHash = geometry.index
			? this._bufferToHash( geometry.index.array )
			: 'noIndex';
		const attributesHash = Object.keys( geometry.attributes )
			.sort()
			.map( ( name ) => {

				const attribute = geometry.attributes[ name ];
				return `${this._bufferToHash( attribute.array )}_${attribute.count}_${attribute.offset}`;

			} )
			.join( '_' );
		const attributesSignature = this._getAttributesSignature( geometry );
		return `${indexHash}_${attributesHash}_${attributesSignature}`;

	}

	_getBatchKey( materialProps, meshProps, attributesSignature ) {

		return `${materialProps}_${meshProps}_${attributesSignature}`;

	}

	_isBatchable( mesh ) {

		const { geometry, material } = mesh;

		return ! mesh.isSkinnedMesh
			&& ! mesh.isInstancedMesh
			&& ! mesh.isBatchedMesh
			&& ! Array.isArray( material )
			&& ! material.isShaderMaterial
			&& ! mesh.customDepthMaterial
			&& ! mesh.customDistanceMaterial
			&& ! Object.hasOwn( mesh, 'onBeforeRender' )
			&& ! Object.hasOwn( mesh, 'onAfterRender' )
			&& ! geometry.isInstancedBufferGeometry
			&& geometry.drawRange.start === 0
			&& geometry.drawRange.count === Infinity
			&& Object.keys( geometry.morphAttributes ).length === 0
			&& mesh.matrixWorld.determinant() > 0;

	}

	_collectMeshes( object, meshes = [] ) {

		if ( object.visible === false || object.isLOD || object.isBone ) return meshes;
		if ( object.isMesh && this._isBatchable( object ) ) meshes.push( object );
		for ( const child of object.children ) this._collectMeshes( child, meshes );
		return meshes;

	}

	_analyzeModel() {

		const batchGroups = new Map();
		const singleGroups = new Map();
		const uniqueGeometries = new Set();
		const geometryHashes = new Map();
		const materialHashes = new Map();

		this.scene.updateMatrixWorld( true );

		for ( const node of this._collectMeshes( this.scene ) ) {

			if ( ! geometryHashes.has( node.geometry ) ) geometryHashes.set( node.geometry, this._getGeometryHash( node.geometry ) );
			if ( ! materialHashes.has( node.material ) ) materialHashes.set( node.material, this._getMaterialPropertiesHash( node.material ) );

			const attributesSignature = this._getAttributesSignature( node.geometry );
			const batchKey = this._getBatchKey( materialHashes.get( node.material ), this._getMeshPropertiesHash( node ), attributesSignature );
			const geometryHash = geometryHashes.get( node.geometry );
			uniqueGeometries.add( geometryHash );

			if ( ! batchGroups.has( batchKey ) ) {

				batchGroups.set( batchKey, {
					meshes: [],
					geometryHashes,
					geometryStats: new Map(),
					totalInstances: 0,
				} );

			}

			const group = batchGroups.get( batchKey );
			group.meshes.push( node );
			group.totalInstances ++;

			if ( ! group.geometryStats.has( geometryHash ) ) {

				group.geometryStats.set( geometryHash, {
					count: 0,
					vertices: node.geometry.attributes.position.count,
					indices: node.geometry.index ? node.geometry.index.count : 0,
					geometry: node.geometry,
				} );

			}

			group.geometryStats.get( geometryHash ).count ++;

		}

		// Move single instance groups to singleGroups
		for ( const [ batchKey, group ] of batchGroups ) {

			if ( group.totalInstances === 1 ) {

				singleGroups.set( batchKey, group );
				batchGroups.delete( batchKey );

			}

		}

		return { batchGroups, singleGroups, uniqueGeometries: uniqueGeometries.size };

	}

	_createBatchedMeshes( batchGroups ) {

		const meshesToRemove = new Set();

		for ( const [ , group ] of batchGroups ) {

			const maxGeometries = group.totalInstances;
			const maxVertices = Array.from( group.geometryStats.values() ).reduce(
				( sum, stats ) => sum + stats.vertices,
				0
			);
			const maxIndices = Array.from( group.geometryStats.values() ).reduce(
				( sum, stats ) => sum + stats.indices,
				0
			);

			const referenceMesh = group.meshes[ 0 ];
			const sharesMaterial = group.meshes.every( ( mesh ) => mesh.material === referenceMesh.material );
			const batchedMaterial = sharesMaterial ? referenceMesh.material : referenceMesh.material.clone();
			const hasInstanceColors = ! sharesMaterial && batchedMaterial.color !== undefined;

			if ( hasInstanceColors ) {

				// Reset color to white, color will be set per instance
				batchedMaterial.color.set( 1, 1, 1 );

			}

			const batchedMesh = new THREE.BatchedMesh(
				maxGeometries,
				maxVertices,
				maxIndices,
				batchedMaterial
			);

			batchedMesh.name = `${referenceMesh.name}_batch`;
			batchedMesh.castShadow = referenceMesh.castShadow;
			batchedMesh.receiveShadow = referenceMesh.receiveShadow;
			batchedMesh.renderOrder = referenceMesh.renderOrder;
			batchedMesh.layers.mask = referenceMesh.layers.mask;
			batchedMesh.frustumCulled = referenceMesh.frustumCulled;
			batchedMesh.perObjectFrustumCulled = referenceMesh.frustumCulled;

			const geometryIds = new Map();
			const inverseParentMatrix = new THREE.Matrix4();
			let parent = referenceMesh.parent;

			if ( parent ) {

				// A mirrored parent would turn the batch inside out
				while ( parent !== this.scene && parent.matrixWorld.determinant() < 0 ) parent = parent.parent;

				parent.updateWorldMatrix( true, false );
				inverseParentMatrix.copy( parent.matrixWorld ).invert();

			}

			for ( const mesh of group.meshes ) {

				const geometryHash = group.geometryHashes.get( mesh.geometry );

				if ( ! geometryIds.has( geometryHash ) ) {

					geometryIds.set( geometryHash, batchedMesh.addGeometry( mesh.geometry ) );

				}

				const geometryId = geometryIds.get( geometryHash );
				const instanceId = batchedMesh.addInstance( geometryId );

				const localMatrix = new THREE.Matrix4();
				mesh.updateWorldMatrix( true, false );
				localMatrix.copy( mesh.matrixWorld );
				if ( parent ) {

					localMatrix.premultiply( inverseParentMatrix );

				}

				batchedMesh.setMatrixAt( instanceId, localMatrix );
				if ( hasInstanceColors ) batchedMesh.setColorAt( instanceId, mesh.material.color );

				meshesToRemove.add( mesh );

			}

			if ( parent ) {

				parent.add( batchedMesh );

			}

		}

		return meshesToRemove;

	}

	/**
	 * Removes empty nodes from all descendants of the given 3D object.
	 *
	 * @param {Object3D} object - The 3D object to process.
	 */
	removeEmptyNodes( object ) {

		const children = [ ...object.children ];

		for ( const child of children ) {

			this.removeEmptyNodes( child );

			if ( ( child instanceof THREE.Group || child.constructor === THREE.Object3D )
                && child.children.length === 0 ) {

				object.remove( child );

			}

		}

	}

	/**
	 * Removes the given array of meshes from the scene, and the groups
	 * that are empty without them. The children of a mesh stay in the scene.
	 *
	 * @param {Set<Mesh>} meshesToRemove - The meshes to remove.
	 */
	disposeMeshes( meshesToRemove ) {

		meshesToRemove.forEach( ( mesh ) => {

			let parent = mesh.parent;

			if ( parent ) {

				if ( mesh.children.length > 0 ) {

					const group = new THREE.Object3D().copy( mesh, false );
					group.add( ...mesh.children );
					parent.add( group );

				}

				parent.remove( mesh );

				while ( parent !== this.scene && parent.parent && parent.children.length === 0
					&& ( parent.isGroup || parent.constructor === THREE.Object3D ) ) {

					const empty = parent;
					parent = parent.parent;
					parent.remove( empty );

				}

			}

			if ( mesh.geometry ) mesh.geometry.dispose();
			if ( mesh.material ) {

				if ( Array.isArray( mesh.material ) ) {

					mesh.material.forEach( ( m ) => m.dispose() );

				} else {

					mesh.material.dispose();

				}

			}

		} );

	}

	_logDebugInfo( stats ) {

		console.group( 'Scene Optimization Results' );
		console.log( `Original meshes: ${stats.originalMeshes}` );
		console.log( `Batched into: ${stats.batchedMeshes} BatchedMesh` );
		console.log( `Single meshes: ${stats.singleMeshes} Mesh` );
		console.log( `Total draw calls: ${stats.drawCalls}` );
		console.log( `Reduction Ratio: ${stats.reductionRatio}% fewer draw calls` );
		console.groupEnd();

	}

	/**
	 * Performs the auto-baching by identifying groups of meshes in the scene
	 * that can be represented as a single {@link BatchedMesh}. The method modifies
	 * the scene by adding instances of `BatchedMesh` and removing the now redundant
	 * individual meshes.
	 *
	 * @return {Scene} The optimized scene.
	 */
	toBatchedMesh() {

		const { batchGroups, singleGroups, uniqueGeometries } = this._analyzeModel();
		const meshesToRemove = this._createBatchedMeshes( batchGroups );

		this.disposeMeshes( meshesToRemove );

		if ( this.debug ) {

			const totalOriginalMeshes = meshesToRemove.size + singleGroups.size;
			const totalFinalMeshes = batchGroups.size + singleGroups.size;

			const stats = {
				originalMeshes: totalOriginalMeshes,
				batchedMeshes: batchGroups.size,
				singleMeshes: singleGroups.size,
				drawCalls: totalFinalMeshes,
				uniqueGeometries: uniqueGeometries,
				reductionRatio: ( ( 1 - totalFinalMeshes / totalOriginalMeshes ) * 100 ).toFixed( 1 ),
			};

			this._logDebugInfo( stats );

		}

		return this.scene;

	}

	/**
	 * Performs the auto-instancing by identifying groups of meshes in the scene
	 * that can be represented as a single {@link InstancedMesh}. The method modifies
	 * the scene by adding instances of `InstancedMesh` and removing the now redundant
	 * individual meshes.
	 *
	 * This method is not yet implemented.
	 *
	 * @abstract
	 * @return {Scene} The optimized scene.
	 */
	toInstancingMesh() {

		throw new Error( 'THREE.SceneOptimizer: InstancedMesh optimization not implemented yet' );

	}

}

/**
 * Constructor options of `SceneOptimizer`.
 *
 * @typedef {Object} SceneOptimizer~Options
 * @property {boolean} [debug=false] - Whether to enable debug mode or not.
 **/

export { SceneOptimizer };
