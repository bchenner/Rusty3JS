/**
 * Universal Rust/WebAssembly acceleration bridge for Rusty3JS CPU-bound kernels.
 *
 * - In Node.js, lazily instantiates `rusty3js_core.wasm` synchronously via `process.getBuiltinModule('node:fs')`
 *   with zero static Node imports (100% browser bundler compatible with esbuild, Vite, and Rollup).
 * - In browsers, call `await initRustyWasm()` (or pass custom WASM bytes/URL) to enable acceleration.
 * - Whenever WASM is not yet loaded or explicitly disabled via `setRustyWasmEnabled(false)`, every
 *   wrapper returns `null` so Rusty3JS modules fall back transparently to their pure-JS implementations.
 *
 * @module RustyWasmCore
 */

// Largest typed array handed to a geometry kernel. Bigger inputs stay in JavaScript, because the
// kernel's own tables must also fit in 4 GB of linear memory.
const MAX_KERNEL_FLOATS = 1 << 26;

let _exports = null;
let _wasmEnabled = true;
let _autoInitAttempted = false;
let _initPromise = null;

const _linkOrders = new WeakMap(); // see _orderLinks()

const KERNEL_NAMES = Object.freeze( [
	'compare_frames',
	'structural_similarity',
	'difference_map',
	'measure_brightness',
	'count_scopes',
	'measure_light',
	'spectra',
	'render_notes',
	'pcm16',
	'play_source',
	'add_room',
	'spread_points',
	'terrain',
	'mountains',
	'slide_down',
	'plant_trees',
	'subdivide',
	'smooth_taubin',
	'displace_fbm',
	'smooth_normals',
	'xpbd_step_cloth',
	'xpbd_step_rigid_bodies',
	'bake_probes',
	'sdf_sample_grid',
	'sdf_mesh_surface_nets',
	'bake_mesh_ao_bent_thickness',
	'bake_high_to_low_normal',
	'seamless_maps',
	'track_points',
	'subject_matte',
	'fracture_box',
	'colour_stats',
	'match_colours',
	'sort_by_depth',
	'pack_splats',
	'smart_maps',
	'step_fluid_smoke_2d',
	'place_triangles',
	'square_picture',
	'sah_tree',
	'leaf_triangles',
	'synthesize_micro_pbr',
	'decompose_image_to_pbr',
	'weld_vertices_f32',
	'creased_normals_f32',
	'exr_block_f32',
	'exr_block_f16',
	'exr_unpiz_block',
	'exr_unzip_block',
	'inflate_raw',
	'unwrap_check_chart',
	'unwrap_lscm',
	'group_half_edges',
	'edge_split',
	'voxelize_triangles',
	'flood_fill_air',
	'vox_quads',
	'vox_mesh',
	'obj_count',
	'obj_parse',
	'parse_numbers',
	'parse_triples',
	'parse_facets',
	'print_rows',
	'convex_hull',
	'is_solid',
	'fill_solid',
	'lattice_deform',
	'tangents',
	'point_normals',
	'turn_normals',
	'group_links',
	'group_points',
	'weld_points',
	'hdr_rows'
] );

/**
 * Attempts synchronous WASM instantiation in Node.js using `process.getBuiltinModule('node:fs')`.
 *
 * @private
 * @return {boolean} `true` if the WASM instance is ready.
 */
function _trySyncNodeInit() {

	if ( _exports !== null ) return true;
	if ( _autoInitAttempted ) return false;

	_autoInitAttempted = true;

	try {

		if ( typeof process === 'undefined' || ! process.versions || ! process.versions.node ) {

			return false;

		}

		if ( typeof process.getBuiltinModule !== 'function' ) {

			return false;

		}

		const fs = process.getBuiltinModule( 'node:fs' );
		if ( ! fs || typeof fs.readFileSync !== 'function' ) return false;

		const wasmUrl = new URL( './rusty3js_core.wasm', import.meta.url );
		const bytes = fs.readFileSync( wasmUrl );
		const mod = new WebAssembly.Module( bytes );
		const inst = new WebAssembly.Instance( mod, {} );
		_exports = inst.exports;
		return true;

	} catch {

		return false;

	}

}

/**
 * Returns active WASM exports when enabled and initialized, or `null` to trigger JS fallback.
 *
 * @private
 * @return {?Object} WebAssembly exports object or `null`.
 */
function _getExports() {

	if ( ! _wasmEnabled ) return null;
	if ( _exports !== null ) return _exports;
	if ( _trySyncNodeInit() ) return _exports;
	return null;

}

/**
 * Initializes the Rusty3JS Rust/WebAssembly acceleration module asynchronously.
 * Safe to call multiple times; resolves immediately if already loaded.
 *
 * @param {(string|URL|ArrayBuffer|Uint8Array|Response)} [source] - Optional WASM URL, bytes, or Fetch Response.
 * @return {Promise<boolean>} Resolves to `true` if Rust/WASM acceleration is ready.
 */
async function initRustyWasm( source ) {

	if ( _exports !== null ) return true;

	if ( _initPromise !== null && source === undefined ) {

		return _initPromise;

	}

	const task = ( async () => {

		if ( source === undefined && _trySyncNodeInit() ) {

			return true;

		}

		let bytes = null;

		if ( source instanceof Uint8Array ) {

			bytes = source;

		} else if ( source instanceof ArrayBuffer ) {

			bytes = new Uint8Array( source );

		} else if ( typeof Response !== 'undefined' && source instanceof Response ) {

			if ( typeof WebAssembly.instantiateStreaming === 'function' ) {

				try {

					const streamed = await WebAssembly.instantiateStreaming( source, {} );
					_exports = streamed.instance.exports;
					return true;

				} catch {

					bytes = new Uint8Array( await source.arrayBuffer() );

				}

			} else {

				bytes = new Uint8Array( await source.arrayBuffer() );

			}

		} else {

			const url = source !== undefined ? source : new URL( './rusty3js_core.wasm', import.meta.url );

			if ( typeof process !== 'undefined' && process.versions && process.versions.node ) {

				const fsSpec = 'node:fs/promises';
				const fsPromises = await import( fsSpec );
				bytes = new Uint8Array( await fsPromises.readFile( url ) );

			} else if ( typeof fetch === 'function' ) {

				const resp = await fetch( url );
				if ( ! resp.ok ) throw new Error( `RustyWasmCore: Failed to fetch WASM binary (${ resp.status }).` );

				if ( typeof WebAssembly.instantiateStreaming === 'function' ) {

					try {

						const streamed = await WebAssembly.instantiateStreaming( resp, {} );
						_exports = streamed.instance.exports;
						return true;

					} catch {

						// Fall back to ArrayBuffer when MIME type is not application/wasm
						const resp2 = await fetch( url );
						bytes = new Uint8Array( await resp2.arrayBuffer() );

					}

				} else {

					bytes = new Uint8Array( await resp.arrayBuffer() );

				}

			}

		}

		if ( bytes !== null ) {

			const instantiated = await WebAssembly.instantiate( bytes, {} );
			_exports = instantiated.instance.exports;
			return true;

		}

		return false;

	} )();

	if ( source === undefined ) _initPromise = task;

	try {

		return await task;

	} catch {

		if ( source === undefined ) _initPromise = null;
		return false;

	}

}

/**
 * Enables or disables Rust/WASM dispatch at runtime (useful for A/B benchmarks and fallback testing).
 *
 * @param {boolean} enabled - `true` to use Rust/WASM when loaded, `false` to force pure JS fallback.
 */
function setRustyWasmEnabled( enabled ) {

	_wasmEnabled = Boolean( enabled );

}

/**
 * Returns whether Rust/WASM acceleration is currently active and enabled.
 *
 * @return {boolean} `true` if Rust/WASM kernels are active.
 */
function isRustyWasmReady() {

	return _getExports() !== null;

}

/**
 * Returns diagnostic metadata about the Rusty3JS Rust/WASM runtime.
 *
 * @return {{ ready: boolean, enabled: boolean, version: number, memoryBytes: number, kernels: ReadonlyArray<string> }} Runtime diagnostics.
 */
function getRustyWasmInfo() {

	const exp = _wasmEnabled ? _getExports() : _exports;

	return {
		ready: _exports !== null,
		enabled: _wasmEnabled,
		version: exp && typeof exp.rusty3js_wasm_version === 'function' ? exp.rusty3js_wasm_version() : 0,
		memoryBytes: exp && exp.memory ? exp.memory.buffer.byteLength : 0,
		kernels: KERNEL_NAMES
	};

}

/**
 * Allocates a temporary buffer in WASM linear memory, ensuring non-zero allocation.
 *
 * @private
 * @param {Object} exp - WASM exports.
 * @param {number} byteLength - Byte size.
 * @return {number} Linear memory pointer.
 */
function _alloc( exp, byteLength ) {

	const size = Math.max( 8, byteLength );
	const ptr = exp.wasm_alloc( size ) >>> 0; // above 2 GB it comes as a negative number

	if ( ! ptr ) {

		throw new Error( `RustyWasmCore: Failed to allocate ${ size } bytes in WASM linear memory.` );

	}

	return ptr;

}

/**
 * Frees a temporary buffer allocated via `_alloc`.
 *
 * @private
 * @param {Object} exp - WASM exports.
 * @param {number} ptr - Linear memory pointer.
 * @param {number} byteLength - Byte size originally passed to `_alloc`.
 */
function _dealloc( exp, ptr, byteLength ) {

	if ( ptr ) {

		exp.wasm_dealloc( ptr, Math.max( 8, byteLength ) );

	}

}

/**
 * Returns `true` when `buf` is a byte-typed RGBA buffer (`Uint8Array` or `Uint8ClampedArray`).
 *
 * @private
 * @param {any} buf - Candidate pixel buffer.
 * @return {boolean} `true` for 8-bit unsigned typed arrays.
 */
function _isU8Buffer( buf ) {

	return buf instanceof Uint8Array || buf instanceof Uint8ClampedArray;

}

/**
 * The bytes of an array, or `null` if it has other numbers or not enough of them.
 *
 * @private
 * @param {any} buf - Candidate pixel buffer.
 * @param {number} length - How many bytes to take.
 * @return {?Uint8Array} A view of the bytes.
 */
function _asBytes( buf, length ) {

	return _isU8Buffer( buf ) && buf.length >= length ? new Uint8Array( buf.buffer, buf.byteOffset, length ) : null;

}

/**
 * Compares the colours of two frames of bytes (Schrimp, `smp/metrics.smp`), for `FrameQualityMetrics.js`.
 *
 * @param {Uint8Array|Uint8ClampedArray} rgbaA - First RGBA buffer.
 * @param {Uint8Array|Uint8ClampedArray} rgbaB - Second RGBA buffer.
 * @param {number} [threshold=2] - How much a pixel may differ in each colour without being a changed one.
 * @param {boolean} [includeAlpha=false] - Whether to compare alpha as well.
 * @return {?{ squares: number, sum: number, maxAbsDiff: number, changedPixels: number }} The sums of the squared and of
 * the absolute differences, the largest one and the number of changed pixels, or `null` when JavaScript must do it.
 */
function wasmCompareFrames( rgbaA, rgbaB, threshold = 2, includeAlpha = false ) {

	const a = _asBytes( rgbaA, rgbaA.length ), b = _asBytes( rgbaB, rgbaA.length ), out = new Float64Array( 4 );
	if ( a === null || b === null ) return null;
	if ( _runOnArrays( _getExports(), 'compare_frames', [ a, b, out ], [ out ], Math.min( 255, Math.floor( threshold ) ), includeAlpha ? 1 : 0 ) !== 1 ) return null;
	return { squares: out[ 0 ], sum: out[ 1 ], maxAbsDiff: out[ 2 ], changedPixels: out[ 3 ] };

}

/**
 * Structural similarity of the brightness (Rec. 709) of two frames of bytes, after Wang et al. (Schrimp,
 * `smp/metrics.smp`), for `FrameQualityMetrics.js`.
 *
 * @param {Uint8Array|Uint8ClampedArray} rgbaA - First RGBA buffer.
 * @param {Uint8Array|Uint8ClampedArray} rgbaB - Second RGBA buffer.
 * @param {number} width - Frame width.
 * @param {number} height - Frame height.
 * @param {number} windowSize - Window size.
 * @param {number} stride - Stride.
 * @param {number} k1 - SSIM K1 constant.
 * @param {number} k2 - SSIM K2 constant.
 * @param {number} dynamicRange - Dynamic range L.
 * @return {?{ ssim: number, minBlockSSIM: number, blocksEvaluated: number }} Result or `null`.
 */
function wasmComputeSSIM( rgbaA, rgbaB, width, height, windowSize, stride, k1, k2, dynamicRange ) {

	const a = _asBytes( rgbaA, width * height * 4 ), b = _asBytes( rgbaB, width * height * 4 ), out = new Float64Array( 3 );
	if ( a === null || b === null ) return null;
	if ( _runOnArrays( _getExports(), 'structural_similarity', [ a, b, out ], [ out ], width, height, windowSize, stride, ( k1 * dynamicRange ) ** 2, ( k2 * dynamicRange ) ** 2 ) !== 1 ) return null;
	return { ssim: out[ 0 ], minBlockSSIM: out[ 1 ], blocksEvaluated: out[ 2 ] };

}

/**
 * Shows the largest difference of each pixel of two frames of bytes as a colour (Schrimp, `smp/metrics.smp`), for
 * `FrameQualityMetrics.js`.
 *
 * @param {Uint8Array|Uint8ClampedArray} rgbaA - First RGBA buffer.
 * @param {Uint8Array|Uint8ClampedArray} rgbaB - Second RGBA buffer.
 * @param {Uint8ClampedArray} colours - RGBA colours for the differences from 0 to 255.
 * @return {?Uint8ClampedArray} Heatmap RGBA buffer or `null`.
 */
function wasmComputeDiffHeatmap( rgbaA, rgbaB, colours ) {

	const a = _asBytes( rgbaA, rgbaA.length ), b = _asBytes( rgbaB, rgbaA.length );
	if ( a === null || b === null ) return null;
	const out = new Uint32Array( a.length / 4 );
	return _runInto( _getExports(), 'difference_map', [ a, b, new Uint32Array( colours.buffer, colours.byteOffset, 256 ) ], [ out ] ) === 1 ? new Uint8ClampedArray( out.buffer ) : null;

}

/**
 * Mean and standard deviation of the brightness (Rec. 709, from 0 to 1) of a frame of bytes (Schrimp,
 * `smp/metrics.smp`), for `FrameQualityMetrics.js`.
 *
 * @param {Uint8Array|Uint8ClampedArray} rgba - RGBA buffer.
 * @param {number} width - Frame width.
 * @param {number} height - Frame height.
 * @param {number} [stride=1] - Sampling stride.
 * @return {?{ meanLuma: number, stdLuma: number, finiteCount: number }} Result or `null`.
 */
function wasmDetectBlank( rgba, width, height, stride = 1 ) {

	const frame = _asBytes( rgba, width * height * 4 ), out = new Float64Array( 4 );
	if ( frame === null || _runOnArrays( _getExports(), 'measure_brightness', [ frame, out ], [ out ], width, height, stride ) !== 1 ) return null;
	const [ first, sum, squares, finiteCount ] = out;
	const mean = sum / finiteCount; // of the differences from the first pixel, in units of the kernel
	return { meanLuma: ( first + mean ) / 2550000, stdLuma: Math.sqrt( Math.max( 0, squares / finiteCount - mean * mean ) ) / 2550000, finiteCount };

}

/**
 * Counts how the colours of a frame of bytes are spread, for `ColorGradingScopes.js` (Schrimp, `smp/scopes.smp`).
 *
 * @param {Uint8Array|Uint8ClampedArray} rgba - RGBA pixel buffer.
 * @param {number} width - Frame width.
 * @param {number} height - Frame height.
 * @param {Object} settings - What to count.
 * @param {number} settings.stride - Every how many pixels to take one, in rows and in columns.
 * @param {number} settings.bins - Number of brightness steps for the whole frame.
 * @param {number} settings.columns - Columns of the waveform.
 * @param {number} settings.waveBins - Number of brightness steps for each of them.
 * @param {number} settings.paradeColumns - Columns of the parade.
 * @param {number} settings.size - Width and height of the vectorscope.
 * @param {Float32Array} settings.shown - How bright each byte is on the screen, from 0 to 255.
 * @param {Float32Array} settings.light - How much light it gives as red, as green and as blue: together at most 1.
 * @param {boolean} settings.isLinear - Whether `shown` is other than the bytes themselves.
 * @return {?{ bytes: Uint32Array, parade: Uint32Array, waves: Uint32Array, ranges: Float32Array, levels: Uint32Array, cells: Uint32Array, stops: Uint32Array, sums: Float64Array }}
 * The counts: 256 for each colour, the same for each column of the parade, `waveBins` for each column of the waveform
 * and its lowest and highest brightness (up to 255), `bins` for the frame, `size * size` for blue-yellow and red-green, and 512
 * for the logarithm of the light. `sums` are the sum and the maximum of the chroma (at most 127.5), the numbers of clipped,
 * crushed, warm and skin-like pixels, and the least and the most light. `null` when JavaScript must do it.
 */
function wasmCountScopes( rgba, width, height, { stride, bins, columns, waveBins, paradeColumns, size, shown, light, isLinear } ) {

	if ( ! _isU8Buffer( rgba ) ) return null;

	const frame = _asPixels( rgba, width * height );
	const bytes = new Uint32Array( 768 ), parade = new Uint32Array( 768 * paradeColumns ), waves = new Uint32Array( waveBins * columns ), ranges = new Float32Array( 2 * columns );
	const levels = new Uint32Array( bins ), cells = new Uint32Array( size * size ), stops = new Uint32Array( 512 ), sums = new Float64Array( 8 );
	const results = [ bytes, parade, waves, ranges, levels, cells, stops, sums ];

	if ( _runOnArrays( _getExports(), 'count_scopes', [ frame, shown, light, ...results ], results, width, height, stride, size, isLinear ? 1 : 0 ) !== 1 ) return null;
	return { bytes, parade, waves, ranges, levels, cells, stops, sums };

}

