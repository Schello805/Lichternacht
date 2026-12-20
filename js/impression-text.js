function inlineNodes(text) {
    const nodes = [];
    const pattern = /\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|~~([^~\n]+)~~|\n/g;
    let position = 0;
    for (const match of text.matchAll(pattern)) {
        if (match.index > position) nodes.push({ text: text.slice(position, match.index) });
        nodes.push(match[0] === '\n' ? { tag: 'br', children: [] } : { tag: match[1] ? 'strong' : match[2] ? 'em' : 's', children: [{ text: match[1] || match[2] || match[3] }] });
        position = match.index + match[0].length;
    }
    if (position < text.length) nodes.push({ text: text.slice(position) });
    return nodes;
}

export function parseImpressionText(text) {
    const blocks = [];
    for (const line of String(text).replace(/\r\n?/g, '\n').split('\n')) {
        if (!line.trim()) {
            blocks.push({ separator: true });
            continue;
        }
        const heading = /^(#{2,3})\s+(.+)$/.exec(line);
        const item = /^\s*(?:(-)\s+|\d+\.\s+)(.+)$/.exec(line);
        const previous = blocks.at(-1);
        if (heading) blocks.push({ tag: heading[1].length === 2 ? 'h2' : 'h3', children: inlineNodes(heading[2]) });
        else if (item) {
            const tag = item[1] ? 'ul' : 'ol';
            const list = previous?.tag === tag ? previous : { tag, children: [] };
            if (list !== previous) blocks.push(list);
            list.children.push({ tag: 'li', children: inlineNodes(item[2]) });
        } else if (previous?.tag === 'p') previous.children.push({ tag: 'br', children: [] }, ...inlineNodes(line));
        else blocks.push({ tag: 'p', children: inlineNodes(line) });
    }
    return blocks.filter(block => !block.separator);
}

export const impressionTags = new Set(['p', 'h2', 'h3', 'ul', 'ol', 'li', 'strong', 'em', 's', 'br', 'a']);

export function normalizeImpressionLink(value) {
    if (typeof value !== 'string') return null;
    let address = value.trim();
    if (!address || address.length > 2048 || /[\u0000-\u0020\u007f\\]/.test(address)) return null;
    if (/^www\./i.test(address)) address = `https://${address}`;
    if (/^mailto:/i.test(address)) return /^mailto:[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,63}$/i.test(address) ? 'mailto:' + address.slice(7) : null;
    try {
        const url = new URL(address);
        return ['https:', 'http:'].includes(url.protocol) && url.hostname && !url.username && !url.password && url.href.length <= 2048 ? url.href : null;
    } catch { return null; }
}

export function impressionPlainText(nodes) {
    return nodes.map(node => 'text' in node ? node.text : impressionPlainText(node.children) + (['p', 'h2', 'h3', 'li', 'br'].includes(node.tag) ? '\n' : '')).join('');
}

export function renderImpressionText(container, text, format, richText = []) {
    container.classList.toggle('formatted-story', format === 'markdown' || format === 'richtext');
    if (format !== 'markdown' && format !== 'richtext') {
        container.textContent = text;
        return;
    }
    const createNode = node => {
        if ('text' in node) return document.createTextNode(node.text);
        if (!impressionTags.has(node.tag)) return document.createTextNode('');
        if (node.tag === 'a' && !normalizeImpressionLink(node.href)) {
            const fragment = document.createDocumentFragment();
            fragment.append(...(node.children || []).map(createNode));
            return fragment;
        }
        const element = document.createElement(node.tag);
        if (node.tag === 'a') {
            element.href = normalizeImpressionLink(node.href);
            if (!element.href.startsWith('mailto:')) element.target = '_blank';
            element.rel = 'noopener noreferrer';
        }
        element.append(...(node.children || []).map(createNode));
        return element;
    };
    container.replaceChildren(...(format === 'richtext' ? richText : parseImpressionText(text)).map(createNode));
}
