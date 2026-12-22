import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	AdditiveBlending,
	BackSide,
	BoxGeometry,
	Group,
	InstancedMesh,
	Mesh,
	MeshBasicNodeMaterial,
	NoToneMapping,
	NormalBlending,
	PerspectiveCamera,
	PointLight,
	SRGBColorSpace,
	Scene,
	StandardNodeLibrary,
	Vector3,
	WGSLNodeBuilder,
	WebGPUCoordinateSystem
} from 'three/webgpu';
import { context } from 'three/tsl';

import {
	RAYMARCHED_FIRE_PRESETS,
	RaymarchedFireVolumeNode,
	raymarchedFireVolume,
	createRaymarchedFireVolumeMaterial,
	RaymarchedFireVolume
} from '../../examples/jsm/tsl/display/RaymarchedFireVolumeNode.js';

import {
	GPU_EMITTER_TYPES,
	GPU_PARTICLE_PRESETS,
	evaluateAnalyticCurlNoise3D,
	GPUParticleSystem,
	createGPUParticleSystem
} from '../../examples/jsm/fx/GPUParticleSystem.js';

function assertClose( actual, expected, eps = 1e-5, message = '' ) {

	assert.ok(
		Math.abs( actual - expected ) <= eps,
		`${ message || 'Expected close values' }: actual=${ actual }, expected=${ expected }, eps=${ eps }`
	);

}

function createMockWGSLRenderer() {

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
		samples: 1,
		currentSamples: 1,
		toneMapping: NoToneMapping,
		outputColorSpace: SRGBColorSpace,
		autoClear: true,
		dithering: false,
		lighting: { enabled: false },
		shadowMap: { enabled: false },
		xr: { enabled: false },
		contextNode: context(),
		library: new StandardNodeLibrary(),
		debug: { diagnostics: { keywords: false } },
		getRenderTarget: () => null,
		getMRT: () => null,
		hasFeature: () => true
	};

}

