// Lets a Claude session start a swarm and hear from it, so that a request typed there becomes a team on the page.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AIS, available, modelName } from './ais.js';
import * as store from './store.js';
import { clock } from './words.js';

const CLI = fileURLToPath(new URL('./cli.js', import.meta.url)).replaceAll('\\', '/');
const SELF = `node "${CLI}"`;
export const PORT = 4747;
const refuse = (message) => { throw new store.Refusal(message); };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const address = (port, room) => `http://localhost:${port}/${room ? `#${encodeURIComponent(room)}` : ''}`;
const ping = (port, more = '') => fetch(`http://127.0.0.1:${port}/ping${more}`, { signal: AbortSignal.timeout(2000) }).then((r) => (r.ok || !more ? r.text() : null)).catch(() => null);

/** Makes sure the page is running. It gets a life of its own, because it must outlast the command that started it. */
async function ensureOpen(port) {
  const there = await ping(port);
  if (there === 'swarm-ai') {
    const mark = await ping(port, '/home'); // a page that keeps its files elsewhere cannot see a team of ours
    if (mark != null && mark !== store.homeMark()) refuse(`The page on port ${port} belongs to another Swarm AI. Add another port, such as --port ${port + 1}`);
    return;
  }
  if (there != null) refuse(`Port ${port} is used by another program. Add another one, such as --port ${port + 1}`);
  fs.mkdirSync(store.home(), { recursive: true });
  const log = path.join(store.home(), 'page.log');
  const out = fs.openSync(log, 'w');
  spawn(process.execPath, [CLI, 'open', '--no-browser', '--port', String(port)], { cwd: store.home(), detached: true, windowsHide: true, stdio: ['ignore', out, out] }).unref();
  fs.closeSync(out);
  for (let i = 0; i < 100; i++) { await pause(100); if (await ping(port) === 'swarm-ai') return; }
  refuse(`The page did not open. What it said: ${fs.readFileSync(log, 'utf8').trim().slice(-300) || 'nothing'}`);
}

const at = (port) => (port === PORT ? '' : ` --port ${port}`);
const next = (room, mark, port) => `${SELF} follow ${room} --after ${mark}${at(port)}`;

