'use strict';

const path = require('node:path');

function tokenize(command, windows) {
  if (/[\r\n]/.test(command)) throw new Error('多行命令无法静态还原。');
  const args = [];
  let word = '';
  let started = false;
  let quote = '';
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    const next = command[i + 1];
    if (!quote && /[ \t]/.test(ch)) {
      if (started) args.push(word);
      word = '';
      started = false;
      continue;
    }
    if ((!quote && /[;&|<>()]/.test(ch)) ||
        (!windows && quote !== "'" && /[$`]/.test(ch)) ||
        (!windows && !quote && (/[?*\[]/.test(ch) || (!started && /[#~]/.test(ch)))) ||
        (windows && (ch === '%' || (!quote && ch === '^')))) {
      throw new Error('命令含有 shell 展开或控制符，无法静态还原。请使用 arguments 数组。');
    }
    started = true;
    if (windows && ch === '\\') {
      let count = 1;
      while (command[i + 1] === '\\') { count++; i++; }
      if (command[i + 1] !== '"') {
        word += '\\'.repeat(count);
        continue;
      }
      word += '\\'.repeat(Math.floor(count / 2));
      if (count % 2) { word += '"'; i++; }
      continue;
    }
    if (!windows && ch === '\\' && quote !== "'") {
      if (next === undefined) throw new Error('命令结尾缺少转义字符的内容。');
      if (!quote || /["\\$`]/.test(next)) { word += next; i++; }
      else word += ch;
      continue;
    }
    if ((ch === '"' || (!windows && ch === "'")) && (!quote || quote === ch)) {
      if (windows && quote && next === '"') { word += '"'; i++; }
      else quote = quote ? '' : ch;
      continue;
    }
    word += ch;
  }
  if (quote) throw new Error('命令含有未闭合的引号。');
  if (started) args.push(word);
  return args;
}

const includeFlags = new Map([
  ['-I', 'user'], ['-iquote', 'quote'], ['-isystem', 'system'],
  ['-idirafter', 'after'], ['-F', 'framework'], ['-iframework', 'system-framework'],
]);
const includeOrder = { quote: 0, user: 1, framework: 1, system: 2, 'system-framework': 2, after: 3 };
const driverName = /(?:^|-)(?:clang(?:\+\+)?|gcc|g\+\+|cc|c\+\+)(?:-[\d.]+)?$/i;
const wrappers = new Set(['ccache', 'sccache', 'distcc', 'icecc']);
const separateOperands = new Set(['-o', '-MF', '-MT', '-MQ', '-arch', '-B']);
const forwardedOperands = new Set(['-Xassembler', '-Xlinker']);
const opaqueOptions = new Set(['-Xclang', '-Xpreprocessor']);

