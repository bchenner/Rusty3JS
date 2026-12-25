/**
 * Rust/WASM BVH-Accelerated 2D UV Mesh Texture Baker & Seamless PBR Texture Set Generator.
 *
 * Brings Substance Painter / Marmoset Toolbag / Blender Cycles UV baking directly into Rusty3JS:
 * - {@link bakeMeshMaps} — Raytraced Ambient Occlusion (`aoMap`), Tangent-Space Bent Normals
 *   (`bentNormalMap`), Subsurface Scattering Thickness (`thicknessMap`), and UV-rasterized
 *   Curvature/Cavity (`curvatureMap`) with automatic multi-pass UV seam gutter dilation.
 * - {@link bakeHighToLowNormalMap} — High-poly -> low-poly cage-offset bidirectional BVH
 *   tangent-space normal map baking with UV seam dilation.
 * - {@link generateSeamlessPBRTextureSet} — 100% tileable seamless 2D PBR map generator
 *   (`map`, `normalMap`, `roughnessMap`, `aoMap`) across 6 studio presets (`PLASTER`,
 *   `BRICK_STONE`, `WOOD_PLANKS`, `BRUSHED_METAL`, `CONCRETE`, `FABRIC_WEAVE`).
 *
 * 100% WebGL + WebGPU safe (imports from `'three'`, `'./TopologyTools.js'`, and `'../wasm/RustyWasmCore.js'`).
 *
 * @module MeshTextureBaker
 */

import {
	Color,
	DataTexture,
	LinearFilter,
	LinearMipmapLinearFilter,
	NoColorSpace,
	RGBAFormat,
	RepeatWrapping,
	SRGBColorSpace,
	UnsignedByteType
} from 'three';

import { generateCleanUVs } from './TopologyTools.js';
import {
	wasmBakeHighToLowNormal,
	wasmBakeMeshAOBentThickness,
	wasmGenerateSeamlessPBRMaps
} from '../wasm/RustyWasmCore.js';

const _DEFAULT_BAKING_WASM_BRIDGE = Object.freeze( {
	bakeMeshAOBentThickness: wasmBakeMeshAOBentThickness,
	bakeHighToLowNormal: wasmBakeHighToLowNormal,
	generateSeamlessPBRMaps: wasmGenerateSeamlessPBRMaps
} );

let _wasmBridge = _DEFAULT_BAKING_WASM_BRIDGE;

const _GOLDEN_ANGLE = 2.39996323;
const _TAU = Math.PI * 2;

/**
 * Deeply frozen catalog of 6 seamless tileable studio PBR texture presets.
 *
 * @constant
 * @type {Readonly<Object<string, Object>>}
 */
export const SEAMLESS_TEXTURE_PRESETS = Object.freeze( {
	PLASTER: Object.freeze( { id: 0, name: 'PLASTER', color: '#d8d2c6', scale: 6, normalStrength: 2.2 } ),
	BRICK_STONE: Object.freeze( { id: 1, name: 'BRICK_STONE', color: '#9c523c', scale: 4, normalStrength: 3.8 } ),
	WOOD_PLANKS: Object.freeze( { id: 2, name: 'WOOD_PLANKS', color: '#8f623d', scale: 6, normalStrength: 2.8 } ),
	BRUSHED_METAL: Object.freeze( { id: 3, name: 'BRUSHED_METAL', color: '#adb6bf', scale: 8, normalStrength: 1.5 } ),
	CONCRETE: Object.freeze( { id: 4, name: 'CONCRETE', color: '#95989b', scale: 5, normalStrength: 2.6 } ),
	FABRIC_WEAVE: Object.freeze( { id: 5, name: 'FABRIC_WEAVE', color: '#455c78', scale: 8, normalStrength: 2.4 } )
} );

/**
 * Registers or clears the Rust/WASM acceleration bridge for UV baking kernels.
 * Pass `null` to force pure-JS fallback execution.
 *
 * @param {?Object} bridge - Optional WASM bridge implementation.
 */
export function setBakingWasmBridge( bridge ) {

	_wasmBridge = bridge || null;

}

/**
 * Returns the active Rust/WASM baking bridge, or `null` when running in pure-JS mode.
 *
 * @return {?Object} Active baking bridge or `null`.
 */
export function getBakingWasmBridge() {

	return _wasmBridge;

}

function _nowMs() {

	return typeof performance !== 'undefined' && typeof performance.now === 'function'
		? performance.now()
		: Date.now();

}

function _floatToU8( v ) {

	const clamped = v < 0 ? 0 : ( v > 1 ? 1 : v );
	return Math.floor( clamped * 255 + 0.5 );

}

function _hashU32( x ) {

	let h = x >>> 0;
	h = ( h ^ ( h >>> 16 ) ) >>> 0;
	h = Math.imul( h, 0x7feb352d ) >>> 0;
	h = ( h ^ ( h >>> 15 ) ) >>> 0;
	h = Math.imul( h, 0x846ca68b ) >>> 0;
	h = ( h ^ ( h >>> 16 ) ) >>> 0;
	return h / 4294967296;

}

function _extractMeshArrays( geometry, ensureUV = true ) {

	let geo = geometry;
	if ( ensureUV && ! geo.getAttribute( 'uv' ) ) {

		geo = generateCleanUVs( geo.clone() );

	}

	if ( ! geo.getAttribute( 'normal' ) ) {

		geo.computeVertexNormals();

	}

	const posAttr = geo.getAttribute( 'position' );
	const normAttr = geo.getAttribute( 'normal' );
	const uvAttr = geo.getAttribute( 'uv' );
	const vertCount = posAttr.count;

	const positions = new Float32Array( vertCount * 3 );
	const normals = new Float32Array( vertCount * 3 );
	const uvs = uvAttr ? new Float32Array( vertCount * 2 ) : null;

	for ( let i = 0; i < vertCount; i ++ ) {

		positions[ i * 3 ] = posAttr.getX( i );
		positions[ i * 3 + 1 ] = posAttr.getY( i );
		positions[ i * 3 + 2 ] = posAttr.getZ( i );
		normals[ i * 3 ] = normAttr.getX( i );
		normals[ i * 3 + 1 ] = normAttr.getY( i );
		normals[ i * 3 + 2 ] = normAttr.getZ( i );

		if ( uvs ) {

			uvs[ i * 2 ] = uvAttr.getX( i );
			uvs[ i * 2 + 1 ] = uvAttr.getY( i );

		}

	}

	let indices;

	if ( geo.index ) {

		const src = geo.index.array;
		indices = new Uint32Array( src.length );
		indices.set( src );

	} else {

		indices = new Uint32Array( vertCount );

		for ( let i = 0; i < vertCount; i ++ ) {

			indices[ i ] = i;

		}

	}

	return { positions, normals, uvs, indices, vertCount, clonedGeo: geo !== geometry ? geo : null };

}

function _normalize3( x, y, z ) {

	const len = Math.sqrt( x * x + y * y + z * z );
	if ( len > 1e-8 ) return [ x / len, y / len, z / len ];
	return [ 0, 1, 0 ];

}

function _buildBasis( nx, ny, nz ) {

	const ux = Math.abs( ny ) < 0.99 ? 0 : 1;
	const uy = Math.abs( ny ) < 0.99 ? 1 : 0;
	const uz = 0;
	const [ tx, ty, tz ] = _normalize3( uy * nz - uz * ny, uz * nx - ux * nz, ux * ny - uy * nx );
	return [ tx, ty, tz, ny * tz - nz * ty, nz * tx - nx * tz, nx * ty - ny * tx ];

}

