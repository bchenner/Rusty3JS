import {
	BoxGeometry,
	Group,
	Mesh,
	MeshStandardMaterial,
	Object3D,
	PlaneGeometry
} from 'three';

import { Mulberry32 } from './ProceduralScatter.js';

/**
 * Resolves a role-specific material or creates a calibrated fallback `MeshStandardMaterial`.
 *
 * @private
 * @param {Object} materials - Caller material overrides keyed by role.
 * @param {string} role - Architectural role (`'floor'`, `'wall'`, `'ceiling'`, `'trim'`, `'door'`, `'window'`, `'pillar'`, `'stair'`, `'road'`, `'building'`, `'neon'`).
 * @param {Object} defaults - Fallback `MeshStandardMaterial` parameters.
 * @param {Map<string, Material>} cache - Per-build material cache so shared roles share one material.
 * @return {Material} Resolved material.
 */
function _resolveRoleMaterial( materials, role, defaults, cache ) {

	if ( materials && materials[ role ] ) return materials[ role ];
	if ( cache.has( role ) ) return cache.get( role );

	const mat = new MeshStandardMaterial( defaults );
	mat.name = `ArchKit_${ role }`;
	cache.set( role, mat );
	return mat;

}

/**
 * Adds a named `socket_*` `Object3D` anchor compatible with `KitPlacement.snapSocketToSocket()`.
 *
 * @private
 * @param {Object3D} parent - Parent group.
 * @param {string} socketName - Name (auto-prefixed with `'socket_'` if missing).
 * @param {number} x - Local X position.
 * @param {number} y - Local Y position.
 * @param {number} z - Local Z position.
 * @param {number} [rotY=0] - Local Y rotation in radians.
 * @return {Object3D} Created socket anchor.
 */
function _addSocket( parent, socketName, x, y, z, rotY = 0 ) {

	const name = socketName.startsWith( 'socket_' ) ? socketName : `socket_${ socketName }`;
	const socket = new Object3D();
	socket.name = name;
	socket.position.set( x, y, z );
	socket.rotation.y = rotY;
	socket.userData.isSocket = true;
	parent.add( socket );
	return socket;

}

/**
 * Tags a mesh with shadow flags and architectural role metadata for `applyStudioMaterialsByRole()`.
 *
 * @private
 * @param {Mesh} mesh - Target mesh.
 * @param {string} name - Mesh name.
 * @param {string} role - Architectural role.
 * @param {boolean} castShadow - Shadow caster flag.
 * @param {boolean} receiveShadow - Shadow receiver flag.
 * @return {Mesh} Configured mesh.
 */
function _tagMesh( mesh, name, role, castShadow = true, receiveShadow = true ) {

	mesh.name = name;
	mesh.userData.role = role;
	mesh.castShadow = castShadow;
	mesh.receiveShadow = receiveShadow;
	return mesh;

}

/**
 * Builds a single solid architectural wall along local X (`length`) × Y (`height`) × Z (`thickness`),
 * cleanly splitting around rectangular window and door openings without CSG artifacts.
 *
 * @private
 * @param {Object} params - Wall parameters.
 * @return {Group} Wall group with openings, trim frames, mullions, and optional hinged doors.
 */
