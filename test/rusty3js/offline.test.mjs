import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, ftruncateSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PerspectiveCamera, Vector3 } from '../../src/Three.js';
import {
	mulberry32,
	halton,
	r2Sequence,
	blackmanHarris1D,
	reconstructionWeight,
	sampleDiskConcentric,
	sampleAperture,
	shutterWeight,
	buildSampleSchedule,
	latticeSample,
	sampleReconstructionFilter
} from '../../examples/jsm/offline/Sampling.js';
import {
	OfflineAccumulatorBase,
	applyCameraJitter,
	restoreCameraJitter
} from '../../examples/jsm/offline/OfflineAccumulator.js';
import { CaptureServer } from '../../examples/jsm/offline/CaptureServer.js';
import { removeFolder, startRenderServer } from '../../examples/jsm/offline/HeadlessRunner.js';

describe( 'Rusty3JS Offline Sampling', () => {

	it( 'mulberry32 is deterministic and stays in [0, 1)', () => {

		const r1 = mulberry32( 42 );
		const r2 = mulberry32( 42 );

		for ( let i = 0; i < 100; i ++ ) {

			const a = r1();
			const b = r2();
			assert.equal( a, b );
			assert.ok( a >= 0 && a < 1 );

		}

	} );

	it( 'halton and r2Sequence produce valid low-discrepancy values', () => {

		assert.equal( halton( 1, 2 ), 0.5 );
		assert.equal( halton( 2, 2 ), 0.25 );
		assert.equal( halton( 3, 2 ), 0.75 );

		const out = [ 0, 0 ];

		for ( let i = 1; i <= 64; i ++ ) {

			r2Sequence( i, out );
			assert.ok( out[ 0 ] >= 0 && out[ 0 ] < 1 );
			assert.ok( out[ 1 ] >= 0 && out[ 1 ] < 1 );

		}

	} );

	it( 'Blackman-Harris and reconstruction weights are symmetric and peak at center', () => {

		const center = blackmanHarris1D( 0 );
		const mid = blackmanHarris1D( 0.5 );
		const edge = blackmanHarris1D( 1.0 );

		assert.ok( center > mid );
		assert.ok( mid > edge );
		assert.equal( edge, 0 );
		assert.equal( reconstructionWeight( 0.2, - 0.3, 'box' ), 1 );
		assert.ok( reconstructionWeight( 0, 0, 'gaussian', 0.75 ) > reconstructionWeight( 0.4, 0.4, 'gaussian', 0.75 ) );

	} );

	it( 'sampleDiskConcentric and sampleAperture stay inside unit bounds and respect anamorphic squeeze', () => {

		const pt = [ 0, 0 ];

		for ( let i = 1; i <= 128; i ++ ) {

			const u = halton( i, 2 );
			const v = halton( i, 3 );
			sampleDiskConcentric( u, v, pt );
			assert.ok( Math.hypot( pt[ 0 ], pt[ 1 ] ) <= 1 + 1e-9 );

			// 6-bladed hexagon
			sampleAperture( u, v, { blades: 6, rotation: 0.3, anamorphicSqueeze: 2.0 }, pt );
			assert.ok( Math.abs( pt[ 0 ] ) <= 0.5 + 1e-9 );
			assert.ok( Math.abs( pt[ 1 ] ) <= 1 + 1e-9 );

		}

	} );

	it( 'shutterWeight curves behave properly', () => {

		assert.equal( shutterWeight( 0.5, 'uniform' ), 1 );
		assert.ok( shutterWeight( 0.5, 'triangle' ) > shutterWeight( 0.05, 'triangle' ) );
		assert.ok( shutterWeight( 0.5, 'trapezoid' ) > shutterWeight( 0.01, 'trapezoid' ) );
		assert.ok( shutterWeight( 0.5, 'gaussian' ) > shutterWeight( 0.0, 'gaussian' ) );

	} );

	it( 'buildSampleSchedule produces N_temporal x N_spatial samples with weights summing to 1', () => {

		const s1 = buildSampleSchedule( {
			temporalSamples: 4,
			spatialSamples: 4,
			shutterAngle: 180,
			shutterTiming: 'center',
			frameIndex: 12,
			seed: 99
		} );
		const s2 = buildSampleSchedule( {
			temporalSamples: 4,
			spatialSamples: 4,
			shutterAngle: 180,
			shutterTiming: 'center',
			frameIndex: 12,
			seed: 99
		} );

		assert.equal( s1.length, 16 );
		assert.deepEqual( s1, s2 );

		const sum = s1.reduce( ( acc, s ) => acc + s.weight, 0 );
		assert.ok( Math.abs( sum - 1 ) < 1e-12, `expected weight sum 1, got ${ sum }` );

		// Centered 180-deg shutter spans [-0.25, +0.25] frame
		for ( const s of s1 ) {

			assert.ok( s.frameOffset >= - 0.25 && s.frameOffset <= 0.25 );

		}

	} );

	it( 'gives every sample a time of its own, dense where the shutter is open', () => {

		for ( const shutterCurve of [ 'uniform', 'triangle', 'trapezoid', 'gaussian' ] ) for ( const [ temporalSamples, spatialSamples ] of [[ 2, 8 ], [ 4, 4 ], [ 16, 1 ], [ 3, 4 ]] ) {

			const samples = buildSampleSchedule( { temporalSamples, spatialSamples, shutterAngle: 360, shutterTiming: 'start', shutterCurve } );
			const n = samples.length;

			assert.equal( new Set( samples.map( ( s ) => s.latticeIndex ) ).size, n );
			assert.ok( samples.every( ( s, i ) => i === 0 || s.frameOffset > samples[ i - 1 ].frameOffset ) );

			// The share of the light before each sample
			let before = 0;
			let sum = 0;
			for ( let k = 0; k < 10000; k ++ ) sum += shutterWeight( ( k + 0.5 ) / 10000, shutterCurve );

			samples.forEach( ( s, i ) => {

				const from = i === 0 ? 0 : samples[ i - 1 ].frameOffset;
				for ( let k = Math.round( from * 10000 ); k < Math.round( s.frameOffset * 10000 ); k ++ ) before += shutterWeight( ( k + 0.5 ) / 10000, shutterCurve ) / sum;
				assert.ok( Math.abs( before - ( i + 0.5 ) / n ) < 0.002, `${ shutterCurve } ${ i }: ${ before }` );

			} );

		}

		assert.ok( buildSampleSchedule( { temporalSamples: 1, spatialSamples: 8 } ).every( ( s ) => s.frameOffset === 0 ) );

	} );

	// The largest step of a soft edge: how far the share of the samples on one side of a line is from the area on that side
	function edgeError( points, weights ) {

		const side = 40;
		let worst = 0;

		for ( let d = 0; d < 24; d ++ ) {

			const c = Math.cos( d / 24 * Math.PI );
			const s = Math.sin( d / 24 * Math.PI );
			const area = [];

			for ( let i = 0; i < side * side; i ++ ) area.push( ( ( i % side + 0.5 ) / side - 0.5 ) * c + ( ( Math.floor( i / side ) + 0.5 ) / side - 0.5 ) * s );

			for ( let o = - 0.6; o <= 0.6; o += 0.05 ) {

				const drawn = points.reduce( ( sum, p, i ) => sum + ( ( p[ 0 ] - 0.5 ) * c + ( p[ 1 ] - 0.5 ) * s < o ? weights[ i ] : 0 ), 0 );
				worst = Math.max( worst, Math.abs( drawn - area.filter( ( a ) => a < o ).length / area.length ) );

			}

		}

		return worst;

	}

	it( 'spreads lamp points over the whole lamp and gives every sample the same share', () => {

		for ( const [ temporalSamples, spatialSamples, limit ] of [[ 1, 4, 0.45 ], [ 2, 2, 0.45 ], [ 1, 8, 0.3 ], [ 2, 4, 0.3 ], [ 4, 4, 0.2 ], [ 1, 16, 0.2 ]] ) {

			for ( let frameIndex = 0; frameIndex < 4; frameIndex ++ ) {

				const samples = buildSampleSchedule( { temporalSamples, spatialSamples, frameIndex, shutterCurve: 'uniform' } );
				const error = edgeError( samples.map( ( s ) => [ s.lightU, s.lightV ] ), samples.map( ( s ) => s.weight ) );

				assert.ok( samples.every( ( s ) => Math.abs( s.weight - 1 / samples.length ) < 1e-12 ) );
				assert.ok( error < limit, `${ temporalSamples } x ${ spatialSamples }, frame ${ frameIndex }: ${ error }` );

			}

		}

	} );

	it( 'latticeSample gives different points in every step order', () => {

		for ( const count of [ 1, 2, 5, 7, 12, 35 ] ) for ( const step of [ 1, 5, 7 ] ) {

			const points = Array.from( { length: count }, ( _, i ) => latticeSample( i, count, step ) );

			assert.equal( new Set( points.map( ( p ) => p[ 0 ].toFixed( 9 ) ) ).size, count );
			assert.ok( points.flat().every( ( v ) => v >= 0 && v < 1 ) );

			for ( const axis of [ 0, 1 ] ) assert.ok( Math.abs( points.reduce( ( sum, p ) => sum + p[ axis ], 0 ) / count - 0.5 ) < 1e-9 );

		}

		// Would never end without whole numbers
		assert.deepEqual( latticeSample( 1, 2.5, 7 ), latticeSample( 1, 3, 7 ) );
		assert.deepEqual( latticeSample( 0, 0 ), [ 0.5, 0.5 ] );

	} );

	it( 'sampleReconstructionFilter puts the offsets where the filter is high', () => {

		for ( const [ filter, radius, scale ] of [[ 'blackman-harris', 0.75, 1 ], [ 'gaussian', 0.75, 1 ], [ 'box', 0.75, 1 ], [ 'blackman-harris', 1.5, 2 ]] ) {

			const count = 4096;
			let weights = 0;
			let weighted = 0;
			let placed = 0;

			for ( let i = 0; i < count; i ++ ) {

				const [ u, v ] = latticeSample( i, count );
				const x = ( u - 0.5 ) * scale;
				const y = ( v - 0.5 ) * scale;
				const w = reconstructionWeight( x, y, filter, radius );
				const offset = sampleReconstructionFilter( u, v, filter, radius, scale );

				weights += w;
				weighted += w * ( x * x + 2 * y * y );
				placed += offset[ 0 ] ** 2 + 2 * offset[ 1 ] ** 2;

			}

			assert.ok( Math.abs( placed / count / ( weighted / weights ) - 1 ) < 0.005, `${ filter }: ${ placed / count } instead of ${ weighted / weights }` );

		}

		for ( const filter of [ 'blackman-harris', 'gaussian' ] ) {

			assert.ok( sampleReconstructionFilter( 0.3, 0.8, filter, 0 ).every( ( v ) => Math.abs( v ) <= 0.5 ), `${ filter } without width` );

		}

	} );

} );

