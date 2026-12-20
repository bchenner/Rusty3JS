/**
 * Declarative multi-shot JSON film manifest schema, validator, frame resolver,
 * and chunked render planner for Rusty3JS offline WebGPU / WebGL pipelines.
 *
 * Designed to bridge human-readable JSON film scripts directly into
 * `CineCamera`, `CameraRig`, `LookPresets`, `SceneLayer`, `HeadlessRunner`,
 * and `concatMp4Chunks`.
 *
 * @module ShotManifest
 */

import { LOOK_PRESETS } from '../cine/LookPresets.js';
import { SENSOR_PRESETS } from '../cine/CineCamera.js';

/**
 * Supported offline render backend identifiers.
 *
 * @constant
 * @type {Array<string>}
 */
const VALID_RENDERERS = Object.freeze( [ 'webgpu', 'webgl' ] );

/**
 * Default offline accumulation and encoding quality settings.
 *
 * @constant
 * @type {{ temporalSamples: number, spatialSamples: number, shutterAngle: number, bitrate: number }}
 */
const DEFAULT_MANIFEST_QUALITY = Object.freeze( {
	temporalSamples: 1,
	spatialSamples: 1,
	shutterAngle: 180,
	bitrate: 25000000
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
 * Deep-clones plain JSON-compatible values.
 *
 * @private
 * @param {any} value - Value to clone.
 * @return {any} Deep copy.
 */
function _cloneJson( value ) {

	if ( value === null || typeof value !== 'object' ) return value;

	if ( Array.isArray( value ) ) {

		return value.map( ( item ) => _cloneJson( item ) );

	}

	const out = {};
	const keys = Object.keys( value );

	for ( let i = 0; i < keys.length; i ++ ) {

		const key = keys[ i ];
		out[ key ] = _cloneJson( value[ key ] );

	}

	return out;

}

/**
 * Validates and normalizes a `quality` configuration object.
 *
 * @private
 * @param {any} rawQuality - Raw quality object (optional).
 * @param {Object} fallback - Base fallback quality settings.
 * @param {string} prefix - Error message prefix.
 * @param {Array<string>} errors - Error accumulator.
 * @return {{ temporalSamples: number, spatialSamples: number, shutterAngle: number, bitrate: number }} Normalized quality config.
 */
function _validateQuality( rawQuality, fallback, prefix, errors ) {

	const result = {
		temporalSamples: fallback.temporalSamples,
		spatialSamples: fallback.spatialSamples,
		shutterAngle: fallback.shutterAngle,
		bitrate: fallback.bitrate
	};

	if ( rawQuality === undefined || rawQuality === null ) {

		return result;

	}

	if ( ! _isPlainObject( rawQuality ) ) {

		errors.push( `${ prefix } must be an object.` );
		return result;

	}

	if ( rawQuality.temporalSamples !== undefined ) {

		if ( ! Number.isInteger( rawQuality.temporalSamples ) || rawQuality.temporalSamples < 1 ) {

			errors.push( `${ prefix }.temporalSamples must be a positive integer.` );

		} else {

			result.temporalSamples = rawQuality.temporalSamples;

		}

	}

	if ( rawQuality.spatialSamples !== undefined ) {

		if ( ! Number.isInteger( rawQuality.spatialSamples ) || rawQuality.spatialSamples < 1 ) {

			errors.push( `${ prefix }.spatialSamples must be a positive integer.` );

		} else {

			result.spatialSamples = rawQuality.spatialSamples;

		}

	}

	if ( rawQuality.shutterAngle !== undefined ) {

		if ( typeof rawQuality.shutterAngle !== 'number' || ! Number.isFinite( rawQuality.shutterAngle ) || rawQuality.shutterAngle < 0 || rawQuality.shutterAngle > 360 ) {

			errors.push( `${ prefix }.shutterAngle must be a finite number in [0, 360].` );

		} else {

			result.shutterAngle = rawQuality.shutterAngle;

		}

	}

	if ( rawQuality.bitrate !== undefined ) {

		if ( typeof rawQuality.bitrate !== 'number' || ! Number.isFinite( rawQuality.bitrate ) || rawQuality.bitrate <= 0 ) {

			errors.push( `${ prefix }.bitrate must be a positive finite number.` );

		} else {

			result.bitrate = rawQuality.bitrate;

		}

	}

	return result;

}

/**
 * Validates and normalizes a declarative multi-shot film manifest.
 *
 * Computes exact inclusive `[ startFrame, endFrame ]` ranges per shot, total `durationInFrames`,
 * canonicalizes look & camera presets, validates dimensions/framerates/quality parameters, and
 * emits actionable warnings for non-fatal issues (such as odd H.264 dimensions or `stepFps > fps`).
 *
 * @param {Object} manifest - Raw JSON film manifest object.
 * @return {{ valid: boolean, errors: Array<string>, warnings: Array<string>, normalized: ?Object }} Validation result.
 */
function validateShotManifest( manifest ) {

	const errors = [];
	const warnings = [];

	if ( ! _isPlainObject( manifest ) ) {

		errors.push( 'Manifest must be a plain object.' );
		return { valid: false, errors, warnings, normalized: null };

	}

	// Required top-level fields: name, width, height, fps, shots
	let name = '';

	if ( typeof manifest.name !== 'string' || manifest.name.trim().length === 0 ) {

		errors.push( 'Manifest "name" is required and must be a non-empty string.' );

	} else {

		name = manifest.name.trim();

	}

	let width = 0;

	if ( ! Number.isInteger( manifest.width ) || manifest.width <= 0 ) {

		errors.push( 'Manifest "width" is required and must be a positive integer.' );

	} else {

		width = manifest.width;

		if ( width % 2 !== 0 ) {

			warnings.push( `Manifest "width" (${ width }) is odd; H.264 YUV420 encoding requires even pixel dimensions.` );

		}

	}

	let height = 0;

	if ( ! Number.isInteger( manifest.height ) || manifest.height <= 0 ) {

		errors.push( 'Manifest "height" is required and must be a positive integer.' );

	} else {

		height = manifest.height;

		if ( height % 2 !== 0 ) {

			warnings.push( `Manifest "height" (${ height }) is odd; H.264 YUV420 encoding requires even pixel dimensions.` );

		}

	}

	let fps = 0;

	if ( typeof manifest.fps !== 'number' || ! Number.isFinite( manifest.fps ) || manifest.fps <= 0 ) {

		errors.push( 'Manifest "fps" is required and must be a positive finite number.' );

	} else {

		fps = manifest.fps;

	}

	// Renderer backend (optional, defaults to 'webgpu')
	let renderer = 'webgpu';

	if ( manifest.renderer !== undefined && manifest.renderer !== null ) {

		if ( typeof manifest.renderer !== 'string' ) {

			errors.push( 'Manifest "renderer" must be "webgpu" or "webgl".' );

		} else {

			const lower = manifest.renderer.trim().toLowerCase();

			if ( VALID_RENDERERS.indexOf( lower ) === - 1 ) {

				errors.push( `Manifest "renderer" must be one of ${ VALID_RENDERERS.join( ', ' ) } (received "${ manifest.renderer }").` );

			} else {

				renderer = lower;

			}

		}

	}

	// Global quality settings
	const quality = _validateQuality( manifest.quality, DEFAULT_MANIFEST_QUALITY, 'Manifest "quality"', errors );

	// Optional UE5 Movie Render Queue style global warm-up frames before shot cuts
	let warmUpFrames = 0;

	if ( manifest.warmUpFrames !== undefined && manifest.warmUpFrames !== null ) {

		if ( ! Number.isInteger( manifest.warmUpFrames ) || manifest.warmUpFrames < 0 ) {

			errors.push( 'Manifest "warmUpFrames" must be a non-negative integer.' );

		} else {

			warmUpFrames = manifest.warmUpFrames;

			if ( warmUpFrames > 300 ) {

				warnings.push( `Manifest "warmUpFrames" (${ warmUpFrames }) is very high and may increase offline render time.` );

			}

		}

	}

	// Optional sets list
	const sets = [];
	const knownSetIds = new Set();

	if ( manifest.sets !== undefined && manifest.sets !== null ) {

		if ( ! Array.isArray( manifest.sets ) ) {

			errors.push( 'Manifest "sets" must be an array when provided.' );

		} else {

			for ( let i = 0; i < manifest.sets.length; i ++ ) {

				const entry = manifest.sets[ i ];
				sets.push( _cloneJson( entry ) );

				if ( typeof entry === 'string' && entry.trim().length > 0 ) {

					knownSetIds.add( entry.trim() );

				} else if ( _isPlainObject( entry ) ) {

					if ( typeof entry.id === 'string' && entry.id.trim().length > 0 ) knownSetIds.add( entry.id.trim() );
					if ( typeof entry.name === 'string' && entry.name.trim().length > 0 ) knownSetIds.add( entry.name.trim() );

				}

			}

		}

	}

	// Required shots array
	const normalizedShots = [];
	const seenShotIds = new Set();
	let frameCursor = 0;

	if ( ! Array.isArray( manifest.shots ) || manifest.shots.length === 0 ) {

		errors.push( 'Manifest "shots" is required and must be a non-empty array.' );

	} else {

		for ( let i = 0; i < manifest.shots.length; i ++ ) {

			const rawShot = manifest.shots[ i ];
			const shotLabel = `shots[${ i }]`;

			if ( ! _isPlainObject( rawShot ) ) {

				errors.push( `${ shotLabel } must be an object.` );
				continue;

			}

			// Shot id
			let id = '';

			if ( typeof rawShot.id !== 'string' || rawShot.id.trim().length === 0 ) {

				errors.push( `${ shotLabel }.id is required and must be a non-empty string.` );

			} else {

				id = rawShot.id.trim();

				if ( seenShotIds.has( id ) ) {

					errors.push( `Duplicate shot id "${ id }" at ${ shotLabel }.` );

				} else {

					seenShotIds.add( id );

				}

			}

			// Shot durationFrames
			let durationFrames = 0;

			if ( ! Number.isInteger( rawShot.durationFrames ) || rawShot.durationFrames <= 0 ) {

				errors.push( `${ shotLabel }${ id ? ` ("${ id }")` : '' }.durationFrames is required and must be a positive integer.` );

			} else {

				durationFrames = rawShot.durationFrames;

			}

			// Shot look preset (optional string validated against LOOK_PRESETS, or custom object)
			let look = null;

			if ( rawShot.look !== undefined && rawShot.look !== null ) {

				if ( typeof rawShot.look === 'string' ) {

					const trimmedLook = rawShot.look.trim();
					const upperLook = trimmedLook.toUpperCase();

					if ( LOOK_PRESETS[ trimmedLook ] ) {

						look = trimmedLook;

					} else if ( LOOK_PRESETS[ upperLook ] ) {

						look = upperLook;

					} else {

						errors.push( `${ shotLabel } ("${ id || i }"): Unknown look preset "${ rawShot.look }". Expected one of: ${ Object.keys( LOOK_PRESETS ).join( ', ' ) }.` );

					}

				} else if ( _isPlainObject( rawShot.look ) ) {

					look = _cloneJson( rawShot.look );

				} else {

					errors.push( `${ shotLabel } ("${ id || i }").look must be a preset name string or configuration object.` );

				}

			}

			// Shot camera specification
			let camera = null;

			if ( rawShot.camera !== undefined && rawShot.camera !== null ) {

				if ( ! _isPlainObject( rawShot.camera ) ) {

					errors.push( `${ shotLabel } ("${ id || i }").camera must be an object.` );

				} else {

					const camIn = rawShot.camera;
					camera = _cloneJson( camIn );

					if ( camIn.preset !== undefined && camIn.preset !== null ) {

						if ( typeof camIn.preset !== 'string' ) {

							errors.push( `${ shotLabel } ("${ id || i }").camera.preset must be a sensor preset string.` );

						} else {

							const upperPreset = camIn.preset.trim().toUpperCase();

							if ( ! SENSOR_PRESETS[ upperPreset ] ) {

								errors.push( `${ shotLabel } ("${ id || i }"): Unknown camera sensor preset "${ camIn.preset }". Expected one of: ${ Object.keys( SENSOR_PRESETS ).join( ', ' ) }.` );

							} else {

								camera.preset = upperPreset;

							}

						}

					}

					if ( camIn.focalLength !== undefined && camIn.focalLength !== null ) {

						if ( typeof camIn.focalLength !== 'number' || ! Number.isFinite( camIn.focalLength ) || camIn.focalLength <= 0 ) {

							errors.push( `${ shotLabel } ("${ id || i }").camera.focalLength must be a positive finite number.` );

						}

					}

					if ( camIn.fStop !== undefined && camIn.fStop !== null ) {

						if ( typeof camIn.fStop !== 'number' || ! Number.isFinite( camIn.fStop ) || camIn.fStop <= 0 ) {

							errors.push( `${ shotLabel } ("${ id || i }").camera.fStop must be a positive finite number.` );

						}

					}

					if ( camIn.focusDistance !== undefined && camIn.focusDistance !== null ) {

						if ( typeof camIn.focusDistance !== 'number' || ! Number.isFinite( camIn.focusDistance ) || camIn.focusDistance <= 0 ) {

							errors.push( `${ shotLabel } ("${ id || i }").camera.focusDistance must be a positive finite number.` );

						}

					}

					if ( camIn.rail !== undefined && camIn.rail !== null ) {

						if ( ! _isPlainObject( camIn.rail ) ) {

							errors.push( `${ shotLabel } ("${ id || i }").camera.rail must be an object.` );

						} else if ( camIn.rail.points !== undefined && ( ! Array.isArray( camIn.rail.points ) || camIn.rail.points.length < 2 ) ) {

							errors.push( `${ shotLabel } ("${ id || i }").camera.rail.points must be an array with at least 2 control points.` );

						}

					}

					if ( camIn.crane !== undefined && camIn.crane !== null ) {

						if ( ! _isPlainObject( camIn.crane ) ) {

							errors.push( `${ shotLabel } ("${ id || i }").camera.crane must be an object.` );

						} else if ( camIn.crane.armLength !== undefined && ( typeof camIn.crane.armLength !== 'number' || ! Number.isFinite( camIn.crane.armLength ) || camIn.crane.armLength <= 0 ) ) {

							errors.push( `${ shotLabel } ("${ id || i }").camera.crane.armLength must be a positive finite number.` );

						}

					}

					if ( camIn.rail && camIn.crane ) {

						warnings.push( `${ shotLabel } ("${ id || i }") defines both camera.rail and camera.crane; resolve precedence explicitly in the rig.` );

					}

					if ( camIn.handheld !== undefined && camIn.handheld !== null ) {

						if ( typeof camIn.handheld !== 'boolean' && ! _isPlainObject( camIn.handheld ) ) {

							errors.push( `${ shotLabel } ("${ id || i }").camera.handheld must be a boolean or configuration object.` );

						}

					}

				}

			}

			// Optional layers array
			let layers = [];

			if ( rawShot.layers !== undefined && rawShot.layers !== null ) {

				if ( ! Array.isArray( rawShot.layers ) ) {

					errors.push( `${ shotLabel } ("${ id || i }").layers must be an array.` );

				} else {

					layers = _cloneJson( rawShot.layers );

				}

			}

			// Optional variants map
			let variants = {};

			if ( rawShot.variants !== undefined && rawShot.variants !== null ) {

				if ( ! _isPlainObject( rawShot.variants ) ) {

					errors.push( `${ shotLabel } ("${ id || i }").variants must be a plain object mapping variant sets to selections.` );

				} else {

					variants = _cloneJson( rawShot.variants );

				}

			}

			// Optional stepFps (stepped animation frame rate, e.g. 12 for on-twos at 24fps)
			let stepFps = null;

			if ( rawShot.stepFps !== undefined && rawShot.stepFps !== null ) {

				if ( typeof rawShot.stepFps !== 'number' || ! Number.isFinite( rawShot.stepFps ) || rawShot.stepFps <= 0 ) {

					errors.push( `${ shotLabel } ("${ id || i }").stepFps must be a positive finite number.` );

				} else {

					stepFps = rawShot.stepFps;

					if ( fps > 0 && stepFps > fps ) {

						warnings.push( `${ shotLabel } ("${ id || i }").stepFps (${ stepFps }) exceeds timeline fps (${ fps }).` );

					}

				}

			}

			// Optional set reference check
			const shotSet = rawShot.set !== undefined && rawShot.set !== null ? rawShot.set : null;

			if ( shotSet !== null && typeof shotSet === 'string' && knownSetIds.size > 0 && ! knownSetIds.has( shotSet.trim() ) ) {

				warnings.push( `${ shotLabel } ("${ id || i }") references set "${ shotSet }" which is not declared in manifest.sets.` );

			}

			// Optional per-shot quality overrides
			const shotQuality = _validateQuality( rawShot.quality, quality, `${ shotLabel } ("${ id || i }").quality`, errors );

			// Optional per-shot UE5 MRQ warm-up frames (inherits manifest warmUpFrames when omitted)
			let shotWarmUpFrames = warmUpFrames;

			if ( rawShot.warmUpFrames !== undefined && rawShot.warmUpFrames !== null ) {

				if ( ! Number.isInteger( rawShot.warmUpFrames ) || rawShot.warmUpFrames < 0 ) {

					errors.push( `${ shotLabel } ("${ id || i }").warmUpFrames must be a non-negative integer.` );

				} else {

					shotWarmUpFrames = rawShot.warmUpFrames;

					if ( shotWarmUpFrames > 300 ) {

						warnings.push( `${ shotLabel } ("${ id || i }").warmUpFrames (${ shotWarmUpFrames }) is very high and may increase offline render time.` );

					}

				}

			}

			// Compute exact inclusive frame range [ startFrame, endFrame ]
			const startFrame = frameCursor;
			const endFrame = durationFrames > 0 ? frameCursor + durationFrames - 1 : frameCursor;
			frameCursor += durationFrames;

			const safeFps = fps > 0 ? fps : 1;

			normalizedShots.push( {
				id,
				durationFrames,
				startFrame,
				endFrame,
				startTime: startFrame / safeFps,
				endTime: ( endFrame + 1 ) / safeFps,
				durationSeconds: durationFrames / safeFps,
				look,
				camera,
				layers,
				variants,
				stepFps,
				warmUpFrames: shotWarmUpFrames,
				set: shotSet,
				quality: shotQuality,
				meta: rawShot.meta !== undefined ? _cloneJson( rawShot.meta ) : null
			} );

		}

	}

	const valid = errors.length === 0;

	if ( ! valid ) {

		return { valid: false, errors, warnings, normalized: null };

	}

	const durationInFrames = frameCursor;

	const normalized = {
		name,
		width,
		height,
		fps,
		renderer,
		quality,
		warmUpFrames,
		sets,
		shots: normalizedShots,
		durationInFrames,
		durationSeconds: durationInFrames / fps
	};

	return { valid: true, errors, warnings, normalized };

}

/**
 * Ensures a manifest is normalized (auto-validates raw manifests or throws if invalid).
 *
 * @private
 * @param {Object} manifest - Normalized or raw manifest object.
 * @return {Object} Normalized manifest.
 */
function _ensureNormalized( manifest ) {

	if (
		_isPlainObject( manifest ) &&
		Number.isInteger( manifest.durationInFrames ) &&
		Array.isArray( manifest.shots ) &&
		manifest.shots.length > 0 &&
		Number.isInteger( manifest.shots[ 0 ].startFrame ) &&
		Number.isInteger( manifest.shots[ 0 ].endFrame )
	) {

		return manifest;

	}

	const result = validateShotManifest( manifest );

	if ( ! result.valid || ! result.normalized ) {

		throw new Error( `ShotManifest: Invalid manifest — ${ result.errors.join( '; ' ) }` );

	}

	return result.normalized;

}

/**
 * Resolves the active shot, local timing, global timing, and shot-cut state at `frameIndex`.
 * Uses O(log N) binary search over contiguous `[ startFrame, endFrame ]` shot intervals.
 *
 * Returns `null` when `frameIndex` falls outside `[ 0, normalizedManifest.durationInFrames )`.
 *
 * @param {Object} normalizedManifest - Normalized manifest returned by {@link validateShotManifest} (or raw valid manifest).
 * @param {number} frameIndex - Zero-based timeline frame index (supports fractional sub-frame indices for motion blur).
 * @return {?{
 *   shot: Object,
 *   shotIndex: number,
 *   localFrame: number,
 *   localTime: number,
 *   globalTime: number,
 *   isShotCut: boolean,
 *   steppedLocalTime: number
 * }} Resolved shot state or `null` if out of range.
 */
function resolveShotAtFrame( normalizedManifest, frameIndex ) {

	const manifest = _ensureNormalized( normalizedManifest );

	if ( typeof frameIndex !== 'number' || ! Number.isFinite( frameIndex ) ) {

		throw new Error( 'ShotManifest.resolveShotAtFrame: frameIndex must be a finite number.' );

	}

	if ( frameIndex < 0 || frameIndex >= manifest.durationInFrames ) {

		return null;

	}

	const shots = manifest.shots;
	const targetInt = Math.floor( frameIndex );

	let lo = 0;
	let hi = shots.length - 1;
	let foundIndex = - 1;

	while ( lo <= hi ) {

		const mid = ( lo + hi ) >>> 1;
		const shot = shots[ mid ];

		if ( targetInt < shot.startFrame ) {

			hi = mid - 1;

		} else if ( targetInt > shot.endFrame ) {

			lo = mid + 1;

		} else {

			foundIndex = mid;
			break;

		}

	}

	if ( foundIndex === - 1 ) {

		return null;

	}

	const shot = shots[ foundIndex ];
	const localFrame = frameIndex - shot.startFrame;
	const localTime = localFrame / manifest.fps;
	const globalTime = frameIndex / manifest.fps;
	const isShotCut = localFrame === 0;
	const steppedLocalTime = shot.stepFps !== null && shot.stepFps > 0
		? Math.floor( localTime * shot.stepFps ) / shot.stepFps
		: localTime;
	const shotWarmUp = Number.isInteger( shot.warmUpFrames ) && shot.warmUpFrames > 0 ? shot.warmUpFrames : 0;

	return {
		shot,
		shotIndex: foundIndex,
		localFrame,
		localTime,
		globalTime,
		isShotCut,
		warmUpFrames: isShotCut ? shotWarmUp : 0,
		steppedLocalTime
	};

}

/**
 * Generates an ordered sequence of render chunk jobs covering the entire manifest without
 * crossing shot boundaries, ready for `HeadlessRunner.renderVideo` and `concatMp4Chunks`.
 *
 * Each job uses inclusive `[ fromFrame, toFrame ]` global frame indices matching
 * `HeadlessRunner.renderVideo({ fromFrame, toFrame })`.
 *
 * @param {Object} normalizedManifest - Normalized manifest from {@link validateShotManifest} (or raw valid manifest).
 * @param {Object} [options={}] - Chunking options.
 * @param {number} [options.maxChunkFrames=Infinity] - Maximum frames per render chunk (positive integer or `Infinity` for one chunk per shot).
 * @return {Array<{
 *   chunkId: string,
 *   shotId: string,
 *   shotIndex: number,
 *   chunkIndex: number,
 *   fromFrame: number,
 *   toFrame: number,
 *   frameCount: number,
 *   look: (string|Object|null),
 *   renderer: string,
 *   width: number,
 *   height: number,
 *   fps: number,
 *   bitrate: number
 * }>} Ordered render chunk jobs.
 */
function createShotManifestPlan( normalizedManifest, options = {} ) {

	const manifest = _ensureNormalized( normalizedManifest );
	const rawMax = options && options.maxChunkFrames !== undefined ? options.maxChunkFrames : Infinity;

	if ( rawMax !== Infinity && ( ! Number.isInteger( rawMax ) || rawMax < 1 ) ) {

		throw new RangeError( `ShotManifest.createShotManifestPlan: maxChunkFrames must be a positive integer or Infinity (received ${ rawMax }).` );

	}

	const chunks = [];
	let chunkIndex = 0;

	for ( let s = 0; s < manifest.shots.length; s ++ ) {

		const shot = manifest.shots[ s ];
		const safeShotSlug = shot.id.replace( /[^a-zA-Z0-9_-]+/g, '_' );
		let cursor = shot.startFrame;

		while ( cursor <= shot.endFrame ) {

			const chunkEnd = rawMax === Infinity
				? shot.endFrame
				: Math.min( shot.endFrame, cursor + rawMax - 1 );

			const paddedIdx = String( chunkIndex ).padStart( 3, '0' );
			const chunkId = `chunk_${ paddedIdx }_${ safeShotSlug }_${ cursor }_${ chunkEnd }`;
			const isShotStart = cursor === shot.startFrame;
			const chunkWarmUp = isShotStart && Number.isInteger( shot.warmUpFrames ) && shot.warmUpFrames > 0
				? shot.warmUpFrames
				: 0;

			chunks.push( {
				chunkId,
				shotId: shot.id,
				shotIndex: s,
				chunkIndex,
				fromFrame: cursor,
				toFrame: chunkEnd,
				frameCount: chunkEnd - cursor + 1,
				warmUpFrames: chunkWarmUp,
				look: shot.look,
				renderer: manifest.renderer,
				width: manifest.width,
				height: manifest.height,
				fps: manifest.fps,
				bitrate: shot.quality ? shot.quality.bitrate : manifest.quality.bitrate
			} );

			chunkIndex ++;
			cursor = chunkEnd + 1;

		}

	}

	return chunks;

}

export {
	VALID_RENDERERS,
	DEFAULT_MANIFEST_QUALITY,
	validateShotManifest,
	resolveShotAtFrame,
	createShotManifestPlan
};
