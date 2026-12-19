import {
	AnimationMixer,
	BezierInterpolant,
	Color,
	InterpolateBezier,
	InterpolateDiscrete,
	InterpolateLinear,
	InterpolateSmooth,
	LoopOnce,
	MathUtils,
	NormalAnimationBlendMode,
	Quaternion,
	Vector3
} from 'three';

const _qA = /*@__PURE__*/ new Quaternion();
const _qB = /*@__PURE__*/ new Quaternion();

/**
 * Quantizes a continuous timestamp `t` (in seconds) onto a discrete stepped
 * framerate grid (e.g. `12` or `15` fps for "on 2s / 3s" animation timing).
 *
 * Adds a small epsilon (`1e-7`) before flooring so exact frame boundaries
 * do not snap backward due to floating-point rounding.
 *
 * @param {number} t - Continuous time in seconds.
 * @param {number} stepFps - Target stepped framerate in frames per second.
 * @return {number} Quantized time in seconds.
 */
function quantizeTime( t, stepFps ) {

	if ( ! stepFps || stepFps <= 0 || ! Number.isFinite( stepFps ) ) {

		return t;

	}

	return Math.floor( t * stepFps + 1e-7 ) / stepFps;

}

function _normalizeInterpolation( mode ) {

	if ( mode === InterpolateDiscrete || mode === 'step' ) return 'step';
	if ( mode === InterpolateSmooth || mode === 'smoothstep' ) return 'smoothstep';
	if ( mode === InterpolateBezier || mode === 'bezier' ) return 'bezier';
	if ( mode === InterpolateLinear || mode === 'linear' || mode === undefined ) return 'linear';

	return 'linear';

}

function _detectValueKind( value ) {

	if ( typeof value === 'number' ) return 'number';
	if ( value && value.isVector3 ) return 'vector3';
	if ( value && value.isColor ) return 'color';
	if ( value && value.isQuaternion ) return 'quaternion';

	throw new Error( 'Sequencer: Unsupported property track value type.' );

}

function _valueStride( kind ) {

	switch ( kind ) {

		case 'number': return 1;
		case 'vector3': return 3;
		case 'color': return 3;
		case 'quaternion': return 4;

	}

	return 1;

}

function _writeValueToArray( kind, value, array, offset ) {

	if ( kind === 'number' ) {

		array[ offset ] = value;

	} else if ( kind === 'vector3' ) {

		array[ offset ] = value.x;
		array[ offset + 1 ] = value.y;
		array[ offset + 2 ] = value.z;

	} else if ( kind === 'color' ) {

		array[ offset ] = value.r;
		array[ offset + 1 ] = value.g;
		array[ offset + 2 ] = value.b;

	} else if ( kind === 'quaternion' ) {

		array[ offset ] = value.x;
		array[ offset + 1 ] = value.y;
		array[ offset + 2 ] = value.z;
		array[ offset + 3 ] = value.w;

	}

}

function _readComponent( kind, value, component ) {

	if ( kind === 'number' ) return value;

	if ( kind === 'vector3' ) {

		if ( component === 0 ) return value.x;
		if ( component === 1 ) return value.y;
		return value.z;

	}

	if ( kind === 'color' ) {

		if ( component === 0 ) return value.r;
		if ( component === 1 ) return value.g;
		return value.b;

	}

	if ( kind === 'quaternion' ) {

		if ( component === 0 ) return value.x;
		if ( component === 1 ) return value.y;
		if ( component === 2 ) return value.z;
		return value.w;

	}

	return 0;

}

