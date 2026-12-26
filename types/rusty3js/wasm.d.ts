/**
 * TypeScript declarations for `rusty3js/wasm` (`examples/jsm/wasm/RustyWasmCore.js`).
 *
 * Universal Rust/WebAssembly acceleration bridge (`rusty3js_core.wasm`) with automatic
 * synchronous Node.js loading, async browser initialization, and transparent pure-JS fallback.
 */

export type RGBAByteBuffer = Uint8Array | Uint8ClampedArray;

export interface RustyWasmInfo {
	readonly ready: boolean;
	readonly enabled: boolean;
	readonly version: number;
	readonly memoryBytes: number;
	readonly kernels: ReadonlyArray<string>;
}

export interface WasmSSIMResult {
	ssim: number;
	minBlockSSIM: number;
	blocksEvaluated: number;
}

export interface WasmBlankResult {
	meanLuma: number;
	stdLuma: number;
	finiteCount: number;
}

export interface WasmScopeSettings {
	stride: number;
	bins: number;
	columns: number;
	waveBins: number;
	paradeColumns: number;
	size: number;
	shown: Float32Array;
	light: Float32Array;
	isLinear: boolean;
}

export interface WasmScopeCounts {
	bytes: Uint32Array;
	parade: Uint32Array;
	waves: Uint32Array;
	ranges: Float32Array;
	levels: Uint32Array;
	cells: Uint32Array;
	stops: Uint32Array;
	sums: Float64Array;
}

export interface WasmLightSettings {
	stride: number;
	mask: RGBAByteBuffer | null;
	normals: RGBAByteBuffer | null;
	direction: readonly [ number, number, number ];
	light: Float64Array;
	shown: Float64Array;
	plain: Float64Array;
	clip: number;
	bins: Uint32Array;
	reds: Float64Array;
}

export interface WasmSynthTrackResult {
	left: Float32Array;
	right: Float32Array;
	mono: Float32Array;
}

export interface WasmTerrainParams {
	width: number;
	depth: number;
	segmentsX: number;
	segmentsZ: number;
	heightScale: number;
	frequency: number;
	octaves: number;
	lacunarity: number;
	gain: number;
	ridgeWeight: number;
	terraceSteps: number;
	terraceSharpness: number;
	plinthFlatness: number;
	plinthRadius: number;
	islandFalloff: number;
	seaLevel: number;
	rockSlopeStart: number;
	rockSlopeEnd: number;
	snowAltStart: number;
	snowAltEnd: number;
	baseSeed: number;
	ridgeSeed: number;
	detailSeed: number;
	vertexColors: boolean;
	palette: Float32Array | null;
}

export interface WasmTerrainResult {
	heights: Float32Array;
	positions: Float32Array;
	normals: Float32Array;
	uvs: Float32Array;
	altitudes: Float32Array;
	slopes: Float32Array;
	colors: Float32Array | null;
	minHeight: number;
	maxHeight: number;
	radius: number;
}

export declare const KERNEL_NAMES: ReadonlyArray<string>;

export declare function initRustyWasm(
	source?: string | URL | ArrayBuffer | Uint8Array | Response
): Promise<boolean>;

export declare function isRustyWasmReady(): boolean;

export declare function setRustyWasmEnabled( enabled: boolean ): void;

export declare function getRustyWasmInfo(): RustyWasmInfo;

export declare function wasmCompareFrames(
	rgbaA: RGBAByteBuffer,
	rgbaB: RGBAByteBuffer,
	threshold?: number,
	includeAlpha?: boolean
): { squares: number; sum: number; maxAbsDiff: number; changedPixels: number } | null;

export declare function wasmComputeSSIM(
	rgbaA: RGBAByteBuffer,
	rgbaB: RGBAByteBuffer,
	width: number,
	height: number,
	windowSize: number,
	stride: number,
	k1: number,
	k2: number,
	dynamicRange: number
): WasmSSIMResult | null;

export declare function wasmComputeDiffHeatmap(
	rgbaA: RGBAByteBuffer,
	rgbaB: RGBAByteBuffer,
	colours: Uint8ClampedArray
): Uint8ClampedArray | null;

