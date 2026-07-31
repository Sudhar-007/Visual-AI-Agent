import { api, ApiError, getToken, setToken, clearToken, readTokenFromFragment } from './api.js';
import { barChart, hourHeatmap } from './charts.js';
import { renderTimeline } from './timeline.js';
import { formatCount, formatDuration, rangeToParams, titleCase } from './format.js';

const $ = (id) => document.getElementById(id);

const state = {
  range: 'today',
  category: '',
  nextBefore: null,
  summary: null,
};

// --- auth gate --------------------------------------------------------------

function showGate(message) {
  $('gate').hidden = false;
  $('app').hidden = true;
  if (message) {
    $('gate-error').textContent = message;
    $('gate-error').hidden = false;
  }
}

$('token-btn').addEventListener('click', async () => {
  const value = $('token-input').value.trim();
  if (!value) return;

  setToken(value);
  $('gate-error').hidden = true;

  try {
    await start();
  } catch (err) {
    clearToken();
    showGate(err instanceof ApiError && err.status === 401 ? 'That token was not accepted.' : err.message);
  }
});

$('token-input').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') $('token-btn').click();
});

$('signout-btn').addEventListener('click', () => {
  clearToken();
  window.location.reload();
});

// --- filters ----------------------------------------------------------------

for (const button of document.querySelectorAll('.range')) {
  button.addEventListener('click', () => {
    state.range = button.dataset.range;
    for (const other of document.querySelectorAll('.range')) {
      other.setAttribute('aria-pressed', String(other === button));
    }
    void refresh();
  });
}

$('category-filter').addEventListener('change', (event) => {
  state.category = event.target.value;
  void loadTimeline({ append: false });
});

$('more-btn').addEventListener('click', () => void loadTimeline({ append: true }));

// --- rendering --------------------------------------------------------------

function renderTiles(summary) {
  const { totals, categories } = summary;
  const trackedMs = categories.reduce((sum, row) => sum + row.ms, 0);
  const topCategory = categories[0];

  const tiles = [
    { label: 'Time tracked', value: formatDuration(trackedMs), foot: 'Across all categories' },
    {
      label: 'Top activity',
      value: topCategory ? titleCase(topCategory.category) : '—',
      foot: topCategory ? formatDuration(topCategory.ms) : 'Nothing yet',
    },
    { label: 'Frames captured', value: formatCount(totals.frames), foot: `${formatCount(totals.events)} activity events` },
    {
      label: 'Quota saved',
      value: formatCount(totals.deduplicated),
      // The headline number for the project's central constraint: every one of
      // these is a model request that never had to happen.
      foot: 'Frames reused instead of re-analysed',
    },
  ];

  $('tiles').replaceChildren(
    ...tiles.map((tile) => {
      const node = document.createElement('dl');
      node.className = 'tile';

      const term = document.createElement('dt');
      term.textContent = tile.label;

      const value = document.createElement('dd');
      value.textContent = tile.value;

      const foot = document.createElement('p');
      foot.className = 'foot';
      foot.textContent = tile.foot;

      node.append(term, value, foot);
      return node;
    }),
  );

  if (totals.pending_analysis > 0) {
    $('timeline-sub').textContent = `What the vision model saw, newest first. ${formatCount(totals.pending_analysis)} still being analysed.`;
  } else {
    $('timeline-sub').textContent = 'What the vision model saw, newest first.';
  }
}

function renderCharts(summary) {
  barChart($('category-chart'), {
    unitLabel: 'Time',
    items: summary.categories.slice(0, 8).map((row) => ({
      label: titleCase(row.category),
      value: row.ms,
      formatted: formatDuration(row.ms),
      tooltip: `${formatDuration(row.ms)} across ${formatCount(row.frames)} frames`,
    })),
    emptyMessage: 'No analysed frames in this range yet.',
  });

  barChart($('domain-chart'), {
    unitLabel: 'Time',
    items: summary.domains
      .filter((row) => row.ms > 0)
      .slice(0, 8)
      .map((row) => ({
        label: row.domain,
        value: row.ms,
        formatted: formatDuration(row.ms),
        tooltip: `${formatDuration(row.ms)} across ${formatCount(row.events)} events`,
      })),
    emptyMessage: 'No focus time recorded in this range yet.',
  });

  hourHeatmap($('hour-chart'), { hours: summary.hours });
}

function syncCategoryOptions(summary) {
  const select = $('category-filter');
  const current = select.value;

  const options = [{ value: '', label: 'All' }].concat(
    summary.categories.map((row) => ({ value: row.category, label: titleCase(row.category) })),
  );

  select.replaceChildren(
    ...options.map(({ value, label }) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      return option;
    }),
  );

  // Keep the user's selection across a range change if it still exists.
  select.value = options.some((option) => option.value === current) ? current : '';
  state.category = select.value;
}

// --- data -------------------------------------------------------------------

async function loadTimeline({ append }) {
  const params = {
    ...rangeToParams(state.range),
    category: state.category,
    limit: 25,
    ...(append && state.nextBefore ? { before: state.nextBefore } : {}),
  };

  const { items, nextBefore } = await api.timeline(params);
  state.nextBefore = nextBefore;

  renderTimeline($('timeline'), items, { append });

  const isEmpty = !append && items.length === 0;
  $('timeline-empty').hidden = !isEmpty;
  $('more-btn').hidden = !nextBefore;
}

async function refresh() {
  const summary = await api.summary(rangeToParams(state.range));
  state.summary = summary;
  state.nextBefore = null;

  renderTiles(summary);
  renderCharts(summary);
  syncCategoryOptions(summary);
  await loadTimeline({ append: false });
}

async function start() {
  const me = await api.me();

  $('gate').hidden = true;
  $('app').hidden = false;
  $('device-line').textContent = `${me.name} · connected since ${new Date(me.createdAt).toLocaleDateString()}`;

  await refresh();
}

// Charts are drawn at the container's measured width, so a resize needs a redraw.
let resizeTimer = null;
window.addEventListener('resize', () => {
  if (!state.summary) return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => renderCharts(state.summary), 150);
});

// --- boot -------------------------------------------------------------------

const fragmentToken = readTokenFromFragment();
if (fragmentToken) setToken(fragmentToken);

if (!getToken()) {
  showGate();
} else {
  start().catch((err) => {
    clearToken();
    showGate(
      err instanceof ApiError && err.status === 401
        ? 'That token is no longer valid. Re-enroll from the extension.'
        : `Could not reach the agent server: ${err.message}`,
    );
  });
}
