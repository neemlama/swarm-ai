// What video, voice and picture work needs: files that no editing tool touched, and one heavy job at a time.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import * as store from '../src/store.js';
import { graphOf, pathsOf } from '../src/ui/links.js';
import { freshHome } from './helpers.js';

const home = freshHome(after);
const folder = path.join(home, 'reel');
fs.mkdirSync(path.join(folder, 'out'), { recursive: true });
const put = (name, text = 'x') => fs.writeFileSync(path.join(folder, name), text);
const enter = (room, ...names) => names.forEach((name) => store.join({ room, name, session: `${room} ${name}`, cwd: folder }));

test('a file named in a message becomes part of the shared work, if it exists and is not private', () => {
  enter('named', 'Ann', 'Ben');
  put('stills.png'); put('out/reel.mp4'); put('.env', 'A=1');
  const sent = store.say({ room: 'named', from: 'Ann', text: `See stills.png, and "${path.join(folder, 'out', 'reel.mp4')}". Not there: missing.png, .env, https://x.example/a.png` });
  assert.deepEqual(sent.files.map((f) => f.name), ['stills.png', 'out/reel.mp4']);
  assert.deepEqual(store.filesOf('named').map((f) => [f.name, f.by, f.media]), [['out/reel.mp4', 'Ann', 'video'], ['stills.png', 'Ann', 'image']]);
  put('out/reel-nepali.mp4');
  assert.deepEqual(store.say({ room: 'named', from: 'Ben', text: 'reel-nepali.mp4 is beside it.' }).files.map((f) => f.name), ['out/reel-nepali.mp4']);
  assert.equal(store.say({ room: 'named', from: 'Ben', text: 'Nothing new, version 1.5 stays.' }).files, undefined);
});

test('whoever is refused a heavy job is called when it is free', () => {
  enter('queue', 'Cat', 'Dan', 'Eve');
  store.claim({ room: 'queue', from: 'Cat', what: 'heavy job', cwd: folder });
  for (const from of ['Dan', 'Dan', 'Eve']) assert.equal(store.claim({ room: 'queue', from, what: 'heavy job', cwd: folder }).held, true);
  store.release({ from: 'Cat', what: 'heavy job', cwd: folder });
  const told = store.take('Dan').at(-1);
  assert.deepEqual([told.kind, told.from, told.to], ['release', 'Cat', ['Dan', 'Eve']]);
  assert.equal(store.isWorthWaking(told, { name: 'Dan' }), true);
  assert.equal(store.claim({ room: 'queue', from: 'Dan', what: 'heavy job', cwd: folder }).held, undefined);
});

test('the human allows programs by name, and nothing that could smuggle in a command', () => {
  assert.deepEqual(store.programsIn('ffmpeg, node ,npx hyperframes,ffmpeg'), ['ffmpeg', 'node', 'npx hyperframes']);
  assert.deepEqual(store.programsIn(''), []);
  for (const bad of ['node; rm', 'a | b', '$(x)', 'bash -c *', '../x']) assert.throws(() => store.programsIn(bad), store.Refusal, bad);
});

test('the head can give an agent one of the human\'s own guides', () => {
  process.env.CLAUDE_CONFIG_DIR = path.join(home, 'claude');
  fs.mkdirSync(path.join(home, 'claude/skills/captions'), { recursive: true });
  fs.writeFileSync(path.join(home, 'claude/skills/captions/SKILL.md'), '---\nname: captions\ndescription: Burned-in captions for short videos.\n---\nText\n');
  const { room } = store.createSwarm({ folder, text: 'A reel', ais: ['claude', 'gemini'], size: 3 });
  const hire = (name, more) => store.hire({ from: `head@${room}`, name, task: 'Add captions', ...more });
  hire('Captions', { ai: 'claude', skill: 'captions' });
  assert.match(store.swarmOf(room).agents.Captions.brief, /First read this guide.*captions\/SKILL\.md/);
  assert.throws(() => hire('Other', { ai: 'gemini', skill: 'captions' }), /Only Claude agents/);
  assert.throws(() => hire('Other', { ai: 'claude', skill: 'nope' }), /no skill called nope/);
});

