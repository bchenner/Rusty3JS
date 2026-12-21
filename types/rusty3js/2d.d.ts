/**
 * TypeScript declarations for `rusty3js/2d` (`examples/jsm/2d/TwoD.js`).
 */

// ---------------------------------------------------------------------------
// Lightweight Structural Three.js Interfaces
// ---------------------------------------------------------------------------

export interface Vector2Like {
	x: number;
	y: number;
	isVector2?: boolean;
	set?( x: number, y: number ): Vector2Like;
	clone?(): Vector2Like;
}

export interface Vector2ObjectLike extends Vector2Like {
	set( x: number, y: number ): this;
	copy( v: Vector2Like ): this;
	clone(): Vector2ObjectLike;
}

export interface Vector3Like {
	x: number;
	y: number;
	z: number;
	isVector3?: boolean;
	set?( x: number, y: number, z: number ): Vector3Like;
	clone?(): Vector3Like;
}

export interface Vector3ObjectLike extends Vector3Like {
	set( x: number, y: number, z: number ): this;
	setScalar( scalar: number ): this;
	copy( v: Vector3Like ): this;
	clone(): Vector3ObjectLike;
}

export interface Vector4Like {
	x: number;
	y: number;
	z: number;
	w: number;
	isVector4?: boolean;
	set?( x: number, y: number, z: number, w: number ): Vector4Like;
	clone?(): Vector4Like;
}

export interface EulerLike {
	x: number;
	y: number;
	z: number;
	order?: string;
}

export interface EulerObjectLike extends EulerLike {
	set( x: number, y: number, z: number, order?: string ): this;
}

export interface ColorLike {
	r: number;
	g: number;
	b: number;
	isColor?: boolean;
	clone?(): ColorLike;
	copy?( color: ColorLike ): ColorLike;
	set?( value: ColorRepresentation ): ColorLike;
}

export type ColorRepresentation = number | string | ColorLike;

export interface Box3Like {
	readonly isBox3?: boolean;
	min: Vector3Like;
	max: Vector3Like;
	isEmpty(): boolean;
}

export interface Object3DLike {
	readonly isObject3D?: boolean;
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
	add( ...objects: Object3DLike[] ): this;
	remove( ...objects: Object3DLike[] ): this;
	traverse( callback: ( object: Object3DLike ) => void ): void;
	updateMatrixWorld?( force?: boolean ): void;
}

export interface GroupLike extends Object3DLike {
	readonly isGroup?: boolean;
}

export interface BufferGeometryLike {
	readonly isBufferGeometry?: boolean;
	dispose(): void;
}

export interface MaterialLike {
	readonly isMaterial?: boolean;
	opacity?: number;
	transparent?: boolean;
	color?: ColorLike;
	dispose(): void;
}

export interface MeshLike extends Object3DLike {
	readonly isMesh?: boolean;
	geometry: BufferGeometryLike;
	material: MaterialLike | MaterialLike[];
}

export interface OrthographicCameraLike extends Object3DLike {
	readonly isOrthographicCamera?: boolean;
	left: number;
	right: number;
	top: number;
	bottom: number;
	near: number;
	far: number;
	zoom: number;
	updateProjectionMatrix(): void;
}

export interface SceneLike extends Object3DLike {
	readonly isScene?: boolean;
	background: ColorLike | null | unknown;
}

export interface Curve2DLike {
	getPoints?( divisions?: number ): Array<Vector2Like | Vector3Like>;
	getSpacedPoints?( divisions?: number ): Array<Vector2Like | Vector3Like>;
	getPoint?( t: number ): Vector2Like | Vector3Like;
}

// ---------------------------------------------------------------------------
// Stage2D, Camera2D & ParallaxLayer2D (`examples/jsm/2d/Stage2D.js`)
// ---------------------------------------------------------------------------

export interface StageDimensions2D {
	readonly width: number;
	readonly height: number;
}

export type StagePresetName =
	| 'HD_1080P'
	| 'HD_720P'
	| 'VERTICAL_1080P'
	| 'VERTICAL_720P'
	| 'SQUARE_1080'
	| 'UHD_4K';

export declare const STAGE_PRESETS: Readonly<Record<StagePresetName, StageDimensions2D>>;

export type StageOrigin2D = 'center' | 'top-left';

export interface ParallaxLayer2DOptions {
	zIndex?: number;
	depthFactor?: number;
	baseZ?: number;
	zStep?: number;
}

