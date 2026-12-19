/**
 * Drop-in Studio Timeline Scrubber & NLE J-K-L Shuttle Widget (`TimelineWidget`)
 * for Rusty3JS interactive and headless cinema pipelines.
 *
 * Provides:
 * - {@link formatSMPTE} for exact non-drop-frame `HH:MM:SS:FF` SMPTE timecode formatting.
 * - {@link TimelineController}, a pure, zero-DOM deterministic playback, shot-navigation,
 *   and NLE J-K-L shuttle state machine that runs identically in Node and browsers.
 * - {@link createStudioTimeline}, a browser DOM builder that mounts a sleek dark
 *   glassmorphic bottom-bar NLE scrubber (auto-hiding in `?headless=1`, `?hud=0`, or
 *   `navigator.webdriver` environments, and degrading safely to a non-DOM controller handle
 *   in Node).
 *
 * @module TimelineWidget
 */

const DEFAULT_TOTAL_FRAMES = 120;
const DEFAULT_FPS = 30;
const PLAYHEAD_EPSILON = 1e-9;
const STYLE_ELEMENT_ID = 'rusty3js-timeline-widget-styles';

const _SHUTTLE_FORWARD_RATES = /*@__PURE__*/ Object.freeze( [ 1, 2, 4 ] );
const _SHUTTLE_REVERSE_RATES = /*@__PURE__*/ Object.freeze( [ - 1, - 2, - 4 ] );

const _DEFAULT_SHOT_PALETTE = /*@__PURE__*/ Object.freeze( [
	'#3b82f6',
	'#10b981',
	'#f59e0b',
	'#8b5cf6',
	'#ec4899',
	'#06b6d4',
	'#f97316',
	'#14b8a6'
] );

/**
 * Zero-pads a non-negative integer to at least two digits.
 *
 * @private
 * @param {number} value - Non-negative integer.
 * @return {string} Zero-padded string.
 */
function _pad2( value ) {

	return value < 10 ? '0' + value : String( value );

}

/**
 * Clamps a numeric value to `[ min, max ]`.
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
 * Formats a playback rate into a compact NLE multiplier label (e.g. `'1x'`, `'-2x'`).
 *
 * @private
 * @param {number} rate - Playback speed multiplier.
 * @return {string} Formatted rate label.
 */
function _formatRate( rate ) {

	const rounded = Math.round( rate * 100 ) / 100;
	return `${ rounded }x`;

}

/**
 * Returns a safe semi-transparent background tint for any valid CSS color string.
 *
 * @private
 * @param {string} color - CSS color string (hex, rgb, hsl, or named).
 * @return {string} Translucent CSS color string.
 */
function _tintColor( color ) {

	if ( typeof color !== 'string' ) return 'rgba(255,255,255,0.08)';

	const trimmed = color.trim();

	if ( /^#[0-9a-fA-F]{6}$/.test( trimmed ) ) {

		return `${ trimmed }38`;

	}

	if ( /^#[0-9a-fA-F]{3}$/.test( trimmed ) ) {

		const r = trimmed[ 1 ];
		const g = trimmed[ 2 ];
		const b = trimmed[ 3 ];
		return `#${ r }${ r }${ g }${ g }${ b }${ b }38`;

	}

	return 'rgba(255,255,255,0.08)';

}

/**
 * Formats a zero-based frame index as an exact non-drop-frame `HH:MM:SS:FF` SMPTE timecode.
 * Negative or non-finite frame indices clamp safely to `'00:00:00:00'`.
 *
 * @param {number} frameIndex - Zero-based frame index.
 * @param {number} [fps=30] - Frame rate in frames per second.
 * @return {string} Formatted `'HH:MM:SS:FF'` SMPTE timecode string.
 */
function formatSMPTE( frameIndex, fps = DEFAULT_FPS ) {

	const rate = ( typeof fps === 'number' && Number.isFinite( fps ) && fps > 0 )
		? Math.max( 1, Math.round( fps ) )
		: DEFAULT_FPS;

	const safeFrame = ( typeof frameIndex === 'number' && Number.isFinite( frameIndex ) && frameIndex > 0 )
		? Math.floor( frameIndex )
		: 0;

	const ff = safeFrame % rate;
	const totalSeconds = Math.floor( safeFrame / rate );
	const ss = totalSeconds % 60;
	const totalMinutes = Math.floor( totalSeconds / 60 );
	const mm = totalMinutes % 60;
	const hh = Math.floor( totalMinutes / 60 );

	return `${ _pad2( hh ) }:${ _pad2( mm ) }:${ _pad2( ss ) }:${ _pad2( ff ) }`;

}

/**
 * Normalizes a shot array into chronologically sorted shot descriptors alongside
 * effective inclusive end-frame bounds (supporting both inclusive `[ start, end ]`
 * and half-open contiguous `[ start, nextStart )` conventions seamlessly).
 *
 * @private
 * @param {Array<Object>} rawShots - Raw shot definitions.
 * @param {number} totalFrames - Total frame count on the timeline.
 * @return {{ shots: Array<Object>, effectiveEnds: Array<number> }} Normalized shots and inclusive end bounds.
 */
function _normalizeShots( rawShots, totalFrames ) {

	if ( ! Array.isArray( rawShots ) || rawShots.length === 0 ) {

		return { shots: [], effectiveEnds: [] };

	}

	const entries = [];

	for ( let i = 0; i < rawShots.length; i ++ ) {

		const raw = rawShots[ i ];

		if ( ! raw || typeof raw !== 'object' ) continue;

		const rawStart = typeof raw.startFrame === 'number' && Number.isFinite( raw.startFrame )
			? Math.max( 0, Math.floor( raw.startFrame ) )
			: 0;

		let rawEnd;

		if ( typeof raw.endFrame === 'number' && Number.isFinite( raw.endFrame ) ) {

			rawEnd = Math.max( rawStart, Math.floor( raw.endFrame ) );

		} else if ( typeof raw.durationFrames === 'number' && Number.isFinite( raw.durationFrames ) && raw.durationFrames > 0 ) {

			rawEnd = rawStart + Math.floor( raw.durationFrames ) - 1;

		} else {

			rawEnd = Math.max( rawStart, totalFrames - 1 );

		}

		const id = ( raw.id !== undefined && raw.id !== null && String( raw.id ).length > 0 )
			? String( raw.id )
			: `shot_${ i + 1 }`;

		const label = ( typeof raw.label === 'string' && raw.label.length > 0 )
			? raw.label
			: id;

		const color = ( typeof raw.color === 'string' && raw.color.length > 0 )
			? raw.color
			: _DEFAULT_SHOT_PALETTE[ i % _DEFAULT_SHOT_PALETTE.length ];

		entries.push( {
			order: i,
			shot: {
				id,
				startFrame: rawStart,
				endFrame: rawEnd,
				label,
				color
			}
		} );

	}

	entries.sort( ( a, b ) => {

		if ( a.shot.startFrame !== b.shot.startFrame ) {

			return a.shot.startFrame - b.shot.startFrame;

		}

		return a.order - b.order;

	} );

	const shots = [];
	const effectiveEnds = [];
	const maxTimelineFrame = Math.max( 0, totalFrames - 1 );

	for ( let i = 0; i < entries.length; i ++ ) {

		const shot = entries[ i ].shot;
		const nextShot = i + 1 < entries.length ? entries[ i + 1 ].shot : null;
		let effectiveEnd = shot.endFrame;

		if ( nextShot !== null && nextShot.startFrame === shot.endFrame && shot.endFrame > shot.startFrame ) {

			effectiveEnd = shot.endFrame - 1;

		} else if ( shot.endFrame >= totalFrames && shot.endFrame > shot.startFrame ) {

			effectiveEnd = maxTimelineFrame;

		}

		if ( effectiveEnd > maxTimelineFrame ) {

			effectiveEnd = maxTimelineFrame;

		}

		if ( effectiveEnd < shot.startFrame ) {

			effectiveEnd = shot.startFrame;

		}

		shots.push( shot );
		effectiveEnds.push( effectiveEnd );

	}

	return { shots, effectiveEnds };

}

