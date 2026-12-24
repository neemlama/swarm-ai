import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { parse } from '../src/act.js';
import { faults, runCheck } from '../src/check.js';
import { linkTo, pageIn, siteFor } from '../src/site.js';
import * as store from '../src/store.js';
import { supervise } from '../src/swarm.js';
import { freshHome } from './helpers.js';

freshHome(after);
const newFolder = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-act-')); after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 })); return dir; };
const until = async (check) => { for (let i = 0; i < 150; i++) { if (check()) return true; await new Promise((d) => setTimeout(d, 20)); } return false; };
const said = (room) => store.readRoom(room).filter((e) => ['say', 'check'].includes(e.kind)).map((e) => `${e.from}>${e.to}${e.type ? ` ${e.type}` : ''}: ${e.text}`);
const human = () => store.humanName();

/** Stands in for the AIs. Each agent answers with the next text of its list, or does what the function there does. */
function pretend(script) {
  const log = [];
  const run = (job) => {
    const me = store.memberOf(job.session);
    if (/whether Head is needed at all/.test(job.prompt) && !script.gate) return { done: Promise.resolve({ cost: 0, text: '>> think' }), stop() {} };
    const turn = (/whether Head is needed at all/.test(job.prompt) ? script.gate : script[me.name]).shift() ?? '>> Head: nothing left';
    log.push({ name: me.name, ...job });
    return { done: Promise.resolve().then(() => (typeof turn === 'function' ? turn(me) : turn)).then((out) => ({ cost: 0.01, ...(typeof out === 'string' ? { text: out } : out) })), stop() {} };
  };
  return { run, log, names: () => log.map((l) => l.name) };
}
const edit = (me, folder, name, text) => { store.beforeEdit({ name: me.key, file: path.join(folder, name), cwd: folder }); fs.writeFileSync(path.join(folder, name), text); };

test('last words are read as orders, however an AI dresses them up', () => {
  const acts = parse(`I will plan first.
>> decision Colours: cream #fff8ec, navy
>> hire "Page" strong (index.html, style.css): Build the page
What to build.
- done when it opens
>> hire Review after Page, Words on gemini: Try it
>> **Page critique 12: The header covers the title**
>> Page approval #14
>> Words, Page: Use rupees: 200, not $2
>> open demo/index.html
>> think
>> decision prices look like Rs 150: no dots`);
  assert.deepEqual(acts.map((a) => a.does), ['note', 'hire', 'hire', 'say', 'say', 'say', 'open', 'think', 'note']);
  assert.deepEqual([acts[8].about, acts[8].text], ['prices look like Rs 150', 'no dots']);
  assert.equal(parse('>> decision Mobile first layout everywhere')[0].about, 'Mobile first layout');
  assert.deepEqual([acts[0].about, acts[0].kind, acts[0].text], ['Colours', 'decision', 'cream #fff8ec, navy']);
  assert.deepEqual([acts[1].name, acts[1].level, acts[1].files, acts[1].text, acts[1].more], ['Page', 'strong', ['index.html', 'style.css'], 'Build the page', 'What to build.\n- done when it opens']);
  assert.deepEqual([acts[2].name, acts[2].after, acts[2].ai], ['Review', ['Page', 'Words'], 'gemini']);
  assert.deepEqual([acts[3].to, acts[3].type, acts[3].re, acts[3].text], [['Page'], 'critique', 12, 'The header covers the title']);
  assert.deepEqual([acts[4].type, acts[4].re, acts[4].text], ['approval', 14, 'Approved.']);
  assert.deepEqual([acts[5].to, acts[5].text], [['Words', 'Page'], 'Use rupees: 200, not $2']);
  assert.equal(acts[6].file, 'demo/index.html');
  assert.deepEqual(parse('Nothing special, a >> b and no orders.'), []);
});

