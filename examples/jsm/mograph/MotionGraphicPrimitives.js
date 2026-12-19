/**
 * High-craft 3D Explainer & Broadcast Motion Graphics primitives for Rusty3JS:
 * - {@link AnimatedSplineTube} — GPU draw-range animated 3D curve tube with tangent-tracked arrowhead
 * - {@link ProgressArc3D} — Beveled 3D radial progress gauge with zero-GC draw-range sweep & moving end caps
 * - {@link Callout3D} — Choreographed 3D explainer callout (pin pop -> 2-segment leader elbow -> glass label card)
 * - {@link BarChart3D} — Data-driven 3D studio bar chart with pure-time staggered animated growth
 *
 * 100% WebGL + WebGPU + headless Node safe (imports exclusively from `'three'`).
 *
 * @module MotionGraphicPrimitives
 */

import {
	BoxGeometry,
	BufferAttribute,
	BufferGeometry,
	CanvasTexture,
	CatmullRomCurve3,
	Color,
	ConeGeometry,
	CylinderGeometry,
	DataTexture,
	ExtrudeGeometry,
	Float32BufferAttribute,
	Group,
	LinearFilter,
	Mesh,
	MeshStandardMaterial,
	PlaneGeometry,
	RGBAFormat,
	Shape,
	SphereGeometry,
	SRGBColorSpace,
	TubeGeometry,
	UnsignedByteType,
	Vector3
} from 'three';

const TWO_PI = Math.PI * 2;
const INV_SQRT2 = Math.SQRT1_2;

const DEFAULT_BAR_PALETTE = [
	0x38bdf8,
	0x818cf8,
	0x34d399,
	0xfbbf24,
	0xf472b6,
	0xfb923c
];

// Reusable module-scoped scratch vectors — zero per-frame heap allocations
const _vUp = /*@__PURE__*/ new Vector3( 0, 1, 0 );
const _vTangent = /*@__PURE__*/ new Vector3();
const _vDir = /*@__PURE__*/ new Vector3();
const _tmpColor = /*@__PURE__*/ new Color();

/**
 * Clamps `value` to `[min, max]`.
 *
 * @private
 * @param {number} value - Input value.
 * @param {number} min - Lower bound.
 * @param {number} max - Upper bound.
 * @return {number} Clamped value.
 */
function _clamp( value, min, max ) {

	return value < min ? min : ( value > max ? max : value );

}

/**
 * Converts a `Vector3`, numeric tuple `[x, y, z]`, or `{ x, y, z }` into a new `Vector3`.
 *
 * @private
 * @param {Vector3|Array<number>|Object|undefined} value - Input vector specification.
 * @param {number} dx - Default X.
 * @param {number} dy - Default Y.
 * @param {number} dz - Default Z.
 * @return {Vector3} Constructed `Vector3`.
 */
function _toVector3( value, dx = 0, dy = 0, dz = 0 ) {

	if ( value === undefined || value === null ) return new Vector3( dx, dy, dz );
	if ( value.isVector3 ) return value.clone();
	if ( Array.isArray( value ) ) {

		return new Vector3(
			value[ 0 ] !== undefined ? value[ 0 ] : dx,
			value[ 1 ] !== undefined ? value[ 1 ] : dy,
			value[ 2 ] !== undefined ? value[ 2 ] : dz
		);

	}

	return new Vector3(
		value.x !== undefined ? value.x : dx,
		value.y !== undefined ? value.y : dy,
		value.z !== undefined ? value.z : dz
	);

}

const PRIMITIVE_EASINGS = {
	linear( t ) {

		return t;

	},
	quadOut( t ) {

		return 1 - ( 1 - t ) * ( 1 - t );

	},
	cubicOut( t ) {

		const u = 1 - t;
		return 1 - u * u * u;

	},
	cubicInOut( t ) {

		return t < 0.5 ? 4 * t * t * t : 1 - Math.pow( - 2 * t + 2, 3 ) * 0.5;

	},
	backOut( t ) {

		const c1 = 1.70158;
		const c3 = c1 + 1;
		const u = t - 1;
		return 1 + c3 * u * u * u + c1 * u * u;

	}
};

/**
 * Resolves an easing identifier or callable function.
 *
 * @private
 * @param {string|Function|undefined} easing - Easing name or function.
 * @return {Function} Easing function.
 */
function _resolveEasing( easing ) {

	if ( typeof easing === 'function' ) return easing;
	if ( typeof easing === 'string' && PRIMITIVE_EASINGS[ easing ] ) return PRIMITIVE_EASINGS[ easing ];
	return PRIMITIVE_EASINGS.cubicOut;

}

/**
 * Builds an indexed 3D beveled annular arc `BufferGeometry` whose index buffer is
 * ordered strictly slice-by-slice along the angular sweep so `setDrawRange` sweeps
 * cleanly around the ring with zero geometry rebuilds.
 *
 * @private
 * @param {number} innerRadius - Inner ring radius.
 * @param {number} outerRadius - Outer ring radius.
 * @param {number} depth - Extrusion depth along Z.
 * @param {number} bevelSize - Corner chamfer size.
 * @param {number} startAngle - Starting angle in radians.
 * @param {number} maxAngle - Total angular sweep in radians (positive CCW, negative CW).
 * @param {number} segments - Number of angular segments.
 * @return {{ geometry: BufferGeometry, indicesPerSegment: number }} Generated geometry and per-segment index count.
 */
