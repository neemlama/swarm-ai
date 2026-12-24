// Lets an agent see a web page it made: one picture with the page on a wide screen and on a phone, side by side.
// It uses a browser that is already installed, without a window and with an empty profile of its own.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { locate } from './ais.js';
import { projectFor, runProject } from './dev.js';
import { folderServer, pageCalled, TYPES } from './site.js';
import * as store from './store.js';

const refuse = (message) => { throw new store.Refusal(message); };
const { env } = process;

function browser() {
  const places = {
    win32: [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean).flatMap((dir) => [path.join(dir, 'Microsoft/Edge/Application/msedge.exe'), path.join(dir, 'Google/Chrome/Application/chrome.exe')]),
    darwin: ['Google Chrome', 'Microsoft Edge', 'Chromium'].map((name) => `/Applications/${name}.app/Contents/MacOS/${name}`),
  }[process.platform] ?? ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge'].map((name) => locate(name)?.[0]);
  return places.find((file) => file && fs.existsSync(file));
}

const [WIDE, PHONE, TALL, GAP, ROWS] = [1280, 390, 800, 24, 3];

// Runs in the browser. The page is shown screen by screen, wide and as on a phone, each in a frame of the real size.
const SHEET = (page, part, wait = 0) => `<!DOCTYPE html><meta charset="utf-8"><style>body{margin:${GAP}px;display:grid;grid-template-columns:${WIDE}px ${PHONE}px;gap:${GAP}px;background:#777}iframe{width:100%;height:${TALL}px;border:0;background:#fff}</style>
<body><script>
const part = ${JSON.stringify(part)}, rows = part ? 1 : ${ROWS};
const all = [];
for (let row = 0; row < rows; row++) for (let side = 0; side < 2; side++) all.push(new Promise((done) => {
  const frame = document.body.appendChild(document.createElement('iframe'));
  frame.onload = async () => {
    await new Promise((later) => setTimeout(later, ${wait})); // a project first has to draw its page
    const { contentDocument: inside, contentWindow: view } = frame;
    inside.documentElement.style.scrollBehavior = 'auto';
    inside.querySelector('astro-dev-toolbar')?.remove(); // Astro's own, not part of the page
    const needed = Math.ceil((inside.documentElement.scrollHeight - 40) / ${TALL});
    if (part) inside.getElementById(part)?.scrollIntoView({ behavior: 'instant' });
    else if (row < needed) view.scrollTo({ top: row * ${TALL}, behavior: 'instant' });
    else frame.style.visibility = 'hidden';
    done(part ? 1 : needed);
  };
  // A drawing is shown whole, however large it is. A page is shown in its real size.
  if (${/\.svg$/i.test(page)}) frame.srcdoc = '<style>body{margin:0}img{display:block;width:100vw;height:100vh;object-fit:contain}</style><img src="' + ${JSON.stringify(page)} + '">';
  else frame.src = ${JSON.stringify(page)};
}));
Promise.all(all).then((needs) => fetch('/.rows/' + Math.max(1, Math.min(rows, Math.max(...needs)))));
</script>`;

/** Fetches something from the running project, so that its pages stand beside the sheet and can be scrolled by it. */
function passOn(port, request, response) {
  const own = `localhost:${port}`;
  const { origin, referer, ...headers } = request.headers;
  const onward = http.request({ host: '127.0.0.1', port, path: request.url, method: request.method, headers: { ...headers, host: own } }, (answer) => {
    const { 'x-frame-options': _, 'content-security-policy': __, location, ...rest } = answer.headers;
    response.writeHead(answer.statusCode, { ...rest, ...(location && { location: location.replace(`http://${own}`, '') }) });
    answer.pipe(response);
  });
  onward.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end(); });
  request.pipe(onward);
}

/** Shows the folder to the browser for as long as the picture takes, so that the page works as it would on the web. */
async function host(folder, sheet, port) {
  const seen = { rows: null };
  const server = folderServer(folder, (pathname, response, request) => {
    if (pathname === '/.sheet') return response.writeHead(200, { 'content-type': TYPES.html }).end(sheet);
    if (pathname.startsWith('/.rows/')) { seen.rows = Number(pathname.slice(7)); return response.end(); }
    if (port) { passOn(port, request, response); return true; }
    return false;
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { seen, url: `http://127.0.0.1:${server.address().port}/.sheet`, close: () => { server.closeAllConnections(); server.close(); } };
}

const LOOKS = /\.(html?|svg)$/i;

/** Whether somebody has taken a picture of this page since it last changed. */
export function isSeen(file, room) {
  const stem = path.basename(file).replace(LOOKS, '').replace(/[^\p{L}\p{N}]+/gu, '-');
  const dir = path.join(store.home(), 'looks', room);
  try { return fs.readdirSync(dir).some((f) => f.startsWith(`${stem}-`) && fs.statSync(path.join(dir, f)).mtimeMs >= fs.statSync(file).mtimeMs); } catch { return false; }
}

/** Takes the picture and returns where it is. `what` is a page in the folder; with #part it shows only that part, larger. */
export async function look({ what, folder, room }) {
  const [, name, part = ''] = /^([^#]+)#?(.*)$/.exec(what ?? '') ?? refuse('Which page? For example: swarm look index.html');
  const project = projectFor(folder, name);
  const inner = path.relative(folder, path.resolve(folder, pageCalled(name)));
  if (!project && (inner.startsWith('..') || path.isAbsolute(inner))) refuse('Only pages in the project folder can be looked at.');
  if (!project && (!LOOKS.test(inner) || !fs.existsSync(path.join(folder, inner)))) refuse(`There is no web page ${name} in ${folder}.`);
  const program = browser() ?? refuse('No Chrome, Edge or Chromium was found on this computer, so read the code instead.');
  const { port } = project ? await runProject(project) : {};
  const own = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-look-'));
  const shot = path.join(own, 'shot.png');
  const site = await host(folder, project ? SHEET(project.route, part, 700) : SHEET(`/${inner.split(path.sep).map(encodeURIComponent).join('/')}`, part), port);
  const take = (rows) => new Promise((done) => {
    const child = spawn(program, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--hide-scrollbars', '--force-device-scale-factor=1',
      `--user-data-dir=${path.join(own, 'profile')}`, `--window-size=${WIDE + PHONE + GAP * 3},${(TALL + GAP) * rows + GAP}`, `--virtual-time-budget=${project ? 9000 : 4000}`, `--screenshot=${shot}`, site.url], { stdio: 'ignore', windowsHide: true, timeout: project ? 60_000 : 40_000 });
    child.on('close', done);
    child.on('error', done);
  });
  try {
    const most = part ? 1 : ROWS;
    await take(most);
    if (site.seen.rows && site.seen.rows < most) await take(site.seen.rows); // a short page, so no empty space
    if (!fs.existsSync(shot)) refuse('The browser gave no picture. Try once more, or read the code instead.');
    const dir = path.join(store.home(), 'looks', room);
    fs.mkdirSync(dir, { recursive: true });
    const stem = [project && !LOOKS.test(name) ? name.replace(/^https?:\/\//, '') : path.basename(inner).replace(LOOKS, ''), part].map((w) => w.replace(/[^\p{L}\p{N}]+/gu, '-')).filter(Boolean).join('-');
    let n = 1;
    while (fs.existsSync(path.join(dir, `${stem}-${n}.png`))) n++;
    const picture = path.join(dir, `${stem}-${n}.png`);
    fs.copyFileSync(shot, picture);
    return picture;
  } finally {
    site.close();
    try { fs.rmSync(own, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* the browser may hold on to it a moment longer */ }
  }
}
