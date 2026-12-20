/**
 * Complex 3D Visual-Metaphor Typography & Text-Driven Transition Engine for Rusty3JS.
 *
 * Synthesizes industry motion-design workflows (Cinema 4D MoText + Effectors, After Effects
 * Text Animators & "Through-the-Letter" Aperture Match Cuts, Houdini Font SOP curve deformers)
 * with modern arXiv semantic & modal kinetic typography research (*Word-As-Image*, *Strike a
 * Chord! Modal Kinetic Typography*) into a pure-time, deterministic, WebGL + WebGPU-safe
 * 3D typography engine:
 *
 * - **Dual Vector Engine:** Extrudes true curved Bézier outlines from any Three.js `Font`
 *   (`FontLoader` `.typeface.json` — serif, sans, lowercase, punctuation) OR falls back to a
 *   zero-asset geometric vector glyph table (`ExtrudedText3D.buildGlyphGeometry`).
 * - **Per-Letter 3D Geometry + Live Vertex Deformers:** Every character is an independent
 *   watertight beveled 3D `ExtrudeGeometry` mesh with stored rest-pose vertices so viscous
 *   melting/bleeding, gravitational spaghettification, modal squash-and-stretch, and path
 *   curving deform cleanly without per-frame allocations.
 * - **Automatic Inner-Counter Aperture Detection:** Inspects `Shape.holes` (`O`, `o`, `A`,
 *   `P`, `D`, `0`, etc.) to find exact 3D portal centers and clear radii so cameras can fly
 *   mathematically dead-center *through* a letter's opening into the next scene.
 * - **10 Semantic Visual Metaphors (`TYPOGRAPHY_METAPHORS`):** `STATIC`, `CAGE_COMPRESS`,
 *   `EXHALE_CALM`, `MELT_BLEED`, `OVERTHINK_ECHO`, `GRAVITY_SPAGHETTI`, `CLIFF_BRIDGE`,
 *   `PARABOLIC_VAULT`, `PATH_FLOW`, `FLOATING_LANTERNS`.
 * - **Text-Driven Transitions (`TypographyFlowRig`):** `computeThroughLetterPortal`,
 *   `computeStemWipe`, `computeWordMorph`, `syncMirrorReflection`, and `sampleCameraRail`.
 *
 * 100% WebGL + WebGPU safe — imports strictly from `'three'` and sibling mograph modules.
 *
 * @module MetaphorTypography3D
 */

import {
	CatmullRomCurve3,
	Color,
	ExtrudeGeometry,
	Group,
	Matrix4,
	Mesh,
	MeshPhysicalMaterial,
	MeshStandardMaterial,
	Quaternion,
	Vector3
} from 'three';

import { buildGlyphGeometry } from './ExtrudedText3D.js';

/**
 * Frozen catalog of 10 pure-time semantic visual-metaphor choreography modes.
 *
 * @constant
 * @type {Readonly<Object<string, string>>}
 */
export const TYPOGRAPHY_METAPHORS = Object.freeze( {
	STATIC: 'STATIC',
	CAGE_COMPRESS: 'CAGE_COMPRESS',
	EXHALE_CALM: 'EXHALE_CALM',
	MELT_BLEED: 'MELT_BLEED',
	OVERTHINK_ECHO: 'OVERTHINK_ECHO',
	GRAVITY_SPAGHETTI: 'GRAVITY_SPAGHETTI',
	CLIFF_BRIDGE: 'CLIFF_BRIDGE',
	PARABOLIC_VAULT: 'PARABOLIC_VAULT',
	PATH_FLOW: 'PATH_FLOW',
	FLOATING_LANTERNS: 'FLOATING_LANTERNS'
} );

/**
 * Frozen catalog of text-driven smooth camera & scene transition types.
 *
 * @constant
 * @type {Readonly<Object<string, string>>}
 */
export const TYPOGRAPHY_TRANSITIONS = Object.freeze( {
	THROUGH_LETTER_PORTAL: 'THROUGH_LETTER_PORTAL',
	STEM_WIPE: 'STEM_WIPE',
	PIVOT_BRIDGE: 'PIVOT_BRIDGE',
	SHARD_MORPH: 'SHARD_MORPH',
	CAMERA_RAIL: 'CAMERA_RAIL'
} );

/**
 * Frozen catalog of curated PBR cinema materials tailored for sculptural 3D metaphor typography.
 *
 * @constant
 * @type {Readonly<Object<string, Object>>}
 */
export const METAPHOR_TEXT_MATERIALS = Object.freeze( {
	OBSIDIAN_NEON: Object.freeze( {
		id: 'OBSIDIAN_NEON',
		physical: true,
		color: 0x161c2e,
		metalness: 0.72,
		roughness: 0.24,
		emissive: 0x00d8ff,
		emissiveIntensity: 0.95,
		clearcoat: 0.85,
		clearcoatRoughness: 0.14
	} ),
	CRYSTAL_SERIF: Object.freeze( {
		id: 'CRYSTAL_SERIF',
		physical: true,
		color: 0xe6fbff,
		metalness: 0.12,
		roughness: 0.14,
		emissive: 0x38e8ff,
		emissiveIntensity: 0.78,
		clearcoat: 1.0,
		clearcoatRoughness: 0.08,
		transparent: true,
		opacity: 0.92
	} ),
	CRIMSON_LIQUID: Object.freeze( {
		id: 'CRIMSON_LIQUID',
		physical: true,
		color: 0xd8183c,
		metalness: 0.42,
		roughness: 0.12,
		emissive: 0xff1e4d,
		emissiveIntensity: 1.15,
		clearcoat: 1.0,
		clearcoatRoughness: 0.06
	} ),
	CHROME_PRISM: Object.freeze( {
		id: 'CHROME_PRISM',
		physical: true,
		color: 0xe8f4ff,
		metalness: 0.95,
		roughness: 0.12,
		emissive: 0x6238ff,
		emissiveIntensity: 0.65,
		clearcoat: 0.9,
		clearcoatRoughness: 0.08
	} ),
	SOLAR_GOLD: Object.freeze( {
		id: 'SOLAR_GOLD',
		physical: true,
		color: 0xffd25c,
		metalness: 0.90,
		roughness: 0.18,
		emissive: 0xff9824,
		emissiveIntensity: 1.05,
		clearcoat: 0.75,
		clearcoatRoughness: 0.12
	} ),
	COMIC_CYAN: Object.freeze( {
		id: 'COMIC_CYAN',
		physical: false,
		color: 0x52f8ff,
		metalness: 0.10,
		roughness: 0.35,
		emissive: 0x00d4ff,
		emissiveIntensity: 1.15
	} )
} );

const EPS_SCALE = 1e-4;
const TWO_PI = Math.PI * 2;

// Module-scoped scratch objects — zero per-frame allocations in hot evaluation loops
const _v1 = /*@__PURE__*/ new Vector3();
const _v2 = /*@__PURE__*/ new Vector3();
const _v3 = /*@__PURE__*/ new Vector3();
const _v4 = /*@__PURE__*/ new Vector3();
const _up = /*@__PURE__*/ new Vector3( 0, 1, 0 );
const _tangent = /*@__PURE__*/ new Vector3();
const _normal = /*@__PURE__*/ new Vector3();
const _binormal = /*@__PURE__*/ new Vector3();
const _mat4 = /*@__PURE__*/ new Matrix4();
const _quat = /*@__PURE__*/ new Quaternion();

/**
 * Clamps `x` to `[min, max]`.
 *
 * @private
 * @param {number} x - Value to clamp.
 * @param {number} min - Minimum bound.
 * @param {number} max - Maximum bound.
 * @return {number} Clamped value.
 */
function _clamp( x, min, max ) {

	return x < min ? min : ( x > max ? max : x );

}

/**
 * Deterministic `[0, 1]` hash from integer seed.
 *
 * @private
 * @param {number} n - Seed integer.
 * @return {number} Hash value in `[0, 1)`.
 */
function _hash01( n ) {

	const s = Math.sin( n * 127.1 + 311.7 ) * 43758.5453123;
	return s - Math.floor( s );

}

/**
 * Quintic smoothstep in `[0, 1]` for ultra-clean filmic easing.
 *
 * @private
 * @param {number} t - Raw progress in `[0, 1]`.
 * @return {number} Eased progress in `[0, 1]`.
 */
function _easeQuint( t ) {

	const c = _clamp( t, 0, 1 );
	return c * c * c * ( c * ( c * 6 - 15 ) + 10 );

}

/**
 * Analytical damped spring step response (pure-time, zero drift).
 *
 * @private
 * @param {number} dt - Elapsed seconds since activation.
 * @param {number} [omega=14.0] - Natural angular frequency.
 * @param {number} [zeta=0.45] - Damping ratio (`< 1` gives lively overshoot).
 * @return {number} Spring value approaching `1.0`.
 */
