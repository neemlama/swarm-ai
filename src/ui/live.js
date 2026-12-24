// Connects the page to the Swarm AI running on this computer.
import { mount } from './app.js';

const token = document.querySelector('meta[name=swarm-token]').content;

async function post(path, data) {
  let response;
  try {
    response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-swarm-token': token }, body: JSON.stringify(data) });
  } catch { throw new Error('Swarm AI is not running. Start it again with: swarm open'); }
  if (!response.ok) throw new Error(await response.text());
  return response.json();
}

// The address can name a swarm, as in /#my-site. It is used once, so that a reload keeps what is open by then.
function named() {
  let room = '';
  try { room = decodeURIComponent(location.hash.slice(1)); } catch { /* not a name */ }
  if (room) history.replaceState(null, '', '/');
  return room;
}
const first = named();
if (first) localStorage.setItem('swarm.room', first);

const page = mount(document.getElementById('app'), {
  say: (message) => post('/say', message),
  swarm: (wish) => post('/swarm', wish),
  pause: (room) => post('/pause', { room }),
  limit: (room, limit) => post('/limit', { room, limit }),
  note: (note) => post('/note', note),
  open: (room, file) => post('/open', { room, file }),
  stop: (room, url) => post('/stop', { room, url }),
  release: (key) => post('/release', { key }),
  code: async (room, id) => {
    const response = await fetch(`/code?room=${encodeURIComponent(room)}&id=${id}`);
    if (!response.ok) throw new Error('The code could not be opened. Is Swarm AI still running?');
    return response.json();
  },
  rename: (name) => post('/name', { name }),
  file: (room, key, version = 0) => `/file?room=${encodeURIComponent(room)}&key=${encodeURIComponent(key)}&v=${version}`,
  text: async (room, key) => {
    const response = await fetch(`/file?room=${encodeURIComponent(room)}&key=${encodeURIComponent(key)}`);
    if (!response.ok) throw new Error('The file could not be opened. Is Swarm AI still running?');
    return response.json();
  },
});

addEventListener('hashchange', () => { const room = named(); if (room) page.enter(room); });

let boot;
const events = new EventSource('/events');
events.onmessage = ({ data }) => {
  const state = JSON.parse(data);
  if (boot && boot !== state.boot) return location.reload(); // Swarm AI was restarted, so this page's token is old
  boot = state.boot;
  page.update(state);
  page.connected(true);
};
events.onerror = () => page.connected(false);
