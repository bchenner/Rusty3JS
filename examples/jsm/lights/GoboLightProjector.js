/**
 * Procedural Hollywood Cinema Gobo / Light-Cookie Projector for Rusty3JS (WebGL + WebGPU).
 *
 * Projects deterministic patterned shadows directly from a Three.js `SpotLight.map` —
 * replicating classic film-set cucoloris, Venetian blinds, dappled sunlit foliage,
 * loft window mullions, cathedral arches, and studio softbox grids with optical
 * defocus blur (`softnessPx`) and zero external texture files.
 *
 * @module GoboLightProjector
 */

import {
	ClampToEdgeWrapping,
	Color,
	DataTexture,
	Group,
	LinearFilter,
	MathUtils,
	RGBAFormat,
	SRGBColorSpace,
	SpotLight,
	UnsignedByteType
} from 'three';

/**
 * Frozen catalog of 6 Hollywood cinema gobo / light-cookie presets.
 *
 * @constant
 * @type {Readonly<Object<string, Object>>}
 */
export const GOBO_PRESETS = Object.freeze( {
	VENETIAN_BLINDS: Object.freeze( {
		name: 'VENETIAN_BLINDS',
		label: 'Film-Noir Venetian Blinds',
		slatCount: 9,
		dutyCycle: 0.46,
		softnessPx: 2,
		rotationDeg: - 12,
		vignette: 0.88
	} ),
	DAPPLED_FOLIAGE: Object.freeze( {
		name: 'DAPPLED_FOLIAGE',
		label: 'Dappled Tree-Canopy Sunlight',
		leafCount: 44,
		softnessPx: 4,
		rotationDeg: 0,
		vignette: 0.92
	} ),
	WINDOW_MULLIONS: Object.freeze( {
		name: 'WINDOW_MULLIONS',
		label: 'Studio Loft 6-Pane Window',
		cols: 3,
		rows: 2,
		barWidth: 0.055,
		softnessPx: 2,
		rotationDeg: 0,
		vignette: 0.94
	} ),
	CATHEDRAL_ARCH: Object.freeze( {
		name: 'CATHEDRAL_ARCH',
		label: 'Gothic Lancet Window Arch',
		softnessPx: 2,
		rotationDeg: 0,
		vignette: 0.92
	} ),
	SOFTBOX_GRID: Object.freeze( {
		name: 'SOFTBOX_GRID',
		label: 'Studio Softbox Eggcrate Grid',
		cells: 6,
		softnessPx: 5,
		rotationDeg: 0,
		vignette: 0.9
	} ),
	CONCRETE_SLATS: Object.freeze( {
		name: 'CONCRETE_SLATS',
		label: 'Architectural Skylight Pergola Beams',
		slatCount: 6,
		dutyCycle: 0.56,
		softnessPx: 3,
		rotationDeg: 18,
		vignette: 0.9
	} )
} );

function _hashUnit( n, seed ) {

	let h = ( Math.imul( n | 0, 374761393 ) ^ Math.imul( seed | 0, 668265263 ) ) >>> 0;
	h = Math.imul( h ^ ( h >>> 13 ), 1274126177 ) >>> 0;
	return ( ( h ^ ( h >>> 16 ) ) >>> 0 ) / 4294967296;

}

function _separableBoxBlur( src, width, height, radius ) {

	const r = Math.min( 24, Math.max( 0, Math.floor( radius ) ) );
	if ( r <= 0 ) return src;

	const tmp = new Float32Array( width * height );
	const dst = new Float32Array( width * height );
	const span = 2 * r + 1;

	// Horizontal pass
	for ( let y = 0; y < height; y ++ ) {

		const row = y * width;

		for ( let x = 0; x < width; x ++ ) {

			let sum = 0;

			for ( let k = - r; k <= r; k ++ ) {

				const sx = Math.min( width - 1, Math.max( 0, x + k ) );
				sum += src[ row + sx ];

			}

			tmp[ row + x ] = sum / span;

		}

	}

	// Vertical pass
	for ( let y = 0; y < height; y ++ ) {

		for ( let x = 0; x < width; x ++ ) {

			let sum = 0;

			for ( let k = - r; k <= r; k ++ ) {

				const sy = Math.min( height - 1, Math.max( 0, y + k ) );
				sum += tmp[ sy * width + x ];

			}

			dst[ y * width + x ] = sum / span;

		}

	}

	return dst;

}

