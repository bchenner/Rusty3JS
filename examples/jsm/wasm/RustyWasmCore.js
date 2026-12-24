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
	'compute_mse_u8',
	'compute_mae_u8',
	'compute_ssim_u8',
	'compute_diff_heatmap_u8',
	'detect_blank_u8',
	'analyze_color_scopes_u8',
	'analyze_lighting_u8',
	'analyze_pcm_envelope_f32',
	'generate_synth_track_f32',
	'encode_wav_pcm16_stereo',
	'poisson_disk_sample_2d',
	'generate_terrain_heightfield',
	'subdivide_loop_counts',
	'subdivide_loop_mesh',
	'smooth_taubin_mesh',
	'displace_mesh_fbm',
	'recompute_smooth_normals',
	'xpbd_step_cloth',
	'xpbd_step_rigid_bodies',
	'bake_irradiance_probes_sh',
	'sdf_sample_grid',
	'sdf_mesh_surface_nets',
	'bake_mesh_ao_bent_thickness',
	'bake_high_to_low_normal',
	'generate_seamless_pbr_maps',
	'analyze_beat_grid_f32',
	'track_frame_motion_rgba',
	'extract_subject_matte_rgba',
	'extract_scene_palette_rgba',
	'fracture_voronoi_box',
	'match_frame_color_rgba',
	'sort_splats_by_depth',
	'bake_smart_material_maps',
	'step_fluid_smoke_2d',
	'build_bvh_sah',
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
	'convex_hull',
	'is_solid',
	'fill_solid',
	'lattice_deform',
	'point_normals',
	'turn_normals',
	'group_links',
	'group_points',
	'weld_points'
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
	const ptr = exp.wasm_alloc( size );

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
 * Rust/WASM accelerated MSE over u8 RGBA buffers. Returns `null` when fallback is required.
 *
 * @param {Uint8Array|Uint8ClampedArray} rgbaA - First RGBA buffer.
 * @param {Uint8Array|Uint8ClampedArray} rgbaB - Second RGBA buffer.
 * @param {boolean} [includeAlpha=false] - Whether to include alpha channel.
 * @return {?number} Exact MSE or `null`.
 */
function wasmComputeMSE( rgbaA, rgbaB, includeAlpha = false ) {

	if ( ! _isU8Buffer( rgbaA ) || ! _isU8Buffer( rgbaB ) ) return null;
	const exp = _getExports();
	if ( ! exp ) return null;

	const len = rgbaA.length;
	const ptrA = _alloc( exp, len );
	const ptrB = _alloc( exp, len );

	try {

		const mem = new Uint8Array( exp.memory.buffer );
		mem.set( rgbaA, ptrA );
		mem.set( rgbaB, ptrB );
		return exp.compute_mse_u8( ptrA, ptrB, len, includeAlpha ? 1 : 0 );

	} finally {

		_dealloc( exp, ptrB, len );
		_dealloc( exp, ptrA, len );

	}

}

/**
 * Rust/WASM accelerated MAE, maxAbsDiff, and changedPixels over u8 RGBA buffers.
 *
 * @param {Uint8Array|Uint8ClampedArray} rgbaA - First RGBA buffer.
 * @param {Uint8Array|Uint8ClampedArray} rgbaB - Second RGBA buffer.
 * @param {number} threshold - Per-pixel threshold.
 * @param {boolean} [includeAlpha=false] - Whether to include alpha channel.
 * @return {?{ mae: number, maxAbsDiff: number, changedPixels: number }} Result or `null`.
 */
function wasmComputeMAE( rgbaA, rgbaB, threshold = 2, includeAlpha = false ) {

	if ( ! _isU8Buffer( rgbaA ) || ! _isU8Buffer( rgbaB ) ) return null;
	const exp = _getExports();
	if ( ! exp ) return null;

	const len = rgbaA.length;
	const ptrA = _alloc( exp, len );
	const ptrB = _alloc( exp, len );
	const ptrOut = _alloc( exp, 24 );

	try {

		const mem = new Uint8Array( exp.memory.buffer );
		mem.set( rgbaA, ptrA );
		mem.set( rgbaB, ptrB );
		exp.compute_mae_u8( ptrA, ptrB, len, threshold, includeAlpha ? 1 : 0, ptrOut );
		const out = new Float64Array( exp.memory.buffer, ptrOut, 3 );
		return { mae: out[ 0 ], maxAbsDiff: out[ 1 ], changedPixels: out[ 2 ] };

	} finally {

		_dealloc( exp, ptrOut, 24 );
		_dealloc( exp, ptrB, len );
		_dealloc( exp, ptrA, len );

	}

}

/**
 * Rust/WASM accelerated exact Wang et al. windowed Rec.709 SSIM over u8 RGBA buffers.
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

	if ( ! _isU8Buffer( rgbaA ) || ! _isU8Buffer( rgbaB ) ) return null;
	const exp = _getExports();
	if ( ! exp ) return null;

	const len = width * height * 4;
	const ptrA = _alloc( exp, len );
	const ptrB = _alloc( exp, len );
	const ptrOut = _alloc( exp, 24 );

	try {

		const mem = new Uint8Array( exp.memory.buffer );
		mem.set( rgbaA.length === len ? rgbaA : rgbaA.subarray( 0, len ), ptrA );
		mem.set( rgbaB.length === len ? rgbaB : rgbaB.subarray( 0, len ), ptrB );
		exp.compute_ssim_u8( ptrA, ptrB, width, height, windowSize, stride, k1, k2, dynamicRange, ptrOut );
		const out = new Float64Array( exp.memory.buffer, ptrOut, 3 );
		return { ssim: out[ 0 ], minBlockSSIM: out[ 1 ], blocksEvaluated: out[ 2 ] };

	} finally {

		_dealloc( exp, ptrOut, 24 );
		_dealloc( exp, ptrB, len );
		_dealloc( exp, ptrA, len );

	}

}

/**
 * Rust/WASM accelerated amplified RGBA visual diff heatmap for u8 RGBA buffers.
 *
 * @param {Uint8Array|Uint8ClampedArray} rgbaA - First RGBA buffer.
 * @param {Uint8Array|Uint8ClampedArray} rgbaB - Second RGBA buffer.
 * @param {number} width - Frame width.
 * @param {number} height - Frame height.
 * @param {number} [gain=6.0] - Amplification factor.
 * @return {?Uint8ClampedArray} Heatmap RGBA buffer or `null`.
 */
function wasmComputeDiffHeatmap( rgbaA, rgbaB, width, height, gain = 6.0 ) {

	if ( ! _isU8Buffer( rgbaA ) || ! _isU8Buffer( rgbaB ) ) return null;
	const exp = _getExports();
	if ( ! exp ) return null;

	const pixelCount = width * height;
	const len = pixelCount * 4;
	const ptrA = _alloc( exp, len );
	const ptrB = _alloc( exp, len );
	const ptrOut = _alloc( exp, len );

	try {

		const mem = new Uint8Array( exp.memory.buffer );
		mem.set( rgbaA.length === len ? rgbaA : rgbaA.subarray( 0, len ), ptrA );
		mem.set( rgbaB.length === len ? rgbaB : rgbaB.subarray( 0, len ), ptrB );
		exp.compute_diff_heatmap_u8( ptrA, ptrB, ptrOut, pixelCount, gain );
		const out = new Uint8ClampedArray( len );
		out.set( new Uint8Array( exp.memory.buffer, ptrOut, len ) );
		return out;

	} finally {

		_dealloc( exp, ptrOut, len );
		_dealloc( exp, ptrB, len );
		_dealloc( exp, ptrA, len );

	}

}

/**
 * Rust/WASM accelerated Rec.709 mean/std luminance calculation for blank frame detection.
 *
 * @param {Uint8Array|Uint8ClampedArray} rgba - RGBA buffer.
 * @param {number} width - Frame width.
 * @param {number} height - Frame height.
 * @param {number} [stride=1] - Sampling stride.
 * @return {?{ meanLuma: number, stdLuma: number, finiteCount: number }} Result or `null`.
 */
function wasmDetectBlank( rgba, width, height, stride = 1 ) {

	if ( ! _isU8Buffer( rgba ) ) return null;
	const exp = _getExports();
	if ( ! exp ) return null;

	const len = width * height * 4;
	const ptrIn = _alloc( exp, len );
	const ptrOut = _alloc( exp, 24 );

	try {

		const mem = new Uint8Array( exp.memory.buffer );
		mem.set( rgba.length === len ? rgba : rgba.subarray( 0, len ), ptrIn );
		exp.detect_blank_u8( ptrIn, width, height, stride, ptrOut );
		const out = new Float64Array( exp.memory.buffer, ptrOut, 3 );
		return { meanLuma: out[ 0 ], stdLuma: out[ 1 ], finiteCount: out[ 2 ] };

	} finally {

		_dealloc( exp, ptrOut, 24 );
		_dealloc( exp, ptrIn, len );

	}

}

/**
 * Converts a packed `[min, median, max, ...]` Float32Array slice into JS `{ min, median, max }` objects.
 *
 * @private
 * @param {Float32Array} packed - Packed column statistics.
 * @param {number} cols - Column count.
 * @param {number} [colOffset=0] - Starting float offset in `packed`.
 * @return {Array<{ min: number, median: number, max: number }>} Column stats array.
 */
