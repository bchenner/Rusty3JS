import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
	formatSMPTE,
	TimelineController,
	createStudioTimeline
} from '../../examples/jsm/cine/TimelineWidget.js';

/**
 * Creates a minimal mock browser environment (`document`, `window`, `location`, `navigator`)
 * to verify DOM mounting, headless auto-hide, scrubbing, keyboard routing, and teardown.
 *
 * @param {Object} [config={}] - Mock configuration.
 * @return {Object} Mock environment helpers.
 */
function createMockBrowserEnv( config = {} ) {

	function makeElement( tagName ) {

		const attrs = new Map();
		const listeners = new Map();
		const el = {
			tagName: String( tagName ).toUpperCase(),
			id: '',
			className: '',
			type: '',
			title: '',
			textContent: '',
			disabled: false,
			isContentEditable: false,
			style: {},
			children: [],
			parentNode: null,
			get firstChild() {

				return el.children.length > 0 ? el.children[ 0 ] : null;

			},
			appendChild( child ) {

				child.parentNode = el;
				el.children.push( child );
				return child;

			},
			removeChild( child ) {

				const idx = el.children.indexOf( child );
				if ( idx >= 0 ) el.children.splice( idx, 1 );
				child.parentNode = null;
				return child;

			},
			setAttribute( name, value ) {

				attrs.set( name, String( value ) );

			},
			getAttribute( name ) {

				return attrs.has( name ) ? attrs.get( name ) : null;

			},
			addEventListener( type, fn ) {

				if ( ! listeners.has( type ) ) listeners.set( type, new Set() );
				listeners.get( type ).add( fn );

			},
			removeEventListener( type, fn ) {

				if ( listeners.has( type ) ) listeners.get( type ).delete( fn );

			},
			dispatchEvent( type, event ) {

				const set = listeners.get( type );
				if ( ! set ) return;
				for ( const fn of Array.from( set ) ) fn( event );

			},
			getBoundingClientRect() {

				return { left: 100, top: 0, width: 400, height: 22, right: 500, bottom: 22 };

			},
			_listeners: listeners
		};
		return el;

	}

	const head = makeElement( 'head' );
	const body = makeElement( 'body' );
	const winListeners = new Map();

	const mockDocument = {
		head,
		body,
		createElement( tag ) {

			return makeElement( tag );

		},
		getElementById( id ) {

			const stack = [ head, body ];

			while ( stack.length > 0 ) {

				const node = stack.pop();
				if ( node.id === id ) return node;
				for ( let i = 0; i < node.children.length; i ++ ) stack.push( node.children[ i ] );

			}

			return null;

		}
	};

	const mockWindow = {
		addEventListener( type, fn ) {

			if ( ! winListeners.has( type ) ) winListeners.set( type, new Set() );
			winListeners.get( type ).add( fn );

		},
		removeEventListener( type, fn ) {

			if ( winListeners.has( type ) ) winListeners.get( type ).delete( fn );

		},
		dispatchEvent( type, event ) {

			const set = winListeners.get( type );
			if ( ! set ) return;
			for ( const fn of Array.from( set ) ) fn( event );

		},
		_listeners: winListeners
	};

	const mockLocation = { search: config.search || '' };
	const mockNavigator = { webdriver: Boolean( config.webdriver ) };

	return { mockDocument, mockWindow, mockLocation, mockNavigator };

}

/**
 * Temporarily installs mock browser globals for `fn` and always restores originals cleanly.
 *
 * @param {Object} env - Mock environment returned by `createMockBrowserEnv`.
 * @param {Function} fn - Callback executed with mock globals active.
 */
function withMockBrowserGlobals( env, fn ) {

	const keys = [ 'document', 'window', 'location', 'navigator' ];
	const saved = new Map();

	for ( let i = 0; i < keys.length; i ++ ) {

		const key = keys[ i ];
		saved.set( key, Object.getOwnPropertyDescriptor( globalThis, key ) );

	}

	const values = {
		document: env.mockDocument,
		window: env.mockWindow,
		location: env.mockLocation,
		navigator: env.mockNavigator
	};

	for ( let i = 0; i < keys.length; i ++ ) {

		const key = keys[ i ];
		Object.defineProperty( globalThis, key, {
			value: values[ key ],
			configurable: true,
			writable: true
		} );

	}

	try {

		fn( env );

	} finally {

		for ( let i = 0; i < keys.length; i ++ ) {

			const key = keys[ i ];
			const desc = saved.get( key );

			if ( desc !== undefined ) {

				Object.defineProperty( globalThis, key, desc );

			} else {

				delete globalThis[ key ];

			}

		}

	}

}

