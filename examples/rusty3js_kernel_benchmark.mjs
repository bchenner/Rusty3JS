/**
 * Times the CPU work of Rusty3JS with the Schrimp kernels and with plain JavaScript, and prints the
 * tables of the README.
 *
 * Every task calls the public function, with the same input for both. They run in turns in one
 * process and the shortest time counts, because other programs can only make a run slower.
 *
 * Usage:
 *   node --import ./test/rusty3js/loader.mjs examples/rusty3js_kernel_benchmark.mjs [words] [--json=file]
 *
 * With words, only tasks with one of these words in their name run. To time another checkout of
 * Rusty3JS, use the loader of that checkout.
 */

import fs from 'node:fs';
import { gzipSync } from 'node:zlib';

import {
	Box3,
	DataTexture,
	DirectionalLight,
	FloatType,
	IcosahedronGeometry,
	Mesh,
	MeshStandardMaterial,
	PerspectiveCamera,
	RGBAFormat,
	Scene,
	SphereGeometry,
	TorusKnotGeometry,
	Vector3
} from 'three';

const args = process.argv.slice( 2 );
const jsonFile = args.find( ( arg ) => arg.startsWith( '--json=' ) )?.slice( 7 );
const words = args.filter( ( arg ) => ! arg.startsWith( '--' ) ).map( ( word ) => word.toLowerCase() );

const load = ( file ) => import( `three/addons/${ file }.js` );
const { getRustyWasmInfo, setRustyWasmEnabled } = await load( 'wasm/RustyWasmCore' );

/** Numbers from 0 to 1 that are the same in every run. */
let state = 7;

function random() {

	state = Math.imul( state, 1664525 ) + 1013904223 | 0;
	return ( state >>> 0 ) / 4294967296;

}

/** A smooth picture with some noise, moved by (dx, dy). */
function createFrame( width, height, dx = 0, dy = 0 ) {

	const rgba = new Uint8Array( width * height * 4 );
	state = 7;

	for ( let y = 0, i = 0; y < height; y ++ ) {

		for ( let x = 0; x < width; x ++, i += 4 ) {

			const u = ( x - dx ) * 90 / width, v = ( y - dy ) * 60 / height;
			const wave = 128 + 45 * Math.sin( u + 2 * Math.sin( v * 0.7 ) ) + 45 * Math.sin( v + 2 * Math.sin( u * 0.4 ) );
			const px = x / width - 0.5, py = y / height - 0.6;
			const person = px * px * 25 + py * py * 6 < 1;

			rgba[ i ] = person ? 215 : wave + random() * 6;
			rgba[ i + 1 ] = person ? 150 + wave * 0.1 : wave * 0.9;
			rgba[ i + 2 ] = person ? 120 : 40 + wave * 0.8;
			rgba[ i + 3 ] = 255;

		}

	}

	return rgba;

}

/** A sound with a beat and a melody. */
function createSound( seconds, sampleRate ) {

	const samples = new Float32Array( seconds * sampleRate );

	for ( let i = 0; i < samples.length; i ++ ) {

		const t = i / sampleRate, beat = t * 2 % 1;
		samples[ i ] = 0.6 * Math.exp( - beat * 14 ) * Math.sin( 2 * Math.PI * 55 * t ) + 0.2 * Math.sin( 2 * Math.PI * ( 220 + 110 * Math.floor( t * 2 % 4 ) ) * t );

	}

	return samples;

}

const lazy = ( create ) => {

	let value;
	return () => value ??= create();

};

const hd = lazy( () => createFrame( 1920, 1080 ) ), hdMoved = lazy( () => createFrame( 1920, 1080, 6, - 4 ) );
const small = lazy( () => createFrame( 320, 180 ) );
const song = lazy( () => createSound( 60, 44100 ) );
const knot = lazy( () => new TorusKnotGeometry( 1, 0.3, 500, 50 ) );
const looseKnot = lazy( () => knot().toNonIndexed() );
const ball = lazy( () => new IcosahedronGeometry( 1, 31 ) );

const knotMesh = lazy( () => new Mesh( knot(), new MeshStandardMaterial() ) );
const movingScene = lazy( () => new Scene().add( knotMesh().clone() ) );

const mountains = lazy( async () => {

	const { TerrainGenerator } = await load( 'generators/TerrainGenerator' );
	const terrain = new TerrainGenerator( { segments: 256 } );
	terrain.build();
	return terrain;

} );

