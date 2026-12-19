/**
 * Pure JavaScript offline render farm chunk scheduler, LPT worker bin-packer,
 * analytical render budget estimator, shard completion report aggregator, and
 * terminal summary table formatter for Rusty3JS multi-shot film pipelines.
 *
 * Contains zero Node-only imports so it runs identically in Node.js CLI render
 * orchestrators and browser-based studio farm dashboards.
 *
 * @module RenderFarmScheduler
 */

import { validateShotManifest, createShotManifestPlan } from './ShotManifest.js';

const DEFAULT_MAX_CHUNK_FRAMES = 300;
const DEFAULT_MAX_SAMPLES_PER_SHARD = 300;
const REFERENCE_720P_PIXELS = 1280 * 720;

const VALID_STRATEGIES = /*@__PURE__*/ Object.freeze( [ 'FIXED_SIZE', 'EVEN_WORKERS' ] );
const VALID_GI_PRESETS = /*@__PURE__*/ Object.freeze( [ 'none', 'preview', 'studio', 'ultra' ] );
const COMPLETED_STATUSES = /*@__PURE__*/ Object.freeze( new Set( [
	'completed',
	'complete',
	'ok',
	'success',
	'succeeded',
	'done'
] ) );

/**
 * Frozen hardware throughput benchmark baselines calibrated from real Rusty3JS
 * WebGPU and WebCodecs offline capture measurements across laptop integrated GPUs,
 * mid-range desktop GPUs, and workstation studio render nodes.
 *
 * @constant
 * @type {Object<string, {
 *   id: string,
 *   label: string,
 *   base720pFps: number,
 *   giStudioMultiplier: number,
 *   mrqSampleSlopeMs: number,
 *   webcodecsOverheadMs: number
 * }>}
 */
const HARDWARE_PROFILES = /*@__PURE__*/ Object.freeze( {

	INTEL_UHD_LAPTOP: /*@__PURE__*/ Object.freeze( {
		id: 'INTEL_UHD_LAPTOP',
		label: 'Intel UHD Laptop (Core i5-12450H WebGPU)',
		base720pFps: 83.2,
		giStudioMultiplier: 3.4,
		mrqSampleSlopeMs: 9.5,
		webcodecsOverheadMs: 2.2
	} ),

	DESKTOP_MID_GPU: /*@__PURE__*/ Object.freeze( {
		id: 'DESKTOP_MID_GPU',
		label: 'Desktop Mid-Range GPU (RTX 3060 / RX 6700 XT)',
		base720pFps: 210,
		giStudioMultiplier: 2.3,
		mrqSampleSlopeMs: 3.2,
		webcodecsOverheadMs: 1.1
	} ),

	WORKSTATION_RTX: /*@__PURE__*/ Object.freeze( {
		id: 'WORKSTATION_RTX',
		label: 'Workstation High-End GPU (RTX 4090 / Studio Node)',
		base720pFps: 420,
		giStudioMultiplier: 1.75,
		mrqSampleSlopeMs: 1.4,
		webcodecsOverheadMs: 0.7
	} )

} );

/**
 * Returns `true` if `value` is a non-null, non-array plain object.
 *
 * @private
 * @param {any} value - Value to inspect.
 * @return {boolean} Whether `value` is a plain object.
 */
function _isPlainObject( value ) {

	return value !== null && typeof value === 'object' && ! Array.isArray( value );

}

/**
 * Escapes a file path for FFmpeg's `concat` demuxer `file '...'` directive.
 *
 * @private
 * @param {string} filePath - Raw shard file path or filename.
 * @return {string} POSIX-slashed, single-quote-escaped path.
 */
function _escapeFfmpegConcatPath( filePath ) {

	return String( filePath ).replace( /\\/g, '/' ).replace( /'/g, '\'\\\'\'' );

}

/**
 * Formats a duration in seconds into a concise human-readable studio timestamp string.
 *
 * @private
 * @param {number} seconds - Non-negative duration in seconds.
 * @return {string} Formatted duration string.
 */
function _formatDuration( seconds ) {

	if ( ! Number.isFinite( seconds ) || seconds < 0 ) return '0.0s';

	if ( seconds < 60 ) {

		return `${ seconds.toFixed( 1 ) }s`;

	}

	if ( seconds < 3600 ) {

		const mins = Math.floor( seconds / 60 );
		const rem = seconds - mins * 60;
		return `${ mins }m ${ rem.toFixed( 1 ) }s`;

	}

	const hrs = Math.floor( seconds / 3600 );
	const mins = Math.floor( ( seconds - hrs * 3600 ) / 60 );
	const rem = Math.round( seconds - hrs * 3600 - mins * 60 );
	return `${ hrs }h ${ String( mins ).padStart( 2, '0' ) }m ${ String( rem ).padStart( 2, '0' ) }s`;

}

/**
 * Formats a megabyte size cleanly as `MB` or `GB`.
 *
 * @private
 * @param {number} mb - Size in megabytes.
 * @return {string} Formatted size string.
 */
function _formatSizeMB( mb ) {

	if ( ! Number.isFinite( mb ) || mb < 0 ) return '0.00 MB';

	if ( mb >= 1024 ) {

		return `${ ( mb / 1024 ).toFixed( 2 ) } GB`;

	}

	return `${ mb.toFixed( 2 ) } MB`;

}

/**
 * Pads a string to `width` characters, left- or right-aligned.
 *
 * @private
 * @param {any} value - Cell value.
 * @param {number} width - Target column width.
 * @param {boolean} [alignRight=false] - Right-align when `true`.
 * @return {string} Padded string.
 */
function _padCell( value, width, alignRight = false ) {

	const text = String( value );
	return alignRight ? text.padStart( width, ' ' ) : text.padEnd( width, ' ' );

}

/**
 * Resolves a hardware profile identifier or custom profile object into a validated,
 * frozen profile structure.
 *
 * @private
 * @param {(string|Object|undefined)} profileInput - Key in {@link HARDWARE_PROFILES} or custom profile object.
 * @return {{
 *   id: string,
 *   label: string,
 *   base720pFps: number,
 *   giStudioMultiplier: number,
 *   mrqSampleSlopeMs: number,
 *   webcodecsOverheadMs: number
 * }} Validated hardware profile.
 */
function _resolveHardwareProfile( profileInput ) {

	if ( profileInput === undefined || profileInput === null ) {

		return HARDWARE_PROFILES.DESKTOP_MID_GPU;

	}

	if ( typeof profileInput === 'string' ) {

		const key = profileInput.trim().toUpperCase();

		if ( Object.prototype.hasOwnProperty.call( HARDWARE_PROFILES, key ) ) {

			return HARDWARE_PROFILES[ key ];

		}

		throw new RangeError( `RenderFarmScheduler: Unknown hardwareProfile "${ profileInput }". Expected one of: ${ Object.keys( HARDWARE_PROFILES ).join( ', ' ) }.` );

	}

	if ( _isPlainObject( profileInput ) ) {

		const {
			id = 'CUSTOM_PROFILE',
			label = 'Custom Hardware Profile',
			base720pFps,
			giStudioMultiplier,
			mrqSampleSlopeMs,
			webcodecsOverheadMs
		} = profileInput;

		if ( typeof base720pFps !== 'number' || ! Number.isFinite( base720pFps ) || base720pFps <= 0 ) {

			throw new RangeError( 'RenderFarmScheduler: Custom hardwareProfile.base720pFps must be a positive finite number.' );

		}

		if ( typeof giStudioMultiplier !== 'number' || ! Number.isFinite( giStudioMultiplier ) || giStudioMultiplier < 1 ) {

			throw new RangeError( 'RenderFarmScheduler: Custom hardwareProfile.giStudioMultiplier must be a finite number >= 1.' );

		}

		if ( typeof mrqSampleSlopeMs !== 'number' || ! Number.isFinite( mrqSampleSlopeMs ) || mrqSampleSlopeMs < 0 ) {

			throw new RangeError( 'RenderFarmScheduler: Custom hardwareProfile.mrqSampleSlopeMs must be a non-negative finite number.' );

		}

		if ( typeof webcodecsOverheadMs !== 'number' || ! Number.isFinite( webcodecsOverheadMs ) || webcodecsOverheadMs < 0 ) {

			throw new RangeError( 'RenderFarmScheduler: Custom hardwareProfile.webcodecsOverheadMs must be a non-negative finite number.' );

		}

		return Object.freeze( {
			id: String( id ),
			label: String( label ),
			base720pFps,
			giStudioMultiplier,
			mrqSampleSlopeMs,
			webcodecsOverheadMs
		} );

	}

	throw new TypeError( 'RenderFarmScheduler: hardwareProfile must be a profile key string or configuration object.' );

}

