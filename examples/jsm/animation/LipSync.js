import { MathUtils } from 'three';

/**
 * Standard 15-viseme Oculus / Preston Blair viseme code set.
 *
 * @constant
 * @type {ReadonlyArray<string>}
 */
const VISEMES = Object.freeze( [
	'sil',
	'PP',
	'FF',
	'TH',
	'DD',
	'kk',
	'CH',
	'SS',
	'nn',
	'RR',
	'aa',
	'E',
	'ih',
	'oh',
	'ou'
] );

// Per-viseme mouth shape coefficients: [ jawOpen, lipRound, lipWide ]
const _VISEME_SHAPES = {
	sil: [ 0.00, 0.00, 0.00 ],
	PP: [ 0.00, 0.05, 0.10 ],
	FF: [ 0.10, 0.05, 0.25 ],
	TH: [ 0.20, 0.05, 0.30 ],
	DD: [ 0.22, 0.05, 0.25 ],
	kk: [ 0.28, 0.10, 0.20 ],
	CH: [ 0.22, 0.45, 0.15 ],
	SS: [ 0.12, 0.05, 0.55 ],
	nn: [ 0.22, 0.05, 0.25 ],
	RR: [ 0.25, 0.50, 0.10 ],
	aa: [ 0.95, 0.15, 0.35 ],
	E: [ 0.55, 0.05, 0.75 ],
	ih: [ 0.32, 0.00, 0.85 ],
	oh: [ 0.65, 0.80, 0.05 ],
	ou: [ 0.30, 0.95, 0.00 ]
};

const _VOWELS = 'aeiouy';

function _hashSeed( seed ) {

	if ( typeof seed === 'number' && Number.isFinite( seed ) ) {

		return seed >>> 0;

	}

	const str = String( seed !== undefined ? seed : 0 );
	let h = 2166136261;

	for ( let i = 0; i < str.length; i ++ ) {

		h ^= str.charCodeAt( i );
		h = Math.imul( h, 16777619 );

	}

	return h >>> 0;

}