/**
 * Generates a deterministic procedural cinema gobo / light-cookie `DataTexture` (`RGBAFormat`).
 *
 * @param {(string|Object)} [presetOrOptions='VENETIAN_BLINDS'] - Key in {@link GOBO_PRESETS} or config object.
 * @param {Object} [overrides={}] - Optional overrides (`size`, `softnessPx`, `rotationDeg`, `scale`, `invert`, `seed`, `tint`, `minFloor`).
 * @return {{ texture: DataTexture, data: Uint8Array, size: number, preset: string, dispose: Function }} Generated gobo cookie handle.
 */
export function createGoboTexture( presetOrOptions = 'VENETIAN_BLINDS', overrides = {} ) {

	const opts = typeof presetOrOptions === 'string'
		? Object.assign( { preset: presetOrOptions }, overrides || {} )
		: Object.assign( {}, presetOrOptions || {}, overrides || {} );

	const presetKey = String( opts.preset || 'VENETIAN_BLINDS' ).trim().toUpperCase();
	const preset = GOBO_PRESETS[ presetKey ];

	if ( ! preset ) {

		throw new Error( `createGoboTexture: Unknown gobo preset "${ presetKey }". Available: ${ Object.keys( GOBO_PRESETS ).join( ', ' ) }.` );

	}

	const size = Math.max( 32, Math.floor( opts.size !== undefined ? opts.size : 256 ) );
	const softnessPx = opts.softnessPx !== undefined ? opts.softnessPx : preset.softnessPx;
	const rotationRad = MathUtils.degToRad( opts.rotationDeg !== undefined ? opts.rotationDeg : preset.rotationDeg );
	const scale = Math.max( 0.2, opts.scale !== undefined ? opts.scale : 1.0 );
	const vignette = opts.vignette !== undefined ? opts.vignette : preset.vignette;
	const invert = Boolean( opts.invert );
	const seed = ( opts.seed !== undefined ? opts.seed : 42 ) >>> 0;
	const minFloor = MathUtils.clamp( opts.minFloor !== undefined ? opts.minFloor : 0.02, 0, 0.5 );
	const tint = new Color( opts.tint !== undefined ? opts.tint : 0xffffff );

	// Pre-generate deterministic foliage leaf circles for DAPPLED_FOLIAGE
	const leaves = [];

	if ( presetKey === 'DAPPLED_FOLIAGE' ) {

		const count = Math.max( 8, Math.floor( opts.leafCount !== undefined ? opts.leafCount : preset.leafCount ) );

		for ( let i = 0; i < count; i ++ ) {

			leaves.push( {
				x: ( _hashUnit( i * 5 + 0, seed ) * 2 - 1 ) * 0.82,
				y: ( _hashUnit( i * 5 + 1, seed ) * 2 - 1 ) * 0.82,
				rx: 0.08 + _hashUnit( i * 5 + 2, seed ) * 0.14,
				ry: 0.05 + _hashUnit( i * 5 + 3, seed ) * 0.09,
				ang: _hashUnit( i * 5 + 4, seed ) * Math.PI
			} );

		}

	}

	let mask = new Float32Array( size * size );
	const cosR = Math.cos( rotationRad );
	const sinR = Math.sin( rotationRad );

	for ( let py = 0; py < size; py ++ ) {

		const ny0 = ( ( py + 0.5 ) / size ) * 2 - 1;

		for ( let px = 0; px < size; px ++ ) {

			const nx0 = ( ( px + 0.5 ) / size ) * 2 - 1;
			const rCircle = Math.hypot( nx0, ny0 );

			// Apply optical rotation & scale
			const rx = ( nx0 * cosR - ny0 * sinR ) * scale;
			const ry = ( nx0 * sinR + ny0 * cosR ) * scale;

			let val = 1.0;

			if ( presetKey === 'VENETIAN_BLINDS' || presetKey === 'CONCRETE_SLATS' ) {

				const slats = Math.max( 2, opts.slatCount !== undefined ? opts.slatCount : preset.slatCount );
				const duty = MathUtils.clamp( opts.dutyCycle !== undefined ? opts.dutyCycle : preset.dutyCycle, 0.1, 0.9 );
				const phase = ( ( ( ry * 0.5 + 0.5 ) * slats ) % 1 + 1 ) % 1;
				val = phase < duty ? 1.0 : 0.0;

				// Subtle vertical draw-cord strips on Venetian blinds
				if ( presetKey === 'VENETIAN_BLINDS' && ( Math.abs( rx - 0.42 ) < 0.018 || Math.abs( rx + 0.42 ) < 0.018 ) ) {

					val = 0.0;

				}

			} else if ( presetKey === 'WINDOW_MULLIONS' ) {

				const cols = Math.max( 1, opts.cols !== undefined ? opts.cols : preset.cols );
				const rows = Math.max( 1, opts.rows !== undefined ? opts.rows : preset.rows );
				const bar = opts.barWidth !== undefined ? opts.barWidth : preset.barWidth;

				if ( Math.abs( rx ) > 0.78 || Math.abs( ry ) > 0.78 ) {

					val = 0.0;

				} else {

					const u = ( rx + 0.78 ) / 1.56 * cols;
					const v = ( ry + 0.78 ) / 1.56 * rows;
					const fx = Math.abs( u - Math.round( u ) );
					const fy = Math.abs( v - Math.round( v ) );
					val = ( fx < bar * cols || fy < bar * rows ) ? 0.0 : 1.0;

				}

			} else if ( presetKey === 'CATHEDRAL_ARCH' ) {

				const inBody = Math.abs( rx ) < 0.52 && ry > - 0.78 && ry < 0.12;
				// Pointed Gothic arch (intersection of two offset circles)
				const inArch = ry >= 0.12 && ry < 0.82 && Math.hypot( rx + 0.24, ry - 0.12 ) < 0.76 && Math.hypot( rx - 0.24, ry - 0.12 ) < 0.76;
				val = ( inBody || inArch ) ? 1.0 : 0.0;

				// Vertical stone mullion + trefoil bar
				if ( val > 0.5 && ( Math.abs( rx ) < 0.04 || Math.abs( ry - 0.12 ) < 0.035 ) ) {

					val = 0.0;

				}

			} else if ( presetKey === 'SOFTBOX_GRID' ) {

				const cells = Math.max( 2, opts.cells !== undefined ? opts.cells : preset.cells );

				if ( Math.abs( rx ) > 0.82 || Math.abs( ry ) > 0.82 ) {

					val = 0.0;

				} else {

					const gx = Math.abs( ( ( rx + 0.82 ) / 1.64 ) * cells - Math.round( ( ( rx + 0.82 ) / 1.64 ) * cells ) );
					const gy = Math.abs( ( ( ry + 0.82 ) / 1.64 ) * cells - Math.round( ( ( ry + 0.82 ) / 1.64 ) * cells ) );
					const gridAtten = ( gx < 0.07 || gy < 0.07 ) ? 0.35 : 1.0;
					const softFalloff = Math.max( 0, 1 - ( rx * rx + ry * ry ) * 0.48 );
					val = gridAtten * softFalloff;

				}

			} else if ( presetKey === 'DAPPLED_FOLIAGE' ) {

				let blocked = 0;

				for ( let i = 0; i < leaves.length; i ++ ) {

					const lf = leaves[ i ];
					const dx = rx - lf.x;
					const dy = ry - lf.y;
					const ca = Math.cos( lf.ang );
					const sa = Math.sin( lf.ang );
					const lx = ( dx * ca - dy * sa ) / lf.rx;
					const ly = ( dx * sa + dy * ca ) / lf.ry;

					if ( lx * lx + ly * ly <= 1.0 ) {

						blocked = 1;
						break;

					}

				}

				val = 1.0 - blocked;

			}

			if ( invert ) val = 1.0 - val;

			// Circular projector lens aperture feathering so edges never form harsh square borders
			const vigFade = 1.0 - MathUtils.smoothstep( rCircle, vignette * 0.72, vignette );
			mask[ py * size + px ] = val * vigFade;

		}

	}

	if ( softnessPx > 0 ) {

		mask = _separableBoxBlur( mask, size, size, softnessPx );
		mask = _separableBoxBlur( mask, size, size, Math.max( 1, Math.floor( softnessPx * 0.7 ) ) );

	}

	const data = new Uint8Array( size * size * 4 );

	for ( let i = 0; i < size * size; i ++ ) {

		const m = minFloor + mask[ i ] * ( 1.0 - minFloor );
		const o = i * 4;
		data[ o ] = Math.floor( Math.min( 1, m * tint.r ) * 255 + 0.5 );
		data[ o + 1 ] = Math.floor( Math.min( 1, m * tint.g ) * 255 + 0.5 );
		data[ o + 2 ] = Math.floor( Math.min( 1, m * tint.b ) * 255 + 0.5 );
		data[ o + 3 ] = 255;

	}

	const texture = new DataTexture( data, size, size, RGBAFormat, UnsignedByteType );
	texture.colorSpace = SRGBColorSpace;
	texture.minFilter = LinearFilter;
	texture.magFilter = LinearFilter;
	texture.wrapS = ClampToEdgeWrapping;
	texture.wrapT = ClampToEdgeWrapping;
	texture.needsUpdate = true;

	return {
		texture,
		data,
		size,
		preset: presetKey,
		dispose() {

			texture.dispose();

		}
	};

}