function _computeTriTangent( e1x, e1y, e1z, e2x, e2y, e2z, du1, dv1, du2, dv2, nx, ny, nz ) {

	const det = du1 * dv2 - du2 * dv1;
	if ( Math.abs( det ) < 1e-8 ) return _buildBasis( nx, ny, nz );
	const inv = 1 / det;
	const rtx = inv * ( dv2 * e1x - dv1 * e2x );
	const rty = inv * ( dv2 * e1y - dv1 * e2y );
	const rtz = inv * ( dv2 * e1z - dv1 * e2z );
	const rbx = inv * ( - du2 * e1x + du1 * e2x );
	const rby = inv * ( - du2 * e1y + du1 * e2y );
	const rbz = inv * ( - du2 * e1z + du1 * e2z );

	const ndt = nx * rtx + ny * rty + nz * rtz;
	const [ tx, ty, tz ] = _normalize3( rtx - nx * ndt, rty - ny * ndt, rtz - nz * ndt );
	const cx = ny * tz - nz * ty;
	const cy = nz * tx - nx * tz;
	const cz = nx * ty - ny * tx;
	const handed = ( cx * rbx + cy * rby + cz * rbz ) < 0 ? - 1 : 1;
	return [ tx, ty, tz, cx * handed, cy * handed, cz * handed ];

}

function _dilateRGBA( buf, mask, width, height, passes ) {

	if ( passes <= 0 || width === 0 || height === 0 ) return;
	const curMask = new Uint8Array( mask );
	const nextMask = new Uint8Array( mask );
	const scratch = new Uint8Array( buf.length );

	for ( let pass = 0; pass < passes; pass ++ ) {

		let changed = false;
		scratch.set( buf );
		nextMask.set( curMask );

		for ( let y = 0; y < height; y ++ ) {

			const y0 = y > 0 ? y - 1 : 0;
			const y1 = y + 1 < height ? y + 1 : height - 1;

			for ( let x = 0; x < width; x ++ ) {

				const p = y * width + x;
				if ( curMask[ p ] !== 0 ) continue;
				const x0 = x > 0 ? x - 1 : 0;
				const x1 = x + 1 < width ? x + 1 : width - 1;

				let sr = 0;
				let sg = 0;
				let sb = 0;
				let sa = 0;
				let cnt = 0;

				for ( let ny = y0; ny <= y1; ny ++ ) {

					const row = ny * width;

					for ( let nx = x0; nx <= x1; nx ++ ) {

						const np = row + nx;

						if ( curMask[ np ] !== 0 ) {

							const o = np * 4;
							sr += buf[ o ];
							sg += buf[ o + 1 ];
							sb += buf[ o + 2 ];
							sa += buf[ o + 3 ];
							cnt ++;

						}

					}

				}

				if ( cnt > 0 ) {

					const o = p * 4;
					scratch[ o ] = ( sr / cnt ) | 0;
					scratch[ o + 1 ] = ( sg / cnt ) | 0;
					scratch[ o + 2 ] = ( sb / cnt ) | 0;
					scratch[ o + 3 ] = ( sa / cnt ) | 0;
					nextMask[ p ] = 1;
					changed = true;

				}

			}

		}

		buf.set( scratch );
		curMask.set( nextMask );
		if ( ! changed ) break;

	}

}

// ---------------------------------------------------------------------------
// Pure-JS Flat BVH (fallback of the kernels in smp/rays.smp)
// ---------------------------------------------------------------------------

function _buildJsBvh( positions, normals, indices ) {

	const triCount = ( indices.length / 3 ) | 0;
	const tris = [];
	const triIndices = [];

	for ( let t = 0; t < triCount; t ++ ) {

		const i0 = indices[ t * 3 ] * 3;
		const i1 = indices[ t * 3 + 1 ] * 3;
		const i2 = indices[ t * 3 + 2 ] * 3;
		if ( i0 + 2 >= positions.length || i1 + 2 >= positions.length || i2 + 2 >= positions.length ) continue;

		const ax = positions[ i0 ];
		const ay = positions[ i0 + 1 ];
		const az = positions[ i0 + 2 ];
		const bx = positions[ i1 ];
		const by = positions[ i1 + 1 ];
		const bz = positions[ i1 + 2 ];
		const cx = positions[ i2 ];
		const cy = positions[ i2 + 1 ];
		const cz = positions[ i2 + 2 ];

		triIndices.push( tris.length );
		tris.push( {
			ax, ay, az,
			e1x: bx - ax, e1y: by - ay, e1z: bz - az,
			e2x: cx - ax, e2y: cy - ay, e2z: cz - az,
			nax: normals[ i0 ], nay: normals[ i0 + 1 ], naz: normals[ i0 + 2 ],
			nbx: normals[ i1 ], nby: normals[ i1 + 1 ], nbz: normals[ i1 + 2 ],
			ncx: normals[ i2 ], ncy: normals[ i2 + 1 ], ncz: normals[ i2 + 2 ],
			minX: Math.min( ax, bx, cx ), minY: Math.min( ay, by, cy ), minZ: Math.min( az, bz, cz ),
			maxX: Math.max( ax, bx, cx ), maxY: Math.max( ay, by, cy ), maxZ: Math.max( az, bz, cz ),
			cx: ( ax + bx + cx ) / 3, cy: ( ay + by + cy ) / 3, cz: ( az + bz + cz ) / 3
		} );

	}

	const nodes = [];

	function updateBounds( nodeIdx ) {

		const n = nodes[ nodeIdx ];
		let minX = Infinity;
		let minY = Infinity;
		let minZ = Infinity;
		let maxX = - Infinity;
		let maxY = - Infinity;
		let maxZ = - Infinity;

		for ( let i = n.leftOrFirst; i < n.leftOrFirst + n.count; i ++ ) {

			const tr = tris[ triIndices[ i ] ];
			if ( tr.minX < minX ) minX = tr.minX;
			if ( tr.minY < minY ) minY = tr.minY;
			if ( tr.minZ < minZ ) minZ = tr.minZ;
			if ( tr.maxX > maxX ) maxX = tr.maxX;
			if ( tr.maxY > maxY ) maxY = tr.maxY;
			if ( tr.maxZ > maxZ ) maxZ = tr.maxZ;

		}

		n.minX = minX;
		n.minY = minY;
		n.minZ = minZ;
		n.maxX = maxX;
		n.maxY = maxY;
		n.maxZ = maxZ;

	}

	function subdivide( nodeIdx, depth ) {

		const n = nodes[ nodeIdx ];
		if ( n.count <= 4 || depth >= 28 ) return;

		const ex = n.maxX - n.minX;
		const ey = n.maxY - n.minY;
		const ez = n.maxZ - n.minZ;
		const axis = ex >= ey && ex >= ez ? 0 : ( ey >= ez ? 1 : 2 );
		const split = axis === 0 ? 0.5 * ( n.minX + n.maxX ) : ( axis === 1 ? 0.5 * ( n.minY + n.maxY ) : 0.5 * ( n.minZ + n.maxZ ) );

		let i = n.leftOrFirst;
		let j = n.leftOrFirst + n.count - 1;

		while ( i <= j ) {

			const tr = tris[ triIndices[ i ] ];
			const c = axis === 0 ? tr.cx : ( axis === 1 ? tr.cy : tr.cz );

			if ( c < split ) {

				i ++;

			} else {

				const tmp = triIndices[ i ];
				triIndices[ i ] = triIndices[ j ];
				triIndices[ j ] = tmp;
				j --;

			}

		}

		let leftCount = i - n.leftOrFirst;
		if ( leftCount === 0 || leftCount === n.count ) leftCount = ( n.count / 2 ) | 0;

		const leftIdx = nodes.length;
		nodes.push( { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0, leftOrFirst: n.leftOrFirst, count: leftCount } );
		const rightIdx = nodes.length;
		nodes.push( { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0, leftOrFirst: n.leftOrFirst + leftCount, count: n.count - leftCount } );

		n.leftOrFirst = leftIdx;
		n.count = 0;

		updateBounds( leftIdx );
		updateBounds( rightIdx );
		subdivide( leftIdx, depth + 1 );
		subdivide( rightIdx, depth + 1 );

	}

	if ( triIndices.length > 0 ) {

		nodes.push( { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0, leftOrFirst: 0, count: triIndices.length } );
		updateBounds( 0 );
		subdivide( 0, 0 );

	}

	const stack = new Int32Array( 64 );

	return {
		intersectClosest( ox, oy, oz, dx, dy, dz, tMin, tMax ) {

			if ( nodes.length === 0 ) return null;
			const invDx = Math.abs( dx ) > 1e-12 ? 1 / dx : 1e12;
			const invDy = Math.abs( dy ) > 1e-12 ? 1 / dy : 1e12;
			const invDz = Math.abs( dz ) > 1e-12 ? 1 / dz : 1e12;

			let sp = 1;
			stack[ 0 ] = 0;
			let bestT = tMax;
			let bestTri = - 1;
			let bestU = 0;
			let bestV = 0;

			while ( sp > 0 ) {

				const n = nodes[ stack[ -- sp ] ];
				const tx1 = ( n.minX - ox ) * invDx;
				const tx2 = ( n.maxX - ox ) * invDx;
				let tmin = Math.max( Math.min( tx1, tx2 ), tMin );
				let tmax = Math.min( Math.max( tx1, tx2 ), bestT );
				if ( tmax < tmin ) continue;

				const ty1 = ( n.minY - oy ) * invDy;
				const ty2 = ( n.maxY - oy ) * invDy;
				tmin = Math.max( tmin, Math.min( ty1, ty2 ) );
				tmax = Math.min( tmax, Math.max( ty1, ty2 ) );
				if ( tmax < tmin ) continue;

				const tz1 = ( n.minZ - oz ) * invDz;
				const tz2 = ( n.maxZ - oz ) * invDz;
				tmin = Math.max( tmin, Math.min( tz1, tz2 ) );
				tmax = Math.min( tmax, Math.max( tz1, tz2 ) );
				if ( tmax < tmin ) continue;

				if ( n.count > 0 ) {

					for ( let k = n.leftOrFirst; k < n.leftOrFirst + n.count; k ++ ) {

						const ti = triIndices[ k ];
						const tr = tris[ ti ];
						const px = dy * tr.e2z - dz * tr.e2y;
						const py = dz * tr.e2x - dx * tr.e2z;
						const pz = dx * tr.e2y - dy * tr.e2x;
						const det = tr.e1x * px + tr.e1y * py + tr.e1z * pz;
						if ( Math.abs( det ) < 1e-8 ) continue;
						const invDet = 1 / det;
						const sx = ox - tr.ax;
						const sy = oy - tr.ay;
						const sz = oz - tr.az;
						const u = invDet * ( sx * px + sy * py + sz * pz );
						if ( u < - 1e-5 || u > 1 + 1e-5 ) continue;
						const qx = sy * tr.e1z - sz * tr.e1y;
						const qy = sz * tr.e1x - sx * tr.e1z;
						const qz = sx * tr.e1y - sy * tr.e1x;
						const v = invDet * ( dx * qx + dy * qy + dz * qz );
						if ( v < - 1e-5 || u + v > 1 + 1e-5 ) continue;
						const t = invDet * ( tr.e2x * qx + tr.e2y * qy + tr.e2z * qz );

						if ( t >= tMin && t <= bestT ) {

							bestT = t;
							bestTri = ti;
							bestU = Math.min( 1, Math.max( 0, u ) );
							bestV = Math.min( 1, Math.max( 0, v ) );

						}

					}

				} else if ( sp + 2 <= 64 ) {

					stack[ sp ++ ] = n.leftOrFirst + 1;
					stack[ sp ++ ] = n.leftOrFirst;

				}

			}

			if ( bestTri < 0 ) return null;
			const tr = tris[ bestTri ];
			const w = 1 - bestU - bestV;
			const [ nx, ny, nz ] = _normalize3(
				w * tr.nax + bestU * tr.nbx + bestV * tr.ncx,
				w * tr.nay + bestU * tr.nby + bestV * tr.ncy,
				w * tr.naz + bestU * tr.nbz + bestV * tr.ncz
			);
			return { t: bestT, nx, ny, nz };

		}
	};

}

