import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, before, describe, it } from 'node:test';

import { BoxGeometry, BufferGeometry, Float32BufferAttribute, PlaneGeometry, SphereGeometry, TorusKnotGeometry } from 'three/webgpu';
import { createMeshlets, ready } from '../../examples/jsm/utils/MeshletGeometryUtils.js';
import { setRustyWasmEnabled } from '../../examples/jsm/wasm/RustyWasmCore.js';

function hash( { vertexArray, indexArray, chunkArray, lodOffsetValues, hierarchy, lodCount } ) {

	const sha = createHash( 'sha256' );
	for ( const array of [ vertexArray, indexArray, chunkArray ] ) sha.update( new Uint8Array( array.buffer ) );
	sha.update( JSON.stringify( lodOffsetValues ) );
	return `${ hierarchy } ${ lodCount } ${ sha.digest( 'hex' ).slice( 0, 16 ) }`;

}

// Separate cards, all of their outer edges are open
function createCards() {

	const positions = [], normals = [];

	for ( let i = 0; i < 300; i ++ ) {

		const card = new PlaneGeometry( 1, 1, 1, 1 ).rotateY( i ).translate( i % 17, i % 7, i % 13 ).toNonIndexed();
		positions.push( ...card.attributes.position.array );
		normals.push( ...card.attributes.normal.array );

	}

	const geometry = new BufferGeometry();
	geometry.setAttribute( 'position', new Float32BufferAttribute( positions, 3 ) );
	geometry.setAttribute( 'normal', new Float32BufferAttribute( normals, 3 ) );
	return geometry;

}

const cases = {
	'knot': () => new TorusKnotGeometry( 1, 0.3, 200, 24 ),
	'sphere, not indexed': () => new SphereGeometry( 1, 64, 48 ).toNonIndexed(),
	'box with seams': () => new BoxGeometry( 1, 1, 1, 24, 24, 24 ),
	'cards': createCards
};

const golden = {
	'knot': [ 'false 6 4957a387b618eb2b', 'true 6 83b90d5e2880eef8' ],
	'sphere, not indexed': [ 'false 6 3b200bec1d3c0b94', 'true 6 f8421c4ea65af681' ],
	'box with seams': [ 'false 6 dada25ec0be2aa61', 'true 6 943fe70c0259df1c' ],
	'cards': [ 'false 6 0024d87f4204e688', 'false 6 0024d87f4204e688' ]
};

describe( 'createMeshlets()', () => {

	before( () => ready );
	afterEach( () => setRustyWasmEnabled( true ) );

	for ( const [ name, create ] of Object.entries( cases ) ) {

		it( name, () => {

			for ( const hierarchy of [ false, true ] ) {

				for ( const wasm of [ true, false ] ) {

					setRustyWasmEnabled( wasm );
					assert.equal( hash( createMeshlets( create(), null, { hierarchy } ) ), golden[ name ][ hierarchy ? 1 : 0 ] );

				}

			}

		} );

	}

} );
