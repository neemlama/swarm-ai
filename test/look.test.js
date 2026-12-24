import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { look } from '../src/look.js';
import { freshHome } from './helpers.js';

const home = freshHome(after);
const folder = path.join(home, 'project');
fs.mkdirSync(folder);
fs.writeFileSync(path.join(folder, 'short.html'), '<!DOCTYPE html><h1>Short</h1>');
fs.writeFileSync(path.join(folder, 'long page.html'), '<!DOCTYPE html><html style="scroll-behavior:smooth"><div style="height:2000px">Top</div><h2 id="end">End</h2>');
fs.writeFileSync(path.join(folder, 'tall.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 2400" width="1600" height="2400"><rect width="1600" height="2400" fill="red"/></svg>');
const height = (file) => fs.readFileSync(file).readUInt32BE(20);

test('only pages inside the project can be looked at', async () => {
  for (const [what, why] of [[undefined, /Which page/], ['none.html', /no web page/], ['../short.html', /Only pages in the project/], ['notes.txt', /no web page/]]) await assert.rejects(look({ what, folder, room: 'r' }), why);
});

test('a page is photographed as long as it is, and one part on its own', async (t) => {
  let short;
  try { short = await look({ what: 'short.html', folder, room: 'r' }); } catch (error) { if (/No Chrome/.test(error.message)) return t.skip(error.message); throw error; }
  const [long, part, drawing] = await Promise.all(['long page.html', 'long page.html#end', 'tall.svg'].map((what) => look({ what, folder, room: 'r' })));
  assert.deepEqual([short, long, part, drawing].map(height), [848, 2496, 848, 848], 'a drawing is shown whole, on one screen');
  assert.deepEqual([short, part].map((f) => path.basename(f)), ['short-1.png', 'long-page-end-1.png']);
});