function _buildBeveledArcGeometry( innerRadius, outerRadius, depth, bevelSize, startAngle, maxAngle, segments ) {

	const rIn = Math.max( 0.001, Math.min( innerRadius, outerRadius - 0.002 ) );
	const rOut = Math.max( rIn + 0.002, outerRadius );
	const halfD = Math.max( 0.001, depth * 0.5 );
	const b = _clamp( bevelSize, 0, Math.min( ( rOut - rIn ) * 0.35, halfD * 0.45 ) );

	// 8 flat-shaded studio profile strips around the rectangular cross-section (r, z):
	// Each strip is [ r0, z0, r1, z1, nr, nz ] with outward analytical normal (nr * cos, nr * sin, nz)
	const strips = [
		// Front face
		[ rIn + b, halfD, rOut - b, halfD, 0, 1 ],
		// Outer-front bevel
		[ rOut - b, halfD, rOut, halfD - b, INV_SQRT2, INV_SQRT2 ],
		// Outer rim
		[ rOut, halfD - b, rOut, - halfD + b, 1, 0 ],
		// Outer-back bevel
		[ rOut, - halfD + b, rOut - b, - halfD, INV_SQRT2, - INV_SQRT2 ],
		// Back face
		[ rOut - b, - halfD, rIn + b, - halfD, 0, - 1 ],
		// Inner-back bevel
		[ rIn + b, - halfD, rIn, - halfD + b, - INV_SQRT2, - INV_SQRT2 ],
		// Inner rim
		[ rIn, - halfD + b, rIn, halfD - b, - 1, 0 ],
		// Inner-front bevel
		[ rIn, halfD - b, rIn + b, halfD, - INV_SQRT2, INV_SQRT2 ]
	];

	const stripCount = strips.length;
	const vertsPerSlice = stripCount * 2;
	const totalVerts = ( segments + 1 ) * vertsPerSlice;
	const indicesPerSegment = stripCount * 6;
	const totalIndices = segments * indicesPerSegment;

	const positions = new Float32Array( totalVerts * 3 );
	const normals = new Float32Array( totalVerts * 3 );
	const uvs = new Float32Array( totalVerts * 2 );
	const indices = totalVerts > 65535 ? new Uint32Array( totalIndices ) : new Uint16Array( totalIndices );

	let pCursor = 0;
	let uvCursor = 0;

	for ( let s = 0; s <= segments; s ++ ) {

		const u = s / segments;
		const theta = startAngle + u * maxAngle;
		const cosT = Math.cos( theta );
		const sinT = Math.sin( theta );

		for ( let k = 0; k < stripCount; k ++ ) {

			const st = strips[ k ];
			const r0 = st[ 0 ];
			const z0 = st[ 1 ];
			const r1 = st[ 2 ];
			const z1 = st[ 3 ];
			const nr = st[ 4 ];
			const nz = st[ 5 ];

			const nx = nr * cosT;
			const ny = nr * sinT;

			// Vertex 0 of strip
			positions[ pCursor ] = r0 * cosT;
			positions[ pCursor + 1 ] = r0 * sinT;
			positions[ pCursor + 2 ] = z0;
			normals[ pCursor ] = nx;
			normals[ pCursor + 1 ] = ny;
			normals[ pCursor + 2 ] = nz;
			pCursor += 3;

			uvs[ uvCursor ] = u;
			uvs[ uvCursor + 1 ] = k / stripCount;
			uvCursor += 2;

			// Vertex 1 of strip
			positions[ pCursor ] = r1 * cosT;
			positions[ pCursor + 1 ] = r1 * sinT;
			positions[ pCursor + 2 ] = z1;
			normals[ pCursor ] = nx;
			normals[ pCursor + 1 ] = ny;
			normals[ pCursor + 2 ] = nz;
			pCursor += 3;

			uvs[ uvCursor ] = u;
			uvs[ uvCursor + 1 ] = ( k + 1 ) / stripCount;
			uvCursor += 2;

		}

	}

	const reverseWinding = maxAngle < 0;
	let iCursor = 0;

	for ( let s = 0; s < segments; s ++ ) {

		const sliceA = s * vertsPerSlice;
		const sliceB = ( s + 1 ) * vertsPerSlice;

		for ( let k = 0; k < stripCount; k ++ ) {

			const a = sliceA + k * 2;
			const bIdx = a + 1;
			const d = sliceB + k * 2;
			const c = d + 1;

			if ( ! reverseWinding ) {

				indices[ iCursor ++ ] = a;
				indices[ iCursor ++ ] = bIdx;
				indices[ iCursor ++ ] = d;
				indices[ iCursor ++ ] = bIdx;
				indices[ iCursor ++ ] = c;
				indices[ iCursor ++ ] = d;

			} else {

				indices[ iCursor ++ ] = a;
				indices[ iCursor ++ ] = d;
				indices[ iCursor ++ ] = bIdx;
				indices[ iCursor ++ ] = bIdx;
				indices[ iCursor ++ ] = d;
				indices[ iCursor ++ ] = c;

			}

		}

	}

	const geometry = new BufferGeometry();
	geometry.setAttribute( 'position', new Float32BufferAttribute( positions, 3 ) );
	geometry.setAttribute( 'normal', new Float32BufferAttribute( normals, 3 ) );
	geometry.setAttribute( 'uv', new Float32BufferAttribute( uvs, 2 ) );
	geometry.setIndex( new BufferAttribute( indices, 1 ) );
	geometry.computeBoundingSphere();

	return { geometry, indicesPerSegment };

}

/**
 * Builds an 8-sided chamfered planar end-cap matching {@link _buildBeveledArcGeometry}
 * in the `(X = radius, Y = 0, Z = depth)` half-plane.
 *
 * @private
 * @param {number} innerRadius - Inner radius.
 * @param {number} outerRadius - Outer radius.
 * @param {number} depth - Extrusion depth along Z.
 * @param {number} bevelSize - Corner chamfer size.
 * @param {boolean} facePositiveY - Normal direction (`+Y` for leading cap, `-Y` for start cap).
 * @return {BufferGeometry} Solid beveled cap geometry.
 */
function _buildArcEndCapGeometry( innerRadius, outerRadius, depth, bevelSize, facePositiveY ) {

	const rIn = Math.max( 0.001, Math.min( innerRadius, outerRadius - 0.002 ) );
	const rOut = Math.max( rIn + 0.002, outerRadius );
	const halfD = Math.max( 0.001, depth * 0.5 );
	const b = _clamp( bevelSize, 0, Math.min( ( rOut - rIn ) * 0.35, halfD * 0.45 ) );

	const rMid = ( rIn + rOut ) * 0.5;
	const ring = [
		[ rIn + b, halfD ],
		[ rOut - b, halfD ],
		[ rOut, halfD - b ],
		[ rOut, - halfD + b ],
		[ rOut - b, - halfD ],
		[ rIn + b, - halfD ],
		[ rIn, - halfD + b ],
		[ rIn, halfD - b ]
	];

	const ny = facePositiveY ? 1 : - 1;
	const positions = [ rMid, 0, 0 ];
	const normals = [ 0, ny, 0 ];
	const uvs = [ 0.5, 0.5 ];

	for ( let i = 0; i < ring.length; i ++ ) {

		const r = ring[ i ][ 0 ];
		const z = ring[ i ][ 1 ];
		positions.push( r, 0, z );
		normals.push( 0, ny, 0 );
		uvs.push( ( r - rIn ) / ( rOut - rIn ), ( z + halfD ) / ( halfD * 2 ) );

	}

	const indices = [];
	const n = ring.length;

	for ( let i = 0; i < n; i ++ ) {

		const curr = 1 + i;
		const next = 1 + ( ( i + 1 ) % n );

		// Cross product of (curr - center) x (next - center) points in +Y for this (r, z) ring order
		if ( facePositiveY ) {

			indices.push( 0, curr, next );

		} else {

			indices.push( 0, next, curr );

		}

	}

	const geometry = new BufferGeometry();
	geometry.setAttribute( 'position', new Float32BufferAttribute( positions, 3 ) );
	geometry.setAttribute( 'normal', new Float32BufferAttribute( normals, 3 ) );
	geometry.setAttribute( 'uv', new Float32BufferAttribute( uvs, 2 ) );
	geometry.setIndex( indices );
	geometry.computeBoundingSphere();

	return geometry;

}

/**
 * Builds a rounded-rectangle 2D `Shape` centered at `(0, 0)`.
 *
 * @private
 * @param {number} width - Card width.
 * @param {number} height - Card height.
 * @param {number} radius - Corner radius.
 * @return {Shape} Rounded rectangle shape.
 */
