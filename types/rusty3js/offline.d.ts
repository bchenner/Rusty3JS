/**
 * TypeScript declarations for `rusty3js/offline` (`examples/jsm/offline/Offline.js`)
 * and Node-only offline pipeline utilities (`CaptureServer`, `HeadlessRunner`,
 * `AudioTrackMuxer`, `CaptionBurner`, `RenderQueue`).
 */

// ---------------------------------------------------------------------------
// Lightweight Structural Three.js / Platform Interfaces
// ---------------------------------------------------------------------------

export interface Vector2Like {
	x: number;
	y: number;
	width?: number;
	height?: number;
}

export interface Vector3Like {
	x: number;
	y: number;
	z: number;
	copy?( v: Vector3Like ): this;
	clone?(): Vector3Like;
	add?( v: Vector3Like ): this;
}

export interface Matrix4Like {
	elements: number[];
}

export interface CameraViewOffset {
	enabled: boolean;
	fullWidth: number;
	fullHeight: number;
	offsetX: number;
	offsetY: number;
	width: number;
	height: number;
}

export interface Object3DLike {
	name?: string;
	position: Vector3Like;
	parent?: Object3DLike | null;
	matrixWorld?: Matrix4Like;
	userData?: Record<string, unknown>;
	updateMatrixWorld?( force?: boolean ): void;
}

export interface CameraLike extends Object3DLike {
	isCamera?: boolean;
	isPerspectiveCamera?: boolean;
	isCineCamera?: boolean;
	fov?: number;
	aspect?: number;
	zoom?: number;
	focus?: number;
	focusDistance?: number;
	shutterAngle?: number;
	apertureBlades?: number;
	apertureRotation?: number;
	anamorphicSqueeze?: number;
	view?: CameraViewOffset | null;
	getApertureRadius?(): number;
	setViewOffset?( fullWidth: number, fullHeight: number, x: number, y: number, width: number, height: number ): void;
	clearViewOffset?(): void;
}

export interface SceneLike extends Object3DLike {
	isScene?: boolean;
}

export interface TextureLike {
	isTexture?: boolean;
	dispose(): void;
}

export interface RenderTargetLike {
	width: number;
	height: number;
	texture: TextureLike;
	dispose(): void;
}

export interface WebGLRendererLike {
	autoClear: boolean;
	toneMapping: number;
	getDrawingBufferSize( target: Vector2Like ): Vector2Like;
	getRenderTarget(): RenderTargetLike | null;
	setRenderTarget( target: RenderTargetLike | null ): void;
	getClearColor( target: unknown ): unknown;
	getClearAlpha(): number;
	setClearColor( color: unknown, alpha?: number ): void;
	clear( color?: boolean, depth?: boolean, stencil?: boolean ): void;
	render( scene: SceneLike, camera: CameraLike ): void;
}

export interface CanvasLike {
	width: number;
	height: number;
	toDataURL?( type?: string, quality?: number ): string;
}

export type BinaryBufferLike = Uint8Array | ArrayBuffer | ArrayBufferView;

// ---------------------------------------------------------------------------
// Sampling (`examples/jsm/offline/Sampling.js`)
// ---------------------------------------------------------------------------

export type ReconstructionFilter = 'blackman-harris' | 'gaussian' | 'box';
export type ShutterCurve = 'uniform' | 'triangle' | 'trapezoid' | 'gaussian';
export type ShutterTiming = 'center' | 'start' | 'end';

export interface ApertureSampleOptions {
	blades?: number;
	rotation?: number;
	anamorphicSqueeze?: number;
}

export interface SampleScheduleOptions {
	temporalSamples?: number;
	spatialSamples?: number;
	shutterAngle?: number;
	shutterTiming?: ShutterTiming;
	shutterCurve?: ShutterCurve;
	filter?: ReconstructionFilter;
	filterRadius?: number;
	jitterScale?: number;
	apertureBlades?: number;
	apertureRotation?: number;
	anamorphicSqueeze?: number;
	frameIndex?: number;
	seed?: number;
	stabilizeCameraSamples?: boolean;
	zeroCenter?: boolean;
}

export interface SampleDescriptor {
	sampleIndex: number;
	temporalIndex: number;
	spatialIndex: number;
	/** Number of the point in `latticeSample()`, for lamps of your own. */
	latticeIndex: number;
	frameOffset: number;
	shutterWeight: number;
	filterWeight: number;
	weight: number;
	jitterX: number;
	jitterY: number;
	apertureX: number;
	apertureY: number;
	lightU: number;
	lightV: number;
	seed: number;
}

export declare function mulberry32( seed: number ): () => number;
export declare function halton( index: number, base: number ): number;
export declare function r2Sequence( index: number, target?: [ number, number ] ): [ number, number ];
export declare function latticeSample( index: number, count: number, step?: number, target?: [ number, number ] ): [ number, number ];
export declare function blackmanHarris1D( r: number ): number;
export declare function reconstructionWeight(
	dx: number,
	dy: number,
	filter?: ReconstructionFilter,
	radius?: number
): number;
export declare function sampleReconstructionFilter(
	u: number,
	v: number,
	filter?: ReconstructionFilter,
	radius?: number,
	scale?: number,
	target?: [ number, number ]
): [ number, number ];
export declare function sampleDiskConcentric(
	u: number,
	v: number,
	target?: [ number, number ]
): [ number, number ];
export declare function sampleAperture(
	u: number,
	v: number,
	options?: ApertureSampleOptions,
	target?: [ number, number ]
): [ number, number ];
export declare function shutterWeight( s: number, curve?: ShutterCurve ): number;
export declare function buildSampleSchedule( options?: SampleScheduleOptions ): SampleDescriptor[];

// ---------------------------------------------------------------------------
// OfflineAccumulator (`examples/jsm/offline/OfflineAccumulator.js`)
// ---------------------------------------------------------------------------

export interface CameraJitterState {
	savedPos: Vector3Like;
	savedView: CameraViewOffset | null;
}

export type LightJitterCallback = ( lightU: number, lightV: number, sample: SampleDescriptor ) => void;
export type SubSampleHook = ( sample: SampleDescriptor ) => void;
export type SceneUpdateCallback = (
	timeSeconds: number,
	frameFloat: number,
	sample?: SampleDescriptor
) => Promise<void> | void;
export type SyncSceneUpdateCallback = (
	timeSeconds: number,
	frameFloat: number,
	sample?: SampleDescriptor
) => void;

export interface OfflineAccumulatorOptions {
	temporalSamples?: number;
	spatialSamples?: number;
	fps?: number;
	shutterAngle?: number;
	shutterTiming?: ShutterTiming;
	shutterCurve?: ShutterCurve;
	filter?: ReconstructionFilter;
	filterRadius?: number;
	jitterScale?: number;
	apertureRadius?: number;
	useCameraAperture?: boolean;
	apertureBlades?: number;
	apertureRotation?: number;
	anamorphicSqueeze?: number;
	warmUpFrames?: number;
	seed?: number;
	stabilizeCameraSamples?: boolean;
	zeroCenterSamples?: boolean;
	lightJitters?: LightJitterCallback[];
	onSubSample?: SubSampleHook | null;
	type?: number;
	samples?: number;
}

export interface FramePlan {
	samples: SampleDescriptor[];
	apertureRadius: number;
	focusDistance: number;
}

export interface RenderFrameParams<TTarget = RenderTargetLike> {
	scene: SceneLike;
	camera: CameraLike;
	frameIndex: number;
	updateScene?: SceneUpdateCallback;
	renderSample?: ( target: TTarget, sample: SampleDescriptor ) => void;
	outputTarget?: TTarget | null;
	resolveToOutput?: boolean;
}

