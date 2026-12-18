const bridge = window.transpaency;
const poiDiscovery = window.PoiDiscovery;
const frameHash = window.FrameHash;

const ACTIVE_SCAN_DELAY_MS = 3_000;
const STABLE_SCAN_DELAY_MS = 8_000;
// Kept in the renderer alongside the pixels. Only the hashes are sent, and
// Layer 4 decides what the distances between them mean.
const PERCEPTUAL_HISTORY_LIMIT = 32;

const state = {
  sources: [],
  selectedSource: null,
  stream: null,
  monitoring: false,
  sampling: false,
  sampleTimer: null,
  previousFingerprint: '',
  perceptualHistory: [],
  stableScanCount: 0,
  inspecting: false,
  collapsed: true,
};

const elements = {
  app: document.querySelector('#app'),
  collapsedOrb: document.querySelector('#collapsedOrb'),
  orbState: document.querySelector('#orbState'),
  barStatusText: document.querySelector('#barStatusText'),
  barPrivacyText: document.querySelector('#barPrivacyText'),
  collapseButton: document.querySelector('#collapseButton'),
  closeButton: document.querySelector('#closeButton'),
  labButton: document.querySelector('#labButton'),
  refreshSourcesButton: document.querySelector('#refreshSourcesButton'),
  sourceSelect: document.querySelector('#sourceSelect'),
  previewWrap: document.querySelector('.preview-wrap'),
  sourceThumbnail: document.querySelector('#sourceThumbnail'),
  previewVideo: document.querySelector('#previewVideo'),
  previewEmpty: document.querySelector('#previewEmpty'),
  captureLabel: document.querySelector('#captureLabel'),
  analysisCanvas: document.querySelector('#analysisCanvas'),
  poiOverlay: document.querySelector('#poiOverlay'),
  monitorBadge: document.querySelector('#monitorBadge'),
  monitorButton: document.querySelector('#monitorButton'),
  monitorButtonLabel: document.querySelector('#monitorButtonLabel'),
  inspectButton: document.querySelector('#inspectButton'),
  inspectButtonLabel: document.querySelector('#inspectButtonLabel'),
  assetDetail: document.querySelector('#assetDetail'),
  assuranceBadge: document.querySelector('#assuranceBadge'),
  assessmentSummary: document.querySelector('#assessmentSummary'),
  claimList: document.querySelector('#claimList'),
  lastSample: document.querySelector('#lastSample'),
  visualActivity: document.querySelector('#visualActivity'),
};

function setSummary(message, tone = 'unresolved') {
  elements.assessmentSummary.classList.toggle('supported', tone === 'supported');
  const paragraph = elements.assessmentSummary.querySelector('p');
  paragraph.textContent = message;
}

function updateCompactBar() {
  if (state.monitoring) {
    elements.barStatusText.textContent = state.selectedSource
      ? `Watching · ${state.selectedSource.name}`
      : 'Watching selected source';
    elements.barPrivacyText.textContent = 'Screen live';
    return;
  }

  if (state.selectedSource) {
    elements.barStatusText.textContent = `Selected · ${state.selectedSource.name}`;
    elements.barPrivacyText.textContent = 'Capture off';
    return;
  }

  elements.barStatusText.textContent = 'Ready · capture is off';
  elements.barPrivacyText.textContent = 'Screen idle';
}

// One observation is shown at a time. A live capture and a file inspection are
// two different observations, and interleaving them in one panel would leave the
// claim list describing something other than what the header says.
function setInspectAvailability() {
  const busy = state.monitoring || state.inspecting;
  elements.inspectButton.disabled = busy;
  elements.inspectButtonLabel.textContent = state.monitoring
    ? 'Stop monitoring to inspect a file'
    : state.inspecting
      ? 'Reading…'
      : 'Choose a file…';
}

function setMonitoringUi(isMonitoring) {
  state.monitoring = isMonitoring;
  setInspectAvailability();
  elements.previewWrap.classList.toggle('monitoring', isMonitoring);
  elements.monitorBadge.classList.toggle('live', isMonitoring);
  elements.monitorBadge.classList.toggle('idle', !isMonitoring);
  elements.monitorBadge.lastChild.textContent = isMonitoring ? ' Live' : ' Off';
  elements.monitorButton.classList.toggle('stop', isMonitoring);
  elements.monitorButtonLabel.textContent = isMonitoring
    ? 'Stop monitoring'
    : 'Start monitoring';
  elements.orbState.classList.toggle('live', isMonitoring);
  updateCompactBar();
}

