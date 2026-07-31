const DEFAULT_TARGET_URL = "https://banner-gen.lab.stg.d-cri.jp/";
const PREDICTION_URL = "https://mugen-ai-ad.d-cri.jp/cr-prediction";
const PREDICTION_LIST_URL = "https://mugen-ai-ad.d-cri.jp/cr-prediction";
const JOB_KEY = "bannerGenJob";
const PREDICTION_MONITOR_KEY = "bannerGenPredictionMonitor";
let isRunningJob = false;
let activeRunId = "";
let downloadQueue = Promise.resolve();
const DB_NAME = "BannerGenHiddenStore";
const DB_VERSION = 1;
const LOG_KEY = "bannerGenLogs";
const RUNS_KEY = "bannerGenRuns";
const BANNER_IMAGE_FOLDER = "banner gen";
const PREDICTION_FOLDER = "予測";
const RANKING_TEMPLATE = "PoC_DHC_DDAM_∞AI_依頼書.xlsx";
const POPUP_WINDOW_BOUNDS = { width: 430, height: 680, left: 80, top: 80 };
const MAX_RATE_LIMIT_RETRIES = 80;
let popupWindowId = null;

async function appendLog(line) {
  const text = `[${new Date().toLocaleTimeString()}] ${line}`;
  console.log("[BannerGen]", line);
  try {
    const data = await chrome.storage.local.get(LOG_KEY);
    const logs = [...(data[LOG_KEY] || []), text].slice(-120);
    await chrome.storage.local.set({ [LOG_KEY]: logs });
  } catch (error) {
    console.warn("[BannerGen] log storage failed", error);
  }
}

function stringify(value) {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function log(...args) {
  appendLog(args.map(stringify).join(" "));
}

function notifyUser(title, message) {
  log("Notification", { title, message });
  try {
    chrome.action?.setBadgeBackgroundColor?.({ color: "#0A84FF" });
    chrome.action?.setBadgeText?.({ text: "完了" });
    setTimeout(() => chrome.action?.setBadgeText?.({ text: "" }), 120000);
  } catch {
    // Badge is only a fallback if system notifications are hidden.
  }
  if (!chrome.notifications?.create) {
    log("Notification unavailable");
    return;
  }
  chrome.notifications.create(`bxdm-${Date.now()}-${Math.random().toString(16).slice(2)}`, {
    type: "basic",
    iconUrl: chrome.runtime.getURL("icons/icon128.png"),
    title,
    message,
    priority: 2,
    requireInteraction: true,
    silent: false
  }, () => {
    const error = chrome.runtime.lastError;
    if (error) log("Notification failed", error.message);
    else log("Notification created");
  });
}

function normalizeTabCount(value) {
  const count = Number(value);
  if (count === 100) return 30;
  return [1, 5].includes(count) ? count : 1;
}

function targetImageCount(value) {
  return Number(value) === 100 ? 100 : 0;
}

function splitAppealPoints(value) {
  const points = String(value || "")
    .split(/\r?\n+/)
    .map((point) => point.trim())
    .filter(Boolean);
  return points.length ? points : [String(value || "").trim()];
}

function appealPointFolderName(point, index = 0) {
  const text = safeFilePart(point || `訴求ポイント${index + 1}`);
  return `${String(index + 1).padStart(2, "0")}_${text}`;
}

function appealPointFolderFromRun(runOrJob = {}, index = 0) {
  const folders = runOrJob.appealPointFolders || [];
  if (folders[index]) return folders[index];
  const points = runOrJob.appealPoints || runOrJob.values?.appealPoints || [];
  return appealPointFolderName(points[index] || "", index);
}

function safeFilePart(value) {
  return String(value || "")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "_")
    .slice(0, 80) || "banner";
}

function makePredictionName(prediction = {}, batchIndex = 0, batchTotal = 1, date = new Date(), groupLabel = "") {
  const client = String(prediction.predictClient || "").trim();
  const platform = String(prediction.predictPlatform || "").trim();
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  const hh = String(date.getHours()).padStart(2, "0");
  const min = String(date.getMinutes()).padStart(2, "0");
  const base = [client, platform, groupLabel, `${yyyy}${mm}${dd}${hh}${min}`].filter(Boolean).join("_");
  return batchTotal > 1 ? `${base}_${String(batchIndex + 1).padStart(2, "0")}` : base;
}

function normalizePredictionName(value) {
  return String(value || "").replace(/[\\\s　_*＿]+/g, "");
}

function makeRunFolder(date = new Date()) {
  const stamp = date.toISOString().replace(/\..+$/, "").replace(/[-:]/g, "").replace("T", "-");
  return `BannerGen/${stamp}`;
}

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("images")) {
        db.createObjectStore("images", { keyPath: "key" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function putHiddenImage(record) {
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction("images", "readwrite");
    tx.objectStore("images").put(record);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

async function getHiddenImages(runId) {
  const db = await openDb();
  const records = await new Promise((resolve, reject) => {
    const tx = db.transaction("images", "readonly");
    const request = tx.objectStore("images").getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
  db.close();
  return records
    .filter((record) => !runId || record.runId === runId)
    .sort((a, b) => a.number - b.number);
}

async function ensureOffscreenDocument() {
  const offscreenUrl = chrome.runtime.getURL("offscreen.html");
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [offscreenUrl]
  });
  if (contexts.length) return;
  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["BLOBS"],
    justification: "Create blob URLs for generated image downloads without showing Save As dialogs."
  });
}

async function downloadBase64Image(imageBase64, filename) {
  log("download start", filename, imageBase64?.slice?.(0, 30) || "");
  try {
    return await new Promise((resolve, reject) => {
      if (!chrome.downloads?.download) {
        reject(new Error("chrome.downloads API is unavailable. Reload the extension after granting downloads permission."));
        return;
      }

      chrome.downloads.download({
        url: imageBase64,
        filename,
        saveAs: false,
        conflictAction: "uniquify"
      }, (downloadId) => {
        const error = chrome.runtime.lastError;
        if (error) {
          log("download failed", error.message);
          reject(new Error(error.message));
          return;
        }
        log("download ok", downloadId);
        resolve(downloadId);
      });
    });
  } catch (error) {
    log("download direct failed, trying offscreen", error.message || String(error));
    await ensureOffscreenDocument();
    const result = await chrome.runtime.sendMessage({
      type: "bannerGen.offscreenDownload",
      imageBase64,
      filename
    });
    if (!result?.ok) throw new Error(result?.error || "offscreen download failed");
    log("download offscreen ok", result.downloadId);
    return result.downloadId;
  }
}

async function downloadBytes(bytes, mime, filename) {
  return downloadBase64Image(dataUrlFromBytes(bytes, mime), filename);
}

async function downloadUrl(url, filename) {
  log("download url", filename, url?.slice?.(0, 80) || "");
  return new Promise((resolve, reject) => {
    if (!chrome.downloads?.download) {
      reject(new Error("chrome.downloads API is unavailable. Reload the extension after granting downloads permission."));
      return;
    }

    chrome.downloads.download({
      url,
      filename,
      saveAs: false,
      conflictAction: "uniquify"
    }, (downloadId) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
        return;
      }
      resolve(downloadId);
    });
  });
}

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function textBytes(text) {
  return new TextEncoder().encode(text);
}

function bytesText(bytes) {
  return new TextDecoder().decode(bytes);
}

