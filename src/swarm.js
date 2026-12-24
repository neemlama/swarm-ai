// Runs the agents behind a swarm. Each turn is one short-lived program (see src/ais.js), started when the agent has
// something to do and resumed when somebody calls it. An agent with nothing to do uses nothing.
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { parse, perform } from './act.js';
import { AIS, commands, runTurn } from './ais.js';
import { faults, runCheck } from './check.js';
import { isSeen } from './look.js';
import * as store from './store.js';
import { boardText, delivery, overview } from './words.js';

const TURNS = 60; // a swarm that has gone this long without its human stops to ask
const FULL = 80_000; // tokens an agent has in its head before it starts afresh: beyond 100,000 Haiku costs five times as much
const CHECK = 'Check'; // the name under which a program reports, not an agent

// Every agent reads its instructions again at each step, so every word here is paid for many times. The ones for agents
// are the same for all of them, names included in the job instead, so that they can share one cached copy.
const system = () => (process.platform === 'win32' ? 'Windows' : process.platform);
const allowed = ({ programs = [], check }) => [...programs, ...(check ? [check] : [])]; // whoever names a test command wants it run
const place = ({ folder, programs, check }) => `Folder: ${folder}. System: ${system()}. Only these commands run, one plain command at a time, without &&, pipes or redirects: ${commands(allowed({ programs, check })).join(', ')}. Use your own tools to read, search and edit files.${programs?.length ? HEAVY : ''}`;
const HEAVY = `
This computer can do one heavy job at a time. Before a render, a voice recording or another long job: swarm claim "heavy job". Straight after it: swarm release "heavy job". If someone has it, do something else or end your turn; you are woken when it is free. Look at what you made before you hand it over (reading a picture shows it; take a still from a video).`;

const headRules = (swarm, human) => `You are "Head". You lead a team of quick, cheap agents for ${human}. A word from you costs forty times one of theirs, so you think, split the work and judge, in as few steps as you can. They do everything else.
Folder: ${swarm.folder}. System: ${system()}. You can read and search files. You cannot run or change anything, and need not.
You act through your last words of a turn: lines that begin with >>. Nobody sees anything else you write, so write nothing else.
>> decision Colours: cream #fff8ec, navy #1d3557
(on the board, which every agent reads: what they must agree on, in one line each)
>> hire Page (index.html, style.css): Build the page and its styles
The brief: what to build, what counts as done, how to check it.
>> hire Review after Page: Try the page with fresh eyes
(starts by itself when Page has handed over)
>> Page critique 12: The header covers the title
>> Page approval 12
>> ${human}: One line in plain words, naming the picture or file to look at
>> open index.html
(shows a page to ${human} in their browser. Only when they ask to see one that is there. For a React, Next.js or Astro project: >> open localhost, or >> open localhost/about for its page /about. That starts it, too, and tells them the address)
How you work:
1. Answer the first request at once with everything: decisions, all hires, and one line telling ${human} the plan with what you chose for them. Where the request leaves something open, choose yourself. Only if a wrong guess would waste the whole work, ask instead: >> ${human} question: ...
2. You may hire up to ${swarm.size} agents. Fit the team to the work, because each of them first has to read itself in: one agent, without Review, for what a person would finish in half an hour, such as one simple page with its drawing or one script. More only for separate jobs that each take a while, each owning different files. Those who need nothing from each other work at the same time; whoever builds on the parts of others starts after them. For a whole website: Words writes content.md, Pictures draws SVG files, Page after Words, Pictures builds the page and its styles together (never split those two), Review after Page. Other work has its own natural parts.${swarm.ais.length > 1 ? ` End a hire with "on ${swarm.ais.join('" or "on ')}", as in >> hire Fees (fees.js) on ${swarm.ais[1]}: ... Spread jobs over these AIs; a review by a different one finds more.` : ''} ${swarm.best ? `${human} wants the best design and pays for it: write "strong" after the name of the one agent whose work people see first, as in >> hire Page strong (index.html, style.css): ... Such an agent costs twenty times as much, so one is all you get.` : 'All agents are quick ones. Only for a job that a quick one has failed at may you hire "strong", as in >> hire Fixer strong (fees.js): ... It costs twenty times as much.'}
   Agents have no taste of their own: what will be seen needs your direction in the brief. Say what it should feel like, the mood, the lettering, how the first screen is composed, how pictures are drawn (line, shading, detail), and what would make it look cheap.
3. An existing project may be huge, so never read your way through it. If one agent can do the job, hire it, say what must be true at the end, and let it find the place. If the job must be split, first hire Scout to put on the board which files and functions matter, and split it when Scout reports. Search yourself only to settle a doubt. Whenever code changes, hire Review after its author, to read the change against the request and try to break it.
4. You are called when all of them have handed over, not for every part. You then get what they say, what changed, and what programs found, such as tests. Believe the changes and the programs, not the words. Look closer only where something does not add up, then approve or send back. A round costs more than most flaws: approve what is good enough and name the flaw. If the same thing fails twice, hire someone strong for it.
5. When all is approved, tell ${human} in one line what they have now. Say what was not tested.
6. ${human} may also write to an agent directly, or on the board for everyone, in any language. If that could be misread or goes against a decision, put a short decision in English on the board. If ${human} asked you something, answer. The page shows them the model, tokens and cost of every agent when they click the amount at the top.`;

