import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
	LinearMipmapLinearFilter,
	MeshPhysicalMaterial,
	NoColorSpace,
	RepeatWrapping,
	SRGBColorSpace
} from 'three';

import {
	IMAGE_PBR_CLASSES,
	createMaterialFromImage,
	decomposeImageToPBR,
	getImageToPBRWasmBridge,
	setImageToPBRWasmBridge
} from '../../examples/jsm/scene/ImageToPBR.js';

const __dirname = path.dirname( fileURLToPath( import.meta.url ) );

function _lumaByte( rgba, idx ) {

	const o = idx * 4;
	return 0.2126 * rgba[ o ] + 0.7152 * rgba[ o + 1 ] + 0.0722 * rgba[ o + 2 ];

}

function _columnMeanVariance( rgba, width, height ) {

	const colMeans = new Float64Array( width );
	let total = 0;

	for ( let x = 0; x < width; x ++ ) {

		let sum = 0;

		for ( let y = 0; y < height; y ++ ) {

			sum += _lumaByte( rgba, y * width + x );

		}

		const m = sum / height;
		colMeans[ x ] = m;
		total += m;

	}

	const grandMean = total / width;
	let variance = 0;

	for ( let x = 0; x < width; x ++ ) {

		const d = colMeans[ x ] - grandMean;
		variance += d * d;

	}

	return variance / width;

}

function _highFreqEnergy( rgba, width, height ) {

	let sum = 0;
	let count = 0;

	for ( let y = 1; y < height - 1; y ++ ) {

		for ( let x = 1; x < width - 1; x ++ ) {

			const c = _lumaByte( rgba, y * width + x );
			const avg = (
				_lumaByte( rgba, y * width + ( x - 1 ) )
				+ _lumaByte( rgba, y * width + ( x + 1 ) )
				+ _lumaByte( rgba, ( y - 1 ) * width + x )
				+ _lumaByte( rgba, ( y + 1 ) * width + x )
			) * 0.25;
			sum += Math.abs( c - avg );
			count ++;

		}

	}

	return sum / Math.max( 1, count );

}

