/**
 * Flat-vector 2D cutout puppet rigging, exact closed-form two-bone 2D IK solver,
 * and deterministic procedural puppet animation (breathing, auto-blink, lip-sync,
 * expressions, and explainer gestures) for Node, WebGL, and WebGPU.
 *
 * @module Puppet2D
 */

import {
	CircleGeometry,
	Color,
	Group,
	MathUtils,
	Mesh,
	MeshBasicMaterial,
	Shape,
	ShapeGeometry,
	Vector2
} from 'three';

import { AutoBlink } from '../animation/LipSync.js';

const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI * 0.5;
const EPS = 1e-12;

/**
 * Recursively freezes an object graph.
 *
 * @private
 * @param {any} obj - Value to freeze.
 * @return {any} Deeply frozen value.
 */
function _deepFreeze( obj ) {

	if ( obj && typeof obj === 'object' && ! Object.isFrozen( obj ) ) {

		Object.freeze( obj );
		const keys = Object.keys( obj );

		for ( let i = 0; i < keys.length; i ++ ) {

			_deepFreeze( obj[ keys[ i ] ] );

		}

	}

	return obj;

}

/**
 * Deterministic 32-bit FNV-1a seed hash normalized into `[0, 1)`.
 *
 * @private
 * @param {number|string} seed - Seed value.
 * @return {number} Deterministic unit float in `[0, 1)`.
 */
function _seedToUnit( seed ) {

	const str = String( seed !== undefined ? seed : 1 );
	let h = 2166136261;

	for ( let i = 0; i < str.length; i ++ ) {

		h ^= str.charCodeAt( i );
		h = Math.imul( h, 16777619 );

	}

	return ( h >>> 0 ) / 4294967296;

}

/**
 * Clamps a numeric value to `[min, max]`.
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
 * Creates a rounded-rectangle 2D `Shape` centered at `(cx, cy)`.
 *
 * @private
 * @param {number} width - Rectangle width.
 * @param {number} height - Rectangle height.
 * @param {number} radius - Corner radius.
 * @param {number} [cx=0] - Center X offset.
 * @param {number} [cy=0] - Center Y offset.
 * @return {Shape} Rounded rectangle shape.
 */
function _createRoundedRectShape( width, height, radius, cx = 0, cy = 0 ) {

	const hw = width * 0.5;
	const hh = height * 0.5;
	const r = _clamp( radius, 0, Math.min( hw, hh ) );
	const x0 = cx - hw;
	const x1 = cx + hw;
	const y0 = cy - hh;
	const y1 = cy + hh;

	const shape = new Shape();
	shape.moveTo( x0 + r, y0 );
	shape.lineTo( x1 - r, y0 );
	shape.quadraticCurveTo( x1, y0, x1, y0 + r );
	shape.lineTo( x1, y1 - r );
	shape.quadraticCurveTo( x1, y1, x1 - r, y1 );
	shape.lineTo( x0 + r, y1 );
	shape.quadraticCurveTo( x0, y1, x0, y1 - r );
	shape.lineTo( x0, y0 + r );
	shape.quadraticCurveTo( x0, y0, x0 + r, y0 );

	return shape;

}

/**
 * Creates a capsule / limb segment `Shape` extending along `+X` from `0` to `length`,
 * with rounded endcaps centered at `(0, 0)` and `(length, 0)`.
 *
 * @private
 * @param {number} length - Distance between joint centers along `+X`.
 * @param {number} thicknessStart - Limb diameter at root joint (`x = 0`).
 * @param {number} [thicknessEnd=thicknessStart] - Limb diameter at tip joint (`x = length`).
 * @return {Shape} Tapered capsule shape.
 */
function _createLimbShape( length, thicknessStart, thicknessEnd = thicknessStart ) {

	const r0 = Math.max( 1e-3, thicknessStart * 0.5 );
	const r1 = Math.max( 1e-3, thicknessEnd * 0.5 );
	const shape = new Shape();

	shape.absarc( 0, 0, r0, HALF_PI, Math.PI * 1.5, false );
	shape.absarc( length, 0, r1, - HALF_PI, HALF_PI, false );
	shape.closePath();

	return shape;

}

/**
 * Creates a stylized feathered wing segment `Shape` extending along `+X` from `0` to `length`.
 *
 * @private
 * @param {number} length - Wing segment length.
 * @param {number} width - Wing segment chord thickness.
 * @param {boolean} [isTip=false] - Whether this is the distal primary-feather tip segment.
 * @return {Shape} Wing segment shape.
 */
function _createWingShape( length, width, isTip = false ) {

	const hw = width * 0.5;
	const shape = new Shape();

	if ( isTip ) {

		shape.moveTo( 0, hw * 0.78 );
		shape.quadraticCurveTo( length * 0.55, hw * 0.92, length, 0 );
		shape.quadraticCurveTo( length * 0.65, - hw * 0.95, length * 0.25, - hw * 0.72 );
		shape.quadraticCurveTo( 0, - hw * 0.6, 0, 0 );
		shape.quadraticCurveTo( 0, hw * 0.55, 0, hw * 0.78 );

	} else {

		shape.moveTo( - hw * 0.35, 0 );
		shape.quadraticCurveTo( - hw * 0.35, hw * 0.85, length * 0.35, hw * 0.95 );
		shape.quadraticCurveTo( length * 0.88, hw * 0.85, length + hw * 0.25, 0 );
		shape.quadraticCurveTo( length * 0.8, - hw * 0.95, length * 0.28, - hw * 0.88 );
		shape.quadraticCurveTo( - hw * 0.35, - hw * 0.75, - hw * 0.35, 0 );

	}

	return shape;

}

/**
 * Creates a plump teardrop / bird-body `Shape` centered horizontally at `x = 0`
 * and extending upward from `y = 0` to `y = height`.
 *
 * @private
 * @param {number} width - Maximum body width.
 * @param {number} height - Body height.
 * @return {Shape} Plump teardrop shape.
 */
function _createTeardropBodyShape( width, height ) {

	const hw = width * 0.5;
	const shape = new Shape();
	shape.moveTo( 0, 0 );
	shape.bezierCurveTo( hw * 1.15, 0, hw * 1.12, height * 0.62, hw * 0.66, height * 0.92 );
	shape.bezierCurveTo( hw * 0.38, height * 1.04, - hw * 0.38, height * 1.04, - hw * 0.66, height * 0.92 );
	shape.bezierCurveTo( - hw * 1.12, height * 0.62, - hw * 1.15, 0, 0, 0 );

	return shape;

}

/**
 * Creates a smooth ellipse `Shape` centered at `(cx, cy)`.
 *
 * @private
 * @param {number} rx - Horizontal radius.
 * @param {number} ry - Vertical radius.
 * @param {number} [cx=0] - Center X offset.
 * @param {number} [cy=0] - Center Y offset.
 * @return {Shape} Ellipse shape.
 */
function _createEllipseShape( rx, ry, cx = 0, cy = 0 ) {

	const shape = new Shape();
	shape.absellipse( cx, cy, Math.max( 1e-3, rx ), Math.max( 1e-3, ry ), 0, TWO_PI, false, 0 );
	return shape;

}

/**
 * Creates a triangle `Shape` from three 2D vertices.
 *
 * @private
 * @param {number} x0 - First vertex X.
 * @param {number} y0 - First vertex Y.
 * @param {number} x1 - Second vertex X.
 * @param {number} y1 - Second vertex Y.
 * @param {number} x2 - Third vertex X.
 * @param {number} y2 - Third vertex Y.
 * @return {Shape} Triangle shape.
 */
function _createTriangleShape( x0, y0, x1, y1, x2, y2 ) {

	const shape = new Shape();
	shape.moveTo( x0, y0 );
	shape.lineTo( x1, y1 );
	shape.lineTo( x2, y2 );
	shape.closePath();
	return shape;

}

/**
 * Creates a tailored blazer torso trapezoid with rounded shoulders from `y = 0` to `y = height`.
 *
 * @private
 * @param {number} bottomWidth - Waist width.
 * @param {number} topWidth - Shoulder width.
 * @param {number} height - Torso height.
 * @return {Shape} Blazer torso shape.
 */