/**
 * Measures the light of a frame of bytes, for `LightingMetrics.js` (Schrimp, `smp/lighting.smp`).
 *
 * @param {Uint8Array|Uint8ClampedArray} rgba - RGBA buffer.
 * @param {number} width - Frame width.
 * @param {number} height - Frame height.
 * @param {Object} settings - What to measure.
 * @param {number} settings.stride - Every how many pixels to take one, in rows and in columns.
 * @param {?Uint8Array} settings.mask - One byte for each pixel, not 0 for the subject; `null` for the middle.
 * @param {?Uint8Array} settings.normals - RGBA normals to split the subject into its lit and its shaded part, or `null`.
 * @param {Array<number>} settings.direction - Where the light comes from, of length 1.
 * @param {Float64Array} settings.light - How much linear light each byte gives as red, as green and as blue.
 * @param {Float64Array} settings.shown - The same for the brightness on the screen.
 * @param {Float64Array} settings.plain - How bright each byte is on the screen.
 * @param {number} settings.clip - The lowest byte that counts as clipped.
 * @param {Uint32Array} settings.bins - Gets the number of pixels for 1024 steps of brightness.
 * @param {Float64Array} settings.reds - Gets how much more red than blue they are.
 * @return {?Float64Array} The numbers of pixels: all, subject, background, lit, shaded, clipped and crushed; the median
 * of the light of the lit and of the shaded part; its 85th, 20th and 50th percentile for the subject and the 50th for
 * the background; the 5th and the 99th of the brightness of all; the 25th and the 75th of their light. `null` when
 * JavaScript must do it.
 */
function wasmMeasureLight( rgba, width, height, { stride, mask, normals, direction, light, shown, plain, clip, bins, reds } ) {

	const count = width * height;
	if ( ! _isU8Buffer( rgba ) || ( mask !== null && ! _isU8Buffer( mask ) ) || ( normals !== null && ! _isU8Buffer( normals ) ) ) return null;

	const out = new Float64Array( 17 );
	const arrays = [ _asPixels( rgba, count ), mask === null ? new Uint8Array( 0 ) : _asBytes( mask, count ), normals === null ? new Uint32Array( 0 ) : _asPixels( normals, count ), light, shown, plain, bins, reds, out ];

	return _runOnArrays( _getExports(), 'measure_light', arrays, [ bins, reds, out ], width, height, stride, clip, ...direction ) === 1 ? out : null;

}

/**
 * Looks at the loudness and the frequencies of pieces of a sound (Schrimp, `smp/spectra.smp`), for `AudioSpectra.js`.
 *
 * @param {Float32Array} samples - The sound.
 * @param {Float32Array} window - What to multiply each piece by. Its length, a power of two, is that of a piece.
 * @param {Int32Array} starts - The first sample of each piece.
 * @param {Uint32Array} edges - The first frequency of each band and the end of the last one, in waves per piece.
 * @param {boolean} loud - Whether to compare loudness and not amplitudes.
 * @return {?Float32Array} For each piece the sum of squares and the peak, then the power in each band, then how much the
 * frequencies in each band got stronger. `null` when the kernel did not run.
 */
function wasmMeasureSpectra( samples, window, starts, edges, loud ) {

	const out = new Float32Array( starts.length * 2 * edges.length );
	return _runInto( _getExports(), 'spectra', [ samples, window, starts, edges ], [ out ], loud ? 1 : 0 ) === 1 ? out : null;

}

/**
 * Plays the notes of a soundtrack (Schrimp, `smp/sound.smp`), for `generateSynthTrack()` in `AudioTrackMuxer.js`.
 *
 * @param {Float64Array} notes - 20 numbers for each note, explained in `smp/sound.smp`.
 * @param {number} count - How many samples to make.
 * @param {number} seed - Unsigned 32-bit seed of the noise.
 * @param {number} fade - The samples of the fade at the end.
 * @return {?{ left: Float32Array, right: Float32Array, mono: Float32Array }} The sound, or `null`.
 */
function wasmRenderNotes( notes, count, seed, fade ) {

	const [ left, right, mono ] = [ 0, 0, 0 ].map( () => new Float32Array( count ) );
	return _runInto( _getExports(), 'render_notes', [ notes ], [ left, right, mono ], seed, fade ) === 1 ? { left, right, mono } : null;

}

/**
 * Writes the samples of two channels in turns as 16-bit numbers (Schrimp, `smp/sound.smp`), for `encodeWavBuffer()`.
 *
 * @param {Float32Array} left - Left channel samples.
 * @param {Float32Array} right - Right channel samples.
 * @param {Int16Array} out - Receives the numbers.
 * @return {boolean} Whether the kernel ran.
 */
function wasmPcm16( left, right, out ) {

	return _runInto( _getExports(), 'pcm16', [ left, right ], [ out ] ) === 1;

}

/**
 * Mixes moving sounds and the room around them (Schrimp, `smp/mixer.smp`), for `mixSpatialAudioScene()` in
 * `SpatialAudioMixer.js`. The mix stays in WASM memory until all sources are in it.
 *
 * @param {Array<{ samples: Float32Array, blocks: Float64Array, first: number, share: number, loop: boolean }>} sources - Each
 * sound, 8 numbers for each 64 samples of the mix, which are explained in `smp/mixer.smp`, the sample of the mix where it
 * starts, how much of it goes to the room, and whether it starts again after its end.
 * @param {number} count - How many samples to make.
 * @param {?{ delays: Uint32Array, from: number, to: number, keep: number, gain: number }} room - Six delays for the left and
 * six for the right side, the first and the end of the samples with sound, how much of an echo comes back, and its loudness.
 * @return {?{ left: Float32Array, right: Float32Array }} The mix, or `null`.
 */
function wasmMixSources( sources, count, room ) {

	const exp = _getExports();
	const length = count + 64, bytes = length * 4; // the last block can go on after the end
	if ( ! exp || typeof exp.play_source !== 'function' || length > MAX_KERNEL_FLOATS / 4 ) return null;

	const mix = _alloc( exp, 4 * bytes );
	const [ left, right, roomL, roomR ] = [ 0, 1, 2, 3 ].map( ( i ) => [ mix + i * bytes, length ] );

	try {

		new Float32Array( exp.memory.buffer, mix, 4 * length ).fill( 0 );

		for ( const { samples, blocks, first, share, loop } of sources ) {

			const size = blocks.byteLength + samples.byteLength, ptr = _alloc( exp, size );

			try {

				new Float64Array( exp.memory.buffer, ptr, blocks.length ).set( blocks );
				new Float32Array( exp.memory.buffer, ptr + blocks.byteLength, samples.length ).set( samples );
				if ( exp.play_source( ptr + blocks.byteLength, samples.length, ptr, blocks.length, ...left, ...right, ...roomL, ...roomR, first, share, loop ? 1 : 0 ) !== 1 ) return null;

			} finally {

				_dealloc( exp, ptr, size );

			}

		}

		if ( room !== null ) {

			const ptr = _alloc( exp, 48 );

			try {

				new Uint32Array( exp.memory.buffer, ptr, 12 ).set( room.delays );
				exp.add_room( ...roomL, ...roomR, ptr, 6, ...left, room.from, room.to, room.keep, room.gain );
				exp.add_room( ...roomR, ...roomL, ptr + 24, 6, ...right, room.from, room.to, room.keep, room.gain );

			} finally {

				_dealloc( exp, ptr, 48 );

			}

		}

		return { left: new Float32Array( exp.memory.buffer, left[ 0 ], count ).slice(), right: new Float32Array( exp.memory.buffer, right[ 0 ], count ).slice() };

	} finally {

		_dealloc( exp, mix, 4 * bytes );

	}

}

/**
 * Spreads points that keep a distance from each other over a rectangle (Schrimp, `smp/scatter.smp`), for
 * `poissonDiskSample()` in `ProceduralScatter.js`.
 *
 * @param {number} minX - Lowest x.
 * @param {number} maxX - Highest x.
 * @param {number} minZ - Lowest z.
 * @param {number} maxZ - Highest z.
 * @param {number} minDistance - The distance to keep.
 * @param {number} maxPoints - The most points to make, or `Infinity`.
 * @param {number} k - How many places to try around a point.
 * @param {number} seed - Unsigned 32-bit seed.
 * @return {?Float64Array} x and z of each point, or `null`.
 */
function wasmPoissonDiskSample2D( minX, maxX, minZ, maxZ, minDistance, maxPoints, k, seed ) {

	// More points than fit into the area
	const room = Math.ceil( ( maxX - minX ) * ( maxZ - minZ ) / ( minDistance * minDistance ) * 1.35 ) + 64;
	const most = Math.min( Math.floor( maxPoints ), room );
	if ( ! ( most > 0 && most <= 2000000 ) ) return null;

	const points = new Float64Array( most * 2 );
	const count = _runInto( _getExports(), 'spread_points', [], [ points ], minX, minZ, maxX, maxZ, minDistance, k, seed );
	return count > 0 ? points.slice( 0, count * 2 ) : null;

}

/**
 * Makes the points, normals and colors of a terrain (Schrimp, `smp/terrain.smp`), for `TerrainGenerator.js`.
 *
 * @param {Object} params - The settings of `buildTerrain()` with all defaults filled in, the three seeds and `palette`,
 * six linear RGB colors from deep water to snow.
 * @return {?{ heights: Float32Array, positions: Float32Array, normals: Float32Array, uvs: Float32Array, altitudes: Float32Array, slopes: Float32Array, colors: ?Float32Array, minHeight: number, maxHeight: number, radius: number }}
 * The surface, or `null`. `radius` is the distance of the farthest point from the middle of the bounding box.
 */
function wasmGenerateTerrainHeightfield( params ) {

	const cols = params.segmentsX + 1, rows = params.segmentsZ + 1, count = cols * rows;
	const colors = params.vertexColors && params.palette ? new Float32Array( count * 3 ) : null;
	const [ heights, positions, normals, uvs, altitudes, slopes ] = [ 1, 3, 3, 2, 1, 1 ].map( ( size ) => new Float32Array( count * size ) );
	const range = new Float64Array( 3 );
	const settings = Float64Array.of(
		params.width, params.depth, params.heightScale, params.frequency, params.lacunarity, params.gain, params.ridgeWeight,
		params.terraceSteps, params.terraceSharpness, params.plinthFlatness, params.plinthRadius, params.islandFalloff, params.seaLevel,
		params.rockSlopeStart, params.rockSlopeEnd, params.snowAltStart, params.snowAltEnd
	);

	const ran = _runInto(
		_getExports(), 'terrain', [ settings, params.palette ?? new Float32Array( 0 ) ],
		[ heights, positions, normals, uvs, altitudes, slopes, colors ?? new Float32Array( 0 ), range ],
		cols, rows, params.octaves, params.baseSeed, params.ridgeSeed, params.detailSeed
	);

	return ran === 1 ? { heights, positions, normals, uvs, altitudes, slopes, colors, minHeight: range[ 0 ], maxHeight: range[ 1 ], radius: range[ 2 ] } : null;

}

/**
 * The noise of a mountain range at every point of a square grid (Schrimp, `smp/mountains.smp`), for
 * `generators/TerrainGenerator.js`.
 *
 * @param {Float64Array} places - The coordinates of the grid lines, the same in x and z.
 * @param {number} octaves - How many layers of noise.
 * @param {Array<number>} settings - Offset in x and in z, plane, frequency, lacunarity, gain, erosion and warp.
 * @return {?Float64Array} The noise before its power curve, row by row, or `null`.
 */
function wasmMountainField( places, octaves, settings ) {

	const count = Math.ceil( octaves );

	// The kernel has 32 bits for the cells of the noise
	const farthest = Math.max( Math.abs( places[ 0 ] ), Math.abs( places[ places.length - 1 ] ) ) * Math.abs( settings[ 3 ] ) * Math.max( 1, settings[ 4 ] ) ** count;
	if ( ! ( count > 0 && farthest < 1e8 ) ) return null;

	const field = new Float64Array( places.length ** 2 );
	return _runInto( _getExports(), 'mountains', [ Float64Array.from( settings ), places ], [ field ], count ) === 1 ? field : null;

}

/**
 * Lets material slide down steep slopes (Schrimp, `smp/mountains.smp`), for `generators/TerrainGenerator.js`.
 *
 * @param {Float32Array} heights - The heights of a square grid. They change.
 * @param {number} width - Points per side.
 * @param {number} passes - How often to go over the grid.
 * @param {number} drop - How much higher than its neighbor a point can be.
 * @return {boolean} Whether the kernel ran.
 */
function wasmSlideDown( heights, width, passes, drop ) {

	return _runOnArrays( _getExports(), 'slide_down', [ heights ], [ heights ], width, Math.ceil( passes ), drop ) === 1;

}

/**
 * Finds places for trees on a terrain (Schrimp, `smp/mountains.smp`), for `generators/ForestGenerator.js`.
 *
 * @param {Float32Array} heights - The heights of the square grid.
 * @param {number} segments - Cells per side.
 * @param {number} count - How many trees.
 * @param {number} seed - Unsigned 32-bit seed.
 * @param {Array<number>} settings - Size of the ground, its lowest point and its span; lowest altitude, highest altitude
 * and lowest flatness of a tree; the frequency of the clearings; and the three offsets of the color drift.
 * @return {?{ count: number, places: Float64Array, drifts: Float32Array, states: Uint32Array }} x, y and z of each tree,
 * its color drift and the state of the random numbers after it, or `null`.
 */
function wasmPlantTrees( heights, segments, count, seed, settings ) {

	if ( ! ( count > 0 && count <= 8000000 ) ) return null;

	const places = new Float64Array( count * 3 ), drifts = new Float32Array( count ), states = new Uint32Array( count );
	const planted = _runInto( _getExports(), 'plant_trees', [ heights, Float64Array.from( settings ) ], [ places, drifts, states ], segments, seed );
	return planted > 0 ? { count: planted - 1, places, drifts, states } : null;

}

/**
 * Subdivision surfaces (Schrimp, `smp/modeling.smp`), for `subdivideMesh()` in `GeometryModifiers.js`, which documents
 * the texture coordinates.
 *
 * @param {Float32Array} positions - The points.
 * @param {Uint32Array} indices - The points of each triangle.
 * @param {number} levels - How often to subdivide.
 * @param {boolean} [quads=false] - Use the scheme of Catmull and Clark if there are triangles to join, not Loop's.
 * @param {?{ uvs: Float32Array, corners: ?Uint32Array, points: ?Uint32Array }} [texture=null] - Texture coordinates.
 * @param {?Object} [exp] - The exports of the WASM module to use instead of the own one.
 * @return {?{ positions: Float32Array, normals: Float32Array, uvs: ?Float32Array, indices: Uint32Array }} The vertices
 * and triangles, or `null` when the JavaScript version must run.
 */
function wasmSubdivideMesh( positions, indices, levels, quads = false, texture = null, exp = _getExports() ) {

	if ( ! exp || typeof exp.subdivide !== 'function' || indices.length === 0 ) return null;

	const none = new Uint32Array( 0 );
	const { uvs, corners, points } = texture || { uvs: none, corners: null, points: null };

	// The most that the result can have: no edge has two faces, and with `quads` every face is split at three corners
	let faces = indices.length / 3, edges = indices.length;
	let vertices = Math.max( positions.length / 3, uvs.length / 2 );

	for ( let i = 0; i < levels; i ++ ) {

		const sides = quads && i > 0 ? 4 : 3;
		vertices += edges + ( quads ? faces : 0 );
		edges = 2 * edges + sides * faces;
		faces *= quads ? sides : 4;

	}

	const inputs = [ positions, indices, uvs, corners || none, points || none ];
	const sizes = [ vertices * 3, vertices * 3, uvs.length > 0 ? vertices * 2 : 0, faces * ( quads ? 6 : 3 ), 2 ];
	const length = [ ...inputs.map( ( array ) => array.length ), ...sizes ].reduce( ( sum, size ) => sum + size );
	if ( ! ( length <= MAX_KERNEL_FLOATS * 4 ) ) return null;

	const ptr = _alloc( exp, length * 4 );

	try {

		const params = [], starts = [];
		let next = ptr;

		for ( const array of inputs ) {

			new array.constructor( exp.memory.buffer, next, array.length ).set( array );
			params.push( next, array.length );
			next += array.length * 4;

		}

		for ( const size of sizes ) {

			starts.push( next );
			params.push( next, size );
			next += size * 4;

		}

		if ( exp.subdivide( ...params, levels, quads ? 1 : 0 ) !== 1 ) return null;

		const { buffer } = exp.memory;
		const [ vertexCount, indexCount ] = new Uint32Array( buffer, starts[ 4 ], 2 );

		return {
			positions: new Float32Array( buffer, starts[ 0 ], vertexCount * 3 ).slice(),
			normals: new Float32Array( buffer, starts[ 1 ], vertexCount * 3 ).slice(),
			uvs: uvs.length > 0 ? new Float32Array( buffer, starts[ 2 ], vertexCount * 2 ).slice() : null,
			indices: new Uint32Array( buffer, starts[ 3 ], indexCount ).slice()
		};

	} finally {

		_dealloc( exp, ptr, length * 4 );

	}

}

/**
 * Taubin (1995) non-shrinking Laplacian mesh smoothing (Schrimp, `smp/modeling.smp`).
 *
 * @param {Float32Array} positions - Flat vertex positions (`vCount * 3`).
 * @param {Uint32Array} indices - Flat triangle indices (`iCount`).
 * @param {number} iterations - Number of `(lambda, mu)` fairing passes.
 * @param {number} lambda - Positive smoothing factor.
 * @param {number} mu - Negative inflation factor.
 * @param {boolean} [preserveBoundary=true] - Keep the vertices of open edges where they are.
 * @param {?Object} [exp] - The exports of the WASM module to use instead of the own one.
 * @return {?Float32Array} Smoothed vertex positions or `null`.
 */
function wasmSmoothTaubinMesh( positions, indices, iterations, lambda, mu, preserveBoundary = true, exp = _getExports() ) {

	const result = new Float32Array( positions );
	return _runOnArrays( exp, 'smooth_taubin', [ result, indices ], [ result ], iterations >>> 0, lambda, mu, preserveBoundary ? 1 : 0 ) === 1 ? result : null;

}

/**
 * Deterministic 3D fBm normal displacement (Schrimp, `smp/modeling.smp`).
 *
 * @param {Float32Array} positions - Flat vertex positions (`vCount * 3`).
 * @param {Float32Array} normals - Flat unit vertex normals (`vCount * 3`).
 * @param {number} strength - Displacement amplitude along normals.
 * @param {number} frequency - Base 3D spatial frequency.
 * @param {number} octaves - Number of fBm octaves.
 * @param {number} seed - Unsigned 32-bit deterministic seed.
 * @param {?Object} [exp] - The exports of the WASM module to use instead of the own one.
 * @return {?Float32Array} Displaced vertex positions or `null`.
 */
