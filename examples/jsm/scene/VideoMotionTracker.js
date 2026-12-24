/**
 * Pyramidal Lucas-Kanade Optical Flow & RANSAC Camera Motion Tracker for Rusty3JS v0.7.0.
 *
 * Tracks frame-to-frame camera pan, tilt, zoom, and roll on existing MP4 videos so 3D
 * environmental lyrics (`DiegeticLyric3D`) physically lock to walls, streets, and horizons
 * instead of floating flatly on screen — inspired by After Effects 3D Camera Tracker & Mocha AE.
 *
 * Accelerated via WASM (Schrimp, `rust/rusty3js-wasm/smp/tracker.smp`) with numerically equivalent
 * pure-JS fallback. 100% browser + Node compatible.
 *
 * @module VideoMotionTracker
 */

import {
	wasmExtractSubjectMatte,
	wasmTrackPoints
} from '../wasm/RustyWasmCore.js';

let _trackerWasmBridge = _trackFrameMotionWasm;

/**
 * Sets or clears the Rust/WASM bridge for optical-flow frame tracking (`null` forces pure JS).
 *
 * @param {?Function} bridge - Optional WASM tracker function.
 */
export function setTrackerWasmBridge( bridge ) {

	_trackerWasmBridge = typeof bridge === 'function' ? bridge : null;

}

/**
 * Returns the active optical-flow tracker WASM bridge, or `null` when using pure JS.
 *
 * @return {?Function} Active WASM bridge or `null`.
 */
export function getTrackerWasmBridge() {

	return _trackerWasmBridge;

}

function _sampleBilinear( img, w, h, x, y ) {

	const cx = x < 0 ? 0 : ( x > w - 1 ? w - 1 : x );
	const cy = y < 0 ? 0 : ( y > h - 1 ? h - 1 : y );
	const x0 = Math.floor( cx );
	const y0 = Math.floor( cy );
	const x1 = x0 + 1 < w ? x0 + 1 : w - 1;
	const y1 = y0 + 1 < h ? y0 + 1 : h - 1;
	const fx = cx - x0;
	const fy = cy - y0;
	const r0 = y0 * w;
	const r1 = y1 * w;
	const v00 = img[ r0 + x0 ];
	const v10 = img[ r0 + x1 ];
	const v01 = img[ r1 + x0 ];
	const v11 = img[ r1 + x1 ];
	const top = v00 + ( v10 - v00 ) * fx;
	const bot = v01 + ( v11 - v01 ) * fx;
	return top + ( bot - top ) * fy;

}

function _rgbaToGray( rgba, w, h ) {

	const n = w * h;
	const out = new Float32Array( n );
	const inv255 = 1.0 / 255.0;

	for ( let i = 0; i < n; i ++ ) {

		const o = i * 4;
		out[ i ] = ( 0.2126 * rgba[ o ] + 0.7152 * rgba[ o + 1 ] + 0.0722 * rgba[ o + 2 ] ) * inv255;

	}

	return out;

}

function _downsample2x( src, w, h ) {

	const nw = Math.max( 2, w >> 1 );
	const nh = Math.max( 2, h >> 1 );
	const dst = new Float32Array( nw * nh );

	for ( let y = 0; y < nh; y ++ ) {

		const sy0 = Math.min( h - 1, y * 2 );
		const sy1 = Math.min( h - 1, sy0 + 1 );
		const r0 = sy0 * w;
		const r1 = sy1 * w;
		const dr = y * nw;

		for ( let x = 0; x < nw; x ++ ) {

			const sx0 = Math.min( w - 1, x * 2 );
			const sx1 = Math.min( w - 1, sx0 + 1 );
			dst[ dr + x ] = ( src[ r0 + sx0 ] + src[ r0 + sx1 ] + src[ r1 + sx0 ] + src[ r1 + sx1 ] ) * 0.25;

		}

	}

	return { img: dst, w: nw, h: nh };

}