function _createBlazerShape( bottomWidth, topWidth, height ) {

	const bw = bottomWidth * 0.5;
	const tw = topWidth * 0.5;
	const r = Math.min( bw, tw, height ) * 0.24;

	const shape = new Shape();
	shape.moveTo( - bw + r, 0 );
	shape.lineTo( bw - r, 0 );
	shape.quadraticCurveTo( bw, 0, bw, r );
	shape.lineTo( tw, height - r );
	shape.quadraticCurveTo( tw, height, tw - r, height );
	shape.lineTo( - tw + r, height );
	shape.quadraticCurveTo( - tw, height, - tw, height - r );
	shape.lineTo( - bw, r );
	shape.quadraticCurveTo( - bw, 0, - bw + r, 0 );

	return shape;

}

/**
 * Deeply frozen catalog of 3 distinct flat-vector 2D cutout puppet archetypes.
 *
 * @constant
 * @type {Readonly<{ EXPLAINER_MASCOT: Object, KURZGESAGT_BIRD: Object, FLAT_PRESENTER: Object }>}
 */
const PUPPET_2D_ARCHETYPES = _deepFreeze( {

	EXPLAINER_MASCOT: {
		id: 'EXPLAINER_MASCOT',
		label: 'Explainer Mascot',
		style: 'geometric_mascot',
		proportions: {
			widthRatio: 0.62,
			legHeight: 0.27,
			thighLength: 0.145,
			shinLength: 0.135,
			hipHalfWidth: 0.082,
			torsoWidth: 0.28,
			torsoHeight: 0.30,
			shoulderX: 0.145,
			shoulderY: 0.24,
			upperArmLength: 0.145,
			forearmLength: 0.135,
			limbThickness: 0.062,
			headRadiusX: 0.19,
			headRadiusY: 0.18,
			headCenterY: 0.18,
			eyeOffsetX: 0.068,
			eyeOffsetY: 0.025,
			eyeRadius: 0.036,
			mouthOffsetY: - 0.062,
			mouthWidth: 0.072
		},
		palette: {
			body: '#3b82f6',
			bodyAccent: '#38bdf8',
			head: '#fde68a',
			accent: '#fbbf24',
			limb: '#2563eb',
			hand: '#fde68a',
			leg: '#1e3a8a',
			shoe: '#0f172a',
			eyeSclera: '#ffffff',
			eyePupil: '#0f172a',
			eyelid: '#fde68a',
			brow: '#1e293b',
			mouth: '#ef4444',
			mouthDetail: '#991b1b'
		}
	},

	KURZGESAGT_BIRD: {
		id: 'KURZGESAGT_BIRD',
		label: 'Kurzgesagt Bird',
		style: 'vector_bird',
		proportions: {
			widthRatio: 0.68,
			legHeight: 0.21,
			thighLength: 0.11,
			shinLength: 0.11,
			hipHalfWidth: 0.068,
			torsoWidth: 0.39,
			torsoHeight: 0.42,
			shoulderX: 0.165,
			shoulderY: 0.27,
			upperArmLength: 0.155,
			forearmLength: 0.145,
			limbThickness: 0.074,
			headRadiusX: 0.185,
			headRadiusY: 0.175,
			headCenterY: 0.145,
			eyeOffsetX: 0.074,
			eyeOffsetY: 0.032,
			eyeRadius: 0.044,
			mouthOffsetY: - 0.042,
			mouthWidth: 0.088
		},
		palette: {
			body: '#06b6d4',
			bodyAccent: '#bae6fd',
			head: '#0891b2',
			accent: '#22d3ee',
			limb: '#0284c7',
			hand: '#0369a1',
			leg: '#f59e0b',
			shoe: '#d97706',
			eyeSclera: '#ffffff',
			eyePupil: '#0f172a',
			eyelid: '#0891b2',
			brow: '#0e7490',
			mouth: '#f59e0b',
			mouthDetail: '#dc2626'
		}
	},

	FLAT_PRESENTER: {
		id: 'FLAT_PRESENTER',
		label: 'Flat Presenter',
		style: 'editorial_human',
		proportions: {
			widthRatio: 0.56,
			legHeight: 0.34,
			thighLength: 0.175,
			shinLength: 0.175,
			hipHalfWidth: 0.068,
			torsoWidth: 0.26,
			torsoHeight: 0.32,
			shoulderX: 0.135,
			shoulderY: 0.275,
			upperArmLength: 0.16,
			forearmLength: 0.15,
			limbThickness: 0.054,
			headRadiusX: 0.132,
			headRadiusY: 0.155,
			headCenterY: 0.175,
			eyeOffsetX: 0.048,
			eyeOffsetY: 0.022,
			eyeRadius: 0.024,
			mouthOffsetY: - 0.058,
			mouthWidth: 0.056
		},
		palette: {
			body: '#312e81',
			bodyAccent: '#f8fafc',
			head: '#f4c7a1',
			accent: '#f97316',
			hair: '#292524',
			limb: '#312e81',
			hand: '#f4c7a1',
			leg: '#1e293b',
			shoe: '#0f172a',
			eyeSclera: '#ffffff',
			eyePupil: '#0f172a',
			eyelid: '#f4c7a1',
			brow: '#292524',
			mouth: '#be123c',
			mouthDetail: '#881337'
		}
	}

} );

/**
 * Exact closed-form analytical 2D Two-Bone Inverse Kinematics solver.
 *
 * Computes joint angles and coordinates for a 2-segment chain anchored at
 * `(rootX, rootY)` with bone lengths `len1` and `len2` aiming at `(targetX, targetY)`.
 * Gracefully clamps targets beyond maximum reach (`len1 + len2`) and inside minimum
 * folded reach (`|len1 - len2|`).
 *
 * Convention:
 * - `angle1` is the world-plane angle (radians) of bone 1 from `+X`.
 * - `angle2` is the local bend angle (radians) of bone 2 relative to bone 1.
 * - `elbow = root + len1 * (cos(angle1), sin(angle1))`.
 * - `end = elbow + len2 * (cos(angle1 + angle2), sin(angle1 + angle2))`.
 *
 * @param {number} rootX - Root joint X coordinate.
 * @param {number} rootY - Root joint Y coordinate.
 * @param {number} targetX - Target end-effector X coordinate.
 * @param {number} targetY - Target end-effector Y coordinate.
 * @param {number} len1 - Length of the first bone (`>= 0`).
 * @param {number} len2 - Length of the second bone (`>= 0`).
 * @param {number} [bendDir=1] - Elbow bend polarity (`>= 0` bends CCW / `+1`; `< 0` bends CW / `-1`).
 * @return {{ angle1: number, angle2: number, elbowX: number, elbowY: number, endX: number, endY: number }} Analytical IK solution.
 */
function solveIK2D( rootX, rootY, targetX, targetY, len1, len2, bendDir = 1 ) {

	const l1 = Math.max( 0, Number.isFinite( len1 ) ? len1 : 0 );
	const l2 = Math.max( 0, Number.isFinite( len2 ) ? len2 : 0 );
	const sign = bendDir < 0 ? - 1 : 1;

	const dx = targetX - rootX;
	const dy = targetY - rootY;
	const rawDist = Math.hypot( dx, dy );
	const baseAngle = rawDist > EPS ? Math.atan2( dy, dx ) : 0;

	const maxReach = l1 + l2;
	const minReach = Math.abs( l1 - l2 );

	let angle1;
	let angle2;

	if ( l1 <= EPS || l2 <= EPS ) {

		angle1 = baseAngle;
		angle2 = 0;

	} else if ( rawDist >= maxReach - EPS ) {

		// Fully extended along root -> target ray
		angle1 = baseAngle;
		angle2 = 0;

	} else if ( rawDist <= minReach + EPS ) {

		// Folded onto minimum reach circle
		if ( l1 >= l2 ) {

			angle1 = baseAngle;
			angle2 = - sign * Math.PI;

		} else {

			angle1 = baseAngle + sign * Math.PI;
			angle2 = - sign * Math.PI;

		}

	} else {

		const d = rawDist;
		const cosAlpha = _clamp( ( l1 * l1 + d * d - l2 * l2 ) / ( 2 * l1 * d ), - 1, 1 );
		const alpha = Math.acos( cosAlpha );

		const cosTheta2 = _clamp( ( d * d - l1 * l1 - l2 * l2 ) / ( 2 * l1 * l2 ), - 1, 1 );
		const theta2 = Math.acos( cosTheta2 );

		angle1 = baseAngle + sign * alpha;
		angle2 = - sign * theta2;

	}

	const elbowX = rootX + l1 * Math.cos( angle1 );
	const elbowY = rootY + l1 * Math.sin( angle1 );
	const totalAngle = angle1 + angle2;
	const endX = elbowX + l2 * Math.cos( totalAngle );
	const endY = elbowY + l2 * Math.sin( totalAngle );

	return {
		angle1,
		angle2,
		elbowX,
		elbowY,
		endX,
		endY
	};

}