/**
 * Pure, DOM-free timeline controller implementing deterministic fractional playhead
 * accumulation, shot navigation, clamping/looping, and NLE J-K-L shuttle controls.
 *
 * Safe to instantiate and drive identically in Node.js and browser environments.
 */
class TimelineController {

	/**
	 * Creates a new `TimelineController`.
	 *
	 * @param {Object} [options={}] - Controller configuration options.
	 * @param {number} [options.totalFrames=120] - Total frames on the timeline (minimum `1`).
	 * @param {number} [options.fps=30] - Timeline frame rate in frames per second.
	 * @param {boolean} [options.loop=true] - Whether playback, stepping, and shot navigation wrap at boundaries.
	 * @param {Array<{ id: string, startFrame: number, endFrame: number, label?: string, color?: string }>} [options.shots=[]] - Shot segments.
	 * @param {number} [options.initialFrame=0] - Initial frame index.
	 * @param {Function} [options.onSeek=null] - Callback `( frame, timeSeconds, activeShot ) => void` invoked when integer frame changes.
	 * @param {Function} [options.onPlayStateChange=null] - Callback `( playing, playbackRate ) => void` invoked on play/pause/rate transitions.
	 */
	constructor( options = {} ) {

		const opts = ( options && typeof options === 'object' ) ? options : {};

		/**
		 * Total frame count on the timeline (`>= 1`).
		 *
		 * @type {number}
		 */
		this.totalFrames = ( typeof opts.totalFrames === 'number' && Number.isFinite( opts.totalFrames ) && opts.totalFrames >= 1 )
			? Math.floor( opts.totalFrames )
			: DEFAULT_TOTAL_FRAMES;

		/**
		 * Timeline frame rate in frames per second.
		 *
		 * @type {number}
		 */
		this.fps = ( typeof opts.fps === 'number' && Number.isFinite( opts.fps ) && opts.fps > 0 )
			? opts.fps
			: DEFAULT_FPS;

		/**
		 * Whether playback and stepping wrap seamlessly at timeline bounds.
		 *
		 * @type {boolean}
		 */
		this.loop = opts.loop !== undefined ? Boolean( opts.loop ) : true;

		/**
		 * Normalized chronological list of shot segments.
		 *
		 * @type {Array<{ id: string, startFrame: number, endFrame: number, label: string, color: string }>}
		 */
		this.shots = [];

		/**
		 * Internal inclusive end-frame bounds corresponding to `this.shots`.
		 *
		 * @private
		 * @type {Array<number>}
		 */
		this._shotEffectiveEnds = [];

		const normalized = _normalizeShots( opts.shots, this.totalFrames );
		this.shots = normalized.shots;
		this._shotEffectiveEnds = normalized.effectiveEnds;

		const rawInitial = ( typeof opts.initialFrame === 'number' && Number.isFinite( opts.initialFrame ) )
			? Math.round( opts.initialFrame )
			: 0;

		/**
		 * Current integer frame index in `[ 0, totalFrames - 1 ]`.
		 *
		 * @type {number}
		 */
		this.currentFrame = _clamp( rawInitial, 0, this.totalFrames - 1 );

		/**
		 * Internal fractional playhead position for sub-frame `advance( dt )` accumulation.
		 *
		 * @private
		 * @type {number}
		 */
		this._playhead = this.currentFrame;

		/**
		 * Whether the timeline is currently playing.
		 *
		 * @type {boolean}
		 */
		this.playing = false;

		/**
		 * Current playback speed multiplier (e.g. `-4`, `-2`, `-1`, `1`, `2`, `4`).
		 *
		 * @type {number}
		 */
		this.playbackRate = 1;

		/**
		 * User seek callback.
		 *
		 * @private
		 * @type {?Function}
		 */
		this._onSeek = typeof opts.onSeek === 'function' ? opts.onSeek : null;

		/**
		 * User play-state change callback.
		 *
		 * @private
		 * @type {?Function}
		 */
		this._onPlayStateChange = typeof opts.onPlayStateChange === 'function' ? opts.onPlayStateChange : null;

		/**
		 * Internal subscribers notified on any controller state change.
		 *
		 * @private
		 * @type {Set<Function>}
		 */
		this._subscribers = new Set();

	}

	/**
	 * Registers a listener invoked whenever timeline state changes.
	 *
	 * @param {Function} listener - Callback receiving `( state, reason )`.
	 * @return {Function} Unsubscribe function.
	 */
	subscribe( listener ) {

		if ( typeof listener !== 'function' ) return () => {};

		this._subscribers.add( listener );

		return () => {

			this._subscribers.delete( listener );

		};

	}

	/**
	 * Notifies internal subscribers of a state mutation.
	 *
	 * @private
	 * @param {string} reason - Change category (`'seek'`, `'playState'`, `'shots'`, `'config'`).
	 */
	_notifySubscribers( reason ) {

		if ( this._subscribers.size === 0 ) return;

		const state = this.getState();

		for ( const listener of this._subscribers ) {

			listener( state, reason );

		}

	}

	/**
	 * Updates the `onSeek` listener safely.
	 *
	 * @private
	 */
	_emitSeek() {

		if ( this._onSeek !== null ) {

			const timeSeconds = this.currentFrame / this.fps;
			const activeShot = this.getActiveShot( this.currentFrame );
			this._onSeek( this.currentFrame, timeSeconds, activeShot );

		}

	}

	/**
	 * Emits `onPlayStateChange` when registered.
	 *
	 * @private
	 */
	_emitPlayStateChange() {

		if ( this._onPlayStateChange !== null ) {

			this._onPlayStateChange( this.playing, this.playbackRate );

		}

	}

	/**
	 * Replaces the shot list and recomputes shot boundaries.
	 *
	 * @param {Array<{ id: string, startFrame: number, endFrame: number, label?: string, color?: string }>} shots - New shot segments.
	 * @return {Array<Object>} Normalized shot array.
	 */
	setShots( shots ) {

		const normalized = _normalizeShots( shots, this.totalFrames );
		this.shots = normalized.shots;
		this._shotEffectiveEnds = normalized.effectiveEnds;
		this._notifySubscribers( 'shots' );

		return this.shots;

	}

