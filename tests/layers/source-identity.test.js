const test = require('node:test');
const assert = require('node:assert/strict');

const sourceIdentity = require('../../src/layers/layer-05-source-identity');
const {
  parseSourceLabel,
} = require('../../src/layers/layer-05-source-identity/source-label');

function observation(overrides = {}) {
  return {
    observationId: 'observation-source-1',
    sourceId: 'window:11:0',
    sourceName: 'Post by @realuser - X - Google Chrome',
    observedAt: 1_784_832_000_000,
    ...overrides,
  };
}

test('parses a browser window label into claimed source details', async () => {
  const evidence = await sourceIdentity.evaluate({ observation: observation() });

  assert.equal(evidence.length, 1);
  const [record] = evidence;
  assert.equal(record.layer, 5);
  assert.equal(record.claim, 'source_identity');
  assert.equal(record.result, 'window_label_claim_parsed');
  assert.equal(record.evidenceClass, 'insufficient');
  assert.equal(record.confidence, null);
  assert.equal(record.details.claimedBrowser, 'Google Chrome');
  assert.equal(record.details.claimedPlatform.id, 'x');
  assert.deepEqual(record.details.claimedHandles, ['@realuser']);
  assert.equal(record.details.claimedPageTitle, 'Post by @realuser - X');
});

test('treats an entire-screen capture as having no single claimed source', async () => {
  const evidence = await sourceIdentity.evaluate({
    observation: observation({
      sourceId: 'screen:1:0',
      sourceName: 'Entire screen',
    }),
  });

  assert.equal(evidence.length, 1);
  assert.equal(evidence[0].result, 'entire_screen_no_single_source_claim');
  assert.equal(evidence[0].evidenceClass, 'insufficient');
  assert.equal(evidence[0].details.captureScope, 'entire_screen');
});

test('emits probabilistic impersonation evidence for confusable brand labels', async () => {
  const evidence = await sourceIdentity.evaluate({
    observation: observation({
      sourceName: 'PayPаl - Secure checkout - Google Chrome',
    }),
  });

  assert.equal(evidence.length, 2);
  const [, finding] = evidence;
  assert.equal(finding.method, 'source_label_confusable_heuristic');
  assert.equal(finding.result, 'confusable_brand_label_detected');
  assert.equal(finding.evidenceClass, 'probabilistic_positive');
  assert.equal(finding.confidence, 0.6);
  assert.equal(finding.details.findings.length, 1);
  assert.equal(finding.details.findings[0].resemblesBrand, 'paypal');
  assert.equal(finding.independenceGroup, 'capture_source_label');
});

test('does not flag an exact brand label as a lookalike', async () => {
  const evidence = await sourceIdentity.evaluate({
    observation: observation({
      sourceName: 'PayPal - Log in - Google Chrome',
    }),
  });

  assert.equal(evidence.length, 1);
  assert.equal(evidence[0].details.lookalikeFindingCount, 0);
});

test('strips zero-width characters and notification counters from labels', () => {
  const parsed = parseSourceLabel({
    id: 'window:3:0',
    name: '(2) YouTube - Microsoft​ Edge',
  });

  assert.equal(parsed.zeroWidthCharactersRemoved, true);
  assert.equal(parsed.claimedBrowser, 'Microsoft Edge');
  assert.equal(parsed.claimedPlatform.id, 'youtube');
  assert.equal(parsed.claimedPageTitle, 'YouTube');
});

test('reports an unrecognized window label without inventing claims', async () => {
  const evidence = await sourceIdentity.evaluate({
    observation: observation({ sourceName: 'untitled document' }),
  });

  assert.equal(evidence.length, 1);
  assert.equal(evidence[0].result, 'window_label_unrecognized');
  assert.equal(evidence[0].details.claimedBrowser, null);
  assert.equal(evidence[0].details.claimedPlatform, null);
});