describe( 'Rusty3JS TimelineWidget — formatSMPTE()', () => {

	it( 'formats frame 0 and clamps negative or non-finite values safely to 00:00:00:00', () => {

		assert.strictEqual( formatSMPTE( 0 ), '00:00:00:00' );
		assert.strictEqual( formatSMPTE( 0, 24 ), '00:00:00:00' );
		assert.strictEqual( formatSMPTE( 0, 30 ), '00:00:00:00' );
		assert.strictEqual( formatSMPTE( 0, 60 ), '00:00:00:00' );

		assert.strictEqual( formatSMPTE( - 1, 30 ), '00:00:00:00' );
		assert.strictEqual( formatSMPTE( - 9999, 24 ), '00:00:00:00' );
		assert.strictEqual( formatSMPTE( - Infinity, 60 ), '00:00:00:00' );
		assert.strictEqual( formatSMPTE( NaN, 30 ), '00:00:00:00' );

	} );

	it( 'computes exact second, minute, and hour rollovers at 24fps, 30fps, and 60fps', () => {

		// 24fps
		assert.strictEqual( formatSMPTE( 23, 24 ), '00:00:00:23' );
		assert.strictEqual( formatSMPTE( 24, 24 ), '00:00:01:00' );
		assert.strictEqual( formatSMPTE( 24 * 60 - 1, 24 ), '00:00:59:23' );
		assert.strictEqual( formatSMPTE( 24 * 60, 24 ), '00:01:00:00' );
		assert.strictEqual( formatSMPTE( 24 * 3600 - 1, 24 ), '00:59:59:23' );
		assert.strictEqual( formatSMPTE( 24 * 3600, 24 ), '01:00:00:00' );
		assert.strictEqual( formatSMPTE( 24 * ( 3600 + 60 + 1 ) + 17, 24 ), '01:01:01:17' );

		// 30fps (explicit and default)
		assert.strictEqual( formatSMPTE( 29 ), '00:00:00:29' );
		assert.strictEqual( formatSMPTE( 30 ), '00:00:01:00' );
		assert.strictEqual( formatSMPTE( 30 * 60, 30 ), '00:01:00:00' );
		assert.strictEqual( formatSMPTE( 30 * 3600, 30 ), '01:00:00:00' );
		assert.strictEqual( formatSMPTE( 30 * ( 2 * 3600 + 34 * 60 + 56 ) + 29, 30 ), '02:34:56:29' );

		// 60fps
		assert.strictEqual( formatSMPTE( 59, 60 ), '00:00:00:59' );
		assert.strictEqual( formatSMPTE( 60, 60 ), '00:00:01:00' );
		assert.strictEqual( formatSMPTE( 60 * 60 - 1, 60 ), '00:00:59:59' );
		assert.strictEqual( formatSMPTE( 60 * 60, 60 ), '00:01:00:00' );
		assert.strictEqual( formatSMPTE( 60 * 3600, 60 ), '01:00:00:00' );
		assert.strictEqual( formatSMPTE( 60 * 3661 + 59, 60 ), '01:01:01:59' );

	} );

	it( 'floors fractional frames and falls back cleanly on invalid fps', () => {

		assert.strictEqual( formatSMPTE( 29.9, 30 ), '00:00:00:29' );
		assert.strictEqual( formatSMPTE( 30.1, 30 ), '00:00:01:00' );
		assert.strictEqual( formatSMPTE( 30, 0 ), '00:00:01:00' );
		assert.strictEqual( formatSMPTE( 30, - 10 ), '00:00:01:00' );

	} );

} );

