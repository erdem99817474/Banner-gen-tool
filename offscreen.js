function dataUrlToBlob(dataUrl) {
  const [header, body] = dataUrl.split(",");
  const mime = header.match(/data:([^;]+)/)?.[1] || "image/png";
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "bannerGen.offscreenDownload") return false;

  try {
    const blob = dataUrlToBlob(message.imageBase64);
    const url = URL.createObjectURL(blob);
    chrome.downloads.download({
      url,
      filename: message.filename,
      saveAs: false,
      conflictAction: "uniquify"
    }, (downloadId) => {
      const error = chrome.runtime.lastError;
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      if (error) {
        sendResponse({ ok: false, error: error.message });
        return;
      }
      sendResponse({ ok: true, downloadId });
    });
  } catch (error) {
    sendResponse({ ok: false, error: error.message || String(error) });
  }

  return true;
});