export declare class ParallaxLayer2D implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isParallaxLayer2D: true;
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
	zIndex: number;
	depthFactor: number;
	baseZ: number;
	zStep: number;

	constructor( name?: string, options?: ParallaxLayer2DOptions );

	syncCamera( camera2D: Camera2D ): this;
	addItem<T extends Object3DLike>( obj: T, localOrder?: number ): T;
	add( ...objects: Object3DLike[] ): this;
	remove( ...objects: Object3DLike[] ): this;
	traverse( callback: ( object: Object3DLike ) => void ): void;
}

export interface Bounds2D {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
}

export interface Camera2DPose {
	x: number;
	y: number;
	zoom: number;
	rotation: number;
}

export interface Camera2DFitPose {
	x: number;
	y: number;
	zoom: number;
}

export type Camera2DEasing = string | ( ( t: number ) => number );

export interface Camera2DKeyframeInput {
	x?: number;
	y?: number;
	zoom?: number;
	rotation?: number;
	easing?: Camera2DEasing;
}

export interface Camera2DKeyframe {
	time: number;
	x: number;
	y: number;
	zoom: number;
	rotation: number;
	easing: Camera2DEasing;
}

export interface Camera2DOptions {
	width?: number;
	height?: number;
	preset?: StagePresetName | string;
	x?: number;
	y?: number;
	zoom?: number;
	rotation?: number;
	origin?: StageOrigin2D;
	near?: number;
	far?: number;
}

export declare class Camera2D {
	readonly isCamera2D: true;
	width: number;
	height: number;
	x: number;
	y: number;
	zoom: number;
	rotation: number;
	origin: StageOrigin2D;
	camera: OrthographicCameraLike;

	constructor( options?: Camera2DOptions );

	setSize( width: number, height: number ): this;
	setPose( pose?: Partial<Camera2DPose> ): this;
	update(): this;
	screenToWorld<T extends Vector2Like = Vector2Like>( screenX: number, screenY: number, target?: T ): T;
	worldToScreen<T extends Vector2Like = Vector2Like>( worldX: number, worldY: number, target?: T ): T;
	computeFitPose( bounds: Bounds2D | Box3Like, padding?: number ): Camera2DFitPose;
	fitToBounds( bounds: Bounds2D | Box3Like, padding?: number ): Camera2DFitPose;
	addKeyframe( timeSeconds: number, pose?: Camera2DKeyframeInput ): this;
	clearKeyframes(): this;
	getKeyframes(): Camera2DKeyframe[];
	evaluate( timeSeconds?: number ): Camera2DPose;
}

export interface Stage2DOptions {
	width?: number;
	height?: number;
	preset?: StagePresetName | string;
	origin?: StageOrigin2D;
	background?: ColorRepresentation | null;
	zStep?: number;
}

export interface Stage2DDisposeOptions {
	disposeResources?: boolean;
}

export declare class Stage2D {
	readonly isStage2D: true;
	width: number;
	height: number;
	origin: StageOrigin2D;
	zStep: number;
	scene: SceneLike;
	camera2D: Camera2D;
	camera: OrthographicCameraLike;
	root: GroupLike;
	layers: Map<string, ParallaxLayer2D>;

	constructor( options?: Stage2DOptions );

	createLayer( name: string, options?: ParallaxLayer2DOptions ): ParallaxLayer2D;
	getLayer( name: string ): ParallaxLayer2D | null;
	removeLayer( name: string ): ParallaxLayer2D | null;
	add<T extends Object3DLike>( object: T, layerName?: string, zOrder?: number ): T;
	setSize( width: number, height: number ): this;
	toStagePosition<T extends Vector2Like | Vector3Like = Vector3Like>( x: number, y: number, target?: T ): T;
	evaluate( timeSeconds?: number ): Camera2DPose;
	dispose( options?: Stage2DDisposeOptions ): void;
}

// ---------------------------------------------------------------------------
// StrokePath2D, Arrows & SVG Path Parser (`examples/jsm/2d/StrokePath2D.js`)
// ---------------------------------------------------------------------------

export type ArrowStyle2D = 'TRIANGLE' | 'CHEVRON' | 'DOT';
export type LineCap2D = 'round' | 'butt' | 'square';

export declare const ARROW_STYLES: Readonly<{
	TRIANGLE: 'TRIANGLE';
	CHEVRON: 'CHEVRON';
	DOT: 'DOT';
}>;

export declare const LINE_CAPS: Readonly<{
	ROUND: 'round';
	BUTT: 'butt';
	SQUARE: 'square';
}>;

export interface Point2D {
	x: number;
	y: number;
}

export type Point2DInput = Point2D | Vector2Like | Vector3Like | readonly [ number, number ];

export interface PathBounds2D {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
	width: number;
	height: number;
}

