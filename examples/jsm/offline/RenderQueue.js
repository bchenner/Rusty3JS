/**
 * Production resumable multi-job offline render queue for Rusty3JS with atomic JSON
 * checkpoint persistence, automatic retry-on-error, per-job telemetry, and live ETA stats.
 *
 * Pure Node.js with zero browser or external dependencies.
 *
 * @module RenderQueue
 */

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Frozen lifecycle status constants for queued render jobs.
 *
 * @constant
 * @type {{ PENDING: string, RUNNING: string, COMPLETED: string, FAILED: string, SKIPPED: string }}
 */
const JOB_STATUS = Object.freeze( {
	PENDING: 'pending',
	RUNNING: 'running',
	COMPLETED: 'completed',
	FAILED: 'failed',
	SKIPPED: 'skipped'
} );

const VALID_STATUS_SET = new Set( Object.values( JOB_STATUS ) );

/**
 * Clamps a numeric value to `[min, max]`.
 *
 * @private
 * @param {number} value - Input value.
 * @param {number} min - Lower bound.
 * @param {number} max - Upper bound.
 * @return {number} Clamped value.
 */
function _clamp( value, min, max ) {

	return value < min ? min : ( value > max ? max : value );

}

/**
 * Resumable multi-job offline render queue with JSON checkpointing, retry-on-error,
 * and frame/FPS/ETA progress telemetry.
 */
class RenderQueue {

	/**
	 * Constructs a new `RenderQueue`.
	 *
	 * @param {Object} [options={}] - Queue configuration and lifecycle callbacks.
	 * @param {?string} [options.checkpointPath=null] - File path for automatic JSON checkpoint persistence after each job transition.
	 * @param {number} [options.maxRetries=1] - Maximum retry attempts after an initial failure (`0` = no retries, `1` = up to 2 total attempts).
	 * @param {?Function} [options.onJobStart=null] - Callback `( job, stats )` fired before each attempt.
	 * @param {?Function} [options.onJobComplete=null] - Callback `( job, output, stats )` fired when a job completes.
	 * @param {?Function} [options.onJobError=null] - Callback `( job, error, meta )` fired on each failed attempt.
	 * @param {?Function} [options.onProgress=null] - Callback `( stats, job )` fired after a job finishes or exhausts retries.
	 */
	constructor( options = {} ) {

		if ( options !== null && typeof options !== 'object' ) {

			throw new Error( 'RenderQueue: options must be an object.' );

		}

		const opts = options || {};

		/**
		 * Optional filesystem path for persisting JSON queue checkpoints.
		 *
		 * @type {?string}
		 */
		this.checkpointPath = typeof opts.checkpointPath === 'string' && opts.checkpointPath.trim().length > 0
			? opts.checkpointPath
			: null;

		/**
		 * Maximum number of retry attempts per job after an initial failure.
		 *
		 * @type {number}
		 */
		this.maxRetries = Number.isInteger( opts.maxRetries ) && opts.maxRetries >= 0 ? opts.maxRetries : 1;

		/**
		 * Optional lifecycle hook invoked when a job starts.
		 *
		 * @type {?Function}
		 */
		this.onJobStart = typeof opts.onJobStart === 'function' ? opts.onJobStart : null;

		/**
		 * Optional lifecycle hook invoked when a job completes successfully.
		 *
		 * @type {?Function}
		 */
		this.onJobComplete = typeof opts.onJobComplete === 'function' ? opts.onJobComplete : null;

		/**
		 * Optional lifecycle hook invoked when a job attempt throws an error.
		 *
		 * @type {?Function}
		 */
		this.onJobError = typeof opts.onJobError === 'function' ? opts.onJobError : null;

		/**
		 * Optional progress hook invoked after a job completes or exhausts retries.
		 *
		 * @type {?Function}
		 */
		this.onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;

		/**
		 * Ordered list of registered render jobs.
		 *
		 * @type {Array<Object>}
		 */
		this.jobs = [];

		/**
		 * Internal set tracking unique job IDs.
		 *
		 * @private
		 * @type {Set<string>}
		 */
		this._jobIds = new Set();

		/**
		 * ISO-8601 creation timestamp.
		 *
		 * @type {string}
		 */
		this.createdAt = new Date().toISOString();

		/**
		 * ISO-8601 last update timestamp.
		 *
		 * @type {string}
		 */
		this.updatedAt = this.createdAt;

	}

