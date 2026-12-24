'use strict';

const fs = require('node:fs');
const path = require('node:path');

const headerExtension = /^\.(?:h|hh|hpp|hxx|h\+\+|inl|inc|ipp|tpp)$/i;
const sourceExtension = /^\.(?:c|cc|cpp|cxx|c\+\+)$/i;

function isWindowsPath(value) {
  return /^[a-z]:[\\/]|^[\\/]{2}/i.test(value);
}

function pathStyle(value) {
  return isWindowsPath(value) ? path.win32 : path.posix;
}

function resolveFrom(base, value) {
  if (isWindowsPath(value)) return path.win32.normalize(value);
  if (value.startsWith('/')) return path.posix.normalize(value);
  return pathStyle(base).resolve(base, value);
}

function pathKey(value) {
  return isWindowsPath(value) ? value.replaceAll('\\', '/').toLowerCase() : value;
}

function nonempty(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function loadDatabase(dbPath) {
  const absolute = path.resolve(dbPath);
  const contents = fs.readFileSync(absolute, 'utf8').replace(/^\uFEFF/, '');
  let rows;
  try {
    rows = JSON.parse(contents);
  } catch (error) {
    throw new Error(`Invalid JSON in ${absolute}: ${error.message}`);
  }
  if (!Array.isArray(rows)) throw new Error('Compilation database must be a JSON array.');
  const entries = rows.map((row, index) => {
    const invalid = (message) => new Error(`Compilation database entry ${index}: ${message}`);
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw invalid('expected an object.');
    if (!nonempty(row.directory) || !nonempty(row.file)) throw invalid('directory and file must be nonempty strings.');
    if (row.arguments === undefined && row.command === undefined) throw invalid('expected arguments or command.');
    if (row.arguments !== undefined && (!Array.isArray(row.arguments) || !nonempty(row.arguments[0])
      || !row.arguments.every((arg) => typeof arg === 'string'))) {
      throw invalid('arguments must be an array of strings starting with an executable.');
    }
    if (row.command !== undefined && !nonempty(row.command)) throw invalid('command must be a nonempty string.');
    if (row.output !== undefined && !nonempty(row.output)) throw invalid('output must be a nonempty string.');
    const directory = resolveFrom(path.dirname(absolute), row.directory);
    return { ...row, directory, file: resolveFrom(directory, row.file), index };
  });
  return { path: absolute, entries };
}

function findEntries(database, query, { cwd = process.cwd() } = {}) {
  if (!nonempty(query)) throw new Error('Expected a nonempty file path.');
  const relative = !isWindowsPath(query) && !path.posix.isAbsolute(query) && !query.startsWith('\\');
  const roots = [cwd, path.dirname(database.path)];
  const targets = [...new Set(roots.map((base) => resolveFrom(base, query)))];
  const { entries } = database;
  for (const target of targets) {
    const targetKey = pathKey(target);
    const hits = entries.filter((entry) => pathKey(entry.file) === targetKey);
    if (hits.length) return { match: 'exact', reason: 'File path matches the compilation database.', entries: hits };
  }

  // A relocated build database may still contain the same relative path prefix from the project root.
  const queryPath = query.replaceAll('\\', '/');
  const suffix = path.posix.normalize(queryPath);
  if (relative && suffix !== '..' && !suffix.startsWith('../')) {
    const posixSuffix = '/' + suffix;
    const windowsSuffix = posixSuffix.toLowerCase();
    const hits = entries.filter((entry) => pathKey(entry.file).endsWith(isWindowsPath(entry.file) ? windowsSuffix : posixSuffix));
    if (hits.length) {
      return { match: 'inferred', reason: 'Matched the supplied relative path as a suffix of recorded files.', entries: hits };
    }
  }

  const { name, ext } = path.posix.parse(queryPath);
  if (headerExtension.test(ext)) {
    const directories = new Set(targets.map((file) => pathKey(pathStyle(file).dirname(file))));
    const windowsName = name.toLowerCase();
    const nearby = [], sameName = [], neighbors = [];
    for (const entry of entries) {
      const style = pathStyle(entry.file);
      const source = style.parse(entry.file);
      if (!sourceExtension.test(source.ext)) continue;
      const local = directories.has(pathKey(source.dir));
      const matches = style === path.win32 ? source.name.toLowerCase() === windowsName : source.name === name;
      if (matches && local) nearby.push(entry);
      else if (matches) sameName.push(entry);
      else if (local) neighbors.push(entry);
    }
    if (nearby.length) return { match: 'inferred', reason: 'Source files share the header directory and filename stem.', entries: nearby };
    if (sameName.length) return { match: 'inferred', reason: 'Source files share the header filename stem.', entries: sameName };
    if (neighbors.length) return { match: 'inferred', reason: 'Source files share the header directory.', entries: neighbors };
  }
  return { match: 'none', reason: 'No matching compilation database entry.', entries: [] };
}

module.exports = { loadDatabase, findEntries };
