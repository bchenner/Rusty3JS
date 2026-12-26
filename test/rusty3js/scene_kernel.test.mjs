import test from 'node:test';
import assert from 'node:assert/strict';

import {
	Bone, BoxGeometry, BufferAttribute, BufferGeometry, Color, DataTexture, DirectionalLight, DoubleSide, IcosahedronGeometry, InstancedMesh, InterleavedBuffer,
	InterleavedBufferAttribute, Matrix4, Mesh, MeshStandardMaterial, NoColorSpace, PlaneGeometry, RepeatWrapping, Scene, Skeleton, SkinnedMesh, SRGBColorSpace, TorusKnotGeometry
} from 'three';
import { SceneTriangles, forEachInstance } from '../../examples/jsm/cine/SceneTriangles.js';
import { readTexturePixels } from '../../examples/jsm/cine/TexturePixels.js';
import { extractSceneForPathTracing } from '../../examples/jsm/cine/WebGPUPathTracer.js';
import { extractSceneForProbeBake } from '../../examples/jsm/cine/IrradianceProbeVolume.js';
import { isRustyWasmReady, setRustyWasmEnabled, wasmSquarePicture } from '../../examples/jsm/wasm/RustyWasmCore.js';

function withoutWasm( make ) {

	setRustyWasmEnabled( false );

	try {

		return make();

	} finally {

		setRustyWasmEnabled( true );

	}

}

function sceneOf( ...objects ) {

	const scene = new Scene();
	scene.add( ...objects );
	return scene;

}

// A strip along x with two bones: the second one starts at x = 1 and is turned by 90 degrees around z
function bentStrip() {

	const geometry = new PlaneGeometry( 2, 0.5, 8, 1 ).translate( 1, 0, 0 );
	const { position } = geometry.attributes;
	const index = new Uint16Array( position.count * 4 ), weight = new Float32Array( position.count * 4 );

	for ( let i = 0; i < position.count; i ++ ) {

		index[ i * 4 ] = position.getX( i ) > 1 ? 1 : 0;
		weight[ i * 4 ] = 1;

	}

	geometry.setAttribute( 'skinIndex', new BufferAttribute( index, 4 ) );
	geometry.setAttribute( 'skinWeight', new BufferAttribute( weight, 4 ) );

	const bones = [ new Bone(), new Bone() ];
	bones[ 0 ].add( bones[ 1 ] );
	bones[ 1 ].position.x = 1;

	const mesh = new SkinnedMesh( geometry, new MeshStandardMaterial( { side: DoubleSide } ) );
	mesh.add( bones[ 0 ] );
	mesh.bind( new Skeleton( bones ) );
	bones[ 1 ].rotation.z = Math.PI / 2;
	return mesh;

}

function highest( points, axis ) {

	let most = - Infinity;
	for ( let i = axis; i < points.length; i += 3 ) most = Math.max( most, points[ i ] );
	return most;

}

function checker( colors, size = 64 ) {

	const data = new Uint8Array( size * size * 4 );
	for ( let y = 0; y < size; y ++ ) for ( let x = 0; x < size; x ++ ) data.set( [ ...colors[ x < size / 2 ? 0 : 1 ], 255 ], ( y * size + x ) * 4 );
	const texture = new DataTexture( data, size, size );
	texture.needsUpdate = true;
	return texture;

}

const near = ( actual, expected, limit, message ) => actual.forEach( ( x, i ) => assert.ok( Math.abs( x - expected[ i ] ) <= limit, `${ message }: ${ actual } instead of ${ expected }` ) );

