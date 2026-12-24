// Everything Swarm AI remembers is plain files under home():
//   rooms/<room>.jsonl    one entry per line, only ever added to
//   members/<name>.json   who is here, and how far each has read
//   claims.json           what is being worked on right now
//   drafts/<name>.json    how that session's files looked before it changed them
//   changes/<room>-<id>.json   the code behind one message
//   boards/<room>.json    the shared memory: facts and decisions everyone in the room can use
//   swarms/<room>.json    a head AI, the agents it hired, and what they may spend
//   config.json           the human's name, and which models to use if not the usual ones
// Every change happens inside withLock(), so sessions cannot overwrite each other.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { count, diff } from './diff.js';
import { skills } from './skills.js';

export const STALE_MS = 2 * 60 * 60 * 1000;
export const MAX_LINE = 200;
const MAX_NOTE = 400;
export const MAX_TEXT = 8000;
const HOUR = 60 * 60 * 1000;
const EVERYONE = new Set(['all', 'everyone', 'human', 'you', 'user']);

/** Something the caller asked for that cannot be done. The message is written for them. */
export class Refusal extends Error {}
const refuse = (message) => { throw new Refusal(message); };

export const home = () => process.env.SWARM_HOME || path.join(os.homedir(), '.swarm-ai');
/** Tells one home from another without giving its path away. */
export const homeMark = () => createHash('sha256').update(canonical(home())).digest('hex').slice(0, 16);
const at = (...parts) => path.join(home(), ...parts);
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// ---------- files ----------

// Windows refuses to touch a file for the instant another process has it open, so try again briefly.
function patiently(action) {
  for (let tries = 0; ; tries++) {
    try { return action(); } catch (error) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || tries > 40) throw error;
      nap(10);
    }
  }
}

function readJson(file, fallback) {
  try { return JSON.parse(patiently(() => fs.readFileSync(file, 'utf8'))); } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const draft = `${file}.${randomUUID()}.tmp`;
  fs.writeFileSync(draft, JSON.stringify(value, null, 2));
  patiently(() => fs.renameSync(draft, file));
}

export function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

export function withLock(action) {
  fs.mkdirSync(home(), { recursive: true });
  const lock = at('.lock');
  const mine = `${process.pid} ${randomUUID()}`;
  const deadline = Date.now() + 10_000;
  for (;;) {
    try { fs.writeFileSync(lock, mine, { flag: 'wx' }); break; } catch (error) {
      if (!['EEXIST', 'EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
    }
    dropDeadLock(lock);
    if (Date.now() > deadline) refuse('Swarm AI is busy and nothing was changed. Try again.');
    nap(5 + Math.random() * 20);
  }
  try { return action(); } finally { patiently(() => fs.rmSync(lock, { force: true })); }
}

// A program that was killed mid-write leaves its lock behind. Move it aside only if its owner is gone.
function dropDeadLock(lock) {
  try {
    const seen = fs.readFileSync(lock, 'utf8');
    const age = Date.now() - fs.statSync(lock).mtimeMs;
    const owner = Number(seen.split(' ')[0]);
    if (owner ? pidAlive(owner) && age < 60_000 : age < 2000) return;
    const aside = `${lock}.${randomUUID()}`;
    fs.renameSync(lock, aside);
    // Someone else may have replaced the dead lock in between: if so, give theirs back.
    if (fs.readFileSync(aside, 'utf8') !== seen) fs.linkSync(aside, lock);
    fs.rmSync(aside, { force: true });
  } catch { /* the lock moved on by itself */ }
}

// ---------- names ----------

const slug = (text) => String(text ?? '').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60);

// Windows cannot hold a file called con.jsonl, so reserved names get a suffix.
const fileSafe = (name) => (/^(con|prn|aux|nul|com\d|lpt\d)$/.test(name) ? `${name}-room` : name);

export function roomName(text) {
  return fileSafe(slug(text)) || refuse('A room needs a name with letters or numbers, for example "shop".');
}

const tidy = (name) => String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);

export const settings = () => readJson(at('config.json'), {});
export const humanName = () => settings().human || 'Human';

export function setHumanName(name) {
  const clean = tidy(name);
  if (!slug(clean)) refuse('Please type a name.');
  return withLock(() => {
    if (members().some((m) => slug(m.name) === slug(clean))) refuse(`A session is already called ${clean}.`);
    writeJson(at('config.json'), { ...readJson(at('config.json'), {}), human: clean });
    return clean;
  });
}

// ---------- rooms ----------

const roomFile = (room) => at('rooms', `${room}.jsonl`);

export function rooms() {
  try {
    return fs.readdirSync(at('rooms')).filter((f) => f.endsWith('.jsonl')).map((f) => f.slice(0, -6)).sort();
  } catch { return []; }
}

export function readRoom(room) {
  let raw;
  try { raw = patiently(() => fs.readFileSync(roomFile(room), 'utf8')); } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  // A half-written line can only come from a crash. Skip it rather than lose the room.
  return raw.split('\n').flatMap((line) => { try { return line ? [JSON.parse(line)] : []; } catch { return []; } });
}

export const roomStamp = (room) => { try { const s = fs.statSync(roomFile(room)); return `${s.mtimeMs}:${s.size}`; } catch { return ''; } };

const lastId = (room) => readRoom(room).at(-1)?.id ?? 0;