function _unpackColumnStats( packed, cols, colOffset = 0 ) {

	const arr = new Array( cols );

	for ( let c = 0; c < cols; c ++ ) {

		const o = colOffset + c * 3;
		arr[ c ] = { min: packed[ o ], median: packed[ o + 1 ], max: packed[ o + 2 ] };

	}

	return arr;

}

/**
 * Rust/WASM fused single-pass ColorGradingScopes evaluator for u8 RGBA buffers.
 *
 * @param {Uint8Array|Uint8ClampedArray} rgba - RGBA pixel buffer.
 * @param {number} width - Frame width.
 * @param {number} height - Frame height.
 * @param {Object} params - Scope dimensions `{ stride, isLinear, bins, wfCols, wfRows, pCols, pRows, vecSize }`.
 * @return {?Object} Complete `analyzeColorScopes` payload or `null`.
 */
function wasmAnalyzeColorScopes( rgba, width, height, params ) {

	if ( ! _isU8Buffer( rgba ) ) return null;
	const exp = _getExports();
	if ( ! exp ) return null;

	const { stride, isLinear, bins, wfCols, wfRows, pCols, pRows, vecSize } = params;
	const len = width * height * 4;
	const histBytes = bins * 4 * 4;
	const wfGridBytes = wfRows * wfCols * 4;
	const wfStatsBytes = wfCols * 3 * 4;
	const pGridBytes = 3 * pRows * pCols * 4;
	const pStatsBytes = 3 * pCols * 3 * 4;
	const vecGridBytes = vecSize * vecSize * 4;
	const scalarBytes = 10 * 8;

	const ptrRgba = _alloc( exp, len );
	const ptrHist = _alloc( exp, histBytes );
	const ptrWfGrid = _alloc( exp, wfGridBytes );
	const ptrWfStats = _alloc( exp, wfStatsBytes );
	const ptrPGrid = _alloc( exp, pGridBytes );
	const ptrPStats = _alloc( exp, pStatsBytes );
	const ptrVecGrid = _alloc( exp, vecGridBytes );
	const ptrScalars = _alloc( exp, scalarBytes );

	try {

		new Uint8Array( exp.memory.buffer ).set( rgba.length === len ? rgba : rgba.subarray( 0, len ), ptrRgba );

		exp.analyze_color_scopes_u8(
			ptrRgba, width, height, stride, isLinear ? 1 : 0,
			bins, wfCols, wfRows, pCols, pRows, vecSize,
			ptrHist, ptrWfGrid, ptrWfStats, ptrPGrid, ptrPStats, ptrVecGrid, ptrScalars
		);

		const buf = exp.memory.buffer;
		const histAll = new Float32Array( buf, ptrHist, bins * 4 );
		const rHist = new Float32Array( bins );
		const gHist = new Float32Array( bins );
		const bHist = new Float32Array( bins );
		const lumaHist = new Float32Array( bins );
		rHist.set( histAll.subarray( 0, bins ) );
		gHist.set( histAll.subarray( bins, bins * 2 ) );
		bHist.set( histAll.subarray( bins * 2, bins * 3 ) );
		lumaHist.set( histAll.subarray( bins * 3, bins * 4 ) );

		const wfGrid = new Float32Array( wfRows * wfCols );
		wfGrid.set( new Float32Array( buf, ptrWfGrid, wfRows * wfCols ) );
		const wfStats = _unpackColumnStats( new Float32Array( buf, ptrWfStats, wfCols * 3 ), wfCols, 0 );

		const pPlane = pRows * pCols;
		const pAll = new Float32Array( buf, ptrPGrid, pPlane * 3 );
		const pGridR = new Float32Array( pPlane );
		const pGridG = new Float32Array( pPlane );
		const pGridB = new Float32Array( pPlane );
		pGridR.set( pAll.subarray( 0, pPlane ) );
		pGridG.set( pAll.subarray( pPlane, pPlane * 2 ) );
		pGridB.set( pAll.subarray( pPlane * 2, pPlane * 3 ) );

		const pStatAll = new Float32Array( buf, ptrPStats, pCols * 9 );
		const pStatsR = _unpackColumnStats( pStatAll, pCols, 0 );
		const pStatsG = _unpackColumnStats( pStatAll, pCols, pCols * 3 );
		const pStatsB = _unpackColumnStats( pStatAll, pCols, pCols * 6 );

		const vecGrid = new Float32Array( vecSize * vecSize );
		vecGrid.set( new Float32Array( buf, ptrVecGrid, vecSize * vecSize ) );

		const s = new Float64Array( buf, ptrScalars, 10 );

		const histogram = {
			bins,
			sampleCount: s[ 0 ],
			r: rHist,
			g: gHist,
			b: bHist,
			luma: lumaHist,
			clippedHighFraction: s[ 1 ],
			crushedLowFraction: s[ 2 ],
			contrastRatio: s[ 3 ],
			dynamicRangeStops: s[ 4 ]
		};

		const waveform = {
			columns: wfCols,
			rows: wfRows,
			grid: wfGrid,
			columnStats: wfStats
		};

		const rgbParade = {
			columns: pCols,
			rows: pRows,
			r: { columns: pCols, rows: pRows, grid: pGridR, columnStats: pStatsR },
			g: { columns: pCols, rows: pRows, grid: pGridG, columnStats: pStatsG },
			b: { columns: pCols, rows: pRows, grid: pGridB, columnStats: pStatsB }
		};

		const vectorscope = {
			size: vecSize,
			grid: vecGrid,
			meanSaturation: s[ 5 ],
			maxSaturation: s[ 6 ],
			skinToneLineAlignment: s[ 7 ],
			warmChromaCount: s[ 8 ],
			sampleCount: s[ 9 ],
			iLineAngleDeg: 123.0
		};

		return {
			width,
			height,
			isLinear: Boolean( isLinear ),
			histogram,
			waveform,
			rgbParade,
			vectorscope,
			summary: {
				clippedHighFraction: histogram.clippedHighFraction,
				crushedLowFraction: histogram.crushedLowFraction,
				contrastRatio: histogram.contrastRatio,
				dynamicRangeStops: histogram.dynamicRangeStops,
				meanSaturation: vectorscope.meanSaturation,
				maxSaturation: vectorscope.maxSaturation,
				skinToneLineAlignment: vectorscope.skinToneLineAlignment
			}
		};

	} finally {

		_dealloc( exp, ptrScalars, scalarBytes );
		_dealloc( exp, ptrVecGrid, vecGridBytes );
		_dealloc( exp, ptrPStats, pStatsBytes );
		_dealloc( exp, ptrPGrid, pGridBytes );
		_dealloc( exp, ptrWfStats, wfStatsBytes );
		_dealloc( exp, ptrWfGrid, wfGridBytes );
		_dealloc( exp, ptrHist, histBytes );
		_dealloc( exp, ptrRgba, len );

	}

}

/**
 * Rust/WASM O(N)-Quickselect photometric lighting analyzer for u8 RGBA buffers.
 *
 * @param {Uint8Array|Uint8ClampedArray} rgba - RGBA buffer.
 * @param {number} width - Frame width.
 * @param {number} height - Frame height.
 * @param {Object} params - `{ stride, isLinear, subjectMask, normalRGBA, kx, ky, kz, useHemispheres }`.
 * @return {?Object} Photometric quantile summary or `null`.
 */
function wasmAnalyzeLighting( rgba, width, height, params ) {

	if ( ! _isU8Buffer( rgba ) ) return null;
	if ( params.subjectMask !== null && ! _isU8Buffer( params.subjectMask ) ) return null;
	if ( params.useHemispheres && ! _isU8Buffer( params.normalRGBA ) ) return null;

	const exp = _getExports();
	if ( ! exp ) return null;

	const pixelCount = width * height;
	const rgbaLen = pixelCount * 4;
	const ptrRgba = _alloc( exp, rgbaLen );
	const ptrMask = params.subjectMask !== null ? _alloc( exp, pixelCount ) : 0;
	const ptrNorm = params.useHemispheres ? _alloc( exp, rgbaLen ) : 0;
	const ptrOut = _alloc( exp, 15 * 8 );

	try {

		const mem = new Uint8Array( exp.memory.buffer );
		mem.set( rgba.length === rgbaLen ? rgba : rgba.subarray( 0, rgbaLen ), ptrRgba );

		if ( ptrMask !== 0 ) {

			mem.set( params.subjectMask.length === pixelCount ? params.subjectMask : params.subjectMask.subarray( 0, pixelCount ), ptrMask );

		}

		if ( ptrNorm !== 0 ) {

			mem.set( params.normalRGBA.length === rgbaLen ? params.normalRGBA : params.normalRGBA.subarray( 0, rgbaLen ), ptrNorm );

		}

		exp.analyze_lighting_u8(
			ptrRgba, width, height, params.stride, params.isLinear ? 1 : 0,
			ptrMask, ptrNorm, params.kx, params.ky, params.kz, params.useHemispheres ? 1 : 0,
			ptrOut
		);

		const o = new Float64Array( exp.memory.buffer, ptrOut, 15 );
		return {
			totalSamples: o[ 0 ],
			subjectCount: o[ 1 ],
			bgCount: o[ 2 ],
			litHemiCount: o[ 3 ],
			shadowHemiCount: o[ 4 ],
			clippedCount: o[ 5 ],
			crushedCount: o[ 6 ],
			keyToFillRatio: o[ 7 ],
			subjectMedianLinear: o[ 8 ],
			bgMedianLinear: o[ 9 ],
			shadowFloorLuma: o[ 10 ],
			highlightP99Luma: o[ 11 ],
			p25Linear: o[ 12 ],
			p75Linear: o[ 13 ],
			warmCoolContrast: o[ 14 ]
		};

	} finally {

		_dealloc( exp, ptrOut, 15 * 8 );
		if ( ptrNorm !== 0 ) _dealloc( exp, ptrNorm, rgbaLen );
		if ( ptrMask !== 0 ) _dealloc( exp, ptrMask, pixelCount );
		_dealloc( exp, ptrRgba, rgbaLen );

	}

}

