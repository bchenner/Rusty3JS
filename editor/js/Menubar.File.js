import { UIPanel, UIRow, UIHorizontalRule } from './libs/ui.js';
import { FileLoader, PropertyBinding } from 'three';

import { fromGreyboxJSON, toGreyboxJSON } from 'three/addons/scene/GreyboxSetAdapter.js';
import { SceneLayer } from 'three/addons/scene/SceneLayer.js';

import { AddObjectCommand } from './commands/AddObjectCommand.js';

function MenubarFile( editor ) {

	const strings = editor.strings;

	const saveArrayBuffer = editor.utils.saveArrayBuffer;
	const saveString = editor.utils.saveString;

	const container = new UIPanel();
	container.setClass( 'menu' );

	const title = new UIPanel();
	title.setClass( 'title' );
	title.setTextContent( strings.getKey( 'menubar/file' ) );
	container.add( title );

	const options = new UIPanel();
	options.setClass( 'options' );
	container.add( options );

	// New Project

	const newProjectSubmenuTitle = new UIRow().setTextContent( strings.getKey( 'menubar/file/new' ) ).addClass( 'option' ).addClass( 'submenu-title' );
	newProjectSubmenuTitle.onMouseOver( function () {

		const { top, right } = this.dom.getBoundingClientRect();
		const { paddingTop } = getComputedStyle( this.dom );
		newProjectSubmenu.setLeft( right + 'px' );
		newProjectSubmenu.setTop( top - parseFloat( paddingTop ) + 'px' );
		newProjectSubmenu.setDisplay( 'block' );

	} );
	newProjectSubmenuTitle.onMouseOut( function () {

		newProjectSubmenu.setDisplay( 'none' );

	} );
	options.add( newProjectSubmenuTitle );

	const newProjectSubmenu = new UIPanel().setPosition( 'fixed' ).addClass( 'options' ).setDisplay( 'none' );
	newProjectSubmenuTitle.add( newProjectSubmenu );

	// New Project / Empty

	let option = new UIRow().setTextContent( strings.getKey( 'menubar/file/new/empty' ) ).setClass( 'option' );
	option.onClick( function () {

		if ( confirm( strings.getKey( 'prompt/file/open' ) ) ) {

			editor.clear();

		}

	} );
	newProjectSubmenu.add( option );

	//

	newProjectSubmenu.add( new UIHorizontalRule() );

	// New Project / ...

	const examples = [
		{ title: 'menubar/file/new/Arkanoid', file: 'arkanoid.app.json' },
		{ title: 'menubar/file/new/Camera', file: 'camera.app.json' },
		{ title: 'menubar/file/new/Particles', file: 'particles.app.json' },
		{ title: 'menubar/file/new/Pong', file: 'pong.app.json' },
		{ title: 'menubar/file/new/Shaders', file: 'shaders.app.json' }
	];

	const loader = new FileLoader();

	for ( let i = 0; i < examples.length; i ++ ) {

		( function ( i ) {

			const example = examples[ i ];

			const option = new UIRow();
			option.setClass( 'option' );
			option.setTextContent( strings.getKey( example.title ) );
			option.onClick( function () {

				if ( confirm( strings.getKey( 'prompt/file/open' ) ) ) {

					loader.load( 'examples/' + example.file, function ( text ) {

						editor.clear();
						editor.fromJSON( JSON.parse( text ) );

					} );

				}

			} );
			newProjectSubmenu.add( option );

		} )( i );

	}

	// Open

	const openProjectForm = document.createElement( 'form' );
	openProjectForm.style.display = 'none';
	document.body.appendChild( openProjectForm );

	const openProjectInput = document.createElement( 'input' );
	openProjectInput.multiple = false;
	openProjectInput.type = 'file';
	openProjectInput.accept = '.json';
	openProjectInput.addEventListener( 'change', async function () {

		const file = openProjectInput.files[ 0 ];

		if ( file === undefined ) return;

		try {

			const json = JSON.parse( await file.text() );

			async function onEditorCleared() {

				await editor.fromJSON( json );

				editor.signals.editorCleared.remove( onEditorCleared );

			}

			editor.signals.editorCleared.add( onEditorCleared );

			editor.clear();

		} catch ( e ) {

			alert( strings.getKey( 'prompt/file/failedToOpenProject' ) );
			console.error( e );

		} finally {

			form.reset();

		}

	} );

	openProjectForm.appendChild( openProjectInput );

	option = new UIRow()
		.addClass( 'option' )
		.setTextContent( strings.getKey( 'menubar/file/open' ) )
		.onClick( function () {

			if ( confirm( strings.getKey( 'prompt/file/open' ) ) ) {

				openProjectInput.click();

			}

		} );

	options.add( option );

	// Save

	option = new UIRow()
		.addClass( 'option' )
		.setTextContent( strings.getKey( 'menubar/file/save' ) )
		.onClick( function () {

			const json = editor.toJSON();
			const blob = new Blob( [ JSON.stringify( json ) ], { type: 'application/json' } );
			editor.utils.save( blob, 'project.json' );

		} );

	options.add( option );

	//

	options.add( new UIHorizontalRule() );

	// Import

	const form = document.createElement( 'form' );
	form.style.display = 'none';
	document.body.appendChild( form );

	const fileInput = document.createElement( 'input' );
	fileInput.multiple = true;
	fileInput.type = 'file';
	fileInput.addEventListener( 'change', function () {

		editor.loader.loadFiles( fileInput.files );
		form.reset();

	} );
	form.appendChild( fileInput );

	option = new UIRow();
	option.setClass( 'option' );
	option.setTextContent( strings.getKey( 'menubar/file/import' ) );
	option.onClick( function () {

		fileInput.click();

	} );
	options.add( option );

	// Export

	const fileExportSubmenuTitle = new UIRow().setTextContent( strings.getKey( 'menubar/file/export' ) ).addClass( 'option' ).addClass( 'submenu-title' );
	fileExportSubmenuTitle.onMouseOver( function () {

		const { top, right } = this.dom.getBoundingClientRect();
		const { paddingTop } = getComputedStyle( this.dom );
		fileExportSubmenu.setLeft( right + 'px' );
		fileExportSubmenu.setTop( top - parseFloat( paddingTop ) + 'px' );
		fileExportSubmenu.setDisplay( 'block' );

	} );
	fileExportSubmenuTitle.onMouseOut( function () {

		fileExportSubmenu.setDisplay( 'none' );

	} );
	options.add( fileExportSubmenuTitle );

	const fileExportSubmenu = new UIPanel().setPosition( 'fixed' ).addClass( 'options' ).setDisplay( 'none' );
	fileExportSubmenuTitle.add( fileExportSubmenu );

	// Export DRC

	option = new UIRow();
	option.setClass( 'option' );
	option.setTextContent( 'DRC' );
	option.onClick( async function () {

		const object = editor.selected;

		if ( object === null || object.isMesh === undefined ) {

			alert( strings.getKey( 'prompt/file/export/noMeshSelected' ) );
			return;

		}

		const { DRACOExporter } = await import( 'three/addons/exporters/DRACOExporter.js' );

		const exporter = new DRACOExporter();

		const options = {
			decodeSpeed: 5,
			encodeSpeed: 5,
			encoderMethod: DRACOExporter.MESH_EDGEBREAKER_ENCODING,
			quantization: [ 16, 8, 8, 8, 8 ],
			exportUvs: true,
			exportNormals: true,
			exportColor: object.geometry.hasAttribute( 'color' )
		};

		const result = await exporter.parseAsync( object, options );
		saveArrayBuffer( result, 'model.drc' );

	} );
	fileExportSubmenu.add( option );

	// Export GLB

	option = new UIRow();
	option.setClass( 'option' );
	option.setTextContent( 'GLB' );
	option.onClick( async function () {

		const scene = editor.scene;

		if ( needsUniqueNames( scene ) ) { // see #25179

			if ( confirm( strings.getKey( 'prompt/file/export/duplicateNames' ) ) === false ) return;

			ensureUniqueNames( scene );

		}

		const animations = getAnimations( scene );

		const optimizedAnimations = [];

		for ( const animation of animations ) {

			optimizedAnimations.push( animation.clone().optimize() );

		}

		const { GLTFExporter } = await import( 'three/addons/exporters/GLTFExporter.js' );

		const exporter = new GLTFExporter();

		exporter.parse( scene, function ( result ) {

			saveArrayBuffer( result, 'scene.glb' );

		}, undefined, { binary: true, animations: optimizedAnimations } );

	} );
	fileExportSubmenu.add( option );

	// Export GLTF

	option = new UIRow();
	option.setClass( 'option' );
	option.setTextContent( 'GLTF' );
	option.onClick( async function () {

		const scene = editor.scene;

		if ( needsUniqueNames( scene ) ) { // see #25179

			if ( confirm( strings.getKey( 'prompt/file/export/duplicateNames' ) ) === false ) return;

			ensureUniqueNames( scene );

		}

		const animations = getAnimations( scene );

		const optimizedAnimations = [];

		for ( const animation of animations ) {

			optimizedAnimations.push( animation.clone().optimize() );

		}

		const { GLTFExporter } = await import( 'three/addons/exporters/GLTFExporter.js' );

		const exporter = new GLTFExporter();

		exporter.parse( scene, function ( result ) {

			saveString( JSON.stringify( result, null, 2 ), 'scene.gltf' );

		}, undefined, { animations: optimizedAnimations } );


	} );
	fileExportSubmenu.add( option );

	// Export OBJ

	option = new UIRow();
	option.setClass( 'option' );
	option.setTextContent( 'OBJ' );
	option.onClick( async function () {

		const object = editor.selected;

		if ( object === null ) {

			alert( strings.getKey( 'prompt/file/export/noObjectSelected' ) );
			return;

		}

		const { OBJExporter } = await import( 'three/addons/exporters/OBJExporter.js' );

		const exporter = new OBJExporter();

		saveString( exporter.parse( object ), 'model.obj' );

	} );
	fileExportSubmenu.add( option );

	// Export PLY (ASCII)

	option = new UIRow();
	option.setClass( 'option' );
	option.setTextContent( 'PLY' );
	option.onClick( async function () {

		const { PLYExporter } = await import( 'three/addons/exporters/PLYExporter.js' );

		const exporter = new PLYExporter();

		exporter.parse( editor.scene, function ( result ) {

			saveArrayBuffer( result, 'model.ply' );

		} );

	} );
	fileExportSubmenu.add( option );

	// Export PLY (BINARY)

	option = new UIRow();
	option.setClass( 'option' );
	option.setTextContent( 'PLY (BINARY)' );
	option.onClick( async function () {

		const { PLYExporter } = await import( 'three/addons/exporters/PLYExporter.js' );

		const exporter = new PLYExporter();

		exporter.parse( editor.scene, function ( result ) {

			saveArrayBuffer( result, 'model-binary.ply' );

		}, { binary: true } );

	} );
	fileExportSubmenu.add( option );

	// Export STL (ASCII)

	option = new UIRow();
	option.setClass( 'option' );
	option.setTextContent( 'STL' );
	option.onClick( async function () {

		const { STLExporter } = await import( 'three/addons/exporters/STLExporter.js' );

		const exporter = new STLExporter();

		saveString( exporter.parse( editor.scene ), 'model.stl' );

	} );
	fileExportSubmenu.add( option );

	// Export STL (BINARY)

	option = new UIRow();
	option.setClass( 'option' );
	option.setTextContent( 'STL (BINARY)' );
	option.onClick( async function () {

		const { STLExporter } = await import( 'three/addons/exporters/STLExporter.js' );

		const exporter = new STLExporter();

		saveArrayBuffer( exporter.parse( editor.scene, { binary: true } ), 'model-binary.stl' );

	} );
	fileExportSubmenu.add( option );

	// Export USDZ

	option = new UIRow();
	option.setClass( 'option' );
	option.setTextContent( 'USDZ' );
	option.onClick( async function () {

		const { USDZExporter } = await import( 'three/addons/exporters/USDZExporter.js' );

		const exporter = new USDZExporter();

		saveArrayBuffer( await exporter.parseAsync( editor.scene ), 'model.usdz' );

	} );
	fileExportSubmenu.add( option );

	// Rusty3JS Greybox Set & SceneLayer

	options.add( new UIHorizontalRule() );

	// Import Greybox Set (.json)

	const importGreyboxForm = document.createElement( 'form' );
	importGreyboxForm.style.display = 'none';
	document.body.appendChild( importGreyboxForm );

	const importGreyboxInput = document.createElement( 'input' );
	importGreyboxInput.multiple = false;
	importGreyboxInput.type = 'file';
	importGreyboxInput.accept = '.json';
	importGreyboxInput.addEventListener( 'change', async function () {

		const file = importGreyboxInput.files[ 0 ];

		if ( file === undefined ) return;

		try {

			const json = JSON.parse( await file.text() );

			if ( json === null || typeof json !== 'object' || Array.isArray( json ) ) {

				throw new Error( 'Invalid Greybox Set JSON.' );

			}

			const { group } = fromGreyboxJSON( json );

			if ( ! json.name && file.name ) {

				const fallbackName = file.name.replace( /(\.set)?\.json$/i, '' );
				if ( fallbackName.length > 0 ) group.name = fallbackName;

			}

			editor.execute( new AddObjectCommand( editor, group ) );

		} catch ( e ) {

			alert( strings.getKey( 'prompt/file/failedToImportGreyboxSet' ) );
			console.error( e );

		} finally {

			importGreyboxForm.reset();

		}

	} );
	importGreyboxForm.appendChild( importGreyboxInput );

	option = new UIRow();
	option.setClass( 'option' );
	option.setTextContent( strings.getKey( 'menubar/file/importGreyboxSet' ) );
	option.onClick( function () {

		importGreyboxInput.click();

	} );
	options.add( option );

	// Export Greybox Set (.json)

	option = new UIRow();
	option.setClass( 'option' );
	option.setTextContent( strings.getKey( 'menubar/file/exportGreyboxSet' ) );
	option.onClick( function () {

		const selected = editor.selected;
		const target = ( selected !== null && ( selected.isGroup || selected.isScene ) ) ? selected : editor.scene;

		const greyboxData = toGreyboxJSON( target );
		const filename = sanitizeFilename( greyboxData.name || target.name, 'scene' ) + '.set.json';

		saveString( JSON.stringify( greyboxData, null, 2 ), filename );

	} );
	options.add( option );

	// Export SceneLayer (.json)

	option = new UIRow();
	option.setClass( 'option' );
	option.setTextContent( strings.getKey( 'menubar/file/exportSceneLayer' ) );
	option.onClick( function () {

		const selected = editor.selected;
		const scene = editor.scene;

		let layerName = scene.name;

		if ( ! layerName || layerName === 'Scene' ) {

			if ( selected !== null && selected.isGroup && selected.name ) {

				layerName = selected.name;

			} else if ( scene.children.length === 1 && scene.children[ 0 ].name ) {

				layerName = scene.children[ 0 ].name;

			} else {

				layerName = 'scene';

			}

		}

		const layer = captureSceneLayer( scene, layerName );
		const filename = sanitizeFilename( layer.name, 'scene' ) + '.layer.json';

		saveString( JSON.stringify( layer.toJSON(), null, 2 ), filename );

	} );
	options.add( option );

	// Export ShotManifest (.json)

	option = new UIRow();
	option.setClass( 'option' );
	option.setTextContent( strings.getKey( 'menubar/file/exportShotManifest' ) );
	option.onClick( function () {

		const cam = editor.camera;
		const guide = editor.config.getKey( 'viewport/frameGuide' ) || '16:9';
		let width = 1920;
		let height = 1080;

		if ( guide === '9:16' ) {

			width = 1080;
			height = 1920;

		} else if ( guide === '2.39:1' ) {

			width = 1920;
			height = 804;

		} else if ( guide === '4:5' ) {

			width = 1080;
			height = 1350;

		} else if ( guide === '1:1' ) {

			width = 1080;
			height = 1080;

		}

		const focalLength = cam.isPerspectiveCamera && typeof cam.getFocalLength === 'function'
			? Math.round( cam.getFocalLength() )
			: 35;
		const pos = [
			Number( cam.position.x.toFixed( 3 ) ),
			Number( cam.position.y.toFixed( 3 ) ),
			Number( cam.position.z.toFixed( 3 ) )
		];
		const filmName = sanitizeFilename( editor.scene.name || 'rusty3js_film', 'rusty3js_film' );

		const manifest = {
			name: filmName,
			width,
			height,
			fps: 30,
			renderer: 'webgpu',
			quality: {
				temporalSamples: 2,
				spatialSamples: 4,
				shutterAngle: 180,
				bitrate: 25000000
			},
			shots: [
				{
					id: 'shot_01',
					durationFrames: 90,
					look: 'PIXAR_WARM',
					camera: {
						preset: 'FULL_FRAME',
						focalLength,
						fStop: 2.8,
						focusDistance: Math.max( 0.5, Number( cam.position.length().toFixed( 2 ) ) ),
						rail: {
							points: [ pos, [ pos[ 0 ] + 0.5, pos[ 1 ], pos[ 2 ] ]]
						}
					}
				}
			]
		};

		saveString( JSON.stringify( manifest, null, 2 ), `${ filmName }.manifest.json` );

	} );
	options.add( option );

	//

	function sanitizeFilename( name, fallback ) {

		const cleaned = String( name || '' ).trim().replace( /[^a-zA-Z0-9._-]+/g, '_' ).replace( /^_+|_+$/g, '' );
		return cleaned.length > 0 ? cleaned : fallback;

	}

	function getObjectPath( object, root ) {

		const segments = [];
		let current = object;

		while ( current !== null && current !== root ) {

			segments.unshift( current.name || current.uuid );
			current = current.parent;

		}

		return segments.join( '/' );

	}

	function captureSceneLayer( scene, layerName ) {

		const layer = new SceneLayer( layerName );
		const nameCounts = new Map();

		scene.traverse( function ( object ) {

			if ( object === scene || ! object.name ) return;

			nameCounts.set( object.name, ( nameCounts.get( object.name ) || 0 ) + 1 );

		} );

		scene.traverse( function ( object ) {

			if ( object === scene || ! object.name ) return;

			const targetKey = nameCounts.get( object.name ) > 1 ? getObjectPath( object, scene ) : object.name;

			const opinion = {
				position: [ object.position.x, object.position.y, object.position.z ],
				rotation: object.rotation,
				scale: [ object.scale.x, object.scale.y, object.scale.z ],
				visible: object.visible
			};

			if ( object.isMesh || object.isLight ) {

				opinion.castShadow = object.castShadow;

			}

			if ( object.isMesh ) {

				opinion.receiveShadow = object.receiveShadow;

			}

			if ( object.material ) {

				const mat = Array.isArray( object.material ) ? object.material[ 0 ] : object.material;

				if ( mat ) {

					const matOpinion = {};

					if ( mat.color && mat.color.isColor ) matOpinion.color = [ mat.color.r, mat.color.g, mat.color.b ];
					if ( typeof mat.roughness === 'number' ) matOpinion.roughness = mat.roughness;
					if ( typeof mat.metalness === 'number' ) matOpinion.metalness = mat.metalness;
					if ( mat.emissive && mat.emissive.isColor ) matOpinion.emissive = [ mat.emissive.r, mat.emissive.g, mat.emissive.b ];
					if ( typeof mat.emissiveIntensity === 'number' ) matOpinion.emissiveIntensity = mat.emissiveIntensity;
					if ( typeof mat.opacity === 'number' ) matOpinion.opacity = mat.opacity;
					if ( typeof mat.transparent === 'boolean' ) matOpinion.transparent = mat.transparent;

					if ( Object.keys( matOpinion ).length > 0 ) {

						opinion.material = matOpinion;

					}

				}

			}

			if ( object.isLight ) {

				const lightOpinion = {};

				if ( object.color && object.color.isColor ) lightOpinion.color = [ object.color.r, object.color.g, object.color.b ];
				if ( typeof object.intensity === 'number' ) lightOpinion.intensity = object.intensity;
				if ( typeof object.distance === 'number' ) lightOpinion.distance = object.distance;
				if ( typeof object.angle === 'number' ) lightOpinion.angle = object.angle;
				if ( typeof object.penumbra === 'number' ) lightOpinion.penumbra = object.penumbra;
				if ( typeof object.decay === 'number' ) lightOpinion.decay = object.decay;
				if ( object.groundColor && object.groundColor.isColor ) lightOpinion.groundColor = [ object.groundColor.r, object.groundColor.g, object.groundColor.b ];

				if ( Object.keys( lightOpinion ).length > 0 ) {

					opinion.light = lightOpinion;

				}

			}

			layer.setOverride( targetKey, opinion );

		} );

		return layer;

	}

	//

	function getAnimations( scene ) {

		const animations = [];

		scene.traverse( function ( object ) {

			animations.push( ... object.animations );

		} );

		return animations;

	}

	function needsUniqueNames( scene ) {

		const usedNames = new Set();
		let duplicate = false;
		let animated = false;

		scene.traverse( function ( object ) {

			if ( object.animations.length > 0 ) animated = true;

			if ( object.name === '' ) return;

			if ( usedNames.has( object.name ) ) duplicate = true;

			usedNames.add( object.name );

		} );

		return duplicate && animated;

	}

	// Gives every object a unique name and keeps the animation tracks that
	// reference them by name in sync. The renamed scene mirrors the result of a
	// glTF round-trip, where the loader makes all names unique, too.

	function ensureUniqueNames( scene ) {

		// Resolve each track's target object up front, scoped to the object that
		// owns the clip. This disambiguates colliding names before they change.

		const trackBindings = [];

		scene.traverse( function ( owner ) {

			for ( const clip of owner.animations ) {

				for ( const track of clip.tracks ) {

					const nodeName = PropertyBinding.parseTrackName( track.name ).nodeName;
					const target = PropertyBinding.findNode( owner, nodeName );

					// References by UUID stay valid, so only track name-based ones.

					if ( target !== null && target.name === nodeName ) {

						trackBindings.push( { track, target, nodeName } );

					}

				}

			}

		} );

		// Assign a unique name to every named object.

		let changed = false;
		const usedNames = new Set();

		scene.traverse( function ( object ) {

			if ( object.name === '' ) return;

			if ( usedNames.has( object.name ) ) {

				let suffix = 1, name;
				do {

					name = object.name + '_' + ( suffix ++ );

				} while ( usedNames.has( name ) );

				object.name = name;
				changed = true;

			}

			usedNames.add( object.name );

		} );

		if ( changed === false ) return;

		// Point the affected tracks at their renamed targets.

		for ( const { track, target, nodeName } of trackBindings ) {

			if ( target.name !== nodeName ) {

				track.name = target.name + track.name.slice( nodeName.length );

			}

		}

		editor.signals.sceneGraphChanged.dispatch();

	}

	return container;

}

export { MenubarFile };
