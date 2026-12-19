/**
 * Zero-dependency studio frame-phase performance telemetry profiler and
 * interactive dark-studio HTML/SVG flame-timeline report generator.
 *
 * Works identically in both Browser and Node.js runtimes with zero Three.js
 * or external dependencies. Pre-allocates and reuses internal phase timing
 * arrays on hot frame loops to avoid per-frame garbage collection overhead.
 *
 * @module RenderProfiler
 */

const _CANONICAL_PHASE_COLORS = Object.freeze( {
	update: '#38bdf8',
	render: '#f59e0b',
	gpuWait: '#a855f7',
	encode: '#10b981',
	transfer: '#ec4899',
	mux: '#6366f1',
	post: '#22d3ee',
	readback: '#fb7185'
} );

const _FALLBACK_PHASE_PALETTE = Object.freeze( [
	'#38bdf8',
	'#f59e0b',
	'#a855f7',
	'#10b981',
	'#ec4899',
	'#6366f1',
	'#14b8a6',
	'#f97316',
	'#84cc16',
	'#e879f9'
] );

/**
 * Returns a high-resolution monotonic timestamp in milliseconds across
 * both Browser and Node.js runtimes.
 *
 * @private
 * @return {number} Current monotonic time in milliseconds.
 */
function _defaultNowMs() {

	if ( typeof globalThis !== 'undefined' && globalThis.performance && typeof globalThis.performance.now === 'function' ) {

		return globalThis.performance.now();

	}

	return Date.now();

}

/**
 * Escapes HTML and XML special characters (`&`, `<`, `>`, `"`, `'`) safely.
 *
 * @private
 * @param {any} value - Raw text or attribute value.
 * @return {string} Escaped string safe for HTML/SVG text and attributes.
 */
