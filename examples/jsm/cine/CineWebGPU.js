import { RectAreaLightNode } from 'three/webgpu';
import { RectAreaLightTexturesLib } from '../lights/RectAreaLightTexturesLib.js';

let _ltcInitialized = false;

/**
 * Idempotently initializes the Linearly Transformed Cosines (LTC) lookup tables required
 * for `RectAreaLight`, `StudioLightRig`, and `AreaLightShadowRig` under `WebGPURenderer`.
 *
 * @return {boolean} `true` when LTC tables are initialized.
 */
export function initWebGPURectAreaLights() {

	if ( ! _ltcInitialized ) {

		RectAreaLightNode.setLTC( RectAreaLightTexturesLib.init() );
		_ltcInitialized = true;

	}

	return true;

}

export * from './Cine.js';
export { CinematicGI, GI_PRESETS } from '../lighting/CinematicGI.js';
export { PCSSShadowNode, PCSSShadowFilter, createPCSSFilter } from '../tsl/shadows/PCSSShadowNode.js';
export { AreaShadowFilter } from '../tsl/shadows/AreaShadowFilter.js';
export { SampledShadowFilter, SampledPointShadowFilter, useSampledShadows } from '../tsl/shadows/SampledShadowFilter.js';
export { noiseCoordinate, sampleIndex, sampleNoise } from '../tsl/utils/SampleNoise.js';
export {
	AOVPipeline,
	AOV_CHANNELS,
	assignObjectIds,
	murmurHash3,
	cryptomatteHashToFloat,
	idToColor
} from './AOVPipeline.js';
export { cinePost, CinePostNode } from '../tsl/display/CinePostNode.js';
export { anamorphicFlare, AnamorphicFlareNode } from '../tsl/display/AnamorphicFlareNode.js';
export { lensEffects, LensEffectsNode } from '../tsl/display/LensEffectsNode.js';
export { lutGrade, LUTPostNode } from '../tsl/display/LUTPostNode.js';
export { bokehDoF, BokehDoFNode } from '../tsl/display/BokehDoFNode.js';
export { shotTransition, TransitionNode, TRANSITION_TYPES } from '../tsl/display/TransitionNode.js';
export { volumetricFog, VolumetricFogNode } from '../tsl/display/VolumetricFogNode.js';
export { sunShafts, ScreenSpaceSunShaftsNode } from '../tsl/display/ScreenSpaceSunShaftsNode.js';
export { CinemaPipeline, createCinemaPipeline } from './CinemaPipeline.js';
export { physicalSky, PhysicalSkyNode, SKY_TIME_PRESETS } from '../tsl/display/PhysicalSkyNode.js';
export { volumetricClouds, VolumetricCloudsNode, CLOUD_PRESETS } from '../tsl/display/VolumetricCloudsNode.js';
export { separableSSS, SeparableSSSNode, SSS_PROFILES } from '../tsl/display/SeparableSSSNode.js';
export {
	STUDIO_MATERIAL_PRESETS,
	listStudioMaterials,
	createStudioMaterial,
	applyStudioMaterialsByRole
} from './MaterialLibrary.js';
export {
	WATER_PRESETS,
	gerstnerWavesNode,
	causticsPatternNode,
	shorelineFoamNode,
	createWaterMaterial
} from '../tsl/materials/WaterSurfaceNode.js';
export {
	CLOTH_PIN_MODES,
	clothFlutterNode,
	applyClothFlutter
} from '../tsl/materials/ClothFlutterNode.js';
export {
	foliageWindNode,
	applyFoliageWind
} from '../tsl/materials/FoliageWindNode.js';
export {
	GLASS_PRESETS,
	createCrystalGlassMaterial
} from '../tsl/materials/GlassRefractionNode.js';
export {
	HOLOGRAM_PRESETS,
	createHologramMaterial
} from '../tsl/materials/HologramShaderNode.js';
export {
	BIOME_MATERIAL_PRESETS,
	triplanarFbmNode,
	createTerrainBiomeMaterial
} from '../tsl/materials/TriplanarBlendNode.js';
export {
	RAIN_SURFACE_PRESETS,
	rainRipplesNormalNode,
	createRainPuddleMaterial
} from '../tsl/materials/RainPuddleRipplesNode.js';
export {
	ACCUMULATION_PRESETS,
	accumulationMaskNode,
	applyTopAccumulation
} from '../tsl/materials/SnowAccumulationNode.js';
export {
	AGX_LOOKS,
	AgXColorNode,
	agxToneMapping,
	evaluateAgXRGB,
	kullaContyEnergyCompensation
} from '../tsl/display/AgXColorNode.js';
export {
	sampleIrradianceVolume,
	applyIrradianceVolume,
	applyIrradianceVolumeToScene
} from '../tsl/lighting/IrradianceVolumeNode.js';
export {
	generateSTBNTile,
	createSTBNTexture,
	sampleSTBN,
	interleavedGradientNoise
} from '../tsl/display/BlueNoiseSTBN.js';
export {
	ScreenSpaceContactShadowsNode,
	contactShadows
} from '../tsl/display/ScreenSpaceContactShadowsNode.js';
export {
	SUBSTRATE_PRESETS,
	buildLayeredMaterialNodes,
	createLayeredMaterial,
	applyMaterialLayer
} from '../tsl/materials/LayeredMaterialNode.js';
export {
	MUSIC_VIDEO_FX_PRESETS,
	MusicVideoFXNode,
	musicVideoFX,
	compositeBehindSubjectNode
} from '../tsl/display/MusicVideoFXNode.js';
export {
	ENV_LYRIC_PRESETS,
	EnvironmentalLyricNode,
	environmentalLyricComposite
} from '../tsl/display/EnvironmentalLyricNode.js';
export {
	FIRE_SMOKE_PRESETS,
	volumetricFireSmokeMaterial,
	VolumetricFireEmitter
} from '../tsl/display/VolumetricFireSmokeNode.js';
export {
	BLEND_MODES,
	SPLIT_LAYOUTS,
	blendLayersNode,
	chromaKeyDespillNode,
	multiPanelCompositeNode,
	VideoCompositorNode,
	videoCompositor
} from '../tsl/display/VideoCompositorNode.js';
export {
	createHoldoutMaterial,
	ShadowCatcherCompositeNode,
	shadowCatcherCompositeNode,
	ShadowCatcherStage
} from '../tsl/display/ShadowCatcherHoldout.js';
export {
	HAIR_SHADER_PRESETS,
	EYE_SHADER_PRESETS,
	createAnisotropicHairMaterial,
	createExpressiveEyeMaterial,
	buildExpressiveEyePair
} from '../tsl/materials/HeroCharacterShaders.js';
export {
	RAYMARCHED_FIRE_PRESETS,
	RaymarchedFireVolumeNode,
	raymarchedFireVolume,
	createRaymarchedFireVolumeMaterial,
	RaymarchedFireVolume
} from '../tsl/display/RaymarchedFireVolumeNode.js';
export {
	GPU_EMITTER_TYPES,
	GPU_PARTICLE_PRESETS,
	evaluateAnalyticCurlNoise3D,
	GPUParticleSystem,
	createGPUParticleSystem
} from '../fx/GPUParticleSystem.js';

export {
	HEX_TILING_PRESETS,
	evaluateHexLatticeCPU,
	hexTileTextureNode,
	hexTileNormalNode,
	parallaxOcclusionUVNode,
	applyHexTilingToNodeMaterial
} from '../tsl/materials/HexTilingNode.js';