function setCollapsed(collapsed) {
  state.collapsed = collapsed;
  elements.app.classList.toggle('collapsed', collapsed);
  bridge.setOverlayMode(collapsed ? 'collapsed' : 'expanded').catch(() => {});
}

function selectedSourceFromControl() {
  return state.sources.find(
    (source) => source.id === elements.sourceSelect.value
  );
}

async function loadSources() {
  if (!state.monitoring) {
    state.selectedSource = null;
    elements.sourceThumbnail.removeAttribute('src');
    elements.previewWrap.classList.remove('has-thumbnail');
    elements.captureLabel.textContent = 'No capture';
    elements.monitorButton.disabled = true;
    updateCompactBar();
  }

  elements.sourceSelect.disabled = true;
  elements.sourceSelect.replaceChildren(
    new Option('Loading available sources…', '')
  );

  try {
    state.sources = await bridge.listCaptureSources();
    const placeholder = new Option('Select a screen or window', '');
    elements.sourceSelect.replaceChildren(placeholder);

    for (const source of state.sources) {
      const kind = source.id.startsWith('screen:') ? 'Screen' : 'Window';
      elements.sourceSelect.append(
        new Option(`${kind} · ${source.name}`, source.id)
      );
    }

    elements.sourceSelect.disabled = state.sources.length === 0;
    if (state.sources.length === 0) {
      elements.sourceSelect.replaceChildren(
        new Option('No capturable sources found', '')
      );
      setSummary(
        'No screen or window sources are available. Check operating-system capture permissions.'
      );
    }
  } catch (error) {
    elements.sourceSelect.replaceChildren(
      new Option('Could not load screen sources', '')
    );
    setSummary(error.message || 'Screen source discovery failed.');
  }
}

async function startMonitoring() {
  const source = selectedSourceFromControl();
  if (!source) return;

  elements.monitorButton.disabled = true;
  setSummary('Requesting permission for the selected source…');

  try {
    await bridge.selectCaptureSource(source.id);
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        frameRate: { ideal: 6, max: 12 },
      },
      audio: false,
    });

    state.selectedSource = source;
    state.stream = stream;
    state.previousFingerprint = '';
    state.perceptualHistory = [];
    state.stableScanCount = 0;
    elements.previewVideo.srcObject = stream;
    await elements.previewVideo.play();
    elements.previewWrap.classList.add('has-video');
    elements.captureLabel.textContent = 'Live · local';
    setMonitoringUi(true);
    setSummary(
      'Observation is bound to the selected source. Deeper checks remain unresolved until providers are connected.',
      'supported'
    );

    const [videoTrack] = stream.getVideoTracks();
    videoTrack?.addEventListener('ended', stopMonitoring, { once: true });

    await sampleFrame();
  } catch (error) {
    stopMonitoring();
    setSummary(
      error?.name === 'NotAllowedError'
        ? 'Capture permission was not granted. Nothing is being observed.'
        : error?.message || 'The selected source could not be captured.'
    );
  } finally {
    elements.monitorButton.disabled = false;
  }
}

function stopMonitoring() {
  if (state.sampleTimer) {
    window.clearTimeout(state.sampleTimer);
    state.sampleTimer = null;
  }

  if (state.stream) {
    for (const track of state.stream.getTracks()) track.stop();
  }

  state.stream = null;
  state.previousFingerprint = '';
  state.perceptualHistory = [];
  state.stableScanCount = 0;
  elements.previewVideo.srcObject = null;
  elements.previewWrap.classList.remove('has-video');
  elements.captureLabel.textContent = state.selectedSource
    ? 'Selected · not live'
    : 'No capture';
  setMonitoringUi(false);
  elements.lastSample.textContent = '—';
  elements.visualActivity.textContent = '—';
  elements.poiOverlay.replaceChildren();
  setSummary('Monitoring stopped. No screen source is being observed.');
}