function _resolveTangentPoint( tangent, kind, component, keyTime, keyVal, neighborTime, neighborVal, isOut ) {

	const dt = isOut ? ( neighborTime - keyTime ) : ( keyTime - neighborTime );
	const defaultTime = isOut ? ( keyTime + dt / 3 ) : ( keyTime - dt / 3 );
	const sign = isOut ? 1 : - 1;

	if ( tangent === undefined || tangent === null ) {

		return [ defaultTime, keyVal ];

	}

	// Scalar track tangents
	if ( kind === 'number' ) {

		if ( Array.isArray( tangent ) && tangent.length >= 2 ) {

			return [ tangent[ 0 ], tangent[ 1 ] ];

		}

		if ( typeof tangent === 'object' && 'time' in tangent && 'value' in tangent ) {

			return [ tangent.time, tangent.value ];

		}

		if ( typeof tangent === 'number' ) {

			return [ defaultTime, keyVal + sign * tangent * ( dt / 3 ) ];

		}

		return [ defaultTime, keyVal ];

	}

	// Multi-component tangents (Vector3 / Color / Quaternion)
	const stride = _valueStride( kind );

	// Per-component 2D control points: [ [ t0, v0 ], [ t1, v1 ], ... ]
	if ( Array.isArray( tangent ) && tangent.length === stride && Array.isArray( tangent[ 0 ] ) ) {

		return [ tangent[ component ][ 0 ], tangent[ component ][ 1 ] ];

	}

	// Shared time + typed value object: { time, value: Vector3 | Color | Array }
	if ( typeof tangent === 'object' && 'time' in tangent && 'value' in tangent ) {

		const v = Array.isArray( tangent.value )
			? tangent.value[ component ]
			: _readComponent( kind, tangent.value, component );
		return [ tangent.time, v ];

	}

	// Normalized 1D easing handle [ handleTime, normalizedY ] applied across components
	if ( Array.isArray( tangent ) && tangent.length === 2 && typeof tangent[ 0 ] === 'number' && typeof tangent[ 1 ] === 'number' ) {

		const vStart = isOut ? keyVal : neighborVal;
		const vEnd = isOut ? neighborVal : keyVal;
		return [ tangent[ 0 ], vStart + ( vEnd - vStart ) * tangent[ 1 ] ];

	}

	// Slope vector/color/quaternion: dv/dt
	if ( typeof tangent === 'object' ) {

		const slope = _readComponent( kind, tangent, component );
		return [ defaultTime, keyVal + sign * slope * ( dt / 3 ) ];

	}

	return [ defaultTime, keyVal ];

}

function _buildBezierInterpolant( keyframes, kind, times, values ) {

	const n = keyframes.length;
	const stride = _valueStride( kind );
	const tangentStride = stride * 2;

	const inTangents = new Float64Array( n * tangentStride );
	const outTangents = new Float64Array( n * tangentStride );

	for ( let i = 0; i < n; i ++ ) {

		const kf = keyframes[ i ];
		const prevKf = i > 0 ? keyframes[ i - 1 ] : kf;
		const nextKf = i < n - 1 ? keyframes[ i + 1 ] : kf;

		for ( let c = 0; c < stride; c ++ ) {

			const val = values[ i * stride + c ];
			const prevVal = values[ ( i > 0 ? i - 1 : i ) * stride + c ];
			const nextVal = values[ ( i < n - 1 ? i + 1 : i ) * stride + c ];

			const inPt = _resolveTangentPoint( kf.inTangent, kind, c, kf.time, val, prevKf.time, prevVal, false );
			const outPt = _resolveTangentPoint( kf.outTangent, kind, c, kf.time, val, nextKf.time, nextVal, true );

			const baseOffset = i * tangentStride + c * 2;
			inTangents[ baseOffset ] = inPt[ 0 ];
			inTangents[ baseOffset + 1 ] = inPt[ 1 ];
			outTangents[ baseOffset ] = outPt[ 0 ];
			outTangents[ baseOffset + 1 ] = outPt[ 1 ];

		}

	}

	const interpolant = new BezierInterpolant( times, values, stride, new Float64Array( stride ) );
	interpolant.inTangents = inTangents;
	interpolant.outTangents = outTangents;

	return interpolant;

}