function append(room, entry) {
  fs.mkdirSync(at('rooms'), { recursive: true });
  const file = roomFile(room);
  const full = { id: lastId(room) + 1, time: new Date().toISOString(), to: [], ...entry };
  const raw = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  patiently(() => fs.appendFileSync(file, `${raw && !raw.endsWith('\n') ? '\n' : ''}${JSON.stringify(full)}\n`));
  return full;
}

// ---------- members ----------

// A session keeps one name everywhere, so its key is that name. Agents in a swarm belong to one room
// ("backend@shop"), because every swarm may have its own Backend.
const keyOf = (who) => { const [name, room] = String(who ?? '').split('@'); return room ? `${slug(name)}@${room}` : slug(name); };
const memberFile = (key) => at('members', `${fileSafe(key)}.json`);
const save = (member) => { writeJson(memberFile(member.key), member); return member; };
export const memberNamed = (who) => (keyOf(who) ? readJson(memberFile(keyOf(who)), null) : null);
const nameOf = (who) => memberNamed(who)?.name ?? who;

export function members() {
  try {
    return fs.readdirSync(at('members')).filter((f) => f.endsWith('.json')).map((f) => readJson(at('members', f), null)).filter(Boolean);
  } catch { return []; }
}

export const memberOf = (session) => (session ? members().find((m) => m.session === session) ?? null : null);

export const isListening = (member) => !member.ended && (pidAlive(member.listener?.pid) || pidAlive(member.keeper));

/** True when nobody is likely to be behind this name any more. */
export const isGone = (member) => !member || member.ended || (!isListening(member) && Date.now() - member.seen > STALE_MS);

export function join({ room, name, session, cwd }) {
  return withLock(() => {
    const known = memberOf(session);
    const wanted = tidy(name) || known?.name || refuse('Choose a name, for example: swarm join shop --as "Backend"');
    if (!slug(wanted)) refuse('A name needs letters or numbers.');
    if (known && slug(known.name) !== slug(wanted)) refuse(`This session is already called ${known.name}. Join without --as.`);
    if (EVERYONE.has(slug(wanted)) || slug(wanted) === slug(humanName())) refuse(`"${wanted}" is reserved. Choose another name.`);
    const seat = memberNamed(wanted);
    if (seat && seat.session !== (session ?? null) && !isGone(seat)) refuse(`${seat.name} is another session and still here. Choose another name.`);
    if (everyoneIn(room).some((m) => m.key !== slug(wanted) && slug(m.name) === slug(wanted))) refuse(`Somebody in ${room} is already called ${wanted}. Choose another name.`);
    const member = { rooms: {}, wakes: [], look: freeLook(room), ...seat, key: slug(wanted), name: seat?.name ?? wanted, session: session ?? null, cwd, seen: Date.now(), ended: false, listener: null };
    const returning = room in member.rooms;
    const unreadBefore = returning ? unread(member) : [];
    if (!returning) append(room, { from: member.name, kind: 'join', text: '' });
    member.rooms[room] = lastId(room);
    member.room = room;
    save(member);
    return { member, returning, unreadBefore };
  });
}

const freeLook = (room) => { const taken = new Set(everyoneIn(room).map((m) => m.look)); let look = 0; while (taken.has(look)) look++; return look; };

/** Notes a sign of life, and anything else that changed, on the member behind a session. */
export function touch(member, changes = {}) {
  const quiet = Object.keys(changes).every((key) => member[key] === changes[key]);
  if (quiet && !member.ended && Date.now() - member.seen < 30_000) return member;
  return withLock(() => {
    const now = memberNamed(member.key);
    return now ? save({ ...now, seen: Date.now(), ended: false, ...changes }) : member;
  });
}

// ---------- messages ----------

