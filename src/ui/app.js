// The page: the graph on the left, the conversation on the right, details between them when asked for.
// It knows nothing about where messages come from: `api` sends, update() shows.
// Whatever a session writes is always added as text, never as HTML.
import { sheet } from './code.js';
import { graph as buildGraph } from './graph.js';
import { HEAD, fileId, graphOf, pathsOf } from './links.js';

function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat(Infinity).filter((child) => child != null && child !== false && child !== ''));
  return node;
}

const ICONS = {
  arrow: 'M3 8h10M9 4l4 4-4 4',
  code: 'M5.500 4.500 2 8l3.500 3.500M10.500 4.500 14 8l-3.500 3.500',
  more: 'M3 5h10M3 8h10M3 11h6',
  close: 'M4 4l8 8M12 4l-8 8',
  board: 'M8 2.500 13.500 8 8 13.500 2.500 8Z',
  pause: 'M5.500 3.500v9M10.500 3.500v9',
  plus: 'M8 3v10M3 8h10',
  check: 'M3 8.500l3.200 3.200L13 5',
  back: 'M9 4 5 8l4 4M5 8h8',
  file: 'M4 2.500h5l3 3v8H4ZM9 2.500v3h3',
  fit: 'M2.500 6V2.500H6M10 2.500h3.500V6M13.500 10v3.500H10M6 13.500H2.500V10',
};
function drawing(box, className, ...paths) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', box); svg.setAttribute('class', className); svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) { const path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('d', d); svg.append(path); }
  return svg;
}
const icon = (name) => drawing('0 0 16 16', 'icon', ICONS[name]);
const mark = () => drawing('0 0 24 24', 'mark-icon', 'M12 12.500 5 6M12 12.500l7.500-4.500M12 12.500 9.500 20', 'M8.500 12.500a3.500 3.500 0 1 0 7 0 3.500 3.500 0 1 0-7 0M3 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0M17.500 8a2 2 0 1 0 4 0 2 2 0 1 0-4 0M7.500 20a2 2 0 1 0 4 0 2 2 0 1 0-4 0');

const time = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const day = (iso) => new Date(iso).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
const since = (iso) => (new Date(iso).toDateString() === new Date().toDateString() ? time(iso) : new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short' }));
const title = (room) => room.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());
const list = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const short = (file) => file.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1);
const upper = (text) => text.replace(/^./, (c) => c.toUpperCase());

const STATES = {
  working: (m) => (m.doing ? upper(m.doing) : 'Working'),
  idle: () => 'Wakes when called',
  here: () => 'Here',
  quiet: (m) => `Quiet since ${since(m.seen)}`,
  away: (m) => `Left at ${since(m.seen)}`,
};
// What a message does, said the way a person would.
const DOES = { task: 'gives a job to', handoff: 'hands over to', critique: 'asks for changes from', approval: 'approves', question: 'asks' };
const REVIEW = { waiting: 'Waiting for review', changes: 'Changes asked', approved: 'Approved' };
const MEDIA_PROGRAMS = 'ffmpeg, ffprobe, node, python, npx';
const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const amount = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
const dollars = (n) => `$${n.toFixed(2)}`;

/** Turns `code` and web links into elements, and leaves everything else as plain text. */
function rich(text, links) {
  return text.split(/(`[^`\n]+`|https?:\/\/[^\s<>"'`]+[^\s<>"'`.,;:!?)\]])/g).map((part) => {
    if (/^`.+`$/.test(part)) return h('code', {}, part.slice(1, -1));
    if (links && /^https?:\/\//.test(part)) return h('a', { href: part, target: '_blank', rel: 'noopener noreferrer' }, part);
    return part;
  });
}

/** Makes the children of `node` match `items`, touching only what differs, so animation, focus and selection survive. */
function keep(node, items) {
  const old = node.kept ?? new Map();
  const next = new Map();
  items.forEach((item, i) => {
    const sig = JSON.stringify(item.sig);
    const before = old.get(item.key);
    let el = before?.el;
    if (!before || before.sig !== sig) {
      const focused = el?.contains(document.activeElement);
      el = item.make(before);
      if (focused) queueMicrotask(() => (el.matches('button') ? el : el.querySelector('button'))?.focus());
    }
    next.set(item.key, { sig, el });
    if (node.children[i] !== el) node.insertBefore(el, node.children[i] ?? null);
  });
  while (node.children.length > items.length) node.lastChild.remove();
  node.kept = next;
}

