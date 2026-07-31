(() => {
  if (window.__bannerGenFillOnly) return;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const GENERATE_PATH = "/api/generate";
  const sentImages = new Set();

  const log = (...args) => {
    console.log("[BannerGen]", ...args);
    chrome.runtime.sendMessage({
      type: "bannerGen.log",
      message: args.map((arg) => typeof arg === "string" ? arg : JSON.stringify(arg)).join(" ")
    });
  };

  const byText = (selector, text) => {
    const normalized = (text || "").trim();
    return [...document.querySelectorAll(selector)].find((element) =>
      (element.textContent || "").trim().includes(normalized)
    );
  };

  const byAnyText = (selector, patterns) => [...document.querySelectorAll(selector)].find((element) => {
    const text = (element.textContent || "").trim();
    return patterns.some((pattern) => typeof pattern === "string" ? text.includes(pattern) : pattern.test(text));
  });

  const emit = (element, type) => {
    element.dispatchEvent(new Event(type, { bubbles: true }));
  };

  const setNativeValue = (element, value) => {
    const prototype = element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : element instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");
    descriptor?.set?.call(element, value);
  };

  const setField = (selector, value) => {
    const element = document.querySelector(selector);
    if (!element) return false;

    if (element instanceof HTMLSelectElement) {
      const wanted = String(value || "");
      const option = [...element.options].find((item) => item.text.trim() === wanted || item.value === wanted)
        || [...element.options].find((item) => item.text.includes(wanted) || item.value.includes(wanted))
        || (wanted.includes("16:9") ? [...element.options].find((item) => `${item.text} ${item.value}`.includes("16:9")) : null)
        || (wanted.includes("9:16") ? [...element.options].find((item) => `${item.text} ${item.value}`.includes("9:16")) : null)
        || (wanted.includes("1:1") ? [...element.options].find((item) => `${item.text} ${item.value}`.includes("1:1")) : null)
        || (/png/i.test(wanted) ? [...element.options].find((item) => /png/i.test(`${item.text} ${item.value}`)) : null);
      if (option) setNativeValue(element, option.value);
      emit(element, "change");
      return true;
    }

    setNativeValue(element, value || "");
    emit(element, "input");
    emit(element, "change");
    return true;
  };

  const clickGenerate = async () => {
    for (let i = 0; i < 30; i += 1) {
      const button = byAnyText("button", [
        "バナー画像を生成する",
        /generate.*banner/i,
        /create.*banner/i,
        /generate.*image/i
      ]);
      if (button && !button.disabled) {
        button.click();
        return true;
      }
      await sleep(200);
    }
    return false;
  };

  const waitForForm = async () => {
    for (let i = 0; i < 1200; i += 1) {
      if (document.querySelector('[x-model="form.companyName"]')) return true;
      await sleep(100);
    }
    return false;
  };

  const sendImagesToDownloader = (data) => {
    const images = (data?.images || []).filter((image) => {
      const key = image.imageId || image.imageBase64?.slice(0, 120);
      if (!key || sentImages.has(key)) return false;
      sentImages.add(key);
      return true;
    });
    if (!images.length) return;
    log("Sending images to background", images.length);
    chrome.runtime.sendMessage({
      type: "bannerGen.downloadImages",
      images,
      source: {
        href: location.href,
        title: document.title,
        runFolder: data?.source?.runFolder || window.__bannerGenRunInfo?.runFolder,
        appealPointIndex: data?.source?.appealPointIndex ?? window.__bannerGenRunInfo?.appealPointIndex ?? 0
      }
    });
  };

  const sendRateLimitToBackground = (data = {}) => {
    log("Generate rate limited", data.status || 429);
    chrome.runtime.sendMessage({
      type: "bannerGen.generateRateLimited",
      status: data.status || 429,
      source: {
        href: location.href,
        title: document.title,
        runFolder: data?.source?.runFolder || window.__bannerGenRunInfo?.runFolder,
        appealPointIndex: data?.source?.appealPointIndex ?? window.__bannerGenRunInfo?.appealPointIndex ?? 0
      }
    });
  };

  const scanRenderedImages = () => {
    const images = [...document.querySelectorAll("img")]
      .map((img, index) => ({
        api: "rendered",
        imageId: img.id || img.alt || `rendered-${index}`,
        imageBase64: img.currentSrc || img.src
      }))
      .filter((image) => image.imageBase64?.startsWith("data:image/"));
    sendImagesToDownloader({ images });
  };

  const installImageObserver = () => {
    scanRenderedImages();
    const observer = new MutationObserver(scanRenderedImages);
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["src"]
    });
    setInterval(scanRenderedImages, 3000);
  };

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    if (event.data?.type === "bannerGen.log") {
      log("MAIN", event.data.message || "");
      return;
    }
    if (event.data?.type !== "bannerGen.images") return;
    log("Received images from MAIN", event.data.images?.length || 0);
    sendImagesToDownloader({
      images: event.data.images,
      source: event.data.source
    });
  });

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    if (event.data?.type !== "bannerGen.rateLimited") return;
    sendRateLimitToBackground(event.data);
  });

  const installFetchCapture = () => {
    if (window.__bannerGenDownloadCaptureInstalled) return;
    window.__bannerGenDownloadCaptureInstalled = true;
    log("Content capture installed");

    const originalFetch = window.fetch;
    if (typeof originalFetch === "function") {
      window.fetch = async (...args) => {
        const response = await originalFetch(...args);
        try {
          const url = typeof args[0] === "string" ? args[0] : args[0]?.url;
          if (String(url || "").includes(GENERATE_PATH)) {
            if (response.status === 429) sendRateLimitToBackground({ status: response.status });
            else response.clone().json().then(sendImagesToDownloader).catch(() => {});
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
                if (this.status === 429) sendRateLimitToBackground({ status: this.status });
                else sendImagesToDownloader(JSON.parse(this.responseText));
              } catch {
                // Keep page behavior untouched if capture fails.
              }
          });
        }
        return originalSend.apply(this, args);
      };
    }
  };

  installFetchCapture();
  installImageObserver();

  window.__bannerGenFillOnly = async (values) => {
    log("Filling started", { tabCount: values.tabCount, runFolder: values.runFolder });
    window.__bannerGenRunInfo = {
      runFolder: values.runFolder,
      appealPointIndex: values.appealPointIndex || 0
    };
    byAnyText("button", ["バナー画像生成", /banner.*generation/i, /banner.*create/i])?.click();
    await waitForForm();

    const sampleSelect = document.querySelector('[x-model="selectedSampleIdx"]');
    if (sampleSelect) {
      setNativeValue(sampleSelect, "");
      emit(sampleSelect, "change");
      await sleep(100);
    }

    setField('[x-model="form.tuningUrl"]', values.tuningUrl);
    setField('[x-model="form.companyName"]', values.companyName);
    setField('[x-model="form.industry"]', values.industry);
    setField('[x-model="form.business"]', values.business);
    setField('[x-model="form.productName"]', values.productName);
    setField('[x-model="form.segment"]', values.segment);
    setField('[x-model="form.purpose"]', values.purpose);
    setField('[x-model="form.appealPoint"]', values.appealPoint);
    setField('[x-model="form.crConcept"]', values.crConcept);
    setField('[x-model="form.commonEvaluationAxes"]', values.commonEvaluationAxes);
    setField('[x-model="aspectRatioLabel"]', values.aspectRatioLabel);

    const formatSelects = [...document.querySelectorAll("select")].filter((select) =>
      [...select.options].some((option) => option.text.trim() === "PNG")
    );
    formatSelects.at(-1) && setNativeValue(formatSelects.at(-1), values.format || "PNG");
    formatSelects.at(-1) && emit(formatSelects.at(-1), "change");

    const generated = await clickGenerate();
    log("Generate click result", generated);
    return { ok: true, generated };
  };
})();