export interface ParsedSVGSubpath {
	points: Point2D[];
	closed: boolean;
	length: number;
}

export interface ParsedSVGPathData {
	subpaths: ParsedSVGSubpath[];
	totalLength: number;
	bounds: PathBounds2D;
}

export interface ParseSVGPathOptions {
	curveSegments?: number;
	flipY?: boolean;
	scale?: number;
	center?: boolean;
}

export declare function parseSVGPathData( d: string, options?: ParseSVGPathOptions ): ParsedSVGPathData;

export type StrokePath2DInput =
	| string
	| ReadonlyArray<Point2DInput>
	| Curve2DLike
	| ParsedSVGPathData;

export interface StrokePath2DOptions {
	strokeWidth?: number;
	color?: ColorRepresentation;
	opacity?: number;
	closed?: boolean;
	lineCap?: LineCap2D;
	miterLimit?: number;
	trimStart?: number;
	trimEnd?: number;
	arrowStart?: boolean;
	arrowEnd?: boolean;
	arrowStyle?: ArrowStyle2D;
	arrowSize?: number;
	curveSegments?: number;
	flipY?: boolean;
}

export interface PathSample2D {
	x: number;
	y: number;
	tx: number;
	ty: number;
	angle: number;
}

export declare class StrokePath2D implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isStrokePath2D: true;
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
	strokeWidth: number;
	color: ColorLike;
	opacity: number;
	lineCap: LineCap2D;
	miterLimit: number;
	arrowStart: boolean;
	arrowEnd: boolean;
	arrowStyle: ArrowStyle2D;
	arrowSize: number;
	trimStart: number;
	trimEnd: number;
	totalLength: number;
	bounds: PathBounds2D;
	material: MaterialLike;
	ribbonMesh: MeshLike;
	capsMesh: MeshLike | null;
	arrowStartMesh: MeshLike | null;
	arrowEndMesh: MeshLike | null;

	constructor( pathInput: StrokePath2DInput, options?: StrokePath2DOptions );

	getPointAndTangentAt( u: number ): PathSample2D;
	setTrim( start: number, end?: number ): this;
	setColor( color: ColorRepresentation ): this;
	setOpacity( opacity: number ): this;
	dispose(): void;
	add( ...objects: Object3DLike[] ): this;
	remove( ...objects: Object3DLike[] ): this;
	traverse( callback: ( object: Object3DLike ) => void ): void;
}

export interface Arrow2DOptions extends StrokePath2DOptions {
	curvature?: number;
}

export declare function createArrow2D(
	from: Point2DInput,
	to: Point2DInput,
	options?: Arrow2DOptions
): StrokePath2D;

export interface SVGIconPathDescriptor {
	d: string;
	strokeColor?: ColorRepresentation;
	color?: ColorRepresentation;
	strokeWidth?: number;
	fillColor?: ColorRepresentation | null;
	opacity?: number;
	closed?: boolean;
	lineCap?: LineCap2D;
	miterLimit?: number;
	arrowStart?: boolean;
	arrowEnd?: boolean;
	arrowStyle?: ArrowStyle2D;
	arrowSize?: number;
}

export interface SVGIcon2DOptions {
	name?: string;
	size?: number;
	strokeWidth?: number;
	color?: ColorRepresentation;
	strokeColor?: ColorRepresentation;
	fillColor?: ColorRepresentation | null;
	opacity?: number;
	lineCap?: LineCap2D;
	miterLimit?: number;
	curveSegments?: number;
	flipY?: boolean;
	stagger?: number;
	trimStart?: number;
	trimEnd?: number;
}

export interface SVGIcon2DGroup extends GroupLike {
	readonly isSVGIcon2D: true;
	size: number;
	stagger: number;
	bounds: PathBounds2D;
	paths: StrokePath2D[];
	fills: MeshLike[];
	setTrim( start: number, end?: number ): SVGIcon2DGroup;
	setColor( color: ColorRepresentation ): SVGIcon2DGroup;
	setOpacity( opacity: number ): SVGIcon2DGroup;
	dispose(): void;
}

export declare function createSVGIcon2D(
	svgPaths: string | ReadonlyArray<string | SVGIconPathDescriptor>,
	options?: SVGIcon2DOptions
): SVGIcon2DGroup;

// ---------------------------------------------------------------------------
// RichText2D, FlexContainer2D & FlowDiagram2D (`examples/jsm/2d/LayoutAndText2D.js`)
// ---------------------------------------------------------------------------

export interface RichTextSpan {
	text: string;
	color?: string;
	bold?: boolean;
	italic?: boolean;
	highlightBg?: string | null;
	scale?: number;
}

