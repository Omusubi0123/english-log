// Minimal element builder. Strings always become text nodes, so stored content can
// never be interpreted as markup.

const SVG_NS = 'http://www.w3.org/2000/svg';
const PROPERTIES = new Set(['value', 'checked', 'disabled', 'open']);

function applyProps(element, props) {
  for (const [name, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
    else if (name === 'dataset') Object.assign(element.dataset, value);
    else if (PROPERTIES.has(name) && name in element) element[name] = value;
    else element.setAttribute(name, value === true ? '' : String(value));
  }
}

function appendChildren(element, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    element.append(child instanceof Node ? child : String(child));
  }
}

export function h(tag, props, ...children) {
  const element = document.createElement(tag);
  // Children first: a <select> value only sticks once its options exist.
  appendChildren(element, children);
  applyProps(element, props);
  return element;
}

export function s(tag, props, ...children) {
  const element = document.createElementNS(SVG_NS, tag);
  appendChildren(element, children);
  applyProps(element, props);
  return element;
}

const ICONS = {
  journal: ['M3 2.5h8.5a1.5 1.5 0 0 1 1.5 1.5v9.5H4.5A1.5 1.5 0 0 1 3 12z', 'M6 5.5h4', 'M6 8.5h4'],
  stats: ['M2.5 13.5h11', 'M4.5 11V8', 'M8 11V3', 'M11.5 11V5.5'],
  phrases: ['M2.5 5.5h8v8h-8z', 'M5.5 5.5v-3h8v8h-3'],
  vocabulary: ['M8 4C6.5 2.8 4.5 2.8 2.5 3.3v9.2c2-.5 4-.5 5.5.7 1.5-1.2 3.5-1.2 5.5-.7V3.3c-2-.5-4-.5-5.5.7z', 'M8 4v9'],
  data: ['M8 2.5v7', 'M5 6.5l3 3 3-3', 'M2.5 10.5v3h11v-3'],
  left: ['M10 3.5L5.5 8l4.5 4.5'],
  right: ['M6 3.5L10.5 8 6 12.5'],
  check: ['M3 8.5l3.5 3.5L13 4.5'],
  note: ['M3.5 2.5h9v11h-9z', 'M6 5.5h4', 'M6 8h4', 'M6 10.5h2'],
  later: ['M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11z', 'M8 5v3.2l2 1.3'],
  shuffle: ['M2.5 4.5h2.2l6 7h2.8', 'M2.5 11.5h2.2l1.8-2.1', 'M9 6.6l1.7-2.1h2.8', 'M11.7 2.7l1.8 1.8-1.8 1.8', 'M11.7 9.7l1.8 1.8-1.8 1.8'],
  alert: ['M8 2.5L14 13H2z', 'M8 6.5v3', 'M8 11.2v.1'],
};

export function icon(name) {
  return s(
    'svg',
    { class: 'icon', viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true', focusable: 'false' },
    ICONS[name].map((d) => s('path', { d })),
  );
}

export function srOnly(text) {
  return h('span', { class: 'sr-only' }, text);
}

/** Re-renders a region without losing the keyboard position of marked controls. */
export function keepFocus(container, render) {
  const active = document.activeElement;
  const key = container.contains(active) ? active.dataset.focusKey : undefined;
  render();
  if (key === undefined) return;
  const target = container.querySelector(`[data-focus-key="${CSS.escape(key)}"]`);
  if (target && !target.disabled) target.focus();
  else container.querySelector('[data-focus-fallback]')?.focus();
}