function _jsBakeMeshAOBentThickness( positions, normals, uvs, indices, width, height, samples, maxDistance, bias, dilationPx, bakeThickness ) {

	const totalPx = width * height;
	const aoRGBA = new Uint8Array( totalPx * 4 );
	const bentRGBA = new Uint8Array( totalPx * 4 );
	const thickRGBA = bakeThickness ? new Uint8Array( totalPx * 4 ) : null;

	for ( let p = 0; p < totalPx; p ++ ) {

		const o = p * 4;
		aoRGBA[ o ] = 255;
		aoRGBA[ o + 1 ] = 255;
		aoRGBA[ o + 2 ] = 255;
		aoRGBA[ o + 3 ] = 255;
		bentRGBA[ o ] = 128;
		bentRGBA[ o + 1 ] = 128;
		bentRGBA[ o + 2 ] = 255;
		bentRGBA[ o + 3 ] = 255;

		if ( thickRGBA ) {

			thickRGBA[ o ] = 255;
			thickRGBA[ o + 1 ] = 255;
			thickRGBA[ o + 2 ] = 255;
			thickRGBA[ o + 3 ] = 255;

		}

	}

	const bvh = _buildJsBvh( positions, normals, indices );
	const samp = Math.min( 128, Math.max( 4, samples | 0 ) );
	const invSamp = 1 / samp;
	const maxDist = Math.max( 1e-3, maxDistance );
	const invMaxDist = 1 / maxDist;
	const rayBias = Math.max( 1e-5, bias );
	const mask = new Uint8Array( totalPx );
	let covered = 0;
	const triCount = ( indices.length / 3 ) | 0;

	for ( let t = 0; t < triCount; t ++ ) {

		const i0 = indices[ t * 3 ];
		const i1 = indices[ t * 3 + 1 ];
		const i2 = indices[ t * 3 + 2 ];

		const u0 = uvs[ i0 * 2 ] * width;
		const v0 = uvs[ i0 * 2 + 1 ] * height;
		const u1 = uvs[ i1 * 2 ] * width;
		const v1 = uvs[ i1 * 2 + 1 ] * height;
		const u2 = uvs[ i2 * 2 ] * width;
		const v2 = uvs[ i2 * 2 + 1 ] * height;

		const area = ( u1 - u0 ) * ( v2 - v0 ) - ( u2 - u0 ) * ( v1 - v0 );
		if ( Math.abs( area ) < 1e-6 ) continue;
		const invArea = 1 / area;

		const minX = Math.max( 0, Math.floor( Math.min( u0, u1, u2 ) ) );
		const maxX = Math.min( width - 1, Math.ceil( Math.max( u0, u1, u2 ) ) );
		const minY = Math.max( 0, Math.floor( Math.min( v0, v1, v2 ) ) );
		const maxY = Math.min( height - 1, Math.ceil( Math.max( v0, v1, v2 ) ) );

		const e1x = positions[ i1 * 3 ] - positions[ i0 * 3 ];
		const e1y = positions[ i1 * 3 + 1 ] - positions[ i0 * 3 + 1 ];
		const e1z = positions[ i1 * 3 + 2 ] - positions[ i0 * 3 + 2 ];
		const e2x = positions[ i2 * 3 ] - positions[ i0 * 3 ];
		const e2y = positions[ i2 * 3 + 1 ] - positions[ i0 * 3 + 1 ];
		const e2z = positions[ i2 * 3 + 2 ] - positions[ i0 * 3 + 2 ];
		const du1 = uvs[ i1 * 2 ] - uvs[ i0 * 2 ];
		const dv1 = uvs[ i1 * 2 + 1 ] - uvs[ i0 * 2 + 1 ];
		const du2 = uvs[ i2 * 2 ] - uvs[ i0 * 2 ];
		const dv2 = uvs[ i2 * 2 + 1 ] - uvs[ i0 * 2 + 1 ];

		for ( let py = minY; py <= maxY; py ++ ) {

			const cy = py + 0.5;

			for ( let px = minX; px <= maxX; px ++ ) {

				const pIdx = py * width + px;
				if ( mask[ pIdx ] !== 0 ) continue;
				const cx = px + 0.5;
				const w0 = ( ( u1 - cx ) * ( v2 - cy ) - ( u2 - cx ) * ( v1 - cy ) ) * invArea;
				const w1 = ( ( u2 - cx ) * ( v0 - cy ) - ( u0 - cx ) * ( v2 - cy ) ) * invArea;
				const w2 = 1 - w0 - w1;
				if ( w0 < - 1e-4 || w1 < - 1e-4 || w2 < - 1e-4 ) continue;

				mask[ pIdx ] = 1;
				covered ++;

				const wx = w0 * positions[ i0 * 3 ] + w1 * positions[ i1 * 3 ] + w2 * positions[ i2 * 3 ];
				const wy = w0 * positions[ i0 * 3 + 1 ] + w1 * positions[ i1 * 3 + 1 ] + w2 * positions[ i2 * 3 + 1 ];
				const wz = w0 * positions[ i0 * 3 + 2 ] + w1 * positions[ i1 * 3 + 2 ] + w2 * positions[ i2 * 3 + 2 ];
				const [ nx, ny, nz ] = _normalize3(
					w0 * normals[ i0 * 3 ] + w1 * normals[ i1 * 3 ] + w2 * normals[ i2 * 3 ],
					w0 * normals[ i0 * 3 + 1 ] + w1 * normals[ i1 * 3 + 1 ] + w2 * normals[ i2 * 3 + 1 ],
					w0 * normals[ i0 * 3 + 2 ] + w1 * normals[ i1 * 3 + 2 ] + w2 * normals[ i2 * 3 + 2 ]
				);
				const [ tx, ty, tz, bx, by, bz ] = _computeTriTangent( e1x, e1y, e1z, e2x, e2y, e2z, du1, dv1, du2, dv2, nx, ny, nz );

				const ox = wx + nx * rayBias;
				const oy = wy + ny * rayBias;
				const oz = wz + nz * rayBias;
				const phase = _hashU32( ( Math.imul( px, 73856093 ) ^ Math.imul( py, 19349663 ) ) >>> 0 ) * _TAU;

				let occSum = 0;
				let bentX = 0;
				let bentY = 0;
				let bentZ = 0;

				for ( let s = 0; s < samp; s ++ ) {

					const frac = ( s + 0.5 ) * invSamp;
					const r = Math.sqrt( frac );
					const phi = phase + s * _GOLDEN_ANGLE;
					const lx = r * Math.cos( phi );
					const ly = r * Math.sin( phi );
					const lz = Math.sqrt( Math.max( 0, 1 - frac ) );

					const dx = tx * lx + bx * ly + nx * lz;
					const dy = ty * lx + by * ly + ny * lz;
					const dz = tz * lx + bz * ly + nz * lz;

					const hit = bvh.intersectClosest( ox, oy, oz, dx, dy, dz, rayBias * 0.25, maxDist );

					if ( hit ) {

						const nd = Math.min( 1, hit.t * invMaxDist );
						occSum += 1 - nd * nd;

					} else {

						bentX += lx;
						bentY += ly;
						bentZ += lz;

					}

				}

				const aoByte = _floatToU8( 1 - occSum * invSamp );
				const o = pIdx * 4;
				aoRGBA[ o ] = aoByte;
				aoRGBA[ o + 1 ] = aoByte;
				aoRGBA[ o + 2 ] = aoByte;
				aoRGBA[ o + 3 ] = 255;

				const bLen = Math.sqrt( bentX * bentX + bentY * bentY + bentZ * bentZ );
				const bnx = bLen > 1e-5 ? bentX / bLen : 0;
				const bny = bLen > 1e-5 ? bentY / bLen : 0;
				const bnz = bLen > 1e-5 ? bentZ / bLen : 1;
				bentRGBA[ o ] = _floatToU8( bnx * 0.5 + 0.5 );
				bentRGBA[ o + 1 ] = _floatToU8( bny * 0.5 + 0.5 );
				bentRGBA[ o + 2 ] = _floatToU8( bnz * 0.5 + 0.5 );
				bentRGBA[ o + 3 ] = 255;

				if ( thickRGBA ) {

					const iox = wx - nx * rayBias;
					const ioy = wy - ny * rayBias;
					const ioz = wz - nz * rayBias;
					const tSamp = Math.max( 4, samp >> 1 );
					const invTSamp = 1 / tSamp;
					let distSum = 0;

					for ( let s = 0; s < tSamp; s ++ ) {

						const frac = ( s + 0.5 ) * invTSamp;
						const r = Math.sqrt( frac ) * 0.8;
						const phi = phase + s * _GOLDEN_ANGLE;
						const lx = r * Math.cos( phi );
						const ly = r * Math.sin( phi );
						const lz = Math.sqrt( Math.max( 0, 1 - r * r ) );

						const dx = tx * lx + bx * ly - nx * lz;
						const dy = ty * lx + by * ly - ny * lz;
						const dz = tz * lx + bz * ly - nz * lz;

						const hit = bvh.intersectClosest( iox, ioy, ioz, dx, dy, dz, rayBias * 0.25, maxDist );
						distSum += hit ? Math.min( 1, hit.t * invMaxDist ) : 1;

					}

					const tb = _floatToU8( distSum * invTSamp );
					thickRGBA[ o ] = tb;
					thickRGBA[ o + 1 ] = tb;
					thickRGBA[ o + 2 ] = tb;
					thickRGBA[ o + 3 ] = 255;

				}

			}

		}

	}

	const dilate = Math.min( 32, Math.max( 0, dilationPx | 0 ) );

	if ( dilate > 0 && covered > 0 ) {

		_dilateRGBA( aoRGBA, mask, width, height, dilate );
		_dilateRGBA( bentRGBA, mask, width, height, dilate );
		if ( thickRGBA ) _dilateRGBA( thickRGBA, mask, width, height, dilate );

	}

	return { aoRGBA, bentRGBA, thickRGBA, covered };

}