function _selectStratifiedCorners( gray, w, h, maxFeatures ) {

	const cols = 8;
	const rows = 6;
	const perCell = Math.min( 4, Math.max( 1, Math.floor( maxFeatures / ( cols * rows ) ) ) );
	const margin = 6;
	if ( w <= margin * 2 + 2 || h <= margin * 2 + 2 ) return [];

	const cellW = ( w - margin * 2 ) / cols;
	const cellH = ( h - margin * 2 ) / rows;
	const pts = [];

	for ( let cr = 0; cr < rows; cr ++ ) {

		const yLo = Math.max( margin, margin + Math.floor( cr * cellH ) );
		const yHi = Math.min( h - margin, margin + Math.floor( ( cr + 1 ) * cellH ) );

		for ( let cc = 0; cc < cols; cc ++ ) {

			const xLo = Math.max( margin, margin + Math.floor( cc * cellW ) );
			const xHi = Math.min( w - margin, margin + Math.floor( ( cc + 1 ) * cellW ) );
			const best = [];

			for ( let y = yLo; y < yHi; y += 2 ) {

				for ( let x = xLo; x < xHi; x += 2 ) {

					let sxx = 0;
					let syy = 0;
					let sxy = 0;

					for ( let dy = - 1; dy <= 1; dy ++ ) {

						const py = y + dy;
						const rm = ( py - 1 ) * w;
						const rc = py * w;
						const rp = ( py + 1 ) * w;

						for ( let dx = - 1; dx <= 1; dx ++ ) {

							const px = x + dx;
							const gx = ( gray[ rc + px + 1 ] - gray[ rc + px - 1 ] ) * 0.5;
							const gy = ( gray[ rp + px ] - gray[ rm + px ] ) * 0.5;
							sxx += gx * gx;
							syy += gy * gy;
							sxy += gx * gy;

						}

					}

					const tr = sxx + syy;
					const diff = sxx - syy;
					const minEig = 0.5 * ( tr - Math.sqrt( diff * diff + 4 * sxy * sxy ) );

					if ( minEig > 0.0004 ) {

						let tooClose = false;

						for ( let b = 0; b < best.length; b ++ ) {

							const ddx = best[ b ].x - x;
							const ddy = best[ b ].y - y;
							if ( ddx * ddx + ddy * ddy < 25 ) {

								tooClose = true;
								break;

							}

						}

						if ( ! tooClose ) {

							best.push( { score: minEig, x, y } );
							best.sort( ( a, b ) => b.score - a.score );
							if ( best.length > perCell ) best.pop();

						}

					}

				}

			}

			for ( let i = 0; i < best.length; i ++ ) {

				pts.push( [ best[ i ].x, best[ i ].y ] );
				if ( pts.length >= maxFeatures ) return pts;

			}

		}

	}

	return pts;

}

function _lkTrackLevel( prev, curr, w, h, px, py, initUx, initUy ) {

	const winR = 3;
	if ( px < 4 || py < 4 || px > w - 5 || py > h - 5 ) return null;

	const patchI = new Float32Array( 49 );
	const patchGx = new Float32Array( 49 );
	const patchGy = new Float32Array( 49 );
	let gxx = 0;
	let gyy = 0;
	let gxy = 0;
	let k = 0;

	for ( let dy = - winR; dy <= winR; dy ++ ) {

		const sy = py + dy;

		for ( let dx = - winR; dx <= winR; dx ++ ) {

			const sx = px + dx;
			const iv = _sampleBilinear( prev, w, h, sx, sy );
			const gx = ( _sampleBilinear( prev, w, h, sx + 1, sy ) - _sampleBilinear( prev, w, h, sx - 1, sy ) ) * 0.5;
			const gy = ( _sampleBilinear( prev, w, h, sx, sy + 1 ) - _sampleBilinear( prev, w, h, sx, sy - 1 ) ) * 0.5;
			patchI[ k ] = iv;
			patchGx[ k ] = gx;
			patchGy[ k ] = gy;
			gxx += gx * gx;
			gyy += gy * gy;
			gxy += gx * gy;
			k ++;

		}

	}

	const det = gxx * gyy - gxy * gxy;
	if ( Math.abs( det ) < 1e-7 ) return null;
	const invDet = 1.0 / det;

	let ux = initUx;
	let uy = initUy;

	for ( let iter = 0; iter < 5; iter ++ ) {

		const cx = px + ux;
		const cy = py + uy;
		if ( cx < 3 || cy < 3 || cx > w - 4 || cy > h - 4 ) return null;

		let bx = 0;
		let by = 0;
		let idx = 0;

		for ( let dy = - winR; dy <= winR; dy ++ ) {

			const ty = cy + dy;

			for ( let dx = - winR; dx <= winR; dx ++ ) {

				const dt = patchI[ idx ] - _sampleBilinear( curr, w, h, cx + dx, ty );
				bx += dt * patchGx[ idx ];
				by += dt * patchGy[ idx ];
				idx ++;

			}

		}

		const stepX = ( gyy * bx - gxy * by ) * invDet;
		const stepY = ( - gxy * bx + gxx * by ) * invDet;
		ux += stepX;
		uy += stepY;
		if ( stepX * stepX + stepY * stepY < 1e-4 ) break;

	}

	const cx = px + ux;
	const cy = py + uy;
	if ( cx < 3 || cy < 3 || cx > w - 4 || cy > h - 4 ) return null;

	let errSum = 0;
	let idx = 0;

	for ( let dy = - winR; dy <= winR; dy ++ ) {

		for ( let dx = - winR; dx <= winR; dx ++ ) {

			errSum += Math.abs( patchI[ idx ] - _sampleBilinear( curr, w, h, cx + dx, cy + dy ) );
			idx ++;

		}

	}

	if ( errSum / 49.0 > 0.18 ) return null;
	return [ ux, uy ];

}

function _trackFrameMotionWasm( prevRGBA, currRGBA, width, height, maxFeatures ) {

	const flows = wasmTrackPoints( prevRGBA, currRGBA, width, height, maxFeatures );
	return flows !== null ? _solveMotion( flows, width, height ) : null;

}

