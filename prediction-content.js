(() => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const log = (...args) => console.log("[BannerGen Prediction]", ...args);

  const isVisible = (element) => {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility !== "hidden";
  };

  const dialog = () => [...document.querySelectorAll('[role="dialog"], .MuiDialog-paper')]
    .filter(isVisible)
    .at(-1) || document.body;

  const byText = (selector, text) => [...document.querySelectorAll(selector)].find((element) =>
    isVisible(element) && (element.textContent || "").trim().includes(text)
  );

  const visibleButtons = (text) => [...dialog().querySelectorAll("button")]
    .filter((button) => isVisible(button) && (button.textContent || "").includes(text));

  const clickText = async (selector, text, timeout = 120000) => {
    for (let i = 0; i < timeout / 250; i += 1) {
      const element = byText(selector, text);
      if (element && !element.disabled) {
        element.click();
        await sleep(450);
        return true;
      }
      await sleep(250);
    }
    return false;
  };

  const clickNext = async () => {
    for (let i = 0; i < 120; i += 1) {
      const button = visibleButtons("次へ").find((item) => !item.disabled);
      if (button) {
        button.click();
        await sleep(800);
        return true;
      }
      await sleep(250);
    }
    return false;
  };

  const waitForText = async (text, timeout = 120000) => {
    for (let i = 0; i < timeout / 250; i += 1) {
      if ((dialog().textContent || "").includes(text)) return true;
      await sleep(250);
    }
    return false;
  };

  const selectRadioByInputValue = async (name, value) => {
    const input = dialog().querySelector(`input[name="${CSS.escape(name)}"][value="${CSS.escape(value)}"]`);
    if (!input) return false;
    input.closest("label")?.click();
    input.click();
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await sleep(450);
    return true;
  };

  const selectRadioByValue = async (value) => {
    const input = dialog().querySelector(`input[type="radio"][value="${CSS.escape(value)}"]`);
    if (!input) return false;
    input.closest("label")?.click();
    input.click();
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await sleep(450);
    return true;
  };

  const setNativeValue = (element, value) => {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    descriptor?.set?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const normalizeText = (value) => String(value || "")
    .replace(/[（）]/g, (char) => char === "（" ? "(" : ")")
    .replace(/株式会社|（株）|\(株\)|㈱/g, "")
    .replace(/[\s　・_\-◆]/g, "")
    .toLowerCase();

  const pickOption = (options, value) => {
    const target = normalizeText(value);
    const enabled = options.filter((option) =>
      !option.getAttribute("aria-disabled") &&
      !option.classList.contains("Mui-disabled") &&
      !/no options/i.test(option.textContent || "")
    );
    const exact = enabled.find((option) => {
      const optionText = (option.textContent || "").trim();
      const targetText = String(value || "").trim();
      return optionText === targetText || optionText.includes(targetText) || targetText.includes(optionText);
    });
    if (exact) return exact;
    return enabled.find((option) => {
      const text = normalizeText(option.textContent);
      return text.includes(target) || target.includes(text);
    }) || enabled[0];
  };

  const autocompleteSearches = (idPart, value) => {
    const text = String(value || "").trim();
    if (!text) return [];
    const searches = [text];
    if (idPart === "account") {
      searches.push(text.replace(/^\d+\s*\/\s*/, ""));
      searches.push("DHC CO.,Ltd.");
      searches.push("DHC");
    }
    return [...new Set(searches.filter(Boolean))];
  };

  const fireClick = (element) => {
    const rect = element.getBoundingClientRect();
    const point = {
      clientX: rect.left + Math.max(1, rect.width / 2),
      clientY: rect.top + Math.max(1, rect.height / 2)
    };
    ["pointerdown", "mousedown", "mouseup", "click"].forEach((type) => {
      const EventClass = type.startsWith("pointer") && window.PointerEvent ? PointerEvent : MouseEvent;
      element.dispatchEvent(new EventClass(type, {
        bubbles: true,
        cancelable: true,
        view: window,
        buttons: type.endsWith("down") ? 1 : 0,
        ...point
      }));
    });
  };

  const optionCandidates = (control) => {
    const listboxId = control.getAttribute("aria-controls");
    const listbox = listboxId ? document.getElementById(listboxId) : null;
    const candidates = [...(listbox || document).querySelectorAll('[role="option"], .MuiAutocomplete-option, li')];
    return [...new Set(candidates)]
      .map((item) => item.closest('[role="option"]') || item)
      .filter((item) => isVisible(item) && (item.textContent || "").trim());
  };

  const findControl = (idPart, fallbackIndex) => {
    const controls = [...dialog().querySelectorAll('[role="combobox"]')].filter(isVisible);
    const target = String(idPart || "").toLowerCase();
    return controls.find((control) => (control.id || "").toLowerCase().includes(target) && !/empty/i.test(control.id || ""))
      || controls.find((control) => (control.id || "").toLowerCase().includes(target))
      || controls[fallbackIndex];
  };

  const isCommitted = (control) => {
    const root = control?.closest(".base-Input-root")?.parentElement || control?.parentElement?.parentElement;
    return Boolean(
      root?.getAttribute("value") ||
      root?.querySelector('button svg path[d^="M19 6.41"]')
    );
  };

  const clickAutocompleteOption = (option) => {
    option.scrollIntoView({ block: "center" });
    const rect = option.getBoundingClientRect();
    const eventInit = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2
    };
    option.dispatchEvent(new PointerEvent("pointerdown", eventInit));
    option.dispatchEvent(new MouseEvent("mousedown", eventInit));
    option.dispatchEvent(new PointerEvent("pointerup", eventInit));
    option.dispatchEvent(new MouseEvent("mouseup", eventInit));
    option.dispatchEvent(new MouseEvent("click", eventInit));
    option.click();
  };

  const waitForManualCommit = async (idPart, fallbackIndex, label) => {
    const control = findControl(idPart, fallbackIndex);
    if (isCommitted(control)) return true;
    log(`manual wait: select ${label}`);
    for (let i = 0; i < 600; i += 1) {
      const current = findControl(idPart, fallbackIndex);
      if (isCommitted(current)) {
        log(`manual selected: ${label}`);
        await sleep(500);
        return true;
      }
      await sleep(500);
    }
    return false;
  };

  const chooseSelect = async (idPart, fallbackIndex, value) => {
    if (!value) return true;
    const searches = autocompleteSearches(idPart, value);
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const control = findControl(idPart, fallbackIndex);
      if (!control || (/empty/i.test(control.id || "") && idPart !== "imageSize")) {
        log("select not ready", { idPart, id: control?.id });
        await sleep(500);
        continue;
      }
      control.scrollIntoView({ block: "center" });
      const searchValue = searches[attempt] || value;
      control.focus();
      setNativeValue(control, searchValue);
      log("typed autocomplete", { idPart, value: searchValue });

      for (let i = 0; i < 50; i += 1) {
        const options = optionCandidates(control);
        const option = options.find((item) => {
          const optionText = (item.innerText || item.textContent || "").trim();
          const targetText = String(value).trim();
          return optionText === targetText || optionText.includes(targetText) || targetText.includes(optionText);
        })
          || pickOption(options, value);
        if (!option) {
          await sleep(80);
          continue;
        }
        clickAutocompleteOption(option);
        log("clicked autocomplete option", { idPart, option: (option.textContent || "").trim() });

        for (let j = 0; j < 20; j += 1) {
          if (isCommitted(control)) {
            control.blur();
            await sleep(80);
            return true;
          }
          await sleep(80);
        }

        clickAutocompleteOption(option);
        control.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
        await sleep(150);
        if (isCommitted(control)) return true;
      }
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await sleep(100);
    }
    log("option not found", { idPart, value });
    return false;
  };

  const waitForDependentSelect = async (idPart, fallbackIndex) => {
    for (let i = 0; i < 60; i += 1) {
      const control = findControl(idPart, fallbackIndex);
      if (control && !/empty/i.test(control.id || "")) return true;
      await sleep(250);
    }
    return false;
  };

  const dataUrlToFile = (dataUrl, name) => {
    const [header, body] = dataUrl.split(",");
    const mime = header.match(/data:([^;]+)/)?.[1] || "image/png";
    const binary = atob(body);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new File([bytes], name, { type: mime });
  };

  const uploadFiles = async (images) => {
    const input = dialog().querySelector('input[type="file"][multiple], input[type="file"]');
    const dropzone = dialog().querySelector(".dropzone") || input?.closest("div");
    if (!input || !dropzone) return false;

    const transfer = new DataTransfer();
    images.slice(0, 10).forEach((image, index) => {
      transfer.items.add(dataUrlToFile(image.imageBase64, image.filename || `${index + 1}.png`));
    });

    input.files = transfer.files;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    dropzone.dispatchEvent(new DragEvent("drop", {
      bubbles: true,
      cancelable: true,
      dataTransfer: transfer
    }));
    await sleep(2500);
    return true;
  };

  const waitForUploadStep = async () => {
    for (let i = 0; i < 120; i += 1) {
      if (dialog().querySelector('input[type="file"]')) return true;
      await sleep(500);
    }
    return false;
  };

  const normalizeKpi = (value) => {
    const text = String(value || "").toLowerCase();
    if (text.includes("imp")) return "Imp";
    return "Cost";
  };

  const setKpi = async (value) => {
    const target = normalizeKpi(value);
    const labels = [...dialog().querySelectorAll("label")].filter((label) =>
      ["Imp", "Cost"].includes((label.textContent || "").trim())
    );
    labels.forEach((label) => {
      const name = (label.textContent || "").trim();
      const input = label.querySelector('input[type="checkbox"]');
      if (!input) return;
      const shouldCheck = name === target;
      if (input.checked !== shouldCheck) {
        label.click();
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
    await sleep(250);
  };

  const predictionName = (prediction = {}, batchIndex = 0, batchTotal = 1, plannedName = "") => {
    if (plannedName) return plannedName;
    const client = String(prediction.predictClient || "").trim();
    const platform = String(prediction.predictPlatform || "").trim();
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const dd = String(now.getDate()).padStart(2, "0");
    const hh = String(now.getHours()).padStart(2, "0");
    const min = String(now.getMinutes()).padStart(2, "0");
    const base = [client, platform, `${yyyy}${mm}${dd}${hh}${min}`].filter(Boolean).join("_");
    return batchTotal > 1 ? `${base}_${String(batchIndex + 1).padStart(2, "0")}` : base;
  };

  const fillFinalStep = async (prediction = {}, batchIndex = 0, batchTotal = 1, plannedName = "") => {
    const ready = await waitForText("予測に使用するKPI", 120000);
    if (!ready) return false;
    const name = predictionName(prediction, batchIndex, batchTotal, plannedName);
    await setKpi(prediction.predictKpi);
    const nameInput = dialog().querySelector('input[name="name"]');
    if (nameInput) {
      nameInput.scrollIntoView({ block: "center" });
      nameInput.focus();
      setNativeValue(nameInput, name);
      nameInput.blur();
    }
    return name;
  };

  const fillInfoStep = async (prediction = {}) => {
    const platform = String(prediction.predictPlatform || "").toLowerCase().includes("facebook") ? "FACEBOOK" : "GOOGLE";
    await selectRadioByInputValue("media", platform);

    const adFormat = String(prediction.predictAdFormat || "");
    if (platform === "FACEBOOK" || adFormat.includes("レスポンシブ")) {
      await selectRadioByInputValue("imageAdFormat", "RESPONSIVE");
    } else if (adFormat.includes("デマンド")) {
      await selectRadioByInputValue("imageAdFormat", "DEMAND_GEN");
    } else {
      await selectRadioByInputValue("imageAdFormat", "IMAGE");
    }

    await chooseSelect("client", 0, prediction.predictClient);
    await waitForManualCommit("client", 0, "クライアント");
    await waitForDependentSelect("account", 1);
    await chooseSelect("account", 1, prediction.predictAdAccount);
    await waitForManualCommit("account", 1, "広告アカウント");
    await waitForDependentSelect("campaign", 2);
    await chooseSelect("campaign", 2, prediction.predictCampaign);
    await waitForManualCommit("campaign", 2, "キャンペーン");
    await waitForDependentSelect("adgroup", 3);
    await chooseSelect("adgroup", 3, prediction.predictAdGroup);
    await waitForManualCommit("adgroup", 3, "広告グループ");
    await chooseSelect("imageSize", 4, prediction.predictGoogleImageSize);
  };

  window.__bannerGenStartPrediction = async ({ prediction, images, batchIndex = 0, batchTotal = 1, predictionName: plannedName = "" } = {}) => {
    log("start", { imageCount: images?.length || 0, prediction });

    const opened = await clickText("button", "CRを予測");
    if (!opened) return { ok: false, step: "open", error: "CRを予測 button not found" };

    const existing = String(prediction?.predictCampaignStatus || "").includes("配信中");
    await selectRadioByValue(existing ? "EXISTING" : "NEW");
    await clickNext();

    await fillInfoStep(prediction);
    const movedToUpload = await clickNext();
    if (!movedToUpload) {
      return {
        ok: false,
        step: "info",
        error: "Required dropdown options did not resolve. Please choose the modal dropdowns manually, then click 次へ."
      };
    }

    const uploadReady = await waitForUploadStep();
    if (!uploadReady) return { ok: false, step: "upload", error: "upload input not found" };

    const uploaded = await uploadFiles(images || []);
    if (!uploaded) return { ok: false, step: "upload", error: "file upload failed" };

    const movedToFinal = await clickNext();
    if (!movedToFinal) return { ok: false, step: "prediction", error: "final prediction step not ready" };

    const name = await fillFinalStep(prediction, batchIndex, batchTotal, plannedName);
    if (!name) return { ok: false, step: "prediction", error: "prediction form not found" };

    const predictButton = visibleButtons("予測する").find((item) => !item.disabled);
    if (!predictButton) return { ok: false, step: "prediction", error: "予測する button not ready", predictionName: name };
    predictButton.click();
    await sleep(500);

    return { ok: true, uploaded: images?.length || 0, submitted: true, predictionName: name };
  };
})();
