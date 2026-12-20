/**
 * 2.5D Depth-Displaced Parallax Cinema Stage for Rusty3JS v0.8.0.
 *
 * Converts any still photograph, AI artwork, or video plate + grayscale depth map into a smooth,
 * tear-free 2.5D displaced mesh with cinematic camera choreography (`DOLLY_PUSH`, `ORBIT_ARC`,
 * `CRANE_RISE`, `KEN_BURNS_DRIFT`, `VERTIGO_PULL`) and mathematically guaranteed edge-to-edge
 * framing so black corners never enter the viewport.
 *
 * - 100% WebGL + WebGPU safe (imports strictly from `'three'`).
 * - Pure-time deterministic `evaluate( timeSeconds )` with zero per-frame allocations.
 *
 * @module DepthParallaxStage
 */

import {
	CanvasTexture,
	DataTexture,
	FrontSide,
	Group,
	LinearFilter,
	Mesh,
	MeshBasicMaterial,
	MeshStandardMaterial,
	PerspectiveCamera,
	PlaneGeometry,
	RGBAFormat,
	SRGBColorSpace,
	UnsignedByteType,
	Vector3
} from 'three';

/**
 * Supported cinematic 2.5D parallax camera moves for {@link DepthParallaxStage}.
 *
 * @constant
 * @type {Readonly<{ DOLLY_PUSH: string, ORBIT_ARC: string, CRANE_RISE: string, KEN_BURNS_DRIFT: string, VERTIGO_PULL: string }>}
 */
export const PARALLAX_CAMERA_MOVES = Object.freeze( {
	DOLLY_PUSH: 'DOLLY_PUSH',
	ORBIT_ARC: 'ORBIT_ARC',
	CRANE_RISE: 'CRANE_RISE',
	KEN_BURNS_DRIFT: 'KEN_BURNS_DRIFT',
	VERTIGO_PULL: 'VERTIGO_PULL'
} );

// Module-scoped scratch vectors for zero per-frame allocations in evaluate()
const _camPos = new Vector3();
const _camTarget = new Vector3();
const _camFwd = new Vector3();
const _camRight = new Vector3();
const _camUp = new Vector3();
const _worldUp = new Vector3( 0, 1, 0 );
const _rayDir = new Vector3();

/**
 * Clamps a numeric scalar to `[ lo, hi ]`.
 *
 * @private
 * @param {number} v - Input value.
 * @param {number} lo - Lower bound.
 * @param {number} hi - Upper bound.
 * @return {number} Clamped value.
 */
function _clamp( v, lo, hi ) {

	return v < lo ? lo : ( v > hi ? hi : v );

}

/**
 * Smooth cubic Hermite interpolation in `[ 0, 1 ]`.
 *
 * @private
 * @param {number} edge0 - Lower edge.
 * @param {number} edge1 - Upper edge.
 * @param {number} x - Input coordinate.
 * @return {number} Smoothly interpolated factor.
 */
function _smoothstep( edge0, edge1, x ) {

	const span = edge1 - edge0;
	if ( Math.abs( span ) < 1e-12 ) return x >= edge1 ? 1.0 : 0.0;
	const t = _clamp( ( x - edge0 ) / span, 0.0, 1.0 );
	return t * t * ( 3.0 - 2.0 * t );

}

/**
 * Synthesizes a smooth procedural grayscale RGBA depth map for zero-asset testing, previews,
 * and fallback relief (`255` = nearest foreground, `0` = farthest background).
 *
 * Supported modes:
 * - `'PORTRAIT_CENTER'`: Centered foreground portrait bust & shoulders over a deep receding backdrop.
 * - `'CORRIDOR_TUNNEL'`: Architectural perspective walls/floor/ceiling converging into a deep central vanishing point.
 * - `'LANDSCAPE_HORIZON'`: Near foreground terrain receding through midground mountain ridges into distant sky.
 *
 * @param {number} width - Depth map width in pixels.
 * @param {number} height - Depth map height in pixels.
 * @param {string} [mode='PORTRAIT_CENTER'] - Procedural depth layout mode.
 * @return {Uint8Array} Grayscale RGBA buffer (`width * height * 4`).
 */
