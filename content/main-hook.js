// Runs in the page's own JS world at document_start. Its only job is to
// notice when the page turns on Encrypted Media Extensions (DRM), so the
// extension can say the video is protected. It does not touch the media.
(() => {
  let keySystem = '';
  const post = ks => window.postMessage({ __streamtote: 'eme', keySystem: ks || keySystem || 'unknown' }, '*');

  const rmksa = navigator.requestMediaKeySystemAccess;
  if (rmksa) {
    // Players often probe key systems without using them, so just remember it.
    navigator.requestMediaKeySystemAccess = function (ks) {
      keySystem = ks;
      return rmksa.apply(this, arguments);
    };
  }

  const setMediaKeys = HTMLMediaElement.prototype.setMediaKeys;
  if (setMediaKeys) {
    HTMLMediaElement.prototype.setMediaKeys = function (mediaKeys) {
      if (mediaKeys) {
        this.setAttribute('data-streamtote-drm', '1');
        post();
      }
      return setMediaKeys.apply(this, arguments);
    };
  }

  // Fired when the browser meets encrypted media data.
  document.addEventListener('encrypted', e => {
    if (e.target && e.target.setAttribute) e.target.setAttribute('data-streamtote-drm', '1');
    post();
  }, true);
})();