export type RichTextContent = string | ReadonlyArray<string | RichTextSpan>;
export type TextAlign2D = 'left' | 'center' | 'right';
export type TextRevealMode2D = 'word' | 'char' | 'character';

export interface RichText2DOptions {
	fontSize?: number;
	fontFamily?: string;
	color?: string;
	maxWidth?: number;
	lineHeight?: number;
	align?: TextAlign2D;
	pixelRatio?: number;
	padding?: number;
}

export interface RichText2DLine {
	tokens: Array<Record<string, unknown>>;
	text: string;
	width: number;
	height: number;
	y: number;
}

export interface Size2D {
	width: number;
	height: number;
}

export declare class RichText2D implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isRichText2D: true;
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
	options: Required<RichText2DOptions>;
	measuredWidth: number;
	measuredHeight: number;
	lines: RichText2DLine[];
	totalWords: number;
	totalChars: number;
	revealProgress: number;
	revealMode: 'word' | 'char';
	visibleWords: number;
	visibleChars: number;
	revealedText: string;
	mesh: MeshLike;

	constructor( content: RichTextContent, options?: RichText2DOptions );

	setContent( content: RichTextContent ): this;
	setRevealProgress( progress: number, mode?: TextRevealMode2D ): this;
	setOpacity( opacity: number ): this;
	getSize(): Size2D;
	dispose(): void;
	add( ...objects: Object3DLike[] ): this;
	remove( ...objects: Object3DLike[] ): this;
	traverse( callback: ( object: Object3DLike ) => void ): void;
}

export type FlexDirection2D = 'row' | 'column';
export type FlexAlignItems2D = 'start' | 'center' | 'end';
export type FlexJustifyContent2D = 'start' | 'center' | 'end' | 'space-between';

export interface PaddingEdges2D {
	top: number;
	right: number;
	bottom: number;
	left: number;
}

export type PaddingInput2D = number | Partial<PaddingEdges2D>;

export interface FlexContainer2DOptions {
	direction?: FlexDirection2D;
	gap?: number;
	padding?: PaddingInput2D;
	alignItems?: FlexAlignItems2D;
	justifyContent?: FlexJustifyContent2D;
	width?: number | null;
	height?: number | null;
	zStep?: number;
}

export interface FlexItemRect2D {
	child: Object3DLike;
	x: number;
	y: number;
	width: number;
	height: number;
	left: number;
	right: number;
	top: number;
	bottom: number;
}

export interface FlexLayoutResult2D {
	width: number;
	height: number;
	itemRects: FlexItemRect2D[];
}

export declare class FlexContainer2D implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isFlexContainer2D: true;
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
	direction: FlexDirection2D;
	gap: number;
	padding: PaddingEdges2D;
	alignItems: FlexAlignItems2D;
	justifyContent: FlexJustifyContent2D;
	explicitWidth: number | null;
	explicitHeight: number | null;
	zStep: number;
	measuredWidth: number;
	measuredHeight: number;

	constructor( options?: FlexContainer2DOptions );

	addChild( child: Object3DLike, sizeOverride?: Size2D | null ): this;
	removeChild( child: Object3DLike ): this;
	computeLayout(): FlexLayoutResult2D;
	getSize(): Size2D;
	add( ...objects: Object3DLike[] ): this;
	remove( ...objects: Object3DLike[] ): this;
	traverse( callback: ( object: Object3DLike ) => void ): void;
}

export interface FlowNodeSpec2D {
	id: string;
	label?: string;
	sublabel?: string;
	x?: number;
	y?: number;
	width?: number;
	height?: number;
	color?: string;
	borderColor?: string;
	textColor?: string;
	sublabelColor?: string;
	cornerRadius?: number;
	enterTime?: number;
}

export interface FlowEdgeSpec2D {
	from: string;
	to: string;
	color?: string;
	curvature?: number;
	strokeWidth?: number;
	arrowEnd?: boolean;
	arrowSize?: number;
	enterTime?: number;
	drawDuration?: number;
	easing?: string;
}

export interface FlowDiagramSpec2D {
	nodes?: ReadonlyArray<FlowNodeSpec2D>;
	edges?: ReadonlyArray<FlowEdgeSpec2D>;
}

export interface FlowSpringOptions {
	stiffness?: number;
	damping?: number;
	mass?: number;
}

