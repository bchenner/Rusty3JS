import {
	BufferAttribute,
	BufferGeometry,
	Color,
	FileLoader,
	Group,
	LineBasicMaterial,
	LineSegments,
	Loader,
	Matrix4,
	Mesh,
	MeshStandardMaterial,
	SRGBColorSpace
} from 'three';
import { PairTable } from '../utils/FastEdges.js';

// Special surface finish tag types.
// Note: "MATERIAL" tag (e.g. GLITTER, SPECKLE) is not implemented
const FINISH_TYPE_DEFAULT = 0;
const FINISH_TYPE_CHROME = 1;
const FINISH_TYPE_PEARLESCENT = 2;
const FINISH_TYPE_RUBBER = 3;
const FINISH_TYPE_MATTE_METALLIC = 4;
const FINISH_TYPE_METAL = 5;

// State machine to search a subobject path.
// The LDraw standard establishes these various possible subfolders.
const FILE_LOCATION_TRY_PARTS = 0;
const FILE_LOCATION_TRY_P = 1;
const FILE_LOCATION_TRY_MODELS = 2;
const FILE_LOCATION_AS_IS = 3;
const FILE_LOCATION_TRY_RELATIVE = 4;
const FILE_LOCATION_TRY_ABSOLUTE = 5;
const FILE_LOCATION_NOT_FOUND = 6;

const MAIN_COLOUR_CODE = '16';
const MAIN_EDGE_COLOUR_CODE = '24';

const COLOR_SPACE_LDRAW = SRGBColorSpace;

class ConditionalLineSegments extends LineSegments {

	constructor( geometry, material ) {

		super( geometry, material );
		this.isConditionalLine = true;

	}

}

/**
 * Faces, lines or conditional lines in flat arrays. Each takes the same number of points: 2 for a line, 4 for a
 * conditional line, the last two of them control points, and 4 for a face, where a triangle does not use the last one.
 *
 * @private
 */
class ElementList {

	/**
	 * Makes an empty list.
	 *
	 * @param {number} size - The number of points of each element.
	 */
	constructor( size ) {

		this.size = size;
		this.length = 0;
		this.points = new Float64Array( 0 );
		this.corners = []; // how many points each element uses
		this.colorCodes = [];
		this.materials = [];
		this.doubleSided = [];

	}

	/**
	 * Copies the list.
	 *
	 * @return {ElementList} The copy.
	 */
	clone() {

		const list = new ElementList( this.size );
		list.length = this.length;
		list.points = this.points.slice( 0, 3 * this.size * this.length );
		list.corners = this.corners.slice();
		list.colorCodes = this.colorCodes.slice();
		list.materials = this.materials.slice();
		list.doubleSided = this.doubleSided.slice();
		return list;

	}

	/**
	 * Makes room for more elements.
	 *
	 * @param {number} count - How many.
	 */
	reserve( count ) {

		const needed = 3 * this.size * ( this.length + count );

		if ( needed > this.points.length ) {

			const points = new Float64Array( Math.max( needed, 2 * this.points.length ) );
			points.set( this.points );
			this.points = points;

		}

	}

	/**
	 * Adds an element.
	 *
	 * @param {number} corners - How many points it has.
	 * @param {string} colorCode - Its color code.
	 * @param {?Material} material - Its material, if it is known.
	 * @param {boolean} [doubleSided=false] - Whether a face is seen from both sides.
	 * @return {number} The place of its first coordinate in `points`.
	 */
	add( corners, colorCode, material, doubleSided = false ) {

		if ( 3 * this.size * ( this.length + 1 ) > this.points.length ) this.reserve( 8 );

		this.corners.push( corners );
		this.colorCodes.push( colorCode );
		this.materials.push( material );
		this.doubleSided.push( doubleSided );
		return 3 * this.size * this.length ++;

	}

	/**
	 * Adds an element from a line of a file.
	 *
	 * @param {LineParser} lp - The parser, in front of the first coordinate.
	 * @param {number} corners - How many points it has.
	 * @param {string} colorCode - Its color code.
	 * @param {?Material} material - Its material, if it is known.
	 * @param {boolean} [ccw=true] - Whether to keep the order of the points, or to turn it round.
	 * @param {boolean} [doubleSided=false] - Whether a face is seen from both sides.
	 */
	read( lp, corners, colorCode, material, ccw = true, doubleSided = false ) {

		const start = this.add( corners, colorCode, material, doubleSided );

		for ( let i = 0; i < corners; i ++ ) {

			const at = start + 3 * ( ccw ? i : corners - 1 - i );
			this.points[ at ] = parseFloat( lp.getToken() );
			this.points[ at + 1 ] = parseFloat( lp.getToken() );
			this.points[ at + 2 ] = parseFloat( lp.getToken() );

		}

	}

	/**
	 * Adds the elements of a subobject.
	 *
	 * @param {ElementList} list - Its elements.
	 * @param {Matrix4} matrix - Where it is in this object.
	 * @param {boolean} reverse - Whether to turn the order of points round.
	 * @param {string} passthroughCode - The color code that stands for the color of the subobject.
	 * @param {string} colorCode - The color code of the subobject.
	 * @param {Object<string, Material>} materials - The materials of this object.
	 */
	append( list, matrix, reverse, passthroughCode, colorCode, materials ) {

		const from = list.points, to = this.points, stride = 3 * this.size;
		const [ m0, m1, m2, m3, m4, m5, m6, m7, m8, m9, m10, m11, m12, m13, m14, m15 ] = matrix.elements;

		for ( let i = 0, l = list.length; i < l; i ++ ) {

			const code = list.colorCodes[ i ] === passthroughCode ? colorCode : list.colorCodes[ i ];
			const corners = list.corners[ i ];
			const start = this.add( corners, code, list.materials[ i ] || materials[ code ] || null, list.doubleSided[ i ] );

			for ( let j = 0; j < corners; j ++ ) {

				const at = i * stride + 3 * j;
				const target = start + 3 * ( reverse ? corners - 1 - j : j );
				const x = from[ at ], y = from[ at + 1 ], z = from[ at + 2 ];
				const w = 1 / ( m3 * x + m7 * y + m11 * z + m15 );

				to[ target ] = ( m0 * x + m4 * y + m8 * z + m12 ) * w;
				to[ target + 1 ] = ( m1 * x + m5 * y + m9 * z + m13 ) * w;
				to[ target + 2 ] = ( m2 * x + m6 * y + m10 * z + m14 ) * w;

			}

		}

	}

}

function generateFaceNormals( faces ) {

	const points = faces.points;
	const normals = new Float64Array( 3 * faces.length );

	for ( let i = 0, l = faces.length; i < l; i ++ ) {

		const v = 12 * i;
		const ax = points[ v + 3 ] - points[ v ], ay = points[ v + 4 ] - points[ v + 1 ], az = points[ v + 5 ] - points[ v + 2 ];
		const bx = points[ v + 6 ] - points[ v + 3 ], by = points[ v + 7 ] - points[ v + 4 ], bz = points[ v + 8 ] - points[ v + 5 ];
		normals[ 3 * i ] = ay * bz - az * by;
		normals[ 3 * i + 1 ] = az * bx - ax * bz;
		normals[ 3 * i + 2 ] = ax * by - ay * bx;
		normalize( normals, 3 * i );

	}

	return normals;

}

function normalize( vectors, i ) {

	const x = vectors[ i ], y = vectors[ i + 1 ], z = vectors[ i + 2 ];
	const scale = 1 / ( Math.sqrt( x * x + y * y + z * z ) || 1 );
	vectors[ i ] = x * scale;
	vectors[ i + 1 ] = y * scale;
	vectors[ i + 2 ] = z * scale;

}

/**
 * Numbers points, those in the same cell of a grid with the same number.
 *
 * @private
 */
class PointNumbers {

	constructor() {

		this.cells = new Int32Array( 3 * 1024 );
		this.table = new Uint32Array( 4096 ); // the number of a cell + 1
		this.count = 0;

	}