function _spring( dt, omega = 14.0, zeta = 0.45 ) {

	if ( dt <= 0 ) return 0;
	const decay = Math.exp( - zeta * omega * dt );
	const wd = omega * Math.sqrt( Math.max( 1e-4, 1 - zeta * zeta ) );
	return 1 - decay * ( Math.cos( wd * dt ) + ( zeta / Math.sqrt( Math.max( 1e-4, 1 - zeta * zeta ) ) ) * Math.sin( wd * dt ) );

}

/**
 * Instantiates a PBR material from {@link METAPHOR_TEXT_MATERIALS} or a custom spec.
 *
 * @param {string|Object} [preset='OBSIDIAN_NEON'] - Preset key or material options object.
 * @return {MeshStandardMaterial|MeshPhysicalMaterial} Created material.
 */
export function createMetaphorMaterial( preset = 'OBSIDIAN_NEON' ) {

	const spec = typeof preset === 'string'
		? ( METAPHOR_TEXT_MATERIALS[ preset.trim().toUpperCase() ] || METAPHOR_TEXT_MATERIALS.OBSIDIAN_NEON )
		: Object.assign( {}, METAPHOR_TEXT_MATERIALS.OBSIDIAN_NEON, preset || {} );

	if ( spec.physical ) {

		return new MeshPhysicalMaterial( {
			color: spec.color !== undefined ? spec.color : 0xffffff,
			metalness: spec.metalness !== undefined ? spec.metalness : 0.6,
			roughness: spec.roughness !== undefined ? spec.roughness : 0.2,
			emissive: new Color( spec.emissive !== undefined ? spec.emissive : 0x000000 ),
			emissiveIntensity: spec.emissiveIntensity !== undefined ? spec.emissiveIntensity : 0.0,
			clearcoat: spec.clearcoat !== undefined ? spec.clearcoat : 0.5,
			clearcoatRoughness: spec.clearcoatRoughness !== undefined ? spec.clearcoatRoughness : 0.15,
			transparent: Boolean( spec.transparent ),
			opacity: spec.opacity !== undefined ? spec.opacity : 1.0
		} );

	}

	return new MeshStandardMaterial( {
		color: spec.color !== undefined ? spec.color : 0xffffff,
		metalness: spec.metalness !== undefined ? spec.metalness : 0.2,
		roughness: spec.roughness !== undefined ? spec.roughness : 0.35,
		emissive: new Color( spec.emissive !== undefined ? spec.emissive : 0x000000 ),
		emissiveIntensity: spec.emissiveIntensity !== undefined ? spec.emissiveIntensity : 0.0,
		transparent: Boolean( spec.transparent ),
		opacity: spec.opacity !== undefined ? spec.opacity : 1.0
	} );

}

/**
 * Inspects an array of 2D `Shape` contours to locate the largest hollow counter/hole
 * (for example, the circular opening inside `O`, `o`, `A`, `P`, `D`, `0`) in local glyph space.
 *
 * @param {Array<Object>} shapes - Three.js `Shape` instances for a single glyph.
 * @param {number} offsetX - Geometry centering X translation applied to the glyph.
 * @param {number} offsetY - Geometry centering Y translation applied to the glyph.
 * @return {?{ x: number, y: number, radiusX: number, radiusY: number, radius: number }} Largest hole aperture, or `null`.
 */
export function findPortalAperture( shapes, offsetX = 0, offsetY = 0 ) {

	if ( ! Array.isArray( shapes ) || shapes.length === 0 ) return null;

	let best = null;
	let bestArea = 0;

	for ( let s = 0; s < shapes.length; s ++ ) {

		const holes = shapes[ s ] && shapes[ s ].holes;
		if ( ! Array.isArray( holes ) || holes.length === 0 ) continue;

		for ( let h = 0; h < holes.length; h ++ ) {

			const pts = holes[ h ].getPoints( 16 );
			if ( ! pts || pts.length < 3 ) continue;

			let minX = Infinity;
			let maxX = - Infinity;
			let minY = Infinity;
			let maxY = - Infinity;

			for ( let p = 0; p < pts.length; p ++ ) {

				const px = pts[ p ].x;
				const py = pts[ p ].y;
				if ( px < minX ) minX = px;
				if ( px > maxX ) maxX = px;
				if ( py < minY ) minY = py;
				if ( py > maxY ) maxY = py;

			}

			const rx = ( maxX - minX ) * 0.5;
			const ry = ( maxY - minY ) * 0.5;
			const area = rx * ry;

			if ( area > bestArea && rx > 1e-4 && ry > 1e-4 ) {

				bestArea = area;
				best = {
					x: ( minX + maxX ) * 0.5 + offsetX,
					y: ( minY + maxY ) * 0.5 + offsetY,
					radiusX: rx,
					radiusY: ry,
					radius: Math.min( rx, ry )
				};

			}

		}

	}

	return best;

}

/**
 * Builds a single centered, beveled 3D glyph `BufferGeometry` from either a loaded Three.js
 * `Font` (smooth vector Béziers, serif/sans, lowercase) or the zero-asset geometric glyph table.
 * Stores immutable rest-pose `basePositions` and aperture metadata on `geometry.userData`.
 *
 * @private
 * @param {string} char - Single character to extrude.
 * @param {Object} opts - Geometry parameters (`font`, `size`, `depth`, `bevelSize`, `bevelThickness`, `bevelSegments`, `curveSegments`).
 * @return {Object} `{ geometry, advanceWidth, centerX, centerY, width, height, aperture }`.
 */
function _buildSingleGlyph( char, opts ) {

	const font = opts.font || null;
	const size = opts.size;
	const depth = opts.depth;
	const bevelSize = opts.bevelSize;
	const bevelThickness = opts.bevelThickness;
	const bevelSegments = opts.bevelSegments;
	const curveSegments = opts.curveSegments;

	let geometry = null;
	let advanceWidth = size * 0.62;
	let centerX = size * 0.31;
	let centerY = size * 0.50;
	let width = size * 0.62;
	let height = size;
	let aperture = null;

	if ( font && typeof font.generateShapes === 'function' ) {

		const shapes = font.generateShapes( char, size );

		if ( shapes && shapes.length > 0 ) {

			geometry = new ExtrudeGeometry( shapes, {
				depth,
				bevelEnabled: bevelSize > 0 && bevelThickness > 0,
				bevelSize,
				bevelThickness,
				bevelSegments,
				curveSegments,
				steps: opts.steps || 2
			} );

			geometry.computeBoundingBox();
			const bb = geometry.boundingBox;
			width = Math.max( 1e-4, bb.max.x - bb.min.x );
			height = Math.max( 1e-4, bb.max.y - bb.min.y );
			centerX = ( bb.min.x + bb.max.x ) * 0.5;
			centerY = ( bb.min.y + bb.max.y ) * 0.5;

			const offX = - centerX;
			const offY = - centerY;
			const offZ = - depth * 0.5;
			geometry.translate( offX, offY, offZ );
			geometry.computeVertexNormals();
			geometry.computeBoundingBox();
			geometry.computeBoundingSphere();

			aperture = findPortalAperture( shapes, offX, offY );

			const fontData = font.data;
			const glyphRec = fontData && fontData.glyphs
				? ( fontData.glyphs[ char ] || fontData.glyphs[ '?' ] )
				: null;

			if ( glyphRec && typeof glyphRec.ha === 'number' && fontData.resolution ) {

				advanceWidth = glyphRec.ha * ( size / fontData.resolution );

			} else {

				advanceWidth = width + size * 0.08;

			}

		}

	}

	if ( ! geometry ) {

		geometry = buildGlyphGeometry( char, {
			size,
			depth,
			bevelEnabled: bevelSize > 0 && bevelThickness > 0,
			bevelSize,
			bevelThickness,
			bevelSegments,
			curveSegments,
			center: true
		} );

		const m = geometry.userData || {};
		advanceWidth = m.advanceWidth || size * 0.68;
		centerX = m.centerX || advanceWidth * 0.5;
		centerY = m.centerY || size * 0.5;
		width = m.glyphWidth || advanceWidth;
		height = m.glyphHeight || size;

		// Analytical aperture estimates for common zero-asset portal letters
		const upChar = String( char ).toUpperCase();
		if ( upChar === 'O' || upChar === '0' || upChar === 'Q' ) {

			aperture = { x: 0, y: 0, radiusX: width * 0.24, radiusY: height * 0.30, radius: Math.min( width * 0.24, height * 0.30 ) };

		} else if ( upChar === 'A' ) {

			aperture = { x: 0, y: - height * 0.02, radiusX: width * 0.14, radiusY: height * 0.16, radius: Math.min( width * 0.14, height * 0.16 ) };

		} else if ( upChar === 'P' || upChar === 'R' ) {

			aperture = { x: width * 0.03, y: height * 0.20, radiusX: width * 0.18, radiusY: height * 0.14, radius: Math.min( width * 0.18, height * 0.14 ) };

		} else if ( upChar === 'D' ) {

			aperture = { x: width * 0.02, y: 0, radiusX: width * 0.20, radiusY: height * 0.28, radius: Math.min( width * 0.20, height * 0.28 ) };

		}

	}

	// Capture rest-pose positions for pure-time GPU/CPU vertex deformation (melting, modal bend, gravity stretch)
	const posAttr = geometry.attributes.position;
	const basePositions = new Float32Array( posAttr.array.length );
	basePositions.set( posAttr.array );

	geometry.userData = Object.assign( {}, geometry.userData, {
		char,
		basePositions,
		minY: geometry.boundingBox ? geometry.boundingBox.min.y : - height * 0.5,
		maxY: geometry.boundingBox ? geometry.boundingBox.max.y : height * 0.5,
		width,
		height,
		aperture,
		deformedDirty: false
	} );

	return { geometry, advanceWidth, centerX, centerY, width, height, aperture };

}