function _jsBakeHighToLowNormal( lowPos, lowNorm, lowUv, lowIdx, hiPos, hiNorm, hiIdx, width, height, cageOffset, maxRayDistance, dilationPx ) {

	const totalPx = width * height;
	const normalRGBA = new Uint8Array( totalPx * 4 );

	for ( let p = 0; p < totalPx; p ++ ) {

		const o = p * 4;
		normalRGBA[ o ] = 128;
		normalRGBA[ o + 1 ] = 128;
		normalRGBA[ o + 2 ] = 255;
		normalRGBA[ o + 3 ] = 255;

	}

	const hiBvh = _buildJsBvh( hiPos, hiNorm, hiIdx );
	const cage = Math.max( 1e-4, cageOffset );
	const maxD = Math.max( cage * 2, maxRayDistance );
	const mask = new Uint8Array( totalPx );
	let hits = 0;
	const triCount = ( lowIdx.length / 3 ) | 0;

	for ( let t = 0; t < triCount; t ++ ) {

		const i0 = lowIdx[ t * 3 ];
		const i1 = lowIdx[ t * 3 + 1 ];
		const i2 = lowIdx[ t * 3 + 2 ];

		const u0 = lowUv[ i0 * 2 ] * width;
		const v0 = lowUv[ i0 * 2 + 1 ] * height;
		const u1 = lowUv[ i1 * 2 ] * width;
		const v1 = lowUv[ i1 * 2 + 1 ] * height;
		const u2 = lowUv[ i2 * 2 ] * width;
		const v2 = lowUv[ i2 * 2 + 1 ] * height;

		const area = ( u1 - u0 ) * ( v2 - v0 ) - ( u2 - u0 ) * ( v1 - v0 );
		if ( Math.abs( area ) < 1e-6 ) continue;
		const invArea = 1 / area;

		const minX = Math.max( 0, Math.floor( Math.min( u0, u1, u2 ) ) );
		const maxX = Math.min( width - 1, Math.ceil( Math.max( u0, u1, u2 ) ) );
		const minY = Math.max( 0, Math.floor( Math.min( v0, v1, v2 ) ) );
		const maxY = Math.min( height - 1, Math.ceil( Math.max( v0, v1, v2 ) ) );

		const e1x = lowPos[ i1 * 3 ] - lowPos[ i0 * 3 ];
		const e1y = lowPos[ i1 * 3 + 1 ] - lowPos[ i0 * 3 + 1 ];
		const e1z = lowPos[ i1 * 3 + 2 ] - lowPos[ i0 * 3 + 2 ];
		const e2x = lowPos[ i2 * 3 ] - lowPos[ i0 * 3 ];
		const e2y = lowPos[ i2 * 3 + 1 ] - lowPos[ i0 * 3 + 1 ];
		const e2z = lowPos[ i2 * 3 + 2 ] - lowPos[ i0 * 3 + 2 ];
		const du1 = lowUv[ i1 * 2 ] - lowUv[ i0 * 2 ];
		const dv1 = lowUv[ i1 * 2 + 1 ] - lowUv[ i0 * 2 + 1 ];
		const du2 = lowUv[ i2 * 2 ] - lowUv[ i0 * 2 ];
		const dv2 = lowUv[ i2 * 2 + 1 ] - lowUv[ i0 * 2 + 1 ];

		for ( let py = minY; py <= maxY; py ++ ) {

			const cy = py + 0.5;

			for ( let px = minX; px <= maxX; px ++ ) {

				const pIdx = py * width + px;
				if ( mask[ pIdx ] !== 0 ) continue;
				const cx = px + 0.5;
				const w0 = ( ( u1 - cx ) * ( v2 - cy ) - ( u2 - cx ) * ( v1 - cy ) ) * invArea;
				const w1 = ( ( u2 - cx ) * ( v0 - cy ) - ( u0 - cx ) * ( v2 - cy ) ) * invArea;
				const w2 = 1 - w0 - w1;
				if ( w0 < - 1e-4 || w1 < - 1e-4 || w2 < - 1e-4 ) continue;

				mask[ pIdx ] = 1;

				const wx = w0 * lowPos[ i0 * 3 ] + w1 * lowPos[ i1 * 3 ] + w2 * lowPos[ i2 * 3 ];
				const wy = w0 * lowPos[ i0 * 3 + 1 ] + w1 * lowPos[ i1 * 3 + 1 ] + w2 * lowPos[ i2 * 3 + 1 ];
				const wz = w0 * lowPos[ i0 * 3 + 2 ] + w1 * lowPos[ i1 * 3 + 2 ] + w2 * lowPos[ i2 * 3 + 2 ];
				const [ nx, ny, nz ] = _normalize3(
					w0 * lowNorm[ i0 * 3 ] + w1 * lowNorm[ i1 * 3 ] + w2 * lowNorm[ i2 * 3 ],
					w0 * lowNorm[ i0 * 3 + 1 ] + w1 * lowNorm[ i1 * 3 + 1 ] + w2 * lowNorm[ i2 * 3 + 1 ],
					w0 * lowNorm[ i0 * 3 + 2 ] + w1 * lowNorm[ i1 * 3 + 2 ] + w2 * lowNorm[ i2 * 3 + 2 ]
				);
				const [ tx, ty, tz, bx, by, bz ] = _computeTriTangent( e1x, e1y, e1z, e2x, e2y, e2z, du1, dv1, du2, dv2, nx, ny, nz );

				const hit = hiBvh.intersectClosest( wx + nx * cage, wy + ny * cage, wz + nz * cage, - nx, - ny, - nz, 1e-6, maxD )
					|| hiBvh.intersectClosest( wx - nx * cage * 0.25, wy - ny * cage * 0.25, wz - nz * cage * 0.25, nx, ny, nz, 1e-6, maxD );

				if ( hit ) {

					hits ++;
					const tnx = hit.nx * tx + hit.ny * ty + hit.nz * tz;
					const tny = hit.nx * bx + hit.ny * by + hit.nz * bz;
					const tnz = Math.max( 0.05, hit.nx * nx + hit.ny * ny + hit.nz * nz );
					const [ fnx, fny, fnz ] = _normalize3( tnx, tny, tnz );
					const o = pIdx * 4;
					normalRGBA[ o ] = _floatToU8( fnx * 0.5 + 0.5 );
					normalRGBA[ o + 1 ] = _floatToU8( fny * 0.5 + 0.5 );
					normalRGBA[ o + 2 ] = _floatToU8( fnz * 0.5 + 0.5 );
					normalRGBA[ o + 3 ] = 255;

				}

			}

		}

	}

	const dilate = Math.min( 32, Math.max( 0, dilationPx | 0 ) );
	if ( dilate > 0 && hits > 0 ) _dilateRGBA( normalRGBA, mask, width, height, dilate );

	return { normalRGBA, hits };

}

