# Shared Infrastructure

This module is limited to non-domain utilities such as:

- Structured logging and tracing
- Cryptographic primitives
- Clock and trusted-time abstraction
- Configuration loading
- Feature flags
- Error and retry primitives
- Privacy-preserving metrics
- Secure temporary storage

Do not place claim logic, policy rules, model decisions, or vendor integrations
here. Those belong in layers or adapters.

## `perceptual-hash.js`

Comparison primitives for the frame hash Layer 4 uses: `isHash` and
`hammingDistance`.

The hash is *computed* in `desktop/app/frame-hash.js`, because that is where the
pixels are and where they stay. It is *compared* here, because a layer must never
import from the desktop shell. Only a constant crosses between the two — 64 bits,
16 hex characters — and `tests/shared/perceptual-hash.test.js` asserts both sides
still agree on it.

Note what is **not** here: the thresholds. Deciding that a distance of 4 means
"unchanged" is a forensic judgement, so it lives in Layer 4 with the rest of the
claim logic. `hammingDistance` returns `null` rather than a number for
incomparable inputs, so a caller can never read "could not compare" as
"identical".