describe( 'Rusty3JS ImageToPBR — Chord-Inspired Photo-to-PBR Material Decomposer', () => {

	it( 'exports deeply frozen IMAGE_PBR_CLASSES with exact Rust kernel IDs (0..5) and calibrated physical defaults', () => {

		const expected = [
			[ 'STONE', 0 ],
			[ 'WOOD', 1 ],
			[ 'METAL', 2 ],
			[ 'FABRIC', 3 ],
			[ 'PLASTIC', 4 ],
			[ 'ORGANIC', 5 ]
		];

		assert.equal( Object.isFrozen( IMAGE_PBR_CLASSES ), true );
		assert.equal( Object.keys( IMAGE_PBR_CLASSES ).length, 6 );

		for ( const [ name, id ] of expected ) {

			const cls = IMAGE_PBR_CLASSES[ name ];
			assert.ok( cls, `Missing material class ${ name }` );
			assert.equal( Object.isFrozen( cls ), true );
			assert.equal( cls.name, name );
			assert.equal( cls.id, id );
			assert.ok( cls.roughnessBase >= 0.05 && cls.roughnessBase <= 0.95 );
			assert.ok( cls.roughnessVariance >= 0 && cls.roughnessVariance <= 0.45 );
			assert.ok( cls.normalStrength > 0 );
			assert.ok( cls.metalness >= 0 && cls.metalness <= 1 );
			assert.ok( cls.delightStrength >= 0 && cls.delightStrength <= 1 );

		}

		assert.ok( IMAGE_PBR_CLASSES.METAL.metalness > 0.8 );
		assert.equal( IMAGE_PBR_CLASSES.STONE.metalness, 0 );

	} );

	it( 'delighting removes a strong left-dark to right-bright illumination gradient (> 60% variance drop) while preserving high-frequency texture detail', () => {

		const w = 96;
		const h = 96;
		const src = new Uint8Array( w * h * 4 );

		for ( let y = 0; y < h; y ++ ) {

			for ( let x = 0; x < w; x ++ ) {

				const u = x / ( w - 1 );
				// Strong artificial directional lighting ramp from left (0.22) to right (1.0)
				const light = 0.22 + 0.78 * u;
				// High-frequency surface micro-detail (4px tiled stone grain)
				const hiFreq = ( ( ( x >> 1 ) + ( y >> 1 ) ) & 1 ) === 0 ? 1.16 : 0.84;
				const r = Math.min( 255, Math.max( 0, Math.round( 185 * light * hiFreq ) ) );
				const g = Math.min( 255, Math.max( 0, Math.round( 145 * light * hiFreq ) ) );
				const b = Math.min( 255, Math.max( 0, Math.round( 110 * light * hiFreq ) ) );

				const o = ( y * w + x ) * 4;
				src[ o ] = r;
				src[ o + 1 ] = g;
				src[ o + 2 ] = b;
				src[ o + 3 ] = 255;

			}

		}

		const srcVar = _columnMeanVariance( src, w, h );
		const srcHi = _highFreqEnergy( src, w, h );

		const res = decomposeImageToPBR( src, w, h, {
			materialClass: 'STONE',
			makeSeamless: false,
			delightStrength: 0.95
		} );

		const outVar = _columnMeanVariance( res.buffers.albedoRGBA, w, h );
		const outHi = _highFreqEnergy( res.buffers.albedoRGBA, w, h );
		const varianceDrop = 1 - ( outVar / srcVar );

		assert.ok(
			varianceDrop > 0.60,
			`Expected illumination gradient variance drop > 60%, got ${ ( varianceDrop * 100 ).toFixed( 1 ) }% (srcVar=${ srcVar.toFixed( 1 ) }, outVar=${ outVar.toFixed( 1 ) })`
		);
		assert.ok(
			outHi >= srcHi * 0.5,
			`Expected high-frequency texture detail preserved (srcHi=${ srcHi.toFixed( 2 ) }, outHi=${ outHi.toFixed( 2 ) })`
		);

		res.dispose();

	} );

	it( 'physical albedo calibration clamps pure-black and blown-white dielectric inputs strictly inside [30..240] sRGB while preserving metallic reflectance', () => {

		const w = 32;
		const h = 32;
		const src = new Uint8Array( w * h * 4 );

		for ( let y = 0; y < h; y ++ ) {

			for ( let x = 0; x < w; x ++ ) {

				const o = ( y * w + x ) * 4;
				const isWhite = x >= w / 2;
				const v = isWhite ? 255 : 0;
				src[ o ] = v;
				src[ o + 1 ] = v;
				src[ o + 2 ] = v;
				src[ o + 3 ] = 255;

			}

		}

		for ( const clsName of [ 'STONE', 'WOOD', 'FABRIC', 'PLASTIC', 'ORGANIC' ] ) {

			const res = decomposeImageToPBR( src, w, h, {
				materialClass: clsName,
				makeSeamless: false,
				delightStrength: 0.0
			} );

			const alb = res.buffers.albedoRGBA;
			let minVal = 255;
			let maxVal = 0;

			for ( let i = 0; i < alb.length; i += 4 ) {

				for ( let c = 0; c < 3; c ++ ) {

					if ( alb[ i + c ] < minVal ) minVal = alb[ i + c ];
					if ( alb[ i + c ] > maxVal ) maxVal = alb[ i + c ];

				}

				assert.equal( alb[ i + 3 ], 255 );

			}

			assert.ok( minVal >= 30, `${ clsName }: expected dielectric min sRGB >= 30, got ${ minVal }` );
			assert.ok( maxVal <= 240, `${ clsName }: expected dielectric max sRGB <= 240, got ${ maxVal }` );

			res.dispose();

		}

		// METAL preserves bright metallic F0 reflectance above dielectric ceiling
		const metalRes = decomposeImageToPBR( src, w, h, {
			materialClass: 'METAL',
			makeSeamless: false,
			delightStrength: 0.0
		} );

		let maxMetal = 0;
		for ( let i = 0; i < metalRes.buffers.albedoRGBA.length; i += 4 ) {

			if ( metalRes.buffers.albedoRGBA[ i ] > maxMetal ) maxMetal = metalRes.buffers.albedoRGBA[ i ];

		}

		assert.ok( maxMetal > 240, `METAL: expected preserved bright reflectance > 240, got ${ maxMetal }` );
		metalRes.dispose();

	} );

	it( 'makeSeamless: true eliminates border wrap discontinuities across both X (left vs right) and Y (top vs bottom) across all 5 maps', () => {

		const w = 64;
		const h = 64;
		const src = new Uint8Array( w * h * 4 );

		// Deliberately non-seamless 4-quadrant textured photo with huge border jumps
		for ( let y = 0; y < h; y ++ ) {

			for ( let x = 0; x < w; x ++ ) {

				const u = x / ( w - 1 );
				const v = y / ( h - 1 );
				const grain = Math.sin( x * 0.65 ) * Math.cos( y * 0.65 ) * 16;
				const r = Math.min( 255, Math.max( 0, Math.round( 55 + 165 * u + grain ) ) );
				const g = Math.min( 255, Math.max( 0, Math.round( 55 + 150 * v - grain * 0.5 ) ) );
				const b = Math.min( 255, Math.max( 0, Math.round( 190 - 130 * u + grain * 0.5 ) ) );

				const o = ( y * w + x ) * 4;
				src[ o ] = r;
				src[ o + 1 ] = g;
				src[ o + 2 ] = b;
				src[ o + 3 ] = 255;

			}

		}

		const res = decomposeImageToPBR( src, w, h, {
			materialClass: 'WOOD',
			makeSeamless: true,
			delightStrength: 0.2
		} );

		// Verify original image actually had massive border discontinuities
		let srcHSeam = 0;
		let srcVSeam = 0;

		for ( let y = 0; y < h; y ++ ) {

			const l = ( y * w ) * 4;
			const r = ( y * w + ( w - 1 ) ) * 4;
			srcHSeam += Math.abs( src[ l ] - src[ r ] )
				+ Math.abs( src[ l + 1 ] - src[ r + 1 ] )
				+ Math.abs( src[ l + 2 ] - src[ r + 2 ] );

		}

		for ( let x = 0; x < w; x ++ ) {

			const t = x * 4;
			const b = ( ( h - 1 ) * w + x ) * 4;
			srcVSeam += Math.abs( src[ t ] - src[ b ] )
				+ Math.abs( src[ t + 1 ] - src[ b + 1 ] )
				+ Math.abs( src[ t + 2 ] - src[ b + 2 ] );

		}

		assert.ok( srcHSeam / ( h * 3 ) > 80 );
		assert.ok( srcVSeam / ( w * 3 ) > 40 );

		const mapEntries = [
			[ 'albedo', res.buffers.albedoRGBA ],
			[ 'normal', res.buffers.normalRGBA ],
			[ 'roughness', res.buffers.roughnessRGBA ],
			[ 'ao', res.buffers.aoRGBA ],
			[ 'height', res.buffers.heightRGBA ]
		];

		const midX = Math.floor( w / 2 );
		const midY = Math.floor( h / 2 );

		for ( const [ label, buf ] of mapEntries ) {

			let hSeam = 0;
			let hInt = 0;
			let vSeam = 0;
			let vInt = 0;

			for ( let y = 0; y < h; y ++ ) {

				const l = ( y * w ) * 4;
				const r = ( y * w + ( w - 1 ) ) * 4;
				const m0 = ( y * w + midX ) * 4;
				const m1 = ( y * w + midX + 1 ) * 4;
				hSeam += Math.abs( buf[ l ] - buf[ r ] )
					+ Math.abs( buf[ l + 1 ] - buf[ r + 1 ] )
					+ Math.abs( buf[ l + 2 ] - buf[ r + 2 ] );
				hInt += Math.abs( buf[ m0 ] - buf[ m1 ] )
					+ Math.abs( buf[ m0 + 1 ] - buf[ m1 + 1 ] )
					+ Math.abs( buf[ m0 + 2 ] - buf[ m1 + 2 ] );

			}

			for ( let x = 0; x < w; x ++ ) {

				const t = x * 4;
				const b = ( ( h - 1 ) * w + x ) * 4;
				const m0 = ( midY * w + x ) * 4;
				const m1 = ( ( midY + 1 ) * w + x ) * 4;
				vSeam += Math.abs( buf[ t ] - buf[ b ] )
					+ Math.abs( buf[ t + 1 ] - buf[ b + 1 ] )
					+ Math.abs( buf[ t + 2 ] - buf[ b + 2 ] );
				vInt += Math.abs( buf[ m0 ] - buf[ m1 ] )
					+ Math.abs( buf[ m0 + 1 ] - buf[ m1 + 1 ] )
					+ Math.abs( buf[ m0 + 2 ] - buf[ m1 + 2 ] );

			}

			const hAvg = hSeam / ( h * 3 );
			const hIntAvg = hInt / ( h * 3 );
			const vAvg = vSeam / ( w * 3 );
			const vIntAvg = vInt / ( w * 3 );

			assert.ok(
				hAvg <= Math.max( 10, hIntAvg * 1.8 + 4 ),
				`${ label }: horizontal wrap seam error too high (${ hAvg.toFixed( 2 ) } vs interior ${ hIntAvg.toFixed( 2 ) })`
			);
			assert.ok(
				vAvg <= Math.max( 10, vIntAvg * 1.8 + 4 ),
				`${ label }: vertical wrap seam error too high (${ vAvg.toFixed( 2 ) } vs interior ${ vIntAvg.toFixed( 2 ) })`
			);

			if ( label === 'albedo' || label === 'normal' ) {

				assert.ok( hAvg < 8, `${ label }: expected albedo/normal horizontal wrap error < 8, got ${ hAvg.toFixed( 2 ) }` );
				assert.ok( vAvg < 8, `${ label }: expected albedo/normal vertical wrap error < 8, got ${ vAvg.toFixed( 2 ) }` );

			}

		}

		res.dispose();

	} );

	it( 'generates valid unit-length OpenGL tangent normals (nz > 0, unit norm error < 0.03), non-constant roughness strictly in [0.06..0.92], and grayscale height/AO', () => {

		const w = 64;
		const h = 64;
		const src = new Uint8Array( w * h * 4 );

		// Structured cobblestone-like sinusoidal + cellular photo texture
		for ( let y = 0; y < h; y ++ ) {

			for ( let x = 0; x < w; x ++ ) {

				const wave = Math.sin( x * 0.45 ) * Math.sin( y * 0.45 );
				const micro = Math.sin( x * 1.9 + y * 1.3 ) * 0.35;
				const val = Math.round( 132 + 55 * wave + 24 * micro );
				const o = ( y * w + x ) * 4;
				src[ o ] = Math.min( 255, Math.max( 0, val + 12 ) );
				src[ o + 1 ] = Math.min( 255, Math.max( 0, val ) );
				src[ o + 2 ] = Math.min( 255, Math.max( 0, val - 10 ) );
				src[ o + 3 ] = 255;

			}

		}

		const res = decomposeImageToPBR( src, w, h, {
			materialClass: 'STONE',
			makeSeamless: true,
			normalStrength: 2.0,
			roughnessBase: 0.62,
			roughnessVariance: 0.22
		} );

		const { normalRGBA, roughnessRGBA, aoRGBA, heightRGBA } = res.buffers;
		const expectedBytes = w * h * 4;

		assert.equal( normalRGBA.length, expectedBytes );
		assert.equal( roughnessRGBA.length, expectedBytes );
		assert.equal( aoRGBA.length, expectedBytes );
		assert.equal( heightRGBA.length, expectedBytes );

		let maxUnitErr = 0;
		let minNormalZ = 2;
		let perturbedNormals = 0;
		let minRough = 255;
		let maxRough = 0;
		let minHeight = 255;
		let maxHeight = 0;

		for ( let i = 0; i < expectedBytes; i += 4 ) {

			assert.equal( normalRGBA[ i + 3 ], 255 );
			assert.equal( roughnessRGBA[ i + 3 ], 255 );
			assert.equal( aoRGBA[ i + 3 ], 255 );
			assert.equal( heightRGBA[ i + 3 ], 255 );

			// Grayscale invariants
			assert.equal( roughnessRGBA[ i ], roughnessRGBA[ i + 1 ] );
			assert.equal( roughnessRGBA[ i ], roughnessRGBA[ i + 2 ] );
			assert.equal( aoRGBA[ i ], aoRGBA[ i + 1 ] );
			assert.equal( aoRGBA[ i ], aoRGBA[ i + 2 ] );
			assert.equal( heightRGBA[ i ], heightRGBA[ i + 1 ] );
			assert.equal( heightRGBA[ i ], heightRGBA[ i + 2 ] );

			const nx = ( normalRGBA[ i ] / 255 ) * 2 - 1;
			const ny = ( normalRGBA[ i + 1 ] / 255 ) * 2 - 1;
			const nz = ( normalRGBA[ i + 2 ] / 255 ) * 2 - 1;
			const len = Math.sqrt( nx * nx + ny * ny + nz * nz );
			const unitErr = Math.abs( len - 1 );

			if ( unitErr > maxUnitErr ) maxUnitErr = unitErr;
			if ( nz < minNormalZ ) minNormalZ = nz;
			if ( Math.abs( normalRGBA[ i ] - 128 ) > 4 || Math.abs( normalRGBA[ i + 1 ] - 128 ) > 4 ) {

				perturbedNormals ++;

			}

			const rv = roughnessRGBA[ i ];
			const rf = rv / 255;
			assert.ok( rv >= 15 && rv <= 235, `Roughness byte ${ rv } out of [15..235]` );
			assert.ok( rf >= 0.06 && rf <= 0.92, `Roughness float ${ rf.toFixed( 4 ) } out of [0.06..0.92]` );
			if ( rv < minRough ) minRough = rv;
			if ( rv > maxRough ) maxRough = rv;

			const hv = heightRGBA[ i ];
			if ( hv < minHeight ) minHeight = hv;
			if ( hv > maxHeight ) maxHeight = hv;

		}

		assert.ok( minNormalZ > 0, `Expected strictly outward tangent normals (nz > 0), got min nz=${ minNormalZ }` );
		assert.ok( maxUnitErr < 0.03, `Expected normal unit-length error < 0.03, got ${ maxUnitErr.toFixed( 4 ) }` );
		assert.ok( perturbedNormals > w * h * 0.25, `Expected active normal relief, got only ${ perturbedNormals } perturbed texels` );
		assert.ok( maxRough - minRough >= 20, `Expected non-constant roughness breakup, got range ${ minRough }..${ maxRough }` );
		assert.ok( maxHeight - minHeight >= 100, `Expected normalized height relief, got range ${ minHeight }..${ maxHeight }` );

		res.dispose();

	} );

	it( '8-direction horizon cavity AO darkens depressed grooves relative to raised ridges', () => {

		const w = 64;
		const h = 64;
		const src = new Uint8Array( w * h * 4 );

		// Bright flat stone plateau with crisp dark vertical and horizontal carved grooves
		for ( let y = 0; y < h; y ++ ) {

			for ( let x = 0; x < w; x ++ ) {

				const inGroove = ( x >= 28 && x <= 35 ) || ( y >= 28 && y <= 35 );
				const v = inGroove ? 52 : 186;
				const o = ( y * w + x ) * 4;
				src[ o ] = v;
				src[ o + 1 ] = v;
				src[ o + 2 ] = v;
				src[ o + 3 ] = 255;

			}

		}

		const res = decomposeImageToPBR( src, w, h, {
			materialClass: 'STONE',
			makeSeamless: false,
			delightStrength: 0.0,
			normalStrength: 2.0
		} );

		const ao = res.buffers.aoRGBA;
		let grooveSum = 0;
		let grooveCount = 0;
		let ridgeSum = 0;
		let ridgeCount = 0;

		for ( let y = 0; y < h; y ++ ) {

			for ( let x = 0; x < w; x ++ ) {

				const v = ao[ ( y * w + x ) * 4 ];
				const isDeepGroove = x >= 29 && x <= 34 && y >= 29 && y <= 34;
				const isOpenRidge = x >= 6 && x <= 20 && y >= 6 && y <= 20;

				if ( isDeepGroove ) {

					grooveSum += v;
					grooveCount ++;

				} else if ( isOpenRidge ) {

					ridgeSum += v;
					ridgeCount ++;

				}

			}

		}

		const grooveMean = grooveSum / grooveCount;
		const ridgeMean = ridgeSum / ridgeCount;

		assert.ok(
			grooveMean < ridgeMean - 45,
			`Expected cavity AO to darken depressed grooves significantly (groove=${ grooveMean.toFixed( 1 ) }, ridge=${ ridgeMean.toFixed( 1 ) })`
		);

		res.dispose();

	} );

	it( 'frequency-energy roughness maps smooth flat zones lower and high-frequency micro-rough zones higher', () => {

		const w = 64;
		const h = 64;
		const src = new Uint8Array( w * h * 4 );

		// Left half: smooth polished flat surface; Right half: noisy porous micro-rough surface
		for ( let y = 0; y < h; y ++ ) {

			for ( let x = 0; x < w; x ++ ) {

				let v = 148;
				if ( x >= w / 2 ) {

					const checker = ( ( x + y ) & 1 ) === 0 ? 42 : - 42;
					const pore = ( x % 4 === 0 && y % 4 === 0 ) ? - 55 : 0;
					v = Math.min( 255, Math.max( 0, 148 + checker + pore ) );

				}

				const o = ( y * w + x ) * 4;
				src[ o ] = v;
				src[ o + 1 ] = v;
				src[ o + 2 ] = v;
				src[ o + 3 ] = 255;

			}

		}

		const res = decomposeImageToPBR( src, w, h, {
			materialClass: 'STONE',
			makeSeamless: false,
			delightStrength: 0.0,
			roughnessBase: 0.55,
			roughnessVariance: 0.25
		} );

		const rough = res.buffers.roughnessRGBA;
		let smoothSum = 0;
		let smoothCount = 0;
		let roughSum = 0;
		let roughCount = 0;

		for ( let y = 4; y < h - 4; y ++ ) {

			for ( let x = 4; x < w - 4; x ++ ) {

				const rv = rough[ ( y * w + x ) * 4 ];
				if ( x < w / 2 - 4 ) {

					smoothSum += rv;
					smoothCount ++;

				} else if ( x > w / 2 + 4 ) {

					roughSum += rv;
					roughCount ++;

				}

			}

		}

		const smoothMean = smoothSum / smoothCount;
		const roughMean = roughSum / roughCount;

		assert.ok(
			roughMean > smoothMean + 35,
			`Expected rough porous zone to have higher roughness than smooth flat zone (smooth=${ smoothMean.toFixed( 1 ) }, rough=${ roughMean.toFixed( 1 ) })`
		);

		res.dispose();

	} );

	it( 'createMaterialFromImage configures MeshPhysicalMaterial with all textures, color spaces, anisotropy=8, RepeatWrapping, optional displacement/bump, and idempotent dispose()', () => {

		const w = 32;
		const h = 32;
		const src = new Uint8Array( w * h * 4 );

		for ( let i = 0; i < w * h; i ++ ) {

			const v = 90 + ( ( i * 37 ) % 110 );
			src[ i * 4 ] = v;
			src[ i * 4 + 1 ] = v - 10;
			src[ i * 4 + 2 ] = v - 20;
			src[ i * 4 + 3 ] = 255;

		}

		const mat = createMaterialFromImage( src, w, h, {
			materialClass: 'WOOD',
			repeat: [ 2, 3 ],
			useDisplacement: true,
			displacementScale: 0.06,
			useBump: true,
			bumpScale: 0.03
		} );

		assert.ok( mat instanceof MeshPhysicalMaterial );
		assert.equal( mat.metalness, IMAGE_PBR_CLASSES.WOOD.metalness );
		assert.equal( mat.roughness, 1.0 );

		assert.ok( mat.map && mat.map.isDataTexture );
		assert.ok( mat.normalMap && mat.normalMap.isDataTexture );
		assert.ok( mat.roughnessMap && mat.roughnessMap.isDataTexture );
		assert.ok( mat.aoMap && mat.aoMap.isDataTexture );
		assert.ok( mat.displacementMap && mat.displacementMap.isDataTexture );
		assert.ok( mat.bumpMap && mat.bumpMap === mat.displacementMap );
		assert.equal( mat.displacementScale, 0.06 );
		assert.equal( mat.bumpScale, 0.03 );

		assert.equal( mat.map.colorSpace, SRGBColorSpace );
		assert.equal( mat.normalMap.colorSpace, NoColorSpace );
		assert.equal( mat.roughnessMap.colorSpace, NoColorSpace );
		assert.equal( mat.aoMap.colorSpace, NoColorSpace );
		assert.equal( mat.displacementMap.colorSpace, NoColorSpace );

		const ownedTextures = [ mat.map, mat.normalMap, mat.roughnessMap, mat.aoMap, mat.displacementMap ];

		for ( const tex of ownedTextures ) {

			assert.equal( tex.wrapS, RepeatWrapping );
			assert.equal( tex.wrapT, RepeatWrapping );
			assert.equal( tex.minFilter, LinearMipmapLinearFilter );
			assert.equal( tex.generateMipmaps, true );
			assert.equal( tex.anisotropy, 8 );
			assert.equal( tex.repeat.x, 2 );
			assert.equal( tex.repeat.y, 3 );

		}

		let texDisposeCount = 0;

		for ( const tex of ownedTextures ) {

			const orig = tex.dispose.bind( tex );
			tex.dispose = () => {

				texDisposeCount ++;
				orig();

			};

		}

		mat.dispose();
		mat.dispose(); // idempotent second call
		assert.equal( texDisposeCount, 5 );

	} );

	it( 'createMaterialFromImage materials survive clone() (userData stays JSON-sized, as StudioLookdevPass clones materials)', () => {

		const w = 256;
		const h = 256;
		const src = new Uint8Array( w * h * 4 ).fill( 150 );
		const mat = createMaterialFromImage( src, w, h, { materialClass: 'METAL' } );

		assert.ok( JSON.stringify( mat.userData ).length < 4096 );
		const copy = mat.clone();
		assert.equal( copy.userData.imageToPBR.backend, mat.userData.imageToPBR.backend );
		assert.equal( copy.normalMap, mat.normalMap );
		mat.dispose();

	} );

	it( 'supports custom WASM bridge registration, invocation, and useWasm: false fallback toggle', () => {

		const prev = getImageToPBRWasmBridge();
		const w = 16;
		const h = 16;
		const src = new Uint8Array( w * h * 4 ).fill( 140 );

		try {

			let calledWith = null;
			const mockBridge = (
				srcRGBA,
				width,
				height,
				materialClassId,
				makeSeamlessFlag,
				delightStrength,
				normalStrength,
				roughnessBase,
				roughnessVariance
			) => {

				calledWith = {
					srcLen: srcRGBA.length,
					width,
					height,
					materialClassId,
					makeSeamlessFlag,
					delightStrength,
					normalStrength,
					roughnessBase,
					roughnessVariance
				};

				const n = width * height * 4;
				const albedoRGBA = new Uint8Array( n ).fill( 128 );
				const normalRGBA = new Uint8Array( n ).fill( 128 );
				const roughnessRGBA = new Uint8Array( n ).fill( 140 );
				const aoRGBA = new Uint8Array( n ).fill( 220 );
				const heightRGBA = new Uint8Array( n ).fill( 128 );

				for ( let i = 0; i < n; i += 4 ) {

					albedoRGBA[ i + 3 ] = 255;
					normalRGBA[ i + 2 ] = 255;
					normalRGBA[ i + 3 ] = 255;
					roughnessRGBA[ i + 3 ] = 255;
					aoRGBA[ i + 3 ] = 255;
					heightRGBA[ i + 3 ] = 255;

				}

				return { albedoRGBA, normalRGBA, roughnessRGBA, aoRGBA, heightRGBA };

			};

			setImageToPBRWasmBridge( mockBridge );
			assert.equal( getImageToPBRWasmBridge(), mockBridge );

			const wasmRes = decomposeImageToPBR( src, w, h, {
				materialClass: 'METAL',
				makeSeamless: true,
				delightStrength: 0.75,
				normalStrength: 1.5,
				roughnessBase: 0.30,
				roughnessVariance: 0.12
			} );

			assert.equal( wasmRes.backend, 'wasm' );
			assert.equal( wasmRes.materialClass, 'METAL' );
			assert.deepEqual( calledWith, {
				srcLen: w * h * 4,
				width: w,
				height: h,
				materialClassId: 2,
				makeSeamlessFlag: 1,
				delightStrength: 0.75,
				normalStrength: 1.5,
				roughnessBase: 0.30,
				roughnessVariance: 0.12
			} );
			wasmRes.dispose();

			// Explicit useWasm: false forces pure JS even when bridge is registered
			const forcedJsRes = decomposeImageToPBR( src, w, h, {
				materialClass: 'METAL',
				useWasm: false
			} );
			assert.equal( forcedJsRes.backend, 'js' );
			forcedJsRes.dispose();

			// Clearing bridge falls back cleanly to pure JS
			setImageToPBRWasmBridge( null );
			assert.equal( getImageToPBRWasmBridge(), null );

			const jsRes = decomposeImageToPBR( src, w, h, { materialClass: 'METAL' } );
			assert.equal( jsRes.backend, 'js' );
			jsRes.dispose();

		} finally {

			setImageToPBRWasmBridge( prev );

		}

		assert.equal( getImageToPBRWasmBridge(), prev );

	} );

	it( 'handles completely uniform flat inputs gracefully without NaN, degenerate normals, or out-of-range values', () => {

		const w = 24;
		const h = 24;
		const src = new Uint8Array( w * h * 4 );

		for ( let i = 0; i < w * h; i ++ ) {

			src[ i * 4 ] = 128;
			src[ i * 4 + 1 ] = 128;
			src[ i * 4 + 2 ] = 128;
			src[ i * 4 + 3 ] = 255;

		}

		const res = decomposeImageToPBR( src, w, h, {
			materialClass: 'PLASTIC',
			makeSeamless: true,
			delightStrength: 0.85
		} );

		const { normalRGBA, roughnessRGBA, aoRGBA, heightRGBA } = res.buffers;

		for ( let i = 0; i < w * h * 4; i += 4 ) {

			// Flat surface normal points straight out (+Z => 128, 128, 255)
			assert.equal( normalRGBA[ i ], 128 );
			assert.equal( normalRGBA[ i + 1 ], 128 );
			assert.equal( normalRGBA[ i + 2 ], 255 );
			assert.equal( heightRGBA[ i ], 128 );
			assert.equal( aoRGBA[ i ], 255 );
			assert.ok( roughnessRGBA[ i ] >= 15 && roughnessRGBA[ i ] <= 235 );

		}

		res.dispose();

	} );

	it( 'uses pure core three imports only with zero three/webgpu or three/tsl imports', () => {

		const srcPath = path.resolve( __dirname, '../../examples/jsm/scene/ImageToPBR.js' );
		const source = fs.readFileSync( srcPath, 'utf8' );

		assert.equal( /['"]three\/webgpu['"]/.test( source ), false, 'ImageToPBR.js must not import three/webgpu' );
		assert.equal( /['"]three\/tsl['"]/.test( source ), false, 'ImageToPBR.js must not import three/tsl' );
		assert.equal( /from\s+['"]three['"]/.test( source ), true, 'ImageToPBR.js must import from core three' );

	} );

} );
