// Run in a separate Electron process. No capture sources or user media.
const { app, desktopCapturer } = require('electron');
const os = require('node:os');
const assert = require('node:assert/strict');

async function measure() {
  const source = document.createElement('canvas');
  source.videoWidth = source.width = 1920;
  source.videoHeight = source.height = 1080;
  const ctx = source.getContext('2d', { willReadFrequently: true });
  const canvas = document.createElement('canvas');
  const samples = [];
  let withRegions = 0;
  let changed = 0;
  const warmup = 100;
  for (let i = -warmup; i < 1000; i++) {
    // Moving panel of alternating bars. Fixture drawing is outside the timer.
    ctx.fillStyle = '#222';
    ctx.fillRect(0, 0, source.width, source.height);
    ctx.fillStyle = '#eee';
    for (let x = 0; x < 720; x += 36) {
      ctx.fillRect(120 + x + ((i + warmup) % 70) * 12, 180, 18, 720);
    }
    const start = performance.now();
    const { pointsOfInterest, ...frame } = await summarizeFrame(source, canvas);
    const result = await window.transpaency.evaluateFrame({
      intent: 'monitor',
      source: { id: 'screen:1:0', name: 'Benchmark' },
      frame,
      pointsOfInterest,
    });
    const elapsed = performance.now() - start;
    const manipulation = result.assessments.find(a => a.claim === 'manipulation');
    if (!result.sessionId || manipulation?.status !== 'unresolved') {
      throw new Error('Unexpected assessment for a frame without forensic results');
    }
    if (i >= 0) {
      samples.push(elapsed);
      if (result.pointsOfInterest.length) withRegions++;
      if (frame.fingerprint !== state.previousFingerprint) changed++;
    }
    state.previousFingerprint = frame.fingerprint;
    state.perceptualHistory = [frame.perceptualHash, ...state.perceptualHistory].slice(0, 32);
  }
  return { warmup, withRegions, changed, samples };
}

desktopCapturer.getSources = async () => [];
setTimeout(() => app.exit(1), 90000);
app.once('browser-window-created', (_, win) => {
  win.show = () => {};
  win.webContents.once('did-finish-load', async () => {
    try {
      const { samples, ...counts } = await win.webContents.executeJavaScript(
        '(' + measure.toString() + ')()'
      );
      assert.equal(samples.length, 1000);
      assert.equal(counts.changed, samples.length);
      assert.ok(counts.withRegions > 0, 'Fixture should exercise region discovery');
      samples.sort((a, b) => a - b);
      const percentile = p => Number(samples[Math.ceil(p * samples.length) - 1].toFixed(2));
      console.log(JSON.stringify({
        platform: process.platform, cpu: os.cpus()[0].model,
        electron: process.versions.electron, ...counts, measured: samples.length,
        p50Ms: percentile(0.50), p95Ms: percentile(0.95), p99Ms: percentile(0.99),
      }, null, 2));
      app.exit(0);
    } catch (error) {
      console.error(error);
      app.exit(1);
    }
  });
});
require('../desktop/main');