export declare function wasmDetectBlank(
	rgba: RGBAByteBuffer,
	width: number,
	height: number,
	stride?: number
): WasmBlankResult | null;

export declare function wasmCountScopes(
	rgba: RGBAByteBuffer,
	width: number,
	height: number,
	settings: WasmScopeSettings
): WasmScopeCounts | null;

export declare function wasmMeasureLight(
	rgba: RGBAByteBuffer,
	width: number,
	height: number,
	settings: WasmLightSettings
): Float64Array | null;

export declare function wasmMeasureSpectra(
	samples: Float32Array,
	window: Float32Array,
	starts: Int32Array,
	edges: Uint32Array,
	loud: boolean
): Float32Array | null;

export declare function wasmRenderNotes(
	notes: Float64Array,
	count: number,
	seed: number,
	fade: number
): WasmSynthTrackResult | null;

export declare function wasmPcm16( left: Float32Array, right: Float32Array, out: Int16Array ): boolean;
export declare function wasmMixSources(
	sources: Array<{ samples: Float32Array; blocks: Float64Array; first: number; share: number; loop: boolean }>,
	count: number,
	room: { delays: Uint32Array; from: number; to: number; keep: number; gain: number } | null
): { left: Float32Array; right: Float32Array } | null;

export declare function wasmPoissonDiskSample2D(
	minX: number,
	maxX: number,
	minZ: number,
	maxZ: number,
	minDistance: number,
	maxPoints: number,
	k: number,
	seed: number
): Float64Array | null;

export declare function wasmGenerateTerrainHeightfield(
	params: WasmTerrainParams
): WasmTerrainResult | null;

export declare function wasmMountainField(
	places: Float64Array,
	octaves: number,
	settings: number[]
): Float64Array | null;

export declare function wasmSlideDown(
	heights: Float32Array,
	width: number,
	passes: number,
	drop: number
): boolean;

export declare function wasmPlantTrees(
	heights: Float32Array,
	segments: number,
	count: number,
	seed: number,
	settings: number[]
): { count: number; places: Float64Array; drifts: Float32Array; states: Uint32Array } | null;

export declare function wasmSubdivideMesh(
	positions: Float32Array,
	indices: Uint32Array,
	levels: number,
	quads?: boolean,
	texture?: { uvs: Float32Array; corners: Uint32Array | null; points: Uint32Array | null } | null,
	exp?: object | null
): { positions: Float32Array; normals: Float32Array; uvs: Float32Array | null; indices: Uint32Array } | null;

export declare function wasmSmoothTaubinMesh(
	positions: Float32Array,
	indices: Uint32Array,
	iterations: number,
	lambda: number,
	mu: number,
	preserveBoundary?: boolean,
	exp?: object | null
): Float32Array | null;

export declare function wasmDisplaceMeshFbm(
	positions: Float32Array,
	normals: Float32Array,
	strength: number,
	frequency: number,
	octaves: number,
	seed: number,
	exp?: object | null
): Float32Array | null;

export declare function wasmRecomputeSmoothNormals(
	positions: Float32Array,
	indices: Uint32Array,
	exp?: object | null
): Float32Array | null;

export interface WasmWeldAttribute {
	readonly array: ArrayLike<number>;
	readonly itemSize: number;
	readonly count: number;
}

export declare function wasmWeldVertices(
	attributes: ReadonlyArray<WasmWeldAttribute>,
	count: number,
	index: { readonly array: ArrayLike<number>; readonly count: number } | null,
	multiplier: number,
	additive: number
): { indices: Uint32Array; sourceIndices: Uint32Array } | null;

export declare function wasmCreasedNormals(
	positions: Float32Array,
	creaseDot: number,
	hashMultiplier: number
): Float32Array | null;

export declare function wasmEncodeEXRBlock(
	data: Float32Array | Uint16Array,
	width: number,
	height: number,
	firstLine: number,
	lines: number,
	half: boolean,
	step: 0 | 1 | 2
): { data: Uint8Array | null; clamped: number } | null;

