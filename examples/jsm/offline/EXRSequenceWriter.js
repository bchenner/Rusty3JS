/**
 * Deterministic multi-AOV OpenEXR image sequence writer for Rusty3JS offline pipelines.
 *
 * Compatible with both Node.js (lazy-loading `node:fs/promises` and `node:path`) and browser
 * environments (via optional `fsModule` / `pathModule` injection). Encodes linear-HDR RGBA
 * `Float32Array` buffers via `EXRExporter` or writes pre-encoded OpenEXR buffers (such as
 * those returned by `AOVPipeline.exportAOVToEXR()`) into organized per-AOV subdirectories.
 *
 * @module EXRSequenceWriter
 */

import { DataTexture, FloatType, HalfFloatType, RGBAFormat } from 'three';
import { EXRExporter } from '../exporters/EXRExporter.js';

const _textEncoder = new TextEncoder();

/**
 * Formats a zero-padded frame sequence filename (e.g. `beauty_0042.exr`).
 *
 * @param {string} prefix - Filename prefix (empty string omits the leading prefix and underscore).
 * @param {number} frameIndex - Non-negative integer frame index.
 * @param {number} [pad=4] - Minimum zero-padding digit width.
 * @param {string} [ext='exr'] - File extension (with or without leading dot).
 * @return {string} Formatted frame filename.
 */
function formatFrameFilename( prefix, frameIndex, pad = 4, ext = 'exr' ) {

	if ( ! Number.isInteger( frameIndex ) || frameIndex < 0 ) {

		throw new RangeError( `EXRSequenceWriter.formatFrameFilename: frameIndex must be a non-negative integer (received ${ frameIndex }).` );

	}

	if ( ! Number.isInteger( pad ) || pad < 0 ) {

		throw new RangeError( `EXRSequenceWriter.formatFrameFilename: pad must be a non-negative integer (received ${ pad }).` );

	}

	const padded = String( frameIndex ).padStart( pad, '0' );
	const cleanPrefix = prefix !== undefined && prefix !== null ? String( prefix ) : '';
	const cleanExt = ext !== undefined && ext !== null ? String( ext ).replace( /^\.+/, '' ) : '';

	const stem = cleanPrefix.length > 0 ? `${ cleanPrefix }_${ padded }` : padded;

	return cleanExt.length > 0 ? `${ stem }.${ cleanExt }` : stem;

}

/**
 * Validates a path segment (AOV name or filename) to prevent directory traversal.
 *
 * @private
 * @param {string} segment - Path segment to validate.
 * @param {string} label - Descriptive label for error messages.
 * @return {string} Trimmed valid segment.
 */
function _validateSegment( segment, label ) {

	if ( typeof segment !== 'string' || segment.trim().length === 0 ) {

		throw new Error( `EXRSequenceWriter: ${ label } must be a non-empty string.` );

	}

	const trimmed = segment.trim();

	if ( trimmed === '.' || trimmed === '..' || trimmed.includes( '..' ) || trimmed.includes( '/' ) || trimmed.includes( '\\' ) ) {

		throw new Error( `EXRSequenceWriter: Invalid ${ label } "${ segment }" (must not contain path separators or "..").` );

	}

	return trimmed;

}

/**
 * Normalizes `Uint8Array`, Node `Buffer`, `ArrayBuffer`, or `ArrayBufferView` into a `Uint8Array`.
 *
 * @private
 * @param {(Uint8Array|ArrayBuffer|ArrayBufferView)} data - Binary input buffer.
 * @return {Uint8Array} Normalized byte view.
 */
function _toUint8Array( data ) {

	if ( data instanceof Uint8Array ) {

		return data;

	}

	if ( data instanceof ArrayBuffer ) {

		return new Uint8Array( data );

	}

	if ( ArrayBuffer.isView( data ) ) {

		return new Uint8Array( data.buffer, data.byteOffset, data.byteLength );

	}

	throw new TypeError( 'EXRSequenceWriter.writeFrameBuffer: exrData must be a Uint8Array, Buffer, or ArrayBuffer.' );

}

/**
 * Fallback POSIX path helper when `node:path` is unavailable (e.g. browser with injected `fsModule`).
 *
 * @private
 * @type {{ join: Function }}
 */