function hexFromBuffer(buffer) {
  return Array.from(new Uint8Array(buffer), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
}

async function summarizeFrame(video, canvas) {
  const width = 160;
  const sourceWidth = video.videoWidth || 160;
  const sourceHeight = video.videoHeight || 90;
  const height = Math.max(90, Math.round((width * sourceHeight) / sourceWidth));
  canvas.width = width;
  canvas.height = height;

  const context = canvas.getContext('2d', {
    alpha: false,
    willReadFrequently: true,
  });
  context.drawImage(video, 0, 0, width, height);

  const imageData = context.getImageData(0, 0, width, height);
  const pixels = imageData.data;
  const luminance = new Uint8Array(width * height);
  let sum = 0;
  let sumSquared = 0;
  let edgeCount = 0;

  for (let index = 0, pixel = 0; index < pixels.length; index += 4, pixel++) {
    const luma = Math.round(
      pixels[index] * 0.2126 +
        pixels[index + 1] * 0.7152 +
        pixels[index + 2] * 0.0722
    );
    luminance[pixel] = luma;
    sum += luma;
    sumSquared += luma * luma;

    if (pixel % width !== 0 && Math.abs(luma - luminance[pixel - 1]) > 28) {
      edgeCount++;
    }
  }

  const count = luminance.length;
  const mean = sum / count;
  const variance = Math.max(0, sumSquared / count - mean * mean);
  const hash = await crypto.subtle.digest('SHA-256', luminance);
  const pointsOfInterest = poiDiscovery.discoverPointsOfInterest({
    luminance,
    width,
    height,
  });

  return {
    width: sourceWidth,
    height: sourceHeight,
    sampledAt: Date.now(),
    fingerprint: hexFromBuffer(hash),
    previousFingerprint: state.previousFingerprint,
    perceptualHash: frameHash.perceptualHash({ luminance, width, height }),
    recentPerceptualHashes: [...state.perceptualHistory],
    lumaMean: Number(mean.toFixed(2)),
    lumaVariance: Number(variance.toFixed(2)),
    edgeDensity: Number((edgeCount / count).toFixed(4)),
    pointsOfInterest,
  };
}

function displayedBounds(bounds, sourceWidth, sourceHeight) {
  const containerWidth = elements.previewWrap.clientWidth;
  const containerHeight = elements.previewWrap.clientHeight;
  const scale = Math.max(
    containerWidth / sourceWidth,
    containerHeight / sourceHeight
  );
  const renderedWidth = sourceWidth * scale;
  const renderedHeight = sourceHeight * scale;
  const offsetX = (containerWidth - renderedWidth) / 2;
  const offsetY = (containerHeight - renderedHeight) / 2;

  return {
    left: offsetX + bounds.x * renderedWidth,
    top: offsetY + bounds.y * renderedHeight,
    width: bounds.width * renderedWidth,
    height: bounds.height * renderedHeight,
  };
}

function renderPointsOfInterest(points, sourceWidth, sourceHeight) {
  elements.poiOverlay.replaceChildren();

  for (const [index, point] of points.entries()) {
    const box = document.createElement('div');
    const bounds = displayedBounds(point.bounds, sourceWidth, sourceHeight);
    box.className = 'poi-box';
    box.style.left = `${bounds.left}px`;
    box.style.top = `${bounds.top}px`;
    box.style.width = `${bounds.width}px`;
    box.style.height = `${bounds.height}px`;
    box.title = `${point.label} · inferred from visible pixels`;

    const label = document.createElement('span');
    label.className = 'poi-box-label';
    label.textContent = `POI ${index + 1} · ${point.label}`;
    box.append(label);
    elements.poiOverlay.append(box);
  }

  window.requestAnimationFrame(() => {
    for (const box of elements.poiOverlay.children) {
      box.classList.add('visible');
    }
  });
}

function scheduleNextScan(delay) {
  if (!state.monitoring) return;
  if (state.sampleTimer) window.clearTimeout(state.sampleTimer);
  state.sampleTimer = window.setTimeout(() => {
    state.sampleTimer = null;
    sampleFrame();
  }, delay);
}

function humanizeClaim(claim) {
  const names = {
    content_identity: 'Content scope',
    integrity: 'Integrity & freshness',
    provenance: 'Provenance',
    source_identity: 'Source identity',
    manipulation: 'Manipulation signals',
    context: 'Context',
    live_presence: 'Live presence',
    intent_consent: 'Intent & action binding',
  };
  return names[claim] || claim.replaceAll('_', ' ');
}

function renderAssessment(result) {
  elements.assuranceBadge.textContent = result.assuranceLevel || 'A0';
  elements.claimList.replaceChildren();

  for (const assessment of result.assessments) {
    const row = document.createElement('div');
    row.className = 'claim-row';

    const name = document.createElement('span');
    name.className = 'claim-name';
    name.textContent = humanizeClaim(assessment.claim);
    name.title = assessment.explanation || '';

    const badge = document.createElement('span');
    badge.className = `claim-result ${assessment.status}`;
    badge.textContent = assessment.status.replaceAll('_', ' ');

    row.append(name, badge);
    elements.claimList.append(row);
  }

  setSummary(result.response.message, result.response.tone);
}

async function sampleFrame() {
  if (!state.monitoring || state.sampling || !state.stream) return;
  if (
    elements.previewVideo.readyState < HTMLMediaElement.HAVE_CURRENT_DATA
  ) {
    scheduleNextScan(500);
    return;
  }

  state.sampling = true;
  elements.previewWrap.classList.add('scanning');
  try {
    const frame = await summarizeFrame(
      elements.previewVideo,
      elements.analysisCanvas
    );
    // Cadence is driven by the perceptual hash rather than the exact digest.
    // A cursor blink or a ticking clock changes the digest but not the
    // perceptual hash, so backing off on a still screen now actually happens.
    const lastHash = state.perceptualHistory[0] || null;
    const activity =
      frame.perceptualHash && lastHash
        ? frame.perceptualHash === lastHash
          ? 'Stable'
          : 'Detected'
        : 'Baseline';
    state.stableScanCount =
      activity === 'Stable' ? state.stableScanCount + 1 : 0;

    const result = await bridge.evaluateFrame({
      intent: 'monitor',
      source: state.selectedSource,
      frame: {
        width: frame.width,
        height: frame.height,
        sampledAt: frame.sampledAt,
        fingerprint: frame.fingerprint,
        previousFingerprint: frame.previousFingerprint,
        lumaMean: frame.lumaMean,
        lumaVariance: frame.lumaVariance,
        edgeDensity: frame.edgeDensity,
        perceptualHash: frame.perceptualHash,
        recentPerceptualHashes: frame.recentPerceptualHashes,
      },
      pointsOfInterest: frame.pointsOfInterest,
    });
    if (!state.monitoring) return;

    state.previousFingerprint = frame.fingerprint;
    if (frame.perceptualHash) {
      state.perceptualHistory = [
        frame.perceptualHash,
        ...state.perceptualHistory,
      ].slice(0, PERCEPTUAL_HISTORY_LIMIT);
    }
    elements.lastSample.textContent = new Date(
      frame.sampledAt
    ).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    elements.visualActivity.textContent = activity;
    renderPointsOfInterest(
      result.pointsOfInterest || [],
      frame.width,
      frame.height
    );
    renderAssessment(result);
  } catch (error) {
    setSummary(error.message || 'This frame could not be evaluated.');
  } finally {
    state.sampling = false;
    elements.previewWrap.classList.remove('scanning');
    scheduleNextScan(
      state.stableScanCount >= 2
        ? STABLE_SCAN_DELAY_MS
        : ACTIVE_SCAN_DELAY_MS
    );
  }
}

function formatBytes(byteLength) {
  if (!Number.isFinite(byteLength)) return '—';
  if (byteLength < 1024) return `${byteLength} B`;
  if (byteLength < 1024 * 1024) return `${(byteLength / 1024).toFixed(1)} KB`;
  return `${(byteLength / (1024 * 1024)).toFixed(1)} MB`;
}

function renderAssetDetail(fileName, asset) {
  const rows = [
    ['File', fileName],
    ['Size', formatBytes(asset.byteLength)],
    ['Container', asset.containerLabel || 'Not recognised'],
    ['Digest', `${asset.digest.slice(0, 24)}…`],
  ];

  // Only an explicit false is a contradiction. Null means the comparison could
  // not be made, which is shown as such rather than as agreement.
  if (asset.containerMatchesExtension === false) {
    rows.push([
      'Declared',
      `${asset.declaredExtension} contradicts the container`,
    ]);
  } else if (asset.containerMatchesExtension === null) {
    rows.push(['Declared', 'Not comparable']);
  }

  elements.assetDetail.replaceChildren();
  for (const [term, value] of rows) {
    const dt = document.createElement('dt');
    dt.textContent = term;
    const dd = document.createElement('dd');
    dd.textContent = value;
    if (term === 'Declared' && asset.containerMatchesExtension === false) {
      dd.classList.add('contradiction');
    }
    elements.assetDetail.append(dt, dd);
  }
  elements.assetDetail.hidden = false;
}

async function inspectFile() {
  if (state.monitoring || state.inspecting) return;

  state.inspecting = true;
  setInspectAvailability();
  try {
    const result = await bridge.inspectFile();
    if (!result?.inspected) return;

    // A file observation has no sampled regions and no frame-to-frame activity;
    // the screen telemetry is cleared rather than left showing the last capture.
    elements.poiOverlay.replaceChildren();
    elements.visualActivity.textContent = '—';
    elements.lastSample.textContent = new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });

    renderAssetDetail(result.fileName, result.asset);
    renderAssessment(result);
  } catch (error) {
    setSummary(error.message || 'That file could not be inspected.');
  } finally {
    state.inspecting = false;
    setInspectAvailability();
  }
}

