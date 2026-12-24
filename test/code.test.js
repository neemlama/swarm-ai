import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { asText, count, diff } from '../src/diff.js';
import * as store from '../src/store.js';
import { freshHome, hook, run } from './helpers.js';

freshHome(after);
const project = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-project-'));
after(() => fs.rmSync(project, { recursive: true, force: true, maxRetries: 5 }));
const put = (file, text) => { const full = path.join(project, file); fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, text); return full; };
const enter = (name) => store.join({ room: 'code', name, session: name, cwd: project });
const say = (from, text) => store.say({ room: 'code', from, text });
const edit = (who, file) => hook(who, 'guard', { cwd: project, tool_input: { file_path: path.join(project, file) } });

test('the comparison rebuilds both versions exactly', () => {
  const random = (seed) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const next = random(7);
  for (let round = 0; round < 200; round++) {
    const a = Array.from({ length: Math.floor(next() * 14) }, () => 'abcd'[Math.floor(next() * 4)]);
    const b = Array.from({ length: Math.floor(next() * 14) }, () => 'abcd'[Math.floor(next() * 4)]);
    const rows = diff(a.join('\n'), b.join('\n'));
    assert.deepEqual(rows.filter((r) => r.t !== '+').map((r) => r.s), a);
    assert.deepEqual(rows.filter((r) => r.t !== '-').map((r) => r.s), b);
    rows.forEach((r) => { if (r.a) assert.equal(a[r.a - 1], r.s); if (r.b) assert.equal(b[r.b - 1], r.s); });
  }
});

test('the comparison is as short as git makes it', () => {
  const before = Array.from({ length: 80 }, (_, i) => `line ${i % 9}`);
  const after = before.flatMap((l, i) => (i % 11 === 3 ? [] : i % 13 === 5 ? [l, 'added'] : [l]));
  const [a, b] = [put('a.txt', `${before.join('\n')}\n`), put('b.txt', `${after.join('\n')}\n`)];
  let numbers;
  try { numbers = execFileSync('git', ['diff', '--no-index', '--minimal', '--numstat', a, b], { encoding: 'utf8' }); } catch (error) { numbers = error.stdout; }
  const [added, removed] = numbers.split('\t').map(Number);
  assert.deepEqual(count(diff(before.join('\n'), after.join('\n'))), { added, removed });
});

test('an edit is attached to the next message, once', async () => {
  put('src/orders.js', 'one\ntwo\nthree\n');
  enter('Ann');
  await edit('Ann', 'src/orders.js');
  put('src/orders.js', 'one\n2\nthree\nfour\n');
  const sent = say('Ann', 'Changed the orders.');
  assert.deepEqual(sent.code, [{ name: 'src/orders.js', key: store.canonical(path.join(project, 'src/orders.js')), status: 'changed', added: 2, removed: 1 }]);
  assert.match(asText('x', store.codeOf('code', sent.id)[0].rows), /-two\n\+2\n three\n\+four/);
  assert.equal(say('Ann', 'Nothing new.').code, undefined);
});

test('changes made through the shell to a claimed folder are followed, new and deleted files too', () => {
  put('lib/keep.js', 'same\n'); put('lib/old.js', 'bye\n'); put('lib/node_modules/x.js', 'no\n');
  enter('Ben');
  store.claim({ room: 'code', from: 'Ben', what: 'lib', cwd: project });
  put('lib/fresh.js', 'hello\n'); fs.rmSync(path.join(project, 'lib/old.js')); put('lib/node_modules/x.js', 'changed\n');
  assert.deepEqual(say('Ben', 'Tidied lib.').code.map((c) => [c.name, c.status]), [['lib/fresh.js', 'new'], ['lib/old.js', 'deleted']]);
  put('lib/fresh.js', 'hello again\n');
  store.release({ from: 'Ben', what: 'lib', cwd: project });
  assert.deepEqual(store.readRoom('code').at(-1).code.map((c) => [c.name, c.status]), [['lib/fresh.js', 'changed']]);
  put('lib/fresh.js', 'someone else now\n');
  assert.equal(say('Ben', 'Later.').code, undefined);
});

test('files that hold secrets are named but never copied', async () => {
  put('.env', 'A=1\n'); put('src/conf.js', 'x\n');
  enter('Cat');
  await edit('Cat', '.env'); await edit('Cat', 'src/conf.js');
  put('.env', 'A=hunter22\n'); put('src/conf.js', `key = "ghp_${'a1'.repeat(18)}"\n`);
  const sent = say('Cat', 'Settings done.');
  assert.deepEqual(sent.code.map((c) => c.hidden), ['private', 'private']);
  const everything = fs.readdirSync(process.env.SWARM_HOME, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => fs.readFileSync(path.join(e.parentPath, e.name), 'utf8')).join();
  assert.ok(!everything.includes('hunter22') && !everything.includes('ghp_'));
});

test('work finished without a message is still shown, with the first real sentence of the answer', async () => {
  put('src/quiet.js', 'a\n');
  enter('Dan');
  await edit('Dan', 'src/quiet.js');
  put('src/quiet.js', 'b\n');
  await hook('Dan', 'stop', { last_assistant_message: 'Done. **I renamed the quiet value** in `src/quiet.js`. More text.' });
  const entry = store.readRoom('code').at(-1);
  assert.deepEqual([entry.kind, entry.from, entry.text], ['work', 'Dan', 'I renamed the quiet value in `src/quiet.js`.']);
  assert.equal(entry.code[0].name, 'src/quiet.js');
  assert.equal(store.unread(store.memberNamed('Ann')).some((e) => e.id === entry.id), false);
});

test('another session can read the code behind a message', async () => {
  const id = store.readRoom('code').at(-1).id;
  assert.match((await run('Ann', ['code', String(id)])).out, /--- src\/quiet\.js \(changed\)\n@@ line 1 @@\n-a\n\+b/);
});
