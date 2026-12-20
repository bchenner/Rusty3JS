/**
 * Full 3D World Camera-Fly-Through Typography Stage for Rusty3JS v0.7.0.
 *
 * Implements the iconic "Full 3D World / Camera Fly-Through" lyric video format (Cinema 4D /
 * Blender / After Effects Element 3D) natively inside Rusty3JS:
 * - **4 Procedural 3D Cinema Worlds (`WORLD_3D_THEMES`):**
 *   `NEON_TUNNEL`, `CELESTIAL_ATLAS`, `ARCHITECTURAL_HALL`, `CYBER_RAIN_ROOFTOP`.
 * - **Physical 3D Extruded Lyric Sculptures along a 3D Spline:**
 *   Each lyric cue becomes an illuminated 3D multi-layer extruded sculpture stationed along a
 *   sweeping `CatmullRomCurve3` world path, complete with glossy floor reflections and live
 *   dynamic 3D `PointLight` emitters that physically cast colored light onto surrounding arches,
 *   columns, and towers as the camera glides through!
 * - **Pure-Time Deterministic Camera Flight (`evaluate( timeSeconds, beatState )`):**
 *   Zero accumulated state — random frame seeks and offline MRQ motion blur remain 100%
 *   reproducible and silky smooth.
 *
 * 100% WebGL + WebGPU safe (imports strictly from `'three'` and `'../mograph/LyricVideoDirector.js'`).
 *
 * @module LyricWorld3DStage
 */

import {
	AmbientLight,
	BoxGeometry,
	BufferAttribute,
	BufferGeometry,
	CanvasTexture,
	CatmullRomCurve3,
	Color,
	CylinderGeometry,
	DataTexture,
	DirectionalLight,
	DoubleSide,
	FogExp2,
	Group,
	LinearFilter,
	Mesh,
	MeshBasicMaterial,
	MeshStandardMaterial,
	OctahedronGeometry,
	PerspectiveCamera,
	PlaneGeometry,
	PointLight,
	Points,
	PointsMaterial,
	RGBAFormat,
	Scene,
	SRGBColorSpace,
	TorusGeometry,
	UnsignedByteType,
	Vector3
} from 'three';

import { parseLyrics } from '../mograph/LyricVideoDirector.js';

/**
 * Frozen catalog of 4 procedural 3D cinema worlds for camera-fly-through lyric videos.
 *
 * @constant
 * @type {Readonly<Object<string, Object>>}
 */
export const WORLD_3D_THEMES = Object.freeze( {
	NEON_TUNNEL: Object.freeze( {
		id: 'NEON_TUNNEL',
		label: 'Electric Neon Arch Tunnel (Synthwave / EDM)',
		bgColor: '#03050d',
		fogColor: '#050816',
		fogDensity: 0.028,
		primaryHex: '#00e5ff',
		secondaryHex: '#ff2e88',
		textHex: '#f8fdff',
		floorHex: '#060914',
		ambientIntensity: 0.45,
		archCount: 28,
		stationSpacing: 22.0,
		hasReflectiveFloor: true
	} ),
	CELESTIAL_ATLAS: Object.freeze( {
		id: 'CELESTIAL_ATLAS',
		label: 'Celestial Starfield & Orbital Rings (Pop / Cinematic)',
		bgColor: '#040510',
		fogColor: '#080b20',
		fogDensity: 0.014,
		primaryHex: '#ffd166',
		secondaryHex: '#64dfdf',
		textHex: '#fffdf7',
		floorHex: '#070a18',
		ambientIntensity: 0.65,
		archCount: 18,
		stationSpacing: 18.0,
		hasReflectiveFloor: false
	} ),
	ARCHITECTURAL_HALL: Object.freeze( {
		id: 'ARCHITECTURAL_HALL',
		label: 'Brutalist Golden Cathedral Hall (Hip-Hop / Epic)',
		bgColor: '#0b0806',
		fogColor: '#16100b',
		fogDensity: 0.022,
		primaryHex: '#ff9f1c',
		secondaryHex: '#ff4d2e',
		textHex: '#fff9ef',
		floorHex: '#100c0a',
		ambientIntensity: 0.60,
		archCount: 26,
		stationSpacing: 16.5,
		hasReflectiveFloor: true
	} ),
	CYBER_RAIN_ROOFTOP: Object.freeze( {
		id: 'CYBER_RAIN_ROOFTOP',
		label: 'Cyberpunk Rain Skyline Canyon (Hyperpop / AMV)',
		bgColor: '#060512',
		fogColor: '#100922',
		fogDensity: 0.020,
		primaryHex: '#ff2a85',
		secondaryHex: '#00f5d4',
		textHex: '#ffffff',
		floorHex: '#0b0a18',
		ambientIntensity: 0.52,
		archCount: 30,
		stationSpacing: 16.0,
		hasReflectiveFloor: true
	} )
} );

