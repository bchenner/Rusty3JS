/**
 * Complete Turnkey Lyric Music Video Format Presets for Rusty3JS v0.7.0.
 *
 * Covers ALL 9 major real-world music-video & lyric-video formats so an AI agent or filmmaker
 * can switch from a Khantrast Official Lyric AMV to a 3D World Fly-Through, Scrapbook Collage,
 * Rain-on-Glass Practical shoot, Manga Comic Panel, or Motion-Tracked Street Sign in ONE flag:
 *
 * 1. `AMV_KHANTRAST`        — Khantrast Official Lyric AMV (Giant Behind-Subject Wall + Bordered Badge + Ribbons + Auto-Palette + Impact Frames)
 * 2. `TRACKED_WORLD`        — Motion-Tracked / In-the-World 3D Signage (LK Optical Flow + Neon Light Spill + Wet Ground Reflections)
 * 3. `WORLD_3D_FLYTHROUGH`  — Full 3D World Camera-Fly-Through Typography (`LyricWorld3DStage`)
 * 4. `SCRAPBOOK_COLLAGE`    — Scrapbook / Mixed-Media Collage (Ripped Paper + Tape + Highlighter + 12fps On-2s + Paper Grain)
 * 5. `PRACTICAL_RAIN_GLASS` — Practical / Physical Material (Refracting Rain Droplets on Glass + Dreamy Soft Ink)
 * 6. `VIRAL_VELOCITY`       — Viral Velocity / TikTok / Reels / CapCut (Snap Velocity + Hype Drop + Kinetic Pop)
 * 7. `KINETIC_CHOREOGRAPHY` — Pure Kinetic Typography Choreography (Swiss Poster Grid + Slant Snaps + Accent Bars)
 * 8. `MOOD_LOOP_LOFI`       — Mood Loop / Lofi Visualizer Hybrid (Airy Italic Serif + Curved Retro CRT + Mirror Wave)
 * 9. `COMIC_MANGA_STORY`    — Animated Story / Comic & Manga Panel (Speed Lines + Halftone Screen + Comic Speech Box + Impact Frames)
 *
 * 100% WebGL + WebGPU safe (pure JS declarative templates, zero GPU imports).
 *
 * @module LyricFormatTemplates
 */

/**
 * Frozen catalog of all 9 turnkey lyric music-video format presets.
 *
 * @constant
 * @type {Readonly<Object<string, Object>>}
 */