/**
 * Complex 3D Visual-Metaphor Typography Assembly (`Group` subclass).
 *
 * Each character is a full beveled 3D solid mesh that can independently deform, melt, compress
 * into architecture, orbit along 3D splines, spawn recursive overthinking echoes, hinge into a
 * bridge, morph into another `MetaphorText3D`, or serve as a mathematically aligned camera portal.
 *
 * @augments Group
 */
export class MetaphorText3D extends Group {

	/**
	 * Constructs a 3D visual-metaphor typography assembly.
	 *
	 * @param {string} [text='PANIC!'] - Text string (supports multi-word phrases and optional `\n` lines).
	 * @param {Object} [options={}] - Typography, font, material, and metaphor options.
	 * @param {?Object} [options.font=null] - Loaded Three.js `Font` (`FontLoader`) for smooth Bézier glyphs; omit for zero-asset geometric fallback.
	 * @param {string|Object} [options.materialPreset='OBSIDIAN_NEON'] - Key in {@link METAPHOR_TEXT_MATERIALS} or custom preset overrides.
	 * @param {?Object} [options.material=null] - Optional custom Three.js material (overrides `materialPreset`).
	 * @param {?Object} [options.accentMaterial=null] - Optional secondary material for highlighted words.
	 * @param {Array<string|number>} [options.accentWords=[]] - Word strings or 0-based word indices using `accentMaterial`.
	 * @param {number} [options.size=1.2] - Glyph height in world units.
	 * @param {number} [options.depth=0.34] - Extrusion depth along Z.
	 * @param {number} [options.bevelSize=0.032] - Bevel width in XY.
	 * @param {number} [options.bevelThickness=0.042] - Bevel depth in Z.
	 * @param {number} [options.bevelSegments=3] - Bevel smoothness segments.
	 * @param {number} [options.curveSegments=8] - Spline tessellation segments per Bézier curve.
	 * @param {number} [options.letterSpacing=0.08] - Extra tracking between letters (fraction of `size`).
	 * @param {number} [options.lineHeight=1.28] - Vertical spacing multiplier for multi-line strings.
	 * @param {string} [options.align='center'] - Horizontal line alignment (`'left'`, `'center'`, `'right'`).
	 * @param {string} [options.metaphor='STATIC'] - Active visual metaphor from {@link TYPOGRAPHY_METAPHORS}.
	 * @param {number} [options.startTime=0] - Timeline start timestamp in seconds.
	 * @param {number} [options.stagger=0.045] - Per-letter reveal stagger in seconds.
	 * @param {number} [options.echoCount=0] - Number of recursive 3D echo layers (used by `OVERTHINK_ECHO`).
	 * @param {?Object} [options.curve=null] - Optional Three.js `Curve` (`CatmullRomCurve3`, etc.) for `PATH_FLOW`.
	 * @param {boolean} [options.castShadow=true] - Whether letters cast shadows.
	 * @param {boolean} [options.receiveShadow=true] - Whether letters receive shadows.
	 */
	constructor( text = 'PANIC!', options = {} ) {

		super();

		const opts = options || {};
		this.isMetaphorText3D = true;
		this.type = 'MetaphorText3D';
		this.name = 'Rusty3JS_MetaphorText3D';

		this.font = opts.font || null;
		this.size = Math.max( 0.05, Number( opts.size ) || 1.2 );
		this.depth = Math.max( 0.01, Number( opts.depth ) || 0.34 );
		this.bevelSize = opts.bevelSize !== undefined ? Math.max( 0, Number( opts.bevelSize ) ) : 0.032;
		this.bevelThickness = opts.bevelThickness !== undefined ? Math.max( 0, Number( opts.bevelThickness ) ) : 0.042;
		this.bevelSegments = opts.bevelSegments !== undefined ? Math.max( 1, Math.round( Number( opts.bevelSegments ) ) ) : 3;
		this.curveSegments = opts.curveSegments !== undefined ? Math.max( 2, Math.round( Number( opts.curveSegments ) ) ) : 8;
		this.letterSpacing = opts.letterSpacing !== undefined ? Number( opts.letterSpacing ) : 0.08;
		this.lineHeight = opts.lineHeight !== undefined ? Number( opts.lineHeight ) : 1.28;
		this.align = opts.align === 'left' || opts.align === 'right' ? opts.align : 'center';
		this.metaphor = TYPOGRAPHY_METAPHORS[ String( opts.metaphor || 'STATIC' ).toUpperCase() ] || TYPOGRAPHY_METAPHORS.STATIC;
		this.startTime = opts.startTime !== undefined ? Number( opts.startTime ) : 0;
		this.stagger = opts.stagger !== undefined ? Math.max( 0, Number( opts.stagger ) ) : 0.045;
		this.echoCount = Math.max( 0, Math.min( 6, Math.floor( Number( opts.echoCount ) || 0 ) ) );
		this.curve = opts.curve || null;
		this.castShadow = opts.castShadow !== undefined ? Boolean( opts.castShadow ) : true;
		this.receiveShadow = opts.receiveShadow !== undefined ? Boolean( opts.receiveShadow ) : true;
		this.accentWords = Array.isArray( opts.accentWords ) ? opts.accentWords.slice() : [];

		if ( opts.material ) {

			this._material = opts.material;
			this._ownsMaterial = false;

		} else {

			this._material = createMetaphorMaterial( opts.materialPreset || 'OBSIDIAN_NEON' );
			this._ownsMaterial = true;

		}

		if ( opts.accentMaterial ) {

			this._accentMaterial = opts.accentMaterial;
			this._ownsAccentMaterial = false;

		} else {

			this._accentMaterial = null;
			this._ownsAccentMaterial = false;

		}

		this._baseEmissive = typeof this._material.emissiveIntensity === 'number' ? this._material.emissiveIntensity : 0;
		this._echoMaterial = null;

		/** @type {Array<Object>} */
		this.glyphs = [];
		/** @type {Array<Mesh>} */
		this.glyphMeshes = [];
		/** @type {Array<Group>} */
		this.echoRings = [];
		this._ownedGeometries = [];
		this.text = '';
		this.totalWidth = 0;
		this.totalHeight = 0;

		// Hinge pivot container so `CLIFF_BRIDGE` pivots cleanly around the baseline edge
		this.pivotGroup = new Group();
		this.pivotGroup.name = 'MetaphorTextPivot';
		this.add( this.pivotGroup );

		this.setText( text );

	}

	/**
	 * Checks whether word string `word` at `wordIndex` matches `this.accentWords`.
	 *
	 * @private
	 * @param {string} word - Word string.
	 * @param {number} wordIndex - 0-based word index.
	 * @return {boolean} True if accented.
	 */
	_isWordAccented( word, wordIndex ) {

		if ( ! this._accentMaterial || this.accentWords.length === 0 ) return false;
		const clean = word.replace( /^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '' ).toLowerCase();

		for ( let i = 0; i < this.accentWords.length; i ++ ) {

			const spec = this.accentWords[ i ];
			if ( typeof spec === 'number' && spec === wordIndex ) return true;
			if ( typeof spec === 'string' ) {

				const norm = spec.trim().replace( /^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '' ).toLowerCase();
				if ( norm.length > 0 && ( norm === clean || spec.trim().toLowerCase() === word.toLowerCase() ) ) return true;

			}

		}

		return false;

	}