test( 'triangles of a scene: WASM and JavaScript give the same bits', () => {

	assert.ok( isRustyWasmReady() );

	const knot = new Mesh( new TorusKnotGeometry( 3, 1, 90, 12 ) );
	knot.position.set( 1e4, - 7, 0.3 );
	knot.rotation.set( 1, 2, 3 );
	knot.scale.set( 1, 2, - 0.3 );

	const loose = new Mesh( new IcosahedronGeometry( 2, 2 ) ); // no index
	loose.geometry.deleteAttribute( 'normal' );
	loose.geometry.setDrawRange( 6, 300 );

	const mixed = new Float32Array( 24 * 8 ), box = new BoxGeometry().attributes;
	for ( let i = 0; i < 24; i ++ ) mixed.set( [ box.uv.getX( i ), i === 3 ? NaN : box.uv.getY( i ), box.position.getX( i ), box.position.getY( i ), box.position.getZ( i ), 0, 0, i === 5 ? 0 : 3 ], i * 8 );
	const shared = new InterleavedBuffer( mixed, 8 ), woven = new BufferGeometry();
	woven.setAttribute( 'uv', new InterleavedBufferAttribute( shared, 2, 0 ) );
	woven.setAttribute( 'position', new InterleavedBufferAttribute( shared, 3, 2 ) );
	woven.setAttribute( 'normal', new InterleavedBufferAttribute( shared, 3, 5 ) );
	woven.setIndex( [ 0, 1, 2, 3, 4, 5, 6, 7, 99, 8, 8, 9, 10, 11, 12 ] ); // the third has a vertex that is not there, the fourth no area

	const crowd = new InstancedMesh( new BoxGeometry(), undefined, 5 );
	for ( let i = 0; i < 5; i ++ ) crowd.setMatrixAt( i, new Matrix4().makeRotationY( i ).setPosition( i * 2, 0, 0 ) );

	const meshes = [ knot, loose, new Mesh( woven ), crowd, bentStrip() ];
	sceneOf( ...meshes ).updateMatrixWorld( true );

	for ( const shading of [ true, false ] ) {

		const build = () => {

			const triangles = new SceneTriangles( { shading } );
			for ( const mesh of meshes ) forEachInstance( mesh, ( matrix, i ) => triangles.add( mesh, matrix, 0, Infinity, i % 2 === 1, i * 0.01 ) );
			return triangles.build();

		};

		const wasm = build(), js = withoutWasm( build );
		assert.deepEqual( wasm, js );
		assert.equal( wasm.ends.length, 9 );
		assert.equal( wasm.ends[ 1 ] - wasm.ends[ 0 ], 100, 'the draw range of the loose triangles' );
		assert.equal( wasm.ends[ 2 ] - wasm.ends[ 1 ], 3, 'triangles without a vertex or an area are left out' );
		assert.equal( wasm.points.length, wasm.count * 9 );
		assert.ok( wasm.points.every( Number.isFinite ) && wasm.normals.every( Number.isFinite ) && wasm.uvs.every( Number.isFinite ) );

	}

} );

test( 'skinned and morphed meshes are extracted in their current pose', () => {

	const strip = bentStrip();

	const morphed = new Mesh( new PlaneGeometry( 1, 1 ), new MeshStandardMaterial() );
	morphed.geometry.morphAttributes.position = [ new BufferAttribute( morphed.geometry.attributes.position.array.map( ( x, i ) => i % 3 === 2 ? 5 : x ), 3 ) ];
	morphed.updateMorphTargets();
	morphed.morphTargetInfluences[ 0 ] = 0.5;

	for ( const [ mesh, axis, height ] of [[ strip, 1, 1 ], [ morphed, 2, 2.5 ]] ) {

		const scene = sceneOf( mesh );
		assert.ok( Math.abs( highest( extractSceneForPathTracing( scene ).rawTriVerts, axis ) - height ) < 1e-5 );
		assert.ok( Math.abs( highest( extractSceneForProbeBake( scene ).triPositions, axis ) - height ) < 1e-3 );

	}

	// The normals are turned with the bone
	strip.skeleton.bones[ 1 ].rotation.set( 0, Math.PI / 2, 0 );
	const { triShade } = extractSceneForPathTracing( sceneOf( strip ) );
	const facing = ( axis ) => triShade.filter( ( x, i ) => i % 16 === axis && x > 0.999 ).length;
	assert.deepEqual( [ facing( 0 ), facing( 1 ), facing( 2 ) ], [ 6, 0, 10 ], 'three of the eight squares are on the turned part, one leads to it' );

} );

