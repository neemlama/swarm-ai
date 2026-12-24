// The messenger page. It listens on this computer only, and changes need a token that only the page has.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { AIS, available, modelName } from './ais.js';
import { keepProjects, projectFor, runProject, running, stopProjects } from './dev.js';
import { look } from './look.js';
import { linkTo, pageCalled, pageIn, siteFor, TYPES } from './site.js';
import * as store from './store.js';
import { supervise } from './swarm.js';
import { state } from './words.js';

const UI = new URL('./ui/', import.meta.url);
const FILES = new Map(['index.html', 'app.js', 'code.js', 'graph.js', 'links.js', 'live.js', 'style.css', 'icon.svg'].map((f) => [f === 'index.html' ? '/' : `/${f}`, f]));
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; media-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const SHOWN = 300;

/** Sends a picture, sound or video. Players ask for a part at a time, which is what lets people skip around in it. */
function sendMedia(request, response, file) {
  let size;
  try { size = fs.statSync(file).size; } catch { return response.writeHead(404).end('This file is no longer there.'); }
  const headers = { 'content-type': TYPES[file.split('.').at(-1).toLowerCase()] ?? 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    'cross-origin-resource-policy': 'same-origin', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" };
  const asked = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? '');
  const from = asked ? (asked[1] ? Number(asked[1]) : Math.max(0, size - Number(asked[2]))) : 0;
  const to = asked?.[1] && asked[2] ? Math.min(Number(asked[2]), size - 1) : size - 1;
  if (asked && from > to) return response.writeHead(416, { 'content-range': `bytes */${size}` }).end();
  response.writeHead(asked ? 206 : 200, { ...headers, 'content-length': size ? to - from + 1 : 0, ...(asked && { 'content-range': `bytes ${from}-${to}/${size}` }) });
  if (!size) return response.end();
  const stream = fs.createReadStream(file, { start: from, end: to });
  stream.on('error', () => response.destroy());
  response.on('close', () => stream.destroy());
  return stream.pipe(response);
}

const cache = new Map();
function roomView(name) {
  const stamp = store.roomStamp(name);
  if (cache.get(name)?.stamp !== stamp) {
    const entries = store.readRoom(name);
    cache.set(name, { stamp, view: { name, earlier: Math.max(0, entries.length - SHOWN), entries: entries.slice(-SHOWN), board: store.boardOf(name), files: store.filesOf(name), reviews: store.reviews(entries) } });
  }
  return cache.get(name).view;
}

function swarmView(name) {
  const swarm = store.swarmOf(name);
  if (!swarm) return null;
  const { folder, running: isOn, note, spent, limit, size, programs = [] } = swarm;
  return { folder, running: isOn, sites: running(folder), note, spent, limit, size, programs, agents: Object.fromEntries(Object.entries(swarm.agents).map(([who, a]) => [who, { task: a.task, brief: a.brief, ai: AIS[a.ai]?.label ?? a.ai, model: modelName(a), ...(a.helper && { helper: modelName({ ...a, model: a.helper }) }), level: a.level, cost: a.cost, tokens: a.tokens }])) };
}

const snapshot = (boot, sample) => JSON.stringify({
  boot,
  sample,
  human: store.humanName(),
  folder: process.cwd(),
  ais: available(),
  rooms: store.rooms().map((name) => ({ ...roomView(name), swarm: swarmView(name) })),
  members: store.members().map((m) => ({ name: m.name, rooms: m.rooms, state: state(m), doing: m.doing ?? null, look: m.look ?? 0, seen: Math.floor(m.seen / 60_000) * 60_000 })),
  claims: store.claims().map(({ key, kind, text, by, room, since, gone, waiting = [] }) => ({ key, kind, text, by, room, since, gone, waiting: waiting.map(store.memberNamed).filter(Boolean).map((m) => ({ name: m.name, room: m.room })) })),
});

const folderOf = (room) => {
  const swarm = store.swarmOf(store.roomName(room));
  if (!swarm) throw new store.Refusal('Only the files of a team can be opened.');
  return swarm.folder;
};

const ACTIONS = {
  '/say': ({ room, text, to, re }) => store.speak({ room: store.roomName(room), text, to, re }),
  '/note': ({ room, about, text, kind, id, remove }) => store.note({ room: store.roomName(room), about, text, kind, id, remove: Boolean(remove), from: store.humanName(), human: true }),
  '/swarm': (wish) => {
    const ready = available().filter((a) => a.ready).map((a) => a.id);
    for (const id of [...(Array.isArray(wish.ais) ? wish.ais : []), wish.lead].filter(Boolean)) if (!ready.includes(id)) throw new store.Refusal(`${AIS[id]?.label ?? 'That AI'} is not installed on this computer.`);
    return { room: store.createSwarm(wish).room };
  },
  '/pause': ({ room }) => { store.updateSwarm(store.roomName(room), () => ({ running: false, note: 'Paused by you. Write to Head to go on.' })); },
  '/limit': ({ room, limit }) => {
    const amount = Number(limit);
    if (!(amount > 0 && amount <= 100)) throw new store.Refusal('Give an amount between 0.10 and 100 dollars.');
    store.updateSwarm(store.roomName(room), () => ({ limit: amount }));
  },
  '/open': async ({ room, file }) => {
    const { url } = await openPage(folderOf(room), file, false);
    return { url };
  },
  '/stop': async ({ room, url }) => { await stopProjects(folderOf(room), url); },
  '/release': ({ key }) => store.release({ key: String(key), from: store.humanName(), human: true }),
  '/name': ({ name }) => store.setHumanName(name),
};

