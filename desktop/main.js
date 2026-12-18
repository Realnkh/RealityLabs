const fs = require('node:fs/promises');
const path = require('node:path');
const {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  ipcMain,
  session,
} = require('electron');

const {
  isArmedDisplayCaptureRequest,
  isVideoCaptureCapability,
} = require('./capture-permissions');
const { runValidationSession } = require('../src/orchestration/validation-session');
const {
  PROBE_SCENARIOS,
  buildProbeRequest,
} = require('../src/orchestration/probe');
const {
  describeAsset,
  normalizeAsset,
} = require('../src/adapters/file-inspect');
const {
  buildCorpus,
  isMediaPath,
} = require('../src/training/media-scan');
const {
  DATASET_MANIPULATION_TYPES,
  DEFAULT_RIGHTS,
  exportWarnings,
  manifestRows,
  normalizeLabelEntry,
  normalizeRights,
  normalizeSession,
  summarize,
  toCsv,
} = require('../src/training/label-store');
const {
  BOUNDARY_KINDS,
  BOUNDARY_SIGNALS,
  boundaryExportWarnings,
  normalizeRegionList,
  regionExportWarnings,
  summarizeBoundaries,
  summarizeRegions,
  toBoundaryCsv,
  toRegionCsv,
  toYoloLabelFiles,
  yoloDataYaml,
} = require('../src/training/region-store');
const {
  normalizeLightingModelResult,
} = require('../src/layers/layer-06-manipulation-analysis/layer-06a-lighting-consistency/model-result');
const {
  normalizeFacialMappingModelResult,
} = require('../src/layers/layer-06-manipulation-analysis/layer-06b-facial-mapping-consistency/model-result');
const {
  normalizeSyntheticMediaModelResult,
} = require('../src/layers/layer-06-manipulation-analysis/layer-06c-synthetic-media-detection/model-result');
const {
  normalizeProcessingProfileResult,
} = require('../src/layers/layer-06-manipulation-analysis/layer-06d-processing-profile/model-result');
const {
  normalizeCompositeBoundaryModelResult,
} = require('../src/layers/layer-06-manipulation-analysis/layer-06e-composite-boundary-consistency/model-result');
const {
  normalizeContextAnalysisResult,
} = require('../src/layers/layer-07-context-corroboration/context-result');

const EXPANDED_SIZE = Object.freeze({ width: 500, height: 720 });
const COLLAPSED_SIZE = Object.freeze({ width: 500, height: 86 });
const LAB_SIZE = Object.freeze({ width: 1200, height: 840 });

const TRACE_HISTORY_LIMIT = 25;
const MAX_CORPUS_FILES = 20_000;
const MAX_SCAN_DEPTH = 8;
const MAX_MEDIA_BYTES = 32 * 1024 * 1024;
// An inspected file is read whole so it can be digested in one pass. The cap
// keeps that read bounded; a streaming digest would lift it if it ever matters.
const MAX_INSPECT_BYTES = 64 * 1024 * 1024;
// How far back Layer 4 can look for a recurring frame. At the 3–8s sample
// cadence this is roughly one to four minutes of history.
const MAX_PERCEPTUAL_HISTORY = 32;
const INSPECTABLE_EXTENSIONS = Object.freeze([
  'jpg',
  'jpeg',
  'png',
  'gif',
  'webp',
  'bmp',
  'tif',
  'tiff',
  'heic',
  'heif',
  'avif',
  'mp4',
  'm4v',
  'mov',
  'pdf',
]);
const SKIP_DIRECTORIES = new Set([
  'node_modules',
  '.git',
  '.venv',
  'venv',
  '__pycache__',
]);

let overlayWindow = null;
let labWindow = null;
let selectedSourceId = null;
let captureConsentArmed = false;
const captureDebugEnabled = process.argv.includes('--debug-capture');
const openLabOnStart = process.argv.includes('--open-lab');

// Pipeline traces are held in memory for the monitor and are never written to
// disk. They are cleared when the monitor closes.
let traceHistory = [];
let labTracingEnabled = true;

// The labeling workbench can only reach files under a folder the user picked in
// a native dialog. The renderer addresses samples by opaque id; it never sends a
// path, so it cannot ask for anything outside this root.
let corpusRoot = null;
let corpusItems = new Map();
let corpusSummary = null;