function _escapeHtml( value ) {

	if ( value === undefined || value === null ) return '';

	return String( value )
		.replace( /&/g, '&amp;' )
		.replace( /</g, '&lt;' )
		.replace( />/g, '&gt;' )
		.replace( /"/g, '&quot;' )
		.replace( /'/g, '&#39;' );

}

/**
 * Safely serializes JSON for embedding inside an inline `<script>` tag,
 * neutralizing `<`, `>`, `&`, and Unicode line separators.
 *
 * @private
 * @param {any} value - JSON-serializable payload.
 * @return {string} Script-safe JSON string.
 */
function _escapeInlineJson( value ) {

	return JSON.stringify( value )
		.replace( /</g, '\\u003c' )
		.replace( />/g, '\\u003e' )
		.replace( /&/g, '\\u0026' )
		.replace( /\u2028/g, '\\u2028' )
		.replace( /\u2029/g, '\\u2029' );

}

/**
 * Computes a linear-interpolated quantile (R-7 / `PERCENTILE.INC`) over a
 * non-empty ascending-sorted numeric array.
 *
 * @private
 * @param {Float64Array|Array<number>} sorted - Ascending-sorted finite values.
 * @param {number} p - Quantile in `[ 0, 1 ]`.
 * @return {number} Interpolated quantile value.
 */
function _quantileSorted( sorted, p ) {

	const n = sorted.length;

	if ( n === 0 ) return 0;
	if ( n === 1 ) return sorted[ 0 ];

	const clamped = p <= 0 ? 0 : ( p >= 1 ? 1 : p );
	const pos = ( n - 1 ) * clamped;
	const lo = Math.floor( pos );
	const hi = Math.ceil( pos );
	const frac = pos - lo;

	return sorted[ lo ] + ( sorted[ hi ] - sorted[ lo ] ) * frac;

}

/**
 * Resolves a consistent studio hex color for a given phase name.
 *
 * @private
 * @param {string} phaseName - Phase identifier.
 * @param {number} fallbackIndex - Fallback index in palette.
 * @return {string} Hex color string.
 */
function _resolvePhaseColor( phaseName, fallbackIndex ) {

	if ( Object.prototype.hasOwnProperty.call( _CANONICAL_PHASE_COLORS, phaseName ) ) {

		return _CANONICAL_PHASE_COLORS[ phaseName ];

	}

	const idx = Math.abs( fallbackIndex ) % _FALLBACK_PHASE_PALETTE.length;
	return _FALLBACK_PHASE_PALETTE[ idx ];

}

/**
 * Formats a numeric millisecond value with 2 decimal places safely.
 *
 * @private
 * @param {number} value - Duration in milliseconds.
 * @return {string} Formatted numeric string.
 */
function _fmtMs( value ) {

	return Number.isFinite( value ) ? value.toFixed( 2 ) : '0.00';

}

/**
 * Formats a percentage value with 1 decimal place safely.
 *
 * @private
 * @param {number} value - Percentage in `[ 0, 100 ]`.
 * @return {string} Formatted percentage string.
 */
function _fmtPct( value ) {

	return Number.isFinite( value ) ? value.toFixed( 1 ) : '0.0';

}

/**
 * Computes exact summary and linear-interpolated percentile statistics
 * over a numeric array or TypedArray without mutating the input.
 *
 * Non-finite elements (`NaN`, `Infinity`, non-numbers) are ignored.
 * For empty inputs, every field is returned as `0`.
 *
 * @param {Array<number>|Float64Array|Float32Array} values - Input numeric samples.
 * @return {{count: number, min: number, max: number, mean: number, median: number, p95: number, p99: number, stdDev: number, sum: number}} Exact percentile summary.
 */
function computePercentiles( values ) {

	if ( ! values || typeof values.length !== 'number' || values.length === 0 ) {

		return {
			count: 0,
			min: 0,
			max: 0,
			mean: 0,
			median: 0,
			p95: 0,
			p99: 0,
			stdDev: 0,
			sum: 0
		};

	}

	const finite = [];

	for ( let i = 0; i < values.length; i ++ ) {

		const v = values[ i ];

		if ( typeof v === 'number' && Number.isFinite( v ) ) {

			finite.push( v );

		}

	}

	const count = finite.length;

	if ( count === 0 ) {

		return {
			count: 0,
			min: 0,
			max: 0,
			mean: 0,
			median: 0,
			p95: 0,
			p99: 0,
			stdDev: 0,
			sum: 0
		};

	}

	const sorted = Float64Array.from( finite );
	sorted.sort();

	let sum = 0;

	for ( let i = 0; i < count; i ++ ) {

		sum += sorted[ i ];

	}

	const mean = sum / count;
	let sqDiffSum = 0;

	for ( let i = 0; i < count; i ++ ) {

		const diff = sorted[ i ] - mean;
		sqDiffSum += diff * diff;

	}

	const stdDev = count > 1 ? Math.sqrt( sqDiffSum / count ) : 0;

	return {
		count,
		min: sorted[ 0 ],
		max: sorted[ count - 1 ],
		mean,
		median: _quantileSorted( sorted, 0.5 ),
		p95: _quantileSorted( sorted, 0.95 ),
		p99: _quantileSorted( sorted, 0.99 ),
		stdDev,
		sum
	};

}

/**
 * Studio frame-phase telemetry profiler for deterministic offline and real-time renders.
 *
 * Tracks per-frame phase durations (`update`, `render`, `gpuWait`, `encode`, `transfer`, `mux`,
 * or arbitrary custom phases), excludes configurable warmup frames from steady-state statistics
 * while preserving total wall time, identifies the primary bottleneck phase, serializes cleanly
 * to/from JSON, formats aligned ASCII console telemetry tables, and generates self-contained
 * interactive dark-studio SVG/HTML performance reports.
 */
class RenderProfiler {

	/**
	 * Constructs a new `RenderProfiler`.
	 *
	 * @param {Object} [options={}] - Profiler configuration.
	 * @param {string} [options.name='Rusty3JS Render'] - Human-readable session or shot label.
	 * @param {number} [options.width=0] - Frame width in pixels.
	 * @param {number} [options.height=0] - Frame height in pixels.
	 * @param {number} [options.fps=30] - Target timeline frame rate.
	 * @param {string} [options.renderer='webgpu'] - Renderer backend label (e.g. `'webgpu'`, `'webgl'`).
	 * @param {number} [options.warmupFrames=0] - Number of leading warmup frames excluded from steady-state stats.
	 * @param {Function} [options.clock] - Optional monotonic clock function returning milliseconds (defaults to `performance.now`).
	 */
	constructor( options = {} ) {

		const opts = options || {};

		/**
		 * Session display name.
		 *
		 * @type {string}
		 */
		this.name = typeof opts.name === 'string' && opts.name.trim().length > 0
			? opts.name.trim()
			: 'Rusty3JS Render';

		/**
		 * Render frame width in pixels.
		 *
		 * @type {number}
		 */
		this.width = typeof opts.width === 'number' && Number.isFinite( opts.width ) && opts.width >= 0
			? Math.floor( opts.width )
			: 0;

		/**
		 * Render frame height in pixels.
		 *
		 * @type {number}
		 */
		this.height = typeof opts.height === 'number' && Number.isFinite( opts.height ) && opts.height >= 0
			? Math.floor( opts.height )
			: 0;

		/**
		 * Target frames per second.
		 *
		 * @type {number}
		 */
		this.fps = typeof opts.fps === 'number' && Number.isFinite( opts.fps ) && opts.fps > 0
			? opts.fps
			: 30;

		/**
		 * Renderer backend identifier.
		 *
		 * @type {string}
		 */
		this.renderer = typeof opts.renderer === 'string' && opts.renderer.trim().length > 0
			? opts.renderer.trim()
			: 'webgpu';

		/**
		 * Number of leading frames excluded from steady-state calculations.
		 *
		 * @type {number}
		 */
		this.warmupFrames = typeof opts.warmupFrames === 'number' && Number.isFinite( opts.warmupFrames ) && opts.warmupFrames >= 0
			? Math.floor( opts.warmupFrames )
			: 0;

		this._now = typeof opts.clock === 'function' ? opts.clock : _defaultNowMs;

		// Pre-allocated, reused internal storage (Structure-of-Arrays for zero per-frame object churn)
		this._phaseNames = [];
		this._phaseIndex = new Map();
		this._phaseStartTimes = [];
		this._currentPhaseDurations = [];
		this._phaseColumns = [];

		this._frameIndices = [];
		this._frameTotals = [];
		this._frameMeta = [];

		this._inFrame = false;
		this._currentFrameIndex = 0;
		this._frameStartMs = 0;
		this._usedTimedPhase = false;
		this._usedRecordedPhase = false;

		this._extraWallMs = 0;

	}

	/**
	 * Ensures a phase name is registered in the internal phase table and backfills
	 * `0` for any previously completed frames so all phase columns stay aligned.
	 *
	 * @private
	 * @param {string} phaseName - Non-empty phase name.
	 * @return {number} Integer phase slot index.
	 */
	_ensurePhase( phaseName ) {

		if ( typeof phaseName !== 'string' || phaseName.trim().length === 0 ) {

			throw new Error( 'RenderProfiler: phaseName must be a non-empty string.' );

		}

		const key = phaseName.trim();
		const existing = this._phaseIndex.get( key );

		if ( existing !== undefined ) return existing;

		const idx = this._phaseNames.length;
		this._phaseNames.push( key );
		this._phaseIndex.set( key, idx );
		this._phaseStartTimes.push( - 1 );
		this._currentPhaseDurations.push( 0 );

		const col = new Array( this._frameIndices.length ).fill( 0 );
		this._phaseColumns.push( col );

		return idx;

	}

	/**
	 * Clears all recorded frame telemetry while preserving session configuration.
	 *
	 * @return {RenderProfiler} This profiler instance for chaining.
	 */
	reset() {

		this._phaseNames.length = 0;
		this._phaseIndex.clear();
		this._phaseStartTimes.length = 0;
		this._currentPhaseDurations.length = 0;
		this._phaseColumns.length = 0;

		this._frameIndices.length = 0;
		this._frameTotals.length = 0;
		this._frameMeta.length = 0;

		this._inFrame = false;
		this._currentFrameIndex = 0;
		this._frameStartMs = 0;
		this._usedTimedPhase = false;
		this._usedRecordedPhase = false;
		this._extraWallMs = 0;

		return this;

	}

	/**
	 * Begins profiling a new frame. Reuses internal phase timing buffers without allocating.
	 *
	 * @param {number} [frameIndex] - Logical frame index (defaults to next sequential frame count).
	 * @return {RenderProfiler} This profiler instance for chaining.
	 */
	beginFrame( frameIndex ) {

		if ( this._inFrame ) {

			this.endFrame();

		}

		const resolvedIndex = ( typeof frameIndex === 'number' && Number.isFinite( frameIndex ) )
			? Math.floor( frameIndex )
			: this._frameIndices.length;

		this._inFrame = true;
		this._currentFrameIndex = resolvedIndex;
		this._frameStartMs = this._now();
		this._usedTimedPhase = false;
		this._usedRecordedPhase = false;

		const phaseCount = this._phaseNames.length;

		for ( let i = 0; i < phaseCount; i ++ ) {

			this._phaseStartTimes[ i ] = - 1;
			this._currentPhaseDurations[ i ] = 0;

		}

		return this;

	}

	/**
	 * Starts timing a named phase within the active frame.
	 *
	 * @param {string} phaseName - Phase label (e.g. `'update'`, `'render'`, `'gpuWait'`, `'encode'`).
	 * @return {RenderProfiler} This profiler instance for chaining.
	 */
	beginPhase( phaseName ) {

		const idx = this._ensurePhase( phaseName );
		this._phaseStartTimes[ idx ] = this._now();

		if ( this._inFrame ) {

			this._usedTimedPhase = true;

		}

		return this;

	}

	/**
	 * Stops timing an active named phase and accumulates its elapsed duration into the current frame.
	 *
	 * @param {string} phaseName - Phase label previously started with `beginPhase()`.
	 * @return {number} Elapsed duration in milliseconds (`0` if phase was not active).
	 */
	endPhase( phaseName ) {

		const idx = this._ensurePhase( phaseName );
		const startMs = this._phaseStartTimes[ idx ];

		if ( startMs < 0 ) return 0;

		const elapsed = Math.max( 0, this._now() - startMs );
		this._phaseStartTimes[ idx ] = - 1;

		if ( this._inFrame ) {

			this._currentPhaseDurations[ idx ] += elapsed;
			this._usedTimedPhase = true;

		} else {

			this._extraWallMs += elapsed;

		}

		return elapsed;

	}

	/**
	 * Directly records a known phase duration in milliseconds (e.g. from GPU timestamp queries,
	 * worker metrics, or deterministic telemetry tests) into the active frame.
	 *
	 * @param {string} phaseName - Phase label.
	 * @param {number} durationMs - Non-negative phase duration in milliseconds.
	 * @return {RenderProfiler} This profiler instance for chaining.
	 */
	recordPhase( phaseName, durationMs ) {

		const idx = this._ensurePhase( phaseName );
		const ms = ( typeof durationMs === 'number' && Number.isFinite( durationMs ) && durationMs > 0 )
			? durationMs
			: 0;

		if ( this._inFrame ) {

			this._currentPhaseDurations[ idx ] += ms;
			this._usedRecordedPhase = true;

		} else {

			this._extraWallMs += ms;

		}

		return this;

	}

	/**
	 * Finalizes the active frame, auto-closing any unclosed phases and committing
	 * phase timings to column storage.
	 *
	 * @param {Object} [meta={}] - Optional per-frame metadata (e.g. `{ shotId, totalMs }`).
	 * @return {number} Total recorded frame duration in milliseconds.
	 */
	endFrame( meta = {} ) {

		if ( ! this._inFrame ) return 0;

		const endNow = this._now();
		const phaseCount = this._phaseNames.length;
		let phaseSumMs = 0;

		for ( let i = 0; i < phaseCount; i ++ ) {

			if ( this._phaseStartTimes[ i ] >= 0 ) {

				const openElapsed = Math.max( 0, endNow - this._phaseStartTimes[ i ] );
				this._currentPhaseDurations[ i ] += openElapsed;
				this._phaseStartTimes[ i ] = - 1;
				this._usedTimedPhase = true;

			}

			const dur = this._currentPhaseDurations[ i ];
			phaseSumMs += dur;
			this._phaseColumns[ i ].push( dur );

		}

		const hasExplicitTotal = meta && typeof meta === 'object' && typeof meta.totalMs === 'number' && Number.isFinite( meta.totalMs ) && meta.totalMs >= 0;
		let frameTotalMs;

		if ( hasExplicitTotal ) {

			frameTotalMs = meta.totalMs;

		} else if ( this._usedRecordedPhase && ! this._usedTimedPhase ) {

			// Purely explicit recordPhase() timings remain deterministic and immune to JS scheduling jitter
			frameTotalMs = phaseSumMs;

		} else {

			const wallMs = Math.max( 0, endNow - this._frameStartMs );
			frameTotalMs = Math.max( wallMs, phaseSumMs );

		}

		this._frameIndices.push( this._currentFrameIndex );
		this._frameTotals.push( frameTotalMs );

		let storedMeta = null;

		if ( meta && typeof meta === 'object' ) {

			const keys = Object.keys( meta );

			if ( keys.length > 0 ) {

				storedMeta = {};

				for ( let i = 0; i < keys.length; i ++ ) {

					const k = keys[ i ];

					if ( k !== 'totalMs' ) {

						storedMeta[ k ] = meta[ k ];

					}

				}

				if ( Object.keys( storedMeta ).length === 0 ) {

					storedMeta = null;

				}

			}

		}

		this._frameMeta.push( storedMeta );
		this._inFrame = false;

		return frameTotalMs;

	}

	/**
	 * Computes comprehensive steady-state and total-wall telemetry across all recorded frames.
	 * Leading `warmupFrames` are excluded from steady-state averages, percentiles, FPS, and
	 * phase shares while remaining accounted for in `totalFrames` and `totalWallMs`.
	 *
	 * @return {Object} Structured performance summary.
	 */
	getSummary() {

		const totalFrames = this._frameIndices.length;
		const warmupCount = Math.min( this.warmupFrames, totalFrames );
		const steadyFrames = Math.max( 0, totalFrames - warmupCount );

		let totalWallMs = this._extraWallMs;

		for ( let i = 0; i < totalFrames; i ++ ) {

			totalWallMs += this._frameTotals[ i ];

		}

		const steadyTotals = warmupCount > 0 ? this._frameTotals.slice( warmupCount ) : this._frameTotals;
		const frameStats = computePercentiles( steadyTotals );

		const steadyWallMs = frameStats.sum;
		const meanFrameMs = frameStats.mean;
		const medianFrameMs = frameStats.median;
		const p95FrameMs = frameStats.p95;
		const p99FrameMs = frameStats.p99;
		const minFrameMs = frameStats.min;
		const maxFrameMs = frameStats.max;
		const stdDevFrameMs = frameStats.stdDev;
		const steadyFps = meanFrameMs > 0 ? 1000 / meanFrameMs : 0;

		const spikeThresholdMs = medianFrameMs > 0 ? medianFrameMs * 2 : 0;
		let spikeCount = 0;

		if ( spikeThresholdMs > 0 ) {

			for ( let i = 0; i < steadyTotals.length; i ++ ) {

				if ( steadyTotals[ i ] > spikeThresholdMs ) {

					spikeCount ++;

				}

			}

		}

		const phases = {};
		let bottleneckPhase = null;
		let bottleneckShare = - 1;
		let steadyPhaseSumMs = 0;

		const phaseStatsList = [];

		for ( let p = 0; p < this._phaseNames.length; p ++ ) {

			const col = this._phaseColumns[ p ];
			const steadySlice = warmupCount > 0 ? col.slice( warmupCount ) : col;
			const stats = computePercentiles( steadySlice );
			steadyPhaseSumMs += stats.sum;
			phaseStatsList.push( stats );

		}

		const shareDenominator = steadyWallMs > 0 ? steadyWallMs : steadyPhaseSumMs;

		for ( let p = 0; p < this._phaseNames.length; p ++ ) {

			const name = this._phaseNames[ p ];
			const stats = phaseStatsList[ p ];
			const sharePercent = ( shareDenominator > 0 && steadyFrames > 0 )
				? ( stats.sum / shareDenominator ) * 100
				: 0;

			phases[ name ] = {
				count: stats.count,
				sumMs: stats.sum,
				minMs: stats.min,
				meanMs: stats.mean,
				medianMs: stats.median,
				p95Ms: stats.p95,
				p99Ms: stats.p99,
				maxMs: stats.max,
				stdDevMs: stats.stdDev,
				sharePercent
			};

			if ( stats.sum > 0 && sharePercent > bottleneckShare ) {

				bottleneckShare = sharePercent;
				bottleneckPhase = name;

			}

		}

		return {
			name: this.name,
			width: this.width,
			height: this.height,
			fps: this.fps,
			renderer: this.renderer,
			warmupFrames: this.warmupFrames,
			totalFrames,
			steadyFrames,
			steadyFps,
			meanFrameMs,
			medianFrameMs,
			p95FrameMs,
			p99FrameMs,
			minFrameMs,
			maxFrameMs,
			stdDevFrameMs,
			totalWallMs,
			steadyWallMs,
			bottleneckPhase,
			spikeThresholdMs,
			spikeCount,
			phases
		};

	}

	/**
	 * Serializes profiler configuration, raw per-frame phase samples, and computed
	 * summary to a plain JSON-compatible object.
	 *
	 * @return {Object} Plain serializable telemetry snapshot.
	 */
	toJSON() {

		const frames = [];
		const frameCount = this._frameIndices.length;
		const phaseCount = this._phaseNames.length;

		for ( let i = 0; i < frameCount; i ++ ) {

			const phases = {};

			for ( let p = 0; p < phaseCount; p ++ ) {

				phases[ this._phaseNames[ p ] ] = this._phaseColumns[ p ][ i ];

			}

			const entry = {
				frame: this._frameIndices[ i ],
				totalMs: this._frameTotals[ i ],
				phases
			};

			if ( this._frameMeta[ i ] !== null ) {

				entry.meta = { ...this._frameMeta[ i ] };

			}

			frames.push( entry );

		}

		return {
			schemaVersion: 1,
			name: this.name,
			width: this.width,
			height: this.height,
			fps: this.fps,
			renderer: this.renderer,
			warmupFrames: this.warmupFrames,
			extraWallMs: this._extraWallMs,
			phaseNames: this._phaseNames.slice(),
			frames,
			summary: this.getSummary()
		};

	}

	/**
	 * Reconstructs a `RenderProfiler` instance from a serialized JSON object or JSON string.
	 *
	 * @param {Object|string} data - Serialized object produced by `toJSON()` or JSON string.
	 * @return {RenderProfiler} Restored profiler instance.
	 */
	static fromJSON( data ) {

		let parsed = data;

		if ( typeof parsed === 'string' ) {

			parsed = JSON.parse( parsed );

		}

		if ( ! parsed || typeof parsed !== 'object' || Array.isArray( parsed ) ) {

			throw new TypeError( 'RenderProfiler.fromJSON: Expected a plain JSON object or JSON string.' );

		}

		const profiler = new RenderProfiler( {
			name: parsed.name,
			width: parsed.width,
			height: parsed.height,
			fps: parsed.fps,
			renderer: parsed.renderer,
			warmupFrames: parsed.warmupFrames
		} );

		if ( Array.isArray( parsed.phaseNames ) ) {

			for ( let i = 0; i < parsed.phaseNames.length; i ++ ) {

				const phaseName = parsed.phaseNames[ i ];

				if ( typeof phaseName === 'string' && phaseName.trim().length > 0 ) {

					profiler._ensurePhase( phaseName );

				}

			}

		}

		if ( Array.isArray( parsed.frames ) ) {

			for ( let i = 0; i < parsed.frames.length; i ++ ) {

				const item = parsed.frames[ i ];

				if ( ! item || typeof item !== 'object' ) continue;

				const frameIndex = ( typeof item.frame === 'number' && Number.isFinite( item.frame ) )
					? item.frame
					: i;

				profiler.beginFrame( frameIndex );

				if ( item.phases && typeof item.phases === 'object' ) {

					const keys = Object.keys( item.phases );

					for ( let k = 0; k < keys.length; k ++ ) {

						const key = keys[ k ];
						profiler.recordPhase( key, item.phases[ key ] );

					}

				}

				const meta = ( item.meta && typeof item.meta === 'object' ) ? { ...item.meta } : {};

				if ( typeof item.totalMs === 'number' && Number.isFinite( item.totalMs ) && item.totalMs >= 0 ) {

					meta.totalMs = item.totalMs;

				}

				profiler.endFrame( meta );

			}

		}

		if ( typeof parsed.extraWallMs === 'number' && Number.isFinite( parsed.extraWallMs ) && parsed.extraWallMs > 0 ) {

			profiler._extraWallMs = parsed.extraWallMs;

		}

		return profiler;

	}

	/**
	 * Formats an aligned ASCII telemetry summary table suitable for CI and studio CLI logs.
	 *
	 * @param {Object} [options={}] - Formatting options.
	 * @param {('share'|'order')} [options.sortBy='share'] - Phase row sorting (`'share'` descending or registration `'order'`).
	 * @return {string} Multi-line aligned ASCII telemetry table.
	 */
	formatConsoleTable( options = {} ) {

		const opts = options || {};
		const sortBy = opts.sortBy === 'order' ? 'order' : 'share';
		const summary = this.getSummary();
		const phaseKeys = Object.keys( summary.phases );

		if ( sortBy === 'share' ) {

			phaseKeys.sort( ( a, b ) => summary.phases[ b ].sharePercent - summary.phases[ a ].sharePercent );

		}

		let phaseColW = 15;

		for ( let i = 0; i < phaseKeys.length; i ++ ) {

			if ( phaseKeys[ i ].length > phaseColW ) {

				phaseColW = phaseKeys[ i ].length;

			}

		}

		const barWidth = 20;
		const resLabel = ( summary.width > 0 && summary.height > 0 )
			? `${ summary.width }x${ summary.height } @ ${ summary.fps }fps`
			: `${ summary.fps }fps`;

		const headerRow = [
			'Phase'.padEnd( phaseColW ),
			'Mean'.padStart( 9 ),
			'Median'.padStart( 9 ),
			'p95'.padStart( 9 ),
			'p99'.padStart( 9 ),
			'Max'.padStart( 9 ),
			'Share'.padStart( 7 ),
			'Distribution'
		].join( ' | ' );

		const dividerRow = [
			'-'.repeat( phaseColW ),
			'-'.repeat( 9 ),
			'-'.repeat( 9 ),
			'-'.repeat( 9 ),
			'-'.repeat( 9 ),
			'-'.repeat( 9 ),
			'-'.repeat( 7 ),
			'-'.repeat( barWidth )
		].join( '-+-' );

		const ruleWidth = Math.max( 88, dividerRow.length );
		const heavyRule = '='.repeat( ruleWidth );
		const thinRule = '-'.repeat( ruleWidth );

		const warmupExcluded = Math.min( summary.warmupFrames, summary.totalFrames );
		const bottleneckText = summary.bottleneckPhase
			? `${ summary.bottleneckPhase } (${ _fmtPct( summary.phases[ summary.bottleneckPhase ].sharePercent ) }%)`
			: 'n/a';

		const lines = [
			heavyRule,
			`Rusty3JS Render Profiler — ${ summary.name } (${ resLabel } | ${ summary.renderer })`,
			thinRule,
			`Frames: ${ summary.totalFrames } total (${ summary.steadyFrames } steady, ${ warmupExcluded } warmup) | Wall: ${ _fmtMs( summary.totalWallMs ) } ms | Steady: ${ summary.steadyFps.toFixed( 1 ) } fps (${ _fmtMs( summary.meanFrameMs ) } ms/f, p95 ${ _fmtMs( summary.p95FrameMs ) } ms)`,
			`Bottleneck: ${ bottleneckText } | Spikes (>2x median): ${ summary.spikeCount }`,
			thinRule,
			headerRow,
			dividerRow
		];

		if ( summary.steadyFrames === 0 ) {

			lines.push( 'No steady-state frames recorded.' );

		} else if ( phaseKeys.length === 0 ) {

			lines.push( 'No individual phases recorded (frame wall time only).' );

		} else {

			for ( let i = 0; i < phaseKeys.length; i ++ ) {

				const key = phaseKeys[ i ];
				const p = summary.phases[ key ];
				const filled = Math.max( 0, Math.min( barWidth, Math.round( ( p.sharePercent / 100 ) * barWidth ) ) );
				const bar = '#'.repeat( filled ) + '.'.repeat( barWidth - filled );

				lines.push( [
					key.padEnd( phaseColW ),
					`${ _fmtMs( p.meanMs ) }ms`.padStart( 9 ),
					`${ _fmtMs( p.medianMs ) }ms`.padStart( 9 ),
					`${ _fmtMs( p.p95Ms ) }ms`.padStart( 9 ),
					`${ _fmtMs( p.p99Ms ) }ms`.padStart( 9 ),
					`${ _fmtMs( p.maxMs ) }ms`.padStart( 9 ),
					`${ _fmtPct( p.sharePercent ) }%`.padStart( 7 ),
					bar
				].join( ' | ' ) );

			}

		}

		lines.push( dividerRow );
		lines.push( [
			'TOTAL (steady)'.padEnd( phaseColW ),
			`${ _fmtMs( summary.meanFrameMs ) }ms`.padStart( 9 ),
			`${ _fmtMs( summary.medianFrameMs ) }ms`.padStart( 9 ),
			`${ _fmtMs( summary.p95FrameMs ) }ms`.padStart( 9 ),
			`${ _fmtMs( summary.p99FrameMs ) }ms`.padStart( 9 ),
			`${ _fmtMs( summary.maxFrameMs ) }ms`.padStart( 9 ),
			'100.0%'.padStart( 7 ),
			'#'.repeat( barWidth )
		].join( ' | ' ) );
		lines.push( heavyRule );

		return lines.join( '\n' );

	}

	/**
	 * Generates a self-contained dark-studio interactive HTML5/SVG performance telemetry report.
	 *
	 * Includes 4 KPI cards (`Steady FPS`, `Mean ms/Frame`, `p95 ms/Frame`, `Bottleneck`),
	 * a stacked phase-share breakdown bar with legend, an interactive per-frame stacked
	 * flame-timeline SVG bar chart highlighting warmup boundaries and spikes (`> 2x median`),
	 * and a full per-phase percentile table. All dynamic strings are strictly HTML-escaped.
	 *
	 * @param {Object} [options={}] - Report rendering options.
	 * @param {string} [options.title] - Optional report title override (defaults to `this.name`).
	 * @param {string} [options.subtitle] - Optional subtitle badge text.
	 * @return {string} Complete standalone HTML5 document string.
	 */
	generateHTMLReport( options = {} ) {

		const opts = options || {};
		const title = opts.title !== undefined && opts.title !== null && String( opts.title ).trim().length > 0
			? String( opts.title ).trim()
			: this.name;
		const summary = this.getSummary();
		const phaseKeys = this._phaseNames.slice();
		const sortedPhaseKeys = phaseKeys.slice().sort( ( a, b ) => summary.phases[ b ].sharePercent - summary.phases[ a ].sharePercent );

		const phaseColorMap = {};

		for ( let i = 0; i < phaseKeys.length; i ++ ) {

			phaseColorMap[ phaseKeys[ i ] ] = _resolvePhaseColor( phaseKeys[ i ], i );

		}

		const warmupExcluded = Math.min( summary.warmupFrames, summary.totalFrames );
		const resBadge = ( summary.width > 0 && summary.height > 0 )
			? `${ summary.width }&times;${ summary.height } @ ${ _escapeHtml( summary.fps ) }fps`
			: `${ _escapeHtml( summary.fps ) }fps`;

		// Build stacked phase-share breakdown bar + legend
		const stackedSegments = [];
		const legendItems = [];

		for ( let i = 0; i < sortedPhaseKeys.length; i ++ ) {

			const name = sortedPhaseKeys[ i ];
			const p = summary.phases[ name ];
			const color = phaseColorMap[ name ];
			const widthPct = Math.max( 0, Math.min( 100, p.sharePercent ) );
			const escapedName = _escapeHtml( name );

			if ( widthPct > 0 ) {

				const segmentLabel = widthPct >= 8 ? `${ escapedName } ${ _fmtPct( p.sharePercent ) }%` : '';
				stackedSegments.push(
					`<div class="share-seg" data-phase="${ escapedName }" style="width:${ widthPct.toFixed( 3 ) }%;background:${ color }" title="${ escapedName }: ${ _fmtMs( p.meanMs ) } ms (${ _fmtPct( p.sharePercent ) }%)">${ segmentLabel }</div>`
				);

			}

			legendItems.push( [
				`<div class="legend-item" data-phase="${ escapedName }">`,
				`	<span class="swatch" style="background:${ color }"></span>`,
				`	<span class="legend-name">${ escapedName }</span>`,
				`	<span class="legend-val">${ _fmtMs( p.meanMs ) } ms &middot; ${ _fmtPct( p.sharePercent ) }%</span>`,
				'</div>'
			].join( '\n' ) );

		}

		if ( stackedSegments.length === 0 ) {

			stackedSegments.push( '<div class="share-seg share-empty" style="width:100%">No phase timing recorded</div>' );

		}

		// Build per-frame stacked SVG timeline chart
		const chartWidth = 1040;
		const chartHeight = 290;
		const padL = 58;
		const padR = 20;
		const padT = 24;
		const padB = 34;
		const plotW = chartWidth - padL - padR;
		const plotH = chartHeight - padT - padB;

		const totalFrames = this._frameIndices.length;
		let yMax = Math.max( 1, summary.spikeThresholdMs * 1.15 );

		for ( let i = 0; i < totalFrames; i ++ ) {

			if ( this._frameTotals[ i ] > yMax ) {

				yMax = this._frameTotals[ i ];

			}

		}

		yMax = yMax * 1.12;

		const yToPx = ( ms ) => padT + plotH - ( ( ms / yMax ) * plotH );
		const svgParts = [];

		// Horizontal gridlines & Y-axis ticks (5 ticks)
		for ( let t = 0; t <= 4; t ++ ) {

			const val = ( yMax * t ) / 4;
			const y = yToPx( val );
			svgParts.push( `<line x1="${ padL }" y1="${ y.toFixed( 2 ) }" x2="${ chartWidth - padR }" y2="${ y.toFixed( 2 ) }" class="grid-line" />` );
			svgParts.push( `<text x="${ padL - 8 }" y="${ ( y + 4 ).toFixed( 2 ) }" text-anchor="end" class="axis-label">${ val.toFixed( 1 ) }ms</text>` );

		}

		// Warmup shaded region + boundary line
		const slotW = totalFrames > 0 ? plotW / totalFrames : plotW;
		const barGap = slotW >= 8 ? 2 : ( slotW >= 4 ? 1 : 0 );
		const barW = Math.max( 1.2, slotW - barGap );

		if ( warmupExcluded > 0 && totalFrames > 0 ) {

			const warmupX = padL + warmupExcluded * slotW;
			svgParts.push( `<rect x="${ padL }" y="${ padT }" width="${ ( warmupExcluded * slotW ).toFixed( 2 ) }" height="${ plotH }" class="warmup-band" />` );
			svgParts.push( `<line x1="${ warmupX.toFixed( 2 ) }" y1="${ padT }" x2="${ warmupX.toFixed( 2 ) }" y2="${ padT + plotH }" class="warmup-line" />` );
			svgParts.push( `<text x="${ ( padL + 6 ).toFixed( 2 ) }" y="${ padT + 13 }" class="warmup-label">WARMUP (${ warmupExcluded })</text>` );

		}

		// Frame stacked bars + compact JS inspection payload
		const inspectorFrames = [];

		for ( let i = 0; i < totalFrames; i ++ ) {

			const frameIdx = this._frameIndices[ i ];
			const totalMs = this._frameTotals[ i ];
			const isWarmup = i < warmupExcluded;
			const isSpike = ! isWarmup && summary.spikeThresholdMs > 0 && totalMs > summary.spikeThresholdMs;
			const x = padL + i * slotW + barGap * 0.5;

			const tooltipLines = [
				`Frame #${ frameIdx }${ isWarmup ? ' [WARMUP]' : '' }${ isSpike ? ' [SPIKE >2x MEDIAN]' : '' }`,
				`Total: ${ _fmtMs( totalMs ) } ms`
			];

			const phasePayload = {};
			let accMs = 0;
			const rectGroup = [];

			for ( let p = 0; p < phaseKeys.length; p ++ ) {

				const phaseName = phaseKeys[ p ];
				const dur = this._phaseColumns[ p ][ i ];
				phasePayload[ phaseName ] = Number( dur.toFixed( 3 ) );

				if ( dur > 0 ) {

					tooltipLines.push( `${ phaseName }: ${ _fmtMs( dur ) } ms` );
					const yBottom = yToPx( accMs );
					const yTop = yToPx( accMs + dur );
					const segH = Math.max( 0.8, yBottom - yTop );
					const color = phaseColorMap[ phaseName ];
					rectGroup.push(
						`<rect x="${ x.toFixed( 2 ) }" y="${ yTop.toFixed( 2 ) }" width="${ barW.toFixed( 2 ) }" height="${ segH.toFixed( 2 ) }" fill="${ color }" class="phase-rect" data-phase="${ _escapeHtml( phaseName ) }" />`
					);
					accMs += dur;

				}

			}

			// Render untracked residual or total bar if totalMs > accMs
			if ( totalMs > accMs + 0.001 ) {

				const yBottom = yToPx( accMs );
				const yTop = yToPx( totalMs );
				const segH = Math.max( 0.8, yBottom - yTop );
				rectGroup.push(
					`<rect x="${ x.toFixed( 2 ) }" y="${ yTop.toFixed( 2 ) }" width="${ barW.toFixed( 2 ) }" height="${ segH.toFixed( 2 ) }" fill="#475569" class="phase-rect" data-phase="__other__" />`
				);

			}

			if ( isSpike ) {

				const spikeTop = yToPx( totalMs );
				const spikeH = Math.max( 2, ( padT + plotH ) - spikeTop );
				rectGroup.push(
					`<rect x="${ ( x - 0.8 ).toFixed( 2 ) }" y="${ spikeTop.toFixed( 2 ) }" width="${ ( barW + 1.6 ).toFixed( 2 ) }" height="${ spikeH.toFixed( 2 ) }" class="spike-outline" />`
				);
				rectGroup.push(
					`<circle cx="${ ( x + barW * 0.5 ).toFixed( 2 ) }" cy="${ Math.max( padT + 4, spikeTop - 5 ).toFixed( 2 ) }" r="3.2" class="spike-dot" />`
				);

			}

			const barClasses = [ 'frame-bar' ];
			if ( isWarmup ) barClasses.push( 'warmup' );
			if ( isSpike ) barClasses.push( 'spike' );

			svgParts.push(
				`<g class="${ barClasses.join( ' ' ) }" data-idx="${ i }" data-frame="${ frameIdx }" data-spike="${ isSpike ? 'true' : 'false' }">${ rectGroup.join( '' ) }<title>${ _escapeHtml( tooltipLines.join( '\n' ) ) }</title></g>`
			);

			inspectorFrames.push( {
				frame: frameIdx,
				totalMs: Number( totalMs.toFixed( 3 ) ),
				warmup: isWarmup,
				spike: isSpike,
				phases: phasePayload
			} );

		}

		// Median & 2x Median Spike reference lines
		if ( summary.medianFrameMs > 0 ) {

			const medY = yToPx( summary.medianFrameMs );
			svgParts.push( `<line x1="${ padL }" y1="${ medY.toFixed( 2 ) }" x2="${ chartWidth - padR }" y2="${ medY.toFixed( 2 ) }" class="median-line" />` );
			svgParts.push( `<text x="${ chartWidth - padR - 4 }" y="${ ( medY - 5 ).toFixed( 2 ) }" text-anchor="end" class="median-label">Median ${ _fmtMs( summary.medianFrameMs ) }ms</text>` );

		}

		if ( summary.spikeThresholdMs > 0 ) {

			const spikeY = yToPx( summary.spikeThresholdMs );
			svgParts.push( `<line x1="${ padL }" y1="${ spikeY.toFixed( 2 ) }" x2="${ chartWidth - padR }" y2="${ spikeY.toFixed( 2 ) }" class="spike-line" />` );
			svgParts.push( `<text x="${ chartWidth - padR - 4 }" y="${ ( spikeY - 5 ).toFixed( 2 ) }" text-anchor="end" class="spike-label">Spike 2x (${ _fmtMs( summary.spikeThresholdMs ) }ms)</text>` );

		}

		// X-axis labels
		if ( totalFrames > 0 ) {

			const xTicks = Math.min( 8, totalFrames );

			for ( let t = 0; t < xTicks; t ++ ) {

				const idx = xTicks === 1 ? 0 : Math.round( ( t * ( totalFrames - 1 ) ) / ( xTicks - 1 ) );
				const x = padL + ( idx + 0.5 ) * slotW;
				svgParts.push( `<text x="${ x.toFixed( 2 ) }" y="${ chartHeight - 10 }" text-anchor="middle" class="axis-label">F${ this._frameIndices[ idx ] }</text>` );

			}

		} else {

			svgParts.push( `<text x="${ ( padL + plotW * 0.5 ).toFixed( 2 ) }" y="${ ( padT + plotH * 0.5 ).toFixed( 2 ) }" text-anchor="middle" class="axis-label">No frames recorded</text>` );

		}

		// Build full percentile table rows
		const tableRows = [];

		for ( let i = 0; i < sortedPhaseKeys.length; i ++ ) {

			const name = sortedPhaseKeys[ i ];
			const p = summary.phases[ name ];
			const color = phaseColorMap[ name ];
			const isBottleneck = name === summary.bottleneckPhase;
			const escapedName = _escapeHtml( name );

			tableRows.push( [
				`<tr class="${ isBottleneck ? 'row-bottleneck' : '' }" data-phase="${ escapedName }">`,
				`	<td><span class="swatch" style="background:${ color }"></span><strong>${ escapedName }</strong>${ isBottleneck ? ' <span class="pill-bottleneck">BOTTLENECK</span>' : '' }</td>`,
				`	<td class="num">${ _fmtMs( p.meanMs ) }</td>`,
				`	<td class="num">${ _fmtMs( p.medianMs ) }</td>`,
				`	<td class="num">${ _fmtMs( p.p95Ms ) }</td>`,
				`	<td class="num">${ _fmtMs( p.p99Ms ) }</td>`,
				`	<td class="num">${ _fmtMs( p.maxMs ) }</td>`,
				`	<td class="num">${ _fmtMs( p.stdDevMs ) }</td>`,
				`	<td class="num share-cell"><span>${ _fmtPct( p.sharePercent ) }%</span><div class="mini-bar"><div style="width:${ Math.max( 0, Math.min( 100, p.sharePercent ) ).toFixed( 1 ) }%;background:${ color }"></div></div></td>`,
				'</tr>'
			].join( '\n' ) );

		}

		if ( tableRows.length === 0 ) {

			tableRows.push( '<tr><td colspan="8" class="empty-cell">No phase timings recorded.</td></tr>' );

		}

		const bottleneckLabel = summary.bottleneckPhase ? _escapeHtml( summary.bottleneckPhase ) : 'None';
		const bottleneckShareLabel = summary.bottleneckPhase
			? `${ _fmtPct( summary.phases[ summary.bottleneckPhase ].sharePercent ) }% of steady frame time`
			: 'No active phases';

		const subtitleHtml = opts.subtitle
			? `<span class="meta-pill">${ _escapeHtml( opts.subtitle ) }</span>`
			: '';

		const inspectorPayloadJson = _escapeInlineJson( inspectorFrames );

		return [
			'<!DOCTYPE html>',
			'<html lang="en">',
			'<head>',
			'<meta charset="utf-8">',
			'<meta name="viewport" content="width=device-width, initial-scale=1">',
			`<title>${ _escapeHtml( title ) } &mdash; Rusty3JS Render Telemetry</title>`,
			'<style>',
			':root {',
			'	--bg: #090b10;',
			'	--surface: #121621;',
			'	--surface-2: #192030;',
			'	--border: #253046;',
			'	--text: #edf2f8;',
			'	--muted: #93a3bc;',
			'	--accent: #f5b942;',
			'	--cyan: #38bdf8;',
			'	--danger: #ff5c6c;',
			'	--ok: #10b981;',
			'}',
			'* { box-sizing: border-box; }',
			'html, body { margin: 0; padding: 0; background: var(--bg); color: var(--text); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; line-height: 1.45; }',
			'.wrap { max-width: 1120px; margin: 0 auto; padding: 28px 20px 48px; }',
			'.header { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 12px; padding-bottom: 18px; border-bottom: 1px solid var(--border); margin-bottom: 22px; }',
			'.brand { font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--accent); font-weight: 700; margin-bottom: 4px; }',
			'h1 { margin: 0; font-size: 24px; font-weight: 700; letter-spacing: -0.01em; }',
			'.meta-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }',
			'.meta-pill { font-size: 12px; color: var(--muted); background: var(--surface); border: 1px solid var(--border); border-radius: 999px; padding: 4px 11px; font-variant-numeric: tabular-nums; }',
			'.kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 14px; margin-bottom: 22px; }',
			'.kpi-card { background: linear-gradient(180deg, var(--surface-2) 0%, var(--surface) 100%); border: 1px solid var(--border); border-radius: 12px; padding: 16px 18px; }',
			'.kpi-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); font-weight: 600; }',
			'.kpi-value { font-size: 28px; font-weight: 700; margin: 6px 0 4px; font-variant-numeric: tabular-nums; color: var(--text); }',
			'.kpi-card.kpi-fps .kpi-value { color: var(--ok); }',
			'.kpi-card.kpi-bottleneck .kpi-value { color: var(--accent); font-size: 22px; word-break: break-word; }',
			'.kpi-sub { font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }',
			'.panel { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 18px 20px; margin-bottom: 20px; }',
			'.panel-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 14px; }',
			'.panel-title { margin: 0; font-size: 14px; text-transform: uppercase; letter-spacing: 0.06em; color: #cbd5e1; }',
			'.panel-note { font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }',
			'.share-bar { display: flex; width: 100%; height: 28px; border-radius: 8px; overflow: hidden; background: #0d111a; border: 1px solid var(--border); }',
			'.share-seg { height: 100%; display: flex; align-items: center; justify-content: center; font-size: 11px; font-weight: 700; color: #090b10; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; padding: 0 6px; transition: opacity 0.15s ease; }',
			'.share-seg.share-empty { color: var(--muted); background: var(--surface-2); font-weight: 500; }',
			'.legend { display: flex; flex-wrap: wrap; gap: 10px 18px; margin-top: 12px; }',
			'.legend-item { display: inline-flex; align-items: center; gap: 7px; font-size: 12px; color: var(--text); cursor: pointer; padding: 3px 6px; border-radius: 6px; }',
			'.legend-item:hover { background: rgba(255, 255, 255, 0.06); }',
			'.legend-val { color: var(--muted); font-variant-numeric: tabular-nums; }',
			'.swatch { display: inline-block; width: 10px; height: 10px; border-radius: 3px; vertical-align: middle; margin-right: 6px; flex-shrink: 0; }',
			'.chart-wrap { width: 100%; overflow-x: auto; }',
			'svg.timeline-svg { width: 100%; height: auto; display: block; }',
			'.grid-line { stroke: #222c40; stroke-width: 1; }',
			'.axis-label { fill: #8b9bb4; font-size: 11px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }',
			'.warmup-band { fill: rgba(148, 163, 184, 0.08); }',
			'.warmup-line { stroke: #64748b; stroke-width: 1.5; stroke-dasharray: 4 4; }',
			'.warmup-label { fill: #94a3b8; font-size: 10px; font-weight: 700; letter-spacing: 0.06em; }',
			'.median-line { stroke: #38bdf8; stroke-width: 1.4; stroke-dasharray: 5 4; }',
			'.median-label { fill: #38bdf8; font-size: 10.5px; font-weight: 600; }',
			'.spike-line { stroke: #ff5c6c; stroke-width: 1.4; stroke-dasharray: 4 3; }',
			'.spike-label { fill: #ff5c6c; font-size: 10.5px; font-weight: 700; }',
			'.frame-bar { cursor: pointer; }',
			'.frame-bar.warmup { opacity: 0.45; }',
			'.frame-bar:hover { filter: brightness(1.18); }',
			'.spike-outline { fill: none; stroke: #ff5c6c; stroke-width: 1.6; }',
			'.spike-dot { fill: #ff5c6c; }',
			'.inspector { margin-top: 10px; padding: 9px 12px; border-radius: 8px; background: var(--surface-2); border: 1px solid var(--border); font-size: 12px; color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; min-height: 36px; }',
			'table.telemetry-table { width: 100%; border-collapse: collapse; font-size: 13px; font-variant-numeric: tabular-nums; }',
			'table.telemetry-table th, table.telemetry-table td { padding: 9px 10px; border-bottom: 1px solid var(--border); text-align: left; }',
			'table.telemetry-table th { font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); font-weight: 600; }',
			'table.telemetry-table th.num, table.telemetry-table td.num { text-align: right; }',
			'table.telemetry-table tr.row-bottleneck { background: rgba(245, 185, 66, 0.07); }',
			'table.telemetry-table tfoot td { font-weight: 700; border-top: 2px solid var(--border); border-bottom: none; background: rgba(255, 255, 255, 0.02); }',
			'.pill-bottleneck { display: inline-block; margin-left: 6px; padding: 1px 6px; font-size: 10px; font-weight: 700; letter-spacing: 0.05em; border-radius: 4px; background: rgba(245, 185, 66, 0.18); color: var(--accent); border: 1px solid rgba(245, 185, 66, 0.4); }',
			'.share-cell { min-width: 118px; }',
			'.mini-bar { width: 100%; height: 5px; background: #0d111a; border-radius: 999px; overflow: hidden; margin-top: 4px; }',
			'.mini-bar > div { height: 100%; border-radius: 999px; }',
			'.empty-cell { text-align: center; color: var(--muted); padding: 18px; }',
			'.dimmed { opacity: 0.22; }',
			'</style>',
			'</head>',
			'<body>',
			'<main class="wrap">',
			'	<header class="header">',
			'		<div>',
			'			<div class="brand">Rusty3JS Studio Telemetry</div>',
			`			<h1>${ _escapeHtml( title ) }</h1>`,
			'		</div>',
			'		<div class="meta-row">',
			`			<span class="meta-pill">${ resBadge }</span>`,
			`			<span class="meta-pill">${ _escapeHtml( summary.renderer ) }</span>`,
			`			<span class="meta-pill">${ summary.totalFrames } frames (${ summary.steadyFrames } steady, ${ warmupExcluded } warmup)</span>`,
			`			<span class="meta-pill">Wall ${ _fmtMs( summary.totalWallMs ) } ms</span>`,
			subtitleHtml ? `			${ subtitleHtml }` : '',
			'		</div>',
			'	</header>',
			'',
			'	<section class="kpi-grid" aria-label="Key Performance Indicators">',
			'		<article class="kpi-card kpi-fps">',
			'			<div class="kpi-label">Steady FPS</div>',
			`			<div class="kpi-value">${ summary.steadyFps.toFixed( 1 ) } fps</div>`,
			`			<div class="kpi-sub">Target ${ _escapeHtml( summary.fps ) } fps &middot; ${ summary.steadyFrames } steady frames</div>`,
			'		</article>',
			'		<article class="kpi-card">',
			'			<div class="kpi-label">Mean ms/Frame</div>',
			`			<div class="kpi-value">${ _fmtMs( summary.meanFrameMs ) } ms</div>`,
			`			<div class="kpi-sub">Median ${ _fmtMs( summary.medianFrameMs ) } ms &middot; &sigma; ${ _fmtMs( summary.stdDevFrameMs ) } ms</div>`,
			'		</article>',
			'		<article class="kpi-card">',
			'			<div class="kpi-label">p95 ms/Frame</div>',
			`			<div class="kpi-value">${ _fmtMs( summary.p95FrameMs ) } ms</div>`,
			`			<div class="kpi-sub">p99 ${ _fmtMs( summary.p99FrameMs ) } ms &middot; Max ${ _fmtMs( summary.maxFrameMs ) } ms</div>`,
			'		</article>',
			'		<article class="kpi-card kpi-bottleneck">',
			'			<div class="kpi-label">Bottleneck</div>',
			`			<div class="kpi-value">${ bottleneckLabel }</div>`,
			`			<div class="kpi-sub">${ bottleneckShareLabel }</div>`,
			'		</article>',
			'	</section>',
			'',
			'	<section class="panel">',
			'		<div class="panel-head">',
			'			<h2 class="panel-title">Phase Share Breakdown (Steady State)</h2>',
			'			<span class="panel-note">Click any phase in legend to isolate</span>',
			'		</div>',
			`		<div class="share-bar">${ stackedSegments.join( '' ) }</div>`,
			`		<div class="legend">${ legendItems.join( '\n' ) }</div>`,
			'	</section>',
			'',
			'	<section class="panel">',
			'		<div class="panel-head">',
			'			<h2 class="panel-title">Per-Frame Flame Timeline</h2>',
			`			<span class="panel-note">Spikes (&gt; 2&times; median ${ _fmtMs( summary.spikeThresholdMs ) } ms): <strong>${ summary.spikeCount }</strong></span>`,
			'		</div>',
			'		<div class="chart-wrap">',
			`			<svg class="timeline-svg" viewBox="0 0 ${ chartWidth } ${ chartHeight }" role="img" aria-label="Per-frame phase duration timeline">`,
			`				${ svgParts.join( '\n\t\t\t\t' ) }`,
			'			</svg>',
			'		</div>',
			'		<div class="inspector" id="frameInspector">Hover any frame bar to inspect exact phase durations.</div>',
			'	</section>',
			'',
			'	<section class="panel">',
			'		<div class="panel-head">',
			'			<h2 class="panel-title">Phase Percentile Breakdown (ms)</h2>',
			`			<span class="panel-note">Steady frames: ${ summary.steadyFrames }</span>`,
			'		</div>',
			'		<table class="telemetry-table">',
			'			<thead>',
			'				<tr>',
			'					<th>Phase</th>',
			'					<th class="num">Mean</th>',
			'					<th class="num">Median</th>',
			'					<th class="num">p95</th>',
			'					<th class="num">p99</th>',
			'					<th class="num">Max</th>',
			'					<th class="num">StdDev</th>',
			'					<th class="num">Share</th>',
			'				</tr>',
			'			</thead>',
			'			<tbody>',
			`				${ tableRows.join( '\n' ) }`,
			'			</tbody>',
			'			<tfoot>',
			'				<tr>',
			'					<td>TOTAL FRAME (Steady)</td>',
			`					<td class="num">${ _fmtMs( summary.meanFrameMs ) }</td>`,
			`					<td class="num">${ _fmtMs( summary.medianFrameMs ) }</td>`,
			`					<td class="num">${ _fmtMs( summary.p95FrameMs ) }</td>`,
			`					<td class="num">${ _fmtMs( summary.p99FrameMs ) }</td>`,
			`					<td class="num">${ _fmtMs( summary.maxFrameMs ) }</td>`,
			`					<td class="num">${ _fmtMs( summary.stdDevFrameMs ) }</td>`,
			'					<td class="num">100.0%</td>',
			'				</tr>',
			'			</tfoot>',
			'		</table>',
			'	</section>',
			'</main>',
			'<script>',
			'(function() {',
			`	const frames = ${ inspectorPayloadJson };`,
			'	const inspector = document.getElementById( "frameInspector" );',
			'	const bars = document.querySelectorAll( ".frame-bar" );',
			'	for ( let i = 0; i < bars.length; i ++ ) {',
			'		bars[ i ].addEventListener( "mouseenter", function () {',
			'			const idx = Number( this.getAttribute( "data-idx" ) );',
			'			const f = frames[ idx ];',
			'			if ( ! f || ! inspector ) return;',
			'			const tags = [];',
			'			if ( f.warmup ) tags.push( "WARMUP" );',
			'			if ( f.spike ) tags.push( "SPIKE >2x MEDIAN" );',
			'			const parts = Object.keys( f.phases ).map( function ( k ) { return k + "=" + f.phases[ k ].toFixed( 2 ) + "ms"; } );',
			'			inspector.textContent = "Frame #" + f.frame + ( tags.length ? " [" + tags.join( ", " ) + "]" : "" ) + " | Total " + f.totalMs.toFixed( 2 ) + "ms" + ( parts.length ? " | " + parts.join( "  " ) : "" );',
			'		} );',
			'	}',
			'	let activePhase = null;',
			'	const legendItems = document.querySelectorAll( ".legend-item" );',
			'	const phaseRects = document.querySelectorAll( ".phase-rect, .share-seg[data-phase]" );',
			'	for ( let i = 0; i < legendItems.length; i ++ ) {',
			'		legendItems[ i ].addEventListener( "click", function () {',
			'			const target = this.getAttribute( "data-phase" );',
			'			activePhase = activePhase === target ? null : target;',
			'			for ( let r = 0; r < phaseRects.length; r ++ ) {',
			'				const el = phaseRects[ r ];',
			'				const match = ! activePhase || el.getAttribute( "data-phase" ) === activePhase;',
			'				el.classList.toggle( "dimmed", ! match );',
			'			}',
			'		} );',
			'	}',
			'})();',
			'</script>',
			'</body>',
			'</html>'
		].join( '\n' );

	}

}

export { RenderProfiler, computePercentiles };
