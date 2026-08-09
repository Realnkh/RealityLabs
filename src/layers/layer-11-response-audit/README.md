# Layer 11: Response, Audit, Feedback, and Recovery

Turns claim assessments and policy into a proportionate response.

Responsibilities:

- Continue, caution, inspect, step-up, pause, or block
- Alternative-channel verification
- Incident and appeal workflows
- Privacy-safe audit events
- Signed, scoped, expiring validation receipts
- Credential and verdict revocation
- Drift, false-positive, and false-negative monitoring

Receipts must bind the observation, claims, evidence references, policy version,
verifier version, timestamp, and expiry.

## Receipt binding

`receipt.js` issues and verifies receipts. Every bound field is fed through a
deterministic canonical serialization into a `bindingDigest`, so editing any of
them invalidates the receipt:

| Field | Binds |
|---|---|
| `observationId` | which observation was assessed |
| `contentDigest` | the exact content (frame fingerprint, later an asset digest) |
| `actionDigest` | the exact action being authorized, when there is one |
| `claimResultsDigest` | the conclusions themselves, so results cannot be swapped |
| `evidenceIds` | the records the conclusions rest on |
| `assuranceLevel` | the level those conclusions were reached at |
| `policyVersion` / `verifierVersion` | what produced them |
| `issuedAt` / `expiresAt` / `nonce` | when it is valid, and that it is single-use |

`verifyReceipt` checks the digest, expiry, and — when the caller supplies them —
that the receipt matches the observation, content, and action it is being
presented for. It returns **every** failure rather than the first, so a
rejection can be explained rather than merely reported.

## Binding is not signing

Binding is unconditional. Signing (`HMAC-SHA256`) happens only when key material
is supplied. Without a key the receipt is still bound and tamper-evident against
accidental edits, but it is not cryptographically tamper-evident against a
motivated party — and it says so in `limitations` rather than implying otherwise.
`signed: false` is an honest state, not a failure.

## Policy consumes evidence; it does not rewrite it

The response may block on missing evidence, but the recorded claim keeps its
original meaning. A claim whose basis is `tested_not_detected` is reported as
tested without a detected signal, explicitly disclaiming authenticity — it never
becomes "authentic", and "provenance absent" never becomes "content fake".

