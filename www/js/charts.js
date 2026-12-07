/**
 * Tiny SVG chart helpers (no dependencies).
 * Exposed as window.Charts so the app works when opened directly from disk.
 */
(function () {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';

  function el(tag, attrs, parent) {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, v);
    if (parent) parent.appendChild(node);
    return node;
  }

  function addTitle(node, text) {
    el('title', {}, node).textContent = text;
  }

  /**
   * Donut chart.
   * @param {SVGElement} svg  - target with viewBox 0 0 120 120
   * @param {{label:string, value:number, color:string}[]} segments
   * @param {string} centerText
   * @param {string} centerSub
   */
  function donut(svg, segments, centerText, centerSub) {
    svg.replaceChildren();
    const cx = 60, cy = 60, r = 46, width = 14;
    const circumference = 2 * Math.PI * r;
    const total = segments.reduce((a, s) => a + s.value, 0);

    el('circle', { cx, cy, r, fill: 'none', 'stroke-width': width, class: 'chart-track' }, svg);

    if (total > 0) {
      const gap = segments.length > 1 ? 1.2 : 0; // small visual gap between slices
      let offset = 0;
      for (const s of segments) {
        const len = (s.value / total) * circumference;
        const visible = Math.max(len - gap, 0.01);
        const arc = el('circle', {
          cx, cy, r,
          fill: 'none',
          stroke: s.color,
          'stroke-width': width,
          'stroke-dasharray': `${visible} ${circumference - visible}`,
          'stroke-dashoffset': -offset,
          transform: `rotate(-90 ${cx} ${cy})`,
        }, svg);
        addTitle(arc, `${s.label}: ${s.display || s.value}`);
        offset += len;
      }
    }

    const t = el('text', {
      x: cx, y: cy - 1, 'text-anchor': 'middle', 'font-size': 13, 'font-weight': 700, class: 'chart-text',
    }, svg);
    t.textContent = centerText;
    const sub = el('text', {
      x: cx, y: cy + 13, 'text-anchor': 'middle', 'font-size': 8, class: 'chart-muted',
    }, svg);
    sub.textContent = centerSub;
  }

  /**
   * Vertical bar chart.
   * @param {SVGElement} svg - target with viewBox 0 0 340 170
   * @param {{key:string, label:string, value:number, display:string, short:string}[]} data
   * @param {string} currentKey - bar to highlight
   * @param {(key:string) => void} onSelect - called when a bar is clicked
   */
  function bars(svg, data, currentKey, onSelect) {
    svg.replaceChildren();
    const W = 340, H = 170, top = 20, bottom = 24, side = 8;
    const plotH = H - top - bottom;
    const max = Math.max(...data.map(d => d.value), 1);
    const slot = (W - side * 2) / data.length;
    const barW = Math.min(slot * 0.56, 38);

    el('line', { x1: side, x2: W - side, y1: H - bottom + 0.5, y2: H - bottom + 0.5, class: 'chart-track', 'stroke-width': 1 }, svg);

    data.forEach((d, i) => {
      const x = side + slot * i + (slot - barW) / 2;
      const h = d.value > 0 ? Math.max((d.value / max) * plotH, 2) : 0;
      const y = H - bottom - h;

      // Invisible full-height hit area makes small bars easy to click.
      const hit = el('rect', { x: side + slot * i, y: top - 14, width: slot, height: plotH + 14, fill: 'transparent', class: 'bar-hit' }, svg);
      addTitle(hit, `${d.label}: ${d.display}`);
      hit.addEventListener('click', () => onSelect && onSelect(d.key));

      const bar = el('rect', {
        x, y, width: barW, height: h, rx: 5,
        class: 'bar' + (d.key === currentKey ? ' current' : ''),
      }, svg);
      bar.style.pointerEvents = 'none';

      if (d.value > 0) {
        const v = el('text', { x: x + barW / 2, y: y - 5, 'text-anchor': 'middle', 'font-size': 9.5, class: 'chart-muted' }, svg);
        v.textContent = d.short;
      }
      const lbl = el('text', {
        x: x + barW / 2, y: H - 8, 'text-anchor': 'middle', 'font-size': 10.5,
        class: d.key === currentKey ? 'chart-text' : 'chart-muted',
        'font-weight': d.key === currentKey ? 600 : 400,
      }, svg);
      lbl.textContent = d.label;
    });
  }

  window.Charts = { donut, bars };
})();