/**
 * Computes a random number from 0 to 1 for a point of a lattice.
 *
 * @private
 * @param {number} x - Integer x.
 * @param {number} y - Integer y.
 * @param {number} seed - The seed.
 * @return {number} The number.
 */
function _knot( x, y, seed ) {

	return _hashU32( ( Math.imul( x, 374761393 ) ^ Math.imul( y, 668265263 ) ^ Math.imul( seed, 1442695041 ) ) >>> 0 );

}

/**
 * Prepares noise that repeats at the edges of a map, to be computed one row after the other. Each octave has half the
 * size and weight of the one before.
 *
 * @private
 * @param {number} width - Width of the map.
 * @param {number} height - Height of the map.
 * @param {number} period - Points of the coarsest lattice along each side.
 * @param {number} count - Number of octaves.
 * @param {number} seed - The seed.
 * @return {Function} Takes a row of the map and gives a number from 0 to 1 for each pixel, in an array that is used again.
 */
function _createTileNoise( width, height, period, count, seed ) {

	const sums = new Float64Array( width );
	const octaves = Array.from( { length: count }, ( _, o ) => {

		const size = period << o, cells = new Uint16Array( width ), shares = new Float64Array( width );

		for ( let x = 0; x < width; x ++ ) {

			cells[ x ] = x * size / width;
			shares[ x ] = _ease( x * size % width / width );

		}

		return { size, cells, shares, seed: seed + Math.imul( o, 1013904223 ), part: ( 1 << count - 1 - o ) / ( ( 1 << count ) - 1 ), held: - 2, upper: new Float64Array( width ), lower: new Float64Array( width ) };

	} );

	return ( y ) => {

		sums.fill( 0 );

		for ( const octave of octaves ) {

			const { size, cells, shares, seed, part } = octave;
			const cell = Math.floor( y * size / height ), share = _ease( y * size % height / height );

			// The two rows of the lattice around, stretched to the width of the map, stay the same for many rows
			while ( octave.held < cell ) {

				octave.held = Math.max( octave.held + 1, cell - 1 );
				[ octave.upper, octave.lower ] = [ octave.lower, octave.upper ];

				for ( let x = 0; x < width; x ++ ) {

					const row = ( octave.held + 1 ) % size;
					const a = _knot( cells[ x ], row, seed ), b = _knot( ( cells[ x ] + 1 ) % size, row, seed );
					octave.lower[ x ] = a + ( b - a ) * shares[ x ];

				}

			}

			const { upper, lower } = octave;
			for ( let x = 0; x < width; x ++ ) sums[ x ] += ( upper[ x ] + ( lower[ x ] - upper[ x ] ) * share ) * part;

		}

		return sums;

	};

}

