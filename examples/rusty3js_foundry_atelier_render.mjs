#!/usr/bin/env node
/**
 * Rusty3JS v0.10.0 "Push to the Limits" render driver for
 * `examples/rusty3js_foundry_atelier_showcase.html`.
 *
 * Steps (strictly one headless Chrome GPU job at a time):
 *   node --import ./test/rusty3js/loader.mjs examples/rusty3js_foundry_atelier_render.mjs prep  [--seconds 8] [--fps 30]
 *     -> pre-fetches the 2K CC0 Poly Haven scans + HDRI into .rusty3js-cache/studio-pack
 *        and writes the synth soundtrack WAV + its per-frame envelope JSON (drives the page).
 *   node bin/rusty3js-render.mjs stills|video "/examples/rusty3js_foundry_atelier_showcase.html?..." ...
 *   node --import ./test/rusty3js/loader.mjs examples/rusty3js_foundry_atelier_render.mjs mux <silent.mp4> <out.mp4>
 *     -> muxes the soundtrack with AudioTrackMuxer.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { muxAudioVideo, probeMedia } from './jsm/offline/AudioTrackMuxer.js';
import { scoreMovieBlueprint } from './jsm/offline/BlueprintAudioScorer.js';
import { downloadStudioPack } from './jsm/scene/StudioAssetLibrary.js';

const REPO_ROOT = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), '..' );
const PACK_DIR = path.join( REPO_ROOT, '.rusty3js-cache', 'studio-pack' );
const WAV_PATH = path.join( PACK_DIR, 'limits_soundtrack.wav' );
const ENVELOPE_PATH = path.join( PACK_DIR, 'limits_audio.json' );

const MATERIALS = [ 'concrete_floor_worn_001', 'WEATHERED_CONCRETE', 'AGED_BRICK_WALL', 'DARK_WALNUT_PLANKS', 'RUSTY_STEEL', 'HAMMERED_IRON', 'BRUSHED_METAL' ];
const HDRIS = [ 'FOUNDRY_WORKSHOP' ];
const BPM = 120;
const SEED = 1010;
// The robot's spoken line: the formant voice in the WAV and the 2D face visemes both read this one cue.
const DIALOGUE = [ { speaker: 'FORGE_BOT', text: 'real scans, real fire, no plastic', start: 2.1, duration: 2.5 } ];
const WAVE_POINTS = 96;

const argv = process.argv.slice( 2 );
const opt = ( flag, fallback ) => {

	const i = argv.indexOf( flag );
	return i >= 0 && argv[ i + 1 ] ? argv[ i + 1 ] : fallback;

};

async function prep() {

	const seconds = Number( opt( '--seconds', '8' ) );
	const fps = Number( opt( '--fps', '30' ) );

	const pack = await downloadStudioPack( MATERIALS, { outDir: PACK_DIR, resolution: '2k', hdris: HDRIS, timeoutMs: 180000 } );
	const sources = [ ...Object.values( pack.materials ), ...Object.values( pack.hdris ) ].map( ( m ) => `${ m.assetId }:${ m.source }` );
	console.log( `[prep] studio pack -> ${ pack.manifestPath }\n       ${ sources.join( '\n       ' ) }` );

	if ( sources.some( ( s ) => s.endsWith( 'procedural_fallback' ) ) ) throw new Error( 'A CC0 scan fell back to procedural; refusing to render a fake "scanned" showcase.' );

	const score = scoreMovieBlueprint(
		{ title: 'Rusty3JS v0.10.0 Limits', fps, durationSeconds: seconds, cast: [ { id: 'FORGE_BOT' } ], dialogue: DIALOGUE },
		{ duration: seconds, musicStyle: 'CINEMA_PULSE', bpm: BPM, ambientPreset: null, includeVoiceoverSynth: true, voiceoverGain: 0.8, seed: SEED, outputPath: WAV_PATH }
	);

	// Per-video-frame RMS + an oscilloscope trace of the real mixed track, so the page animates to what the viewer hears.
	const frames = Math.round( seconds * fps );
	const spf = score.sampleRate / fps;
	const mono = ( i ) => 0.5 * ( score.left[ i ] + score.right[ i ] );
	const rms = [];
	const wave = [];
	let peak = 1e-9;

	for ( let f = 0; f < frames; f ++ ) {

		const a = Math.floor( f * spf );
		const b = Math.min( score.left.length, Math.floor( ( f + 1 ) * spf ) );
		let sum = 0;
		for ( let i = a; i < b; i ++ ) sum += mono( i ) * mono( i );
		const v = Math.sqrt( sum / Math.max( 1, b - a ) );
		rms.push( v );
		peak = Math.max( peak, v );
		for ( let k = 0; k < WAVE_POINTS; k ++ ) wave.push( Number( mono( Math.min( b - 1, a + Math.floor( k * ( b - a ) / WAVE_POINTS ) ) ).toFixed( 3 ) ) );

	}

	const beats = [];
	for ( let t = 0; t < seconds; t += 60 / BPM ) beats.push( Number( t.toFixed( 4 ) ) );

	await fs.writeFile( ENVELOPE_PATH, JSON.stringify( { fps, frames, bpm: BPM, seconds, dialogue: DIALOGUE, wavePoints: WAVE_POINTS, peak: score.peak, rms: rms.map( ( v ) => Number( ( v / peak ).toFixed( 4 ) ) ), beats, wave } ) );
	console.log( `[prep] soundtrack ${ seconds }s @ ${ BPM } BPM + ${ score.voiceoverLineCount } voice line(s), peak ${ score.peak.toFixed( 3 ) } -> ${ WAV_PATH }\n[prep] envelope (${ frames } frames) -> ${ ENVELOPE_PATH }` );

}

async function mux() {

	const [ , silentPath, outPath ] = argv;
	if ( ! silentPath || ! outPath ) throw new Error( 'Usage: mux <silent.mp4> <out.mp4>' );

	const res = muxAudioVideo( {
		videoPath: path.resolve( silentPath ),
		audioTracks: [ { path: WAV_PATH } ],
		outputPath: path.resolve( outPath ),
		videoCopy: true,
		shortest: true,
		faststart: true
	} );
	const probe = probeMedia( res.outputPath );
	console.log( `[mux] ${ res.outputPath } (${ probe.width }x${ probe.height } ${ probe.fps } fps, ${ probe.duration.toFixed( 2 ) }s, video=${ probe.videoCodec }, audio=${ probe.audioCodec })` );

}

const commands = { prep, mux };

if ( ! commands[ argv[ 0 ] ] ) {

	console.error( 'Usage: node --import ./test/rusty3js/loader.mjs examples/rusty3js_foundry_atelier_render.mjs prep [--seconds 8] [--fps 30] | mux <silent.mp4> <out.mp4>' );
	process.exit( 2 );

}

await commands[ argv[ 0 ] ]();