test( 'path tracer: parts of a mesh, hidden materials and the strongest emissive triangles', () => {

	const lamp = new MeshStandardMaterial( { emissive: 0xffffff, emissiveIntensity: 2 } ), hidden = new MeshStandardMaterial( { visible: false } ), plain = new MeshStandardMaterial();
	const box = new Mesh( new BoxGeometry( 1, 2, 3 ), [ lamp, plain, hidden, plain, plain, plain ] );
	const glowing = new Mesh( new TorusKnotGeometry( 1, 0.3, 40, 8 ), lamp );
	const read = () => extractSceneForPathTracing( sceneOf( box, glowing, new DirectionalLight() ) );
	const data = read();

	assert.equal( data.triCount, 10 + 640 );
	assert.equal( data.lightCount, 32 );
	assert.deepEqual( data.lightList.slice( 1, 3 ).map( ( light ) => light.area ), [ 3, 3 ], 'the side of the box is brightest' );
	for ( let i = 2; i < 32; i ++ ) assert.ok( data.lightList[ i ].area <= data.lightList[ i - 1 ].area );

	// A triangle that is a light has the number of its light, for the weight of rays that hit it
	const numbered = [ ...Array( data.triCount ).keys() ].filter( ( k ) => data.triPos[ k * 12 + 7 ] > 0 );
	assert.equal( numbered.length, 31 );

	for ( const k of numbered ) {

		const light = data.lightList[ data.triPos[ k * 12 + 7 ] - 1 ];
		assert.deepEqual( [ ...data.triPos.subarray( k * 12, k * 12 + 3 ) ], light.position );
		assert.equal( data.triShade[ k * 16 + 15 ], light.area );

	}

	const js = withoutWasm( read );
	assert.deepEqual( data.triPos, js.triPos );
	assert.deepEqual( data.triShade, js.triShade );
	assert.deepEqual( data.lights, js.lights );

} );

test( 'path tracer: every corner of a triangle has its vertex colour', () => {

	// The colour of each vertex is where it is in the geometry
	const paint = ( geometry, attribute ) => {

		geometry.computeBoundingBox();
		const { min, max } = geometry.boundingBox;
		const { position } = geometry.attributes;
		for ( let i = 0; i < position.count; i ++ ) attribute.setXYZ( i, ...[ 'x', 'y', 'z' ].map( ( axis, c ) => ( position.getComponent( i, c ) - min[ axis ] ) / ( max[ axis ] - min[ axis ] ) ) );
		return geometry.setAttribute( 'color', attribute );

	};

	const painted = new MeshStandardMaterial( { vertexColors: true } ), plain = new MeshStandardMaterial();
	const knot = new TorusKnotGeometry( 1, 0.3, 40, 8 ), ball = new IcosahedronGeometry( 1, 2 ), box = new BoxGeometry( 2, 2, 2 );
	paint( knot, new BufferAttribute( new Float32Array( knot.attributes.position.count * 3 ), 3 ) );
	paint( ball, new BufferAttribute( new Uint8Array( ball.attributes.position.count * 4 ), 4, true ) );
	paint( box, new BufferAttribute( new Float32Array( box.attributes.position.count * 3 ), 3 ) );

	const meshes = [ new Mesh( knot, painted ), new Mesh( ball, painted ), new Mesh( ball, plain ), new Mesh( box, [ painted, plain, plain, painted, plain, plain ] ) ];
	meshes.forEach( ( mesh, i ) => mesh.position.set( i * 10, 0, 0 ) );
	meshes[ 0 ].scale.x = - 1; // turns the triangles over
	const scene = sceneOf( ...meshes );

	const check = ( data ) => {

		let colored = 0;

		for ( let k = 0; k < data.triCount; k ++ ) {

			const place = data.triPos[ k * 12 + 11 ] * 16;
			const corners = [ 0, 3, 6 ].map( ( i ) => data.reorderedVerts.subarray( k * 9 + i, k * 9 + i + 3 ) );
			const mesh = meshes[ Math.round( ( corners[ 0 ][ 0 ] + corners[ 1 ][ 0 ] + corners[ 2 ][ 0 ] ) / 30 ) ];
			const material = data.materialList[ data.triPos[ k * 12 + 3 ] ];

			assert.equal( place > 0, mesh.geometry !== ball ? material === data.materialList[ 0 ] : mesh === meshes[ 1 ] );
			if ( place === 0 ) continue;

			assert.ok( place >= data.triCount * 16 && place < data.triShade.length );
			colored ++;

			corners.forEach( ( corner, i ) => {

				const { min, max } = mesh.geometry.boundingBox;

				for ( let c = 0; c < 3; c ++ ) {

					const axis = 'xyz'[ c ], at = ( corner[ c ] - mesh.position[ axis ] ) * mesh.scale[ axis ];
					assert.ok( Math.abs( data.triShade[ place + i * 4 + c ] - ( at - min[ axis ] ) / ( max[ axis ] - min[ axis ] ) ) < 0.003 );

				}

			} );

		}

		assert.equal( colored, 640 + 180 + 4 );
		return data;

	};

	const first = check( extractSceneForPathTracing( scene ) );
	assert.deepEqual( first.triShade, withoutWasm( () => extractSceneForPathTracing( scene ) ).triShade );

	meshes[ 1 ].position.y = 0.01;
	const { bvh } = first, second = check( extractSceneForPathTracing( scene, { previous: first } ) );
	assert.equal( second.bvh, bvh, 'the tree is fitted' );
	assert.equal( second.triShade, first.triShade );

	// Fewer vertex colours need other arrays
	meshes[ 0 ].material = plain;
	const third = extractSceneForPathTracing( scene, { previous: second } );
	assert.equal( third.triShade.length, ( third.triCount + 184 ) * 16 );

} );

