/**
 * Deterministic Closed-Loop Cinema Auto-Lighting Balance Analyzer & Tuner for Rusty3JS.
 *
 * Uses Rusty3JS's Rust/WASM-accelerated photometric {@link evaluateLightingQuality} (8.48x speedup)
 * to diagnose blown highlights, crushed shadows, flat key-to-fill contrast, and weak subject-background
 * separation, then computes damped, physically bounded adjustments for exposure, key, fill, rim,
 * and environment intensity.
 *
 * 100% WebGL + WebGPU safe (zero DOM or Node-only imports).
 *
 * @module AutoLightingTuner
 */

import {
	LIGHTING_TARGETS,
	evaluateLightingQuality
} from './LightingMetrics.js';

function _clamp( v, lo, hi ) {

	return v < lo ? lo : ( v > hi ? hi : v );

}

/**
 * Computes damped, physically bounded lighting adjustments from a {@link evaluateLightingQuality} report.
 *
 * @param {Object} report - Photometric report returned by `evaluateLightingQuality()`.
 * @param {(string|Object)} [targetProfile='STUDIO_PORTRAIT'] - Target key in {@link LIGHTING_TARGETS} or custom target config.
 * @param {Object} [options={}] - Controller options (`{ damping = 0.65, targetScore = 82 }`).
 * @return {{
 *   exposureGain: number,
 *   keyGain: number,
 *   fillGain: number,
 *   rimGain: number,
 *   envGain: number,
 *   converged: boolean,
 *   score: number,
 *   grade: string,
 *   actions: Array<string>
 * }} Recommended multiplicative lighting gains and diagnostics.
 */
export function computeLightingAdjustments( report, targetProfile = 'STUDIO_PORTRAIT', options = {} ) {

	if ( ! report || typeof report !== 'object' ) {

		throw new Error( 'computeLightingAdjustments: valid report from evaluateLightingQuality() is required.' );

	}

	const opts = options || {};
	const damping = _clamp( opts.damping !== undefined ? opts.damping : 0.65, 0.1, 1.0 );
	const targetScore = opts.targetScore !== undefined ? opts.targetScore : 82;

	let target = LIGHTING_TARGETS.STUDIO_PORTRAIT;

	if ( typeof targetProfile === 'string' ) {

		const key = targetProfile.trim().toUpperCase();
		if ( LIGHTING_TARGETS[ key ] ) target = LIGHTING_TARGETS[ key ];

	} else if ( targetProfile && typeof targetProfile === 'object' ) {

		target = Object.assign( {}, LIGHTING_TARGETS.STUDIO_PORTRAIT, targetProfile );

	}

	const m = report.metrics || report;
	const score = typeof report.score === 'number' ? report.score : 0;
	const grade = report.grade || 'F';
	const actions = [];

	let exposureGain = 1.0;
	let keyGain = 1.0;
	let fillGain = 1.0;
	let rimGain = 1.0;
	let envGain = 1.0;

	// 1. Highlight clipping protection (reduce exposure & key gently)
	if ( m.clippedPercent > target.maxClippedPercent ) {

		const excess = m.clippedPercent - target.maxClippedPercent;
		const pull = _clamp( 1.0 - ( 0.08 + excess * 0.015 ) * damping, 0.58, 0.94 );
		exposureGain *= pull;
		keyGain *= Math.sqrt( pull );
		actions.push( `Reduce clipped highlights (${ m.clippedPercent.toFixed( 1 ) }% > ${ target.maxClippedPercent }%) via exposure x${ pull.toFixed( 2 ) }` );

	}

	// 2. Crushed blacks / overly dark shadow floor protection (lift fill & env)
	if ( m.crushedPercent > target.maxCrushedPercent || m.shadowFloorLuma < target.shadowFloorMin ) {

		const lift = _clamp( 1.0 + 0.35 * damping, 1.08, 1.55 );
		fillGain *= lift;
		envGain *= _clamp( 1.0 + 0.25 * damping, 1.05, 1.35 );
		actions.push( `Lift crushed shadow floor (${ m.crushedPercent.toFixed( 1 ) }% crushed) via fill x${ lift.toFixed( 2 ) }` );

	} else if ( m.shadowFloorLuma > target.shadowFloorMax ) {

		const cut = _clamp( 1.0 - 0.28 * damping, 0.62, 0.92 );
		fillGain *= cut;
		envGain *= cut;
		actions.push( `Deepen milky shadow floor (${ m.shadowFloorLuma.toFixed( 3 ) } > ${ target.shadowFloorMax }) via fill/env x${ cut.toFixed( 2 ) }` );

	}

	// 3. Key-to-Fill contrast sculpting toward cinematic ideal ratio
	if ( Number.isFinite( m.keyToFillRatio ) && m.keyToFillRatio > 0 ) {

		if ( m.keyToFillRatio < target.keyToFillMin ) {

			const ratioBoost = Math.sqrt( _clamp( target.keyToFillIdeal / Math.max( 0.5, m.keyToFillRatio ), 1.0, 2.6 ) );
			const kMul = 1.0 + ( ratioBoost - 1.0 ) * damping;
			const fMul = 1.0 / ( 1.0 + ( ratioBoost - 1.0 ) * damping * 0.8 );
			keyGain *= _clamp( kMul, 1.05, 1.55 );
			fillGain *= _clamp( fMul, 0.62, 0.95 );
			actions.push( `Increase key:fill contrast (${ m.keyToFillRatio.toFixed( 1 ) }:1 -> ${ target.keyToFillIdeal }:1)` );

		} else if ( m.keyToFillRatio > target.keyToFillMax ) {

			const fMul = 1.0 + 0.38 * damping;
			fillGain *= _clamp( fMul, 1.08, 1.55 );
			actions.push( `Soften excessive key:fill ratio (${ m.keyToFillRatio.toFixed( 1 ) }:1 -> ${ target.keyToFillIdeal }:1)` );

		}

	}

	// 4. Subject-to-background separation (rim & key polish)
	const absSep = Number.isFinite( m.absSubjectSeparationStops )
		? m.absSubjectSeparationStops
		: ( Number.isFinite( m.subjectSeparationStops ) ? Math.abs( m.subjectSeparationStops ) : NaN );

	if ( Number.isFinite( absSep ) && absSep < target.subjectSepMinStops ) {

		const rMul = _clamp( 1.0 + 0.42 * damping, 1.1, 1.65 );
		rimGain *= rMul;
		actions.push( `Boost rim separation (${ absSep.toFixed( 2 ) } stops < ${ target.subjectSepMinStops }) via rim x${ rMul.toFixed( 2 ) }` );

	}

	// 5. Overall midtone/peak exposure check when frame is severely under-exposed
	const underExposed = ( Number.isFinite( m.subjectMedianLinear ) && m.subjectMedianLinear < 0.045 )
		|| ( Number.isFinite( m.highlightP99Luma ) && m.highlightP99Luma < 0.35 );

	if ( underExposed && m.clippedPercent < target.maxClippedPercent * 0.5 ) {

		const expLift = _clamp( 1.0 + 0.35 * damping, 1.08, 1.5 );
		exposureGain *= expLift;
		actions.push( `Lift under-exposed frame (p99=${ Number( m.highlightP99Luma || 0 ).toFixed( 3 ) }) via exposure x${ expLift.toFixed( 2 ) }` );

	}

	const converged = score >= targetScore && actions.length === 0;

	return {
		exposureGain: _clamp( exposureGain, 0.5, 2.0 ),
		keyGain: _clamp( keyGain, 0.5, 2.0 ),
		fillGain: _clamp( fillGain, 0.5, 2.0 ),
		rimGain: _clamp( rimGain, 0.5, 2.0 ),
		envGain: _clamp( envGain, 0.5, 2.0 ),
		converged,
		score,
		grade,
		actions
	};

}