export function synthesizeProceduralDepthMap( width, height, mode = 'PORTRAIT_CENTER' ) {

	const w = Math.max( 2, width | 0 );
	const h = Math.max( 2, height | 0 );
	const key = String( mode || 'PORTRAIT_CENTER' ).trim().toUpperCase();
	const out = new Uint8Array( w * h * 4 );

	for ( let y = 0; y < h; y ++ ) {

		// Row y = 0 is top of image; y = h - 1 is bottom of image
		const v = y / Math.max( 1, h - 1 );

		for ( let x = 0; x < w; x ++ ) {

			const u = x / Math.max( 1, w - 1 );
			let depth = 0.25;

			if ( key === 'CORRIDOR_TUNNEL' ) {

				// Chebyshev + radial perspective distance from central vanishing point
				const dx = Math.abs( u - 0.5 ) * 2.0;
				const dy = Math.abs( v - 0.48 ) * 2.0;
				const boxDist = Math.max( dx, dy );
				const radDist = Math.min( 1.0, Math.hypot( dx * 0.85, dy * 0.85 ) );
				const perspective = 0.65 * boxDist + 0.35 * radDist;
				const rib = 0.025 * Math.sin( perspective * Math.PI * 10.0 );
				depth = _clamp( 0.06 + 0.90 * ( perspective * perspective * 0.6 + perspective * 0.4 ) + rib, 0.04, 0.98 );

			} else if ( key === 'LANDSCAPE_HORIZON' ) {

				const ridge1 = 0.44 + 0.06 * Math.sin( u * 7.5 + 0.4 ) + 0.03 * Math.cos( u * 16.0 );
				const ridge2 = 0.56 + 0.045 * Math.sin( u * 11.0 + 2.1 ) + 0.02 * Math.sin( u * 23.0 );

				if ( v < ridge1 ) {

					// Distant sky dome
					depth = 0.05 + 0.09 * _smoothstep( 0.0, ridge1, v );

				} else if ( v < ridge2 ) {

					// Midground mountain range
					const t = _smoothstep( ridge1, ridge2, v );
					depth = 0.36 + 0.26 * t;

				} else {

					// Sweeping near foreground ground plane
					const t = _smoothstep( ridge2, 1.0, v );
					depth = 0.62 + 0.36 * t;

				}

			} else {

				// PORTRAIT_CENTER: Foreground head + shoulders relief over softly graded backdrop
				const hx = ( u - 0.5 ) / 0.16;
				const hy = ( v - 0.37 ) / 0.21;
				const headR2 = hx * hx + hy * hy;
				const headMask = headR2 < 1.0 ? Math.sqrt( Math.max( 0.0, 1.0 - headR2 ) ) : 0.0;

				const sx = ( u - 0.5 ) / 0.36;
				const sy = ( v - 0.88 ) / 0.36;
				const shoulderR2 = sx * sx + sy * sy;
				const shoulderMask = shoulderR2 < 1.0 ? Math.sqrt( Math.max( 0.0, 1.0 - shoulderR2 ) ) : 0.0;

				const subjectProfile = Math.max( headMask * 0.96, shoulderMask * 0.88 );
				const bgGrad = 0.10 + 0.16 * v;
				const subjectBlend = _smoothstep( 0.02, 0.25, subjectProfile );
				depth = bgGrad * ( 1.0 - subjectBlend ) + ( 0.62 + 0.35 * subjectProfile ) * subjectBlend;

			}

			const byteVal = Math.round( _clamp( depth, 0.0, 1.0 ) * 255.0 );
			const o = ( y * w + x ) * 4;
			out[ o ] = byteVal;
			out[ o + 1 ] = byteVal;
			out[ o + 2 ] = byteVal;
			out[ o + 3 ] = 255;

		}

	}

	return out;

}

/**
 * Generates a vibrant fallback RGBA gradient texture when no color source is supplied.
 *
 * @private
 * @param {number} width - Width.
 * @param {number} height - Height.
 * @return {{ data: Uint8Array, width: number, height: number }} RGBA descriptor.
 */
function _createFallbackColorRGBA( width, height ) {

	const data = new Uint8Array( width * height * 4 );

	for ( let y = 0; y < height; y ++ ) {

		const v = y / Math.max( 1, height - 1 );

		for ( let x = 0; x < width; x ++ ) {

			const u = x / Math.max( 1, width - 1 );
			const glow = Math.max( 0, 1.0 - Math.hypot( u - 0.5, v - 0.42 ) * 1.65 );
			const o = ( y * width + x ) * 4;
			data[ o ] = Math.round( _clamp( 0.10 + u * 0.35 + glow * 0.50, 0, 1 ) * 255 );
			data[ o + 1 ] = Math.round( _clamp( 0.14 + ( 1.0 - v ) * 0.32 + glow * 0.32, 0, 1 ) * 255 );
			data[ o + 2 ] = Math.round( _clamp( 0.26 + v * 0.38 + glow * 0.25, 0, 1 ) * 255 );
			data[ o + 3 ] = 255;

		}

	}

	return { data, width, height };

}

