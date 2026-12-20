export function attachServiceError(error, endpoint, status) {
    const wrapped = new Error(error?.message || 'Anfrage fehlgeschlagen');
    wrapped.name = error?.name || 'Error';
    wrapped.code = error?.code;
    wrapped.endpoint = error?.endpoint || endpoint;
    wrapped.status = status || error?.status;
    return wrapped;
}

export function describeServiceError(error, { service = 'Dienst', endpoint = '', offline = globalThis.navigator?.onLine === false } = {}) {
    let path = '';
    try {
        const candidate = new URL(error?.endpoint || endpoint, 'https://local.invalid/').pathname;
        if (/^\/api\/[a-zA-Z0-9/_-]+$/.test(candidate)) path = candidate;
    } catch {}
    const status = Number.isInteger(Number(error?.status)) && Number(error.status) >= 100 && Number(error.status) <= 599 ? Number(error.status) : null;
    const cause = ['Error', 'TypeError', 'SyntaxError', 'AbortError', 'TimeoutError', 'NetworkError'].includes(error?.name) ? error.name : 'Error';
    let kind = 'unavailable';
    let message;
    if (error?.code === 'auth/invalid-credential') {
        kind = 'invalid-credential';
        message = 'E-Mail oder Passwort ist nicht korrekt.';
    } else if (error?.code === 'auth/permission-denied') {
        kind = 'permission-denied';
        message = `${service}: Dieses Konto hat keine Admin-Berechtigung.`;
    } else if (status === 401) {
        kind = 'session-required';
        message = `${service}: Die Sitzung fehlt oder ist abgelaufen. Bitte erneut anmelden.`;
    } else if (status === 403) {
        kind = 'access-denied';
        message = `${service}: Zugriff abgelehnt (HTTP 403). Bitte Berechtigung und Server-/Proxy-Freigabe prüfen.`;
    } else if (status === 404) {
        kind = 'not-found';
        message = `${service}: API-Endpunkt nicht gefunden (HTTP 404). Bitte Server-/Proxy-Konfiguration prüfen.`;
    } else if (status === 429) {
        kind = 'rate-limited';
        message = `${service}: Zu viele Anfragen. Bitte etwas warten und erneut versuchen.`;
    } else if (status) {
        kind = 'http';
        message = `${service}: ${status >= 500 ? 'Serverfehler' : 'Anfrage abgelehnt'} (HTTP ${status}). Bitte erneut versuchen; bei Wiederholung den Server prüfen.`;
    } else if (cause === 'SyntaxError' || error?.code === 'invalid-response') {
        kind = 'invalid-response';
        message = `${service}: Ungültige Serverantwort statt der erwarteten API-Daten. Bitte Server-/Proxy-Konfiguration prüfen.`;
    } else if (offline) {
        kind = 'offline';
        message = `${service}: Der Browser ist offline. Bitte Verbindung herstellen und erneut versuchen.`;
    } else if (cause === 'TimeoutError') {
        kind = 'timeout';
        message = `${service}: Zeitüberschreitung. Bitte Verbindung und Erreichbarkeit des Servers prüfen und erneut versuchen.`;
    } else if (cause === 'AbortError') {
        kind = 'aborted';
        message = `${service}: Anfrage abgebrochen, möglicherweise durch ein Zeitlimit oder Seitenwechsel. Bitte erneut versuchen.`;
    } else if (cause === 'NetworkError' || error?.code === 'auth/network-request-failed' || (cause === 'TypeError' && /load failed|failed to fetch|network|fetch.*failed/i.test(String(error?.message || '')))) {
        kind = 'network';
        message = `${service}: Keine Verbindung zur API. Bitte Netzwerk und Erreichbarkeit der App-Domain prüfen. Die genaue Ursache ist im Browser nicht erkennbar.`;
    } else if (error?.code === 'auth/not-ready') {
        kind = 'not-ready';
        message = `${service} ist noch nicht bereit. Bitte die Seite neu laden und erneut versuchen.`;
    } else message = `${service} ist derzeit nicht verfügbar. Bitte erneut versuchen; bei Wiederholung Verbindung und Server prüfen.`;
    return { service, kind, message, endpoint: path, status, cause };
}