function _buildQuaternionEaseInterpolant( keyframes ) {

	// Builds a 1D timing Bezier interpolant for each segment [t0, t1] -> [0, 1]
	// using normalized 1D easing handles so quaternion slerp follows Bezier easing cleanly.
	const n = keyframes.length;
	const segmentInterpolants = new Array( Math.max( 0, n - 1 ) );

	for ( let i = 0; i < n - 1; i ++ ) {

		const k0 = keyframes[ i ];
		const k1 = keyframes[ i + 1 ];
		const segTimes = new Float64Array( [ k0.time, k1.time ] );
		const segVals = new Float64Array( [ 0, 1 ] );

		const outPt = _resolveTangentPoint( k0.outTangent, 'number', 0, k0.time, 0, k1.time, 1, true );
		const inPt = _resolveTangentPoint( k1.inTangent, 'number', 0, k1.time, 1, k0.time, 0, false );

		const interp = new BezierInterpolant( segTimes, segVals, 1, new Float64Array( 1 ) );
		interp.outTangents = new Float64Array( [ outPt[ 0 ], outPt[ 1 ], k1.time, 1 ] );
		interp.inTangents = new Float64Array( [ k0.time, 0, inPt[ 0 ], inPt[ 1 ] ] );
		segmentInterpolants[ i ] = interp;

	}

	return segmentInterpolants;

}

function _findSegmentIndex( times, t ) {

	// Binary search for largest i such that times[ i ] <= t, clamped to [ 0, times.length - 2 ].
	let lo = 0;
	let hi = times.length - 1;

	while ( lo + 1 < hi ) {

		const mid = ( lo + hi ) >>> 1;

		if ( times[ mid ] <= t ) {

			lo = mid;

		} else {

			hi = mid;

		}

	}

	return lo;

}

function _resolvePropertyBinding( target, property ) {

	if ( ! target || ! property ) return null;

	const parts = property.split( '.' );
	let container = target;

	for ( let i = 0; i < parts.length - 1; i ++ ) {

		container = container[ parts[ i ] ];
		if ( container === undefined || container === null ) return null;

	}

	return {
		container,
		key: parts[ parts.length - 1 ]
	};

}

/**
 * Pure deterministic shot timeline sequencer for offline animation rendering.
 *
 * {@link Sequencer#evaluate} computes the complete scene state strictly as a function of
 * `timeSeconds` with zero accumulated drift, supporting arbitrary random-access seeking
 * (parallel frame chunks, sub-frame motion blur samples), camera cuts with temporal-reset
 * notifications, weighted Bezier property tracks, layered/masked/additive clip tracks,
 * and per-character stepped framerate timing ("on 2s / 3s").
 *
 * @three_import import { Sequencer, quantizeTime } from 'three/addons/animation/Sequencer.js';
 */
class Sequencer {

	/**
	 * Constructs a new deterministic sequencer.
	 *
	 * @param {Object} [options={}] - Configuration options.
	 * @param {number} [options.duration=0] - Initial sequence duration in seconds.
	 * @param {?Function} [options.onCut=null] - Callback fired when the active camera cut changes across evaluations: `({ from, to, time }) => void`.
	 */
	constructor( options = {} ) {

		/**
		 * Total duration of the sequence in seconds.
		 *
		 * @type {number}
		 */
		this.duration = options.duration ?? 0;

		/**
		 * Callback invoked whenever the active camera cut changes across evaluations.
		 *
		 * @type {?Function}
		 */
		this.onCut = options.onCut ?? null;

		/**
		 * Registered camera cut segments.
		 *
		 * @type {Array<Object>}
		 */
		this.cameraCuts = [];

		/**
		 * Registered property/curve tracks.
		 *
		 * @type {Array<Object>}
		 */
		this.propertyTracks = [];

		/**
		 * Registered AnimationClip layer tracks.
		 *
		 * @type {Array<Object>}
		 */
		this.clipTracks = [];

		/**
		 * Registered callback tracks.
		 *
		 * @type {Array<Object>}
		 */
		this.callbackTracks = [];

		/**
		 * The camera resolved for the most recent evaluation.
		 *
		 * @type {?Camera}
		 */
		this.activeCamera = null;

		/**
		 * The camera cut descriptor resolved for the most recent evaluation.
		 *
		 * @type {?Object}
		 */
		this.activeCut = null;

		/**
		 * Most recently evaluated timeline time in seconds.
		 *
		 * @type {number}
		 */
		this.time = 0;

		this._hasEvaluated = false;
		this._mixers = new Map();

	}

