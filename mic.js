const statusEl = document.getElementById('status');
navigator.mediaDevices.getUserMedia({ audio: true })
  .then((stream) => {
    stream.getTracks().forEach((t) => t.stop());
    statusEl.textContent = 'Microphone allowed. You can close this tab and press Start again.';
    setTimeout(() => window.close(), 1500);
  })
  .catch((err) => {
    statusEl.textContent = 'Microphone blocked: ' + err.message +
      '. Allow it from the lock icon in the address bar, then reload this page.';
  });
