#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');

const { ADAPTERS, adapterById, detectAdapter } = require('./adapters');
const { listImageFiles, buildManifest } = require('./manifest');
const {
  PERMITTED_USE,
  PERMITTED_USE_VALUES,
  resolveRights,
} = require('./rights');

const USAGE = `Build a Layer 6A lighting-people dataset manifest.

Usage:
  node datasets/lighting-people/build-manifest.js --root <dir> --license <id> --terms-snapshot <id> [options]

Options:
  --root <dir>        Directory holding the obtained dataset images (required)
  --license <id>      License or agreement the images were obtained under (required)
  --terms-snapshot <id>
                      File or immutable identifier for the reviewed terms (required)
  --permitted-use <value>
                      What those terms allow, read off the snapshot (default
                      unreviewed): ${PERMITTED_USE_VALUES.join(' | ')}
  --confirm-training-permission
                      Attest that you have read those terms. Requires
                      --permitted-use training_and_evaluation to reach a confirmed
                      permission: attesting records that you read the licence, it
                      cannot widen it. Without both, exported trainer rows remain
                      unconfirmed and the validator rejects them.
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

  // Rejected rather than normalized. A value read out of a file might be a
  // stale export and is better degraded to `unreviewed` than refused, but a
  // value the operator just typed is a typo they can fix, and silently
  // recording something narrower than they meant hides the mistake.
  if (
    flags['permitted-use'] !== undefined &&
    !PERMITTED_USE_VALUES.includes(flags['permitted-use'])
  ) {
    process.stderr.write(
      `--permitted-use must be one of: ${PERMITTED_USE_VALUES.join(', ')} ` +
        `(got "${flags['permitted-use']}")\n`
    );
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

  const rights = resolveRights({
    license: flags.license,
    termsSnapshot: flags['terms-snapshot'],
    permittedUse: flags['permitted-use'],
    attested: Boolean(flags['confirm-training-permission']),
  });

  const { manifest, skipped } = buildManifest({
    rootDir,
    adapter,
    hash: flags.hash,
    source: {
      datasetId: adapter.id,
      license: rights.license,
      sourceUrl: flags['source-url'] ?? null,
      termsSnapshot: rights.termsSnapshot,
      permittedUse: rights.permittedUse,
      trainingPermission: rights.trainingPermission,
      obtainedBy: 'operator',
      builtAt: new Date().toISOString(),
    },
  });

  const outPath = flags.out
    ? path.resolve(flags.out)
    : path.join(rootDir, 'manifest.json');
  fs.writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`);

  // An operator who passed --confirm-training-permission and still sees
  // "unconfirmed" is owed the reason on the spot. Reading it off the manifest
  // later is how a corpus ends up rebuilt three times against the wrong axis.
  //
  // `unreviewed` is called out separately from a recorded restriction: nothing
  // was read, so "the terms do not permit training" would state a finding
  // nobody made, and the fix is to go and read them rather than to give up on
  // the source.
  const blocked = rights.attestationIncomplete
    ? '  (attestation needs both a license and a terms snapshot)'
    : rights.permittedUse === PERMITTED_USE.UNREVIEWED
      ? '  (nobody has recorded what the terms permit; pass --permitted-use)'
      : rights.trainingUseNotPermitted
        ? '  (the recorded terms do not permit training; attesting cannot widen them)'
        : '';

  process.stdout.write(
    `Adapter:  ${adapter.id}\n` +
      `Images:   ${manifest.counts.images}\n` +
      `Subjects: ${manifest.counts.subjects} ` +
      `(${manifest.counts.multiConditionSubjects} with 2+ lighting conditions)\n` +
      `Skipped:  ${skipped.length}\n` +
      `Permitted use: ${manifest.source.permittedUse}\n` +
      `Training: ${manifest.source.trainingPermission}${blocked}\n` +
      `Manifest: ${outPath}\n`
  );
}

if (require.main === module) main();

module.exports = { parseArgs };
