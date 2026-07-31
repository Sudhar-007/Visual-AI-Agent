import { formatCount } from './format.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

const el = (name, attrs = {}) => {
  const node = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== undefined && value !== null) node.setAttribute(key, String(value));
  }
  return node;
};

// --- tooltip ----------------------------------------------------------------

const tooltip = () => document.getElementById('tooltip');

function showTooltip(event, title, detail) {
  const node = tooltip();
  if (!node) return;

  node.replaceChildren();
  const strong = document.createElement('strong');
  strong.textContent = title;
  node.append(strong, document.createTextNode(detail));
  node.hidden = false;

  // Positioned via CSSOM rather than a style attribute — the page runs under a
  // strict CSP with no 'unsafe-inline'.
  const padding = 14;
  const rect = node.getBoundingClientRect();
  const left = Math.min(event.clientX + padding, window.innerWidth - rect.width - 8);
  const top = Math.max(8, event.clientY - rect.height - padding);
  node.style.left = `${left}px`;
  node.style.top = `${top}px`;
}

function hideTooltip() {
  const node = tooltip();
  if (node) node.hidden = true;
}

function bindTooltip(target, title, detail) {
  target.addEventListener('mousemove', (event) => showTooltip(event, title, detail));
  target.addEventListener('mouseleave', hideTooltip);
  // Keyboard parity: focusing a bar announces the same content.
  target.addEventListener('focus', (event) => {
    const box = event.target.getBoundingClientRect();
    showTooltip({ clientX: box.left + box.width / 2, clientY: box.bottom }, title, detail);
  });
  target.addEventListener('blur', hideTooltip);
}

// --- shapes -----------------------------------------------------------------

/**
 * A bar whose *data end* is rounded and whose baseline end is square, so the
 * mark stays visually anchored to the axis it grows from.
 */
function barPath(x0, x1, y, height, radius = 4) {
  const width = x1 - x0;
  if (width <= radius) return `M${x0},${y} h${Math.max(width, 0)} v${height} h${-Math.max(width, 0)} Z`;

  return [
    `M${x0},${y}`,
    `H${x1 - radius}`,
    `Q${x1},${y} ${x1},${y + radius}`,
    `V${y + height - radius}`,
    `Q${x1},${y + height} ${x1 - radius},${y + height}`,
    `H${x0}`,
    'Z',
  ].join(' ');
}

function emptyState(container, message) {
  container.replaceChildren();
  const paragraph = document.createElement('p');
  paragraph.className = 'no-data';
  paragraph.textContent = message;
  container.append(paragraph);
}

// --- horizontal bar chart ---------------------------------------------------

/**
 * Ranked horizontal bars in a single hue.
 *
 * Deliberately not one colour per bar: these categories are nominal, and a
 * value-ramp across them would double-encode bar length as hue, burning the one
 * free channel on information the length already carries.
 */
export function barChart(container, { items, emptyMessage = 'No data in this range.', unitLabel }) {
  if (!items || items.length === 0) return emptyState(container, emptyMessage);

  const rowHeight = 30;
  const barHeight = 16;
  const labelWidth = 132;
  const valueWidth = 62;
  const width = Math.max(container.clientWidth || 460, 320);
  const plotLeft = labelWidth;
  const plotRight = width - valueWidth;
  const plotWidth = Math.max(plotRight - plotLeft, 40);
  const height = items.length * rowHeight + 8;

  const max = Math.max(...items.map((item) => item.value), 1);
  const svg = el('svg', {
    width,
    height,
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': `${unitLabel ?? 'Values'} by ${items.length} categories`,
  });

  // Recessive hairline baseline; no dashes, no heavy grid.
  svg.append(el('line', { x1: plotLeft, y1: 2, x2: plotLeft, y2: height - 6, class: 'axis' }));

  items.forEach((item, index) => {
    // 2px surface gap between adjacent bars comes from the row/bar difference.
    const y = index * rowHeight + 6;
    const barWidth = (item.value / max) * plotWidth;

    const label = el('text', {
      x: plotLeft - 10,
      y: y + barHeight / 2 + 4,
      'text-anchor': 'end',
      class: 'bar-label',
    });
    label.textContent = item.label;
    svg.append(label);

    const bar = el('path', {
      d: barPath(plotLeft, plotLeft + Math.max(barWidth, 1), y, barHeight),
      fill: 'var(--series-1)',
      tabindex: '0',
      role: 'listitem',
      'aria-label': `${item.label}: ${item.formatted}`,
    });
    bindTooltip(bar, item.label, item.tooltip ?? item.formatted);
    svg.append(bar);

    // Direct value labels — also the relief the palette's contrast WARN requires.
    const value = el('text', {
      x: plotLeft + Math.max(barWidth, 1) + 8,
      y: y + barHeight / 2 + 4,
      class: 'bar-value',
    });
    value.textContent = item.formatted;
    svg.append(value);
  });

  container.replaceChildren(svg);
}

// --- hourly heatmap ---------------------------------------------------------

const SEQ_STEPS = ['var(--seq-100)', 'var(--seq-250)', 'var(--seq-400)', 'var(--seq-550)', 'var(--seq-700)'];

/**
 * Activity by hour as a single-hue sequential strip. One hue light-to-dark,
 * never a rainbow — magnitude has a natural order and the ramp must show it.
 */
export function hourHeatmap(container, { hours, emptyMessage = 'No activity recorded yet.' }) {
  const counts = new Array(24).fill(0);
  for (const row of hours ?? []) counts[row.hour] = row.frames;

  const total = counts.reduce((sum, value) => sum + value, 0);
  if (total === 0) return emptyState(container, emptyMessage);

  const max = Math.max(...counts);
  const gap = 2;
  const width = Math.max(container.clientWidth || 620, 360);
  const cell = (width - gap * 23) / 24;
  const cellHeight = 38;
  const height = cellHeight + 22;

  const svg = el('svg', {
    width,
    height,
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': 'Frames captured per hour of the day',
  });

  counts.forEach((count, hour) => {
    const x = hour * (cell + gap);
    // Index into the ramp by share of the busiest hour; 0 stays at the surface.
    const stepIndex = count === 0 ? -1 : Math.min(SEQ_STEPS.length - 1, Math.floor((count / max) * SEQ_STEPS.length - 1e-9));

    const rect = el('rect', {
      x,
      y: 0,
      width: cell,
      height: cellHeight,
      rx: 3,
      fill: stepIndex === -1 ? 'var(--grid)' : SEQ_STEPS[stepIndex],
      tabindex: '0',
      'aria-label': `${hour}:00 — ${count} frames`,
    });
    bindTooltip(
      rect,
      `${String(hour).padStart(2, '0')}:00`,
      `${formatCount(count)} frame${count === 1 ? '' : 's'}`,
    );
    svg.append(rect);

    // Label every third hour to keep the axis readable at narrow widths.
    if (hour % 3 === 0) {
      const tick = el('text', {
        x: x + cell / 2,
        y: cellHeight + 15,
        'text-anchor': 'middle',
        class: 'tick',
      });
      tick.textContent = String(hour).padStart(2, '0');
      svg.append(tick);
    }
  });

  container.replaceChildren(svg);
}
