/**
 * Rusty3JS: pixels of BezierMask2D without a canvas, against the distance to every edge, and with a canvas.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

const { BezierMask2D } = await import( '../../examples/jsm/2d/BezierMask2D.js' );

/**
 * Density of a mask at a point from its distance to all edges.
 *
 * @param {BezierMask2D} mask - The mask, evaluated.
 * @param {number} px - Pixels from the left.
 * @param {number} py - Pixels from the top.
 * @return {number} Density from 0 to 1.
 */
function densityAt( mask, px, py ) {

	const points = mask.currentContour.map( ( p ) => [ p.x * mask.width, p.y * mask.height ] );
	let nearest = Infinity, inside = false;

	points.forEach( ( [ ax, ay ], i ) => {

		const [ bx, by ] = points[ ( i + 1 ) % points.length ], ex = bx - ax, ey = by - ay;
		if ( ( ay > py ) !== ( by > py ) && px < ax + ( py - ay ) * ex / ey ) inside = ! inside;
		const t = Math.max( 0, Math.min( 1, ( ( px - ax ) * ex + ( py - ay ) * ey ) / ( ex * ex + ey * ey || 1 ) ) );
		nearest = Math.min( nearest, Math.hypot( ax + t * ex - px, ay + t * ey - py ) );

	} );

	const d = ( inside ? - nearest : nearest ) - mask.expansion;

	if ( mask.feather === 0 ) {

		const u = Math.max( 0, Math.min( 1, d + 0.5 ) );
		return 1 - u * u * ( 3 - 2 * u );

	}

	// Half of the error function, from its slope
	const x = d / ( mask.feather * Math.SQRT2 ), steps = 400;
	let area = 0;
	for ( let i = 0; i < steps; i ++ ) area += Math.exp( - ( ( ( i + 0.5 ) / steps * x ) ** 2 ) ) * x / steps;
	return 0.5 - area / Math.sqrt( Math.PI );

}

test( 'BezierMask2D without a canvas: every pixel has the density of its distance to the outline', () => {

	const star = [[ 0.5, - 0.1 ], [ 0.6, 0.4 ], [ 1.1, 0.4 ], [ 0.7, 0.6 ], [ 0.8, 0.95 ], [ 0.5, 0.7 ], [ 0.2, 0.95 ], [ 0.3, 0.6 ], [ 0.05, 0.4 ], [ 0.4, 0.4 ]];

	for ( const options of [ {}, { feather: 4 }, { expansion: 6, feather: 2 }, { expansion: - 5 }, { invert: true, opacity: 0.6, feather: 3 } ] ) {

		const mask = new BezierMask2D( { width: 90, height: 70, useCanvas: false, knots: star, ...options } ).evaluate( 0 );

		for ( let y = 0; y < 70; y ++ ) {

			for ( let x = 0; x < 90; x ++ ) {

				const density = densityAt( mask, x + 0.5, y + 0.5 ), expected = ( options.invert ? 1 - density : density ) * mask.opacity * 255;
				const pixel = mask.maskRGBA.subarray( ( y * 90 + x ) * 4, ( y * 90 + x ) * 4 + 4 );
				assert.ok( Math.abs( pixel[ 0 ] - expected ) < 1, `${ JSON.stringify( options ) } ${ x } ${ y }: ${ pixel[ 0 ] } and ${ expected }` );
				assert.ok( pixel.every( ( v ) => v === pixel[ 0 ] ) );
				if ( Math.abs( density - 0.5 ) > 0.01 ) assert.equal( mask.pointInMask( ( x + 0.5 ) / 90, ( y + 0.5 ) / 70 ), density > 0.5 !== mask.invert );

			}

		}

	}

} );

test( 'BezierMask2D with a canvas: all channels get the density, turned round and with the opacity', () => {

	const drawn = Uint8ClampedArray.from( { length: 16 * 16 * 4 }, ( _, i ) => i % 4 === 3 ? i >> 2 : 255 );
	let shown = null;
	const context = new Proxy( { getImageData: () => ( { data: drawn.slice() } ), putImageData: ( image ) => ( shown = image.data ) }, { get: ( target, key ) => target[ key ] ?? ( () => {} ), set: () => true } );
	globalThis.document = { createElement: () => ( { getContext: () => context } ) };

	try {

		const mask = new BezierMask2D( { width: 16, height: 16, invert: true, opacity: 0.5, knots: [[ 0, 0 ], [ 1, 0 ], [ 1, 1 ]] } ).evaluate( 0 );
		const expected = Array.from( { length: 16 * 16 * 4 }, ( _, i ) => Math.round( ( 1 - ( i >> 2 ) / 255 ) * 0.5 * 255 ) );
		assert.deepEqual( Array.from( mask.maskRGBA ), expected );
		assert.deepEqual( Array.from( shown ), expected );

	} finally {

		delete globalThis.document;

	}

} );