/**
 * Resolves a requested archetype key against {@link PUPPET_2D_ARCHETYPES}.
 *
 * @private
 * @param {string|undefined} archetype - Archetype identifier.
 * @return {Object} Archetype configuration record.
 */
function _resolveArchetype( archetype ) {

	if ( typeof archetype === 'string' && Object.prototype.hasOwnProperty.call( PUPPET_2D_ARCHETYPES, archetype ) ) {

		return PUPPET_2D_ARCHETYPES[ archetype ];

	}

	return PUPPET_2D_ARCHETYPES.EXPLAINER_MASCOT;

}

/**
 * Flat-vector 2D cutout puppet rig extending `Group`, with monotonic anti-Z-fighting
 * depth layering, exact 2-bone analytical IK limbs, facial expressions, blinking,
 * lip-sync integration, and pure-time deterministic gesture evaluation.
 *
 * @augments Group
 * @three_import import { Puppet2D, PUPPET_2D_ARCHETYPES, solveIK2D } from 'three/addons/2d/Puppet2D.js';
 */
class Puppet2D extends Group {

	/**
	 * Constructs a layered 2D flat-vector puppet rig.
	 *
	 * @param {Object} [options={}] - Puppet configuration options.
	 * @param {string} [options.archetype='EXPLAINER_MASCOT'] - Archetype key from {@link PUPPET_2D_ARCHETYPES}.
	 * @param {number} [options.height=360] - Overall standing height in 2D scene units (feet at `y = 0`).
	 * @param {Object} [options.palette] - Optional color overrides merged onto the archetype palette.
	 * @param {number|string} [options.seed=1] - Deterministic seed for idle phase and automatic blink schedule.
	 * @param {number} [options.zStep=0.05] - Monotonic Z layer separation between stacked flat-vector cutouts.
	 */
	constructor( options = {} ) {

		super();

		this.isPuppet2D = true;

		const spec = _resolveArchetype( options.archetype );

		/**
		 * Resolved archetype key.
		 *
		 * @type {string}
		 */
		this.archetype = spec.id;

		/**
		 * Standing puppet height in 2D units.
		 *
		 * @type {number}
		 * @default 360
		 */
		this.height = Math.max( 20, Number.isFinite( options.height ) ? options.height : 360 );

		/**
		 * Monotonic Z step separating each cutout layer.
		 *
		 * @type {number}
		 * @default 0.05
		 */
		this.zStep = Math.max( 1e-4, Number.isFinite( options.zStep ) ? options.zStep : 0.05 );

		/**
		 * Deterministic animation seed.
		 *
		 * @type {number|string}
		 * @default 1
		 */
		this.seed = options.seed ?? 1;

		/**
		 * Active color palette for this puppet.
		 *
		 * @type {Object<string, string>}
		 */
		this.palette = Object.assign( {}, spec.palette, options.palette || {} );

		this._spec = spec;
		this._seedPhase = _seedToUnit( this.seed ) * TWO_PI;
		this._autoBlink = new AutoBlink( { seed: this.seed } );

		this._geometries = [];
		this._materials = [];
		this._disposed = false;

		this._expression = 'neutral';
		this._expressionWeight = 1;
		this._jawOpen = 0;
		this._mouthWidth = 1;
		this._blinkAmount = 0;

		const H = this.height;
		const p = spec.proportions;

		this._dims = {
			width: H * p.widthRatio,
			height: H,
			legHeight: H * p.legHeight,
			thighLength: H * p.thighLength,
			shinLength: H * p.shinLength,
			hipHalfWidth: H * p.hipHalfWidth,
			torsoWidth: H * p.torsoWidth,
			torsoHeight: H * p.torsoHeight,
			shoulderX: H * p.shoulderX,
			shoulderY: H * p.shoulderY,
			upperArmLength: H * p.upperArmLength,
			forearmLength: H * p.forearmLength,
			limbThickness: H * p.limbThickness,
			headRadiusX: H * p.headRadiusX,
			headRadiusY: H * p.headRadiusY,
			headCenterY: H * p.headCenterY,
			eyeOffsetX: H * p.eyeOffsetX,
			eyeOffsetY: H * p.eyeOffsetY,
			eyeRadius: H * p.eyeRadius,
			mouthOffsetY: H * p.mouthOffsetY,
			mouthWidth: H * p.mouthWidth
		};

		this.userData.size2D = {
			width: this._dims.width,
			height: this._dims.height
		};

		/**
		 * Named articulated rig parts.
		 *
		 * @type {Object<string, Group>}
		 */
		this.parts = {};

		/**
		 * Current 2D IK end-effector targets in `Puppet2D` local space.
		 *
		 * @type {{ handL: Vector2, handR: Vector2, footL: Vector2, footR: Vector2 }}
		 */
		this.ikTargets = {
			handL: new Vector2(),
			handR: new Vector2(),
			footL: new Vector2(),
			footR: new Vector2()
		};

		this._endEffectors = {
			handL: null,
			handR: null,
			footL: null,
			footR: null
		};

		this._mouthElements = {
			cavity: null,
			upperBeak: null,
			lowerBeak: null,
			smileCurve: null
		};

		this._brows = {
			left: null,
			right: null,
			baseY: 0
		};

		this._restPose = {
			hipsY: this._dims.legHeight,
			handL: { x: 0, y: 0 },
			handR: { x: 0, y: 0 },
			footL: { x: 0, y: 0 },
			footR: { x: 0, y: 0 }
		};

		this._buildRig();
		this._applyRestPose();

	}

	_createMaterial( colorHex ) {

		const mat = new MeshBasicMaterial( {
			color: new Color( colorHex ),
			transparent: false,
			depthWrite: true
		} );

		this._materials.push( mat );
		return mat;

	}

	_createShapeMesh( shape, colorHex, name, localZ = 0 ) {

		const geom = new ShapeGeometry( shape, 20 );
		this._geometries.push( geom );
		const mat = this._createMaterial( colorHex );
		const mesh = new Mesh( geom, mat );
		mesh.name = name;
		mesh.position.z = localZ;
		return mesh;

	}

	_createCircleMesh( radius, colorHex, name, localZ = 0, segments = 24 ) {

		const geom = new CircleGeometry( Math.max( 1e-3, radius ), segments );
		this._geometries.push( geom );
		const mat = this._createMaterial( colorHex );
		const mesh = new Mesh( geom, mat );
		mesh.name = name;
		mesh.position.z = localZ;
		return mesh;

	}

