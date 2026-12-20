import { state } from './state.js';
import { showToast } from './utils.js?v=1.4.352';
import { loadData } from './data.js?v=1.4.352';
import { refreshMapMarkers } from './maplibre-map.js?v=1.4.352';
import { renderTimeline } from './ui.js?v=1.4.352';
import { attachServiceError, describeServiceError } from './service-errors.js?v=1.4.352';

function setLoginError(message = '') {
    const errorElement = document.getElementById('login-error');
    if (!errorElement) return;
    errorElement.textContent = message;
    errorElement.classList.toggle('hidden', !message);
}

async function waitForAuth(timeoutMs = 8000) {
    const isReady = () => state.fb && typeof state.fb.signInWithEmailAndPassword === 'function';
    if (isReady()) return true;

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && !window.__appReady) {
        await new Promise(resolve => setTimeout(resolve, 100));
        if (isReady()) return true;
    }
    return isReady();
}

export async function performLogin() {
    const email = document.getElementById('admin-email').value;
    const pass = document.getElementById('admin-pass').value;

    setLoginError();
    if (!email || !pass) {
        setLoginError('Bitte E-Mail und Passwort eingeben.');
        return;
    }

    if (!await waitForAuth()) {
        // Local-dev fallback: allow enabling admin mode without Firebase so you can test station creation.
        // This is intentionally limited to localhost environments.
        const isLocalhost = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
        if (isLocalhost && !state.authInitializationError) {
            state.useLocalStorage = true;
            setAdminState(true);
            const modal = document.getElementById('login-modal');
            if (modal) modal.classList.add('hidden');
            showToast('Lokaler Entwicklungsmodus aktiviert (ohne Server-Synchronisierung)', 'info');
            if (window.pendingAdminOpen && window.toggleAdminPanel) {
                window.pendingAdminOpen = false;
                window.toggleAdminPanel();
            }
            return;
        }

        const diagnostic = state.authInitializationError || describeServiceError({ code: 'auth/not-ready' }, { service: 'Anmeldedienst' });
        setLoginError(diagnostic.message);
        console.error(diagnostic.message, diagnostic);
        return;
    }

    try {
        await state.fb.signInWithEmailAndPassword(state.auth, email, pass);

        const modal = document.getElementById('login-modal');
        if (modal) {
            modal.classList.add('hidden');
            setLoginError();
        } else {
            console.error('Anmeldung bestätigt, aber der Anmeldedialog wurde im Dokument nicht gefunden. Bitte die Seite neu laden.');
        }

        showToast('Erfolgreich angemeldet', 'success');
    } catch (e) {
        const diagnostic = describeServiceError(e, { service: state.localAuth ? 'Lokaler Anmeldedienst' : 'Anmeldedienst', endpoint: state.localAuth ? '/api/local-auth/login' : '' });
        console.error(diagnostic.message, diagnostic);
        setLoginError(diagnostic.message);
    }
}

export async function logoutAdmin() {
    try {
        if (!state.fb || typeof state.fb.signOut !== 'function') {
            setAdminState(false);
            showToast('Abgemeldet', 'info');
            return;
        }
        await state.fb.signOut(state.auth);
        showToast('Abgemeldet', 'info');
    } catch (e) {
        console.error(e);
        showToast('Abmelden fehlgeschlagen. Bitte Verbindung prüfen und erneut versuchen.', 'error');
    }
}

export async function createNewUser(email, pass) {
    const message = state.localAuth ? `Neuen Admin ${email} anlegen? Deine Anmeldung bleibt bestehen.` : `Achtung: Das Erstellen eines neuen Benutzers (${email}) loggt dich sofort als dieser Benutzer ein. Du verlierst temporär den Admin-Zugriff. Fortfahren?`;
    if (!confirm(message)) return;

    if (!state.fb || typeof state.fb.createUserWithEmailAndPassword !== 'function') {
        showToast('Benutzerverwaltung nicht verfügbar: Der Anmeldedienst ist noch nicht bereit. Bitte Verbindung prüfen und die Seite neu laden.', 'error');
        return;
    }

    try {
        await state.fb.createUserWithEmailAndPassword(state.auth, email, pass);
        showToast(state.localAuth ? `Admin ${email} erstellt` : `Benutzer ${email} erstellt und eingeloggt`, 'success');
        // Admin state will automatically update via onAuthStateChanged
    } catch (e) {
        console.error("Create User Error:", e);
        showToast('Fehler: ' + e.message, 'error');
    }
}

export function setAdminState(admin) {
    state.isAdmin = admin;
    if (!admin) state.mapEditMode = false;
    if (admin) resetLogoutTimer();
    else stopLogoutTimer();
    const adminOnlineDot = document.getElementById('admin-online-dot');
    if (state.isAdmin) {
        document.body.classList.add('admin-mode');
        document.getElementById('admin-bar').classList.remove('hidden');
        document.getElementById('lock-icon').classList.replace('ph-lock-key', 'ph-lock-key-open');
        document.getElementById('lock-icon').classList.add('text-green-500');
        adminOnlineDot?.classList.remove('hidden');
    } else {
        if (window.closeAdminPage) window.closeAdminPage();
        document.body.classList.remove('admin-mode');
        document.getElementById('admin-bar').classList.add('hidden');
        document.getElementById('lock-icon').classList.replace('ph-lock-key-open', 'ph-lock-key');
        document.getElementById('lock-icon').classList.remove('text-green-500');
        adminOnlineDot?.classList.add('hidden');
    }
    if (window.updateAdminUiAvailability) window.updateAdminUiAvailability();
    refreshMapMarkers();
    renderTimeline();
}

