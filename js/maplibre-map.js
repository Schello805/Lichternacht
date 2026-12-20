import { state } from './state.js';
import { buildGoogleNavigationUrl } from './external-navigation.js?v=1.4.352';
import { shouldAcceptGpsPosition, shouldMoveGpsMarker } from './gps-quality.js?v=1.4.352';
import { isStationCancelled } from './station-status.js?v=1.4.352';
import { readSavedTour, saveTour, TOUR_STORAGE_KEY } from './tour-storage.js?v=1.4.352';
import { getStationNumber } from './station-number.js?v=1.4.352';
import { buildRoundTrip, hasNavigationFix, canConfirmTarget, targetDistanceLabel } from './round-trip.js?v=1.4.352';
import { planWalkingTour, fetchFootRoute } from './foot-routing.js?v=1.4.352';
import { showToast, getVisitedStationIdSet } from './utils.js?v=1.4.352';
import { saveData } from './data.js?v=1.4.352';
import * as maplibregl from '../vendor/maplibre/maplibre-gl.mjs?v=6.6.0-clean1';
import { normalizeMapStyle } from './map-style.js?v=1.4.352';

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

const MAP_STYLES = {
    light: 'https://tiles.openfreemap.org/styles/positron',
    dark: 'https://tiles.openfreemap.org/styles/dark'
};
let recentlyClosedStation = null;
let recentlyClosedTimer = null;
let savedTourOffered = false;
let programMapTarget = null;

export function clearProgramMapTarget() {
    const target = programMapTarget;
    programMapTarget = null;
    if (!target) return;
    window.clearTimeout(target.timer);
    target.element.classList.remove('map-target-highlight');
    target.element.style.zIndex = target.previousZIndex;
    if (target.temporary) target.marker.remove();
    target.popup.remove();
}

export function highlightProgramOnMap(eventId, lat, lng) {
    clearProgramMapTarget();
    const event = state.events.find(item => String(item.id) === String(eventId));
    const coordinates = getValidCoordinates(lat, lng);
    if (!state.map || !event || !coordinates) return;
    let marker = state.programMarkers.find(item => item.getElement().dataset.eventId === String(event.id));
    const temporary = !marker;
    if (!marker) {
        const element = document.createElement('button');
        element.type = 'button';
        element.className = 'program-pin';
        element.dataset.eventId = String(event.id);
        element.innerHTML = '<i class="ph ph-calendar-star" aria-hidden="true"></i>';
        element.setAttribute('aria-label', `Programmpunkt: ${event.title || 'Details öffnen'}`);
        element.addEventListener('click', () => window.openProgramEvent?.(event.id));
        marker = new maplibregl.Marker({ element, anchor: 'center' }).setLngLat([coordinates.longitude, coordinates.latitude]).addTo(state.map);
    }
    const element = marker.getElement();
    const content = document.createElement('section');
    content.className = 'amenity-navigation';
    const heading = document.createElement('h3');
    heading.textContent = event.title || 'Programmpunkt';
    const time = document.createElement('p');
    time.textContent = event.time ? `${event.time} Uhr` : '';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'mt-2 rounded-lg bg-yellow-500 px-3 py-2 font-bold text-gray-900';
    button.textContent = 'Programmdetails';
    button.addEventListener('click', () => {
        clearProgramMapTarget();
        window.openProgramEvent?.(event.id);
    });
    content.append(heading, time, button);
    const popup = new maplibregl.Popup({ className: 'amenity-navigation-popup program-target-popup', offset: 24, maxWidth: '280px' })
        .setLngLat([coordinates.longitude, coordinates.latitude]).setDOMContent(content).addTo(state.map);
    popup.getElement().querySelector('.maplibregl-popup-close-button')?.setAttribute('aria-label', 'Programmmarkierung schließen');
    const target = { marker, element, popup, temporary, previousZIndex: element.style.zIndex };
    programMapTarget = target;
    element.style.zIndex = '10000';
    element.classList.add('map-target-highlight');
    popup.on('close', () => { if (programMapTarget === target) clearProgramMapTarget(); });
    target.timer = window.setTimeout(clearProgramMapTarget, 8000);
}

function dismissSavedTour() {
    document.getElementById('saved-tour-dialog')?.remove();
    try { localStorage.removeItem(TOUR_STORAGE_KEY); } catch {}
}

function offerSavedTour() {
    if (savedTourOffered || !state.stations.length || state.overviewRouteNavigationActive) return;
    savedTourOffered = true;
    const tour = readSavedTour(localStorage, state.stations);
    if (!tour) {
        const hadSavedTour = Boolean(localStorage.getItem(TOUR_STORAGE_KEY));
        dismissSavedTour();
        if (hadSavedTour) showToast('Die gespeicherte Tour ist nicht mehr aktuell. Bitte ohne abgesagte Stationen neu planen.', 'info');
        return;
    }
    const dialog = document.createElement('dialog');
    dialog.id = 'saved-tour-dialog';
    dialog.className = 'rounded-2xl p-5 shadow-xl bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 w-[calc(100%-2rem)] max-w-sm';
    dialog.setAttribute('aria-labelledby', 'saved-tour-title');
    dialog.innerHTML = `<h2 id="saved-tour-title" class="text-xl font-bold mb-2">Tour fortsetzen?</h2>
        <p class="text-sm mb-2">Im Browser gespeichert: dein GPS-Start und Tourfortschritt.</p>
        <p class="text-sm mb-4">${tour.reached} erreicht · ${tour.skipped} übersprungen · ${tour.stationIds.length - tour.progress} offen</p>
        <div class="flex gap-3"><button data-tour-cancel class="flex-1 rounded-xl bg-gray-100 dark:bg-gray-700 px-3 py-3 font-bold">Abbrechen</button><button data-tour-resume class="flex-1 rounded-xl bg-yellow-500 text-gray-900 px-3 py-3 font-bold">Fortsetzen</button></div>`;
    dialog.querySelector('[data-tour-cancel]').onclick = dismissSavedTour;
    dialog.addEventListener('cancel', event => { event.preventDefault(); dismissSavedTour(); });
    dialog.querySelector('[data-tour-resume]').onclick = () => {
        const saved = readSavedTour(localStorage, state.stations);
        if (!saved) {
            dismissSavedTour();
            showToast('Die gespeicherte Tour ist nicht mehr verfügbar. Bitte neu planen.', 'info');
            return;
        }
        dialog.remove();
        clearRoute();
        state.overviewRouteRequestId += 1;
        state.overviewRouteMode = saved.mode;
        state.overviewRouteOrigin = saved.origin;
        state.overviewRouteGeometry = saved.geometry;
        state.overviewRouteStations = saved.stations;
        state.overviewRouteNavigationProgress = saved.progress;
        state.overviewRouteNavigationIndex = saved.progress % saved.stations.length;
        state.overviewRouteReached = saved.reached;
        state.overviewRouteSkipped = saved.skipped;
        state.overviewRouteClosing = saved.progress === saved.stations.length;
        state.overviewRouteCompleted = false;
        state.overviewRouteNavigationActive = true;
        state.overviewRouteEstimated = false;
        state.overviewRouteSummary = saved.summary;
        renderOverviewRoute(saved.geometry);
        const marker = document.createElement('div');
        marker.className = 'tour-start-marker';
        marker.textContent = 'Start';
        marker.setAttribute('aria-label', 'Dein gespeicherter GPS-Ausgangspunkt');
        state.overviewRouteStartMarker = new maplibregl.Marker({ element: marker }).setLngLat([saved.origin.lng, saved.origin.lat]).addTo(state.map);
        updateOverviewRouteButton();
        setRouteInfo(`${saved.mode === 'open' ? 'Stationentour' : 'Rundweg'} · ${saved.stations.length} Stationen`, saved.summary);
        updateOverviewRouteNavigationButton();
        fitCoordinates(saved.geometry.coordinates, 70);
        if (!hasNavigationFix(state)) locateUser(null, { userInitiated: false, forceCenter: false, requireNavigationFix: true });
    };
    document.body.appendChild(dialog);
    dialog.showModal();
}

export function highlightRecentlyClosedStation(stationId) {
    if (recentlyClosedTimer) window.clearTimeout(recentlyClosedTimer);
    state.markers.forEach(item => item.marker.getElement().classList.remove('recently-opened-station'));
    recentlyClosedStation = stationId == null ? null : { id: String(stationId), until: Date.now() + 5000 };
    if (!recentlyClosedStation) return;
    recentlyClosedTimer = window.setTimeout(() => {
        recentlyClosedStation = null;
        recentlyClosedTimer = null;
        state.markers.forEach(item => item.marker.getElement().classList.remove('recently-opened-station'));
    }, 5000);
}
const SATELLITE_STYLE = {
    version: 8,
    sources: {
        'esri-world-imagery': {
            type: 'raster',
            tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
            tileSize: 256,
            maxzoom: 18,
            attribution: 'Tiles © Esri'
        }
    },
    layers: [{ id: 'esri-world-imagery', type: 'raster', source: 'esri-world-imagery' }]
};
const FALLBACK_RASTER_STYLE = {
    version: 8,
    sources: {
        'fallback-osm': {
            type: 'raster',
            tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
            tileSize: 256,
            maxzoom: 18,
            attribution: '© OpenStreetMap-Mitwirkende'
        }
    },
    layers: [{ id: 'fallback-osm', type: 'raster', source: 'fallback-osm' }]
};
const ROUTE_SOURCE_ID = 'active-route';
const ROUTE_LAYER_ID = 'active-route-line';
const OVERVIEW_ROUTE_SOURCE_ID = 'overview-route';
const OVERVIEW_ROUTE_LAYER_ID = 'overview-route-line';
const PROXIMITY_SOURCE_ID = 'checkin-radius';
const PROXIMITY_FILL_LAYER_ID = 'checkin-radius-fill';
const PROXIMITY_LINE_LAYER_ID = 'checkin-radius-line';
const GPS_ERROR_TOAST_COOLDOWN_MS = 5 * 60 * 1000;
const GPS_AUTO_RESUME_STORAGE_KEY = 'gps_auto_resume_v1';
const GPS_AUTO_RESUME_INTENT_STORAGE_KEY = 'gps_auto_resume_intent_v1';
let lastGpsErrorToastAt = 0;
let lastGpsErrorSignature = '';
let timeoutRetryToastShown = false;
let gpsFallbackTimer = null;
let gpsResumePending = false;
let gpsRequestStartedAt = 0;
let proximityCleanupToken = 0;
let usingFallbackStyle = false;
let mapFallbackTimer = null;
let amenityNavigationPopup = null;
let amenityNavigationTarget = null;
const MAP_VIEW_STORAGE_KEY = 'map_view_mode_v1';