const objText = lazy( () => {

	const { position, normal, uv } = knot().attributes, index = knot().index.array, lines = [];
	for ( let i = 0; i < position.count; i ++ ) lines.push( `v ${ position.getX( i ).toFixed( 6 ) } ${ position.getY( i ).toFixed( 6 ) } ${ position.getZ( i ).toFixed( 6 ) }` );
	for ( let i = 0; i < uv.count; i ++ ) lines.push( `vt ${ uv.getX( i ).toFixed( 6 ) } ${ uv.getY( i ).toFixed( 6 ) }` );
	for ( let i = 0; i < normal.count; i ++ ) lines.push( `vn ${ normal.getX( i ).toFixed( 4 ) } ${ normal.getY( i ).toFixed( 4 ) } ${ normal.getZ( i ).toFixed( 4 ) }` );
	for ( let i = 0; i < index.length; i += 3 ) lines.push( 'f ' + [ 0, 1, 2 ].map( ( k ) => `${ index[ i + k ] + 1 }/${ index[ i + k ] + 1 }/${ index[ i + k ] + 1 }` ).join( ' ' ) );
	return lines.join( '\n' );

} );

const stlText = lazy( () => {

	const position = looseKnot().attributes.position, lines = [ 'solid knot' ];

	for ( let i = 0; i < position.count; i += 3 ) {

		lines.push( 'facet normal 0 0 1', 'outer loop' );
		for ( let k = i; k < i + 3; k ++ ) lines.push( `vertex ${ position.getX( k ).toFixed( 6 ) } ${ position.getY( k ).toFixed( 6 ) } ${ position.getZ( k ).toFixed( 6 ) }` );
		lines.push( 'endloop', 'endfacet' );

	}

	return lines.concat( 'endsolid knot' ).join( '\n' );

} );

const plyText = lazy( () => {

	const { position, normal } = knot().attributes, index = knot().index.array;
	const lines = [ 'ply', 'format ascii 1.0', `element vertex ${ position.count }`, ...[ 'x', 'y', 'z', 'nx', 'ny', 'nz' ].map( ( name ) => `property float ${ name }` ), `element face ${ index.length / 3 }`, 'property list uchar int vertex_indices', 'end_header' ];
	for ( let i = 0; i < position.count; i ++ ) lines.push( [ position.getX( i ), position.getY( i ), position.getZ( i ), normal.getX( i ), normal.getY( i ), normal.getZ( i ) ].map( ( v ) => v.toFixed( 6 ) ).join( ' ' ) );
	for ( let i = 0; i < index.length; i += 3 ) lines.push( `3 ${ index[ i ] } ${ index[ i + 1 ] } ${ index[ i + 2 ] }` );
	return lines.join( '\n' ) + '\n';

} );

const hdrFile = lazy( () => {

	const file = [ ...new TextEncoder().encode( '#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1024 +X 2048\n' ) ];

	for ( let y = 0; y < 1024; y ++ ) {

		file.push( 2, 2, 8, 0 );

		for ( let x = 0; x < 6144; x ++ ) {

			if ( x % 128 === 0 ) file.push( 128 );
			file.push( Math.floor( 128 + 90 * Math.sin( x * 0.003 + y * 0.01 ) + random() * 9 ) );

		}

		for ( let x = 0; x < 32; x ++ ) file.push( 192, 124 + ( x + y ) % 9 );

	}

	return new Uint8Array( file ).buffer;

} );

const pcdText = lazy( () => {

	const count = 200000, lines = [ '# .PCD v.7', 'VERSION .7', 'FIELDS x y z', 'SIZE 4 4 4', 'TYPE F F F', 'COUNT 1 1 1', `WIDTH ${ count }`, 'HEIGHT 1', 'VIEWPOINT 0 0 0 1 0 0 0', `POINTS ${ count }`, 'DATA ascii' ];
	for ( let i = 0; i < count; i ++ ) lines.push( `${ ( random() * 20 ).toFixed( 5 ) } ${ ( random() * 20 ).toFixed( 5 ) } ${ ( random() * 3 ).toFixed( 5 ) }` );
	return new TextEncoder().encode( lines.join( '\n' ) ).buffer;

} );

