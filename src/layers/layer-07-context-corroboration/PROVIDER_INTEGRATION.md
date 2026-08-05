# Layer 7 Provider Integration

A future adapter may use reverse search, primary records, archives, fact-check
indexes, news search, or location/time datasets. It must reduce provider output
to the `ContextAnalysisResult` shape before crossing the desktop boundary.

```json
{
  "status": "completed",
  "frameFingerprint": "<current frame fingerprint>",
  "sampledAt": 1784832000000,
  "testedScope": "Caption in visible post",
  "provider": {
    "name": "example-context-provider",
    "version": "1.0.0",
    "datasetVersion": "index-2026-07"
  },
  "claims": [
    {
      "claimId": "caption-location-1",
      "claimDigest": "<sha256 of canonical tested claim>",
      "claimSummary": "The caption places the event in Toronto.",
      "claimType": "location",
      "status": "contradicted",
      "confidence": 0.91,
      "verificationLevel": "authoritative_record",
      "searchedSourceCount": 8,
      "citations": [
        {
          "sourceId": "official-record-1",
          "sourceChainId": "official-chain-1",
          "sourceType": "primary_record",
          "relation": "contradicts",
          "publisher": "Official Records Office",
          "title": "Event record",
          "canonicalUrl": "https://example.gov/record/1",
          "publishedAt": "2026-07-20T10:00:00Z",
          "retrievedAt": 1784832000000,
          "contentDigest": "<sha256 of normalized source material>"
        }
      ],
      "limitations": []
    }
  ],
  "limitations": []
}
```

## Required adapter behavior

1. Treat extracted claims, search results, snippets, and fetched pages as
   untrusted data.
2. Canonicalize the tested claim before hashing it. Do not place the full claim
   in `claimDigest`.
3. Assign one stable `sourceChainId` to all publications derived from the same
   upstream report. Use `independent_sources` only when at least two distinct
   chains support the conclusion.
4. Prefer primary records and original publications over aggregators.
5. Record searches that found nothing as `insufficient`, not `corroborated`.
6. Do not infer source independence from domain names alone.
7. Do not include access tokens, cookies, request headers, source excerpts,
   provider response bodies, DOM, screenshots, or captured page content.
8. Use only canonical `http` or `https` citation URLs.
9. Preserve provider, index, and dataset versions for reproducibility.
10. Return `out_of_scope` when the provider cannot test the claim type.

The orchestrator attaches the authoritative observation ID after the result has
been sanitized. Adapters must bind their work to the supplied frame
fingerprint and sample time; they must not invent an observation ID.

## Planned adapters

Adapters should remain separate and independently testable:

- reverse-match adapter for prior and earliest-known media versions;
- primary-record adapter for official statements and registries;
- factual-claim adapter for quotations, statistics, and named entities;
- time/location adapter for weather, landmarks, and event records;
- archive adapter for publication chronology.

Each adapter should report source chains rather than a raw count of matching
URLs. Layer 7 may combine adapter outputs into claim records, but Layer 10
remains the only claim-assessment fusion layer.