	/**
	 * Rebuilds all individual 3D beveled letter meshes and optional recursive echo layers.
	 *
	 * @param {string} newText - New text string (supports `\n` multi-line layouts).
	 * @return {this} This assembly for chaining.
	 */
	setText( newText ) {

		this._clearGlyphs();
		const str = newText !== undefined && newText !== null ? String( newText ) : '';
		this.text = str;

		const lines = str.split( '\n' );
		const tracking = this.letterSpacing * this.size;
		const spaceAdv = this.size * 0.36;
		const lineStep = this.size * this.lineHeight;
		const totalLines = lines.length;
		this.totalHeight = Math.max( this.size, ( totalLines - 1 ) * lineStep + this.size );

		let maxLineW = 0;
		let globalCharIdx = 0;
		let globalWordIdx = 0;
		const builtLines = [];

		for ( let lineIdx = 0; lineIdx < totalLines; lineIdx ++ ) {

			const lineStr = lines[ lineIdx ];
			const words = lineStr.split( /(\s+)/ );
			const entries = [];
			let cursorX = 0;

			for ( let w = 0; w < words.length; w ++ ) {

				const chunk = words[ w ];
				if ( ! chunk ) continue;

				if ( /^\s+$/.test( chunk ) ) {

					cursorX += spaceAdv * chunk.length;
					continue;

				}

				const accented = this._isWordAccented( chunk, globalWordIdx );

				for ( let c = 0; c < chunk.length; c ++ ) {

					const ch = chunk.charAt( c );
					const built = _buildSingleGlyph( ch, {
						font: this.font,
						size: this.size,
						depth: this.depth,
						bevelSize: this.bevelSize,
						bevelThickness: this.bevelThickness,
						bevelSegments: this.bevelSegments,
						curveSegments: this.curveSegments,
						steps: 2
					} );

					entries.push( {
						char: ch,
						word: chunk,
						wordIndex: globalWordIdx,
						charIndex: globalCharIdx,
						lineIndex: lineIdx,
						accented,
						cursorX,
						built
					} );

					cursorX += built.advanceWidth + tracking;
					globalCharIdx ++;

				}

				globalWordIdx ++;

			}

			const lineWidth = entries.length > 0 ? Math.max( 0, cursorX - tracking ) : 0;
			if ( lineWidth > maxLineW ) maxLineW = lineWidth;
			builtLines.push( { entries, lineWidth, lineIdx } );

		}

		this.totalWidth = maxLineW;

		for ( let li = 0; li < builtLines.length; li ++ ) {

			const { entries, lineWidth, lineIdx } = builtLines[ li ];
			let alignOffset = 0;
			if ( this.align === 'center' ) alignOffset = - lineWidth * 0.5;
			else if ( this.align === 'right' ) alignOffset = - lineWidth;

			const lineBaseY = ( ( totalLines - 1 ) * 0.5 - lineIdx ) * lineStep;

			for ( let i = 0; i < entries.length; i ++ ) {

				const e = entries[ i ];
				const b = e.built;
				const baseX = e.cursorX + b.centerX + alignOffset;
				const baseY = lineBaseY + b.centerY - this.size * 0.5;
				const baseZ = 0;

				const mat = e.accented && this._accentMaterial ? this._accentMaterial : this._material;
				const mesh = new Mesh( b.geometry, mat );
				mesh.name = `MetaphorGlyph_${ e.charIndex }_${ e.char }`;
				mesh.castShadow = this.castShadow;
				mesh.receiveShadow = this.receiveShadow;
				mesh.position.set( baseX, baseY, baseZ );

				const h0 = _hash01( ( e.charIndex + 1 ) * 71 + e.char.charCodeAt( 0 ) * 17 );
				const h1 = _hash01( ( e.charIndex + 1 ) * 149 + e.char.charCodeAt( 0 ) * 31 );
				const h2 = _hash01( ( e.charIndex + 1 ) * 263 + e.char.charCodeAt( 0 ) * 53 );
				const radNorm = lineWidth > 1e-4 ? ( baseX / ( lineWidth * 0.5 ) ) : ( h0 * 2 - 1 );

				const record = {
					char: e.char,
					word: e.word,
					wordIndex: e.wordIndex,
					charIndex: e.charIndex,
					lineIndex: e.lineIndex,
					mesh,
					geometry: b.geometry,
					baseX,
					baseY,
					baseZ,
					width: b.width,
					height: b.height,
					aperture: b.aperture,
					hash0: h0,
					hash1: h1,
					hash2: h2,
					radNorm
				};

				this._ownedGeometries.push( b.geometry );
				this.glyphs.push( record );
				this.glyphMeshes.push( mesh );
				this.pivotGroup.add( mesh );

			}

		}

		// Build recursive 3D echo clone layers for `OVERTHINK_ECHO`
		if ( this.echoCount > 0 && this.glyphs.length > 0 ) {

			this._echoMaterial = new MeshStandardMaterial( {
				color: 0x38f0ff,
				emissive: new Color( 0xd838ff ),
				emissiveIntensity: 1.45,
				roughness: 0.25,
				metalness: 0.3,
				transparent: true,
				opacity: 0.42,
				depthWrite: false
			} );

			for ( let eIdx = 0; eIdx < this.echoCount; eIdx ++ ) {

				const ring = new Group();
				ring.name = `OverthinkEchoRing_${ eIdx }`;
				ring.visible = false;

				for ( let g = 0; g < this.glyphs.length; g ++ ) {

					const rec = this.glyphs[ g ];
					const clone = new Mesh( rec.geometry, this._echoMaterial );
					clone.position.set( rec.baseX, rec.baseY, rec.baseZ );
					ring.add( clone );

				}

				this.pivotGroup.add( ring );
				this.echoRings.push( ring );

			}

		}

		return this;

	}

	/**
	 * Restores any vertex-deformed glyph geometries back to their clean rest-pose vertices.
	 *
	 * @private
	 */
	_resetVertexDeformation() {

		for ( let i = 0; i < this.glyphs.length; i ++ ) {

			const geo = this.glyphs[ i ].geometry;
			if ( geo.userData && geo.userData.deformedDirty ) {

				const pos = geo.attributes.position;
				pos.array.set( geo.userData.basePositions );
				pos.needsUpdate = true;
				geo.userData.deformedDirty = false;

			}

		}

	}

	/**
	 * Pure-time viscous downward melt/bleed vertex deformer: keeps letter upper strokes crisp
	 * and readable while elongating lower strokes into staggered dripping tendrils.
	 *
	 * @private
	 * @param {number} amount - Melt intensity in `[0, 1.5]`.
	 * @param {number} elapsed - Elapsed time in seconds.
	 * @param {number} kick - Beat kick impulse `[0, 1]`.
	 */
	_applyMeltBleedDeformer( amount, elapsed, kick ) {

		const a = Math.max( 0, amount );

		for ( let i = 0; i < this.glyphs.length; i ++ ) {

			const rec = this.glyphs[ i ];
			const geo = rec.geometry;
			const base = geo.userData.basePositions;
			const posAttr = geo.attributes.position;
			const arr = posAttr.array;
			const minY = geo.userData.minY;
			const spanY = Math.max( 1e-4, geo.userData.maxY - minY );
			const phase = rec.hash0 * TWO_PI;

			for ( let v = 0; v < arr.length; v += 3 ) {

				const bx = base[ v ];
				const by = base[ v + 1 ];
				const bz = base[ v + 2 ];
				const ny = _clamp( ( by - minY ) / spanY, 0, 1 );

				// Only deform bottom 58% of the letter so the top silhouette stays 100% legible!
				const lowerWeight = Math.max( 0, 1 - ny / 0.58 );
				const lw2 = lowerWeight * lowerWeight;

				// Deterministic drip columns spaced cleanly across each letter's width
				const colWave = 0.5 + 0.5 * Math.sin( bx * ( 13.0 / this.size ) + phase + elapsed * 1.4 );
				const secondaryDrip = 0.5 + 0.5 * Math.cos( bx * ( 23.0 / this.size ) - phase * 1.7 + elapsed * 2.2 );
				const dripLen = ( 0.35 + 0.95 * colWave * colWave + 0.40 * secondaryDrip ) * ( 1 + kick * 0.28 );
				const dropY = lw2 * dripLen * a * this.size * 1.15;

				// Subtle necking pinch on elongated droplets for liquid surface tension look
				const pinch = 1 - lw2 * _clamp( a, 0, 1 ) * 0.18 * colWave;
				arr[ v ] = bx * pinch;
				arr[ v + 1 ] = by - dropY;
				arr[ v + 2 ] = bz * ( 1 - lw2 * _clamp( a, 0, 1 ) * 0.14 );

			}

			posAttr.needsUpdate = true;
			geo.userData.deformedDirty = true;

		}

	}