export interface RenderFrameSyncParams<TTarget = RenderTargetLike> {
	scene: SceneLike;
	camera: CameraLike;
	frameIndex: number;
	updateScene?: SyncSceneUpdateCallback;
	renderSample?: ( target: TTarget, sample: SampleDescriptor ) => void;
	outputTarget?: TTarget | null;
	resolveToOutput?: boolean;
}

export interface RenderFrameStats {
	samples: number;
	renderMs: number;
	apertureRadius: number;
	focusDistance: number;
}

export declare function applyCameraJitter(
	camera: CameraLike,
	width: number,
	height: number,
	jitterX: number,
	jitterY: number,
	apertureX: number,
	apertureY: number,
	apertureRadius: number,
	focusDistance: number
): CameraJitterState;

export declare function restoreCameraJitter( camera: CameraLike, state: CameraJitterState ): void;

export declare class OfflineAccumulatorBase {
	temporalSamples: number;
	spatialSamples: number;
	fps: number;
	shutterAngle: number;
	shutterTiming: ShutterTiming;
	shutterCurve: ShutterCurve;
	filter: ReconstructionFilter;
	filterRadius: number;
	jitterScale: number;
	apertureRadius: number;
	useCameraAperture: boolean;
	apertureBlades: number;
	apertureRotation: number;
	anamorphicSqueeze: number;
	warmUpFrames: number;
	seed: number;
	stabilizeCameraSamples: boolean;
	zeroCenterSamples: boolean;
	lightJitters: LightJitterCallback[];
	onSubSample: SubSampleHook | null;

	constructor( options?: OfflineAccumulatorOptions );

	readonly totalSamples: number;

	getFramePlan( frameIndex: number, camera: CameraLike ): FramePlan;
	runWarmUp( startFrame: number, updateScene: SceneUpdateCallback ): Promise<void>;
}

export declare class OfflineAccumulator extends OfflineAccumulatorBase {
	renderer: WebGLRendererLike;
	targetType: number;
	msaaSamples: number;

	constructor( renderer: WebGLRendererLike, options?: OfflineAccumulatorOptions );

	readonly accumulationTarget: RenderTargetLike | null;

	renderFrame( params: RenderFrameParams<RenderTargetLike> ): Promise<RenderFrameStats>;
	renderFrameSync( params: RenderFrameSyncParams<RenderTargetLike> ): RenderFrameStats;
	dispose(): void;
}

// ---------------------------------------------------------------------------
// WebCodecsRecorder (`examples/jsm/offline/WebCodecsRecorder.js`)
// ---------------------------------------------------------------------------

export type HardwareAccelerationPreference = 'prefer-hardware' | 'prefer-software' | 'no-preference';

export interface WebCodecsRecorderOptions {
	canvas: CanvasLike;
	width: number;
	height: number;
	fps?: number;
	codec?: string;
	bitrate?: number;
	keyFrameInterval?: number;
	hardwareAcceleration?: HardwareAccelerationPreference;
	maxQueueSize?: number;
	batchBytes?: number;
	ingestUrl?: string | null;
	onBatch?: ( ( chunk: Uint8Array, seq: number ) => Promise<void> ) | null;
}

export interface WebCodecsSupportOptions {
	width: number;
	height: number;
	fps?: number;
	codec?: string;
	bitrate?: number;
	hardwareAcceleration?: HardwareAccelerationPreference;
}

export interface VideoColorSpaceMetadata {
	primaries: string | null;
	transfer: string | null;
	matrix: string | null;
	fullRange: boolean | null;
}

export interface WebCodecsEncoderConfig {
	codec: string;
	width: number;
	height: number;
	bitrate: number;
	framerate: number;
	hardwareAcceleration: HardwareAccelerationPreference;
	latencyMode: 'quality';
	avc?: { format: 'annexb' };
	hevc?: { format: 'annexb' };
}

export interface WebCodecsInitResult {
	initMs: number;
	config: WebCodecsEncoderConfig;
}

export interface RecordFramesParams {
	startFrame: number;
	count: number;
	prepareFrame?: ( sceneFrame: number ) => Promise<void> | void;
	renderFrameSync: ( sceneFrame: number ) => boolean | void;
}

export interface WebCodecsRecordingStats {
	frames: number;
	encodedChunks: number;
	encodedBytes: number;
	initMs: number;
	totalMs: number;
	fps: number;
	renderMs: number;
	frameGrabMs: number;
	queueWaitMs: number;
	postTimeMs: number;
	flushAndSendMs: number;
	colorSpace: VideoColorSpaceMetadata | null;
	hardwareAcceleration: HardwareAccelerationPreference;
}

export declare class WebCodecsRecorder {
	canvas: CanvasLike;
	width: number;
	height: number;
	fps: number;
	codec: string;
	bitrate: number;
	keyFrameInterval: number;
	hardwareAcceleration: HardwareAccelerationPreference;
	maxQueueSize: number;
	batchBytes: number;
	ingestUrl: string | null;
	onBatch: ( ( chunk: Uint8Array, seq: number ) => Promise<void> ) | null;

	constructor( options: WebCodecsRecorderOptions );

	static isSupported( options: WebCodecsSupportOptions ): Promise<boolean>;

	init(): Promise<WebCodecsInitResult>;
	waitForQueue(): Promise<void>;
	captureFrameSync( frameIndex?: number, forceKeyFrame?: boolean ): void;
	recordFrames( params: RecordFramesParams ): Promise<WebCodecsRecordingStats>;
	finish(): Promise<WebCodecsRecordingStats>;
}

// ---------------------------------------------------------------------------
// ShotManifest (`examples/jsm/offline/ShotManifest.js`)
// ---------------------------------------------------------------------------

export type OfflineRendererBackend = 'webgpu' | 'webgl';

export interface ManifestQualityConfig {
	temporalSamples?: number;
	spatialSamples?: number;
	shutterAngle?: number;
	bitrate?: number;
}

export interface NormalizedManifestQuality {
	temporalSamples: number;
	spatialSamples: number;
	shutterAngle: number;
	bitrate: number;
}

export interface ShotCameraRailSpec {
	points?: Array<[ number, number, number ] | Vector3Like>;
	closed?: boolean;
	[ key: string ]: unknown;
}

export interface ShotCameraCraneSpec {
	armLength?: number;
	[ key: string ]: unknown;
}

export interface ShotCameraSpec {
	preset?: string | null;
	focalLength?: number | null;
	fStop?: number | null;
	focusDistance?: number | null;
	rail?: ShotCameraRailSpec | null;
	crane?: ShotCameraCraneSpec | null;
	handheld?: boolean | Record<string, unknown> | null;
	[ key: string ]: unknown;
}

export interface ShotSpec {
	id: string;
	durationFrames: number;
	look?: string | Record<string, unknown> | null;
	camera?: ShotCameraSpec | null;
	layers?: unknown[];
	variants?: Record<string, string>;
	stepFps?: number | null;
	warmUpFrames?: number | null;
	set?: string | Record<string, unknown> | null;
	quality?: ManifestQualityConfig;
	meta?: unknown;
}

export interface ShotManifest {
	name: string;
	width: number;
	height: number;
	fps: number;
	renderer?: OfflineRendererBackend | string;
	quality?: ManifestQualityConfig;
	warmUpFrames?: number | null;
	sets?: Array<string | { id?: string; name?: string; [ key: string ]: unknown }>;
	shots: ShotSpec[];
}