describe( 'Rusty3JS TimelineWidget — TimelineController seeking, stepping & state', () => {

	it( 'initializes with sensible defaults and returns a complete getState() snapshot', () => {

		const ctrl = new TimelineController();
		const state = ctrl.getState();

		assert.deepStrictEqual( state, {
			currentFrame: 0,
			totalFrames: 120,
			fps: 30,
			timeSeconds: 0,
			timecode: '00:00:00:00',
			playing: false,
			playbackRate: 1,
			loop: true,
			activeShot: null
		} );

	} );

	it( 'clamps seek() and seekTime() accurately and emits onSeek only when integer frame changes', () => {

		const seekEvents = [];
		const ctrl = new TimelineController( {
			totalFrames: 120,
			fps: 30,
			initialFrame: 5,
			onSeek: ( frame, time, shot ) => seekEvents.push( { frame, time, shot } )
		} );

		assert.strictEqual( ctrl.currentFrame, 5 );
		assert.strictEqual( seekEvents.length, 0 );

		// Seek to same frame -> no duplicate emission
		ctrl.seek( 5 );
		assert.strictEqual( seekEvents.length, 0 );

		// Seek within bounds
		ctrl.seek( 45 );
		assert.strictEqual( ctrl.currentFrame, 45 );
		assert.strictEqual( seekEvents.length, 1 );
		assert.strictEqual( seekEvents[ 0 ].frame, 45 );
		assert.strictEqual( seekEvents[ 0 ].time, 1.5 );
		assert.strictEqual( seekEvents[ 0 ].shot, null );

		// Clamp below 0 and above totalFrames - 1
		ctrl.seek( - 50 );
		assert.strictEqual( ctrl.currentFrame, 0 );
		ctrl.seek( 999 );
		assert.strictEqual( ctrl.currentFrame, 119 );

		// seekTime handles IEEE-754 products like 2.3 * 30 === 68.99999999999999
		ctrl.seekTime( 2.3 );
		assert.strictEqual( ctrl.currentFrame, 69 );
		assert.strictEqual( ctrl.getState().timecode, '00:00:02:09' );

		ctrl.seekTime( - 2 );
		assert.strictEqual( ctrl.currentFrame, 0 );
		ctrl.seekTime( 100 );
		assert.strictEqual( ctrl.currentFrame, 119 );

	} );

	it( 'wraps step() cleanly when loop=true and clamps step() cleanly when loop=false', () => {

		const looping = new TimelineController( { totalFrames: 10, loop: true } );
		assert.strictEqual( looping.currentFrame, 0 );

		looping.step( - 1 );
		assert.strictEqual( looping.currentFrame, 9 );

		looping.step( 1 );
		assert.strictEqual( looping.currentFrame, 0 );

		looping.step( - 13 );
		assert.strictEqual( looping.currentFrame, 7 );

		looping.step( 25 );
		assert.strictEqual( looping.currentFrame, 2 );

		const clamped = new TimelineController( { totalFrames: 10, loop: false } );
		clamped.step( - 1 );
		assert.strictEqual( clamped.currentFrame, 0 );

		clamped.step( 5 );
		assert.strictEqual( clamped.currentFrame, 5 );

		clamped.step( 50 );
		assert.strictEqual( clamped.currentFrame, 9 );

		clamped.step( 1 );
		assert.strictEqual( clamped.currentFrame, 9 );

	} );

} );

