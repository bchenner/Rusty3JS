/**
 * One-Call Character Cloth & Cape Attachment powered by Rusty3JS Rust/WASM XPBD PhysicsWorld.
 *
 * Automates professional CFX (Character Effects) setup:
 * - Builds a subdivided cape, flowing scarf, or travel poncho garment mesh anchored to a
 *   `buildStylizedCharacter()` rig's `chest` / `neck` / `shoulderL` / `shoulderR` bones
 * - Registers a Rust/WASM XPBD {@link ClothBody} with top-collar pins that track the character's
 *   world-space animated shoulders cleanly every physics step
 * - Auto-attaches body collision capsules & spheres (torso, pelvis, head) so capes/scarves
 *   never clip through the character's back during walks, turns, or wind gusts
 *
 * 100% WebGL + WebGPU safe (imports from `'three'` and `'./PhysicsWorld.js'`).
 *
 * @module CharacterClothAttachment
 */

import {
	DoubleSide,
	Mesh,
	MeshStandardMaterial,
	PlaneGeometry,
	Vector3
} from 'three';

import { ClothBody, PhysicsWorld } from './PhysicsWorld.js';

const _vAnchor = /*@__PURE__*/ new Vector3();
const _vA = /*@__PURE__*/ new Vector3();
const _vB = /*@__PURE__*/ new Vector3();

/**
 * Frozen CFX garment presets sized proportionally to character height.
 *
 * @constant
 * @type {Readonly<Object<string, Object>>}
 */
export const CLOTH_GARMENT_PRESETS = Object.freeze( {
	HERO_CAPE: Object.freeze( {
		name: 'HERO_CAPE',
		widthRatio: 0.34,
		lengthRatio: 0.56,
		segX: 12,
		segY: 16,
		backOffsetRatio: - 0.105,
		collarHeightRatio: 0.88,
		color: 0xb8242e,
		roughness: 0.72,
		stretchCompliance: 1e-5,
		bendCompliance: 0.008,
		damping: 0.028
	} ),
	FLOWING_SCARF: Object.freeze( {
		name: 'FLOWING_SCARF',
		widthRatio: 0.11,
		lengthRatio: 0.42,
		segX: 6,
		segY: 14,
		backOffsetRatio: - 0.095,
		collarHeightRatio: 0.94,
		color: 0xe68a2e,
		roughness: 0.85,
		stretchCompliance: 2e-5,
		bendCompliance: 0.015,
		damping: 0.022
	} ),
	TRAVEL_PONCHO: Object.freeze( {
		name: 'TRAVEL_PONCHO',
		widthRatio: 0.42,
		lengthRatio: 0.38,
		segX: 14,
		segY: 12,
		backOffsetRatio: - 0.115,
		collarHeightRatio: 0.90,
		color: 0x3b5848,
		roughness: 0.88,
		stretchCompliance: 1.5e-5,
		bendCompliance: 0.012,
		damping: 0.032
	} )
} );

/**
 * Attaches an XPBD-simulated flowing cape, scarf, or poncho to a stylized character rig
 * with automatic shoulder-pin tracking and torso/head/pelvis collision proxies.
 *
 * @param {Object} characterRig - Character rig returned by `buildStylizedCharacter()`.
 * @param {?PhysicsWorld} [physicsWorld=null] - Existing `PhysicsWorld` (creates one automatically if omitted).
 * @param {Object} [options={}] - Garment & CFX simulation options.
 * @param {('HERO_CAPE'|'FLOWING_SCARF'|'TRAVEL_PONCHO')} [options.preset='HERO_CAPE'] - Garment preset.
 * @param {?Object} [options.material=null] - Optional custom Three.js material (WebGL or WebGPU `NodeMaterial`).
 * @param {number|string} [options.color] - Override garment color.
 * @param {number} [options.width] - Override garment width in meters.
 * @param {number} [options.length] - Override garment length in meters.
 * @param {number} [options.segX] - Horizontal cloth grid subdivisions.
 * @param {number} [options.segY] - Vertical cloth grid subdivisions.
 * @param {Array<number>|Vector3} [options.wind] - Constant or gust wind vector `[ x, y, z ]`.
 * @param {number} [options.colliderPadding=0.025] - Extra collision clearance around torso & pelvis.
 * @return {{
 *   preset: string,
 *   mesh: Mesh,
 *   clothBody: ClothBody,
 *   physicsWorld: PhysicsWorld,
 *   ownsWorld: boolean,
 *   colliders: { torso: Object, pelvis: Object, head: Object },
 *   syncAnchors: Function,
 *   step: Function,
 *   evaluate: Function,
 *   dispose: Function
 * }} Attached CFX cloth controller handle.
 */