test('Head plans once and is called once more when all have handed over; Review starts by itself after Page', async () => {
  const folder = newFolder();
  const fake = pretend({
    Head: [`>> decision Colours: navy\n>> hire Words (content.md): Write the words\n>> hire Page (index.html): Build the page\n>> hire Review after Page: Try it\n>> ${human()}: Three agents are on it.`,
      `>> Words approval\n>> Page approval\n>> Review approval\n>> ${human()}: Your page is ready: index.html`],
    Words: [(me) => { edit(me, folder, 'content.md', 'Hello'); return '>> Head handoff: The words are ready'; }],
    Page: [(me) => { edit(me, folder, 'index.html', '<h1>Hello</h1>'); return '>> Head handoff: The page is ready'; }, '>> Review handoff: The title is bigger now'],
    Review: ['>> Page critique: The title is too small', '>> Head handoff: I tried it, and it is right'],
  });
  const { room } = store.createSwarm({ ais: ['claude'], folder, text: 'A page', size: 4, limit: 1 });
  const boss = supervise({ run: fake.run, every: 10 });
  assert.ok(await until(() => said(room).some((s) => /Your page is ready/.test(s))));
  boss.close();
  assert.deepEqual(fake.names().filter((n) => n === 'Head').length, 2);
  assert.ok(fake.names().indexOf('Review') > fake.names().indexOf('Page'));
  assert.equal(fake.names().at(-1), 'Head');
  assert.match(fake.log.at(-1).prompt, /The words are ready[\s\S]*The page is ready[\s\S]*it is right/);
  assert.ok(fake.log[0].lead && fake.log[0].level === 'head');
  assert.deepEqual(store.reviews(store.readRoom(room)).filter((r) => r.from !== 'Page').map((r) => r.state), ['approved', 'approved']);
});

