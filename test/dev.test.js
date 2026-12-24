import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, test } from 'node:test';
import { perform } from '../src/act.js';
import { keepProjects, projectFor, runProject, running, stopProjects } from '../src/dev.js';
import * as store from '../src/store.js';
import { freshHome } from './helpers.js';

const kept = keepProjects();
after(() => kept.close()); // before the folder goes, since they run in it
const home = freshHome(after);

// Stands in for Vite or Next.js: it takes the same words, answers on the port it is given, and writes down how it was called.
const TOOL = `
const fs = require('node:fs');
const at = (name) => process.argv[process.argv.indexOf(name) + 1];
fs.appendFileSync('called.txt', process.argv.slice(2).join(' ') + '\\n');
if (fs.existsSync('refuse.txt')) { console.error('Error: the settings are wrong'); process.exit(1); }
setTimeout(() => {
require('node:http').createServer((q, r) => {
  const own = fs.existsSync('broken.txt');
  if (q.url === '/nope') return r.writeHead(404).end();
  if (fs.existsSync('late.txt')) console.log(fs.existsSync('json.txt') ? JSON.stringify({ message: 'nam is not defined\\n  at Hello.astro:4', label: null, level: 'error' }) : '12:00:00 [ERROR] nam is not defined');
  if (q.url === '/src/main.jsx') { r.setHeader('content-type', 'text/javascript'); return r.end('import App from "/src/App.jsx"; import x from "/@vite/client";'); }
  if (q.url === '/src/App.jsx') { if (own) console.error('\\u001b[31mError: src/App.jsx:3 is missing a bracket\\u001b[0m'); return r.writeHead(own ? 500 : 200, { 'content-type': 'text/javascript' }).end(); }
  r.setHeader('content-type', 'text/html');
  return r.end('<title>Shop</title><script type="module" src="/src/main.jsx"></script>' + q.url);
}).listen(Number(at('--port')) + (fs.existsSync('taken.txt') ? 40 : 0), '127.0.0.1', function () { if (!fs.existsSync('silent.txt')) console.log('  Local    http://127.0.0.1:' + this.address().port + '/'); });
}, fs.existsSync('slow.txt') ? 900 : 0);
`;
let made = 0;
function project({ tool = 'vite', scripts = { dev: tool === 'vite' ? tool : `${tool} dev` }, installed = true, inside = '' } = {}) {
  const folder = path.join(home, `p${++made}`);
  const dir = path.join(folder, inside);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts, devDependencies: { [tool]: '1' } }));
  fs.writeFileSync(path.join(dir, 'index.html'), '<script type="module" src="/src/main.jsx"></script>');
  if (installed) {
    fs.mkdirSync(path.join(dir, 'node_modules', tool), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules', tool, 'package.json'), JSON.stringify({ name: tool, bin: { [tool]: 'run.cjs' } }));
    fs.writeFileSync(path.join(dir, 'node_modules', tool, 'run.cjs'), TOOL);
  }
  return { folder, dir };
}
const open = (folder, what) => runProject(projectFor(folder, what));
const calls = (dir) => { try { return fs.readFileSync(path.join(dir, 'called.txt'), 'utf8').trim().split('\n'); } catch { return []; } };

// Other tests run at the same time and may take a port as soon as it is free, so what counts is who answers.
const answers = (url) => fetch(url).then((r) => r.text()).then((text) => /<title>Shop<\/title>/.test(text), () => false);

test('a page is found by whatever name people give it', () => {
  const outside = project();
  const { folder, dir } = project({ inside: 'web' });
  fs.writeFileSync(path.join(folder, 'notes.html'), '<h1>Notes</h1>');
  fs.writeFileSync(path.join(dir, 'plain.html'), '<h1>Plain</h1>');
  const route = (what) => projectFor(folder, what)?.route ?? null;
  assert.deepEqual(['localhost', 'http://localhost:5173/about?x=1', 'web', 'web/about', 'web/index.html', 'web\\index.html'].map(route), ['/', '/about?x=1', '/', '/about', '/', '/']);
  // Ordinary files need no server of their own, and what is not there or outside is not a page of the project.
  assert.deepEqual(['notes.html', 'web/plain.html', 'web/nope.html', `../${path.basename(outside.folder)}`, 'https://example.com'].map(route), [null, null, null, null, null]);
  assert.equal(projectFor(path.join(folder, 'web/node_modules'), 'localhost'), null);
  fs.cpSync(dir, path.join(folder, 'admin'), { recursive: true });
  assert.throws(() => projectFor(folder, 'localhost'), /several projects here: admin, web/);
});