/**
 * Computes the GI render-cost multiplier for a given GI preset and hardware profile,
 * guaranteeing strict monotonicity `ultra > studio > preview > none`.
 *
 * @private
 * @param {string} giPreset - Normalized GI preset (`'none' | 'preview' | 'studio' | 'ultra'`).
 * @param {Object} profile - Validated hardware profile.
 * @return {number} Multiplicative cost factor (`>= 1`).
 */
function _computeGiMultiplier( giPreset, profile ) {

	const delta = Math.max( 0.25, profile.giStudioMultiplier - 1.0 );

	if ( giPreset === 'none' ) return 1.0;
	if ( giPreset === 'preview' ) return 1.0 + delta * 0.40;
	if ( giPreset === 'studio' ) return 1.0 + delta;
	if ( giPreset === 'ultra' ) return 1.0 + delta * 1.65;

	return 1.0;

}

/**
 * Splits an inclusive frame range `[ startFrame, endFrame ]` into contiguous,
 * non-overlapping chunks with optional pre-roll warmup frame ranges clamped at `0`.
 *
 * Supports two deterministic chunking strategies:
 * - `'FIXED_SIZE'` (default): partitions by `maxChunkFrames` (default `300`).
 * - `'EVEN_WORKERS'`: balances frames as evenly as possible across `workerCount`
 *   (or more chunks if an explicit `maxChunkFrames` cap requires additional splits).
 *
 * @param {number} startFrame - Inclusive start frame index (non-negative integer).
 * @param {number} endFrame - Inclusive end frame index (integer `>= startFrame`).
 * @param {Object} [options={}] - Chunking options.
 * @param {number} [options.maxChunkFrames=300] - Maximum frames per chunk (positive integer or `Infinity`).
 * @param {number} [options.workerCount=1] - Target worker count for `'EVEN_WORKERS'` mode (positive integer).
 * @param {('FIXED_SIZE'|'EVEN_WORKERS')} [options.strategy] - Partitioning strategy (defaults to `'EVEN_WORKERS'` when only `workerCount` is supplied, otherwise `'FIXED_SIZE'`).
 * @param {number} [options.warmUpFrames=0] - Number of pre-roll frames prior to `from` (clamped at frame `0`).
 * @return {Array<{
 *   chunkIndex: number,
 *   from: number,
 *   to: number,
 *   frameCount: number,
 *   warmUpFrames: number,
 *   warmUpStartFrame: number
 * }>} Ordered, contiguous chunk descriptors covering `[ startFrame, endFrame ]`.
 */
function splitRangeIntoChunks( startFrame, endFrame, options = {} ) {

	if ( ! Number.isInteger( startFrame ) || startFrame < 0 ) {

		throw new RangeError( `RenderFarmScheduler.splitRangeIntoChunks: startFrame must be a non-negative integer (received ${ startFrame }).` );

	}

	if ( ! Number.isInteger( endFrame ) || endFrame < startFrame ) {

		throw new RangeError( `RenderFarmScheduler.splitRangeIntoChunks: endFrame must be an integer >= startFrame (received ${ endFrame } < ${ startFrame }).` );

	}

	if ( options !== null && typeof options !== 'object' ) {

		throw new TypeError( 'RenderFarmScheduler.splitRangeIntoChunks: options must be an object.' );

	}

	const opts = options || {};
	const hasExplicitMaxChunkFrames = opts.maxChunkFrames !== undefined;
	const maxChunkFrames = hasExplicitMaxChunkFrames ? opts.maxChunkFrames : DEFAULT_MAX_CHUNK_FRAMES;

	if ( maxChunkFrames !== Infinity && ( ! Number.isInteger( maxChunkFrames ) || maxChunkFrames < 1 ) ) {

		throw new RangeError( `RenderFarmScheduler.splitRangeIntoChunks: maxChunkFrames must be a positive integer or Infinity (received ${ maxChunkFrames }).` );

	}

	const hasExplicitWorkerCount = opts.workerCount !== undefined;
	const workerCount = hasExplicitWorkerCount ? opts.workerCount : 1;

	if ( ! Number.isInteger( workerCount ) || workerCount < 1 ) {

		throw new RangeError( `RenderFarmScheduler.splitRangeIntoChunks: workerCount must be a positive integer (received ${ workerCount }).` );

	}

	const warmUpFrames = opts.warmUpFrames !== undefined ? opts.warmUpFrames : 0;

	if ( ! Number.isInteger( warmUpFrames ) || warmUpFrames < 0 ) {

		throw new RangeError( `RenderFarmScheduler.splitRangeIntoChunks: warmUpFrames must be a non-negative integer (received ${ warmUpFrames }).` );

	}

	let strategy;

	if ( opts.strategy !== undefined && opts.strategy !== null ) {

		if ( typeof opts.strategy !== 'string' ) {

			throw new TypeError( 'RenderFarmScheduler.splitRangeIntoChunks: strategy must be "FIXED_SIZE" or "EVEN_WORKERS".' );

		}

		strategy = opts.strategy.trim().toUpperCase();

		if ( VALID_STRATEGIES.indexOf( strategy ) === - 1 ) {

			throw new RangeError( `RenderFarmScheduler.splitRangeIntoChunks: Unknown strategy "${ opts.strategy }". Expected "FIXED_SIZE" or "EVEN_WORKERS".` );

		}

	} else if ( hasExplicitWorkerCount && ! hasExplicitMaxChunkFrames ) {

		strategy = 'EVEN_WORKERS';

	} else {

		strategy = 'FIXED_SIZE';

	}

	const totalFrames = endFrame - startFrame + 1;
	const chunks = [];

	if ( strategy === 'EVEN_WORKERS' ) {

		const minChunksByMax = ( hasExplicitMaxChunkFrames && maxChunkFrames !== Infinity )
			? Math.ceil( totalFrames / maxChunkFrames )
			: 1;
		const numChunks = Math.min( totalFrames, Math.max( workerCount, minChunksByMax ) );
		const baseSize = Math.floor( totalFrames / numChunks );
		const remainder = totalFrames % numChunks;
		let cursor = startFrame;

		for ( let i = 0; i < numChunks; i ++ ) {

			const frameCount = baseSize + ( i < remainder ? 1 : 0 );
			const from = cursor;
			const to = cursor + frameCount - 1;
			const warmUpStartFrame = Math.max( 0, from - warmUpFrames );

			chunks.push( {
				chunkIndex: i,
				from,
				to,
				frameCount,
				warmUpFrames: from - warmUpStartFrame,
				warmUpStartFrame
			} );

			cursor = to + 1;

		}

		return chunks;

	}

	let cursor = startFrame;
	let chunkIndex = 0;

	while ( cursor <= endFrame ) {

		const from = cursor;
		const to = maxChunkFrames === Infinity
			? endFrame
			: Math.min( endFrame, cursor + maxChunkFrames - 1 );
		const frameCount = to - from + 1;
		const warmUpStartFrame = Math.max( 0, from - warmUpFrames );

		chunks.push( {
			chunkIndex,
			from,
			to,
			frameCount,
			warmUpFrames: from - warmUpStartFrame,
			warmUpStartFrame
		} );

		chunkIndex ++;
		cursor = to + 1;

	}

	return chunks;

}

