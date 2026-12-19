/**
 * Drop-in studio scene debugger, viewport gizmo overlay, and live scene budget telemetry
 * working identically on WebGL and WebGPU renderers.
 *
 * Provides pure scene-graph statistics ({@link collectSceneStats}), monospace HUD budget
 * formatting ({@link formatSceneStatsText}), and a toggleable {@link StudioDebugInspector}
 * `Group` visualizing lights, shadow frustums, character skeletons, IK targets/poles,
 * secondary camera frustums, named prop/character bounds, and a studio floor grid/axes.
 *
 * @module DebugOverlay
 */

import {
	AxesHelper,
	Box3,
	Box3Helper,
	BufferGeometry,
	CameraHelper,
	Color,
	DirectionalLightHelper,
	Float32BufferAttribute,
	GridHelper,
	Group,
	HemisphereLightHelper,
	LineBasicMaterial,
	LineSegments,
	PointLightHelper,
	SkeletonHelper,
	SpotLightHelper,
	Vector3
} from 'three';

import { RectAreaLightHelper } from '../helpers/RectAreaLightHelper.js';

const _v1 = /*@__PURE__*/ new Vector3();

const _shadowColorFrustum = /*@__PURE__*/ new Color( 0xfbbf24 );
const _shadowColorCone = /*@__PURE__*/ new Color( 0xf97316 );
const _shadowColorUp = /*@__PURE__*/ new Color( 0x38bdf8 );
const _shadowColorTarget = /*@__PURE__*/ new Color( 0xfef3c7 );
const _shadowColorCross = /*@__PURE__*/ new Color( 0x6b7280 );

const _skeletonColorRoot = /*@__PURE__*/ new Color( 0x38bdf8 );
const _skeletonColorTip = /*@__PURE__*/ new Color( 0x4ade80 );

const _BOUNDS_COLOR_CHARACTER = 0x38bdf8;
const _BOUNDS_COLOR_PROP = 0x34d399;
const _IK_COLOR_TARGET = 0x22d3ee;
const _IK_COLOR_POLE = 0xf59e0b;

/**
 * Checks whether an `Object3D` belongs to a {@link StudioDebugInspector} overlay subtree.
 *
 * @private
 * @param {Object3D} object - Scene node to inspect.
 * @return {boolean} `true` when the node is a debug overlay root.
 */
function _isDebugOverlayObject( object ) {

	return object !== null &&
		object !== undefined &&
		(
			object.isStudioDebugInspector === true ||
			( object.userData !== undefined && object.userData !== null && object.userData.isStudioDebugInspector === true )
		);

}

/**
 * Traverses `root` depth-first while skipping any {@link StudioDebugInspector} subtree.
 *
 * @private
 * @param {Object3D} root - Traversal starting node.
 * @param {Function} visitor - Callback invoked with `( object, effectiveVisible )`.
 * @param {boolean} [parentVisible=true] - Cumulative visibility of ancestors.
 */
function _traverseExcludingDebug( root, visitor, parentVisible = true ) {

	if ( ! root || _isDebugOverlayObject( root ) ) return;

	const effectiveVisible = parentVisible && root.visible !== false;
	visitor( root, effectiveVisible );

	const children = root.children;

	if ( ! children || children.length === 0 ) return;

	for ( let i = 0; i < children.length; i ++ ) {

		_traverseExcludingDebug( children[ i ], visitor, effectiveVisible );

	}

}

/**
 * Collects unique `Texture` references from a Three.js material (including `ShaderMaterial` uniforms).
 *
 * @private
 * @param {Material} material - Material to inspect.
 * @param {Set<Texture>} textureSet - Output set of unique textures.
 */
function _collectMaterialTextures( material, textureSet ) {

	if ( ! material || typeof material !== 'object' ) return;

	const keys = Object.keys( material );

	for ( let i = 0; i < keys.length; i ++ ) {

		const value = material[ keys[ i ] ];

		if ( value && typeof value === 'object' && value.isTexture === true ) {

			textureSet.add( value );

		}

	}

	if ( material.uniforms && typeof material.uniforms === 'object' ) {

		const uniformKeys = Object.keys( material.uniforms );

		for ( let i = 0; i < uniformKeys.length; i ++ ) {

			const uniform = material.uniforms[ uniformKeys[ i ] ];

			if ( ! uniform || ! uniform.value ) continue;

			const val = uniform.value;

			if ( val.isTexture === true ) {

				textureSet.add( val );

			} else if ( Array.isArray( val ) ) {

				for ( let j = 0; j < val.length; j ++ ) {

					if ( val[ j ] && val[ j ].isTexture === true ) {

						textureSet.add( val[ j ] );

					}

				}

			}

		}

	}

}

/**
 * Computes triangle and vertex counts for a single mesh, accounting for indexed buffers,
 * `drawRange`, and `InstancedMesh.count`.
 *
 * @private
 * @param {Mesh} mesh - Mesh or InstancedMesh to measure.
 * @return {{ triangles: number, vertices: number }} Triangle and vertex counts.
 */