function concatBytes(parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function inflateZipEntry(bytes, method) {
  if (method === 0) return bytes;
  if (method !== 8) throw new Error(`Unsupported zip method: ${method}`);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function deflateZipEntry(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function readU16(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readU32(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function writeU16(view, offset, value) {
  view.setUint16(offset, value, true);
}

function writeU32(view, offset, value) {
  view.setUint32(offset, value >>> 0, true);
}

async function unzipXlsx(buffer) {
  const bytes = new Uint8Array(buffer);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= 0; i -= 1) {
    if (readU32(bytes, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Template zip structure not found");
  const count = readU16(bytes, eocd + 10);
  let offset = readU32(bytes, eocd + 16);
  const entries = new Map();
  for (let i = 0; i < count; i += 1) {
    const method = readU16(bytes, offset + 10);
    const compressedSize = readU32(bytes, offset + 20);
    const nameLength = readU16(bytes, offset + 28);
    const extraLength = readU16(bytes, offset + 30);
    const commentLength = readU16(bytes, offset + 32);
    const localOffset = readU32(bytes, offset + 42);
    const name = bytesText(bytes.slice(offset + 46, offset + 46 + nameLength));
    const localNameLength = readU16(bytes, localOffset + 26);
    const localExtraLength = readU16(bytes, localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = bytes.slice(dataStart, dataStart + compressedSize);
    entries.set(name, await inflateZipEntry(compressed, method));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function zipXlsx(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBytes = textBytes(name);
    const compressed = await deflateZipEntry(data);
    const crc = crc32(data);
    const local = new Uint8Array(30 + nameBytes.length);
    const localView = new DataView(local.buffer);
    writeU32(localView, 0, 0x04034b50);
    writeU16(localView, 4, 20);
    writeU16(localView, 6, 0x0800);
    writeU16(localView, 8, 8);
    writeU32(localView, 14, crc);
    writeU32(localView, 18, compressed.length);
    writeU32(localView, 22, data.length);
    writeU16(localView, 26, nameBytes.length);
    local.set(nameBytes, 30);
    localParts.push(local, compressed);

    const central = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(central.buffer);
    writeU32(centralView, 0, 0x02014b50);
    writeU16(centralView, 4, 20);
    writeU16(centralView, 6, 20);
    writeU16(centralView, 8, 0x0800);
    writeU16(centralView, 10, 8);
    writeU32(centralView, 16, crc);
    writeU32(centralView, 20, compressed.length);
    writeU32(centralView, 24, data.length);
    writeU16(centralView, 28, nameBytes.length);
    writeU32(centralView, 42, offset);
    central.set(nameBytes, 46);
    centralParts.push(central);
    offset += local.length + compressed.length;
  }
  const centralOffset = offset;
  const centralBytes = concatBytes(centralParts);
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  writeU32(eocdView, 0, 0x06054b50);
  writeU16(eocdView, 8, entries.size);
  writeU16(eocdView, 10, entries.size);
  writeU32(eocdView, 12, centralBytes.length);
  writeU32(eocdView, 16, centralOffset);
  return concatBytes([...localParts, centralBytes, eocd]);
}

function addDefaultContentType(xml, extension, contentType) {
  if (xml.includes(`Extension="${extension}"`)) return xml;
  return xml.replace("</Types>", `<Default Extension="${extension}" ContentType="${contentType}"/></Types>`);
}

function addOverrideContentType(xml, partName, contentType) {
  if (xml.includes(`PartName="${partName}"`)) return xml;
  return xml.replace("</Types>", `<Override PartName="${partName}" ContentType="${contentType}"/></Types>`);
}

function ensureSheetDrawing(sheetXml) {
  let xml = sheetXml;
  if (!xml.includes("xmlns:r=")) {
    xml = xml.replace("<worksheet ", '<worksheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ');
  }
  xml = xml.replace(/<drawing\b[^>]*\/>/g, "");
  const drawing = '<drawing r:id="rId1"/>';
  const afterTags = ["pageMargins", "pageSetup", "headerFooter", "rowBreaks", "colBreaks", "customProperties", "cellWatches", "ignoredErrors", "smartTags"];
  for (let i = afterTags.length - 1; i >= 0; i -= 1) {
    const tag = afterTags[i];
    const close = new RegExp(`(<${tag}\\b[^>]*/>|<${tag}\\b[\\s\\S]*?</${tag}>)`);
    if (close.test(xml)) return xml.replace(close, `$1${drawing}`);
  }
  if (xml.includes("<extLst")) return xml.replace("<extLst", `${drawing}<extLst`);
  return xml.replace("</worksheet>", `${drawing}</worksheet>`);
}

function drawingXml(count) {
  const anchors = [];
  for (let i = 0; i < count; i += 1) {
    const row = 7 + i;
    const rid = `rId${i + 1}`;
    anchors.push(`<xdr:twoCellAnchor editAs="oneCell"><xdr:from><xdr:col>2</xdr:col><xdr:colOff>120000</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>120000</xdr:rowOff></xdr:from><xdr:to><xdr:col>3</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${row + 1}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${i + 1}" name="Ranking ${i + 1}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:twoCellAnchor>`);
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${anchors.join("")}</xdr:wsDr>`;
}

function drawingRelsXml(count, ext) {
  const rels = [];
  for (let i = 0; i < count; i += 1) {
    rels.push(`<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/ranking_${i + 1}.${ext[i]}"/>`);
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join("")}</Relationships>`;
}

function sheetRelsXml() {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawingRanking.xml"/></Relationships>';
}

function dataUrlFromBytes(bytes, mime) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.slice(i, i + 0x8000));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

async function fetchImageBytes(url) {
  const response = await fetch(url, { credentials: "include" });
  if (!response.ok) throw new Error(`Image fetch failed: ${response.status}`);
  const contentType = response.headers.get("content-type") || "image/png";
  const bytes = new Uint8Array(await response.arrayBuffer());
  const ext = contentType.includes("jpeg") || contentType.includes("jpg") ? "jpeg" : "png";
  return { bytes, ext, contentType: ext === "jpeg" ? "image/jpeg" : "image/png" };
}

function rankingWorkbookName(predictions) {
  const first = String(predictions[0]?.name || "バナーランキング").replace(/\\_/g, "_").replace(/\*/g, "_");
  return first.replace(/_?20\d{8,12}(?:_\d{2})?$/, "") || first;
}

function predictionScore(item) {
  const value = Number(item?.best?.score);
  return Number.isFinite(value) ? value : -1;
}

function scoreFilePart(score) {
  if (!Number.isFinite(Number(score)) || Number(score) < 0) return "score_unknown";
  return `${String(Math.round(Number(score) * 100) / 100).replace(".", "p")}pct`;
}

function rankedPredictionWinners(collected) {
  return collected
    .filter((item) => item?.best?.imageUrl)
    .sort((a, b) => (predictionScore(b) - predictionScore(a)) || (Number(a.batch || 0) - Number(b.batch || 0)))
    .slice(0, 10)
    .map((item, index) => ({
      ...item,
      overallRank: index + 1,
      overallScore: predictionScore(item)
    }));
}

async function createRankingWorkbook(run, collected, pointFolder = "") {
  const winners = rankedPredictionWinners(collected);
  if (!winners.length) {
    throw new Error("Excel用の最高画像が0件です。先に予測収集でbest画像を保存してください。");
  }
  log("Ranking workbook started", { winners: winners.length });

  const template = await fetch(chrome.runtime.getURL(RANKING_TEMPLATE));
  if (!template.ok) throw new Error("ランキングExcelテンプレートが見つかりません。");
  const entries = await unzipXlsx(await template.arrayBuffer());
  const imageExts = [];
  for (let i = 0; i < winners.length; i += 1) {
    const image = await fetchImageBytes(winners[i].best.imageUrl);
    imageExts.push(image.ext);
    entries.set(`xl/media/ranking_${i + 1}.${image.ext}`, image.bytes);
  }

  let contentTypes = bytesText(entries.get("[Content_Types].xml"));
  contentTypes = addDefaultContentType(contentTypes, "png", "image/png");
  contentTypes = addDefaultContentType(contentTypes, "jpeg", "image/jpeg");
  contentTypes = addOverrideContentType(contentTypes, "/xl/drawings/drawingRanking.xml", "application/vnd.openxmlformats-officedocument.drawing+xml");
  entries.set("[Content_Types].xml", textBytes(contentTypes));
  entries.set("xl/worksheets/sheet4.xml", textBytes(ensureSheetDrawing(bytesText(entries.get("xl/worksheets/sheet4.xml")))));
  entries.set("xl/worksheets/_rels/sheet4.xml.rels", textBytes(sheetRelsXml()));
  entries.set("xl/drawings/drawingRanking.xml", textBytes(drawingXml(winners.length)));
  entries.set("xl/drawings/_rels/drawingRanking.xml.rels", textBytes(drawingRelsXml(winners.length, imageExts)));

  const outputBytes = await zipXlsx(entries);
  const name = rankingWorkbookName(winners);
  const baseFolder = pointFolder ? `${run.runFolder}/${PREDICTION_FOLDER}/${pointFolder}` : `${run.runFolder}/${PREDICTION_FOLDER}`;
  const filename = `${baseFolder}/${safeFilePart(name)}.xlsx`;
  const downloadId = await downloadBytes(outputBytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", filename);
  log("Ranking workbook saved", { filename, downloadId, winners: winners.length });
  return { filename, downloadId, count: winners.length };
}

async function captureFullPageScreenshot(tabId, filename) {
  await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      window.scrollTo(0, 0);
      document.documentElement.style.overflow = "visible";
      document.body.style.overflow = "visible";
      for (const element of document.querySelectorAll("*")) {
        const style = getComputedStyle(element);
        if (element.scrollHeight > element.clientHeight + 20 && /(auto|scroll|hidden)/.test(style.overflowY)) {
          element.dataset.bannerGenOldOverflow = element.style.overflow;
          element.dataset.bannerGenOldHeight = element.style.height;
          element.dataset.bannerGenOldMaxHeight = element.style.maxHeight;
          element.style.overflow = "visible";
          element.style.height = `${element.scrollHeight}px`;
          element.style.maxHeight = "none";
        }
      }
    }
  });
  await wait(500);
  const target = { tabId };
  await chrome.debugger.attach(target, "1.3");
  try {
    const [{ result: pageSize }] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const bottoms = [...document.body.querySelectorAll("*")]
          .map((element) => element.getBoundingClientRect().bottom + window.scrollY)
          .filter((value) => Number.isFinite(value));
        return {
          width: Math.ceil(Math.max(
            document.documentElement.scrollWidth,
            document.body.scrollWidth,
            window.innerWidth
          )),
          height: Math.ceil(Math.max(
            document.documentElement.scrollHeight,
            document.body.scrollHeight,
            window.innerHeight,
            ...bottoms
          ))
        };
      }
    });
    const metrics = await chrome.debugger.sendCommand(target, "Page.getLayoutMetrics");
    const size = metrics.cssContentSize || metrics.contentSize;
    const width = Math.max(Math.ceil(size?.width || 0), pageSize?.width || 0, 1200);
    const height = Math.min(Math.max(Math.ceil(size?.height || 0), pageSize?.height || 0, 900), 20000);
    const params = {
      format: "png",
      fromSurface: true,
      captureBeyondViewport: true
    };
    params.clip = { x: 0, y: 0, width, height, scale: 1 };
    const result = await chrome.debugger.sendCommand(target, "Page.captureScreenshot", params);
    return await downloadBase64Image(`data:image/png;base64,${result.data}`, filename);
  } finally {
    try {
      await chrome.debugger.detach(target);
    } catch {
      // Already detached.
    }
  }
}

async function pressShiftS(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func: () => {
      document.body?.focus?.();
      const init = {
        key: "S",
        code: "KeyS",
        keyCode: 83,
        which: 83,
        shiftKey: true,
        bubbles: true,
        cancelable: true
      };
      document.dispatchEvent(new KeyboardEvent("keydown", init));
      window.dispatchEvent(new KeyboardEvent("keydown", init));
      document.dispatchEvent(new KeyboardEvent("keyup", init));
      window.dispatchEvent(new KeyboardEvent("keyup", init));
    }
  });
  const target = { tabId };
  await chrome.debugger.attach(target, "1.3");
  try {
    await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key: "S",
      code: "KeyS",
      windowsVirtualKeyCode: 83,
      nativeVirtualKeyCode: 83,
      modifiers: 8
    });
    await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "S",
      code: "KeyS",
      windowsVirtualKeyCode: 83,
      nativeVirtualKeyCode: 83,
      modifiers: 8
    });
  } finally {
    try {
      await chrome.debugger.detach(target);
    } catch {
      // Already detached.
    }
  }
  await wait(1000);
}

async function createRunFolder(runFolder) {
  log("Run folder reserved", `Downloads/${runFolder}`);
}

async function upsertRun(patch) {
  const data = await chrome.storage.local.get(RUNS_KEY);
  const runs = data[RUNS_KEY] || [];
  const index = runs.findIndex((run) => run.runId === patch.runId);
  const next = {
    ...(index >= 0 ? runs[index] : {}),
    ...patch,
    updatedAt: Date.now()
  };
  if (index >= 0) runs[index] = next;
  else runs.unshift(next);
  await chrome.storage.local.set({ [RUNS_KEY]: runs.slice(0, 50) });
}

async function downloadGeneratedImagesNow(images, source = {}) {
  let job = await getJob();
  const runFolder = source.runFolder || job?.runFolder || makeRunFolder();
  const appealPointIndex = Math.max(0, Number(source.appealPointIndex || 0));
  log("Received images", { count: images.length, runFolder, appealPointIndex: appealPointIndex + 1 });
  for (let i = 0; i < images.length; i += 1) {
    const image = images[i];
    if (!image?.imageBase64) continue;
    job = await getJob();
    if (job?.targetImages && Number(job.downloaded || 0) >= Number(job.targetImages)) {
      log("Skipping extra image because target reached", job.targetImages);
      continue;
    }
    const downloadedByAppealPoint = [...(job?.downloadedByAppealPoint || [])];
    const perPointTarget = Number(job?.targetImagesPerAppeal || 0);
    if (perPointTarget > 0 && Number(downloadedByAppealPoint[appealPointIndex] || 0) >= perPointTarget) {
      log("Skipping extra image because appeal point target reached", { appealPoint: appealPointIndex + 1, perPointTarget });
      continue;
    }
    const next = Number(job?.downloaded || 0) + 1;
    downloadedByAppealPoint[appealPointIndex] = Number(downloadedByAppealPoint[appealPointIndex] || 0) + 1;
    const pointNumber = Number(downloadedByAppealPoint[appealPointIndex] || 0);
    const pointFolder = appealPointFolderFromRun(job, appealPointIndex);
    const bannerFilename = `${runFolder}/${BANNER_IMAGE_FOLDER}/${pointFolder}/${pointNumber}.png`;
    await putHiddenImage({
      key: `${job?.runId || "manual"}-${next}`,
      runId: job?.runId || "manual",
      number: next,
      appealPointIndex,
      appealPointFolder: pointFolder,
      appealPointNumber: pointNumber,
      filename: bannerFilename,
      imageBase64: image.imageBase64,
      api: image.api || "",
      imageId: image.imageId || "",
      createdAt: Date.now()
    });
    log("Stored hidden image", next);
    let downloadId = job?.lastDownloadId || null;
    let downloadError = "";
    try {
      downloadId = await downloadBase64Image(image.imageBase64, bannerFilename);
      log("Auto exported image", next, downloadId);
      await upsertRun({
        runId: job?.runId || "manual",
        runFolder,
        downloaded: next,
        downloadedByAppealPoint,
        lastDownloadId: downloadId,
        path: `Downloads/${runFolder}`
      });
    } catch (error) {
      downloadError = error.message || String(error);
      log("Auto export failed", downloadError);
    }
    await saveJob({
      ...(job || {}),
      running: job?.running || false,
      done: job?.done || false,
      completed: job?.completed || 0,
      total: job?.total || 0,
      values: job?.values || {},
      runFolder,
      downloaded: next,
      downloadedByAppealPoint,
      lastDownloadId: downloadId,
      lastDownloadError: downloadError,
      updatedAt: Date.now()
    });
  }
  await maybeNotifyBannerFinished();
}

function downloadGeneratedImages(images, source = {}) {
  downloadQueue = downloadQueue.then(() => downloadGeneratedImagesNow(images, source));
  return downloadQueue;
}

function waitForTabComplete(tabId) {
  return new Promise((resolve, reject) => {
    chrome.tabs.get(tabId, (tab) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (tab?.status === "complete") {
        resolve();
        return;
      }
      const timeout = setTimeout(() => {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }, 30000);
      const listener = (updatedTabId, info) => {
        if (updatedTabId === tabId && info.status === "complete") {
          clearTimeout(timeout);
          chrome.tabs.onUpdated.removeListener(listener);
          resolve();
        }
      };
      chrome.tabs.onUpdated.addListener(listener);
    });
  });
}

function waitForTargetPage(tabId, expectedUrl, label, timeoutMs = 30 * 60 * 1000) {
  const expectedOrigin = new URL(expectedUrl).origin;
  const started = Date.now();
  let authLogged = false;

  return new Promise((resolve, reject) => {
    const check = () => {
      chrome.tabs.get(tabId, (tab) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }

        const url = tab?.url || "";
        const onTarget = url.startsWith(expectedOrigin);
        if (onTarget && tab.status === "complete") {
          resolve(tab);
          return;
        }

        if (!onTarget && !authLogged) {
          authLogged = true;
          log(`${label} authentication detected. Waiting until login finishes.`);
          chrome.tabs.update(tabId, { active: true }).catch(() => {});
        }

        if (Date.now() - started > timeoutMs) {
          reject(new Error(`${label} login wait timed out. Please login and try again.`));
          return;
        }

        setTimeout(check, 1000);
      });
    };
    check();
  });
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function findPredictionResultUrl(tabId, predictionName) {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    func: async (name) => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const normalize = (value) => String(value || "").replace(/[\\\s　_*＿]+/g, "");
      const target = normalize(name);
      const read = () => {
        const cards = [...document.querySelectorAll(".MuiCard-root, li")];
        for (const card of cards) {
          if (!normalize(card.textContent).includes(target)) continue;
          const link = [...card.querySelectorAll("a")].find((anchor) =>
            (anchor.textContent || "").includes("予測結果") ||
            anchor.querySelector(".prediction-result-button")
          );
          if (link?.href) return link.href;
        }
        return "";
      };
      const scrollables = () => [
        document.scrollingElement || document.documentElement,
        ...[...document.querySelectorAll("*")]
          .filter((element) => element.scrollHeight > element.clientHeight + 120)
          .sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight))
      ].filter(Boolean);

      for (let i = 0; i < 35; i += 1) {
        const hit = read();
        if (hit) return hit;
        let moved = false;
        for (const element of scrollables().slice(0, 4)) {
          const before = element.scrollTop;
          element.scrollTop = Math.min(element.scrollTop + Math.max(500, element.clientHeight * 0.85), element.scrollHeight);
          if (element.scrollTop !== before) moved = true;
        }
        window.scrollBy(0, Math.max(500, window.innerHeight * 0.85));
        await sleep(moved ? 500 : 900);
      }
      return "";
    },
    args: [predictionName]
  });
  return result?.result || "";
}

async function scanPredictionResultsInTab(tabId, targetNames = []) {
  await waitForTargetPage(tabId, PREDICTION_LIST_URL, "Prediction list");
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    func: async (names) => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const normalize = (value) => String(value || "").replace(/[\\\s　_*＿]+/g, "");
      const targets = names.map(normalize).filter(Boolean);
      const found = new Map();
      const scrollables = () => [
        document.scrollingElement || document.documentElement,
        ...[...document.querySelectorAll("*")]
          .filter((element) => element.scrollHeight > element.clientHeight + 120)
          .sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight))
      ].filter(Boolean);
      const readCards = () => {
        const cards = [...document.querySelectorAll(".MuiCard-root")];
        for (const card of cards) {
          const name = card.querySelector(".card-name-container span")?.textContent?.trim() || "";
          const link = [...card.querySelectorAll("a")].find((anchor) =>
            anchor.querySelector(".prediction-result-button") ||
            (anchor.textContent || "").includes("予測結果")
          );
          if (name && link?.href) found.set(normalize(name), { name, url: link.href });
        }
      };
      for (const element of scrollables().slice(0, 4)) element.scrollTop = 0;
      window.scrollTo({ top: 0, left: 0, behavior: "instant" });
      await sleep(700);

      for (let i = 0; i < 45; i += 1) {
        readCards();
        if (targets.length && targets.every((target) =>
          [...found.keys()].some((key) => key.includes(target) || target.includes(key))
        )) break;

        let moved = false;
        for (const element of scrollables().slice(0, 4)) {
          const before = element.scrollTop;
          element.scrollTop = Math.min(element.scrollTop + Math.max(600, element.clientHeight * 0.85), element.scrollHeight);
          if (element.scrollTop !== before) moved = true;
        }
        window.scrollBy(0, Math.max(600, window.innerHeight * 0.85));
        await sleep(moved ? 500 : 900);
      }
      readCards();
      return [...found.values()].slice(0, 300);
    },
    args: [targetNames]
  });
  log("Prediction list scanned", { count: (result?.result || []).length });
  return result?.result || [];
}

async function listPredictionResults(targetNames = []) {
  const tab = await chrome.tabs.create({ url: PREDICTION_LIST_URL, active: false });
  try {
    return await scanPredictionResultsInTab(tab.id, targetNames);
  } finally {
    try {
      await chrome.tabs.remove(tab.id);
    } catch {
      // Already closed.
    }
  }
}

async function attachResultUrls(predictions) {
  const listed = await listPredictionResults(predictions.map((prediction) => prediction.name));
  const attached = predictions.map((prediction) => {
    if (prediction.url) return prediction;
    const target = normalizePredictionName(prediction.name);
    const hit = listed.find((item) => {
      const text = normalizePredictionName(item.name);
      return text.includes(target) || target.includes(text);
    });
    return hit ? { ...prediction, name: hit.name || prediction.name, url: hit.url } : prediction;
  });
  const missing = attached.filter((prediction) => !prediction.url).map((prediction) => prediction.name);
  if (missing.length) log("Prediction list missing names", missing);
  else log("Prediction list matched all names", attached.length);
  return attached;
}

let isMonitoringPrediction = false;

async function getPredictionMonitor() {
  const data = await chrome.storage.local.get(PREDICTION_MONITOR_KEY);
  return data[PREDICTION_MONITOR_KEY] || null;
}

async function savePredictionMonitor(monitor) {
  await chrome.storage.local.set({ [PREDICTION_MONITOR_KEY]: monitor });
}

function matchPredictionList(names, listed) {
  return names.map((name) => {
    const target = normalizePredictionName(name);
    const hit = listed.find((item) => {
      const text = normalizePredictionName(item.name);
      return text.includes(target) || target.includes(text);
    });
    return hit ? { name, url: hit.url, listedName: hit.name } : { name, url: "", listedName: "" };
  });
}

async function startPredictionMonitor(runId, predictions) {
  const names = (predictions || []).map((item) => item.name).filter(Boolean);
  if (!runId || !names.length) return;
  const startAfter = Date.now() + 3 * 60 * 1000;
  await savePredictionMonitor({
    active: true,
    runId,
    names,
    tabId: null,
    startAfter,
    nextCheck: startAfter,
    createdAt: Date.now(),
    matched: []
  });
  chrome.alarms.create("bannerGenPredictionMonitor", { periodInMinutes: 0.5 });
  log("Prediction monitor scheduled", { runId, names: names.length, firstCheckInSeconds: 180 });
}

async function ensurePredictionMonitorTab(monitor) {
  if (monitor.tabId) {
    try {
      await chrome.tabs.get(monitor.tabId);
      return monitor.tabId;
    } catch {
      // The checker tab was closed by the user; create a new one.
    }
  }
  const tab = await chrome.tabs.create({ url: PREDICTION_LIST_URL, active: false });
  await savePredictionMonitor({ ...monitor, tabId: tab.id });
  return tab.id;
}

async function processPredictionMonitor() {
  if (isMonitoringPrediction) return;
  isMonitoringPrediction = true;
  try {
    let monitor = await getPredictionMonitor();
    if (!monitor?.active) return;
    if (Date.now() < Number(monitor.nextCheck || monitor.startAfter || 0)) return;

    const tabId = await ensurePredictionMonitorTab(monitor);
    await chrome.tabs.update(tabId, { url: PREDICTION_LIST_URL, active: false });
    await waitForTabComplete(tabId);
    const listed = await scanPredictionResultsInTab(tabId, monitor.names);
    const matched = matchPredictionList(monitor.names, listed);
    const missing = matched.filter((item) => !item.url).map((item) => item.name);
    const run = await getRun(monitor.runId);
    if (run) {
      await upsertRun({
        ...run,
        predictions: (run.predictions || []).map((prediction) => {
          const hit = matched.find((item) => item.name === prediction.name);
          return hit?.url ? { ...prediction, url: hit.url, name: hit.listedName || prediction.name, status: "result-ready" } : prediction;
        }),
        predictionStatus: missing.length ? "waiting-results" : "results-ready",
        predictionReadyCount: matched.length - missing.length,
        predictionTotalCount: matched.length
      });
    }

    if (!missing.length) {
      await savePredictionMonitor({ ...monitor, active: false, matched, completedAt: Date.now() });
      chrome.alarms.clear("bannerGenPredictionMonitor");
      try {
        await chrome.tabs.remove(tabId);
      } catch {
        // Already closed.
      }
      notifyUser("予測 完了", `${matched.length}件の予測結果が出そろいました。`);
      log("Prediction monitor completed", { runId: monitor.runId, count: matched.length });
      return;
    }

    monitor = {
      ...monitor,
      tabId,
      matched,
      missing,
      nextCheck: Date.now() + 30 * 1000,
      updatedAt: Date.now()
    };
    await savePredictionMonitor(monitor);
    log("Prediction monitor waiting", { ready: matched.length - missing.length, total: matched.length, missing: missing.length });
  } catch (error) {
    const monitor = await getPredictionMonitor();
    if (monitor?.active) {
      await savePredictionMonitor({
        ...monitor,
        error: error.message || String(error),
        nextCheck: Date.now() + 30 * 1000,
        updatedAt: Date.now()
      });
    }
    log("Prediction monitor failed", error.message || String(error));
  } finally {
    isMonitoringPrediction = false;
  }
}

async function waitForPredictionResultUrl(tabId, predictionName, timeoutMs = 10 * 60 * 1000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await waitForTabComplete(tabId);
    const url = await findPredictionResultUrl(tabId, predictionName);
    if (url) return url;
    log("Prediction result not ready yet", predictionName);
    await wait(15000);
  }
  return "";
}

async function extractPredictionResult(tabId) {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func: async () => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const absUrl = (src) => new URL(src, location.href).href;
      document.dispatchEvent(new KeyboardEvent("keydown", {
        key: "S",
        code: "KeyS",
        shiftKey: true,
        bubbles: true,
        cancelable: true
      }));
      window.dispatchEvent(new KeyboardEvent("keydown", {
        key: "S",
        code: "KeyS",
        shiftKey: true,
        bubbles: true,
        cancelable: true
      }));
      await sleep(1200);

      const parseScore = (scoreCell) => {
        const img = scoreCell.querySelector("img");
        const textParts = [
          scoreCell.textContent,
          scoreCell.innerText,
          scoreCell.getAttribute("aria-label"),
          scoreCell.getAttribute("title"),
          img?.getAttribute("alt"),
          img?.getAttribute("title"),
          img?.getAttribute("src")
        ].filter(Boolean).join(" ");
        const percent = textParts.match(/(\d+(?:\.\d+)?)\s*%/);
        if (percent) {
          return {
            score: Number(percent[1]),
            scoreText: `${percent[1]}%`
          };
        }
        const star = textParts.match(/(\d+(?:\.\d+)?)_STAR/i);
        if (star) {
          return {
            score: Number(star[1]),
            scoreText: textParts.trim()
          };
        }
        const number = textParts.match(/(?:^|[^\d.])(\d+(?:\.\d+)?)(?:$|[^\d.])/);
        return {
          score: number ? Number(number[1]) : 0,
          scoreText: textParts.trim()
        };
      };

      const candidates = [];
      for (const row of document.querySelectorAll("table tbody tr")) {
        const cells = [...row.querySelectorAll("td")];
        for (let i = 0; i + 2 < cells.length; i += 3) {
          const rank = Number((cells[i].textContent || "").trim());
          const image = cells[i + 1].querySelector("img");
          if (!Number.isFinite(rank) || !image?.src) continue;
          const scoreCell = cells[i + 2];
          const parsed = parseScore(scoreCell);
          candidates.push({
            rank,
            imageUrl: absUrl(image.getAttribute("src") || image.src),
            score: parsed.score,
            scoreText: parsed.scoreText
          });
        }
      }

      candidates.sort((a, b) => (b.score - a.score) || (a.rank - b.rank));
      return {
        title: document.title,
        url: location.href,
        hasPercent: candidates.some((item) => String(item.scoreText || "").includes("%")),
        best: candidates[0] || null,
        candidates
      };
    }
  });
  return result?.result;
}

async function collectPredictionResult(run, prediction) {
  const tab = await chrome.tabs.create({ url: PREDICTION_LIST_URL, active: false });
  try {
    await waitForTargetPage(tab.id, PREDICTION_LIST_URL, "Prediction result");
    const resultUrl = prediction.url || await waitForPredictionResultUrl(tab.id, prediction.name, 60 * 1000);
    if (!resultUrl) throw new Error(`予測結果が見つかりません: ${prediction.name}`);
    await chrome.tabs.update(tab.id, { url: resultUrl });
    await waitForTargetPage(tab.id, resultUrl, "Prediction result page");
    await pressShiftS(tab.id);
    let extracted = await extractPredictionResult(tab.id);
    if (!extracted?.hasPercent) {
      await pressShiftS(tab.id);
      extracted = await extractPredictionResult(tab.id);
    }
    if (!extracted?.best?.imageUrl) throw new Error(`最高スコア画像が見つかりません: ${prediction.name}`);

    log("Prediction result collected", {
      name: prediction.name,
      score: extracted.best.score
    });
    return {
      ...prediction,
      status: "collected",
      resultUrl,
      best: extracted.best,
      collectedAt: Date.now()
    };
  } finally {
    try {
      await chrome.tabs.remove(tab.id);
    } catch {
      // Already closed.
    }
  }
}

async function captureRankedPredictionScreenshot(resultUrl, filename) {
  if (!resultUrl) return null;
  const tab = await chrome.tabs.create({ url: resultUrl, active: false });
  try {
    await waitForTargetPage(tab.id, resultUrl, "Ranked prediction screenshot");
    await pressShiftS(tab.id);
    await wait(800);
    return await captureFullPageScreenshot(tab.id, filename);
  } finally {
    try {
      await chrome.tabs.remove(tab.id);
    } catch {
      // Already closed.
    }
  }
}

async function saveRankedPredictionOutputs(run, collected) {
  const winners = rankedPredictionWinners(collected);
  const ranked = [];
  for (const item of winners) {
    const rank = String(item.overallRank).padStart(2, "0");
    const score = scoreFilePart(item.overallScore);
    const pointFolder = item.pointFolder || appealPointFolderFromRun(run, Number(item.pointIndex || 0));
    const base = `${run.runFolder}/${PREDICTION_FOLDER}/${pointFolder}/${rank}_${score}_${safeFilePart(item.name)}`;
    const rankedImageDownloadId = await downloadUrl(item.best.imageUrl, `${base}-best.png`);
    let rankedScreenshotDownloadId = null;
    try {
      rankedScreenshotDownloadId = await captureRankedPredictionScreenshot(item.resultUrl || item.url, `${base}-screenshot.png`);
    } catch (error) {
      log("Ranked screenshot failed", { name: item.name, error: error.message || String(error) });
    }
    ranked.push({
      ...item,
      rankedImageDownloadId,
      rankedScreenshotDownloadId
    });
    log("Ranked prediction output saved", {
      rank: item.overallRank,
      score: item.overallScore,
      name: item.name,
      rankedImageDownloadId,
      rankedScreenshotDownloadId
    });
  }
  return ranked;
}

async function getRun(runId) {
  const data = await chrome.storage.local.get(RUNS_KEY);
  return (data[RUNS_KEY] || []).find((item) => item.runId === runId);
}

async function fillTab(tabId, payload) {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content.js"]
  });
  await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func: (values) => {
      const GENERATE_PATH = "/api/generate";
      const log = (...args) => {
        console.log("[BannerGen MAIN]", ...args);
        window.postMessage({ type: "bannerGen.log", message: args.map((arg) => typeof arg === "string" ? arg : JSON.stringify(arg)).join(" ") }, "*");
      };
      window.__bannerGenRunFolder = values.runFolder;
      window.__bannerGenAppealPointIndex = values.appealPointIndex || 0;
      if (window.__bannerGenMainCaptureInstalled) {
        log("Main capture already installed", {
          runFolder: window.__bannerGenRunFolder,
          appealPointIndex: window.__bannerGenAppealPointIndex
        });
        return;
      }
      window.__bannerGenMainCaptureInstalled = true;
      log("Main capture installed", values.runFolder);

      const postImages = (data) => {
        if (!data?.images?.length) return;
        log("Captured generate images", data.images.length);
        window.postMessage({
          type: "bannerGen.images",
          images: data.images,
          source: {
            href: location.href,
            title: document.title,
            runFolder: window.__bannerGenRunFolder,
            appealPointIndex: window.__bannerGenAppealPointIndex
          }
        }, "*");
      };
      const postRateLimit = (status) => {
        log("Generate rate limited", status);
        window.postMessage({
          type: "bannerGen.rateLimited",
          status,
          source: {
            href: location.href,
            title: document.title,
            runFolder: window.__bannerGenRunFolder,
            appealPointIndex: window.__bannerGenAppealPointIndex
          }
        }, "*");
      };

      const originalFetch = window.fetch;
      if (typeof originalFetch === "function") {
        window.fetch = async (...args) => {
          const response = await originalFetch(...args);
          try {
            const url = typeof args[0] === "string" ? args[0] : args[0]?.url;
            if (String(url || "").includes(GENERATE_PATH)) {
              if (response.status === 429) postRateLimit(response.status);
              else response.clone().json().then(postImages).catch(() => {});
            }
          } catch {
            // Keep page behavior untouched if capture fails.
          }
          return response;
        };
      }

      const OriginalXHR = window.XMLHttpRequest;
      if (typeof OriginalXHR === "function") {
        const originalOpen = OriginalXHR.prototype.open;
        const originalSend = OriginalXHR.prototype.send;
        OriginalXHR.prototype.open = function open(method, url, ...rest) {
          this.__bannerGenUrl = url;
          return originalOpen.call(this, method, url, ...rest);
        };
        OriginalXHR.prototype.send = function send(...args) {
          if (String(this.__bannerGenUrl || "").includes(GENERATE_PATH)) {
            this.addEventListener("load", () => {
              try {
                if (this.status === 429) postRateLimit(this.status);
                else postImages(JSON.parse(this.responseText));
              } catch {
                // Keep page behavior untouched if capture fails.
              }
            });
          }
          return originalSend.apply(this, args);
        };
      }
    },
    args: [payload]
  });
  await chrome.scripting.executeScript({
    target: { tabId },
    func: (values) => window.__bannerGenFillOnly?.(values),
    args: [payload]
  });
}

async function saveJob(job) {
  await chrome.storage.local.set({ [JOB_KEY]: job });
}

async function getJob() {
  const data = await chrome.storage.local.get(JOB_KEY);
  return data[JOB_KEY] || null;
}

async function maybeNotifyBannerFinished() {
  const job = await getJob();
  if (!job || job.bannerDoneNotified) return;
  const downloaded = Number(job.downloaded || 0);
  const targetImages = Number(job.targetImages || 0);
  const opened = (job.openedTabIds || []).length;
  const allOpenedTabsFinished = job.done && Number(job.completed || 0) >= Number(job.total || 0) && opened === 0 && downloaded > 0;
  const targetReached = targetImages > 0 && downloaded >= targetImages;
  if (!targetReached && !allOpenedTabsFinished) return;

  await saveJob({
    ...job,
    bannerDoneNotified: true,
    updatedAt: Date.now()
  });
  await upsertRun({
    runId: job.runId,
    bannerDoneNotified: true,
    downloaded
  });
  notifyUser("Banner生成 完了", `${downloaded}枚の画像保存が完了しました。`);
}

function chooseAppealPointIndex(job) {
  const points = job?.appealPoints?.length ? job.appealPoints : [job?.values?.appealPoint || ""];
  const pointCount = Math.max(1, points.length);
  const baseTabs = Number(job?.baseTabs || normalizeTabCount(job?.values?.tabCount));
  const completed = Number(job?.completed || 0);
  if (completed < baseTabs * pointCount) {
    return Math.min(pointCount - 1, Math.floor(completed / baseTabs));
  }
  const perPointTarget = Number(job?.targetImagesPerAppeal || 0);
  if (perPointTarget > 0) {
    const counts = job?.downloadedByAppealPoint || [];
    const next = points.findIndex((_, index) => Number(counts[index] || 0) < perPointTarget);
    return next >= 0 ? next : -1;
  }
  return completed % pointCount;
}

async function createAndFillNextTab(job) {
  if (job.completed >= job.total) return;
  const appealPointIndex = chooseAppealPointIndex(job);
  if (appealPointIndex < 0) return;
  const appealPoints = job.appealPoints?.length ? job.appealPoints : [job.values?.appealPoint || ""];
  const values = {
    ...job.values,
    appealPoint: appealPoints[appealPointIndex] || "",
    appealPointIndex,
    appealPointCount: appealPoints.length,
    targetUrl: DEFAULT_TARGET_URL,
    runFolder: job.runFolder
  };
  log("Opening tab", { next: job.completed + 1, total: job.total, runId: job.runId, appealPoint: appealPointIndex + 1 });
  const next = job.completed + 1;
  const tab = await chrome.tabs.create({
    url: values.targetUrl,
    active: false
  });
  await saveJob({
    ...job,
    openedTabIds: [...(job.openedTabIds || []), tab.id],
    updatedAt: Date.now()
  });
  await waitForTabComplete(tab.id);
  await waitForTargetPage(tab.id, DEFAULT_TARGET_URL, "BannerGen");
  await fillTab(tab.id, values);
  job = await getJob();
  await saveJob({
    ...(job || {}),
    completed: next,
    updatedAt: Date.now()
  });
}

async function closeRunTabs(job) {
  const ids = [...new Set(job?.openedTabIds || [])];
  for (const tabId of ids) {
    try {
      await chrome.tabs.remove(tabId);
      log("Closed run tab", tabId);
    } catch {
      // Tab may already be closed.
    }
  }
}

async function handleGenerateRateLimit(tabId, details = {}) {
  let job = await getJob();
  if (!job?.runId) return;
  if (tabId && (job.rateLimitedTabIds || []).includes(tabId)) {
    log("Generate rate limit already handled for tab", tabId);
    return;
  }
  const openedTabIds = (job.openedTabIds || []).filter((id) => id !== tabId);
  const retries = Number(job.rateLimitRetries || 0) + 1;
  const canRetry = retries <= MAX_RATE_LIMIT_RETRIES;
  log("Generate rate limited; replacing tab", {
    tabId,
    status: details.status || 429,
    retry: retries,
    max: MAX_RATE_LIMIT_RETRIES
  });
  if (tabId) {
    try {
      await chrome.tabs.remove(tabId);
    } catch {
      // Tab may already be closed.
    }
  }
  job = await getJob();
  if (!job?.runId) return;
  const nextJob = {
    ...job,
    openedTabIds,
    rateLimitedTabIds: tabId ? [...(job.rateLimitedTabIds || []), tabId].slice(-200) : (job.rateLimitedTabIds || []),
    rateLimitRetries: retries,
    total: canRetry ? Number(job.total || 0) + 1 : Number(job.total || 0),
    error: canRetry ? "" : "429 rate limit retry limit reached",
    running: canRetry ? job.running : false,
    updatedAt: Date.now()
  };
  await saveJob(nextJob);
  if (!canRetry) {
    notifyUser("Banner生成 停止", "429が続いたため停止しました。少し待ってから再実行してください。");
    return;
  }
  runJob(job.runId);
}

async function runJob(runId = activeRunId) {
  if (isRunningJob) return;
  isRunningJob = true;
  let job = await getJob();
  if (!job?.running || job.runId !== runId) {
    isRunningJob = false;
    return;
  }

  while (job.running && job.runId === runId) {
    if (job.targetImages && Number(job.downloaded || 0) >= Number(job.targetImages)) break;
    if (job.completed >= job.total) {
      if (!job.targetImages) break;
      await new Promise((resolve) => setTimeout(resolve, 60000));
      job = await getJob();
      if (!job || job.runId !== runId) break;
      if (Number(job.downloaded || 0) >= Number(job.targetImages)) break;
      await saveJob({
        ...job,
        total: job.total + 1,
        updatedAt: Date.now()
      });
      job = await getJob();
      log("Adding extra tab for 100-image target", {
        completed: job.completed,
        total: job.total,
        downloaded: job.downloaded,
        targetImages: job.targetImages
      });
    }
    try {
      await createAndFillNextTab(job);
    } catch (error) {
      await saveJob({
        ...job,
        running: false,
        error: error.message || String(error),
        updatedAt: Date.now()
      });
      isRunningJob = false;
      return;
    }
    job = await getJob();
    if (!job) {
      isRunningJob = false;
      return;
    }
  }

  if (job?.runId !== runId) {
    isRunningJob = false;
    return;
  }

  await saveJob({
    ...job,
    running: false,
    done: true,
    updatedAt: Date.now()
  });
  if (job.targetImages && Number(job.downloaded || 0) >= Number(job.targetImages)) {
    await closeRunTabs(job);
  } else {
    log("Keeping BannerGen tabs open until generated images are captured");
  }
  await maybeNotifyBannerFinished();
  chrome.alarms.clear("bannerGenKeepAlive");
  isRunningJob = false;
}

async function startJob(values) {
  const runFolder = makeRunFolder();
  const runId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  activeRunId = runId;
  isRunningJob = false;
  await chrome.storage.local.set({ [LOG_KEY]: [] });
  const appealPoints = splitAppealPoints(values.appealPoint);
  const appealPointFolders = appealPoints.map((point, index) => appealPointFolderName(point, index));
  const baseTabs = normalizeTabCount(values.tabCount);
  const targetImagesPerAppeal = targetImageCount(values.tabCount);
  const targetImages = targetImagesPerAppeal ? targetImagesPerAppeal * appealPoints.length : 0;
  const totalTabs = baseTabs * appealPoints.length;
  await saveJob({
    runId,
    running: true,
    done: false,
    error: "",
    completed: 0,
    total: totalTabs,
    baseTabs,
    targetImages,
    targetImagesPerAppeal,
    appealPoints,
    appealPointFolders,
    values: {
      ...values,
      appealPoints,
      appealPointFolders,
      targetUrl: DEFAULT_TARGET_URL
    },
    runFolder,
    downloaded: 0,
    downloadedByAppealPoint: appealPoints.map(() => 0),
    lastDownloadId: null,
    openedTabIds: [],
    updatedAt: Date.now()
  });
  await createRunFolder(runFolder);
  await upsertRun({
    runId,
    runFolder,
    downloaded: 0,
    targetImages,
    targetImagesPerAppeal,
    appealPoints,
    appealPointFolders,
    downloadedByAppealPoint: appealPoints.map(() => 0),
    lastDownloadId: null,
    path: `Downloads/${runFolder}`
  });
  log("Started run", { total: totalTabs, targetImages, appealPoints: appealPoints.length, runFolder, runId });
  chrome.alarms.create("bannerGenKeepAlive", { periodInMinutes: 0.5 });
  runJob(runId);
}

async function resumeJobIfNeeded() {
  const job = await getJob();
  if (job?.running && job.completed < job.total) {
    activeRunId = job.runId || activeRunId;
    runJob(job.runId);
  }
}

async function resumePredictionMonitorIfNeeded() {
  const monitor = await getPredictionMonitor();
  if (!monitor?.active) return;
  chrome.alarms.create("bannerGenPredictionMonitor", { periodInMinutes: 0.5 });
  processPredictionMonitor();
}

chrome.runtime.onStartup.addListener(resumeJobIfNeeded);
chrome.runtime.onInstalled.addListener(resumeJobIfNeeded);
chrome.runtime.onStartup.addListener(resumePredictionMonitorIfNeeded);
chrome.runtime.onInstalled.addListener(resumePredictionMonitorIfNeeded);

async function normalizePopupWindow(windowId, focused = true) {
  await chrome.windows.update(windowId, { state: "normal", focused });
  await chrome.windows.update(windowId, { ...POPUP_WINDOW_BOUNDS, focused });
}

chrome.action.onClicked.addListener(async () => {
  const url = chrome.runtime.getURL("popup.html");
  if (popupWindowId !== null) {
    try {
      await normalizePopupWindow(popupWindowId, true);
      return;
    } catch {
      popupWindowId = null;
    }
  }
  const window = await chrome.windows.create({
    url,
    type: "popup",
    state: "normal",
    ...POPUP_WINDOW_BOUNDS,
    focused: true
  });
  popupWindowId = window.id || null;
  if (popupWindowId !== null) {
    try {
      await normalizePopupWindow(popupWindowId, true);
    } catch {
      // Some platforms already applied the requested popup bounds.
    }
  }
});
chrome.windows.onRemoved.addListener((windowId) => {
  if (windowId === popupWindowId) popupWindowId = null;
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "bannerGenKeepAlive") resumeJobIfNeeded();
  if (alarm.name === "bannerGenPredictionMonitor") processPredictionMonitor();
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "bannerGen.openFolder") {
    getJob().then((job) => {
      if (job?.lastDownloadId) {
        chrome.downloads.show(job.lastDownloadId);
        sendResponse({ ok: true });
        return;
      }
      chrome.downloads.showDefaultFolder();
      sendResponse({ ok: false, message: "まだChrome側の保存ファイルが見つかりません。Chromeの保存確認設定を確認してください。" });
    });
    return true;
  }

  if (message?.type === "bannerGen.getRuns") {
    chrome.storage.local.get(RUNS_KEY).then((data) => sendResponse({ ok: true, runs: data[RUNS_KEY] || [] }));
    return true;
  }

  if (message?.type === "bannerGen.listPredictionResults") {
    listPredictionResults()
      .then((items) => sendResponse({ ok: true, items }))
      .catch((error) => sendResponse({ ok: false, message: error.message || String(error) }));
    return true;
  }

  if (message?.type === "bannerGen.openRun") {
    chrome.storage.local.get(RUNS_KEY).then((data) => {
      const run = (data[RUNS_KEY] || []).find((item) => item.runId === message.runId);
      if (run?.lastDownloadId) {
        chrome.downloads.show(run.lastDownloadId);
        sendResponse({ ok: true });
        return;
      }
      sendResponse({ ok: false, message: "この実行には保存済みファイルがまだありません。" });
    });
    return true;
  }

  if (message?.type === "bannerGen.startPredictionRun") {
    (async () => {
      const run = await getRun(message.runId);
      const images = await getHiddenImages(message.runId);
      if (!images.length) {
        sendResponse({ ok: false, message: "この実行フォルダには保存済み画像がありません。" });
        return;
      }

      const appealPoints = run?.appealPoints?.length ? run.appealPoints : [""];
      const appealPointFolders = run?.appealPointFolders?.length
        ? run.appealPointFolders
        : appealPoints.map((point, index) => appealPointFolderName(point, index));
      const batches = [];
      for (let pointIndex = 0; pointIndex < appealPointFolders.length; pointIndex += 1) {
        const groupImages = images.filter((image) => Number(image.appealPointIndex || 0) === pointIndex);
        for (let i = 0; i < groupImages.length; i += 10) {
          batches.push({
            pointIndex,
            pointFolder: appealPointFolders[pointIndex],
            images: groupImages.slice(i, i + 10)
          });
        }
      }

      const predictionDate = new Date();
      const totalByPoint = batches.reduce((counts, batch) => {
        counts[batch.pointIndex] = Number(counts[batch.pointIndex] || 0) + 1;
        return counts;
      }, {});
      const seenByPoint = {};
      const plannedRecords = batches.map((batch, index) => {
        seenByPoint[batch.pointIndex] = Number(seenByPoint[batch.pointIndex] || 0) + 1;
        return {
          name: makePredictionName(message.prediction || {}, seenByPoint[batch.pointIndex] - 1, totalByPoint[batch.pointIndex], predictionDate, batch.pointFolder),
          batch: seenByPoint[batch.pointIndex],
          globalBatch: index + 1,
          pointIndex: batch.pointIndex,
          pointFolder: batch.pointFolder,
          status: "planned",
          createdAt: Date.now()
        };
      });
      await upsertRun({
        ...(run || {}),
        runId: message.runId,
        predictions: plannedRecords,
        predictionStatus: "planned"
      });

      const results = [];
      for (let index = 0; index < batches.length; index += 1) {
        const batch = batches[index];
        const tab = await chrome.tabs.create({
          url: PREDICTION_URL,
          active: index === 0
        });
        await waitForTabComplete(tab.id);
        await waitForTargetPage(tab.id, PREDICTION_URL, "Prediction");
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          world: "MAIN",
          files: ["prediction-content.js"]
        });
        const [result] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          world: "MAIN",
          func: (payload) => window.__bannerGenStartPrediction?.(payload),
          args: [{
            prediction: message.prediction || {},
            batchIndex: plannedRecords[index].batch - 1,
            batchTotal: totalByPoint[batch.pointIndex],
            predictionName: plannedRecords[index].name,
            images: batch.images.map((image, imageIndex) => ({
              imageBase64: image.imageBase64,
              filename: `${image.appealPointNumber || imageIndex + 1}.png`
            }))
          }]
        });
        const payload = result?.result || {};
        results.push({ tabId: tab.id, result: payload });
        plannedRecords[index] = {
          ...plannedRecords[index],
          tabId: tab.id,
          status: payload.submitted ? "submitted" : "ready",
          result: payload,
          updatedAt: Date.now()
        };
        await upsertRun({
          ...(run || {}),
          runId: message.runId,
          predictions: plannedRecords,
          predictionStatus: "submitting"
        });
        log("Prediction batch started", { batch: index + 1, total: batches.length, point: batch.pointFolder, images: batch.images.length });
      }
      await upsertRun({
        ...(run || {}),
        runId: message.runId,
        predictions: plannedRecords,
        predictionStatus: "submitted"
      });
      await startPredictionMonitor(message.runId, plannedRecords);
      sendResponse({ ok: true, images: images.length, batches: batches.length, predictions: plannedRecords, results });
    })().catch((error) => sendResponse({ ok: false, message: error.message || String(error) }));
    return true;
  }

  if (message?.type === "bannerGen.collectPredictionRun") {
    (async () => {
      const run = await getRun(message.runId);
      if (!run) {
        sendResponse({ ok: false, message: "実行フォルダが見つかりません。" });
        return;
      }
      const manualNames = String(message.predictionNames || "")
        .split(/[\n,]+/)
        .map((name) => name.trim())
        .filter(Boolean);
      const storedPredictions = (run.predictions || []).filter((item) => item.name);
      const pickedTargets = (message.predictionTargets || []).filter((item) => item?.name && item?.url);
      let predictions = [
        ...pickedTargets.map((item) => ({ ...item, status: "picked", createdAt: Date.now() })),
        ...storedPredictions,
        ...manualNames
          .filter((name) =>
            !storedPredictions.some((item) => item.name === name) &&
            !pickedTargets.some((item) => item.name === name)
          )
          .map((name) => ({ name, status: "manual", createdAt: Date.now() }))
      ];
      if (!predictions.length) {
        sendResponse({ ok: false, message: "保存された件名がありません。先に予測を開始してください。" });
        return;
      }
      predictions = await attachResultUrls(predictions);
      const collected = [];
      for (const prediction of predictions) {
        const item = await collectPredictionResult(run, prediction);
        collected.push(item);
        await upsertRun({
          ...run,
          predictions: predictions.map((entry) => entry.name === item.name ? item : entry),
          predictionStatus: "collecting"
        });
      }
      const groups = new Map();
      for (const item of collected) {
        const pointFolder = item.pointFolder || appealPointFolderFromRun(run, Number(item.pointIndex || 0));
        if (!groups.has(pointFolder)) groups.set(pointFolder, []);
        groups.get(pointFolder).push(item);
      }
      const rankedCollected = [];
      const rankingWorkbooks = [];
      let rankingWorkbookError = "";
      for (const [pointFolder, items] of groups) {
        const rankedGroup = await saveRankedPredictionOutputs(run, items);
        rankedCollected.push(...rankedGroup);
        try {
          rankingWorkbooks.push(await createRankingWorkbook(run, rankedGroup, pointFolder));
        } catch (error) {
          const message = error.message || String(error);
          rankingWorkbookError = rankingWorkbookError ? `${rankingWorkbookError}; ${pointFolder}: ${message}` : `${pointFolder}: ${message}`;
          log("Ranking workbook failed", { pointFolder, error: message });
        }
      }
      await upsertRun({
        ...run,
        predictions: rankedCollected,
        predictionStatus: "collected",
        rankingWorkbook: rankingWorkbooks[0] || null,
        rankingWorkbooks,
        rankingWorkbookError
      });
      notifyUser("予測収集 完了", `上位${rankedCollected.length}件の保存とランキングExcel作成が完了しました。`);
      sendResponse({ ok: true, count: rankedCollected.length, rankingWorkbook: rankingWorkbooks[0] || null, rankingWorkbooks, rankingWorkbookError });
    })().catch((error) => sendResponse({ ok: false, message: error.message || String(error) }));
    return true;
  }

  if (message?.type === "bannerGen.resetState") {
    activeRunId = "";
    isRunningJob = false;
    chrome.alarms.clear("bannerGenKeepAlive");
    chrome.alarms.clear("bannerGenPredictionMonitor");
    chrome.storage.local.remove([JOB_KEY, LOG_KEY, PREDICTION_MONITOR_KEY]).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message?.type === "bannerGen.log") {
    log("tab:", message.message || "");
    sendResponse({ ok: true });
    return true;
  }

  if (message?.type === "bannerGen.generateRateLimited") {
    handleGenerateRateLimit(sender.tab?.id || null, message)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message?.type === "bannerGen.getLogs") {
    chrome.storage.local.get(LOG_KEY).then((data) => sendResponse({ ok: true, logs: data[LOG_KEY] || [] }));
    return true;
  }

  if (message?.type === "bannerGen.getSaveInfo") {
    getJob().then((job) => {
      if (!job?.lastDownloadId) {
        sendResponse({ ok: true, path: "", runFolder: job?.runFolder || "" });
        return;
      }
      chrome.downloads.search({ id: job.lastDownloadId }, (items) => {
        const item = items?.[0];
        log("download search result", item?.filename || "not found");
        sendResponse({
          ok: true,
          path: item?.filename || "",
          runFolder: job?.runFolder || ""
        });
      });
    }).catch((error) => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message?.type === "bannerGen.exportImages") {
    getJob().then(async (job) => {
      const images = await getHiddenImages(job?.runId);
      log("Export requested", { count: images.length });
      for (const image of images) {
        await downloadBase64Image(image.imageBase64, image.filename);
      }
      sendResponse({ ok: true, count: images.length });
    }).catch((error) => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message?.type === "bannerGen.downloadImages") {
    downloadGeneratedImages(message.images || [], message.source || {})
      .then(async () => {
        if (sender.tab?.id) {
          try {
            await chrome.tabs.remove(sender.tab.id);
            log("Closed generated tab", sender.tab.id);
            const job = await getJob();
            if (job?.openedTabIds?.length) {
              await saveJob({
                ...job,
                openedTabIds: job.openedTabIds.filter((id) => id !== sender.tab.id),
                updatedAt: Date.now()
              });
            }
            await maybeNotifyBannerFinished();
          } catch (error) {
            log("Close tab failed", error.message || String(error));
          }
        }
        sendResponse({ ok: true });
      })
      .catch((error) => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }

  if (message?.type === "bannerGen.getJob") {
    getJob().then((job) => sendResponse({ ok: true, job }));
    return true;
  }

  if (message?.type !== "bannerGen.createAndFill") return false;

  startJob(message.values)
    .then(() => sendResponse({ ok: true }))
    .catch((error) => sendResponse({ ok: false, error: error.message || String(error) }));

  return true;
});

resumeJobIfNeeded();

/*
async function createAndFillTabs(values) {
  for (let i = 1; i <= 30; i += 1) {
    const tab = await chrome.tabs.create({
      url: values.targetUrl,
      active: false
    });
    await waitForTabComplete(tab.id);
    await fillTab(tab.id, values);
  }
}
*/
