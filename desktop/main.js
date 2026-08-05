const path = require('node:path');
const {
  app,
  BrowserWindow,
  desktopCapturer,
  ipcMain,
  session,
} = require('electron');

const {
  isArmedDisplayCaptureRequest,
  isVideoCaptureCapability,
} = require('./capture-permissions');
const { runValidationSession } = require('../src/orchestration/validation-session');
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

let overlayWindow = null;
let selectedSourceId = null;
let captureConsentArmed = false;
const captureDebugEnabled = process.argv.includes('--debug-capture');

function captureDebug(message, details = {}) {
  if (captureDebugEnabled) {
    console.info(`[capture] ${message}`, details);
  }
}

function isTrustedSender(event) {
  return Boolean(
    overlayWindow &&
      !overlayWindow.isDestroyed() &&
      event.sender === overlayWindow.webContents
  );
}

function assertTrustedSender(event) {
  if (!isTrustedSender(event)) {
    throw new Error('Rejected IPC call from an untrusted sender.');
  }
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
  ipcMain.handle('capture:list-sources', async (event) => {
    assertTrustedSender(event);
    return listCaptureSources();
  });

  ipcMain.handle('capture:select-source', async (event, sourceId) => {
    assertTrustedSender(event);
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
    assertTrustedSender(event);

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

    return runValidationSession(safePayload);
  });

  ipcMain.handle('overlay:set-mode', (event, mode) => {
    assertTrustedSender(event);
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
    assertTrustedSender(event);
    overlayWindow?.minimize();
  });

  ipcMain.handle('overlay:close', (event) => {
    assertTrustedSender(event);
    overlayWindow?.close();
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
    title: 'Reality Lens',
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

app.whenReady().then(() => {
  registerIpcHandlers();
  configureCaptureSession();
  createOverlayWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createOverlayWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