	/**
	 * Finds a glyph record by character (case-insensitive) or numeric index — preferring letters
	 * with a genuine hollow portal aperture (`O`, `o`, `A`, `P`, `D`, `0`).
	 *
	 * @param {string|number} [charOrIndex] - Specific character or 0-based glyph index.
	 * @return {?Object} Matching glyph record, or `null`.
	 */
	findGlyph( charOrIndex ) {

		if ( this.glyphs.length === 0 ) return null;

		if ( typeof charOrIndex === 'number' ) {

			const idx = _clamp( Math.floor( charOrIndex ), 0, this.glyphs.length - 1 );
			return this.glyphs[ idx ];

		}

		if ( typeof charOrIndex === 'string' && charOrIndex.length > 0 ) {

			const target = charOrIndex.charAt( 0 );
			for ( let i = 0; i < this.glyphs.length; i ++ ) {

				if ( this.glyphs[ i ].char === target ) return this.glyphs[ i ];

			}

			const upper = target.toUpperCase();
			for ( let i = 0; i < this.glyphs.length; i ++ ) {

				if ( this.glyphs[ i ].char.toUpperCase() === upper ) return this.glyphs[ i ];

			}

		}

		// Auto-select the glyph with the largest open portal aperture
		let best = null;
		let bestR = 0;
		for ( let i = 0; i < this.glyphs.length; i ++ ) {

			const ap = this.glyphs[ i ].aperture;
			if ( ap && ap.radius > bestR ) {

				bestR = ap.radius;
				best = this.glyphs[ i ];

			}

		}

		return best || this.glyphs[ Math.floor( this.glyphs.length * 0.5 ) ];

	}

	/**
	 * Computes the exact world-space center and clear radius of a letter's hollow opening
	 * (or glyph center if solid) for mathematically aligned "through-the-letter" camera flights.
	 *
	 * @param {string|number} [charOrIndex] - Target portal letter or index.
	 * @param {Vector3} [outCenter] - Optional output vector for the world portal center.
	 * @param {Vector3} [outNormal] - Optional output vector for the letter's front-facing world normal (`+Z`).
	 * @return {{ glyph: Object, center: Vector3, normal: Vector3, radius: number }} World portal coordinates.
	 */
	getPortalWorldTransform( charOrIndex, outCenter = new Vector3(), outNormal = new Vector3() ) {

		this.updateMatrixWorld( true );
		const rec = this.findGlyph( charOrIndex );

		if ( ! rec ) {

			outCenter.setFromMatrixPosition( this.matrixWorld );
			outNormal.set( 0, 0, 1 ).transformDirection( this.matrixWorld ).normalize();
			return { glyph: null, center: outCenter, normal: outNormal, radius: this.size * 0.25 };

		}

		const ap = rec.aperture;
		outCenter.set( ap ? ap.x : 0, ap ? ap.y : 0, 0 );
		outCenter.applyMatrix4( rec.mesh.matrixWorld );
		outNormal.set( 0, 0, 1 ).transformDirection( rec.mesh.matrixWorld ).normalize();

		rec.mesh.getWorldScale( _v4 );
		const scaleAvg = ( Math.abs( _v4.x ) + Math.abs( _v4.y ) ) * 0.5;
		const radius = ( ap ? ap.radius : Math.min( rec.width, rec.height ) * 0.24 ) * scaleAvg;

		return { glyph: rec, center: outCenter, normal: outNormal, radius };

	}

