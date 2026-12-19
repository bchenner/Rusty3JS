/**
 * GPU-direct in-page WebCodecs H.264/HEVC video recorder for Rusty3JS offline renders.
 *
 * Enforces the key correctness invariants discovered during headless Chrome benchmarking:
 * 1. Backpressure (`encodeQueueSize`) is awaited BEFORE rendering — never between `render()`
 *    and `new VideoFrame(canvas)`, which would let the WebGPU compositor clear/invalidate the swapchain.
 * 2. Uses `latencyMode: 'quality'` so software/hardware encoders never drop frames.
 * 3. Batches Annex-B NAL chunks into large ordered binary HTTP POSTs (default 2 MB) to avoid
 *    Windows loopback TCP delayed-ACK overhead.
 * 4. Reports `VideoFrame.colorSpace` so the Node remuxer writes exact H.264 VUI metadata tags.
 *
 * @module WebCodecsRecorder
 */

const DEFAULT_CODEC = 'avc1.640033';

/**
 * In-page GPU-direct WebCodecs recorder.
 */
class WebCodecsRecorder {

	/**
	 * Constructs a new WebCodecsRecorder.
	 *
	 * @param {Object} options - Recorder options.
	 * @param {HTMLCanvasElement|OffscreenCanvas} options.canvas - Source WebGL or WebGPU canvas.
	 * @param {number} options.width - Frame width in pixels.
	 * @param {number} options.height - Frame height in pixels.
	 * @param {number} [options.fps=30] - Output framerate.
	 * @param {string} [options.codec='avc1.640033'] - WebCodecs codec string (H.264 High L5.1 default).
	 * @param {number} [options.bitrate=25000000] - Target bitrate in bits per second.
	 * @param {number} [options.keyFrameInterval=30] - Keyframe cadence in frames.
	 * @param {string} [options.hardwareAcceleration='prefer-hardware'] - 'prefer-hardware' | 'prefer-software' | 'no-preference'.
	 * @param {number} [options.maxQueueSize=6] - Encode queue high-water mark before applying backpressure.
	 * @param {number} [options.batchBytes=2097152] - Target HTTP POST batch size in bytes (default 2 MB).
	 * @param {string} [options.ingestUrl] - Local HTTP endpoint accepting ordered binary POSTs (`x-seq` header).
	 * @param {function(Uint8Array, number): Promise<void>} [options.onBatch] - Optional custom batch sink instead of `ingestUrl`.
	 */
	constructor( options ) {

		this.canvas = options.canvas;
		this.width = options.width;
		this.height = options.height;
		this.fps = options.fps ?? 30;
		this.codec = options.codec ?? DEFAULT_CODEC;
		this.bitrate = options.bitrate ?? 25_000_000;
		this.keyFrameInterval = options.keyFrameInterval ?? this.fps;
		this.hardwareAcceleration = options.hardwareAcceleration ?? 'prefer-hardware';
		this.maxQueueSize = options.maxQueueSize ?? 6;
		this.batchBytes = options.batchBytes ?? 2 * 1024 * 1024;
		this.ingestUrl = options.ingestUrl ?? null;
		this.onBatch = options.onBatch ?? null;

		this._encoder = null;
		this._encErr = null;
		this._seq = 0;
		this._frameCount = 0;
		this._encodedChunks = 0;
		this._encodedBytes = 0;
		this._batch = [];
		this._batchLen = 0;
		this._sendChain = Promise.resolve();
		this._colorSpace = null;

		// Timing telemetry (ms)
		this._initMs = 0;
		this._renderMs = 0;
		this._frameGrabMs = 0;
		this._queueWaitMs = 0;
		this._postTimeMs = 0;
		this._flushAndSendMs = 0;
		this._startTime = 0;

	}

	/**
	 * Checks whether the current browser context supports the requested WebCodecs configuration.
	 *
	 * @param {Object} options - Same configuration options as constructor.
	 * @return {Promise<boolean>} True if supported.
	 */
	static async isSupported( options ) {

		if ( typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined' ) {

			return false;

		}

		const config = WebCodecsRecorder._buildConfig( options );

		try {

			const result = await VideoEncoder.isConfigSupported( config );
			return Boolean( result && result.supported );

		} catch {

			return false;

		}

	}