describe( 'Rusty3JS TimelineWidget — TimelineController shots & shot navigation', () => {

	const inclusiveShots = [
		{ id: 'intro', startFrame: 0, endFrame: 39, label: 'Intro Wide', color: '#3b82f6' },
		{ id: 'hero', startFrame: 40, endFrame: 79, label: 'Hero Close-Up', color: '#10b981' },
		{ id: 'outro', startFrame: 80, endFrame: 119, label: 'Outro Reveal', color: '#f59e0b' }
	];

	it( 'resolves getActiveShot() for inclusive and half-open shot definitions', () => {

		const ctrl = new TimelineController( { totalFrames: 120, fps: 30, shots: inclusiveShots } );

		const s0Start = ctrl.getActiveShot( 0 );
		assert.strictEqual( s0Start.shot.id, 'intro' );
		assert.strictEqual( s0Start.shotIndex, 0 );
		assert.strictEqual( s0Start.localFrame, 0 );
		assert.strictEqual( s0Start.shotProgress, 0 );

		const s0End = ctrl.getActiveShot( 39 );
		assert.strictEqual( s0End.shot.id, 'intro' );
		assert.strictEqual( s0End.localFrame, 39 );
		assert.strictEqual( s0End.shotProgress, 1 );

		const s1Mid = ctrl.getActiveShot( 60 );
		assert.strictEqual( s1Mid.shot.id, 'hero' );
		assert.strictEqual( s1Mid.shotIndex, 1 );
		assert.strictEqual( s1Mid.localFrame, 20 );
		assert.ok( Math.abs( s1Mid.shotProgress - 20 / 39 ) < 1e-9 );

		// Half-open contiguous shot boundaries [0,40), [40,80), [80,120)
		const halfOpen = new TimelineController( {
			totalFrames: 120,
			shots: [
				{ id: 'a', startFrame: 0, endFrame: 40 },
				{ id: 'b', startFrame: 40, endFrame: 80 },
				{ id: 'c', startFrame: 80, endFrame: 120 }
			]
		} );

		assert.strictEqual( halfOpen.getActiveShot( 39 ).shot.id, 'a' );
		assert.strictEqual( halfOpen.getActiveShot( 40 ).shot.id, 'b' );
		assert.strictEqual( halfOpen.getActiveShot( 40 ).localFrame, 0 );
		assert.strictEqual( halfOpen.getActiveShot( 79 ).shot.id, 'b' );
		assert.strictEqual( halfOpen.getActiveShot( 80 ).shot.id, 'c' );
		assert.strictEqual( halfOpen.getActiveShot( 119 ).shot.id, 'c' );
		assert.strictEqual( halfOpen.getActiveShot( 120 ), null );
		assert.strictEqual( halfOpen.getActiveShot( - 1 ), null );

	} );

	it( 'navigates shots via nextShot(), prevShot(), and jumpToShot() with looping and clamping', () => {

		const seekCalls = [];
		const ctrl = new TimelineController( {
			totalFrames: 120,
			fps: 30,
			loop: true,
			shots: inclusiveShots,
			onSeek: ( frame, time, activeShot ) => seekCalls.push( { frame, time, shotId: activeShot ? activeShot.shot.id : null } )
		} );

		// nextShot cycles intro -> hero -> outro -> intro
		ctrl.nextShot();
		assert.strictEqual( ctrl.currentFrame, 40 );
		assert.strictEqual( ctrl.getActiveShot().shot.id, 'hero' );

		ctrl.nextShot();
		assert.strictEqual( ctrl.currentFrame, 80 );
		assert.strictEqual( ctrl.getActiveShot().shot.id, 'outro' );

		ctrl.nextShot();
		assert.strictEqual( ctrl.currentFrame, 0 );
		assert.strictEqual( ctrl.getActiveShot().shot.id, 'intro' );

		// prevShot wraps intro -> outro -> hero -> intro
		ctrl.prevShot();
		assert.strictEqual( ctrl.currentFrame, 80 );
		assert.strictEqual( ctrl.getActiveShot().shot.id, 'outro' );

		ctrl.prevShot();
		assert.strictEqual( ctrl.currentFrame, 40 );
		assert.strictEqual( ctrl.getActiveShot().shot.id, 'hero' );

		// jumpToShot by string id and numeric index
		const byId = ctrl.jumpToShot( 'outro' );
		assert.strictEqual( byId.shot.id, 'outro' );
		assert.strictEqual( ctrl.currentFrame, 80 );

		const byIdx = ctrl.jumpToShot( 1 );
		assert.strictEqual( byIdx.shot.id, 'hero' );
		assert.strictEqual( ctrl.currentFrame, 40 );

		// Invalid targets return null without moving playhead
		assert.strictEqual( ctrl.jumpToShot( 'missing' ), null );
		assert.strictEqual( ctrl.jumpToShot( 99 ), null );
		assert.strictEqual( ctrl.jumpToShot( - 1 ), null );
		assert.strictEqual( ctrl.currentFrame, 40 );

		// Non-looping shot clamping
		ctrl.setLoop( false );
		ctrl.jumpToShot( 'outro' );
		ctrl.nextShot();
		assert.strictEqual( ctrl.currentFrame, 80 );

		ctrl.jumpToShot( 'intro' );
		ctrl.prevShot();
		assert.strictEqual( ctrl.currentFrame, 0 );

		// Verify onSeek received activeShot info
		assert.strictEqual( seekCalls[ 0 ].frame, 40 );
		assert.strictEqual( seekCalls[ 0 ].shotId, 'hero' );

	} );

} );

