import assert from 'node:assert/strict';
import test from 'node:test';
import { compressImpressionCanvas } from '../js/impression-image.js';

async function encodeWith(encoder) {
    const previous = globalThis.document;
    const calls = [];
    globalThis.document = {
        createElement: () => ({
            width: 0, height: 0,
            getContext: () => ({ fillRect() {}, drawImage() {} }),
            toBlob(callback, type, quality) {
                calls.push({ type, quality, width: this.width, height: this.height });
                callback(encoder(type, calls.length));
            }
        })
    };
    try { return { blob: await compressImpressionCanvas({ width: 1600, height: 1000 }), calls }; }
    finally { globalThis.document = previous; }
}

test('gallery compression prefers WebP without unnecessary retries', async () => {
    const { blob, calls } = await encodeWith(type => new Blob(['image'], { type }));
    assert.equal(blob.type, 'image/webp');
    assert.equal(calls.length, 1);
});

test('gallery compression falls back to JPEG when WebP silently produces PNG', async () => {
    const { blob, calls } = await encodeWith(type => new Blob(['image'], { type: type === 'image/webp' ? 'image/png' : type }));
    assert.equal(blob.type, 'image/jpeg');
    assert.deepEqual(calls.map(call => call.type), ['image/webp', 'image/jpeg']);
});

test('gallery compression falls back to JPEG after a null WebP result', async () => {
    const { blob } = await encodeWith(type => type === 'image/webp' ? null : new Blob(['image'], { type }));
    assert.equal(blob.type, 'image/jpeg');
});

test('gallery compression reduces quality then dimensions for oversized images', async () => {
    const { blob, calls } = await encodeWith((type, index) => new Blob([new Uint8Array(index < 4 ? 2 * 1024 * 1024 + 1 : 100)], { type }));
    assert.equal(blob.size, 100);
    assert.equal(calls.length, 4);
    assert.equal(calls[3].width, 1120);
    assert.equal(calls[3].height, 700);
    assert.ok(calls[1].quality < calls[0].quality);
});

test('gallery compression never accepts an unsupported or empty output', async () => {
    await assert.rejects(encodeWith(() => new Blob(['image'], { type: 'image/png' })), /WebP oder JPEG/);
    await assert.rejects(encodeWith(type => new Blob([], { type })), /WebP oder JPEG/);
});