export const LYRIC_FORMAT_PRESETS = Object.freeze( {
	AMV_KHANTRAST: Object.freeze( {
		id: 'AMV_KHANTRAST',
		label: 'Khantrast Official Lyric AMV (Giant Behind-Subject Stack + Bordered Badge + Impact Frames)',
		description: 'Giant slanted repeating word wall behind the foreground character, bordered PANIC!-style callout badge & sweeping accent ribbons in front, auto scene-palette harmonization, Twixtor AMV_SNAP velocity, S_Shake, Deep Glow, and B&W/invert Impact Frames.',
		mode: 'FOOTAGE',
		environment: 'FLAT_OVERLAY',
		placement: null,
		world3DTheme: null,
		style: 'AMV_KHANTRAST',
		fxPreset: 'AMV_KHANTRAST',
		cutMode: 'DROP_STACCATO',
		velocityMode: 'AMV_SNAP',
		visualizer: false,
		dimBackground: 0.04,
		beatZoomAmount: 0.065,
		textBehindSubject: true,
		autoMatte: true,
		autoPalette: true,
		trackCamera: false
	} ),
	TRACKED_WORLD: Object.freeze( {
		id: 'TRACKED_WORLD',
		label: 'Motion-Tracked / In-the-World 3D Lyrics (Camera-Tracked Neon Sign + Reflections)',
		description: 'Rust/WASM Lucas-Kanade optical-flow camera tracking locks extruded 3D neon lyrics into existing footage while WebGPU EnvironmentalLyricNode casts real light spill, wet-surface reflections, shadows, and surface bump.',
		mode: 'ENVIRONMENTAL',
		environment: 'NEON_WET_STREET',
		placement: 'FLOATING_3D_SIGN',
		world3DTheme: null,
		style: 'NEON_SABER',
		fxPreset: 'CLEAN_POP',
		cutMode: 'ENERGY_ADAPTIVE',
		velocityMode: 'BEAT_RAMP',
		visualizer: false,
		dimBackground: 0.06,
		beatZoomAmount: 0.035,
		textBehindSubject: false,
		autoMatte: false,
		autoPalette: false,
		trackCamera: true
	} ),
	WORLD_3D_FLYTHROUGH: Object.freeze( {
		id: 'WORLD_3D_FLYTHROUGH',
		label: 'Full 3D World Camera-Fly-Through Typography (Procedural 3D Cinema World)',
		description: 'Pure 3D procedural cinema world (NEON_TUNNEL, CELESTIAL_ATLAS, ARCHITECTURAL_HALL, or CYBER_RAIN_ROOFTOP) where the camera glides smoothly along a 3D spline from illuminated extruded lyric sculpture to sculpture.',
		mode: 'WORLD_3D',
		environment: 'FLAT_OVERLAY',
		placement: null,
		world3DTheme: 'NEON_TUNNEL',
		style: 'THREE_D_FLY',
		fxPreset: 'NEON_CLUB',
		cutMode: 'EVERY_2_BARS',
		velocityMode: 'NORMAL',
		visualizer: false,
		dimBackground: 0.0,
		beatZoomAmount: 0.0,
		textBehindSubject: false,
		autoMatte: false,
		autoPalette: false,
		trackCamera: false
	} ),
	SCRAPBOOK_COLLAGE: Object.freeze( {
		id: 'SCRAPBOOK_COLLAGE',
		label: 'Scrapbook / Mixed-Media Collage (Ripped Paper + Masking Tape + 12fps On-2s)',
		description: 'Tactile ripped-paper cutout cards pinned with translucent masking tape, yellow highlighter swipes, marker handwriting, stop-motion 12fps on-2s jitter, and warm analog paper fiber grain.',
		mode: 'FOOTAGE',
		environment: 'FLAT_OVERLAY',
		placement: null,
		world3DTheme: null,
		style: 'SCRAPBOOK_COLLAGE',
		fxPreset: 'SCRAPBOOK_PAPER',
		cutMode: 'EVERY_BAR',
		velocityMode: 'NORMAL',
		visualizer: false,
		dimBackground: 0.10,
		beatZoomAmount: 0.025,
		textBehindSubject: false,
		autoMatte: false,
		autoPalette: false,
		trackCamera: false
	} ),
	PRACTICAL_RAIN_GLASS: Object.freeze( {
		id: 'PRACTICAL_RAIN_GLASS',
		label: 'Practical / Physical Material (Refracting Rain Window Glass + Soft Ink)',
		description: 'Physical sliding rain droplets refracting footage and soft feathered ink lyrics across macro window glass with dreamy atmospheric Deep Glow.',
		mode: 'FOOTAGE',
		environment: 'FLAT_OVERLAY',
		placement: null,
		world3DTheme: null,
		style: 'PRACTICAL_INK',
		fxPreset: 'RAIN_GLASS_MACRO',
		cutMode: 'EVERY_2_BARS',
		velocityMode: 'SLOW_MO',
		visualizer: false,
		dimBackground: 0.12,
		beatZoomAmount: 0.02,
		textBehindSubject: false,
		autoMatte: false,
		autoPalette: false,
		trackCamera: false
	} ),
	VIRAL_VELOCITY: Object.freeze( {
		id: 'VIRAL_VELOCITY',
		label: 'Viral Velocity / TikTok / Reels / CapCut Edit (Snap Ramps + Hype Drop)',
		description: 'High-impact word-by-word kinetic pop pills paired with aggressive AMV_SNAP velocity speed-ramps, staccato chorus cuts, beat zoom-punch, RGB split, and camera shake.',
		mode: 'FOOTAGE',
		environment: 'FLAT_OVERLAY',
		placement: null,
		world3DTheme: null,
		style: 'VIRAL_KINETIC',
		fxPreset: 'HYPE_DROP',
		cutMode: 'DROP_STACCATO',
		velocityMode: 'AMV_SNAP',
		visualizer: false,
		dimBackground: 0.14,
		beatZoomAmount: 0.075,
		textBehindSubject: false,
		autoMatte: false,
		autoPalette: false,
		trackCamera: false
	} ),
	KINETIC_CHOREOGRAPHY: Object.freeze( {
		id: 'KINETIC_CHOREOGRAPHY',
		label: 'Pure Kinetic Typography Choreography (Swiss Poster Grid + Slant Snaps)',
		description: 'Bold stacked Swiss-poster word choreography with dramatic emphasis scale contrast, rhythmic tilt snaps, geometric accent rule bars, and crisp beat punch.',
		mode: 'FOOTAGE',
		environment: 'FLAT_OVERLAY',
		placement: null,
		world3DTheme: null,
		style: 'KINETIC_POSTER',
		fxPreset: 'CLEAN_POP',
		cutMode: 'EVERY_BAR',
		velocityMode: 'BEAT_RAMP',
		visualizer: false,
		dimBackground: 0.34,
		beatZoomAmount: 0.04,
		textBehindSubject: false,
		autoMatte: false,
		autoPalette: true,
		trackCamera: false
	} ),
	MOOD_LOOP_LOFI: Object.freeze( {
		id: 'MOOD_LOOP_LOFI',
		label: 'Mood Loop / Lofi Visualizer Hybrid (Curved CRT + Italic Serif + Wave)',
		description: 'Airy italicized serif lyrics floating peacefully over slow-mo loop footage inside a warm curved retro CRT monitor with phosphor scanlines and subtle mirror-wave audio bars.',
		mode: 'FOOTAGE',
		environment: 'FLAT_OVERLAY',
		placement: null,
		world3DTheme: null,
		style: 'LOFI_SERIF',
		fxPreset: 'RETRO_CRT_LOFI',
		cutMode: 'EVERY_2_BARS',
		velocityMode: 'SLOW_MO',
		visualizer: Object.freeze( { mode: 'MIRROR_WAVE', barCount: 44 } ),
		dimBackground: 0.14,
		beatZoomAmount: 0.015,
		textBehindSubject: false,
		autoMatte: false,
		autoPalette: false,
		trackCamera: false
	} ),
	COMIC_MANGA_STORY: Object.freeze( {
		id: 'COMIC_MANGA_STORY',
		label: 'Animated Story / Comic & Manga Panel (Speed Lines + Halftone + Speech Box)',
		description: 'Radial anime speed-lines pulsing on beats, crisp ink manga outer borders, Ben-Day halftone dot screen, hard-shadow comic caption boxes, and dramatic Impact Frames.',
		mode: 'FOOTAGE',
		environment: 'FLAT_OVERLAY',
		placement: null,
		world3DTheme: null,
		style: 'MANGA_PANEL',
		fxPreset: 'MANGA_IMPACT',
		cutMode: 'ENERGY_ADAPTIVE',
		velocityMode: 'AMV_SNAP',
		visualizer: false,
		dimBackground: 0.06,
		beatZoomAmount: 0.055,
		textBehindSubject: false,
		autoMatte: false,
		autoPalette: true,
		trackCamera: false
	} )
} );

