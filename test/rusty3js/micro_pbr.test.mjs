import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	Box3,
	LinearMipmapLinearFilter,
	MeshPhysicalMaterial,
	NoColorSpace,
	RepeatWrapping,
	SRGBColorSpace
} from 'three';

import {
	MICRO_PBR_PRESETS,
	createMicroPBRMaterial,
	getMicroPBRWasmBridge,
	setMicroPBRWasmBridge,
	synthesizeMicroPBRMaps
} from '../../examples/jsm/scene/MicroDetailPBR.js';

import {
	MODERN_ARCH_CATALOG,
	buildBrutalistGalleryPavilion,
	buildIndustrialForgeHearth,
	buildKineticStudioSculpture,
	buildOpticalCrystalStillLife
} from '../../examples/jsm/scene/ModernArchitectureKit.js';

function _srgbByteToLinear( b ) {

	const s = b / 255;
	return s <= 0.04045 ? s / 12.92 : Math.pow( ( s + 0.055 ) / 1.055, 2.4 );

}

describe( 'Rusty3JS MicroDetailPBR — Seamless 4-Map PBR Texture Synthesizer', () => {

	it( 'exports all 6 deeply frozen presets with exact Rust kernel IDs (0..5) and PathTracer ptProcedural IDs (1..6)', () => {

		const expected = [
			[ 'TRAVERTINE_ASHLAR', 0, 1 ],
			[ 'BOARD_FORMED_CONCRETE', 1, 2 ],
			[ 'BRUSHED_TITANIUM', 2, 3 ],
			[ 'CARBON_FIBER_TWILL', 3, 6 ],
			[ 'DARK_WALNUT_WOOD', 4, 4 ],
			[ 'HAMMERED_ANTIQUE_BRONZE', 5, 5 ]
		];

		assert.equal( Object.isFrozen( MICRO_PBR_PRESETS ), true );
		assert.equal( Object.keys( MICRO_PBR_PRESETS ).length, 6 );

		for ( const [ name, id, ptProcedural ] of expected ) {

			const preset = MICRO_PBR_PRESETS[ name ];
			assert.ok( preset, `Missing preset ${ name }` );
			assert.equal( Object.isFrozen( preset ), true );
			assert.equal( preset.name, name );
			assert.equal( preset.id, id );
			assert.equal( preset.ptProcedural, ptProcedural );

		}

	} );

	it( 'synthesizes valid calibrated Albedo, unit-length Sobel Normal, non-constant Roughness, and Cavity AO maps with strict seamless tileability across all 6 presets', () => {

		const size = 128;

		for ( const presetName of Object.keys( MICRO_PBR_PRESETS ) ) {

			const res = synthesizeMicroPBRMaps( presetName, { size, seed: 42 } );
			const { albedoRGBA, normalRGBA, roughnessRGBA, aoRGBA } = res.buffers;
			const expectedBytes = size * size * 4;

			assert.equal( res.preset, presetName );
			assert.equal( res.width, size );
			assert.equal( res.height, size );
			assert.equal( albedoRGBA.length, expectedBytes );
			assert.equal( normalRGBA.length, expectedBytes );
			assert.equal( roughnessRGBA.length, expectedBytes );
			assert.equal( aoRGBA.length, expectedBytes );

			// Albedo statistics (physical Blender Cycles discipline & non-flat contrast)
			let minAlb = 255;
			let maxAlb = 0;
			let minLin = 1;
			let maxLin = 0;

			// Normal statistics (unit length, strictly outward B > 128, active X/Y relief)
			let minNormalB = 255;
			let perturbedNormals = 0;
			let maxUnitErr = 0;

			// Roughness & AO non-flat contrast
			let minRough = 255;
			let maxRough = 0;
			let minAO = 255;
			let maxAO = 0;

			for ( let i = 0; i < expectedBytes; i += 4 ) {

				assert.equal( albedoRGBA[ i + 3 ], 255 );
				assert.equal( normalRGBA[ i + 3 ], 255 );
				assert.equal( roughnessRGBA[ i + 3 ], 255 );
				assert.equal( aoRGBA[ i + 3 ], 255 );

				// Grayscale invariants on Roughness and Cavity AO
				assert.equal( roughnessRGBA[ i ], roughnessRGBA[ i + 1 ] );
				assert.equal( roughnessRGBA[ i ], roughnessRGBA[ i + 2 ] );
				assert.equal( aoRGBA[ i ], aoRGBA[ i + 1 ] );
				assert.equal( aoRGBA[ i ], aoRGBA[ i + 2 ] );

				const r = albedoRGBA[ i ];
				const g = albedoRGBA[ i + 1 ];
				const b = albedoRGBA[ i + 2 ];
				const lumaByte = 0.2126 * r + 0.7152 * g + 0.0722 * b;
				if ( lumaByte < minAlb ) minAlb = lumaByte;
				if ( lumaByte > maxAlb ) maxAlb = lumaByte;

				const linR = _srgbByteToLinear( r );
				const linG = _srgbByteToLinear( g );
				const linB = _srgbByteToLinear( b );
				const linLuma = 0.2126 * linR + 0.7152 * linG + 0.0722 * linB;
				if ( linLuma < minLin ) minLin = linLuma;
				if ( linLuma > maxLin ) maxLin = linLuma;

				// Tangent-space normal unit-length & outward check
				const nx = ( normalRGBA[ i ] / 255 ) * 2 - 1;
				const ny = ( normalRGBA[ i + 1 ] / 255 ) * 2 - 1;
				const nz = ( normalRGBA[ i + 2 ] / 255 ) * 2 - 1;
				const len = Math.sqrt( nx * nx + ny * ny + nz * nz );
				const unitErr = Math.abs( len - 1 );
				if ( unitErr > maxUnitErr ) maxUnitErr = unitErr;
				if ( normalRGBA[ i + 2 ] < minNormalB ) minNormalB = normalRGBA[ i + 2 ];
				if ( Math.abs( normalRGBA[ i ] - 128 ) > 4 || Math.abs( normalRGBA[ i + 1 ] - 128 ) > 4 ) {

					perturbedNormals ++;

				}

				const rv = roughnessRGBA[ i ];
				if ( rv < minRough ) minRough = rv;
				if ( rv > maxRough ) maxRough = rv;

				const av = aoRGBA[ i ];
				if ( av < minAO ) minAO = av;
				if ( av > maxAO ) maxAO = av;

			}

			// Physical Blender Cycles albedo range [0.04 .. 0.82] linear & visible tonal breakup
			assert.ok( minLin >= 0.035, `${ presetName }: linear albedo too crushed (${ minLin.toFixed( 4 ) })` );
			assert.ok( maxLin <= 0.82, `${ presetName }: linear albedo exceeds 0.82 (${ maxLin.toFixed( 4 ) })` );
			assert.ok( maxAlb - minAlb > 12, `${ presetName }: albedo is flat (${ minAlb.toFixed( 1 ) }..${ maxAlb.toFixed( 1 ) })` );

			// Tangent-space normal integrity
			assert.ok( minNormalB > 128, `${ presetName }: expected outward normal B > 128, got ${ minNormalB }` );
			assert.ok( maxUnitErr < 0.04, `${ presetName }: normal unit-length error ${ maxUnitErr.toFixed( 4 ) } too large` );
			assert.ok( perturbedNormals > size * size * 0.15, `${ presetName }: insufficient normal relief (${ perturbedNormals })` );

			// Non-constant micro-roughness & cavity AO
			assert.ok( maxRough - minRough >= 15, `${ presetName }: roughness is too flat (${ minRough }..${ maxRough })` );
			assert.ok( maxAO - minAO >= 15, `${ presetName }: cavity AO is too flat (${ minAO }..${ maxAO })` );

			// Strict seamless tileability: edge-to-edge wrap gradient vs interior 1-px step gradient
			for ( const [ mapLabel, buf ] of [
				[ 'albedo', albedoRGBA ],
				[ 'normal', normalRGBA ],
				[ 'roughness', roughnessRGBA ],
				[ 'ao', aoRGBA ]
			] ) {

				let hSeam = 0;
				let hInterior = 0;
				let vSeam = 0;
				let vInterior = 0;
				const midX = Math.floor( size / 2 );
				const midY = Math.floor( size / 2 );

				for ( let y = 0; y < size; y ++ ) {

					const l = ( y * size ) * 4;
					const r = ( y * size + ( size - 1 ) ) * 4;
					const m0 = ( y * size + midX ) * 4;
					const m1 = ( y * size + midX + 1 ) * 4;
					hSeam += Math.abs( buf[ l ] - buf[ r ] ) + Math.abs( buf[ l + 1 ] - buf[ r + 1 ] ) + Math.abs( buf[ l + 2 ] - buf[ r + 2 ] );
					hInterior += Math.abs( buf[ m0 ] - buf[ m1 ] ) + Math.abs( buf[ m0 + 1 ] - buf[ m1 + 1 ] ) + Math.abs( buf[ m0 + 2 ] - buf[ m1 + 2 ] );

				}

				for ( let x = 0; x < size; x ++ ) {

					const t = x * 4;
					const b = ( ( size - 1 ) * size + x ) * 4;
					const m0 = ( midY * size + x ) * 4;
					const m1 = ( ( midY + 1 ) * size + x ) * 4;
					vSeam += Math.abs( buf[ t ] - buf[ b ] ) + Math.abs( buf[ t + 1 ] - buf[ b + 1 ] ) + Math.abs( buf[ t + 2 ] - buf[ b + 2 ] );
					vInterior += Math.abs( buf[ m0 ] - buf[ m1 ] ) + Math.abs( buf[ m0 + 1 ] - buf[ m1 + 1 ] ) + Math.abs( buf[ m0 + 2 ] - buf[ m1 + 2 ] );

				}

				const hSeamAvg = hSeam / ( size * 3 );
				const hIntAvg = hInterior / ( size * 3 );
				const vSeamAvg = vSeam / ( size * 3 );
				const vIntAvg = vInterior / ( size * 3 );

				// Seamless periodic fields have boundary step comparable to interior step (no jump discontinuity)
				assert.ok(
					hSeamAvg <= Math.max( 14, hIntAvg * 2.2 + 4 ),
					`${ presetName } ${ mapLabel } horizontal wrap seam (${ hSeamAvg.toFixed( 2 ) } vs interior ${ hIntAvg.toFixed( 2 ) })`
				);
				assert.ok(
					vSeamAvg <= Math.max( 14, vIntAvg * 2.2 + 4 ),
					`${ presetName } ${ mapLabel } vertical wrap seam (${ vSeamAvg.toFixed( 2 ) } vs interior ${ vIntAvg.toFixed( 2 ) })`
				);

			}

			res.dispose();

		}

	} );

	it( 'createMicroPBRMaterial configures MeshPhysicalMaterial textures, color spaces, mipmaps, anisotropy=8, ptProcedural, and clean dispose()', () => {

		for ( const [ name, preset ] of Object.entries( MICRO_PBR_PRESETS ) ) {

			const mat = createMicroPBRMaterial( name, { size: 64, repeat: [ 3, 2 ], seed: 99 } );

			assert.ok( mat instanceof MeshPhysicalMaterial );
			assert.equal( mat.userData.ptProcedural, preset.ptProcedural );
			assert.equal( mat.metalness, preset.metalness );
			assert.equal( mat.clearcoat, preset.clearcoat );

			assert.ok( mat.map && mat.map.isDataTexture );
			assert.ok( mat.normalMap && mat.normalMap.isDataTexture );
			assert.ok( mat.roughnessMap && mat.roughnessMap.isDataTexture );
			assert.ok( mat.aoMap && mat.aoMap.isDataTexture );

			assert.equal( mat.map.colorSpace, SRGBColorSpace );
			assert.equal( mat.normalMap.colorSpace, NoColorSpace );
			assert.equal( mat.roughnessMap.colorSpace, NoColorSpace );
			assert.equal( mat.aoMap.colorSpace, NoColorSpace );

			for ( const tex of [ mat.map, mat.normalMap, mat.roughnessMap, mat.aoMap ] ) {

				assert.equal( tex.wrapS, RepeatWrapping );
				assert.equal( tex.wrapT, RepeatWrapping );
				assert.equal( tex.minFilter, LinearMipmapLinearFilter );
				assert.equal( tex.generateMipmaps, true );
				assert.equal( tex.anisotropy, 8 );
				assert.equal( tex.repeat.x, 3 );
				assert.equal( tex.repeat.y, 2 );

			}

			// Verify idempotent disposal disposes all 4 owned DataTextures exactly once
			let texDisposeCount = 0;

			for ( const tex of [ mat.map, mat.normalMap, mat.roughnessMap, mat.aoMap ] ) {

				const orig = tex.dispose.bind( tex );
				tex.dispose = () => {

					texDisposeCount ++;
					orig();

				};

			}

			mat.dispose();
			mat.dispose(); // idempotent second call
			assert.equal( texDisposeCount, 4 );

		}

	} );

	it( 'supports custom WASM bridge registration, invocation, and clean pure-JS fallback toggle', () => {

		const prev = getMicroPBRWasmBridge();

		try {

			let calledWith = null;
			const mockBridge = ( presetId, width, height, seed, detailScale, normalStrength ) => {

				calledWith = { presetId, width, height, seed, detailScale, normalStrength };
				const n = width * height * 4;
				const albedoRGBA = new Uint8Array( n ).fill( 128 );
				const normalRGBA = new Uint8Array( n ).fill( 128 );
				const roughnessRGBA = new Uint8Array( n ).fill( 120 );
				const aoRGBA = new Uint8Array( n ).fill( 220 );

				for ( let i = 0; i < n; i += 4 ) {

					albedoRGBA[ i + 3 ] = 255;
					normalRGBA[ i + 2 ] = 255;
					normalRGBA[ i + 3 ] = 255;
					roughnessRGBA[ i + 3 ] = 255;
					aoRGBA[ i + 3 ] = 255;

				}

				return { albedoRGBA, normalRGBA, roughnessRGBA, aoRGBA };

			};

			setMicroPBRWasmBridge( mockBridge );
			assert.equal( getMicroPBRWasmBridge(), mockBridge );

			const wasmRes = synthesizeMicroPBRMaps( 'BRUSHED_TITANIUM', { size: 32, seed: 7, detailScale: 2, normalStrength: 1.8 } );
			assert.equal( wasmRes.backend, 'wasm' );
			assert.deepEqual( calledWith, { presetId: 2, width: 32, height: 32, seed: 7, detailScale: 2, normalStrength: 1.8 } );
			wasmRes.dispose();

			setMicroPBRWasmBridge( null );
			assert.equal( getMicroPBRWasmBridge(), null );

			const jsRes = synthesizeMicroPBRMaps( 'BRUSHED_TITANIUM', { size: 32, seed: 7 } );
			assert.equal( jsRes.backend, 'js' );
			jsRes.dispose();

		} finally {

			setMicroPBRWasmBridge( prev );

		}

		assert.equal( getMicroPBRWasmBridge(), prev );

	} );

} );