describe( 'Rusty3JS TimelineWidget — NLE J-K-L Shuttle & Playback State', () => {

	it( 'accelerates J (-1x -> -2x -> -4x), stops with K, and accelerates L (1x -> 2x -> 4x)', () => {

		const playEvents = [];
		const ctrl = new TimelineController( {
			onPlayStateChange: ( playing, rate ) => playEvents.push( { playing, rate } )
		} );

		// L forward shuttle acceleration: 1x -> 2x -> 4x (clamped at 4x)
		assert.strictEqual( ctrl.shuttleForward(), 1 );
		assert.strictEqual( ctrl.playing, true );
		assert.strictEqual( ctrl.playbackRate, 1 );

		assert.strictEqual( ctrl.shuttleForward(), 2 );
		assert.strictEqual( ctrl.playbackRate, 2 );

		assert.strictEqual( ctrl.shuttleForward(), 4 );
		assert.strictEqual( ctrl.playbackRate, 4 );

		// Pressing L again stays at max 4x without duplicate event
		const countAtMaxForward = playEvents.length;
		assert.strictEqual( ctrl.shuttleForward(), 4 );
		assert.strictEqual( playEvents.length, countAtMaxForward );

		// K shuttleStop halts playback and resets rate to 1
		assert.strictEqual( ctrl.shuttleStop(), false );
		assert.strictEqual( ctrl.playing, false );
		assert.strictEqual( ctrl.playbackRate, 1 );

		// J reverse shuttle acceleration: -1x -> -2x -> -4x (clamped at -4x)
		assert.strictEqual( ctrl.shuttleReverse(), - 1 );
		assert.strictEqual( ctrl.playing, true );
		assert.strictEqual( ctrl.playbackRate, - 1 );

		assert.strictEqual( ctrl.shuttleReverse(), - 2 );
		assert.strictEqual( ctrl.playbackRate, - 2 );

		assert.strictEqual( ctrl.shuttleReverse(), - 4 );
		assert.strictEqual( ctrl.playbackRate, - 4 );

		const countAtMaxReverse = playEvents.length;
		assert.strictEqual( ctrl.shuttleReverse(), - 4 );
		assert.strictEqual( playEvents.length, countAtMaxReverse );

		// Immediate direction reversal: L from -4x resets forward to 1x
		assert.strictEqual( ctrl.shuttleForward(), 1 );
		assert.strictEqual( ctrl.playing, true );
		assert.strictEqual( ctrl.playbackRate, 1 );

		// Immediate direction reversal: J from +1x switches to -1x
		assert.strictEqual( ctrl.shuttleReverse(), - 1 );
		assert.strictEqual( ctrl.playing, true );
		assert.strictEqual( ctrl.playbackRate, - 1 );

		// Verify exact transition history
		assert.deepStrictEqual( playEvents, [
			{ playing: true, rate: 1 },
			{ playing: true, rate: 2 },
			{ playing: true, rate: 4 },
			{ playing: false, rate: 1 },
			{ playing: true, rate: - 1 },
			{ playing: true, rate: - 2 },
			{ playing: true, rate: - 4 },
			{ playing: true, rate: 1 },
			{ playing: true, rate: - 1 }
		] );

	} );

	it( 'supports play( rate ), pause(), and togglePlay() cleanly', () => {

		const events = [];
		const ctrl = new TimelineController( {
			onPlayStateChange: ( playing, rate ) => events.push( [ playing, rate ] )
		} );

		ctrl.togglePlay();
		assert.strictEqual( ctrl.playing, true );
		assert.strictEqual( ctrl.playbackRate, 1 );

		ctrl.play( 2 );
		assert.strictEqual( ctrl.playbackRate, 2 );

		ctrl.pause();
		assert.strictEqual( ctrl.playing, false );
		assert.strictEqual( ctrl.playbackRate, 2 );

		// Pausing when already paused emits no duplicate callback
		ctrl.pause();
		assert.strictEqual( events.length, 3 );

		// togglePlay resumes at preserved rate
		ctrl.togglePlay();
		assert.strictEqual( ctrl.playing, true );
		assert.strictEqual( ctrl.playbackRate, 2 );

		// play(0) pauses
		ctrl.play( 0 );
		assert.strictEqual( ctrl.playing, false );

	} );

} );

