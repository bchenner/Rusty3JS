import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
	BoxGeometry,
	Color,
	DataTexture,
	DataUtils,
	FloatType,
	Mesh,
	MeshPhysicalMaterial,
	RGBAFormat,
	SRGBColorSpace,
	Scene,
	SpotLight,
	UnsignedByteType,
	Vector2
} from 'three';

import {
	MODERN_LIGHTING_PRESETS,
	ModernLightingRig,
	createModernLightingRig,
	kelvinToColor
} from '../../examples/jsm/lights/ModernLightingRig.js';
import { LightBlocker } from '../../examples/jsm/lights/LightBlocker.js';
import {
	WebGPUPathTracer,
	buildEnvMapImportanceData,
	extractSceneForPathTracing,
	generateDenoiserWGSL,
	generatePathTracerWGSL
} from '../../examples/jsm/cine/WebGPUPathTracer.js';

describe( 'Rusty3JS v0.11.0 Modern Lighting — ModernLightingRig & Kelvin Calibration', () => {

	it( 'contains ZERO three/webgpu or three/tsl imports (100% WebGL2 & WebGPU compatible)', () => {

		const src = fs.readFileSync( path.resolve( 'examples/jsm/lights/ModernLightingRig.js' ), 'utf8' );
		assert.equal( /^\s*import\s+[\s\S]*?from\s+['"]three\/(webgpu|tsl)['"]/m.test( src ), false );

	} );

	it( 'converts physical Kelvin blackbody temperatures monotonically from warm ember to cool twilight', () => {

		const ember = kelvinToColor( 2000 );
		const daylight = kelvinToColor( 5600 );
		const twilight = kelvinToColor( 9500 );

		assert.ok( ember.r > ember.b * 3.0, '2000K ember must be strongly warm red-orange' );
		assert.ok( Math.abs( daylight.r - daylight.b ) < 0.25, '5600K daylight must be near-neutral white' );
		assert.ok( twilight.b > twilight.r, '9500K twilight must skew cool blue' );

	} );

	it( 'exposes all 5 frozen studio presets, calibrates scene envIntensity, and jitters area softboxes deterministically', () => {

		assert.equal( Object.isFrozen( MODERN_LIGHTING_PRESETS ), true );
		const keys = [ 'ARCHITECTURAL_DAYLIGHT', 'GALLERY_EDITORIAL', 'DRAMATIC_FORGE', 'PRODUCT_MACRO_OCTANE', 'CINEMA_NOIR_GOBO' ];
		const scene = new Scene();
		scene.environmentIntensity = 1.0;

		const rig = createModernLightingRig( 'ARCHITECTURAL_DAYLIGHT', { subjectRadius: 2.0 } );
		assert.equal( rig instanceof ModernLightingRig, true );
		assert.equal( rig.isModernLightingRig, true );
		rig.applyToScene( scene );
		assert.ok( scene.environmentIntensity <= 0.45, 'Modern rig must cap ambient HDRI wash to preserve shadow contrast' );
		assert.equal( rig.negativeFillFlag.mode, 'flag' );

		const p0 = rig.applySubSampleJitter( 0, 16 ).clone();
		const p1 = rig.applySubSampleJitter( 1, 16 ).clone();
		assert.ok( p0.distanceTo( p1 ) > 0.05, 'Sub-sample softbox jitter must move shadow spotlight across emitter area' );
		rig.resetSubSample();
		assert.equal( rig.keyRig.shadowLight.position.length(), 0 );

		for ( const k of keys ) {

			rig.setPreset( k );
			assert.equal( rig.preset, k );

		}

		assert.ok( rig.goboProjector !== null, 'CINEMA_NOIR_GOBO must activate GoboLightProjector' );
		rig.dispose();

	} );

} );

describe( 'Rusty3JS v0.11.0 Modern Lighting — Path Tracer Textures, 360° HDRI MIS, SpotLights & Demodulation', () => {

	it( 'extracts 2D PBR texture arrays, SpotLights, and camera-invisible LightBlocker negative-fill flags', () => {

		const scene = new Scene();

		// 4x4 sRGB albedo DataTexture + normal + roughness
		const albData = new Uint8Array( 4 * 4 * 4 );
		const normData = new Uint8Array( 4 * 4 * 4 );
		const roughData = new Uint8Array( 4 * 4 * 4 );
		for ( let i = 0; i < 16; i ++ ) {

			albData[ i * 4 ] = 180;
			albData[ i * 4 + 1 ] = 90;
			albData[ i * 4 + 2 ] = 45;
			albData[ i * 4 + 3 ] = 255;

			normData[ i * 4 ] = 128;
			normData[ i * 4 + 1 ] = 148;
			normData[ i * 4 + 2 ] = 250;
			normData[ i * 4 + 3 ] = 255;

			roughData[ i * 4 ] = 200;
			roughData[ i * 4 + 1 ] = 110;
			roughData[ i * 4 + 2 ] = 0;
			roughData[ i * 4 + 3 ] = 255;

		}

		const map = new DataTexture( albData, 4, 4, RGBAFormat, UnsignedByteType );
		map.colorSpace = SRGBColorSpace;
		map.repeat.set( 2, 3 );
		const normalMap = new DataTexture( normData, 4, 4, RGBAFormat, UnsignedByteType );
		const roughnessMap = new DataTexture( roughData, 4, 4, RGBAFormat, UnsignedByteType );

		const mat = new MeshPhysicalMaterial( {
			name: 'Scanned2K_dark_wood',
			color: 0xffffff,
			map,
			normalMap,
			normalScale: new Vector2( 1.25, 1.25 ),
			roughnessMap,
			roughness: 0.9
		} );
		scene.add( new Mesh( new BoxGeometry( 1, 1, 1 ), mat ) );

		// Camera-invisible negative-fill LightBlocker flag
		const flag = new LightBlocker( { mode: 'flag', width: 3, height: 3 } );
		flag.position.set( - 2.5, 1.0, 0 );
		scene.add( flag );

		// Transparent emissive 2D decal (OLED face): must tag EMISSIVE_MAP (32) + ALPHA_CUTOUT (64)
		// and NOT pollute NEE lightList with untextured solid-white triangle emitters
		const decalMat = new MeshPhysicalMaterial( {
			name: 'OLED_2D_Face',
			color: 0xffffff,
			map,
			emissive: new Color( 0xffffff ),
			emissiveMap: map,
			emissiveIntensity: 1.65,
			transparent: true
		} );
		scene.add( new Mesh( new BoxGeometry( 0.5, 0.5, 0.02 ), decalMat ) );

		// ModernLightingRig: AreaLightShadowRig.shadowLight proxy must be skipped so it doesn't double-light in PT!
		const rig = createModernLightingRig( 'ARCHITECTURAL_DAYLIGHT', { enableRimSpot: false } );
		rig.applyToScene( scene );

		// Physical SpotLight (standalone, NOT an AreaLightShadowRig proxy)
		const spot = new SpotLight( new Color( 0xffddaa ), 14.0, 12, Math.PI / 4, 0.5 );
		spot.position.set( 2, 4, 2 );
		scene.add( spot, spot.target );

		const extracted = extractSceneForPathTracing( scene, { textureSize: 64 } );
		assert.equal( extracted.albedoLayerCount, 1 );
		assert.equal( extracted.normalLayerCount, 1 );
		assert.equal( extracted.armLayerCount, 1 );

		const woodRec = extracted.materialList.find( ( m ) => m.name === 'Scanned2K_dark_wood' );
		assert.ok( woodRec );
		assert.equal( woodRec.albedoLayer, 0 );
		assert.equal( woodRec.normalLayer, 0 );
		assert.equal( woodRec.armLayer, 0 );
		assert.equal( woodRec.proceduralType, 0, 'Real textured material must not be overridden by procedural heuristics' );
		assert.equal( woodRec.repeatX, 2 );
		assert.equal( woodRec.repeatY, 3 );
		assert.ok( Math.abs( woodRec.normalScale - 1.25 ) < 1e-5 );

		const decalRec = extracted.materialList.find( ( m ) => m.name === 'OLED_2D_Face' );
		assert.ok( decalRec );
		assert.equal( ( decalRec.matFlags & 32 ) !== 0, true, 'emissiveMap must set PT_MAT_FLAG_EMISSIVE_MAP (32)' );
		assert.equal( ( decalRec.matFlags & 64 ) !== 0, true, 'transparent map must set PT_MAT_FLAG_ALPHA_CUTOUT (64)' );

		const flagRec = extracted.materialList.find( ( m ) => ( m.matFlags & 16 ) !== 0 );
		assert.ok( flagRec, 'LightBlocker flag must be tagged camera-invisible for primary rays while blocking bounce/shadow rays' );

		const spotRecs = extracted.lightList.filter( ( l ) => l.typeName === 'SPOT' );
		assert.equal( spotRecs.length, 1, 'Standalone SpotLight extracted while AreaLightShadowRig.shadowLight proxy is skipped' );
		assert.equal( spotRecs[ 0 ].type, 4 );
		const emissiveTris = extracted.lightList.filter( ( l ) => l.typeName === 'EMISSIVE_TRI' );
		assert.equal( emissiveTris.length, 0, 'Textured alpha-cutout emissive decals must not become untextured white NEE emitters' );

		rig.dispose();

	} );

	it( 'builds valid normalized 2D CDF importance tables from equirectangular HDRIs with zero NaN', () => {

		const w = 32;
		const h = 16;
		const data = new Float32Array( w * h * 4 );
		for ( let y = 0; y < h; y ++ ) {

			for ( let x = 0; x < w; x ++ ) {

				const i = ( y * w + x ) * 4;
				// Place a bright 40-nit studio softbox in the upper hemisphere
				const isSun = ( y >= 11 && y <= 13 && x >= 12 && x <= 16 );
				data[ i ] = isSun ? 40.0 : 0.2;
				data[ i + 1 ] = isSun ? 38.0 : 0.22;
				data[ i + 2 ] = isSun ? 35.0 : 0.25;
				data[ i + 3 ] = 1.0;

			}

		}

		const hdrTex = new DataTexture( data, w, h, RGBAFormat, FloatType );
		hdrTex.flipY = true;

		const envData = buildEnvMapImportanceData( hdrTex, { cdfWidth: 16, cdfHeight: 8 } );
		assert.equal( envData.width, w );
		assert.equal( envData.height, h );
		assert.equal( envData.cdfWidth, 16 );
		assert.equal( envData.cdfHeight, 8 );
		assert.ok( envData.totalWeight > 0 && Number.isFinite( envData.totalWeight ) );

		// Marginal CDF (row y = cdfHeight) must be monotonically non-decreasing and end at 1.0
		const margStart = envData.cdfHeight * envData.cdfWidth;
		let prev = 0;
		for ( let y = 0; y < envData.cdfHeight; y ++ ) {

			const val = envData.cdfTable[ margStart + y ];
			assert.ok( val >= prev - 1e-6 && val <= 1.0 + 1e-6 );
			prev = val;

		}

		assert.ok( Math.abs( envData.cdfTable[ margStart + envData.cdfHeight - 1 ] - 1.0 ) < 1e-5 );

		// Verify setEnvironmentMap on WebGPUPathTracer accepts the HDRI cleanly
		const pt = new WebGPUPathTracer( null, null, null, { envMap: hdrTex } );
		assert.ok( pt.envMapData !== null );
		pt.setEnvironmentMap( null );
		assert.equal( pt.envMapData, null );

	} );

	it( 'keeps the brightness of every pixel of an HDRI, from floats, half floats and bytes', () => {

		const size = { width: 64, height: 32 };
		const bright = ( i ) => i % 7 === 0 ? 2 ** ( i % 9 - 3 ) * 0.9999 : 0.001 * 1.013 ** ( i % 1000 );
		const floats = Float32Array.from( { length: 64 * 32 * 4 }, ( _, i ) => bright( i ) );
		const half = buildEnvMapImportanceData( { image: { data: Uint16Array.from( floats, DataUtils.toHalfFloat ), ...size }, flipY: true } );
		const float = buildEnvMapImportanceData( { image: { data: floats, ...size }, flipY: true } );

		for ( let i = 0; i < floats.length; i ++ ) {

			const { width } = size, x = i >> 2 & width - 1, y = 31 - Math.floor( i / 4 / width );
			const at = ( y * width + x ) * 4 + i % 4, expected = i % 4 === 3 ? 1 : floats[ i ];

			for ( const { halfFloatRGBA } of [ half, float ] ) {

				const value = DataUtils.fromHalfFloat( halfFloatRGBA[ at ] );
				assert.ok( Math.abs( value / expected - 1 ) < 0.002, `${ expected } became ${ value }` );

			}

		}

		const bytes = buildEnvMapImportanceData( { image: { data: new Uint8Array( 64 * 32 * 3 ).fill( 128 ), ...size } } );
		assert.ok( Math.abs( DataUtils.fromHalfFloat( bytes.halfFloatRGBA[ 0 ] ) - 0.2158605 ) < 0.0002 );
		assert.equal( bytes.halfFloatRGBA[ 3 ], 15360 );

	} );

	it( 'emits valid WGSL with PBR texture arrays, HDRI MIS, SpotLights, demodulated denoising, and <= 8 storage buffers', () => {

		const ptWGSL = generatePathTracerWGSL();
		const dnWGSL = generateDenoiserWGSL();

		const ptStorage = ptWGSL.match( /var<storage/g ) || [];
		assert.ok( ptStorage.length <= 8, `PathTracer exceeded 8 storage buffers: ${ ptStorage.length }` );
		assert.ok( ptWGSL.includes( 'albedoArray: texture_2d_array<f32>' ) );
		assert.ok( ptWGSL.includes( 'normalArray: texture_2d_array<f32>' ) );
		assert.ok( ptWGSL.includes( 'armArray: texture_2d_array<f32>' ) );
		assert.ok( ptWGSL.includes( 'sampleEnvMapMIS' ) );
		assert.ok( ptWGSL.includes( 'applyTangentNormalMap' ) );

		assert.ok( dnWGSL.includes( 'demodulateAlbedo' ) );
		assert.ok( dnWGSL.includes( 'demodFactor' ) );

	} );

} );