function wasmDisplaceMeshFbm( positions, normals, strength, frequency, octaves, seed, exp = _getExports() ) {

	const result = new Float32Array( positions );
	return _runOnArrays( exp, 'displace_fbm', [ result, normals ], [ result ], strength, frequency, octaves >>> 0, seed >>> 0 ) === 1 ? result : null;

}

/**
 * Area-weighted smooth vertex normal computation (Schrimp, `smp/modeling.smp`).
 *
 * @param {Float32Array} positions - Flat vertex positions (`vCount * 3`).
 * @param {Uint32Array} indices - Flat triangle indices (`iCount`).
 * @param {?Object} [exp] - The exports of the WASM module to use instead of the own one.
 * @return {?Float32Array} Smooth unit vertex normals or `null`.
 */
function wasmRecomputeSmoothNormals( positions, indices, exp = _getExports() ) {

	const result = new Float32Array( positions.length );
	return _runInto( exp, 'smooth_normals', [ positions, indices ], [ result ] ) === 1 ? result : null;

}

/**
 * The order in which the kernel solves the links of a cloth, which stays the same as long as the links do.
 *
 * @private
 * @param {Object} exp - The exports of a WASM module.
 * @param {Uint32Array} links - Two particle numbers per link.
 * @param {number} linkCount - The number of links.
 * @param {number} particleCount - The number of particles.
 * @return {Uint32Array} The number of a link for each place.
 */
function _orderLinks( exp, links, linkCount, particleCount ) {

	let order = _linkOrders.get( links );

	if ( order === undefined || order.linkCount !== linkCount || order.particleCount !== particleCount ) {

		const places = new Uint32Array( linkCount * 4 );
		const count = _runOnArrays( exp, 'group_links', [ links.subarray( 0, linkCount * 2 ), places ], [ places ], particleCount );

		order = { linkCount, particleCount, places: places.slice( 0, count ) };
		_linkOrders.set( links, order );

	}

	return order.places;

}

/**
 * Moves a cloth, hair or soft body on by one step (Schrimp, `smp/physics.smp`), for `PhysicsWorld.js`.
 * Changes `state.positions`, `state.prevPositions`, and `state.velocities` in place.
 *
 * @param {Object} state - Flat solver state descriptor.
 * @param {?Object} [exp] - The exports of the WASM module to use instead of the own one.
 * @return {boolean} Whether the kernel ran.
 */
function wasmXpbdStepCloth( state, exp = _getExports() ) {

	if ( ! exp || typeof exp.xpbd_step_cloth !== 'function' || typeof exp.group_links !== 'function' ) return false;

	const n = state.particleCount;
	const m = state.distCount;
	const b = state.bendCount;
	const positions = state.positions.subarray( 0, n * 3 );
	const previous = state.prevPositions.subarray( 0, n * 3 );
	const speeds = state.velocities.subarray( 0, n * 3 );

	return _runOnArrays( exp, 'xpbd_step_cloth', [
		positions, previous, speeds, state.invMasses.subarray( 0, n ),
		_orderLinks( exp, state.distIdx, m, n ), state.distIdx.subarray( 0, m * 2 ), state.distRest.subarray( 0, m ), state.distCompliance.subarray( 0, m ),
		_orderLinks( exp, state.bendIdx, b, n ), state.bendIdx.subarray( 0, b * 2 ), state.bendRest.subarray( 0, b ),
		state.spheres.subarray( 0, state.sphereCount * 4 ),
		state.capsules.subarray( 0, state.capsuleCount * 7 ),
		state.boxes.subarray( 0, state.boxCount * 6 )
	], [ positions, previous, speeds ],
	state.bendCompliance, state.groundY, state.hasGround ? 1 : 0,
	state.gx, state.gy, state.gz, state.windX, state.windY, state.windZ, state.windTurb,
	state.simTime, state.drag, state.friction, state.dt, state.substeps ) === 1;

}

/**
 * Moves rigid balls and boxes on by one step (Schrimp, `smp/physics.smp`), for `PhysicsWorld.js`.
 * Changes `state.pos`, `state.vel`, `state.quat`, and `state.angVel` in place.
 *
 * @param {Object} state - Flat rigid-body solver state descriptor.
 * @param {?Object} [exp] - The exports of the WASM module to use instead of the own one.
 * @return {boolean} Whether the kernel ran.
 */
function wasmXpbdStepRigidBodies( state, exp = _getExports() ) {

	if ( ! exp || typeof exp.xpbd_step_rigid_bodies !== 'function' ) return false;

	const n = state.bodyCount;
	const changed = [ state.pos.subarray( 0, n * 3 ), state.vel.subarray( 0, n * 3 ), state.quat.subarray( 0, n * 4 ), state.angVel.subarray( 0, n * 3 ) ];

	return _runOnArrays( exp, 'xpbd_step_rigid_bodies', [
		...changed,
		state.invMass.subarray( 0, n ), state.restitution.subarray( 0, n ), state.friction.subarray( 0, n ),
		state.shapeType.subarray( 0, n ), state.halfExtents.subarray( 0, n * 3 )
	], changed, state.gx, state.gy, state.gz, state.groundY, state.hasGround ? 1 : 0, state.dt, state.substeps ) === 1;

}

/**
 * Finds the light at each probe of a grid (Schrimp, `smp/rays.smp`), for `IrradianceProbeVolume.js`.
 *
 * @param {Object} params - Triangles, lights, bounds, probes along x, y and z, rays of each probe, and bounces.
 * @return {?Float32Array} 28 numbers for each probe: nine coefficients of red, green and blue, and how far the probe can
 * be trusted. `null` when the kernel did not run.
 */
function wasmBakeIrradianceProbesSH( params ) {

	const { nx, ny, nz } = params, triangles = params.triCount;
	if ( ! ( nx > 0 && ny > 0 && nz > 0 ) ) return null;

	const out = new Float32Array( nx * ny * nz * 28 );

	return _runInto( _getExports(), 'bake_probes', [
		params.triPositions.subarray( 0, triangles * 9 ), params.triColors.subarray( 0, triangles * 3 ), params.triEmissives.subarray( 0, triangles * 3 ),
		params.dirLights.subarray( 0, params.dirCount * 6 ), params.pointLights.subarray( 0, params.pointCount * 7 ),
		Float32Array.of( ...params.skyTop, ...params.skyBottom )
	], [ out ],
	params.minX, params.minY, params.minZ, params.maxX, params.maxY, params.maxZ,
	nx, ny, nz, params.raysPerProbe, params.bounces ) === 1 ? out : null;

}

/**
 * The cosines and sines of the angles of SDF operations.
 *
 * @private
 * @param {Float32Array} ops - Encoded SDF operation bytecode.
 * @param {number} opCount - Number of operations.
 * @return {Float64Array} Six numbers for each operation.
 */
function _sdfTurns( ops, opCount ) {

	const turns = new Float64Array( opCount * 6 );

	for ( let i = 0; i < opCount * 3; i ++ ) {

		const angle = ops[ Math.floor( i / 3 ) * 16 + 7 + i % 3 ];
		turns[ i * 2 ] = Math.cos( angle );
		turns[ i * 2 + 1 ] = Math.sin( angle );

	}

	return turns;

}

/**
 * Samples a shape of signed distances at the middle of the cells of a grid (Schrimp, `smp/sdf.smp`).
 *
 * @param {Float32Array} ops - Encoded SDF operation bytecode (`opCount * 16` floats).
 * @param {number} opCount - Number of operations.
 * @param {number} minX - Bounds minimum X.
 * @param {number} minY - Bounds minimum Y.
 * @param {number} minZ - Bounds minimum Z.
 * @param {number} maxX - Bounds maximum X.
 * @param {number} maxY - Bounds maximum Y.
 * @param {number} maxZ - Bounds maximum Z.
 * @param {number} nx - Grid resolution X.
 * @param {number} ny - Grid resolution Y.
 * @param {number} nz - Grid resolution Z.
 * @param {?Object} [exp] - The exports of the WASM module to use instead of the own one.
 * @return {?Float32Array} Flat texel-centered SDF volume (`nx * ny * nz`) or `null`.
 */
function wasmSdfSampleGrid( ops, opCount, minX, minY, minZ, maxX, maxY, maxZ, nx, ny, nz, exp = _getExports() ) {

	const total = ( nx | 0 ) * ( ny | 0 ) * ( nz | 0 );
	if ( ! exp || ! ( total > 0 && opCount > 0 ) || ! ( ops instanceof Float32Array ) ) return null;

	const result = new Float32Array( total );
	const ran = _runInto( exp, 'sdf_sample_grid', [ ops.subarray( 0, opCount * 16 ), _sdfTurns( ops, opCount ) ], [ result ],
		minX, minY, minZ, maxX, maxY, maxZ, nx, ny, nz ) === 1;

	return ran ? result : null;

}

/**
 * Dual Surface Nets watertight all-quad SDF mesher (Schrimp, `smp/sdf.smp`).
 * Automatically retries with exact buffer sizing if output exceeds initial capacity heuristic.
 *
 * @param {Float32Array} ops - Encoded SDF operation bytecode (`opCount * 16` floats).
 * @param {number} opCount - Number of operations.
 * @param {number} minX - Bounds minimum X.
 * @param {number} minY - Bounds minimum Y.
 * @param {number} minZ - Bounds minimum Z.
 * @param {number} maxX - Bounds maximum X.
 * @param {number} maxY - Bounds maximum Y.
 * @param {number} maxZ - Bounds maximum Z.
 * @param {number} nx - Grid cell count X (`>= 2`).
 * @param {number} ny - Grid cell count Y (`>= 2`).
 * @param {number} nz - Grid cell count Z (`>= 2`).
 * @param {?Object} [exp] - The exports of the WASM module to use instead of the own one.
 * @return {?{ positions: Float32Array, normals: Float32Array, indices: Uint32Array }} Extracted mesh buffers or `null`.
 */
function wasmSdfMeshSurfaceNets( ops, opCount, minX, minY, minZ, maxX, maxY, maxZ, nx, ny, nz, exp = _getExports() ) {

	if ( ! exp || typeof exp.sdf_mesh_surface_nets !== 'function' ) return null;

	if ( opCount <= 0 || nx < 2 || ny < 2 || nz < 2 || ! ( ops instanceof Float32Array ) ) return null;

	const cellCount = nx * ny * nz;
	let maxVerts = Math.max( 4096, Math.min( cellCount, Math.ceil( 6 * Math.pow( cellCount, 2 / 3 ) ) ) );
	let maxIndices = maxVerts * 6;

	const turns = _sdfTurns( ops, opCount );
	const opsBytes = opCount * 64;
	const countsBytes = 8;
	const ptrOps = _alloc( exp, opsBytes + turns.byteLength ), ptrTurns = ptrOps + opsBytes;
	const ptrCounts = _alloc( exp, countsBytes );

	let posBytes = maxVerts * 3 * 4;
	let idxBytes = maxIndices * 4;
	let ptrPos = _alloc( exp, posBytes );
	let ptrNorm = _alloc( exp, posBytes );
	let ptrIdx = _alloc( exp, idxBytes );

	try {

		new Float32Array( exp.memory.buffer, ptrOps, opCount * 16 ).set( ops.subarray( 0, opCount * 16 ) );
		new Float64Array( exp.memory.buffer, ptrTurns, turns.length ).set( turns );

		let ok = exp.sdf_mesh_surface_nets(
			ptrOps, opCount * 16, ptrTurns, turns.length,
			ptrPos, maxVerts * 3, ptrNorm, maxVerts * 3, ptrIdx, maxIndices, ptrCounts, 2,
			minX, minY, minZ, maxX, maxY, maxZ,
			nx, ny, nz
		);

		let counts = new Uint32Array( exp.memory.buffer, ptrCounts, 2 );
		let vCount = counts[ 0 ];
		let iCount = counts[ 1 ];

		if ( ok === 0 && ( vCount > maxVerts || iCount > maxIndices ) ) {

			_dealloc( exp, ptrIdx, idxBytes );
			_dealloc( exp, ptrNorm, posBytes );
			_dealloc( exp, ptrPos, posBytes );
			ptrPos = 0;
			ptrNorm = 0;
			ptrIdx = 0;

			maxVerts = vCount;
			maxIndices = iCount;
			posBytes = maxVerts * 3 * 4;
			idxBytes = maxIndices * 4;

			ptrPos = _alloc( exp, posBytes );
			ptrNorm = _alloc( exp, posBytes );
			ptrIdx = _alloc( exp, idxBytes );

			ok = exp.sdf_mesh_surface_nets(
				ptrOps, opCount * 16, ptrTurns, turns.length,
				ptrPos, maxVerts * 3, ptrNorm, maxVerts * 3, ptrIdx, maxIndices, ptrCounts, 2,
				minX, minY, minZ, maxX, maxY, maxZ,
				nx, ny, nz
			);

			counts = new Uint32Array( exp.memory.buffer, ptrCounts, 2 );
			vCount = counts[ 0 ];
			iCount = counts[ 1 ];

		}

		if ( ok !== 1 ) return null;

		const positions = new Float32Array( vCount * 3 );
		const normals = new Float32Array( vCount * 3 );
		const indices = new Uint32Array( iCount );

		if ( vCount > 0 && iCount > 0 ) {

			positions.set( new Float32Array( exp.memory.buffer, ptrPos, vCount * 3 ) );
			normals.set( new Float32Array( exp.memory.buffer, ptrNorm, vCount * 3 ) );
			indices.set( new Uint32Array( exp.memory.buffer, ptrIdx, iCount ) );

		}

		return { positions, normals, indices };

	} finally {

		if ( ptrIdx ) _dealloc( exp, ptrIdx, idxBytes );
		if ( ptrNorm ) _dealloc( exp, ptrNorm, posBytes );
		if ( ptrPos ) _dealloc( exp, ptrPos, posBytes );
		_dealloc( exp, ptrCounts, countsBytes );
		_dealloc( exp, ptrOps, opsBytes + turns.byteLength );

	}

}

/**
 * Schrimp/WASM ray traced UV Ambient Occlusion, Bent Normal & SSS Thickness baker (`smp/rays.smp`).
 *
 * @param {Float32Array} positions - Vertex positions (`vertCount * 3`).
 * @param {Float32Array} normals - Vertex normals (`vertCount * 3`).
 * @param {Float32Array} uvs - Vertex UVs (`vertCount * 2`).
 * @param {Uint32Array} indices - Triangle indices.
 * @param {number} width - Output width.
 * @param {number} height - Output height.
 * @param {number} samples - Hemisphere rays per texel.
 * @param {number} maxDistance - Maximum occlusion distance.
 * @param {number} bias - Ray origin bias.
 * @param {number} dilationPx - UV gutter dilation passes.
 * @param {boolean} bakeThickness - Whether to bake inward SSS thickness.
 * @return {?{ aoRGBA: Uint8Array, bentRGBA: Uint8Array, thickRGBA: ?Uint8Array, covered: number }} Baked buffers or `null`.
 */
function wasmBakeMeshAOBentThickness( positions, normals, uvs, indices, width, height, samples, maxDistance, bias, dilationPx, bakeThickness ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.bake_mesh_ao_bent_thickness !== 'function' ) return null;

	const vertCount = ( positions.length / 3 ) | 0;
	const idxCount = indices.length | 0;
	const totalPx = ( width | 0 ) * ( height | 0 );
	if ( vertCount <= 0 || idxCount < 3 || totalPx <= 0 ) return null;
	if ( normals.length < vertCount * 3 || uvs.length < vertCount * 2 ) return null;

	const posBytes = positions.byteLength;
	const normBytes = normals.byteLength;
	const uvBytes = uvs.byteLength;
	const idxBytes = indices.byteLength;
	const rgbaBytes = totalPx * 4;

	const pPos = _alloc( exp, posBytes );
	const pNorm = _alloc( exp, normBytes );
	const pUv = _alloc( exp, uvBytes );
	const pIdx = _alloc( exp, idxBytes );
	const pAo = _alloc( exp, rgbaBytes );
	const pBent = _alloc( exp, rgbaBytes );
	const pThick = bakeThickness ? _alloc( exp, rgbaBytes ) : 0;

	try {

		const buf = exp.memory.buffer;
		new Float32Array( buf, pPos, positions.length ).set( positions );
		new Float32Array( buf, pNorm, normals.length ).set( normals );
		new Float32Array( buf, pUv, uvs.length ).set( uvs );
		new Uint32Array( buf, pIdx, indices.length ).set( indices );

		const covered = exp.bake_mesh_ao_bent_thickness(
			pPos, vertCount * 3, pNorm, vertCount * 3, pUv, vertCount * 2,
			pIdx, idxCount,
			width | 0, height | 0,
			samples >>> 0, maxDistance, bias, dilationPx >>> 0,
			pAo, rgbaBytes, pBent, rgbaBytes, pThick, bakeThickness ? rgbaBytes : 0
		);

		const aoRGBA = new Uint8Array( rgbaBytes );
		const bentRGBA = new Uint8Array( rgbaBytes );
		const memBuf = exp.memory.buffer;
		aoRGBA.set( new Uint8Array( memBuf, pAo, rgbaBytes ) );
		bentRGBA.set( new Uint8Array( memBuf, pBent, rgbaBytes ) );

		let thickRGBA = null;

		if ( bakeThickness && pThick ) {

			thickRGBA = new Uint8Array( rgbaBytes );
			thickRGBA.set( new Uint8Array( memBuf, pThick, rgbaBytes ) );

		}

		return { aoRGBA, bentRGBA, thickRGBA, covered };

	} finally {

		if ( pThick ) _dealloc( exp, pThick, rgbaBytes );
		_dealloc( exp, pBent, rgbaBytes );
		_dealloc( exp, pAo, rgbaBytes );
		_dealloc( exp, pIdx, idxBytes );
		_dealloc( exp, pUv, uvBytes );
		_dealloc( exp, pNorm, normBytes );
		_dealloc( exp, pPos, posBytes );

	}

}

/**
 * Schrimp/WASM ray traced high-poly -> low-poly tangent-space normal map baker (`smp/rays.smp`).
 *
 * @param {Float32Array} lowPos - Low-poly positions.
 * @param {Float32Array} lowNorm - Low-poly normals.
 * @param {Float32Array} lowUv - Low-poly UVs.
 * @param {Uint32Array} lowIdx - Low-poly indices.
 * @param {Float32Array} hiPos - High-poly positions.
 * @param {Float32Array} hiNorm - High-poly normals.
 * @param {Uint32Array} hiIdx - High-poly indices.
 * @param {number} width - Texture width.
 * @param {number} height - Texture height.
 * @param {number} cageOffset - Cage offset distance.
 * @param {number} maxRayDistance - Maximum ray distance.
 * @param {number} dilationPx - Gutter dilation passes.
 * @return {?{ normalRGBA: Uint8Array, hits: number }} Baked normal buffer or `null`.
 */
