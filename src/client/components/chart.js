import { h, s } from '../lib/dom.js';
import { formatShortDate } from '../lib/format.js';

const PLOT_HEIGHT = 150;
const TOP = 10;
const BOTTOM = 26;
const HEIGHT = TOP + PLOT_HEIGHT + BOTTOM;
const MIN_STEP = 9;
const LABEL_GAP = 66;

/**
 * points: [{ date, value: number | null, partial: boolean }]
 * A null value is drawn as a shaded gap; zero is drawn on the baseline.
 */
export function createChart({ type, label, points, ticks, formatTick, describe }) {
  const max = ticks.at(-1);
  const y = (value) => TOP + PLOT_HEIGHT * (1 - value / max);
  const readout = h('p', { class: 'chart-readout', 'aria-live': 'polite' });
  const axis = s(
    'svg',
    { class: 'chart-axis', width: 46, height: HEIGHT, 'aria-hidden': 'true' },
    ticks.map((tick) => s('text', { x: 38, y: y(tick) + 4, 'text-anchor': 'end' }, formatTick(tick))),
  );
  const scroll = h('div', {
    class: 'chart-scroll',
    tabindex: '0',
    role: 'group',
    'aria-label': `${label}。左右の矢印キーで日付を移動できます`,
  });
  let step = 0;
  let cursor = points.length - 1;
  let marker = null;

  function drawBars() {
    const width = Math.min(26, step * 0.68);
    return points.map(({ value, partial }, index) => {
      if (value === null) return null;
      const height = Math.max(2, (PLOT_HEIGHT * value) / max);
      return s('rect', {
        class: partial ? 'chart-bar is-partial' : 'chart-bar',
        x: index * step + (step - width) / 2,
        y: TOP + PLOT_HEIGHT - height,
        width,
        height,
        rx: Math.min(2, height / 2),
      });
    });
  }

  function drawLine() {
    const center = (index) => index * step + step / 2;
    const runs = [];
    points.forEach(({ value }, index) => {
      if (value === null) return;
      if (index > 0 && points[index - 1].value !== null) runs.at(-1).push(index);
      else runs.push([index]);
    });
    return [
      runs
        .filter((run) => run.length > 1)
        .map((run) =>
          s('polyline', {
            class: 'chart-line',
            points: run.map((index) => `${center(index)},${y(points[index].value)}`).join(' '),
          }),
        ),
      points.map(({ value, partial }, index) =>
        value === null
          ? null
          : s('circle', {
              class: partial ? 'chart-point is-partial' : 'chart-point',
              cx: center(index),
              cy: y(value),
              r: step < 14 ? 2.5 : 3.5,
            }),
      ),
    ];
  }

  function drawLabels() {
    const every = Math.max(1, Math.ceil(LABEL_GAP / step));
    const labels = [];
    for (let index = points.length - 1; index >= 0; index -= every) {
      const { date } = points[index];
      const older = points[index - every]?.date;
      const showYear = !older || older.slice(0, 4) !== date.slice(0, 4);
      const center = index * step + step / 2;
      const isLast = index === points.length - 1;
      labels.push(
        s(
          'text',
          {
            x: isLast && step < 50 ? points.length * step - 2 : center,
            y: HEIGHT - 7,
            'text-anchor': isLast && step < 50 ? 'end' : center < 28 ? 'start' : 'middle',
          },
          formatShortDate(date, { year: showYear && points.length > 31 }),
        ),
      );
    }
    return labels;
  }

  function moveCursor(index, { reveal = false } = {}) {
    cursor = Math.min(points.length - 1, Math.max(0, index));
    readout.textContent = describe(points[cursor]);
    marker?.setAttribute('x', cursor * step);
    if (!reveal) return;
    const left = cursor * step;
    if (left < scroll.scrollLeft) scroll.scrollLeft = left;
    else if (left + step > scroll.scrollLeft + scroll.clientWidth) scroll.scrollLeft = left + step - scroll.clientWidth;
  }

  function draw(available) {
    const isFirst = step === 0;
    step = Math.max(MIN_STEP, available / points.length);
    const width = Math.max(1, Math.floor(step * points.length));
    marker = s('rect', { class: 'chart-marker', x: 0, y: TOP, width: step, height: PLOT_HEIGHT });
    const svg = s(
      'svg',
      { width, height: HEIGHT, 'aria-hidden': 'true' },
      points.map(({ value }, index) =>
        value === null ? s('rect', { class: 'chart-gap', x: index * step, y: TOP, width: step, height: PLOT_HEIGHT }) : null,
      ),
      ticks.map((tick) => s('line', { class: 'chart-grid', x1: 0, x2: width, y1: y(tick), y2: y(tick) })),
      marker,
      type === 'bar' ? drawBars() : drawLine(),
      drawLabels(),
    );
    svg.addEventListener('pointermove', (event) => pointTo(event));
    svg.addEventListener('pointerdown', (event) => pointTo(event));
    scroll.replaceChildren(svg);
    moveCursor(cursor);
    if (isFirst) scroll.scrollLeft = scroll.scrollWidth;
  }

  function pointTo(event) {
    const offset = event.clientX - event.currentTarget.getBoundingClientRect().left;
    const index = Math.floor(offset / step);
    if (index !== cursor) moveCursor(index);
  }

  scroll.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const target = { ArrowLeft: cursor - 1, ArrowRight: cursor + 1, Home: 0, End: points.length - 1 }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    moveCursor(target, { reveal: true });
  });

  let lastWidth = 0;
  new ResizeObserver(([entry]) => {
    const width = Math.floor(entry.contentRect.width);
    if (width === 0 || width === lastWidth) return;
    lastWidth = width;
    draw(width);
  }).observe(scroll);

  readout.textContent = describe(points[cursor]);
  return h('div', { class: 'chart' }, readout, h('div', { class: 'chart-body' }, axis, scroll));
}