test('what a program finds goes back to the agent, not to Head', async () => {
  const folder = newFolder();
  const fake = pretend({
    Head: ['>> hire Page (index.html): Build it', '>> Page approval'],
    Page: [(me) => { edit(me, folder, 'index.html', '<img src="hero.svg"><a href="#menu">Menu</a>'); return '>> Head handoff: All done'; },
      (me) => { edit(me, folder, 'index.html', '<h1 id="menu">Menu</h1><a href="#menu">Menu</a>'); return '>> Head handoff: Now it is'; }],
  });
  const { room } = store.createSwarm({ ais: ['claude'], folder, text: 'A page', size: 1, limit: 1 });
  const boss = supervise({ run: fake.run, every: 10 });
  assert.ok(await until(() => fake.log.length >= 4));
  boss.close();
  assert.deepEqual(fake.names(), ['Head', 'Page', 'Page', 'Head']);
  assert.match(fake.log[2].prompt, /index\.html a link goes to #menu, which is not on the page|index\.html uses hero\.svg, which does not exist/);
  assert.deepEqual(said(room).filter((s) => s.startsWith('Page')), ['Page>Head handoff: Now it is']);
});

test('the tests of the user decide: a failure goes to its author twice, then to Head', async () => {
  const folder = newFolder();
  const write = (n) => (me) => { edit(me, folder, 'fee.js', `// ${n}`); return `>> Head handoff: Try ${n}`; };
  const fake = pretend({ Head: ['>> hire Fees (fee.js): Add the fee', '>> Fees critique: Think again', '>> Fees approval'], Fees: [write(1), write(2), write(3), write(4)] });
  const results = [true, false, false, false, true];
  const check = () => ({ done: Promise.resolve(results.shift() ? { ok: true, text: '' } : { ok: false, text: 'fee.js: expected 5' }), stop() {} });
  const { room } = store.createSwarm({ ais: ['claude'], folder, text: 'A fee', size: 1, limit: 1, check: 'npm test' });
  const boss = supervise({ run: fake.run, check, every: 10 });
  assert.ok(await until(() => fake.log.length >= 7));
  boss.close();
  assert.deepEqual(fake.names(), ['Head', 'Fees', 'Fees', 'Fees', 'Head', 'Fees', 'Head']);
  assert.match(fake.log[2].prompt, /npm test failed[\s\S]*expected 5/);
  assert.match(fake.log[4].prompt, /Try 1[\s\S]*Try 3[\s\S]*npm test failed/);
  assert.match(fake.log[6].prompt, /npm test passed/);
});

test('small wishes are settled by a quick deputy, which calls Head itself for the rest', async () => {
  const folder = newFolder();
  const fake = pretend({
    Head: ['>> hire Page (index.html): Build it', `>> Page approval\n>> ${human()}: Ready`, '>> Page: Make the title bigger', `>> Page approval\n>> ${human()}: The title is bigger`, '>> think', `>> ${human()}: That needs a new plan`],
    Page: [(me) => { edit(me, folder, 'index.html', '<h1>Hi</h1>'); return '>> Head handoff: Built'; }, '>> Head handoff: Bigger'],
  });
  const { room } = store.createSwarm({ ais: ['claude'], folder, text: 'A page', size: 1, limit: 1 });
  const boss = supervise({ run: fake.run, every: 10 });
  assert.ok(await until(() => said(room).some((s) => /Ready$/.test(s)) && !boss.working()));
  store.speak({ room, text: 'Bigger title please' });
  assert.ok(await until(() => said(room).some((s) => /title is bigger/.test(s)) && !boss.working()));
  store.speak({ room, text: 'Now make it an app' });
  assert.ok(await until(() => said(room).some((s) => /new plan/.test(s))));
  boss.close();
  assert.deepEqual(fake.log.filter((l) => l.name === 'Head').map((l) => l.level), ['head', 'head', 'quick', 'quick', 'quick', 'head']);
});

test('hiring somebody who is already there only gives them more work, and needs no real Head', async () => {
  const folder = newFolder();
  const fake = pretend({
    Head: ['>> hire Page (index.html): Build it', `>> Page approval\n>> ${human()}: Ready`, `>> hire page (index.html): Make the title bigger\n>> ${human()}: Page is on it`, `>> Page approval\n>> ${human()}: The title is bigger`],
    Page: [(me) => { edit(me, folder, 'index.html', '<h1>Hi</h1>'); return '>> Head handoff: Built'; }, '>> Head handoff: Bigger'],
  });
  const { room } = store.createSwarm({ ais: ['claude'], folder, text: 'A page', size: 1, limit: 1 });
  const boss = supervise({ run: fake.run, every: 10 });
  assert.ok(await until(() => said(room).some((s) => /Ready$/.test(s)) && !boss.working()));
  store.speak({ room, text: 'Bigger title please' });
  assert.ok(await until(() => said(room).some((s) => /title is bigger/.test(s)) && !boss.working()));
  boss.close();
  assert.deepEqual(Object.keys(store.swarmOf(room).agents), ['Head', 'Page']);
  assert.deepEqual(fake.log.filter((l) => l.name === 'Head').map((l) => l.level).slice(-2), ['quick', 'quick']);
  assert.match(fake.log.findLast((l) => l.name === 'Page').prompt, /Make the title bigger[\s\S]*Files: index\.html/);
});

test('a greeting is answered without any AI, and what comes after it starts as always', async () => {
  const fake = pretend({ Head: ['>> hire Page: Build it'], Page: ['>> Head handoff: Built'] });
  const { room } = store.createSwarm({ ais: ['claude'], folder: newFolder(), text: 'Hello!', size: 1, limit: 1 });
  const jobs = [];
  const boss = supervise({ run: (job, ...rest) => { jobs.push(job); return fake.run(job, ...rest); }, every: 10 });
  assert.ok(await until(() => said(room).some((s) => /What would you like/.test(s))));
  store.speak({ room, text: 'hi there' });
  assert.ok(await until(() => said(room).filter((s) => /What would you like/.test(s)).length === 2));
  assert.deepEqual([jobs.length, store.swarmOf(room).spent], [0, 0]);
  store.speak({ room, text: 'hello, a page please' });
  assert.ok(await until(() => fake.log.some((l) => l.name === 'Page')));
  boss.close();
  assert.deepEqual([jobs[0].lead, jobs[0].first], [true, true]); // nothing was begun before, so there is nothing to resume
  assert.match(jobs[0].prompt, /a page please/);
});

test('an agent that began under older instructions begins afresh, with its job in hand', async () => {
  const folder = newFolder();
  const fake = pretend({ Head: ['>> hire Page: Build it', '>> Page approval'], Page: ['>> Head handoff: Built', `>> ${human()}: One`, `>> ${human()}: Two`] });
  const { room } = store.createSwarm({ ais: ['claude'], folder, text: 'A page', size: 1, limit: 1 });
  const boss = supervise({ run: fake.run, every: 10 });
  const page = () => fake.log.filter((l) => l.name === 'Page');
  assert.ok(await until(() => said(room).some((s) => /approval/.test(s)) && !boss.working()));
  store.speak({ room, text: 'how is it?', to: ['Page'] });
  assert.ok(await until(() => page().length === 2 && !boss.working()));
  store.updateSwarm(room, (s) => ({ agents: { ...s.agents, Page: { ...s.agents.Page, edition: undefined } } })); // as an earlier version left it
  store.speak({ room, text: 'open the page', to: ['Page'] });
  assert.ok(await until(() => page().length === 3 && !boss.working()));
  boss.close();
  const [one, two, three] = page();
  assert.deepEqual([one.first, two.first, three.first], [true, false, true]);
  assert.equal(two.session, one.session);
  assert.notEqual(three.session, one.session);
  assert.match(three.prompt, /You began a job earlier[\s\S]*Build it[\s\S]*open the page/);
});

test('an agent opens a page when the user asks, and only offers it otherwise', async () => {
  const folder = newFolder();
  fs.writeFileSync(path.join(folder, 'index.html'), '<h1>Hi</h1>');
  const opened = [];
  const fake = pretend({ Head: ['>> hire Page: Build it', '>> Page approval'], Page: ['>> open index.html\n>> Head handoff: Built', '>> open index.html', '>> open nope.html', `>> ${human()}: There is no such page`] });
  const { room } = store.createSwarm({ ais: ['claude'], folder, text: 'A page', size: 1, limit: 1 });
  const boss = supervise({ run: fake.run, every: 10, open: async (dir, file, show) => { const name = pageIn(dir, file); opened.push([name, show]); return { name, url: 'http://localhost:1/x' }; } });
  assert.ok(await until(() => fake.log.length >= 3 && !boss.working()));
  store.speak({ room, text: 'open the page', to: ['Page'] });
  assert.ok(await until(() => opened.length === 2 && !boss.working()));
  store.speak({ room, text: 'open the other', to: ['Page'] });
  assert.ok(await until(() => said(room).some((s) => /no such page/.test(s))));
  boss.close();
  assert.deepEqual(opened, [['index.html', false], ['index.html', true]]);
  assert.match(fake.log.at(-1).prompt, /There is no page nope\.html/);
});

test('whoever made a page is shown it once before handing it over', async () => {
  const folder = newFolder();
  const fake = pretend({ Head: ['>> hire Page: Build it', '>> Page approval'], Page: [(me) => { edit(me, folder, 'index.html', '<h1>Hi</h1>'); return '>> Head handoff: Built'; }, '>> Head handoff: Seen and right'] });
  const { room } = store.createSwarm({ ais: ['claude'], folder, text: 'A page', size: 1, limit: 1 });
  const boss = supervise({ run: fake.run, every: 10, photo: async ({ what }) => `C:/looks/${what}.png` });
  assert.ok(await until(() => fake.log.length >= 4));
  boss.close();
  assert.match(fake.log[2].prompt, /looks\/index\.html\.png/);
  assert.deepEqual(said(room).filter((s) => s.startsWith('Page')), ['Page>Head handoff: Seen and right']);
});

test('a team never falls silent: what an agent tells nobody is told for it', async () => {
  const own = pretend({ Head: ['>> hire Server: Fix it', '>> Server approval'], Server: ['>> Server handoff: Fixed, the tests pass'] });
  const one = store.createSwarm({ ais: ['claude'], folder: newFolder(), text: 'Fix it', size: 1, limit: 1 });
  let boss = supervise({ run: own.run, every: 10 });
  assert.ok(await until(() => said(one.room).at(-1) === `Head>${human()}: All parts are finished and approved.`));
  boss.close();
  assert.ok(said(one.room).includes('Server>Head handoff: Fixed, the tests pass'));

  const calm = pretend({ Head: ['>> hire Page: Build it\n>> hire Review after Page: Try it', `>> ${human()}: Ready`], Page: ['>> Head handoff: Built', '>> Review: Done as you said'], Review: ['>> Page critique: Too small'] });
  const two = store.createSwarm({ ais: ['claude'], folder: newFolder(), text: 'Build it', size: 2, limit: 1 });
  boss = supervise({ run: calm.run, every: 10 });
  assert.ok(await until(() => said(two.room).some((s) => /Ready$/.test(s))));
  boss.close();
  assert.ok(said(two.room).includes('Page>Review: Done as you said'));
});

test('a critique finds whoever made the file, and a strong agent is the choice of the human', async () => {
  const folder = newFolder();
  const fake = pretend({
    Head: ['>> hire Words strong (content.md): Write\n>> hire Page (index.html): Build\n>> hire Review after Words, Page: Try it', `>> ${human()}: Ready`],
    Words: [(me) => { edit(me, folder, 'content.md', 'Hi'); return '>> Head handoff: Written'; }, '>> Head handoff: Shorter now'],
    Page: [(me) => { edit(me, folder, 'index.html', '<h1>Hi</h1>'); return '>> Head handoff: Built'; }],
    Review: ['>> Author critique: content.md line 1 is too long', '>> Head handoff: Fine'],
  });
  const { room } = store.createSwarm({ ais: ['claude'], folder, text: 'A page', size: 3, limit: 1 });
  const boss = supervise({ run: fake.run, every: 10 });
  assert.ok(await until(() => said(room).some((s) => /Ready$/.test(s))));
  boss.close();
  assert.ok(said(room).includes('Review>Words critique: content.md line 1 is too long'), said(room).join('\n'));
  assert.ok(fake.log.every((j) => j.level !== 'strong'));
});

test('only real file names become files of an agent', () => {
  const [hire] = parse('>> hire Auth (td.server/src sign-in, token, src/env.js, my page.html): Fix it\nCarefully');
  assert.deepEqual(hire.files, ['src/env.js', 'my page.html']);
  assert.equal(hire.more, 'Where: td.server/src sign-in, token, src/env.js, my page.html\nCarefully');
});

test('agents cannot keep each other busy for ever', async () => {
  const folder = newFolder();
  const fake = pretend({
    Head: ['>> hire Page: Build it\n>> hire Review after Page: Try it', '>> Page approval'],
    Page: ['>> Head handoff: Built\n>> Head question: Is navy fine?\n>> Page: I will look again later', '>> Head handoff: Fixed one', '>> Head handoff: Fixed two\n>> Review: Thanks!'],
    Review: ['>> Page critique: One', '>> Head: Fine now', '>> nothing'],
  });
  const { room } = store.createSwarm({ ais: ['claude'], folder, text: 'A page', size: 2, limit: 1 });
  const boss = supervise({ run: fake.run, every: 10 });
  assert.ok(await until(() => said(room).some((s) => /Approved/.test(s))));
  boss.close();
  assert.deepEqual(fake.names(), ['Head', 'Page', 'Review', 'Page', 'Review', 'Head']);
  for (const text of ['Two', 'Three']) store.say({ room, from: `review@${room}`, to: ['Page'], type: 'critique', re: 6, text });
  const { perform } = await import('../src/act.js');
  await perform(parse('>> Page critique: Four'), { member: store.memberNamed(`review@${room}`) });
  assert.match(said(room).at(-1), /^Review>Head handoff: Still open after two rounds: Four/);
  await perform(parse('>> Head handoff: Review critique 7 (to Page): the header is too tall'), { member: store.memberNamed(`review@${room}`) });
  assert.match(said(room).at(-1), /Still open after two rounds: the header is too tall/);
});

test('Review waits for Page, even while Page itself waits for others', async () => {
  const folder = newFolder();
  const slow = (text) => () => new Promise((done) => setTimeout(() => done(text), 60));
  const fake = pretend({
    Head: ['>> hire Words: Write\n>> hire Page after Words: Build\n>> hire Review after Page: Try it', '>> Page approval'],
    Words: [slow('>> Head handoff: Written')], Page: [slow('>> Head handoff: Built\n>> Fixed: the header\n>> The hours too')], Review: [slow('>> all is well')],
  });
  const { room } = store.createSwarm({ ais: ['claude'], folder, text: 'A page', size: 3, limit: 1 });
  const boss = supervise({ run: fake.run, every: 10 });
  assert.ok(await until(() => fake.log.length === 5));
  boss.close();
  assert.deepEqual(fake.names(), ['Head', 'Words', 'Page', 'Review', 'Head']);
  assert.match(fake.log[4].prompt, /Page handoff: Built\n\s+Fixed: the header\n\s+The hours too/);
  assert.ok(said(room).includes('Review>Head handoff: all is well'));
});

test('a strong agent leaves small orders to its quick stand-in, which can call it', async () => {
  const folder = newFolder();
  const fake = pretend({
    Head: ['>> hire Page strong: Build it\n>> hire Review after Page: Try it', '>> Page approval\n>> Review approval', '>> nothing'],
    Page: ['>> Head handoff: Built', '>> Human: Done, it is blue', '>> think', '>> Human: A new mood for you'],
    Review: ['>> Head handoff: All is well'],
  });
  const { room } = store.createSwarm({ ais: ['claude'], folder, text: 'A page', size: 2, limit: 1, best: true });
  const boss = supervise({ run: fake.run, every: 10 });
  assert.ok(await until(() => said(room).some((s) => /Approved/.test(s))));
  const order = (text) => store.say({ room, from: store.humanName(), to: ['Page'], text, human: true });
  order('Make it blue');
  assert.ok(await until(() => said(room).some((s) => /it is blue/.test(s))));
  order('Give it a new mood');
  assert.ok(await until(() => said(room).some((s) => /new mood for you/.test(s))));
  boss.close();
  const page = fake.log.filter((j) => j.name === 'Page');
  assert.deepEqual(page.map((j) => j.level), ['strong', 'quick', 'quick', 'strong']);
  assert.ok(fake.log.find((j) => j.name === 'Review').looksOnly);
  assert.ok(!page[0].looksOnly);
});

test('a very small request never reaches the expensive Head', async () => {
  const folder = newFolder();
  const fake = pretend({ gate: ['>> hire Script (hi.js): Print hi\n>> Human: One agent writes it'], Head: [`>> Script approval\n>> ${human()}: hi.js is ready`], Script: ['>> Head handoff: hi.js prints hi'] });
  const { room } = store.createSwarm({ ais: ['claude'], folder, text: 'A script that prints hi', size: 3, limit: 1 });
  const boss = supervise({ run: fake.run, every: 10 });
  assert.ok(await until(() => said(room).some((s) => /is ready$/.test(s))));
  boss.close();
  assert.deepEqual(fake.log.map((l) => [l.name, l.level]), [['Head', 'quick'], ['Script', 'quick'], ['Head', 'quick']]);
  assert.match(fake.log[0].prompt, /In the folder now: nothing yet/);

  const bold = pretend({ gate: ['>> hire A: One half\n>> hire B: The other'], Head: ['>> hire A strong: One half\n>> hire B strong: The other'], A: ['>> Head handoff: done'], B: ['>> Head handoff: done'] });
  const second = store.createSwarm({ ais: ['claude'], folder: newFolder(), text: 'Two things', size: 3, limit: 1, best: true });
  const other = supervise({ run: bold.run, every: 10 });
  assert.ok(await until(() => bold.log.length >= 4));
  other.close();
  assert.deepEqual(bold.log.slice(0, 4).map((l) => [l.name, l.level]).sort(), [['A', 'strong'], ['B', 'quick'], ['Head', 'head'], ['Head', 'quick']]);
  assert.equal(said(second.room).filter((s) => / task/.test(s)).length, 2);
});

test('an agent whose head is full goes on in a fresh session that knows its job', async () => {
  const folder = newFolder();
  const fake = pretend({ Head: ['>> hire Page: Build it\nIn blue.', '>> Page critique: Make it green'], Page: [() => ({ text: '>> Head handoff: Built', size: 90_000 }), '>> Head handoff: Green'] });
  store.createSwarm({ ais: ['claude'], folder, text: 'A page', size: 1, limit: 1 });
  const boss = supervise({ run: fake.run, every: 10 });
  assert.ok(await until(() => fake.log.filter((l) => l.name === 'Page').length === 2));
  boss.close();
  const [one, two] = fake.log.filter((l) => l.name === 'Page');
  assert.ok(two.first && one.session !== two.session);
  assert.match(two.prompt, /In blue\.[\s\S]*Make it green/);
});

test('programs find broken files, and say nothing about good ones', async () => {
  const folder = newFolder();
  const files = { 'good.js': 'import a from "x";\nexport const b = await a;', 'bad.js': 'const a = ;', 'view.js': 'const v = <b>hi</b>;', 'good.json': '{"a":1}', 'bad.json': '{a:1}', 'good.css': 'a{background:url(pic.svg)}', 'pic.svg': '<svg/>',
    'good.html': '<a href="#x" id="x">x</a><a href="https://a.b/c.html">y</a><img src="pic.svg?v=1"><img src="{{logo}}"><script src="good.js">"<img src=no.png>"</script>', 'bad.html': '<link href="gone.css"><img src="later.png">' };
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(folder, name), text);
  const found = await faults(folder, Object.keys(files).map((f) => path.join(folder, f)), new Set([store.canonical(path.join(folder, 'later.png'))]));
  assert.deepEqual(found.map((f) => f.split(' ')[0]), ['bad.js', 'bad.json', 'bad.html']);
  assert.match(found[2], /uses gone\.css, which does not exist/);
});