function isSatelliteView() {
    return localStorage.getItem(MAP_VIEW_STORAGE_KEY) === 'satellite';
}

function getMapStyle(isDark) {
    return isSatelliteView() ? SATELLITE_STYLE : (isDark ? MAP_STYLES.dark : MAP_STYLES.light);
}

function updateMapLayerButton() {
    const button = document.getElementById('map-layer-btn');
    if (!button) return;
    const satellite = isSatelliteView();
    const label = satellite ? 'Kartenansicht einschalten' : 'Satellitenansicht einschalten';
    button.setAttribute('aria-label', label);
    button.title = label;
    button.classList.toggle('bg-yellow-500', satellite);
    button.classList.toggle('text-white', satellite);
    button.classList.toggle('border-yellow-500', satellite);
    button.classList.toggle('bg-white', !satellite);
    button.classList.toggle('text-gray-700', !satellite);
}

function updateMapEditModeUi() {
    const button = document.getElementById('map-edit-mode-btn');
    const hint = document.getElementById('admin-map-edit-hint');
    const active = state.isAdmin && state.mapEditMode === true;

    if (button) {
        button.setAttribute('aria-pressed', String(active));
        button.setAttribute('title', active ? 'Verschiebemodus beenden' : 'Verschiebemodus aktivieren');
        button.innerHTML = `<i class="ph ph-${active ? 'lock-key-open' : 'arrows-out-cardinal'}"></i> ${active ? 'Fertig' : 'Verschieben'}`;
        button.classList.toggle('bg-black', !active);
        button.classList.toggle('hover:bg-gray-800', !active);
        button.classList.toggle('bg-red-700', active);
        button.classList.toggle('hover:bg-red-800', active);
    }

    if (hint) hint.textContent = active
        ? 'Verschiebemodus aktiv · Marker können bewegt werden'
        : 'Marker geschützt · Verschieben erst aktivieren';
}

export function toggleMapEditMode() {
    if (!state.isAdmin) return false;
    state.mapEditMode = !state.mapEditMode;
    updateMapEditModeUi();
    refreshMapMarkers();
    return state.mapEditMode;
}

function getValidCoordinates(lat, lng) {
    const latitude = Number(lat);
    const longitude = Number(lng);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
    if (Math.abs(latitude) < 0.0001 && Math.abs(longitude) < 0.0001) return null;
    return { latitude, longitude };
}

function stationOffersRestroom(station) {
    return !isStationCancelled(station) && Array.isArray(station?.tags)
        && station.tags.some(tag => String(tag).trim().toLowerCase() === 'wc');
}

function getStandaloneRestrooms() {
    return Array.isArray(state.config?.standaloneRestrooms)
        ? state.config.standaloneRestrooms.filter(restroom => getValidCoordinates(restroom?.lat, restroom?.lng))
        : [];
}

function getStandaloneParking() {
    return Array.isArray(state.config?.standaloneParking)
        ? state.config.standaloneParking.filter(parking => getValidCoordinates(parking?.lat, parking?.lng))
        : [];
}

function clearStandaloneRestroomMarkers() {
    (state.restroomMarkers || []).forEach(marker => marker.remove());
    state.restroomMarkers = [];
}

function clearStandaloneParkingMarkers() {
    (state.parkingMarkers || []).forEach(marker => marker.remove());
    state.parkingMarkers = [];
}

function closeInvalidAmenityNavigation() {
    const target = amenityNavigationTarget;
    if (!target) return;
    const items = target.station ? state.stations : target.kind === 'parking' ? getStandaloneParking() : getStandaloneRestrooms();
    const item = items.find(item => String(item.id) === String(target.id));
    const position = item && getValidCoordinates(item.lat, item.lng);
    if ((state.isAdmin && state.mapEditMode) || !position
        || position.latitude !== target.latitude || position.longitude !== target.longitude
        || (target.station && !stationOffersRestroom(item))) amenityNavigationPopup?.remove();
}

function bindAmenityNavigation(element, coordinates, kind, options) {
    element.setAttribute('role', 'button');
    element.setAttribute('tabindex', '0');
    element.setAttribute('aria-haspopup', 'dialog');
    element.addEventListener('click', event => {
        event.stopPropagation();
        if (state.isAdmin && state.mapEditMode) return;
        amenityNavigationPopup?.remove();
        const parking = kind === 'parking';
        const title = parking ? 'Parkplatz' : 'WC';
        const content = document.createElement('section');
        content.className = 'amenity-navigation';
        content.setAttribute('aria-label', `${title} – Navigation`);
        const heading = document.createElement('h3');
        heading.textContent = options.name ? `${title} · ${options.name}` : title;
        const description = document.createElement('p');
        description.textContent = parking ? 'Mit dem Auto · Google Maps' : 'Zu Fuß · direkt auf der Karte';
        const link = document.createElement('a');
        link.href = buildGoogleNavigationUrl(coordinates.latitude, coordinates.longitude, parking ? 'driving' : 'walking') || '#';
        link.target = parking ? '_blank' : '_self';
        link.rel = 'noopener noreferrer';
        link.textContent = parking ? 'Zum Parkplatz navigieren' : 'Zum WC navigieren';
        if (!parking) {
            link.href = '#';
            link.addEventListener('click', event => {
                event.preventDefault();
                amenityNavigationPopup?.remove();
                void routeToRestroom(coordinates.latitude, coordinates.longitude);
            });
        }
        content.append(heading, description, link);
        amenityNavigationPopup = new maplibregl.Popup({ className: 'amenity-navigation-popup', offset: 24, maxWidth: '280px' })
            .setLngLat([coordinates.longitude, coordinates.latitude])
            .setDOMContent(content)
            .addTo(state.map);
        amenityNavigationPopup.getElement().querySelector('.maplibregl-popup-close-button')?.setAttribute('aria-label', 'Hinweis schließen');
        amenityNavigationTarget = { ...options, ...coordinates, kind };
        amenityNavigationPopup.on('close', () => {
            amenityNavigationPopup = null;
            amenityNavigationTarget = null;
        });
    });
    if (element.tagName !== 'BUTTON') element.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            event.stopPropagation();
            element.click();
        }
    });
}

export function refreshStandaloneRestroomMarkers() {
    closeInvalidAmenityNavigation();
    clearStandaloneRestroomMarkers();
    if (!state.map) return;

    getStandaloneRestrooms().forEach(restroom => {
        const coordinates = getValidCoordinates(restroom.lat, restroom.lng);
        if (!coordinates) return;
        const element = document.createElement('div');
        element.className = 'standalone-restroom-marker';
        element.title = 'WC';
        element.setAttribute('role', 'img');
        element.setAttribute('aria-label', 'WC');
        element.innerHTML = '<span aria-hidden="true">WC</span><span class="sr-only">WC</span>';
        bindAmenityNavigation(element, coordinates, 'wc', { id: restroom.id });
        const isDraggable = state.isAdmin && state.mapEditMode;
        const marker = new maplibregl.Marker({ element, anchor: 'center', draggable: isDraggable })
            .setLngLat([coordinates.longitude, coordinates.latitude])
            .addTo(state.map);
        if (isDraggable) {
            marker.on('dragend', async () => {
                const position = marker.getLngLat();
                try {
                    await window.moveStandaloneRestroom?.(restroom.id, position.lat, position.lng);
                } catch (error) {
                    marker.setLngLat([coordinates.longitude, coordinates.latitude]);
                }
            });
        }
        state.restroomMarkers.push(marker);
    });
}

export function refreshStandaloneParkingMarkers() {
    closeInvalidAmenityNavigation();
    clearStandaloneParkingMarkers();
    if (!state.map) return;

    getStandaloneParking().forEach(parking => {
        const coordinates = getValidCoordinates(parking.lat, parking.lng);
        if (!coordinates) return;
        const element = document.createElement('div');
        element.className = 'standalone-parking-marker';
        element.title = 'Parkplatz';
        element.setAttribute('role', 'img');
        element.setAttribute('aria-label', 'Parkplatz');
        element.innerHTML = '<span aria-hidden="true">P</span><span class="sr-only">Parkplatz</span>';
        bindAmenityNavigation(element, coordinates, 'parking', { id: parking.id });
        const isDraggable = state.isAdmin && state.mapEditMode;
        const marker = new maplibregl.Marker({ element, anchor: 'center', draggable: isDraggable })
            .setLngLat([coordinates.longitude, coordinates.latitude])
            .addTo(state.map);
        if (isDraggable) {
            marker.on('dragend', async () => {
                const position = marker.getLngLat();
                try {
                    await window.moveStandaloneParking?.(parking.id, position.lat, position.lng);
                } catch (error) {
                    marker.setLngLat([coordinates.longitude, coordinates.latitude]);
                }
            });
        }
        state.parkingMarkers.push(marker);
    });
}