const PERCEPTUAL_HASH_PATTERN = /^[0-9a-f]{16}$/;

function isPerceptualHash(value) {
  return typeof value === 'string' && PERCEPTUAL_HASH_PATTERN.test(value);
}

function captureDebug(message, details = {}) {
  if (captureDebugEnabled) {
    console.info(`[capture] ${message}`, details);
  }
}

function isSenderOf(window, event) {
  return Boolean(
    window && !window.isDestroyed() && event.sender === window.webContents
  );
}

// Capture, consent, and analysis stay bound to the overlay. The monitor window
// is trusted for its own channels only and can never arm or start a capture.
function assertOverlaySender(event) {
  if (!isSenderOf(overlayWindow, event)) {
    throw new Error('Rejected IPC call from an untrusted sender.');
  }
}

function assertLabSender(event) {
  if (!isSenderOf(labWindow, event)) {
    throw new Error('Rejected IPC call from an untrusted sender.');
  }
}

function labIsOpen() {
  return Boolean(labWindow && !labWindow.isDestroyed());
}

function tracingActive() {
  return labIsOpen() && labTracingEnabled;
}

function publishTrace(trace) {
  traceHistory = [...traceHistory, trace].slice(-TRACE_HISTORY_LIMIT);
  if (labIsOpen()) {
    labWindow.webContents.send('lab:trace', trace);
  }
}

// A trace goes to the monitor, not back to the overlay: the overlay has no use
// for it and there is no reason to widen that reply.
function withoutTrace(result) {
  if (!result.trace) return result;
  const { trace, ...rest } = result;
  publishTrace(trace);
  return rest;
}

async function listCaptureSources() {
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 320, height: 180 },
    fetchWindowIcons: true,
  });

  return sources
    .filter((source) => source.name !== overlayWindow?.getTitle())
    .map((source) => ({
    id: source.id,
    name: source.name,
    displayId: source.display_id,
    thumbnail: source.thumbnail.toDataURL(),
    appIcon:
      source.appIcon && !source.appIcon.isEmpty()
        ? source.appIcon.toDataURL()
        : null,
    }));
}