/**
 * Rust/WASM accelerated Hann-windowed radix-2 FFT audio envelope extractor.
 *
 * @param {Float32Array} samples - Mono PCM samples.
 * @param {number} sampleRate - Sample rate in Hz.
 * @param {Object} params - `{ hopFps, fftSize, bassRange, midRange, trebleRange, speechThreshold, normalize, frameCount }`.
 * @return {?Object} `{ rms, peak, bass, mid, treble, onset, speechGate }` Float32Arrays or `null`.
 */
function wasmAnalyzePCMEnvelope( samples, sampleRate, params ) {

	if ( ! ( samples instanceof Float32Array ) ) return null;
	const exp = _getExports();
	if ( ! exp ) return null;

	const numSamples = samples.length;
	const frameCount = params.frameCount;
	const inBytes = numSamples * 4;
	const outBytes = frameCount * 7 * 4;

	const ptrIn = _alloc( exp, inBytes );
	const ptrOut = _alloc( exp, outBytes );

	try {

		new Float32Array( exp.memory.buffer, ptrIn, numSamples ).set( samples );

		exp.analyze_pcm_envelope_f32(
			ptrIn, numSamples, sampleRate, params.hopFps, params.fftSize,
			params.bassRange[ 0 ], params.bassRange[ 1 ],
			params.midRange[ 0 ], params.midRange[ 1 ],
			params.trebleRange[ 0 ], params.trebleRange[ 1 ],
			params.speechThreshold, params.normalize ? 1 : 0,
			frameCount, ptrOut
		);

		const all = new Float32Array( exp.memory.buffer, ptrOut, frameCount * 7 );
		const copyPlane = ( idx ) => {

			const plane = new Float32Array( frameCount );
			plane.set( all.subarray( idx * frameCount, ( idx + 1 ) * frameCount ) );
			return plane;

		};

		return {
			rms: copyPlane( 0 ),
			peak: copyPlane( 1 ),
			bass: copyPlane( 2 ),
			mid: copyPlane( 3 ),
			treble: copyPlane( 4 ),
			onset: copyPlane( 5 ),
			speechGate: copyPlane( 6 )
		};

	} finally {

		_dealloc( exp, ptrOut, outBytes );
		_dealloc( exp, ptrIn, inBytes );

	}

}

/**
 * Rust/WASM accelerated studio soundtrack synthesizer (`CINEMA_PULSE`, `EXPLAINER_BEAT`, `AMBIENT_PAD`).
 *
 * @param {number} numSamples - Output sample count.
 * @param {number} sampleRate - Sample rate in Hz.
 * @param {number} bpm - Tempo in BPM.
 * @param {number} styleId - `0` = `CINEMA_PULSE`, `1` = `EXPLAINER_BEAT`, `2` = `AMBIENT_PAD`.
 * @param {number} seed - Unsigned 32-bit seed.
 * @return {?{ left: Float32Array, right: Float32Array, mono: Float32Array }} Synthesized buffers or `null`.
 */
function wasmGenerateSynthTrack( numSamples, sampleRate, bpm, styleId, seed ) {

	const exp = _getExports();
	if ( ! exp ) return null;

	const planeBytes = numSamples * 4;
	const ptrL = _alloc( exp, planeBytes );
	const ptrR = _alloc( exp, planeBytes );
	const ptrM = _alloc( exp, planeBytes );

	try {

		exp.generate_synth_track_f32( numSamples, sampleRate, bpm, styleId, seed >>> 0, ptrL, ptrR, ptrM );
		const left = new Float32Array( numSamples );
		const right = new Float32Array( numSamples );
		const mono = new Float32Array( numSamples );
		left.set( new Float32Array( exp.memory.buffer, ptrL, numSamples ) );
		right.set( new Float32Array( exp.memory.buffer, ptrR, numSamples ) );
		mono.set( new Float32Array( exp.memory.buffer, ptrM, numSamples ) );
		return { left, right, mono };

	} finally {

		_dealloc( exp, ptrM, planeBytes );
		_dealloc( exp, ptrR, planeBytes );
		_dealloc( exp, ptrL, planeBytes );

	}

}

/**
 * Rust/WASM accelerated stereo f32 -> LE 16-bit PCM byte encoder into a target `Uint8Array` at `byteOffset`.
 *
 * @param {Float32Array} left - Left channel samples.
 * @param {Float32Array} right - Right channel samples.
 * @param {Uint8Array} targetBytes - Output buffer (e.g. RIFF/WAVE payload).
 * @param {number} byteOffset - Start offset of PCM data chunk (`44`).
 * @return {boolean} `true` if encoded via WASM, `false` to fall back to JS.
 */
function wasmEncodeWavPCM16Stereo( left, right, targetBytes, byteOffset ) {

	if ( ! ( left instanceof Float32Array ) || ! ( right instanceof Float32Array ) ) return false;
	const exp = _getExports();
	if ( ! exp ) return false;

	const numFrames = left.length;
	const inBytes = numFrames * 4;
	const outBytes = numFrames * 4;

	const ptrL = _alloc( exp, inBytes );
	const ptrR = _alloc( exp, inBytes );
	const ptrOut = _alloc( exp, outBytes );

	try {

		new Float32Array( exp.memory.buffer, ptrL, numFrames ).set( left );
		new Float32Array( exp.memory.buffer, ptrR, numFrames ).set( right );
		exp.encode_wav_pcm16_stereo( ptrL, ptrR, numFrames, ptrOut );
		targetBytes.set( new Uint8Array( exp.memory.buffer, ptrOut, outBytes ), byteOffset );
		return true;

	} finally {

		_dealloc( exp, ptrOut, outBytes );
		_dealloc( exp, ptrR, inBytes );
		_dealloc( exp, ptrL, inBytes );

	}

}

/**
 * Rust/WASM accelerated Bridson 2D Poisson-disk sampler returning flat `Float64Array` `[x0, z0, ...]`.
 *
 * @param {number} minX - Domain min X.
 * @param {number} maxX - Domain max X.
 * @param {number} minZ - Domain min Z.
 * @param {number} maxZ - Domain max Z.
 * @param {number} minDistance - Minimum Euclidean separation.
 * @param {number} maxPoints - Maximum output point count.
 * @param {number} k - Annulus candidates per active point.
 * @param {number} seed - Unsigned 32-bit seed.
 * @return {?Float64Array} Flat coordinate array of length `count * 2` or `null`.
 */
function wasmPoissonDiskSample2D( minX, maxX, minZ, maxZ, minDistance, maxPoints, k, seed ) {

	const exp = _getExports();
	if ( ! exp ) return null;

	// Upper-bound capacity using hexagonal packing bound so unbounded `Infinity` requests stay compact
	const area = Math.max( 0, ( maxX - minX ) * ( maxZ - minZ ) );
	const hexBound = Math.ceil( ( area / ( minDistance * minDistance ) ) * 1.35 ) + 64;
	const cap = Number.isFinite( maxPoints ) ? Math.min( Math.floor( maxPoints ), Math.max( 64, hexBound ) ) : Math.max( 64, hexBound );

	// Guard against pathological allocations
	if ( cap > 2000000 ) return null;

	const outBytes = cap * 2 * 8;
	const ptrOut = _alloc( exp, outBytes );

	try {

		const count = exp.poisson_disk_sample_2d( minX, maxX, minZ, maxZ, minDistance, cap, k, seed >>> 0, ptrOut );
		const result = new Float64Array( count * 2 );
		result.set( new Float64Array( exp.memory.buffer, ptrOut, count * 2 ) );
		return result;

	} finally {

		_dealloc( exp, ptrOut, outBytes );

	}

}

/**
 * Rust/WASM accelerated full procedural terrain synthesis (heightfield + vertex normals +
 * altitudes + slopes + biome vertex colors).
 *
 * @param {Object} params - Terrain generation parameters.
 * @return {?{ heights: Float32Array, positions: Float32Array, normals: Float32Array, uvs: Float32Array, altitudes: Float32Array, slopes: Float32Array, colors: ?Float32Array, minHeight: number, maxHeight: number }} Terrain buffers or `null`.
 */