test( 'light probes: surfaces have the colour of their texture', () => {

	const map = checker( [[ 255, 0, 0 ], [ 0, 0, 188 ]] );
	map.colorSpace = SRGBColorSpace;
	const red = 0.98, blue = 0.98 * 0.5029; // 188 in linear light; surfaces give back at most 98 %

	const colorsOf = ( texture, uv, options = {} ) => {

		const mesh = new Mesh( new PlaneGeometry( 1, 1 ), new MeshStandardMaterial( { map: texture, ...options } ) );
		mesh.geometry.setAttribute( 'uv', new BufferAttribute( Float32Array.from( uv ), 2 ) );
		return extractSceneForProbeBake( sceneOf( mesh ) );

	};

	near( [ ...colorsOf( map, [ 0, 1, 1, 1, 0, 0, 1, 0 ] ).triColors ], [ red / 2, 0, blue / 2, red / 2, 0, blue / 2 ], 0.02, 'the whole texture' );
	near( [ ...colorsOf( map, [ 0.6, 0.4, 0.9, 0.4, 0.6, 0.1, 0.9, 0.1 ] ).triColors ], [ 0, 0, blue, 0, 0, blue ], 0.01, 'a part of the texture' );
	near( [ ...colorsOf( map, [ 0.6, 0.4, 0.9, 0.4, 0.6, 0.1, 0.9, 0.1 ], { color: new Color( 1, 1, 0.5 ) } ).triColors ], [ 0, 0, blue / 2, 0, 0, blue / 2 ], 0.01, 'times the colour' );

	map.wrapS = RepeatWrapping;
	map.offset.x = - 1.5;
	near( [ ...colorsOf( map, [ 0.6, 0.4, 0.9, 0.4, 0.6, 0.1, 0.9, 0.1 ] ).triColors ], [ red, 0, 0, red, 0, 0 ], 0.01, 'a moved texture' );

	const glow = colorsOf( null, [ 0.6, 0.4, 0.9, 0.4, 0.6, 0.1, 0.9, 0.1 ], { emissive: 0xffffff, emissiveIntensity: 4, emissiveMap: checker( [[ 0, 0, 0 ], [ 255, 255, 255 ]] ) } );
	near( [ ...glow.triEmissives ], [ 4, 4, 4, 4, 4, 4 ], 1e-6, 'the light of a bright part' );
	near( [ ...colorsOf( null, [ 0, 1, 1, 1, 0, 0, 1, 0 ] ).triColors ], [ 0.98, 0.98, 0.98, 0.98, 0.98, 0.98 ], 1e-6, 'without a texture' );

} );

test( 'light probes: vertex colours, back sides and the limit of triangles', () => {

	const geometry = new PlaneGeometry( 1, 1 );
	geometry.setAttribute( 'color', new BufferAttribute( Float32Array.of( 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0 ), 3 ) );
	const mesh = new Mesh( geometry, new MeshStandardMaterial( { vertexColors: true, side: DoubleSide } ) );
	const { triPositions, triColors, triCount } = extractSceneForProbeBake( sceneOf( mesh ) );

	assert.equal( triCount, 4 );
	near( [ ...triColors.subarray( 0, 6 ) ], [ 1, 1, 1, 0, 1, 1 ].map( ( x ) => x * 0.98 / 3 ), 1e-6, 'the mean of three corners' );
	assert.deepEqual( triColors.subarray( 6 ), triColors.subarray( 0, 6 ) );
	assert.equal( highest( triPositions.subarray( 0, 18 ), 2 ), 0 );
	assert.ok( Math.abs( highest( triPositions.subarray( 18 ), 2 ) + 1e-4 ) < 1e-9 );

	const some = extractSceneForProbeBake( sceneOf( mesh ), { maxTriangles: 2 } );
	assert.equal( some.triCount, 2 );
	assert.deepEqual( some.triPositions.subarray( 9 ), triPositions.subarray( 18, 27 ) );

} );

