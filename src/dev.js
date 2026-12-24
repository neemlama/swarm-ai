// Starts the development server of a React, Next.js or Astro project, so that it opens like any other page.
//
// An agent can change the "dev" line in package.json, and that line can hold any command, so it is never run. It is only
// read: if it plainly starts one of the tools below, that tool is started directly, out of the project's own packages,
// for this computer only. Nothing is installed, and a server lives no longer than Swarm AI (see src/guard.js).
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { FIRST_PORT } from './site.js';
import * as store from './store.js';

const TOOLS = {
  // Without --ignore-lock Astro may go into the background, out of our reach, or refuse because the human has it running.
  // It cannot do that and --force. If its port is taken it moves to the next one, and only says so.
  astro: { label: 'Astro', line: /^astro dev(?=\s|$)/, file: (dir, { bin }) => path.join(dir, bin.astro ?? bin), args: (port, own) => ['dev', ...own.filter((w) => w !== '--force'), '--port', port, '--host', '127.0.0.1', '--ignore-lock'], env: { ASTRO_TELEMETRY_DISABLED: '1' } },
  next: { label: 'Next.js', line: /^next dev(?=\s|$)/, file: (dir, { bin }) => path.join(dir, bin.next ?? bin), args: (port, own) => ['dev', ...own, '--port', port, '--hostname', '127.0.0.1'] },
  vite: { label: 'Vite', line: /^vite(?: dev| serve)?(?=\s|$)/, file: (dir, { bin }) => path.join(dir, bin.vite ?? bin), args: (port, own) => [...own, '--port', port, '--strictPort', '--host', '127.0.0.1'] },
  // Its own command only starts this file, and would stand between it and us.
  'react-scripts': { label: 'Create React App', line: /^react-scripts start(?=\s|$)/, file: (dir) => path.join(dir, 'scripts/start.js'), args: () => [], env: { CI: 'true' }, says: /Starting the development server/ },
};
// What may stand behind the tool, and how many words belong to it. The port and the host are ours to choose.
const KEPT = { '--config': 1, '-c': 1, '--mode': 1, '-m': 1, '--base': 1, '--force': 0, '--turbo': 0, '--turbopack': 0, '--webpack': 0 };
const DROPPED = { '--port': 1, '-p': 1, '--hostname': 1, '-H': 1, '--host': 1, '--open': 1, '--strictPort': 0 };
const PATIENCE = 90_000;
const ADDRESS = /https?:\/\/(?:localhost|127\.0\.0\.1):(\d+)/; // how a tool says that it listens, and where

const refuse = (message, more) => { throw Object.assign(new store.Refusal(message), more); };
const isDir = (dir) => Boolean(fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory());
const isIn = (folder, dir) => { const inner = path.relative(store.canonical(folder), store.canonical(dir)); return !inner.startsWith('..') && !path.isAbsolute(inner); };
const nap = (ms) => new Promise((done) => setTimeout(done, ms));

// ---------- which project is meant ----------

/** What a folder's package.json says about it, or null if it is none of ours. */
function projectAt(dir) {
  let pack;
  try { pack = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); } catch { return null; }
  const packages = { ...pack?.dependencies, ...pack?.devDependencies };
  const tool = Object.keys(TOOLS).find((t) => Object.hasOwn(packages, t));
  return tool ? { dir, tool, scripts: pack.scripts ?? {} } : null;
}

/** The folder itself if it is a project, or else the projects one or two folders below it. */
function projectsIn(folder) {
  const own = projectAt(folder);
  if (own) return [own];
  const below = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && !/^\.|^(node_modules|dist|build|out|target|vendor)$/.test(d.name)).slice(0, 60).map((d) => path.join(dir, d.name)); } catch { return []; } };
  return below(folder).flatMap((dir) => { const found = projectAt(dir); return found ? [found] : below(dir).map(projectAt).filter(Boolean); });
}

/**
 * Which project and which address in it somebody means by "localhost/about", "web", "web/about" or "index.html".
 * Null when it is an ordinary file, which needs no server of its own.
 */