test('a test command tells whether it passed, and keeps only the lines that matter', async () => {
  const folder = newFolder();
  fs.writeFileSync(path.join(folder, 't.js'), 'for (let i = 0; i < 500; i++) console.log("ok " + i); console.log("not ok: expected 5, actual 4"); process.exit(1)');
  const bad = await runCheck('node t.js', folder).done;
  assert.equal(bad.ok, false);
  assert.ok(/expected 5/.test(bad.text) && bad.text.length < 300);
  assert.equal((await runCheck('node --version', folder).done).ok, true);
});

test('a folder is shown on localhost without its hidden files or anything outside it', async () => {
  const folder = newFolder();
  fs.mkdirSync(path.join(folder, 'my docs'));
  for (const [name, text] of [['index.html', 'home'], ['.env', 'SECRET=1'], ['my docs/a b.html', 'inner']]) fs.writeFileSync(path.join(folder, name), text);
  const port = await siteFor(folder);
  const get = (where, headers) => fetch(`http://127.0.0.1:${port}${where}`, { headers }).then(async (r) => [r.status, await r.text()]);
  assert.deepEqual(await get('/'), [200, 'home']);
  assert.deepEqual(await fetch(linkTo(port, pageIn(folder, 'my docs/a b.html'))).then((r) => r.text()), 'inner');
  for (const bad of ['/.env', '/%2e%2e/x', '/..%2f..%2fx', '/none.html']) assert.equal((await get(bad))[0], 404);
  assert.throws(() => pageIn(folder, '../x.html'), store.Refusal);
  assert.throws(() => pageIn(folder, '.env'), store.Refusal);
  assert.equal(await siteFor(folder), port);
});
