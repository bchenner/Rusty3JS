import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { PerspectiveCamera } from 'three';

import {
	DEPRECATED_GAME_MODULES,
	isDeprecatedGameModule,
	warnGameOnlyDeprecated,
	setDeprecationWarningsEnabled,
	getDeprecationWarningsEnabled,
	resetDeprecationWarnings
} from '../../examples/jsm/utils/RustyDeprecation.js';

import { FirstPersonControls } from '../../examples/jsm/controls/FirstPersonControls.js';
import { PointerLockControls } from '../../examples/jsm/controls/PointerLockControls.js';
import { FlyControls } from '../../examples/jsm/controls/FlyControls.js';
import { Octree } from '../../examples/jsm/math/Octree.js';
import { MD2Character } from '../../examples/jsm/misc/MD2Character.js';
import { StereoEffect } from '../../examples/jsm/effects/StereoEffect.js';
import { InteractionManager } from '../../examples/jsm/interaction/InteractionManager.js';
import { InteractiveGroup } from '../../examples/jsm/interactive/InteractiveGroup.js';

const REPO_ROOT = path.resolve( path.dirname( new URL( import.meta.url ).pathname.replace( /^\/([A-Za-z]:)/, '$1' ) ), '..', '..' );

test( 'DEPRECATED_GAME_MODULES registry covers all 32 strictly game/XR modules on disk with @deprecated JSDoc', () => {

	assert.equal( DEPRECATED_GAME_MODULES.length, 32 );

	for ( const entry of DEPRECATED_GAME_MODULES ) {

		const abs = path.join( REPO_ROOT, entry.path );
		assert.ok( fs.existsSync( abs ), `Missing deprecated module file: ${ entry.path }` );

		const src = fs.readFileSync( abs, 'utf8' );
		assert.match( src, /@deprecated\b/, `${ entry.path } missing @deprecated JSDoc tag` );
		assert.match( src, /warnGameOnlyDeprecated\s*\(/, `${ entry.path } missing runtime warnGameOnlyDeprecated() call` );

		assert.equal( isDeprecatedGameModule( entry.id ), entry );
		assert.equal( isDeprecatedGameModule( entry.path ), entry );

	}

	// Non-game video/viewport modules are NOT deprecated
	assert.equal( isDeprecatedGameModule( 'OrbitControls' ), null );
	assert.equal( isDeprecatedGameModule( 'TransformControls' ), null );
	assert.equal( isDeprecatedGameModule( 'CineCamera' ), null );
	assert.equal( isDeprecatedGameModule( 'PhysicsWorld' ), null );

} );

test( 'Instantiating deprecated game modules emits a one-time warning per symbol without breaking compatibility', () => {

	resetDeprecationWarnings();
	setDeprecationWarningsEnabled( true );
	assert.equal( getDeprecationWarningsEnabled(), true );

	const warnings = [];
	const origWarn = console.warn;
	console.warn = ( ...args ) => warnings.push( args.join( ' ' ) );

	try {

		const cam = new PerspectiveCamera();
		new FirstPersonControls( cam );
		new FirstPersonControls( cam ); // Deduplicated — should not warn twice
		new PointerLockControls( cam );
		new FlyControls( cam );
		new Octree();
		new MD2Character();
		new StereoEffect( { setScissor: () => {}, setScissorTest: () => {}, setViewport: () => {}, render: () => {}, getSize: ( v ) => v } );
		new InteractionManager();
		new InteractiveGroup();

	} finally {

		console.warn = origWarn;

	}

	assert.equal( warnings.length, 8, `Expected exactly 8 unique warnings, got ${ warnings.length }` );
	assert.ok( warnings.every( ( w ) => w.includes( '[Rusty3JS Deprecated]' ) && w.includes( 'video-creation engine' ) ) );

	// Suppress toggle works cleanly
	resetDeprecationWarnings();
	setDeprecationWarningsEnabled( false );
	assert.equal( warnGameOnlyDeprecated( 'FirstPersonControls' ), false );
	setDeprecationWarningsEnabled( true );
	resetDeprecationWarnings();

} );

test( 'No Rusty3JS video barrel exports any deprecated game/XR-only module', async () => {

	const barrels = [
		'../../examples/jsm/offline/Offline.js',
		'../../examples/jsm/cine/Cine.js',
		'../../examples/jsm/animation/Animation.js',
		'../../examples/jsm/scene/Scene.js',
		'../../examples/jsm/fx/FX.js',
		'../../examples/jsm/mograph/MoGraph.js',
		'../../examples/jsm/2d/TwoD.js',
		'../../examples/jsm/wasm/RustyWasmCore.js'
	];

	const deprecatedIds = new Set( DEPRECATED_GAME_MODULES.map( ( m ) => m.id ) );

	for ( const barrel of barrels ) {

		const mod = await import( barrel );

		for ( const key of Object.keys( mod ) ) {

			assert.ok( ! deprecatedIds.has( key ), `Video barrel ${ barrel } must not export deprecated game module ${ key }` );

		}

	}

} );
