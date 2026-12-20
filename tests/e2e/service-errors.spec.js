import { expect, test } from '@playwright/test';

async function localData(page) {
    await page.route('**/api/local-data**', route => {
        const query = new URL(route.request().url()).searchParams;
        return route.fulfill({ json: query.has('collection') ? { ok: true, records: [], count: 1 } : { ok: true, appId: 'errors-test', stations: [{ id: 1, name: 'Museum', lat: 49.158, lng: 10.552 }], events: [], config: {} } });
    });
    await page.route('**/api/local-auth/**', route => route.fulfill({ json: { ok: true, enabled: true, user: { uid: 'visitor', isAnonymous: true, isAdmin: false } } }));
}

async function showLogin(page) {
    await page.evaluate(() => document.getElementById('login-modal').classList.remove('hidden'));
    await page.locator('#admin-email').fill('admin@example.test');
    await page.locator('#admin-pass').fill('test-secret-password');
}

test('failed local initialization is explained consistently in console and login without development admin bypass', async ({ page }) => {
    const messages = [];
    page.on('console', message => { if (message.type() === 'error') messages.push(message.text()); });
    await page.route('**/api/local-auth/session', route => route.abort('failed'));
    await page.goto('/index.html');
    await page.waitForFunction(() => window.__appReady === true);
    await showLogin(page);
    await page.getByRole('button', { name: 'Login', exact: true }).click();
    await expect(page.locator('#login-error')).toContainText('Lokaler Anmeldedienst');
    await expect(page.locator('#login-error')).toContainText('Keine Verbindung zur API');
    expect(await page.evaluate(() => window.state.isAdmin)).toBe(false);
    expect(await page.evaluate(() => window.state.authInitializationError.endpoint)).toBe('/api/local-auth/session');
    expect(messages.some(message => /Lokaler Anmeldedienst/.test(message))).toBe(true);
    expect(messages.some(message => /Firebase auth functions missing|test-secret-password/.test(message))).toBe(false);
});

test('login distinguishes wrong credentials, access rejection, overload and gateway errors', async ({ page }) => {
    await localData(page);
    let status = 401;
    let attempts = 0;
    await page.route('**/api/local-auth/login', route => {
        attempts++;
        return route.fulfill({ status, json: { ok: false, error: 'Interne Meldung, nicht für die Anzeige' } });
    });
    await page.goto('/index.html');
    await page.waitForFunction(() => window.__appReady === true);
    await showLogin(page);
    for (const [nextStatus, fragment] of [[401, 'E-Mail oder Passwort ist nicht korrekt.'], [403, 'Zugriff abgelehnt (HTTP 403)'], [429, 'Zu viele Anfragen'], [503, 'Serverfehler (HTTP 503)']]) {
        status = nextStatus;
        await page.getByRole('button', { name: 'Login', exact: true }).click();
        await expect(page.locator('#login-error')).toContainText(fragment);
        await expect(page.locator('#login-modal')).toBeVisible();
    }
    expect(attempts).toBe(4);
    await expect(page.locator('#admin-pass')).toHaveValue('test-secret-password');
});

test('local data errors identify the endpoint and HTTP status while retaining cached stations', async ({ page }) => {
    const warnings = [];
    page.on('console', message => { if (message.type() === 'warning') warnings.push(message.text()); });
    await localData(page);
    await page.goto('/index.html');
    await page.waitForFunction(() => window.__appReady === true && window.state.stations.some(station => station.name === 'Museum'));
    await page.route('**/api/local-data**', route => route.fulfill({ status: 403, json: { error: 'Denied' } }));
    await page.evaluate(async () => {
        const data = await import(`/js/data.js?v=${window.APP_VERSION}`);
        await data.loadData({ silent: true });
    });
    expect(warnings.some(message => /Lokaler Datendienst: Zugriff abgelehnt \(HTTP 403\)/.test(message))).toBe(true);
    expect(warnings.some(message => /Firestore load failed|CORS\/Offline/.test(message))).toBe(false);
    expect(await page.evaluate(() => window.state.stations.some(station => station.name === 'Museum'))).toBe(true);
});
