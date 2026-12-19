import {
	AdditiveAnimationBlendMode,
	AnimationClip,
	MathUtils,
	PropertyBinding,
	Quaternion
} from 'three';

const _qIdentity = /*@__PURE__*/ new Quaternion();
const _qValue = /*@__PURE__*/ new Quaternion();
const _qScaled = /*@__PURE__*/ new Quaternion();

function _extractTargetInfo( trackName ) {

	const parsed = PropertyBinding.parseTrackName( trackName );
	const targetName = ( parsed.objectName === 'bones' && parsed.objectIndex !== undefined )
		? parsed.objectIndex
		: ( parsed.nodeName || '' );

	return {
		targetName,
		propertyName: parsed.propertyName
	};

}

function _scaleBezierTangentValues( tangents, weight, lerpAroundOne ) {

	// Bezier tangents are packed as [ time, value ] pairs.
	for ( let i = 1, n = tangents.length; i < n; i += 2 ) {

		if ( lerpAroundOne ) {

			tangents[ i ] = 1 + ( tangents[ i ] - 1 ) * weight;

		} else {

			tangents[ i ] *= weight;

		}

	}

}

function _scaleTrack( track, weight, propertyName, isAdditive ) {

	const valueType = track.ValueTypeName;
	const values = track.values;

	if ( valueType === 'quaternion' ) {

		const isCubicSpline = Boolean(
			track.createInterpolant &&
			track.createInterpolant.isInterpolantFactoryMethodGLTFCubicSpline
		);

		if ( isCubicSpline ) {

			const stride = track.getValueSize();
			const componentSize = stride / 3;

			for ( let offset = 0, n = values.length; offset < n; offset += stride ) {

				for ( let j = 0; j < componentSize; j ++ ) {

					values[ offset + j ] *= weight;
					values[ offset + componentSize * 2 + j ] *= weight;

				}

				const valOffset = offset + componentSize;
				_qValue.fromArray( values, valOffset ).normalize();
				_qScaled.copy( _qIdentity ).slerp( _qValue, weight );
				_qScaled.toArray( values, valOffset );

			}

		} else {

			for ( let offset = 0, n = values.length; offset < n; offset += 4 ) {

				_qValue.fromArray( values, offset ).normalize();
				_qScaled.copy( _qIdentity ).slerp( _qValue, weight );
				_qScaled.toArray( values, offset );

			}

		}

	} else if ( valueType === 'number' || valueType === 'vector' || valueType === 'color' ) {

		const isNormalScale = ! isAdditive && propertyName === 'scale';

		for ( let i = 0, n = values.length; i < n; i ++ ) {

			if ( isNormalScale ) {

				values[ i ] = 1 + ( values[ i ] - 1 ) * weight;

			} else {

				values[ i ] *= weight;

			}

		}

		if ( track.settings ) {

			if ( track.settings.inTangents ) {

				_scaleBezierTangentValues( track.settings.inTangents, weight, isNormalScale );

			}

			if ( track.settings.outTangents ) {

				_scaleBezierTangentValues( track.settings.outTangents, weight, isNormalScale );

			}

		}

	}

}

/**
 * Per-bone weight mask for layered and additive character animation.
 *
 * Maps bone/node names to weights in `[0, 1]` and filters/scales {@link AnimationClip}
 * tracks so {@link AnimationMixer} layers respect upper-body, facial, or hand masks
 * without disturbing lower layers.
 *
 * @three_import import { BoneMask } from 'three/addons/animation/BoneMask.js';
 */
class BoneMask {

	/**
	 * Constructs a new bone mask.
	 *
	 * @param {number} [defaultWeight=0] - Default weight for bones not explicitly present in `weights`.
	 */
	constructor( defaultWeight = 0 ) {

		/**
		 * Map of bone/node names to mask weights in `[0, 1]`.
		 *
		 * @type {Map<string, number>}
		 */
		this.weights = new Map();

		/**
		 * Default weight used when a bone is not present in {@link BoneMask#weights}.
		 *
		 * @type {number}
		 * @default 0
		 */
		this.defaultWeight = MathUtils.clamp( defaultWeight, 0, 1 );

	}

	/**
	 * Sets the mask weight for a single bone or node by name.
	 *
	 * @param {string} name - The bone or node name.
	 * @param {number} weight - The mask weight in `[0, 1]`.
	 * @return {BoneMask} A reference to this instance.
	 */
	setBone( name, weight ) {

		this.weights.set( name, MathUtils.clamp( weight, 0, 1 ) );

		return this;

	}

	/**
	 * Sets the mask weight for an entire hierarchy branch starting at `rootBone`.
	 *
	 * @param {Object3D} rootBone - The root bone or node of the branch.
	 * @param {number} weight - The mask weight in `[0, 1]`.
	 * @param {boolean} [includeSelf=true] - Whether to include `rootBone` itself.
	 * @return {BoneMask} A reference to this instance.
	 */
	setBranch( rootBone, weight, includeSelf = true ) {

		const clamped = MathUtils.clamp( weight, 0, 1 );

		rootBone.traverse( ( node ) => {

			if ( ! includeSelf && node === rootBone ) return;

			if ( node.name ) {

				this.weights.set( node.name, clamped );

			}

		} );

		return this;

	}

	/**
	 * Returns the mask weight for the given bone or node name.
	 *
	 * @param {string} name - The bone or node name.
	 * @return {number} The weight in `[0, 1]`.
	 */
	getWeight( name ) {

		if ( this.weights.has( name ) ) {

			return this.weights.get( name );

		}

		return this.defaultWeight;

	}

	/**
	 * Removes all explicitly configured bone weights.
	 *
	 * @return {BoneMask} A reference to this instance.
	 */
	clear() {

		this.weights.clear();

		return this;

	}

	/**
	 * Returns a deep clone of this bone mask.
	 *
	 * @return {BoneMask} A cloned bone mask.
	 */
	clone() {

		const copy = new BoneMask( this.defaultWeight );

		for ( const [ name, weight ] of this.weights ) {

			copy.weights.set( name, weight );

		}

		return copy;

	}

	/**
	 * Returns a cloned {@link AnimationClip} whose tracks are filtered and scaled
	 * according to this bone mask.
	 *
	 * - Tracks with weight `<= 0` are omitted so lower mixer layers remain undisturbed.
	 * - Tracks with weight `>= 1` are cloned unchanged.
	 * - Tracks with `0 < weight < 1` have their keyframe values scaled toward identity
	 *   (slerp toward identity for quaternions, scale toward `1` for normal `.scale` tracks,
	 *   and linear scaling for positions, morph targets, scalars, colors, and additive tracks).
	 *
	 * @param {AnimationClip} clip - The source animation clip.
	 * @return {AnimationClip} The filtered and scaled clip clone.
	 */
	filterClip( clip ) {

		const filteredTracks = [];
		const isAdditive = clip.blendMode === AdditiveAnimationBlendMode;

		for ( let i = 0, n = clip.tracks.length; i < n; i ++ ) {

			const track = clip.tracks[ i ];
			const { targetName, propertyName } = _extractTargetInfo( track.name );
			const weight = this.getWeight( targetName );

			if ( weight <= 0 ) continue;

			const clonedTrack = track.clone();

			if ( weight < 1 ) {

				_scaleTrack( clonedTrack, weight, propertyName, isAdditive );

			}

			filteredTracks.push( clonedTrack );

		}

		const result = new AnimationClip( clip.name, clip.duration, filteredTracks, clip.blendMode );
		result.userData = JSON.parse( JSON.stringify( clip.userData ) );

		return result;

	}

}

export { BoneMask };