function _ease( t ) {

	return t * t * ( 3 - 2 * t );

}

function _joint( at, edge ) {

	return Math.min( 1, Math.min( at, 1 - at ) / edge );

}

function _wave( turns ) {

	return Math.sin( turns * _TAU ) * 0.5 + 0.5;

}

/**
 * Makes the maps of `generateSeamlessPBRTextureSet()` with the formulas of the kernel in `smp/tiles.smp`.
 *
 * @private
 * @param {number} width - Width of the maps.
 * @param {number} height - Height of the maps.
 * @param {number} presetId - The `id` of the preset.
 * @param {number} seed - The seed.
 * @param {number} scale - How often the largest features repeat, from 2 to 64.
 * @param {number} normalStrength - How deep the normals make the surface look.
 * @param {number} baseR - Red of the material, from 0 to 1.
 * @param {number} baseG - Its green.
 * @param {number} baseB - Its blue.
 * @return {{ albedoRGBA: Uint8Array, normalRGBA: Uint8Array, roughRGBA: Uint8Array, aoRGBA: Uint8Array }} The maps.
 */
function _jsGenerateSeamlessPBRMaps( width, height, presetId, seed, scale, normalStrength, baseR, baseG, baseB ) {

	const [ albedoRGBA, normalRGBA, roughRGBA, aoRGBA ] = Array.from( { length: 4 }, () => new Uint8Array( width * height * 4 ).fill( 255 ) );
	const heights = new Float32Array( width * height );
	const per = Math.min( 64, Math.max( 2, Math.round( scale ) ) );
	const noise = ( period, count, salt ) => _createTileNoise( width, height, period, count, seed + salt );

	const noiseA = presetId === 1 ? noise( per * 2, 4, 0 ) : presetId === 5 ? noise( per * 2, 3, 0 ) : noise( per, presetId === 2 || presetId === 3 ? 3 : 4, 0 );
	const noiseB = presetId === 1 || presetId === 5 ? noiseA : presetId === 2 ? noise( per * 2, 3, 9 ) : noise( per * 4, 1, presetId === 3 ? 19 : presetId === 4 ? 53 : 13 );

	for ( let y = 0, idx = 0; y < height; y ++ ) {

		const a = noiseA( y ), b = noiseB === noiseA ? a : noiseB( y );

		for ( let x = 0; x < width; x ++, idx ++ ) {

			const o = idx * 4;
			let hVal, roughVal, aoVal, tintMul;

			if ( presetId === 1 ) {

				// Every other row is moved by half a brick; the brick that is cut by the edge goes on at the other side
				const row = Math.floor( y * per * 2 / height ), at = 2 * x * per + row % 2 * width;
				const bm = Math.min( _joint( at % ( 2 * width ) / ( 2 * width ), 0.055 ), _joint( y * per * 2 % height / height, 0.085 ) );
				const variation = _knot( Math.floor( at / ( 2 * width ) ) % per, row, seed + 77 );
				hVal = bm * ( 0.68 + a[ x ] * 0.28 + variation * 0.08 );
				roughVal = 0.92 - bm * ( 0.18 + variation * 0.08 ) + a[ x ] * 0.06;
				aoVal = 0.42 + bm * 0.58;
				tintMul = 0.72 + bm * ( 0.18 + variation * 0.22 );

			} else if ( presetId === 2 ) {

				const planks = Math.max( 4, per ), plankF = x * planks % width / width;
				const seam = _joint( plankF, 0.035 );
				const pVar = _knot( Math.floor( x * planks / width ), 0, seed + 31 );
				const ring = _wave( 3 * ( plankF + pVar * 3.7 + a[ x ] * 0.14 ) ) * 0.55 + b[ x ] * 0.45;
				hVal = seam * ( 0.55 + ring * 0.45 );
				roughVal = 0.46 + ( 1 - ring ) * 0.26 + ( 1 - seam ) * 0.25;
				aoVal = 0.55 + seam * 0.45;
				tintMul = 0.78 + pVar * 0.22 + ring * 0.14;

			} else if ( presetId === 3 ) {

				const streak = a[ x ] * 0.35 + b[ x ] * 0.45 + _wave( y * per * 8 % height / height ) * 0.2;
				hVal = 0.4 + streak * 0.35;
				roughVal = 0.2 + streak * 0.22;
				aoVal = 0.88 + streak * 0.12;
				tintMul = 0.9 + streak * 0.16;

			} else if ( presetId === 4 ) {

				const pitMask = Math.min( 1, b[ x ] / 0.22 );
				hVal = a[ x ] * 0.72 + pitMask * 0.28;
				roughVal = 0.68 + ( 1 - hVal ) * 0.26;
				aoVal = 0.65 + pitMask * 0.25 + a[ x ] * 0.1;
				tintMul = 0.82 + a[ x ] * 0.24 - ( 1 - pitMask ) * 0.16;

			} else if ( presetId === 5 ) {

				const u = x * per * 4 / width, v = y * per * 4 / height;
				const over = ( Math.floor( u ) + Math.floor( v ) ) % 2 === 0;
				const weave = _wave( over ? u : v ) * 0.78 + _wave( over ? v : u ) * 0.22;
				hVal = weave * 0.82 + a[ x ] * 0.18;
				roughVal = 0.82 + ( 1 - weave ) * 0.15;
				aoVal = 0.58 + weave * 0.42;
				tintMul = 0.84 + weave * 0.2 + ( a[ x ] - 0.5 ) * 0.08;

			} else {

				hVal = a[ x ] * 0.78 + b[ x ] * 0.22;
				roughVal = 0.74 + ( 1 - hVal ) * 0.2;
				aoVal = 0.78 + hVal * 0.22;
				tintMul = 0.88 + a[ x ] * 0.18;

			}

			heights[ idx ] = hVal;
			albedoRGBA[ o ] = _floatToU8( baseR * tintMul );
			albedoRGBA[ o + 1 ] = _floatToU8( baseG * tintMul );
			albedoRGBA[ o + 2 ] = _floatToU8( baseB * tintMul );
			roughRGBA[ o ] = roughRGBA[ o + 1 ] = roughRGBA[ o + 2 ] = _floatToU8( roughVal );
			aoRGBA[ o ] = aoRGBA[ o + 1 ] = aoRGBA[ o + 2 ] = _floatToU8( aoVal );

		}

	}

	// The slope comes from the eight pixels around, on the other side of the map at the edges
	const strength = Math.max( 0, normalStrength );

	for ( let y = 0, o = 0; y < height; y ++ ) {

		const above = ( y + height - 1 ) % height * width, here = y * width, below = ( y + 1 ) % height * width;

		for ( let x = 0; x < width; x ++, o += 4 ) {

			const xm = x === 0 ? width - 1 : x - 1;
			const xp = x + 1 === width ? 0 : x + 1;

			const dx = ( heights[ above + xm ] + 2 * heights[ here + xm ] + heights[ below + xm ] - heights[ above + xp ] - 2 * heights[ here + xp ] - heights[ below + xp ] ) * strength;
			const dy = ( heights[ above + xm ] + 2 * heights[ above + x ] + heights[ above + xp ] - heights[ below + xm ] - 2 * heights[ below + x ] - heights[ below + xp ] ) * strength;
			const half = 0.5 / Math.sqrt( dx * dx + dy * dy + 1 );
			normalRGBA[ o ] = _floatToU8( dx * half + 0.5 );
			normalRGBA[ o + 1 ] = _floatToU8( dy * half + 0.5 );
			normalRGBA[ o + 2 ] = _floatToU8( half + 0.5 );

		}

	}

	return { albedoRGBA, normalRGBA, roughRGBA, aoRGBA };

}