function _createRoundedRectShape( width, height, radius ) {

	const hw = width * 0.5;
	const hh = height * 0.5;
	const r = _clamp( radius, 0, Math.min( hw, hh ) * 0.9 );

	const shape = new Shape();
	shape.moveTo( - hw + r, - hh );
	shape.lineTo( hw - r, - hh );
	shape.quadraticCurveTo( hw, - hh, hw, - hh + r );
	shape.lineTo( hw, hh - r );
	shape.quadraticCurveTo( hw, hh, hw - r, hh );
	shape.lineTo( - hw + r, hh );
	shape.quadraticCurveTo( - hw, hh, - hw, hh - r );
	shape.lineTo( - hw, - hh + r );
	shape.quadraticCurveTo( - hw, - hh, - hw + r, - hh );

	return shape;

}

/**
 * Creates a studio broadcast label texture for {@link Callout3D}.
 * Uses `CanvasTexture` when `document` or `OffscreenCanvas` is available;
 * gracefully falls back to a clean procedural RGBA `DataTexture` in headless Node.
 *
 * @private
 * @param {string} title - Primary callout title.
 * @param {string} subtitle - Secondary subtitle line.
 * @param {number|string|Color} accentColor - Accent stripe color.
 * @param {number|string|Color} cardColor - Card background color.
 * @param {string} textColor - CSS text color.
 * @return {CanvasTexture|DataTexture} Ready-to-use sRGB label texture.
 */
function _createCalloutCardTexture( title, subtitle, accentColor, cardColor, textColor ) {

	const accentCss = '#' + _tmpColor.set( accentColor ).getHexString();
	const cardCss = '#' + _tmpColor.set( cardColor ).getHexString();

	let canvas = null;

	if ( typeof document !== 'undefined' && typeof document.createElement === 'function' ) {

		canvas = document.createElement( 'canvas' );
		canvas.width = 512;
		canvas.height = 256;

	} else if ( typeof globalThis !== 'undefined' && typeof globalThis[ 'OffscreenCanvas' ] === 'function' ) {

		const OffscreenCtor = globalThis[ 'OffscreenCanvas' ];
		canvas = new OffscreenCtor( 512, 256 );

	}

	if ( canvas && typeof canvas.getContext === 'function' ) {

		const ctx = canvas.getContext( '2d' );

		if ( ctx ) {

			ctx.fillStyle = cardCss;
			ctx.fillRect( 0, 0, 512, 256 );

			// Studio accent left bar & top hairline
			ctx.fillStyle = accentCss;
			ctx.fillRect( 0, 0, 18, 256 );
			ctx.fillRect( 0, 0, 512, 4 );

			ctx.fillStyle = textColor;
			ctx.font = 'bold 44px sans-serif';
			ctx.textBaseline = 'middle';
			ctx.fillText( String( title ), 40, subtitle ? 96 : 128, 444 );

			if ( subtitle ) {

				ctx.globalAlpha = 0.78;
				ctx.font = '28px sans-serif';
				ctx.fillText( String( subtitle ), 40, 164, 444 );
				ctx.globalAlpha = 1;

			}

			const tex = new CanvasTexture( canvas );
			tex.colorSpace = SRGBColorSpace;
			tex.needsUpdate = true;
			return tex;

		}

	}

	// Headless Node fallback: procedural studio panel DataTexture with accent bar & highlight border
	const w = 64;
	const h = 32;
	const data = new Uint8Array( w * h * 4 );

	const cBg = new Color( cardColor );
	const cAcc = new Color( accentColor );
	const bgR = Math.round( cBg.r * 255 );
	const bgG = Math.round( cBg.g * 255 );
	const bgB = Math.round( cBg.b * 255 );
	const accR = Math.round( cAcc.r * 255 );
	const accG = Math.round( cAcc.g * 255 );
	const accB = Math.round( cAcc.b * 255 );

	for ( let y = 0; y < h; y ++ ) {

		for ( let x = 0; x < w; x ++ ) {

			const idx = ( y * w + x ) * 4;
			const isAccent = x < 3 || y === h - 1;

			if ( isAccent ) {

				data[ idx ] = accR;
				data[ idx + 1 ] = accG;
				data[ idx + 2 ] = accB;
				data[ idx + 3 ] = 255;

			} else {

				const grad = 0.85 + 0.15 * ( y / h );
				data[ idx ] = Math.min( 255, Math.round( bgR * grad ) );
				data[ idx + 1 ] = Math.min( 255, Math.round( bgG * grad ) );
				data[ idx + 2 ] = Math.min( 255, Math.round( bgB * grad ) );
				data[ idx + 3 ] = 235;

			}

		}

	}

	const tex = new DataTexture( data, w, h, RGBAFormat, UnsignedByteType );
	tex.colorSpace = SRGBColorSpace;
	tex.minFilter = LinearFilter;
	tex.magFilter = LinearFilter;
	tex.needsUpdate = true;
	return tex;

}

/**
 * Animated 3D spline tube with zero-rebuild GPU draw-range reveal and optional
 * tangent-aligned arrowhead tip tracking `curve.getPointAt( p )` & `curve.getTangentAt( p )`.
 *
 * @augments Group
 */
class AnimatedSplineTube extends Group {

