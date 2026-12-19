#!/usr/bin/env node
/**
 * Rusty3JS standalone zero-dependency film project scaffolder CLI.
 *
 * Usage:
 *   rusty3js-init <targetDir> [--template explainer|short-film|comic-action|product-hero] [--name MyFilm] [--width 1280] [--height 720] [--fps 30]
 *
 * @module rusty3js-init
 */

import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Recursively freezes a plain configuration object or array.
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
 * Deeply frozen catalog of built-in Rusty3JS film project starter templates.
 *
 * @constant
 * @type {Object<string, Object>}
 */
const TEMPLATES = _deepFreeze( {
	explainer: {
		id: 'explainer',
		title: '3D Studio Explainer',
		description: 'Architectural room, stylized host character, MoGraph 3D charts/callouts, and hybrid CinematicGI.',
		look: 'PIXAR_WARM',
		sensor: 'FULL_FRAME',
		setId: 'studio-room',
		setName: 'Explainer Studio Room',
		modules: [ 'ArchitecturalKit', 'StylizedCharacterBuilder', 'MoGraph', 'CinematicGI' ],
		quality: {
			temporalSamples: 1,
			spatialSamples: 1,
			shutterAngle: 180,
			bitrate: 25000000
		}
	},
	'short-film': {
		id: 'short-film',
		title: 'Outdoor Cinema Short Film',
		description: 'Physical atmospheric sky, volumetric clouds, procedural alpine terrain, and Gerstner water surface.',
		look: 'ANIME_GOLDEN_HOUR',
		sensor: 'ARRI_ALEXA_65',
		setId: 'coastal-valley',
		setName: 'Golden Hour Coastal Valley',
		modules: [ 'PhysicalSkyNode', 'VolumetricCloudsNode', 'TerrainGenerator', 'WaterSurfaceNode' ],
		quality: {
			temporalSamples: 2,
			spatialSamples: 1,
			shutterAngle: 180,
			bitrate: 30000000
		}
	},
	'comic-action': {
		id: 'comic-action',
		title: 'Stylized Comic Action Sequence',
		description: 'Stepped 12fps on-twos animation with StylizedToonNodeMaterial, halftoneShadow, and inkOutline.',
		look: 'SPIDERVERSE_COMIC',
		sensor: 'SUPER_35',
		setId: 'comic-arena',
		setName: 'Stylized Rooftop Arena',
		modules: [ 'StylizedToonNodeMaterial', 'halftoneShadow', 'inkOutline', 'quantizeTime' ],
		quality: {
			temporalSamples: 1,
			spatialSamples: 1,
			shutterAngle: 90,
			bitrate: 25000000
		}
	},
	'product-hero': {
		id: 'product-hero',
		title: 'Commercial Product Hero',
		description: 'Studio HDRI cyclorama, StudioLightRig, MaterialLibrary PBR, OfflineAccumulatorWebGPU, and CinePostNode.',
		look: 'STUDIO_PRODUCT',
		sensor: 'FULL_FRAME',
		setId: 'cyclorama-stage',
		setName: 'Studio Cyclorama Stage',
		modules: [ 'StudioHDRIEnvironment', 'StudioLightRig', 'MaterialLibrary', 'OfflineAccumulatorWebGPU', 'CinePostNode' ],
		quality: {
			temporalSamples: 4,
			spatialSamples: 2,
			shutterAngle: 180,
			bitrate: 35000000
		}
	}
} );

const USAGE = [
	'Usage:',
	'  rusty3js-init <targetDir> [--template explainer|short-film|comic-action|product-hero] [--name MyFilm] [--width 1280] [--height 720] [--fps 30]',
	'',
	'Templates:',
	'  explainer      ArchitecturalKit + StylizedCharacterBuilder + MoGraph + CinematicGI',
	'  short-film     PhysicalSkyNode + VolumetricCloudsNode + TerrainGenerator + WaterSurfaceNode',
	'  comic-action   StylizedToonNodeMaterial + halftoneShadow + inkOutline + quantizeTime(t, 12)',
	'  product-hero   StudioHDRIEnvironment + StudioLightRig + MaterialLibrary + OfflineAccumulatorWebGPU + CinePostNode'
].join( '\n' );

/**
 * Converts an arbitrary project name into a valid lowercase npm package name slug.
 *
 * @private
 * @param {string} name - Raw project name.
 * @return {string} Valid package name slug.
 */
function _slugify( name ) {

	const slug = String( name )
		.toLowerCase()
		.replace( /[^a-z0-9]+/g, '-' )
		.replace( /^-+|-+$/g, '' );

	return slug.length > 0 ? slug : 'rusty3js-film';

}

/**
 * Escapes HTML special characters for safe interpolation inside `<title>` or HUD markup.
 *
 * @private
 * @param {string} text - Raw text.
 * @return {string} HTML-escaped string.
 */