export function mount(root, api, { memory = globalThis.localStorage } = {}) {
  let state = null;
  let current = memory.getItem('swarm.room');
  let starting = false;   // whether the form for a new swarm is shown
  let awaited = null;     // a swarm that was just started and has not reached this page yet
  let to = null;          // who the next message is for; null means Head, or everyone where there is no head
  let answering = null;   // the message being answered
  let opened = null;      // what the details show: { type: message|agent|file|board, ... }
  let whole = false;      // whether the code view shows full files
  let newest = null;      // the last message drawn, so that only new ones travel through the graph
  let hidden = new Set((memory.getItem('swarm.hidden') ?? '').split(',').filter(Boolean)); // kinds of dots that are switched off
  let byKeys = false;     // whether the person is using the keyboard, who then needs the focus to follow
  let deep = memory.getItem('swarm.3d') === 'yes';

  const tabs = h('nav', { class: 'tabs', 'aria-label': 'Swarms' });
  const you = h('button', { class: 'quiet', type: 'button', title: 'Change your name', onclick: rename });
  const fresh = h('button', { class: 'new-swarm', type: 'button', onclick: () => begin() }, icon('plus'), 'New swarm');
  const scene = h('div', { class: 'scene' });
  const status = h('div', { class: 'status' });
  const legend = h('div', { class: 'legend', role: 'group', 'aria-label': 'What the graph shows' });
  const third = h('button', { class: 'quiet', type: 'button', 'aria-pressed': String(deep), title: 'Turn the graph in space by dragging', onclick: () => { deep = !deep; memory.setItem('swarm.3d', deep ? 'yes' : 'no'); third.setAttribute('aria-pressed', String(deep)); graph.deep(deep); } }, '3D');
  const camera = h('div', { class: 'camera' }, h('button', { class: 'quiet', type: 'button', title: 'Show the whole graph', onclick: () => graph.fit() }, icon('fit'), 'Fit'), third);
  const panel = h('aside', { class: 'panel', 'aria-label': 'Details', hidden: true });
  const stage = h('section', { class: 'stage', 'aria-label': 'How everyone is connected' }, scene, status, legend, camera, panel);
  const log = h('div', { class: 'log', tabindex: '0', role: 'log', 'aria-label': 'Conversation' });
  const jump = h('button', { class: 'jump', type: 'button', hidden: true, onclick: () => toEnd() }, 'New messages');
  const quote = h('div', { class: 'answering', hidden: true });
  const input = h('textarea', { rows: '1', 'aria-label': 'Your message', placeholder: 'Write a message', maxlength: '4000' });
  const choice = h('select', { 'aria-label': 'Who is this for?', onchange: () => { pick(choice.value || null); input.focus(); } });
  const send = h('button', { class: 'primary', type: 'submit' }, 'Send');
  const note = h('p', { class: 'hint', 'aria-live': 'polite' });
  const form = h('form', { class: 'composer', onsubmit: submit }, quote, h('div', { class: 'line' }, input, h('div', { class: 'row-of' }, h('label', { class: 'whom' }, h('span', {}, 'To'), choice), send)), note);
  const lost = h('p', { class: 'lost', role: 'status', hidden: true }, 'This page has lost Swarm AI, and a running swarm has paused. Start it again with: swarm open');
  const talk = h('div', { class: 'talk' }, h('div', { class: 'scroll' }, log, jump), form);
  const start = h('div', { class: 'start', hidden: true });
  const dialog = h('dialog');
  const app = h('div', { class: 'app' },
    h('header', {}, h('div', { class: 'brand' }, mark(), 'Swarm AI'), tabs, h('div', { class: 'tools' }, you, fresh)),
    h('div', { class: 'body' }, stage, h('main', {}, lost, talk, start)));
  root.replaceChildren(app, dialog);

  const graph = buildGraph(scene, {
    source: (n) => api.file(current, n.id.slice(5), n.version),
    onOpen: (n) => {
      if (starting) return;
      if (!n) return opened && closePanel();
      if (n.kind === 'you') { pick(null); return input.focus(); }
      if (n.kind === 'agent') return openAgent(n.label);
      if (n.kind === 'note') return openBoard(n.label);
      if (n.kind === 'job') { const c = state.claims.find((x) => x.key === n.id); return c && free(c); }
      openFile(n.id.slice(5));
    },
  });
  if (deep) graph.deep(true);

  input.addEventListener('input', grow);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); form.requestSubmit(); }
  });
  document.addEventListener('pointerdown', () => { byKeys = false; }, true);
  document.addEventListener('keydown', () => { byKeys = true; }, true);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || dialog.open) return;
    if (answering) answer(null); else if (opened) closePanel();
  });
  log.addEventListener('scroll', () => { if (atEnd()) { jump.hidden = true; markRead(); } });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && state) markRead(); });
  new ResizeObserver(() => graph.cover(covering())).observe(panel);

  // ---------- what the page knows ----------
  const room = () => state?.rooms.find((r) => r.name === current);
  const inRoom = (name = current) => state.members.filter((m) => name in m.rooms).sort((a, b) => (b.name === HEAD) - (a.name === HEAD) || a.look - b.look);
  const hue = (name) => (room()?.swarm && name === HEAD ? null : inRoom().find((m) => m.name === name)?.look ?? 0);
  const tone = (name) => (hue(name) == null ? 'head' : `c${hue(name) % 8}`);
  const face = (name) => h('span', { class: `face ${tone(name)}`, 'aria-hidden': 'true' }, [...name][0]?.toUpperCase());
  const spoken = (e) => e.kind === 'say' || e.kind === 'work' || e.kind === 'check' || Boolean(e.code) || Boolean(e.free && !e.removed);
  const readKey = (name) => `swarm.read.${name}`;
  const unread = (r) => r.entries.filter((e) => e.kind === 'say' && !e.human && (!r.swarm || e.forHuman) && e.id > Number(memory.getItem(readKey(r.name)) ?? 0));
  const atEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  const fileOf = (key) => room().files.find((f) => f.key === key);
  /** The pictures, sounds and videos that came with a message. */
  const mediaIn = (e) => [...(e.code ?? []), ...(e.files ?? [])].map((f) => fileOf(f.key)).filter((f) => f?.media);
  const covering = () => (panel.hidden || getComputedStyle(panel).position === 'fixed' || panel.offsetWidth > stage.offsetWidth * 0.8 ? 0 : panel.offsetWidth);

  function markRead() {
    const r = room();
    if (r && !starting && !document.hidden && atEnd()) { memory.setItem(readKey(r.name), r.entries.at(-1)?.id ?? 0); drawTabs(); }
  }
  function toEnd() { log.scrollTop = log.scrollHeight; jump.hidden = true; markRead(); }

  // ---------- swarms ----------
  const byNews = () => [...state.rooms].sort((a, b) => (b.entries.at(-1)?.time ?? '').localeCompare(a.entries.at(-1)?.time ?? ''));

  function drawTabs() {
    const waiting = state.rooms.reduce((sum, r) => sum + unread(r).length, 0);
    document.title = waiting ? `(${waiting}) Swarm AI` : 'Swarm AI';
    keep(tabs, state.rooms.map((r) => {
      const news = unread(r);
      const asked = news.some((e) => e.forHuman);
      const here = r.name === current && !starting;
      return { key: r.name, sig: [news.length, asked, here], make: () => h('button', { type: 'button', 'aria-current': here ? 'page' : null, onclick: () => enter(r.name) },
        title(r.name), news.length > 0 && !here && h('span', { class: `badge${asked ? ' asked' : ''}` }, asked ? 'For you' : String(news.length))) };
    }));
  }

  // ---------- the graph ----------
  function agentsNow(r, members) {
    const swarm = r.swarm;
    const calm = !members.some((m) => m.state === 'working');
    const waiting = calm && Boolean(r.entries.findLast((e) => e.kind === 'say')?.forHuman);
    return Object.fromEntries(members.map((m) => {
      const head = Boolean(swarm) && m.name === HEAD;
      const asks = swarm ? head && waiting && swarm.running : r.entries.findLast((e) => e.kind === 'say' && (e.from === m.name || e.human))?.type === 'question' && Boolean(r.entries.findLast((e) => e.from === m.name && e.kind === 'say')?.forHuman);
      const queued = state.claims.find((c) => c.waiting?.some((w) => w.name === m.name && w.room === current));
      const line = m.state === 'working' ? STATES.working(m) : asks ? 'Waiting for you' : queued ? `Waiting for ${short(queued.text)}` : swarm ? (swarm.running ? null : 'Paused') : STATES[m.state](m);
      return [m.name, { hue: hue(m.name), state: m.state, line, model: swarm?.agents[m.name]?.model, asks, editing: m.state === 'working' && /^editing /.test(m.doing ?? '') ? m.doing.slice(8) : null }];
    }));
  }

  function drawGraph() {
    const r = room();
    const members = inRoom();
    const all = graphOf({ room: r, members, claims: state.claims, human: state.human });
    const shown = new Set(all.nodes.filter((n) => !hidden.has(n.kind === 'note' ? 'note' : n.kind)).map((n) => n.id));
    graph.update({ nodes: all.nodes.filter((n) => shown.has(n.id)), links: all.links.filter((l) => shown.has(l.a) && shown.has(l.b)), agents: agentsNow(r, members) });
    const count = (kind) => all.nodes.filter((n) => n.kind === kind).length;
    keep(legend, [['file', 'Files'], ['note', 'Board']].filter(([kind]) => count(kind)).map(([kind, name]) => ({ key: kind, sig: [count(kind), hidden.has(kind)], make: () => h('button', { type: 'button', class: `quiet key-${kind}`, 'aria-pressed': String(!hidden.has(kind)), title: hidden.has(kind) ? 'Show them in the graph' : 'Hide them from the graph', onclick: () => {
      hidden = new Set(hidden.has(kind) ? [...hidden].filter((k) => k !== kind) : [...hidden, kind]);
      memory.setItem('swarm.hidden', [...hidden].join()); drawGraph();
    } }, h('i', {}), name, h('span', {}, String(count(kind)))) })));
    drawStatus(r, members);
  }

  function drawStatus(r, members) {
    const swarm = r.swarm;
    const busy = members.filter((m) => m.state === 'working').length;
    const used = swarm && Object.values(swarm.agents).reduce((sum, a) => sum + a.tokens.in + a.tokens.out, 0);
    const words = !swarm ? (busy ? `${many(busy, 'session')} working` : 'Nobody is working right now') : !swarm.running ? swarm.note ?? 'Paused' : busy ? `${many(busy, 'agent')} working` : 'Waiting for you';
    const parts = [{ key: 'state', sig: [words, busy > 0], make: () => h('p', { class: `now${busy ? ' busy' : swarm?.running ? ' asked' : ''}`, role: 'status' }, words) }];
    if (state.sample) parts.push({ key: 'sample', sig: 0, make: () => h('p', { class: 'sample' }, 'Sample, nothing is spent') });
    if (swarm) parts.push({ key: 'used', sig: [swarm.spent, swarm.limit, used], make: () => h('button', { class: 'quiet', type: 'button', title: 'Who used what', onclick: usage }, `${dollars(swarm.spent)} of ${dollars(swarm.limit)}`) });
    parts.push({ key: 'board', sig: [r.board.length, opened?.type === 'board'], make: () => h('button', { class: 'quiet', type: 'button', 'aria-expanded': String(opened?.type === 'board'), onclick: () => (opened?.type === 'board' ? closePanel() : openBoard()) }, 'Shared board') });
    for (const site of swarm?.sites ?? []) parts.push({ key: `site:${site.url}`, sig: site.name, make: () => h('span', { class: 'site' }, h('a', { href: site.url, target: '_blank', rel: 'noopener', title: `The ${site.label} project ${site.name} is running here` }, site.url.replace(/^https?:\/\/|\/$/g, '')),
      api.stop && h('button', { class: 'quiet', type: 'button', 'aria-label': `Stop ${site.name}`, title: `Stops ${site.name}, not the team. Any agent can start it again`, onclick: () => api.stop(current, site.url).catch((error) => hint(error.message)) }, 'Stop')) });
    if (swarm?.running && api.pause && !state.sample) parts.push({ key: 'pause', sig: 0, make: () => h('button', { class: 'quiet', type: 'button', onclick: () => api.pause(current).catch((error) => hint(error.message)) }, icon('pause'), 'Pause') });
    if (swarm && swarm.spent >= swarm.limit) parts.push({ key: 'raise', sig: 0, make: () => h('button', { class: 'quiet', type: 'button', onclick: usage }, 'Raise the limit') });
    keep(status, parts);
  }

  function pick(name) { to = name; drawChoice(); }

  /** Lights up in the graph whatever the details are about. */
  function lightUp() {
    if (!opened) return graph.choose([]);
    if (opened.type === 'agent') return graph.choose([`agent:${opened.name}`]);
    if (opened.type === 'file') return graph.choose([fileId(opened.key)]);
    if (opened.type === 'board') return graph.choose(opened.about ? [`note:${opened.about.toLowerCase()}`] : []);
    graph.choose(pathsOf(opened.entry, inRoom().map((m) => m.name)).flat().concat((opened.entry.files ?? []).map((f) => fileId(f.key))));
  }

  // ---------- the conversation ----------
  function receipt(entry, r) {
    const readers = inRoom().filter((m) => m.name !== entry.from && (!entry.to.length || entry.to.includes(m.name)));
    if (!readers.length || !(entry.kind === 'say' || entry.free)) return null;
    const seen = readers.filter((m) => m.rooms[current] >= entry.id).map((m) => m.name);
    const not = readers.filter((m) => m.rooms[current] < entry.id).map((m) => m.name);
    if (r.swarm && !r.swarm.running && not.length) return `${list(not)} will read this when the swarm goes on`;
    return seen.length ? `Seen by ${list(seen)}${not.length ? `, not yet by ${list(not)}` : ''}` : `Not seen yet by ${list(not)}`;
  }

  const narrate = (e) => {
    const who = e.human ? 'You' : e.from;
    return { join: `${who} joined`, claim: `${who} took ${short(e.text)}${e.tookFrom ? `, left by ${list(e.tookFrom)}` : ''}`, note: e.free ? `You took back: ${e.about}` : `${who} ${e.was ? 'corrected' : 'put on the board'}: ${e.about}`, fault: `${who} had to stop: ${e.text}`,
      release: e.human ? `You freed ${short(e.text)}, held by ${e.held ?? list(e.to)}` : `${who} finished with ${short(e.text)}${e.to.length ? `, so ${list(e.to)} can go on` : ''}` }[e.kind];
  };

  function sizes(code) {
    const known = code.filter((f) => !f.hidden);
    const sum = (key) => known.reduce((total, f) => total + f[key], 0);
    return known.length > 0 && h('span', { class: 'sizes' }, h('span', { class: 'plus' }, `+${sum('added')}`), ' ', h('span', { class: 'minus' }, `\u2212${sum('removed')}`));
  }

  const address = (f) => api.file(current, f.key, f.id);
  /** A small still of a picture or video, as part of a message. */
  function still(f) {
    if (f.media === 'image') return h('img', { src: address(f), alt: f.name, loading: 'lazy' });
    if (f.media === 'video') return h('span', { class: 'film' }, h('video', { src: address(f), preload: 'metadata', muted: true, 'aria-label': `Video ${f.name}`, onloadedmetadata: ({ target }) => { target.currentTime = target.duration * 0.45; } }));
    return h('span', { class: 'tag' }, icon('file'), short(f.name));
  }

  function toWhom(entry, agents = inRoom().map((m) => m.name)) {
    if (entry.free) return h('span', {}, entry.was ? 'changed on the board' : 'on the board, for everyone');
    const target = entry.to.map((n) => (entry.forHuman && !agents.includes(n) ? 'you' : n));
    return target.length > 0 && [h('span', {}, DOES[entry.type] ?? 'to'), h('b', {}, list(target))];
  }

  function message(entry, before, r, foot, review) {
    const mine = entry.human;
    const follows = before && before.from === entry.from && before.human === entry.human && String(before.to) === String(entry.to) && !entry.re && before.type === entry.type && !before.free === !entry.free && new Date(entry.time) - new Date(before.time) < 5 * 60_000;
    const original = entry.re && r.entries.find((e) => e.id === entry.re);
    // A picture is shown where it is made or handed to the human. Where others speak of it, its name is enough.
    const all = mediaIn(entry);
    const media = all.filter((f) => entry.forHuman || entry.human || f.by === entry.from);
    const named = all.filter((f) => !media.includes(f));
    const code = (entry.code ?? []).filter((f) => !all.some((m) => m.key === f.key));
    const opens = entry.free || entry.code || entry.detail || all.length > 0;
    const words = entry.kind === 'release' ? `Finished with ${short(entry.text)}` : entry.text;
    const isOpen = opened?.type === 'message' && opened.entry.id === entry.id;
    const content = [
      original && !follows && h('span', { class: 'quoted' }, original.text),
      h('span', { class: 'words', dir: 'auto' }, rich(words, !opens)),
      media.length > 0 && h('span', { class: 'stills' }, media.slice(0, 4).map(still)),
      (code.length > 0 || named.length > 0 || (opens && !media.length && !entry.free) || review) && h('span', { class: 'tags' },
        named.map((f) => h('span', { class: 'tag' }, icon('file'), short(f.name))),
        code.length > 0 && h('span', { class: 'tag' }, icon('code'), code.length === 1 ? short(code[0].name) : `${code.length} files`, sizes(code)),
        !code.length && opens && !all.length && !entry.free && h('span', { class: 'tag' }, icon('more'), entry.type === 'task' ? 'The full job' : 'Read more'),
        review && h('span', { class: `review ${review}` }, review === 'approved' && icon('check'), REVIEW[review])),
    ];
    return h('article', { class: `message${mine ? ' mine' : ''}${follows ? ' follows' : ''}${entry.kind === 'say' ? '' : ' did'}${newest != null && entry.id > newest ? ' new' : ''}` },
      !mine && h('div', { class: 'side' }, !follows && face(entry.from)),
      h('div', { class: 'said' },
        !follows && h('div', { class: 'who' }, h('b', {}, mine ? 'You' : entry.from), toWhom(entry), h('time', {}, time(entry.time))),
        h('div', { class: 'beside' },
          opens ? h('button', { type: 'button', class: 'bubble', 'data-id': entry.id, 'aria-expanded': String(isOpen), onclick: () => (isOpen ? closePanel() : entry.free ? openBoard(entry.about) : openMessage(entry)) }, content) : h('div', { class: 'bubble' }, content),
          !mine && entry.kind === 'say' && h('button', { class: 'reply quiet', type: 'button', 'aria-label': `Reply to ${entry.from}`, onclick: () => answer(entry) }, 'Reply')),
        foot && h('div', { class: 'receipt' }, foot)));
  }

  function drawLog() {
    const r = room();
    const stay = newest == null || atEnd() ? null : log.scrollTop;
    const items = [];
    if (r.earlier) items.push({ key: 'earlier', sig: r.earlier, make: () => h('p', { class: 'aside' }, `${r.earlier} earlier messages: swarm export ${r.name}`) });
    const lastSaid = r.entries.findLast((e) => e.kind === 'say');
    const reviews = new Map(r.reviews.map((x) => [x.id, x.state]));
    let before = null;
    let lastDay = null;
    let story = null;
    for (const entry of r.entries) {
      const today = new Date(entry.time).toDateString();
      if (today !== lastDay) { items.push({ key: `day${today}`, sig: 0, make: () => h('p', { class: 'day' }, day(entry.time)) }); lastDay = today; before = null; story = null; }
      if (!spoken(entry)) {
        // Notes and comings and goings share one quiet line, however many there are.
        if (!story) { story = { key: `s${entry.id}`, sig: [], make: null }; items.push(story); }
        story.sig.push(narrate(entry));
        const lines = story.sig;
        story.make = () => h('p', { class: 'aside' }, lines.map((l) => h('span', {}, l)));
        before = null;
        continue;
      }
      story = null;
      const foot = entry.human || entry === lastSaid ? receipt(entry, r) : null;
      const previous = before;
      const review = reviews.get(entry.id);
      items.push({ key: entry.id, sig: [foot, previous?.id, opened?.type === 'message' && opened.entry.id === entry.id, state.human, tone(entry.from), review], make: () => message(entry, previous, r, foot, review) });
      before = entry;
    }
    for (const item of items) item.key = `${current} ${item.key}`; // every swarm numbers its messages from 1
    keep(log, items);
    const last = r.entries.at(-1)?.id ?? 0;
    const arrived = newest != null && last > newest;
    if (arrived) for (const e of r.entries) if (e.id > newest) graph.send(pathsOf(e, inRoom().map((m) => m.name)), e.kind === 'say' ? e.text : null);
    newest = last;
    if (stay == null) toEnd();
    else { log.scrollTop = stay; if (arrived) jump.hidden = false; }
  }

  // ---------- details ----------
  function showPanel(top, ...content) {
    const arriving = panel.hidden;
    panel.hidden = false;
    panel.classList.toggle('arriving', arriving);
    const scroll = arriving ? 0 : panel.scrollTop;
    panel.replaceChildren(h('div', { class: 'top' }, h('div', { class: 'who' }, top), h('button', { class: 'shut quiet', type: 'button', 'aria-label': 'Close the details', onclick: closePanel }, icon('close'))), ...content.flat().filter(Boolean));
    panel.scrollTop = scroll;
    graph.cover(covering());
    if (arriving && byKeys) panel.querySelector('.shut').focus({ preventScroll: true });
  }
  const show = (what) => { const other = opened?.type !== what.type || opened?.name !== what.name || opened?.key !== what.key || opened?.entry?.id !== what.entry?.id; opened = what; if (other) panel.scrollTop = 0; lightUp(); if (room()) { drawLog(); drawStatus(room(), inRoom()); } };

  function closePanel() {
    const was = opened;
    opened = null;
    panel.hidden = true;
    graph.cover(0);
    lightUp();
    if (!room() || starting) return;
    drawLog(); drawGraph();
    (was?.type === 'board' ? status.querySelector('[aria-expanded]') : was?.type === 'message' ? log.querySelector(`[data-id="${was.entry.id}"]`) : null)?.focus({ preventScroll: true });
  }

  /** A picture, sound or video in full. */
  function player(f) {
    if (f.media === 'image') return h('img', { class: 'full', src: address(f), alt: f.name });
    return h(f.media, { class: 'full', src: address(f), controls: true, preload: 'metadata', playsinline: true });
  }

  /** The code behind one message. With `only`, just one of its files. */
  function changes(entry, only = null) {
    const body = h('div', { class: 'files' }, h('p', { class: 'why' }, 'Opening...'));
    let files = null;
    const paint = () => body.replaceChildren(...(files instanceof Error ? [h('p', { class: 'why' }, files.message)]
      : !files.length ? [h('p', { class: 'why' }, 'The code for this message is no longer stored.')]
        : files.map((file) => h('section', { class: 'file' },
          h('h3', {}, h('button', { class: 'path', type: 'button', title: 'Everything about this file', onclick: () => openFile(file.key) }, file.name), file.status !== 'changed' && h('span', { class: 'state' }, file.status === 'new' ? 'New' : 'Deleted'), sizes([file])),
          sheet(file, whole)))));
    const mode = (label, value) => h('button', { type: 'button', 'aria-pressed': String(whole === value), onclick: (event) => {
      whole = value;
      [...event.currentTarget.parentNode.children].forEach((b) => b.setAttribute('aria-pressed', String(b === event.currentTarget)));
      if (files) paint();
    } }, label);
    api.code(current, entry.id).catch((error) => error).then((result) => { files = result instanceof Error ? result : result.filter((f) => (only ? f.key === only : !fileOf(f.key)?.media)); paint(); });
    return [h('div', { class: 'modes', role: 'group', 'aria-label': 'How much code to show' }, mode('Changes', false), mode('Full files', true)), body];
  }

  function openMessage(entry) {
    whole = false;
    show({ type: 'message', entry });
    const media = mediaIn(entry);
    const code = (entry.code ?? []).some((f) => !fileOf(f.key)?.media);
    const spokenOf = (entry.files ?? []).map((f) => fileOf(f.key)).filter((f) => f && !f.media);
    showPanel([entry.human ? null : face(entry.from), h('b', {}, entry.human ? 'You' : entry.from), toWhom(entry), h('time', {}, time(entry.time))].filter(Boolean),
      h('h2', {}, rich(entry.kind === 'release' ? `Finished with ${entry.text}` : entry.text, true)),
      entry.detail && h('div', { class: 'detail' }, rich(entry.detail, true)),
      media.map((f) => h('figure', {}, player(f), h('figcaption', {}, h('button', { class: 'path', type: 'button', onclick: () => openFile(f.key) }, f.name)))),
      spokenOf.length > 0 && h('ul', { class: 'rows-of' }, spokenOf.map((f) => h('li', {}, h('button', { type: 'button', onclick: () => openFile(f.key) }, icon('file'), h('span', { class: 'grow' }, f.name), h('span', { class: 'by' }, f.by))))),
      code && changes(entry));
  }

  function rowOf(e) {
    return h('li', {}, h('button', { type: 'button', onclick: () => openMessage(e) }, h('time', {}, time(e.time)), h('span', { class: 'grow' }, h('b', {}, e.human ? 'You' : e.from), `${e.kind === 'release' ? ` finished with ${short(e.text)}` : `${e.to.length ? ` ${DOES[e.type] ?? 'to'} ${list(e.forHuman ? e.to.map((n) => (inRoom().some((m) => m.name === n) ? n : 'you')) : e.to)}` : ''}: ${e.text}`}`)));
  }

  function openAgent(name) {
    const r = room();
    const m = inRoom().find((x) => x.name === name);
    if (!m) return;
    const a = r.swarm?.agents[name];
    const files = r.files.filter((f) => f.by === name);
    const held = state.claims.filter((c) => c.room === current && c.by === name);
    const messages = r.entries.filter((e) => spoken(e) && (e.from === name || e.to.includes(name))).slice(-8).reverse();
    show({ type: 'agent', name });
    const now = agentsNow(r, inRoom())[name];
    const facts = [['Now', m.state === 'working' || /^Waiting/.test(now.line) ? now.line : r.swarm && !r.swarm.running ? 'Paused' : STATES[m.state](m)], a && ['Model', `${a.model}, ${name === HEAD ? `to plan and judge. ${a.helper ?? 'A cheaper model'} settles small things` : a.level === 'strong' ? `a stronger model, for a hard job. ${a.helper ?? 'A cheaper model'} settles small changes` : 'a quick and cheap model, for a clear job'}`], a && ['Used', `${amount(a.tokens.in + a.tokens.out)} tokens, ${a.cost ? dollars(a.cost).replace('$0.00', 'under $0.01') : 'on your plan'}`]].filter(Boolean);
    showPanel([face(name), h('b', {}, name)],
      h('h2', {}, a ? a.task : name),
      a?.brief && h('div', { class: 'detail' }, rich(a.brief, true)),
      h('dl', { class: 'facts' }, facts.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v)))),
      !state.sample && h('button', { class: 'plain', type: 'button', onclick: () => { pick(name); input.focus(); } }, `Write to ${name}`),
      held.length > 0 && [h('h3', {}, 'Working on now'), h('ul', { class: 'rows-of' }, held.map((c) => h('li', {}, h('button', { type: 'button', onclick: () => free(c) }, icon('file'), h('span', { class: 'grow' }, c.text), h('span', { class: 'by' }, `since ${since(c.since)}`)))))],
      files.length > 0 && [h('h3', {}, 'Files'), h('div', { class: 'stills' }, files.filter((f) => ['image', 'video'].includes(f.media)).map((f) => h('button', { type: 'button', title: f.name, onclick: () => openFile(f.key) }, still(f)))), h('ul', { class: 'rows-of' }, files.filter((f) => !['image', 'video'].includes(f.media)).map((f) => h('li', {}, h('button', { type: 'button', onclick: () => openFile(f.key) }, icon('file'), h('span', { class: 'grow' }, f.name)))))],
      messages.length > 0 && [h('h3', {}, 'Latest messages'), h('ul', { class: 'rows-of talk-of' }, messages.map(rowOf))]);
  }

  function openFile(key) {
    const r = room();
    const claim = state.claims.find((c) => c.key === `file:${key}`);
    const f = fileOf(key) ?? (claim && { key, name: claim.text.replaceAll('\\', '/'), by: claim.by, status: 'planned' });
    if (!f) return;
    const about = r.entries.filter((e) => [...(e.code ?? []), ...(e.files ?? [])].some((x) => x.key === key)).reverse();
    const changed = about.filter((e) => e.code?.some((x) => x.key === key));
    whole = false;
    show({ type: 'file', key });
    let content = null;
    if (f.media) content = h('figure', {}, player(f));
    else if (changed.length) content = changes(changed[0], key);
    else if (f.status !== 'planned') {
      content = h('div', { class: 'files' }, h('p', { class: 'why' }, 'Opening...'));
      const box = content;
      api.text(current, key).then(({ text, hidden: why, missing }) => box.replaceChildren(missing ? h('p', { class: 'why' }, 'This file is no longer there.') : sheet(why ? { hidden: why } : { name: f.name, rows: text.split('\n').map((s, i) => ({ t: ' ', s, b: i + 1 })) }, true)), (error) => box.replaceChildren(h('p', { class: 'why' }, error.message)));
    }
    showPanel([face(f.by), h('b', {}, f.by), h('span', {}, f.status === 'planned' ? 'will work on this' : f.status === 'shared' ? 'shared this' : f.status === 'deleted' ? 'deleted this' : 'changed this last')],
      h('h2', {}, short(f.name)), f.name.includes('/') && h('p', { class: 'why' }, f.name),
      r.swarm && api.open && !state.sample && !['planned', 'deleted'].includes(f.status) && /\.html?$/i.test(f.name) && h('p', { class: 'opens' }, h('button', { class: 'primary', type: 'button', onclick: async (event) => {
        const button = event.currentTarget;
        const began = Date.now();
        button.disabled = true;
        const slow = setTimeout(() => { button.textContent = 'Starting the project...'; }, 400);
        try {
          const { url } = await api.open(current, f.name);
          // Browsers block a page that opens long after the click, so then it is one more click.
          if (Date.now() - began < 3000) { window.open(url, '_blank', 'noopener'); button.textContent = 'Open in the browser'; button.disabled = false; } else button.replaceWith(h('a', { href: url, target: '_blank', rel: 'noopener' }, `It is ready: open ${url.replace(/^https?:\/\/|\/$/g, '')}`));
          clearTimeout(slow);
        } catch (error) { clearTimeout(slow); button.replaceWith(h('span', { class: 'hint problem' }, error.message)); }
      } }, 'Open in the browser')),
      claim && h('p', { class: 'held' }, h('span', {}, `${claim.by} is working on it, so no other agent may change it.`), !state.sample && h('button', { class: 'plain', type: 'button', onclick: () => free(claim) }, 'Free it')),
      content, about.length > 0 && [h('h3', {}, 'Mentioned in'), h('ul', { class: 'rows-of talk-of' }, about.slice(0, 12).map(rowOf))]);
  }

  // The box for writing freely is made once, so that a half-written thought survives whatever happens around it.
  let editing = null;     // the note on the board that is being changed, if any
  const thought = h('textarea', { rows: '3', maxlength: '2000', dir: 'auto', 'aria-label': 'Write to the whole team', placeholder: 'Write anything, in your own words and your own language.', oninput: () => { thought.style.height = 'auto'; thought.style.height = `${Math.min(thought.scrollHeight + 2, 320)}px`; } });
  const pin = h('button', { class: 'primary', type: 'submit' }, 'Put on the board');
  const undo = h('button', { class: 'quiet', type: 'button', hidden: true, onclick: () => edit(null) }, 'Cancel');
  const pinned = h('p', { class: 'hint', 'aria-live': 'polite' });
  const writing = h('form', { class: 'free', onsubmit: async (event) => {
    event.preventDefault();
    if (!thought.value.trim() || pin.disabled) return;
    pin.disabled = true;
    try { await api.note({ room: current, text: thought.value, id: editing ?? undefined }); edit(null); } catch (error) { tellFree(error.message); }
    pin.disabled = false;
  } }, thought, h('div', { class: 'row-of' }, pin, undo, pinned));
  thought.addEventListener('keydown', (event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); writing.requestSubmit(); } });
  const board = h('div', { class: 'board' });

  function tellFree(problem) {
    const swarm = room()?.swarm;
    pinned.classList.toggle('problem', Boolean(problem));
    pinned.textContent = problem ?? (state.sample ? 'In this sample nobody is there to read it.' : swarm && !swarm.running ? 'The team is paused and reads this when it goes on.' : swarm ? 'Every agent is woken to read it.' : 'Every session here reads it.');
  }
  function edit(n) {
    editing = n?.id ?? null;
    thought.value = n?.text ?? '';
    thought.dispatchEvent(new Event('input'));
    pin.textContent = n ? 'Save' : 'Put on the board';
    undo.hidden = !n;
    tellFree();
    if (n) thought.focus();
  }

  /** Who has read a note. This is known, not guessed: an agent's place moves on when the words are put in front of it. */
  function readBy(n) {
    const all = inRoom();
    const seen = all.filter((m) => m.rooms[current] >= n.id).map((m) => m.name);
    const not = all.filter((m) => m.rooms[current] < n.id).map((m) => m.name);
    return !all.length ? '' : !not.length ? (all.length > 1 ? `Read by all ${all.length}` : `Read by ${seen[0]}`) : seen.length ? `Read by ${list(seen)}, not yet by ${list(not)}` : 'Not read yet';
  }

  function openBoard(about = null) {
    if (!room() || starting) return;
    show({ type: 'board', about });
    edit(null);
    showPanel(h('b', {}, title(current)), h('h2', {}, 'Shared board'), h('p', { class: 'why' }, 'What the whole team works from.'), api.note && writing, board);
    drawBoard();
    panel.querySelector('.fact.here')?.scrollIntoView({ block: 'nearest' });
  }

  function drawBoard() {
    const r = room();
    const here = opened.about?.toLowerCase();
    if (!pinned.classList.contains('problem')) tellFree();
    const items = [];
    const group = (name, kind) => {
      const notes = r.board.filter((n) => n.kind === kind);
      if (notes.length) items.push({ key: kind, sig: 0, make: () => h('h3', {}, name) });
      for (const n of notes) {
        const mark = n.about.toLowerCase() === here;
        const own = n.kind === 'words';
        const foot = own ? readBy(n) : '';
        items.push({ key: `${current} ${n.id}`, sig: [mark, foot, n.text], make: () => h('div', { class: `fact${mark ? ' here' : ''}` },
          !own && h('b', {}, upper(n.about)),
          h('p', { class: 'text-of', dir: 'auto' }, rich(n.text, true)),
          h('div', { class: 'by' }, h('span', {}, [own ? null : n.human ? 'You' : n.by, since(n.time), foot].filter(Boolean).join(', ')),
            own && api.note && [h('button', { class: 'link', type: 'button', onclick: () => edit(n) }, 'Change'), h('button', { class: 'link', type: 'button', onclick: () => { if (editing === n.id) edit(null); api.note({ room: current, id: n.id, remove: true }).catch((error) => tellFree(error.message)); } }, 'Take back')])) });
      }
    };
    group('From you', 'words'); group('Decisions', 'decision'); group('Facts', 'fact');
    if (!items.length) items.push({ key: 'none', sig: 0, make: () => h('p', { class: 'why' }, 'Nothing yet. Agents write their decisions and facts here too, so that they need not ask each other.') });
    keep(board, items);
  }

  // ---------- starting a swarm ----------
  function begin() {
    if (opened) closePanel();
    starting = true;
    newest = null;
    graph.clear();
    const ready = state.ais.filter((a) => a.ready);
    const need = h('textarea', { rows: '4', required: true, maxlength: '4000', placeholder: 'Create a Simple Website with Frontend and Backend.' });
    const folder = h('input', { required: true, value: byNews().find((r) => r.swarm)?.swarm.folder ?? state.folder, spellcheck: 'false', list: 'folders' });
    // Claude is offered model by model, since Head is where most of the money goes; the other tools choose for themselves.
    const leads = ready.flatMap((a) => (a.id === 'claude'
      ? [['opus', 'Opus', 'thinks best'], ['sonnet', 'Sonnet', 'half the price'], ['haiku', 'Haiku', 'cheapest']].map(([model, name, why]) => ({ ai: a.id, model, name: `Claude ${name}`, label: `Claude ${name}, ${why}` }))
      : [{ ai: a.id, name: a.head, label: a.label }]));
    const lead = h('select', { onchange: preview }, leads.map((l, i) => h('option', { value: String(i) }, l.label)));
    const test = h('input', { spellcheck: 'false', placeholder: 'npm test' });
    const size = h('select', { onchange: preview }, Array.from({ length: 8 }, (_, i) => h('option', { value: String(i + 1), selected: i === 2 }, String(i + 1))));
    const limit = h('input', { type: 'number', min: '0.1', max: '100', step: '0.1', value: '2', required: true });
    const boxes = state.ais.map((a) => h('label', { class: `ai${a.ready ? '' : ' missing'}` }, h('input', { type: 'checkbox', value: a.id, checked: a.ready && a.id === ready[0]?.id, disabled: !a.ready, onchange: preview }), h('b', {}, a.label), h('span', {}, a.ready ? a.maker : `Install: ${a.install}`)));
    const programs = h('input', { value: MEDIA_PROGRAMS, spellcheck: 'false' });
    const kinds = [['code', 'Code'], ['media', 'Video and media']].map(([value, name]) => h('label', {}, h('input', { type: 'radio', name: 'kind', value, checked: value === 'code', onchange: preview }), h('span', {}, name)));
    const isMedia = () => kinds[1].firstChild.checked;
    const tools = h('div', { class: 'tools-of', hidden: true }, h('label', {}, 'Programs the agents may run', programs), h('p', { class: 'hint' }, 'Node, Python and npx can change anything on this computer, not only the project folder. Remove what this job does not need. Heavy jobs such as renders wait for each other.'));
    const tests = h('div', { class: 'tools-of' }, h('label', {}, 'Test command, if the project has one', test), h('p', { class: 'hint' }, 'It runs after every round. What fails goes back to the agent who broke it, without costing Head a thought.'));
    const best = h('input', { type: 'checkbox' });
    const problem = h('p', { class: 'hint problem', role: 'alert' });
    const caution = h('p', { class: 'hint' });
    const go = h('button', { class: 'primary', type: 'submit', disabled: !ready.length }, 'Start the swarm');
    const picked = () => boxes.map((b) => b.querySelector('input')).filter((b) => b.checked).map((b) => b.value);
    function preview() {
      const chosen = picked().map((id) => state.ais.find((a) => a.id === id));
      tools.hidden = !isMedia(); tests.hidden = isMedia();
      caution.textContent = chosen.some((a) => a.free) ? 'OpenCode uses free models, whose makers may keep and learn from what they are sent. Use it only for work you could make public.' : '';
      const names = Array.from({ length: Number(size.value) }, (_, i) => `Agent ${i + 1}`);
      const label = leads[lead.value]?.name ?? 'Not installed';
      graph.update({
        nodes: [{ id: 'you', kind: 'you', label: state.human }, { id: 'agent:Head', kind: 'agent', label: HEAD, head: true }, ...names.map((n) => ({ id: `agent:${n}`, kind: 'agent', label: n, ghost: true }))],
        links: [{ id: 'you | Head', a: 'you', b: 'agent:Head', kind: 'talk', count: 1 }, ...names.map((n) => ({ id: `Head | ${n}`, a: 'agent:Head', b: `agent:${n}`, kind: 'talk', count: 1 }))],
        agents: { [HEAD]: { hue: null, state: 'here', line: label }, ...Object.fromEntries(names.map((n, i) => [n, { hue: i + 1, state: 'here', line: chosen.length ? chosen[i % chosen.length].quick : 'No AI chosen' }])) },
      });
    }
    start.replaceChildren(h('form', { onsubmit: async (event) => {
      event.preventDefault();
      go.disabled = true; problem.textContent = '';
      try {
        const { room: made } = await api.swarm({ text: need.value, folder: folder.value, ais: picked(), lead: leads[lead.value].ai, head: leads[lead.value].model, check: isMedia() ? '' : test.value, best: best.checked, size: Number(size.value), limit: Number(limit.value), programs: isMedia() ? programs.value : '' });
        current = awaited = made; memory.setItem('swarm.room', made); starting = false; newest = null; graph.clear(); draw();
      } catch (error) { problem.textContent = error.message; go.disabled = false; }
    } },
    h('h1', {}, 'What do you need done?'),
    h('p', { class: 'lead' }, 'Head splits the work and hires a cheap agent for each part. You can talk to Head, or give any agent an order yourself.'),
    h('label', {}, 'Your request', need), h('label', {}, 'Project folder', folder), h('datalist', { id: 'folders' }, [...new Set(state.rooms.map((r) => r.swarm?.folder).filter(Boolean))].map((f) => h('option', { value: f }))),
    h('fieldset', {}, h('legend', {}, 'Kind of work'), h('div', { class: 'segments' }, kinds), tools, tests),
    h('fieldset', {}, h('legend', {}, 'AIs that may work on it'), h('div', { class: 'ais' }, boxes), caution),
    h('div', { class: 'three' }, h('label', {}, 'Head runs on', lead), h('label', {}, 'Agents at most', size), h('label', {}, 'Limit in $', limit)),
    h('label', { class: 'tick' }, best, h('span', {}, 'Best design', h('small', {}, 'A stronger model makes what people see first. Slower, and can cost as much as Opus alone.'))),
    h('p', { class: 'hint' }, 'The agents change files in this folder, so save or commit your own work first. The limit counts Claude and paid OpenCode models; the others use your plan with them.'),
    problem, h('div', { class: 'buttons' }, go, state.rooms.length > 0 && h('button', { class: 'quiet', type: 'button', onclick: () => enter(room() ? current : byNews()[0].name) }, 'Back')),
    h('p', { class: 'other' }, 'Already have sessions open? ', h('button', { class: 'link', type: 'button', onclick: invite }, 'Connect them instead'))));
    preview();
    drawFrame();
    need.focus({ preventScroll: true });
  }

  // ---------- writing ----------
  function drawChoice() {
    const swarm = room()?.swarm;
    const names = inRoom().map((m) => m.name).filter((n) => !swarm || n !== HEAD);
    if (to === HEAD && swarm) to = null;
    if (to && !names.includes(to)) to = null;
    const all = swarm ? HEAD : 'Everyone';
    keep(choice, [{ key: '', sig: all, make: () => h('option', { value: '' }, all) }, ...names.map((name) => ({ key: name, sig: 0, make: () => h('option', { value: name }, name) }))]);
    choice.value = to ?? '';
    hint();
  }

  // Tell the truth about when a message will be noticed, before it is sent.
  function hint(problem) {
    note.classList.toggle('problem', Boolean(problem));
    if (problem) { note.textContent = problem; return; }
    const swarm = room()?.swarm;
    const target = to ?? (swarm ? HEAD : null);
    const readers = inRoom().filter((m) => !target || m.name === target);
    const which = (...states) => readers.filter((m) => states.includes(m.state)).map((m) => m.name);
    const [idle, now, later] = [which('idle'), which('working'), which('here', 'quiet', 'away')];
    input.disabled = send.disabled = choice.disabled = Boolean(state.sample);
    const text = state.sample ? 'This is a recorded sample. In a real swarm you would answer Head here.' : swarm && !swarm.running ? 'Your message starts the swarm again.'
      : [now.length && `${list(now)} will see this within moments.`, idle.length && `${list(idle)} will wake up to read it.`, later.length && `${list(later)} will see it when next active.`].filter(Boolean).join(' ') || 'Nobody is here yet.';
    if (note.textContent !== text) note.textContent = text;
  }

  function answer(entry) {
    answering = entry;
    quote.hidden = !entry;
    quote.replaceChildren(...(entry ? [h('span', {}, h('b', {}, `Reply to ${entry.from}: `), entry.text), h('button', { class: 'link', type: 'button', onclick: () => answer(null) }, 'Cancel')] : []));
    if (entry) { pick(inRoom().some((m) => m.name === entry.from) ? entry.from : null); input.focus(); }
  }

  function grow() { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 160)}px`; }

  async function submit(event) {
    event.preventDefault();
    const text = input.value.trim();
    if (!text || send.disabled) return;
    send.disabled = true;
    try {
      await api.say({ room: current, text, to: to ? [to] : [], re: answering?.id });
      if (answering) { answer(null); pick(null); }
      input.value = '';
      grow(); toEnd(); hint();
    } catch (error) { hint(error.message); }
    send.disabled = false;
    input.focus();
  }

  function drawFrame() { talk.hidden = starting; start.hidden = !starting; status.hidden = legend.hidden = starting; app.classList.toggle('starting', starting); drawTabs(); }

  function draw() {
    if (!state) return;
    keep(you, [{ key: 'you', sig: state.human, make: () => h('span', {}, state.human) }]);
    if (starting) return drawTabs();
    if (awaited && awaited === current && !room()) return;
    awaited = null;
    if (!room()) { current = byNews()[0]?.name ?? null; newest = null; graph.clear(); if (!current) return begin(); }
    drawFrame(); drawGraph(); drawChoice(); drawLog();
    if (opened?.type === 'board') drawBoard();
  }

  function enter(name) {
    if (opened) closePanel();
    starting = false;
    current = name; to = null; newest = null; answer(null);
    graph.clear();
    memory.setItem('swarm.room', name);
    draw(); toEnd(); input.focus();
  }

  // ---------- small windows ----------
  function ask(...content) { dialog.replaceChildren(...content.filter(Boolean)); dialog.showModal(); }
  const buttons = (...all) => h('div', { class: 'buttons' }, ...all);
  const cancel = (label) => h('button', { class: 'quiet', type: 'button', onclick: () => dialog.close() }, label);

  function usage() {
    const swarm = room().swarm;
    const field = h('input', { type: 'number', min: '0.1', max: '100', step: '0.1', value: Math.max(swarm.limit, Math.ceil(swarm.spent + 1)) });
    const problem = h('p', { class: 'hint problem' });
    ask(h('h2', {}, `${dollars(swarm.spent)} of ${dollars(swarm.limit)} used`),
      h('table', {}, h('thead', {}, h('tr', {}, ['Agent', 'Model', 'New tokens', 'Reread cheaply', 'Cost'].map((t) => h('th', {}, t)))),
        h('tbody', {}, Object.entries(swarm.agents).map(([name, a]) => h('tr', {}, h('th', {}, name), h('td', {}, a.model, a.helper && a.helper !== a.model && h('small', {}, `small things: ${a.helper}`)), h('td', {}, amount(a.tokens.in + a.tokens.out)), h('td', {}, amount(a.tokens.cached)), h('td', {}, a.cost ? dollars(a.cost).replace('$0.00', 'Under $0.01') : 'Your plan'))))),
      api.limit && !state.sample && h('label', {}, 'Limit in $', field), problem,
      buttons(cancel('Close'), api.limit && !state.sample && h('button', { class: 'primary', type: 'button', onclick: async () => { try { await api.limit(current, Number(field.value)); dialog.close(); } catch (error) { problem.textContent = error.message; } } }, 'Change the limit')));
  }

  function free(claim) {
    const problem = h('p', { class: 'hint problem' });
    ask(h('h2', {}, `${claim.by} is busy with ${short(claim.text)}`),
      h('p', {}, claim.gone ? 'That session has gone, so others may already take this over.' : `Since ${since(claim.since)}. Until it is done, no other agent may take it. If you free it, ${claim.by} is told.`), problem,
      buttons(cancel('Leave it'), h('button', { class: 'primary', type: 'button', onclick: async () => {
        try { await api.release(claim.key); dialog.close(); } catch (error) { problem.textContent = error.message; }
      } }, 'Free it')));
  }

  function rename() {
    const field = h('input', { value: state.human, maxlength: '40', 'aria-label': 'Your name', required: true });
    const problem = h('p', { class: 'hint problem' });
    ask(h('form', { onsubmit: async (event) => {
      event.preventDefault();
      try { await api.rename(field.value); dialog.close(); } catch (error) { problem.textContent = error.message; }
    } }, h('h2', {}, 'Your name'), h('p', {}, 'Agents see this name and can call you by it.'), field, problem, buttons(cancel('Cancel'), h('button', { class: 'primary' }, 'Save'))));
    field.select();
  }

  function invite() {
    const where = h('input', { value: 'promo-reel', maxlength: '40', oninput: write });
    const name = h('input', { value: 'Video', maxlength: '40', oninput: write });
    const text = h('textarea', { rows: '5', readonly: true, 'aria-label': 'Text to paste' });
    const copy = h('button', { class: 'primary', type: 'button', onclick: async () => {
      text.select();
      try { await navigator.clipboard.writeText(text.value); copy.textContent = 'Copied'; } catch { copy.textContent = 'Press Ctrl+C'; }
    } }, 'Copy');
    function write() {
      const plain = (value) => value.replace(/["`$\\]/g, '').trim();
      text.value = `Join the Swarm AI room "${plain(where.value)}" with: swarm join "${plain(where.value)}" --as "${plain(name.value)}". Then tell the others in one short line what you are working on, and claim files and heavy jobs before you start them.`;
      copy.textContent = 'Copy';
    }
    write();
    ask(h('h2', {}, 'Connect sessions you have open'), h('p', {}, 'Paste this once into each Claude Code session that has the Swarm AI plugin, with another name each time. From then on they reach each other by themselves, and you see them here.'),
      h('div', { class: 'pair' }, h('label', {}, 'Room', where), h('label', {}, 'Name for the session', name)), text, buttons(cancel('Close'), copy));
  }

  return { update(next) { state = next; draw(); }, connected(yes) { lost.hidden = yes; }, enter(name) { awaited = name; if (state) enter(name); }, graph };
}
