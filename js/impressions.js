import { renderImpressionText } from './impression-text.js?v=1.4.353';
import { compressImpressionCanvas } from './impression-image.js?v=1.4.353';

const byId = id => document.getElementById(id);
let draft = { text: '', textFormat: 'markdown', published: false, photos: [] };
let loadedYear = null;
let dirty = false;
let busy = false;
let textEditor;
let savedPublished = false;
try {
    const preference = localStorage.getItem('themePreference');
    const legacy = localStorage.getItem('darkMode');
    if (preference === 'dark' || preference === 'light') document.documentElement.dataset.theme = preference;
    else if (!preference && legacy != null) document.documentElement.dataset.theme = legacy === 'true' ? 'dark' : 'light';
} catch {}

async function request(url, data) {
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(30000), ...(data ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) } : {}) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Anfrage fehlgeschlagen. Bitte Anmeldung und Verbindung prüfen.');
    return result;
}

function safePhoto(url, video = false) {
    return typeof url === 'string' && (video ? /^\/downloads\/impressions\/[a-zA-Z0-9_-]+\.(mp4|webm)$/ : /^\/downloads\/impressions\/[a-zA-Z0-9_-]+\.(webp|jpg)$/).test(url);
}

function setRobots(content) {
    const robots = document.querySelector('meta[name="robots"]') || document.head.appendChild(Object.assign(document.createElement('meta'), { name: 'robots' }));
    robots.content = content;
}

function updateAdminView() {
    document.querySelector('h1').textContent = `Jahresrückblick ${loadedYear} bearbeiten`;
    document.title = `Rückblick ${loadedYear} bearbeiten – Lichternacht Bechhofen`;
    byId('public-view-row').hidden = !savedPublished;
    byId('public-view').href = `./impressionen.html?year=${loadedYear}`;
}

function pauseInlineVideos() {
    document.querySelectorAll('video.impression-video').forEach(player => player.pause());
}

function releaseInlineVideos(container) {
    container.querySelectorAll('video.impression-video').forEach(player => {
        player.pause();
        player.removeAttribute('src');
        player.load();
    });
}

function photoFigure(photo) {
    const figure = document.createElement('figure');
    const video = photo.kind === 'video';
    if (!safePhoto(photo.thumb) || !safePhoto(photo.src, video)) return figure;
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-label', photo.caption ? `${video ? 'Video abspielen' : 'Foto öffnen'}: ${photo.caption}` : video ? 'Video abspielen' : 'Foto vergrößern');
    const image = document.createElement('img');
    image.src = photo.thumb;
    image.alt = photo.caption || 'Impression aus der Lichternacht';
    image.loading = 'lazy';
    image.decoding = 'async';
    if (video) image.className = 'video-poster';
    else {
        image.width = 480;
        image.height = 360;
    }
    button.append(image);
    if (video) {
        const label = document.createElement('span');
        label.textContent = '▶ Video abspielen';
        button.append(label);
    }
    button.onclick = () => {
        if (video) {
            const player = document.createElement('video');
            player.className = 'impression-video';
            player.controls = true;
            player.playsInline = true;
            player.preload = 'none';
            player.poster = photo.thumb;
            player.setAttribute('aria-label', photo.caption || 'Video aus der Lichternacht');
            const status = document.createElement('p');
            status.className = 'video-status';
            status.setAttribute('role', 'status');
            player.addEventListener('play', () => {
                document.querySelectorAll('video.impression-video').forEach(other => { if (other !== player) other.pause(); });
                status.textContent = '';
            });
            player.addEventListener('error', () => {
                if (player.hasAttribute('src')) status.textContent = 'Video nicht verfügbar oder in diesem Browser nicht abspielbar. Bitte Verbindung prüfen.';
            });
            player.src = photo.src;
            button.replaceWith(player, status);
            void player.play().catch(error => {
                if (error.name !== 'AbortError' && !player.error && player.isConnected) status.textContent = 'Bitte die Wiedergabe im Player starten.';
            });
            return;
        }
        pauseInlineVideos();
        byId('large-photo').src = photo.src;
        byId('large-photo').alt = photo.caption || image.alt;
        byId('large-caption').textContent = photo.caption || '';
        byId('lightbox').showModal();
    };
    const caption = document.createElement('figcaption');
    caption.textContent = photo.caption || '';
    figure.append(button, caption);
    return figure;
}