function _scaleLight( light, gain ) {

	if ( ! light || gain === 1.0 ) return;

	if ( typeof light.intensity === 'number' ) {

		light.intensity = Math.max( 0, light.intensity * gain );

	}

	if ( light.areaLight && typeof light.areaLight.intensity === 'number' ) {

		light.areaLight.intensity = Math.max( 0, light.areaLight.intensity * gain );

	}

	if ( light.shadowLight && typeof light.shadowLight.intensity === 'number' ) {

		light.shadowLight.intensity = Math.max( 0, light.shadowLight.intensity * gain );

	}

}

/**
 * Applies multiplicative gains from {@link computeLightingAdjustments} to a `StudioLightRig`,
 * custom `{ key, fill, rim, scene }` light map, and/or renderer exposure.
 *
 * @param {?Object} lightsOrRig - `StudioLightRig`, `{ key, fill, rim, scene }`, or single light.
 * @param {Object} adjustments - Gains object returned by `computeLightingAdjustments()`.
 * @param {?Object} [renderer=null] - Optional renderer with `.toneMappingExposure` or `CinemaPipeline` with `.nodes.cinePost`.
 * @return {Object} The applied adjustments.
 */
export function applyLightingAdjustments( lightsOrRig, adjustments, renderer = null ) {

	if ( ! adjustments ) return adjustments;

	if ( lightsOrRig ) {

		if ( lightsOrRig.keyLight || lightsOrRig.fillLight || lightsOrRig.rimLight ) {

			_scaleLight( lightsOrRig.keyLight, adjustments.keyGain );
			_scaleLight( lightsOrRig.fillLight, adjustments.fillGain );
			_scaleLight( lightsOrRig.rimLight, adjustments.rimGain );

		} else if ( lightsOrRig.key || lightsOrRig.fill || lightsOrRig.rim ) {

			_scaleLight( lightsOrRig.key, adjustments.keyGain );
			_scaleLight( lightsOrRig.fill, adjustments.fillGain );
			_scaleLight( lightsOrRig.rim, adjustments.rimGain );

		} else if ( typeof lightsOrRig.intensity === 'number' ) {

			_scaleLight( lightsOrRig, adjustments.keyGain );

		}

		if ( lightsOrRig.scene && typeof lightsOrRig.scene.environmentIntensity === 'number' ) {

			lightsOrRig.scene.environmentIntensity = _clamp(
				lightsOrRig.scene.environmentIntensity * adjustments.envGain,
				0.05,
				3.0
			);

		}

	}

	if ( renderer ) {

		if ( renderer.nodes && renderer.nodes.cinePost && renderer.nodes.cinePost.exposure && renderer.nodes.cinePost.exposure.isUniformNode ) {

			renderer.nodes.cinePost.exposure.value = _clamp(
				renderer.nodes.cinePost.exposure.value * adjustments.exposureGain,
				0.2,
				4.0
			);

		} else if ( typeof renderer.toneMappingExposure === 'number' ) {

			renderer.toneMappingExposure = _clamp(
				renderer.toneMappingExposure * adjustments.exposureGain,
				0.2,
				4.0
			);

		}

	}

	return adjustments;

}