function wasmGenerateTerrainHeightfield( params ) {

	const exp = _getExports();
	if ( ! exp ) return null;

	const cols = params.segmentsX + 1;
	const rows = params.segmentsZ + 1;
	const vertexCount = cols * rows;
	const doColors = Boolean( params.vertexColors && params.palette && params.palette.length === 18 );

	const hBytes = vertexCount * 4;
	const pBytes = vertexCount * 3 * 4;
	const nBytes = vertexCount * 3 * 4;
	const uvBytes = vertexCount * 2 * 4;
	const altBytes = vertexCount * 4;
	const slpBytes = vertexCount * 4;
	const colBytes = doColors ? vertexCount * 3 * 4 : 0;
	const palBytes = doColors ? 18 * 4 : 0;
	const mmBytes = 16;

	const ptrH = _alloc( exp, hBytes );
	const ptrP = _alloc( exp, pBytes );
	const ptrN = _alloc( exp, nBytes );
	const ptrUV = _alloc( exp, uvBytes );
	const ptrAlt = _alloc( exp, altBytes );
	const ptrSlp = _alloc( exp, slpBytes );
	const ptrCol = doColors ? _alloc( exp, colBytes ) : 0;
	const ptrPal = doColors ? _alloc( exp, palBytes ) : 0;
	const ptrMM = _alloc( exp, mmBytes );

	try {

		if ( doColors ) {

			new Float32Array( exp.memory.buffer, ptrPal, 18 ).set( params.palette );

		}

		exp.generate_terrain_heightfield(
			params.width, params.depth, params.segmentsX, params.segmentsZ,
			params.heightScale, params.frequency, params.octaves, params.lacunarity, params.gain,
			params.ridgeWeight, params.terraceSteps, params.terraceSharpness,
			params.plinthFlatness, params.plinthRadius, params.islandFalloff, params.seaLevel,
			params.rockSlopeStart, params.rockSlopeEnd, params.snowAltStart, params.snowAltEnd,
			params.baseSeed >>> 0, params.ridgeSeed >>> 0, params.detailSeed >>> 0,
			doColors ? 1 : 0, ptrPal,
			ptrH, ptrP, ptrN, ptrUV, ptrAlt, ptrSlp, ptrCol, ptrMM
		);

		const buf = exp.memory.buffer;
		const heights = new Float32Array( vertexCount );
		const positions = new Float32Array( vertexCount * 3 );
		const normals = new Float32Array( vertexCount * 3 );
		const uvs = new Float32Array( vertexCount * 2 );
		const altitudes = new Float32Array( vertexCount );
		const slopes = new Float32Array( vertexCount );
		heights.set( new Float32Array( buf, ptrH, vertexCount ) );
		positions.set( new Float32Array( buf, ptrP, vertexCount * 3 ) );
		normals.set( new Float32Array( buf, ptrN, vertexCount * 3 ) );
		uvs.set( new Float32Array( buf, ptrUV, vertexCount * 2 ) );
		altitudes.set( new Float32Array( buf, ptrAlt, vertexCount ) );
		slopes.set( new Float32Array( buf, ptrSlp, vertexCount ) );

		let colors = null;

		if ( doColors ) {

			colors = new Float32Array( vertexCount * 3 );
			colors.set( new Float32Array( buf, ptrCol, vertexCount * 3 ) );

		}

		const mm = new Float64Array( buf, ptrMM, 2 );

		return {
			heights,
			positions,
			normals,
			uvs,
			altitudes,
			slopes,
			colors,
			minHeight: mm[ 0 ],
			maxHeight: mm[ 1 ]
		};

	} finally {

		_dealloc( exp, ptrMM, mmBytes );
		if ( ptrPal !== 0 ) _dealloc( exp, ptrPal, palBytes );
		if ( ptrCol !== 0 ) _dealloc( exp, ptrCol, colBytes );
		_dealloc( exp, ptrSlp, slpBytes );
		_dealloc( exp, ptrAlt, altBytes );
		_dealloc( exp, ptrUV, uvBytes );
		_dealloc( exp, ptrN, nBytes );
		_dealloc( exp, ptrP, pBytes );
		_dealloc( exp, ptrH, hBytes );

	}

}

/**
 * Rust/WASM accelerated Loop (1987) triangle subdivision (`modeling.rs`).
 *
 * @param {Float32Array} positions - Flat input vertex positions (`vCount * 3`).
 * @param {Uint32Array} indices - Flat input triangle indices (`iCount`).
 * @param {number} levels - Number of Loop subdivision passes.
 * @return {?{ positions: Float32Array, indices: Uint32Array }} Subdivided buffers or `null`.
 */
function wasmSubdivideLoopMesh( positions, indices, levels ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.subdivide_loop_mesh !== 'function' || typeof exp.subdivide_loop_counts !== 'function' ) {

		return null;

	}

	const vCount = ( positions.length / 3 ) | 0;
	const iCount = indices.length;
	const ptrCounts = _alloc( exp, 8 );

	try {

		const okCounts = exp.subdivide_loop_counts( vCount, iCount, levels >>> 0, ptrCounts );
		if ( ! okCounts ) return null;

		const bounds = new Uint32Array( exp.memory.buffer, ptrCounts, 2 );
		const maxV = bounds[ 0 ];
		const maxI = bounds[ 1 ];

		if ( maxV === 0 || maxI === 0 ) {

			return { positions: new Float32Array( 0 ), indices: new Uint32Array( 0 ) };

		}

		const inPosBytes = vCount * 3 * 4;
		const inIdxBytes = iCount * 4;
		const outPosBytes = maxV * 3 * 4;
		const outIdxBytes = maxI * 4;

		const ptrInPos = _alloc( exp, inPosBytes );
		const ptrInIdx = _alloc( exp, inIdxBytes );
		const ptrOutPos = _alloc( exp, outPosBytes );
		const ptrOutIdx = _alloc( exp, outIdxBytes );

		try {

			new Float32Array( exp.memory.buffer, ptrInPos, vCount * 3 ).set( positions );
			new Uint32Array( exp.memory.buffer, ptrInIdx, iCount ).set( indices );

			const ok = exp.subdivide_loop_mesh(
				ptrInPos, vCount, ptrInIdx, iCount, levels >>> 0,
				ptrOutPos, ptrOutIdx, ptrCounts
			);
			if ( ! ok ) return null;

			const actual = new Uint32Array( exp.memory.buffer, ptrCounts, 2 );
			const outV = actual[ 0 ];
			const outI = actual[ 1 ];

			const outPos = new Float32Array( outV * 3 );
			const outIdx = new Uint32Array( outI );
			outPos.set( new Float32Array( exp.memory.buffer, ptrOutPos, outV * 3 ) );
			outIdx.set( new Uint32Array( exp.memory.buffer, ptrOutIdx, outI ) );
			return { positions: outPos, indices: outIdx };

		} finally {

			_dealloc( exp, ptrOutIdx, outIdxBytes );
			_dealloc( exp, ptrOutPos, outPosBytes );
			_dealloc( exp, ptrInIdx, inIdxBytes );
			_dealloc( exp, ptrInPos, inPosBytes );

		}

	} finally {

		_dealloc( exp, ptrCounts, 8 );

	}

}

/**
 * Rust/WASM accelerated Taubin (1995) non-shrinking Laplacian mesh smoothing (`modeling.rs`).
 *
 * @param {Float32Array} positions - Flat vertex positions (`vCount * 3`).
 * @param {Uint32Array} indices - Flat triangle indices (`iCount`).
 * @param {number} iterations - Number of `(lambda, mu)` fairing passes.
 * @param {number} lambda - Positive smoothing factor.
 * @param {number} mu - Negative inflation factor.
 * @return {?Float32Array} Smoothed vertex positions or `null`.
 */
function wasmSmoothTaubinMesh( positions, indices, iterations, lambda, mu ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.smooth_taubin_mesh !== 'function' ) return null;

	const vCount = ( positions.length / 3 ) | 0;
	const iCount = indices.length;
	const posBytes = vCount * 3 * 4;
	const idxBytes = iCount * 4;

	const ptrPos = _alloc( exp, posBytes );
	const ptrIdx = _alloc( exp, idxBytes );

	try {

		new Float32Array( exp.memory.buffer, ptrPos, vCount * 3 ).set( positions );
		new Uint32Array( exp.memory.buffer, ptrIdx, iCount ).set( indices );

		exp.smooth_taubin_mesh( ptrPos, vCount, ptrIdx, iCount, iterations >>> 0, lambda, mu );

		const out = new Float32Array( vCount * 3 );
		out.set( new Float32Array( exp.memory.buffer, ptrPos, vCount * 3 ) );
		return out;

	} finally {

		_dealloc( exp, ptrIdx, idxBytes );
		_dealloc( exp, ptrPos, posBytes );

	}

}

/**
 * Rust/WASM accelerated deterministic 3D fBm normal displacement (`modeling.rs`).
 *
 * @param {Float32Array} positions - Flat vertex positions (`vCount * 3`).
 * @param {Float32Array} normals - Flat unit vertex normals (`vCount * 3`).
 * @param {number} strength - Displacement amplitude along normals.
 * @param {number} frequency - Base 3D spatial frequency.
 * @param {number} octaves - Number of fBm octaves.
 * @param {number} seed - Unsigned 32-bit deterministic seed.
 * @return {?Float32Array} Displaced vertex positions or `null`.
 */
