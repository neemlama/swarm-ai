// Many separate programs at once, which is how sessions really use it.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import * as store from '../src/store.js';
import { freshHome, run } from './helpers.js';

freshHome(after);
const names = ['A1', 'B2', 'C3', 'D4', 'E5', 'F6'];

test('six sessions writing at the same time lose nothing', async () => {
  const joins = await Promise.all(names.map((n) => run(n, ['join', 'crowd', '--as', n])));
  assert.ok(joins.every((r) => r.code === 0), joins.map((r) => r.err).join());
  for (let round = 0; round < 4; round++) {
    const sent = await Promise.all(names.map((n) => run(n, ['say', `${n} round ${round}`])));
    assert.ok(sent.every((r) => r.code === 0), sent.map((r) => r.err).join());
  }
  const entries = store.readRoom('crowd');
  assert.deepEqual(entries.map((e) => e.id), entries.map((_, i) => i + 1));
  assert.equal(new Set(entries.filter((e) => e.kind === 'say').map((e) => e.text)).size, 24);
});

test('when six sessions grab the same file, exactly one gets it', async () => {
  const tries = await Promise.all(names.map((n) => run(n, ['claim', 'src/shared.js'])));
  assert.equal(tries.filter((r) => r.code === 0).length, 1);
  assert.equal(tries.filter((r) => /Not claimed/.test(r.err)).length, 5);
});
