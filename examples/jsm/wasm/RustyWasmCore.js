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

let _exports = null;
let _wasmEnabled = true;
let _autoInitAttempted = false;
let _initPromise = null;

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
	'generate_terrain_heightfield'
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
	wasmGenerateTerrainHeightfield
};