// Finds corners in the first frame and follows them to the second one: four numbers for each corner that is found
// again, where it was and how far it moved.
function _trackPoints( prevRGBA, currRGBA, width, height, maxFeatures ) {

	if ( width < 32 || height < 32 ) return [];

	const g0P = _rgbaToGray( prevRGBA, width, height );
	const g0C = _rgbaToGray( currRGBA, width, height );
	const l1P = _downsample2x( g0P, width, height );
	const l1C = _downsample2x( g0C, width, height );
	const l2P = _downsample2x( l1P.img, l1P.w, l1P.h );
	const l2C = _downsample2x( l1C.img, l1C.w, l1C.h );

	const corners = _selectStratifiedCorners( g0P, width, height, maxFeatures );
	const flows = [];
	if ( corners.length < 4 ) return flows;

	for ( let i = 0; i < corners.length; i ++ ) {

		const [ px, py ] = corners[ i ];
		let ux = 0;
		let uy = 0;

		if ( l2P.w >= 16 && l2P.h >= 16 ) {

			const r2 = _lkTrackLevel( l2P.img, l2C.img, l2P.w, l2P.h, px * 0.25, py * 0.25, 0, 0 );
			if ( r2 ) {

				ux = r2[ 0 ] * 2;
				uy = r2[ 1 ] * 2;

			}

		}

		const r1 = _lkTrackLevel( l1P.img, l1C.img, l1P.w, l1P.h, px * 0.5, py * 0.5, ux, uy );

		if ( r1 ) {

			ux = r1[ 0 ] * 2;
			uy = r1[ 1 ] * 2;

		}

		const r0 = _lkTrackLevel( g0P, g0C, width, height, px, py, ux, uy );

		if ( r0 ) flows.push( px, py, r0[ 0 ], r0[ 1 ] );

	}

	return flows;

}

// The movement of the camera that fits most of the flows (RANSAC with a fixed seed), then fitted to all of those.
function _solveMotion( flows, width, height ) {

	const neutral = { dx: 0, dy: 0, scale: 1, rot: 0, inliers: 0, tracked: 0, confidence: 0, meanFlowPx: 0 };
	const cx = width * 0.5;
	const cy = height * 0.5;
	const maxFlow = Math.max( width, height ) * 0.22;
	const matches = [];

	for ( let i = 0; i < flows.length; i += 4 ) {

		const x = flows[ i ], y = flows[ i + 1 ], ux = flows[ i + 2 ], uy = flows[ i + 3 ];
		if ( Math.hypot( ux, uy ) <= maxFlow ) matches.push( [ x - cx, y - cy, x + ux - cx, y + uy - cy ] );

	}

	const nM = matches.length;
	if ( nM < 3 ) return Object.assign( neutral, { tracked: nM } );

	let bestInliers = 0;
	let bestModel = [ 1, 0, 0, 0 ];
	const threshSq = 2.5 * 2.5;
	let seed = 0x9E3779B9 >>> 0;

	for ( let iter = 0; iter < 80; iter ++ ) {

		seed = ( Math.imul( seed, 1664525 ) + 1013904223 ) >>> 0;
		const i0 = seed % nM;
		seed = ( Math.imul( seed, 1664525 ) + 1013904223 ) >>> 0;
		const i1 = seed % nM;
		if ( i0 === i1 ) continue;

		const [ x0a, y0a, x1a, y1a ] = matches[ i0 ];
		const [ x0b, y0b, x1b, y1b ] = matches[ i1 ];
		const dx0 = x0b - x0a;
		const dy0 = y0b - y0a;
		const len0Sq = dx0 * dx0 + dy0 * dy0;
		if ( len0Sq < 64 ) continue;
		const dx1 = x1b - x1a;
		const dy1 = y1b - y1a;

		const a = ( dx0 * dx1 + dy0 * dy1 ) / len0Sq;
		const b = ( dx0 * dy1 - dy0 * dx1 ) / len0Sq;
		const sc = Math.hypot( a, b );
		if ( sc < 0.82 || sc > 1.22 ) continue;
		const tx = x1a - ( a * x0a - b * y0a );
		const ty = y1a - ( b * x0a + a * y0a );

		let count = 0;

		for ( let m = 0; m < nM; m ++ ) {

			const [ mx0, my0, mx1, my1 ] = matches[ m ];
			const ex = ( a * mx0 - b * my0 + tx ) - mx1;
			const ey = ( b * mx0 + a * my0 + ty ) - my1;
			if ( ex * ex + ey * ey <= threshSq ) count ++;

		}

		if ( count > bestInliers ) {

			bestInliers = count;
			bestModel = [ a, b, tx, ty ];

		}

	}

	if ( bestInliers < 3 ) return Object.assign( neutral, { tracked: nM } );

	const [ ba, bb, btx, bty ] = bestModel;
	let sx0 = 0;
	let sy0 = 0;
	let sx1 = 0;
	let sy1 = 0;
	let flowSum = 0;
	const inliers = [];

	for ( let m = 0; m < nM; m ++ ) {

		const [ mx0, my0, mx1, my1 ] = matches[ m ];
		const ex = ( ba * mx0 - bb * my0 + btx ) - mx1;
		const ey = ( bb * mx0 + ba * my0 + bty ) - my1;

		if ( ex * ex + ey * ey <= threshSq ) {

			sx0 += mx0;
			sy0 += my0;
			sx1 += mx1;
			sy1 += my1;
			flowSum += Math.hypot( mx1 - mx0, my1 - my0 );
			inliers.push( matches[ m ] );

		}

	}

	const k = inliers.length;
	const mx0 = sx0 / k;
	const my0 = sy0 / k;
	const mx1 = sx1 / k;
	const my1 = sy1 / k;
	let numA = 0;
	let numB = 0;
	let den = 0;

	for ( let i = 0; i < k; i ++ ) {

		const u0 = inliers[ i ][ 0 ] - mx0;
		const v0 = inliers[ i ][ 1 ] - my0;
		const u1 = inliers[ i ][ 2 ] - mx1;
		const v1 = inliers[ i ][ 3 ] - my1;
		numA += u0 * u1 + v0 * v1;
		numB += u0 * v1 - v0 * u1;
		den += u0 * u0 + v0 * v0;

	}

	const fa = den > 1e-6 ? numA / den : 1.0;
	const fb = den > 1e-6 ? numB / den : 0.0;
	const ftx = mx1 - ( fa * mx0 - fb * my0 );
	const fty = my1 - ( fb * mx0 + fa * my0 );
	const scale = Math.min( 1.18, Math.max( 0.85, Math.hypot( fa, fb ) ) );
	const rot = Math.atan2( fb, fa );

	return {
		dx: ftx / width,
		dy: fty / height,
		scale,
		rot,
		inliers: k,
		tracked: nM,
		confidence: Math.min( 1, Math.max( 0, k / nM ) ),
		meanFlowPx: flowSum / k
	};

}

