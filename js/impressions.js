const byId = id => document.getElementById(id);
let draft = { text: '', published: false, photos: [] };
let loadedYear = null;
let dirty = false;
let busy = false;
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

function safePhoto(url) {
    return typeof url === 'string' && /^\/downloads\/impressions\/[a-zA-Z0-9_-]+\.webp$/.test(url);
}

function photoFigure(photo) {
    const figure = document.createElement('figure');
    if (!safePhoto(photo.thumb) || !safePhoto(photo.src)) return figure;
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-label', photo.caption ? `Foto öffnen: ${photo.caption}` : 'Foto vergrößern');
    const image = document.createElement('img');
    image.src = photo.thumb;
    image.alt = photo.caption || 'Impression aus der Lichternacht';
    image.loading = 'lazy';
    image.decoding = 'async';
    image.width = 480;
    image.height = 360;
    button.append(image);
    button.onclick = () => {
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
    byId('album').hidden = !album;
    byId('status').textContent = album ? '' : 'Hier erscheinen künftig unsere Rückblicke. Aktuell ist für dieses Jahr noch nichts veröffentlicht.';
    if (!album) return;
    document.querySelector('h1').textContent = `Impressionen aus der Lichternacht ${year}`;
    document.title = `Impressionen ${year} – Lichternacht Bechhofen`;
    byId('story').textContent = album.text;
    byId('photos').replaceChildren(...album.photos.map(photoFigure));
}

function renderEditor() {
    byId('text').value = draft.text;
    byId('published').checked = draft.published;
    byId('edit-photos').replaceChildren();
    draft.photos.forEach((photo, index) => {
        const figure = photoFigure(photo);
        const label = document.createElement('label');
        label.textContent = `Bildbeschreibung ${index + 1}`;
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
            button.setAttribute('aria-label', `${title}: Foto ${index + 1}`);
            button.disabled = delta !== 0 && (index + delta < 0 || index + delta >= draft.photos.length);
            button.onclick = () => {
                draft.text = byId('text').value;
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
    byId('editor-status').textContent = 'Wird verarbeitet …';
    try { await callback(); }
    catch (error) { byId('editor-status').textContent = `${error.message} Änderungen sind noch nicht gespeichert.`; }
    finally { controls.forEach((control, index) => { control.disabled = disabled[index]; }); busy = false; }
}

async function loadDraft() {
    const year = byId('year').value;
    if (!/^20\d{2}$/.test(year)) throw new Error('Bitte ein Jahr zwischen 2000 und 2099 wählen.');
    const result = await request(`./api/local-data?collection=impressions&id=${year}`);
    draft = result.records[0]?.data || { text: '', published: false, photos: [] };
    loadedYear = year;
    dirty = false;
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
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', 0.8));
        if (!blob || blob.type !== 'image/webp' || blob.size > 2 * 1024 * 1024) throw new Error('Foto konnte nicht ausreichend komprimiert werden.');
        const response = await fetch('./api/impression-image', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'image/webp' }, body: blob, signal: AbortSignal.timeout(30000) });
        const result = await response.json();
        if (!response.ok || !safePhoto(result.url)) throw new Error(result.error || 'Foto-Upload fehlgeschlagen.');
        return result.url;
    } finally { bitmap.close(); }
}

byId('close-photo').onclick = () => byId('lightbox').close();
byId('lightbox').addEventListener('close', () => byId('large-photo').removeAttribute('src'));
window.addEventListener('beforeunload', event => { if (dirty || busy) { event.preventDefault(); event.returnValue = ''; } });

async function start() {
    try { await showPublic(); } catch { byId('status').textContent = 'Rückblicke konnten nicht geladen werden. Bitte später erneut versuchen.'; }
    if (new URLSearchParams(location.search).get('admin') !== '1') return;
    try {
        if (!(await request('./api/local-admin')).isAdmin) throw new Error('Bitte zuerst über die Admin-Konsole anmelden und „Impressionen verwalten“ erneut öffnen.');
        await loadDraft();
        byId('editor').hidden = false;
    } catch (error) { byId('status').textContent = error.message; return; }
    byId('load-year').onclick = () => {
        if (!dirty || confirm('Ungespeicherte Änderungen verwerfen?')) void withBusy(loadDraft);
    };
    byId('text').oninput = byId('published').onchange = () => { dirty = true; };
    byId('album-form').onsubmit = event => {
        event.preventDefault();
        void withBusy(async () => {
            if (loadedYear !== byId('year').value) throw new Error('Bitte das gewählte Jahr zuerst öffnen.');
            draft.text = byId('text').value;
            draft.published = byId('published').checked;
            await request('./api/local-data', { action: 'set', collection: 'impressions', id: loadedYear, data: draft });
            dirty = false;
            await showPublic();
            byId('editor-status').textContent = draft.published ? 'Gespeichert und veröffentlicht.' : 'Entwurf gespeichert. Öffentlich nicht sichtbar.';
        });
    };
    byId('delete').onclick = () => {
        if (!confirm(`${loadedYear} wirklich löschen? Der Rückblick wird entfernt; Bilddateien bleiben für bestehende Sicherungen erhalten.`)) return;
        void withBusy(async () => {
            await request('./api/local-data', { action: 'delete', collection: 'impressions', id: loadedYear });
            dirty = false;
            await loadDraft();
            await showPublic();
            byId('editor-status').textContent = 'Jahresrückblick gelöscht.';
        });
    };
    byId('upload').onchange = () => {
        const files = [...byId('upload').files];
        void withBusy(async () => {
            if (loadedYear !== byId('year').value) throw new Error('Bitte das gewählte Jahr zuerst öffnen.');
            if (draft.photos.length + files.length > 60) throw new Error('Höchstens 60 Fotos je Jahr.');
            draft.text = byId('text').value;
            draft.published = byId('published').checked;
            try {
                for (const file of files) {
                    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 20 * 1024 * 1024) throw new Error('Bitte JPEG, PNG oder WebP mit höchstens 20 MB auswählen.');
                    const thumb = await uploadImage(file, 480);
                    const src = await uploadImage(file, 1600);
                    draft.photos.push({ thumb, src, caption: '' });
                    dirty = true;
                }
                byId('editor-status').textContent = 'Fotos vorbereitet. Zum Übernehmen bitte speichern.';
            } finally { renderEditor(); byId('upload').value = ''; }
        });
    };
}
void start();