function registerIpcHandlers() {
  const reviewClaim = require('./claim-review').createReviewer();
  ipcMain.handle('analysis:review-claim', (event, input) => {
    assertOverlaySender(event);
    return reviewClaim(input);
  });

  ipcMain.handle('capture:list-sources', async (event) => {
    assertOverlaySender(event);
    return listCaptureSources();
  });

  ipcMain.handle('capture:select-source', async (event, sourceId) => {
    assertOverlaySender(event);
    if (typeof sourceId !== 'string' || sourceId.length > 256) {
      throw new TypeError('Invalid capture source.');
    }

    const sources = await listCaptureSources();
    if (!sources.some((source) => source.id === sourceId)) {
      throw new Error('The selected capture source is no longer available.');
    }

    selectedSourceId = sourceId;
    captureConsentArmed = true;
    return { selected: true };
  });

  ipcMain.handle('analysis:evaluate-frame', async (event, payload) => {
    assertOverlaySender(event);

    if (!payload || typeof payload !== 'object') {
      throw new TypeError('Invalid frame payload.');
    }

    const pointsOfInterest = Array.isArray(payload.pointsOfInterest)
      ? payload.pointsOfInterest
          .slice(0, 12)
          .map((point) => {
            const bounds = {
              x: Number(point?.bounds?.x),
              y: Number(point?.bounds?.y),
              width: Number(point?.bounds?.width),
              height: Number(point?.bounds?.height),
            };
            const validBounds =
              Object.values(bounds).every(Number.isFinite) &&
              bounds.x >= 0 &&
              bounds.y >= 0 &&
              bounds.width > 0 &&
              bounds.height > 0 &&
              bounds.x + bounds.width <= 1.001 &&
              bounds.y + bounds.height <= 1.001;
            if (!validBounds) return null;

            return {
              clientDetectionId:
                typeof point.clientDetectionId === 'string'
                  ? point.clientDetectionId.slice(0, 80)
                  : null,
              kind:
                typeof point.kind === 'string'
                  ? point.kind.slice(0, 80)
                  : 'candidate_content_region',
              label:
                typeof point.label === 'string'
                  ? point.label.slice(0, 80)
                  : 'Possible content',
              confidence: Math.max(
                0,
                Math.min(1, Number(point.confidence) || 0)
              ),
              bounds,
              visibleFraction: Math.max(
                0,
                Math.min(1, Number(point.visibleFraction) || 0)
              ),
              discoveryMethod:
                typeof point.discoveryMethod === 'string'
                  ? point.discoveryMethod.slice(0, 120)
                  : 'unknown',
            };
          })
          .filter(Boolean)
      : [];

    const safePayload = {
      intent: ['inspect', 'monitor', 'guard'].includes(payload.intent)
        ? payload.intent
        : 'monitor',
      source: {
        id:
          typeof payload.source?.id === 'string'
            ? payload.source.id.slice(0, 256)
            : 'unknown',
        name:
          typeof payload.source?.name === 'string'
            ? payload.source.name.slice(0, 160)
            : 'Unknown source',
      },
      frame: {
        width: Number(payload.frame?.width) || 0,
        height: Number(payload.frame?.height) || 0,
        sampledAt: Number(payload.frame?.sampledAt) || Date.now(),
        fingerprint:
          typeof payload.frame?.fingerprint === 'string'
            ? payload.frame.fingerprint.slice(0, 128)
            : '',
        previousFingerprint:
          typeof payload.frame?.previousFingerprint === 'string'
            ? payload.frame.previousFingerprint.slice(0, 128)
            : '',
        perceptualHash: isPerceptualHash(payload.frame?.perceptualHash)
          ? payload.frame.perceptualHash
          : null,
        // Most-recent-first, bounded. Anything malformed is dropped rather than
        // repaired, so Layer 4 compares only well-formed hashes.
        recentPerceptualHashes: Array.isArray(
          payload.frame?.recentPerceptualHashes
        )
          ? payload.frame.recentPerceptualHashes
              .slice(0, MAX_PERCEPTUAL_HISTORY)
              .filter(isPerceptualHash)
          : [],
        lumaMean: Number(payload.frame?.lumaMean) || 0,
        lumaVariance: Number(payload.frame?.lumaVariance) || 0,
        edgeDensity: Number(payload.frame?.edgeDensity) || 0,
      },
      pointsOfInterest,
      lightingConsistencyAnalysis: normalizeLightingModelResult(
        payload.lightingConsistencyAnalysis
      ),
      facialMappingAnalysis: normalizeFacialMappingModelResult(
        payload.facialMappingAnalysis
      ),
      syntheticMediaAnalysis: normalizeSyntheticMediaModelResult(
        payload.syntheticMediaAnalysis
      ),
      processingProfileAnalysis: normalizeProcessingProfileResult(
        payload.processingProfileAnalysis
      ),
      compositeBoundaryAnalysis: normalizeCompositeBoundaryModelResult(
        payload.compositeBoundaryAnalysis
      ),
      contextAnalysis: normalizeContextAnalysisResult(
        payload.contextAnalysis
      ),
    };

    return withoutTrace(
      await runValidationSession(safePayload, { trace: tracingActive() })
    );
  });

  // Inspecting a file is a separate acquisition path, not a capture. The native
  // dialog is the consent step, and this handler deliberately never touches
  // `captureConsentArmed` or `selectedSourceId` — opening a file must not arm
  // or influence screen capture in any way.
  ipcMain.handle('inspect:open-file', async (event) => {
    assertOverlaySender(event);

    const { canceled, filePaths } = await dialog.showOpenDialog(overlayWindow, {
      title: 'Choose a file to inspect',
      properties: ['openFile'],
      filters: [
        { name: 'Media and documents', extensions: [...INSPECTABLE_EXTENSIONS] },
        { name: 'All files', extensions: ['*'] },
      ],
      message: 'Transpaency reads this file once and retains nothing.',
    });
    if (canceled || filePaths.length === 0) return { inspected: false };

    const filePath = filePaths[0];
    const stats = await fs.stat(filePath);
    if (!stats.isFile()) {
      throw new Error('That path is not a file.');
    }
    if (stats.size > MAX_INSPECT_BYTES) {
      throw new Error(
        `That file is larger than the ${MAX_INSPECT_BYTES / (1024 * 1024)}MB inspection limit.`
      );
    }

    // The bytes are read, digested, and dropped inside this call. Only the
    // descriptor continues into the pipeline, and the absolute path never
    // crosses back to the renderer — the overlay sees the base name only.
    const fileName = path.basename(filePath);
    const asset = normalizeAsset(
      describeAsset({
        bytes: await fs.readFile(filePath),
        fileName,
        sampledAt: Date.now(),
      })
    );
    if (!asset) throw new Error('That file could not be read.');

    const result = await runValidationSession(
      {
        intent: 'inspect',
        source: { id: `file:${asset.digest.slice(0, 16)}`, name: fileName },
        asset,
        pointsOfInterest: [],
        lightingConsistencyAnalysis: null,
        facialMappingAnalysis: null,
        syntheticMediaAnalysis: null,
        processingProfileAnalysis: null,
      },
      { trace: tracingActive() }
    );

    return {
      inspected: true,
      fileName,
      asset: {
        digest: asset.digest,
        byteLength: asset.byteLength,
        container: asset.container,
        containerLabel: asset.containerLabel,
        declaredExtension: asset.declaredExtension,
        containerMatchesExtension: asset.containerMatchesExtension,
      },
      ...withoutTrace(result),
    };
  });

  ipcMain.handle('overlay:open-lab', (event) => {
    assertOverlaySender(event);
    openLabWindow();
    return true;
  });

  ipcMain.handle('overlay:set-mode', (event, mode) => {
    assertOverlaySender(event);
    if (!overlayWindow || overlayWindow.isDestroyed()) return false;

    const size = mode === 'collapsed' ? COLLAPSED_SIZE : EXPANDED_SIZE;
    const currentBounds = overlayWindow.getBounds();
    const nextX = currentBounds.x + currentBounds.width - size.width;

    if (mode !== 'collapsed') {
      overlayWindow.setResizable(true);
    }
    overlayWindow.setBounds(
      {
        x: Math.max(0, nextX),
        y: currentBounds.y,
        width: size.width,
        height: size.height,
      },
      true
    );
    if (mode === 'collapsed') {
      overlayWindow.setResizable(false);
    }
    return true;
  });

  ipcMain.handle('overlay:minimize', (event) => {
    assertOverlaySender(event);
    overlayWindow?.minimize();
  });

  ipcMain.handle('overlay:close', (event) => {
    assertOverlaySender(event);
    overlayWindow?.close();
  });
}