	/**
	 * Adds a render job to the queue.
	 *
	 * @param {Object} job - Job definition `{ id, type='manifest', label, frames=0, payload, status='pending', attempts=0 }`.
	 * @return {Object} Normalized job entry registered in the queue.
	 */
	addJob( job ) {

		if ( ! job || typeof job !== 'object' || Array.isArray( job ) ) {

			throw new Error( 'RenderQueue.addJob: job must be a plain object.' );

		}

		let id;

		if ( job.id === undefined || job.id === null ) {

			id = `job-${ this.jobs.length + 1 }`;

		} else if ( typeof job.id === 'string' && job.id.trim().length > 0 ) {

			id = job.id.trim();

		} else {

			throw new Error( 'RenderQueue.addJob: job.id must be a non-empty string.' );

		}

		if ( this._jobIds.has( id ) ) {

			throw new Error( `RenderQueue.addJob: Duplicate job id "${ id }".` );

		}

		const status = job.status !== undefined && job.status !== null ? String( job.status ) : JOB_STATUS.PENDING;

		if ( ! VALID_STATUS_SET.has( status ) ) {

			throw new Error( `RenderQueue.addJob: Invalid job status "${ status }". Expected one of: ${ Array.from( VALID_STATUS_SET ).join( ', ' ) }.` );

		}

		const frames = job.frames !== undefined && job.frames !== null ? Number( job.frames ) : 0;

		if ( ! Number.isFinite( frames ) || frames < 0 ) {

			throw new Error( `RenderQueue.addJob: job.frames must be a non-negative finite number (received ${ job.frames }).` );

		}

		const attempts = job.attempts !== undefined && job.attempts !== null ? Number( job.attempts ) : 0;

		if ( ! Number.isInteger( attempts ) || attempts < 0 ) {

			throw new Error( `RenderQueue.addJob: job.attempts must be a non-negative integer (received ${ job.attempts }).` );

		}

		const entry = {
			id,
			type: typeof job.type === 'string' && job.type.length > 0 ? job.type : 'manifest',
			label: typeof job.label === 'string' && job.label.length > 0 ? job.label : id,
			frames: Math.round( frames ),
			payload: job.payload !== undefined ? job.payload : null,
			status,
			attempts,
			wallMs: Number.isFinite( job.wallMs ) && job.wallMs >= 0 ? job.wallMs : 0,
			error: typeof job.error === 'string' ? job.error : null,
			output: job.output !== undefined ? job.output : null,
			startedAt: typeof job.startedAt === 'string' ? job.startedAt : null,
			completedAt: typeof job.completedAt === 'string' ? job.completedAt : null
		};

		this._jobIds.add( id );
		this.jobs.push( entry );
		this.updatedAt = new Date().toISOString();

		return entry;

	}

	/**
	 * Looks up a job by its unique identifier.
	 *
	 * @param {string} id - Job identifier.
	 * @return {?Object} Matching job object or `null`.
	 */
	getJob( id ) {

		for ( let i = 0; i < this.jobs.length; i ++ ) {

			if ( this.jobs[ i ].id === id ) return this.jobs[ i ];

		}

		return null;

	}

	/**
	 * Resets all `'failed'` jobs back to `'pending'` with `attempts = 0` so they can be retried cleanly.
	 *
	 * @return {number} Number of failed jobs reset.
	 */
	resetFailed() {

		let count = 0;

		for ( let i = 0; i < this.jobs.length; i ++ ) {

			const job = this.jobs[ i ];

			if ( job.status === JOB_STATUS.FAILED ) {

				job.status = JOB_STATUS.PENDING;
				job.attempts = 0;
				job.error = null;
				count ++;

			}

		}

		if ( count > 0 ) {

			this.updatedAt = new Date().toISOString();

		}

		return count;

	}

	/**
	 * Serializes the full queue state into a JSON-compatible checkpoint snapshot.
	 *
	 * @return {Object} Plain JSON snapshot.
	 */
	toJSON() {

		return {
			version: 1,
			maxRetries: this.maxRetries,
			createdAt: this.createdAt,
			updatedAt: this.updatedAt,
			jobs: this.jobs
		};

	}