	/**
	 * Pure-time deterministic visual-metaphor evaluator.
	 *
	 * @param {number} timeSeconds - Absolute timeline timestamp in seconds.
	 * @param {?Object} [beatState=null] - BeatGrid sample (`{ beatKick, downbeatKick, dropKick, bassOnset }`).
	 * @param {Object} [params={}] - Per-metaphor dynamic controls (`intensity`, `progress`, `hinge`, `drip`, `singularity`, `pathOffset`, `echoSpread`, `revealWindow`).
	 * @return {this} This assembly for chaining.
	 */
	evaluate( timeSeconds, beatState = null, params = {} ) {

		const t = Number.isFinite( timeSeconds ) ? timeSeconds : 0;
		const elapsed = t - this.startTime;
		const kick = beatState ? ( Number( beatState.beatKick ) || 0 ) : 0;
		const downbeat = beatState ? ( Number( beatState.downbeatKick ) || 0 ) : 0;
		const bass = beatState ? ( Number( beatState.bassOnset ) || 0 ) : 0;

		const metaphor = params.metaphor
			? ( TYPOGRAPHY_METAPHORS[ String( params.metaphor ).toUpperCase() ] || this.metaphor )
			: this.metaphor;
		const intensity = params.intensity !== undefined ? Number( params.intensity ) : 1.0;
		const progress = params.progress !== undefined ? _clamp( Number( params.progress ), 0, 1 ) : _clamp( elapsed / 2.2, 0, 1 );

		this.pivotGroup.position.set( 0, 0, 0 );
		this.pivotGroup.rotation.set( 0, 0, 0 );
		this.pivotGroup.scale.set( 1, 1, 1 );

		for ( let e = 0; e < this.echoRings.length; e ++ ) {

			this.echoRings[ e ].visible = false;

		}

		if ( this._material && typeof this._material.emissiveIntensity === 'number' && this._baseEmissive > 0 ) {

			this._material.emissiveIntensity = this._baseEmissive * ( 1 + kick * 0.45 + downbeat * 0.30 );

		}

		if ( metaphor !== TYPOGRAPHY_METAPHORS.MELT_BLEED ) {

			this._resetVertexDeformation();

		}

		const count = this.glyphs.length;
		if ( count === 0 ) return this;

		// 1. STATIC (full solid scale by default; pass `params.springReveal = true` for staggered spring pop)
		if ( metaphor === TYPOGRAPHY_METAPHORS.STATIC ) {

			const useReveal = Boolean( params.springReveal ) && this.stagger > 0;

			for ( let i = 0; i < count; i ++ ) {

				const g = this.glyphs[ i ];
				const localT = elapsed - i * this.stagger;
				const pop = useReveal ? Math.max( EPS_SCALE, _spring( localT, 15.0, 0.55 ) ) : 1.0;
				g.mesh.visible = ! useReveal || localT > - 0.01;
				g.mesh.position.set( g.baseX, g.baseY, g.baseZ );
				g.mesh.rotation.set( 0, 0, 0 );
				g.mesh.scale.set( pop, pop, pop );

			}

			return this;

		}

		// 2. CAGE_COMPRESS — Letters stretch tall like prison bars & march inward around the subject!
		if ( metaphor === TYPOGRAPHY_METAPHORS.CAGE_COMPRESS ) {

			const squeeze = _easeQuint( progress ) * intensity;
			const barHeight = 1.0 + squeeze * 1.45 + kick * 0.22;
			const trackFactor = 1.0 - squeeze * 0.34 - kick * 0.05;

			for ( let i = 0; i < count; i ++ ) {

				const g = this.glyphs[ i ];
				const localT = elapsed - i * this.stagger;
				const s = Math.max( EPS_SCALE, _spring( Math.max( 0.001, localT + 0.15 ), 14.0, 0.52 ) );
				// Outer letters curve forward in Z like a closing semi-circular cage!
				const cageArcZ = ( g.radNorm * g.radNorm ) * squeeze * this.size * 1.65;
				const cageYaw = - g.radNorm * squeeze * 0.48;

				g.mesh.visible = true;
				g.mesh.position.set(
					g.baseX * trackFactor,
					g.baseY + ( barHeight - 1.0 ) * this.size * 0.12,
					g.baseZ + cageArcZ + kick * 0.12
				);
				g.mesh.rotation.set( 0, cageYaw, 0 );
				g.mesh.scale.set( s * ( 1.0 - squeeze * 0.10 ), s * barHeight, s * ( 1.0 + squeeze * 0.45 ) );

			}

			return this;

		}

		// 3. EXHALE_CALM — Tense cramped trembling smoothly exhales into airy serene water-swell stillness!
		if ( metaphor === TYPOGRAPHY_METAPHORS.EXHALE_CALM ) {

			const exhale = _easeQuint( progress );
			const jitterAmt = ( 1.0 - exhale ) * 0.08 * this.size * intensity;
			const spread = ( 0.84 + exhale * 0.38 ) * ( 1.0 + Math.sin( t * 1.4 ) * 0.025 );

			for ( let i = 0; i < count; i ++ ) {

				const g = this.glyphs[ i ];
				const jx = Math.sin( t * 34.0 + i * 2.1 ) * jitterAmt;
				const jy = Math.cos( t * 29.0 + i * 3.7 ) * jitterAmt;
				const sereneSwell = Math.sin( t * 1.9 - i * 0.42 ) * ( 0.16 * exhale ) * this.size;
				const breathScale = 1.0 + Math.sin( t * 1.5 - i * 0.25 ) * 0.04 * exhale;

				g.mesh.visible = true;
				g.mesh.position.set(
					g.baseX * spread + jx,
					g.baseY + sereneSwell + jy,
					g.baseZ + Math.cos( t * 1.4 - i * 0.35 ) * 0.14 * exhale * this.size
				);
				g.mesh.rotation.set(
					Math.sin( t * 1.3 + i * 0.4 ) * 0.05 * exhale,
					Math.cos( t * 1.1 - i * 0.3 ) * 0.08 * exhale,
					( 1.0 - exhale ) * Math.sin( t * 24.0 + i ) * 0.06
				);
				g.mesh.scale.set( breathScale, breathScale, breathScale );

			}

			return this;

		}

		// 4. MELT_BLEED — Genuine vertex-level viscous melting & dripping down the lower strokes!
		if ( metaphor === TYPOGRAPHY_METAPHORS.MELT_BLEED ) {

			const drip = params.drip !== undefined ? Number( params.drip ) : _easeQuint( progress ) * intensity;
			this._applyMeltBleedDeformer( drip, Math.max( 0, elapsed ), kick );

			for ( let i = 0; i < count; i ++ ) {

				const g = this.glyphs[ i ];
				const sagY = - drip * ( 0.05 + g.hash1 * 0.10 ) * this.size;
				g.mesh.visible = true;
				g.mesh.position.set( g.baseX, g.baseY + sagY, g.baseZ + kick * 0.08 * this.size );
				g.mesh.rotation.set( drip * 0.06, Math.sin( t * 1.2 + i * 0.3 ) * 0.05, ( g.hash0 - 0.5 ) * drip * 0.07 );
				g.mesh.scale.set( 1, 1 + kick * 0.05, 1 );

			}

			return this;

		}

		// 5. OVERTHINK_ECHO — Recursive spinning 3D echo-rings duplicating racing thoughts outward!
		if ( metaphor === TYPOGRAPHY_METAPHORS.OVERTHINK_ECHO ) {

			const echoSpread = params.echoSpread !== undefined ? Number( params.echoSpread ) : 1.0;

			for ( let i = 0; i < count; i ++ ) {

				const g = this.glyphs[ i ];
				const pulse = 1.0 + kick * 0.10 + Math.sin( t * 5.0 - i * 0.55 ) * 0.04;
				g.mesh.visible = true;
				g.mesh.position.set(
					g.baseX,
					g.baseY + Math.sin( t * 4.2 + i * 0.65 ) * 0.14 * this.size,
					g.baseZ + Math.cos( t * 3.6 + i * 0.5 ) * 0.18 * this.size
				);
				g.mesh.rotation.set( 0, Math.sin( t * 2.2 + i * 0.35 ) * 0.14, 0 );
				g.mesh.scale.set( pulse, pulse, pulse );

			}

			for ( let e = 0; e < this.echoRings.length; e ++ ) {

				const ring = this.echoRings[ e ];
				const depthIdx = e + 1;
				const expand = ( 0.25 + 0.75 * _easeQuint( progress ) ) * echoSpread;
				const zOff = - depthIdx * this.size * ( 1.05 + bass * 0.55 ) * expand;
				const sc = 1.0 + depthIdx * ( 0.18 + kick * 0.06 ) * expand;
				const dir = ( e % 2 === 0 ) ? 1 : - 1;

				ring.visible = true;
				ring.position.set(
					Math.sin( t * 2.4 + depthIdx * 1.3 ) * 0.32 * depthIdx * expand,
					Math.cos( t * 2.0 + depthIdx * 1.7 ) * 0.26 * depthIdx * expand,
					zOff
				);
				ring.rotation.set(
					Math.sin( t * 1.5 + depthIdx ) * 0.10,
					Math.cos( t * 1.2 + depthIdx ) * 0.14,
					dir * ( t * ( 0.28 + depthIdx * 0.09 ) + kick * 0.06 ) * expand
				);
				ring.scale.setScalar( sc );

			}

			return this;

		}

		// 6. GRAVITY_SPAGHETTI — Tidal stretching & spiral orbital pull toward a 3D Black Hole singularity!
		if ( metaphor === TYPOGRAPHY_METAPHORS.GRAVITY_SPAGHETTI ) {

			const pull = _easeQuint( progress ) * intensity;
			const sing = params.singularity || _v3.set( 0, 0, - 8 );
			const safeElapsed = Math.max( 0, elapsed );

			for ( let i = 0; i < count; i ++ ) {

				const g = this.glyphs[ i ];
				// Bounded swirl angle so letters visibly curve toward the event horizon while staying 100% left-to-right legible!
				const swirlTilt = - pull * 0.24 + Math.sin( safeElapsed * 2.0 + i * 0.45 ) * 0.04;
				const radFactor = 1.0 - pull * 0.28;
				const sx = g.baseX * radFactor;
				const sy = g.baseY * radFactor + Math.sin( g.radNorm * 1.4 - safeElapsed * 2.4 ) * pull * 0.32 * this.size;

				const px = sx * Math.cos( swirlTilt ) - sy * Math.sin( swirlTilt );
				const py = sx * Math.sin( swirlTilt ) + sy * Math.cos( swirlTilt );
				const pz = g.baseZ + ( sing.z - g.baseZ ) * pull * 0.18 - Math.abs( g.radNorm ) * pull * 0.55 * this.size;

				// Tidal elongation along vertical/radial pull vector!
				const stretch = 1.0 + pull * ( 0.48 + kick * 0.24 );
				const thin = 1.0 / Math.sqrt( stretch );

				g.mesh.visible = true;
				g.mesh.position.set( px, py, pz );
				g.mesh.rotation.set( pull * 0.22 * ( g.hash1 - 0.5 ), - g.radNorm * pull * 0.34, swirlTilt * 0.75 );
				g.mesh.scale.set( thin, stretch, thin );

			}

			return this;

		}

		// 7. CLIFF_BRIDGE — Word smoothly hinges 90° into a solid horizontal 3D physical cliff/bridge!
		if ( metaphor === TYPOGRAPHY_METAPHORS.CLIFF_BRIDGE ) {

			const hinge = params.hinge !== undefined ? _clamp( Number( params.hinge ), 0, 1 ) : _easeQuint( progress );
			const angleX = - hinge * Math.PI * 0.5;
			const slabScaleZ = 1.0 + hinge * 2.2;
			this.pivotGroup.rotation.x = angleX;

			for ( let i = 0; i < count; i ++ ) {

				const g = this.glyphs[ i ];
				const wave = Math.sin( t * 5.0 - i * 0.5 ) * kick * 0.08 * this.size;
				g.mesh.visible = true;
				g.mesh.position.set( g.baseX, g.baseY + wave * ( 1 - hinge * 0.5 ), g.baseZ );
				g.mesh.rotation.set( 0, 0, 0 );
				g.mesh.scale.set( 1.0 + hinge * 0.06, 1.0, slabScaleZ );

			}

			return this;

		}

		// 8. PARABOLIC_VAULT — Sequential parabolic jump arcs with arXiv Modal Squash-and-Stretch!
		if ( metaphor === TYPOGRAPHY_METAPHORS.PARABOLIC_VAULT ) {

			const jumpHeight = ( params.jumpHeight !== undefined ? Number( params.jumpHeight ) : 2.2 ) * this.size * intensity;

			for ( let i = 0; i < count; i ++ ) {

				const g = this.glyphs[ i ];
				const localT = elapsed - i * this.stagger;
				const u = _clamp( localT / 0.85, 0, 1 );
				// Parabolic trajectory 4*u*(1-u) peaks at u=0.5
				const arc = 4.0 * u * ( 1.0 - u );
				const velY = 4.0 * ( 1.0 - 2.0 * u );

				// Volume-preserving Modal Squash (on launch/landing) & Stretch (at launch velocity)
				const stretchY = 1.0 + Math.abs( velY ) * 0.08 * ( u > 0 && u < 1 ? 1 : 0 ) - ( u > 0.92 ? ( 1 - u ) * 2.0 : 0 ) + kick * 0.14;
				const safeSy = Math.max( 0.65, stretchY );
				const safeSx = 1.0 / Math.sqrt( safeSy );

				g.mesh.visible = localT > - 0.05;
				g.mesh.position.set(
					g.baseX,
					g.baseY + arc * jumpHeight,
					g.baseZ + arc * this.size * 0.75
				);
				g.mesh.rotation.set( - velY * 0.10, 0, - velY * 0.05 * g.radNorm );
				g.mesh.scale.set( safeSx, safeSy, 1.0 );

			}

			return this;

		}

		// 9. PATH_FLOW — Smoothly lays out & glides every letter along any 3D Curve with exact tangent framing!
		if ( metaphor === TYPOGRAPHY_METAPHORS.PATH_FLOW ) {

			const curve = params.curve || this.curve;
			const pathOffset = params.pathOffset !== undefined ? Number( params.pathOffset ) : 0.0;
			const span = params.pathSpan !== undefined ? Number( params.pathSpan ) : 0.78;

			if ( curve && typeof curve.getPointAt === 'function' ) {

				for ( let i = 0; i < count; i ++ ) {

					const g = this.glyphs[ i ];
					const frac = count > 1 ? i / ( count - 1 ) : 0.5;
					const u = _clamp( pathOffset + ( frac - 0.5 ) * span + 0.5, 0.002, 0.998 );

					curve.getPointAt( u, _v1 );
					curve.getTangentAt( u, _tangent ).normalize();
					_binormal.crossVectors( _up, _tangent );
					if ( _binormal.lengthSq() < 1e-5 ) _binormal.set( 1, 0, 0 );
					else _binormal.normalize();
					_normal.crossVectors( _tangent, _binormal ).normalize();

					// Build clean orthonormal frame facing outward (`_binormal` = +Z front face, `_tangent` = +X reading direction)
					_mat4.makeBasis( _tangent, _normal, _binormal );
					_quat.setFromRotationMatrix( _mat4 );

					const pulse = 1.0 + kick * 0.10;
					g.mesh.visible = true;
					g.mesh.position.copy( _v1 );
					g.mesh.position.y += Math.sin( t * 3.0 - i * 0.45 ) * 0.08 * this.size;
					g.mesh.quaternion.copy( _quat );
					g.mesh.scale.set( pulse, pulse, pulse );

				}

				return this;

			}

		}

		// 10. FLOATING_LANTERNS — Letters detach serenely and ascend like warm sky lanterns!
		const lift = _easeQuint( progress ) * intensity;

		for ( let i = 0; i < count; i ++ ) {

			const g = this.glyphs[ i ];
			const riseY = lift * ( 0.8 + g.hash1 * 1.9 ) * this.size;
			const swayX = Math.sin( t * 1.2 + g.hash0 * TWO_PI ) * 0.24 * lift * this.size;
			const swayZ = Math.cos( t * 0.9 + g.hash2 * TWO_PI ) * 0.28 * lift * this.size;

			g.mesh.visible = true;
			g.mesh.position.set( g.baseX + swayX, g.baseY + riseY, g.baseZ + swayZ );
			g.mesh.rotation.set(
				Math.sin( t * 0.8 + i ) * 0.08 * lift,
				Math.cos( t * 0.7 + i ) * 0.16 * lift,
				Math.sin( t * 0.6 + i * 1.3 ) * 0.07 * lift
			);
			g.mesh.scale.setScalar( 1.0 + Math.sin( t * 2.0 + i ) * 0.03 );

		}

		return this;

	}

