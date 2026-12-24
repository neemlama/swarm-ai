// What an agent wants done is written in its last words, as lines that begin with >>. A command for every message would
// cost one more step each, and at every step an AI is paid for reading everything again.
import * as store from './store.js';

const HIRE = /^hire\s+(.+?)(?:\s+(strong|quick))?(?:\s*\(([^)]*)\))?(?:\s+(strong|quick))?(?:\s+after\s+([^:]+?))?(?:\s+on\s+(\w+))?\s*:\s*(.*)$/i;
const NOTE = /^(decision|fact|note)\s+(?:([^:]{1,60}):\s+)?(.*)$/i;
const OPEN = /^open\s+["'`]?(.+?)["'`]?\s*$/i;
const SAY = /^([^:]+?)(?:\s+(handoff|critique|approval|question|answer))?(?:\s+(?:on\s+)?#?(\d+))?\s*(?::\s*(.*))?$/i;
const NOTE_MAX = 400;

/** The >> lines of an answer, each with the lines below it. What stands before the first one was only thinking aloud. */
export function parse(text) {
  return String(text ?? '').replace(/\r\n/g, '\n').split(/^\s*>>(?!>)[ \t]*/m).slice(1).map((block) => {
    const [head, ...rest] = block.split('\n');
    const line = head.replace(/^[*_`]+|[*_`]+$/g, '').trim();
    let more = rest.join('\n').replace(/^```\w*$|^```$/gm, '').trim();
    let m;
    if (/^think\b/i.test(line)) return { does: 'think', line };
    if ((m = HIRE.exec(line))) {
      // "(orders.js, src/api)" gives files. "(everything about signing in)" only says where to look, and nobody can own that.
      const inside = (m[3] ?? '').split(',').map((f) => f.replace(/["'`]/g, '').trim()).filter(Boolean);
      const files = inside.filter((f) => /^\S*[./\\]\S*$/.test(f) || /^[\w .-]+\.\w{1,5}$/.test(f));
      if (files.length < inside.length) more = [`Where: ${inside.join(', ')}`, more].filter(Boolean).join('\n');
      return { does: 'hire', line, name: m[1].replace(/["']/g, ''), level: (m[2] ?? m[4] ?? 'quick').toLowerCase(), files, after: names(m[5]), ai: m[6]?.toLowerCase(), text: m[7] || more.split('\n')[0], more };
    }
    if ((m = OPEN.exec(line)) && !/:\s/.test(line)) return { does: 'open', line, file: m[1] };
    if ((m = NOTE.exec(line))) return { does: 'note', line, kind: m[1].toLowerCase() === 'decision' ? 'decision' : 'fact', about: m[2] ?? m[3].split(/\s+/).slice(0, 3).join(' '), text: [m[3], more].filter(Boolean).join(' ') };
    if ((m = SAY.exec(line)) && (m[4] || more || m[2]?.toLowerCase() === 'approval')) return { does: 'say', line, to: names(m[1]), type: m[2]?.toLowerCase(), re: m[3] && Number(m[3]), text: m[4] || (more ? more.split('\n')[0] : 'Approved.'), more: m[4] ? more : more.split('\n').slice(1).join('\n') };
    return { does: 'nothing', line };
  });
}

const names = (list) => (list ? list.split(/,|&|\band\b/).map((n) => n.replace(/["'*]/g, '').trim()).filter(Boolean) : []);

/** A line short enough for the page. What does not fit is never lost: it opens with the message. */
function fit(text, more) {
  const line = text.replace(/\s+/g, ' ').trim();
  if (line.length <= store.MAX_LINE) return { text: line, detail: more };
  return { text: `${line.slice(0, store.MAX_LINE - 4).replace(/\s+\S*$/, '')}...`, detail: [line, more].filter(Boolean).join('\n') };
}

function inPieces(text) {
  const pieces = [];
  let left = text.replace(/\s+/g, ' ').trim();
  while (left.length > NOTE_MAX) { const piece = left.slice(0, NOTE_MAX).replace(/\s+\S*$/, '') || left.slice(0, NOTE_MAX); pieces.push(piece); left = left.slice(piece.length).trim(); }
  return [...pieces, left];
}

/** Carries out what an agent wrote. Returns what could not be done, in words the agent can act on. */
export async function perform(acts, { member, asked = null, found = [], show = Boolean(asked), open }) {
  const room = member.room;
  const isHead = member.name === store.HEAD;
  const human = store.humanName();
  const problems = [];
  const isHuman = (n) => ['human', 'user', 'the user', 'you', human.toLowerCase()].includes(n.toLowerCase());
  // A critique reaches whoever made what it is about, whatever name the reviewer gave them.
  const isHere = (n) => store.members().some((m) => room in m.rooms && m.name.toLowerCase() === n.toLowerCase());
  const authorOf = (text) => {
    const made = store.readRoom(room).filter((e) => e.code && e.from !== member.name && e.from !== store.HEAD && isHere(e.from));
    return (made.findLast((e) => e.code.some((f) => text.includes(f.name.split('/').at(-1)))) ?? made.at(-1))?.from;
  };
  for (const act of acts) {
    if (isHead || act.does !== 'say' || act.type !== 'critique' || act.to.some((n) => isHere(n) && n.toLowerCase() !== member.name.toLowerCase())) continue;
    const author = authorOf(`${act.text}\n${act.more ?? ''}`);
    if (author) act.to = [author];
  }
  // "Head handoff: Page critique: ..." is meant for Page.
  for (const act of acts) {
    const inner = act.does === 'say' && !isHead && act.type === 'handoff' && act.text?.match(/^(\S+) critique(?: #?\d+)?(?: \(to (\S+)\))?\s*:\s*([\s\S]+)$/);
    const meant = inner && [inner[2], inner[1]].find((n) => n && n.toLowerCase() !== member.name.toLowerCase() && store.members().some((m) => room in m.rooms && m.name.toLowerCase() === n.toLowerCase()));
    if (meant) Object.assign(act, { to: [meant], type: 'critique', text: inner[3] });
  }
  // A line that is addressed to nobody in the team is one more line of the message above it, whatever stands before it.
  const known = new Set([...store.members().filter((m) => room in m.rooms).map((m) => m.name.toLowerCase()), ...acts.filter((a) => a.does === 'hire').map((a) => a.name.toLowerCase()), 'everyone', 'all']);
  const orders = [];
  for (const act of acts) {
    const stray = act.does === 'nothing' || (act.does === 'say' && !act.to.some((n) => known.has(n.toLowerCase()) || isHuman(n)));
    const above = orders.findLast((a) => a.does === 'say');
    if (!stray) orders.push(act);
    else if (above) above.more = [above.more, act.line, act.does === 'say' && act.more].filter(Boolean).join('\n');
    else if (!isHead) orders.push({ does: 'say', line: act.line, to: [store.HEAD], text: act.line, more: act.more ?? '' });
    else orders.push(act);
  }
  // A dear agent in the first plan is the human's choice, and never more than one: the rest are hired quick, whatever Head thinks.
  const dear = orders.filter((a) => a.does === 'hire' && a.level === 'strong');
  const swarm = store.swarmOf(room);
  const isPlan = swarm && Object.keys(swarm.agents).length === 1;
  for (const act of dear.slice(isPlan && !swarm.best ? 0 : 1)) act.level = 'quick';
  for (const act of orders) {
    try {
      if (act.does === 'hire') store.hire({ from: member.key, name: act.name, task: fit(act.text).text, brief: act.text.length > store.MAX_LINE ? `${act.text}\n${act.more}` : act.more, level: act.level, files: act.files, after: act.after, ai: act.ai });
      else if (act.does === 'note') inPieces(act.text).forEach((text, i) => store.note({ room, from: member.key, about: i ? `${act.about} ${i + 1}` : act.about, text, kind: act.kind }));
      else if (act.does === 'open') {
        const now = show || Boolean(store.swarmOf(room)?.owed); // the human asked to see it when it was still broken
        const { name, url } = await open(room, act.file, now);
        if (now && swarm) store.updateSwarm(room, () => ({ owed: false }));
        store.say({ room, from: member.key, to: [human], ...(asked && { re: asked }), text: `${name} ${now ? 'is open in your browser' : 'can be opened here'}: ${url}` });
      } else if (act.does === 'say') {
        let to = act.to.map((n) => (isHuman(n) ? human : n)).filter((n) => n.toLowerCase() !== member.name.toLowerCase());
        if (!to.length && !isHead && act.type) to = [store.HEAD]; // signed with its own name instead of addressed
        if (!to.length) continue; // a note to oneself
        const answers = ['critique', 'approval'].includes(act.type);
        let type = answers || act.type === 'question' || act.type === 'handoff' ? act.type : !isHead && to.includes(store.HEAD) ? 'handoff' : undefined;
        // Two agents can go on correcting each other for ever, so after two rounds Head decides.
        const rounds = !isHead && type === 'critique' ? store.readRoom(room).filter((e) => e.type === 'critique' && e.from === member.name && e.to.includes(to[0])).length : 0;
        if (rounds >= 2) { type = 'handoff'; to = [store.HEAD]; }
        if (type === 'handoff' && !isHead && !rounds) { // whoever asked for the change sees whether it is right
          const talk = store.readRoom(room);
          const before = talk.findLast((e) => e.type === 'handoff' && e.from === member.name)?.id ?? 0;
          to = [...new Set([...to, ...talk.filter((e) => e.id > before && e.type === 'critique' && e.to.includes(member.name)).map((e) => e.from)])];
        }
        // Whoever hands over can plainly go on without an answer, and a plain word to another agent can wait until they wake.
        const calm = !isHead && ((type === 'question' && orders.some((a) => a !== act && a.does === 'say' && a.to.includes(store.HEAD) && a.type !== 'question')) || (!type && !to.includes(human)));
        // Which message is meant is clear without its number: the last one that agent handed over, or the user's question.
        const last = answers ? store.readRoom(room).findLast((e) => e.kind === 'say' && e.from.toLowerCase() === to[0]?.toLowerCase() && (e.type === 'handoff' || !act.re)) : null;
        const exists = act.re && store.readRoom(room).some((e) => e.id === act.re && e.kind === 'say');
        const { text, detail } = fit(act.text, [act.more, type === 'handoff' && found.length && `Found by a program, not put right: ${found.join('; ')}`].filter(Boolean).join('\n'));
        store.say({ room, from: member.key, to, text: rounds >= 2 ? fit(`Still open after two rounds: ${text}`, '').text : text, detail, type, calm, re: (exists ? act.re : last?.id) ?? (to.includes(human) && asked ? asked : undefined) });
      } else if (act.does === 'nothing') problems.push(`"${act.line.slice(0, 80)}" was not understood`);
    } catch (error) {
      if (!(error instanceof store.Refusal)) throw error;
      // Only the human may install something, so they are told once, and the agent need not think about it.
      if (error.forHuman) {
        if (asked || !store.readRoom(room).some((e) => e.text === error.forHuman)) store.say({ room, from: member.key, to: [human], ...(asked && { re: asked }), text: error.forHuman, detail: error.detail });
        continue;
      }
      if (error.fault && show && swarm) store.updateSwarm(room, () => ({ owed: true }));
      if (act.does === 'open' && !show && !error.fault) continue; // nobody is waiting for it, and nothing is broken
      problems.push(`"${act.line.slice(0, 80)}": ${error.message}`);
    }
  }
  return problems;
}