	/**
	 * Returns the number of the cell of a point.
	 *
	 * @param {number} px - The x coordinate.
	 * @param {number} py - The y coordinate.
	 * @param {number} pz - The z coordinate.
	 * @param {boolean} [add=true] - Whether to number a new cell.
	 * @return {number} The number, or - 1 when the cell is new and not added.
	 */
	get( px, py, pz, add = true ) {

		// NOTE: 1e2 is pretty coarse but was chosen to quantize the resulting value because
		// it allows edges to be smoothed as expected (see minifig arms).
		// --
		// And the vector values are initialize multiplied by 1 + 1e-10 to account for floating
		// point errors on vertices along quantization boundaries. Ie after matrix multiplication
		// vertices that should be merged might be set to "1.7" and "1.6999..." meaning they won't
		// get merged. This added epsilon attempts to push these error values to the same quantized
		// value for the sake of hashing. See "AT-ST mini" dishes. See mrdoob/three#23169.

		const hashMultiplier = ( 1 + 1e-10 ) * 1e2;
		const x = ~ ~ ( px * hashMultiplier );
		const y = ~ ~ ( py * hashMultiplier );
		const z = ~ ~ ( pz * hashMultiplier );

		const cells = this.cells, table = this.table, mask = table.length - 1;
		let slot = hashCell( x, y, z ) & mask;

		while ( table[ slot ] !== 0 ) {

			const cell = 3 * ( table[ slot ] - 1 );
			if ( cells[ cell ] === x && cells[ cell + 1 ] === y && cells[ cell + 2 ] === z ) return table[ slot ] - 1;
			slot = slot + 1 & mask;

		}

		if ( add === false ) return - 1;

		if ( 3 * this.count === cells.length ) {

			this._grow();
			return this.get( px, py, pz );

		}

		cells[ 3 * this.count ] = x;
		cells[ 3 * this.count + 1 ] = y;
		cells[ 3 * this.count + 2 ] = z;
		table[ slot ] = ++ this.count;

		return this.count - 1;

	}

	/**
	 * Makes room for four times as many cells.
	 *
	 * @private
	 */
	_grow() {

		const cells = new Int32Array( 4 * this.cells.length ), table = new Uint32Array( 4 * this.table.length ), mask = table.length - 1;
		cells.set( this.cells );

		for ( let i = 0; i < this.count; i ++ ) {

			let slot = hashCell( cells[ 3 * i ], cells[ 3 * i + 1 ], cells[ 3 * i + 2 ] ) & mask;
			while ( table[ slot ] !== 0 ) slot = slot + 1 & mask;
			table[ slot ] = i + 1;

		}

		this.cells = cells;
		this.table = table;

	}

}

function hashCell( x, y, z ) {

	const hash = Math.imul( x, 0x9e3779b1 ) ^ Math.imul( y, 0x85ebca77 ) ^ Math.imul( z, 0xc2b2ae3d );
	return hash ^ hash >>> 15;

}

const _ray = new Float64Array( 6 );

// converts the line between two points to a ray with a normalized direction and origin of 0, 0, 0 projected
// onto the original line.
function toNormalizedRay( points, v0, v1 ) {

	_ray[ 3 ] = points[ v1 ] - points[ v0 ];
	_ray[ 4 ] = points[ v1 + 1 ] - points[ v0 + 1 ];
	_ray[ 5 ] = points[ v1 + 2 ] - points[ v0 + 2 ];
	normalize( _ray, 3 );

	const scalar = dot( _ray, 3, points, v0 );
	_ray[ 0 ] = points[ v0 ] + _ray[ 3 ] * - scalar;
	_ray[ 1 ] = points[ v0 + 1 ] + _ray[ 4 ] * - scalar;
	_ray[ 2 ] = points[ v0 + 2 ] + _ray[ 5 ] * - scalar;

	return _ray;

}

function dot( a, i, b, j ) {

	return a[ i ] * b[ j ] + a[ i + 1 ] * b[ j + 1 ] + a[ i + 2 ] * b[ j + 2 ];

}

// Returns the normals of the four corners of all faces.
function smoothNormals( faces, faceNormals, lineSegments, checkSubSegments = false ) {

	const faceCount = faces.length;
	const points = faces.points;
	const linePoints = lineSegments.points;
	const numbers = new PointNumbers();
	const cornerPoints = new Uint32Array( 4 * faceCount );

	// The edges between two points, those of faces and lines, one for each direction
	const edges = new PairTable( 4 * faceCount + 2 * lineSegments.length );

	const hardEdgeRays = checkSubSegments ? new PairTable( 2 * lineSegments.length ) : null;
	const rayInfos = [];

	// Save the list of hard edges
	for ( let i = 0, l = lineSegments.length; i < l; i ++ ) {

		const v0 = 6 * i, v1 = v0 + 3;
		const p0 = numbers.get( linePoints[ v0 ], linePoints[ v0 + 1 ], linePoints[ v0 + 2 ] );
		const p1 = numbers.get( linePoints[ v1 ], linePoints[ v1 + 1 ], linePoints[ v1 + 2 ] );
		edges.number( p0, p1 );
		edges.number( p1, p0 );

		// only generate the hard edge ray map if we're checking subsegments because it's more expensive to check
		// and requires more memory.
		if ( checkSubSegments ) {

			// add both ray directions to the map
			const number = numberRay( toNormalizedRay( linePoints, v0, v1 ) );

			if ( rayInfos[ number ] === undefined ) {

				const ray = toNormalizedRay( linePoints, v1, v0 );
				rayInfos[ number ] = rayInfos[ numberRay( ray ) ] = { direction: ray.slice( 3 ), distances: [] };

			}

			// store both segments ends in min, max order in the distances array to check if a face edge is a
			// subsegment later.
			const { direction, distances } = rayInfos[ number ];
			const d0 = dot( direction, 0, linePoints, v0 );
			const d1 = dot( direction, 0, linePoints, v1 );
			if ( d0 > d1 ) distances.push( d1, d0 );
			else distances.push( d0, d1 );

		}

	}

	function numberRay( ray ) {

		return hardEdgeRays.number( numbers.get( ray[ 0 ], ray[ 1 ], ray[ 2 ] ), numbers.get( ray[ 3 ], ray[ 4 ], ray[ 5 ] ) );

	}

	// Whether the edge of a face is a subsegment of a line edge, meaning the edge will have "hard" normals
	function isSubSegment( v0, v1 ) {

		const ray = toNormalizedRay( points, v0, v1 );
		const p0 = numbers.get( ray[ 0 ], ray[ 1 ], ray[ 2 ], false );
		const p1 = p0 === - 1 ? - 1 : numbers.get( ray[ 3 ], ray[ 4 ], ray[ 5 ], false );
		const number = p1 === - 1 ? 0 : hardEdgeRays.values[ hardEdgeRays.find( p0, p1 ) ];
		if ( number === 0 ) return false;

		const { direction, distances } = rayInfos[ number - 1 ];
		let d0 = dot( direction, 0, points, v0 );
		let d1 = dot( direction, 0, points, v1 );
		if ( d0 > d1 ) [ d0, d1 ] = [ d1, d0 ];

		for ( let i = 0, l = distances.length; i < l; i += 2 ) {

			if ( d0 >= distances[ i ] && d1 <= distances[ i + 1 ] ) return true;

		}

		return false;

	}

	const hardEdgeCount = edges.count;

	// The corner where each half edge starts + 1, or 0 for a hard edge and one that has been visited. When several
	// faces have the same half edge, the last one counts.
	const halfEdges = new Uint32Array( hardEdgeCount + 4 * faceCount );

	// track the half edges associated with each triangle
	for ( let i = 0; i < faceCount; i ++ ) {

		const start = 4 * i;
		const end = start + faces.corners[ i ];

		for ( let corner = start; corner < end; corner ++ ) {

			cornerPoints[ corner ] = numbers.get( points[ 3 * corner ], points[ 3 * corner + 1 ], points[ 3 * corner + 2 ] );

		}

		for ( let corner = start; corner < end; corner ++ ) {

			const next = corner + 1 < end ? corner + 1 : start;

			// don't add the triangle if the edge is supposed to be hard
			const place = edges.find( cornerPoints[ corner ], cornerPoints[ next ] );
			if ( edges.values[ place ] !== 0 && edges.values[ place ] <= hardEdgeCount ) continue;

			// if checking subsegments then check to see if this edge lies on a hard edge ray and whether its within any ray bounds
			if ( checkSubSegments && isSubSegment( 3 * corner, 3 * next ) ) continue;

			halfEdges[ edges.number( cornerPoints[ corner ], cornerPoints[ next ] ) ] = corner + 1;

		}

	}

	// Corners share normals, and shared normals that meet become one: cornerNormals has the shared normal of a corner + 1,
	// sharedNormals the vector of that normal.
	const cornerNormals = new Uint32Array( 4 * faceCount );
	const sharedNormals = [];
	const normals = new Float64Array( 12 * faceCount );

	function addNormal( shared, vectors, i ) {

		const n = 3 * sharedNormals[ shared - 1 ];
		normals[ n ] += vectors[ i ];
		normals[ n + 1 ] += vectors[ i + 1 ];
		normals[ n + 2 ] += vectors[ i + 2 ];

	}

	function share( corner, other ) {

		if (
			cornerNormals[ corner ] !== 0 && cornerNormals[ other ] !== 0 &&
			cornerNormals[ corner ] !== cornerNormals[ other ]
		) {

			addNormal( cornerNormals[ other ], normals, 3 * sharedNormals[ cornerNormals[ corner ] - 1 ] );
			sharedNormals[ cornerNormals[ corner ] - 1 ] = sharedNormals[ cornerNormals[ other ] - 1 ];

		}

		// it's possible to encounter an edge of a triangle that has already been traversed meaning
		// both edges already have different normals defined and shared. To work around this there is
		// a list of shared normals, so when those edges are merged the normals can be updated everywhere.
		const shared = cornerNormals[ corner ] || cornerNormals[ other ] || sharedNormals.push( sharedNormals.length );

		if ( cornerNormals[ corner ] === 0 ) {

			cornerNormals[ corner ] = shared;
			addNormal( shared, faceNormals, 3 * ( corner >> 2 ) );

		}

		if ( cornerNormals[ other ] === 0 ) {

			cornerNormals[ other ] = shared;
			addNormal( shared, faceNormals, 3 * ( other >> 2 ) );

		}

	}

	// Iterate until we've tried to connect all faces to share normals
	const queue = [];
	for ( let i = hardEdgeCount, l = edges.count; i < l; i ++ ) {

		if ( halfEdges[ i ] === 0 ) continue;

		// Exhaustively find all connected faces
		queue.push( halfEdges[ i ] - 1 >> 2 );
		while ( queue.length > 0 ) {

			const face = queue.pop();
			const start = 4 * face;
			const end = start + faces.corners[ face ];

			// Check if any edge is connected to another triangle edge
			for ( let corner = start; corner < end; corner ++ ) {

				const next = corner + 1 < end ? corner + 1 : start;
				const p0 = cornerPoints[ corner ];
				const p1 = cornerPoints[ next ];

				// delete this triangle from the list so it won't be found again
				const number = edges.values[ edges.find( p0, p1 ) ];
				if ( number !== 0 ) halfEdges[ number - 1 ] = 0;

				const reverse = edges.values[ edges.find( p1, p0 ) ];
				if ( reverse === 0 || halfEdges[ reverse - 1 ] === 0 ) continue;

				const other = halfEdges[ reverse - 1 ] - 1;
				const otherFace = other >> 2;

				// NOTE: If the angle between faces is > 67.5 degrees then assume it's
				// hard edge. There are some cases where the line segments do not line up exactly
				// with or span multiple triangle edges (see Lunar Vehicle wheels).
				if ( Math.abs( dot( faceNormals, 3 * otherFace, faceNormals, 3 * face ) ) < 0.25 ) {

					continue;

				}

				// Visit the other face, and don't find it again.
				queue.push( otherFace );
				halfEdges[ reverse - 1 ] = 0;

				// share the first normal, then the second one
				share( corner, ( other & 3 ) + 1 < faces.corners[ otherFace ] ? other + 1 : 4 * otherFace );
				share( next, other );

			}

		}

	}

	// The normals of each face have been added up so now we average them by normalizing the vector.
	for ( let i = 0, l = sharedNormals.length; i < l; i ++ ) {

		normalize( normals, 3 * i );

	}

	const result = new Float64Array( 12 * faceCount );
	for ( let i = 0, l = 4 * faceCount; i < l; i ++ ) {

		const shared = cornerNormals[ i ];
		const from = shared !== 0 ? normals : faceNormals;
		const n = shared !== 0 ? 3 * sharedNormals[ shared - 1 ] : 3 * ( i >> 2 );
		result[ 3 * i ] = from[ n ];
		result[ 3 * i + 1 ] = from[ n + 1 ];
		result[ 3 * i + 2 ] = from[ n + 2 ];

	}

	return result;

}

