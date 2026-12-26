// Shared pictures: ten little trains, and the key that explains them.
import { el } from './common.js';
import { BUCKETS, outOfTen, share, clearlyApart } from '../lib/tally.mjs';

export const LOOK = {
  on: { label: 'On time', hint: 'up to 5 min late', color: 'var(--good)' },
  late: { label: 'Late', hint: '6 to 15 min', color: 'var(--warning)' },
  very: { label: 'Very late', hint: 'over 15 min', color: 'var(--critical)' },
  none: { label: 'Canceled or cut short', hint: '', color: 'var(--muted)' },
};
export function tenTrains(t) {
  const ten = outOfTen(t);
  if (!ten) return el('div', { class: 'ten empty' }, 'No trips');
  const text = BUCKETS.filter(k => ten[k]).map(k => `${ten[k]} ${LOOK[k].label.toLowerCase()}`).join(', ');
  return el('div', { class: 'ten', role: 'img', 'aria-label': `Out of 10 trains: ${text}`, title: `Out of 10 trains: ${text}` },
    ...BUCKETS.flatMap(k => Array.from({ length: ten[k] }, () => el('i', { class: k, style: `--c:${LOOK[k].color}` }))));
}
export const key = () => el('ul', { class: 'key' }, ...BUCKETS.map(k => el('li', {}, el('i', { class: k, style: `--c:${LOOK[k].color}` }), LOOK[k].label, LOOK[k].hint ? el('small', {}, ` ${LOOK[k].hint}`) : '')));
export const spanText = n => { const h = Math.floor(n / 60), m = Math.round(n % 60); return h ? `${h.toLocaleString('en-US')} hr ${m} min` : `${m} min`; };

const pct = t => `${Math.round(100 * share(t))}%`;
const list = a => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a.at(-1)}`);
/** Name a line as last or first only if it is clearly apart from the others; otherwise say it's a tie. */
export function verdict(lines) {
  const end = (order, one, tie) => {
    const tied = order.filter(l => l === order[0] || !clearlyApart(l.all, order[0].all));
    if (tied.length > 4) return [`Too close to say which line is ${tie}. `];
    return tied.length === 1 ? [el('strong', {}, order[0].name), ` ${one} (${pct(order[0].all)}). `]
      : [el('strong', {}, list(tied.map(l => l.name))), ` are too close to call for ${tie}. `];
  };
  if (lines.length < 2) return [];
  return [...end(lines, 'was on time least often', 'least on time'), ...end([...lines].reverse(), 'was on time most often', 'most on time')];
}