export interface NormalizedShot {
	id: string;
	durationFrames: number;
	startFrame: number;
	endFrame: number;
	startTime: number;
	endTime: number;
	durationSeconds: number;
	look: string | Record<string, unknown> | null;
	camera: ShotCameraSpec | null;
	layers: unknown[];
	variants: Record<string, string>;
	stepFps: number | null;
	warmUpFrames: number;
	set: string | Record<string, unknown> | null;
	quality: NormalizedManifestQuality;
	meta: unknown;
}

export interface NormalizedShotManifest {
	name: string;
	width: number;
	height: number;
	fps: number;
	renderer: OfflineRendererBackend;
	quality: NormalizedManifestQuality;
	warmUpFrames: number;
	sets: Array<string | Record<string, unknown>>;
	shots: NormalizedShot[];
	durationInFrames: number;
	durationSeconds: number;
}

export interface ShotManifestValidationResult {
	valid: boolean;
	errors: string[];
	warnings: string[];
	normalized: NormalizedShotManifest | null;
}

export interface ResolvedShotFrame {
	shot: NormalizedShot;
	shotIndex: number;
	localFrame: number;
	localTime: number;
	globalTime: number;
	isShotCut: boolean;
	warmUpFrames: number;
	steppedLocalTime: number;
}

export interface ShotManifestPlanOptions {
	maxChunkFrames?: number;
}

export interface RenderChunkJob {
	chunkId: string;
	shotId: string;
	shotIndex: number;
	chunkIndex: number;
	fromFrame: number;
	toFrame: number;
	frameCount: number;
	warmUpFrames: number;
	look: string | Record<string, unknown> | null;
	renderer: OfflineRendererBackend;
	width: number;
	height: number;
	fps: number;
	bitrate: number;
}

export declare const VALID_RENDERERS: readonly OfflineRendererBackend[];
export declare const DEFAULT_MANIFEST_QUALITY: Readonly<NormalizedManifestQuality>;

export declare function validateShotManifest( manifest: ShotManifest | Record<string, unknown> ): ShotManifestValidationResult;
export declare function resolveShotAtFrame(
	normalizedManifest: NormalizedShotManifest | ShotManifest,
	frameIndex: number
): ResolvedShotFrame | null;
export declare function createShotManifestPlan(
	normalizedManifest: NormalizedShotManifest | ShotManifest,
	options?: ShotManifestPlanOptions
): RenderChunkJob[];

// ---------------------------------------------------------------------------
// EXRSequenceWriter (`examples/jsm/offline/EXRSequenceWriter.js`)
// ---------------------------------------------------------------------------

export interface EXRSequenceFsModule {
	mkdir( path: string, options?: { recursive?: boolean } ): Promise<unknown>;
	writeFile( path: string, data: Uint8Array | string, encoding?: string ): Promise<void>;
}

export interface EXRSequencePathModule {
	join( ...paths: string[] ): string;
}

export interface EXRSequenceWriterOptions {
	outDir: string;
	prefix?: string;
	pad?: number;
	aovs?: string[];
	writeManifest?: boolean;
	fsModule?: EXRSequenceFsModule | null;
	pathModule?: EXRSequencePathModule | null;
}

export interface EXRFrameEntry {
	aov: string;
	frameIndex: number;
	filename: string;
	filePath: string;
	bytes: number;
}

export interface EXRWriteOptions {
	type?: number;
	compression?: number;
	[ key: string ]: unknown;
}

export interface EXRManifestWriteResult {
	filePath: string;
	filename: string;
	bytes: number;
}

export interface EXRSequenceSummary {
	outDir: string;
	totalFiles: number;
	totalBytes: number;
	aovs: Record<string, { count: number; bytes: number }>;
}

export declare function formatFrameFilename(
	prefix: string,
	frameIndex: number,
	pad?: number,
	ext?: string
): string;

export declare class EXRSequenceWriter {
	readonly isEXRSequenceWriter: true;
	outDir: string;
	prefix: string;
	pad: number;
	aovs: string[];
	writeManifest: boolean;
	framesWritten: EXRFrameEntry[];
	cryptomatteManifestPath: string | null;

	constructor( options: EXRSequenceWriterOptions );

	writeFrameBuffer( aovName: string, frameIndex: number, exrData: BinaryBufferLike ): Promise<EXRFrameEntry>;
	writeFloatRGBA(
		aovName: string,
		frameIndex: number,
		floatPixels: Float32Array,
		width: number,
		height: number,
		exrOptions?: EXRWriteOptions
	): Promise<EXRFrameEntry>;
	writeCryptomatteManifest(
		manifestObjectOrJson: Record<string, unknown> | unknown[] | string,
		filename?: string
	): Promise<EXRManifestWriteResult>;
	getSummary(): EXRSequenceSummary;
}

// ---------------------------------------------------------------------------
// Node-Only Offline Utilities (import from `rusty3js/offline/<Module>.js`)
// ---------------------------------------------------------------------------

// --- CaptureServer (`examples/jsm/offline/CaptureServer.js`) ---

export interface HttpRequestLike {
	method?: string;
	url?: string;
	headers: Record<string, string | string[] | undefined>;
	on( event: string, listener: ( ...args: unknown[] ) => void ): unknown;
}

export interface HttpResponseLike {
	setHeader( name: string, value: string ): unknown;
	writeHead( statusCode: number, headers?: Record<string, string> ): { end( body?: string | Uint8Array ): void };
}

export interface FileIngestStats {
	chunks: number;
	totalBytes: number;
	pending: number;
}

export interface FileIngestCloseResult {
	chunks: number;
	totalBytes: number;
}

export interface FileIngestHandle {
	handle( req: HttpRequestLike, res: HttpResponseLike ): void;
	close(): Promise<FileIngestCloseResult>;
	stats(): FileIngestStats;
}

export interface RemuxAnnexBOptions {
	inputPath: string;
	outputPath: string;
	fps?: number;
	fullRange?: boolean;
	softwareEncoder?: boolean;
	timescale?: number;
	ffmpegPath?: string;
	removeInput?: boolean;
}

export interface RemuxAnnexBResult {
	remuxMs: number;
	outputPath: string;
}

export interface ConcatMp4Result {
	concatMs: number;
	outputPath: string;
}

export interface CaptureServerOptions {
	outputPath: string;
	port?: number;
	host?: string;
	ffmpegPath?: string;
}

export interface CaptureServerFinishOptions {
	fps?: number;
	fullRange?: boolean;
	softwareEncoder?: boolean;
	timescale?: number;
	removeInput?: boolean;
}

export interface CaptureServerFinishResult extends FileIngestCloseResult, RemuxAnnexBResult {}

export declare function createFileIngest( filePath: string ): FileIngestHandle;
export declare function remuxAnnexBToMp4( options: RemuxAnnexBOptions ): RemuxAnnexBResult;
export declare function concatMp4Chunks(
	inputPaths: string[],
	outputPath: string,
	ffmpegPath?: string
): ConcatMp4Result;

export declare class CaptureServer {
	outputPath: string;
	h264Path: string;
	port: number;
	host: string;
	ffmpegPath: string;
	url: string | null;

	constructor( options: CaptureServerOptions );

	start(): Promise<string>;
	finish( remuxOptions?: CaptureServerFinishOptions ): Promise<CaptureServerFinishResult>;
	close(): Promise<void>;
}

// --- HeadlessRunner (`examples/jsm/offline/HeadlessRunner.js`) ---

export interface LaunchChromeOptions {
	width?: number;
	height?: number;
	webgpu?: boolean;
	angle?: string;
	chromePath?: string;
	verbose?: boolean;
}