	_buildRig() {

		const d = this._dims;
		const pal = this.palette;
		const z = this.zStep;
		const style = this._spec.style;
		const isBird = style === 'vector_bird';
		const isHuman = style === 'editorial_human';

		// Root hips pivot (world Z = 0)
		const hips = new Group();
		hips.name = 'hips';
		hips.position.set( 0, d.legHeight, 0 );
		this.add( hips );

		// Pelvis connector disk (world Z = 7 * z)
		const pelvisRadius = d.hipHalfWidth * 1.12;
		const pelvisMesh = this._createCircleMesh( pelvisRadius, isBird ? pal.body : pal.leg, 'pelvisMesh', 7 * z );
		hips.add( pelvisMesh );

		// Torso group attached to hips (world Z = 8 * z) — kept at unit scale so child limb IK is exact
		const torso = new Group();
		torso.name = 'torso';
		torso.position.set( 0, 0, 8 * z );
		hips.add( torso );

		// Separate visual sub-group for subtle breathing squash/stretch without distorting child arm joints
		const torsoVisual = new Group();
		torsoVisual.name = 'torsoVisual';
		torso.add( torsoVisual );
		this._torsoVisual = torsoVisual;

		if ( isBird ) {

			// Plump teardrop bird torso (world Z = 8 * z)
			const bodyShape = _createTeardropBodyShape( d.torsoWidth, d.torsoHeight );
			torsoVisual.add( this._createShapeMesh( bodyShape, pal.body, 'torsoMesh', 0 ) );

			// Contrasting light belly oval (world Z = 9 * z)
			const bellyShape = _createEllipseShape( d.torsoWidth * 0.34, d.torsoHeight * 0.34, 0, d.torsoHeight * 0.38 );
			torsoVisual.add( this._createShapeMesh( bellyShape, pal.bodyAccent, 'bellyMesh', 1 * z ) );

			// Subtle chest feather stripe (world Z = 10 * z)
			const tuftShape = _createRoundedRectShape( d.torsoWidth * 0.24, d.torsoHeight * 0.06, d.torsoHeight * 0.03, 0, d.torsoHeight * 0.68 );
			torsoVisual.add( this._createShapeMesh( tuftShape, pal.accent, 'chestTuftMesh', 2 * z ) );

		} else if ( isHuman ) {

			// Tailored blazer torso (world Z = 8 * z)
			const blazerShape = _createBlazerShape( d.torsoWidth * 0.86, d.torsoWidth * 1.12, d.torsoHeight );
			torsoVisual.add( this._createShapeMesh( blazerShape, pal.body, 'torsoMesh', 0 ) );

			// Crisp collared shirt V-neck (world Z = 9 * z)
			const shirtShape = _createTriangleShape(
				- d.torsoWidth * 0.26, d.torsoHeight * 0.99,
				d.torsoWidth * 0.26, d.torsoHeight * 0.99,
				0, d.torsoHeight * 0.44
			);
			torsoVisual.add( this._createShapeMesh( shirtShape, pal.bodyAccent, 'shirtMesh', 1 * z ) );

			// Editorial accent tie / lapel detail (world Z = 10 * z)
			const tieShape = _createRoundedRectShape( d.torsoWidth * 0.11, d.torsoHeight * 0.42, d.torsoWidth * 0.04, 0, d.torsoHeight * 0.67 );
			torsoVisual.add( this._createShapeMesh( tieShape, pal.accent, 'tieMesh', 2 * z ) );

		} else {

			// Friendly rounded studio mascot pill torso (world Z = 8 * z)
			const torsoShape = _createRoundedRectShape( d.torsoWidth, d.torsoHeight, d.torsoWidth * 0.42, 0, d.torsoHeight * 0.5 );
			torsoVisual.add( this._createShapeMesh( torsoShape, pal.body, 'torsoMesh', 0 ) );

			// Studio accent chest stripe (world Z = 9 * z)
			const stripeShape = _createRoundedRectShape( d.torsoWidth * 0.68, d.torsoHeight * 0.22, d.torsoHeight * 0.09, 0, d.torsoHeight * 0.56 );
			torsoVisual.add( this._createShapeMesh( stripeShape, pal.bodyAccent, 'torsoStripeMesh', 1 * z ) );

			// Emblem badge (world Z = 10 * z)
			const badgeMesh = this._createCircleMesh( d.torsoWidth * 0.12, pal.accent, 'torsoBadgeMesh', 2 * z );
			badgeMesh.position.set( 0, d.torsoHeight * 0.56, 2 * z );
			torsoVisual.add( badgeMesh );

		}

		// -------------------------------------------------------------------
		// Back Arm (Left): world Z = 1*z (upper), 2*z (forearm), 3*z (hand)
		// Child of torso (torso is at world Z = 8*z -> local Z = -7*z)
		// -------------------------------------------------------------------
		const upperArmL = new Group();
		upperArmL.name = 'upperArmL';
		upperArmL.position.set( - d.shoulderX, d.shoulderY, - 7 * z );
		torso.add( upperArmL );

		const upperArmLShape = isBird
			? _createWingShape( d.upperArmLength, d.limbThickness * 1.45, false )
			: _createLimbShape( d.upperArmLength, d.limbThickness, d.limbThickness * 0.88 );
		upperArmL.add( this._createShapeMesh( upperArmLShape, pal.limb, 'upperArmLMesh', 0 ) );

		const forearmL = new Group();
		forearmL.name = 'forearmL';
		forearmL.position.set( d.upperArmLength, 0, 1 * z );
		upperArmL.add( forearmL );

		const forearmLShape = isBird
			? _createWingShape( d.forearmLength, d.limbThickness * 1.22, true )
			: _createLimbShape( d.forearmLength, d.limbThickness * 0.86, d.limbThickness * 0.74 );
		forearmL.add( this._createShapeMesh( forearmLShape, isBird ? pal.hand : pal.limb, 'forearmLMesh', 0 ) );

		const handLMesh = this._createCircleMesh( d.limbThickness * ( isBird ? 0.36 : 0.52 ), pal.hand, 'handLMesh', 1 * z );
		handLMesh.position.set( d.forearmLength, 0, 1 * z );
		forearmL.add( handLMesh );

		const handLAnchor = new Group();
		handLAnchor.name = 'handLAnchor';
		handLAnchor.position.set( d.forearmLength, 0, 0 );
		forearmL.add( handLAnchor );

		// -------------------------------------------------------------------
		// Back Leg (Left): world Z = 4*z (thigh), 5*z (shin), 6*z (foot)
		// Child of hips (hips is at world Z = 0)
		// -------------------------------------------------------------------
		const thighL = new Group();
		thighL.name = 'thighL';
		thighL.position.set( - d.hipHalfWidth, 0, 4 * z );
		hips.add( thighL );

		const legThick = isBird ? d.limbThickness * 0.42 : d.limbThickness * 1.04;
		thighL.add( this._createShapeMesh( _createLimbShape( d.thighLength, legThick, legThick * 0.9 ), pal.leg, 'thighLMesh', 0 ) );

		const shinL = new Group();
		shinL.name = 'shinL';
		shinL.position.set( d.thighLength, 0, 1 * z );
		thighL.add( shinL );

		shinL.add( this._createShapeMesh( _createLimbShape( d.shinLength, legThick * 0.88, legThick * 0.78 ), pal.leg, 'shinLMesh', 0 ) );

		const footLShape = _createRoundedRectShape( d.limbThickness * 1.35, d.limbThickness * 0.62, d.limbThickness * 0.28, d.limbThickness * 0.22, 0 );
		const footLMesh = this._createShapeMesh( footLShape, pal.shoe, 'footLMesh', 1 * z );
		footLMesh.position.set( d.shinLength, 0, 1 * z );
		footLMesh.rotation.z = HALF_PI;
		shinL.add( footLMesh );

		const footLAnchor = new Group();
		footLAnchor.name = 'footLAnchor';
		footLAnchor.position.set( d.shinLength, 0, 0 );
		shinL.add( footLAnchor );

		// -------------------------------------------------------------------
		// Front Leg (Right): world Z = 11*z (thigh), 12*z (shin), 13*z (foot)
		// -------------------------------------------------------------------
		const thighR = new Group();
		thighR.name = 'thighR';
		thighR.position.set( d.hipHalfWidth, 0, 11 * z );
		hips.add( thighR );

		thighR.add( this._createShapeMesh( _createLimbShape( d.thighLength, legThick, legThick * 0.9 ), pal.leg, 'thighRMesh', 0 ) );

		const shinR = new Group();
		shinR.name = 'shinR';
		shinR.position.set( d.thighLength, 0, 1 * z );
		thighR.add( shinR );

		shinR.add( this._createShapeMesh( _createLimbShape( d.shinLength, legThick * 0.88, legThick * 0.78 ), pal.leg, 'shinRMesh', 0 ) );

		const footRShape = _createRoundedRectShape( d.limbThickness * 1.35, d.limbThickness * 0.62, d.limbThickness * 0.28, d.limbThickness * 0.22, 0 );
		const footRMesh = this._createShapeMesh( footRShape, pal.shoe, 'footRMesh', 1 * z );
		footRMesh.position.set( d.shinLength, 0, 1 * z );
		footRMesh.rotation.z = HALF_PI;
		shinR.add( footRMesh );

		const footRAnchor = new Group();
		footRAnchor.name = 'footRAnchor';
		footRAnchor.position.set( d.shinLength, 0, 0 );
		shinR.add( footRAnchor );

		// -------------------------------------------------------------------
		// Head: world Z = 15*z (attached to top of torso, local Z = 7*z)
		// -------------------------------------------------------------------
		const head = new Group();
		head.name = 'head';
		const headBaseY = isBird ? d.torsoHeight * 0.80 : d.torsoHeight * 0.96;
		head.position.set( 0, headBaseY, 7 * z );
		torso.add( head );

		// Optional neck or back crest at world Z = 14*z (local Z = -1*z)
		if ( isHuman ) {

			const neckShape = _createRoundedRectShape( d.headRadiusX * 0.64, d.headCenterY * 0.8, d.headRadiusX * 0.22, 0, d.headCenterY * 0.2 );
			head.add( this._createShapeMesh( neckShape, pal.head, 'neckMesh', - 1 * z ) );

		} else if ( isBird ) {

			// Stylized head crest feathers behind head (world Z = 14*z)
			const crestShape = _createTriangleShape(
				- d.headRadiusX * 0.26, d.headCenterY + d.headRadiusY * 0.72,
				d.headRadiusX * 0.14, d.headCenterY + d.headRadiusY * 1.38,
				d.headRadiusX * 0.34, d.headCenterY + d.headRadiusY * 0.68
			);
			head.add( this._createShapeMesh( crestShape, pal.accent, 'crestMesh', - 1 * z ) );

		}

		// Head main shape (world Z = 15*z, local Z = 0)
		const headShape = _createEllipseShape( d.headRadiusX, d.headRadiusY, 0, d.headCenterY );
		head.add( this._createShapeMesh( headShape, pal.head, 'headMesh', 0 ) );

		// Head decorative layer (world Z = 16*z, local Z = 1*z)
		if ( isHuman ) {

			const hairColor = pal.hair || '#292524';
			const hairShape = new Shape();
			hairShape.moveTo( - d.headRadiusX * 1.04, d.headCenterY + d.headRadiusY * 0.08 );
			hairShape.bezierCurveTo(
				- d.headRadiusX * 1.08, d.headCenterY + d.headRadiusY * 1.12,
				d.headRadiusX * 0.95, d.headCenterY + d.headRadiusY * 1.22,
				d.headRadiusX * 1.06, d.headCenterY + d.headRadiusY * 0.12
			);
			hairShape.quadraticCurveTo(
				d.headRadiusX * 0.42, d.headCenterY + d.headRadiusY * 0.65,
				- d.headRadiusX * 0.28, d.headCenterY + d.headRadiusY * 0.48
			);
			hairShape.quadraticCurveTo(
				- d.headRadiusX * 0.72, d.headCenterY + d.headRadiusY * 0.42,
				- d.headRadiusX * 1.04, d.headCenterY + d.headRadiusY * 0.08
			);
			head.add( this._createShapeMesh( hairShape, hairColor, 'hairMesh', 1 * z ) );

		} else if ( ! isBird ) {

			// Mascot forehead accent swoop (world Z = 16*z)
			const crownShape = _createEllipseShape( d.headRadiusX * 0.56, d.headRadiusY * 0.24, 0, d.headCenterY + d.headRadiusY * 0.78 );
			head.add( this._createShapeMesh( crownShape, pal.body, 'crownMesh', 1 * z ) );

		}

		// -------------------------------------------------------------------
		// Eyes, Eyelids, Brows & Mouth (world Z = 18*z .. 30*z)
		// -------------------------------------------------------------------
		const eyeY = d.headCenterY + d.eyeOffsetY;
		const eyeR = d.eyeRadius;

		const eyeL = new Group();
		eyeL.name = 'eyeL';
		eyeL.position.set( - d.eyeOffsetX, eyeY, 3 * z ); // world Z = 18*z
		head.add( eyeL );
		eyeL.add( this._createCircleMesh( eyeR, pal.eyeSclera, 'eyeLScleraMesh', 0 ) );
		const pupilL = this._createCircleMesh( eyeR * 0.56, pal.eyePupil, 'eyeLPupilMesh', 1 * z ); // world Z = 19*z
		pupilL.position.set( eyeR * 0.08, 0, 1 * z );
		eyeL.add( pupilL );
		const glintL = this._createCircleMesh( eyeR * 0.2, '#ffffff', 'eyeLGlintMesh', 2 * z, 12 ); // world Z = 20*z
		glintL.position.set( eyeR * 0.22, eyeR * 0.22, 2 * z );
		eyeL.add( glintL );

		const eyeRGroup = new Group();
		eyeRGroup.name = 'eyeR';
		eyeRGroup.position.set( d.eyeOffsetX, eyeY, 6 * z ); // world Z = 21*z
		head.add( eyeRGroup );
		eyeRGroup.add( this._createCircleMesh( eyeR, pal.eyeSclera, 'eyeRScleraMesh', 0 ) );
		const pupilR = this._createCircleMesh( eyeR * 0.56, pal.eyePupil, 'eyeRPupilMesh', 1 * z ); // world Z = 22*z
		pupilR.position.set( eyeR * 0.08, 0, 1 * z );
		eyeRGroup.add( pupilR );
		const glintR = this._createCircleMesh( eyeR * 0.2, '#ffffff', 'eyeRGlintMesh', 2 * z, 12 ); // world Z = 23*z
		glintR.position.set( eyeR * 0.22, eyeR * 0.22, 2 * z );
		eyeRGroup.add( glintR );

		// Eyelids anchored at the top edge of each eye so scaling Y in [0..1] sweeps cleanly downward
		const lidW = eyeR * 2.24;
		const lidH = eyeR * 2.24;
		const lidShape = _createRoundedRectShape( lidW, lidH, eyeR * 0.35, 0, - lidH * 0.5 );

		const lidL = new Group();
		lidL.name = 'lidL';
		lidL.position.set( - d.eyeOffsetX, eyeY + eyeR * 1.12, 9 * z ); // world Z = 24*z
		lidL.add( this._createShapeMesh( lidShape, pal.eyelid, 'lidLMesh', 0 ) );
		lidL.scale.set( 1, 0.001, 1 );
		lidL.visible = false;
		head.add( lidL );

		const lidR = new Group();
		lidR.name = 'lidR';
		lidR.position.set( d.eyeOffsetX, eyeY + eyeR * 1.12, 10 * z ); // world Z = 25*z
		lidR.add( this._createShapeMesh( lidShape, pal.eyelid, 'lidRMesh', 0 ) );
		lidR.scale.set( 1, 0.001, 1 );
		lidR.visible = false;
		head.add( lidR );

		// Expressive eyebrows
		const browW = eyeR * 1.9;
		const browH = Math.max( 2, eyeR * 0.34 );
		const browY = eyeY + eyeR * 1.48;
		const browShape = _createRoundedRectShape( browW, browH, browH * 0.48 );

		const browL = new Group();
		browL.name = 'browL';
		browL.position.set( - d.eyeOffsetX, browY, 11 * z ); // world Z = 26*z
		browL.add( this._createShapeMesh( browShape, pal.brow, 'browLMesh', 0 ) );
		head.add( browL );

		const browR = new Group();
		browR.name = 'browR';
		browR.position.set( d.eyeOffsetX, browY, 12 * z ); // world Z = 27*z
		browR.add( this._createShapeMesh( browShape, pal.brow, 'browRMesh', 0 ) );
		head.add( browR );

		this._brows.left = browL;
		this._brows.right = browR;
		this._brows.baseY = browY;

		// Mouth / Beak group (world Z = 28*z .. 30*z)
		const mouth = new Group();
		mouth.name = 'mouth';
		mouth.position.set( 0, d.headCenterY + d.mouthOffsetY, 13 * z ); // world Z = 28*z
		head.add( mouth );

		if ( isBird ) {

			// Inner mouth cavity (world Z = 28*z)
			const cavityMesh = this._createShapeMesh(
				_createEllipseShape( d.mouthWidth * 0.42, d.mouthWidth * 0.34 ),
				pal.mouthDetail,
				'beakCavityMesh',
				0
			);
			cavityMesh.scale.set( 1, 0.1, 1 );
			mouth.add( cavityMesh );

			// Crisp upper beak triangle (world Z = 29*z)
			const upperBeakGroup = new Group();
			upperBeakGroup.name = 'upperBeak';
			upperBeakGroup.position.set( 0, 0, 1 * z );
			const upperBeakShape = _createTriangleShape(
				- d.mouthWidth * 0.56, 0,
				d.mouthWidth * 0.56, 0,
				0, d.mouthWidth * 0.52
			);
			upperBeakGroup.add( this._createShapeMesh( upperBeakShape, pal.mouth, 'upperBeakMesh', 0 ) );
			mouth.add( upperBeakGroup );

			// Crisp lower beak triangle (world Z = 30*z)
			const lowerBeakGroup = new Group();
			lowerBeakGroup.name = 'lowerBeak';
			lowerBeakGroup.position.set( 0, 0, 2 * z );
			const lowerBeakShape = _createTriangleShape(
				- d.mouthWidth * 0.44, 0,
				d.mouthWidth * 0.44, 0,
				0, - d.mouthWidth * 0.38
			);
			lowerBeakGroup.add( this._createShapeMesh( lowerBeakShape, pal.shoe, 'lowerBeakMesh', 0 ) );
			mouth.add( lowerBeakGroup );

			this._mouthElements.cavity = cavityMesh;
			this._mouthElements.upperBeak = upperBeakGroup;
			this._mouthElements.lowerBeak = lowerBeakGroup;

		} else {

			// Outer mouth cavity (world Z = 28*z)
			const cavityMesh = this._createShapeMesh(
				_createEllipseShape( d.mouthWidth * 0.5, d.mouthWidth * 0.36 ),
				pal.mouthDetail,
				'mouthCavityMesh',
				0
			);
			mouth.add( cavityMesh );

			// Inner tongue / lower lip highlight (world Z = 29*z)
			const tongueMesh = this._createShapeMesh(
				_createEllipseShape( d.mouthWidth * 0.34, d.mouthWidth * 0.18, 0, - d.mouthWidth * 0.12 ),
				pal.mouth,
				'mouthLipMesh',
				1 * z
			);
			mouth.add( tongueMesh );

			this._mouthElements.cavity = cavityMesh;
			this._mouthElements.smileCurve = tongueMesh;

		}

		// -------------------------------------------------------------------
		// Front Arm (Right): world Z = 31*z (upper), 32*z (forearm), 33*z (hand)
		// Child of torso (torso is at world Z = 8*z -> local Z = 23*z)
		// -------------------------------------------------------------------
		const upperArmR = new Group();
		upperArmR.name = 'upperArmR';
		upperArmR.position.set( d.shoulderX, d.shoulderY, 23 * z );
		torso.add( upperArmR );

		const upperArmRShape = isBird
			? _createWingShape( d.upperArmLength, d.limbThickness * 1.45, false )
			: _createLimbShape( d.upperArmLength, d.limbThickness, d.limbThickness * 0.88 );
		upperArmR.add( this._createShapeMesh( upperArmRShape, pal.limb, 'upperArmRMesh', 0 ) );

		const forearmR = new Group();
		forearmR.name = 'forearmR';
		forearmR.position.set( d.upperArmLength, 0, 1 * z );
		upperArmR.add( forearmR );

		const forearmRShape = isBird
			? _createWingShape( d.forearmLength, d.limbThickness * 1.22, true )
			: _createLimbShape( d.forearmLength, d.limbThickness * 0.86, d.limbThickness * 0.74 );
		forearmR.add( this._createShapeMesh( forearmRShape, isBird ? pal.hand : pal.limb, 'forearmRMesh', 0 ) );

		const handRMesh = this._createCircleMesh( d.limbThickness * ( isBird ? 0.36 : 0.52 ), pal.hand, 'handRMesh', 1 * z );
		handRMesh.position.set( d.forearmLength, 0, 1 * z );
		forearmR.add( handRMesh );

		const handRAnchor = new Group();
		handRAnchor.name = 'handRAnchor';
		handRAnchor.position.set( d.forearmLength, 0, 0 );
		forearmR.add( handRAnchor );

		// Register named parts
		this.parts = {
			hips,
			torso,
			head,
			eyeL,
			eyeR: eyeRGroup,
			lidL,
			lidR,
			mouth,
			upperArmL,
			forearmL,
			upperArmR,
			forearmR,
			thighL,
			shinL,
			thighR,
			shinR
		};

		this._endEffectors = {
			handL: handLAnchor,
			handR: handRAnchor,
			footL: footLAnchor,
			footR: footRAnchor
		};

		// Compute comfortable standing rest targets in Puppet2D local space
		const shoulderWorldY = d.legHeight + d.shoulderY;
		const armReach = d.upperArmLength + d.forearmLength;
		this._restPose.hipsY = d.legHeight;
		this._restPose.handL = {
			x: - ( d.shoulderX + armReach * 0.34 ),
			y: shoulderWorldY - armReach * 0.78
		};
		this._restPose.handR = {
			x: d.shoulderX + armReach * 0.34,
			y: shoulderWorldY - armReach * 0.78
		};
		this._restPose.footL = {
			x: - d.hipHalfWidth * 1.15,
			y: d.limbThickness * 0.3
		};
		this._restPose.footR = {
			x: d.hipHalfWidth * 1.15,
			y: d.limbThickness * 0.3
		};

	}

