import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, it } from 'node:test';

import { BVHLoader } from '../../examples/jsm/loaders/BVHLoader.js';
import { setRustyWasmEnabled } from '../../examples/jsm/wasm/RustyWasmCore.js';

const small = `HIERARCHY
ROOT hip
{
  OFFSET 1 2 3
  CHANNELS 6 Yposition Xposition Zposition Zrotation Xrotation Yrotation
  JOINT knee
  {
    OFFSET 0 -4 0
    CHANNELS 1 Xrotation
    End Site
    {
      OFFSET 0 -1 0
    }
  }
}

MOTION
Frames: 3
Frame Time: 0.5
10 20 30 90 0 0 180

  1e1	-2 .5  0 90 0 0  99 extra
nan 0 0 0 0 0 45
`;

function digest( { skeleton, clip } ) {

	const hash = createHash( 'sha256' );

	for ( const { name, position, parent } of skeleton.bones ) hash.update( [ name, position.toArray(), parent ? parent.name : '' ].join() );

	for ( const { name, ValueTypeName, times, values } of clip.tracks ) {

		hash.update( [ name, ValueTypeName, times.constructor.name, values.constructor.name ].join() );
		hash.update( new Uint8Array( times.buffer, times.byteOffset, times.byteLength ) );
		hash.update( new Uint8Array( values.buffer, values.byteOffset, values.byteLength ) );

	}

	return hash.update( String( clip.duration ) ).digest( 'hex' );

}

describe( 'BVHLoader', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	it( 'reads files as before, with and without WASM', () => {

		const pirouette = readFileSync( new URL( '../../examples/models/bvh/pirouette.bvh', import.meta.url ), 'utf8' );

		for ( const enabled of [ true, false ] ) {

			setRustyWasmEnabled( enabled );
			assert.equal( digest( new BVHLoader().parse( pirouette ) ), 'c31cf0b7ebcfbbb66ddfbeb4d72fe9d1277472a379d72bcccd93a674059c1ca6' );
			assert.equal( digest( new BVHLoader().parse( small ) ), 'ab801a351593c90095d86d5a27efd115a5204f216ef17e6921db9b66cd474121' );

		}

	} );

	it( 'follows the channel order, adds the offset and skips blank lines and extra values', () => {

		const [ hipPosition, hipRotation, kneePosition, kneeRotation ] = new BVHLoader().parse( small ).clip.tracks;

		assert.deepEqual( Array.from( hipPosition.values ), [ 21, 12, 33, - 1, 12, 3.5, 1, NaN, 3 ] );
		assert.deepEqual( Array.from( hipRotation.values, ( v ) => Math.round( v * 1000 ) / 1000 + 0 ), [ 0, 0, 0.707, 0.707, 0.707, 0, 0, 0.707, 0, 0, 0, 1 ] );
		assert.deepEqual( Array.from( kneePosition.values ), [ 0, - 4, 0, 0, - 4, 0, 0, - 4, 0 ] );
		assert.deepEqual( Array.from( kneeRotation.values, ( v ) => Math.round( v * 1000 ) / 1000 + 0 ), [ 1, 0, 0, 0, 0, 0, 0, 1, 0.383, 0, 0, 0.924 ] );

		// the tracks must not share their times, because shift(), scale() and trim() change them in place
		hipPosition.shift( 1 );
		assert.deepEqual( Array.from( hipPosition.times ), [ 1, 1.5, 2 ] );
		assert.deepEqual( Array.from( hipRotation.times ), [ 0, 0.5, 1 ] );

	} );

	it( 'rejects frames with too few values', () => {

		assert.throws( () => new BVHLoader().parse( small.replace( '10 20 30 90 0 0 180', '10 20 30' ) ), /Too few values in frame 0/ );

	} );

} );