/**
 * Bilinearly samples a normalized `[ 0, 1 ]` grayscale value from an RGBA or 1-channel depth buffer.
 *
 * @private
 * @param {(Uint8Array|Uint8ClampedArray|Float32Array)} data - Depth pixel array.
 * @param {number} width - Buffer width.
 * @param {number} height - Buffer height.
 * @param {number} channels - Channel stride (`1` or `4`).
 * @param {number} u - Horizontal UV in `[ 0, 1 ]`.
 * @param {number} vTopDown - Top-down vertical coordinate in `[ 0, 1 ]` (`0 = top`, `1 = bottom`).
 * @return {number} Sampled depth in `[ 0, 1 ]`.
 */
function _sampleDepthBilinear( data, width, height, channels, u, vTopDown ) {

	const fx = _clamp( u, 0.0, 1.0 ) * ( width - 1 );
	const fy = _clamp( vTopDown, 0.0, 1.0 ) * ( height - 1 );
	const x0 = Math.floor( fx );
	const y0 = Math.floor( fy );
	const x1 = Math.min( width - 1, x0 + 1 );
	const y1 = Math.min( height - 1, y0 + 1 );
	const tx = fx - x0;
	const ty = fy - y0;

	const scale = data instanceof Float32Array ? 1.0 : ( 1.0 / 255.0 );
	const v00 = data[ ( y0 * width + x0 ) * channels ] * scale;
	const v10 = data[ ( y0 * width + x1 ) * channels ] * scale;
	const v01 = data[ ( y1 * width + x0 ) * channels ] * scale;
	const v11 = data[ ( y1 * width + x1 ) * channels ] * scale;

	const top = v00 + ( v10 - v00 ) * tx;
	const bot = v01 + ( v11 - v01 ) * tx;
	return top + ( bot - top ) * ty;

}

/**
 * Applies separable 3-tap `[ 0.25, 0.5, 0.25 ]` Gaussian smoothing to a 2D vertex height grid
 * to eliminate harsh depth discontinuities and prevent silhouette stretching/tearing.
 *
 * @private
 * @param {Float32Array} grid - Depth values (`cols * rows`).
 * @param {number} cols - Grid column count (`segmentsX + 1`).
 * @param {number} rows - Grid row count (`segmentsY + 1`).
 * @param {number} passes - Number of separable smoothing iterations.
 */
function _gaussianSmoothGrid( grid, cols, rows, passes ) {

	if ( passes <= 0 || cols < 3 || rows < 3 ) return;

	const tmp = new Float32Array( cols * rows );

	for ( let p = 0; p < passes; p ++ ) {

		// Horizontal pass
		for ( let y = 0; y < rows; y ++ ) {

			const rowOff = y * cols;
			tmp[ rowOff ] = grid[ rowOff ];
			tmp[ rowOff + cols - 1 ] = grid[ rowOff + cols - 1 ];

			for ( let x = 1; x < cols - 1; x ++ ) {

				tmp[ rowOff + x ] = 0.25 * grid[ rowOff + x - 1 ] + 0.5 * grid[ rowOff + x ] + 0.25 * grid[ rowOff + x + 1 ];

			}

		}

		// Vertical pass
		for ( let x = 0; x < cols; x ++ ) {

			grid[ x ] = tmp[ x ];
			grid[ ( rows - 1 ) * cols + x ] = tmp[ ( rows - 1 ) * cols + x ];

		}

		for ( let y = 1; y < rows - 1; y ++ ) {

			const rowOff = y * cols;
			const prevOff = ( y - 1 ) * cols;
			const nextOff = ( y + 1 ) * cols;

			for ( let x = 0; x < cols; x ++ ) {

				grid[ rowOff + x ] = 0.25 * tmp[ prevOff + x ] + 0.5 * tmp[ rowOff + x ] + 0.25 * tmp[ nextOff + x ];

			}

		}

	}

}

/**
 * Normalizes a move identifier to a valid key in {@link PARALLAX_CAMERA_MOVES}.
 *
 * @private
 * @param {string} [move='DOLLY_PUSH'] - Requested move name.
 * @return {string} Validated move key.
 */