function _measureMeshGeometry( mesh ) {

	const geometry = mesh.geometry;

	if ( ! geometry ) return { triangles: 0, vertices: 0 };

	const positionAttr = typeof geometry.getAttribute === 'function'
		? geometry.getAttribute( 'position' )
		: ( geometry.attributes ? geometry.attributes.position : null );

	if ( ! positionAttr ) return { triangles: 0, vertices: 0 };

	const instanceCount = mesh.isInstancedMesh === true ? Math.max( 0, mesh.count || 0 ) : 1;

	if ( instanceCount === 0 ) return { triangles: 0, vertices: 0 };

	const vertCount = positionAttr.count || 0;
	const drawStart = geometry.drawRange && Number.isFinite( geometry.drawRange.start )
		? Math.max( 0, geometry.drawRange.start )
		: 0;
	const drawCount = geometry.drawRange && geometry.drawRange.count !== undefined
		? Math.max( 0, geometry.drawRange.count )
		: Infinity;

	let primitiveVertices = 0;

	if ( geometry.index !== null && geometry.index !== undefined ) {

		const available = Math.max( 0, geometry.index.count - drawStart );
		primitiveVertices = Math.min( available, drawCount );

	} else {

		const available = Math.max( 0, vertCount - drawStart );
		primitiveVertices = Math.min( available, drawCount );

	}

	const triCount = Math.floor( primitiveVertices / 3 );

	return {
		triangles: triCount * instanceCount,
		vertices: vertCount * instanceCount
	};

}

/**
 * Estimates main-pass draw calls for a single visible renderable node.
 *
 * @private
 * @param {Object3D} object - Renderable scene object.
 * @return {number} Estimated draw call count.
 */
function _estimateObjectDrawCalls( object ) {

	if ( object.isInstancedMesh === true && ( object.count || 0 ) <= 0 ) return 0;

	if ( Array.isArray( object.material ) ) {

		const groups = object.geometry && Array.isArray( object.geometry.groups )
			? object.geometry.groups
			: null;

		if ( groups && groups.length > 0 ) return groups.length;

		return Math.max( 1, object.material.length );

	}

	return 1;

}

/**
 * Extracts normalized live renderer metrics from either a `WebGLRenderer` or `WebGPURenderer`.
 *
 * @private
 * @param {?Object} renderer - Optional Three.js renderer instance.
 * @return {?{ calls: number, triangles: number, geometries: number, textures: number }} Live telemetry or `null`.
 */
function _extractRendererInfo( renderer ) {

	if ( ! renderer || ! renderer.info || ! renderer.info.render ) return null;

	const render = renderer.info.render;
	const memory = renderer.info.memory || {};

	// WebGPURenderer tracks per-frame draw calls on `render.drawCalls`; WebGLRenderer uses `render.calls`.
	const calls = typeof render.drawCalls === 'number'
		? render.drawCalls
		: ( typeof render.calls === 'number' ? render.calls : 0 );

	return {
		calls,
		triangles: typeof render.triangles === 'number' ? render.triangles : 0,
		geometries: typeof memory.geometries === 'number' ? memory.geometries : 0,
		textures: typeof memory.textures === 'number' ? memory.textures : 0
	};

}

/**
 * Formats a numeric integer deterministically with comma thousands separators.
 *
 * @private
 * @param {number} value - Numeric value.
 * @return {string} Formatted integer string (e.g. `'18,420'`).
 */
function _formatInt( value ) {

	const n = Number.isFinite( value ) ? Math.round( value ) : 0;
	return String( n ).replace( /\B(?=(\d{3})+(?!\d))/g, ',' );

}

/**
 * Performs a pure, side-effect-free traversal of `scene` (automatically excluding any
 * {@link StudioDebugInspector} helper subtrees) and computes comprehensive scene-budget telemetry.
 *
 * Works identically on WebGL and WebGPU. When `renderer` is supplied and exposes
 * `renderer.info.render`, live frame draw-call and GPU memory stats are attached in `rendererInfo`.
 *
 * @param {?Object3D} scene - Target Three.js `Scene` or root `Object3D`.
 * @param {?Object} [renderer=null] - Optional `WebGLRenderer` or `WebGPURenderer` instance.
 * @return {{
 *   nodes: number,
 *   meshes: number,
 *   instancedMeshes: number,
 *   skinnedMeshes: number,
 *   lights: number,
 *   shadowLights: number,
 *   shadowCasters: number,
 *   shadowReceivers: number,
 *   cameras: number,
 *   bones: number,
 *   geometries: number,
 *   materials: number,
 *   textures: number,
 *   triangles: number,
 *   vertices: number,
 *   drawCallEstimate: number,
 *   rendererInfo: ?{ calls: number, triangles: number, geometries: number, textures: number }
 * }} Scene geometry, hierarchy, lighting, resource, and optional live renderer statistics.
 */
