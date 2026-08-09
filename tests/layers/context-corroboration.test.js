const test = require('node:test');
const assert = require('node:assert/strict');

const contextCorroboration = require(
  '../../src/layers/layer-07-context-corroboration'
);
const {
  normalizeContextAnalysisResult,
} = require(
  '../../src/layers/layer-07-context-corroboration/context-result'
);

function observation() {
  return {
    observationId: 'observation-context-1',
    observedAt: 1_784_832_000_000,
    fingerprint: 'd'.repeat(64),
    sourceName: 'Primary screen',
  };
}

function citation(overrides = {}) {
  return {
    sourceId: 'source-1',
    sourceChainId: 'chain-1',
    sourceType: 'independent_reporting',
    relation: 'contradicts',
    publisher: 'Example Publisher',
    title: 'Reviewed source title',
    canonicalUrl:
      'https://user:secret@example.com/report?ref=test#section',
    publishedAt: '2026-07-20T10:00:00Z',
    retrievedAt: 1_784_832_000_000,
    contentDigest: 'e'.repeat(64),
    excerpt: 'Raw source text must not cross the boundary.',
    rawPageContent: '<html>untrusted</html>',
    ...overrides,
  };
}

function claim(overrides = {}) {
  return {
    claimId: 'claim-1',
    claimDigest: 'a'.repeat(64),
    claimSummary: 'The visible caption places the event in Toronto.',
    claimType: 'location',
    status: 'contradicted',
    confidence: 0.88,
    verificationLevel: 'independent_sources',
    searchedSourceCount: 12,
    citations: [
      citation(),
      citation({
        sourceId: 'source-2',
        sourceChainId: 'chain-1',
        publisher: 'Republisher',
      }),
      citation({
        sourceId: 'source-3',
        sourceChainId: 'chain-2',
        sourceType: 'fact_check',
      }),
    ],
    limitations: ['The earliest publication may not be indexed.'],
    rawClaimText: 'Full captured claim text is not retained.',
    ...overrides,
  };
}

function boundAnalysis(overrides = {}) {
  const current = observation();
  return {
    status: 'completed',
    observationId: current.observationId,
    frameFingerprint: current.fingerprint,
    sampledAt: current.observedAt,
    testedScope: 'Caption in visible post',
    provider: {
      name: 'test-context-provider',
      version: '0.2.0',
      datasetVersion: 'index-2026-07',
    },
    claims: [claim()],
    limitations: ['Search coverage is limited to configured providers.'],
    capturedPageContent: 'Never retain this.',
    ...overrides,
  };
}

test('returns insufficient evidence until a context provider is connected', async () => {
  const evidence = await contextCorroboration.evaluate({
    observation: observation(),
  });

  assert.equal(evidence.length, 1);
  assert.equal(evidence[0].layer, 7);
  assert.equal(evidence[0].claim, 'context');
  assert.equal(evidence[0].result, 'context_provider_not_connected');
  assert.equal(evidence[0].evidenceClass, 'insufficient');
  assert.equal(evidence[0].confidence, null);
});

test('normalizes citations without retaining raw claims or source content', () => {
  const result = normalizeContextAnalysisResult(boundAnalysis());
  const normalizedClaim = result.claims[0];
  const normalizedCitation = normalizedClaim.citations[0];

  assert.equal('capturedPageContent' in result, false);
  assert.equal('rawClaimText' in normalizedClaim, false);
  assert.equal('excerpt' in normalizedCitation, false);
  assert.equal('rawPageContent' in normalizedCitation, false);
  assert.equal(
    normalizedCitation.canonicalUrl,
    'https://example.com/report?ref=test'
  );
  assert.equal(normalizedClaim.citations.length, 3);
  assert.equal(normalizedClaim.sourceChains.length, 2);
  assert.equal(normalizedClaim.sourceChains[0].sourceCount, 2);
});

test('deduplicates repeated source IDs and rejects unsafe citation URLs', () => {
  const result = normalizeContextAnalysisResult(
    boundAnalysis({
      claims: [
        claim({
          citations: [
            citation(),
            citation({ title: 'Duplicate source ID' }),
            citation({
              sourceId: 'source-unsafe',
              sourceChainId: 'chain-2',
              canonicalUrl: 'javascript:alert(1)',
            }),
          ],
        }),
      ],
    })
  );

  assert.equal(result.claims[0].citations.length, 2);
  assert.equal(result.claims[0].citations[1].canonicalUrl, null);
});

