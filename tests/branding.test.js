const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TEXT_EXTENSIONS = new Set([
  '.cmd',
  '.css',
  '.html',
  '.js',
  '.json',
  '.md',
  '.py',
]);
const SCAN_ROOTS = [
  'AGENTS.md',
  'CHROME_EXTENSION_TARGET.md',
  'CLAUDE.md',
  'LAYERED_VALIDATION_MODEL.md',
  'README.md',
  'datasets',
  'desktop',
  'package-lock.json',
  'package.json',
  'src',
];
const FORBIDDEN_BRAND_FORMS = [
  /Reality Lens/,
  /RealityLabs/,
  /\bTransparency\b/,
  /window\.transparency(?:Lab)?\b/,
  /transparency-(?:label|receipt|lighting|facial|synthetic)/,
  /start-transparency\.cmd/,
  /"name"\s*:\s*"transparency"/,
];

function textFiles(target) {
  const absolute = path.join(ROOT, target);
  const stat = fs.statSync(absolute);
  if (stat.isFile()) return [absolute];

  return fs.readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === '__pycache__' || entry.name === 'images') return [];
    const relative = path.join(target, entry.name);
    if (entry.isDirectory()) return textFiles(relative);
    return TEXT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())
      ? [path.join(ROOT, relative)]
      : [];
  });
}

test('all product-owned names use the Transpaency brand', () => {
  const failures = [];
  for (const file of SCAN_ROOTS.flatMap(textFiles)) {
    const content = fs.readFileSync(file, 'utf8');
    for (const pattern of FORBIDDEN_BRAND_FORMS) {
      if (pattern.test(content)) {
        failures.push(`${path.relative(ROOT, file)} matched ${pattern}`);
      }
    }
  }

  assert.deepEqual(failures, []);
  assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'))).name, 'transpaency');
  assert.equal(fs.existsSync(path.join(ROOT, 'start-transpaency.cmd')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'start-transparency.cmd')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'start-reality-lens.cmd')), false);
});