export interface FlowDiagram2DOptions {
	defaultNodeWidth?: number;
	defaultNodeHeight?: number;
	defaultNodeColor?: string;
	defaultBorderColor?: string;
	defaultTextColor?: string;
	defaultSublabelColor?: string;
	defaultEdgeColor?: string;
	defaultStrokeWidth?: number;
	defaultArrowSize?: number;
	defaultDrawDuration?: number;
	cornerRadius?: number;
	edgePadding?: number;
	spring?: FlowSpringOptions;
	pixelRatio?: number;
	zStep?: number;
}

export interface FlowNodeRecord2D {
	id: string;
	group: GroupLike;
	x: number;
	y: number;
	width: number;
	height: number;
	enterTime: number;
	scale: number;
	spec: Required<FlowNodeSpec2D>;
}

export interface FlowEdgeRecord2D {
	from: string;
	to: string;
	start: [ number, number ];
	end: [ number, number ];
	arrow: StrokePath2D;
	enterTime: number;
	drawDuration: number;
	easing: string;
	progress: number;
	spec: FlowEdgeSpec2D;
}

export interface FlowDiagramEvaluateResult {
	timeSeconds: number;
	visibleNodes: number;
	completedEdges: number;
	nodeScales: Record<string, number>;
	edgeProgress: number[];
}

export declare class FlowDiagram2D implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isFlowDiagram2D: true;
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
	options: Required<Omit<FlowDiagram2DOptions, 'spring'>> & { spring: Required<FlowSpringOptions> };
	nodeMap: Map<string, GroupLike>;
	nodes: FlowNodeRecord2D[];
	edges: FlowEdgeRecord2D[];
	measuredWidth: number;
	measuredHeight: number;

	constructor( spec?: FlowDiagramSpec2D, options?: FlowDiagram2DOptions );

	evaluate( timeSeconds: number ): FlowDiagramEvaluateResult;
	getSize(): Size2D;
	dispose(): void;
	add( ...objects: Object3DLike[] ): this;
	remove( ...objects: Object3DLike[] ): this;
	traverse( callback: ( object: Object3DLike ) => void ): void;
}

// ---------------------------------------------------------------------------
// Puppet2D & 2D Analytical IK (`examples/jsm/2d/Puppet2D.js`)
// ---------------------------------------------------------------------------

export type Puppet2DArchetypeName = 'EXPLAINER_MASCOT' | 'KURZGESAGT_BIRD' | 'FLAT_PRESENTER';
export type Puppet2DExpression = 'neutral' | 'happy' | 'surprised' | 'focused';
export type Puppet2DGesture = 'idle' | 'wave' | 'present_right' | 'present_left' | 'walk';
export type Puppet2DSide = 'left' | 'right' | 'L' | 'R' | string;

export interface Puppet2DProportions {
	readonly widthRatio: number;
	readonly legHeight: number;
	readonly thighLength: number;
	readonly shinLength: number;
	readonly hipHalfWidth: number;
	readonly torsoWidth: number;
	readonly torsoHeight: number;
	readonly shoulderX: number;
	readonly shoulderY: number;
	readonly upperArmLength: number;
	readonly forearmLength: number;
	readonly limbThickness: number;
	readonly headRadiusX: number;
	readonly headRadiusY: number;
	readonly headCenterY: number;
	readonly eyeOffsetX: number;
	readonly eyeOffsetY: number;
	readonly eyeRadius: number;
	readonly mouthOffsetY: number;
	readonly mouthWidth: number;
}

export interface Puppet2DPalette {
	body: string;
	bodyAccent: string;
	head: string;
	accent: string;
	hair?: string;
	limb: string;
	hand: string;
	leg: string;
	shoe: string;
	eyeSclera: string;
	eyePupil: string;
	eyelid: string;
	brow: string;
	mouth: string;
	mouthDetail: string;
	[ key: string ]: string | undefined;
}

export interface Puppet2DArchetypeSpec {
	readonly id: Puppet2DArchetypeName;
	readonly label: string;
	readonly style: 'geometric_mascot' | 'vector_bird' | 'editorial_human';
	readonly proportions: Puppet2DProportions;
	readonly palette: Readonly<Puppet2DPalette>;
}

export declare const PUPPET_2D_ARCHETYPES: Readonly<Record<Puppet2DArchetypeName, Puppet2DArchetypeSpec>>;

export interface IK2DResult {
	angle1: number;
	angle2: number;
	elbowX: number;
	elbowY: number;
	endX: number;
	endY: number;
}

export declare function solveIK2D(
	rootX: number,
	rootY: number,
	targetX: number,
	targetY: number,
	len1: number,
	len2: number,
	bendDir?: number
): IK2DResult;

export interface LipSyncStateLike {
	jawOpen?: number;
	lipWide?: number;
	lipRound?: number;
}