	/**
	 * Persists the current queue state atomically to a JSON checkpoint file on disk.
	 *
	 * @param {?string} [filePath=this.checkpointPath] - Target checkpoint file path.
	 * @return {string} Resolved checkpoint path written.
	 */
	saveCheckpoint( filePath = this.checkpointPath ) {

		const target = typeof filePath === 'string' && filePath.trim().length > 0
			? filePath
			: this.checkpointPath;

		if ( ! target ) {

			throw new Error( 'RenderQueue.saveCheckpoint: No checkpoint filePath provided or configured.' );

		}

		this.updatedAt = new Date().toISOString();

		const resolved = path.resolve( target );
		mkdirSync( path.dirname( resolved ), { recursive: true } );

		const serialized = JSON.stringify( this.toJSON(), null, 2 ) + '\n';
		const tmpPath = `${ resolved }.tmp.${ process.pid }`;

		try {

			writeFileSync( tmpPath, serialized, 'utf8' );
			renameSync( tmpPath, resolved );

		} catch ( err ) {

			try {

				rmSync( tmpPath, { force: true } );

			} catch ( cleanupErr ) {

				// Ignore cleanup failure

			}

			writeFileSync( resolved, serialized, 'utf8' );

		}

		return resolved;

	}

	/**
	 * Restores a {@link RenderQueue} from a saved JSON checkpoint file.
	 *
	 * Any job previously recorded as `'running'` (for example, interrupted by a sudden process
	 * crash or power loss) is safely normalized back to `'pending'` so it resumes cleanly.
	 *
	 * @param {string} filePath - Path to an existing JSON checkpoint file.
	 * @param {Object} [options={}] - Optional queue overrides (callbacks, `checkpointPath`, `maxRetries`).
	 * @return {RenderQueue} Restored queue instance.
	 */
	static loadCheckpoint( filePath, options = {} ) {

		if ( typeof filePath !== 'string' || filePath.trim().length === 0 ) {

			throw new Error( 'RenderQueue.loadCheckpoint: filePath must be a non-empty string.' );

		}

		const raw = readFileSync( filePath, 'utf8' );
		let data;

		try {

			data = JSON.parse( raw );

		} catch ( err ) {

			throw new Error( `RenderQueue.loadCheckpoint: Failed to parse JSON checkpoint "${ filePath }": ${ err.message }` );

		}

		if ( ! data || typeof data !== 'object' || ! Array.isArray( data.jobs ) ) {

			throw new Error( `RenderQueue.loadCheckpoint: Invalid checkpoint schema in "${ filePath }".` );

		}

		const opts = options || {};
		const queue = new RenderQueue( {
			checkpointPath: opts.checkpointPath !== undefined ? opts.checkpointPath : filePath,
			maxRetries: opts.maxRetries !== undefined
				? opts.maxRetries
				: ( Number.isInteger( data.maxRetries ) && data.maxRetries >= 0 ? data.maxRetries : 1 ),
			onJobStart: opts.onJobStart,
			onJobComplete: opts.onJobComplete,
			onJobError: opts.onJobError,
			onProgress: opts.onProgress
		} );

		if ( typeof data.createdAt === 'string' ) queue.createdAt = data.createdAt;
		if ( typeof data.updatedAt === 'string' ) queue.updatedAt = data.updatedAt;

		for ( let i = 0; i < data.jobs.length; i ++ ) {

			const saved = data.jobs[ i ];
			const copy = Object.assign( {}, saved );

			if ( copy.status === JOB_STATUS.RUNNING ) {

				copy.status = JOB_STATUS.PENDING;
				copy.attempts = Math.max( 0, ( Number.isInteger( copy.attempts ) ? copy.attempts : 1 ) - 1 );

			}

			queue.addJob( copy );

		}

		return queue;

	}

