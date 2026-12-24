// Turns a room into the graph: who is here, what they work on, and how it all hangs together.
// Every line stands for something that happened. Nothing here is decoration.

export const HEAD = 'Head';
const MOST_FILES = 90;
const last = (path) => path.replace(/\/+$/, '').split('/').at(-1);
const agentId = (name) => `agent:${name}`;
export const fileId = (key) => `file:${key}`;
const noteId = (about) => `note:${about.toLowerCase()}`;

/** Names short enough to read, and long enough to tell two files with the same name apart. */
function shortNames(files) {
  const seen = new Map();
  for (const f of files) seen.set(last(f.name), (seen.get(last(f.name)) ?? 0) + 1);
  return (f) => (seen.get(last(f.name)) > 1 ? f.name.split('/').slice(-2).join('/') : last(f.name));
}

/** Photos of the same page follow each other (index-1.png, index-2.png). Only the last one stands for the page as it is. */
function latestLooks(files) {
  const newest = new Map();
  const shots = files.flatMap((f) => { const m = /^(.*[\\/]looks[\\/].*)-(\d+)\.png$/.exec(f.key); return m ? [{ key: f.key, page: m[1], n: Number(m[2]) }] : []; });
  for (const s of shots) if (!(newest.get(s.page)?.n > s.n)) newest.set(s.page, s);
  return new Map(shots.map((s) => [s.key, newest.get(s.page).key]));
}

/** Everyone a message goes to. The human appears under their own name, whatever they have called themselves since. */
const receivers = (e, agents) => e.to.map((name) => (agents.has(name) ? agentId(name) : e.forHuman ? 'you' : null)).filter(Boolean);

/**
 * nodes: { id, kind: you|agent|file|note|job, label, by }        links: { id, a, b, kind, count, at }
 *   talk   a wrote to b            made    a changed or produced file b     holds  a is working on b now
 *   given  file a was handed to b  wrote   a put note b on the board        named  a spoke about file b
 *   waits  a may go on once b is free
 */
export function graphOf({ room, members, claims, human }) {
  const agents = new Map(members.map((m) => [m.name, m]));
  const nodes = new Map();
  const links = new Map();
  const link = (a, b, kind, at = 0) => {
    if (a === b || !nodes.has(a) || !nodes.has(b)) return;
    const id = kind === 'talk' ? [a, b].sort().join(' | ') : `${a} | ${b}`;
    const known = links.get(id);
    if (!known) links.set(id, { id, a, b, kind, count: 1, at });
    else { known.count++; known.at = Math.max(known.at, at); if (kind === 'holds' || (kind === 'made' && known.kind === 'named')) known.kind = kind; }
  };

  for (const m of members) nodes.set(agentId(m.name), { id: agentId(m.name), kind: 'agent', label: m.name, head: Boolean(room.swarm) && m.name === HEAD });
  if (room.swarm || room.entries.some((e) => e.human || e.forHuman)) nodes.set('you', { id: 'you', kind: 'you', label: human });

  // There is one computer, so something held in another room counts here too, as soon as someone here waits for it.
  const queue = (c) => (c.waiting ?? []).filter((w) => w.room === room.name && agents.has(w.name));
  const held = claims.filter((c) => c.room === room.name || queue(c).length);
  const holder = new Map(held.map((c) => [c.key, c]));
  const looks = latestLooks(room.files);
  const current = (key) => looks.get(key) ?? key;
  const files = new Map(room.files.filter((f) => current(f.key) === f.key).sort((a, b) => b.id - a.id).slice(0, MOST_FILES).map((f) => [f.key, f]));
  for (const c of held) {
    const key = c.key.replace(/^file:/, '');
    // A file that was assigned but not yet touched is part of the plan, so it is shown from the start.
    if (c.kind === 'file' && !files.has(key)) files.set(key, { key, name: c.text.replaceAll('\\', '/'), by: c.by, status: 'planned', media: null });
  }
  const name = shortNames([...files.values()]);
  for (const f of files.values()) nodes.set(fileId(f.key), { id: fileId(f.key), kind: 'file', label: name(f), by: f.by, media: f.media, version: f.id ?? 0, planned: f.status === 'planned', gone: f.status === 'deleted', held: holder.has(`file:${f.key}`) });
  for (const c of held) if (c.kind === 'job') nodes.set(c.key, { id: c.key, kind: 'job', label: c.text, by: c.room === room.name ? c.by : null });
  for (const n of room.board) nodes.set(noteId(n.about), { id: noteId(n.about), kind: 'note', label: n.about, by: n.human ? null : n.by, decision: n.kind !== 'fact', own: n.kind === 'words' });

  for (const e of room.entries) {
    const from = e.human ? 'you' : agentId(e.from);
    if (e.kind === 'note') link(from, noteId(e.about), 'wrote', e.id);
    if (e.kind === 'say') for (const to of receivers(e, agents)) link(from, to, 'talk', e.id);
    const isHead = room.swarm && e.from === HEAD;
    for (const f of e.code ?? []) link(from, fileId(f.key ?? f.name), 'made', e.id);
    for (const f of e.files ?? []) {
      const known = files.get(current(f.key));
      const first = known?.by === e.from && known.status === 'shared';
      if (first || !isHead) link(from, fileId(current(f.key)), first ? 'made' : 'named', e.id);
    }
    // Handing over a file ties it to whoever takes it from there. Head sees everything, so that says nothing.
    if (e.kind === 'say' && e.type !== 'task') for (const f of [...(e.code ?? []), ...(e.files ?? [])]) for (const to of receivers(e, agents)) if (to !== 'you' && !(room.swarm && to === agentId(HEAD))) link(fileId(current(f.key ?? f.name)), to, 'given', e.id);
  }
  for (const c of held) {
    const thing = c.kind === 'job' ? c.key : fileId(c.key.slice(5));
    if (c.room === room.name) link(agentId(c.by), thing, 'holds', Number.MAX_SAFE_INTEGER);
    for (const w of queue(c)) link(agentId(w.name), thing, 'waits', Number.MAX_SAFE_INTEGER);
  }
  return { nodes: [...nodes.values()], links: [...links.values()] };
}

/** The way one new entry travels through the graph: a list of [from, to]. */
export function pathsOf(e, names) {
  const from = e.human ? 'you' : agentId(e.from);
  if (e.kind === 'note') return [[from, noteId(e.about)]];
  const files = [...(e.code ?? []), ...(e.kind === 'work' ? e.files ?? [] : [])].map((f) => [from, fileId(f.key ?? f.name)]);
  return e.kind === 'say' ? [...files, ...receivers(e, new Map(names.map((n) => [n, 1]))).map((to) => [from, to])] : files;
}