function _escapeHtml( text ) {

	return String( text )
		.replace( /&/g, '&amp;' )
		.replace( /</g, '&lt;' )
		.replace( />/g, '&gt;' )
		.replace( /"/g, '&quot;' );

}

/**
 * Builds a valid `ShotManifest` JSON object tailored to the chosen starter template.
 *
 * @private
 * @param {string} templateId - Template key from {@link TEMPLATES}.
 * @param {string} name - Film title.
 * @param {number} width - Output pixel width.
 * @param {number} height - Output pixel height.
 * @param {number} fps - Timeline frames per second.
 * @return {Object} Valid ShotManifest object.
 */
function _buildManifest( templateId, name, width, height, fps ) {

	const tpl = TEMPLATES[ templateId ];
	const baseFrames = Math.max( 12, Math.round( fps * 2 ) );
	let shots;

	if ( templateId === 'explainer' ) {

		shots = [
			{
				id: 'shot-01-establish',
				durationFrames: baseFrames,
				look: 'PIXAR_WARM',
				set: tpl.setId,
				camera: {
					preset: 'FULL_FRAME',
					focalLength: 35,
					fStop: 2.8,
					focusDistance: 4.5,
					rail: {
						points: [[ - 1.8, 1.85, 5.2 ], [ 0.4, 1.75, 4.4 ]],
						target: [ 0, 1.35, 0 ]
					}
				},
				meta: { description: 'Establishing push-in across studio room and stylized host.' }
			},
			{
				id: 'shot-02-data-reveal',
				durationFrames: baseFrames,
				look: 'PIXAR_WARM',
				set: tpl.setId,
				camera: {
					preset: 'FULL_FRAME',
					focalLength: 50,
					fStop: 2.2,
					focusDistance: 3.6,
					rail: {
						points: [[ 1.1, 1.65, 3.8 ], [ 1.8, 1.55, 3.3 ]],
						target: [ 1.25, 1.3, - 0.4 ]
					}
				},
				meta: { description: 'MoGraph BarChart3D and Callout3D hero animation.' }
			},
			{
				id: 'shot-03-closing-wide',
				durationFrames: baseFrames,
				look: 'PIXAR_WARM',
				set: tpl.setId,
				camera: {
					preset: 'FULL_FRAME',
					focalLength: 40,
					fStop: 4.0,
					focusDistance: 4.8,
					rail: {
						points: [[ 0.2, 1.7, 4.2 ], [ 0.0, 1.8, 5.4 ]],
						target: [ 0.3, 1.3, 0 ]
					}
				},
				meta: { description: 'Clean pull-back framing host and data callouts together.' }
			}
		];

	} else if ( templateId === 'short-film' ) {

		shots = [
			{
				id: 'shot-01-sky-horizon',
				durationFrames: baseFrames,
				look: 'ANIME_GOLDEN_HOUR',
				set: tpl.setId,
				camera: {
					preset: 'ARRI_ALEXA_65',
					focalLength: 28,
					fStop: 4.0,
					focusDistance: 18.0,
					rail: {
						points: [[ - 8, 6.5, 22 ], [ 2, 5.8, 18 ]],
						target: [ 0, 2.5, - 12 ]
					}
				},
				meta: { description: 'Wide golden-hour establishing glide over clouds and terrain.' }
			},
			{
				id: 'shot-02-waterfront-track',
				durationFrames: baseFrames,
				look: 'ANIME_GOLDEN_HOUR',
				set: tpl.setId,
				camera: {
					preset: 'ANAMORPHIC_2X',
					focalLength: 40,
					fStop: 2.8,
					focusDistance: 12.0,
					rail: {
						points: [[ - 6, 2.4, 14 ], [ 6, 2.6, 11 ]],
						target: [ 0, 1.2, - 4 ]
					}
				},
				meta: { description: 'Low tracking sweep skimming across Gerstner water reflections.' }
			},
			{
				id: 'shot-03-sunset-crane',
				durationFrames: baseFrames,
				look: 'ANIME_GOLDEN_HOUR',
				set: tpl.setId,
				camera: {
					preset: 'ARRI_ALEXA_65',
					focalLength: 55,
					fStop: 2.8,
					focusDistance: 15.0,
					crane: {
						armLength: 6.5,
						pivot: [ 0, 2.0, 10 ]
					}
				},
				meta: { description: 'Rising crane finale against volumetric golden-hour sky.' }
			}
		];

	} else if ( templateId === 'comic-action' ) {

		const steppedRate = Math.min( 12, fps );

		shots = [
			{
				id: 'shot-01-hero-stance',
				durationFrames: baseFrames,
				look: 'SPIDERVERSE_COMIC',
				set: tpl.setId,
				stepFps: steppedRate,
				camera: {
					preset: 'SUPER_35',
					focalLength: 28,
					fStop: 4.0,
					focusDistance: 4.2,
					handheld: { intensity: 0.35, frequency: 2.4 },
					rail: {
						points: [[ - 2.4, 1.3, 4.6 ], [ - 1.2, 1.5, 3.6 ]],
						target: [ 0, 1.4, 0 ]
					}
				},
				meta: { description: 'Dynamic low-angle comic hero pose animated on twos.' }
			},
			{
				id: 'shot-02-action-arc',
				durationFrames: baseFrames,
				look: 'SPIDERVERSE_COMIC',
				set: tpl.setId,
				stepFps: steppedRate,
				camera: {
					preset: 'SUPER_35',
					focalLength: 35,
					fStop: 2.8,
					focusDistance: 3.8,
					handheld: { intensity: 0.5, frequency: 3.2 },
					rail: {
						points: [[ 2.6, 2.2, 3.5 ], [ - 2.2, 1.4, 3.8 ]],
						target: [ 0, 1.5, 0 ]
					}
				},
				meta: { description: 'Stepped whip-orbit showcasing ink outlines and halftone shadows.' }
			},
			{
				id: 'shot-03-impact-splash',
				durationFrames: baseFrames,
				look: 'SPIDERVERSE_COMIC',
				set: tpl.setId,
				stepFps: steppedRate,
				camera: {
					preset: 'SUPER_35',
					focalLength: 50,
					fStop: 2.0,
					focusDistance: 3.0,
					rail: {
						points: [[ 0.4, 1.1, 3.4 ], [ 0.0, 1.45, 2.6 ]],
						target: [ 0, 1.45, 0 ]
					}
				},
				meta: { description: 'Punch-in comic splash panel finish.' }
			}
		];

	} else {

		shots = [
			{
				id: 'shot-01-silhouette',
				durationFrames: baseFrames,
				look: 'STUDIO_PRODUCT',
				set: tpl.setId,
				camera: {
					preset: 'FULL_FRAME',
					focalLength: 85,
					fStop: 2.0,
					focusDistance: 3.2,
					rail: {
						points: [[ - 1.6, 1.1, 3.2 ], [ - 0.4, 1.25, 2.9 ]],
						target: [ 0, 0.85, 0 ]
					}
				},
				meta: { description: 'Dramatic rim-lit product silhouette reveal.' }
			},
			{
				id: 'shot-02-macro-orbit',
				durationFrames: baseFrames,
				look: 'STUDIO_PRODUCT',
				set: tpl.setId,
				camera: {
					preset: 'FULL_FRAME',
					focalLength: 100,
					fStop: 2.8,
					focusDistance: 2.4,
					rail: {
						points: [[ 1.9, 1.2, 1.9 ], [ - 1.5, 1.35, 2.1 ]],
						target: [ 0, 0.9, 0 ]
					}
				},
				meta: { description: 'Macro studio orbit highlighting brushed metal and optical glass.' }
			},
			{
				id: 'shot-03-packshot',
				durationFrames: baseFrames,
				look: 'STUDIO_PRODUCT',
				set: tpl.setId,
				camera: {
					preset: 'FULL_FRAME',
					focalLength: 50,
					fStop: 4.0,
					focusDistance: 3.4,
					rail: {
						points: [[ 0.0, 1.15, 3.0 ], [ 0.0, 1.15, 3.6 ]],
						target: [ 0, 0.85, 0 ]
					}
				},
				meta: { description: 'Clean hero packshot with accumulated anti-aliasing and CinePostNode.' }
			}
		];

	}

	return {
		name,
		width,
		height,
		fps,
		renderer: 'webgpu',
		quality: Object.assign( {}, tpl.quality ),
		sets: [
			{
				id: tpl.setId,
				name: tpl.setName
			}
		],
		shots
	};

}

/**
 * Generates the `package.json` content for a scaffolded Rusty3JS film project.
 *
 * @private
 * @param {string} templateId - Template key.
 * @param {string} name - Project name.
 * @return {string} Pretty-printed `package.json` string.
 */
function _buildPackageJson( templateId, name ) {

	const tpl = TEMPLATES[ templateId ];

	const pkg = {
		name: _slugify( name ),
		version: '0.1.0',
		private: true,
		type: 'module',
		description: `${ name } — Rusty3JS ${ tpl.title } project`,
		scripts: {
			render: 'rusty3js-render manifest manifest.json out/film.mp4 --page scene.html --root .',
			storyboard: 'rusty3js-render storyboard manifest.json out/storyboard.html --page scene.html --root .',
			stills: 'rusty3js-render stills scene.html out/stills --frames 0,30,60 --root .'
		}
	};

	return JSON.stringify( pkg, null, 2 ) + '\n';

}

/**
 * Builds the shared HTML header, styles, importmap, and HUD markup for a scaffolded `scene.html`.
 *
 * @private
 * @param {string} name - Film title.
 * @param {string} subtitle - Genre/template badge subtitle.
 * @param {string} moduleScript - Complete `<script type="module">` JS body.
 * @return {string} Complete HTML document.
 */
function _wrapSceneHtml( name, subtitle, moduleScript ) {

	const safeTitle = _escapeHtml( name );
	const safeSub = _escapeHtml( subtitle );

	return [
		'<!doctype html>',
		'<html lang="en">',
		'<head>',
		'<meta charset="utf-8" />',
		'<meta name="viewport" content="width=device-width, initial-scale=1.0" />',
		`<title>${ safeTitle } — Rusty3JS</title>`,
		'<style>',
		'\t* { box-sizing: border-box; }',
		'\thtml, body {',
		'\t\tmargin: 0;',
		'\t\twidth: 100%;',
		'\t\theight: 100%;',
		'\t\tbackground: #06080d;',
		'\t\tcolor: #e6ebf2;',
		'\t\tfont-family: -apple-system, BlinkMacSystemFont, \'Segoe UI\', Roboto, sans-serif;',
		'\t\toverflow: hidden;',
		'\t}',
		'\tcanvas {',
		'\t\tdisplay: block;',
		'\t\twidth: 100%;',
		'\t\theight: 100%;',
		'\t\tobject-fit: contain;',
		'\t}',
		'\t#badge {',
		'\t\tposition: fixed;',
		'\t\ttop: 14px;',
		'\t\tleft: 16px;',
		'\t\tpadding: 8px 12px;',
		'\t\tborder-radius: 8px;',
		'\t\tbackground: rgba(10, 12, 18, 0.78);',
		'\t\tborder: 1px solid rgba(255, 255, 255, 0.14);',
		'\t\tfont-size: 12px;',
		'\t\tz-index: 10;',
		'\t}',
		'\t#badge .sub {',
		'\t\tdisplay: block;',
		'\t\tmargin-top: 2px;',
		'\t\tfont-size: 11px;',
		'\t\tcolor: #9aa7bd;',
		'\t}',
		'</style>',
		'<script type="importmap">',
		'{',
		'\t"imports": {',
		'\t\t"three": "/__rusty3js/src/Three.WebGPU.js",',
		'\t\t"three/webgpu": "/__rusty3js/src/Three.WebGPU.js",',
		'\t\t"three/tsl": "/__rusty3js/src/Three.TSL.js",',
		'\t\t"three/addons/": "/__rusty3js/examples/jsm/"',
		'\t}',
		'}',
		'</script>',
		'</head>',
		'<body>',
		'<div id="badge">',
		`\t<strong>${ safeTitle }</strong>`,
		`\t<span class="sub">${ safeSub }</span>`,
		'</div>',
		'<script type="module">',
		moduleScript,
		'</script>',
		'</body>',
		'</html>',
		''
	].join( '\n' );

}

/**
 * Generates the WebGPU `scene.html` for a given starter template and manifest.
 *
 * @private
 * @param {string} templateId - Template key.
 * @param {Object} manifest - Generated ShotManifest object.
 * @return {string} Complete ready-to-render HTML document.
 */
function _buildSceneHtml( templateId, manifest ) {

	const tpl = TEMPLATES[ templateId ];
	const manifestJson = JSON.stringify( manifest, null, '\t' );
	const totalFrames = manifest.shots.reduce( ( acc, shot ) => acc + shot.durationFrames, 0 );

	const commonFooter = [
		'',
		'const isHeadless = navigator.webdriver || new URLSearchParams( location.search ).has( \'headless\' );',
		'if ( isHeadless ) {',
		'\tconst badge = document.getElementById( \'badge\' );',
		'\tif ( badge ) badge.style.display = \'none\';',
		'}',
		'',
		'window.__rusty3js = {',
		'\twidth,',
		'\theight,',
		'\tfps,',
		`\tdurationInFrames: ${ totalFrames },`,
		'\tcanvas: renderer.domElement,',
		'\trenderFrameSync: ( frame ) => renderFrame( frame ),',
		'\tcapturePng: async ( frame ) => {',
		'\t\trenderFrame( frame );',
		'\t\treturn renderer.domElement.toDataURL( \'image/png\' );',
		'\t}',
		'};',
		'',
		'if ( ! isHeadless ) {',
		'\tlet previewFrame = 0;',
		'\trenderer.setAnimationLoop( () => {',
		'\t\trenderFrame( previewFrame );',
		`\t\tpreviewFrame = ( previewFrame + 1 ) % ${ totalFrames };`,
		'\t} );',
		'} else {',
		'\trenderFrame( 0 );',
		'}'
	].join( '\n' );

	let scriptBody = '';

	if ( templateId === 'explainer' ) {

		scriptBody = [
			'import * as THREE from \'three/webgpu\';',
			'import { pass } from \'three/tsl\';',
			'import { CineCamera } from \'three/addons/cine/CineCamera.js\';',
			'import { StudioLightRig } from \'three/addons/cine/StudioLightRig.js\';',
			'import { applyLookPreset } from \'three/addons/cine/LookPresets.js\';',
			'import { ArchitecturalKit, buildRoom } from \'three/addons/scene/ArchitecturalKit.js\';',
			'import { buildStylizedCharacter } from \'three/addons/animation/StylizedCharacterBuilder.js\';',
			'import { BarChart3D, Callout3D, Cloner, StepEffector } from \'three/addons/mograph/MoGraph.js\';',
			'import { CinematicGI } from \'three/addons/lighting/CinematicGI.js\';',
			'import { cinePost } from \'three/addons/tsl/display/CinePostNode.js\';',
			'import { resolveShotAtFrame } from \'three/addons/offline/ShotManifest.js\';',
			'',
			`const MANIFEST = ${ manifestJson };`,
			'const { width, height, fps } = MANIFEST;',
			'',
			'const renderer = new THREE.WebGPURenderer( { antialias: true } );',
			'renderer.setPixelRatio( 1 );',
			'renderer.setSize( width, height, false );',
			'renderer.shadowMap.enabled = true;',
			'document.body.appendChild( renderer.domElement );',
			'await renderer.init();',
			'',
			'const scene = new THREE.Scene();',
			'scene.background = new THREE.Color( 0x111520 );',
			'',
			'const camera = new CineCamera( { sensorPreset: \'FULL_FRAME\', aspect: width / height, focalLength: 35, fStop: 2.8, fps } );',
			'camera.position.set( - 1.2, 1.8, 5.0 );',
			'camera.lookAt( 0, 1.35, 0 );',
			'',
			'// ArchitecturalKit studio room',
			'const room = buildRoom( { width: 9, depth: 8, height: 4.2, kit: ArchitecturalKit } );',
			'scene.add( room );',
			'',
			'// StylizedCharacterBuilder presenter host',
			'const host = buildStylizedCharacter( { archetype: \'EXPLAINER_HOST\' } );',
			'host.position.set( - 0.9, 0, - 0.4 );',
			'scene.add( host );',
			'',
			'// MoGraph 3D bar chart, callout, and cloner accent array',
			'const chart = new BarChart3D( { values: [ 0.35, 0.62, 0.85, 1.0 ], barWidth: 0.24, spacing: 0.36, maxHeight: 1.6 } );',
			'chart.position.set( 1.2, 0.2, - 0.6 );',
			'scene.add( chart );',
			'',
			'const callout = new Callout3D( { text: \'Rusty3JS Explainer\', anchor: new THREE.Vector3( 1.2, 1.9, - 0.6 ) } );',
			'scene.add( callout );',
			'',
			'const cloner = new Cloner( new THREE.BoxGeometry( 0.14, 0.14, 0.14 ), new THREE.MeshStandardMaterial( { color: 0x3b82f6, roughness: 0.35 } ), { count: 6, mode: \'linear\', spacing: [ 0.28, 0, 0 ] } );',
			'cloner.addEffector( new StepEffector( { position: [ 0, 0.08, 0 ] } ) );',
			'cloner.position.set( 0.5, 0.08, 0.7 );',
			'scene.add( cloner );',
			'',
			'// Studio lighting + hybrid CinematicGI',
			'const lightRig = new StudioLightRig( { preset: \'THREE_POINT\' } );',
			'scene.add( lightRig );',
			'',
			'const gi = new CinematicGI( scene, camera, { preset: \'STUDIO\' } );',
			'const postProcessing = new THREE.PostProcessing( renderer );',
			'const basePass = gi.getOutputNode ? gi.getOutputNode() : pass( scene, camera );',
			'const cineNode = cinePost( basePass, {} );',
			'postProcessing.outputNode = cineNode;',
			'applyLookPreset( \'PIXAR_WARM\', { renderer, cinePost: cineNode } );',
			'',
			'function renderFrame( frameIndex ) {',
			'\tconst resolved = resolveShotAtFrame( MANIFEST, frameIndex ) || { localTime: frameIndex / fps, globalTime: frameIndex / fps, shotIndex: 0 };',
			'\tconst t = resolved.globalTime;',
			'\thost.rotation.y = Math.sin( t * 0.8 ) * 0.15;',
			'\tchart.scale.y = Math.min( 1, 0.2 + t * 0.35 );',
			'\tcloner.update();',
			'\tconst shotProgress = resolved.shot ? resolved.localFrame / Math.max( 1, resolved.shot.durationFrames - 1 ) : 0;',
			'\tcamera.position.set( - 1.4 + shotProgress * 2.2, 1.75, 4.8 - resolved.shotIndex * 0.45 );',
			'\tcamera.lookAt( 0.25, 1.3, - 0.4 );',
			'\tpostProcessing.render();',
			'}',
			commonFooter
		].join( '\n' );

	} else if ( templateId === 'short-film' ) {

		scriptBody = [
			'import * as THREE from \'three/webgpu\';',
			'import { pass } from \'three/tsl\';',
			'import { CineCamera } from \'three/addons/cine/CineCamera.js\';',
			'import { applyLookPreset } from \'three/addons/cine/LookPresets.js\';',
			'import { PhysicalSkyNode, physicalSky } from \'three/addons/tsl/display/PhysicalSkyNode.js\';',
			'import { VolumetricCloudsNode, volumetricClouds } from \'three/addons/tsl/display/VolumetricCloudsNode.js\';',
			'import { buildTerrain, sampleTerrainHeight } from \'three/addons/scene/TerrainGenerator.js\';',
			'import { createWaterMaterial } from \'three/addons/tsl/materials/WaterSurfaceNode.js\';',
			'import { cinePost } from \'three/addons/tsl/display/CinePostNode.js\';',
			'import { resolveShotAtFrame } from \'three/addons/offline/ShotManifest.js\';',
			'',
			`const MANIFEST = ${ manifestJson };`,
			'const { width, height, fps } = MANIFEST;',
			'',
			'const renderer = new THREE.WebGPURenderer( { antialias: true } );',
			'renderer.setPixelRatio( 1 );',
			'renderer.setSize( width, height, false );',
			'renderer.shadowMap.enabled = true;',
			'document.body.appendChild( renderer.domElement );',
			'await renderer.init();',
			'',
			'const scene = new THREE.Scene();',
			'const camera = new CineCamera( { sensorPreset: \'ARRI_ALEXA_65\', aspect: width / height, focalLength: 28, fStop: 4.0, fps } );',
			'camera.position.set( - 8, 6.5, 22 );',
			'camera.lookAt( 0, 2.0, - 12 );',
			'',
			'// PhysicalSkyNode + VolumetricCloudsNode backdrop',
			'const skyNode = physicalSky( { preset: \'GOLDEN_HOUR\' } );',
			'const cloudNode = volumetricClouds( skyNode, { preset: \'GOLDEN_HOUR\', coverage: 0.52 } );',
			'void PhysicalSkyNode;',
			'void VolumetricCloudsNode;',
			'scene.backgroundNode = cloudNode;',
			'',
			'const sun = new THREE.DirectionalLight( 0xffd2a1, 3.2 );',
			'sun.position.set( 35, 18, - 28 );',
			'sun.castShadow = true;',
			'scene.add( sun );',
			'scene.add( new THREE.HemisphereLight( 0x9ec5ff, 0x3b2f24, 0.85 ) );',
			'',
			'// TerrainGenerator procedural valley + WaterSurfaceNode lake',
			'const terrain = buildTerrain( { preset: \'ALPINE_VALLEY\', size: 80, segments: 96, heightScale: 7.5, seed: 42 } );',
			'scene.add( terrain );',
			'',
			'const waterMat = createWaterMaterial( { preset: \'COASTAL\', waveHeight: 0.14 } );',
			'const water = new THREE.Mesh( new THREE.PlaneGeometry( 80, 80, 64, 64 ), waterMat );',
			'water.rotation.x = - Math.PI * 0.5;',
			'water.position.y = sampleTerrainHeight( terrain, 0, 0 ) * 0.15 + 0.4;',
			'scene.add( water );',
			'',
			'const postProcessing = new THREE.PostProcessing( renderer );',
			'const scenePass = pass( scene, camera );',
			'const cineNode = cinePost( scenePass, {} );',
			'postProcessing.outputNode = cineNode;',
			'applyLookPreset( \'ANIME_GOLDEN_HOUR\', { renderer, cinePost: cineNode } );',
			'',
			'function renderFrame( frameIndex ) {',
			'\tconst resolved = resolveShotAtFrame( MANIFEST, frameIndex ) || { localTime: frameIndex / fps, globalTime: frameIndex / fps, shotIndex: 0 };',
			'\tconst t = resolved.globalTime;',
			'\tif ( cloudNode.time ) cloudNode.time.value = t;',
			'\tif ( waterMat.userData && waterMat.userData.timeUniform ) waterMat.userData.timeUniform.value = t;',
			'\tcamera.position.set( - 8 + t * 2.4, 5.8 - resolved.shotIndex * 1.1, 20 - t * 1.8 );',
			'\tcamera.lookAt( 0, 1.8, - 10 );',
			'\tpostProcessing.render();',
			'}',
			commonFooter
		].join( '\n' );

	} else if ( templateId === 'comic-action' ) {

		scriptBody = [
			'import * as THREE from \'three/webgpu\';',
			'import { mrt, normalView, output, pass } from \'three/tsl\';',
			'import { CineCamera } from \'three/addons/cine/CineCamera.js\';',
			'import { applyLookPreset } from \'three/addons/cine/LookPresets.js\';',
			'import { StylizedToonNodeMaterial } from \'three/addons/tsl/stylized/StylizedToonNode.js\';',
			'import { halftoneShadow } from \'three/addons/tsl/stylized/HalftoneHatchNode.js\';',
			'import { inkOutline } from \'three/addons/tsl/stylized/InkOutlineNode.js\';',
			'import { quantizeTime } from \'three/addons/animation/Sequencer.js\';',
			'import { cinePost } from \'three/addons/tsl/display/CinePostNode.js\';',
			'import { resolveShotAtFrame } from \'three/addons/offline/ShotManifest.js\';',
			'',
			`const MANIFEST = ${ manifestJson };`,
			'const { width, height, fps } = MANIFEST;',
			'',
			'const renderer = new THREE.WebGPURenderer( { antialias: true } );',
			'renderer.setPixelRatio( 1 );',
			'renderer.setSize( width, height, false );',
			'document.body.appendChild( renderer.domElement );',
			'await renderer.init();',
			'',
			'const scene = new THREE.Scene();',
			'scene.background = new THREE.Color( 0x161228 );',
			'',
			'const camera = new CineCamera( { sensorPreset: \'SUPER_35\', aspect: width / height, focalLength: 28, fStop: 4.0, fps } );',
			'camera.position.set( - 2.2, 1.5, 4.4 );',
			'camera.lookAt( 0, 1.4, 0 );',
			'',
			'const keyLight = new THREE.DirectionalLight( 0xfff0d4, 3.0 );',
			'keyLight.position.set( 4, 7, 5 );',
			'scene.add( keyLight );',
			'const rimLight = new THREE.DirectionalLight( 0xff2e88, 2.2 );',
			'rimLight.position.set( - 5, 3, - 4 );',
			'scene.add( rimLight );',
			'scene.add( new THREE.AmbientLight( 0x2d2a5a, 0.7 ) );',
			'',
			'// StylizedToonNodeMaterial hero action figure & arena plinth',
			'const heroMat = new StylizedToonNodeMaterial( { color: 0xff3b5c, bands: 3, rimStrength: 0.75, rimColor: 0x38bdf8 } );',
			'const accentMat = new StylizedToonNodeMaterial( { color: 0xfacc15, bands: 3, rimStrength: 0.6 } );',
			'const arenaMat = new StylizedToonNodeMaterial( { color: 0x2a2748, bands: 2 } );',
			'',
			'const arena = new THREE.Mesh( new THREE.CylinderGeometry( 4.2, 4.6, 0.5, 24 ), arenaMat );',
			'arena.position.y = - 0.25;',
			'scene.add( arena );',
			'',
			'const heroRig = new THREE.Group();',
			'const core = new THREE.Mesh( new THREE.TorusKnotGeometry( 0.68, 0.22, 96, 20 ), heroMat );',
			'core.position.y = 1.45;',
			'const ring = new THREE.Mesh( new THREE.TorusGeometry( 1.25, 0.08, 12, 48 ), accentMat );',
			'ring.position.y = 1.45;',
			'heroRig.add( core, ring );',
			'scene.add( heroRig );',
			'',
			'// Stylized comic post-processing: halftoneShadow + inkOutline + cinePost',
			'const postProcessing = new THREE.PostProcessing( renderer );',
			'const scenePass = pass( scene, camera );',
			'scenePass.setMRT( mrt( { output, normal: normalView } ) );',
			'const colorTex = scenePass.getTextureNode( \'output\' );',
			'const depthTex = scenePass.getTextureNode( \'depth\' );',
			'const normalTex = scenePass.getTextureNode( \'normal\' );',
			'const halftoned = halftoneShadow( colorTex, { dotScale: 160, shadowThreshold: 0.42 } );',
			'const inked = inkOutline( halftoned, depthTex, normalTex, camera, { thickness: 1.8 } );',
			'const cineNode = cinePost( inked, {} );',
			'postProcessing.outputNode = cineNode;',
			'applyLookPreset( \'SPIDERVERSE_COMIC\', { renderer, cinePost: cineNode } );',
			'',
			'function renderFrame( frameIndex ) {',
			'\tconst resolved = resolveShotAtFrame( MANIFEST, frameIndex ) || { globalTime: frameIndex / fps, shotIndex: 0 };',
			'\tconst t = resolved.globalTime;',
			'\tconst stepped = quantizeTime( t, 12 );',
			'\tcore.rotation.set( stepped * 1.4, stepped * 2.1, stepped * 0.6 );',
			'\tring.rotation.set( Math.PI * 0.35, - stepped * 2.6, stepped * 0.8 );',
			'\theroRig.position.y = Math.abs( Math.sin( stepped * 3.0 ) ) * 0.35;',
			'\tconst angle = stepped * 0.8 + resolved.shotIndex * 1.1;',
			'\tcamera.position.set( Math.sin( angle ) * 4.2, 1.55, Math.cos( angle ) * 4.2 );',
			'\tcamera.lookAt( 0, 1.45, 0 );',
			'\tpostProcessing.render();',
			'}',
			commonFooter
		].join( '\n' );

	} else {

		scriptBody = [
			'import * as THREE from \'three/webgpu\';',
			'import { pass } from \'three/tsl\';',
			'import { CineCamera } from \'three/addons/cine/CineCamera.js\';',
			'import { StudioLightRig } from \'three/addons/cine/StudioLightRig.js\';',
			'import { applyLookPreset } from \'three/addons/cine/LookPresets.js\';',
			'import { StudioHDRIEnvironment, createStudioEnvironmentTexture } from \'three/addons/environments/StudioHDRIEnvironment.js\';',
			'import { createStudioMaterial } from \'three/addons/cine/MaterialLibrary.js\';',
			'import { OfflineAccumulatorWebGPU } from \'three/addons/offline/OfflineAccumulatorWebGPU.js\';',
			'import { CinePostNode, cinePost } from \'three/addons/tsl/display/CinePostNode.js\';',
			'import { resolveShotAtFrame } from \'three/addons/offline/ShotManifest.js\';',
			'',
			`const MANIFEST = ${ manifestJson };`,
			'const { width, height, fps } = MANIFEST;',
			'',
			'const renderer = new THREE.WebGPURenderer( { antialias: true } );',
			'renderer.setPixelRatio( 1 );',
			'renderer.setSize( width, height, false );',
			'renderer.shadowMap.enabled = true;',
			'document.body.appendChild( renderer.domElement );',
			'await renderer.init();',
			'',
			'const scene = new THREE.Scene();',
			'scene.background = new THREE.Color( 0x0b0d12 );',
			'',
			'const camera = new CineCamera( { sensorPreset: \'FULL_FRAME\', aspect: width / height, focalLength: 85, fStop: 2.0, focusDistance: 3.1, fps } );',
			'camera.position.set( 0, 1.15, 3.2 );',
			'camera.lookAt( 0, 0.85, 0 );',
			'',
			'// StudioHDRIEnvironment + StudioLightRig commercial lighting',
			'void StudioHDRIEnvironment;',
			'const envHandle = createStudioEnvironmentTexture( renderer, \'SOFTBOX_GALLERY\', { exposure: 1.0 } );',
			'scene.environment = envHandle.texture;',
			'',
			'const lightRig = new StudioLightRig( { preset: \'SOFT_COMMERCIAL\' } );',
			'scene.add( lightRig );',
			'',
			'// MaterialLibrary luxury studio materials',
			'const goldMat = createStudioMaterial( \'BRUSHED_GOLD\' );',
			'const steelMat = createStudioMaterial( \'BRUSHED_STEEL\' );',
			'const glassMat = createStudioMaterial( \'FROSTED_GLASS\' );',
			'const plinthMat = createStudioMaterial( \'CONCRETE_STUDIO\' );',
			'',
			'const plinth = new THREE.Mesh( new THREE.CylinderGeometry( 1.25, 1.35, 0.36, 64 ), plinthMat );',
			'plinth.position.y = 0.18;',
			'plinth.receiveShadow = true;',
			'scene.add( plinth );',
			'',
			'const product = new THREE.Group();',
			'const body = new THREE.Mesh( new THREE.CylinderGeometry( 0.44, 0.48, 0.92, 64 ), steelMat );',
			'body.position.y = 0.82;',
			'const collar = new THREE.Mesh( new THREE.TorusGeometry( 0.46, 0.055, 24, 64 ), goldMat );',
			'collar.rotation.x = Math.PI * 0.5;',
			'collar.position.y = 1.24;',
			'const crown = new THREE.Mesh( new THREE.SphereGeometry( 0.34, 48, 32 ), glassMat );',
			'crown.position.y = 1.38;',
			'product.add( body, collar, crown );',
			'scene.add( product );',
			'',
			'// OfflineAccumulatorWebGPU + CinePostNode production pipeline',
			'void CinePostNode;',
			'const postProcessing = new THREE.PostProcessing( renderer );',
			'const scenePass = pass( scene, camera );',
			'const cineNode = cinePost( scenePass, {} );',
			'postProcessing.outputNode = cineNode;',
			'applyLookPreset( \'STUDIO_PRODUCT\', { renderer, cinePost: cineNode } );',
			'',
			'const accumulator = new OfflineAccumulatorWebGPU( renderer, {',
			'\twidth,',
			'\theight,',
			'\ttemporalSamples: MANIFEST.quality.temporalSamples,',
			'\tspatialSamples: MANIFEST.quality.spatialSamples,',
			'\tshutterAngle: MANIFEST.quality.shutterAngle',
			'} );',
			'',
			'function updateProductAtTime( t, shotIndex ) {',
			'\tproduct.rotation.y = t * 0.75;',
			'\tconst orbit = - 0.5 + t * 0.4 + shotIndex * 0.8;',
			'\tcamera.position.set( Math.sin( orbit ) * 3.1, 1.18, Math.cos( orbit ) * 3.1 );',
			'\tcamera.lookAt( 0, 0.92, 0 );',
			'}',
			'',
			'function renderFrame( frameIndex ) {',
			'\tconst resolved = resolveShotAtFrame( MANIFEST, frameIndex ) || { globalTime: frameIndex / fps, shotIndex: 0 };',
			'\taccumulator.renderFrameSync( {',
			'\t\tscene,',
			'\t\tcamera,',
			'\t\tframeIndex,',
			'\t\tupdateScene: ( sampleTime ) => updateProductAtTime( sampleTime, resolved.shotIndex ),',
			'\t\trenderSample: () => postProcessing.render()',
			'\t} );',
			'}',
			commonFooter
		].join( '\n' );

	}

	return _wrapSceneHtml( manifest.name, `${ tpl.title } (${ manifest.width }x${ manifest.height } @ ${ manifest.fps }fps)`, scriptBody );

}

/**
 * Generates a quickstart `README.md` for a scaffolded Rusty3JS film project.
 *
 * @private
 * @param {string} templateId - Template key.
 * @param {Object} manifest - Generated ShotManifest object.
 * @return {string} Markdown README text.
 */
function _buildReadme( templateId, manifest ) {

	const tpl = TEMPLATES[ templateId ];
	const totalFrames = manifest.shots.reduce( ( acc, shot ) => acc + shot.durationFrames, 0 );

	return [
		`# ${ manifest.name }`,
		'',
		`Scaffolded with **Rusty3JS** (\`${ templateId }\` template — ${ tpl.title }).`,
		'',
		`> ${ tpl.description }`,
		'',
		'## Project Specification',
		'',
		`- **Template:** \`${ templateId }\``,
		`- **Resolution:** ${ manifest.width }x${ manifest.height } @ ${ manifest.fps } fps`,
		`- **Shots:** ${ manifest.shots.length } (${ totalFrames } frames total)`,
		`- **Look Preset:** \`${ tpl.look }\``,
		`- **Featured Modules:** ${ tpl.modules.map( ( m ) => `\`${ m }\`` ).join( ', ' ) }`,
		'',
		'## Quickstart Commands',
		'',
		'```bash',
		'# Render the full multi-shot manifest to MP4',
		'npm run render',
		'',
		'# Generate a visual HTML storyboard contact sheet',
		'npm run storyboard',
		'',
		'# Render keyframe PNG stills',
		'npm run stills',
		'```',
		'',
		'Or invoke `rusty3js-render` directly:',
		'',
		'```bash',
		'rusty3js-render manifest manifest.json out/film.mp4 --page scene.html --root .',
		'rusty3js-render storyboard manifest.json out/storyboard.html --page scene.html --root .',
		'rusty3js-render stills scene.html out/stills --frames 0,30,60 --root .',
		'```',
		''
	].join( '\n' );

}