function wasmDisplaceMeshFbm( positions, normals, strength, frequency, octaves, seed ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.displace_mesh_fbm !== 'function' ) return null;

	const vCount = ( positions.length / 3 ) | 0;
	const bytes = vCount * 3 * 4;
	const ptrPos = _alloc( exp, bytes );
	const ptrNorm = _alloc( exp, bytes );

	try {

		new Float32Array( exp.memory.buffer, ptrPos, vCount * 3 ).set( positions );
		new Float32Array( exp.memory.buffer, ptrNorm, vCount * 3 ).set( normals );

		exp.displace_mesh_fbm( ptrPos, ptrNorm, vCount, strength, frequency, octaves >>> 0, seed >>> 0 );

		const out = new Float32Array( vCount * 3 );
		out.set( new Float32Array( exp.memory.buffer, ptrPos, vCount * 3 ) );
		return out;

	} finally {

		_dealloc( exp, ptrNorm, bytes );
		_dealloc( exp, ptrPos, bytes );

	}

}

/**
 * Rust/WASM accelerated area-weighted smooth vertex normal computation (`modeling.rs`).
 *
 * @param {Float32Array} positions - Flat vertex positions (`vCount * 3`).
 * @param {Uint32Array} indices - Flat triangle indices (`iCount`).
 * @return {?Float32Array} Smooth unit vertex normals or `null`.
 */
function wasmRecomputeSmoothNormals( positions, indices ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.recompute_smooth_normals !== 'function' ) return null;

	const vCount = ( positions.length / 3 ) | 0;
	const iCount = indices.length;
	const posBytes = vCount * 3 * 4;
	const idxBytes = iCount * 4;

	const ptrPos = _alloc( exp, posBytes );
	const ptrIdx = _alloc( exp, idxBytes );
	const ptrNorm = _alloc( exp, posBytes );

	try {

		new Float32Array( exp.memory.buffer, ptrPos, vCount * 3 ).set( positions );
		new Uint32Array( exp.memory.buffer, ptrIdx, iCount ).set( indices );

		exp.recompute_smooth_normals( ptrPos, vCount, ptrIdx, iCount, ptrNorm );

		const out = new Float32Array( vCount * 3 );
		out.set( new Float32Array( exp.memory.buffer, ptrNorm, vCount * 3 ) );
		return out;

	} finally {

		_dealloc( exp, ptrNorm, posBytes );
		_dealloc( exp, ptrIdx, idxBytes );
		_dealloc( exp, ptrPos, posBytes );

	}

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
 * Rust/WASM accelerated 3D multi-bounce Spherical Harmonics irradiance probe baker (`probes.rs`).
 *
 * @param {Object} params - Extracted scene geometry, lights, bounds, resolution, rays, and bounces.
 * @return {?Float32Array} Flat `nx * ny * nz * 28` SH + validity float buffer, or `null`.
 */
function wasmBakeIrradianceProbesSH( params ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.bake_irradiance_probes_sh !== 'function' ) return null;

	const triCount = params.triCount | 0;
	const dirCount = params.dirCount | 0;
	const pointCount = params.pointCount | 0;
	const nx = params.nx | 0;
	const ny = params.ny | 0;
	const nz = params.nz | 0;
	const probeCount = nx * ny * nz;
	if ( probeCount <= 0 ) return null;

	const triPosBytes = triCount * 9 * 4;
	const triColBytes = triCount * 3 * 4;
	const dirBytes = dirCount * 6 * 4;
	const ptBytes = pointCount * 7 * 4;
	const skyBytes = 3 * 4;
	const outLen = probeCount * 28;
	const outBytes = outLen * 4;

	const pTriPos = triCount > 0 ? _alloc( exp, triPosBytes ) : 0;
	const pTriCol = triCount > 0 ? _alloc( exp, triColBytes ) : 0;
	const pTriEm = triCount > 0 ? _alloc( exp, triColBytes ) : 0;
	const pDir = dirCount > 0 ? _alloc( exp, dirBytes ) : 0;
	const pPt = pointCount > 0 ? _alloc( exp, ptBytes ) : 0;
	const pSkyTop = _alloc( exp, skyBytes );
	const pSkyBot = _alloc( exp, skyBytes );
	const pOut = _alloc( exp, outBytes );

	try {

		const buf = exp.memory.buffer;

		if ( triCount > 0 ) {

			new Float32Array( buf, pTriPos, triCount * 9 ).set( params.triPositions.subarray( 0, triCount * 9 ) );
			new Float32Array( buf, pTriCol, triCount * 3 ).set( params.triColors.subarray( 0, triCount * 3 ) );
			new Float32Array( buf, pTriEm, triCount * 3 ).set( params.triEmissives.subarray( 0, triCount * 3 ) );

		}

		if ( dirCount > 0 ) new Float32Array( buf, pDir, dirCount * 6 ).set( params.dirLights.subarray( 0, dirCount * 6 ) );
		if ( pointCount > 0 ) new Float32Array( buf, pPt, pointCount * 7 ).set( params.pointLights.subarray( 0, pointCount * 7 ) );

		new Float32Array( buf, pSkyTop, 3 ).set( params.skyTop );
		new Float32Array( buf, pSkyBot, 3 ).set( params.skyBottom );

		const bakedCount = exp.bake_irradiance_probes_sh(
			pTriPos, pTriCol, pTriEm, triCount,
			pDir, dirCount,
			pPt, pointCount,
			pSkyTop, pSkyBot,
			params.minX, params.minY, params.minZ,
			params.maxX, params.maxY, params.maxZ,
			nx, ny, nz,
			params.raysPerProbe | 0,
			params.bounces >>> 0,
			pOut
		);

		if ( bakedCount !== probeCount ) return null;

		const result = new Float32Array( outLen );
		result.set( new Float32Array( exp.memory.buffer, pOut, outLen ) );
		return result;

	} finally {

		_dealloc( exp, pOut, outBytes );
		_dealloc( exp, pSkyBot, skyBytes );
		_dealloc( exp, pSkyTop, skyBytes );
		if ( pPt ) _dealloc( exp, pPt, ptBytes );
		if ( pDir ) _dealloc( exp, pDir, dirBytes );
		if ( pTriEm ) _dealloc( exp, pTriEm, triColBytes );
		if ( pTriCol ) _dealloc( exp, pTriCol, triColBytes );
		if ( pTriPos ) _dealloc( exp, pTriPos, triPosBytes );

	}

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
	const ran = _runOnArrays( exp, 'sdf_sample_grid', [ ops.subarray( 0, opCount * 16 ), _sdfTurns( ops, opCount ), result ], [ result ],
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
 * Rust/WASM seamless tileable 2D PBR map generator (`baking.rs`).
 *
 * @param {number} width - Texture width.
 * @param {number} height - Texture height.
 * @param {number} presetId - Preset index (`0..5`).
 * @param {number} seed - Unsigned 32-bit seed.
 * @param {number} scale - Tile period scale.
 * @param {number} normalStrength - Sobel normal strength.
 * @param {number} baseR - Linear/sRGB base R in `[0, 1]`.
 * @param {number} baseG - Base G in `[0, 1]`.
 * @param {number} baseB - Base B in `[0, 1]`.
 * @return {?{ albedoRGBA: Uint8Array, normalRGBA: Uint8Array, roughRGBA: Uint8Array, aoRGBA: Uint8Array }} Seamless buffers or `null`.
 */
function wasmGenerateSeamlessPBRMaps( width, height, presetId, seed, scale, normalStrength, baseR, baseG, baseB ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.generate_seamless_pbr_maps !== 'function' ) return null;

	const totalPx = ( width | 0 ) * ( height | 0 );
	if ( totalPx <= 0 ) return null;
	const rgbaBytes = totalPx * 4;

	const pAlbedo = _alloc( exp, rgbaBytes );
	const pNormal = _alloc( exp, rgbaBytes );
	const pRough = _alloc( exp, rgbaBytes );
	const pAo = _alloc( exp, rgbaBytes );

	try {

		const written = exp.generate_seamless_pbr_maps(
			width | 0, height | 0, presetId >>> 0, seed >>> 0,
			scale, normalStrength, baseR, baseG, baseB,
			pAlbedo, pNormal, pRough, pAo
		);

		if ( written !== totalPx ) return null;

		const memBuf = exp.memory.buffer;
		const albedoRGBA = new Uint8Array( rgbaBytes );
		const normalRGBA = new Uint8Array( rgbaBytes );
		const roughRGBA = new Uint8Array( rgbaBytes );
		const aoRGBA = new Uint8Array( rgbaBytes );
		albedoRGBA.set( new Uint8Array( memBuf, pAlbedo, rgbaBytes ) );
		normalRGBA.set( new Uint8Array( memBuf, pNormal, rgbaBytes ) );
		roughRGBA.set( new Uint8Array( memBuf, pRough, rgbaBytes ) );
		aoRGBA.set( new Uint8Array( memBuf, pAo, rgbaBytes ) );
		return { albedoRGBA, normalRGBA, roughRGBA, aoRGBA };

	} finally {

		_dealloc( exp, pAo, rgbaBytes );
		_dealloc( exp, pRough, rgbaBytes );
		_dealloc( exp, pNormal, rgbaBytes );
		_dealloc( exp, pAlbedo, rgbaBytes );

	}

}