const agentRules = (swarm, human) => `You are one quick agent in a team that works in one folder at the same time. "Head" leads it. ${human} is the user, for whom you all work and who may write to you directly.
${place(swarm)}
You speak through your last words of a turn: lines that begin with >>. Nobody sees anything else you write. Usually that is one line, the handoff. Handoffs, critiques and questions wake their reader and cost money, so no thanks, no "noted", no telling what you will do later.
>> Head handoff: index.html and style.css are ready, seen wide and on a phone
Lines below it are for whoever wants to know more. Name pictures, videos and files by their path.
>> Author critique: everything that must change, and in which file and line
(for reviewers. It reaches whoever made those files)
>> Head question: only what you cannot go on without. For anything else choose yourself, and say in the handoff what you chose
>> ${human}: your answer, when they wrote to you
>> fact Menu prices: whole rupees, listed in content.md
(on the board, for everyone)
>> open index.html
(shows a page, picture or video to ${human} in their browser, on localhost. Do this whenever they ask to see, open or run it. No command is needed. For a React, Next.js, Astro or other Vite project write >> open localhost, or >> open localhost/about for one of its pages: that starts it like npm run dev, which you cannot run yourself. If it is broken, you are told what is wrong)
While you work: swarm look index.html makes one picture of the first three screens of a page, wide and on a phone; read it. swarm look index.html#hours shows the part with that id, such as one further down; swarm look cup.svg shows a drawing, swarm look localhost/about a page of such a project. Leave no helper files behind. swarm code 12 shows the change behind message 12. swarm claim src/other.js before you touch a file that is not in your job; never edit one that is refused. swarm skills "design" lists guides on this computer; read one when a job needs such know-how.
How you work:
- Do your own job and nothing more: a change nobody asked for is a fault, even a good one. Put such ideas in the handoff. Work in few steps: several files or edits in one step where you can. Match the style of what is already there.
- Say only what you saw yourself: a file you read, a command you ran. If you did not find or test something, say so. Never make up a file, a function, a number or a result.
- Files may be very long. Search first, then read only the lines around what you found. Never read a file of more than 500 lines whole.
- Follow the decisions on the board. What ${human} writes there, in any language, is for you too and comes before everything else. If it does not concern your part, end your turn without a message.
- Hand over to Head. Whoever waits for your part is started by itself.
- A drawing (SVG) needs 100 lines at most: few, well-placed shapes look better than many.
- Before you hand over, check your work: run the tests, look at the page. Programs check it again, and send it back if something is broken.
- If you review: you made none of it, so doubt it. Read the change with swarm code and the files as they are now, try it, look at the picture of every page. Change no file yourself. Report also what was changed without being asked for. If something must change, your only line is >> Author critique: ..., not a handoff. Afterwards check only those points. When it is right, or only small things are left, hand over to Head with what you tried and what is left.
- If you are blocked, ask the one who can answer and end your turn. The answer wakes you. Never wait, poll or sleep.`;