function isPartType( type ) {

	return type === 'Part' || type === 'Unofficial_Part';

}

function isPrimitiveType( type ) {

	return /primitive/i.test( type ) || type === 'Subpart';

}

class LineParser {

	constructor( line, lineNumber ) {

		this.line = line;
		this.lineLength = line.length;
		this.currentCharIndex = 0;
		this.currentChar = ' ';
		this.lineNumber = lineNumber;

	}

	seekNonSpace() {

		while ( this.currentCharIndex < this.lineLength ) {

			this.currentChar = this.line.charAt( this.currentCharIndex );

			if ( this.currentChar !== ' ' && this.currentChar !== '\t' ) {

				return;

			}

			this.currentCharIndex ++;

		}

	}

	getToken() {

		const pos0 = this.currentCharIndex ++;

		// Seek space
		while ( this.currentCharIndex < this.lineLength ) {

			this.currentChar = this.line.charAt( this.currentCharIndex );

			if ( this.currentChar === ' ' || this.currentChar === '\t' ) {

				break;

			}

			this.currentCharIndex ++;

		}

		const pos1 = this.currentCharIndex;

		this.seekNonSpace();

		return this.line.substring( pos0, pos1 );

	}

	getRemainingString() {

		return this.line.substring( this.currentCharIndex, this.lineLength );

	}

	isAtTheEnd() {

		return this.currentCharIndex >= this.lineLength;

	}

	setToEnd() {

		this.currentCharIndex = this.lineLength;

	}

	getLineNumberString() {

		return this.lineNumber >= 0 ? ' at line ' + this.lineNumber : '';

	}

}

// Fetches and parses an intermediate representation of LDraw parts files.
class LDrawParsedCache {

	constructor( loader ) {

		this.loader = loader;
		this._cache = new Map();

	}

	cloneResult( original ) {

		const result = {};

		// the elements of subobjects are added to those of the piece, so these lists must be cloned.
		const isChanged = original.subobjects.length > 0;
		result.faces = isChanged ? original.faces.clone() : original.faces;
		result.conditionalSegments = isChanged ? original.conditionalSegments.clone() : original.conditionalSegments;
		result.lineSegments = isChanged ? original.lineSegments.clone() : original.lineSegments;

		// none if this is subsequently modified
		result.type = original.type;
		result.category = original.category;
		result.keywords = original.keywords;
		result.author = original.author;
		result.subobjects = original.subobjects;
		result.fileName = original.fileName;
		result.totalFaces = original.totalFaces;
		result.startingBuildingStep = original.startingBuildingStep;
		result.materials = original.materials;
		result.group = null;
		return result;

	}

	async fetchData( fileName ) {

		let triedLowerCase = false;
		let locationState = FILE_LOCATION_TRY_PARTS;
		while ( locationState !== FILE_LOCATION_NOT_FOUND ) {

			let subobjectURL = fileName;
			switch ( locationState ) {

				case FILE_LOCATION_AS_IS:
					locationState = locationState + 1;
					break;

				case FILE_LOCATION_TRY_PARTS:
					subobjectURL = 'parts/' + subobjectURL;
					locationState = locationState + 1;
					break;

				case FILE_LOCATION_TRY_P:
					subobjectURL = 'p/' + subobjectURL;
					locationState = locationState + 1;
					break;

				case FILE_LOCATION_TRY_MODELS:
					subobjectURL = 'models/' + subobjectURL;
					locationState = locationState + 1;
					break;

				case FILE_LOCATION_TRY_RELATIVE:
					subobjectURL = fileName.substring( 0, fileName.lastIndexOf( '/' ) + 1 ) + subobjectURL;
					locationState = locationState + 1;
					break;

				case FILE_LOCATION_TRY_ABSOLUTE:

					if ( triedLowerCase ) {

						// Try absolute path
						locationState = FILE_LOCATION_NOT_FOUND;

					} else {

						// Next attempt is lower case
						fileName = fileName.toLowerCase();
						subobjectURL = fileName;
						triedLowerCase = true;
						locationState = FILE_LOCATION_TRY_PARTS;

					}

					break;

			}

			const loader = this.loader;
			const fileLoader = new FileLoader( loader.manager );
			fileLoader.setPriority( loader.priority );
			fileLoader.setCache( loader.cache );
			fileLoader.setPath( loader.partsLibraryPath );
			fileLoader.setRequestHeader( loader.requestHeader );
			fileLoader.setWithCredentials( loader.withCredentials );

			try {

				const text = await fileLoader.loadAsync( subobjectURL );
				return text;

			} catch ( _ ) {

				continue;

			}

		}

		throw new Error( 'THREE.LDrawLoader: Subobject "' + fileName + '" could not be loaded.' );

	}

