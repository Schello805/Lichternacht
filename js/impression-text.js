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

export function renderImpressionText(container, text, format) {
    container.classList.toggle('formatted-story', format === 'markdown');
    if (format !== 'markdown') {
        container.textContent = text;
        return;
    }
    const createNode = node => {
        if ('text' in node) return document.createTextNode(node.text);
        const element = document.createElement(node.tag);
        element.append(...node.children.map(createNode));
        return element;
    };
    container.replaceChildren(...parseImpressionText(text).map(createNode));
}
