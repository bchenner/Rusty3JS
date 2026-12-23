import { wasmParseNumbers } from './RustyWasmCore.js';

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

export { parseNumbers };
