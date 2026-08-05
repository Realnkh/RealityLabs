#!/usr/bin/env node
// PostToolUse hook: run the test suite after Claude edits a JS file under
// src/ or tests/, so breakage surfaces immediately instead of a turn later.
//
// Reads the hook payload as JSON on stdin. Exits 2 with the failing output on
// stderr when tests fail (PostToolUse treats exit 2 as feedback to the model).
// Fails open — any unexpected condition exits 0 rather than blocking work.

const { spawnSync } = require('node:child_process');

const WATCHED = /\/(src|tests)\/.*\.(js|mjs|cjs)$/;
const MAX_OUTPUT_LINES = 40;

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(''));
  });
}

async function main() {
  const raw = await readStdin();

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return 0;
  }

  const filePath =
    payload?.tool_input?.file_path || payload?.tool_response?.filePath || '';
  if (!WATCHED.test(filePath.replace(/\\/g, '/'))) return 0;

  const run = spawnSync('npm test', {
    shell: true,
    encoding: 'utf8',
    cwd: process.cwd(),
    timeout: 120_000,
  });

  if (run.status === 0) return 0;
  if (run.error || run.status === null) return 0; // couldn't run — don't block

  const output = `${run.stdout || ''}${run.stderr || ''}`
    .split('\n')
    .slice(-MAX_OUTPUT_LINES)
    .join('\n');
  process.stderr.write(`npm test failed after editing ${filePath}\n${output}\n`);
  return 2;
}

main()
  .then((code) => process.exit(code))
  .catch(() => process.exit(0));
