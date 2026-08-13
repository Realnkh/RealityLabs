#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');

const { ADAPTERS, adapterById, detectAdapter } = require('./adapters');
const { listImageFiles, buildManifest } = require('./manifest');

const USAGE = `Build a Layer 6A lighting-people dataset manifest.

Usage:
  node datasets/lighting-people/build-manifest.js --root <dir> --license <id> --terms-snapshot <id> [options]

Options:
  --root <dir>        Directory holding the obtained dataset images (required)
  --license <id>      License or agreement the images were obtained under (required)
  --terms-snapshot <id>
                      File or immutable identifier for the reviewed terms (required)
  --confirm-training-permission
                      Attest that those terms permit model training. Without this
                      flag, exported trainer rows remain unconfirmed and are rejected.
  --source-url <url>  Where the dataset was obtained from
  --dataset <id>      Adapter to use instead of auto-detection
  --out <file>        Manifest output path (default: <root>/manifest.json)
  --no-hash           Skip sha256 hashing
  --help

Adapters:
${ADAPTERS.map((adapter) => `  ${adapter.id.padEnd(28)} ${adapter.label}`).join('\n')}
`;

function parseArgs(argv) {
  const flags = { hash: true };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') return { help: true };
    if (arg === '--no-hash') {
      flags.hash = false;
      continue;
    }
    if (arg === '--confirm-training-permission') {
      flags['confirm-training-permission'] = true;
      continue;
    }
    const key = arg.replace(/^--/, '');
    if (arg.startsWith('--') && argv[i + 1] && !argv[i + 1].startsWith('--')) {
      flags[key] = argv[i + 1];
      i += 1;
    }
  }
  return flags;
}

function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) {
    process.stdout.write(USAGE);
    return;
  }

  if (!flags.root || !flags.license || !flags['terms-snapshot']) {
    process.stderr.write(
      '--root, --license, and --terms-snapshot are required.\n\n'
    );
    process.stderr.write(USAGE);
    process.exitCode = 2;
    return;
  }

  const rootDir = path.resolve(flags.root);
  if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
    process.stderr.write(`Not a directory: ${rootDir}\n`);
    process.exitCode = 2;
    return;
  }

  const adapter = flags.dataset
    ? adapterById(flags.dataset)
    : detectAdapter(listImageFiles(rootDir));

  if (!adapter) {
    process.stderr.write(
      'No adapter matched this layout. Pass --dataset explicitly or reshape the ' +
        'directory into <subject>/<lighting-condition>/<image>.\n'
    );
    process.exitCode = 1;
    return;
  }

  const { manifest, skipped } = buildManifest({
    rootDir,
    adapter,
    hash: flags.hash,
    source: {
      datasetId: adapter.id,
      license: flags.license,
      sourceUrl: flags['source-url'] ?? null,
      termsSnapshot: flags['terms-snapshot'],
      trainingPermission: flags['confirm-training-permission']
        ? 'confirmed'
        : 'unconfirmed',
      obtainedBy: 'operator',
      builtAt: new Date().toISOString(),
    },
  });

  const outPath = flags.out
    ? path.resolve(flags.out)
    : path.join(rootDir, 'manifest.json');
  fs.writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`);

  process.stdout.write(
    `Adapter:  ${adapter.id}\n` +
      `Images:   ${manifest.counts.images}\n` +
      `Subjects: ${manifest.counts.subjects} ` +
      `(${manifest.counts.multiConditionSubjects} with 2+ lighting conditions)\n` +
      `Skipped:  ${skipped.length}\n` +
      `Training: ${manifest.source.trainingPermission}\n` +
      `Manifest: ${outPath}\n`
  );
}

if (require.main === module) main();

module.exports = { parseArgs };