/**
 * Estimates normalized 2D camera motion `(dx, dy, scale, rot)` between two consecutive RGBA frames
 * via Pyramidal Lucas-Kanade optical flow + RANSAC similarity fitting (Rust/WASM accelerated!).
 *
 * @param {Uint8Array|Uint8ClampedArray} prevRGBA - Previous frame RGBA pixels.
 * @param {Uint8Array|Uint8ClampedArray} currRGBA - Current frame RGBA pixels.
 * @param {number} width - Frame width in pixels.
 * @param {number} height - Frame height in pixels.
 * @param {Object} [options={}] - `{ maxFeatures = 96, useWasm = true }`.
 * @return {{
 *   dx: number,
 *   dy: number,
 *   scale: number,
 *   rot: number,
 *   inliers: number,
 *   tracked: number,
 *   confidence: number,
 *   meanFlowPx: number,
 *   backend: ('wasm'|'js')
 * }} Estimated inter-frame camera motion delta.
 */
export function trackFrameMotion( prevRGBA, currRGBA, width, height, options = {} ) {

	const maxFeatures = Math.max( 16, Math.min( 192, Math.floor( ( options && options.maxFeatures ) || 96 ) ) );
	const allowWasm = options.useWasm !== false;

	if ( allowWasm && _trackerWasmBridge ) {

		const wRes = _trackerWasmBridge( prevRGBA, currRGBA, width, height, maxFeatures );

		if ( wRes ) {

			return Object.assign( { backend: 'wasm' }, wRes );

		}

	}

	return Object.assign( { backend: 'js' }, _solveMotion( _trackPoints( prevRGBA, currRGBA, width, height, maxFeatures ), width, height ) );

}

function _rgbToHex( rgb ) {

	const toH = ( v ) => Math.max( 0, Math.min( 255, Math.round( v * 255 ) ) ).toString( 16 ).padStart( 2, '0' );
	return `#${ toH( rgb[ 0 ] ) }${ toH( rgb[ 1 ] ) }${ toH( rgb[ 2 ] ) }`;

}

/**
 * Extracts a soft foreground subject silhouette matte (`0 = background`, `255 = foreground`)
 * from an RGBA frame (plus optional previous frame for motion saliency) so "Giant Text Behind Subject"
 * (Khantrast AMV / After Effects Roto Brush style) works automatically!
 *
 * @param {Uint8Array|Uint8ClampedArray} currRGBA - Current RGBA frame.
 * @param {?Uint8Array|Uint8ClampedArray} [prevRGBA=null] - Optional previous RGBA frame.
 * @param {number} width - Frame width.
 * @param {number} height - Frame height.
 * @param {Object} [options={}] - `{ sensitivity = 1.0, useWasm = true }`.
 * @return {{ matteRGBA: Uint8Array, foregroundPixels: number, width: number, height: number, backend: ('wasm'|'js') }} Soft matte result.
 */