async function body(request) {
  let raw = '';
  for await (const chunk of request) { raw += chunk; if (raw.length > 50_000) throw new store.Refusal('That is too long.'); }
  try { return JSON.parse(raw); } catch { throw new store.Refusal('That request could not be read.'); }
}

export function createServer({ sample = false, leave } = {}) {
  const token = randomUUID();
  const boot = randomUUID();
  const viewers = new Set();
  let last = '';
  const pulse = setInterval(() => {
    if (!viewers.size) return;
    let now;
    try { now = snapshot(boot, sample); } catch { return; } // caught mid-change: the next look will do
    if (now === last) return;
    last = now;
    for (const viewer of viewers) viewer.write(`data: ${now}\n\n`);
  }, 500);

  const server = http.createServer(async (request, response) => {
    const reply = (status, text, type = 'text/plain; charset=utf-8') => response.writeHead(status, { 'content-type': type, 'content-security-policy': CSP, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }).end(text);
    // Another website could point its own name at this computer. Only answer to the local names.
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(request.headers.host ?? '')) return reply(403, 'Not available under this name.');
    const { pathname } = new URL(request.url, 'http://localhost');
    if (request.method === 'GET') {
      if (pathname === '/ping') return reply(200, 'swarm-ai');
      if (pathname === '/ping/home') return reply(200, store.homeMark());
      if (pathname === '/events') {
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
        last = snapshot(boot, sample);
        response.write(`retry: 1000\ndata: ${last}\n\n`);
        viewers.add(response);
        return request.on('close', () => viewers.delete(response));
      }
      if (pathname === '/code') {
        const query = new URL(request.url, 'http://localhost').searchParams;
        const id = Number(query.get('id'));
        const room = store.rooms().find((r) => r === query.get('room'));
        return room && Number.isInteger(id) ? reply(200, JSON.stringify(store.codeOf(room, id)), 'application/json') : reply(404, 'Nothing here.');
      }
      if (pathname === '/file') {
        // Only files that an agent worked on or named in a message, and only for this page, not for another website.
        const query = new URL(request.url, 'http://localhost').searchParams;
        const room = store.rooms().find((r) => r === query.get('room'));
        const known = room && store.filesOf(room).find((f) => f.key === query.get('key'));
        if (!known || !['same-origin', undefined].includes(request.headers['sec-fetch-site'])) return reply(404, 'Nothing here.');
        if (known.media) return sendMedia(request, response, known.key);
        const { text = null, hidden = null, missing = false } = store.textOf(known.key);
        return reply(200, JSON.stringify({ text, hidden, missing }), 'application/json');
      }
      const file = FILES.get(pathname);
      if (!file) return reply(404, 'Nothing here.');
      const content = fs.readFileSync(new URL(file, UI));
      return reply(200, pathname === '/' ? content.toString().replace('{{token}}', token) : content, TYPES[file.split('.').at(-1)]);
    }
    const closing = pathname === '/close' && leave;
    if (request.method !== 'POST' || !(closing || Object.hasOwn(ACTIONS, pathname))) return reply(404, 'Nothing here.');
    if (request.headers['x-swarm-token'] !== token) return reply(403, 'This page is out of date. Reload it.');
    if (closing) { reply(200, 'null', 'application/json'); return leave(); }
    try {
      if (sample && pathname !== '/note') throw new store.Refusal('This is a sample, so no agent is listening. Start a real swarm with: swarm open');
      return reply(200, JSON.stringify((await ACTIONS[pathname](await body(request))) ?? null), 'application/json');
    } catch (error) {
      if (!(error instanceof store.Refusal)) console.error(error);
      return reply(error instanceof store.Refusal ? 400 : 500, error instanceof store.Refusal ? error.message : 'Something went wrong in Swarm AI. See the window it runs in.');
    }
  });
  server.on('close', () => clearInterval(pulse));
  return server;
}

/** Shows a page of a team on localhost. The browser opens only for a human who asked, never because an agent likes to. */
async function openPage(folder, file, show) {
  const project = projectFor(folder, file);
  const page = project ? null : pageIn(folder, pageCalled(file));
  const { label, url } = project ? await runProject(project) : { url: linkTo(await siteFor(folder), page) };
  const name = page ?? `The ${label} project`;
  if (show) openBrowser(url);
  return { name, url };
}

export function openBrowser(url) {
  const [command, ...args] = { win32: ['cmd', '/c', 'start', '', url], darwin: ['open', url] }[process.platform] ?? ['xdg-open', url];
  spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

export async function serve({ port, browser, sample = false }) {
  const url = `http://localhost:${port}`;
  let swarms = { close() {} };
  let projects = { close: async () => {} };
  const leave = () => { swarms.close(); Promise.race([projects.close(), new Promise((done) => setTimeout(done, 3000))]).finally(() => setTimeout(() => process.exit(0), 300)); };
  const server = createServer({ sample, leave });
  try {
    await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  } catch (error) {
    server.close();
    server.emit('close');
    if (error.code !== 'EADDRINUSE') throw error;
    const ours = await fetch(`http://127.0.0.1:${port}/ping`, { signal: AbortSignal.timeout(2000) }).then((r) => r.text()).catch(() => '');
    if (ours !== 'swarm-ai') throw new store.Refusal(`Port ${port} is used by another program. Try: swarm open --port ${port + 1}`);
    if (browser) openBrowser(url);
    return `Swarm AI is already open at ${url}`;
  }
  if (!sample) { projects = keepProjects(); swarms = supervise({ open: openPage, photo: look }); }
  process.once('SIGINT', leave);
  process.once('SIGTERM', leave);
  if (browser) openBrowser(url);
  return `Swarm AI is open at ${url}. Keep this window open; press Ctrl+C to close it. Your own sessions can talk without it; a swarm pauses.`;
}
