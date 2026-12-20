/**
 * TypeScript declarations for `rusty3js/2d/webgpu` (`examples/jsm/2d/TwoDWebGPU.js`).
 */

import type {
	BufferGeometryLike,
	ColorLike,
	ColorRepresentation,
	EulerObjectLike,
	MeshLike,
	Object3DLike,
	Vector2Like,
	Vector3Like,
	Vector3ObjectLike,
	Vector4Like
} from './2d.js';
import type {
	ColorInput,
	MeshBasicNodeMaterialLike,
	Vec2Input
} from './cine-webgpu.js';
import type {
	TSLNodeLike,
	TSLUniformNode
} from './stylized.js';

export * from './2d.js';

// ---------------------------------------------------------------------------
// SDFShape2D (`examples/jsm/2d/SDFShape2D.js`)
// ---------------------------------------------------------------------------

export type SDFShapeTypeName =
	| 'ROUNDED_RECT'
	| 'CIRCLE'
	| 'PILL'
	| 'RING'
	| 'POLYGON'
	| 'STAR';

export type SDFShapeTypeInput = SDFShapeTypeName | Lowercase<SDFShapeTypeName> | string | number;

export type SDFGradientModeName = 'SOLID' | 'LINEAR' | 'RADIAL';
export type SDFGradientModeInput = SDFGradientModeName | Lowercase<SDFGradientModeName> | string | number;

export type SDFClipDirection =
	| 'left-to-right'
	| 'right-to-left'
	| 'bottom-to-top'
	| 'top-to-bottom'
	| 'center-out';

export type Vec4Input =
	| Vector4Like
	| readonly [ number, number, number, number ]
	| { x?: number; y?: number; z?: number; w?: number };

export declare const SDF_SHAPE_TYPES: Readonly<{
	ROUNDED_RECT: 0;
	CIRCLE: 1;
	PILL: 2;
	RING: 3;
	POLYGON: 4;
	STAR: 5;
}>;

export declare const SDF_GRADIENT_MODES: Readonly<{
	SOLID: 0;
	LINEAR: 1;
	RADIAL: 2;
}>;

export interface SDFShapeUniforms {
	quadSize: TSLUniformNode<Vector2Like> | TSLNodeLike;
	shapeSize: TSLUniformNode<Vector2Like> | TSLNodeLike;
	shapeType: TSLUniformNode<number> | TSLNodeLike;
	cornerRadius: TSLUniformNode<number> | TSLNodeLike;
	strokeWidth: TSLUniformNode<number> | TSLNodeLike;
	fillColor: TSLUniformNode<ColorLike> | TSLNodeLike;
	fillColorEnd: TSLUniformNode<ColorLike> | TSLNodeLike;
	gradientMode: TSLUniformNode<number> | TSLNodeLike;
	gradientAngle: TSLUniformNode<number> | TSLNodeLike;
	strokeColor: TSLUniformNode<ColorLike> | TSLNodeLike;
	opacity: TSLUniformNode<number> | TSLNodeLike;
	ringThickness: TSLUniformNode<number> | TSLNodeLike;
	arcStart: TSLUniformNode<number> | TSLNodeLike;
	arcEnd: TSLUniformNode<number> | TSLNodeLike;
	polygonSides: TSLUniformNode<number> | TSLNodeLike;
	innerRadiusRatio: TSLUniformNode<number> | TSLNodeLike;
	shadowColor: TSLUniformNode<ColorLike> | TSLNodeLike;
	shadowOpacity: TSLUniformNode<number> | TSLNodeLike;
	shadowBlur: TSLUniformNode<number> | TSLNodeLike;
	shadowOffset: TSLUniformNode<Vector2Like> | TSLNodeLike;
	clipBounds: TSLUniformNode<Vector4Like> | TSLNodeLike;
	aaPixels: TSLUniformNode<number> | TSLNodeLike;
}