describe( 'Rusty3JS Thin-Lens Optical Aperture Jitter', () => {

	it( 'keeps points on the focal plane pixel-invariant while blurring out-of-focus planes', () => {

		const cam = new PerspectiveCamera( 45, 16 / 9, 0.1, 100 );
		cam.position.set( 1, 2, 10 );
		cam.lookAt( 1, 2, 0 );
		cam.focus = 6;
		cam.updateMatrixWorld( true );
		cam.updateProjectionMatrix();

		// Point directly on focal plane (z = 10 - 6 = 4, offset slightly in X/Y)
		const onFocus = new Vector3( 2.3, 1.4, 4.0 );
		// Point in front of focal plane (z = 7, distance 3)
		const nearObj = new Vector3( 2.3, 1.4, 7.0 );
		// Point behind focal plane (z = -2, distance 12)
		const farObj = new Vector3( 2.3, 1.4, - 2.0 );

		const baseFocusNdc = onFocus.clone().project( cam );
		const baseNearNdc = nearObj.clone().project( cam );
		const baseFarNdc = farObj.clone().project( cam );

		const state = applyCameraJitter( cam, 1920, 1080, 0, 0, 0.8, - 0.6, 0.05, 6.0 );

		const jitFocusNdc = onFocus.clone().project( cam );
		const jitNearNdc = nearObj.clone().project( cam );
		const jitFarNdc = farObj.clone().project( cam );

		// Focal plane point MUST remain stationary (< 1e-5 NDC!)
		assert.ok( Math.abs( jitFocusNdc.x - baseFocusNdc.x ) < 1e-5, `focal plane X drifted: ${ Math.abs( jitFocusNdc.x - baseFocusNdc.x ) }` );
		assert.ok( Math.abs( jitFocusNdc.y - baseFocusNdc.y ) < 1e-5, `focal plane Y drifted: ${ Math.abs( jitFocusNdc.y - baseFocusNdc.y ) }` );

		// Near and far points MUST shift in opposite directions (optical circle of confusion!)
		const nearDx = jitNearNdc.x - baseNearNdc.x;
		const farDx = jitFarNdc.x - baseFarNdc.x;
		assert.ok( Math.abs( nearDx ) > 1e-3, 'expected near plane optical DoF shift' );
		assert.ok( Math.abs( farDx ) > 1e-3, 'expected far plane optical DoF shift' );
		assert.ok( Math.sign( nearDx ) === - Math.sign( farDx ), 'near and far bokeh shifts must oppose' );

		restoreCameraJitter( cam, state );

		assert.ok( cam.position.distanceTo( new Vector3( 1, 2, 10 ) ) < 1e-12 );
		assert.equal( cam.view.enabled, false );

		const restoredNdc = onFocus.clone().project( cam );
		assert.ok( Math.abs( restoredNdc.x - baseFocusNdc.x ) < 1e-12 );

	} );

	it( 'OfflineAccumulatorBase resolves CineCamera aperture & warm-up frames cleanly', async () => {

		const acc = new OfflineAccumulatorBase( { temporalSamples: 2, spatialSamples: 3, fps: 30, warmUpFrames: 5 } );
		assert.equal( acc.totalSamples, 6 );

		const visited = [];
		await acc.runWarmUp( 10, ( t, f ) => visited.push( f ) );
		assert.deepEqual( visited, [ 5, 6, 7, 8, 9 ] );

		const fakeCineCam = {
			isCineCamera: true,
			focusDistance: 4.5,
			apertureBlades: 7,
			apertureRotation: 0.2,
			anamorphicSqueeze: 1.5,
			getApertureRadius: () => 0.0125
		};

		const plan = acc.getFramePlan( 10, fakeCineCam );
		assert.equal( plan.samples.length, 6 );
		assert.equal( plan.apertureRadius, 0.0125 );
		assert.equal( plan.focusDistance, 4.5 );

		// Single-sample mode must disable camera aperture displacement completely (zero tripod shake!)
		const acc1x = new OfflineAccumulatorBase( { temporalSamples: 1, spatialSamples: 1, fps: 30 } );
		for ( let f = 0; f < 10; f ++ ) {

			const p1 = acc1x.getFramePlan( f, fakeCineCam );
			assert.equal( p1.apertureRadius, 0 );
			assert.equal( p1.samples[ 0 ].jitterX, 0 );
			assert.equal( p1.samples[ 0 ].jitterY, 0 );
			assert.equal( p1.samples[ 0 ].apertureX, 0 );
			assert.equal( p1.samples[ 0 ].apertureY, 0 );

		}

		// Multi-sample mode must keep weighted optical centroids locked at (0, 0) and frame-stable across frames
		const schedA = buildSampleSchedule( { temporalSamples: 2, spatialSamples: 2, frameIndex: 0, seed: 42 } );
		const schedB = buildSampleSchedule( { temporalSamples: 2, spatialSamples: 2, frameIndex: 1, seed: 42 } );
		let meanJitX = 0, meanJitY = 0, meanApX = 0, meanApY = 0;

		for ( let i = 0; i < schedA.length; i ++ ) {

			meanJitX += schedA[ i ].jitterX * schedA[ i ].weight;
			meanJitY += schedA[ i ].jitterY * schedA[ i ].weight;
			meanApX += schedA[ i ].apertureX * schedA[ i ].weight;
			meanApY += schedA[ i ].apertureY * schedA[ i ].weight;
			assert.equal( schedA[ i ].jitterX, schedB[ i ].jitterX );
			assert.equal( schedA[ i ].jitterY, schedB[ i ].jitterY );
			assert.equal( schedA[ i ].apertureX, schedB[ i ].apertureX );
			assert.equal( schedA[ i ].apertureY, schedB[ i ].apertureY );

		}

		assert.ok( Math.abs( meanJitX ) < 1e-12, `expected zero mean jitterX, got ${ meanJitX }` );
		assert.ok( Math.abs( meanJitY ) < 1e-12, `expected zero mean jitterY, got ${ meanJitY }` );
		assert.ok( Math.abs( meanApX ) < 1e-12, `expected zero mean apertureX, got ${ meanApX }` );
		assert.ok( Math.abs( meanApY ) < 1e-12, `expected zero mean apertureY, got ${ meanApY }` );
		assert.notEqual( schedA[ 0 ].seed, schedB[ 0 ].seed, 'per-frame shader seed still decorrelates across frames' );

	} );

} );