export function extractSubjectMatte( currRGBA, prevRGBA, width, height, options = {} ) {

	const sens = options.sensitivity !== undefined ? Number( options.sensitivity ) : 1.0;

	if ( options.useWasm !== false ) {

		const wRes = wasmExtractSubjectMatte( currRGBA, prevRGBA || null, width, height, sens );

		if ( wRes ) {

			return {
				matteRGBA: wRes.matteRGBA,
				foregroundPixels: wRes.foregroundPixels,
				foregroundCoverage: wRes.foregroundPixels / Math.max( 1, width * height ),
				width,
				height,
				backend: 'wasm'
			};

		}

	}

	// Exact pure-JS fallback
	const n = width * height;
	const out = new Uint8Array( n * 4 );
	if ( width < 8 || height < 8 ) return { matteRGBA: out, foregroundPixels: 0, foregroundCoverage: 0, width, height, backend: 'js' };

	const borderX = Math.max( 2, Math.floor( width / 10 ) );
	const borderY = Math.max( 2, Math.floor( height / 10 ) );
	let sumR = 0;
	let sumG = 0;
	let sumB = 0;
	let sqR = 0;
	let sqG = 0;
	let sqB = 0;
	let bCnt = 0;

	for ( let y = 0; y < height; y ++ ) {

		const isTop = y < borderY;
		const row = y * width;

		for ( let x = 0; x < width; x ++ ) {

			if ( isTop || x < borderX || x >= width - borderX ) {

				const o = ( row + x ) * 4;
				const r = currRGBA[ o ] / 255;
				const g = currRGBA[ o + 1 ] / 255;
				const b = currRGBA[ o + 2 ] / 255;
				sumR += r;
				sumG += g;
				sumB += b;
				sqR += r * r;
				sqG += g * g;
				sqB += b * b;
				bCnt ++;

			}

		}

	}

	const invB = 1 / Math.max( 1, bCnt );
	const meanR = sumR * invB;
	const meanG = sumG * invB;
	const meanB = sumB * invB;
	const stdR = Math.sqrt( Math.max( 0.012, sqR * invB - meanR * meanR ) );
	const stdG = Math.sqrt( Math.max( 0.012, sqG * invB - meanG * meanG ) );
	const stdB = Math.sqrt( Math.max( 0.012, sqB * invB - meanB * meanB ) );

	const s = Math.max( 0.4, Math.min( 2.5, sens ) );
	const hasPrev = Boolean( prevRGBA && prevRGBA.length >= n * 4 );
	const rawMask = new Float32Array( n );

	for ( let y = 0; y < height; y ++ ) {

		const dy = ( y / height - 0.56 ) * 1.45;
		const row = y * width;

		for ( let x = 0; x < width; x ++ ) {

			const dx = ( x / width - 0.50 ) * 1.95;
			const spatial = Math.exp( - ( dx * dx + dy * dy ) * 1.35 );
			const o = ( row + x ) * 4;
			const r = currRGBA[ o ] / 255;
			const g = currRGBA[ o + 1 ] / 255;
			const b = currRGBA[ o + 2 ] / 255;
			const dr = ( r - meanR ) / stdR;
			const dg = ( g - meanG ) / stdG;
			const db = ( b - meanB ) / stdB;
			const cDist = Math.sqrt( ( dr * dr + dg * dg + db * db ) * 0.3333 );
			const cScore = Math.max( 0, Math.min( 1, ( cDist - 0.55 ) / 1.45 ) );
			let mScore = 0;

			if ( hasPrev ) {

				mScore = Math.max( 0, Math.min( 1, (
					Math.abs( r - prevRGBA[ o ] / 255 ) +
					Math.abs( g - prevRGBA[ o + 1 ] / 255 ) +
					Math.abs( b - prevRGBA[ o + 2 ] / 255 )
				) * 2.4 ) );

			}

			const comb = ( cScore * 0.72 + mScore * 0.35 ) * ( 0.28 + 0.92 * spatial ) * s;
			const soft = Math.max( 0, Math.min( 1, ( comb - 0.32 ) / 0.34 ) );
			rawMask[ row + x ] = soft * soft * ( 3 - 2 * soft );

		}

	}

	// Directional interior silhouette closure (fills skin/shirt holes enclosed by hair/shoulders)
	const maxSpan = Math.max( 8, Math.floor( width * 34 / 100 ) );
	const distLeft = new Int32Array( n );
	const distRight = new Int32Array( n );
	const hasTop = new Uint8Array( n );

	for ( let y = 0; y < height; y ++ ) {

		const row = y * width;
		let d = maxSpan + 1;

		for ( let x = 0; x < width; x ++ ) {

			if ( rawMask[ row + x ] >= 0.55 ) d = 0;
			else if ( d <= maxSpan ) d ++;
			distLeft[ row + x ] = d;

		}

		d = maxSpan + 1;

		for ( let x = width - 1; x >= 0; x -- ) {

			if ( rawMask[ row + x ] >= 0.55 ) d = 0;
			else if ( d <= maxSpan ) d ++;
			distRight[ row + x ] = d;

		}

	}

	for ( let x = 0; x < width; x ++ ) {

		let seen = 0;

		for ( let y = 0; y < height; y ++ ) {

			const idx = y * width + x;
			if ( rawMask[ idx ] >= 0.55 ) seen = 1;
			hasTop[ idx ] = seen;

		}

	}

	for ( let idx = 0; idx < n; idx ++ ) {

		if ( rawMask[ idx ] < 0.98 && hasTop[ idx ] && distLeft[ idx ] + distRight[ idx ] <= maxSpan ) {

			rawMask[ idx ] = 1.0;

		}

	}

	let fgCount = 0;

	for ( let y = 0; y < height; y ++ ) {

		const y0 = Math.max( 0, y - 1 );
		const y2 = Math.min( height - 1, y + 1 );

		for ( let x = 0; x < width; x ++ ) {

			const x0 = Math.max( 0, x - 1 );
			const x2 = Math.min( width - 1, x + 1 );
			const acc = rawMask[ y0 * width + x0 ] + rawMask[ y0 * width + x ] + rawMask[ y0 * width + x2 ] +
				rawMask[ y * width + x0 ] + rawMask[ y * width + x ] * 2 + rawMask[ y * width + x2 ] +
				rawMask[ y2 * width + x0 ] + rawMask[ y2 * width + x ] + rawMask[ y2 * width + x2 ];
			const byte = Math.max( 0, Math.min( 255, Math.round( acc * 0.1 * 255 ) ) );
			if ( byte >= 128 ) fgCount ++;
			const o = ( y * width + x ) * 4;
			out[ o ] = byte;
			out[ o + 1 ] = byte;
			out[ o + 2 ] = byte;
			out[ o + 3 ] = 255;

		}

	}

	return { matteRGBA: out, foregroundPixels: fgCount, foregroundCoverage: fgCount / Math.max( 1, n ), width, height, backend: 'js' };

}