	parse( text, fileName = null ) {

		const loader = this.loader;

		// final results
		const faces = new ElementList( 4 );
		const lineSegments = new ElementList( 2 );
		const conditionalSegments = new ElementList( 4 );
		const subobjects = [];
		const materials = {};

		const getLocalMaterial = colorCode => {

			return materials[ colorCode ] || null;

		};

		let type = 'Model';
		let category = null;
		let keywords = null;
		let author = null;
		let totalFaces = 0;

		// split into lines
		if ( text.indexOf( '\r\n' ) !== - 1 ) {

			// This is faster than String.split with regex that splits on both
			text = text.replace( /\r\n/g, '\n' );

		}

		const lines = text.split( '\n' );
		const numLines = lines.length;

		let parsingEmbeddedFiles = false;
		let currentEmbeddedFileName = null;
		let currentEmbeddedText = null;

		let bfcCertified = false;
		let bfcCCW = true;
		let bfcInverted = false;
		let bfcCull = true;

		let startingBuildingStep = false;

		// Parse all line commands
		for ( let lineIndex = 0; lineIndex < numLines; lineIndex ++ ) {

			const line = lines[ lineIndex ];

			if ( line.length === 0 ) continue;

			if ( parsingEmbeddedFiles ) {

				if ( line.startsWith( '0 FILE ' ) ) {

					// Save previous embedded file in the cache
					this.setData( currentEmbeddedFileName, currentEmbeddedText );

					// New embedded text file
					currentEmbeddedFileName = line.substring( 7 );
					currentEmbeddedText = '';

				} else {

					currentEmbeddedText += line + '\n';

				}

				continue;

			}

			const lp = new LineParser( line, lineIndex + 1 );
			lp.seekNonSpace();

			if ( lp.isAtTheEnd() ) {

				// Empty line
				continue;

			}

			// Parse the line type
			const lineType = lp.getToken();

			let material;
			let colorCode;
			let doubleSided;

			switch ( lineType ) {

				// Line type 0: Comment or META
				case '0':

					// Parse meta directive
					const meta = lp.getToken();

					if ( meta ) {

						switch ( meta ) {

							case '!LDRAW_ORG':

								type = lp.getToken();
								break;

							case '!COLOUR':

								material = loader.parseColorMetaDirective( lp );
								if ( material ) {

									materials[ material.userData.code ] = material;

								}	else {

									console.warn( 'LDrawLoader: Error parsing material' + lp.getLineNumberString() );

								}

								break;

							case '!CATEGORY':

								category = lp.getToken();
								break;

							case '!KEYWORDS':

								const newKeywords = lp.getRemainingString().split( ',' );
								if ( newKeywords.length > 0 ) {

									if ( ! keywords ) {

										keywords = [];

									}

									newKeywords.forEach( function ( keyword ) {

										keywords.push( keyword.trim() );

									} );

								}

								break;

							case 'FILE':

								if ( lineIndex > 0 ) {

									// Start embedded text files parsing
									parsingEmbeddedFiles = true;
									currentEmbeddedFileName = lp.getRemainingString();
									currentEmbeddedText = '';

									bfcCertified = false;
									bfcCCW = true;

								}

								break;

							case 'BFC':

								// Changes to the backface culling state
								while ( ! lp.isAtTheEnd() ) {

									const token = lp.getToken();

									switch ( token ) {

										case 'CERTIFY':
										case 'NOCERTIFY':

											bfcCertified = token === 'CERTIFY';
											bfcCCW = true;

											break;

										case 'CW':
										case 'CCW':

											bfcCCW = token === 'CCW';

											break;

										case 'INVERTNEXT':

											bfcInverted = true;

											break;

										case 'CLIP':
										case 'NOCLIP':

											bfcCull = token === 'CLIP';

											break;

										default:

											console.warn( 'THREE.LDrawLoader: BFC directive "' + token + '" is unknown.' );

											break;

									}

								}

								break;

							case 'STEP':

								startingBuildingStep = true;

								break;

							case 'Author:':

								author = lp.getToken();

								break;

							default:
								// Other meta directives are not implemented
								break;

						}

					}

					break;

					// Line type 1: Sub-object file
				case '1':

					colorCode = lp.getToken();
					material = getLocalMaterial( colorCode );

					const posX = parseFloat( lp.getToken() );
					const posY = parseFloat( lp.getToken() );
					const posZ = parseFloat( lp.getToken() );
					const m0 = parseFloat( lp.getToken() );
					const m1 = parseFloat( lp.getToken() );
					const m2 = parseFloat( lp.getToken() );
					const m3 = parseFloat( lp.getToken() );
					const m4 = parseFloat( lp.getToken() );
					const m5 = parseFloat( lp.getToken() );
					const m6 = parseFloat( lp.getToken() );
					const m7 = parseFloat( lp.getToken() );
					const m8 = parseFloat( lp.getToken() );

					const matrix = new Matrix4().set(
						m0, m1, m2, posX,
						m3, m4, m5, posY,
						m6, m7, m8, posZ,
						0, 0, 0, 1
					);

					let fileName = lp.getRemainingString().trim().replace( /\\/g, '/' );

					if ( loader.fileMap[ fileName ] ) {

						// Found the subobject path in the preloaded file path map
						fileName = loader.fileMap[ fileName ];

					} else {

						// Standardized subfolders
						if ( fileName.startsWith( 's/' ) ) {

							fileName = 'parts/' + fileName;

						} else if ( fileName.startsWith( '48/' ) ) {

							fileName = 'p/' + fileName;

						}

					}

					subobjects.push( {
						material: material,
						colorCode: colorCode,
						matrix: matrix,
						fileName: fileName,
						inverted: bfcInverted,
						startingBuildingStep: startingBuildingStep
					} );

					startingBuildingStep = false;
					bfcInverted = false;

					break;

					// Line type 2: Line segment
				case '2':

					colorCode = lp.getToken();
					material = getLocalMaterial( colorCode );
					lineSegments.read( lp, 2, colorCode, material );

					break;

					// Line type 5: Conditional Line segment
				case '5':

					colorCode = lp.getToken();
					material = getLocalMaterial( colorCode );
					conditionalSegments.read( lp, 4, colorCode, material );

					break;

					// Line type 3: Triangle
				case '3':

					colorCode = lp.getToken();
					material = getLocalMaterial( colorCode );
					doubleSided = ! bfcCertified || ! bfcCull;
					faces.read( lp, 3, colorCode, material, bfcCCW, doubleSided );
					totalFaces += doubleSided ? 2 : 1;

					break;

					// Line type 4: Quadrilateral
				case '4':

					colorCode = lp.getToken();
					material = getLocalMaterial( colorCode );
					doubleSided = ! bfcCertified || ! bfcCull;
					faces.read( lp, 4, colorCode, material, bfcCCW, doubleSided );
					totalFaces += doubleSided ? 4 : 2;

					break;

				default:
					throw new Error( 'THREE.LDrawLoader: Unknown line type "' + lineType + '"' + lp.getLineNumberString() + '.' );

			}

		}

		if ( parsingEmbeddedFiles ) {

			this.setData( currentEmbeddedFileName, currentEmbeddedText );

		}

		return {
			faces,
			conditionalSegments,
			lineSegments,
			type,
			category,
			keywords,
			author,
			subobjects,
			totalFaces,
			startingBuildingStep,
			materials,
			fileName,
			group: null
		};

	}

	// returns an (optionally cloned) instance of the data
	getData( fileName, clone = true ) {

		const key = fileName.toLowerCase();
		const result = this._cache.get( key );
		if ( result === null || result instanceof Promise ) {

			return null;

		}

		if ( clone ) {

			return this.cloneResult( result );

		} else {

			return result;

		}

	}

	// kicks off a fetch and parse of the requested data if it hasn't already been loaded. Returns when
	// the data is ready to use and can be retrieved synchronously with "getData".
	async ensureDataLoaded( fileName ) {

		const key = fileName.toLowerCase();
		if ( this._cache.has( key ) === false ) {

			// replace the promise with a copy of the parsed data for immediate processing
			this._cache.set( key, this.fetchData( fileName ).then( text => {

				const info = this.parse( text, fileName );
				this._cache.set( key, info );
				return info;

			} ) );

		}

		await this._cache.get( key );

	}

	// sets the data in the cache from parsed data
	setData( fileName, text ) {

		const key = fileName.toLowerCase();
		this._cache.set( key, this.parse( text, fileName ) );

	}

}

// Class used to parse and build LDraw parts as three.js objects and cache them if they're a "Part" type.
class LDrawPartsGeometryCache {

	constructor( loader ) {

		this.loader = loader;
		this.parseCache = new LDrawParsedCache( loader );
		this._cache = new Map();

	}