function beginStandalonePlacement(onPlace, message) {
    if (!state.map || typeof onPlace !== 'function') return false;
    state.restroomPlacementCancel?.();
    const canvas = state.map.getCanvas();
    canvas.style.cursor = 'crosshair';
    const handlePlace = event => {
        canvas.style.cursor = '';
        state.restroomPlacementCancel = null;
        onPlace({ lat: event.lngLat.lat, lng: event.lngLat.lng });
    };
    state.restroomPlacementCancel = () => {
        canvas.style.cursor = '';
        state.map?.off('click', handlePlace);
        state.restroomPlacementCancel = null;
    };
    state.map.once('click', handlePlace);
    showToast(message, 'info');
    return true;
}

export function beginStandaloneRestroomPlacement(onPlace) {
    return beginStandalonePlacement(onPlace, 'Tippe auf die Karte, um das freie WC einzuzeichnen.');
}

export function beginStandaloneParkingPlacement(onPlace) {
    return beginStandalonePlacement(onPlace, 'Tippe auf die Karte, um den Parkplatz einzuzeichnen.');
}

function getUserMarkerIcon() {
    const heading = Number.isFinite(Number(state.compassHeading)) ? Number(state.compassHeading) : 0;
    const headingClass = state.compassEnabled ? 'is-heading-active' : '';
    const headingIndicator = state.compassEnabled
        ? `<div class="user-location-heading" style="transform: rotate(${heading}deg);"></div>`
        : '';
    const element = document.createElement('div');
    element.className = 'user-loc';
    element.innerHTML = `<div class="user-location-marker ${headingClass}">${headingIndicator}<div class="user-location-dot"></div></div>`;
    return element;
}

function updateUserMarkerHeading() {
    if (!state.userMarker) return;
    try {
        const element = state.userMarker.getElement();
        const replacement = getUserMarkerIcon();
        element.innerHTML = replacement.innerHTML;
    } catch (e) { }
}

function normalizeHeading(event) {
    if (Number.isFinite(event.webkitCompassHeading)) {
        return (Number(event.webkitCompassHeading) + 360) % 360;
    }

    const alpha = Number(event.alpha);
    if (Number.isFinite(alpha)) {
        const screenAngle = Number(window.screen?.orientation?.angle ?? window.orientation ?? 0) || 0;
        return (360 - alpha + screenAngle + 360) % 360;
    }

    return null;
}

function handleDeviceOrientation(event) {
    const heading = normalizeHeading(event);
    if (heading == null) return;
    state.compassHeading = heading;
    updateUserMarkerHeading();
}

function shouldShowGpsErrorToast(err) {
    const now = Date.now();
    const signature = `${err?.code || 'unknown'}:${err?.message || ''}`;
    if (signature !== lastGpsErrorSignature || now - lastGpsErrorToastAt > GPS_ERROR_TOAST_COOLDOWN_MS) {
        lastGpsErrorSignature = signature;
        lastGpsErrorToastAt = now;
        return true;
    }
    return false;
}

function showLocationPermissionHelp() {
    let modal = document.getElementById('location-permission-help');
    if (!modal) {
        const isAppleMobile = /iPhone|iPad|iPod/i.test(navigator.userAgent || '');
        modal = document.createElement('div');
        modal.id = 'location-permission-help';
        modal.className = 'fixed inset-0 z-[10000] flex items-end sm:items-center justify-center bg-black/60 p-3';
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');
        modal.setAttribute('aria-labelledby', 'location-permission-title');
        modal.innerHTML = `
            <div class="w-full max-w-md rounded-2xl bg-white p-5 text-gray-900 shadow-2xl dark:bg-gray-800 dark:text-white">
                <h2 id="location-permission-title" class="text-lg font-bold">Standort wieder freigeben</h2>
                <p class="mt-2 text-sm text-gray-600 dark:text-gray-300">Der Browser hat den Standortzugriff für diese Website blockiert. Die App kann diese Einstellung aus Sicherheitsgründen nicht selbst ändern.</p>
                <ol class="mt-4 list-decimal space-y-2 pl-5 text-sm">
                    ${isAppleMobile
                        ? '<li>Tippe links in der Safari-Adressleiste auf das Seitensymbol.</li><li>Öffne „Website-Einstellungen“ und stelle „Standort“ auf „Erlauben“ oder „Fragen“.</li><li>Falls die Auswahl fehlt: Einstellungen → Datenschutz &amp; Sicherheit → Ortungsdienste → Safari-Websites → „Beim Verwenden der App“.</li>'
                        : '<li>Öffne im Browser das Seitenmenü beziehungsweise die Website-Einstellungen.</li><li>Wähle „Berechtigungen“ → „Standort“ → „Zulassen“.</li><li>Lade anschließend diese Seite neu.</li>'}
                </ol>
                <div class="mt-5 grid grid-cols-2 gap-2">
                    <button type="button" data-location-close class="rounded-xl bg-gray-200 px-3 py-3 text-sm font-bold text-gray-800 dark:bg-gray-700 dark:text-white">Schließen</button>
                    <button type="button" data-location-retry class="rounded-xl bg-blue-600 px-3 py-3 text-sm font-bold text-white">Erneut versuchen</button>
                </div>
            </div>`;
        document.body.appendChild(modal);
        modal.querySelector('[data-location-close]').addEventListener('click', () => modal.remove());
        modal.querySelector('[data-location-retry]').addEventListener('click', () => {
            modal.remove();
            locateUser(null, { userInitiated: true });
        });
    }
}

async function enableCompassFromUserGesture() {
    if (state.compassEnabled || state.compassPermissionTried) return;
    if (!window.DeviceOrientationEvent) return;

    try {
        if (typeof DeviceOrientationEvent.requestPermission === 'function') {
            state.compassPermissionTried = true;
            const permission = await DeviceOrientationEvent.requestPermission();
            if (permission !== 'granted') return;
        }
    } catch (e) {
        return;
    }

    state.compassPermissionTried = true;
    state.compassListener = handleDeviceOrientation;
    window.addEventListener('deviceorientationabsolute', state.compassListener, true);
    window.addEventListener('deviceorientation', state.compassListener, true);
    state.compassEnabled = true;
    updateUserMarkerHeading();
}

function getLocationButtons() {
    return ['map-locate-btn', 'list-locate-btn']
        .map(id => document.getElementById(id))
        .filter(Boolean);
}

function setGpsUiStatus(status) {
    state.gpsStatus = status;
    const statusIndicator = document.getElementById('status-indicator');
    const labels = {
        idle: 'GPS aus',
        searching: 'Standort wird gesucht',
        connected: 'GPS aktiv',
        timeout: 'Standortsuche läuft weiter',
        denied: 'GPS gesperrt',
        error: 'GPS nicht verfügbar'
    };
    const uncertain = status === 'connected' && (!Number.isFinite(state.gpsAccuracy) || state.gpsAccuracy > 20);
    const label = uncertain ? (Number.isFinite(state.gpsAccuracy) ? `GPS ±${Math.round(state.gpsAccuracy)} m` : 'GPS-Genauigkeit unbekannt') : labels[status] || labels.idle;
    if (statusIndicator) statusIndicator.innerText = label;

    ['map-gps-status', 'list-gps-status'].forEach(id => {
        const element = document.getElementById(id);
        if (!element) return;
        element.classList.toggle('hidden', status === 'connected' && !uncertain);
        element.textContent = id === 'list-gps-status' && status === 'idle'
            ? `${label} · aktivieren für Entfernung und Gehzeit`
            : label;
        element.classList.toggle('text-green-700', status === 'connected' && !uncertain);
        element.classList.toggle('dark:text-green-300', status === 'connected' && !uncertain);
        element.classList.toggle('text-orange-700', uncertain || status === 'searching' || status === 'timeout');
        element.classList.toggle('text-red-700', status === 'denied' || status === 'error');
    });

    getLocationButtons().forEach(button => {
        const searching = status === 'searching';
        const connected = status === 'connected';
        button.setAttribute('aria-busy', searching ? 'true' : 'false');
        button.setAttribute('aria-label', connected ? 'Standort erneut bestimmen' : 'Eigenen Standort bestimmen');
        button.classList.remove(
            'ring-2', 'ring-blue-500',
            'bg-white', 'dark:bg-gray-800', 'text-yellow-600', 'dark:text-yellow-500',
            'bg-blue-600', 'dark:bg-blue-600', 'bg-green-600', 'dark:bg-green-600',
            'text-white', 'border-gray-200', 'dark:border-gray-700',
            'border-blue-700', 'dark:border-blue-500', 'border-green-700', 'dark:border-green-500'
        );
        button.classList.add(
            connected ? 'bg-green-600' : 'bg-blue-600',
            connected ? 'dark:bg-green-600' : 'dark:bg-blue-600',
            'text-white',
            connected ? 'border-green-700' : 'border-blue-700',
            connected ? 'dark:border-green-500' : 'dark:border-blue-500'
        );
        button.classList.toggle('animate-pulse', searching);
        button.dataset.gpsStatus = status;
        button.title = label;
    });
}

function clearGpsWatch() {
    if (state.watchId !== null && state.watchId !== undefined) {
        try { navigator.geolocation.clearWatch(state.watchId); } catch (e) { }
    }
    state.watchId = null;
}

function getGeolocationStrategy() {
    const userAgent = navigator.userAgent || '';
    const isMobileDevice = /Android|iPhone|iPad|iPod|Mobile/i.test(userAgent)
        || (navigator.maxTouchPoints > 1 && /Macintosh/i.test(userAgent));

    return {
        isMobileDevice,
        initial: {
            enableHighAccuracy: isMobileDevice,
            timeout: isMobileDevice ? 15000 : 30000,
            maximumAge: isMobileDevice ? 0 : 300000
        },
        watch: {
            enableHighAccuracy: isMobileDevice,
            timeout: isMobileDevice ? 30000 : 60000,
            maximumAge: isMobileDevice ? 1000 : 60000
        },
        fallback: {
            enableHighAccuracy: false,
            timeout: isMobileDevice ? 30000 : 60000,
            maximumAge: isMobileDevice ? 1000 : 600000
        }
    };
}