function wasmBakeHighToLowNormal( lowPos, lowNorm, lowUv, lowIdx, hiPos, hiNorm, hiIdx, width, height, cageOffset, maxRayDistance, dilationPx ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.bake_high_to_low_normal !== 'function' ) return null;

	const lowV = ( lowPos.length / 3 ) | 0;
	const hiV = ( hiPos.length / 3 ) | 0;
	const totalPx = ( width | 0 ) * ( height | 0 );
	if ( lowV <= 0 || hiV <= 0 || lowIdx.length < 3 || hiIdx.length < 3 || totalPx <= 0 ) return null;
	if ( lowNorm.length < lowV * 3 || lowUv.length < lowV * 2 || hiNorm.length < hiV * 3 ) return null;

	const rgbaBytes = totalPx * 4;
	const pLowPos = _alloc( exp, lowPos.byteLength );
	const pLowNorm = _alloc( exp, lowNorm.byteLength );
	const pLowUv = _alloc( exp, lowUv.byteLength );
	const pLowIdx = _alloc( exp, lowIdx.byteLength );
	const pHiPos = _alloc( exp, hiPos.byteLength );
	const pHiNorm = _alloc( exp, hiNorm.byteLength );
	const pHiIdx = _alloc( exp, hiIdx.byteLength );
	const pOut = _alloc( exp, rgbaBytes );

	try {

		const buf = exp.memory.buffer;
		new Float32Array( buf, pLowPos, lowPos.length ).set( lowPos );
		new Float32Array( buf, pLowNorm, lowNorm.length ).set( lowNorm );
		new Float32Array( buf, pLowUv, lowUv.length ).set( lowUv );
		new Uint32Array( buf, pLowIdx, lowIdx.length ).set( lowIdx );
		new Float32Array( buf, pHiPos, hiPos.length ).set( hiPos );
		new Float32Array( buf, pHiNorm, hiNorm.length ).set( hiNorm );
		new Uint32Array( buf, pHiIdx, hiIdx.length ).set( hiIdx );

		const hits = exp.bake_high_to_low_normal(
			pLowPos, lowV * 3, pLowNorm, lowV * 3, pLowUv, lowV * 2, pLowIdx, lowIdx.length,
			pHiPos, hiV * 3, pHiNorm, hiV * 3, pHiIdx, hiIdx.length,
			width | 0, height | 0,
			cageOffset, maxRayDistance, dilationPx >>> 0,
			pOut, rgbaBytes
		);

		const normalRGBA = new Uint8Array( rgbaBytes );
		normalRGBA.set( new Uint8Array( exp.memory.buffer, pOut, rgbaBytes ) );
		return { normalRGBA, hits };

	} finally {

		_dealloc( exp, pOut, rgbaBytes );
		_dealloc( exp, pHiIdx, hiIdx.byteLength );
		_dealloc( exp, pHiNorm, hiNorm.byteLength );
		_dealloc( exp, pHiPos, hiPos.byteLength );
		_dealloc( exp, pLowIdx, lowIdx.byteLength );
		_dealloc( exp, pLowUv, lowUv.byteLength );
		_dealloc( exp, pLowNorm, lowNorm.byteLength );
		_dealloc( exp, pLowPos, lowPos.byteLength );

	}

}

/**
 * Makes the maps of a surface that repeats without a seam (Schrimp, `smp/tiles.smp`), for
 * `generateSeamlessPBRTextureSet()` in `MeshTextureBaker.js`.
 *
 * @param {number} width - Width of the maps.
 * @param {number} height - Height of the maps.
 * @param {number} presetId - The `id` of the preset, from 0 to 5.
 * @param {number} seed - Unsigned 32-bit seed.
 * @param {number} scale - How often the largest features repeat, from 2 to 64.
 * @param {number} normalStrength - How deep the normals make the surface look.
 * @param {number} baseR - Red of the material, from 0 to 1.
 * @param {number} baseG - Its green.
 * @param {number} baseB - Its blue.
 * @return {?{ albedoRGBA: Uint8Array, normalRGBA: Uint8Array, roughRGBA: Uint8Array, aoRGBA: Uint8Array }} The maps, or `null`.
 */
function wasmGenerateSeamlessPBRMaps( width, height, presetId, seed, scale, normalStrength, baseR, baseG, baseB ) {

	const maps = Array.from( { length: 4 }, () => new Uint32Array( width * height ) );
	const period = Math.min( 64, Math.max( 2, Math.round( scale ) ) );
	if ( _runInto( _getExports(), 'seamless_maps', [], maps, width, height, presetId, period, seed, normalStrength, baseR, baseG, baseB ) !== 1 ) return null;
	const [ albedoRGBA, normalRGBA, roughRGBA, aoRGBA ] = maps.map( ( map ) => new Uint8Array( map.buffer ) );
	return { albedoRGBA, normalRGBA, roughRGBA, aoRGBA };

}

/**
 * The pixels of a frame as numbers.
 *
 * @private
 * @param {Uint8Array|Uint8ClampedArray} rgba - Red, green, blue and alpha of each pixel.
 * @param {number} count - Number of pixels.
 * @return {Uint32Array} A view of the pixels, or a copy of them if they do not start at a multiple of four bytes.
 */
function _asPixels( rgba, count ) {

	if ( ArrayBuffer.isView( rgba ) && rgba.byteOffset % 4 === 0 ) return new Uint32Array( rgba.buffer, rgba.byteOffset, count );

	return new Uint32Array( new Uint8Array( rgba ).buffer, 0, count );

}

/**
 * Follows corners from one frame of a video to the next (Schrimp, `smp/tracker.smp`), for `VideoMotionTracker.js`.
 *
 * @param {Uint8Array|Uint8ClampedArray} prevRGBA - Previous RGBA frame.
 * @param {Uint8Array|Uint8ClampedArray} currRGBA - Current RGBA frame.
 * @param {number} width - Frame width in pixels (`>= 32`).
 * @param {number} height - Frame height in pixels (`>= 32`).
 * @param {number} [maxFeatures=96] - The most corners to follow.
 * @return {?Float32Array} Four numbers for each corner that is found again, its x and y and how far it moved along x
 * and y; or `null` when the JavaScript version must run.
 */
function wasmTrackPoints( prevRGBA, currRGBA, width, height, maxFeatures = 96 ) {

	const count = width * height;
	if ( ! prevRGBA || ! currRGBA || prevRGBA.length < count * 4 || currRGBA.length < count * 4 ) return null;

	const flows = new Float32Array( maxFeatures * 4 );
	const answer = _runOnArrays( _getExports(), 'track_points', [ _asPixels( prevRGBA, count ), _asPixels( currRGBA, count ), flows ], [ flows ], width, height );
	return answer > 0 ? flows.subarray( 0, ( answer - 1 ) * 4 ) : null;

}

/**
 * Finds the subject in front of the background of a frame (Schrimp, `smp/tracker.smp`), for `VideoMotionTracker.js`.
 *
 * @param {Uint8Array|Uint8ClampedArray} currRGBA - Current RGBA frame buffer.
 * @param {?Uint8Array|Uint8ClampedArray} prevRGBA - Optional previous frame RGBA for motion saliency.
 * @param {number} width - Frame width.
 * @param {number} height - Frame height.
 * @param {number} [sensitivity=1.0] - Foreground sensitivity (`0.4..2.5`).
 * @return {?{ matteRGBA: Uint8Array, foregroundPixels: number }} Soft RGBA matte or `null`.
 */
function wasmExtractSubjectMatte( currRGBA, prevRGBA, width, height, sensitivity = 1.0 ) {

	const count = width * height;
	if ( ! currRGBA || currRGBA.length < count * 4 ) return null;

	const matte = new Uint32Array( count );
	const before = prevRGBA && prevRGBA.length >= count * 4 ? _asPixels( prevRGBA, count ) : new Uint32Array( 0 );
	const answer = _runInto( _getExports(), 'subject_matte', [ _asPixels( currRGBA, count ), before ], [ matte ], width, height, Number( sensitivity ) || 1.0 );
	return answer > 0 ? { matteRGBA: new Uint8Array( matte.buffer ), foregroundPixels: answer - 1 } : null;

}

/**
 * Breaks a box into Voronoi cells (Schrimp, `smp/fracture.smp`), for `VoronoiFracture.js`.
 *
 * @param {number} sx - Box width.
 * @param {number} sy - Box height.
 * @param {number} sz - Box depth.
 * @param {Float32Array} seeds - Flat `[x0, y0, z0, ...]` Voronoi seed coordinates.
 * @param {number} seedCount - Number of Voronoi cells.
 * @return {?{
 *   positions: Float32Array,
 *   normals: Float32Array,
 *   uvs: Float32Array,
 *   shardOffsets: Uint32Array,
 *   shardCounts: Uint32Array,
 *   centroids: Float32Array,
 *   volumes: Float32Array,
 *   vertexCount: number
 * }} Triangles of each shard, relative to its centroid, or `null`.
 */
function wasmFractureVoronoiBox( sx, sy, sz, seeds, seedCount ) {

	if ( ! ( seedCount > 0 ) || ! seeds || seeds.length < seedCount * 3 ) return null;

	const cells = new Float32Array( seeds.subarray ? seeds.subarray( 0, seedCount * 3 ) : seeds.slice( 0, seedCount * 3 ) );
	const starts = new Uint32Array( seedCount + 1 ), pieces = new Float32Array( seedCount * 4 );
	let room = seedCount * 150, positions, normals, uvs, vertexCount;

	do {

		if ( vertexCount !== undefined ) room = vertexCount;
		positions = new Float32Array( room * 3 );
		normals = new Float32Array( room * 3 );
		uvs = new Float32Array( room * 2 );
		vertexCount = _runOnArrays( _getExports(), 'fracture_box', [ cells, positions, normals, uvs, starts, pieces ], [ positions, normals, uvs, starts, pieces ], sx, sy, sz ) - 1;

	} while ( vertexCount > room );

	if ( vertexCount < 0 ) return null;

	return {
		positions: positions.subarray( 0, vertexCount * 3 ),
		normals: normals.subarray( 0, vertexCount * 3 ),
		uvs: uvs.subarray( 0, vertexCount * 2 ),
		shardOffsets: starts.subarray( 0, seedCount ),
		shardCounts: starts.map( ( start, i ) => starts[ i + 1 ] - start ).subarray( 0, seedCount ),
		centroids: new Float32Array( seedCount * 3 ).map( ( _, i ) => pieces[ Math.floor( i / 3 ) * 4 + i % 3 ] ),
		volumes: new Float32Array( seedCount ).map( ( _, i ) => pieces[ i * 4 + 3 ] ),
		vertexCount
	};

}

/**
 * Measures the colours of a frame (Schrimp, `smp/colours.smp`), for `ColorMatcher.js`.
 *
 * @param {Uint8Array|Uint8ClampedArray} rgba - RGBA frame buffer.
 * @param {number} count - Number of pixels.
 * @return {?Float64Array} `[ meanL, meanA, meanB, stdL, stdA, stdB ]`, or `null` when JavaScript must do it.
 */
function wasmColorStats( rgba, count ) {

	if ( ! _isU8Buffer( rgba ) || rgba.length < count * 4 ) return null;

	const stats = new Float64Array( 6 );
	return _runOnArrays( _getExports(), 'colour_stats', [ _asPixels( rgba, count ), stats ], [ stats ] ) === 1 ? stats : null;

}

/**
 * Gives a frame the colours of another one (Schrimp, `smp/colours.smp`), for `ColorMatcher.js`.
 *
 * @param {Uint8Array|Uint8ClampedArray} srcRGBA - Source RGBA frame buffer.
 * @param {Float32Array|Array<number>} targetStats6 - Target `[ meanL, meanA, meanB, stdL, stdA, stdB ]`.
 * @param {number} width - Frame width.
 * @param {number} height - Frame height.
 * @param {number} [strength=0.85] - How far to move the colours, from 0 to 1.
 * @param {?Float64Array} [sourceStats=null] - Receives the six statistics of the source frame.
 * @return {?Uint8Array} The new RGBA frame, or `null` when JavaScript must do it.
 */
function wasmMatchFrameColor( srcRGBA, targetStats6, width, height, strength = 0.85, sourceStats = null ) {

	const count = width * height, exp = _getExports();
	if ( exp === null || ! _isU8Buffer( srcRGBA ) || srcRGBA.length < count * 4 || ! targetStats6 || targetStats6.length < 6 ) return null;

	const frame = _asPixels( srcRGBA, count ).slice();
	const stats = sourceStats || new Float64Array( 6 );
	const amount = Math.min( 1, Math.max( 0, Number( strength ) ) );
	return _runOnArrays( exp, 'match_colours', [ frame, new Float32Array( targetStats6 ).subarray( 0, 6 ), stats ], [ frame, stats ], amount ) === 1 ? new Uint8Array( frame.buffer ) : null;

}

/**
 * Sorts points by their depth, the farthest one first (Schrimp, `smp/splats.smp`), for `GaussianSplatCloud.js`.
 *
 * @param {Float32Array} positions - Flat `[ x0, y0, z0, ... ]` positions.
 * @param {number} count - Number of points.
 * @param {number} camX - Camera X.
 * @param {number} camY - Camera Y.
 * @param {number} camZ - Camera Z.
 * @param {number} fwdX - X of the view direction.
 * @param {number} fwdY - Y of the view direction.
 * @param {number} fwdZ - Z of the view direction.
 * @param {?Uint32Array} [order=null] - Receives the numbers of the points; without it there is a new array.
 * @return {?Uint32Array} The numbers of the points, or `null` when JavaScript must sort them.
 */
function wasmSortSplatsByDepth( positions, count, camX, camY, camZ, fwdX, fwdY, fwdZ, order = null ) {

	if ( ! ( count > 0 ) || ! positions || positions.length < count * 3 ) return null;

	const points = positions instanceof Float32Array ? positions.subarray( 0, count * 3 ) : Float32Array.from( positions ).subarray( 0, count * 3 );
	const sorted = order && order.length >= count ? order.subarray( 0, count ) : new Uint32Array( count );
	return _runInto( _getExports(), 'sort_by_depth', [ points ], [ sorted ], camX, camY, camZ, fwdX, fwdY, fwdZ ) === 1 ? sorted : null;

}

const SPLATS_AT_ONCE = 2048; // their matrices stay in the cache until JavaScript has copied them

const _forgottenSplats = /*@__PURE__*/ new FinalizationRegistry( ( { exp, ptr, bytes } ) => _dealloc( exp, ptr, bytes ) );

/**
 * The splats of a cloud in WASM memory, where they stay from frame to frame (Schrimp, `smp/splats.smp`), for
 * `GaussianSplatCloud.js`. Made by {@link wasmLoadSplats}.
 */
class WasmSplats {

	/**
	 * Copies the splats into WASM memory.
	 *
	 * @param {Object} exp - The exports of the WASM module.
	 * @param {Float32Array} splats - Sixteen numbers for each splat.
	 */
	constructor( exp, splats ) {

		const bytes = splats.byteLength + SPLATS_AT_ONCE * 80 + 13 * 8 + 64;
		this.memory = { exp, ptr: _alloc( exp, bytes ), bytes };
		this.length = splats.length;
		this.start = Math.ceil( this.memory.ptr / 64 ) * 64; // so that each splat is in one line of the cache
		new Float32Array( exp.memory.buffer, this.start, this.length ).set( splats );
		_forgottenSplats.register( this, this.memory, this );

	}

	/**
	 * Computes the matrices and colours of the splats for a camera.
	 *
	 * @param {Uint32Array} order - The numbers of the splats in the order to draw them.
	 * @param {ArrayLike<number>} view - Thirteen numbers, see `pack_splats` in `smp/splats.smp`.
	 * @param {Float32Array} matrices - Receives sixteen numbers for each splat.
	 * @param {Float32Array} colours - Receives three numbers for each splat.
	 * @return {boolean} Whether the kernel ran.
	 */
	pack( order, view, matrices, colours ) {

		const { exp, ptr } = this.memory;
		if ( ptr === 0 || _getExports() !== exp ) return false;

		const ptrView = this.start + this.length * 4, ptrOrder = ptrView + 13 * 8;
		const ptrMatrices = ptrOrder + SPLATS_AT_ONCE * 4, ptrColours = ptrMatrices + SPLATS_AT_ONCE * 64;
		new Float64Array( exp.memory.buffer, ptrView, 13 ).set( view );

		for ( let i = 0; i < order.length; i += SPLATS_AT_ONCE ) {

			const part = order.subarray( i, i + SPLATS_AT_ONCE ), count = part.length;
			new Uint32Array( exp.memory.buffer, ptrOrder, count ).set( part );
			if ( exp.pack_splats( this.start, this.length, ptrOrder, count, ptrView, 13, ptrMatrices, SPLATS_AT_ONCE * 16, ptrColours, SPLATS_AT_ONCE * 3 ) !== 1 ) return false;
			matrices.set( new Float32Array( exp.memory.buffer, ptrMatrices, count * 16 ), i * 16 );
			colours.set( new Float32Array( exp.memory.buffer, ptrColours, count * 3 ), i * 3 );

		}

		return true;

	}

	/**
	 * Frees the memory. It is also freed some time after the last reference to this object is gone.
	 */
	dispose() {

		_forgottenSplats.unregister( this );
		_dealloc( this.memory.exp, this.memory.ptr, this.memory.bytes );
		this.memory.ptr = 0;

	}

}

/**
 * Copies the splats of a cloud into WASM memory.
 *
 * @param {Float32Array} splats - Sixteen numbers for each splat: the three half axes of its ellipsoid, its centre, its
 * colour and its opacity.
 * @return {?WasmSplats} The copy, or `null` when JavaScript must do the work.
 */
function wasmLoadSplats( splats ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.pack_splats !== 'function' || splats.length === 0 || splats.length > MAX_KERNEL_FLOATS * 4 ) return null;

	try {

		return new WasmSplats( exp, splats );

	} catch ( error ) {

		return null; // no room for them

	}

}

