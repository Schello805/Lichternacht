import { expect, test } from '@playwright/test';

const photo = { src: '/downloads/impressions/full.webp', thumb: '/downloads/impressions/thumb.webp', caption: 'Lichter und Begegnungen' };

async function openSavedPublicView(page) {
    await expect(page.locator('#public-view-row')).toBeVisible();
    const href = await page.locator('#public-view').getAttribute('href');
    await page.goto(new URL(href, page.url()).href);
}

async function createVideo(page, width = 32, height = 32) {
    return page.evaluate(async ({ width, height }) => {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const stream = canvas.captureStream(10);
        const recorder = new MediaRecorder(stream, { mimeType: 'video/webm' });
        const chunks = [];
        const done = new Promise(resolve => {
            recorder.ondataavailable = event => chunks.push(event.data);
            recorder.onstop = async () => resolve(Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer())));
        });
        recorder.start();
        const context = canvas.getContext('2d');
        context.fillStyle = '#192337';
        context.fillRect(0, 0, width, height);
        context.fillStyle = '#c58a27';
        context.fillRect(width / 4, height / 4, width / 2, height / 2);
        const poster = canvas.toDataURL('image/png').split(',')[1];
        await new Promise(resolve => setTimeout(resolve, 300));
        recorder.stop();
        const bytes = await done;
        stream.getTracks().forEach(track => track.stop());
        return { bytes, poster };
    }, { width, height });
}

async function setup(page, admin = false) {
    const preview = await page.evaluate(() => {
        const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 480;
        const context = canvas.getContext('2d');
        const gradient = context.createLinearGradient(0, 0, 640, 480);
        gradient.addColorStop(0, '#192337'); gradient.addColorStop(1, '#c58a27');
        context.fillStyle = gradient; context.fillRect(0, 0, 640, 480);
        return canvas.toDataURL('image/png').split(',')[1];
    });
    const albums = { '2026': { text: 'Ein Abend voller Lichter. <script>kein HTML</script>', published: false, photos: [photo] } };
    let uploads = 0;
    await page.route('**/api/local-admin', route => route.fulfill({ json: { isAdmin: admin } }));
    await page.route('**/api/impressions*', route => {
        const year = new URL(route.request().url()).searchParams.get('year');
        return route.fulfill({ json: { years: Object.keys(albums).filter(key => albums[key].published).sort().reverse(), album: albums[year]?.published ? albums[year] : null } });
    });
    await page.route('**/api/local-data*', route => {
        if (route.request().method() === 'POST') {
            if (!admin) return route.fulfill({ status: 403, json: { error: 'Nicht angemeldet' } });
            const data = route.request().postDataJSON();
            if (data.action === 'delete') delete albums[data.id];
            else albums[data.id] = data.data;
            return route.fulfill({ json: { ok: true } });
        }
        const year = new URL(route.request().url()).searchParams.get('id');
        return route.fulfill({ json: { records: albums[year] ? [{ id: year, data: albums[year] }] : [] } });
    });
    await page.route('**/api/impression-image', route => {
        expect(route.request().headers()['content-type']).toBe('image/webp');
        return route.fulfill({ json: { url: `/downloads/impressions/upload-${++uploads}.webp` } });
    });
    await page.route('**/downloads/impressions/*', route => route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from(preview, 'base64') }));
    return albums;
}