function _buildWallWithOpenings( {
	name,
	length,
	height,
	thickness,
	openings,
	wallMat,
	trimMat,
	doorMat,
	glassMat,
	addBaseboard,
	addCrown,
	castShadow,
	receiveShadow
} ) {

	const group = new Group();
	group.name = name;
	const halfLen = length * 0.5;

	// Normalize & sort openings left-to-right along local X in [-halfLen, halfLen]
	const sorted = ( openings || [] )
		.map( ( op, idx ) => {

			const w = Math.max( 0.25, Math.min( length - 0.2, op.width || ( op.type === 'door' ? 0.95 : 1.4 ) ) );
			const sill = op.type === 'door' ? 0 : Math.max( 0, op.sill !== undefined ? op.sill : 0.95 );
			const h = Math.max( 0.25, Math.min( height - sill - 0.1, op.height || ( op.type === 'door' ? 2.15 : 1.3 ) ) );
			const center = Math.max( - halfLen + w * 0.5 + 0.08, Math.min( halfLen - w * 0.5 - 0.08, op.offset || 0 ) );

			return {
				type: op.type || 'window',
				index: idx,
				left: center - w * 0.5,
				right: center + w * 0.5,
				center,
				width: w,
				sill,
				top: sill + h,
				height: h,
				openAngle: op.openAngle !== undefined ? op.openAngle : 0.35
			};

		} )
		.sort( ( a, b ) => a.left - b.left );

	// Filter any overlapping openings cleanly
	const valid = [];
	let cursorX = - halfLen;

	for ( let i = 0; i < sorted.length; i ++ ) {

		const op = sorted[ i ];
		if ( op.left < cursorX + 0.05 ) continue;
		valid.push( op );
		cursorX = op.right;

	}

	const addSegment = ( segName, x0, x1, y0, y1 ) => {

		const segW = x1 - x0;
		const segH = y1 - y0;
		if ( segW <= 0.01 || segH <= 0.01 ) return;

		const mesh = new Mesh( new BoxGeometry( segW, segH, thickness ), wallMat );
		mesh.position.set( ( x0 + x1 ) * 0.5, ( y0 + y1 ) * 0.5, 0 );
		_tagMesh( mesh, segName, 'wall', castShadow, receiveShadow );
		group.add( mesh );

	};

	const addBaseboardStrip = ( stripName, x0, x1 ) => {

		const segW = x1 - x0;
		if ( ! addBaseboard || segW <= 0.05 ) return;

		// The ends stand out a bit, or they flicker in the plane of the end of the wall
		const bb = new Mesh( new BoxGeometry( segW + 0.004, 0.11, thickness + 0.03 ), trimMat );
		bb.position.set( ( x0 + x1 ) * 0.5, 0.055, 0 );
		_tagMesh( bb, stripName, 'trim', castShadow, receiveShadow );
		group.add( bb );

	};

	let x = - halfLen;

	for ( let i = 0; i < valid.length; i ++ ) {

		const op = valid[ i ];

		// Full-height solid pillar left of opening
		addSegment( `${ name }_Left_${ i }`, x, op.left, 0, height );
		addBaseboardStrip( `${ name }_Baseboard_${ i }`, x, op.left );

		// Under-window apron
		if ( op.sill > 0.01 ) {

			addSegment( `${ name }_Apron_${ i }`, op.left, op.right, 0, op.sill );
			addBaseboardStrip( `${ name }_BaseboardApron_${ i }`, op.left, op.right );

		}

		// Lintel above opening
		if ( height - op.top > 0.01 ) {

			addSegment( `${ name }_Lintel_${ i }`, op.left, op.right, op.top, height );

		}

		// Recessed architectural frame around opening
		const frameDepth = thickness + 0.035;
		const frameThick = 0.055;

		const jambL = new Mesh( new BoxGeometry( frameThick, op.height, frameDepth ), trimMat );
		jambL.position.set( op.left + frameThick * 0.5, op.sill + op.height * 0.5, 0 );
		_tagMesh( jambL, `${ name }_${ op.type }JambL_${ i }`, 'trim', castShadow, receiveShadow );
		group.add( jambL );

		const jambR = new Mesh( new BoxGeometry( frameThick, op.height, frameDepth ), trimMat );
		jambR.position.set( op.right - frameThick * 0.5, op.sill + op.height * 0.5, 0 );
		_tagMesh( jambR, `${ name }_${ op.type }JambR_${ i }`, 'trim', castShadow, receiveShadow );
		group.add( jambR );

		const header = new Mesh( new BoxGeometry( op.width + frameThick, frameThick, frameDepth ), trimMat );
		header.position.set( op.center, op.top - frameThick * 0.5, 0 );
		_tagMesh( header, `${ name }_${ op.type }Header_${ i }`, 'trim', castShadow, receiveShadow );
		group.add( header );

		if ( op.type === 'window' ) {

			const sillMesh = new Mesh( new BoxGeometry( op.width + 0.08, 0.05, frameDepth + 0.05 ), trimMat );
			sillMesh.position.set( op.center, op.sill + 0.025, 0 );
			_tagMesh( sillMesh, `${ name }_WindowSill_${ i }`, 'trim', castShadow, receiveShadow );
			group.add( sillMesh );

			// Center mullion cross + subtle glass pane
			const mullionV = new Mesh( new BoxGeometry( 0.035, op.height - frameThick * 2, 0.04 ), trimMat );
			mullionV.position.set( op.center, op.sill + op.height * 0.5, 0 );
			_tagMesh( mullionV, `${ name }_WindowMullionV_${ i }`, 'trim', castShadow, receiveShadow );
			group.add( mullionV );

			const pane = new Mesh( new PlaneGeometry( op.width - frameThick * 2, op.height - frameThick * 2 ), glassMat );
			pane.position.set( op.center, op.sill + op.height * 0.5, 0 );
			_tagMesh( pane, `${ name }_WindowGlass_${ i }`, 'window', false, false );
			group.add( pane );

			_addSocket( group, `socket_${ name.toLowerCase() }_window_${ i }`, op.center, op.sill + op.height * 0.5, thickness * 0.5 + 0.02, 0 );

		} else if ( op.type === 'door' ) {

			// Hinged swinging door leaf pivoting cleanly from left jamb
			const hinge = new Group();
			hinge.name = `${ name }_DoorHinge_${ i }`;
			hinge.position.set( op.left + frameThick, 0, 0 );
			hinge.rotation.y = op.openAngle;

			const leafW = Math.max( 0.2, op.width - frameThick * 2 );
			const leafH = Math.max( 0.2, op.height - frameThick );
			const leaf = new Mesh( new BoxGeometry( leafW, leafH, 0.045 ), doorMat );
			leaf.position.set( leafW * 0.5, leafH * 0.5, 0 );
			_tagMesh( leaf, `${ name }_DoorLeaf_${ i }`, 'door', castShadow, receiveShadow );
			hinge.add( leaf );
			group.add( hinge );

			_addSocket( group, `socket_${ name.toLowerCase() }_door_${ i }`, op.center, 0, 0, 0 );

		}

		x = op.right;

	}

	// Trailing solid wall right of final opening
	addSegment( `${ name }_Tail`, x, halfLen, 0, height );
	addBaseboardStrip( `${ name }_BaseboardTail`, x, halfLen );

	// Full-span crown molding at ceiling line
	if ( addCrown ) {

		const crown = new Mesh( new BoxGeometry( length + 0.004, 0.08, thickness + 0.04 ), trimMat );
		crown.position.set( 0, height - 0.038, 0 );
		_tagMesh( crown, `${ name }_Crown`, 'trim', castShadow, receiveShadow );
		group.add( crown );

	}

	return group;

}