describe( 'Rusty3JS HeadlessRunner', () => {

	it( 'removes a folder that another process still uses for a moment', async () => {

		const folder = mkdtempSync( path.join( os.tmpdir(), 'rusty3js-remove-' ) );
		const code = 'process.chdir( process.argv[ 1 ] ); require( "fs" ).openSync( "file", "w" ); console.log( "open" ); setTimeout( () => process.exit(), 300 )';
		const other = spawn( process.execPath, [ '-e', code, folder ], { stdio: [ 'ignore', 'pipe', 'inherit' ] } );
		const exited = new Promise( ( resolve ) => other.once( 'exit', resolve ) );

		await new Promise( ( resolve ) => other.stdout.once( 'data', resolve ) );

		assert.equal( removeFolder( folder ), true );
		assert.equal( existsSync( folder ), false );
		assert.equal( removeFolder( folder ), true, 'a missing folder is fine' );
		await exited;

	} );

	it( 'sends parts of a file, also of one that does not fit in a buffer', async () => {

		const folder = mkdtempSync( path.join( os.tmpdir(), 'rusty3js-range-' ) );
		const bytes = Uint8Array.from( { length: 3000 }, ( _, i ) => i * 7 );
		const size = 5 * 2 ** 30;

		writeFileSync( path.join( folder, 'small.bin' ), bytes );
		writeFileSync( path.join( folder, 'empty.bin' ), '' );

		// Five gigabytes, but only the last bytes are written: the rest takes no room on most disks.
		const big = openSync( path.join( folder, 'big.bin' ), 'w' );
		let sparse = true;

		if ( process.platform === 'win32' ) sparse = spawnSync( 'fsutil', [ 'sparse', 'setflag', path.join( folder, 'big.bin' ) ] ).status === 0;

		if ( sparse ) {

			ftruncateSync( big, size );
			writeSync( big, bytes, 0, 10, size - 10 );

		}

		closeSync( big );

		const server = await startRenderServer( { rootDir: folder } );

		const get = async ( file, range, method = 'GET' ) => {

			const answer = await fetch( `${ server.baseUrl }/${ file }`, { method, headers: range ? { range } : {} } );
			const { status, headers } = answer;

			return { status, range: headers.get( 'content-range' ), length: Number( headers.get( 'content-length' ) ), body: new Uint8Array( await answer.arrayBuffer() ) };

		};

		try {

			const whole = await get( 'small.bin' );
			assert.equal( whole.status, 200 );
			assert.equal( whole.range, null );
			assert.deepEqual( whole.body, bytes );

			for ( const [ range, from, to ] of [[ 'bytes=0-0', 0, 0 ], [ 'bytes=100-1999', 100, 1999 ], [ 'bytes=2900-', 2900, 2999 ], [ 'bytes=2900-9999', 2900, 2999 ], [ 'bytes=-12', 2988, 2999 ], [ 'bytes=-9999', 0, 2999 ]] ) {

				const part = await get( 'small.bin', range );
				assert.equal( part.status, 206, range );
				assert.equal( part.range, `bytes ${ from }-${ to }/3000`, range );
				assert.deepEqual( part.body, bytes.slice( from, to + 1 ), range );

			}

			for ( const range of [ 'bytes=3000-', 'bytes=-0' ] ) {

				const none = await get( 'small.bin', range );
				assert.equal( none.status, 416, range );
				assert.equal( none.range, 'bytes */3000', range );

			}

			// Anything else is allowed to be answered with the whole file.
			for ( const range of [ 'bytes=-', 'bytes=0-1,5-6', 'lines=1-2' ] ) assert.equal( ( await get( 'small.bin', range ) ).status, 200, range );

			const head = await get( 'small.bin', undefined, 'HEAD' );
			assert.equal( head.length, 3000 );
			assert.equal( head.body.length, 0 );

			assert.equal( ( await get( 'empty.bin' ) ).status, 200 );
			assert.equal( ( await get( 'nothing.bin' ) ).status, 404 );

			if ( sparse ) {

				const end = await get( 'big.bin', 'bytes=-10' );
				assert.equal( end.range, `bytes ${ size - 10 }-${ size - 1 }/${ size }` );
				assert.deepEqual( end.body, bytes.slice( 0, 10 ) );

			}

		} finally {

			await server.close();
			rmSync( folder, { recursive: true, force: true } );

		}

	} );

} );