	/**
	 * Adds a camera cut segment to the timeline.
	 *
	 * @param {Object} cut - Camera cut configuration.
	 * @param {string} [cut.name=''] - Shot name.
	 * @param {number} [cut.start=0] - Start time in seconds (inclusive).
	 * @param {number} [cut.end=Infinity] - End time in seconds (exclusive when followed by another cut).
	 * @param {Camera} cut.camera - Camera active during this cut.
	 * @return {Sequencer} A reference to this instance.
	 */
	addCameraCut( { name = '', start = 0, end = Infinity, camera } ) {

		this.cameraCuts.push( { name, start, end, camera } );

		if ( Number.isFinite( end ) && end > this.duration ) {

			this.duration = end;

		}

		return this;

	}

	/**
	 * Adds a deterministic property or curve track to the timeline.
	 *
	 * Supports scalar numbers, {@link Vector3}, {@link Color}, {@link Quaternion},
	 * nested dot-path properties (e.g. `'position.x'`, `'material.opacity'`), and custom
	 * `setter( value, time )` callbacks. Interpolation modes: `'linear'`, `'step'`,
	 * `'smoothstep'`, and `'bezier'` (backed by {@link BezierInterpolant}).
	 *
	 * @param {Object} config - Property track configuration.
	 * @param {?Object} [config.target=null] - Target object to mutate.
	 * @param {?string} [config.property=null] - Property name or dot-separated path on `target`.
	 * @param {Array<Object>} config.keyframes - Array of `{ time, value, inTangent?, outTangent? }` objects.
	 * @param {(string|number)} [config.interpolation='linear'] - `'linear'`, `'step'`, `'smoothstep'`, or `'bezier'` (or Three.js `Interpolate*` constant).
	 * @param {?Function} [config.setter=null] - Optional custom setter `( value, globalTime ) => void`.
	 * @param {?number} [config.stepFps=null] - Optional stepped framerate quantization for this track.
	 * @return {Sequencer} A reference to this instance.
	 */
	addPropertyTrack( {
		target = null,
		property = null,
		keyframes = [],
		interpolation = 'linear',
		setter = null,
		stepFps = null
	} ) {

		if ( keyframes.length === 0 ) {

			return this;

		}

		const sorted = keyframes.slice().sort( ( a, b ) => a.time - b.time );
		const kind = _detectValueKind( sorted[ 0 ].value );
		const stride = _valueStride( kind );
		const mode = _normalizeInterpolation( interpolation );

		const n = sorted.length;
		const times = new Float64Array( n );
		const values = new Float64Array( n * stride );

		for ( let i = 0; i < n; i ++ ) {

			times[ i ] = sorted[ i ].time;
			_writeValueToArray( kind, sorted[ i ].value, values, i * stride );

		}

		let bezierInterpolant = null;
		let quatEaseInterpolants = null;

		if ( mode === 'bezier' && n >= 2 ) {

			if ( kind === 'quaternion' ) {

				const has4DTangents = sorted.some( ( kf ) =>
					( Array.isArray( kf.outTangent ) && kf.outTangent.length === 4 ) ||
					( Array.isArray( kf.inTangent ) && kf.inTangent.length === 4 )
				);

				if ( has4DTangents ) {

					bezierInterpolant = _buildBezierInterpolant( sorted, kind, times, values );

				} else {

					quatEaseInterpolants = _buildQuaternionEaseInterpolant( sorted );

				}

			} else {

				bezierInterpolant = _buildBezierInterpolant( sorted, kind, times, values );

			}

		}

		let outputValue = 0;
		if ( kind === 'vector3' ) outputValue = new Vector3();
		else if ( kind === 'color' ) outputValue = new Color();
		else if ( kind === 'quaternion' ) outputValue = new Quaternion();

		const lastTime = times[ n - 1 ];

		if ( Number.isFinite( lastTime ) && lastTime > this.duration ) {

			this.duration = lastTime;

		}

		this.propertyTracks.push( {
			target,
			property,
			setter,
			stepFps,
			kind,
			stride,
			mode,
			times,
			values,
			bezierInterpolant,
			quatEaseInterpolants,
			outputValue
		} );

		return this;

	}