const nrrdFile = lazy( () => {

	const size = 128, voxels = new Int16Array( size ** 3 );
	for ( let i = 0; i < voxels.length; i ++ ) voxels[ i ] = 900 * Math.sin( i % size * 0.1 ) * Math.sin( i / size % size * 0.1 ) + random() * 40;
	const head = `NRRD0004\ntype: short\ndimension: 3\nspace: left-posterior-superior\nsizes: ${ size } ${ size } ${ size }\nspace directions: (1,0,0) (0,1,0) (0,0,1)\nkinds: domain domain domain\nendian: little\nencoding: gzip\nspace origin: (0,0,0)\n\n`;
	return new Uint8Array( Buffer.concat( [ Buffer.from( head ), gzipSync( new Uint8Array( voxels.buffer ) ) ] ) ).buffer;

} );

const depthTexture = lazy( () => new DataTexture( new Float32Array( 1024 * 1024 * 4 ).map( ( _, i ) => Math.sin( i * 0.001 ) * 3 ), 1024, 1024, RGBAFormat, FloatType ) );
const exrFile = lazy( async () => ( await ( new ( await load( 'exporters/EXRExporter' ) ).EXRExporter() ).parse( depthTexture() ) ).buffer );

const splatData = lazy( () => {

	const count = 200000, positions = new Float32Array( count * 3 ).map( () => random() * 8 - 4 );
	return {
		count, positions,
		scales: new Float32Array( count * 3 ).fill( 0.03 ),
		rotations: new Float32Array( count * 4 ).map( ( _, i ) => i % 4 === 3 ? 1 : 0 ),
		colors: new Float32Array( count * 4 ).map( () => random() ),
		opacities: new Float32Array( count ).fill( 0.8 )
	};

} );

function createRoom() {

	const scene = new Scene(), material = new MeshStandardMaterial( { color: 0xcc8844 } );
	state = 11;

	for ( let i = 0; i < 40; i ++ ) {

		const mesh = new Mesh( i % 2 ? new SphereGeometry( 0.4, 24, 16 ) : new TorusKnotGeometry( 0.3, 0.1, 64, 8 ), material );
		mesh.position.set( random() * 6 - 3, random() * 3, random() * 6 - 3 );
		scene.add( mesh );

	}

	const light = new DirectionalLight( 0xffffff, 2 );
	light.position.set( 2, 5, 1 );
	scene.add( light );
	scene.updateMatrixWorld( true );
	return scene;

}

const room = lazy( createRoom );

