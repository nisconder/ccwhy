const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const executable = path.resolve(__dirname, '../bin/ccwhy.cjs');
const example = path.resolve(__dirname, '../examples/mixed');
const database = path.join(example, 'compile_commands.json');

function invoke(args, cwd = example) {
  const result = spawnSync(process.execPath, [executable, ...args], { cwd, encoding: 'utf8' });
  if (result.error) throw result.error;
  assert.equal(result.signal, null);
  return result;
}

function temporaryDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ccwhy-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('an exact C source uses the arguments array and its C standard', () => {
  const result = invoke(['--db', database, '--json', 'src/widget.c']);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.match, 'exact');
  assert.equal(report.candidates.length, 1);
  assert.equal(report.candidates[0].compiler, 'clang');
  assert.equal(report.candidates[0].standard, 'c17');
  assert.deepEqual(report.candidates[0].defines, [{ action: 'define', name: 'WIDGET_C', value: '1' }]);
  assert.deepEqual(report.candidates[0].includes, [{ kind: 'user', path: path.join(example, 'src') }]);
});

test('a header keeps both language contexts after relocating the example', (t) => {
  const parent = temporaryDirectory(t);
  const moved = path.join(parent, 'mixed languages');
  fs.cpSync(example, moved, { recursive: true });

  const db = path.join(moved, 'compile_commands.json');
  const header = path.join(moved, 'src/widget.h');
  const result = invoke(['--db', db, '--json', header], parent);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.match, 'inferred');
  assert.ok(report.reason.trim());
  const contexts = report.candidates.map(({ file, compiler, standard }) => [
    path.basename(file), compiler, standard,
  ]);
  assert.deepEqual(contexts.sort(), [
    ['widget.c', 'clang', 'c17'],
    ['widget.cpp', 'clang++', 'c++20'],
  ]);
});

test('an exact source retains all build configurations recorded for it', (t) => {
  const directory = temporaryDirectory(t);
  const db = path.join(directory, 'compile_commands.json');
  const file = 'entry.cpp';
  const commands = ['c++17', 'c++20'].map((standard) => ({
    directory: '.',
    file,
    arguments: ['clang++', '-std=' + standard, '-c', file],
  }));
  fs.writeFileSync(db, JSON.stringify(commands));
  const result = invoke(['--db', db, '--json', file], directory);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.match, 'exact');
  assert.deepEqual(report.candidates.map((item) => item.standard).sort(), ['c++17', 'c++20']);
});

test('a source outside the database reports no match', () => {
  const result = invoke(['--db', database, '--json', 'src/missing.cpp']);
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.match, 'none');
  assert.deepEqual(report.candidates, []);
});

test('longer Clang options do not invent include directories from option suffixes', (t) => {
  const directory = temporaryDirectory(t);
  const db = path.join(directory, 'compile_commands.json');
  fs.writeFileSync(db, JSON.stringify([{
    directory: '/sample',
    file: 'entry.cpp',
    arguments: ['clang++', '-isysroot', '/sdk', '-isystem-after', '/actual',
      '-iframeworkwithsysroot', '/System/Library', '-c', 'entry.cpp'],
  }]));
  const result = invoke(['--db', db, '--json', '/sample/entry.cpp']);
  assert.equal(result.status, 0, result.stderr);
  const [candidate] = JSON.parse(result.stdout).candidates;
  const paths = candidate.includes.map((item) => item.path);
  assert.ok(!paths.includes('/sample/-after'));
  assert.ok(!paths.includes('/sample/withsysroot'));
  assert.ok(candidate.warnings.length || (paths.includes('/actual') && paths.includes('/sdk/System/Library')));
});

test('a malformed database produces an input error', (t) => {
  const directory = temporaryDirectory(t);
  const db = path.join(directory, 'compile_commands.json');
  fs.writeFileSync(db, '[');
  const result = invoke(['--db', db, 'src/widget.c']);
  assert.equal(result.status, 2);
  assert.ok(result.stderr.trim());
});

test('human-readable output shows the file and the selected language standard', () => {
  const result = invoke(['--db', database, 'src/widget.cpp']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /widget\.cpp/);
  assert.match(result.stdout, /c\+\+20/);
  assert.ok(!result.stdout.trimStart().startsWith('{'));
});