	/**
	 * Constructs a new `AnimatedSplineTube`.
	 *
	 * @param {Curve|Array<Vector3>|Object} curveOrOptions - Source 3D `Curve`, array of `Vector3` points, or options object with `curve`/`points`.
	 * @param {Object} [options={}] - Styling and tessellation options.
	 * @param {number} [options.tubularSegments=64] - Segments along curve length.
	 * @param {number} [options.radius=0.05] - Tube radius.
	 * @param {number} [options.radialSegments=12] - Cross-section radial segments.
	 * @param {boolean} [options.closed=false] - Whether the tube is closed.
	 * @param {Color|number|string} [options.color=0x38bdf8] - Base material color.
	 * @param {Color|number|string} [options.emissive=0x000000] - Emissive glow color.
	 * @param {number} [options.emissiveIntensity=0] - Emissive intensity.
	 * @param {number} [options.roughness=0.35] - PBR roughness.
	 * @param {number} [options.metalness=0.1] - PBR metalness.
	 * @param {?Material} [options.material=null] - Optional externally managed material.
	 * @param {boolean} [options.arrowhead=true] - Whether to include a tangent-tracked cone arrowhead.
	 * @param {number} [options.arrowRadius] - Cone base radius (defaults to `radius * 2.6`).
	 * @param {number} [options.arrowLength] - Cone height (defaults to `radius * 6.5`).
	 * @param {number} [options.arrowRadialSegments=16] - Cone radial segments.
	 * @param {number} [options.progress=1] - Initial draw progress in `[0, 1]`.
	 * @param {boolean} [options.castShadow=true] - Shadow casting flag.
	 * @param {boolean} [options.receiveShadow=true] - Shadow receiving flag.
	 */
	constructor( curveOrOptions, options = {} ) {

		super();

		this.isAnimatedSplineTube = true;
		this.type = 'AnimatedSplineTube';

		let curve;
		let opts = options;

		if ( curveOrOptions && typeof curveOrOptions.getPointAt === 'function' ) {

			curve = curveOrOptions;

		} else if ( Array.isArray( curveOrOptions ) ) {

			curve = new CatmullRomCurve3( curveOrOptions );

		} else if ( curveOrOptions && typeof curveOrOptions === 'object' ) {

			opts = curveOrOptions;

			if ( opts.curve && typeof opts.curve.getPointAt === 'function' ) {

				curve = opts.curve;

			} else if ( Array.isArray( opts.points ) ) {

				curve = new CatmullRomCurve3( opts.points );

			}

		}

		if ( ! curve ) {

			curve = new CatmullRomCurve3( [
				new Vector3( 0, 0, 0 ),
				new Vector3( 1, 0.5, 0 ),
				new Vector3( 2, 0, 0 )
			] );

		}

		this.curve = curve;
		this.tubularSegments = Math.max( 2, Math.floor( opts.tubularSegments !== undefined ? opts.tubularSegments : 64 ) );
		this.radius = opts.radius !== undefined ? opts.radius : 0.05;
		this.radialSegments = Math.max( 3, Math.floor( opts.radialSegments !== undefined ? opts.radialSegments : 12 ) );
		this.closed = Boolean( opts.closed );

		const castShadow = opts.castShadow !== undefined ? Boolean( opts.castShadow ) : true;
		const receiveShadow = opts.receiveShadow !== undefined ? Boolean( opts.receiveShadow ) : true;

		this.tubeGeometry = new TubeGeometry(
			this.curve,
			this.tubularSegments,
			this.radius,
			this.radialSegments,
			this.closed
		);

		this._indicesPerSegment = this.radialSegments * 6;
		this._totalIndices = this.tubeGeometry.index ? this.tubeGeometry.index.count : 0;

		if ( opts.material ) {

			this.material = opts.material;
			this._ownsMaterial = false;

		} else {

			this.material = new MeshStandardMaterial( {
				color: opts.color !== undefined ? opts.color : 0x38bdf8,
				emissive: opts.emissive !== undefined ? opts.emissive : 0x000000,
				emissiveIntensity: opts.emissiveIntensity !== undefined ? opts.emissiveIntensity : 0,
				roughness: opts.roughness !== undefined ? opts.roughness : 0.35,
				metalness: opts.metalness !== undefined ? opts.metalness : 0.1
			} );
			this._ownsMaterial = true;

		}

		this.tubeMesh = new Mesh( this.tubeGeometry, this.material );
		this.tubeMesh.castShadow = castShadow;
		this.tubeMesh.receiveShadow = receiveShadow;
		this.add( this.tubeMesh );

		this.arrowheadGeometry = null;
		this.arrowheadMesh = null;

		const hasArrowhead = opts.arrowhead !== undefined ? Boolean( opts.arrowhead ) : true;

		if ( hasArrowhead ) {

			const arrowRadius = opts.arrowRadius !== undefined ? opts.arrowRadius : this.radius * 2.6;
			const arrowLength = opts.arrowLength !== undefined ? opts.arrowLength : this.radius * 6.5;
			const arrowRadialSegments = Math.max( 4, Math.floor( opts.arrowRadialSegments !== undefined ? opts.arrowRadialSegments : 16 ) );

			this.arrowheadGeometry = new ConeGeometry( arrowRadius, arrowLength, arrowRadialSegments );
			// Place cone base at local y = 0 so its apex extends forward along +Y along the curve tangent
			this.arrowheadGeometry.translate( 0, arrowLength * 0.5, 0 );

			this.arrowheadMesh = new Mesh( this.arrowheadGeometry, this.material );
			this.arrowheadMesh.castShadow = castShadow;
			this.arrowheadMesh.receiveShadow = receiveShadow;
			this.add( this.arrowheadMesh );

		}

		this.progress = 1;
		this.setProgress( opts.progress !== undefined ? opts.progress : 1 );

	}

	/**
	 * Pure-time updates the visible tube draw range and positions/orients the optional
	 * arrowhead along the exact curve point and tangent at `p` (`0..1`).
	 * Zero geometry rebuilds and zero heap allocations.
	 *
	 * @param {number} p - Normalized progression in `[0, 1]`.
	 * @return {AnimatedSplineTube} A reference to this instance.
	 */
	setProgress( p ) {

		const clamped = _clamp( Number.isFinite( p ) ? p : 0, 0, 1 );
		this.progress = clamped;

		const visibleSegments = Math.round( clamped * this.tubularSegments );
		const visibleIndices = visibleSegments * this._indicesPerSegment;

		this.tubeGeometry.setDrawRange( 0, visibleIndices );
		this.tubeMesh.visible = visibleIndices > 0;

		if ( this.arrowheadMesh !== null ) {

			if ( clamped <= 1e-4 ) {

				this.arrowheadMesh.visible = false;

			} else {

				this.arrowheadMesh.visible = true;
				this.curve.getPointAt( clamped, this.arrowheadMesh.position );
				this.curve.getTangentAt( clamped, _vTangent );

				if ( _vTangent.lengthSq() > 1e-10 ) {

					_vTangent.normalize();
					this.arrowheadMesh.quaternion.setFromUnitVectors( _vUp, _vTangent );

				}

				const tipScale = clamped < 0.05 ? clamped / 0.05 : 1;
				this.arrowheadMesh.scale.setScalar( tipScale );

			}

		}

		return this;

	}

	/**
	 * Disposes all internally created geometries and materials.
	 */
	dispose() {

		if ( this.tubeGeometry ) {

			this.tubeGeometry.dispose();
			this.tubeGeometry = null;

		}

		if ( this.arrowheadGeometry ) {

			this.arrowheadGeometry.dispose();
			this.arrowheadGeometry = null;

		}

		if ( this._ownsMaterial && this.material ) {

			this.material.dispose();
			this.material = null;

		}

	}

}

/**
 * Sleek beveled 3D radial progress gauge/ring with optional recessed background track
 * and active glowing fill arc driven via zero-GC draw-range sweep.
 *
 * @augments Group
 */
class ProgressArc3D extends Group {