export interface HeadlessChromeClient {
	send<T = Record<string, unknown>>( method: string, params?: Record<string, unknown> ): Promise<T>;
	evaluate<T = unknown>( expression: string ): Promise<T>;
	errors: string[];
	close(): void;
}

export interface RenderServerOptions {
	rootDir: string;
	h264Path?: string;
}

export interface RenderServerHandle {
	server: unknown;
	baseUrl: string;
	ingest: FileIngestHandle | null;
	close(): Promise<void>;
}

export interface RenderVideoOptions {
	rootDir: string;
	pagePath: string;
	outputPath: string;
	fromFrame?: number;
	toFrame?: number;
	width?: number;
	height?: number;
	fps?: number;
	bitrate?: number;
	webgpu?: boolean;
	hardwareAcceleration?: HardwareAccelerationPreference;
	angle?: string;
	fullRange?: boolean;
	chromePath?: string;
	verbose?: boolean;
}

export interface RenderVideoResult extends WebCodecsRecordingStats, FileIngestCloseResult {
	outputPath: string;
	width: number;
	height: number;
	fps: number;
	frames: number;
	totalWallMs: number;
	fpsTotal: number;
	remuxMs: number;
}

export interface RenderStillsOptions {
	rootDir: string;
	pagePath: string;
	outDir: string;
	frames: number[];
	width?: number;
	height?: number;
	webgpu?: boolean;
	angle?: string;
	chromePath?: string;
	verbose?: boolean;
}

export interface RenderManifestChunkEntry extends RenderChunkJob {
	outputPath: string;
	pagePath: string;
	result: unknown;
}

export interface RenderManifestChunkProgress {
	chunkIndex: number;
	totalChunks: number;
	chunk: RenderChunkJob;
	outputPath: string;
	result: unknown;
}

export interface RenderManifestOptions {
	manifestPath?: string;
	manifest?: ShotManifest | NormalizedShotManifest;
	rootDir?: string;
	pagePath: string;
	outputPath: string;
	maxChunkFrames?: number;
	keepChunks?: boolean;
	webgpu?: boolean;
	bitrate?: number;
	angle?: string;
	hardwareAcceleration?: HardwareAccelerationPreference;
	fullRange?: boolean;
	chromePath?: string;
	ffmpegPath?: string;
	verbose?: boolean;
	onChunkProgress?: ( progress: RenderManifestChunkProgress ) => void;
	renderChunk?: ( options: RenderVideoOptions ) => Promise<unknown>;
	concatChunks?: ( inputPaths: string[], outputPath: string, ffmpegPath?: string ) => Promise<unknown> | unknown;
}

export interface RenderManifestResult {
	outputPath: string;
	manifestName: string;
	totalFrames: number;
	fps: number;
	chunks: RenderManifestChunkEntry[];
	totalWallMs: number;
	fpsTotal: number;
}

export declare function findChromeExecutable( override?: string ): string;
export declare function launchHeadlessChrome( options?: LaunchChromeOptions ): Promise<HeadlessChromeClient>;
/** Removes a folder whose files may still be in use for a moment. Returns whether it is gone. */
export declare function removeFolder( folder: string, tries?: number ): boolean;
export declare function startRenderServer( options: RenderServerOptions ): Promise<RenderServerHandle>;
export declare function renderVideo( options: RenderVideoOptions ): Promise<RenderVideoResult>;
export declare function renderStills( options: RenderStillsOptions ): Promise<string[]>;
export declare function renderManifest( options: RenderManifestOptions ): Promise<RenderManifestResult>;

// --- AudioTrackMuxer (`examples/jsm/offline/AudioTrackMuxer.js`) ---

export type SynthTrackStyle = 'CINEMA_PULSE' | 'EXPLAINER_BEAT' | 'AMBIENT_PAD';

export interface SynthTrackOptions {
	duration?: number;
	sampleRate?: number;
	bpm?: number;
	style?: SynthTrackStyle;
	seed?: number;
	bitDepth?: 16 | 32;
}

export interface SynthTrackResult {
	left: Float32Array;
	right: Float32Array;
	mono: Float32Array;
	sampleRate: number;
	duration: number;
	bpm: number;
	style: SynthTrackStyle;
	seed: number;
	wavBuffer: Uint8Array;
}

export interface AudioTrackInput {
	path: string;
	delaySeconds?: number;
	gain?: number;
	fadeIn?: number;
	fadeOut?: number;
	fadeOutStart?: number;
	duration?: number;
	loop?: boolean;
}

export interface AudioMuxOptions {
	videoPath: string;
	outputPath: string;
	audioTracks?: AudioTrackInput[];
	audioCodec?: string;
	audioBitrate?: string;
	videoCopy?: boolean;
	videoCodec?: string;
	shortest?: boolean;
	faststart?: boolean;
	mixDuration?: 'longest' | 'shortest' | 'first';
	normalizeMix?: boolean;
	duration?: number;
	ffmpegPath?: string;
}

export interface AudioMuxResult {
	outputPath: string;
	args: string[];
	wallMs: number;
}

export interface ProbeMediaOptions {
	ffprobePath?: string;
}

export interface MediaProbeResult {
	duration: number;
	width: number;
	height: number;
	fps: number;
	videoCodec: string | null;
	audioCodec: string | null;
	frameCount: number;
	raw: Record<string, unknown>;
}

export declare function encodeWavBuffer(
	channels: Float32Array | Float32Array[] | number[] | number[][],
	sampleRate?: number,
	bitDepth?: 16 | 32
): Uint8Array;

export declare function generateSynthTrack( options?: SynthTrackOptions ): SynthTrackResult;
export declare function buildMuxArgs( options: AudioMuxOptions ): string[];
export declare function muxAudioVideo( options: AudioMuxOptions ): AudioMuxResult;
export declare function probeMedia( mediaPath: string, options?: ProbeMediaOptions ): MediaProbeResult;

// --- CaptionBurner (`examples/jsm/offline/CaptionBurner.js`) ---

export type CaptionStyleName = 'STUDIO_CLEAN' | 'VIRAL_POP' | 'CINEMA_SUBTITLE' | 'DOC_LOWER_THIRD';

export interface ASSCaptionStyle {
	name: string;
	description?: string;
	fontName: string;
	fontSize: number;
	primaryColor: string;
	secondaryColor: string;
	outlineColor: string;
	backColor: string;
	bold: number;
	italic: number;
	underline: number;
	strikeOut: number;
	scaleX: number;
	scaleY: number;
	spacing: number;
	angle: number;
	borderStyle: number;
	outline: number;
	shadow: number;
	alignment: number;
	marginL: number;
	marginR: number;
	marginV: number;
	encoding: number;
}

export interface CaptionWordTiming {
	word: string;
	start: number;
	end: number;
}

export interface CaptionCue {
	start: number;
	end: number;
	text: string;
	speaker?: string;
	words?: CaptionWordTiming[];
}

export interface ParsedSRTCue {
	start: number;
	end: number;
	text: string;
}

export interface GenerateASSOptions {
	style?: CaptionStyleName | Partial<ASSCaptionStyle>;
	width?: number;
	height?: number;
	title?: string;
	karaoke?: boolean;
}

export interface CaptionBurnArgsOptions {
	videoPath: string;
	subtitlePath: string;
	outputPath: string;
	crf?: number;
	preset?: string;
	audioCopy?: boolean;
	faststart?: boolean;
	videoCodec?: string;
	pixelFormat?: string;
	audioCodec?: string;
	audioBitrate?: string;
	fontsDir?: string;
}