/**
 * Cinema SpotLight + procedural gobo light-cookie projector rig (`Group` subclass).
 *
 * @augments Group
 */
class GoboLightProjector extends Group {

	/**
	 * Constructs a cinema gobo spotlight projector rig.
	 *
	 * @param {Object} [options={}] - Projector configuration.
	 * @param {string} [options.preset='VENETIAN_BLINDS'] - Gobo cookie preset key in {@link GOBO_PRESETS}.
	 * @param {number|string} [options.color=0xfff0d8] - Light color.
	 * @param {number} [options.intensity=35] - SpotLight luminous intensity.
	 * @param {number} [options.distance=24] - Light attenuation distance.
	 * @param {number} [options.angle=0.58] - Beam cone half-angle in radians.
	 * @param {number} [options.penumbra=0.32] - Soft edge penumbra in `[ 0, 1 ]`.
	 * @param {number} [options.decay=2] - Physical distance decay.
	 * @param {boolean} [options.castShadow=true] - Enable shadow map casting.
	 * @param {number} [options.shadowMapSize=1024] - Shadow map resolution.
	 * @param {number} [options.textureSize=256] - Procedural gobo cookie texture resolution.
	 * @param {number} [options.softnessPx] - Optical gobo defocus blur radius in pixels.
	 * @param {number} [options.rotationDeg] - Cookie rotation in degrees.
	 * @param {Array<number>|Vector3} [options.position=[4, 4, 4]] - Initial world position.
	 * @param {Array<number>|Vector3} [options.target=[0, 1, 0]] - Initial aim target.
	 */
	constructor( options = {} ) {

		super();
		this.isGoboLightProjector = true;
		this.name = 'Rusty3JS_GoboLightProjector';

		const opts = options || {};
		this._textureSize = opts.textureSize !== undefined ? opts.textureSize : 256;
		this._cookieOpts = {
			size: this._textureSize,
			softnessPx: opts.softnessPx,
			rotationDeg: opts.rotationDeg,
			scale: opts.scale,
			invert: opts.invert,
			seed: opts.seed
		};

		this._goboHandle = createGoboTexture( opts.preset || 'VENETIAN_BLINDS', this._cookieOpts );
		this.preset = this._goboHandle.preset;

		this.light = new SpotLight(
			opts.color !== undefined ? opts.color : 0xfff0d8,
			opts.intensity !== undefined ? opts.intensity : 35,
			opts.distance !== undefined ? opts.distance : 24,
			opts.angle !== undefined ? opts.angle : 0.58,
			opts.penumbra !== undefined ? opts.penumbra : 0.32,
			opts.decay !== undefined ? opts.decay : 2
		);
		this.light.map = this._goboHandle.texture;
		this.light.castShadow = opts.castShadow !== undefined ? Boolean( opts.castShadow ) : true;
		const mapSize = opts.shadowMapSize !== undefined ? opts.shadowMapSize : 1024;
		this.light.shadow.mapSize.set( mapSize, mapSize );
		this.light.shadow.bias = - 0.0005;
		this.light.shadow.normalBias = 0.02;

		this.add( this.light );
		this.add( this.light.target );

		if ( opts.position ) {

			if ( Array.isArray( opts.position ) ) this.light.position.set( opts.position[ 0 ], opts.position[ 1 ], opts.position[ 2 ] );
			else if ( opts.position.isVector3 ) this.light.position.copy( opts.position );

		} else {

			this.light.position.set( 4, 4, 4 );

		}

		if ( opts.target ) {

			this.aimAt( opts.target );

		} else {

			this.light.target.position.set( 0, 1, 0 );

		}

	}