/**
 * Extracts a 4-color art-directed palette from a video frame so lyrics, borders, pills, and glow
 * automatically match the footage's real color grading (e.g., Khantrast warm amber/orange on golden
 * anime, electric cyan/crimson on neon streets).
 *
 * @param {Uint8Array|Uint8ClampedArray} rgba - Input RGBA frame buffer.
 * @param {number} width - Frame width.
 * @param {number} height - Frame height.
 * @return {{
 *   dominant: [number, number, number],
 *   primaryAccent: [number, number, number],
 *   secondaryAccent: [number, number, number],
 *   ink: [number, number, number],
 *   dominantHex: string,
 *   primaryAccentHex: string,
 *   secondaryAccentHex: string,
 *   inkHex: string,
 *   meanLuma: number,
 *   backend: 'js'
 * }} Harmonized scene color palette.
 */
export function extractScenePalette( rgba, width, height ) {

	const n = width * height;
	const binCount = new Uint32Array( 64 );
	const binR = new Float64Array( 64 );
	const binG = new Float64Array( 64 );
	const binB = new Float64Array( 64 );
	const stride = Math.max( 1, Math.floor( n / 16384 ) );
	let lumaSum = 0;
	let sCnt = 0;

	for ( let i = 0; i < n; i += stride ) {

		const o = i * 4;
		const r = rgba[ o ] / 255;
		const g = rgba[ o + 1 ] / 255;
		const b = rgba[ o + 2 ] / 255;
		lumaSum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
		sCnt ++;
		const bi = ( Math.min( 3, Math.floor( r * 3.999 ) ) << 4 ) |
			( Math.min( 3, Math.floor( g * 3.999 ) ) << 2 ) |
			Math.min( 3, Math.floor( b * 3.999 ) );
		binCount[ bi ] ++;
		binR[ bi ] += r;
		binG[ bi ] += g;
		binB[ bi ] += b;

	}

	const meanLuma = lumaSum / Math.max( 1, sCnt );
	let domIdx = 0;
	let domCnt = 0;

	for ( let b = 0; b < 64; b ++ ) {

		if ( binCount[ b ] > domCnt ) {

			domCnt = binCount[ b ];
			domIdx = b;

		}

	}

	const dominant = domCnt > 0
		? [ binR[ domIdx ] / domCnt, binG[ domIdx ] / domCnt, binB[ domIdx ] / domCnt ]
		: [ 0.12, 0.14, 0.20 ];

	let bestAcc = domIdx;
	let bestScore = - 1;

	for ( let b = 0; b < 64; b ++ ) {

		const c = binCount[ b ];
		if ( c < 4 ) continue;
		const r = binR[ b ] / c;
		const g = binG[ b ] / c;
		const bl = binB[ b ] / c;
		const mx = Math.max( r, g, bl );
		const mn = Math.min( r, g, bl );
		const sat = mx > 1e-4 ? ( mx - mn ) / mx : 0;
		const lum = 0.2126 * r + 0.7152 * g + 0.0722 * bl;
		const sc = ( sat * sat + 0.08 ) * ( 1 - Math.min( 0.5, Math.abs( lum - 0.55 ) ) ) * Math.sqrt( c );

		if ( sc > bestScore ) {

			bestScore = sc;
			bestAcc = b;

		}

	}

	const boostRGB = ( r, g, bl, cap, satGain = 1.0 ) => {

		const lum = 0.2126 * r + 0.7152 * g + 0.0722 * bl;
		const sr = Math.max( 0, Math.min( 1, lum + ( r - lum ) * satGain ) );
		const sg = Math.max( 0, Math.min( 1, lum + ( g - lum ) * satGain ) );
		const sb = Math.max( 0, Math.min( 1, lum + ( bl - lum ) * satGain ) );
		const mx = Math.max( sr, sg, sb, 0.01 );
		const k = Math.min( cap, Math.max( 1.0, ( satGain > 1.0 ? 0.96 : 0.95 ) / mx ) );
		return [ Math.min( 1, sr * k ), Math.min( 1, sg * k ), Math.min( 1, sb * k ) ];

	};

	const primaryAccent = binCount[ bestAcc ] > 0
		? boostRGB( binR[ bestAcc ] / binCount[ bestAcc ], binG[ bestAcc ] / binCount[ bestAcc ], binB[ bestAcc ] / binCount[ bestAcc ], 1.45, 1.85 )
		: [ 1.0, 0.42, 0.12 ];

	let secIdx = bestAcc;
	let secScore = - 1;

	for ( let b = 0; b < 64; b ++ ) {

		const c = binCount[ b ];
		if ( c < 4 ) continue;
		const r = binR[ b ] / c;
		const g = binG[ b ] / c;
		const bl = binB[ b ] / c;
		const dist = Math.hypot( r - primaryAccent[ 0 ], g - primaryAccent[ 1 ], bl - primaryAccent[ 2 ] );
		const mx = Math.max( r, g, bl );
		const mn = Math.min( r, g, bl );
		const sat = mx > 1e-4 ? ( mx - mn ) / mx : 0;
		const sc = dist * ( sat + 0.15 ) * Math.pow( c, 0.35 );

		if ( sc > secScore ) {

			secScore = sc;
			secIdx = b;

		}

	}

	const secondaryAccent = ( binCount[ secIdx ] > 0 && secIdx !== bestAcc )
		? boostRGB( binR[ secIdx ] / binCount[ secIdx ], binG[ secIdx ] / binCount[ secIdx ], binB[ secIdx ] / binCount[ secIdx ], 1.40 )
		: [ Math.max( 0.2, 1 - primaryAccent[ 0 ] * 0.5 ), Math.max( 0.2, 0.85 - primaryAccent[ 1 ] * 0.25 ), Math.max( 0.2, 1 - primaryAccent[ 2 ] * 0.5 ) ];

	const ink = meanLuma > 0.62 ? [ 0.07, 0.08, 0.11 ] : [ 0.98, 0.97, 0.94 ];

	return {
		dominant,
		primaryAccent,
		secondaryAccent,
		ink,
		dominantHex: _rgbToHex( dominant ),
		primaryAccentHex: _rgbToHex( primaryAccent ),
		secondaryAccentHex: _rgbToHex( secondaryAccent ),
		inkHex: _rgbToHex( ink ),
		meanLuma,
		backend: 'js'
	};

}

