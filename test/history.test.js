import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { History } from '../src/history.js';
import { createServiceSchedule } from '../src/schedule.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-test-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fakeConsole = (id, values, synced = true) => ({ id, label: id === 'foh' ? 'FOH X32' : 'Monitor X32', info: { name: id }, synced, snapshot: () => ({ ...values }) });

test('a fader being dragged is logged once, from where it started to where it stopped', async () => {
  const h = new History({ dir: tmp(), settleMs: 50 });
  const names = p => (p === '/ch/13/config/name' ? 'Red' : undefined);
  const base = { console: 'foh', path: '/ch/13/mix/fader', kind: 'fader' };
  h.record({ ...base, from: 0.75, to: 0.7, at: Date.now() }, names);
  h.record({ ...base, from: 0.7, to: 0.6, at: Date.now() }, names);
  h.record({ ...base, from: 0.6, to: 0.5, at: Date.now() }, names);
  await sleep(120);
  const log = h.recent();
  assert.equal(log.length, 1);
  assert.equal(log[0].what, 'Ch 13 (Red) fader');
  assert.equal(log[0].from, '0 dB');
  assert.equal(log[0].to, '-10 dB');
});

test('a setting moved and put back is not logged', async () => {
  const h = new History({ dir: tmp(), settleMs: 50 });
  const base = { console: 'mon', path: '/ch/01/mix/on', kind: 'on' };
  h.record({ ...base, from: 1, to: 0, at: Date.now() });
  h.record({ ...base, from: 0, to: 1, at: Date.now() });
  await sleep(120);
  assert.equal(h.recent().length, 0);
});

test('snapshots, offline changes and the weekly summary', () => {
  const h = new History({ dir: tmp() });
  const week1 = { '/ch/23/config/name': 'Bass', '/headamp/022/gain': 0.5, '/ch/13/mix/05/level': 0.5, '/ch/13/config/name': 'Red', '/bus/05/config/name': 'Red IEM' };
  const week2 = { ...week1, '/headamp/022/gain': 0.5 + 4 / 72, '/ch/13/mix/05/level': 0.5 + 0.075 };

  const a = h.snapshot('after-service', [fakeConsole('foh', week1), fakeConsole('mon', week1, false)]);
  const startup = h.snapshot('startup', [fakeConsole('foh', week2), fakeConsole('mon', week2, false)]);
  const offline = h.recordOfflineChanges(startup);
  assert.equal(offline.length, 2, 'two settings changed while the bridge was off');
  assert.ok(h.recent().every(c => c.source === 'changed while the bridge was off'));

  h.snapshot('after-service', [fakeConsole('foh', week2), fakeConsole('mon', week2, false)]);
  const s = h.weeklySummary();
  assert.equal(s.changes, 2);
  assert.match(s.text, /## Preamp gain and 48V/);
  assert.match(s.text, /Ch 23 \(Bass\) preamp gain, \+24 dB → \+28 dB/);
  assert.match(s.text, /Ch 13 \(Red\) send to bus 5 \(Red IEM\)/);
  assert.ok(fs.existsSync(s.file));
  assert.ok(a.name.endsWith('_after-service.json'));
});

test('the Sunday snapshot runs once between 1:05 and 1:15 pm, unless one was taken by hand', () => {
  const taken = [];
  let names = [];
  let clock = new Date(2026, 11, 20, 12, 50); // Sunday 20 Dec 2026, 12:50 local
  const schedule = createServiceSchedule({
    snapshots: () => names,
    take: () => {
      taken.push(new Date(clock));
      names = [...names, `${clock.toISOString().replace(/[:.]/g, '-')}_after-service.json`];
    },
    now: () => clock
  });
  for (let i = 0; i < 60; i++) {
    schedule.tick();
    clock = new Date(clock.getTime() + 60000);
  }
  assert.equal(taken.length, 1);
  const t = taken[0];
  assert.equal(t.getHours(), 13);
  assert.ok(t.getMinutes() >= 5 && t.getMinutes() <= 15, `taken at 1:${t.getMinutes()}`);

  // Next Sunday someone takes one by hand at 12:58: the schedule skips that day.
  clock = new Date(2026, 11, 27, 12, 58);
  names = [...names, `${clock.toISOString().replace(/[:.]/g, '-')}_after-service.json`];
  for (let i = 0; i < 40; i++) {
    schedule.tick();
    clock = new Date(clock.getTime() + 60000);
  }
  assert.equal(taken.length, 1);

  // A Monday never triggers it.
  clock = new Date(2026, 11, 21, 13, 10);
  assert.equal(schedule.tick(), false);
});