	/**
	 * Builds a normalized WebCodecs VideoEncoderConfig.
	 *
	 * @private
	 * @param {Object} opts - Options object.
	 * @return {Object} VideoEncoderConfig.
	 */
	static _buildConfig( opts ) {

		const codec = opts.codec ?? DEFAULT_CODEC;
		const config = {
			codec,
			width: opts.width,
			height: opts.height,
			bitrate: opts.bitrate ?? 25_000_000,
			framerate: opts.fps ?? 30,
			hardwareAcceleration: opts.hardwareAcceleration ?? 'prefer-hardware',
			latencyMode: 'quality'
		};

		if ( codec.startsWith( 'avc' ) ) {

			config.avc = { format: 'annexb' };

		} else if ( codec.startsWith( 'hev' ) || codec.startsWith( 'hvc' ) ) {

			config.hevc = { format: 'annexb' };

		}

		return config;

	}

	/**
	 * Initializes and configures the underlying WebCodecs VideoEncoder.
	 *
	 * @return {Promise<Object>} Initialization metadata (`initMs`, `config`).
	 */
	async init() {

		if ( typeof VideoEncoder === 'undefined' ) {

			throw new Error( 'Rusty3JS.WebCodecsRecorder: VideoEncoder is unavailable (requires secure context such as http://127.0.0.1).' );

		}

		const t0 = performance.now();
		const config = WebCodecsRecorder._buildConfig( this );
		const support = await VideoEncoder.isConfigSupported( config );

		if ( ! support.supported ) {

			throw new Error( `Rusty3JS.WebCodecsRecorder: encoder config unsupported: ${ JSON.stringify( config ) }` );

		}

		this._encErr = null;
		this._seq = 0;
		this._frameCount = 0;
		this._encodedChunks = 0;
		this._encodedBytes = 0;
		this._batch = [];
		this._batchLen = 0;
		this._sendChain = Promise.resolve();
		this._colorSpace = null;

		this._encoder = new VideoEncoder( {
			output: ( chunk ) => {

				const buf = new Uint8Array( chunk.byteLength );
				chunk.copyTo( buf );
				this._encodedChunks ++;
				this._encodedBytes += buf.byteLength;
				this._batch.push( buf );
				this._batchLen += buf.byteLength;

				if ( this._batchLen >= this.batchBytes ) {

					this._flushBatch();

				}

			},
			error: ( err ) => {

				this._encErr = err;

			}
		} );

		this._encoder.configure( config );
		this._initMs = performance.now() - t0;
		this._startTime = performance.now();

		return { initMs: this._initMs, config };

	}

	/**
	 * Waits until the encoder queue drops below `maxQueueSize`.
	 * MUST be called BEFORE rendering the next frame so no async yield occurs between
	 * GPU render submission and `new VideoFrame(canvas)`.
	 *
	 * @return {Promise<void>}
	 */
	async waitForQueue() {

		if ( this._encErr ) throw this._encErr;

		const enc = this._encoder;
		if ( ! enc || enc.encodeQueueSize < this.maxQueueSize ) return;

		const t0 = performance.now();

		await new Promise( ( resolve ) => {

			const onDequeue = () => {

				if ( enc.encodeQueueSize < this.maxQueueSize || this._encErr ) {

					enc.removeEventListener( 'dequeue', onDequeue );
					resolve();

				}

			};

			enc.addEventListener( 'dequeue', onDequeue );

			if ( enc.encodeQueueSize < this.maxQueueSize ) {

				enc.removeEventListener( 'dequeue', onDequeue );
				resolve();

			}

		} );

		this._queueWaitMs += performance.now() - t0;

		if ( this._encErr ) throw this._encErr;

	}

	/**
	 * Captures the current canvas contents synchronously into the encoder.
	 * Call this immediately after `renderer.render(...)` with zero `await`s in between.
	 *
	 * @param {number} [frameIndex] - 0-based output frame index (defaults to auto-incrementing counter).
	 * @param {boolean} [forceKeyFrame=false] - Force an IDR keyframe (e.g. on camera cuts).
	 */
	captureFrameSync( frameIndex = this._frameCount, forceKeyFrame = false ) {

		if ( this._encErr ) throw this._encErr;

		const t0 = performance.now();
		const durUs = Math.round( 1_000_000 / this.fps );
		const tsUs = Math.round( ( frameIndex * 1_000_000 ) / this.fps );

		const vf = new VideoFrame( this.canvas, {
			timestamp: tsUs,
			duration: durUs
		} );

		if ( this._colorSpace === null && vf.colorSpace ) {

			this._colorSpace = {
				primaries: vf.colorSpace.primaries,
				transfer: vf.colorSpace.transfer,
				matrix: vf.colorSpace.matrix,
				fullRange: vf.colorSpace.fullRange
			};

		}

		const isKey = forceKeyFrame || ( frameIndex % this.keyFrameInterval === 0 );
		this._encoder.encode( vf, { keyFrame: isKey } );
		vf.close();

		this._frameCount = Math.max( this._frameCount + 1, frameIndex + 1 );
		this._frameGrabMs += performance.now() - t0;

	}

