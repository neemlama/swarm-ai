import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import * as store from '../src/store.js';
import { boardText } from '../src/words.js';
import { freshHome } from './helpers.js';

freshHome(after);
const enter = (name) => store.join({ room: 'b', name, session: name, cwd: process.cwd() }).member;
const say = (from, to, type, re) => store.say({ room: 'b', from, to: to ? [to] : [], type, re, text: `${type} from ${from}` });

test('a note reaches everyone once, wakes nobody, and is corrected in place', () => {
  enter('Ann'); const ben = enter('Ben');
  store.note({ room: 'b', from: 'Ann', about: 'fee format', text: 'Paisa.' });
  assert.equal(store.unread(store.memberNamed('Ben')).some((e) => store.isWorthWaking(e, ben)), false);
  assert.deepEqual(store.take('Ben').map((e) => e.text), ['Paisa.']);
  store.note({ room: 'b', from: 'Ben', about: 'Fee  Format', text: 'Whole rupees.' });
  assert.deepEqual(store.boardOf('b').map((n) => [n.about, n.text, n.by]), [['fee format', 'Whole rupees.', 'Ben']]);
  assert.equal(store.note({ room: 'b', from: 'Ann', about: 'fee format', text: 'Whole rupees.' }).same, true);
  assert.equal(store.take('Ann')[0].was, 'Paisa.');
});

test('what the human writes on the board cannot be changed by an agent', () => {
  store.note({ room: 'b', from: store.humanName(), human: true, about: 'colour', text: 'Green.', kind: 'decision' });
  assert.throws(() => store.note({ room: 'b', from: 'Ann', about: 'colour', text: 'Red.' }), /only they can change it/);
});

test('handoffs go from waiting, to sent back, to approved, and only by someone else', () => {
  const first = say('Ann', 'Ben', 'handoff');
  const states = () => store.reviews(store.readRoom('b')).map((r) => [r.id, r.state]);
  assert.deepEqual(states(), [[first.id, 'waiting']]);
  assert.throws(() => say('Ben', 'Ann', 'critique'), /--re/);
  assert.throws(() => say('Ann', 'Ben', 'approval', first.id), /own work/);
  say('Ben', null, 'critique', first.id);
  assert.deepEqual(states(), [[first.id, 'changes']]);
  assert.match(boardText('b'), /changes asked/);
  const second = say('Ann', 'Ben', 'handoff');
  const approved = say('Ben', null, 'approval', second.id);
  assert.deepEqual(states(), [[second.id, 'approved']]);
  assert.equal(store.isWorthWaking(approved, store.memberNamed('Ann')), false);
  assert.throws(() => store.say({ room: 'b', from: 'Ann', text: 'x', type: 'shout' }), /The type is one of/);
});

test('the human writes freely, in any language, and everybody gets exactly those words', () => {
  store.join({ room: 'free', name: 'Fay', session: 'Fay', cwd: process.cwd() });
  store.join({ room: 'free', name: 'Gus', session: 'Gus', cwd: process.cwd() });
  const write = (text, more) => store.note({ room: 'free', from: store.humanName(), human: true, text, ...more });
  const words = 'रङ हल्का राख, शान्त देखियोस्।\n\nAnd no stock photos, please.';
  const first = write(words);
  for (const name of ['Fay', 'Gus']) {
    const [entry] = store.unread(store.memberNamed(name));
    assert.equal(entry.text, words);
    assert.equal(store.isWorthWaking(entry, store.memberNamed(name)), true);
  }
  assert.match(boardText('free', { short: true }), /wrote for everyone; this comes before everything else:\n- रङ हल्का राख, शान्त देखियोस्।\n {2}And no stock photos/);
  const twin = write(`${'Make it feel calm and quiet, like '}a temple.`);
  assert.notEqual(twin.about, write(`${'Make it feel calm and quiet, like '}a library.`).about);
  assert.throws(() => store.note({ room: 'free', from: 'Fay', about: twin.about, text: 'Loud.' }), /only they can change it/);

  // Changing it reaches everybody again, and taking it back does too.
  store.take('Fay');
  const changed = write('Blue, not green.', { id: first.id });
  assert.deepEqual([store.take('Fay').at(-1).was, store.boardOf('free').filter((n) => n.id === changed.id).length], [words, 1]);
  write(undefined, { id: changed.id, remove: true });
  assert.equal(store.take('Fay').at(-1).removed, true);
  assert.equal(store.boardOf('free').some((n) => n.text === 'Blue, not green.'), false);
  assert.throws(() => write('x', { id: changed.id }), /no longer on the board/);
  assert.throws(() => write('  '), /Write something/);
  assert.throws(() => write('x'.repeat(2001)), /under 2000/);
});
