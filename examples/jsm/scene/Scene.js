export {
	SceneLayer,
	SceneLayerStack
} from './SceneLayer.js';

export {
	Mulberry32,
	valueNoise2D,
	fbm2D,
	createNoise2D,
	poissonDiskSample,
	ProceduralScatter
} from './ProceduralScatter.js';

export { TreeRaycaster } from '../utils/TreeRaycaster.js';
export { createEdgesGeometry, createWireframeGeometry } from '../utils/FastEdges.js';

export {
	registerSockets,
	getSockets,
	getSocket,
	snapSocketToSocket,
	snapToSurface,
	snapToGrid,
	snapAngle,
	ProxyHeroManager
} from './KitPlacement.js';

export {
	GreyboxSetAdapter,
	fromGreyboxJSON,
	toGreyboxJSON,
	greyboxToThree,
	threeToGreybox
} from './GreyboxSetAdapter.js';

export {
	ArchitecturalKit,
	buildRoom,
	buildCorridor,
	buildStaircase,
	buildCityBlock
} from './ArchitecturalKit.js';

export {
	INSPECT_SEVERITY,
	inspectAsset,
	prepareAssetForStudio,
	formatInspectReport
} from './AssetInspector.js';

export {
	TERRAIN_PRESETS,
	buildTerrain,
	sampleTerrainHeight,
	sampleTerrainNormal
} from './TerrainGenerator.js';

export {
	PROP_CATALOG,
	StudioPropKit,
	buildDesk,
	buildChair,
	buildBookshelf,
	buildLamp,
	buildMonitor,
	buildStylizedTree,
	buildStreetLamp,
	buildStylizedCar,
	buildCrate,
	buildPlantPot
} from './StudioPropKit.js';

export {
	STUDIO_SET_PRESETS,
	buildFurnishedStudio
} from './InteriorDecorator.js';

export {
	EXTERIOR_WORLD_PRESETS,
	buildExteriorWorld
} from './ExteriorDecorator.js';

export {
	BLUEPRINT_SCHEMA_VERSION,
	SUPPORTED_BLUEPRINT_SCHEMA_VERSIONS,
	validateMovieBlueprint,
	compileMovieBlueprint
} from './MovieBlueprint.js';

export {
	STUDIO_IMPORT_PROFILES,
	normalizeAssetScaleAndGround,
	sanitizeStudioMaterials,
	prepareStudioGLTF
} from './GLTFStudioImporter.js';

export {
	CITY_STYLES,
	buildProceduralCity
} from './ProceduralCityGenerator.js';

export {
	setModelingWasmBridge,
	getModelingWasmBridge,
	createModelingWasmBridge,
	subdivideMesh,
	bevelMesh,
	createBeveledBoxGeometry,
	smoothMesh,
	solidifyMesh,
	displaceMesh,
	ModifierStack
} from './GeometryModifiers.js';

export {
	GREASE_PENCIL_BRUSHES,
	GreasePencilStroke,
	GreasePencil3D
} from './GreasePencil3D.js';

export {
	analyzeMeshTopology,
	generateCleanUVs,
	repairMeshTopology,
	createQuadSphere,
	createQuadLoft,
	createQuadLathe,
	createQuadExtrude,
	createQuadTube,
	mirrorSymmetryMesh
} from './TopologyTools.js';

export {
	STUDIO_ASSET_TEMPLATES,
	buildStudioAsset,
	prepareAI3DAsset
} from './AgentAssetBuilder.js';

export {
	SDF_OP_STRIDE,
	SDF_PRIMITIVES,
	SDF_COMBINATORS,
	setSDFWasmBridge,
	getSDFWasmBridge,
	createSDFWasmBridge,
	SDFSculptor,
	SDF_SCULPT_PRESETS,
	buildSDFPreset
} from './SDFSculptor.js';

export {
	PCGScatterVolume
} from './PCGScatterVolume.js';

export {
	SEAMLESS_TEXTURE_PRESETS,
	setBakingWasmBridge,
	getBakingWasmBridge,
	bakeMeshMaps,
	bakeHighToLowNormalMap,
	generateSeamlessPBRTextureSet
} from './MeshTextureBaker.js';

