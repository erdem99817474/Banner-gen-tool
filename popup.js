const DEFAULTS = {
  targetUrl: "https://banner-gen.lab.stg.d-cri.jp/",
  tabCount: "1",
  tuningUrl: "",
  companyName: "",
  industry: "",
  business: "",
  productName: "",
  segment: "",
  purpose: "リード獲得（CV促進）",
  appealPoint: "",
  crConcept: "",
  commonEvaluationAxes: "",
  aspectRatioLabel: "横長 (16:9)",
  format: "PNG",
  formReady: false
};

const PREDICT_DEFAULTS = {
  predictCampaignStatus: "",
  predictPlatform: "",
  predictAdFormat: "",
  predictClient: "",
  predictAdAccount: "",
  predictCampaign: "",
  predictAdGroup: "",
  predictGoogleImageSize: "",
  predictKpi: "",
  predictResultNames: "",
  predictionReady: false
};

const FIELD_IDS = [
  "tabCount",
  "tuningUrl",
  "companyName",
  "industry",
  "business",
  "productName",
  "segment",
  "purpose",
  "appealPoint",
  "crConcept",
  "commonEvaluationAxes",
  "aspectRatioLabel",
  "format"
];

const PREDICT_FIELD_IDS = [
  "predictCampaignStatus",
  "predictPlatform",
  "predictAdFormat",
  "predictClient",
  "predictAdAccount",
  "predictCampaign",
  "predictAdGroup",
  "predictGoogleImageSize",
  "predictKpi",
  "predictResultNames"
];

const APPEAL_POINT_IDS = ["appealPoint1", "appealPoint2", "appealPoint3", "appealPoint4", "appealPoint5"];

const $ = (id) => document.getElementById(id);

const decoder = new TextDecoder();
let selectedPredictionRunId = "";

function showUploadOnly() {
  $("uploadPanel").hidden = false;
  $("formPanel").hidden = true;
  $("uploadStatus").textContent = "Excelを選択してください。";
}

function showForm() {
  $("uploadPanel").hidden = true;
  $("formPanel").hidden = false;
}

function normalizeTabCount(value) {
  const allowed = ["1", "5", "100"];
  return allowed.includes(String(value)) ? String(value) : "1";
}

function appealPointCount() {
  const points = collectAppealPoints();
  return Math.max(1, points.length);
}

function collectAppealPoints() {
  return APPEAL_POINT_IDS
    .map((id) => $(id)?.value.trim() || "")
    .filter(Boolean);
}

function setAppealPoints(value) {
  const points = String(value || "")
    .split(/\r?\n+/)
    .map((point) => point.trim())
    .filter(Boolean);
  APPEAL_POINT_IDS.forEach((id, index) => {
    if ($(id)) $(id).value = points[index] || "";
  });
  updateTabLabels();
}

function updateTabLabels() {
  const count = normalizeTabCount($("tabCount").value);
  const pointCount = appealPointCount();
  const isHundred = count === "100";
  $("tabBadge").textContent = isHundred ? `${100 * pointCount} images` : `${Number(count) * pointCount} tabs`;
  $("run").textContent = isHundred
    ? `30タブ開始（${100 * pointCount}画像まで）`
    : `${Number(count) * pointCount}タブを作成して入力`;
}

function renderJob(job) {
  if (!job) return;
  const total = Number(job.total || 0);
  const completed = Number(job.completed || 0);
  $("tabProgress").textContent = `${completed}/${total}`;
  $("tabBar").style.width = total ? `${Math.round((completed / total) * 100)}%` : "0%";
  $("downloadProgress").textContent = `${Number(job.downloaded || 0)}`;
}

function setMode(mode) {
  const isBanner = mode === "banner";
  const isPredict = mode === "predict";
  const isCollect = mode === "collect";
  $("bannerPanel").hidden = !isBanner;
  $("predictPanel").hidden = !isPredict;
  $("collectPanel").hidden = !isCollect;
  $("bannerMode").classList.toggle("active", isBanner);
  $("predictMode").classList.toggle("active", isPredict);
  $("collectMode").classList.toggle("active", isCollect);
  document.querySelector("h1").textContent = isBanner ? "Banner生成" : (isPredict ? "予測をかける" : "予測収集");
  if (isPredict) {
    showPredictRuns();
    loadRuns();
  }
  if (isCollect) loadCollectRuns();
}

function showPredictRuns() {
  selectedPredictionRunId = "";
  $("predictRunsPanel").hidden = false;
  $("selectedRun").hidden = true;
  $("backToRuns").hidden = true;
  $("predictUploadPanel").hidden = true;
  $("predictFormPanel").hidden = true;
}