/**
 * Builds a modular architectural room with real CSG-free window & door openings,
 * baseboards, crown molding, hinged doors, soundstage fourth-wall omission, and
 * `KitPlacement`-compatible `socket_*` anchors.
 *
 * @param {Object} [options={}] - Room dimensions, openings, trim, and material overrides.
 * @param {string} [options.name='StudioRoom'] - Root group name.
 * @param {number} [options.width=7.0] - Interior width along X in meters.
 * @param {number} [options.depth=6.0] - Interior depth along Z in meters.
 * @param {number} [options.height=3.4] - Ceiling height along Y in meters.
 * @param {number} [options.wallThickness=0.22] - Wall thickness in meters.
 * @param {Array<Object>} [options.windows] - Window specs `{ wall: 'north'|'south'|'east'|'west', offset, width, height, sill }`.
 * @param {Array<Object>} [options.doors] - Door specs `{ wall: 'north'|'south'|'east'|'west', offset, width, height, openAngle }`.
 * @param {Array<string>} [options.omitWalls=['south']] - Wall sides omitted for camera clearance (e.g. soundstage open 4th wall).
 * @param {boolean} [options.ceiling=true] - Include ceiling slab.
 * @param {boolean} [options.baseboard=true] - Include baseboard moldings.
 * @param {boolean} [options.crownMolding=true] - Include crown moldings.
 * @param {Object} [options.materials] - Optional role material map `{ floor, wall, ceiling, trim, door, window }`.
 * @param {boolean} [options.castShadow=true] - Shadow caster flag for solid architecture.
 * @param {boolean} [options.receiveShadow=true] - Shadow receiver flag for solid architecture.
 * @return {Group} Assembled architectural room group.
 */
