import assert from 'node:assert/strict';
import test from 'node:test';
import { parseImpressionText, impressionPlainText, normalizeImpressionLink } from '../js/impression-text.js';

test('retrospective formatting supports headings, paragraphs, bold, italic and lists', () => {
    const blocks = parseImpressionText('## Abend\n\n**Fett** und *kursiv* und ~~alt~~\nNeue Zeile\n\n- Eins\n- Zwei\n\n1. Erstens\n2. Zweitens');
    assert.deepEqual(blocks.map(block => block.tag), ['h2', 'p', 'ul', 'ol']);
    assert.deepEqual(blocks[1].children.filter(node => node.tag).map(node => node.tag), ['strong', 'em', 's', 'br']);
    assert.equal(blocks[2].children.length, 2);
    assert.equal(blocks[3].children.length, 2);
});

test('retrospective formatting never interprets HTML or links as executable markup', () => {
    const malicious = '<img src=x onerror=alert(1)> [Link](javascript:alert(1))';
    const blocks = parseImpressionText(malicious);
    assert.deepEqual(blocks, [{ tag: 'p', children: [{ text: malicious }] }]);
    assert.deepEqual(parseImpressionText('**unvollständig'), [{ tag: 'p', children: [{ text: '**unvollständig' }] }]);
});

test('visual text retains paragraph boundaries, line breaks and nested formatting in plain text', () => {
    assert.equal(impressionPlainText([{ tag: 'p', children: [{ tag: 'strong', children: [{ tag: 'em', children: [{ text: 'Danke' }] }] }, { tag: 'br', children: [] }, { text: 'Bechhofen' }] }]), 'Danke\nBechhofen\n');
});

test('editor links allow websites and basic email links but reject executable and credential-bearing URLs', () => {
    assert.equal(normalizeImpressionLink(' https://example.com/archiv?jahr=2026#fotos '), 'https://example.com/archiv?jahr=2026#fotos');
    assert.equal(normalizeImpressionLink('www.example.com'), 'https://www.example.com/');
    assert.equal(normalizeImpressionLink('http://example.com'), 'http://example.com/');
    assert.equal(normalizeImpressionLink('mailto:info@example.com'), 'mailto:info@example.com');
    for (const invalid of [null, {}, 'javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'file:///etc/passwd', '/relative', 'https://user:secret@example.com', 'https://example.com\\evil', 'https://example.com/\npath', 'https://example.com:99999', 'mailto:info@example.com?subject=Header', 'a'.repeat(2049)]) assert.equal(normalizeImpressionLink(invalid), null);
});