const SECRETS = [/\bsk-[\w-]{20,}/, /\bgh[pousr]_\w{30,}/, /\bgithub_pat_\w{30,}/, /\bAKIA[0-9A-Z]{16}\b/, /\bxox[abprs]-[\w-]{10,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/];

const hasSecret = (text) => SECRETS.some((pattern) => pattern.test(text));

const everyoneIn = (room) => members().filter((m) => room in m.rooms);

function addressees(room, names) {
  const present = [...everyoneIn(room).map((m) => m.name), humanName()];
  return [...new Set(names.map((name) => (['human', 'user'].includes(slug(name)) ? humanName() : present.find((p) => slug(p) === slug(name)))
    ?? refuse(`Nobody called ${name} is in ${room}. Here now: ${present.join(', ')}.`)))];
}

const clean = (text) => String(text ?? '').replace(/\r\n/g, '\n').trim();

/**
 * Adds a message. A session's message is one short line for people to read; the rest goes in `detail`,
 * and the code it changed since its last message is attached by itself.
 */
/**
 * What a message asks of its reader. Facts do not belong here: they go on the board, where nobody has to answer them.
 *   handoff   my part is ready for you      critique  this needs changing (answers a message)
 *   approval  this is good (answers one)    question  I cannot go on without your answer
 */
export const TYPES = ['handoff', 'critique', 'approval', 'question'];

export function say({ room, from: sender, to = [], re, text, detail, type, human = false, calm = false }) {
  const from = human ? sender : nameOf(sender);
  const body = human ? clean(text) : clean(text).replace(/\s+/g, ' ');
  const more = clean(detail);
  if (!body) refuse('The message is empty.');
  if (!human && body.length > MAX_LINE) refuse(`Keep the message to one short line of at most ${MAX_LINE} characters (this is ${body.length}). Put the rest in --detail "...", which opens when the message is clicked.`);
  if (body.length + more.length > MAX_TEXT) refuse(`That is more than ${MAX_TEXT} characters. Put it in a file and send its path.`);
  if (hasSecret(body) || hasSecret(more)) refuse('That looks like it contains a password or key, so it was not sent.');
  if (type && !TYPES.includes(type)) refuse(`The type is one of: ${TYPES.join(', ')}.`);
  if (['critique', 'approval'].includes(type) && re == null) refuse(`A ${type} answers a message, so add --re with its number.`);
  return withLock(() => {
    let people = addressees(room, to);
    let original = null;
    if (re != null) {
      original = readRoom(room).find((e) => e.id === re && e.kind === 'say') ?? refuse(`There is no message #${re} in ${room}.`);
      if (type === 'approval' && original.from === from) refuse('Nobody approves their own work. Ask someone else to look at it.');
      if (!people.length && original.from !== from) people = [original.from];
    }
    if (type && !people.length) refuse(`Say who the ${type} is for, with --to "Name".`);
    const code = human ? [] : gather(sender);
    const files = filesNamed(room, `${body}\n${more}`, memberNamed(sender)?.cwd ?? swarmOf(room)?.folder).filter((f) => !code.some((c) => c.key === f.key));
    // An approval of the last part ends a job. While files the agent was given are still missing, it is only the go-ahead
    // for the rest: the agent keeps its files and is called to go on, once for the same files.
    const author = type === 'approval' && memberNamed(`${original.from}@${room}`);
    const missing = author?.inSwarm ? claims().filter((c) => c.holder === author.key && c.kind === 'file' && !c.reminded && !fs.existsSync(c.key.slice(5))) : [];
    const goesOn = type === 'approval' ? people.filter((p) => p !== from && p !== humanName() && (p !== original.from || missing.length)) : [];
    const sent = attach(room, code, { from, kind: 'say', text: body, ...(more && { detail: more }), ...(files.length && { files }), ...(type && { type }), to: people.filter((p) => p !== from), ...(re != null && { re }), ...(goesOn.length && { goesOn }), ...(missing.length && { missing: missing.map((c) => c.text) }), ...(human && { human: true }), ...(calm && { calm: true }), ...(!human && people.includes(humanName()) && { forHuman: true }) });
    // In a swarm, files belong to an agent until its work is approved, so nobody has to spend a step on letting go.
    if (missing.length) saveClaims(claims().map((c) => (missing.some((m) => m.key === c.key) ? { ...c, reminded: true } : c)));
    else if (author?.inSwarm) letGo(author.key);
    return sent;
  });
}

/** What the human says. In a swarm they talk to the head unless they call someone else, and a paused swarm goes on. */
export function speak({ room, text, to, re }) {
  const swarm = swarmOf(room);
  if (swarm && swarm.spent >= swarm.limit) refuse(`The limit of $${swarm.limit.toFixed(2)} is used up. Raise it on the page first.`);
  const people = Array.isArray(to) && to.length ? to : swarm && re == null ? [HEAD] : [];
  const sent = say({ room, text, to: people, re: re ?? undefined, from: humanName(), human: true });
  if (swarm && !swarm.running) updateSwarm(room, () => ({ running: true, note: null, turns: 0 }));
  return sent;
}

/** Messages reach those they are addressed to, and board notes reach everyone. The rest only reaches a session it names. */
const isFor = (entry, member) => entry.from !== member.name
  && (entry.to.includes(member.name) || (['say', 'note'].includes(entry.kind) && !entry.to.length));

export const unread = (member) => Object.entries(member.rooms).flatMap(([room, cursor]) =>
  readRoom(room).filter((e) => e.id > cursor && isFor(e, member)).map((e) => ({ room, ...e })));

/** Waking an idle session costs its user tokens, so only the human, or a call by name that needs an answer, does it. */
// What the human writes on the board is for everybody, so it wakes everybody too.
export const isWorthWaking = (entry, member) => entry.human || (entry.to.includes(member.name) && (entry.type !== 'approval' || Boolean(entry.goesOn?.includes(member.name))) && !entry.ok && !entry.calm);

const wakeLimit = () => Number(process.env.SWARM_WAKES_PER_HOUR ?? 12);
const recentWakes = (member) => (member.wakes ?? []).filter((t) => Date.now() - t < HOUR);
export const mayWake = (member) => recentWakes(member).length < wakeLimit();

/**
 * Hands over unread messages exactly once, oldest first, and moves the reader's place forward.
 * Whatever does not fit in `limit` characters stays unread for next time.
 */
export function take(who, { wake = false, limit = 7000 } = {}) {
  return withLock(() => {
    const member = memberNamed(who);
    if (!member || (wake && !mayWake(member))) return [];
    const taken = [];
    let size = 0;
    for (const room of Object.keys(member.rooms)) {
      const waiting = unread({ ...member, rooms: { [room]: member.rooms[room] } });
      const fits = waiting.filter((e, i) => (size += Math.min(e.text.length + (e.detail?.length ?? 0), 1500) + 80) <= limit || (!taken.length && i === 0));
      if (fits.length === waiting.length) member.rooms[room] = lastId(room);
      else if (fits.length) member.rooms[room] = fits.at(-1).id;
      taken.push(...fits);
      if (fits.length < waiting.length) break;
    }
    if (taken.length) {
      if (wake) member.wakes = [...recentWakes(member), Date.now()];
      save({ ...member, seen: Date.now() });
    }
    return taken;
  });
}

// ---------- claims ----------

const foldsCase = process.platform === 'win32' || process.platform === 'darwin';

const bashPath = (file) => (process.platform === 'win32' ? file.replace(/^\/([a-z])(?=\/|$)/i, '$1:/') : file);

/** One spelling per file, whatever slashes, case, links or Git Bash style the caller used. */
export function canonical(file, cwd = process.cwd()) {
  let existing = path.resolve(cwd, bashPath(file));
  const rest = [];
  for (;;) {
    try { existing = fs.realpathSync.native(existing); break; } catch {
      const parent = path.dirname(existing);
      if (parent === existing) break;
      rest.unshift(path.basename(existing));
      existing = parent;
    }
  }
  const full = path.join(existing, ...rest).replaceAll('\\', '/').replace(/(.)\/$/, '$1');
  return foldsCase ? full.toLowerCase() : full;
}

function claimKey(what, cwd) {
  const text = String(what ?? '').trim();
  if (!text) refuse('Say what you are claiming: a file, a folder or a job.');
  const looksLikeFile = !/\s/.test(text) && (/[\\/]/.test(text) || /\.\w{1,8}$/.test(text));
  const isFile = looksLikeFile || fs.existsSync(path.resolve(cwd, text));
  return isFile ? { key: `file:${canonical(text, cwd)}`, kind: 'file', text } : { key: `job:${slug(text)}`, kind: 'job', text };
}

const inside = (a, b) => a === b || a.startsWith(b.endsWith('/') ? b : `${b}/`);
const overlaps = (a, b) => a === b || (a.startsWith('file:') && b.startsWith('file:') && (inside(a, b) || inside(b, a)));

export const claims = () => Object.entries(readJson(at('claims.json'), {})).map(([key, c]) => ({ key, ...c, gone: isGone(memberNamed(c.holder)) }));
const saveClaims = (list) => writeJson(at('claims.json'), Object.fromEntries(list.map(({ key, gone, ...c }) => [key, c])));

export function claim({ room, from: sender, what, cwd, quiet = false }) {
  const from = nameOf(sender);
  const me = keyOf(sender);
  const wanted = claimKey(what, cwd);
  return withLock(() => {
    const all = claims();
    const clash = all.filter((c) => overlaps(c.key, wanted.key));
    const holder = clash.find((c) => c.holder !== me && !c.gone);
    if (holder) {
      // Whoever is refused is called as soon as it is free, so nobody has to keep asking.
      saveClaims(all.map((c) => (c === holder ? { ...c, waiting: [...new Set([...(c.waiting ?? []), me])] } : c)));
      return { held: true, holder, ...wanted };
    }
    if (clash.some((c) => c.holder === me && c.key === wanted.key)) return { already: true, ...wanted };
    const left = clash.filter((c) => c.holder !== me);
    saveClaims([...all.filter((c) => !left.includes(c)), { ...wanted, by: from, holder: me, room, since: new Date().toISOString() }]);
    const previous = [...new Set(left.map((c) => c.by))];
    if (!quiet) append(room, { from, kind: 'claim', text: wanted.text, to: previous, ...(previous.length && { tookFrom: previous }) });
    const followed = wanted.kind === 'job' || follow(me, path.resolve(cwd, bashPath(wanted.text)));
    return { ...wanted, tookFrom: previous, followed };
  });
}

function letGo(holder) {
  const mine = claims().filter((c) => c.holder === holder);
  saveClaims(claims().filter((c) => c.holder !== holder));
  for (const c of mine) { forget(holder, c.key); callNext(c); }
}

/** Tells everyone who was waiting for a claim that it is free. */
function callNext(freed, except = null) {
  const next = new Map();
  for (const key of freed.waiting ?? []) {
    const member = memberNamed(key);
    if (member && !isGone(member) && member.room !== except) next.set(member.room, [...(next.get(member.room) ?? []), member.name]);
  }
  for (const [room, to] of next) append(room, { from: freed.by, kind: 'release', text: freed.text, to });
}

export function release({ from: sender, what, key, cwd, human = false }) {
  const from = human ? sender : nameOf(sender);
  const wanted = key ?? claimKey(what, cwd).key;
  return withLock(() => {
    const all = claims();
    const found = all.find((c) => c.key === wanted) ?? refuse(`Nobody has claimed ${what ?? 'that'}.`);
    if (!human && found.holder !== keyOf(sender)) refuse(`${found.by} holds that claim, so only they can release it.`);
    const code = human ? [] : gather(sender);
    saveClaims(all.filter((c) => c !== found));
    if (!human) forget(sender, found.key);
    const here = (found.waiting ?? []).map(memberNamed).filter((m) => m && !isGone(m) && m.room === found.room).map((m) => m.name);
    attach(found.room, code, { from, kind: 'release', text: found.text, to: [...(human ? [found.by] : []), ...here], ...(human && { human: true, held: found.by }) });
    callNext(found, found.room);
    return found;
  });
}

/** The live claim that should stop this session from editing a file, if there is one. */
export function blocker({ file, cwd, name }) {
  const list = claims().filter((c) => c.holder !== keyOf(name) && c.key.startsWith('file:') && !c.gone);
  if (!list.length) return null;
  const target = `file:${canonical(file, cwd)}`;
  return list.find((c) => inside(target, c.key)) ?? null;
}

// ---------- the code behind a message ----------
// Before a session changes a file, its old text is kept as a draft. When the session next writes to a room, whatever
// differs is attached to that message. Claimed files are followed too, which catches changes made through the shell.

const draftsOf = (who) => at('drafts', `${fileSafe(keyOf(who))}.json`);
const changesOf = (room, id) => at('changes', `${room}-${id}.json`);
const HEAVY = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', '.astro', '.cache', '.nyc_output', '.pytest_cache', '__pycache__', '.venv', 'venv', 'coverage', 'target', 'vendor']);
const PRIVATE = /(^|[\\/])(\.env(\..*)?|\.npmrc|\.netrc|id_(rsa|dsa|ecdsa|ed25519)|credentials(\..*)?|secrets?(\..*)?|.*\.(pem|key|pfx|p12|keystore))$/i;
// Fonts and programs that belong to the system are tools, not work, even when a message names them.
const SYSTEM = /^([a-z]:\/(windows|program files( \(x86\))?|programdata)\/|\/(usr|etc|bin|opt|system|library|applications)\/)/i;
const MAX_FILE = 400_000;
const MAX_FOLDER = 3_000_000;
const MAX_FILES = 400;

/** The state of a file now: its text, or why the text is not kept. */
function look(file) {
  let stat;
  try { stat = fs.statSync(file); } catch { return { missing: true }; }
  const stamp = `${stat.mtimeMs}:${stat.size}`;
  if (PRIVATE.test(file)) return { hidden: 'private', stamp };
  if (stat.size > MAX_FILE) return { hidden: 'big', stamp };
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return { missing: true }; }
  if (text.includes('\0')) return { hidden: 'binary', stamp };
  if (hasSecret(text)) return { hidden: 'private', stamp };
  return { text };
}

