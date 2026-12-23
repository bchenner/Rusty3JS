import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { Vector2 } from 'three';
import { SVGLoader } from '../../examples/jsm/loaders/SVGLoader.js';

function random( seed ) {

	return () => {

		seed = ( Math.imul( seed, 1664525 ) + 1013904223 ) | 0;
		return ( seed >>> 0 ) / 4294967296;

	};

}

const next = random( 11 );
const zigzag = ( count, size ) => Array.from( { length: count }, () => new Vector2( next() * size, next() * size ) );
const curve = ( count ) => Array.from( { length: count }, ( _, i ) => new Vector2( i, Math.sin( i / 3 ) * 9 ) );
const closed = ( points ) => [ ...points, points[ 0 ].clone() ];

const PATHS = {
	line: [ new Vector2( 0, 0 ), new Vector2( 5, 1 ) ],
	straight: [ new Vector2( 0, 0 ), new Vector2( 2, 0 ), new Vector2( 5, 0 ) ],
	dot: [ new Vector2( 3, 3 ), new Vector2( 3, 3 ) ],
	repeated: [ new Vector2( 0, 0 ), new Vector2( 4, 0 ), new Vector2( 4, 0 ), new Vector2( 4, 0.0001 ), new Vector2( 6, 3 ) ],
	curve: curve( 60 ),
	closedCurve: closed( curve( 40 ) ),
	square: closed( [ new Vector2( 0, 0 ), new Vector2( 9, 0 ), new Vector2( 9, 9 ), new Vector2( 0, 9 ) ] ),
	zigzag: zigzag( 80, 30 ),
	tight: closed( zigzag( 50, 2 ) )
};

// SHA-256 over position, normal and uv of all paths, recorded before the stroke builder wrote typed arrays.
const GOLDEN = {
	'miter butt': '7d10da18fd7ff5c76220fa035b3afcaf7cb3df895188ce47748ecd0bee91a712',
	'miter round': 'b7d0dd5e1b81ecf87938d5a37a10336824aabb99d69877401993e0f16392e0cc',
	'miter square': '81226b532e47d78fd7e6c496273a01b8f7dc3fa7ff0b6cc5dcfa8edacc23b633',
	'miter-clip butt': '70507364d001d05ede541eaf3f33a1b792dda3c55a37a270991b3c626ba0d878',
	'miter-clip round': '08317cc39600a667f85720d5e50e8d4224e04c33fe71320bf3d3aa19b0b8c248',
	'miter-clip square': '329c64fa0778d948eb5b98bb4b2896c9695068e2792c8e9985d974b1d09c01d5',
	'round butt': '60a343a8f378f994f6ef4fff1827d1b940012fffd14c31fe34bc02684119f125',
	'round round': 'b4ed49ef0abc6299839ec2a47fee423b0327dadf5857a1a36b17100c9899cabc',
	'round square': '5c955ce90f75a8cde73eadf98f89ab7bd07e27a752dbc14297b0927e0518f361',
	'bevel butt': 'cf0e43016ae23a3225a7b01c3ae1c2e9bc0e3fcb7ede6aae99996460787a1939',
	'bevel round': '5c67b9b2b008e69a337bae28e12454647ce2fb13e99ec4660aa2bb03404cc42f',
	'bevel square': '3cd3f22af9331f456a73a36f02d14663aaa8b0847e6d18b3bf946639e9aec7de'
};

function strokes( join, cap ) {

	const hash = createHash( 'sha256' );

	for ( const [ name, points ] of Object.entries( PATHS ) ) {

		for ( const width of [ 0.3, 2, 12 ] ) {

			for ( const divisions of [ undefined, 1, 5, 40 ] ) {

				const geometry = SVGLoader.pointsToStroke( points, SVGLoader.getStrokeStyle( width, '#000', join, cap ), divisions );
				hash.update( `${ name } ${ geometry === null ? 0 : geometry.attributes.position.count }` );
				if ( geometry === null ) continue;

				for ( const attribute of [ 'position', 'normal', 'uv' ] ) {

					const { array } = geometry.attributes[ attribute ];
					assert.ok( array instanceof Float32Array );
					hash.update( Buffer.from( array.buffer, array.byteOffset, array.byteLength ) );

				}

			}

		}

	}

	return hash.digest( 'hex' );

}

describe( 'SVGLoader.pointsToStroke', () => {

	for ( const join of [ 'miter', 'miter-clip', 'round', 'bevel' ] ) {

		for ( const cap of [ 'butt', 'round', 'square' ] ) {

			it( `builds the same ${ join } / ${ cap } strokes as before`, () => {

				assert.equal( strokes( join, cap ), GOLDEN[ `${ join } ${ cap }` ] );

			} );

		}

	}

} );