/**
 * Rust/WASM accelerated music beat-grid, BPM, downbeat & spectral-flux analyzer (`music.rs`).
 *
 * @param {Float32Array} pcm - Mono PCM audio samples in `[-1, 1]`.
 * @param {number} sampleRate - Sample rate in Hz.
 * @param {Object} [params={}] - `{ hopSize = 512, fftSize = 1024, minBpm = 68, maxBpm = 185, beatsPerBar = 4 }`.
 * @return {?{ bpm: number, confidence: number, downbeatOffset: number, frameRate: number, flux: Float32Array, lowFlux: Float32Array, energy: Float32Array, beats: Float32Array }} Beat grid buffers or `null`.
 */
function wasmAnalyzeBeatGrid( pcm, sampleRate, params = {} ) {

	if ( ! ( pcm instanceof Float32Array ) || pcm.length < 64 ) return null;
	const exp = _getExports();
	if ( ! exp || typeof exp.analyze_beat_grid_f32 !== 'function' ) return null;

	const hopSize = Math.max( 64, ( params.hopSize || 512 ) | 0 );
	const fftSize = Math.max( 128, ( params.fftSize || 1024 ) | 0 );
	const minBpm = params.minBpm !== undefined ? params.minBpm : 68;
	const maxBpm = params.maxBpm !== undefined ? params.maxBpm : 185;
	const beatsPerBar = ( params.beatsPerBar || 4 ) >>> 0;

	const numSamples = pcm.length;
	const numFrames = numSamples >= fftSize ? Math.floor( ( numSamples - fftSize ) / hopSize ) + 1 : 1;
	const duration = numSamples / sampleRate;
	const maxBeats = Math.max( 16, Math.ceil( duration * ( maxBpm / 60 ) ) + 32 );

	const pcmBytes = numSamples * 4;
	const frameBytes = numFrames * 4;
	const beatsBytes = maxBeats * 4;
	const metaBytes = 6 * 4;

	const pPcm = _alloc( exp, pcmBytes );
	const pFlux = _alloc( exp, frameBytes );
	const pEnergy = _alloc( exp, frameBytes );
	const pLow = _alloc( exp, frameBytes );
	const pBeats = _alloc( exp, beatsBytes );
	const pMeta = _alloc( exp, metaBytes );

	try {

		new Float32Array( exp.memory.buffer, pPcm, numSamples ).set( pcm );

		const writtenFrames = exp.analyze_beat_grid_f32(
			pPcm, numSamples, sampleRate, hopSize, fftSize,
			minBpm, maxBpm, beatsPerBar,
			pFlux, pEnergy, pLow, pBeats, maxBeats, pMeta
		);

		if ( writtenFrames === 0 ) return null;

		const memBuf = exp.memory.buffer;
		const meta = new Float32Array( memBuf, pMeta, 6 );
		const beatCount = Math.min( maxBeats, Math.max( 0, Math.round( meta[ 2 ] ) ) );

		const flux = new Float32Array( writtenFrames );
		const energy = new Float32Array( writtenFrames );
		const lowFlux = new Float32Array( writtenFrames );
		const beats = new Float32Array( beatCount );

		flux.set( new Float32Array( memBuf, pFlux, writtenFrames ) );
		energy.set( new Float32Array( memBuf, pEnergy, writtenFrames ) );
		lowFlux.set( new Float32Array( memBuf, pLow, writtenFrames ) );
		if ( beatCount > 0 ) beats.set( new Float32Array( memBuf, pBeats, beatCount ) );

		return {
			bpm: meta[ 0 ],
			confidence: meta[ 1 ],
			downbeatOffset: Math.round( meta[ 3 ] ),
			frameRate: meta[ 4 ],
			flux,
			lowFlux,
			energy,
			beats
		};

	} finally {

		_dealloc( exp, pMeta, metaBytes );
		_dealloc( exp, pBeats, beatsBytes );
		_dealloc( exp, pLow, frameBytes );
		_dealloc( exp, pEnergy, frameBytes );
		_dealloc( exp, pFlux, frameBytes );
		_dealloc( exp, pPcm, pcmBytes );

	}

}

/**
 * Rust/WASM accelerated Pyramidal Lucas-Kanade Optical Flow & RANSAC camera motion estimator (`tracker.rs`).
 *
 * @param {Uint8Array|Uint8ClampedArray} prevRGBA - Previous RGBA frame buffer.
 * @param {Uint8Array|Uint8ClampedArray} currRGBA - Current RGBA frame buffer.
 * @param {number} width - Frame width in pixels (`>= 32`).
 * @param {number} height - Frame height in pixels (`>= 32`).
 * @param {number} [maxFeatures=96] - Maximum spatially stratified corner tracks.
 * @return {?{ dx: number, dy: number, scale: number, rot: number, inliers: number, tracked: number, confidence: number, meanFlowPx: number }} Camera motion delta or `null`.
 */
function wasmTrackFrameMotion( prevRGBA, currRGBA, width, height, maxFeatures = 96 ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.track_frame_motion_rgba !== 'function' ) return null;

	const w = width >>> 0;
	const h = height >>> 0;
	const bytes = w * h * 4;
	if ( w < 32 || h < 32 || ! prevRGBA || ! currRGBA || prevRGBA.length < bytes || currRGBA.length < bytes ) return null;

	const outBytes = 8 * 4;
	const pPrev = _alloc( exp, bytes );
	const pCurr = _alloc( exp, bytes );
	const pOut = _alloc( exp, outBytes );

	try {

		const buf = exp.memory.buffer;
		new Uint8Array( buf, pPrev, bytes ).set( prevRGBA.subarray ? prevRGBA.subarray( 0, bytes ) : prevRGBA );
		new Uint8Array( buf, pCurr, bytes ).set( currRGBA.subarray ? currRGBA.subarray( 0, bytes ) : currRGBA );

		exp.track_frame_motion_rgba( pPrev, pCurr, w, h, Math.max( 16, Math.min( 192, maxFeatures >>> 0 ) ), pOut );

		const out = new Float32Array( exp.memory.buffer, pOut, 8 );
		return {
			dx: out[ 0 ],
			dy: out[ 1 ],
			scale: out[ 2 ],
			rot: out[ 3 ],
			inliers: Math.round( out[ 4 ] ),
			tracked: Math.round( out[ 5 ] ),
			confidence: out[ 6 ],
			meanFlowPx: out[ 7 ]
		};

	} finally {

		_dealloc( exp, pOut, outBytes );
		_dealloc( exp, pCurr, bytes );
		_dealloc( exp, pPrev, bytes );

	}

}

/**
 * Rust/WASM accelerated automatic foreground subject matte extractor (`tracker.rs`).
 *
 * @param {Uint8Array|Uint8ClampedArray} currRGBA - Current RGBA frame buffer.
 * @param {?Uint8Array|Uint8ClampedArray} prevRGBA - Optional previous frame RGBA for motion saliency.
 * @param {number} width - Frame width.
 * @param {number} height - Frame height.
 * @param {number} [sensitivity=1.0] - Foreground sensitivity (`0.4..2.5`).
 * @return {?{ matteRGBA: Uint8Array, foregroundPixels: number }} Soft RGBA matte or `null`.
 */
function wasmExtractSubjectMatte( currRGBA, prevRGBA, width, height, sensitivity = 1.0 ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.extract_subject_matte_rgba !== 'function' ) return null;

	const w = width >>> 0;
	const h = height >>> 0;
	const bytes = w * h * 4;
	if ( w < 8 || h < 8 || ! currRGBA || currRGBA.length < bytes ) return null;

	const hasPrev = Boolean( prevRGBA && prevRGBA.length >= bytes );
	const pCurr = _alloc( exp, bytes );
	const pPrev = hasPrev ? _alloc( exp, bytes ) : 0;
	const pOut = _alloc( exp, bytes );

	try {

		const buf = exp.memory.buffer;
		new Uint8Array( buf, pCurr, bytes ).set( currRGBA.subarray ? currRGBA.subarray( 0, bytes ) : currRGBA );
		if ( hasPrev ) new Uint8Array( buf, pPrev, bytes ).set( prevRGBA.subarray ? prevRGBA.subarray( 0, bytes ) : prevRGBA );

		const fgCount = exp.extract_subject_matte_rgba( pCurr, pPrev, w, h, Number( sensitivity ) || 1.0, pOut );

		const matteRGBA = new Uint8Array( bytes );
		matteRGBA.set( new Uint8Array( exp.memory.buffer, pOut, bytes ) );
		return { matteRGBA, foregroundPixels: fgCount >>> 0 };

	} finally {

		_dealloc( exp, pOut, bytes );
		if ( pPrev ) _dealloc( exp, pPrev, bytes );
		_dealloc( exp, pCurr, bytes );

	}

}

