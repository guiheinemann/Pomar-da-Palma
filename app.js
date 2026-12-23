(function () {
  "use strict";

  const CFG = window.POMAR_PALMA_CONFIG || {};
  const DEFAULT_SCRIPT_URL =
    CFG.scriptUrl ||
    "https://script.google.com/macros/s/AKfycbxdJKPNZV96aJJsfwFgyrqJLjQPJIuBvb9-eeQ7bz0bY7WhTRk5-3fTn3BDIt9dKKRqGQ/exec";
  const GOOGLE_WEB_CLIENT_ID = String(CFG.googleWebClientId || "").trim();
  const USER_STORAGE_KEY = "pomar_palma_web_google_user";

  const MESES_PT = [
    "01_Janeiro", "02_Fevereiro", "03_Março", "04_Abril",
    "05_Maio", "06_Junho", "07_Julho", "08_Agosto",
    "09_Setembro", "10_Outubro", "11_Novembro", "12_Dezembro"
  ];

  // Croqui experimental (4 blocos, 9 cultivares por bloco, 5 plantas por cultivar; sem cores)
  const CROQUI = [
    {
      bloco: "Bloco 1",
      rows: [
        { f: "F1", cols: ["Lecciana", "Coratina", "Arbosana", "Frantoio", "Manzanilla"] },
        { f: "F2", cols: ["Oliana", "Picual", "Koroneiki", "Arbequina", null] }
      ]
    },
    {
      bloco: "Bloco 2",
      rows: [
        { f: "F3", cols: ["Arbosana", "Frantoio", "Manzanilla", "Lecciana", "Picual"] },
        { f: "F4", cols: ["Arbequina", "Koroneiki", "Oliana", "Coratina", null] }
      ]
    },
    {
      bloco: "Bloco 3",
      rows: [
        { f: "F5", cols: ["Picual", "Lecciana", "Arbequina", "Manzanilla", "Koroneiki"] },
        { f: "F6", cols: ["Coratina", "Arbosana", "Frantoio", "Oliana", null] }
      ]
    },
    {
      bloco: "Bloco 4",
      rows: [
        { f: "F7", cols: ["Koroneiki", "Oliana", "Coratina", "Picual", "Frantoio"] },
        { f: "F8", cols: ["Manzanilla", "Arbequina", "Lecciana", "Arbosana", null] }
      ]
    }
  ];

  const SUBCATS = {
    "Ataque de praga": [
      "Lagarta (Palpita)", "Formiga cortadeira", "Cochonilha-negra",
      "Microácaro", "Percevejo", "Outra praga"
    ],
    "Doença": [
      "Olho-de-pavão", "Cercosporiose", "Antracnose",
      "Tuberculose", "Podridão radicular", "Outra doença"
    ]
  };

  const STEP_TITLES = {
    1: "Observação",
    2: "Fotos da muda",
    3: "Croqui e planta",
    4: "Revisão e envio"
  };

  const state = {
    user: null,
    tab: "registros",
    tabHistory: [],
    step: 1,
    scrollPos: { registros: 0, historico: 0, config: 0 },
    categoria: "Geral",
    subcategoria: "",
    bloco: "Bloco 1",
    cultivar: "Lecciana",
    plantaNum: 1,
    selectedPhotos: [],
    scriptUrl: localStorage.getItem("pomar_palma_script_url") || DEFAULT_SCRIPT_URL,
    history: JSON.parse(localStorage.getItem("pomar_palma_hist") || "[]")
  };

  // IndexedDB offline fallback queue
  let dbPromise = null;
  function openQueueDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open("PomarPalmaQueueDB", 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("pending")) {
          db.createObjectStore("pending", { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  async function queueAdd(item) {
    const db = await openQueueDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("pending", "readwrite");
      tx.objectStore("pending").put(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function queueAll() {
    const db = await openQueueDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("pending", "readonly");
      const req = tx.objectStore("pending").getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  async function queueRemove(id) {
    const db = await openQueueDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("pending", "readwrite");
      tx.objectStore("pending").delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  const mainEl = document.getElementById("mainContent");
  const views = {
    registros: document.getElementById("viewRegistros"),
    historico: document.getElementById("viewHistorico"),
    config: document.getElementById("viewConfig")
  };

  function showToast(msg) {
    const t = document.getElementById("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.add("hidden"), 3600);
  }

  function esc(s) {
    return String(s || "").replace(/[&<>"']/g, c => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
  }

  function sanitizeFilePart(s) {
    return String(s || "")
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40) || "Item";
  }

  function getCurrentYearMonth(dateObj) {
    const d = dateObj || new Date();
    const year = String(d.getFullYear());
    const monthIndex = d.getMonth();
    const monthFolder = MESES_PT[monthIndex];
    return { year, monthIndex, monthFolder };
  }

  function updateDestPreview() {
    const ym = getCurrentYearMonth(new Date());
    document.getElementById("destFolderText").textContent = `Fotos / ${ym.year} / ${ym.monthFolder}`;
  }

  // GOOGLE IDENTITY SERVICES (WEB / IOS PWA)
  function decodeJwtPayload(token) {
    const parts = String(token || "").split(".");
    if (parts.length < 2) throw new Error("Token inválido");
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const jsonStr = decodeURIComponent(
      atob(padded)
        .split("")
        .map(c => "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2))
        .join("")
    );
    return JSON.parse(jsonStr);
  }

  function setAuthStatus(msg, ok) {
    const el = document.getElementById("authStatus");
    if (!msg) {
      el.classList.add("hidden");
      return;
    }
    el.textContent = msg;
    el.className = "status-msg " + (ok ? "ok" : "err");
    el.classList.remove("hidden");
  }

  function applyUserUI() {
    const gate = document.getElementById("authGate");
    const shell = document.getElementById("appShell");

    if (!state.user || !state.user.email) {
      gate.classList.remove("hidden");
      shell.classList.add("hidden");
      return;
    }

    gate.classList.add("hidden");
    shell.classList.remove("hidden");

    const name = state.user.name || state.user.email;
    const firstName = name.split(" ")[0] || "Conta";
    const initial = (name.trim()[0] || "G").toUpperCase();

    document.getElementById("userPillBtn").textContent = firstName;
    document.getElementById("verifiedUserText").textContent = `${name} (${state.user.email})`;
    document.getElementById("accAvatar").textContent = initial;
    document.getElementById("accName").textContent = name;
    document.getElementById("accEmail").textContent = state.user.email;
  }

  function loadStoredGoogleUser() {
    try {
      const raw = localStorage.getItem(USER_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.email) {
          state.user = parsed;
          applyUserUI();
          return;
        }
      }
    } catch (e) {}
    state.user = null;
    applyUserUI();
  }

  function handleGoogleCredentialResponse(response) {
    try {
      if (!response || !response.credential) {
        setAuthStatus("Não foi possível validar sua conta Google.", false);
        return;
      }
      const payload = decodeJwtPayload(response.credential);
      if (!payload.email) {
        setAuthStatus("A conta Google não retornou um e-mail válido.", false);
        return;
      }
      state.user = {
        name: payload.name || payload.email,
        email: payload.email,
        idToken: response.credential,
        signedInAt: new Date().toISOString()
      };
      localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(state.user));
      setAuthStatus("", true);
      applyUserUI();
      showToast(`Bem-vindo, ${(state.user.name || state.user.email).split(" ")[0]}!`);
    } catch (e) {
      setAuthStatus("Erro ao ler dados da conta Google.", false);
    }
  }

  let gisInitAttempts = 0;
  function initGoogleWebAuth() {
    const wrap = document.getElementById("googleBtnWrap");
    const fallbackBtn = document.getElementById("btnGoogleFallback");

    if (!GOOGLE_WEB_CLIENT_ID || GOOGLE_WEB_CLIENT_ID.includes("COLE_SEU_WEB_CLIENT_ID")) {
      fallbackBtn.classList.remove("hidden");
      setAuthStatus("Configure o Web Client ID no arquivo config.js para ativar o botão Entrar com Google.", false);
      return;
    }

    if (window.google && window.google.accounts && window.google.accounts.id) {
      try {
        window.google.accounts.id.initialize({
          client_id: GOOGLE_WEB_CLIENT_ID,
          callback: handleGoogleCredentialResponse,
          ux_mode: "popup",
          auto_select: false
        });
        wrap.innerHTML = "";
        window.google.accounts.id.renderButton(wrap, {
          theme: "outline",
          size: "large",
          shape: "pill",
          text: "signin_with",
          locale: "pt-BR",
          width: Math.min(340, Math.max(240, wrap.clientWidth || 300))
        });
        fallbackBtn.classList.add("hidden");
        setAuthStatus("", true);
      } catch (e) {
        fallbackBtn.classList.remove("hidden");
        setAuthStatus("Erro ao iniciar o login Google. Verifique a URL autorizada no Google Cloud.", false);
      }
      return;
    }

    gisInitAttempts++;
    if (gisInitAttempts < 25) {
      setTimeout(initGoogleWebAuth, 300);
    } else {
      fallbackBtn.classList.remove("hidden");
      setAuthStatus("Sem conexão com o Google no momento. Conecte-se à internet para fazer o primeiro login.", false);
    }
  }

  document.getElementById("btnGoogleFallback").addEventListener("click", () => {
    gisInitAttempts = 0;
    setAuthStatus("Tentando carregar autenticação do Google...", true);
    initGoogleWebAuth();
  });

  document.getElementById("btnSignOut").addEventListener("click", () => {
    try {
      if (window.google && window.google.accounts && window.google.accounts.id) {
        window.google.accounts.id.disableAutoSelect();
      }
    } catch (e) {}
    localStorage.removeItem(USER_STORAGE_KEY);
    state.user = null;
    applyUserUI();
    showToast("Conta Google desconectada.");
    initGoogleWebAuth();
  });

  document.getElementById("userPillBtn").addEventListener("click", () => switchTab("config", true));

  // Dica de instalação no iPhone (somente Safari fora do modo tela cheia)
  function checkIosInstallHint() {
    const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
    const isStandalone = window.navigator.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
    if (isIos && !isStandalone) {
      document.getElementById("iosInstallHint").classList.remove("hidden");
    }
  }

  // Registro do Service Worker para uso offline no pomar
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    });
  }

  // WIZARD NAVIGATION (4 DEDICATED SCREENS)
  function goToStep(stepNum) {
    state.step = stepNum;
    for (let i = 1; i <= 4; i++) {
      document.getElementById("step" + i).classList.toggle("hidden", i !== stepNum);
    }
    document.getElementById("stepLabel").textContent = `Etapa ${stepNum} de 4`;
    document.getElementById("stepTitleShort").textContent = STEP_TITLES[stepNum] || "";
    document.querySelectorAll(".step-bar").forEach(bar => {
      const s = Number(bar.dataset.step);
      bar.classList.toggle("active", s === stepNum);
      bar.classList.toggle("done", s < stepNum);
    });

    if (stepNum === 3) {
      renderCroqui(document.getElementById("croquiContainer"));
      updatePlantSummary();
    } else if (stepNum === 4) {
      renderReview();
    }
    mainEl.scrollTop = 0;
  }

  document.getElementById("btnNext1").addEventListener("click", () => goToStep(2));
  document.getElementById("btnBack2").addEventListener("click", () => goToStep(1));
  document.getElementById("btnNext2").addEventListener("click", () => {
    if (state.selectedPhotos.length === 0) {
      showToast("Tire ou selecione pelo menos uma foto antes de avançar.");
      return;
    }
    goToStep(3);
  });
  document.getElementById("btnBack3").addEventListener("click", () => goToStep(2));
  document.getElementById("btnNext3").addEventListener("click", () => goToStep(4));
  document.getElementById("btnBack4").addEventListener("click", () => goToStep(3));

  // Tabs
  function switchTab(tab, pushHistory = true) {
    if (!views[tab]) return;
    if (pushHistory && state.tab !== tab) {
      state.tabHistory.push(state.tab);
      if (state.tabHistory.length > 15) state.tabHistory.shift();
    }
    state.scrollPos[state.tab] = mainEl.scrollTop;
    state.tab = tab;

    Object.keys(views).forEach(k => views[k].classList.toggle("hidden", k !== tab));
    document.querySelectorAll(".nav-btn").forEach(b => b.classList.toggle("active", b.dataset.tab === tab));

    if (tab === "historico") renderHistory();
    requestAnimationFrame(() => {
      mainEl.scrollTop = state.scrollPos[tab] || 0;
    });
  }

  document.querySelectorAll(".nav-btn").forEach(btn => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab, true));
  });

  // ETAPA 1: CATEGORIA
  function renderSubcats() {
    const wrap = document.getElementById("subCatWrap");
    const chips = document.getElementById("subCatChips");
    const list = SUBCATS[state.categoria];
    if (!list) {
      wrap.classList.add("hidden");
      state.subcategoria = "";
      return;
    }
    wrap.classList.remove("hidden");
    document.getElementById("subCatTitle").textContent =
      state.categoria === "Ataque de praga" ? "Qual praga? (opcional)" : "Qual doença? (opcional)";
    chips.innerHTML = list.map(item =>
      `<button type="button" class="chip ${state.subcategoria === item ? "active" : ""}" data-sub="${esc(item)}">${esc(item)}</button>`
    ).join("");
    chips.querySelectorAll(".chip").forEach(ch => {
      ch.addEventListener("click", () => {
        state.subcategoria = state.subcategoria === ch.dataset.sub ? "" : ch.dataset.sub;
        renderSubcats();
      });
    });
  }

  document.querySelectorAll(".cat-card").forEach(btn => {
    btn.addEventListener("click", () => {
      state.categoria = btn.dataset.cat;
      state.subcategoria = "";
      document.querySelectorAll(".cat-card").forEach(b => b.classList.toggle("active", b === btn));
      renderSubcats();
    });
  });

  // ETAPA 2: FOTOS
  function processHighResPhoto(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Erro ao ler foto"));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("Imagem inválida"));
        img.onload = () => {
          const origW = img.naturalWidth;
          const origH = img.naturalHeight;
          const MAX_LONG = 2560;
          let targetW = origW;
          let targetH = origH;
          if (Math.max(origW, origH) > MAX_LONG) {
            const ratio = MAX_LONG / Math.max(origW, origH);
            targetW = Math.round(origW * ratio);
            targetH = Math.round(origH * ratio);
          }
          const canvas = document.createElement("canvas");
          canvas.width = targetW;
          canvas.height = targetH;
          canvas.getContext("2d").drawImage(img, 0, 0, targetW, targetH);
          const base64Data = canvas.toDataURL("image/jpeg", 0.92).split(",")[1];

          const tCanvas = document.createElement("canvas");
          const tRatio = 180 / Math.max(origW, origH);
          tCanvas.width = Math.max(60, Math.round(origW * tRatio));
          tCanvas.height = Math.max(60, Math.round(origH * tRatio));
          tCanvas.getContext("2d").drawImage(img, 0, 0, tCanvas.width, tCanvas.height);
          const thumbDataUrl = tCanvas.toDataURL("image/jpeg", 0.75);

          resolve({
            base64Data,
            thumbDataUrl,
            width: targetW,
            height: targetH,
            capturedAt: new Date().toISOString()
          });
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  async function addFiles(fileList) {
    if (!fileList || fileList.length === 0) return;
    for (const f of Array.from(fileList)) {
      try {
        const proc = await processHighResPhoto(f);
        state.selectedPhotos.push(proc);
      } catch (e) {
        showToast("Não foi possível carregar uma das fotos.");
      }
    }
    renderPhotoPreviews();
  }

  function renderPhotoPreviews() {
    const info = document.getElementById("photoQueueInfo");
    const list = document.getElementById("photoPreviewList");
    const n = state.selectedPhotos.length;
    info.textContent = n === 0
      ? "Nenhuma foto selecionada nesta operação."
      : (n === 1 ? "1 foto selecionada." : `${n} fotos selecionadas.`);

    list.innerHTML = state.selectedPhotos.map((p, i) => `
      <div class="preview-item">
        <img src="${p.thumbDataUrl}" alt="Foto ${i + 1}" />
        <button type="button" class="preview-rm" data-idx="${i}">×</button>
        <div class="preview-meta">${p.width}×${p.height} px</div>
      </div>
    `).join("");

    list.querySelectorAll(".preview-rm").forEach(btn => {
      btn.addEventListener("click", () => {
        state.selectedPhotos.splice(Number(btn.dataset.idx), 1);
        renderPhotoPreviews();
      });
    });
  }

  document.getElementById("inputCamera").addEventListener("change", e => {
    addFiles(e.target.files);
    e.target.value = "";
  });
  document.getElementById("inputGallery").addEventListener("change", e => {
    addFiles(e.target.files);
    e.target.value = "";
  });

  // ETAPA 3: CROQUI NEUTRO + BLOCO, CULTIVAR E PLANTA
  function getPlotLocation(blocoName, cultivarName) {
    const blk = CROQUI.find(b => b.bloco === blocoName) || CROQUI[0];
    for (const row of blk.rows) {
      const idx = row.cols.indexOf(cultivarName);
      if (idx !== -1) {
        return { fileira: row.f, coluna: `Coluna ${idx + 1}` };
      }
    }
    return { fileira: blk.rows[0].f, coluna: "Coluna 1" };
  }

  function getCultivarsForBloco(blocoName) {
    const blk = CROQUI.find(b => b.bloco === blocoName) || CROQUI[0];
    const list = [];
    blk.rows.forEach(r => r.cols.forEach(c => { if (c) list.push(c); }));
    return list;
  }

  function populatePlantSelectors() {
    const selBloco = document.getElementById("selBloco");
    selBloco.innerHTML = CROQUI.map(b =>
      `<option value="${esc(b.bloco)}" ${b.bloco === state.bloco ? "selected" : ""}>${esc(b.bloco)}</option>`
    ).join("");

    const cultivars = getCultivarsForBloco(state.bloco);
    if (!cultivars.includes(state.cultivar)) {
      state.cultivar = cultivars[0];
    }
    const selCultivar = document.getElementById("selCultivar");
    selCultivar.innerHTML = cultivars.map(c =>
      `<option value="${esc(c)}" ${c === state.cultivar ? "selected" : ""}>${esc(c)}</option>`
    ).join("");

    const selPlanta = document.getElementById("selPlanta");
    let pHtml = "";
    for (let i = 1; i <= 5; i++) {
      pHtml += `<option value="${i}" ${i === state.plantaNum ? "selected" : ""}>Planta ${i}</option>`;
    }
    selPlanta.innerHTML = pHtml;
  }

  function updatePlantSummary() {
    const loc = getPlotLocation(state.bloco, state.cultivar);
    document.getElementById("plantaResumo").textContent =
      `${state.bloco} · ${state.cultivar} · Planta ${state.plantaNum} (${loc.fileira} · ${loc.coluna})`;
  }

  function renderCroqui(containerEl) {
    let html = `<div class="croqui-board">`;
    html += `<div class="croqui-cols"><div></div><div>Col 1</div><div>Col 2</div><div>Col 3</div><div>Col 4</div><div>Col 5</div></div>`;

    for (const blk of CROQUI) {
      const isBlk = blk.bloco === state.bloco;
      html += `<div class="croqui-block ${isBlk ? "active-block" : ""}">`;
      html += `<div class="croqui-block-title">${esc(blk.bloco.toUpperCase())}</div>`;
      for (const row of blk.rows) {
        html += `<div class="croqui-row">`;
        html += `<div class="croqui-f">${esc(row.f)}</div>`;
        for (const cult of row.cols) {
          if (!cult) {
            html += `<div></div>`;
            continue;
          }
          const isSel = isBlk && cult === state.cultivar;
          let dots = "";
          for (let p = 1; p <= 5; p++) {
            const activeDot = isSel && p === state.plantaNum ? " active-plant" : "";
            dots += `<span class="croqui-dot${activeDot}"></span>`;
          }
          html += `
            <button type="button" class="croqui-cell ${isSel ? "selected" : ""}" data-bloco="${esc(blk.bloco)}" data-cultivar="${esc(cult)}">
              <div class="croqui-cell-name">${esc(cult)}</div>
              <div class="croqui-dots">${dots}</div>
            </button>
          `;
        }
        html += `</div>`;
      }
      html += `</div>`;
    }
    html += `</div>`;
    containerEl.innerHTML = html;

    containerEl.querySelectorAll(".croqui-cell").forEach(cell => {
      cell.addEventListener("click", () => {
        state.bloco = cell.dataset.bloco;
        state.cultivar = cell.dataset.cultivar;
        populatePlantSelectors();
        updatePlantSummary();
        renderCroqui(document.getElementById("croquiContainer"));
        const modal = document.getElementById("croquiModal");
        if (!modal.classList.contains("hidden")) {
          renderCroqui(document.getElementById("croquiModalBody"));
        }
      });
    });
  }

  document.getElementById("selBloco").addEventListener("change", e => {
    state.bloco = e.target.value;
    populatePlantSelectors();
    updatePlantSummary();
    renderCroqui(document.getElementById("croquiContainer"));
  });
  document.getElementById("selCultivar").addEventListener("change", e => {
    state.cultivar = e.target.value;
    updatePlantSummary();
    renderCroqui(document.getElementById("croquiContainer"));
  });
  document.getElementById("selPlanta").addEventListener("change", e => {
    state.plantaNum = Number(e.target.value);
    updatePlantSummary();
    renderCroqui(document.getElementById("croquiContainer"));
  });

  document.getElementById("btnZoomCroqui").addEventListener("click", () => {
    const modal = document.getElementById("croquiModal");
    renderCroqui(document.getElementById("croquiModalBody"));
    modal.classList.remove("hidden");
  });
  document.getElementById("btnCloseModal").addEventListener("click", () => {
    document.getElementById("croquiModal").classList.add("hidden");
  });

  // ETAPA 4: REVISÃO E ENVIO
  function renderReview() {
    const loc = getPlotLocation(state.bloco, state.cultivar);
    const obsCat = state.subcategoria ? `${state.categoria} (${state.subcategoria})` : state.categoria;
    document.getElementById("reviewSummary").innerHTML = `
      <div class="review-row"><span class="review-k">Observação</span><span class="review-v">${esc(obsCat)}</span></div>
      <div class="review-row"><span class="review-k">Bloco</span><span class="review-v">${esc(state.bloco)} · ${esc(loc.fileira)}</span></div>
      <div class="review-row"><span class="review-k">Cultivar</span><span class="review-v">${esc(state.cultivar)}</span></div>
      <div class="review-row"><span class="review-k">Planta</span><span class="review-v">Planta ${state.plantaNum}</span></div>
      <div class="review-row"><span class="review-k">Fotos</span><span class="review-v">${state.selectedPhotos.length} foto(s)</span></div>
    `;
    document.getElementById("reviewThumbs").innerHTML = state.selectedPhotos
      .map((p, i) => `<img src="${p.thumbDataUrl}" alt="Foto ${i + 1}" />`)
      .join("");
    updateDestPreview();
  }

  async function uploadSinglePayload(payload) {
    const resp = await fetch(state.scriptUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload)
    });
    const text = await resp.text();
    let json;
    try { json = JSON.parse(text); } catch (e) { throw new Error("Resposta inválida do servidor."); }
    if (!json.ok) throw new Error(json.error || "Falha ao salvar no Drive.");
    return json;
  }

  function saveHistoryEntry(entry) {
    state.history.unshift(entry);
    if (state.history.length > 80) state.history = state.history.slice(0, 80);
    localStorage.setItem("pomar_palma_hist", JSON.stringify(state.history));
  }

  document.getElementById("btnSubmit").addEventListener("click", async () => {
    if (!state.user || !state.user.email) {
      showToast("Entre com sua conta Google antes de enviar.");
      return;
    }
    if (state.selectedPhotos.length === 0) {
      showToast("Nenhuma foto selecionada.");
      goToStep(2);
      return;
    }

    const btn = document.getElementById("btnSubmit");
    const progBox = document.getElementById("uploadProgressBox");
    const progText = document.getElementById("uploadProgressText");
    const progFill = document.getElementById("uploadProgressFill");

    const loc = getPlotLocation(state.bloco, state.cultivar);
    const blocoShort = state.bloco.replace("Bloco ", "B");
    const plantaCode = `${blocoShort}_${state.cultivar}_P${state.plantaNum}`;
    const obs = document.getElementById("inpObs").value.trim();
    const userName = state.user.name || state.user.email;
    const userEmail = state.user.email;
    const respLabel = `${userName} (${userEmail})`;

    btn.disabled = true;
    progBox.classList.remove("hidden");
    const total = state.selectedPhotos.length;
    let sent = 0;
    let queued = 0;

    for (let i = 0; i < total; i++) {
      const ph = state.selectedPhotos[i];
      const capDate = new Date(ph.capturedAt);
      const ym = getCurrentYearMonth(capDate);
      const catSlug = sanitizeFilePart(state.categoria === "Ataque de praga" ? "Praga" : state.categoria);
      const plantaSlug = sanitizeFilePart(plantaCode);
      const seq = String(Date.now()).slice(-5) + "_" + (i + 1);
      const fileName = `${plantaSlug}_${catSlug}_${seq}.jpg`;

      const payload = {
        fileName,
        mimeType: "image/jpeg",
        base64Data: ph.base64Data,
        year: ym.year,
        monthIndex: ym.monthIndex,
        monthFolder: ym.monthFolder,
        planta: `${state.bloco} · ${state.cultivar} · Planta ${state.plantaNum} (${loc.fileira})`,
        bloco: state.bloco,
        fileira: loc.fileira,
        coluna: loc.coluna,
        cultivar: state.cultivar,
        plantaNum: state.plantaNum,
        categoria: state.categoria,
        subcategoria: state.subcategoria,
        observacao: obs,
        responsavel: respLabel,
        userEmail,
        userName,
        idToken: state.user.idToken || ""
      };

      progText.textContent = `Enviando foto ${i + 1} de ${total} para Fotos / ${ym.year} / ${ym.monthFolder}...`;
      progFill.style.width = `${Math.round(((i + 0.3) / total) * 100)}%`;

      try {
        const res = await uploadSinglePayload(payload);
        sent++;
        saveHistoryEntry({
          id: "ok_" + Date.now() + "_" + i,
          status: "enviado",
          planta: payload.planta,
          categoria: state.categoria,
          subcategoria: state.subcategoria,
          responsavel: userName,
          folderPath: res.folderPath || `${ym.year} / ${ym.monthFolder}`,
          fileName: res.fileName || fileName,
          thumb: ph.thumbDataUrl,
          capturedAt: ph.capturedAt
        });
      } catch (err) {
        queued++;
        const qId = "pend_" + Date.now() + "_" + i;
        await queueAdd({ id: qId, payload, thumb: ph.thumbDataUrl, capturedAt: ph.capturedAt });
      }
      progFill.style.width = `${Math.round(((i + 1) / total) * 100)}%`;
    }

    state.selectedPhotos = [];
    document.getElementById("inpObs").value = "";
    renderPhotoPreviews();
    btn.disabled = false;
    setTimeout(() => {
      progBox.classList.add("hidden");
      goToStep(1);
    }, 800);

    if (queued === 0) {
      showToast(sent === 1 ? "Foto enviada com sucesso para o Drive!" : `${sent} fotos enviadas com sucesso para o Drive!`);
    } else if (sent > 0) {
      showToast(`${sent} enviada(s) agora e ${queued} salva(s) na fila offline.`);
    } else {
      showToast(`Sem conexão no momento: ${queued} foto(s) salva(s) na aba Histórico.`);
    }
  });

  // HISTÓRICO
  async function renderHistory() {
    const pend = await queueAll();
    const retryBtn = document.getElementById("btnRetryPending");
    retryBtn.classList.toggle("hidden", pend.length === 0);

    const total = pend.length + state.history.length;
    document.getElementById("histSummary").textContent =
      `${state.history.length} enviada(s) · ${pend.length} pendente(s) offline`;

    const listEl = document.getElementById("histList");
    if (total === 0) {
      listEl.innerHTML = `<div class="card muted-text">Nenhum registro realizado ainda neste aparelho.</div>`;
      return;
    }

    let html = "";
    for (const p of pend) {
      html += `
        <div class="hist-card">
          <img class="hist-thumb" src="${p.thumb}" alt="Pendente" />
          <div class="hist-body">
            <div class="hist-title">${esc(p.payload.planta)}</div>
            <div class="hist-meta">Destino: Fotos / ${esc(p.payload.year)} / ${esc(p.payload.monthFolder)}</div>
            <span class="badge badge-warn">Aguardando internet</span>
          </div>
        </div>
      `;
    }
    for (const h of state.history) {
      const catCls = h.categoria === "Doença" ? "badge-danger" : (h.categoria === "Ataque de praga" ? "badge-warn" : "badge-olive");
      html += `
        <div class="hist-card">
          <img class="hist-thumb" src="${h.thumb}" alt="Enviada" />
          <div class="hist-body">
            <div class="hist-title">${esc(h.planta)}</div>
            <div class="hist-meta">Pasta: Fotos / ${esc(h.folderPath)}${h.subcategoria ? " · " + esc(h.subcategoria) : ""}${h.responsavel ? " · " + esc(h.responsavel) : ""}</div>
            <div>
              <span class="badge ${catCls}">${esc(h.categoria)}</span>
              <span class="badge badge-ok">Enviado no Drive</span>
            </div>
          </div>
        </div>
      `;
    }
    listEl.innerHTML = html;
  }

  document.getElementById("btnRetryPending").addEventListener("click", async () => {
    const pend = await queueAll();
    if (pend.length === 0) return;
    showToast(`Reenviando ${pend.length} foto(s) pendente(s)...`);
    let okCount = 0;
    for (const item of pend) {
      try {
        const res = await uploadSinglePayload(item.payload);
        await queueRemove(item.id);
        saveHistoryEntry({
          id: "ok_" + Date.now(),
          status: "enviado",
          planta: item.payload.planta,
          categoria: item.payload.categoria,
          subcategoria: item.payload.subcategoria,
          responsavel: item.payload.userName || item.payload.responsavel,
          folderPath: res.folderPath || `${item.payload.year} / ${item.payload.monthFolder}`,
          fileName: res.fileName || item.payload.fileName,
          thumb: item.thumb,
          capturedAt: item.capturedAt
        });
        okCount++;
      } catch (e) {}
    }
    renderHistory();
    showToast(okCount > 0 ? `${okCount} foto(s) enviada(s) para o Drive!` : "Ainda sem conexão com o Drive.");
  });

  // CONTA & SERVIDOR
  document.getElementById("inpScriptUrl").value = state.scriptUrl;

  function showConfigStatus(msg, ok) {
    const el = document.getElementById("configStatus");
    el.textContent = msg;
    el.className = "status-msg " + (ok ? "ok" : "err");
    el.classList.remove("hidden");
  }

  document.getElementById("btnSaveUrl").addEventListener("click", () => {
    const val = document.getElementById("inpScriptUrl").value.trim();
    if (!val.startsWith("https://script.google.com/")) {
      showConfigStatus("A URL precisa começar com https://script.google.com/", false);
      return;
    }
    state.scriptUrl = val;
    localStorage.setItem("pomar_palma_script_url", val);
    showConfigStatus("URL do servidor atualizada.", true);
  });

  document.getElementById("btnResetUrl").addEventListener("click", () => {
    state.scriptUrl = DEFAULT_SCRIPT_URL;
    localStorage.removeItem("pomar_palma_script_url");
    document.getElementById("inpScriptUrl").value = DEFAULT_SCRIPT_URL;
    showConfigStatus("URL padrão restaurada.", true);
  });

  document.getElementById("btnTestUrl").addEventListener("click", async () => {
    const val = document.getElementById("inpScriptUrl").value.trim() || state.scriptUrl;
    showConfigStatus("Testando conexão com Pomar da Palma / Fotos...", true);
    try {
      const resp = await fetch(val, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ action: "ping" })
      });
      const json = JSON.parse(await resp.text());
      if (json.ok) {
        showConfigStatus(json.message || "Conexão confirmada com o Google Drive!", true);
      } else {
        showConfigStatus("Erro: " + (json.error || "não foi possível conectar."), false);
      }
    } catch (e) {
      showConfigStatus("Falha na conexão com o Google Drive.", false);
    }
  });

  populatePlantSelectors();
  updatePlantSummary();
  updateDestPreview();
  checkIosInstallHint();
  loadStoredGoogleUser();
  initGoogleWebAuth();
})();