function _makeDataTexture( rgba, width, height, isColor = false, repeat = false ) {

	const tex = new DataTexture( rgba, width, height, RGBAFormat, UnsignedByteType );
	tex.colorSpace = isColor ? SRGBColorSpace : NoColorSpace;
	tex.magFilter = LinearFilter;
	tex.minFilter = repeat ? LinearMipmapLinearFilter : LinearFilter;
	tex.generateMipmaps = repeat;
	if ( repeat ) {

		tex.wrapS = RepeatWrapping;
		tex.wrapT = RepeatWrapping;

	}

	tex.needsUpdate = true;
	return tex;

}

/**
 * Bakes raytraced 2D UV Ambient Occlusion (`aoMap`), Tangent-Space Bent Normals (`bentNormalMap`),
 * and optional Subsurface Scattering Thickness (`thicknessMap`) for a Three.js `BufferGeometry`.
 *
 * Uses the kernels in `smp/rays.smp` automatically when available, with a numerically
 * equivalent pure-JS fallback.
 *
 * @param {BufferGeometry} geometry - Input mesh geometry (auto-unwrapped with `generateCleanUVs` if `uv` is missing).
 * @param {Object} [options={}] - Baking configuration.
 * @param {number} [options.size=256] - Output texture width & height in pixels.
 * @param {number} [options.width] - Override texture width.
 * @param {number} [options.height] - Override texture height.
 * @param {number} [options.samples=24] - Hemisphere rays per covered UV texel (`4..128`).
 * @param {number} [options.maxDistance=1.0] - Maximum AO/thickness occlusion distance in world units.
 * @param {number} [options.bias=0.002] - Surface ray origin offset to prevent self-intersection.
 * @param {number} [options.dilation=4] - UV seam gutter dilation passes (`0..32`).
 * @param {boolean} [options.bakeThickness=true] - Whether to also bake inward SSS thickness map.
 * @param {boolean} [options.useWasm=true] - Allow Rust/WASM BVH acceleration.
 * @return {{
 *   aoMap: DataTexture,
 *   bentNormalMap: DataTexture,
 *   thicknessMap: ?DataTexture,
 *   buffers: { aoRGBA: Uint8Array, bentRGBA: Uint8Array, thickRGBA: ?Uint8Array },
 *   width: number,
 *   height: number,
 *   coveredTexels: number,
 *   coveragePercent: number,
 *   backend: ('wasm'|'js'),
 *   elapsedMs: number,
 *   dispose: Function
 * }} Baked UV maps and metrics.
 */
export function bakeMeshMaps( geometry, options = {} ) {

	const geo = ( geometry && geometry.isMesh ) ? geometry.geometry : geometry;

	if ( ! geo || ! geo.isBufferGeometry ) {

		throw new Error( 'bakeMeshMaps: BufferGeometry or Mesh is required.' );

	}

	const t0 = _nowMs();
	const opts = options || {};
	const width = Math.max( 8, Math.floor( opts.width !== undefined ? opts.width : ( opts.size !== undefined ? opts.size : 256 ) ) );
	const height = Math.max( 8, Math.floor( opts.height !== undefined ? opts.height : ( opts.size !== undefined ? opts.size : 256 ) ) );
	const samples = Math.min( 128, Math.max( 4, Math.floor( opts.samples !== undefined ? opts.samples : 24 ) ) );
	const maxDistance = opts.maxDistance !== undefined ? Math.max( 1e-3, opts.maxDistance ) : 1.0;
	const bias = opts.bias !== undefined ? Math.max( 1e-5, opts.bias ) : 0.002;
	const dilation = opts.dilation !== undefined
		? Math.min( 32, Math.max( 0, Math.floor( opts.dilation ) ) )
		: ( opts.dilationPx !== undefined ? Math.min( 32, Math.max( 0, Math.floor( opts.dilationPx ) ) ) : 4 );
	const bakeThickness = opts.bakeThickness !== undefined
		? Boolean( opts.bakeThickness )
		: ( opts.thickness !== undefined ? Boolean( opts.thickness ) : true );
	const allowWasm = opts.useWasm !== false;

	const { positions, normals, uvs, indices, clonedGeo } = _extractMeshArrays( geo, true );

	let res = null;
	let backend = 'js';

	if ( allowWasm && _wasmBridge && typeof _wasmBridge.bakeMeshAOBentThickness === 'function' ) {

		res = _wasmBridge.bakeMeshAOBentThickness(
			positions, normals, uvs, indices,
			width, height, samples, maxDistance, bias, dilation, bakeThickness
		);
		if ( res ) backend = 'wasm';

	}

	if ( ! res ) {

		res = _jsBakeMeshAOBentThickness(
			positions, normals, uvs, indices,
			width, height, samples, maxDistance, bias, dilation, bakeThickness
		);
		backend = 'js';

	}

	if ( clonedGeo ) clonedGeo.dispose();

	const aoMap = _makeDataTexture( res.aoRGBA, width, height, false, false );
	const bentNormalMap = _makeDataTexture( res.bentRGBA, width, height, false, false );
	const thicknessMap = res.thickRGBA ? _makeDataTexture( res.thickRGBA, width, height, false, false ) : null;

	return {
		aoMap,
		bentNormalMap,
		thicknessMap,
		buffers: {
			aoRGBA: res.aoRGBA,
			bentRGBA: res.bentRGBA,
			thickRGBA: res.thickRGBA
		},
		width,
		height,
		coveredTexels: res.covered,
		coveragePercent: ( res.covered / ( width * height ) ) * 100,
		backend,
		elapsedMs: _nowMs() - t0,
		applyToMaterial( material ) {

			if ( ! material ) return material;
			material.aoMap = aoMap;
			if ( thicknessMap && 'thicknessMap' in material ) material.thicknessMap = thicknessMap;
			material.needsUpdate = true;
			return material;

		},
		dispose() {

			aoMap.dispose();
			bentNormalMap.dispose();
			if ( thicknessMap ) thicknessMap.dispose();

		}
	};

}

/**
 * Bakes high-poly sculpted surface detail onto a low-poly UV-mapped mesh as a tangent-space
 * `normalMap` (`DataTexture`) using Rust/WASM BVH cage-offset raycasting + UV gutter dilation.
 *
 * @param {BufferGeometry} lowPolyGeometry - Target low-poly mesh (auto-unwrapped if missing `uv`).
 * @param {BufferGeometry} highPolyGeometry - Detailed source mesh (e.g. from `SDFSculptor` or `ModifierStack`).
 * @param {Object} [options={}] - Normal baking options.
 * @param {number} [options.size=256] - Texture width & height.
 * @param {number} [options.cageOffset=0.08] - Outward ray origin offset along low-poly normal.
 * @param {number} [options.maxRayDistance=0.35] - Maximum ray search distance.
 * @param {number} [options.dilation=4] - UV seam gutter dilation passes.
 * @param {boolean} [options.useWasm=true] - Allow Rust/WASM BVH acceleration.
 * @return {{
 *   normalMap: DataTexture,
 *   normalRGBA: Uint8Array,
 *   width: number,
 *   height: number,
 *   hitCount: number,
 *   backend: ('wasm'|'js'),
 *   elapsedMs: number,
 *   dispose: Function
 * }} Baked tangent-space normal map bundle.
 */