	/**
	 * High-level render-and-record loop that guarantees correct async/sync ordering.
	 *
	 * @param {Object} params - Loop callbacks and frame range.
	 * @param {number} params.startFrame - First scene frame index (inclusive).
	 * @param {number} params.count - Number of frames to record.
	 * @param {function(number): (Promise<void>|void)} [params.prepareFrame] - Async prep run BEFORE backpressure and drawing (e.g. lazy scene load).
	 * @param {function(number): (boolean|void)} params.renderFrameSync - Synchronous draw call; return `true` to force a keyframe (e.g. camera cut).
	 * @return {Promise<Object>} Complete recording statistics.
	 */
	async recordFrames( { startFrame, count, prepareFrame, renderFrameSync } ) {

		if ( ! this._encoder ) await this.init();

		this._startTime = performance.now();

		for ( let k = 0; k < count; k ++ ) {

			const sceneFrame = startFrame + k;

			if ( prepareFrame ) {

				await prepareFrame( sceneFrame );

			}

			await this.waitForQueue();

			const t0 = performance.now();
			const forceKey = renderFrameSync( sceneFrame ) === true;
			this._renderMs += performance.now() - t0;

			this.captureFrameSync( k, forceKey );

		}

		return await this.finish();

	}

	/**
	 * Flushes the encoder, closes it, and waits for all encoded batches to finish uploading.
	 *
	 * @return {Promise<Object>} Recording telemetry summary.
	 */
	async finish() {

		const tFlush0 = performance.now();

		if ( this._encoder ) {

			await this._encoder.flush();
			this._encoder.close();
			this._encoder = null;

		}

		if ( this._encErr ) throw this._encErr;

		this._flushBatch();
		await this._sendChain;

		this._flushAndSendMs = performance.now() - tFlush0;
		const totalMs = performance.now() - this._startTime;

		return {
			frames: this._frameCount,
			encodedChunks: this._encodedChunks,
			encodedBytes: this._encodedBytes,
			initMs: this._initMs,
			totalMs,
			fps: this._frameCount > 0 ? ( this._frameCount / totalMs ) * 1000 : 0,
			renderMs: this._renderMs,
			frameGrabMs: this._frameGrabMs,
			queueWaitMs: this._queueWaitMs,
			postTimeMs: this._postTimeMs,
			flushAndSendMs: this._flushAndSendMs,
			colorSpace: this._colorSpace,
			hardwareAcceleration: this.hardwareAcceleration
		};

	}

	/**
	 * Flushes accumulated Annex-B chunks in strict sequence order.
	 *
	 * @private
	 */
	_flushBatch() {

		if ( this._batch.length === 0 ) return;

		const parts = this._batch;
		const total = this._batchLen;
		this._batch = [];
		this._batchLen = 0;

		const merged = new Uint8Array( total );
		let offset = 0;

		for ( let i = 0; i < parts.length; i ++ ) {

			merged.set( parts[ i ], offset );
			offset += parts[ i ].byteLength;

		}

		const seq = this._seq ++;

		this._sendChain = this._sendChain.then( async () => {

			const t0 = performance.now();

			if ( this.onBatch ) {

				await this.onBatch( merged, seq );

			} else if ( this.ingestUrl ) {

				const res = await fetch( this.ingestUrl, {
					method: 'POST',
					headers: {
						'x-seq': String( seq ),
						'content-type': 'application/octet-stream'
					},
					body: merged
				} );

				if ( ! res.ok ) {

					throw new Error( `Rusty3JS.WebCodecsRecorder: ingest POST seq=${ seq } failed (${ res.status }): ${ await res.text() }` );

				}

			}

			this._postTimeMs += performance.now() - t0;

		} );

	}

}

export { WebCodecsRecorder };
