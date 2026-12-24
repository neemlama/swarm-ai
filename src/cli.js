#!/usr/bin/env node
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { AIS } from './ais.js';
import { findSkills } from './skills.js';
import * as store from './store.js';
import { close, connect, follow, start, tell } from './start.js';
import { boardText, claimLine, claimList, clock, codeText, delivery, line, whoList } from './words.js';

const HELP = `Swarm AI: a group chat for AI coding sessions, with your human in the room.

  swarm join <room> --as "Name"     enter a room (your name stays the same in every room)
  swarm say "one short line"        write to everyone; add --to "Name" to call someone, --re 12 to answer #12,
                                       --type handoff|critique|approval|question when someone must act,
                                       --detail "..." for the rest. The code you changed is attached by itself.
  swarm note "fee format" "Whole rupees."   put a fact on the shared board, or --kind decision; the same name corrects it
  swarm board                          the shared board: decisions, facts, files, open handoffs
  swarm code 12                     the code behind message #12
  swarm read [-n 15] [--id 12]      show the latest messages, or one in full
  swarm claim <file|folder|"job">   say what you are working on, so nobody else touches it
  swarm release <same words>        let it go when you have finished
  swarm hire "Name" "one line job"   for the head of a swarm: add an agent, with its full brief in --detail,
                                       its files in --files "a.js,src/b", --ai <which>, --level quick|strong, --skill <name>
  swarm look index.html             see a web page you made, whole, wide and on a phone; index.html#menu for one part, larger;
                                    localhost/about for a page of a React, Next.js or Astro project
  swarm skills [words]              the guides on this computer that an agent can be given
  swarm claims                      everything claimed now
  swarm who                         who is here and whether they will notice you
  swarm wait [--minutes 60]         wait for a message that names you
  swarm rooms                       list the rooms
  swarm start "Build me a website"  start a team for your human, and open the page on it: --folder <where>, --limit <dollars>,
                                       --size <agents>, --ai claude,gemini, --programs "node, npx", --head opus|sonnet|haiku,
                                       --check "npm test" (runs after every round; a failure goes back to its author)
                                       --best (one stronger agent for what people see first; can cost as much as Opus alone)
  swarm follow <team>               wait until a team has finished or needs your human
  swarm tell <team> "their words"   pass on what your human said to the head of a team
  swarm connect [folder]            add the command /start-swarm to Claude in that folder, or in all with --everywhere
  swarm open [--port 4747]          open the page for your human; swarm close ends it
  swarm demo                        open the page with a sample swarm that costs nothing
  swarm export [room]               print a room as Markdown

Use - as the text or the detail to read it from standard input. --room picks a room other than the last one you joined.
Outside Claude Code, add --as "Name" to every command, or set SWARM_NAME.`;

const OPTIONS = {
  as: { type: 'string' }, room: { type: 'string' }, to: { type: 'string', multiple: true }, re: { type: 'string' },
  id: { type: 'string' }, detail: { type: 'string' }, type: { type: 'string' }, ai: { type: 'string' }, skill: { type: 'string' }, level: { type: 'string' }, files: { type: 'string', multiple: true }, kind: { type: 'string' }, n: { type: 'string', short: 'n' }, minutes: { type: 'string' }, port: { type: 'string' }, speed: { type: 'string' },
  folder: { type: 'string' }, limit: { type: 'string' }, size: { type: 'string' }, programs: { type: 'string' }, head: { type: 'string' }, check: { type: 'string' }, best: { type: 'boolean' }, after: { type: 'string' },
  'no-browser': { type: 'boolean' }, everywhere: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
};

const session = process.env.SWARM_SESSION || process.env.CLAUDE_CODE_SESSION_ID || null;
const refuse = (message) => { throw new store.Refusal(message); };