/**
 * Paints dirt, rust and worn edges over a base coat (Schrimp, `smp/smart.smp`), for `SmartMaterialBaker.js`.
 *
 * @param {number} width - Texture width.
 * @param {number} height - Texture height.
 * @param {?Uint8Array} aoRGBA - Baked ambient occlusion, or `null` for none.
 * @param {?Uint8Array} curvRGBA - Baked curvature, or `null` for a flat surface.
 * @param {Float32Array} params21 - The 21 parameters of the layers.
 * @param {number} [seed=42] - Deterministic noise seed.
 * @return {?{ albedoRGBA: Uint8Array, roughRGBA: Uint8Array, metalRGBA: Uint8Array, ormRGBA: Uint8Array }} The four
 * maps, or `null` when JavaScript must make them.
 */
function wasmBakeSmartMaterialMaps( width, height, aoRGBA, curvRGBA, params21, seed = 42 ) {

	const count = width * height, exp = _getExports();
	if ( exp === null || ! ( count > 0 ) || ! params21 || params21.length < 21 ) return null;

	const [ ao, curvature ] = [ aoRGBA, curvRGBA ].map( ( map ) => map && map.length >= count * 4 ? _asPixels( map, count ) : new Uint32Array( 0 ) );
	const maps = Array.from( { length: 4 }, () => new Uint32Array( count ) );
	if ( _runInto( exp, 'smart_maps', [ ao, curvature, new Float32Array( params21 ).subarray( 0, 21 ) ], maps, width, height, seed ) !== 1 ) return null;

	const [ albedoRGBA, roughRGBA, metalRGBA, ormRGBA ] = maps.map( ( map ) => new Uint8Array( map.buffer ) );
	return { albedoRGBA, roughRGBA, metalRGBA, ormRGBA };

}

/**
 * Places the triangles of the meshes of a scene in world space (Schrimp, `smp/scene.smp`), for `SceneTriangles.js`.
 *
 * @param {Array<TypedArray>} inputs - The meshes, their numbers and their indices.
 * @param {Array<TypedArray>} outputs - Receive the points, normals, texture coordinates, areas, corners and ends.
 * @return {?number} The number of triangles, or `null` when JavaScript must place them.
 */
function wasmPlaceTriangles( inputs, outputs ) {

	const answer = _runInto( _getExports(), 'place_triangles', inputs, outputs );
	return answer > 0 ? answer - 1 : null;

}

/**
 * Scales an RGBA picture to a square (Schrimp, `smp/scene.smp`), for `TexturePixels.js`. A smaller one gets the average of
 * the pixels below each of its own, a larger one mixes the four nearest.
 *
 * @param {Uint8Array|Uint8ClampedArray} rgba - The picture.
 * @param {number} width - Its width.
 * @param {number} height - Its height.
 * @param {number} size - The width and height of the result.
 * @param {boolean} [flipY=false] - Whether to turn it upside down.
 * @param {?Float32Array} [curve=null] - The light of each of the 256 values of a colour, then the light where the next
 * value begins. Without it, the values are mixed as they are.
 * @return {?Uint8Array} The square picture, or `null` when JavaScript must scale it.
 */
function wasmSquarePicture( rgba, width, height, size, flipY = false, curve = null ) {

	if ( ! rgba || rgba.length !== width * height * 4 ) return null;

	const square = new Uint32Array( size * size );
	const answer = _runInto( _getExports(), 'square_picture', [ _asPixels( rgba, width * height ), curve || new Float32Array( 0 ) ], [ square ], width, height, flipY ? 1 : 0 );
	return answer === 1 ? new Uint8Array( square.buffer ) : null;

}

/**
 * Jos Stam's stable fluids with vorticity confinement in 2D (Schrimp, `smp/smoke.smp`).
 *
 * Updates `u`, `v`, `dens`, and `temp` `Float32Array` grids in place.
 *
 * @param {Object} state - `{ nx, ny, dt, vorticity, buoyancy, dissipation, u, v, dens, temp, solid }`.
 * @return {boolean} `true` when stepped via Rust/WASM, `false` to trigger JS fallback.
 */
function wasmStepFluidSmoke2D( state ) {

	if ( ! state || ! state.u ) return false;

	const { nx, ny, solid } = state;
	const n = nx * ny;
	const fields = [ state.u, state.v, state.dens, state.temp ].map( field => field.subarray( 0, n ) );

	return _runOnArrays( _getExports(), 'step_fluid_smoke_2d',
		[ ...fields, solid && solid.length >= n ? solid.subarray( 0, n ) : new Uint8Array() ], fields,
		nx, ny, Number( state.dt ) || ( 1 / 60 ), Number( state.vorticity ) || 0, Number( state.buoyancy ) || 0, Number( state.dissipation ) || 0 ) === 1;

}

/**
 * Builds a tree of boxes around triangles with the surface area heuristic (Schrimp, `smp/bvh.smp`), for
 * `WebGPUPathTracer.js`.
 *
 * @param {Float32Array} triVerts - Flat world-space triangle vertices (`triCount * 9` floats).
 * @param {number} [triCount] - Number of triangles (defaults to `Math.floor( triVerts.length / 9 )`).
 * @param {number} [maxLeafTris=4] - Maximum triangles per leaf (`1..8`).
 * @return {?{ nodes: Float32Array, nodesU32: Uint32Array, triOrder: Uint32Array, nodeCount: number }} Built BVH or `null` when WASM unavailable.
 */
function wasmBuildBVHSah( triVerts, triCount, maxLeafTris = 4 ) {

	if ( ! triVerts ) return null;

	const verts = triVerts instanceof Float32Array ? triVerts : new Float32Array( triVerts );
	const count = triCount !== undefined ? triCount : Math.floor( verts.length / 9 );
	if ( ! ( count > 0 ) || verts.length < count * 9 ) return null;

	const nodes = new Uint32Array( count * 16 ), triOrder = new Uint32Array( count );
	const leaf = Math.max( 1, Math.min( 8, Math.floor( maxLeafTris || 4 ) ) );
	const nodeCount = _runInto( _getExports(), 'sah_tree', [ verts.subarray( 0, count * 9 ) ], [ nodes, triOrder ], leaf );
	if ( nodeCount === 0 ) return null;

	const nodesU32 = nodes.slice( 0, nodeCount * 8 );
	return { nodes: new Float32Array( nodesU32.buffer ), nodesU32, triOrder, nodeCount };

}

/**
 * Writes the triangles of a scene in the order of the leaves of a tree, and fits the tree to triangles that have moved
 * (Schrimp, `smp/bvh.smp`), for `WebGPUPathTracer.js`.
 *
 * @param {Array<Float32Array>} shapes - Their points, normals, texture coordinates and areas, and two numbers for each.
 * @param {Uint32Array} triOrder - The order of the triangles in the tree.
 * @param {?Uint32Array} nodesU32 - The nodes of the tree to fit, or `null`.
 * @param {Array<Float32Array>} packed - Receives the points, the points with edges and the shading.
 * @return {?number} How much more a ray has to do in the fitted tree, or `null` when the kernel did not run.
 */
function wasmLeafTriangles( shapes, triOrder, nodesU32, packed ) {

	const nodes = nodesU32 ?? new Uint32Array( 0 );
	const results = [ nodes, ...packed ];
	return _runKernel( _getExports(), 'leaf_triangles', [ ...shapes, triOrder, ...results ], [ ...shapes, triOrder, nodes ], results, [] ) || null;

}

/**
 * Seamless micro-detail 4-map PBR texture synthesizer (Schrimp, `smp/materials.smp`).
 *
 * @param {number} presetId - Preset ID (`0..5`: TRAVERTINE_ASHLAR..HAMMERED_ANTIQUE_BRONZE).
 * @param {number} width - Texture width in pixels (`>= 4`).
 * @param {number} height - Texture height in pixels (`>= 4`).
 * @param {number} [seed=1337] - Deterministic PRNG seed.
 * @param {number} [detailScale=1.0] - Seamless tile frequency multiplier.
 * @param {number} [normalStrength=1.8] - Tangent-space Sobel normal relief strength.
 * @return {?{ albedoRGBA: Uint8Array, normalRGBA: Uint8Array, roughnessRGBA: Uint8Array, aoRGBA: Uint8Array }} Synthesized RGBA8 maps or `null`.
 */
function wasmSynthesizeMicroPBR( presetId, width, height, seed = 1337, detailScale = 1.0, normalStrength = 1.8 ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.synthesize_micro_pbr !== 'function' ) return null;

	const w = width >>> 0;
	const h = height >>> 0;
	if ( w < 4 || h < 4 ) return null;

	const bytes = w * h * 4;
	const pAlb = _alloc( exp, bytes );
	const pNorm = _alloc( exp, bytes );
	const pRough = _alloc( exp, bytes );
	const pAo = _alloc( exp, bytes );

	try {

		const ok = exp.synthesize_micro_pbr(
			presetId >>> 0,
			w,
			h,
			seed >>> 0,
			Number.isFinite( detailScale ) ? detailScale : 1.0,
			Number.isFinite( normalStrength ) ? normalStrength : 1.8,
			pAlb, bytes,
			pNorm, bytes,
			pRough, bytes,
			pAo, bytes
		);
		if ( ! ok ) return null;

		const albedoRGBA = new Uint8Array( bytes );
		const normalRGBA = new Uint8Array( bytes );
		const roughnessRGBA = new Uint8Array( bytes );
		const aoRGBA = new Uint8Array( bytes );

		albedoRGBA.set( new Uint8Array( exp.memory.buffer, pAlb, bytes ) );
		normalRGBA.set( new Uint8Array( exp.memory.buffer, pNorm, bytes ) );
		roughnessRGBA.set( new Uint8Array( exp.memory.buffer, pRough, bytes ) );
		aoRGBA.set( new Uint8Array( exp.memory.buffer, pAo, bytes ) );

		return { albedoRGBA, normalRGBA, roughnessRGBA, aoRGBA };

	} finally {

		_dealloc( exp, pAo, bytes );
		_dealloc( exp, pRough, bytes );
		_dealloc( exp, pNorm, bytes );
		_dealloc( exp, pAlb, bytes );

	}

}

/**
 * Chord-inspired photo-to-PBR 5-map material decomposer (Schrimp, `smp/materials.smp`).
 *
 * @param {Uint8Array|Uint8ClampedArray} srcRGBA - Input RGBA8 image pixels (`width * height * 4`).
 * @param {number} width - Image width (`2..4096`).
 * @param {number} height - Image height (`2..4096`).
 * @param {number} [materialClassId=0] - Class ID (`0=STONE..5=ORGANIC`).
 * @param {number|boolean} [makeSeamless=1] - Enable toroidal cross-fade seamless synthesis.
 * @param {number} [delightStrength=0.75] - Multi-scale illumination delighting strength `[0..1]`.
 * @param {number} [normalStrength=1.8] - Multi-scale Scharr tangent normal strength.
 * @param {number} [roughnessBase=0.55] - Target mean physical roughness `[0.05..0.95]`.
 * @param {number} [roughnessVariance=0.22] - Roughness spread `[0..0.45]`.
 * @return {?{ albedoRGBA: Uint8Array, normalRGBA: Uint8Array, roughnessRGBA: Uint8Array, aoRGBA: Uint8Array, heightRGBA: Uint8Array }} Decomposed PBR maps or `null`.
 */
function wasmDecomposeImageToPBR(
	srcRGBA,
	width,
	height,
	materialClassId = 0,
	makeSeamless = 1,
	delightStrength = 0.75,
	normalStrength = 1.8,
	roughnessBase = 0.55,
	roughnessVariance = 0.22
) {

	const exp = _getExports();
	if ( ! exp || typeof exp.decompose_image_to_pbr !== 'function' ) return null;

	const w = width >>> 0;
	const h = height >>> 0;
	if ( w < 2 || h < 2 || ! srcRGBA ) return null;

	const bytes = w * h * 4;
	if ( srcRGBA.length < bytes ) return null;

	const pSrc = _alloc( exp, bytes );
	const pAlb = _alloc( exp, bytes );
	const pNorm = _alloc( exp, bytes );
	const pRough = _alloc( exp, bytes );
	const pAo = _alloc( exp, bytes );
	const pHeight = _alloc( exp, bytes );

	try {

		new Uint8Array( exp.memory.buffer, pSrc, bytes ).set(
			srcRGBA.length === bytes ? srcRGBA : srcRGBA.subarray( 0, bytes )
		);

		const ok = exp.decompose_image_to_pbr(
			pSrc, bytes,
			w,
			h,
			materialClassId >>> 0,
			makeSeamless ? 1 : 0,
			Number.isFinite( delightStrength ) ? delightStrength : 0.75,
			Number.isFinite( normalStrength ) ? normalStrength : 1.8,
			Number.isFinite( roughnessBase ) ? roughnessBase : 0.55,
			Number.isFinite( roughnessVariance ) ? roughnessVariance : 0.22,
			pAlb, bytes,
			pNorm, bytes,
			pRough, bytes,
			pAo, bytes,
			pHeight, bytes
		);
		if ( ! ok ) return null;

		const albedoRGBA = new Uint8Array( bytes );
		const normalRGBA = new Uint8Array( bytes );
		const roughnessRGBA = new Uint8Array( bytes );
		const aoRGBA = new Uint8Array( bytes );
		const heightRGBA = new Uint8Array( bytes );

		const memBuf = exp.memory.buffer;
		albedoRGBA.set( new Uint8Array( memBuf, pAlb, bytes ) );
		normalRGBA.set( new Uint8Array( memBuf, pNorm, bytes ) );
		roughnessRGBA.set( new Uint8Array( memBuf, pRough, bytes ) );
		aoRGBA.set( new Uint8Array( memBuf, pAo, bytes ) );
		heightRGBA.set( new Uint8Array( memBuf, pHeight, bytes ) );

		return { albedoRGBA, normalRGBA, roughnessRGBA, aoRGBA, heightRGBA };

	} finally {

		_dealloc( exp, pHeight, bytes );
		_dealloc( exp, pAo, bytes );
		_dealloc( exp, pRough, bytes );
		_dealloc( exp, pNorm, bytes );
		_dealloc( exp, pAlb, bytes );
		_dealloc( exp, pSrc, bytes );

	}

}

/**
 * Vertex welding kernel (Schrimp, `smp/geometry_utils.smp`) behind `BufferGeometryUtils.mergeVertices()`.
 * Produces the same vertex order and indices as the JavaScript version.
 *
 * @param {Array<BufferAttribute|InterleavedBufferAttribute>} attributes - Attributes that must match for two vertices to merge.
 * @param {number} count - Number of source vertices.
 * @param {?BufferAttribute} index - Source index, or `null`.
 * @param {number} multiplier - Quantization scale.
 * @param {number} additive - Quantization offset.
 * @return {?{ indices: Uint32Array, sourceIndices: Uint32Array }} Merged index and the source vertex of each
 * merged vertex, or `null` when the JavaScript version must run.
 */
function wasmWeldVertices( attributes, count, index, multiplier, additive ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.weld_vertices_f32 !== 'function' || count === 0 ) return null;

	let floats = 0;

	for ( const attribute of attributes ) {

		const array = attribute.array;
		if ( attribute.isInterleavedBufferAttribute || attribute.normalized || ! ( array instanceof Float32Array ) ) return null;
		if ( array.length !== count * attribute.itemSize ) return null;
		floats += array.length;

	}

	if ( index !== null && ( index.isInterleavedBufferAttribute || index.itemSize !== 1 ) ) return null;

	const indexCount = index !== null ? index.count : 0;
	const outCount = index !== null ? indexCount : count;
	if ( outCount === 0 || floats > MAX_KERNEL_FLOATS || outCount > MAX_KERNEL_FLOATS ) return null;

	const itemCount = attributes.length;
	const ptrData = _alloc( exp, floats * 4 );
	const ptrItems = _alloc( exp, itemCount * 4 );
	const ptrIndex = _alloc( exp, indexCount * 4 );
	const ptrOut = _alloc( exp, outCount * 4 );
	const ptrSrc = _alloc( exp, count * 4 );

	try {

		const data = new Float32Array( exp.memory.buffer, ptrData, floats );
		const items = new Uint32Array( exp.memory.buffer, ptrItems, itemCount );
		let offset = 0;

		for ( let i = 0; i < itemCount; i ++ ) {

			data.set( attributes[ i ].array, offset );
			items[ i ] = attributes[ i ].itemSize;
			offset += attributes[ i ].array.length;

		}

		if ( indexCount > 0 ) new Uint32Array( exp.memory.buffer, ptrIndex, indexCount ).set( index.array );

		const merged = exp.weld_vertices_f32(
			ptrData, floats, ptrItems, itemCount, count, multiplier, additive,
			ptrIndex, indexCount, ptrOut, outCount, ptrSrc, count
		) >>> 0;

		if ( merged === 0 ) return null;

		return {
			indices: new Uint32Array( exp.memory.buffer, ptrOut, outCount ).slice(),
			sourceIndices: new Uint32Array( exp.memory.buffer, ptrSrc, merged ).slice()
		};

	} finally {

		_dealloc( exp, ptrSrc, count * 4 );
		_dealloc( exp, ptrOut, outCount * 4 );
		_dealloc( exp, ptrIndex, indexCount * 4 );
		_dealloc( exp, ptrItems, itemCount * 4 );
		_dealloc( exp, ptrData, floats * 4 );

	}

}

/**
 * Crease-angle normals kernel (Schrimp, `smp/geometry_utils.smp`) behind `BufferGeometryUtils.toCreasedNormals()`.
 * Bit-identical to the JavaScript version.
 *
 * @param {Float32Array} positions - Non-indexed triangle positions.
 * @param {number} creaseDot - Cosine of the crease angle.
 * @param {number} hashMultiplier - Quantization scale used to match vertex positions.
 * @return {?Float32Array} Vertex normals, or `null` when the JavaScript version must run.
 */
function wasmCreasedNormals( positions, creaseDot, hashMultiplier ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.creased_normals_f32 !== 'function' ) return null;

	const length = positions.length;
	if ( length === 0 || length > MAX_KERNEL_FLOATS || ! ( positions instanceof Float32Array ) ) return null;

	const bytes = length * 4;
	const ptrPos = _alloc( exp, bytes );
	const ptrNorm = _alloc( exp, bytes );

	try {

		new Float32Array( exp.memory.buffer, ptrPos, length ).set( positions );
		if ( exp.creased_normals_f32( ptrPos, length, creaseDot, hashMultiplier, ptrNorm, length ) === 0 ) return null;
		return new Float32Array( exp.memory.buffer, ptrNorm, length ).slice();

	} finally {

		_dealloc( exp, ptrNorm, bytes );
		_dealloc( exp, ptrPos, bytes );

	}

}