/**
 * Validates a multi-shot film manifest via {@link validateShotManifest}, builds the shot
 * timeline via {@link createShotManifestPlan}, partitions every shot into sample-budgeted
 * render shards, and assigns shards across `workerCount` workers using Longest-Processing-Time-First
 * (LPT) greedy bin packing to minimize parallel makespan.
 *
 * High-sample MRQ shots (e.g. `16x` or `32x`) automatically partition into finer frame
 * ranges than `1x` preview shots so every worker receives balanced render workloads.
 *
 * @param {Object} manifest - Raw or normalized `ShotManifest` JSON object.
 * @param {Object} [options={}] - Farm sharding and scheduling options.
 * @param {number} [options.maxChunkFrames=300] - Hard upper bound on frames per shard (positive integer or `Infinity`).
 * @param {number} [options.maxSamplesPerShard] - Maximum weighted sub-samples (`frames * temporalSamples * spatialSamples`) per shard (positive finite number or `Infinity`). Auto-derived from `maxChunkFrames`, `totalWeightedSamples`, and `workerCount` when omitted.
 * @param {number} [options.workerCount=1] - Number of parallel farm workers (positive integer).
 * @param {boolean} [options.preserveShotBoundaries=true] - Keep every shard strictly inside a single shot when `true`; allow cross-shot packing when `false`.
 * @param {number} [options.warmUpFrames=0] - Pre-roll warmup frames before each non-initial shard (clamped at shot start when `preserveShotBoundaries` is `true`, otherwise `0`).
 * @return {{
 *   manifestName: string,
 *   totalFrames: number,
 *   totalWeightedSamples: number,
 *   workerCount: number,
 *   shardCount: number,
 *   shards: Array<Object>,
 *   workerBuckets: Array<{
 *     workerIndex: number,
 *     shardCount: number,
 *     totalFrames: number,
 *     totalWeightedSamples: number,
 *     totalWarmUpFrames: number,
 *     shards: Array<Object>
 *   }>,
 *   estimatedMakespanBalance: number,
 *   preserveShotBoundaries: boolean,
 *   width: number,
 *   height: number,
 *   fps: number,
 *   renderer: string
 * }} Deterministic sharded farm execution plan.
 */
function planManifestShards( manifest, options = {} ) {

	const validation = validateShotManifest( manifest );

	if ( ! validation.valid || ! validation.normalized ) {

		throw new Error( `RenderFarmScheduler.planManifestShards: Invalid manifest — ${ validation.errors.join( '; ' ) }` );

	}

	if ( options !== null && typeof options !== 'object' ) {

		throw new TypeError( 'RenderFarmScheduler.planManifestShards: options must be an object.' );

	}

	const opts = options || {};
	const normalized = validation.normalized;
	const shotJobs = createShotManifestPlan( normalized, { maxChunkFrames: Infinity } );

	const maxChunkFrames = opts.maxChunkFrames !== undefined ? opts.maxChunkFrames : DEFAULT_MAX_CHUNK_FRAMES;

	if ( maxChunkFrames !== Infinity && ( ! Number.isInteger( maxChunkFrames ) || maxChunkFrames < 1 ) ) {

		throw new RangeError( `RenderFarmScheduler.planManifestShards: maxChunkFrames must be a positive integer or Infinity (received ${ maxChunkFrames }).` );

	}

	const workerCount = opts.workerCount !== undefined ? opts.workerCount : 1;

	if ( ! Number.isInteger( workerCount ) || workerCount < 1 ) {

		throw new RangeError( `RenderFarmScheduler.planManifestShards: workerCount must be a positive integer (received ${ workerCount }).` );

	}

	const preserveShotBoundaries = opts.preserveShotBoundaries !== undefined ? Boolean( opts.preserveShotBoundaries ) : true;
	const warmUpFrames = opts.warmUpFrames !== undefined ? opts.warmUpFrames : 0;

	if ( ! Number.isInteger( warmUpFrames ) || warmUpFrames < 0 ) {

		throw new RangeError( `RenderFarmScheduler.planManifestShards: warmUpFrames must be a non-negative integer (received ${ warmUpFrames }).` );

	}

	const hasExplicitMaxSamples = opts.maxSamplesPerShard !== undefined;

	if ( hasExplicitMaxSamples ) {

		const rawMaxSamples = opts.maxSamplesPerShard;

		if ( rawMaxSamples !== Infinity && ( typeof rawMaxSamples !== 'number' || ! Number.isFinite( rawMaxSamples ) || rawMaxSamples < 1 ) ) {

			throw new RangeError( `RenderFarmScheduler.planManifestShards: maxSamplesPerShard must be a finite number >= 1 or Infinity (received ${ rawMaxSamples }).` );

		}

	}

	// Precompute manifest-wide weighted sample totals from normalized shot qualities
	let totalWeightedSamples = 0;

	for ( let i = 0; i < normalized.shots.length; i ++ ) {

		const shot = normalized.shots[ i ];
		const spf = shot.quality.temporalSamples * shot.quality.spatialSamples;
		totalWeightedSamples += shot.durationFrames * spf;

	}

	let effectiveMaxSamples;

	if ( hasExplicitMaxSamples ) {

		effectiveMaxSamples = opts.maxSamplesPerShard;

	} else {

		const baseSampleCap = maxChunkFrames === Infinity ? DEFAULT_MAX_SAMPLES_PER_SHARD : maxChunkFrames;

		if ( workerCount > 1 ) {

			const targetPerShard = Math.max( 1, Math.ceil( totalWeightedSamples / ( workerCount * 2 ) ) );
			effectiveMaxSamples = Math.min( baseSampleCap, targetPerShard );

		} else {

			effectiveMaxSamples = baseSampleCap;

		}

	}

	const shards = [];
	let shardIndex = 0;

	if ( preserveShotBoundaries ) {

		for ( let i = 0; i < shotJobs.length; i ++ ) {

			const job = shotJobs[ i ];
			const shot = normalized.shots[ job.shotIndex ];
			const temporalSamples = shot.quality.temporalSamples;
			const spatialSamples = shot.quality.spatialSamples;
			const samplesPerFrame = temporalSamples * spatialSamples;
			const safeShotSlug = job.shotId.replace( /[^a-zA-Z0-9_-]+/g, '_' );

			const maxFramesBySamples = effectiveMaxSamples === Infinity
				? Infinity
				: Math.max( 1, Math.floor( effectiveMaxSamples / samplesPerFrame ) );
			const maxFramesForShot = Math.min( maxChunkFrames, maxFramesBySamples );
			const shotShardCount = maxFramesForShot === Infinity
				? 1
				: Math.ceil( job.frameCount / maxFramesForShot );

			const subChunks = splitRangeIntoChunks( job.fromFrame, job.toFrame, {
				strategy: 'EVEN_WORKERS',
				workerCount: shotShardCount,
				warmUpFrames: 0
			} );

			for ( let c = 0; c < subChunks.length; c ++ ) {

				const sub = subChunks[ c ];
				const warmUpStartFrame = Math.max( job.fromFrame, sub.from - warmUpFrames );
				const actualWarmUpFrames = sub.from - warmUpStartFrame;
				const paddedIdx = String( shardIndex ).padStart( 3, '0' );
				const shardId = `shard_${ paddedIdx }_${ safeShotSlug }_${ sub.from }_${ sub.to }`;

				shards.push( {
					shardId,
					shardIndex,
					shotId: job.shotId,
					shotIndex: job.shotIndex,
					shotIds: [ job.shotId ],
					from: sub.from,
					to: sub.to,
					frameCount: sub.frameCount,
					warmUpFrames: actualWarmUpFrames,
					warmUpStartFrame,
					temporalSamples,
					spatialSamples,
					samplesPerFrame,
					weightedSamples: sub.frameCount * samplesPerFrame,
					workerIndex: 0,
					look: job.look,
					renderer: job.renderer,
					width: job.width,
					height: job.height,
					fps: job.fps,
					bitrate: job.bitrate
				} );

				shardIndex ++;

			}

		}

	} else {

		// Timeline-continuous packing across shot boundaries respecting both frame & sample budgets
		let curStart = - 1;
		let curEnd = - 1;
		let curFrames = 0;
		let curWeightedSamples = 0;
		let curShotIds = [];
		let curFirstJob = null;
		let curFirstShot = null;

		const flushCrossShotShard = () => {

			if ( curFrames <= 0 || curFirstJob === null || curFirstShot === null ) return;

			const warmUpStartFrame = Math.max( 0, curStart - warmUpFrames );
			const actualWarmUpFrames = curStart - warmUpStartFrame;
			const safeSlug = curShotIds.length === 1
				? curShotIds[ 0 ].replace( /[^a-zA-Z0-9_-]+/g, '_' )
				: 'multi_shot';
			const paddedIdx = String( shardIndex ).padStart( 3, '0' );
			const shardId = `shard_${ paddedIdx }_${ safeSlug }_${ curStart }_${ curEnd }`;

			shards.push( {
				shardId,
				shardIndex,
				shotId: curFirstJob.shotId,
				shotIndex: curFirstJob.shotIndex,
				shotIds: curShotIds.slice(),
				from: curStart,
				to: curEnd,
				frameCount: curFrames,
				warmUpFrames: actualWarmUpFrames,
				warmUpStartFrame,
				temporalSamples: curFirstShot.quality.temporalSamples,
				spatialSamples: curFirstShot.quality.spatialSamples,
				samplesPerFrame: curWeightedSamples / curFrames,
				weightedSamples: curWeightedSamples,
				workerIndex: 0,
				look: curFirstJob.look,
				renderer: curFirstJob.renderer,
				width: curFirstJob.width,
				height: curFirstJob.height,
				fps: curFirstJob.fps,
				bitrate: curFirstJob.bitrate
			} );

			shardIndex ++;
			curStart = - 1;
			curEnd = - 1;
			curFrames = 0;
			curWeightedSamples = 0;
			curShotIds = [];
			curFirstJob = null;
			curFirstShot = null;

		};

		for ( let i = 0; i < shotJobs.length; i ++ ) {

			const job = shotJobs[ i ];
			const shot = normalized.shots[ job.shotIndex ];
			const spf = shot.quality.temporalSamples * shot.quality.spatialSamples;
			let cursor = job.fromFrame;

			while ( cursor <= job.toFrame ) {

				const remainingInShot = job.toFrame - cursor + 1;
				const remainingFrameCap = maxChunkFrames === Infinity
					? remainingInShot
					: maxChunkFrames - curFrames;
				const remainingSampleCap = effectiveMaxSamples === Infinity
					? remainingInShot
					: Math.floor( ( effectiveMaxSamples - curWeightedSamples ) / spf );

				let take = Math.min( remainingInShot, remainingFrameCap, remainingSampleCap );

				if ( take <= 0 ) {

					if ( curFrames > 0 ) {

						flushCrossShotShard();
						continue;

					}

					// Guarantee at least 1 frame per shard when a single frame exceeds maxSamplesPerShard
					take = 1;

				}

				if ( curFrames === 0 ) {

					curStart = cursor;
					curFirstJob = job;
					curFirstShot = shot;

				}

				curEnd = cursor + take - 1;
				curFrames += take;
				curWeightedSamples += take * spf;

				if ( curShotIds.length === 0 || curShotIds[ curShotIds.length - 1 ] !== job.shotId ) {

					curShotIds.push( job.shotId );

				}

				cursor += take;

				const hitFrameCap = maxChunkFrames !== Infinity && curFrames >= maxChunkFrames;
				const hitSampleCap = effectiveMaxSamples !== Infinity && curWeightedSamples >= effectiveMaxSamples;

				if ( hitFrameCap || hitSampleCap ) {

					flushCrossShotShard();

				}

			}

		}

		flushCrossShotShard();

	}

	// Longest-Processing-Time-First (LPT) greedy bin packing across workers
	const workerBuckets = [];
	const workerWorkLoads = new Float64Array( workerCount );

	for ( let w = 0; w < workerCount; w ++ ) {

		workerBuckets.push( {
			workerIndex: w,
			shardCount: 0,
			totalFrames: 0,
			totalWeightedSamples: 0,
			totalWarmUpFrames: 0,
			shards: []
		} );

	}

	const lptOrder = shards.slice().sort( ( a, b ) => {

		const workA = a.weightedSamples + a.warmUpFrames * a.samplesPerFrame;
		const workB = b.weightedSamples + b.warmUpFrames * b.samplesPerFrame;

		if ( workB !== workA ) return workB - workA;
		if ( b.frameCount !== a.frameCount ) return b.frameCount - a.frameCount;
		return a.shardIndex - b.shardIndex;

	} );

	let totalWork = 0;

	for ( let i = 0; i < lptOrder.length; i ++ ) {

		const shard = lptOrder[ i ];
		let bestWorker = 0;
		let minLoad = workerWorkLoads[ 0 ];

		for ( let w = 1; w < workerCount; w ++ ) {

			if ( workerWorkLoads[ w ] < minLoad ) {

				minLoad = workerWorkLoads[ w ];
				bestWorker = w;

			}

		}

		const shardWork = shard.weightedSamples + shard.warmUpFrames * shard.samplesPerFrame;
		shard.workerIndex = bestWorker;
		workerWorkLoads[ bestWorker ] += shardWork;
		totalWork += shardWork;

		const bucket = workerBuckets[ bestWorker ];
		bucket.shards.push( shard );
		bucket.shardCount ++;
		bucket.totalFrames += shard.frameCount;
		bucket.totalWeightedSamples += shard.weightedSamples;
		bucket.totalWarmUpFrames += shard.warmUpFrames;

	}

	// Sort each worker's shards back into deterministic timeline order
	let maxWorkerLoad = 0;

	for ( let w = 0; w < workerCount; w ++ ) {

		workerBuckets[ w ].shards.sort( ( a, b ) => a.shardIndex - b.shardIndex );

		if ( workerWorkLoads[ w ] > maxWorkerLoad ) {

			maxWorkerLoad = workerWorkLoads[ w ];

		}

	}

	const avgWorkerLoad = totalWork / workerCount;
	const estimatedMakespanBalance = maxWorkerLoad > 0 ? avgWorkerLoad / maxWorkerLoad : 1;

	return {
		manifestName: normalized.name,
		totalFrames: normalized.durationInFrames,
		totalWeightedSamples,
		workerCount,
		shardCount: shards.length,
		shards,
		workerBuckets,
		estimatedMakespanBalance,
		preserveShotBoundaries,
		width: normalized.width,
		height: normalized.height,
		fps: normalized.fps,
		renderer: normalized.renderer
	};

}