	/**
	 * Disposes owned glyph geometries and clears children.
	 *
	 * @private
	 */
	_clearGlyphs() {

		for ( let i = 0; i < this.glyphMeshes.length; i ++ ) {

			this.pivotGroup.remove( this.glyphMeshes[ i ] );

		}

		for ( let i = 0; i < this.echoRings.length; i ++ ) {

			this.pivotGroup.remove( this.echoRings[ i ] );

		}

		for ( let i = 0; i < this._ownedGeometries.length; i ++ ) {

			this._ownedGeometries[ i ].dispose();

		}

		if ( this._echoMaterial ) {

			this._echoMaterial.dispose();
			this._echoMaterial = null;

		}

		this.glyphs.length = 0;
		this.glyphMeshes.length = 0;
		this.echoRings.length = 0;
		this._ownedGeometries.length = 0;

	}

	/**
	 * Disposes all owned geometries and materials.
	 */
	dispose() {

		this._clearGlyphs();

		if ( this._ownsMaterial && this._material && typeof this._material.dispose === 'function' ) {

			this._material.dispose();

		}

		if ( this._ownsAccentMaterial && this._accentMaterial && typeof this._accentMaterial.dispose === 'function' ) {

			this._accentMaterial.dispose();

		}

	}

}

/**
 * Pure-time Typography-Driven Camera & Scene Transition Choreographer.
 *
 * Makes the entire film flow organically *with* and *through* 3D typography:
 * - Through-the-letter aperture portals (`computeThroughLetterPortal`)
 * - Architectural letter-stem match-cut wipes (`computeStemWipe`)
 * - Curved 3D Bézier word-to-word letter swarm morphs (`computeWordMorph`)
 * - Real 3D water/mirror upside-down geometry reflection sync (`syncMirrorReflection`)
 * - Typography-anchored smooth camera rail (`sampleCameraRail`)
 */
export class TypographyFlowRig {

	/**
	 * Computes a smooth quintic camera flight straight through the hollow counter of a portal
	 * letter (`O`, `o`, `A`, `P`, `D`, etc.) so the letter's 3D walls naturally frame the lens
	 * and unveil the next world on the far side.
	 *
	 * @param {MetaphorText3D} textRig - Source 3D metaphor text assembly.
	 * @param {string|number} charOrIndex - Portal letter (`'O'`, `'o'`, `'A'`, etc.) or index.
	 * @param {number} progress - Transition progress in `[0, 1]`.
	 * @param {Vector3} outCamPos - Output camera world position.
	 * @param {Vector3} outCamTarget - Output camera world lookAt target.
	 * @param {Object} [options={}] - `{ startDistance = 7.5, endDistance = -4.2, lateralArc = 0.0 }`.
	 * @return {{ portalProgress: number, isInsidePortal: boolean, sceneBlend: number, portalCenter: Vector3, apertureRadius: number }} Portal telemetry.
	 */
	static computeThroughLetterPortal( textRig, charOrIndex, progress, outCamPos, outCamTarget, options = {} ) {

		const p = _clamp( Number( progress ) || 0, 0, 1 );
		const eased = _easeQuint( p );
		const startDist = options.startDistance !== undefined ? Number( options.startDistance ) : 7.5;
		const endDist = options.endDistance !== undefined ? Number( options.endDistance ) : - 4.2;
		const lateralArc = options.lateralArc !== undefined ? Number( options.lateralArc ) : 0.0;

		const portal = textRig.getPortalWorldTransform( charOrIndex, _v1, _v2 );
		const dist = startDist + ( endDist - startDist ) * eased;

		// Subtle lateral S-curve that converges strictly to 0 right as the camera passes through the letter hole!
		const converge = Math.sin( p * Math.PI ) * ( 1 - Math.exp( - Math.pow( ( p - 0.62 ) * 5.0, 2 ) ) );
		outCamPos.copy( portal.center ).addScaledVector( portal.normal, dist );
		outCamPos.x += lateralArc * converge;

		outCamTarget.copy( portal.center ).addScaledVector( portal.normal, dist - 8.0 );

		// Scene cut window right inside the letter's extruded depth tunnel
		const sceneBlend = _clamp( ( p - 0.50 ) / 0.24, 0, 1 );
		const isInsidePortal = Math.abs( dist ) < Math.max( 0.85, textRig.depth * 1.4 );

		return {
			portalProgress: eased,
			isInsidePortal,
			sceneBlend,
			portalCenter: portal.center.clone(),
			apertureRadius: portal.radius
		};

	}

	/**
	 * Sweeps a giant gleaming 3D vertical letter stem (`I`, `L`, `T`, etc.) cleanly across the
	 * camera lens to execute a Saul-Bass / Apple-style architectural match-cut wipe transition.
	 *
	 * @param {Object} wipeObject - 3D mesh or `MetaphorText3D` used as the foreground wiper.
	 * @param {number} progress - Wipe progress in `[0, 1]`.
	 * @param {Object} camera - Active Three.js camera.
	 * @param {Object} [options={}] - `{ distance = 2.6, spanX = 5.4, direction = 1, tiltZ = 0.06 }`.
	 * @return {{ wipeProgress: number, cutCrossed: boolean, coverage: number }} Wipe state (`cutCrossed` flips cleanly at `progress >= 0.5`).
	 */
	static computeStemWipe( wipeObject, progress, camera, options = {} ) {

		const p = _clamp( Number( progress ) || 0, 0, 1 );
		const eased = _easeQuint( p );
		const distance = options.distance !== undefined ? Number( options.distance ) : 2.6;
		const spanX = options.spanX !== undefined ? Number( options.spanX ) : 5.4;
		const dir = options.direction !== undefined ? Math.sign( Number( options.direction ) || 1 ) : 1;
		const tiltZ = options.tiltZ !== undefined ? Number( options.tiltZ ) : 0.06;

		if ( wipeObject && camera ) {

			camera.updateMatrixWorld( true );
			const localX = ( eased * 2.0 - 1.0 ) * spanX * dir;
			_v1.set( localX, 0, - distance ).applyMatrix4( camera.matrixWorld );
			wipeObject.position.copy( _v1 );
			wipeObject.quaternion.copy( camera.quaternion );
			wipeObject.rotateZ( tiltZ );

		}

		// Peak screen coverage right at p = 0.50
		const coverage = Math.exp( - Math.pow( ( p - 0.5 ) * 7.5, 2 ) );
		return {
			wipeProgress: eased,
			cutCrossed: p >= 0.5,
			coverage
		};

	}