export interface SDFShapeMaterialOptions {
	type?: SDFShapeTypeInput | TSLNodeLike;
	shapeType?: SDFShapeTypeInput | TSLNodeLike;
	width?: number;
	height?: number;
	shapeSize?: Vec2Input | TSLNodeLike;
	quadSize?: Vec2Input | TSLNodeLike;
	padding?: number;
	cornerRadius?: number | TSLNodeLike;
	strokeWidth?: number | TSLNodeLike;
	fillColor?: ColorInput | TSLNodeLike;
	fillColorEnd?: ColorInput | TSLNodeLike;
	gradientMode?: SDFGradientModeInput | TSLNodeLike;
	gradientAngle?: number | TSLNodeLike;
	strokeColor?: ColorInput | TSLNodeLike;
	opacity?: number | TSLNodeLike;
	ringThickness?: number | TSLNodeLike;
	arcStart?: number | TSLNodeLike;
	arcEnd?: number | TSLNodeLike;
	polygonSides?: number | TSLNodeLike;
	innerRadiusRatio?: number | TSLNodeLike;
	shadowColor?: ColorInput | TSLNodeLike;
	shadowOpacity?: number | TSLNodeLike;
	shadowBlur?: number | TSLNodeLike;
	shadowOffsetX?: number;
	shadowOffsetY?: number;
	shadowOffset?: Vec2Input | TSLNodeLike;
	clipBounds?: Vec4Input | TSLNodeLike;
	aaPixels?: number | TSLNodeLike;
	transparent?: boolean;
	depthWrite?: boolean;
	side?: number;
	uvNode?: TSLNodeLike | null;
}

export interface SDFShapeMaterialLike extends MeshBasicNodeMaterialLike {
	userData: Record<string, unknown> & {
		sdfUniforms: SDFShapeUniforms;
	};
}

export declare function createSDFShapeMaterial( options?: SDFShapeMaterialOptions ): SDFShapeMaterialLike;

export interface SDFShape2DOptions extends SDFShapeMaterialOptions {
	name?: string;
}

export interface SDFShadowUpdateOptions {
	blur?: number;
	offsetX?: number;
	offsetY?: number;
	opacity?: number;
	color?: ColorRepresentation | readonly [ number, number, number ] | Vector3Like;
}

export declare class SDFShape2D implements MeshLike {
	readonly isObject3D: true;
	readonly isMesh: true;
	readonly isSDFShape2D: true;
	name: string;
	type: string;
	position: Vector3ObjectLike;
	rotation: EulerObjectLike;
	scale: Vector3ObjectLike;
	visible: boolean;
	renderOrder: number;
	parent: Object3DLike | null;
	children: Object3DLike[];
	userData: Record<string, unknown>;
	geometry: BufferGeometryLike;
	material: SDFShapeMaterialLike;
	sdfUniforms: SDFShapeUniforms;

	constructor( options?: SDFShape2DOptions );

	setSize( width: number, height: number ): this;
	setShapeType( type: SDFShapeTypeInput ): this;
	setCornerRadius( radius: number ): this;
	setFill(
		color: ColorInput,
		colorEnd?: ColorInput,
		gradientMode?: SDFGradientModeInput,
		gradientAngle?: number
	): this;
	setStroke( width: number, color?: ColorInput ): this;
	setArc( startRad: number, endRad: number, thickness?: number ): this;
	setProgress( progress: number, startRad?: number ): this;
	setPolygon( sides: number, innerRadiusRatio?: number ): this;
	setShadow( options?: SDFShadowUpdateOptions ): this;
	setClipReveal( progress: number, direction?: SDFClipDirection ): this;
	setOpacity( opacity: number ): this;
	dispose(): void;
	add( ...objects: Object3DLike[] ): this;
	remove( ...objects: Object3DLike[] ): this;
	traverse( callback: ( object: Object3DLike ) => void ): void;
}
