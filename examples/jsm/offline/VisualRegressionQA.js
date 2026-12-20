/**
 * Pure-JS Golden-Frame Visual Regression QA & Diff Report Suite for Rusty3JS v0.8.0.
 *
 * Compares baseline golden RGBA frames against candidate renders using Rust/WASM-accelerated
 * perceptual image quality metrics (`PSNR`, `SSIM`, `MAE`, `MSE`, changed-pixel percentage),
 * blank/corrupt frame checks, photometric cinematography lighting scores, and amplified visual
 * diff heatmaps. Formats both compact CLI regression tables and self-contained dark-studio
 * HTML visual regression reports.
 *
 * Zero `'three'` imports and zero Node-only imports — runs identically in headless Node QA,
 * CI pipelines, and browser studio dashboards.
 *
 * @module VisualRegressionQA
 */

import {
	computeMSE,
	computePSNR,
	computeMAE,
	computeSSIM,
	detectBlankOrCorruptFrame,
	computeDiffHeatmapRGBA
} from './FrameQualityMetrics.js';
import { evaluateLightingQuality } from '../cine/LightingMetrics.js';

/**
 * Frozen default pass/fail thresholds for golden-frame visual regression QA.
 *
 * @constant
 * @type {Readonly<{
 *   minPSNR: number,
 *   minSSIM: number,
 *   maxMAE: number,
 *   maxChangedPercent: number,
 *   minLightingScore: number,
 *   allowBlank: boolean
 * }>}
 */
export const DEFAULT_REGRESSION_THRESHOLDS = Object.freeze( {
	minPSNR: 34.0,
	minSSIM: 0.94,
	maxMAE: 6.0,
	maxChangedPercent: 8.0,
	minLightingScore: 45,
	allowBlank: false
} );

/**
 * Escapes HTML special characters for safe embedding inside generated reports.
 *
 * @private
 * @param {any} str - Raw string value.
 * @return {string} HTML-escaped string.
 */