async function showPublic() {
    const selected = new URLSearchParams(location.search).get('year') || '';
    let result = await request(`./api/impressions?year=${encodeURIComponent(selected)}`);
    const year = selected || result.years[0];
    byId('years').replaceChildren();
    for (const value of result.years) {
        const link = document.createElement('a');
        link.href = `?year=${value}`;
        link.textContent = value;
        if (value === year) link.setAttribute('aria-current', 'page');
        byId('years').append(link);
    }
    if (!selected && year) result = await request(`./api/impressions?year=${year}`);
    const album = result.album;
    releaseInlineVideos(byId('photos'));
    setRobots(album && !new URLSearchParams(location.search).has('admin') ? 'index,follow' : 'noindex,follow');
    byId('album').hidden = !album;
    byId('status').textContent = album ? '' : 'Hier erscheinen künftig unsere Rückblicke. Aktuell ist für dieses Jahr noch nichts veröffentlicht.';
    if (!album) return;
    document.querySelector('h1').textContent = `Impressionen aus der Lichternacht ${year}`;
    document.title = `Impressionen ${year} – Lichternacht Bechhofen`;
    const canonical = document.querySelector('link[rel="canonical"]') || document.head.appendChild(Object.assign(document.createElement('link'), { rel: 'canonical' }));
    canonical.href = `https://lichternacht-bechhofen.de/impressionen.html?year=${encodeURIComponent(year)}`;
    document.querySelector('meta[name="description"]').content = album.text.trim().slice(0, 155) || `Fotos und Videos aus der Lichternacht ${year} in Bechhofen.`;
    renderImpressionText(byId('story'), album.text, album.textFormat, album.richText);
    byId('photos').replaceChildren(...album.photos.map(photoFigure));
}

function renderEditor() {
    textEditor?.set(draft);
    byId('published').checked = draft.published;
    byId('media-count').textContent = `${draft.photos.length} von 60 Medien${dirty ? ' · Änderungen noch nicht gespeichert' : ''}`;
    releaseInlineVideos(byId('edit-photos'));
    byId('edit-photos').replaceChildren();
    draft.photos.forEach((photo, index) => {
        const figure = photoFigure(photo);
        const label = document.createElement('label');
        label.textContent = `${photo.kind === 'video' ? 'Videobeschreibung' : 'Bildbeschreibung'} ${index + 1}`;
        const input = document.createElement('input');
        input.maxLength = 300;
        input.value = photo.caption;
        input.oninput = () => { photo.caption = input.value; dirty = true; };
        label.append(input);
        const controls = document.createElement('div');
        controls.className = 'actions';
        for (const [title, delta] of [['Nach vorne', -1], ['Nach hinten', 1], ['Entfernen', 0]]) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = title;
            button.setAttribute('aria-label', `${title}: ${photo.kind === 'video' ? 'Video' : 'Foto'} ${index + 1}`);
            button.disabled = delta !== 0 && (index + delta < 0 || index + delta >= draft.photos.length);
            button.onclick = () => {
                draft.published = byId('published').checked;
                if (delta) [draft.photos[index], draft.photos[index + delta]] = [draft.photos[index + delta], draft.photos[index]];
                else draft.photos.splice(index, 1);
                dirty = true;
                renderEditor();
            };
            controls.append(button);
        }
        figure.append(label, controls);
        byId('edit-photos').append(figure);
    });
}

