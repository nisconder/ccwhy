'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { explainFlags } = require('../src/flags.cjs');

const entry = { directory: '/work/build', file: '../src/app.cpp' };

function flags(...args) {
  return explainFlags({ ...entry, arguments: ['clang++', ...args] });
}

test('arguments are already decoded and take precedence over command', () => {
  const result = explainFlags({ ...entry, command: 'wrong', arguments: [
    '/usr/bin/ccache', 'aarch64-linux-gnu-g++-12', '-std=c++17', '-std=c++20',
    '-D', 'TITLE=$HOME once', '-DEMPTY=', '-DDEBUG', '-U', 'DEBUG', '-DUSE=one=two',
  ] });
  assert.equal(result.compiler, 'aarch64-linux-gnu-g++-12');
  assert.equal(result.standard, 'c++20');
  assert.deepEqual(result.defines, [
    { name: 'TITLE', action: 'define', value: '$HOME once' },
    { name: 'EMPTY', action: 'define', value: '' },
    { name: 'DEBUG', action: 'define', value: '1' },
    { name: 'DEBUG', action: 'undef', value: null },
    { name: 'USE', action: 'define', value: 'one=two' },
  ]);
  assert.deepEqual(result.warnings, []);
});

test('POSIX command preserves quoted strings and escaped spaces', () => {
  const result = explainFlags({ ...entry,
    command: "ccache clang++ -I../inc\\ dir '-DDOLLAR=$HOME' -DNAME=\"two words\" -target arm-linux ../src/app.cpp",
  });
  assert.deepEqual(result.includes, [{ kind: 'user', path: '/work/inc dir' }]);
  assert.deepEqual(result.defines.map(item => item.value), ['$HOME', 'two words']);
  assert.equal(result.target, 'arm-linux');
  assert.deepEqual(result.warnings, []);
});

test('Windows command preserves backslashes, escaped quotes and literal apostrophes', () => {
  const result = explainFlags({
    directory: 'C:\\project\\build', file: '..\\src\\app.cpp',
    command: '"C:\\Program Files\\LLVM\\clang++.exe" -I"..\\my include" -DNAME=\\"win\\" "-DTEXT=O\'Brien" ..\\src\\app.cpp',
  });
  assert.equal(result.compiler, 'C:\\Program Files\\LLVM\\clang++.exe');
  assert.deepEqual(result.includes, [{ kind: 'user', path: 'C:\\project\\my include' }]);
  assert.deepEqual(result.defines.map(item => item.value), ['"win"', "O'Brien"]);
  assert.deepEqual(result.warnings, []);
});

test('shell control, expansion and incomplete quotes stop command interpretation', () => {
  for (const command of ['clang++ file && other -DNO', 'clang++ -I"$INCLUDE"',
    'clang++ *.cpp', "clang++ 'open", 'clang++ \\\n -DNO']) {
    const result = explainFlags({ ...entry, command });
    assert.equal(result.compiler, null, command);
    assert.deepEqual(result.defines, []);
    assert.ok(result.warnings.length, command);
  }
});

test('response files and forwarded preprocessor arguments are reported', () => {
  const result = flags('@missing.rsp', '-Xpreprocessor', '-DOPAQUE', '-Xlinker', '-Ilinker', '-DSEEN');
  assert.deepEqual(result.defines.map(item => item.name), ['SEEN']);
  assert.deepEqual(result.includes, []);
  assert.match(result.warnings.join('\n'), /@missing\.rsp/);
  assert.match(result.warnings.join('\n'), /-Xpreprocessor/);
});

test('headers respect include groups, duplicates and header-specific sysroot', () => {
  const result = flags('-Iduplicate', '-idirafter', 'last', '-Isecond', '-Isecond', '-iquote', '../src',
    '-isystem', 'duplicate', '-isystem', '=/usr/include', '-I$SYSROOT/extra',
    '-isysroot', '../headers', '--sysroot=/sdk');
  assert.equal(result.sysroot, '/work/headers');
  assert.deepEqual(result.includes, [
    { kind: 'quote', path: '/work/src' },
    { kind: 'user', path: '/work/build/second' },
    { kind: 'user', path: '/work/headers/extra' },
    { kind: 'system', path: '/work/build/duplicate' },
    { kind: 'system', path: '/work/headers/usr/include' },
    { kind: 'after', path: '/work/build/last' },
  ]);
  assert.deepEqual(result.warnings, []);
});

test('language applies at the source position and an ANSI dialect can override -std', () => {
  assert.equal(flags('-x', 'c', '../src/app.cpp', '-xc++').language, 'c');
  assert.equal(flags('-xc', '-xnone', '../src/app.cpp').language, null);
  assert.equal(flags('-std=c++17', '-ansi').standard, 'ansi');
  assert.equal(flags('-ansi', '-std=c++20').standard, 'c++20');
});

test('missing operands never swallow the next visible option', () => {
  const result = flags('-I', '-isystem', '-D', '-std=c++20', '--target=', '-U', '@options', '-o');
  assert.deepEqual(result.includes, []);
  assert.deepEqual(result.defines, []);
  assert.equal(result.standard, 'c++20');
  assert.equal(result.target, null);
  for (const marker of ['-I', '-isystem', '-D', '--target', '-U', '@options', '-o']) {
    assert.ok(result.warnings.some(warning => warning.includes(marker)), marker);
  }
});
