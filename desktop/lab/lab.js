// Shared shell for the lab window. Each lab script runs in its own scope and
// talks to the others only through window.Lab, because classic scripts share one
// global namespace.
(() => {
  const bridge = window.transparencyLab;

  const bootstrapListeners = [];
  let bootstrapValue = null;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    node.replaceChildren();
    return node;
  }

  function formatClock(timestamp) {
    if (!Number.isFinite(timestamp)) return '—';
    return new Date(timestamp).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  }

  function formatMs(value) {
    if (!Number.isFinite(value)) return '—';
    if (value < 1) return '<1ms';
    return `${Math.round(value)}ms`;
  }

  function formatPercent(value) {
    return Number.isFinite(value) ? `${Math.round(value * 100)}%` : '—';
  }

  function formatConfidence(value) {
    return value === null || value === undefined ? 'null' : String(value);
  }

  function humanize(text) {
    return String(text || '')
      .replaceAll('_', ' ')
      .replace(/^./, (character) => character.toUpperCase());
  }

  const CLAIM_NAMES = {
    content_identity: 'Content scope',
    integrity: 'Integrity & freshness',
    provenance: 'Provenance',
    source_identity: 'Source identity',
    manipulation: 'Manipulation signals',
    context: 'Context',
    live_presence: 'Live presence',
    intent_consent: 'Intent & action binding',
  };

  function humanizeClaim(claim) {
    return CLAIM_NAMES[claim] || humanize(claim);
  }

  function whenReady(listener) {
    if (bootstrapValue) {
      listener(bootstrapValue);
      return;
    }
    bootstrapListeners.push(listener);
  }

  // A rejected IPC call is shown in place rather than thrown away.
  function reportError(node, error) {
    if (!node) return;
    node.textContent = error?.message || 'That action could not be completed.';
  }

  window.Lab = Object.freeze({
    bridge,
    clear,
    el,
    formatClock,
    formatConfidence,
    formatMs,
    formatPercent,
    humanize,
    humanizeClaim,
    reportError,
    whenReady,
  });

  const tabs = {
    monitor: {
      button: document.querySelector('#monitorTabButton'),
      panel: document.querySelector('#monitorTab'),
    },
    log: {
      button: document.querySelector('#logTabButton'),
      panel: document.querySelector('#logTab'),
    },
    trainer: {
      button: document.querySelector('#trainerTabButton'),
      panel: document.querySelector('#trainerTab'),
    },
  };

  function selectTab(name) {
    for (const [key, tab] of Object.entries(tabs)) {
      const active = key === name;
      tab.button.classList.toggle('active', active);
      tab.button.setAttribute('aria-selected', String(active));
      tab.panel.classList.toggle('hidden', !active);
    }
  }

  for (const [name, tab] of Object.entries(tabs)) {
    tab.button.addEventListener('click', () => selectTab(name));
  }

  const tracingToggle = document.querySelector('#tracingToggle');
  tracingToggle.addEventListener('change', () => {
    bridge.setTracing(tracingToggle.checked).catch(() => {
      tracingToggle.checked = !tracingToggle.checked;
    });
  });

  function publishBootstrap(bootstrap) {
    bootstrapValue = bootstrap;
    tracingToggle.checked = Boolean(bootstrap.tracingEnabled);
    for (const listener of bootstrapListeners.splice(0)) listener(bootstrap);
  }

  bridge
    .ready()
    .then(publishBootstrap)
    .catch(() =>
      publishBootstrap({
        tracingEnabled: false,
        history: [],
        scenarios: [],
        manipulationTypes: [],
        defaultRights: {},
        corpus: null,
      })
    );
})();
