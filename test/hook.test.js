import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import * as store from '../src/store.js';
import { context, freshHome, hook, run } from './helpers.js';

freshHome(after);
const enter = (name) => store.join({ room: 'hooks', name, session: name, cwd: process.cwd() });
const say = (from, text, to = []) => store.say({ room: 'hooks', from, text, to });
const later = (ms) => new Promise((done) => setTimeout(done, ms));

test('a session that never joined is left alone, unless others share its project', async () => {
  for (const event of ['start', 'prompt', 'batch', 'stop', 'end', 'listen']) assert.deepEqual(await hook('stranger', event), { code: 0, out: '', err: '' });
  enter('Ann');
  assert.match(context(await hook('stranger', 'start')), /Ann, room "hooks"/);
  assert.equal((await hook('stranger', 'start', { cwd: '/' })).out, '');
});

test('messages arrive while working, but never go to a subagent', async () => {
  enter('Ben'); say('Ann', 'mid-work news');
  assert.equal((await hook('Ben', 'batch', { agent_id: 'sub' })).out, '');
  assert.match(context(await hook('Ben', 'batch')), /mid-work news/);
  assert.equal((await hook('Ben', 'batch')).out, '');
});

test('edits to a file somebody else holds are refused, for subagents too', async () => {
  store.claim({ room: 'hooks', from: 'Ann', what: 'src/held.js', cwd: process.cwd() });
  const edit = (who, file, extra) => hook(who, 'guard', { tool_input: { file_path: file }, ...extra });
  const [ben, sub, stranger, ann, other] = await Promise.all([edit('Ben', 'src/held.js'), edit('Ben', 'src/held.js', { agent_id: 'sub' }), edit('stranger', 'src/held.js'), edit('Ann', 'src/held.js'), edit('Ben', 'src/free.js')]);
  for (const refused of [ben, sub, stranger]) assert.equal(JSON.parse(refused.out).hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(ann.out, ''); assert.equal(other.out, '');
});

test('an idle session wakes when named, not for general chat', async () => {
  enter('Cat');
  const listener = hook('Cat', 'listen');
  await later(900);
  assert.equal(store.isListening(store.memberNamed('Cat')), true);
  say('Ann', 'general chat');
  await later(1600);
  assert.equal(listener.child.exitCode, null);
  say('Ann', 'Cat, can you look?', ['Cat']);
  const woken = await listener;
  assert.equal(woken.code, 2);
  assert.match(woken.err, /general chat[\s\S]*can you look/);
});

test('a listener steps aside when its session is busy again', async () => {
  enter('Dan');
  const listener = hook('Dan', 'listen');
  await later(900);
  await hook('Dan', 'prompt');
  assert.deepEqual(await listener, { code: 0, out: '', err: '' });
});

test('two sessions cannot keep waking each other without end', async () => {
  enter('Eve');
  for (let i = 0; i < 12; i++) { say('Ann', `ping ${i}`, ['Eve']); assert.equal(store.take('Eve', { wake: true }).length, 1); }
  say('Ann', 'one too many', ['Eve']);
  assert.equal((await hook('Eve', 'stop')).out, '');
  assert.match(context(await hook('Eve', 'prompt')), /one too many/);
});

test('an ended session frees its claims for others, and can come back', async () => {
  enter('Fay'); store.claim({ room: 'hooks', from: 'Fay', what: 'src/fay.js', cwd: process.cwd() });
  await hook('Fay', 'end');
  assert.equal(store.claims().find((c) => c.by === 'Fay').gone, true);
  assert.match(context(await hook('Fay', 'start')), /You are "Fay"[\s\S]*src\/fay\.js/);
  assert.equal(store.claims().find((c) => c.by === 'Fay').gone, false);
});

test('another agent tool can take part by name, but not as someone else', async () => {
  assert.equal((await run(null, ['join', 'hooks', '--as', 'Codex'])).code, 0);
  assert.equal((await run(null, ['say', 'hello', '--as', 'Codex'])).code, 0);
  assert.match((await run(null, ['say', 'hello', '--as', 'Ann'])).err, /another session/);
});
