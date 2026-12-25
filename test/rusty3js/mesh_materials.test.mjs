import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BoxGeometry, BufferAttribute, CylinderGeometry, ExtrudeGeometry, PlaneGeometry, Shape, SphereGeometry, Triangle, Vector2, Vector3 } from 'three';
import { ModifierStack, bevelMesh, displaceMesh, smoothMesh, solidifyMesh, subdivideMesh } from 'three/addons/scene/GeometryModifiers.js';
import { mirrorSymmetryMesh, repairMeshTopology } from 'three/addons/scene/TopologyTools.js';
import { setRustyWasmEnabled } from 'three/addons/wasm/RustyWasmCore.js';

const MODIFIERS = {
	loop: ( geometry ) => subdivideMesh( geometry, { levels: 2 } ),
	quads: ( geometry ) => subdivideMesh( geometry, { levels: 2, algorithm: 'catmull-clark' } ),
	welded: ( geometry ) => subdivideMesh( geometry, { levels: 0 } ),
	bevel: ( geometry ) => bevelMesh( geometry, { width: 0.05, segments: 3 } ),
	smooth: ( geometry ) => smoothMesh( geometry, { iterations: 2 } ),
	solidify: ( geometry ) => solidifyMesh( geometry, { thickness: 0.05 } ),
	displace: ( geometry ) => displaceMesh( geometry, { strength: 0.02 } ),
	repair: ( geometry ) => repairMeshTopology( geometry ).geometry,
	repairSmooth: ( geometry ) => repairMeshTopology( geometry, { smoothIterations: 2, creaseAngle: 180 } ).geometry,
	mirror: ( geometry ) => mirrorSymmetryMesh( geometry ),
	stack: ( geometry ) => new ModifierStack( geometry ).addBevel( { width: 0.05, segments: 1 } ).addSubdivide( { levels: 1 } ).evaluate()
};

const L = new Shape( [[ - 1, - 1 ], [ 1, - 1 ], [ 1, 0 ], [ 0, 0 ], [ 0, 1 ], [ - 1, 1 ]].map( ( [ x, y ] ) => new Vector2( x, y ) ) );

const SHAPES = {
	box: () => new BoxGeometry( 1, 1, 1, 2, 2, 2 ),
	cylinder: () => new CylinderGeometry( 0.5, 0.5, 1, 12, 2 ),
	letter: () => new ExtrudeGeometry( L, { depth: 0.5, bevelEnabled: false } ),
	halves: () => {

		// two materials next to each other in a plane
		const plane = new PlaneGeometry( 1, 1, 3, 3 );
		plane.addGroup( 0, 27, 1 );
		plane.addGroup( 27, 27, 4 );
		return plane;

	}
};

const COLORS = [[ 1, 0, 0 ], [ 0, 1, 0 ], [ 0, 0, 1 ], [ 1, 1, 0 ], [ 0, 1, 1 ], [ 1, 0, 1 ]];

// Gives every face the color and the second texture coordinate of its material
function paint( geometry ) {

	const { groups } = geometry;
	const flat = geometry.index ? geometry.toNonIndexed() : geometry;
	const count = flat.attributes.position.count;
	const color = new Float32Array( count * 3 );
	const uv1 = new Float32Array( count * 2 );
	flat.clearGroups();

	for ( const { start, count, materialIndex } of groups ) {

		flat.addGroup( start, count, materialIndex );

		for ( let i = start; i < start + count; i ++ ) {

			color.set( COLORS[ materialIndex ], i * 3 );
			uv1.set( [ materialIndex, - materialIndex ], i * 2 );

		}

	}

	return flat.setAttribute( 'color', new BufferAttribute( color, 3 ) ).setAttribute( 'uv1', new BufferAttribute( uv1, 2 ) );

}

function areas( geometry ) {

	const { position } = geometry.attributes;
	const triangle = new Triangle();
	const result = {};

	for ( const { start, count, materialIndex } of geometry.groups ) {

		for ( let i = start; i < start + count; i += 3 ) {

			const [ a, b, c ] = [ i, i + 1, i + 2 ].map( ( j ) => geometry.index ? geometry.index.getX( j ) : j );
			result[ materialIndex ] = ( result[ materialIndex ] || 0 ) + triangle.setFromAttributeAndIndices( position, a, b, c ).getArea();

		}

	}

	return result;

}