const TASKS = [

	// Group, name, module, task. A task gets the module and does the work.

	[ 'Video and image', '1080p `analyzeColorScopes`', 'cine/ColorGradingScopes', ( m ) => m.analyzeColorScopes( hd(), 1920, 1080 ) ],
	[ 'Video and image', '1080p `evaluateLightingQuality`', 'cine/LightingMetrics', ( m ) => m.evaluateLightingQuality( hd(), 1920, 1080 ) ],
	[ 'Video and image', '1080p `computeDiffHeatmapRGBA`', 'offline/FrameQualityMetrics', ( m ) => m.computeDiffHeatmapRGBA( hd(), hdMoved(), 1920, 1080 ) ],
	[ 'Video and image', '1080p `computeSSIM`', 'offline/FrameQualityMetrics', ( m ) => m.computeSSIM( hd(), hdMoved(), 1920, 1080 ) ],
	[ 'Video and image', '1080p `computeMAE`', 'offline/FrameQualityMetrics', ( m ) => m.computeMAE( hd(), hdMoved() ) ],
	[ 'Video and image', '1080p `detectBlankOrCorruptFrame`', 'offline/FrameQualityMetrics', ( m ) => m.detectBlankOrCorruptFrame( hd(), 1920, 1080 ) ],
	[ 'Video and image', '1080p `matchFrameColor`', 'scene/ColorMatcher', ( m ) => m.matchFrameColor( hd(), small(), 1920, 1080, { refWidth: 320, refHeight: 180 } ) ],
	[ 'Video and image', '1080p `trackFrameMotion`', 'scene/VideoMotionTracker', ( m ) => m.trackFrameMotion( hd(), hdMoved(), 1920, 1080 ) ],
	[ 'Video and image', '1080p `extractSubjectMatte`', 'scene/VideoMotionTracker', ( m ) => m.extractSubjectMatte( hd(), hdMoved(), 1920, 1080 ) ],

	[ 'Sound', '60 s `generateSynthTrack`', 'offline/AudioTrackMuxer', ( m ) => m.generateSynthTrack( { duration: 60 } ) ],
	[ 'Sound', '60 s `encodeWavBuffer`', 'offline/AudioTrackMuxer', ( m ) => m.encodeWavBuffer( [ song(), song() ], 44100 ) ],
	[ 'Sound', '60 s `analyzeBeatGrid`', 'fx/BeatGridAnalyzer', ( m ) => m.analyzeBeatGrid( song(), 44100 ) ],
	[ 'Sound', '60 s `analyzePCMToEnvelope`', 'fx/AudioReactiveDriver', ( m ) => m.analyzePCMToEnvelope( song(), 44100, { hopFps: 60, fftSize: 1024 } ) ],
	[ 'Sound', '60 s `analyzeVoiceoverToLipSync`', 'animation/AudioLipSyncAnalyzer', ( m ) => m.analyzeVoiceoverToLipSync( song(), { sampleRate: 44100 } ) ],
	[ 'Sound', '60 s `mixSpatialAudioScene`, 3 sources', 'offline/SpatialAudioMixer', ( m ) => m.mixSpatialAudioScene( { duration: 60, sampleRate: 44100, sources: [ - 2, 0, 3 ].map( ( x ) => ( { samples: song(), sampleRate: 44100, positionAt: ( t ) => [ x + Math.sin( t ), 1, 2 ] } ) ) } ) ],

	[ 'Materials and light', '512² `decomposeImageToPBR`', 'scene/ImageToPBR', ( m ) => m.decomposeImageToPBR( lazyFrame512(), 512, 512 ) ],
	[ 'Materials and light', '512² `synthesizeMicroPBRMaps`', 'scene/MicroDetailPBR', ( m ) => m.synthesizeMicroPBRMaps( 'TRAVERTINE_ASHLAR', { resolution: 512, width: 512, height: 512 } ) ],
	[ 'Materials and light', '512² `generateSeamlessPBRTextureSet`', 'scene/MeshTextureBaker', ( m ) => m.generateSeamlessPBRTextureSet( 'BRICK_STONE', { width: 512, height: 512, size: 512 } ) ],
	[ 'Materials and light', '1024² `bakeSmartMaterialMaps`', 'scene/SmartMaterialBaker', ( m ) => m.bakeSmartMaterialMaps( { preset: 'PAINTED_CHIPPED_METAL', width: 1024, height: 1024, seed: 77 } ) ],
	[ 'Materials and light', '256² `bakeMeshMaps`', 'scene/MeshTextureBaker', ( m ) => m.bakeMeshMaps( knotSmall(), { size: 256 } ), 2 ],
	[ 'Materials and light', '8³ light probes, 64 rays, 2 bounces', 'cine/IrradianceProbeVolume', ( m ) => new m.IrradianceProbeVolume( { bounds: new Box3( new Vector3( - 3, 0, - 3 ), new Vector3( 3, 3, 3 ) ), resolution: [ 8, 8, 8 ] } ).bakeFromScene( room(), { raysPerProbe: 64, bounces: 2 } ), 4 ],
	[ 'Materials and light', '50k triangles, tree of the path tracer', 'cine/WebGPUPathTracer', ( m ) => m.buildBVH_SAH( looseKnot().attributes.position.array, looseKnot().attributes.position.count / 3 ) ],
	[ 'Materials and light', '50k triangles, the next moment of motion blur', 'cine/WebGPUPathTracer', ( m ) => {

		movingScene().children[ 0 ].position.x += 0.01;
		moment = m.extractSceneForPathTracing( movingScene(), { previous: moment } );

	} ],

	[ 'Worlds and physics', '256² `buildTerrain`', 'scene/TerrainGenerator', ( m ) => m.buildTerrain( { preset: 'ALPINE_RIDGE', segmentsX: 256, segmentsZ: 256, seed: 123 } ) ],
	[ 'Worlds and physics', '`poissonDiskSample`, 10k points', 'scene/ProceduralScatter', ( m ) => m.poissonDiskSample( { bounds: { minX: 0, maxX: 40, minZ: 0, maxZ: 40 }, minDistance: 0.33, seed: 5 } ) ],
	[ 'Worlds and physics', '64³ `SDFSculptor`, helmet', 'scene/SDFSculptor', ( m ) => m.buildSDFPreset( 'SCIFI_HELMET', { resolution: 64 } ) ],
	[ 'Worlds and physics', '`fractureBoxVoronoi`, 200 shards', 'fx/VoronoiFracture', ( m ) => m.fractureBoxVoronoi( { size: [ 3, 2, 0.5 ], shardCount: 200, seed: 5 } ) ],
	[ 'Worlds and physics', '128² `FluidSmokeGrid`, 30 steps', 'fx/FluidSmokeGrid', ( m ) => {

		const grid = new m.FluidSmokeGrid( { preset: 'RISING_SMOKE', nx: 128, ny: 128 } );
		for ( let i = 0; i < 30; i ++ ) grid.step( 1 / 60 );

	} ],
	[ 'Worlds and physics', '30 × 30 `ClothBody`, 60 frames', 'fx/PhysicsWorld', ( m ) => {

		const world = new m.PhysicsWorld( { gravity: [ 0, - 9.81, 0 ], groundY: 0 } );
		world.addSphereCollider( new Vector3( 0, 1, 0 ), 0.5 );
		world.addCloth( new m.ClothBody( { width: 2, height: 2, segmentsX: 30, segmentsY: 30, position: [ 0, 2, 0 ], rotation: [ - Math.PI / 2, 0, 0 ] } ) );
		for ( let i = 0; i < 60; i ++ ) world.step( 1 / 60 );

	}, 6 ],
	[ 'Worlds and physics', '40 `RigidBody`, 60 frames', 'fx/PhysicsWorld', ( m ) => {

		const world = new m.PhysicsWorld( { gravity: [ 0, - 9.81, 0 ], groundY: 0 } );

		for ( let i = 0; i < 40; i ++ ) {

			const mesh = new Mesh( bodyGeometry );
			mesh.position.set( i % 4 * 0.9, 1 + Math.floor( i / 4 ) * 0.9, i % 3 * 0.2 );
			world.addRigidBody( new m.RigidBody( mesh, { shape: 'sphere', radius: 0.5, mass: 1, restitution: 0.4 } ) );

		}

		for ( let i = 0; i < 60; i ++ ) world.step( 1 / 60 );

	} ],
	[ 'Worlds and physics', '200k `GaussianSplatCloud`, load', 'scene/GaussianSplatCloud', ( m ) => new m.GaussianSplatCloud( splatData() ) ],
	[ 'Worlds and physics', '200k `GaussianSplatCloud`, sort', 'scene/GaussianSplatCloud', ( m ) => {

		cloud ??= new m.GaussianSplatCloud( splatData() );
		camera.position.set( Math.sin( turn += 0.5 ) * 12, 2, Math.cos( turn ) * 12 );
		camera.lookAt( 0, 0, 0 );
		camera.updateMatrixWorld( true );
		cloud.updateForCamera( camera );

	} ],

	[ 'Meshes', '20k triangles, `subdivideMesh`', 'scene/GeometryModifiers', ( m ) => m.subdivideMesh( ball(), { iterations: 1, levels: 1 } ) ],
	[ 'Meshes', '20k triangles, `smoothMesh`, 10 passes', 'scene/GeometryModifiers', ( m ) => m.smoothMesh( ball(), { iterations: 10, lambda: 0.5, mu: - 0.53 } ) ],
	[ 'Meshes', '20k triangles, `displaceMesh`', 'scene/GeometryModifiers', ( m ) => m.displaceMesh( ball(), { strength: 0.1, frequency: 3, octaves: 4, seed: 9 } ) ],

	[ 'three.js addons', '50k triangles, `mergeVertices`', 'utils/BufferGeometryUtils', ( m ) => m.mergeVertices( looseKnot() ) ],
	[ 'three.js addons', '50k triangles, `toCreasedNormals`', 'utils/BufferGeometryUtils', ( m ) => m.toCreasedNormals( knot(), 0.4 ) ],
	[ 'three.js addons', '50k triangles, `generateTangents` of MikkTSpace', 'libs/mikktspace.module', ( m ) => m.generateTangents( looseKnot().attributes.position.array, looseKnot().attributes.normal.array, looseKnot().attributes.uv.array ) ],
	[ 'three.js addons', '50k triangles, `EdgeSplitModifier`', 'modifiers/EdgeSplitModifier', ( m ) => new m.EdgeSplitModifier().modify( knot(), 0.3 ) ],
	[ 'three.js addons', '25k points, `ConvexHull`', 'math/ConvexHull', ( m ) => new m.ConvexHull().setFromPoints( hullPoints() ) ],
	[ 'three.js addons', '256² `TerrainGenerator`, mountains', 'generators/TerrainGenerator', ( m ) => new m.TerrainGenerator( { segments: 256 } ).build() ],
	[ 'three.js addons', '100k trees, `ForestGenerator`', 'generators/ForestGenerator', async ( m ) => new m.ForestGenerator( { count: 100000 } ).build( await mountains() ) ],
	[ 'three.js addons', '50k faces, `OBJLoader`', 'loaders/OBJLoader', ( m ) => new m.OBJLoader().parse( objText() ) ],
	[ 'three.js addons', '50k faces, `STLLoader`, ASCII', 'loaders/STLLoader', ( m ) => new m.STLLoader().parse( stlText() ) ],
	[ 'three.js addons', '50k faces, `PLYLoader`, ASCII', 'loaders/PLYLoader', ( m ) => new m.PLYLoader().parse( plyText() ) ],
	[ 'three.js addons', '200k points, `PCDLoader`, ASCII', 'loaders/PCDLoader', ( m ) => new m.PCDLoader().parse( pcdText() ) ],
	[ 'three.js addons', '128³ `NRRDLoader`, gzip', 'loaders/NRRDLoader', ( m ) => new m.NRRDLoader().parse( nrrdFile() ) ],
	[ 'three.js addons', '2k `HDRLoader`', 'loaders/HDRLoader', ( m ) => new m.HDRLoader().parse( hdrFile() ) ],
	[ 'three.js addons', '1024² `EXRLoader`, ZIP', 'loaders/EXRLoader', async ( m ) => new m.EXRLoader().parse( await exrFile() ) ],
	[ 'three.js addons', '1024² `EXRExporter`, ZIP', 'exporters/EXRExporter', ( m ) => new m.EXRExporter().parse( depthTexture() ), 6 ],
	[ 'three.js addons', '50k faces, `OBJExporter`', 'exporters/OBJExporter', ( m ) => new m.OBJExporter().parse( knotMesh() ) ],
	[ 'three.js addons', '50k faces, `STLExporter`, ASCII', 'exporters/STLExporter', ( m ) => new m.STLExporter().parse( knotMesh() ) ]

];

