function isVideoCaptureCapability(permission, details = {}) {
  if (permission === 'display-capture') return true;
  return permission === 'media' && details.mediaType === 'video';
}

function isArmedDisplayCaptureRequest(
  permission,
  details = {},
  { captureConsentArmed = false, selectedSourceId = null } = {}
) {
  if (!captureConsentArmed || !selectedSourceId) return false;
  if (permission === 'display-capture') return true;

  const mediaTypes = Array.isArray(details.mediaTypes)
    ? details.mediaTypes
    : [];
  const requestsAudio = mediaTypes.includes('audio');

  return permission === 'media' && !requestsAudio;
}

module.exports = {
  isArmedDisplayCaptureRequest,
  isVideoCaptureCapability,
};