function explainFlags(entry) {
  const result = {
    compiler: null, standard: null, target: null, sysroot: null, language: null,
    defines: [], includes: [], warnings: [],
  };
  const warn = message => {
    if (!result.warnings.includes(message)) result.warnings.push(message);
  };
  const windows = /^(?:[A-Za-z]:[\\/]|\\\\|\/\/)/.test(entry.directory);
  const paths = windows ? path.win32 : path.posix;
  let args;
  try {
    if (entry.arguments !== undefined) {
      if (!Array.isArray(entry.arguments) || entry.arguments.some(arg => typeof arg !== 'string')) {
        throw new Error('arguments 必须是字符串数组。');
      }
      args = entry.arguments;
    } else {
      if (typeof entry.command !== 'string') throw new Error('编译记录缺少 arguments 或 command。');
      args = tokenize(entry.command, windows);
    }
  } catch (error) {
    warn(error.message);
    return result;
  }

  const basename = arg => path.win32.basename(arg || '').replace(/\.exe$/i, '');
  let cursor = 0;
  if (basename(args[cursor]) === 'env') cursor++;
  while (/^[A-Za-z_][A-Za-z_0-9]*=/.test(args[cursor] || '')) {
    warn('命令包含环境变量赋值，报告仅解释显式编译参数。');
    cursor++;
  }
  while (wrappers.has(basename(args[cursor]))) cursor++;
  result.compiler = args[cursor++] || null;
  if (!driverName.test(basename(result.compiler))) {
    warn('无法识别 GCC/Clang 风格的编译器入口。');
    return result;
  }

  const sourcePath = paths.resolve(entry.directory, entry.file);
  const samePath = value => windows ? value.toLowerCase() === sourcePath.toLowerCase() : value === sourcePath;
  let headerSysroot = null;
  let selectedLanguage = null;
  let sawSource = false;
  let afterOptions = false;
  for (; cursor < args.length; cursor++) {
    const arg = args[cursor];
    if (!afterOptions && arg === '--') { afterOptions = true; continue; }
    if (!afterOptions && arg.startsWith('@')) {
      warn('未展开响应文件 ' + arg + '，报告仅包含可见参数。');
      continue;
    }
    if (afterOptions || !arg.startsWith('-')) {
      if (samePath(paths.resolve(entry.directory, arg))) {
        result.language = selectedLanguage;
        sawSource = true;
      }
      continue;
    }
    if (separateOperands.has(arg)) {
      const next = args[cursor + 1];
      if (next && (next === '-' || !next.startsWith('-'))) cursor++;
      else warn(arg + ' 缺少参数值或参数值有歧义。');
      continue;
    }
    if (forwardedOperands.has(arg)) { cursor++; continue; }
    const forwardsOperand = opaqueOptions.has(arg) || arg.startsWith('-Xarch_');
    if (forwardsOperand || arg.startsWith('-Wp,')) {
      warn('未解释转发给前端或预处理器的参数 ' + arg + '。');
      if (forwardsOperand) cursor++;
      continue;
    }
    if (arg === '-I-') {
      for (const dir of result.includes) {
        if (dir.kind === 'user') dir.kind = 'quote';
      }
      warn('-I- 会禁用引号包含时默认搜索当前源文件目录。');
      continue;
    }
    if (arg === '-ansi' || arg === '--ansi') {
      result.standard = 'ansi';
      continue;
    }
    // Longer names must win over joined short options (e.g. -isystem-after vs -isystem).
    const match = /^(--sysroot|--target|-target|-std|--include|--imacros)(?:=(.*))?$/.exec(arg) ||
      /^(-iframeworkwithsysroot|-iframework|-isystem-after|-isystem|-idirafter|-isysroot|-iquote|-include-pch|-include|-imacros|-I|-F|-D|-U|-x)(.*)$/.exec(arg);
    if (!match) continue;
    const flag = match[1];
    const attached = match[2];
    let value = attached;
    if (arg === flag) {
      const next = args[cursor + 1];
      if (next && !next.startsWith('-') && !next.startsWith('@')) value = args[++cursor];
    }
    if (!value) { warn(flag + ' 缺少参数值。'); continue; }
    if (flag === '-iframeworkwithsysroot' || flag === '-isystem-after') {
      warn('未解释搜索目录选项 ' + flag + ' ' + value + '。');
    } else if (/^--?(?:include(?:-pch)?|imacros)$/.test(flag)) {
      warn('未读取由 ' + flag + ' 指定的文件 ' + value + '。');
    } else if (includeFlags.has(flag)) {
      result.includes.push({kind: includeFlags.get(flag), path: value});
    } else if (flag === '-D' || flag === '-U') {
      const equal = value.indexOf('=');
      const name = equal === -1 ? value : value.slice(0, equal);
      if (!name) { warn(flag + ' 缺少宏名。'); continue; }
      result.defines.push({
        action: flag === '-D' ? 'define' : 'undef', name,
        value: flag === '-U' ? null : equal === -1 ? '1' : value.slice(equal + 1),
      });
    } else if (flag === '-std') result.standard = value;
    else if (flag === '--target' || flag === '-target') result.target = value;
    else if (flag === '-x') selectedLanguage = value === 'none' ? null : value;
    else if (flag === '-isysroot') headerSysroot = paths.resolve(entry.directory, value);
    else result.sysroot = paths.resolve(entry.directory, value);
  }
  if (!sawSource) result.language = selectedLanguage;
  result.sysroot = headerSysroot || result.sysroot;
  for (const include of result.includes) {
    const prefix = /^(?:=|\$SYSROOT)/.exec(include.path);
    if (prefix) {
      if (!result.sysroot) {
        warn('包含路径 ' + include.path + ' 依赖工具链的隐式 sysroot。');
        continue;
      }
      include.path = paths.join(result.sysroot, include.path.slice(prefix[0].length));
    } else {
      include.path = paths.resolve(entry.directory, include.path);
    }
  }
  result.includes.sort((a, b) => includeOrder[a.kind] - includeOrder[b.kind]);
  // An explicit -isystem directory keeps its system position even if -I names it too.
  const pathKey = value => windows ? value.toLowerCase() : value;
  const systemPaths = new Set(result.includes.filter(i => i.kind === 'system').map(i => pathKey(i.path)));
  const seen = new Set();
  result.includes = result.includes.filter(include => {
    const key = pathKey(include.path);
    if (include.kind === 'user' && systemPaths.has(key)) return false;
    const entryKey = include.kind + ':' + key;
    if (seen.has(entryKey)) return false;
    seen.add(entryKey);
    return true;
  });
  return result;
}

module.exports = { explainFlags };