elements.sourceSelect.addEventListener('change', () => {
  state.selectedSource = selectedSourceFromControl();
  elements.monitorButton.disabled = !state.selectedSource;
  if (state.selectedSource) {
    elements.sourceThumbnail.src = state.selectedSource.thumbnail;
    elements.previewWrap.classList.add('has-thumbnail');
    elements.captureLabel.textContent = 'Selected · not live';
    setSummary(
      `Ready to observe “${state.selectedSource.name}”. Capture has not started.`
    );
  } else {
    elements.sourceThumbnail.removeAttribute('src');
    elements.previewWrap.classList.remove('has-thumbnail');
    elements.captureLabel.textContent = 'No capture';
  }
  updateCompactBar();
});

elements.monitorButton.addEventListener('click', () => {
  if (state.monitoring) stopMonitoring();
  else startMonitoring();
});

elements.inspectButton.addEventListener('click', inspectFile);
const reviewInput = document.querySelector('#reviewInput');
const reviewButton = document.querySelector('#reviewButton');
const reviewOutput = document.querySelector('#reviewOutput');
let reviewRevision = 0;
let reviewing = false;

function resetReview() {
  reviewRevision++;
  reviewOutput.replaceChildren();
  reviewButton.disabled = reviewing || !reviewInput.value.trim();
}

