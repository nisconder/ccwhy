'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { findEntries } = require('../src/database.cjs');

function matches(query, files) {
  const entries = files.map((file, index) => ({ file, index }));
  return findEntries({ path: '/build/compile_commands.json', entries }, query, { cwd: '/work' })
    .entries.map(entry => entry.index);
}

test('exact paths prefer the working directory over the database and relocated suffixes', () => {
  const files = ['/other/src/q.c', '/build/src/q.c', '/work/src/q.c', '/work/src/q.c'];
  assert.deepEqual(matches('src/q.c', files), [2, 3]);
  assert.deepEqual(matches('src/q.c', files.slice(0, 2)), [1]);
  assert.deepEqual(matches('src/q.c', files.slice(0, 1)), [0]);
});

test('header inference only keeps the strongest group in database order', () => {
  const files = ['/work/src/other.cpp', '/work/src/q.h.in', '/lib/q.c', '/work/src/q.cpp', '/work/src/q.c'];
  assert.deepEqual(matches('src/q.h', files), [3, 4]);
  assert.deepEqual(matches('src/q.h', files.slice(0, 3)), [2]);
  assert.deepEqual(matches('src/q.h', files.slice(0, 2)), [0]);
  assert.deepEqual(matches('src/Q.h', files), [0, 3, 4]);
  assert.deepEqual(matches('C:/Src/Q.h', ['C:\\lib\\q.c', 'c:\\src\\q.cpp', 'C:\\SRC\\Q.c']), [1, 2]);
});