const _fallbackPath = {
	join( ...parts ) {

		return parts
			.filter( ( p ) => typeof p === 'string' && p.length > 0 )
			.map( ( p, i ) => ( i === 0 ? p.replace( /\/+$/, '' ) : p.replace( /^\/+|\/+$/g, '' ) ) )
			.join( '/' );

	}
};

/**
 * Writes deterministic multi-AOV OpenEXR frame sequences and Cryptomatte JSON manifests
 * into organized per-AOV subdirectories (`<outDir>/<aov>/<prefix>_0000.exr`).
 */
class EXRSequenceWriter {

	/**
	 * Constructs a new EXRSequenceWriter.
	 *
	 * @param {Object} options - Writer configuration.
	 * @param {string} options.outDir - Root output directory for per-AOV subdirectories and manifests.
	 * @param {string} [options.prefix='frame'] - Frame filename prefix.
	 * @param {number} [options.pad=4] - Frame number zero-padding width.
	 * @param {Array<string>} [options.aovs=['beauty']] - Declared AOV channel names.
	 * @param {boolean} [options.writeManifest=true] - Whether sequence manifest writing is enabled.
	 * @param {Object} [options.fsModule] - Optional custom async filesystem module implementing `mkdir` and `writeFile`.
	 * @param {Object} [options.pathModule] - Optional custom path module implementing `join`.
	 */
	constructor( {
		outDir,
		prefix = 'frame',
		pad = 4,
		aovs = [ 'beauty' ],
		writeManifest = true,
		fsModule = null,
		pathModule = null
	} = {} ) {

		if ( typeof outDir !== 'string' || outDir.trim().length === 0 ) {

			throw new Error( 'EXRSequenceWriter: "outDir" must be a non-empty directory path.' );

		}

		if ( ! Number.isInteger( pad ) || pad < 0 ) {

			throw new RangeError( `EXRSequenceWriter: "pad" must be a non-negative integer (received ${ pad }).` );

		}

		/**
		 * This flag can be used for type testing.
		 *
		 * @type {boolean}
		 * @readonly
		 * @default true
		 */
		this.isEXRSequenceWriter = true;

		/**
		 * Root output directory path.
		 *
		 * @type {string}
		 */
		this.outDir = outDir;

		/**
		 * Filename prefix for written frames.
		 *
		 * @type {string}
		 */
		this.prefix = prefix;

		/**
		 * Zero-padding width for frame numbers.
		 *
		 * @type {number}
		 */
		this.pad = pad;

		/**
		 * Configured AOV channel names.
		 *
		 * @type {Array<string>}
		 */
		this.aovs = Array.isArray( aovs ) ? aovs.slice() : [ 'beauty' ];

		/**
		 * Whether manifest writing is enabled.
		 *
		 * @type {boolean}
		 */
		this.writeManifest = Boolean( writeManifest );

		/**
		 * Ordered list of written EXR frame manifest entries.
		 *
		 * @type {Array<{ aov: string, frameIndex: number, filename: string, filePath: string, bytes: number }>}
		 */
		this.framesWritten = [];

		/**
		 * Path to the most recently written Cryptomatte manifest, if any.
		 *
		 * @type {?string}
		 */
		this.cryptomatteManifestPath = null;

		/**
		 * Cached async filesystem module.
		 *
		 * @private
		 * @type {?Object}
		 */
		this._fsModule = fsModule;

		/**
		 * Cached path module.
		 *
		 * @private
		 * @type {?Object}
		 */
		this._pathModule = pathModule;

		/**
		 * Cached OpenEXR encoder instance.
		 *
		 * @private
		 * @type {EXRExporter}
		 */
		this._exrExporter = new EXRExporter();

		/**
		 * Per-AOV counters `{ count, bytes }`.
		 *
		 * @private
		 * @type {Map<string, { count: number, bytes: number }>}
		 */
		this._aovStats = new Map();

		/**
		 * Index mapping `"aov:frameIndex"` to entry position in `framesWritten` for idempotent rewrites.
		 *
		 * @private
		 * @type {Map<string, number>}
		 */
		this._entryIndex = new Map();

		/**
		 * Directories already created via `mkdir`.
		 *
		 * @private
		 * @type {Set<string>}
		 */
		this._ensuredDirs = new Set();

	}