describe( 'Modifiers keep materials, vertex colors and texture coordinates', () => {

	afterEach( () => setRustyWasmEnabled( true ) );

	for ( const enabled of [ true, false ] ) {

		it( `on every face (${ enabled ? 'WASM' : 'JavaScript' })`, () => {

			setRustyWasmEnabled( enabled );

			for ( const [ shape, create ] of Object.entries( SHAPES ) ) for ( const [ modifier, modify ] of Object.entries( MODIFIERS ) ) {

				const label = `${ shape }, ${ modifier }`;
				const source = paint( create() );
				const before = areas( source );
				const result = modify( source );
				const { color, uv, uv1, normal, position } = result.attributes;
				const vertices = result.index ? result.index.array : Uint32Array.from( { length: position.count }, ( _, i ) => i );
				assert.ok( uv && uv1 && color && normal, label );
				assert.equal( result.groups.reduce( ( sum, group ) => sum + group.count, 0 ), vertices.length, label );

				for ( const { start, count, materialIndex } of result.groups ) {

					for ( let i = start; i < start + count; i ++ ) {

						const v = vertices[ i ];
						assert.deepEqual( [ color.getX( v ), color.getY( v ), color.getZ( v ) ].map( ( x ) => Math.round( x * 1e5 ) / 1e5 ), COLORS[ materialIndex ], label );
						assert.ok( Math.abs( uv1.getX( v ) - materialIndex ) < 1e-5 && Math.abs( uv1.getY( v ) + materialIndex ) < 1e-5, label );
						assert.ok( Math.abs( Math.hypot( normal.getX( v ), normal.getY( v ), normal.getZ( v ) ) - 1 ) < 1e-3, label );

					}

				}

				// The materials cover about as much of the surface as before
				const after = areas( result );
				const total = Object.values( after ).reduce( ( a, b ) => a + b ), totalBefore = Object.values( before ).reduce( ( a, b ) => a + b );
				if ( modifier !== 'mirror' ) assert.deepEqual( Object.keys( after ), Object.keys( before ), label );
				if ( modifier !== 'mirror' ) for ( const m in before ) assert.ok( Math.abs( after[ m ] / total - before[ m ] / totalBefore ) < 0.12, `${ label }, material ${ m }: ${ after[ m ] / total }, was ${ before[ m ] / totalBefore }` );

			}

		} );

	}

	it( 'and give the same with and without WASM', () => {

		for ( const [ shape, create ] of Object.entries( SHAPES ) ) for ( const [ modifier, modify ] of Object.entries( MODIFIERS ) ) {

			const both = [ true, false ].map( ( enabled ) => {

				setRustyWasmEnabled( enabled );
				const { attributes, groups, index } = modify( paint( create() ) );
				return { color: attributes.color.array, groups, index: index && index.array };

			} );
			assert.deepEqual( both[ 0 ], both[ 1 ], `${ shape }, ${ modifier }` );

		}

	} );

	it( 'and blend colors and texture coordinates between the vertices of a face', () => {

		for ( const enabled of [ true, false ] ) {

			setRustyWasmEnabled( enabled );
			const plane = new PlaneGeometry( 2, 2, 2, 2 );
			const { position } = plane.attributes;
			const color = Float32Array.from( { length: position.count * 3 }, ( _, i ) => [ position.getX( Math.floor( i / 3 ) ), position.getY( Math.floor( i / 3 ) ), 0.5 ][ i % 3 ] );
			plane.setAttribute( 'color', new BufferAttribute( color, 3 ) );

			for ( const modifier of [ 'loop', 'quads', 'solidify', 'mirror', 'repair' ] ) {

				// The texture coordinates of a plane say where a point was before it was smoothed
				const { color, uv } = MODIFIERS[ modifier ]( plane ).attributes;

				for ( let i = 0; i < uv.count; i ++ ) {

					assert.ok( Math.abs( color.getX( i ) - ( uv.getX( i ) * 2 - 1 ) ) < 1e-5 && Math.abs( color.getY( i ) - ( uv.getY( i ) * 2 - 1 ) ) < 1e-5, modifier );
					assert.equal( color.getZ( i ), 0.5 );

				}

			}

		}

	} );

	it( 'and do not smear the texture where it has a seam', () => {

		const widest = ( { attributes: { uv }, index } ) => Math.max( ...Array.from( index.array, ( _, i ) => i % 3 === 0 ? Math.max( ...[ 0, 1, 2 ].map( ( j ) => Math.abs( uv.getX( index.array[ i + j ] ) - uv.getX( index.array[ i + ( j + 1 ) % 3 ] ) ) ) ) : 0 ) );
		const sphere = new SphereGeometry( 1, 24, 16 ).rotateY( 0.1 );
		const box = new BoxGeometry( 1, 1, 1, 4, 4, 4 );
		assert.ok( widest( repairMeshTopology( sphere ).geometry ) < 0.07 );
		assert.ok( widest( mirrorSymmetryMesh( sphere ) ) < 0.07 );
		assert.ok( widest( repairMeshTopology( box ).geometry ) < 0.26 );
		assert.ok( widest( mirrorSymmetryMesh( box ) ) < 0.26 );

	} );

	it( 'and forced texture coordinates replace those of the mesh', () => {

		const { geometry } = repairMeshTopology( new BoxGeometry( 1, 1, 1 ), { generateUVs: 'box' } );
		assert.equal( geometry.attributes.uv.count, geometry.attributes.position.count );
		assert.equal( geometry.attributes.position.count, 24 );
		assert.equal( new Vector3().fromBufferAttribute( geometry.attributes.position, 0 ).length() > 0, true );

	} );

} );