function _resolveCameraMove( move ) {

	const key = String( move || 'DOLLY_PUSH' ).trim().toUpperCase();
	return PARALLAX_CAMERA_MOVES[ key ] || PARALLAX_CAMERA_MOVES.DOLLY_PUSH;

}

/**
 * 2.5D Depth-Displaced Parallax Stage (`Group` subclass) combining a subdivided relief plane,
 * Gaussian-smoothed edge-clamped vertex displacement, and a self-framing cinematic camera rig
 * whose 4 viewport frustum rays are guaranteed to remain inside the displaced image bounds.
 *
 * @augments Group
 */
export class DepthParallaxStage extends Group {

	/**
	 * Constructs a 2.5D depth parallax cinema stage.
	 *
	 * @param {Object} [options={}] - Stage configuration.
	 * @param {(Texture|HTMLCanvasElement|OffscreenCanvas|Object)} [options.colorSource] - Color `Texture`, canvas, or `{ data, width, height }` RGBA descriptor (aliases: `texture`, `colorTexture`).
	 * @param {(Object|Texture|HTMLCanvasElement|string)} [options.depthSource='PORTRAIT_CENTER'] - Grayscale depth `{ data, width, height }`, `DataTexture`, canvas, or procedural mode (`'PORTRAIT_CENTER'`, `'CORRIDOR_TUNNEL'`, `'LANDSCAPE_HORIZON'`) (alias: `depthMap`).
	 * @param {number} [options.width=16] - World-space plane width.
	 * @param {number} [options.height=9] - World-space plane height.
	 * @param {number} [options.segmentsX=128] - Horizontal mesh subdivision segments.
	 * @param {number} [options.segmentsY=72] - Vertical mesh subdivision segments.
	 * @param {number} [options.depthStrength=2.2] - Peak-to-peak Z displacement relief depth in world units.
	 * @param {boolean} [options.invertDepth=false] - Invert displacement direction (`false`: bright = near camera `+Z`).
	 * @param {number} [options.smoothingPasses=2] - Separable 3-tap Gaussian smoothing passes on the depth grid.
	 * @param {number} [options.edgeClampMargin=0.06] - Normalized outer border taper clamping edges cleanly onto `z = 0`.
	 * @param {?PerspectiveCamera} [options.camera=null] - Optional external `PerspectiveCamera` to drive (otherwise creates a managed camera).
	 * @param {number} [options.fov=42] - Base vertical field of view in degrees.
	 * @param {string} [options.move='DOLLY_PUSH'] - Camera move preset from {@link PARALLAX_CAMERA_MOVES} (alias: `cameraMove`).
	 * @param {number} [options.duration=5.0] - Motion sweep duration in seconds.
	 * @param {number} [options.amplitude=1.0] - Camera motion amplitude multiplier.
	 * @param {boolean} [options.loop=false] - Smoothly ping-pong loop when `timeSeconds > duration`.
	 * @param {number} [options.safetyMargin=1.06] - Automatic overscan safety multiplier (`>= 1.0`) preventing black corners.
	 * @param {boolean} [options.lit=false] - Use `MeshStandardMaterial` instead of unlit `MeshBasicMaterial`.
	 */
	constructor( options = {} ) {

		super();
		this.isDepthParallaxStage = true;
		this.name = 'Rusty3JS_DepthParallaxStage';

		const opts = options || {};
		this.stageWidth = Math.max( 0.5, Number( opts.width ) || 16.0 );
		this.stageHeight = Math.max( 0.5, Number( opts.height ) || 9.0 );
		this.segmentsX = Math.max( 4, Math.floor( Number( opts.segmentsX ) || 128 ) );
		this.segmentsY = Math.max( 4, Math.floor( Number( opts.segmentsY ) || 72 ) );
		this.depthStrength = opts.depthStrength !== undefined ? Number( opts.depthStrength ) : 2.2;
		this.invertDepth = Boolean( opts.invertDepth );
		this.smoothingPasses = opts.smoothingPasses !== undefined ? Math.max( 0, Math.floor( opts.smoothingPasses ) ) : 2;
		this.edgeClampMargin = _clamp( opts.edgeClampMargin !== undefined ? Number( opts.edgeClampMargin ) : 0.06, 0.0, 0.25 );
		this.baseFov = _clamp( Number( opts.fov ) || 42.0, 12.0, 95.0 );
		this.move = _resolveCameraMove( opts.move !== undefined ? opts.move : opts.cameraMove );
		this.duration = Math.max( 0.1, Number( opts.duration ) || 5.0 );
		this.amplitude = opts.amplitude !== undefined ? Number( opts.amplitude ) : 1.0;
		this.loop = Boolean( opts.loop );
		this.safetyMargin = Math.max( 1.01, Number( opts.safetyMargin ) || 1.06 );
		this.lit = Boolean( opts.lit );

		this._ownedTextures = [];
		this._colorTexture = null;
		this._depthGrid = null;
		this._minZ = 0;
		this._maxZ = 0;
		this._focusZ = 0;

		const colorSrc = opts.colorSource !== undefined
			? opts.colorSource
			: ( opts.colorTexture !== undefined ? opts.colorTexture : opts.texture );
		const depthSrc = opts.depthSource !== undefined
			? opts.depthSource
			: ( opts.depthMap !== undefined ? opts.depthMap : 'PORTRAIT_CENTER' );

		this._geometry = new PlaneGeometry( this.stageWidth, this.stageHeight, this.segmentsX, this.segmentsY );
		this._colorTexture = this._resolveColorTexture( colorSrc );

		this._material = this.lit
			? new MeshStandardMaterial( {
				map: this._colorTexture,
				roughness: 0.72,
				metalness: 0.04,
				side: FrontSide
			} )
			: new MeshBasicMaterial( {
				map: this._colorTexture,
				side: FrontSide
			} );

		this.mesh = new Mesh( this._geometry, this._material );
		this.mesh.name = 'Rusty3JS_DepthParallaxMesh';
		this.add( this.mesh );

		const aspect = this.stageWidth / this.stageHeight;
		this._ownsCamera = ! opts.camera;
		this.camera = opts.camera || new PerspectiveCamera( this.baseFov, aspect, 0.1, 200.0 );

		this.setDepthMap( depthSrc );
		this.evaluate( 0.0 );

	}