	/**
	 * Adds a deterministic {@link AnimationClip} layer track driven by {@link AnimationMixer}.
	 *
	 * Supports {@link BoneMask} filtering/scaling, {@link AdditiveAnimationBlendMode},
	 * linear fade-in/fade-out envelopes, playback speed, looping, and per-character
	 * stepped framerate quantization (`stepFps`).
	 *
	 * @param {Object} config - Clip track configuration.
	 * @param {Object3D} config.root - Animation root object for the {@link AnimationMixer}.
	 * @param {AnimationClip} config.clip - Source animation clip.
	 * @param {number} [config.start=0] - Timeline start time in seconds (inclusive).
	 * @param {number} [config.end=Infinity] - Timeline end time in seconds (exclusive).
	 * @param {number} [config.speed=1] - Playback speed multiplier.
	 * @param {boolean} [config.loop=true] - Whether the clip repeats or clamps to `[0, clip.duration]`.
	 * @param {number} [config.weight=1] - Layer weight in `[0, 1]`.
	 * @param {(NormalAnimationBlendMode|AdditiveAnimationBlendMode)} [config.blendMode] - Blend mode (defaults to `clip.blendMode`).
	 * @param {?BoneMask} [config.boneMask=null] - Optional bone weight mask applied via {@link BoneMask#filterClip}.
	 * @param {?number} [config.stepFps=null] - Optional stepped framerate (e.g. `12` or `15` fps).
	 * @param {number} [config.fadeIn=0] - Fade-in duration in seconds from `start`.
	 * @param {number} [config.fadeOut=0] - Fade-out duration in seconds before `end`.
	 * @return {Sequencer} A reference to this instance.
	 */
	addClipTrack( {
		root,
		clip,
		start = 0,
		end = Infinity,
		speed = 1,
		loop = true,
		weight = 1,
		blendMode,
		boneMask = null,
		stepFps = null,
		fadeIn = 0,
		fadeOut = 0
	} ) {

		let mixerEntry = this._mixers.get( root );

		if ( mixerEntry === undefined ) {

			mixerEntry = {
				mixer: new AnimationMixer( root ),
				tracks: []
			};
			this._mixers.set( root, mixerEntry );

		}

		// Clone or filter the clip so each clip track receives its own unique AnimationAction
		// even when the same clip is scheduled multiple times on the same root.
		const effectiveClip = boneMask ? boneMask.filterClip( clip ) : clip.clone();
		const effectiveBlendMode = blendMode !== undefined
			? blendMode
			: ( effectiveClip.blendMode !== undefined ? effectiveClip.blendMode : NormalAnimationBlendMode );

		const action = mixerEntry.mixer.clipAction( effectiveClip, root, effectiveBlendMode );
		action.setLoop( LoopOnce, 1 );
		action.clampWhenFinished = true;
		action.play();
		action.setEffectiveWeight( 0 );

		const trackEntry = {
			root,
			clip: effectiveClip,
			sourceClip: clip,
			action,
			start,
			end,
			speed,
			loop,
			weight,
			blendMode: effectiveBlendMode,
			boneMask,
			stepFps,
			fadeIn,
			fadeOut
		};

		mixerEntry.tracks.push( trackEntry );
		this.clipTracks.push( trackEntry );

		if ( Number.isFinite( end ) && end > this.duration ) {

			this.duration = end;

		}

		return this;

	}