export interface BurnCaptionsOptions extends Omit<CaptionBurnArgsOptions, 'subtitlePath'> {
	subtitlePath?: string;
	cues?: CaptionCue[];
	format?: 'ass' | 'srt' | 'vtt';
	style?: CaptionStyleName | Partial<ASSCaptionStyle>;
	width?: number;
	height?: number;
	title?: string;
	karaoke?: boolean;
	ffmpegPath?: string;
}

export interface BurnCaptionsResult {
	outputPath: string;
	args: string[];
	wallMs: number;
}

export declare const CAPTION_STYLES: Readonly<Record<CaptionStyleName, Readonly<ASSCaptionStyle>>>;

export declare function formatSRTTime( seconds: number ): string;
export declare function formatVTTTime( seconds: number ): string;
export declare function formatASSTime( seconds: number ): string;
export declare function parseSRT( srtText: string ): ParsedSRTCue[];
export declare function generateSRT( cues: CaptionCue[] ): string;
export declare function generateVTT( cues: CaptionCue[] ): string;
export declare function generateASS( cues: CaptionCue[], options?: GenerateASSOptions ): string;
export declare function buildCaptionBurnArgs( options: CaptionBurnArgsOptions ): string[];
export declare function burnCaptions( options: BurnCaptionsOptions ): BurnCaptionsResult;

// --- RenderQueue (`examples/jsm/offline/RenderQueue.js`) ---

export type RenderJobStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped';

export interface RenderJobInput<TPayload = unknown, TOutput = unknown> {
	id?: string;
	type?: string;
	label?: string;
	frames?: number;
	payload?: TPayload;
	status?: RenderJobStatus;
	attempts?: number;
	wallMs?: number;
	error?: string | null;
	output?: TOutput | null;
	startedAt?: string | null;
	completedAt?: string | null;
}

export interface RenderJobEntry<TPayload = unknown, TOutput = unknown> {
	id: string;
	type: string;
	label: string;
	frames: number;
	payload: TPayload | null;
	status: RenderJobStatus;
	attempts: number;
	wallMs: number;
	error: string | null;
	output: TOutput | null;
	startedAt: string | null;
	completedAt: string | null;
}

export interface RenderQueueStats {
	total: number;
	pending: number;
	completed: number;
	failed: number;
	skipped: number;
	totalFrames: number;
	completedFrames: number;
	progressFraction: number;
	avgFps: number;
	estimatedRemainingSeconds: number | null;
}

export interface RenderJobErrorMeta {
	willRetry: boolean;
	attempt: number;
	maxAttempts: number;
}

export interface RenderQueueOptions {
	checkpointPath?: string | null;
	maxRetries?: number;
	onJobStart?: ( ( job: RenderJobEntry, stats: RenderQueueStats ) => void ) | null;
	onJobComplete?: ( ( job: RenderJobEntry, output: unknown, stats: RenderQueueStats ) => void ) | null;
	onJobError?: ( ( job: RenderJobEntry, error: unknown, meta: RenderJobErrorMeta ) => void ) | null;
	onProgress?: ( ( stats: RenderQueueStats, job: RenderJobEntry ) => void ) | null;
}

export interface RenderQueueCheckpointJSON {
	version: 1;
	maxRetries: number;
	createdAt: string;
	updatedAt: string;
	jobs: RenderJobEntry[];
}

export interface RenderQueueRunSummary {
	completed: number;
	failed: number;
	skipped: number;
	totalWallMs: number;
	stats: RenderQueueStats;
}

export declare const JOB_STATUS: Readonly<{
	PENDING: 'pending';
	RUNNING: 'running';
	COMPLETED: 'completed';
	FAILED: 'failed';
	SKIPPED: 'skipped';
}>;

export declare class RenderQueue {
	checkpointPath: string | null;
	maxRetries: number;
	onJobStart: ( ( job: RenderJobEntry, stats: RenderQueueStats ) => void ) | null;
	onJobComplete: ( ( job: RenderJobEntry, output: unknown, stats: RenderQueueStats ) => void ) | null;
	onJobError: ( ( job: RenderJobEntry, error: unknown, meta: RenderJobErrorMeta ) => void ) | null;
	onProgress: ( ( stats: RenderQueueStats, job: RenderJobEntry ) => void ) | null;
	jobs: RenderJobEntry[];
	createdAt: string;
	updatedAt: string;

	constructor( options?: RenderQueueOptions );

	static loadCheckpoint( filePath: string, options?: RenderQueueOptions ): RenderQueue;

	addJob<TPayload = unknown, TOutput = unknown>( job: RenderJobInput<TPayload, TOutput> ): RenderJobEntry<TPayload, TOutput>;
	getJob( id: string ): RenderJobEntry | null;
	resetFailed(): number;
	toJSON(): RenderQueueCheckpointJSON;
	saveCheckpoint( filePath?: string | null ): string;
	getStats(): RenderQueueStats;
	run<TOutput = unknown>(
		executorFn: ( job: RenderJobEntry ) => Promise<TOutput> | TOutput
	): Promise<RenderQueueRunSummary>;
}

// ---------------------------------------------------------------------------
// FrameQualityMetrics (`examples/jsm/offline/FrameQualityMetrics.js`)
// ---------------------------------------------------------------------------

export type FrameRGBABuffer = Uint8Array | Uint8ClampedArray | Float32Array;

export interface MAEResult {
	mae: number;
	maxAbsDiff: number;
	changedPixelFraction: number;
	changedPixels: number;
	totalPixels: number;
}

export interface SSIMResult {
	ssim: number;
	minBlockSSIM: number;
	blocksEvaluated: number;
}

export interface BlankFrameCheckResult {
	ok: boolean;
	isBlank: boolean;
	isAllBlack: boolean;
	isAllWhite: boolean;
	isFlat: boolean;
	hasNonFinite: boolean;
	meanLuma: number;
	stdLuma: number;
	reasons: string[];
}

export interface ShotQAComparison {
	mse: number;
	psnr: number;
	ssim: number;
	minBlockSSIM: number;
	mae: number;
	maxAbsDiff: number;
	changedPixelFraction: number;
}

export interface ShotQAReport {
	passed: boolean;
	blankCheck: BlankFrameCheckResult;
	scopes: Record<string, unknown>;
	comparison: ShotQAComparison | null;
	warnings: string[];
	failures: string[];
}

export declare function compareFrames( rgbaA: FrameRGBABuffer, rgbaB: FrameRGBABuffer, options?: { threshold?: number; includeAlpha?: boolean; maxValue?: number } ): MAEResult & { mse: number; psnr: number };
export declare function computeMSE( rgbaA: FrameRGBABuffer, rgbaB: FrameRGBABuffer, options?: { includeAlpha?: boolean } ): number;
export declare function computePSNR( rgbaA: FrameRGBABuffer, rgbaB: FrameRGBABuffer, options?: { includeAlpha?: boolean; maxValue?: number } ): number;
export declare function computeMAE( rgbaA: FrameRGBABuffer, rgbaB: FrameRGBABuffer, options?: { threshold?: number; includeAlpha?: boolean } ): MAEResult;
export declare function computeSSIM( rgbaA: FrameRGBABuffer, rgbaB: FrameRGBABuffer, width: number, height: number, options?: { windowSize?: number; stride?: number } ): SSIMResult;
export declare function computeDiffHeatmapRGBA( rgbaA: FrameRGBABuffer, rgbaB: FrameRGBABuffer, width: number, height: number, options?: { gain?: number } ): Uint8ClampedArray;
export declare function detectBlankOrCorruptFrame( rgba: FrameRGBABuffer, width: number, height: number, options?: { blackThreshold?: number; whiteThreshold?: number; flatStdThreshold?: number; stride?: number; isLinear?: boolean } ): BlankFrameCheckResult;
export declare function evaluateShotQA( rgba: FrameRGBABuffer, width: number, height: number, options?: { referenceRGBA?: FrameRGBABuffer | null; minPSNR?: number; minSSIM?: number; maxClippedHigh?: number; maxCrushedLow?: number; stride?: number; isLinear?: boolean } ): ShotQAReport;