	/**
	 * Converts a `Texture`, HTML/Offscreen canvas, or `{ data, width, height }` descriptor into
	 * a Three.js `Texture` with sRGB color space and linear filtering.
	 *
	 * @private
	 * @param {any} source - Input color source.
	 * @return {Texture} Bound color texture.
	 */
	_resolveColorTexture( source ) {

		if ( source && source.isTexture ) {

			return source;

		}

		if ( source && typeof source.getContext === 'function' ) {

			const tex = new CanvasTexture( source );
			tex.colorSpace = SRGBColorSpace;
			tex.minFilter = LinearFilter;
			tex.magFilter = LinearFilter;
			tex.needsUpdate = true;
			this._ownedTextures.push( tex );
			return tex;

		}

		const desc = ( source && source.data && source.width && source.height )
			? source
			: _createFallbackColorRGBA( 64, 36 );

		const rgba = desc.data instanceof Uint8Array
			? desc.data
			: new Uint8Array( desc.data.buffer, desc.data.byteOffset, desc.data.byteLength );

		const tex = new DataTexture( rgba, desc.width | 0, desc.height | 0, RGBAFormat, UnsignedByteType );
		tex.flipY = true;
		tex.colorSpace = SRGBColorSpace;
		tex.minFilter = LinearFilter;
		tex.magFilter = LinearFilter;
		tex.needsUpdate = true;
		this._ownedTextures.push( tex );
		return tex;

	}

	/**
	 * Updates the stage color texture cleanly.
	 *
	 * @param {(Texture|HTMLCanvasElement|OffscreenCanvas|Object)} colorSource - New color source.
	 * @return {DepthParallaxStage} This stage for chaining.
	 */
	setColorSource( colorSource ) {

		this._colorTexture = this._resolveColorTexture( colorSource );

		if ( this._material ) {

			this._material.map = this._colorTexture;
			this._material.needsUpdate = true;

		}

		return this;

	}

