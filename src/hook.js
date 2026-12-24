// Called by Claude Code at fixed moments (see hooks/hooks.json). It must stay quick and quiet:
// a session that never joined a room gets no output, and a fault here must never disturb the session.
import fs from 'node:fs';
import path from 'node:path';
import * as store from './store.js';
import { activity } from './ais.js';
import { claimLine, delivery, presence } from './words.js';

const context = (event, text) => ({ hookSpecificOutput: { hookEventName: event, additionalContext: text } });

function projectOf(cwd) {
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) return store.canonical(dir);
    if (dir === path.dirname(dir)) return store.canonical(cwd);
  }
}

const deliver = (event, member, options) => {
  if (!store.unread(member).length) return null;
  const entries = store.take(member.key, options);
  return entries.length ? context(event, delivery(entries, member)) : null;
};

const base = (file) => String(file ?? '').split(/[\\/]/).at(-1);

const HANDLERS = {
  // Say who else is here, but only when someone is.
  start(input, member) {
    if (member?.inSwarm) return null; // its instructions already say all this
    if (member) {
      store.touch(member);
      const held = store.claims().filter((c) => c.holder === member.key);
      const reminder = `You are "${member.name}" in the Swarm AI room "${member.room}".${held.length ? ` You hold: ${held.map((c) => c.text).join('; ')}. Release what you have finished.` : ''}`;
      const news = deliver('SessionStart', member);
      return context('SessionStart', news ? `${reminder}\n\n${news.hookSpecificOutput.additionalContext}` : reminder);
    }
    const project = projectOf(input.cwd);
    const near = store.members().filter((m) => !m.inSwarm && !store.isGone(m) && m.cwd && projectOf(m.cwd) === project);
    if (!near.length) return null;
    const held = store.claims().filter((c) => near.some((m) => m.name === c.by));
    return context('SessionStart', [
      'Other sessions are working in this project and talk in Swarm AI:',
      ...near.map((m) => `- ${m.name}, room "${m.room}": ${presence(m)}`),
      ...held.map((c) => `- ${claimLine(c)}`),
      `If your work may touch theirs, join them: swarm join ${near[0].room} --as "<short name for your job>"`,
    ].join('\n'));
  },

  prompt: (input, member) => member && deliver('UserPromptSubmit', store.touch(member, { busy: true, listener: null })),
  batch: (input, member) => member && deliver('PostToolBatch', store.touch(member, { busy: true, listener: null, doing: input.tool_calls?.length ? activity(input.tool_calls.at(-1).tool_name, input.tool_calls.at(-1).tool_input) : member.doing })),

  // Refuse an edit to something another live session has claimed.
  guard(input, member) {
    const file = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
    if (!file) return null;
    const claim = store.blocker({ file, cwd: input.cwd, name: member?.key });
    if (!claim) {
      if (member) {
        store.beforeEdit({ name: member.key, file, cwd: input.cwd });
        store.touch(member, { busy: true, doing: `editing ${base(file)}` });
      }
      return null;
    }
    const ask = member ? `swarm say "..." --to "${claim.by}" --room ${claim.room}` : `swarm join ${claim.room} --as "<your name>", then swarm say "..." --to "${claim.by}"`;
    return { hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `${claimLine(claim)}. Do not work around this. Ask them: ${ask}. Or do another part first.`,
    } };
  },

  // Unread messages get one more turn while the conversation is still warm.
  stop(input, member) {
    if (!member) return null;
    if (member.inSwarm) return null; // its last words count, and the page wakes it for whatever is new
    const news = deliver('Stop', member, { wake: true });
    if (!news) {
      store.shareWork(member, input.last_assistant_message);
      store.touch(member, { busy: false, doing: null });
    }
    return news;
  },

  end(input, member) { if (member) {
    if (member.inSwarm) return;
    store.shareWork(member);
    store.touch(member, { ended: true, busy: false, doing: null, listener: null });
  } },
};

/**
 * Waits beside an idle session until somebody calls it by name. Ends quietly when the session
 * moves on, when a newer listener takes over, or when Claude Code itself has gone.
 */
export async function listen(name, { until = Infinity } = {}) {
  const token = `${process.pid}-${Date.now()}`;
  const parent = Number(process.env.CLAUDE_PID) || null;
  const started = store.memberNamed(name);
  store.touch(started, { listener: { pid: process.pid, token } });
  let stamps = '';
  for (;;) {
    const member = store.memberNamed(name);
    if (!member || member.ended || member.listener?.token !== token) return [];
    if (Date.now() > until || (parent && !store.pidAlive(parent))) { store.touch(member, { listener: null }); return []; }
    const now = Object.keys(member.rooms).map(store.roomStamp).join();
    if (now !== stamps) {
      const calls = store.unread(member).some((e) => store.isWorthWaking(e, member));
      if (!calls) stamps = now;
      else if (store.mayWake(member)) {
        const entries = store.take(name, { wake: true });
        if (entries.length) { store.touch(store.memberNamed(name), { listener: null }); return entries; }
      }
    }
    await new Promise((done) => setTimeout(done, 1000));
  }
}

export async function runHook(event) {
  try {
    const input = JSON.parse(fs.readFileSync(0, 'utf8'));
    if (input.agent_id) return event === 'guard' ? print(HANDLERS.guard(input, store.memberOf(input.session_id))) : undefined;
    const member = store.memberOf(input.session_id);
    if (event === 'listen') {
      if (!member || member.inSwarm) return;
      const entries = await listen(member.key);
      if (!entries.length) return;
      process.stderr.write(delivery(entries, member));
      process.exitCode = 2; // tells Claude Code to wake the session and show it this text
      return;
    }
    print(HANDLERS[event]?.(input, member));
  } catch (error) {
    if (process.env.SWARM_DEBUG) process.stderr.write(`${error.stack}\n`);
  }
}

const print = (output) => { if (output) process.stdout.write(JSON.stringify(output)); };
