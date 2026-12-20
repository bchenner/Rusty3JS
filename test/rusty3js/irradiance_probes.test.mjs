import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	BackSide,
	Box3,
	BoxGeometry,
	ClampToEdgeWrapping,
	Color,
	DataUtils,
	DirectionalLight,
	DoubleSide,
	FloatType,
	HalfFloatType,
	HemisphereLight,
	InstancedMesh,
	LightsNode,
	LinearFilter,
	Matrix4,
	Mesh,
	MeshPhysicalNodeMaterial,
	MeshStandardMaterial,
	MeshStandardNodeMaterial,
	NoToneMapping,
	PerspectiveCamera,
	PlaneGeometry,
	PointLight,
	RGBAFormat,
	RectAreaLight,
	SRGBColorSpace,
	Scene,
	SphereGeometry,
	Vector3,
	WGSLNodeBuilder,
	WebGPUCoordinateSystem
} from 'three/webgpu';
import {
	context,
	float,
	normalWorld,
	positionWorld,
	sin,
	vec3,
	vec4
} from 'three/tsl';

import {
	IrradianceProbeVolume,
	PROBES_SH_STRIDE,
	bakeIrradianceProbesJS,
	getProbesWasmBridge,
	setProbesWasmBridge
} from '../../examples/jsm/cine/IrradianceProbeVolume.js';
import {
	applyIrradianceVolume,
	applyIrradianceVolumeToScene,
	sampleIrradianceVolume
} from '../../examples/jsm/tsl/lighting/IrradianceVolumeNode.js';

function createWGSLRenderer( enableLighting = true ) {

	return {
		isRenderer: true,
		backend: {
			isWebGPUBackend: true,
			compatibilityMode: false,
			capabilities: {
				getUniformBufferLimit: () => 65536
			},
			utils: {
				getTextureSampleData: () => ( { primarySamples: 1 } )
			}
		},
		coordinateSystem: WebGPUCoordinateSystem,
		reversedDepthBuffer: false,
		logarithmicDepthBuffer: false,
		depth: true,
		currentSamples: 1,
		toneMapping: NoToneMapping,
		outputColorSpace: SRGBColorSpace,
		lighting: { enabled: enableLighting },
		shadowMap: { enabled: false },
		contextNode: context(),
		library: {
			fromMaterial: ( mat ) => mat
		},
		debug: { diagnostics: { keywords: false } },
		getRenderTarget: () => null,
		getMRT: () => null,
		hasFeature: () => false
	};

}

