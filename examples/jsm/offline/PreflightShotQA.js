/**
 * Pre-Flight Multi-Shot Studio QA & HTML Contact-Sheet Auditor for Rusty3JS.
 *
 * Evaluates representative frames across every shot of a film *before* launching a full
 * offline render, powered by Rusty3JS's Rust/WASM SIMD128 QA & Lighting kernels:
 * - Detects blank, black, white, flat, or NaN/corrupt renders (`detectBlankOrCorruptFrame`)
 * - Scores cinema lighting balance, highlight clipping, shadow crushing, and key:fill contrast (`evaluateLightingQuality`)
 * - Computes broadcast color scopes & exposure metrics (`analyzeColorScopes`)
 * - Emits a self-contained studio HTML Contact-Sheet Pre-Flight Report (`formatPreflightHTMLReport`)
 *
 * Zero Three.js or Node-only imports — runs identically in Node CLI (`rusty3js-qa preflight`) and browsers.
 *
 * @module PreflightShotQA
 */

import { detectBlankOrCorruptFrame } from './FrameQualityMetrics.js';
import { evaluateLightingQuality } from '../cine/LightingMetrics.js';
import { analyzeColorScopes } from '../cine/ColorGradingScopes.js';

function _escapeHtml( str ) {

	return String( str )
		.replace( /&/g, '&amp;' )
		.replace( /</g, '&lt;' )
		.replace( />/g, '&gt;' )
		.replace( /"/g, '&quot;' );

}

/**
 * Evaluates an array of representative shot stills (`{ shotId, frameIndex, rgba, width, height }`)
 * and flags blank, corrupt, clipped, crushed, or under-lit shots prior to full movie rendering.
 *
 * @param {Array<{
 *   shotId: string,
 *   frameIndex?: number,
 *   rgba: Uint8Array|Uint8ClampedArray,
 *   width: number,
 *   height: number,
 *   label?: string,
 *   dataUrl?: string,
 *   target?: string,
 *   subjectMask?: Uint8Array|null
 * }>} shotFrames - Ordered list of representative shot stills to audit.
 * @param {Object} [options={}] - Pre-flight QA thresholds.
 * @param {string} [options.target='STUDIO_PORTRAIT'] - Default `LIGHTING_TARGETS` profile.
 * @param {number} [options.minScore=55] - Minimum acceptable photometric lighting score (`0..100`).
 * @param {number} [options.warnScore=72] - Score below which a passing shot emits a warning.
 * @param {number} [options.maxClippedPercent=8.0] - Maximum allowed blown-highlight pixel percentage.
 * @param {number} [options.maxCrushedPercent=35.0] - Maximum allowed crushed-black pixel percentage.
 * @return {{
 *   passed: boolean,
 *   totalShots: number,
 *   passCount: number,
 *   warnCount: number,
 *   failCount: number,
 *   meanLightingScore: number,
 *   shots: Array<Object>,
 *   warnings: Array<string>,
 *   failures: Array<string>
 * }} Multi-shot pre-flight QA report.
 */
export function evaluatePreflightShots( shotFrames, options = {} ) {

	if ( ! Array.isArray( shotFrames ) || shotFrames.length === 0 ) {

		throw new Error( 'evaluatePreflightShots: non-empty shotFrames array is required.' );

	}

	const opts = options || {};
	const defaultTarget = opts.target || 'STUDIO_PORTRAIT';
	const minScore = opts.minScore !== undefined ? opts.minScore : 55;
	const warnScore = opts.warnScore !== undefined ? opts.warnScore : 72;
	const maxClippedPercent = opts.maxClippedPercent !== undefined ? opts.maxClippedPercent : 8.0;
	const maxCrushedPercent = opts.maxCrushedPercent !== undefined ? opts.maxCrushedPercent : 35.0;

	const shotReports = [];
	const allWarnings = [];
	const allFailures = [];
	let passCount = 0;
	let warnCount = 0;
	let failCount = 0;
	let scoreSum = 0;

	for ( let i = 0; i < shotFrames.length; i ++ ) {

		const entry = shotFrames[ i ];
		const shotId = entry.shotId || `shot_${ String( i + 1 ).padStart( 2, '0' ) }`;
		const frameIndex = entry.frameIndex !== undefined ? entry.frameIndex : i;
		const width = entry.width;
		const height = entry.height;
		const rgba = entry.rgba;

		const blankCheck = detectBlankOrCorruptFrame( rgba, width, height );
		const lighting = evaluateLightingQuality( rgba, width, height, {
			target: entry.target || defaultTarget,
			subjectMask: entry.subjectMask || null
		} );
		const scopes = analyzeColorScopes( rgba, width, height );

		const shotFailures = [];
		const shotWarnings = [];

		if ( ! blankCheck.ok ) {

			shotFailures.push( `Blank/corrupt frame: ${ blankCheck.reasons.join( '; ' ) }` );

		}

		if ( lighting.clippedPercent > maxClippedPercent ) {

			shotFailures.push( `Blown highlights (${ lighting.clippedPercent.toFixed( 1 ) }% > ${ maxClippedPercent }%)` );

		} else if ( lighting.clippedPercent > maxClippedPercent * 0.5 ) {

			shotWarnings.push( `Elevated highlights (${ lighting.clippedPercent.toFixed( 1 ) }%)` );

		}

		if ( lighting.crushedPercent > maxCrushedPercent ) {

			shotFailures.push( `Crushed shadows (${ lighting.crushedPercent.toFixed( 1 ) }% > ${ maxCrushedPercent }%)` );

		}

		if ( lighting.score < minScore ) {

			shotFailures.push( `Low lighting quality score (${ lighting.score.toFixed( 0 ) }/100 < ${ minScore })` );

		} else if ( lighting.score < warnScore ) {

			shotWarnings.push( `Moderate lighting score (${ lighting.score.toFixed( 0 ) }/100, grade ${ lighting.grade })` );

		}

		let status = 'PASS';

		if ( shotFailures.length > 0 ) {

			status = 'FAIL';
			failCount ++;

		} else if ( shotWarnings.length > 0 ) {

			status = 'WARN';
			warnCount ++;
			passCount ++;

		} else {

			passCount ++;

		}

		scoreSum += lighting.score;

		for ( let f = 0; f < shotFailures.length; f ++ ) {

			allFailures.push( `[${ shotId } @ f${ frameIndex }] ${ shotFailures[ f ] }` );

		}

		for ( let w = 0; w < shotWarnings.length; w ++ ) {

			allWarnings.push( `[${ shotId } @ f${ frameIndex }] ${ shotWarnings[ w ] }` );

		}

		shotReports.push( {
			shotId,
			label: entry.label || shotId,
			frameIndex,
			width,
			height,
			status,
			passed: shotFailures.length === 0,
			lightingScore: lighting.score,
			lightingGrade: lighting.grade,
			keyToFillRatio: lighting.keyToFillRatio,
			clippedPercent: lighting.clippedPercent,
			crushedPercent: lighting.crushedPercent,
			meanLuma: blankCheck.meanLuma,
			stdLuma: blankCheck.stdLuma,
			dataUrl: entry.dataUrl || null,
			blankCheck,
			lighting,
			scopesSummary: scopes ? scopes.summary : null,
			warnings: shotWarnings,
			failures: shotFailures
		} );

	}

	return {
		passed: failCount === 0,
		totalShots: shotFrames.length,
		passCount,
		warnCount,
		failCount,
		meanLightingScore: scoreSum / shotFrames.length,
		shots: shotReports,
		warnings: allWarnings,
		failures: allFailures
	};

}

/**
 * Formats a compact CLI summary table for terminal output (`rusty3js-qa preflight`).
 *
 * @param {Object} report - Report returned by {@link evaluatePreflightShots}.
 * @return {string} Formatted multi-line console summary.
 */
export function formatPreflightConsoleTable( report ) {

	const lines = [];
	const badge = report.passed ? 'PASS' : 'FAIL';
	lines.push( `${ badge } [preflight] ${ report.totalShots } shot(s) | pass=${ report.passCount } warn=${ report.warnCount } fail=${ report.failCount } | meanLighting=${ report.meanLightingScore.toFixed( 1 ) }/100` );

	for ( let i = 0; i < report.shots.length; i ++ ) {

		const s = report.shots[ i ];
		lines.push(
			`  [${ s.status.padEnd( 4 ) }] ${ s.shotId } (f${ s.frameIndex }, ${ s.width }x${ s.height }) — `
			+ `Score ${ s.lightingScore.toFixed( 0 ) } (${ s.lightingGrade }) | `
			+ `Clip ${ s.clippedPercent.toFixed( 1 ) }% | Crush ${ s.crushedPercent.toFixed( 1 ) }% | `
			+ `Luma ${ s.meanLuma.toFixed( 2 ) }`
		);

		for ( let f = 0; f < s.failures.length; f ++ ) lines.push( `         FAIL: ${ s.failures[ f ] }` );
		for ( let w = 0; w < s.warnings.length; w ++ ) lines.push( `         WARN: ${ s.warnings[ w ] }` );

	}

	return lines.join( '\n' );

}

/**
 * Generates a self-contained dark-studio HTML Contact-Sheet Pre-Flight QA report.
 *
 * @param {Object} report - Report returned by {@link evaluatePreflightShots}.
 * @param {Object} [options={}] - `{ title = 'Rusty3JS Pre-Flight Shot QA' }`.
 * @return {string} Complete HTML document string.
 */
export function formatPreflightHTMLReport( report, options = {} ) {

	const title = ( options && options.title ) || 'Rusty3JS Pre-Flight Shot QA';
	const overallColor = report.passed ? '#38c172' : '#e3342f';

	const cards = report.shots.map( ( s ) => {

		const c = s.status === 'FAIL' ? '#e3342f' : ( s.status === 'WARN' ? '#f6993f' : '#38c172' );
		const thumb = s.dataUrl
			? `<img src="${ _escapeHtml( s.dataUrl ) }" alt="${ _escapeHtml( s.shotId ) }" />`
			: `<div class="nothumb">${ s.width }&times;${ s.height }</div>`;
		const notes = s.failures.concat( s.warnings )
			.map( ( msg ) => `<li>${ _escapeHtml( msg ) }</li>` )
			.join( '' );

		return `<article class="card">
			<div class="thumb">${ thumb }<span class="badge" style="background:${ c }">${ s.status }</span></div>
			<div class="body">
				<h3>${ _escapeHtml( s.label ) } <small>f${ s.frameIndex }</small></h3>
				<div class="metrics">Score <b>${ s.lightingScore.toFixed( 0 ) }</b> (${ _escapeHtml( s.lightingGrade ) }) &middot; Clip ${ s.clippedPercent.toFixed( 1 ) }% &middot; Crush ${ s.crushedPercent.toFixed( 1 ) }%</div>
				${ notes ? `<ul class="notes">${ notes }</ul>` : '<div class="ok">All exposure, blank &amp; lighting checks passed.</div>' }
			</div>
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
	.pill { display: inline-block; padding: 4px 10px; border-radius: 999px; font-weight: 700; color: #fff; background: ${ overallColor }; }
	.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 16px; }
	.card { background: #141923; border: 1px solid #242d3e; border-radius: 10px; overflow: hidden; }
	.thumb { position: relative; aspect-ratio: 16/9; background: #080a0f; display: flex; align-items: center; justify-content: center; }
	.thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
	.nothumb { color: #6c7a91; font-family: monospace; font-size: 13px; }
	.badge { position: absolute; top: 8px; right: 8px; padding: 3px 8px; border-radius: 6px; font-size: 11px; font-weight: 700; color: #fff; }
	.body { padding: 12px 14px; }
	.body h3 { margin: 0 0 6px; font-size: 15px; }
	.body h3 small { color: #8c9ab0; font-weight: 400; }
	.metrics { font-size: 12px; color: #b7c4d8; margin-bottom: 8px; font-family: monospace; }
	.ok { font-size: 12px; color: #6ee7b7; }
	.notes { margin: 0; padding-left: 18px; font-size: 12px; color: #fca5a5; }
</style>
</head>
<body>
<header>
	<div>
		<h1 style="margin:0 0 4px;font-size:20px;">${ _escapeHtml( title ) }</h1>
		<div class="summary">${ report.totalShots } shots &middot; Pass ${ report.passCount } &middot; Warn ${ report.warnCount } &middot; Fail ${ report.failCount } &middot; Mean Lighting ${ report.meanLightingScore.toFixed( 1 ) }/100</div>
	</div>
	<span class="pill">${ report.passed ? 'PREFLIGHT PASS' : 'PREFLIGHT FAIL' }</span>
</header>
<section class="grid">${ cards }</section>
</body>
</html>`;

}
