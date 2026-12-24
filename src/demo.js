// A sample swarm that costs nothing: no AI runs. It writes a real room, board, files and pictures, step by step, into a
// folder of its own, so the page shows exactly what it would show for a real swarm.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SAMPLE = new URL('./sample/', import.meta.url);
const BRAND = `# Brand
Teal #145c60, cream #f4eee2, sand #e8b878.
Short sentences. No exclamation marks.
`;
const SCRIPT = `# Teaser, 6 seconds, vertical

0.0 to 2.0   Your product. 30 seconds. No camera needed.
2.0 to 4.5   Your name goes here. (a drinks can turns slowly)
4.5 to 6.0   Comment REEL and see yours first.
`;
const SCENES = `// Three scenes. Each one draws itself for a moment t, in seconds.
import { can, ease, words } from './draw.js';

const LOOK = { body: '#be2622', band: '#c42c28', ink: '#fafafa', wall: '#f0ece4' };

export const scenes = [
  { from: 0, to: 2, draw(page, t) {
    words(page, ['Your product.', '30 seconds.', 'No camera needed.'], { t, stagger: 0.32 });
  } },
  { from: 2, to: 4.5, draw(page, t) {
    page.fill(LOOK.wall);
    can(page, { ...LOOK, label: 'YOUR BRAND', turn: t * 0.34, rise: ease(t / 0.6) });
    words(page, ['Your name goes here'], { t, y: 172 });
  } },
  { from: 4.5, to: 6, draw(page, t) {
    page.fill('#143c40');
    words(page, ['Comment REEL', 'and see yours first.'], { t, colour: '#faf7f0' });
  } },
];
`;
const SCENES_NEW = SCENES.replace("{ body: '#be2622', band: '#c42c28', ink: '#fafafa', wall: '#f0ece4' }", "{ body: '#145c60', band: '#f4eee2', ink: '#143c40', wall: '#e8b878' }");
const RENDER = `// Draws every frame and hands it straight to ffmpeg, so no pictures pile up on the disk.
import { spawn } from 'node:child_process';
import { page } from './draw.js';
import { scenes } from './scenes.js';

const FPS = 25;
const ffmpeg = spawn('ffmpeg', ['-y', '-f', 'image2pipe', '-framerate', FPS, '-i', '-',
  '-c:v', 'libx264', '-crf', '25', '-pix_fmt', 'yuv420p', 'reel.mp4']);

for (let frame = 0; frame < 6 * FPS; frame++) {
  const t = frame / FPS;
  const scene = scenes.find((s) => t < s.to);
  scene.draw(page, t - scene.from);
  if (!ffmpeg.stdin.write(page.png())) await new Promise((next) => ffmpeg.stdin.once('drain', next));
}
ffmpeg.stdin.end();
`;
const POST = `Your product, 30 seconds, no camera needed.
We put your name on it and send you the finished reel.

Comment REEL and see yours first.
`;