function _escapeHtml( str ) {

	return String( str )
		.replace( /&/g, '&amp;' )
		.replace( /</g, '&lt;' )
		.replace( />/g, '&gt;' )
		.replace( /"/g, '&quot;' );

}

/**
 * Formats a PSNR scalar for compact human-readable output.
 *
 * @private
 * @param {number} psnr - PSNR value in dB.
 * @return {string} Formatted PSNR string.
 */
function _formatPSNR( psnr ) {

	if ( psnr === Infinity ) return 'INF dB';
	if ( ! Number.isFinite( psnr ) ) return 'NaN dB';
	return `${ psnr.toFixed( 2 ) } dB`;

}

/**
 * Normalizes and validates a frame object (`{ rgba, width, height }` or `{ data, width, height }`).
 *
 * @private
 * @param {Object} frame - Frame record.
 * @param {string} label - Parameter label for error messages.
 * @return {{ rgba: (Uint8Array|Uint8ClampedArray|Float32Array|Array<number>), width: number, height: number, raw: Object }} Validated frame.
 */
function _extractFrame( frame, label ) {

	if ( ! frame || typeof frame !== 'object' ) {

		throw new TypeError( `VisualRegressionQA: ${ label } must be a frame object with { rgba, width, height }.` );

	}

	const rgba = frame.rgba !== undefined ? frame.rgba : frame.data;
	const width = frame.width;
	const height = frame.height;

	if ( ! rgba || typeof rgba.length !== 'number' ) {

		throw new TypeError( `VisualRegressionQA: ${ label }.rgba must be a typed array or array-like RGBA buffer.` );

	}

	if ( ! Number.isInteger( width ) || width <= 0 || ! Number.isInteger( height ) || height <= 0 ) {

		throw new RangeError( `VisualRegressionQA: ${ label } dimensions must be positive integers (received ${ width }x${ height }).` );

	}

	const required = width * height * 4;

	if ( rgba.length < required ) {

		throw new RangeError( `VisualRegressionQA: ${ label }.rgba length (${ rgba.length }) is smaller than ${ width } * ${ height } * 4 (${ required }).` );

	}

	return { rgba, width, height, raw: frame };

}

/**
 * Compares a single candidate RGBA frame against a golden baseline frame using perceptual
 * similarity (`PSNR`, `SSIM`, `MAE`, `MSE`), blank/corrupt detection, photometric lighting
 * scoring, and amplified RGBA diff heatmap synthesis.
 *
 * @param {Object} baselineFrame - Golden baseline frame `{ rgba, width, height, name?, dataUrl?, subjectMask? }`.
 * @param {Object} candidateFrame - Candidate rendered frame `{ rgba, width, height, name?, dataUrl?, subjectMask? }`.
 * @param {Object} [options={}] - Threshold overrides and comparison options.
 * @param {string} [options.name] - Display identifier for this comparison.
 * @param {number} [options.minPSNR=34.0] - Minimum passing PSNR in dB.
 * @param {number} [options.minSSIM=0.94] - Minimum passing windowed SSIM in `[0, 1]`.
 * @param {number} [options.maxMAE=6.0] - Maximum passing Mean Absolute Error.
 * @param {number} [options.maxChangedPercent=8.0] - Maximum passing percentage of changed pixels.
 * @param {number} [options.minLightingScore=45] - Minimum passing candidate lighting score (`0..100`).
 * @param {boolean} [options.allowBlank=false] - Whether blank/flat candidate frames are permitted.
 * @param {number} [options.maeThreshold=2] - Per-pixel delta threshold forwarded to `computeMAE`.
 * @param {number} [options.ssimWindowSize=8] - Window size forwarded to `computeSSIM`.
 * @param {number} [options.ssimStride=4] - Window stride forwarded to `computeSSIM`.
 * @param {number} [options.heatmapGain=6.0] - Amplification gain forwarded to `computeDiffHeatmapRGBA`.
 * @param {boolean} [options.includeHeatmap=true] - Whether to generate `diffHeatmapRGBA`.
 * @param {boolean} [options.includeAlpha=false] - Whether to include alpha in `MSE`/`PSNR`/`MAE`.
 * @param {string} [options.lightingTarget='STUDIO_PORTRAIT'] - `LIGHTING_TARGETS` profile for lighting evaluation.
 * @return {{
 *   name: string,
 *   status: string,
 *   passed: boolean,
 *   width: number,
 *   height: number,
 *   mse: number,
 *   psnr: number,
 *   ssim: number,
 *   mae: number,
 *   changedPercent: number,
 *   lightingScore: number,
 *   lightingDelta: number,
 *   isBlank: boolean,
 *   failures: Array<string>,
 *   warnings: Array<string>,
 *   diffHeatmapRGBA: ?Uint8ClampedArray
 * }} Detailed per-frame visual regression verdict.
 */
export function compareFrameRegression( baselineFrame, candidateFrame, options = {} ) {

	const base = _extractFrame( baselineFrame, 'baselineFrame' );
	const cand = _extractFrame( candidateFrame, 'candidateFrame' );

	if ( base.width !== cand.width || base.height !== cand.height ) {

		throw new RangeError(
			`VisualRegressionQA.compareFrameRegression: dimension mismatch (${ base.width }x${ base.height } vs ${ cand.width }x${ cand.height }).`
		);

	}

	const opts = options || {};
	const name = opts.name || cand.raw.name || base.raw.name || 'frame';

	const minPSNR = opts.minPSNR !== undefined ? opts.minPSNR : DEFAULT_REGRESSION_THRESHOLDS.minPSNR;
	const minSSIM = opts.minSSIM !== undefined ? opts.minSSIM : DEFAULT_REGRESSION_THRESHOLDS.minSSIM;
	const maxMAE = opts.maxMAE !== undefined ? opts.maxMAE : DEFAULT_REGRESSION_THRESHOLDS.maxMAE;
	const maxChangedPercent = opts.maxChangedPercent !== undefined ? opts.maxChangedPercent : DEFAULT_REGRESSION_THRESHOLDS.maxChangedPercent;
	const minLightingScore = opts.minLightingScore !== undefined ? opts.minLightingScore : DEFAULT_REGRESSION_THRESHOLDS.minLightingScore;
	const allowBlank = opts.allowBlank !== undefined ? Boolean( opts.allowBlank ) : DEFAULT_REGRESSION_THRESHOLDS.allowBlank;

	const maeThreshold = opts.maeThreshold !== undefined ? opts.maeThreshold : 2;
	const ssimWindowSize = opts.ssimWindowSize !== undefined ? opts.ssimWindowSize : 8;
	const ssimStride = opts.ssimStride !== undefined ? opts.ssimStride : 4;
	const heatmapGain = opts.heatmapGain !== undefined ? opts.heatmapGain : 6.0;
	const includeHeatmap = opts.includeHeatmap !== undefined ? Boolean( opts.includeHeatmap ) : true;
	const includeAlpha = Boolean( opts.includeAlpha );
	const lightingTarget = opts.lightingTarget || cand.raw.target || base.raw.target || 'STUDIO_PORTRAIT';

	const width = base.width;
	const height = base.height;

	const mse = computeMSE( base.rgba, cand.rgba, { includeAlpha } );
	const psnr = computePSNR( base.rgba, cand.rgba, { includeAlpha } );
	const maeRes = computeMAE( base.rgba, cand.rgba, { threshold: maeThreshold, includeAlpha } );
	const ssimRes = computeSSIM( base.rgba, cand.rgba, width, height, { windowSize: ssimWindowSize, stride: ssimStride } );
	const blankCheck = detectBlankOrCorruptFrame( cand.rgba, width, height );

	const baseLight = evaluateLightingQuality( base.rgba, width, height, {
		target: lightingTarget,
		subjectMask: base.raw.subjectMask || null
	} );
	const candLight = evaluateLightingQuality( cand.rgba, width, height, {
		target: lightingTarget,
		subjectMask: cand.raw.subjectMask || null
	} );

	const diffHeatmapRGBA = includeHeatmap
		? computeDiffHeatmapRGBA( base.rgba, cand.rgba, width, height, { gain: heatmapGain } )
		: null;

	const mae = maeRes.mae;
	const changedPercent = maeRes.changedPixelFraction * 100.0;
	const ssim = ssimRes.ssim;
	const lightingScore = candLight.score;
	const rawLightDelta = candLight.score - baseLight.score;
	const lightingDelta = Math.round( rawLightDelta * 100 ) / 100 === 0 ? 0 : Math.round( rawLightDelta * 100 ) / 100;
	const isBlank = Boolean( blankCheck.isBlank || blankCheck.hasNonFinite );

	const failures = [];
	const warnings = [];

	if ( blankCheck.hasNonFinite ) {

		failures.push( `Corrupt candidate frame: ${ blankCheck.reasons.join( '; ' ) }` );

	} else if ( blankCheck.isBlank && ! allowBlank ) {

		failures.push( `Blank/flat candidate frame: ${ blankCheck.reasons.join( '; ' ) }` );

	}

	if ( Number.isNaN( psnr ) || psnr < minPSNR ) {

		failures.push( `PSNR ${ _formatPSNR( psnr ) } is below minimum ${ minPSNR } dB.` );

	} else if ( Number.isFinite( psnr ) && psnr < minPSNR + 3.0 ) {

		warnings.push( `PSNR ${ psnr.toFixed( 2 ) } dB is within 3.0 dB of threshold (${ minPSNR } dB).` );

	}

	if ( Number.isNaN( ssim ) || ssim < minSSIM ) {

		const ssimStr = Number.isFinite( ssim ) ? ssim.toFixed( 4 ) : String( ssim );
		failures.push( `SSIM ${ ssimStr } is below minimum ${ minSSIM }.` );

	} else if ( ssim < minSSIM + 0.015 && ssim < 1.0 ) {

		warnings.push( `SSIM ${ ssim.toFixed( 4 ) } is close to minimum ${ minSSIM }.` );

	}

	if ( Number.isNaN( mae ) || mae > maxMAE ) {

		const maeStr = Number.isFinite( mae ) ? mae.toFixed( 2 ) : String( mae );
		failures.push( `MAE ${ maeStr } exceeds maximum ${ maxMAE }.` );

	} else if ( maxMAE > 0 && mae > maxMAE * 0.75 ) {

		warnings.push( `MAE ${ mae.toFixed( 2 ) } is approaching maximum ${ maxMAE }.` );

	}

	if ( changedPercent > maxChangedPercent ) {

		failures.push( `Changed pixels ${ changedPercent.toFixed( 2 ) }% exceeds maximum ${ maxChangedPercent }%.` );

	} else if ( maxChangedPercent > 0 && changedPercent > maxChangedPercent * 0.75 ) {

		warnings.push( `Changed pixels ${ changedPercent.toFixed( 2 ) }% is approaching limit ${ maxChangedPercent }%.` );

	}

	if ( lightingScore < minLightingScore ) {

		failures.push( `Lighting quality score ${ lightingScore.toFixed( 1 ) }/100 is below minimum ${ minLightingScore }.` );

	} else if ( lightingDelta < - 8.0 ) {

		warnings.push(
			`Lighting quality regressed by ${ lightingDelta.toFixed( 1 ) } pts vs baseline (${ baseLight.score.toFixed( 1 ) } -> ${ lightingScore.toFixed( 1 ) }).`
		);

	}

	const passed = failures.length === 0;
	const status = ! passed ? 'FAIL' : ( warnings.length > 0 ? 'WARN' : 'PASS' );

	return {
		name,
		status,
		passed,
		width,
		height,
		mse,
		psnr,
		ssim,
		minBlockSSIM: ssimRes.minBlockSSIM,
		mae,
		maxAbsDiff: maeRes.maxAbsDiff,
		changedPercent,
		lightingScore,
		baselineLightingScore: baseLight.score,
		lightingDelta,
		lightingGrade: candLight.grade,
		isBlank,
		blankCheck,
		failures,
		warnings,
		diffHeatmapRGBA,
		baselineDataUrl: opts.baselineDataUrl || base.raw.dataUrl || null,
		candidateDataUrl: opts.candidateDataUrl || cand.raw.dataUrl || null,
		heatmapDataUrl: opts.heatmapDataUrl || null
	};

}

/**
 * Evaluates a suite of golden-vs-candidate frame pairs and aggregates summary pass/warn/fail
 * counts, mean PSNR/SSIM telemetry, and flattened warning/failure diagnostics.
 *
 * @param {Array<{
 *   name?: string,
 *   baseline?: Object,
 *   candidate?: Object,
 *   baselineFrame?: Object,
 *   candidateFrame?: Object,
 *   options?: Object,
 *   thresholds?: Object,
 *   baselineDataUrl?: string,
 *   candidateDataUrl?: string,
 *   heatmapDataUrl?: string
 * }>} pairs - Non-empty array of baseline/candidate frame pairs.
 * @param {Object} [options={}] - Default suite-level comparison options and thresholds.
 * @return {{
 *   passed: boolean,
 *   total: number,
 *   passCount: number,
 *   warnCount: number,
 *   failCount: number,
 *   meanPSNR: number,
 *   meanSSIM: number,
 *   results: Array<Object>,
 *   failures: Array<string>,
 *   warnings: Array<string>
 * }} Aggregated visual regression suite report.
 */
export function evaluateVisualRegressionSuite( pairs, options = {} ) {

	if ( ! Array.isArray( pairs ) || pairs.length === 0 ) {

		throw new Error( 'VisualRegressionQA.evaluateVisualRegressionSuite: non-empty pairs array is required.' );

	}

	const suiteOpts = options || {};
	const results = [];
	const allFailures = [];
	const allWarnings = [];

	let passCount = 0;
	let warnCount = 0;
	let failCount = 0;
	let finitePsnrSum = 0;
	let finitePsnrCount = 0;
	let infPsnrCount = 0;
	let ssimSum = 0;

	for ( let i = 0; i < pairs.length; i ++ ) {

		const entry = pairs[ i ] || {};
		const baseline = entry.baseline !== undefined ? entry.baseline : entry.baselineFrame;
		const candidate = entry.candidate !== undefined ? entry.candidate : entry.candidateFrame;
		const defaultName = `frame_${ String( i + 1 ).padStart( 2, '0' ) }`;

		const mergedOpts = Object.assign(
			{},
			suiteOpts,
			entry.thresholds || {},
			entry.options || {},
			{
				name: entry.name || ( entry.options && entry.options.name ) || ( candidate && candidate.name ) || ( baseline && baseline.name ) || defaultName
			}
		);

		if ( entry.baselineDataUrl ) mergedOpts.baselineDataUrl = entry.baselineDataUrl;
		if ( entry.candidateDataUrl ) mergedOpts.candidateDataUrl = entry.candidateDataUrl;
		if ( entry.heatmapDataUrl ) mergedOpts.heatmapDataUrl = entry.heatmapDataUrl;

		const res = compareFrameRegression( baseline, candidate, mergedOpts );
		results.push( res );

		if ( res.status === 'FAIL' ) {

			failCount ++;

		} else if ( res.status === 'WARN' ) {

			warnCount ++;
			passCount ++;

		} else {

			passCount ++;

		}

		if ( res.psnr === Infinity ) {

			infPsnrCount ++;

		} else if ( Number.isFinite( res.psnr ) ) {

			finitePsnrSum += res.psnr;
			finitePsnrCount ++;

		}

		ssimSum += Number.isFinite( res.ssim ) ? res.ssim : 0;

		for ( let f = 0; f < res.failures.length; f ++ ) {

			allFailures.push( `[${ res.name }] ${ res.failures[ f ] }` );

		}

		for ( let w = 0; w < res.warnings.length; w ++ ) {

			allWarnings.push( `[${ res.name }] ${ res.warnings[ w ] }` );

		}

	}

	const total = pairs.length;
	let meanPSNR;

	if ( infPsnrCount === total ) {

		meanPSNR = Infinity;

	} else if ( finitePsnrCount > 0 ) {

		meanPSNR = finitePsnrSum / finitePsnrCount;

	} else {

		meanPSNR = 0;

	}

	const meanSSIM = ssimSum / total;

	return {
		passed: failCount === 0,
		total,
		passCount,
		warnCount,
		failCount,
		meanPSNR,
		meanSSIM,
		results,
		failures: allFailures,
		warnings: allWarnings
	};

}

/**
 * Formats a compact multi-line CLI regression summary table for terminal and CI logs.
 *
 * @param {Object} report - Report returned by {@link evaluateVisualRegressionSuite}.
 * @return {string} Formatted multi-line console table string.
 */
export function formatRegressionConsoleTable( report ) {

	const lines = [];
	const badge = report.passed ? 'PASS' : 'FAIL';
	const meanPsnrStr = _formatPSNR( report.meanPSNR );
	const meanSsimStr = Number.isFinite( report.meanSSIM ) ? report.meanSSIM.toFixed( 4 ) : String( report.meanSSIM );

	lines.push(
		`${ badge } [visual-regression] ${ report.total } frame(s) | `
		+ `pass=${ report.passCount } warn=${ report.warnCount } fail=${ report.failCount } | `
		+ `meanPSNR=${ meanPsnrStr } | meanSSIM=${ meanSsimStr }`
	);

	const results = Array.isArray( report.results ) ? report.results : [];

	for ( let i = 0; i < results.length; i ++ ) {

		const r = results[ i ];
		const deltaPrefix = r.lightingDelta > 0 ? '+' : '';
		const dims = r.width && r.height ? ` (${ r.width }x${ r.height })` : '';

		lines.push(
			`  [${ r.status.padEnd( 4 ) }] ${ r.name }${ dims } — `
			+ `PSNR ${ _formatPSNR( r.psnr ) } | `
			+ `SSIM ${ Number.isFinite( r.ssim ) ? r.ssim.toFixed( 4 ) : String( r.ssim ) } | `
			+ `MAE ${ Number.isFinite( r.mae ) ? r.mae.toFixed( 2 ) : String( r.mae ) } | `
			+ `Changed ${ r.changedPercent.toFixed( 2 ) }% | `
			+ `Light ${ r.lightingScore.toFixed( 1 ) } (${ deltaPrefix }${ r.lightingDelta.toFixed( 1 ) })`
		);

		for ( let f = 0; f < r.failures.length; f ++ ) {

			lines.push( `         FAIL: ${ r.failures[ f ] }` );

		}

		for ( let w = 0; w < r.warnings.length; w ++ ) {

			lines.push( `         WARN: ${ r.warnings[ w ] }` );

		}

	}

	return lines.join( '\n' );

}

/**
 * Generates a self-contained dark-studio HTML visual regression comparison report.
 *
 * @param {Object} report - Report returned by {@link evaluateVisualRegressionSuite}.
 * @param {Object} [options={}] - Report rendering options `{ title = 'Rusty3JS Visual Regression QA' }`.
 * @return {string} Complete HTML document string.
 */
export function formatRegressionHTMLReport( report, options = {} ) {

	const title = ( options && options.title ) || 'Rusty3JS Visual Regression QA';
	const overallColor = report.passed ? '#38c172' : '#e3342f';
	const meanPsnrStr = _formatPSNR( report.meanPSNR );
	const meanSsimStr = Number.isFinite( report.meanSSIM ) ? report.meanSSIM.toFixed( 4 ) : String( report.meanSSIM );
	const results = Array.isArray( report.results ) ? report.results : [];

	const cards = results.map( ( r ) => {

		const badgeColor = r.status === 'FAIL' ? '#e3342f' : ( r.status === 'WARN' ? '#f6993f' : '#38c172' );
		const deltaSign = r.lightingDelta > 0 ? '+' : '';
		const dimsLabel = r.width && r.height ? `${ r.width }&times;${ r.height }` : '';

		const thumbs = [];

		if ( r.baselineDataUrl ) {

			thumbs.push( `<figure><img src="${ _escapeHtml( r.baselineDataUrl ) }" alt="Baseline" /><figcaption>Baseline</figcaption></figure>` );

		}

		if ( r.candidateDataUrl ) {

			thumbs.push( `<figure><img src="${ _escapeHtml( r.candidateDataUrl ) }" alt="Candidate" /><figcaption>Candidate</figcaption></figure>` );

		}

		if ( r.heatmapDataUrl ) {

			thumbs.push( `<figure><img src="${ _escapeHtml( r.heatmapDataUrl ) }" alt="Diff Heatmap" /><figcaption>Diff Heatmap</figcaption></figure>` );

		}

		const mediaHtml = thumbs.length > 0
			? `<div class="thumbs">${ thumbs.join( '' ) }</div>`
			: `<div class="nothumb">${ dimsLabel || 'RGBA Frame Pair' }</div>`;

		const failItems = r.failures.map( ( msg ) => `<li class="fail">${ _escapeHtml( msg ) }</li>` );
		const warnItems = r.warnings.map( ( msg ) => `<li class="warn">${ _escapeHtml( msg ) }</li>` );
		const notesHtml = failItems.length > 0 || warnItems.length > 0
			? `<ul class="notes">${ failItems.concat( warnItems ).join( '' ) }</ul>`
			: '<div class="ok">All perceptual similarity, blank &amp; lighting regression checks passed.</div>';

		return `<article class="card">
			<div class="card-head">
				<h3>${ _escapeHtml( r.name ) } ${ dimsLabel ? `<small>${ dimsLabel }</small>` : '' }</h3>
				<span class="badge" style="background:${ badgeColor }">${ _escapeHtml( r.status ) }</span>
			</div>
			${ mediaHtml }
			<div class="metrics">
				<span>PSNR <b>${ _escapeHtml( _formatPSNR( r.psnr ) ) }</b></span>
				<span>SSIM <b>${ Number.isFinite( r.ssim ) ? r.ssim.toFixed( 4 ) : _escapeHtml( String( r.ssim ) ) }</b></span>
				<span>MAE <b>${ Number.isFinite( r.mae ) ? r.mae.toFixed( 2 ) : _escapeHtml( String( r.mae ) ) }</b></span>
				<span>Changed <b>${ r.changedPercent.toFixed( 2 ) }%</b></span>
				<span>Lighting <b>${ r.lightingScore.toFixed( 1 ) }</b> (${ deltaSign }${ r.lightingDelta.toFixed( 1 ) })</span>
				<span>Blank <b>${ r.isBlank ? 'YES' : 'NO' }</b></span>
			</div>
			${ notesHtml }
		</article>`;

	} ).join( '\n' );

	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${ _escapeHtml( title ) }</title>
<style>
	body { margin: 0; padding: 24px; background: #0b0e14; color: #eef2f7; font-family: system-ui, -apple-system, sans-serif; }
	header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 20px; border-bottom: 1px solid #222938; padding-bottom: 14px; }
	.summary { font-size: 14px; color: #9aa7bc; }
	.pill { display: inline-block; padding: 5px 12px; border-radius: 999px; font-weight: 700; color: #fff; background: ${ overallColor }; }
	.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(360px, 1fr)); gap: 16px; }
	.card { background: #141923; border: 1px solid #242d3e; border-radius: 10px; padding: 14px; }
	.card-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
	.card-head h3 { margin: 0; font-size: 15px; }
	.card-head small { color: #8c9ab0; font-weight: 400; margin-left: 6px; }
	.badge { padding: 3px 8px; border-radius: 6px; font-size: 11px; font-weight: 700; color: #fff; }
	.thumbs { display: grid; grid-template-columns: repeat(auto-fit, minmax(96px, 1fr)); gap: 8px; margin-bottom: 10px; }
	.thumbs figure { margin: 0; background: #080a0f; border-radius: 6px; overflow: hidden; border: 1px solid #1f2736; }
	.thumbs img { width: 100%; display: block; aspect-ratio: 16/9; object-fit: cover; }
	.thumbs figcaption { font-size: 11px; color: #9aa7bc; padding: 4px 6px; text-align: center; }
	.nothumb { padding: 14px; background: #080a0f; border-radius: 6px; text-align: center; color: #6c7a91; font-family: monospace; font-size: 12px; margin-bottom: 10px; }
	.metrics { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 10px; font-size: 12px; color: #b7c4d8; font-family: monospace; margin-bottom: 10px; }
	.ok { font-size: 12px; color: #6ee7b7; }
	.notes { margin: 0; padding-left: 18px; font-size: 12px; }
	.notes li.fail { color: #fca5a5; }
	.notes li.warn { color: #fcd34d; }
</style>
</head>
<body>
<header>
	<div>
		<h1 style="margin:0 0 4px;font-size:20px;">${ _escapeHtml( title ) }</h1>
		<div class="summary">${ report.total } frames &middot; Pass ${ report.passCount } &middot; Warn ${ report.warnCount } &middot; Fail ${ report.failCount } &middot; Mean PSNR ${ _escapeHtml( meanPsnrStr ) } &middot; Mean SSIM ${ _escapeHtml( meanSsimStr ) }</div>
	</div>
	<span class="pill">${ report.passed ? 'REGRESSION PASS' : 'REGRESSION FAIL' }</span>
</header>
<section class="grid">${ cards }</section>
</body>
</html>`;

}