	// Convert the given file information into a mesh by processing subobjects.
	async processIntoMesh( info ) {

		const loader = this.loader;
		const parseCache = this.parseCache;
		const faceMaterials = new Set(); // to see if we need to use the normal smooth slow path for hard edges.

		// Returns the group of a part. Most subobjects are primitives without objects of their own and never get one.
		const getGroup = ( info ) => {

			if ( info.group === null ) {

				const group = new Group();
				group.userData.category = info.category;
				group.userData.keywords = info.keywords;
				group.userData.author = info.author;
				group.userData.type = info.type;
				group.userData.fileName = info.fileName;
				info.group = group;

			}

			return info.group;

		};

		// Processes the part subobject information to load child parts and merge geometry onto part
		// piece object.
		const processInfoSubobjects = async ( info, subobject = null ) => {

			const subobjects = info.subobjects;
			const promises = [];

			// Trigger load of all subobjects. If a subobject isn't a primitive then load it as a separate
			// group which lets instruction steps apply correctly.
			for ( let i = 0, l = subobjects.length; i < l; i ++ ) {

				const subobject = subobjects[ i ];
				const promise = parseCache.ensureDataLoaded( subobject.fileName ).then( () => {

					const subobjectInfo = parseCache.getData( subobject.fileName, false );
					if ( ! isPrimitiveType( subobjectInfo.type ) ) {

						return this.loadModel( subobject.fileName ).catch( error => {

							console.warn( error );
							return null;

						} );

					}

					return processInfoSubobjects( parseCache.getData( subobject.fileName ), subobject );

				} );

				promises.push( promise );

			}

			const subobjectInfos = await Promise.all( promises );
			for ( const key of [ 'faces', 'lineSegments', 'conditionalSegments' ] ) {

				info[ key ].reserve( subobjectInfos.reduce( ( sum, subobjectInfo ) => sum + ( subobjectInfo?.[ key ]?.length || 0 ), 0 ) );

			}

			for ( let i = 0, l = subobjectInfos.length; i < l; i ++ ) {

				const subobject = info.subobjects[ i ];
				const subobjectInfo = subobjectInfos[ i ];

				if ( subobjectInfo === null ) {

					// the subobject failed to load
					continue;

				}

				// if the subobject was loaded as a separate group then apply the parent scopes materials
				if ( subobjectInfo.isGroup ) {

					const subobjectGroup = subobjectInfo;
					subobject.matrix.decompose( subobjectGroup.position, subobjectGroup.quaternion, subobjectGroup.scale );
					subobjectGroup.userData.startingBuildingStep = subobject.startingBuildingStep;
					subobjectGroup.name = subobject.fileName;

					loader.applyMaterialsToMesh( subobjectGroup, subobject.colorCode, info.materials );
					subobjectGroup.userData.colorCode = subobject.colorCode;

					getGroup( info ).add( subobjectGroup );
					continue;

				}

				// add the subobject group if it has children in case it has both children and primitives
				if ( subobjectInfo.group !== null ) {

					getGroup( info ).add( subobjectInfo.group );

				}

				// transform the primitives into the local space of the parent piece and append them to
				// to the parent primitives list.
				const { matrix, inverted, colorCode } = subobject;
				const { faces, lineSegments, conditionalSegments } = subobjectInfo;

				const lineColorCode = colorCode === MAIN_COLOUR_CODE ? MAIN_EDGE_COLOUR_CODE : colorCode;
				info.lineSegments.append( lineSegments, matrix, false, MAIN_EDGE_COLOUR_CODE, lineColorCode, info.materials );
				info.conditionalSegments.append( conditionalSegments, matrix, false, MAIN_EDGE_COLOUR_CODE, lineColorCode, info.materials );

				// If the scale of the object is negated then the triangle winding order
				// needs to be flipped.
				const start = info.faces.length;
				const matrixScaleInverted = matrix.determinant() < 0;
				info.faces.append( faces, matrix, matrixScaleInverted !== inverted, MAIN_COLOUR_CODE, colorCode, info.materials );
				for ( let i = start, l = info.faces.length; i < l; i ++ ) faceMaterials.add( info.faces.colorCodes[ i ] );

				info.totalFaces += subobjectInfo.totalFaces;

			}

			// Apply the parent subobjects pass through material code to this object. This is done several times due
			// to material scoping.
			if ( subobject && info.group !== null ) {

				loader.applyMaterialsToMesh( info.group, subobject.colorCode, info.materials );
				info.group.userData.colorCode = subobject.colorCode;

			}

			return info;

		};

		await processInfoSubobjects( info );

		const faceNormals = generateFaceNormals( info.faces );
		let normals = null;

		if ( loader.smoothNormals ) {

			const checkSubSegments = faceMaterials.size > 1;
			normals = smoothNormals( info.faces, faceNormals, info.lineSegments, checkSubSegments );

		}

		// Add the primitive objects and metadata.
		const group = getGroup( info );
		if ( info.faces.length > 0 ) {

			group.add( createObject( this.loader, info.faces, 3, false, info.totalFaces, faceNormals, normals ) );

		}

		if ( info.lineSegments.length > 0 ) {

			group.add( createObject( this.loader, info.lineSegments, 2 ) );

		}

		if ( info.conditionalSegments.length > 0 ) {

			group.add( createObject( this.loader, info.conditionalSegments, 2, true ) );

		}

		return group;

	}

	hasCachedModel( fileName ) {

		return fileName !== null && this._cache.has( fileName.toLowerCase() );

	}

	async getCachedModel( fileName ) {

		if ( fileName !== null && this.hasCachedModel( fileName ) ) {

			const key = fileName.toLowerCase();
			const group = await this._cache.get( key );
			return group.clone();

		} else {

			return null;

		}

	}

	// Loads and parses the model with the given file name. Returns a cached copy if available.
	async loadModel( fileName ) {

		const parseCache = this.parseCache;
		const key = fileName.toLowerCase();
		if ( this.hasCachedModel( fileName ) ) {

			// Return cached model if available.
			return this.getCachedModel( fileName );

		} else {

			// Otherwise parse a new model.
			// Ensure the file data is loaded and pre parsed.
			await parseCache.ensureDataLoaded( fileName );

			const info = parseCache.getData( fileName );
			const promise = this.processIntoMesh( info );

			// Now that the file has loaded it's possible that another part parse has been waiting in parallel
			// so check the cache again to see if it's been added since the last async operation so we don't
			// do unnecessary work.
			if ( this.hasCachedModel( fileName ) ) {

				return this.getCachedModel( fileName );

			}

			// Cache object if it's a part so it can be reused later.
			if ( isPartType( info.type ) ) {

				this._cache.set( key, promise );

			}

			// return a copy
			const group = await promise;
			return group.clone();

		}

	}

	// parses the given model text into a renderable object. Returns cached copy if available.
	async parseModel( text ) {

		const parseCache = this.parseCache;
		const info = parseCache.parse( text );
		if ( isPartType( info.type ) && this.hasCachedModel( info.fileName ) ) {

			return this.getCachedModel( info.fileName );

		}

		return this.processIntoMesh( info );

	}

}

// Returns the elements ordered by color code.
function sortByMaterial( elements ) {

	const { colorCodes } = elements;
	const lists = new Map();

	for ( let i = 0, l = elements.length; i < l; i ++ ) {

		const list = lists.get( colorCodes[ i ] );
		if ( list !== undefined ) list.push( i );
		else lists.set( colorCodes[ i ], [ i ] );

	}

	return [ ...lists.keys() ].sort().flatMap( ( colorCode ) => lists.get( colorCode ) );

}

// The corners of a line, of a triangle and of the two triangles of a quad
const LINE_CORNERS = [ 0, 1 ];
const TRIANGLE_CORNERS = [ 0, 1, 2 ];
const QUAD_CORNERS = [ 0, 1, 2, 0, 2, 3 ];

