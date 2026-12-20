import { impressionTags, impressionPlainText, normalizeImpressionLink, renderImpressionText } from './impression-text.js?v=1.4.352';

export function createImpressionEditor(editor, toolbar, onChange) {
    let selectionRange;
    const linkControls = toolbar.querySelector('[data-link-controls]');
    const linkAddress = linkControls.querySelector('[data-link-address]');
    const linkError = linkControls.querySelector('[data-link-error]');
    const readNode = node => {
        if (node.nodeType === Node.TEXT_NODE) return node.textContent.replace(/\r\n?/g, '\n').split('\n').flatMap((text, index) => index ? [{ tag: 'br', children: [] }, { text }] : [{ text }]);
        if (node.nodeType !== Node.ELEMENT_NODE || ['SCRIPT', 'STYLE', 'IMG', 'IFRAME', 'OBJECT', 'SVG', 'MATH'].includes(node.tagName)) return [];
        const aliases = { B: 'strong', I: 'em', STRIKE: 's', DIV: 'p', H1: 'h2' };
        const tag = aliases[node.tagName] || node.tagName.toLowerCase();
        const children = [...node.childNodes].flatMap(readNode);
        if (tag === 'a') {
            const href = normalizeImpressionLink(node.getAttribute('href'));
            return href ? [{ tag, href, children }] : children;
        }
        return impressionTags.has(tag) ? [{ tag, children }] : children;
    };
    const read = () => {
        const richText = [...editor.childNodes].flatMap(readNode);
        return { text: impressionPlainText(richText).trimEnd(), textFormat: 'richtext', richText };
    };
    const notify = () => onChange(read());
    const restoreSelection = () => {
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
        return selection;
    };
    const selectedLink = selection => {
        const node = selection.anchorNode;
        const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
        const anchor = element?.closest('a');
        return anchor && editor.contains(anchor) ? anchor : null;
    };
    const selectLinkContents = (selection, anchor) => {
        const range = document.createRange();
        range.selectNodeContents(anchor);
        selection.removeAllRanges();
        selection.addRange(range);
    };
    const closeLinkControls = () => {
        linkControls.hidden = true;
        linkError.hidden = true;
        linkAddress.removeAttribute('aria-invalid');
    };
    const applyLink = () => {
        if (editor.contentEditable !== 'true') return;
        const href = normalizeImpressionLink(linkAddress.value);
        if (!href) {
            linkError.textContent = 'Bitte eine gültige http://-, https://- oder mailto:-Adresse ohne Zugangsdaten eingeben.';
            linkError.hidden = false;
            linkAddress.setAttribute('aria-invalid', 'true');
            linkAddress.focus();
            return;
        }
        const selection = restoreSelection();
        const existing = selectedLink(selection);
        if (selection.isCollapsed && existing) selectLinkContents(selection, existing);
        if (selection.isCollapsed) {
            const anchor = document.createElement('a');
            anchor.href = href;
            anchor.textContent = href;
            document.execCommand('insertHTML', false, anchor.outerHTML);
        } else document.execCommand('createLink', false, href);
        closeLinkControls();
        notify();
    };
    linkControls.querySelector('[data-link-apply]').onclick = applyLink;
    linkControls.querySelector('[data-link-cancel]').onclick = () => { closeLinkControls(); restoreSelection(); };
    linkAddress.onkeydown = event => {
        if (event.key === 'Enter') { event.preventDefault(); applyLink(); }
        if (event.key === 'Escape') { event.preventDefault(); closeLinkControls(); restoreSelection(); }
    };
    document.addEventListener('selectionchange', () => {
        const selection = document.getSelection();
        if (selection.rangeCount && editor.contains(selection.anchorNode) && editor.contains(selection.focusNode)) selectionRange = selection.getRangeAt(0).cloneRange();
    });
    editor.addEventListener('input', notify);
    editor.addEventListener('click', event => { if (event.target.closest('a')) event.preventDefault(); });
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
            const selection = restoreSelection();
            document.execCommand('styleWithCSS', false, false);
            const format = button.dataset.format;
            if (format === 'link') {
                selectionRange = selection.getRangeAt(0).cloneRange();
                linkAddress.value = selectedLink(selection)?.getAttribute('href') || normalizeImpressionLink(selection.toString()) || '';
                linkError.hidden = true;
                linkAddress.removeAttribute('aria-invalid');
                linkControls.hidden = false;
                linkAddress.focus();
                linkAddress.select();
                return;
            }
            closeLinkControls();
            if (format === 'unlink' && selection.isCollapsed && selectedLink(selection)) selectLinkContents(selection, selectedLink(selection));
            const command = { bold: 'bold', italic: 'italic', strike: 'strikeThrough', list: 'insertUnorderedList', heading: 'formatBlock', paragraph: 'formatBlock', unlink: 'unlink' }[format];
            document.execCommand(command, false, format === 'heading' ? 'h2' : format === 'paragraph' ? 'p' : null);
            notify();
        };
    }
    return {
        read,
        set(data) {
            selectionRange = null;
            closeLinkControls();
            renderImpressionText(editor, data.text, data.textFormat, data.richText);
        },
        setDisabled(disabled) {
            editor.contentEditable = disabled ? 'false' : 'true';
            editor.setAttribute('aria-disabled', String(disabled));
        }
    };
}
