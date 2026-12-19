/**
 * Bidirectional adapter between `greybox-three` set JSON (Z-up metres, bottom-centre blocks,
 * sRGB shade/rgb, key/practical/fill lights, staging marks) and Three.js `Group` + `SceneLayer`.
 *
 * Coordinate contract (matches `greybox-three/SCHEMA.md` & `src/engine.js`):
 * - Greybox `[ x, y, z ]` (Z up, yaw 0 = facing -Y) -> Three.js `( x, z, - y )` (Y up, yaw 0 = facing +Z)
 * - Block `pos` is the bottom-centre of the block; `size` is `[ widthX, depthY, heightZ ]` before `yaw`.
 * - Colors (`shade`, `rgb`, `world_color`, `lights[].color`) are sRGB `[0..1]`.
 *
 * @module GreyboxSetAdapter
 */

import {
	Box3,
	BoxGeometry,
	CapsuleGeometry,
	Color,
	CylinderGeometry,
	DirectionalLight,
	Euler,
	Group,
	HemisphereLight,
	Mesh,
	MeshBasicMaterial,
	MeshStandardMaterial,
	Object3D,
	PlaneGeometry,
	PointLight,
	SphereGeometry,
	SpotLight,
	SRGBColorSpace,
	Vector3
} from 'three';

import { SceneLayer } from './SceneLayer.js';

const DEG = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

const TOD_FACTORS = {
	day: [ 2.7, 0.95 ],
	dusk: [ 2.1, 0.6 ],
	night: [ 1.5, 0.32 ],
	dawn: [ 2.0, 0.6 ]
};

const _v1 = /*@__PURE__*/ new Vector3();
const _v2 = /*@__PURE__*/ new Vector3();
const _euler = /*@__PURE__*/ new Euler();
const _box3 = /*@__PURE__*/ new Box3();
const _color = /*@__PURE__*/ new Color();
const _rgbOut = { r: 0, g: 0, b: 0 };

function _round3( n ) {

	const v = Math.round( n * 1000 ) / 1000;
	return v === 0 ? 0 : v;

}

function _clamp( v, min, max ) {

	return Math.max( min, Math.min( max, v ) );

}

/**
 * Converts a greybox Z-up coordinate `[ x, y, z ]` into a Three.js Y-up `Vector3( x, z, -y )`.
 *
 * @param {Array<number>} point - Greybox `[ x, y, z ]` tuple (`z` defaults to `0`).
 * @param {Vector3} [target] - Optional destination `Vector3`.
 * @return {Vector3} Converted Three.js position.
 */
function greyboxToThree( point, target = new Vector3() ) {

	const x = Number( point[ 0 ] ) || 0;
	const y = Number( point[ 1 ] ) || 0;
	const z = point.length > 2 ? ( Number( point[ 2 ] ) || 0 ) : 0;
	const tz = - y;

	return target.set( x, z, tz === 0 ? 0 : tz );

}

/**
 * Converts a Three.js Y-up `Vector3` into a greybox Z-up `[ x, y, z ]` coordinate tuple.
 *
 * @param {Vector3} vec - Three.js position vector.
 * @return {Array<number>} Greybox `[ x, y, z ]` tuple rounded to 3 decimal places.
 */
function threeToGreybox( vec ) {

	return [ _round3( vec.x ), _round3( - vec.z ), _round3( vec.y ) ];

}

function _colorFromSpec( spec, defaultShade = 0.62 ) {

	const c = new Color();

	if ( spec && Array.isArray( spec.rgb ) ) {

		c.setRGB( spec.rgb[ 0 ], spec.rgb[ 1 ], spec.rgb[ 2 ], SRGBColorSpace );

	} else if ( spec && Array.isArray( spec.color ) ) {

		c.setRGB( spec.color[ 0 ], spec.color[ 1 ], spec.color[ 2 ], SRGBColorSpace );

	} else {

		const s = spec && spec.shade !== undefined && spec.shade !== null ? spec.shade : defaultShade;
		c.setRGB( s, s, s, SRGBColorSpace );

	}

	return c;

}

