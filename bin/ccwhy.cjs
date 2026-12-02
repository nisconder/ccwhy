#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { loadDatabase, findEntries } = require('../src/database.cjs');
const { explainFlags } = require('../src/flags.cjs');
const { version } = require('../package.json');

const help = `ccwhy — explain a file's recorded C/C++ compile flags

Usage: ccwhy [--db <file-or-directory>] [--json] <source-or-header>
       ccwhy --help | --version

By default, look for compile_commands.json in the current directory and
then in its build/ subdirectory. Pass --db to select another database.
Exit codes: 0 for a match, 1 for no match, 2 for an input error.`;

function parseInput(args) {
  let database;
  let file;
  let json = false;
  let positional = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!positional && arg === '--') positional = true;
    else if (!positional && arg === '--json') json = true;
    else if (!positional && arg === '--db') {
      database = args[++i];
      if (!database || database.startsWith('--')) throw new Error('--db requires a file or directory.');
    } else if (!positional && arg.startsWith('-')) throw new Error('Unknown option: ' + arg);
    else if (file !== undefined) throw new Error('Pass one source or header file at a time.');
    else file = arg;
  }
  if (!file) throw new Error('Missing source or header file. See ccwhy --help.');
  return { file, database, json };
}

function locateDatabase(input) {
  if (input !== undefined) {
    return fs.statSync(input).isDirectory() ? path.join(input, 'compile_commands.json') : input;
  }
  for (const file of ['compile_commands.json', path.join('build', 'compile_commands.json')]) {
    if (fs.existsSync(file)) return file;
  }
  throw new Error('Cannot find compile_commands.json. Pass --db <path> to select it.');
}

function render(report) {
  const lines = [`${report.match.toUpperCase()}  ${report.file}`, report.reason];
  for (const candidate of report.candidates) {
    lines.push('', `[${candidate.index + 1}] ${candidate.file}`, '  Directory: ' + candidate.directory);
    if (candidate.output) lines.push('  Output:    ' + candidate.output);
    for (const [field, label] of [['compiler', 'Compiler'], ['language', 'Language (-x)'],
      ['standard', 'Standard'], ['target', 'Target'], ['sysroot', 'Header sysroot']]) {
      if (candidate[field] !== null) lines.push(`  ${label}: ${candidate[field]}`);
    }
    for (const macro of candidate.defines) {
      lines.push('  Macro: ' + (macro.action === 'undef' ? '-U' + macro.name : `-D${macro.name}=${macro.value}`));
    }
    for (const include of candidate.includes) lines.push(`  Include (${include.kind}): ${include.path}`);
    for (const warning of candidate.warnings) lines.push('  Warning: ' + warning);
  }
  return lines.join('\n');
}

function main(args) {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    console.log(help);
    return 0;
  }
  if (args.length === 1 && args[0] === '--version') {
    console.log(version);
    return 0;
  }
  const { file, database, json } = parseInput(args);
  const db = loadDatabase(locateDatabase(database));
  const { match, reason, entries } = findEntries(db, file);
  const candidates = entries.map(entry => ({
    index: entry.index, file: entry.file, directory: entry.directory,
    ...(entry.output ? { output: entry.output } : {}), ...explainFlags(entry),
  }));
  const report = { file, database: db.path, match, reason, candidates };
  console.log(json ? JSON.stringify(report, null, 2) : render(report));
  return match === 'none' ? 1 : 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error('ccwhy: ' + error.message);
  process.exitCode = 2;
}
