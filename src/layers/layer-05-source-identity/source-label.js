const ZERO_WIDTH_PATTERN = new RegExp(
  '[\\u200B-\\u200D\\u2060\\uFEFF]',
  'g'
);
const SEGMENT_SEPARATOR = /\s+[-–—|·]\s+/;
const NOTIFICATION_PREFIX = /^\(\d+\+?\)\s*/;
const HANDLE_PATTERN = /@[a-z0-9_]{2,30}\b/gi;
const TOKEN_SEPARATOR = /[^\p{L}\p{N}@_]+/u;

const KNOWN_BROWSERS = Object.freeze([
  { token: 'google chrome', label: 'Google Chrome' },
  { token: 'microsoft edge', label: 'Microsoft Edge' },
  { token: 'mozilla firefox', label: 'Mozilla Firefox' },
  { token: 'firefox', label: 'Mozilla Firefox' },
  { token: 'chromium', label: 'Chromium' },
  { token: 'brave', label: 'Brave' },
  { token: 'opera', label: 'Opera' },
  { token: 'vivaldi', label: 'Vivaldi' },
  { token: 'arc', label: 'Arc' },
]);

const KNOWN_PLATFORMS = Object.freeze([
  { id: 'x', label: 'X (Twitter)', tokens: ['x', 'twitter'] },
  { id: 'youtube', label: 'YouTube', tokens: ['youtube'] },
  { id: 'facebook', label: 'Facebook', tokens: ['facebook'] },
  { id: 'instagram', label: 'Instagram', tokens: ['instagram'] },
  { id: 'reddit', label: 'Reddit', tokens: ['reddit'] },
  { id: 'linkedin', label: 'LinkedIn', tokens: ['linkedin'] },
  { id: 'tiktok', label: 'TikTok', tokens: ['tiktok'] },
  { id: 'gmail', label: 'Gmail', tokens: ['gmail'] },
  { id: 'outlook', label: 'Outlook', tokens: ['outlook'] },
  { id: 'whatsapp', label: 'WhatsApp', tokens: ['whatsapp'] },
  { id: 'telegram', label: 'Telegram', tokens: ['telegram'] },
  { id: 'discord', label: 'Discord', tokens: ['discord'] },
  { id: 'slack', label: 'Slack', tokens: ['slack'] },
  { id: 'teams', label: 'Microsoft Teams', tokens: ['microsoft teams'] },
  { id: 'zoom', label: 'Zoom', tokens: ['zoom'] },
]);

// Single-glyph Cyrillic/Greek characters that render like Latin letters.
// Intentionally small: every entry must be a well-known visual twin.
const CONFUSABLE_TO_LATIN = Object.freeze({
  'а': 'a', // Cyrillic a
  'е': 'e', // Cyrillic ie
  'о': 'o', // Cyrillic o
  'р': 'p', // Cyrillic er
  'с': 'c', // Cyrillic es
  'х': 'x', // Cyrillic ha
  'у': 'y', // Cyrillic u
  'і': 'i', // Cyrillic dotted i
  'ј': 'j', // Cyrillic je
  'ѕ': 's', // Cyrillic dze
  'һ': 'h', // Cyrillic shha
  'ԛ': 'q', // Cyrillic qa
  'ԝ': 'w', // Cyrillic we
  'ο': 'o', // Greek omicron
  'α': 'a', // Greek alpha
  'ρ': 'p', // Greek rho
  'ε': 'e', // Greek epsilon
  'ι': 'i', // Greek iota
  'ν': 'v', // Greek nu
});

// Brand tokens at least four characters long; shorter names produce too many
// coincidental confusable matches to be useful as a heuristic.
const BRAND_TOKENS = new Set([
  'paypal',
  'microsoft',
  'google',
  'apple',
  'amazon',
  'netflix',
  'facebook',
  'instagram',
  'whatsapp',
  'youtube',
  'linkedin',
  'twitter',
  'gmail',
  'outlook',
  'coinbase',
  'binance',
  'chase',
  'venmo',
  'ebay',
  'steam',
  'discord',
  'telegram',
]);

function detectBrowser(segment) {
  const lower = segment.toLowerCase();
  const match = KNOWN_BROWSERS.find(
    (browser) =>
      lower === browser.token || lower.startsWith(`${browser.token} `)
  );
  return match ? match.label : null;
}

function detectPlatform(segments) {
  for (let index = segments.length - 1; index >= 0; index--) {
    const lower = segments[index].toLowerCase();
    const match = KNOWN_PLATFORMS.find((platform) =>
      platform.tokens.includes(lower)
    );
    if (match) return { id: match.id, label: match.label };
  }
  return null;
}

function confusableFindings(label) {
  const findings = [];
  const tokens = label.split(TOKEN_SEPARATOR).filter(Boolean).slice(0, 64);

  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (BRAND_TOKENS.has(lower)) continue;

    const normalized = lower.normalize('NFKC');
    let mapped = '';
    for (const character of normalized) {
      mapped += CONFUSABLE_TO_LATIN[character] || character;
    }

    if (mapped !== lower && BRAND_TOKENS.has(mapped)) {
      findings.push({
        type: 'confusable_characters',
        token: token.slice(0, 80),
        resemblesBrand: mapped,
      });
    }
    if (findings.length >= 8) break;
  }

  return findings;
}

function parseSourceLabel({ id, name }) {
  const rawLabel = typeof name === 'string' ? name : '';
  const sourceId = typeof id === 'string' ? id : '';
  const captureScope = sourceId.startsWith('screen:')
    ? 'entire_screen'
    : 'single_window';

  const cleanedLabel = rawLabel.replace(ZERO_WIDTH_PATTERN, '').trim();
  const zeroWidthCharactersRemoved =
    cleanedLabel.length !== rawLabel.trim().length;

  if (captureScope === 'entire_screen') {
    return {
      rawLabel,
      cleanedLabel,
      captureScope,
      zeroWidthCharactersRemoved,
      claimedBrowser: null,
      claimedPlatform: null,
      claimedPageTitle: cleanedLabel,
      claimedHandles: [],
      lookalikeFindings: [],
    };
  }

  let segments = cleanedLabel
    .split(SEGMENT_SEPARATOR)
    .map((segment) => segment.trim())
    .filter(Boolean);

  if (segments.length > 0) {
    segments[0] = segments[0].replace(NOTIFICATION_PREFIX, '').trim();
    segments = segments.filter(Boolean);
  }

  let claimedBrowser = null;
  if (segments.length > 0) {
    claimedBrowser = detectBrowser(segments[segments.length - 1]);
    if (claimedBrowser) segments = segments.slice(0, -1);
  }

  return {
    rawLabel,
    cleanedLabel,
    captureScope,
    zeroWidthCharactersRemoved,
    claimedBrowser,
    claimedPlatform: detectPlatform(segments),
    claimedPageTitle: segments.join(' - ') || cleanedLabel,
    claimedHandles: (cleanedLabel.match(HANDLE_PATTERN) || []).slice(0, 8),
    lookalikeFindings: confusableFindings(cleanedLabel),
  };
}

module.exports = { parseSourceLabel };
