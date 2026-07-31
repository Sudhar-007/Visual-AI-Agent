import { api } from './api.js';
import { categoryColor, formatDateTime, titleCase } from './format.js';

/**
 * Renders one timeline entry: the screenshot, what the model made of it, and an
 * honest label for where that reading came from.
 */
function renderEntry(item) {
  const entry = document.createElement('article');
  entry.className = 'entry';

  // --- thumbnail ---
  if (item.analysisState === 'sensitive_discarded') {
    const placeholder = document.createElement('div');
    placeholder.className = 'thumb thumb-missing';
    placeholder.textContent = 'Image deleted — flagged as sensitive';
    entry.append(placeholder);
  } else {
    const image = document.createElement('img');
    image.className = 'thumb';
    image.loading = 'lazy';
    image.alt = item.analysis?.summary ?? `Screenshot of ${item.domain ?? 'a page'}`;
    image.src = api.imageUrl(item.frameId);
    image.addEventListener('error', () => {
      const placeholder = document.createElement('div');
      placeholder.className = 'thumb thumb-missing';
      placeholder.textContent = 'Image unavailable';
      image.replaceWith(placeholder);
    });
    entry.append(image);
  }

  // --- body ---
  const body = document.createElement('div');
  body.className = 'entry-body';

  const head = document.createElement('div');
  head.className = 'entry-head';

  const time = document.createElement('span');
  time.className = 'time';
  time.textContent = formatDateTime(item.ts);
  head.append(time);

  if (item.analysis?.category) {
    const chip = document.createElement('span');
    chip.className = 'chip';

    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.style.background = categoryColor(item.analysis.category);

    // The name is always present; the dot only reinforces it.
    chip.append(dot, document.createTextNode(titleCase(item.analysis.category)));
    head.append(chip);
  }

  if (item.analysisState === 'sensitive_discarded') {
    const badge = document.createElement('span');
    badge.className = 'badge-discarded';
    badge.textContent = 'Sensitive';
    head.append(badge);
  }

  body.append(head);

  const summary = document.createElement('p');
  summary.className = 'summary';
  summary.textContent =
    item.analysis?.summary ??
    (item.analysisState === 'pending' ? 'Waiting to be analysed…' : 'No analysis available.');
  body.append(summary);

  const meta = document.createElement('p');
  meta.className = 'meta';
  meta.textContent = item.title ? `${item.title} · ${item.domain ?? ''}` : item.domain ?? '';

  if (item.analysis) {
    const source = document.createElement('span');
    source.className = 'source';
    // Says plainly whether a model looked at the pixels, copied a neighbour, or
    // guessed from the domain. Never presents a heuristic guess as model output.
    const description = {
      model: `${item.analysis.model ?? item.analysis.provider}`,
      reused: 'reused from an identical frame',
      heuristic: 'classified from domain and title',
    }[item.analysis.source] ?? item.analysis.source;

    source.textContent = ` · ${description}`;
    meta.append(source);
  }
  body.append(meta);

  if (item.analysis?.entities?.length) {
    const list = document.createElement('ul');
    list.className = 'entities';
    for (const value of item.analysis.entities) {
      const listItem = document.createElement('li');
      listItem.textContent = value;
      list.append(listItem);
    }
    body.append(list);
  }

  entry.append(body);
  return entry;
}

export function renderTimeline(container, items, { append = false } = {}) {
  const nodes = items.map(renderEntry);
  if (append) container.append(...nodes);
  else container.replaceChildren(...nodes);
}
