# Layer 7: Context and Independent Corroboration

Layer 7 tests whether a visible caption or factual claim agrees with evidence
outside the observed asset. It can dispute a false location, date, quotation,
source attribution, or narrative even when the underlying media is authentic
and unedited.

Layer 7 remains separate from:

- Layers 1–2 content scope and safe acquisition;
- Layer 3 provenance and signed content history;
- Layer 5 source identity;
- Layer 6 manipulation analysis;
- Layer 10 claim-level evidence fusion.

## Runtime boundary

```text
Local claim extraction or external provider adapter
-> sanitized ContextAnalysisResult
-> authoritative observation ID attached by orchestration
-> Layer 7 binding and freshness validation
-> one evidence record per tested claim
-> Layer 10 evidence fusion
```

The desktop boundary normalizes the provider result before orchestration.
Layer 7 accepts claim summaries and SHA-256 claim digests, but not captured page
content, source excerpts, DOM, OCR buffers, access tokens, or provider response
bodies.

## Claim states

- `corroborated`
- `contradicted`
- `mixed`
- `insufficient`
- `out_of_scope`

Applicable results require a finite confidence, a valid claim digest, and at
least one assigned source chain. The provider result must match the current
observation and frame fingerprint and must be no more than two minutes from the
screen observation.

Evidence mapping is conservative:

- an authoritative primary record that supports the claim can produce
  `determinate_positive`;
- an authoritative primary record that contradicts the claim can produce
  `determinate_negative`;
- non-authoritative corroboration produces `probabilistic_negative`, meaning no
  contextual conflict was found under the tested sources;
- non-authoritative contradiction or mixed evidence produces
  `probabilistic_positive`, meaning contextual risk requires inspection.

Corroboration never proves authenticity, natural origin, or lack of editing.

## Source independence

Every citation must include a `sourceChainId`. Publications derived from the
same upstream report share one chain and count as one independent source.
Layer 7 retains bounded citation metadata for audit, while separately recording
the deduplicated source-chain count. A result labeled `independent_sources`
requires at least two distinct assigned chains.

Ten sites repeating one report therefore remain one source chain rather than
ten corroborating sources.

## Current status

Implemented:

- context-result normalization and privacy minimization;
- safe HTTP/HTTPS citation handling;
- claim and source-chain deduplication;
- observation/frame binding and freshness rejection;
- claim-level evidence records;
- orchestration and desktop sanitization;
- tests for contradictions, corroboration, repetition chains, unsafe URLs,
  missing confidence, invalid binding, expiration, and out-of-scope results.

Not connected:

- OCR or claim extraction;
- reverse-image/video search;
- fact-check or news search providers;
- weather, location, archive, or primary-record adapters;
- provider credentials or network access.

See [`PROVIDER_INTEGRATION.md`](PROVIDER_INTEGRATION.md) for the future adapter
contract.