/** The story, as [seconds to wait, what happens]. */
function story({ store, room, folder }) {
  const key = (name) => `${name}@${room}`.toLowerCase();
  const human = store.humanName();
  const ids = {};
  const write = (file, text) => () => fs.writeFileSync(path.join(folder, file), text);
  const bring = (file) => () => fs.copyFileSync(new URL(file, SAMPLE), path.join(folder, file));
  const say = (name, from, text, more = {}) => () => { ids[name] = store.say({ room, from: key(from), text, ...more, ...(more.re && { re: ids[more.re] }) }).id; };
  const note = (about, text, kind) => () => store.note({ room, from: key('Head'), about, text, kind });
  /** Starts or stops an agent. As in a real swarm, one that starts reads what has come in for it first. */
  const doing = (name, what) => () => { if (what) store.take(key(name)); store.touch(store.memberNamed(key(name)), { busy: Boolean(what), doing: what }); };
  const hire = (name, task, brief, files, ai) => () => { store.hire({ from: key('Head'), name, task, brief, files, ai }); doing(name, 'reading its job')(); };
  const claim = (name, what) => () => store.claim({ room, from: key(name), what, cwd: folder });
  const release = (name, what) => () => store.release({ from: key(name), what, cwd: folder });
  const used = (name, cost, fresh, cached, out) => () => store.updateSwarm(room, (s) => ({ spent: Math.round((s.spent + cost) * 1e4) / 1e4, agents: { ...s.agents, [name]: { ...s.agents[name], started: true, cost: s.agents[name].cost + cost, tokens: { in: s.agents[name].tokens.in + fresh, cached: s.agents[name].tokens.cached + cached, out: s.agents[name].tokens.out + out } } } }));
  const HEAVY = 'heavy job';
  return [
    [1.5, doing('Head', 'reading your request')],
    [2, doing('Head', 'reading brand.md')],
    [2, note('Format', 'Vertical, 9 by 16, 6 seconds.', 'decision')],
    [1.2, note('Brands', 'No real brands. Every product says YOUR BRAND.', 'decision')],
    [1.2, note('Colours', 'Teal #145c60, cream #f4eee2, sand #e8b878, from brand.md.', 'fact')],
    [1.6, say('plan', 'Head', 'Plan: Script writes it, Scenes draws it, Render makes the video, and Post writes the caption.', { to: [human] })],
    [2, hire('Script', 'Write a six second script in three parts', 'Write script.md. Three parts: what they get, their name on it, what to do next.\nEnd by asking people to comment REEL. Give the times in seconds.', ['script.md'], 'gemini')],
    [1.4, hire('Scenes', 'Draw the three scenes and show them as stills', 'Write scenes.js. Wait for the script from Script, then draw one scene for each part.\nMake one picture with a still of each scene, look at it yourself, and hand it to me.', ['scenes.js'], 'claude')],
    [1.4, hire('Render', 'Turn the approved scenes into a video', 'Write render.mjs. Draw 25 frames a second and send them to ffmpeg.\nRender only after I approve the stills. Claim the heavy job first.', ['render.mjs'], 'claude')],
    [1.4, hire('Post', 'Write the text for the post', 'Write post.md: at most three short lines, in the tone of brand.md, and the same ending as the video.', ['post.md'], 'free')],
    [0.8, used('Head', 0.061, 9800, 43000, 1700)], [0.2, doing('Head', null)],
    [1, doing('Script', 'editing script.md')], [0.6, doing('Render', 'editing render.mjs')], [0.6, doing('Post', 'reading brand.md')], [0.4, doing('Scenes', null)],
    [1.8, write('script.md', SCRIPT)],
    [1.4, say('script', 'Script', 'The script is ready: three parts, six seconds.', { to: ['Head', 'Scenes', 'Post'], type: 'handoff' })],
    [0.5, used('Script', 0, 6200, 21000, 380)], [0.2, doing('Script', null)],
    [0.8, doing('Scenes', 'editing scenes.js')], [0.6, doing('Post', 'editing post.md')], [0.6, doing('Head', 'reading script.md')],
    [1.8, say('okScript', 'Head', 'Approved. Short and clear.', { re: 'script', type: 'approval' })],
    [0.4, doing('Head', null)],
    [1.6, write('scenes.js', SCENES)], [0.4, claim('Scenes', HEAVY)], [0.3, doing('Scenes', 'running node')],
    [1.2, write('render.mjs', RENDER)],
    [1, say('ready', 'Render', 'render.mjs is ready. I start as soon as the stills are approved.', { to: ['Head'], type: 'handoff' })],
    [0.6, claim('Render', HEAVY)], [0.2, doing('Render', null)],
    [1.8, bring('stills-1.png')],
    [1, say('stills', 'Scenes', 'First stills, one per scene: stills-1.png', { to: ['Head'], type: 'handoff' })],
    [0.6, release('Scenes', HEAVY)], [0.4, used('Scenes', 0.013, 8100, 52000, 2600)], [0.2, doing('Scenes', null)],
    [0.6, doing('Head', 'looking at stills-1.png')],
    [2.6, say('red', 'Head', 'That red can looks like a known brand. Use our own colours from the board.', { re: 'stills', type: 'critique' })],
    [0.4, doing('Head', null)], [0.6, doing('Scenes', 'editing scenes.js')],
    [1.4, write('post.md', POST)],
    [1, say('post', 'Post', 'The caption is written, with the same ending as the video.', { to: ['Head'], type: 'handoff' })],
    [0.4, used('Post', 0, 7700, 18000, 520)], [0.2, doing('Post', null)],
    [1.2, write('scenes.js', SCENES_NEW)], [0.6, bring('stills-2.png')],
    [1.2, say('stills2', 'Scenes', 'The can is teal and cream now: stills-2.png', { to: ['Head', 'Render'], type: 'handoff' })],
    [0.4, used('Scenes', 0.006, 3900, 47000, 900)], [0.2, doing('Scenes', null)],
    [0.6, doing('Head', 'looking at stills-2.png')],
    [2.4, say('okStills', 'Head', 'Approved. Render, you can start.', { re: 'stills2', type: 'approval', to: ['Scenes', 'Render'] })],
    [0.4, doing('Head', 'reading post.md')], [0.4, claim('Render', HEAVY)], [0.4, doing('Render', 'running ffmpeg')],
    [1.8, say('okPost', 'Head', 'Approved. It sounds like the brand.', { re: 'post', type: 'approval' })],
    [0.3, doing('Head', null)],
    [3.4, bring('reel.mp4')],
    [1, say('video', 'Render', 'The teaser is ready: reel.mp4', { to: ['Head'], type: 'handoff', detail: '6 seconds, 9 by 16, 25 frames a second, 69 KB.\nMade with: node render.mjs' })],
    [0.5, release('Render', HEAVY)], [0.4, used('Render', 0.009, 6800, 39000, 1400)], [0.2, doing('Render', null)],
    [0.6, doing('Head', 'looking at reel.mp4')],
    [2.6, say('okVideo', 'Head', 'Approved. The can turns smoothly and the text is easy to read.', { re: 'video', type: 'approval' })],
    [1.6, say('done', 'Head', 'Your teaser is ready: reel.mp4. The caption is in post.md. Shall I make a Nepali version too?', { to: [human] })],
    [0.6, used('Head', 0.074, 7300, 104000, 2100)], [0.2, doing('Head', null)],
  ];
}