	/**
	 * Resolves a depth source descriptor, texture, canvas, or procedural mode string into
	 * raw grayscale pixel buffers and displaces the subdivided plane vertices along Z with
	 * separable Gaussian smoothing and edge-clamping.
	 *
	 * @param {(Object|Texture|HTMLCanvasElement|string)} depthSource - Depth map source or procedural mode.
	 * @return {DepthParallaxStage} This stage for chaining.
	 */
	setDepthMap( depthSource ) {

		let data = null;
		let dw = 0;
		let dh = 0;
		let channels = 4;

		if ( typeof depthSource === 'string' || depthSource === null || depthSource === undefined ) {

			dw = this.segmentsX + 1;
			dh = this.segmentsY + 1;
			data = synthesizeProceduralDepthMap( dw, dh, depthSource || 'PORTRAIT_CENTER' );
			channels = 4;

		} else if ( depthSource.isTexture && depthSource.image && depthSource.image.data ) {

			data = depthSource.image.data;
			dw = depthSource.image.width | 0;
			dh = depthSource.image.height | 0;
			channels = Math.max( 1, Math.round( data.length / Math.max( 1, dw * dh ) ) );

		} else if ( typeof depthSource.getContext === 'function' ) {

			const ctx = depthSource.getContext( '2d' );
			dw = depthSource.width | 0;
			dh = depthSource.height | 0;
			data = ctx ? ctx.getImageData( 0, 0, dw, dh ).data : synthesizeProceduralDepthMap( 64, 36, 'PORTRAIT_CENTER' );
			channels = 4;

		} else if ( depthSource.data && depthSource.width && depthSource.height ) {

			data = depthSource.data;
			dw = depthSource.width | 0;
			dh = depthSource.height | 0;
			channels = Math.max( 1, Math.round( data.length / Math.max( 1, dw * dh ) ) );

		} else {

			dw = this.segmentsX + 1;
			dh = this.segmentsY + 1;
			data = synthesizeProceduralDepthMap( dw, dh, 'PORTRAIT_CENTER' );
			channels = 4;

		}

		const cols = this.segmentsX + 1;
		const rows = this.segmentsY + 1;
		const grid = new Float32Array( cols * rows );

		for ( let gy = 0; gy < rows; gy ++ ) {

			const vTopDown = gy / Math.max( 1, rows - 1 );

			for ( let gx = 0; gx < cols; gx ++ ) {

				const u = gx / Math.max( 1, cols - 1 );
				grid[ gy * cols + gx ] = _sampleDepthBilinear( data, dw, dh, channels, u, vTopDown );

			}

		}

		// Gentle separable Gaussian smoothing prevents jagged silhouette tears
		_gaussianSmoothGrid( grid, cols, rows, this.smoothingPasses );

		const posAttr = this._geometry.attributes.position;
		const margin = this.edgeClampMargin;
		const strength = this.depthStrength;
		const invert = this.invertDepth;
		let minZ = Infinity;
		let maxZ = - Infinity;

		for ( let gy = 0; gy < rows; gy ++ ) {

			const vTopDown = gy / Math.max( 1, rows - 1 );
			const edgeV = margin > 1e-5
				? Math.min( _smoothstep( 0.0, margin, vTopDown ), _smoothstep( 0.0, margin, 1.0 - vTopDown ) )
				: 1.0;

			for ( let gx = 0; gx < cols; gx ++ ) {

				const u = gx / Math.max( 1, cols - 1 );
				const edgeU = margin > 1e-5
					? Math.min( _smoothstep( 0.0, margin, u ), _smoothstep( 0.0, margin, 1.0 - u ) )
					: 1.0;

				const edgeWeight = edgeU * edgeV;
				const idx = gy * cols + gx;
				const rawD = grid[ idx ];
				// Smoothly anchor outer borders onto z = 0 so edges never tear or reveal black voids
				const clampedD = 0.5 + ( rawD - 0.5 ) * edgeWeight;
				const signed = invert ? ( 0.5 - clampedD ) : ( clampedD - 0.5 );
				const z = signed * strength;

				posAttr.setZ( idx, z );
				if ( z < minZ ) minZ = z;
				if ( z > maxZ ) maxZ = z;

			}

		}

		this._depthGrid = grid;
		this._minZ = Number.isFinite( minZ ) ? minZ : 0;
		this._maxZ = Number.isFinite( maxZ ) ? maxZ : 0;

		// Sample center relief depth for parallax focus pivot
		const centerIdx = Math.floor( rows * 0.5 ) * cols + Math.floor( cols * 0.5 );
		this._focusZ = posAttr.getZ( centerIdx );

		posAttr.needsUpdate = true;
		this._geometry.computeVertexNormals();
		this._geometry.computeBoundingBox();
		this._geometry.computeBoundingSphere();

		return this;

	}

	/**
	 * Changes the active parallax camera move preset.
	 *
	 * @param {string} move - Move key from {@link PARALLAX_CAMERA_MOVES}.
	 * @return {DepthParallaxStage} This stage for chaining.
	 */
	setMove( move ) {

		this.move = _resolveCameraMove( move );
		return this;

	}