/**
 * Half-edge grouping kernel (Schrimp, `smp/geometry_utils.smp`) behind `groupHalfEdges()` in `RustyTopology.js`,
 * which documents the arrays.
 *
 * @param {Uint32Array} start - Start vertex per half edge, or `0xffffffff` to leave it out.
 * @param {Uint32Array} end - End vertex per half edge.
 * @return {?{ first: Uint32Array, next: Uint32Array }} The groups, or `null` when the JavaScript version must run.
 */
function wasmGroupHalfEdges( start, end ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.group_half_edges !== 'function' ) return null;

	const count = start.length, bytes = count * 4;
	if ( count === 0 || count > MAX_KERNEL_FLOATS / 4 || end.length !== count ) return null;

	const ptr = _alloc( exp, bytes * 4 );

	try {

		new Uint32Array( exp.memory.buffer, ptr, count ).set( start );
		new Uint32Array( exp.memory.buffer, ptr + bytes, count ).set( end );

		const groups = exp.group_half_edges( ptr, count, ptr + bytes, count, ptr + bytes * 2, count, ptr + bytes * 3, count ) >>> 0;

		return {
			first: new Uint32Array( exp.memory.buffer, ptr + bytes * 3, groups ).slice(),
			next: new Uint32Array( exp.memory.buffer, ptr + bytes * 2, count ).slice()
		};

	} finally {

		_dealloc( exp, ptr, bytes * 4 );

	}

}

/**
 * Edge split kernel (Schrimp, `smp/edge_split.smp`) behind `EdgeSplitModifier`. Same result as the JavaScript version.
 *
 * @param {Float32Array} positions - Vertex positions.
 * @param {(Uint16Array|Uint32Array)} index - Triangle indices.
 * @param {number} cutOff - Cosine of the angle above which two faces at a vertex are separated.
 * @return {?{ index: Uint32Array, sources: Uint32Array }} The new index, where copy `i` of a vertex has number
 * `index.length + i`, and the vertex behind each copy, or `null` when the JavaScript version must run.
 */
function wasmEdgeSplit( positions, index, cutOff ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.edge_split !== 'function' ) return null;

	const count = index.length, floats = positions.length;
	if ( count === 0 || floats === 0 || count > MAX_KERNEL_FLOATS / 4 || floats > MAX_KERNEL_FLOATS || ! ( positions instanceof Float32Array ) ) return null;

	const bytes = floats * 4 + count * 12;
	const ptrPos = _alloc( exp, bytes );
	const ptrIndex = ptrPos + floats * 4, ptrOut = ptrIndex + count * 4, ptrSources = ptrOut + count * 4;

	try {

		new Float32Array( exp.memory.buffer, ptrPos, floats ).set( positions );
		new Uint32Array( exp.memory.buffer, ptrIndex, count ).set( index );

		const copies = exp.edge_split( ptrPos, floats, ptrIndex, count, cutOff, ptrOut, count, ptrSources, count ) >>> 0;
		if ( copies === 0xffffffff ) return null;

		return {
			index: new Uint32Array( exp.memory.buffer, ptrOut, count ).slice(),
			sources: new Uint32Array( exp.memory.buffer, ptrSources, copies ).slice()
		};

	} finally {

		_dealloc( exp, ptrPos, bytes );

	}

}

/**
 * Triangle voxelizer (Schrimp, `smp/voxels.smp`) behind `LightProbeGridVoxelBaker.voxelizeScene()`. Same voxels as
 * the JavaScript version.
 *
 * @param {Array<{ positions: ArrayLike<number>, index: ?ArrayLike<number> }>} geometries - Vertex positions, 3 numbers
 * each, and triangle indices.
 * @param {Array<{ geometry: number, start: number, matrix: Array<number>, colors: Uint32Array, emissive: ?Float64Array }>} draws - What
 * to voxelize: the number of a geometry, its first index, the world matrix, one `0xffbbggrr` color per triangle (`0`
 * leaves it out) and 3 emissive values per triangle.
 * @param {{ x: number, y: number, z: number }} lo - World minimum of the voxels.
 * @param {number} voxelSize - World size of one voxel.
 * @param {{ x: number, y: number, z: number }} dims - Number of voxels per axis.
 * @param {Uint8Array} voxels - Receives RGBA8 voxels.
 * @return {?{ triangles: number, emissive: ?Uint16Array }} The number of triangles in the grid and the RGBA16F emissive
 * voxels (`null` when none emits), or `null` when the JavaScript version must run.
 */
function wasmVoxelizeTriangles( geometries, draws, lo, voxelSize, dims, voxels ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.voxelize_triangles !== 'function' ) return null;

	const voxelCount = dims.x * dims.y * dims.z;
	let floats = 0, indices = 0, triangles = 0, lights = 0;

	const parts = geometries.map( ( { positions, index } ) => {

		const part = { vertex: floats / 3, index: indices };
		floats += positions.length;
		indices += index !== null ? index.length : positions.length / 3;
		return part;

	} );

	for ( const draw of draws ) {

		triangles += draw.colors.length;
		if ( draw.emissive !== null ) lights += draw.emissive.length;

	}

	const drawFloats = draws.length * 20;
	const lightTexels = lights > 0 ? voxelCount * 4 : 0;
	const bytes = ( floats + drawFloats + lights ) * 8 + ( indices + triangles + voxelCount + 2 ) * 4 + lightTexels * 2;
	if ( triangles === 0 || floats === 0 || floats % 3 !== 0 || bytes > MAX_KERNEL_FLOATS * 4 ) return null;

	const ptr = _alloc( exp, bytes );
	const ptrDraws = ptr + floats * 8, ptrLights = ptrDraws + drawFloats * 8;
	const ptrIndex = ptrLights + lights * 8, ptrColors = ptrIndex + indices * 4, ptrVoxels = ptrColors + triangles * 4;
	const ptrStats = ptrVoxels + voxelCount * 4, ptrEmissive = ptrStats + 8;

	try {

		const buffer = exp.memory.buffer;
		const heapIndex = new Uint32Array( buffer, ptrIndex, indices );
		const heapDraws = new Float64Array( buffer, ptrDraws, drawFloats );

		geometries.forEach( ( { positions, index }, g ) => {

			const { vertex, index: first } = parts[ g ];
			new Float64Array( buffer, ptr + vertex * 24, positions.length ).set( positions );

			const count = index !== null ? index.length : positions.length / 3;
			for ( let i = 0; i < count; i ++ ) heapIndex[ first + i ] = vertex + ( index !== null ? index[ i ] : i );

		} );

		let color = 0, light = 0;

		draws.forEach( ( { geometry, start, matrix, colors, emissive }, d ) => {

			heapDraws.set( matrix, d * 20 );
			heapDraws.set( [ parts[ geometry ].index + start, colors.length, color, emissive !== null ? light : - 1 ], d * 20 + 16 );
			new Uint32Array( buffer, ptrColors + color * 4, colors.length ).set( colors );
			color += colors.length;

			if ( emissive !== null ) {

				new Float64Array( buffer, ptrLights + light * 24, emissive.length ).set( emissive );
				light += emissive.length / 3;

			}

		} );

		new Uint8Array( buffer, ptrVoxels, voxelCount * 4 ).fill( 0 );
		new Uint8Array( buffer, ptrEmissive, lightTexels * 2 ).fill( 0 );

		const done = exp.voxelize_triangles(
			ptr, floats, ptrIndex, indices, ptrDraws, drawFloats, ptrColors, triangles, ptrLights, lights,
			lo.x, lo.y, lo.z, voxelSize, dims.x, dims.y, dims.z,
			ptrVoxels, voxelCount, ptrEmissive, lightTexels, ptrStats, 2
		);

		if ( done === 0 ) return null;

		voxels.set( new Uint8Array( exp.memory.buffer, ptrVoxels, voxelCount * 4 ) );
		const stats = new Uint32Array( exp.memory.buffer, ptrStats, 2 );

		return {
			triangles: stats[ 0 ],
			emissive: stats[ 1 ] === 1 ? new Uint16Array( exp.memory.buffer, ptrEmissive, lightTexels ).slice() : null
		};

	} finally {

		_dealloc( exp, ptr, bytes );

	}

}

/**
 * Flood fill (Schrimp, `smp/voxels.smp`) behind `LightProbeGridVoxelBaker.updateProbeValidity()`.
 *
 * @param {Uint8Array} voxels - RGBA8 voxels. Alpha `0` is air.
 * @param {number} vx - Number of voxels along x.
 * @param {number} vy - Number of voxels along y.
 * @param {number} vz - Number of voxels along z.
 * @param {Array<number>} seeds - Voxels to start from.
 * @return {?Uint8Array} `1` for each voxel of air that a seed reaches, or `null` when the JavaScript version must run.
 */
function wasmFloodFillAir( voxels, vx, vy, vz, seeds ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.flood_fill_air !== 'function' ) return null;

	const count = vx * vy * vz;
	const bytes = count * 5 + seeds.length * 4;
	if ( count === 0 || bytes > MAX_KERNEL_FLOATS * 4 ) return null;

	const ptr = _alloc( exp, bytes );
	const ptrVoxels = ptr + seeds.length * 4, ptrMask = ptrVoxels + count * 4;

	try {

		new Uint32Array( exp.memory.buffer, ptr, seeds.length ).set( seeds );
		new Uint8Array( exp.memory.buffer, ptrVoxels, count * 4 ).set( voxels );
		exp.flood_fill_air( ptrVoxels, count * 4, vx, vy, vz, ptr, seeds.length, ptrMask, count );
		return new Uint8Array( exp.memory.buffer, ptrMask, count ).slice();

	} finally {

		_dealloc( exp, ptr, bytes );

	}

}

/**
 * Greedy voxel mesher (Schrimp, `smp/voxels.smp`) behind `buildMesh()` in `VOXLoader.js`. Same mesh as the
 * JavaScript version.
 *
 * @param {Uint8Array} data - Position and color index of each voxel.
 * @param {{ x: number, y: number, z: number }} size - The size of the model.
 * @param {Float32Array} palette - 256 colors.
 * @return {?{ positions: Float32Array, normals: Float32Array, colors: Float32Array, index: Uint32Array, used: Uint8Array }}
 * The mesh and a mark for each color it uses, or `null` when the JavaScript version must run.
 */
function wasmBuildVoxelMesh( data, size, palette ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.vox_quads !== 'function' || ! ( data instanceof Uint8Array ) || data.length === 0 ) return null;

	const { x, y, z } = size;
	if ( ! ( x > 0 && y > 0 && z > 0 && x <= 256 && y <= 256 && z <= 256 ) ) return null;

	const ptrData = _alloc( exp, data.length );
	const ptrPalette = _alloc( exp, 256 * 13 ), ptrUsed = ptrPalette + 256 * 12;
	let ptrQuads = 0, capacity = Math.min( Math.floor( data.length / 4 ) * 6, 1 << 16 ), quads = 0;
	let ptr = 0, bytes = 0;

	try {

		new Uint8Array( exp.memory.buffer, ptrData, data.length ).set( data );
		new Float32Array( exp.memory.buffer, ptrPalette, 768 ).set( palette );
		new Uint8Array( exp.memory.buffer, ptrUsed, 256 ).fill( 0 );

		ptrQuads = _alloc( exp, capacity * 8 );
		quads = exp.vox_quads( ptrData, data.length, x, y, z, ptrQuads, capacity * 2, ptrUsed, 256 ) >>> 0;

		if ( quads > capacity ) {

			_dealloc( exp, ptrQuads, capacity * 8 );
			ptrQuads = 0;
			capacity = quads;
			ptrQuads = _alloc( exp, capacity * 8 );
			exp.vox_quads( ptrData, data.length, x, y, z, ptrQuads, capacity * 2, ptrUsed, 256 );

		}

		const floats = quads * 12;
		bytes = floats * 12 + quads * 24;
		ptr = _alloc( exp, bytes );
		const ptrNormals = ptr + floats * 4, ptrColors = ptrNormals + floats * 4, ptrIndex = ptrColors + floats * 4;
		exp.vox_mesh( ptrQuads, quads * 2, x, y, z, ptrPalette, 768, ptr, floats, ptrNormals, floats, ptrColors, floats, ptrIndex, quads * 6 );

		const buffer = exp.memory.buffer;

		return {
			positions: new Float32Array( buffer, ptr, floats ).slice(),
			normals: new Float32Array( buffer, ptrNormals, floats ).slice(),
			colors: new Float32Array( buffer, ptrColors, floats ).slice(),
			index: new Uint32Array( buffer, ptrIndex, quads * 6 ).slice(),
			used: new Uint8Array( buffer, ptrUsed, 256 ).slice()
		};

	} finally {

		_dealloc( exp, ptr, bytes );
		_dealloc( exp, ptrQuads, capacity * 8 );
		_dealloc( exp, ptrPalette, 256 * 13 );
		_dealloc( exp, ptrData, data.length );

	}

}

/**
 * Quickhull (Schrimp, `smp/hull.smp`) behind `ConvexHull`. Same faces in the same order as the JavaScript version.
 *
 * @param {Float64Array} coordinates - Coordinates of the points.
 * @return {?{ tolerance: number, faces: Int32Array }} Six numbers for each face: the points at the head of its
 * edges and the twins of its edges (`3 * face + edge`), or `null` when the JavaScript version must run.
 */
function wasmConvexHull( coordinates ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.convex_hull !== 'function' ) return null;

	// A hull of n points has at most 2 n - 4 triangles.
	const length = coordinates.length;
	const capacity = length * 4;
	const bytes = 8 + length * 8 + capacity * 4;
	const ptr = _alloc( exp, bytes );
	const ptrCoordinates = ptr + 8, ptrFaces = ptrCoordinates + length * 8;

	try {

		new Float64Array( exp.memory.buffer, ptrCoordinates, length ).set( coordinates );
		const count = exp.convex_hull( ptrCoordinates, length, ptr, 1, ptrFaces, capacity ) >>> 0;
		if ( count === 0 ) return null;

		return {
			tolerance: new Float64Array( exp.memory.buffer, ptr, 1 )[ 0 ],
			faces: new Int32Array( exp.memory.buffer, ptrFaces, count * 6 ).slice()
		};

	} finally {

		_dealloc( exp, ptr, bytes );

	}

}

/**
 * Runs one of the kernels in `smp/weld.smp`.
 *
 * @private
 * @param {string} name - The name of the kernel.
 * @param {Float64Array} points - Coordinates of the points.
 * @param {...number} settings - The numbers that the kernel takes after the points.
 * @return {?{ groups: Uint32Array, count: number }} The groups, or `null` when the JavaScript version must run.
 */
function _groupPoints( name, points, ...settings ) {

	const exp = _getExports();
	const count = points.length / 3;
	if ( ! exp || typeof exp[ name ] !== 'function' || count < 32 || count > 1 << 27 ) return null;

	const slots = 2 ** Math.ceil( Math.log2( count * 2 ) );
	const bytes = points.length * 8 + ( count + slots ) * 4;
	const ptr = _alloc( exp, bytes );
	const ptrGroups = ptr + points.length * 8, ptrTable = ptrGroups + count * 4;

	try {

		new Float64Array( exp.memory.buffer, ptr, points.length ).set( points );
		new Uint32Array( exp.memory.buffer, ptrTable, slots ).fill( 0 );
		const groupCount = exp[ name ]( ptr, points.length, ...settings, ptrTable, slots, ptrGroups, count ) >>> 0;

		return { groups: new Uint32Array( exp.memory.buffer, ptrGroups, count ).slice(), count: groupCount };

	} finally {

		_dealloc( exp, ptr, bytes );

	}

}

/**
 * Groups points by rounded coordinates (Schrimp, `smp/weld.smp`), for `groupPoints()` in `RustyWeld.js`.
 *
 * @param {Float64Array} points - Coordinates of the points.
 * @param {number} scale - Steps of the grid per unit.
 * @param {number} offset - Moves the grid, in steps.
 * @return {?{ groups: Uint32Array, count: number }} The group of each point and the number of groups, or `null` when
 * the JavaScript version must run.
 */
function wasmGroupPoints( points, scale, offset ) {

	return _groupPoints( 'group_points', points, scale, offset );

}

/**
 * Groups points by distance (Schrimp, `smp/weld.smp`), for `weldPoints()` in `RustyWeld.js`.
 *
 * @param {Float64Array} points - Coordinates of the points.
 * @param {number} tolerance - The distance.
 * @return {?{ groups: Uint32Array, count: number }} The group of each point and the number of groups, or `null` when
 * the JavaScript version must run.
 */
function wasmWeldPoints( points, tolerance ) {

	return _groupPoints( 'weld_points', points, tolerance );

}

/**
 * Tells whether a mesh is closed and faces outwards (Schrimp, `smp/solid.smp`), for `computeSolidVoxels()` in
 * `VXGISceneCollector.js`.
 *
 * @param {Float32Array} positions - Vertex positions.
 * @param {?TypedArray} index - The index, or `null`.
 * @return {?boolean} The answer, or `null` when the JavaScript version must run.
 */
function wasmIsSolid( positions, index ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.is_solid !== 'function' || positions.length === 0 ) return null;

	const corners = index !== null ? index.length : 0;
	const bytes = ( positions.length + corners ) * 4;
	const ptr = _alloc( exp, bytes );

	try {

		new Float32Array( exp.memory.buffer, ptr, positions.length ).set( positions );
		if ( index !== null ) new Uint32Array( exp.memory.buffer, ptr + positions.length * 4, corners ).set( index );
		const answer = exp.is_solid( ptr, positions.length, ptr + positions.length * 4, corners );

		return answer === 2 ? null : answer === 1;

	} finally {

		_dealloc( exp, ptr, bytes );

	}

}

/**
 * Marks the sub-voxels inside closed meshes (Schrimp, `smp/solid.smp`), for `computeSolidVoxels()` in
 * `VXGISceneCollector.js`.
 *
 * @param {Array<{ positions: Float32Array, index: ?TypedArray, matrices: Array<Matrix4> }>} meshes - The meshes and
 * their world matrices.
 * @param {Vector3} boundsMin - The minimum corner of the voxel grid.
 * @param {number} voxelSize - The size of a voxel.
 * @param {Vector3} gridSize - The number of voxels per axis.
 * @param {Uint8Array} target - One byte per voxel that receives the 2x2x2 sub-voxel bits.
 * @return {boolean} Whether the kernel ran.
 */
