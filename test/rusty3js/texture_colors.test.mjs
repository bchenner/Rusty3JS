import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Color, SRGBColorSpace } from 'three';

import { FluidSmokeGrid } from '../../examples/jsm/fx/FluidSmokeGrid.js';
import { buildBotanicalTree } from '../../examples/jsm/scene/BotanicalTreeBuilder.js';

describe( 'Colors of made textures', () => {

	it( 'gives bark the colors that were asked for', () => {

		const tree = buildBotanicalTree( { barkColor: 0x5c4636, barkDarkColor: 0x2e2017, seed: 2 } );
		let map = null;
		tree.traverse( ( object ) => map ??= object.material?.name?.startsWith( 'BotanicalBark' ) ? object.material.map : null );
		assert.equal( map.colorSpace, SRGBColorSpace );

		// The mean lies between the dark color of the crevices and the main color
		const { data } = map.image;

		for ( const [ c, dark, light ] of [[ 0, 0x2e, 0x5c ], [ 1, 0x20, 0x46 ], [ 2, 0x17, 0x36 ]] ) {

			let sum = 0;
			for ( let i = c; i < data.length; i += 4 ) sum += data[ i ];
			const mean = sum / ( data.length / 4 );
			assert.ok( mean > dark && mean < light * 1.1, `${ mean } is not between ${ dark } and ${ light }` );

		}

		tree.dispose();

	} );

	it( 'gives smoke the color that was asked for', () => {

		for ( const smokeColor of [ 0xd0d8e2, '#d0d8e2', new Color( 0xd0d8e2 ), [ 0xd0 / 255, 0xd8 / 255, 0xe2 / 255 ]] ) {

			const smoke = new FluidSmokeGrid( { width: 16, height: 16, smokeColor } );
			assert.deepEqual( smoke.smokeColor.map( ( v ) => Math.round( v * 255 ) ), [ 0xd0, 0xd8, 0xe2 ] );
			assert.equal( smoke.texture.colorSpace, SRGBColorSpace );
			smoke.dispose();

		}

	} );

} );