	/**
	 * Adds a procedural callback track invoked whenever `timeSeconds` falls within `[start, end]`.
	 *
	 * @param {Object} config - Callback track configuration.
	 * @param {number} [config.start=0] - Start time in seconds (inclusive).
	 * @param {number} [config.end=Infinity] - End time in seconds (inclusive).
	 * @param {Function} config.evaluate - Callback `( localTime, normalizedT, globalTime ) => void`.
	 * @param {?number} [config.stepFps=null] - Optional stepped framerate quantization for `localTime`.
	 * @return {Sequencer} A reference to this instance.
	 */
	addCallbackTrack( { start = 0, end = Infinity, evaluate, stepFps = null } ) {

		this.callbackTracks.push( { start, end, evaluate, stepFps } );

		if ( Number.isFinite( end ) && end > this.duration ) {

			this.duration = end;

		}

		return this;

	}

	/**
	 * Deterministically evaluates the entire timeline strictly from `timeSeconds`.
	 *
	 * Evaluation order:
	 * 1. Camera cuts (resolves `activeCamera` / `activeCut` and fires `onCut` on shot changes)
	 * 2. Clip / layer tracks (drives per-root `AnimationMixer` via `mixer.setTime`)
	 * 3. Property / curve tracks (scalars, vectors, colors, quaternions, custom setters)
	 * 4. Callback tracks
	 *
	 * @param {number} timeSeconds - Global timeline time in seconds.
	 * @return {{time: number, activeCamera: ?Camera, activeCut: ?Object, cutChanged: boolean}} Evaluation summary.
	 */
	evaluate( timeSeconds ) {

		const cutChanged = this._evaluateCameraCuts( timeSeconds );
		this._evaluateClipTracks( timeSeconds );
		this._evaluatePropertyTracks( timeSeconds );
		this._evaluateCallbackTracks( timeSeconds );

		this.time = timeSeconds;
		this._hasEvaluated = true;

		return {
			time: timeSeconds,
			activeCamera: this.activeCamera,
			activeCut: this.activeCut,
			cutChanged
		};

	}

	/**
	 * Resets shot-change tracking state so the next {@link Sequencer#evaluate}
	 * treats the resolved shot as initial rather than firing `onCut`.
	 *
	 * @return {Sequencer} A reference to this instance.
	 */
	reset() {

		this.activeCamera = null;
		this.activeCut = null;
		this.time = 0;
		this._hasEvaluated = false;

		return this;

	}

	/**
	 * Stops all managed animation mixers and clears all tracks from the sequencer.
	 */
	dispose() {

		for ( const { mixer } of this._mixers.values() ) {

			mixer.stopAllAction();
			mixer.uncacheRoot( mixer.getRoot() );

		}

		this._mixers.clear();
		this.cameraCuts.length = 0;
		this.propertyTracks.length = 0;
		this.clipTracks.length = 0;
		this.callbackTracks.length = 0;
		this.reset();

	}

	_evaluateCameraCuts( timeSeconds ) {

		const cuts = this.cameraCuts;
		let nextCut = null;

		// Primary pass: half-open [start, end)
		for ( let i = 0, n = cuts.length; i < n; i ++ ) {

			const cut = cuts[ i ];

			if ( timeSeconds >= cut.start && timeSeconds < cut.end ) {

				nextCut = cut;

			}

		}

		// Fallback pass: exact inclusive endpoint t === cut.end when no other cut begins at t
		if ( nextCut === null ) {

			for ( let i = 0, n = cuts.length; i < n; i ++ ) {

				const cut = cuts[ i ];

				if ( timeSeconds >= cut.start && timeSeconds <= cut.end ) {

					nextCut = cut;

				}

			}

		}

		const prevCut = this.activeCut;
		const changed = this._hasEvaluated && nextCut !== prevCut;

		this.activeCut = nextCut;
		this.activeCamera = nextCut ? nextCut.camera : null;

		if ( changed && typeof this.onCut === 'function' ) {

			this.onCut( {
				from: prevCut,
				to: nextCut,
				time: timeSeconds
			} );

		}

		return changed;

	}

