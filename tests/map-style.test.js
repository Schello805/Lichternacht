import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { normalizeMapStyle } from '../js/map-style.js';

test('road shield filters use a numeric fallback for missing reference lengths without mutating upstream styles', () => {
    const filter = ['all', ['<=', ['get', 'ref_length'], 6], ['==', ['get', 'network'], 'us-highway']];
    const original = { version: 8, sources: {}, layers: ['highway-shield-non-us', 'highway-shield-us-interstate', 'road_shield_us', 'other'].map(id => ({ id, filter })) };
    const normalized = normalizeMapStyle(original);
    for (const layer of normalized.layers.slice(0, 3)) {
        assert.deepEqual(layer.filter[1], ['<=', ['to-number', ['coalesce', ['get', 'ref_length'], 7], 7], 6]);
        assert.deepEqual(layer.filter[2], filter[2]);
    }
    assert.equal(normalized.layers[3], original.layers[3]);
    assert.deepEqual(original.layers[0].filter, filter);
    assert.deepEqual(normalizeMapStyle(normalized), normalized);
    assert.deepEqual(normalizeMapStyle({ version: 8 }), { version: 8 });
});

test('bundled map runtime has no source-map references to files not shipped', async () => {
    for (const filename of ['maplibre-gl.mjs', 'maplibre-gl-shared.mjs', 'maplibre-gl-worker.mjs']) {
        const source = await readFile(new URL(`../vendor/maplibre/${filename}`, import.meta.url), 'utf8');
        assert.equal(source.includes('//# sourceMappingURL='), false);
        assert.match(source, /@license 3-Clause BSD/);
        if (filename !== 'maplibre-gl-shared.mjs') assert.ok(source.includes('./maplibre-gl-shared.mjs?v=6.6.0-clean1'));
        if (filename === 'maplibre-gl.mjs') assert.ok(source.includes('`maplibre-gl-worker.mjs?v=6.6.0-clean1`'));
    }
});
