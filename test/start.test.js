import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { after, test } from 'node:test';
import * as store from '../src/store.js';
import { freshHome, run } from './helpers.js';

const home = freshHome(after);
const tools = path.join(home, 'tools');
const work = fs.mkdtempSync(path.join(path.dirname(home), 'swarm-work-'));
after(() => fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 }));

// Stands in for Claude Code: it makes a file on its first turn and answers the human on every turn.
fs.mkdirSync(tools);
const fake = path.join(tools, 'fake.mjs');
fs.writeFileSync(fake, `#!/usr/bin/env node
import { writeFileSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const words = readFileSync(0, 'utf8');
writeFileSync('index.html', '<h1>Hi</h1>');
execFileSync(process.execPath, [${JSON.stringify(path.resolve('src/cli.js'))}, 'say', 'Done, see index.html. You said: ' + words.split('\\n')[0].slice(0, 60), '--to', process.env.WHO ?? 'Human']);
console.log(JSON.stringify({ type: 'result', result: 'Done.', total_cost_usd: 0.01, usage: {} }));
`);
if (process.platform === 'win32') fs.writeFileSync(path.join(tools, 'claude.cmd'), '@node "%~dp0\\fake.mjs" %*\r\n');
else { fs.copyFileSync(fake, path.join(tools, 'claude')); fs.chmodSync(path.join(tools, 'claude'), 0o755); }

const free = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(String(port))); }); });
const env = { PATH: `${tools}${path.delimiter}${process.env.PATH ?? process.env.Path}`, Path: undefined };
const swarm = (...args) => run('mine', args, { env, cwd: work });

test('a session starts a team, is called when it is done, passes on an answer, and closes the page', async () => {
  const port = await free();
  const started = await swarm('start', 'Build me a website', '--folder', 'my site', '--no-browser', '--port', port);
  assert.equal(started.code, 0, started.err);
  try {
    assert.match(started.out, new RegExp(`http://localhost:${port}/#my-site`));
    assert.match(started.out, /follow my-site --after 0 --port/);
    const heard = await swarm('follow', 'my-site', '--port', port);
    assert.match(heard.out, /Done, see index\.html\. You said: Build me a website/);
    assert.match(heard.out, /index\.html/);
    assert.ok(fs.existsSync(path.join(work, 'my site', 'index.html')));

    const told = await swarm('tell', 'my-site', 'Make it हरियो', '--port', port);
    const mark = /--after (\w+)/.exec(told.out)[1];
    store.note({ room: 'my-site', from: store.humanName(), human: true, text: 'ठूलो अक्षर' });
    const again = await swarm('follow', 'my-site', '--after', mark, '--port', port);
    assert.match(again.out, /You said:.*Make it हरियो/);
    assert.match(again.out, /Your user to the team, .*ठूलो अक्षर/);
    assert.doesNotMatch(again.out, /Build me a website/);
    assert.match((await swarm('start', 'Build me a website', '--folder', 'my site', '--no-browser', '--port', port)).err, /already made what is in .*\n?.*tell my-site/);
  } finally {
    assert.match((await swarm('close', '--port', port)).out, /is closed/);
  }
  assert.match((await swarm('close', '--port', port)).out, /not open/);
});

test('a team that cannot start leaves nothing behind, and an agent cannot start one', async () => {
  const before = store.rooms().length;
  assert.match((await swarm('start', '--no-browser')).err, /Say what you need/);
  assert.match((await swarm('start', "the user's words", '--no-browser')).err, /Say what you need/);
  assert.match((await swarm('start', 'x', '--ai', 'nobody')).err, /no AI called "nobody"/);
  assert.equal(store.rooms().length, before);
  const port = await free(); // a page that keeps its files somewhere else
  const other = http.createServer((request, response) => response.end(request.url === '/ping' ? 'swarm-ai' : 'another home')).listen(Number(port), '127.0.0.1');
  assert.match((await swarm('start', 'x', '--folder', 'elsewhere', '--no-browser', '--port', port)).err, /belongs to another Swarm AI/);
  other.closeAllConnections();
  other.close();
  assert.equal(store.rooms().length, before);
  assert.ok(!fs.existsSync(path.join(work, 'elsewhere')));
  const agent = store.memberNamed('Head@my-site');
  for (const args of [['start', 'x'], ['tell', 'my-site', 'x']]) assert.match((await run(null, args, { env: { ...env, SWARM_SESSION: agent.session }, cwd: work })).err, /You are an agent in a swarm/);
});

test('connecting a folder adds one file and touches nothing else', async () => {
  const folder = path.join(work, 'shop');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'CLAUDE.md'), 'mine');
  assert.match((await swarm('connect', 'shop')).out, /Connected/);
  assert.deepEqual(fs.readdirSync(folder, { recursive: true }).map((f) => f.replaceAll('\\', '/')).sort(), ['.claude', '.claude/commands', '.claude/commands/start-swarm.md', 'CLAUDE.md']);
  const command = fs.readFileSync(path.join(folder, '.claude/commands/start-swarm.md'), 'utf8');
  assert.match(command, /^---\n[\s\S]*disable-model-invocation: true\n---\n[\s\S]*\$ARGUMENTS[\s\S]*src\/cli\.js" start "the user's words"/);
  assert.doesNotMatch(command, /CLAUDE_PLUGIN_ROOT/);
});