	/**
	 * Resolves the async filesystem module (`node:fs/promises` or injected `fsModule`).
	 *
	 * @private
	 * @return {Promise<Object>} Filesystem module implementing `mkdir` and `writeFile`.
	 */
	async _getFs() {

		if ( this._fsModule !== null ) {

			return this._fsModule;

		}

		try {

			const fsSpecifier = 'node:fs/promises';
			this._fsModule = await import( fsSpecifier );
			return this._fsModule;

		} catch ( err ) {

			throw new Error( `EXRSequenceWriter: Node filesystem unavailable. Provide "fsModule" option in non-Node environments. (${ err.message })` );

		}

	}

	/**
	 * Resolves the path helper module (`node:path`, injected `pathModule`, or POSIX fallback).
	 *
	 * @private
	 * @return {Promise<Object>} Path module implementing `join`.
	 */
	async _getPath() {

		if ( this._pathModule !== null ) {

			return this._pathModule;

		}

		try {

			const pathSpecifier = 'node:path';
			const mod = await import( pathSpecifier );
			this._pathModule = mod.default || mod;
			return this._pathModule;

		} catch {

			this._pathModule = _fallbackPath;
			return this._pathModule;

		}

	}

	/**
	 * Ensures `dirPath` exists via `fs.mkdir( dirPath, { recursive: true } )`.
	 *
	 * @private
	 * @param {Object} fsMod - Filesystem module.
	 * @param {string} dirPath - Directory path to create.
	 * @return {Promise<void>}
	 */
	async _ensureDir( fsMod, dirPath ) {

		if ( this._ensuredDirs.has( dirPath ) ) {

			return;

		}

		await fsMod.mkdir( dirPath, { recursive: true } );
		this._ensuredDirs.add( dirPath );

	}

	/**
	 * Writes a pre-encoded OpenEXR binary buffer into `<outDir>/<aovName>/<prefix>_<frame>.exr`
	 * and records its manifest entry and byte count.
	 *
	 * @param {string} aovName - AOV channel subdirectory name (e.g. `'beauty'`, `'normal'`).
	 * @param {number} frameIndex - Non-negative integer frame index.
	 * @param {(Uint8Array|ArrayBuffer|ArrayBufferView)} exrData - Encoded OpenEXR binary data.
	 * @return {Promise<{ aov: string, frameIndex: number, filename: string, filePath: string, bytes: number }>} Written frame entry.
	 */
	async writeFrameBuffer( aovName, frameIndex, exrData ) {

		const cleanAov = _validateSegment( aovName, 'aovName' );
		const bytes = _toUint8Array( exrData );
		const filename = formatFrameFilename( this.prefix, frameIndex, this.pad, 'exr' );

		const fsMod = await this._getFs();
		const pathMod = await this._getPath();

		const aovDir = pathMod.join( this.outDir, cleanAov );
		await this._ensureDir( fsMod, aovDir );

		const filePath = pathMod.join( aovDir, filename );
		await fsMod.writeFile( filePath, bytes );

		const entry = {
			aov: cleanAov,
			frameIndex,
			filename,
			filePath,
			bytes: bytes.byteLength
		};

		let stat = this._aovStats.get( cleanAov );

		if ( stat === undefined ) {

			stat = { count: 0, bytes: 0 };
			this._aovStats.set( cleanAov, stat );

		}

		const key = `${ cleanAov }:${ frameIndex }`;
		const existingIdx = this._entryIndex.get( key );

		if ( existingIdx !== undefined ) {

			const prev = this.framesWritten[ existingIdx ];
			stat.bytes = stat.bytes - prev.bytes + entry.bytes;
			this.framesWritten[ existingIdx ] = entry;

		} else {

			stat.count ++;
			stat.bytes += entry.bytes;
			this._entryIndex.set( key, this.framesWritten.length );
			this.framesWritten.push( entry );

		}

		return entry;

	}

