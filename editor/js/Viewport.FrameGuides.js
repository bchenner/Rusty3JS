import { UIPanel } from './libs/ui.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

const FRAME_GUIDE_PRESETS = {
	'off': { label: 'Off', ratio: null },
	'9:16': { label: '9:16 (Vertical)', ratio: 9 / 16 },
	'16:9': { label: '16:9 (Widescreen)', ratio: 16 / 9 },
	'2.39:1': { label: '2.39:1 (Scope)', ratio: 2.39 },
	'4:5': { label: '4:5 (Portrait)', ratio: 4 / 5 },
	'1:1': { label: '1:1 (Square)', ratio: 1 }
};

function createSvgElement( tag, attrs ) {

	const el = document.createElementNS( SVG_NS, tag );

	if ( attrs !== undefined ) {

		for ( const key in attrs ) {

			el.setAttribute( key, attrs[ key ] );

		}

	}

	return el;

}

function setLine( line, x1, y1, x2, y2 ) {

	line.setAttribute( 'x1', x1 );
	line.setAttribute( 'y1', y1 );
	line.setAttribute( 'x2', x2 );
	line.setAttribute( 'y2', y2 );

}

function setRect( rect, x, y, width, height ) {

	rect.setAttribute( 'x', x );
	rect.setAttribute( 'y', y );
	rect.setAttribute( 'width', Math.max( 0, width ) );
	rect.setAttribute( 'height', Math.max( 0, height ) );

}

