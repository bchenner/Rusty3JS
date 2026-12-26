import test from 'node:test';
import assert from 'node:assert/strict';
import { Box3, Matrix4, Vector3 } from 'three';
import { buildRoom } from '../../examples/jsm/scene/ArchitecturalKit.js';
import { buildFantasyProp } from '../../examples/jsm/scene/WorldKitLibrary.js';
import { buildProceduralCity } from '../../examples/jsm/scene/ProceduralCityGenerator.js';

// Faces of two parts in the same plane flicker when the camera moves

const boxOf = ( mesh ) => new Box3().setFromObject( mesh );

function partsOf( root ) {

	const parts = {};
	root.updateMatrixWorld( true );
	root.traverse( ( mesh ) => {

		if ( mesh.isMesh ) parts[ mesh.name ] = mesh;

	} );

	return parts;

}

test( 'mouldings stand out from the ends and the top of a wall', () => {

	const parts = partsOf( buildRoom( { width: 6, depth: 5, height: 3 } ) );
	const names = Object.keys( parts ).filter( ( name ) => name.endsWith( '_Crown' ) || name.endsWith( '_BaseboardTail' ) );
	assert.ok( names.length >= 6 );

	for ( const name of names ) {

		const wall = parts[ name.replace( /_(Crown|BaseboardTail)$/, '_Tail' ) ];
		const outer = boxOf( parts[ name ] );
		const inner = boxOf( wall );

		for ( const [ a, b ] of [[ outer.max.x, inner.max.x ], [ outer.max.z, inner.max.z ], [ inner.min.x, outer.min.x ], [ inner.min.z, outer.min.z ]] ) {

			assert.ok( Math.abs( a - b ) > 0.001, `${ name }: ${ a } and ${ b }` );

		}

		if ( name.endsWith( '_Crown' ) ) assert.ok( outer.max.y > inner.max.y + 0.001 );

	}

} );

test( 'neighbouring stones of an arch differ in depth', () => {

	const parts = partsOf( buildFantasyProp( 'STONE_ARCH' ) );
	const depths = Array.from( { length: 11 }, ( _, i ) => boxOf( parts[ `ArchVoussoir_${ i }` ] || parts.ArchKeystone ).max.z );
	for ( let i = 1; i < depths.length; i ++ ) assert.ok( Math.abs( depths[ i ] - depths[ i - 1 ] ) > 0.005 );

} );

test( 'lit windows are clearly before the glass', () => {

	let pairs = 0;

	for ( const style of [ 'DOWNTOWN_EXPLAINER', 'SOLARPUNK_PLAZA' ] ) {

		const parts = partsOf( buildProceduralCity( { style, seed: 3 } ).group );
		const matrix = new Matrix4();
		const boxes = ( mesh ) => Array.from( { length: mesh.count }, ( _, i ) => {

			mesh.getMatrixAt( i, matrix );
			return new Box3( new Vector3( - 0.5, 0, - 0.5 ), new Vector3( 0.5, 1, 0.5 ) ).applyMatrix4( matrix );

		} );

		const glass = boxes( parts.City_WindowGlass );

		for ( const lit of Object.keys( parts ).filter( ( name ) => name.startsWith( 'City_WindowLit_' ) ).flatMap( ( name ) => boxes( parts[ name ] ) ) ) {

			const pane = glass.find( ( box ) => box.clone().expandByVector( new Vector3( 0, 0, 0.1 ) ).intersectsBox( lit ) && box.max.x - box.min.x > lit.max.x - lit.min.x && box.max.z - box.min.z < 0.1 && lit.max.z - lit.min.z < 0.1 );
			if ( pane === undefined ) continue;
			pairs ++;
			assert.ok( Math.max( lit.max.z - pane.max.z, pane.min.z - lit.min.z ) > 0.02 );

		}

	}

	assert.ok( pairs > 10, `${ pairs } windows` );

} );
