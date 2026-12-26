const _clocks = new WeakMap();

// The noise of the screen-space effects repeats after 6, 4 or 64 frames.
const NOISE_PERIOD = 192;

// Above every number the frame counter of an animation loop reaches in an hour.
const FIRST_FRAME = NOISE_PERIOD * 2048;

/**
 * Tells the node system of a `WebGPURenderer` which moment of a video is rendered.
 *
 * The renderer counts frames with `requestAnimationFrame()`. Passes, shadow maps, reflections and
 * skeletons are updated once per counted frame, so several renders between two ticks of the display
 * show the picture of the first one. The noise of screen-space effects and the TSL nodes `time` and
 * `deltaTime` follow the same clock, so a frame never looked the same twice.
 *
 * Inside `run()` every `set()` starts a new frame at the given time. Afterwards the renderer counts
 * on as before.
 *
 * ```js
 * FrameClock.of( renderer ).run( ( clock ) => {
 *
 * 	clock.set( frame / fps, 1 / fps, frame );
 * 	renderPipeline.render();
 *
 * } );
 * ```
 *
 * @three_import import { FrameClock } from 'three/addons/offline/FrameClock.js';
 */
class FrameClock {

	/**
	 * Constructs a new frame clock. Use `FrameClock.of()`, a renderer must have one clock only.
	 *
	 * @param {WebGPURenderer} renderer - The renderer.
	 */
	constructor( renderer ) {

		/**
		 * The renderer.
		 *
		 * @type {WebGPURenderer}
		 */
		this.renderer = renderer;

		this._depth = 0;
		this._last = 0;
		this._frameId = 0;
		this._time = 0;
		this._deltaTime = 0;

	}

	/**
	 * Returns the clock of a renderer.
	 *
	 * @param {WebGPURenderer} renderer - The renderer.
	 * @return {FrameClock} The clock.
	 */
	static of( renderer ) {

		let clock = _clocks.get( renderer );

		if ( clock === undefined ) {

			clock = new FrameClock( renderer );
			_clocks.set( renderer, clock );

		}

		return clock;

	}

	/**
	 * Takes over the frame counter of the renderer while a function runs. Calls can be nested.
	 *
	 * @param {function(FrameClock): any} callback - The function, sync or async.
	 * @return {any} What the function returns.
	 */
	run( callback ) {

		this._enter();

		let result;

		try {

			result = callback( this );

		} catch ( error ) {

			this._leave();

			throw error;

		}

		if ( result && typeof result.then === 'function' ) return result.finally( () => this._leave() );

		this._leave();

		return result;

	}

	_enter() {

		// The first render starts the animation loop, which counts a frame at once. In the middle of our first frame that
		// would make the second one look like a part of it.
		if ( this.renderer._animation ) this.renderer._animation.start();

		const nodeFrame = this._getNodeFrame();

		if ( this._depth ++ === 0 && nodeFrame !== null ) {

			this._frameId = nodeFrame.frameId;
			this._time = nodeFrame.time;
			this._deltaTime = nodeFrame.deltaTime;

		}

	}

	/**
	 * Starts a new frame.
	 *
	 * @param {number} time - The time in seconds.
	 * @param {number} deltaTime - The seconds since the previous frame.
	 * @param {number} index - The number of the frame. The same number gives the same noise.
	 */
	set( time, deltaTime, index ) {

		const nodeFrame = this._getNodeFrame();

		if ( nodeFrame === null ) return;

		let frameId = FIRST_FRAME + Math.floor( index );

		if ( frameId <= this._last ) frameId += Math.ceil( ( this._last + 1 - frameId ) / NOISE_PERIOD ) * NOISE_PERIOD;

		this._last = frameId;

		nodeFrame.frameId = frameId;
		nodeFrame.time = time;
		nodeFrame.deltaTime = deltaTime;

	}

	_leave() {

		const nodeFrame = this._getNodeFrame();

		if ( -- this._depth === 0 && nodeFrame !== null ) {

			nodeFrame.frameId = this._frameId;
			nodeFrame.time = this._time;
			nodeFrame.deltaTime = this._deltaTime;

		}

	}

	_getNodeFrame() {

		const nodes = this.renderer._nodes;

		return nodes ? nodes.nodeFrame : null;

	}

}

export { FrameClock };