/**
 * Resolves a standard social/cinema aspect preset (`'16:9'`, `'9:16'`, `'1:1'`, `'4:5'`)
 * into even-pixel dimensions ready for H.264/BT.709 encoding.
 *
 * @param {string} [aspect='16:9'] - Aspect ratio token.
 * @return {{ width: number, height: number, aspect: string }} Even-integer output dimensions.
 */
export function resolveAspectPreset( aspect = '16:9' ) {

	const key = String( aspect || '16:9' ).trim().toLowerCase();
	if ( key === '9:16' || key === 'vertical' || key === 'tiktok' || key === 'reels' ) return { width: 720, height: 1280, aspect: '9:16' };
	if ( key === '1:1' || key === 'square' ) return { width: 1080, height: 1080, aspect: '1:1' };
	if ( key === '4:5' || key === 'portrait' ) return { width: 864, height: 1080, aspect: '4:5' };
	if ( key === '21:9' || key === 'scope' ) return { width: 1680, height: 720, aspect: '21:9' };
	return { width: 1280, height: 720, aspect: '16:9' };

}

/**
 * Builds a complete, validated-ready `MusicVideoRecipe` JSON object from any of the 9
 * {@link LYRIC_FORMAT_PRESETS} plus optional user overrides (`aspect`, `width`, `height`,
 * `fps`, `duration`, `clips`, `lyrics`, `beatGrid`, `palette`, `artistTag`, `world3DTheme`).
 *
 * @param {string} formatName - Key in {@link LYRIC_FORMAT_PRESETS}.
 * @param {Object} [inputs={}] - User overrides and media inputs.
 * @return {Object} Declarative `MusicVideoRecipe` ready for `compileMusicVideo()`.
 */
