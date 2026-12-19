import {
	Color,
	DoubleSide,
	Mesh,
	MeshStandardMaterial,
	PlaneGeometry
} from 'three';

/**
 * Practical studio light modifier plane acting as either:
 * - `'flag'` (negative-fill / gobo blocker): casts real shadows into shadow maps while
 *   remaining completely invisible to camera rendering (`colorWrite = false`, `depthWrite = false`).
 * - `'bounce'` (bounce card / reflector): matte diffusely reflective and optionally softly
 *   emissive studio reflector panel.
 *
 * @augments Mesh
 */
class LightBlocker extends Mesh {

	/**
	 * Constructs a new studio light blocker or bounce card.
	 *
	 * @param {Object} [options] - Blocker configuration.
	 * @param {string} [options.mode='flag'] - Operating mode: `'flag'` or `'bounce'`.
	 * @param {number} [options.width=2] - Plane width in meters.
	 * @param {number} [options.height=2] - Plane height in meters.
	 * @param {(number|Color|string)} [options.color=0xffffff] - Reflector surface color (used in `'bounce'` mode).
	 * @param {number} [options.emissiveIntensity=0.2] - Subtle emissive bounce boost (used in `'bounce'` mode).
	 * @param {number} [options.roughness=0.95] - Surface roughness in `'bounce'` mode.
	 */
	constructor( options = {} ) {

		const width = options.width !== undefined ? options.width : 2;
		const height = options.height !== undefined ? options.height : 2;
		const color = options.color !== undefined ? options.color : 0xffffff;
		const roughness = options.roughness !== undefined ? options.roughness : 0.95;

		const geometry = new PlaneGeometry( width, height );
		const material = new MeshStandardMaterial( {
			color,
			emissive: color,
			emissiveIntensity: 0,
			roughness,
			metalness: 0.0,
			side: DoubleSide
		} );

		super( geometry, material );

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isLightBlocker = true;

		this.type = 'LightBlocker';

		/**
		 * Plane width in meters.
		 *
		 * @type {number}
		 * @default 2
		 */
		this.width = width;

		/**
		 * Plane height in meters.
		 *
		 * @type {number}
		 * @default 2
		 */
		this.height = height;

		/**
		 * Bounce reflector base color.
		 *
		 * @type {Color}
		 */
		this.bounceColor = new Color( color );

		/**
		 * Emissive intensity applied in `'bounce'` mode.
		 *
		 * @type {number}
		 * @default 0.2
		 */
		this.emissiveIntensity = options.emissiveIntensity !== undefined ? options.emissiveIntensity : 0.2;

		/**
		 * Surface roughness applied in `'bounce'` mode.
		 *
		 * @type {number}
		 * @default 0.95
		 */
		this.bounceRoughness = roughness;

		/**
		 * Current modifier mode (`'flag'` or `'bounce'`).
		 *
		 * @type {string}
		 * @default 'flag'
		 */
		this.mode = 'flag';

		this.setMode( options.mode !== undefined ? options.mode : 'flag' );

	}

	/**
	 * Switches between `'flag'` (shadow-casting negative-fill blocker invisible to camera)
	 * and `'bounce'` (visible matte reflector / emissive bounce card).
	 *
	 * @param {string} mode - Target mode: `'flag'` or `'bounce'`.
	 * @return {LightBlocker} A reference to this blocker.
	 */
	setMode( mode ) {

		if ( mode !== 'flag' && mode !== 'bounce' ) {

			throw new Error( `LightBlocker: Unknown mode "${ mode }". Expected "flag" or "bounce".` );

		}

		this.mode = mode;

		if ( mode === 'flag' ) {

			this.castShadow = true;
			this.receiveShadow = false;
			this.material.colorWrite = false;
			this.material.depthWrite = false;
			this.material.emissiveIntensity = 0;

		} else {

			this.castShadow = true;
			this.receiveShadow = true;
			this.material.colorWrite = true;
			this.material.depthWrite = true;
			this.material.color.copy( this.bounceColor );
			this.material.emissive.copy( this.bounceColor );
			this.material.emissiveIntensity = this.emissiveIntensity;
			this.material.roughness = this.bounceRoughness;
			this.material.metalness = 0.0;

		}

		this.material.needsUpdate = true;

		return this;

	}

	/**
	 * Resizes the studio plane geometry cleanly.
	 *
	 * @param {number} width - New width in meters.
	 * @param {number} height - New height in meters.
	 * @return {LightBlocker} A reference to this blocker.
	 */
	setSize( width, height ) {

		this.width = Math.max( 1e-4, width );
		this.height = Math.max( 1e-4, height );

		const nextGeometry = new PlaneGeometry( this.width, this.height );
		this.geometry.dispose();
		this.geometry = nextGeometry;

		return this;

	}

	/**
	 * Disposes the plane geometry and material.
	 */
	dispose() {

		this.geometry.dispose();
		this.material.dispose();

	}

}

export { LightBlocker };
