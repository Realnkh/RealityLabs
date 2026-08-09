# File-inspect adapter

The second acquisition path. Turns raw bytes into the asset descriptor a
validation session binds against.

## Why it exists

The screen path is structurally capped at **A0**. Rendered pixels carry no source
bytes, so Layers 3, 5, and 7 can only ever return `insufficient` there — not
because they are unfinished, but because the information is not in the input.

Exact bytes lift an observation to **A1** and make a cryptographic binding
possible. That is what this adapter supplies, and it is the prerequisite for
connecting a C2PA validator later.

## Shape

Pure functions of the bytes and the claimed file name. No filesystem, no
Electron, no retention — the caller reads the file, passes the bytes in, and
drops them.

```js
const asset = normalizeAsset(
  describeAsset({ bytes, fileName: 'photo.png', sampledAt: Date.now() })
);
```

`describeAsset` produces the descriptor; `normalizeAsset` re-validates it at the
process boundary, exactly as model results are re-normalized before reaching a
layer. Anything arriving from outside `describeAsset` is untrusted input.

## Two rules

**A file name is a claim about a file, never a fact about it.** The container is
sniffed from magic bytes; the extension is recorded separately as
`declaredExtension` so the two can be compared and disagree. `sniffContainer`
never consults the name.

**Nothing here is a visual feature.** Container, extension, and byte length are
structural facts for Layers 3 and 4. Layer 6C must not see them — invariant 6 in
[CLAUDE.md](../../../CLAUDE.md). A test in
`tests/orchestration/file-inspect-session.test.js` walks every Layer 6 record to
enforce that.

## The three-state comparison

`containerMatchesExtension` is deliberately tri-state, and Layer 4 routes each
state to a different evidence class:

| Value | Meaning | Layer 4 |
|---|---|---|
| `false` | Both known and they disagree | `determinate_negative` → integrity **disputed** |
| `true` | Both known and they agree | `probabilistic_negative` → integrity stays **unresolved** |
| `null` | One side unknown, so the test did not run | `insufficient` |

Agreement is not promoted to `determinate_positive`. A name matching its
container is trivially arranged, and letting "a `.jpg` really is a JPEG" carry
integrity to `supported` is exactly the promotion invariant 2 forbids. A mismatch
is decisive; a match is nearly worthless. The asymmetry is intentional.

Likewise, `null` is not folded into `true`. An untestable comparison and a passed
comparison are different facts.

## What it does not do

- Parse container internals, EXIF, or C2PA. Provenance is Layer 3's job and has
  no validator connected yet.
- Decode pixels. An inspected file is bound by digest and never decoded, so
  Layer 6 reports `no_decoded_pixels_in_pipeline` rather than a measurement.
- Infer a container from the extension when the bytes are unrecognised. That
  stays `null`.