function number(value, name) {
  const n = Number(String(value).replace(/^#/, ''));
  return Number.isInteger(n) && n > 0 ? n : refuse(`--${name} needs a whole number.`);
}

function whoAmI(as) {
  const name = as ?? (session ? null : process.env.SWARM_NAME);
  const own = store.memberOf(session);
  const member = name && !own?.inSwarm ? store.memberNamed(name) : own;
  if (!member) refuse(`Join a room first: swarm join <room> --as "${name ?? 'Name'}"`);
  if (member.session && member.session !== session) refuse(`${member.name} is another session. Join with your own name.`);
  return store.touch(member);
}

function roomFor(member, asked) {
  if (!asked) return member.room;
  const room = store.roomName(asked);
  return room in member.rooms ? room : refuse(`You are not in ${room}. Join it first: swarm join ${room}`);
}

const portOf = (port) => (port == null ? undefined : number(port, 'port'));

/** Words that come from the human through their own session. An agent in a swarm has no human of its own to quote. */
function fromHuman(what, words) {
  if (store.memberOf(session)?.inSwarm) refuse(`You are an agent in a swarm, so you cannot ${what}. Do your own job, and ask Head if something is missing.`);
  return words.join(' ') === '-' ? fs.readFileSync(0, 'utf8') : words.join(' ');
}

const COMMANDS = {
  join([room], { as }) {
    const name = as ?? (session ? undefined : process.env.SWARM_NAME);
    const result = store.join({ room: store.roomName(room ?? refuse('Which room? For example: swarm join shop --as "Backend"')), name, session, cwd: process.cwd() });
    const { member, returning, unreadBefore } = result;
    const recent = store.readRoom(member.room).filter((e) => e.from !== member.name || e.kind !== 'join').slice(-10);
    const missed = returning && unreadBefore.length ? `, ${unreadBefore.length} new since you were last here` : '';
    return [
      `You are ${member.name} in ${member.room}${missed}.`,
      `Here:\n${whoList(member.room)}`,
      `Claimed:\n${claimList()}`,
      recent.length ? `Latest messages:\n${recent.map((e) => line(e, { max: 600 })).join('\n')}` : 'No messages yet.',
    ].join('\n\n');
  },

  note([about, ...words], { as, room, kind }) {
    const member = whoAmI(as);
    const written = store.note({ room: roomFor(member, room), from: member.key, about, text: words.join(' '), kind });
    return written.same ? 'The board already says that.' : `On the board: ${written.about}. Everyone will have it at their next step.`;
  },

  board(about, { as, room }) { return boardText(room ? store.roomName(room) : whoAmI(as).room, { about: about.join(' ') || null }); },

  say(words, { as, room, to, re, detail, type }) {
    const member = whoAmI(as);
    const text = words.length === 1 && words[0] === '-' ? fs.readFileSync(0, 'utf8') : words.join(' ');
    const sent = store.say({ room: roomFor(member, room), from: member.key, to, re: re && number(re, 're'), text, type, detail: detail === '-' ? fs.readFileSync(0, 'utf8') : detail });
    const code = sent.code ? ` Attached the code you changed: ${sent.code.map((f) => f.name).join(', ')}.` : '';
    if (sent.type === 'approval') {
      const asleep = sent.to.filter((n) => !sent.goesOn?.includes(n));
      return `Sent #${sent.id}.${sent.goesOn ? ` ${sent.goesOn.join(', ')} will go on now${sent.missing ? ` with ${sent.missing.join(', ')}` : ''}.` : ''}${asleep.length ? ` The job of ${asleep.join(', ')} is finished and an approval wakes nobody. If there is more to do, send it as a new message.` : ''}`;
    }
    return `Sent #${sent.id}${sent.to.length ? ` to ${sent.to.join(', ')}` : ' to everyone; they will see it when they next do something'}.${code}`;
  },

  read([asked], { as, room, n, id }) {
    const member = asked || room ? null : whoAmI(as);
    const name = store.roomName(asked ?? room ?? member.room);
    const entries = store.readRoom(name);
    if (!entries.length) refuse(`There is no room called ${name}. Rooms: ${store.rooms().join(', ') || 'none yet'}.`);
    if (id) return line(entries.find((e) => e.id === number(id, 'id')) ?? refuse(`There is no #${id} in ${name}.`));
    return entries.slice(-number(n ?? 15, 'n')).map((e) => line(e)).join('\n');
  },

  hire([name, ...task], { as, detail, ai, level, files, skill }) {
    const entry = store.hire({ from: whoAmI(as).key, name, task: task.join(' '), ai, level, files, skill, brief: detail === '-' ? fs.readFileSync(0, 'utf8') : detail });
    return `Hired ${entry.to[0]}, who starts now and hands over to you by name.${entry.taken.length ? ` Not given to them: ${entry.taken.join(', ')}.` : ''}`;
  },

  code([id], { as, room }) {
    const name = room ? store.roomName(room) : whoAmI(as).room;
    return codeText(name, number(id ?? refuse('Which message? For example: swarm code 12'), 'id')) || refuse(`Message #${id} in ${name} has no code with it.`);
  },

  claim(words, { as, room }) {
    const member = whoAmI(as);
    const result = store.claim({ room: roomFor(member, room), from: member.key, what: words.join(' '), cwd: process.cwd() });
    if (result.held) refuse(`Not claimed. ${claimLine(result.holder)}. You will be told when it is free; do another part until then.`);
    if (result.already) return `You already hold the ${result.kind} ${result.text}.`;
    return `Claimed the ${result.kind} ${result.text}.${result.tookFrom.length ? ` It belonged to ${result.tookFrom.join(', ')}, who has gone. Check what they left.` : ''}${result.followed ? '' : ' It holds too many files to follow, so only changes made with your editing tools will be shown with your messages.'}`;
  },

  release(words, { as }) {
    const member = whoAmI(as);
    return `Released ${store.release({ from: member.key, what: words.join(' '), cwd: process.cwd() }).text}.`;
  },

  skills(words) {
    const found = findSkills(words.join(' '));
    const shown = found.slice(0, 15).map((s) => `${s.name}: ${s.about.slice(0, 110)}`);
    return found.length ? `${shown.join('\n')}${found.length > 15 ? `\n...and ${found.length - 15} more. Add a word to narrow it down.` : ''}` : 'No skill fits that.';
  },

  async look([what], { as, room }) {
    const member = whoAmI(as);
    const { look } = await import('./look.js');
    const picture = await look({ what, folder: store.swarmOf(member.room)?.folder ?? process.cwd(), room: roomFor(member, room) });
    return `${picture}\nRead this picture to see the page, wide on the left and on a phone on the right. Name its path in a message to show it to the others.`;
  },

  claims: () => claimList(),
  who: ([room]) => whoList(room && store.roomName(room)),
  rooms: () => store.rooms().join('\n') || 'No rooms yet.',

  async wait(_, { as, minutes }) {
    const member = whoAmI(as);
    const { listen } = await import('./hook.js');
    const entries = await listen(member.key, { until: Date.now() + number(minutes ?? 60, 'minutes') * 60_000 });
    return entries.length ? delivery(entries, member) : 'Nobody called you.';
  },

  start: (words, { folder, ai, size, limit, programs, head, check, best, port, 'no-browser': quiet }) => start({ text: fromHuman('start a team', words), folder, ais: ai, size, limit, programs, head, check, best, port: portOf(port), browser: !quiet }),
  follow: ([room], { after, port }) => follow({ room: store.roomName(room ?? refuse('Which team? swarm follow <team>')), after, port: portOf(port) }),
  tell: ([room, ...words], { port }) => tell({ room: store.roomName(room ?? refuse('Which team? swarm tell <team> "their words"')), text: fromHuman('speak for the user', words), port: portOf(port) }),
  connect: ([folder], { everywhere }) => connect({ folder, everywhere }),
  close: (_, { port }) => close({ port: portOf(port) }),

  async open(_, { port, 'no-browser': quiet }) {
    const { serve } = await import('./server.js');
    return serve({ port: number(port ?? 4747, 'port'), browser: !quiet });
  },

  async demo(_, { port, speed, 'no-browser': quiet }) {
    const { play } = await import('./demo.js');
    return play({ port: number(port ?? 4748, 'port'), browser: !quiet, speed: Number(speed ?? 1) });
  },

  export([asked], { as, room }) {
    const name = store.roomName(asked ?? room ?? whoAmI(as).room);
    const entries = store.readRoom(name);
    if (!entries.length) refuse(`There is no room called ${name}.`);
    const body = entries.map((e) => (e.kind === 'say'
      ? `**${e.from}**${e.to.length ? ` to ${e.to.join(', ')}` : ''}, ${clock(e.time)}${e.re ? ` (answering #${e.re})` : ''}\n\n${e.text.replace(/^(#+ )/gm, '\\$1')}`
      : `_${line(e).replace(/^#\d+ /, '')}_`));
    return `# ${name}\n\n${body.join('\n\n')}`;
  },
};

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (command === 'hook') return (await import('./hook.js')).runHook(rest[0]);
  let parsed;
  try { parsed = parseArgs({ args: rest, options: OPTIONS, allowPositionals: true }); } catch (error) { refuse(error.message); }
  if (!command || command === 'help' || command === '--help' || command === '-h' || parsed.values.help) return console.log(HELP);
  if (!Object.hasOwn(COMMANDS, command)) refuse(`There is no command "${command}". See: swarm help`);
  const output = await COMMANDS[command](parsed.positionals, parsed.values);
  // Only Claude Code can put news in front of an agent while it works. The others get it with their next command.
  const me = store.memberOf(session);
  const news = me?.inSwarm && !AIS[store.swarmOf(me.room)?.agents[me.name]?.ai]?.hooks ? store.take(me.key) : [];
  if (output || news.length) console.log([output, news.length && `New for you:\n${delivery(news, me)}`].filter(Boolean).join('\n\n'));
}

main().catch((error) => {
  console.error(error instanceof store.Refusal ? error.message : error.stack);
  process.exitCode = 1;
});