export function bakeHighToLowNormalMap( lowPolyGeometry, highPolyGeometry, options = {} ) {

	const lowGeo = ( lowPolyGeometry && lowPolyGeometry.isMesh ) ? lowPolyGeometry.geometry : lowPolyGeometry;
	const hiGeo = ( highPolyGeometry && highPolyGeometry.isMesh ) ? highPolyGeometry.geometry : highPolyGeometry;

	if ( ! lowGeo || ! lowGeo.isBufferGeometry ) {

		throw new Error( 'bakeHighToLowNormalMap: lowPolyGeometry (BufferGeometry or Mesh) is required.' );

	}

	if ( ! hiGeo || ! hiGeo.isBufferGeometry ) {

		throw new Error( 'bakeHighToLowNormalMap: highPolyGeometry (BufferGeometry or Mesh) is required.' );

	}

	const t0 = _nowMs();
	const opts = options || {};
	const width = Math.max( 8, Math.floor( opts.width !== undefined ? opts.width : ( opts.size !== undefined ? opts.size : 256 ) ) );
	const height = Math.max( 8, Math.floor( opts.height !== undefined ? opts.height : ( opts.size !== undefined ? opts.size : 256 ) ) );
	const cageOffset = opts.cageOffset !== undefined ? Math.max( 1e-4, opts.cageOffset ) : 0.08;
	const maxRayDistance = opts.maxRayDistance !== undefined ? Math.max( cageOffset * 2, opts.maxRayDistance ) : 0.35;
	const dilation = opts.dilation !== undefined
		? Math.min( 32, Math.max( 0, Math.floor( opts.dilation ) ) )
		: ( opts.dilationPx !== undefined ? Math.min( 32, Math.max( 0, Math.floor( opts.dilationPx ) ) ) : 4 );
	const allowWasm = opts.useWasm !== false;

	const low = _extractMeshArrays( lowGeo, true );
	const hi = _extractMeshArrays( hiGeo, false );

	let res = null;
	let backend = 'js';

	if ( allowWasm && _wasmBridge && typeof _wasmBridge.bakeHighToLowNormal === 'function' ) {

		res = _wasmBridge.bakeHighToLowNormal(
			low.positions, low.normals, low.uvs, low.indices,
			hi.positions, hi.normals, hi.indices,
			width, height, cageOffset, maxRayDistance, dilation
		);
		if ( res ) backend = 'wasm';

	}

	if ( ! res ) {

		res = _jsBakeHighToLowNormal(
			low.positions, low.normals, low.uvs, low.indices,
			hi.positions, hi.normals, hi.indices,
			width, height, cageOffset, maxRayDistance, dilation
		);
		backend = 'js';

	}

	if ( low.clonedGeo ) low.clonedGeo.dispose();
	if ( hi.clonedGeo ) hi.clonedGeo.dispose();

	const normalMap = _makeDataTexture( res.normalRGBA, width, height, false, false );

	return {
		normalMap,
		normalRGBA: res.normalRGBA,
		width,
		height,
		hitCount: res.hits,
		backend,
		elapsedMs: _nowMs() - t0,
		applyToMaterial( material ) {

			if ( ! material ) return material;
			material.normalMap = normalMap;
			material.needsUpdate = true;
			return material;

		},
		dispose() {

			normalMap.dispose();

		}
	};

}

/**
 * Generates a 100% tileable seamless 2D PBR texture set (`map`, `normalMap`, `roughnessMap`, `aoMap`)
 * compatible with WebGL, WebGPU, and `.glb` export, with a Schrimp kernel (`smp/tiles.smp`).
 *
 * @param {(string|Object)} [presetOrOptions='PLASTER'] - Key in {@link SEAMLESS_TEXTURE_PRESETS} or config object.
 * @param {Object} [overrides={}] - Optional overrides (`size`, `seed`, `scale`, `normalStrength`, `color`, `repeat`, `useWasm`).
 * @return {{
 *   map: DataTexture,
 *   normalMap: DataTexture,
 *   roughnessMap: DataTexture,
 *   aoMap: DataTexture,
 *   buffers: { albedoRGBA: Uint8Array, normalRGBA: Uint8Array, roughRGBA: Uint8Array, aoRGBA: Uint8Array },
 *   preset: string,
 *   width: number,
 *   height: number,
 *   backend: ('wasm'|'js'),
 *   elapsedMs: number,
 *   applyToMaterial: Function,
 *   dispose: Function
 * }} Seamless PBR texture bundle.
 */
export function generateSeamlessPBRTextureSet( presetOrOptions = 'PLASTER', overrides = {} ) {

	const t0 = _nowMs();
	const opts = typeof presetOrOptions === 'string'
		? Object.assign( { preset: presetOrOptions }, overrides || {} )
		: Object.assign( {}, presetOrOptions || {}, overrides || {} );

	const presetKey = String( opts.preset || 'PLASTER' ).trim().toUpperCase();
	const preset = SEAMLESS_TEXTURE_PRESETS[ presetKey ];

	if ( ! preset ) {

		throw new Error( `generateSeamlessPBRTextureSet: Unknown preset "${ presetKey }". Available: ${ Object.keys( SEAMLESS_TEXTURE_PRESETS ).join( ', ' ) }.` );

	}

	const width = Math.max( 8, Math.floor( opts.width !== undefined ? opts.width : ( opts.size !== undefined ? opts.size : 256 ) ) );
	const height = Math.max( 8, Math.floor( opts.height !== undefined ? opts.height : ( opts.size !== undefined ? opts.size : 256 ) ) );
	const seed = ( opts.seed !== undefined ? opts.seed : 42 ) >>> 0;
	const scale = opts.scale !== undefined ? Math.max( 1, opts.scale ) : preset.scale;
	const normalStrength = opts.normalStrength !== undefined ? Math.max( 0, opts.normalStrength ) : preset.normalStrength;
	const c = new Color( opts.color !== undefined ? opts.color : preset.color ).getRGB( {}, SRGBColorSpace ); // the bytes of `map` are sRGB
	const allowWasm = opts.useWasm !== false;

	let res = null;
	let backend = 'js';

	if ( allowWasm && _wasmBridge && typeof _wasmBridge.generateSeamlessPBRMaps === 'function' ) {

		res = _wasmBridge.generateSeamlessPBRMaps( width, height, preset.id, seed, scale, normalStrength, c.r, c.g, c.b );
		if ( res ) backend = 'wasm';

	}

	if ( ! res ) {

		res = _jsGenerateSeamlessPBRMaps( width, height, preset.id, seed, scale, normalStrength, c.r, c.g, c.b );
		backend = 'js';

	}

	const map = _makeDataTexture( res.albedoRGBA, width, height, true, true );
	const normalMap = _makeDataTexture( res.normalRGBA, width, height, false, true );
	const roughnessMap = _makeDataTexture( res.roughRGBA, width, height, false, true );
	const aoMap = _makeDataTexture( res.aoRGBA, width, height, false, true );

	if ( Array.isArray( opts.repeat ) && opts.repeat.length >= 2 ) {

		const rx = opts.repeat[ 0 ];
		const ry = opts.repeat[ 1 ];
		map.repeat.set( rx, ry );
		normalMap.repeat.set( rx, ry );
		roughnessMap.repeat.set( rx, ry );
		aoMap.repeat.set( rx, ry );

	}

	return {
		map,
		normalMap,
		roughnessMap,
		aoMap,
		buffers: res,
		preset: presetKey,
		width,
		height,
		backend,
		elapsedMs: _nowMs() - t0,
		applyToMaterial( material, applyOpts = {} ) {

			if ( ! material ) return material;

			if ( applyOpts && applyOpts.repeat !== undefined ) {

				const rep = applyOpts.repeat;
				const rx = Array.isArray( rep ) ? rep[ 0 ] : Number( rep );
				const ry = Array.isArray( rep ) ? rep[ 1 ] : rx;
				map.repeat.set( rx, ry );
				normalMap.repeat.set( rx, ry );
				roughnessMap.repeat.set( rx, ry );
				aoMap.repeat.set( rx, ry );

			}

			material.map = map;
			material.normalMap = normalMap;
			material.roughnessMap = roughnessMap;
			material.aoMap = aoMap;
			material.needsUpdate = true;
			return material;

		},
		dispose() {

			map.dispose();
			normalMap.dispose();
			roughnessMap.dispose();
			aoMap.dispose();

		}
	};

}