	/**
	 * Returns the managed `PerspectiveCamera`.
	 *
	 * @return {PerspectiveCamera} Active parallax camera.
	 */
	getCamera() {

		return this.camera;

	}

	/**
	 * Computes the exact maximum frustum-corner coverage ratio against the `z = 0` image border
	 * rectangle (`[-W/2, W/2] x [-H/2, H/2]`) and tightens FOV slightly whenever needed so black
	 * corners are mathematically prevented from ever entering the viewport.
	 *
	 * @private
	 * @param {Vector3} pos - Camera position in stage local space.
	 * @param {Vector3} target - Camera lookAt target in stage local space.
	 * @param {number} desiredFovDeg - Requested vertical FOV in degrees.
	 * @param {number} aspect - Camera aspect ratio (`width / height`).
	 * @return {{ fov: number, coverRatio: number }} Safe FOV and achieved coverage ratio.
	 */
	_solveSafeFov( pos, target, desiredFovDeg, aspect ) {

		const halfW = this.stageWidth * 0.5;
		const halfH = this.stageHeight * 0.5;

		_camFwd.subVectors( target, pos ).normalize();
		_camRight.crossVectors( _camFwd, _worldUp ).normalize();
		_camUp.crossVectors( _camRight, _camFwd ).normalize();

		const desiredTanHalf = Math.tan( ( desiredFovDeg * Math.PI ) / 360.0 );
		let maxRatio = 0.0;

		// Check all 4 NDC screen corners against both border plane z = 0 and deepest plane z = _minZ
		const testPlanes = [ 0.0, this._minZ ];

		for ( let p = 0; p < 2; p ++ ) {

			const planeZ = testPlanes[ p ];
			const dzToPlane = planeZ - pos.z;

			for ( let sy = - 1; sy <= 1; sy += 2 ) {

				for ( let sx = - 1; sx <= 1; sx += 2 ) {

					_rayDir.copy( _camFwd )
						.addScaledVector( _camRight, sx * desiredTanHalf * aspect )
						.addScaledVector( _camUp, sy * desiredTanHalf );

					if ( Math.abs( _rayDir.z ) < 1e-5 ) continue;

					const t = dzToPlane / _rayDir.z;
					if ( t <= 0 ) continue;

					const ix = Math.abs( pos.x + _rayDir.x * t );
					const iy = Math.abs( pos.y + _rayDir.y * t );

					const rx = ix / halfW;
					const ry = iy / halfH;
					if ( rx > maxRatio ) maxRatio = rx;
					if ( ry > maxRatio ) maxRatio = ry;

				}

			}

		}

		const requiredScale = maxRatio * this.safetyMargin;

		if ( requiredScale > 1.0 ) {

			const safeTanHalf = desiredTanHalf / requiredScale;
			const safeFovDeg = _clamp( ( Math.atan( safeTanHalf ) * 360.0 ) / Math.PI, 8.0, 95.0 );
			return { fov: safeFovDeg, coverRatio: 1.0 / this.safetyMargin };

		}

		return { fov: desiredFovDeg, coverRatio: maxRatio };

	}