function collectSceneStats( scene, renderer = null ) {

	let nodes = 0;
	let meshes = 0;
	let instancedMeshes = 0;
	let skinnedMeshes = 0;
	let lights = 0;
	let shadowLights = 0;
	let shadowCasters = 0;
	let shadowReceivers = 0;
	let cameras = 0;
	let bones = 0;
	let triangles = 0;
	let vertices = 0;
	let drawCallEstimate = 0;

	const geometrySet = new Set();
	const materialSet = new Set();
	const textureSet = new Set();

	if ( scene ) {

		if ( scene.background && scene.background.isTexture === true ) {

			textureSet.add( scene.background );

		}

		if ( scene.environment && scene.environment.isTexture === true ) {

			textureSet.add( scene.environment );

		}

		_traverseExcludingDebug( scene, ( obj, effectiveVisible ) => {

			nodes ++;

			if ( obj.isMesh === true ) {

				meshes ++;

				if ( obj.isInstancedMesh === true ) instancedMeshes ++;
				if ( obj.isSkinnedMesh === true ) skinnedMeshes ++;
				if ( obj.castShadow === true ) shadowCasters ++;
				if ( obj.receiveShadow === true ) shadowReceivers ++;

				const measured = _measureMeshGeometry( obj );
				triangles += measured.triangles;
				vertices += measured.vertices;

				if ( effectiveVisible ) {

					drawCallEstimate += _estimateObjectDrawCalls( obj );

				}

			} else if ( obj.isLine === true || obj.isPoints === true || obj.isSprite === true ) {

				if ( effectiveVisible ) {

					drawCallEstimate += _estimateObjectDrawCalls( obj );

				}

			}

			if ( obj.isMesh === true || obj.isLine === true || obj.isPoints === true || obj.isSprite === true ) {

				if ( obj.geometry ) geometrySet.add( obj.geometry );

				if ( obj.material ) {

					if ( Array.isArray( obj.material ) ) {

						for ( let i = 0; i < obj.material.length; i ++ ) {

							const mat = obj.material[ i ];

							if ( mat ) {

								materialSet.add( mat );
								_collectMaterialTextures( mat, textureSet );

							}

						}

					} else {

						materialSet.add( obj.material );
						_collectMaterialTextures( obj.material, textureSet );

					}

				}

			}

			if ( obj.isLight === true ) {

				lights ++;
				if ( obj.castShadow === true ) shadowLights ++;

			}

			if ( obj.isCamera === true ) cameras ++;
			if ( obj.isBone === true ) bones ++;

		} );

	}

	return {
		nodes,
		meshes,
		instancedMeshes,
		skinnedMeshes,
		lights,
		shadowLights,
		shadowCasters,
		shadowReceivers,
		cameras,
		bones,
		geometries: geometrySet.size,
		materials: materialSet.size,
		textures: textureSet.size,
		triangles,
		vertices,
		drawCallEstimate,
		rendererInfo: _extractRendererInfo( renderer )
	};

}

/**
 * Formats a stats object produced by {@link collectSceneStats} into a clean multi-line
 * monospace HUD overlay summary string.
 *
 * @param {?Object} stats - Scene telemetry object from {@link collectSceneStats}.
 * @return {string} Multi-line monospace telemetry string.
 */
function formatSceneStatsText( stats ) {

	const s = stats || {};
	const lightLabel = typeof s.shadowLights === 'number'
		? `Lights: ${ _formatInt( s.lights ) } (${ _formatInt( s.shadowLights ) } shadow)`
		: `Lights: ${ _formatInt( s.lights ) }`;

	const lines = [
		`Meshes: ${ _formatInt( s.meshes ) } | Tris: ${ _formatInt( s.triangles ) } | ${ lightLabel } | Bones: ${ _formatInt( s.bones ) } | Est. Calls: ${ _formatInt( s.drawCallEstimate ) }`,
		`Verts: ${ _formatInt( s.vertices ) } | Geos: ${ _formatInt( s.geometries ) } | Mats: ${ _formatInt( s.materials ) } | Tex: ${ _formatInt( s.textures ) } | Shadows: ${ _formatInt( s.shadowCasters ) } cast / ${ _formatInt( s.shadowReceivers ) } recv`,
		`Nodes: ${ _formatInt( s.nodes ) } | Instanced: ${ _formatInt( s.instancedMeshes ) } | Skinned: ${ _formatInt( s.skinnedMeshes ) } | Cameras: ${ _formatInt( s.cameras ) }`
	];

	if ( s.rendererInfo ) {

		const r = s.rendererInfo;
		lines.push(
			`GPU Live: Calls: ${ _formatInt( r.calls ) } | Tris: ${ _formatInt( r.triangles ) } | Geos: ${ _formatInt( r.geometries ) } | Tex: ${ _formatInt( r.textures ) }`
		);

	}

	return lines.join( '\n' );

}

/**
 * Walks up a bone chain to locate the highest ancestor `Bone`.
 *
 * @private
 * @param {Bone} bone - Starting bone.
 * @return {Bone} Root bone of the hierarchy.
 */
function _findBoneHierarchyRoot( bone ) {

	let current = bone;

	while ( current.parent && current.parent.isBone === true ) {

		current = current.parent;

	}

	return current;

}

/**
 * Returns `true` if `object` or any of its descendants is a `Bone`.
 *
 * @private
 * @param {Object3D} object - Subtree root to check.
 * @return {boolean} Whether the subtree contains bones.
 */
function _subtreeHasBones( object ) {

	if ( ! object ) return false;
	if ( object.isBone === true ) return true;
	if ( object.bones && object.bones.hips && object.bones.hips.isBone === true ) return true;

	const children = object.children;

	if ( ! children ) return false;

	for ( let i = 0; i < children.length; i ++ ) {

		if ( _subtreeHasBones( children[ i ] ) ) return true;

	}

	return false;

}

/**
 * Classifies an `Object3D` as an IK target (`'target'`), pole vector (`'pole'`), or `null`.
 *
 * @private
 * @param {Object3D} object - Scene node to inspect.
 * @return {?string} `'target'`, `'pole'`, or `null`.
 */