const bodyGeometry = new SphereGeometry( 0.5, 12, 8 ), camera = new PerspectiveCamera( 40, 16 / 9 );
const lazyFrame512 = lazy( () => createFrame( 512, 512 ) ), knotSmall = lazy( () => new TorusKnotGeometry( 1, 0.3, 100, 16 ) );
let cloud = null, turn = 0, moment = null;

const hullPoints = lazy( () => {

	const { position } = knot().attributes;
	return Array.from( { length: position.count }, ( _, i ) => new Vector3().fromBufferAttribute( position, i ) );

} );

const milliseconds = ( value ) => value < 10 ? value.toFixed( 1 ) : value.toFixed( 0 );
const results = [];
let lastGroup = '';

console.log( `Module: ${ JSON.stringify( getRustyWasmInfo() ) }` );

for ( const [ group, name, file, task, runs = 12 ] of TASKS ) {

	if ( words.length > 0 && ! words.some( ( word ) => `${ group } ${ name }`.toLowerCase().includes( word ) ) ) continue;

	const best = { js: Infinity, wasm: Infinity };

	try {

		const module = await load( file );

		for ( let run = 0; run < runs; run ++ ) {

			for ( const way of [ 'js', 'wasm' ] ) {

				setRustyWasmEnabled( way === 'wasm' );
				const start = performance.now();
				await task( module );
				best[ way ] = Math.min( best[ way ], performance.now() - start );

			}

		}

	} catch ( error ) {

		console.log( `| ${ name } | ${ error.message } |` );
		continue;

	} finally {

		setRustyWasmEnabled( true );

	}

	if ( group !== lastGroup ) console.log( `\n| ${ group } | JavaScript | Schrimp kernel | Speedup |\n|---|---:|---:|---:|` );
	lastGroup = group;

	console.log( `| ${ name } | ${ milliseconds( best.js ) } ms | **${ milliseconds( best.wasm ) } ms** | **${ ( best.js / best.wasm ).toFixed( 1 ) }×** |` );
	results.push( { group, name, ...best } );

}

if ( jsonFile ) fs.writeFileSync( jsonFile, JSON.stringify( results, null, '\t' ) );