// ---------------------------------------------------------------------------
// RenderProfiler (`examples/jsm/offline/RenderProfiler.js`)
// ---------------------------------------------------------------------------

export interface PercentileStats {
	count: number;
	min: number;
	max: number;
	mean: number;
	median: number;
	p95: number;
	p99: number;
	stdDev: number;
	sum: number;
}

export interface PhaseProfileSummary {
	meanMs: number;
	medianMs: number;
	p95Ms: number;
	p99Ms: number;
	maxMs: number;
	sharePercent: number;
}

export interface RenderProfilerSummary {
	name: string;
	width: number;
	height: number;
	fps: number;
	renderer: string;
	totalFrames: number;
	steadyFrames: number;
	warmupFrames: number;
	steadyFps: number;
	meanFrameMs: number;
	medianFrameMs: number;
	p95FrameMs: number;
	p99FrameMs: number;
	totalWallMs: number;
	bottleneckPhase: string | null;
	spikeFrames: number[];
	phases: Record<string, PhaseProfileSummary>;
}

export interface RenderProfilerOptions {
	name?: string;
	width?: number;
	height?: number;
	fps?: number;
	renderer?: string;
	warmupFrames?: number;
}

export declare function computePercentiles( values: ArrayLike<number> ): PercentileStats;

export declare class RenderProfiler {
	readonly isRenderProfiler: true;
	name: string;
	width: number;
	height: number;
	fps: number;
	renderer: string;
	warmupFrames: number;

	constructor( options?: RenderProfilerOptions );

	static fromJSON( data: Record<string, unknown> ): RenderProfiler;

	beginFrame( frameIndex?: number ): this;
	beginPhase( phaseName: string ): this;
	endPhase( phaseName: string ): number;
	recordPhase( phaseName: string, durationMs: number ): this;
	endFrame( meta?: Record<string, unknown> ): number;
	getSummary(): RenderProfilerSummary;
	toJSON(): Record<string, unknown>;
	formatConsoleTable(): string;
	generateHTMLReport( options?: { title?: string } ): string;
}

// ---------------------------------------------------------------------------
// SoundFXSynth (`examples/jsm/offline/SoundFXSynth.js`)
// ---------------------------------------------------------------------------

export type SFXPresetName =
	| 'WHOOSH_TRANSITION'
	| 'UI_POP'
	| 'SUB_IMPACT'
	| 'FOOTSTEP_HARD'
	| 'SHUTTER_CLICK'
	| 'RISER_TENSION'
	| 'RAIN_BED'
	| 'OCEAN_SURF';

export interface SFXPresetMetadata {
	readonly id: SFXPresetName;
	readonly category: string;
	readonly defaultDuration: number;
	readonly defaultGain: number;
	readonly loopable: boolean;
	readonly description: string;
}

export declare const SFX_PRESETS: Readonly<Record<SFXPresetName, SFXPresetMetadata>>;

export interface SynthesizeSFXOptions {
	duration?: number;
	sampleRate?: number;
	pitch?: number;
	gain?: number;
	pan?: number;
	seed?: number;
}

export interface SynthesizedSFXResult {
	left: Float32Array;
	right: Float32Array;
	sampleRate: number;
	duration: number;
	preset: SFXPresetName;
	peak: number;
}

export interface TimedSFXEvent {
	type: SFXPresetName | string;
	time: number;
	duration?: number;
	gain?: number;
	pan?: number;
	pitch?: number;
	seed?: number;
}

export interface MixStereoEventsOptions {
	duration?: number;
	sampleRate?: number;
	softLimit?: boolean;
}

export interface MixStereoEventsResult {
	left: Float32Array;
	right: Float32Array;
	sampleRate: number;
	duration: number;
	eventCount: number;
	peak: number;
}

export interface RenderSoundscapeOptions {
	duration?: number;
	sampleRate?: number;
	musicStyle?: SynthTrackStyle | null;
	musicGain?: number;
	bpm?: number;
	ambientPreset?: 'RAIN_BED' | 'OCEAN_SURF' | SFXPresetName | null;
	ambientGain?: number;
	softLimit?: boolean;
	seed?: number;
	outputPath?: string | null;
}

export interface RenderSoundscapeResult extends MixStereoEventsResult {
	wav: Uint8Array;
	outputPath: string | null;
}

export interface FootstepEventsOptions {
	gain?: number;
	panWidth?: number;
	pitch?: number;
	pitchJitter?: number;
	seed?: number;
}

export declare function synthesizeSFX( presetName: SFXPresetName | string, options?: SynthesizeSFXOptions ): SynthesizedSFXResult;
export declare function mixStereoEvents( events: readonly TimedSFXEvent[], options?: MixStereoEventsOptions ): MixStereoEventsResult;
export declare function renderSoundscapeFromEvents( events?: readonly TimedSFXEvent[], options?: RenderSoundscapeOptions ): RenderSoundscapeResult;
export declare function generateFootstepEvents(
	startTime: number,
	endTime: number,
	cadenceHz?: number,
	options?: FootstepEventsOptions
): TimedSFXEvent[];

// ---------------------------------------------------------------------------
// RenderFarmScheduler (`examples/jsm/offline/RenderFarmScheduler.js`)
// ---------------------------------------------------------------------------

export type HardwareProfileName = 'INTEL_UHD_LAPTOP' | 'DESKTOP_MID_GPU' | 'WORKSTATION_RTX';

export interface HardwareProfileConfig {
	readonly id: HardwareProfileName;
	readonly label: string;
	readonly base720pFps: number;
	readonly giStudioMultiplier: number;
	readonly mrqSampleSlopeMs: number;
	readonly webcodecsOverheadMs: number;
}

export declare const HARDWARE_PROFILES: Readonly<Record<HardwareProfileName, HardwareProfileConfig>>;

export interface FrameRangeChunk {
	chunkIndex: number;
	from: number;
	to: number;
	frameCount: number;
	warmUpFrames: number;
	warmUpStartFrame: number;
}

export interface SplitRangeOptions {
	maxChunkFrames?: number;
	workerCount?: number;
	strategy?: 'FIXED_SIZE' | 'EVEN_WORKERS';
	warmUpFrames?: number;
}

export interface RenderShardDescriptor {
	shardId: string;
	shardIndex: number;
	shotId: string;
	shotIndex: number;
	workerIndex: number;
	from: number;
	to: number;
	frameCount: number;
	samplesPerFrame: number;
	weightedSamples: number;
	warmUpFrames: number;
	warmUpStartFrame: number;
}

export interface ManifestShardPlan {
	manifestName: string;
	totalFrames: number;
	totalWeightedSamples: number;
	workerCount: number;
	shardCount: number;
	shards: RenderShardDescriptor[];
	workerBuckets: Array<{
		workerIndex: number;
		shards: RenderShardDescriptor[];
		totalFrames: number;
		totalWeightedSamples: number;
	}>;
	estimatedMakespanBalance: number;
}

export interface PlanManifestShardsOptions {
	maxChunkFrames?: number;
	maxSamplesPerShard?: number;
	workerCount?: number;
	preserveShotBoundaries?: boolean;
	warmUpFrames?: number;
}

