import { state } from './js/state.js';
import { countAvailableStations } from './js/station-status.js?v=1.4.354';
import { getExplicitProgramPhase } from './js/event-duration.js?v=1.4.354';
import { initStationActivity, setStationActivityConsent } from './js/station-activity.js?v=1.4.354';
import { initCheckinDiagnostics, setCheckinDiagnosticsConsent } from './js/checkin-diagnostics.js?v=1.4.354';
import { bindProgramPush, initProgramPush, isProgramPushActive } from './js/program-push.js?v=1.4.354';
import { shareStation, showToast } from './js/utils.js?v=1.4.354';
import * as utils from './js/utils.js?v=1.4.354';
import { initFirebase } from './js/firebase-init.js?v=1.4.354';
import { requestLocalPasswordReset } from './js/local-auth.js?v=1.4.354';
import { initMap, updateMapTiles, locateUser, resumeGrantedLocation, pauseLocationTracking, calculateRoute, clearRoute, resetMap, refreshMapMarkers, toggleSatelliteView, toggleOverviewRoute, startOverviewNavigation, skipOverviewNavigationStation, toggleMapEditMode } from './js/maplibre-map.js?v=1.4.354';
import { hydrateVisitorDataCache, loadData, refreshVisitorDataIfStale, syncGlobalConfig } from './js/data.js?v=1.4.354';
import { initAuthListener, performLogin, logoutAdmin, createNewUser } from './js/auth.js?v=1.4.354';
import { initPresence, initAutoCheckin, toggleLike, toggleFavorite, checkIn, undoCheckIn, checkProximity, executeSmartAction, updatePassProgress } from './js/gamification.js?v=1.4.354';
import {
    openModal, closeModal, switchTab, toggleDarkMode, initializeThemePreference, setThemePreference, toggleThemeMenu,
    openHelpModal, closeHelpModal, saveStationChanges, cancelStationEdit, deleteStation,
    handleImageUpload, handleEventImageUpload, clearEventImage, editStation, openEventModal, closeEventModal,
    fillEventCoords, saveEventChanges, deleteEvent, duplicateEvent, filterStations, filterList, generateICS, updateCalendarButtons, searchAddress,
    fillStationCoords, searchStationAddress, createEventForStation, openNewEvent, clearStationImage, startStationPicker,
    openBugReportModal, submitBugReport, editEvent, applyStationToEvent, unlinkEventFromStation,
    renderList, renderTimeline, renderFilterBar, openStation, openProgramEvent, startEventPicker, refreshStationList, updateStationDistances, checkPlanningMode, flyToStation, flyToProgramEvent, closePlanningBanner, openRoutePlan, updateProgramOverview
} from './js/ui.js?v=1.4.354';
import { buildPassParticipationEmailHtml, buildPrizeClaimEmailHtml } from './js/email.js?v=1.4.354';
import { recordAuditEvent } from './js/audit.js?v=1.4.354';
import { updateHeaderCountdown } from './js/header-countdown.js?v=1.4.354';
import { initPwaInstall, triggerPwaInstall, getInstallGuidance } from './js/pwa-install.js?v=1.4.354';
import { initOfflineSync, flushOfflineActions, getCheckinSyncSummary } from './js/offline-sync.js?v=1.4.354';

window.__appStartupPhase = 'module-loaded';

window.addEventListener('lichternacht:checkin-sync', () => {
    const status = document.getElementById('pass-sync-status');
    if (status) status.textContent = getCheckinSyncSummary();
});

// Bind to Window for HTML access
const APP_VERSION = "1.4.354";
console.log(`Lichternacht App v${APP_VERSION} loaded`);
window.APP_VERSION = APP_VERSION;
const adminReleaseVersion = document.getElementById('admin-release-version');
if (adminReleaseVersion) adminReleaseVersion.textContent = `v${APP_VERSION}`;
window.state = state; // Explicitly bind state to window
window.showToast = showToast;
window.flyToStation = flyToStation;
window.flyToProgramEvent = flyToProgramEvent;
window.closePlanningBanner = closePlanningBanner;
window.toggleMapEditMode = toggleMapEditMode;
window.pendingAdminOpen = false;

window.updateHeaderCountdown = updateHeaderCountdown;

let adminModulePromise = null;

function loadAdminModule() {
    if (!adminModulePromise) {
        adminModulePromise = import(`./js/admin.js?v=${APP_VERSION}`).catch(error => {
            adminModulePromise = null;
            console.error('Admin-Modul konnte nicht geladen werden.', error);
            showToast('Adminbereich konnte nicht geladen werden. Bitte erneut versuchen.', 'error');
            throw error;
        });
    }
    return adminModulePromise;
}

function callAdminAction(action, ...args) {
    return loadAdminModule().then(admin => admin[action](...args));
}

const adminActions = [
    'uploadSeedData', 'toggleAdminPanel', 'importData', 'handleAdminAdd', 'dumpData', 'downloadDataJs',
    'downloadFullBackup', 'restoreFullBackup', 'exportStationsTable', 'exportEventsTable',
    'exportGoogleSheetsWorkbook', 'downloadStationsTableTemplate', 'downloadEventsTableTemplate',
    'importStationsTable', 'importEventsTable', 'saveGoogleSheetsConfig', 'syncGoogleSheets',
    'runDataValidation', 'uploadFlyer', 'saveDownloads', 'saveAppConfig', 'saveTrackingConfig',
    'clearTrackingConfig', 'saveRewardsConfig', 'sendBroadcast', 'deleteBroadcast', 'startNewYear',
    'testPlanningBanner', 'loadUsageAnalytics', 'exportUsageAnalyticsCsv', 'sendUsageSummaryEmail',
    'loadSystemMetrics', 'loadSystemMetricsHistory', 'exportSystemMetricsHistory', 'loadAuditLog', 'filterAuditLog', 'exportAuditLogCsv', 'clearAuditLog',
    'resetLikes', 'deleteUser', 'loadEmailSettings', 'saveEmailSettings', 'sendEmailSettingsTest',
    'startStandaloneRestroomPlacement', 'startStandaloneParkingPlacement', 'moveStandaloneRestroom',
    'moveStandaloneParking'
];

adminActions.forEach(action => {
    window[action] = (...args) => callAdminAction(action, ...args);
});

window.closeAdminPage = () => adminModulePromise?.then(admin => admin.closeAdminPanel());
window.updateAdminUiAvailability = () => {
    if (state.isAdmin) return callAdminAction('updateAdminUiAvailability');
    return undefined;
};

function initStationModalSwipe() {
    const content = document.getElementById('modal-content');
    utils.attachSwipeToDismiss(content, () => {
        content.style.transform = '';
        content.style.transition = '';
        closeModal();
    });
}

// Forced Reload Mechanism for Major Updates
const lastVersion = localStorage.getItem('app_version');
if (lastVersion !== APP_VERSION) {
    console.log(`Version changed from ${lastVersion} to ${APP_VERSION}. Cleaning up...`);
    localStorage.setItem('app_version', APP_VERSION);
    // Optional: clear specific caches if needed, but SW update usually handles it.
}
window.performLogin = performLogin;
window.logoutAdmin = logoutAdmin;
window.createNewUser = createNewUser;
window.toggleLike = toggleLike;
window.toggleFavorite = toggleFavorite;
window.checkIn = checkIn;
window.undoCheckIn = undoCheckIn;
window.checkProximity = checkProximity;
window.executeSmartAction = executeSmartAction;
window.openModal = openModal;
window.closeModal = closeModal;

window.goHome = () => {
    closeModal();
    closeEventModal();
    if (window.closeAdminPage) window.closeAdminPage();
    switchTab('map');
    if (window.location.search || window.location.hash) {
        window.history.replaceState({}, '', window.location.pathname);
    }
};

window.requestAdminPage = async () => {
    window.pendingAdminOpen = true;
    if (state.isAdmin && window.toggleAdminPanel) {
        window.pendingAdminOpen = false;
        await window.toggleAdminPanel();
    } else if (!state.isAdmin && window.toggleAdminLogin) {
        window.toggleAdminLogin();
    }
};

window.showUserCountInfo = () => {
    const el = document.getElementById('user-count');
    const count = el?.querySelector('span')?.innerText ?? '0';
    if (state.useLocalStorage) {
        showToast(`Aktive Nutzer: ${count} (Offline: nur dieses Gerät)`, 'info');
    } else {
        showToast(`Aktive Nutzer gerade: ${count}`, 'info');
    }
};

function escapeHtml(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#039;');
}

function parseTimeToMinutes(value) {
    const match = String(value || '').match(/(\d{1,2})[:.](\d{2})/);
    if (!match) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
    return (hours * 60) + minutes;
}

function getLocalDateKey(date = new Date()) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function getNextVisitorEvent(eventWindow) {
    if (!eventWindow || !Array.isArray(state.events) || state.events.length === 0) return null;
    const now = new Date();
    const isEventDay = eventWindow.dateKey === getLocalDateKey(now);
    const nowMinutes = (now.getHours() * 60) + now.getMinutes();
    return state.events
        .map(event => ({ event, minutes: parseTimeToMinutes(event.time), phase: getExplicitProgramPhase(event, eventWindow.dateKey, now) }))
        .filter(item => item.minutes !== null && item.phase !== 'past'
            && (item.phase === 'live' || (isEventDay && item.minutes >= nowMinutes)))
        .sort((first, second) => Number(second.phase === 'live') - Number(first.phase === 'live') || first.minutes - second.minutes)[0]?.event || null;
}

function hideVisitorStartCard() {
    const card = document.getElementById('visitor-start-card');
    if (card) card.classList.add('hidden');
}

let visitorStartRetryTimer = null;

function isBlockingVisitorOverlayVisible() {
    const tutorial = document.getElementById('tutorial-modal');
    const tracking = document.getElementById('tracking-consent');
    const login = document.getElementById('login-modal');
    return (tutorial && !tutorial.classList.contains('hidden')) ||
        (tracking && !tracking.classList.contains('hidden')) ||
        (login && !login.classList.contains('hidden')) || Boolean(document.querySelector('.tour-tooltip'));
}

function retryVisitorStartCardSoon() {
    if (visitorStartRetryTimer) window.clearTimeout(visitorStartRetryTimer);
    visitorStartRetryTimer = window.setTimeout(() => {
        visitorStartRetryTimer = null;
        if (window.updateVisitorStartCard) window.updateVisitorStartCard();
    }, 900);
}

