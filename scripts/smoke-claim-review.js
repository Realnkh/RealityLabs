// Optional live integration test. Run with Electron and local Ollama.
const { app, desktopCapturer } = require('electron');
const assert = require('node:assert/strict');

desktopCapturer.getSources = async () => [];
setTimeout(() => app.exit(1), 75000);
app.once('browser-window-created', (_, win) => {
  win.show = () => {};
  win.webContents.once('did-finish-load', async () => {
    try {
      const result = await win.webContents.executeJavaScript(`(async () => {
        const input = document.querySelector('#reviewInput');
        const button = document.querySelector('#reviewButton');
        const output = document.querySelector('#reviewOutput');
        input.value = 'The city doubled its bus ridership between 2022 and 2024.';
        input.dispatchEvent(new Event('input'));
        button.click();
        while (!output.textContent) await new Promise(resolve => setTimeout(resolve, 100));
        const count = output.querySelectorAll('strong').length;
        const message = output.textContent;
        document.querySelector('#clearReview').click();
        return { count, message, cleared: !input.value && !output.textContent && button.disabled };
      })()`);
      assert.equal(result.count, 3, result.message);
      assert.ok(result.cleared);
      console.log('Local claim review and clear passed.');
      app.exit(0);
    } catch (error) {
      console.error(error);
      app.exit(1);
    }
  });
});
require('../desktop/main');