test( 'textures are read again only after a change, and WASM scales them like JavaScript', () => {

	const size = 200, texture = checker( [[ 10, 20, 30 ], [ 200, 100, 50 ]], size );
	const first = readTexturePixels( texture, 128 );
	assert.equal( readTexturePixels( texture, 128 ), first );
	assert.notEqual( readTexturePixels( texture, 64 ), first );

	const { data } = texture.image;
	for ( let i = 0; i < data.length; i ++ ) data[ i ] = Math.imul( i, 2654435761 ) >>> 24;
	texture.needsUpdate = true;

	for ( const flipY of [ false, true ] ) {

		texture.flipY = flipY;
		texture.needsUpdate = true;
		texture.colorSpace = NoColorSpace;
		const js = withoutWasm( () => readTexturePixels( texture, 100 ) );
		const wasm = wasmSquarePicture( data, size, size, 100, flipY );
		for ( let i = 0; i < js.length; i ++ ) assert.ok( Math.abs( js[ i ] - wasm[ i ] ) <= 1 );
		assert.equal( js.some( ( x, i ) => x !== first[ i ] ), true );

	}

	assert.equal( wasmSquarePicture( data, 10, 10, 100 ), null );

} );

test( 'a shrunk texture has the average light of all its pixels', () => {

	const light = ( value ) => value <= 0.04045 * 255 ? value / 255 / 12.92 : ( ( value / 255 + 0.055 ) / 1.055 ) ** 2.4;
	const value = ( light ) => 255 * ( light <= 0.0031308 ? light * 12.92 : 1.055 * light ** ( 1 / 2.4 ) - 0.055 );
	const width = 96, height = 60, size = 16;
	const data = new Uint8Array( width * height * 4 );
	for ( let i = 0; i < data.length; i ++ ) data[ i ] = Math.imul( i, 2654435761 ) >>> 24;

	for ( const colorSpace of [ NoColorSpace, SRGBColorSpace ] ) {

		for ( const flipY of [ false, true ] ) {

			const texture = new DataTexture( data, width, height );
			texture.colorSpace = colorSpace;
			texture.flipY = flipY;
			const js = withoutWasm( () => readTexturePixels( texture, size ) );
			const curve = colorSpace === SRGBColorSpace ? Float32Array.from( { length: 512 }, ( _, i ) => light( i % 256 + ( i > 255 ? 0.5 : 0 ) ) ) : null;
			const wasm = wasmSquarePicture( data, width, height, size, flipY, curve );

			for ( let i = 0; i < js.length; i ++ ) {

				const curved = colorSpace === SRGBColorSpace && i % 4 < 3;
				const x = Math.floor( i / 4 ) % size, row = Math.floor( i / 4 / size );
				const y = flipY ? size - 1 - row : row;
				let sum = 0, share = 0;

				for ( let py = Math.floor( y * height / size ); py < ( y + 1 ) * height / size; py ++ ) {

					// 60 rows for 16: a row can belong to two pixels
					const part = Math.min( py + 1, ( y + 1 ) * height / size ) - Math.max( py, y * height / size );

					for ( let px = x * 6; px < ( x + 1 ) * 6; px ++ ) {

						const pixel = data[ ( py * width + px ) * 4 + i % 4 ];
						sum += part * ( curved ? light( pixel ) : pixel );
						share += part;

					}

				}

				const average = curved ? value( sum / share ) : sum / share;
				assert.ok( Math.abs( js[ i ] - average ) <= 0.51, `JavaScript ${ js[ i ] }, average ${ average }` );
				assert.ok( Math.abs( wasm[ i ] - average ) <= 0.51, `WASM ${ wasm[ i ] }, average ${ average }` );

			}

		}

	}

} );