	/**
	 * Enables or disables timeline looping.
	 *
	 * @param {boolean} loop - Whether playback and stepping should loop.
	 * @return {boolean} Updated loop setting.
	 */
	setLoop( loop ) {

		const nextLoop = Boolean( loop );

		if ( this.loop !== nextLoop ) {

			this.loop = nextLoop;
			this._notifySubscribers( 'config' );

		}

		return this.loop;

	}

	/**
	 * Updates total frame count, clamping the current frame if necessary.
	 *
	 * @param {number} totalFrames - Positive integer frame count.
	 * @return {number} Updated total frame count.
	 */
	setTotalFrames( totalFrames ) {

		if ( typeof totalFrames !== 'number' || ! Number.isFinite( totalFrames ) || totalFrames < 1 ) {

			return this.totalFrames;

		}

		const nextTotal = Math.floor( totalFrames );
		const prevFrame = this.currentFrame;

		this.totalFrames = nextTotal;

		const normalized = _normalizeShots( this.shots, this.totalFrames );
		this.shots = normalized.shots;
		this._shotEffectiveEnds = normalized.effectiveEnds;

		const clampedFrame = _clamp( this.currentFrame, 0, this.totalFrames - 1 );

		if ( clampedFrame !== prevFrame ) {

			this.currentFrame = clampedFrame;
			this._playhead = clampedFrame;
			this._emitSeek();

		}

		this._notifySubscribers( 'config' );
		return this.totalFrames;

	}

	/**
	 * Seeks immediately to `frameIndex`, clamping to `[ 0, totalFrames - 1 ]` and
	 * resetting sub-frame playhead accumulation. Emits `onSeek` if the integer frame changes.
	 *
	 * @param {number} frameIndex - Target frame index.
	 * @return {number} Resulting integer `currentFrame`.
	 */
	seek( frameIndex ) {

		if ( typeof frameIndex !== 'number' || ! Number.isFinite( frameIndex ) ) {

			return this.currentFrame;

		}

		const target = _clamp( Math.round( frameIndex ), 0, this.totalFrames - 1 );
		const normalizedTarget = target === 0 ? 0 : target;
		const changed = normalizedTarget !== this.currentFrame;

		this.currentFrame = normalizedTarget;
		this._playhead = normalizedTarget;

		if ( changed ) {

			this._emitSeek();
			this._notifySubscribers( 'seek' );

		}

		return this.currentFrame;

	}

	/**
	 * Seeks to the nearest frame corresponding to `timeSeconds` (`Math.round( timeSeconds * fps )`).
	 *
	 * @param {number} timeSeconds - Target timeline time in seconds.
	 * @return {number} Resulting integer `currentFrame`.
	 */
	seekTime( timeSeconds ) {

		if ( typeof timeSeconds !== 'number' || ! Number.isFinite( timeSeconds ) ) {

			return this.currentFrame;

		}

		return this.seek( Math.round( timeSeconds * this.fps ) );

	}

	/**
	 * Steps the playhead by `deltaFrames` frames, wrapping when `loop === true`
	 * or clamping to `[ 0, totalFrames - 1 ]` when `loop === false`.
	 *
	 * @param {number} deltaFrames - Signed integer frame delta (e.g. `-1`, `+1`).
	 * @return {number} Resulting integer `currentFrame`.
	 */
	step( deltaFrames ) {

		if ( typeof deltaFrames !== 'number' || ! Number.isFinite( deltaFrames ) ) {

			return this.currentFrame;

		}

		const delta = Math.trunc( deltaFrames );
		let target = this.currentFrame + delta;

		if ( this.loop ) {

			target = ( ( target % this.totalFrames ) + this.totalFrames ) % this.totalFrames;

		} else {

			target = _clamp( target, 0, this.totalFrames - 1 );

		}

		return this.seek( target );

	}

	/**
	 * Jumps to the start frame of the next shot in chronological order.
	 * Wraps to the first shot when `loop === true`; stays put at the last shot otherwise.
	 *
	 * @return {?{ shot: Object, shotIndex: number, localFrame: number, shotProgress: number }} Resulting active shot or `null`.
	 */
	nextShot() {

		if ( this.shots.length === 0 ) return null;

		const active = this.getActiveShot( this.currentFrame );

		if ( active !== null ) {

			let nextIndex = active.shotIndex + 1;

			if ( nextIndex >= this.shots.length ) {

				if ( ! this.loop ) return active;
				nextIndex = 0;

			}

			this.seek( this.shots[ nextIndex ].startFrame );
			return this.getActiveShot( this.currentFrame );

		}

		for ( let i = 0; i < this.shots.length; i ++ ) {

			if ( this.shots[ i ].startFrame > this.currentFrame ) {

				this.seek( this.shots[ i ].startFrame );
				return this.getActiveShot( this.currentFrame );

			}

		}

		if ( this.loop ) {

			this.seek( this.shots[ 0 ].startFrame );
			return this.getActiveShot( this.currentFrame );

		}

		return null;

	}

	/**
	 * Jumps to the start frame of the previous shot in chronological order.
	 * Wraps to the last shot when `loop === true`; clamps to the first shot otherwise.
	 *
	 * @return {?{ shot: Object, shotIndex: number, localFrame: number, shotProgress: number }} Resulting active shot or `null`.
	 */
	prevShot() {

		if ( this.shots.length === 0 ) return null;

		const active = this.getActiveShot( this.currentFrame );

		if ( active !== null ) {

			let prevIndex = active.shotIndex - 1;

			if ( prevIndex < 0 ) {

				if ( ! this.loop ) {

					this.seek( this.shots[ 0 ].startFrame );
					return this.getActiveShot( this.currentFrame );

				}

				prevIndex = this.shots.length - 1;

			}

			this.seek( this.shots[ prevIndex ].startFrame );
			return this.getActiveShot( this.currentFrame );

		}

		for ( let i = this.shots.length - 1; i >= 0; i -- ) {

			if ( this.shots[ i ].startFrame < this.currentFrame ) {

				this.seek( this.shots[ i ].startFrame );
				return this.getActiveShot( this.currentFrame );

			}

		}

		if ( this.loop ) {

			this.seek( this.shots[ this.shots.length - 1 ].startFrame );
			return this.getActiveShot( this.currentFrame );

		}

		this.seek( this.shots[ 0 ].startFrame );
		return this.getActiveShot( this.currentFrame );

	}

	/**
	 * Jumps directly to the start frame of a shot specified by string `id` or numeric `shotIndex`.
	 *
	 * @param {(string|number)} shotIdOrIndex - Shot identifier string or zero-based index.
	 * @return {?{ shot: Object, shotIndex: number, localFrame: number, shotProgress: number }} Resolved active shot or `null` if not found.
	 */
	jumpToShot( shotIdOrIndex ) {

		if ( this.shots.length === 0 ) return null;

		let targetShot = null;

		if ( typeof shotIdOrIndex === 'number' ) {

			if ( Number.isInteger( shotIdOrIndex ) && shotIdOrIndex >= 0 && shotIdOrIndex < this.shots.length ) {

				targetShot = this.shots[ shotIdOrIndex ];

			}

		} else if ( typeof shotIdOrIndex === 'string' ) {

			for ( let i = 0; i < this.shots.length; i ++ ) {

				if ( this.shots[ i ].id === shotIdOrIndex ) {

					targetShot = this.shots[ i ];
					break;

				}

			}

		}

		if ( targetShot === null ) return null;

		this.seek( targetShot.startFrame );
		return this.getActiveShot( this.currentFrame );

	}