	_evaluateClipTracks( timeSeconds ) {

		for ( const { mixer, tracks } of this._mixers.values() ) {

			for ( let i = 0, n = tracks.length; i < n; i ++ ) {

				const track = tracks[ i ];
				const action = track.action;

				const inWindow = timeSeconds >= track.start && timeSeconds < track.end;

				if ( ! inWindow ) {

					action.enabled = false;
					action.paused = false;
					action.timeScale = 0;
					action.setEffectiveWeight( 0 );
					continue;

				}

				const localElapsed = timeSeconds - track.start;

				const inFactor = track.fadeIn > 0
					? MathUtils.clamp( localElapsed / track.fadeIn, 0, 1 )
					: 1;

				const outFactor = ( track.fadeOut > 0 && Number.isFinite( track.end ) )
					? MathUtils.clamp( ( track.end - timeSeconds ) / track.fadeOut, 0, 1 )
					: 1;

				const effectiveWeight = MathUtils.clamp( track.weight, 0, 1 ) * inFactor * outFactor;

				if ( effectiveWeight <= 0 ) {

					action.enabled = false;
					action.paused = false;
					action.timeScale = 0;
					action.setEffectiveWeight( 0 );
					continue;

				}

				const steppedElapsed = track.stepFps
					? quantizeTime( localElapsed, track.stepFps )
					: localElapsed;

				const duration = track.clip.duration;
				let clipTime = 0;

				if ( duration > 0 ) {

					if ( track.loop ) {

						const raw = steppedElapsed * track.speed;
						clipTime = ( ( raw % duration ) + duration ) % duration;

					} else {

						const raw = track.speed >= 0
							? steppedElapsed * track.speed
							: duration + steppedElapsed * track.speed;
						clipTime = MathUtils.clamp( raw, 0, duration );

					}

				}

				action.enabled = true;
				action.paused = false;
				action.timeScale = clipTime;
				action.setEffectiveWeight( effectiveWeight );

			}

			// Evaluate all active actions deterministically from time 0 using each action's exact
			// local clip time encoded in action.timeScale.
			mixer.setTime( 1 );

			// Force-write computed values to the scene graph even when consecutive stepped frames
			// produce identical accumulator buffers (prevents downstream IK/spring edits from sticking).
			const bindings = mixer._bindings;
			const nActiveBindings = mixer._nActiveBindings;
			const accuIndex = mixer._accuIndex;

			for ( let i = 0; i < nActiveBindings; i ++ ) {

				const pm = bindings[ i ];
				const offset = accuIndex * pm.valueSize + pm.valueSize;
				pm.binding.setValue( pm.buffer, offset );

			}

		}

	}

	_evaluatePropertyTracks( timeSeconds ) {

		const tracks = this.propertyTracks;

		for ( let i = 0, n = tracks.length; i < n; i ++ ) {

			const track = tracks[ i ];
			const t = track.stepFps ? quantizeTime( timeSeconds, track.stepFps ) : timeSeconds;
			const value = this._samplePropertyTrack( track, t );

			if ( typeof track.setter === 'function' ) {

				track.setter( value, timeSeconds );

			} else if ( track.target && track.property ) {

				const resolved = _resolvePropertyBinding( track.target, track.property );

				if ( resolved !== null ) {

					const current = resolved.container[ resolved.key ];

					if ( track.kind !== 'number' && current && typeof current.copy === 'function' ) {

						current.copy( value );

					} else {

						resolved.container[ resolved.key ] = value;

					}

				}

			}

		}

	}