/**
 * Scaffolds a ready-to-render Rusty3JS film project directory containing `package.json`,
 * `manifest.json`, `scene.html`, and `README.md`.
 *
 * @param {string} targetDir - Destination project directory path (created if missing).
 * @param {Object} [options={}] - Scaffolding options.
 * @param {string} [options.template='explainer'] - Template key from {@link TEMPLATES}.
 * @param {string} [options.name] - Film/project name (defaults to target directory basename).
 * @param {number} [options.width=1280] - Output video width in pixels (positive integer).
 * @param {number} [options.height=720] - Output video height in pixels (positive integer).
 * @param {number} [options.fps=30] - Timeline frames per second (positive finite number).
 * @return {{ targetDir: string, template: string, name: string, width: number, height: number, fps: number, files: Array<string>, manifest: Object }} Scaffold result.
 */
function scaffoldProject( targetDir, options = {} ) {

	if ( typeof targetDir !== 'string' || targetDir.trim().length === 0 ) {

		throw new Error( 'scaffoldProject: targetDir must be a non-empty string.' );

	}

	const opts = options || {};
	const template = opts.template !== undefined ? String( opts.template ).trim().toLowerCase() : 'explainer';

	if ( ! TEMPLATES[ template ] ) {

		throw new Error( `scaffoldProject: Unknown template "${ opts.template }". Expected one of: ${ Object.keys( TEMPLATES ).join( ', ' ) }.` );

	}

	const absTarget = path.resolve( targetDir );
	const name = typeof opts.name === 'string' && opts.name.trim().length > 0
		? opts.name.trim()
		: ( path.basename( absTarget ) || 'MyFilm' );

	const width = opts.width !== undefined ? Number( opts.width ) : 1280;
	const height = opts.height !== undefined ? Number( opts.height ) : 720;
	const fps = opts.fps !== undefined ? Number( opts.fps ) : 30;

	if ( ! Number.isInteger( width ) || width <= 0 ) {

		throw new Error( `scaffoldProject: width must be a positive integer (received ${ opts.width }).` );

	}

	if ( ! Number.isInteger( height ) || height <= 0 ) {

		throw new Error( `scaffoldProject: height must be a positive integer (received ${ opts.height }).` );

	}

	if ( ! Number.isFinite( fps ) || fps <= 0 ) {

		throw new Error( `scaffoldProject: fps must be a positive finite number (received ${ opts.fps }).` );

	}

	const manifest = _buildManifest( template, name, width, height, fps );
	const packageJsonText = _buildPackageJson( template, name );
	const manifestJsonText = JSON.stringify( manifest, null, 2 ) + '\n';
	const sceneHtmlText = _buildSceneHtml( template, manifest );
	const readmeText = _buildReadme( template, manifest );

	mkdirSync( absTarget, { recursive: true } );

	const pkgPath = path.join( absTarget, 'package.json' );
	const manifestPath = path.join( absTarget, 'manifest.json' );
	const scenePath = path.join( absTarget, 'scene.html' );
	const readmePath = path.join( absTarget, 'README.md' );

	writeFileSync( pkgPath, packageJsonText, 'utf8' );
	writeFileSync( manifestPath, manifestJsonText, 'utf8' );
	writeFileSync( scenePath, sceneHtmlText, 'utf8' );
	writeFileSync( readmePath, readmeText, 'utf8' );

	return {
		targetDir: absTarget,
		template,
		name,
		width,
		height,
		fps,
		files: [ pkgPath, manifestPath, scenePath, readmePath ],
		manifest
	};

}

