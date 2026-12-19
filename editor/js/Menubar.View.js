import * as THREE from 'three';

import { UIHorizontalRule, UIPanel, UIRow } from './libs/ui.js';

import { LOOK_PRESETS, applyLookPreset } from 'three/addons/cine/LookPresets.js';
import { STUDIO_HDRI_PRESETS } from 'three/addons/environments/StudioHDRIEnvironment.js';

function MenubarView( editor ) {

	const signals = editor.signals;
	const strings = editor.strings;

	const container = new UIPanel();
	container.setClass( 'menu' );

	const title = new UIPanel();
	title.setClass( 'title' );
	title.setTextContent( strings.getKey( 'menubar/view' ) );
	container.add( title );

	const options = new UIPanel();
	options.setClass( 'options' );
	container.add( options );

	// Helpers

	const states = {

		gridHelper: true,
		cameraHelpers: true,
		lightHelpers: true,
		skeletonHelpers: true

	};

	// Grid Helper

	let option = new UIRow().addClass( 'option' ).addClass( 'toggle' ).setTextContent( strings.getKey( 'menubar/view/gridHelper' ) ).onClick( function () {

		states.gridHelper = ! states.gridHelper;

		this.toggleClass( 'toggle-on', states.gridHelper );

		signals.showHelpersChanged.dispatch( states );

	} ).toggleClass( 'toggle-on', states.gridHelper );

	options.add( option );

	// Camera Helpers

	option = new UIRow().addClass( 'option' ).addClass( 'toggle' ).setTextContent( strings.getKey( 'menubar/view/cameraHelpers' ) ).onClick( function () {

		states.cameraHelpers = ! states.cameraHelpers;

		this.toggleClass( 'toggle-on', states.cameraHelpers );

		signals.showHelpersChanged.dispatch( states );

	} ).toggleClass( 'toggle-on', states.cameraHelpers );

	options.add( option );

	// Light Helpers

	option = new UIRow().addClass( 'option' ).addClass( 'toggle' ).setTextContent( strings.getKey( 'menubar/view/lightHelpers' ) ).onClick( function () {

		states.lightHelpers = ! states.lightHelpers;

		this.toggleClass( 'toggle-on', states.lightHelpers );

		signals.showHelpersChanged.dispatch( states );

	} ).toggleClass( 'toggle-on', states.lightHelpers );

	options.add( option );

	// Skeleton Helpers

	option = new UIRow().addClass( 'option' ).addClass( 'toggle' ).setTextContent( strings.getKey( 'menubar/view/skeletonHelpers' ) ).onClick( function () {

		states.skeletonHelpers = ! states.skeletonHelpers;

		this.toggleClass( 'toggle-on', states.skeletonHelpers );

		signals.showHelpersChanged.dispatch( states );

	} ).toggleClass( 'toggle-on', states.skeletonHelpers );

	options.add( option );

	// new helpers are visible by default, the global visibility state
	// of helpers is managed in this component. every time a helper is added,
	// we request a viewport updated by firing the showHelpersChanged signal.

	signals.helperAdded.add( function () {

		signals.showHelpersChanged.dispatch( states );

	} );

	// Frame Guides

	options.add( new UIHorizontalRule() );

	let showThirds = editor.config.getKey( 'viewport/frameGuide/thirds' ) !== false;

	option = new UIRow().addClass( 'option' ).addClass( 'toggle' ).setTextContent( strings.getKey( 'menubar/view/frameGuideThirds' ) ).onClick( function () {

		showThirds = ! showThirds;

		this.toggleClass( 'toggle-on', showThirds );

		editor.config.setKey( 'viewport/frameGuide/thirds', showThirds );
		signals.viewportFrameGuideChanged.dispatch( editor.viewportFrameGuide );

	} ).toggleClass( 'toggle-on', showThirds );

	options.add( option );

	let showSafeGuides = editor.config.getKey( 'viewport/frameGuide/safeGuides' ) !== false;

	option = new UIRow().addClass( 'option' ).addClass( 'toggle' ).setTextContent( strings.getKey( 'menubar/view/frameGuideSafeGuides' ) ).onClick( function () {

		showSafeGuides = ! showSafeGuides;

		this.toggleClass( 'toggle-on', showSafeGuides );

		editor.config.setKey( 'viewport/frameGuide/safeGuides', showSafeGuides );
		signals.viewportFrameGuideChanged.dispatch( editor.viewportFrameGuide );

	} ).toggleClass( 'toggle-on', showSafeGuides );

	options.add( option );

	// Rusty3JS Look Presets & Studio HDRI

	options.add( new UIHorizontalRule() );

	function findStudioLightRig( scene ) {

		let found = null;

		scene.traverse( function ( object ) {

			if ( found === null && object.isStudioLightRig === true ) {

				found = object;

			}

		} );

		return found;

	}

	function applyEditorLookPreset( presetName, hdriPreset ) {

		if ( ! LOOK_PRESETS[ presetName ] ) return;

		const scene = editor.scene;
		const lightRig = findStudioLightRig( scene );
		const preset = applyLookPreset( presetName, {
			renderer: editor.renderer,
			scene,
			lightRig
		} );

		scene.userData.lookPreset = presetName;

		if ( lightRig !== null ) {

			lightRig.traverse( function ( child ) {

				const helper = editor.helpers[ child.id ];
				if ( helper !== undefined && typeof helper.update === 'function' ) helper.update();

			} );

		}

		if ( STUDIO_HDRI_PRESETS[ hdriPreset ] ) {

			signals.sceneEnvironmentChanged.dispatch( 'StudioHDRI', hdriPreset );

		}

		if ( preset.scene ) {

			if ( preset.scene.background !== undefined ) {

				signals.sceneBackgroundChanged.dispatch( 'Color', preset.scene.background );

			}

			if ( preset.scene.fogColor !== undefined && preset.scene.fogDensity !== undefined ) {

				signals.sceneFogChanged.dispatch( 'FogExp2', preset.scene.fogColor, 0.1, 50, preset.scene.fogDensity );

			}

		}

		if ( editor.renderer !== null ) {

			signals.rendererUpdated.dispatch();

		} else if ( preset.renderer ) {

			editor.config.setKey(
				'project/renderer/toneMapping', preset.renderer.toneMapping,
				'project/renderer/toneMappingExposure', preset.renderer.toneMappingExposure
			);

		}

		signals.sceneGraphChanged.dispatch();

	}

	function resetEditorLook() {

		const scene = editor.scene;
		delete scene.userData.lookPreset;
		delete scene.userData.studioHDRIPreset;
		scene.environmentIntensity = 1;

		if ( editor.renderer !== null ) {

			editor.renderer.toneMapping = THREE.NeutralToneMapping;
			editor.renderer.toneMappingExposure = 1;
			signals.rendererUpdated.dispatch();

		} else {

			editor.config.setKey(
				'project/renderer/toneMapping', THREE.NeutralToneMapping,
				'project/renderer/toneMappingExposure', 1
			);

		}

		signals.sceneBackgroundChanged.dispatch( 'Default' );
		signals.sceneEnvironmentChanged.dispatch( 'Default' );
		signals.sceneFogChanged.dispatch( 'None' );
		signals.sceneGraphChanged.dispatch();

	}

	// Look Preset Submenu

	const lookPresetSubmenuTitle = new UIRow().setTextContent( strings.getKey( 'menubar/view/lookPreset' ) ).addClass( 'option' ).addClass( 'submenu-title' );
	lookPresetSubmenuTitle.onMouseOver( function () {

		const { top, right } = lookPresetSubmenuTitle.dom.getBoundingClientRect();
		const { paddingTop } = getComputedStyle( this.dom );

		lookPresetSubmenu.setLeft( right + 'px' );
		lookPresetSubmenu.setTop( top - parseFloat( paddingTop ) + 'px' );
		lookPresetSubmenu.setStyle( 'max-height', [ `calc( 100vh - ${top}px )` ] );
		lookPresetSubmenu.setDisplay( 'block' );

	} );
	lookPresetSubmenuTitle.onMouseOut( function () {

		lookPresetSubmenu.setDisplay( 'none' );

	} );
	options.add( lookPresetSubmenuTitle );

	const lookPresetSubmenu = new UIPanel().setPosition( 'fixed' ).addClass( 'options' ).setDisplay( 'none' );
	lookPresetSubmenuTitle.add( lookPresetSubmenu );

	const lookPresetItems = [
		{ key: 'menubar/view/lookPreset/pixarWarm', preset: 'PIXAR_WARM', hdri: 'WARM_STUDIO' },
		{ key: 'menubar/view/lookPreset/bladeRunnerNoir', preset: 'BLADE_RUNNER_NOIR', hdri: 'NIGHT_NEON' },
		{ key: 'menubar/view/lookPreset/spiderverseComic', preset: 'SPIDERVERSE_COMIC', hdri: 'NIGHT_NEON' },
		{ key: 'menubar/view/lookPreset/animeGoldenHour', preset: 'ANIME_GOLDEN_HOUR', hdri: 'GOLDEN_HOUR' },
		{ key: 'menubar/view/lookPreset/studioProduct', preset: 'STUDIO_PRODUCT', hdri: 'COOL_PRODUCT' },
		{ key: 'menubar/view/lookPreset/horrorDesat', preset: 'HORROR_DESAT', hdri: 'OVERCAST_DAY' }
	];

	for ( let i = 0; i < lookPresetItems.length; i ++ ) {

		const item = lookPresetItems[ i ];
		option = new UIRow();
		option.setClass( 'option' );
		option.setTextContent( strings.getKey( item.key ) );
		option.onClick( function () {

			applyEditorLookPreset( item.preset, item.hdri );

		} );
		lookPresetSubmenu.add( option );

	}

	lookPresetSubmenu.add( new UIHorizontalRule() );

	option = new UIRow();
	option.setClass( 'option' );
	option.setTextContent( strings.getKey( 'menubar/view/lookPreset/reset' ) );
	option.onClick( resetEditorLook );
	lookPresetSubmenu.add( option );

	// Studio HDRI Submenu

	const studioHdriSubmenuTitle = new UIRow().setTextContent( strings.getKey( 'menubar/view/studioHdri' ) ).addClass( 'option' ).addClass( 'submenu-title' );
	studioHdriSubmenuTitle.onMouseOver( function () {

		const { top, right } = studioHdriSubmenuTitle.dom.getBoundingClientRect();
		const { paddingTop } = getComputedStyle( this.dom );

		studioHdriSubmenu.setLeft( right + 'px' );
		studioHdriSubmenu.setTop( top - parseFloat( paddingTop ) + 'px' );
		studioHdriSubmenu.setStyle( 'max-height', [ `calc( 100vh - ${top}px )` ] );
		studioHdriSubmenu.setDisplay( 'block' );

	} );
	studioHdriSubmenuTitle.onMouseOut( function () {

		studioHdriSubmenu.setDisplay( 'none' );

	} );
	options.add( studioHdriSubmenuTitle );

	const studioHdriSubmenu = new UIPanel().setPosition( 'fixed' ).addClass( 'options' ).setDisplay( 'none' );
	studioHdriSubmenuTitle.add( studioHdriSubmenu );

	const studioHdriItems = [
		{ key: 'menubar/view/studioHdri/softboxGallery', preset: 'SOFTBOX_GALLERY' },
		{ key: 'menubar/view/studioHdri/warmStudio', preset: 'WARM_STUDIO' },
		{ key: 'menubar/view/studioHdri/coolProduct', preset: 'COOL_PRODUCT' },
		{ key: 'menubar/view/studioHdri/goldenHour', preset: 'GOLDEN_HOUR' },
		{ key: 'menubar/view/studioHdri/nightNeon', preset: 'NIGHT_NEON' },
		{ key: 'menubar/view/studioHdri/overcastDay', preset: 'OVERCAST_DAY' }
	];

	for ( let i = 0; i < studioHdriItems.length; i ++ ) {

		const item = studioHdriItems[ i ];
		option = new UIRow();
		option.setClass( 'option' );
		option.setTextContent( strings.getKey( item.key ) );
		option.onClick( function () {

			if ( ! STUDIO_HDRI_PRESETS[ item.preset ] ) return;

			signals.sceneEnvironmentChanged.dispatch( 'StudioHDRI', item.preset );
			signals.sceneGraphChanged.dispatch();

		} );
		studioHdriSubmenu.add( option );

	}

	studioHdriSubmenu.add( new UIHorizontalRule() );

	option = new UIRow();
	option.setClass( 'option' );
	option.setTextContent( strings.getKey( 'menubar/view/studioHdri/default' ) );
	option.onClick( function () {

		delete editor.scene.userData.studioHDRIPreset;
		signals.sceneEnvironmentChanged.dispatch( 'Default' );
		signals.sceneGraphChanged.dispatch();

	} );
	studioHdriSubmenu.add( option );

	//

	options.add( new UIHorizontalRule() );

	// Fullscreen

	option = new UIRow();
	option.setClass( 'option' );
	option.setTextContent( strings.getKey( 'menubar/view/fullscreen' ) );
	option.onClick( function () {

		if ( document.fullscreenElement === null ) {

			document.documentElement.requestFullscreen();

		} else if ( document.exitFullscreen ) {

			document.exitFullscreen();

		}

		// Safari

		if ( document.webkitFullscreenElement === null ) {

			document.documentElement.webkitRequestFullscreen();

		} else if ( document.webkitExitFullscreen ) {

			document.webkitExitFullscreen();

		}

	} );
	options.add( option );

	// XR (Work in progress)

	if ( 'xr' in navigator ) {

		if ( 'offerSession' in navigator.xr ) {

			signals.offerXR.dispatch( 'immersive-ar' );

		} else {

			navigator.xr.isSessionSupported( 'immersive-ar' )
				.then( function ( supported ) {

					if ( supported ) {

						const option = new UIRow();
						option.setClass( 'option' );
						option.setTextContent( 'AR' );
						option.onClick( function () {

							signals.enterXR.dispatch( 'immersive-ar' );

						} );
						options.add( option );

					} else {

						navigator.xr.isSessionSupported( 'immersive-vr' )
							.then( function ( supported ) {

								if ( supported ) {

									const option = new UIRow();
									option.setClass( 'option' );
									option.setTextContent( 'VR' );
									option.onClick( function () {

										signals.enterXR.dispatch( 'immersive-vr' );

									} );
									options.add( option );

								}

							} );

					}

				} );

		}

	}

	//

	return container;

}

export { MenubarView };