async function withBusy(callback) {
    if (busy) return;
    busy = true;
    const controls = [...byId('album-form').elements];
    const disabled = controls.map(control => control.disabled);
    controls.forEach(control => { control.disabled = true; });
    textEditor.setDisabled(true);
    byId('editor-status').textContent = 'Wird verarbeitet …';
    try { await callback(); }
    catch (error) { byId('editor-status').textContent = `${error.message} Änderungen sind noch nicht gespeichert.`; }
    finally { controls.forEach((control, index) => { control.disabled = disabled[index]; }); busy = false; textEditor.setDisabled(false); renderEditor(); }
}

async function loadDraft() {
    const year = byId('year').value;
    if (!/^20\d{2}$/.test(year)) throw new Error('Bitte ein Jahr zwischen 2000 und 2099 wählen.');
    const result = await request(`./api/local-data?collection=impressions&id=${year}`);
    draft = result.records[0]?.data || { text: '', textFormat: 'markdown', published: false, photos: [] };
    loadedYear = year;
    savedPublished = draft.published === true;
    dirty = false;
    updateAdminView();
    const url = new URL(location.href);
    url.searchParams.set('year', year);
    history.replaceState(null, '', url);
    renderEditor();
    byId('editor-status').textContent = `${year} geöffnet. Noch nicht vorhandene Rückblicke werden beim Speichern angelegt.`;
}

async function uploadImage(file, size) {
    const bitmap = await createImageBitmap(file);
    try {
        const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        const blob = await compressImpressionCanvas(canvas);
        const response = await fetch('./api/impression-image', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': blob.type }, body: blob, signal: AbortSignal.timeout(30000) });
        const result = await response.json();
        if (!response.ok || !safePhoto(result.url)) throw new Error(result.error || 'Foto-Upload fehlgeschlagen.');
        return result.url;
    } finally { bitmap.close(); }
}

byId('close-photo').onclick = () => byId('lightbox').close();
byId('lightbox').addEventListener('close', () => byId('large-photo').removeAttribute('src'));
window.addEventListener('pagehide', pauseInlineVideos);
document.addEventListener('visibilitychange', () => { if (document.hidden) pauseInlineVideos(); });

async function uploadVideo(file) {
    if (file.size > 50 * 1024 * 1024) throw new Error('Video größer als 50 MB. Bitte vorher komprimieren.');
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    let timer;
    try {
        const loaded = new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error('Video konnte nicht gelesen werden.')), 20000);
            video.onloadeddata = resolve;
            video.onerror = () => reject(new Error('Video ist nicht abspielbar. Bitte ein kompatibles MP4 oder WebM verwenden.'));
        });
        video.preload = 'auto';
        video.src = url;
        await loaded;
        clearTimeout(timer);
        const canvas = document.createElement('canvas');
        const scale = Math.min(1, 480 / Math.max(video.videoWidth, video.videoHeight));
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
        canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
        const blob = await compressImpressionCanvas(canvas);
        const thumb = await uploadImage(blob, 480);
        const response = await fetch('./api/impression-video', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': file.type }, body: file, signal: AbortSignal.timeout(180000) });
        const result = await response.json();
        if (!response.ok || !safePhoto(result.url, true)) throw new Error(result.error || 'Video-Upload fehlgeschlagen.');
        return { kind: 'video', src: result.url, thumb, caption: '' };
    } finally {
        clearTimeout(timer);
        video.pause();
        video.removeAttribute('src');
        video.load();
        URL.revokeObjectURL(url);
    }
}
window.addEventListener('beforeunload', event => { if (dirty || busy) { event.preventDefault(); event.returnValue = ''; } });