function _colorToSRGBTuple( color ) {

	color.getRGB( _rgbOut, SRGBColorSpace );
	return [ _round3( _rgbOut.r ), _round3( _rgbOut.g ), _round3( _rgbOut.b ) ];

}

function _buildBlockGeometry( shape, size ) {

	const dims = size || [ 1, 1, 1 ];
	const w = dims[ 0 ];
	const d = dims[ 1 ];
	const h = dims[ 2 ];
	let g;

	if ( shape === 'cylinder' ) {

		g = new CylinderGeometry( 0.5, 0.5, 1, 32 );
		g.scale( w, h, d );
		g.translate( 0, h / 2, 0 );

	} else if ( shape === 'sphere' ) {

		g = new SphereGeometry( 0.5, 32, 20 );
		g.scale( w, h, d );
		g.translate( 0, h / 2, 0 );

	} else if ( shape === 'capsule' ) {

		const threeDims = [ w, h, d ];
		const longest = Math.max( threeDims[ 0 ], threeDims[ 1 ], threeDims[ 2 ] );
		const axis = threeDims.indexOf( longest );
		const minor = Math.min(
			...threeDims.filter( ( _, idx ) => idx !== axis )
		);
		const radius = Math.max( 0.005, minor / 2 );

		g = new CapsuleGeometry( radius, Math.max( longest - 2 * radius, 0.001 ), 8, 20 );

		if ( axis === 0 ) g.rotateZ( Math.PI / 2 );
		else if ( axis === 2 ) g.rotateX( Math.PI / 2 );

		g.computeBoundingBox();
		g.translate( 0, - g.boundingBox.min.y, 0 );

	} else if ( shape === 'plane' ) {

		const thickness = 0.01;
		const minDim = Math.min( w, d, h );
		const bw = minDim === w ? thickness : w;
		const bh = minDim === h ? thickness : h;
		const bd = minDim === d ? thickness : d;

		g = new BoxGeometry( bw, bh, bd );
		g.translate( 0, bh / 2, 0 );

	} else {

		const bh = Math.max( h, 0.005 );
		g = new BoxGeometry( w, bh, d );
		g.translate( 0, bh / 2, 0 );

	}

	g.computeBoundingBox();
	return g;

}

function _isGrayscale( rgb ) {

	return Math.abs( rgb[ 0 ] - rgb[ 1 ] ) <= 0.002 && Math.abs( rgb[ 1 ] - rgb[ 2 ] ) <= 0.002;

}

/**
 * Parses a `greybox-three` set JSON object (or JSON string) into a Three.js `Group`,
 * a matching `SceneLayer` capturing baseline block and light opinions, and structured `metadata`.
 *
 * @param {Object|string} json - Greybox set JSON object or JSON string (matching `example_room.json`).
 * @param {Object} [options={}] - Import options.
 * @param {string} [options.timeOfDay='day'] - Lighting preset (`'day'`, `'dusk'`, `'night'`, `'dawn'`).
 * @param {boolean} [options.includeAmbientLight=false] - Also add greybox's procedural `HemisphereLight`.
 * @param {boolean} [options.includePracticalBulbs=false] - Also add visual bulb spheres on practical lights.
 * @param {string} [options.layerName] - Optional name for the generated `SceneLayer`.
 * @return {{ group: Group, layer: SceneLayer, metadata: Object }} Imported Three.js group, baseline layer, and metadata.
 */