export function projectFor(folder, what) {
  const name = String(what ?? '').trim().replaceAll('\\', '/');
  const local = /^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/(.*))?$/i.exec(name);
  if (local) {
    const all = projectsIn(folder);
    if (all.length > 1) refuse(`There are several projects here: ${all.map((p) => path.relative(folder, p.dir).replaceAll('\\', '/')).join(', ')}. Name the folder of one, as in: open ${path.relative(folder, all[0].dir).replaceAll('\\', '/')}`);
    return all.length ? { ...all[0], route: `/${local[1] ?? ''}` } : null;
  }
  const [asked, end = ''] = /^([^?#]*)(.*)$/.exec(name).slice(1);
  let at = path.resolve(folder, asked.replace(/^\/+/, '') || '.');
  if (!isIn(folder, at)) return null;
  const rest = [];
  while (!fs.existsSync(at) && path.relative(folder, at)) { rest.unshift(path.basename(at)); at = path.dirname(at); }
  let dir = isDir(at) ? at : path.dirname(at);
  let project = projectAt(dir);
  while (!project && path.relative(folder, dir)) { dir = path.dirname(dir); project = projectAt(dir); }
  if (!project) return null;
  // "web/about" is a page of web. "web/abuot.html" is a file that is not there.
  if (rest.length) return at === dir && !/\.\w+$/.test(rest.at(-1)) ? { ...project, route: `/${rest.join('/')}${end}` } : null;
  if (at === dir) return { ...project, route: `/${end}` };
  if (!/\.html?$/i.test(at)) return null;
  const inner = path.relative(dir, at).replaceAll('\\', '/');
  if (project.tool === 'vite' && (inner === 'index.html' || /<script[^>]+type\s*=\s*["']?module/i.test(fs.readFileSync(at, 'utf8'))) && !/^(dist|build)\//.test(inner)) return { ...project, route: `/${inner.replace(/^index\.html$/, '')}${end}` };
  if (project.tool === 'react-scripts' && inner === 'public/index.html') return { ...project, route: `/${end}` };
  return null;
}

// ---------- starting it ----------

/** The words the project itself puts behind its tool. Anything we do not know is a reason not to start it. */
function ownWords({ dir, tool, scripts }) {
  const { line } = TOOLS[tool];
  const own = scripts.dev ?? (line.test(scripts.start ?? '') ? scripts.start : '');
  if (!own) return [];
  const no = () => refuse(`Its dev command is "${own.slice(0, 100)}". Swarm AI starts only ${Object.values(TOOLS).map((t) => t.label).join(', ')}, and nothing beside them, so ${store.humanName()} has to start this one in a terminal.`);
  if (!line.test(own) || /[;&|<>$`"'%^()\n]/.test(own)) no();
  const words = own.replace(line, '').trim().split(/\s+/).filter(Boolean).flatMap((w) => (/^--?\w[\w-]*=/.test(w) ? [w.slice(0, w.indexOf('=')), w.slice(w.indexOf('=') + 1)] : [w]));
  const kept = [];
  while (words.length) {
    const word = words.shift();
    const known = KEPT[word] ?? DROPPED[word];
    if (known === undefined) no();
    const value = known && words.length && !words[0].startsWith('-') ? [words.shift()] : [];
    if (/^(--config|-c)$/.test(word) && value[0] && !isIn(dir, path.resolve(dir, value[0]))) no();
    if (word in KEPT) kept.push(word, ...value);
  }
  return kept;
}

/** The program to start. It has to be there already, because Swarm AI installs nothing. */
function programOf({ dir, tool }) {
  let pack;
  try { pack = createRequire(path.join(dir, 'package.json')).resolve(`${tool}/package.json`); } catch {
    const how = [['pnpm-lock.yaml', 'pnpm install'], ['yarn.lock', 'yarn install'], ['bun.lock', 'bun install'], ['bun.lockb', 'bun install']].find(([lock]) => fs.existsSync(path.join(dir, lock)))?.[1] ?? 'npm install';
    const text = `The packages of ${path.basename(dir)} are not installed, so it cannot start yet. Run "${how}" once in its folder, in a terminal, then ask me again.`;
    refuse(text, { forHuman: text, detail: `cd "${dir}"\n${how}` });
  }
  return TOOLS[tool].file(path.dirname(pack), JSON.parse(fs.readFileSync(pack, 'utf8')));
}

const listens = (port, host) => new Promise((done) => {
  const probe = net.createServer();
  probe.once('error', (error) => done(error.code === 'EADDRNOTAVAIL'));
  probe.listen(port, host, () => probe.close(() => done(true)));
});
const given = new Set();
async function freePort() {
  for (let port = FIRST_PORT; port < FIRST_PORT + 60; port++) {
    if (given.has(port)) continue;
    given.add(port); // before looking, so that two that start at once do not get the same one
    if (await listens(port, '127.0.0.1') && await listens(port, '::1')) return port;
    given.delete(port);
  }
  return refuse('No free port was found to start this project on.');
}

// Astro writes every line as JSON when it thinks that an agent is reading.
const unpacked = (line) => { try { return /^\{"message":/.test(line) ? `${line.includes('"level":"error"') ? '[ERROR] ' : ''}${JSON.parse(line).message}` : line; } catch { return line; } };
const plain = (text) => text.replace(/\u001b\[[\d;?]*[A-Za-z]/g, '').split(/\r?\n/).map(unpacked).join('\n').split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
/** The part of what a server said that tells what went wrong. */
function complaint(text) {
  const lines = plain(text);
  const start = lines.findIndex((l) => /^\W*(failed to compile|error\b)/i.test(l)); // the plainest sign, if there is one
  const first = start >= 0 ? start : lines.findIndex((l) => /error|fail|cannot|⨯/i.test(l));
  return (first < 0 ? lines.slice(-6) : lines.slice(first, first + 10)).join('\n').slice(0, 900) || 'It did not say why.';
}

const live = new Map(); // folder of a project -> its server

async function start(project) {
  const key = store.canonical(project.dir);
  if (live.has(key)) return live.get(key).ready;
  const own = ownWords(project);
  const program = programOf(project);
  const { label, args, env, says = ADDRESS } = TOOLS[project.tool];
  const server = { dir: key, tool: project.tool, label, name: path.basename(project.dir), port: null, said: '', heard: 0, stop: () => {} };
  live.set(key, server);
  const ours = []; // the ports we chose for it
  const forget = () => { if (live.get(key) === server) live.delete(key); ours.forEach((port) => given.delete(port)); };
  const launch = async () => {
    const port = await freePort();
    ours.push(port);
    server.said = '';
    const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|SWARM_|AI_AGENT$|NODE_ENV$|NODE_OPTIONS$|NODE_TEST_CONTEXT$|PORT$|HOST$)/i.test(k)));
    const child = spawn(process.execPath, ['--import', new URL('./guard.js', import.meta.url).href, program, ...args(String(port), own)], {
      cwd: project.dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: { ...clean, PORT: String(port), HOST: '127.0.0.1', BROWSER: 'none', NO_COLOR: '1', FORCE_COLOR: '0', NEXT_TELEMETRY_DISABLED: '1', SWARM_KEEPER: String(process.pid), ...env },
    });
    let over = false;
    const ended = new Promise((done) => { child.once('error', (error) => { server.said += error.message; over = true; done(); }); child.once('exit', () => setTimeout(() => { over = true; done(); }, 80)); }); // its last words come a moment later
    ended.then(() => { if (server.up) forget(); });
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (d) => { server.said = (server.said + d).slice(-20_000); server.heard += d.length; });
    server.stop = () => {
      if (over) return ended;
      if (child.connected) child.disconnect(); // the guard inside lets go of it
      setTimeout(() => {
        if (over) return;
        if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill());
        else child.kill('SIGKILL');
      }, 1500).unref();
      return ended;
    };
    let first = null; // when something first answered
    for (const until = Date.now() + PATIENCE; ;) {
      if (over) {
        // Next.js allows one server for a project. If the human has one running, that is the one to show.
        const theirs = /already running/i.test(server.said) && /https?:\/\/localhost:(\d+)/.exec(server.said)?.[1];
        if (theirs) { forget(); return { ...server, port: Number(theirs) }; } // looked up anew each time, since it is not ours
        refuse(`The project does not start:\n${complaint(server.said)}`, { fault: true, taken: /EADDRINUSE|in use|already running on port/i.test(server.said) });
      }
      // Another program may have taken the port in the meantime, and would answer just as well. So the tool has to say
      // itself that it listens. One that is set to say nothing has at least outlived a clash if it is still there.
      const said = says.exec(plain(server.said).join('\n'));
      const at = Number(said?.[1] ?? port);
      try {
        await fetch(`http://localhost:${at}/`, { redirect: 'manual', signal: AbortSignal.timeout(PATIENCE) }).then((r) => r.body?.cancel());
        if (!over && (said || Date.now() - (first ??= Date.now()) > 6000)) return Object.assign(server, { port: at, up: true });
      } catch { /* not there yet */ }
      if (Date.now() > until) { server.stop(); refuse(`The project did not answer within ${PATIENCE / 1000} seconds:\n${complaint(server.said)}`, { fault: true }); }
      await nap(150);
    }
  };
  server.ready = launch().catch((error) => { if (error.taken) return launch(); throw error; });
  server.ready.catch(forget);
  return server.ready;
}

/** Whether the page works, before anybody is told that it does. */
async function check(server, route) {
  const get = (address) => fetch(`http://localhost:${server.port}${address}`, { redirect: 'manual', headers: { accept: address === route ? 'text/html' : '*/*' }, signal: AbortSignal.timeout(PATIENCE) });
  const from = server.heard;
  const since = () => (server.heard > from ? server.said.slice(from - server.heard) : '');
  const broken = async (where) => { await nap(200); refuse(`The project runs, but ${where} is broken:\n${complaint(since() || server.said)}`, { fault: true }); };
  const address = route.split('#')[0];
  const page = await get(address);
  const html = await page.text();
  if (page.status === 404) refuse(`The project runs, but it has no page ${address}.`);
  if (page.status >= 500) await broken(address);
  // Astro has already said that all is well when a page fails while it is drawn. Only its log knows better.
  if (server.tool === 'astro') { await nap(250); if (plain(since()).some((l) => l.includes('[ERROR]'))) await broken(address); }
  if (server.tool === 'react-scripts' && plain(server.said).findLast((l) => /^(Failed to compile|Compiled)/.test(l))?.startsWith('Failed')) await broken(address);
  if (!['vite', 'astro'].includes(server.tool)) return;
  // Vite, which Astro uses too, sends every page, and only fails at the part that is broken. So the project's own parts are asked for too.
  const mine = (text, pattern) => [...text.matchAll(pattern)].map((m) => m[1]).filter((a) => !/^\/(@|node_modules\/|\/)/.test(a));
  const seen = new Set();
  let next = mine(html.replaceAll('&amp;', '&'), /<(?:script[^>]+\bsrc|astro-island[^>]+\bcomponent-url)\s*=\s*["'](\/[^"']+)["']/gi);
  while (next.length && seen.size < 400) {
    const now = [...new Set(next)].filter((a) => !seen.has(a)).slice(0, 25);
    now.forEach((a) => seen.add(a));
    const found = await Promise.all(now.map(async (a) => { const r = await get(a); const text = await r.text(); if (r.status >= 500) await broken(a.split('?')[0].slice(1)); return /javascript/.test(r.headers.get('content-type') ?? '') ? mine(text, /\b(?:from|import)\s*\(?\s*["'](\/[^"']+)["']/g) : []; }));
    next = [...next.filter((a) => !seen.has(a)), ...found.flat().filter((a) => !seen.has(a))];
  }
}

// ---------- for everybody else ----------

let keeping = false; // whether this is the program that looks after the servers

/** Starts a project if it is not running yet, and makes sure that the page works. */
export async function runProject(project) {
  if (!keeping) return askFor(project);
  const server = await start(project);
  await check(server, project.route);
  return { label: server.label, port: server.port, url: `http://localhost:${server.port}${project.route}` };
}

const wishes = () => path.join(store.home(), 'wishes');
const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(`${file}.tmp`, JSON.stringify(value)); fs.renameSync(`${file}.tmp`, file); };

/** "swarm look" is a short-lived program of its own, so it asks the one that stays to start the project. */
async function askFor({ dir, route }) {
  if (!store.swarms().some((s) => s.keeper && store.pidAlive(s.keeper) && isIn(s.folder, dir))) refuse('This project can only be started for a team, while the page of Swarm AI is open.');
  const wish = path.join(wishes(), randomUUID());
  write(`${wish}.ask`, { dir, route });
  for (const until = Date.now() + 2 * PATIENCE; Date.now() < until; await nap(150)) {
    if (!fs.existsSync(`${wish}.answer`)) continue;
    const { error, ...answer } = JSON.parse(fs.readFileSync(`${wish}.answer`, 'utf8'));
    fs.rmSync(`${wish}.answer`, { force: true });
    return error ? refuse(error) : answer;
  }
  fs.rmSync(`${wish}.ask`, { force: true });
  return refuse('The project did not start in time.');
}

async function answer(name) {
  const file = path.join(wishes(), name);
  let wish;
  try { wish = JSON.parse(fs.readFileSync(file, 'utf8')); fs.unlinkSync(file); } catch { return; } // somebody else took it
  let result;
  try {
    const project = projectAt(wish.dir);
    if (!project || !store.swarms().some((s) => isIn(s.folder, wish.dir))) refuse('This is not a project of a team.');
    result = await runProject({ ...project, route: String(wish.route) });
  } catch (error) {
    if (!(error instanceof store.Refusal)) console.error(error);
    result = { error: error instanceof store.Refusal ? error.message : 'The project could not be started.' };
  }
  write(file.replace(/\.ask$/, '.answer'), result);
}

/** Makes this program the one that looks after the servers, until close() is called. */
export function keepProjects() {
  keeping = true;
  const timer = setInterval(() => { let names = []; try { names = fs.readdirSync(wishes()); } catch { /* nobody has asked yet */ } for (const name of names) if (name.endsWith('.ask')) answer(name).catch((error) => console.error(error)); }, 250);
  return { close: () => { clearInterval(timer); keeping = false; return Promise.all([...live.values()].map((s) => s.stop())); } };
}

const home = ({ port }) => `http://localhost:${port}/`;
/** The projects of a team that are running now. */
export const running = (folder) => [...live.values()].filter((s) => s.up && isIn(folder, s.dir)).map((s) => ({ name: s.name, label: s.label, url: home(s) }));
/** Stops the one at this address, or all of a team's projects. */
export const stopProjects = (folder, url = null) => Promise.all([...live.values()].filter((s) => isIn(folder, s.dir) && (!url || home(s) === url)).map((s) => s.stop()));