test('maps independent-source contradiction to probabilistic risk evidence', async () => {
  const [evidence] = await contextCorroboration.evaluate({
    observation: observation(),
    contextAnalysis: boundAnalysis(),
  });

  assert.equal(evidence.result, 'context_claim_contradicted');
  assert.equal(evidence.evidenceClass, 'probabilistic_positive');
  assert.equal(evidence.confidence, 0.88);
  assert.equal(evidence.details.evidenceDirection, 'contradicts_context');
  assert.equal(evidence.details.independentSourceChainCount, 2);
  assert.equal(evidence.details.rawSourceContentRetained, false);
  assert.match(evidence.limitations.at(-1), /count as one/i);
});

test('maps authoritative primary-record contradiction to determinate negative', async () => {
  const [evidence] = await contextCorroboration.evaluate({
    observation: observation(),
    contextAnalysis: boundAnalysis({
      claims: [
        claim({
          verificationLevel: 'authoritative_record',
          citations: [
            citation({
              sourceType: 'primary_record',
              relation: 'contradicts',
            }),
          ],
        }),
      ],
    }),
  });

  assert.equal(evidence.result, 'context_claim_contradicted');
  assert.equal(evidence.evidenceClass, 'determinate_negative');
});

test('keeps non-authoritative corroboration probabilistic and bounded', async () => {
  const [evidence] = await contextCorroboration.evaluate({
    observation: observation(),
    contextAnalysis: boundAnalysis({
      claims: [
        claim({
          status: 'corroborated',
          confidence: 0.76,
          verificationLevel: 'single_source',
          citations: [
            citation({
              relation: 'supports',
              sourceType: 'independent_reporting',
            }),
          ],
        }),
      ],
    }),
  });

  assert.equal(evidence.result, 'context_claim_corroborated');
  assert.equal(evidence.evidenceClass, 'probabilistic_negative');
  assert.equal(evidence.details.evidenceDirection, 'supports_context');
  assert.doesNotMatch(evidence.result, /true|authentic/i);
});

test('does not count repeated publications as independent corroboration', async () => {
  const [evidence] = await contextCorroboration.evaluate({
    observation: observation(),
    contextAnalysis: boundAnalysis({
      claims: [
        claim({
          status: 'corroborated',
          citations: [
            citation({ relation: 'supports' }),
            citation({
              sourceId: 'republisher',
              sourceChainId: 'chain-1',
              relation: 'supports',
            }),
          ],
        }),
      ],
    }),
  });

  assert.equal(evidence.result, 'context_claim_result_invalid');
  assert.equal(evidence.evidenceClass, 'insufficient');
  assert.match(evidence.limitations.at(-1), /fewer than two source chains/i);
});

test('rejects a context result bound to another frame', async () => {
  const [evidence] = await contextCorroboration.evaluate({
    observation: observation(),
    contextAnalysis: boundAnalysis({
      frameFingerprint: 'x'.repeat(64),
    }),
  });

  assert.equal(evidence.result, 'context_analysis_binding_failed');
  assert.equal(evidence.evidenceClass, 'insufficient');
  assert.equal(evidence.confidence, null);
});

test('rejects stale context results', async () => {
  const current = observation();
  const [evidence] = await contextCorroboration.evaluate({
    observation: current,
    contextAnalysis: boundAnalysis({
      sampledAt: current.observedAt - 120_001,
    }),
  });

  assert.equal(evidence.result, 'context_analysis_stale');
  assert.equal(evidence.evidenceClass, 'insufficient');
});

test('rejects applicable claims without confidence or a source chain', async () => {
  const evidence = await contextCorroboration.evaluate({
    observation: observation(),
    contextAnalysis: boundAnalysis({
      claims: [
        claim({ claimId: 'missing-confidence', confidence: null }),
        claim({
          claimId: 'missing-chain',
          claimDigest: 'b'.repeat(64),
          citations: [
            citation({
              sourceId: 'unchained',
              sourceChainId: '',
            }),
          ],
        }),
      ],
    }),
  });

  assert.equal(evidence.length, 2);
  assert.ok(
    evidence.every(
      (item) =>
        item.result === 'context_claim_result_invalid' &&
        item.evidenceClass === 'insufficient' &&
        item.confidence === null
    )
  );
});

test('preserves a provider-level out-of-scope result', async () => {
  const [evidence] = await contextCorroboration.evaluate({
    observation: observation(),
    contextAnalysis: boundAnalysis({
      status: 'out_of_scope',
      claims: [],
    }),
  });

  assert.equal(evidence.result, 'context_analysis_out_of_scope');
  assert.equal(evidence.evidenceClass, 'out_of_scope');
  assert.equal(evidence.confidence, null);
});