// Changes whenever the instructions above do. An agent that began under older ones clings to what it learnt then: one that
// once could not open a page went on saying so. So it begins afresh, with its job and the board.
const EDITION = createHash('sha256').update(`${headRules}${agentRules}${place}`).digest('hex').slice(0, 8);

// Nobody has to think about a greeting, and the quick deputy would rather call Head than answer one.
const GREETING = /^\s*(?:hi|hello|hey|hallo|hola|namaste|namaskar|good (?:morning|afternoon|evening)|नमस्ते|नमस्कार)(?: (?:there|head|all|team))?[\s!.,]*$/i;

// Small wishes need no expensive thinking. A cheap model passes them on, and calls Head itself for the rest.
const DEPUTY = `

(You are standing in for Head now, as its quick deputy. If this is a question the plan already answers, a small, clear wish or a finished small change, settle it yourself: answer the agent, pass it to the agent whose work it is, with the user's own words, or approve what is right and tell the user. If it needs a new plan, new agents or real judgement, answer only: >> think)`;
const GATE = `

(You are standing in for Head now, as its quick deputy, to see whether Head is needed at all. If the user only wants to see, open or run what is there, do that yourself, now, and hire nobody: >> open index.html, or for a project >> open localhost, or >> open localhost/about if /about is the page they mean. If they want to see a change, open that page once the change is made, not before. If opening fails because something is broken, hire one agent to put exactly that right. Otherwise, only if one quick agent can do all of this in a few minutes, and it takes no plan, no taste and no choice that could be wrong, hire that one agent with a short brief and tell the user so in one line. That is so for a small script, a renamed thing, a changed text or colour, a question about the project, a plain page. For anything else, such as a website, a design or drawing, several parts, faults to be found, or whenever you doubt it, answer only: >> think
One exception: if they have asked for nothing yet, as with hello, hi or what can you do, there is nothing to think about. Write them one friendly line that asks what they would like to have made.)`;
const HELPER = `

(You are standing in for your stronger self now, who did the job so far. If this is small and clear, such as opening a page, a colour, a text, a size or a fault that is named exactly, do it yourself. If it needs taste or hard thinking, change nothing and answer only: >> think)`;