export function buildRoom( options = {} ) {

	const name = options.name || 'StudioRoom';
	const width = Math.max( 1.5, options.width !== undefined ? options.width : 7.0 );
	const depth = Math.max( 1.5, options.depth !== undefined ? options.depth : 6.0 );
	const height = Math.max( 2.0, options.height !== undefined ? options.height : 3.4 );
	const wallThickness = Math.max( 0.08, options.wallThickness !== undefined ? options.wallThickness : 0.22 );
	const omitSet = new Set( ( options.omitWalls !== undefined ? options.omitWalls : [ 'south' ] ).map( ( w ) => String( w ).toLowerCase() ) );
	const includeCeiling = options.ceiling !== undefined ? options.ceiling : true;
	const addBaseboard = options.baseboard !== undefined ? options.baseboard : true;
	const addCrown = options.crownMolding !== undefined ? options.crownMolding : true;
	const castShadow = options.castShadow !== undefined ? options.castShadow : true;
	const receiveShadow = options.receiveShadow !== undefined ? options.receiveShadow : true;
	const materials = options.materials || {};
	const cache = new Map();

	const floorMat = _resolveRoleMaterial( materials, 'floor', { color: 0x7b5c42, roughness: 0.42, metalness: 0.0 }, cache );
	const wallMat = _resolveRoleMaterial( materials, 'wall', { color: 0xded8ce, roughness: 0.86, metalness: 0.0 }, cache );
	const ceilingMat = _resolveRoleMaterial( materials, 'ceiling', { color: 0xe8e6e0, roughness: 0.9, metalness: 0.0 }, cache );
	const trimMat = _resolveRoleMaterial( materials, 'trim', { color: 0xf0ede6, roughness: 0.55, metalness: 0.0 }, cache );
	const doorMat = _resolveRoleMaterial( materials, 'door', { color: 0x6b4528, roughness: 0.48, metalness: 0.0 }, cache );
	const glassMat = _resolveRoleMaterial( materials, 'window', { color: 0xd8eef8, roughness: 0.12, metalness: 0.05, transparent: true, opacity: 0.28 }, cache );

	const root = new Group();
	root.name = name;
	root.userData.architecturalKit = { kind: 'room', width, depth, height, wallThickness };

	// Floor slab (top surface strictly at Y = 0 so FootLockConstraint & snapToSurface align effortlessly!)
	const floor = new Mesh( new BoxGeometry( width + wallThickness * 2, 0.16, depth + wallThickness * 2 ), floorMat );
	floor.position.set( 0, - 0.08, 0 );
	_tagMesh( floor, 'Floor', 'floor', false, receiveShadow );
	root.add( floor );

	// Optional ceiling slab
	if ( includeCeiling ) {

		const ceiling = new Mesh( new BoxGeometry( width + wallThickness * 2, 0.16, depth + wallThickness * 2 ), ceilingMat );
		ceiling.position.set( 0, height + 0.08, 0 );
		_tagMesh( ceiling, 'Ceiling', 'ceiling', castShadow, receiveShadow );
		root.add( ceiling );

	}

	// Group windows & doors by wall side
	const openingsByWall = { north: [], south: [], east: [], west: [] };
	const rawWindows = options.windows !== undefined
		? options.windows
		: [ { wall: 'west', offset: 0, width: 1.8, height: 1.4, sill: 0.95 } ];
	const rawDoors = options.doors !== undefined
		? options.doors
		: [ { wall: 'east', offset: - 0.6, width: 0.96, height: 2.15, openAngle: 0.45 } ];

	for ( let i = 0; i < rawWindows.length; i ++ ) {

		const w = rawWindows[ i ];
		const side = String( w.wall || 'north' ).toLowerCase();
		if ( openingsByWall[ side ] ) openingsByWall[ side ].push( { ...w, type: 'window' } );

	}

	for ( let i = 0; i < rawDoors.length; i ++ ) {

		const d = rawDoors[ i ];
		const side = String( d.wall || 'east' ).toLowerCase();
		if ( openingsByWall[ side ] ) openingsByWall[ side ].push( { ...d, type: 'door' } );

	}

	const wallSpecs = [
		{ side: 'north', name: 'Wall_North', len: width + wallThickness * 2, x: 0, z: - ( depth + wallThickness ) * 0.5, rotY: 0 },
		{ side: 'south', name: 'Wall_South', len: width + wallThickness * 2, x: 0, z: ( depth + wallThickness ) * 0.5, rotY: Math.PI },
		{ side: 'east', name: 'Wall_East', len: depth, x: ( width + wallThickness ) * 0.5, z: 0, rotY: - Math.PI * 0.5 },
		{ side: 'west', name: 'Wall_West', len: depth, x: - ( width + wallThickness ) * 0.5, z: 0, rotY: Math.PI * 0.5 }
	];

	for ( let i = 0; i < wallSpecs.length; i ++ ) {

		const spec = wallSpecs[ i ];
		if ( omitSet.has( spec.side ) ) continue;

		const wallGroup = _buildWallWithOpenings( {
			name: spec.name,
			length: spec.len,
			height,
			thickness: wallThickness,
			openings: openingsByWall[ spec.side ],
			wallMat,
			trimMat,
			doorMat,
			glassMat,
			addBaseboard,
			addCrown,
			castShadow,
			receiveShadow
		} );
		wallGroup.position.set( spec.x, 0, spec.z );
		wallGroup.rotation.y = spec.rotY;
		root.add( wallGroup );

	}

	// Standardized KitPlacement sockets
	_addSocket( root, 'socket_center', 0, 0, 0, 0 );
	_addSocket( root, 'socket_ceiling_light', 0, height - 0.05, 0, 0 );
	_addSocket( root, 'socket_north', 0, 0, - depth * 0.5, 0 );
	_addSocket( root, 'socket_south', 0, 0, depth * 0.5, Math.PI );
	_addSocket( root, 'socket_east', width * 0.5, 0, 0, - Math.PI * 0.5 );
	_addSocket( root, 'socket_west', - width * 0.5, 0, 0, Math.PI * 0.5 );

	return root;

}