window.dismissVisitorStartCard = () => {
    localStorage.setItem('visitor_start_card_dismissed_v2', 'true');
    hideVisitorStartCard();
};

window.updateVisitorStartCard = () => {
    const card = document.getElementById('visitor-start-card');
    const titleEl = document.getElementById('visitor-start-title');
    const metaEl = document.getElementById('visitor-start-meta');
    const nextEl = document.getElementById('visitor-start-next');
    if (!card || !titleEl || !metaEl || !nextEl) return;
    if (!hasCompletedOnboarding()) {
        hideVisitorStartCard();
        return;
    }
    if (state.isAdmin || localStorage.getItem('visitor_start_card_dismissed_v2') === 'true') {
        hideVisitorStartCard();
        return;
    }
    if (isBlockingVisitorOverlayVisible()) {
        hideVisitorStartCard();
        retryVisitorStartCardSoon();
        return;
    }

    const eventWindow = (typeof utils.getConfiguredEventWindow === 'function') ? utils.getConfiguredEventWindow() : null;
    const eventLabel = eventWindow && typeof utils.formatEventWindowDe === 'function'
        ? utils.formatEventWindowDe(eventWindow)
        : 'Datum noch nicht festgelegt';
    const isActive = eventWindow && typeof utils.isWithinEventWindowNow === 'function'
        ? utils.isWithinEventWindowNow(eventWindow, new Date())
        : false;
    const nextEvent = getNextVisitorEvent(eventWindow);

    titleEl.textContent = state.config?.title ? `Willkommen bei ${state.config.title}` : 'Willkommen zur Lichternacht';
    metaEl.textContent = `${eventLabel} · Lichter‑Pass ${isActive ? 'aktiv' : 'noch nicht aktiv'}`;

    if (nextEvent) {
        nextEl.innerHTML = `
            <div class="font-bold text-gray-900 dark:text-white">Als Nächstes: ${escapeHtml(nextEvent.time || '')} Uhr · ${escapeHtml(nextEvent.title || 'Programmpunkt')}</div>
            <div class="mt-0.5">${escapeHtml(nextEvent.loc || nextEvent.desc || 'Im Programm findest du Details und den Kartenbezug.')}</div>
        `;
    } else if (eventWindow) {
        nextEl.innerHTML = `
            <div class="font-bold text-gray-900 dark:text-white">Dein schneller Einstieg</div>
            <div class="mt-0.5">Stationen entdecken, Programm ansehen, Abend planen.</div>
        `;
    } else {
        nextEl.innerHTML = `
            <div class="font-bold text-gray-900 dark:text-white">Noch kein Veranstaltungsdatum</div>
            <div class="mt-0.5">Du kannst die Stationen schon ansehen; der Lichter‑Pass wird zur Veranstaltung wichtig.</div>
        `;
    }

    card.classList.remove('hidden');
};

const PASS_PARTICIPANT_KEY = 'pass_participant_v1';
const PASS_PARTICIPATION_DECISION_KEY = 'pass_participation_decision_v1';