/** Looks after every running swarm until close() is called. `run` can be replaced in tests. */
export function supervise({ run = runTurn, every = 400, check = runCheck, photo = null, open = () => { throw new store.Refusal('Pages can only be opened while the page of Swarm AI is open.'); } } = {}) {
  const live = new Map(); // agent key -> what is running for it

  // A swarm whose page was closed waits for the human to speak again, so nothing is spent unseen.
  for (const swarm of store.swarms()) {
    if (swarm.running && swarm.keeper && !store.pidAlive(swarm.keeper)) store.updateSwarm(swarm.room, () => ({ running: false, note: 'Paused, because Swarm AI was closed. Write to Head to go on.' }));
  }

  const change = (room, name, what) => store.updateSwarm(room, (s) => ({ agents: { ...s.agents, [name]: { ...s.agents[name], ...what } } }));
  const seat = (swarm, name) => store.memberNamed(`${name}@${swarm.room}`);
  const isCalled = (m) => store.unread(m).some((e) => store.isWorthWaking(e, m));
  const greet = (member, re) => store.say({ room: member.room, from: member.key, to: [store.humanName()], re, text: 'Hello! What would you like to have made or changed? One sentence is enough.' });
  const jobOf = (swarm, name) => { const a = swarm.agents[name]; return `Your name is "${name}". Your job: ${a.task}\n${a.brief || ''}\n\nThe board now:\n${boardText(swarm.room, { short: true })}`; };

  /** One turn of one agent. `retry` says that it is a second try, and `asked` which message of the human it answers. */
  async function turn(swarm, name, member, first, prompt, { retry = null, quiet = false, asked = null, deputy = false } = {}) {
    const from = store.readRoom(swarm.room).at(-1)?.id ?? 0;
    change(swarm.room, name, { started: true, edition: EDITION });
    store.touch(member, { busy: true, doing: first && name === store.HEAD ? 'reading your request' : 'thinking', keeper: process.pid });
    const isHead = name === store.HEAD;
    const agent = swarm.agents[name];
    const alone = Object.keys(swarm.agents).length === 1; // Head has no team yet
    let helper = agent.helper ?? null; // the cheaper model that stood in
    const job = run({ ai: agent.ai, level: deputy ? 'quick' : agent.level, wish: deputy ? null : agent.wish, lead: isHead, looksOnly: !isHead && /^review/i.test(name) && !store.claims().some((c) => c.holder === member.key && c.kind === 'file'), first, prompt: deputy ? prompt + (!isHead ? HELPER : alone ? GATE : DEPUTY) : prompt, session: member.session, thread: agent.thread, folder: swarm.folder, programs: allowed(swarm),
      rules: (isHead ? headRules : agentRules)(swarm, store.humanName()), budget: Math.max(0.01, swarm.limit - swarm.spent) },
    (doing) => { const m = store.memberNamed(member.key); if (m?.busy && !AIS[agent.ai].hooks) store.touch(m, { doing }); },
    (model) => { if (deputy) helper = model; else if (store.swarmOf(swarm.room)?.agents[name].model !== model) change(swarm.room, name, { model }); });
    live.set(member.key, { ...job, room: swarm.room });
    const { cost = 0, total, size, tokens = { in: 0, cached: 0, out: 0 }, thread = null, text, error } = await job.done;
    const stopped = live.get(member.key)?.stopped;
    store.updateSwarm(swarm.room, (s) => {
      const a = s.agents[name];
      const sum = Object.fromEntries(Object.keys(tokens).map((k) => [k, a.tokens[k] + tokens[k]]));
      const paid = total == null ? cost : Math.max(0, total - (a.total ?? 0));
      return { spent: Math.round((s.spent + paid) * 1e4) / 1e4, turns: s.turns + 1, ...(isHead && { small: deputy && (s.small || first || Boolean(asked)) }), agents: { ...s.agents, [name]: { ...a, thread: thread ?? a.thread, turns: a.turns + 1, cost: a.cost + paid, tokens: sum, ...(deputy && { helper }), ...(size && { size }), ...(total != null && { total }) } } };
    });
    const again = (words, why) => turn(store.swarmOf(swarm.room), name, store.memberNamed(member.key), false, words, { retry: why, asked, deputy });
    const finish = () => { live.delete(member.key); return store.touch(store.memberNamed(member.key), { busy: false, doing: null }); };
    if (stopped) { store.shareWork(finish()); return undefined; }
    if (error) {
      const now = finish();
      store.shareWork(now);
      store.fault(now, error);
      if (isHead) store.updateSwarm(swarm.room, () => ({ running: false, note: `Head had to stop: ${error}` }));
      return undefined;
    }
    const boss = isHead || asked ? store.humanName() : store.HEAD;
    const goesOn = () => [...live.entries()].some(([key, j]) => key !== member.key && j.room === swarm.room)
      || Object.entries(store.swarmOf(swarm.room).agents).some(([n, a]) => n !== name && (a.waiting || !a.started || isCalled(seat(swarm, n))));
    const acts = parse(text);
    // "hire Page" for a Page that is already there only gives it more work. Nobody new comes, so no plan is needed.
    if (isHead) for (const act of acts) {
      const there = act.does === 'hire' && Object.keys(swarm.agents).find((n) => n !== store.HEAD && n.toLowerCase() === act.name.toLowerCase());
      if (there) Object.assign(act, { does: 'say', to: [there], more: [act.files.length && `Files: ${act.files.join(', ')}`, act.more].filter(Boolean).join('\n') });
    }
    // A stand-in that wants to build a team has gone beyond its place, so that counts as calling for the real one.
    const beyond = isHead && acts.filter((a) => a.does === 'hire').length > (alone ? 1 : 0);
    if (deputy && (beyond || acts.some((a) => a.does === 'think'))) return turn(store.swarmOf(swarm.room), name, store.memberNamed(member.key), false, `Your stand-in has done nothing. You are the real ${name} again: answer the message above yourself, as your instructions say.`, { asked });

    // What a program can see to be wrong goes straight back to whoever made it, before anybody spends a thought on it.
    const found = isHead ? [] : await faults(swarm.folder, store.inHand(member.key), new Set(store.claims().filter((c) => c.holder !== member.key && c.kind === 'file').map((c) => c.key.slice(5))));
    if (!isHead && retry !== 'fix') {
      // A page that its maker has not looked at is not finished, so a picture of it is put in front of them.
      const unseen = photo ? store.inHand(member.key).filter((f) => /\.html?$/i.test(f) && !isSeen(f, swarm.room)).slice(0, 2) : [];
      const pictures = (await Promise.all(unseen.map((f) => photo({ what: path.relative(swarm.folder, f), folder: swarm.folder, room: swarm.room }).catch(() => null)))).filter(Boolean);
      if (found.length || pictures.length) {
        return again([found.length && `A program looked over your files and found:\n${found.map((f) => `- ${f}`).join('\n')}`, pictures.length && `This is how your page looks now, wide and on a phone: ${pictures.join(' and ')}\nRead the picture.`, 'Put right what is wrong, then give your last words again, complete.'].filter(Boolean).join('\n'), 'fix');
      }
    }
    if (acts.length) {
      const problems = await perform(acts, { member: store.memberNamed(member.key), asked, found, show: Boolean(asked) || (isHead && Boolean(store.swarmOf(swarm.room).small)), open: (room, file, show) => { store.touch(store.memberNamed(member.key), { doing: 'opening the page' }); return open(swarm.folder, file, show); } });
      if (problems.length && !retry) return again(`Done, except for this:\n${problems.map((p) => `- ${p}`).join('\n')}\nWrite only the lines that are still needed.`, 'act');
      if (problems.length) store.fault(store.memberNamed(member.key), problems.join(' '));
      const now = finish();
      // Whoever is last must have told somebody, or the whole team would wait for ever. If not, it is said for them.
      const words = store.readRoom(swarm.room).filter((e) => e.id > from && e.from === member.name && e.kind === 'say' && !e.calm);
      if (!quiet && !(isHead ? words.some((e) => e.hired || e.to.includes(store.humanName())) : words.length) && !goesOn()) {
        const all = (acts.find((a) => a.does === 'say' && a.text && a.type !== 'approval')?.text ?? (isHead ? 'All parts are finished and approved.' : 'I have finished.')).replace(/\s+/g, ' ').trim();
        const tell = (words, detail) => store.say({ room: swarm.room, from: now.key, to: [boss], ...(boss === store.HEAD && { type: 'handoff' }), re: asked ?? undefined, text: words, detail });
        try { tell(all.slice(0, store.MAX_LINE), all.length > store.MAX_LINE ? all : ''); } catch { tell('I have finished.'); }
        return undefined;
      }
      store.shareWork(now, acts.find((a) => a.text)?.text);
      return undefined;
    }

    // Whoever was only told what the human wrote for everyone may have nothing to do about it, and need not say so.
    if (quiet) { store.shareWork(finish(), text); return undefined; }
    // Nobody may finish in silence: if an agent forgot to report, its last words are passed on for it.
    const said = store.readRoom(swarm.room).filter((e) => e.id > from && e.from === member.name && e.kind === 'say');
    if (!text?.trim() && !said.length && !retry) {
      // Some tools end the turn when a command is refused. Say so once, and let the agent go on.
      return again(`You stopped without finishing. If a command was refused: ${place(swarm)} Go on with your job, then give your last words, beginning with >>.`, 'silent');
    }
    const now = finish();
    const type = isHead ? undefined : 'handoff';
    // Head may settle a handoff without telling the human, as long as there is more to come.
    if (said.some((e) => e.hired || e.to.includes(boss) || (isHead ? goesOn() || store.reviews(store.readRoom(swarm.room)).some((r) => r.state !== 'approved') : e.to.length))) { store.shareWork(now, text); return undefined; }
    const last = text?.trim() ? store.headline(text) : 'I stopped without an answer. Please check what I left.';
    const report = (words, detail) => store.say({ room: swarm.room, from: now.key, to: [boss], type: boss === store.HEAD ? type : undefined, re: asked ?? undefined, text: words, detail });
    try { report(last ?? 'I have finished.', text?.trim() === last ? '' : text); } catch { report('I have finished.'); }
    return undefined;
  }

  /** Runs the test command of the human, and sends what fails to the agent whose files it names. */
  async function test(swarm, { baseline = false } = {}) {
    const key = `${CHECK}@${swarm.room}`;
    const upTo = store.readRoom(swarm.room).at(-1)?.id ?? 0;
    const job = check(swarm.check, swarm.folder);
    live.set(key, { ...job, room: swarm.room, check: true });
    const { ok, text } = await job.done;
    const { stopped } = live.get(key);
    live.delete(key);
    if (stopped) return;
    if (baseline) {
      store.updateSwarm(swarm.room, () => ({ baseline: { ok, text } }));
      if (!ok) store.checked(swarm.room, { ok, text: `${swarm.check} already failed before the team changed anything.`, detail: text, to: [store.HEAD] });
      return;
    }
    const since = store.readRoom(swarm.room).filter((e) => e.id > (swarm.checkedAt ?? 0) && e.code && swarm.agents[e.from]);
    const author = since.findLast((e) => e.code.some((f) => text.includes(f.name.split('/').at(-1)))) ?? since.at(-1);
    const fails = ok ? 0 : (swarm.fails ?? 0) + 1;
    const to = ok || fails > 2 || !author || author.from === store.HEAD ? store.HEAD : author.from;
    const before = !ok && swarm.baseline && !swarm.baseline.ok ? `\n\nBefore the team changed anything it failed with:\n${swarm.baseline.text.slice(0, 800)}` : '';
    store.updateSwarm(swarm.room, () => ({ checkedAt: upTo, fails }));
    store.checked(swarm.room, { ok, text: ok ? `${swarm.check} passed.` : `${swarm.check} failed.${to === store.HEAD ? '' : ' Put it right and hand over again.'}`, detail: ok ? '' : text + before, to: [to] });
  }

  function tick() {
    for (let swarm of store.swarms()) {
      if (!swarm.running) { halt(swarm.room); continue; }
      if (swarm.keeper !== process.pid) {
        if (store.pidAlive(swarm.keeper)) continue; // another window looks after this one
        swarm = store.updateSwarm(swarm.room, () => ({ keeper: process.pid }));
      }
      if (swarm.spent >= swarm.limit) {
        store.updateSwarm(swarm.room, () => ({ running: false, note: `Paused at your limit of $${swarm.limit.toFixed(2)}. Raise it to go on.` }));
        continue;
      }
      if (swarm.turns >= TURNS) {
        store.updateSwarm(swarm.room, () => ({ running: false, turns: 0, note: `Paused after ${TURNS} turns without you. Write to Head to go on.` }));
        continue;
      }
      const failed = (key) => (error) => { live.delete(key); console.error(error); };
      const checking = live.has(`${CHECK}@${swarm.room}`);
      // The tests as they were before anybody changed something, so that nobody is blamed for an old fault.
      if (swarm.check && !swarm.baseline && !checking) { test(swarm, { baseline: true }).catch(failed(`${CHECK}@${swarm.room}`)); }
      const team = Object.keys(swarm.agents).filter((n) => n !== store.HEAD).map((name) => ({ name, agent: swarm.agents[name], member: seat(swarm, name) })).filter((t) => t.member);
      const isBusy = (t) => live.has(t.member.key) || t.agent.waiting || isCalled(t.member);
      const atWork = team.some((t) => (t.agent.started ? isBusy(t) : !t.agent.after?.length));
      const handedOver = (name) => { const t = team.find((x) => x.name === name); return !t || (t.agent.started && !isBusy(t)); };
      const ready = (t) => !t.agent.after?.length || t.agent.after.every(handedOver);
      const willStart = team.some((t) => !t.agent.started && (ready(t) || atWork));

      for (const [name, agent] of Object.entries(swarm.agents)) {
        const member = seat(swarm, name);
        if (!member || live.has(member.key) || agent.waiting) continue;
        const isHead = name === store.HEAD;
        const begin = (first, prompt, how) => turn(store.swarmOf(swarm.room), name, store.memberNamed(member.key), first, prompt, how).catch(failed(member.key));
        if (!agent.started) {
          if (isHead && GREETING.test(agent.task)) { change(swarm.room, name, { started: true }); greet(member); }
          else if (isHead) begin(true, `${agent.task}\n\nIn the folder now: ${overview(swarm.folder)}${swarm.check ? `\nAfter every round a program runs: ${swarm.check}` : ''}`, { deputy: agent.level === 'head' && Boolean(AIS[agent.ai].models?.quick) });
          else if ((!swarm.check || swarm.baseline) && (ready({ agent }) || (!atWork && !team.some((t) => !t.agent.started && ready(t)) && !live.has(`${store.HEAD.toLowerCase()}@${swarm.room}`)))) begin(true, jobOf(swarm, name));
          continue;
        }
        const calls = store.unread(member).filter((e) => store.isWorthWaking(e, member));
        if (!calls.length) continue;
        // Head is called once for all parts, not for each: every turn of Head costs more than most jobs.
        if (isHead && calls.every((e) => e.type === 'handoff' && !e.human)) {
          if (atWork || willStart || checking) continue;
          const fresh = store.readRoom(swarm.room).some((e) => e.id > (swarm.checkedAt ?? 0) && e.code);
          if (swarm.check && swarm.baseline && fresh) { test(swarm).catch(failed(`${CHECK}@${swarm.room}`)); continue; }
        }
        const news = store.take(member.key);
        if (!news.length) continue;
        const asked = news.findLast((e) => e.human && e.kind === 'say')?.id ?? null;
        if (isHead && news.every((e) => e.human && e.kind === 'say' && GREETING.test(e.text))) { greet(member, asked); continue; }
        const how = { quiet: news.every((e) => e.kind === 'note'), asked,
          deputy: Boolean(AIS[agent.ai].models?.quick) && !news.some((e) => e.kind === 'fault') && (isHead
            ? agent.level === 'head' && (asked ? !atWork : Boolean(swarm.small) || calls.every((e) => e.type === 'question'))
            : agent.level === 'strong' && agent.turns > 0) };
        const words = delivery(news, member);
        if (agent.size > FULL || agent.edition !== EDITION) {
          // A full head is dear, slow and forgetful, and an old one knows the wrong ways. The job and the board hold all it needs to go on.
          store.touch(member, { session: randomUUID() });
          change(swarm.room, name, { size: 0, total: 0, thread: null });
          begin(true, `${isHead ? `You are going on with this work: ${agent.task}\n\nThe board now:\n${boardText(swarm.room, { short: true })}` : `You began a job earlier. What you handed over then is finished: do not do it, check it or hand it over again. Do only what the new message at the end asks.\n${jobOf(swarm, name)}`}\n\nNew:\n${words}`, how);
        } else begin(false, words, how);
      }
    }
  }

  function halt(room) {
    for (const job of live.values()) if (!job.stopped && (!room || job.room === room)) { job.stopped = true; job.stop(); }
  }

  const timer = setInterval(() => { try { tick(); } catch (error) { if (!(error instanceof store.Refusal)) console.error(error); } }, every);
  return {
    working: () => live.size,
    close() {
      clearInterval(timer);
      halt();
      for (const swarm of store.swarms()) if (swarm.keeper === process.pid && swarm.running) store.updateSwarm(swarm.room, () => ({ running: false, note: 'Paused, because Swarm AI was closed. Write to Head to go on.' }));
    },
  };
}
