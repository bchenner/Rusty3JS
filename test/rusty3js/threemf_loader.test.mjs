import test from 'node:test';
import assert from 'node:assert/strict';
import { strToU8, zipSync } from 'three/addons/libs/fflate.module.js';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';

// As much of an XML document as the loader needs. Counts the elements it makes.
class Element {

	constructor( name, attributes ) {

		this.nodeName = name;
		this.attributes = attributes;
		this.children = [];

	}

	getAttribute( name ) {

		return this.attributes.find( ( attribute ) => attribute.name === name )?.value ?? null;

	}

	querySelectorAll( name ) {

		return this.children.flatMap( ( child ) => [ ...( child.nodeName.split( ':' ).pop() === name ? [ child ] : [] ), ...child.querySelectorAll( name ) ] );

	}

	querySelector( name ) {

		return this.querySelectorAll( name )[ 0 ] ?? null;

	}

	getElementsByTagNameNS() {

		return [];

	}

}

let elementCount = 0;

globalThis.DOMParser = class {

	parseFromString( text ) {

		const root = new Element( '#document', [] );
		const open = [ root ];

		for ( const [ , close, name, attributes, empty ] of text.replace( /<!--.*?-->|<\?.*?\?>/gs, '' ).matchAll( /<(\/?)([\w:]+)((?:\s+[\w:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g ) ) {

			if ( close ) {

				open.pop();
				continue;

			}

			elementCount ++;
			const element = new Element( name, [ ...attributes.matchAll( /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g ) ].map( ( [ , name, a, b ] ) => ( { name, value: a ?? b } ) ) );
			open[ open.length - 1 ].children.push( element );
			if ( ! empty ) open.push( element );

		}

		root.documentElement = root.children[ 0 ];
		return root;

	}

};

const VERTICES = [[ 0, 0, 0 ], [ '1.5', 0, 0 ], [ 0, '2e0', 0 ], [ 0, 0, '-3.25' ]].map( ( [ x, y, z ] ) => `<vertex x="${ x }" y="${ y }" z="${ z }"/>` );
const TRIANGLES = [ '<triangle v1="0" v2="1" v3="2"/>', '<triangle v1="0" v2="3" v3="1" pid="1" p1="1"/>', '<triangle v1="1" v2="3" v3="2" pid="1" p1="0"/>' ];

function load( vertices, triangles, loader = new ThreeMFLoader() ) {

	const model = `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><basematerials id="1"><base name="red" displaycolor="#FF0000"/><base name="blue" displaycolor="#0000FF"/></basematerials>
		<object id="2" type="model" pid="1" pindex="0"><mesh>${ vertices }${ triangles }</mesh></object></resources><build><item objectid="2"/></build></model>`;
	const rels = '<Relationships><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>';
	const data = zipSync( { '_rels/.rels': strToU8( rels ), '3D/3dmodel.model': strToU8( model ) } );

	elementCount = 0;
	const group = loader.parse( data.buffer.slice( data.byteOffset, data.byteOffset + data.byteLength ) );
	const meshes = [];
	group.traverse( ( object ) => {

		if ( object.isMesh ) meshes.push( { color: object.material.color.getHexString(), positions: [ ...object.geometry.attributes.position.array ], index: [ ...( object.geometry.index?.array ?? [] ) ] } );

	} );
	return { meshes, elements: elementCount };

}

const list = ( name, elements, separator = '\n' ) => `<${ name }>${ separator }${ elements.join( separator ) }${ separator }</${ name }>`;

test( 'ThreeMFLoader - vertices and triangles come from the text, not from elements of the document', () => {

	const { meshes, elements } = load( list( 'vertices', VERTICES ), list( 'triangles', TRIANGLES ) );
	assert.equal( elements, 13, 'elements without those of the lists' );
	assert.deepEqual( meshes, [
		{ color: 'ff0000', positions: [ 0, 0, 0, 1.5, 0, 0, 0, 2, 0, 1.5, 0, 0, 0, 0, - 3.25, 0, 2, 0 ], index: [] },
		{ color: '0000ff', positions: [ 0, 0, 0, 0, 0, - 3.25, 1.5, 0, 0 ], index: [] }
	].map( ( mesh ) => ( { ...mesh, positions: mesh.positions.map( ( v ) => v + 0 ) } ) ) );

} );

test( 'ThreeMFLoader - any other way to write the lists gives the same meshes', () => {

	const { meshes } = load( list( 'vertices', VERTICES ), list( 'triangles', TRIANGLES ) );
	const twist = ( elements ) => elements.map( ( element ) => element.replace( /^<(\w+) (.*?)\/>$/, ( _, name, attributes ) => `<${ name }\n${ attributes.split( ' ' ).reverse().join( '\t ' ).replaceAll( '"', '\'' ).replaceAll( '=', ' = ' ) } p:id="7" />` ) );
	const pairs = ( elements ) => elements.map( ( element ) => element.replace( /^<(\w+)(.*?)\/>$/, '<$1$2></$1>' ) );

	const same = ( vertices, triangles, inDocument ) => {

		const result = load( vertices, triangles );
		assert.deepEqual( result.meshes, meshes );
		assert.equal( result.elements, 13 + inDocument );

	};

	same( list( 'vertices', VERTICES, '' ), list( 'triangles', TRIANGLES, '' ), 0 );
	same( list( 'vertices', twist( VERTICES ) ), list( 'triangles', twist( TRIANGLES ) ), 0 );
	same( list( 'vertices', pairs( VERTICES ) ), list( 'triangles', TRIANGLES ), 4 );
	same( list( 'vertices', VERTICES ), list( 'triangles', pairs( TRIANGLES ) ), 3 );
	same( list( 'vertices', VERTICES, '<!-- <vertex x="9" y="9" z="9"/> -->' ), list( 'triangles', TRIANGLES ), 4 );
	same( `<!-- <vertices> -->${ list( 'vertices', VERTICES ) }<!-- ${ list( 'vertices', VERTICES ) } -->`, list( 'triangles', TRIANGLES ), 0 );

} );

test( 'ThreeMFLoader - an extension finds all elements', () => {

	const loader = new ThreeMFLoader();
	loader.addExtension( { ns: 'none' } );
	const { meshes, elements } = load( list( 'vertices', VERTICES ), list( 'triangles', TRIANGLES ), loader );
	assert.equal( elements, 20 );
	assert.deepEqual( meshes, load( list( 'vertices', VERTICES ), list( 'triangles', TRIANGLES ) ).meshes );

} );