async function loadRuns() {
  const response = await chrome.runtime.sendMessage({ type: "bannerGen.getRuns" });
  const runs = (response?.runs || []).filter((run) => Number(run.downloaded || 0) > 0);
  $("runList").innerHTML = "";
  if (!runs.length) {
    $("runList").innerHTML = '<p class="empty-text">実行済みフォルダはまだありません。</p>';
    return;
  }
  for (const run of runs) {
    const runId = String(run.runFolder || "").split("/").pop() || run.runId || "run";
    const button = document.createElement("button");
    button.className = "run-item";
    button.type = "button";
    const predictions = (run.predictions || []).length;
    button.innerHTML = `<strong>${runId}</strong><span>${run.downloaded || 0}枚 / 予測${predictions}件</span>`;
    button.addEventListener("click", async () => {
      showPredictUploadForRun(run);
      $("predictUploadStatus").textContent = "Excelをアップロードして予測パラメータを確認してください。";
    });
    $("runList").appendChild(button);
  }
}

async function collectRun(runId) {
  $("collectStatus").textContent = "予測データを収集しています...（数分かかることがあります）";
  const result = await chrome.runtime.sendMessage({
    type: "bannerGen.collectPredictionRun",
    runId
  });
  $("collectStatus").textContent = result?.ok
    ? `予測データを保存しました: ${result.count}件${result.rankingWorkbook?.filename ? " / Excel作成済み" : (result.rankingWorkbookError ? ` / Excel失敗: ${result.rankingWorkbookError}` : "")}`
    : (result?.message || "予測データを保存できませんでした。");
  loadCollectRuns();
}

async function loadCollectRuns() {
  const response = await chrome.runtime.sendMessage({ type: "bannerGen.getRuns" });
  const runs = (response?.runs || [])
    .filter((run) => Number(run.downloaded || 0) > 0)
    .filter((run) => (run.predictions || []).length > 0);
  $("collectRunList").innerHTML = "";
  if (!runs.length) {
    $("collectRunList").innerHTML = '<p class="empty-text">収集できる予測済みフォルダはまだありません。</p>';
    return;
  }
  for (const run of runs) {
    const runId = String(run.runFolder || "").split("/").pop() || run.runId || "run";
    const predictions = run.predictions || [];
    const collected = predictions.filter((item) => item.status === "collected").length;
    const button = document.createElement("button");
    button.className = "run-item";
    button.type = "button";
    const excelCount = (run.rankingWorkbooks || []).length;
    const excel = excelCount
      ? ` / Excel${excelCount}件`
      : run.rankingWorkbook?.filename
      ? " / Excelあり"
      : (run.rankingWorkbookError ? ` / Excel失敗: ${run.rankingWorkbookError}` : "");
    button.innerHTML = `<strong>${runId}</strong><span>${run.downloaded || 0}枚 / 予測${predictions.length}件 / 保存${collected}件${excel}</span>`;
    button.addEventListener("click", () => collectRun(run.runId));
    $("collectRunList").appendChild(button);
  }
}

function showPredictForm() {
  $("predictFormPanel").hidden = false;
}

function showPredictUploadForRun(run) {
  selectedPredictionRunId = run.runId;
  const runLabel = String(run.runFolder || "").split("/").pop() || run.runId || "run";
  const names = (run.predictions || []).map((item) => `${item.name} (${item.status || "saved"})`);
  $("predictRunsPanel").hidden = true;
  $("selectedRun").hidden = false;
  $("selectedRun").textContent = names.length
    ? `選択中: ${runLabel}\n保存済み件名:\n${names.join("\n")}`
    : `選択中: ${runLabel}\n保存済み件名: なし`;
  $("predictResultNames").value = (run.predictions || []).map((item) => item.name).filter(Boolean).join("\n");
  $("backToRuns").hidden = false;
  $("predictUploadPanel").hidden = false;
  $("predictFormPanel").hidden = false;
}

async function loadValues() {
  const saved = await chrome.storage.local.get({ ...DEFAULTS, ...PREDICT_DEFAULTS });
  if (!String(saved.targetUrl || "").startsWith("https://banner-gen.lab.stg.d-cri.jp/")) {
    saved.targetUrl = DEFAULTS.targetUrl;
    await chrome.storage.local.set({ targetUrl: DEFAULTS.targetUrl });
  }
  FIELD_IDS.forEach((id) => {
    if (id === "appealPoint") return;
    $(id).value = saved[id] ?? DEFAULTS[id] ?? "";
  });
  setAppealPoints(saved.appealPoint ?? DEFAULTS.appealPoint ?? "");
  PREDICT_FIELD_IDS.forEach((id) => {
    $(id).value = saved[id] ?? PREDICT_DEFAULTS[id] ?? "";
  });
  $("tabCount").value = normalizeTabCount($("tabCount").value);
  updateTabLabels();
  if (saved.formReady) {
    showForm();
  } else {
    showUploadOnly();
  }
}