function createObject( loader, elements, elementSize, isConditionalSegments = false, totalElements = elements.length, faceNormals = null, cornerNormals = null ) {

	// Creates a LineSegments (elementSize = 2) or a Mesh (elementSize = 3 )
	// With per face / segment material, implemented with mesh groups and materials array

	// Sort the faces or line segments by color code to make later the mesh groups
	const order = sortByMaterial( elements );

	const { points, size } = elements;
	const positions = new Float32Array( elementSize * totalElements * 3 );
	const normals = elementSize === 3 ? new Float32Array( elementSize * totalElements * 3 ) : null;
	const materials = [];

	const bufferGeometry = new BufferGeometry();
	let prevMaterial = null;
	let index0 = 0;
	let numGroupVerts = 0;
	let offset = 0;

	for ( let iElem = 0, nElem = order.length; iElem < nElem; iElem ++ ) {

		const elem = order[ iElem ];
		const colorCode = elements.colorCodes[ elem ];
		const corners = elementSize === 2 ? LINE_CORNERS : elements.corners[ elem ] === 4 ? QUAD_CORNERS : TRIANGLE_CORNERS;

		const sideCount = elementSize === 3 && elements.doubleSided[ elem ] ? 2 : 1;
		const sideVertCount = corners.length;
		const totalVertCount = sideVertCount * sideCount;

		for ( let s = 0; s < sideCount; s ++ ) {

			// front side: original order; back side: reversed winding, with the normals in the other direction
			const sign = s === 0 ? 1 : - 1;

			for ( let j = 0; j < sideVertCount; j ++ ) {

				const corner = corners[ s === 0 ? j : sideVertCount - 1 - j ];
				const v = 3 * ( elem * size + corner );
				const index = offset + ( s * sideVertCount + j ) * 3;
				positions[ index ] = points[ v ];
				positions[ index + 1 ] = points[ v + 1 ];
				positions[ index + 2 ] = points[ v + 2 ];

				if ( normals !== null ) {

					const from = cornerNormals || faceNormals;
					const n = cornerNormals !== null ? v : 3 * elem;
					normals[ index ] = sign * from[ n ];
					normals[ index + 1 ] = sign * from[ n + 1 ];
					normals[ index + 2 ] = sign * from[ n + 2 ];

				}

			}

		}

		if ( prevMaterial !== colorCode ) {

			if ( prevMaterial !== null ) {

				bufferGeometry.addGroup( index0, numGroupVerts, materials.length - 1 );

			}

			const material = elements.materials[ elem ];

			if ( material !== null ) {

				if ( elementSize === 3 ) {

					materials.push( material );

				} else if ( elementSize === 2 ) {

					if ( isConditionalSegments ) {

						const edgeMaterial = loader.edgeMaterialCache.get( material );

						materials.push( loader.conditionalEdgeMaterialCache.get( edgeMaterial ) );

					} else {

						materials.push( loader.edgeMaterialCache.get( material ) );

					}

				}

			} else {

				// If a material has not been made available yet then keep the color code string in the material array
				// to save the spot for the material once a parent scopes materials are being applied to the object.
				materials.push( colorCode );

			}

			prevMaterial = colorCode;
			index0 = offset / 3;
			numGroupVerts = totalVertCount;

		} else {

			numGroupVerts += totalVertCount;

		}

		offset += 3 * totalVertCount;

	}

	if ( numGroupVerts > 0 ) {

		bufferGeometry.addGroup( index0, numGroupVerts, materials.length - 1 );

	}

	bufferGeometry.setAttribute( 'position', new BufferAttribute( positions, 3 ) );

	if ( normals !== null ) {

		bufferGeometry.setAttribute( 'normal', new BufferAttribute( normals, 3 ) );

	}

	let object3d = null;

	if ( elementSize === 2 ) {

		if ( isConditionalSegments ) {

			object3d = new ConditionalLineSegments( bufferGeometry, materials.length === 1 ? materials[ 0 ] : materials );

		} else {

			object3d = new LineSegments( bufferGeometry, materials.length === 1 ? materials[ 0 ] : materials );

		}

	} else if ( elementSize === 3 ) {

		object3d = new Mesh( bufferGeometry, materials.length === 1 ? materials[ 0 ] : materials );

	}

	if ( isConditionalSegments ) {

		object3d.isConditionalLine = true;

		const controlArray0 = new Float32Array( elements.length * 3 * 2 );
		const controlArray1 = new Float32Array( elements.length * 3 * 2 );
		const directionArray = new Float32Array( elements.length * 3 * 2 );
		for ( let i = 0, l = order.length; i < l; i ++ ) {

			const v = 12 * order[ i ];
			const index = i * 3 * 2;

			for ( let j = 0; j < 6; j ++ ) {

				const axis = j % 3;
				controlArray0[ index + j ] = points[ v + 6 + axis ];
				controlArray1[ index + j ] = points[ v + 9 + axis ];
				directionArray[ index + j ] = points[ v + 3 + axis ] - points[ v + axis ];

			}

		}

		bufferGeometry.setAttribute( 'control0', new BufferAttribute( controlArray0, 3, false ) );
		bufferGeometry.setAttribute( 'control1', new BufferAttribute( controlArray1, 3, false ) );
		bufferGeometry.setAttribute( 'direction', new BufferAttribute( directionArray, 3, false ) );

	}

	return object3d;

}

/**
 * A loader for the LDraw format.
 *
 * [LDraw](https://ldraw.org/} (LEGO Draw) is an [open format specification](https://ldraw.org/article/218.html)
 * for describing LEGO and other construction set 3D models.
 *
 * An LDraw asset (a text file usually with extension .ldr, .dat or .txt) can describe just a single construction
 * piece, or an entire model. In the case of a model the LDraw file can reference other LDraw files, which are
 * loaded from a library path set with `setPartsLibraryPath`. You usually download the LDraw official parts library,
 * extract to a folder and point setPartsLibraryPath to it.
 *
 * Library parts will be loaded by trial and error in subfolders 'parts', 'p' and 'models'. These file accesses
 * are not optimal for web environment, so a script tool has been made to pack an LDraw file with all its dependencies
 * into a single file, which loads much faster. See section 'Packing LDraw models'. The LDrawLoader example loads
 * several packed files. The official parts library is not included due to its large size.
 *
 * `LDrawLoader` supports the following extensions:
 * - !COLOUR: Color and surface finish declarations.
 * - BFC: Back Face Culling specification.
 * - !CATEGORY: Model/part category declarations.
 * - !KEYWORDS: Model/part keywords declarations.
 *
 * ```js
 * const loader = new LDrawLoader();
 * loader.setConditionalLineMaterial( LDrawConditionalLineMaterial ); // the type of line material depends on the used renderer
 * const object = await loader.loadAsync( 'models/ldraw/officialLibrary/models/car.ldr_Packed.mpd' );
 * scene.add( object );
 * ```
 *
 * @augments Loader
 * @three_import import { LDrawLoader } from 'three/addons/loaders/LDrawLoader.js';
 */
class LDrawLoader extends Loader {

	/**
	 * Constructs a new LDraw loader.
	 *
	 * @param {LoadingManager} [manager] - The loading manager.
	 */
	constructor( manager ) {

		super( manager );

		// Array of THREE.Material
		this.materials = [];
		this.materialLibrary = {};
		this.edgeMaterialCache = new WeakMap();
		this.conditionalEdgeMaterialCache = new WeakMap();

		// This also allows to handle the embedded text files ("0 FILE" lines)
		this.partsCache = new LDrawPartsGeometryCache( this );

		// This object is a map from file names to paths. It agilizes the paths search. If it is not set then files will be searched by trial and error.
		this.fileMap = {};

		// If this flag is set to true the vertex normals will be smoothed.
		this.smoothNormals = true;

		// The path to load parts from the LDraw parts library from.
		this.partsLibraryPath = '';

		// this material type must be injected via setConditionalLineMaterial()
		this.ConditionalLineMaterial = null;

		// Material assigned to not available colors for meshes and edges
		this.missingColorMaterial = new MeshStandardMaterial( { name: Loader.DEFAULT_MATERIAL_NAME, color: 0xFF00FF, roughness: 0.3, metalness: 0 } );
		this.missingEdgeColorMaterial = new LineBasicMaterial( { name: Loader.DEFAULT_MATERIAL_NAME, color: 0xFF00FF } );
		this.missingConditionalEdgeColorMaterial = null;
		this.edgeMaterialCache.set( this.missingColorMaterial, this.missingEdgeColorMaterial );
		this.conditionalEdgeMaterialCache.set( this.missingEdgeColorMaterial, this.missingConditionalEdgeColorMaterial );

	}

	/**
	 * This method must be called prior to `load()` unless the model to load does not reference
	 * library parts (usually it will be a model with all its parts packed in a single file).
	 *
	 * @param {string} path - Path to library parts files to load referenced parts from.
	 * This is different from Loader.setPath, which indicates the path to load the main asset from.
	 * @return {LDrawLoader} A reference to this loader.
	 */
	setPartsLibraryPath( path ) {

		this.partsLibraryPath = path;
		return this;

	}

	/**
	 * Sets the conditional line material type which depends on the used renderer.
	 * Use {@link LDrawConditionalLineMaterial} when using `WebGLRenderer` and
	 * {@link LDrawConditionalLineNodeMaterial} when using `WebGPURenderer`.
	 *
	 * @param {(LDrawConditionalLineMaterial.constructor|LDrawConditionalLineNodeMaterial.constructor)} type - The conditional line material type.
	 * @return {LDrawLoader} A reference to this loader.
	 */
	setConditionalLineMaterial( type ) {

		this.ConditionalLineMaterial = type;
		this.missingConditionalEdgeColorMaterial = new this.ConditionalLineMaterial( { name: Loader.DEFAULT_MATERIAL_NAME, fog: true, color: 0xFF00FF } );
		this.conditionalEdgeMaterialCache.set( this.missingEdgeColorMaterial, this.missingConditionalEdgeColorMaterial );
		return this;

	}