/**
 * Builds a repeating architectural colonnade / hallway with pillars, overhead beams,
 * optional neon accent strips, and end sockets for snapping to rooms via `KitPlacement`.
 *
 * @param {Object} [options={}] - Corridor configuration.
 * @param {string} [options.name='StudioCorridor'] - Root group name.
 * @param {number} [options.segments=5] - Number of repeating bays.
 * @param {number} [options.segmentLength=3.5] - Depth of each bay along Z in meters.
 * @param {number} [options.width=5.4] - Clear width between pillars along X.
 * @param {number} [options.height=4.4] - Bay height along Y.
 * @param {boolean} [options.neonStrips=true] - Include emissive architectural accent strips on pillars.
 * @param {Object} [options.materials] - Optional role material overrides `{ floor, pillar, ceiling, neon }`.
 * @return {Group} Assembled corridor group.
 */
export function buildCorridor( options = {} ) {

	const name = options.name || 'StudioCorridor';
	const segments = Math.max( 1, Math.round( options.segments !== undefined ? options.segments : 5 ) );
	const segmentLength = Math.max( 1.5, options.segmentLength !== undefined ? options.segmentLength : 3.5 );
	const width = Math.max( 2.0, options.width !== undefined ? options.width : 5.4 );
	const height = Math.max( 2.4, options.height !== undefined ? options.height : 4.4 );
	const neonStrips = options.neonStrips !== undefined ? options.neonStrips : true;
	const materials = options.materials || {};
	const cache = new Map();

	const floorMat = _resolveRoleMaterial( materials, 'floor', { color: 0x262a32, roughness: 0.26, metalness: 0.12 }, cache );
	const pillarMat = _resolveRoleMaterial( materials, 'pillar', { color: 0x4b515c, roughness: 0.72, metalness: 0.08 }, cache );
	const neonMat = _resolveRoleMaterial( materials, 'neon', { color: 0x000000, emissive: 0x56dcff, emissiveIntensity: 5.5 }, cache );

	const totalLen = segments * segmentLength;
	const root = new Group();
	root.name = name;
	root.userData.architecturalKit = { kind: 'corridor', segments, segmentLength, width, height, totalLen };

	const floor = new Mesh( new BoxGeometry( width + 1.6, 0.16, totalLen ), floorMat );
	floor.position.set( 0, - 0.08, - totalLen * 0.5 );
	_tagMesh( floor, 'CorridorFloor', 'floor', false, true );
	root.add( floor );

	const pillarGeo = new BoxGeometry( 0.52, height, 0.52 );
	const beamGeo = new BoxGeometry( width + 1.1, 0.42, 0.52 );
	const stripGeo = new BoxGeometry( 0.08, height * 0.52, 0.08 );

	for ( let i = 0; i <= segments; i ++ ) {

		const z = - i * segmentLength;

		for ( const side of [ - 1, 1 ] ) {

			const p = new Mesh( pillarGeo, pillarMat );
			p.position.set( side * ( width * 0.5 + 0.26 ), height * 0.5, z );
			_tagMesh( p, `Pillar_${ i }_${ side < 0 ? 'L' : 'R' }`, 'pillar', true, true );
			root.add( p );

			if ( neonStrips ) {

				const strip = new Mesh( stripGeo, neonMat );
				strip.position.set( side * ( width * 0.5 - 0.02 ), height * 0.52, z );
				_tagMesh( strip, `NeonStrip_${ i }_${ side < 0 ? 'L' : 'R' }`, 'neon', false, false );
				root.add( strip );

			}

		}

		const beam = new Mesh( beamGeo, pillarMat );
		beam.position.set( 0, height - 0.21, z );
		_tagMesh( beam, `Beam_${ i }`, 'ceiling', true, true );
		root.add( beam );

	}

	_addSocket( root, 'socket_start', 0, 0, 0, Math.PI );
	_addSocket( root, 'socket_end', 0, 0, - totalLen, 0 );

	return root;

}

