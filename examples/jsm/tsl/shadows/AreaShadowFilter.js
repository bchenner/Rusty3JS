import { Vector3, Vector4 } from 'three/webgpu';
import {
	Fn,
	If,
	Loop,
	abs,
	float,
	fract,
	int,
	interleavedGradientNoise,
	ivec2,
	max,
	min,
	reference,
	renderGroup,
	screenCoordinate,
	texture,
	textureLoad,
	uniform,
	vec2
} from 'three/tsl';

const GOLDEN = 0.6180339887498949;
const R2_X = 0.7548776662466927;
const R2_Y = 0.5698402909980532;

// Blockers are looked for from the receiver up to this part of the distance to the lamp
const NEAREST_BLOCKER = 0.3;

const _axis = /*@__PURE__*/ new Vector3();

/**
 * Shadow filter for an {@link AreaLightShadowRig} that is drawn with several samples.
 *
 * Each sample draws the hard shadow of one point of the lamp, so a few samples show as steps. With this filter a sample
 * draws the soft shadow of its share of the lamp, and the steps turn into fine noise. The filter looks for blockers in
 * the shadow map, and blurs as wide as the share of the lamp looks from there.
 *
 * `CinemaPipeline` uses it for all rigs of a scene when it has an accumulator.
 *
 * ```js
 * const filter = new AreaShadowFilter( rig );
 * filter.setSample( sampleIndex, totalSamples ); // for each sample
 * ```
 *
 * @three_import import { AreaShadowFilter } from 'three/addons/tsl/shadows/AreaShadowFilter.js';
 */
class AreaShadowFilter {

	/**
	 * Constructs a new filter and attaches it to the shadow of the rig.
	 *
	 * @param {AreaLightShadowRig} rig - The lamp.
	 * @param {Object} [options={}] - The options.
	 * @param {number} [options.blockerSamples=12] - How many texels of the shadow map are searched for blockers.
	 * @param {number} [options.shadowSamples=16] - How many places of the shadow map are compared.
	 */
	constructor( rig, options = {} ) {

		/**
		 * The lamp.
		 *
		 * @type {AreaLightShadowRig}
		 */
		this.rig = rig;

		/**
		 * How many texels of the shadow map are searched for blockers.
		 *
		 * @type {number}
		 * @default 12
		 */
		this.blockerSamples = options.blockerSamples ?? 12;

		/**
		 * How many places of the shadow map are compared.
		 *
		 * @type {number}
		 * @default 16
		 */
		this.shadowSamples = options.shadowSamples ?? 16;

		this._share = 1; // of the width and of the height of the lamp
		this._seed = uniform( 0 ).setGroup( renderGroup );

		// How far the width (xy) and the height (zw) of the share reach in the shadow map, per 1 / distance
		this._extent = uniform( new Vector4() ).setGroup( renderGroup ).onRenderUpdate( ( frame, self ) => this._updateExtent( self.value ) );

		/**
		 * The function for `shadow.filterNode`.
		 *
		 * @type {Function}
		 */
		this.filterNode = this._createFilter();

		rig.shadowLight.shadow.filterNode = this.filterNode;

	}

	/**
	 * Tells the filter which sample of a frame is drawn next.
	 *
	 * @param {number} index - Number of the sample. The same number gives the same noise.
	 * @param {number} count - Number of samples of the frame.
	 */
	setSample( index, count ) {

		this._seed.value = index;
		this._share = 1 / Math.sqrt( Math.max( 1, count ) );

	}

	/**
	 * Gives the shadow of the rig its filter of the renderer back.
	 */
	dispose() {

		const shadow = this.rig.shadowLight.shadow;

		if ( shadow.filterNode === this.filterNode ) shadow.filterNode = null;

	}

	_updateExtent( target ) {

		const { areaLight, shadowLight } = this.rig;
		const camera = shadowLight.shadow.camera;
		const scaleX = 0.5 * camera.projectionMatrix.elements[ 0 ] * this._share;
		const scaleY = - 0.5 * camera.projectionMatrix.elements[ 5 ] * this._share;

		_axis.setFromMatrixColumn( areaLight.matrixWorld, 0 ).transformDirection( camera.matrixWorldInverse ).multiplyScalar( areaLight.width );
		target.x = _axis.x * scaleX;
		target.y = _axis.y * scaleY;

		_axis.setFromMatrixColumn( areaLight.matrixWorld, 1 ).transformDirection( camera.matrixWorldInverse ).multiplyScalar( areaLight.height );
		target.z = _axis.x * scaleX;
		target.w = _axis.y * scaleY;

		return target;

	}