test('the graph shows who made what, who took it over, and what is planned or in use now', () => {
  enter('graph', 'Script', 'Render');
  store.claim({ room: 'graph', from: 'Script', what: 'script.md', cwd: folder });
  const view = () => { const room = { name: 'graph', swarm: null, entries: store.readRoom('graph'), files: store.filesOf('graph'), board: store.boardOf('graph') };
    return graphOf({ room, members: store.members().filter((m) => 'graph' in m.rooms), claims: store.claims(), human: 'Kaz' }); };
  const key = `file:${store.canonical(path.join(folder, 'script.md'))}`;
  assert.equal(view().nodes.find((n) => n.id === key).planned, true);
  put('script.md', 'one\n');
  const handed = store.say({ room: 'graph', from: 'Script', to: ['Render'], type: 'handoff', text: 'The script is ready.' });
  store.note({ room: 'graph', from: 'Script', about: 'Length', text: '30 seconds', kind: 'decision' });
  store.claim({ room: 'graph', from: 'Render', what: 'long render', cwd: folder });
  store.say({ room: 'graph', from: 'Kaz', text: 'Good.', to: ['Render'], human: true });
  const { nodes, links } = view();
  assert.deepEqual(nodes.map((n) => [n.kind, n.label]), [['agent', 'Render'], ['agent', 'Script'], ['you', 'Kaz'], ['file', 'script.md'], ['job', 'long render'], ['note', 'Length']]);
  const kinds = Object.fromEntries(links.map((l) => [`${l.a} ${l.b}`, l.kind]));
  assert.deepEqual([kinds['agent:Script agent:Render'], kinds[`agent:Script ${key}`], kinds[`${key} agent:Render`], kinds['agent:Render job:long-render'], kinds['agent:Script note:length'], kinds['you agent:Render']], ['talk', 'holds', 'given', 'holds', 'wrote', 'talk']);
  store.claim({ room: 'graph', from: 'Script', what: 'long render', cwd: folder });
  const queued = graphOf({ room: { name: 'graph', swarm: null, entries: [], files: [], board: [] }, members: store.members().filter((m) => 'graph' in m.rooms), claims: store.claims().map((c) => ({ ...c, waiting: (c.waiting ?? []).map((k) => ({ name: store.memberNamed(k).name, room: 'graph' })) })), human: 'Kaz' });
  assert.equal(queued.links.find((l) => l.a === 'agent:Script' && l.b === 'job:long-render').kind, 'waits');
  assert.deepEqual(pathsOf(handed, ['Script', 'Render']), [['agent:Script', key], ['agent:Script', 'agent:Render']]);
});

test('system files are tools, not work', { skip: process.platform !== 'win32' }, () => {
  enter('tools', 'Gil');
  assert.equal(store.say({ room: 'tools', from: 'Gil', text: 'Drawn with C:/Windows/Fonts/arial.ttf' }).files, undefined);
});

test('of several photos of one page, only the last is in the graph', () => {
  const file = (n, id) => ({ key: `c:/home/looks/shop/index-${n}.png`, name: `index-${n}.png`, by: 'Page', id, status: 'shared', media: 'image' });
  const files = [file(9, 3), file(10, 5), { ...file(1, 4), key: 'c:/shop/index-1.png' }];
  const entries = files.map((f) => ({ id: f.id, from: 'Page', kind: 'say', to: [], files: [f] }));
  const { nodes, links } = graphOf({ room: { name: 'shop', swarm: null, entries, files, board: [] }, members: [{ name: 'Page', rooms: {} }], claims: [], human: 'Kaz' });
  assert.deepEqual(nodes.filter((n) => n.kind === 'file').map((n) => n.id).sort(), ['file:c:/home/looks/shop/index-10.png', 'file:c:/shop/index-1.png']);
  assert.equal(links.find((l) => l.id.includes('index-10')).count, 2);
});