describe( 'Rusty3JS TimelineWidget — advance( dt ) fractional accumulation, wrap & pause', () => {

	it( 'accumulates sub-frame deltas accurately and emits onSeek only when integer frame changes', () => {

		const seeks = [];
		const ctrl = new TimelineController( {
			totalFrames: 120,
			fps: 30,
			loop: true,
			onSeek: ( frame, time ) => seeks.push( { frame, time } )
		} );

		// Does nothing while paused
		ctrl.advance( 1.0 );
		assert.strictEqual( ctrl.currentFrame, 0 );
		assert.strictEqual( seeks.length, 0 );

		ctrl.play( 1 );

		// 1/60s at 30fps = 0.5 frame -> integer frame stays 0, no onSeek
		ctrl.advance( 1 / 60 );
		assert.strictEqual( ctrl.currentFrame, 0 );
		assert.strictEqual( seeks.length, 0 );

		// Second 1/60s -> reaches 1.0 frame -> emits onSeek(1)
		ctrl.advance( 1 / 60 );
		assert.strictEqual( ctrl.currentFrame, 1 );
		assert.strictEqual( seeks.length, 1 );
		assert.strictEqual( seeks[ 0 ].frame, 1 );
		assert.ok( Math.abs( seeks[ 0 ].time - 1 / 30 ) < 1e-12 );

		// IEEE-754 drift test: 10 steps of 0.01s at 30fps = +3.0 frames (0.3 * 10 = 2.9999999999999996)
		for ( let i = 0; i < 10; i ++ ) ctrl.advance( 0.01 );
		assert.strictEqual( ctrl.currentFrame, 4 );

	} );

	it( 'wraps cleanly forward and reverse when loop=true', () => {

		const ctrl = new TimelineController( {
			totalFrames: 10,
			fps: 10,
			loop: true
		} );

		ctrl.play( 1 );

		// Advance 0.9s -> frame 9
		ctrl.advance( 0.9 );
		assert.strictEqual( ctrl.currentFrame, 9 );

		// Advance 0.1s -> wraps to frame 0
		ctrl.advance( 0.1 );
		assert.strictEqual( ctrl.currentFrame, 0 );

		// Advance 0.25s at 4x -> +10 frames -> wraps back to frame 0
		ctrl.play( 4 );
		ctrl.advance( 0.25 );
		assert.strictEqual( ctrl.currentFrame, 0 );

		// Reverse from frame 0 at -1x: half-frame stays at 0, full frame wraps to 9
		ctrl.shuttleReverse();
		ctrl.advance( 0.05 );
		assert.strictEqual( ctrl.currentFrame, 0 );
		assert.ok( Object.is( ctrl.currentFrame, 0 ) );

		ctrl.advance( 0.05 );
		assert.strictEqual( ctrl.currentFrame, 9 );

		// Reverse at -2x by 0.5s (-10 frames) wraps back to 9
		ctrl.shuttleReverse();
		assert.strictEqual( ctrl.playbackRate, - 2 );
		ctrl.advance( 0.5 );
		assert.strictEqual( ctrl.currentFrame, 9 );

	} );

	it( 'clamps and pauses cleanly at [0, totalFrames - 1] when loop=false', () => {

		const playStates = [];
		const seeks = [];
		const ctrl = new TimelineController( {
			totalFrames: 10,
			fps: 10,
			loop: false,
			onSeek: ( frame ) => seeks.push( frame ),
			onPlayStateChange: ( playing, rate ) => playStates.push( { playing, rate } )
		} );

		ctrl.play( 1 );
		ctrl.advance( 2.0 ); // overshoot end

		assert.strictEqual( ctrl.currentFrame, 9 );
		assert.strictEqual( ctrl.playing, false );
		assert.deepStrictEqual( seeks, [ 9 ] );
		assert.deepStrictEqual( playStates[ playStates.length - 1 ], { playing: false, rate: 1 } );

		// Reverse to start
		ctrl.shuttleReverse(); // -1x
		ctrl.advance( 5.0 ); // overshoot start

		assert.strictEqual( ctrl.currentFrame, 0 );
		assert.ok( Object.is( ctrl.currentFrame, 0 ) );
		assert.strictEqual( ctrl.playing, false );
		assert.deepStrictEqual( seeks, [ 9, 0 ] );
		assert.deepStrictEqual( playStates[ playStates.length - 1 ], { playing: false, rate: - 1 } );

	} );

} );