	_createFilter() {

		const { blockerSamples, shadowSamples, _extent: extent, _seed: seed } = this;
		const shadow = this.rig.shadowLight.shadow;
		const mapSize = reference( 'mapSize', 'vec2', shadow ).setGroup( renderGroup );
		const near = reference( 'near', 'float', shadow.camera ).setGroup( renderGroup );
		const far = reference( 'far', 'float', shadow.camera ).setGroup( renderGroup );

		return Fn( ( { depthTexture, shadowCoord, depthLayer }, builder ) => {

			// The depth of a perspective camera is 1 / distance, scaled and shifted
			const reversed = builder.renderer.reversedDepthBuffer === true;
			const scale = float( 1 ).div( near ).sub( float( 1 ).div( far ) ).toConst();
			const receiver = shadowCoord.z;
			const receiverInverse = max( reversed ? float( 1 ).div( far ).add( receiver.mul( scale ) ) : float( 1 ).div( near ).sub( receiver.mul( scale ) ), 1e-6 ).toConst();

			const noise1 = interleavedGradientNoise( screenCoordinate.xy.add( seed.mul( vec2( 5.588238, 3.14159265 ) ) ) ).toConst();
			const noise2 = fract( noise1.mul( 7.31 ).add( 0.5 ).add( seed.mul( GOLDEN ) ) ).toConst();
			const toMap = ( point ) => extent.xy.mul( point.x ).add( extent.zw.mul( point.y ) );

			// Each step takes another point of the lamp, and another distance on the way there

			const reach = receiverInverse.mul( 1 / NEAREST_BLOCKER - 1 ).toConst();
			const lastTexel = ivec2( mapSize ).sub( 1 ).toConst();
			const sum = float( 0 ).toVar();
			const count = float( 0 ).toVar();

			Loop( { start: int( 0 ), end: int( blockerSamples ), type: 'int', condition: '<' }, ( { i } ) => {

				const step = float( i ).add( 0.5 ).toConst();
				const point = fract( vec2( step.mul( R2_X ).add( noise1 ), step.mul( R2_Y ).add( noise2 ) ) ).sub( 0.5 ).toConst();
				const way = fract( step.add( noise1 ).div( blockerSamples ) ).toConst();
				const width = way.mul( way ).mul( reach ).toConst();

				let depth = textureLoad( depthTexture, ivec2( shadowCoord.xy.add( toMap( point ).mul( width ) ).mul( mapSize ) ).clamp( ivec2( 0 ), lastTexel ) );
				if ( depthTexture.isArrayTexture ) depth = depth.depth( depthLayer );

				// It blocks if the line from the receiver over this texel ends on the share of the lamp
				const gap = ( reversed ? float( depth ).sub( receiver ) : receiver.sub( float( depth ) ) ).mul( scale ).toConst();
				const isBlocker = gap.greaterThan( 0 ).and( max( abs( point.x ), abs( point.y ) ).mul( width ).mul( 2 ).lessThanEqual( gap ) );

				If( isBlocker, () => {

					sum.addAssign( gap );
					count.addAssign( 1 );

				} );

			} );

			// Half of the way to the blockers, so that a sloped receiver does not shade itself

			const width = sum.div( max( count, 1 ) ).toConst();
			const halfWay = width.mul( 0.5 ).div( scale );
			const compareDepth = ( reversed ? receiver.add( halfWay ) : receiver.sub( halfWay ) ).toConst();
			const texel = vec2( 2 ).div( mapSize ).toConst();
			const lit = float( 0 ).toVar();

			Loop( { start: int( 0 ), end: int( shadowSamples ), type: 'int', condition: '<' }, ( { i } ) => {

				const step = float( i ).add( 0.5 ).toConst();
				const point = fract( vec2( step.div( shadowSamples ).add( noise2 ), step.mul( GOLDEN ).add( noise1 ) ) ).sub( 0.5 ).toConst();

				let depth = texture( depthTexture, shadowCoord.xy.add( toMap( point ).mul( width ) ).add( point.mul( texel ) ) );
				if ( depthTexture.isArrayTexture ) depth = depth.depth( depthLayer );

				lit.addAssign( depth.compare( compareDepth ) );

			} );

			return min( lit.div( shadowSamples ), 1 );

		} );

	}

}

export { AreaShadowFilter };