async function scanCorpus(root) {
  const found = [];

  async function walk(directory, depth) {
    if (depth > MAX_SCAN_DEPTH || found.length >= MAX_CORPUS_FILES) return;

    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (found.length >= MAX_CORPUS_FILES) return;
      // Hidden entries and symlinks are skipped so a link cannot walk the scan
      // out of the folder the user actually chose.
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;

      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRECTORIES.has(entry.name)) await walk(absolute, depth + 1);
        continue;
      }
      if (!entry.isFile() || !isMediaPath(entry.name)) continue;

      let stats;
      try {
        stats = await fs.stat(absolute);
      } catch {
        continue;
      }
      if (stats.size > MAX_MEDIA_BYTES) continue;

      found.push({
        relativePath: path.relative(root, absolute),
        sizeBytes: stats.size,
      });
    }
  }

  await walk(root, 0);
  return found;
}

function resolveCorpusFile(sampleId) {
  const item = corpusItems.get(sampleId);
  if (!item || !corpusRoot) return null;

  const root = path.resolve(corpusRoot);
  const resolved = path.resolve(root, item.relativePath);
  const contained =
    resolved === root || resolved.startsWith(root + path.sep);

  return contained ? { item, absolutePath: resolved } : null;
}

function normalizeLabelMap(value) {
  const labels = {};
  const entries = Object.values(value || {}).slice(0, MAX_CORPUS_FILES);
  for (const entry of entries) {
    const normalized = normalizeLabelEntry(entry);
    if (normalized && corpusItems.has(normalized.sampleId)) {
      labels[normalized.sampleId] = normalized;
    }
  }
  return labels;
}

