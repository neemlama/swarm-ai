// Shows a project folder as a website on this computer, so that a page an agent made can be opened with a click.
// Every folder gets an address of its own, apart from the page of Swarm AI, so nothing in it can reach the controls there.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import * as store from './store.js';

export const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', mjs: 'text/javascript; charset=utf-8', json: 'application/json', woff2: 'font/woff2', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/mp4', webm: 'video/webm', wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', flac: 'audio/flac', txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8' };

const refuse = (message) => { throw new store.Refusal(message); };

/** The file a web address stands for, or null. Hidden files such as .env are never shown, nor is anything outside the folder. */
function fileFor(folder, pathname) {
  let file;
  try { file = path.resolve(folder, `.${decodeURIComponent(pathname)}`); } catch { return null; }
  if (fs.statSync(file, { throwIfNoEntry: false })?.isDirectory()) file = path.join(file, 'index.html');
  try { file = fs.realpathSync(file); } catch { return null; }
  const inner = path.relative(fs.realpathSync(folder), file);
  return !inner || /^\.\.|(^|[\\/])\./.test(inner) || path.isAbsolute(inner) || !fs.statSync(file).isFile() ? null : file;
}

/** A server for one folder. `own` may answer some addresses itself, and says so by returning true. */
export function folderServer(folder, own = () => false) {
  return http.createServer((request, response) => {
    // Other websites cannot use a name of their own to read what is shown here.
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(request.headers.host ?? '')) return response.writeHead(403).end();
    const { pathname } = new URL(request.url, 'http://localhost');
    if (own(pathname, response, request)) return undefined;
    const file = ['GET', 'HEAD'].includes(request.method) && fileFor(folder, pathname);
    if (!file) return response.writeHead(404, { 'content-type': TYPES.txt }).end('There is no such file.');
    if (!pathname.endsWith('/') && path.basename(file) === 'index.html' && !pathname.endsWith('.html')) return response.writeHead(302, { location: `${pathname}/` }).end();
    response.writeHead(200, { 'content-type': TYPES[file.split('.').at(-1).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    return fs.createReadStream(file).on('error', () => response.destroy()).pipe(response);
  });
}

export const FIRST_PORT = 4750;
const sites = new Map(); // folder -> its port, for as long as Swarm AI is open

/** The address of a page in a team's folder. Starts showing the folder if nobody has yet. */
export async function siteFor(folder) {
  const key = store.canonical(folder);
  if (!sites.has(key)) sites.set(key, (async () => {
    for (let port = FIRST_PORT; port < FIRST_PORT + 60; port++) {
      const server = folderServer(folder);
      const free = await new Promise((done) => { server.once('error', () => done(false)); server.listen(port, '127.0.0.1', () => done(true)); });
      if (free) { server.unref(); return port; }
    }
    sites.delete(key);
    return refuse('No free port was found to show this folder on.');
  })());
  return sites.get(key);
}

/** "localhost/about.html" is about.html, and plain "localhost" the first page, for whoever says it that way. */
export const pageCalled = (name) => { const text = String(name ?? '').trim(); const rest = text.replace(/^(https?:\/\/)?(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i, ''); return rest === text ? text : rest || 'index.html'; };

export function pageIn(folder, name) {
  const inner = path.relative(folder, path.resolve(folder, String(name ?? '').replace(/^[\\/]+/, '')));
  if (!inner || inner.startsWith('..') || path.isAbsolute(inner) || !fileFor(folder, `/${inner.split(path.sep).map(encodeURIComponent).join('/')}`)) refuse(`There is no page ${name} in ${folder}.`);
  if (!/\.(html?|svg|pdf|png|jpe?g|webp|gif|mp4|webm|mp3|wav|txt|md)$/i.test(inner) && !fs.statSync(path.join(folder, inner)).isDirectory()) refuse(`${name} is not something a browser can show. Open a web page, a picture or a video.`);
  return inner.replaceAll('\\', '/');
}
export const linkTo = (port, inner) => `http://localhost:${port}/${inner.split('/').map(encodeURIComponent).join('/')}`;