function _clamp( v, lo, hi ) {

	return v < lo ? lo : ( v > hi ? hi : v );

}

function _smoothstep( edge0, edge1, x ) {

	const t = _clamp( ( x - edge0 ) / Math.max( 1e-6, edge1 - edge0 ), 0, 1 );
	return t * t * ( 3 - 2 * t );

}

function _hash1( n ) {

	const s = Math.sin( n * 127.1 + 311.7 ) * 43758.5453123;
	return s - Math.floor( s );

}

/**
 * Renders one lyric cue onto a crisp transparent high-DPI canvas texture for 3D sculptural display.
 *
 * @param {Object} cue - Parsed lyric cue `{ text, words }`.
 * @param {Object} theme - Theme config from {@link WORLD_3D_THEMES}.
 * @param {number} activeWordIdx - Currently highlighted word index (`-1` when inactive).
 * @param {number} kick - Beat kick envelope `[0, 1]`.
 * @param {?HTMLCanvasElement} canvas - Existing canvas to reuse.
 * @param {?CanvasRenderingContext2D} ctx - Existing 2D context.
 * @param {number} canvasW - Canvas width in px.
 * @param {number} canvasH - Canvas height in px.
 */
function _paintCueCanvas( cue, theme, activeWordIdx, kick, canvas, ctx, canvasW, canvasH ) {

	if ( ! ctx || ! canvas ) return;

	ctx.clearRect( 0, 0, canvasW, canvasH );

	const words = ( cue && Array.isArray( cue.words ) && cue.words.length > 0 )
		? cue.words
		: [ { word: ( cue && cue.text ) || '', emphasis: false } ];

	const uppercase = theme.id !== 'CELESTIAL_ATLAS';
	const fontFamily = theme.id === 'CELESTIAL_ATLAS'
		? 'Georgia, "Playfair Display", serif'
		: 'Impact, "Arial Black", "Montserrat", sans-serif';

	// Split long cues cleanly onto at most 2 balanced sculptural lines
	let lines = [ words ];

	if ( words.length >= 4 ) {

		const mid = Math.ceil( words.length / 2 );
		lines = [ words.slice( 0, mid ), words.slice( mid ) ];

	}

	const basePx = Math.round( canvasH * ( lines.length === 1 ? 0.34 : 0.25 ) );
	const lineStep = basePx * 1.18;
	ctx.textBaseline = 'middle';
	ctx.textAlign = 'left';

	let globalWordOffset = 0;

	for ( let li = 0; li < lines.length; li ++ ) {

		const row = lines[ li ];
		const cy = canvasH * 0.5 + ( li - ( lines.length - 1 ) * 0.5 ) * lineStep;
		ctx.font = `900 ${ basePx }px ${ fontFamily }`;
		const spaceW = ctx.measureText( ' ' ).width * 1.15;

		const measured = row.map( ( w, idx ) => {

			const txt = uppercase ? String( w.word || '' ).toUpperCase() : String( w.word || '' );
			const isEmph = Boolean( w.emphasis );
			const isActive = ( globalWordOffset + idx ) === activeWordIdx;
			const scaleBoost = isEmph ? 1.14 : ( isActive ? 1.06 + kick * 0.08 : 1.0 );
			const width = ctx.measureText( txt ).width * scaleBoost;
			return { txt, width, isEmph, isActive, scaleBoost };

		} );

		const totalW = measured.reduce( ( s, m ) => s + m.width, 0 ) + Math.max( 0, measured.length - 1 ) * spaceW;
		const fit = Math.min( 1.0, ( canvasW * 0.88 ) / Math.max( 1, totalW ) );

		ctx.save();
		ctx.translate( canvasW * 0.5, cy );
		ctx.scale( fit, fit );

		let rx = - totalW * 0.5;

		for ( let wi = 0; wi < measured.length; wi ++ ) {

			const m = measured[ wi ];
			const wx = rx + m.width * 0.5;

			ctx.save();
			ctx.translate( wx, 0 );
			ctx.scale( m.scaleBoost, m.scaleBoost );
			ctx.textAlign = 'center';

			// Outer luminous neon halo + crisp dark sculptural outline
			ctx.shadowColor = ( m.isEmph || m.isActive ) ? theme.secondaryHex : theme.primaryHex;
			ctx.shadowBlur = 26 + kick * 24;
			ctx.lineWidth = Math.max( 4, basePx * 0.055 );
			ctx.lineJoin = 'round';
			ctx.strokeStyle = ( m.isEmph || m.isActive ) ? theme.secondaryHex : theme.primaryHex;
			ctx.strokeText( m.txt, 0, 0 );

			// Crisp bright sculptural core face
			ctx.shadowBlur = 8;
			ctx.fillStyle = m.isEmph ? theme.secondaryHex : ( m.isActive ? '#ffffff' : theme.textHex );
			ctx.fillText( m.txt, 0, 0 );
			ctx.restore();

			rx += m.width + spaceW;

		}

		ctx.restore();
		globalWordOffset += row.length;

	}

	// Subtle glowing accent bar anchoring each 3D lyric monument
	const barW = canvasW * ( 0.26 + kick * 0.14 );
	const barY = canvasH * ( lines.length === 1 ? 0.78 : 0.88 );
	ctx.save();
	ctx.shadowColor = theme.primaryHex;
	ctx.shadowBlur = 18;
	ctx.fillStyle = theme.primaryHex;
	ctx.fillRect( ( canvasW - barW ) * 0.5, barY, barW, Math.max( 4, canvasH * 0.014 ) );
	ctx.restore();

}