function registerLabIpcHandlers() {
  ipcMain.handle('lab:ready', (event) => {
    assertLabSender(event);
    return {
      tracingEnabled: labTracingEnabled,
      history: traceHistory,
      scenarios: PROBE_SCENARIOS,
      manipulationTypes: DATASET_MANIPULATION_TYPES,
      boundaryKinds: BOUNDARY_KINDS,
      boundarySignals: BOUNDARY_SIGNALS,
      defaultRights: DEFAULT_RIGHTS,
      corpus: corpusSummary,
      overlayMonitoring: Boolean(selectedSourceId),
    };
  });

  ipcMain.handle('lab:set-tracing', (event, enabled) => {
    assertLabSender(event);
    labTracingEnabled = Boolean(enabled);
    return labTracingEnabled;
  });

  ipcMain.handle('lab:clear-history', (event) => {
    assertLabSender(event);
    traceHistory = [];
    return true;
  });

  ipcMain.handle('lab:run-probe', async (event, options) => {
    assertLabSender(event);

    const { request, scenario } = buildProbeRequest({
      scenario:
        typeof options?.scenario === 'string'
          ? options.scenario.slice(0, 64)
          : 'baseline',
      intent: options?.intent,
    });

    // A probe takes the same normalization path as a renderer payload so the
    // monitor shows the pipeline as it actually runs, not a shortcut.
    const result = await runValidationSession(
      {
        ...request,
        asset: request.asset ? normalizeAsset(request.asset) : null,
        lightingConsistencyAnalysis: normalizeLightingModelResult(
          request.lightingConsistencyAnalysis
        ),
        facialMappingAnalysis: normalizeFacialMappingModelResult(
          request.facialMappingAnalysis
        ),
        syntheticMediaAnalysis: normalizeSyntheticMediaModelResult(
          request.syntheticMediaAnalysis
        ),
        processingProfileAnalysis: normalizeProcessingProfileResult(
          request.processingProfileAnalysis
        ),
      },
      { trace: true }
    );

    publishTrace({ ...result.trace, probe: { scenario } });
    return { scenario };
  });

  ipcMain.handle('trainer:open-corpus', async (event) => {
    assertLabSender(event);

    const { canceled, filePaths } = await dialog.showOpenDialog(labWindow, {
      title: 'Choose a folder of media to label',
      properties: ['openDirectory'],
      message: 'Transpaency reads image files from this folder only.',
    });
    if (canceled || filePaths.length === 0) return { opened: false };

    const root = filePaths[0];
    const corpus = buildCorpus(await scanCorpus(root), { seed: root });

    corpusRoot = root;
    corpusItems = new Map(corpus.items.map((item) => [item.sampleId, item]));
    corpusSummary = {
      root,
      seed: corpus.seed,
      counts: corpus.counts,
      items: corpus.items,
    };

    return { opened: true, ...corpusSummary };
  });

  ipcMain.handle('trainer:read-media', async (event, sampleId) => {
    assertLabSender(event);
    if (typeof sampleId !== 'string' || sampleId.length > 128) {
      throw new TypeError('Invalid sample id.');
    }

    const resolved = resolveCorpusFile(sampleId);
    if (!resolved) throw new Error('That sample is not in the open corpus.');

    const stats = await fs.stat(resolved.absolutePath);
    if (!stats.isFile() || stats.size > MAX_MEDIA_BYTES) {
      throw new Error('That sample is not a readable image file.');
    }

    return {
      sampleId,
      mimeType: resolved.item.mimeType,
      bytes: await fs.readFile(resolved.absolutePath),
    };
  });

  ipcMain.handle('trainer:export-manifest', async (event, payload) => {
    assertLabSender(event);
    if (!corpusRoot) throw new Error('Open a corpus folder first.');

    const labels = normalizeLabelMap(payload?.labels);
    const rights = normalizeRights(payload?.rights);
    const items = [...corpusItems.values()];
    const rows = manifestRows({ items, labels, rights });
    const warnings = exportWarnings({ rows, rights });

    if (rows.length === 0) return { written: false, rows: 0, warnings };

    const { canceled, filePath } = await dialog.showSaveDialog(labWindow, {
      title: 'Export Layer 6C manifest',
      defaultPath: path.join(corpusRoot, 'synthetic-media-manifest.csv'),
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (canceled || !filePath) {
      return { written: false, rows: rows.length, warnings };
    }

    await fs.writeFile(filePath, toCsv(rows), 'utf8');
    return {
      written: true,
      filePath,
      rows: rows.length,
      warnings,
      summary: summarize({ items, labels }),
    };
  });

  // Region annotations export as a YOLO label set plus a CSV. The CSV is the
  // complete record; the label files are only the regions whose ground truth is
  // known, because an inferred box is a judgement and must not train a detector.
  ipcMain.handle('trainer:export-regions', async (event, payload) => {
    assertLabSender(event);
    if (!corpusRoot) throw new Error('Open a corpus folder first.');

    const regions = normalizeRegionList(payload?.regions, {
      limit: MAX_CORPUS_FILES,
    }).filter((region) => corpusItems.has(region.sampleId));
    const warnings = regionExportWarnings(regions);

    if (regions.length === 0) {
      return { written: false, reason: 'No regions have been annotated.', warnings };
    }

    const { canceled, filePaths } = await dialog.showOpenDialog(labWindow, {
      title: 'Choose a folder for the region annotations',
      properties: ['openDirectory', 'createDirectory'],
      message: 'Label files and a CSV are written here. No media is copied.',
    });
    if (canceled || filePaths.length === 0) {
      return { written: false, reason: 'Export cancelled.', warnings };
    }

    const directory = filePaths[0];
    const labelDirectory = path.join(directory, 'labels');
    await fs.mkdir(labelDirectory, { recursive: true });

    const labelFiles = toYoloLabelFiles(regions);
    for (const file of labelFiles) {
      const item = corpusItems.get(file.sampleId);
      if (!item) continue;
      // Named after the media file so the label sits beside its image in the
      // usual YOLO layout, with directory separators flattened.
      const stem = item.relativePath
        .replace(/\.[^.]+$/, '')
        .replaceAll(/[\\/]/g, '__');
      await fs.writeFile(
        path.join(labelDirectory, `${stem}.txt`),
        file.contents,
        'utf8'
      );
    }

    await fs.writeFile(
      path.join(directory, 'data.yaml'),
      yoloDataYaml({ root: '.' }),
      'utf8'
    );
    await fs.writeFile(
      path.join(directory, 'regions.csv'),
      toRegionCsv(regions),
      'utf8'
    );

    // 6E's supervision, from the same boxes but never through the same label
    // space. Its own file so that a detector run and a boundary run cannot be
    // pointed at each other's ground truth by accident.
    const boundarySummary = summarizeBoundaries(regions);
    if (boundarySummary.trainable > 0) {
      await fs.writeFile(
        path.join(directory, 'boundaries.csv'),
        toBoundaryCsv(regions),
        'utf8'
      );
    }

    return {
      written: true,
      directory,
      labelFiles: labelFiles.length,
      rows: regions.length,
      warnings: [...warnings, ...boundaryExportWarnings(regions)],
      summary: summarizeRegions(regions),
      boundarySummary,
    };
  });

  ipcMain.handle('trainer:save-session', async (event, payload) => {
    assertLabSender(event);

    const session = normalizeSession(payload);
    if (!session) throw new TypeError('Invalid labeling session.');

    const { canceled, filePath } = await dialog.showSaveDialog(labWindow, {
      title: 'Save labeling session',
      defaultPath: path.join(
        corpusRoot || app.getPath('documents'),
        'label-session.json'
      ),
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (canceled || !filePath) return { written: false };

    await fs.writeFile(filePath, `${JSON.stringify(session, null, 2)}\n`, 'utf8');
    return { written: true, filePath };
  });

  ipcMain.handle('trainer:load-session', async (event) => {
    assertLabSender(event);

    const { canceled, filePaths } = await dialog.showOpenDialog(labWindow, {
      title: 'Open labeling session',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (canceled || filePaths.length === 0) return { loaded: false };

    const stats = await fs.stat(filePaths[0]);
    if (!stats.isFile() || stats.size > MAX_MEDIA_BYTES) {
      throw new Error('That file is not a labeling session.');
    }

    let parsed;
    try {
      parsed = JSON.parse(await fs.readFile(filePaths[0], 'utf8'));
    } catch {
      throw new Error('That file is not valid JSON.');
    }

    const session = normalizeSession(parsed);
    if (!session) throw new Error('That file is not a labeling session.');

    return { loaded: true, session, filePath: filePaths[0] };
  });
}

function configureCaptureSession() {
  const isOverlayContents = (webContents) =>
    Boolean(
      overlayWindow &&
        !overlayWindow.isDestroyed() &&
        webContents === overlayWindow.webContents
    );

  session.defaultSession.setPermissionCheckHandler(
    (webContents, permission, requestingOrigin, details) => {
      const allowed = Boolean(
        isOverlayContents(webContents) &&
          isVideoCaptureCapability(permission, details)
      );
      captureDebug('permission check', {
        permission,
        requestingOrigin,
        requestingUrl: details?.requestingUrl,
        mediaType: details?.mediaType,
        mediaTypes: details?.mediaTypes,
        hasWebContents: Boolean(webContents),
        isOverlay: isOverlayContents(webContents),
        allowed,
      });
      return allowed;
    }
  );

  session.defaultSession.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
      const allowed = Boolean(
        isOverlayContents(webContents) &&
          isArmedDisplayCaptureRequest(permission, details, {
            captureConsentArmed,
            selectedSourceId,
          })
      );
      captureDebug('permission request', {
        permission,
        mediaTypes: details?.mediaTypes,
        isOverlay: isOverlayContents(webContents),
        allowed,
      });
      callback(allowed);
    }
  );

  session.defaultSession.setDisplayMediaRequestHandler(
    async (request, callback) => {
      try {
        captureDebug('display media requested', { selectedSourceId });
        const isOverlayFrame =
          overlayWindow &&
          !overlayWindow.isDestroyed() &&
          request.frame === overlayWindow.webContents.mainFrame;

        if (!captureConsentArmed || !selectedSourceId || !isOverlayFrame) {
          callback({});
          return;
        }

        const sources = await desktopCapturer.getSources({
          types: ['screen', 'window'],
        });
        const selectedSource = sources.find(
          (source) => source.id === selectedSourceId
        );

        if (!selectedSource) {
          selectedSourceId = null;
          captureConsentArmed = false;
          callback({});
          return;
        }

        captureConsentArmed = false;
        callback({ video: selectedSource });
      } catch {
        captureConsentArmed = false;
        callback({});
      }
    }
  );
}

function createOverlayWindow() {
  const { workArea } = require('electron').screen.getPrimaryDisplay();

  overlayWindow = new BrowserWindow({
    width: COLLAPSED_SIZE.width,
    height: COLLAPSED_SIZE.height,
    minWidth: COLLAPSED_SIZE.width,
    minHeight: COLLAPSED_SIZE.height,
    x: workArea.x + workArea.width - COLLAPSED_SIZE.width - 20,
    y: workArea.y + 20,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    thickFrame: false,
    alwaysOnTop: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: 'Transpaency',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  overlayWindow.setAlwaysOnTop(true, 'floating');
  overlayWindow.setContentProtection(true);
  overlayWindow.setHasShadow(false);
  overlayWindow.setMenuBarVisibility(false);

  overlayWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  overlayWindow.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });

  overlayWindow.once('ready-to-show', () => {
    overlayWindow?.show();
  });

  overlayWindow.on('closed', () => {
    overlayWindow = null;
    selectedSourceId = null;
    captureConsentArmed = false;
  });

  overlayWindow.loadFile(path.join(__dirname, 'app', 'index.html'));
}

function openLabWindow() {
  if (labIsOpen()) {
    labWindow.show();
    labWindow.focus();
    return labWindow;
  }

  labWindow = new BrowserWindow({
    width: LAB_SIZE.width,
    height: LAB_SIZE.height,
    minWidth: 900,
    minHeight: 620,
    title: 'Transpaency Lab',
    backgroundColor: '#0b1620',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'lab-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  // The lab shows evidence about what is on screen, so it excludes itself from
  // capture for the same reason the overlay does.
  labWindow.setContentProtection(true);
  labWindow.setMenuBarVisibility(false);
  labWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  labWindow.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });

  labWindow.once('ready-to-show', () => {
    labWindow?.show();
  });

  labWindow.on('closed', () => {
    labWindow = null;
    // Traces exist for the open monitor. Closing it discards them.
    traceHistory = [];
    corpusRoot = null;
    corpusItems = new Map();
    corpusSummary = null;
  });

  labWindow.loadFile(path.join(__dirname, 'lab', 'index.html'));
  return labWindow;
}

app.whenReady().then(() => {
  registerIpcHandlers();
  registerLabIpcHandlers();
  configureCaptureSession();
  createOverlayWindow();
  if (openLabOnStart) openLabWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createOverlayWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