/**
 * Rust/WASM accelerated scene color-palette extractor (`tracker.rs`).
 *
 * @param {Uint8Array|Uint8ClampedArray} rgba - Input RGBA frame buffer.
 * @param {number} width - Frame width.
 * @param {number} height - Frame height.
 * @return {?{ dominant: [number, number, number], primaryAccent: [number, number, number], secondaryAccent: [number, number, number], ink: [number, number, number], meanLuma: number }} Palette or `null`.
 */
function wasmExtractScenePalette( rgba, width, height ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.extract_scene_palette_rgba !== 'function' ) return null;

	const w = width >>> 0;
	const h = height >>> 0;
	const bytes = w * h * 4;
	if ( w === 0 || h === 0 || ! rgba || rgba.length < bytes ) return null;

	const outBytes = 12 * 4;
	const pIn = _alloc( exp, bytes );
	const pOut = _alloc( exp, outBytes );

	try {

		new Uint8Array( exp.memory.buffer, pIn, bytes ).set( rgba.subarray ? rgba.subarray( 0, bytes ) : rgba );
		const meanLuma = exp.extract_scene_palette_rgba( pIn, w, h, pOut );
		const f = new Float32Array( exp.memory.buffer, pOut, 12 );
		return {
			dominant: [ f[ 0 ], f[ 1 ], f[ 2 ] ],
			primaryAccent: [ f[ 3 ], f[ 4 ], f[ 5 ] ],
			secondaryAccent: [ f[ 6 ], f[ 7 ], f[ 8 ] ],
			ink: [ f[ 9 ], f[ 10 ], f[ 11 ] ],
			meanLuma
		};

	} finally {

		_dealloc( exp, pOut, outBytes );
		_dealloc( exp, pIn, bytes );

	}

}

/**
 * Rust/WASM accelerated exact 3D Voronoi box fracture (`vfx.rs`).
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
 * }} Fractured shard geometry buffers or `null`.
 */
function wasmFractureVoronoiBox( sx, sy, sz, seeds, seedCount ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.fracture_voronoi_box !== 'function' ) return null;

	const n = seedCount >>> 0;
	if ( n === 0 || ! seeds || seeds.length < n * 3 ) return null;

	const maxVerts = Math.min( 400000, Math.max( 1024, n * 384 ) );
	const seedBytes = n * 3 * 4;
	const posBytes = maxVerts * 3 * 4;
	const uvBytes = maxVerts * 2 * 4;
	const metaU32Bytes = n * 4;
	const centBytes = n * 3 * 4;

	const pSeeds = _alloc( exp, seedBytes );
	const pPos = _alloc( exp, posBytes );
	const pNorm = _alloc( exp, posBytes );
	const pUv = _alloc( exp, uvBytes );
	const pOff = _alloc( exp, metaU32Bytes );
	const pCnt = _alloc( exp, metaU32Bytes );
	const pCent = _alloc( exp, centBytes );
	const pVol = _alloc( exp, metaU32Bytes );

	try {

		new Float32Array( exp.memory.buffer, pSeeds, n * 3 ).set( seeds.subarray ? seeds.subarray( 0, n * 3 ) : seeds );
		const vCount = exp.fracture_voronoi_box(
			Number( sx ) || 1,
			Number( sy ) || 1,
			Number( sz ) || 1,
			pSeeds, n, maxVerts,
			pPos, pNorm, pUv, pOff, pCnt, pCent, pVol
		) >>> 0;

		const positions = new Float32Array( vCount * 3 );
		const normals = new Float32Array( vCount * 3 );
		const uvs = new Float32Array( vCount * 2 );
		const shardOffsets = new Uint32Array( n );
		const shardCounts = new Uint32Array( n );
		const centroids = new Float32Array( n * 3 );
		const volumes = new Float32Array( n );

		positions.set( new Float32Array( exp.memory.buffer, pPos, vCount * 3 ) );
		normals.set( new Float32Array( exp.memory.buffer, pNorm, vCount * 3 ) );
		uvs.set( new Float32Array( exp.memory.buffer, pUv, vCount * 2 ) );
		shardOffsets.set( new Uint32Array( exp.memory.buffer, pOff, n ) );
		shardCounts.set( new Uint32Array( exp.memory.buffer, pCnt, n ) );
		centroids.set( new Float32Array( exp.memory.buffer, pCent, n * 3 ) );
		volumes.set( new Float32Array( exp.memory.buffer, pVol, n ) );

		return { positions, normals, uvs, shardOffsets, shardCounts, centroids, volumes, vertexCount: vCount };

	} finally {

		_dealloc( exp, pVol, metaU32Bytes );
		_dealloc( exp, pCent, centBytes );
		_dealloc( exp, pCnt, metaU32Bytes );
		_dealloc( exp, pOff, metaU32Bytes );
		_dealloc( exp, pUv, uvBytes );
		_dealloc( exp, pNorm, posBytes );
		_dealloc( exp, pPos, posBytes );
		_dealloc( exp, pSeeds, seedBytes );

	}

}

/**
 * Rust/WASM accelerated Reinhard statistical color transfer (`vfx.rs`).
 *
 * @param {Uint8Array|Uint8ClampedArray} srcRGBA - Source RGBA frame buffer.
 * @param {Float32Array|Array<number>} targetStats6 - Target `[meanL, meanA, meanB, stdL, stdA, stdB]`.
 * @param {number} width - Frame width.
 * @param {number} height - Frame height.
 * @param {number} [strength=0.85] - Blend factor `[0, 1]`.
 * @return {?Uint8Array} Color-matched RGBA buffer or `null`.
 */
function wasmMatchFrameColor( srcRGBA, targetStats6, width, height, strength = 0.85 ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.match_frame_color_rgba !== 'function' ) return null;

	const w = width >>> 0;
	const h = height >>> 0;
	const bytes = w * h * 4;
	if ( w === 0 || h === 0 || ! srcRGBA || srcRGBA.length < bytes || ! targetStats6 || targetStats6.length < 6 ) return null;

	const statBytes = 6 * 4;
	const pSrc = _alloc( exp, bytes );
	const pStats = _alloc( exp, statBytes );
	const pOut = _alloc( exp, bytes );

	try {

		new Uint8Array( exp.memory.buffer, pSrc, bytes ).set( srcRGBA.subarray ? srcRGBA.subarray( 0, bytes ) : srcRGBA );
		new Float32Array( exp.memory.buffer, pStats, 6 ).set( targetStats6.subarray ? targetStats6.subarray( 0, 6 ) : targetStats6 );

		const ok = exp.match_frame_color_rgba( pSrc, w, h, pStats, Number( strength ), pOut );
		if ( ! ok ) return null;

		const out = new Uint8Array( bytes );
		out.set( new Uint8Array( exp.memory.buffer, pOut, bytes ) );
		return out;

	} finally {

		_dealloc( exp, pOut, bytes );
		_dealloc( exp, pStats, statBytes );
		_dealloc( exp, pSrc, bytes );

	}

}

/**
 * Rust/WASM accelerated O(N) 16-bit radix depth sort for 3D Gaussian splats (`vfx.rs`).
 *
 * @param {Float32Array} positions - Flat `[x0, y0, z0, ...]` splat positions.
 * @param {number} count - Splat count.
 * @param {number} camX - Camera world X.
 * @param {number} camY - Camera world Y.
 * @param {number} camZ - Camera world Z.
 * @param {number} fwdX - Camera forward unit X.
 * @param {number} fwdY - Camera forward unit Y.
 * @param {number} fwdZ - Camera forward unit Z.
 * @return {?Uint32Array} Back-to-front sorted splat indices or `null`.
 */
function wasmSortSplatsByDepth( positions, count, camX, camY, camZ, fwdX, fwdY, fwdZ ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.sort_splats_by_depth !== 'function' ) return null;

	const n = count >>> 0;
	if ( n === 0 || ! positions || positions.length < n * 3 ) return null;

	const posBytes = n * 3 * 4;
	const outBytes = n * 4;
	const pPos = _alloc( exp, posBytes );
	const pOut = _alloc( exp, outBytes );

	try {

		new Float32Array( exp.memory.buffer, pPos, n * 3 ).set( positions.subarray ? positions.subarray( 0, n * 3 ) : positions );
		exp.sort_splats_by_depth( pPos, n, camX, camY, camZ, fwdX, fwdY, fwdZ, pOut );

		const order = new Uint32Array( n );
		order.set( new Uint32Array( exp.memory.buffer, pOut, n ) );
		return order;

	} finally {

		_dealloc( exp, pOut, outBytes );
		_dealloc( exp, pPos, posBytes );

	}

}

/**
 * Rust/WASM accelerated Substance Painter–style Smart Material layered PBR baker (`vfx.rs`).
 *
 * @param {number} width - Texture width.
 * @param {number} height - Texture height.
 * @param {?Uint8Array} aoRGBA - Optional baked AO RGBA buffer (`null` = uniform 255).
 * @param {?Uint8Array} curvRGBA - Optional baked curvature RGBA buffer (`null` = neutral 128).
 * @param {Float32Array} params21 - 21-float Smart Material layer parameters.
 * @param {number} [seed=42] - Deterministic noise seed.
 * @return {?{ albedoRGBA: Uint8Array, roughRGBA: Uint8Array, metalRGBA: Uint8Array, ormRGBA: Uint8Array }} Baked 4-map PBR set or `null`.
 */
