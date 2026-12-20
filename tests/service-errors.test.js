import assert from 'node:assert/strict';
import test from 'node:test';
import { attachServiceError, describeServiceError } from '../js/service-errors.js';

test('service diagnostics distinguish network, offline, timeout, abort and malformed responses', () => {
    for (const [error, options, kind, fragment] of [
        [new TypeError('Load failed'), {}, 'network', 'Keine Verbindung zur API'],
        [new TypeError('Load failed'), { offline: true }, 'offline', 'Browser ist offline'],
        [{ name: 'TimeoutError' }, {}, 'timeout', 'Zeitüberschreitung'],
        [{ name: 'AbortError' }, {}, 'aborted', 'Anfrage abgebrochen'],
        [new SyntaxError('HTML instead of JSON'), {}, 'invalid-response', 'Ungültige Serverantwort'],
        [{ code: 'invalid-response' }, {}, 'invalid-response', 'Ungültige Serverantwort'],
        [{ code: 'auth/not-ready' }, {}, 'not-ready', 'noch nicht bereit']
    ]) {
        const result = describeServiceError(error, { service: 'Lokaler Anmeldedienst', ...options });
        assert.equal(result.kind, kind);
        assert.ok(result.message.includes(fragment));
        assert.doesNotMatch(result.message, /Firebase|Firestore|CORS/);
    }
});

test('service diagnostics preserve HTTP facts without treating connection failures as bad passwords', () => {
    for (const [status, kind] of [[401, 'session-required'], [403, 'access-denied'], [404, 'not-found'], [429, 'rate-limited'], [503, 'http']]) {
        const result = describeServiceError({ status }, { service: 'Lokaler Datendienst' });
        assert.equal(result.status, status);
        assert.equal(result.kind, kind);
        assert.doesNotMatch(result.message, /Passwort ist nicht korrekt/);
    }
    assert.equal(describeServiceError({ status: 401, code: 'auth/invalid-credential' }).message, 'E-Mail oder Passwort ist nicht korrekt.');
    assert.equal(describeServiceError({ code: 'auth/permission-denied' }).kind, 'permission-denied');
    assert.equal(describeServiceError(new TypeError('Cannot read properties of null')).kind, 'unavailable');
});

test('service diagnostic metadata preserves failure location but excludes messages, queries and credentials', () => {
    const original = Object.assign(new TypeError('secret-password and token-value'), { code: 'unknown-secret-code' });
    const tagged = attachServiceError(original, '/api/local-auth/login?token=token-value#secret-password', 503);
    const taggedAgain = attachServiceError(tagged, '/api/local-data');
    const result = describeServiceError(taggedAgain, { service: 'Lokaler Anmeldedienst' });
    assert.equal(result.endpoint, '/api/local-auth/login');
    assert.equal(result.status, 503);
    assert.equal(result.cause, 'TypeError');
    assert.doesNotMatch(JSON.stringify(result), /secret-password|token-value|unknown-secret-code/);
});