	_applyRestPose() {

		this.parts.hips.position.set( 0, this._restPose.hipsY, 0 );
		this.parts.hips.rotation.z = 0;
		this.parts.torso.position.set( 0, 0, 8 * this.zStep );
		this.parts.torso.rotation.z = 0;
		this.parts.torso.scale.set( 1, 1, 1 );
		this._torsoVisual.scale.set( 1, 1, 1 );
		this.parts.head.rotation.z = 0;

		this.setFootTarget( 'left', this._restPose.footL.x, this._restPose.footL.y );
		this.setFootTarget( 'right', this._restPose.footR.x, this._restPose.footR.y );
		this.setHandTarget( 'left', this._restPose.handL.x, this._restPose.handL.y );
		this.setHandTarget( 'right', this._restPose.handR.x, this._restPose.handR.y );
		this.setExpression( this._expression, this._expressionWeight );
		this.setMouthOpen( 0, 1 );
		this.setBlink( 0 );

	}

	_computeTorsoTransform2D() {

		const hips = this.parts.hips;
		const torso = this.parts.torso;
		const hipsRot = hips.rotation.z;
		const cosH = Math.cos( hipsRot );
		const sinH = Math.sin( hipsRot );

		return {
			x: hips.position.x + cosH * torso.position.x - sinH * torso.position.y,
			y: hips.position.y + sinH * torso.position.x + cosH * torso.position.y,
			rot: hipsRot + torso.rotation.z,
			sx: torso.scale.x,
			sy: torso.scale.y
		};

	}