	/**
	 * Pure-time 3D Bézier swarm morph that detaches every 3D letter of `sourceRig`, arcs it
	 * through space along swirling curved paths, and snaps it cleanly into the exact 3D glyph
	 * positions of `targetRig`!
	 *
	 * @param {MetaphorText3D} sourceRig - Outgoing 3D word assembly.
	 * @param {MetaphorText3D} targetRig - Incoming 3D word assembly.
	 * @param {number} progress - Morph progress in `[0, 1]`.
	 * @param {Object} [options={}] - `{ arcHeight = 2.8, swirlDepth = 2.4, spinTurns = 1.0 }`.
	 */
	static computeWordMorph( sourceRig, targetRig, progress, options = {} ) {

		if ( ! sourceRig || ! targetRig ) return;

		const p = _clamp( Number( progress ) || 0, 0, 1 );
		const arcHeight = options.arcHeight !== undefined ? Number( options.arcHeight ) : 2.8;
		const swirlDepth = options.swirlDepth !== undefined ? Number( options.swirlDepth ) : 2.4;
		const spinTurns = options.spinTurns !== undefined ? Number( options.spinTurns ) : 1.0;

		const srcG = sourceRig.glyphs;
		const dstG = targetRig.glyphs;
		const sLen = srcG.length;
		const dLen = dstG.length;
		if ( sLen === 0 || dLen === 0 ) return;

		// Phase 1 (0 -> 0.55): source letters launch outward toward matched target anchors & shrink at midpoint
		// Phase 2 (0.45 -> 1.0): target letters emerge seamlessly from those exact curved trajectories & snap home!
		for ( let i = 0; i < sLen; i ++ ) {

			const sg = srcG[ i ];
			const matchIdx = Math.min( dLen - 1, Math.floor( ( i / Math.max( 1, sLen - 1 ) ) * Math.max( 0, dLen - 1 ) ) );
			const dg = dstG[ matchIdx ];

			const u = _easeQuint( _clamp( p / 0.62, 0, 1 ) );
			const arc = Math.sin( u * Math.PI );
			const side = ( i % 2 === 0 ? 1 : - 1 );

			const px = sg.baseX + ( dg.baseX - sg.baseX ) * u + side * arc * 0.85;
			const py = sg.baseY + ( dg.baseY - sg.baseY ) * u + arc * arcHeight * ( 0.65 + sg.hash1 * 0.5 );
			const pz = sg.baseZ + ( dg.baseZ - sg.baseZ ) * u + side * arc * swirlDepth;

			const sc = Math.max( EPS_SCALE, 1.0 - _easeQuint( _clamp( ( p - 0.36 ) / 0.24, 0, 1 ) ) );
			sg.mesh.visible = p < 0.60;
			sg.mesh.position.set( px, py, pz );
			sg.mesh.rotation.set( u * Math.PI * spinTurns, u * TWO_PI * spinTurns * side, u * Math.PI * 0.5 );
			sg.mesh.scale.setScalar( sc );

		}

		for ( let j = 0; j < dLen; j ++ ) {

			const dg = dstG[ j ];
			const matchIdx = Math.min( sLen - 1, Math.floor( ( j / Math.max( 1, dLen - 1 ) ) * Math.max( 0, sLen - 1 ) ) );
			const sg = srcG[ matchIdx ];

			const u = _easeQuint( _clamp( ( p - 0.36 ) / 0.64, 0, 1 ) );
			const inv = 1.0 - u;
			const arc = Math.sin( inv * Math.PI );
			const side = ( j % 2 === 0 ? 1 : - 1 );

			const px = dg.baseX + ( sg.baseX - dg.baseX ) * inv + side * arc * 0.85;
			const py = dg.baseY + ( sg.baseY - dg.baseY ) * inv + arc * arcHeight * ( 0.65 + dg.hash1 * 0.5 );
			const pz = dg.baseZ + ( sg.baseZ - dg.baseZ ) * inv + side * arc * swirlDepth;

			const sc = Math.max( EPS_SCALE, _easeQuint( _clamp( ( p - 0.38 ) / 0.22, 0, 1 ) ) );
			dg.mesh.visible = p > 0.38;
			dg.mesh.position.set( px, py, pz );
			dg.mesh.rotation.set( inv * Math.PI * spinTurns, - inv * TWO_PI * spinTurns * side, inv * Math.PI * 0.5 );
			dg.mesh.scale.setScalar( sc );

		}

	}

	/**
	 * Synchronizes a real 3D mirrored reflection twin of `sourceRig` across horizontal plane `waterY`
	 * so solid 3D sculptural words reflect physically in mirror oceans and rain-slick streets.
	 *
	 * @param {MetaphorText3D} sourceRig - Upright 3D word assembly.
	 * @param {MetaphorText3D} mirrorRig - Reflection twin built with identical text & translucent water material.
	 * @param {number} [waterY=0] - World Y elevation of the mirror water surface.
	 * @param {number} [timeSeconds=0] - Time for subtle watery ripple shimmer.
	 */
	static syncMirrorReflection( sourceRig, mirrorRig, waterY = 0, timeSeconds = 0 ) {

		if ( ! sourceRig || ! mirrorRig ) return;

		mirrorRig.position.set(
			sourceRig.position.x,
			2.0 * waterY - sourceRig.position.y,
			sourceRig.position.z
		);
		mirrorRig.rotation.set(
			- sourceRig.rotation.x,
			sourceRig.rotation.y,
			- sourceRig.rotation.z
		);
		mirrorRig.scale.set(
			sourceRig.scale.x,
			- Math.abs( sourceRig.scale.y ) * 0.88,
			sourceRig.scale.z
		);
		mirrorRig.pivotGroup.rotation.set(
			- sourceRig.pivotGroup.rotation.x,
			sourceRig.pivotGroup.rotation.y,
			- sourceRig.pivotGroup.rotation.z
		);

		const count = Math.min( sourceRig.glyphs.length, mirrorRig.glyphs.length );
		for ( let i = 0; i < count; i ++ ) {

			const sg = sourceRig.glyphs[ i ].mesh;
			const mg = mirrorRig.glyphs[ i ].mesh;
			mg.visible = sg.visible;
			const shimmerX = Math.sin( timeSeconds * 4.5 + i * 1.1 ) * 0.04;
			mg.position.set( sg.position.x + shimmerX, sg.position.y, sg.position.z );
			mg.rotation.copy( sg.rotation );
			mg.scale.copy( sg.scale );

		}

	}

	/**
	 * Samples a smooth continuous Catmull-Rom camera rail anchored directly to typography
	 * waypoints (`[{ pos: Vector3, target: Vector3 }]`), so the camera flows seamlessly from
	 * word to word across a multi-word spatial story.
	 *
	 * @param {Array<{ pos: Vector3, target: Vector3 }>} waypoints - Ordered typography camera waypoints.
	 * @param {number} progress - Normalized rail progress in `[0, 1]`.
	 * @param {Vector3} outPos - Output world camera position.
	 * @param {Vector3} outTarget - Output world camera target.
	 */
	static sampleCameraRail( waypoints, progress, outPos, outTarget ) {

		if ( ! Array.isArray( waypoints ) || waypoints.length === 0 ) return;

		if ( waypoints.length === 1 ) {

			outPos.copy( waypoints[ 0 ].pos );
			outTarget.copy( waypoints[ 0 ].target );
			return;

		}

		const posPts = [];
		const tgtPts = [];
		for ( let i = 0; i < waypoints.length; i ++ ) {

			posPts.push( waypoints[ i ].pos );
			tgtPts.push( waypoints[ i ].target );

		}

		const posCurve = new CatmullRomCurve3( posPts, false, 'centripetal', 0.5 );
		const tgtCurve = new CatmullRomCurve3( tgtPts, false, 'centripetal', 0.5 );
		const u = _clamp( Number( progress ) || 0, 0, 1 );

		posCurve.getPointAt( u, outPos );
		tgtCurve.getPointAt( u, outTarget );

	}

}