export function attachCharacterCloth( characterRig, physicsWorld = null, options = {} ) {

	if ( ! characterRig || ! characterRig.root || ! characterRig.bones ) {

		throw new Error( 'attachCharacterCloth: valid characterRig from buildStylizedCharacter() is required.' );

	}

	const opts = options || {};
	const presetKey = String( opts.preset || 'HERO_CAPE' ).trim().toUpperCase();
	const preset = CLOTH_GARMENT_PRESETS[ presetKey ];

	if ( ! preset ) {

		throw new Error( `attachCharacterCloth: Unknown preset "${ presetKey }". Available: ${ Object.keys( CLOTH_GARMENT_PRESETS ).join( ', ' ) }.` );

	}

	const H = characterRig.height || 1.72;
	const width = opts.width !== undefined ? opts.width : preset.widthRatio * H;
	const length = opts.length !== undefined ? opts.length : preset.lengthRatio * H;
	const segX = Math.max( 2, Math.floor( opts.segX !== undefined ? opts.segX : preset.segX ) );
	const segY = Math.max( 2, Math.floor( opts.segY !== undefined ? opts.segY : preset.segY ) );
	const backOffset = opts.backOffset !== undefined ? opts.backOffset : preset.backOffsetRatio * H;
	const colliderPad = opts.colliderPadding !== undefined ? opts.colliderPadding : 0.025;

	const ownsWorld = ! physicsWorld;
	const world = physicsWorld || new PhysicsWorld( {
		gravity: [ 0, - 9.81, 0 ],
		fixedDt: 1 / 60,
		substeps: 4,
		groundY: 0.02
	} );

	const bones = characterRig.bones;
	const anchorBone = bones.chest || bones.spine || bones.hips || characterRig.root;

	characterRig.root.updateWorldMatrix( true, true );

	// Build local collar pin anchor offsets attached to chest bone
	const localAnchors = [];
	const collarY = ( bones.neck ? bones.neck.position.y * preset.collarHeightRatio : 0.18 * H );

	for ( let ix = 0; ix <= segX; ix ++ ) {

		const u = ( ix / segX ) - 0.5;
		// Slight curved collar contour wrapping around back of shoulders
		const archZ = backOffset + Math.abs( u ) * 0.045 * H;
		const archY = collarY - Math.abs( u ) * 0.015 * H;
		localAnchors.push( new Vector3( u * width, archY, archZ ) );

	}

	// Build initial subdivided plane mesh placed directly behind the character in world space
	const geo = new PlaneGeometry( width, length, segX, segY );
	const posAttr = geo.getAttribute( 'position' );
	const cols = segX + 1;

	for ( let iy = 0; iy <= segY; iy ++ ) {

		const vFrac = iy / segY; // 0 = top collar row, 1 = bottom hem

		for ( let ix = 0; ix <= segX; ix ++ ) {

			const vIdx = iy * cols + ix;
			const anchorLocal = localAnchors[ ix ];
			// Drape slightly backward as vFrac increases so initial mesh clears the back cleanly
			_vAnchor.set(
				anchorLocal.x,
				anchorLocal.y - vFrac * length,
				anchorLocal.z - vFrac * 0.08 * H
			).applyMatrix4( anchorBone.matrixWorld );
			posAttr.setXYZ( vIdx, _vAnchor.x, _vAnchor.y, _vAnchor.z );

		}

	}

	posAttr.needsUpdate = true;
	geo.computeVertexNormals();

	const ownedMaterial = ! opts.material;
	const material = opts.material || new MeshStandardMaterial( {
		color: opts.color !== undefined ? opts.color : preset.color,
		roughness: preset.roughness,
		metalness: 0.04,
		side: DoubleSide
	} );

	const mesh = new Mesh( geo, material );
	mesh.name = `Rusty3JS_CFX_${ presetKey }`;
	mesh.castShadow = true;
	mesh.receiveShadow = true;

	const clothWind = opts.wind
		? ( Array.isArray( opts.wind )
			? { direction: opts.wind, strength: Math.hypot( opts.wind[ 0 ], opts.wind[ 1 ], opts.wind[ 2 ] ) || 1.5, turbulence: 0.35 }
			: opts.wind )
		: { direction: [ 0.25, - 0.1, - 1.0 ], strength: 1.8, turbulence: 0.35 };

	const clothBody = new ClothBody( {
		mesh,
		stretchCompliance: opts.stretchCompliance !== undefined ? opts.stretchCompliance : preset.stretchCompliance,
		bendCompliance: opts.bendCompliance !== undefined ? opts.bendCompliance : preset.bendCompliance,
		drag: opts.drag !== undefined ? opts.drag : ( preset.damping * 5.0 ),
		wind: clothWind
	} );

	for ( let ix = 0; ix <= segX; ix ++ ) {

		clothBody.pinToObject( ix, anchorBone, localAnchors[ ix ] );

	}

	world.addCloth( clothBody );

	// Auto-tracking body colliders (torso capsule, pelvis sphere, head sphere)
	const torsoCollider = world.addCapsuleCollider(
		new Vector3( 0, 0.55 * H, 0 ),
		new Vector3( 0, 0.78 * H, 0 ),
		0.092 * H + colliderPad
	);
	const pelvisCollider = world.addSphereCollider(
		new Vector3( 0, 0.50 * H, 0 ),
		0.095 * H + colliderPad
	);
	const headCollider = world.addSphereCollider(
		new Vector3( 0, 0.89 * H, 0 ),
		0.082 * H + colliderPad * 0.5
	);

	function syncAnchors() {

		characterRig.root.updateWorldMatrix( true, true );
		clothBody._syncPinnedAttachments();

		// Sync torso capsule, pelvis sphere, and head sphere colliders to animated bones
		if ( bones.hips && bones.chest ) {

			bones.hips.getWorldPosition( _vA );
			bones.chest.getWorldPosition( _vB );
			torsoCollider.a.copy( _vA );
			torsoCollider.b.copy( _vB );
			pelvisCollider.center.copy( _vA );

		}

		if ( bones.head ) {

			bones.head.getWorldPosition( headCollider.center );

		}

	}

	syncAnchors();

	function step( dt = 1 / 60 ) {

		syncAnchors();
		world.step( dt );

	}

	// Everything the garment reacts to, for the current pose
	function readSurroundings() {

		world._packColliders();

		const pins = clothBody._pinnedAttachments.map( ( pin ) => pin.particleIdx * 3 );

		return [
			world.substeps, Number( world.hasGround ), world.groundY, world.gravity.x, world.gravity.y, world.gravity.z,
			clothBody.stretchCompliance, clothBody.bendCompliance, clothBody.drag, clothBody.friction,
			clothBody._windX, clothBody._windY, clothBody._windZ, clothBody.windTurbulence,
			...world._sphereBuf.subarray( 0, world._sphereCount * 4 ),
			...world._capsuleBuf.subarray( 0, world._capsuleCount * 7 ),
			...world._boxBuf.subarray( 0, world._boxCount * 6 ),
			...pins.flatMap( ( o ) => [ ...clothBody.positions.subarray( o, o + 3 ) ] ), ...clothBody.invMasses
		];

	}

	const isSame = ( a, b ) => a.length === b.length && a.every( ( value, i ) => value === b[ i ] );

	// The state one step before the end of the last evaluate(), so that the next frame of a video does not start at 0 again
	let resume = null;

	/**
	 * Deterministically simulates character motion + attached cloth from `t = 0` up to `timeSeconds`
	 * (resets cloth cleanly and steps fixed `world.fixedDt` intervals, ideal for offline MRQ).
	 *
	 * When a later time follows, only the steps in between are simulated. The result is the same.
	 * After a change to the animation between 0 and now, call `physicsWorld.captureInitialState()` first.
	 *
	 * @param {number} timeSeconds - Target timeline time in seconds.
	 * @param {?function(number): void} [updateCharacterFn=null] - Callback posing the character at time `t`.
	 * @param {(number|{preRollSeconds: number})} [preRoll=0.25] - Optional settling pre-roll at `t = 0`, in seconds.
	 */
	function evaluate( timeSeconds, updateCharacterFn = null, preRoll = 0.25 ) {

		const targetT = Math.max( 0, Number.isFinite( timeSeconds ) ? timeSeconds : 0 );
		const dt = world.fixedDt || ( 1 / 60 );
		const preRollSeconds = typeof preRoll === 'number' ? preRoll : preRoll?.preRollSeconds ?? 0.25;
		const preSteps = Math.max( 0, Math.round( preRollSeconds / dt ) );
		const steps = Math.round( targetT / dt );

		const pose = ( time ) => {

			if ( typeof updateCharacterFn === 'function' ) updateCharacterFn( time );
			syncAnchors();

		};

		const start = () => {

			if ( typeof updateCharacterFn === 'function' ) updateCharacterFn( 0 );
			world.reset();
			syncAnchors();

		};

		start();

		const surroundings = readSurroundings();
		const alone = world.cloths.length === 1 && world.softBodies.length === 0 && world.rigidBodies.length === 0;
		let done = - preSteps;

		if ( resume !== null && alone && resume.done < steps && String( resume.updateCharacterFn ) === String( updateCharacterFn ) &&
			resume.preSteps === preSteps && resume.initial === world._snapshots.get( 0 ) && isSame( resume.start, surroundings ) ) {

			pose( resume.done * dt );

			if ( isSame( resume.end, readSurroundings() ) ) {

				world._restoreSnapshot( resume.state );
				done = resume.done;

			} else {

				start();

			}

		}

		resume = null;

		world._ensureInitialSnapshot();

		// Pre-roll settling at t=0 so cape drapes naturally before motion begins
		for ( ; done < 0; done ++ ) world._advanceSingleFixedStep();

		for ( let s = done + 1; s <= steps; s ++ ) {

			if ( s === steps && alone ) {

				resume = {
					updateCharacterFn, preSteps, initial: world._snapshots.get( 0 ), start: surroundings,
					done: s - 1, end: readSurroundings(), state: world._captureSnapshot( world._currentStep )
				};

			}

			pose( Math.min( targetT, s * dt ) );
			world._advanceSingleFixedStep();

		}

		world._syncAllVisuals();

	}

	function dispose() {

		if ( ownsWorld ) {

			world.dispose();

		} else {

			world.removeCloth( clothBody );

		}

		geo.dispose();
		if ( ownedMaterial ) material.dispose();

	}

	return {
		preset: presetKey,
		mesh,
		clothBody,
		physicsWorld: world,
		ownsWorld,
		colliders: {
			torso: torsoCollider,
			pelvis: pelvisCollider,
			head: headCollider
		},
		syncAnchors,
		step,
		evaluate,
		dispose
	};

}
