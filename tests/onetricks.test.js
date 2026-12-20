'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { firstPlayer, parsePath, getBuild } = require('../app/onetricks');
const rank = '<table><tr><td>1</td><td><a href="/players/abc_123#Ahri">Player</a></td></tr></table>';
const item = name => '<div style="background-image:url(https://assets.onetricks.net/sprite/item0.webp)" data-tooltip-html="&lt;small&gt;&lt;b&gt;' + name + '&lt;/b&gt;&lt;/small&gt;"></div>';
const page = '<li role="tab" aria-selected="true">Rank: 1 Ahri 100 Games</li><h2>Starting Items</h2>' +
  '<h2>Build Path</h2><div class="build-divider-gap"><div><div>' + item('A') + item('B') + item('C') +
  '</div><button>' + item('Alternative') + '</button></div><div><div>' + item('D') + item('E') + item('F') +
  '</div><div>' + item('Other') + '</div></div></div><h2>Popular Items</h2>';
const names = new Map('A B C D E F Alternative Other'.split(' ').map((n, i) => [n.toLowerCase(), String(i + 1)]));

test('only accepts rank 1 for the requested champion', () => {
  assert.equal(firstPlayer(rank, 'Ahri'), 'https://www.onetricks.gg/players/abc_123#Ahri');
  assert.equal(firstPlayer(rank, 'Zyra'), null);
  assert.equal(firstPlayer(rank.replace('<td>1</td>', '<td>2</td>'), 'Ahri'), null);
});
test('reads the main path without alternative branches', () => {
  assert.deepEqual(parsePath(page, names), ['1', '2', '3', '4', '5', '6']);
  assert.deepEqual(parsePath('<h2>Build Path</h2>', names), []);
});
test('loads and caches a matching profile, then respects rate limits', async () => {
  const calls = [];
  global.fetch = async url => {
    calls.push(url);
    if (url.includes('/ranking/')) return new Response(rank);
    if (url.includes('/players/')) return new Response(page);
    if (url.includes('/item.json')) return new Response(JSON.stringify({ data: Object.fromEntries([...names].map(([name, id]) => [id, { name }])) }));
    return new Response('', { status: 404 });
  };
  const result = await getBuild('Ahri', '99.1.1');
  assert.equal(result.ok, true);
  assert.equal(result.source, 'OneTricks');
  assert.deepEqual(result.items.map(x => x.id), ['1', '2', '3', '4', '5', '6']);
  const n = calls.length;
  assert.equal((await getBuild('Ahri', '99.1.1')).ok, true);
  assert.equal(calls.length, n);
  let limited = 0;
  global.fetch = async () => { limited++; return new Response('', { status: 429 }); };
  assert.equal((await getBuild('Zyra', '99.1.1')).ok, false);
  assert.equal((await getBuild('LeeSin', '99.1.1')).ok, false);
  assert.equal(limited, 1);
});