/**
 * Resolves a manifest, shard plan, or plain specification object plus optional overrides
 * into normalized inputs for {@link estimateRenderBudget}.
 *
 * @private
 * @param {Object} manifestOrSpec - Manifest JSON, shard plan, or budget specification object.
 * @param {Object} options - Optional parameter overrides.
 * @return {Object} Validated budget calculation inputs.
 */
function _resolveBudgetSpec( manifestOrSpec, options ) {

	if ( ! _isPlainObject( manifestOrSpec ) ) {

		throw new TypeError( 'RenderFarmScheduler.estimateRenderBudget: manifestOrSpec must be a plain object.' );

	}

	if ( options !== null && typeof options !== 'object' ) {

		throw new TypeError( 'RenderFarmScheduler.estimateRenderBudget: options must be an object.' );

	}

	const opts = options || {};
	let baseWidth = 1920;
	let baseHeight = 1080;
	let baseTotalFrames = 240;
	let baseFps = 24;
	let baseSamples = 1;
	let baseBitrate = 25000000;
	let baseWorkerCount = 1;

	if ( Array.isArray( manifestOrSpec.shots ) && manifestOrSpec.shots.length > 0 ) {

		const validation = validateShotManifest( manifestOrSpec );

		if ( ! validation.valid || ! validation.normalized ) {

			throw new Error( `RenderFarmScheduler.estimateRenderBudget: Invalid manifest — ${ validation.errors.join( '; ' ) }` );

		}

		const normalized = validation.normalized;
		baseWidth = normalized.width;
		baseHeight = normalized.height;
		baseTotalFrames = normalized.durationInFrames;
		baseFps = normalized.fps;

		let weightedSamples = 0;
		let weightedBitrate = 0;

		for ( let i = 0; i < normalized.shots.length; i ++ ) {

			const shot = normalized.shots[ i ];
			weightedSamples += shot.durationFrames * shot.quality.temporalSamples * shot.quality.spatialSamples;
			weightedBitrate += shot.durationFrames * shot.quality.bitrate;

		}

		baseSamples = normalized.durationInFrames > 0 ? weightedSamples / normalized.durationInFrames : 1;
		baseBitrate = normalized.durationInFrames > 0 ? weightedBitrate / normalized.durationInFrames : normalized.quality.bitrate;

	} else if ( Array.isArray( manifestOrSpec.shards ) && Number.isInteger( manifestOrSpec.totalFrames ) ) {

		const firstShard = manifestOrSpec.shards[ 0 ] || null;
		baseWidth = manifestOrSpec.width !== undefined ? manifestOrSpec.width : ( firstShard ? firstShard.width : 1920 );
		baseHeight = manifestOrSpec.height !== undefined ? manifestOrSpec.height : ( firstShard ? firstShard.height : 1080 );
		baseTotalFrames = manifestOrSpec.totalFrames;
		baseFps = manifestOrSpec.fps !== undefined ? manifestOrSpec.fps : ( firstShard ? firstShard.fps : 24 );
		baseWorkerCount = manifestOrSpec.workerCount !== undefined ? manifestOrSpec.workerCount : 1;

		if ( typeof manifestOrSpec.totalWeightedSamples === 'number' && baseTotalFrames > 0 ) {

			baseSamples = manifestOrSpec.totalWeightedSamples / baseTotalFrames;

		}

		if ( manifestOrSpec.shards.length > 0 ) {

			let weightedBitrate = 0;
			let frameSum = 0;

			for ( let i = 0; i < manifestOrSpec.shards.length; i ++ ) {

				const shard = manifestOrSpec.shards[ i ];

				if ( typeof shard.bitrate === 'number' && Number.isFinite( shard.bitrate ) && shard.frameCount > 0 ) {

					weightedBitrate += shard.bitrate * shard.frameCount;
					frameSum += shard.frameCount;

				}

			}

			if ( frameSum > 0 ) baseBitrate = weightedBitrate / frameSum;

		}

	} else {

		if ( manifestOrSpec.width !== undefined ) baseWidth = manifestOrSpec.width;
		if ( manifestOrSpec.height !== undefined ) baseHeight = manifestOrSpec.height;

		if ( manifestOrSpec.totalFrames !== undefined ) {

			baseTotalFrames = manifestOrSpec.totalFrames;

		} else if ( manifestOrSpec.durationInFrames !== undefined ) {

			baseTotalFrames = manifestOrSpec.durationInFrames;

		} else if ( manifestOrSpec.frames !== undefined ) {

			baseTotalFrames = manifestOrSpec.frames;

		}

		if ( manifestOrSpec.fps !== undefined ) baseFps = manifestOrSpec.fps;

		if ( manifestOrSpec.samples !== undefined ) {

			baseSamples = manifestOrSpec.samples;

		} else if ( manifestOrSpec.temporalSamples !== undefined || manifestOrSpec.spatialSamples !== undefined ) {

			const t = manifestOrSpec.temporalSamples !== undefined ? manifestOrSpec.temporalSamples : 1;
			const s = manifestOrSpec.spatialSamples !== undefined ? manifestOrSpec.spatialSamples : 1;
			baseSamples = t * s;

		}

		if ( manifestOrSpec.bitrate !== undefined ) baseBitrate = manifestOrSpec.bitrate;
		if ( manifestOrSpec.workerCount !== undefined ) baseWorkerCount = manifestOrSpec.workerCount;

	}

	const width = opts.width !== undefined ? opts.width : baseWidth;
	const height = opts.height !== undefined ? opts.height : baseHeight;
	const totalFrames = opts.totalFrames !== undefined ? opts.totalFrames : baseTotalFrames;
	const fps = opts.fps !== undefined ? opts.fps : baseFps;

	let samples;

	if ( opts.samples !== undefined ) {

		samples = opts.samples;

	} else if ( opts.temporalSamples !== undefined || opts.spatialSamples !== undefined ) {

		const t = opts.temporalSamples !== undefined ? opts.temporalSamples : 1;
		const s = opts.spatialSamples !== undefined ? opts.spatialSamples : 1;
		samples = t * s;

	} else {

		samples = baseSamples;

	}

	const rawGiPreset = opts.giPreset !== undefined
		? opts.giPreset
		: ( manifestOrSpec.giPreset !== undefined ? manifestOrSpec.giPreset : 'none' );
	const bitrate = opts.bitrate !== undefined ? opts.bitrate : baseBitrate;
	const rawHardwareProfile = opts.hardwareProfile !== undefined
		? opts.hardwareProfile
		: manifestOrSpec.hardwareProfile;
	const workerCount = opts.workerCount !== undefined ? opts.workerCount : baseWorkerCount;
	const aovCount = opts.aovCount !== undefined
		? opts.aovCount
		: ( manifestOrSpec.aovCount !== undefined ? manifestOrSpec.aovCount : 1 );

	if ( typeof width !== 'number' || ! Number.isFinite( width ) || width <= 0 ) {

		throw new RangeError( `RenderFarmScheduler.estimateRenderBudget: width must be a positive finite number (received ${ width }).` );

	}

	if ( typeof height !== 'number' || ! Number.isFinite( height ) || height <= 0 ) {

		throw new RangeError( `RenderFarmScheduler.estimateRenderBudget: height must be a positive finite number (received ${ height }).` );

	}

	if ( ! Number.isInteger( totalFrames ) || totalFrames < 1 ) {

		throw new RangeError( `RenderFarmScheduler.estimateRenderBudget: totalFrames must be a positive integer (received ${ totalFrames }).` );

	}

	if ( typeof fps !== 'number' || ! Number.isFinite( fps ) || fps <= 0 ) {

		throw new RangeError( `RenderFarmScheduler.estimateRenderBudget: fps must be a positive finite number (received ${ fps }).` );

	}

	if ( typeof samples !== 'number' || ! Number.isFinite( samples ) || samples < 1 ) {

		throw new RangeError( `RenderFarmScheduler.estimateRenderBudget: samples must be a finite number >= 1 (received ${ samples }).` );

	}

	if ( typeof rawGiPreset !== 'string' ) {

		throw new TypeError( 'RenderFarmScheduler.estimateRenderBudget: giPreset must be a string ("none", "preview", "studio", or "ultra").' );

	}

	const giPreset = rawGiPreset.trim().toLowerCase();

	if ( VALID_GI_PRESETS.indexOf( giPreset ) === - 1 ) {

		throw new RangeError( `RenderFarmScheduler.estimateRenderBudget: Unknown giPreset "${ rawGiPreset }". Expected one of: ${ VALID_GI_PRESETS.join( ', ' ) }.` );

	}

	if ( typeof bitrate !== 'number' || ! Number.isFinite( bitrate ) || bitrate <= 0 ) {

		throw new RangeError( `RenderFarmScheduler.estimateRenderBudget: bitrate must be a positive finite number (received ${ bitrate }).` );

	}

	if ( ! Number.isInteger( workerCount ) || workerCount < 1 ) {

		throw new RangeError( `RenderFarmScheduler.estimateRenderBudget: workerCount must be a positive integer (received ${ workerCount }).` );

	}

	if ( ! Number.isInteger( aovCount ) || aovCount < 1 ) {

		throw new RangeError( `RenderFarmScheduler.estimateRenderBudget: aovCount must be a positive integer (received ${ aovCount }).` );

	}

	const hardwareProfile = _resolveHardwareProfile( rawHardwareProfile );

	return {
		width,
		height,
		totalFrames,
		fps,
		samples,
		giPreset,
		bitrate,
		hardwareProfile,
		workerCount,
		aovCount
	};

}