test('public gallery isolates years, escapes text and loads large photos only on demand', async ({ page }) => {
    const albums = await setup(page);
    albums['2026'].published = true;
    albums['2025'] = { text: 'Vorjahr', published: true, photos: [] };
    albums['2024'] = { text: 'Geheimer Entwurf', published: false, photos: [] };
    const requests = [];
    page.on('request', request => requests.push(request.url()));
    await page.goto('/impressionen.html?year=2026');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Impressionen aus der Lichternacht 2026');
    await expect(page.locator('#story')).toContainText('<script>kein HTML</script>');
    await expect(page.locator('#story script')).toHaveCount(0);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://lichternacht-bechhofen.de/impressionen.html?year=2026');
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'index,follow');
    await expect(page.locator('#years a')).toHaveText(['2026', '2025']);
    await expect(page.locator('#photos img')).toHaveAttribute('loading', 'lazy');
    expect(requests.some(url => url.includes('/full.webp'))).toBe(false);
    expect(requests.some(url => /maplibre|main\.js|firebase/.test(url))).toBe(false);
    await page.getByRole('button', { name: 'Foto öffnen: Lichter und Begegnungen' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.locator('#large-photo')).toHaveAttribute('src', photo.src);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).not.toBeVisible();
    for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        const typography = await page.locator('h1').evaluate(heading => {
            const style = getComputedStyle(heading);
            return { family: style.fontFamily, size: parseFloat(style.fontSize), weight: style.fontWeight };
        });
        expect(typography.family).toContain('Lato');
        expect(typography.family).not.toContain('Cinzel');
        expect(typography.size).toBeLessThanOrEqual(40);
        expect(typography.weight).toBe('700');
        await page.screenshot({ path: `/tmp/impressions-${width}.png`, fullPage: true });
    }
    expect(requests.some(url => /\/vendor\/fonts\/cinzel-/.test(url))).toBe(false);
    await page.getByRole('link', { name: '2025', exact: true }).click();
    await expect(page.locator('#story')).toHaveText('Vorjahr');
});