/**
 * Full 3D World Camera-Fly-Through Typography Stage (`Group` subclass).
 *
 * Manages its own self-contained Three.js `Scene` and `PerspectiveCamera` so it drops
 * straight into `MusicVideoComposer` (format `'WORLD_3D_FLYTHROUGH'`) or any standalone
 * WebGPU/WebGL render pipeline.
 *
 * @augments Group
 */
export class LyricWorld3DStage extends Group {

	/**
	 * Constructs a 3D camera-fly-through lyric world.
	 *
	 * @param {Object} [options={}] - World stage options.
	 * @param {string} [options.theme='NEON_TUNNEL'] - Key in {@link WORLD_3D_THEMES}.
	 * @param {any} [options.lyrics=''] - Lyrics input (LRC, SRT, VTT, Whisper JSON, or cue array).
	 * @param {?Object} [options.beatGrid=null] - Analyzed song `BeatGrid`.
	 * @param {number} [options.aspect=16/9] - Output aspect ratio.
	 * @param {number} [options.duration=10.0] - Total song duration in seconds.
	 * @param {?Object} [options.palette=null] - Optional scene palette override (`{ primaryAccentHex, secondaryAccentHex }`).
	 */
	constructor( options = {} ) {

		super();
		this.isLyricWorld3DStage = true;
		this.name = 'Rusty3JS_LyricWorld3DStage';

		const opts = options || {};
		const themeKey = String( opts.theme || 'NEON_TUNNEL' ).trim().toUpperCase();
		const baseTheme = WORLD_3D_THEMES[ themeKey ] || WORLD_3D_THEMES.NEON_TUNNEL;

		this.themeName = baseTheme.id;
		this.theme = Object.assign( {}, baseTheme );

		if ( opts.palette && typeof opts.palette === 'object' ) {

			if ( opts.palette.primaryAccentHex ) this.theme.primaryHex = opts.palette.primaryAccentHex;
			if ( opts.palette.secondaryAccentHex ) this.theme.secondaryHex = opts.palette.secondaryAccentHex;

		}

		this.beatGrid = opts.beatGrid || null;
		this.duration = Math.max( 1.0, Number( opts.duration ) || ( this.beatGrid ? this.beatGrid.duration : 10.0 ) );
		this.aspect = Math.max( 0.25, Number( opts.aspect ) || ( 16 / 9 ) );
		this.cues = parseLyrics( opts.lyrics || '', { beatGrid: this.beatGrid } );

		// Fallback hero cues if user runs an instrumental flythrough
		if ( this.cues.length === 0 ) {

			this.cues = [
				{ id: 'w0', text: 'RUSTY 3JS', start: 0, end: this.duration * 0.5, words: [ { word: 'RUSTY', start: 0, end: this.duration * 0.25, emphasis: false }, { word: '3JS', start: this.duration * 0.25, end: this.duration * 0.5, emphasis: true } ] },
				{ id: 'w1', text: '3D WORLD', start: this.duration * 0.5, end: this.duration, words: [ { word: '3D', start: this.duration * 0.5, end: this.duration * 0.75, emphasis: true }, { word: 'WORLD', start: this.duration * 0.75, end: this.duration, emphasis: false } ] }
			];

		}

		this.scene = new Scene();
		this.scene.background = new Color( this.theme.bgColor );
		this.scene.fog = new FogExp2( this.theme.fogColor, this.theme.fogDensity );
		this.scene.add( this );

		this.camera = new PerspectiveCamera( 52, this.aspect, 0.1, 220 );
		this.camera.position.set( 0, 1.8, 12 );

		this._ownedGeos = [];
		this._ownedMats = [];
		this._ownedTex = [];
		this._envProps = [];
		this._stations = [];
		this._particles = null;
		this._primaryLight = null;
		this._secondaryLight = null;
		this._spline = null;

		this._tmpCamPos = new Vector3();
		this._tmpLookAt = new Vector3();
		this._tmpUp = new Vector3( 0, 1, 0 );

		this._buildLighting();
		this._buildStationsAndPath();
		this._buildWorldEnvironment();

	}