/**
 * Reads a CLI option supporting both `--flag value` and `--flag=value` syntax.
 *
 * @private
 * @param {Array<string>} argv - CLI argument tokens.
 * @param {string} flag - Flag name including leading `--`.
 * @param {(string|undefined)} fallback - Default value when flag is absent.
 * @return {(string|undefined)} Parsed option value or fallback.
 */
function _getOpt( argv, flag, fallback ) {

	const eqPrefix = `${ flag }=`;

	for ( let i = 0; i < argv.length; i ++ ) {

		const token = argv[ i ];

		if ( token === flag ) {

			return i + 1 < argv.length && ! argv[ i + 1 ].startsWith( '--' ) ? argv[ i + 1 ] : fallback;

		}

		if ( token.startsWith( eqPrefix ) ) {

			const value = token.slice( eqPrefix.length );
			return value.length > 0 ? value : fallback;

		}

	}

	return fallback;

}

/**
 * Determines whether this module is being executed directly as a CLI entrypoint.
 *
 * @private
 * @return {boolean} True when invoked directly from Node CLI.
 */
function _isDirectExecution() {

	if ( ! process.argv[ 1 ] ) return false;

	try {

		const selfFile = fileURLToPath( import.meta.url );
		let resolvedArgv = path.resolve( process.argv[ 1 ] );
		let resolvedSelf = path.resolve( selfFile );

		try {

			resolvedArgv = realpathSync( resolvedArgv );
			resolvedSelf = realpathSync( resolvedSelf );

		} catch ( realpathErr ) {

			// Fall back to path.resolve comparison

		}

		if ( process.platform === 'win32' ) {

			return resolvedArgv.toLowerCase() === resolvedSelf.toLowerCase();

		}

		return resolvedArgv === resolvedSelf;

	} catch ( err ) {

		return false;

	}

}