reviewInput.addEventListener('input', resetReview);
document.querySelector('#clearReview').addEventListener('click', () => {
  reviewInput.value = '';
  resetReview();
  reviewInput.focus();
});

reviewButton.addEventListener('click', async () => {
  const revision = reviewRevision;
  reviewing = true;
  reviewButton.disabled = true;
  reviewButton.textContent = 'Reviewing locally…';
  reviewOutput.replaceChildren();
  try {
    const result = await bridge.reviewClaim(reviewInput.value);
    if (revision !== reviewRevision) return;
    if (result.error) {
      reviewOutput.textContent = result.error;
      return;
    }
    for (const [key, label] of [
      ['question', 'Question to investigate'],
      ['source', 'Where to look'],
      ['comparison', 'What to compare'],
    ]) {
      const heading = document.createElement('strong');
      heading.textContent = label;
      reviewOutput.append(heading, result[key]);
    }
  } catch {
    if (revision === reviewRevision) reviewOutput.textContent = 'Review unavailable. Please retry.';
  } finally {
    reviewing = false;
    reviewButton.textContent = 'Suggest verification steps';
    reviewButton.disabled = !reviewInput.value.trim();
  }
});
elements.refreshSourcesButton.addEventListener('click', loadSources);
elements.labButton.addEventListener('click', () => {
  bridge.openLab().catch(() => {});
});
elements.collapseButton.addEventListener('click', () => setCollapsed(true));
elements.collapsedOrb.addEventListener('click', () => setCollapsed(false));
elements.closeButton.addEventListener('click', () => bridge.close());

window.addEventListener('beforeunload', stopMonitoring);

loadSources();