/**
 * Builds a clean architectural staircase with steps, stringers, optional handrails,
 * and `socket_bottom` / `socket_top` snap anchors.
 *
 * @param {Object} [options={}] - Staircase configuration.
 * @param {string} [options.name='StudioStaircase'] - Root group name.
 * @param {number} [options.steps=12] - Number of stair risers.
 * @param {number} [options.width=1.4] - Stair width along X.
 * @param {number} [options.stepRise=0.18] - Vertical rise per step along Y.
 * @param {number} [options.stepRun=0.28] - Horizontal tread depth per step along -Z.
 * @param {boolean} [options.handrails=true] - Include side handrail posts and top rails.
 * @param {Object} [options.materials] - Optional role material overrides `{ stair, trim }`.
 * @return {Group} Assembled staircase group.
 */
export function buildStaircase( options = {} ) {

	const name = options.name || 'StudioStaircase';
	const steps = Math.max( 2, Math.round( options.steps !== undefined ? options.steps : 12 ) );
	const width = Math.max( 0.6, options.width !== undefined ? options.width : 1.4 );
	const stepRise = Math.max( 0.1, options.stepRise !== undefined ? options.stepRise : 0.18 );
	const stepRun = Math.max( 0.16, options.stepRun !== undefined ? options.stepRun : 0.28 );
	const handrails = options.handrails !== undefined ? options.handrails : true;
	const materials = options.materials || {};
	const cache = new Map();

	const stairMat = _resolveRoleMaterial( materials, 'stair', { color: 0x8a8e96, roughness: 0.55, metalness: 0.05 }, cache );
	const trimMat = _resolveRoleMaterial( materials, 'trim', { color: 0xc2c8d0, roughness: 0.28, metalness: 0.82 }, cache );

	const root = new Group();
	root.name = name;
	const totalRise = steps * stepRise;
	const totalRun = steps * stepRun;
	root.userData.architecturalKit = { kind: 'staircase', steps, width, stepRise, stepRun, totalRise, totalRun };

	for ( let i = 0; i < steps; i ++ ) {

		const h = ( i + 1 ) * stepRise;
		const stepMesh = new Mesh( new BoxGeometry( width, h, stepRun ), stairMat );
		stepMesh.position.set( 0, h * 0.5, - ( i + 0.5 ) * stepRun );
		_tagMesh( stepMesh, `Step_${ i }`, 'stair', true, true );
		root.add( stepMesh );

	}

	if ( handrails ) {

		const railLen = Math.hypot( totalRise, totalRun );
		const pitch = Math.atan2( totalRise, totalRun );

		for ( const side of [ - 1, 1 ] ) {

			const x = side * ( width * 0.5 - 0.04 );

			const postBottom = new Mesh( new BoxGeometry( 0.05, 0.92, 0.05 ), trimMat );
			postBottom.position.set( x, 0.46, - stepRun * 0.5 );
			_tagMesh( postBottom, `RailPostBottom_${ side < 0 ? 'L' : 'R' }`, 'trim', true, true );
			root.add( postBottom );

			const postTop = new Mesh( new BoxGeometry( 0.05, 0.92, 0.05 ), trimMat );
			postTop.position.set( x, totalRise + 0.46, - totalRun + stepRun * 0.5 );
			_tagMesh( postTop, `RailPostTop_${ side < 0 ? 'L' : 'R' }`, 'trim', true, true );
			root.add( postTop );

			const rail = new Mesh( new BoxGeometry( 0.055, 0.055, railLen ), trimMat );
			rail.position.set( x, totalRise * 0.5 + 0.92, - totalRun * 0.5 );
			rail.rotation.x = pitch;
			_tagMesh( rail, `Handrail_${ side < 0 ? 'L' : 'R' }`, 'trim', true, true );
			root.add( rail );

		}

	}

	_addSocket( root, 'socket_bottom', 0, 0, 0, Math.PI );
	_addSocket( root, 'socket_top', 0, totalRise, - totalRun, 0 );

	return root;

}