function _classifyIKNode( object ) {

	if ( object.isMesh === true || object.isLight === true || object.isCamera === true || object.isBone === true ) {

		return null;

	}

	if ( object.userData ) {

		if ( object.userData.isIKTarget === true ) return 'target';
		if ( object.userData.isIKPole === true ) return 'pole';

	}

	const name = object.name || '';

	if ( /^Target(Hand|Foot|LookAt)/i.test( name ) ) return 'target';
	if ( /^Pole(Elbow|Knee)/i.test( name ) ) return 'pole';

	return null;

}

/**
 * Builds a lightweight wireframe crosshair/diamond `LineSegments` gizmo for an IK target or pole.
 *
 * @private
 * @param {Object3D} targetObject - IK target or pole node to track.
 * @param {string} kind - `'target'` or `'pole'`.
 * @return {LineSegments} Updatable and disposable IK gizmo helper.
 */
function _createIKGizmo( targetObject, kind ) {

	const isPole = kind === 'pole';
	const r = isPole ? 0.055 : 0.07;

	// Octahedron wireframe (12 edges) + 3-axis crosshair for targets
	const positions = [
		// Octahedron diamond
		0, r, 0, r, 0, 0,
		0, r, 0, - r, 0, 0,
		0, r, 0, 0, 0, r,
		0, r, 0, 0, 0, - r,
		0, - r, 0, r, 0, 0,
		0, - r, 0, - r, 0, 0,
		0, - r, 0, 0, 0, r,
		0, - r, 0, 0, 0, - r,
		r, 0, 0, 0, 0, r,
		0, 0, r, - r, 0, 0,
		- r, 0, 0, 0, 0, - r,
		0, 0, - r, r, 0, 0
	];

	if ( ! isPole ) {

		const cross = r * 1.45;
		positions.push(
			- cross, 0, 0, cross, 0, 0,
			0, - cross, 0, 0, cross, 0,
			0, 0, - cross, 0, 0, cross
		);

	}

	const geometry = new BufferGeometry();
	geometry.setAttribute( 'position', new Float32BufferAttribute( positions, 3 ) );

	const material = new LineBasicMaterial( {
		color: isPole ? _IK_COLOR_POLE : _IK_COLOR_TARGET,
		depthTest: false,
		depthWrite: false,
		toneMapped: false,
		transparent: true,
		opacity: 0.9
	} );

	const gizmo = new LineSegments( geometry, material );
	gizmo.name = ( isPole ? 'IKPoleGizmo_' : 'IKTargetGizmo_' ) + ( targetObject.name || targetObject.uuid );
	gizmo.userData.isIKGizmo = true;
	gizmo.userData.ikKind = kind;
	gizmo.userData.targetObject = targetObject;

	gizmo.update = function () {

		targetObject.updateWorldMatrix( true, false );
		_v1.setFromMatrixPosition( targetObject.matrixWorld );
		gizmo.position.copy( _v1 );
		gizmo.updateMatrixWorld( true );

	};

	gizmo.dispose = function () {

		geometry.dispose();
		material.dispose();

	};

	gizmo.update();

	return gizmo;

}

/**
 * Synchronizes a shadow-casting light's shadow camera matrices cleanly before updating its `CameraHelper`.
 *
 * @private
 * @param {Light} light - Shadow-casting light.
 */
function _syncShadowCamera( light ) {

	light.updateWorldMatrix( true, false );

	if ( light.target ) {

		light.target.updateWorldMatrix( true, false );

		if ( light.shadow && typeof light.shadow.updateMatrices === 'function' ) {

			light.shadow.updateMatrices( light );

		}

	} else if ( light.shadow && light.shadow.camera ) {

		// PointLight shadows have no `.target`; sync world position safely without calling LightShadow.updateMatrices().
		_v1.setFromMatrixPosition( light.matrixWorld );
		light.shadow.camera.position.copy( _v1 );
		light.shadow.camera.updateMatrixWorld( true );

	}

}

/**
 * Collects top-level named props and characters eligible for wireframe `Box3Helper` bounds.
 * Unwraps `InteriorDecorator` furnished studio roots to highlight individual props/fixtures.
 *
 * @private
 * @param {Object3D} scene - Target scene.
 * @return {Array<Object3D>} Candidate objects for bounding box wireframes.
 */
function _collectBoundsTargets( scene ) {

	const targets = [];

	if ( ! scene || ! Array.isArray( scene.children ) ) return targets;

	for ( let i = 0; i < scene.children.length; i ++ ) {

		const child = scene.children[ i ];

		if ( _isDebugOverlayObject( child ) ) continue;
		if ( child.isLight === true || child.isCamera === true || child.isStudioLightRig === true ) continue;

		if ( child.userData && child.userData.studioPreset ) {

			for ( let j = 0; j < child.children.length; j ++ ) {

				const section = child.children[ j ];
				const sectionName = section.name || '';

				if ( /_(Props|Fixtures)$/i.test( sectionName ) ) {

					for ( let k = 0; k < section.children.length; k ++ ) {

						const prop = section.children[ k ];

						if ( _isDebugOverlayObject( prop ) ) continue;
						if ( prop.userData && prop.userData.isFloorCovering === true ) continue;

						if ( typeof prop.name === 'string' && prop.name.trim().length > 0 ) {

							targets.push( prop );

						}

					}

				}

			}

			continue;

		}

		if ( typeof child.name === 'string' && child.name.trim().length > 0 ) {

			targets.push( child );

		}

	}

	return targets;

}