	/**
	 * This async method preloads materials from a single LDraw file. In the official
	 * parts library there is a special file which is loaded always the first (LDConfig.ldr)
	 * and contains all the standard color codes. This method is intended to be used with
	 * not packed files, for example in an editor where materials are preloaded and parts
	 * are loaded on demand.
	 *
	 * @async
	 * @param {string} url - Path of the LDraw materials asset.
	 * @return {Promise} A Promise that resolves when the preload has finished.
	 */
	async preloadMaterials( url ) {

		const fileLoader = new FileLoader( this.manager );
		fileLoader.setPriority( this.priority );
		fileLoader.setCache( this.cache );
		fileLoader.setPath( this.path );
		fileLoader.setRequestHeader( this.requestHeader );
		fileLoader.setWithCredentials( this.withCredentials );

		const text = await fileLoader.loadAsync( url );
		const colorLineRegex = /^0 !COLOUR/;
		const lines = text.split( /[\n\r]/g );
		const materials = [];
		for ( let i = 0, l = lines.length; i < l; i ++ ) {

			const line = lines[ i ];
			if ( colorLineRegex.test( line ) ) {

				const directive = line.replace( colorLineRegex, '' );
				const material = this.parseColorMetaDirective( new LineParser( directive ) );
				materials.push( material );

			}

		}

		this.addMaterials( materials );

	}

	/**
	 * Starts loading from the given URL and passes the loaded LDraw asset
	 * to the `onLoad()` callback.
	 *
	 * @param {string} url - The path/URL of the file to be loaded. This can also be a data URI.
	 * @param {function(Group)} onLoad - Executed when the loading process has been finished.
	 * @param {onProgressCallback} onProgress - Executed while the loading is in progress.
	 * @param {onErrorCallback} onError - Executed when errors occur.
	 */
	load( url, onLoad, onProgress, onError ) {

		const fileLoader = new FileLoader( this.manager );
		fileLoader.setPriority( this.priority );
		fileLoader.setCache( this.cache );
		fileLoader.setPath( this.path );
		fileLoader.setRequestHeader( this.requestHeader );
		fileLoader.setWithCredentials( this.withCredentials );
		fileLoader.load( url, text => {

			// Initializes the materials library with default materials
			this.addDefaultMaterials();

			this.partsCache
				.parseModel( text )
				.then( group => {

					this.applyMaterialsToMesh( group, MAIN_COLOUR_CODE, this.materialLibrary, true );
					this.computeBuildingSteps( group );
					group.userData.fileName = url;
					onLoad( group );

				} )
				.catch( onError );

		}, onProgress, onError );

	}

	/**
	 * Parses the given LDraw data and returns the resulting group.
	 *
	 * @param {string} text - The raw VRML data as a string.
	 * @param {function(Group)} onLoad - Executed when the loading/parsing process has been finished.
	 * @param {onErrorCallback} onError - Executed when errors occur.
	 */
	parse( text, onLoad, onError ) {

		this.partsCache
			.parseModel( text )
			.then( group => {

				this.applyMaterialsToMesh( group, MAIN_COLOUR_CODE, this.materialLibrary, true );
				this.computeBuildingSteps( group );
				group.userData.fileName = '';
				onLoad( group );

			} )
			.catch( onError );

	}

	/**
	 * Sets the loader's material library. This method clears existing
	 * material definitions.
	 *
	 * @param {Array<Material>} materials - The materials to set.
	 * @return {LDrawLoader} A reference to this loader.
	 */
	setMaterials( materials ) {

		this.clearMaterials();
		this.addMaterials( materials );

		return this;

	}

	/**
	 * Clears the loader's material library.
	 *
	 * @return {LDrawLoader} A reference to this loader.
	 */
	clearMaterials() {

		this.materialLibrary = {};
		this.materials = [];

		return this;

	}

	/**
	 * Adds a list of materials to the loader's material library.
	 *
	 * @param {Array<Material>} materials - The materials to add.
	 * @return {LDrawLoader} A reference to this loader.
	 */
	addMaterials( materials ) {

		for ( let i = 0, l = materials.length; i < l; i ++ ) {

			this.addMaterial( materials[ i ] );

		}

		return this;

	}

	/**
	 * Initializes the loader with default materials.
	 *
	 * @return {LDrawLoader} A reference to this loader.
	 */
	addDefaultMaterials() {

		// Add default main triangle and line edge materials (used in pieces that can be colored with a main color)
		this.addMaterial( this.parseColorMetaDirective( new LineParser( 'Main_Colour CODE 16 VALUE #FF8080 EDGE #333333' ) ) );
		this.addMaterial( this.parseColorMetaDirective( new LineParser( 'Edge_Colour CODE 24 VALUE #A0A0A0 EDGE #333333' ) ) );

		return this;

	}

	/**
	 * Sets a map which maps referenced library filenames to new filenames.
	 * If a fileMap is not specified (the default), library parts will be accessed by trial and
	 * error in subfolders 'parts', 'p' and 'models'.
	 *
	 * @param {Object<string,string>} fileMap - The file map to set.
	 * @return {LDrawLoader} A reference to this loader.
	 */
	setFileMap( fileMap ) {

		this.fileMap = fileMap;

		return this;

	}

	/**
	 * Adds a single material to the loader's material library.
	 *
	 * @param {Material} material - The material to add.
	 * @return {LDrawLoader} A reference to this loader.
	 */
	addMaterial( material ) {

		// Adds a material to the material library which is on top of the parse scopes stack. And also to the materials array

		const matLib = this.materialLibrary;
		if ( ! matLib[ material.userData.code ] ) {

			this.materials.push( material );
			matLib[ material.userData.code ] = material;

		}

		return this;

	}

	/**
	 * Returns a material for the given color code.
	 *
	 * @param {string} colorCode - The color code.
	 * @return {?Material} The material. Returns `null` if no material has been found.
	 */
	getMaterial( colorCode ) {

		if ( colorCode.startsWith( '0x2' ) ) {

			// Special 'direct' material value (RGB color)
			const color = colorCode.substring( 3 );

			return this.parseColorMetaDirective( new LineParser( 'Direct_Color_' + color + ' CODE -1 VALUE #' + color + ' EDGE #' + color + '' ) );

		}

		return this.materialLibrary[ colorCode ] || null;

	}

	// Applies the appropriate materials to a prebuilt hierarchy of geometry. Assumes that color codes are present
	// in the material array if they need to be filled in.
	applyMaterialsToMesh( group, parentColorCode, materialHierarchy, finalMaterialPass = false ) {

		// find any missing materials as indicated by a color code string and replace it with a material from the current material lib
		const loader = this;
		const parentIsPassthrough = parentColorCode === MAIN_COLOUR_CODE;
		group.traverse( c => {

			if ( c.isMesh || c.isLineSegments ) {

				if ( Array.isArray( c.material ) ) {

					for ( let i = 0, l = c.material.length; i < l; i ++ ) {

						if ( ! c.material[ i ].isMaterial ) {

							c.material[ i ] = getMaterial( c, c.material[ i ] );

						}

					}

				} else if ( ! c.material.isMaterial ) {

					c.material = getMaterial( c, c.material );

				}

			}

		} );


		// Returns the appropriate material for the object (line or face) given color code. If the code is "pass through"
		// (24 for lines, 16 for edges) then the pass through color code is used. If that is also pass through then it's
		// simply returned for the subsequent material application.
		function getMaterial( c, colorCode ) {

			// if our parent is a passthrough color code and we don't have the current material color available then
			// return early.
			if ( parentIsPassthrough && ! ( colorCode in materialHierarchy ) && ! finalMaterialPass ) {

				return colorCode;

			}

			const forEdge = c.isLineSegments || c.isConditionalLine;
			const isPassthrough = ! forEdge && colorCode === MAIN_COLOUR_CODE || forEdge && colorCode === MAIN_EDGE_COLOUR_CODE;
			if ( isPassthrough ) {

				colorCode = parentColorCode;

			}

			let material = null;
			if ( colorCode in materialHierarchy ) {

				material = materialHierarchy[ colorCode ];

			} else if ( finalMaterialPass ) {

				// see if we can get the final material from the "getMaterial" function which will attempt to
				// parse the "direct" colors
				material = loader.getMaterial( colorCode );
				if ( material === null ) {

					// otherwise throw a warning if this is final opportunity to set the material
					console.warn( `LDrawLoader: Material properties for code ${ colorCode } not available.` );

					// And return the 'missing color' material
					material = loader.missingColorMaterial;

				}


			} else {

				return colorCode;

			}

			if ( c.isLineSegments ) {

				material = loader.edgeMaterialCache.get( material );

				if ( c.isConditionalLine ) {

					material = loader.conditionalEdgeMaterialCache.get( material );

				}

			}

			return material;

		}

	}