export {
	VELOCITY_MODES,
	computeVelocitySourceTime,
	resolveClipFrame,
	synthesizeProceduralPlateRGBA,
	VideoPlateClip
} from './VideoPlateClip.js';

export {
	CUT_MODES,
	planBeatSyncedEdit,
	validateMusicVideoRecipe,
	compileMusicVideo
} from './MusicVideoComposer.js';

export {
	setTrackerWasmBridge,
	getTrackerWasmBridge,
	trackFrameMotion,
	extractSubjectMatte,
	extractScenePalette,
	CameraMotionTrack
} from './VideoMotionTracker.js';

export {
	WORLD_3D_THEMES,
	LyricWorld3DStage
} from './LyricWorld3DStage.js';

export {
	LYRIC_FORMAT_PRESETS,
	resolveAspectPreset,
	createFormatRecipe
} from './LyricFormatTemplates.js';

export {
	BOTANICAL_TREE_PRESETS,
	buildBotanicalTree
} from './BotanicalTreeBuilder.js';

export {
	setColorMatchWasmBridge,
	getColorMatchWasmBridge,
	computeColorStats,
	matchFrameColor
} from './ColorMatcher.js';

export {
	setSplatSortWasmBridge,
	getSplatSortWasmBridge,
	parseSplatBuffer,
	parseGaussianPly,
	createProceduralSplatScene,
	sortSplatsByDepth,
	GaussianSplatCloud
} from './GaussianSplatCloud.js';

export {
	PARALLAX_CAMERA_MOVES,
	synthesizeProceduralDepthMap,
	DepthParallaxStage
} from './DepthParallaxStage.js';

export {
	WORLD_KIT_THEMES,
	buildVoxelProp,
	buildFantasyProp,
	buildSciFiProp,
	buildStudioEquipProp,
	buildWorldKitProp,
	listWorldKitProps
} from './WorldKitLibrary.js';

export {
	SMART_MATERIAL_PRESETS,
	setSmartMaterialWasmBridge,
	getSmartMaterialWasmBridge,
	bakeSmartMaterialMaps,
	applySmartMaterialToMesh
} from './SmartMaterialBaker.js';

export {
	DECAL_PRESETS,
	createDecalTexture,
	StudioDecalProjector
} from './StudioDecalProjector.js';

export {
	MICRO_PBR_PRESETS,
	setMicroPBRWasmBridge,
	getMicroPBRWasmBridge,
	synthesizeMicroPBRMaps,
	createMicroPBRMaterial
} from './MicroDetailPBR.js';

export {
	MODERN_ARCH_CATALOG,
	buildBrutalistGalleryPavilion,
	buildOpticalCrystalStillLife,
	buildKineticStudioSculpture,
	buildIndustrialForgeHearth
} from './ModernArchitectureKit.js';

export {
	DIAGNOSTIC_SEVERITY,
	trianglesIntersect3D,
	detectCameraBlockage,
	auditCameraTrackBlockage,
	detectMeshPhasing,
	auditAnimationPhasing,
	diagnoseSceneIntegrity,
	SceneDiagnosticsOverlay
} from './SceneDiagnostics.js';

export {
	STUDIO_SCANNED_MATERIALS,
	STUDIO_SCANNED_HDRIS,
	resolvePolyHavenTextureUrls,
	resolvePolyHavenHDRIUrl,
	resolveAmbientCGUrls,
	searchPolyHavenAssets,
	calibrateMaterialAlbedo,
	createProceduralStudioHDRI,
	loadScannedMaterial,
	loadScannedHDRI,
	downloadStudioPack
} from './StudioAssetLibrary.js';

export {
	LOOKDEV_WEATHERING_PRESETS,
	computeWeightedNormals,
	createMicroBeveledBoxGeometry,
	createMicroBeveledCylinderGeometry,
	synthesizeRoughnessImperfectionTexture,
	bakeMeshLookdevMasks,
	applyStudioLookdev
} from './StudioLookdevPass.js';

export {
	IMAGE_PBR_CLASSES,
	setImageToPBRWasmBridge,
	getImageToPBRWasmBridge,
	decomposeImageToPBR,
	createMaterialFromImage
} from './ImageToPBR.js';