	/**
	 * Encodes a linear-HDR `Float32Array` RGBA pixel buffer (`4 * width * height` floats) into
	 * OpenEXR binary format via `EXRExporter` and writes it to `<outDir>/<aovName>/<prefix>_<frame>.exr`.
	 *
	 * @param {string} aovName - AOV channel subdirectory name (e.g. `'beauty'`, `'albedo'`).
	 * @param {number} frameIndex - Non-negative integer frame index.
	 * @param {Float32Array} floatPixels - Linear RGBA pixel data of length `4 * width * height`.
	 * @param {number} width - Image width in pixels (positive integer).
	 * @param {number} height - Image height in pixels (positive integer).
	 * @param {Object} [exrOptions={}] - Optional `EXRExporter` options (`type`, `compression`).
	 * @return {Promise<{ aov: string, frameIndex: number, filename: string, filePath: string, bytes: number }>} Written frame entry.
	 */
	async writeFloatRGBA( aovName, frameIndex, floatPixels, width, height, exrOptions = {} ) {

		if ( ! ( floatPixels instanceof Float32Array ) ) {

			throw new TypeError( 'EXRSequenceWriter.writeFloatRGBA: floatPixels must be a Float32Array.' );

		}

		if ( ! Number.isInteger( width ) || width <= 0 || ! Number.isInteger( height ) || height <= 0 ) {

			throw new RangeError( `EXRSequenceWriter.writeFloatRGBA: width and height must be positive integers (received ${ width }x${ height }).` );

		}

		const expectedLength = width * height * 4;

		if ( floatPixels.length !== expectedLength ) {

			throw new RangeError( `EXRSequenceWriter.writeFloatRGBA: floatPixels length (${ floatPixels.length }) does not match 4 * width * height (${ expectedLength }).` );

		}

		const dataTexture = new DataTexture( floatPixels, width, height, RGBAFormat, FloatType );
		const mergedOptions = {
			type: exrOptions && exrOptions.type !== undefined ? exrOptions.type : HalfFloatType,
			...( exrOptions || {} )
		};

		let exrBuffer;

		try {

			exrBuffer = await this._exrExporter.parse( dataTexture, mergedOptions );

		} finally {

			dataTexture.dispose();

		}

		return await this.writeFrameBuffer( aovName, frameIndex, exrBuffer );

	}

	/**
	 * Writes a Cryptomatte JSON manifest into `outDir`.
	 *
	 * Plain objects are serialized deterministically with lexicographically sorted keys.
	 *
	 * @param {(Object|string)} manifestObjectOrJson - Cryptomatte manifest mapping or pre-serialized JSON string.
	 * @param {string} [filename='cryptomatte_manifest.json'] - Target JSON filename inside `outDir`.
	 * @return {Promise<{ filePath: string, filename: string, bytes: number }>} Written manifest metadata.
	 */
	async writeCryptomatteManifest( manifestObjectOrJson, filename = 'cryptomatte_manifest.json' ) {

		const cleanFilename = _validateSegment( filename, 'filename' );
		let jsonText;

		if ( typeof manifestObjectOrJson === 'string' ) {

			jsonText = manifestObjectOrJson;

		} else if ( manifestObjectOrJson !== null && typeof manifestObjectOrJson === 'object' ) {

			if ( Array.isArray( manifestObjectOrJson ) ) {

				jsonText = JSON.stringify( manifestObjectOrJson, null, 2 );

			} else {

				const sorted = {};
				const keys = Object.keys( manifestObjectOrJson ).sort();

				for ( let i = 0; i < keys.length; i ++ ) {

					const key = keys[ i ];
					sorted[ key ] = manifestObjectOrJson[ key ];

				}

				jsonText = JSON.stringify( sorted, null, 2 );

			}

		} else {

			throw new TypeError( 'EXRSequenceWriter.writeCryptomatteManifest: manifestObjectOrJson must be an object or JSON string.' );

		}

		const fsMod = await this._getFs();
		const pathMod = await this._getPath();

		await this._ensureDir( fsMod, this.outDir );

		const filePath = pathMod.join( this.outDir, cleanFilename );
		await fsMod.writeFile( filePath, jsonText, 'utf8' );

		this.cryptomatteManifestPath = filePath;

		return {
			filePath,
			filename: cleanFilename,
			bytes: _textEncoder.encode( jsonText ).byteLength
		};

	}

	/**
	 * Returns aggregate statistics for all EXR frames written by this writer.
	 *
	 * @return {{ outDir: string, totalFiles: number, totalBytes: number, aovs: Object<string, { count: number, bytes: number }> }} Sequence write summary.
	 */
	getSummary() {

		let totalFiles = 0;
		let totalBytes = 0;
		const aovs = {};

		for ( const [ name, stat ] of this._aovStats.entries() ) {

			totalFiles += stat.count;
			totalBytes += stat.bytes;
			aovs[ name ] = { count: stat.count, bytes: stat.bytes };

		}

		return {
			outDir: this.outDir,
			totalFiles,
			totalBytes,
			aovs
		};

	}

}

export { formatFrameFilename, EXRSequenceWriter };