/**
 * Disposes all child helpers inside a layer `Group` and clears the group.
 *
 * @private
 * @param {Group} group - Layer container group.
 */
function _disposeGroupHelpers( group ) {

	for ( let i = 0; i < group.children.length; i ++ ) {

		const child = group.children[ i ];

		if ( typeof child.dispose === 'function' ) {

			child.dispose();

		} else {

			if ( child.geometry && typeof child.geometry.dispose === 'function' ) {

				child.geometry.dispose();

			}

			if ( child.material ) {

				if ( Array.isArray( child.material ) ) {

					for ( let j = 0; j < child.material.length; j ++ ) {

						if ( child.material[ j ] && typeof child.material[ j ].dispose === 'function' ) {

							child.material[ j ].dispose();

						}

					}

				} else if ( typeof child.material.dispose === 'function' ) {

					child.material.dispose();

				}

			}

		}

	}

	group.clear();

}

/**
 * Drop-in studio scene debugger & budget telemetry inspector extending `Group`.
 *
 * Visualizes studio lights, shadow frustums, character skeletons, IK targets/poles,
 * secondary camera frustums, named prop/character bounds, and a subtle studio grid/axes
 * identically on WebGL and WebGPU renderers, while automatically excluding its own
 * helper meshes from {@link collectSceneStats} and {@link StudioDebugInspector#getStats}.
 *
 * @augments Group
 */
class StudioDebugInspector extends Group {

	/**
	 * Constructs a new studio debug inspector for `scene`.
	 *
	 * @param {Object3D} scene - Target Three.js `Scene` or root `Object3D` to inspect.
	 * @param {Object} [options={}] - Initial layer visibility and grid configuration.
	 * @param {boolean} [options.showLights=true] - Show light gizmo helpers.
	 * @param {boolean} [options.showShadowFrustums=false] - Show shadow camera frustum wireframes.
	 * @param {boolean} [options.showSkeletons=true] - Show skeleton and IK target/pole helpers.
	 * @param {boolean} [options.showCameraFrustums=true] - Show secondary scene camera frustums.
	 * @param {boolean} [options.showBounds=false] - Show `Box3Helper` bounds around top-level named props and characters.
	 * @param {boolean} [options.showGrid=false] - Show subtle studio floor `GridHelper` and `AxesHelper`.
	 * @param {number} [options.gridSize=20] - Studio floor grid size in meters.
	 * @param {number} [options.gridDivisions=20] - Studio floor grid subdivision count.
	 * @param {?Camera} [options.activeCamera=null] - Optional active viewport camera to exclude from camera frustum helpers.
	 * @param {number} [options.lightHelperSize=0.5] - Reference scale for directional/point/hemisphere light helpers.
	 */
	constructor( scene, options = {} ) {

		super();

		/**
		 * This flag can be used for type testing and scene-stats exclusion.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isStudioDebugInspector = true;

		this.type = 'StudioDebugInspector';
		this.name = options.name !== undefined ? options.name : 'StudioDebugInspector';
		this.userData.isStudioDebugInspector = true;

		/**
		 * Target scene being inspected.
		 *
		 * @type {?Object3D}
		 */
		this.targetScene = scene || null;

		/**
		 * Active viewport camera excluded from `cameraHelpersGroup`.
		 *
		 * @type {?Camera}
		 */
		this.activeCamera = options.activeCamera || null;

		/**
		 * Reference size for directional, point, and hemisphere light helpers.
		 *
		 * @type {number}
		 * @default 0.5
		 */
		this.lightHelperSize = options.lightHelperSize !== undefined ? Math.max( 0.05, options.lightHelperSize ) : 0.5;

		/**
		 * Studio floor grid size in meters.
		 *
		 * @type {number}
		 * @default 20
		 */
		this.gridSize = options.gridSize !== undefined ? options.gridSize : 20;

		/**
		 * Studio floor grid division count.
		 *
		 * @type {number}
		 * @default 20
		 */
		this.gridDivisions = options.gridDivisions !== undefined ? options.gridDivisions : 20;

		const showSkeletons = options.showSkeletons !== undefined ? Boolean( options.showSkeletons ) : true;

		/**
		 * Current visibility state for each debug overlay layer.
		 *
		 * @type {{
		 *   lights: boolean,
		 *   shadowFrustums: boolean,
		 *   skeletons: boolean,
		 *   ik: boolean,
		 *   cameraFrustums: boolean,
		 *   bounds: boolean,
		 *   grid: boolean
		 * }}
		 */
		this.layers = {
			lights: options.showLights !== undefined ? Boolean( options.showLights ) : true,
			shadowFrustums: options.showShadowFrustums !== undefined ? Boolean( options.showShadowFrustums ) : false,
			skeletons: showSkeletons,
			ik: options.showIK !== undefined ? Boolean( options.showIK ) : showSkeletons,
			cameraFrustums: options.showCameraFrustums !== undefined ? Boolean( options.showCameraFrustums ) : true,
			bounds: options.showBounds !== undefined ? Boolean( options.showBounds ) : false,
			grid: options.showGrid !== undefined ? Boolean( options.showGrid ) : false
		};

		/**
		 * Sub-group holding light gizmo helpers (`DirectionalLightHelper`, `SpotLightHelper`,
		 * `PointLightHelper`, `HemisphereLightHelper`, `RectAreaLightHelper`).
		 *
		 * @type {Group}
		 */
		this.lightHelpersGroup = new Group();
		this.lightHelpersGroup.name = 'DebugLightHelpers';

		/**
		 * Sub-group holding `CameraHelper` wireframes for shadow-casting lights.
		 *
		 * @type {Group}
		 */
		this.shadowFrustumsGroup = new Group();
		this.shadowFrustumsGroup.name = 'DebugShadowFrustums';

		/**
		 * Sub-group holding `SkeletonHelper` overlays for character rigs and skinned meshes.
		 *
		 * @type {Group}
		 */
		this.skeletonHelpersGroup = new Group();
		this.skeletonHelpersGroup.name = 'DebugSkeletonHelpers';

		/**
		 * Sub-group holding wireframe gizmos for IK targets and pole vectors.
		 *
		 * @type {Group}
		 */
		this.ikHelpersGroup = new Group();
		this.ikHelpersGroup.name = 'DebugIKHelpers';

		/**
		 * Sub-group holding `CameraHelper` wireframes for secondary scene cameras.
		 *
		 * @type {Group}
		 */
		this.cameraHelpersGroup = new Group();
		this.cameraHelpersGroup.name = 'DebugCameraHelpers';

		/**
		 * Sub-group holding `Box3Helper` wireframes around top-level named props and characters.
		 *
		 * @type {Group}
		 */
		this.boundsHelpersGroup = new Group();
		this.boundsHelpersGroup.name = 'DebugBoundsHelpers';

		/**
		 * Subtle dark studio floor grid helper with embedded world origin `AxesHelper`.
		 *
		 * @type {GridHelper}
		 */
		this.gridHelper = new GridHelper( this.gridSize, this.gridDivisions, 0x3f4756, 0x262b35 );
		this.gridHelper.name = 'DebugGridHelper';

		const axesSize = Math.min( 2.0, Math.max( 0.5, this.gridSize * 0.1 ) );

		/**
		 * World origin axes helper attached to {@link StudioDebugInspector#gridHelper}.
		 *
		 * @type {AxesHelper}
		 */
		this.axesHelper = new AxesHelper( axesSize );
		this.axesHelper.name = 'DebugAxesHelper';
		this.gridHelper.add( this.axesHelper );

		this.add(
			this.lightHelpersGroup,
			this.shadowFrustumsGroup,
			this.skeletonHelpersGroup,
			this.ikHelpersGroup,
			this.cameraHelpersGroup,
			this.boundsHelpersGroup,
			this.gridHelper
		);

		/**
		 * Flat list of dynamic helper update descriptors rebuilt on {@link StudioDebugInspector#rebuild}.
		 *
		 * @private
		 * @type {Array<Object>}
		 */
		this._updatableHelpers = [];

		/**
		 * Internal disposal guard for idempotent {@link StudioDebugInspector#dispose}.
		 *
		 * @private
		 * @type {boolean}
		 */
		this._disposed = false;

		this._applyLayerVisibility();

		if ( this.targetScene ) {

			this.rebuild( this.activeCamera );

		}

	}

