// Draws the graph on a canvas and lets it settle by itself. It only works while something changes: a graph at rest costs
// nothing, which matters on a computer that is also rendering a video.
const { PI, abs, cos, exp, hypot, max, min, sin, sqrt } = Math;
const TAU = PI * 2;
const FONT = '"Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif';
const HUES = 8;
const PICTURE = 78;       // the longer side of a picture or video in the graph
const SIZE = { you: 11, agent: 16, file: 5, note: 5, job: 7 };
const PUSH = { you: 620, agent: 1500, file: 260, note: 260, job: 300 };
const LENGTH = { talk: 210, made: 84, holds: 84, given: 120, wrote: 92, named: 130, waits: 110 };
const PULL = { talk: 0.35, made: 0.5, holds: 0.6, given: 0.08, wrote: 0.4, named: 0.05, waits: 0.3 };
const clamp = (v, low, high) => min(high, max(low, v));
const hash = (text) => { let n = 2166136261; for (const c of text) n = Math.imul(n ^ c.codePointAt(0), 16777619); return (n >>> 0) / 4294967296; };

/**
 * onOpen(node)   somebody clicked a dot, or null for the empty ground
 * update({nodes, links, agents})   agents: { name: { hue, state, line, asks, editing } }
 */
export function graph(box, { onOpen, source }) {
  const canvas = box.appendChild(document.createElement('canvas'));
  canvas.setAttribute('aria-hidden', 'true');
  const list = box.appendChild(document.createElement('ul')); // the same graph for keyboards and screen readers
  list.className = 'reach';
  const ctx = canvas.getContext('2d');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const dark = matchMedia('(prefers-color-scheme: dark)');

  const nodes = new Map();
  let links = [];
  let near = new Map();       // node id -> ids it is tied to
  let agents = {};
  let pulses = [];
  let rings = [];
  let chosen = new Set();
  let hovered = null;
  let heat = 0;               // how much the layout still moves
  let width = 0, height = 0, ratio = 1, covered = 0;
  let depth = 0, wantDepth = 0;
  let moved = false;          // whether the person took over the camera
  let frame = 0, before = 0, paint = {};
  const view = { x: 0, y: 0, zoom: 1, yaw: 0.5, pitch: 0.32 };
  const aim = { x: 0, y: 0, zoom: 1 };

  // ---------- looks ----------
  function readPaint() {
    const css = getComputedStyle(box);
    const get = (name) => css.getPropertyValue(name).trim();
    paint = { ground: get('--ground'), ink: get('--ink'), dim: get('--dim'), edge: get('--edge'), ask: get('--ask'), hues: Array.from({ length: HUES }, (_, i) => get(`--h${i}`)) };
  }
  const person = (n) => n.kind === 'agent' || n.kind === 'you';
  const hueOf = (name) => { const a = agents[name]; return !a ? paint.dim : a.hue == null ? paint.ink : paint.hues[a.hue % HUES]; };
  const colourOf = (n) => (n.kind === 'agent' ? hueOf(n.label) : n.kind === 'you' ? paint.ink : n.by ? hueOf(n.by) : paint.ink);
  const sizeOf = (n) => (n.pic ? max(n.pic.w, n.pic.h) / 2 : SIZE[n.kind] + (n.kind === 'agent' ? min(5, (near.get(n.id)?.size ?? 0) * 0.35) + (n.head ? 2 : 0) : 0));

  // ---------- pictures ----------
  /** Shows a picture or a moment of a video as the dot itself. */
  function picture(n) {
    if (!['image', 'video'].includes(n.media) || n.pictured === n.version) return;
    n.pictured = n.version;
    const url = source(n);
    const keep = (from, w, h) => {
      if (!w || !h || !nodes.has(n.id)) return;
      const k = PICTURE / max(w, h);
      const small = document.createElement('canvas');
      small.width = max(1, Math.round(w * k * 3)); small.height = max(1, Math.round(h * k * 3));
      try { small.getContext('2d').drawImage(from, 0, 0, small.width, small.height); } catch { return; }
      const fresh = !n.pic;
      n.pic = { image: small, w: w * k, h: h * k };
      n.r = sizeOf(n);
      if (fresh) warm(0.6);
      wake();
    };
    if (n.media === 'image') {
      const image = new Image();
      image.onload = () => keep(image, image.naturalWidth || PICTURE, image.naturalHeight || PICTURE);
      image.src = url;
      return;
    }
    const video = document.createElement('video');
    video.muted = true; video.preload = 'auto';
    video.onloadedmetadata = () => { video.currentTime = (video.duration || 0) * 0.45; };
    video.onseeked = () => { keep(video, video.videoWidth, video.videoHeight); video.removeAttribute('src'); video.load(); };
    video.src = url;
  }

  // ---------- layout ----------
  function warm(amount) { heat = max(heat, amount); wake(); }

  function step() {
    const all = [...nodes.values()];
    const wide = clamp((width - covered) / max(1, height), 0.6, 1.9);
    for (let i = 0; i < all.length; i++) {
      const a = all[i];
      for (let j = i + 1; j < all.length; j++) {
        const b = all[j];
        let dx = b.x - a.x, dy = b.y - a.y; const dz = (b.z - a.z) * depth;
        if (!dx && !dy) { dx = hash(a.id) - 0.5; dy = hash(b.id) - 0.5; }
        const d2 = max(60, dx * dx + dy * dy + dz * dz);
        const d = sqrt(d2);
        // Dots keep off each other, and off the words under each other: a name takes more room below than above.
        const [pa1, pb1] = [person(a), person(b)];
        const room = a.r + b.r + (pa1 && pb1 ? 74 : pa1 || pb1 ? 34 : 46);
        const sag = dy + (pb1 ? 20 : 0) - (pa1 ? 20 : 0);
        const off = sqrt(dx * dx + sag * sag + dz * dz) || 1;
        const k = (d < 520 ? heat / d2 : 0);
        const close = off < room ? ((room - off) / off) * 0.3 * min(1, heat * 6) : 0;
        // An agent holds other people's files further off, so that everyone's work stays around them.
        const apart = pa1 !== pb1 && a.by !== b.label && b.by !== a.label ? 2.8 : 1;
        const pa = PUSH[b.kind] * k * apart + close, pb = PUSH[a.kind] * k * apart + close;
        a.vx -= dx * pa; a.vy -= dy * pa; a.vz -= dz * pa;
        b.vx += dx * pb; b.vy += dy * pb; b.vz += dz * pb;
      }
    }
    for (const l of links) {
      const { from: a, to: b } = l;
      const dx = b.x + b.vx - a.x - a.vx || 0.01, dy = b.y + b.vy - a.y - a.vy || 0.01, dz = (b.z + b.vz - a.z - a.vz) * depth;
      const d = sqrt(dx * dx + dy * dy + dz * dz);
      const k = ((d - LENGTH[l.kind] - a.r - b.r + 20) / d) * heat * PULL[l.kind];
      const share = a.links / (a.links + b.links);
      b.vx -= dx * k * share; b.vy -= dy * k * share; b.vz -= dz * k * share;
      a.vx += dx * k * (1 - share); a.vy += dy * k * (1 - share); a.vz += dz * k * (1 - share);
    }
    for (const n of all) {
      const pull = (n.head ? 0.12 : 0.022) * heat;
      n.vx -= n.x * pull / wide; n.vy -= n.y * pull * wide; n.vz -= n.z * pull;
      if (n.held2) { n.vx = n.vy = 0; continue; }
      n.vx *= 0.62; n.vy *= 0.62; n.vz *= 0.62;
      n.x += n.vx; n.y += n.vy; n.z += n.vz;
    }
    heat *= 0.972;
    if (heat < 0.012) heat = 0;
  }

  // ---------- camera ----------
  /** What is chosen, and for a single thing also everything it is tied to. */
  const around = () => new Set([...chosen, ...(chosen.size === 1 ? near.get([...chosen][0]) ?? [] : [])]);
  const middle = () => (width - covered) / 2;

  function place(n) {
    const dx = n.x - view.x, dy = n.y - view.y, dz = n.z * depth;
    const yaw = view.yaw * depth, pitch = view.pitch * depth;
    const x = dx * cos(yaw) + dz * sin(yaw), z = -dx * sin(yaw) + dz * cos(yaw);
    const y = dy * cos(pitch) - z * sin(pitch), far = dy * sin(pitch) + z * cos(pitch);
    const near3 = 900 / max(200, 900 + far * depth);
    n.k = view.zoom * near3; n.far = far;
    n.sx = middle() + x * n.k; n.sy = height / 2 + 14 + y * n.k;
  }

  function fit() {
    if (!nodes.size || !width) return;
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
    // With something chosen and its details open, the camera moves in on that and whatever it is tied to.
    const part = covered && chosen.size ? [...around()].map((id) => nodes.get(id)).filter(Boolean) : [];
    const all = part.length ? part : [...nodes.values()];
    if (wantDepth) {
      const reach = max(80, ...all.map((n) => hypot(n.x, n.y, n.z) + n.r)) * 0.94;
      [x0, x1, y0, y1] = [-reach, reach, -reach * 0.86, reach * 0.86];
    } else for (const n of all) { x0 = min(x0, n.x - n.r); x1 = max(x1, n.x + n.r); y0 = min(y0, n.y - n.r); y1 = max(y1, n.y + n.r); }
    const [across, down] = [max(120, width - covered - (width - covered < 620 ? 110 : 190)), max(70, height - (height < 420 ? 120 : 176))];
    aim.x = (x0 + x1) / 2; aim.y = (y0 + y1) / 2;
    aim.zoom = clamp(min(across / max(1, x1 - x0), down / max(1, y1 - y0)), 0.22, part.length ? 1.15 : 1.3);
  }

  // ---------- drawing ----------
  const focus = () => (hovered ? new Set([hovered, ...(near.get(hovered) ?? [])]) : chosen.size ? around() : null);

  function cut(text, most) {
    if (ctx.measureText(text).width <= most) return text;
    let [low, high] = [0, text.length];
    while (low < high) { const at = (low + high + 1) >> 1; if (ctx.measureText(`${text.slice(0, at)}...`).width <= most) low = at; else high = at - 1; }
    return `${text.slice(0, low).trimEnd()}...`;
  }
  function wrap(text, most, rows) {
    const out = [];
    let line = '';
    for (const word of text.split(/\s+/)) {
      if (line && ctx.measureText(`${line} ${word}`).width > most) { out.push(line); line = word; } else line = line ? `${line} ${word}` : word;
    }
    out.push(line);
    return out.length > rows ? [...out.slice(0, rows - 1), cut(out.slice(rows - 1).join(' '), most)] : out.map((l) => cut(l, most));
  }

  /** What stands under a dot. For an agent: its model, and then what it does, or for a moment what it just said. */
  function labelOf(n, now, lit) {
    const small = width < 620;
    if (n.kind === 'agent' || n.kind === 'you') {
      const a = agents[n.label];
      const lines = [{ text: n.kind === 'you' ? 'You' : n.label, font: `600 ${small ? 13 : 14}px ${FONT}`, colour: paint.ink, size: small ? 17 : 19 }];
      ctx.font = `400 ${small ? 12 : 13}px ${FONT}`;
      if (a?.model && !small) lines.push({ text: cut(a.model, 190), font: ctx.font, colour: paint.dim, size: 17 });
      const says = n.says && n.says.until > now ? n.says.text : null;
      const what = says ?? a?.line;
      if (what && !(small && !says && a.state !== 'working')) for (const text of says ? wrap(what, small ? 130 : 210, 2) : [cut(what, small ? 110 : 190)]) lines.push({ text, font: ctx.font, colour: a?.asks && !says ? paint.ask : says ? paint.ink : paint.dim, size: small ? 15 : 17 });
      return lines;
    }
    ctx.font = `400 12.5px ${FONT}`;
    return [{ text: cut(n.label, lit ? 320 : 150), font: ctx.font, colour: lit ? paint.ink : paint.dim, size: 16 }];
  }

  function draw(now, dt) {
    const calm = still.matches;
    const lit = focus();
    const ease = calm ? 1 : 1 - exp(-dt / 70);
    let fading = false;
    for (const n of nodes.values()) {
      place(n);
      const want = !lit || lit.has(n.id) ? 1 : 0.16;
      n.shown += (want - n.shown) * ease;
      if (abs(want - n.shown) > 0.01) fading = true; else n.shown = want;
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.lineCap = 'round';

    // lines
    let flowing = false;
    for (const l of links) {
      const { from: a, to: b } = l;
      const strong = lit && ((hovered && (l.a === hovered || l.b === hovered)) || (!hovered && chosen.has(l.a) && (chosen.size === 1 || chosen.has(l.b))) || (!hovered && chosen.size === 1 && chosen.has(l.b)));
      const talk = l.kind === 'talk';
      const own = colourOf(a.kind === 'agent' ? a : b);
      ctx.globalAlpha = (lit ? (strong ? 1 : 0.1) : l.kind === 'holds' ? 0.75 : talk ? 0.9 : l.kind === 'named' ? 0.4 : 0.5) * (depth ? clamp(1.15 - (a.far + b.far) / 1400, 0.35, 1) : 1);
      ctx.strokeStyle = strong || l.kind === 'holds' || l.kind === 'waits' ? own : talk ? paint.edge : l.kind === 'made' ? own : paint.edge;
      ctx.lineWidth = talk ? min(3, 1 + Math.log2(l.count) * 0.42) : 1;
      ctx.setLineDash(l.kind === 'named' || l.kind === 'given' ? [2, 5] : l.kind === 'waits' ? [5, 5] : []);
      ctx.beginPath(); ctx.moveTo(a.sx, a.sy); ctx.lineTo(b.sx, b.sy); ctx.stroke();
      // Whoever is busy with a file or a heavy job right now feeds it: small dots run along the line.
      if (l.kind === 'holds' && a.kind === 'agent' && agents[a.label]?.state === 'working' && (b.kind === 'job' || (agents[a.label].editing && b.label.endsWith(agents[a.label].editing)))) {
        ctx.setLineDash([]); ctx.fillStyle = own; ctx.globalAlpha = 1;
        for (let i = 0; i < 3; i++) { const p = calm ? (i + 1) / 4 : (now / 1500 + i / 3) % 1; ctx.beginPath(); ctx.arc(a.sx + (b.sx - a.sx) * p, a.sy + (b.sy - a.sy) * p, 1.9, 0, TAU); ctx.fill(); }
        flowing = true;
      }
    }
    ctx.setLineDash([]);

    // messages on their way
    for (const p of pulses) {
      p.age += dt;
      const [a, b] = [nodes.get(p.a), nodes.get(p.b)];
      if (!a || !b) { p.age = Infinity; continue; }
      const t = clamp((p.age - p.wait) / p.life, 0, 1);
      if (p.age < p.wait) continue;
      const at = 1 - (1 - t) ** 3;
      ctx.strokeStyle = ctx.fillStyle = p.a === 'you' ? paint.ink : colourOf(a);
      ctx.lineWidth = 2.5;
      for (let i = 0; i < 10; i++) {
        const [p0, p1] = [max(0, at - 0.26 * (1 - i / 10)), max(0, at - 0.26 * (1 - (i + 1) / 10))];
        ctx.globalAlpha = ((i + 1) / 10) * (1 - max(0, t - 0.85) / 0.15);
        ctx.beginPath(); ctx.moveTo(a.sx + (b.sx - a.sx) * p0, a.sy + (b.sy - a.sy) * p0); ctx.lineTo(a.sx + (b.sx - a.sx) * p1, a.sy + (b.sy - a.sy) * p1); ctx.stroke();
      }
      ctx.beginPath(); ctx.arc(a.sx + (b.sx - a.sx) * at, a.sy + (b.sy - a.sy) * at, 3.4, 0, TAU); ctx.fill();
      if (t === 1) { rings.push({ id: p.b, age: 0, colour: p.a === 'you' ? paint.ink : colourOf(a) }); p.age = Infinity; }
    }
    pulses = pulses.filter((p) => p.age < Infinity);
    for (const r of rings) {
      r.age += dt;
      const n = nodes.get(r.id);
      const t = r.age / 620;
      if (!n || t >= 1) { r.age = Infinity; continue; }
      ctx.globalAlpha = (1 - t) * 0.8; ctx.strokeStyle = r.colour; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(n.sx, n.sy, n.r * n.k + 4 + 16 * (1 - (1 - t) ** 3), 0, TAU); ctx.stroke();
    }
    rings = rings.filter((r) => r.age < Infinity);

    // dots, the far ones first
    const order = [...nodes.values()].sort((a, b) => (depth ? b.far - a.far : 0) || SIZE[a.kind] - SIZE[b.kind]);
    let turning = false;
    for (const n of order) {
      const k = person(n) ? max(n.k, 0.62) : clamp(n.k, n.pic ? 0.4 : 0.62, 1.5);
      const r = n.r * k;
      const a = agents[n.label];
      const colour = colourOf(n);
      const mist = depth ? clamp(1.1 - n.far / 900, 0.45, 1) : 1;
      n.sr = r;
      ctx.globalAlpha = 1; ctx.fillStyle = paint.ground;
      if (!n.pic) { ctx.beginPath(); ctx.arc(n.sx, n.sy, r + 2.5, 0, TAU); ctx.fill(); }
      ctx.globalAlpha = n.shown * mist * (n.kind === 'agent' && ['away', 'quiet'].includes(a?.state) ? 0.5 : 1);
      ctx.fillStyle = ctx.strokeStyle = colour; ctx.lineWidth = 1.5;
      if (n.kind === 'you') { ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(n.sx, n.sy, r - 1, 0, TAU); ctx.stroke(); ctx.beginPath(); ctx.arc(n.sx, n.sy, r * 0.38, 0, TAU); ctx.fill(); }
      else if (n.kind === 'agent') {
        ctx.beginPath(); ctx.arc(n.sx, n.sy, r, 0, TAU); if (n.ghost) { ctx.setLineDash([3, 4]); ctx.stroke(); ctx.setLineDash([]); } else ctx.fill();
        if (r > 9 && !n.ghost) { ctx.fillStyle = paint.ground; ctx.font = `650 ${Math.round(r * 0.92)}px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText([...n.label][0]?.toUpperCase() ?? '', n.sx, n.sy + r * 0.06); }
        if (a?.state === 'working') {
          ctx.lineWidth = 2; ctx.strokeStyle = colour;
          const turn = calm ? -PI / 2 : (now / 1100) % 1 * TAU;
          ctx.beginPath(); ctx.arc(n.sx, n.sy, r + 5, turn, turn + (calm ? TAU : 1.7)); ctx.stroke();
          turning = true;
        }
        if (a?.asks) { ctx.globalAlpha = n.shown; ctx.fillStyle = paint.ground; ctx.beginPath(); ctx.arc(n.sx + r * 0.74, n.sy - r * 0.74, 7, 0, TAU); ctx.fill(); ctx.fillStyle = paint.ask; ctx.beginPath(); ctx.arc(n.sx + r * 0.74, n.sy - r * 0.74, 4.8, 0, TAU); ctx.fill(); }
      } else if (n.pic) {
        const [w, h] = [n.pic.w * k, n.pic.h * k];
        n.half = { w: w / 2, h: h / 2 };
        ctx.save(); ctx.beginPath(); ctx.roundRect(n.sx - w / 2, n.sy - h / 2, w, h, 5); ctx.clip();
        ctx.drawImage(n.pic.image, n.sx - w / 2, n.sy - h / 2, w, h); ctx.restore();
        ctx.beginPath(); ctx.roundRect(n.sx - w / 2, n.sy - h / 2, w, h, 5); ctx.stroke();
        if (n.media === 'video') { ctx.fillStyle = '#fff'; ctx.globalAlpha *= 0.95; const s = min(8, w * 0.2); ctx.shadowColor = 'rgb(0 0 0 / .5)'; ctx.shadowBlur = 6; ctx.shadowOffsetY = 1; ctx.beginPath(); ctx.moveTo(n.sx - s * 0.6, n.sy - s); ctx.lineTo(n.sx + s, n.sy); ctx.lineTo(n.sx - s * 0.6, n.sy + s); ctx.closePath(); ctx.fill(); ctx.shadowColor = 'transparent'; ctx.shadowBlur = ctx.shadowOffsetY = 0; }
      } else if (n.kind === 'note') {
        ctx.beginPath(); ctx.moveTo(n.sx, n.sy - r * 1.3); ctx.lineTo(n.sx + r * 1.3, n.sy); ctx.lineTo(n.sx, n.sy + r * 1.3); ctx.lineTo(n.sx - r * 1.3, n.sy); ctx.closePath();
        if (n.decision) ctx.fill(); else ctx.stroke();
      } else if (n.kind === 'job') { ctx.beginPath(); ctx.roundRect(n.sx - r, n.sy - r, r * 2, r * 2, 3); ctx.stroke(); ctx.beginPath(); ctx.roundRect(n.sx - r * 0.45, n.sy - r * 0.45, r * 0.9, r * 0.9, 1.5); ctx.fill(); }
      else {
        ctx.beginPath(); ctx.arc(n.sx, n.sy, r, 0, TAU); if (n.planned || n.gone) ctx.stroke(); else ctx.fill();
        if (n.held && !n.planned) { ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(n.sx, n.sy, r + 4, 0, TAU); ctx.stroke(); }
      }
      if (chosen.has(n.id) && n.kind !== 'agent') { ctx.globalAlpha = 1; ctx.strokeStyle = paint.ink; ctx.lineWidth = 1.5; ctx.beginPath(); if (n.pic) ctx.roundRect(n.sx - n.half.w - 4, n.sy - n.half.h - 4, n.half.w * 2 + 8, n.half.h * 2 + 8, 8); else ctx.arc(n.sx, n.sy, r + 6, 0, TAU); ctx.stroke(); }
    }

    // names: the important ones first, and none on top of another
    const taken = [];
    const free = (x, y, w, h) => !taken.some((t) => x < t.x + t.w && x + w > t.x && y < t.y + t.h && y + h > t.y);
    for (const n of nodes.values()) if (n.kind === 'agent' || n.kind === 'you' || n.pic) { const [w, h] = n.pic ? [n.half?.w ?? n.sr, n.half?.h ?? n.sr] : [n.sr, n.sr]; taken.push({ x: n.sx - w, y: n.sy - h, w: w * 2, h: h * 2 }); } else taken.push({ x: n.sx - n.sr, y: n.sy - n.sr, w: n.sr * 2, h: n.sr * 2 });
    const rank = (n) => (lit?.has(n.id) ? -10 : 0) + (n.kind === 'agent' ? (n.says?.until > now ? 0 : 1) : n.kind === 'you' ? 2 : n.held ? 3 : n.pic ? 4 : n.kind === 'job' ? 3 : 5) - (n.version ?? 0) / 1e6;
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.lineJoin = 'round';
    for (const n of [...nodes.values()].sort((a, b) => rank(a) - rank(b))) {
      const near4 = lit?.has(n.id);
      if (!person(n) && !near4 && (lit || view.zoom < 0.42)) continue;
      const lines = labelOf(n, now, near4);
      let w = 0; let h = 0;
      for (const l of lines) { ctx.font = l.font; w = max(w, ctx.measureText(l.text).width); h += l.size; }
      const [half, tall] = n.pic ? [n.half?.w ?? n.sr, n.half?.h ?? n.sr] : [n.sr, n.sr];
      const within = (at) => clamp(at, 6, max(6, width - covered - w - 6));
      // Below its dot if there is room, otherwise above it or beside it. A name with no room at all waits for a hover.
      const spots = [[within(n.sx - w / 2), n.sy + tall + (n.kind === 'agent' ? 9 : 5)], [within(n.sx - w / 2), n.sy - tall - 4 - h], [n.sx + half + 7, n.sy - h / 2], [n.sx - half - 7 - w, n.sy - h / 2]];
      const spot = person(n) || near4 ? spots.find(([a, b]) => free(a - 3, b, w + 6, h)) ?? spots[0] : spots.find(([a, b]) => a >= 0 && a + w <= width - covered && free(a - 3, b, w + 6, h));
      if (!spot) continue;
      const [x, y] = person(n) ? spots[0] : spot;
      taken.push({ x: x - 3, y, w: w + 6, h });
      ctx.globalAlpha = person(n) ? max(n.shown, 0.3) : n.shown;
      let down = y;
      for (const l of lines) {
        ctx.font = l.font; ctx.strokeStyle = paint.ground; ctx.lineWidth = 4; down += l.size;
        ctx.strokeText(l.text, x + w / 2, down - 4); ctx.fillStyle = l.colour; ctx.fillText(l.text, x + w / 2, down - 4);
      }
    }
    ctx.globalAlpha = 1;
    return { moving: fading || pulses.length > 0 || rings.length > 0, slow: !calm && (turning || flowing) };
  }

  function tick(now) {
    frame = 0;
    const dt = min(50, now - before || 16);
    before = now;
    if (heat) step();
    if (!moved) fit();
    const calm = still.matches;
    const ease = calm || !width ? 1 : 1 - exp(-dt / 160);
    let gliding = false;
    for (const key of ['x', 'y', 'zoom']) { const gap = aim[key] - view[key]; if (abs(gap) > (key === 'zoom' ? 0.0008 : 0.1)) { view[key] += gap * ease; gliding = true; } else view[key] = aim[key]; }
    if (abs(wantDepth - depth) > 0.004) { depth += (wantDepth - depth) * (calm ? 1 : 1 - exp(-dt / 190)); gliding = true; } else depth = wantDepth;
    const { moving, slow } = draw(now, dt);
    if (heat || gliding || moving) wake();
    else if (slow) { clearTimeout(tick.later); tick.later = setTimeout(wake, 33); }
  }
  function wake() { if (!frame && !document.hidden) { if (!before || performance.now() - before > 200) before = performance.now() - 16; frame = requestAnimationFrame(tick); } }

  // ---------- pointer ----------
  function under(x, y) {
    let best = null; let least = Infinity;
    for (const n of nodes.values()) {
      const inside = n.pic && n.half ? abs(x - n.sx) < n.half.w + 4 && abs(y - n.sy) < n.half.h + 4 : false;
      const d = inside ? 0 : hypot(x - n.sx, y - n.sy) - (n.sr ?? 6);
      if (d < 9 && d < least) { best = n; least = d; }
    }
    return best;
  }
  const spot = (e) => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) * (width / r.width), (e.clientY - r.top) * (height / r.height)]; };
  let grip = null;
  function hover(id) { if (hovered === id) return; hovered = id; canvas.classList.toggle('over', Boolean(id)); wake(); }

  canvas.addEventListener('pointerdown', (e) => {
    const [x, y] = spot(e);
    grip = { x, y, startX: x, startY: y, node: under(x, y), far: false, turn: wantDepth && !e.shiftKey && e.button === 0 };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    const [x, y] = spot(e);
    if (!grip) return hover(under(x, y)?.id ?? null);
    if (hypot(x - grip.startX, y - grip.startY) > 4) grip.far = true;
    if (!grip.far) return;
    const [dx, dy] = [x - grip.x, y - grip.y];
    grip.x = x; grip.y = y;
    if (grip.node && !wantDepth) { grip.node.held2 = true; grip.node.x += dx / grip.node.k; grip.node.y += dy / grip.node.k; moved = true; warm(0.25); return; }
    if (grip.turn) { view.yaw += dx * 0.006; view.pitch = clamp(view.pitch + dy * 0.004, -1.2, 1.2); return wake(); }
    moved = true;
    aim.x = view.x -= dx / view.zoom; aim.y = view.y -= dy / view.zoom;
    wake();
  });
  const letGo = (e) => {
    if (!grip) return;
    if (grip.node) grip.node.held2 = false;
    if (!grip.far && e.type === 'pointerup') { const n = grip.node; onOpen(n ? { id: n.id, kind: n.kind, label: n.label } : null); }
    grip = null;
  };
  canvas.addEventListener('pointerup', letGo);
  canvas.addEventListener('pointercancel', letGo);
  canvas.addEventListener('pointerleave', () => { if (!grip) hover(null); });
  canvas.addEventListener('dblclick', (e) => { const [x, y] = spot(e); if (!under(x, y)) api.fit(); });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const [x, y] = spot(e);
    const next = clamp(aim.zoom * exp(-e.deltaY * (e.ctrlKey ? 0.008 : 0.0015)), 0.15, 4);
    if (!wantDepth) { const [px, py] = [x - middle(), y - height / 2 - 14]; aim.x += px / aim.zoom - px / next; aim.y += py / aim.zoom - py / next; }
    aim.zoom = next; moved = true;
    wake();
  }, { passive: false });

  new ResizeObserver(() => {
    const r = box.getBoundingClientRect();
    width = r.width; height = r.height; ratio = min(2.5, devicePixelRatio || 1);
    canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
    if (!moved) { fit(); Object.assign(view, { x: aim.x, y: aim.y, zoom: aim.zoom }); }
    wake();
  }).observe(box);
  dark.addEventListener('change', () => { readPaint(); wake(); });
  still.addEventListener('change', wake);
  document.addEventListener('visibilitychange', wake);
  readPaint();

  // ---------- what the page can do with it ----------
  const api = {
    update(next) {
      const first = !nodes.size;
      if (first) depth = wantDepth;
      agents = next.agents;
      let grew = false;
      const here = new Set(next.nodes.map((n) => n.id));
      for (const id of nodes.keys()) if (!here.has(id)) { nodes.delete(id); grew = true; }
      const home = new Map(next.links.flatMap((l) => [[l.b, l.a], [l.a, l.b]]));
      for (const n of next.nodes) {
        let known = nodes.get(n.id);
        if (!known) {
          // A new dot starts beside whatever it belongs to, on a spot that is always the same for the same name.
          const from = nodes.get(home.get(n.id));
          const turn = hash(n.id) * TAU;
          const far = from ? 46 : n.head ? 0 : 160;
          known = { id: n.id, x: (from?.x ?? 0) + cos(turn) * far, y: (from?.y ?? 0) + sin(turn) * far, z: (hash(`${n.id}z`) - 0.5) * 340, vx: 0, vy: 0, vz: 0, shown: first || still.matches ? 1 : 0, k: 1, r: 6 };
          nodes.set(n.id, known); grew = true;
        }
        Object.assign(known, n);
      }
      const ids = links.map((l) => l.id + l.kind).join();
      links = next.links.map((l) => ({ ...l, from: nodes.get(l.a), to: nodes.get(l.b) })).filter((l) => l.from && l.to);
      if (links.map((l) => l.id + l.kind).join() !== ids) grew = true;
      near = new Map([...nodes.keys()].map((id) => [id, new Set()]));
      for (const l of links) { near.get(l.a).add(l.b); near.get(l.b).add(l.a); }
      for (const n of nodes.values()) { n.links = max(1, near.get(n.id).size); picture(n); n.r = sizeOf(n); }
      if (grew) {
        heat = max(heat, first ? 1 : 0.4);
        // Whatever was here when the page opened is simply there, already in its place.
        if (first) { for (let i = nodes.size > 90 ? 120 : 260; i > 0 && heat; i--) step(); heat = 0.02; if (!moved) { fit(); Object.assign(view, { x: aim.x, y: aim.y, zoom: aim.zoom }); } }
        const order = { agent: 0, you: 1, job: 2, file: 3, note: 4 };
        list.replaceChildren(...[...nodes.values()].sort((a, b) => order[a.kind] - order[b.kind]).map((n) => {
          const item = document.createElement('li');
          const button = item.appendChild(document.createElement('button'));
          button.type = 'button';
          button.textContent = { agent: `${n.label}, agent`, you: 'You', job: `${n.label}, job in progress`, file: `${n.label}, file${n.by ? ` by ${n.by}` : ''}`, note: `${n.label}, ${n.own ? 'written by you' : n.decision ? 'decision' : 'fact'}` }[n.kind];
          button.addEventListener('focus', () => hover(n.id));
          button.addEventListener('blur', () => hover(null));
          button.addEventListener('click', () => onOpen({ id: n.id, kind: n.kind, label: n.label }));
          return item;
        }));
      }
      wake();
    },
    /** Sends a light along each path, one after another. `text` stands under the sender for a moment. */
    send(paths, text = null) {
      const from = nodes.get(paths[0]?.[0]);
      if (from && text) { from.says = { text, until: performance.now() + 6500 }; setTimeout(wake, 6600); }
      if (!still.matches) paths.slice(0, 12).forEach(([a, b], i) => { if (nodes.has(a) && nodes.has(b)) pulses.push({ a, b, age: 0, wait: i * 90, life: 950 }); });
      wake();
    },
    choose(ids) { chosen = new Set(ids); if (!moved) fit(); wake(); },
    cover(by) { covered = by; if (!moved) fit(); wake(); },
    fit() { moved = false; view.yaw = 0.5; view.pitch = 0.32; fit(); wake(); },
    deep(yes) { wantDepth = yes ? 1 : 0; moved = false; warm(0.5); },
    clear() { nodes.clear(); links = []; pulses = []; rings = []; chosen = new Set(); hovered = null; moved = false; wake(); },
    node: (id) => nodes.get(id),
  };
  return api;
}