/**
 * Pure analytical render farm budget estimator predicting per-frame render time,
 * steady throughput FPS, single-worker and parallel wall-clock durations, peak VRAM,
 * disk scratch footprint, encoded MP4 size, OpenEXR sequence storage size, and
 * actionable production warnings.
 *
 * Accepts a raw/normalized `ShotManifest`, a shard plan from {@link planManifestShards},
 * or a direct specification object `{ width, height, totalFrames, fps, samples, giPreset, bitrate, hardwareProfile, workerCount }`.
 *
 * @param {Object} manifestOrSpec - Manifest, shard plan, or render specification object.
 * @param {Object} [options={}] - Optional overrides for any render or farm parameter.
 * @param {number} [options.width] - Frame width in pixels.
 * @param {number} [options.height] - Frame height in pixels.
 * @param {number} [options.totalFrames] - Total frame count.
 * @param {number} [options.fps] - Timeline frame rate.
 * @param {number} [options.samples] - Total MRQ sub-samples per frame (`>= 1`).
 * @param {('none'|'preview'|'studio'|'ultra')} [options.giPreset] - `CinematicGI` preset tier.
 * @param {number} [options.bitrate] - Target video bitrate in bits per second.
 * @param {(string|Object)} [options.hardwareProfile] - Key in {@link HARDWARE_PROFILES} or custom profile.
 * @param {number} [options.workerCount] - Parallel worker count.
 * @param {number} [options.aovCount=1] - Number of HalfFloat RGBA AOV streams for EXR estimation.
 * @return {{
 *   hardwareProfile: Object,
 *   resolutionScale: number,
 *   estimatedMsPerFrame: number,
 *   estimatedFps: number,
 *   singleWorkerSeconds: number,
 *   parallelWallSeconds: number,
 *   estimatedVideoMB: number,
 *   estimatedExrSequenceMB: number,
 *   estimatedPeakVramMB: number,
 *   estimatedDiskScratchMB: number,
 *   warnings: Array<string>,
 *   width: number,
 *   height: number,
 *   totalFrames: number,
 *   fps: number,
 *   samples: number,
 *   giPreset: string,
 *   workerCount: number
 * }} Analytical render budget report.
 */
