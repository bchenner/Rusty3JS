import test from 'node:test';
import assert from 'node:assert/strict';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';

const array = ( name, values ) => `${ name }: *${ values.length } {\na: ${ values.join( ',' ) }\n}`;
const IDENTITY = [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 ];

// A quad, a pentagon, a triangle and a face of two points. `weights` holds the weight of point 0 for each bone.
function createFBX( weights = [], morph = false ) {

	const objects = [ `	Geometry: 1, "Geometry::shape", "Mesh" {
		${ array( 'Vertices', [ 0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 2, 0, 0, 3, 1, 0, 2, 2, 0 ] ) }
		${ array( 'PolygonVertexIndex', [ 0, 1, 2, - 4, 1, 4, 5, 6, - 3, 0, 2, - 7, 3, - 7 ] ) }
		LayerElementUV: 0 {
			MappingInformationType: "ByPolygonVertex"
			ReferenceInformationType: "IndexToDirect"
			${ array( 'UV', [ 0, 0, 1, 0, 1, 1, 0, 1 ] ) }
			${ array( 'UVIndex', [ 0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0, 1 ] ) }
		}
		LayerElementMaterial: 0 {
			MappingInformationType: "ByPolygon"
			ReferenceInformationType: "IndexToDirect"
			${ array( 'Materials', [ 0, 1, 1, 0 ] ) }
		}
	}
	Model: 2, "Model::mesh", "Mesh" {
	}` ];
	const connections = [[ 2, 0 ], [ 1, 2 ]];

	if ( weights.length > 0 ) {

		objects.push( '	Deformer: 3, "Deformer::skin", "Skin" {\n	}' );
		connections.push( [ 3, 1 ] );

		weights.forEach( ( weight, i ) => {

			objects.push( `	Model: ${ 10 + i }, "Model::bone${ i }", "LimbNode" {
	}
	Deformer: ${ 100 + i }, "SubDeformer::cluster${ i }", "Cluster" {
		${ array( 'Indexes', [ 0 ] ) }
		${ array( 'Weights', [ weight ] ) }
		${ array( 'Transform', IDENTITY ) }
		${ array( 'TransformLink', IDENTITY ) }
	}` );
			connections.push( [ 10 + i, 0 ], [ 100 + i, 3 ], [ 10 + i, 100 + i ] );

		} );

	}

	if ( morph ) {

		objects.push( `	Geometry: 4, "Geometry::up", "Shape" {
		${ array( 'Indexes', [ 2, 5 ] ) }
		${ array( 'Vertices', [ 0, 0, 1, 0, 0, 2 ] ) }
	}
	Deformer: 5, "Deformer::morph", "BlendShape" {
	}
	Deformer: 6, "SubDeformer::up", "BlendShapeChannel" {
		DeformPercent: 0
		${ array( 'FullWeights', [ 100 ] ) }
	}` );
		connections.push( [ 5, 1 ], [ 6, 5 ], [ 4, 6 ] );

	}

	const text = `; FBX 7.4.0 project file
FBXHeaderExtension:  {
	FBXVersion: 7400
}
Objects:  {
${ objects.join( '\n' ) }
}
Connections:  {
${ connections.map( ( [ child, parent ] ) => `	C: "OO",${ child },${ parent }` ).join( '\n' ) }
}
`;

	// the parser needs one tab per level
	let depth = 0;

	return text.split( '\n' ).map( ( line ) => {

		line = line.trim();
		if ( line === '}' ) depth --;
		const indented = '\t'.repeat( depth ) + line;
		if ( line.endsWith( '{' ) ) depth ++;
		return indented;

	} ).join( '\n' );

}

function load( ...args ) {

	const warnings = [];
	const { warn } = console;
	console.warn = ( message ) => warnings.push( message );

	try {

		const group = new FBXLoader().parse( new TextEncoder().encode( createFBX( ...args ) ).buffer, '' );
		return { warnings, geometry: group.getObjectByName( 'mesh' ).geometry };

	} finally {

		console.warn = warn;

	}

}

// The expected values come from the original three.js loader.

test( 'faces of any size become triangles with the data of their corners', () => {

	const { geometry, warnings } = load();
	const { position, uv } = geometry.attributes;

	assert.deepEqual( Array.from( position.array ), [
		1, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 1, 0,
		2, 2, 0, 1, 1, 0, 1, 0, 0, 1, 0, 0, 2, 0, 0, 3, 1, 0, 3, 1, 0, 2, 2, 0, 1, 0, 0,
		0, 0, 0, 1, 1, 0, 2, 2, 0,
		0, 1, 0, 2, 2, 0, NaN, NaN, NaN
	] );
	assert.deepEqual( Array.from( uv.array ), [
		1, 1, 0, 1, 0, 0, 0, 0, 1, 0, 1, 1,
		0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 1, 1, 1, 1, 0, 1, 0, 0,
		1, 0, 1, 1, 0, 1,
		0, 0, 1, 0, NaN, NaN
	] );
	assert.deepEqual( geometry.groups, [
		{ start: 0, count: 6, materialIndex: 0 },
		{ start: 6, count: 12, materialIndex: 1 },
		{ start: 18, count: 3, materialIndex: 0 }
	] );
	assert.deepEqual( warnings, [] );

} );

test( 'a vertex keeps its four largest skinning weights', () => {

	const cases = [
		[[ 0.96, 0.01, 0.01, 0.01, 0.01 ], [ 0, 1, 2, 3 ], 1 ],
		[[ 0.1, 0.2, 0.3, 0.25, 0.15 ], [ 2, 3, 1, 4 ], 1 ],
		[[ 0.4, 0.6 ], [ 0, 1, 0, 0 ], 0 ]
	];

	for ( const [ weights, bones, warningCount ] of cases ) {

		// point 0 is the third corner, and the loader normalizes the weights
		const { geometry, warnings } = load( weights );
		const { skinIndex, skinWeight } = geometry.attributes;
		const kept = bones.map( ( bone, i ) => i < weights.length ? weights[ bone ] : 0 );
		const sum = kept.reduce( ( a, b ) => a + b, 0 );

		assert.deepEqual( Array.from( skinIndex.array.slice( 8, 12 ) ), bones );
		kept.forEach( ( weight, i ) => assert.ok( Math.abs( skinWeight.array[ 8 + i ] - weight / sum ) < 1e-6 ) );
		assert.equal( warnings.length, warningCount );

	}

} );

test( 'morph targets use the triangles of the mesh', () => {

	const { geometry } = load( [], true );
	const [ morph ] = geometry.morphAttributes.position;
	const { position } = geometry.attributes;

	assert.equal( morph.name, 'up' );
	assert.equal( morph.count, position.count );

	// the target moves the points ( 1, 1 ) and ( 3, 1 )
	for ( let i = 0; i < position.count - 1; i ++ ) {

		const x = position.getX( i ), y = position.getY( i );
		assert.equal( morph.getZ( i ), y !== 1 || x === 0 ? 0 : x === 1 ? 1 : 2 );

	}

} );