test('admin can publish drafts upload compressed photos caption reorder remove and delete an album', async ({ page }) => {
    await setup(page, true);
    await page.goto('/impressionen.html?admin=1');
    await expect(page.locator('#editor')).toBeVisible();
    await page.getByLabel('Rückblick', { exact: true }).fill('Unser Rückblick');
    await page.getByLabel('Öffentlich anzeigen', { exact: true }).check();
    await page.locator('#save').click();
    await expect(page.locator('#editor-status')).toHaveText('Gespeichert und veröffentlicht.');
    await expect(page.locator('#text')).toHaveText('Unser Rückblick');
    await expect(page.locator('#album')).toBeHidden();
    const png = await page.evaluate(async () => {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 2;
        return canvas.toDataURL('image/png').split(',')[1];
    });
    await page.locator('#upload').setInputFiles({ name: 'foto.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    await expect(page.locator('#editor-status')).toContainText('Medien vorbereitet');
    await page.getByLabel('Bildbeschreibung 2', { exact: true }).fill('Neues Bild');
    await page.getByRole('button', { name: 'Nach vorne: Foto 2', exact: true }).click();
    await expect(page.getByLabel('Bildbeschreibung 1', { exact: true })).toHaveValue('Neues Bild');
    await page.locator('#save').click();
    await expect(page.locator('#editor-status')).toHaveText('Gespeichert und veröffentlicht.');
    await page.getByRole('button', { name: 'Entfernen: Foto 1', exact: true }).click();
    await page.locator('#save').click();
    await expect(page.locator('#edit-photos figure')).toHaveCount(1);
    page.on('dialog', dialog => dialog.accept());
    await page.locator('#delete').click();
    await expect(page.locator('#editor-status')).toHaveText('Jahresrückblick gelöscht.');
    await expect(page.locator('#album')).toBeHidden();
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex,follow');
});

for (const [orientation, width, height] of [['portrait', 640, 1120], ['landscape', 1120, 640]]) test(`inline video preserves ${orientation} without loading before the click or opening a modal`, async ({ page }) => {
    const albums = await setup(page);
    const clip = await createVideo(page, width, height);
    albums['2026'].published = true;
    albums['2026'].photos = [{ kind: 'video', src: '/downloads/impressions/clip.webm', thumb: photo.thumb, caption: 'Unser Film' }];
    await page.route('**/downloads/impressions/clip.webm', route => route.fulfill({ contentType: 'video/webm', body: Buffer.from(clip.bytes) }));
    await page.route('**/downloads/impressions/thumb.webp', route => route.fulfill({ contentType: 'image/png', body: Buffer.from(clip.poster, 'base64') }));
    const requests = [];
    page.on('request', request => requests.push(request.url()));
    await page.goto('/impressionen.html?year=2026');
    await expect(page.getByRole('button', { name: 'Video abspielen: Unser Film' })).toBeVisible();
    expect(requests.some(url => url.endsWith('/clip.webm'))).toBe(false);
    await expect(page.locator('#photos video')).toHaveCount(0);
    expect(await page.locator('.video-poster').evaluate(image => getComputedStyle(image).objectFit)).toBe('contain');
    await page.getByRole('button', { name: 'Video abspielen: Unser Film' }).click();
    const player = page.locator('#photos video.impression-video');
    await expect(player).toBeVisible();
    await expect(player).toHaveAttribute('src', '/downloads/impressions/clip.webm');
    await expect(player).toHaveAttribute('preload', 'none');
    await expect(page.locator('#lightbox')).not.toBeVisible();
    await expect.poll(() => player.evaluate(video => video.videoWidth)).toBe(width);
    expect(await player.evaluate(video => video.controls && video.playsInline && !video.autoplay)).toBe(true);
    for (const viewportWidth of [390, 1280]) {
        await page.setViewportSize({ width: viewportWidth, height: 844 });
        const box = await player.boundingBox();
        expect(Math.abs(box.width / box.height - width / height)).toBeLessThan(0.02);
        expect(box.height).toBeLessThanOrEqual(844 * 0.7 + 1);
        expect(box.x + box.width).toBeLessThanOrEqual(viewportWidth + 1);
        await page.screenshot({ path: `/tmp/impressions-video-${orientation}-${viewportWidth}.png`, fullPage: true });
    }
});

test('admin uploads a video with a generated thumbnail and preserves its type', async ({ page }) => {
    const albums = await setup(page, true);
    let uploaded = false;
    await page.route('**/api/impression-video', async route => {
        expect(route.request().headers()['content-type']).toBe('video/webm');
        expect(route.request().postDataBuffer().length).toBeGreaterThan(0);
        uploaded = true;
        await route.fulfill({ json: { url: '/downloads/impressions/movie.webm' } });
    });
    await page.goto('/impressionen.html?admin=1');
    await expect(page.locator('#editor')).toBeVisible();
    const clip = await createVideo(page);
    await page.locator('#upload').setInputFiles({ name: 'movie.webm', mimeType: 'video/webm', buffer: Buffer.from(clip.bytes) });
    await expect(page.locator('#editor-status')).toContainText('Medien vorbereitet');
    expect(uploaded).toBe(true);
    await page.locator('#save').click();
    await expect(page.locator('#editor-status')).toContainText('Entwurf gespeichert');
    expect(albums['2026'].photos[1]).toMatchObject({ kind: 'video', src: '/downloads/impressions/movie.webm', thumb: '/downloads/impressions/upload-1.webp' });
});

test('starting another inline video pauses the previous player', async ({ page }) => {
    const albums = await setup(page);
    const clip = await createVideo(page);
    albums['2026'].published = true;
    albums['2026'].photos = ['Erster Film', 'Zweiter Film'].map((caption, index) => ({ kind: 'video', src: `/downloads/impressions/clip-${index}.webm`, thumb: photo.thumb, caption }));
    await page.route('**/downloads/impressions/clip-*.webm', route => route.fulfill({ contentType: 'video/webm', body: Buffer.from(clip.bytes) }));
    await page.goto('/impressionen.html?year=2026');
    await page.getByRole('button', { name: 'Video abspielen: Erster Film' }).click();
    const first = page.locator('#photos video').first();
    await first.evaluate(async player => { player.loop = true; await player.play(); });
    expect(await first.evaluate(player => player.paused)).toBe(false);
    await page.getByRole('button', { name: 'Video abspielen: Zweiter Film' }).click();
    await expect.poll(() => first.evaluate(player => player.paused)).toBe(true);
    await expect(page.locator('#photos video')).toHaveCount(2);
    await expect(page.locator('#lightbox')).not.toBeVisible();
});

test('an unavailable inline video shows a useful message without opening a modal', async ({ page }) => {
    const albums = await setup(page);
    albums['2026'].published = true;
    albums['2026'].photos = [{ kind: 'video', src: '/downloads/impressions/missing.mp4', thumb: photo.thumb, caption: 'Nicht erreichbar' }];
    await page.route('**/downloads/impressions/missing.mp4', route => route.fulfill({ status: 404, body: '' }));
    await page.goto('/impressionen.html?year=2026');
    await page.getByRole('button', { name: 'Video abspielen: Nicht erreichbar' }).click();
    await expect(page.locator('#photos .video-status')).toContainText('Video nicht verfügbar');
    await expect(page.locator('#lightbox')).not.toBeVisible();
});

test('non-admin gets no editor and no draft', async ({ page }) => {
    await setup(page);
    await page.goto('/impressionen.html?admin=1');
    await expect(page.locator('#status')).toContainText('Bitte zuerst');
    await expect(page.locator('#editor')).toBeHidden();
    await expect(page.locator('#album')).toBeHidden();
});

test('a failed save preserves edits and allows a deliberate retry', async ({ page }) => {
    await setup(page, true);
    let fail = true;
    await page.route('**/api/local-data', route => fail
        ? route.fulfill({ status: 503, json: { error: 'Speicherung fehlgeschlagen.' } })
        : route.fallback());
    await page.goto('/impressionen.html?admin=1');
    await expect(page.locator('#editor')).toBeVisible();
    await page.getByLabel('Rückblick', { exact: true }).fill('Nicht verlieren');
    await page.locator('#save').click();
    await expect(page.locator('#editor-status')).toContainText('Änderungen sind noch nicht gespeichert');
    await expect(page.getByLabel('Rückblick', { exact: true })).toHaveText('Nicht verlieren');
    await expect(page.locator('#save')).toBeEnabled();
    fail = false;
    await page.locator('#save').click();
    await expect(page.locator('#editor-status')).toHaveText('Entwurf gespeichert. Öffentlich nicht sichtbar.');
    await expect(page.locator('#album')).toBeHidden();
});

test('core app startup requests neither gallery data nor gallery code or photos', async ({ page }) => {
    const requests = [];
    page.on('request', request => requests.push(request.url()));
    await page.route('**/config.js*', route => route.fulfill({ contentType: 'text/javascript', body: `var __firebase_config = '{"apiKey":""}'; var __app_id = 'e2e-test';` }));
    await page.goto('/index.html');
    await page.waitForFunction(() => window.__appReady === true);
    expect(requests.filter(url => /\/api\/impressions|\/downloads\/impressions|\/js\/impression(?:s|-text|-image|-editor)\.js|\/css\/impressions\.css/.test(url))).toEqual([]);
});

test('photo upload works when the browser cannot encode WebP', async ({ page }) => {
    const albums = await setup(page, true);
    await page.addInitScript(() => {
        const encode = HTMLCanvasElement.prototype.toBlob;
        HTMLCanvasElement.prototype.toBlob = function(callback, type, quality) {
            return encode.call(this, callback, type === 'image/webp' ? 'image/png' : type, quality);
        };
    });
    let uploads = 0;
    await page.route('**/api/impression-image', route => {
        expect(route.request().headers()['content-type']).toBe('image/jpeg');
        const bytes = route.request().postDataBuffer();
        expect([...bytes.subarray(0, 3)]).toEqual([255, 216, 255]);
        expect(bytes.length).toBeLessThanOrEqual(2 * 1024 * 1024);
        return route.fulfill({ json: { url: `/downloads/impressions/fallback-${++uploads}.jpg` } });
    });
    await page.goto('/impressionen.html?admin=1');
    await expect(page.locator('#editor')).toBeVisible();
    const png = await page.evaluate(() => {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 10;
        return canvas.toDataURL('image/png').split(',')[1];
    });
    await page.locator('#upload').setInputFiles({ name: 'safari.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    await expect(page.locator('#editor-status')).toContainText('Medien vorbereitet');
    expect(uploads).toBe(2);
    await expect(page.locator('#edit-photos figure')).toHaveCount(2);
    await page.locator('#published').check();
    await page.locator('#save').click();
    await expect(page.locator('#editor-status')).toContainText('Gespeichert und veröffentlicht');
    expect(albums['2026'].photos[1]).toMatchObject({ src: '/downloads/impressions/fallback-2.jpg', thumb: '/downloads/impressions/fallback-1.jpg' });
    await openSavedPublicView(page);
    await expect(page.locator('#photos img').last()).toHaveAttribute('src', '/downloads/impressions/fallback-1.jpg');
    await page.locator('#photos button').last().click();
    await expect(page.locator('#large-photo')).toHaveAttribute('src', '/downloads/impressions/fallback-2.jpg');
});

test('batch uploads reveal each finished file immediately before the next completes', async ({ page }) => {
    const albums = await setup(page, true);
    let uploads = 0;
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    await page.route('**/api/impression-image', async route => {
        const index = ++uploads;
        if (index === 3) await pending;
        await route.fulfill({ json: { url: `/downloads/impressions/batch-${index}.webp` } });
    });
    await page.goto('/impressionen.html?admin=1');
    await expect(page.locator('#editor')).toBeVisible();
    const png = await page.evaluate(() => {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 2;
        return canvas.toDataURL('image/png').split(',')[1];
    });
    const buffer = Buffer.from(png, 'base64');
    await expect(page.locator('#upload')).toHaveAttribute('multiple', '');
    await page.locator('#upload').setInputFiles([{ name: 'eins.png', mimeType: 'image/png', buffer }, { name: 'zwei.png', mimeType: 'image/png', buffer }]);
    try {
        await expect(page.locator('#editor-status')).toContainText('Datei 2 von 2');
        await expect(page.locator('#edit-photos figure')).toHaveCount(2);
        await expect(page.locator('#media-count')).toContainText('2 von 60');
        await expect(page.locator('#save')).toBeDisabled();
    } finally { release(); }
    await expect(page.locator('#editor-status')).toContainText('Medien vorbereitet');
    await expect(page.locator('#edit-photos figure')).toHaveCount(3);
    await expect(page.locator('#save')).toBeEnabled();
    await page.locator('#save').click();
    await expect(page.locator('#editor-status')).toContainText('Entwurf gespeichert');
    expect(albums['2026'].photos).toHaveLength(3);
});

test('one visual editor formats directly, preserves nested styles and publishes them', async ({ page }) => {
    const albums = await setup(page, true);
    await page.goto('/impressionen.html?admin=1');
    await expect(page.locator('#editor')).toBeVisible();
    await page.locator('#text').fill('Unser Abend');
    const selectText = async () => page.locator('#text').evaluate(editor => {
        editor.focus();
        const range = document.createRange();
        range.selectNodeContents(editor);
        const selection = document.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
    });
    await selectText();
    await page.getByRole('button', { name: 'Fett', exact: true }).click();
    await expect(page.locator('#text :is(b,strong)')).toHaveText('Unser Abend');
    await selectText();
    await page.getByRole('button', { name: 'Kursiv', exact: true }).click();
    await expect(page.locator('#text :is(b,strong) :is(i,em), #text :is(i,em) :is(b,strong)')).toHaveText('Unser Abend');
    await selectText();
    await page.getByRole('button', { name: 'Überschrift', exact: true }).click();
    await expect(page.locator('#text h2')).toHaveText('Unser Abend');
    await expect(page.locator('#text-preview')).toHaveCount(0);
    await page.locator('#published').check();
    await page.locator('#save').click();
    await expect(page.locator('#editor-status')).toContainText('Gespeichert und veröffentlicht');
    expect(albums['2026'].textFormat).toBe('richtext');
    await openSavedPublicView(page);
    await expect(page.locator('#story h2 strong em, #story h2 em strong')).toHaveText('Unser Abend');
    await expect(page.locator('#story img')).toHaveCount(0);
    await page.goto('/impressionen.html?admin=1&year=2026');
    await expect(page.locator('#text h2')).toHaveText('Unser Abend');
});

test('visual editor opens existing Markdown and pastes external HTML only as text', async ({ page }) => {
    const albums = await setup(page, true);
    albums['2026'].text = '## Rückblick\n\n**Danke**\n\n- Musik\n- Lichter';
    albums['2026'].textFormat = 'markdown';
    await page.goto('/impressionen.html?admin=1');
    await expect(page.locator('#text h2')).toHaveText('Rückblick');
    await expect(page.locator('#text strong')).toHaveText('Danke');
    await expect(page.locator('#text li')).toHaveText(['Musik', 'Lichter']);
    await page.locator('#text').evaluate(editor => {
        editor.focus();
        const range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(false);
        const selection = document.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', '<img src=x onerror=alert(1)>');
        clipboardData.setData('text/html', '<img src=x onerror=alert(1)>');
        editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    });
    await expect(page.locator('#text img')).toHaveCount(0);
    await expect(page.locator('#text')).toContainText('<img src=x onerror=alert(1)>');
    await page.locator('#save').click();
    await expect(page.locator('#editor-status')).toContainText('Entwurf gespeichert');
    expect(albums['2026'].textFormat).toBe('richtext');
});

test('plain text line breaks remain visible when saved through the visual editor', async ({ page }) => {
    const albums = await setup(page, true);
    albums['2026'].text = 'Erste Zeile\nZweite Zeile';
    await page.goto('/impressionen.html?admin=1');
    await expect(page.locator('#editor')).toBeVisible();
    await page.locator('#published').check();
    await page.locator('#save').click();
    await expect(page.locator('#editor-status')).toContainText('Gespeichert und veröffentlicht');
    await openSavedPublicView(page);
    expect(await page.locator('#story').innerText()).toBe('Erste Zeile\nZweite Zeile');
    await page.goto('/impressionen.html?admin=1&year=2026');
    await expect(page.locator('#text br')).toHaveCount(1);
    expect(await page.locator('#text').innerText()).toBe('Erste Zeile\nZweite Zeile');
});

test('admin can link formatted text, edit the address and remove links without losing the text', async ({ page }) => {
    await setup(page, true);
    await page.goto('/impressionen.html?admin=1');
    await expect(page.locator('#editor')).toBeVisible();
    const selectText = async () => page.locator('#text').evaluate(editor => {
        editor.focus();
        const range = document.createRange(); range.selectNodeContents(editor);
        const selection = document.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    });
    await page.locator('#text').fill('Unsere Homepage');
    await selectText();
    await page.getByRole('button', { name: 'Fett', exact: true }).click();
    await selectText();
    await page.getByRole('button', { name: 'Link', exact: true }).click();
    await page.getByLabel('Link-Adresse', { exact: true }).fill('https://example.com/lichternacht?year=2026');
    await page.getByRole('button', { name: 'Link übernehmen' }).click();
    await expect(page.locator('#text a')).toHaveText('Unsere Homepage');
    await page.locator('#published').check();
    await page.locator('#save').click();
    await expect(page.locator('#editor-status')).toContainText('Gespeichert und veröffentlicht');
    await openSavedPublicView(page);
    await expect(page.locator('#story a')).toHaveAttribute('href', 'https://example.com/lichternacht?year=2026');
    await expect(page.locator('#story a')).toHaveAttribute('target', '_blank');
    await expect(page.locator('#story a')).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(page.locator('#story :is(strong a,a strong)')).toHaveText('Unsere Homepage');
    await page.goto('/impressionen.html?admin=1&year=2026');
    await expect(page.locator('#text a')).toHaveText('Unsere Homepage');
    const previousUrl = page.url();
    await page.locator('#text a').click();
    expect(page.url()).toBe(previousUrl);
    await page.getByRole('button', { name: 'Link', exact: true }).click();
    await expect(page.getByLabel('Link-Adresse', { exact: true })).toHaveValue('https://example.com/lichternacht?year=2026');
    await page.getByLabel('Link-Adresse', { exact: true }).fill('https://example.com/neu');
    await page.getByRole('button', { name: 'Link übernehmen' }).click();
    await expect(page.locator('#text a')).toHaveAttribute('href', 'https://example.com/neu');
    await selectText();
    await page.getByRole('button', { name: 'Link entfernen', exact: true }).click();
    await expect(page.locator('#text a')).toHaveCount(0);
    await expect(page.locator('#text')).toHaveText('Unsere Homepage');
    await page.locator('#save').click();
    await expect(page.locator('#editor-status')).toContainText('Gespeichert und veröffentlicht');
    await openSavedPublicView(page);
    await expect(page.locator('#story a')).toHaveCount(0);
    await expect(page.locator('#story strong')).toHaveText('Unsere Homepage');
});

test('unsafe links are rejected inline and cancelling preserves the selected text', async ({ page }) => {
    await setup(page, true);
    await page.goto('/impressionen.html?admin=1');
    await expect(page.locator('#editor')).toBeVisible();
    await page.locator('#text').fill('Kontakt');
    await page.locator('#text').evaluate(editor => {
        editor.focus();
        const range = document.createRange(); range.selectNodeContents(editor);
        const selection = document.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    });
    await page.getByRole('button', { name: 'Link', exact: true }).click();
    await page.getByLabel('Link-Adresse', { exact: true }).fill('javascript:alert(1)');
    await page.getByRole('button', { name: 'Link übernehmen' }).click();
    await expect(page.locator('[data-link-error]')).toBeVisible();
    await expect(page.locator('#text a')).toHaveCount(0);
    await expect(page.locator('#text')).toHaveText('Kontakt');
    await page.locator('[data-link-controls]').getByRole('button', { name: 'Abbrechen' }).click();
    await expect(page.locator('[data-link-controls]')).toBeHidden();
    await page.getByRole('button', { name: 'Link', exact: true }).click();
    await page.getByLabel('Link-Adresse', { exact: true }).fill('mailto:info@example.com');
    await page.getByRole('button', { name: 'Link übernehmen' }).click();
    await expect(page.locator('#text a')).toHaveAttribute('href', 'mailto:info@example.com');
    await expect(page.locator('#text a')).toHaveText('Kontakt');
});

test('a link at an empty caret inserts its address and Enter does not submit the album', async ({ page }) => {
    const albums = await setup(page, true);
    await page.goto('/impressionen.html?admin=1');
    await expect(page.locator('#editor')).toBeVisible();
    await page.locator('#text').fill('');
    await page.locator('#text').click();
    await page.getByRole('button', { name: 'Link', exact: true }).click();
    await page.getByLabel('Link-Adresse', { exact: true }).fill('www.example.com');
    await page.getByLabel('Link-Adresse', { exact: true }).press('Enter');
    await expect(page.locator('#text a')).toHaveText('https://www.example.com/');
    await expect(page.locator('#text a')).toHaveAttribute('href', 'https://www.example.com/');
    expect(albums['2026'].text).not.toBe('https://www.example.com/');
    await page.locator('#save').click();
    await expect(page.locator('#editor-status')).toContainText('Entwurf gespeichert');
    expect(albums['2026'].text).toBe('https://www.example.com/');
});

test('public rich text never renders executable links and never shows the editor', async ({ page }) => {
    const requests = [];
    page.on('request', request => requests.push(request.url()));
    const albums = await setup(page);
    albums['2026'] = { published: true, text: 'Links', textFormat: 'richtext', photos: [], richText: [{ tag: 'a', href: 'javascript:alert(1)', children: [{ text: 'Unsichere Adresse' }] }, { tag: 'a', href: 'https://example.com/', children: [{ text: 'Homepage' }] }] };
    await page.goto('/impressionen.html?year=2026');
    await expect(page.locator('#story')).toContainText('Unsichere Adresse');
    await expect(page.locator('#story a')).toHaveCount(1);
    await expect(page.locator('#story a')).toHaveText('Homepage');
    await expect(page.locator('#editor')).toBeHidden();
    expect(requests.some(url => url.includes('/js/impression-editor.js'))).toBe(false);
    await page.goto('/impressionen.html?year=2026&admin=1');
    await expect(page.locator('#status')).toContainText('Bitte zuerst');
    await expect(page.locator('#editor')).toBeHidden();
    expect(requests.some(url => url.includes('/js/impression-editor.js'))).toBe(false);
});

test('admin view shows one editable article and retains the loaded year without requesting a public copy', async ({ page }) => {
    const albums = await setup(page, true);
    albums['2026'].published = true;
    albums['2025'] = { text: 'Rückblick aus dem Vorjahr', published: true, photos: [] };
    const publicRequests = [];
    page.on('request', request => { if (new URL(request.url()).pathname === '/api/impressions') publicRequests.push(request.url()); });
    await page.goto('/impressionen.html?admin=1&year=2026');
    await expect(page.locator('#editor')).toBeVisible();
    await expect(page.locator('#album')).toBeHidden();
    await expect(page.locator('#story')).toBeEmpty();
    await expect(page.locator('#photos figure')).toHaveCount(0);
    await expect(page.locator('#edit-photos figure')).toHaveCount(1);
    await expect(page.locator('#years')).toBeHidden();
    await expect(page.locator('#status')).toBeEmpty();
    await expect(page.locator('h1')).toHaveText('Jahresrückblick 2026 bearbeiten');
    await expect(page.locator('#public-view')).toHaveAttribute('href', './impressionen.html?year=2026');
    await expect(page.locator('#public-view')).toHaveAttribute('target', '_blank');
    await expect(page.locator('#public-view')).toHaveAttribute('rel', 'noopener noreferrer');
    await page.locator('#published').uncheck();
    await expect(page.locator('#public-view-row')).toBeVisible();
    await page.locator('#save').click();
    await expect(page.locator('#editor-status')).toContainText('Entwurf gespeichert');
    await expect(page.locator('#public-view-row')).toBeHidden();
    await page.locator('#year').fill('2025');
    await page.locator('#load-year').click();
    await expect(page.locator('#text')).toHaveText('Rückblick aus dem Vorjahr');
    await expect(page.locator('h1')).toHaveText('Jahresrückblick 2025 bearbeiten');
    await expect(page.locator('#public-view')).toHaveAttribute('href', './impressionen.html?year=2025');
    await page.reload();
    await expect(page.locator('#year')).toHaveValue('2025');
    await expect(page.locator('#text')).toHaveText('Rückblick aus dem Vorjahr');
    await expect(page.locator('#album')).toBeHidden();
    expect(publicRequests).toEqual([]);
});

test('a public API outage cannot turn a successful admin save into a reported failure', async ({ page }) => {
    const albums = await setup(page, true);
    await page.route('**/api/impressions*', route => route.fulfill({ status: 503, json: { error: 'Public API unavailable' } }));
    await page.goto('/impressionen.html?admin=1');
    await expect(page.locator('#editor')).toBeVisible();
    await page.locator('#text').fill('Nur einmal im Editor');
    await page.locator('#published').check();
    await page.locator('#save').click();
    await expect(page.locator('#editor-status')).toHaveText('Gespeichert und veröffentlicht.');
    expect(albums['2026'].text).toBe('Nur einmal im Editor');
    await expect(page.locator('#public-view-row')).toBeVisible();
    await expect(page.locator('#album')).toBeHidden();
    await expect(page.locator('#text')).toHaveText('Nur einmal im Editor');
});

test('a later failed file does not discard previews or prevent saving successful uploads', async ({ page }) => {
    const albums = await setup(page, true);
    let uploads = 0;
    await page.route('**/api/impression-image', route => ++uploads === 3
        ? route.fulfill({ status: 503, json: { error: 'Upload unterbrochen.' } })
        : route.fulfill({ json: { url: `/downloads/impressions/partial-${uploads}.webp` } }));
    await page.goto('/impressionen.html?admin=1');
    await expect(page.locator('#editor')).toBeVisible();
    const png = await page.evaluate(() => {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 2;
        return canvas.toDataURL('image/png').split(',')[1];
    });
    const buffer = Buffer.from(png, 'base64');
    await page.locator('#upload').setInputFiles([{ name: 'gut.png', mimeType: 'image/png', buffer }, { name: 'fehler.png', mimeType: 'image/png', buffer }]);
    await expect(page.locator('#editor-status')).toContainText('Upload unterbrochen');
    await expect(page.locator('#edit-photos figure')).toHaveCount(2);
    await expect(page.locator('#save')).toBeEnabled();
    await page.locator('#save').click();
    await expect(page.locator('#editor-status')).toContainText('Entwurf gespeichert');
    expect(albums['2026'].photos).toHaveLength(2);
});