	/**
	 * Starts or updates playback at `rate` (default `1`). Passing `rate === 0` pauses playback.
	 *
	 * @param {number} [rate=1] - Signed playback speed multiplier.
	 * @return {boolean} Current `playing` state.
	 */
	play( rate = 1 ) {

		if ( typeof rate !== 'number' || ! Number.isFinite( rate ) ) {

			return this.playing;

		}

		if ( rate === 0 ) {

			return this.pause();

		}

		const prevPlaying = this.playing;
		const prevRate = this.playbackRate;

		if ( ( prevRate > 0 && rate < 0 ) || ( prevRate < 0 && rate > 0 ) ) {

			this._playhead = this.currentFrame;

		}

		this.playing = true;
		this.playbackRate = rate;

		if ( ! prevPlaying || prevRate !== rate ) {

			this._emitPlayStateChange();
			this._notifySubscribers( 'playState' );

		}

		return this.playing;

	}

	/**
	 * Pauses playback while preserving the current frame and playback rate.
	 *
	 * @return {boolean} Current `playing` state (`false`).
	 */
	pause() {

		if ( ! this.playing ) return false;

		this.playing = false;
		this._emitPlayStateChange();
		this._notifySubscribers( 'playState' );

		return false;

	}

	/**
	 * Toggles between playing and paused states.
	 *
	 * @return {boolean} Resulting `playing` state.
	 */
	togglePlay() {

		if ( this.playing ) {

			return this.pause();

		}

		const resumeRate = ( typeof this.playbackRate === 'number' && Number.isFinite( this.playbackRate ) && this.playbackRate !== 0 )
			? this.playbackRate
			: 1;

		return this.play( resumeRate );

	}

	/**
	 * NLE `J` shuttle reverse: starts reverse playback at `-1x`, then accelerates
	 * `-1x -> -2x -> -4x` on repeated presses.
	 *
	 * @return {number} Resulting `playbackRate`.
	 */
	shuttleReverse() {

		let nextRate = _SHUTTLE_REVERSE_RATES[ 0 ];

		if ( this.playing && this.playbackRate < 0 ) {

			const idx = _SHUTTLE_REVERSE_RATES.indexOf( this.playbackRate );

			if ( idx >= 0 ) {

				nextRate = _SHUTTLE_REVERSE_RATES[ Math.min( idx + 1, _SHUTTLE_REVERSE_RATES.length - 1 ) ];

			} else if ( this.playbackRate > - 2 ) {

				nextRate = - 2;

			} else {

				nextRate = - 4;

			}

		}

		this.play( nextRate );
		return this.playbackRate;

	}

	/**
	 * NLE `K` shuttle stop: halts playback and resets shuttle rate back to `1x`.
	 *
	 * @return {boolean} Always `false` (`playing`).
	 */
	shuttleStop() {

		const prevPlaying = this.playing;
		const prevRate = this.playbackRate;

		this.playing = false;
		this.playbackRate = 1;
		this._playhead = this.currentFrame;

		if ( prevPlaying || prevRate !== 1 ) {

			this._emitPlayStateChange();
			this._notifySubscribers( 'playState' );

		}

		return false;

	}

	/**
	 * NLE `L` shuttle forward: starts forward playback at `1x`, then accelerates
	 * `1x -> 2x -> 4x` on repeated presses.
	 *
	 * @return {number} Resulting `playbackRate`.
	 */
	shuttleForward() {

		let nextRate = _SHUTTLE_FORWARD_RATES[ 0 ];

		if ( this.playing && this.playbackRate > 0 ) {

			const idx = _SHUTTLE_FORWARD_RATES.indexOf( this.playbackRate );

			if ( idx >= 0 ) {

				nextRate = _SHUTTLE_FORWARD_RATES[ Math.min( idx + 1, _SHUTTLE_FORWARD_RATES.length - 1 ) ];

			} else if ( this.playbackRate < 2 ) {

				nextRate = 2;

			} else {

				nextRate = 4;

			}

		}

		this.play( nextRate );
		return this.playbackRate;

	}

	/**
	 * Advances the internal fractional playhead by `deltaSeconds * fps * playbackRate`.
	 * Wraps seamlessly across `[ 0, totalFrames )` when `loop === true`, or clamps and pauses
	 * cleanly at `0` / `totalFrames - 1` when `loop === false`. Emits `onSeek` only when the
	 * integer `currentFrame` actually changes.
	 *
	 * @param {number} deltaSeconds - Elapsed wall-clock time in seconds (non-positive values are ignored).
	 * @return {number} Resulting integer `currentFrame`.
	 */
	advance( deltaSeconds ) {

		if ( ! this.playing ) return this.currentFrame;
		if ( typeof deltaSeconds !== 'number' || ! Number.isFinite( deltaSeconds ) || deltaSeconds <= 0 ) {

			return this.currentFrame;

		}

		const deltaFrames = deltaSeconds * this.fps * this.playbackRate;
		const prevFrame = this.currentFrame;
		const maxFrame = this.totalFrames - 1;
		let nextPlayhead = this._playhead + deltaFrames;
		let hitBoundaryPause = false;

		if ( this.loop ) {

			nextPlayhead = ( ( nextPlayhead % this.totalFrames ) + this.totalFrames ) % this.totalFrames;

		} else {

			if ( this.playbackRate > 0 && nextPlayhead >= maxFrame - PLAYHEAD_EPSILON ) {

				nextPlayhead = maxFrame;
				hitBoundaryPause = true;

			} else if ( this.playbackRate < 0 && nextPlayhead <= PLAYHEAD_EPSILON ) {

				nextPlayhead = 0;
				hitBoundaryPause = true;

			}

		}

		this._playhead = nextPlayhead;

		let nextFrame;

		if ( this.playbackRate >= 0 ) {

			nextFrame = Math.floor( nextPlayhead + PLAYHEAD_EPSILON ) % this.totalFrames;

		} else {

			nextFrame = Math.ceil( nextPlayhead - PLAYHEAD_EPSILON ) % this.totalFrames;

		}

		if ( nextFrame < 0 ) nextFrame += this.totalFrames;
		if ( ! this.loop ) nextFrame = _clamp( nextFrame, 0, maxFrame );
		if ( nextFrame === 0 ) nextFrame = 0; // normalize -0

		const frameChanged = nextFrame !== prevFrame;

		if ( frameChanged ) {

			this.currentFrame = nextFrame;
			this._emitSeek();

		}

		if ( hitBoundaryPause ) {

			this.playing = false;
			this._emitPlayStateChange();

		}

		if ( frameChanged || hitBoundaryPause ) {

			this._notifySubscribers( hitBoundaryPause ? 'playState' : 'seek' );

		}

		return this.currentFrame;

	}

