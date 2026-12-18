// A small SVG line chart (no dependencies): one highlighted series plus a gray comparison series
// over years, with hairline grid, a crosshair that snaps to the nearest year, and a tooltip.
// Keyboard: focus the chart and use the arrow keys.
import { h } from './dom.js';

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}) => {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
};

/**
 * @param {HTMLElement} container
 * @param {{ points: Array<{x: number, values: Array<number|null>, detail?: string}>,
 *           series: Array<{name: string, className: string}>,
 *           format: (v: number) => string, label: string }} spec
 *   series[0] is the highlighted series; null values break the line.
 */
export function lineChart(container, spec) {
    const { points, series, format, label } = spec;
    const legend = h('div', { className: 'chart-legend' },
        series.map(s => h('span', {}, h('i', { className: `key ${s.className}` }), s.name)));
    const plot = h('div', { className: 'chart-plot' });
    const tip = h('div', { className: 'chart-tip', hidden: true, attrs: { role: 'status' } });
    plot.append(tip);
    container.replaceChildren(legend, plot);

    let active = null;
    const draw = () => {
        const width = Math.max(280, plot.clientWidth);
        const height = Math.round(Math.min(260, Math.max(180, width * 0.42)));
        const m = { top: 12, right: 14, bottom: 26, left: 34 };
        const W = width - m.left - m.right, H = height - m.top - m.bottom;

        const xs = points.map(p => p.x);
        const vals = points.flatMap(p => p.values).filter(v => v != null);
        const step = 5;
        let lo = Math.floor(Math.min(...vals) / step) * step, hi = Math.ceil(Math.max(...vals) / step) * step;
        if (hi === lo) hi = lo + step;
        const xMin = Math.min(...xs), xMax = Math.max(...xs);
        const x = v => m.left + (xMax === xMin ? W / 2 : ((v - xMin) / (xMax - xMin)) * W);
        const y = v => m.top + H - ((v - lo) / (hi - lo)) * H;

        const root = svg('svg', { viewBox: `0 0 ${width} ${height}`, width, height, tabindex: 0, role: 'img', 'aria-label': label });
        // Grid and y-axis labels.
        for (let v = lo; v <= hi; v += step) {
            root.append(svg('line', { x1: m.left, x2: width - m.right, y1: y(v), y2: y(v), class: v === lo ? 'axis' : 'grid' }));
            const t = svg('text', { x: m.left - 8, y: y(v), class: 'tick', 'text-anchor': 'end', 'dominant-baseline': 'middle' });
            t.textContent = v;
            root.append(t);
        }
        // X labels: thin out so they don't collide (~44px per label).
        const every = Math.max(1, Math.ceil(points.length / Math.max(1, Math.floor(W / 44))));
        points.forEach((p, i) => {
            if ((points.length - 1 - i) % every) return;
            const t = svg('text', { x: x(p.x), y: height - 6, class: 'tick', 'text-anchor': 'middle' });
            t.textContent = String(p.x);
            root.append(t);
        });
        // Lines (comparison first, highlighted series on top), broken at nulls.
        [...series.keys()].reverse().forEach(si => {
            let d = '', pen = false;
            for (const p of points) {
                const v = p.values[si];
                if (v == null) { pen = false; continue; }
                d += `${pen ? 'L' : 'M'}${x(p.x).toFixed(1)},${y(v).toFixed(1)}`;
                pen = true;
            }
            root.append(svg('path', { d, class: `line ${series[si].className}` }));
        });
        for (const p of points) {
            const v = p.values[0];
            if (v != null) root.append(svg('circle', { cx: x(p.x), cy: y(v), r: 4, class: `dot ${series[0].className}` }));
        }
        const cross = svg('line', { y1: m.top, y2: m.top + H, class: 'crosshair', visibility: 'hidden' });
        root.append(cross);
        const hit = svg('rect', { x: m.left - 10, y: 0, width: W + 20, height, fill: 'transparent' });
        root.append(hit);

        const show = i => {
            active = i;
            if (i == null) { cross.setAttribute('visibility', 'hidden'); tip.hidden = true; return; }
            const p = points[i];
            cross.setAttribute('x1', x(p.x)); cross.setAttribute('x2', x(p.x));
            cross.setAttribute('visibility', 'visible');
            tip.replaceChildren(...[
                h('div', { className: 'tip-head' }, String(p.x)),
                ...series.map((s, si) => h('div', { className: 'tip-row' },
                    h('i', { className: `key ${s.className}` }),
                    h('b', {}, p.values[si] == null ? '–' : format(p.values[si])), ' ', s.name)),
                p.detail ? h('div', { className: 'tip-detail' }, p.detail) : null,
            ].filter(Boolean));
            tip.hidden = false;
            // Beside the crosshair (not over the data it describes), on the side with room.
            const cx = x(p.x), tw = tip.offsetWidth;
            const left = cx < width / 2 ? cx + 12 : cx - tw - 12;
            tip.style.left = `${Math.min(Math.max(0, left), width - tw)}px`;
        };
        const nearest = clientX => {
            const r = root.getBoundingClientRect();
            const px = ((clientX - r.left) / r.width) * width;
            let best = 0;
            points.forEach((p, i) => { if (Math.abs(x(p.x) - px) < Math.abs(x(points[best].x) - px)) best = i; });
            return best;
        };
        hit.addEventListener('pointermove', e => show(nearest(e.clientX)));
        hit.addEventListener('pointerleave', () => show(null));
        root.addEventListener('focus', () => show(active ?? points.length - 1));
        root.addEventListener('blur', () => show(null));
        root.addEventListener('keydown', e => {
            if (e.key === 'ArrowLeft') show(Math.max(0, (active ?? points.length) - 1));
            else if (e.key === 'ArrowRight') show(Math.min(points.length - 1, (active ?? -1) + 1));
            else return;
            e.preventDefault();
        });

        plot.querySelector('svg')?.remove();
        plot.prepend(root);
        if (active != null) show(active);
    };

    draw();
    let lastWidth = plot.clientWidth;
    new ResizeObserver(() => {
        if (plot.clientWidth !== lastWidth) { lastWidth = plot.clientWidth; draw(); }
    }).observe(plot);
}
