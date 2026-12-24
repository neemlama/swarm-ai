// Compares two versions of a file line by line (Myers' algorithm).

export const lines = (text) => { const list = (text ?? '').split(/\r?\n/); if (list.at(-1) === '') list.pop(); return list; };

const LIMIT = 1200; // beyond this many differences the file was rewritten, and is shown that way

/** Rows of { t: ' ' | '-' | '+', a: old line number, b: new line number, s: text }. */
export function diff(before, after) {
  const a = lines(before);
  const b = lines(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const same = (i, j) => ({ t: ' ', a: i + 1, b: j + 1, s: b[j] });
  const middle = myers(a.slice(head, a.length - tail), b.slice(head, b.length - tail)).map(([t, i, j]) => (
    t === ' ' ? same(head + i, head + j) : t === '-' ? { t, a: head + i + 1, s: a[head + i] } : { t, b: head + j + 1, s: b[head + j] }));
  return [
    ...Array.from({ length: head }, (_, i) => same(i, i)),
    ...middle,
    ...Array.from({ length: tail }, (_, i) => same(a.length - tail + i, b.length - tail + i)),
  ];
}

function myers(a, b) {
  const all = () => [...a.map((_, i) => ['-', i]), ...b.map((_, j) => ['+', 0, j])];
  if (!a.length || !b.length) return all();
  const furthest = new Map([[1, 0]]);
  const trace = [];
  for (let d = 0; d <= Math.min(a.length + b.length, LIMIT); d++) {
    trace.push(new Map(furthest));
    for (let k = -d; k <= d; k += 2) {
      const down = k === -d || (k !== d && (furthest.get(k - 1) ?? -1) < (furthest.get(k + 1) ?? -1));
      let x = down ? furthest.get(k + 1) : furthest.get(k - 1) + 1;
      let y = x - k;
      while (x < a.length && y < b.length && a[x] === b[y]) { x++; y++; }
      furthest.set(k, x);
      if (x >= a.length && y >= b.length) return walkBack(trace, a.length, b.length);
    }
  }
  return all();
}

function walkBack(trace, x, y) {
  const steps = [];
  for (let d = trace.length - 1; d >= 0; d--) {
    const v = trace[d];
    const k = x - y;
    const down = k === -d || (k !== d && (v.get(k - 1) ?? -1) < (v.get(k + 1) ?? -1));
    const fromX = d === 0 ? 0 : v.get(down ? k + 1 : k - 1);
    const fromY = d === 0 ? 0 : fromX - (down ? k + 1 : k - 1);
    while (x > fromX && y > fromY) steps.push([' ', --x, --y]);
    if (d > 0) steps.push(down ? ['+', 0, --y] : ['-', --x]);
  }
  return steps.reverse();
}

export const count = (rows) => ({ added: rows.filter((r) => r.t === '+').length, removed: rows.filter((r) => r.t === '-').length });

/** The same rows as ordinary diff text, with three lines around each change. */
export function asText(name, rows) {
  const near = new Set();
  rows.forEach((r, i) => { if (r.t !== ' ') for (let j = i - 3; j <= i + 3; j++) near.add(j); });
  const out = [`--- ${name}`];
  rows.forEach((r, i) => {
    if (!near.has(i)) return;
    if (i === 0 || !near.has(i - 1)) out.push(`@@ line ${r.b ?? r.a} @@`);
    out.push(r.t + r.s);
  });
  return out.join('\n');
}