/** Opens the page on the sample. `speed` 0 plays it all at once, which is what tests and pictures use. */
export async function play({ port, browser, speed = 1 }) {
  const place = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-sample-'));
  process.env.SWARM_HOME = path.join(place, 'home');
  const store = await import('./store.js');
  const { serve } = await import('./server.js');
  const folder = path.join(place, 'teaser');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'brand.md'), BRAND);
  const { room } = store.createSwarm({ folder, text: 'Make a 6 second teaser that sells our 30 second reels to small shops. Vertical, and no real brands in it.', ais: ['claude', 'gemini', 'free'], lead: 'claude', size: 4, limit: 2, programs: 'node, ffmpeg' });
  store.updateSwarm(room, () => ({ keeper: process.pid }));
  store.touch(store.memberNamed(`head@${room}`), { keeper: process.pid });
  const opened = await serve({ port, browser, sample: true });
  (async () => {
    for (const [wait, act] of story({ store, room, folder })) {
      if (speed) await new Promise((done) => setTimeout(done, wait * 1000 / speed));
      try { act(); } catch (error) { console.error(error.message); }
    }
  })();
  const tidy = () => { try { fs.rmSync(place, { recursive: true, force: true, maxRetries: 3 }); } catch { /* the system clears its temporary folder itself */ } };
  process.once('exit', tidy);
  return `${opened}\nThis is a sample: no AI is running and nothing is spent.`;
}
