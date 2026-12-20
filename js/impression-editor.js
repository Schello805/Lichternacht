import { impressionTags, impressionPlainText, renderImpressionText } from './impression-text.js?v=1.4.349';

export function createImpressionEditor(editor, toolbar, onChange) {
    let selectionRange;
    const readNode = node => {
        if (node.nodeType === Node.TEXT_NODE) return node.textContent.replace(/\r\n?/g, '\n').split('\n').flatMap((text, index) => index ? [{ tag: 'br', children: [] }, { text }] : [{ text }]);
        if (node.nodeType !== Node.ELEMENT_NODE || ['SCRIPT', 'STYLE', 'IMG', 'IFRAME', 'OBJECT', 'SVG', 'MATH'].includes(node.tagName)) return [];
        const aliases = { B: 'strong', I: 'em', STRIKE: 's', DIV: 'p', H1: 'h2' };
        const tag = aliases[node.tagName] || node.tagName.toLowerCase();
        const children = [...node.childNodes].flatMap(readNode);
        return impressionTags.has(tag) ? [{ tag, children }] : children;
    };
    const read = () => {
        const richText = [...editor.childNodes].flatMap(readNode);
        return { text: impressionPlainText(richText).trimEnd(), textFormat: 'richtext', richText };
    };
    const notify = () => onChange(read());
    document.addEventListener('selectionchange', () => {
        const selection = document.getSelection();
        if (selection.rangeCount && editor.contains(selection.anchorNode) && editor.contains(selection.focusNode)) selectionRange = selection.getRangeAt(0).cloneRange();
    });
    editor.addEventListener('input', notify);
    editor.addEventListener('paste', event => {
        event.preventDefault();
        const remaining = Math.max(0, 12000 - read().text.length);
        document.execCommand('insertText', false, (event.clipboardData?.getData('text/plain') || '').slice(0, remaining));
        notify();
    });
    editor.addEventListener('drop', event => event.preventDefault());
    for (const button of toolbar.querySelectorAll('[data-format]')) {
        button.onmousedown = event => event.preventDefault();
        button.onclick = () => {
            if (editor.contentEditable !== 'true') return;
            editor.focus();
            const selection = document.getSelection();
            if (selectionRange && editor.contains(selectionRange.commonAncestorContainer)) {
                selection.removeAllRanges();
                selection.addRange(selectionRange);
            } else {
                const range = document.createRange();
                range.selectNodeContents(editor);
                range.collapse(false);
                selection.removeAllRanges();
                selection.addRange(range);
            }
            document.execCommand('styleWithCSS', false, false);
            const format = button.dataset.format;
            const command = { bold: 'bold', italic: 'italic', strike: 'strikeThrough', list: 'insertUnorderedList', heading: 'formatBlock', paragraph: 'formatBlock' }[format];
            document.execCommand(command, false, format === 'heading' ? 'h2' : format === 'paragraph' ? 'p' : null);
            notify();
        };
    }
    return {
        read,
        set(data) {
            selectionRange = null;
            renderImpressionText(editor, data.text, data.textFormat, data.richText);
        },
        setDisabled(disabled) {
            editor.contentEditable = disabled ? 'false' : 'true';
            editor.setAttribute('aria-disabled', String(disabled));
        }
    };
}