export function initMap() {
    setGpsUiStatus('idle');
    try {
        state.map = new maplibregl.Map({
            container: 'map',
            style: null,
            center: [10.552, 49.158],
            zoom: 16,
            maxZoom: 20,
            attributionControl: false
        });
        state.map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
        keepMapAttributionCompact();
        state.map.dragRotate.disable();
        state.map.touchZoomRotate.disableRotation();
        state.map.on('style.load', restoreMapOverlays);
        state.map.on('error', () => applyFallbackMapStyle());
        state.map.setStyle(getMapStyle(document.documentElement.classList.contains('dark')), { transformStyle: (_previous, next) => normalizeMapStyle(next) });
        updateMapLayerButton();
        updateOverviewRouteButton();
        mapFallbackTimer = window.setTimeout(() => {
            if (!state.map?.areTilesLoaded?.()) applyFallbackMapStyle();
        }, 8000);
    } catch (error) {
        console.error('Kartenstart fehlgeschlagen', error);
        try { state.map?.remove(); } catch {}
        state.map = null;
        const container = document.getElementById('map');
        if (container) {
            container.innerHTML = '<div role="status" class="p-6 bg-white dark:bg-gray-900 dark:text-white">Die Karte konnte nicht gestartet werden. Stationen und Programm sind weiterhin verfügbar.<button type="button" class="block mt-4 rounded bg-blue-600 p-3 text-white">Stationsliste öffnen</button></div>';
            container.querySelector('button').onclick = () => window.switchTab('list');
        }
    }
}

function keepMapAttributionCompact() {
    const attribution = document.querySelector('#map .maplibregl-ctrl-attrib');
    if (!(attribution instanceof HTMLDetailsElement)) return;
    let interacted = false;
    const collapse = () => {
        attribution.open = false;
        attribution.classList.remove('maplibregl-compact-show');
    };
    collapse();
    state.map.once('load', () => { if (!interacted) collapse(); });
    attribution.querySelector('summary')?.addEventListener('click', event => {
        event.preventDefault();
        event.stopImmediatePropagation();
        interacted = true;
        attribution.open = !attribution.open;
        attribution.classList.toggle('maplibregl-compact-show', attribution.open);
    }, true);
    attribution.addEventListener('toggle', () => {
        if (attribution.open && !interacted) {
            collapse();
            return;
        }
        if (!attribution.open) {
            attribution.classList.remove('maplibregl-compact-show');
            return;
        }
        window.setTimeout(collapse, 2500);
    });
}

function applyFallbackMapStyle() {
    if (!state.map || usingFallbackStyle) return;
    usingFallbackStyle = true;
    localStorage.setItem(MAP_VIEW_STORAGE_KEY, 'map');
    if (mapFallbackTimer) window.clearTimeout(mapFallbackTimer);
    mapFallbackTimer = null;
    state.map.setStyle(FALLBACK_RASTER_STYLE);
    updateMapLayerButton();
    showToast('Die Karte wurde im Basismodus geladen.', 'info');
}

function clearClusterMarkers() {
    (state.clusterMarkers || []).forEach(marker => marker.remove());
    state.clusterMarkers = [];
}

export function updateMapTiles(isDark) {
    if (!state.map) return;
    console.log('Update Map Tiles:', isSatelliteView() ? 'SATELLITE' : (isDark ? 'DARK' : 'LIGHT'));
    if (usingFallbackStyle) {
        state.map.setStyle(FALLBACK_RASTER_STYLE);
        return;
    }
    state.map.setStyle(getMapStyle(isDark), { transformStyle: (_previous, next) => normalizeMapStyle(next) });
    updateMapLayerButton();
}

export function toggleSatelliteView() {
    const satellite = !isSatelliteView();
    localStorage.setItem(MAP_VIEW_STORAGE_KEY, satellite ? 'satellite' : 'map');
    usingFallbackStyle = false;
    if (mapFallbackTimer) window.clearTimeout(mapFallbackTimer);
    mapFallbackTimer = null;
    updateMapTiles(document.documentElement.classList.contains('dark'));
}

function restoreMapOverlays() {
    if (state.routeGeometry) renderRoute(state.routeGeometry);
    if (state.overviewRouteGeometry) renderOverviewRoute(state.overviewRouteGeometry);
    if (state.overviewApproach?.route) renderOverviewApproach(state.overviewApproach.route.geometry);
    if (state.proximityCircle) renderProximityCircle(state.proximityCircle);
}

export function refreshMapMarkers() {
    if (!state.map) return;
    if ((state.overviewRouteStations || []).some(station => isStationCancelled(state.stations.find(item => String(item.id) === String(station.id))))) {
        clearRoute();
        showToast('Eine Station wurde abgesagt. Bitte die Tour ohne diese Station neu starten.', 'info');
    }
    clearProgramMapTarget();
    offerSavedTour();
    updateMapEditModeUi();
    clearClusterMarkers();
    state.markers.forEach(m => m.marker.remove());
    state.markers = [];
    (state.programMarkers || []).forEach(marker => marker.remove());
    state.programMarkers = [];

    const visitedStations = getVisitedStationIdSet();

    const lastChecked = localStorage.getItem('last_checked_station');

    state.stations.forEach(s => {
        const coordinates = getValidCoordinates(s.lat, s.lng);
        if (!coordinates) return;
        const isActive = state.activeStationId != null && String(state.activeStationId) === String(s.id);
        const isVisited = visitedStations.has(String(s.id));
        const isLastChecked = lastChecked != null && lastChecked.toString() === s.id.toString();
        const color = isStationCancelled(s) ? '#d1d5db' : (isActive || isLastChecked) ? '#1d4ed8' : '#f59e0b';
        const textColor = isStationCancelled(s) ? '#475569' : '#fff';
        const idStr = escapeHtml(getStationNumber(s));
        const fontSize = idStr.length > 3 ? '10px' : '14px';
        const extraClasses = `${isVisited ? 'visited-pin' : ''} ${isLastChecked ? 'checked-pin' : ''} ${isStationCancelled(s) ? 'cancelled-pin line-through' : ''}`.trim();
        const hasRestroom = !isStationCancelled(s) && stationOffersRestroom(s);
        const hasProgram = state.events.some(event => String(event.stationId || '') === String(s.id));
        
        const icon = document.createElement('div');
        icon.className = 'custom-pin';
        if (isStationCancelled(s)) icon.setAttribute('aria-label', `Station ${getStationNumber(s)} · Heute abgesagt`);
        if (recentlyClosedStation?.id === String(s.id) && Date.now() < recentlyClosedStation.until) {
            icon.classList.add('recently-opened-station');
        }
        icon.innerHTML = `<div class="station-pin-wrap"><div class="station-pin ${extraClasses}" style="background-color: ${color}; color: ${textColor}; width: 32px; height: 32px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-weight: 800; border: 2px solid white; box-shadow: 0 2px 4px rgba(0,0,0,0.3); font-family: sans-serif; font-size: ${fontSize}; overflow: hidden;">${idStr}</div>${hasRestroom ? '<button type="button" class="station-wc-badge" title="WC vorhanden" aria-label="Zum WC navigieren">WC<span class="sr-only"> vorhanden</span></button>' : ''}</div>`;
        if (hasRestroom) bindAmenityNavigation(icon.querySelector('.station-wc-badge'), coordinates, 'wc', { id: s.id, station: true, name: s.name });
        
        if (hasProgram) {
            const badge = document.createElement('span');
            badge.className = 'station-event-badge';
            badge.innerHTML = '<i class="ph ph-calendar-star" aria-hidden="true"></i>';
            badge.setAttribute('aria-label', 'Station mit Programm');
            badge.title = 'Station mit Programm';
            icon.appendChild(badge);
        }

        // Admin: Draggable Markers
        const isDraggable = state.isAdmin && state.mapEditMode;
        const marker = new maplibregl.Marker({ element: icon, draggable: isDraggable, anchor: 'center' })
            .setLngLat([coordinates.longitude, coordinates.latitude])
            .addTo(state.map);
        
        icon.addEventListener('click', () => {
            // Prevent click when dragging
            if (marker._isDragging) return;
            if (window.openModal) window.openModal(s);
        });

        if (isDraggable) {
            marker.on('dragstart', () => { marker._isDragging = true; });
            marker.on('dragend', async () => {
                setTimeout(() => { marker._isDragging = false; }, 100); // Debounce click
                const newPos = marker.getLngLat();
                const previousLat = s.lat;
                const previousLng = s.lng;
                s.lat = newPos.lat;
                s.lng = newPos.lng;

                if (state.activeStationId === s.id) {
                    const latInput = document.getElementById('edit-lat');
                    const lngInput = document.getElementById('edit-lng');
                    if (latInput && lngInput) {
                        latInput.value = newPos.lat;
                        lngInput.value = newPos.lng;
                    }
                }

                try {
                    await saveData('station', s);
                    showToast(`Station gespeichert: ${newPos.lat.toFixed(5)}, ${newPos.lng.toFixed(5)}`, 'success');
                } catch (error) {
                    s.lat = previousLat;
                    s.lng = previousLng;
                    marker.setLngLat([previousLng, previousLat]);
                    console.error('Station position could not be saved', error);
                    showToast('Neue Position konnte nicht gespeichert werden.', 'error');
                }
            });
        }

        state.markers.push({ id: s.id, marker: marker, hasRestroom });
    });

    state.events
        .filter(event => !String(event.stationId || '').trim())
        .forEach(event => {
            const coordinates = getValidCoordinates(event.lat, event.lng);
            if (!coordinates) return;

            const icon = document.createElement('button');
            icon.type = 'button';
            icon.className = 'program-pin';
            icon.dataset.eventId = String(event.id);
            icon.style.zIndex = '30';
        icon.innerHTML = '<i class="ph ph-calendar-star" aria-hidden="true"></i>';
        icon.title = `Eigenständiges Event: ${event.title || 'Details öffnen'}`;
            icon.setAttribute('aria-label', icon.title);
            icon.addEventListener('click', () => {
                if (!marker._isDragging) window.openProgramEvent?.(event.id);
            });

            const isDraggable = state.isAdmin && state.mapEditMode;
            const marker = new maplibregl.Marker({ element: icon, anchor: 'center', draggable: isDraggable })
                .setLngLat([coordinates.longitude, coordinates.latitude])
                .addTo(state.map);
            if (isDraggable) {
                marker.on('dragstart', () => { marker._isDragging = true; });
                marker.on('dragend', async () => {
                    window.setTimeout(() => { marker._isDragging = false; }, 100);
                    const position = marker.getLngLat();
                    const previousLat = event.lat;
                    const previousLng = event.lng;
                    event.lat = position.lat;
                    event.lng = position.lng;
                    try {
                        await saveData('event', event);
                        showToast(`Programmpunkt verschoben: ${position.lat.toFixed(5)}, ${position.lng.toFixed(5)}`, 'success');
                    } catch (error) {
                        event.lat = previousLat;
                        event.lng = previousLng;
                        marker.setLngLat([previousLng, previousLat]);
                        console.error('Program position could not be saved', error);
                        showToast('Neue Position konnte nicht gespeichert werden.', 'error');
                    }
                });
            }
            state.programMarkers.push(marker);
        });
    refreshStandaloneRestroomMarkers();
    refreshStandaloneParkingMarkers();
}