	/**
	 * Computes live queue progress, throughput (average FPS), and ETA telemetry.
	 *
	 * @return {{
	 *   total: number,
	 *   pending: number,
	 *   completed: number,
	 *   failed: number,
	 *   skipped: number,
	 *   totalFrames: number,
	 *   completedFrames: number,
	 *   progressFraction: number,
	 *   avgFps: number,
	 *   estimatedRemainingSeconds: ?number
	 * }} Aggregated queue statistics.
	 */
	getStats() {

		let pending = 0;
		let completed = 0;
		let failed = 0;
		let skipped = 0;
		let totalFrames = 0;
		let completedFrames = 0;
		let completedWallMs = 0;
		let remainingJobs = 0;
		let remainingFrames = 0;

		const total = this.jobs.length;

		for ( let i = 0; i < total; i ++ ) {

			const job = this.jobs[ i ];
			totalFrames += job.frames;

			if ( job.status === JOB_STATUS.COMPLETED ) {

				completed ++;
				completedFrames += job.frames;
				if ( job.wallMs > 0 ) completedWallMs += job.wallMs;

			} else if ( job.status === JOB_STATUS.FAILED ) {

				failed ++;

				if ( job.attempts <= this.maxRetries ) {

					remainingJobs ++;
					remainingFrames += job.frames;

				}

			} else if ( job.status === JOB_STATUS.SKIPPED ) {

				skipped ++;

			} else {

				// pending or running
				pending ++;
				remainingJobs ++;
				remainingFrames += job.frames;

			}

		}

		let progressFraction = 0;

		if ( total > 0 ) {

			if ( totalFrames > 0 ) {

				progressFraction = _clamp( completedFrames / totalFrames, 0, 1 );

			} else {

				progressFraction = _clamp( completed / total, 0, 1 );

			}

		}

		const avgFps = completedFrames > 0 && completedWallMs > 0
			? completedFrames / ( completedWallMs / 1000 )
			: 0;

		let estimatedRemainingSeconds = null;

		if ( remainingJobs === 0 ) {

			estimatedRemainingSeconds = 0;

		} else if ( remainingFrames > 0 && avgFps > 0 ) {

			estimatedRemainingSeconds = remainingFrames / avgFps;

		} else if ( completed > 0 && completedWallMs > 0 ) {

			estimatedRemainingSeconds = ( remainingJobs * ( completedWallMs / completed ) ) / 1000;

		}

		return {
			total,
			pending,
			completed,
			failed,
			skipped,
			totalFrames,
			completedFrames,
			progressFraction,
			avgFps,
			estimatedRemainingSeconds
		};

	}

	/**
	 * Executes all unfinished jobs sequentially via `executorFn`, skipping already-completed
	 * and explicitly skipped jobs cleanly, retrying failed jobs up to `maxRetries`, and saving
	 * checkpoints after every state transition when `checkpointPath` is configured.
	 *
	 * @param {Function} executorFn - Async or sync worker `async ( job ) => output`.
	 * @return {Promise<{ completed: number, failed: number, skipped: number, totalWallMs: number, stats: Object }>} Execution summary.
	 */
	async run( executorFn ) {

		if ( typeof executorFn !== 'function' ) {

			throw new Error( 'RenderQueue.run: executorFn must be a function.' );

		}

		const runStart = performance.now();
		let completedCount = 0;
		let failedCount = 0;
		let skippedCount = 0;

		for ( let i = 0; i < this.jobs.length; i ++ ) {

			const job = this.jobs[ i ];

			if ( job.status === JOB_STATUS.COMPLETED || job.status === JOB_STATUS.SKIPPED ) {

				skippedCount ++;
				continue;

			}

			if ( job.status === JOB_STATUS.FAILED && job.attempts > this.maxRetries ) {

				failedCount ++;
				continue;

			}

			while ( job.attempts <= this.maxRetries ) {

				job.status = JOB_STATUS.RUNNING;
				job.attempts ++;
				job.startedAt = new Date().toISOString();
				this.updatedAt = job.startedAt;

				if ( this.checkpointPath ) {

					this.saveCheckpoint();

				}

				if ( this.onJobStart ) {

					this.onJobStart( job, this.getStats() );

				}

				const jobStart = performance.now();

				try {

					const output = await executorFn( job );

					job.wallMs = performance.now() - jobStart;
					job.status = JOB_STATUS.COMPLETED;
					job.error = null;
					job.output = output !== undefined ? output : null;
					job.completedAt = new Date().toISOString();
					this.updatedAt = job.completedAt;
					completedCount ++;

					if ( this.checkpointPath ) {

						this.saveCheckpoint();

					}

					const stats = this.getStats();

					if ( this.onJobComplete ) {

						this.onJobComplete( job, output, stats );

					}

					if ( this.onProgress ) {

						this.onProgress( stats, job );

					}

					break;

				} catch ( err ) {

					job.wallMs = performance.now() - jobStart;
					job.status = JOB_STATUS.FAILED;
					job.error = err && err.message ? err.message : String( err );
					this.updatedAt = new Date().toISOString();

					const willRetry = job.attempts <= this.maxRetries;

					if ( this.checkpointPath ) {

						this.saveCheckpoint();

					}

					if ( this.onJobError ) {

						this.onJobError( job, err, {
							willRetry,
							attempt: job.attempts,
							maxAttempts: this.maxRetries + 1
						} );

					}

					if ( ! willRetry ) {

						failedCount ++;

						if ( this.onProgress ) {

							this.onProgress( this.getStats(), job );

						}

						break;

					}

				}

			}

		}

		return {
			completed: completedCount,
			failed: failedCount,
			skipped: skippedCount,
			totalWallMs: performance.now() - runStart,
			stats: this.getStats()
		};

	}

}

export {
	JOB_STATUS,
	RenderQueue
};
