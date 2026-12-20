import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchAppRead } from '../js/app-read.js';

test('read-only app requests recover from one temporary network failure', async () => {
    const original = globalThis.fetch;
    let attempts = 0;
    globalThis.fetch = async (_url, options) => {
        assert.equal(options.credentials, 'same-origin');
        assert.equal(options.cache, 'no-store');
        if (++attempts === 1) throw new TypeError('Load failed');
        return { status: 200 };
    };
    try { assert.equal((await fetchAppRead('/api/test')).status, 200); assert.equal(attempts, 2); }
    finally { globalThis.fetch = original; }
});

test('read-only app retries are bounded and do not retry permissions, missing routes or mutations', async () => {
    const original = globalThis.fetch;
    try {
        for (const status of [401, 403, 404, 503]) {
            let attempts = 0;
            globalThis.fetch = async () => { attempts++; return { status }; };
            assert.equal((await fetchAppRead('/api/test')).status, status);
            assert.equal(attempts, status === 503 ? 2 : 1);
        }
        let attempts = 0;
        globalThis.fetch = async () => { attempts++; throw new TypeError('Load failed'); };
        await assert.rejects(fetchAppRead('/api/test'), /Load failed/);
        assert.equal(attempts, 2);
        await assert.rejects(fetchAppRead('/api/test', { method: 'POST' }), /Nur lesende/);
        assert.equal(attempts, 2);
    } finally { globalThis.fetch = original; }
});
