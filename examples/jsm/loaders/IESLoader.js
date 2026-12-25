import {
	DataTexture,
	FileLoader,
	FloatType,
	RedFormat,
	MathUtils,
	Loader,
	RepeatWrapping,
	UnsignedByteType,
	LinearFilter,
	HalfFloatType,
	DataUtils
} from 'three';

/**
 * A loader for the IES format.
 *
 * The loaded texture should be assigned to {@link IESSpotLight#map}.
 *
 * ```js
 * const loader = new IESLoader();
 * const texture = await loader.loadAsync( 'ies/007cfb11e343e2f42e3b476be4ab684e.ies' );
 *
 * const spotLight = new THREE.IESSpotLight( 0xff0000, 500 );
 * spotLight.iesMap = texture;
 * ```
 *
 * @augments Loader
 * @three_import import { IESLoader } from 'three/addons/loaders/IESLoader.js';
 */
class IESLoader extends Loader {

	/**
	 * Constructs a new IES loader.
	 *
	 * @param {LoadingManager} [manager] - The loading manager.
	 */
	constructor( manager ) {

		super( manager );

		/**
		 * The texture type.
		 *
		 * @type {(HalfFloatType|FloatType)}
		 * @default HalfFloatType
		 */
		this.type = HalfFloatType;

	}

	_getIESValues( iesLamp, type ) {

		const width = iesLamp.numHorAngles === 1 ? 1 : 360;
		const height = 180;
		const size = width * height;

		const data = new Array( size ).fill( 0 );

		// finds the measured angles around the given angle, and its place between them
		function findInterval( angles, count, angle ) {

			let index = 0;
			while ( index < count - 2 && ! ( angle < angles[ index + 1 ] ) ) index ++;

			const start = count > 1 ? angles[ index ] : 0;
			const delta = count > 1 ? angles[ index + 1 ] - start : 0;

			return { index, delta, t: delta === 0 ? 0 : ( angle - start ) / delta };

		}

		// the vertical angles span [0, 180]
		const phis = Array.from( { length: height }, ( _, phi ) => findInterval( iesLamp.verAngles, iesLamp.numVerAngles, phi * 180 / ( height - 1 ) ) );

		const endTheta = iesLamp.horAngles[ iesLamp.numHorAngles - 1 ];

		// the horizontal angles cover 0 to 359 degrees
		for ( let theta = 0; theta < width; ++ theta ) {

			let sampleTheta = theta;

			// mirror the measured range around the cycle
			if ( endTheta !== 0 && sampleTheta > endTheta ) {

				sampleTheta %= endTheta * 2;

				if ( sampleTheta > endTheta ) {

					sampleTheta = endTheta * 2 - sampleTheta;

				}

			}

			const { index, delta, t } = findInterval( iesLamp.horAngles, iesLamp.numHorAngles, sampleTheta );
			const values = iesLamp.candelaValues[ index ];
			const nextValues = iesLamp.candelaValues[ delta === 0 ? index : index + 1 ];

			for ( let phi = 0; phi < height; ++ phi ) {

				const { index: i, delta: deltaPhi, t: tPhi } = phis[ phi ];

				if ( deltaPhi === 0 ) continue; // Outside range

				const v1 = MathUtils.lerp( values[ i ], nextValues[ i ], t );
				const v2 = MathUtils.lerp( values[ i + 1 ], nextValues[ i + 1 ], t );
				data[ phi + theta * height ] = MathUtils.lerp( v1, v2, tPhi );

			}

		}

		let result = null;

		if ( type === UnsignedByteType ) result = Uint8Array.from( data.map( v => Math.min( v * 0xFF, 0xFF ) ) );
		else if ( type === HalfFloatType ) result = Uint16Array.from( data.map( v => DataUtils.toHalfFloat( v ) ) );
		else if ( type === FloatType ) result = Float32Array.from( data );
		else console.error( 'IESLoader: Unsupported type:', type );

		return result;

	}

	/**
	 * Starts loading from the given URL and passes the loaded IES texture
	 * to the `onLoad()` callback.
	 *
	 * @param {string} url - The path/URL of the file to be loaded. This can also be a data URI.
	 * @param {function(DataTexture)} onLoad - Executed when the loading process has been finished.
	 * @param {onProgressCallback} onProgress - Executed while the loading is in progress.
	 * @param {onErrorCallback} onError - Executed when errors occur.
	 */
	load( url, onLoad, onProgress, onError ) {

		const loader = new FileLoader( this.manager );
		loader.setPriority( this.priority );
		loader.setCache( this.cache );
		loader.setResponseType( 'text' );
		loader.setCrossOrigin( this.crossOrigin );
		loader.setWithCredentials( this.withCredentials );
		loader.setPath( this.path );
		loader.setRequestHeader( this.requestHeader );

		loader.load( url, text => {

			onLoad( this.parse( text ) );

		}, onProgress, onError );

	}

	/**
	 * Parses the given IES data.
	 *
	 * @param {string} text - The raw IES data.
	 * @return {DataTexture} THE IES data as a texture.
	 */
	parse( text ) {

		const type = this.type;

		const iesLamp = new IESLamp( text );
		const data = this._getIESValues( iesLamp, type );

		// X holds the vertical angle from 0 to 180 degrees inclusively, Y holds the horizontal
		// angle from 0 to 359 degrees and wraps around, or a single row for symmetric profiles
		const texture = new DataTexture( data, 180, data.length / 180, RedFormat, type );
		texture.minFilter = LinearFilter;
		texture.magFilter = LinearFilter;
		texture.wrapT = RepeatWrapping;
		texture.needsUpdate = true;

		return texture;

	}

}