export function pauseLocationTracking() {
    state.gpsRequestToken += 1;
    clearGpsWatch();
    if (gpsFallbackTimer) clearTimeout(gpsFallbackTimer);
    gpsFallbackTimer = null;
    gpsRequestStartedAt = 0;
    if (state.gpsStatus !== 'idle') setGpsUiStatus('idle');
}

export async function resumeGrantedLocation() {
    if (!navigator.geolocation || navigator.webdriver || document.visibilityState === 'hidden' || gpsResumePending) return false;
    const wasActivated = localStorage.getItem(GPS_AUTO_RESUME_STORAGE_KEY) === 'true' ||
        localStorage.getItem(GPS_AUTO_RESUME_INTENT_STORAGE_KEY) === 'true';
    if (!wasActivated) return false;

    const now = Date.now();
    const fresh = state.userLocation && Number.isFinite(state.gpsLastFixAt) && now >= state.gpsLastFixAt && now - state.gpsLastFixAt <= 15000;
    if (fresh && state.watchId != null && state.gpsStatus === 'connected') return false;
    if (state.gpsStatus === 'searching' && now >= gpsRequestStartedAt && now - gpsRequestStartedAt < 15000) return false;
    const requestToken = state.gpsRequestToken;
    gpsResumePending = true;
    try {
        let permission = null;
        try {
            permission = navigator.permissions?.query
                ? await navigator.permissions.query({ name: 'geolocation' })
                : null;
        } catch (error) { }
        if (document.visibilityState === 'hidden' || requestToken !== state.gpsRequestToken) return false;
        if (permission?.state === 'denied') {
            setGpsUiStatus('denied');
            return false;
        }
        await locateUser(() => {}, { userInitiated: false, forceCenter: false });
        return true;
    } finally {
        gpsResumePending = false;
        if (requestToken !== state.gpsRequestToken && state.gpsStatus === 'idle' && document.visibilityState !== 'hidden') {
            window.setTimeout(() => resumeGrantedLocation(), 0);
        }
    }
}

export async function locateUser(cb, options = {}) {
    const knownPosition = getValidCoordinates(state.userLocation?.lat, state.userLocation?.lng);
    const recentPosition = Number.isFinite(state.gpsLastFixAt) && Date.now() >= state.gpsLastFixAt && Date.now() - state.gpsLastFixAt <= 60000;
    if (!cb && options.forceCenter !== false && knownPosition && recentPosition && state.watchId != null && state.gpsStatus !== 'denied') {
        state.map?.flyTo({ center: [knownPosition.longitude, knownPosition.latitude], zoom: Math.max(state.map.getZoom(), 18) });
        state.hasLocatedUser = true;
        return;
    }
    if (!navigator.geolocation) {
        showToast('GPS nicht verfügbar (Browser)', 'error');
        setGpsUiStatus('error');
        options.onError?.({ code: 2 });
        return;
    }

    const startedFromUserGesture = options.userInitiated === true ||
        (options.userInitiated !== false && navigator.userActivation?.isActive === true);
    const requestToken = ++state.gpsRequestToken;
    gpsRequestStartedAt = Date.now();
    const geolocationStrategy = getGeolocationStrategy();

    if (startedFromUserGesture) {
        localStorage.setItem(GPS_AUTO_RESUME_INTENT_STORAGE_KEY, 'true');
        const gpsAlreadyAllowed = Boolean(knownPosition) || localStorage.getItem(GPS_AUTO_RESUME_STORAGE_KEY) === 'true';
        if (options.requestCompass === true && !gpsAlreadyAllowed) {
            await enableCompassFromUserGesture();
        }
        if (requestToken !== state.gpsRequestToken) return;
    }

    const forceCenter = options.forceCenter === true || (!cb && options.forceCenter !== false);
    const context = { requestToken, forceCenter, centerApplied: false, cb, cbCalled: false, hasFix: false, watchStarted: false, denied: false };

    clearGpsWatch();
    if (gpsFallbackTimer) clearTimeout(gpsFallbackTimer);
    gpsFallbackTimer = null;
    timeoutRetryToastShown = false;
    setGpsUiStatus('searching');

    const applyPosition = (pos) => {
        if (context.requestToken !== state.gpsRequestToken || !shouldAcceptGpsPosition(pos, state)) return;
        context.hasFix = true;
        context.denied = false;
        lastGpsErrorSignature = '';
        lastGpsErrorToastAt = 0;
        timeoutRetryToastShown = false;

        const userLat = Number(pos.coords.latitude);
        const userLng = Number(pos.coords.longitude);
        const fixTimestamp = Number.isFinite(Number(pos.timestamp)) ? Number(pos.timestamp) : Date.now();
        const isFreshFix = Date.now() - fixTimestamp <= 60000;
        const hadUserLocation = Boolean(state.userLocation);
        state.userLocation = { lat: userLat, lng: userLng };
        state.gpsAccuracy = Number.isFinite(Number(pos.coords.accuracy)) ? Number(pos.coords.accuracy) : null;
        state.gpsLastFixAt = fixTimestamp;
        setGpsUiStatus('connected');
        localStorage.setItem(GPS_AUTO_RESUME_STORAGE_KEY, 'true');
        localStorage.setItem(GPS_AUTO_RESUME_INTENT_STORAGE_KEY, 'true');
        advanceOverviewNavigationIfReached(userLat, userLng);

        if (context.cb && !context.cbCalled && isFreshFix && (!options.requireNavigationFix || hasNavigationFix(state))) {
            context.cbCalled = true;
            try { context.cb(); } catch (e) { }
        }

        if (state.userMarker) {
            const displayed = state.userMarker.getLngLat();
            if (shouldMoveGpsMarker({ lat: displayed.lat, lng: displayed.lng }, state.userLocation)) {
                state.userMarker.setLngLat([userLng, userLat]);
            }
            updateUserMarkerHeading();
        } else if (state.map) {
            state.userMarker = new maplibregl.Marker({ element: getUserMarkerIcon(), anchor: 'center' })
                .setLngLat([userLng, userLat])
                .addTo(state.map);
            state.userMarker.getElement().style.zIndex = '10000';
            state.userMarker.getElement().style.pointerEvents = 'none';
        }

        if (state.map && !context.centerApplied && (!state.hasLocatedUser || context.forceCenter)) {
            context.centerApplied = true;
            state.map.flyTo({ center: [userLng, userLat], zoom: Math.max(state.map.getZoom(), 18) });
            state.hasLocatedUser = true;
        }

        if (window.checkProximity) window.checkProximity(userLat, userLng);
        if (!hadUserLocation && window.refreshStationList) window.refreshStationList();
        else if (window.updateStationDistances) window.updateStationDistances();
        if (window.renderTimeline) window.renderTimeline();
    };

    const handleFinalError = (err) => {
        if (context.requestToken !== state.gpsRequestToken) return;
        const denied = err?.code === 1;
        if (denied) {
            localStorage.removeItem(GPS_AUTO_RESUME_STORAGE_KEY);
            localStorage.removeItem(GPS_AUTO_RESUME_INTENT_STORAGE_KEY);
        }
        setGpsUiStatus(denied ? 'denied' : 'error');
        options.onError?.(err);
        if (shouldShowGpsErrorToast(err)) {
            const message = denied
                ? 'Standortzugriff ist blockiert. Öffne die angezeigte Anleitung, um ihn wieder freizugeben.'
                : `Standort konnte nicht ermittelt werden: ${err?.message || 'Unbekannter Fehler'}`;
            console.warn('GPS Error', err);
            showToast(message, 'error');
        }
        if (denied && startedFromUserGesture && !options.onError) showLocationPermissionHelp();
    };

    const startRelaxedFallback = () => {
        if (context.denied || context.requestToken !== state.gpsRequestToken || gpsFallbackTimer) return;
        gpsFallbackTimer = setTimeout(() => {
            gpsFallbackTimer = null;
            navigator.geolocation.getCurrentPosition(
                applyPosition,
                (err) => {
                    if (!context.hasFix && err?.code === 1) handleFinalError(err);
                },
                geolocationStrategy.fallback
            );
        }, 600);
    };

    const handleWatchError = (err) => {
        if (context.requestToken !== state.gpsRequestToken) return;
        if (err?.code === 1) {
            context.denied = true;
            clearGpsWatch();
            handleFinalError(err);
            return;
        }

        setGpsUiStatus(context.hasFix ? 'connected' : 'timeout');
        const shouldNotify = shouldShowGpsErrorToast(err);
        if (shouldNotify) console.warn('GPS Watch Error', err);
        if (!context.hasFix && shouldNotify && !timeoutRetryToastShown) {
            timeoutRetryToastShown = true;
            showToast(geolocationStrategy.isMobileDevice
                ? 'Standortsignal ist noch ungenau – die Suche läuft weiter.'
                : 'Der Desktop-Standortdienst antwortet noch nicht – die WLAN-Ortung läuft weiter.', 'info');
        }
        startRelaxedFallback();
    };

    const startWatch = () => {
        if (context.watchStarted || context.denied || context.requestToken !== state.gpsRequestToken) return;
        context.watchStarted = true;
        state.watchId = navigator.geolocation.watchPosition(
            applyPosition,
            handleWatchError,
            geolocationStrategy.watch
        );
    };

    navigator.geolocation.getCurrentPosition(
        (pos) => {
            applyPosition(pos);
            startWatch();
        },
        (err) => {
            if (context.requestToken !== state.gpsRequestToken) return;
            if (err?.code === 1) {
                context.denied = true;
                clearGpsWatch();
                handleFinalError(err);
                return;
            }
            startWatch();
            startRelaxedFallback();
        },
        geolocationStrategy.initial
    );

    // Do not wait for the initial one-shot lookup before starting continuous tracking.
    setTimeout(startWatch, 1200);
}