function wasmFillSolid( meshes, boundsMin, voxelSize, gridSize, target ) {

	const exp = _getExports();
	const { x, y, z } = gridSize;
	const voxels = x * y * z;
	if ( ! exp || typeof exp.fill_solid !== 'function' || voxels > target.length || ! ( voxels > 0 && y * z < 2 ** 28 ) ) return false;

	const bytes = 160 + voxels;
	const ptrMatrix = _alloc( exp, bytes ), ptrVoxels = ptrMatrix + 160;
	let ptr = 0, meshBytes = 0;

	try {

		new Uint8Array( exp.memory.buffer, ptrVoxels, voxels ).set( target.subarray( 0, voxels ) );

		for ( const { positions, index, matrices } of meshes ) {

			const corners = index !== null ? index.length : 0;
			meshBytes = ( positions.length + corners ) * 4;
			ptr = _alloc( exp, meshBytes );

			const ptrIndex = ptr + positions.length * 4;
			new Float32Array( exp.memory.buffer, ptr, positions.length ).set( positions );
			if ( index !== null ) new Uint32Array( exp.memory.buffer, ptrIndex, corners ).set( index );

			for ( const matrix of matrices ) {

				const values = new Float64Array( exp.memory.buffer, ptrMatrix, 20 );
				values.set( matrix.elements );
				values[ 16 ] = boundsMin.x;
				values[ 17 ] = boundsMin.y;
				values[ 18 ] = boundsMin.z;
				values[ 19 ] = 2 / voxelSize;
				exp.fill_solid( ptr, positions.length, ptrIndex, corners, ptrMatrix, 20, x, y, z, ptrVoxels, voxels );

			}

			_dealloc( exp, ptr, meshBytes );
			ptr = 0;

		}

		target.set( new Uint8Array( exp.memory.buffer, ptrVoxels, voxels ) );

		return true;

	} finally {

		_dealloc( exp, ptr, meshBytes );
		_dealloc( exp, ptrMatrix, bytes );

	}

}

/**
 * Writes a string into linear memory as UTF-8.
 *
 * @private
 * @param {Object} exp - WASM exports.
 * @param {string|ArrayBuffer} text - The text, or its bytes.
 * @return {{ ptr: number, size: number, written: number }} The buffer, its size and the length of the text in it.
 */
function _writeText( exp, text ) {

	if ( typeof text !== 'string' ) {

		const size = text.byteLength, ptr = _alloc( exp, size );
		new Uint8Array( exp.memory.buffer, ptr, size ).set( new Uint8Array( text ) );
		return { ptr, size, written: size };

	}

	// ASCII needs one byte per character, other characters at most three
	const encoder = new TextEncoder();
	let size = text.length;
	let ptr = _alloc( exp, size );
	let { read, written } = encoder.encodeInto( text, new Uint8Array( exp.memory.buffer, ptr, size ) );

	if ( read < text.length ) {

		_dealloc( exp, ptr, size );
		size = text.length * 3;
		ptr = _alloc( exp, size );
		( { read, written } = encoder.encodeInto( text, new Uint8Array( exp.memory.buffer, ptr, size ) ) );

	}

	return { ptr, size, written };

}

const _latin = /*@__PURE__*/ new TextEncoder();
let _tens = null;

/**
 * The powers 10^-292 to 10^324 for `print_rows`: the upper 128 bits of each, rounded up, as two numbers.
 *
 * @private
 * @return {BigUint64Array} The powers.
 */
function _getTens() {

	if ( _tens !== null ) return _tens;

	_tens = new BigUint64Array( 1234 );

	for ( let i = 0; i < 617; i ++ ) {

		const e = i - 292, power = 10n ** BigInt( Math.abs( e ) ), bits = power.toString( 2 ).length;
		let g;

		if ( e >= 0 ) g = bits > 128 ? ( power >> BigInt( bits - 128 ) ) + 1n : power << BigInt( 128 - bits );
		else g = ( 1n << BigInt( 127 + bits ) ) / power + 1n;

		_tens[ i * 2 ] = g >> 64n;
		_tens[ i * 2 + 1 ] = g & 0xffffffffffffffffn;

	}

	return _tens;

}

/**
 * Writes rows of numbers as text (Schrimp, `smp/text.smp`), for `printRows()` of `RustyNumbers.js`.
 *
 * @param {string} row - The text of a row, with `#` for the next number, `~` for the next number with 7 digits, and
 * `=` for the same number again.
 * @param {Float64Array} values - The numbers of all rows.
 * @return {?string} The text, or `null` when JavaScript must write it.
 */
function wasmPrintRows( row, values ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.print_rows !== 'function' ) return null;

	const bytes = _latin.encode( row ), each = row.split( /[#~]/ ).length - 1, places = each + row.split( '=' ).length - 1;
	if ( each === 0 || values.length % each !== 0 ) return null;

	const tens = _getTens(), rows = Math.max( 1, Math.floor( 65536 / each ) ), space = rows * ( bytes.length + places * 25 );
	const ptrTens = _alloc( exp, tens.byteLength + rows * each * 8 + space + bytes.length ), ptrValues = ptrTens + tens.byteLength, ptrText = ptrValues + rows * each * 8, ptrRow = ptrText + space;
	const decoder = new TextDecoder();
	let text = '';

	try {

		new BigUint64Array( exp.memory.buffer, ptrTens, tens.length ).set( tens );
		new Uint8Array( exp.memory.buffer, ptrRow, bytes.length ).set( bytes );

		for ( let i = 0; i < values.length; i += rows * each ) {

			const part = values.subarray( i, i + rows * each );
			new Float64Array( exp.memory.buffer, ptrValues, part.length ).set( part );

			const length = exp.print_rows( ptrRow, bytes.length, ptrValues, part.length, ptrTens, tens.length, ptrText, space );
			if ( length === 0 ) return null;

			text += decoder.decode( new Uint8Array( exp.memory.buffer, ptrText, length ) );

		}

	} finally {

		_dealloc( exp, ptrTens, tens.byteLength + rows * each * 8 + space + bytes.length );

	}

	return text;

}

/**
 * Parses a list of numbers (Schrimp, `smp/obj.smp`). Same result as splitting the text and calling `parseFloat()` or
 * `parseInt()` for each item.
 *
 * @param {string} text - The numbers.
 * @param {boolean} [commas=false] - Whether commas separate the items, instead of white space.
 * @param {boolean} [integers=false] - Whether to read integers.
 * @param {number} [columns=0] - The number of items that each line must have, apart from blank lines. `0` for any.
 * @return {?Float64Array} The numbers, or `null` when the JavaScript version must run.
 */
function wasmParseNumbers( text, commas = false, integers = false, columns = 0 ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.parse_numbers !== 'function' || text.length === 0 || text.length > 1 << 28 ) return null;

	const { ptr: ptrText, size, written } = _writeText( exp, text );
	const capacity = ( written >> 1 ) + 1, bytes = 16 + capacity * 8;
	let ptr = 0, unusual = 0;

	try {

		ptr = _alloc( exp, bytes );
		new Uint32Array( exp.memory.buffer, ptr, 4 ).set( [ 0, 0, columns, 0 ] );

		let result;

		while ( ( result = exp.parse_numbers( ptrText, written, commas ? 1 : 0, integers ? 1 : 0, ptr, 4, ptr + 16, capacity ) ) !== 1 ) {

			if ( result === 2 ) continue;
			if ( result === 3 ) return null;

			// an unusual item, such as NaN or a number with more than 19 digits

			const state = new Uint32Array( exp.memory.buffer, ptr, 2 );
			const bytesOfText = new Uint8Array( exp.memory.buffer, ptrText, written );
			let start = state[ 0 ];
			const isBlank = ( byte ) => byte === 32 || ( byte >= 9 && byte <= 13 );

			if ( ! commas ) while ( isBlank( bytesOfText[ start ] ) ) start ++;

			let end = start;
			while ( end < written && ( commas ? bytesOfText[ end ] !== 44 : ! isBlank( bytesOfText[ end ] ) ) ) end ++;

			// one of these costs as much as the kernel saves on about 30 others

			if ( ++ unusual > 100 + state[ 1 ] / 32 || end - start > 1000 || state[ 1 ] === capacity ) return null;

			const item = bytesOfText.subarray( start, end );
			if ( item.some( ( byte ) => byte > 127 ) ) return null;

			const word = String.fromCharCode( ...item );
			new Float64Array( exp.memory.buffer, ptr + 16, capacity )[ state[ 1 ] ++ ] = integers ? parseInt( word ) : parseFloat( word );
			state[ 0 ] = commas ? end + 1 : end;

		}

		const count = new Uint32Array( exp.memory.buffer, ptr, 2 )[ 1 ];

		return count > 0 ? new Float64Array( exp.memory.buffer, ptr + 16, count ).slice() : null;

	} finally {

		_dealloc( exp, ptr, bytes );
		_dealloc( exp, ptrText, size );

	}

}

/**
 * Reads the lines of a text that consist of three numbers (Schrimp, `smp/obj.smp`), for `LUTCubeLoader`.
 *
 * @param {string} text - The text.
 * @return {?Float64Array} The numbers, or `null` when the JavaScript version must run.
 */
function wasmParseTriples( text ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.parse_triples !== 'function' || text.length === 0 || text.length > 1 << 28 ) return null;

	const { ptr: ptrText, size, written } = _writeText( exp, text );
	const capacity = ( Math.floor( written / 6 ) + 1 ) * 3, bytes = 8 + capacity * 8;
	let ptr = 0;

	try {

		ptr = _alloc( exp, bytes );
		new Uint32Array( exp.memory.buffer, ptr, 2 ).fill( 0 );

		let result;
		do result = exp.parse_triples( ptrText, written, ptr, 2, ptr + 8, capacity ); while ( result === 2 );
		if ( result === 0 ) return null;

		return new Float64Array( exp.memory.buffer, ptr + 8, new Uint32Array( exp.memory.buffer, ptr, 2 )[ 1 ] ).slice();

	} finally {

		_dealloc( exp, ptr, bytes );
		_dealloc( exp, ptrText, size );

	}

}

/**
 * Reads an ASCII STL file (Schrimp, `smp/obj.smp`), for `STLLoader.js`.
 *
 * @param {string|ArrayBuffer} data - The file.
 * @return {?{ position: Float32Array, normal: Float32Array, solids: Array<{ text: string, start: number, count: number }> }}
 * Three vertices for each facet with its normal, and for each solid its first two lines, at most to its end, first vertex and vertices. `null`
 * when a facet does not have one normal and three vertices, or when the kernel cannot run.
 */
function wasmParseFacets( data ) {

	const exp = _getExports(), length = typeof data === 'string' ? data.length : data.byteLength;
	if ( ! exp || typeof exp.parse_facets !== 'function' || length === 0 || length > 1 << 28 ) return null;

	const { ptr: ptrText, size, written } = _writeText( exp, data );

	// A facet has at least 84 characters. There is room for 4096 solids and for one unusual number per facet
	const facetsMost = Math.floor( written / 84 ) + 100, floats = 9 * facetsMost, bytes = 24 + 4 * 8192 + 8 * facetsMost + 8 * floats;
	let ptr = 0;

	try {

		ptr = _alloc( exp, bytes );
		const ptrSolids = ptr + 24, ptrOdd = ptrSolids + 4 * 8192, ptrPosition = ptrOdd + 8 * facetsMost, ptrNormal = ptrPosition + 4 * floats;
		new Uint32Array( exp.memory.buffer, ptr, 5 ).fill( 0 );

		let result;
		do result = exp.parse_facets( ptrText, written, ptr, 5, ptrSolids, 8192, ptrOdd, 2 * facetsMost, ptrPosition, floats, ptrNormal, floats ); while ( result === 2 );
		if ( result === 0 ) return null;

		const { buffer } = exp.memory, [ , facets, count, odds ] = new Uint32Array( buffer, ptr, 4 );
		const position = new Float32Array( buffer, ptrPosition, 9 * facets ).slice(), normal = new Float32Array( buffer, ptrNormal, 9 * facets ).slice();
		const characters = new Uint8Array( buffer, ptrText, written ), odd = new Uint32Array( buffer, ptrOdd, 2 * odds );

		for ( let i = 0; i < odds; i ++ ) {

			let number = '';
			for ( let at = odd[ 2 * i ]; characters[ at ] > 32; at ++ ) number += String.fromCharCode( characters[ at ] );

			const value = parseFloat( number ), facet = Math.floor( odd[ 2 * i + 1 ] / 12 ), k = odd[ 2 * i + 1 ] % 12;
			if ( k < 3 ) normal[ 9 * facet + k ] = normal[ 9 * facet + 3 + k ] = normal[ 9 * facet + 6 + k ] = value;
			else position[ 9 * facet + k - 3 ] = value;

		}

		const firstLines = ( start ) => {

			const end = characters.indexOf( 10, characters.indexOf( 10, start ) + 1 );
			const lines = new TextDecoder().decode( characters.subarray( start, end > start ? end : written ) ), last = lines.indexOf( 'endsolid' );
			return last < 0 ? lines : lines.slice( 0, last + 8 );

		};

		const places = new Uint32Array( buffer, ptrSolids, 2 * count );
		const solids = Array.from( { length: count }, ( _, i ) => ( {
			text: firstLines( places[ 2 * i ] ),
			start: 3 * places[ 2 * i + 1 ],
			count: 3 * ( ( i + 1 < count ? places[ 2 * i + 3 ] : facets ) - places[ 2 * i + 1 ] )
		} ) );

		return { position, normal, solids };

	} finally {

		_dealloc( exp, ptr, bytes );
		_dealloc( exp, ptrText, size );

	}

}

/**
 * OBJ parser (Schrimp, `smp/obj.smp`) behind `OBJLoader`. Reads the `v`, `vt`, `vn` and `f` lines and leaves the
 * others to the caller.
 *
 * @param {string} text - The OBJ file.
 * @return {?{
 *   vertices: Float64Array, colors: ?Float64Array, positions: Float32Array, normals: Float32Array, uvs: Float32Array,
 *   corners: Uint32Array, lines: Array<string>, triangles: Array<number>, mapped: Array<boolean>
 * }} The vertices and their colors (`NaN` for a vertex without color, `null` when no vertex has one), the corners of all
 * triangles (`corners` holds their vertices, only when there are colors), and the other lines with the number of
 * triangles before each line and whether triangles since the line before it use texture coordinates. The last two lists
 * have one more entry for the end of the file. `null` when the JavaScript version must run.
 */
function wasmParseOBJ( text ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.obj_parse !== 'function' || text.length === 0 || text.length > 1 << 28 ) return null;

	const { ptr: ptrText, size, written } = _writeText( exp, text );
	const ptrCounts = _alloc( exp, 24 );
	let ptr = 0, bytes = 0;

	try {

		if ( exp.obj_count( ptrText, written, ptrCounts, 6 ) === 0 ) return null;

		const [ vertices, , , triangles, others, colored ] = new Uint32Array( exp.memory.buffer, ptrCounts, 6 );
		const colorFloats = colored * vertices * 3, corners = triangles * 3, cornerCount = colored * corners, entries = ( others + 1 ) * 4;

		bytes = ( vertices * 3 + colorFloats ) * 8 + ( corners * 8 + cornerCount + entries ) * 4;
		if ( bytes > 1 << 30 ) return null;

		ptr = _alloc( exp, bytes );
		const ptrColors = ptr + vertices * 24, ptrPositions = ptrColors + colorFloats * 8, ptrNormals = ptrPositions + corners * 12;
		const ptrUVs = ptrNormals + corners * 12, ptrCorners = ptrUVs + corners * 8, ptrLines = ptrCorners + cornerCount * 4;

		const done = exp.obj_parse(
			ptrText, written, ptr, vertices * 3, ptrColors, colorFloats, ptrPositions, corners * 3, ptrNormals, corners * 3,
			ptrUVs, corners * 2, ptrCorners, cornerCount, ptrLines, entries
		);

		if ( done === 0 ) return null;

		const buffer = exp.memory.buffer;
		const table = new Uint32Array( buffer, ptrLines, entries );
		const decoder = new TextDecoder( 'utf-8', { ignoreBOM: true } );
		const lines = [], before = [], mapped = [];

		for ( let i = 0; i <= others; i ++ ) {

			if ( i < others ) lines.push( decoder.decode( new Uint8Array( buffer, ptrText + table[ i * 4 ], table[ i * 4 + 1 ] - table[ i * 4 ] ) ) );
			before.push( table[ i * 4 + 2 ] );
			mapped.push( table[ i * 4 + 3 ] === 1 );

		}

		return {
			vertices: new Float64Array( buffer, ptr, vertices * 3 ).slice(),
			colors: colored === 1 ? new Float64Array( buffer, ptrColors, colorFloats ).slice() : null,
			positions: new Float32Array( buffer, ptrPositions, corners * 3 ).slice(),
			normals: new Float32Array( buffer, ptrNormals, corners * 3 ).slice(),
			uvs: new Float32Array( buffer, ptrUVs, corners * 2 ).slice(),
			corners: new Uint32Array( buffer, ptrCorners, cornerCount ).slice(),
			lines,
			triangles: before,
			mapped
		};

	} finally {

		_dealloc( exp, ptr, bytes );
		_dealloc( exp, ptrCounts, 24 );
		_dealloc( exp, ptrText, size );

	}

}

/**
 * EXR block encoder (Schrimp, `smp/exr.smp`) behind `EXRExporter`. Turns RGBA rows into channel-planar
 * half or float lines and prepares them for a compression method. Same bytes as the JavaScript version.
 *
 * @param {(Float32Array|Uint16Array)} data - RGBA pixels as float or half-float values, bottom row first.
 * @param {number} width - Image width.
 * @param {number} height - Image height.
 * @param {number} firstLine - First output line of the block, counted from the top.
 * @param {number} lines - Number of lines in the block.
 * @param {boolean} half - Whether to write half-float (`true`) or float (`false`) channels.
 * @param {number} step - `0` for plain lines, `1` for byte reorder and predictor (RLE, ZIP), `2` for PIZ.
 * @return {?{ data: ?Uint8Array, clamped: number }} The bytes (`null` when PIZ does not make the block smaller) and the
 * number of values clamped to the half-float range, or `null` when the JavaScript version must run.
 */