function fromGreyboxJSON( json, options = {} ) {

	const data = typeof json === 'string' ? JSON.parse( json ) : ( json || {} );
	const setName = data.name || 'greybox_set';
	const group = new Group();
	group.name = setName;

	const worldColorTuple = Array.isArray( data.world_color ) ? data.world_color.slice( 0, 3 ) : [ 0.55, 0.57, 0.6 ];
	const worldColor = _colorFromSpec( { rgb: worldColorTuple } );

	group.userData.greybox = {
		kind: 'set',
		name: setName,
		description: data.description,
		world_color: worldColorTuple,
		fog: data.fog,
		fill_level: data.fill_level
	};

	const layer = new SceneLayer( options.layerName || setName );
	const bounds = new Box3();
	const blocks = Array.isArray( data.blocks ) ? data.blocks : [];

	// 1. Blocks
	for ( let i = 0; i < blocks.length; i ++ ) {

		const b = blocks[ i ];
		const shape = b.shape || 'box';
		const size = Array.isArray( b.size ) ? [ b.size[ 0 ], b.size[ 1 ], b.size[ 2 ] ] : [ 1, 1, 1 ];
		const geometry = _buildBlockGeometry( shape, size );
		const color = _colorFromSpec( b, 0.62 );
		const roughness = Array.isArray( b.rgb ) ? 0.7 : 0.92;
		const emitVal = b.emit !== undefined ? b.emit : ( b.emissive !== undefined ? b.emissive : 0 );

		const material = new MeshStandardMaterial( {
			color,
			roughness,
			metalness: 0
		} );

		if ( emitVal ) {

			material.emissive.copy( color );
			material.emissiveIntensity = typeof emitVal === 'number' ? emitVal : 0.8;

		}

		const mesh = new Mesh( geometry, material );
		mesh.name = b.name || `Block_${ i }`;

		greyboxToThree( b.pos || [ 0, 0, 0 ], mesh.position );
		mesh.rotation.order = 'YXZ';

		const rot = Array.isArray( b.rot ) ? b.rot : [ 0, 0 ];
		const yawDeg = b.yaw || 0;
		mesh.rotation.set( ( rot[ 0 ] || 0 ) * DEG, yawDeg * DEG, - ( rot[ 1 ] || 0 ) * DEG );

		const h = size[ 2 ];
		const collide = b.collide !== undefined ? Boolean( b.collide ) : h > 0.3;

		mesh.castShadow = b.shadow !== false;
		mesh.receiveShadow = true;

		mesh.userData = {
			block: mesh.name,
			collide,
			greybox: {
				kind: 'block',
				shape,
				size: size.slice(),
				usedRgb: Array.isArray( b.rgb ),
				shade: b.shade,
				rgb: Array.isArray( b.rgb ) ? b.rgb.slice( 0, 3 ) : undefined,
				emit: b.emit !== undefined ? b.emit : b.emissive,
				shadow: b.shadow,
				collide,
				hadExplicitCollide: b.collide !== undefined,
				key: b.key
			}
		};

		if ( b.key !== undefined ) mesh.userData.key = b.key;

		group.add( mesh );
		mesh.updateMatrixWorld( true );

		if ( Math.max( size[ 0 ], size[ 1 ], size[ 2 ] ) < 60 ) {

			bounds.expandByObject( mesh );

		}

		// Record baseline opinion in SceneLayer
		const matOpinion = {
			color: [ color.r, color.g, color.b ],
			roughness: material.roughness,
			metalness: material.metalness
		};

		if ( emitVal ) {

			matOpinion.emissive = [ material.emissive.r, material.emissive.g, material.emissive.b ];
			matOpinion.emissiveIntensity = material.emissiveIntensity;

		}

		layer.setOverride( mesh.name, {
			position: [ mesh.position.x, mesh.position.y, mesh.position.z ],
			rotation: [ mesh.rotation.x, mesh.rotation.y, mesh.rotation.z, mesh.rotation.order ],
			scale: [ mesh.scale.x, mesh.scale.y, mesh.scale.z ],
			visible: mesh.visible,
			castShadow: mesh.castShadow,
			receiveShadow: mesh.receiveShadow,
			material: matOpinion
		} );

	}

	if ( bounds.isEmpty() ) {

		bounds.set( new Vector3( - 5, 0, - 5 ), new Vector3( 5, 3, 5 ) );

	}

	// 2. Ground plane
	let groundMetadata = null;

	if ( data.ground !== false ) {

		const gSpec = ( data.ground && typeof data.ground === 'object' ) ? data.ground : {};
		const boundsSize = bounds.getSize( _v1 );
		const boundsCenter = bounds.getCenter( _v2 );
		const gs = Array.isArray( gSpec.size )
			? [ gSpec.size[ 0 ], gSpec.size[ 1 ] ]
			: [ Math.max( 40, boundsSize.x + 30 ), Math.max( 40, boundsSize.z + 30 ) ];

		const gGeo = new PlaneGeometry( gs[ 0 ], gs[ 1 ] );
		gGeo.rotateX( - Math.PI / 2 );

		const gColor = _colorFromSpec( gSpec, 0.42 );
		const gMat = new MeshStandardMaterial( { color: gColor, roughness: 0.92, metalness: 0 } );
		const ground = new Mesh( gGeo, gMat );
		ground.name = 'GROUND';
		ground.castShadow = false;
		ground.receiveShadow = true;

		if ( Array.isArray( gSpec.pos ) ) {

			greyboxToThree( gSpec.pos, ground.position );

		} else {

			ground.position.set( boundsCenter.x, 0, boundsCenter.z );

		}

		if ( gSpec.z !== undefined ) ground.position.y = gSpec.z;

		ground.userData = {
			block: 'GROUND',
			greybox: {
				kind: 'ground',
				size: gs.slice(),
				usedRgb: Array.isArray( gSpec.rgb ),
				hadExplicitPos: Array.isArray( gSpec.pos ),
				hadExplicitZ: gSpec.z !== undefined
			}
		};

		group.add( ground );

		groundMetadata = {
			size: gs.slice(),
			shade: gSpec.shade !== undefined ? gSpec.shade : ( Array.isArray( gSpec.rgb ) ? undefined : 0.42 ),
			rgb: Array.isArray( gSpec.rgb ) ? gSpec.rgb.slice( 0, 3 ) : undefined
		};

		if ( Array.isArray( gSpec.pos ) ) groundMetadata.pos = gSpec.pos.slice();
		if ( gSpec.z !== undefined ) groundMetadata.z = gSpec.z;

	} else {

		groundMetadata = false;

	}

	// 3. Lights
	const todKey = options.timeOfDay || 'day';
	const todFactors = TOD_FACTORS[ todKey ] || [ 2.4, 0.8 ];
	const lightsSpec = Array.isArray( data.lights ) ? data.lights : [];
	const radius = Math.max( 4, bounds.getSize( _v1 ).length() / 2 );

	if ( options.includeAmbientLight ) {

		const sky = worldColor.clone().lerp( _color.setRGB( 1, 1, 1 ), 0.45 );
		const hemi = new HemisphereLight(
			sky,
			new Color( 0.32, 0.3, 0.28 ),
			( data.fill_level !== undefined ? data.fill_level : 1 ) * todFactors[ 1 ]
		);
		hemi.name = 'AMBIENT_HEMI';
		hemi.userData.greybox = { kind: 'ambient' };
		group.add( hemi );

	}

	for ( let i = 0; i < lightsSpec.length; i ++ ) {

		const l = lightsSpec[ i ];
		const lName = l.name || `LIGHT_${ i }`;
		const lPos = greyboxToThree( l.pos || [ 0, 0, 3 ], new Vector3() );
		const lColor = _colorFromSpec( { color: l.color || [ 1, 0.95, 0.88 ] } );
		const kind = l.kind || 'practical';
		let light;
		let powerScale = 1;

		if ( kind === 'key' ) {

			const lAim = greyboxToThree( l.aim || [ 0, 0, 0 ], new Vector3() );
			const dist = Math.max( 0.001, lPos.distanceTo( lAim ) );
			const isSpot = l.type === 'spot' || ( l.type !== 'sun' && dist < 9 );

			if ( isSpot ) {

				powerScale = todFactors[ 0 ] * 1.15;
				const angle = _clamp( Math.atan( ( radius * 1.1 ) / dist ), 0.35, 1.25 );
				light = new SpotLight( lColor, ( l.power !== undefined ? l.power : 1 ) * powerScale, 0, angle, 0.65, 0 );
				light.shadow.camera.near = 0.2;
				light.shadow.camera.far = dist + radius * 3;

			} else {

				powerScale = todFactors[ 0 ];
				light = new DirectionalLight( lColor, ( l.power !== undefined ? l.power : 1 ) * powerScale );
				const sc = light.shadow.camera;
				sc.left = sc.bottom = - radius * 1.2;
				sc.right = sc.top = radius * 1.2;
				sc.near = 0.1;
				sc.far = dist + radius * 4;

			}

			light.position.copy( lPos );
			light.target.position.copy( lAim );
			light.target.name = `${ lName }_Target`;
			light.target.userData.greybox = { kind: 'lightTarget', lightName: lName };
			light.castShadow = true;
			light.shadow.mapSize.set( 2048, 2048 );
			light.shadow.bias = - 0.0004;
			light.shadow.normalBias = 0.025;
			light.shadow.radius = 4;

			group.add( light, light.target );

		} else if ( kind === 'fill' ) {

			const lAim = greyboxToThree( l.aim || [ 0, 0, 0 ], new Vector3() );
			light = new DirectionalLight( lColor, l.power !== undefined ? l.power : 0.5 );
			light.position.copy( lPos );
			light.target.position.copy( lAim );
			light.target.name = `${ lName }_Target`;
			light.target.userData.greybox = { kind: 'lightTarget', lightName: lName };

			group.add( light, light.target );

		} else {

			light = new PointLight( lColor, l.power !== undefined ? l.power : 2.2, l.range !== undefined ? l.range : 7, 1.6 );
			light.position.copy( lPos );
			group.add( light );

			if ( options.includePracticalBulbs && l.bulb !== false ) {

				const bulb = new Mesh( new SphereGeometry( 0.05, 12, 8 ), new MeshBasicMaterial( { color: lColor } ) );
				bulb.name = `${ lName }_Bulb`;
				bulb.position.copy( lPos );
				bulb.userData.greybox = { kind: 'bulb', lightName: lName };
				group.add( bulb );

			}

		}

		light.name = lName;
		light.userData.greybox = {
			kind,
			type: l.type,
			note: l.note,
			hasPower: l.power !== undefined,
			initialPower: l.power,
			powerScale,
			hasRange: l.range !== undefined,
			hasAim: Array.isArray( l.aim ),
			bulb: l.bulb
		};

		const lightOpinion = {
			color: [ light.color.r, light.color.g, light.color.b ],
			intensity: light.intensity
		};

		if ( 'distance' in light ) lightOpinion.distance = light.distance;
		if ( 'angle' in light ) lightOpinion.angle = light.angle;

		layer.setOverride( lName, {
			position: [ light.position.x, light.position.y, light.position.z ],
			visible: light.visible,
			castShadow: light.castShadow,
			light: lightOpinion
		} );

	}

	// 4. Staging marks
	const marksSpec = data.marks && typeof data.marks === 'object' ? data.marks : {};
	const markNames = Object.keys( marksSpec );
	const marksMetadata = {};

	if ( markNames.length > 0 ) {

		const marksGroup = new Group();
		marksGroup.name = 'MARKS';
		marksGroup.userData.greybox = { kind: 'marksGroup' };

		for ( let i = 0; i < markNames.length; i ++ ) {

			const mName = markNames[ i ];
			const m = marksSpec[ mName ];
			if ( ! Array.isArray( m ) ) continue;

			const marker = new Object3D();
			marker.name = mName;
			greyboxToThree( [ m[ 0 ] || 0, m[ 1 ] || 0, m[ 2 ] || 0 ], marker.position );
			marker.rotation.order = 'YXZ';
			marker.rotation.y = ( m[ 3 ] || 0 ) * DEG;
			marker.userData.greybox = {
				kind: 'mark',
				markName: mName,
				hasYaw: m.length > 3
			};

			marksGroup.add( marker );
			marksMetadata[ mName ] = m.slice();

		}

		group.add( marksGroup );

	}

	group.updateMatrixWorld( true );

	const metadata = {
		name: setName,
		description: data.description,
		world_color: worldColorTuple.slice(),
		worldColor,
		ground: groundMetadata,
		lights: lightsSpec.map( ( l ) => Object.assign( {}, l ) ),
		marks: marksMetadata,
		bounds: bounds.clone()
	};

	if ( data.fog !== undefined ) metadata.fog = data.fog;
	if ( data.fill_level !== undefined ) metadata.fill_level = data.fill_level;

	return { group, layer, metadata };

}

