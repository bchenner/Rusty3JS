import { wasmParseNumbers, wasmPrintRows } from './RustyWasmCore.js';

/**
 * Splits a text and reads each item as `parseFloat()` or `parseInt()` does. Long lists use the Schrimp kernel.
 *
 * @param {string} text - The numbers.
 * @param {Object} [options={}] - Options.
 * @param {boolean} [options.commas=false] - Whether commas separate the items, instead of white space.
 * @param {boolean} [options.integers=false] - Whether to read integers.
 * @return {Array<number>} The numbers.
 */
function parseNumbers( text, { commas = false, integers = false } = {} ) {

	const values = text.length > 500 ? wasmParseNumbers( text, commas, integers ) : null;

	if ( values !== null ) {

		const array = new Array( values.length );
		for ( let i = 0; i < values.length; i ++ ) array[ i ] = values[ i ];
		return array;

	}

	const items = commas ? text.split( ',' ) : text.trim().split( /\s+/ );

	return items.map( ( item ) => integers ? parseInt( item ) : parseFloat( item ) );

}

/**
 * Writes rows of numbers as text, as `String( value )` or `value.toPrecision( 7 )` give it. Long lists use the Schrimp kernel.
 *
 * ```js
 * printRows( 'v # # #\n', new Float64Array( [ 0, 1.5, 2, 3, 4, 5 ] ) ); // 'v 0 1.5 2\nv 3 4 5\n'
 * ```
 *
 * @param {string} row - The text of a row, with `#` for the next number, `~` for the next number with 7 digits, and
 * `=` for the same number again.
 * @param {Float64Array} values - The numbers of all rows.
 * @return {string} The text.
 */
function printRows( row, values ) {

	const printed = values.length > 100 ? wasmPrintRows( row, values ) : null;
	if ( printed !== null ) return printed;

	const between = row.split( /[#~=]/ );
	const places = row.match( /[#~=]/g );
	let text = '', next = 0, last = 0;

	while ( next < values.length ) {

		let line = between[ 0 ];

		for ( let i = 0; i < places.length; i ++ ) {

			if ( places[ i ] !== '=' ) last = places[ i ] === '#' ? values[ next ++ ] : values[ next ++ ].toPrecision( 7 );
			line += last + between[ i + 1 ];

		}

		text += line;

	}

	return text;

}

export { parseNumbers, printRows };