function clearSingleRoute() {
    state.routeRequestId = (state.routeRequestId || 0) + 1;
    state.routeController?.abort();
    state.routeController = null;
    state.routeTarget = null;
    state.routeGeometry = null;
    if (!state.map) return;
    try {
        if (state.map.getLayer(ROUTE_LAYER_ID)) state.map.removeLayer(ROUTE_LAYER_ID);
        if (state.map.getSource(ROUTE_SOURCE_ID)) state.map.removeSource(ROUTE_SOURCE_ID);
    } catch (error) {
        console.warn('Route could not be cleared', error);
    }
}

function setSingleRouteInfo(title, detail) {
    setRouteInfo(title, detail);
    const close = document.getElementById('route-close-btn');
    const label = state.overviewRoutePaused ? 'Umweg schließen und Tour fortsetzen' : 'Route schließen';
    close?.setAttribute('aria-label', label);
    close?.setAttribute('title', label);
    if (!state.overviewRoutePaused) return;
    const button = document.getElementById('overview-route-navigation-btn');
    if (button) {
        button.textContent = 'Tour fortsetzen';
        button.setAttribute('aria-label', 'Tour fortsetzen');
        button.disabled = false;
        button.classList.remove('hidden');
    }
}

async function routeToRestroom(lat, lng) {
    return startWalkingRoute(lat, lng, 'Fußweg zum WC');
}

async function startWalkingRoute(destLat, destLng, title) {
    const destination = getValidCoordinates(destLat, destLng);
    if (!destination) {
        showToast('Für diese Station ist keine gültige Kartenposition hinterlegt.', 'error');
        return;
    }
    clearSingleRoute();
    state.overviewRouteRequestId += 1;
    if (state.overviewRouteCalculating) {
        state.overviewRouteController?.abort();
        state.overviewRouteCalculating = false;
    }
    if (state.overviewRouteGeometry && state.overviewRouteNavigationActive) {
        state.overviewRoutePaused = true;
        clearOverviewApproach();
        if (state.overviewRouteUiTimer) window.clearTimeout(state.overviewRouteUiTimer);
        saveTour(localStorage, state);
    }
    state.routeTarget = { ...destination, title };
    const requestId = state.routeRequestId;
    const calculate = async () => {
        if (requestId !== state.routeRequestId || !hasNavigationFix(state)) return;
        const controller = new AbortController();
        state.routeController = controller;
        setSingleRouteInfo(title, 'Weg wird berechnet…');
        try {
            const route = await fetchFootRoute([[state.userLocation.lng, state.userLocation.lat], [destination.longitude, destination.latitude]], controller.signal);
            if (controller.signal.aborted || requestId !== state.routeRequestId) return;
            state.routeGeometry = route.geometry;
            renderRoute(route.geometry);
            setSingleRouteInfo(title, `${formatRouteDistance(route.distance)} · ${formatRouteDuration(route.duration)}`);
            fitCoordinates(route.geometry.coordinates, 70);
        } catch {
            if (controller.signal.aborted || requestId !== state.routeRequestId) return;
            setSingleRouteInfo('Kein Fußweg verfügbar', 'Bitte erneut versuchen.');
        }
    };
    if (!hasNavigationFix(state)) {
        setSingleRouteInfo(title, 'GPS wird aktualisiert…');
        locateUser(calculate, { userInitiated: false, forceCenter: false, requireNavigationFix: true });
        return;
    }
    await calculate();
}

export async function calculateRoute(destLat, destLng) {
    return startWalkingRoute(destLat, destLng, 'Fußweg zur Station');
}

export function clearRoute() {
    const resumeTour = state.overviewRoutePaused && state.overviewRouteGeometry;
    clearSingleRoute();
    if (resumeTour) {
        state.overviewRoutePaused = false;
        setRouteInfo(`${state.overviewRouteMode === 'open' ? 'Stationentour' : 'Rundweg'} · ${state.overviewRouteStations.length} Stationen`, state.overviewRouteSummary);
        updateOverviewRouteNavigationButton();
        return;
    }
    clearOverviewRoute();
    hideRouteInfoIfUnused();
}

function setRouteInfo(title, detail) {
    const routeInfo = document.getElementById('route-info');
    const mapView = document.getElementById('view-map');
    const titleElement = document.getElementById('route-info-title');
    const detailElement = document.getElementById('route-info-detail');
    if (titleElement) titleElement.textContent = title;
    if (detailElement) {
        detailElement.textContent = detail;
        detailElement._routeContent = null;
    }
    document.getElementById('overview-route-navigation-btn')?.classList.add('hidden');
    document.getElementById('overview-route-skip-btn')?.classList.add('hidden');
    mapView?.classList.add('route-info-visible');
    routeInfo?.classList.remove('hidden');
}

function hideRouteInfoIfUnused() {
    if (state.routeGeometry || state.overviewRouteGeometry) return;
    hideRouteInfo();
}

function hideRouteInfo() {
    document.getElementById('route-info')?.classList.add('hidden');
    document.getElementById('view-map')?.classList.remove('route-info-visible');
}

function updateOverviewRouteButton() {
    const button = document.getElementById('map-overview-route-btn');
    if (!button) return;
    const active = Boolean(state.overviewRouteGeometry);
    const label = active ? 'Rundweg anpassen' : 'Rundweg planen';
    button.setAttribute('aria-label', label);
    button.title = label;
    button.classList.remove('bg-yellow-500', 'text-white', 'border-yellow-500', 'bg-white', 'text-yellow-600');
    button.classList.add(active ? 'bg-yellow-500' : 'bg-white', active ? 'text-white' : 'text-yellow-600');
    if (active) button.classList.add('border-yellow-500');
}