function wasmEncodeEXRBlock( data, width, height, firstLine, lines, half, step ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.exr_block_f32 !== 'function' ) return null;

	const isFloat = data instanceof Float32Array;
	if ( ( ! isFloat && ! ( data instanceof Uint16Array ) ) || data.length < width * height * 4 ) return null;

	const count = width * lines * 4;
	const rawBytes = count * ( half ? 2 : 4 );
	if ( count === 0 || count > MAX_KERNEL_FLOATS ) return null;

	const start = width * ( height - firstLine - lines ) * 4;
	const ptrData = _alloc( exp, count * data.BYTES_PER_ELEMENT );
	const ptrOut = _alloc( exp, rawBytes );
	const ptrClamped = _alloc( exp, 4 );

	try {

		const TypedArray = isFloat ? Float32Array : Uint16Array;
		new TypedArray( exp.memory.buffer, ptrData, count ).set( data.subarray( start, start + count ) );
		new Uint32Array( exp.memory.buffer, ptrClamped, 1 )[ 0 ] = 0;

		const kernel = isFloat ? exp.exr_block_f32 : exp.exr_block_f16;
		const size = kernel( ptrData, count, width, half ? 1 : 0, step, ptrOut, rawBytes, ptrClamped, 1 ) >>> 0;

		return {
			data: size > 0 ? new Uint8Array( exp.memory.buffer, ptrOut, size ).slice() : null,
			clamped: new Uint32Array( exp.memory.buffer, ptrClamped, 1 )[ 0 ]
		};

	} finally {

		_dealloc( exp, ptrClamped, 4 );
		_dealloc( exp, ptrOut, rawBytes );
		_dealloc( exp, ptrData, count * data.BYTES_PER_ELEMENT );

	}

}

/**
 * EXR block decoder (Schrimp, `smp/exr.smp` and `smp/inflate.smp`) behind `EXRLoader`. Decompresses a
 * ZIP or PIZ block into channel-planar lines.
 *
 * @param {Uint8Array} data - The compressed block.
 * @param {number} width - Block width in pixels.
 * @param {number} lines - Number of lines in the block.
 * @param {number} pixelBytes - Bytes per pixel, all channels together.
 * @param {number} [pizWords=0] - For a PIZ block, the 16-bit words per sample: `1` for half, `2` for float. `0` means ZIP.
 * @return {?Uint8Array} The lines, or `null` when the JavaScript version must run (also for damaged data).
 */
function wasmUnpackEXRBlock( data, width, lines, pixelBytes, pizWords = 0 ) {

	const size = width * lines * pixelBytes;

	return _unpack( 'exr_unpiz_block', data, size, ( exp, ptrIn, ptrOut ) => pizWords > 0 ?
		exp.exr_unpiz_block( ptrIn, data.length, width, lines, pixelBytes / ( pizWords * 2 ), pizWords, ptrOut, size / 2 ) :
		exp.exr_unzip_block( ptrIn, data.length, ptrOut, size )
	);

}

/**
 * Deflate decompressor (Schrimp, `smp/inflate.smp`). Faster than fflate when the decompressed size is known.
 *
 * @param {Uint8Array} data - Bytes that contain a raw deflate stream.
 * @param {number} start - Where the stream starts: `0`, or `2` for zlib data.
 * @param {number} size - Exact decompressed size in bytes.
 * @return {?Uint8Array} The decompressed bytes, or `null` when the JavaScript version must run (also for damaged data).
 */
function wasmInflate( data, start, size ) {

	return _unpack( 'inflate_raw', data, size, ( exp, ptrIn, ptrOut ) => exp.inflate_raw( ptrIn, data.length, start, ptrOut, size ) );

}

/**
 * Copies `data` into WASM memory and runs a kernel that fills `size` output bytes.
 *
 * @private
 * @param {string} name - Export that must exist.
 * @param {Uint8Array} data - Input bytes.
 * @param {number} size - Output size in bytes.
 * @param {function(Object, number, number): number} run - Calls the kernel. Returns `0` when it failed.
 * @return {?Uint8Array} The output bytes or `null`.
 */
function _unpack( name, data, size, run ) {

	const exp = _getExports();
	if ( ! exp || typeof exp[ name ] !== 'function' ) return null;
	if ( data.length === 0 || data.length > MAX_KERNEL_FLOATS || ! ( size > 0 && size <= MAX_KERNEL_FLOATS * 4 ) ) return null;

	const ptrIn = _alloc( exp, data.length );
	const ptrOut = _alloc( exp, size );

	try {

		new Uint8Array( exp.memory.buffer, ptrIn, data.length ).set( data );
		return run( exp, ptrIn, ptrOut ) === 1 ? new Uint8Array( exp.memory.buffer, ptrOut, size ).slice() : null;

	} finally {

		_dealloc( exp, ptrOut, size );
		_dealloc( exp, ptrIn, data.length );

	}

}

/**
 * Chart validation kernel (Schrimp, `smp/unwrap.smp`) behind `unwrapUVs()`: flipped triangles, stretch, area
 * ratio and overlap. Same result as the JavaScript version.
 *
 * @param {Array<{ x: number, y: number, z: number }>} positions - Chart vertices.
 * @param {Array<Array<number>>} triangles - Vertex indices, three per triangle.
 * @param {Array<Array<number>>} uv - One `[ u, v ]` pair per vertex.
 * @param {number} worldArea - Area of the triangles in 3D.
 * @param {number} maxStretch - Largest stretch of a triangle.
 * @param {number} maxAreaRatio - Largest deviation of a triangle from the mean area scale.
 * @return {?{ valid: boolean, area: number, maxStretch: number }} The UV area and largest stretch of a valid chart, or `null` when the JavaScript version must run.
 */
function wasmCheckChart( positions, triangles, uv, worldArea, maxStretch, maxAreaRatio ) {

	return _runChart( 'unwrap_check_chart', positions, triangles, uv, ( exp, args, ptrOut ) => {

		const state = exp.unwrap_check_chart( ...args, worldArea, maxStretch, maxAreaRatio, ptrOut, 2 );
		const out = new Float64Array( exp.memory.buffer, ptrOut, 2 );
		return state === 2 ? null : { valid: state === 1, area: out[ 0 ], maxStretch: out[ 1 ] };

	} );

}

/**
 * Least squares conformal map solver (Schrimp, `smp/unwrap.smp`) behind `unwrapUVs()`. Bit-identical to the
 * JavaScript version.
 *
 * @param {Array<{ x: number, y: number, z: number }>} positions - Chart vertices.
 * @param {Array<Array<number>>} triangles - Vertex indices, three per triangle.
 * @param {Array<Array<number>>} initial - Start values, one `[ u, v ]` pair per vertex.
 * @return {?Array<Array<number>>} The solution, or `null` when the JavaScript version must run (also when there is no solution).
 */
function wasmSolveLSCM( positions, triangles, initial ) {

	return _runChart( 'unwrap_lscm', positions, triangles, initial, ( exp, args ) => {

		if ( exp.unwrap_lscm( ...args ) !== 1 ) return null;
		const solution = new Float64Array( exp.memory.buffer, args[ 4 ], args[ 5 ] );
		return initial.map( ( p, i ) => [ solution[ i * 2 ], solution[ i * 2 + 1 ] ] );

	} );

}

/**
 * Copies a UV chart into WASM memory and runs a kernel on it.
 *
 * @private
 * @param {string} name - Export that must exist.
 * @param {Array<{ x: number, y: number, z: number }>} positions - Chart vertices.
 * @param {Array<Array<number>>} triangles - Vertex indices, three per triangle.
 * @param {Array<Array<number>>} uv - One `[ u, v ]` pair per vertex.
 * @param {function(Object, Array<number>, number): any} run - Gets the exports, pointer and length of the three arrays, and room for two doubles.
 * @return {any} The result of `run`, or `null` without kernels.
 */
function _runChart( name, positions, triangles, uv, run ) {

	const exp = _getExports();
	if ( ! exp || typeof exp[ name ] !== 'function' ) return null;

	const vertices = positions.length, faces = triangles.length;
	if ( vertices === 0 || faces === 0 || vertices > MAX_KERNEL_FLOATS / 8 || faces > MAX_KERNEL_FLOATS / 8 ) return null;

	const bytes = vertices * 40 + faces * 12 + 16;
	const ptrOut = _alloc( exp, bytes );
	const ptrPositions = ptrOut + 16, ptrUV = ptrPositions + vertices * 24, ptrTriangles = ptrUV + vertices * 16;

	try {

		const values = new Float64Array( exp.memory.buffer, ptrPositions, vertices * 5 );
		const indices = new Uint32Array( exp.memory.buffer, ptrTriangles, faces * 3 );

		for ( let i = 0; i < vertices; i ++ ) {

			const p = positions[ i ], q = uv[ i ];
			values[ i * 3 ] = p.x; values[ i * 3 + 1 ] = p.y; values[ i * 3 + 2 ] = p.z;
			values[ vertices * 3 + i * 2 ] = q[ 0 ]; values[ vertices * 3 + i * 2 + 1 ] = q[ 1 ];

		}

		for ( let i = 0; i < faces; i ++ ) {

			const t = triangles[ i ];
			indices[ i * 3 ] = t[ 0 ]; indices[ i * 3 + 1 ] = t[ 1 ]; indices[ i * 3 + 2 ] = t[ 2 ];

		}

		return run( exp, [ ptrPositions, vertices * 3, ptrTriangles, faces * 3, ptrUV, vertices * 2 ], ptrOut );

	} finally {

		_dealloc( exp, ptrOut, bytes );

	}

}

/**
 * Copies arrays into WASM memory, one after the other, runs a kernel on them and copies some back.
 *
 * @private
 * @param {?Object} exp - The exports of the WASM module.
 * @param {string} name - The name of the kernel.
 * @param {Array<TypedArray>} arrays - The arrays that the kernel takes as its first parameters.
 * @param {Array<TypedArray>} results - Those of them that the kernel changes.
 * @param {...number} settings - The numbers that the kernel takes after the arrays.
 * @return {number} What the kernel returns, or 0 when it did not run.
 */
function _runOnArrays( exp, name, arrays, results, ...settings ) {

	return _runKernel( exp, name, arrays, arrays, results, settings );

}

/**
 * Like `_runOnArrays()`, for a kernel that fills its last arrays completely, so that they need not be copied into WASM
 * memory first.
 *
 * @private
 * @param {?Object} exp - The exports of the WASM module.
 * @param {string} name - The name of the kernel.
 * @param {Array<TypedArray>} inputs - The arrays that the kernel reads, its first parameters.
 * @param {Array<TypedArray>} outputs - The arrays that the kernel fills, its next parameters.
 * @param {...number} settings - The numbers that the kernel takes after the arrays.
 * @return {number} What the kernel returns, or 0 when it did not run.
 */
function _runInto( exp, name, inputs, outputs, ...settings ) {

	return _runKernel( exp, name, [ ...inputs, ...outputs ], inputs, outputs, settings );

}

/**
 * Runs a kernel for `_runOnArrays()` and `_runInto()`.
 *
 * @private
 * @param {?Object} exp - The exports of the WASM module.
 * @param {string} name - The name of the kernel.
 * @param {Array<TypedArray>} arrays - All of its arrays.
 * @param {Array<TypedArray>} inputs - Those to copy into WASM memory.
 * @param {Array<TypedArray>} results - Those to copy back.
 * @param {Array<number>} settings - Its other parameters.
 * @return {number} What the kernel returns, or 0 when it did not run.
 */
function _runKernel( exp, name, arrays, inputs, results, settings ) {

	const bytes = arrays.reduce( ( sum, array ) => sum + ( array.byteLength + 7 & ~ 7 ), 0 );
	if ( ! exp || typeof exp[ name ] !== 'function' || bytes === 0 || bytes > MAX_KERNEL_FLOATS * 8 ) return 0;

	const ptr = _alloc( exp, bytes );
	const starts = [];
	let next = ptr;

	try {

		for ( const array of arrays ) {

			if ( inputs.includes( array ) ) new array.constructor( exp.memory.buffer, next, array.length ).set( array );
			starts.push( next );
			next += array.byteLength + 7 & ~ 7;

		}

		const answer = exp[ name ]( ...arrays.flatMap( ( array, i ) => [ starts[ i ], array.length ] ), ...settings );
		if ( answer === 0 ) return 0;

		for ( const array of results ) array.set( new array.constructor( exp.memory.buffer, starts[ arrays.indexOf( array ) ], array.length ) );

		return answer;

	} finally {

		_dealloc( exp, ptr, bytes );

	}

}

/**
 * Moves points by a Bernstein-Bézier lattice (Schrimp, `smp/deform.smp`), for `MeshDeformer.js`.
 *
 * @param {Float32Array} positions - The points, changed in place.
 * @param {Float32Array} offsets - The offset of each control point, along z first and x last.
 * @param {Array<number>} counts - Control points along x, y and z.
 * @param {Array<number>} min - Lowest corner of the lattice.
 * @param {Array<number>} scale - One divided by the size of the lattice.
 * @param {number} amount - How much of the offsets to apply.
 * @return {boolean} Whether the kernel ran.
 */
function wasmLatticeDeform( positions, offsets, counts, min, scale, amount ) {

	return _runOnArrays( _getExports(), 'lattice_deform', [ positions, offsets ], [ positions ], ...counts, ...min, ...scale, amount ) === 1;

}

/**
 * Computes the normal of a surface at each of its points (Schrimp, `smp/deform.smp`), for `MeshDeformer.js`.
 *
 * @param {Float32Array} positions - Vertex positions.
 * @param {Uint32Array} firsts - A vertex of each point.
 * @param {Uint32Array} triangles - The points of each triangle.
 * @param {Float32Array} normals - Receives the unit normals, or zeros where there is no surface.
 * @return {boolean} Whether the kernel ran.
 */
function wasmPointNormals( positions, firsts, triangles, normals ) {

	return _runOnArrays( _getExports(), 'point_normals', [ positions, firsts, triangles, normals ], [ normals ] ) === 1;

}

/**
 * Turns vertex normals the way the surface around them has turned (Schrimp, `smp/deform.smp`), for `MeshDeformer.js`.
 *
 * @param {Float32Array} positions - Vertex positions now.
 * @param {Uint32Array} firsts - A vertex of each point.
 * @param {Uint32Array} triangles - The points of each triangle.
 * @param {Uint32Array} points - The point of each vertex.
 * @param {Float32Array} before - The normals of the points at rest, from `wasmPointNormals()`.
 * @param {Float32Array} restNormals - Vertex normals at rest.
 * @param {Float32Array} normals - Receives the vertex normals.
 * @return {boolean} Whether the kernel ran.
 */
function wasmTurnNormals( positions, firsts, triangles, points, before, restNormals, normals ) {

	return _runOnArrays( _getExports(), 'turn_normals', [ positions, firsts, triangles, points, before, restNormals, normals ], [ normals ] ) === 1;

}

/**
 * MikkTSpace tangents (Schrimp, `smp/tangents.smp`) for `libs/mikktspace.module.js`.
 *
 * @param {Float32Array} position - Positions of the corners of all triangles.
 * @param {Float32Array} normal - Their normals.
 * @param {Float32Array} uv - Their texture coordinates.
 * @return {?Float32Array} Direction and handedness of each corner, or `null` when the JavaScript version must run.
 */
function wasmTangents( position, normal, uv ) {

	const tangents = new Float32Array( uv.length * 2 );
	return _runInto( _getExports(), 'tangents', [ position, normal, uv ], [ tangents ] ) === 1 ? tangents : null;

}

/**
 * Opens the rows of a Radiance `.hdr` picture (Schrimp, `smp/hdr.smp`), for `HDRLoader.js`.
 *
 * @param {Uint8Array} data - The picture without its header, run length encoded.
 * @param {Uint16Array|Float32Array} table - The value of each pair of exponent and mantissa.
 * @param {Uint16Array|Float32Array} out - Receives RGBA, of the same type as the table.
 * @param {number} width - Pixels in a row.
 * @return {boolean} Whether the kernel read all rows.
 */
function wasmHdrRows( data, table, out, width ) {

	const half = out instanceof Uint16Array, none = new Uint16Array( 0 ), never = new Float32Array( 0 );
	return _runInto( _getExports(), 'hdr_rows', [ data, half ? table : none, half ? never : table ], half ? [ out, never ] : [ none, out ], width ) === 1;

}

export {
	KERNEL_NAMES,
	initRustyWasm,
	isRustyWasmReady,
	setRustyWasmEnabled,
	getRustyWasmInfo,
	wasmCompareFrames,
	wasmComputeSSIM,
	wasmComputeDiffHeatmap,
	wasmDetectBlank,
	wasmCountScopes,
	wasmMeasureLight,
	wasmMeasureSpectra,
	wasmRenderNotes,
	wasmPcm16,
	wasmMixSources,
	wasmPoissonDiskSample2D,
	wasmGenerateTerrainHeightfield,
	wasmMountainField,
	wasmSlideDown,
	wasmPlantTrees,
	wasmSubdivideMesh,
	wasmSmoothTaubinMesh,
	wasmDisplaceMeshFbm,
	wasmRecomputeSmoothNormals,
	wasmXpbdStepCloth,
	wasmXpbdStepRigidBodies,
	wasmBakeIrradianceProbesSH,
	wasmSdfSampleGrid,
	wasmSdfMeshSurfaceNets,
	wasmBakeMeshAOBentThickness,
	wasmBakeHighToLowNormal,
	wasmGenerateSeamlessPBRMaps,
	wasmTrackPoints,
	wasmExtractSubjectMatte,
	wasmFractureVoronoiBox,
	wasmColorStats,
	wasmMatchFrameColor,
	wasmSortSplatsByDepth,
	wasmLoadSplats,
	wasmBakeSmartMaterialMaps,
	wasmStepFluidSmoke2D,
	wasmPlaceTriangles,
	wasmSquarePicture,
	wasmBuildBVHSah,
	wasmLeafTriangles,
	wasmSynthesizeMicroPBR,
	wasmDecomposeImageToPBR,
	wasmWeldVertices,
	wasmCreasedNormals,
	wasmEncodeEXRBlock,
	wasmUnpackEXRBlock,
	wasmInflate,
	wasmCheckChart,
	wasmSolveLSCM,
	wasmGroupHalfEdges,
	wasmEdgeSplit,
	wasmVoxelizeTriangles,
	wasmFloodFillAir,
	wasmParseOBJ,
	wasmParseNumbers,
	wasmPrintRows,
	wasmParseTriples,
	wasmParseFacets,
	wasmBuildVoxelMesh,
	wasmConvexHull,
	wasmGroupPoints,
	wasmWeldPoints,
	wasmIsSolid,
	wasmFillSolid,
	wasmLatticeDeform,
	wasmTangents,
	wasmPointNormals,
	wasmTurnNormals,
	wasmHdrRows
};