	/**
	 * Constructs a new `ProgressArc3D`.
	 *
	 * @param {Object} [options={}] - Radial gauge configuration.
	 * @param {number} [options.startAngle=0] - Starting angle in radians.
	 * @param {number} [options.maxAngle=Math.PI*2] - Maximum angular sweep in radians.
	 * @param {number} [options.innerRadius=0.72] - Inner ring radius.
	 * @param {number} [options.outerRadius=1.0] - Outer ring radius.
	 * @param {number} [options.depth=0.14] - Extrusion depth along Z.
	 * @param {number} [options.bevelSize=0.02] - Bevel chamfer width.
	 * @param {number} [options.segments=96] - Angular segment resolution.
	 * @param {boolean} [options.showTrack=true] - Whether to render a background track ring.
	 * @param {Color|number|string} [options.color=0x38bdf8] - Active fill arc albedo.
	 * @param {Color|number|string} [options.emissive=0x0ea5e9] - Active fill arc emissive glow.
	 * @param {number} [options.emissiveIntensity=0.55] - Emissive intensity.
	 * @param {Color|number|string} [options.trackColor=0x1e293b] - Background track color.
	 * @param {number} [options.trackOpacity=0.45] - Background track opacity.
	 * @param {number} [options.roughness=0.25] - PBR roughness.
	 * @param {number} [options.metalness=0.2] - PBR metalness.
	 * @param {number} [options.progress=1] - Initial progress in `[0, 1]`.
	 * @param {boolean} [options.castShadow=true] - Shadow casting flag.
	 * @param {boolean} [options.receiveShadow=true] - Shadow receiving flag.
	 */
	constructor( options = {} ) {

		super();

		this.isProgressArc3D = true;
		this.type = 'ProgressArc3D';

		this.startAngle = options.startAngle !== undefined ? options.startAngle : 0;
		this.maxAngle = options.maxAngle !== undefined ? options.maxAngle : TWO_PI;
		this.innerRadius = options.innerRadius !== undefined ? options.innerRadius : 0.72;
		this.outerRadius = options.outerRadius !== undefined ? options.outerRadius : 1.0;
		this.depth = options.depth !== undefined ? options.depth : 0.14;
		this.bevelSize = options.bevelSize !== undefined ? options.bevelSize : 0.02;
		this.segments = Math.max( 6, Math.floor( options.segments !== undefined ? options.segments : 96 ) );

		const castShadow = options.castShadow !== undefined ? Boolean( options.castShadow ) : true;
		const receiveShadow = options.receiveShadow !== undefined ? Boolean( options.receiveShadow ) : true;
		const showTrack = options.showTrack !== undefined
			? Boolean( options.showTrack )
			: ( options.track !== undefined ? Boolean( options.track ) : true );

		this.arcMaterial = new MeshStandardMaterial( {
			color: options.color !== undefined ? options.color : 0x38bdf8,
			emissive: options.emissive !== undefined ? options.emissive : 0x0ea5e9,
			emissiveIntensity: options.emissiveIntensity !== undefined ? options.emissiveIntensity : 0.55,
			roughness: options.roughness !== undefined ? options.roughness : 0.25,
			metalness: options.metalness !== undefined ? options.metalness : 0.2
		} );

		const built = _buildBeveledArcGeometry(
			this.innerRadius,
			this.outerRadius,
			this.depth,
			this.bevelSize,
			this.startAngle,
			this.maxAngle,
			this.segments
		);

		this.arcGeometry = built.geometry;
		this._indicesPerSegment = built.indicesPerSegment;
		this._totalIndices = this.segments * this._indicesPerSegment;
		this._isFullCircle = Math.abs( Math.abs( this.maxAngle ) - TWO_PI ) < 1e-4;

		this.arcMesh = new Mesh( this.arcGeometry, this.arcMaterial );
		this.arcMesh.castShadow = castShadow;
		this.arcMesh.receiveShadow = receiveShadow;
		this.add( this.arcMesh );

		// Solid beveled end-caps so partial arcs stay watertight from every camera angle
		const ccw = this.maxAngle >= 0;
		this._startCapGeometry = _buildArcEndCapGeometry(
			this.innerRadius,
			this.outerRadius,
			this.depth,
			this.bevelSize,
			! ccw
		);
		this._endCapGeometry = _buildArcEndCapGeometry(
			this.innerRadius,
			this.outerRadius,
			this.depth,
			this.bevelSize,
			ccw
		);

		this.startCapMesh = new Mesh( this._startCapGeometry, this.arcMaterial );
		this.startCapMesh.rotation.z = this.startAngle;
		this.startCapMesh.castShadow = castShadow;
		this.startCapMesh.receiveShadow = receiveShadow;
		this.add( this.startCapMesh );

		this.endCapMesh = new Mesh( this._endCapGeometry, this.arcMaterial );
		this.endCapMesh.castShadow = castShadow;
		this.endCapMesh.receiveShadow = receiveShadow;
		this.add( this.endCapMesh );

		this.trackGeometry = null;
		this.trackMaterial = null;
		this.trackMesh = null;

		if ( showTrack ) {

			const trackPad = Math.min( 0.005, ( this.outerRadius - this.innerRadius ) * 0.08 );
			const trackBuilt = _buildBeveledArcGeometry(
				this.innerRadius + trackPad,
				this.outerRadius - trackPad,
				this.depth * 0.68,
				this.bevelSize * 0.65,
				this.startAngle,
				this.maxAngle,
				this.segments
			);

			const trackOpacity = options.trackOpacity !== undefined ? options.trackOpacity : 0.45;
			this.trackGeometry = trackBuilt.geometry;
			this.trackMaterial = new MeshStandardMaterial( {
				color: options.trackColor !== undefined ? options.trackColor : 0x1e293b,
				roughness: 0.55,
				metalness: 0.1,
				transparent: trackOpacity < 1,
				opacity: trackOpacity
			} );

			this.trackMesh = new Mesh( this.trackGeometry, this.trackMaterial );
			this.trackMesh.receiveShadow = receiveShadow;
			this.add( this.trackMesh );

		}

		this.progress = 1;
		this.setProgress( options.progress !== undefined ? options.progress : 1 );

	}

	/**
	 * Pure-time sets radial gauge progress `p` in `[0, 1]` using zero-GC draw-range sweep.
	 *
	 * @param {number} p - Normalized gauge fill in `[0, 1]`.
	 * @return {ProgressArc3D} A reference to this instance.
	 */
	setProgress( p ) {

		const clamped = _clamp( Number.isFinite( p ) ? p : 0, 0, 1 );
		this.progress = clamped;

		const visibleSegments = Math.round( clamped * this.segments );
		const visibleIndices = visibleSegments * this._indicesPerSegment;

		this.arcGeometry.setDrawRange( 0, visibleIndices );
		this.arcMesh.visible = visibleSegments > 0;

		const showCaps = visibleSegments > 0 && ! ( this._isFullCircle && visibleSegments === this.segments );
		this.startCapMesh.visible = showCaps;
		this.endCapMesh.visible = showCaps;

		if ( showCaps ) {

			const sweepAngle = ( visibleSegments / this.segments ) * this.maxAngle;
			this.endCapMesh.rotation.z = this.startAngle + sweepAngle;

		}

		return this;

	}

	/**
	 * Disposes all geometries and materials owned by this radial gauge.
	 */
	dispose() {

		if ( this.arcGeometry ) {

			this.arcGeometry.dispose();
			this.arcGeometry = null;

		}

		if ( this._startCapGeometry ) {

			this._startCapGeometry.dispose();
			this._startCapGeometry = null;

		}

		if ( this._endCapGeometry ) {

			this._endCapGeometry.dispose();
			this._endCapGeometry = null;

		}

		if ( this.arcMaterial ) {

			this.arcMaterial.dispose();
			this.arcMaterial = null;

		}

		if ( this.trackGeometry ) {

			this.trackGeometry.dispose();
			this.trackGeometry = null;

		}

		if ( this.trackMaterial ) {

			this.trackMaterial.dispose();
			this.trackMaterial = null;

		}

	}

}

/**
 * 3D explainer callout assembly featuring an anchor pin sphere, animated 2-segment
 * leader elbow, and beveled glass/studio label card with choreographed pure-time
 * `setReveal( p )` sequencing (pin pop -> leader draw -> card fade & scale in).
 *
 * @augments Group
 */