/**
 * Serializes a Three.js `Group` (imported from greybox JSON or authored in Three.js) back into
 * the `greybox-three` set JSON schema.
 *
 * @param {Object3D} group - Root Three.js `Group` or `Scene` containing set blocks, ground, lights, and marks.
 * @param {Object} [metadata={}] - Optional metadata overrides (`name`, `description`, `world_color`, `fog`, `fill_level`, `marks`).
 * @return {Object} Serialized greybox set JSON object matching `example_room.json`.
 */
function toGreyboxJSON( group, metadata = {} ) {

	const rootMeta = ( group && group.userData && group.userData.greybox ) ? group.userData.greybox : {};

	const out = {
		name: metadata.name || rootMeta.name || ( group ? group.name : '' ) || 'greybox_set'
	};

	const description = metadata.description !== undefined ? metadata.description : rootMeta.description;
	if ( description !== undefined ) out.description = description;

	if ( Array.isArray( metadata.world_color ) ) {

		out.world_color = metadata.world_color.slice( 0, 3 ).map( _round3 );

	} else if ( metadata.worldColor && metadata.worldColor.isColor ) {

		out.world_color = _colorToSRGBTuple( metadata.worldColor );

	} else if ( Array.isArray( rootMeta.world_color ) ) {

		out.world_color = rootMeta.world_color.slice( 0, 3 ).map( _round3 );

	} else {

		out.world_color = [ 0.55, 0.57, 0.6 ];

	}

	const fog = metadata.fog !== undefined ? metadata.fog : rootMeta.fog;
	if ( fog !== undefined ) out.fog = fog;

	const fillLevel = metadata.fill_level !== undefined ? metadata.fill_level : rootMeta.fill_level;
	if ( fillLevel !== undefined ) out.fill_level = fillLevel;

	let groundOut = metadata.ground === false ? false : undefined;
	const blocksOut = [];
	const lightsOut = [];
	const marksOut = {};

	if ( group ) {

		group.updateMatrixWorld( true );

		group.traverse( ( obj ) => {

			if ( obj === group ) return;

			const gb = obj.userData && obj.userData.greybox ? obj.userData.greybox : null;
			const kind = gb ? gb.kind : null;

			// Skip helper nodes
			if ( kind === 'lightTarget' || kind === 'bulb' || kind === 'ambient' || kind === 'marksGroup' ) return;

			// Marks
			if ( kind === 'mark' ) {

				const mPos = threeToGreybox( obj.position );
				_euler.setFromQuaternion( obj.quaternion, 'YXZ' );
				const yawDeg = _round3( _euler.y * RAD2DEG );
				const mName = gb.markName || obj.name;

				if ( gb.hasYaw || yawDeg !== 0 ) {

					marksOut[ mName ] = [ mPos[ 0 ], mPos[ 1 ], mPos[ 2 ], yawDeg ];

				} else {

					marksOut[ mName ] = mPos;

				}

				return;

			}

			// Ground plane
			if ( kind === 'ground' || ( obj.isMesh && obj.name === 'GROUND' && ! kind ) ) {

				const gSize = gb && Array.isArray( gb.size )
					? [ _round3( gb.size[ 0 ] * obj.scale.x ), _round3( gb.size[ 1 ] * obj.scale.z ) ]
					: ( () => {

						if ( obj.geometry.boundingBox === null ) obj.geometry.computeBoundingBox();
						const s = obj.geometry.boundingBox.getSize( _v1 );
						return [ _round3( s.x * obj.scale.x ), _round3( s.z * obj.scale.z ) ];

					} )();

				const gEntry = { size: gSize };

				if ( obj.material && obj.material.color && obj.material.color.isColor ) {

					const rgb = _colorToSRGBTuple( obj.material.color );

					if ( ( gb && gb.usedRgb ) || ! _isGrayscale( rgb ) ) {

						gEntry.rgb = rgb;

					} else {

						gEntry.shade = rgb[ 0 ];

					}

				}

				if ( gb && gb.hadExplicitPos ) gEntry.pos = threeToGreybox( obj.position );
				if ( gb && gb.hadExplicitZ ) gEntry.z = _round3( obj.position.y );

				groundOut = gEntry;
				return;

			}

			// Lights
			if ( obj.isLight ) {

				const lEntry = {
					name: obj.name || `LIGHT_${ lightsOut.length }`,
					kind: kind || ( obj.isSpotLight || obj.isDirectionalLight ? 'key' : 'practical' )
				};

				if ( gb && gb.type ) {

					lEntry.type = gb.type;

				} else if ( obj.isSpotLight ) {

					lEntry.type = 'spot';

				}

				lEntry.pos = threeToGreybox( obj.position );

				if ( obj.target && ( ( gb && gb.hasAim ) || lEntry.kind === 'key' || lEntry.kind === 'fill' ) ) {

					lEntry.aim = threeToGreybox( obj.target.position );

				}

				if ( obj.color && obj.color.isColor ) {

					lEntry.color = _colorToSRGBTuple( obj.color );

				}

				const powerScale = gb && gb.powerScale ? gb.powerScale : 1;
				const computedPower = _round3( obj.intensity / powerScale );

				if ( ! gb || gb.hasPower || Math.abs( computedPower - 1 ) > 0.005 ) {

					if ( gb && ! gb.hasPower && lEntry.kind === 'key' && Math.abs( computedPower - 1 ) <= 0.005 ) {

						// Keep omitted default power for key lights when unmodified

					} else {

						lEntry.power = computedPower;

					}

				}

				if ( obj.isPointLight && gb && gb.hasRange ) {

					lEntry.range = _round3( obj.distance );

				}

				if ( gb && gb.bulb !== undefined ) lEntry.bulb = gb.bulb;
				if ( gb && gb.note !== undefined ) lEntry.note = gb.note;

				lightsOut.push( lEntry );
				return;

			}

			// Blocks (Meshes)
			if ( obj.isMesh ) {

				let size;

				if ( gb && Array.isArray( gb.size ) ) {

					size = [
						_round3( gb.size[ 0 ] * obj.scale.x ),
						_round3( gb.size[ 1 ] * obj.scale.z ),
						_round3( gb.size[ 2 ] * obj.scale.y )
					];

				} else {

					if ( obj.geometry.boundingBox === null ) obj.geometry.computeBoundingBox();
					_box3.copy( obj.geometry.boundingBox );
					const s = _box3.getSize( _v1 );
					size = [
						_round3( s.x * obj.scale.x ),
						_round3( s.z * obj.scale.z ),
						_round3( s.y * obj.scale.y )
					];

				}

				const bEntry = {
					name: obj.name || `Block_${ blocksOut.length }`,
					pos: threeToGreybox( obj.position ),
					size
				};

				const shape = gb && gb.shape ? gb.shape : 'box';
				if ( shape !== 'box' ) bEntry.shape = shape;

				_euler.setFromQuaternion( obj.quaternion, 'YXZ' );
				const yawDeg = _round3( _euler.y * RAD2DEG );
				const pitchDeg = _round3( _euler.x * RAD2DEG );
				const rollDeg = _round3( - _euler.z * RAD2DEG );

				if ( yawDeg !== 0 ) bEntry.yaw = yawDeg;
				if ( pitchDeg !== 0 || rollDeg !== 0 ) bEntry.rot = [ pitchDeg, rollDeg ];

				const mat = Array.isArray( obj.material ) ? obj.material[ 0 ] : obj.material;

				if ( mat && mat.color && mat.color.isColor ) {

					const rgb = _colorToSRGBTuple( mat.color );

					if ( ( gb && gb.usedRgb ) || ! _isGrayscale( rgb ) ) {

						bEntry.rgb = rgb;

					} else {

						bEntry.shade = rgb[ 0 ];

					}

				}

				if ( mat && mat.emissive && mat.emissive.isColor ) {

					const hasEmissive = mat.emissive.r > 0 || mat.emissive.g > 0 || mat.emissive.b > 0;

					if ( hasEmissive && mat.emissiveIntensity > 0 ) {

						bEntry.emit = _round3( mat.emissiveIntensity );

					}

				}

				if ( obj.castShadow === false ) bEntry.shadow = false;

				const defaultCollide = size[ 2 ] > 0.3;
				const collide = obj.userData && obj.userData.collide !== undefined
					? Boolean( obj.userData.collide )
					: ( gb && gb.collide !== undefined ? Boolean( gb.collide ) : defaultCollide );

				if ( collide !== defaultCollide || ( gb && gb.hadExplicitCollide ) ) {

					bEntry.collide = collide;

				}

				const keyNote = ( obj.userData && obj.userData.key !== undefined )
					? obj.userData.key
					: ( gb ? gb.key : undefined );

				if ( keyNote !== undefined ) bEntry.key = keyNote;

				blocksOut.push( bEntry );

			}

		} );

	}

	if ( groundOut !== undefined ) {

		out.ground = groundOut;

	}

	out.blocks = blocksOut;
	out.lights = lightsOut;

	const finalMarks = Object.keys( marksOut ).length > 0
		? marksOut
		: ( metadata.marks && typeof metadata.marks === 'object' ? Object.assign( {}, metadata.marks ) : {} );

	if ( Object.keys( finalMarks ).length > 0 ) {

		out.marks = finalMarks;

	}

	return out;

}