export function initAuthListener() {
    const btn = document.getElementById('status-indicator');

    if (!state.fb || typeof state.fb.onAuthStateChanged !== 'function') {
        enableOfflineMode(btn);
        return;
    }

    state.fb.onAuthStateChanged(state.auth, async (user) => {
        if (user) {
            // Anonymous users are always allowed (read-only usually)
            if (user.isAnonymous) {
                console.log("User is anonymous");
                setAdminState(false);
                btn.innerText = "Online";
                btn.classList.replace('text-gray-500', 'text-green-500');
                await loadData();
                return;
            }

            // Authenticated Users (Admins)
            if (state.localBackend) {
                try {
                    const response = await fetch('./api/local-admin', { headers: { Authorization: `Bearer ${await user.getIdToken()}` }, cache: 'no-store' });
                    const result = await response.json();
                    if (!response.ok) throw attachServiceError(new Error('Admin-Prüfung abgelehnt'), '/api/local-admin', response.status);
                    if (!result.isAdmin) {
                        const error = new Error('Keine lokale Admin-Berechtigung');
                        error.code = 'auth/permission-denied';
                        throw error;
                    }
                    setAdminState(true);
                    btn.innerText = 'Admin';
                    await loadData();
                    if (window.pendingAdminOpen && window.toggleAdminPanel) {
                        window.pendingAdminOpen = false;
                        window.toggleAdminPanel();
                    }
                } catch (error) {
                    setAdminState(false);
                    const diagnostic = describeServiceError(error, { service: 'Lokale Admin-Prüfung', endpoint: '/api/local-admin' });
                    console.error(diagnostic.message, diagnostic);
                    showToast(diagnostic.message, 'error');
                }
                return;
            }
            const { doc, getDoc, setDoc, serverTimestamp } = state.fb;
            const userRef = doc(state.db, 'artifacts', state.appId, 'public', 'data', 'users', user.uid);
            const globalAdminRef = doc(state.db, 'globalAdmins', user.uid);
            
            try {
                const [userSnap, globalAdminSnap] = await Promise.all([
                    getDoc(userRef),
                    getDoc(globalAdminRef)
                ]);
                
                if (globalAdminSnap.exists() || userSnap.exists()) {
                    // Valid User -> Update Metadata
                    await setDoc(userRef, {
                        email: user.email,
                        lastSeen: serverTimestamp(),
                        uid: user.uid
                    }, { merge: true });

                    console.log(`User ${user.email} logged in.`);
                    setAdminState(true);
                    
                    btn.innerText = "Admin";
                    btn.classList.replace('text-gray-500', 'text-green-500');
                    showToast(`Hallo ${user.email}!`, 'success');
                    await loadData();
                    if (window.pendingAdminOpen && window.toggleAdminPanel) {
                        window.pendingAdminOpen = false;
                        window.toggleAdminPanel();
                    }
                } else {
                    // Invalid User (Not in Firestore whitelist)
                    console.warn("User not found in whitelist. Logging out.");
                    await state.fb.signOut(state.auth);
                    showToast("Zugriff verweigert (Nicht autorisiert)", 'error');
                }
            } catch (e) {
                console.error("Auth Check Error", e);
                setAdminState(false);
                await state.fb.signOut(state.auth);
                showToast("Admin-Berechtigung konnte nicht geprüft werden.", 'error');
            }

        } else {
            // No user, reset admin state immediately
            setAdminState(false);

            // Sign in anonymously
            state.fb.signInAnonymously(state.auth).catch(e => {
                console.error("Anon Auth Error", e);
                enableOfflineMode(btn);
            });
        }
    });
}

const ADMIN_IDLE_TIMEOUT_MS = 60 * 60 * 1000;
let logoutTimer = null;
let lastAdminActivityAt = 0;

function stopLogoutTimer() {
    if (logoutTimer) clearTimeout(logoutTimer);
    logoutTimer = null;
    lastAdminActivityAt = 0;
}

function scheduleLogoutCheck() {
    if (!state.isAdmin || !lastAdminActivityAt) return;
    if (logoutTimer) clearTimeout(logoutTimer);

    const remaining = Math.max(0, ADMIN_IDLE_TIMEOUT_MS - (Date.now() - lastAdminActivityAt));
    logoutTimer = setTimeout(() => {
        if (!state.isAdmin) return;
        if (Date.now() - lastAdminActivityAt < ADMIN_IDLE_TIMEOUT_MS) {
            scheduleLogoutCheck();
            return;
        }
        console.log("Auto-logout due to inactivity");
        logoutAdmin();
        alert("Du wurdest automatisch ausgeloggt (60 Min. Inaktivität).");
    }, remaining);
}

function resetLogoutTimer() {
    if (!state.isAdmin) return;
    lastAdminActivityAt = Date.now();
    scheduleLogoutCheck();
}

['click', 'pointerdown', 'mousemove', 'keydown', 'input', 'change', 'wheel', 'touchstart', 'focusin'].forEach(eventName => {
    document.addEventListener(eventName, resetLogoutTimer, { passive: true });
});

document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') resetLogoutTimer();
});

function enableOfflineMode(btn) {
    state.useLocalStorage = true;
    btn.innerText = "Lokal";
    btn.title = "Daten werden nur im Browser gespeichert";
    showToast('Lokal-Modus (kein Server)', 'info');

    if (window.updateAdminUiAvailability) window.updateAdminUiAvailability();

    const userCountEl = document.getElementById('user-count');
    if (userCountEl) {
        const span = userCountEl.querySelector('span');
        if (span) span.innerText = '1';
        userCountEl.classList.remove('hidden');
        userCountEl.classList.add('flex');
        userCountEl.title = 'Aktive Nutzer: nur dieses Gerät (Offline)';
    }
    loadData();
}
