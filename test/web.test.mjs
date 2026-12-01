import test from 'node:test';
import assert from 'node:assert';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const copy = path.join(mkdtempSync(path.join(os.tmpdir(), 'fls-')), 'worker.mjs');
writeFileSync(copy, readFileSync(new URL('../dist-web/worker.js', import.meta.url)));
const { default: worker } = await import(pathToFileURL(copy));
const calls = [];
let upstream = () => new Response('{"ok":{}}');
globalThis.fetch = async (url, options) => { calls.push({ url, options }); return upstream(); };
const get = (q, env = {}, headers = {}) => worker.fetch(new Request(`https://site.test${q}`, { headers }), env);
const live = '/api?TYPE=liveScoring&host=www47.myfantasyleague.com&season=2026&L=111&DETAILS=1&W=13';

test('serves the page with safety headers', async () => {
  for (const p of ['/', '/app.js', '/style.css', '/config.json']) assert.strictEqual((await get(p)).status, 200, p);
  assert.match(await (await get('/')).text(), /name="viewport"/);
  assert.match((await get('/')).headers.get('Content-Security-Policy'), /connect-src 'self'/);
  for (const p of ['/nope', '/__proto__', '/constructor']) assert.strictEqual((await get(p)).status, 404, p);
  assert.strictEqual((await worker.fetch(new Request('https://site.test/api', { method: 'POST' }))).status, 405);
});

test('relays only read requests to MyFantasyLeague', async () => {
  const before = calls.length;
  for (const bad of [
    live.replace('www47.myfantasyleague.com', 'evil.com'), live.replace('www47.myfantasyleague.com', 'www47.myfantasyleague.com.evil.com'),
    live.replace('www47.myfantasyleague.com', 'evil.com%2Fwww47.myfantasyleague.com'), live.replace('liveScoring', 'myleagues'),
    live.replace('liveScoring', 'toString'), live.replace('season=2026', 'season=2026/import'), live.replace('L=111', 'L=abc'),
  ]) assert.strictEqual((await get(bad)).status, 400, bad);
  assert.strictEqual(calls.length, before);
  await get(`${live}&APIKEY=sneaky&TYPE2=import&FRANCHISE=1`, {}, { 'X-MFL-Key': 'a&b=c' });
  assert.strictEqual(calls.at(-1).url, 'https://www47.myfantasyleague.com/2026/export?TYPE=liveScoring&JSON=1&W=13&DETAILS=1&L=111&APIKEY=a%26b%3Dc');
});

test('site key stays with the site league; one-league sites refuse others', async () => {
  const env = { MFL_LEAGUE_ID: '222', MFL_API_KEY: 'SECRET' };
  assert.strictEqual((await get(live, env)).status, 403);
  await get(live.replace('L=111', 'L=222'), env);
  assert.match(calls.at(-1).url, /APIKEY=SECRET/);
  await get(live.replace('L=111', 'L=333'), { MFL_API_KEY: 'SECRET' });
  assert.doesNotMatch(calls.at(-1).url, /APIKEY/);
  await get('/api?TYPE=players&host=api.myfantasyleague.com&season=2026', env);
  assert.doesNotMatch(calls.at(-1).url, /APIKEY|L=/);
  const config = await (await get('/config.json', env)).text();
  assert.strictEqual(config, '{"leagueId":"222","season":null}');
  for (const p of ['/', '/app.js']) assert.doesNotMatch(await (await get(p, env)).text(), /SECRET/);
});

test('reuses good replies, never errors, and passes rate limits on', async () => {
  const q = live.replace('L=111', 'L=444');
  upstream = () => new Response('{"version":"1.0","error":{"$t":"nope"}}');
  let n = calls.length; await get(q); await get(q); assert.strictEqual(calls.length, n + 2);
  upstream = () => new Response('slow down', { status: 429 });
  assert.strictEqual((await get(q)).status, 429);
  upstream = () => new Response('{"liveScoring":{}}');
  n = calls.length; await get(q); await get(q); assert.strictEqual(calls.length, n + 1);
  await get(q, {}, { 'X-MFL-Key': 'other' }); assert.strictEqual(calls.length, n + 2, 'cache is separate per key');
  upstream = () => { throw new Error('down'); };
  assert.strictEqual((await get(live.replace('L=111', 'L=555'))).status, 502);
});