function assertNoUnguardedPow( wgsl, label, options = {} ) {

	assert.ok( typeof wgsl === 'string' && wgsl.length > 0, `${ label } must produce non-empty WGSL` );
	assert.ok( ! wgsl.includes( 'undefined' ), `${ label } WGSL must not contain undefined` );
	assert.ok( ! wgsl.includes( 'NaN' ), `${ label } WGSL must not contain NaN` );
	assert.ok( ! /\bpow\s*\(\s*0(?:\.0*)?\s*f?\s*,/.test( wgsl ), `${ label } WGSL must not contain pow(0, ...)` );

	const regex = /\bpow\s*\(/g;
	let match;

	while ( ( match = regex.exec( wgsl ) ) !== null ) {

		if ( options.forbidAnyPow ) {

			assert.fail( `${ label } must not emit pow() in WGSL (found at index ${ match.index })` );

		}

		let depth = 1;
		let i = match.index + match[ 0 ].length;
		let arg0 = '';

		while ( i < wgsl.length && depth > 0 ) {

			const ch = wgsl[ i ];

			if ( ch === '(' ) {

				depth ++;

			} else if ( ch === ')' ) {

				depth --;
				if ( depth === 0 ) break;

			} else if ( ch === ',' && depth === 1 ) {

				break;

			}

			arg0 += ch;
			i ++;

		}

		const trimmed = arg0.trim();
		const isPositiveLiteral = /^[0-9]*\.?[0-9]+([eE][+-]?[0-9]+)?f?$/.test( trimmed ) && parseFloat( trimmed ) > 0;
		const isGuarded = /\bmax\s*\(/.test( trimmed ) || /\bclamp\s*\(/.test( trimmed );

		assert.ok(
			isPositiveLiteral || isGuarded,
			`${ label } emitted potentially unguarded pow( ${ trimmed }, ... ) in WGSL`
		);

	}

}

function compileNodeToWGSL( createNode, stage = 'fragment', material = null ) {

	const geometry = new PlaneGeometry( 4, 4, 4, 4 );
	const renderer = createWGSLRenderer( false );
	const builder = new WGSLNodeBuilder( { geometry, material }, renderer );
	if ( material ) builder.material = material;
	builder.setShaderStage( stage );

	const flow = builder.flowStagesNode( createNode() );
	const globalVars = builder.getVars( stage, true );

	const code = [
		globalVars,
		builder.getCodes( stage ),
		flow.vars,
		flow.code,
		flow.result
	].filter( Boolean ).join( '\n' );

	geometry.dispose();

	return code;

}

function compileMaterialToWGSL( material, geometry = null ) {

	const ownGeo = geometry === null;
	const geo = ownGeo ? new SphereGeometry( 1.0, 16, 12 ) : geometry;

	const mesh = new Mesh( geo, material );
	mesh.position.set( 0, 1.5, 0 );
	mesh.updateMatrixWorld( true );

	const camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
	camera.position.set( 0, 2, 6 );
	camera.lookAt( 0, 1.5, 0 );
	camera.updateMatrixWorld( true );

	const scene = new Scene();
	scene.add( mesh );

	const sun = new DirectionalLight( 0xfff4e0, 2.0 );
	sun.position.set( 4, 8, 5 );
	scene.add( sun );

	const renderer = createWGSLRenderer( true );
	const builder = new WGSLNodeBuilder( mesh, renderer );
	builder.camera = camera;
	builder.scene = scene;
	builder.material = material;
	builder.lightsNode = new LightsNode().setLights( [ sun ] );
	builder.build();

	if ( ownGeo ) geo.dispose();

	return {
		vertexShader: builder.vertexShader,
		fragmentShader: builder.fragmentShader,
		builder
	};

}

/**
 * Builds a classic Cornell Box scene (`x in [-2, 2]`, `y in [0, 4]`, `z in [-2, 2]`):
 * - Bright red left wall (`x = -2`, normal `+X`)
 * - Bright green right wall (`x = +2`, normal `-X`)
 * - White floor (`y = 0`), white ceiling (`y = 4`), white back wall (`z = -2`)
 * - Warm overhead point light + optional directional light
 *
 * @param {Object} [options={}] - Scene light options.
 * @return {{scene:Scene,bounds:Box3}} Cornell Box scene and interior bounds.
 */
function buildCornellBoxScene( options = {} ) {

	const scene = new Scene();
	const wallGeo = new PlaneGeometry( 4, 4 );

	const whiteMat = new MeshStandardMaterial( { color: new Color().setRGB( 0.72, 0.72, 0.72 ), roughness: 0.9 } );
	const redMat = new MeshStandardMaterial( { color: new Color().setRGB( 0.92, 0.06, 0.05 ), roughness: 0.9 } );
	const greenMat = new MeshStandardMaterial( { color: new Color().setRGB( 0.06, 0.90, 0.08 ), roughness: 0.9 } );

	// Floor (y = 0, normal +Y)
	const floor = new Mesh( wallGeo, whiteMat );
	floor.rotation.x = - Math.PI / 2;
	floor.position.set( 0, 0, 0 );
	scene.add( floor );

	// Ceiling (y = 4, normal -Y)
	const ceiling = new Mesh( wallGeo, whiteMat );
	ceiling.rotation.x = Math.PI / 2;
	ceiling.position.set( 0, 4, 0 );
	scene.add( ceiling );

	// Back wall (z = -2, normal +Z)
	const backWall = new Mesh( wallGeo, whiteMat );
	backWall.position.set( 0, 2, - 2 );
	scene.add( backWall );

	// Left wall RED (x = -2, normal +X)
	const leftWall = new Mesh( wallGeo, redMat );
	leftWall.rotation.y = Math.PI / 2;
	leftWall.position.set( - 2, 2, 0 );
	scene.add( leftWall );

	// Right wall GREEN (x = +2, normal -X)
	const rightWall = new Mesh( wallGeo, greenMat );
	rightWall.rotation.y = - Math.PI / 2;
	rightWall.position.set( 2, 2, 0 );
	scene.add( rightWall );

	if ( options.usePointLight !== false ) {

		const overheadPoint = new PointLight( 0xfff5e4, 42.0, 0 );
		overheadPoint.position.set( 0, 3.65, 0 );
		scene.add( overheadPoint );

	}

	if ( options.useDirectionalLight === true ) {

		const dirLight = new DirectionalLight( 0xfff2dc, 3.5 );
		dirLight.position.set( 0, 10, 2 );
		dirLight.target.position.set( 0, 0, - 1 );
		scene.add( dirLight );
		scene.add( dirLight.target );

	}

	const bounds = new Box3( new Vector3( - 2, 0, - 2 ), new Vector3( 2, 4, 2 ) );
	return { scene, bounds };

}

describe( 'Rusty3JS IrradianceProbeVolume — Cornell Box Multi-Bounce Radiometry', () => {

	it( 'bakes 4x4x4 2-bounce Cornell Box with strong red/green color bleeding and directional sensitivity', () => {

		const { scene, bounds } = buildCornellBoxScene( { usePointLight: true, useDirectionalLight: true } );
		const volume = new IrradianceProbeVolume( {
			bounds,
			resolution: [ 4, 4, 4 ],
			intensity: 1.0,
			normalBias: 0.1
		} );

		assert.strictEqual( volume.isIrradianceProbeVolume, true );
		assert.strictEqual( volume.probeCount, 64 );
		assert.strictEqual( volume.shData.length, 64 * PROBES_SH_STRIDE );

		const stats = volume.bakeFromScene( scene, {
			raysPerProbe: 64,
			bounces: 2
		} );

		assert.strictEqual( stats.probeCount, 64 );
		assert.strictEqual( stats.triangleCount, 10 );
		assert.strictEqual( stats.bounces, 2 );
		assert.strictEqual( stats.raysPerProbe, 64 );
		assert.strictEqual( stats.validProbes, 64 );
		assert.strictEqual( stats.occludedProbes, 0 );

		// 1. Probe near the red left wall (ix = 0, iy = 2, iz = 2 -> world (-1.5, 2.5, 0.5))
		const redProbePos = volume.getProbePosition( 0, 2, 2 );
		const nearRed = volume.sampleCPU( redProbePos, new Vector3( - 1, 0, 0 ), new Color(), { useNormalBias: false } );
		assert.ok( nearRed.r > 0.2, `Expected substantial red bounce near left wall, got R=${ nearRed.r }` );
		assert.ok(
			nearRed.r > nearRed.g * 1.3,
			`Expected strong Red > 1.3 * Green near red left wall (R=${ nearRed.r.toFixed( 4 ) }, G=${ nearRed.g.toFixed( 4 ) })`
		);

		// Also check ambient (L0) at red-side probe without directional bias
		const redProbeSH = volume.getProbeSH( 0, 1, 1 );
		assert.ok(
			redProbeSH[ 0 ] > redProbeSH[ 1 ] * 1.3,
			`Expected red probe L0 R > 1.3 * G (R=${ redProbeSH[ 0 ].toFixed( 4 ) }, G=${ redProbeSH[ 1 ].toFixed( 4 ) })`
		);

		// 2. Probe near the green right wall (ix = 3, iy = 2, iz = 2 -> world (+1.5, 2.5, 0.5))
		const greenProbePos = volume.getProbePosition( 3, 2, 2 );
		const nearGreen = volume.sampleCPU( greenProbePos, new Vector3( 1, 0, 0 ), new Color(), { useNormalBias: false } );
		assert.ok( nearGreen.g > 0.2, `Expected substantial green bounce near right wall, got G=${ nearGreen.g }` );
		assert.ok(
			nearGreen.g > nearGreen.r * 1.3,
			`Expected strong Green > 1.3 * Red near green right wall (G=${ nearGreen.g.toFixed( 4 ) }, R=${ nearGreen.r.toFixed( 4 ) })`
		);

		const greenProbeSH = volume.getProbeSH( 3, 1, 1 );
		assert.ok(
			greenProbeSH[ 1 ] > greenProbeSH[ 0 ] * 1.3,
			`Expected green probe L0 G > 1.3 * R (G=${ greenProbeSH[ 1 ].toFixed( 4 ) }, R=${ greenProbeSH[ 0 ].toFixed( 4 ) })`
		);

		// 3. Directional sensitivity: normal facing the red wall (-X) receives warmer/stronger red bounce than facing away (+X)
		const midLeftPos = new Vector3( - 1.1, 2.0, - 0.2 );
		const facingRedWall = volume.sampleCPU( midLeftPos, new Vector3( - 1, 0, 0 ), new Color(), { useNormalBias: false } );
		const facingAwayFromRed = volume.sampleCPU( midLeftPos, new Vector3( 1, 0, 0 ), new Color(), { useNormalBias: false } );

		assert.ok(
			facingRedWall.r > facingAwayFromRed.r * 1.15,
			`Expected normal facing red wall to receive stronger red irradiance (facing=${ facingRedWall.r.toFixed( 4 ) } vs away=${ facingAwayFromRed.r.toFixed( 4 ) })`
		);
		const redWarmthFacing = facingRedWall.r / Math.max( facingRedWall.g, 1e-4 );
		const redWarmthAway = facingAwayFromRed.r / Math.max( facingAwayFromRed.g, 1e-4 );
		assert.ok(
			redWarmthFacing > redWarmthAway * 1.5,
			`Expected normal facing red wall to have much warmer R/G ratio (facing=${ redWarmthFacing.toFixed( 3 ) } vs away=${ redWarmthAway.toFixed( 3 ) })`
		);
		assert.ok(
			facingAwayFromRed.g > facingRedWall.g * 1.25,
			`Expected normal facing away from red wall toward green wall to receive stronger green (away=${ facingAwayFromRed.g.toFixed( 4 ) } vs facing=${ facingRedWall.g.toFixed( 4 ) })`
		);

		// Symmetric directional sensitivity on green side
		const midRightPos = new Vector3( 1.1, 2.0, - 0.2 );
		const facingGreenWall = volume.sampleCPU( midRightPos, new Vector3( 1, 0, 0 ), new Color(), { useNormalBias: false } );
		const facingAwayFromGreen = volume.sampleCPU( midRightPos, new Vector3( - 1, 0, 0 ), new Color(), { useNormalBias: false } );
		assert.ok(
			facingGreenWall.g > facingAwayFromGreen.g * 1.15,
			`Expected normal facing green wall to receive stronger green irradiance (facing=${ facingGreenWall.g.toFixed( 4 ) } vs away=${ facingAwayFromGreen.g.toFixed( 4 ) })`
		);
		const greenTintFacing = facingGreenWall.g / Math.max( facingGreenWall.r, 1e-4 );
		const greenTintAway = facingAwayFromGreen.g / Math.max( facingAwayFromGreen.r, 1e-4 );
		assert.ok(
			greenTintFacing > greenTintAway * 1.5,
			`Expected normal facing green wall to have much stronger G/R ratio (facing=${ greenTintFacing.toFixed( 3 ) } vs away=${ greenTintAway.toFixed( 3 ) })`
		);

		// 4. Verify 3 packed hardware-filterable RGBA Data3DTextures match L1 SH coefficients
		for ( const tex of [ volume.texR, volume.texG, volume.texB ] ) {

			assert.strictEqual( tex.isData3DTexture, true );
			assert.strictEqual( tex.format, RGBAFormat );
			assert.strictEqual( tex.type, HalfFloatType );
			assert.strictEqual( tex.minFilter, LinearFilter );
			assert.strictEqual( tex.magFilter, LinearFilter );
			assert.strictEqual( tex.wrapS, ClampToEdgeWrapping );
			assert.strictEqual( tex.wrapT, ClampToEdgeWrapping );
			assert.strictEqual( tex.wrapR, ClampToEdgeWrapping );
			assert.strictEqual( tex.image.width, 4 );
			assert.strictEqual( tex.image.height, 4 );
			assert.strictEqual( tex.image.depth, 4 );

		}

		const idx0 = volume.getProbeIndex( 0, 2, 2 );
		const sh0 = volume.getProbeSH( 0, 2, 2 );
		const unpackedR0 = DataUtils.fromHalfFloat( volume.texR.image.data[ idx0 * 4 ] );
		const unpackedG0 = DataUtils.fromHalfFloat( volume.texG.image.data[ idx0 * 4 ] );
		assert.ok( Math.abs( unpackedR0 - sh0[ 0 ] ) < 0.02, `HalfFloat texR L0 matches shData (${ unpackedR0 } vs ${ sh0[ 0 ] })` );
		assert.ok( Math.abs( unpackedG0 - sh0[ 1 ] ) < 0.02, `HalfFloat texG L0 matches shData (${ unpackedG0 } vs ${ sh0[ 1 ] })` );

		// 5. Border fade: far outside bounds smoothly fades to 0
		const farOutside = volume.sampleCPU( new Vector3( 20, 2, 0 ), new Vector3( 0, 1, 0 ), new Color() );
		assert.strictEqual( farOutside.r, 0 );
		assert.strictEqual( farOutside.g, 0 );
		assert.strictEqual( farOutside.b, 0 );

		volume.dispose();

	} );

	it( '2nd bounce injects genuine indirect illumination onto unlit ceiling surfaces compared to 1st bounce', () => {

		// Only a downward-facing directional light coming from the front opening onto the floor/back wall:
		// The ceiling (normal -Y) receives ZERO direct light on bounce 1, so bounce 2 illuminates it via floor bounce!
		const { scene, bounds } = buildCornellBoxScene( { usePointLight: false, useDirectionalLight: true } );

		const vol1 = new IrradianceProbeVolume( { bounds, resolution: [ 3, 3, 3 ] } );
		const vol2 = new IrradianceProbeVolume( { bounds, resolution: [ 3, 3, 3 ] } );

		vol1.bakeFromScene( scene, { raysPerProbe: 64, bounces: 1 } );
		vol2.bakeFromScene( scene, { raysPerProbe: 64, bounces: 2 } );

		// Sample center probe looking UP at the ceiling (+Y normal receives light reflected down from the ceiling)
		const center = new Vector3( 0, 2.0, 0 );
		const up1 = vol1.sampleCPU( center, new Vector3( 0, 1, 0 ), new Color(), { useNormalBias: false } );
		const up2 = vol2.sampleCPU( center, new Vector3( 0, 1, 0 ), new Color(), { useNormalBias: false } );

		assert.ok(
			up2.r > up1.r + 0.05 && up2.g > up1.g + 0.05,
			`Expected 2nd bounce to increase indirect ceiling bounce irradiance (b2=[${ up2.r.toFixed( 3 ) },${ up2.g.toFixed( 3 ) }] vs b1=[${ up1.r.toFixed( 3 ) },${ up1.g.toFixed( 3 ) }])`
		);

		vol1.dispose();
		vol2.dispose();

	} );

} );

describe( 'Rusty3JS IrradianceProbeVolume — Validity, Extraction, Debug Helper & WASM Bridge', () => {

	it( 'detects probes trapped inside solid geometry via backface ratio and dilates GPU textures to prevent dark leaks', () => {

		const { scene, bounds } = buildCornellBoxScene( { usePointLight: true } );

		// Solid opaque column centered directly over probe (1, 1, 1) at world (-0.5, 1.5, -0.5)
		const solidBox = new Mesh(
			new BoxGeometry( 1.2, 1.2, 1.2 ),
			new MeshStandardMaterial( { color: 0xffffff } )
		);
		solidBox.position.set( - 0.5, 1.5, - 0.5 );
		scene.add( solidBox );

		const volume = new IrradianceProbeVolume( {
			bounds,
			resolution: [ 4, 4, 4 ],
			textureType: FloatType
		} );
		const stats = volume.bakeFromScene( scene, { raysPerProbe: 64, bounces: 1, dilateInvalidProbes: true } );

		const trappedValidity = volume.getProbeValidity( 1, 1, 1 );
		const openValidity = volume.getProbeValidity( 2, 2, 2 );

		assert.ok( trappedValidity < 0.25, `Probe inside solid box must have low validity (got ${ trappedValidity })` );
		assert.strictEqual( openValidity, 1.0, 'Open-room probe must have validity 1.0' );
		assert.ok( stats.occludedProbes >= 1, 'Bake stats must count occluded probes' );

		// Trapped probe raw SH L0 is dark, while dilated GPU texture inherits valid neighbor irradiance (no dark wall leak!)
		const trappedIdx = volume.getProbeIndex( 1, 1, 1 );
		const rawTrappedL0 = volume.shData[ trappedIdx * PROBES_SH_STRIDE ];
		const dilatedGpuL0 = volume.texR.image.data[ trappedIdx * 4 ];
		assert.ok( rawTrappedL0 < 0.05, `Raw trapped probe should be dark inside solid mesh (got ${ rawTrappedL0 })` );
		assert.ok( dilatedGpuL0 > 0.25, `Dilated GPU texture texel should inherit warm room irradiance (got ${ dilatedGpuL0 })` );

		volume.dispose();

	} );

	it( 'supports HemisphereLight sky, RectAreaLight, DoubleSide, BackSide, InstancedMesh, and debug helper exclusion', () => {

		// 1. Exact constant sky irradiance = PI * skyColor
		const skyScene = new Scene();
		const hemi = new HemisphereLight(
			new Color().setRGB( 1.0, 0.5, 0.25 ),
			new Color().setRGB( 1.0, 0.5, 0.25 ),
			1.0
		);
		skyScene.add( hemi );

		const skyVol = new IrradianceProbeVolume( {
			bounds: new Box3( new Vector3( - 1, - 1, - 1 ), new Vector3( 1, 1, 1 ) ),
			resolution: [ 1, 1, 1 ]
		} );
		skyVol.bakeFromScene( skyScene, { raysPerProbe: 64, bounces: 1 } );
		const skyIrr = skyVol.sampleCPU( new Vector3( 0, 0, 0 ), new Vector3( 0, 1, 0 ), new Color(), { useNormalBias: false } );
		assert.ok( Math.abs( skyIrr.r - Math.PI ) < 0.02, `Expected sky R ≈ PI, got ${ skyIrr.r }` );
		assert.ok( Math.abs( skyIrr.g - Math.PI * 0.5 ) < 0.02, `Expected sky G ≈ PI/2, got ${ skyIrr.g }` );
		assert.ok( Math.abs( skyIrr.b - Math.PI * 0.25 ) < 0.02, `Expected sky B ≈ PI/4, got ${ skyIrr.b }` );
		skyVol.dispose();

		// 2. BackSide room shell + RectAreaLight + DoubleSide divider + InstancedMesh + createDebugHelper exclusion
		const studioScene = new Scene();
		const roomShell = new Mesh(
			new BoxGeometry( 6, 4, 6 ),
			new MeshStandardMaterial( { color: 0xdddddd, side: BackSide } )
		);
		roomShell.position.set( 0, 2, 0 );
		studioScene.add( roomShell );

		const doubleDivider = new Mesh(
			new PlaneGeometry( 1.5, 2.0 ),
			new MeshStandardMaterial( { color: 0xff3322, side: DoubleSide } )
		);
		doubleDivider.position.set( - 1.5, 1.5, 0 );
		studioScene.add( doubleDivider );

		const instGeo = new BoxGeometry( 0.4, 0.4, 0.4 );
		const instMat = new MeshStandardMaterial( { color: 0x2266ff } );
		const instMesh = new InstancedMesh( instGeo, instMat, 2 );
		instMesh.setMatrixAt( 0, new Matrix4().makeTranslation( 1.5, 0.5, 0.5 ) );
		instMesh.setMatrixAt( 1, new Matrix4().makeTranslation( 1.5, 0.5, - 0.5 ) );
		studioScene.add( instMesh );

		const rectLight = new RectAreaLight( 0xffe8cc, 12.0, 2.0, 2.0 );
		rectLight.position.set( 0, 3.8, 0 );
		rectLight.rotation.x = - Math.PI / 2;
		studioScene.add( rectLight );

		const studioVol = new IrradianceProbeVolume( { resolution: [ 2, 2, 2 ] } );
		const statsBefore = studioVol.bakeFromScene( studioScene, { autoFitBounds: true, raysPerProbe: 32, bounces: 1 } );
		assert.strictEqual( statsBefore.validProbes, 8, 'BackSide room shell should have all interior probes valid' );
		assert.ok( statsBefore.triangleCount > 12, 'Should extract room, DoubleSide divider, InstancedMesh, and RectAreaLight quad' );

		const debugHelper = studioVol.createDebugHelper( { radius: 0.12 } );
		assert.strictEqual( debugHelper.isInstancedMesh, true );
		assert.strictEqual( debugHelper.count, 8 );
		assert.strictEqual( debugHelper.userData.excludeFromProbeBake, true );
		assert.strictEqual( typeof debugHelper.updateFromVolume, 'function' );
		studioScene.add( debugHelper );

		const statsAfter = studioVol.bakeFromScene( studioScene, { raysPerProbe: 32, bounces: 1 } );
		assert.strictEqual( statsAfter.triangleCount, statsBefore.triangleCount, 'Debug helper spheres must be excluded from re-baking' );

		debugHelper.updateFromVolume();
		debugHelper.geometry.dispose();
		debugHelper.material.dispose();
		studioVol.dispose();

	} );

	it( 'dispatches through setProbesWasmBridge when registered and falls back cleanly when disabled or detached', () => {

		const { scene, bounds } = buildCornellBoxScene( { usePointLight: true } );
		const volume = new IrradianceProbeVolume( { bounds, resolution: [ 2, 2, 2 ] } );

		let capturedParams = null;

		try {

			setProbesWasmBridge( ( params ) => {

				capturedParams = params;
				return bakeIrradianceProbesJS( params );

			} );

			assert.notStrictEqual( getProbesWasmBridge(), null );

			const wasmStats = volume.bakeFromScene( scene, { raysPerProbe: 16, bounces: 1 } );
			assert.strictEqual( wasmStats.backend, 'wasm' );
			assert.ok( capturedParams !== null );
			assert.strictEqual( capturedParams.triCount, 10 );
			assert.strictEqual( capturedParams.pointCount, 1 );
			assert.strictEqual( capturedParams.nx, 2 );

			const jsForced = volume.bakeFromScene( scene, { raysPerProbe: 16, bounces: 1, useWasm: false } );
			assert.strictEqual( jsForced.backend, 'js' );

		} finally {

			setProbesWasmBridge( null );

		}

		assert.strictEqual( getProbesWasmBridge(), null );
		const jsStats = volume.bakeFromScene( scene, { raysPerProbe: 16, bounces: 1 } );
		assert.strictEqual( jsStats.backend, 'js' );

		volume.dispose();

	} );

} );

describe( 'Rusty3JS IrradianceVolumeNode — WebGPU TSL WGSL Compilation', () => {

	it( 'sampleIrradianceVolume compiles to hardware-trilinear 3-fetch L1 SH WGSL with ZERO pow() hazards', () => {

		const { scene, bounds } = buildCornellBoxScene( { usePointLight: true } );
		const volume = new IrradianceProbeVolume( { bounds, resolution: [ 4, 4, 4 ] } );
		volume.bakeFromScene( scene, { raysPerProbe: 32, bounces: 2 } );

		const irrNode = sampleIrradianceVolume( positionWorld, normalWorld, volume, {
			intensity: 1.25,
			normalBias: 0.18,
			borderFade: 0.12
		} );

		assert.strictEqual( irrNode.isNode, true );
		assert.ok( irrNode.irradianceUniforms );
		assert.strictEqual( irrNode.irradianceUniforms.intensity.value, 1.25 );
		assert.strictEqual( irrNode.irradianceUniforms.normalBias.value, 0.18 );
		assert.strictEqual( irrNode.irradianceUniforms.borderFade.value, 0.12 );

		// Verify live syncFromVolume() updates uniforms without shader recompilation
		volume.intensity = 1.6;
		volume.normalBias = 0.22;
		irrNode.irradianceUniforms.syncFromVolume();
		assert.strictEqual( irrNode.irradianceUniforms.intensity.value, 1.6 );
		assert.strictEqual( irrNode.irradianceUniforms.normalBias.value, 0.22 );

		const wgsl = compileNodeToWGSL( () => vec4( irrNode, float( 1.0 ) ), 'fragment' );

		assertNoUnguardedPow( wgsl, 'sampleIrradianceVolume', { forbidAnyPow: true } );
		const sampleMatches = wgsl.match( /textureSampleLevel\s*\(/g ) || [];
		assert.strictEqual( sampleMatches.length, 3, `Expected exactly 3 hardware-trilinear 3D texture fetches, found ${ sampleMatches.length }` );
		assert.ok( wgsl.includes( 'dot(' ), 'Expected L1 SH dot product in WGSL' );
		assert.ok( wgsl.includes( 'smoothstep(' ), 'Expected smoothstep volume-edge border fade in WGSL' );
		assert.ok( wgsl.includes( 'clamp(' ), 'Expected [0.5/res, 1 - 0.5/res] UVW clamp in WGSL' );

		// Shorthand overload: sampleIrradianceVolume( volume )
		const shortNode = sampleIrradianceVolume( volume );
		assert.strictEqual( shortNode.isNode, true );
		const shortWgsl = compileNodeToWGSL( () => vec4( shortNode, float( 1.0 ) ), 'fragment' );
		assertNoUnguardedPow( shortWgsl, 'sampleIrradianceVolume(shorthand)', { forbidAnyPow: true } );

		assert.throws( () => sampleIrradianceVolume( positionWorld, normalWorld, null ), TypeError );

		volume.dispose();

	} );

	it( 'applyIrradianceVolume compiles cleanly into MeshStandardNodeMaterial, MeshPhysicalNodeMaterial, custom emissiveNode, and scene batch helper', () => {

		const { scene, bounds } = buildCornellBoxScene( { usePointLight: true } );
		const volume = new IrradianceProbeVolume( { bounds, resolution: [ 4, 4, 4 ] } );
		volume.bakeFromScene( scene, { raysPerProbe: 32, bounces: 2 } );

		// 1. MeshStandardNodeMaterial
		const stdMat = new MeshStandardNodeMaterial( { color: 0xd8d8d8, roughness: 0.7, metalness: 0.1 } );
		const returnedStd = applyIrradianceVolume( stdMat, volume, { intensity: 1.1 } );
		assert.strictEqual( returnedStd, stdMat );
		assert.ok( stdMat.emissiveNode && stdMat.emissiveNode.isNode );
		assert.strictEqual( stdMat.userData.irradianceVolume, volume );
		assert.ok( stdMat.userData.irradianceVolumeUniforms );

		const stdCompiled = compileMaterialToWGSL( stdMat );
		assert.ok( stdCompiled.vertexShader.length > 200 );
		assert.ok( stdCompiled.fragmentShader.length > 400 );
		assertNoUnguardedPow( stdCompiled.vertexShader, 'IrradianceVolume[Standard].vertex', { forbidAnyPow: true } );
		assertNoUnguardedPow( stdCompiled.fragmentShader, 'IrradianceVolume[Standard].fragment' );
		assert.ok( stdCompiled.fragmentShader.includes( 'textureSampleLevel(' ), 'Standard material WGSL performs 3D texture fetch' );
		assert.ok( stdCompiled.fragmentShader.includes( 'smoothstep(' ), 'Standard material WGSL includes smoothstep border fade' );
		assert.ok(
			stdCompiled.builder.uniforms.fragment.some( ( entry ) => entry.node === stdMat.userData.irradianceVolumeUniforms.intensity ),
			'Binds live intensity uniform in fragment shader'
		);

		// Confirm the custom emissiveNode itself emits ZERO pow() calls
		const emissiveOnlyWgsl = compileNodeToWGSL( () => vec4( stdMat.emissiveNode, float( 1.0 ) ), 'fragment', stdMat );
		assertNoUnguardedPow( emissiveOnlyWgsl, 'IrradianceVolume[Standard].emissiveNode', { forbidAnyPow: true } );
		stdMat.dispose();

		// 2. MeshPhysicalNodeMaterial with existing custom colorNode + emissiveNode (must preserve BOTH!)
		const physMat = new MeshPhysicalNodeMaterial( { roughness: 0.4, metalness: 0.2 } );
		const pulse = sin( positionWorld.x.mul( 3.0 ) ).mul( 0.5 ).add( 0.5 );
		physMat.colorNode = vec3( float( 0.8 ), float( 0.75 ), float( 0.7 ) );
		physMat.emissiveNode = vec3( pulse.mul( 0.25 ), float( 0.05 ), float( 0.02 ) );

		applyIrradianceVolume( physMat, volume );
		const physCompiled = compileMaterialToWGSL( physMat );
		assertNoUnguardedPow( physCompiled.vertexShader, 'IrradianceVolume[Physical].vertex', { forbidAnyPow: true } );
		assertNoUnguardedPow( physCompiled.fragmentShader, 'IrradianceVolume[Physical].fragment' );
		assert.ok( physCompiled.fragmentShader.includes( 'sin(' ), 'Preserves pre-existing emissiveNode expression in WGSL' );
		assert.ok( physCompiled.fragmentShader.includes( 'textureSampleLevel(' ), 'Adds 3D irradiance probe sampling alongside existing emissiveNode' );
		physMat.dispose();

		// 3. Classic MeshStandardMaterial promotion + scene batch helper
		const batchScene = new Scene();
		const sharedClassic = new MeshStandardMaterial( { color: 0xccaa88, roughness: 0.65 } );
		const m1 = new Mesh( new BoxGeometry(), sharedClassic );
		const m2 = new Mesh( new BoxGeometry(), sharedClassic );
		const debugHelper = volume.createDebugHelper();
		batchScene.add( m1, m2, debugHelper );

		const batchSummary = applyIrradianceVolumeToScene( batchScene, volume );
		assert.strictEqual( batchSummary.appliedMaterials, 1, 'Deduplicates shared materials across meshes' );
		assert.strictEqual( batchSummary.promotedMaterials, 1, 'Promotes classic MeshStandardMaterial to MeshPhysicalNodeMaterial' );
		assert.strictEqual( m1.material, m2.material, 'Shared material stays shared after promotion' );
		assert.strictEqual( m1.material.isNodeMaterial, true );
		assert.strictEqual( debugHelper.material.isNodeMaterial, undefined, 'Skips probe debug helper material' );

		const promotedCompiled = compileMaterialToWGSL( m1.material );
		assertNoUnguardedPow( promotedCompiled.fragmentShader, 'IrradianceVolume[Promoted].fragment' );

		sharedClassic.dispose();
		m1.material.dispose();
		debugHelper.geometry.dispose();
		debugHelper.material.dispose();
		volume.dispose();

	} );

} );