/** Every file worth following in a folder, or null when there are too many to follow. */
function filesIn(folder) {
  const found = [];
  let size = 0;
  const queue = [folder];
  while (queue.length) {
    const dir = queue.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (!HEAVY.has(entry.name)) queue.push(full); continue; }
      if (!entry.isFile()) continue;
      size += Math.min(fs.statSync(full, { throwIfNoEntry: false })?.size ?? 0, MAX_FILE);
      if (found.push(full) > MAX_FILES || size > MAX_FOLDER) return null;
    }
  }
  return found;
}

/** A path as people read it: from the project folder, or its last parts when it lies elsewhere. */
function shortPath(file, base) {
  const near = path.relative(base, file);
  return (near.startsWith('..') || path.isAbsolute(near) ? file.split(/[\\/]/).slice(-3).join('/') : near).replaceAll('\\', '/');
}

const KINDS = { image: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'avif'], video: ['mp4', 'webm', 'mov', 'm4v'], audio: ['wav', 'mp3', 'm4a', 'ogg', 'flac'] };
export const mediaOf = (file) => Object.keys(KINDS).find((kind) => KINDS[kind].includes(String(file).split('.').at(-1).toLowerCase())) ?? null;

/**
 * The files a message speaks of, as long as they exist. This is how a picture, a voice recording or a finished video,
 * which no editing tool ever touched, still becomes part of the shared work.
 */