export function createFormatRecipe( formatName, inputs = {} ) {

	const key = String( formatName || 'AMV_KHANTRAST' ).trim().toUpperCase();
	const preset = LYRIC_FORMAT_PRESETS[ key ];

	if ( ! preset ) {

		throw new Error( `Unknown lyric format preset "${ formatName }". Available: ${ Object.keys( LYRIC_FORMAT_PRESETS ).join( ', ' ) }.` );

	}

	const opts = inputs || {};
	const dims = resolveAspectPreset( opts.aspect || '16:9' );
	const width = opts.width !== undefined ? Math.floor( Number( opts.width ) ) : dims.width;
	const height = opts.height !== undefined ? Math.floor( Number( opts.height ) ) : dims.height;

	const recipe = {
		title: opts.title || `Rusty3JS — ${ preset.id } Lyric Video`,
		format: preset.id,
		width,
		height,
		fps: opts.fps !== undefined ? Number( opts.fps ) : 30,
		duration: opts.duration !== undefined ? opts.duration : null,
		bpm: opts.bpm !== undefined ? opts.bpm : null,
		environment: opts.environment !== undefined ? opts.environment : preset.environment,
		placement: opts.placement !== undefined ? opts.placement : preset.placement,
		world3DTheme: opts.world3DTheme !== undefined ? opts.world3DTheme : preset.world3DTheme,
		style: opts.style !== undefined ? opts.style : preset.style,
		styleOverrides: Object.assign( {}, opts.styleOverrides || {} ),
		fxPreset: opts.fxPreset !== undefined ? opts.fxPreset : preset.fxPreset,
		fx: Object.assign( {}, opts.fx || {} ),
		cutMode: opts.cutMode !== undefined ? opts.cutMode : preset.cutMode,
		velocityMode: opts.velocityMode !== undefined ? opts.velocityMode : preset.velocityMode,
		visualizer: opts.visualizer !== undefined ? opts.visualizer : preset.visualizer,
		dimBackground: opts.dimBackground !== undefined ? opts.dimBackground : preset.dimBackground,
		beatZoomAmount: opts.beatZoomAmount !== undefined ? opts.beatZoomAmount : preset.beatZoomAmount,
		textBehindSubject: opts.textBehindSubject !== undefined ? Boolean( opts.textBehindSubject ) : preset.textBehindSubject,
		artistTag: opts.artistTag !== undefined ? String( opts.artistTag ) : '',
		palette: opts.palette || null,
		clips: Array.isArray( opts.clips ) ? opts.clips.slice() : [],
		cameraTracks: opts.cameraTracks || null,
		lyrics: opts.lyrics !== undefined ? opts.lyrics : '',
		audio: opts.audio || null,
		beatGrid: opts.beatGrid || null
	};

	if ( opts.clipServerUrl ) recipe.clipServerUrl = opts.clipServerUrl;
	return recipe;

}