	_trackGeo( g ) {

		this._ownedGeos.push( g );
		return g;

	}

	_trackMat( m ) {

		this._ownedMats.push( m );
		return m;

	}

	_trackTex( t ) {

		this._ownedTex.push( t );
		return t;

	}

	_buildLighting() {

		const amb = new AmbientLight( 0xffffff, this.theme.ambientIntensity );
		this.add( amb );

		const rim = new DirectionalLight( new Color( this.theme.secondaryHex ), 1.4 );
		rim.position.set( 8, 14, 10 );
		this.add( rim );

		// Dynamic hero lights that fly with the active & upcoming lyric sculptures!
		this._primaryLight = new PointLight( new Color( this.theme.primaryHex ), 42.0, 44.0, 1.4 );
		this._secondaryLight = new PointLight( new Color( this.theme.secondaryHex ), 32.0, 40.0, 1.4 );
		this.add( this._primaryLight );
		this.add( this._secondaryLight );

	}

	_buildStationsAndPath() {

		const spacing = this.theme.stationSpacing || 16.0;
		const planeW = this.aspect < 0.9 ? 7.2 : 11.4;
		const planeH = planeW * 0.42;
		const extrudeGeo = this._trackGeo( new PlaneGeometry( planeW, planeH ) );
		const reflGeo = this._trackGeo( new PlaneGeometry( planeW, planeH ) );
		const primaryCol = new Color( this.theme.primaryHex );
		const secondaryCol = new Color( this.theme.secondaryHex );

		const controlPoints = [ new Vector3( 0, 1.9, 10.0 ) ];

		for ( let i = 0; i < this.cues.length; i ++ ) {

			const cue = this.cues[ i ];
			const z = - i * spacing;
			const x = Math.sin( i * 1.15 ) * ( this.aspect < 0.9 ? 1.8 : 3.2 );
			const y = 2.0 + Math.cos( i * 0.85 ) * 0.85;
			const yaw = - Math.sin( i * 1.15 ) * 0.16;

			// Build dedicated transparent CanvasTexture (or DataTexture in headless Node)
			let canvas = null;
			let ctx = null;
			let tex;
			const cw = 1024;
			const ch = 440;

			if ( typeof document !== 'undefined' && typeof document.createElement === 'function' ) {

				canvas = document.createElement( 'canvas' );
				canvas.width = cw;
				canvas.height = ch;
				ctx = canvas.getContext( '2d' );
				_paintCueCanvas( cue, this.theme, - 1, 0, canvas, ctx, cw, ch );
				tex = new CanvasTexture( canvas );

			} else {

				tex = new DataTexture( new Uint8Array( 4 * 4 * 4 ), 4, 4, RGBAFormat, UnsignedByteType );

			}

			tex.colorSpace = SRGBColorSpace;
			tex.minFilter = LinearFilter;
			tex.magFilter = LinearFilter;
			tex.needsUpdate = true;
			this._trackTex( tex );

			const stationGroup = new Group();
			stationGroup.position.set( x, y, z );
			stationGroup.rotation.y = yaw;
			this.add( stationGroup );

			// Front illuminated 3D face
			const frontMat = this._trackMat( new MeshBasicMaterial( {
				map: tex,
				transparent: true,
				depthWrite: false,
				side: DoubleSide,
				toneMapped: false
			} ) );
			const frontMesh = new Mesh( extrudeGeo, frontMat );
			frontMesh.renderOrder = 10;
			stationGroup.add( frontMesh );

			// Physical 3D extruded metallic/neon depth slabs behind the front face!
			const layerCount = 5;
			const extrudeDepth = 0.55;
			const layerCol = ( i % 2 === 0 ) ? primaryCol : secondaryCol;
			const depthMats = [];

			for ( let l = 1; l <= layerCount; l ++ ) {

				const frac = l / layerCount;
				const lMat = this._trackMat( new MeshBasicMaterial( {
					map: tex,
					color: layerCol.clone().multiplyScalar( 0.65 - frac * 0.42 ),
					transparent: true,
					opacity: 0.72 - frac * 0.34,
					depthWrite: false,
					side: DoubleSide,
					toneMapped: false
				} ) );
				const lMesh = new Mesh( extrudeGeo, lMat );
				lMesh.position.z = - frac * extrudeDepth;
				lMesh.renderOrder = 10 - l;
				stationGroup.add( lMesh );
				depthMats.push( { mat: lMat, baseOpacity: 0.72 - frac * 0.34 } );

			}

			// Optional subtle mirrored reflection on the dark glossy floor beneath each 3D lyric!
			let reflMat = null;

			if ( this.theme.hasReflectiveFloor ) {

				reflMat = this._trackMat( new MeshBasicMaterial( {
					map: tex,
					color: layerCol.clone().multiplyScalar( 0.55 ),
					transparent: true,
					opacity: 0.24,
					depthWrite: false,
					side: DoubleSide,
					toneMapped: false
				} ) );
				const rMesh = new Mesh( reflGeo, reflMat );
				rMesh.position.y = - ( y + 0.55 );
				rMesh.scale.set( 1.0, - 0.68, 1.0 );
				rMesh.renderOrder = 2;
				stationGroup.add( rMesh );

			}

			// Camera vantage point positioned cleanly in front of this 3D lyric sculpture
			const camDist = this.aspect < 0.9 ? 11.5 : 10.6;
			const camAnchor = new Vector3(
				x + Math.sin( yaw ) * camDist,
				y + 0.15,
				z + Math.cos( yaw ) * camDist
			);
			controlPoints.push( camAnchor );

			this._stations.push( {
				index: i,
				cue,
				group: stationGroup,
				frontMat,
				depthMats,
				reflMat,
				position: new Vector3( x, y, z ),
				camAnchor,
				yaw,
				canvas,
				ctx,
				cw,
				ch,
				tex,
				lastPaintedWord: - 99,
				lastKickBucket: - 1
			} );

		}

		// Add trailing exit glide point past the final lyric sculpture
		const lastStation = this._stations[ this._stations.length - 1 ];
		controlPoints.push( new Vector3(
			lastStation.position.x,
			lastStation.position.y + 0.4,
			lastStation.position.z - 6.0
		) );

		this._spline = new CatmullRomCurve3( controlPoints );

	}