describe( 'Rusty3JS ModernArchitectureKit — Precision Hero Architectural & Industrial Assets', () => {

	function _validateHeroGroup( group, expectedType, minMeshes, minTriangles, expectedPtIds ) {

		group.updateMatrixWorld( true );
		const box = new Box3().setFromObject( group );
		assert.equal( box.isEmpty(), false, `${ expectedType }: empty bounding box` );
		assert.ok( box.min.y >= - 0.02, `${ expectedType }: not grounded (min.y=${ box.min.y })` );
		assert.ok( Math.abs( box.min.y ) < 1e-3, `${ expectedType }: expected min.y ~ 0, got ${ box.min.y }` );
		assert.equal( group.userData.assetType, expectedType );

		let meshCount = 0;
		let triangleCount = 0;
		let shadowCasters = 0;
		let shadowReceivers = 0;
		const seenPtIds = new Set();
		const uniqueGeos = new Set();
		const uniqueMats = new Set();

		group.traverse( ( obj ) => {

			if ( ! obj.isMesh ) return;
			meshCount ++;
			if ( obj.castShadow ) shadowCasters ++;
			if ( obj.receiveShadow ) shadowReceivers ++;

			const geo = obj.geometry;
			assert.ok( geo && geo.isBufferGeometry, `${ expectedType }/${ obj.name }: missing BufferGeometry` );
			uniqueGeos.add( geo );

			const pos = geo.getAttribute( 'position' );
			const norm = geo.getAttribute( 'normal' );
			const uv = geo.getAttribute( 'uv' );
			const uv2 = geo.getAttribute( 'uv2' );

			assert.ok( pos && pos.count >= 3, `${ expectedType }/${ obj.name }: missing position` );
			assert.ok( norm && norm.count === pos.count, `${ expectedType }/${ obj.name }: missing normal` );
			assert.ok( uv && uv.count === pos.count, `${ expectedType }/${ obj.name }: missing uv` );
			assert.ok( uv2 && uv2.count === pos.count, `${ expectedType }/${ obj.name }: missing uv2 for aoMap` );

			// Spot-check finite positions & unit-ish normals (no NaNs or degenerate zero normals)
			const step = Math.max( 1, Math.floor( pos.count / 32 ) );

			for ( let i = 0; i < pos.count; i += step ) {

				assert.equal( Number.isFinite( pos.getX( i ) ), true );
				assert.equal( Number.isFinite( pos.getY( i ) ), true );
				assert.equal( Number.isFinite( pos.getZ( i ) ), true );
				const nl = Math.hypot( norm.getX( i ), norm.getY( i ), norm.getZ( i ) );
				assert.ok( nl > 0.5 && nl < 1.5, `${ expectedType }/${ obj.name }: invalid normal length ${ nl }` );

			}

			const idx = geo.getIndex();
			triangleCount += idx ? Math.floor( idx.count / 3 ) : Math.floor( pos.count / 3 );

			if ( obj.material ) {

				uniqueMats.add( obj.material );
				if ( obj.material.userData && obj.material.userData.ptProcedural ) {

					seenPtIds.add( obj.material.userData.ptProcedural );

				}

			}

		} );

		assert.ok( meshCount >= minMeshes, `${ expectedType }: expected >= ${ minMeshes } meshes, got ${ meshCount }` );
		assert.ok( triangleCount >= minTriangles, `${ expectedType }: expected >= ${ minTriangles } triangles, got ${ triangleCount }` );
		assert.ok( shadowCasters > 0, `${ expectedType }: expected shadow-casting meshes` );
		assert.ok( shadowReceivers > 0, `${ expectedType }: expected shadow-receiving meshes` );

		for ( const ptId of expectedPtIds ) {

			assert.ok( seenPtIds.has( ptId ), `${ expectedType }: missing expected ptProcedural=${ ptId } (found ${ [ ...seenPtIds ].join( ',' ) })` );

		}

		// Verify leak-free idempotent .dispose() disposes every owned geometry & material
		assert.equal( typeof group.dispose, 'function' );
		let geoDisposed = 0;
		let matDisposed = 0;

		for ( const g of uniqueGeos ) {

			const orig = g.dispose.bind( g );
			g.dispose = () => {

				geoDisposed ++;
				orig();

			};

		}

		for ( const m of uniqueMats ) {

			const orig = m.dispose.bind( m );
			m.dispose = () => {

				matDisposed ++;
				orig();

			};

		}

		group.dispose();
		group.dispose(); // idempotent
		assert.equal( geoDisposed, uniqueGeos.size, `${ expectedType }: leaked geometries on dispose()` );
		assert.equal( matDisposed, uniqueMats.size, `${ expectedType }: leaked materials on dispose()` );

	}

	it( 'exports the frozen MODERN_ARCH_CATALOG with all 4 precision builders', () => {

		assert.equal( Object.isFrozen( MODERN_ARCH_CATALOG ), true );
		assert.deepEqual( [ ...MODERN_ARCH_CATALOG ], [
			'buildBrutalistGalleryPavilion',
			'buildOpticalCrystalStillLife',
			'buildKineticStudioSculpture',
			'buildIndustrialForgeHearth'
		] );

	} );

	it( 'buildBrutalistGalleryPavilion creates grounded Tadao Ando gallery atrium with skylights, fluted plinth, travertine floor, and ptProcedural metadata', () => {

		const pavilion = buildBrutalistGalleryPavilion( { textureSize: 64, louverCount: 7 } );

		assert.ok( pavilion.getObjectByName( 'RearWall_ConcretePanel_Center' ) );
		assert.ok( pavilion.getObjectByName( 'SkylightLouverBeam_0' ) );
		assert.ok( pavilion.getObjectByName( 'SkylightLouverBeam_6' ) );
		assert.ok( pavilion.getObjectByName( 'DisplayPlinth_DarkWalnutTop' ) );
		assert.ok( pavilion.getObjectByName( 'DisplayPlinth_FlutedDrum_L' ) );
		assert.ok( pavilion.getObjectByName( 'Accent_WallWashCoveStrip' ) );
		assert.ok( pavilion.getObjectByName( 'socket_plinth_top' ) );

		// Travertine (1), Board-formed Concrete (2), Brushed Titanium (3), Dark Walnut (4), Hammered Bronze (5)
		_validateHeroGroup( pavilion, 'BrutalistGalleryPavilion', 30, 4000, [ 1, 2, 3, 4, 5 ] );

	} );

	it( 'buildOpticalCrystalStillLife creates double-walled crystal decanter, fluted tumbler, dispersion prism, and hammered bronze tray', () => {

		const stillLife = buildOpticalCrystalStillLife( { textureSize: 64 } );

		const decanter = stillLife.getObjectByName( 'Decanter_DoubleWallCrystal' );
		const tumbler = stillLife.getObjectByName( 'Tumbler_FlutedDoubleWallCrystal' );
		const prism = stillLife.getObjectByName( 'Prism_CutOpticalCrystal' );
		const tray = stillLife.getObjectByName( 'BronzeTray_Deck' );

		assert.ok( decanter && decanter.material.transmission >= 0.94 && decanter.material.ior >= 1.52 );
		assert.ok( tumbler && tumbler.material.transmission >= 0.94 );
		assert.ok( prism && prism.material.ior >= 1.7 );
		assert.ok( tray && tray.material.userData.ptProcedural === 5 );

		// Double-walled 72-segment decanter & 108-segment fluted tumbler must be genuinely high-res
		assert.ok( decanter.geometry.getAttribute( 'position' ).count > 4000 );
		assert.ok( tumbler.geometry.getAttribute( 'position' ).count > 4000 );

		_validateHeroGroup( stillLife, 'OpticalCrystalStillLife', 18, 12000, [ 3, 4, 5 ] );

	} );

	it( 'buildKineticStudioSculpture creates concentric chamfered titanium/bronze gimbal rings, carbon-fiber counterweight, crystal core, and deterministic animation', () => {

		const sculpture = buildKineticStudioSculpture( { textureSize: 64 } );

		assert.ok( sculpture.getObjectByName( 'Gimbal_OuterRing_Titanium' ) );
		assert.ok( sculpture.getObjectByName( 'Gimbal_MiddleRing_Bronze' ) );
		assert.ok( sculpture.getObjectByName( 'Gimbal_InnerRing_Titanium' ) );
		assert.ok( sculpture.getObjectByName( 'Sculpture_CarbonCounterweightPlinth' ) );
		assert.ok( sculpture.getObjectByName( 'Core_OpticalCrystalSphere' ) );

		// Test deterministic horological precession rig
		assert.equal( typeof sculpture.setKineticTime, 'function' );
		const prevY = sculpture.userData.kineticRig.middleRing.rotation.y;
		sculpture.setKineticTime( 2.5 );
		assert.notEqual( sculpture.userData.kineticRig.middleRing.rotation.y, prevY );

		// Concrete (2), Titanium (3), Bronze (5), Carbon Fiber Twill (6)
		_validateHeroGroup( sculpture, 'KineticStudioSculpture', 25, 8000, [ 2, 3, 5, 6 ] );

	} );

	it( 'buildIndustrialForgeHearth creates ashlar base, 8 ribs, bronze collar with 16 hex bolts, grate bars, split logs, embers, and fireAnchor', () => {

		const hearth = buildIndustrialForgeHearth( { textureSize: 64 } );

		assert.ok( hearth.getObjectByName( 'Hearth_AshlarBase_Lower' ) );
		assert.ok( hearth.getObjectByName( 'Hearth_CastIronBowl' ) );
		assert.ok( hearth.getObjectByName( 'Hearth_StructuralRib_7' ) );
		assert.ok( hearth.getObjectByName( 'Hearth_BronzeCollarRing' ) );
		assert.ok( hearth.getObjectByName( 'Hearth_CollarHexBolt_15' ) );
		assert.ok( hearth.getObjectByName( 'Hearth_GrateBar_6' ) );
		assert.ok( hearth.getObjectByName( 'Hearth_CharredSplitLog_4' ) );
		assert.ok( hearth.getObjectByName( 'Hearth_IncandescentEmberBed' ) );
		assert.ok( hearth.getObjectByName( 'socket_fire_emitter' ) );
		assert.ok( hearth.userData.fireAnchor && hearth.userData.fireAnchor.y > 0.4 );

		// Travertine (1), Cast Iron / Concrete (2), Brass Bolts / Titanium (3), Charred Wood (4), Bronze Collar (5)
		_validateHeroGroup( hearth, 'IndustrialForgeHearth', 60, 8000, [ 1, 2, 3, 4, 5 ] );

	} );

} );