	/**
	 * Applies `this.layers` boolean visibility flags to all overlay sub-groups without rebuilding.
	 *
	 * @private
	 */
	_applyLayerVisibility() {

		this.lightHelpersGroup.visible = this.layers.lights;
		this.shadowFrustumsGroup.visible = this.layers.shadowFrustums;
		this.skeletonHelpersGroup.visible = this.layers.skeletons;
		this.ikHelpersGroup.visible = this.layers.ik;
		this.cameraHelpersGroup.visible = this.layers.cameraFrustums;
		this.boundsHelpersGroup.visible = this.layers.bounds;
		this.gridHelper.visible = this.layers.grid;

	}

	/**
	 * Disposes and clears all dynamically rebuilt helper sub-groups while keeping the grid intact.
	 *
	 * @private
	 */
	_clearDynamicHelpers() {

		_disposeGroupHelpers( this.lightHelpersGroup );
		_disposeGroupHelpers( this.shadowFrustumsGroup );
		_disposeGroupHelpers( this.skeletonHelpersGroup );
		_disposeGroupHelpers( this.ikHelpersGroup );
		_disposeGroupHelpers( this.cameraHelpersGroup );
		_disposeGroupHelpers( this.boundsHelpersGroup );
		this._updatableHelpers.length = 0;

	}