	/**
	 * Solves analytical 2-bone IK for the left or right arm so the hand reaches `(x, y)`
	 * in `Puppet2D` local space.
	 *
	 * @param {string} side - `'left'` / `'L'` or `'right'` / `'R'`.
	 * @param {number} x - Target hand X coordinate in `Puppet2D` local space.
	 * @param {number} y - Target hand Y coordinate in `Puppet2D` local space.
	 * @param {number} [bendDir] - Optional elbow bend direction (`+1` or `-1`).
	 * @return {{ angle1: number, angle2: number, elbowX: number, elbowY: number, endX: number, endY: number }} Solved IK result.
	 */
	setHandTarget( side, x, y, bendDir ) {

		const isLeft = String( side ).toLowerCase().startsWith( 'l' );
		const upperArm = isLeft ? this.parts.upperArmL : this.parts.upperArmR;
		const forearm = isLeft ? this.parts.forearmL : this.parts.forearmR;
		const targetVec = isLeft ? this.ikTargets.handL : this.ikTargets.handR;

		targetVec.set( x, y );

		const t2d = this._computeTorsoTransform2D();
		const cosT = Math.cos( t2d.rot );
		const sinT = Math.sin( t2d.rot );
		const localSX = upperArm.position.x * t2d.sx;
		const localSY = upperArm.position.y * t2d.sy;

		const shoulderX = t2d.x + cosT * localSX - sinT * localSY;
		const shoulderY = t2d.y + sinT * localSX + cosT * localSY;

		const resolvedBend = bendDir !== undefined ? bendDir : ( isLeft ? 1 : - 1 );
		const ik = solveIK2D(
			shoulderX,
			shoulderY,
			x,
			y,
			this._dims.upperArmLength,
			this._dims.forearmLength,
			resolvedBend
		);

		upperArm.rotation.z = ik.angle1 - t2d.rot;
		forearm.rotation.z = ik.angle2;

		return ik;

	}

	/**
	 * Solves analytical 2-bone IK for the left or right leg so the foot reaches `(x, y)`
	 * in `Puppet2D` local space.
	 *
	 * @param {string} side - `'left'` / `'L'` or `'right'` / `'R'`.
	 * @param {number} x - Target foot X coordinate in `Puppet2D` local space.
	 * @param {number} y - Target foot Y coordinate in `Puppet2D` local space.
	 * @param {number} [bendDir] - Optional knee bend direction (`+1` or `-1`).
	 * @return {{ angle1: number, angle2: number, elbowX: number, elbowY: number, endX: number, endY: number }} Solved IK result.
	 */
	setFootTarget( side, x, y, bendDir ) {

		const isLeft = String( side ).toLowerCase().startsWith( 'l' );
		const thigh = isLeft ? this.parts.thighL : this.parts.thighR;
		const shin = isLeft ? this.parts.shinL : this.parts.shinR;
		const targetVec = isLeft ? this.ikTargets.footL : this.ikTargets.footR;

		targetVec.set( x, y );

		const hips = this.parts.hips;
		const hipsRot = hips.rotation.z;
		const cosH = Math.cos( hipsRot );
		const sinH = Math.sin( hipsRot );

		const hipX = hips.position.x + cosH * thigh.position.x - sinH * thigh.position.y;
		const hipY = hips.position.y + sinH * thigh.position.x + cosH * thigh.position.y;

		const resolvedBend = bendDir !== undefined ? bendDir : 1;
		const ik = solveIK2D(
			hipX,
			hipY,
			x,
			y,
			this._dims.thighLength,
			this._dims.shinLength,
			resolvedBend
		);

		thigh.rotation.z = ik.angle1 - hipsRot;
		shin.rotation.z = ik.angle2;

		return ik;

	}