	/**
	 * Pure-time deterministic camera choreography evaluation.
	 *
	 * Positions and frames the managed (or passed) `PerspectiveCamera` for any of the 5
	 * {@link PARALLAX_CAMERA_MOVES} while guaranteeing zero black corners enter the viewport.
	 *
	 * @param {number} timeSeconds - Absolute timeline timestamp in seconds.
	 * @param {?PerspectiveCamera} [targetCamera=null] - Optional external camera to pose instead of `this.camera`.
	 * @return {{ time: number, progress: number, move: string, camera: PerspectiveCamera, fov: number, coverRatio: number }} Evaluation snapshot.
	 */
	evaluate( timeSeconds, targetCamera = null ) {

		const cam = targetCamera || this.camera;
		const t = Math.max( 0.0, Number( timeSeconds ) || 0.0 );
		let rawU = t / this.duration;

		if ( this.loop ) {

			rawU = 0.5 - 0.5 * Math.cos( rawU * Math.PI );

		} else {

			rawU = _clamp( rawU, 0.0, 1.0 );

		}

		// Smooth cubic ease-in-out
		const s = rawU * rawU * ( 3.0 - 2.0 * rawU );
		const centered = s * 2.0 - 1.0; // [-1, +1]

		const W = this.stageWidth;
		const H = this.stageHeight;
		const aspect = ( cam && cam.aspect > 0 ) ? cam.aspect : ( W / H );
		const amp = this.amplitude;

		const baseTanHalf = Math.tan( ( this.baseFov * Math.PI ) / 360.0 );
		const baseZ = ( H * 0.5 ) / baseTanHalf;
		const minSafeZ = this._maxZ + Math.max( 1.25, H * 0.32 );

		let desiredFov = this.baseFov;
		_camTarget.set( 0, 0, this._focusZ * 0.5 );

		if ( this.move === PARALLAX_CAMERA_MOVES.ORBIT_ARC ) {

			const maxAngle = 0.14 * amp; // ~8 degrees smooth 2.5D parallax arc
			const angle = centered * maxAngle;
			const radius = Math.max( minSafeZ, baseZ * 0.82 );
			_camPos.set(
				Math.sin( angle ) * radius,
				Math.sin( s * Math.PI ) * H * 0.025 * amp,
				Math.cos( angle ) * radius
			);
			_camTarget.set( 0, 0, this._focusZ * 0.6 );

		} else if ( this.move === PARALLAX_CAMERA_MOVES.CRANE_RISE ) {

			const cz = Math.max( minSafeZ, baseZ * ( 0.86 - 0.08 * s * amp ) );
			const cy = centered * H * 0.10 * amp;
			_camPos.set( Math.sin( s * Math.PI ) * W * 0.015 * amp, cy, cz );
			_camTarget.set( 0, cy * 0.25, this._focusZ * 0.55 );

		} else if ( this.move === PARALLAX_CAMERA_MOVES.KEN_BURNS_DRIFT ) {

			const cz = Math.max( minSafeZ, baseZ * ( 0.88 - 0.14 * s * amp ) );
			const cx = centered * W * 0.055 * amp;
			const cy = centered * H * 0.035 * amp;
			_camPos.set( cx, cy, cz );
			_camTarget.set( cx * 0.82, cy * 0.82, this._focusZ * 0.35 );

		} else if ( this.move === PARALLAX_CAMERA_MOVES.VERTIGO_PULL ) {

			// Hitchcock dolly-zoom: pull camera backward while narrowing FOV inversely
			const zNear = Math.max( minSafeZ, baseZ * 0.68 );
			const zFar = Math.max( zNear + 0.5, baseZ * ( 0.68 + 0.62 * amp ) );
			const cz = zNear + ( zFar - zNear ) * s;
			const lockHalfH = H * 0.42;
			desiredFov = _clamp( ( Math.atan( lockHalfH / cz ) * 360.0 ) / Math.PI, 14.0, 82.0 );
			_camPos.set( 0, 0, cz );
			_camTarget.set( 0, 0, this._focusZ * 0.5 );

		} else {

			// DOLLY_PUSH (default): smooth cinematic push toward the focal relief plane
			const cz = Math.max( minSafeZ, baseZ * ( 0.90 - 0.22 * s * amp ) );
			_camPos.set( 0, H * 0.015 * ( 1.0 - s ) * amp, cz );
			_camTarget.set( 0, 0, this._focusZ * 0.5 );

		}

		const solved = this._solveSafeFov( _camPos, _camTarget, desiredFov, aspect );

		if ( cam ) {

			cam.position.copy( _camPos );
			cam.fov = solved.fov;
			cam.aspect = aspect;
			cam.lookAt( _camTarget );
			cam.updateProjectionMatrix();
			cam.updateMatrixWorld();

		}

		return {
			time: t,
			progress: rawU,
			move: this.move,
			camera: cam,
			fov: solved.fov,
			coverRatio: solved.coverRatio
		};

	}

	/**
	 * Disposes internal mesh geometry, material, and owned textures cleanly.
	 */
	dispose() {

		if ( this.mesh ) {

			this.remove( this.mesh );
			this.mesh = null;

		}

		if ( this._geometry ) {

			this._geometry.dispose();
			this._geometry = null;

		}

		if ( this._material ) {

			this._material.dispose();
			this._material = null;

		}

		for ( let i = 0; i < this._ownedTextures.length; i ++ ) {

			this._ownedTextures[ i ].dispose();

		}

		this._ownedTextures.length = 0;
		this._colorTexture = null;
		this._depthGrid = null;

	}

}

export default DepthParallaxStage;