class Callout3D extends Group {

	/**
	 * Constructs a new `Callout3D`.
	 *
	 * @param {Object} [options={}] - Callout geometry, styling, and copy configuration.
	 * @param {Vector3|Array<number>} [options.anchorPoint=[0, 0, 0]] - World/local anchor pin position.
	 * @param {Vector3|Array<number>} [options.elbowPoint=[0.6, 0.7, 0]] - Leader elbow inflection point.
	 * @param {Vector3|Array<number>} [options.cardPoint=[1.6, 0.7, 0]] - Leader termination / card anchor point.
	 * @param {string} [options.title='CALLOUT'] - Primary label text (also accepts `options.label`).
	 * @param {string} [options.subtitle=''] - Optional secondary label text.
	 * @param {number} [options.cardWidth=1.6] - Label card width.
	 * @param {number} [options.cardHeight=0.65] - Label card height.
	 * @param {number} [options.cardDepth=0.05] - Label card thickness.
	 * @param {number} [options.cardCornerRadius=0.08] - Label card rounded corner radius.
	 * @param {number} [options.pinRadius=0.06] - Anchor pin sphere radius.
	 * @param {number} [options.lineRadius=0.015] - Leader tube cylinder radius.
	 * @param {Color|number|string} [options.accentColor=0x38bdf8] - Accent color for pin, leader, and card highlight.
	 * @param {Color|number|string} [options.cardColor=0x0f172a] - Translucent glass card tint.
	 * @param {string} [options.textColor='#f8fafc'] - Label text color.
	 * @param {number} [options.cardOpacity=0.92] - Final card opacity when fully revealed.
	 * @param {number} [options.reveal=1] - Initial reveal progression in `[0, 1]`.
	 * @param {boolean} [options.castShadow=true] - Shadow casting flag.
	 * @param {boolean} [options.receiveShadow=true] - Shadow receiving flag.
	 */
	constructor( options = {} ) {

		super();

		this.isCallout3D = true;
		this.type = 'Callout3D';

		this.anchorPoint = _toVector3( options.anchorPoint, 0, 0, 0 );
		this.elbowPoint = _toVector3( options.elbowPoint, 0.6, 0.7, 0 );
		this.cardPoint = _toVector3( options.cardPoint, 1.6, 0.7, 0 );

		this.title = options.title !== undefined
			? String( options.title )
			: ( options.label !== undefined ? String( options.label ) : 'CALLOUT' );
		this.subtitle = options.subtitle !== undefined ? String( options.subtitle ) : '';

		this.cardWidth = options.cardWidth !== undefined ? options.cardWidth : 1.6;
		this.cardHeight = options.cardHeight !== undefined ? options.cardHeight : 0.65;
		this.cardDepth = options.cardDepth !== undefined ? options.cardDepth : 0.05;
		this.cardCornerRadius = options.cardCornerRadius !== undefined ? options.cardCornerRadius : 0.08;
		this.pinRadius = options.pinRadius !== undefined ? options.pinRadius : 0.06;
		this.lineRadius = options.lineRadius !== undefined ? options.lineRadius : 0.015;
		this.cardOpacity = options.cardOpacity !== undefined ? _clamp( options.cardOpacity, 0, 1 ) : 0.92;

		const accentColor = options.accentColor !== undefined ? options.accentColor : 0x38bdf8;
		const cardColor = options.cardColor !== undefined ? options.cardColor : 0x0f172a;
		const textColor = options.textColor !== undefined ? options.textColor : '#f8fafc';
		const castShadow = options.castShadow !== undefined ? Boolean( options.castShadow ) : true;
		const receiveShadow = options.receiveShadow !== undefined ? Boolean( options.receiveShadow ) : true;

		// 1. Anchor pin sphere
		this._pinGeometry = new SphereGeometry( this.pinRadius, 16, 12 );
		this.accentMaterial = new MeshStandardMaterial( {
			color: accentColor,
			emissive: accentColor,
			emissiveIntensity: 0.45,
			roughness: 0.25,
			metalness: 0.15
		} );

		this.pinMesh = new Mesh( this._pinGeometry, this.accentMaterial );
		this.pinMesh.position.copy( this.anchorPoint );
		this.pinMesh.castShadow = castShadow;
		this.pinMesh.receiveShadow = receiveShadow;
		this.add( this.pinMesh );

		// 2. Animated 2-segment leader elbow (unit-height cylinder scaled along local +Y)
		this._leaderGeometry = new CylinderGeometry( this.lineRadius, this.lineRadius, 1, 8 );
		this._leaderGeometry.translate( 0, 0.5, 0 );

		_vDir.subVectors( this.elbowPoint, this.anchorPoint );
		this._seg1Length = _vDir.length();
		this.leaderSeg1 = new Mesh( this._leaderGeometry, this.accentMaterial );
		this.leaderSeg1.position.copy( this.anchorPoint );

		if ( this._seg1Length > 1e-6 ) {

			_vDir.divideScalar( this._seg1Length );
			this.leaderSeg1.quaternion.setFromUnitVectors( _vUp, _vDir );

		}

		this.leaderSeg1.castShadow = castShadow;
		this.add( this.leaderSeg1 );

		this._jointGeometry = new SphereGeometry( this.lineRadius * 1.4, 10, 8 );
		this.elbowJointMesh = new Mesh( this._jointGeometry, this.accentMaterial );
		this.elbowJointMesh.position.copy( this.elbowPoint );
		this.add( this.elbowJointMesh );

		_vDir.subVectors( this.cardPoint, this.elbowPoint );
		this._seg2Length = _vDir.length();
		this.leaderSeg2 = new Mesh( this._leaderGeometry, this.accentMaterial );
		this.leaderSeg2.position.copy( this.elbowPoint );

		if ( this._seg2Length > 1e-6 ) {

			_vDir.divideScalar( this._seg2Length );
			this.leaderSeg2.quaternion.setFromUnitVectors( _vUp, _vDir );

		}

		this.leaderSeg2.castShadow = castShadow;
		this.add( this.leaderSeg2 );

		const totalLeaderLen = this._seg1Length + this._seg2Length;
		this._seg1Ratio = totalLeaderLen > 1e-6 ? this._seg1Length / totalLeaderLen : 0.5;

		// 3. Beveled glass/studio label card anchored cleanly at cardPoint
		this.cardGroup = new Group();
		this.cardGroup.position.copy( this.cardPoint );
		this.add( this.cardGroup );

		const bevelThickness = Math.min( 0.015, this.cardDepth * 0.35 );
		const cardShape = _createRoundedRectShape( this.cardWidth, this.cardHeight, this.cardCornerRadius );
		this._cardGeometry = new ExtrudeGeometry( cardShape, {
			depth: this.cardDepth,
			bevelEnabled: true,
			bevelThickness,
			bevelSize: bevelThickness,
			bevelSegments: 2,
			curveSegments: 8
		} );
		this._cardGeometry.translate( 0, 0, - this.cardDepth * 0.5 );

		this.cardMaterial = new MeshStandardMaterial( {
			color: cardColor,
			roughness: 0.22,
			metalness: 0.12,
			transparent: true,
			opacity: this.cardOpacity
		} );

		const cardOffsetX = this.cardPoint.x >= this.elbowPoint.x ? this.cardWidth * 0.5 : - this.cardWidth * 0.5;

		this.cardMesh = new Mesh( this._cardGeometry, this.cardMaterial );
		this.cardMesh.position.x = cardOffsetX;
		this.cardMesh.castShadow = castShadow;
		this.cardMesh.receiveShadow = receiveShadow;
		this.cardGroup.add( this.cardMesh );

		this.cardTexture = _createCalloutCardTexture(
			this.title,
			this.subtitle,
			accentColor,
			cardColor,
			textColor
		);

		this._cardFaceGeometry = new PlaneGeometry(
			Math.max( 0.05, this.cardWidth - 0.04 ),
			Math.max( 0.05, this.cardHeight - 0.04 )
		);
		this.cardFaceMaterial = new MeshStandardMaterial( {
			map: this.cardTexture,
			roughness: 0.35,
			metalness: 0.05,
			transparent: true,
			opacity: 1
		} );

		this.cardFaceMesh = new Mesh( this._cardFaceGeometry, this.cardFaceMaterial );
		this.cardFaceMesh.position.set( cardOffsetX, 0, this.cardDepth * 0.5 + bevelThickness + 0.002 );
		this.cardGroup.add( this.cardFaceMesh );

		this.reveal = 1;
		this.setReveal( options.reveal !== undefined ? options.reveal : 1 );

	}