export interface LipSyncTrackLike {
	evaluate( timeSeconds: number ): LipSyncStateLike;
}

export interface Puppet2DOptions {
	archetype?: Puppet2DArchetypeName | string;
	height?: number;
	palette?: Partial<Puppet2DPalette>;
	seed?: number | string;
	zStep?: number;
}

export interface Puppet2DParts {
	hips: GroupLike;
	torso: GroupLike;
	head: GroupLike;
	eyeL: GroupLike;
	eyeR: GroupLike;
	lidL: GroupLike;
	lidR: GroupLike;
	mouth: GroupLike;
	upperArmL: GroupLike;
	forearmL: GroupLike;
	upperArmR: GroupLike;
	forearmR: GroupLike;
	thighL: GroupLike;
	shinL: GroupLike;
	thighR: GroupLike;
	shinR: GroupLike;
}

export interface Puppet2DEvaluateOptions {
	gesture?: Puppet2DGesture | string;
	lipSyncTrack?: LipSyncTrackLike | null;
	expression?: Puppet2DExpression | string;
	expressionWeight?: number;
	autoBlink?: boolean;
	blinkOverride?: number;
	breathRate?: number;
	breathAmp?: number;
}

export interface Puppet2DEvaluateResult {
	timeSeconds: number;
	gesture: string;
	blink: number;
	jawOpen: number;
	mouthWidth: number;
	expression: Puppet2DExpression;
}

export declare class Puppet2D implements GroupLike {
	readonly isObject3D: true;
	readonly isGroup: true;
	readonly isPuppet2D: true;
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
	archetype: Puppet2DArchetypeName;
	height: number;
	zStep: number;
	seed: number | string;
	palette: Puppet2DPalette;
	parts: Puppet2DParts;
	ikTargets: {
		handL: Vector2ObjectLike;
		handR: Vector2ObjectLike;
		footL: Vector2ObjectLike;
		footR: Vector2ObjectLike;
	};

	constructor( options?: Puppet2DOptions );

	setHandTarget( side: Puppet2DSide, x: number, y: number, bendDir?: number ): IK2DResult;
	setFootTarget( side: Puppet2DSide, x: number, y: number, bendDir?: number ): IK2DResult;
	setExpression( name: Puppet2DExpression | string, weight?: number ): this;
	setMouthOpen( jawOpen: number, mouthWidth?: number ): this;
	applyLipSync( lipSyncTrack: LipSyncTrackLike | null, timeSeconds: number ): LipSyncStateLike | null;
	setBlink( amount: number ): this;
	getSize(): Size2D;
	evaluate( timeSeconds: number, options?: Puppet2DEvaluateOptions ): Puppet2DEvaluateResult;
	dispose(): void;
	add( ...objects: Object3DLike[] ): this;
	remove( ...objects: Object3DLike[] ): this;
	traverse( callback: ( object: Object3DLike ) => void ): void;
}

// ---------------------------------------------------------------------------
// BezierMask2D — Animated Bézier Roto Masks (`examples/jsm/2d/BezierMask2D.js`)
// ---------------------------------------------------------------------------

export type MaskShapePresetName =
	| 'ELLIPSE'
	| 'ROUNDED_RECT'
	| 'STAR'
	| 'DIAGONAL_WIPE'
	| 'DIAMOND';

export declare const MASK_SHAPE_PRESETS: Readonly<Record<MaskShapePresetName, MaskShapePresetName>>;

export interface BezierMaskKnot {
	x: number;
	y: number;
	inX?: number;
	inY?: number;
	outX?: number;
	outY?: number;
}

export declare function evaluateCubicBezier2D(
	p0: Point2D,
	p1: Point2D,
	p2: Point2D,
	p3: Point2D,
	t: number,
	target?: Point2D
): Point2D;

export declare function sampleClosedMaskContour(
	knots: ReadonlyArray<BezierMaskKnot>,
	segmentsPerSpan?: number
): Float32Array;

export interface PresetMaskKnotsOptions {
	cx?: number;
	cy?: number;
	rx?: number;
	ry?: number;
	width?: number;
	height?: number;
	cornerRadius?: number;
	points?: number;
	innerRatio?: number;
	angleDeg?: number;
	progress?: number;
}

export declare function createPresetMaskKnots(
	presetName: MaskShapePresetName | string,
	options?: PresetMaskKnotsOptions
): BezierMaskKnot[];

export interface BezierMask2DOptions {
	width?: number;
	height?: number;
	knots?: ReadonlyArray<BezierMaskKnot>;
	feather?: number;
	invert?: boolean;
	opacity?: number;
	segmentsPerSpan?: number;
	useCanvas?: boolean;
}