function assertCleanWGSL( wgsl, label ) {

	assert.ok( typeof wgsl === 'string' && wgsl.length > 100, `${ label } must generate non-empty WGSL` );
	assert.ok( ! wgsl.includes( 'undefined' ), `${ label } WGSL must not contain undefined` );
	assert.ok( ! wgsl.includes( 'NaN' ), `${ label } WGSL must not contain NaN` );
	assert.ok( ! /\bpow\s*\(/.test( wgsl ), `${ label } WGSL must contain zero pow() calls for Intel UHD / Dawn NaN safety` );

}

function compileMeshToWGSL( mesh ) {

	const builder = new WGSLNodeBuilder( mesh, createMockWGSLRenderer() );
	builder.scene = new Scene();
	builder.camera = new PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
	builder.build();
	return {
		vertexShader: builder.vertexShader,
		fragmentShader: builder.fragmentShader
	};

}

function compileComputeToWGSL( computeNode ) {

	const builder = new WGSLNodeBuilder( null, createMockWGSLRenderer() );
	builder.compute = computeNode;
	builder.build();
	return builder.computeShader;

}

describe( 'RaymarchedFireVolumeNode (True 3D Volumetric Raymarched Fire & Self-Shadowed Smoke)', () => {

	const EXPECTED_PRESETS = [
		'REALISTIC_FORGE_FIRE',
		'CAMPFIRE_PLUME',
		'ARCANE_PLASMA',
		'THICK_DARK_SMOKE',
		'ETHEREAL_MIST'
	];

	it( 'exports five deeply frozen RAYMARCHED_FIRE_PRESETS with distinct physical parameters', () => {

		assert.deepStrictEqual( Object.keys( RAYMARCHED_FIRE_PRESETS ), EXPECTED_PRESETS );
		assert.strictEqual( Object.isFrozen( RAYMARCHED_FIRE_PRESETS ), true );

		for ( const key of EXPECTED_PRESETS ) {

			const p = RAYMARCHED_FIRE_PRESETS[ key ];
			assert.strictEqual( p.name, key );
			assert.strictEqual( Object.isFrozen( p ), true );
			assert.strictEqual( Object.isFrozen( p.lightDirection ), true );
			assert.strictEqual( p.lightDirection.length, 3 );
			assert.ok( p.riseSpeed > 0, `${ key } positive riseSpeed` );
			assert.ok( p.smokeDensity > 0, `${ key } positive smokeDensity` );
			assert.ok( p.defaultWidth > 0 && p.defaultHeight > 0 && p.defaultDepth > 0, `${ key } positive box bounds` );

		}

		// Forge fire has intense blackbody flame emission; thick dark smoke has highest smoke extinction
		assert.ok( RAYMARCHED_FIRE_PRESETS.REALISTIC_FORGE_FIRE.fireIntensity > 2.5 );
		assert.ok( RAYMARCHED_FIRE_PRESETS.THICK_DARK_SMOKE.smokeDensity > RAYMARCHED_FIRE_PRESETS.CAMPFIRE_PLUME.smokeDensity );
		assert.ok( RAYMARCHED_FIRE_PRESETS.ARCANE_PLASMA.swirlStrength > RAYMARCHED_FIRE_PRESETS.CAMPFIRE_PLUME.swirlStrength );
		assert.ok( RAYMARCHED_FIRE_PRESETS.ETHEREAL_MIST.smokeDensity < RAYMARCHED_FIRE_PRESETS.THICK_DARK_SMOKE.smokeDensity );

	} );

	it( 'createRaymarchedFireVolumeMaterial configures BackSide NormalBlending box material, uniforms, clamping, and presets', () => {

		const mat = createRaymarchedFireVolumeMaterial( 'REALISTIC_FORGE_FIRE' );
		assert.ok( mat instanceof MeshBasicNodeMaterial );
		assert.strictEqual( mat.side, BackSide );
		assert.strictEqual( mat.transparent, true );
		assert.strictEqual( mat.depthWrite, false );
		assert.strictEqual( mat.blending, NormalBlending );
		assert.strictEqual( mat.userData.volumePreset, 'REALISTIC_FORGE_FIRE' );
		assert.strictEqual( mat.userData.steps, 40 );
		assert.strictEqual( mat.userData.lightSteps, 4 );
		assert.ok( mat.userData.volumeNode instanceof RaymarchedFireVolumeNode );
		assert.strictEqual( mat.userData.volumeNode.isRaymarchedFireVolumeNode, true );

		const u = mat.userData.volumeUniforms;
		assert.ok( u && u.time && u.coreColor && u.midColor && u.outerColor && u.smokeColor && u.lightDirection );
		assertClose( u.lightDirection.value.length(), 1.0, 1e-5 );

		// Step count compile-time clamping [8, 64] and lightSteps [1, 8]
		const lowNode = raymarchedFireVolume( { steps: 2, lightSteps: 0 } );
		assert.strictEqual( lowNode.steps, 8 );
		assert.strictEqual( lowNode.lightSteps, 1 );

		const highNode = raymarchedFireVolume( { steps: 200, lightSteps: 32 } );
		assert.strictEqual( highNode.steps, 64 );
		assert.strictEqual( highNode.lightSteps, 8 );

		// Switching across all 5 presets case-insensitively
		for ( const key of EXPECTED_PRESETS ) {

			mat.userData.setPreset( key.toLowerCase() );
			assert.strictEqual( mat.userData.volumePreset, key );
			assertClose( u.smokeDensity.value, RAYMARCHED_FIRE_PRESETS[ key ].smokeDensity );
			assertClose( u.fireIntensity.value, RAYMARCHED_FIRE_PRESETS[ key ].fireIntensity );

		}

		// Explicit overrides when passing preset string + overrides object
		const customMat = createRaymarchedFireVolumeMaterial( 'ARCANE_PLASMA', {
			steps: 44,
			smokeDensity: 4.5,
			fireIntensity: 5.0
		} );
		assert.strictEqual( customMat.userData.steps, 44 );
		assertClose( customMat.userData.volumeUniforms.smokeDensity.value, 4.5 );
		assertClose( customMat.userData.volumeUniforms.fireIntensity.value, 5.0 );

		// Invalid preset throws without mutating state
		const prev = mat.userData.volumePreset;
		assert.throws( () => mat.userData.setPreset( 'NON_EXISTENT_FIRE' ) );
		assert.throws( () => mat.userData.setPreset( '' ) );
		assert.strictEqual( mat.userData.volumePreset, prev );

		mat.dispose();
		customMat.dispose();

	} );

	it( 'createRaymarchedFireVolumeMaterial keeps its box out of the G-buffer (GTAO/SSGI must see the surfaces behind the volume)', () => {

		const mat = createRaymarchedFireVolumeMaterial( 'REALISTIC_FORGE_FIRE' );
		assert.ok( mat.mrtNode && mat.mrtNode.isMRTNode );
		for ( const name of [ 'normal', 'diffuseColor' ] ) assert.ok( mat.mrtNode.has( name ), name );
		assert.strictEqual( mat.mrtNode.has( 'output' ), false );
		mat.dispose();

	} );

	it( 'RaymarchedFireVolume wraps a single 3D unit BoxGeometry (zero crossed planes), evaluates pure-time deterministically, and disposes cleanly', () => {

		const vol = new RaymarchedFireVolume( 'REALISTIC_FORGE_FIRE', {
			width: 2.2,
			height: 3.6,
			depth: 2.0,
			seed: 4242
		} );

		assert.ok( vol instanceof Group );
		assert.strictEqual( vol.isRaymarchedFireVolume, true );
		assert.strictEqual( vol.presetName, 'REALISTIC_FORGE_FIRE' );
		assert.ok( vol.mesh instanceof Mesh );
		assert.ok( vol.mesh.geometry instanceof BoxGeometry );
		assert.strictEqual( vol.mesh.geometry.parameters.width, 1 );
		assert.strictEqual( vol.mesh.geometry.parameters.height, 1 );
		assert.strictEqual( vol.mesh.geometry.parameters.depth, 1 );
		assert.strictEqual( vol.children.filter( ( c ) => c.isMesh ).length, 1, 'Exactly one 3D volume box mesh (zero crossed planes)' );

		assertClose( vol.mesh.scale.x, 2.2 );
		assertClose( vol.mesh.scale.y, 3.6 );
		assertClose( vol.mesh.scale.z, 2.0 );
		assertClose( vol.mesh.position.y, 1.8 );

		assert.ok( vol.light instanceof PointLight );

		// Pure-time determinism: forward -> backward -> forward produces bit-for-bit identical state
		vol.evaluate( 2.35 );
		const snapTime = vol.uniforms.time.value;
		const snapIntensity = vol.light.intensity;
		const snapPos = vol.light.position.clone();

		vol.evaluate( 0.40 );
		assert.notStrictEqual( vol.uniforms.time.value, snapTime );

		vol.evaluate( 2.35 );
		assert.strictEqual( vol.uniforms.time.value, snapTime );
		assert.strictEqual( vol.light.intensity, snapIntensity );
		assert.strictEqual( vol.light.position.x, snapPos.x );
		assert.strictEqual( vol.light.position.y, snapPos.y );
		assert.strictEqual( vol.light.position.z, snapPos.z );

		// setSize, setLightDirection, and setPreset
		vol.setSize( 3.0, 4.4, 2.8 );
		assertClose( vol.mesh.scale.x, 3.0 );
		assertClose( vol.mesh.scale.y, 4.4 );
		assertClose( vol.mesh.scale.z, 2.8 );
		assertClose( vol.mesh.position.y, 2.2 );

		vol.setLightDirection( 1, 2, 2 );
		assertClose( vol.uniforms.lightDirection.value.length(), 1.0, 1e-6 );
		assertClose( vol.uniforms.lightDirection.value.y, 2 / 3, 1e-6 );

		vol.setPreset( 'ARCANE_PLASMA' );
		assert.strictEqual( vol.presetName, 'ARCANE_PLASMA' );

		// Lightless configuration
		const noLightVol = new RaymarchedFireVolume( { preset: 'ETHEREAL_MIST', enableLight: false } );
		assert.strictEqual( noLightVol.light, null );
		noLightVol.evaluate( 1.5 );
		assertClose( noLightVol.uniforms.time.value, 1.5 );

		// Idempotent disposal & post-dispose evaluate safety
		vol.dispose();
		vol.dispose();
		vol.evaluate( 5.0 );
		assert.strictEqual( vol.mesh, null );
		assert.strictEqual( vol.light, null );

		noLightVol.dispose();

	} );

	it( 'compiles all 5 presets cleanly to WGSL with object-space ray-box slab intersection, IGN jitter, Beer-Powder light march, and zero pow() calls', () => {

		for ( const key of EXPECTED_PRESETS ) {

			const vol = new RaymarchedFireVolume( key, { steps: 40, lightSteps: 4 } );
			const { vertexShader, fragmentShader } = compileMeshToWGSL( vol.mesh );

			assertCleanWGSL( vertexShader, `RaymarchedFireVolume[${ key }] vertex` );
			assertCleanWGSL( fragmentShader, `RaymarchedFireVolume[${ key }] fragment` );

			// Verify key volumetric constructs in generated WGSL
			assert.ok( fragmentShader.includes( 'cameraPosition' ), `${ key } uses cameraPosition` );
			assert.ok( fragmentShader.includes( 'exp(' ), `${ key } uses Beer-Powder exp()` );
			assert.ok( fragmentShader.includes( 'smoothstep(' ), `${ key } uses smoothstep shaping` );
			assert.ok( fragmentShader.includes( '0.1031' ), `${ key } includes hash-without-sine 3D noise` );
			assert.ok( fragmentShader.includes( '0.02' ), `${ key } includes transmittance < 0.02 early exit` );
			assert.ok( fragmentShader.includes( 'var li : i32' ), `${ key } uses distinct inner light-march loop index li` );
			assert.ok( fragmentShader.includes( 'break' ), `${ key } emits early exit break` );

			vol.dispose();

		}

	} );

} );

describe( 'GPUParticleSystem (UE5 Niagara-Style GPU Compute + Velocity-Stretched Particles)', () => {

	const EXPECTED_PARTICLE_PRESETS = [
		'MOLTEN_FORGE_SPARKS',
		'ARCANE_ENERGY_VORTEX',
		'CINEMA_EMBER_STORM',
		'STORM_RAIN_SHEETS',
		'VOLUMETRIC_DUST_MOTES'
	];

	it( 'exports five deeply frozen GPU_PARTICLE_PRESETS with Niagara-scale particle counts and distinct emitter types', () => {

		assert.deepStrictEqual( Object.keys( GPU_PARTICLE_PRESETS ), EXPECTED_PARTICLE_PRESETS );
		assert.strictEqual( Object.isFrozen( GPU_PARTICLE_PRESETS ), true );

		for ( const key of EXPECTED_PARTICLE_PRESETS ) {

			const p = GPU_PARTICLE_PRESETS[ key ];
			assert.strictEqual( p.name, key );
			assert.strictEqual( Object.isFrozen( p ), true );
			assert.strictEqual( Object.isFrozen( p.gravity ), true );
			assert.strictEqual( Object.isFrozen( p.attractorPos ), true );
			assert.ok( p.count >= 8000 && p.count <= 65536, `${ key } default count is high-density Niagara scale` );
			assert.ok( p.lifetimeMax >= p.lifetimeMin && p.lifetimeMin > 0, `${ key } valid lifetime bounds` );
			assert.ok( p.baseSize > 0, `${ key } positive baseSize` );

		}

		assert.strictEqual( GPU_PARTICLE_PRESETS.MOLTEN_FORGE_SPARKS.emitterType, GPU_EMITTER_TYPES.CONE );
		assert.strictEqual( GPU_PARTICLE_PRESETS.MOLTEN_FORGE_SPARKS.enableFloorCollision, true );
		assert.strictEqual( GPU_PARTICLE_PRESETS.ARCANE_ENERGY_VORTEX.emitterType, GPU_EMITTER_TYPES.VORTEX_RING );
		assert.ok( GPU_PARTICLE_PRESETS.ARCANE_ENERGY_VORTEX.vortexStrength > 5.0 );
		assert.strictEqual( GPU_PARTICLE_PRESETS.STORM_RAIN_SHEETS.emitterType, GPU_EMITTER_TYPES.RAIN_BOX );
		assert.strictEqual( GPU_PARTICLE_PRESETS.VOLUMETRIC_DUST_MOTES.velocityStretch, 0.0 );

	} );

	it( 'evaluateAnalyticCurlNoise3D is mathematically divergence-free (|div C| < 1e-4) with strong non-zero vorticity', () => {

		const eps = 1e-4;
		const probes = [
			[ 0.3, 1.2, - 0.7, 0.0, 0.72 ],
			[ - 1.5, 0.4, 2.1, 1.35, 0.58 ],
			[ 2.7, - 0.9, 0.8, 3.1, 1.15 ],
			[ 0.0, 0.0, 0.0, 0.5, 0.65 ]
		];

		const a = [ 0, 0, 0 ];
		const b = [ 0, 0, 0 ];
		let maxCurlMag = 0;

		for ( const [ x, y, z, t, scale ] of probes ) {

			evaluateAnalyticCurlNoise3D( x + eps, y, z, t, scale, a );
			evaluateAnalyticCurlNoise3D( x - eps, y, z, t, scale, b );
			const dCx_dx = ( a[ 0 ] - b[ 0 ] ) / ( 2 * eps );
			const dCy_dx = ( a[ 1 ] - b[ 1 ] ) / ( 2 * eps );
			const dCz_dx = ( a[ 2 ] - b[ 2 ] ) / ( 2 * eps );

			evaluateAnalyticCurlNoise3D( x, y + eps, z, t, scale, a );
			evaluateAnalyticCurlNoise3D( x, y - eps, z, t, scale, b );
			const dCx_dy = ( a[ 0 ] - b[ 0 ] ) / ( 2 * eps );
			const dCy_dy = ( a[ 1 ] - b[ 1 ] ) / ( 2 * eps );
			const dCz_dy = ( a[ 2 ] - b[ 2 ] ) / ( 2 * eps );

			evaluateAnalyticCurlNoise3D( x, y, z + eps, t, scale, a );
			evaluateAnalyticCurlNoise3D( x, y, z - eps, t, scale, b );
			const dCx_dz = ( a[ 0 ] - b[ 0 ] ) / ( 2 * eps );
			const dCy_dz = ( a[ 1 ] - b[ 1 ] ) / ( 2 * eps );
			const dCz_dz = ( a[ 2 ] - b[ 2 ] ) / ( 2 * eps );

			const divergence = dCx_dx + dCy_dy + dCz_dz;
			assert.ok( Math.abs( divergence ) < 1e-4, `Analytic 3D curl noise must be divergence-free, got ${ divergence }` );

			// Vorticity (curl of velocity field) must be substantial
			const vortX = dCz_dy - dCy_dz;
			const vortY = dCx_dz - dCz_dx;
			const vortZ = dCy_dx - dCx_dy;
			const curlMag = Math.hypot( vortX, vortY, vortZ );
			if ( curlMag > maxCurlMag ) maxCurlMag = curlMag;

		}

		assert.ok( maxCurlMag > 0.5, `Expected non-zero 3D curl vorticity > 0.5, got ${ maxCurlMag }` );

	} );

	it( 'enforces physical floor-plane bounce collision mathematically (no penetration, restitution reflection, friction & scatter)', () => {

		const sys = new GPUParticleSystem( {
			preset: 'MOLTEN_FORGE_SPARKS',
			count: 16,
			curlStrength: 0.0,
			vortexStrength: 0.0,
			attractorStrength: 0.0,
			drag: 0.0,
			gravity: [ 0, - 10.0, 0 ],
			enableFloorCollision: true,
			floorY: 0.0,
			bounceRestitution: 0.6,
			floorFriction: 0.25
		} );

		// Place particle 0 directly above floorY = 0 moving downward at -10 m/s with horizontal speed (4, 0)
		const posArr = sys.posLifeBuffer.value.array;
		const velArr = sys.velSizeBuffer.value.array;
		const metaArr = sys.metaBuffer.value.array;

		posArr[ 0 ] = 0.0;
		posArr[ 1 ] = 0.05;
		posArr[ 2 ] = 0.0;
		posArr[ 3 ] = 0.1;

		velArr[ 0 ] = 4.0;
		velArr[ 1 ] = - 10.0;
		velArr[ 2 ] = 0.0;
		velArr[ 3 ] = 1.0;

		metaArr[ 0 ] = 0.1;
		metaArr[ 1 ] = 5.0;
		metaArr[ 2 ] = 0.5;
		metaArr[ 3 ] = 1.0;

		const dt = 0.02;
		sys.stepCPU( dt );

		// After step: vy_pre_hit = -10 + (-10 * 0.02) = -10.2 -> py_raw = 0.05 - 0.204 = -0.154 < 0
		// Expected bounce: py = 0.0, vy = 10.2 * 0.6 = +6.12
		const st = sys.getParticleState( 0 );
		assertClose( st.position.y, 0.0, 1e-6, 'Floor clamp prevents penetration below floorY' );
		assertClose( st.velocity.y, 10.2 * 0.6, 1e-5, 'Vertical velocity reflects with exact bounceRestitution' );

		// Tangential velocity experiences friction (4.0 * 0.75 = 3.0) +/- deterministic impact scatter (<= 10.2 * 0.24 * 0.6 = 1.4688)
		const maxScatter = 10.2 * 0.24 * 0.6 + 1e-5;
		assert.ok( Math.abs( st.velocity.x - 3.0 ) <= maxScatter, `vx=${ st.velocity.x } within friction + scatter envelope` );
		assert.ok( Math.abs( st.velocity.z ) <= maxScatter, `vz=${ st.velocity.z } within scatter envelope` );

		// Full MOLTEN_FORGE_SPARKS simulation across 2 seconds: never below floorY & particles achieve real speeds
		const forge = createGPUParticleSystem( 'MOLTEN_FORGE_SPARKS', { count: 256, seed: 777 } );
		let maxSpeed = 0;
		let minY = Infinity;

		for ( let stepIdx = 0; stepIdx < 120; stepIdx ++ ) {

			forge.stepCPU( 1 / 60 );

			const pArr = forge.posLifeBuffer.value.array;
			const vArr = forge.velSizeBuffer.value.array;

			for ( let i = 0; i < forge.count; i ++ ) {

				const o = i * 4;
				if ( pArr[ o + 1 ] < minY ) minY = pArr[ o + 1 ];
				const spd = Math.hypot( vArr[ o ], vArr[ o + 1 ], vArr[ o + 2 ] );
				if ( spd > maxSpeed ) maxSpeed = spd;

			}

		}

		assert.ok( minY >= - 1e-6, `MOLTEN_FORGE_SPARKS must never penetrate below floorY=0, minY=${ minY }` );
		assert.ok( maxSpeed > 3.0, `MOLTEN_FORGE_SPARKS must maintain energetic spark velocities, maxSpeed=${ maxSpeed }` );

		sys.dispose();
		forge.dispose();

	} );

	it( 'evaluates deterministically under arbitrary forward, backward, and sub-frame motion-blur seeking across all 5 presets', () => {

		for ( const key of EXPECTED_PARTICLE_PRESETS ) {

			const sys = new GPUParticleSystem( key, { count: 128, seed: 2026 } );
			assert.ok( sys instanceof Group );
			assert.strictEqual( sys.isGPUParticleSystem, true );
			assert.strictEqual( sys.presetName, key );
			assert.ok( sys.mesh instanceof InstancedMesh );
			assert.strictEqual( sys.mesh.count, 128 );

			// Seek to t = 1.0s
			sys.evaluate( 1.0 );
			const snapPos1 = Float32Array.from( sys.posLifeBuffer.value.array );
			const snapVel1 = Float32Array.from( sys.velSizeBuffer.value.array );

			// Verify finite values and active non-zero motion
			let sumSpeed = 0;

			for ( let i = 0; i < sys.count; i ++ ) {

				const o = i * 4;
				assert.ok( Number.isFinite( snapPos1[ o ] ) && Number.isFinite( snapPos1[ o + 1 ] ) && Number.isFinite( snapPos1[ o + 2 ] ) );
				assert.ok( snapPos1[ o + 3 ] >= 0 && snapPos1[ o + 3 ] <= 1 );
				sumSpeed += Math.hypot( snapVel1[ o ], snapVel1[ o + 1 ], snapVel1[ o + 2 ] );

			}

			assert.ok( sumSpeed > 0.1, `${ key } must exhibit non-zero particle motion` );

			// Seek backward to t = 0.25s, then back forward to t = 1.0s -> bit-for-bit identical!
			sys.evaluate( 0.25 );
			sys.evaluate( 1.0 );
			assert.deepStrictEqual( sys.posLifeBuffer.value.array, snapPos1, `${ key } backward->forward seek must be bit-for-bit deterministic` );
			assert.deepStrictEqual( sys.velSizeBuffer.value.array, snapVel1, `${ key } velocity seek must be bit-for-bit deterministic` );

			// Sub-frame motion-blur fractional sample seeking (t = 1.004 -> 1.008 -> 1.004)
			sys.evaluate( 1.004 );
			const subSnapPos = Float32Array.from( sys.posLifeBuffer.value.array );
			sys.evaluate( 1.008 );
			sys.evaluate( 1.004 );
			assert.deepStrictEqual( sys.posLifeBuffer.value.array, subSnapPos, `${ key } sub-frame motion-blur seek must be bit-for-bit deterministic` );

			sys.dispose();

		}

	} );

	it( 'drives vortex orbital angular momentum in ARCANE_ENERGY_VORTEX and handles GPU compute dispatch + fallback cleanly', async () => {

		const vortex = new GPUParticleSystem( 'ARCANE_ENERGY_VORTEX', { count: 128, seed: 99 } );
		vortex.setAttractorPosition( new Vector3( 0, 1.8, 0 ) );
		vortex.evaluate( 0.75 );

		// Compute average tangential angular momentum around Y axis (x * vz - z * vx)
		let angMomSum = 0;

		for ( let i = 0; i < vortex.count; i ++ ) {

			const st = vortex.getParticleState( i );
			angMomSum += st.position.x * st.velocity.z - st.position.z * st.velocity.x;

		}

		assert.ok( Math.abs( angMomSum / vortex.count ) > 0.5, 'ARCANE_ENERGY_VORTEX produces strong coherent orbital swirl' );

		// Mock WebGPU renderer verifying computeInit + computeUpdate dispatches
		const dispatched = [];
		const mockGpuRenderer = {
			compute( node ) {

				dispatched.push( node.name );

			},
			async computeAsync( node ) {

				dispatched.push( node.name );

			}
		};

		await vortex.warmUpGPU( mockGpuRenderer, 5, 1 / 60 );
		assert.strictEqual( dispatched.length, 6 );
		assert.strictEqual( dispatched[ 0 ], 'GPUParticleSystem_Init' );
		assert.strictEqual( dispatched[ 1 ], 'GPUParticleSystem_Update' );
		assert.strictEqual( dispatched[ 5 ], 'GPUParticleSystem_Update' );

		vortex.stepGPU( mockGpuRenderer, 1 / 60 );
		assert.strictEqual( dispatched.length, 7 );
		assert.strictEqual( dispatched[ 6 ], 'GPUParticleSystem_Update' );

		// setPreset switching & invalid preset error guard
		vortex.setPreset( 'STORM_RAIN_SHEETS' );
		assert.strictEqual( vortex.presetName, 'STORM_RAIN_SHEETS' );
		assert.strictEqual( vortex.material.blending, NormalBlending );
		assert.throws( () => vortex.setPreset( 'INVALID_PARTICLE_PRESET' ) );
		assert.strictEqual( vortex.presetName, 'STORM_RAIN_SHEETS' );

		vortex.setPreset( 'MOLTEN_FORGE_SPARKS' );
		assert.strictEqual( vortex.material.blending, AdditiveBlending );

		// Non-compute renderer fallback in warmUpGPU & stepGPU
		await vortex.warmUpGPU( null, 4, 1 / 60 );
		vortex.stepGPU( {}, 1 / 60 );
		assert.ok( vortex.uniforms.time.value > 0 );

		// Idempotent dispose safety
		vortex.dispose();
		vortex.dispose();
		vortex.evaluate( 1.0 );
		vortex.stepCPU( 1 / 60 );
		assert.strictEqual( vortex.mesh, null );

	} );

	it( 'compiles both WebGPU TSL compute shaders (init + update) AND velocity-stretched InstancedMesh shaders cleanly to WGSL with zero pow() calls', () => {

		const sys = new GPUParticleSystem( 'MOLTEN_FORGE_SPARKS', { count: 16384 } );

		// 1. Compile computeInit to WGSL
		const initWGSL = compileComputeToWGSL( sys.computeInit );
		assertCleanWGSL( initWGSL, 'GPUParticleSystem computeInit' );
		assert.ok( initWGSL.includes( '@compute' ), 'computeInit emits @compute entry point' );
		assert.ok( initWGSL.includes( '@workgroup_size' ), 'computeInit emits @workgroup_size' );

		// 2. Compile computeUpdate to WGSL
		const updateWGSL = compileComputeToWGSL( sys.computeUpdate );
		assertCleanWGSL( updateWGSL, 'GPUParticleSystem computeUpdate' );
		assert.ok( updateWGSL.includes( '@compute' ), 'computeUpdate emits @compute entry point' );
		assert.ok( updateWGSL.includes( 'exp(' ), 'computeUpdate emits exponential aerodynamic drag' );
		assert.ok( updateWGSL.includes( 'sin(' ) && updateWGSL.includes( 'cos(' ), 'computeUpdate emits analytic 3D curl noise' );

		// 3. Compile velocity-stretched InstancedMesh material (vertex + fragment) to WGSL
		const { vertexShader, fragmentShader } = compileMeshToWGSL( sys.mesh );
		assertCleanWGSL( vertexShader, 'GPUParticleSystem InstancedMesh vertex' );
		assertCleanWGSL( fragmentShader, 'GPUParticleSystem InstancedMesh fragment' );
		assert.ok( vertexShader.includes( 'cross(' ), 'Vertex shader computes screen-space perpendicular streak axis via cross()' );
		assert.ok( vertexShader.includes( 'cameraPosition' ), 'Vertex shader transforms cameraPosition for view-plane projection' );
		assert.ok( fragmentShader.includes( 'exp(' ), 'Fragment shader computes smooth Gaussian optical bokeh core' );
		assert.ok( fragmentShader.includes( 'smoothstep(' ), 'Fragment shader computes blackbody color-over-life & streak taper' );

		sys.dispose();

	} );

} );
