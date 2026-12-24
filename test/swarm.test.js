import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import * as store from '../src/store.js';
import { line } from '../src/words.js';
import { supervise } from '../src/swarm.js';
import { freshHome } from './helpers.js';

freshHome(after);
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-project-'));
after(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
const until = async (check) => { for (let i = 0; i < 100; i++) { if (check()) return true; await new Promise((d) => setTimeout(d, 20)); } return false; };

/** Stands in for the AIs: `script` says what each agent does in each of its turns. */
function pretend(script) {
  const log = [];
  const turns = {};
  const run = (job) => {
    const me = store.memberOf(job.session);
    if (/whether Head is needed at all/.test(job.prompt)) return { done: Promise.resolve({ cost: 0, text: '>> think' }), stop() {} };
    turns[me.name] = (turns[me.name] ?? 0) + 1;
    log.push({ name: me.name, ...job });
    let stop;
    const done = new Promise((resolve) => { stop = () => resolve({ cost: 0 }); Promise.resolve(script[me.name]?.[turns[me.name] - 1]?.(me)).then((out) => out !== 'hang' && resolve({ cost: 0.01, text: 'ok', ...out })); });
    return { done, stop };
  };
  return { run, log, turns };
}
const said = (room) => store.readRoom(room).filter((e) => e.kind === 'say').map((e) => `${e.from}>${e.to}:${e.text}`);

test('a request goes to the head, who hires; agents hand over; the head answers the human', async () => {
  const human = store.humanName();
  const fake = pretend({
    Head: [
      (me) => { store.note({ room: me.room, from: me.key, about: 'fee', text: 'Rupees.' }); store.hire({ from: me.key, name: 'Backend', task: 'Add the fee', brief: 'In orders.js', files: ['orders.js'], ai: 'gemini' }); },
      (me) => { store.say({ room: me.room, from: me.key, to: [human], text: 'The fee is in.' }); },
    ],
    Backend: [(me) => { fs.writeFileSync(path.join(folder, 'x.js'), 'x'); return { text: 'I added the fee to the orders.' }; }],
  });
  const { room } = store.createSwarm({ ais: ['claude', 'gemini'], folder, text: 'Show the fee', size: 2, limit: 1 });
  const boss = supervise({ run: fake.run, every: 15 });
  assert.ok(await until(() => said(room).some((s) => s.endsWith('The fee is in.'))));
  boss.close();
  assert.deepEqual(said(room), [`${human}>Head:Show the fee`, 'Head>Backend:Add the fee', 'Backend>Head:I added the fee to the orders.', `Head>${human}:The fee is in.`]);
  assert.deepEqual(store.claims().map((c) => [c.by, c.text]), [['Backend', 'orders.js']]);
  assert.deepEqual(fake.log.slice(0, 2).map((l) => [l.ai, l.level]), [['claude', 'head'], ['gemini', 'quick']]);
  assert.match(fake.log[1].prompt, /In orders\.js[\s\S]*fee: Rupees\./);
  assert.deepEqual(fake.log.map((l) => [l.name, l.first]), [['Head', false], ['Backend', true], ['Head', false]]);
  assert.equal(store.swarmOf(room).spent, 0.03);
});

test('a running total from the AI is not counted twice', async () => {
  const fake = pretend({ Head: [() => ({ total: 0.05, cost: 0 }), () => ({ total: 0.07, cost: 0 })] });
  const { room } = store.createSwarm({ ais: ['claude'], folder, text: 'go', limit: 1 });
  const boss = supervise({ run: fake.run, every: 15 });
  assert.ok(await until(() => store.swarmOf(room).spent === 0.05));
  store.say({ room, from: store.humanName(), human: true, to: ['Head'], text: 'And?' });
  assert.ok(await until(() => store.swarmOf(room).spent > 0.05));
  boss.close();
  assert.equal(store.swarmOf(room).spent, 0.07);
});

test('two swarms can both have a Head and a Backend', async () => {
  const both = [1, 2].map(() => store.createSwarm({ ais: ['claude', 'gemini'], folder, text: 'go', limit: 1 }).room);
  for (const room of both) store.hire({ from: `head@${room}`, name: 'Backend', task: 'work' });
  assert.notEqual(store.memberNamed(`backend@${both[0]}`).session, store.memberNamed(`backend@${both[1]}`).session);
  store.claim({ room: both[0], from: `backend@${both[0]}`, what: 'same.js', cwd: folder });
  assert.equal(store.claim({ room: both[1], from: `backend@${both[1]}`, what: 'same.js', cwd: folder }).held, true);
  for (const room of both) store.updateSwarm(room, () => ({ running: false }));
});

test('hiring stops at the number the human allowed, and only the head hires', () => {
  const { room } = store.createSwarm({ ais: ['claude', 'gemini'], folder, text: 'go', size: 1 });
  store.hire({ from: `head@${room}`, name: 'One', task: 'a' });
  assert.throws(() => store.hire({ from: `head@${room}`, name: 'Two', task: 'b' }), /allowed 1 agents/);
  assert.throws(() => store.hire({ from: `one@${room}`, name: 'Two', task: 'b' }), /Only the head/);
  store.updateSwarm(room, () => ({ running: false }));
});

test('it pauses at the spending limit, on pause, and when the page closes', async () => {
  const fake = pretend({ Head: [() => ({ cost: 5 })] });
  const spent = store.createSwarm({ ais: ['claude', 'gemini'], folder, text: 'go', limit: 1 }).room;
  const boss = supervise({ run: fake.run, every: 15 });
  assert.ok(await until(() => /limit of \$1\.00/.test(store.swarmOf(spent).note)));
  const paused = store.createSwarm({ ais: ['claude', 'gemini'], folder, text: 'go' }).room;
  fake.turns.Head = 0;
  const slow = pretend({ Head: [() => 'hang'] });
  boss.close();
  const second = supervise({ run: slow.run, every: 15 });
  store.updateSwarm(paused, () => ({ running: true }));
  assert.ok(await until(() => second.working() === 1));
  store.updateSwarm(paused, () => ({ running: false }));
  assert.ok(await until(() => second.working() === 0));
  const closing = store.createSwarm({ ais: ['claude', 'gemini'], folder, text: 'go' }).room;
  slow.turns.Head = 0;
  assert.ok(await until(() => second.working() === 1));
  second.close();
  assert.equal(store.swarmOf(closing).running, false);
});

test('a fault is told to the head, and a fault of the head to the human', async () => {
  const fake = pretend({ Head: [(me) => { store.hire({ from: me.key, name: 'Backend', task: 'work' }); }, () => ({ error: 'You are not signed in.' })], Backend: [() => ({ error: 'It broke.' })] });
  const { room } = store.createSwarm({ ais: ['claude', 'gemini'], folder, text: 'go' });
  const boss = supervise({ run: fake.run, every: 15 });
  assert.ok(await until(() => /not signed in/.test(store.swarmOf(room).note)));
  boss.close();
  assert.match(fake.log.at(-1).prompt, /Backend had to stop: It broke\./);
});

test('an agent that stops without a word is asked once to go on, and is never made to say it finished', async () => {
  const fake = pretend({ Head: [(me) => { store.hire({ from: me.key, name: 'Backend', task: 'work' }); }], Backend: [() => ({ text: '' }), () => ({ text: '' })] });
  const { room } = store.createSwarm({ ais: ['claude'], folder, text: 'go' });
  const boss = supervise({ run: fake.run, every: 15 });
  assert.ok(await until(() => said(room).some((s) => s.startsWith('Backend>Head:I stopped without an answer'))));
  boss.close();
  assert.match(fake.log.filter((l) => l.name === 'Backend')[1].prompt, /stopped without finishing/);
});

test('files stay with their agent until the head approves the work', () => {
  const { room } = store.createSwarm({ ais: ['claude'], folder, text: 'go' });
  const head = `head@${room}`;
  store.hire({ from: head, name: 'One', task: 'a', files: ['one.js, two.js'] });
  assert.deepEqual(store.hire({ from: head, name: 'Two', task: 'b', files: ['one.js', 'three.js'] }).taken, ['one.js (One has it)']);
  assert.throws(() => store.hire({ from: head, name: 'Three', task: 'b', ai: 'gemini' }), /allowed these AIs: claude/);
  const done = store.say({ room, from: `one@${room}`, to: ['Head'], type: 'handoff', text: 'Ready.' });
  const mine = () => store.claims().filter((c) => c.room === room).map((c) => c.text);
  assert.equal(mine().length, 3);
  for (const f of ['one.js', 'two.js']) fs.writeFileSync(path.join(folder, f), 'x');
  store.say({ room, from: head, re: done.id, type: 'approval', text: 'Good.' });
  assert.deepEqual(mine(), ['three.js']);
  store.updateSwarm(room, () => ({ running: false }));
});

test('an approval of a part lets the agent go on, and one of the whole ends its job', () => {
  const { room } = store.createSwarm({ ais: ['claude'], folder, text: 'go' });
  store.updateSwarm(room, () => ({ running: false }));
  const [head, draw, cut] = ['Head', 'Draw', 'Cut'].map((n) => `${n.toLowerCase()}@${room}`);
  store.hire({ from: head, name: 'Draw', task: 'a', files: ['still.png', 'film.mp4'] });
  store.hire({ from: head, name: 'Cut', task: 'b', files: ['cut.js'] });
  for (const f of ['still.png', 'cut.js']) fs.writeFileSync(path.join(folder, f), 'x');
  const held = () => store.claims().filter((c) => c.room === room).map((c) => c.text).sort();
  const wakes = (e, name) => store.isWorthWaking(e, { name });
  const ready = (text) => store.say({ room, from: draw, to: ['Head'], type: 'handoff', text }).id;

  const part = store.say({ room, from: head, re: ready('Still is ready.'), type: 'approval', text: 'Good.' });
  assert.deepEqual([part.missing, wakes(part, 'Draw')], [['film.mp4'], true]);
  assert.deepEqual(held(), ['cut.js', 'film.mp4', 'still.png']);
  assert.match(line(part), /go on: film\.mp4 still missing/);

  // The same missing file is not asked for again, and approving Draw leaves Cut its files, though Cut is told to start.
  const whole = store.say({ room, from: head, re: ready('Film was not needed.'), type: 'approval', text: 'Fine. Cut, please start.', to: ['Draw', 'Cut'] });
  assert.deepEqual([whole.missing, wakes(whole, 'Draw'), wakes(whole, 'Cut')], [undefined, false, true]);
  assert.deepEqual(held(), ['cut.js']);
});

test('unsuitable folders are refused', () => {
  for (const bad of ['', path.join(folder, 'nope'), os.homedir(), path.parse(folder).root]) assert.throws(() => store.createSwarm({ folder: bad, text: 'go' }), store.Refusal);
});

test('what the human writes on the board wakes every agent, and those it does not concern stay silent', async () => {
  const quiet = () => ({ text: 'Nothing for me here.' });
  const fake = pretend({
    Head: [(me) => { for (const name of ['One', 'Two']) store.hire({ from: me.key, name, task: name }); }, quiet, quiet, quiet, quiet, quiet],
    One: [undefined, quiet, quiet], Two: [undefined, (me) => { store.say({ room: me.room, from: me.key, to: ['Head'], type: 'handoff', text: 'Green now.' }); }, quiet],
  });
  const { room } = store.createSwarm({ ais: ['claude'], folder, text: 'go', size: 2 });
  const boss = supervise({ run: fake.run, every: 15 });
  const still = async () => { let n = -1; while (n !== fake.log.length || boss.working()) { n = fake.log.length; await new Promise((d) => setTimeout(d, 120)); } };
  assert.ok(await until(() => fake.log.length >= 4)); await still();
  const before = fake.log.length;
  const talk = said(room).length;
  store.note({ room, from: store.humanName(), human: true, text: 'सबै हरियो बनाउनुहोस्' });
  assert.ok(await until(() => fake.log.length >= before + 3)); await still();
  boss.close();
  assert.deepEqual(fake.log.slice(before, before + 3).map((l) => l.name).sort(), ['Head', 'One', 'Two']);
  assert.ok(fake.log.slice(before, before + 3).every((l) => l.prompt.includes('wrote for everyone:') && l.prompt.includes('सबै हरियो बनाउनुहोस्')));
  assert.deepEqual(said(room).slice(talk).filter((s) => /^(One|Two)/.test(s)), ['Two>Head:Green now.']);
});
