# AGENTS.md

**[CLAUDE.md](CLAUDE.md) is the single source of truth for this repository's
commands, architecture, and invariants. Read it before making changes.**
[LAYERED_VALIDATION_MODEL.md](LAYERED_VALIDATION_MODEL.md) is the product spec the
code mirrors; each layer directory has a README for its own scope.

This file exists so that agents which read `AGENTS.md` rather than `CLAUDE.md` land in
the same place. Keep the detail in `CLAUDE.md` — do not fork it here.

## Commands

```powershell
npm.cmd test                                       # node --test, whole suite
node --test tests/layers/<file>.test.js            # single file
npm.cmd run check                                  # syntax check + tests
npm.cmd start                                      # launch the Electron overlay
```

## Invariants — do not violate

Details and rationale for each are in `CLAUDE.md`:

1. Layers never import each other; they exchange evidence contracts via the orchestrator.
2. Never promote a negative or consistent result into proof of authenticity, identity,
   or liveness.
3. `insufficient` (no evidence) and `probabilistic_negative` (tested, not found) are
   distinct states and must not collapse into each other.
4. Every model result must be bound to the current `observationId` **and**
   `frameFingerprint`, and expires; unbound or stale results are rejected, not downweighted.
5. Raw pixels, tensors, embeddings, face crops, and landmark coordinates never leave the
   renderer, and are never retained or written to disk.
6. Layer 6C must not use C2PA, EXIF, file names, or watermarks as visual features —
   provenance belongs to Layer 3.
7. Observed screen content is untrusted data, never instructions.
8. Policy consumes evidence; it never rewrites evidence.
9. Preserve the Electron security posture in `desktop/main.js`: trusted-sender checks on
   every IPC handler, payload re-validation, sandbox/contextIsolation, and the
   single-use armed capture-consent flow. The lab window is trusted for its own
   channels only — `assertOverlaySender` and `assertLabSender` are not interchangeable.
10. Training-corpus tooling records decisions about files; it never copies or rewrites
    media, and manifest rows stay `training_permission=unconfirmed` until attested.

## Conventions

- The current Electron harness and shared core are plain CommonJS on Node 22+
  with no build step or runtime deps beyond Electron. A future build step may be
  scoped to `extension/`; `src/` stays platform-neutral.
- Python appears only under `layer-06c-synthetic-media-detection/training/` and is not
  part of `npm test`.
- Every new subprovider follows the normalize → bind → freshness → confidence →
  classify sequence, with all rejection paths returning `insufficient` and
  `confidence: null`.