describe( 'Rusty3JS TimelineWidget — handleKey() NLE keyboard router', () => {

	it( 'routes all NLE shortcuts and returns false for unhandled keys or modified chords', () => {

		const ctrl = new TimelineController( {
			totalFrames: 90,
			fps: 30,
			loop: true,
			shots: [
				{ id: 's1', startFrame: 0, endFrame: 29 },
				{ id: 's2', startFrame: 30, endFrame: 59 },
				{ id: 's3', startFrame: 60, endFrame: 89 }
			]
		} );

		// Space -> togglePlay
		assert.strictEqual( ctrl.handleKey( ' ' ), true );
		assert.strictEqual( ctrl.playing, true );
		assert.strictEqual( ctrl.handleKey( ' ' ), true );
		assert.strictEqual( ctrl.playing, false );

		// L / l -> shuttleForward (1x -> 2x -> 4x)
		assert.strictEqual( ctrl.handleKey( 'l' ), true );
		assert.strictEqual( ctrl.playbackRate, 1 );
		assert.strictEqual( ctrl.handleKey( 'L' ), true );
		assert.strictEqual( ctrl.playbackRate, 2 );
		assert.strictEqual( ctrl.handleKey( 'l' ), true );
		assert.strictEqual( ctrl.playbackRate, 4 );

		// K / k -> shuttleStop
		assert.strictEqual( ctrl.handleKey( 'k' ), true );
		assert.strictEqual( ctrl.playing, false );
		assert.strictEqual( ctrl.playbackRate, 1 );

		// J / j -> shuttleReverse (-1x -> -2x -> -4x)
		assert.strictEqual( ctrl.handleKey( 'j' ), true );
		assert.strictEqual( ctrl.playbackRate, - 1 );
		assert.strictEqual( ctrl.handleKey( 'J' ), true );
		assert.strictEqual( ctrl.playbackRate, - 2 );
		assert.strictEqual( ctrl.handleKey( 'K' ), true );
		assert.strictEqual( ctrl.playing, false );

		// ArrowRight / '.' -> step(+1), ArrowLeft / ',' -> step(-1)
		assert.strictEqual( ctrl.handleKey( 'ArrowRight' ), true );
		assert.strictEqual( ctrl.currentFrame, 1 );
		assert.strictEqual( ctrl.handleKey( '.' ), true );
		assert.strictEqual( ctrl.currentFrame, 2 );
		assert.strictEqual( ctrl.handleKey( 'ArrowLeft' ), true );
		assert.strictEqual( ctrl.currentFrame, 1 );
		assert.strictEqual( ctrl.handleKey( ',' ), true );
		assert.strictEqual( ctrl.currentFrame, 0 );

		// End / Home
		assert.strictEqual( ctrl.handleKey( 'End' ), true );
		assert.strictEqual( ctrl.currentFrame, 89 );
		assert.strictEqual( ctrl.handleKey( 'Home' ), true );
		assert.strictEqual( ctrl.currentFrame, 0 );

		// ']' -> nextShot, '[' -> prevShot
		assert.strictEqual( ctrl.handleKey( ']' ), true );
		assert.strictEqual( ctrl.currentFrame, 30 );
		assert.strictEqual( ctrl.handleKey( ']' ), true );
		assert.strictEqual( ctrl.currentFrame, 60 );
		assert.strictEqual( ctrl.handleKey( '[' ), true );
		assert.strictEqual( ctrl.currentFrame, 30 );

		// Unhandled keys & modifier chords
		assert.strictEqual( ctrl.handleKey( 'x' ), false );
		assert.strictEqual( ctrl.handleKey( 'Escape' ), false );
		assert.strictEqual( ctrl.handleKey( 'l', { ctrlKey: true } ), false );
		assert.strictEqual( ctrl.handleKey( ' ', { metaKey: true } ), false );
		assert.strictEqual( ctrl.handleKey( 'ArrowLeft', { altKey: true } ), false );
		assert.strictEqual( ctrl.currentFrame, 30 );
		assert.strictEqual( ctrl.playing, false );

	} );

} );