	/**
	 * Traverses {@link StudioDebugInspector#targetScene} (ignoring itself and any other
	 * `StudioDebugInspector` subtrees) and populates light, shadow frustum, skeleton, IK,
	 * secondary camera frustum, and bounding-box helper sub-groups.
	 *
	 * @param {?Camera} [activeCamera] - Optional active viewport camera to exclude from `cameraHelpersGroup`.
	 *   Pass `null` to clear a previously excluded camera; omit to retain the current `activeCamera`.
	 * @return {StudioDebugInspector} A reference to this inspector.
	 */
	rebuild( activeCamera ) {

		if ( this._disposed ) return this;

		if ( activeCamera !== undefined ) {

			this.activeCamera = activeCamera;

		}

		this._clearDynamicHelpers();

		const scene = this.targetScene;

		if ( ! scene ) {

			this._applyLayerVisibility();
			return this;

		}

		scene.updateMatrixWorld( true );

		const seenBoneRoots = new Set();
		const excludedCamera = this.activeCamera;

		_traverseExcludingDebug( scene, ( obj ) => {

			// 1. Lights & Shadow Frustums
			if ( obj.isLight === true ) {

				let lightHelper = null;

				if ( obj.isDirectionalLight === true ) {

					lightHelper = new DirectionalLightHelper( obj, this.lightHelperSize );
					this._updatableHelpers.push( { kind: 'light', helper: lightHelper } );

				} else if ( obj.isSpotLight === true ) {

					lightHelper = new SpotLightHelper( obj );
					this._updatableHelpers.push( { kind: 'light', helper: lightHelper } );

				} else if ( obj.isPointLight === true ) {

					lightHelper = new PointLightHelper( obj, this.lightHelperSize * 0.5 );
					this._updatableHelpers.push( { kind: 'light', helper: lightHelper } );

				} else if ( obj.isHemisphereLight === true ) {

					lightHelper = new HemisphereLightHelper( obj, this.lightHelperSize );
					this._updatableHelpers.push( { kind: 'light', helper: lightHelper } );

				} else if ( obj.isRectAreaLight === true ) {

					lightHelper = new RectAreaLightHelper( obj );
					this._updatableHelpers.push( { kind: 'rectAreaLight', helper: lightHelper, light: obj } );

				}

				if ( lightHelper !== null ) {

					lightHelper.name = 'LightHelper_' + ( obj.name || obj.uuid );
					this.lightHelpersGroup.add( lightHelper );

				}

				if ( obj.castShadow === true && obj.shadow && obj.shadow.camera ) {

					_syncShadowCamera( obj );

					const shadowHelper = new CameraHelper( obj.shadow.camera );
					shadowHelper.setColors(
						_shadowColorFrustum,
						_shadowColorCone,
						_shadowColorUp,
						_shadowColorTarget,
						_shadowColorCross
					);
					shadowHelper.name = 'ShadowFrustum_' + ( obj.name || obj.uuid );
					this.shadowFrustumsGroup.add( shadowHelper );
					this._updatableHelpers.push( { kind: 'shadowCamera', helper: shadowHelper, light: obj } );

				}

			}

			// 2. Skeleton Bone Roots (SkinnedMeshes, Bone roots, and character rigs with `bones.hips`)
			if ( obj.isBone === true && ( ! obj.parent || obj.parent.isBone !== true ) ) {

				seenBoneRoots.add( obj );

			} else if ( obj.isSkinnedMesh === true && obj.skeleton && Array.isArray( obj.skeleton.bones ) && obj.skeleton.bones.length > 0 ) {

				seenBoneRoots.add( _findBoneHierarchyRoot( obj.skeleton.bones[ 0 ] ) );

			} else if ( obj.bones && obj.bones.hips && obj.bones.hips.isBone === true ) {

				seenBoneRoots.add( _findBoneHierarchyRoot( obj.bones.hips ) );

			}

			// 3. IK Targets & Pole Vectors
			const ikKind = _classifyIKNode( obj );

			if ( ikKind !== null ) {

				const ikGizmo = _createIKGizmo( obj, ikKind );
				this.ikHelpersGroup.add( ikGizmo );
				this._updatableHelpers.push( { kind: 'ik', helper: ikGizmo } );

			}

			// 4. Secondary Scene Cameras (excluding active viewport camera)
			if ( obj.isCamera === true && obj !== excludedCamera ) {

				obj.updateWorldMatrix( true, false );

				if ( typeof obj.updateProjectionMatrix === 'function' ) {

					obj.updateProjectionMatrix();

				}

				const camHelper = new CameraHelper( obj );
				camHelper.name = 'CameraHelper_' + ( obj.name || obj.uuid );
				this.cameraHelpersGroup.add( camHelper );
				this._updatableHelpers.push( { kind: 'camera', helper: camHelper, camera: obj } );

			}

		} );

		// Build deduplicated SkeletonHelpers for all discovered bone roots
		for ( const boneRoot of seenBoneRoots ) {

			boneRoot.updateWorldMatrix( true, true );
			const skelHelper = new SkeletonHelper( boneRoot );
			skelHelper.setColors( _skeletonColorRoot, _skeletonColorTip );
			skelHelper.name = 'SkeletonHelper_' + ( boneRoot.parent && boneRoot.parent.name ? boneRoot.parent.name : ( boneRoot.name || boneRoot.uuid ) );
			this.skeletonHelpersGroup.add( skelHelper );
			this._updatableHelpers.push( { kind: 'skeleton', helper: skelHelper } );

		}

		// 5. Crisp Box3Helper Wireframes Around Top-Level Named Props & Characters
		const boundsTargets = _collectBoundsTargets( scene );

		for ( let i = 0; i < boundsTargets.length; i ++ ) {

			const target = boundsTargets[ i ];
			target.updateWorldMatrix( true, true );
			const box = new Box3().setFromObject( target );

			if ( box.isEmpty() ) continue;

			const color = _subtreeHasBones( target ) ? _BOUNDS_COLOR_CHARACTER : _BOUNDS_COLOR_PROP;
			const boxHelper = new Box3Helper( box, color );
			boxHelper.name = 'BoundsHelper_' + target.name;
			boxHelper.updateMatrixWorld( true );
			this.boundsHelpersGroup.add( boxHelper );
			this._updatableHelpers.push( { kind: 'bounds', helper: boxHelper, target, box } );

		}

		this._applyLayerVisibility();
		this.update();

		return this;

	}

