import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseWireChunks } from './lib/text.mjs';
import { provableScope, validateCourse } from './lib/optics.mjs';
import { buildAudit, explainIncrease, planLesson, retrospective } from './lib/course.mjs';
import { powerAt } from './lib/power.mjs';
import { allRecords, completionOf } from './lib/records.mjs';

export async function readInput(folder = 'fixtures') {
  const manifest = JSON.parse(await readFile(join(folder, 'manifest.json'), 'utf8'));
  const contents = {};
  for (const name of ['program.txt', 'records.json']) {
    const bytes = await readFile(join(folder, name));
    if (createHash('sha256').update(bytes).digest('hex') !== manifest[name]) {
      throw new Error('资料原始字节与清单不符 ' + name);
    }
    contents[name] = bytes;
  }
  return { source: contents['program.txt'], records: JSON.parse(contents['records.json']) };
}

/** 读取交换目录里的回环分片；分片边界没有消息含义，先拼接再解析。 */
export async function readWire(folder = 'fixtures') {
  const sessions = JSON.parse(await readFile(join(folder, 'wire.json'), 'utf8'));
  return sessions.map(chunks => {
    const records = parseWireChunks(chunks);
    return {
      channel: records[0]?.channel,
      sessions: [...new Set(records.map(record => record.session))],
      records: records.map(entry => entry.record),
    };
  });
}

function summarise(course) {
  const records = allRecords(course);
  const span = records.length
    ? {
        start: Math.min(...records.map(record => record.span?.[0] ?? record.at)),
        end: Math.max(...records.map(completionOf), course.lesson?.end ?? 0),
      }
    : { start: 0, end: 0 };
  return {
    films: Object.keys(course.films).sort(),
    modes: Object.keys(course.modes).sort(),
    events: (course.events ?? []).length,
    later: (course.later ?? []).length,
    span,
    lesson: course.lesson,
  };
}

const USAGE = `用法: node input.mjs [子命令] [资料目录]
  (无子命令)   输入摘要
  scope        各模式下可证的清晰范围（事后回看）
  plan         课程开始时可见的办理方案与保证显示
  power [at]   某时刻两片实有电流与预算
  audit        每次调整的因果追查
  wire         解码回环报文
  check        规程与记录自检`;

async function main(argv) {
  const [command, ...rest] = argv;
  if (command === '--help' || command === '-h') {
    console.log(USAGE);
    return;
  }
  if (command == null || command.startsWith('-')) {
    const input = await readInput(rest[0] ?? 'fixtures');
    console.log(JSON.stringify({
      source: input.source.toString('utf8').trim(),
      bytes: input.source.length,
      fields: Object.keys(input.records).sort(),
      ...summarise(input.records),
    }, null, 2));
    return;
  }
  const folder = rest[0] ?? 'fixtures';
  const at = rest[1] != null ? Number(rest[1]) : undefined;
  if (command === 'wire') {
    console.log(JSON.stringify(await readWire(folder), null, 2));
    return;
  }
  if (command === 'check') {
    const input = await readInput(folder);
    console.log(JSON.stringify({ problems: validateCourse(input.records), summary: summarise(input.records) }, null, 2));
    return;
  }
  const input = await readInput(folder);
  const course = input.records;
  const problems = validateCourse(course);
  if (problems.length) {
    console.error('课程配置有问题：\n' + problems.map(item => ' - ' + item).join('\n'));
    process.exitCode = 1;
    return;
  }
  switch (command) {
    case 'scope': {
      const out = {};
      for (const name of Object.keys(course.modes)) out[name] = provableScope(course, name);
      console.log(JSON.stringify(out, null, 2));
      return;
    }
    case 'plan':
      console.log(JSON.stringify(planLesson(course, at != null ? { at } : {}), null, 2));
      return;
    case 'power':
      console.log(JSON.stringify(powerAt(course, at ?? course.lesson?.at ?? 0), null, 2));
      return;
    case 'audit':
      console.log(JSON.stringify(buildAudit(course), null, 2));
      return;
    case 'after':
      console.log(JSON.stringify(retrospective(course), null, 2));
      return;
    case 'trace':
      console.log(JSON.stringify(explainIncrease(course, rest[1] === 'R' ? 'R' : 'L', rest[2] != null ? Number(rest[2]) : course.lesson?.at ?? 0), null, 2));
      return;
    default:
      console.error(`未知子命令 ${command}\n\n${USAGE}`);
      process.exitCode = 1;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await main(process.argv.slice(2));
}