export interface BezierMaskEvaluation {
	time: number;
	coverage: number;
	inverted: boolean;
	feather: number;
	texture: Record<string, unknown>;
}

export declare class BezierMask2D {
	readonly isBezierMask2D: true;
	readonly width: number;
	readonly height: number;
	feather: number;
	invert: boolean;
	opacity: number;
	segmentsPerSpan: number;
	maskRGBA: Uint8Array;
	texture: Record<string, unknown>;

	constructor( options?: BezierMask2DOptions );

	static fromPreset(
		presetName: MaskShapePresetName | string,
		options?: BezierMask2DOptions & PresetMaskKnotsOptions
	): BezierMask2D;

	addKeyframe( timeSeconds: number, knots: ReadonlyArray<BezierMaskKnot> ): this;
	clearKeyframes(): this;
	interpolateKnots( timeSeconds: number ): BezierMaskKnot[];
	evaluate( timeSeconds?: number ): this;
	pointInMask( nx: number, ny: number ): boolean;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// Surface2DAnimation (2D Animations on Any 3D Object)
// ---------------------------------------------------------------------------

export type Surface2DProjectionMode =
	| 'FLAT_PLANE'
	| 'SPHERICAL_PATCH'
	| 'CYLINDRICAL_PATCH'
	| 'ELLIPSOIDAL_PATCH'
	| 'MATERIAL_MAP'
	| 'EMISSIVE_SCREEN';

export declare const SURFACE_2D_PROJECTIONS: Readonly<{
	FLAT_PLANE: 'FLAT_PLANE';
	SPHERICAL_PATCH: 'SPHERICAL_PATCH';
	CYLINDRICAL_PATCH: 'CYLINDRICAL_PATCH';
	ELLIPSOIDAL_PATCH: 'ELLIPSOIDAL_PATCH';
	MATERIAL_MAP: 'MATERIAL_MAP';
	EMISSIVE_SCREEN: 'EMISSIVE_SCREEN';
}>;

export interface ConformalSurfaceGeometryOptions {
	projection?: Surface2DProjectionMode | string;
	radius?: number;
	radiusX?: number;
	radiusY?: number;
	radiusZ?: number;
	width?: number;
	height?: number;
	arcHorizontal?: number;
	arcVertical?: number;
	surfaceOffset?: number;
	segmentsX?: number;
	segmentsY?: number;
}

export declare function createConformalSurfaceGeometry(
	options?: ConformalSurfaceGeometryOptions
): Record<string, unknown>;

export interface Surface2DAnimationOptions {
	width?: number;
	height?: number;
	fps?: number;
	projection?: Surface2DProjectionMode | string;
	draw?: ( ctx: Record<string, unknown>, timeSeconds: number, state: Record<string, unknown> ) => void;
	flipbook?: {
		image?: unknown;
		texture?: Record<string, unknown>;
		cols?: number;
		rows?: number;
		frameCount?: number;
		fps?: number;
		loop?: boolean;
		startFrame?: number;
		frameOrder?: ReadonlyArray<number>;
	};
	stage2D?: Stage2D;
	frames?: ReadonlyArray<unknown>;
	emissive?: boolean;
	emissiveColor?: ColorRepresentation;
	emissiveIntensity?: number;
	transparent?: boolean;
	alphaTest?: number;
	roughness?: number;
	metalness?: number;
	background?: string | null;
	anisotropy?: number;
}

export declare class Surface2DAnimation {
	readonly isSurface2DAnimation: true;
	readonly width: number;
	readonly height: number;
	readonly mode: string;
	readonly texture: Record<string, unknown>;
	readonly material: Record<string, unknown> | null;
	readonly drawCount: number;
	readonly cacheHits: number;
	currentTime: number;
	fps: number;
	emissive: boolean;

	constructor( options?: Surface2DAnimationOptions );