	/**
	 * Pure-time choreographed callout reveal in `[0, 1]`:
	 * - `0.00..0.25`: anchor pin pops in
	 * - `0.20..0.65`: 2-segment leader elbow draws sequentially (`anchor -> elbow -> card`)
	 * - `0.55..1.00`: beveled studio label card fades and scales in
	 *
	 * Zero heap allocations.
	 *
	 * @param {number} p - Normalized reveal progression in `[0, 1]`.
	 * @return {Callout3D} A reference to this instance.
	 */
	setReveal( p ) {

		const clamped = _clamp( Number.isFinite( p ) ? p : 0, 0, 1 );
		this.reveal = clamped;

		// Phase 1: Anchor pin pop (0.00 -> 0.25)
		const pinT = _clamp( clamped / 0.25, 0, 1 );
		const pinScale = pinT > 0 ? Math.max( 0, PRIMITIVE_EASINGS.backOut( pinT ) ) : 0;
		this.pinMesh.visible = pinT > 1e-4;
		this.pinMesh.scale.setScalar( pinScale );

		// Phase 2: 2-segment leader elbow draw (0.20 -> 0.65)
		const leaderRaw = _clamp( ( clamped - 0.20 ) / 0.45, 0, 1 );
		const leaderT = PRIMITIVE_EASINGS.cubicOut( leaderRaw );
		const r1 = this._seg1Ratio;
		const r2 = 1 - r1;

		const s1 = r1 > 1e-6 ? _clamp( leaderT / r1, 0, 1 ) : ( leaderT > 0 ? 1 : 0 );
		const s2 = r2 > 1e-6 ? _clamp( ( leaderT - r1 ) / r2, 0, 1 ) : ( leaderT >= 1 ? 1 : 0 );

		this.leaderSeg1.visible = s1 > 1e-4 && this._seg1Length > 1e-6;
		this.leaderSeg1.scale.set( 1, this._seg1Length * s1, 1 );

		this.elbowJointMesh.visible = s1 >= 0.99;

		this.leaderSeg2.visible = s2 > 1e-4 && this._seg2Length > 1e-6;
		this.leaderSeg2.scale.set( 1, this._seg2Length * s2, 1 );

		// Phase 3: Label card fade & scale in (0.55 -> 1.00)
		const cardRaw = _clamp( ( clamped - 0.55 ) / 0.45, 0, 1 );
		const cardEase = PRIMITIVE_EASINGS.cubicOut( cardRaw );

		this.cardGroup.visible = cardRaw > 1e-4;
		this.cardGroup.scale.setScalar( cardEase );
		this.cardMaterial.opacity = this.cardOpacity * cardEase;
		this.cardFaceMaterial.opacity = cardEase;

		return this;

	}

	/**
	 * Disposes all geometries, materials, and label texture owned by this callout.
	 */
	dispose() {

		if ( this._pinGeometry ) {

			this._pinGeometry.dispose();
			this._pinGeometry = null;

		}

		if ( this._leaderGeometry ) {

			this._leaderGeometry.dispose();
			this._leaderGeometry = null;

		}

		if ( this._jointGeometry ) {

			this._jointGeometry.dispose();
			this._jointGeometry = null;

		}

		if ( this._cardGeometry ) {

			this._cardGeometry.dispose();
			this._cardGeometry = null;

		}

		if ( this._cardFaceGeometry ) {

			this._cardFaceGeometry.dispose();
			this._cardFaceGeometry = null;

		}

		if ( this.accentMaterial ) {

			this.accentMaterial.dispose();
			this.accentMaterial = null;

		}

		if ( this.cardMaterial ) {

			this.cardMaterial.dispose();
			this.cardMaterial = null;

		}

		if ( this.cardFaceMaterial ) {

			this.cardFaceMaterial.dispose();
			this.cardFaceMaterial = null;

		}

		if ( this.cardTexture ) {

			this.cardTexture.dispose();
			this.cardTexture = null;

		}

	}

}

/**
 * Data-driven 3D studio bar chart with optional plinth base plate and pure-time
 * staggered bar-growth animation via {@link BarChart3D#evaluate}.
 *
 * @augments Group
 */
class BarChart3D extends Group {

