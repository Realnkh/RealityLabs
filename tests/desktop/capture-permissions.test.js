const test = require('node:test');
const assert = require('node:assert/strict');

const {
  isArmedDisplayCaptureRequest,
  isVideoCaptureCapability,
} = require('../../desktop/capture-permissions');

test('allows Chromium to check video capture capability but rejects audio', () => {
  assert.equal(
    isVideoCaptureCapability('media', { mediaType: 'video' }),
    true
  );
  assert.equal(
    isVideoCaptureCapability('media', { mediaType: 'audio' }),
    false
  );
});

test('requires an explicitly armed source before granting display capture', () => {
  assert.equal(
    isArmedDisplayCaptureRequest('media', {}, {
      captureConsentArmed: false,
      selectedSourceId: 'screen:0:0',
    }),
    false
  );
  assert.equal(
    isArmedDisplayCaptureRequest('media', {}, {
      captureConsentArmed: true,
      selectedSourceId: 'screen:0:0',
    }),
    true
  );
});

test('rejects microphone access even when display capture is armed', () => {
  assert.equal(
    isArmedDisplayCaptureRequest(
      'media',
      { mediaTypes: ['audio'] },
      {
        captureConsentArmed: true,
        selectedSourceId: 'screen:0:0',
      }
    ),
    false
  );
});

