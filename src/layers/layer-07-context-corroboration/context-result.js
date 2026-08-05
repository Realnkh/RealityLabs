const CONTEXT_ANALYSIS_STATUS = Object.freeze({
  COMPLETED: 'completed',
  INSUFFICIENT: 'insufficient',
  OUT_OF_SCOPE: 'out_of_scope',
});

const CONTEXT_CLAIM_STATUS = Object.freeze({
  CORROBORATED: 'corroborated',
  CONTRADICTED: 'contradicted',
  MIXED: 'mixed',
  INSUFFICIENT: 'insufficient',
  OUT_OF_SCOPE: 'out_of_scope',
});

const CLAIM_TYPES = Object.freeze([
  'caption',
  'date_time',
  'location',
  'entity',
  'quotation',
  'statistic',
  'source_attribution',
  'media_origin',
  'other',
]);

const VERIFICATION_LEVELS = Object.freeze([
  'authoritative_record',
  'independent_sources',
  'single_source',
  'heuristic',
]);

const SOURCE_TYPES = Object.freeze([
  'primary_record',
  'official_statement',
  'independent_reporting',
  'fact_check',
  'dataset',
  'reverse_match',
  'archive',
  'unknown',
]);

const SOURCE_RELATIONS = Object.freeze([
  'supports',
  'contradicts',
  'mentions',
  'background',
]);

const VALID_ANALYSIS_STATUSES = new Set(
  Object.values(CONTEXT_ANALYSIS_STATUS)
);
const VALID_CLAIM_STATUSES = new Set(Object.values(CONTEXT_CLAIM_STATUS));
const VALID_CLAIM_TYPES = new Set(CLAIM_TYPES);
const VALID_VERIFICATION_LEVELS = new Set(VERIFICATION_LEVELS);
const VALID_SOURCE_TYPES = new Set(SOURCE_TYPES);
const VALID_SOURCE_RELATIONS = new Set(SOURCE_RELATIONS);

function boundedNumber(value, minimum, maximum) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.max(minimum, Math.min(maximum, number));
}

function boundedInteger(value, minimum, maximum) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round(Math.max(minimum, Math.min(maximum, number)));
}

function boundedText(value, maximumLength, fallback = '') {
  return typeof value === 'string'
    ? value.slice(0, maximumLength)
    : fallback;
}

function normalizeDigest(value) {
  if (typeof value !== 'string' || !/^[a-fA-F0-9]{64}$/.test(value)) {
    return '';
  }
  return value.toLowerCase();
}

function normalizeHttpUrl(value) {
  if (typeof value !== 'string' || value.length > 2_048) return null;
  try {
    const parsed = new URL(value);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    parsed.username = '';
    parsed.password = '';
    parsed.hash = '';
    return parsed.toString().slice(0, 512);
  } catch {
    return null;
  }
}

function normalizeCitation(value) {
  if (!value || typeof value !== 'object') return null;
  const sourceId = boundedText(value.sourceId, 128);
  if (!sourceId) return null;

  return {
    sourceId,
    sourceChainId: boundedText(value.sourceChainId, 128, 'unassigned'),
    sourceType: VALID_SOURCE_TYPES.has(value.sourceType)
      ? value.sourceType
      : 'unknown',
    relation: VALID_SOURCE_RELATIONS.has(value.relation)
      ? value.relation
      : 'background',
    publisher: boundedText(value.publisher, 120),
    title: boundedText(value.title, 180),
    canonicalUrl: normalizeHttpUrl(value.canonicalUrl),
    publishedAt: boundedText(value.publishedAt, 40),
    retrievedAt: Number.isFinite(Number(value.retrievedAt))
      ? Number(value.retrievedAt)
      : 0,
    contentDigest: normalizeDigest(value.contentDigest),
  };
}

function uniqueCitations(citations) {
  const seen = new Set();
  const normalized = [];
  for (const citation of citations) {
    const value = normalizeCitation(citation);
    if (!value || seen.has(value.sourceId)) continue;
    seen.add(value.sourceId);
    normalized.push(value);
    if (normalized.length >= 24) break;
  }
  return normalized;
}