	_buildWorldEnvironment() {

		const spacing = this.theme.stationSpacing || 16.0;
		const totalLen = Math.max( 80, ( this.cues.length + 2 ) * spacing );
		const primaryCol = new Color( this.theme.primaryHex );
		const secondaryCol = new Color( this.theme.secondaryHex );

		// 1. Glossy dark architectural floor + glowing center rail lines (for grounded worlds)
		if ( this.theme.hasReflectiveFloor ) {

			const floorGeo = this._trackGeo( new PlaneGeometry( 80, totalLen + 60 ) );
			const floorMat = this._trackMat( new MeshStandardMaterial( {
				color: new Color( this.theme.floorHex ),
				roughness: 0.42,
				metalness: 0.55
			} ) );
			const floor = new Mesh( floorGeo, floorMat );
			floor.rotation.x = - Math.PI * 0.5;
			floor.position.set( 0, - 1.15, - totalLen * 0.42 );
			this.add( floor );

			// Twin luminous perspective horizon guide strips
			const railGeo = this._trackGeo( new BoxGeometry( 0.14, 0.06, totalLen + 40 ) );
			const railMat = this._trackMat( new MeshBasicMaterial( { color: primaryCol, toneMapped: false } ) );

			for ( const side of [ - 1, 1 ] ) {

				const rail = new Mesh( railGeo, railMat );
				rail.position.set( side * 7.8, - 1.10, - totalLen * 0.42 );
				this.add( rail );

			}

		}

		// 2. Theme-specific architectural / cosmic hero props along the flight corridor
		const archCount = this.theme.archCount || 24;
		const stepZ = totalLen / Math.max( 1, archCount );

		if ( this.theme.id === 'NEON_TUNNEL' ) {

			const ringGeo = this._trackGeo( new TorusGeometry( 10.5, 0.14, 10, 6 ) );

			for ( let i = 0; i < archCount; i ++ ) {

				const col = i % 2 === 0 ? primaryCol : secondaryCol;
				const mat = this._trackMat( new MeshBasicMaterial( { color: col, toneMapped: false } ) );
				const ring = new Mesh( ringGeo, mat );
				ring.position.set( Math.sin( i * 0.45 ) * 2.0, 2.2, 12 - i * stepZ );
				ring.rotation.z = ( i % 2 === 0 ) ? Math.PI / 6 : 0;
				this.add( ring );
				this._envProps.push( { mesh: ring, baseScale: 1.0, phase: i * 0.4 } );

			}

		} else if ( this.theme.id === 'CELESTIAL_ATLAS' ) {

			const orbitGeo = this._trackGeo( new TorusGeometry( 13.0, 0.08, 8, 48 ) );
			const crystalGeo = this._trackGeo( new OctahedronGeometry( 1.1, 0 ) );

			for ( let i = 0; i < archCount; i ++ ) {

				const col = i % 2 === 0 ? primaryCol : secondaryCol;
				const ringMat = this._trackMat( new MeshBasicMaterial( {
					color: col,
					transparent: true,
					opacity: 0.65,
					toneMapped: false
				} ) );
				const ring = new Mesh( orbitGeo, ringMat );
				ring.position.set( Math.sin( i * 0.7 ) * 3.0, 2.0, 10 - i * stepZ );
				ring.rotation.set( 0.4 + _hash1( i ) * 0.9, i * 0.5, 0 );
				this.add( ring );
				this._envProps.push( { mesh: ring, baseScale: 1.0, phase: i * 0.6, spin: true } );

				const cMat = this._trackMat( new MeshStandardMaterial( {
					color: col,
					emissive: col,
					emissiveIntensity: 0.45,
					roughness: 0.25,
					metalness: 0.8
				} ) );
				const crys = new Mesh( crystalGeo, cMat );
				const side = ( i % 2 === 0 ) ? 1 : - 1;
				crys.position.set( side * ( 8.5 + _hash1( i + 17 ) * 5.0 ), 0.5 + _hash1( i + 41 ) * 5.5, 8 - i * stepZ );
				this.add( crys );
				this._envProps.push( { mesh: crys, baseScale: 1.0, phase: i * 0.9, spin: true } );

			}

		} else if ( this.theme.id === 'ARCHITECTURAL_HALL' ) {

			const colGeo = this._trackGeo( new CylinderGeometry( 0.68, 0.78, 16.0, 12 ) );
			const colMat = this._trackMat( new MeshStandardMaterial( {
				color: new Color( '#241c17' ),
				roughness: 0.48,
				metalness: 0.35
			} ) );
			const stripGeo = this._trackGeo( new BoxGeometry( 0.18, 14.0, 0.18 ) );
			const stripMat = this._trackMat( new MeshBasicMaterial( { color: primaryCol, toneMapped: false } ) );

			for ( let i = 0; i < archCount; i ++ ) {

				const z = 12 - i * stepZ;

				for ( const side of [ - 1, 1 ] ) {

					const pillar = new Mesh( colGeo, colMat );
					pillar.position.set( side * 9.8, 6.8, z );
					this.add( pillar );

					const strip = new Mesh( stripGeo, stripMat );
					strip.position.set( side * 9.0, 6.2, z );
					this.add( strip );
					this._envProps.push( { mesh: strip, baseScale: 1.0, phase: i * 0.3 } );

				}

			}

		} else {

			// CYBER_RAIN_ROOFTOP — neon skyline canyon flanking left & right
			const towerMat = this._trackMat( new MeshStandardMaterial( {
				color: new Color( '#111022' ),
				roughness: 0.35,
				metalness: 0.65
			} ) );

			for ( let i = 0; i < archCount; i ++ ) {

				const z = 12 - i * stepZ;

				for ( const side of [ - 1, 1 ] ) {

					const h = 10 + _hash1( i * 3 + side + 7 ) * 16;
					const w = 3.2 + _hash1( i * 5 + side + 19 ) * 3.0;
					const tGeo = this._trackGeo( new BoxGeometry( w, h, w ) );
					const tower = new Mesh( tGeo, towerMat );
					tower.position.set( side * ( 11.2 + _hash1( i + side * 13 ) * 3.5 ), h * 0.5 - 1.15, z );
					this.add( tower );

					const neonCol = ( ( i + ( side > 0 ? 1 : 0 ) ) % 2 === 0 ) ? primaryCol : secondaryCol;
					const barGeo = this._trackGeo( new BoxGeometry( 0.22, h * 0.72, 0.22 ) );
					const barMat = this._trackMat( new MeshBasicMaterial( { color: neonCol, toneMapped: false } ) );
					const bar = new Mesh( barGeo, barMat );
					bar.position.set( side * 9.2, h * 0.42 - 1.0, z );
					this.add( bar );
					this._envProps.push( { mesh: bar, baseScale: 1.0, phase: i * 0.35 } );

				}

			}

		}

		// 3. Atmospheric floating light motes / starfield particles
		const count = 420;
		const positions = new Float32Array( count * 3 );

		for ( let i = 0; i < count; i ++ ) {

			positions[ i * 3 ] = ( _hash1( i * 3 + 1 ) - 0.5 ) * 36.0;
			positions[ i * 3 + 1 ] = - 0.5 + _hash1( i * 3 + 2 ) * 16.0;
			positions[ i * 3 + 2 ] = 14.0 - _hash1( i * 3 + 3 ) * ( totalLen + 24.0 );

		}

		const pGeo = this._trackGeo( new BufferGeometry() );
		pGeo.setAttribute( 'position', new BufferAttribute( positions, 3 ) );
		const pMat = this._trackMat( new PointsMaterial( {
			color: primaryCol,
			size: 0.22,
			transparent: true,
			opacity: 0.78,
			depthWrite: false
		} ) );
		this._particles = new Points( pGeo, pMat );
		this.add( this._particles );

	}