	/**
	 * Resolves the active shot metadata at `frameIndex` (defaults to `this.currentFrame`).
	 *
	 * @param {number} [frameIndex=this.currentFrame] - Frame index to query.
	 * @return {?{ shot: Object, shotIndex: number, localFrame: number, shotProgress: number }} Active shot metadata or `null`.
	 */
	getActiveShot( frameIndex = this.currentFrame ) {

		if ( this.shots.length === 0 ) return null;
		if ( typeof frameIndex !== 'number' || ! Number.isFinite( frameIndex ) ) return null;

		const intFrame = Math.floor( frameIndex );

		if ( intFrame < 0 || intFrame >= this.totalFrames ) return null;

		for ( let i = 0; i < this.shots.length; i ++ ) {

			const shot = this.shots[ i ];
			const effectiveEnd = this._shotEffectiveEnds[ i ];

			if ( intFrame >= shot.startFrame && intFrame <= effectiveEnd ) {

				const localFrame = intFrame - shot.startFrame;
				const span = effectiveEnd - shot.startFrame;
				const shotProgress = span > 0 ? _clamp( localFrame / span, 0, 1 ) : 0;

				return {
					shot,
					shotIndex: i,
					localFrame,
					shotProgress
				};

			}

		}

		return null;

	}

	/**
	 * Returns a complete immutable snapshot of the current timeline controller state.
	 *
	 * @return {{
	 *   currentFrame: number,
	 *   totalFrames: number,
	 *   fps: number,
	 *   timeSeconds: number,
	 *   timecode: string,
	 *   playing: boolean,
	 *   playbackRate: number,
	 *   loop: boolean,
	 *   activeShot: ?{ shot: Object, shotIndex: number, localFrame: number, shotProgress: number }
	 * }} Current timeline state snapshot.
	 */
	getState() {

		return {
			currentFrame: this.currentFrame,
			totalFrames: this.totalFrames,
			fps: this.fps,
			timeSeconds: this.currentFrame / this.fps,
			timecode: formatSMPTE( this.currentFrame, this.fps ),
			playing: this.playing,
			playbackRate: this.playbackRate,
			loop: this.loop,
			activeShot: this.getActiveShot( this.currentFrame )
		};

	}

	/**
	 * Pure NLE keyboard shortcut router.
	 *
	 * Supported bindings:
	 * - `' '` -> `togglePlay()`
	 * - `'j'` / `'J'` -> `shuttleReverse()`
	 * - `'k'` / `'K'` -> `shuttleStop()`
	 * - `'l'` / `'L'` -> `shuttleForward()`
	 * - `'ArrowLeft'` / `','` -> `step( -1 )`
	 * - `'ArrowRight'` / `'.'` -> `step( +1 )`
	 * - `'Home'` -> `seek( 0 )`
	 * - `'End'` -> `seek( totalFrames - 1 )`
	 * - `'['` -> `prevShot()`
	 * - `']'` -> `nextShot()`
	 *
	 * @param {string} key - Keyboard event `key` value.
	 * @param {Object} [options={}] - Optional modifier flags (`ctrlKey`, `metaKey`, `altKey`, `shiftKey`).
	 * @return {boolean} `true` when the key was handled, `false` otherwise.
	 */
	handleKey( key, options = {} ) {

		if ( typeof key !== 'string' ) return false;

		if ( options && ( options.ctrlKey || options.metaKey || options.altKey ) ) {

			return false;

		}

		switch ( key ) {

			case ' ':
				this.togglePlay();
				return true;

			case 'j':
			case 'J':
				this.shuttleReverse();
				return true;

			case 'k':
			case 'K':
				this.shuttleStop();
				return true;

			case 'l':
			case 'L':
				this.shuttleForward();
				return true;

			case 'ArrowLeft':
			case ',':
				this.step( - 1 );
				return true;

			case 'ArrowRight':
			case '.':
				this.step( 1 );
				return true;

			case 'Home':
				this.seek( 0 );
				return true;

			case 'End':
				this.seek( this.totalFrames - 1 );
				return true;

			case '[':
				this.prevShot();
				return true;

			case ']':
				this.nextShot();
				return true;

			default:
				return false;

		}

	}

}

/**
 * Detects whether the widget should auto-hide for headless capture or HUD-less URLs
 * (`?headless=1`, `?hud=0`, or `navigator.webdriver === true`).
 *
 * @private
 * @param {Object} options - Studio timeline options.
 * @return {boolean} `true` when the widget should stay unmounted and hidden.
 */
function _shouldAutoHideHeadless( options ) {

	if ( options && options.autoHideHeadless === false ) return false;

	try {

		if ( typeof navigator !== 'undefined' && navigator !== null && navigator.webdriver === true ) {

			return true;

		}

	} catch ( _err ) {}

	try {

		const search = ( options && typeof options.search === 'string' )
			? options.search
			: ( typeof location !== 'undefined' && location !== null && typeof location.search === 'string' ? location.search : '' );

		if ( search.length > 0 ) {

			const params = new URLSearchParams( search );

			if ( params.get( 'headless' ) === '1' || params.get( 'hud' ) === '0' ) {

				return true;

			}

		}

	} catch ( _err ) {}

	return false;

}

/**
 * Returns `true` when a DOM event target is an editable form control whose text input
 * should not be intercepted by timeline hotkeys.
 *
 * @private
 * @param {any} target - Event target node.
 * @return {boolean} Whether the target is editable.
 */