export async function start({ text, folder, ais, size, limit, programs, head, check, best, port = PORT, browser = true }) {
  const ready = available().filter((a) => a.ready).map((a) => a.id);
  const team = ais ? ais.split(',').map((a) => a.trim().toLowerCase()).filter(Boolean) : ready.slice(0, 1);
  for (const id of team) if (!ready.includes(id)) refuse(AIS[id] ? `${AIS[id].label} is not installed on this computer (${AIS[id].install}).` : `There is no AI called "${id}". Choose from: ${ready.join(', ')}`);
  if (!team.length) refuse('No AI was found on this computer. Install Claude Code first: npm install -g @anthropic-ai/claude-code');
  if (!text?.trim() || /^the user's words$/i.test(text.trim())) refuse('Say what you need: swarm start "Build me a website"');
  const target = path.resolve(folder ?? '.');
  const earlier = folder && store.swarms().find((s) => store.canonical(s.folder) === store.canonical(target));
  if (earlier) refuse(`The team "${earlier.room}" already made what is in ${target}. To change that: ${SELF} tell ${earlier.room} "their words"${at(port)}\nFor something new, start again with another --folder name.`);
  await ensureOpen(port);
  fs.mkdirSync(target, { recursive: true });
  const swarm = store.createSwarm({ text, folder: target, ais: team, size: size ?? 4, limit, programs, head, check, best });
  for (let i = 0; !store.swarmOf(swarm.room).keeper; i++) {
    if (i === 50) {
      store.updateSwarm(swarm.room, () => ({ running: false, note: 'No page took this on. Write to Head to go on.' }));
      refuse(`The page on port ${port} did not take the team on. Close it with ${SELF} close${at(port)}, then: ${SELF} tell ${swarm.room} "go on"${at(port)}`);
    }
    await pause(100);
  }
  const url = address(port, swarm.room);
  if (browser) (await import('./server.js')).openBrowser(url);
  return `The team "${swarm.room}" is at work. ${browser ? 'The page has been opened' : 'The page is'}: ${url}
Folder: ${swarm.folder}
Head runs on ${modelName(swarm.agents[store.HEAD])}. It may hire up to ${swarm.size} agents, usually on ${team.map((id) => modelName({ ai: id, level: 'quick' })).join(' or ')}. It stops at $${swarm.limit.toFixed(2)}.

Tell your user the address, and that they can watch there and write to the team in any language. Do not do the work yourself.
Now run this with a timeout of 600000 ms, not in the background. It waits, and tells you when the team has finished or needs your user:
${next(swarm.room, 0, port)}`;
}

/** Where a swarm stands: `settled` when nothing more happens without the human. */
function standing(room) {
  const swarm = store.swarmOf(room) ?? refuse(`There is no swarm called ${room}.`);
  const team = Object.keys(swarm.agents).map((name) => store.memberNamed(`${name}@${room}`)).filter(Boolean);
  const closed = swarm.running && swarm.keeper && !store.pidAlive(swarm.keeper);
  const paused = !swarm.running || closed;
  const busy = !paused && (Object.values(swarm.agents).some((a) => !a.started)
    || team.some((m) => m.busy || store.unread(m).some((e) => store.isWorthWaking(e, m)))
    || store.claims().some((c) => c.waiting?.some((key) => team.some((m) => m.key === key))));
  const told = store.readRoom(room).filter((e) => e.from === store.HEAD && e.kind === 'say' && e.to.includes(store.humanName()));
  const heard = store.readRoom(room).filter((e) => e.human && !e.removed && (e.kind === 'say' || e.free)); // typed on the page, so this session has not seen it
  return { swarm, settled: !busy, told, heard, note: closed ? 'The page was closed, so the team has paused.' : paused ? swarm.note ?? 'Paused.' : null, mark: `${told.at(-1)?.id ?? 0}${paused ? 'p' : ''}` };
}

/** Who ran on which model, for example "Head: Claude Sonnet 5.5. Words, Page: Claude Haiku 5.5." */
function models(swarm) {
  const by = new Map();
  for (const [name, a] of Object.entries(swarm.agents)) by.set(modelName(a), [...(by.get(modelName(a)) ?? []), name]);
  return `Models: ${[...by].map(([model, names]) => `${names.join(', ')} on ${model}`).join('; ')}.`;
}

/** Waits until the team has finished or needs the human, and says so once. */
export async function follow({ room, after = '0', port = PORT }) {
  const parent = Number(process.env.CLAUDE_PID) || null;
  const until = Date.now() + 9 * 60_000; // Claude lets a command run for ten minutes
  for (let calm = 0; ;) {
    const now = standing(room);
    if (Date.now() > until) return `The team is still at work ($${now.swarm.spent.toFixed(2)} so far). Run the same command again: ${next(room, after, port)}`;
    calm = now.settled && now.mark !== after ? calm + 1 : 0;
    if (calm === 4) { // between two turns there is a short silence too
      const since = Math.max(1, Number.parseInt(after, 10)); // message 1 is the request itself
      const fresh = [...now.told.filter((e) => e.id > since).slice(-3), ...now.heard.filter((e) => e.id > since)].sort((a, b) => a.id - b.id);
      const files = store.filesOf(room).filter((f) => f.status !== 'deleted').map((f) => f.name).slice(0, 12);
      return [
        fresh.map((e) => `${e.human ? 'Your user to the team' : 'Head'}, ${clock(e.time)}: ${e.text}${e.detail ? `\n${e.detail.slice(0, 1500)}` : ''}`).join('\n') || 'Head has said nothing new.',
        now.note, files.length && `Files in ${now.swarm.folder}: ${files.join(', ')}`, `$${now.swarm.spent.toFixed(2)} of $${now.swarm.limit.toFixed(2)} used. Page: ${address(port, room)}`, models(now.swarm),
        `Tell your user this in a line or two, and offer to open what was made. If they want something changed or answer a question, pass on their own words: ${SELF} tell ${room} "their words"${at(port)}`,
      ].filter(Boolean).join('\n\n');
    }
    if (parent && !store.pidAlive(parent)) return '';
    await pause(1000);
  }
}

/** Passes on what the human said in their Claude session, as if they had typed it on the page. */
export async function tell({ room, text, port = PORT }) {
  await ensureOpen(port);
  const { mark } = standing(room);
  store.speak({ room, text });
  return `Head has it. Now run this again, with a timeout of 600000 ms:\n${next(room, mark, port)}`;
}

export async function close({ port = PORT }) {
  if (await ping(port) !== 'swarm-ai') return 'Swarm AI is not open.';
  const token = (await fetch(address(port)).then((r) => r.text())).match(/swarm-token" content="([^"]+)/)[1];
  await fetch(`http://127.0.0.1:${port}/close`, { method: 'POST', headers: { 'x-swarm-token': token }, body: '{}' });
  for (let i = 0; i < 50 && await ping(port) != null; i++) await pause(100);
  return 'Swarm AI is closed. A team that was at work has paused.';
}

/** Adds the /start-swarm command to one folder, or to all of the user's folders. Claude uses it only when the user types it. */
export function connect({ folder, everywhere = false }) {
  const target = everywhere ? os.homedir() : path.resolve(folder ?? '.');
  const file = path.join(target, '.claude', 'commands', 'start-swarm.md');
  const words = fs.readFileSync(new URL('../commands/start-swarm.md', import.meta.url), 'utf8');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, words.replaceAll('${CLAUDE_PLUGIN_ROOT}/src/cli.js', CLI));
  return `Connected: ${everywhere ? 'every folder' : target}
Open ${everywhere ? 'any folder' : 'this folder'} in Claude (a new session) and type: /start-swarm build me a website
A team starts, and its page opens in your browser. Without /start-swarm, Claude works as it always does.
To disconnect, delete ${file}`;
}