	/**
	 * Toggles any subset of debug overlay layers cleanly without rebuilding helpers.
	 *
	 * @param {Object} [visibility={}] - Partial layer visibility map.
	 * @param {boolean} [visibility.lights] - Toggle light gizmos.
	 * @param {boolean} [visibility.shadowFrustums] - Toggle shadow frustum wireframes.
	 * @param {boolean} [visibility.skeletons] - Toggle skeleton (and by default IK) helpers.
	 * @param {boolean} [visibility.ik] - Optional independent toggle for IK target/pole gizmos.
	 * @param {boolean} [visibility.cameraFrustums] - Toggle secondary camera frustums.
	 * @param {boolean} [visibility.bounds] - Toggle top-level prop/character `Box3Helper` wireframes.
	 * @param {boolean} [visibility.grid] - Toggle studio floor `GridHelper` + `AxesHelper`.
	 * @return {StudioDebugInspector} A reference to this inspector.
	 */
	setLayerVisibility( visibility = {} ) {

		if ( this._disposed || ! visibility || typeof visibility !== 'object' ) return this;

		if ( visibility.lights !== undefined ) this.layers.lights = Boolean( visibility.lights );
		if ( visibility.shadowFrustums !== undefined ) this.layers.shadowFrustums = Boolean( visibility.shadowFrustums );

		if ( visibility.skeletons !== undefined ) {

			this.layers.skeletons = Boolean( visibility.skeletons );

			if ( visibility.ik === undefined ) {

				this.layers.ik = this.layers.skeletons;

			}

		}

		if ( visibility.ik !== undefined ) this.layers.ik = Boolean( visibility.ik );
		if ( visibility.cameraFrustums !== undefined ) this.layers.cameraFrustums = Boolean( visibility.cameraFrustums );
		if ( visibility.bounds !== undefined ) this.layers.bounds = Boolean( visibility.bounds );
		if ( visibility.grid !== undefined ) this.layers.grid = Boolean( visibility.grid );

		this._applyLayerVisibility();
		this.update();

		return this;

	}

	/**
	 * Updates all active (visible) Three.js helpers cleanly each frame without per-frame allocations.
	 *
	 * @return {StudioDebugInspector} A reference to this inspector.
	 */
	update() {

		if ( this._disposed || this.visible === false ) return this;

		const list = this._updatableHelpers;

		for ( let i = 0; i < list.length; i ++ ) {

			const entry = list[ i ];

			switch ( entry.kind ) {

				case 'light':

					if ( this.lightHelpersGroup.visible === true ) {

						entry.helper.update();

					}

					break;

				case 'rectAreaLight':

					if ( this.lightHelpersGroup.visible === true ) {

						entry.light.updateWorldMatrix( true, false );
						entry.helper.updateMatrixWorld( true );

					}

					break;

				case 'shadowCamera':

					if ( this.shadowFrustumsGroup.visible === true ) {

						_syncShadowCamera( entry.light );
						entry.helper.update();

					}

					break;

				case 'skeleton':

					if ( this.skeletonHelpersGroup.visible === true ) {

						entry.helper.root.updateWorldMatrix( true, true );
						entry.helper.updateMatrixWorld( true );

					}

					break;

				case 'ik':

					if ( this.ikHelpersGroup.visible === true ) {

						entry.helper.update();

					}

					break;

				case 'camera':

					if ( this.cameraHelpersGroup.visible === true ) {

						entry.camera.updateWorldMatrix( true, false );
						entry.helper.update();

					}

					break;

				case 'bounds':

					if ( this.boundsHelpersGroup.visible === true ) {

						entry.target.updateWorldMatrix( true, true );
						entry.box.setFromObject( entry.target );
						entry.helper.updateMatrixWorld( true );

					}

					break;

			}

		}

		return this;

	}

	/**
	 * Collects live scene budget statistics for {@link StudioDebugInspector#targetScene},
	 * excluding this debug overlay's own helper geometry.
	 *
	 * @param {?Object} [renderer=null] - Optional `WebGLRenderer` or `WebGPURenderer` instance.
	 * @return {Object} Scene telemetry object from {@link collectSceneStats}.
	 */
	getStats( renderer = null ) {

		return collectSceneStats( this.targetScene, renderer );

	}

	/**
	 * Disposes all helper geometries and materials, clears all overlay layers,
	 * and removes this inspector cleanly from its parent. Idempotent.
	 */
	dispose() {

		if ( this._disposed ) return;
		this._disposed = true;

		this._clearDynamicHelpers();

		if ( this.axesHelper ) {

			this.axesHelper.dispose();
			this.axesHelper.removeFromParent();

		}

		if ( this.gridHelper ) {

			this.gridHelper.dispose();
			this.gridHelper.removeFromParent();

		}

		this.removeFromParent();
		super.dispose();

	}

}

export {
	StudioDebugInspector,
	collectSceneStats,
	formatSceneStatsText
};