function wasmBakeSmartMaterialMaps( width, height, aoRGBA, curvRGBA, params21, seed = 42 ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.bake_smart_material_maps !== 'function' ) return null;

	const w = width >>> 0;
	const h = height >>> 0;
	const bytes = w * h * 4;
	if ( w === 0 || h === 0 || ! params21 || params21.length < 21 ) return null;

	const hasAo = Boolean( aoRGBA && aoRGBA.length >= bytes );
	const hasCurv = Boolean( curvRGBA && curvRGBA.length >= bytes );
	const paramBytes = 21 * 4;

	const pAo = hasAo ? _alloc( exp, bytes ) : 0;
	const pCurv = hasCurv ? _alloc( exp, bytes ) : 0;
	const pParams = _alloc( exp, paramBytes );
	const pAlb = _alloc( exp, bytes );
	const pRough = _alloc( exp, bytes );
	const pMetal = _alloc( exp, bytes );
	const pOrm = _alloc( exp, bytes );

	try {

		if ( hasAo ) new Uint8Array( exp.memory.buffer, pAo, bytes ).set( aoRGBA.subarray ? aoRGBA.subarray( 0, bytes ) : aoRGBA );
		if ( hasCurv ) new Uint8Array( exp.memory.buffer, pCurv, bytes ).set( curvRGBA.subarray ? curvRGBA.subarray( 0, bytes ) : curvRGBA );
		new Float32Array( exp.memory.buffer, pParams, 21 ).set( params21.subarray ? params21.subarray( 0, 21 ) : params21 );

		const ok = exp.bake_smart_material_maps( w, h, pAo, pCurv, pParams, seed >>> 0, pAlb, pRough, pMetal, pOrm );
		if ( ! ok ) return null;

		const albedoRGBA = new Uint8Array( bytes );
		const roughRGBA = new Uint8Array( bytes );
		const metalRGBA = new Uint8Array( bytes );
		const ormRGBA = new Uint8Array( bytes );

		albedoRGBA.set( new Uint8Array( exp.memory.buffer, pAlb, bytes ) );
		roughRGBA.set( new Uint8Array( exp.memory.buffer, pRough, bytes ) );
		metalRGBA.set( new Uint8Array( exp.memory.buffer, pMetal, bytes ) );
		ormRGBA.set( new Uint8Array( exp.memory.buffer, pOrm, bytes ) );
		return { albedoRGBA, roughRGBA, metalRGBA, ormRGBA };

	} finally {

		_dealloc( exp, pOrm, bytes );
		_dealloc( exp, pMetal, bytes );
		_dealloc( exp, pRough, bytes );
		_dealloc( exp, pAlb, bytes );
		_dealloc( exp, pParams, paramBytes );
		if ( pCurv ) _dealloc( exp, pCurv, bytes );
		if ( pAo ) _dealloc( exp, pAo, bytes );

	}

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
 * Rust/WASM SIMD128 12-bin Surface Area Heuristic (SAH) binary BVH builder (`pathtrace.rs`).
 *
 * @param {Float32Array} triVerts - Flat world-space triangle vertices (`triCount * 9` floats).
 * @param {number} [triCount] - Number of triangles (defaults to `Math.floor( triVerts.length / 9 )`).
 * @param {number} [maxLeafTris=4] - Maximum triangles per leaf (`1..8`).
 * @return {?{ nodes: Float32Array, nodesU32: Uint32Array, triOrder: Uint32Array, nodeCount: number }} Built BVH or `null` when WASM unavailable.
 */
function wasmBuildBVHSah( triVerts, triCount, maxLeafTris = 4 ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.build_bvh_sah !== 'function' || ! triVerts ) return null;

	const verts = triVerts instanceof Float32Array ? triVerts : new Float32Array( triVerts );
	const count = triCount !== undefined ? ( triCount >>> 0 ) : Math.floor( verts.length / 9 );
	if ( count === 0 || verts.length < count * 9 ) return null;

	const leafLimit = Math.max( 1, Math.min( 8, Math.floor( maxLeafTris || 4 ) ) ) >>> 0;
	const maxNodes = Math.max( 1, count * 2 );

	const vertsBytes = count * 9 * 4;
	const nodesBytes = maxNodes * 8 * 4;
	const orderBytes = count * 4;

	const pVerts = _alloc( exp, vertsBytes );
	const pNodes = _alloc( exp, nodesBytes );
	const pOrder = _alloc( exp, orderBytes );

	try {

		new Float32Array( exp.memory.buffer, pVerts, count * 9 ).set( verts.subarray( 0, count * 9 ) );

		const nodeCount = exp.build_bvh_sah( pVerts, count, leafLimit, pNodes, pOrder ) >>> 0;
		if ( nodeCount === 0 || nodeCount > maxNodes ) return null;

		const nodesLen = nodeCount * 8;
		const outBuf = new ArrayBuffer( nodesLen * 4 );
		const nodes = new Float32Array( outBuf );
		const nodesU32 = new Uint32Array( outBuf );
		nodes.set( new Float32Array( exp.memory.buffer, pNodes, nodesLen ) );

		const triOrder = new Uint32Array( count );
		triOrder.set( new Uint32Array( exp.memory.buffer, pOrder, count ) );

		return { nodes, nodesU32, triOrder, nodeCount };

	} finally {

		_dealloc( exp, pOrder, orderBytes );
		_dealloc( exp, pNodes, nodesBytes );
		_dealloc( exp, pVerts, vertsBytes );

	}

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
 * @param {string} text - The text.
 * @return {{ ptr: number, size: number, written: number }} The buffer, its size and the length of the text in it.
 */
function _writeText( exp, text ) {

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

/**
 * Parses a list of numbers (Schrimp, `smp/obj.smp`). Same result as splitting the text and calling `parseFloat()` or
 * `parseInt()` for each item.
 *
 * @param {string} text - The numbers.
 * @param {boolean} [commas=false] - Whether commas separate the items, instead of white space.
 * @param {boolean} [integers=false] - Whether to read integers.
 * @return {?Float64Array} The numbers, or `null` when the JavaScript version must run.
 */
function wasmParseNumbers( text, commas = false, integers = false ) {

	const exp = _getExports();
	if ( ! exp || typeof exp.parse_numbers !== 'function' || text.length === 0 || text.length > 1 << 28 ) return null;

	const { ptr: ptrText, size, written } = _writeText( exp, text );
	const capacity = ( written >> 1 ) + 1, bytes = 8 + capacity * 8;
	let ptr = 0, unusual = 0;

	try {

		ptr = _alloc( exp, bytes );
		new Uint32Array( exp.memory.buffer, ptr, 2 ).fill( 0 );

		let result;

		while ( ( result = exp.parse_numbers( ptrText, written, commas ? 1 : 0, integers ? 1 : 0, ptr, 2, ptr + 8, capacity ) ) !== 1 ) {

			if ( result === 2 ) continue;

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
			new Float64Array( exp.memory.buffer, ptr + 8, capacity )[ state[ 1 ] ++ ] = integers ? parseInt( word ) : parseFloat( word );
			state[ 0 ] = commas ? end + 1 : end;

		}

		const count = new Uint32Array( exp.memory.buffer, ptr, 2 )[ 1 ];

		return count > 0 ? new Float64Array( exp.memory.buffer, ptr + 8, count ).slice() : null;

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

	const length = arrays.reduce( ( sum, array ) => sum + array.length, 0 );
	if ( ! exp || typeof exp[ name ] !== 'function' || length === 0 || length > MAX_KERNEL_FLOATS ) return 0;

	const bytes = arrays.reduce( ( sum, array ) => sum + ( array.byteLength + 7 & ~ 7 ), 0 );
	const ptr = _alloc( exp, bytes );
	const starts = [];
	let next = ptr;

	try {

		for ( const array of arrays ) {

			new array.constructor( exp.memory.buffer, next, array.length ).set( array );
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

export {
	KERNEL_NAMES,
	initRustyWasm,
	isRustyWasmReady,
	setRustyWasmEnabled,
	getRustyWasmInfo,
	wasmComputeMSE,
	wasmComputeMAE,
	wasmComputeSSIM,
	wasmComputeDiffHeatmap,
	wasmDetectBlank,
	wasmAnalyzeColorScopes,
	wasmAnalyzeLighting,
	wasmAnalyzePCMEnvelope,
	wasmGenerateSynthTrack,
	wasmEncodeWavPCM16Stereo,
	wasmPoissonDiskSample2D,
	wasmGenerateTerrainHeightfield,
	wasmSubdivideLoopMesh,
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
	wasmAnalyzeBeatGrid,
	wasmTrackFrameMotion,
	wasmExtractSubjectMatte,
	wasmExtractScenePalette,
	wasmFractureVoronoiBox,
	wasmMatchFrameColor,
	wasmSortSplatsByDepth,
	wasmBakeSmartMaterialMaps,
	wasmStepFluidSmoke2D,
	wasmBuildBVHSah,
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
	wasmParseTriples,
	wasmBuildVoxelMesh,
	wasmConvexHull,
	wasmGroupPoints,
	wasmWeldPoints,
	wasmIsSolid,
	wasmFillSolid,
	wasmLatticeDeform,
	wasmPointNormals,
	wasmTurnNormals
};