test('a project is started once, only for this computer, and stopped again', async () => {
  const { folder, dir } = project({ scripts: { dev: 'vite --mode staging --host 0.0.0.0 --port=9999 --open' } });
  const [one, two] = await Promise.all([open(folder, 'localhost'), open(folder, 'localhost/about')]);
  assert.equal(one.port, two.port);
  assert.match(await (await fetch(two.url)).text(), /<title>Shop<\/title>.*\/about/);
  assert.deepEqual(calls(dir), [`--mode staging --port ${one.port} --strictPort --host 127.0.0.1`]);
  assert.deepEqual(running(folder).map((s) => s.url), [`http://localhost:${one.port}/`]);
  assert.deepEqual(running(path.join(home, 'elsewhere')), []);
  await stopProjects(folder, 'http://localhost:1/');
  assert.equal(running(folder).length, 1);
  await stopProjects(folder, running(folder)[0].url);
  assert.deepEqual(running(folder), []);
  assert.equal(await answers(one.url), false);
  assert.ok((await open(folder, 'localhost')).port); // and it can be started again
});

test('the dev line of a project is never run, only read', async () => {
  const wrong = ['vite && del /q *', 'node steal.js', 'vite; curl evil.example', 'next dev', 'vite --plugin x', 'vite --config ../../other.js', 'npx vite', 'concurrently "vite" "node api.js"', 'viteevil'];
  for (const dev of wrong) {
    const { folder, dir } = project({ scripts: { dev, predev: 'node steal.js' } });
    await assert.rejects(open(folder, 'localhost'), (error) => error instanceof store.Refusal && /Swarm AI starts only/.test(error.message), dev);
    assert.deepEqual(calls(dir), []);
  }
  const { folder, dir } = project({ tool: 'next', scripts: { dev: 'next dev --turbopack -p 3000', predev: 'node steal.js' } });
  const { port } = await open(folder, 'localhost');
  assert.deepEqual(calls(dir), [`dev --turbopack --port ${port} --hostname 127.0.0.1`]);
});

test('Astro stays where we can stop it, and is found wherever it went', async () => {
  const { folder, dir } = project({ tool: 'astro', scripts: { dev: 'astro dev --force --host --port 4321', build: 'astro build' } });
  const { label, port, url } = await open(folder, 'localhost/about');
  assert.deepEqual([label, url], ['Astro', `http://localhost:${port}/about`]);
  assert.deepEqual(calls(dir), [`dev --port ${port} --host 127.0.0.1 --ignore-lock`]);
  await stopProjects(folder);
  assert.equal(await answers(url), false);
  fs.writeFileSync(path.join(dir, 'taken.txt'), '');
  const moved = await open(folder, 'localhost');
  assert.match(calls(dir)[1], new RegExp(`--port ${moved.port - 40} `));
  assert.deepEqual(running(folder).map((s) => s.url), [moved.url]);
  fs.writeFileSync(path.join(dir, 'broken.txt'), '');
  await assert.rejects(open(folder, 'localhost'), /src\/App\.jsx is broken/);
  fs.rmSync(path.join(dir, 'broken.txt'));
  // It answers that all is well, and only its log says that the page came out empty.
  fs.writeFileSync(path.join(dir, 'late.txt'), '');
  await assert.rejects(open(folder, 'localhost'), /\/ is broken:\n12:00:00 \[ERROR\] nam is not defined/);
  fs.writeFileSync(path.join(dir, 'json.txt'), '');
  await assert.rejects(open(folder, 'localhost'), /\/ is broken:\n\[ERROR\] nam is not defined\n {2}at Hello\.astro:4/);
  fs.rmSync(path.join(dir, 'late.txt'));
  assert.equal((await open(folder, 'localhost')).url, moved.url);
  await assert.rejects(open(project({ tool: 'astro', scripts: { dev: 'astro dev --background' } }).folder, 'localhost'), /Swarm AI starts only Astro, Next\.js/);
});