	/**
	 * Aims the projector beam cleanly at a world position or `Object3D`.
	 *
	 * @param {Vector3|Array<number>|Object} target - World coordinates or `Object3D`.
	 * @return {GoboLightProjector} This projector for chaining.
	 */
	aimAt( target ) {

		if ( target && target.isObject3D ) {

			target.getWorldPosition( this.light.target.position );

		} else if ( target && target.isVector3 ) {

			this.light.target.position.copy( target );

		} else if ( Array.isArray( target ) && target.length >= 3 ) {

			this.light.target.position.set( target[ 0 ], target[ 1 ], target[ 2 ] );

		}

		this.light.target.updateMatrixWorld();
		return this;

	}

	/**
	 * Swaps the active gobo cookie pattern and disposes the previous texture cleanly.
	 *
	 * @param {string} presetName - Preset key in {@link GOBO_PRESETS}.
	 * @param {Object} [overrides={}] - Optional cookie overrides.
	 * @return {GoboLightProjector} This projector for chaining.
	 */
	setPreset( presetName, overrides = {} ) {

		const prev = this._goboHandle;
		this._cookieOpts = Object.assign( {}, this._cookieOpts, overrides || {} );
		this._goboHandle = createGoboTexture( presetName, this._cookieOpts );
		this.preset = this._goboHandle.preset;
		this.light.map = this._goboHandle.texture;
		if ( prev ) prev.dispose();
		return this;

	}

	/**
	 * Updates optical defocus blur radius and regenerates the gobo texture.
	 *
	 * @param {number} softnessPx - Blur radius in pixels (`0..24`).
	 * @return {GoboLightProjector} This projector for chaining.
	 */
	setSoftness( softnessPx ) {

		return this.setPreset( this.preset, { softnessPx } );

	}

	/**
	 * Disposes the procedural gobo cookie texture and shadow resources.
	 */
	dispose() {

		if ( this._goboHandle ) {

			this._goboHandle.dispose();
			this._goboHandle = null;

		}

		if ( this.light ) {

			this.light.map = null;
			this.light.dispose();

		}

	}

}

export { GoboLightProjector };
export default GoboLightProjector;