	/**
	 * Constructs a new `BarChart3D`.
	 *
	 * @param {Object} [options={}] - Chart dataset and styling options.
	 * @param {Array<number>} [options.values=[]] - Numeric data values for each bar.
	 * @param {Array<string>} [options.labels=[]] - Optional per-bar label strings.
	 * @param {?Array<number|string|Color>} [options.colors=null] - Optional per-bar color array.
	 * @param {number} [options.width=6.0] - Total horizontal span along X.
	 * @param {number} [options.depth=0.8] - Bar depth along Z.
	 * @param {number} [options.maxHeight=3.0] - Height of the maximum bar along Y.
	 * @param {?number} [options.maxValue=null] - Optional explicit ceiling value (defaults to max data value).
	 * @param {number} [options.barGap=0.2] - Horizontal gap between adjacent bars.
	 * @param {boolean} [options.basePlate=true] - Whether to build a studio plinth base plate at `y <= 0`.
	 * @param {number} [options.basePlateHeight=0.12] - Base plate thickness.
	 * @param {Color|number|string} [options.basePlateColor=0x1e293b] - Base plate material color.
	 * @param {number} [options.stagger=0.08] - Per-bar animation start stagger in seconds.
	 * @param {string|Function} [options.easing='cubicOut'] - Easing curve (`'cubicOut'`, `'backOut'`, `'quadOut'`, `'linear'`, or function).
	 * @param {number} [options.roughness=0.3] - Bar PBR roughness.
	 * @param {number} [options.metalness=0.15] - Bar PBR metalness.
	 * @param {boolean} [options.castShadow=true] - Shadow casting flag.
	 * @param {boolean} [options.receiveShadow=true] - Shadow receiving flag.
	 */
	constructor( options = {} ) {

		super();

		this.isBarChart3D = true;
		this.type = 'BarChart3D';

		const rawValues = Array.isArray( options.values ) ? options.values : [];
		this.values = rawValues.map( ( v ) => ( Number.isFinite( v ) ? v : 0 ) );
		this.labels = Array.isArray( options.labels ) ? options.labels.slice() : [];
		this.width = options.width !== undefined ? options.width : 6.0;
		this.depth = options.depth !== undefined ? options.depth : 0.8;
		this.maxHeight = options.maxHeight !== undefined ? options.maxHeight : 3.0;
		this.barGap = options.barGap !== undefined ? options.barGap : 0.2;
		this.stagger = options.stagger !== undefined ? options.stagger : 0.08;
		this.easing = options.easing !== undefined ? options.easing : 'cubicOut';

		const palette = Array.isArray( options.colors ) && options.colors.length > 0
			? options.colors
			: DEFAULT_BAR_PALETTE;
		const roughness = options.roughness !== undefined ? options.roughness : 0.3;
		const metalness = options.metalness !== undefined ? options.metalness : 0.15;
		const castShadow = options.castShadow !== undefined ? Boolean( options.castShadow ) : true;
		const receiveShadow = options.receiveShadow !== undefined ? Boolean( options.receiveShadow ) : true;

		const count = this.values.length;
		let computedMax = 0;

		for ( let i = 0; i < count; i ++ ) {

			if ( this.values[ i ] > computedMax ) computedMax = this.values[ i ];

		}

		const maxValue = options.maxValue !== undefined && options.maxValue !== null && options.maxValue > 0
			? options.maxValue
			: ( computedMax > 0 ? computedMax : 1 );
		this.maxValue = maxValue;

		const totalGaps = Math.max( 0, count - 1 ) * this.barGap;
		const barWidth = count > 0 ? Math.max( 0.05, ( this.width - totalGaps ) / count ) : 0.5;
		const totalSpan = count * barWidth + totalGaps;

		// Shared unit-height bar geometry resting flush on y = 0
		this._barGeometry = new BoxGeometry( barWidth, 1, this.depth );
		this._barGeometry.translate( 0, 0.5, 0 );

		this.bars = [];
		this._barMaterials = [];
		this._targetHeights = new Float32Array( count );
		this.barHeights = new Float32Array( count );

		for ( let i = 0; i < count; i ++ ) {

			const value = Math.max( 0, this.values[ i ] );
			const targetHeight = ( value / maxValue ) * this.maxHeight;
			this._targetHeights[ i ] = targetHeight;
			this.barHeights[ i ] = targetHeight;

			const mat = new MeshStandardMaterial( {
				color: palette[ i % palette.length ],
				roughness,
				metalness
			} );
			this._barMaterials.push( mat );

			const bar = new Mesh( this._barGeometry, mat );
			const x = - totalSpan * 0.5 + barWidth * 0.5 + i * ( barWidth + this.barGap );
			bar.position.set( x, 0, 0 );
			bar.scale.set( 1, targetHeight, 1 );
			bar.visible = targetHeight > 1e-5;
			bar.castShadow = castShadow;
			bar.receiveShadow = receiveShadow;
			bar.userData = {
				index: i,
				value: this.values[ i ],
				label: this.labels[ i ] !== undefined ? this.labels[ i ] : '',
				targetHeight
			};

			this.bars.push( bar );
			this.add( bar );

		}

		this._basePlateGeometry = null;
		this._basePlateMaterial = null;
		this.basePlateMesh = null;

		const showBasePlate = options.basePlate !== undefined ? Boolean( options.basePlate ) : true;

		if ( showBasePlate ) {

			const plateHeight = options.basePlateHeight !== undefined ? options.basePlateHeight : 0.12;
			this._basePlateGeometry = new BoxGeometry( Math.max( this.width, totalSpan ) + 0.5, plateHeight, this.depth + 0.5 );
			this._basePlateMaterial = new MeshStandardMaterial( {
				color: options.basePlateColor !== undefined ? options.basePlateColor : 0x1e293b,
				roughness: 0.45,
				metalness: 0.2
			} );

			this.basePlateMesh = new Mesh( this._basePlateGeometry, this._basePlateMaterial );
			this.basePlateMesh.position.set( 0, - plateHeight * 0.5, 0 );
			this.basePlateMesh.receiveShadow = receiveShadow;
			this.add( this.basePlateMesh );

		}

	}

	/**
	 * Pure-time deterministically evaluates staggered bar growth at `time`.
	 * Zero heap allocations; arbitrary time seeks produce bit-for-bit identical bar heights.
	 *
	 * @param {number} time - Timeline timestamp in seconds.
	 * @param {number} [duration=1.2] - Per-bar rise duration in seconds.
	 * @return {BarChart3D} A reference to this chart.
	 */
	evaluate( time, duration = 1.2 ) {

		const t = Number.isFinite( time ) ? time : 0;
		const easeFn = _resolveEasing( this.easing );
		const bars = this.bars;
		const targetHeights = this._targetHeights;
		const barHeights = this.barHeights;
		const stagger = this.stagger;

		for ( let i = 0, n = bars.length; i < n; i ++ ) {

			const startTime = i * stagger;
			const localT = duration > 0
				? _clamp( ( t - startTime ) / duration, 0, 1 )
				: ( t >= startTime ? 1 : 0 );
			const eased = easeFn( localT );
			const h = Math.max( 0, targetHeights[ i ] * eased );

			barHeights[ i ] = h;
			bars[ i ].scale.set( 1, h, 1 );
			bars[ i ].visible = h > 1e-5;

		}

		return this;

	}

	/**
	 * Returns the currently evaluated height of bar `index`.
	 *
	 * @param {number} index - Bar index.
	 * @return {number} Current bar height.
	 */
	getBarHeight( index ) {

		return index >= 0 && index < this.barHeights.length ? this.barHeights[ index ] : 0;

	}

	/**
	 * Disposes all geometries and materials owned by this chart.
	 */
	dispose() {

		if ( this._barGeometry ) {

			this._barGeometry.dispose();
			this._barGeometry = null;

		}

		for ( let i = 0; i < this._barMaterials.length; i ++ ) {

			this._barMaterials[ i ].dispose();

		}

		this._barMaterials.length = 0;
		this.bars.length = 0;

		if ( this._basePlateGeometry ) {

			this._basePlateGeometry.dispose();
			this._basePlateGeometry = null;

		}

		if ( this._basePlateMaterial ) {

			this._basePlateMaterial.dispose();
			this._basePlateMaterial = null;

		}

	}

}

export {
	AnimatedSplineTube,
	ProgressArc3D,
	Callout3D,
	BarChart3D
};