function sourceChainsFor(citations) {
  const chains = new Map();
  for (const citation of citations) {
    if (
      !citation.sourceChainId ||
      citation.sourceChainId === 'unassigned'
    ) {
      continue;
    }
    if (!chains.has(citation.sourceChainId)) {
      chains.set(citation.sourceChainId, {
        sourceChainId: citation.sourceChainId,
        sourceCount: 0,
        relations: new Set(),
        sourceTypes: new Set(),
      });
    }
    const chain = chains.get(citation.sourceChainId);
    chain.sourceCount += 1;
    chain.relations.add(citation.relation);
    chain.sourceTypes.add(citation.sourceType);
  }

  return [...chains.values()].slice(0, 16).map((chain) => ({
    sourceChainId: chain.sourceChainId,
    sourceCount: chain.sourceCount,
    relations: [...chain.relations].sort(),
    sourceTypes: [...chain.sourceTypes].sort(),
  }));
}

function normalizeClaim(value) {
  if (!value || typeof value !== 'object') return null;
  const citations = uniqueCitations(
    Array.isArray(value.citations) ? value.citations : []
  );

  return {
    claimId: boundedText(value.claimId, 128),
    claimDigest: normalizeDigest(value.claimDigest),
    claimSummary: boundedText(value.claimSummary, 240),
    claimType: VALID_CLAIM_TYPES.has(value.claimType)
      ? value.claimType
      : 'other',
    status: VALID_CLAIM_STATUSES.has(value.status)
      ? value.status
      : CONTEXT_CLAIM_STATUS.INSUFFICIENT,
    confidence: boundedNumber(value.confidence, 0, 1),
    verificationLevel: VALID_VERIFICATION_LEVELS.has(
      value.verificationLevel
    )
      ? value.verificationLevel
      : 'heuristic',
    citations,
    sourceChains: sourceChainsFor(citations),
    searchedSourceCount: boundedInteger(
      value.searchedSourceCount,
      0,
      100_000
    ),
    limitations: Array.isArray(value.limitations)
      ? value.limitations
          .slice(0, 12)
          .map((limitation) => boundedText(limitation, 240))
          .filter(Boolean)
      : [],
  };
}

function normalizeContextAnalysisResult(value) {
  if (!value || typeof value !== 'object') return null;

  return {
    status: VALID_ANALYSIS_STATUSES.has(value.status)
      ? value.status
      : CONTEXT_ANALYSIS_STATUS.INSUFFICIENT,
    observationId: boundedText(value.observationId, 128),
    frameFingerprint: boundedText(value.frameFingerprint, 128),
    sampledAt: Number.isFinite(Number(value.sampledAt))
      ? Number(value.sampledAt)
      : 0,
    testedScope: boundedText(
      value.testedScope,
      240,
      'Claims visible in the current rendered screen observation'
    ),
    provider: {
      name: boundedText(
        value.provider?.name,
        120,
        'context-corroboration-provider'
      ),
      version: boundedText(value.provider?.version, 80, 'unversioned'),
      datasetVersion: boundedText(
        value.provider?.datasetVersion,
        120,
        'unreported'
      ),
    },
    claims: Array.isArray(value.claims)
      ? value.claims.slice(0, 32).map(normalizeClaim).filter(Boolean)
      : [],
    limitations: Array.isArray(value.limitations)
      ? value.limitations
          .slice(0, 12)
          .map((limitation) => boundedText(limitation, 240))
          .filter(Boolean)
      : [],
  };
}

module.exports = {
  CLAIM_TYPES,
  CONTEXT_ANALYSIS_STATUS,
  CONTEXT_CLAIM_STATUS,
  SOURCE_RELATIONS,
  SOURCE_TYPES,
  VERIFICATION_LEVELS,
  normalizeContextAnalysisResult,
};