function filesNamed(room, text, base = process.cwd()) {
  const words = text.match(/[^\s"'`<>|*?]+/g)?.filter((w) => !w.includes('://')).map((w) => w.replace(/^[([]+|[)\].,;:!]+$/g, '')) ?? [];
  const known = filesOf(room);
  // A bare name is looked for in the project, in folders named in the same message, and beside files the room already knows.
  const places = [...new Set([base, ...words.filter((w) => /^([a-z]:)?[\\/]/i.test(w)).map((w) => path.resolve(base, bashPath(w))).map((p) => (isFolder(p) ? p : path.dirname(p))), ...known.filter((f) => path.isAbsolute(f.key)).map((f) => path.dirname(f.key))])];
  const found = new Map();
  for (const word of words) {
    if (!/\.[a-z0-9]{1,5}$/i.test(word) || found.size >= 12) continue;
    const file = places.map((place) => path.resolve(place, bashPath(word))).find((p) => fs.statSync(p, { throwIfNoEntry: false })?.isFile());
    const key = file ? canonical(file) : known.find((f) => f.name.split('/').at(-1).toLowerCase() === word.toLowerCase())?.key;
    if (!key || PRIVATE.test(key) || SYSTEM.test(key)) continue;
    found.set(key, { name: file ? shortPath(file, base) : known.find((f) => f.key === key).name, key });
  }
  return [...found.values()];
}

/** What a file holds right now, for showing it: its text, or why it is not shown. */
export const textOf = look;

const isFolder = (file) => fs.statSync(file, { throwIfNoEntry: false })?.isDirectory() ?? false;

function follow(name, target) {
  const files = isFolder(target) ? filesIn(target) : [target];
  if (!files) return false;
  const drafts = readJson(draftsOf(name), {});
  for (const file of files) drafts[canonical(file)] ??= { file, before: look(file) };
  if (isFolder(target)) drafts[canonical(target)] = { folder: target };
  writeJson(draftsOf(name), drafts);
  return true;
}

/** Keeps how a file looks just before a session's editing tool changes it. */
export function beforeEdit({ name, file, cwd }) {
  return withLock(() => follow(name, path.resolve(cwd, bashPath(file))));
}

function forget(name, key) {
  const drafts = readJson(draftsOf(name), {});
  const kept = Object.entries(drafts).filter(([file]) => !inside(`file:${file}`, key));
  writeJson(draftsOf(name), Object.fromEntries(kept));
}

const differs = (a, b) => (a.hidden || b.hidden ? a.hidden !== b.hidden || a.stamp !== b.stamp
  : Boolean(a.missing) !== Boolean(b.missing) || (a.text ?? '').replace(/\r\n/g, '\n') !== (b.text ?? '').replace(/\r\n/g, '\n'));

/** What a session changed since it last wrote. Claimed files go on being followed from here. */
function gather(name) {
  const drafts = readJson(draftsOf(name), {});
  if (!Object.keys(drafts).length) return [];
  const mine = claims().filter((c) => c.holder === keyOf(name)).map((c) => c.key);
  for (const { folder } of Object.values(drafts)) {
    if (folder) for (const file of filesIn(folder) ?? []) drafts[canonical(file)] ??= { file, before: { missing: true } };
  }
  const base = memberNamed(name)?.cwd ?? process.cwd();
  const changed = [];
  const next = {};
  for (const [key, draft] of Object.entries(drafts)) {
    const held = mine.some((claimed) => inside(`file:${key}`, claimed));
    if (draft.folder) { if (held) next[key] = draft; continue; }
    const now = look(draft.file);
    if (differs(draft.before, now)) {
      const hidden = draft.before.hidden ?? now.hidden;
      changed.push({
        name: shortPath(draft.file, base),
        key,
        status: draft.before.missing ? 'new' : now.missing ? 'deleted' : 'changed',
        ...(hidden ? { hidden } : { ...count(diff(draft.before.text, now.text)), before: draft.before.text ?? '', after: now.text ?? '' }),
      });
    }
    if (held) next[key] = { ...draft, before: now };
  }
  writeJson(draftsOf(name), next);
  return changed.sort((a, b) => a.name.localeCompare(b.name));
}

function attach(room, code, entry) {
  if (!code.length) return append(room, entry);
  const added = append(room, { ...entry, code: code.map(({ before, after, ...summary }) => summary) });
  writeJson(changesOf(room, added.id), code);
  return added;
}

/** When a session finishes without telling the room, its changed code is still shown to the human. */
export function shareWork(member, summary) {
  if (!Object.keys(readJson(draftsOf(member.key), {})).length) return null;
  return withLock(() => {
    const code = gather(member.key);
    if (!code.length) return null;
    const names = code.map((c) => c.name.split('/').at(-1));
    const line = headline(summary) ?? `Changed ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}.`;
    return attach(member.room, code, { from: member.name, kind: 'work', text: line });
  });
}

/** The files an agent has changed since its last message. Only looks, and records nothing. */
export const inHand = (name) => Object.values(readJson(draftsOf(name), {})).filter((d) => d.file && differs(d.before, look(d.file))).map((d) => d.file);

/** The first real sentence of a longer answer, or null when there is none worth showing. */
export function headline(text) {
  const plain = clean(text).replace(/```[\s\S]*?```/g, ' ').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^[#>\s*-]+/gm, '').replace(/[*_]{2,}/g, '').replace(/\s+/g, ' ').trim();
  if (hasSecret(plain)) return null;
  const sentence = (plain.match(/[^.!?]+(?:[.!?](?!\s|$)[^.!?]*)*[.!?]?/g) ?? []).map((s) => s.trim()).find((s) => s.length >= 20);
  if (!sentence) return null;
  return sentence.length <= 160 ? sentence : `${sentence.slice(0, 157).replace(/\s+\S*$/, '')}...`;
}

/** The full code behind one message, line by line. */
export function codeOf(room, id) {
  return readJson(changesOf(room, id), []).map(({ before, after, ...file }) => (file.hidden ? file : { ...file, rows: diff(before, after) }));
}

// ---------- the board ----------
// The room's shared memory. A note has a short name, so writing the same name again corrects it for everyone
// instead of leaving two versions around. Files are not written by hand: they come from claims and attached code.

export const NOTES = ['fact', 'decision'];
export const boardOf = (room) => readJson(at('boards', `${room}.json`), []);

const MAX_FREE = 2000;

/** What the human writes freely: no name, no form, any language, and kept exactly as they wrote it. */
function freeNote({ room, from, text, id, remove }) {
  const body = clean(text);
  if (!remove && !body) refuse('Write something first.');
  if (body.length > MAX_FREE) refuse(`That is ${body.length} characters. Keep it under ${MAX_FREE}, or put it in a file and write its path here.`);
  if (hasSecret(body)) refuse('That looks like it contains a password or key, so it was not written down.');
  return withLock(() => {
    const board = boardOf(room);
    const before = id == null ? null : board.find((n) => n.id === id && n.human) ?? refuse('That note is no longer on the board.');
    if (before && !remove && before.text === body) return { ...before, same: true };
    // The first words stand for the note in the graph. Two notes that begin alike still need names of their own.
    const words = body.replace(/\s+/g, ' ');
    const short = words.length > 32 ? `${words.slice(0, 32).replace(/\s+\S*$/, '')}...` : words;
    const others = new Set(board.filter((n) => n !== before).map((n) => n.about.toLowerCase()));
    let about = remove ? before.about : short;
    for (let n = 2; others.has(about.toLowerCase()); n++) about = `${short} (${n})`;
    const entry = append(room, { from, kind: 'note', about, text: remove ? before.text : body, note: 'words', free: true, human: true, ...(before && { was: before.text, old: before.about }), ...(remove && { removed: true }) });
    const written = { id: entry.id, about, text: body, kind: 'words', by: from, time: entry.time, human: true };
    writeJson(at('boards', `${room}.json`), [...board.filter((n) => n !== before), ...(remove ? [] : [written])]);
    return written;
  });
}

export function note({ room, from: sender, about, text, kind = 'fact', human = false, id, remove = false }) {
  if (human && (about == null || id != null)) return freeNote({ room, from: sender, text, id, remove });
  const from = human ? sender : nameOf(sender);
  const name = clean(about).replace(/\s+/g, ' ').slice(0, 60);
  const body = clean(text).replace(/\s+/g, ' ');
  if (!slug(name) || !body) refuse('Give a short name and the note: swarm note "fee format" "Fees are whole rupees."');
  if (body.length > MAX_NOTE) refuse(`Keep a note to ${MAX_NOTE} characters. For more, put it in a file and note its path.`);
  if (!NOTES.includes(kind)) refuse(`A note is one of: ${NOTES.join(', ')}.`);
  if (hasSecret(body)) refuse('That looks like it contains a password or key, so it was not written down.');
  return withLock(() => {
    const board = boardOf(room);
    const before = board.find((n) => slug(n.about) === slug(name));
    if (before?.text === body && before.kind === kind) return { ...before, same: true };
    if (before?.human && !human) refuse(`${before.by} (human) wrote "${before.about}", so only they can change it. Ask them.`);
    const entry = append(room, { from, kind: 'note', about: before?.about ?? name, text: body, note: kind, ...(before && { was: before.text }), ...(human && { human: true }) });
    const written = { id: entry.id, about: entry.about, text: body, kind, by: from, time: entry.time, ...(human && { human: true }) };
    writeJson(at('boards', `${room}.json`), [...board.filter((n) => n !== before), written]);
    return written;
  });
}

/** Every file a room has worked on or spoken of: who changed or first brought it, and in which message. */
export function filesOf(room) {
  const files = new Map();
  for (const entry of readRoom(room)) {
    for (const f of entry.code ?? []) files.set(f.key ?? f.name, { name: f.name, key: f.key ?? f.name, by: entry.from, id: entry.id, status: f.status, media: mediaOf(f.name) });
    for (const f of entry.files ?? []) if (!files.has(f.key) || (files.get(f.key).status === 'shared' && files.get(f.key).by === entry.from)) files.set(f.key, { name: f.name, key: f.key, by: entry.from, id: entry.id, status: 'shared', media: mediaOf(f.name) });
  }
  return [...files.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Where each handoff stands: waiting, sent back, or approved. A newer handoff from the same person replaces an answered one. */
export function reviews(entries) {
  const open = new Map();
  for (const e of entries) {
    if (e.type === 'handoff') {
      for (const [id, r] of open) if (r.from === e.from && r.state !== 'approved' && String(r.to) === String(e.to)) open.delete(id);
      open.set(e.id, { id: e.id, from: e.from, to: e.to, text: e.text, state: 'waiting' });
    }
    if (e.re && open.has(e.re)) {
      if (e.type === 'approval') open.get(e.re).state = 'approved';
      if (e.type === 'critique') open.get(e.re).state = 'changes';
    }
  }
  return [...open.values()];
}

// ---------- swarms ----------
// A swarm is a room with a head: one AI that talks to the human, splits the work, and hires agents for it.
// Only the record lives here. src/swarm.js starts and stops the programs behind it.

export const HEAD = 'Head';
const swarmFile = (room) => at('swarms', `${room}.json`);
export const swarmOf = (room) => readJson(swarmFile(room), null);

export function swarms() {
  try { return fs.readdirSync(at('swarms')).filter((f) => f.endsWith('.json')).map((f) => swarmOf(f.slice(0, -5))).filter(Boolean); } catch { return []; }
}

/** Changes a swarm's record safely. `change` gets the current record and returns what is different. */
export const updateSwarm = (room, change) => withLock(() => {
  const now = swarmOf(room);
  if (!now) return null;
  const next = { ...now, ...change(now) };
  writeJson(swarmFile(room), next);
  return next;
});

const newAgent = { started: false, thread: null, cost: 0, tokens: { in: 0, cached: 0, out: 0 }, turns: 0 };

function seatAgent(swarm, name, cursor) {
  const member = { name, key: `${slug(name)}@${swarm.room}`, session: randomUUID(), cwd: swarm.folder, seen: Date.now(), ended: false, listener: null, keeper: swarm.keeper ?? null,
    rooms: { [swarm.room]: cursor }, room: swarm.room, wakes: [], look: freeLook(swarm.room), inSwarm: true };
  return save(member);
}

const between = (value, low, high, fallback) => (Number.isFinite(Number(value)) && value !== '' && value != null ? Math.min(high, Math.max(low, Number(value))) : fallback);

export const LEVELS = ['quick', 'strong'];

/** The programs agents may run besides the tests, as the human typed them: "ffmpeg, node, python". */
export function programsIn(text) {
  const list = [...new Set((Array.isArray(text) ? text : String(text ?? '').split(/[,\n]/)).map((p) => String(p).trim()).filter(Boolean))];
  if (list.length > 12) refuse('Allow at most 12 programs.');
  for (const p of list) if (!/^[\w.-]+( [\w.-]+){0,2}$/.test(p)) refuse(`"${p}" is not the name of a program. For example: ffmpeg, node, python`);
  return list;
}

export function createSwarm({ folder, text, ais, lead, head: wishFor, size, limit, programs, check, best = false }) {
  const wish = clean(text);
  if (!wish) refuse('Tell the head what you need.');
  const team = [...new Set((Array.isArray(ais) ? ais : []).filter((a) => typeof a === 'string'))];
  if (!team.length) refuse('Choose at least one AI for the agents.');
  const allowed = programsIn(programs);
  if (wishFor && !/^[\w.:/-]{2,60}$/.test(wishFor)) refuse('Name the model for Head, for example: opus, sonnet or haiku');
  const command = clean(check);
  if (command.length > 200 || command.includes('\n')) refuse('The check is one short command, for example: npm test');
  const target = path.resolve(clean(folder) || '.');
  if (!clean(folder) || !isFolder(target)) refuse('That folder does not exist. Give the full path of the project.');
  const real = canonical(target);
  if (real === canonical(os.homedir()) || path.dirname(real) === real || inside(canonical(home()), real)) refuse('Choose one project folder, not your whole home folder or drive.');
  return withLock(() => {
    const first = roomName(path.basename(target));
    let room = first;
    for (let n = 2; rooms().includes(room) || swarmOf(room); n++) room = `${first}-${n}`;
    const swarm = { room, folder: target, ais: team, programs: allowed, size: Math.round(between(size, 1, 8, 3)), limit: between(limit, 0.1, 100, 2), spent: 0, turns: 0, running: true, note: null, agents: { [HEAD]: { ...newAgent, task: wish, ai: lead || team[0], level: 'head', ...(wishFor && { wish: wishFor }) } }, ...(command && { check: command }), ...(best && { best: true }), created: new Date().toISOString() };
    const head = seatAgent(swarm, HEAD, 0);
    writeJson(swarmFile(room), swarm);
    const asked = append(room, { from: humanName(), kind: 'say', text: wish, to: [HEAD], human: true });
    save({ ...head, rooms: { [room]: asked.id } });
    return swarm;
  });
}

/** Adds an agent with one job. Only the head may do this, and only as many times as the human allowed. */
export function hire({ from, name, task, brief: words, ai, level = 'quick', files = [], skill, after = [] }) {
  const line = clean(task).replace(/\s+/g, ' ');
  const guide = skill && (skills().find((s) => s.name === slug(skill)) ?? refuse(`There is no skill called ${skill}. Look for one: swarm skills "video"`));
  const brief = [clean(words), guide && `First read this guide and work as it says: ${guide.file}`].filter(Boolean).join('\n');
  const wanted = tidy(name);
  if (!slug(wanted) || !line) refuse('Say who and what: swarm hire "Backend" "one short line" --detail "the full brief"');
  if (line.length > MAX_LINE) refuse(`Keep the job to one line of at most ${MAX_LINE} characters. Put the rest in --detail.`);
  if (hasSecret(line) || hasSecret(clean(brief))) refuse('That looks like it contains a password or key, so nobody was hired.');
  if (!LEVELS.includes(level)) refuse(`The level is one of: ${LEVELS.join(', ')}.`);
  const entry = withLock(() => {
    const head = memberNamed(from);
    const swarm = head && swarmOf(head.room);
    if (!swarm || head.key !== `${slug(HEAD)}@${swarm.room}`) refuse('Only the head of a swarm can hire.');
    if (Object.keys(swarm.agents).length - 1 >= swarm.size) refuse(`The human allowed ${swarm.size} agents and they are all hired. Give the job to one of them`);
    if (EVERYONE.has(slug(wanted)) || slug(wanted) === slug(humanName()) || everyoneIn(swarm.room).some((m) => slug(m.name) === slug(wanted))) refuse(`The name ${wanted} is taken. Choose another.`);
    const waitsFor = after.map((n) => Object.keys(swarm.agents).find((a) => slug(a) === slug(n)) ?? refuse(`${wanted} cannot wait for ${n}, whom nobody has hired. Hire ${n} first.`));
    if (ai && !swarm.ais.includes(ai)) refuse(`The human allowed these AIs: ${swarm.ais.join(', ')}.`);
    if (guide && (ai || swarm.ais[0]) !== 'claude') refuse('Only Claude agents can read skills. Add --ai claude, or leave --skill out.');
    const hired = append(swarm.room, { from: HEAD, kind: 'say', text: line, ...(clean(brief) && { detail: clean(brief).slice(0, MAX_TEXT) }), to: [wanted], type: 'task', hired: true });
    seatAgent(swarm, wanted, hired.id);
    writeJson(swarmFile(swarm.room), { ...swarm, agents: { ...swarm.agents, [wanted]: { ...newAgent, task: line, brief: clean(brief), ai: ai || swarm.ais[0], level, ...(waitsFor.length && { after: waitsFor }), waiting: true } } });
    return { ...hired, room: swarm.room, folder: swarm.folder };
  });
  // Who owns which file is settled before anybody starts, so the agents need not spend a step on it.
  const taken = [];
  for (const file of files.flatMap((f) => f.split(',')).map((f) => f.trim()).filter(Boolean)) {
    const result = claim({ room: entry.room, from: `${wanted}@${entry.room}`, what: file, cwd: entry.folder, quiet: true });
    if (result.held) taken.push(`${file} (${result.holder.by} has it)`);
  }
  updateSwarm(entry.room, (s) => ({ agents: { ...s.agents, [wanted]: { ...s.agents[wanted], waiting: false } } }));
  return { ...entry, taken };
}

/** What a program found when it ran the user's tests. Only a failure wakes whoever it is for. */
export const checked = (room, { ok, text, detail, to }) => withLock(() => append(room, { from: 'Check', kind: 'check', ok, text: clean(text).slice(0, MAX_LINE), ...(detail && { detail: clean(detail).slice(0, 4000) }), to }));

/** Records something that went wrong with an agent. The head is told, unless it is the head itself. */
export const fault = (member, text) => withLock(() => append(member.room, { from: member.name, kind: 'fault', text: clean(text).slice(0, 300), to: member.name === HEAD ? [] : [HEAD] }));