function getPassParticipant() {
    try {
        const raw = localStorage.getItem(PASS_PARTICIPANT_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch (e) {
        return null;
    }
}

function savePassParticipant(participant) {
    localStorage.setItem(PASS_PARTICIPANT_KEY, JSON.stringify({
        name: participant.name,
        email: participant.email,
        joinedAt: participant.joinedAt || new Date().toISOString()
    }));
    localStorage.setItem(PASS_PARTICIPATION_DECISION_KEY, 'accepted');
}

function hasAcceptedPassParticipation() {
    const participant = getPassParticipant();
    return localStorage.getItem(PASS_PARTICIPATION_DECISION_KEY) === 'accepted'
        && Boolean(participant?.name && participant?.email);
}

function getPassProgressSnapshot() {
    const visitedRecords = utils.getPassVisitedStationRecords(state.stations);
    const visited = visitedRecords.length;
    const total = countAvailableStations(state.stations);
    return { visitedRecords, visited, total };
}

function pctToCount(pct, total) {
    const p = Math.min(100, Math.max(1, Math.floor(Number(pct) || 0)));
    if (!Number.isFinite(Number(total)) || Number(total) <= 0) return 0;
    return Math.max(1, Math.floor((p / 100) * Number(total)));
}

function getBestReachedPrize(visited, total) {
    const rewards = state.config?.rewards || {};
    if (rewards.enabled !== true) return null;
    const thresholds = rewards.thresholds || {};
    const prizes = rewards.prizes || {};
    return [
        { key: 'bronze', label: 'Bronze', icon: '🥉', percent: thresholds.bronze ?? 80, prize: String(prizes.bronze || '').trim() },
        { key: 'silver', label: 'Silber', icon: '🥈', percent: thresholds.silver ?? 90, prize: String(prizes.silver || '').trim() },
        { key: 'gold', label: 'Gold', icon: '🥇', percent: thresholds.gold ?? 95, prize: String(prizes.gold || '').trim() },
    ].filter(row => row.prize)
        .map(row => ({ ...row, count: pctToCount(row.percent, total) }))
        .filter(row => row.count > 0 && visited >= row.count)
        .sort((a, b) => b.count - a.count)[0] || null;
}

function isPassParticipationAvailable(rewards = state.config?.rewards || {}) {
    if (rewards.enabled !== true) return false;
    const prizes = rewards.prizes || {};
    return ['bronze', 'silver', 'gold'].some((level) => String(prizes[level] || '').trim());
}

function getVisitedLines(visitedRecords) {
    return visitedRecords.length > 0
        ? visitedRecords.map(item => `- #${item.stationNumber} ${item.stationName} | ${item.checkedAtLabel}`).join('\n')
        : '- Keine Check-ins gefunden';
}

function getVisitedLineArray(visitedRecords) {
    return visitedRecords.length > 0
        ? visitedRecords.map(item => `#${item.stationNumber} ${item.stationName} | ${item.checkedAtLabel}`)
        : [];
}

async function sendPassEmail(subject, text, meta, html) {
    const res = await fetch('./api/bug-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subject, text, html, meta })
    });
    if (!res.ok) throw new Error(await res.text().catch(() => `HTTP ${res.status}`));
}

window.openPassParticipationModal = () => {
    const { visited } = getPassProgressSnapshot();
    if (visited < 3 || !isPassParticipationAvailable()) {
        if (visited < 3) showToast('Die Gewinnspiel-Teilnahme ist nach dem 3. Check-in möglich.', 'info');
        return;
    }
    const existing = document.getElementById('pass-participation-modal');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'pass-participation-modal';
    overlay.className = 'fixed inset-0 z-[7000] flex items-center justify-center p-4';
    overlay.innerHTML = `
        <div class="absolute inset-0 bg-black/60 backdrop-blur-sm" data-close="1"></div>
        <div class="relative z-10 w-full max-w-md bg-white dark:bg-gray-800 dark:text-white rounded-2xl shadow-2xl p-6 border border-gray-200 dark:border-gray-700">
            <div class="flex items-start justify-between gap-3">
                <div>
                    <div class="text-xl font-extrabold">Am Lichter‑Pass teilnehmen?</div>
                    <div class="text-sm text-gray-600 dark:text-gray-300 mt-1">Du hast 3 Stationen geschafft. Wenn du am Gewinnspiel teilnehmen möchtest, brauche ich deinen Namen und deine E-Mail.</div>
                </div>
                <button type="button" class="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 p-2 -mr-2 -mt-2" data-close="1">
                    <i class="ph ph-x text-2xl"></i>
                </button>
            </div>

            <div class="mt-4 space-y-3">
                <input id="pass-participant-name" class="w-full p-3 rounded-xl border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white text-sm" placeholder="Dein Name" autocomplete="name">
                <input id="pass-participant-email" type="email" class="w-full p-3 rounded-xl border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white text-sm" placeholder="Deine E-Mail" autocomplete="email">
            </div>

            <div class="text-xs text-gray-500 dark:text-gray-400 mt-3">
                Deine Angaben werden zur Gewinnspiel-Teilnahme und späteren Kontaktaufnahme genutzt. Details stehen in den Gewinnspielhinweisen und im Datenschutz.
            </div>

            <div class="mt-3 flex gap-2 text-xs">
                <a href="./gewinnspiel.html" target="_blank" class="underline text-blue-600 dark:text-blue-300">Gewinnspielhinweise</a>
                <a href="./datenschutz.html" target="_blank" class="underline text-blue-600 dark:text-blue-300">Datenschutz</a>
            </div>

            <div class="mt-5 flex gap-2">
                <button type="button" class="flex-1 bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-gray-100 py-2.5 rounded-xl font-bold text-sm border border-gray-200 dark:border-gray-600" id="pass-participation-decline">
                    Nicht teilnehmen
                </button>
                <button type="button" class="flex-1 bg-green-600 text-white py-2.5 rounded-xl font-bold text-sm" id="pass-participation-submit">
                    Teilnehmen
                </button>
            </div>
        </div>
    `;

    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.querySelectorAll('[data-close="1"]').forEach(btn => btn.addEventListener('click', close));

    const declineBtn = document.getElementById('pass-participation-decline');
    if (declineBtn) {
        declineBtn.addEventListener('click', () => {
            localStorage.setItem(PASS_PARTICIPATION_DECISION_KEY, 'declined');
            close();
            showToast('Alles klar – du kannst den Lichter‑Pass trotzdem weiter nutzen.', 'info');
        });
    }

    const submitBtn = document.getElementById('pass-participation-submit');
    if (submitBtn) {
        submitBtn.addEventListener('click', async () => {
            const name = (document.getElementById('pass-participant-name')?.value || '').trim();
            const email = (document.getElementById('pass-participant-email')?.value || '').trim();
            if (name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                showToast('Bitte Name und gültige E-Mail angeben.', 'error');
                return;
            }

            submitBtn.disabled = true;
            submitBtn.textContent = 'Sende...';

            const participant = { name, email, joinedAt: new Date().toISOString() };
            const { visitedRecords, visited, total } = getPassProgressSnapshot();
            const text = [
                'Neue Lichter‑Pass Teilnahme',
                `Name: ${name}`,
                `E-Mail: ${email}`,
                `Fortschritt: ${visited}/${total} Stationen`,
                `Zeit: ${new Date().toLocaleString()}`,
                `App: ${state.appId || 'unknown'}`,
                '',
                'Bisher besuchte Stationen:',
                getVisitedLines(visitedRecords)
            ].join('\n');
            const html = buildPassParticipationEmailHtml({
                name,
                email,
                visited,
                total,
                appId: state.appId || 'unknown',
                visitedLines: getVisitedLineArray(visitedRecords)
            });

            try {
                await sendPassEmail('Lichter‑Pass Teilnahme', text, {
                    type: 'pass_participation',
                    name,
                    email,
                    visited,
                    total,
                    appId: state.appId || 'unknown'
                }, html);
                savePassParticipant(participant);
                close();
                showToast('Danke! Du nimmst am Lichter‑Pass Gewinnspiel teil.', 'success');
            } catch (e) {
                console.error('Pass participation failed', e);
                submitBtn.disabled = false;
                submitBtn.textContent = 'Teilnehmen';
                showToast('Teilnahme konnte nicht gesendet werden. Bitte später erneut versuchen.', 'error');
            }
        });
    }
};

window.maybeAskPassParticipation = () => {
    const { visited } = getPassProgressSnapshot();
    if (visited < 3 || !isPassParticipationAvailable()) return;
    if (localStorage.getItem(PASS_PARTICIPATION_DECISION_KEY)) return;
    if (document.getElementById('pass-participation-modal')) return;
    setTimeout(() => {
        if (typeof window.openPassParticipationModal === 'function') window.openPassParticipationModal();
    }, 700);
};

function isEventEndReminderDue(now = new Date()) {
    const eventWindow = (typeof utils.getConfiguredEventWindow === 'function') ? utils.getConfiguredEventWindow() : null;
    return utils.isEventEndReminderDue(eventWindow, now);
}

function remindPrizeClaimAfterEvent() {
    if (!isEventEndReminderDue()) return;
    if (!hasAcceptedPassParticipation()) return;
    if (document.getElementById('prize-claim-modal') || document.getElementById('pass-participation-modal')) return;

    const { visited, total } = getPassProgressSnapshot();
    const bestReached = getBestReachedPrize(visited, total);
    if (!bestReached) return;

    const reminderKey = `prize_end_reminder_${bestReached.key}_${getLocalDateKey()}`;
    const claimedKey = `prize_claimed_${String(bestReached.label).toLowerCase()}`;
    if (localStorage.getItem(reminderKey) === 'true' || localStorage.getItem(claimedKey) === 'true') return;

    localStorage.setItem(reminderKey, 'true');
    window.openPrizeClaimModal(bestReached.label, bestReached.prize, visited, total);
    setTimeout(() => showToast('Die Veranstaltung ist vorbei. Wenn du möchtest, kannst du deinen erreichten Preis jetzt anfordern.', 'info'), 500);
}

window.showPassInfo = () => {
    const { visitedRecords, visited, total } = getPassProgressSnapshot();

    const rewards = state.config?.rewards || {};
    const enabled = rewards.enabled === true;
    const thresholds = rewards.thresholds || {};
    const prizes = rewards.prizes || {};

    const bronzePercent = Number.isFinite(Number(thresholds.bronze)) ? Number(thresholds.bronze) : 80;
    const silverPercent = Number.isFinite(Number(thresholds.silver)) ? Number(thresholds.silver) : 90;
    const goldPercent = Number.isFinite(Number(thresholds.gold)) ? Number(thresholds.gold) : 95;

    const bronzePrize = enabled ? String(prizes.bronze || '').trim() : '';
    const silverPrize = enabled ? String(prizes.silver || '').trim() : '';
    const goldPrize = enabled ? String(prizes.gold || '').trim() : '';

    const hasAnyPrize = Boolean(bronzePrize || silverPrize || goldPrize);
    const raffleAvailable = isPassParticipationAvailable(rewards);
    const isParticipant = hasAcceptedPassParticipation();
    const showAdminPassTools = state.isAdmin === true;
    const existing = document.getElementById('pass-modal');
    if (existing) existing.remove();

    function escapeHtml(s) {
        return String(s)
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;')
            .replaceAll('"', '&quot;')
            .replaceAll("'", '&#039;');
    }

    function pctToCount(pct, tot) {
        const p = Math.min(100, Math.max(1, Math.floor(Number(pct) || 0)));
        if (!Number.isFinite(Number(tot)) || Number(tot) <= 0) return 0;
        return Math.max(1, Math.floor((p / 100) * Number(tot)));
    }

    const eventWindow = (typeof utils.getConfiguredEventWindow === 'function') ? utils.getConfiguredEventWindow() : null;
    const eventWindowLabel = eventWindow && typeof utils.formatEventWindowDe === 'function' ? utils.formatEventWindowDe(eventWindow) : '';
    const passActive = !!eventWindow && (typeof utils.isWithinPassCheckinWindowNow === 'function'
        ? utils.isWithinPassCheckinWindowNow(eventWindow, new Date())
        : false);
    const passStatusText = eventWindowLabel
        ? `Einchecken ist von einer Stunde vor Beginn bis drei Stunden nach Ende möglich (${escapeHtml(eventWindowLabel)}).`
        : 'Check-ins starten erst, sobald der Veranstaltungszeitraum festgelegt wurde.';

    const prizeRows = [
        { key: 'bronze', label: 'Bronze', icon: '🥉', percent: bronzePercent, prize: bronzePrize },
        { key: 'silver', label: 'Silber', icon: '🥈', percent: silverPercent, prize: silverPrize },
        { key: 'gold', label: 'Gold', icon: '🥇', percent: goldPercent, prize: goldPrize },
    ].filter(row => row.prize);

    const nextGoal = prizeRows
        .map(row => ({ ...row, count: pctToCount(row.percent, total) }))
        .filter(row => visited < row.count)
        .sort((a, b) => a.count - b.count)[0];

    const bestReached = [...prizeRows]
        .map(row => ({ ...row, count: pctToCount(row.percent, total) }))
        .filter(row => visited >= row.count)
        .sort((a, b) => b.count - a.count)[0];

    const progressPercent = total > 0 ? Math.min(100, Math.round((visited / total) * 100)) : 0;
    const nextGoalText = nextGoal
        ? `Noch ${Math.max(0, nextGoal.count - visited)} Station(en) bis ${nextGoal.label}.`
        : (hasAnyPrize ? 'Du hast alle eingestellten Preisstufen erreicht.' : 'Sammle Stationen und verfolge hier deinen Fortschritt.');

    const visibleVisitedRecords = visitedRecords.slice(-8).reverse();
    const visitedHistoryHtml = visibleVisitedRecords.length > 0
        ? visibleVisitedRecords.map(item => `
            <div class="flex items-start justify-between gap-3 py-2 border-b border-gray-100 dark:border-gray-700 last:border-b-0">
                <div>
                    <div class="font-bold text-gray-900 dark:text-white">#${escapeHtml(item.stationNumber)} ${escapeHtml(item.stationName)}</div>
                    <div class="text-xs text-gray-500 dark:text-gray-400">${escapeHtml(item.checkedAtLabel)}</div>
                </div>
            </div>
        `).join('')
        : '<div class="text-sm text-gray-600 dark:text-gray-300">Noch keine Check-ins vorhanden.</div>';

    function renderPrizeRow(label, icon, percent, prize, current, tot) {
        if (!prize) return '';
        const p = Math.min(100, Math.max(1, Math.floor(Number(percent) || 0)));
        const thresholdCount = pctToCount(p, tot);
        const reached = thresholdCount > 0 && current >= thresholdCount;
        const badge = reached
            ? `<span class="text-[10px] px-2 py-0.5 rounded-full bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300 font-bold">Erreicht</span>`
            : `<span class="text-[10px] px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-200 font-bold">ab ${p}% (${thresholdCount})</span>`;
        return `
            <div class="p-3 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700/50">
                <div class="flex items-center justify-between gap-2">
                    <div class="font-extrabold">${icon} ${label}</div>
                    ${badge}
                </div>
                <div class="text-sm text-gray-700 dark:text-gray-200 mt-2 whitespace-pre-wrap">${escapeHtml(prize)}</div>
                ${reached && isParticipant ? `<button type="button" class="mt-3 w-full bg-green-600 text-white py-2.5 rounded-xl font-bold text-sm" data-claim-level="${label}" data-claim-prize="${escapeHtml(prize)}">Preis anfordern</button>` : ''}
            </div>
        `;
    }

    const overlay = document.createElement('div');
    overlay.id = 'pass-modal';
    overlay.className = 'fixed inset-0 z-[6500] flex items-center justify-center p-4';
    overlay.innerHTML = `
        <div class="absolute inset-0 bg-black/60 backdrop-blur-sm" data-close="1"></div>
        <div class="relative z-10 w-full max-w-md max-h-[92vh] overflow-y-auto bg-white dark:bg-gray-800 dark:text-white rounded-2xl shadow-2xl p-6 border border-gray-200 dark:border-gray-700">
            <div class="flex items-start justify-between gap-3">
                <div>
                    <div class="text-xl font-extrabold">Lichter‑Pass</div>
                    <div class="text-sm text-gray-600 dark:text-gray-300 mt-1">${visited}/${total} Stationen besucht · ${progressPercent}%</div>
                </div>
                <button type="button" class="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 p-2 -mr-2 -mt-2" data-close="1">
                    <i class="ph ph-x text-2xl"></i>
                </button>
            </div>

            <div class="mt-4">
                <div class="h-2 rounded-full bg-gray-100 dark:bg-gray-700 overflow-hidden">
                    <div class="h-full bg-yellow-500 rounded-full" style="width:${progressPercent}%"></div>
                </div>
            </div>

            <div class="mt-4 p-3 rounded-xl border ${passActive ? 'border-green-200 bg-green-50 text-green-900' : 'border-yellow-200 bg-yellow-50 text-yellow-900'} text-sm">
                <div class="font-bold">${passActive ? 'Lichter‑Pass ist aktiv' : 'Lichter‑Pass ist noch nicht aktiv'}</div>
                <div class="mt-1">${passStatusText}</div>
            </div>

            <div class="mt-4 p-3 rounded-xl border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-sm">
                <div class="font-bold text-gray-900 dark:text-white">So funktioniert es</div>
                <div class="mt-1 text-gray-600 dark:text-gray-300">Gehe zu einer Station, aktiviere GPS und tippe in der Nähe auf „Einchecken“.${raffleAvailable ? ' Wenn du eine Preisstufe erreichst, kannst du den Preis hier anfordern.' : ''}</div>
                <div class="mt-2 font-bold text-gray-900 dark:text-white">${escapeHtml(nextGoalText)}</div>
                <div class="mt-2 text-xs text-gray-500 dark:text-gray-400">Dein persönlicher Fortschritt bleibt lokal auf diesem Gerät, solange du Website-Daten nicht löschst. Normale Check-ins werden zusätzlich anonymisiert/pseudonymisiert zentral für die Nachbereitung gezählt.</div>
                <p id="pass-sync-status" role="status" class="mt-2 text-xs text-gray-600 dark:text-gray-300">${escapeHtml(getCheckinSyncSummary())}</p>
            </div>

            ${raffleAvailable && visited >= 3 ? `
                <div class="mt-4 p-3 rounded-xl border ${isParticipant ? 'border-green-200 bg-green-50 text-green-900' : 'border-blue-200 bg-blue-50 text-blue-900'} text-sm">
                    <div class="font-bold">${isParticipant ? 'Gewinnspiel-Teilnahme ist aktiv' : 'Gewinnspiel-Teilnahme ist freiwillig'}</div>
                    <div class="mt-1">${isParticipant
                        ? 'Erreichte Preise mit deinen hinterlegten Kontaktdaten anfordern.'
                        : 'Check-ins zählen auch ohne Teilnahme. Für Preise: Name, E-Mail und Zustimmung zu den Gewinnspielhinweisen.'}</div>
                    ${!isParticipant ? `<button type="button" id="pass-join-raffle" class="mt-3 w-full bg-blue-600 text-white py-2.5 rounded-xl font-bold text-sm">Am Gewinnspiel teilnehmen</button>` : ''}
                </div>
            ` : raffleAvailable ? `
                <div class="mt-4 text-xs text-gray-500 dark:text-gray-400">Ab 3 Check-ins optional am Gewinnspiel teilnehmen. Sammeln geht auch ohne Teilnahme.</div>
            ` : ''}

            ${bestReached ? `
                <div class="mt-4 p-3 rounded-xl border border-green-200 bg-green-50 text-green-900 text-sm">
                    <div class="font-bold">${bestReached.icon} ${bestReached.label} erreicht</div>
                    <div class="mt-1">${isParticipant ? 'Du kannst den Preis jetzt anfordern. Ich melde mich danach bei dir und organisiere die Übergabe.' : 'Für einen Preis musst du zuerst freiwillig am Gewinnspiel teilnehmen.'}</div>
                    ${isParticipant ? `<button type="button" class="mt-3 w-full bg-green-600 text-white py-2.5 rounded-xl font-bold text-sm" data-claim-level="${bestReached.label}" data-claim-prize="${escapeHtml(bestReached.prize)}">Preis anfordern</button>` : ''}
                </div>
            ` : ''}

            <div class="mt-4 space-y-3">
                ${hasAnyPrize
                    ? `${renderPrizeRow('Bronze', '🥉', bronzePercent, bronzePrize, visited, total)}
                       ${renderPrizeRow('Silber', '🥈', silverPercent, silverPrize, visited, total)}
                       ${renderPrizeRow('Gold', '🥇', goldPercent, goldPrize, visited, total)}`
                    : `<div class="text-sm text-gray-600 dark:text-gray-300">${enabled ? 'Aktuell sind noch keine Preise hinterlegt.' : 'Aktuell ist kein Gewinnspiel aktiv.'}</div>`}
            </div>

            <div class="mt-4 p-3 rounded-xl border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-sm">
                <div class="flex items-center justify-between gap-2">
                    <div class="font-bold text-gray-900 dark:text-white">Check-in Verlauf</div>
                    ${showAdminPassTools ? `
                        <button type="button" class="text-xs bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-gray-100 px-3 py-1.5 rounded-lg font-bold border border-gray-200 dark:border-gray-600" id="pass-history-export">
                            CSV Export
                        </button>
                    ` : ''}
                </div>
                <div class="mt-2">${visitedHistoryHtml}</div>
                ${showAdminPassTools && visitedRecords.length > visibleVisitedRecords.length ? `<div class="text-xs text-gray-500 dark:text-gray-400 mt-2">Es werden die letzten ${visibleVisitedRecords.length} Check-ins angezeigt. Der Export enthält alle.</div>` : ''}
            </div>

            <div class="mt-5 flex gap-2">
                <button type="button" class="w-full bg-blue-600 text-white py-2.5 rounded-xl font-bold text-sm" data-close="1">
                    OK
                </button>
            </div>
        </div>
    `;

    document.body.appendChild(overlay);

    initAutoCheckin();
    const close = () => overlay.remove();
    overlay.querySelectorAll('[data-close="1"]').forEach(btn => btn.addEventListener('click', close));
    document.getElementById('pass-join-raffle')?.addEventListener('click', () => {
        close();
        window.openPassParticipationModal();
    });
    overlay.querySelectorAll('[data-claim-level]').forEach(btn => {
        btn.addEventListener('click', () => {
            const level = btn.getAttribute('data-claim-level') || 'Preis';
            const prize = btn.getAttribute('data-claim-prize') || '';
            if (typeof window.openPrizeClaimModal === 'function') window.openPrizeClaimModal(level, prize, visited, total);
        });
    });

    const exportBtn = document.getElementById('pass-history-export');
    if (exportBtn) {
        exportBtn.addEventListener('click', () => {
            if (visitedRecords.length === 0) {
                showToast('Noch keine Check-ins vorhanden.', 'info');
                return;
            }

            const rows = [
                ['Station Nr.', 'Station', 'Check-in Zeitpunkt', 'Check-in ISO'].join(';'),
                ...visitedRecords.map(item => [
                    utils.toCsvValue(item.stationNumber),
                    utils.toCsvValue(item.stationName),
                    utils.toCsvValue(item.checkedAtLabel),
                    utils.toCsvValue(item.checkedAt || '')
                ].join(';'))
            ];

            const blob = new Blob([`\uFEFF${rows.join('\n')}`], { type: 'text/csv;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `lichterpass-checkins-${new Date().toISOString().slice(0, 10)}.csv`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
            showToast('Check-in Verlauf exportiert.', 'success');
        });
    }
};

window.openPrizeClaimModal = (level, prizeText, visited = 0, total = 0) => {
    if (state.config?.rewards?.enabled !== true) {
        showToast('Aktuell ist kein Gewinnspiel aktiv.', 'info');
        return;
    }
    if (!hasAcceptedPassParticipation()) {
        showToast('Für einen Preis musst du zuerst am Gewinnspiel teilnehmen.', 'info');
        window.openPassParticipationModal();
        return;
    }
    const existing = document.getElementById('prize-claim-modal');
    if (existing) existing.remove();
    const participant = getPassParticipant();
    const participantName = participant?.name || '';
    const participantEmail = participant?.email || '';

    const overlay = document.createElement('div');
    overlay.id = 'prize-claim-modal';
    overlay.className = 'fixed inset-0 z-[7000] flex items-center justify-center p-4';
    overlay.innerHTML = `
        <div class="absolute inset-0 bg-black/60 backdrop-blur-sm" data-close="1"></div>
        <div class="relative z-10 w-full max-w-md bg-white dark:bg-gray-800 dark:text-white rounded-2xl shadow-2xl p-6 border border-gray-200 dark:border-gray-700">
            <div class="flex items-start justify-between gap-3">
                <div>
                    <div class="text-xl font-extrabold">Preis anfordern</div>
                    <div class="text-sm text-gray-600 dark:text-gray-300 mt-1">${level} · ${visited}/${total} Stationen</div>
                </div>
                <button type="button" class="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 p-2 -mr-2 -mt-2" data-close="1">
                    <i class="ph ph-x text-2xl"></i>
                </button>
            </div>

            <div class="mt-4 p-3 rounded-xl bg-gray-50 dark:bg-gray-700/60 border border-gray-200 dark:border-gray-600 text-sm whitespace-pre-wrap" id="claim-prize-text"></div>

            <div class="mt-4 space-y-3">
                <input id="claim-name" class="w-full p-3 rounded-xl border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white text-sm" placeholder="Dein Name" autocomplete="name">
                <input id="claim-contact" class="w-full p-3 rounded-xl border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white text-sm" placeholder="E-Mail oder Telefonnummer" autocomplete="email">
                <textarea id="claim-note" class="w-full p-3 rounded-xl border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white text-sm h-20" placeholder="Hinweis zur Übergabe (optional)"></textarea>
            </div>

            <div class="text-xs text-gray-500 dark:text-gray-400 mt-3">
                Die Angaben werden per E-Mail an den Admin gesendet, damit die Übergabe organisiert werden kann.
            </div>

            <div class="mt-5 flex gap-2">
                <button type="button" class="flex-1 bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-gray-100 py-2.5 rounded-xl font-bold text-sm border border-gray-200 dark:border-gray-600" data-close="1">
                    Abbrechen
                </button>
                <button type="button" class="flex-1 bg-green-600 text-white py-2.5 rounded-xl font-bold text-sm" id="claim-submit">
                    Anfordern
                </button>
            </div>
        </div>
    `;

    document.body.appendChild(overlay);
    const prizeEl = document.getElementById('claim-prize-text');
    if (prizeEl) prizeEl.textContent = prizeText || level;
    const nameInput = document.getElementById('claim-name');
    const contactInput = document.getElementById('claim-contact');
    if (nameInput) nameInput.value = participantName;
    if (contactInput) contactInput.value = participantEmail;

    const close = () => overlay.remove();
    overlay.querySelectorAll('[data-close="1"]').forEach(btn => btn.addEventListener('click', close));

    const submitBtn = document.getElementById('claim-submit');
    if (submitBtn) {
        submitBtn.addEventListener('click', async () => {
            const name = (document.getElementById('claim-name')?.value || '').trim();
            const contact = (document.getElementById('claim-contact')?.value || '').trim();
            const note = (document.getElementById('claim-note')?.value || '').trim();
            if (!name || !contact) {
                showToast('Bitte Name und Kontakt angeben.', 'error');
                return;
            }

            submitBtn.disabled = true;
            submitBtn.textContent = 'Sende...';

            const claimId = `LP-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
            const visitedRecords = utils.getPassVisitedStationRecords(state.stations);

            const text = [
                `Anforderungs-ID: ${claimId}`,
                `Preisstufe: ${level}`,
                `Preis: ${prizeText || '-'}`,
                `Fortschritt: ${visited}/${total} Stationen`,
                `Name: ${name}`,
                `Kontakt: ${contact}`,
                `Hinweis: ${note || '-'}`,
                `Zeit: ${new Date().toLocaleString()}`,
                `App: ${state.appId || 'unknown'}`,
                '',
                'Besuchte Stationen:',
                getVisitedLines(visitedRecords)
            ].join('\n');
            const html = buildPrizeClaimEmailHtml({
                claimId,
                level,
                prizeText,
                visited,
                total,
                name,
                contact,
                note,
                appId: state.appId || 'unknown',
                visitedLines: getVisitedLineArray(visitedRecords)
            });

            try {
                await sendPassEmail(`Preisanforderung Lichternacht App: ${level}`, text, {
                    type: 'prize_claim',
                    claimId,
                    level,
                    name,
                    contact,
                    appId: state.appId || 'unknown'
                }, html);

                try {
                    localStorage.setItem(`prize_claimed_${String(level).toLowerCase()}`, 'true');
                } catch (e) { }
                close();
                showToast('Danke! Deine Preisanforderung wurde gesendet.', 'success');
            } catch (e) {
                console.error('Prize claim failed', e);
                submitBtn.disabled = false;
                submitBtn.textContent = 'Anfordern';
                showToast('Senden nicht möglich. Bitte später erneut versuchen.', 'error');
            }
        });
    }
};

function setTourFlag(key, value) {
    setPersistentFlag(key, value);
}

function getTourFlag(key) {
    return getPersistentFlag(key);
}

function setPersistentFlag(key, value) {
    try {
        localStorage.setItem(key, value);
    } catch (e) { }
    try {
        const maxAge = 60 * 60 * 24 * 365; // 1 year
        const secure = window.location.protocol === 'https:' ? '; Secure' : '';
        document.cookie = `${encodeURIComponent(key)}=${encodeURIComponent(value)}; Max-Age=${maxAge}; Path=/; SameSite=Lax${secure}`;
    } catch (e) { }
}

function getPersistentFlag(key) {
    let localValue = null;
    try {
        localValue = localStorage.getItem(key);
        if (localValue === 'true') return localValue;
    } catch (e) { }
    try {
        const needle = `${encodeURIComponent(key)}=`;
        const parts = (document.cookie || '').split(';').map(s => s.trim());
        const hit = parts.find(p => p.startsWith(needle));
        if (hit) return decodeURIComponent(hit.substring(needle.length));
    } catch (e) { }
    return localValue;
}

function clearPersistentFlag(key) {
    try {
        localStorage.removeItem(key);
    } catch (e) { }
    try {
        const secure = window.location.protocol === 'https:' ? '; Secure' : '';
        document.cookie = `${encodeURIComponent(key)}=; Max-Age=0; Path=/; SameSite=Lax${secure}`;
    } catch (e) { }
}

function hasAnyPersistentFlag(keys) {
    return keys.some(key => getPersistentFlag(key) === 'true');
}

function hasCompletedOnboarding() {
    if (hasAnyPersistentFlag(['onboarding_completed_v2', 'tutorial_seen', 'onboarding_dismissed'])) return true;
    try {
        return localStorage.getItem('gps_auto_resume_v1') === 'true' ||
            localStorage.getItem('gps_auto_resume_intent_v1') === 'true';
    } catch (e) {
        return false;
    }
}

function requestOnboardingLocation(onSuccess, onError) {
    let active = true;
    const finish = callback => {
        if (!active) return;
        active = false;
        window.clearTimeout(timer);
        callback();
    };
    const timer = window.setTimeout(() => finish(() => onError('Noch kein Standort gefunden. Versuche es draußen erneut oder fahre ohne Standort fort.')), 20000);
    locateUser(() => finish(onSuccess), {
        userInitiated: true,
        forceCenter: true,
        onError: error => finish(() => onError(error?.code === 1
            ? 'Standort blockiert. Erlaube ihn in den Website-Einstellungen deines Browsers oder fahre ohne Standort fort.'
            : 'Standort gerade nicht verfügbar. Du kannst es erneut versuchen oder ohne Standort fortfahren.'))
    }).catch(() => finish(() => onError('Standort gerade nicht verfügbar. Bitte erneut versuchen.')));
    return () => { active = false; window.clearTimeout(timer); };
}

function hideMiniTourPromptEl() {
    const el = document.getElementById('mini-tour-prompt');
    if (!el) return;
    el.classList.add('hidden');
    el.style.display = 'none';
}

window.startMiniTour = (force = false) => {
    const key = 'mini_tour_seen_v1';
    if (!force && getTourFlag(key) === 'true') return;

    const steps = [
        {
            tab: 'map',
            elId: 'map-locate-btn',
            title: 'Standort bestimmen',
            text: 'Mit Standort siehst du Entfernungen und kannst vor Ort einchecken.',
            action: 'location'
        },
        {
            elId: 'pass-progress',
            title: 'Lichter‑Pass',
            text: 'Vor Ort einchecken und Stationen sammeln – ohne Anmeldung.'
        },
        {
            elId: 'map-overview-route-btn',
            title: 'Rundweg planen',
            text: 'Stationen wählen, ab deinem GPS-Standort starten. Einchecken: 1 Stunde vor Beginn bis 3 Stunden nach Ende.'
        },
        {
            tab: 'list',
            elId: 'nav-list',
            title: 'Stationen',
            text: 'Hier kannst du suchen, filtern, Favoriten merken und nach Entfernung sortieren.'
        },
        {
            tab: 'events',
            elId: 'nav-events',
            title: 'Programm',
            text: 'Auftritte und Zeiten ansehen. „Zeigen“ öffnet den Ort auf der Karte.'
        },
        {
            elId: 'nav-events',
            title: 'Hinweise & Installation',
            text: 'Team-Hinweise erscheinen in der geöffneten App. 15-Minuten-Erinnerungen kannst du im Programm erlauben. Sie benötigen eine geöffnete App – auch nach der Installation.',
            action: getInstallGuidance().installed ? null : 'install'
        },
        {
            elId: 'theme-preference-btn',
            title: 'Deine Darstellung',
            text: 'Oben rechts wählst du Hell, Dunkel (Dark Mode) oder System. „System“ folgt der Einstellung deines Geräts.'
        }
    ];

    let idx = 0;
    let tooltip = null;
    let activeTarget = null;
    let onResize = null;
    let cancelLocation = null;

    const clearTargetHighlight = () => {
        if (activeTarget) {
            activeTarget.classList.remove('tour-target-pulse');
            activeTarget = null;
        }
    };

    const cleanup = () => {
        cancelLocation?.();
        clearTargetHighlight();
        if (tooltip) tooltip.remove();
        tooltip = null;
        if (onResize) {
            window.removeEventListener('resize', onResize);
            window.removeEventListener('orientationchange', onResize);
            onResize = null;
        }
    };

    const finish = () => {
        setTourFlag(key, 'true');
        setTourFlag('mini_tour_seen', 'true');
        // Once completed, never show prompt again
        setTourFlag('mini_tour_prompt_dismissed_v1', 'true');
        setTourFlag('mini_tour_prompt_dismissed', 'true');
        cleanup();
        window.dispatchEvent(new Event('lichternacht:onboarding-finished'));
    };

    const render = () => {
        cancelLocation?.();
        cancelLocation = null;
        const step = steps[idx];

        // Switch to required tab first (keeps tour working across sections)
        if (step.tab && window.switchTab) {
            // Only switch if target is currently not available
            const view = document.getElementById(`view-${step.tab}`);
            if (view?.classList.contains('hidden')) {
                window.switchTab(step.tab);
            }
        }

        const target = document.getElementById(step.elId);
        if (!target) {
            finish();
            return;
        }

        clearTargetHighlight();
        activeTarget = target;
        activeTarget.classList.add('tour-target-pulse');

        if (!tooltip) {
            tooltip = document.createElement('div');
            tooltip.className = 'tour-tooltip';
            tooltip.setAttribute('role', 'dialog');
            tooltip.setAttribute('aria-label', 'Kurze Einführung');
            document.body.appendChild(tooltip);
        }

        const isLast = idx === steps.length - 1;
        tooltip.innerHTML = `
            <div class="tour-title">${step.title} <span style="opacity:.75;font-weight:700">(${idx + 1}/${steps.length})</span></div>
            <div class="tour-text">${step.text}</div>
            <div class="tour-status text-xs" role="status"></div>
            ${step.action ? `<button class="tour-btn primary mt-2" type="button" id="tour-action">${step.action === 'location' ? 'Standort aktivieren' : 'App installieren · So geht’s'}</button>` : ''}
            <div class="tour-actions">
                <button class="tour-btn" type="button" id="tour-skip">Überspringen</button>
                <button class="tour-btn primary" type="button" id="tour-next">${isLast ? 'Fertig' : 'Weiter'}</button>
            </div>
        `;

        tooltip.querySelector('#tour-skip').onclick = finish;
        tooltip.querySelector('#tour-action')?.addEventListener('click', event => {
            if (step.action === 'install') {
                window.triggerPwaInstall();
                return;
            }
            const button = event.currentTarget;
            button.disabled = true;
            button.textContent = 'Standort wird gesucht …';
            cancelLocation = requestOnboardingLocation(() => {
                button.textContent = 'Standort aktiv';
                tooltip.querySelector('.tour-status').textContent = 'Du kannst jetzt weitergehen.';
            }, message => {
                button.disabled = false;
                button.textContent = 'Erneut versuchen';
                tooltip.querySelector('.tour-status').textContent = message;
            });
        });
        tooltip.querySelector('#tour-next').onclick = () => {
            if (isLast) finish();
            else {
                idx += 1;
                render();
            }
        };

        const positionTooltip = () => {
            const r = target.getBoundingClientRect();
            const pad = 10;

            // Measure tooltip after content has been injected
            const t = tooltip.getBoundingClientRect();

            // Prefer above-right of target (like a callout)
            let x = r.right;
            let y = r.top;

            // Place tooltip above the target if there's room, else below
            const preferAbove = (r.top - t.height - 12) > pad;
            y = preferAbove ? (r.top - 12) : (r.bottom + 12);

            // Align to the right edge of target, but keep within screen
            x = r.right;

            // Convert to top-left by subtracting tooltip size (anchor at top-right)
            let left = x - t.width;
            let top = y;
            if (preferAbove) top = y - t.height;

            // Clamp into viewport
            left = Math.min(window.innerWidth - pad - t.width, Math.max(pad, left));
            top = Math.min(window.innerHeight - pad - t.height, Math.max(pad, top));

            tooltip.style.left = `${left}px`;
            tooltip.style.top = `${top}px`;
            tooltip.style.transform = 'none';
        };

        // Initial position after layout
        requestAnimationFrame(positionTooltip);

        if (!onResize) {
            onResize = () => requestAnimationFrame(positionTooltip);
            window.addEventListener('resize', onResize);
            window.addEventListener('orientationchange', onResize);
        }
    };

    try {
        render();
    } catch (e) {
        cleanup();
    }
};

window.showMiniTourPrompt = () => {
    const seenKey = 'mini_tour_seen_v1';
    const dismissedKey = 'mini_tour_prompt_dismissed_v1';
    const seenKeys = [seenKey, 'mini_tour_seen'];
    const dismissedKeys = [dismissedKey, 'mini_tour_prompt_dismissed'];
    if (hasAnyPersistentFlag(seenKeys) || hasAnyPersistentFlag(dismissedKeys)) {
        hideMiniTourPromptEl();
        return;
    }

    const tutorialModal = document.getElementById('tutorial-modal');
    if (tutorialModal && !tutorialModal.classList.contains('hidden')) return;

    const el = document.getElementById('mini-tour-prompt');
    if (!el) return;
    el.classList.remove('hidden');
    el.style.display = ''; // CSS-independent

    // Robust binding (Safari + cached HTML edge cases)
    const startBtn = document.getElementById('mini-tour-start');
    const dismissBtn = document.getElementById('mini-tour-dismiss');
    if (startBtn) {
        startBtn.onclick = (e) => {
            try { e.stopPropagation(); } catch (err) { }
            window.startMiniTourFromPrompt();
        };
    }
    if (dismissBtn) {
        dismissBtn.onclick = (e) => {
            try { e.stopPropagation(); } catch (err) { }
            window.dismissMiniTourPrompt();
        };
    }
};

window.dismissMiniTourPrompt = () => {
    setTourFlag('mini_tour_prompt_dismissed_v1', 'true');
    setTourFlag('mini_tour_prompt_dismissed', 'true');
    const el = document.getElementById('mini-tour-prompt');
    if (el) {
        el.classList.add('hidden');
        el.style.display = 'none';
    }
};

window.startMiniTourFromPrompt = () => {
    const el = document.getElementById('mini-tour-prompt');
    if (el) {
        el.classList.add('hidden');
        el.style.display = 'none';
    }
    // Also hide prompt for this session so it doesn't reappear
    setTourFlag('mini_tour_prompt_dismissed_v1', 'true');
    setTourFlag('mini_tour_prompt_dismissed', 'true');
    if (window.startMiniTour) setTimeout(() => window.startMiniTour(true), 0);
};

// Safari safety: ensure prompt buttons work even if clicks are swallowed/stopped.
if (!window.__miniTourPromptHandlerBound) {
    window.__miniTourPromptHandlerBound = true;

    let lastHandledAt = 0;

    const handler = (e) => {
        const now = Date.now();
        if (now - lastHandledAt < 250) return;

        // Safari sometimes reports a text node as target; normalize to an Element
        let t = e.target;
        if (t && t.nodeType === 3) t = t.parentElement; // TEXT_NODE

        // Prefer composedPath() when available
        const path = (typeof e.composedPath === 'function') ? e.composedPath() : null;
        const pathEl = Array.isArray(path) ? path.find(n => n && n.nodeType === 1) : null;
        const base = (t && t.nodeType === 1) ? t : pathEl;

        const start = base?.closest?.('#mini-tour-start') || (Array.isArray(path) ? path.find(n => n && n.id === 'mini-tour-start') : null);
        const dismiss = base?.closest?.('#mini-tour-dismiss') || (Array.isArray(path) ? path.find(n => n && n.id === 'mini-tour-dismiss') : null);
        if (!start && !dismiss) return;

        lastHandledAt = now;

        try { e.preventDefault(); } catch (err) { }
        try { e.stopPropagation(); } catch (err) { }

        try {
            if (start) {
                window.startMiniTourFromPrompt();
            }
            if (dismiss) {
                window.dismissMiniTourPrompt();
            }
        } catch (err) {
            // ignore
        }
    };

    document.addEventListener('pointerdown', handler, true);
}

initPwaInstall(showToast);
initOfflineSync();
const startedWithoutNetwork = !navigator.onLine;
window.addEventListener('online', () => {
    if (startedWithoutNetwork && state.useLocalStorage) {
        window.location.reload();
        return;
    }
    refreshVisitorDataIfStale(0);
});
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshVisitorDataIfStale();
});
window.setInterval(() => refreshVisitorDataIfStale(), 60000);
window.triggerPwaInstall = () => triggerPwaInstall(showToast);

window.restartMiniTour = () => {
    clearPersistentFlag('mini_tour_seen_v1');
    clearPersistentFlag('mini_tour_seen');
    clearPersistentFlag('mini_tour_prompt_dismissed_v1');
    clearPersistentFlag('mini_tour_prompt_dismissed');

    if (window.showMiniTourPrompt) window.showMiniTourPrompt();
    showToast('Tour kann erneut gestartet werden.', 'info');
};

// Navigation Bindings (Robust)
window.switchTab = (tab) => {
    console.log("window.switchTab called", tab);
    switchTab(tab);
    if (tab === 'events') updateProgramNotificationButton();
};
window.appSwitchTab = window.switchTab; // Alias for safety

window.toggleDarkMode = () => {
    toggleDarkMode();
    updateMapTiles(document.documentElement.classList.contains('dark'));
};
window.toggleThemeMenu = toggleThemeMenu;
window.setThemePreference = (preference) => {
    setThemePreference(preference);
    updateMapTiles(document.documentElement.classList.contains('dark'));
};
window.addEventListener('app-theme-change', event => updateMapTiles(Boolean(event.detail?.isDark)));
window.toggleSatelliteView = toggleSatelliteView;
window.toggleOverviewRoute = toggleOverviewRoute;
window.startOverviewNavigation = startOverviewNavigation;
window.requestLocalPasswordReset = requestLocalPasswordReset;
window.skipOverviewNavigationStation = skipOverviewNavigationStation;
window.openRoutePlan = openRoutePlan;
window.openHelpModal = openHelpModal;
window.closeHelpModal = closeHelpModal;
window.saveStationChanges = saveStationChanges;
window.cancelStationEdit = cancelStationEdit;
window.deleteStation = deleteStation;
window.handleImageUpload = handleImageUpload;
window.handleEventImageUpload = handleEventImageUpload;
window.clearEventImage = clearEventImage;
window.editStation = editStation;
window.createEventForStation = createEventForStation;
window.openNewEvent = openNewEvent;
window.editEvent = editEvent;
window.applyStationToEvent = applyStationToEvent;
window.unlinkEventFromStation = unlinkEventFromStation;
window.clearStationImage = clearStationImage;
window.openEventModal = openEventModal;
window.closeEventModal = closeEventModal;
window.fillEventCoords = fillEventCoords;
window.fillStationCoords = fillStationCoords;
window.searchStationAddress = searchStationAddress;
window.startStationPicker = startStationPicker;
window.saveEventChanges = saveEventChanges;
window.deleteEvent = deleteEvent;
window.duplicateEvent = duplicateEvent;
window.shareStation = (id) => {
    const station = state.stations.find(item => item.id == id);
    recordAuditEvent('station_shared', { stationId: id, stationName: station?.name || '' });
    return shareStation(id);
};
window.filterStations = filterStations;
window.filterList = filterList;
window.locateUser = locateUser;
window.calculateRoute = calculateRoute;
window.clearRoute = clearRoute;
window.resetMap = resetMap;
window.refreshMapMarkers = refreshMapMarkers;
window.generateICS = generateICS;
window.updateCalendarButtons = updateCalendarButtons;
function resumeLocationWhenReady() {
    if (window.__appReady) void resumeGrantedLocation();
}
window.addEventListener('pageshow', resumeLocationWhenReady);
window.addEventListener('focus', resumeLocationWhenReady);
window.addEventListener('pagehide', pauseLocationTracking);
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') pauseLocationTracking();
    else resumeLocationWhenReady();
});
window.updateProgramOverview = updateProgramOverview;
window.addEventListener('focus', updateProgramOverview);
document.addEventListener('visibilitychange', updateProgramOverview);
window.addEventListener('focus', updateCalendarButtons);
document.addEventListener('visibilitychange', updateCalendarButtons);
window.searchAddress = searchAddress;
window.openBugReportModal = openBugReportModal;
window.submitBugReport = submitBugReport;
window.renderList = renderList;
window.renderTimeline = renderTimeline;
window.openProgramEvent = openProgramEvent;
window.renderFilterBar = renderFilterBar;
window.checkPlanningMode = checkPlanningMode;
window.closePlanningBanner = closePlanningBanner;
window.openStation = openStation;
window.startEventPicker = startEventPicker;
window.refreshStationList = refreshStationList;
window.updateStationDistances = updateStationDistances;
window.addNewTag = window.addNewTag; // Already on window from ui.js, but for completeness/clarity if we move to exports later.
// Actually ui.js assigns it to window.addNewTag.
// Let's just ensuring it's not overridden or lost.


let cancelOnboardingLocation = null;

window.completeOnboarding = (action = 'dismiss') => {
    cancelOnboardingLocation?.();
    cancelOnboardingLocation = null;
    const gpsButton = document.getElementById('onboarding-gps-enable');
    const gpsStatus = document.getElementById('onboarding-gps-status');
    gpsButton.disabled = false;
    gpsButton.removeAttribute('aria-busy');
    gpsButton.querySelector('span').textContent = 'Standort aktivieren';
    gpsButton.querySelector('i').className = 'ph-fill ph-crosshair';
    gpsStatus.textContent = '';
    if (action === 'location') {
        gpsButton.disabled = true;
        gpsButton.setAttribute('aria-busy', 'true');
        gpsButton.querySelector('span').textContent = 'Standort wird gesucht …';
        gpsButton.querySelector('i').className = 'ph ph-spinner animate-spin';
        cancelOnboardingLocation = requestOnboardingLocation(() => window.completeOnboarding('located'), message => {
            gpsButton.disabled = false;
            gpsButton.removeAttribute('aria-busy');
            gpsButton.querySelector('span').textContent = 'Erneut versuchen';
            gpsButton.querySelector('i').className = 'ph-fill ph-crosshair';
            gpsStatus.textContent = message;
        });
        return;
    }
    document.getElementById('tutorial-modal')?.classList.add('hidden');
    setPersistentFlag('onboarding_completed_v2', 'true');
    setPersistentFlag('tutorial_seen', 'true');
    setPersistentFlag('onboarding_dismissed', 'true');
    window.dismissVisitorStartCard();

    if (action !== 'tour') {
        setTourFlag('mini_tour_prompt_dismissed_v1', 'true');
        setTourFlag('mini_tour_prompt_dismissed', 'true');
    }

    retryVisitorStartCardSoon();

    if (action === 'located') {
        switchTab('map');
    }
    if (action === 'tour') {
        window.setTimeout(() => window.startMiniTour?.(true), 0);
    } else {
        window.dispatchEvent(new Event('lichternacht:onboarding-finished'));
    }
};

window.closeTutorial = () => {
    window.completeOnboarding('dismiss');
};

window.toggleAdminLogin = () => {
    if (state.isAdmin) {
        window.toggleAdminPanel();
        return;
    }
    const modal = document.getElementById('login-modal');
    const willClose = !modal.classList.contains('hidden');
    modal.classList.toggle('hidden');
    if (willClose) {
        const errorElement = document.getElementById('login-error');
        if (errorElement) {
            errorElement.textContent = '';
            errorElement.classList.add('hidden');
        }
    }
};

const injectedTrackingCodes = new Set();

function startTrackingIfConsented() {
    const hasConsent = (typeof window.hasTrackingConsent === 'function') ? window.hasTrackingConsent() : false;
    if (!hasConsent) return;

    // Tracking is loaded only from admin-configured trackingCode (stored outside the git repo).
    if (state.config && state.config.trackingCode) {
        injectTrackingCode(state.config.trackingCode);
    }
}

function initTrackingConsentUi() {
    const consentState = (typeof window.getTrackingConsentState === 'function')
        ? window.getTrackingConsentState()
        : null;

    const modal = document.getElementById('tracking-consent');
    if (!modal) return;

    const acceptBtn = document.getElementById('tracking-consent-accept');
    const declineBtn = document.getElementById('tracking-consent-decline');
    const closeBtn = document.getElementById('tracking-consent-close');

    const hide = () => {
        modal.classList.add('hidden');
        retryVisitorStartCardSoon();
    };
    const show = () => {
        const tutorial = document.getElementById('tutorial-modal');
        if (!hasCompletedOnboarding() || (tutorial && !tutorial.classList.contains('hidden')) || document.querySelector('.tour-tooltip')) {
            window.addEventListener('lichternacht:onboarding-finished', show, { once: true });
            return;
        }
        localStorage.setItem('station_activity_notice_v1', 'shown');
        document.getElementById('matomo-consent-choice').checked = window.hasTrackingConsent?.() === true;
        document.getElementById('station-activity-consent').checked = localStorage.getItem('station_activity_consent_v1') === 'granted';
        document.getElementById('checkin-diagnostics-consent').checked = localStorage.getItem('checkin_diagnostics_consent_v1') === 'granted';
        modal.querySelector('details').open = false;
        modal.classList.remove('hidden');
    };
    const saveChoices = (matomo, activity, diagnostics) => {
        const wasTracking = window.hasTrackingConsent?.() === true;
        window.setTrackingConsent?.(matomo);
        setStationActivityConsent(activity);
        setCheckinDiagnosticsConsent(diagnostics);
        hide();
        if (matomo) startTrackingIfConsented();
        else if (wasTracking) window.location.reload();
    };
    document.getElementById('tracking-consent-save').onclick = () => saveChoices(
        document.getElementById('matomo-consent-choice').checked,
        document.getElementById('station-activity-consent').checked,
        document.getElementById('checkin-diagnostics-consent').checked
    );

    // Allow opening the cookie banner from other pages/links.
    window.openCookieBanner = show;
    window.closeCookieBanner = hide;

    if (acceptBtn) {
        acceptBtn.onclick = () => {
            saveChoices(true, true, true);
        };
    }
    if (declineBtn) {
        declineBtn.onclick = () => {
            saveChoices(false, false, false);
        };
    }
    if (closeBtn) closeBtn.onclick = () => hide();

    // Help modal buttons (allow changing later)
    const allowSettingsBtn = document.getElementById('tracking-settings-allow');
    const denySettingsBtn = document.getElementById('tracking-settings-deny');
    if (allowSettingsBtn) {
        allowSettingsBtn.onclick = () => {
            if (typeof window.setTrackingConsent === 'function') window.setTrackingConsent(true);
            showToast('Tracking erlaubt', 'success');
            startTrackingIfConsented();
        };
    }
    if (denySettingsBtn) {
        denySettingsBtn.onclick = () => {
            if (typeof window.setTrackingConsent === 'function') window.setTrackingConsent(false);
            showToast('Tracking abgelehnt', 'info');
        };
    }

    // Show banner only on first visit / no decision yet.
    // Also allow deep-linking via ?cookies=1 (to change consent later).
    try {
        const params = new URLSearchParams(window.location.search || '');
        if (params.get('cookies') === '1') {
            show();
            params.delete('cookies');
            const newQuery = params.toString();
            const newUrl = window.location.pathname + (newQuery ? `?${newQuery}` : '') + window.location.hash;
            history.replaceState(null, '', newUrl);
            return;
        }
    } catch (e) { }
    if (consentState === null) show();
}

function initFastTooltips() {
    let tooltip = document.getElementById('fast-tooltip');
    if (!tooltip) {
        tooltip = document.createElement('div');
        tooltip.id = 'fast-tooltip';
        tooltip.setAttribute('role', 'tooltip');
        document.body.appendChild(tooltip);
    }

    document.querySelectorAll('[title]').forEach(el => {
        const text = el.getAttribute('title');
        if (!text) return;
        el.dataset.fastTooltip = text;
        el.removeAttribute('title');
        if (!el.getAttribute('aria-label')) el.setAttribute('aria-label', text);
        el.classList.add('fast-tooltip-trigger');
    });

    let activeEl = null;
    let hideTimer = null;

    const showTooltip = (el) => {
        const text = el?.dataset?.fastTooltip;
        if (!text) return;
        activeEl = el;
        clearTimeout(hideTimer);
        tooltip.textContent = text;
        tooltip.classList.add('show');

        const rect = el.getBoundingClientRect();
        const margin = 10;
        const width = tooltip.offsetWidth || 240;
        const height = tooltip.offsetHeight || 40;
        const left = Math.min(Math.max(rect.left + rect.width / 2 - width / 2, margin), window.innerWidth - width - margin);
        const top = rect.top - height - 8 > margin ? rect.top - height - 8 : rect.bottom + 8;

        tooltip.style.left = `${left}px`;
        tooltip.style.top = `${Math.min(top, window.innerHeight - height - margin)}px`;
    };

    const hideTooltip = (el) => {
        if (el && activeEl && el !== activeEl) return;
        hideTimer = setTimeout(() => {
            tooltip.classList.remove('show');
            activeEl = null;
        }, 80);
    };

    document.addEventListener('pointerover', (event) => {
        const el = event.target.closest?.('[data-fast-tooltip]');
        if (el) showTooltip(el);
    });
    document.addEventListener('pointerout', (event) => {
        const el = event.target.closest?.('[data-fast-tooltip]');
        if (el) hideTooltip(el);
    });
    document.addEventListener('pointerup', (event) => {
        if (event.pointerType !== 'touch') return;
        const el = event.target.closest?.('[data-fast-tooltip]');
        if (!el) return;
        showTooltip(el);
        clearTimeout(hideTimer);
        hideTimer = setTimeout(() => hideTooltip(el), 2200);
    });
    document.addEventListener('focusin', (event) => {
        const el = event.target.closest?.('[data-fast-tooltip]');
        if (el) showTooltip(el);
    });
    document.addEventListener('focusout', (event) => {
        const el = event.target.closest?.('[data-fast-tooltip]');
        if (el) hideTooltip(el);
    });
    window.addEventListener('scroll', () => hideTooltip(), true);
}

const initializeApp = async () => {
    window.__appStartupPhase = 'configuration';
    initFastTooltips();
    initStationModalSwipe();

    // Try to load config.js dynamically to avoid 404 console spam if missing
    try {
        await new Promise(resolve => {
            const script = document.createElement('script');
            script.src = `config.js?v=${APP_VERSION}`;
            const timer = setTimeout(() => { script.remove(); resolve(); }, 5000);
            script.onload = script.onerror = () => { clearTimeout(timer); resolve(); };
            document.body.appendChild(script);
        });
    } catch (e) { console.log('Config load skipped'); }

    // Load Favorites
    try {
        const savedFavs = JSON.parse(localStorage.getItem('favorites') || '[]');
        state.favorites = new Set(Array.isArray(savedFavs) ? savedFavs : []);
    } catch {
        state.favorites = new Set();
    }

    initializeThemePreference();
    // Search
    const searchInput = document.getElementById('search-input');
    if (searchInput) {
        searchInput.addEventListener('input', (e) => filterStations(e.target.value));
    }

    const visitorClose = document.getElementById('visitor-start-close');
    if (visitorClose) visitorClose.addEventListener('click', window.dismissVisitorStartCard);
    const visitorLocation = document.getElementById('visitor-start-location');
    if (visitorLocation) visitorLocation.addEventListener('click', () => {
        window.dismissVisitorStartCard();
        switchTab('map');
        locateUser(null, { userInitiated: true });
    });

    // Tracking consent UI (mobile bottom sheet)
    initTrackingConsentUi();

    // Check for upcoming events every minute
    setInterval(checkUpcomingEvents, 60000);
    checkUpcomingEvents(); // Initial check
    updateHeaderCountdown();
    setInterval(updateHeaderCountdown, 60000);
    updateProgramNotificationButton();
    setInterval(remindPrizeClaimAfterEvent, 60000);
    setTimeout(remindPrizeClaimAfterEvent, 1500);

    // Init
    window.__appStartupPhase = 'map';
    initMap();
    hydrateVisitorDataCache();
    resumeGrantedLocation();
    updatePassProgress(); // FIX: Show correct pass progress on load

    // Tutorial Check
    if (!hasCompletedOnboarding()) {
        document.getElementById('tutorial-modal').classList.remove('hidden');
        document.getElementById('onboarding-gps-enable').focus();
    }
    document.addEventListener('keydown', event => {
        const tutorial = document.getElementById('tutorial-modal');
        if (tutorial.classList.contains('hidden')) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            window.closeTutorial();
        } else if (event.key === 'Tab') {
            const buttons = [...tutorial.querySelectorAll('button:not(:disabled)')];
            const first = buttons[0];
            const last = buttons[buttons.length - 1];
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        }
    });

    // Init Firebase
    window.__appStartupPhase = 'authentication';
    const fbReady = await initFirebase();
    window.__appStartupPhase = 'data';

    if (fbReady) {
        state.useLocalStorage = false;

        // Ensure active user counter is visible immediately in online mode
        const userCountEl = document.getElementById('user-count');
        if (userCountEl) {
            userCountEl.classList.remove('hidden');
            userCountEl.classList.add('flex');
        }

        // 1. Set Default App ID
        state.appId = (typeof __app_id !== 'undefined' && __app_id) ? __app_id : 'lichternacht';
        console.log("Using Initial App ID:", state.appId);
        
        // 2. Sync Config (might override App ID)
        await syncGlobalConfig();
        flushOfflineActions();
        console.log("Using Final App ID:", state.appId);

        // 3. Init Listeners
        initPresence();
        initAuthListener(); // Loads data on auth state change
        initBroadcastListener();
    } else {
        // Offline / No Config
        state.useLocalStorage = true;
        document.getElementById('status-indicator').innerText = "Lokal";

        // Fallback: show badge even without Firebase (only this device)
        const userCountEl = document.getElementById('user-count');
        if (userCountEl) {
            const span = userCountEl.querySelector('span');
            if (span) span.innerText = '1';
            userCountEl.classList.remove('hidden');
            userCountEl.classList.add('flex');
            userCountEl.title = 'Aktive Nutzer: nur dieses Gerät (Offline)';
        }
        await loadData();
    }

    initStationActivity();
    initCheckinDiagnostics();
    bindProgramPush();
    window.addEventListener('program-push-status', updateProgramNotificationButton);
    void initProgramPush();
    // Tracking: only load after explicit user consent.
    if (typeof window.hasTrackingConsent === 'function' && window.hasTrackingConsent()) {
        startTrackingIfConsented();
    } else if (state.config && state.config.trackingCode) {
        console.log("Tracking code configured, but consent missing. Not injecting.");
    }

    // Standortfreigaben nur nach einer bewussten Benutzeraktion anfordern.
    // Das verhindert, dass mobile Browser eine automatische Anfrage blockieren.

    // Offer mini-tour (user decides)
    setTimeout(() => {
        if (window.showMiniTourPrompt) window.showMiniTourPrompt();
    }, 900);

    // Deep links from help.html
    try {
        const params = new URLSearchParams(window.location.search || '');
        if (params.get('tour') === '1') {
            params.delete('tour');
            const nextQuery = params.toString();
            const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash || ''}`;
            window.history.replaceState({}, '', nextUrl);
            setTimeout(() => {
                if (window.startMiniTour) window.startMiniTour(true);
            }, 1200);
        }
        if (params.get('bug') === '1' || params.get('feedback') === '1') {
            params.delete('bug');
            params.delete('feedback');
            const nextQuery = params.toString();
            const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash || ''}`;
            window.history.replaceState({}, '', nextUrl);
            setTimeout(() => {
                if (window.openBugReportModal) window.openBugReportModal();
            }, 900);
        }
        if (params.get('admin') === '1') {
            window.pendingAdminOpen = true;
            setTimeout(() => {
                if (window.requestAdminPage) window.requestAdminPage();
            }, 900);
        }
    } catch (e) { }

    window.__appReady = true;
    window.__appStartupPhase = 'ready';
    window.dispatchEvent(new Event('lichternacht:ready'));

    // Defensive: if flags already set, ensure prompt is not visible
    try {
        const seen = getTourFlag('mini_tour_seen_v1');
        const dismissed = hasAnyPersistentFlag(['mini_tour_prompt_dismissed_v1', 'mini_tour_prompt_dismissed']);
        if (seen === 'true' || dismissed) {
            hideMiniTourPromptEl();
        }
    } catch (e) { }
};

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeApp, { once: true });
} else {
    initializeApp();
}

function injectTrackingCode(codeHtml) {
    if (!codeHtml || !window.hasTrackingConsent?.() || injectedTrackingCodes.has(codeHtml)) return;
    injectedTrackingCodes.add(codeHtml);
    console.log("Injecting Tracking Code...");
    
    // Create a dummy container to parse the HTML
    const div = document.createElement('div');
    div.innerHTML = codeHtml;
    
    // Extract script tags
    const scripts = div.getElementsByTagName('script');
    
    Array.from(scripts).forEach(script => {
        const newScript = document.createElement('script');
        
        // Copy attributes
        Array.from(script.attributes).forEach(attr => {
            newScript.setAttribute(attr.name, attr.value);
        });
        
        // Copy content
        if (script.innerHTML) {
            newScript.innerHTML = script.innerHTML;
        }
        
        document.head.appendChild(newScript);
    });
}

function showTeamMessage(text) {
    let dialog = document.getElementById('team-message-dialog');
    if (!dialog) {
        dialog = document.createElement('dialog');
        dialog.id = 'team-message-dialog';
        dialog.className = 'team-message-dialog';
        dialog.setAttribute('aria-labelledby', 'team-message-title');
        dialog.setAttribute('aria-describedby', 'team-message-text');
        dialog.innerHTML = `<div class="team-message-icon" aria-hidden="true">✦</div>
            <h2 id="team-message-title">Nachricht vom Team</h2>
            <p id="team-message-text"></p>
            <form method="dialog"><button autofocus>Verstanden</button></form>`;
        document.body.appendChild(dialog);
    }
    dialog.querySelector('#team-message-text').textContent = String(text || '');
    if (!dialog.open) dialog.showModal();
}

function initBroadcastListener() {
    const { doc, onSnapshot } = state.fb;

    onSnapshot(doc(state.db, 'artifacts', state.appId, 'public', 'broadcast'), (snap) => {
        const btn = document.getElementById('notification-btn');
        const badge = btn.querySelector('span');

        if (snap.exists()) {
            const data = snap.data();
            state.lastBroadcast = data; // Store globally

            const lastSeen = Number(localStorage.getItem('last_broadcast_seen') || 0);
            const fourHoursAgo = Date.now() - (1000 * 60 * 60 * 4);

            // Show Bell if recent message exists
            if (data.timestamp > fourHoursAgo) {
                btn.classList.remove('hidden');

                // Show/Hide Red Dot based on seen status
                if (data.timestamp > lastSeen) {
                    badge.classList.remove('hidden');
                } else {
                    badge.classList.add('hidden');
                }
            } else {
                btn.classList.add('hidden');
            }

            // Auto-Popup if NEW and recent
            if (data.timestamp > lastSeen && data.timestamp > fourHoursAgo) {
                localStorage.setItem('last_broadcast_seen', data.timestamp);
                showTeamMessage(data.text);
            }
        } else {
            // Document deleted -> Hide Bell
            state.lastBroadcast = null;
            if (btn) btn.classList.add('hidden');
        }
    });
}

window.showLastBroadcast = () => {
    if (state.lastBroadcast) {
        // Mark as seen
        localStorage.setItem('last_broadcast_seen', state.lastBroadcast.timestamp);

        // Hide red dot
        const btn = document.getElementById('notification-btn');
        const badge = btn.querySelector('span');
        if (badge) badge.classList.add('hidden');

        showTeamMessage(state.lastBroadcast.text);
    }
};

function checkUpcomingEvents() {
    if (isProgramPushActive()) return;
    if (!state.events) return;
    const now = new Date();
    const currentHours = now.getHours();
    const currentMinutes = now.getMinutes();
    const currentTimeVal = currentHours * 60 + currentMinutes;

    function parseEventDateKeyCompat(input) {
        const raw = String(input || '').trim();
        if (!raw) return null;
        const datePart = raw.split(/\s+/)[0];

        const de = datePart.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
        if (de) {
            const day = String(de[1]).padStart(2, '0');
            const month = String(de[2]).padStart(2, '0');
            const year = de[3];
            return `${year}-${month}-${day}`;
        }

        const compact = datePart.match(/^(\d{4})(\d{2})(\d{2})$/);
        if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;

        const iso = datePart.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;

        return null;
    }

    const configuredKey = parseEventDateKeyCompat(state.downloads && state.downloads.icsDate);
    if (!configuredKey) return;
    const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    if (todayKey !== configuredKey) return;

    state.events.forEach(e => {
        const [h, m] = e.time.split(':').map(Number);
        const eventTimeVal = h * 60 + m;

        // Check if event starts in exactly 15 minutes
        // We use a small window (14-16 min) to be safe with the interval
        const diff = eventTimeVal - currentTimeVal;

        if (diff === 15) {
            sendLocalNotification(`Gleich geht's los: ${e.title}`, `In 15 Minuten bei: ${e.loc}`);
        }
    });
}

function updateProgramNotificationButton() {
    document.getElementById('program-install-hint')?.classList.toggle('hidden', getInstallGuidance().installed);
    const button = document.getElementById('program-notification-opt-in');
    if (!button) return;
    const canAsk = !isProgramPushActive() && 'Notification' in window && Notification.permission === 'default';
    button.classList.toggle('hidden', !canAsk);
}

window.requestProgramNotifications = async () => {
    if (!("Notification" in window)) {
        showToast('Benachrichtigungen werden von diesem Browser nicht unterstützt.', 'info');
        return;
    }
    if (Notification.permission === 'granted') {
        showToast('Programmerinnerungen sind bereits aktiviert.', 'success');
        updateProgramNotificationButton();
        return;
    }
    if (Notification.permission === 'denied') {
        showToast('Benachrichtigungen sind im Browser blockiert und können dort wieder erlaubt werden.', 'info');
        updateProgramNotificationButton();
        return;
    }

    try {
        const permission = await Notification.requestPermission();
        showToast(permission === 'granted'
            ? 'Programmerinnerungen sind aktiviert.'
            : 'Programmerinnerungen bleiben deaktiviert.', permission === 'granted' ? 'success' : 'info');
    } catch (e) {
        showToast('Benachrichtigungen konnten nicht aktiviert werden.', 'error');
    }
    updateProgramNotificationButton();
};

function sendLocalNotification(title, body) {
    if ("Notification" in window && Notification.permission === "granted") {
        new Notification(title, {
            body: body,
            icon: './icon.png',
            badge: './icon.png'
        });
    } else {
        // Fallback: Toast inside app if open
        showToast(title, 'info');
    }
}