/**
 * Builds a deterministic seeded exterior city street block with roadway, sidewalks,
 * varied-height architectural buildings, and emissive window bands for exterior / noir shots.
 *
 * @param {Object} [options={}] - City block configuration.
 * @param {string} [options.name='StudioCityBlock'] - Root group name.
 * @param {number} [options.length=40] - Street length along Z in meters.
 * @param {number} [options.streetWidth=9.0] - Roadway width along X.
 * @param {number} [options.buildingsPerSide=6] - Number of buildings along each side of the street.
 * @param {number} [options.minHeight=6.0] - Minimum building height.
 * @param {number} [options.maxHeight=22.0] - Maximum building height.
 * @param {number|string} [options.seed=2049] - Deterministic PRNG seed.
 * @param {Object} [options.materials] - Optional role material overrides `{ road, sidewalk, building, neon }`.
 * @return {Group} Assembled city block group.
 */
export function buildCityBlock( options = {} ) {

	const name = options.name || 'StudioCityBlock';
	const length = Math.max( 12, options.length !== undefined ? options.length : 40 );
	const streetWidth = Math.max( 4, options.streetWidth !== undefined ? options.streetWidth : 9.0 );
	const buildingsPerSide = Math.max( 2, Math.round( options.buildingsPerSide !== undefined ? options.buildingsPerSide : 6 ) );
	const minHeight = Math.max( 3, options.minHeight !== undefined ? options.minHeight : 6.0 );
	const maxHeight = Math.max( minHeight + 1, options.maxHeight !== undefined ? options.maxHeight : 22.0 );
	const rng = new Mulberry32( options.seed !== undefined ? options.seed : 2049 );
	const materials = options.materials || {};
	const cache = new Map();

	const roadMat = _resolveRoleMaterial( materials, 'road', { color: 0x202329, roughness: 0.35, metalness: 0.08 }, cache );
	const sidewalkMat = _resolveRoleMaterial( materials, 'sidewalk', { color: 0x585d66, roughness: 0.78, metalness: 0.0 }, cache );
	const buildingMat = _resolveRoleMaterial( materials, 'building', { color: 0x353b46, roughness: 0.75, metalness: 0.1 }, cache );
	const neonCyan = _resolveRoleMaterial( materials, 'neon', { color: 0x000000, emissive: 0x4ad8ff, emissiveIntensity: 5.5 }, cache );
	const neonWarm = _resolveRoleMaterial( materials, 'neonWarm', { color: 0x000000, emissive: 0xffa84c, emissiveIntensity: 5.0 }, cache );

	const root = new Group();
	root.name = name;
	root.userData.architecturalKit = { kind: 'cityBlock', length, streetWidth, buildingsPerSide };

	const road = new Mesh( new BoxGeometry( streetWidth, 0.16, length ), roadMat );
	road.position.set( 0, - 0.08, 0 );
	_tagMesh( road, 'StreetRoad', 'road', false, true );
	root.add( road );

	const sidewalkW = 2.4;

	for ( const side of [ - 1, 1 ] ) {

		const sw = new Mesh( new BoxGeometry( sidewalkW, 0.16, length ), sidewalkMat );
		sw.position.set( side * ( streetWidth * 0.5 + sidewalkW * 0.5 ), 0.04, 0 );
		_tagMesh( sw, `Sidewalk_${ side < 0 ? 'W' : 'E' }`, 'sidewalk', true, true );
		root.add( sw );

	}

	const slotLen = length / buildingsPerSide;

	for ( const side of [ - 1, 1 ] ) {

		for ( let i = 0; i < buildingsPerSide; i ++ ) {

			const bDepth = slotLen * ( 0.78 + rng.next() * 0.16 );
			const bWidth = 5.0 + rng.next() * 4.5;
			const bHeight = minHeight + rng.next() * ( maxHeight - minHeight );
			const z = - length * 0.5 + ( i + 0.5 ) * slotLen;
			const x = side * ( streetWidth * 0.5 + sidewalkW + bWidth * 0.5 + 0.15 );

			const bldg = new Mesh( new BoxGeometry( bWidth, bHeight, bDepth ), buildingMat );
			bldg.position.set( x, bHeight * 0.5, z );
			_tagMesh( bldg, `Building_${ side < 0 ? 'W' : 'E' }_${ i }`, 'building', true, true );
			root.add( bldg );

			// Subtle architectural signage / lit facade strip facing the street
			const signMat = ( i + ( side > 0 ? 1 : 0 ) ) % 2 === 0 ? neonCyan : neonWarm;
			const signH = 0.22 + rng.next() * 0.35;
			const signY = 3.2 + rng.next() * Math.max( 1.5, bHeight * 0.45 );
			const sign = new Mesh( new BoxGeometry( 0.12, signH, bDepth * 0.55 ), signMat );
			sign.position.set( x - side * ( bWidth * 0.5 + 0.06 ), signY, z );
			_tagMesh( sign, `FacadeNeon_${ side < 0 ? 'W' : 'E' }_${ i }`, 'neon', false, false );
			root.add( sign );

		}

	}

	_addSocket( root, 'socket_street_start', 0, 0, length * 0.5, 0 );
	_addSocket( root, 'socket_street_end', 0, 0, - length * 0.5, 0 );
	_addSocket( root, 'socket_street_center', 0, 0, 0, 0 );

	return root;

}

const ArchitecturalKit = {
	buildRoom,
	buildCorridor,
	buildStaircase,
	buildCityBlock
};

export { ArchitecturalKit };
export default ArchitecturalKit;