/**
 * Executes the CLI argument parser and project scaffolder.
 *
 * @private
 * @param {Array<string>} argv - Command-line arguments excluding `node` and script path.
 */
function _runCli( argv ) {

	if ( argv.includes( '--help' ) || argv.includes( '-h' ) ) {

		console.log( USAGE );
		process.exit( 0 );

	}

	const targetDir = argv[ 0 ];

	if ( ! targetDir || targetDir.startsWith( '--' ) ) {

		console.error( USAGE );
		process.exit( 2 );

	}

	const template = _getOpt( argv, '--template', 'explainer' );
	const name = _getOpt( argv, '--name', undefined );
	const width = Number( _getOpt( argv, '--width', '1280' ) );
	const height = Number( _getOpt( argv, '--height', '720' ) );
	const fps = Number( _getOpt( argv, '--fps', '30' ) );

	try {

		const res = scaffoldProject( targetDir, {
			template,
			name,
			width,
			height,
			fps
		} );

		console.log( `Scaffolded Rusty3JS "${ res.template }" project "${ res.name }" (${ res.width }x${ res.height } @ ${ res.fps }fps) -> ${ res.targetDir }` );
		console.log( `Files created: ${ res.files.map( ( f ) => path.basename( f ) ).join( ', ' ) }` );

	} catch ( err ) {

		console.error( `Error: ${ err.message }\n\n${ USAGE }` );
		process.exit( 2 );

	}

}

if ( _isDirectExecution() ) {

	_runCli( process.argv.slice( 2 ) );

}

export {
	TEMPLATES,
	scaffoldProject
};