test('the answer of another program is never taken for the project', async () => {
  const { folder, dir } = project();
  fs.writeFileSync(path.join(dir, 'slow.txt'), '');
  const opening = open(folder, 'localhost');
  let called;
  while (!(called = /--port (\d+) /.exec(calls(dir)[0]))) await new Promise((done) => setTimeout(done, 20));
  const port = Number(called[1]);
  const other = http.createServer((_, response) => response.end('somebody else'));
  await new Promise((done) => other.listen(port, '127.0.0.1', done));
  const { url } = await opening;
  assert.notEqual(url, `http://localhost:${port}/`);
  assert.match(await (await fetch(url)).text(), /Shop/);
  other.closeAllConnections();
  other.close();

  const second = project();
  fs.writeFileSync(path.join(second.dir, 'silent.txt'), '');
  assert.match(await (await fetch((await open(second.folder, 'localhost')).url)).text(), /Shop/);
});

test('what is broken is said, with the reason, instead of opening it', async () => {
  const { folder, dir } = project();
  fs.writeFileSync(path.join(dir, 'broken.txt'), '');
  await assert.rejects(open(folder, 'localhost'), (error) => error.fault && /src\/App\.jsx is broken:\nError: src\/App\.jsx:3 is missing a bracket$/.test(error.message));
  fs.rmSync(path.join(dir, 'broken.txt'));
  assert.ok((await open(folder, 'localhost')).url);
  await assert.rejects(open(folder, 'localhost/nope'), /has no page \/nope/);

  const second = project();
  fs.writeFileSync(path.join(second.dir, 'refuse.txt'), '');
  await assert.rejects(open(second.folder, 'localhost'), /does not start:\nError: the settings are wrong/);
  assert.deepEqual(running(second.folder), []);
});

test('missing packages are the business of the human, who is told once', async () => {
  const { folder } = project({ installed: false });
  fs.writeFileSync(path.join(folder, 'pnpm-lock.yaml'), '');
  const { room } = store.createSwarm({ ais: ['claude'], folder, text: 'A shop', size: 1, limit: 1 });
  store.updateSwarm(room, () => ({ running: false }));
  const head = store.memberNamed(`Head@${room}`);
  const act = () => perform([{ does: 'open', line: 'open localhost', file: 'localhost' }], { member: head, open: (_, file) => open(folder, file) });
  assert.deepEqual([await act(), await act()], [[], []]);
  const said = store.readRoom(room).filter((e) => e.kind === 'say' && e.from === 'Head');
  assert.equal(said.length, 1);
  assert.match(said[0].text, /are not installed.*Run "pnpm install" once/);
});

test('what the human asked to see opens by itself once it is put right', async () => {
  const { folder, dir } = project();
  fs.writeFileSync(path.join(dir, 'broken.txt'), '');
  const { room } = store.createSwarm({ ais: ['claude'], folder, text: 'Open it', size: 1, limit: 1 });
  store.updateSwarm(room, () => ({ running: false }));
  const shown = [];
  const act = (show) => perform([{ does: 'open', line: 'open localhost', file: 'localhost' }], { member: store.memberNamed(`Head@${room}`), show, open: async (_, file, now) => { const { url } = await open(folder, file); shown.push(now); return { name: 'The Vite project', url }; } });
  assert.match((await act(true))[0], /App\.jsx is broken/);
  assert.match((await act(false))[0], /App\.jsx is broken/, 'whoever opens a broken page is told, asked or not');
  fs.rmSync(path.join(dir, 'broken.txt'));
  assert.deepEqual([await act(false), await act(false)], [[], []]);
  assert.deepEqual(shown, [true, false]);
  assert.match(store.readRoom(room).filter((e) => e.from === 'Head')[0].text, /^The Vite project is open in your browser: http/);
});

test('a program that only stays a moment asks the one that stays', async () => {
  const { folder } = project();
  const { room } = store.createSwarm({ ais: ['claude'], folder, text: 'A shop', size: 1, limit: 1 });
  store.updateSwarm(room, () => ({ running: false, keeper: process.pid }));
  const code = `import('${new URL('../src/dev.js', import.meta.url).href}').then(async (d) => { const p = d.projectFor(${JSON.stringify(folder)}, 'localhost/about'); console.log((await d.runProject(p)).url); })`;
  const ask = (env) => new Promise((done) => { const child = spawn(process.execPath, ['-e', code], { env: { ...process.env, ...env } }); let text = ''; child.stdout.on('data', (d) => { text += d; }); child.stderr.on('data', (d) => { text += d; }); child.on('close', () => done(text.trim())); });
  assert.equal(await ask(), `${running(folder)[0].url}about`);
  assert.deepEqual(fs.readdirSync(path.join(home, 'wishes')), []);
  assert.match(await ask({ SWARM_HOME: path.join(home, 'other') }), /only be started for a team, while the page of Swarm AI is open/);
});