export declare function wasmUnpackEXRBlock(
	data: Uint8Array,
	width: number,
	lines: number,
	pixelBytes: number,
	pizWords?: 0 | 1 | 2
): Uint8Array | null;

export declare function wasmInflate( data: Uint8Array, start: number, size: number ): Uint8Array | null;

export declare function wasmCheckChart(
	positions: ReadonlyArray<{ x: number; y: number; z: number }>,
	triangles: ReadonlyArray<ArrayLike<number>>,
	uv: ReadonlyArray<ArrayLike<number>>,
	worldArea: number,
	maxStretch: number,
	maxAreaRatio: number
): { valid: boolean; area: number; maxStretch: number } | null;

export declare function wasmSolveLSCM(
	positions: ReadonlyArray<{ x: number; y: number; z: number }>,
	triangles: ReadonlyArray<ArrayLike<number>>,
	initial: ReadonlyArray<ArrayLike<number>>
): Array<[ number, number ]> | null;

export declare function wasmGroupHalfEdges(
	start: Uint32Array,
	end: Uint32Array
): { first: Uint32Array; next: Uint32Array } | null;

export declare function wasmEdgeSplit(
	positions: Float32Array,
	index: Uint16Array | Uint32Array,
	cutOff: number
): { index: Uint32Array; sources: Uint32Array } | null;

export declare function wasmVoxelizeTriangles(
	geometries: ReadonlyArray<{ positions: ArrayLike<number>; index: ArrayLike<number> | null }>,
	draws: ReadonlyArray<{
		geometry: number;
		start: number;
		matrix: ArrayLike<number>;
		colors: Uint32Array;
		emissive: Float64Array | null;
	}>,
	lo: { x: number; y: number; z: number },
	voxelSize: number,
	dims: { x: number; y: number; z: number },
	voxels: Uint8Array
): { triangles: number; emissive: Uint16Array | null } | null;

export declare function wasmFloodFillAir(
	voxels: Uint8Array,
	vx: number,
	vy: number,
	vz: number,
	seeds: ReadonlyArray<number>
): Uint8Array | null;

export declare function wasmBuildVoxelMesh(
	data: Uint8Array,
	size: { x: number; y: number; z: number },
	palette: Float32Array
): { positions: Float32Array; normals: Float32Array; colors: Float32Array; index: Uint32Array; used: Uint8Array } | null;

export declare function wasmConvexHull( coordinates: Float64Array ): { tolerance: number; faces: Int32Array } | null;

export declare function wasmIsSolid( positions: Float32Array, index: ArrayLike<number> | null ): boolean | null;

export declare function wasmFillSolid(
	meshes: ReadonlyArray<{ positions: Float32Array; index: ArrayLike<number> | null; matrices: ReadonlyArray<{ elements: ArrayLike<number> }> }>,
	boundsMin: { x: number; y: number; z: number },
	voxelSize: number,
	gridSize: { x: number; y: number; z: number },
	target: Uint8Array
): boolean;

export declare function wasmGroupPoints(
	points: Float64Array,
	scale: number,
	offset: number
): { groups: Uint32Array; count: number } | null;

export declare function wasmWeldPoints(
	points: Float64Array,
	tolerance: number
): { groups: Uint32Array; count: number } | null;

export declare function wasmParseNumbers( text: string, commas?: boolean, integers?: boolean, columns?: number ): Float64Array | null;

export declare function wasmParseTriples( text: string ): Float64Array | null;
export declare function wasmPrintRows( row: string, values: Float64Array ): string | null;
export declare function wasmParseFacets(
	data: string | ArrayBuffer
): { position: Float32Array; normal: Float32Array; solids: Array<{ text: string; start: number; count: number }> } | null;

export declare function wasmParseOBJ( text: string ): {
	vertices: Float64Array;
	colors: Float64Array | null;
	positions: Float32Array;
	normals: Float32Array;
	uvs: Float32Array;
	corners: Uint32Array;
	lines: string[];
	triangles: number[];
	mapped: boolean[];
} | null;