export interface RenderBudgetEstimate {
	hardwareProfile: HardwareProfileName;
	resolutionScale: number;
	estimatedMsPerFrame: number;
	estimatedFps: number;
	singleWorkerSeconds: number;
	parallelWallSeconds: number;
	estimatedVideoMB: number;
	estimatedExrSequenceMB: number;
	warnings: string[];
}

export interface ShardReportInput {
	shardId: string;
	shotId?: string;
	from: number;
	to: number;
	frames?: number;
	wallMs?: number;
	encodedBytes?: number;
	outputPath?: string;
	status?: 'completed' | 'failed' | string;
	retries?: number;
}

export interface MergedShardReport {
	totalShards: number;
	completedShards: number;
	failedShards: ShardReportInput[];
	totalFrames: number;
	totalWallMs: number;
	effectiveFps: number;
	totalBytes: number;
	totalMB: number;
	totalRetries: number;
	gaps: Array<{ from: number; to: number; count: number }>;
	overlaps: Array<{ from: number; to: number; count: number }>;
	isContiguous: boolean;
	concatList: string[];
	ffmpegConcatContent: string;
}

export declare function splitRangeIntoChunks(
	startFrame: number,
	endFrame: number,
	options?: SplitRangeOptions
): FrameRangeChunk[];

export declare function planManifestShards(
	manifest: ShotManifest | NormalizedShotManifest,
	options?: PlanManifestShardsOptions
): ManifestShardPlan;

export declare function estimateRenderBudget(
	manifestOrSpec: ShotManifest | NormalizedShotManifest | ManifestShardPlan | Record<string, unknown>,
	options?: Record<string, unknown>
): RenderBudgetEstimate;

export declare function mergeShardReports(
	shardResults: readonly ShardReportInput[],
	options?: Record<string, unknown>
): MergedShardReport;

export declare function formatRenderPlanTable(
	plan: ManifestShardPlan,
	budget?: RenderBudgetEstimate | null
): string;

// ---------------------------------------------------------------------------
// BlueprintAudioScorer (`examples/jsm/offline/BlueprintAudioScorer.js`)
// ---------------------------------------------------------------------------

export interface BlueprintAudioMoodConfig {
	readonly musicStyle: SynthTrackStyle | null;
	readonly bpm: number;
	readonly musicGain: number;
	readonly ambientPreset: SFXPresetName | null;
	readonly ambientGain: number;
	readonly transitionSfx: SFXPresetName;
	readonly accentSfx?: SFXPresetName | null;
}

export declare const BLUEPRINT_AUDIO_MOODS: Readonly<Record<string, BlueprintAudioMoodConfig>>;

export interface BlueprintVoiceoverLine {
	speaker: string;
	text: string;
	start: number;
	duration: number;
	pan: number;
	emotion?: string;
}

export interface ExtractedBlueprintAudioCues {
	duration: number;
	mood: BlueprintAudioMoodConfig;
	events: TimedSFXEvent[];
	voiceoverLines: BlueprintVoiceoverLine[];
}

export interface ScoreMovieBlueprintOptions {
	sampleRate?: number;
	musicStyle?: SynthTrackStyle | null;
	musicGain?: number;
	bpm?: number;
	ambientPreset?: SFXPresetName | null;
	ambientGain?: number;
	sfxGain?: number;
	includeVoiceoverSynth?: boolean;
	voiceoverGain?: number;
	includeSlateClick?: boolean;
	includeFootsteps?: boolean;
	seed?: number;
	outputPath?: string | null;
}

export interface ScoreMovieBlueprintResult {
	wav: Uint8Array;
	left: Float32Array;
	right: Float32Array;
	sampleRate: number;
	duration: number;
	mood: BlueprintAudioMoodConfig;
	eventCount: number;
	voiceoverLineCount: number;
	peak: number;
	outputPath: string | null;
}

export declare function extractAudioCuesFromBlueprint(
	blueprint: Record<string, unknown>,
	options?: { includeSlateClick?: boolean; includeFootsteps?: boolean; sfxGain?: number; seed?: number }
): ExtractedBlueprintAudioCues;

export declare function scoreMovieBlueprint(
	blueprint: Record<string, unknown>,
	options?: ScoreMovieBlueprintOptions
): ScoreMovieBlueprintResult;

// ---------------------------------------------------------------------------
// Video-Only Scope & Game-Module Deprecation Registry (`RustyDeprecation.js`)
// ---------------------------------------------------------------------------

export type DeprecatedGameModuleCategory =
	| 'game-controls'
	| 'webxr'
	| 'game-physics'
	| 'game-runtime'
	| 'game-interaction'
	| 'stereo-vr'
	| 'game-collision';

export interface DeprecatedGameModuleEntry {
	readonly id: string;
	readonly path: string;
	readonly category: DeprecatedGameModuleCategory;
	readonly reason: string;
	readonly replacement: string;
}

export declare const DEPRECATED_GAME_MODULES: ReadonlyArray<DeprecatedGameModuleEntry>;
export declare function isDeprecatedGameModule( nameOrPath: string ): DeprecatedGameModuleEntry | null;
export declare function warnGameOnlyDeprecated( moduleName: string, replacement?: string ): boolean;
export declare function setDeprecationWarningsEnabled( enabled: boolean ): void;
export declare function getDeprecationWarningsEnabled(): boolean;
export declare function resetDeprecationWarnings(): void;

// ---------------------------------------------------------------------------
// PreflightShotQA (`examples/jsm/offline/PreflightShotQA.js`)
// ---------------------------------------------------------------------------

export interface PreflightShotFrameInput {
	shotId?: string;
	label?: string;
	frameIndex?: number;
	rgba: Uint8Array | Uint8ClampedArray;
	width: number;
	height: number;
	dataUrl?: string | null;
	target?: string;
	subjectMask?: Uint8Array | null;
}

export interface PreflightShotQAOptions {
	target?: string;
	minScore?: number;
	warnScore?: number;
	maxClippedPercent?: number;
	maxCrushedPercent?: number;
}

export interface PreflightShotEntryReport {
	shotId: string;
	label: string;
	frameIndex: number;
	width: number;
	height: number;
	status: 'PASS' | 'WARN' | 'FAIL';
	passed: boolean;
	lightingScore: number;
	lightingGrade: string;
	keyToFillRatio: number;
	clippedPercent: number;
	crushedPercent: number;
	meanLuma: number;
	stdLuma: number;
	dataUrl: string | null;
	blankCheck: Record<string, unknown>;
	lighting: Record<string, unknown>;
	scopesSummary: Record<string, unknown> | null;
	warnings: string[];
	failures: string[];
}

export interface PreflightShotQAReport {
	passed: boolean;
	totalShots: number;
	passCount: number;
	warnCount: number;
	failCount: number;
	meanLightingScore: number;
	shots: PreflightShotEntryReport[];
	warnings: string[];
	failures: string[];
}

export declare function evaluatePreflightShots(
	shotFrames: readonly PreflightShotFrameInput[],
	options?: PreflightShotQAOptions
): PreflightShotQAReport;

export declare function formatPreflightConsoleTable( report: PreflightShotQAReport ): string;

export declare function formatPreflightHTMLReport(
	report: PreflightShotQAReport,
	options?: { title?: string }
): string;

// ---------------------------------------------------------------------------
// VideoFrameBridge (`examples/jsm/offline/VideoFrameBridge.js`, Node-only)
// ---------------------------------------------------------------------------

export interface ProbedMediaInfo {
	filePath: string;
	width: number;
	height: number;
	fps: number;
	duration: number;
	frameCount: number;
	hasVideo: boolean;
	hasAudio: boolean;
}