function IESLamp( text ) {

	const _self = this;

	const textArray = text.split( '\n' );

	let lineNumber = 0;
	let line;

	_self.verAngles = [ ];
	_self.horAngles = [ ];

	_self.candelaValues = [ ];

	_self.tiltData = { };
	_self.tiltData.angles = [ ];
	_self.tiltData.mulFactors = [ ];

	function textToArray( text ) {

		text = text.replace( /^\s+|\s+$/g, '' ); // remove leading or trailing spaces
		text = text.replace( /,/g, ' ' ); // replace commas with spaces
		text = text.replace( /\s\s+/g, ' ' ); // replace white space/tabs etc by single whitespace

		const array = text.split( ' ' );

		return array;

	}

	function readArray( count, array ) {

		while ( true ) {

			const line = textArray[ lineNumber ++ ];
			const lineData = textToArray( line );

			for ( let i = 0; i < lineData.length; ++ i ) {

				array.push( Number( lineData[ i ] ) );

			}

			if ( array.length === count )
				break;

		}

	}

	function readTilt() {

		let line = textArray[ lineNumber ++ ];
		let lineData = textToArray( line );

		_self.tiltData.lampToLumGeometry = Number( lineData[ 0 ] );

		line = textArray[ lineNumber ++ ];
		lineData = textToArray( line );

		_self.tiltData.numAngles = Number( lineData[ 0 ] );

		readArray( _self.tiltData.numAngles, _self.tiltData.angles );
		readArray( _self.tiltData.numAngles, _self.tiltData.mulFactors );

	}

	function readLampValues() {

		const values = [ ];
		readArray( 10, values );

		_self.count = Number( values[ 0 ] );
		_self.lumens = Number( values[ 1 ] );
		_self.multiplier = Number( values[ 2 ] );
		_self.numVerAngles = Number( values[ 3 ] );
		_self.numHorAngles = Number( values[ 4 ] );
		_self.gonioType = Number( values[ 5 ] );
		_self.units = Number( values[ 6 ] );
		_self.width = Number( values[ 7 ] );
		_self.length = Number( values[ 8 ] );
		_self.height = Number( values[ 9 ] );

	}

	function readLampFactors() {

		const values = [ ];
		readArray( 3, values );

		_self.ballFactor = Number( values[ 0 ] );
		_self.blpFactor = Number( values[ 1 ] );
		_self.inputWatts = Number( values[ 2 ] );

	}

	while ( true ) {

		line = textArray[ lineNumber ++ ];

		if ( line.includes( 'TILT' ) ) {

			break;

		}

	}

	if ( ! line.includes( 'NONE' ) ) {

		if ( line.includes( 'INCLUDE' ) ) {

			readTilt();

		} else {

			// TODO:: Read tilt data from a file

		}

	}

	readLampValues();

	readLampFactors();

	// Initialize candela value array
	for ( let i = 0; i < _self.numHorAngles; ++ i ) {

		_self.candelaValues.push( [ ] );

	}

	// Parse Angles
	readArray( _self.numVerAngles, _self.verAngles );
	readArray( _self.numHorAngles, _self.horAngles );

	// Parse Candela values
	for ( let i = 0; i < _self.numHorAngles; ++ i ) {

		readArray( _self.numVerAngles, _self.candelaValues[ i ] );

	}

	// Calculate actual candela values, and normalize.
	for ( let i = 0; i < _self.numHorAngles; ++ i ) {

		for ( let j = 0; j < _self.numVerAngles; ++ j ) {

			_self.candelaValues[ i ][ j ] *= _self.multiplier * _self.ballFactor * _self.blpFactor;

		}

	}

	const baseAngle = _self.horAngles[ 0 ];

	let maxVal = - 1;
	for ( let i = 0; i < _self.numHorAngles; ++ i ) {

		// Shift the measured range to start at 0 so it can be mirrored across the full
		// cycle when sampling.
		_self.horAngles[ i ] -= baseAngle;

		for ( let j = 0; j < _self.numVerAngles; ++ j ) {

			const value = _self.candelaValues[ i ][ j ];
			maxVal = maxVal < value ? value : maxVal;

		}

	}

	// A range wider than a half cycle is asymmetric, so it wraps back around to the
	// first angle. Contrary to the standard some files skip that final 360 entry
	// because it repeats the first one, which Blender's Cycles works around the same way
	// https://github.com/blender/blender/blob/main/intern/cycles/util/ies.cpp
	const endAngle = _self.horAngles[ _self.numHorAngles - 1 ];
	if ( endAngle > 180 && endAngle < 360 ) {

		_self.horAngles.push( 360 );
		_self.candelaValues.push( _self.candelaValues[ 0 ].slice() );

		_self.numHorAngles = _self.horAngles.length;

	}

	const bNormalize = true;
	if ( bNormalize && maxVal > 0 ) {

		for ( let i = 0; i < _self.numHorAngles; ++ i ) {

			for ( let j = 0; j < _self.numVerAngles; ++ j ) {

				_self.candelaValues[ i ][ j ] /= maxVal;

			}

		}

	}

}


export { IESLoader };