/**
 * Deterministic per-frame tracked camera trajectory for anchoring 3D environmental lyrics
 * directly to the real world motion of an existing video clip.
 */
export class CameraMotionTrack {

	/**
	 * Constructs a `CameraMotionTrack` from precomputed frame samples.
	 *
	 * @param {Object} data - `{ fps, frames: [{ frame, dx, dy, scale, rot, cumX, cumY, cumScale, cumRot, confidence }], backend }`.
	 */
	constructor( data = {} ) {

		this.isCameraMotionTrack = true;
		this.fps = Math.max( 1, Number( data.fps ) || 30 );
		this.backend = String( data.backend || 'wasm' );
		this.frames = Array.isArray( data.frames ) ? data.frames.slice() : [];

	}

	/**
	 * Builds a smoothed cumulative `CameraMotionTrack` from an ordered array of per-frame motion deltas.
	 *
	 * @param {Array<{ dx: number, dy: number, scale: number, rot: number, confidence?: number }>} deltas - Frame-to-frame deltas (`delta[i]` = motion from frame `i-1` to `i`).
	 * @param {Object} [options={}] - `{ fps = 30, smoothing = 0.35, backend = 'wasm' }`.
	 * @return {CameraMotionTrack} Cumulative camera track.
	 */
	static fromDeltas( deltas, options = {} ) {

		const fps = Math.max( 1, Number( options.fps ) || 30 );
		const alpha = Math.min( 1, Math.max( 0.05, Number( options.smoothing !== undefined ? options.smoothing : 0.45 ) ) );
		const frames = [ {
			frame: 0,
			dx: 0,
			dy: 0,
			scale: 1,
			rot: 0,
			cumX: 0,
			cumY: 0,
			cumScale: 1,
			cumRot: 0,
			confidence: 1
		} ];

		let smDx = 0;
		let smDy = 0;
		let smLogS = 0;
		let smRot = 0;
		let cumX = 0;
		let cumY = 0;
		let cumLogS = 0;
		let cumRot = 0;

		for ( let i = 0; i < deltas.length; i ++ ) {

			const d = deltas[ i ] || {};
			const conf = d.confidence !== undefined ? Number( d.confidence ) : 1.0;
			const weight = conf >= 0.22 ? 1.0 : 0.0;
			const rawDx = ( Number( d.dx ) || 0 ) * weight;
			const rawDy = ( Number( d.dy ) || 0 ) * weight;
			const rawLogS = Math.log( Math.min( 1.15, Math.max( 0.87, Number( d.scale ) || 1.0 ) ) ) * weight;
			const rawRot = ( Number( d.rot ) || 0 ) * weight;

			smDx += ( rawDx - smDx ) * alpha;
			smDy += ( rawDy - smDy ) * alpha;
			smLogS += ( rawLogS - smLogS ) * alpha;
			smRot += ( rawRot - smRot ) * alpha;

			cumX += smDx;
			cumY += smDy;
			cumLogS += smLogS;
			cumRot += smRot;

			frames.push( {
				frame: i + 1,
				dx: smDx,
				dy: smDy,
				scale: Math.exp( smLogS ),
				rot: smRot,
				cumX,
				cumY,
				cumScale: Math.exp( cumLogS ),
				cumRot,
				confidence: conf
			} );

		}

		return new CameraMotionTrack( {
			fps,
			backend: options.backend || ( deltas[ 0 ] && deltas[ 0 ].backend ) || 'wasm',
			frames
		} );

	}