export declare function probeMedia(
	filePath: string,
	options?: { ffprobePath?: string }
): ProbedMediaInfo;

export declare function extractAudioToWav(
	inputPath: string,
	outWavPath: string,
	options?: { sampleRate?: number; channels?: 1 | 2; ffmpegPath?: string }
): { wavPath: string; sampleRate: number; channels: number; bytes: number };

export declare function extractVideoFrames(
	inputPath: string,
	outDir: string,
	options?: {
		fps?: number;
		width?: number | null;
		height?: number | null;
		format?: 'jpg' | 'png';
		quality?: number;
		maxSeconds?: number | null;
		ffmpegPath?: string;
	}
): { outDir: string; format: string; fps: number; frameCount: number; pattern: string };

export declare function createVideoClipServer(
	clipMap: Record<string, { dir: string; format?: string }>,
	options?: { host?: string; port?: number }
): Promise<{ url: string; port: number; close: () => Promise<void> }>;

export declare function trackVideoFileCamera(
	inputPath: string,
	options?: {
		fps?: number;
		trackWidth?: number;
		trackHeight?: number;
		maxFeatures?: number;
		maxSeconds?: number | null;
		smoothing?: number;
		useWasm?: boolean;
		ffmpegPath?: string;
	}
): Record<string, unknown>;

export declare function extractVideoPalette(
	inputPath: string,
	options?: {
		sampleWidth?: number;
		sampleHeight?: number;
		sampleTime?: number;
		ffmpegPath?: string;
	}
): Record<string, unknown>;

export declare function extractVideoSubjectMattes(
	inputPath: string,
	outDir: string,
	options?: {
		fps?: number;
		matteWidth?: number;
		matteHeight?: number;
		sensitivity?: number;
		maxSeconds?: number | null;
		useWasm?: boolean;
		ffmpegPath?: string;
	}
): { outDir: string; format: 'png'; fps: number; frameCount: number; backend: string };

// ---------------------------------------------------------------------------
// VisualRegressionQA (`examples/jsm/offline/VisualRegressionQA.js`)
// ---------------------------------------------------------------------------

export interface RegressionThresholds {
	readonly minPSNR: number;
	readonly minSSIM: number;
	readonly maxMAE: number;
	readonly maxChangedPercent: number;
	readonly minLightingScore: number;
	readonly allowBlank: boolean;
}

export declare const DEFAULT_REGRESSION_THRESHOLDS: Readonly<RegressionThresholds>;

export interface RegressionFrameInput {
	rgba: Uint8Array | Uint8ClampedArray;
	width: number;
	height: number;
	label?: string;
}

export interface CompareFrameRegressionOptions {
	label?: string;
	thresholds?: Partial<RegressionThresholds>;
	generateHeatmap?: boolean;
	heatmapGain?: number;
	diffThreshold?: number;
	runLightingCheck?: boolean;
}

export interface FrameRegressionResult {
	name: string;
	status: 'PASS' | 'WARN' | 'FAIL' | string;
	passed: boolean;
	width: number;
	height: number;
	mse: number;
	psnr: number;
	ssim: number;
	minBlockSSIM: number;
	mae: number;
	maxAbsDiff: number;
	changedPercent: number;
	isBlank: boolean;
	lightingScore: number | null;
	baselineLightingScore: number | null;
	lightingDelta: number | null;
	lightingGrade: string | null;
	failures: string[];
	warnings: string[];
	diffHeatmapRGBA: Uint8ClampedArray | null;
}

export declare function compareFrameRegression(
	baselineFrame: RegressionFrameInput,
	candidateFrame: RegressionFrameInput,
	options?: CompareFrameRegressionOptions
): FrameRegressionResult;

export interface RegressionFramePair {
	label?: string;
	baseline: RegressionFrameInput;
	candidate: RegressionFrameInput;
}

export interface VisualRegressionSuiteReport {
	passed: boolean;
	total: number;
	passCount: number;
	warnCount: number;
	failCount: number;
	meanPSNR: number;
	meanSSIM: number;
	results: FrameRegressionResult[];
	failures: string[];
	warnings: string[];
}

export declare function evaluateVisualRegressionSuite(
	pairs: ReadonlyArray<RegressionFramePair>,
	options?: CompareFrameRegressionOptions
): VisualRegressionSuiteReport;

export declare function formatRegressionConsoleTable( report: VisualRegressionSuiteReport ): string;

export declare function formatRegressionHTMLReport(
	report: VisualRegressionSuiteReport,
	options?: { title?: string; imageBase64Map?: Record<string, { baseline?: string; candidate?: string; diff?: string }> }
): string;

// ---------------------------------------------------------------------------
// SpatialAudioMixer (`examples/jsm/offline/SpatialAudioMixer.js`)
// ---------------------------------------------------------------------------

export type AttenuationModelName = 'INVERSE' | 'LINEAR' | 'EXPONENTIAL';

export declare const ATTENUATION_MODELS: Readonly<Record<AttenuationModelName, AttenuationModelName>>;

export interface SpatialGainOptions {
	refDistance?: number;
	maxDistance?: number;
	rolloff?: number;
	attenuationModel?: AttenuationModelName | string;
	panPower?: number;
	airAbsorption?: number;
}

export interface SpatialGainResult {
	leftGain: number;
	rightGain: number;
	distance: number;
	pan: number;
	attenuation: number;
	itdSeconds: number;
	lowpassCutoffHz: number;
}

export declare function computeSpatialGains(
	listenerPos: Vector3Like | readonly [ number, number, number ],
	listenerRight: Vector3Like | readonly [ number, number, number ],
	listenerForward: Vector3Like | readonly [ number, number, number ],
	sourcePos: Vector3Like | readonly [ number, number, number ],
	options?: SpatialGainOptions
): SpatialGainResult;

export interface SpatialAudioSourceSpec extends SpatialGainOptions {
	id?: string;
	samples: Float32Array;
	sampleRate?: number;
	startTime?: number;
	volume?: number;
	gain?: number;
	loop?: boolean;
	model?: AttenuationModelName | string;
	doppler?: boolean;
	dopplerScale?: number;
	reverbSend?: number;
	positionTrack?:
		| Vector3Like
		| readonly [ number, number, number ]
		| ( ( timeSeconds: number ) => Vector3Like | readonly [ number, number, number ] );
	position?:
		| Vector3Like
		| readonly [ number, number, number ]
		| ( ( timeSeconds: number ) => Vector3Like | readonly [ number, number, number ] );
}

export interface SpatialAudioListenerPose {
	position: Vector3Like | readonly [ number, number, number ];
	right?: Vector3Like | readonly [ number, number, number ];
	forward?: Vector3Like | readonly [ number, number, number ];
	up?: Vector3Like | readonly [ number, number, number ];
}

export interface MixSpatialAudioSceneOptions {
	duration: number;
	sampleRate?: number;
	bitDepth?: 16 | 32;
	speedOfSound?: number;
	reverbMix?: number;
	reverbDecay?: number;
	listenerTrack?: SpatialAudioListenerPose | ( ( timeSeconds: number ) => SpatialAudioListenerPose );
	listener?: SpatialAudioListenerPose | ( ( timeSeconds: number ) => SpatialAudioListenerPose );
	sources: ReadonlyArray<SpatialAudioSourceSpec>;
}

export interface SpatialAudioMixResult {
	left: Float32Array;
	right: Float32Array;
	wavBuffer: Uint8Array;
	sampleRate: number;
	duration: number;
	peakDb: number;
}

export declare function mixSpatialAudioScene( options?: MixSpatialAudioSceneOptions ): SpatialAudioMixResult;