	setDrawCallback( drawFn: ( ctx: Record<string, unknown>, timeSeconds: number, state: Record<string, unknown> ) => void ): this;
	setRenderer( renderer: Record<string, unknown> | null ): this;
	markDirty(): this;
	setFrame( frameIndex: number ): this;
	renderStage( renderer: Record<string, unknown>, timeSeconds?: number ): this;
	evaluate( timeSeconds?: number, renderer?: Record<string, unknown> | null ): Record<string, unknown>;
	getPixelBuffer(): Uint8Array;
	getAlphaCoverage( threshold?: number ): number;
	createMaterial( options?: Record<string, unknown> ): Record<string, unknown>;
	attachToMesh( targetMesh: Object3DLike, options?: Record<string, unknown> ): Object3DLike;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// Animated2DFaceRig (Stylized 2D Facial Animation on 3D Characters)
// ---------------------------------------------------------------------------

export type Face2DStyleName =
	| 'PIXAR_VECTOR'
	| 'ANIME_CEL'
	| 'LEGO_MINIFIG'
	| 'ROBOT_LED'
	| 'MINIMAL_MOTION';

export type Face2DExpressionName =
	| 'NEUTRAL'
	| 'HAPPY'
	| 'EXCITED'
	| 'SAD'
	| 'ANGRY'
	| 'SURPRISED'
	| 'SMUG'
	| 'WORRIED'
	| 'WINK_LEFT'
	| 'WINK_RIGHT'
	| 'SLEEPY'
	| 'DETERMINED';

export type Viseme2DCode =
	| 'sil'
	| 'PP'
	| 'FF'
	| 'TH'
	| 'DD'
	| 'kk'
	| 'CH'
	| 'SS'
	| 'nn'
	| 'RR'
	| 'aa'
	| 'E'
	| 'ih'
	| 'oh'
	| 'ou';

export declare const FACE_2D_STYLES: Readonly<Record<Face2DStyleName, Readonly<Record<string, unknown>>>>;
export declare const FACE_2D_EXPRESSIONS: Readonly<Record<Face2DExpressionName, Readonly<Record<string, unknown>>>>;
export declare const VISEME_2D_SHAPES: Readonly<Record<Viseme2DCode, Readonly<{
	open: number;
	width: number;
	round: number;
	teeth: number;
	tongue: number;
	lipPress: number;
}>>>;

export interface Animated2DFaceRigOptions {
	style?: Face2DStyleName | string;
	expression?: Face2DExpressionName | string;
	width?: number;
	height?: number;
	projection?: Surface2DProjectionMode | string;
	stepFps?: number;
	autoBlink?: boolean;
	autoSaccades?: boolean;
	seed?: number;
	emissive?: boolean;
	emissiveIntensity?: number;
	palette?: Record<string, unknown>;
	background?: string | null;
}

export interface Animated2DFaceEvaluation {
	time: number;
	expression: string;
	viseme: string;
	blinkAmount: number;
	gazeX: number;
	gazeY: number;
	mouthOpen: number;
	frameIndex: number;
}

export declare class Animated2DFaceRig {
	readonly isAnimated2DFaceRig: true;
	readonly surface: Surface2DAnimation;
	readonly texture: Record<string, unknown>;
	headObject: Object3DLike | null;
	patchMesh: Object3DLike | null;
	style: string;
	expression: string;
	autoBlink: boolean;
	autoSaccades: boolean;

	constructor( options?: Animated2DFaceRigOptions );

	setStyle( styleName: Face2DStyleName | string, paletteOverrides?: Record<string, unknown> ): this;
	setExpression( name: Face2DExpressionName | string, weight?: number ): this;
	addExpressionKeyframe( timeSeconds: number, name: Face2DExpressionName | string, transitionDuration?: number ): this;
	clearExpressionKeyframes(): this;
	setLipSyncTrack( lipSyncTrack: Record<string, unknown> | null ): this;
	setViseme( visemeCode: Viseme2DCode | string, intensity?: number ): this;
	setVisemeSequence( visemesOrText: string | ReadonlyArray<string | Record<string, unknown>>, options?: Record<string, unknown> ): this;
	setEmotionBadge( badgeName: string | null ): this;
	setGaze( x: number, y: number ): this;
	lookAtWorld( worldPos: Vector3Like | readonly [ number, number, number ], headObject?: Object3DLike | null ): this;
	evaluateAutoBlink( timeSeconds: number ): number;
	attachToHead( headObject: Object3DLike, options?: Record<string, unknown> ): Object3DLike;
	evaluate( timeSeconds?: number ): Animated2DFaceEvaluation;
	dispose( options?: { restore3DFeatures?: boolean } ): void;
}

export declare function attach2DFaceToCharacter(
	characterOrHead: Object3DLike | Record<string, unknown>,
	options?: Animated2DFaceRigOptions & {
		hide3DFeatures?: boolean;
		projection?: Surface2DProjectionMode | string;
		arcHorizontal?: number;
		arcVertical?: number;
		surfaceOffset?: number;
		axis?: string | Vector3Like | readonly [ number, number, number ];
	}
): {
	rig: Animated2DFaceRig;
	head: Object3DLike;
	patch: Object3DLike;
	hiddenFeatures: Object3DLike[];
	dispose: ( options?: { restore3DFeatures?: boolean } ) => void;
};