export declare function wasmXpbdStepCloth( state: Record<string, unknown>, exp?: Record<string, unknown> | null ): boolean;

export declare function wasmXpbdStepRigidBodies( state: Record<string, unknown>, exp?: Record<string, unknown> | null ): boolean;

export declare function wasmBakeIrradianceProbesSH( params: Record<string, unknown> ): Float32Array | null;

export declare function wasmSdfSampleGrid(
	ops: Float32Array,
	opCount: number,
	minX: number,
	minY: number,
	minZ: number,
	maxX: number,
	maxY: number,
	maxZ: number,
	nx: number,
	ny: number,
	nz: number,
	exp?: object | null
): Float32Array | null;

export declare function wasmSdfMeshSurfaceNets(
	ops: Float32Array,
	opCount: number,
	minX: number,
	minY: number,
	minZ: number,
	maxX: number,
	maxY: number,
	maxZ: number,
	nx: number,
	ny: number,
	nz: number,
	exp?: object | null
): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } | null;

export declare function wasmBakeMeshAOBentThickness(
	positions: Float32Array,
	normals: Float32Array,
	uvs: Float32Array,
	indices: Uint32Array,
	width: number,
	height: number,
	samples: number,
	maxDistance: number,
	bias: number,
	dilationPx: number,
	bakeThickness: boolean
): { aoRGBA: Uint8Array; bentRGBA: Uint8Array; thickRGBA: Uint8Array | null; covered: number } | null;

export declare function wasmBakeHighToLowNormal(
	lowPos: Float32Array,
	lowNorm: Float32Array,
	lowUv: Float32Array,
	lowIdx: Uint32Array,
	hiPos: Float32Array,
	hiNorm: Float32Array,
	hiIdx: Uint32Array,
	width: number,
	height: number,
	cageOffset: number,
	maxRayDistance: number,
	dilationPx: number
): { normalRGBA: Uint8Array; hits: number } | null;

export declare function wasmGenerateSeamlessPBRMaps(
	width: number,
	height: number,
	presetId: number,
	seed: number,
	scale: number,
	normalStrength: number,
	baseR: number,
	baseG: number,
	baseB: number
): { albedoRGBA: Uint8Array; normalRGBA: Uint8Array; roughRGBA: Uint8Array; aoRGBA: Uint8Array } | null;

export declare function wasmTrackPoints(
	prevRGBA: RGBAByteBuffer,
	currRGBA: RGBAByteBuffer,
	width: number,
	height: number,
	maxFeatures?: number
): Float32Array | null;

export declare function wasmExtractSubjectMatte(
	currRGBA: RGBAByteBuffer,
	prevRGBA: RGBAByteBuffer | null,
	width: number,
	height: number,
	sensitivity?: number
): { matteRGBA: Uint8Array; foregroundPixels: number } | null;

export interface WasmVoronoiFractureResult {
	positions: Float32Array;
	normals: Float32Array;
	uvs: Float32Array;
	shardOffsets: Uint32Array;
	shardCounts: Uint32Array;
	centroids: Float32Array;
	volumes: Float32Array;
	vertexCount: number;
}

export declare function wasmFractureVoronoiBox(
	sx: number,
	sy: number,
	sz: number,
	seeds: Float32Array | ArrayLike<number>,
	seedCount: number
): WasmVoronoiFractureResult | null;

export declare function wasmColorStats( rgba: RGBAByteBuffer, count: number ): Float64Array | null;

export declare function wasmMatchFrameColor(
	srcRGBA: RGBAByteBuffer,
	targetStats6: Float32Array | ArrayLike<number>,
	width: number,
	height: number,
	strength?: number,
	sourceStats?: Float64Array | null
): Uint8Array | null;

export declare function wasmSortSplatsByDepth(
	positions: Float32Array | ArrayLike<number>,
	count: number,
	camX: number,
	camY: number,
	camZ: number,
	fwdX: number,
	fwdY: number,
	fwdZ: number,
	order?: Uint32Array | null
): Uint32Array | null;

export interface WasmSplats {
	pack( order: Uint32Array, view: ArrayLike<number>, matrices: Float32Array, colours: Float32Array ): boolean;
	dispose(): void;
}