async function start() {
    const params = new URLSearchParams(location.search);
    if (params.get('admin') !== '1') {
        try { await showPublic(); } catch { byId('status').textContent = 'Rückblicke konnten nicht geladen werden. Bitte später erneut versuchen.'; }
        return;
    }
    document.body.dataset.view = 'admin';
    document.querySelector('h1').textContent = 'Jahresrückblicke verwalten';
    document.title = 'Rückblicke verwalten – Lichternacht Bechhofen';
    byId('years').hidden = true;
    byId('status').textContent = 'Admin-Anmeldung wird geprüft …';
    setRobots('noindex,follow');
    try {
        if (!(await request('./api/local-admin')).isAdmin) throw new Error('Bitte zuerst über die Admin-Konsole anmelden und „Impressionen verwalten“ erneut öffnen.');
        const { createImpressionEditor } = await import('./impression-editor.js?v=1.4.353');
        textEditor = createImpressionEditor(byId('text'), byId('format-tools'), data => {
            Object.assign(draft, data);
            dirty = true;
        });
        if (/^20\d{2}$/.test(params.get('year') || '')) byId('year').value = params.get('year');
        await loadDraft();
        byId('editor').hidden = false;
        byId('status').textContent = '';
    } catch (error) { byId('status').textContent = error.message; return; }
    byId('load-year').onclick = () => {
        if (!dirty || confirm('Ungespeicherte Änderungen verwerfen?')) void withBusy(loadDraft);
    };
    byId('published').onchange = () => { draft.published = byId('published').checked; dirty = true; };
    byId('album-form').onsubmit = event => {
        event.preventDefault();
        void withBusy(async () => {
            if (loadedYear !== byId('year').value) throw new Error('Bitte das gewählte Jahr zuerst öffnen.');
            Object.assign(draft, textEditor.read());
            if (draft.text.length > 12000) throw new Error('Der Rückblick darf höchstens 12.000 Zeichen enthalten. Bitte etwas kürzen.');
            draft.published = byId('published').checked;
            await request('./api/local-data', { action: 'set', collection: 'impressions', id: loadedYear, data: draft });
            savedPublished = draft.published;
            dirty = false;
            updateAdminView();
            byId('editor-status').textContent = draft.published ? 'Gespeichert und veröffentlicht.' : 'Entwurf gespeichert. Öffentlich nicht sichtbar.';
        });
    };
    byId('delete').onclick = () => {
        if (!confirm(`${loadedYear} wirklich löschen? Der Rückblick wird entfernt; Bilddateien bleiben für bestehende Sicherungen erhalten.`)) return;
        void withBusy(async () => {
            await request('./api/local-data', { action: 'delete', collection: 'impressions', id: loadedYear });
            dirty = false;
            await loadDraft();
            byId('editor-status').textContent = 'Jahresrückblick gelöscht.';
        });
    };
    byId('upload').onchange = () => {
        const files = [...byId('upload').files];
        byId('upload').value = '';
        void withBusy(async () => {
            if (loadedYear !== byId('year').value) throw new Error('Bitte das gewählte Jahr zuerst öffnen.');
            if (draft.photos.length + files.length > 60) throw new Error('Höchstens 60 Fotos oder Videos je Jahr.');
            Object.assign(draft, textEditor.read());
            draft.published = byId('published').checked;
            try {
                for (const [index, file] of files.entries()) {
                    byId('editor-status').textContent = `Datei ${index + 1} von ${files.length} wird hochgeladen: ${file.name}`;
                    if (['video/mp4', 'video/webm'].includes(file.type)) {
                        draft.photos.push(await uploadVideo(file));
                    } else {
                        if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 20 * 1024 * 1024) throw new Error('Bitte JPEG, PNG oder WebP mit höchstens 20 MB auswählen.');
                        const thumb = await uploadImage(file, 480);
                        const src = await uploadImage(file, 1600);
                        draft.photos.push({ thumb, src, caption: '' });
                    }
                    dirty = true;
                    renderEditor();
                    byId('edit-photos').querySelectorAll('input,button').forEach(control => { control.disabled = true; });
                }
                byId('editor-status').textContent = 'Medien vorbereitet. Zum Übernehmen bitte speichern.';
            } finally { renderEditor(); byId('upload').value = ''; }
        });
    };
}
void start();