function getDistanceMeters(start, end) {
    const radians = Math.PI / 180;
    const latitudeDelta = (end[1] - start[1]) * radians;
    const longitudeDelta = (end[0] - start[0]) * radians;
    const latitudeStart = start[1] * radians;
    const latitudeEnd = end[1] * radians;
    const value = Math.sin(latitudeDelta / 2) ** 2
        + Math.cos(latitudeStart) * Math.cos(latitudeEnd) * Math.sin(longitudeDelta / 2) ** 2;
    return 6371000 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

function buildOverviewRoundTrip(stationIds = null) {
    const origin = hasNavigationFix(state) ? [state.userLocation.lng, state.userLocation.lat] : null;
    return buildRoundTrip(state.stations, stationIds, 20000, state.overviewRouteMode, origin);
}

function formatRouteDistance(distanceMeters) {
    return distanceMeters >= 1000 ? `${(distanceMeters / 1000).toFixed(1)} km` : `${Math.round(distanceMeters)} m`;
}

function formatRouteDuration(durationSeconds) {
    const minutes = Math.max(1, Math.round(durationSeconds / 60));
    if (minutes < 60) return `ca. ${minutes} Min.`;
    return `ca. ${Math.floor(minutes / 60)} Std. ${minutes % 60} Min.`;
}

function clearOverviewRoute() {
    clearSingleRoute();
    state.overviewRoutePaused = false;
    dismissSavedTour();
    state.overviewRouteStartMarker?.remove();
    state.overviewRouteStartMarker = null;
    state.overviewRouteController?.abort();
    clearOverviewApproach();
    if (state.overviewRouteUiTimer) window.clearTimeout(state.overviewRouteUiTimer);
    state.overviewRouteRequestId += 1;
    state.overviewRouteCalculating = false;
    state.overviewRouteEstimated = false;
    state.overviewRouteWalkingOptimized = false;
    state.overviewRouteOrigin = null;
    state.overviewRouteReached = 0;
    state.overviewRouteSkipped = 0;
    state.overviewRouteClosing = false;
    state.overviewRouteCompleted = false;
    state.overviewRouteGeometry = null;
    state.overviewRouteStations = [];
    state.overviewRouteNavigationIndex = 0;
    state.overviewRouteNavigationActive = false;
    state.overviewRouteNavigationProgress = 0;
    state.overviewRouteSummary = '';
    (state.overviewRouteMarkers || []).forEach(marker => marker.remove());
    state.overviewRouteMarkers = [];
    if (state.map) {
        try {
            if (state.map.getLayer(OVERVIEW_ROUTE_LAYER_ID)) state.map.removeLayer(OVERVIEW_ROUTE_LAYER_ID);
            if (state.map.getSource(OVERVIEW_ROUTE_SOURCE_ID)) state.map.removeSource(OVERVIEW_ROUTE_SOURCE_ID);
        } catch (error) {
            console.warn('Overview route could not be cleared', error);
        }
    }
    updateOverviewRouteButton();
    hideRouteInfoIfUnused();
}

function renderOverviewRoute(geometry) {
    setGeoJsonLayer(OVERVIEW_ROUTE_SOURCE_ID, [{
        id: OVERVIEW_ROUTE_LAYER_ID,
        type: 'line',
        source: OVERVIEW_ROUTE_SOURCE_ID,
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#f59e0b', 'line-opacity': 0.9, 'line-width': 5 }
    }], { type: 'Feature', properties: {}, geometry });
}

function renderOverviewApproach(geometry) {
    setGeoJsonLayer('overview-approach', [{ id: 'overview-approach-line', type: 'line', source: 'overview-approach',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#2563eb', 'line-width': 6, 'line-opacity': 0.9 }
    }], { type: 'Feature', properties: {}, geometry });
}

function clearOverviewApproach() {
    state.overviewApproachController?.abort();
    state.overviewApproach = null;
    if (state.map?.getLayer('overview-approach-line')) state.map.removeLayer('overview-approach-line');
    if (state.map?.getSource('overview-approach')) state.map.removeSource('overview-approach');
}

async function refreshOverviewApproach() {
    if (!state.overviewRouteNavigationActive || state.overviewRoutePaused) {
        if (state.overviewApproach) clearOverviewApproach();
        return;
    }
    const target = state.overviewRouteClosing ? state.overviewRouteOrigin : state.overviewRouteStations[state.overviewRouteNavigationIndex];
    if (!target) return;
    const destination = [Number(target.lng), Number(target.lat)];
    const key = `${state.overviewRouteRequestId}:${state.overviewRouteNavigationProgress}:${destination.join(',')}:${state.overviewRouteClosing}`;
    if (state.overviewApproach && state.overviewApproach.key !== key) clearOverviewApproach();
    if (!hasNavigationFix(state)) return;
    const position = [state.userLocation.lng, state.userLocation.lat];
    const previous = state.overviewApproach;
    if (previous?.key === key && (previous.pending || Date.now() - previous.at < (previous.failed ? 60000 : 20000) || (previous.route && getDistanceMeters(position, previous.position) < 10))) return;
    clearOverviewApproach();
    const controller = new AbortController();
    state.overviewApproachController = controller;
    const approach = { key, position, at: Date.now(), pending: true };
    state.overviewApproach = approach;
    try {
        const route = await fetchFootRoute([position, destination], controller.signal);
        if (controller.signal.aborted || state.overviewApproach !== approach) return;
        approach.route = route;
        renderOverviewApproach(route.geometry);
        if (!previous || previous.key !== key) fitCoordinates(route.geometry.coordinates, 70);
    } catch (error) {
        if (controller.signal.aborted || state.overviewApproach !== approach) return;
        approach.failed = true;
    } finally {
        if (state.overviewApproach === approach) approach.pending = false;
    }
}

function updateOverviewRouteNavigationButton() {
    saveTour(localStorage, state);
    if (state.overviewRoutePaused) return;
    document.getElementById('route-close-btn')?.setAttribute('aria-label', 'Tour beenden');
    document.getElementById('route-close-btn')?.setAttribute('title', 'Tour beenden');
    const button = document.getElementById('overview-route-navigation-btn');
    const skipButton = document.getElementById('overview-route-skip-btn');
    const detailElement = document.getElementById('route-info-detail');
    const stations = state.overviewRouteStations || [];
    if (!button || !state.overviewRouteGeometry || !stations.length) return;
    const index = state.overviewRouteNavigationIndex % stations.length;
    const station = state.overviewRouteClosing ? state.overviewRouteOrigin : stations[index];
    const targetLabel = state.overviewRouteClosing ? 'Zurück zu deinem GPS-Ausgangspunkt' : `Nächste: #${getStationNumber(station)} ${station.name || ''}`;
    const result = `${state.overviewRouteReached} erreicht${state.overviewRouteSkipped ? ` · ${state.overviewRouteSkipped} übersprungen` : ''}`;
    const active = state.overviewRouteNavigationActive;
    void refreshOverviewApproach();
    const canConfirm = active && canConfirmTarget(state, station);
    const approach = state.overviewApproach;
    const currentApproach = hasNavigationFix(state) && approach?.route && getDistanceMeters([state.userLocation.lng, state.userLocation.lat], approach.position) < 10;
    const distanceLabel = active ? (currentApproach
        ? `Fußweg zum Ziel: ${formatRouteDistance(approach.route.distance)} · ${formatRouteDuration(approach.route.duration)}`
        : !hasNavigationFix(state) ? 'GPS wird aktualisiert'
            : `${targetDistanceLabel(state, station).replace('Zum Ziel: ', '')}${approach?.pending ? ' · Wegsuche…' : approach?.failed ? ' · Fußweg nicht verfügbar' : ''}`) : '';
    if (detailElement) {
        const target = state.overviewRouteCompleted ? 'Tour beendet' : targetLabel;
        const progress = state.overviewRouteCompleted ? result
            : `${state.overviewRouteReached}/${stations.length} erreicht${state.overviewRouteSkipped ? ` · ${state.overviewRouteSkipped} übersprungen` : ''}`;
        const hint = `${state.overviewRouteMode === 'open' ? 'Inklusive Anweg; Ende an der letzten Station.' : 'Inklusive An- und Rückweg zu deinem GPS-Start.'} Gehzeit ohne Aufenthalte. Ankunft bestätigen: frisches GPS und höchstens 20 m Abstand.`;
        const html = `<div class="route-summary-line"><span aria-hidden="true">↔</span> ${escapeHtml(state.overviewRouteSummary)}</div>
            <div class="route-target-line"><span aria-hidden="true">${state.overviewRouteCompleted ? '✓' : '→'}</span> ${escapeHtml(target)}</div>
            ${distanceLabel ? `<div class="route-status-line" title="${escapeHtml(targetDistanceLabel(state, station))}"><span aria-hidden="true">⌖</span> ${escapeHtml(distanceLabel)}</div>` : ''}
            <div class="route-progress-line"><span aria-hidden="true">✓</span> ${escapeHtml(progress)}</div>
            <details class="route-info-hints"><summary>Hinweise</summary><p>${escapeHtml(hint)}</p></details>`;
        if (detailElement._routeContent !== html) {
            const expanded = detailElement.querySelector?.('details')?.open;
            detailElement.innerHTML = html;
            if (expanded) detailElement.querySelector('details').open = true;
            detailElement._routeContent = html;
        }
    }
    button.innerHTML = state.overviewRouteNavigationActive
        ? (canConfirm ? (state.overviewRouteClosing ? '✓ Am Start' : '✓ Weiter') : (hasNavigationFix(state) ? 'Unterwegs' : 'GPS abwarten'))
        : `<i class="ph ph-navigation-arrow"></i> ${state.overviewRouteMode === 'open' ? 'Tour' : 'Rundweg'} starten`;
    button.setAttribute?.('aria-label', canConfirm ? (state.overviewRouteClosing ? 'Ankunft am GPS-Ausgangspunkt bestätigen' : 'Ankunft bestätigen und zur nächsten Station wechseln') : button.textContent);
    button.disabled = state.overviewRouteEstimated || state.overviewRouteCompleted || (active && !canConfirm);
    button.classList.toggle('opacity-75', state.overviewRouteNavigationActive);
    button.classList.toggle('hidden', Boolean(state.overviewRouteCompleted));
    skipButton?.classList.toggle('hidden', !state.overviewRouteNavigationActive || state.overviewRouteClosing);
    if (state.overviewRouteUiTimer) window.clearTimeout(state.overviewRouteUiTimer);
    if (active) state.overviewRouteUiTimer = window.setTimeout(updateOverviewRouteNavigationButton, 1000);
}

export function startOverviewNavigation() {
    if (state.overviewRoutePaused) {
        clearRoute();
        return;
    }
    if (state.overviewRouteEstimated || state.overviewRouteCalculating || state.overviewRouteCompleted) return;
    if (state.overviewRouteNavigationActive) {
        const target = state.overviewRouteClosing ? state.overviewRouteOrigin : state.overviewRouteStations[state.overviewRouteNavigationIndex];
        if (!canConfirmTarget(state, target)) {
            showToast('Zum Bestätigen: frisches GPS (höchstens 15 Sek., Genauigkeit ≤ 50 m) und Nähe zur Station erforderlich.', 'info');
            return;
        }
        advanceOverviewNavigation(false);
        return;
    }
    const stations = state.overviewRouteStations || [];
    if (!stations.length) {
        showToast('Erstelle zuerst einen Rundweg.', 'info');
        return;
    }
    void toggleOverviewRoute(stations.map(station => station.id), state.overviewRouteMode);
}

function advanceOverviewNavigation(skipped = false) {
    const stations = state.overviewRouteStations || [];
    if (!state.overviewRouteNavigationActive || state.overviewRoutePaused || !stations.length) return;
    if (state.overviewRouteClosing) {
        state.overviewRouteNavigationActive = false;
        state.overviewRouteCompleted = true;
        updateOverviewRouteNavigationButton();
        showToast(`Rundweg beendet: ${state.overviewRouteReached} erreicht, ${state.overviewRouteSkipped} übersprungen.`, 'success');
        return;
    }
    if (skipped) state.overviewRouteSkipped += 1;
    else state.overviewRouteReached += 1;
    state.overviewRouteNavigationProgress += 1;
    if (state.overviewRouteNavigationProgress >= stations.length) {
        if (state.overviewRouteMode === 'open') {
            state.overviewRouteNavigationActive = false;
            state.overviewRouteCompleted = true;
            updateOverviewRouteNavigationButton();
            showToast(`Tour beendet: ${state.overviewRouteReached} erreicht, ${state.overviewRouteSkipped} übersprungen.`, 'success');
            return;
        }
        state.overviewRouteClosing = true;
        state.overviewRouteNavigationIndex = state.overviewRouteStartIndex;
        updateOverviewRouteNavigationButton();
        showToast('Stationen bearbeitet. Zum Start zurückkehren und Ankunft bestätigen.', 'info');
        return;
    }
    state.overviewRouteNavigationIndex = (state.overviewRouteNavigationIndex + 1) % stations.length;
    updateOverviewRouteNavigationButton();
}

export function skipOverviewNavigationStation() {
    if (!state.overviewRouteNavigationActive || state.overviewRouteClosing) return;
    advanceOverviewNavigation(true);
}

function advanceOverviewNavigationIfReached(latitude, longitude) {
    if (state.overviewRouteNavigationActive) updateOverviewRouteNavigationButton();
}

export async function toggleOverviewRoute(stationIds = null, mode = 'round') {
    if ((state.overviewRouteGeometry || state.overviewRouteCalculating) && stationIds === null) {
        clearOverviewRoute();
        return;
    }

    clearOverviewRoute();
    state.overviewRouteMode = mode === 'open' ? 'open' : 'round';
    if (!hasNavigationFix(state)) {
        const requestId = state.overviewRouteRequestId;
        setRouteInfo('GPS für den Tourstart', 'Die Stationenauswahl bleibt gespeichert. Die Tour startet erst mit einem frischen Standort.');
        locateUser(() => {
            if (requestId !== state.overviewRouteRequestId) return;
            if (!hasNavigationFix(state)) {
                showToast('Bitte auf einen frischen, genaueren Standort warten und die Tour erneut starten.', 'info');
                return;
            }
            void toggleOverviewRoute(stationIds, mode);
        }, { userInitiated: false, forceCenter: false, requireNavigationFix: true });
        return;
    }
    const origin = { lat: Number(state.userLocation.lat), lng: Number(state.userLocation.lng) };
    let overview = buildOverviewRoundTrip(stationIds);
    const coordinates = overview.coordinates;
    if (overview.stations.length < 2) {
        showToast('Für einen Rundweg werden mindestens zwei Stationen mit Kartenposition benötigt.', 'info');
        return;
    }

    clearRoute();
    state.overviewRouteOrigin = origin;
    const requestId = state.overviewRouteRequestId + 1;
    state.overviewRouteRequestId = requestId;
    state.overviewRouteCalculating = true;
    setRouteInfo('Fußweg wird berechnet', `${overview.stations.length} Stationen werden verbunden`);
    let geometry = null;
    let distance = 0;
    let duration = 0;
    let estimated = true;

    const controller = new AbortController();
    state.overviewRouteController = controller;
    try {
        const planned = await planWalkingTour(overview.stations, state.overviewRouteMode, [origin.lng, origin.lat], controller.signal);
        overview = { ...overview, stations: planned.stations };
        const route = planned.route;
        geometry = route.geometry;
        distance = route.distance;
        duration = route.duration;
        estimated = false;
    } catch (error) {
        console.warn('Foot route calculation failed', error);
    }

    if (requestId !== state.overviewRouteRequestId) return;
    state.overviewRouteCalculating = false;
    if (estimated) {
        clearOverviewRoute();
        setRouteInfo('Fußweg konnte nicht berechnet werden', 'Keine Luftlinien-Ersatzroute. Bitte die Tourplanung erneut öffnen und noch einmal versuchen. Deine Auswahl bleibt gespeichert.');
        showToast('Der Fußweg-Dienst ist derzeit nicht erreichbar oder hat keine Route gefunden.', 'error');
        return;
    }
    state.overviewRouteEstimated = estimated;
    state.overviewRouteWalkingOptimized = true;
    state.overviewRouteGeometry = geometry;
    state.overviewRouteStations = overview.stations;
    state.overviewRouteNavigationIndex = 0;
    state.overviewRouteNavigationActive = true;
    state.overviewRouteNavigationProgress = 0;
    renderOverviewRoute(geometry);
    if (state.map) {
        const marker = document.createElement('div');
        marker.className = 'tour-start-marker';
        marker.textContent = 'Start';
        marker.setAttribute('aria-label', 'Dein gespeicherter GPS-Ausgangspunkt');
        state.overviewRouteStartMarker = new maplibregl.Marker({ element: marker })
            .setLngLat([origin.lng, origin.lat]).addTo(state.map);
    }
    updateOverviewRouteButton();
    state.overviewRouteSummary = `${formatRouteDistance(distance)} · Gehzeit ${formatRouteDuration(duration)}`;
    setRouteInfo(`${state.overviewRouteMode === 'open' ? 'Stationentour' : 'Rundweg'} · ${overview.stations.length} Stationen`, state.overviewRouteSummary);
    updateOverviewRouteNavigationButton();
    fitCoordinates(geometry.coordinates, 70);
}

export function resetMap() {
    if (!state.map) return;
    if (state.stations.length > 0) {
        fitCoordinates(state.stations
            .map(station => getValidCoordinates(station.lat, station.lng))
            .filter(Boolean)
            .map(coordinates => [coordinates.longitude, coordinates.latitude]), 50);
    } else {
        state.map.flyTo({ center: [10.552, 49.158], zoom: 16 });
    }
}

function setGeoJsonLayer(sourceId, layers, data) {
    if (!state.map) return;
    const addLayer = () => {
        const source = state.map.getSource(sourceId);
        if (source) source.setData(data);
        else state.map.addSource(sourceId, { type: 'geojson', data });
        layers.forEach(layer => {
            if (!state.map.getLayer(layer.id)) state.map.addLayer(layer);
        });
    };
    try {
        addLayer();
    } catch (error) {
        if (!String(error?.message || error).includes('Style is not done loading')) throw error;
        state.map.once('style.load', addLayer);
    }
}

function renderRoute(geometry) {
    setGeoJsonLayer(ROUTE_SOURCE_ID, [{
        id: ROUTE_LAYER_ID,
        type: 'line',
        source: ROUTE_SOURCE_ID,
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#3b82f6', 'line-opacity': 0.8, 'line-width': 5 }
    }], { type: 'Feature', properties: {}, geometry });
}

function fitCoordinates(coordinates, padding = 50) {
    if (!state.map || !Array.isArray(coordinates)) return;
    const valid = coordinates.filter(([lng, lat]) => Number.isFinite(lng) && Number.isFinite(lat));
    if (!valid.length) return;
    const bounds = valid.reduce((result, coordinate) => result.extend(coordinate), new maplibregl.LngLatBounds(valid[0], valid[0]));
    state.map.fitBounds(bounds, { padding, maxZoom: 18, duration: 700 });
}

function createCircleGeometry(lat, lng, radiusMeters, points = 64) {
    const earthRadius = 6378137;
    const latitude = Number(lat) * Math.PI / 180;
    const coordinates = [];
    for (let index = 0; index <= points; index++) {
        const angle = index / points * Math.PI * 2;
        const offsetLat = radiusMeters * Math.sin(angle) / earthRadius;
        const offsetLng = radiusMeters * Math.cos(angle) / (earthRadius * Math.cos(latitude));
        coordinates.push([Number(lng) + offsetLng * 180 / Math.PI, Number(lat) + offsetLat * 180 / Math.PI]);
    }
    return { type: 'Polygon', coordinates: [coordinates] };
}

function renderProximityCircle(circle) {
    const data = { type: 'Feature', properties: {}, geometry: createCircleGeometry(circle.lat, circle.lng, circle.radius) };
    setGeoJsonLayer(PROXIMITY_SOURCE_ID, [
        { id: PROXIMITY_FILL_LAYER_ID, type: 'fill', source: PROXIMITY_SOURCE_ID, paint: { 'fill-color': '#ff0033', 'fill-opacity': 0.2 } },
        { id: PROXIMITY_LINE_LAYER_ID, type: 'line', source: PROXIMITY_SOURCE_ID, paint: { 'line-color': '#dc2626', 'line-width': 2 } }
    ], data);
}

export function showProximityRadius(station, userLocation, radius = 25) {
    if (!state.map) return;
    const stationCoordinates = getValidCoordinates(station?.lat, station?.lng);
    const userCoordinates = getValidCoordinates(userLocation?.lat, userLocation?.lng);
    if (!stationCoordinates || !userCoordinates) return;
    const cleanupToken = ++proximityCleanupToken;
    state.proximityCircle = { lat: Number(station.lat), lng: Number(station.lng), radius };
    renderProximityCircle(state.proximityCircle);
    fitCoordinates([[stationCoordinates.longitude, stationCoordinates.latitude], [userCoordinates.longitude, userCoordinates.latitude]], 50);
    setTimeout(() => {
        if (cleanupToken !== proximityCleanupToken) return;
        [PROXIMITY_FILL_LAYER_ID, PROXIMITY_LINE_LAYER_ID].forEach(id => {
            if (state.map?.getLayer(id)) state.map.removeLayer(id);
        });
        if (state.map?.getSource(PROXIMITY_SOURCE_ID)) state.map.removeSource(PROXIMITY_SOURCE_ID);
        state.proximityCircle = null;
    }, 5000);
}