export declare function wasmLoadSplats( splats: Float32Array ): WasmSplats | null;

export interface WasmSmartMaterialResult {
	albedoRGBA: Uint8Array;
	roughRGBA: Uint8Array;
	metalRGBA: Uint8Array;
	ormRGBA: Uint8Array;
}

export declare function wasmBakeSmartMaterialMaps(
	width: number,
	height: number,
	aoRGBA: RGBAByteBuffer | null,
	curvRGBA: RGBAByteBuffer | null,
	params21: Float32Array | ArrayLike<number>,
	seed?: number
): WasmSmartMaterialResult | null;

export interface WasmFluidSmokeState {
	nx: number;
	ny: number;
	dt: number;
	vorticity: number;
	buoyancy: number;
	dissipation: number;
	u: Float32Array;
	v: Float32Array;
	dens: Float32Array;
	temp: Float32Array;
	solid?: Uint8Array | null;
}

export declare function wasmStepFluidSmoke2D( state: WasmFluidSmokeState ): boolean;

export declare function wasmPlaceTriangles(
	inputs: Array<Float64Array | Float32Array | Uint32Array>,
	outputs: Array<Float32Array | Uint32Array>
): number | null;

export declare function wasmSquarePicture(
	rgba: Uint8Array | Uint8ClampedArray,
	width: number,
	height: number,
	size: number,
	flipY?: boolean,
	curve?: Float32Array | null
): Uint8Array | null;

export interface WasmBVHSahResult {
	nodes: Float32Array;
	nodesU32: Uint32Array;
	triOrder: Uint32Array;
	nodeCount: number;
}

export declare function wasmBuildBVHSah(
	triVerts: Float32Array | ArrayLike<number>,
	triCount?: number,
	maxLeafTris?: number
): WasmBVHSahResult | null;

export declare function wasmLeafTriangles(
	shapes: Array<Float32Array>,
	triOrder: Uint32Array,
	nodesU32: Uint32Array | null,
	packed: Array<Float32Array>
): number | null;

export interface WasmMicroPBRResult {
	albedoRGBA: Uint8Array;
	normalRGBA: Uint8Array;
	roughnessRGBA: Uint8Array;
	aoRGBA: Uint8Array;
}

export declare function wasmSynthesizeMicroPBR(
	presetId: number,
	width: number,
	height: number,
	seed?: number,
	detailScale?: number,
	normalStrength?: number
): WasmMicroPBRResult | null;

export interface WasmImageToPBRResult {
	albedoRGBA: Uint8Array;
	normalRGBA: Uint8Array;
	roughnessRGBA: Uint8Array;
	aoRGBA: Uint8Array;
	heightRGBA: Uint8Array;
}

export declare function wasmDecomposeImageToPBR(
	srcRGBA: Uint8Array | Uint8ClampedArray,
	width: number,
	height: number,
	materialClassId?: number,
	makeSeamless?: number | boolean,
	delightStrength?: number,
	normalStrength?: number,
	roughnessBase?: number,
	roughnessVariance?: number
): WasmImageToPBRResult | null;

export declare function wasmLatticeDeform(
	positions: Float32Array,
	offsets: Float32Array,
	counts: number[],
	min: number[],
	scale: number[],
	amount: number
): boolean;

export declare function wasmTangents(
	position: Float32Array,
	normal: Float32Array,
	uv: Float32Array
): Float32Array | null;

export declare function wasmPointNormals(
	positions: Float32Array,
	firsts: Uint32Array,
	triangles: Uint32Array,
	normals: Float32Array
): boolean;

export declare function wasmTurnNormals(
	positions: Float32Array,
	firsts: Uint32Array,
	triangles: Uint32Array,
	points: Uint32Array,
	before: Float32Array,
	restNormals: Float32Array,
	normals: Float32Array
): boolean;

export declare function wasmHdrRows(
	data: Uint8Array,
	table: Uint16Array | Float32Array,
	out: Uint16Array | Float32Array,
	width: number
): boolean;
