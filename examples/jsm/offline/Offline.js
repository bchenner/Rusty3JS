export {
	mulberry32,
	halton,
	r2Sequence,
	latticeSample,
	blackmanHarris1D,
	reconstructionWeight,
	sampleReconstructionFilter,
	sampleDiskConcentric,
	sampleAperture,
	shutterWeight,
	buildSampleSchedule
} from './Sampling.js';

export {
	OfflineAccumulator,
	OfflineAccumulatorBase,
	applyCameraJitter,
	restoreCameraJitter
} from './OfflineAccumulator.js';

export { WebCodecsRecorder } from './WebCodecsRecorder.js';

export {
	VALID_RENDERERS,
	DEFAULT_MANIFEST_QUALITY,
	validateShotManifest,
	resolveShotAtFrame,
	createShotManifestPlan
} from './ShotManifest.js';

export {
	formatFrameFilename,
	EXRSequenceWriter
} from './EXRSequenceWriter.js';

export {
	RenderProfiler,
	computePercentiles
} from './RenderProfiler.js';

export {
	HARDWARE_PROFILES,
	splitRangeIntoChunks,
	planManifestShards,
	estimateRenderBudget,
	mergeShardReports,
	formatRenderPlanTable
} from './RenderFarmScheduler.js';

export {
	DEPRECATED_GAME_MODULES,
	isDeprecatedGameModule,
	warnGameOnlyDeprecated,
	setDeprecationWarningsEnabled,
	getDeprecationWarningsEnabled,
	resetDeprecationWarnings
} from '../utils/RustyDeprecation.js';

export {
	evaluatePreflightShots,
	formatPreflightConsoleTable,
	formatPreflightHTMLReport
} from './PreflightShotQA.js';

export {
	DEFAULT_REGRESSION_THRESHOLDS,
	compareFrameRegression,
	evaluateVisualRegressionSuite,
	formatRegressionConsoleTable,
	formatRegressionHTMLReport
} from './VisualRegressionQA.js';

export {
	ATTENUATION_MODELS,
	computeSpatialGains,
	mixSpatialAudioScene
} from './SpatialAudioMixer.js';