	/**
	 * Applies a named facial expression preset to eyes, eyebrows, and mouth framing.
	 *
	 * @param {string} name - Expression preset (`'neutral' | 'happy' | 'surprised' | 'focused'`).
	 * @param {number} [weight=1] - Expression intensity in `[0, 1]`.
	 * @return {this} Fluent reference.
	 */
	setExpression( name, weight = 1 ) {

		const w = _clamp( Number.isFinite( weight ) ? weight : 1, 0, 1 );
		const expr = ( name === 'happy' || name === 'surprised' || name === 'focused' ) ? name : 'neutral';

		this._expression = expr;
		this._expressionWeight = w;

		const eyeR = this._dims.eyeRadius;
		const baseBrowY = this._brows.baseY;
		const browL = this._brows.left;
		const browR = this._brows.right;
		const eyeL = this.parts.eyeL;
		const eyeRGroup = this.parts.eyeR;

		let browLift = 0;
		let browTilt = 0;
		let eyeScaleX = 1;
		let eyeScaleY = 1;

		if ( expr === 'happy' ) {

			browLift = eyeR * 0.34 * w;
			browTilt = 0.14 * w;
			eyeScaleX = 1 + 0.08 * w;
			eyeScaleY = 1 - 0.12 * w;

		} else if ( expr === 'surprised' ) {

			browLift = eyeR * 0.68 * w;
			browTilt = 0.08 * w;
			eyeScaleX = 1 + 0.18 * w;
			eyeScaleY = 1 + 0.22 * w;

		} else if ( expr === 'focused' ) {

			browLift = - eyeR * 0.26 * w;
			browTilt = - 0.26 * w;
			eyeScaleX = 1 + 0.04 * w;
			eyeScaleY = 1 - 0.18 * w;

		}

		browL.position.y = baseBrowY + browLift;
		browR.position.y = baseBrowY + browLift;
		browL.rotation.z = browTilt;
		browR.rotation.z = - browTilt;

		eyeL.scale.set( eyeScaleX, eyeScaleY, 1 );
		eyeRGroup.scale.set( eyeScaleX, eyeScaleY, 1 );

		// Re-apply mouth shaping so expression nuances (e.g. happy width, surprised O) reflect immediately
		this.setMouthOpen( this._jawOpen, this._mouthWidth );

		return this;

	}

	/**
	 * Drives the 2D puppet mouth or bird beak opening and horizontal width.
	 *
	 * @param {number} jawOpen - Normalized mouth openness in `[0, 1]`.
	 * @param {number} [mouthWidth=1] - Horizontal mouth width multiplier (clamped to `[0.4, 1.8]`).
	 * @return {this} Fluent reference.
	 */
	setMouthOpen( jawOpen, mouthWidth = 1 ) {

		const open = _clamp( Number.isFinite( jawOpen ) ? jawOpen : 0, 0, 1 );
		const width = _clamp( Number.isFinite( mouthWidth ) ? mouthWidth : 1, 0.4, 1.8 );

		this._jawOpen = open;
		this._mouthWidth = width;

		const w = this._expressionWeight;
		const exprOpenBonus = this._expression === 'surprised' ? 0.35 * w : 0;
		const exprWidthMult = this._expression === 'happy'
			? ( 1 + 0.22 * w )
			: ( this._expression === 'surprised' ? ( 1 - 0.22 * w ) : 1 );

		const effectiveOpen = _clamp( Math.max( open, exprOpenBonus ), 0, 1 );
		const effectiveWidth = _clamp( width * exprWidthMult, 0.4, 1.85 );

		if ( this._spec.style === 'vector_bird' ) {

			const shift = this._dims.mouthWidth * 0.24 * effectiveOpen;
			this._mouthElements.upperBeak.position.y = shift * 0.55;
			this._mouthElements.lowerBeak.position.y = - shift * 0.85;
			this._mouthElements.upperBeak.scale.set( effectiveWidth, 1, 1 );
			this._mouthElements.lowerBeak.scale.set( effectiveWidth, 1, 1 );
			this._mouthElements.cavity.scale.set( effectiveWidth * 0.9, 0.08 + effectiveOpen * 0.95, 1 );
			this._mouthElements.cavity.visible = effectiveOpen > 0.03;

		} else {

			const scaleY = 0.16 + effectiveOpen * 1.15;
			this._mouthElements.cavity.scale.set( effectiveWidth, scaleY, 1 );

			if ( this._mouthElements.smileCurve ) {

				this._mouthElements.smileCurve.scale.set( effectiveWidth * 0.92, 0.25 + effectiveOpen * 0.85, 1 );
				this._mouthElements.smileCurve.visible = effectiveOpen > 0.08;

			}

		}

		return this;

	}

	/**
	 * Evaluates a `LipSyncTrack` (from `LipSync.js` or `AudioLipSyncAnalyzer.js`) at `timeSeconds`
	 * and drives this puppet's mouth opening and width deterministically.
	 *
	 * @param {?Object} lipSyncTrack - Track implementing `.evaluate( timeSeconds )`.
	 * @param {number} timeSeconds - Timeline timestamp in seconds.
	 * @return {?Object} Evaluated lip-sync state, or `null` if no track was provided.
	 */
	applyLipSync( lipSyncTrack, timeSeconds ) {

		if ( ! lipSyncTrack || typeof lipSyncTrack.evaluate !== 'function' ) {

			this.setMouthOpen( 0, 1 );
			return null;

		}

		const state = lipSyncTrack.evaluate( timeSeconds );
		const jawOpen = state && Number.isFinite( state.jawOpen ) ? state.jawOpen : 0;
		const lipWide = state && Number.isFinite( state.lipWide ) ? state.lipWide : 0;
		const lipRound = state && Number.isFinite( state.lipRound ) ? state.lipRound : 0;
		const mouthWidth = MathUtils.clamp( 1 + lipWide * 0.45 - lipRound * 0.42, 0.5, 1.6 );

		this.setMouthOpen( jawOpen, mouthWidth );

		return state;

	}

	/**
	 * Sets eyelid blink closure amount in `[0, 1]`.
	 *
	 * @param {number} amount - Closure amount (`0` = fully open, `1` = fully closed).
	 * @return {this} Fluent reference.
	 */
	setBlink( amount ) {

		const closure = _clamp( Number.isFinite( amount ) ? amount : 0, 0, 1 );
		this._blinkAmount = closure;

		const isVisible = closure > 0.005;
		const sy = Math.max( 0.001, closure );

		this.parts.lidL.visible = isVisible;
		this.parts.lidR.visible = isVisible;
		this.parts.lidL.scale.set( 1, sy, 1 );
		this.parts.lidR.scale.set( 1, sy, 1 );

		return this;

	}

	/**
	 * Returns this puppet's nominal 2D bounding dimensions for auto-layout containers.
	 *
	 * @return {{ width: number, height: number }} Dimensions in 2D scene units.
	 */
	getSize() {

		return {
			width: this._dims.width,
			height: this._dims.height
		};

	}

