// Tiny DOM helpers: no framework.

/**
 * h('td', { className: 'n' }, 'text', otherNode)
 * Props are assigned as properties, except `attrs` (set as attributes) and on* handlers.
 */
export function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props ?? {})) {
        if (value == null || value === false) continue;
        if (key === 'attrs') for (const [a, v] of Object.entries(value)) el.setAttribute(a, v);
        else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
        else el[key] = value;
    }
    el.append(...children.flat().filter(c => c != null && c !== false).map(c => (c instanceof Node ? c : String(c))));
    return el;
}

const ALLOWED = new Set(['P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'A', 'OL', 'UL', 'LI', 'TABLE', 'TBODY', 'THEAD', 'TR', 'TD', 'TH', 'H3', 'H4', 'BLOCKQUOTE']);

/** Parses HTML from session summaries, keeping only plain formatting elements and http(s) links. */
export function sanitizeHtml(html) {
    const doc = new DOMParser().parseFromString(`<body>${html ?? ''}</body>`, 'text/html');
    const out = document.createDocumentFragment();
    const copy = (node, parent) => {
        for (const child of node.childNodes) {
            if (child.nodeType === Node.TEXT_NODE) { parent.append(child.textContent); continue; }
            if (child.nodeType !== Node.ELEMENT_NODE) continue;
            if (!ALLOWED.has(child.tagName)) { copy(child, parent); continue; }   // unwrap
            const el = document.createElement(child.tagName);
            if (child.tagName === 'A') {
                const href = child.getAttribute('href') ?? '';
                if (/^https?:\/\//i.test(href)) Object.assign(el, { href, target: '_blank', rel: 'noopener noreferrer' });
            }
            copy(child, el);
            parent.append(el);
        }
    };
    copy(doc.body, out);
    return out;
}
