import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, test } from 'node:test';
import { createServer } from '../src/server.js';
import * as store from '../src/store.js';
import { freshHome } from './helpers.js';

const home = freshHome(after);
const server = createServer();
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const { port } = server.address();
after(() => { server.closeAllConnections(); server.close(); });

const call = (method, path, { headers = {}, data } = {}) => new Promise((resolve, reject) => {
  const request = http.request({ host: '127.0.0.1', port, method, path, headers }, (response) => {
    let text = '';
    response.on('data', (d) => { text += d; if (path === '/events') { resolve({ status: response.statusCode, text }); request.destroy(); } });
    response.on('end', () => resolve({ status: response.statusCode, text, headers: response.headers }));
  });
  request.on('error', (error) => (path === '/events' ? null : reject(error)));
  request.end(data && JSON.stringify(data));
});
const token = (await call('GET', '/')).text.match(/swarm-token" content="([^"]+)/)[1];
const post = (path, data) => call('POST', path, { data, headers: { 'x-swarm-token': token } });
store.join({ room: 'web', name: 'Ann', session: 'a', cwd: process.cwd() });

test('it answers only to local names, and changes need the page token', async () => {
  assert.equal((await call('GET', '/', { headers: { host: 'evil.example' } })).status, 403);
  assert.equal((await call('GET', '/events', { headers: { host: 'evil.example' } })).status, 403);
  assert.equal((await call('POST', '/say', { data: { room: 'web', text: 'x' } })).status, 403);
  assert.equal((await call('GET', '/../store.js')).status, 404);
  assert.equal((await call('GET', '/constructor')).status, 404);
  assert.match((await call('GET', '/')).headers['content-security-policy'], /default-src 'none'/);
});

test('the human writes, is marked as human, and wakes an idle session', async () => {
  assert.equal((await post('/say', { room: 'web', text: 'hello' })).status, 200);
  const [entry] = store.unread(store.memberNamed('Ann'));
  assert.equal(entry.human, true);
  assert.equal(store.isWorthWaking(entry, { name: 'Ann' }), true);
});

test('the human can free a claim, and its holder is told', async () => {
  const { key } = store.claim({ room: 'web', from: 'Ann', what: 'a.js', cwd: process.cwd() });
  assert.equal((await post('/release', { key })).status, 200);
  assert.equal(store.claims().length, 0);
  assert.equal(store.take('Ann').at(-1).kind, 'release');
});

test('mistakes come back as readable text', async () => {
  assert.deepEqual([(await post('/say', { room: 'web', text: ' ' })).status, (await post('/say', { room: 'web', text: ' ' })).text], [400, 'The message is empty.']);
  assert.equal((await post('/name', { name: 'Ann' })).status, 400);
});

test('the page is sent the current state', async () => {
  const { text } = await call('GET', '/events');
  const state = JSON.parse(text.match(/^data: (.*)$/m)[1]);
  assert.deepEqual(state.members.map((m) => m.name), ['Ann']);
  assert.ok(!text.includes('"session"'));
});

test('files come only from the work of a room, only to this page, and in parts when a player asks', async () => {
  const [video, other] = ['clip.mp4', 'other.mp4'].map((f) => path.join(home, f));
  fs.writeFileSync(video, '0123456789'); fs.writeFileSync(other, 'not named');
  store.join({ room: 'web', name: 'Vid', session: 'v', cwd: home });
  const { files: [named] } = store.say({ room: 'web', from: 'Vid', text: 'The clip is ready: clip.mp4' });
  const get = (key, headers) => call('GET', `/file?room=web&key=${encodeURIComponent(key)}`, { headers });
  const whole = await get(named.key);
  assert.deepEqual([whole.status, whole.text, whole.headers['content-type'], whole.headers['accept-ranges']], [200, '0123456789', 'video/mp4', 'bytes']);
  const part = await get(named.key, { range: 'bytes=2-4' });
  assert.deepEqual([part.status, part.text, part.headers['content-range']], [206, '234', 'bytes 2-4/10']);
  assert.equal((await get(named.key, { range: 'bytes=-3' })).text, '789');
  assert.equal((await get(named.key, { range: 'bytes=20-' })).status, 416);
  assert.equal((await get(store.canonical(other))).status, 404);
  assert.equal((await get(named.key, { 'sec-fetch-site': 'cross-site' })).status, 404);
});

test('the button on the page gets the address of a page that really answers', async () => {
  const folder = path.join(home, 'site');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'index.html'), '<h1>Namaste</h1>');
  const { room } = store.createSwarm({ ais: ['claude'], folder, text: 'A page', size: 1, limit: 1 });
  store.updateSwarm(room, () => ({ running: false }));
  const { url } = JSON.parse((await post('/open', { room, file: 'index.html' })).text);
  assert.match(await (await fetch(url)).text(), /Namaste/);
  const wrong = await post('/open', { room, file: 'nope.html' });
  assert.equal(wrong.status, 400);
  assert.match(wrong.text, /no page nope\.html/);
});