function _createMulberry32( seed ) {

	let state = _hashSeed( seed );

	return function next() {

		state = ( state + 0x6D2B79F5 ) | 0;
		let t = Math.imul( state ^ ( state >>> 15 ), 1 | state );
		t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t;
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

}

function _isVowel( ch ) {

	return ch.length === 1 && _VOWELS.includes( ch );

}

function _hasVowelBefore( str, endIndex ) {

	for ( let i = 0; i < endIndex; i ++ ) {

		if ( _isVowel( str[ i ] ) ) return true;

	}

	return false;

}

function _pushViseme( out, code ) {

	if ( out.length === 0 || out[ out.length - 1 ] !== code ) {

		out.push( code );

	}

}

function _singleWordToVisemes( clean, out ) {

	const len = clean.length;

	if ( len === 0 ) return;

	const startOutLen = out.length;

	// Trailing silent 'e' when word has length >= 3, does not end in 'ee', and contains an earlier vowel
	const hasSilentTrailingE = (
		len >= 3 &&
		clean[ len - 1 ] === 'e' &&
		clean[ len - 2 ] !== 'e' &&
		_hasVowelBefore( clean, len - 1 )
	);

	let i = 0;

	while ( i < len ) {

		if ( hasSilentTrailingE && i === len - 1 ) {

			i ++;
			continue;

		}

		const c0 = clean[ i ];
		const c1 = i + 1 < len ? clean[ i + 1 ] : '';
		const c2 = i + 2 < len ? clean[ i + 2 ] : '';
		const c3 = i + 3 < len ? clean[ i + 3 ] : '';
		const pair = c0 + c1;

		// Four-letter suffix patterns: -tion, -sion
		if ( ( c0 === 't' || c0 === 's' ) && c1 === 'i' && c2 === 'o' && c3 === 'n' ) {

			_pushViseme( out, 'CH' );
			_pushViseme( out, 'aa' );
			_pushViseme( out, 'nn' );
			i += 4;
			continue;

		}

		// Three-letter clusters: tch, dge
		if ( c0 === 't' && c1 === 'c' && c2 === 'h' ) {

			_pushViseme( out, 'CH' );
			i += 3;
			continue;

		}

		if ( c0 === 'd' && c1 === 'g' ) {

			_pushViseme( out, 'CH' );
			i += 2;
			continue;

		}

		// Consonant digraphs
		if ( pair === 'th' ) {

			_pushViseme( out, 'TH' );
			i += 2;
			continue;

		}

		if ( pair === 'sh' || pair === 'ch' ) {

			_pushViseme( out, 'CH' );
			i += 2;
			continue;

		}

		if ( pair === 'ph' ) {

			_pushViseme( out, 'FF' );
			i += 2;
			continue;

		}

		if ( pair === 'wh' ) {

			_pushViseme( out, 'ou' );
			i += 2;
			continue;

		}

		if ( pair === 'ck' ) {

			_pushViseme( out, 'kk' );
			i += 2;
			continue;

		}

		if ( pair === 'ng' ) {

			_pushViseme( out, 'nn' );
			i += 2;
			continue;

		}

		if ( pair === 'qu' ) {

			_pushViseme( out, 'kk' );
			_pushViseme( out, 'ou' );
			i += 2;
			continue;

		}

		if ( i === 0 && ( pair === 'kn' || pair === 'gn' ) ) {

			_pushViseme( out, 'nn' );
			i += 2;
			continue;

		}

		if ( i === 0 && pair === 'wr' ) {

			_pushViseme( out, 'RR' );
			i += 2;
			continue;

		}

		if ( pair === 'gh' ) {

			if ( i === 0 ) {

				_pushViseme( out, 'kk' );

			}

			i += 2;
			continue;

		}

		// Vowel digraphs
		if ( pair === 'oo' || pair === 'ou' || pair === 'ew' || pair === 'ue' ) {

			_pushViseme( out, 'ou' );
			i += 2;
			continue;

		}

		if ( pair === 'ee' || pair === 'ea' || pair === 'ie' ) {

			_pushViseme( out, 'ih' );
			i += 2;
			continue;

		}

		if ( pair === 'ow' || pair === 'oa' || pair === 'oe' ) {

			_pushViseme( out, 'oh' );
			i += 2;
			continue;

		}

		if ( pair === 'ai' || pair === 'ay' || pair === 'ey' || pair === 'ei' ) {

			_pushViseme( out, 'E' );
			i += 2;
			continue;

		}

		if ( pair === 'au' || pair === 'aw' ) {

			_pushViseme( out, 'aa' );
			i += 2;
			continue;

		}

		if ( pair === 'oi' || pair === 'oy' ) {

			_pushViseme( out, 'oh' );
			_pushViseme( out, 'ih' );
			i += 2;
			continue;

		}

		// Collapse doubled consonants (e.g. 'tt', 'll', 'pp', 'ss', 'nn', 'ff')
		if ( c0 === c1 && ! _isVowel( c0 ) ) {

			i ++;
			continue;

		}

		// Single-letter mappings
		switch ( c0 ) {

			case 'p':
			case 'b':
			case 'm':
				_pushViseme( out, 'PP' );
				break;

			case 'f':
			case 'v':
				_pushViseme( out, 'FF' );
				break;

			case 't':
			case 'd':
				_pushViseme( out, 'DD' );
				break;

			case 'k':
			case 'g':
			case 'q':
				_pushViseme( out, 'kk' );
				break;

			case 'c':
				if ( c1 === 'e' || c1 === 'i' || c1 === 'y' ) {

					_pushViseme( out, 'SS' );

				} else {

					_pushViseme( out, 'kk' );

				}

				break;

			case 'j':
				_pushViseme( out, 'CH' );
				break;

			case 's':
			case 'z':
				_pushViseme( out, 'SS' );
				break;

			case 'x':
				if ( i === 0 ) {

					_pushViseme( out, 'SS' );

				} else {

					_pushViseme( out, 'kk' );
					_pushViseme( out, 'SS' );

				}

				break;

			case 'n':
			case 'l':
				_pushViseme( out, 'nn' );
				break;

			case 'r':
				_pushViseme( out, 'RR' );
				break;

			case 'a':
				_pushViseme( out, 'aa' );
				break;

			case 'e':
				_pushViseme( out, 'E' );
				break;

			case 'i':
			case 'y':
				_pushViseme( out, 'ih' );
				break;

			case 'o':
				_pushViseme( out, 'oh' );
				break;

			case 'u':
			case 'w':
				_pushViseme( out, 'ou' );
				break;

			case 'h':
				// Aspirated 'h' anticipates the following vowel; skip silently
				break;

		}

		i ++;

	}

	// Fallback if an alphabetic token consisted exclusively of silent letters (e.g. 'h')
	if ( out.length === startOutLen ) {

		out.push( 'kk' );

	}

}

/**
 * Deterministic rule-based English grapheme-to-viseme mapper.
 *
 * Strips punctuation, handles common English digraphs (`th`, `sh`, `ch`, `ph`, `wh`,
 * `oo`, `ee`, `ou`, `ow`, `ai`, `ay`, etc.), skips trailing silent `e`, and collapses
 * doubled consonants into an ordered array of Oculus/Preston Blair viseme codes.
 *
 * @param {string} word - Input English word (or whitespace-delimited words).
 * @return {Array<string>} Ordered array of viseme codes from {@link VISEMES}.
 */
function wordToVisemes( word ) {

	if ( typeof word !== 'string' ) return [];

	const trimmed = word.trim();

	if ( trimmed.length === 0 ) return [];

	const tokens = trimmed.split( /\s+/ );
	const result = [];

	for ( let t = 0; t < tokens.length; t ++ ) {

		const clean = tokens[ t ].toLowerCase().replace( /[^a-z]/g, '' );

		if ( clean.length > 0 ) {

			_singleWordToVisemes( clean, result );

		}

	}

	return result;

}

function _raisedCosineEnvelope( t, start, end, coarticulation ) {

	const dur = end - start;

	if ( dur <= 0 ) return 0;

	if ( coarticulation <= 0 ) {

		return ( t >= start && t < end ) ? 1 : 0;

	}

	const t0 = start - coarticulation;
	const t1 = end + coarticulation;

	if ( t <= t0 || t >= t1 ) return 0;

	const twoC = 2 * coarticulation;

	if ( twoC <= dur ) {

		const rampInEnd = start + coarticulation;
		const rampOutStart = end - coarticulation;

		if ( t < rampInEnd ) {

			const u = ( t - t0 ) / twoC;
			return 0.5 * ( 1 - Math.cos( Math.PI * u ) );

		}

		if ( t <= rampOutStart ) {

			return 1;

		}

		const u = ( t - rampOutStart ) / twoC;
		return 0.5 * ( 1 + Math.cos( Math.PI * u ) );

	}

	// Short phoneme: smooth raised-cosine (Hann) bell spanning [start - c, end + c]
	const u = ( t - t0 ) / ( t1 - t0 );
	return 0.5 * ( 1 - Math.cos( 2 * Math.PI * u ) );

}

function _resolveMorphEntries( dict, targetSpec, out ) {

	if ( targetSpec === undefined || targetSpec === null ) return;

	if ( typeof targetSpec === 'number' ) {

		out.push( { index: targetSpec, weight: 1 } );
		return;

	}

	if ( typeof targetSpec === 'string' ) {

		if ( dict && dict[ targetSpec ] !== undefined ) {

			out.push( { index: dict[ targetSpec ], weight: 1 } );

		}

		return;

	}

	if ( Array.isArray( targetSpec ) ) {

		for ( let i = 0; i < targetSpec.length; i ++ ) {

			_resolveMorphEntries( dict, targetSpec[ i ], out );

		}

		return;

	}

	if ( typeof targetSpec === 'object' ) {

		const weight = targetSpec.weight ?? 1;

		if ( typeof targetSpec.index === 'number' ) {

			out.push( { index: targetSpec.index, weight } );

		} else if ( typeof targetSpec.name === 'string' && dict && dict[ targetSpec.name ] !== undefined ) {

			out.push( { index: dict[ targetSpec.name ], weight } );

		}

	}

}

/**
 * Pure deterministic speech viseme evaluator with raised-cosine co-articulation.
 *
 * Supports both frame-timed transcripts (`{ words: [ { w, f } ], fps }`, matching
 * `explainer-studio` `timing.ts`) and explicit time-interval transcripts
 * (`{ words: [ { word, start, end } ] }`).
 *
 * @three_import import { LipSyncTrack, VISEMES, wordToVisemes } from 'three/addons/animation/LipSync.js';
 */
class LipSyncTrack {

	/**
	 * Constructs a new deterministic lip-sync track.
	 *
	 * @param {Object} [config={}] - Track configuration.
	 * @param {Array<Object>} [config.words=[]] - Word entries as `{ w, f }` (frame-based) or `{ word, start, end }` (seconds-based).
	 * @param {number} [config.fps=30] - Frame rate used when converting `{ w, f }` frame indices to seconds.
	 * @param {number} [config.coarticulation=0.045] - Raised-cosine co-articulation overlap duration in seconds.
	 * @param {number} [config.openness=1.0] - Global scale multiplier for viseme weights and mouth openness.
	 * @param {number} [config.jawWeight=1.0] - Additional multiplier for `jawOpen`.
	 * @param {number} [config.maxWordDuration=1.2] - Maximum inferred duration (seconds) between consecutive `{ w, f }` words.
	 * @param {?number} [config.defaultWordDuration=null] - Fallback duration (seconds) for the trailing `{ w, f }` word; when `null`, scales automatically with viseme count.
	 */
	constructor( config = {} ) {

		/**
		 * Frame rate used for `{ w, f }` entries.
		 *
		 * @type {number}
		 * @default 30
		 */
		this.fps = config.fps ?? 30;

		/**
		 * Co-articulation half-transition overlap in seconds.
		 *
		 * @type {number}
		 * @default 0.045
		 */
		this.coarticulation = config.coarticulation ?? 0.045;

		/**
		 * Overall speech openness scale multiplier.
		 *
		 * @type {number}
		 * @default 1.0
		 */
		this.openness = config.openness ?? 1.0;

		/**
		 * Jaw openness weight multiplier.
		 *
		 * @type {number}
		 * @default 1.0
		 */
		this.jawWeight = config.jawWeight ?? 1.0;

		/**
		 * Maximum inferred duration in seconds when converting `{ w, f }` gaps.
		 *
		 * @type {number}
		 * @default 1.2
		 */
		this.maxWordDuration = config.maxWordDuration ?? 1.2;

		/**
		 * Optional explicit duration in seconds for the final `{ w, f }` word.
		 *
		 * @type {?number}
		 * @default null
		 */
		this.defaultWordDuration = config.defaultWordDuration ?? null;

		/**
		 * Normalized word schedule `{ word, start, end, visemes }`.
		 *
		 * @type {Array<Object>}
		 */
		this.words = [];

		/**
		 * Flattened viseme segments `{ viseme, start, end, wordIndex }`.
		 *
		 * @type {Array<Object>}
		 */
		this.segments = [];

		/**
		 * Total duration of the track in seconds.
		 *
		 * @type {number}
		 */
		this.duration = 0;

		this._buildSchedule( config.words || [] );

	}

	_buildSchedule( rawWords ) {

		if ( ! Array.isArray( rawWords ) || rawWords.length === 0 ) {

			return;

		}

		const safeFps = ( this.fps > 0 && Number.isFinite( this.fps ) ) ? this.fps : 30;
		const parsed = [];

		for ( let i = 0; i < rawWords.length; i ++ ) {

			const entry = rawWords[ i ];

			if ( ! entry ) continue;

			const text = entry.word !== undefined ? entry.word : ( entry.w !== undefined ? entry.w : '' );
			const visemes = Array.isArray( entry.visemes ) ? entry.visemes.slice() : wordToVisemes( String( text ) );

			let start = 0;

			if ( typeof entry.start === 'number' ) {

				start = entry.start;

			} else if ( typeof entry.f === 'number' ) {

				start = entry.f / safeFps;

			}

			let end = null;

			if ( typeof entry.end === 'number' ) {

				end = entry.end;

			} else if ( typeof entry.endF === 'number' ) {

				end = entry.endF / safeFps;

			} else if ( typeof entry.duration === 'number' ) {

				end = start + entry.duration;

			}

			parsed.push( { word: String( text ), start, end, visemes } );

		}

		parsed.sort( ( a, b ) => a.start - b.start );

		let maxEnd = 0;

		for ( let i = 0; i < parsed.length; i ++ ) {

			const item = parsed[ i ];

			if ( item.end === null ) {

				if ( i < parsed.length - 1 ) {

					const gap = parsed[ i + 1 ].start - item.start;
					const cappedGap = Math.min( Math.max( 0, gap ), this.maxWordDuration );
					item.end = item.start + cappedGap;

				} else {

					const autoDur = this.defaultWordDuration !== null
						? this.defaultWordDuration
						: Math.min( this.maxWordDuration, Math.max( 0.24, item.visemes.length * 0.095 ) );
					item.end = item.start + Math.max( 0, autoDur );

				}

			}

			if ( item.end < item.start ) {

				item.end = item.start;

			}

			this.words.push( item );

			if ( item.end > maxEnd ) {

				maxEnd = item.end;

			}

			const count = item.visemes.length;
			const wordDur = item.end - item.start;

			if ( count > 0 && wordDur > 0 ) {

				const slotDur = wordDur / count;

				for ( let j = 0; j < count; j ++ ) {

					const segStart = item.start + j * slotDur;
					const segEnd = segStart + slotDur;
					this.segments.push( {
						viseme: item.visemes[ j ],
						start: segStart,
						end: segEnd,
						wordIndex: i
					} );

				}

			}

		}

		this.duration = maxEnd;

	}

	/**
	 * Purely evaluates viseme weights and derived mouth metrics at `timeSeconds`.
	 * Holds zero frame-to-frame state and supports arbitrary random-access scrubbing.
	 *
	 * @param {number} timeSeconds - Timeline timestamp in seconds.
	 * @return {{visemes: Object, dominant: string, jawOpen: number, lipRound: number, lipWide: number}} Evaluated lip-sync state.
	 */
	evaluate( timeSeconds ) {

		const visemes = {};

		for ( let i = 0; i < VISEMES.length; i ++ ) {

			visemes[ VISEMES[ i ] ] = 0;

		}

		const c = Math.max( 0, this.coarticulation );
		const segments = this.segments;
		let totalSpeech = 0;

		for ( let i = 0, n = segments.length; i < n; i ++ ) {

			const seg = segments[ i ];

			if ( timeSeconds <= seg.start - c && c > 0 ) break;
			if ( timeSeconds >= seg.end + c && c > 0 ) continue;

			const w = _raisedCosineEnvelope( timeSeconds, seg.start, seg.end, c );

			if ( w > 0 ) {

				if ( seg.viseme === 'sil' ) continue;

				visemes[ seg.viseme ] = ( visemes[ seg.viseme ] || 0 ) + w;
				totalSpeech += w;

			}

		}

		// Normalize overlapping speech visemes so active sum stays <= 1
		if ( totalSpeech > 1 ) {

			const invTotal = 1 / totalSpeech;

			for ( let i = 1; i < VISEMES.length; i ++ ) {

				const code = VISEMES[ i ];
				if ( visemes[ code ] > 0 ) {

					visemes[ code ] *= invTotal;

				}

			}

			totalSpeech = 1;

		}

		const openness = Math.max( 0, this.openness );
		const jawWeight = Math.max( 0, this.jawWeight );

		let rawJaw = 0;
		let rawRound = 0;
		let rawWide = 0;

		for ( let i = 1; i < VISEMES.length; i ++ ) {

			const code = VISEMES[ i ];
			const baseW = visemes[ code ];

			if ( baseW > 0 ) {

				const shape = _VISEME_SHAPES[ code ];
				rawJaw += baseW * shape[ 0 ];
				rawRound += baseW * shape[ 1 ];
				rawWide += baseW * shape[ 2 ];
				visemes[ code ] = MathUtils.clamp( baseW * openness, 0, 1 );

			}

		}

		visemes.sil = MathUtils.clamp( 1 - totalSpeech, 0, 1 );

		let dominant = 'sil';
		let maxWeight = visemes.sil;

		for ( let i = 1; i < VISEMES.length; i ++ ) {

			const code = VISEMES[ i ];
			const w = visemes[ code ];

			if ( w > maxWeight ) {

				maxWeight = w;
				dominant = code;

			}

		}

		const jawOpen = MathUtils.clamp( rawJaw * openness * jawWeight, 0, 1 );
		const lipRound = MathUtils.clamp( rawRound * openness, 0, 1 );
		const lipWide = MathUtils.clamp( rawWide * openness, 0, 1 );

		return {
			visemes,
			dominant,
			jawOpen,
			lipRound,
			lipWide
		};

	}

	/**
	 * Evaluates the track at `timeSeconds` and writes weights into `mesh.morphTargetInfluences`.
	 *
	 * Uses `mapping` when supplied (mapping viseme codes to morph target names, indices,
	 * `{ name, weight }` / `{ index, weight }`, or arrays thereof), or auto-matches
	 * `mesh.morphTargetDictionary` entries named `<viseme>` or `viseme_<viseme>`.
	 *
	 * @param {Mesh} mesh - Target mesh containing `morphTargetInfluences` and optionally `morphTargetDictionary`.
	 * @param {number} timeSeconds - Timeline timestamp in seconds.
	 * @param {?Object} [mapping=null] - Optional custom viseme-to-morph mapping.
	 * @return {{visemes: Object, dominant: string, jawOpen: number, lipRound: number, lipWide: number}} Evaluated lip-sync state.
	 */
	applyToMorphTargets( mesh, timeSeconds, mapping = null ) {

		const state = this.evaluate( timeSeconds );

		if ( ! mesh || ! mesh.morphTargetInfluences ) {

			return state;

		}

		const influences = mesh.morphTargetInfluences;
		const dict = mesh.morphTargetDictionary || null;
		const resolvedPairs = [];

		if ( mapping ) {

			for ( let i = 0; i < VISEMES.length; i ++ ) {

				const code = VISEMES[ i ];

				if ( ! Object.prototype.hasOwnProperty.call( mapping, code ) ) continue;

				const entries = [];
				_resolveMorphEntries( dict, mapping[ code ], entries );

				for ( let j = 0; j < entries.length; j ++ ) {

					resolvedPairs.push( {
						code,
						index: entries[ j ].index,
						scale: entries[ j ].weight
					} );

				}

			}

			// Optional derived scalar channel mappings (jawOpen, lipRound, lipWide)
			const derivedKeys = [ 'jawOpen', 'lipRound', 'lipWide' ];

			for ( let i = 0; i < derivedKeys.length; i ++ ) {

				const key = derivedKeys[ i ];

				if ( ! Object.prototype.hasOwnProperty.call( mapping, key ) ) continue;

				const entries = [];
				_resolveMorphEntries( dict, mapping[ key ], entries );

				for ( let j = 0; j < entries.length; j ++ ) {

					resolvedPairs.push( {
						code: key,
						index: entries[ j ].index,
						scale: entries[ j ].weight,
						isDerived: true
					} );

				}

			}

		} else if ( dict ) {

			for ( let i = 0; i < VISEMES.length; i ++ ) {

				const code = VISEMES[ i ];
				let idx = dict[ code ];

				if ( idx === undefined ) {

					idx = dict[ 'viseme_' + code ];

				}

				if ( idx !== undefined ) {

					resolvedPairs.push( { code, index: idx, scale: 1 } );

				}

			}

		}

		// Zero all controlled morph indices first for clean random-access scrubbing
		for ( let i = 0; i < resolvedPairs.length; i ++ ) {

			const idx = resolvedPairs[ i ].index;

			if ( idx >= 0 && idx < influences.length ) {

				influences[ idx ] = 0;

			}

		}

		// Accumulate active weights
		for ( let i = 0; i < resolvedPairs.length; i ++ ) {

			const pair = resolvedPairs[ i ];
			const idx = pair.index;

			if ( idx < 0 || idx >= influences.length ) continue;

			const value = pair.isDerived ? state[ pair.code ] : state.visemes[ pair.code ];
			influences[ idx ] = MathUtils.clamp( influences[ idx ] + value * pair.scale, 0, 1 );

		}

		return state;

	}

	/**
	 * Evaluates the track at `timeSeconds` and rotates a jaw bone around the configured axis.
	 *
	 * @param {Object3D} jawBone - Stylized or rigged jaw bone.
	 * @param {number} timeSeconds - Timeline timestamp in seconds.
	 * @param {Object} [options={}] - Jaw rotation options.
	 * @param {string} [options.axis='x'] - Rotation Euler axis (`'x'`, `'y'`, or `'z'`).
	 * @param {number} [options.maxAngle=0.35] - Maximum jaw rotation angle in radians at `jawOpen === 1`.
	 * @param {number} [options.restAngle=0] - Closed-mouth resting rotation angle in radians.
	 * @return {{visemes: Object, dominant: string, jawOpen: number, lipRound: number, lipWide: number}} Evaluated lip-sync state.
	 */
	applyToJaw( jawBone, timeSeconds, options = {} ) {

		const axis = options.axis ?? 'x';
		const maxAngle = options.maxAngle ?? 0.35;
		const restAngle = options.restAngle ?? 0;

		const state = this.evaluate( timeSeconds );

		if ( jawBone && jawBone.rotation ) {

			jawBone.rotation[ axis ] = restAngle + state.jawOpen * maxAngle;

		}

		return state;

	}

}

function _evaluateSingleBlink( t, start, closeDuration, openDuration ) {

	const closeEnd = start + closeDuration;
	const openEnd = closeEnd + openDuration;

	if ( t <= start || t >= openEnd ) return 0;

	if ( t <= closeEnd ) {

		const u = closeDuration > 0 ? ( t - start ) / closeDuration : 1;
		return 0.5 * ( 1 - Math.cos( Math.PI * u ) );

	}

	const u = openDuration > 0 ? ( t - closeEnd ) / openDuration : 1;
	return 0.5 * ( 1 + Math.cos( Math.PI * u ) );

}

/**
 * Pure deterministic procedural eyelid blink generator.
 *
 * Generates seeded irregular intervals, occasional double-blinks, and an asymmetric
 * fast-close (`0.055s`) / gentle-open (`0.11s`) closure curve in `[0, 1]`.
 *
 * @three_import import { AutoBlink } from 'three/addons/animation/LipSync.js';
 */
class AutoBlink {

	/**
	 * Constructs a new deterministic auto-blink evaluator.
	 *
	 * @param {Object} [options={}] - Blink configuration options.
	 * @param {number|string} [options.seed=1] - Deterministic PRNG seed.
	 * @param {number} [options.minInterval=2.2] - Minimum time between blinks in seconds.
	 * @param {number} [options.maxInterval=5.5] - Maximum time between blinks in seconds.
	 * @param {number} [options.doubleBlinkChance=0.18] - Probability in `[0, 1]` that a blink triggers a rapid follow-up blink.
	 * @param {number} [options.closeDuration=0.055] - Eyelid closing duration in seconds.
	 * @param {number} [options.openDuration=0.11] - Eyelid opening duration in seconds.
	 * @param {number} [options.doubleBlinkGap=0.06] - Gap in seconds between the first and second blink of a double-blink.
	 */
	constructor( options = {} ) {

		/**
		 * Deterministic PRNG seed.
		 *
		 * @type {number|string}
		 * @default 1
		 */
		this.seed = options.seed ?? 1;

		/**
		 * Minimum interval between blink sequences in seconds.
		 *
		 * @type {number}
		 * @default 2.2
		 */
		this.minInterval = options.minInterval ?? 2.2;

		/**
		 * Maximum interval between blink sequences in seconds.
		 *
		 * @type {number}
		 * @default 5.5
		 */
		this.maxInterval = options.maxInterval ?? 5.5;

		/**
		 * Probability of triggering a double-blink in `[0, 1]`.
		 *
		 * @type {number}
		 * @default 0.18
		 */
		this.doubleBlinkChance = options.doubleBlinkChance ?? 0.18;

		/**
		 * Fast eyelid close duration in seconds.
		 *
		 * @type {number}
		 * @default 0.055
		 */
		this.closeDuration = options.closeDuration ?? 0.055;

		/**
		 * Gentle eyelid open duration in seconds.
		 *
		 * @type {number}
		 * @default 0.11
		 */
		this.openDuration = options.openDuration ?? 0.11;

		/**
		 * Pause duration in seconds between the first and second blink of a double-blink.
		 *
		 * @type {number}
		 * @default 0.06
		 */
		this.doubleBlinkGap = options.doubleBlinkGap ?? 0.06;

		this._events = [];
		this._rng = null;
		this._cursorTime = 0;
		this._cacheSignature = '';

	}

	_computeSignature() {

		return `${this.seed}|${this.minInterval}|${this.maxInterval}|${this.doubleBlinkChance}|${this.closeDuration}|${this.openDuration}|${this.doubleBlinkGap}`;

	}

	_ensureEventsThrough( targetTime ) {

		const sig = this._computeSignature();

		if ( sig !== this._cacheSignature || this._rng === null ) {

			this._cacheSignature = sig;
			this._rng = _createMulberry32( this.seed );
			this._events.length = 0;
			this._cursorTime = 0;

		}

		const minInt = Math.max( 0.05, this.minInterval );
		const maxInt = Math.max( minInt, this.maxInterval );
		const blinkDur = Math.max( 1e-4, this.closeDuration ) + Math.max( 1e-4, this.openDuration );
		const doubleGap = Math.max( 0, this.doubleBlinkGap );

		while ( this._cursorTime <= targetTime + blinkDur ) {

			const interval = minInt + this._rng() * ( maxInt - minInt );
			const start = this._cursorTime + interval;
			const isDouble = this._rng() < this.doubleBlinkChance;

			this._events.push( {
				start,
				end: start + blinkDur,
				isDouble: false
			} );

			if ( isDouble ) {

				const secondStart = start + blinkDur + doubleGap;
				this._events.push( {
					start: secondStart,
					end: secondStart + blinkDur,
					isDouble: true
				} );
				this._cursorTime = secondStart + blinkDur;

			} else {

				this._cursorTime = start + blinkDur;

			}

		}

	}

	/**
	 * Returns all deterministic blink events starting on or before `maxTimeSeconds`.
	 *
	 * @param {number} maxTimeSeconds - Upper time bound in seconds.
	 * @return {Array<{start: number, end: number, isDouble: boolean}>} Ordered blink events.
	 */
	getEventsUpTo( maxTimeSeconds ) {

		if ( maxTimeSeconds <= 0 ) return [];

		this._ensureEventsThrough( maxTimeSeconds );

		const out = [];

		for ( let i = 0; i < this._events.length; i ++ ) {

			const ev = this._events[ i ];
			if ( ev.start > maxTimeSeconds ) break;
			out.push( { start: ev.start, end: ev.end, isDouble: ev.isDouble } );

		}

		return out;

	}

	/**
	 * Purely evaluates eyelid blink closure in `[0, 1]` at `timeSeconds`.
	 *
	 * @param {number} timeSeconds - Timeline timestamp in seconds.
	 * @return {number} Eyelid closure weight in `[0, 1]` (`0` = open, `1` = fully closed).
	 */
	evaluate( timeSeconds ) {

		if ( timeSeconds < 0 || ! Number.isFinite( timeSeconds ) ) return 0;

		this._ensureEventsThrough( timeSeconds );

		const events = this._events;
		const n = events.length;

		if ( n === 0 ) return 0;

		// Binary search for the first event with end >= timeSeconds
		let lo = 0;
		let hi = n - 1;

		while ( lo < hi ) {

			const mid = ( lo + hi ) >>> 1;

			if ( events[ mid ].end < timeSeconds ) {

				lo = mid + 1;

			} else {

				hi = mid;

			}

		}

		let closure = 0;

		for ( let i = lo; i < n; i ++ ) {

			const ev = events[ i ];
			if ( ev.start > timeSeconds ) break;

			const v = _evaluateSingleBlink( timeSeconds, ev.start, this.closeDuration, this.openDuration );
			if ( v > closure ) closure = v;

		}

		return MathUtils.clamp( closure, 0, 1 );

	}

	/**
	 * Evaluates blink closure at `timeSeconds` and applies it to matching eyelid morph targets.
	 *
	 * @param {Mesh} mesh - Target mesh with `morphTargetInfluences` and optionally `morphTargetDictionary`.
	 * @param {number} timeSeconds - Timeline timestamp in seconds.
	 * @param {Array<(string|number)>} [targets] - Morph target names or indices to drive.
	 * @return {number} Evaluated blink closure in `[0, 1]`.
	 */
	applyToMorphTargets( mesh, timeSeconds, targets = [ 'eyeBlinkLeft', 'eyeBlinkRight', 'blink', 'eyesClosed' ] ) {

		const closure = this.evaluate( timeSeconds );

		if ( ! mesh || ! mesh.morphTargetInfluences ) return closure;

		const influences = mesh.morphTargetInfluences;
		const dict = mesh.morphTargetDictionary || null;

		for ( let i = 0; i < targets.length; i ++ ) {

			const t = targets[ i ];
			const idx = typeof t === 'number' ? t : ( dict ? dict[ t ] : undefined );

			if ( idx !== undefined && idx >= 0 && idx < influences.length ) {

				influences[ idx ] = closure;

			}

		}

		return closure;

	}

}

function _breathWave( theta ) {

	// Smooth monotonic-per-half-cycle asymmetric breath curve strictly in [0, 1]
	return 0.5 - 0.5 * Math.cos( theta - 0.2 * Math.sin( theta ) );

}

/**
 * Pure deterministic procedural breathing cycle for subtle character life
 * (chest rise, shoulder lift, and gentle head nod).
 *
 * @three_import import { IdleBreathing } from 'three/addons/animation/LipSync.js';
 */
class IdleBreathing {

	/**
	 * Constructs a new deterministic idle breathing evaluator.
	 *
	 * @param {Object} [options={}] - Breathing parameters.
	 * @param {number} [options.rateHz=0.25] - Breathing cycle frequency in Hz (default 15 breaths/min).
	 * @param {number} [options.amplitude=1.0] - Global breathing intensity multiplier.
	 * @param {number|string} [options.seed=0] - Deterministic seed for phase and subtle breath-depth modulation.
	 * @param {number} [options.chestScale=0.025] - Base chest rise scale at `amplitude = 1`.
	 * @param {number} [options.shoulderScale=0.015] - Base shoulder lift scale at `amplitude = 1`.
	 * @param {number} [options.headScale=0.02] - Base head nod scale (radians) at `amplitude = 1`.
	 */
	constructor( options = {} ) {

		/**
		 * Breathing frequency in Hz.
		 *
		 * @type {number}
		 * @default 0.25
		 */
		this.rateHz = options.rateHz ?? 0.25;

		/**
		 * Global breathing amplitude multiplier.
		 *
		 * @type {number}
		 * @default 1.0
		 */
		this.amplitude = options.amplitude ?? 1.0;

		/**
		 * Deterministic seed controlling initial phase and depth variation.
		 *
		 * @type {number|string}
		 * @default 0
		 */
		this.seed = options.seed ?? 0;

		/**
		 * Base chest rise magnitude at `amplitude = 1`.
		 *
		 * @type {number}
		 * @default 0.025
		 */
		this.chestScale = options.chestScale ?? 0.025;

		/**
		 * Base shoulder lift magnitude at `amplitude = 1`.
		 *
		 * @type {number}
		 * @default 0.015
		 */
		this.shoulderScale = options.shoulderScale ?? 0.015;

		/**
		 * Base head nod amplitude in radians at `amplitude = 1`.
		 *
		 * @type {number}
		 * @default 0.02
		 */
		this.headScale = options.headScale ?? 0.02;

		const rng = _createMulberry32( this.seed );
		this._phaseOffset = rng();
		this._modPhase = rng() * Math.PI * 2;
		this._lastSeed = this.seed;

	}

	_syncSeed() {

		if ( this.seed !== this._lastSeed ) {

			const rng = _createMulberry32( this.seed );
			this._phaseOffset = rng();
			this._modPhase = rng() * Math.PI * 2;
			this._lastSeed = this.seed;

		}

	}

	/**
	 * Purely evaluates the subtle breathing motion at `timeSeconds`.
	 *
	 * @param {number} timeSeconds - Timeline timestamp in seconds.
	 * @return {{chestRise: number, shoulderLift: number, headNod: number, phase: number}} Breathing offsets and normalized cycle phase in `[0, 1)`.
	 */
	evaluate( timeSeconds ) {

		this._syncSeed();

		const rawPhase = timeSeconds * this.rateHz + this._phaseOffset;
		const phase = ( ( rawPhase % 1 ) + 1 ) % 1;
		const theta = phase * Math.PI * 2;

		// Subtle slow harmonic breath-depth modulation so sustained idle shots feel alive
		const depthMod = 1 + 0.12 * Math.sin( timeSeconds * this.rateHz * 0.37 * Math.PI * 2 + this._modPhase );
		const amp = this.amplitude * depthMod;

		const chestRise = _breathWave( theta ) * amp * this.chestScale || 0;
		const shoulderLift = _breathWave( theta - 0.35 ) * amp * this.shoulderScale || 0;
		const headNod = ( _breathWave( theta - 0.65 ) - 0.5 ) * 2 * amp * this.headScale || 0;

		return {
			chestRise,
			shoulderLift,
			headNod,
			phase
		};

	}

}

export {
	VISEMES,
	wordToVisemes,
	LipSyncTrack,
	AutoBlink,
	IdleBreathing
};
