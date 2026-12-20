import { expect, test } from '@playwright/test';

const visitor = { uid: 'startup-visitor', isAnonymous: true, isAdmin: false };
const trackingCode = '<script>window.__trackingRuns = (window.__trackingRuns || 0) + 1;</script>';

async function localData(page) {
    await page.route('**/api/local-data**', route => {
        const query = new URL(route.request().url()).searchParams;
        return route.fulfill({ json: query.has('collection') ? { ok: true, records: [], count: 1 } : { ok: true, appId: 'startup-test', stations: [{ id: 1, name: 'Museum', lat: 49.158, lng: 10.552 }], events: [], config: { trackingCode } } });
    });
    await page.route('**/api/local-auth/**', route => route.fulfill({ json: { ok: true, enabled: true, user: visitor } }));
}

test('startup recovers transient session and push reads and injects tracking once only after consent', async ({ page }) => {
    await localData(page);
    let sessions = 0;
    let configs = 0;
    await page.route('**/api/local-auth/session', route => ++sessions === 1 ? route.abort('failed') : route.fulfill({ json: { ok: true, enabled: true, user: visitor } }));
    await page.route('**/api/program-push/config', route => ++configs === 1 ? route.abort('failed') : route.fulfill({ json: { available: false, publicKey: null } }));
    await page.goto('/index.html');
    await page.waitForFunction(() => window.__appReady === true);
    await expect.poll(() => page.evaluate(() => window.state.localAuth)).toBe(true);
    await expect.poll(() => configs).toBe(2);
    expect(sessions).toBe(2);
    expect(await page.evaluate(() => window.__trackingRuns || 0)).toBe(0);
    await page.evaluate(() => {
        document.getElementById('matomo-consent-choice').checked = true;
        document.getElementById('tracking-consent-save').click();
        document.getElementById('tracking-consent-save').click();
    });
    expect(await page.evaluate(() => window.__trackingRuns)).toBe(1);
    await page.evaluate(async () => {
        const push = await import(`/js/program-push.js?v=${window.APP_VERSION}`);
        await Promise.all([push.initProgramPush(), push.initProgramPush()]);
    });
    expect(configs).toBe(2);
});

test('persistent local session failures remain bounded without switching auth providers', async ({ page }) => {
    const external = [];
    let sessions = 0;
    page.on('request', request => { if (/firebasejs|identitytoolkit\.googleapis/.test(request.url())) external.push(request.url()); });
    await page.route('**/api/local-auth/session', route => { sessions++; return route.abort('failed'); });
    await page.goto('/index.html');
    await page.waitForFunction(() => window.__appReady === true);
    expect(sessions).toBe(2);
    expect(external).toEqual([]);
    expect(await page.evaluate(() => window.state.useLocalStorage)).toBe(true);
});

test('road shield style filters handle null lengths on initial load and theme changes', async ({ page }) => {
    const warnings = [];
    page.on('console', message => { if (/Expected value to be of type number/.test(message.text())) warnings.push(message.text()); });
    await page.route('https://tiles.openfreemap.org/styles/*', route => route.fulfill({ json: {
        version: 8,
        sources: { streets: { type: 'geojson', data: { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { ref_length: null }, geometry: { type: 'LineString', coordinates: [[10.551, 49.158], [10.553, 49.158]] } }] } } },
        layers: ['highway-shield-non-us', 'highway-shield-us-interstate', 'road_shield_us'].map(id => ({ id, type: 'line', source: 'streets', filter: ['all', ['<=', ['get', 'ref_length'], 6]], paint: { 'line-color': '#444' } }))
    } }));
    await page.goto('/index.html');
    await page.waitForFunction(() => window.state.map?.getStyle()?.layers?.some(layer => layer.id === 'highway-shield-non-us'));
    const numericFilter = () => page.evaluate(() => window.state.map.getStyle().layers.find(layer => layer.id === 'highway-shield-non-us').filter[1][1]);
    expect(await numericFilter()).toEqual(['to-number', ['coalesce', ['get', 'ref_length'], 7], 7]);
    await page.evaluate(() => window.setThemePreference('dark'));
    await page.waitForFunction(() => window.state.map?.isStyleLoaded());
    expect(await numericFilter()).toEqual(['to-number', ['coalesce', ['get', 'ref_length'], 7], 7]);
    expect(warnings).toEqual([]);
});