function estimateRenderBudget( manifestOrSpec, options = {} ) {

	const spec = _resolveBudgetSpec( manifestOrSpec, options );
	const {
		width,
		height,
		totalFrames,
		fps,
		samples,
		giPreset,
		bitrate,
		hardwareProfile,
		workerCount,
		aovCount
	} = spec;

	const pixels = width * height;
	const resolutionScale = pixels / REFERENCE_720P_PIXELS;

	// Fixed draw-call/CPU portion (30%) + pixel-shader-bound scaling portion (70%)
	const pixelFactor = 0.30 + 0.70 * resolutionScale;
	const giMultiplier = _computeGiMultiplier( giPreset, hardwareProfile );

	const baseFrameMs = ( 1000 / hardwareProfile.base720pFps ) * pixelFactor * giMultiplier;
	const extraMrqMs = ( samples - 1 ) * hardwareProfile.mrqSampleSlopeMs * pixelFactor * ( 0.45 + 0.55 * giMultiplier );
	const encodeOverheadMs = hardwareProfile.webcodecsOverheadMs * ( 0.50 + 0.50 * resolutionScale );

	const estimatedMsPerFrame = baseFrameMs + extraMrqMs + encodeOverheadMs;
	const estimatedFps = 1000 / estimatedMsPerFrame;

	const singleWorkerSeconds = ( totalFrames * estimatedMsPerFrame ) / 1000;

	// Monotonic parallel scaling with modest coordination/remux overhead (~3% per extra worker)
	const effectiveWorkers = Math.min( workerCount, totalFrames );
	const effectiveSpeedup = effectiveWorkers / ( 1 + 0.03 * ( effectiveWorkers - 1 ) );
	const parallelWallSeconds = singleWorkerSeconds / effectiveSpeedup;

	const durationSeconds = totalFrames / fps;
	const bytesPerMB = 1024 * 1024;

	// MP4 payload + ~1.5% container/moov/index overhead
	const estimatedVideoMB = ( ( bitrate * durationSeconds ) / 8 / bytesPerMB ) * 1.015;

	// HalfFloat RGBA (8 bytes/px) * AOV count * ~0.70 typical ZIP/PIZ lossless HDR compression
	const exrBytesPerFrame = pixels * 8 * aovCount * 0.70;
	const estimatedExrSequenceMB = ( exrBytesPerFrame * totalFrames ) / bytesPerMB;

	// Peak per-worker GPU memory estimate (scene baseline + render targets + MRQ + GI buffers)
	const giBytesPerPixel = giPreset === 'ultra' ? 88 : ( giPreset === 'studio' ? 56 : ( giPreset === 'preview' ? 28 : 0 ) );
	const mrqBytesPerPixel = samples > 1 ? 16 : 0;
	const vxgiVolumeMB = giPreset === 'ultra' ? 64 : 0;
	const targetVramMB = ( pixels * ( 24 + giBytesPerPixel + mrqBytesPerPixel ) ) / bytesPerMB;
	const estimatedPeakVramMB = 128 + targetVramMB + vxgiVolumeMB;

	// Coexisting Annex-B ingest + chunk MP4 + final muxed MP4 scratch requirement
	const estimatedDiskScratchMB = estimatedVideoMB * 2.15;

	const warnings = [];

	if ( estimatedExrSequenceMB >= 4096 ) {

		warnings.push(
			`Estimated OpenEXR sequence size (${ _formatSizeMB( estimatedExrSequenceMB ) }) exceeds 4 GB — verify NVMe scratch storage capacity.`
		);

	}

	if ( Math.round( width ) % 2 !== 0 || Math.round( height ) % 2 !== 0 ) {

		warnings.push(
			`Dimensions ${ width }x${ height } contain odd pixel values; H.264 YUV420 hardware encoding requires even width and height.`
		);

	}

	if ( hardwareProfile.id === 'INTEL_UHD_LAPTOP' && samples >= 16 && ( giPreset === 'studio' || giPreset === 'ultra' ) ) {

		warnings.push(
			`High MRQ sample count (${ samples }x) with "${ giPreset }" GI on ${ hardwareProfile.label } will be slow; consider lowering samples or using a desktop/workstation GPU.`
		);

	}

	if ( parallelWallSeconds >= 3600 ) {

		warnings.push(
			`Estimated parallel wall time (${ _formatDuration( parallelWallSeconds ) }) exceeds 1 hour; enable RenderQueue checkpoints and consider additional workers.`
		);

	}

	if ( workerCount > totalFrames ) {

		warnings.push(
			`workerCount (${ workerCount }) exceeds totalFrames (${ totalFrames }); ${ workerCount - totalFrames } worker(s) will remain idle.`
		);

	}

	if ( estimatedPeakVramMB >= 4096 || ( hardwareProfile.id === 'INTEL_UHD_LAPTOP' && estimatedPeakVramMB >= 2048 ) ) {

		warnings.push(
			`Estimated peak VRAM (${ Math.round( estimatedPeakVramMB ) } MB) is high for ${ hardwareProfile.label }; consider lowering resolution or GI tier.`
		);

	}

	return {
		hardwareProfile,
		resolutionScale,
		estimatedMsPerFrame,
		estimatedFps,
		singleWorkerSeconds,
		parallelWallSeconds,
		estimatedVideoMB,
		estimatedExrSequenceMB,
		estimatedPeakVramMB,
		estimatedDiskScratchMB,
		warnings,
		width,
		height,
		totalFrames,
		fps,
		samples,
		giPreset,
		workerCount
	};

}

/**
 * Aggregates completed and failed shard execution reports into a unified film delivery
 * summary, verifying exact frame contiguity (`gaps`, `overlaps`, `isContiguous`),
 * computing total frames, wall time, effective FPS, total encoded size in MB, retry
 * counts, and an ordered FFmpeg concat list.
 *
 * @param {Array<{
 *   shardId: string,
 *   shotId?: string,
 *   from: number,
 *   to: number,
 *   frames?: number,
 *   wallMs?: number,
 *   encodedBytes?: number,
 *   status?: string,
 *   retries?: number,
 *   outputPath?: string,
 *   filePath?: string,
 *   path?: string,
 *   error?: string
 * }>} shardResults - Unordered or ordered array of shard execution reports.
 * @param {Object} [options={}] - Optional contiguity verification bounds.
 * @param {number} [options.expectedStartFrame] - Optional expected inclusive first frame of the delivery.
 * @param {number} [options.expectedEndFrame] - Optional expected inclusive last frame of the delivery.
 * @return {{
 *   shardCount: number,
 *   completedShards: number,
 *   failedShards: Array<Object>,
 *   totalFrames: number,
 *   totalWallMs: number,
 *   effectiveFps: number,
 *   totalEncodedBytes: number,
 *   totalMB: number,
 *   totalRetries: number,
 *   gaps: Array<{ from: number, to: number, frameCount: number }>,
 *   overlaps: Array<{ from: number, to: number, frameCount: number, shardIds: Array<string> }>,
 *   isContiguous: boolean,
 *   orderedShards: Array<Object>,
 *   concatList: Array<string>,
 *   ffmpegConcatContent: string
 * }} Aggregated film delivery verification report.
 */
