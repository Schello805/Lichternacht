import { expect, test } from '@playwright/test';

const metrics = { ok: true, cpu: { loadPercent: 12.3, count: 4, load1: 0.4 }, memory: { usedPercent: 20, total: 1000, available: 800 }, disk: { free: 500, total: 1000, usedPercent: 50 }, images: { count: 10, bytes: 1000 }, service: { uptimeSeconds: 100, processRss: 1000 } };

async function prepare(page, pendingAudience = false) {
    await page.route('**/api/local-auth/**', route => route.fulfill({ json: { ok: true, enabled: true, user: { uid: 'metrics-admin', email: 'admin@example.test', isAnonymous: false, isAdmin: true } } }));
    await page.route('**/api/local-admin', route => route.fulfill({ json: { ok: true, isAdmin: true } }));
    await page.route('**/api/local-data**', route => {
        const query = new URL(route.request().url()).searchParams;
        return route.fulfill({ json: query.has('collection') ? { ok: true, records: [], count: 1 } : { ok: true, appId: 'metrics-test', stations: [], events: [], config: {} } });
    });
    await page.goto('/index.html');
    await page.waitForFunction(() => window.__appReady === true);
    await expect.poll(() => page.evaluate(() => window.state.isAdmin)).toBe(true);
    await page.evaluate(async pending => {
        const state = window.state;
        state.isAdmin = true;
        state.auth = { currentUser: { getIdToken: async () => 'test' } };
        state.useLocalStorage = !pending;
        state.localBackend = true;
        state.db = {};
        if (pending) state.fb = { collection: () => ({}), query: () => ({}), where: () => ({}), getCountFromServer: () => new Promise(() => {}) };
        document.getElementById('admin-panel').classList.remove('hidden');
        window.__metricsAdmin = await import(`/js/admin.js?v=${window.APP_VERSION}`);
    }, pendingAudience);
}

test('system status does not wait for audience counts and retains last valid values after failures', async ({ page }) => {
    let requests = 0;
    let fail = false;
    await page.route('**/api/system-metrics', route => {
        requests++;
        return fail ? route.abort('failed') : route.fulfill({ json: metrics });
    });
    await prepare(page, true);
    await page.clock.install();
    await page.evaluate(() => window.__metricsAdmin.loadSystemMetrics());
    await expect(page.locator('#admin-system-metrics')).toContainText('12.3 %');
    fail = true;
    await page.evaluate(() => window.__metricsAdmin.loadSystemMetrics());
    await expect(page.locator('#admin-system-metrics')).toContainText('12.3 %');
    await expect(page.locator('#admin-system-updated')).toContainText('möglicherweise veraltet');
    await page.clock.runFor(29000);
    expect(requests).toBe(2);
    await page.evaluate(() => window.__metricsAdmin.closeAdminPanel());
    await page.clock.runFor(90000);
    expect(requests).toBe(2);
});

test('a hanging status request times out and releases the refresh lock', async ({ page }) => {
    let stall = true;
    await page.route('**/api/system-metrics', route => stall ? undefined : route.fulfill({ json: metrics }));
    await prepare(page);
    await page.clock.install();
    await page.evaluate(() => { window.__metricsPending = window.__metricsAdmin.loadSystemMetrics(); });
    await expect(page.locator('#admin-system-metrics')).toHaveAttribute('aria-busy', 'true');
    await page.clock.runFor(10001);
    await expect(page.locator('#admin-system-metrics')).not.toHaveAttribute('aria-busy');
    await expect(page.locator('#admin-system-metrics')).toContainText('Nicht verfügbar');
    stall = false;
    await page.evaluate(() => window.__metricsPending);
    expect(await page.evaluate(() => ({ admin: window.state.isAdmin, hidden: document.hidden, panel: document.getElementById('admin-panel').classList.contains('hidden'), auth: Boolean(window.state.auth?.currentUser) }))).toEqual({ admin: true, hidden: false, panel: false, auth: true });
    await page.route('**/api/system-metrics', route => route.fulfill({ json: metrics }));
    await page.evaluate(() => window.__metricsAdmin.loadSystemMetrics());
    await expect(page.locator('#admin-system-metrics')).toContainText('12.3 %');
});