	/**
	 * Tracks a sequence of in-memory RGBA frame buffers into a `CameraMotionTrack`.
	 *
	 * @param {Array<Uint8Array|Uint8ClampedArray>} rgbaFrames - Ordered RGBA frame buffers.
	 * @param {number} width - Frame width in pixels.
	 * @param {number} height - Frame height in pixels.
	 * @param {Object} [options={}] - `{ fps = 30, maxFeatures = 96, smoothing = 0.45, useWasm = true }`.
	 * @return {CameraMotionTrack} Tracked camera trajectory.
	 */
	static fromFrameSequence( rgbaFrames, width, height, options = {} ) {

		const deltas = [];
		let backend = 'js';

		for ( let i = 1; i < rgbaFrames.length; i ++ ) {

			const d = trackFrameMotion( rgbaFrames[ i - 1 ], rgbaFrames[ i ], width, height, options );
			backend = d.backend;
			deltas.push( d );

		}

		return CameraMotionTrack.fromDeltas( deltas, Object.assign( {}, options, { backend } ) );

	}

	/**
	 * Rehydrates a `CameraMotionTrack` from serialized JSON.
	 *
	 * @param {string|Object} json - Serialized track JSON.
	 * @return {CameraMotionTrack} Rehydrated camera track.
	 */
	static fromJSON( json ) {

		const obj = typeof json === 'string' ? JSON.parse( json ) : ( json || {} );
		return new CameraMotionTrack( obj );

	}

	/**
	 * Computes deterministic relative world-locked camera transform `(offsetX, offsetY, scale, rot)`
	 * at `frameIndex` relative to an anchor frame (e.g., when a lyric cue first appeared on screen).
	 *
	 * @param {number} frameIndex - Current source clip frame index (may be fractional).
	 * @param {number} [anchorFrame=0] - Frame index where the environmental object was pinned.
	 * @param {Object} [options={}] - `{ maxOffset = 0.35, minScale = 0.65, maxScale = 1.65 }`.
	 * @return {{ offsetX: number, offsetY: number, scale: number, rot: number, confidence: number }} Relative camera transform.
	 */
	sampleRelative( frameIndex, anchorFrame = 0, options = {} ) {

		if ( this.frames.length === 0 ) {

			return { offsetX: 0, offsetY: 0, scale: 1, rot: 0, confidence: 0 };

		}

		const sampleAt = ( idx ) => {

			const clamped = Math.max( 0, Math.min( this.frames.length - 1, idx ) );
			const lo = Math.floor( clamped );
			const hi = Math.min( this.frames.length - 1, lo + 1 );
			const t = clamped - lo;
			const a = this.frames[ lo ];
			const b = this.frames[ hi ];
			return {
				cumX: a.cumX + ( b.cumX - a.cumX ) * t,
				cumY: a.cumY + ( b.cumY - a.cumY ) * t,
				cumScale: a.cumScale + ( b.cumScale - a.cumScale ) * t,
				cumRot: a.cumRot + ( b.cumRot - a.cumRot ) * t,
				confidence: a.confidence + ( b.confidence - a.confidence ) * t
			};

		};

		const cur = sampleAt( frameIndex );
		const anc = sampleAt( anchorFrame );
		const maxOff = options.maxOffset !== undefined ? options.maxOffset : 0.35;
		const minSc = options.minScale !== undefined ? options.minScale : 0.65;
		const maxSc = options.maxScale !== undefined ? options.maxScale : 1.65;

		const rawDx = cur.cumX - anc.cumX;
		const rawDy = cur.cumY - anc.cumY;
		const rawScale = cur.cumScale / Math.max( 1e-4, anc.cumScale );
		const rawRot = cur.cumRot - anc.cumRot;

		// Smooth soft-clamping via tanh so long tracks never drift completely off-camera
		const offsetX = Math.tanh( rawDx / maxOff ) * maxOff;
		const offsetY = Math.tanh( rawDy / maxOff ) * maxOff;
		const scale = Math.min( maxSc, Math.max( minSc, rawScale ) );
		const rot = Math.max( - 0.35, Math.min( 0.35, rawRot ) );

		return {
			offsetX,
			offsetY,
			scale,
			rot,
			confidence: cur.confidence
		};

	}

	/**
	 * Serializes the track into compact JSON for embedding inside a `MusicVideoRecipe`.
	 *
	 * @return {Object} JSON-safe camera track object.
	 */
	toJSON() {

		return {
			fps: this.fps,
			backend: this.backend,
			frames: this.frames.map( ( f ) => ( {
				frame: f.frame,
				dx: Math.round( f.dx * 100000 ) / 100000,
				dy: Math.round( f.dy * 100000 ) / 100000,
				scale: Math.round( f.scale * 100000 ) / 100000,
				rot: Math.round( f.rot * 100000 ) / 100000,
				cumX: Math.round( f.cumX * 100000 ) / 100000,
				cumY: Math.round( f.cumY * 100000 ) / 100000,
				cumScale: Math.round( f.cumScale * 100000 ) / 100000,
				cumRot: Math.round( f.cumRot * 100000 ) / 100000,
				confidence: Math.round( f.confidence * 1000 ) / 1000
			} ) )
		};

	}

}