	/**
	 * Pure-time deterministic animation evaluator supporting idle breathing, gentle
	 * wing/arm sway, automatic blinking, optional `LipSyncTrack` mouth animation, and
	 * procedural gesture presets (`'idle'`, `'wave'`, `'present_right'`, `'present_left'`, `'walk'`).
	 *
	 * Holds zero frame-to-frame integration state — arbitrary forward/backward seeks
	 * produce bit-for-bit identical rig poses.
	 *
	 * @param {number} timeSeconds - Timeline timestamp in seconds.
	 * @param {Object} [options={}] - Evaluation options.
	 * @param {string} [options.gesture='idle'] - Gesture preset (`'idle' | 'wave' | 'present_right' | 'present_left' | 'walk'`).
	 * @param {?Object} [options.lipSyncTrack=null] - Optional `LipSyncTrack` instance.
	 * @param {string} [options.expression] - Optional facial expression override.
	 * @param {number} [options.expressionWeight] - Optional expression intensity in `[0, 1]`.
	 * @param {boolean} [options.autoBlink=true] - Whether to run deterministic `AutoBlink`.
	 * @param {number} [options.blinkOverride] - Explicit blink closure override in `[0, 1]`.
	 * @param {number} [options.breathRate=0.32] - Idle breathing frequency in Hz.
	 * @param {number} [options.breathAmp=1] - Idle breathing amplitude multiplier.
	 * @return {{ timeSeconds: number, gesture: string, blink: number, jawOpen: number, mouthWidth: number, expression: string }} Summary of evaluated puppet state.
	 */
	evaluate( timeSeconds, options = {} ) {

		const t = Number.isFinite( timeSeconds ) ? timeSeconds : 0;
		const gesture = options.gesture || 'idle';
		const breathRate = options.breathRate ?? 0.32;
		const breathAmp = options.breathAmp ?? 1;
		const d = this._dims;
		const isBird = this._spec.style === 'vector_bird';

		const breathTheta = t * breathRate * TWO_PI + this._seedPhase;
		const breathWave = Math.sin( breathTheta );
		const swayWave = Math.sin( t * 1.45 + this._seedPhase * 0.7 );

		// 1. Reset & drive hips/torso/head deterministically
		const breathBob = breathWave * d.height * 0.012 * breathAmp;
		const walkCycle = t * 5.2 + this._seedPhase * 0.25;
		const isWalk = gesture === 'walk';

		const hipsX = isWalk ? Math.sin( walkCycle ) * d.hipHalfWidth * 0.22 : 0;
		const walkBounce = isWalk ? Math.abs( Math.sin( walkCycle ) ) * d.height * 0.022 : 0;

		this.parts.hips.position.set( hipsX, this._restPose.hipsY + breathBob + walkBounce, 0 );
		this.parts.hips.rotation.z = isWalk ? Math.sin( walkCycle ) * 0.04 : 0;

		this.parts.torso.position.set( 0, 0, 8 * this.zStep );
		this.parts.torso.scale.set( 1, 1, 1 );
		this._torsoVisual.scale.set(
			1 - breathWave * 0.014 * breathAmp,
			1 + breathWave * 0.018 * breathAmp,
			1
		);

		let torsoLean = swayWave * 0.025;
		let headTilt = Math.sin( t * 1.1 + this._seedPhase ) * 0.045;

		if ( gesture === 'wave' ) {

			torsoLean = - 0.04 + Math.sin( t * 3.5 ) * 0.02;
			headTilt = 0.08 + Math.sin( t * 3.5 ) * 0.04;

		} else if ( gesture === 'present_right' ) {

			torsoLean = - 0.055 + breathWave * 0.015;
			headTilt = - 0.06 + swayWave * 0.02;

		} else if ( gesture === 'present_left' ) {

			torsoLean = 0.055 + breathWave * 0.015;
			headTilt = 0.06 + swayWave * 0.02;

		} else if ( isWalk ) {

			torsoLean = Math.cos( walkCycle ) * 0.045;
			headTilt = - Math.cos( walkCycle ) * 0.03;

		}

		this.parts.torso.rotation.z = torsoLean;
		this.parts.head.rotation.z = headTilt;

		// 2. Legs / feet IK
		if ( isWalk ) {

			const strideX = d.hipHalfWidth * 2.05;
			const liftH = d.legHeight * 0.24;
			const phaseL = Math.sin( walkCycle );
			const phaseR = Math.sin( walkCycle + Math.PI );
			const liftL = Math.max( 0, Math.cos( walkCycle ) ) * liftH;
			const liftR = Math.max( 0, Math.cos( walkCycle + Math.PI ) ) * liftH;

			this.setFootTarget( 'left', this._restPose.footL.x + phaseL * strideX, this._restPose.footL.y + liftL, 1 );
			this.setFootTarget( 'right', this._restPose.footR.x + phaseR * strideX, this._restPose.footR.y + liftR, 1 );

		} else {

			this.setFootTarget( 'left', this._restPose.footL.x, this._restPose.footL.y, 1 );
			this.setFootTarget( 'right', this._restPose.footR.x, this._restPose.footR.y, 1 );

		}

		// 3. Arms / wings IK by gesture preset
		const armReach = d.upperArmLength + d.forearmLength;
		const shoulderWorldY = this._restPose.hipsY + d.shoulderY;
		const wingFlap = isBird ? Math.sin( t * 3.2 + this._seedPhase ) * armReach * 0.16 : 0;
		const idleSwayX = Math.sin( t * 1.6 + this._seedPhase ) * armReach * 0.08;
		const idleSwayY = Math.cos( t * 1.6 + this._seedPhase ) * armReach * 0.06;

		if ( gesture === 'wave' ) {

			const waveOsc = Math.sin( t * 7.5 );
			this.setHandTarget(
				'left',
				this._restPose.handL.x - idleSwayX * 0.5,
				this._restPose.handL.y + idleSwayY * 0.5 + wingFlap * 0.5,
				1
			);
			this.setHandTarget(
				'right',
				d.shoulderX + armReach * ( 0.42 + 0.24 * waveOsc ),
				shoulderWorldY + armReach * ( 0.62 + 0.08 * Math.cos( t * 7.5 ) ),
				- 1
			);

		} else if ( gesture === 'present_right' ) {

			const emphasize = Math.sin( t * 2.4 + this._seedPhase ) * armReach * 0.06;
			this.setHandTarget(
				'left',
				this._restPose.handL.x + armReach * 0.08,
				this._restPose.handL.y + armReach * 0.04,
				1
			);
			this.setHandTarget(
				'right',
				d.shoulderX + armReach * 0.84,
				shoulderWorldY + armReach * 0.16 + emphasize,
				- 1
			);

		} else if ( gesture === 'present_left' ) {

			const emphasize = Math.sin( t * 2.4 + this._seedPhase ) * armReach * 0.06;
			this.setHandTarget(
				'left',
				- ( d.shoulderX + armReach * 0.84 ),
				shoulderWorldY + armReach * 0.16 + emphasize,
				1
			);
			this.setHandTarget(
				'right',
				this._restPose.handR.x - armReach * 0.08,
				this._restPose.handR.y + armReach * 0.04,
				- 1
			);

		} else if ( isWalk ) {

			const swingAmp = armReach * 0.42;
			const swingL = Math.sin( walkCycle + Math.PI ) * swingAmp;
			const swingR = Math.sin( walkCycle ) * swingAmp;
			this.setHandTarget( 'left', this._restPose.handL.x + swingL, this._restPose.handL.y + Math.abs( swingL ) * 0.2, 1 );
			this.setHandTarget( 'right', this._restPose.handR.x + swingR, this._restPose.handR.y + Math.abs( swingR ) * 0.2, - 1 );

		} else {

			// Default 'idle'
			this.setHandTarget(
				'left',
				this._restPose.handL.x - idleSwayX - ( isBird ? armReach * 0.18 : 0 ),
				this._restPose.handL.y + idleSwayY + wingFlap,
				1
			);
			this.setHandTarget(
				'right',
				this._restPose.handR.x + idleSwayX + ( isBird ? armReach * 0.18 : 0 ),
				this._restPose.handR.y - idleSwayY + wingFlap,
				- 1
			);

		}

		// 4. Blink
		const blink = options.blinkOverride !== undefined
			? options.blinkOverride
			: ( options.autoBlink === false ? 0 : this._autoBlink.evaluate( t ) );
		this.setBlink( blink );

		// 5. Expression & LipSync
		const exprName = options.expression !== undefined ? options.expression : this._expression;
		const exprWeight = options.expressionWeight !== undefined ? options.expressionWeight : this._expressionWeight;
		this.setExpression( exprName, exprWeight );

		if ( options.lipSyncTrack ) {

			this.applyLipSync( options.lipSyncTrack, t );

		} else {

			this.setMouthOpen( 0, 1 );

		}

		return {
			timeSeconds: t,
			gesture,
			blink: this._blinkAmount,
			jawOpen: this._jawOpen,
			mouthWidth: this._mouthWidth,
			expression: this._expression
		};

	}

	/**
	 * Disposes all GPU geometries and materials created by this puppet.
	 */
	dispose() {

		if ( this._disposed ) return;
		this._disposed = true;

		for ( let i = 0; i < this._geometries.length; i ++ ) {

			this._geometries[ i ].dispose();

		}

		for ( let i = 0; i < this._materials.length; i ++ ) {

			this._materials[ i ].dispose();

		}

		this._geometries.length = 0;
		this._materials.length = 0;

	}

}

export {
	PUPPET_2D_ARCHETYPES,
	solveIK2D,
	Puppet2D
};