function mergeShardReports( shardResults, options = {} ) {

	if ( ! Array.isArray( shardResults ) ) {

		throw new TypeError( 'RenderFarmScheduler.mergeShardReports: shardResults must be an array.' );

	}

	if ( options !== null && typeof options !== 'object' ) {

		throw new TypeError( 'RenderFarmScheduler.mergeShardReports: options must be an object.' );

	}

	const opts = options || {};

	if ( shardResults.length === 0 ) {

		const emptyGaps = [];

		if ( Number.isInteger( opts.expectedStartFrame ) && Number.isInteger( opts.expectedEndFrame ) && opts.expectedEndFrame >= opts.expectedStartFrame ) {

			emptyGaps.push( {
				from: opts.expectedStartFrame,
				to: opts.expectedEndFrame,
				frameCount: opts.expectedEndFrame - opts.expectedStartFrame + 1
			} );

		}

		return {
			shardCount: 0,
			completedShards: 0,
			failedShards: [],
			totalFrames: 0,
			totalWallMs: 0,
			effectiveFps: 0,
			totalEncodedBytes: 0,
			totalMB: 0,
			totalRetries: 0,
			gaps: emptyGaps,
			overlaps: [],
			isContiguous: emptyGaps.length === 0,
			orderedShards: [],
			concatList: [],
			ffmpegConcatContent: ''
		};

	}

	const completed = [];
	const failedShards = [];
	let totalFrames = 0;
	let totalWallMs = 0;
	let totalEncodedBytes = 0;
	let totalRetries = 0;
	let submittedMinFrom = Infinity;
	let submittedMaxTo = - Infinity;

	for ( let i = 0; i < shardResults.length; i ++ ) {

		const raw = shardResults[ i ];

		if ( ! _isPlainObject( raw ) ) {

			throw new TypeError( `RenderFarmScheduler.mergeShardReports: shardResults[${ i }] must be an object.` );

		}

		const shardId = typeof raw.shardId === 'string' && raw.shardId.trim().length > 0
			? raw.shardId.trim()
			: `shard_${ String( i ).padStart( 3, '0' ) }`;

		if ( ! Number.isInteger( raw.from ) || raw.from < 0 ) {

			throw new RangeError( `RenderFarmScheduler.mergeShardReports: shard "${ shardId }" has invalid "from" (${ raw.from }).` );

		}

		if ( ! Number.isInteger( raw.to ) || raw.to < raw.from ) {

			throw new RangeError( `RenderFarmScheduler.mergeShardReports: shard "${ shardId }" has invalid "to" (${ raw.to } < ${ raw.from }).` );

		}

		if ( raw.from < submittedMinFrom ) submittedMinFrom = raw.from;
		if ( raw.to > submittedMaxTo ) submittedMaxTo = raw.to;

		const wallMs = typeof raw.wallMs === 'number' && Number.isFinite( raw.wallMs ) && raw.wallMs >= 0 ? raw.wallMs : 0;
		const encodedBytes = typeof raw.encodedBytes === 'number' && Number.isFinite( raw.encodedBytes ) && raw.encodedBytes >= 0 ? raw.encodedBytes : 0;
		const retries = Number.isInteger( raw.retries ) && raw.retries > 0 ? raw.retries : 0;
		const rangeFrames = raw.to - raw.from + 1;
		const frames = Number.isInteger( raw.frames ) && raw.frames >= 0 ? raw.frames : rangeFrames;
		const statusStr = raw.status !== undefined && raw.status !== null
			? String( raw.status ).trim().toLowerCase()
			: 'completed';
		const isCompleted = COMPLETED_STATUSES.has( statusStr );

		totalWallMs += wallMs;
		totalRetries += retries;

		const outputPath = typeof raw.outputPath === 'string' && raw.outputPath.trim().length > 0
			? raw.outputPath.trim()
			: ( typeof raw.filePath === 'string' && raw.filePath.trim().length > 0
				? raw.filePath.trim()
				: ( typeof raw.path === 'string' && raw.path.trim().length > 0
					? raw.path.trim()
					: `${ shardId }.mp4` ) );

		const entry = {
			shardId,
			shotId: typeof raw.shotId === 'string' ? raw.shotId : '',
			from: raw.from,
			to: raw.to,
			frames,
			wallMs,
			encodedBytes,
			status: statusStr,
			retries,
			outputPath
		};

		if ( raw.error !== undefined ) entry.error = raw.error;

		if ( isCompleted ) {

			completed.push( entry );
			totalFrames += frames;
			totalEncodedBytes += encodedBytes;

		} else {

			failedShards.push( entry );

		}

	}

	// Sort completed shards deterministically by inclusive timeline range
	completed.sort( ( a, b ) => {

		if ( a.from !== b.from ) return a.from - b.from;
		if ( a.to !== b.to ) return a.to - b.to;
		return a.shardId.localeCompare( b.shardId );

	} );

	const expectedStart = Number.isInteger( opts.expectedStartFrame ) ? opts.expectedStartFrame : submittedMinFrom;
	const expectedEnd = Number.isInteger( opts.expectedEndFrame ) ? opts.expectedEndFrame : submittedMaxTo;

	const gaps = [];
	const overlaps = [];

	if ( completed.length === 0 ) {

		if ( Number.isFinite( expectedStart ) && Number.isFinite( expectedEnd ) && expectedEnd >= expectedStart ) {

			gaps.push( {
				from: expectedStart,
				to: expectedEnd,
				frameCount: expectedEnd - expectedStart + 1
			} );

		}

	} else {

		if ( expectedStart < completed[ 0 ].from ) {

			gaps.push( {
				from: expectedStart,
				to: completed[ 0 ].from - 1,
				frameCount: completed[ 0 ].from - expectedStart
			} );

		}

		let maxEndSoFar = completed[ 0 ].to;
		let maxEndShard = completed[ 0 ];

		for ( let i = 1; i < completed.length; i ++ ) {

			const curr = completed[ i ];

			if ( curr.from > maxEndSoFar + 1 ) {

				gaps.push( {
					from: maxEndSoFar + 1,
					to: curr.from - 1,
					frameCount: curr.from - maxEndSoFar - 1
				} );

			} else if ( curr.from <= maxEndSoFar ) {

				const overlapFrom = curr.from;
				const overlapTo = Math.min( curr.to, maxEndSoFar );

				overlaps.push( {
					from: overlapFrom,
					to: overlapTo,
					frameCount: overlapTo - overlapFrom + 1,
					shardIds: [ maxEndShard.shardId, curr.shardId ]
				} );

			}

			if ( curr.to > maxEndSoFar ) {

				maxEndSoFar = curr.to;
				maxEndShard = curr;

			}

		}

		if ( maxEndSoFar < expectedEnd ) {

			gaps.push( {
				from: maxEndSoFar + 1,
				to: expectedEnd,
				frameCount: expectedEnd - maxEndSoFar
			} );

		}

	}

	const isContiguous = gaps.length === 0 && overlaps.length === 0 && failedShards.length === 0;
	const effectiveFps = totalWallMs > 0 ? ( totalFrames / totalWallMs ) * 1000 : 0;
	const totalMB = totalEncodedBytes / ( 1024 * 1024 );
	const concatList = completed.map( ( shard ) => shard.outputPath );
	const ffmpegConcatContent = concatList.length > 0
		? concatList.map( ( p ) => `file '${ _escapeFfmpegConcatPath( p ) }'\n` ).join( '' )
		: '';

	return {
		shardCount: shardResults.length,
		completedShards: completed.length,
		failedShards,
		totalFrames,
		totalWallMs,
		effectiveFps,
		totalEncodedBytes,
		totalMB,
		totalRetries,
		gaps,
		overlaps,
		isContiguous,
		orderedShards: completed,
		concatList,
		ffmpegConcatContent
	};

}