	/**
	 * Returns the Material for the main LDraw color.
	 *
	 * For an already loaded LDraw asset, returns the Material associated with the main color code.
	 * This method can be useful to modify the main material of a model or part that exposes it.
	 *
	 * The main color code is the standard way to color an LDraw part. It is '16' for triangles and
	 * '24' for edges. Usually a complete model will not expose the main color (that is, no part
	 * uses the code '16' at the top level, because they are assigned other specific colors) An LDraw
	 *  part file on the other hand will expose the code '16' to be colored, and can have additional
	 * fixed colors.
	 *
	 * @return {?Material} The material. Returns `null` if no material has been found.
	 */
	getMainMaterial() {

		return this.getMaterial( MAIN_COLOUR_CODE );

	}

	/**
	 * Returns the material for the edges main LDraw color.
	 *
	 * @return {?Material} The material. Returns `null` if no material has been found.
	 */
	getMainEdgeMaterial() {

		const mat = this.getMaterial( MAIN_EDGE_COLOUR_CODE );
		return mat ? this.edgeMaterialCache.get( mat ) : null;

	}

	parseColorMetaDirective( lineParser ) {

		// Parses a color definition and returns a THREE.Material

		let code = null;

		// Triangle and line colors
		let fillColor = '#FF00FF';
		let edgeColor = '#FF00FF';

		// Transparency
		let alpha = 1;
		let isTransparent = false;
		// Self-illumination:
		let luminance = 0;

		let finishType = FINISH_TYPE_DEFAULT;

		let edgeMaterial = null;

		const name = lineParser.getToken();
		if ( ! name ) {

			throw new Error( 'THREE.LDrawLoader: Material name was expected after "!COLOUR tag' + lineParser.getLineNumberString() + '.' );

		}

		// Parse tag tokens and their parameters
		let token = null;
		while ( true ) {

			token = lineParser.getToken();

			if ( ! token ) {

				break;

			}

			if ( ! parseLuminance( token ) ) {

				switch ( token.toUpperCase() ) {

					case 'CODE':

						code = lineParser.getToken();
						break;

					case 'VALUE':

						fillColor = lineParser.getToken();
						if ( fillColor.startsWith( '0x' ) ) {

							fillColor = '#' + fillColor.substring( 2 );

						} else if ( ! fillColor.startsWith( '#' ) ) {

							throw new Error( 'THREE.LDrawLoader: Invalid color while parsing material' + lineParser.getLineNumberString() + '.' );

						}

						break;

					case 'EDGE':

						edgeColor = lineParser.getToken();
						if ( edgeColor.startsWith( '0x' ) ) {

							edgeColor = '#' + edgeColor.substring( 2 );

						} else if ( ! edgeColor.startsWith( '#' ) ) {

							// Try to see if edge color is a color code
							edgeMaterial = this.getMaterial( edgeColor );
							if ( ! edgeMaterial ) {

								throw new Error( 'THREE.LDrawLoader: Invalid edge color while parsing material' + lineParser.getLineNumberString() + '.' );

							}

							// Get the edge material for this triangle material
							edgeMaterial = this.edgeMaterialCache.get( edgeMaterial );

						}

						break;

					case 'ALPHA':

						alpha = parseInt( lineParser.getToken() );

						if ( isNaN( alpha ) ) {

							throw new Error( 'THREE.LDrawLoader: Invalid alpha value in material definition' + lineParser.getLineNumberString() + '.' );

						}

						alpha = Math.max( 0, Math.min( 1, alpha / 255 ) );

						if ( alpha < 1 ) {

							isTransparent = true;

						}

						break;

					case 'LUMINANCE':

						if ( ! parseLuminance( lineParser.getToken() ) ) {

							throw new Error( 'THREE.LDrawLoader: Invalid luminance value in material definition' + lineParser.getLineNumberString() + '.' );

						}

						break;

					case 'CHROME':
						finishType = FINISH_TYPE_CHROME;
						break;

					case 'PEARLESCENT':
						finishType = FINISH_TYPE_PEARLESCENT;
						break;

					case 'RUBBER':
						finishType = FINISH_TYPE_RUBBER;
						break;

					case 'MATTE_METALLIC':
						finishType = FINISH_TYPE_MATTE_METALLIC;
						break;

					case 'METAL':
						finishType = FINISH_TYPE_METAL;
						break;

					case 'MATERIAL':
						// Not implemented
						lineParser.setToEnd();
						break;

					default:
						throw new Error( 'THREE.LDrawLoader: Unknown token "' + token + '" while parsing material' + lineParser.getLineNumberString() + '.' );

				}

			}

		}

		let material = null;

		switch ( finishType ) {

			case FINISH_TYPE_DEFAULT:

				material = new MeshStandardMaterial( { roughness: 0.3, metalness: 0 } );
				break;

			case FINISH_TYPE_PEARLESCENT:

				// Try to imitate pearlescency by making the surface glossy
				material = new MeshStandardMaterial( { roughness: 0.3, metalness: 0.25 } );
				break;

			case FINISH_TYPE_CHROME:

				// Mirror finish surface
				material = new MeshStandardMaterial( { roughness: 0, metalness: 1 } );
				break;

			case FINISH_TYPE_RUBBER:

				// Rubber finish
				material = new MeshStandardMaterial( { roughness: 0.9, metalness: 0 } );
				break;

			case FINISH_TYPE_MATTE_METALLIC:

				// Brushed metal finish
				material = new MeshStandardMaterial( { roughness: 0.8, metalness: 0.4 } );
				break;

			case FINISH_TYPE_METAL:

				// Average metal finish
				material = new MeshStandardMaterial( { roughness: 0.2, metalness: 0.85 } );
				break;

			default:
				// Should not happen
				break;

		}

		material.color.setStyle( fillColor, COLOR_SPACE_LDRAW );
		material.transparent = isTransparent;
		material.opacity = alpha;
		material.depthWrite = ! isTransparent;

		material.polygonOffset = true;
		material.polygonOffsetFactor = 1;

		if ( luminance !== 0 ) {

			material.emissive.setStyle( fillColor, COLOR_SPACE_LDRAW ).multiplyScalar( luminance );

		}

		if ( ! edgeMaterial ) {

			// This is the material used for edges
			edgeMaterial = new LineBasicMaterial( {
				color: new Color().setStyle( edgeColor, COLOR_SPACE_LDRAW ),
				transparent: isTransparent,
				opacity: alpha,
				depthWrite: ! isTransparent
			} );
			edgeMaterial.color;
			edgeMaterial.userData.code = code;
			edgeMaterial.name = name + ' - Edge';

			if ( this.ConditionalLineMaterial === null ) {

				throw new Error( 'THREE.LDrawLoader: ConditionalLineMaterial type must be specified via .setConditionalLineMaterial().' );

			}

			// This is the material used for conditional edges
			const conditionalEdgeMaterial = new this.ConditionalLineMaterial( {

				fog: true,
				transparent: isTransparent,
				depthWrite: ! isTransparent,
				color: new Color().setStyle( edgeColor, COLOR_SPACE_LDRAW ),
				opacity: alpha,

			} );
			conditionalEdgeMaterial.userData.code = code;
			conditionalEdgeMaterial.name = name + ' - Conditional Edge';

			this.conditionalEdgeMaterialCache.set( edgeMaterial, conditionalEdgeMaterial );

		}

		material.userData.code = code;
		material.name = name;

		this.edgeMaterialCache.set( material, edgeMaterial );

		this.addMaterial( material );

		return material;

		function parseLuminance( token ) {

			// Returns success

			let lum;

			if ( token.startsWith( 'LUMINANCE' ) ) {

				lum = parseInt( token.substring( 9 ) );

			} else {

				lum = parseInt( token );

			}

			if ( isNaN( lum ) ) {

				return false;

			}

			luminance = Math.max( 0, Math.min( 1, lum / 255 ) );

			return true;

		}

	}

	computeBuildingSteps( model ) {

		// Sets userdata.buildingStep number in Group objects and userData.numBuildingSteps number in the root Group object.

		let stepNumber = 0;

		model.traverse( c => {

			if ( c.isGroup ) {

				if ( c.userData.startingBuildingStep ) {

					stepNumber ++;

				}

				c.userData.buildingStep = stepNumber;

			}

		} );

		model.userData.numBuildingSteps = stepNumber + 1;

	}

}

export { LDrawLoader };