describe( 'Rusty3JS TimelineWidget — createStudioTimeline() Node safety & DOM behavior', () => {

	it( 'operates safely in Node (no DOM) with mounted=false, element=null, and working controller', () => {

		const seeks = [];
		const widget = createStudioTimeline( {
			totalFrames: 60,
			fps: 24,
			shots: [
				{ id: 'shotA', startFrame: 0, endFrame: 29, label: 'Opening' },
				{ id: 'shotB', startFrame: 30, endFrame: 59, label: 'Closing' }
			],
			onSeek: ( frame ) => seeks.push( frame )
		} );

		assert.strictEqual( widget.mounted, false );
		assert.strictEqual( widget.visible, false );
		assert.strictEqual( widget.element, null );
		assert.ok( widget.controller instanceof TimelineController );

		widget.controller.seek( 30 );
		assert.strictEqual( widget.controller.getActiveShot().shot.id, 'shotB' );
		assert.strictEqual( widget.controller.getState().timecode, '00:00:01:06' );
		assert.deepStrictEqual( seeks, [ 30 ] );

		assert.strictEqual( widget.setVisible( true ), false );
		widget.updateShots( [ { id: 'solo', startFrame: 0, endFrame: 59 } ] );
		assert.strictEqual( widget.controller.getActiveShot().shot.id, 'solo' );

		// destroy() is safe and idempotent
		assert.doesNotThrow( () => {

			widget.destroy();
			widget.destroy();

		} );

	} );

	it( 'auto-hides in ?headless=1, ?hud=0, and navigator.webdriver=true unless autoHideHeadless=false', () => {

		withMockBrowserGlobals( createMockBrowserEnv( { search: '?headless=1' } ), ( env ) => {

			const w = createStudioTimeline( { totalFrames: 60 } );
			assert.strictEqual( w.mounted, false );
			assert.strictEqual( w.visible, false );
			assert.strictEqual( w.element, null );
			assert.strictEqual( env.mockDocument.body.children.length, 0 );

			// Explicit opt-out mounts even in headless
			const forced = createStudioTimeline( { totalFrames: 60, autoHideHeadless: false } );
			assert.strictEqual( forced.mounted, true );
			assert.strictEqual( forced.visible, true );
			assert.ok( forced.element !== null );
			assert.strictEqual( env.mockDocument.body.children.length, 1 );
			forced.destroy();
			assert.strictEqual( env.mockDocument.body.children.length, 0 );

		} );

		withMockBrowserGlobals( createMockBrowserEnv( { search: '?hud=0' } ), () => {

			const w = createStudioTimeline( { totalFrames: 60 } );
			assert.strictEqual( w.mounted, false );
			assert.strictEqual( w.element, null );

		} );

		withMockBrowserGlobals( createMockBrowserEnv( { webdriver: true } ), () => {

			const w = createStudioTimeline( { totalFrames: 60 } );
			assert.strictEqual( w.mounted, false );
			assert.strictEqual( w.element, null );

		} );

	} );

	it( 'mounts styled bottom bar, scrubs via pointer, handles keyboard (ignoring inputs), and cleans up on destroy()', () => {

		withMockBrowserGlobals( createMockBrowserEnv(), ( env ) => {

			const widget = createStudioTimeline( {
				totalFrames: 100,
				fps: 25,
				shots: [
					{ id: 's1', startFrame: 0, endFrame: 49, label: 'Shot One', color: '#3b82f6' },
					{ id: 's2', startFrame: 50, endFrame: 99, label: 'Shot Two', color: '#10b981' }
				]
			} );

			assert.strictEqual( widget.mounted, true );
			assert.strictEqual( widget.visible, true );
			assert.ok( widget.element !== null );
			assert.strictEqual( widget.element.style.position, 'fixed' );
			assert.strictEqual( widget.element.style.bottom, '14px' );
			assert.strictEqual( widget.element.style.left, '50%' );
			assert.strictEqual( widget.element.style.transform, 'translateX(-50%)' );
			assert.strictEqual( env.mockDocument.body.children.length, 1 );

			// Track scrub via pointerdown + pointermove (rect left=100, width=400)
			const track = widget.element.children[ 0 ];
			track.dispatchEvent( 'pointerdown', { button: 0, pointerId: 1, clientX: 300 } ); // ratio 0.5 -> frame 50
			assert.strictEqual( widget.controller.currentFrame, 50 );

			env.mockWindow.dispatchEvent( 'pointermove', { pointerId: 1, clientX: 500 } ); // ratio 1.0 -> frame 99
			assert.strictEqual( widget.controller.currentFrame, 99 );

			env.mockWindow.dispatchEvent( 'pointerup', { pointerId: 1 } );

			// Window keyboard shortcuts work on non-editable targets and ignore INPUT/TEXTAREA
			let prevented = false;
			env.mockWindow.dispatchEvent( 'keydown', {
				key: 'Home',
				target: { tagName: 'BODY' },
				preventDefault: () => {

					prevented = true;

				}
			} );
			assert.strictEqual( prevented, true );
			assert.strictEqual( widget.controller.currentFrame, 0 );

			let inputPrevented = false;
			env.mockWindow.dispatchEvent( 'keydown', {
				key: 'End',
				target: { tagName: 'INPUT' },
				preventDefault: () => {

					inputPrevented = true;

				}
			} );
			assert.strictEqual( inputPrevented, false );
			assert.strictEqual( widget.controller.currentFrame, 0 );

			env.mockWindow.dispatchEvent( 'keydown', {
				key: 'End',
				target: { tagName: 'TEXTAREA' },
				preventDefault: () => {

					inputPrevented = true;

				}
			} );
			assert.strictEqual( inputPrevented, false );
			assert.strictEqual( widget.controller.currentFrame, 0 );

			// setVisible toggles display style
			widget.setVisible( false );
			assert.strictEqual( widget.visible, false );
			assert.strictEqual( widget.element.style.display, 'none' );

			widget.setVisible( true );
			assert.strictEqual( widget.visible, true );
			assert.strictEqual( widget.element.style.display, 'flex' );

			// updateShots refreshes segments & ticks cleanly
			widget.updateShots( [
				{ id: 'only', startFrame: 0, endFrame: 99, label: 'Single Cut', color: '#f59e0b' }
			] );
			assert.strictEqual( widget.controller.shots.length, 1 );
			assert.strictEqual( widget.controller.getActiveShot().shot.id, 'only' );

			// destroy removes element & window listeners cleanly
			widget.destroy();
			assert.strictEqual( widget.mounted, false );
			assert.strictEqual( widget.visible, false );
			assert.strictEqual( env.mockDocument.body.children.length, 0 );
			assert.strictEqual( env.mockWindow._listeners.get( 'keydown' ).size, 0 );

		} );

	} );

} );