function ViewportFrameGuides( editor ) {

	const signals = editor.signals;
	const config = editor.config;

	const container = new UIPanel();
	container.setId( 'frameGuides' );
	container.setPosition( 'absolute' );
	container.setLeft( '0px' );
	container.setTop( '0px' );
	container.setWidth( '100%' );
	container.setHeight( '100%' );
	container.setOverflow( 'hidden' );
	container.dom.style.pointerEvents = 'none';

	const svg = createSvgElement( 'svg', {
		width: '100%',
		height: '100%'
	} );
	svg.style.display = 'block';
	container.dom.appendChild( svg );

	// Letterbox / pillarbox matte

	const maskPath = createSvgElement( 'path', {
		fill: 'rgba(0, 0, 0, 0.48)',
		'fill-rule': 'evenodd'
	} );
	svg.appendChild( maskPath );

	// 90% Action-Safe and 80% Title-Safe guides

	const safeGuidesGroup = createSvgElement( 'g', {
		fill: 'none',
		'stroke-width': '1'
	} );

	const actionSafeRect = createSvgElement( 'rect', {
		stroke: 'rgba(255, 255, 255, 0.4)',
		'stroke-dasharray': '6 4'
	} );
	safeGuidesGroup.appendChild( actionSafeRect );

	const titleSafeRect = createSvgElement( 'rect', {
		stroke: 'rgba(255, 255, 255, 0.28)',
		'stroke-dasharray': '3 3'
	} );
	safeGuidesGroup.appendChild( titleSafeRect );

	svg.appendChild( safeGuidesGroup );

	// Rule-of-Thirds grid lines

	const thirdsGroup = createSvgElement( 'g', {
		stroke: 'rgba(255, 255, 255, 0.28)',
		'stroke-width': '1'
	} );

	const thirdsV1 = createSvgElement( 'line' );
	const thirdsV2 = createSvgElement( 'line' );
	const thirdsH1 = createSvgElement( 'line' );
	const thirdsH2 = createSvgElement( 'line' );

	thirdsGroup.appendChild( thirdsV1 );
	thirdsGroup.appendChild( thirdsV2 );
	thirdsGroup.appendChild( thirdsH1 );
	thirdsGroup.appendChild( thirdsH2 );
	svg.appendChild( thirdsGroup );

	// Center crosshair

	const crosshairGroup = createSvgElement( 'g', {
		stroke: 'rgba(255, 255, 255, 0.7)',
		'stroke-width': '1'
	} );

	const crossTop = createSvgElement( 'line' );
	const crossBottom = createSvgElement( 'line' );
	const crossLeft = createSvgElement( 'line' );
	const crossRight = createSvgElement( 'line' );

	crosshairGroup.appendChild( crossTop );
	crosshairGroup.appendChild( crossBottom );
	crosshairGroup.appendChild( crossLeft );
	crosshairGroup.appendChild( crossRight );
	svg.appendChild( crosshairGroup );

	// Crisp outer crop border

	const cropBorder = createSvgElement( 'rect', {
		fill: 'none',
		stroke: 'rgba(255, 255, 255, 0.85)',
		'stroke-width': '1'
	} );
	svg.appendChild( cropBorder );

	// Subtle aspect-ratio label

	const aspectLabel = createSvgElement( 'text', {
		fill: 'rgba(255, 255, 255, 0.72)',
		'font-size': '11',
		'font-family': 'monospace'
	} );
	aspectLabel.style.textShadow = '0 1px 2px rgba(0, 0, 0, 0.75)';
	svg.appendChild( aspectLabel );

	function update() {

		const presetKey = editor.viewportFrameGuide || config.getKey( 'viewport/frameGuide' ) || 'off';
		const preset = Object.prototype.hasOwnProperty.call( FRAME_GUIDE_PRESETS, presetKey )
			? FRAME_GUIDE_PRESETS[ presetKey ]
			: FRAME_GUIDE_PRESETS[ 'off' ];

		if ( preset.ratio === null ) {

			container.setDisplay( 'none' );
			return;

		}

		container.setDisplay( 'block' );

		const host = container.dom.parentElement || container.dom;
		const width = host.offsetWidth;
		const height = host.offsetHeight;

		if ( width <= 0 || height <= 0 ) return;

		svg.setAttribute( 'viewBox', '0 0 ' + width + ' ' + height );

		const viewportRatio = width / height;
		const targetRatio = preset.ratio;

		let fw, fh, fx, fy;

		if ( viewportRatio > targetRatio ) {

			// Pillarbox (left / right bars)

			fh = height;
			fw = height * targetRatio;
			fx = ( width - fw ) / 2;
			fy = 0;

		} else {

			// Letterbox (top / bottom bars)

			fw = width;
			fh = width / targetRatio;
			fx = 0;
			fy = ( height - fh ) / 2;

		}

		const leftPx = Math.round( fx );
		const topPx = Math.round( fy );
		const rightPx = Math.round( fx + fw );
		const bottomPx = Math.round( fy + fh );

		// Matte mask using even-odd cutout

		maskPath.setAttribute(
			'd',
			'M 0 0 H ' + width + ' V ' + height + ' H 0 Z ' +
			'M ' + leftPx + ' ' + topPx + ' H ' + rightPx + ' V ' + bottomPx + ' H ' + leftPx + ' Z'
		);

		// Pixel-snapped crop border

		setRect( cropBorder, leftPx + 0.5, topPx + 0.5, rightPx - leftPx - 1, bottomPx - topPx - 1 );

		// Rule-of-Thirds lines

		const showThirds = config.getKey( 'viewport/frameGuide/thirds' ) !== false;
		thirdsGroup.style.display = showThirds ? '' : 'none';

		if ( showThirds ) {

			const vx1 = Math.round( fx + fw / 3 ) + 0.5;
			const vx2 = Math.round( fx + ( fw * 2 ) / 3 ) + 0.5;
			const hy1 = Math.round( fy + fh / 3 ) + 0.5;
			const hy2 = Math.round( fy + ( fh * 2 ) / 3 ) + 0.5;

			setLine( thirdsV1, vx1, topPx, vx1, bottomPx );
			setLine( thirdsV2, vx2, topPx, vx2, bottomPx );
			setLine( thirdsH1, leftPx, hy1, rightPx, hy1 );
			setLine( thirdsH2, leftPx, hy2, rightPx, hy2 );

		}

		// 90% Action-Safe & 80% Title-Safe rectangles

		const showSafeGuides = config.getKey( 'viewport/frameGuide/safeGuides' ) !== false;
		safeGuidesGroup.style.display = showSafeGuides ? '' : 'none';

		if ( showSafeGuides ) {

			const actionW = fw * 0.9;
			const actionH = fh * 0.9;
			const actionX = Math.round( fx + ( fw - actionW ) / 2 ) + 0.5;
			const actionY = Math.round( fy + ( fh - actionH ) / 2 ) + 0.5;
			setRect( actionSafeRect, actionX, actionY, Math.round( actionW ) - 1, Math.round( actionH ) - 1 );

			const titleW = fw * 0.8;
			const titleH = fh * 0.8;
			const titleX = Math.round( fx + ( fw - titleW ) / 2 ) + 0.5;
			const titleY = Math.round( fy + ( fh - titleH ) / 2 ) + 0.5;
			setRect( titleSafeRect, titleX, titleY, Math.round( titleW ) - 1, Math.round( titleH ) - 1 );

		}

		// Center crosshair reticle

		const cx = Math.round( fx + fw / 2 ) + 0.5;
		const cy = Math.round( fy + fh / 2 ) + 0.5;
		const arm = Math.min( 10, Math.floor( Math.min( fw, fh ) * 0.08 ) );
		const gap = Math.min( 3, Math.floor( arm * 0.35 ) );

		setLine( crossTop, cx, cy - gap - arm, cx, cy - gap );
		setLine( crossBottom, cx, cy + gap, cx, cy + gap + arm );
		setLine( crossLeft, cx - gap - arm, cy, cx - gap, cy );
		setLine( crossRight, cx + gap, cy, cx + gap + arm, cy );

		// Aspect ratio badge

		if ( fw >= 140 && fh >= 80 ) {

			aspectLabel.style.display = '';
			aspectLabel.textContent = presetKey;
			aspectLabel.setAttribute( 'x', leftPx + 8 );
			aspectLabel.setAttribute( 'y', topPx + 16 );

		} else {

			aspectLabel.style.display = 'none';

		}

	}

	signals.windowResize.add( update );
	signals.viewportFrameGuideChanged.add( update );

	update();

	return container;

}

export { ViewportFrameGuides, FRAME_GUIDE_PRESETS };