	/**
	 * Hot-swaps the active world theme colors live (or updates lighting tint).
	 *
	 * @param {Object} palette - `{ primaryAccentHex, secondaryAccentHex }`.
	 * @return {LyricWorld3DStage} This stage for chaining.
	 */
	applyScenePalette( palette ) {

		if ( ! palette || typeof palette !== 'object' ) return this;
		if ( palette.primaryAccentHex ) {

			this.theme.primaryHex = palette.primaryAccentHex;
			this._primaryLight.color.set( palette.primaryAccentHex );

		}

		if ( palette.secondaryAccentHex ) {

			this.theme.secondaryHex = palette.secondaryAccentHex;
			this._secondaryLight.color.set( palette.secondaryAccentHex );

		}

		for ( let i = 0; i < this._stations.length; i ++ ) {

			this._stations[ i ].lastPaintedWord = - 99;

		}

		return this;

	}

	/**
	 * Pure-time deterministic evaluation of the 3D world camera flight, active 3D lyric
	 * sculpture highlights, live dynamic 3D lighting, and beat-reactive world pulse.
	 *
	 * @param {number} timeSeconds - Playback time in seconds.
	 * @param {?Object} [beatState=null] - `BeatGrid.sample()` output.
	 * @return {{
	 *   time: number,
	 *   theme: string,
	 *   activeCueIndex: number,
	 *   activeCue: ?Object,
	 *   cameraPosition: [number, number, number]
	 * }} Deterministic evaluated 3D world state.
	 */
	evaluate( timeSeconds, beatState = null ) {

		const t = Math.max( 0, Number( timeSeconds ) || 0 );
		const kick = beatState ? ( Number( beatState.beatKick ) || 0 ) : 0;
		const drop = beatState ? ( Number( beatState.dropKick ) || 0 ) : 0;

		// Locate active cue & smooth camera glide progress between stations
		let activeIdx = 0;

		for ( let i = 0; i < this._stations.length; i ++ ) {

			const c = this._stations[ i ].cue;
			if ( t >= c.start ) activeIdx = i;

		}

		const curStation = this._stations[ activeIdx ];
		const nextStation = this._stations[ Math.min( this._stations.length - 1, activeIdx + 1 ) ];
		const cueSpan = Math.max( 0.25, ( curStation.cue.end || ( curStation.cue.start + 2.0 ) ) - curStation.cue.start );
		const cueProg = _clamp( ( t - curStation.cue.start ) / cueSpan, 0, 1 );

		// Camera holds smoothly in front of the active 3D sculpture during its first 72%,
		// then glides cleanly along the spline toward the next lyric station!
		const glideT = _smoothstep( 0.68, 1.0, cueProg );
		const prevCam = curStation.camAnchor;
		const nextCam = nextStation.camAnchor;

		// Gentle crane breathing (zero jitter!) + forward drift
		this._tmpCamPos.lerpVectors( prevCam, nextCam, glideT );
		this._tmpCamPos.z -= cueProg * 1.65;
		this._tmpCamPos.x += Math.sin( t * 0.7 ) * 0.24;
		this._tmpCamPos.y += Math.cos( t * 0.55 ) * 0.14;

		this._tmpLookAt.lerpVectors( curStation.position, nextStation.position, glideT );
		this.camera.position.copy( this._tmpCamPos );
		this.camera.lookAt( this._tmpLookAt );
		this.camera.rotation.z += Math.sin( t * 0.5 ) * 0.025 + curStation.yaw * - 0.18;

		// Beat-synced optical FOV kick
		const targetFov = 51.0 + kick * 1.4 + drop * 2.8;

		if ( Math.abs( this.camera.fov - targetFov ) > 0.01 ) {

			this.camera.fov = targetFov;
			this.camera.updateProjectionMatrix();

		}

		// Sync live 3D lights right in front of the active & upcoming sculptures!
		this._primaryLight.position.set( curStation.position.x, curStation.position.y + 0.5, curStation.position.z + 3.2 );
		this._primaryLight.intensity = 38.0 + kick * 24.0 + drop * 34.0;
		this._secondaryLight.position.set( nextStation.position.x, nextStation.position.y + 0.8, nextStation.position.z + 3.8 );
		this._secondaryLight.intensity = 28.0 + kick * 16.0;

		// Update active lyric sculpture word highlight & sculptural beat scale punch
		for ( let i = 0; i < this._stations.length; i ++ ) {

			const st = this._stations[ i ];
			const isActive = i === activeIdx;
			let activeWord = - 1;

			if ( isActive && Array.isArray( st.cue.words ) ) {

				for ( let wi = 0; wi < st.cue.words.length; wi ++ ) {

					const w = st.cue.words[ wi ];
					if ( t >= w.start && t <= w.end + 0.08 ) {

						activeWord = wi;
						break;

					}

				}

			}

			const kickBucket = isActive ? Math.round( kick * 4 ) : 0;

			if ( st.ctx && ( st.lastPaintedWord !== activeWord || st.lastKickBucket !== kickBucket ) ) {

				_paintCueCanvas( st.cue, this.theme, activeWord, isActive ? kick : 0, st.canvas, st.ctx, st.cw, st.ch );
				st.tex.needsUpdate = true;
				st.lastPaintedWord = activeWord;
				st.lastKickBucket = kickBucket;

			}

			const beatPop = isActive ? ( 1.0 + kick * 0.055 + drop * 0.085 ) : 0.96;
			st.group.scale.setScalar( beatPop );
			st.group.position.y = st.position.y + Math.sin( t * 1.3 + i ) * 0.12;

			// Atmospheric depth opacity fade so active sculpture stays 100% legible while upcoming stations emerge softly in the distance
			const distSteps = i - activeIdx;
			let stationAlpha = 0.0;
			if ( distSteps === 0 ) stationAlpha = 1.0;
			else if ( distSteps === 1 ) stationAlpha = 0.26 + glideT * 0.74;
			else if ( distSteps === - 1 ) stationAlpha = Math.max( 0, 0.35 * ( 1.0 - cueProg ) );

			st.group.visible = stationAlpha > 0.01;
			st.frontMat.opacity = stationAlpha;
			for ( let d = 0; d < st.depthMats.length; d ++ ) {

				st.depthMats[ d ].mat.opacity = st.depthMats[ d ].baseOpacity * stationAlpha;

			}

			if ( st.reflMat ) st.reflMat.opacity = 0.24 * stationAlpha;

		}

		// Subtle beat pulse on neon tunnel arches / orbital rings / skyline bars
		for ( let i = 0; i < this._envProps.length; i ++ ) {

			const p = this._envProps[ i ];
			const pulse = p.baseScale * ( 1.0 + kick * 0.03 + drop * 0.05 );
			p.mesh.scale.setScalar( pulse );

			if ( p.spin ) {

				p.mesh.rotation.y = p.phase + t * 0.35;
				p.mesh.rotation.x = p.phase * 0.7 + t * 0.22;

			}

		}

		return {
			time: t,
			theme: this.themeName,
			activeCueIndex: activeIdx,
			activeCue: curStation.cue,
			cameraPosition: [ this.camera.position.x, this.camera.position.y, this.camera.position.z ]
		};

	}

	/**
	 * Disposes all owned geometries, materials, and textures.
	 */
	dispose() {

		for ( let i = 0; i < this._ownedGeos.length; i ++ ) this._ownedGeos[ i ].dispose();
		for ( let i = 0; i < this._ownedMats.length; i ++ ) this._ownedMats[ i ].dispose();
		for ( let i = 0; i < this._ownedTex.length; i ++ ) this._ownedTex[ i ].dispose();
		this._ownedGeos.length = 0;
		this._ownedMats.length = 0;
		this._ownedTex.length = 0;

	}

}
