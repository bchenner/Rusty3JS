import { UIPanel, UISelect } from './libs/ui.js';
import { FRAME_GUIDE_PRESETS } from './Viewport.FrameGuides.js';

function ViewportControls( editor ) {

	const signals = editor.signals;

	const container = new UIPanel();
	container.setPosition( 'absolute' );
	container.setRight( '10px' );
	container.setTop( '10px' );

	// camera

	const cameraSelect = new UISelect();
	cameraSelect.setMarginRight( '10px' );
	cameraSelect.onChange( function () {

		editor.setViewportCamera( this.getValue() );

	} );
	container.add( cameraSelect );

	signals.cameraAdded.add( update );
	signals.cameraRemoved.add( update );
	signals.objectChanged.add( function ( object ) {

		if ( object.isCamera ) {

			updateCameraList();

		}

	} );

	// shading

	const shadingSelect = new UISelect();
	shadingSelect.setMarginRight( '10px' );
	shadingSelect.setOptions( { 'realistic': 'realistic', 'solid': 'solid', 'normals': 'normals', 'wireframe': 'wireframe' } );
	shadingSelect.setValue( 'solid' );
	shadingSelect.onChange( function () {

		editor.setViewportShading( this.getValue() );

	} );
	container.add( shadingSelect );

	// frame guides

	const frameGuideOptions = {};

	for ( const key in FRAME_GUIDE_PRESETS ) {

		frameGuideOptions[ key ] = FRAME_GUIDE_PRESETS[ key ].label;

	}

	const frameGuideSelect = new UISelect();
	frameGuideSelect.setOptions( frameGuideOptions );
	frameGuideSelect.dom.title = editor.strings.getKey( 'viewport/controls/frameGuides' );

	const savedFrameGuide = editor.config.getKey( 'viewport/frameGuide' );
	const initialFrameGuide = Object.prototype.hasOwnProperty.call( FRAME_GUIDE_PRESETS, savedFrameGuide ) ? savedFrameGuide : 'off';
	frameGuideSelect.setValue( initialFrameGuide );

	frameGuideSelect.onChange( function () {

		editor.setViewportFrameGuide( this.getValue() );

	} );
	container.add( frameGuideSelect );

	signals.viewportFrameGuideChanged.add( function ( preset ) {

		if ( Object.prototype.hasOwnProperty.call( FRAME_GUIDE_PRESETS, preset ) ) {

			frameGuideSelect.setValue( preset );

		}

	} );

	signals.editorCleared.add( function () {

		editor.setViewportCamera( editor.camera.uuid );

		shadingSelect.setValue( 'solid' );
		editor.setViewportShading( shadingSelect.getValue() );

	} );

	signals.cameraResetted.add( update );

	update();

	//

	function updateCameraList() {

		const options = {};

		const cameras = editor.cameras;

		for ( const key in cameras ) {

			const camera = cameras[ key ];
			options[ camera.uuid ] = camera.name;

		}

		cameraSelect.setOptions( options );

		const selectedCamera = ( editor.viewportCamera.uuid in options )
			? editor.viewportCamera
			: editor.camera;

		cameraSelect.setValue( selectedCamera.uuid );

		return selectedCamera;

	}

	function update() {

		const selectedCamera = updateCameraList();
		editor.setViewportCamera( selectedCamera.uuid );

	}

	return container;

}

export { ViewportControls };