/**
 * Runs a deterministic closed-loop lighting calibration pass over up to `maxIterations` steps,
 * capturing a frame, evaluating photometric quality via Rust/WASM `evaluateLightingQuality`,
 * and applying damped light/exposure adjustments until the target lighting score is reached.
 *
 * @param {Object} options - Tuning session options.
 * @param {function(number): (Promise<Object>|Object)} options.captureFrame - Callback returning `{ rgba, width, height, subjectMask?, normalRGBA? }`.
 * @param {?Object} [options.lights=null] - `StudioLightRig` or `{ key, fill, rim, scene }` target to tune.
 * @param {?Object} [options.renderer=null] - Optional renderer or `CinemaPipeline` for exposure tuning.
 * @param {(string|Object)} [options.target='STUDIO_PORTRAIT'] - Target lighting profile in `LIGHTING_TARGETS`.
 * @param {number} [options.maxIterations=4] - Maximum tuning iterations (`1..10`).
 * @param {number} [options.targetScore=82] - Stop early once photometric score meets or exceeds this value.
 * @param {number} [options.damping=0.65] - Step damping factor in `[ 0.1, 1.0 ]`.
 * @param {Array<number>} [options.keyDirection] - Optional world/view key-light direction hint for `evaluateLightingQuality`.
 * @return {Promise<{
 *   converged: boolean,
 *   iterations: number,
 *   initialScore: number,
 *   finalScore: number,
 *   finalGrade: string,
 *   finalReport: Object,
 *   history: Array<Object>
 * }>} Closed-loop tuning summary.
 */
export async function autoTuneSceneLighting( options = {} ) {

	if ( ! options || typeof options.captureFrame !== 'function' ) {

		throw new Error( 'autoTuneSceneLighting: options.captureFrame( iteration ) callback is required.' );

	}

	const maxIterations = Math.min( 10, Math.max( 1, Math.floor( options.maxIterations !== undefined ? options.maxIterations : 4 ) ) );
	const target = options.target || 'STUDIO_PORTRAIT';
	const targetScore = options.targetScore !== undefined ? options.targetScore : 82;
	const damping = options.damping !== undefined ? options.damping : 0.65;
	const history = [];
	let finalReport = null;
	let converged = false;

	for ( let iter = 0; iter < maxIterations; iter ++ ) {

		const frame = await options.captureFrame( iter );
		const report = evaluateLightingQuality( frame.rgba, frame.width, frame.height, {
			target,
			subjectMask: frame.subjectMask || options.subjectMask || null,
			normalRGBA: frame.normalRGBA || options.normalRGBA || null,
			keyDirection: options.keyDirection
		} );

		const adjustments = computeLightingAdjustments( report, target, { damping, targetScore } );
		history.push( {
			iteration: iter,
			score: report.score,
			grade: report.grade,
			keyToFillRatio: report.keyToFillRatio,
			clippedPercent: report.clippedPercent,
			crushedPercent: report.crushedPercent,
			shadowFloorLuma: report.shadowFloorLuma,
			adjustments
		} );
		finalReport = report;

		if ( adjustments.converged || report.score >= targetScore ) {

			converged = true;
			break;

		}

		if ( iter < maxIterations - 1 ) {

			applyLightingAdjustments( options.lights || null, adjustments, options.renderer || null );

		}

	}

	return {
		converged,
		iterations: history.length,
		initialScore: history.length > 0 ? history[ 0 ].score : 0,
		finalScore: finalReport ? finalReport.score : 0,
		finalGrade: finalReport ? finalReport.grade : 'F',
		finalReport,
		history
	};

}