describe( 'Rusty3JS CaptureServer Ordered Ingest', () => {

	it( 'reorders out-of-order concurrent binary HTTP POSTs strictly by x-seq', async () => {

		const tmp = mkdtempSync( path.join( os.tmpdir(), 'rusty3js-capture-' ) );
		const fakeMp4 = path.join( tmp, 'out.mp4' );
		const server = new CaptureServer( { outputPath: fakeMp4 } );

		try {

			const url = await server.start();
			// Intentionally send seq 2, then seq 0, then seq 1 concurrently
			const p2 = fetch( url, { method: 'POST', headers: { 'x-seq': '2' }, body: Buffer.from( 'CCC' ) } );
			await new Promise( ( r ) => setTimeout( r, 15 ) );
			const p0 = fetch( url, { method: 'POST', headers: { 'x-seq': '0' }, body: Buffer.from( 'AAA' ) } );
			const p1 = fetch( url, { method: 'POST', headers: { 'x-seq': '1' }, body: Buffer.from( 'BBB' ) } );

			const responses = await Promise.all( [ p0, p1, p2 ] );
			for ( const r of responses ) assert.equal( r.status, 200 );

			const stats = await server._ingest.close();
			await server.close();

			assert.equal( stats.chunks, 3 );
			assert.equal( stats.totalBytes, 9 );
			assert.equal( readFileSync( server.h264Path, 'utf8' ), 'AAABBBCCC' );

		} finally {

			await server.close();
			rmSync( tmp, { recursive: true, force: true } );

		}

	} );

} );
