import { errorState, loadingState } from './components/common.js';
import { h, icon } from './lib/dom.js';
import { formatTimestamp } from './lib/format.js';
import { loadDays, store } from './lib/store.js';
import { createData } from './views/data.js';
import { createJournal } from './views/journal.js';
import { createPhrases } from './views/phrases.js';
import { createStats } from './views/stats.js';
import { createVocabulary } from './views/vocabulary-enhanced.js';

const STALE_AFTER_MS = 10 * 60 * 1000;
const ROUTES = {
  journal: { label: '日誌', create: createJournal },
  stats: { label: '統計', create: createStats },
  phrases: { label: 'フレーズ', create: createPhrases },
  vocabulary: { label: '単語集', create: createVocabulary },
  data: { label: 'データ', create: createData },
};

const main = document.getElementById('main');
const nav = document.getElementById('nav');
const note = document.getElementById('sidebar-note');
const toast = document.getElementById('toast');

let current = null;
let toastTimer = 0;

const context = {
  navigate(route, params = {}) {
    const query = new URLSearchParams(params).toString();
    const hash = `#/${route}${query ? `?${query}` : ''}`;
    if (location.hash === hash) renderRoute();
    else location.hash = hash;
  },
  notify(message, tone = 'info') {
    clearTimeout(toastTimer);
    toast.hidden = false;
    toast.dataset.tone = tone;
    toast.textContent = message;
    toastTimer = setTimeout(() => {
      toast.hidden = true;
    }, 5000);
  },
  async reload() {
    await loadDays();
    renderNote();
  },
};

function parseRoute() {
  const [path, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
  return { name: Object.hasOwn(ROUTES, path) ? path : 'journal', params: Object.fromEntries(new URLSearchParams(query)) };
}

function renderNav(active) {
  nav.replaceChildren(
    ...Object.entries(ROUTES).map(([name, { label }]) =>
      h('a', { href: `#/${name}`, 'aria-current': name === active ? 'page' : null }, icon(name), h('span', {}, label)),
    ),
  );
}

function renderNote() {
  const latest = store.days.reduce((value, day) => (day.updatedAt > value ? day.updatedAt : value), '');
  note.textContent = latest ? `最終更新 ${formatTimestamp(latest, store.timeZone)}（${store.timeZone}）` : '';
}

function renderRoute() {
  const { name, params } = parseRoute();
  if (current?.name === name) {
    current.view.update(params);
    return;
  }
  const isFirst = current === null;
  current?.view.destroy?.();
  const view = ROUTES[name].create(context);
  current = { name, view };
  document.title = `${ROUTES[name].label} - English Log`;
  renderNav(name);
  main.replaceChildren(view.el);
  view.update(params);
  if (!isFirst) {
    window.scrollTo(0, 0);
    main.querySelector('h1')?.focus({ preventScroll: true });
  }
}

async function start() {
  main.replaceChildren(loadingState());
  try {
    await context.reload();
  } catch (error) {
    main.replaceChildren(errorState(error, start));
    return;
  }
  renderRoute();
}

window.addEventListener('hashchange', () => {
  if (store.loadedAt > 0) renderRoute();
});

document.getElementById('skip-link').addEventListener('click', (event) => {
  // The hash is used for routing, so the default jump must not change it.
  event.preventDefault();
  main.focus();
});

document.addEventListener('keydown', (event) => {
  if (event.key !== '/' || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.target.closest?.('input, select, textarea')) return;
  const search = main.querySelector('[data-search]');
  if (!search) return;
  event.preventDefault();
  search.focus();
});

document.addEventListener('visibilitychange', async () => {
  if (document.hidden || store.loadedAt === 0 || Date.now() - store.loadedAt < STALE_AFTER_MS) return;
  if (!current?.view.refresh) return;
  try {
    await context.reload();
    current.view.refresh();
  } catch {
    // Keep showing what is already on screen; the next visit tries again.
  }
});

renderNav(parseRoute().name);
start();