function collectValues() {
  return FIELD_IDS.reduce((values, id) => {
    values[id] = id === "appealPoint" ? collectAppealPoints().join("\n") : $(id).value;
    return values;
  }, {});
}

function collectPredictionValues() {
  return PREDICT_FIELD_IDS.reduce((values, id) => {
    values[id] = $(id).value;
    return values;
  }, {});
}

function readU16(view, offset) {
  return view.getUint16(offset, true);
}

function readU32(view, offset) {
  return view.getUint32(offset, true);
}

async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function unzipEntries(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= 0; i -= 1) {
    if (readU32(view, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("ExcelのZIP構造を読めませんでした。");
  const count = readU16(view, eocd + 10);
  let offset = readU32(view, eocd + 16);
  const files = {};
  for (let i = 0; i < count; i += 1) {
    if (readU32(view, offset) !== 0x02014b50) break;
    const method = readU16(view, offset + 10);
    const compSize = readU32(view, offset + 20);
    const nameLen = readU16(view, offset + 28);
    const extraLen = readU16(view, offset + 30);
    const commentLen = readU16(view, offset + 32);
    const localOffset = readU32(view, offset + 42);
    const name = decoder.decode(bytes.slice(offset + 46, offset + 46 + nameLen));
    const localNameLen = readU16(view, localOffset + 26);
    const localExtraLen = readU16(view, localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compressed = bytes.slice(dataStart, dataStart + compSize);
    const data = method === 0 ? compressed : await inflateRaw(compressed);
    files[name] = decoder.decode(data);
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const isPhoneticText = (node) => {
    for (let current = node.parentElement; current; current = current.parentElement) {
      if (current.localName === "rPh" || current.localName === "phoneticPr") return true;
    }
    return false;
  };
  return [...doc.getElementsByTagName("si")].map((si) =>
    [...si.getElementsByTagName("t")]
      .filter((t) => !isPhoneticText(t))
      .map((t) => t.textContent || "")
      .join("")
  );
}

function parseSheetValues(xml, sharedStrings) {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const cells = {};
  for (const cell of doc.getElementsByTagName("c")) {
    const ref = cell.getAttribute("r");
    const type = cell.getAttribute("t");
    let value = "";
    if (type === "inlineStr") {
      value = [...cell.getElementsByTagName("t")].map((t) => t.textContent || "").join("");
    } else {
      const v = cell.getElementsByTagName("v")[0]?.textContent ?? "";
      value = type === "s" ? sharedStrings[Number(v)] || "" : v;
    }
    cells[ref] = value;
  }
  return cells;
}

function normalizePurpose(value) {
  const text = String(value || "").replace(/[()]/g, (m) => m === "(" ? "（" : "）");
  if (text.includes("リード") || text.includes("CV")) return "リード獲得（CV促進）";
  if (text.includes("認知")) return "認知拡大";
  if (text.includes("購買") || text.includes("購入")) return "購買促進";
  return text || DEFAULTS.purpose;
}

function normalizeAspect(value) {
  const text = String(value || "");
  if (text.includes("1:1") || text.includes("正方")) return "正方形 (1:1)";
  if (text.includes("9:16") || text.includes("縦")) return "縦長 (9:16)";
  return "横長 (16:9)";
}

function normalizeCount(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULTS.tabCount;
  if (n <= 1) return "1";
  if (n <= 5) return "5";
  return "100";
}

function pickFromCells(cells, label) {
  const entries = Object.entries(cells);
  const normalizeLabel = (value) => String(value || "").replace(/\s+/g, "").trim();
  const target = normalizeLabel(label);
  const hit = entries.find(([ref, value]) =>
    ref.startsWith("A") && normalizeLabel(value) === target
  ) || entries.find(([ref, value]) =>
    ref.startsWith("A") && normalizeLabel(value).includes(target)
  );
  if (!hit) return "";
  const row = hit[0].replace(/\D/g, "");
  return cells[`B${row}`] || "";
}

async function parseRequestExcel(file) {
  const files = await unzipEntries(await file.arrayBuffer());
  const sheetXml = files["xl/worksheets/sheet1.xml"];
  if (!sheetXml) throw new Error("依頼書シートを見つけられませんでした。");
  const shared = parseSharedStrings(files["xl/sharedStrings.xml"]);
  const cells = parseSheetValues(sheetXml, shared);
  const appeal = ["訴求ポイント❶", "訴求ポイント❷", "訴求ポイント❸", "訴求ポイント❹", "訴求ポイント❺"]
    .map((label) => pickFromCells(cells, label))
    .filter(Boolean)
    .join("\n");
  return {
    companyName: pickFromCells(cells, "社名"),
    industry: pickFromCells(cells, "業種"),
    business: pickFromCells(cells, "事業内容"),
    productName: pickFromCells(cells, "商品名"),
    segment: pickFromCells(cells, "セグメント"),
    purpose: normalizePurpose(pickFromCells(cells, "目的")),
    appealPoint: appeal,
    crConcept: pickFromCells(cells, "CRコンセプト"),
    aspectRatioLabel: normalizeAspect(pickFromCells(cells, "画像サイズ❶")),
    tabCount: normalizeCount(pickFromCells(cells, "生成したい本数")),
    format: "PNG",
    prediction: {
      predictCampaignStatus: pickFromCells(cells, "キャンペーンを選択"),
      predictPlatform: pickFromCells(cells, "プラットフォーム"),
      predictAdFormat: pickFromCells(cells, "アドフォーマット"),
      predictClient: pickFromCells(cells, "クライアント"),
      predictAdAccount: pickFromCells(cells, "広告アカウント"),
      predictCampaign: pickFromCells(cells, "キャンペーン"),
      predictAdGroup: pickFromCells(cells, "広告グループ"),
      predictGoogleImageSize: pickFromCells(cells, "画像サイズ(Googleのみ)"),
      predictKpi: pickFromCells(cells, "KPI指標")
    }
  };
}

function applyPredictionValues(values) {
  PREDICT_FIELD_IDS.forEach((id) => {
    $(id).value = values?.[id] ?? "";
  });
  showPredictForm();
}

async function applyExcelValues(file) {
  $("uploadStatus").textContent = "読み取り中...";
  const parsed = await parseRequestExcel(file);
  FIELD_IDS.forEach((id) => {
    if (id === "appealPoint") {
      setAppealPoints(parsed[id] || "");
    } else if (parsed[id] !== undefined && parsed[id] !== "") {
      $(id).value = parsed[id];
    } else if (id === "format") {
      $(id).value = "PNG";
    } else if (id === "purpose") {
      $(id).value = DEFAULTS.purpose;
    } else if (id === "aspectRatioLabel") {
      $(id).value = DEFAULTS.aspectRatioLabel;
    } else if (id === "tabCount") {
      $(id).value = DEFAULTS.tabCount;
    } else {
      $(id).value = "";
    }
  });
  updateTabLabels();
  applyPredictionValues(parsed.prediction);
  showForm();
  await chrome.storage.local.set({
    ...collectValues(),
    ...collectPredictionValues(),
    formReady: true,
    predictionReady: true
  });
}

async function applyPredictExcelValues(file) {
  $("predictUploadStatus").textContent = "読み取り中...";
  const parsed = await parseRequestExcel(file);
  applyPredictionValues(parsed.prediction);
  await chrome.storage.local.set({
    ...collectPredictionValues(),
    predictionReady: true
  });
  $("predictUploadStatus").textContent = "Excelから読み取りました。足りない項目を入力してください。";
}

async function resetBannerForm() {
  FIELD_IDS.forEach((id) => {
    if (id === "appealPoint") return;
    $(id).value = DEFAULTS[id] ?? "";
  });
  setAppealPoints(DEFAULTS.appealPoint);
  updateTabLabels();
  renderJob({ completed: 0, total: 0, downloaded: 0 });
  $("savePath").textContent = "保存先: -";
  $("logOutput").textContent = "";
  $("status").textContent = "Excelを選択してください。";
  await chrome.storage.local.set({ ...DEFAULTS, formReady: false });
  await chrome.runtime.sendMessage({ type: "bannerGen.resetState" });
  showUploadOnly();
}

async function run() {
  const button = $("run");
  const status = $("status");
  const values = collectValues();
  values.targetUrl = DEFAULTS.targetUrl;
  values.tabCount = normalizeTabCount(values.tabCount);
  await chrome.storage.local.set(values);

  button.disabled = true;
  try {
    status.textContent = values.tabCount === "100"
      ? "30タブを作成中... 100画像まで自動追加します。"
      : `${values.tabCount}タブを作成中... このポップアップを閉じても続きます。`;
    const response = await chrome.runtime.sendMessage({
      type: "bannerGen.createAndFill",
      values
    });
    if (!response?.ok) throw new Error(response?.error || "Unknown error");
    status.textContent = "開始しました。閉じてもバックグラウンドで続きます。";
  } catch (error) {
    status.textContent = `停止: ${error.message || error}`;
  } finally {
    button.disabled = false;
  }
}

async function refreshStatus() {
  try {
    const response = await chrome.runtime.sendMessage({ type: "bannerGen.getJob" });
    const job = response?.job;
    if (!job) return;
    renderJob(job);
    const logs = await chrome.runtime.sendMessage({ type: "bannerGen.getLogs" });
    if (logs?.ok) {
      $("logOutput").textContent = logs.logs.join("\n");
      $("logOutput").scrollTop = $("logOutput").scrollHeight;
    }
    const saveInfo = await chrome.runtime.sendMessage({ type: "bannerGen.getSaveInfo" });
    if (saveInfo?.path) {
      $("savePath").textContent = `保存先: ${saveInfo.path}`;
    } else if (job.runFolder) {
      $("savePath").textContent = `予定保存先: Downloads/${job.runFolder}`;
    }
    if (job.error) {
      $("status").textContent = `停止: ${job.error}`;
      return;
    }
    if (job.lastDownloadError) {
      $("status").textContent = `保存エラー: ${job.lastDownloadError}`;
      return;
    }
    if (job.running) {
      $("status").textContent = `実行中: ${job.completed}/${job.total} タブ完了`;
      return;
    }
    if (job.done) {
      $("status").textContent = `完了: ${job.total}タブを入力してGenerateを押しました。`;
    }
  } catch {
    // Popup status is best effort only.
  }
}

document.addEventListener("DOMContentLoaded", () => {
  loadValues();
  refreshStatus();
  setInterval(refreshStatus, 1000);
  $("tabCount").addEventListener("change", updateTabLabels);
  APPEAL_POINT_IDS.forEach((id) => $(id).addEventListener("input", updateTabLabels));
  $("run").addEventListener("click", run);
  $("refreshBanner").addEventListener("click", resetBannerForm);
  $("excelUpload").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      await applyExcelValues(file);
      $("status").textContent = "Excelから読み取りました。足りない項目を入力してください。";
    } catch (error) {
      $("uploadStatus").textContent = `読み取りエラー: ${error.message || error}`;
    } finally {
      event.target.value = "";
    }
  });
  $("predictExcelUpload").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      await applyPredictExcelValues(file);
    } catch (error) {
      $("predictUploadStatus").textContent = `読み取りエラー: ${error.message || error}`;
    } finally {
      event.target.value = "";
    }
  });
  $("startPrediction").addEventListener("click", async () => {
    if (!selectedPredictionRunId) {
      $("predictUploadStatus").textContent = "先に実行済みフォルダを選択してください。";
      return;
    }
    await chrome.storage.local.set({
      ...collectPredictionValues(),
      predictionReady: true
    });
    $("predictUploadStatus").textContent = "∞AI Adsを開いています...";
    const result = await chrome.runtime.sendMessage({
      type: "bannerGen.startPredictionRun",
      runId: selectedPredictionRunId,
      prediction: collectPredictionValues()
    });
    if (result?.ok && result.predictions?.length) {
      $("predictResultNames").value = result.predictions.map((item) => item.name).filter(Boolean).join("\n");
      await chrome.storage.local.set({ predictResultNames: $("predictResultNames").value });
    }
    $("predictUploadStatus").textContent = result?.ok
      ? "∞AI AdsでCR予測を開始しました。"
      : (result?.message || "∞AI Adsを開けませんでした。");
    loadRuns();
  });
  $("bannerMode").addEventListener("click", () => setMode("banner"));
  $("predictMode").addEventListener("click", () => setMode("predict"));
  $("collectMode").addEventListener("click", () => setMode("collect"));
  $("refreshRuns").addEventListener("click", loadRuns);
  $("refreshCollectRuns").addEventListener("click", loadCollectRuns);
  $("backToRuns").addEventListener("click", showPredictRuns);
  $("openFolder").addEventListener("click", async () => {
    const response = await chrome.runtime.sendMessage({ type: "bannerGen.openFolder" });
    if (!response?.ok) $("status").textContent = response?.message || "保存済み画像がまだありません。";
  });
  $("copyLogs").addEventListener("click", async () => {
    await navigator.clipboard.writeText($("logOutput").textContent || "");
    $("status").textContent = "ログをコピーしました。";
  });
});