/**
 * Formats a clean ASCII studio summary table showing planned render shards, worker
 * bin-packing load balance, and optional analytical wall-clock & storage estimates
 * for terminal output.
 *
 * @param {Object} plan - Farm shard plan returned by {@link planManifestShards}.
 * @param {?Object} [budget=null] - Optional analytical budget returned by {@link estimateRenderBudget}.
 * @return {string} Multi-line formatted terminal table string.
 */
function formatRenderPlanTable( plan, budget = null ) {

	if ( ! _isPlainObject( plan ) ) {

		throw new TypeError( 'RenderFarmScheduler.formatRenderPlanTable: plan must be an object returned by planManifestShards.' );

	}

	const manifestName = plan.manifestName || 'Untitled Manifest';
	const shards = Array.isArray( plan.shards ) ? plan.shards : [];
	const workerBuckets = Array.isArray( plan.workerBuckets ) ? plan.workerBuckets : [];
	const totalFrames = Number.isFinite( plan.totalFrames ) ? plan.totalFrames : 0;
	const totalWeightedSamples = Number.isFinite( plan.totalWeightedSamples ) ? plan.totalWeightedSamples : 0;
	const workerCount = Number.isFinite( plan.workerCount ) ? plan.workerCount : workerBuckets.length;
	const shardCount = Number.isFinite( plan.shardCount ) ? plan.shardCount : shards.length;
	const balancePct = Number.isFinite( plan.estimatedMakespanBalance )
		? `${ ( plan.estimatedMakespanBalance * 100 ).toFixed( 1 ) }%`
		: 'n/a';

	const lines = [];
	const divider = '='.repeat( 88 );
	const thinRule = '-'.repeat( 88 );

	lines.push( divider );
	lines.push( `RUSTY3JS RENDER FARM PLAN :: ${ manifestName }` );

	const resInfo = ( plan.width && plan.height )
		? ` | ${ plan.width }x${ plan.height } @ ${ plan.fps || 24 } fps`
		: '';
	lines.push(
		`Shards: ${ shardCount } | Workers: ${ workerCount } | Frames: ${ totalFrames } | Weighted Samples: ${ totalWeightedSamples } | Balance: ${ balancePct }${ resInfo }`
	);
	lines.push( divider );

	// Shards table
	const shardHeaders = [ 'Shard ID', 'Shot', 'Range', 'Frames', 'PreRoll', 'Samples', 'Work', 'Worker' ];
	const shardAlignRight = [ false, false, false, true, true, true, true, true ];
	const shardRows = shards.map( ( s ) => [
		s.shardId || `shard_${ s.shardIndex }`,
		s.shotId || '-',
		`${ s.from }..${ s.to }`,
		String( s.frameCount ),
		String( s.warmUpFrames || 0 ),
		`${ Number.isInteger( s.samplesPerFrame ) ? s.samplesPerFrame : Number( s.samplesPerFrame || 1 ).toFixed( 1 ) }x`,
		String( s.weightedSamples ),
		`W${ s.workerIndex }`
	] );

	const colWidths = shardHeaders.map( ( h ) => h.length );

	for ( let r = 0; r < shardRows.length; r ++ ) {

		for ( let c = 0; c < shardRows[ r ].length; c ++ ) {

			if ( shardRows[ r ][ c ].length > colWidths[ c ] ) {

				colWidths[ c ] = shardRows[ r ][ c ].length;

			}

		}

	}

	const formatRow = ( cells, widths, rightFlags ) => {

		return '| ' + cells.map( ( cell, idx ) => _padCell( cell, widths[ idx ], rightFlags[ idx ] ) ).join( ' | ' ) + ' |';

	};

	const shardRule = '+' + colWidths.map( ( w ) => '-'.repeat( w + 2 ) ).join( '+' ) + '+';
	lines.push( shardRule );
	lines.push( formatRow( shardHeaders, colWidths, shardAlignRight ) );
	lines.push( shardRule );

	for ( let r = 0; r < shardRows.length; r ++ ) {

		lines.push( formatRow( shardRows[ r ], colWidths, shardAlignRight ) );

	}

	lines.push( shardRule );

	// Worker balance section
	if ( workerBuckets.length > 0 ) {

		lines.push( '' );
		lines.push( 'WORKER LOAD BALANCE (LPT BIN-PACKING)' );
		lines.push( thinRule );

		let maxBucketSamples = 0;

		for ( let i = 0; i < workerBuckets.length; i ++ ) {

			if ( workerBuckets[ i ].totalWeightedSamples > maxBucketSamples ) {

				maxBucketSamples = workerBuckets[ i ].totalWeightedSamples;

			}

		}

		for ( let i = 0; i < workerBuckets.length; i ++ ) {

			const bucket = workerBuckets[ i ];
			const share = totalWeightedSamples > 0
				? ( ( bucket.totalWeightedSamples / totalWeightedSamples ) * 100 ).toFixed( 1 ).padStart( 5, ' ' )
				: '  0.0';
			const ratio = maxBucketSamples > 0 ? bucket.totalWeightedSamples / maxBucketSamples : 0;
			const barFill = Math.round( ratio * 20 );
			const bar = '[' + '#'.repeat( barFill ) + '-'.repeat( 20 - barFill ) + ']';

			lines.push(
				`  W${ String( bucket.workerIndex ).padStart( 2, '0' ) } | ` +
				`shards: ${ String( bucket.shardCount ).padStart( 3, ' ' ) } | ` +
				`frames: ${ String( bucket.totalFrames ).padStart( 5, ' ' ) } | ` +
				`samples: ${ String( bucket.totalWeightedSamples ).padStart( 7, ' ' ) } (${ share }%) ${ bar }`
			);

		}

	}

	// Optional budget section
	if ( _isPlainObject( budget ) ) {

		lines.push( '' );
		lines.push( 'BUDGET & DELIVERY ESTIMATE' );
		lines.push( thinRule );

		const profileLabel = _isPlainObject( budget.hardwareProfile )
			? `${ budget.hardwareProfile.label } [${ budget.hardwareProfile.id }]`
			: String( budget.hardwareProfile || 'Default' );

		lines.push( `  Hardware Profile   : ${ profileLabel }` );

		if ( Number.isFinite( budget.resolutionScale ) ) {

			lines.push( `  Resolution Scale   : ${ budget.resolutionScale.toFixed( 2 ) }x vs 720p` );

		}

		if ( Number.isFinite( budget.estimatedMsPerFrame ) && Number.isFinite( budget.estimatedFps ) ) {

			lines.push( `  Frame Throughput   : ${ budget.estimatedMsPerFrame.toFixed( 2 ) } ms/frame (${ budget.estimatedFps.toFixed( 2 ) } fps)` );

		}

		if ( Number.isFinite( budget.singleWorkerSeconds ) && Number.isFinite( budget.parallelWallSeconds ) ) {

			lines.push(
				`  Wall-Clock Time    : ${ _formatDuration( budget.parallelWallSeconds ) } parallel` +
				` (${ _formatDuration( budget.singleWorkerSeconds ) } single-worker)`
			);

		}

		if ( Number.isFinite( budget.estimatedVideoMB ) && Number.isFinite( budget.estimatedExrSequenceMB ) ) {

			lines.push(
				`  Output Storage     : MP4 ${ _formatSizeMB( budget.estimatedVideoMB ) }` +
				` | EXR Sequence ${ _formatSizeMB( budget.estimatedExrSequenceMB ) }`
			);

		}

		if ( Number.isFinite( budget.estimatedPeakVramMB ) && Number.isFinite( budget.estimatedDiskScratchMB ) ) {

			lines.push(
				`  Scratch & Memory   : Peak VRAM ~${ Math.round( budget.estimatedPeakVramMB ) } MB` +
				` | Disk Scratch ~${ _formatSizeMB( budget.estimatedDiskScratchMB ) }`
			);

		}

		if ( Array.isArray( budget.warnings ) && budget.warnings.length > 0 ) {

			lines.push( '  Warnings:' );

			for ( let i = 0; i < budget.warnings.length; i ++ ) {

				lines.push( `    ! ${ budget.warnings[ i ] }` );

			}

		}

	}

	lines.push( divider );
	return lines.join( '\n' );

}

export {
	HARDWARE_PROFILES,
	splitRangeIntoChunks,
	planManifestShards,
	estimateRenderBudget,
	mergeShardReports,
	formatRenderPlanTable
};