	_samplePropertyTrack( track, t ) {

		const times = track.times;
		const values = track.values;
		const stride = track.stride;
		const kind = track.kind;
		const count = times.length;

		// Single keyframe or clamped outside keyframe range
		if ( count === 1 || t <= times[ 0 ] ) {

			return this._readOutputFromValues( track, values, 0 );

		}

		const lastIdx = count - 1;

		if ( t >= times[ lastIdx ] ) {

			return this._readOutputFromValues( track, values, lastIdx * stride );

		}

		const i0 = _findSegmentIndex( times, t );
		const i1 = i0 + 1;
		const t0 = times[ i0 ];
		const t1 = times[ i1 ];
		const dt = t1 - t0;

		if ( track.mode === 'step' || dt <= 0 ) {

			return this._readOutputFromValues( track, values, i0 * stride );

		}

		if ( track.mode === 'bezier' ) {

			if ( track.bezierInterpolant !== null ) {

				const res = track.bezierInterpolant.evaluate( t );
				const out = this._readOutputFromValues( track, res, 0 );

				if ( kind === 'quaternion' ) {

					out.normalize();

				}

				return out;

			}

			if ( track.quatEaseInterpolants !== null ) {

				const u = track.quatEaseInterpolants[ i0 ].evaluate( t )[ 0 ];
				_qA.fromArray( values, i0 * 4 ).normalize();
				_qB.fromArray( values, i1 * 4 ).normalize();
				track.outputValue.slerpQuaternions( _qA, _qB, u );
				return track.outputValue;

			}

		}

		let u = ( t - t0 ) / dt;

		if ( track.mode === 'smoothstep' ) {

			u = u * u * ( 3 - 2 * u );

		}

		if ( kind === 'quaternion' ) {

			_qA.fromArray( values, i0 * 4 ).normalize();
			_qB.fromArray( values, i1 * 4 ).normalize();
			track.outputValue.slerpQuaternions( _qA, _qB, u );
			return track.outputValue;

		}

		const o0 = i0 * stride;
		const o1 = i1 * stride;

		if ( kind === 'number' ) {

			return values[ o0 ] + ( values[ o1 ] - values[ o0 ] ) * u;

		}

		if ( kind === 'vector3' ) {

			return track.outputValue.set(
				values[ o0 ] + ( values[ o1 ] - values[ o0 ] ) * u,
				values[ o0 + 1 ] + ( values[ o1 + 1 ] - values[ o0 + 1 ] ) * u,
				values[ o0 + 2 ] + ( values[ o1 + 2 ] - values[ o0 + 2 ] ) * u
			);

		}

		if ( kind === 'color' ) {

			return track.outputValue.setRGB(
				values[ o0 ] + ( values[ o1 ] - values[ o0 ] ) * u,
				values[ o0 + 1 ] + ( values[ o1 + 1 ] - values[ o0 + 1 ] ) * u,
				values[ o0 + 2 ] + ( values[ o1 + 2 ] - values[ o0 + 2 ] ) * u
			);

		}

		return track.outputValue;

	}

	_readOutputFromValues( track, buffer, offset ) {

		const kind = track.kind;

		if ( kind === 'number' ) {

			return buffer[ offset ];

		}

		if ( kind === 'vector3' ) {

			return track.outputValue.set( buffer[ offset ], buffer[ offset + 1 ], buffer[ offset + 2 ] );

		}

		if ( kind === 'color' ) {

			return track.outputValue.setRGB( buffer[ offset ], buffer[ offset + 1 ], buffer[ offset + 2 ] );

		}

		if ( kind === 'quaternion' ) {

			return track.outputValue.set(
				buffer[ offset ],
				buffer[ offset + 1 ],
				buffer[ offset + 2 ],
				buffer[ offset + 3 ]
			);

		}

		return track.outputValue;

	}

	_evaluateCallbackTracks( timeSeconds ) {

		const tracks = this.callbackTracks;

		for ( let i = 0, n = tracks.length; i < n; i ++ ) {

			const track = tracks[ i ];

			if ( timeSeconds < track.start || timeSeconds > track.end ) continue;

			const rawLocal = timeSeconds - track.start;
			const localTime = track.stepFps ? quantizeTime( rawLocal, track.stepFps ) : rawLocal;
			const span = track.end - track.start;
			const normalizedT = ( Number.isFinite( span ) && span > 0 )
				? MathUtils.clamp( localTime / span, 0, 1 )
				: ( localTime <= 0 ? 0 : 1 );

			track.evaluate( localTime, normalizedT, timeSeconds );

		}

	}

}

export { Sequencer, quantizeTime };