function _isEditableTarget( target ) {

	if ( ! target || typeof target !== 'object' ) return false;

	const tag = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : '';

	if ( tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' ) return true;
	if ( target.isContentEditable === true ) return true;

	return false;

}

/**
 * Injects scoped dark glassmorphic CSS styles once into `document.head`.
 *
 * @private
 */
function _ensureWidgetStyles() {

	if ( typeof document === 'undefined' || ! document.head ) return;
	if ( typeof document.getElementById === 'function' && document.getElementById( STYLE_ELEMENT_ID ) ) return;

	const style = document.createElement( 'style' );
	style.id = STYLE_ELEMENT_ID;
	style.textContent = [
		'.r3j-tl-bar{',
		'position:fixed;bottom:14px;left:50%;transform:translateX(-50%);',
		'width:min(860px,calc(100vw - 28px));box-sizing:border-box;',
		'padding:9px 13px 10px;border-radius:12px;',
		'background:rgba(11,14,21,0.86);color:#e6ebf2;',
		'border:1px solid rgba(255,255,255,0.13);',
		'box-shadow:0 12px 36px rgba(0,0,0,0.55),inset 0 1px 0 rgba(255,255,255,0.06);',
		'backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);',
		'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;',
		'font-size:12px;line-height:1.2;user-select:none;z-index:9999;',
		'display:flex;flex-direction:column;gap:8px;',
		'}',
		'.r3j-tl-bar *{box-sizing:border-box;}',
		'.r3j-tl-track{',
		'position:relative;width:100%;height:22px;border-radius:6px;',
		'background:rgba(255,255,255,0.06);',
		'border:1px solid rgba(255,255,255,0.09);',
		'cursor:pointer;touch-action:none;overflow:visible;',
		'}',
		'.r3j-tl-segments{',
		'position:absolute;inset:0;border-radius:5px;overflow:hidden;pointer-events:none;',
		'}',
		'.r3j-tl-seg{',
		'position:absolute;top:0;bottom:0;display:flex;align-items:center;',
		'padding:0 6px;font-size:10px;font-weight:600;letter-spacing:0.02em;',
		'color:rgba(241,245,249,0.84);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;',
		'border-bottom:2px solid transparent;transition:filter 0.12s ease,opacity 0.12s ease;',
		'}',
		'.r3j-tl-seg.is-active{filter:brightness(1.28);color:#ffffff;}',
		'.r3j-tl-progress{',
		'position:absolute;top:0;left:0;bottom:0;pointer-events:none;border-radius:5px 0 0 5px;',
		'background:linear-gradient(90deg,rgba(59,130,246,0.34),rgba(96,165,250,0.52));',
		'}',
		'.r3j-tl-ticks{position:absolute;inset:0;pointer-events:none;}',
		'.r3j-tl-tick{',
		'position:absolute;top:0;bottom:0;width:1px;background:rgba(255,255,255,0.35);',
		'box-shadow:0 0 2px rgba(0,0,0,0.75);',
		'}',
		'.r3j-tl-playhead{',
		'position:absolute;top:-3px;bottom:-3px;width:2px;margin-left:-1px;',
		'background:#f43f5e;box-shadow:0 0 8px rgba(244,63,94,0.85);',
		'pointer-events:none;border-radius:1px;',
		'}',
		'.r3j-tl-playhead::before{',
		'content:"";position:absolute;top:-3px;left:50%;transform:translateX(-50%);',
		'width:9px;height:7px;background:#fb7185;border:1px solid #fff;',
		'border-radius:2px 2px 4px 4px;',
		'}',
		'.r3j-tl-row{',
		'display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;',
		'}',
		'.r3j-tl-group{display:flex;align-items:center;gap:5px;flex-wrap:wrap;}',
		'.r3j-tl-btn{',
		'appearance:none;border:1px solid rgba(255,255,255,0.14);',
		'background:rgba(255,255,255,0.06);color:#dce3ee;',
		'height:26px;min-width:28px;padding:0 8px;border-radius:6px;',
		'font-size:11px;font-weight:600;cursor:pointer;',
		'display:inline-flex;align-items:center;justify-content:center;gap:4px;',
		'transition:background 0.12s ease,border-color 0.12s ease,color 0.12s ease;',
		'}',
		'.r3j-tl-btn:hover{background:rgba(255,255,255,0.14);color:#ffffff;}',
		'.r3j-tl-btn:disabled{opacity:0.38;cursor:default;}',
		'.r3j-tl-btn.is-active{background:#2563eb;border-color:#60a5fa;color:#ffffff;}',
		'.r3j-tl-btn.is-reverse{background:#be123c;border-color:#fb7185;color:#ffffff;}',
		'.r3j-tl-pill{',
		'display:inline-flex;align-items:center;gap:6px;',
		'height:26px;padding:0 10px;border-radius:999px;',
		'background:rgba(255,255,255,0.07);border:1px solid rgba(255,255,255,0.12);',
		'color:#e2e8f0;font-size:11px;font-weight:600;max-width:210px;',
		'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;',
		'}',
		'.r3j-tl-dot{width:7px;height:7px;border-radius:50%;flex:0 0 auto;}',
		'.r3j-tl-frames{',
		'font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;',
		'font-variant-numeric:tabular-nums;font-size:11px;color:#94a3b8;padding:0 4px;',
		'}',
		'.r3j-tl-smpte{',
		'font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;',
		'font-variant-numeric:tabular-nums;font-size:12px;font-weight:700;letter-spacing:0.06em;',
		'color:#f8fafc;background:rgba(5,7,12,0.85);',
		'border:1px solid rgba(255,255,255,0.12);border-radius:6px;',
		'padding:4px 9px;height:26px;display:inline-flex;align-items:center;',
		'}'
	].join( '' );

	document.head.appendChild( style );

}

/**
 * Creates a drop-in Studio Timeline Scrubber & NLE Shuttle widget wrapping a
 * {@link TimelineController}.
 *
 * - Safe in Node / non-DOM environments (`typeof document === 'undefined'`): returns a
 *   non-mounted handle with a fully working `controller` and no-op DOM methods.
 * - Automatically hides (`visible = false`, unmounted) when `options.autoHideHeadless !== false`
 *   and `?headless=1`, `?hud=0`, or `navigator.webdriver === true` is detected.
 * - In interactive browsers, mounts a dark glassmorphic bottom-bar NLE scrubber with
 *   color-coded shot segments, cut ticks, active shot pill, `HH:MM:SS:FF` SMPTE readout,
 *   play/pause/step/loop/shuttle controls, pointer drag scrubbing, and optional keyboard shortcuts.
 *
 * @param {Object} [options={}] - Widget & controller configuration options.
 * @param {TimelineController} [options.controller] - Optional pre-existing controller instance to wrap.
 * @param {number} [options.totalFrames=120] - Total timeline frames.
 * @param {number} [options.fps=30] - Timeline frames per second.
 * @param {boolean} [options.loop=true] - Initial loop setting.
 * @param {Array<Object>} [options.shots=[]] - Shot definitions `{ id, startFrame, endFrame, label?, color? }`.
 * @param {number} [options.initialFrame=0] - Starting frame index.
 * @param {Function} [options.onSeek] - Callback `( frame, timeSeconds, activeShot ) => void`.
 * @param {Function} [options.onPlayStateChange] - Callback `( playing, playbackRate ) => void`.
 * @param {boolean} [options.autoHideHeadless=true] - Auto-hide in headless / `?hud=0` / webdriver modes.
 * @param {boolean} [options.attachKeyboard=true] - Attach window-level NLE keyboard shortcuts.
 * @param {boolean} [options.visible=true] - Initial visibility when mounted.
 * @param {HTMLElement} [options.container] - Optional parent container (defaults to `document.body`).
 * @param {number} [options.zIndex] - Optional CSS `z-index` override.
 * @return {{
 *   controller: TimelineController,
 *   element: ?HTMLElement,
 *   mounted: boolean,
 *   visible: boolean,
 *   setVisible: Function,
 *   updateShots: Function,
 *   destroy: Function
 * }} Studio timeline handle.
 */
function createStudioTimeline( options = {} ) {

	const opts = ( options && typeof options === 'object' ) ? options : {};
	const controller = opts.controller instanceof TimelineController
		? opts.controller
		: new TimelineController( opts );

	const hasDOM = typeof document !== 'undefined' && document !== null && typeof document.createElement === 'function';
	const autoHidden = _shouldAutoHideHeadless( opts );

	if ( ! hasDOM || autoHidden ) {

		let destroyed = false;

		return {
			controller,
			element: null,
			get mounted() {

				return false;

			},
			get visible() {

				return false;

			},
			setVisible() {

				return false;

			},
			updateShots( shots ) {

				if ( destroyed ) return controller.shots;
				return controller.setShots( shots );

			},
			destroy() {

				destroyed = true;

			}
		};

	}

	_ensureWidgetStyles();

	let visible = opts.visible !== undefined ? Boolean( opts.visible ) : true;
	let mounted = false;
	let destroyed = false;
	let dragging = false;
	let activePointerId = null;

	const root = document.createElement( 'div' );
	root.className = 'r3j-tl-bar';
	root.setAttribute( 'role', 'region' );
	root.setAttribute( 'aria-label', 'Studio Timeline Scrubber' );
	root.style.position = 'fixed';
	root.style.bottom = '14px';
	root.style.left = '50%';
	root.style.transform = 'translateX(-50%)';

	if ( typeof opts.zIndex === 'number' && Number.isFinite( opts.zIndex ) ) {

		root.style.zIndex = String( Math.floor( opts.zIndex ) );

	}

	// Row 1: Scrub track with shot segments, cut ticks, and playhead needle
	const track = document.createElement( 'div' );
	track.className = 'r3j-tl-track';
	track.setAttribute( 'role', 'slider' );
	track.setAttribute( 'aria-label', 'Timeline Playhead' );

	const progressEl = document.createElement( 'div' );
	progressEl.className = 'r3j-tl-progress';

	const segmentsEl = document.createElement( 'div' );
	segmentsEl.className = 'r3j-tl-segments';

	const ticksEl = document.createElement( 'div' );
	ticksEl.className = 'r3j-tl-ticks';

	const playheadEl = document.createElement( 'div' );
	playheadEl.className = 'r3j-tl-playhead';

	track.appendChild( progressEl );
	track.appendChild( segmentsEl );
	track.appendChild( ticksEl );
	track.appendChild( playheadEl );
	root.appendChild( track );

	// Row 2: Transport controls, shuttle rate, loop, active shot pill, frame counter, SMPTE
	const row = document.createElement( 'div' );
	row.className = 'r3j-tl-row';

	const leftGroup = document.createElement( 'div' );
	leftGroup.className = 'r3j-tl-group';

	const rightGroup = document.createElement( 'div' );
	rightGroup.className = 'r3j-tl-group';

	function makeButton( text, title, onClick ) {

		const btn = document.createElement( 'button' );
		btn.type = 'button';
		btn.className = 'r3j-tl-btn';
		btn.textContent = text;
		btn.title = title;
		btn.addEventListener( 'click', onClick );
		return btn;

	}

	const btnPrevShot = makeButton( '|<', 'Previous Shot ([)', () => controller.prevShot() );
	const btnStepBack = makeButton( '<|', 'Step Back 1 Frame (Left / ,)', () => controller.step( - 1 ) );
	const btnShuttleRev = makeButton( '<<', 'Shuttle Reverse -1x/-2x/-4x (J)', () => controller.shuttleReverse() );
	const btnPlayPause = makeButton( 'Play', 'Play / Pause (Space)', () => controller.togglePlay() );
	const btnShuttleFwd = makeButton( '>>', 'Shuttle Forward 1x/2x/4x (L)', () => controller.shuttleForward() );
	const btnStepFwd = makeButton( '|>', 'Step Forward 1 Frame (Right / .)', () => controller.step( 1 ) );
	const btnNextShot = makeButton( '>|', 'Next Shot (])', () => controller.nextShot() );

	const btnRate = makeButton( '1x', 'Cycle Forward Playback Speed (1x / 2x / 4x)', () => {

		const idx = _SHUTTLE_FORWARD_RATES.indexOf( controller.playbackRate );
		const nextRate = ( controller.playing && idx >= 0 )
			? _SHUTTLE_FORWARD_RATES[ ( idx + 1 ) % _SHUTTLE_FORWARD_RATES.length ]
			: _SHUTTLE_FORWARD_RATES[ 0 ];
		controller.play( nextRate );

	} );

	const btnLoop = makeButton( 'Loop', 'Toggle Loop Playback', () => {

		controller.setLoop( ! controller.loop );

	} );

	leftGroup.appendChild( btnPrevShot );
	leftGroup.appendChild( btnStepBack );
	leftGroup.appendChild( btnShuttleRev );
	leftGroup.appendChild( btnPlayPause );
	leftGroup.appendChild( btnShuttleFwd );
	leftGroup.appendChild( btnStepFwd );
	leftGroup.appendChild( btnNextShot );
	leftGroup.appendChild( btnRate );
	leftGroup.appendChild( btnLoop );

	const shotPill = document.createElement( 'div' );
	shotPill.className = 'r3j-tl-pill';

	const shotDot = document.createElement( 'span' );
	shotDot.className = 'r3j-tl-dot';

	const shotLabelEl = document.createElement( 'span' );
	shotPill.appendChild( shotDot );
	shotPill.appendChild( shotLabelEl );

	const framesEl = document.createElement( 'span' );
	framesEl.className = 'r3j-tl-frames';

	const smpteEl = document.createElement( 'span' );
	smpteEl.className = 'r3j-tl-smpte';

	rightGroup.appendChild( shotPill );
	rightGroup.appendChild( framesEl );
	rightGroup.appendChild( smpteEl );

	row.appendChild( leftGroup );
	row.appendChild( rightGroup );
	root.appendChild( row );

	let segmentElements = [];

	function rebuildShotSegments() {

		while ( segmentsEl.firstChild ) {

			segmentsEl.removeChild( segmentsEl.firstChild );

		}

		while ( ticksEl.firstChild ) {

			ticksEl.removeChild( ticksEl.firstChild );

		}

		segmentElements = [];

		const shots = controller.shots;
		const total = Math.max( 1, controller.totalFrames );
		const hasShots = shots.length > 0;

		progressEl.style.display = hasShots ? 'none' : '';
		btnPrevShot.disabled = ! hasShots;
		btnNextShot.disabled = ! hasShots;

		for ( let i = 0; i < shots.length; i ++ ) {

			const shot = shots[ i ];
			const effectiveEnd = controller._shotEffectiveEnds[ i ];
			const duration = Math.max( 1, effectiveEnd - shot.startFrame + 1 );
			const leftPct = ( shot.startFrame / total ) * 100;
			const widthPct = ( duration / total ) * 100;

			const seg = document.createElement( 'div' );
			seg.className = 'r3j-tl-seg';
			seg.style.left = `${ leftPct }%`;
			seg.style.width = `${ widthPct }%`;
			seg.style.background = _tintColor( shot.color );
			seg.style.borderBottomColor = shot.color;
			seg.title = `${ shot.label } (F${ shot.startFrame }–F${ effectiveEnd })`;
			seg.textContent = widthPct >= 8 ? shot.label : '';
			segmentsEl.appendChild( seg );
			segmentElements.push( seg );

			if ( shot.startFrame > 0 ) {

				const tick = document.createElement( 'div' );
				tick.className = 'r3j-tl-tick';
				tick.style.left = `${ leftPct }%`;
				ticksEl.appendChild( tick );

			}

		}

	}

	function syncUI() {

		if ( destroyed ) return;

		const state = controller.getState();
		const maxFrame = Math.max( 1, state.totalFrames - 1 );
		const pct = state.totalFrames > 1 ? ( state.currentFrame / maxFrame ) * 100 : 0;

		playheadEl.style.left = `${ pct }%`;
		progressEl.style.width = `${ pct }%`;

		track.setAttribute( 'aria-valuemin', '0' );
		track.setAttribute( 'aria-valuemax', String( state.totalFrames - 1 ) );
		track.setAttribute( 'aria-valuenow', String( state.currentFrame ) );
		track.setAttribute( 'aria-valuetext', state.timecode );

		smpteEl.textContent = state.timecode;
		const padWidth = Math.max( 3, String( state.totalFrames ).length );
		const frameStr = String( state.currentFrame ).padStart( padWidth, '0' );
		const totalStr = String( state.totalFrames ).padStart( padWidth, '0' );
		framesEl.textContent = `F ${ frameStr } / ${ totalStr }`;

		btnPlayPause.textContent = state.playing ? 'Pause' : 'Play';
		btnPlayPause.className = state.playing ? 'r3j-tl-btn is-active' : 'r3j-tl-btn';

		btnShuttleRev.className = ( state.playing && state.playbackRate < 0 )
			? 'r3j-tl-btn is-reverse'
			: 'r3j-tl-btn';

		btnShuttleFwd.className = ( state.playing && state.playbackRate > 1 )
			? 'r3j-tl-btn is-active'
			: 'r3j-tl-btn';

		btnRate.textContent = _formatRate( state.playbackRate );
		btnRate.className = ( state.playing && state.playbackRate !== 1 )
			? ( state.playbackRate < 0 ? 'r3j-tl-btn is-reverse' : 'r3j-tl-btn is-active' )
			: 'r3j-tl-btn';

		btnLoop.className = state.loop ? 'r3j-tl-btn is-active' : 'r3j-tl-btn';

		const activeShot = state.activeShot;

		if ( activeShot !== null ) {

			shotPill.style.display = 'inline-flex';
			shotDot.style.background = activeShot.shot.color;
			shotLabelEl.textContent = activeShot.shot.label;

		} else if ( controller.shots.length > 0 ) {

			shotPill.style.display = 'inline-flex';
			shotDot.style.background = '#64748b';
			shotLabelEl.textContent = 'No Active Shot';

		} else {

			shotPill.style.display = 'none';

		}

		for ( let i = 0; i < segmentElements.length; i ++ ) {

			const isActive = activeShot !== null && activeShot.shotIndex === i;
			segmentElements[ i ].className = isActive ? 'r3j-tl-seg is-active' : 'r3j-tl-seg';

		}

	}

	function seekFromClientX( clientX ) {

		if ( typeof track.getBoundingClientRect !== 'function' ) return;

		const rect = track.getBoundingClientRect();

		if ( ! rect || rect.width <= 0 ) return;

		const ratio = _clamp( ( clientX - rect.left ) / rect.width, 0, 1 );
		const targetFrame = Math.round( ratio * ( controller.totalFrames - 1 ) );
		controller.seek( targetFrame );

	}

	function onPointerDown( event ) {

		if ( destroyed ) return;
		if ( event.button !== undefined && event.button !== 0 ) return;

		dragging = true;
		activePointerId = event.pointerId !== undefined ? event.pointerId : null;

		if ( activePointerId !== null && typeof track.setPointerCapture === 'function' ) {

			try {

				track.setPointerCapture( activePointerId );

			} catch ( _err ) {}

		}

		seekFromClientX( event.clientX );

		if ( typeof event.preventDefault === 'function' ) {

			event.preventDefault();

		}

	}

	function onPointerMove( event ) {

		if ( ! dragging || destroyed ) return;
		if ( activePointerId !== null && event.pointerId !== undefined && event.pointerId !== activePointerId ) return;

		seekFromClientX( event.clientX );

	}

	function onPointerUp( event ) {

		if ( ! dragging ) return;
		if ( activePointerId !== null && event && event.pointerId !== undefined && event.pointerId !== activePointerId ) return;

		if ( activePointerId !== null && typeof track.releasePointerCapture === 'function' ) {

			try {

				track.releasePointerCapture( activePointerId );

			} catch ( _err ) {}

		}

		dragging = false;
		activePointerId = null;

	}

	function onKeyDown( event ) {

		if ( destroyed || ! visible ) return;
		if ( event.defaultPrevented ) return;
		if ( _isEditableTarget( event.target ) ) return;

		const handled = controller.handleKey( event.key, {
			ctrlKey: Boolean( event.ctrlKey ),
			metaKey: Boolean( event.metaKey ),
			altKey: Boolean( event.altKey ),
			shiftKey: Boolean( event.shiftKey )
		} );

		if ( handled && typeof event.preventDefault === 'function' ) {

			event.preventDefault();

		}

	}

	track.addEventListener( 'pointerdown', onPointerDown );

	const hasWindow = typeof window !== 'undefined' && window !== null && typeof window.addEventListener === 'function';

	if ( hasWindow ) {

		window.addEventListener( 'pointermove', onPointerMove );
		window.addEventListener( 'pointerup', onPointerUp );
		window.addEventListener( 'pointercancel', onPointerUp );

		if ( opts.attachKeyboard !== false ) {

			window.addEventListener( 'keydown', onKeyDown );

		}

	}

	const unsubscribe = controller.subscribe( ( _state, reason ) => {

		if ( reason === 'shots' || reason === 'config' ) {

			rebuildShotSegments();

		}

		syncUI();

	} );

	rebuildShotSegments();
	syncUI();

	root.style.display = visible ? 'flex' : 'none';

	const parentContainer = opts.container || document.body;

	if ( parentContainer && typeof parentContainer.appendChild === 'function' ) {

		parentContainer.appendChild( root );
		mounted = true;

	}

	function setVisible( nextVisible ) {

		if ( destroyed ) return false;

		visible = Boolean( nextVisible );
		root.style.display = visible ? 'flex' : 'none';
		return visible;

	}

	function updateShots( shots ) {

		if ( destroyed ) return controller.shots;

		return controller.setShots( shots );

	}

	function destroy() {

		if ( destroyed ) return;

		destroyed = true;
		visible = false;
		dragging = false;
		activePointerId = null;

		unsubscribe();

		track.removeEventListener( 'pointerdown', onPointerDown );

		if ( hasWindow && typeof window.removeEventListener === 'function' ) {

			window.removeEventListener( 'pointermove', onPointerMove );
			window.removeEventListener( 'pointerup', onPointerUp );
			window.removeEventListener( 'pointercancel', onPointerUp );

			if ( opts.attachKeyboard !== false ) {

				window.removeEventListener( 'keydown', onKeyDown );

			}

		}

		if ( root.parentNode && typeof root.parentNode.removeChild === 'function' ) {

			root.parentNode.removeChild( root );

		}

		mounted = false;

	}

	return {
		controller,
		element: root,
		get mounted() {

			return mounted;

		},
		get visible() {

			return visible;

		},
		setVisible,
		updateShots,
		destroy
	};

}

export {
	formatSMPTE,
	TimelineController,
	createStudioTimeline
};