/**
 * Class wrapper exposing static `fromGreyboxJSON`, `toGreyboxJSON`, `greyboxToThree`,
 * and `threeToGreybox` helpers.
 */
class GreyboxSetAdapter {

	/**
	 * Parses a `greybox-three` set JSON into `{ group, layer, metadata }`.
	 *
	 * @param {Object|string} json - Greybox set JSON object or string.
	 * @param {Object} [options={}] - Import options.
	 * @return {{ group: Group, layer: SceneLayer, metadata: Object }} Imported set objects.
	 */
	static fromGreyboxJSON( json, options ) {

		return fromGreyboxJSON( json, options );

	}

	/**
	 * Serializes a Three.js `Group` back to `greybox-three` set JSON.
	 *
	 * @param {Object3D} group - Set group or scene.
	 * @param {Object} [metadata={}] - Optional metadata overrides.
	 * @return {Object} Greybox set JSON object.
	 */
	static toGreyboxJSON( group, metadata ) {

		return toGreyboxJSON( group, metadata );

	}

	/**
	 * Converts a greybox Z-up `[ x, y, z ]` point into a Three.js Y-up `Vector3`.
	 *
	 * @param {Array<number>} point - Greybox `[ x, y, z ]` tuple.
	 * @param {Vector3} [target] - Optional output vector.
	 * @return {Vector3} Three.js vector.
	 */
	static greyboxToThree( point, target ) {

		return greyboxToThree( point, target );

	}

	/**
	 * Converts a Three.js Y-up `Vector3` into a greybox Z-up `[ x, y, z ]` tuple.
	 *
	 * @param {Vector3} vec - Three.js vector.
	 * @return {Array<number>} Greybox tuple.
	 */
	static threeToGreybox( vec ) {

		return threeToGreybox( vec );

	}

}

export {
	GreyboxSetAdapter,
	fromGreyboxJSON,
	toGreyboxJSON,
	greyboxToThree,
	threeToGreybox
};
