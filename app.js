"use strict";
(() => {
    /* =========================================================================
       2. UTILITÁRIOS, SEGURANÇA (XSS), STORAGE & INDEXEDDB
       ========================================================================= */
    const DB_NAME = "QGKTaticoDB";
    const DB_VERSION = 2;
    const STORAGE_KEY = "qgk_tatico_estado_v1";
    const STORES = ["questoes", "flashcards", "pdfs", "videos", "anotacoes", "recuperacao", "sprints", "redacoes", "alertas_redacao", "repertorios"];

    function esc(str) {
      return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    }

    function $(id) { return document.getElementById(id); }

    function dataLocalStr(date = new Date()) {
      const y = date.getFullYear();
      const m = String(date.getMonth() + 1).padStart(2, "0");
      const d = String(date.getDate()).padStart(2, "0");
      return `${y}-${m}-${d}`;
    }

    function somarDiasStr(isoStr, dias) {
      const [y, m, d] = isoStr.split("-").map(Number);
      const dt = new Date(y, m - 1, d + dias);
      return dataLocalStr(dt);
    }

    function formatarDataBr(isoStr) {
      if (!isoStr) return "--";
      const [y, m, d] = isoStr.slice(0, 10).split("-");
      return `${d}/${m}/${y}`;
    }

    function formatarDataHoraBr(ts) {
      try {
        return new Date(ts).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
      } catch (_) { return ""; }
    }

    function formatarTempo(seg) {
      const total = Math.max(0, Math.floor(seg || 0));
      const h = String(Math.floor(total / 3600)).padStart(2, "0");
      const m = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
      const s = String(total % 60).padStart(2, "0");
      return `${h}:${m}:${s}`;
    }

    function formatarBytes(bytes) {
      if (!bytes || bytes < 1024) return `${bytes || 0} B`;
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
      return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    }

    function baixarArquivo(nome, conteudo, mime) {
      const blob = conteudo instanceof Blob ? conteudo : new Blob([conteudo], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = nome;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2500);
    }

    // Wrapper seguro para localStorage (resiliente a sandbox iframe sem allow-same-origin)
    const memKV = new Map();
    const safeStorage = {
      get(key) {
        try { return window.localStorage.getItem(key); }
        catch (_) { return memKV.has(key) ? memKV.get(key) : null; }
      },
      set(key, val) {
        try { window.localStorage.setItem(key, val); }
        catch (_) { memKV.set(key, val); }
      },
      remove(key) {
        try { window.localStorage.removeItem(key); }
        catch (_) { memKV.delete(key); }
      }
    };

    // IndexedDB com fallback automático em memória quando bloqueado por sandbox/privacidade
    let db = null;
    let usingMemoryDB = false;
    let dbReadyPromise = null;
    let archiveLoading = false;
    let archiveLoaded = false;
    let archiveFailed = false;
    let archiveLoadPromise = null;
    let coreCatalog = [];
    const QGK_APP_VER = "4.7.2";
    const QGK_BUILD_VER = "4.6.0";
    let dbUpgradedFromV1 = false;
    const memDB = {
      questoes: new Map(),
      flashcards: new Map(),
      pdfs: new Map(),
      videos: new Map(),
      anotacoes: new Map(),
      recuperacao: new Map(),
      sprints: new Map(),
      redacoes: new Map(),
      alertas_redacao: new Map(),
      repertorios: new Map()
    };

    function keyPathOf(store) { return store === "anotacoes" ? "questaoId" : "id"; }

    function abrirDB() {
      return new Promise((resolve) => {
        let settled = false;
        const done = (val, mem) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          db = val;
          usingMemoryDB = mem;
          if (val) {
            try { val.onversionchange = () => { try { val.close(); } catch (_) {} }; } catch (_) {}
          }
          resolve(val);
        };
        const timer = setTimeout(() => {
          console.warn("[QGK] Timeout ao abrir IndexedDB (4s); ativando modo memória.");
          done(null, true);
        }, 4000);
        try {
          if (!("indexedDB" in window) || !window.indexedDB) {
            return done(null, true);
          }
          const req = window.indexedDB.open(DB_NAME, DB_VERSION);
          req.onupgradeneeded = (e) => {
            const database = e.target.result;
            if (!database.objectStoreNames.contains("questoes")) {
              const qStore = database.createObjectStore("questoes", { keyPath: "id" });
              qStore.createIndex("banca", "banca", { unique: false });
              qStore.createIndex("materia", "materia", { unique: false });
              qStore.createIndex("assunto", "assunto", { unique: false });
              qStore.createIndex("status", "status", { unique: false });
            }
            if (!database.objectStoreNames.contains("flashcards")) {
              const fStore = database.createObjectStore("flashcards", { keyPath: "id" });
              fStore.createIndex("materia", "materia", { unique: false });
              fStore.createIndex("dueDate", "dueDate", { unique: false });
            }
            if (!database.objectStoreNames.contains("pdfs")) {
              database.createObjectStore("pdfs", { keyPath: "id" });
            }
            if (!database.objectStoreNames.contains("videos")) {
              const vStore = database.createObjectStore("videos", { keyPath: "id" });
              vStore.createIndex("materia", "materia", { unique: false });
            }
            if (!database.objectStoreNames.contains("anotacoes")) {
              database.createObjectStore("anotacoes", { keyPath: "questaoId" });
            }
            if (e.oldVersion > 0 && e.oldVersion < 2) {
              dbUpgradedFromV1 = true;
            }
            if (!database.objectStoreNames.contains("recuperacao")) {
              const rStore = database.createObjectStore("recuperacao", { keyPath: "id" });
              rStore.createIndex("dueDia", "dueDia", { unique: false });
              rStore.createIndex("tipo", "tipo", { unique: false });
              rStore.createIndex("estabilizado", "estabilizado", { unique: false });
            }
            if (!database.objectStoreNames.contains("sprints")) {
              const sStore = database.createObjectStore("sprints", { keyPath: "id" });
              sStore.createIndex("dia", "dia", { unique: false });
            }
            if (!database.objectStoreNames.contains("redacoes")) {
              const dStore = database.createObjectStore("redacoes", { keyPath: "id" });
              dStore.createIndex("temaId", "temaId", { unique: false });
              dStore.createIndex("status", "status", { unique: false });
              dStore.createIndex("atualizadoEm", "atualizadoEm", { unique: false });
            }
            if (!database.objectStoreNames.contains("alertas_redacao")) {
              const aStore = database.createObjectStore("alertas_redacao", { keyPath: "id" });
              aStore.createIndex("ativo", "ativo", { unique: false });
              aStore.createIndex("criterio", "criterio", { unique: false });
            }
            if (!database.objectStoreNames.contains("repertorios")) {
              const pStore = database.createObjectStore("repertorios", { keyPath: "id" });
              pStore.createIndex("eixo", "eixo", { unique: false });
            }
          };
          req.onsuccess = () => {
            try { req.result.onversionchange = () => { try { req.result.close(); } catch (_) {} }; } catch (_) {}
            done(req.result, false);
          };
          req.onerror = () => done(null, true);
          req.onblocked = () => done(null, true);
        } catch (_) {
          done(null, true);
        }
      });
    }

    function ativarModoMemoria(motivo) {
      usingMemoryDB = true;
      db = null;
      const pill = $("storageStatusPill");
      if (pill) {
        pill.className = "pill pill-mem";
        pill.title = motivo || "IndexedDB bloqueado neste ambiente (ex.: prévia isolada). Abra diretamente no navegador para persistência offline.";
      }
      const txt = $("storageStatusText");
      if (txt) txt.textContent = "MODO MEMÓRIA";
    }

    async function dbGetAll(store) {
      if (!usingMemoryDB && !db && dbReadyPromise) await dbReadyPromise;
      if (!memDB[store]) memDB[store] = new Map();
      if (usingMemoryDB || !db || !db.objectStoreNames.contains(store)) return Promise.resolve(Array.from(memDB[store].values()));
      return new Promise((resolve, reject) => {
        const tx = db.transaction(store, "readonly");
        const req = tx.objectStore(store).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
    }

    async function dbPut(store, item) {
      if (!usingMemoryDB && !db && dbReadyPromise) await dbReadyPromise;
      if (!memDB[store]) memDB[store] = new Map();
      if (usingMemoryDB || !db || !db.objectStoreNames.contains(store)) {
        memDB[store].set(item[keyPathOf(store)], item);
        if (store !== "pdfs" && typeof marcarDirtySyncGist === "function") marcarDirtySyncGist();
        return Promise.resolve();
      }
      return new Promise((resolve, reject) => {
        const tx = db.transaction(store, "readwrite");
        tx.objectStore(store).put(item);
        tx.oncomplete = () => { if (store !== "pdfs" && typeof marcarDirtySyncGist === "function") marcarDirtySyncGist(); resolve(); };
        tx.onerror = () => reject(tx.error);
      });
    }

    async function dbDelete(store, key) {
      if (!usingMemoryDB && !db && dbReadyPromise) await dbReadyPromise;
      if (!memDB[store]) memDB[store] = new Map();
      if (usingMemoryDB || !db || !db.objectStoreNames.contains(store)) {
        memDB[store].delete(key);
        if (store !== "pdfs" && typeof marcarDirtySyncGist === "function") marcarDirtySyncGist();
        return Promise.resolve();
      }
      return new Promise((resolve, reject) => {
        const tx = db.transaction(store, "readwrite");
        tx.objectStore(store).delete(key);
        tx.oncomplete = () => { if (store !== "pdfs" && typeof marcarDirtySyncGist === "function") marcarDirtySyncGist(); resolve(); };
        tx.onerror = () => reject(tx.error);
      });
    }

    async function dbBulkPut(store, items) {
      if (!items.length) return;
      if (!usingMemoryDB && !db && dbReadyPromise) await dbReadyPromise;
      if (!items.length) return Promise.resolve();
      if (!memDB[store]) memDB[store] = new Map();
      if (usingMemoryDB || !db || !db.objectStoreNames.contains(store)) {
        const kp = keyPathOf(store);
        for (const it of items) memDB[store].set(it[kp], it);
        if (store !== "pdfs" && typeof marcarDirtySyncGist === "function") marcarDirtySyncGist();
        return Promise.resolve();
      }
      return new Promise((resolve, reject) => {
        const tx = db.transaction(store, "readwrite");
        const os = tx.objectStore(store);
        for (const it of items) os.put(it);
        tx.oncomplete = () => { if (store !== "pdfs" && typeof marcarDirtySyncGist === "function") marcarDirtySyncGist(); resolve(); };
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error("Transação abortada"));
      });
    }

    async function dbClear(store) {
      if (!usingMemoryDB && !db && dbReadyPromise) await dbReadyPromise;
      if (!memDB[store]) memDB[store] = new Map();
      if (usingMemoryDB || !db || !db.objectStoreNames.contains(store)) {
        memDB[store].clear();
        if (store !== "pdfs" && typeof marcarDirtySyncGist === "function") marcarDirtySyncGist();
        return Promise.resolve();
      }
      return new Promise((resolve, reject) => {
        const tx = db.transaction(store, "readwrite");
        tx.objectStore(store).clear();
        tx.oncomplete = () => { if (store !== "pdfs" && typeof marcarDirtySyncGist === "function") marcarDirtySyncGist(); resolve(); };
        tx.onerror = () => reject(tx.error);
      });
    }

    /* =========================================================================
       3. ESTADO GLOBAL & PERSISTÊNCIA
       ========================================================================= */
    function criarDiarioPadrao() {
      return { questoes: 0, acertos: 0, flashcards: 0, simulados: 0, videos: 0, sprints: 0, redacoes: 0, microTreinos: 0, segundos: 0, reivindicadas: [] };
    }

    function criarEstadoPadrao() {
      const hoje = dataLocalStr();
      return {
        xp: 0,
        streak: 1,
        melhorStreak: 1,
        diaAtual: hoje,
        ultimoAcessoReal: hoje,
        segundosEstudo: 0,
        totalRespondidas: 0,
        totalAcertos: 0,
        sequenciaAcertos: 0,
        melhorCombo: 0,
        flashRevisados: 0,
        simuladosConcluidos: 0,
        diario: criarDiarioPadrao(),
        brevesDesbloqueados: [],
        brevesDatas: {},
        materiasStats: {},
        historicoSimulados: [],
        simuladosProgresso: {},
        carreiraAtiva: "pcsp",
        cronogramaCheck: {},
        cronogramaXpGanho: {},
        cronogramaCustom: {},
        somAtivo: true,
        tema: "obsidiana"
      };
    }

    let estado = criarEstadoPadrao();
    let activeTab = "painel";
    let questoesCache = [];
    let questoesFiltradas = [];
    let indiceQuestao = 0;

    // Estado efêmero EXCLUSIVO da questão exibida no momento (nunca gravado no cache/DB)
    let qUI = { selecionada: null, riscadas: new Set(), respondida: false, respostaDada: null, mostrarComentario: false };

    let anotacoesMap = new Map();
    let flashcardsCache = [];
    let filaFlashcards = [];
    let indiceFlash = 0;
    let flashMode = "due";
    let flashFlipped = false;

    let videosCache = [];
    let videoAtivoId = null;

    let pdfsCache = [];
    let currentPdfBlobUrl = null;
    let currentPdfId = null;

    let simModo = "vunesp";
    let simAtivo = null;
    let simCatFiltro = "all";
    let simCatStatusFiltro = "";
    let simCatBuscaFiltro = "";
    let simCatExpandido = false;

    let breveFiltro = "all";
    let breveCatFiltro = "all";
    let breveRarFiltro = "all";
    let breveBusca = "";
    const brevesNotificadosSessao = new Set();

    // v4: Catálogo seed imutável (620 core + 9.380 acervo gzip) + Delta-IDB + índices em memória
    const LEGAL_MATS_SET = new Set(["Direito Constitucional", "Direito Administrativo", "Direito Penal", "Processo Penal", "Legislação Especial", "Trânsito (CTB)"]);
    let seedCatalog = [];
    let seedIdSet = new Set();
    let questoesStatsByMat = new Map();
    let questoesVunespTotal = 0;
    let questoesComentadasTotal = 0;
    let qPreset = "all";
    let qView = "study";
    let qTopicosFiltro = "all";
    const qTopicosCollapsed = new Set();
    let flashView = "study";
    let flashTopicosFiltro = "all";
    const flashTopicosCollapsed = new Set();
    let qCountByTopic = new Map();
    let fcCountByTopic = new Map();
    let deferredInstallPrompt = null;
    let pwaWaitingWorker = null;

    let timerInterval = null;
    let timerRodando = false;
    let chartJsInst = null;
    let canvasBarsHitbox = [];
    let importEmAndamento = false;
    let importAbortFlag = false;

    function carregarEstadoLocal() {
      try {
        const raw = safeStorage.get(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          estado = {
            ...criarEstadoPadrao(),
            ...parsed,
            diario: { ...criarDiarioPadrao(), ...(parsed.diario || {}) },
            brevesDesbloqueados: Array.isArray(parsed.brevesDesbloqueados) ? [...new Set(parsed.brevesDesbloqueados)] : [],
            brevesDatas: parsed.brevesDatas || {},
            materiasStats: parsed.materiasStats || {},
            historicoSimulados: Array.isArray(parsed.historicoSimulados) ? parsed.historicoSimulados : [],
            simuladosProgresso: (parsed.simuladosProgresso && typeof parsed.simuladosProgresso === "object") ? parsed.simuladosProgresso : {},
            cronogramaCheck: parsed.cronogramaCheck || {},
            cronogramaXpGanho: parsed.cronogramaXpGanho || {},
            cronogramaCustom: parsed.cronogramaCustom || {},
            cronogramaPerfil: (parsed.cronogramaPerfil && typeof parsed.cronogramaPerfil === "object" && !Array.isArray(parsed.cronogramaPerfil)) ? parsed.cronogramaPerfil : {},
            cronogramaPlanos: (parsed.cronogramaPlanos && typeof parsed.cronogramaPlanos === "object" && !Array.isArray(parsed.cronogramaPlanos)) ? parsed.cronogramaPlanos : {},
            cronogramaAvaliacao: (parsed.cronogramaAvaliacao && typeof parsed.cronogramaAvaliacao === "object" && !Array.isArray(parsed.cronogramaAvaliacao)) ? parsed.cronogramaAvaliacao : null
          };
        }
      } catch (_) {
        estado = criarEstadoPadrao();
      }
      estado.melhorStreak = Math.max(estado.melhorStreak || 1, estado.streak || 1);
      estado.melhorCombo = Math.max(estado.melhorCombo || 0, estado.sequenciaAcertos || 0);
      estado.brevesDesbloqueados.forEach(id => brevesNotificadosSessao.add(id));

      // Virada automática de dia real (respeita eventual simulação "+1 Dia")
      const hojeReal = dataLocalStr();
      if (estado.ultimoAcessoReal && estado.ultimoAcessoReal !== hojeReal) {
        const ontemReal = somarDiasStr(hojeReal, -1);
        const teveAtividade = teveAtividadeHoje();
        if (estado.ultimoAcessoReal === ontemReal && teveAtividade) {
          estado.streak += 1;
        } else if (estado.ultimoAcessoReal < ontemReal) {
          estado.streak = 1;
        }
        estado.diaAtual = hojeReal;
        estado.ultimoAcessoReal = hojeReal;
        estado.diario = criarDiarioPadrao();
        salvarEstadoLocal();
      }
    }

    function teveAtividadeHoje() {
      const d = estado.diario;
      return ((d.questoes || 0) + (d.flashcards || 0) + (d.simulados || 0) + (d.videos || 0) + (d.sprints || 0) + (d.redacoes || 0) + (d.microTreinos || 0)) > 0 || (d.segundos || 0) >= 60;
    }

    function salvarEstadoLocal(fromTimer) {
      safeStorage.set(STORAGE_KEY, JSON.stringify(estado));
      if (typeof marcarDirtySyncGist === "function") {
        marcarDirtySyncGist(fromTimer ? 15000 : 6000, Boolean(fromTimer));
      }
    }

    function aplicarTema() {
      if (estado.tema === "grafite") {
        document.documentElement.setAttribute("data-theme", "grafite");
        $("btnThemeToggle").textContent = "Grafite";
      } else {
        document.documentElement.removeAttribute("data-theme");
        $("btnThemeToggle").textContent = "Obsidiana";
      }
    }

    function atualizarBotaoSom() {
      $("btnSoundToggle").textContent = estado.somAtivo ? "Som ON" : "Som OFF";
      $("btnSoundToggle").classList.toggle("btn-danger-outline", !estado.somAtivo);
    }

    /* =========================================================================
       4. MODAL & TOASTS & WEB AUDIO API
       ========================================================================= */
    let modalKeyHandler = null;
    let modalOnClose = null;

    function isModalOpen() { return $("qgkModal").classList.contains("open"); }

    function closeModal() {
      $("qgkModal").classList.remove("open");
      if (modalKeyHandler) {
        document.removeEventListener("keydown", modalKeyHandler);
        modalKeyHandler = null;
      }
      if (modalOnClose) {
        const cb = modalOnClose;
        modalOnClose = null;
        cb();
      }
    }

    function showModal({ title, bodyHtml, buttons = [], onClose = null }) {
      $("modalTitle").textContent = title;
      $("modalBody").innerHTML = bodyHtml;
      const foot = $("modalFoot");
      foot.innerHTML = "";
      modalOnClose = onClose;
      buttons.forEach(cfg => {
        const btn = document.createElement("button");
        btn.className = `btn ${cfg.cls || ""}`;
        btn.textContent = cfg.label;
        btn.addEventListener("click", () => {
          if (cfg.onClick) {
            const res = cfg.onClick();
            if (res === false) return;
          }
          closeModal();
        });
        foot.appendChild(btn);
      });
      $("qgkModal").classList.add("open");
      if (modalKeyHandler) document.removeEventListener("keydown", modalKeyHandler);
      modalKeyHandler = (e) => { if (e.key === "Escape") closeModal(); };
      document.addEventListener("keydown", modalKeyHandler);
    }

    function showConfirm({ title, message, confirmLabel = "Confirmar", danger = true }) {
      return new Promise(resolve => {
        let settled = false;
        const done = (val) => { if (!settled) { settled = true; resolve(val); } };
        showModal({
          title,
          bodyHtml: `<p>${esc(message)}</p>`,
          buttons: [
            { label: "Cancelar", onClick: () => done(false) },
            { label: confirmLabel, cls: danger ? "btn-red" : "btn-green", onClick: () => done(true) }
          ],
          onClose: () => done(false)
        });
      });
    }

    function showToast({ type = "info", kicker = "AVISO", title = "", desc = "", iconSvg = "", duration = 3200 }) {
      const wrap = $("toastContainer");
      while (wrap.children.length >= 3) {
        const normal = wrap.querySelector(".toast:not(.breve)");
        (normal || wrap.firstElementChild).remove();
      }
      const el = document.createElement("div");
      el.className = `toast ${type}`;
      el.style.cursor = "pointer";
      el.title = "Clique para dispensar";
      el.innerHTML = `
        ${iconSvg ? `<div style="width:28px;height:28px;color:var(--gold);flex-shrink:0;margin-top:2px;">${iconSvg}</div>` : ""}
        <div style="min-width:0;">
          <div class="toast-kicker">${esc(kicker)}</div>
          <div class="toast-title">${esc(title)}</div>
          ${desc ? `<div class="toast-desc">${esc(desc)}</div>` : ""}
        </div>
      `;
      const dismiss = () => {
        if (!el.isConnected) return;
        el.style.transition = "opacity 0.2s, transform 0.2s";
        el.style.opacity = "0";
        el.style.transform = "translateX(20px)";
        setTimeout(() => el.remove(), 220);
      };
      el.addEventListener("click", dismiss);
      wrap.appendChild(el);
      setTimeout(dismiss, duration);
    }

    let audioCtx = null;
    function getAudioCtx() {
      if (!estado.somAtivo) return null;
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        if (!audioCtx) audioCtx = new AC();
        if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
        return audioCtx;
      } catch (_) { return null; }
    }

    function tocarSomBreve() {
      const ctx = getAudioCtx();
      if (!ctx) return;
      try {
        const now = ctx.currentTime;
        const notas = [
          { f: 523.25, t: 0, d: 0.16, type: "triangle", g: 0.08 },
          { f: 659.25, t: 0.09, d: 0.18, type: "triangle", g: 0.08 },
          { f: 783.99, t: 0.18, d: 0.22, type: "triangle", g: 0.09 },
          { f: 1046.5, t: 0.27, d: 0.34, type: "sine", g: 0.07 }
        ];
        notas.forEach(n => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = n.type;
          osc.frequency.setValueAtTime(n.f, now + n.t);
          gain.gain.setValueAtTime(0.0001, now + n.t);
          gain.gain.linearRampToValueAtTime(n.g, now + n.t + 0.015);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + n.t + n.d);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + n.t);
          osc.stop(now + n.t + n.d + 0.02);
        });
      } catch (_) {}
    }

    function tocarSomResposta(acertou) {
      const ctx = getAudioCtx();
      if (!ctx) return;
      try {
        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = acertou ? "sine" : "sawtooth";
        osc.frequency.setValueAtTime(acertou ? 660 : 210, now);
        osc.frequency.exponentialRampToValueAtTime(acertou ? 880 : 140, now + 0.12);
        gain.gain.setValueAtTime(acertou ? 0.05 : 0.035, now);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.15);
      } catch (_) {}
    }

    /* =========================================================================
       5. PATENTE, XP, MISSÕES DIÁRIAS & BREVÊS
       ========================================================================= */
    function obterPatente(xp) {
      let atual = PATENTES[0];
      let prox = PATENTES[1] ? PATENTES[1].min : atual.min + 500;
      for (let i = 0; i < PATENTES.length; i++) {
        if (xp >= PATENTES[i].min) {
          atual = PATENTES[i];
          prox = PATENTES[i + 1] ? PATENTES[i + 1].min : atual.min + 1000;
        }
      }
      return { nome: atual.nome, min: atual.min, prox };
    }

    function contextoBreves() {
      const hist = estado.historicoSimulados || [];
      let melhorSimPct = 0;
      for (let i = 0; i < hist.length; i++) {
        if ((hist[i].pct || 0) > melhorSimPct) melhorSimPct = hist[i].pct || 0;
      }
      let flashDominados = 0;
      for (let i = 0; i < flashcardsCache.length; i++) {
        if ((flashcardsCache[i].interval || 0) >= 14) flashDominados++;
      }
      const cronoFeitas = Object.values(estado.cronogramaCheck || {}).filter(Boolean).length;
      const materiasVisitadas = Object.values(estado.materiasStats || {}).filter(st => st && st.total > 0).length;
      return {
        anotacoesCount: anotacoesMap.size,
        videosConcluidos: videosCache.filter(v => v.concluida).length,
        pdfsCount: pdfsCache.length,
        melhorSimPct,
        flashDominados,
        cronoFeitas,
        materiasVisitadas
      };
    }

    function verificarBreves(silencioso = false) {
      const todosNovos = [];
      let bonusXpTotal = 0;
      for (let pass = 0; pass < 4; pass++) {
        const ctx = contextoBreves();
        const rodada = [];
        for (let i = 0; i < BREVES.length; i++) {
          const b = BREVES[i];
          if (!estado.brevesDesbloqueados.includes(b.id) && b.check(estado, ctx)) {
            estado.brevesDesbloqueados.push(b.id);
            estado.brevesDatas[b.id] = new Date().toISOString();
            if (!silencioso && b.xp) {
              estado.xp += b.xp;
              bonusXpTotal += b.xp;
            }
            if (!brevesNotificadosSessao.has(b.id)) {
              brevesNotificadosSessao.add(b.id);
              rodada.push(b);
            }
          }
        }
        if (!rodada.length) break;
        todosNovos.push(...rodada);
      }
      if (todosNovos.length) {
        salvarEstadoLocal();
        if (!silencioso) {
          tocarSomBreve();
          const visiveis = todosNovos.slice(0, 3);
          visiveis.forEach((b, i) => {
            setTimeout(() => {
              showToast({
                type: "breve",
                kicker: `BREVÊ ${(b.rar || "comum").toUpperCase()}${b.xp ? " · +" + b.xp + " XP" : ""}`,
                title: b.nome,
                desc: b.desc,
                iconSvg: BREVE_SVGS[b.icon] || "",
                duration: 4600
              });
            }, i * 320);
          });
          if (todosNovos.length > 3) {
            setTimeout(() => {
              showToast({
                type: "ok",
                kicker: "MÚLTIPLAS HONRARIAS",
                title: `+${todosNovos.length - 3} outros brevês desbloqueados!`,
                desc: bonusXpTotal ? `Total de +${bonusXpTotal} XP de bônus creditado.` : "Confira a galeria de conquistas.",
                duration: 4800
              });
            }, 3 * 320);
          }
        }
      }
      renderizarBreves();
    }

    function ganharXP(qtd) {
      if (!qtd) return;
      estado.xp = Math.max(0, estado.xp + qtd);
      salvarEstadoLocal();
      verificarBreves(false);
      atualizarHUD();
    }

    function obterMissoesDiarias() {
      const d = estado.diario;
      return [
        { id: "m_q5", nome: "Resolver 5 questões hoje", atual: d.questoes, meta: 5, xp: 35 },
        { id: "m_ac3", nome: "Acertar 3 questões hoje", atual: d.acertos, meta: 3, xp: 30 },
        { id: "m_fc3", nome: "Revisar 3 flashcards SM-2 hoje", atual: d.flashcards, meta: 3, xp: 30 },
        { id: "m_sv1", nome: "Concluir 1 simulado ou 1 videoaula", atual: d.simulados + d.videos, meta: 1, xp: 45 }
      ];
    }

    function renderizarMissoes() {
      $("diaAtualLabel").textContent = formatarDataBr(estado.diaAtual);
      const lista = obterMissoesDiarias();
      $("missoesLista").innerHTML = lista.map(m => {
        const clamped = Math.min(m.meta, m.atual);
        const pct = Math.round((clamped / m.meta) * 100);
        const completa = m.atual >= m.meta;
        const resgatada = estado.diario.reivindicadas.includes(m.id);
        let rightHtml = `<span class="muted">${clamped}/${m.meta}</span>`;
        if (resgatada) rightHtml = `<span class="tag tag-green" style="font-size:10px;padding:1px 6px;">RESGATADA</span>`;
        else if (completa) rightHtml = `<button class="btn btn-xs btn-gold" data-claim="${m.id}">Resgatar +${m.xp} XP</button>`;
        return `
          <div class="missao-item ${completa ? "done" : ""}">
            <div class="missao-head">
              <span class="missao-title">${esc(m.nome)}</span>
              <div class="missao-meta">${rightHtml}</div>
            </div>
            <div class="progress-track" style="height:6px;">
              <div class="progress-fill ${completa ? "green" : ""}" style="width:${pct}%;"></div>
            </div>
          </div>
        `;
      }).join("");
    }

    function resgatarMissao(id) {
      const m = obterMissoesDiarias().find(x => x.id === id);
      if (!m || m.atual < m.meta || estado.diario.reivindicadas.includes(id)) return;
      estado.diario.reivindicadas.push(id);
      salvarEstadoLocal();
      tocarSomResposta(true);
      showToast({ type: "ok", kicker: "MISSÃO CUMPRIDA", title: `+${m.xp} XP creditados`, desc: m.nome });
      ganharXP(m.xp);
    }

    async function resetarDiaAtual() {
      const ok = await showConfirm({
        title: "Resetar missões de hoje",
        message: "Isso zerará apenas os contadores das missões do ciclo diário atual (seu XP total e estatísticas gerais permanecem intactos).",
        confirmLabel: "Resetar Hoje",
        danger: false
      });
      if (!ok) return;
      estado.diario = criarDiarioPadrao();
      salvarEstadoLocal();
      atualizarHUD();
      showToast({ type: "info", kicker: "CICLO DIÁRIO", title: "Missões de hoje reiniciadas." });
    }

    function avancarDiaTeste() {
      const ativo = teveAtividadeHoje();
      const anterior = estado.streak;
      estado.diaAtual = somarDiasStr(estado.diaAtual, 1);
      estado.ultimoAcessoReal = dataLocalStr();
      estado.streak = ativo ? estado.streak + 1 : 1;
      estado.melhorStreak = Math.max(estado.melhorStreak || 1, estado.streak);
      estado.diario = criarDiarioPadrao();
      salvarEstadoLocal();
      verificarBreves(false);
      atualizarHUD();
      showToast({
        type: ativo ? "ok" : "warn",
        kicker: "VIRADA DE DIA",
        title: `Novo ciclo: ${formatarDataBr(estado.diaAtual)}`,
        desc: ativo ? `Ofensiva avançou de ${anterior}d para ${estado.streak}d!` : "Nenhuma atividade registrada no dia anterior — ofensiva reiniciada em 1d."
      });
    }

    const RARIDADE_LABEL = { comum: "Comum", raro: "Raro", epico: "Épico", lendario: "Lendário", mitico: "Mítico" };

    function renderizarBreves() {
      const grid = $("brevesGrid");
      if (!grid) return;
      const ctx = contextoBreves();
      const total = BREVES.length;
      const unlSet = new Set(estado.brevesDesbloqueados);
      const desbl = unlSet.size;
      const pct = total ? Math.round((desbl / total) * 100) : 0;
      $("brevesResumoLabel").textContent = `${desbl} / ${total} (${pct}%)`;
      $("brevesResumoBar").style.width = `${pct}%`;

      const catWrap = $("breveCatFilters");
      if (catWrap) {
        const ordem = ["Combate", "Precisão", "Disciplinas", "Simulados", "Flashcards", "Constância", "Arsenal", "Carreira", "Elite"];
        const counts = { all: total };
        BREVES.forEach(b => { counts[b.cat] = (counts[b.cat] || 0) + 1; });
        const pills = [{ key: "all", label: `Todas (${total})` }];
        ordem.forEach(c => { if (counts[c]) pills.push({ key: c, label: `${c} (${counts[c]})` }); });
        catWrap.innerHTML = pills.map(p =>
          `<button type="button" class="sim-cat-pill ${breveCatFiltro === p.key ? "active" : ""}" data-bcat="${esc(p.key)}" role="tab" aria-selected="${breveCatFiltro === p.key}">${esc(p.label)}</button>`
        ).join("");
      }

      const qBusca = (breveBusca || "").trim().toLowerCase();
      const filtrados = BREVES.filter(b => {
        const u = unlSet.has(b.id);
        if (breveFiltro === "unlocked" && !u) return false;
        if (breveFiltro === "locked" && u) return false;
        if (breveCatFiltro !== "all" && b.cat !== breveCatFiltro) return false;
        if (breveRarFiltro !== "all" && (b.rar || "comum") !== breveRarFiltro) return false;
        if (qBusca) {
          const hay = `${b.nome} ${b.desc} ${b.cat || ""} ${RARIDADE_LABEL[b.rar] || ""}`.toLowerCase();
          if (!hay.includes(qBusca)) return false;
        }
        return true;
      });

      if (!filtrados.length) {
        grid.innerHTML = `<div class="card empty-state" style="grid-column:1/-1;"><strong>Nenhum brevê neste filtro</strong><span>Ajuste a categoria, raridade ou busca acima.</span></div>`;
        return;
      }

      grid.innerHTML = filtrados.map(b => {
        const unlocked = unlSet.has(b.id);
        const rar = b.rar || "comum";
        const [cur, max, suf = ""] = b.prog(estado, ctx);
        const pPct = Math.min(100, Math.round((cur / (max || 1)) * 100));
        const dt = estado.brevesDatas[b.id] ? formatarDataHoraBr(estado.brevesDatas[b.id]) : "";
        return `
          <div class="breve-card rar-${esc(rar)} ${unlocked ? "unlocked" : "locked"}">
            <div class="breve-badge" aria-hidden="true">${BREVE_SVGS[b.icon] || ""}</div>
            <div style="flex:1; min-width:0;">
              <div style="font-weight:800; font-size:13.5px; color:var(--text-primary);">${esc(b.nome)}</div>
              <div class="breve-meta-row">
                <span class="rar-pill">${esc(RARIDADE_LABEL[rar] || rar)}</span>
                <span class="breve-cat-tag">${esc(b.cat || "")}</span>
                ${b.xp ? `<span class="breve-xp-tag">+${b.xp} XP</span>` : ""}
              </div>
              <div style="font-size:11.5px; color:var(--text-secondary); margin-top:4px; line-height:1.38;">${esc(b.desc)}</div>
              <div style="margin-top:8px;">
                ${unlocked
                  ? `<span class="tag tag-gold" style="font-size:10px;">DESBLOQUEADO${dt ? " · " + esc(dt) : ""}</span>`
                  : `<div style="display:flex;justify-content:space-between;font-size:10.5px;margin-bottom:3px;" class="mono muted"><span>Progresso</span><span>${cur}${suf} / ${max}${suf}</span></div>
                     <div class="progress-track" style="height:5px;"><div class="progress-fill gold" style="width:${pPct}%;"></div></div>`
                }
              </div>
            </div>
          </div>
        `;
      }).join("");
    }

    /* =========================================================================
       6. HUD, GRÁFICO (CHART.JS + FALLBACK CANVAS PURO) & PAINEL
       ========================================================================= */
    const MATERIA_COD = {
      "Língua Portuguesa": "PT", "Matemática": "MAT", "História": "HIS", "Geografia": "GEO",
      "Atualidades": "ATU", "Informática": "INF", "Direito Constitucional": "DC",
      "Direito Administrativo": "DA", "Direito Penal": "DP", "Processo Penal": "PP",
      "Legislação Especial": "LE", "Raciocínio Lógico": "RLM", "Trânsito (CTB)": "CTB"
    };
    function codigoMateria(mat) {
      return MATERIA_COD[mat] || String(mat || "GER").replace(/[^A-Za-zÀ-ÿ0-9]/g, "").slice(0, 3).toUpperCase();
    }

    function chaveTopico(mat, top) {
      return `${mat || "Geral"}||${top || "Geral"}`;
    }

    function obterTopicoFlash(f) {
      return (f && String(f.topico || f.assunto || "").trim()) || "Geral";
    }

    function recomputarIndiceTopicosFlash() {
      const map = new Map();
      for (let i = 0; i < flashcardsCache.length; i++) {
        const f = flashcardsCache[i];
        const k = chaveTopico(f.materia, obterTopicoFlash(f));
        map.set(k, (map.get(k) || 0) + 1);
      }
      fcCountByTopic = map;
    }

    function contarFlashPendentes(materia = "", topico = "") {
      const agora = Date.now();
      let n = 0;
      for (let i = 0; i < flashcardsCache.length; i++) {
        const f = flashcardsCache[i];
        if (materia && f.materia !== materia) continue;
        if (topico && obterTopicoFlash(f) !== topico) continue;
        if ((f.dueDate || 0) <= agora) n++;
      }
      return n;
    }

    function atualizarHUD() {
      const pat = obterPatente(estado.xp);
      $("patenteLabel").textContent = pat.nome;
      $("xpLabel").textContent = `${estado.xp} / ${pat.prox} XP`;
      const faixa = Math.max(1, pat.prox - pat.min);
      const pctXp = Math.min(100, Math.round(((estado.xp - pat.min) / faixa) * 100));
      $("xpFill").style.width = `${pctXp}%`;

      $("streakCount").textContent = estado.streak;
      $("timerDisplay").textContent = formatarTempo(estado.segundosEstudo);

      $("badgeTotalQ").textContent = questoesCache.length.toLocaleString("pt-BR");
      const dueAll = contarFlashPendentes();
      const bFlash = $("badgeFlashDue");
      bFlash.textContent = dueAll;
      bFlash.classList.toggle("hot", dueAll > 0);
      $("badgeBreves").textContent = `${estado.brevesDesbloqueados.length}/${BREVES.length}`;
      const bVid = $("badgeTotalVid");
      if (bVid) bVid.textContent = videosCache.length;

      const taxa = estado.totalRespondidas > 0 ? Math.round((estado.totalAcertos / estado.totalRespondidas) * 100) : 0;
      $("kpiAcerto").textContent = `${taxa}%`;
      $("kpiAcerto").style.color = estado.totalRespondidas === 0 ? "var(--text-primary)" : taxa >= 70 ? "var(--green)" : taxa >= 50 ? "var(--gold)" : "var(--red-bright)";
      $("kpiSubAcerto").textContent = `${estado.totalAcertos} acerto${estado.totalAcertos === 1 ? "" : "s"} em ${estado.totalRespondidas} quest${estado.totalRespondidas === 1 ? "ão" : "ões"}`;

      $("kpiBancoQ").textContent = questoesCache.length.toLocaleString("pt-BR");
      $("kpiSubBanco").textContent = archiveLoading
        ? `${questoesComentadasTotal} comentadas · carregando +16.380 do acervo...`
        : archiveFailed
          ? `${questoesComentadasTotal} comentadas · ${questoesVunespTotal} VUNESP (acervo extra indisponível)`
          : `${questoesComentadasTotal} comentadas · ${questoesVunespTotal} VUNESP`;

      $("kpiHoras").textContent = `${(estado.segundosEstudo / 3600).toFixed(1)}h`;
      $("kpiSubHoras").textContent = `${Math.floor((estado.diario.segundos || 0) / 60)} min registrados hoje`;

      $("kpiBreves").textContent = `${estado.brevesDesbloqueados.length} / ${BREVES.length}`;
      $("kpiSubBreves").textContent = `${estado.simuladosConcluidos} simulado${estado.simuladosConcluidos === 1 ? "" : "s"} concluído${estado.simuladosConcluidos === 1 ? "" : "s"}`;

      renderizarMissoes();
      renderizarProntidao();
      renderizarRanking();
      renderizarHistoricoSimulados();
      renderizarCatalogoSimulados();
      atualizarPillsFlashcards();
      atualizarContagemSimulado();
      atualizarStatsImportador();

      if (activeTab === "painel") {
        renderizarGraficoMaterias();
      }
      if (typeof atualizarUIV43 === "function") atualizarUIV43();
    }

    function obterDadosGrafico() {
      const entries = Object.entries(estado.materiasStats)
        .filter(([, st]) => st && st.total > 0)
        .map(([mat, st]) => ({
          materia: mat,
          sigla: MATERIA_SIGLA[mat] || (mat.length > 11 ? mat.slice(0, 10) + "…" : mat),
          certas: st.certas,
          total: st.total,
          pct: Math.round((st.certas / st.total) * 100)
        }))
        .sort((a, b) => b.pct - a.pct);
      return entries;
    }

    function renderizarGraficoMaterias() {
      const canvas = $("chartMaterias");
      const wrap = $("chartWrap");
      if (!canvas || !wrap) return;
      const items = obterDadosGrafico();

      const bw = $("chartBestWorst");
      if (items.length) {
        const melhor = items[0];
        const pior = items[items.length - 1];
        bw.innerHTML = items.length === 1
          ? `Única avaliada: <strong>${esc(melhor.sigla)} (${melhor.pct}%)</strong>`
          : `Forte: <strong style="color:var(--green);">${esc(melhor.sigla)} (${melhor.pct}%)</strong> · Atenção: <strong style="color:#FCA5A5;">${esc(pior.sigla)} (${pior.pct}%)</strong>`;
      } else {
        bw.textContent = "Responda questões para gerar sua curva.";
      }

      // Usa Chart.js se carregado online e houver dados; caso contrário usa Canvas nativo offline
      if (typeof window.Chart !== "undefined" && items.length > 0) {
        try {
          if (chartJsInst) { chartJsInst.destroy(); chartJsInst = null; }
          $("chartEngineTag").textContent = "CHART.JS";
          $("chartTooltip").style.display = "none";
          canvasBarsHitbox = [];
          const targetLinePlugin = {
            id: "qgkTarget70",
            afterDatasetsDraw(chart) {
              const { ctx, chartArea, scales } = chart;
              const y = scales.y.getPixelForValue(70);
              ctx.save();
              ctx.setLineDash([5, 5]);
              ctx.strokeStyle = "rgba(245, 158, 11, 0.65)";
              ctx.lineWidth = 1.2;
              ctx.beginPath();
              ctx.moveTo(chartArea.left, y);
              ctx.lineTo(chartArea.right, y);
              ctx.stroke();
              ctx.restore();
            }
          };
          chartJsInst = new window.Chart(canvas, {
            type: "bar",
            data: {
              labels: items.map(i => i.sigla),
              datasets: [{
                label: "% de Acertos",
                data: items.map(i => i.pct),
                backgroundColor: items.map(i => i.pct >= 70 ? "rgba(16, 185, 129, 0.78)" : i.pct >= 50 ? "rgba(245, 158, 11, 0.78)" : "rgba(220, 38, 38, 0.8)"),
                borderColor: items.map(i => i.pct >= 70 ? "#10B981" : i.pct >= 50 ? "#F59E0B" : "#E11D48"),
                borderWidth: 1,
                borderRadius: 6,
                maxBarThickness: 54
              }]
            },
            options: {
              responsive: true,
              maintainAspectRatio: false,
              animation: { duration: 250 },
              scales: {
                y: { min: 0, max: 100, ticks: { color: "#A9B4C7", callback: v => v + "%" }, grid: { color: "#1E2533" } },
                x: { ticks: { color: "#DCE3EF", font: { size: 11 } }, grid: { display: false } }
              },
              plugins: {
                legend: { display: false },
                tooltip: {
                  backgroundColor: "#050608",
                  borderColor: "#DC2626",
                  borderWidth: 1,
                  callbacks: {
                    title: (ctx) => items[ctx[0].dataIndex].materia,
                    label: (ctx) => {
                      const it = items[ctx.dataIndex];
                      return ` ${it.pct}% (${it.certas} de ${it.total} questões)`;
                    }
                  }
                }
              }
            },
            plugins: [targetLinePlugin]
          });
          return;
        } catch (_) {
          if (chartJsInst) { chartJsInst.destroy(); chartJsInst = null; }
        }
      }

      renderizarGraficoCanvas(canvas, wrap, items);
    }

    function renderizarGraficoCanvas(canvas, wrap, items) {
      if (chartJsInst) { chartJsInst.destroy(); chartJsInst = null; }
      $("chartEngineTag").textContent = "CANVAS OFFLINE";

      const rect = wrap.getBoundingClientRect();
      const w = Math.max(280, Math.floor(rect.width || 560));
      const h = Math.max(220, Math.floor(rect.height || 260));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      canvas.width = w * dpr;
      canvas.height = h * dpr;
      const ctx = canvas.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const padL = 42, padR = 16, padT = 26, padB = 46;
      const plotW = w - padL - padR;
      const plotH = h - padT - padB;
      canvasBarsHitbox = [];

      // Grid horizontal
      ctx.font = "10.5px ui-monospace, Menlo, Consolas, monospace";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      for (const val of [0, 25, 50, 75, 100]) {
        const y = padT + plotH - (val / 100) * plotH;
        ctx.strokeStyle = val === 0 ? "#334056" : "#1C2330";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(w - padR, y);
        ctx.stroke();
        ctx.fillStyle = "#707E95";
        ctx.fillText(`${val}%`, padL - 7, y);
      }

      // Linha meta 70%
      const y70 = padT + plotH - 0.7 * plotH;
      ctx.save();
      ctx.setLineDash([5, 5]);
      ctx.strokeStyle = "rgba(245, 158, 11, 0.58)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(padL, y70);
      ctx.lineTo(w - padR, y70);
      ctx.stroke();
      ctx.fillStyle = "rgba(252, 211, 77, 0.85)";
      ctx.textAlign = "right";
      ctx.fillText("META 70%", w - padR - 2, y70 - 8);
      ctx.restore();

      if (!items.length) {
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = "#A9B4C7";
        ctx.font = "600 13px system-ui, -apple-system, sans-serif";
        ctx.fillText("Nenhuma questão respondida ainda.", padL + plotW / 2, padT + plotH / 2 - 8);
        ctx.fillStyle = "#707E95";
        ctx.font = "11.5px system-ui, -apple-system, sans-serif";
        if (plotW < 360) {
          ctx.fillText("Resolva questões ou finalize um simulado", padL + plotW / 2, padT + plotH / 2 + 12);
          ctx.fillText("para ver seu gráfico por disciplina.", padL + plotW / 2, padT + plotH / 2 + 27);
        } else {
          ctx.fillText("Resolva questões ou finalize um simulado para ver seu gráfico por disciplina.", padL + plotW / 2, padT + plotH / 2 + 13);
        }
        return;
      }

      const slotW = plotW / items.length;
      const barW = Math.min(54, Math.max(18, slotW * 0.56));

      items.forEach((it, idx) => {
        const cx = padL + slotW * idx + slotW / 2;
        const x = cx - barW / 2;
        const barH = Math.max(3, (it.pct / 100) * plotH);
        const y = padT + plotH - barH;

        const color = it.pct >= 70 ? "#10B981" : it.pct >= 50 ? "#F59E0B" : "#DC2626";
        const grad = ctx.createLinearGradient(0, y, 0, padT + plotH);
        grad.addColorStop(0, color);
        grad.addColorStop(1, it.pct >= 70 ? "rgba(16,185,129,0.28)" : it.pct >= 50 ? "rgba(245,158,11,0.28)" : "rgba(220,38,38,0.28)");

        const r = Math.min(6, barW / 3, barH);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(x, padT + plotH);
        ctx.lineTo(x, y + r);
        ctx.quadraticCurveTo(x, y, x + r, y);
        ctx.lineTo(x + barW - r, y);
        ctx.quadraticCurveTo(x + barW, y, x + barW, y + r);
        ctx.lineTo(x + barW, padT + plotH);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.stroke();

        // Valor acima da barra
        ctx.textAlign = "center";
        ctx.textBaseline = "bottom";
        ctx.fillStyle = "#F4F6FA";
        ctx.font = "700 11px ui-monospace, Menlo, Consolas, monospace";
        ctx.fillText(`${it.pct}%`, cx, y - 4);

        // Rótulo no eixo X
        ctx.fillStyle = "#DCE3EF";
        ctx.font = "600 10.5px system-ui, -apple-system, sans-serif";
        ctx.textBaseline = "top";
        const lbl = items.length > 6 && it.sigla.length > 8 ? it.sigla.slice(0, 7) + "…" : it.sigla;
        ctx.fillText(lbl, cx, padT + plotH + 8);

        ctx.fillStyle = "#707E95";
        ctx.font = "9.5px ui-monospace, Menlo, Consolas, monospace";
        ctx.fillText(`${it.certas}/${it.total}`, cx, padT + plotH + 24);

        canvasBarsHitbox.push({ x, y, w: barW, h: barH, item: it });
      });
    }

    function renderizarProntidao() {
      const grid = $("readinessGrid");
      const materias = obterListaMaterias();
      grid.innerHTML = materias.map(mat => {
        const stBanco = questoesStatsByMat.get(mat);
        const totalBanco = stBanco ? stBanco.total : 0;
        const st = estado.materiasStats[mat] || { certas: 0, total: 0 };
        const pct = st.total ? Math.round((st.certas / st.total) * 100) : 0;
        const fillCls = st.total === 0 ? "" : pct >= 70 ? "green" : pct >= 50 ? "gold" : "red";
        return `
          <div class="readiness-item" data-jump-mat="${esc(mat)}">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; margin-bottom:5px;">
              <strong style="font-size:12.5px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(mat)}</strong>
              <span class="mono" style="font-size:11.5px; color:${st.total ? (pct >= 70 ? "var(--green)" : pct >= 50 ? "var(--gold)" : "#FCA5A5") : "var(--text-muted)"};">${st.total ? pct + "%" : "—"}</span>
            </div>
            <div class="progress-track" style="height:5px; margin-bottom:5px;"><div class="progress-fill ${fillCls}" style="width:${st.total ? pct : 0}%;"></div></div>
            <div class="muted" style="font-size:10.5px;">${totalBanco.toLocaleString("pt-BR")} no banco · ${st.certas}/${st.total} acertos</div>
          </div>
        `;
      }).join("");
    }

    /* =========================================================================
       7. BANCO DE QUESTÕES (FILTROS, ESTADO ISOLADO & ANOTAÇÕES INDEXEDDB)
       ========================================================================= */
    function obterListaMaterias() {
      const set = new Set(MATERIAS_PADRAO);
      questoesCache.forEach(q => { if (q.materia) set.add(q.materia); });
      return Array.from(set);
    }

    function obterListaBancas() {
      const set = new Set(["VUNESP", "CEBRASPE", "FGV"]);
      questoesCache.forEach(q => { if (q.banca) set.add(q.banca.toUpperCase()); });
      return Array.from(set);
    }

    function classificarConcurso(q) {
      if (q && q.concurso) return q.concurso;
      const org = String(q?.orgao || "");
      const crg = String(q?.cargo || "");
      if (/pm-?sp|pol[ií]cia militar.*s[aã]o paulo/i.test(org)) return "PM-SP";
      if (/guarda|gcm/i.test(`${org} ${crg}`)) return "Guarda Municipal (SP)";
      if (String(q?.id || "").startsWith("qgk-") && !String(q?.id || "").startsWith("qgk-usr-")) return "Inéditas QGK";
      return org || "Importadas / Outras";
    }

    function obterListaConcursos() {
      const ordem = ["PM-SP", "Guarda Municipal (SP)", "Inéditas QGK", "Concursos Públicos", "Escolas Militares", "OAB / Direito", "ENEM", "Vestibulares / ENCCEJA", "ENADE", "OBI (Lógica)", "POSCOMP (TI)"];
      const set = new Set();
      questoesCache.forEach(q => set.add(classificarConcurso(q)));
      const extras = Array.from(set).filter(c => !ordem.includes(c)).sort((a, b) => a.localeCompare(b, "pt-BR"));
      return [...ordem.filter(c => set.has(c)), ...extras];
    }

    function obterListaAnos() {
      const set = new Set();
      questoesCache.forEach(q => { if (q.ano) set.add(String(q.ano)); });
      return Array.from(set).sort((a, b) => Number(b) - Number(a));
    }

    function popularSelectsDinamicos(preservarSelecao = true) {
      const materias = obterListaMaterias();
      const bancas = obterListaBancas();
      const concursos = obterListaConcursos();
      const anos = obterListaAnos();

      const fill = (id, opts, firstLabel, defaultVal = "") => {
        const el = $(id);
        if (!el) return;
        const hadOptions = el.options.length > 0;
        const target = (preservarSelecao && hadOptions) ? el.value : defaultVal;
        el.innerHTML = (firstLabel !== null ? `<option value="">${esc(firstLabel)}</option>` : "") +
          opts.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join("");
        if (target && opts.includes(target)) el.value = target;
        else if (firstLabel !== null) el.value = "";
        else if (opts.length) el.value = opts[0];
      };

      fill("filtroConcurso", concursos, "Todos os Concursos");
      fill("filtroAno", anos, "Todos os Anos");
      fill("filtroBanca", bancas, "Todas as Bancas", "");
      fill("filtroMateria", materias, "Todas as Disciplinas");
      fill("simConcurso", concursos, "Todos os Concursos");
      fill("simBanca", bancas, "Todas as Bancas");
      fill("simMateria", materias, "Misto (Todas as Disciplinas)");
      fill("flashMateriaFiltro", materias, "Todas as Disciplinas");
      fill("nfMateria", materias, null, materias[0]);
      fill("ytMateria", materias, null, materias[0]);
      atualizarSelectsFiltroVideos();
      atualizarLabelsMateriasFlash();
      atualizarSelectAssunto();
      atualizarSelectAssuntoSimulado();
      atualizarSelectTopicoFlash();
      if ($("nfMateria")) atualizarDatalistTopicos("nfTopicosDatalist", $("nfMateria").value);
      if ($("ytMateria")) atualizarDatalistTopicos("ytTopicosDatalist", $("ytMateria").value);
    }

    function atualizarLabelsMateriasFlash() {
      const el = $("flashMateriaFiltro");
      if (!el) return;
      const counts = new Map();
      for (let i = 0; i < flashcardsCache.length; i++) {
        const m = flashcardsCache[i].materia || "Geral";
        counts.set(m, (counts.get(m) || 0) + 1);
      }
      const prev = el.value;
      const materias = obterListaMaterias();
      el.innerHTML = `<option value="">Todas as Disciplinas (${flashcardsCache.length})</option>` +
        materias.map(m => `<option value="${esc(m)}">${esc(m)} (${counts.get(m) || 0})</option>`).join("");
      if (prev && materias.includes(prev)) el.value = prev;
    }

    function obterListaTopicosUnificados(materia = "") {
      const set = new Set();
      for (let i = 0; i < questoesCache.length; i++) {
        const q = questoesCache[i];
        if ((!materia || q.materia === materia) && q.assunto) set.add(q.assunto);
      }
      for (let i = 0; i < flashcardsCache.length; i++) {
        const f = flashcardsCache[i];
        const t = obterTopicoFlash(f);
        if ((!materia || f.materia === materia) && t && t !== "Geral") set.add(t);
      }
      return Array.from(set).sort((a, b) => a.localeCompare(b, "pt-BR"));
    }

    function atualizarDatalistTopicos(datalistId, materia = "") {
      const dl = $(datalistId);
      if (!dl) return;
      const list = obterListaTopicosUnificados(materia);
      dl.innerHTML = list.map(t => `<option value="${esc(t)}"></option>`).join("");
    }

    function atualizarSelectAssunto() {
      const mat = $("filtroMateria").value;
      const el = $("filtroAssunto");
      if (!el) return;
      const prev = el.value;
      const counts = new Map();
      for (let i = 0; i < questoesCache.length; i++) {
        const q = questoesCache[i];
        if ((!mat || q.materia === mat) && q.assunto) {
          counts.set(q.assunto, (counts.get(q.assunto) || 0) + 1);
        }
      }
      const list = Array.from(counts.keys()).sort((a, b) => a.localeCompare(b, "pt-BR"));
      el.innerHTML = `<option value="">Todos os Tópicos (${list.length})</option>` +
        list.map(a => `<option value="${esc(a)}">${esc(a)} (${counts.get(a).toLocaleString("pt-BR")})</option>`).join("");
      if (list.includes(prev)) el.value = prev;
    }

    function atualizarSelectAssuntoSimulado() {
      const el = $("simAssunto");
      if (!el) return;
      const mat = $("simMateria") ? $("simMateria").value : "";
      const prev = el.value;
      const counts = new Map();
      for (let i = 0; i < questoesCache.length; i++) {
        const q = questoesCache[i];
        if ((!mat || q.materia === mat) && q.assunto) {
          counts.set(q.assunto, (counts.get(q.assunto) || 0) + 1);
        }
      }
      const list = Array.from(counts.keys()).sort((a, b) => a.localeCompare(b, "pt-BR"));
      el.innerHTML = `<option value="">Todos os Tópicos (${list.length})</option>` +
        list.map(a => `<option value="${esc(a)}">${esc(a)} (${counts.get(a).toLocaleString("pt-BR")})</option>`).join("");
      if (list.includes(prev)) el.value = prev;
    }

    function atualizarSelectTopicoFlash() {
      const el = $("flashTopicoFiltro");
      if (!el) return;
      const mat = $("flashMateriaFiltro") ? $("flashMateriaFiltro").value : "";
      const prev = el.value;
      const counts = new Map();
      for (let i = 0; i < flashcardsCache.length; i++) {
        const f = flashcardsCache[i];
        if (mat && f.materia !== mat) continue;
        const t = obterTopicoFlash(f);
        counts.set(t, (counts.get(t) || 0) + 1);
      }
      const list = Array.from(counts.keys()).sort((a, b) => a.localeCompare(b, "pt-BR"));
      el.innerHTML = `<option value="">Todos os Tópicos (${list.length})</option>` +
        list.map(t => `<option value="${esc(t)}">${esc(t)} (${counts.get(t)})</option>`).join("");
      if (list.includes(prev)) el.value = prev;
    }

    function resetQuestionUI() {
      qUI = { selecionada: null, riscadas: new Set(), respondida: false, respostaDada: null, mostrarComentario: false };
    }

    function passaFiltrosQuestaoSemAssunto(q) {
      const concurso = $("filtroConcurso") ? $("filtroConcurso").value : "";
      const ano = $("filtroAno") ? $("filtroAno").value : "";
      const banca = $("filtroBanca").value.toUpperCase();
      const materia = $("filtroMateria").value;
      const status = $("filtroStatus").value;
      const tipo = $("filtroTipo").value;
      const busca = $("filtroBusca").value.trim().toLowerCase();

      const qBanca = (q.banca || "").toUpperCase();
      const qStatus = q.status || "nao_resolvida";
      const qTipo = q.tipo || ((q.alternativas && q.alternativas.length === 2) ? "ce" : "me");
      if (concurso && classificarConcurso(q) !== concurso) return false;
      if (ano && String(q.ano || "") !== ano) return false;
      if (banca && qBanca !== banca) return false;
      if (materia && q.materia !== materia) return false;
      if (status && qStatus !== status) return false;
      if (tipo && qTipo !== tipo) return false;
      if (qPreset && qPreset !== "all") {
        const conc = classificarConcurso(q);
        if (qPreset === "comentadas" && !q._comentada) return false;
        if (qPreset === "oficiais_pm" && conc !== "PM-SP" && conc !== "Guarda Municipal (SP)") return false;
        if (qPreset === "edital_pmsp") {
          const okMat = ["Língua Portuguesa", "Matemática", "História", "Geografia", "Atualidades", "Informática", "Direito Constitucional", "Direito Administrativo"].includes(q.materia);
          if (!okMat) return false;
        }
        if (qPreset === "concursos" && conc !== "Concursos Públicos") return false;
        if (qPreset === "oab" && conc !== "OAB / Direito") return false;
        if (qPreset === "enem" && conc !== "ENEM") return false;
        if (qPreset === "militares" && conc !== "Escolas Militares") return false;
        if (qPreset === "ce" && qTipo !== "ce") return false;
      }
      if (busca) {
        if (q._search === undefined) {
          q._search = `${q.id} ${q.enunciado} ${q.assunto} ${q.materia} ${q.banca} ${q.orgao || ""} ${q.cargo || ""} ${q.concurso || ""} ${q.ano || ""} ${q.prova || ""}`.toLowerCase();
        }
        if (!q._search.includes(busca)) return false;
      }
      return true;
    }

    function aplicarFiltrosQuestoes(manterIndice = false) {
      const assunto = $("filtroAssunto").value;
      const base = [];
      const out = [];
      for (let i = 0; i < questoesCache.length; i++) {
        const q = questoesCache[i];
        if (!passaFiltrosQuestaoSemAssunto(q)) continue;
        base.push(q);
        if (!assunto || q.assunto === assunto) out.push(q);
      }
      questoesFiltradas = out;

      if (!manterIndice) indiceQuestao = 0;
      else if (indiceQuestao >= questoesFiltradas.length) indiceQuestao = Math.max(0, questoesFiltradas.length - 1);

      resetQuestionUI();
      renderizarQuestaoAtual();
      renderizarChipsTopicosQuestoes(base);
      if (qView === "topics") renderizarDiretorioTopicosQuestoes(base);
    }

    function definirVistaQuestoes(view) {
      qView = view === "topics" ? "topics" : "study";
      document.querySelectorAll("#qViewToggle [data-qview]").forEach(b => {
        b.classList.toggle("active", b.dataset.qview === qView);
      });
      if ($("qStudyWrap")) $("qStudyWrap").style.display = qView === "study" ? "block" : "none";
      if ($("qTopicosWrap")) $("qTopicosWrap").style.display = qView === "topics" ? "block" : "none";
      if ($("qTopicChips")) $("qTopicChips").hidden = qView === "topics" ? true : false;
      if (qView === "topics") {
        const base = questoesCache.filter(passaFiltrosQuestaoSemAssunto);
        renderizarDiretorioTopicosQuestoes(base);
      } else {
        const base = questoesCache.filter(passaFiltrosQuestaoSemAssunto);
        renderizarChipsTopicosQuestoes(base);
      }
    }

    function contarFlashcardsDoTopico(materia, topico) {
      if (!topico) return 0;
      if (materia) return fcCountByTopic.get(chaveTopico(materia, topico)) || 0;
      let total = 0;
      fcCountByTopic.forEach((cnt, k) => {
        if (k.endsWith("||" + topico)) total += cnt;
      });
      return total;
    }

    function contarQuestoesDoTopico(materia, topico) {
      if (!topico) return 0;
      if (materia) return qCountByTopic.get(chaveTopico(materia, topico)) || 0;
      let total = 0;
      qCountByTopic.forEach((cnt, k) => {
        if (k.endsWith("||" + topico)) total += cnt;
      });
      return total;
    }

    function abrirQuestoesPorTopico(materia, topico, preservarPreset = false) {
      if (!preservarPreset) {
        qPreset = "all";
        document.querySelectorAll("#qPresetsBar [data-qpreset]").forEach(b => b.classList.toggle("active", b.dataset.qpreset === "all"));
        if ($("filtroConcurso")) $("filtroConcurso").value = "";
        if ($("filtroAno")) $("filtroAno").value = "";
        $("filtroBanca").value = "";
        $("filtroStatus").value = "";
        $("filtroTipo").value = "";
        $("filtroBusca").value = "";
      }
      $("filtroMateria").value = materia || "";
      atualizarSelectAssunto();
      $("filtroAssunto").value = topico || "";
      definirVistaQuestoes("study");
      aplicarFiltrosQuestoes(false);
      if (activeTab !== "questoes") irPara("questoes");
    }

    function abrirQuestaoPorId(questaoId) {
      if (!questaoId) return;
      qPreset = "all";
      document.querySelectorAll("#qPresetsBar [data-qpreset]").forEach(b => b.classList.toggle("active", b.dataset.qpreset === "all"));
      if ($("filtroConcurso")) $("filtroConcurso").value = "";
      if ($("filtroAno")) $("filtroAno").value = "";
      $("filtroBanca").value = "";
      $("filtroMateria").value = "";
      atualizarSelectAssunto();
      $("filtroAssunto").value = "";
      $("filtroStatus").value = "";
      $("filtroTipo").value = "";
      $("filtroBusca").value = questaoId;
      definirVistaQuestoes("study");
      aplicarFiltrosQuestoes(false);
      if (activeTab !== "questoes") irPara("questoes");
    }

    function abrirFlashcardsPorTopico(materia, topico, modo = null) {
      if ($("flashMateriaFiltro")) $("flashMateriaFiltro").value = materia || "";
      atualizarSelectTopicoFlash();
      if ($("flashTopicoFiltro")) $("flashTopicoFiltro").value = topico || "";
      if ($("flashBusca")) $("flashBusca").value = "";
      if (modo) {
        flashMode = modo;
        document.querySelectorAll("#flashModeToggle .seg-btn").forEach(b => {
          b.classList.toggle("active", b.dataset.fmode === modo);
        });
      }
      definirVistaFlashcards("study");
      prepararFilaFlashcards(true);
      if (activeTab !== "flashcards") irPara("flashcards");
    }

    function renderizarChipsTopicosQuestoes(baseList = null) {
      const bar = $("qTopicChips");
      if (!bar) return;
      if (qView === "topics") { bar.hidden = true; return; }
      const mat = $("filtroMateria") ? $("filtroMateria").value : "";
      const ass = $("filtroAssunto") ? $("filtroAssunto").value : "";
      const base = baseList || questoesCache.filter(passaFiltrosQuestaoSemAssunto);
      const counts = new Map();
      const matsSet = new Set();
      for (let i = 0; i < base.length; i++) {
        const q = base[i];
        const a = q.assunto || "Geral";
        const m = q.materia || "Geral";
        matsSet.add(m);
        const k = mat ? a : chaveTopico(m, a);
        counts.set(k, (counts.get(k) || 0) + 1);
      }

      if (!mat && !ass) {
        bar.hidden = false;
        const nTop = counts.size;
        bar.innerHTML = `
          <span class="topic-chips-label">Tópicos:</span>
          <span class="muted" style="font-size:12px;">${nTop} ${nTop === 1 ? "tópico" : "tópicos"} em ${matsSet.size} ${matsSet.size === 1 ? "disciplina" : "disciplinas"} · selecione uma disciplina acima ou navegue pelo mapa completo</span>
          <button type="button" class="topic-chip topic-chip-all" data-open-q-topics="1" style="margin-left:auto;">Explorar Mapa de Tópicos →</button>
        `;
        return;
      }

      bar.hidden = false;
      const parts = [];
      if (mat) {
        const sigla = MATERIA_SIGLA[mat] || mat;
        parts.push(`<span class="topic-chips-label">Tópicos · ${esc(sigla)}:</span>`);
        parts.push(`<button type="button" class="topic-chip ${!ass ? "active" : ""}" data-qchip-ass=""><span class="tc-name">Todos</span><span class="tc-cnt">${base.length.toLocaleString("pt-BR")}</span></button>`);
        const entries = Array.from(counts.entries()).sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0], "pt-BR"));
        const maxShow = 10;
        const vis = entries.slice(0, maxShow);
        if (ass && !vis.some(e => e[0] === ass)) {
          const found = entries.find(e => e[0] === ass);
          if (found) vis.push(found);
        }
        vis.forEach(([topic, cnt]) => {
          parts.push(`<button type="button" class="topic-chip ${ass === topic ? "active" : ""}" data-qchip-ass="${esc(topic)}" title="${esc(topic)}"><span class="tc-name">${esc(topic)}</span><span class="tc-cnt">${cnt.toLocaleString("pt-BR")}</span></button>`);
        });
        if (entries.length > maxShow) {
          parts.push(`<button type="button" class="topic-chip topic-chip-all" data-open-q-topics="1">+${entries.length - maxShow} no mapa →</button>`);
        }
      } else {
        parts.push(`<span class="topic-chips-label">Tópico:</span>`);
        parts.push(`<button type="button" class="topic-chip active" data-qchip-ass=""><span class="tc-name">${esc(ass)}</span><span class="tc-cnt">${questoesFiltradas.length.toLocaleString("pt-BR")}</span><span>✕</span></button>`);
      }

      if (ass) {
        const fcCnt = contarFlashcardsDoTopico(mat, ass);
        if (fcCnt > 0) {
          parts.push(`<button type="button" class="topic-chip topic-chip-link" data-jump-fc-mat="${esc(mat)}" data-jump-fc-top="${esc(ass)}">Flashcards (${fcCnt}) →</button>`);
        }
      }
      bar.innerHTML = parts.join("");
    }

    function renderizarDiretorioTopicosQuestoes(baseList = null) {
      const grid = $("qTopicosGrid");
      const summary = $("qTopicosSummary");
      if (!grid) return;
      const base = baseList || questoesCache.filter(passaFiltrosQuestaoSemAssunto);
      const busca = ($("qTopicosBusca") ? $("qTopicosBusca").value : "").trim().toLowerCase();
      const activeMat = $("filtroMateria") ? $("filtroMateria").value : "";
      const activeAss = $("filtroAssunto") ? $("filtroAssunto").value : "";

      const byMat = new Map();
      for (let i = 0; i < base.length; i++) {
        const q = base[i];
        const m = q.materia || "Geral";
        const a = q.assunto || "Geral";
        let mMap = byMat.get(m);
        if (!mMap) { mMap = new Map(); byMat.set(m, mMap); }
        let st = mMap.get(a);
        if (!st) { st = { total: 0, comentadas: 0, acertadas: 0, erradas: 0 }; mMap.set(a, st); }
        st.total++;
        if (q._comentada) st.comentadas++;
        if (q.status === "acertada") st.acertadas++;
        else if (q.status === "errada") st.erradas++;
      }

      const ordemMats = [...MATERIAS_PADRAO, ...Array.from(byMat.keys()).filter(m => !MATERIAS_PADRAO.includes(m)).sort((a, b) => a.localeCompare(b, "pt-BR"))];
      let totalTopics = 0;
      let totalQs = 0;
      let totalMats = 0;
      const htmlParts = [];

      ordemMats.forEach(mat => {
        const mMap = byMat.get(mat);
        if (!mMap) return;
        const matLower = mat.toLowerCase();
        const items = [];
        mMap.forEach((st, topic) => {
          const fcCnt = contarFlashcardsDoTopico(mat, topic);
          if (qTopicosFiltro === "fc" && fcCnt === 0) return;
          if (qTopicosFiltro === "comentadas" && st.comentadas === 0) return;
          if (qTopicosFiltro === "erros" && st.erradas === 0) return;
          if (busca && !topic.toLowerCase().includes(busca) && !matLower.includes(busca)) return;
          items.push({ topic, st, fcCnt });
        });
        if (!items.length) return;
        items.sort((a, b) => (b.st.total - a.st.total) || a.topic.localeCompare(b.topic, "pt-BR"));
        totalMats++;
        totalTopics += items.length;
        let mTot = 0, mResp = 0, mAc = 0;
        items.forEach(it => { mTot += it.st.total; mResp += it.st.acertadas + it.st.erradas; mAc += it.st.acertadas; });
        totalQs += mTot;

        const isCollapsed = !busca && !activeMat && qTopicosCollapsed.has(mat);
        const sigla = codigoMateria(mat);
        const cardsHtml = items.map(({ topic, st, fcCnt }) => {
          const resp = st.acertadas + st.erradas;
          const pct = resp ? Math.round((st.acertadas / resp) * 100) : 0;
          const fillPct = resp ? Math.max(4, pct) : 0;
          const fillCls = resp ? (pct >= 75 ? "" : pct >= 50 ? "warn" : "low") : "";
          const isAct = (!activeMat || activeMat === mat) && activeAss === topic;
          const metaBits = [];
          if (st.comentadas > 0) metaBits.push(`<span style="color:var(--gold);">${st.comentadas} coment.</span>`);
          if (resp > 0) metaBits.push(`<span class="mono">${st.acertadas}/${resp} (${pct}%)</span>`);
          else if (st.comentadas === 0) metaBits.push(`<span>Acervo oficial</span>`);
          return `
            <div class="topic-card ${isAct ? "is-active" : ""}" role="button" tabindex="0" data-qt-mat="${esc(mat)}" data-qt-top="${esc(topic)}">
              <div class="topic-card-top">
                <div class="topic-card-name">${esc(topic)}</div>
                <span class="topic-card-count">${st.total.toLocaleString("pt-BR")} Q</span>
              </div>
              <div class="topic-prog-bar"><div class="topic-prog-fill ${fillCls}" style="width:${fillPct}%"></div></div>
              <div class="topic-card-foot">
                <span style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">${metaBits.join(" · ")}</span>
                ${fcCnt > 0 ? `<button type="button" class="topic-xref-btn" data-jump-fc-mat="${esc(mat)}" data-jump-fc-top="${esc(topic)}" title="Abrir flashcards deste tópico">${fcCnt} FC ↗</button>` : ""}
              </div>
            </div>
          `;
        }).join("");

        htmlParts.push(`
          <div class="topic-mat-group ${isCollapsed ? "collapsed" : ""}" data-qt-group="${esc(mat)}">
            <button type="button" class="topic-mat-head" data-qt-toggle="${esc(mat)}">
              <div class="topic-mat-title-wrap">
                <span class="topic-mat-sigla">${esc(sigla)}</span>
                <span class="topic-mat-title">${esc(mat)}</span>
                <span class="muted mono" style="font-size:11px;">${items.length} ${items.length === 1 ? "tópico" : "tópicos"}</span>
              </div>
              <div class="topic-mat-meta">
                ${mResp > 0 ? `<span class="tag tag-green mono" style="font-size:10px;">${mAc}/${mResp} (${Math.round((mAc / mResp) * 100)}%)</span>` : ""}
                <span class="tag mono" style="font-size:10.5px;">${mTot.toLocaleString("pt-BR")} Q</span>
                <span class="topic-mat-chev">▾</span>
              </div>
            </button>
            <div class="topic-mat-body">
              <div class="topic-cards-grid">${cardsHtml}</div>
            </div>
          </div>
        `);
      });

      if (summary) summary.textContent = `${totalMats} disc. · ${totalTopics} tópicos · ${totalQs.toLocaleString("pt-BR")} Q`;
      if (!htmlParts.length) {
        grid.innerHTML = `<div class="card"><div class="empty-state"><strong>Nenhum tópico encontrado</strong><span>Ajuste a busca ou os filtros acima para visualizar os tópicos disponíveis.</span></div></div>`;
        return;
      }
      grid.innerHTML = htmlParts.join("");
    }

    function letraAlternativa(q, idx) {
      const isCE = (q.tipo === "ce") || (q.alternativas && q.alternativas.length === 2);
      if (isCE) return idx === 0 ? "C" : "E";
      return ["A", "B", "C", "D", "E"][idx] || String(idx + 1);
    }

    function limparPrefixoAlt(txt) {
      return String(txt || "").replace(/^[A-E]\)\s*/i, "");
    }

    function renderizarQuestaoAtual() {
      const box = $("questaoContainer");
      const counter = $("contadorQuestao");
      const jump = $("inputJumpQ");
      const strip = $("questoesStatsStrip");

      const totalF = questoesFiltradas.length;
      const acF = questoesFiltradas.filter(q => q.status === "acertada").length;
      const erF = questoesFiltradas.filter(q => q.status === "errada").length;
      const peF = totalF - acF - erF;
      strip.innerHTML = `
        <span>Exibindo <strong class="mono">${totalF.toLocaleString("pt-BR")}</strong> de <strong class="mono">${questoesCache.length.toLocaleString("pt-BR")}</strong></span>
        <span style="color:var(--green);">Acertadas: <strong class="mono">${acF}</strong></span>
        <span style="color:#FCA5A5;">Erradas: <strong class="mono">${erF}</strong></span>
        <span class="muted">Pendentes: <strong class="mono">${peF}</strong></span>
      `;

      if (!totalF) {
        box.innerHTML = `
          <div class="empty-state">
            <strong>Nenhuma questão encontrada</strong>
            <span>Ajuste os filtros acima ou importe novas questões na aba <em>Banco &amp; Importador</em>.</span>
            <button class="btn btn-sm" id="btnEmptyLimparFiltro" style="margin-top:6px;">Limpar todos os filtros</button>
          </div>
        `;
        const b = $("btnEmptyLimparFiltro");
        if (b) b.addEventListener("click", limparFiltrosQuestoes);
        counter.textContent = "0 de 0";
        jump.value = 0;
        jump.max = 0;
        $("btnPrevQ").disabled = true;
        $("btnNextQ").disabled = true;
        return;
      }

      const q = questoesFiltradas[indiceQuestao];
      const isCE = (q.tipo === "ce") || (q.alternativas && q.alternativas.length === 2);
      const qStatus = q.status || "nao_resolvida";
      const notaObj = anotacoesMap.get(q.id);
      const notaTxt = notaObj ? notaObj.texto : "";

      counter.textContent = `Questão ${indiceQuestao + 1} de ${totalF}`;
      jump.max = totalF;
      jump.value = indiceQuestao + 1;
      $("btnPrevQ").disabled = indiceQuestao <= 0;
      $("btnNextQ").disabled = indiceQuestao >= totalF - 1;

      const altsHtml = (q.alternativas || []).map((txt, idx) => {
        const letra = letraAlternativa(q, idx);
        const cls = ["alt-item"];
        if (qUI.respondida) cls.push("locked");
        if (qUI.riscadas.has(idx) && !qUI.respondida) cls.push("struck");
        if (!qUI.respondida && qUI.selecionada === idx) cls.push("selected");
        if (qUI.respondida) {
          if (idx === q.correta) cls.push("correct");
          else if (qUI.respostaDada === idx) cls.push("wrong");
        }
        return `
          <div class="${cls.join(" ")}" data-alt-idx="${idx}" role="button" tabindex="${qUI.respondida ? -1 : 0}">
            <span class="alt-letra">${esc(letra)}</span>
            <span class="alt-text">${esc(limparPrefixoAlt(txt))}</span>
            ${!qUI.respondida ? `<button type="button" class="alt-strike-btn" data-strike-idx="${idx}" title="Riscar / desriscar alternativa" aria-label="Riscar alternativa ${esc(letra)}">✕</button>` : ""}
          </div>
        `;
      }).join("");

      let comentarioHtml = "";
      if (qUI.respondida) {
        const acertou = qUI.respostaDada === q.correta;
        comentarioHtml = `
          <div class="comentario-box ${acertou ? "" : "err"}">
            <div class="comentario-title" style="color:${acertou ? "var(--green)" : "#FCA5A5"};">
              ${acertou ? "✓ RESPOSTA CORRETA (+15 XP)" : `✕ RESPOSTA INCORRETA — Gabarito: ${esc(letraAlternativa(q, q.correta))} (+5 XP pela revisão)`}
            </div>
            <div>${esc(q.comentario || "Sem comentário cadastrado para esta questão.")}</div>
          </div>
        `;
      } else if (qUI.mostrarComentario) {
        comentarioHtml = `
          <div class="comentario-box neutral">
            <div class="comentario-title" style="color:var(--gold);">GABARITO: ${esc(letraAlternativa(q, q.correta))}</div>
            <div>${esc(q.comentario || "Sem comentário cadastrado.")}</div>
          </div>
        `;
      }

      const altLen = (q.alternativas || []).length;
      const origemLabel = [q.orgao, q.cargo].filter(Boolean).join(" · ");
      const isInedita = !q.ano && !origemLabel && classificarConcurso(q) === "Inéditas QGK";
      const isArchive = q._tier === 2;
      const tipoLabel = isCE ? "Certo / Errado" : (altLen === 4 ? "Múltipla Escolha (A–D)" : "Múltipla Escolha");

      box.innerHTML = `
        <div class="q-meta">
          <span class="tag tag-red">${esc(q.banca || "BANCA")}</span>
          ${q.ano ? `<span class="tag tag-gold mono">${esc(q.ano)}</span>` : ""}
          ${origemLabel ? `<span class="tag tag-origem" title="${esc(q.prova || "")}">${esc(origemLabel)}</span>` : ""}
          ${isInedita ? `<span class="tag">Inédita QGK</span>` : ""}
          ${isArchive ? `<span class="tag tag-archive" title="Questão de prova pública oficial (gabarito conferido)">Acervo Oficial</span>` : ""}
          <span class="tag tag-clickable" data-q-tag-mat="${esc(q.materia || "")}" title="Filtrar questões desta disciplina">${esc(q.materia || "Geral")}</span>
          <span class="tag tag-clickable" data-q-tag-ass="${esc(q.assunto || "")}" data-q-tag-ass-mat="${esc(q.materia || "")}" title="Filtrar questões deste tópico">${esc(q.assunto || "Geral")}</span>
          <span class="tag tag-blue">${esc(tipoLabel)}</span>
          ${qStatus === "acertada" ? `<span class="tag tag-green">Acertada</span>` : ""}
          ${qStatus === "errada" ? `<span class="tag tag-red">Errada</span>` : ""}
          ${notaTxt ? `<span class="tag tag-gold">Com anotação</span>` : ""}
          <span class="q-id" title="${esc(q.prova || "")}">#${esc(q.id)}</span>
        </div>
        ${q.prova ? `<div class="q-prova-ref mono">Prova oficial: ${esc(q.prova)}</div>` : ""}

        <div class="q-enunciado">${esc(q.enunciado)}</div>
        <div class="alt-list" id="altListWrap">${altsHtml}</div>

        <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
          ${!qUI.respondida
            ? `<button class="btn btn-red" id="btnResponderQ" ${qUI.selecionada === null ? "disabled" : ""}>Confirmar Resposta</button>
               <button class="btn btn-sm" id="btnRiscarSel" ${qUI.selecionada === null ? "disabled" : ""}>Riscar Selecionada</button>`
            : `<button class="btn btn-gold" id="btnRefazerQ">Refazer Questão</button>`
          }
          ${!qUI.respondida && qStatus !== "nao_resolvida"
            ? `<button class="btn btn-sm" id="btnToggleCom">${qUI.mostrarComentario ? "Ocultar Gabarito" : "Ver Gabarito"}</button>`
            : ""
          }
          <button class="btn btn-sm" id="btnVirarFlash">+ Virar Flashcard</button>
          ${(() => { const nFc = contarFlashcardsDoTopico(q.materia, q.assunto); return nFc > 0 ? `<button class="btn btn-sm" id="btnIrFlashTopico" title="Revisar flashcards deste tópico">Flashcards do tópico (${nFc}) →</button>` : ""; })()}
        </div>

        ${comentarioHtml}

        <div class="anotacao-box">
          <div class="anotacao-head">
            <span>ANOTAÇÃO PESSOAL (salva no IndexedDB)</span>
            <span class="mono muted" id="notaStatusTxt" style="font-size:10.5px;">${notaObj ? "Salva em " + formatarDataHoraBr(notaObj.atualizadoEm) : "Nenhuma anotação"}</span>
          </div>
          <textarea id="inputNotaQuestao" rows="2" style="width:100%;" placeholder="Escreva aqui seu bizu, artigo de lei ou motivo do erro para esta questão...">${esc(notaTxt)}</textarea>
          <div style="display:flex; gap:6px; margin-top:7px;">
            <button class="btn btn-xs btn-green" id="btnSalvarNota">Salvar Anotação</button>
            ${notaTxt ? `<button class="btn btn-xs btn-danger-outline" id="btnLimparNota">Excluir Anotação</button>` : ""}
          </div>
        </div>
      `;

      // Bindings da questão atual
      box.querySelectorAll(".alt-item").forEach(row => {
        const idx = Number(row.dataset.altIdx);
        row.addEventListener("click", (e) => {
          if (e.target.closest(".alt-strike-btn")) return;
          selecionarAlternativa(idx);
        });
        row.addEventListener("dblclick", (e) => {
          if (e.target.closest(".alt-strike-btn")) return;
          alternarRiscar(idx);
        });
      });
      box.querySelectorAll(".alt-strike-btn").forEach(btn => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          alternarRiscar(Number(btn.dataset.strikeIdx));
        });
      });

      const bResp = $("btnResponderQ");
      if (bResp) bResp.addEventListener("click", responderQuestao);
      const bRisc = $("btnRiscarSel");
      if (bRisc) bRisc.addEventListener("click", () => { if (qUI.selecionada !== null) alternarRiscar(qUI.selecionada); });
      const bRef = $("btnRefazerQ");
      if (bRef) bRef.addEventListener("click", () => { resetQuestionUI(); renderizarQuestaoAtual(); });
      const bCom = $("btnToggleCom");
      if (bCom) bCom.addEventListener("click", () => { qUI.mostrarComentario = !qUI.mostrarComentario; renderizarQuestaoAtual(); });
      $("btnVirarFlash").addEventListener("click", transformarEmFlashcard);
      const bIrFc = $("btnIrFlashTopico");
      if (bIrFc) {
        bIrFc.addEventListener("click", () => {
          const due = contarFlashPendentes(q.materia, q.assunto);
          abrirFlashcardsPorTopico(q.materia, q.assunto, due > 0 ? "due" : "all");
        });
      }
      const tagMat = box.querySelector("[data-q-tag-mat]");
      if (tagMat) {
        tagMat.addEventListener("click", () => {
          const m = tagMat.dataset.qTagMat;
          if (!m) return;
          $("filtroMateria").value = m;
          atualizarSelectAssunto();
          $("filtroAssunto").value = "";
          aplicarFiltrosQuestoes(false);
        });
      }
      const tagAss = box.querySelector("[data-q-tag-ass]");
      if (tagAss) {
        tagAss.addEventListener("click", () => {
          const m = tagAss.dataset.qTagAssMat;
          const a = tagAss.dataset.qTagAss;
          if (!a) return;
          if (m) $("filtroMateria").value = m;
          atualizarSelectAssunto();
          $("filtroAssunto").value = a;
          aplicarFiltrosQuestoes(false);
        });
      }
      $("btnSalvarNota").addEventListener("click", () => salvarAnotacaoQuestao(q.id));
      const bLimNota = $("btnLimparNota");
      if (bLimNota) bLimNota.addEventListener("click", () => excluirAnotacaoQuestao(q.id));
    }

    function selecionarAlternativa(idx) {
      if (qUI.respondida) return;
      qUI.selecionada = idx;
      qUI.riscadas.delete(idx);
      renderizarQuestaoAtual();
    }

    function alternarRiscar(idx) {
      if (qUI.respondida) return;
      if (qUI.riscadas.has(idx)) qUI.riscadas.delete(idx);
      else {
        qUI.riscadas.add(idx);
        if (qUI.selecionada === idx) qUI.selecionada = null;
      }
      renderizarQuestaoAtual();
    }

    function registrarRespostaEstatistica(materia, acertou) {
      estado.totalRespondidas += 1;
      estado.diario.questoes += 1;
      if (acertou) {
        estado.totalAcertos += 1;
        estado.diario.acertos += 1;
        estado.sequenciaAcertos = (estado.sequenciaAcertos || 0) + 1;
        if (estado.sequenciaAcertos > (estado.melhorCombo || 0)) estado.melhorCombo = estado.sequenciaAcertos;
      } else {
        estado.sequenciaAcertos = 0;
      }
      const mat = materia || "Geral";
      if (!estado.materiasStats[mat]) estado.materiasStats[mat] = { certas: 0, total: 0 };
      estado.materiasStats[mat].total += 1;
      if (acertou) estado.materiasStats[mat].certas += 1;
    }

    function persistirQuestaoLimpa(q) {
      // Delta-IDB: questões do catálogo embutido (10.000) gravam apenas o delta de status (~60 B)
      if (seedIdSet.has(q.id)) {
        const st = q.status || "nao_resolvida";
        if (st === "nao_resolvida") return dbDelete("questoes", q.id);
        return dbPut("questoes", { id: q.id, _seedRef: true, status: st });
      }
      const rec = {
        id: q.id,
        banca: q.banca,
        tipo: q.tipo || ((q.alternativas && q.alternativas.length === 2) ? "ce" : "me"),
        materia: q.materia,
        assunto: q.assunto,
        enunciado: q.enunciado,
        alternativas: q.alternativas,
        correta: q.correta,
        comentario: q.comentario || "",
        status: q.status || "nao_resolvida"
      };
      if (q.ano !== undefined && q.ano !== null && q.ano !== "") rec.ano = Number(q.ano) || q.ano;
      if (q.concurso) rec.concurso = q.concurso;
      if (q.orgao) rec.orgao = q.orgao;
      if (q.cargo) rec.cargo = q.cargo;
      if (q.prova) rec.prova = q.prova;
      return dbPut("questoes", rec);
    }

    async function responderQuestao() {
      const q = questoesFiltradas[indiceQuestao];
      if (!q || qUI.selecionada === null || qUI.respondida) return;

      const acertou = qUI.selecionada === q.correta;
      qUI.respondida = true;
      qUI.respostaDada = qUI.selecionada;
      q.status = acertou ? "acertada" : "errada";

      registrarRespostaEstatistica(q.materia, acertou);
      recomputarStatsQuestoes();
      try { await persistirQuestaoLimpa(q); }
      catch (err) { showToast({ type: "err", kicker: "ERRO", title: "Falha ao salvar status", desc: err.message }); }
      if (!acertou && typeof registrarErroRecuperacao === "function") {
        try { await registrarErroRecuperacao(q, "banco"); } catch (_) {}
      }

      tocarSomResposta(acertou);
      ganharXP(acertou ? 15 : 5);
      renderizarQuestaoAtual();
    }

    async function salvarAnotacaoQuestao(questaoId) {
      const texto = ($("inputNotaQuestao").value || "").trim();
      if (!texto) {
        await excluirAnotacaoQuestao(questaoId);
        return;
      }
      const reg = { questaoId, texto, atualizadoEm: Date.now() };
      try {
        await dbPut("anotacoes", reg);
        anotacoesMap.set(questaoId, reg);
        verificarBreves(false);
        atualizarHUD();
        renderizarQuestaoAtual();
        showToast({ type: "ok", kicker: "ANOTAÇÃO", title: "Nota salva no IndexedDB." });
      } catch (err) {
        showToast({ type: "err", kicker: "ERRO", title: "Não foi possível salvar a anotação", desc: err.message });
      }
    }

    async function excluirAnotacaoQuestao(questaoId) {
      try {
        await dbDelete("anotacoes", questaoId);
        anotacoesMap.delete(questaoId);
        atualizarHUD();
        renderizarQuestaoAtual();
        showToast({ type: "info", kicker: "ANOTAÇÃO", title: "Anotação removida." });
      } catch (err) {
        showToast({ type: "err", kicker: "ERRO", title: "Erro ao remover anotação", desc: err.message });
      }
    }

    async function transformarEmFlashcard() {
      const q = questoesFiltradas[indiceQuestao];
      if (!q) return;
      const topico = (q.assunto || "Geral").trim() || "Geral";
      const novo = {
        id: "fc-" + Date.now() + "-" + Math.floor(Math.random() * 1000),
        materia: q.materia || "Geral",
        topico,
        questaoId: q.id,
        frente: q.enunciado,
        verso: `Gabarito: ${letraAlternativa(q, q.correta)}. ${q.comentario || ""}`,
        reps: 0,
        interval: 0,
        ease: 2.5,
        dueDate: Date.now()
      };
      try {
        await dbPut("flashcards", novo);
        flashcardsCache.push(novo);
        recomputarIndiceTopicosFlash();
        atualizarLabelsMateriasFlash();
        atualizarSelectTopicoFlash();
        prepararFilaFlashcards();
        renderizarQuestaoAtual();
        renderizarChipsTopicosQuestoes();
        atualizarHUD();
        showToast({ type: "ok", kicker: "FLASHCARD CRIADO", title: "Questão adicionada ao SM-2", desc: `${novo.materia} › ${novo.topico}` });
      } catch (err) {
        showToast({ type: "err", kicker: "ERRO", title: "Erro ao criar flashcard", desc: err.message });
      }
    }

    function limparFiltrosQuestoes() {
      if ($("filtroConcurso")) $("filtroConcurso").value = "";
      if ($("filtroAno")) $("filtroAno").value = "";
      $("filtroBanca").value = "";
      $("filtroMateria").value = "";
      atualizarSelectAssunto();
      $("filtroAssunto").value = "";
      $("filtroStatus").value = "";
      $("filtroTipo").value = "";
      $("filtroBusca").value = "";
      qPreset = "all";
      document.querySelectorAll("#qPresetsBar [data-qpreset]").forEach(b => b.classList.toggle("active", b.dataset.qpreset === "all"));
      aplicarFiltrosQuestoes();
    }

    function aplicarPresetQuestoes(preset) {
      qPreset = preset || "all";
      if ($("filtroConcurso")) $("filtroConcurso").value = "";
      if ($("filtroAno")) $("filtroAno").value = "";
      $("filtroBanca").value = "";
      $("filtroMateria").value = "";
      atualizarSelectAssunto();
      $("filtroAssunto").value = "";
      $("filtroStatus").value = "";
      $("filtroTipo").value = "";
      $("filtroBusca").value = "";
      document.querySelectorAll("#qPresetsBar [data-qpreset]").forEach(b => b.classList.toggle("active", b.dataset.qpreset === qPreset));
      aplicarFiltrosQuestoes();
    }

    function embaralharQuestoesFiltradas() {
      for (let i = questoesFiltradas.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = questoesFiltradas[i];
        questoesFiltradas[i] = questoesFiltradas[j];
        questoesFiltradas[j] = tmp;
      }
      indiceQuestao = 0;
      resetQuestionUI();
      renderizarQuestaoAtual();
      showToast({ type: "info", kicker: "ORDEM ALEATÓRIA", title: `${questoesFiltradas.length.toLocaleString("pt-BR")} questões embaralhadas.` });
    }

    function abrirModalNovaQuestao() {
      const mats = obterListaMaterias().map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join("");
      showModal({
        title: "Cadastrar Nova Questão",
        bodyHtml: `
          <div style="display:flex; flex-direction:column; gap:10px;">
            <div class="grid-2" style="gap:8px; margin:0;">
              <div class="field"><label>Banca</label><input type="text" id="nqBanca" value="VUNESP" /></div>
              <div class="field"><label>Tipo</label>
                <select id="nqTipo"><option value="me">Múltipla Escolha (A–E)</option><option value="ce">Certo / Errado</option></select>
              </div>
              <div class="field"><label>Disciplina</label><select id="nqMateria">${mats}</select></div>
              <div class="field"><label>Tópico / Assunto</label><input type="text" id="nqAssunto" list="nqTopicosDatalist" placeholder="Ex: Crimes contra a Administração Pública" /></div>
            </div>
            <div class="field"><label>Enunciado</label><textarea id="nqEnunciado" rows="3" placeholder="Digite o enunciado completo..."></textarea></div>
            <div id="nqAltsWrap" style="display:flex; flex-direction:column; gap:6px;">
              <input type="text" id="nqA" placeholder="Alternativa A" />
              <input type="text" id="nqB" placeholder="Alternativa B" />
              <input type="text" id="nqC" placeholder="Alternativa C" />
              <input type="text" id="nqD" placeholder="Alternativa D (opcional)" />
              <input type="text" id="nqE" placeholder="Alternativa E (opcional)" />
            </div>
            <div class="field"><label>Gabarito</label>
              <select id="nqCorreta"><option value="0">A / Certo</option><option value="1">B / Errado</option><option value="2">C</option><option value="3">D</option><option value="4">E</option></select>
            </div>
            <div class="field"><label>Comentário / Fundamentação</label><textarea id="nqComentario" rows="2"></textarea></div>
          </div>
        `,
        buttons: [
          { label: "Cancelar" },
          {
            label: "Salvar Questão", cls: "btn-red", onClick: () => {
              const tipo = $("nqTipo").value;
              const enunciado = $("nqEnunciado").value.trim();
              if (!enunciado) { showToast({ type: "err", kicker: "VALIDAÇÃO", title: "Informe o enunciado." }); return false; }
              let alts = [];
              if (tipo === "ce") alts = ["Certo", "Errado"];
              else alts = ["nqA", "nqB", "nqC", "nqD", "nqE"].map(id => $(id).value.trim()).filter(Boolean);
              if (alts.length < 2) { showToast({ type: "err", kicker: "VALIDAÇÃO", title: "Informe ao menos 2 alternativas." }); return false; }
              const correta = Number($("nqCorreta").value);
              if (correta >= alts.length) { showToast({ type: "err", kicker: "VALIDAÇÃO", title: "Gabarito fora do intervalo das alternativas." }); return false; }
              const nova = {
                id: "qgk-usr-" + Date.now(),
                banca: ($("nqBanca").value.trim() || "VUNESP").toUpperCase(),
                tipo,
                materia: $("nqMateria").value,
                assunto: $("nqAssunto").value.trim() || "Geral",
                enunciado,
                alternativas: alts,
                correta,
                comentario: $("nqComentario").value.trim(),
                status: "nao_resolvida"
              };
              persistirQuestaoLimpa(nova).then(() => {
                nova._comentada = Boolean(nova.comentario && nova.comentario.length > 0);
                nova._tier = 1;
                questoesCache.unshift(nova);
                recomputarStatsQuestoes();
                popularSelectsDinamicos(true);
                aplicarFiltrosQuestoes();
                atualizarHUD();
                showToast({ type: "ok", kicker: "QUESTÃO SALVA", title: "Nova questão adicionada ao banco." });
              });
            }
          }
        ]
      });
      atualizarDatalistTopicos("nqTopicosDatalist", $("nqMateria").value);
      $("nqMateria").addEventListener("change", () => atualizarDatalistTopicos("nqTopicosDatalist", $("nqMateria").value));
      $("nqTipo").addEventListener("change", (e) => {
        $("nqAltsWrap").style.display = e.target.value === "ce" ? "none" : "flex";
        $("nqCorreta").innerHTML = e.target.value === "ce"
          ? `<option value="0">Certo</option><option value="1">Errado</option>`
          : `<option value="0">A</option><option value="1">B</option><option value="2">C</option><option value="3">D</option><option value="4">E</option>`;
      });
    }

    /* =========================================================================
       8. SIMULADOS COMPLETOS (VUNESP & CERTO/ERRADO COM NOTA MÍNIMA 0)
       ========================================================================= */
    function obterPoolSimulado() {
      const tipoPool = $("simTipoPool").value;
      const concurso = $("simConcurso") ? $("simConcurso").value : "";
      const banca = $("simBanca").value.toUpperCase();
      const mat = $("simMateria").value;
      const ass = $("simAssunto") ? $("simAssunto").value : "";
      return questoesCache.filter(q => {
        const qTipo = q.tipo || ((q.alternativas && q.alternativas.length === 2) ? "ce" : "me");
        if (tipoPool === "auto") {
          const alvo = simModo === "cebraspe" ? "ce" : "me";
          if (qTipo !== alvo) return false;
        } else if (tipoPool !== "all" && qTipo !== tipoPool) return false;
        if (concurso && classificarConcurso(q) !== concurso) return false;
        if (banca && (q.banca || "").toUpperCase() !== banca) return false;
        if (mat && q.materia !== mat) return false;
        if (ass && q.assunto !== ass) return false;
        return true;
      });
    }

    function atualizarContagemSimulado() {
      const tag = $("simDisponiveisTag");
      if (!tag) return;
      const n = obterPoolSimulado().length;
      tag.textContent = `${n} disponíveis`;
      tag.className = `tag mono ${n > 0 ? "tag-green" : "tag-red"}`;
    }

    function ativarSessaoSimulado(sessao) {
      if (simAtivo && simAtivo.timerId) clearInterval(simAtivo.timerId);
      simAtivo = sessao;

      $("simuladoLobby").style.display = "none";
      $("simuladoWorkspace").style.display = "block";
      renderizarSimuladoAtivo();
      window.scrollTo(0, 0);

      simAtivo.timerId = setInterval(() => {
        if (!simAtivo) return;
        simAtivo.restSeg -= 1;
        const clock = $("simClockEl");
        if (clock) {
          clock.textContent = formatarTempo(simAtivo.restSeg);
          clock.className = "sim-clock" + (simAtivo.restSeg <= 60 ? " danger" : simAtivo.restSeg <= simAtivo.totalSeg * 0.2 ? " warn" : "");
        }
        if (simAtivo.restSeg <= 0) finalizarSimulado(true);
      }, 1000);
    }

    function iniciarSimulado() {
      const pool = obterPoolSimulado();
      if (!pool.length) {
        showToast({ type: "warn", kicker: "SEM QUESTÕES", title: "Nenhuma questão para este filtro", desc: "Altere 'Questões do Caderno' para 'Todas' ou mude a disciplina/banca." });
        return;
      }
      const qtd = parseInt($("simQtd").value, 10) || 10;
      const mins = Math.max(1, parseInt($("simMinutos").value, 10) || 15);
      const embaralhadas = [...pool].sort(() => Math.random() - 0.5).slice(0, qtd);

      ativarSessaoSimulado({
        cadernoId: null,
        codigo: null,
        titulo: null,
        mode: simModo,
        questoes: embaralhadas,
        respostas: {},
        marcadas: new Set(),
        indice: 0,
        totalSeg: mins * 60,
        restSeg: mins * 60,
        contabilizar: $("simContabilizar").checked,
        iniciadoEm: Date.now(),
        timerId: null
      });
    }

    let simuladoCarregando = false;
    async function iniciarSimuladoPronto(cadernoId) {
      const cad = (typeof SIMULADOS_PRONTOS !== "undefined" ? SIMULADOS_PRONTOS : []).find(s => s.id === cadernoId);
      if (!cad || simuladoCarregando) return;
      const temTodas = () => {
        const set = new Set(questoesCache.map(q => q.id));
        if (typeof QUESTOES_INICIAIS !== "undefined") QUESTOES_INICIAIS.forEach(q => set.add(q.id));
        return cad.questaoIds.every(id => set.has(id));
      };
      if (!temTodas() && !archiveLoaded) {
        if (!archiveLoading) carregarAcervoEmSegundoPlano();
      }
      if (!temTodas() && archiveLoading && archiveLoadPromise) {
        simuladoCarregando = true;
        showToast({ type: "info", kicker: "CARREGANDO", title: "Finalizando acervo do caderno...", duration: 2500 });
        try { await archiveLoadPromise; } catch (_) {}
        simuladoCarregando = false;
      }
      const mapa = new Map();
      if (typeof QUESTOES_INICIAIS !== "undefined") QUESTOES_INICIAIS.forEach(q => mapa.set(q.id, q));
      questoesCache.forEach(q => mapa.set(q.id, q));
      const questoes = cad.questaoIds.map(id => mapa.get(id)).filter(Boolean);
      if (!questoes.length) {
        showToast({ type: "warn", kicker: "CADERNO INDISPONÍVEL", title: "Nenhuma questão encontrada", desc: "Restaure o banco inicial na aba Banco & Importador." });
        return;
      }
      ativarSessaoSimulado({
        cadernoId: cad.id,
        codigo: cad.codigo,
        titulo: cad.titulo,
        mode: cad.modo || "vunesp",
        questoes,
        respostas: {},
        marcadas: new Set(),
        indice: 0,
        totalSeg: cad.minutos * 60,
        restSeg: cad.minutos * 60,
        contabilizar: $("simContabilizar") ? $("simContabilizar").checked : true,
        iniciadoEm: Date.now(),
        timerId: null
      });
    }

    function renderizarCatalogoSimulados() {
      const grid = $("simCatalogoGrid");
      const filtersWrap = $("simCatFilters");
      const progEl = $("simCatalogoProg");
      const badgeEl = $("badgeTotalSim");
      if (!grid || !filtersWrap) return;
      const lista = typeof SIMULADOS_PRONTOS !== "undefined" ? SIMULADOS_PRONTOS : [];
      const prog = estado.simuladosProgresso || {};
      const concluidos = lista.filter(s => prog[s.id] && prog[s.id].tentativas > 0).length;
      if (progEl) {
        progEl.textContent = `${concluidos} / ${lista.length} concluídos`;
        progEl.className = `tag mono ${concluidos === lista.length && lista.length > 0 ? "tag-green" : "tag-gold"}`;
      }
      if (badgeEl) badgeEl.textContent = lista.length;

      const ordemCats = ["Edital PM-SP", "PM-SP", "PC-SP (Inv./Esc.)", "Guarda Municipal (SP)", "PF / PRF / Pol. Penal", "Concursos Públicos", "OAB / Direito", "Por Disciplina", "CEBRASPE C/E", "Maratonas", "ENEM & Vestibulares", "Escolas Militares"];
      const counts = { all: lista.length };
      lista.forEach(s => { counts[s.categoria] = (counts[s.categoria] || 0) + 1; });
      const pills = [{ key: "all", label: `Todos (${counts.all})` }];
      ordemCats.forEach(c => { if (counts[c]) pills.push({ key: c, label: `${c} (${counts[c]})` }); });
      filtersWrap.innerHTML = pills.map(p =>
        `<button type="button" class="sim-cat-pill ${simCatFiltro === p.key ? "active" : ""}" data-sim-cat="${esc(p.key)}" role="tab" aria-selected="${simCatFiltro === p.key}">${esc(p.label)}</button>`
      ).join("");

      const filtrados = lista.filter(s => {
        if (simCatFiltro !== "all" && s.categoria !== simCatFiltro) return false;
        const done = Boolean(prog[s.id] && prog[s.id].tentativas > 0);
        if (simCatStatusFiltro === "concluido" && !done) return false;
        if (simCatStatusFiltro === "pendente" && done) return false;
        if (simCatBuscaFiltro) {
          const hay = `${s.codigo} ${s.titulo} ${s.categoria} ${s.desc || ""}`.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
          if (!hay.includes(simCatBuscaFiltro)) return false;
        }
        return true;
      });

      const expBtn = $("btnToggleExpandSim");
      if (expBtn) {
        expBtn.style.display = filtrados.length > 6 ? "" : "none";
        expBtn.textContent = simCatExpandido ? "Recolher grade" : `Expandir todos (${filtrados.length})`;
      }
      grid.classList.toggle("expanded", simCatExpandido || filtrados.length <= 6);

      if (!filtrados.length) {
        grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1; padding:24px;"><strong>Nenhum caderno encontrado</strong><span>Ajuste a categoria ou o filtro de status acima.</span></div>`;
        return;
      }

      const nivelCls = (s) => {
        if (s.modo === "cebraspe") return "tag-red";
        if (s.nivel === "Oficial") return "tag-origem";
        if (s.nivel === "Maratona") return "tag-gold";
        if (s.nivel === "Intensivo" || s.nivel === "Avançado") return "tag-blue";
        return "";
      };

      grid.innerHTML = filtrados.map(s => {
        const st = prog[s.id];
        const done = Boolean(st && st.tentativas > 0);
        const modeLbl = s.modo === "cebraspe" ? "C/E 1 = -1" : s.nivel;
        return `
          <div class="sim-cad-card ${done ? "done" : ""}" data-cad-id="${esc(s.id)}">
            <div class="sim-cad-top">
              <div style="display:flex; gap:5px; align-items:center; flex-wrap:wrap;">
                <span class="tag mono" style="font-weight:800;">${esc(s.codigo)}</span>
                <span class="tag ${nivelCls(s)}">${esc(modeLbl)}</span>
              </div>
              ${done ? `<span class="tag tag-green mono" title="Melhor nota: ${st.melhorNota}/${st.total} (${st.tentativas}x)">✓ ${st.melhorPct}%</span>` : ""}
            </div>
            <div class="sim-cad-title">${esc(s.titulo)}</div>
            <div class="sim-cad-desc" title="${esc(s.desc)}">${esc(s.desc)}</div>
            <div class="sim-cad-foot">
              <span class="sim-cad-meta mono">${s.questaoIds.length} Q · ${s.minutos} min</span>
              <button type="button" class="btn btn-xs ${done ? "" : "btn-red"}" data-start-cad="${esc(s.id)}">${done ? "Refazer" : "Iniciar"}</button>
            </div>
          </div>
        `;
      }).join("");
    }

    function renderizarSimuladoAtivo() {
      const ws = $("simuladoWorkspace");
      const s = simAtivo;
      if (!s) return;
      const q = s.questoes[s.indice];
      const respCount = Object.keys(s.respostas).length;
      const blankCount = s.questoes.length - respCount;
      const marcada = s.marcadas.has(s.indice);
      const clockCls = s.restSeg <= 60 ? " danger" : s.restSeg <= s.totalSeg * 0.2 ? " warn" : "";

      ws.innerHTML = `
        <div class="sim-topbar">
          <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
            ${s.codigo ? `<span class="tag tag-gold mono" style="font-weight:800;">${esc(s.codigo)}</span><strong style="font-size:12.5px;">${esc(s.titulo)}</strong>` : ""}
            <span class="tag tag-red">${s.mode === "cebraspe" ? "CERTO/ERRADO (1 = -1 · MÍN. 0)" : "MÚLTIPLA ESCOLHA (VUNESP)"}</span>
            <span class="mono" style="font-size:12.5px;"><strong>${respCount}</strong> respondidas · <strong>${blankCount}</strong> em branco</span>
          </div>
          <div style="display:flex; gap:10px; align-items:center;">
            <div class="sim-clock${clockCls}" id="simClockEl">${formatarTempo(s.restSeg)}</div>
            <button class="btn btn-sm btn-danger-outline" id="btnAbortarSim">Cancelar</button>
            <button class="btn btn-red" id="btnFinalizarSim">Finalizar Prova</button>
          </div>
        </div>

        <div class="grid-exam">
          <div class="card">
            <div class="q-meta">
              <span class="tag mono">ITEM ${s.indice + 1} / ${s.questoes.length}</span>
              <span class="tag tag-red">${esc(q.banca || "BANCA")}</span>
              ${q.ano ? `<span class="tag tag-gold mono">${esc(q.ano)}</span>` : ""}
              ${(q.orgao || q.cargo) ? `<span class="tag tag-origem">${esc([q.orgao, q.cargo].filter(Boolean).join(" · "))}</span>` : ""}
              <span class="tag">${esc(q.materia || "Geral")}</span>
              <span class="tag">${esc(q.assunto || "Geral")}</span>
              ${marcada ? `<span class="tag tag-gold">Revisar depois</span>` : ""}
            </div>
            <div class="q-enunciado">${esc(q.enunciado)}</div>
            <div class="alt-list">
              ${(q.alternativas || []).map((txt, idx) => `
                <div class="alt-item ${s.respostas[s.indice] === idx ? "selected" : ""}" data-sim-alt="${idx}">
                  <span class="alt-letra">${esc(letraAlternativa(q, idx))}</span>
                  <span class="alt-text">${esc(limparPrefixoAlt(txt))}</span>
                </div>
              `).join("")}
            </div>
            <div style="display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px; margin-top:12px;">
              <div style="display:flex; gap:6px; flex-wrap:wrap;">
                <button class="btn btn-sm" id="btnSimLimpar" ${s.respostas[s.indice] === undefined ? "disabled" : ""}>Deixar em branco</button>
                <button class="btn btn-sm ${marcada ? "btn-gold" : ""}" id="btnSimFlag">${marcada ? "Remover marcação" : "Marcar revisão"}</button>
              </div>
              <div style="display:flex; gap:6px;">
                <button class="btn" id="btnSimPrev" ${s.indice === 0 ? "disabled" : ""}>← Anterior</button>
                <button class="btn btn-red" id="btnSimNext" ${s.indice === s.questoes.length - 1 ? "disabled" : ""}>Próxima →</button>
              </div>
            </div>
          </div>

          <div class="card card-tight">
            <h3 class="card-title" style="font-size:12.5px; margin-bottom:6px;">Cartão-Resposta</h3>
            <div class="muted" style="font-size:11px;">Clique no número para navegar entre os itens.</div>
            <div class="palette-grid">
              ${s.questoes.map((_, i) => {
                const cls = ["pal-btn"];
                if (i === s.indice) cls.push("current");
                if (s.respostas[i] !== undefined) cls.push("answered");
                if (s.marcadas.has(i)) cls.push("flagged");
                return `<button class="${cls.join(" ")}" data-sim-go="${i}">${i + 1}</button>`;
              }).join("")}
            </div>
            <div style="display:flex; flex-direction:column; gap:4px; margin-top:12px; font-size:11px;" class="muted">
              <div><span style="color:var(--green);">■</span> Respondida</div>
              <div><span style="color:var(--gold);">■</span> Marcada para revisão</div>
              <div><span>■</span> Em branco</div>
            </div>
          </div>
        </div>
      `;

      ws.querySelectorAll("[data-sim-alt]").forEach(el => {
        el.addEventListener("click", () => {
          s.respostas[s.indice] = Number(el.dataset.simAlt);
          renderizarSimuladoAtivo();
        });
      });
      ws.querySelectorAll("[data-sim-go]").forEach(el => {
        el.addEventListener("click", () => {
          s.indice = Number(el.dataset.simGo);
          renderizarSimuladoAtivo();
        });
      });
      $("btnSimLimpar").addEventListener("click", () => { delete s.respostas[s.indice]; renderizarSimuladoAtivo(); });
      $("btnSimFlag").addEventListener("click", () => {
        if (s.marcadas.has(s.indice)) s.marcadas.delete(s.indice); else s.marcadas.add(s.indice);
        renderizarSimuladoAtivo();
      });
      $("btnSimPrev").addEventListener("click", () => { if (s.indice > 0) { s.indice--; renderizarSimuladoAtivo(); } });
      $("btnSimNext").addEventListener("click", () => { if (s.indice < s.questoes.length - 1) { s.indice++; renderizarSimuladoAtivo(); } });
      $("btnFinalizarSim").addEventListener("click", async () => {
        const br = s.questoes.length - Object.keys(s.respostas).length;
        if (br > 0) {
          const ok = await showConfirm({
            title: "Finalizar simulado?",
            message: `Ainda há ${br} questão(ões) em branco. Deseja encerrar e gerar o Raio-X agora?`,
            confirmLabel: "Finalizar Agora",
            danger: false
          });
          if (!ok) return;
        }
        finalizarSimulado(false);
      });
      $("btnAbortarSim").addEventListener("click", async () => {
        const ok = await showConfirm({
          title: "Cancelar simulado?",
          message: "O progresso desta prova em andamento será descartado.",
          confirmLabel: "Descartar",
          danger: true
        });
        if (!ok) return;
        clearInterval(s.timerId);
        simAtivo = null;
        $("simuladoWorkspace").style.display = "none";
        $("simuladoLobby").style.display = "";
      });
    }

    async function finalizarSimulado(porTempo) {
      const s = simAtivo;
      if (!s) return;
      clearInterval(s.timerId);
      simAtivo = null;

      let acertos = 0, erros = 0, brancos = 0;
      const porMateria = {};
      const persistPromises = [];

      s.questoes.forEach((q, i) => {
        const mat = q.materia || "Geral";
        if (!porMateria[mat]) porMateria[mat] = { acertos: 0, erros: 0, brancos: 0, total: 0 };
        porMateria[mat].total += 1;
        const r = s.respostas[i];
        if (r === undefined) {
          brancos += 1;
          porMateria[mat].brancos += 1;
        } else if (r === q.correta) {
          acertos += 1;
          porMateria[mat].acertos += 1;
          if (s.contabilizar) {
            registrarRespostaEstatistica(mat, true);
            q.status = "acertada";
            persistPromises.push(persistirQuestaoLimpa(q));
          }
        } else {
          erros += 1;
          porMateria[mat].erros += 1;
          if (s.contabilizar) {
            registrarRespostaEstatistica(mat, false);
            q.status = "errada";
            persistPromises.push(persistirQuestaoLimpa(q));
            if (typeof registrarErroRecuperacao === "function") {
              persistPromises.push(registrarErroRecuperacao(q, "simulado"));
            }
          }
        }
      });

      if (persistPromises.length) {
        recomputarStatsQuestoes();
        try { await Promise.all(persistPromises); } catch (_) {}
      }

      const total = s.questoes.length;
      const isCE = s.mode === "cebraspe";
      const notaBruta = isCE ? acertos - erros : acertos;
      const notaLiquida = Math.max(0, notaBruta);
      const pct = total ? Math.round((notaLiquida / total) * 100) : 0;
      const gastoSeg = Math.max(1, s.totalSeg - Math.max(0, s.restSeg));
      const xpGanho = 40 + acertos * 10;

      const raioX = Object.entries(porMateria).map(([materia, st]) => {
        const notaM = Math.max(0, isCE ? st.acertos - st.erros : st.acertos);
        return {
          materia,
          acertos: st.acertos,
          erros: st.erros,
          brancos: st.brancos,
          total: st.total,
          nota: notaM,
          pct: st.total ? Math.round((notaM / st.total) * 100) : 0
        };
      }).sort((a, b) => a.pct - b.pct);

      const registro = {
        id: "sim-" + Date.now(),
        cadernoId: s.cadernoId || null,
        codigo: s.codigo || null,
        titulo: s.titulo || null,
        data: new Date().toISOString(),
        mode: s.mode,
        total, acertos, erros, brancos, notaBruta, notaLiquida, pct, gastoSeg, xpGanho, raioX
      };

      if (s.cadernoId) {
        if (!estado.simuladosProgresso || typeof estado.simuladosProgresso !== "object") estado.simuladosProgresso = {};
        const prev = estado.simuladosProgresso[s.cadernoId];
        estado.simuladosProgresso[s.cadernoId] = {
          tentativas: (prev ? prev.tentativas : 0) + 1,
          melhorPct: Math.max(prev ? prev.melhorPct : 0, pct),
          melhorNota: Math.max(prev ? prev.melhorNota : 0, notaLiquida),
          total,
          ultimoEm: registro.data
        };
      }

      estado.simuladosConcluidos += 1;
      estado.diario.simulados += 1;
      estado.historicoSimulados.unshift(registro);
      if (estado.historicoSimulados.length > 120) estado.historicoSimulados.length = 120;

      tocarSomResposta(pct >= 60);
      ganharXP(xpGanho);
      renderizarQuestaoAtual();

      if (porTempo) {
        showToast({ type: "warn", kicker: "TEMPO ESGOTADO", title: "Simulado encerrado automaticamente." });
      }

      const ws = $("simuladoWorkspace");
      const formulaTxt = isCE
        ? `max(0, ${acertos} − ${erros}) = ${notaLiquida} / ${total}${notaBruta < 0 ? ` (bruta ${notaBruta}, piso 0)` : ""}`
        : `${acertos} / ${total}`;

      ws.innerHTML = `
        <div class="card">
          <div class="card-head">
            <div>
              <div class="page-kicker">// RELATÓRIO PÓS-OPERAÇÃO${s.codigo ? ` · ${esc(s.codigo)}` : ""}</div>
              <h2 class="page-title" style="font-size:20px;">${s.titulo ? `RAIO-X · ${esc(s.titulo)}` : "RAIO-X DO SIMULADO"}</h2>
              <p class="muted" style="font-size:12px;">Modo: <strong>${isCE ? "Certo/Errado (1 errada anula 1 certa)" : "Múltipla Escolha VUNESP"}</strong> · Fórmula: <span class="mono">${formulaTxt}</span> · Tempo: <span class="mono">${formatarTempo(gastoSeg)}</span></p>
            </div>
            <button class="btn btn-red" id="btnVoltarLobbySim">Novo Simulado</button>
          </div>

          <div class="grid-5">
            <div class="kpi-card accent-gold"><div class="kpi-label">Nota Líquida</div><div class="kpi-val" style="color:var(--gold);">${notaLiquida}/${total}</div><div class="kpi-foot">${pct}% líquido</div></div>
            <div class="kpi-card accent-green"><div class="kpi-label">Acertos</div><div class="kpi-val" style="color:var(--green);">${acertos}</div><div class="kpi-foot">+1 ponto cada</div></div>
            <div class="kpi-card accent-red"><div class="kpi-label">Erros</div><div class="kpi-val" style="color:#FCA5A5;">${erros}</div><div class="kpi-foot">${isCE ? "-1 ponto cada" : "sem desconto"}</div></div>
            <div class="kpi-card"><div class="kpi-label">Em Branco</div><div class="kpi-val">${brancos}</div><div class="kpi-foot">0 ponto</div></div>
            <div class="kpi-card accent-blue"><div class="kpi-label">XP Ganho</div><div class="kpi-val" style="color:#93C5FD;">+${xpGanho}</div><div class="kpi-foot">40 base + ${acertos * 10}</div></div>
          </div>

          <h3 class="card-title" style="margin:16px 0 10px;">Raio-X por Disciplina</h3>
          <div class="table-wrap" style="margin-bottom:18px;">
            <table>
              <thead><tr><th>Disciplina</th><th>Acertos</th><th>Erros</th><th>Branco</th><th>Nota Líq.</th><th>Aproveitamento</th></tr></thead>
              <tbody>
                ${raioX.map(r => `
                  <tr>
                    <td><strong>${esc(r.materia)}</strong></td>
                    <td class="mono" style="color:var(--green);">${r.acertos}</td>
                    <td class="mono" style="color:#FCA5A5;">${r.erros}</td>
                    <td class="mono muted">${r.brancos}</td>
                    <td class="mono"><strong>${r.nota}/${r.total}</strong></td>
                    <td style="min-width:150px;">
                      <div style="display:flex;align-items:center;gap:8px;">
                        <div class="progress-track" style="flex:1;height:6px;"><div class="progress-fill ${r.pct >= 70 ? "green" : r.pct >= 50 ? "gold" : "red"}" style="width:${r.pct}%;"></div></div>
                        <span class="mono" style="font-size:11.5px;width:36px;">${r.pct}%</span>
                      </div>
                    </td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>

          <div class="card-head">
            <h3 class="card-title">Gabarito Comentado</h3>
            <button class="btn btn-xs" id="btnToggleGabarito">Expandir / Recolher</button>
          </div>
          <div id="simGabaritoWrap">
            ${s.questoes.map((q, i) => {
              const r = s.respostas[i];
              const st = r === undefined ? "blank" : r === q.correta ? "ok" : "err";
              const stLbl = st === "ok" ? "CERTO" : st === "err" ? "ERRADO" : "EM BRANCO";
              const tagCls = st === "ok" ? "tag-green" : st === "err" ? "tag-red" : "";
              return `
                <div class="gabarito-item ${st}">
                  <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;margin-bottom:6px;">
                    <strong>${i + 1}. [${esc([q.banca, q.ano, q.orgao].filter(Boolean).join(" · "))}] ${esc(q.materia)} — ${esc(q.assunto)}</strong>
                    <div style="display:flex;gap:6px;">
                      <span class="tag ${tagCls}">${stLbl}</span>
                      <span class="tag mono">Sua: ${r === undefined ? "—" : esc(letraAlternativa(q, r))} · Gab: ${esc(letraAlternativa(q, q.correta))}</span>
                    </div>
                  </div>
                  <div class="secondary" style="margin-bottom:6px;">${esc(q.enunciado)}</div>
                  <div style="font-size:12.2px;color:#DCE3EF;"><strong>Comentário:</strong> ${esc(q.comentario || "Sem comentário.")}</div>
                </div>
              `;
            }).join("")}
          </div>
        </div>
      `;

      $("btnVoltarLobbySim").addEventListener("click", () => {
        ws.style.display = "none";
        $("simuladoLobby").style.display = "";
        atualizarHUD();
      });
      $("btnToggleGabarito").addEventListener("click", () => {
        const g = $("simGabaritoWrap");
        g.style.display = g.style.display === "none" ? "block" : "none";
      });
    }

    function renderizarRanking() {
      const tbody = $("rankingBody");
      if (!tbody) return;
      const taxa = estado.totalRespondidas ? Math.round((estado.totalAcertos / estado.totalRespondidas) * 100) : 0;
      const pat = obterPatente(estado.xp).nome;
      const lista = [
        ...RANKING_BASE,
        { nome: "Você (Operador)", patente: pat, xp: estado.xp, prec: `${taxa}%`, self: true }
      ].sort((a, b) => b.xp - a.xp);

      tbody.innerHTML = lista.map((r, i) => `
        <tr style="${r.self ? "background:rgba(220,38,38,0.14);" : ""}">
          <td class="mono"><strong>#${i + 1}</strong></td>
          <td><strong>${esc(r.nome)}</strong></td>
          <td style="font-size:11.5px;">${esc(r.patente)}</td>
          <td class="mono">${r.xp} XP <span class="muted">(${esc(r.prec)})</span></td>
        </tr>
      `).join("");
    }

    function renderizarHistoricoSimulados() {
      const cnt = $("histSimCount");
      const wrap = $("historicoSimuladosLista");
      if (!wrap) return;
      cnt.textContent = estado.historicoSimulados.length;
      if (!estado.historicoSimulados.length) {
        wrap.innerHTML = `<div class="empty-state" style="padding:24px;"><strong>Nenhum simulado concluído</strong><span>Inicie um simulado ao lado para registrar seu histórico e acompanhar o Raio-X.</span></div>`;
        return;
      }
      wrap.innerHTML = `<div style="display:flex;flex-direction:column;gap:8px;max-height:360px;overflow-y:auto;">` +
        estado.historicoSimulados.map(h => `
          <div class="item-row">
            <div class="item-row-main">
              <div class="item-row-title">${h.titulo ? `${esc(h.codigo ? h.codigo + " · " : "")}${esc(h.titulo)}` : (h.mode === "cebraspe" ? "Certo/Errado (1=-1)" : "VUNESP (ME)")} · <span class="mono" style="color:var(--gold);">${h.notaLiquida}/${h.total} (${h.pct}%)</span></div>
              <div class="item-row-sub mono">${formatarDataHoraBr(h.data)} · ✓${h.acertos} ✕${h.erros} ○${h.brancos} · ${formatarTempo(h.gastoSeg)}</div>
            </div>
            <button class="btn btn-xs" data-view-sim="${esc(h.id)}">Raio-X</button>
          </div>
        `).join("") + `</div>`;

      wrap.querySelectorAll("[data-view-sim]").forEach(btn => {
        btn.addEventListener("click", () => {
          const h = estado.historicoSimulados.find(x => x.id === btn.dataset.viewSim);
          if (!h) return;
          showModal({
            title: `Raio-X · ${formatarDataHoraBr(h.data)}`,
            bodyHtml: `
              <p style="margin-bottom:10px;">Modo: <strong>${h.mode === "cebraspe" ? "Certo/Errado (1=-1)" : "VUNESP (ME)"}</strong> · Nota líquida: <strong class="mono">${h.notaLiquida}/${h.total} (${h.pct}%)</strong> · Acertos: ${h.acertos}, Erros: ${h.erros}, Branco: ${h.brancos}.</p>
              <table>
                <thead><tr><th>Disciplina</th><th>Acertos</th><th>Erros</th><th>Nota</th><th>%</th></tr></thead>
                <tbody>
                  ${(h.raioX || []).map(r => `<tr><td>${esc(r.materia)}</td><td class="mono">${r.acertos}</td><td class="mono">${r.erros}</td><td class="mono">${r.nota}/${r.total}</td><td class="mono">${r.pct}%</td></tr>`).join("")}
                </tbody>
              </table>
            `,
            buttons: [{ label: "Fechar", cls: "btn-red" }]
          });
        });
      });
    }

    /* =========================================================================
       9. FLASHCARDS 3D (SM-2 REAL, ATALHOS & EXCLUSÃO)
       ========================================================================= */
    function calcularSM2(card, btnQual) {
      let reps = card.reps || 0;
      let interval = card.interval || 0;
      let ease = typeof card.ease === "number" ? card.ease : 2.5;
      const qMap = { 1: 1, 2: 3, 3: 4, 4: 5 };
      const q = qMap[btnQual] ?? 4;

      if (btnQual === 1) {
        reps = 0;
        interval = 0;
        ease = Math.max(1.3, +(ease - 0.2).toFixed(2));
        return { reps, interval, ease, dueDate: Date.now(), label: "Hoje" };
      }

      if (btnQual === 2) {
        interval = reps === 0 ? 1 : Math.max(1, Math.round(interval * 1.2));
      } else if (btnQual === 3) {
        interval = reps === 0 ? 1 : reps === 1 ? 6 : Math.max(2, Math.round(interval * ease));
      } else {
        const base = reps === 0 ? 3 : reps === 1 ? 6 : interval * ease;
        interval = Math.max(4, Math.round(base * 1.3));
      }
      reps += 1;
      ease = Math.max(1.3, +(ease + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02))).toFixed(2));
      return {
        reps,
        interval,
        ease,
        dueDate: Date.now() + interval * 86400000,
        label: interval === 1 ? "1 dia" : `${interval} dias`
      };
    }

    function filtrarFlashcardsBase() {
      const mat = $("flashMateriaFiltro") ? $("flashMateriaFiltro").value : "";
      const top = $("flashTopicoFiltro") ? $("flashTopicoFiltro").value : "";
      const busca = ($("flashBusca") ? $("flashBusca").value : "").trim().toLowerCase();
      return flashcardsCache.filter(f => {
        if (mat && f.materia !== mat) return false;
        const ft = obterTopicoFlash(f);
        if (top && ft !== top) return false;
        if (busca) {
          const hay = `${f.materia || ""} ${ft} ${f.frente || ""} ${f.verso || ""}`.toLowerCase();
          if (!hay.includes(busca)) return false;
        }
        return true;
      });
    }

    function atualizarPillsFlashcards(baseList = null) {
      const base = baseList || filtrarFlashcardsBase();
      const agora = Date.now();
      let due = 0;
      for (let i = 0; i < base.length; i++) if ((base[i].dueDate || 0) <= agora) due++;
      const all = base.length;
      if ($("fcDuePill")) $("fcDuePill").textContent = due;
      if ($("fcAllPill")) $("fcAllPill").textContent = all;
      if ($("deckTableCount")) $("deckTableCount").textContent = all;
      const dueGlobal = contarFlashPendentes();
      $("badgeFlashDue").textContent = dueGlobal;
      $("badgeFlashDue").classList.toggle("hot", dueGlobal > 0);
    }

    function limparFiltrosFlashcards() {
      if ($("flashMateriaFiltro")) $("flashMateriaFiltro").value = "";
      atualizarSelectTopicoFlash();
      if ($("flashTopicoFiltro")) $("flashTopicoFiltro").value = "";
      if ($("flashBusca")) $("flashBusca").value = "";
      if ($("flashTopicosBusca")) $("flashTopicosBusca").value = "";
      prepararFilaFlashcards(true);
    }

    function definirVistaFlashcards(view) {
      flashView = view === "topics" ? "topics" : "study";
      document.querySelectorAll("#flashViewToggle [data-fview]").forEach(b => {
        b.classList.toggle("active", b.dataset.fview === flashView);
      });
      if ($("flashTopicosWrap")) $("flashTopicosWrap").style.display = flashView === "topics" ? "block" : "none";
      if ($("flashTopicChips")) $("flashTopicChips").hidden = flashView === "topics";
      if (flashView === "topics") {
        if ($("flashStageWrap")) $("flashStageWrap").style.display = "none";
        if ($("flashEmptyWrap")) $("flashEmptyWrap").style.display = "none";
        renderizarDiretorioTopicosFlash();
      } else {
        renderizarChipsTopicosFlash();
        renderizarFlashcard();
      }
    }

    function renderizarChipsTopicosFlash() {
      const bar = $("flashTopicChips");
      if (!bar) return;
      if (flashView === "topics") { bar.hidden = true; return; }
      const mat = $("flashMateriaFiltro") ? $("flashMateriaFiltro").value : "";
      const top = $("flashTopicoFiltro") ? $("flashTopicoFiltro").value : "";
      const agora = Date.now();

      if (!mat && !top) {
        const matsSet = new Set();
        const topSet = new Set();
        for (let i = 0; i < flashcardsCache.length; i++) {
          const f = flashcardsCache[i];
          matsSet.add(f.materia || "Geral");
          topSet.add(chaveTopico(f.materia, obterTopicoFlash(f)));
        }
        bar.hidden = false;
        bar.innerHTML = `
          <span class="topic-chips-label">Tópicos:</span>
          <span class="muted" style="font-size:12px;">${topSet.size} tópicos em ${matsSet.size} disciplinas · selecione uma disciplina acima ou navegue pelo mapa de baralhos</span>
          <button type="button" class="topic-chip topic-chip-all" data-open-f-topics="1" style="margin-left:auto;">Explorar Mapa de Tópicos →</button>
        `;
        return;
      }

      bar.hidden = false;
      const parts = [];
      if (mat) {
        const sigla = MATERIA_SIGLA[mat] || mat;
        const stats = new Map();
        let totM = 0, dueM = 0;
        for (let i = 0; i < flashcardsCache.length; i++) {
          const f = flashcardsCache[i];
          if (f.materia !== mat) continue;
          totM++;
          const isDue = (f.dueDate || 0) <= agora;
          if (isDue) dueM++;
          const t = obterTopicoFlash(f);
          let st = stats.get(t);
          if (!st) { st = { total: 0, due: 0 }; stats.set(t, st); }
          st.total++;
          if (isDue) st.due++;
        }
        parts.push(`<span class="topic-chips-label">Tópicos · ${esc(sigla)}:</span>`);
        parts.push(`<button type="button" class="topic-chip ${!top ? "active" : ""}" data-fchip-top=""><span class="tc-name">Todos</span><span class="tc-cnt">${flashMode === "due" ? `${dueM}/${totM}` : totM}</span></button>`);
        const entries = Array.from(stats.entries()).sort((a, b) => (b[1].total - a[1].total) || a[0].localeCompare(b[0], "pt-BR"));
        entries.forEach(([t, st]) => {
          const cntLabel = flashMode === "due" ? `${st.due}/${st.total}` : String(st.total);
          parts.push(`<button type="button" class="topic-chip ${top === t ? "active" : ""}" data-fchip-top="${esc(t)}" title="${esc(t)}"><span class="tc-name">${esc(t)}</span><span class="tc-cnt">${cntLabel}</span></button>`);
        });
      } else {
        const nTot = flashcardsCache.filter(f => obterTopicoFlash(f) === top).length;
        parts.push(`<span class="topic-chips-label">Tópico:</span>`);
        parts.push(`<button type="button" class="topic-chip active" data-fchip-top=""><span class="tc-name">${esc(top)}</span><span class="tc-cnt">${nTot}</span><span>✕</span></button>`);
      }

      if (top) {
        const qCnt = contarQuestoesDoTopico(mat, top);
        if (qCnt > 0) {
          parts.push(`<button type="button" class="topic-chip topic-chip-link" data-jump-q-mat="${esc(mat)}" data-jump-q-top="${esc(top)}" style="margin-left:auto;">Treinar ${qCnt.toLocaleString("pt-BR")} questões →</button>`);
        }
      }
      bar.innerHTML = parts.join("");
    }

    function renderizarDiretorioTopicosFlash() {
      const grid = $("flashTopicosGrid");
      const summary = $("flashTopicosSummary");
      if (!grid) return;
      const activeMat = $("flashMateriaFiltro") ? $("flashMateriaFiltro").value : "";
      const activeTop = $("flashTopicoFiltro") ? $("flashTopicoFiltro").value : "";
      const busca = (($("flashTopicosBusca") ? $("flashTopicosBusca").value : "") || ($("flashBusca") ? $("flashBusca").value : "")).trim().toLowerCase();
      const agora = Date.now();

      const byMat = new Map();
      for (let i = 0; i < flashcardsCache.length; i++) {
        const f = flashcardsCache[i];
        const m = f.materia || "Geral";
        if (activeMat && m !== activeMat) continue;
        const t = obterTopicoFlash(f);
        let mMap = byMat.get(m);
        if (!mMap) { mMap = new Map(); byMat.set(m, mMap); }
        let st = mMap.get(t);
        if (!st) { st = { total: 0, due: 0, novos: 0, dom: 0 }; mMap.set(t, st); }
        st.total++;
        if ((f.dueDate || 0) <= agora) st.due++;
        if ((f.reps || 0) === 0) st.novos++;
        if ((f.interval || 0) >= 14) st.dom++;
      }

      const ordemMats = [...MATERIAS_PADRAO, ...Array.from(byMat.keys()).filter(m => !MATERIAS_PADRAO.includes(m)).sort((a, b) => a.localeCompare(b, "pt-BR"))];
      let totalTopics = 0, totalCards = 0, totalDue = 0, totalMats = 0;
      const htmlParts = [];

      ordemMats.forEach(mat => {
        const mMap = byMat.get(mat);
        if (!mMap) return;
        const matLower = mat.toLowerCase();
        const items = [];
        mMap.forEach((st, topic) => {
          if (flashTopicosFiltro === "due" && st.due === 0) return;
          if (flashTopicosFiltro === "novos" && st.novos === 0) return;
          if (flashTopicosFiltro === "dominados" && st.dom === 0) return;
          if (busca && !topic.toLowerCase().includes(busca) && !matLower.includes(busca)) return;
          items.push({ topic, st, qCnt: contarQuestoesDoTopico(mat, topic) });
        });
        if (!items.length) return;
        items.sort((a, b) => (b.st.total - a.st.total) || a.topic.localeCompare(b.topic, "pt-BR"));
        totalMats++;
        totalTopics += items.length;
        let mTot = 0, mDue = 0, mDom = 0;
        items.forEach(it => { mTot += it.st.total; mDue += it.st.due; mDom += it.st.dom; });
        totalCards += mTot;
        totalDue += mDue;

        const isCollapsed = !busca && !activeMat && flashTopicosCollapsed.has(mat);
        const sigla = codigoMateria(mat);
        const cardsHtml = items.map(({ topic, st, qCnt }) => {
          const revisados = st.total - st.novos;
          const pct = st.total ? Math.round((revisados / st.total) * 100) : 0;
          const isAct = (!activeMat || activeMat === mat) && activeTop === topic;
          const dueTag = st.due > 0
            ? `<span style="color:#FCA5A5;" class="mono">${st.due} hoje</span>`
            : `<span style="color:var(--green);" class="mono">Em dia</span>`;
          return `
            <div class="topic-card ${isAct ? "is-active" : ""}" role="button" tabindex="0" data-ft-mat="${esc(mat)}" data-ft-top="${esc(topic)}" data-ft-due="${st.due}">
              <div class="topic-card-top">
                <div class="topic-card-name">${esc(topic)}</div>
                <span class="topic-card-count">${st.total} FC</span>
              </div>
              <div class="topic-prog-bar"><div class="topic-prog-fill ${pct >= 70 ? "" : "warn"}" style="width:${revisados ? Math.max(6, pct) : 0}%"></div></div>
              <div class="topic-card-foot">
                <span style="display:flex; gap:5px; align-items:center; flex-wrap:wrap;">${dueTag} · <span>${st.dom > 0 ? `${st.dom} dom.` : `${st.novos} ${st.novos === 1 ? "novo" : "novos"}`}</span></span>
                ${qCnt > 0 ? `<button type="button" class="topic-xref-btn" data-jump-q-mat="${esc(mat)}" data-jump-q-top="${esc(topic)}" title="Treinar questões deste tópico">${qCnt.toLocaleString("pt-BR")} Q ↗</button>` : ""}
              </div>
            </div>
          `;
        }).join("");

        htmlParts.push(`
          <div class="topic-mat-group ${isCollapsed ? "collapsed" : ""}" data-ft-group="${esc(mat)}">
            <button type="button" class="topic-mat-head" data-ft-toggle="${esc(mat)}">
              <div class="topic-mat-title-wrap">
                <span class="topic-mat-sigla">${esc(sigla)}</span>
                <span class="topic-mat-title">${esc(mat)}</span>
                <span class="muted mono" style="font-size:11px;">${items.length} ${items.length === 1 ? "tópico" : "tópicos"}</span>
              </div>
              <div class="topic-mat-meta">
                ${mDom > 0 ? `<span class="tag tag-green mono" style="font-size:10px;">${mDom} dom.</span>` : ""}
                <span class="tag ${mDue > 0 ? "tag-red" : "tag-green"} mono" style="font-size:10px;">${mDue} pendentes</span>
                <span class="tag mono" style="font-size:10.5px;">${mTot} FC</span>
                <span class="topic-mat-chev">▾</span>
              </div>
            </button>
            <div class="topic-mat-body">
              <div class="topic-cards-grid">${cardsHtml}</div>
            </div>
          </div>
        `);
      });

      if (summary) summary.textContent = `${totalMats} disc. · ${totalTopics} tópicos · ${totalDue}/${totalCards} pendentes`;
      if (!htmlParts.length) {
        grid.innerHTML = `<div class="card"><div class="empty-state"><strong>Nenhum tópico de flashcard encontrado</strong><span>Ajuste a busca ou os filtros acima.</span></div></div>`;
        return;
      }
      grid.innerHTML = htmlParts.join("");
    }

    function prepararFilaFlashcards(resetIdx = true) {
      const base = filtrarFlashcardsBase();
      const agora = Date.now();
      filaFlashcards = (flashMode === "due" ? base.filter(f => (f.dueDate || 0) <= agora) : base.slice())
        .sort((a, b) => (a.dueDate || 0) - (b.dueDate || 0));

      if (resetIdx || indiceFlash >= filaFlashcards.length) indiceFlash = 0;
      setFlashFlipped(false);
      atualizarPillsFlashcards(base);
      renderizarChipsTopicosFlash();
      if (flashView === "topics") {
        if ($("flashStageWrap")) $("flashStageWrap").style.display = "none";
        if ($("flashEmptyWrap")) $("flashEmptyWrap").style.display = "none";
        renderizarDiretorioTopicosFlash();
      } else {
        renderizarFlashcard();
      }
      renderizarTabelaDeck(base);
    }

    function setFlashFlipped(val) {
      flashFlipped = !!val;
      $("flashCard3D").classList.toggle("flipped", flashFlipped);
    }

    function formatarProximaRevisao(dueDate) {
      const diff = (dueDate || 0) - Date.now();
      if (diff <= 0) return { texto: "PENDENTE HOJE", cls: "tag-red" };
      const dias = Math.ceil(diff / 86400000);
      return { texto: dias === 1 ? "Em 1 dia" : `Em ${dias} dias`, cls: "tag-green" };
    }

    function renderizarFlashcard() {
      const stageWrap = $("flashStageWrap");
      const emptyWrap = $("flashEmptyWrap");
      if (flashView === "topics") {
        stageWrap.style.display = "none";
        emptyWrap.style.display = "none";
        return;
      }
      const card = filaFlashcards[indiceFlash];

      if (!card) {
        stageWrap.style.display = "none";
        emptyWrap.style.display = "block";
        const mat = $("flashMateriaFiltro").value;
        const top = $("flashTopicoFiltro") ? $("flashTopicoFiltro").value : "";
        const busca = ($("flashBusca") ? $("flashBusca").value : "").trim();
        const totalBase = filtrarFlashcardsBase();
        const escopo = [mat, top].filter(Boolean).join(" › ");
        if (flashMode === "due" && totalBase.length > 0) {
          const prox = Math.min(...totalBase.map(f => f.dueDate || Date.now()));
          const proxInfo = formatarProximaRevisao(prox);
          emptyWrap.innerHTML = `
            <div class="empty-state">
              <strong style="color:var(--green);">Missão SM-2 cumprida!</strong>
              <span>Todos os flashcards pendentes${escopo ? ` de <strong>${esc(escopo)}</strong>` : ""} foram revisados hoje. Próxima revisão: <span class="mono">${esc(proxInfo.texto)}</span>.</span>
              <div style="display:flex; gap:8px; flex-wrap:wrap; justify-content:center; margin-top:8px;">
                <button class="btn btn-sm" id="btnVerTodosFlash">Visualizar Todos (${totalBase.length})</button>
                <button class="btn btn-sm" id="btnEmptyOpenFTopics">Explorar Outros Tópicos</button>
              </div>
            </div>
          `;
          $("btnVerTodosFlash").addEventListener("click", () => definirModoFlash("all"));
          $("btnEmptyOpenFTopics").addEventListener("click", () => definirVistaFlashcards("topics"));
        } else {
          emptyWrap.innerHTML = `
            <div class="empty-state">
              <strong>Nenhum flashcard encontrado</strong>
              <span>${escopo || busca ? "Ajuste os filtros acima ou limpe a seleção de tópico." : 'Crie um novo cartão ou converta qualquer questão do banco usando "+ Virar Flashcard".'}</span>
              ${escopo || busca ? `<button class="btn btn-sm" id="btnEmptyLimparFlash" style="margin-top:8px;">Limpar filtros</button>` : ""}
            </div>
          `;
          const bl = $("btnEmptyLimparFlash");
          if (bl) bl.addEventListener("click", limparFiltrosFlashcards);
        }
        return;
      }

      stageWrap.style.display = "block";
      emptyWrap.style.display = "none";

      const topico = obterTopicoFlash(card);
      $("fcMateria").textContent = card.materia;
      if ($("fcTopico")) $("fcTopico").textContent = topico;
      if ($("fcBackTopico")) $("fcBackTopico").textContent = `${card.materia} · ${topico}`;
      $("fcContador").textContent = `${indiceFlash + 1} / ${filaFlashcards.length}`;
      $("fcSm2Meta").textContent = (card.reps || 0) === 0
        ? "NOVO"
        : `INT: ${card.interval}d · EF: ${(card.ease || 2.5).toFixed(2)} · REPS: ${card.reps}`;
      $("fcFrente").textContent = card.frente;
      $("fcVerso").textContent = card.verso;

      [1, 2, 3, 4].forEach(q => {
        $(`sm2Hint${q}`).textContent = calcularSM2(card, q).label;
      });

      const xref = $("fcXrefBar");
      if (xref) {
        const bits = [];
        const qCnt = contarQuestoesDoTopico(card.materia, topico);
        if (qCnt > 0) {
          bits.push(`<button type="button" class="topic-chip topic-chip-link" data-jump-q-mat="${esc(card.materia)}" data-jump-q-top="${esc(topico)}">Treinar ${qCnt.toLocaleString("pt-BR")} questões de "${esc(topico)}" →</button>`);
        }
        if (card.questaoId) {
          bits.push(`<button type="button" class="topic-chip" data-jump-q-id="${esc(card.questaoId)}">Ver questão #${esc(card.questaoId)} →</button>`);
        }
        xref.innerHTML = bits.join("");
      }
    }

    function definirModoFlash(mode) {
      flashMode = mode;
      document.querySelectorAll("#flashModeToggle .seg-btn").forEach(b => {
        b.classList.toggle("active", b.dataset.fmode === mode);
      });
      prepararFilaFlashcards(true);
    }

    async function avaliarFlash(btnQual) {
      const card = filaFlashcards[indiceFlash];
      if (!card) return;
      const next = calcularSM2(card, btnQual);
      card.reps = next.reps;
      card.interval = next.interval;
      card.ease = next.ease;
      card.dueDate = next.dueDate;

      try { await dbPut("flashcards", card); }
      catch (err) { showToast({ type: "err", kicker: "ERRO", title: "Erro ao atualizar flashcard", desc: err.message }); }

      estado.flashRevisados += 1;
      estado.diario.flashcards += 1;
      tocarSomResposta(btnQual >= 3);
      setFlashFlipped(false);

      // Em modo "due", se errou, joga para o final da fila para revisar novamente hoje
      if (flashMode === "due" && btnQual === 1) {
        filaFlashcards.splice(indiceFlash, 1);
        filaFlashcards.push(card);
        if (indiceFlash >= filaFlashcards.length) indiceFlash = 0;
        atualizarPillsFlashcards();
        renderizarFlashcard();
        renderizarTabelaDeck();
      } else if (flashMode === "due") {
        prepararFilaFlashcards(false);
      } else {
        indiceFlash = (indiceFlash + 1) % filaFlashcards.length;
        atualizarPillsFlashcards();
        renderizarChipsTopicosFlash();
        renderizarFlashcard();
        renderizarTabelaDeck();
      }

      ganharXP(12);
    }

    async function excluirFlashcard(id) {
      const ok = await showConfirm({
        title: "Excluir flashcard?",
        message: "Este cartão será removido permanentemente do seu banco offline.",
        confirmLabel: "Excluir",
        danger: true
      });
      if (!ok) return;
      try {
        await dbDelete("flashcards", id);
        flashcardsCache = flashcardsCache.filter(f => f.id !== id);
        recomputarIndiceTopicosFlash();
        atualizarLabelsMateriasFlash();
        atualizarSelectTopicoFlash();
        prepararFilaFlashcards(false);
        atualizarHUD();
        showToast({ type: "info", kicker: "FLASHCARD", title: "Cartão excluído." });
      } catch (err) {
        showToast({ type: "err", kicker: "ERRO", title: "Falha ao excluir cartão", desc: err.message });
      }
    }

    function abrirModalEditarFlashcard(id) {
      const card = flashcardsCache.find(x => x.id === id);
      if (!card) return;
      const mats = obterListaMaterias().map(m => `<option value="${esc(m)}" ${m === card.materia ? "selected" : ""}>${esc(m)}</option>`).join("");
      const topAtual = obterTopicoFlash(card);
      showModal({
        title: "Editar Flashcard",
        bodyHtml: `
          <div style="display:flex; flex-direction:column; gap:10px;">
            <div class="grid-2" style="gap:8px; margin:0;">
              <div class="field"><label for="efMateria">Disciplina</label><select id="efMateria">${mats}</select></div>
              <div class="field"><label for="efTopico">Tópico</label><input type="text" id="efTopico" list="nfTopicosDatalist" value="${esc(topAtual)}" /></div>
            </div>
            <div class="field"><label for="efFrente">Frente</label><input type="text" id="efFrente" value="${esc(card.frente)}" /></div>
            <div class="field"><label for="efVerso">Verso</label><textarea id="efVerso" rows="4">${esc(card.verso)}</textarea></div>
          </div>
        `,
        buttons: [
          { label: "Cancelar" },
          {
            label: "Salvar Alterações", cls: "btn-green", onClick: () => {
              const frente = $("efFrente").value.trim();
              const verso = $("efVerso").value.trim();
              if (!frente || !verso) {
                showToast({ type: "warn", kicker: "VALIDAÇÃO", title: "Preencha frente e verso." });
                return false;
              }
              card.materia = $("efMateria").value || "Geral";
              card.topico = $("efTopico").value.trim() || "Geral";
              card.frente = frente;
              card.verso = verso;
              dbPut("flashcards", card).then(() => {
                recomputarIndiceTopicosFlash();
                atualizarLabelsMateriasFlash();
                atualizarSelectTopicoFlash();
                prepararFilaFlashcards(false);
                showToast({ type: "ok", kicker: "FLASHCARD", title: "Cartão atualizado.", desc: `${card.materia} › ${card.topico}` });
              });
            }
          }
        ]
      });
      atualizarDatalistTopicos("nfTopicosDatalist", $("efMateria").value);
      $("efMateria").addEventListener("change", () => atualizarDatalistTopicos("nfTopicosDatalist", $("efMateria").value));
    }

    function renderizarTabelaDeck(baseList = null) {
      const tbody = $("deckTableBody");
      if (!tbody) return;
      const list = (baseList || filtrarFlashcardsBase()).slice();
      if (!list.length) {
        tbody.innerHTML = `<tr><td colspan="6" class="muted" style="text-align:center;">Nenhum cartão encontrado.</td></tr>`;
        return;
      }
      const grouped = $("deckGroupByTopic") ? $("deckGroupByTopic").checked : true;
      if (grouped) {
        list.sort((a, b) => (a.materia || "").localeCompare(b.materia || "", "pt-BR") || obterTopicoFlash(a).localeCompare(obterTopicoFlash(b), "pt-BR"));
      }
      const rowHtml = (f) => {
        const st = formatarProximaRevisao(f.dueDate);
        const top = obterTopicoFlash(f);
        return `
          <tr>
            <td><span class="tag">${esc(MATERIA_SIGLA[f.materia] || f.materia)}</span></td>
            <td style="max-width:190px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;" title="${esc(top)}"><span class="tag tag-blue" style="font-size:10px; max-width:100%; overflow:hidden; text-overflow:ellipsis;">${esc(top)}</span></td>
            <td style="max-width:300px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;" title="${esc(f.frente)}">${esc(f.frente)}</td>
            <td><span class="tag ${st.cls}" style="font-size:10px;">${esc(st.texto)}</span></td>
            <td class="mono">${(f.ease || 2.5).toFixed(2)}</td>
            <td>
              <div style="display:flex; gap:4px;">
                <button class="btn btn-xs" data-fc-edit="${esc(f.id)}" title="Editar cartão e tópico">Editar</button>
                <button class="btn btn-xs" data-fc-reset="${esc(f.id)}" title="Revisar hoje">Hoje</button>
                <button class="btn btn-xs btn-danger-outline" data-fc-del="${esc(f.id)}">Excluir</button>
              </div>
            </td>
          </tr>
        `;
      };

      if (grouped) {
        const groups = new Map();
        for (let i = 0; i < list.length; i++) {
          const f = list[i];
          const k = chaveTopico(f.materia, obterTopicoFlash(f));
          if (!groups.has(k)) groups.set(k, { mat: f.materia || "Geral", top: obterTopicoFlash(f), items: [] });
          groups.get(k).items.push(f);
        }
        const rows = [];
        groups.forEach(g => {
          rows.push(`<tr class="deck-group-row"><td colspan="6">${esc(g.mat)} <span class="muted">›</span> ${esc(g.top)} <span class="mono muted" style="font-weight:600; font-size:11px; margin-left:6px;">(${g.items.length})</span></td></tr>`);
          g.items.forEach(f => rows.push(rowHtml(f)));
        });
        tbody.innerHTML = rows.join("");
      } else {
        tbody.innerHTML = list.map(rowHtml).join("");
      }

      tbody.querySelectorAll("[data-fc-edit]").forEach(b => b.addEventListener("click", () => abrirModalEditarFlashcard(b.dataset.fcEdit)));
      tbody.querySelectorAll("[data-fc-del]").forEach(b => b.addEventListener("click", () => excluirFlashcard(b.dataset.fcDel)));
      tbody.querySelectorAll("[data-fc-reset]").forEach(b => b.addEventListener("click", async () => {
        const card = flashcardsCache.find(x => x.id === b.dataset.fcReset);
        if (!card) return;
        card.dueDate = Date.now();
        await dbPut("flashcards", card);
        prepararFilaFlashcards(false);
        atualizarHUD();
        showToast({ type: "ok", kicker: "AGENDAMENTO", title: "Cartão reagendado para hoje." });
      }));
    }

    /* =========================================================================
       10. APOSTILAS, LINKS OFICIAIS & LEITOR DE PDFS (COM REVOKEOBJECTURL)
       ========================================================================= */
    function renderizarApostila() {
      if (typeof renderizarApostilaV45 === "function") {
        renderizarApostilaV45();
        return;
      }
      const key = $("selectApostila").value;
      const item = APOSTILAS[key];
      if (!item) return;
      $("printApostilaTitle").textContent = item.titulo;
      $("apostilaBox").innerHTML = item.html;
    }

    function renderizarLinksOficiais() {
      $("officialLinksGrid").innerHTML = LINKS_OFICIAIS.map(l => `
        <a class="ext-link" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">
          <div>
            <div>${esc(l.nome)}</div>
            <small>${esc(l.sub)}</small>
          </div>
          <span style="opacity:0.65;">↗</span>
        </a>
      `).join("");
    }

    function revogarPdfUrlAtual() {
      if (currentPdfBlobUrl) {
        try { URL.revokeObjectURL(currentPdfBlobUrl); } catch (_) {}
        currentPdfBlobUrl = null;
      }
    }

    function fecharPdfViewer() {
      revogarPdfUrlAtual();
      currentPdfId = null;
      $("pdfFrame").removeAttribute("src");
      $("pdfOpenTabLink").removeAttribute("href");
      $("pdfViewerWrap").style.display = "none";
      renderizarListaPdfs();
    }

    async function importarArquivosPdf(fileList) {
      const files = Array.from(fileList || []);
      let ultimoId = null;
      for (const file of files) {
        const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
        if (!isPdf) {
          showToast({ type: "warn", kicker: "ARQUIVO IGNORADO", title: file.name, desc: "Apenas arquivos .PDF são aceitos neste leitor." });
          continue;
        }
        try {
          const buffer = await file.arrayBuffer();
          const doc = {
            id: "pdf-" + Date.now() + "-" + Math.floor(Math.random() * 1000),
            nome: file.name,
            tamanhoBytes: file.size,
            adicionadoEm: Date.now(),
            data: buffer
          };
          await dbPut("pdfs", doc);
          pdfsCache.push(doc);
          ultimoId = doc.id;
          showToast({ type: "ok", kicker: "PDF SALVO", title: file.name, desc: `${formatarBytes(file.size)} armazenado offline.` });
        } catch (err) {
          showToast({ type: "err", kicker: "ERRO AO SALVAR PDF", title: file.name, desc: err.message || "Espaço insuficiente no navegador." });
        }
      }
      renderizarListaPdfs();
      atualizarStatsImportador();
      if (ultimoId) abrirPdfSalvo(ultimoId);
    }

    function renderizarListaPdfs() {
      const wrap = $("listaPdfsSalvos");
      $("pdfCountTag").textContent = `${pdfsCache.length} arquivo${pdfsCache.length === 1 ? "" : "s"}`;
      if (!pdfsCache.length) {
        wrap.innerHTML = `<p class="muted" style="font-size:12px;">Nenhum PDF salvo offline ainda.</p>`;
        return;
      }
      wrap.innerHTML = pdfsCache.map(p => `
        <div class="item-row ${p.id === currentPdfId ? "active" : ""}">
          <div class="item-row-main">
            <div class="item-row-title" title="${esc(p.nome)}">${esc(p.nome)}</div>
            <div class="item-row-sub mono">${formatarBytes(p.tamanhoBytes)} · ${formatarDataHoraBr(p.adicionadoEm)}</div>
          </div>
          <div class="item-row-actions">
            <button class="btn btn-xs" data-pdf-open="${esc(p.id)}">Abrir</button>
            <button class="btn btn-xs" data-pdf-dl="${esc(p.id)}" title="Baixar cópia">Baixar</button>
            <button class="btn btn-xs btn-danger-outline" data-pdf-del="${esc(p.id)}">Excluir</button>
          </div>
        </div>
      `).join("");

      wrap.querySelectorAll("[data-pdf-open]").forEach(b => b.addEventListener("click", () => abrirPdfSalvo(b.dataset.pdfOpen)));
      wrap.querySelectorAll("[data-pdf-dl]").forEach(b => b.addEventListener("click", () => {
        const doc = pdfsCache.find(x => x.id === b.dataset.pdfDl);
        if (!doc) return;
        baixarArquivo(doc.nome, new Blob([doc.data], { type: "application/pdf" }), "application/pdf");
      }));
      wrap.querySelectorAll("[data-pdf-del]").forEach(b => b.addEventListener("click", () => excluirPdfSalvo(b.dataset.pdfDel)));
    }

    function abrirPdfSalvo(id) {
      const doc = pdfsCache.find(p => p.id === id);
      if (!doc) return;
      // Revoga Blob URL anterior antes de criar o novo (evita vazamento de memória)
      revogarPdfUrlAtual();
      const blob = new Blob([doc.data], { type: "application/pdf" });
      currentPdfBlobUrl = URL.createObjectURL(blob);
      currentPdfId = id;
      $("pdfActiveName").textContent = doc.nome;
      $("pdfFrame").src = currentPdfBlobUrl;
      $("pdfOpenTabLink").href = currentPdfBlobUrl;
      $("pdfViewerWrap").style.display = "block";
      renderizarListaPdfs();
    }

    async function excluirPdfSalvo(id) {
      const doc = pdfsCache.find(p => p.id === id);
      if (!doc) return;
      const ok = await showConfirm({
        title: "Excluir PDF salvo?",
        message: `O arquivo "${doc.nome}" (${formatarBytes(doc.tamanhoBytes)}) será removido do armazenamento offline.`,
        confirmLabel: "Excluir",
        danger: true
      });
      if (!ok) return;
      try {
        if (currentPdfId === id) fecharPdfViewer();
        await dbDelete("pdfs", id);
        pdfsCache = pdfsCache.filter(p => p.id !== id);
        renderizarListaPdfs();
        atualizarStatsImportador();
        showToast({ type: "info", kicker: "PDF REMOVIDO", title: doc.nome });
      } catch (err) {
        showToast({ type: "err", kicker: "ERRO", title: "Falha ao excluir PDF", desc: err.message });
      }
    }

    /* =========================================================================
       11. VIDEOAULAS YOUTUBE (EXTRAÇÃO SEGURA DE ID & EXCLUSÃO)
       ========================================================================= */
    function extrairYtId(raw) {
      const str = String(raw || "").trim();
      if (!str) return null;
      if (/^[a-zA-Z0-9_-]{11}$/.test(str)) return str;
      try {
        const candidateUrl = /^https?:\/\//i.test(str) ? str : "https://" + str;
        const u = new URL(candidateUrl);
        const host = u.hostname.replace(/^www\./i, "").toLowerCase();
        let id = null;
        if (host === "youtu.be") {
          id = u.pathname.replace(/^\/+/, "").split("/")[0];
        } else if (host === "youtube.com" || host.endsWith(".youtube.com") || host === "youtube-nocookie.com") {
          if (u.pathname === "/watch") {
            id = u.searchParams.get("v");
          } else {
            const parts = u.pathname.split("/").filter(Boolean);
            if (["shorts", "embed", "live", "v"].includes(parts[0]) && parts[1]) {
              id = parts[1];
            }
          }
        }
        return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
      } catch (_) {
        return null;
      }
    }

    function mostrarErroYt(msg) {
      const el = $("ytErrorAlert");
      if (!msg) { el.classList.remove("show"); el.textContent = ""; return; }
      el.textContent = msg;
      el.classList.add("show");
    }

    function atualizarSelectsFiltroVideos() {
      const elMat = $("ytFiltroMateria");
      const elTop = $("ytFiltroTopico");
      if (!elMat) return;
      const prevMat = elMat.value;
      const countsM = new Map();
      for (let i = 0; i < videosCache.length; i++) {
        const m = videosCache[i].materia || "Geral";
        countsM.set(m, (countsM.get(m) || 0) + 1);
      }
      const materias = obterListaMaterias().filter(m => countsM.has(m) || MATERIAS_PADRAO.includes(m));
      elMat.innerHTML = `<option value="">Todas as Disciplinas (${videosCache.length})</option>` +
        materias.map(m => `<option value="${esc(m)}">${esc(m)} (${countsM.get(m) || 0})</option>`).join("");
      if (prevMat && materias.includes(prevMat)) elMat.value = prevMat;

      if (elTop) {
        const prevTop = elTop.value;
        const matSel = elMat.value;
        const countsT = new Map();
        for (let i = 0; i < videosCache.length; i++) {
          const v = videosCache[i];
          if (matSel && v.materia !== matSel) continue;
          const t = (v.topico || "").trim();
          if (t) countsT.set(t, (countsT.get(t) || 0) + 1);
        }
        const tops = [...countsT.keys()].sort((a, b) => a.localeCompare(b, "pt-BR"));
        elTop.innerHTML = `<option value="">Todos os Tópicos (${tops.length})</option>` +
          tops.map(t => `<option value="${esc(t)}">${esc(t)} (${countsT.get(t)})</option>`).join("");
        elTop.value = (prevTop && countsT.has(prevTop)) ? prevTop : "";
      }
      const bVid = $("badgeTotalVid");
      if (bVid) bVid.textContent = videosCache.length;
    }

    function ordenarVideosCatalogo(arr) {
      const ordem = new Map(MATERIAS_PADRAO.map((m, i) => [m, i]));
      return [...arr].sort((a, b) => {
        const ia = ordem.has(a.materia) ? ordem.get(a.materia) : 99;
        const ib = ordem.has(b.materia) ? ordem.get(b.materia) : 99;
        if (ia !== ib) return ia - ib;
        return String(a.id).localeCompare(String(b.id));
      });
    }

    function renderizarVideos() {
      const filtroMat = $("ytFiltroMateria").value;
      const filtroTop = $("ytFiltroTopico") ? $("ytFiltroTopico").value : "";
      const busca = ($("ytBusca") ? $("ytBusca").value : "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      const soPend = $("ytFiltroPendentes") ? $("ytFiltroPendentes").checked : false;

      const filtrados = videosCache.filter(v => {
        if (filtroMat && v.materia !== filtroMat) return false;
        if (filtroTop && (v.topico || "").trim() !== filtroTop) return false;
        if (soPend && v.concluida) return false;
        if (busca) {
          const hay = `${v.titulo || ""} ${v.materia || ""} ${v.topico || ""} ${v.canal || ""}`
            .toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
          if (!hay.includes(busca)) return false;
        }
        return true;
      });

      const lista = ordenarVideosCatalogo(filtrados);
      $("ytCountLabel").textContent = `${lista.filter(v => v.concluida).length}/${lista.length}`;
      const wrap = $("listaVideos");
      if (!lista.length) {
        wrap.innerHTML = `<div class="empty-state" style="padding:20px;"><strong>Nenhuma aula encontrada</strong><span>Ajuste os filtros acima ou adicione um novo link do YouTube.</span></div>`;
        return;
      }

      const matsPresentes = new Set(lista.map(v => v.materia || "Geral"));
      const agrupar = !filtroMat && matsPresentes.size > 1;
      const matDone = new Map();
      const matTot = new Map();
      if (agrupar) {
        lista.forEach(v => {
          const m = v.materia || "Geral";
          matTot.set(m, (matTot.get(m) || 0) + 1);
          if (v.concluida) matDone.set(m, (matDone.get(m) || 0) + 1);
        });
      }

      let lastMat = null;
      const parts = [];
      for (let i = 0; i < lista.length; i++) {
        const v = lista[i];
        const m = v.materia || "Geral";
        if (agrupar && m !== lastMat) {
          lastMat = m;
          parts.push(`
            <div class="yt-group-hdr">
              <span class="yt-group-left"><span class="yt-group-code">${esc(codigoMateria(m))}</span><span>${esc(m)}</span></span>
              <span class="mono muted">${matDone.get(m) || 0}/${matTot.get(m)}</span>
            </div>
          `);
        }
        const metaBits = [];
        if (v.topico) metaBits.push(`<span style="color:#93C5FD;">${esc(v.topico)}</span>`);
        if (v.canal) metaBits.push(esc(v.canal));
        if (v.duracao) metaBits.push(`<span class="mono">${esc(v.duracao)}</span>`);
        if (!agrupar && !v.topico) metaBits.push(esc(m));
        if (v.concluida) metaBits.push(`<span style="color:var(--green);font-weight:700;">✓ Concluída</span>`);
        parts.push(`
          <div class="item-row ${v.id === videoAtivoId ? "active" : ""}">
            <div class="item-row-main">
              <div class="item-row-title" title="${esc(v.titulo)}">${esc(v.titulo)}</div>
              <div class="item-row-sub">${metaBits.join(" · ") || esc(m)}</div>
            </div>
            <div class="item-row-actions">
              <button class="btn btn-xs" data-yt-play="${esc(v.id)}">Assistir</button>
              <button class="btn btn-xs btn-danger-outline" data-yt-del="${esc(v.id)}">Excluir</button>
            </div>
          </div>
        `);
      }
      wrap.innerHTML = parts.join("");

      wrap.querySelectorAll("[data-yt-play]").forEach(b => b.addEventListener("click", () => selecionarVideo(b.dataset.ytPlay)));
      wrap.querySelectorAll("[data-yt-del]").forEach(b => b.addEventListener("click", () => excluirVideo(b.dataset.ytDel)));
    }

    function selecionarVideo(id) {
      const v = videosCache.find(x => x.id === id);
      const iframe = $("ytIframe");
      const empty = $("ytEmptyState");
      const ext = $("ytExternalLink");
      const btnDone = $("btnConcluirAula");
      const xref = $("ytXrefBar");

      if (!v) {
        videoAtivoId = null;
        $("ytPlayerTitulo").textContent = "Selecione uma aula";
        $("ytPlayerMeta").textContent = "A reprodução do player YouTube requer conexão com a internet.";
        iframe.style.display = "none";
        iframe.removeAttribute("src");
        empty.style.display = "flex";
        ext.style.display = "none";
        if (xref) { xref.style.display = "none"; xref.innerHTML = ""; }
        btnDone.disabled = true;
        renderizarVideos();
        return;
      }

      videoAtivoId = v.id;
      $("ytPlayerTitulo").textContent = v.titulo;
      const meta = [`Disciplina: ${v.materia}`];
      if (v.topico) meta.push(`Tópico: ${v.topico}`);
      if (v.canal) meta.push(`Canal: ${v.canal}`);
      if (v.duracao) meta.push(v.duracao);
      meta.push(v.concluida ? "Aula concluída" : "Em andamento");
      $("ytPlayerMeta").textContent = meta.join(" · ");

      if (activeTab === "videoaulas" && navigator.onLine !== false) {
        const targetSrc = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(v.ytId)}?rel=0`;
        if (iframe.getAttribute("src") !== targetSrc) iframe.src = targetSrc;
        iframe.style.display = "block";
        empty.style.display = "none";
      } else {
        iframe.style.display = "none";
        iframe.removeAttribute("src");
        empty.style.display = "flex";
      }
      ext.href = `https://www.youtube.com/watch?v=${encodeURIComponent(v.ytId)}`;
      ext.style.display = "inline-flex";
      btnDone.disabled = !!v.concluida;
      btnDone.textContent = v.concluida ? "✓ Aula Concluída" : "Marcar Concluída (+40 XP)";

      if (xref) {
        const qCnt = v.topico ? contarQuestoesDoTopico(v.materia, v.topico) : 0;
        const fCnt = v.topico ? contarFlashcardsDoTopico(v.materia, v.topico) : 0;
        const btns = [];
        if (qCnt > 0) btns.push(`<button type="button" class="btn btn-xs" id="btnYtIrQ">Treinar ${qCnt} questões de "${esc(v.topico)}" →</button>`);
        if (fCnt > 0) btns.push(`<button type="button" class="btn btn-xs" id="btnYtIrFc">Flashcards do tópico (${fCnt}) →</button>`);
        if (btns.length) {
          xref.innerHTML = btns.join("");
          xref.style.display = "flex";
          const bq = $("btnYtIrQ");
          if (bq) bq.addEventListener("click", () => abrirQuestoesPorTopico(v.materia, v.topico, false));
          const bf = $("btnYtIrFc");
          if (bf) bf.addEventListener("click", () => abrirFlashcardsPorTopico(v.materia, v.topico, "all"));
        } else {
          xref.style.display = "none";
          xref.innerHTML = "";
        }
      }
      renderizarVideos();
    }

    async function adicionarVideo() {
      mostrarErroYt("");
      const titulo = $("ytTitulo").value.trim();
      const materia = $("ytMateria").value || "Geral";
      const topico = ($("ytTopico") ? $("ytTopico").value : "").trim();
      const rawUrl = $("ytUrl").value.trim();
      if (!titulo) {
        mostrarErroYt("Informe o título da aula.");
        return;
      }
      const ytId = extrairYtId(rawUrl);
      if (!ytId) {
        mostrarErroYt("Link ou ID do YouTube inválido. Formatos aceitos: youtube.com/watch?v=..., youtu.be/..., youtube.com/shorts/..., youtube.com/embed/... ou ID de 11 caracteres.");
        showToast({ type: "err", kicker: "LINK INVÁLIDO", title: "Não foi possível extrair o ID do YouTube." });
        return;
      }
      const novo = { id: "vid-" + Date.now(), titulo, materia, topico, ytId, concluida: false };
      try {
        await dbPut("videos", novo);
        videosCache.push(novo);
        $("ytTitulo").value = "";
        if ($("ytTopico")) $("ytTopico").value = "";
        $("ytUrl").value = "";
        atualizarSelectsFiltroVideos();
        selecionarVideo(novo.id);
        atualizarStatsImportador();
        showToast({ type: "ok", kicker: "AULA ADICIONADA", title: titulo, desc: topico ? `${materia} › ${topico}` : materia });
      } catch (err) {
        mostrarErroYt("Erro ao salvar no banco: " + err.message);
      }
    }

    async function excluirVideo(id) {
      const v = videosCache.find(x => x.id === id);
      if (!v) return;
      const ok = await showConfirm({
        title: "Excluir videoaula?",
        message: `Remover "${v.titulo}" da sua playlist?`,
        confirmLabel: "Excluir",
        danger: true
      });
      if (!ok) return;
      try {
        await dbDelete("videos", id);
        videosCache = videosCache.filter(x => x.id !== id);
        atualizarSelectsFiltroVideos();
        if (videoAtivoId === id) selecionarVideo(ordenarVideosCatalogo(videosCache)[0]?.id || null);
        else renderizarVideos();
        atualizarStatsImportador();
        showToast({ type: "info", kicker: "PLAYLIST", title: "Aula removida." });
      } catch (err) {
        showToast({ type: "err", kicker: "ERRO", title: "Falha ao remover aula", desc: err.message });
      }
    }

    async function concluirVideoAtivo() {
      const v = videosCache.find(x => x.id === videoAtivoId);
      if (!v || v.concluida) return;
      v.concluida = true;
      await dbPut("videos", v);
      estado.diario.videos += 1;
      tocarSomResposta(true);
      showToast({ type: "ok", kicker: "AULA CONCLUÍDA", title: "+40 XP creditados", desc: v.titulo });
      selecionarVideo(v.id);
      ganharXP(40);
    }

    /* =========================================================================
       12. CRONOGRAMA 2.0 (PROGRESSO REAL POR CARREIRA & TAREFAS CUSTOM)
       ========================================================================= */
    const CRONO_MATERIAS_EDITAL = {
      pcsp: [
        { id: "portugues", nome: "Língua Portuguesa", peso: 1.2, aliases: ["portugues", "lingua portuguesa"], chaves: ["portugues"], temas: ["Interpretação e compreensão de texto", "Crase, regência e concordância", "Coesão, pontuação e reescrita"] },
        { id: "penal", nome: "Direito Penal", peso: 1.15, aliases: ["direito penal", "codigo penal", "penal"], chaves: ["direito penal", "codigo penal"], temas: ["Parte Geral e teoria do crime", "Crimes contra a pessoa e o patrimônio", "Crimes contra a Administração Pública"] },
        { id: "processo", nome: "Processo Penal", peso: 1.0, aliases: ["processo penal", "cpp"], chaves: ["processo penal", "cpp"], temas: ["Inquérito policial e ação penal", "Prisão em flagrante e medidas cautelares", "Provas e cadeia de custódia"] },
        { id: "constitucional", nome: "Direito Constitucional", peso: 0.9, aliases: ["direito constitucional", "constitucional"], chaves: ["constitucional"], temas: ["Direitos e garantias fundamentais (art. 5º)", "Remédios constitucionais", "Segurança pública (art. 144)"] },
        { id: "administrativo", nome: "Direito Administrativo", peso: 0.9, aliases: ["direito administrativo", "administrativo"], chaves: ["direito administrativo", "adm publica"], temas: ["Princípios, atos e poderes administrativos", "Agentes públicos e responsabilidade", "Organização e deveres da Administração"] },
        { id: "especial", nome: "Legislação Especial", peso: 0.95, aliases: ["legislacao especial", "leis especiais"], chaves: ["legislacao especial", "abuso de autoridade", "lei 11 343", "maria da penha"], temas: ["Abuso de Autoridade e legislação correlata", "Leis especiais previstas no edital", "Lei seca: conceitos, prazos e exceções"] },
        { id: "informatica", nome: "Informática", peso: 0.75, aliases: ["informatica", "tecnologia da informacao"], chaves: ["informatica"], temas: ["Redes, internet e segurança da informação", "Windows, Office e ferramentas de produtividade", "Segurança digital e proteção de dados"] },
        { id: "rlm", nome: "Raciocínio Lógico", peso: 0.75, aliases: ["raciocinio logico", "rlm"], chaves: ["raciocinio logico", "rlm"], temas: ["Proposições, negações e equivalências", "Tabela-verdade e argumentos", "Porcentagem e problemas lógicos"] }
      ],
      pmsp: [
        { id: "portugues", nome: "Língua Portuguesa", peso: 1.3, aliases: ["portugues", "lingua portuguesa"], chaves: ["portugues"], temas: ["Interpretação e coesão", "Crase, regência e concordância", "Pontuação, classes de palavras e reescrita"] },
        { id: "matematica", nome: "Matemática", peso: 1.2, aliases: ["matematica"], chaves: ["matematica"], temas: ["Porcentagem, razão e regra de três", "MMC, MDC, equações e sistemas", "Geometria, áreas e Teorema de Pitágoras"] },
        { id: "historia", nome: "História", peso: 0.8, aliases: ["historia"], chaves: ["historia"], temas: ["Guerras Mundiais e Era Vargas", "História do Brasil prevista no edital", "Revisão cronológica dos períodos cobrados"] },
        { id: "geografia", nome: "Geografia", peso: 0.8, aliases: ["geografia"], chaves: ["geografia"], temas: ["Relevo, clima e biomas do Brasil", "Geografia física e humana", "Mapas, território e regionalização"] },
        { id: "informatica", nome: "Informática", peso: 0.55, aliases: ["informatica"], chaves: ["informatica"], temas: ["Windows, Office e Google Workspace", "MS Teams e ferramentas digitais", "Segurança da informação"] },
        { id: "atualidades", nome: "Atualidades", peso: 0.65, aliases: ["atualidades"], chaves: ["atualidades"], temas: ["Atualidades do período previsto no edital", "Política nacional, sociedade e geopolítica", "Revisão de fatos relevantes e fontes confiáveis"] },
        { id: "adm_leg_pm", nome: "Administração Pública e Legislação PM-SP", peso: 0.7, aliases: ["administracao publica e legislacao pm sp", "administracao publica", "legislacao pm sp", "ce sp"], chaves: ["adm publica", "administracao publica", "ce sp"], temas: ["CF/88, Constituição Estadual e legislação da PM-SP", "Princípios da Administração e Decreto estadual", "Lei seca e normas previstas no edital"] },
        { id: "redacao", nome: "Redação", peso: 0.8, aliases: ["redacao", "texto dissertativo"], chaves: ["redacao", "dissertativa"], temas: ["Planejamento de tese e repertório", "Desenvolvimento de argumentos e coesão", "Redação cronometrada e revisão final"] }
      ],
      gcm_campinas: [
        { id: "portugues", nome: "Língua Portuguesa", peso: 1.2, aliases: ["portugues", "lingua portuguesa"], chaves: ["portugues"], temas: ["Interpretação, sinônimos e antônimos", "Crase, regência e concordância", "Pontuação, colocação e classes de palavras"] },
        { id: "mat_rlm", nome: "Matemática e Raciocínio Lógico", peso: 0.7, aliases: ["matematica e raciocinio logico", "matematica rlm", "matematica", "raciocinio logico", "rlm"], chaves: ["matematica", "raciocinio logico", "rlm"], temas: ["Porcentagem, razão e regra de três", "Equações, geometria e proporção", "Diagramas, sequências e lógica"] },
        { id: "especificos_gcm", nome: "Conhecimentos Específicos e Legislação GCM", peso: 2.4, aliases: ["conhecimentos especificos e legislacao gcm", "conhecimentos especificos gcm", "especificos gcm", "legislacao especifica gcm"], chaves: ["estatuto das guardas", "susp", "lei 13 022", "codigo penal", "ctb", "eca", "maria da penha", "abuso de autoridade", "impo", "crimes ambientais"], temas: ["Estatuto Geral das Guardas e SUSP", "Código Penal, CPP e leis especiais do Anexo I", "CTB, uso diferenciado da força e Direitos Humanos"] },
        { id: "municipal", nome: "Legislação Municipal", peso: 0.4, aliases: ["legislacao municipal", "lei municipal", "estatuto do servidor de campinas"], chaves: ["legislacao municipal", "lei 1 399", "estatuto do servidor", "decreto 21 019"], temas: ["Estatuto do Servidor de Campinas e artigos do edital", "Decretos municipais previstos no Anexo I", "Lei seca municipal: competências e prazos"] },
        { id: "campinas", nome: "Conhecimentos de Campinas e RMC", peso: 0.55, aliases: ["conhecimentos de campinas e rmc", "campinas", "rmc", "regiao metropolitana de campinas"], chaves: ["campinas", "rmc", "municipios integrantes", "cidades limitrofes"], temas: ["Campinas e RMC: municípios integrantes e limítrofes", "Zonas, distritos e geografia urbana de Campinas", "Principais próprios públicos e referências locais"] }
      ],
      pfprf: [
        { id: "portugues", nome: "Língua Portuguesa", peso: 1.0, aliases: ["portugues", "lingua portuguesa"], chaves: ["portugues"], temas: ["Interpretação, reescrita e coesão", "Sintaxe e pontuação", "Concordância, regência e crase"] },
        { id: "informatica", nome: "Informática", peso: 0.8, aliases: ["informatica"], chaves: ["informatica"], temas: ["Redes, segurança e sistemas", "Internet, dados e proteção da informação", "Ferramentas digitais previstas no edital"] },
        { id: "ctb", nome: "Trânsito (CTB)", peso: 1.2, aliases: ["transito", "ctb", "codigo de transito"], chaves: ["ctb", "transito"], temas: ["Normas de circulação e conduta", "Infrações, penalidades e medidas administrativas", "Crimes de trânsito e competências"] },
        { id: "administrativo", nome: "Direito Administrativo", peso: 1.0, aliases: ["direito administrativo", "administrativo"], chaves: ["direito administrativo", "adm publica"], temas: ["Poderes e atos administrativos", "Princípios, agentes e responsabilidade", "Organização administrativa"] },
        { id: "penal", nome: "Direito Penal", peso: 0.9, aliases: ["direito penal", "codigo penal", "penal"], chaves: ["direito penal", "codigo penal"], temas: ["Teoria do crime e aplicação da lei penal", "Crimes contra a Administração Pública", "Crimes contra pessoa e patrimônio"] },
        { id: "processo", nome: "Processo Penal", peso: 0.9, aliases: ["processo penal", "cpp"], chaves: ["processo penal", "cpp"], temas: ["Inquérito e ação penal", "Prisão em flagrante e prova", "Cadeia de custódia e procedimentos"] },
        { id: "especial", nome: "Legislação Especial", peso: 0.9, aliases: ["legislacao especial", "leis especiais"], chaves: ["legislacao especial", "lei 11 343", "lei 12 850", "abuso de autoridade"], temas: ["Leis de Drogas e Organização Criminosa", "Abuso de Autoridade e leis especiais do edital", "Lei seca e jurisprudência selecionada"] },
        { id: "constitucional", nome: "Direito Constitucional", peso: 0.9, aliases: ["direito constitucional", "constitucional"], chaves: ["constitucional"], temas: ["Direitos fundamentais", "Administração Pública e segurança pública", "Organização do Estado e competências"] },
        { id: "rlm", nome: "Raciocínio Lógico", peso: 0.7, aliases: ["raciocinio logico", "rlm"], chaves: ["raciocinio logico", "rlm"], temas: ["Tabela-verdade e proposições", "Equivalências, negações e argumentos", "Problemas lógicos e análise de dados"] }
      ],
      pp: [
        { id: "lep", nome: "Lei de Execução Penal (LEP)", peso: 1.35, aliases: ["lei de execucao penal", "execucao penal", "lep"], chaves: ["lep", "execucao penal"], temas: ["Objeto, assistência e trabalho do preso", "Direitos, deveres e faltas disciplinares", "Regimes, benefícios e procedimentos da LEP"] },
        { id: "portugues", nome: "Língua Portuguesa", peso: 0.9, aliases: ["portugues", "lingua portuguesa"], chaves: ["portugues"], temas: ["Interpretação e gramática", "Concordância, regência e pontuação", "Coesão e reescrita"] },
        { id: "penal", nome: "Direito Penal", peso: 1.15, aliases: ["direito penal", "codigo penal", "penal"], chaves: ["direito penal", "codigo penal"], temas: ["Penas e teoria do crime", "Crimes contra a Administração Pública", "Crimes hediondos e crimes contra a pessoa"] },
        { id: "processo", nome: "Processo Penal", peso: 0.95, aliases: ["processo penal", "cpp"], chaves: ["processo penal", "cpp"], temas: ["Prisões e liberdade", "Inquérito, prova e ação penal", "Procedimentos e garantias processuais"] },
        { id: "constitucional", nome: "Direito Constitucional", peso: 0.9, aliases: ["direito constitucional", "constitucional"], chaves: ["constitucional"], temas: ["Art. 5º e garantias da pessoa presa", "Direitos fundamentais e segurança pública", "Administração Pública na Constituição"] },
        { id: "especial", nome: "Legislação Especial", peso: 0.9, aliases: ["legislacao especial", "leis especiais"], chaves: ["legislacao especial", "abuso de autoridade", "lei 11 343", "lei 8 072"], temas: ["Abuso de Autoridade e Lei de Drogas", "Crimes hediondos e legislação correlata", "Lei seca prevista no edital"] },
        { id: "administrativo", nome: "Direito Administrativo", peso: 0.75, aliases: ["direito administrativo", "administrativo"], chaves: ["direito administrativo", "adm publica"], temas: ["Regime disciplinar e agentes públicos", "Atos, poderes e princípios", "Responsabilidade administrativa"] },
        { id: "informatica", nome: "Informática", peso: 0.55, aliases: ["informatica"], chaves: ["informatica"], temas: ["Informática básica e segurança", "Sistemas e ferramentas previstas no edital", "Revisão prática de conceitos digitais"] }
      ],
      misto_pmsp_gcm: [
        { id: "portugues", nome: "Língua Portuguesa", peso: 1.2, aliases: ["portugues", "lingua portuguesa"], chaves: ["portugues"], temas: ["Interpretação e coesão", "Crase, regência e concordância", "Pontuação e reescrita"] },
        { id: "mat_rlm", nome: "Matemática e Raciocínio Lógico", peso: 0.95, aliases: ["matematica e raciocinio logico", "matematica rlm", "matematica", "raciocinio logico", "rlm"], chaves: ["matematica", "raciocinio logico", "rlm"], temas: ["Porcentagem, razão e regra de três", "Equações, geometria e proporção", "Negações, diagramas e sequências"] },
        { id: "especificos_gcm", nome: "Conhecimentos Específicos GCM", peso: 1.8, aliases: ["conhecimentos especificos gcm", "especificos gcm", "legislacao especifica gcm"], chaves: ["estatuto das guardas", "susp", "lei 13 022", "codigo penal", "ctb", "eca", "maria da penha", "abuso", "impo", "crimes ambientais"], temas: ["Estatuto das Guardas, SUSP e atuação municipal", "Código Penal, CTB e leis especiais do Anexo I", "Uso diferenciado da força e Direitos Humanos"] },
        { id: "adm_leg_pm", nome: "Administração Pública e Legislação PM-SP", peso: 0.65, aliases: ["administracao publica e legislacao pm sp", "administracao publica", "legislacao pm sp", "ce sp"], chaves: ["adm publica", "administracao publica", "ce sp"], temas: ["CF/88, Constituição Estadual e normas da PM-SP", "Princípios da Administração e decretos estaduais", "Lei seca e legislação institucional"] },
        { id: "humanidades", nome: "História, Geografia e Atualidades (PM-SP)", peso: 0.65, aliases: ["historia geografia e atualidades", "humanidades pm sp", "humanidades", "historia geografia atualidades"], chaves: ["historia", "geografia", "atualidades"], temas: ["História do Brasil, Guerras Mundiais e Era Vargas", "Geografia do Brasil: relevo, clima e biomas", "Atualidades e geopolítica do período do edital"] },
        { id: "informatica", nome: "Informática", peso: 0.4, aliases: ["informatica"], chaves: ["informatica"], temas: ["Windows, Office e segurança da informação", "Google Workspace e ferramentas digitais", "Revisão prática de informática do edital"] },
        { id: "campinas_local", nome: "Campinas, RMC e Legislação Municipal", peso: 0.6, aliases: ["campinas rmc e legislacao municipal", "campinas e rmc", "campinas", "rmc", "legislacao municipal"], chaves: ["campinas", "rmc", "municipal", "lei 1 399"], temas: ["Municípios da RMC e cidades limítrofes", "Zonas, distritos e próprios públicos de Campinas", "Estatuto do Servidor e decretos municipais do edital"] },
        { id: "redacao", nome: "Redação", peso: 0.55, aliases: ["redacao", "texto dissertativo"], chaves: ["redacao", "dissertativa"], temas: ["Planejamento de tese e argumentos", "Coesão, repertório e proposta", "Redação cronometrada no padrão do edital PM-SP"] }
      ],
      misto_policial_sp: [
        { id: "portugues", nome: "Língua Portuguesa", peso: 1.2, aliases: ["portugues", "lingua portuguesa"], chaves: ["portugues"], temas: ["Interpretação, coesão e conjunções", "Crase, regência e concordância", "Pontuação e reescrita"] },
        { id: "mat_rlm", nome: "Matemática e Raciocínio Lógico", peso: 0.8, aliases: ["matematica e raciocinio logico", "matematica rlm", "matematica", "raciocinio logico", "rlm"], chaves: ["matematica", "raciocinio logico", "rlm"], temas: ["Porcentagem e regra de três", "Equações, geometria e diagramas", "Proposições e equivalências"] },
        { id: "penal_process", nome: "Direito Penal e Processo Penal", peso: 1.05, aliases: ["direito penal e processo penal", "penal e processo penal", "penal processo penal"], chaves: ["direito penal", "processo penal", "cpp"], temas: ["Parte Geral e crimes contra pessoa, patrimônio e Administração", "Inquérito policial, flagrante e ação penal", "Cadeia de custódia e prisões"] },
        { id: "const_admin", nome: "Direito Constitucional e Administrativo", peso: 0.95, aliases: ["direito constitucional e administrativo", "constitucional e administrativo", "constitucional administrativo"], chaves: ["constitucional", "administrativo", "adm publica"], temas: ["Art. 5º, remédios e art. 144", "LIMPE, atos, poderes e Constituição Estadual", "Agentes públicos e segurança pública"] },
        { id: "leg_especial", nome: "Legislação Especial e GCM", peso: 1.0, aliases: ["legislacao especial e gcm", "legislacao especial", "leis especiais", "legislacao das guardas"], chaves: ["legislacao especial", "13 022", "abuso de autoridade", "maria da penha", "eca", "drogas", "susp"], temas: ["Estatuto das Guardas, Abuso de Autoridade e Maria da Penha", "Drogas, ECA e legislação especial", "Lei seca: hipóteses, prazos e exceções"] },
        { id: "ctb", nome: "Trânsito (CTB)", peso: 0.75, aliases: ["transito", "ctb", "codigo de transito"], chaves: ["ctb", "transito"], temas: ["Normas de circulação e conduta", "Infrações e penalidades", "Crimes de trânsito"] },
        { id: "informatica", nome: "Informática", peso: 0.45, aliases: ["informatica"], chaves: ["informatica"], temas: ["Windows, Office, Excel e segurança", "Redes e ferramentas digitais", "Revisão de informática prevista nos editais"] },
        { id: "humanidades", nome: "História, Geografia e Atualidades", peso: 0.65, aliases: ["historia geografia e atualidades", "humanidades", "historia geografia atualidades"], chaves: ["historia", "geografia", "atualidades"], temas: ["História do Brasil e do mundo", "Geografia e urbanização", "Atualidades e geopolítica"] },
        { id: "municipal_local", nome: "Legislação Municipal e Conhecimentos Locais", peso: 0.5, aliases: ["legislacao municipal e conhecimentos locais", "legislacao municipal", "conhecimentos locais", "campinas"], chaves: ["municipal", "campinas", "rmc", "lei 1 399"], temas: ["Lei municipal e estatuto do servidor conforme edital-alvo", "Campinas/RMC e referências locais", "Competências e organização municipal"] },
        { id: "redacao", nome: "Redação / Discursiva", peso: 0.4, aliases: ["redacao discursiva", "redacao", "discursiva"], chaves: ["redacao", "discursiva"], temas: ["Planejamento de resposta e tese", "Coesão, fundamentação e conclusão", "Treino cronometrado no formato da prova"] }
      ],
      misto_gcms_pp: [
        { id: "portugues", nome: "Língua Portuguesa", peso: 0.9, aliases: ["portugues", "lingua portuguesa"], chaves: ["portugues"], temas: ["Interpretação, classes e crase", "Concordância, regência e pontuação", "Coesão e reescrita"] },
        { id: "mat_rlm", nome: "Matemática e Raciocínio Lógico", peso: 0.6, aliases: ["matematica e raciocinio logico", "matematica rlm", "matematica", "raciocinio logico", "rlm"], chaves: ["matematica", "raciocinio logico", "rlm"], temas: ["Porcentagem e regra de três", "Diagramas e problemas lógicos", "Equações e geometria básica"] },
        { id: "penal_process", nome: "Direito Penal e Processo Penal", peso: 1.15, aliases: ["direito penal e processo penal", "penal e processo penal", "penal processo penal"], chaves: ["direito penal", "processo penal", "cpp"], temas: ["Crimes contra pessoa, patrimônio e Administração", "Inquérito, flagrante e preventiva", "Penas, ação penal e provas"] },
        { id: "lep", nome: "Lei de Execução Penal (LEP)", peso: 1.1, aliases: ["lei de execucao penal", "execucao penal", "lep"], chaves: ["lep", "execucao penal"], temas: ["Objeto, assistência e trabalho", "Direitos, deveres e faltas", "Regimes e benefícios da LEP"] },
        { id: "leg_gcm", nome: "Legislação GCM e Especial", peso: 1.35, aliases: ["legislacao gcm e especial", "legislacao das guardas", "estatuto das guardas", "legislacao especial gcm"], chaves: ["estatuto das guardas", "13 022", "susp", "abuso", "tortura", "drogas", "eca", "maria da penha"], temas: ["Estatuto das Guardas e SUSP", "Abuso de Autoridade, Tortura e Drogas", "ECA, Maria da Penha e leis do edital"] },
        { id: "const_admin", nome: "Direito Constitucional e Administrativo", peso: 0.8, aliases: ["direito constitucional e administrativo", "constitucional e administrativo", "constitucional administrativo"], chaves: ["constitucional", "administrativo", "adm publica"], temas: ["Art. 5º, garantias e art. 144", "Atos, poderes e princípios administrativos", "Agentes públicos e responsabilidade"] },
        { id: "ctb", nome: "Trânsito (CTB)", peso: 0.65, aliases: ["transito", "ctb", "codigo de transito"], chaves: ["ctb", "transito"], temas: ["Normas de circulação", "Infrações, penalidades e medidas", "Crimes de trânsito"] },
        { id: "municipal_local", nome: "Legislação Municipal e Conhecimentos Locais", peso: 0.45, aliases: ["legislacao municipal e conhecimentos locais", "legislacao municipal", "conhecimentos locais", "campinas"], chaves: ["municipal", "campinas", "lei 1 399", "decreto 21 019"], temas: ["Legislação municipal do edital-alvo", "Estatuto do servidor e decretos locais", "Conhecimentos da cidade ou região do concurso"] },
        { id: "informatica", nome: "Informática", peso: 0.4, aliases: ["informatica"], chaves: ["informatica"], temas: ["Informática básica e segurança", "Sistemas e ferramentas do edital", "Revisão prática de conceitos digitais"] }
      ],
      misto_express_2h: [
        { id: "portugues", nome: "Língua Portuguesa", peso: 1.2, aliases: ["portugues", "lingua portuguesa"], chaves: ["portugues"], temas: ["Interpretação, crase e concordância", "Questões da banca do edital", "Coesão e pontuação"] },
        { id: "mat_rlm", nome: "Matemática e Raciocínio Lógico", peso: 0.9, aliases: ["matematica e raciocinio logico", "matematica rlm", "matematica", "raciocinio logico", "rlm"], chaves: ["matematica", "raciocinio logico", "rlm"], temas: ["Porcentagem e regra de três", "Negações e equivalências", "Equações, diagramas e geometria"] },
        { id: "penal_process", nome: "Direito Penal e Processo Penal", peso: 1.0, aliases: ["direito penal e processo penal", "penal e processo penal", "penal processo penal"], chaves: ["direito penal", "processo penal", "cpp"], temas: ["Direito Penal ou Processo Penal conforme rodízio", "Crimes e teoria do crime", "Inquérito, flagrante e prisões"] },
        { id: "const_admin", nome: "Direito Constitucional e Administrativo", peso: 0.9, aliases: ["direito constitucional e administrativo", "constitucional e administrativo", "constitucional administrativo"], chaves: ["constitucional", "administrativo", "adm publica"], temas: ["Art. 5º, LIMPE e atos administrativos", "Direitos fundamentais e segurança pública", "Agentes públicos e poderes administrativos"] },
        { id: "leg_especial", nome: "Legislação Especial", peso: 1.0, aliases: ["legislacao especial", "leis especiais"], chaves: ["legislacao especial", "abuso", "13 022", "maria da penha", "eca", "drogas"], temas: ["Leis especiais do edital-alvo", "Abuso, GCM, Maria da Penha, ECA ou Drogas", "Lei seca: leitura ativa e revisão de exceções"] },
        { id: "ctb_info", nome: "CTB e Informática", peso: 0.6, aliases: ["ctb e informatica", "transito e informatica", "ctb informatica", "transito informatica"], chaves: ["ctb", "transito", "informatica"], temas: ["CTB ou Informática conforme alternância", "Infrações de trânsito e segurança digital", "Ferramentas do edital e revisão de conceitos"] },
        { id: "edital_especifico", nome: "Matéria Específica do Edital", peso: 0.7, aliases: ["materia especifica do edital", "topico especifico do edital", "topico prioritario do seu edital", "conteudo especifico"], chaves: ["materia especifica", "topico prioritario", "edital alvo"], temas: ["Tópico de maior peso no edital-alvo", "História, Geografia, Campinas ou LEP conforme a carreira", "Revisão do conteúdo específico menos dominado"] },
        { id: "redacao", nome: "Redação / Discursiva", peso: 0.4, aliases: ["redacao discursiva", "redacao", "discursiva"], chaves: ["redacao", "discursiva"], temas: ["Planejamento de tese e argumentos", "Coesão, fundamentação e conclusão", "Prática curta de redação ou resposta discursiva"] }
      ]
    };

    const DIAS_CICLO_CRONOGRAMA = ["Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado", "Domingo"];

    function normalizarTextoCronogramaCharlie(valor) {
      return String(valor || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
    }

    function hashTextoCronograma(valor) {
      let h = 2166136261;
      for (let i = 0; i < String(valor).length; i++) {
        h ^= String(valor).charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      return (h >>> 0).toString(36);
    }

    function obterMateriasDoEditalCronograma(carreiraId) {
      return CRONO_MATERIAS_EDITAL[carreiraId] || CRONO_MATERIAS_EDITAL.pcsp;
    }

    function obterTemaDoEditalCronograma(carreiraId, materia, ocorrencia) {
      const carreira = CARREIRAS_CRONOGRAMA[carreiraId];
      const tarefas = (carreira?.dias || []).flatMap(d => d.tarefas || []);
      const chaves = materia.chaves || [];
      const generica = /^(?:\d+\s*)?(?:questoes?|itens?|simulado|raio\s*x|correcao|flashcards?|revisao|zerar|descanso|treino|ta\s*f|ajuste)/;
      const candidatas = tarefas.filter(t => {
        const norm = normalizarTextoCronogramaCharlie(t);
        return !generica.test(norm) && chaves.some(k => norm.includes(normalizarTextoCronogramaCharlie(k)));
      });
      if (candidatas.length) {
        let tema = candidatas[ocorrencia % candidatas.length].replace(/\s+/g, " ").trim();
        tema = tema.replace(/^\s*\d+\s*(?:h(?:oras?)?|m(?:in)?)(?:\s*\d+\s*(?:min)?)?\s*[—–-]\s*/i, "");
        const doisPontos = tema.indexOf(":");
        if (doisPontos > 0 && doisPontos < 90) {
          const prefixo = normalizarTextoCronogramaCharlie(tema.slice(0, doisPontos));
          if (chaves.some(k => prefixo.includes(normalizarTextoCronogramaCharlie(k)))) tema = tema.slice(doisPontos + 1).trim();
        } else {
          const aliases = [...new Set([materia.nome, ...(materia.aliases || [])].map(normalizarTextoCronogramaCharlie).filter(Boolean))].sort((a, b) => b.length - a.length);
          const temaNorm = normalizarTextoCronogramaCharlie(tema);
          const alias = aliases.find(a => temaNorm === a || temaNorm.startsWith(`${a} `));
          if (alias) {
            let resto = tema.slice(alias.length).trim().replace(/^(?:vunesp|cebraspe)\s*/i, "").replace(/^[:—–-]\s*/, "");
            if (resto.startsWith("(")) {
              const fim = resto.indexOf(")");
              if (fim > 1) {
                const dentro = resto.slice(1, fim).trim();
                if (dentro && !/^\d+\s*(?:q|questoes?)?$/i.test(dentro)) resto = `${dentro}${resto.slice(fim + 1)}`.trim();
              }
            }
            if (resto) tema = resto;
          }
        }
        tema = tema
          .replace(/\s*\(\s*\d+\s*(?:h|hr|hrs|m|min)\s*\)\s*$/i, "")
          .replace(/\s*[,;]?\s*\d+\s*(?:minutos?|mins?|m)\s*$/i, "")
          .replace(/\s+/g, " ").trim();
        return tema || candidatas[ocorrencia % candidatas.length];
      }
      const temas = materia.temas || [];
      return temas.length ? temas[ocorrencia % temas.length] : `Conteúdo previsto em ${carreira?.nome || "seu edital"}`;
    }

    function escolherDiasDeEstudoCronograma(diasSemana) {
      const padroes = {
        1: [0],
        2: [0, 3],
        3: [0, 2, 5],
        4: [0, 1, 3, 5],
        5: [0, 1, 2, 3, 4],
        6: [0, 1, 2, 3, 4, 5],
        7: [0, 1, 2, 3, 4, 5, 6]
      };
      return padroes[Math.max(1, Math.min(7, Number(diasSemana) || 5))] || padroes[5];
    }

    function formatarMinutosCronograma(minutos) {
      const min = Math.max(0, Math.round(Number(minutos) || 0));
      const horas = Math.floor(min / 60);
      const resto = min % 60;
      if (horas && resto) return `${horas}h${String(resto).padStart(2, "0")}`;
      if (horas) return `${horas}h`;
      return `${resto} min`;
    }

    function gerarCronogramaPersonalizado(carreiraId, perfil) {
      const carreira = CARREIRAS_CRONOGRAMA[carreiraId] || CARREIRAS_CRONOGRAMA.pcsp;
      const materias = obterMateriasDoEditalCronograma(carreiraId);
      const diasEstudo = escolherDiasDeEstudoCronograma(perfil.diasPorSemana);
      const minutosDia = Math.max(15, Math.min(720, Number(perfil.minutosPorDia) || 120));
      const exp = Number(perfil.experiencia) || 1;
      const familiaridade = Number(perfil.familiaridade) || 1;
      const tempoPorMateria = Object.fromEntries(materias.map(m => [m.id, 0]));
      const ocorrenciasTema = Object.fromEntries(materias.map(m => [m.id, 0]));
      const dias = DIAS_CICLO_CRONOGRAMA.map((dia, idx) => ({ dia: carreira.dias?.[idx]?.dia || dia, tarefas: [] }));
      const resumo = normalizarTextoCronogramaCharlie(carreira.resumo || "");
      const banca = resumo.includes("cebraspe") ? "itens Certo/Errado" : (resumo.includes("vunesp") ? "questões VUNESP" : "questões do edital");

      diasEstudo.forEach((diaIdx, diaEstudoIdx) => {
        const tarefas = dias[diaIdx].tarefas;
        const introMax = familiaridade === 1 ? 10 : (familiaridade === 2 ? 5 : 0);
        const introMin = diaEstudoIdx === 0 ? Math.min(introMax, Math.max(0, minutosDia - 15)) : 0;
        if (introMin > 0) {
          const texto = familiaridade === 1
            ? `${introMin} min — Ambientação no QGK: abra esta trilha, localize o banco de questões do edital e teste como salvar um erro/anotação.`
            : `${introMin} min — Preparação no QGK: confira a trilha selecionada e deixe questões/flashcards do edital prontos para a sessão.`;
          tarefas.push(texto);
        }

        const disponivel = Math.max(15, minutosDia - introMin);
        const proporcaoQuestoes = exp === 3 ? 0.27 : (exp === 2 ? 0.22 : 0.16);
        const minutosQuestoes = Math.max(5, Math.round(disponivel * proporcaoQuestoes));
        const minutosConteudo = Math.max(10, disponivel - minutosQuestoes);
        const blocos = minutosConteudo < 38 ? 1 : (minutosConteudo < 95 ? 2 : (minutosConteudo < 200 ? 3 : (minutosConteudo < 360 ? 4 : 5)));
        const duracoes = Array.from({ length: blocos }, (_, i) => Math.floor(minutosConteudo / blocos) + (i < (minutosConteudo % blocos) ? 1 : 0));
        const usadasHoje = new Set();

        duracoes.forEach((duracao, blocoIdx) => {
          if (usadasHoje.size >= materias.length) usadasHoje.clear();
          const candidatas = materias.filter(m => !usadasHoje.has(m.id));
          const materia = candidatas.sort((a, b) => {
            const nivelA = Number(perfil.niveis?.[a.id]) || 3;
            const nivelB = Number(perfil.niveis?.[b.id]) || 3;
            const prioridadeA = a.peso * (1 + (5 - nivelA) * 0.13) / (25 + tempoPorMateria[a.id]);
            const prioridadeB = b.peso * (1 + (5 - nivelB) * 0.13) / (25 + tempoPorMateria[b.id]);
            return prioridadeB - prioridadeA;
          })[0] || materias[(diaIdx + blocoIdx) % materias.length];
          usadasHoje.add(materia.id);
          tempoPorMateria[materia.id] += duracao;
          const nivel = Math.max(1, Math.min(5, Number(perfil.niveis?.[materia.id]) || 3));
          const tema = obterTemaDoEditalCronograma(carreiraId, materia, ocorrenciasTema[materia.id]++);
          let metodo;
          if (nivel <= 2) metodo = "base teórica curta + exemplo guiado";
          else if (exp === 1) metodo = "revisão de fundamentos + questões graduais";
          else if (nivel === 3 || exp === 2) metodo = "recordação ativa + questões graduais";
          else metodo = "questões cronometradas + análise dos erros";
          tarefas.push(`${duracao} min — ${materia.nome}: ${metodo} — ${tema}.`);
        });

        const ultimaSessao = diaEstudoIdx === diasEstudo.length - 1;
        const qtdQuestoes = Math.max(4, Math.round(minutosQuestoes / (exp === 1 ? 3 : 2.4)));
        const tarefaQuestoes = ultimaSessao && diasEstudo.length >= 4 && minutosDia >= 90
          ? `${minutosQuestoes} min — Mini-simulado de ${qtdQuestoes} ${banca} + correção dos erros do edital ${carreira.curto || carreira.nome}.`
          : `${minutosQuestoes} min — ${qtdQuestoes} ${banca} do edital ${carreira.curto || carreira.nome} + corrigir e registrar os erros.`;
        tarefas.push(tarefaQuestoes);
      });

      dias.forEach((dia, idx) => {
        if (!diasEstudo.includes(idx)) dia.tarefas.push("Descanso programado — sem carga de estudo; retome o ciclo no próximo dia disponível.");
      });

      return {
        geradoEm: new Date().toISOString(),
        carreiraId,
        minutosPorDia: minutosDia,
        diasPorSemana: diasEstudo.length,
        horasPorSemana: Math.round((minutosDia * diasEstudo.length / 60) * 10) / 10,
        perfil: { familiaridade, experiencia: exp, minutosPorDia: minutosDia, diasPorSemana: diasEstudo.length, niveis: { ...(perfil.niveis || {}) } },
        dias
      };
    }

    function obterTarefasDoDia(carreiraId, dIdx) {
      const plano = estado.cronogramaPlanos && estado.cronogramaPlanos[carreiraId];
      const diaPlano = Array.isArray(plano?.dias) ? plano.dias[dIdx] : null;
      const textosPlano = Array.isArray(diaPlano?.tarefas) ? diaPlano.tarefas : null;
      const textos = textosPlano || CARREIRAS_CRONOGRAMA[carreiraId]?.dias[dIdx]?.tarefas || [];
      const base = textos.map((item, tIdx) => {
        const texto = typeof item === "string" ? item : String(item?.texto || "");
        const id = textosPlano ? `auto_${dIdx}_${tIdx}_${hashTextoCronograma(texto)}` : `base_${dIdx}_${tIdx}`;
        return { id, texto, custom: false };
      });
      const custom = estado.cronogramaCustom[`${carreiraId}__${dIdx}`] || [];
      return [...base, ...custom.map(c => ({ ...c, custom: true }))];
    }

    function calcularProgressoCarreira(carreiraId) {
      const c = CARREIRAS_CRONOGRAMA[carreiraId];
      if (!c) return { done: 0, total: 0, pct: 0 };
      let done = 0, total = 0;
      c.dias.forEach((_, dIdx) => {
        const tarefas = obterTarefasDoDia(carreiraId, dIdx);
        tarefas.forEach(t => {
          total += 1;
          if (estado.cronogramaCheck[`${carreiraId}__${t.id}`]) done += 1;
        });
      });
      return { done, total, pct: total ? Math.round((done / total) * 100) : 0 };
    }

    function renderizarCronograma() {
      const carreiraId = estado.carreiraAtiva in CARREIRAS_CRONOGRAMA ? estado.carreiraAtiva : "pcsp";
      $("selectCarreira").value = carreiraId;
      const carreira = CARREIRAS_CRONOGRAMA[carreiraId];
      const planoPersonalizado = estado.cronogramaPlanos && estado.cronogramaPlanos[carreiraId];
      const prog = calcularProgressoCarreira(carreiraId);

      $("carreiraAtivaLabel").textContent = carreira.nome;
      const tipoBadge = $("carreiraTipoBadge");
      if (tipoBadge) tipoBadge.style.display = carreira.tipo === "misto" ? "inline-flex" : "none";
      const infoMeta = $("carreiraInfoMeta");
      if (infoMeta) {
        const baseMeta = carreira.resumo || "";
        const seloPlano = planoPersonalizado
          ? ` · Charlie personalizado: ${planoPersonalizado.diasPorSemana || 5} dias/semana · ${formatarMinutosCronograma(planoPersonalizado.minutosPorDia || 120)}/dia`
          : "";
        infoMeta.textContent = `${baseMeta}${seloPlano}`;
      }
      $("cronogramaResumo").textContent = `${prog.done} de ${prog.total} metas concluídas`;
      $("cronogramaPct").textContent = `${prog.pct}%`;
      $("cronogramaBar").style.width = `${prog.pct}%`;
      $("cronogramaBar").className = `progress-fill ${prog.pct === 100 ? "green" : ""}`;

      const entries = Object.entries(CARREIRAS_CRONOGRAMA);
      const espec = entries.filter(([, o]) => o.tipo !== "misto");
      const mistos = entries.filter(([, o]) => o.tipo === "misto");
      const pill = ([id, obj]) => {
        const p = calcularProgressoCarreira(id);
        const lbl = obj.curto || obj.nome.split(" (")[0];
        return `<button class="btn btn-xs ${id === carreiraId ? "btn-red" : ""}" data-sw-career="${id}">${esc(lbl)}: <span class="mono">${p.pct}%</span></button>`;
      };
      $("cronogramaAllCareers").innerHTML =
        `<div class="crono-pill-row"><span class="crono-pill-lbl">Carreiras</span>${espec.map(pill).join("")}</div>` +
        (mistos.length ? `<div class="crono-pill-row"><span class="crono-pill-lbl">Mistos</span>${mistos.map(pill).join("")}</div>` : "");
      $("cronogramaAllCareers").querySelectorAll("[data-sw-career]").forEach(b => {
        b.addEventListener("click", () => {
          estado.carreiraAtiva = b.dataset.swCareer;
          salvarEstadoLocal();
          renderizarCronograma();
        });
      });

      $("cronogramaGrid").innerHTML = carreira.dias.map((d, dIdx) => {
        const tarefas = obterTarefasDoDia(carreiraId, dIdx);
        const doneDia = tarefas.filter(t => estado.cronogramaCheck[`${carreiraId}__${t.id}`]).length;
        const completo = tarefas.length > 0 && doneDia === tarefas.length;
        return `
          <div class="day-card ${completo ? "complete" : ""}">
            <div class="day-head">
              <span class="day-name" style="color:${completo ? "var(--green)" : "var(--red-bright)"};">${esc(d.dia)}</span>
              <span class="tag mono ${completo ? "tag-green" : ""}" style="font-size:10px;">${doneDia}/${tarefas.length}</span>
            </div>
            <div style="display:flex;flex-direction:column;gap:3px;">
              ${tarefas.map(t => {
                const key = `${carreiraId}__${t.id}`;
                const checked = !!estado.cronogramaCheck[key];
                return `
                  <label class="task-label ${checked ? "checked" : ""}">
                    <input type="checkbox" data-crono-key="${esc(key)}" ${checked ? "checked" : ""} />
                    <span style="flex:1;">${esc(t.texto)}</span>
                    ${t.custom ? `<button type="button" class="btn btn-xs btn-ghost" data-crono-del="${dIdx}::${esc(t.id)}" title="Remover tarefa" style="padding:0 4px;">✕</button>` : ""}
                  </label>
                `;
              }).join("")}
            </div>
          </div>
        `;
      }).join("");

      $("cronogramaGrid").querySelectorAll("[data-crono-key]").forEach(chk => {
        chk.addEventListener("change", () => {
          const key = chk.dataset.cronoKey;
          const marcado = chk.checked;
          if (marcado) {
            estado.cronogramaCheck[key] = true;
            if (!estado.cronogramaXpGanho[key]) {
              estado.cronogramaXpGanho[key] = true;
              ganharXP(15);
            } else {
              salvarEstadoLocal();
            }
          } else {
            delete estado.cronogramaCheck[key];
            salvarEstadoLocal();
          }
          renderizarCronograma();
        });
      });

      $("cronogramaGrid").querySelectorAll("[data-crono-del]").forEach(btn => {
        btn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          const [dIdx, tId] = btn.dataset.cronoDel.split("::");
          const cKey = `${carreiraId}__${dIdx}`;
          estado.cronogramaCustom[cKey] = (estado.cronogramaCustom[cKey] || []).filter(x => x.id !== tId);
          delete estado.cronogramaCheck[`${carreiraId}__${tId}`];
          salvarEstadoLocal();
          renderizarCronograma();
        });
      });
    }

    function abrirModalNovaTarefaCrono() {
      const carreiraId = estado.carreiraAtiva;
      const diasOpts = CARREIRAS_CRONOGRAMA[carreiraId].dias.map((d, i) => `<option value="${i}">${esc(d.dia)}</option>`).join("");
      showModal({
        title: "Adicionar Tarefa ao Cronograma",
        bodyHtml: `
          <div style="display:flex;flex-direction:column;gap:10px;">
            <div class="field"><label>Dia da Semana</label><select id="ntDia">${diasOpts}</select></div>
            <div class="field"><label>Descrição da Meta</label><input type="text" id="ntTexto" placeholder="Ex: Ler Súmulas 1 a 15 do STF (25m)" /></div>
          </div>
        `,
        buttons: [
          { label: "Cancelar" },
          {
            label: "Adicionar", cls: "btn-red", onClick: () => {
              const texto = $("ntTexto").value.trim();
              if (!texto) { showToast({ type: "warn", kicker: "CAMPO OBRIGATÓRIO", title: "Descreva a tarefa." }); return false; }
              const dIdx = $("ntDia").value;
              const cKey = `${carreiraId}__${dIdx}`;
              if (!estado.cronogramaCustom[cKey]) estado.cronogramaCustom[cKey] = [];
              estado.cronogramaCustom[cKey].push({ id: "cus_" + Date.now(), texto });
              salvarEstadoLocal();
              renderizarCronograma();
              showToast({ type: "ok", kicker: "CRONOGRAMA", title: "Tarefa adicionada." });
            }
          }
        ]
      });
    }

    async function resetarSemanaCronograma() {
      const carreiraId = estado.carreiraAtiva;
      const nome = CARREIRAS_CRONOGRAMA[carreiraId].nome;
      const ok = await showConfirm({
        title: "Resetar semana desta carreira?",
        message: `Todas as marcações da trilha "${nome}" serão desmarcadas para iniciar um novo ciclo semanal.`,
        confirmLabel: "Resetar Semana",
        danger: false
      });
      if (!ok) return;
      const pref = `${carreiraId}__`;
      Object.keys(estado.cronogramaCheck).forEach(k => { if (k.startsWith(pref)) delete estado.cronogramaCheck[k]; });
      Object.keys(estado.cronogramaXpGanho).forEach(k => { if (k.startsWith(pref)) delete estado.cronogramaXpGanho[k]; });
      salvarEstadoLocal();
      renderizarCronograma();
      showToast({ type: "info", kicker: "CRONOGRAMA", title: "Novo ciclo semanal pronto." });
    }

    /* =========================================================================
       13. IMPORTADOR EM MASSA (JSON / CSV EM CHUNKS) & BACKUP
       ========================================================================= */
    function parseCSV(text) {
      const clean = String(text || "").replace(/^\uFEFF/, "");
      const firstLine = (clean.split(/\r?\n/).find(l => l.trim().length > 0)) || "";
      let semi = 0, comma = 0, inQ = false;
      for (const ch of firstLine) {
        if (ch === '"') inQ = !inQ;
        else if (!inQ && ch === ";") semi++;
        else if (!inQ && ch === ",") comma++;
      }
      const delim = semi > comma ? ";" : ",";

      const rows = [];
      let row = [], field = "";
      inQ = false;
      for (let i = 0; i < clean.length; i++) {
        const ch = clean[i];
        const next = clean[i + 1];
        if (inQ) {
          if (ch === '"' && next === '"') { field += '"'; i++; }
          else if (ch === '"') inQ = false;
          else field += ch;
        } else {
          if (ch === '"') inQ = true;
          else if (ch === delim) { row.push(field); field = ""; }
          else if (ch === "\r" && next === "\n") { row.push(field); rows.push(row); row = []; field = ""; i++; }
          else if (ch === "\n" || ch === "\r") { row.push(field); rows.push(row); row = []; field = ""; }
          else field += ch;
        }
      }
      if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
      const nonEmpty = rows.filter(r => r.some(c => c.trim() !== ""));
      if (nonEmpty.length < 2) return [];
      const headers = nonEmpty[0].map(h => h.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, ""));
      return nonEmpty.slice(1).map(cols => {
        const obj = {};
        headers.forEach((h, idx) => { obj[h] = (cols[idx] ?? "").trim(); });
        return obj;
      });
    }

    function normalizarCorreta(val, isCE) {
      if (typeof val === "number" && Number.isInteger(val)) return val;
      const s = String(val ?? "").trim().toUpperCase();
      if (!s) return -1;
      if (/^\d+$/.test(s)) return parseInt(s, 10);
      if (isCE) {
        if (s === "C" || s === "CERTO" || s === "V" || s === "TRUE") return 0;
        if (s === "E" || s === "ERRADO" || s === "F" || s === "FALSE") return 1;
      }
      const idx = ["A", "B", "C", "D", "E"].indexOf(s[0]);
      return idx;
    }

    function validarENormalizarQuestao(raw, idx, seedTs) {
      if (!raw || typeof raw !== "object") return { erro: `Linha ${idx + 1}: objeto inválido.` };
      const enunciado = String(raw.enunciado || raw.pergunta || "").trim();
      if (!enunciado) return { erro: `Linha ${idx + 1}: enunciado vazio.` };

      let tipo = String(raw.tipo || "").trim().toLowerCase();
      let alternativas = [];
      if (Array.isArray(raw.alternativas)) {
        alternativas = raw.alternativas.map(x => String(x || "").trim()).filter(Boolean);
      } else if (typeof raw.alternativas === "string" && raw.alternativas.trim()) {
        try {
          const parsed = JSON.parse(raw.alternativas);
          if (Array.isArray(parsed)) alternativas = parsed.map(x => String(x || "").trim()).filter(Boolean);
        } catch (_) {
          alternativas = raw.alternativas.split("|").map(x => x.trim()).filter(Boolean);
        }
      } else {
        alternativas = [raw.a, raw.b, raw.c, raw.d, raw.e].map(x => String(x || "").trim()).filter(Boolean);
      }

      if (!tipo) tipo = alternativas.length === 2 ? "ce" : "me";
      if (tipo !== "ce" && tipo !== "me") tipo = "me";
      if (tipo === "ce" && alternativas.length === 0) alternativas = ["Certo", "Errado"];
      if (alternativas.length < 2) return { erro: `Linha ${idx + 1}: mínimo de 2 alternativas.` };
      if (alternativas.length > 5) alternativas = alternativas.slice(0, 5);

      const correta = normalizarCorreta(raw.correta ?? raw.gabarito, tipo === "ce");
      if (correta < 0 || correta >= alternativas.length) {
        return { erro: `Linha ${idx + 1}: gabarito inválido ("${raw.correta ?? raw.gabarito ?? ""}").` };
      }

      const rawStatus = raw.status || raw.ultimoStatus || "nao_resolvida";
      const status = ["nao_resolvida", "acertada", "errada"].includes(rawStatus) ? rawStatus : "nao_resolvida";

      const item = {
        id: String(raw.id || `imp-${seedTs}-${idx}`).trim(),
        banca: String(raw.banca || "VUNESP").trim().toUpperCase(),
        tipo,
        materia: String(raw.materia || raw.disciplina || "Geral").trim(),
        assunto: String(raw.assunto || "Assunto Geral").trim(),
        enunciado,
        alternativas,
        correta,
        comentario: String(raw.comentario || raw.explicacao || "").trim(),
        status
      };
      const anoNum = parseInt(String(raw.ano ?? "").trim(), 10);
      if (Number.isInteger(anoNum) && anoNum >= 1900 && anoNum <= 2100) item.ano = anoNum;
      if (raw.concurso) item.concurso = String(raw.concurso).trim();
      if (raw.orgao) item.orgao = String(raw.orgao).trim();
      if (raw.cargo) item.cargo = String(raw.cargo).trim();
      if (raw.prova) item.prova = String(raw.prova).trim();
      return { item };
    }

    async function executarImportacao(texto, formatoHint = "auto") {
      if (importEmAndamento) return;
      const alertEl = $("importResultAlert");
      alertEl.className = "inline-alert";
      alertEl.textContent = "";

      const trimmed = String(texto || "").replace(/^\uFEFF/, "").trim();
      if (!trimmed) {
        alertEl.className = "inline-alert err show";
        alertEl.textContent = "Nenhum conteúdo fornecido para importação.";
        return;
      }

      let formato = formatoHint;
      if (formato === "auto") {
        formato = (trimmed.startsWith("[") || trimmed.startsWith("{")) ? "json" : "csv";
      }

      let registros = [];
      try {
        if (formato === "json") {
          const parsed = JSON.parse(trimmed);
          registros = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.questoes) ? parsed.questoes : []);
        } else {
          registros = parseCSV(trimmed);
        }
      } catch (err) {
        alertEl.className = "inline-alert err show";
        alertEl.textContent = `Erro ao interpretar ${formato.toUpperCase()}: ${err.message}`;
        return;
      }

      if (!registros.length) {
        alertEl.className = "inline-alert err show";
        alertEl.textContent = "Nenhuma questão encontrada no arquivo/texto informado.";
        return;
      }

      importEmAndamento = true;
      importAbortFlag = false;
      const chunkSize = Math.max(25, parseInt($("importChunkSize").value, 10) || 250);
      const total = registros.length;
      const totalLotes = Math.ceil(total / chunkSize);
      const seedTs = Date.now();
      const inicio = performance.now();

      $("importProgressWrap").style.display = "block";
      $("btnCancelarImport").style.display = "inline-flex";
      $("btnImportarTexto").disabled = true;

      let validas = 0;
      const erros = [];

      for (let i = 0; i < total; i += chunkSize) {
        if (importAbortFlag) break;
        const slice = registros.slice(i, i + chunkSize);
        const batch = [];
        for (let j = 0; j < slice.length; j++) {
          const res = validarENormalizarQuestao(slice[j], i + j, seedTs);
          if (res.erro) erros.push(res.erro);
          else batch.push(res.item);
        }
        if (batch.length) {
          try {
            await dbBulkPut("questoes", batch);
            validas += batch.length;
          } catch (err) {
            erros.push(`Lote ${Math.floor(i / chunkSize) + 1}: ${err.message}`);
          }
        }
        const processadas = Math.min(total, i + slice.length);
        const pct = Math.round((processadas / total) * 100);
        const seg = ((performance.now() - inicio) / 1000).toFixed(2);
        $("importProgressMsg").textContent = `Gravando lote ${Math.floor(i / chunkSize) + 1} de ${totalLotes} (${formato.toUpperCase()})...`;
        $("importProgressPct").textContent = `${pct}%`;
        $("importProgressBar").style.width = `${pct}%`;
        $("importProgressMeta").textContent = `${processadas}/${total} processadas · ${validas} válidas · ${erros.length} ignoradas · ${seg}s`;

        // Libera a thread principal para manter a interface responsiva
        await new Promise(r => setTimeout(r, 0));
      }

      importEmAndamento = false;
      $("btnCancelarImport").style.display = "none";
      $("btnImportarTexto").disabled = false;

      questoesCache = montarQuestoesCache(await dbGetAll("questoes"));
      recomputarStatsQuestoes();
      popularSelectsDinamicos(true);
      aplicarFiltrosQuestoes();
      atualizarHUD();

      const segFinal = ((performance.now() - inicio) / 1000).toFixed(2);
      const statusCls = importAbortFlag ? "warn" : (erros.length && validas === 0 ? "err" : "ok");
      const previewErros = erros.slice(0, 8).map(e => `• ${esc(e)}`).join("<br>");
      alertEl.className = `inline-alert ${statusCls} show`;
      alertEl.innerHTML = `
        <strong>${importAbortFlag ? "Importação cancelada" : "Importação concluída"} em ${segFinal}s:</strong>
        ${validas} questão(ões) gravada(s) no IndexedDB · ${erros.length} linha(s) inválida(s) ignorada(s).
        ${previewErros ? `<div style="margin-top:6px;font-size:11.5px;opacity:0.9;">${previewErros}${erros.length > 8 ? `<br>... e mais ${erros.length - 8} aviso(s).` : ""}</div>` : ""}
      `;
      if (validas > 0) showToast({ type: "ok", kicker: "IMPORTAÇÃO", title: `${validas} questões importadas!` });
    }

    function atualizarStatsImportador() {
      const grid = $("dbStatsGrid");
      const tbody = $("dbDistBody");
      if (!grid || !tbody) return;
      const pdfBytes = pdfsCache.reduce((acc, p) => acc + (p.tamanhoBytes || 0), 0);
      grid.innerHTML = `
        <div class="kpi-card accent-red"><div class="kpi-label">Questões</div><div class="kpi-val">${questoesCache.length.toLocaleString("pt-BR")}</div><div class="kpi-foot">${questoesComentadasTotal} coment. · Delta-IDB</div></div>
        <div class="kpi-card accent-gold"><div class="kpi-label">Flashcards</div><div class="kpi-val">${flashcardsCache.length}</div><div class="kpi-foot">Store flashcards</div></div>
        <div class="kpi-card accent-blue"><div class="kpi-label">Anotações</div><div class="kpi-val">${anotacoesMap.size}</div><div class="kpi-foot">Store anotacoes</div></div>
        <div class="kpi-card accent-green"><div class="kpi-label">PDFs Locais</div><div class="kpi-val">${pdfsCache.length}</div><div class="kpi-foot">${formatarBytes(pdfBytes)}</div></div>
        <div class="kpi-card"><div class="kpi-label">Videoaulas</div><div class="kpi-val">${videosCache.length}</div><div class="kpi-foot">${usingMemoryDB ? "Memória" : "IndexedDB"}</div></div>
      `;

      const materias = obterListaMaterias();
      tbody.innerHTML = materias.map(m => {
        const st = questoesStatsByMat.get(m) || { total: 0, vunesp: 0, respondidas: 0 };
        return `<tr><td><strong>${esc(m)}</strong></td><td class="mono">${st.total.toLocaleString("pt-BR")}</td><td class="mono">${st.vunesp}</td><td class="mono">${st.respondidas}</td></tr>`;
      }).join("");
    }

    /* =========================================================================
       14. CHARLIE I.A. — MENTOR TÁTICO BASEADO EM DADOS REAIS
       ========================================================================= */
    function criarOpcaoCharlieCronograma(rotulo, resposta) {
      return `<button type="button" class="chip" data-charlie-answer="${esc(resposta)}">${esc(rotulo)}</button>`;
    }

    function criarGrupoOpcoesCharlieCronograma(opcoes) {
      return `<div role="group" style="display:flex;flex-wrap:wrap;gap:5px;margin-top:8px;">${opcoes.map(o => criarOpcaoCharlieCronograma(o.rotulo, o.resposta)).join("")}</div>`;
    }

    function obterPerguntaAvaliacaoCronograma(flow) {
      const carreira = CARREIRAS_CRONOGRAMA[flow?.carreiraId] || CARREIRAS_CRONOGRAMA.pcsp;
      const cabecalho = `<strong>Avaliação do cronograma · ${esc(carreira.nome)}</strong><br>`;
      const cancelar = criarGrupoOpcoesCharlieCronograma([{ rotulo: "Cancelar avaliação", resposta: "cancelar" }]);

      if (flow.step === "familiaridade") {
        return `${cabecalho}<strong>1/4 — Familiaridade com o QGK</strong><br>Você já conhece este app/site?` +
          criarGrupoOpcoesCharlieCronograma([
            { rotulo: "1 · Estou começando agora", resposta: "1 · Estou começando agora" },
            { rotulo: "2 · Já explorei algumas funções", resposta: "2 · Já explorei algumas funções" },
            { rotulo: "3 · Uso o QGK com frequência", resposta: "3 · Uso o QGK com frequência" }
          ]) + cancelar;
      }

      if (flow.step === "experiencia") {
        return `${cabecalho}<strong>2/4 — Experiência de estudo</strong><br>Como foi sua trajetória de preparação até aqui?` +
          criarGrupoOpcoesCharlieCronograma([
            { rotulo: "1 · Começando ou retomando do zero", resposta: "1 · Começando ou retomando do zero" },
            { rotulo: "2 · Já estudei, mas minha rotina é irregular", resposta: "2 · Já estudei, mas minha rotina é irregular" },
            { rotulo: "3 · Estudo com regularidade / já fiz concursos", resposta: "3 · Estudo com regularidade e já tenho experiência" }
          ]) + cancelar;
      }

      if (flow.step === "tempo") {
        const opcoes = flow.esperandoTempoLivre ? [] : [
          { rotulo: "1h/dia · 5 dias", resposta: "1 hora por dia, 5 dias por semana" },
          { rotulo: "2h/dia · 5 dias", resposta: "2 horas por dia, 5 dias por semana" },
          { rotulo: "3h/dia · 6 dias", resposta: "3 horas por dia, 6 dias por semana" },
          { rotulo: "Informar outro tempo", resposta: "informar outro tempo" }
        ];
        return `${cabecalho}<strong>3/4 — Tempo disponível</strong><br>${flow.esperandoTempoLivre ? "Digite sua disponibilidade (ex.: <em>1h30 por dia, 5 dias por semana</em> ou <em>10 horas por semana, 4 dias</em>)." : "Quanto tempo você consegue estudar? Escolha uma opção ou informe horas por dia e dias por semana. Também aceito carga semanal total."}` +
          (opcoes.length ? criarGrupoOpcoesCharlieCronograma(opcoes) : "") + cancelar;
      }

      if (flow.step === "materias") {
        const materias = obterMateriasDoEditalCronograma(flow.carreiraId);
        const niveis = flow.niveis || {};
        const lista = materias.map((m, i) => `<li>${esc(m.nome)}${niveis[m.id] ? ` — ${niveis[m.id]}/5 ✓` : " — pendente"}</li>`).join("");
        return `${cabecalho}<strong>4/4 — Nível nas matérias do edital</strong><br>Classifique cada matéria: <strong>1</strong> = ainda não estudei · <strong>2</strong> = básico · <strong>3</strong> = intermediário · <strong>4</strong> = bom · <strong>5</strong> = forte.<ol style="margin:6px 0 6px 18px;padding:0;">${lista}</ol>Responda em uma linha (ex.: <em>Português 2; Matemática 3; Direito Penal 1</em>), ou envie os níveis na ordem acima separados por vírgulas. <em>“Todas 3”</em> aplica o mesmo nível a todas; use 1 se ainda não conhece uma matéria.` + cancelar;
      }

      return `${cabecalho}A avaliação está pronta para continuar. Digite <em>personalizar cronograma</em> para recomeçar.`;
    }

    function interpretarNivelGeralCronograma(texto) {
      const norm = normalizarTextoCronogramaCharlie(texto);
      const nums = norm.match(/\b[1-5]\b/g) || [];
      if (nums.length === 1 && (/\btodas?\b|\btodos\b/.test(norm) || /^\s*[1-5]\s*$/.test(String(texto || "")))) return Number(nums[0]);
      if (/^(?:nao sei|nao sei nenhuma|nenhuma|nao estudei nenhuma|ainda nao estudei)(?: materia| materias| disciplina| disciplinas)?$/.test(norm)) return 1;
      return null;
    }

    function lerNivelDepoisDoAliasCronograma(textoNorm, alias, materiaId) {
      let pos = 0;
      while ((pos = textoNorm.indexOf(alias, pos)) >= 0) {
        const antes = textoNorm.slice(0, pos).trimEnd();
        const aliasEhPenalGenerico = alias === "penal" && /(?:^|\s)processo$/.test(antes);
        const depois = textoNorm.slice(pos + alias.length, pos + alias.length + 40);
        pos += alias.length;
        if (aliasEhPenalGenerico) continue;
        const numerico = depois.match(/^\s*(?:nivel\s*)?[:=\-]?\s*([1-5])\b/);
        if (numerico) return Number(numerico[1]);
        const verbal = depois.match(/^\s*[:=\-]?\s*(?:nivel\s*)?(fraco|iniciante|basico|intermediario|medio|bom|forte|avancado)\b/);
        if (verbal) {
          const nivelPorTexto = { fraco: 1, iniciante: 1, basico: 2, medio: 3, intermediario: 3, bom: 4, forte: 5, avancado: 5 };
          return nivelPorTexto[verbal[1]];
        }
      }
      return null;
    }

    function interpretarNiveisCronograma(texto, materias, atuais = {}) {
      const raw = String(texto || "").trim();
      const norm = normalizarTextoCronogramaCharlie(raw);
      const result = { ...(atuais || {}) };
      const nivelGeral = interpretarNivelGeralCronograma(raw);
      if (nivelGeral !== null) {
        materias.forEach(m => { result[m.id] = nivelGeral; });
        return { niveis: result, aplicados: materias.length };
      }

      const listaNumerica = raw.match(/^\s*[1-5](?:\s*[,;|/]\s*[1-5])+\s*$/);
      if (listaNumerica) {
        const valores = raw.split(/[,;|/]/).map(v => Number(v.trim()));
        if (valores.length === materias.length) {
          materias.forEach((m, i) => { result[m.id] = valores[i]; });
          return { niveis: result, aplicados: materias.length };
        }
      }

      let aplicados = 0;
      materias.forEach(m => {
        const aliases = [...new Set([m.nome, ...(m.aliases || [])].map(normalizarTextoCronogramaCharlie).filter(Boolean))]
          .sort((a, b) => b.length - a.length);
        let nivel = null;
        for (const alias of aliases) {
          nivel = lerNivelDepoisDoAliasCronograma(norm, alias, m.id);
          if (nivel !== null) break;
        }
        if (nivel !== null) {
          result[m.id] = nivel;
          aplicados++;
        }
      });
      return { niveis: result, aplicados };
    }

    function interpretarFamiliaridadeCronograma(texto) {
      const norm = normalizarTextoCronogramaCharlie(texto);
      if (/\b1\b|nunca usei|nao conheco|comecando agora|sou novo|primeira vez/.test(norm)) return 1;
      if (/\b3\b|uso com frequencia|uso frequentemente|conheco bem|ja domino|uso bastante|uso sempre/.test(norm)) return 3;
      if (/\b2\b|ja explorei|ja usei|ja conheco|conheco um pouco|algumas funcoes/.test(norm)) return 2;
      return null;
    }

    function interpretarExperienciaCronograma(texto) {
      const norm = normalizarTextoCronogramaCharlie(texto);
      if (/\b1\b|comecando|retomando|iniciante|nunca estudei|sem rotina/.test(norm)) return 1;
      if (/\b3\b|regularidade|regular|ja fiz concurso|ja fiz prova|experiencia|estudo ha|estudo regularmente/.test(norm)) return 3;
      if (/\b2\b|rotina irregular|ja estudei|estudei antes/.test(norm)) return 2;
      return null;
    }

    function interpretarDisponibilidadeCronograma(texto) {
      const raw = String(texto || "").trim();
      const norm = normalizarTextoCronogramaCharlie(raw);
      if (/informar outro tempo|tempo personalizado|outro tempo/.test(norm)) return { personalizado: true };

      let dias = 5;
      if (/segunda(?: feira)?\s+(?:a|ate)\s+sexta/.test(norm)) dias = 5;
      else if (/segunda(?: feira)?\s+(?:a|ate)\s+sabado/.test(norm)) dias = 6;
      else if (/segunda(?: feira)?\s+(?:a|ate)\s+domingo/.test(norm) || /todo dia|todos os dias|diariamente/.test(norm)) dias = 7;
      else {
        const diasMatch = norm.match(/\b([1-7])\s*dias?\b/);
        const diasTexto = norm.match(/\b(um|uma|dois|duas|tres|quatro|cinco|seis|sete)\s*dias?\b/);
        const diasNomes = ["segunda", "terca", "quarta", "quinta", "sexta", "sabado", "domingo"]
          .filter(d => new RegExp(`\\b${d}\\b`).test(norm));
        const numeroPorExtenso = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7 };
        if (diasMatch) dias = Number(diasMatch[1]);
        else if (diasTexto) dias = numeroPorExtenso[diasTexto[1]];
        else if (diasNomes.length) dias = diasNomes.length;
      }

      const numeroPorExtenso = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8 };
      const horaMatch = raw.match(/(\d+(?:[.,]\d+)?)\s*(?:h(?![a-z])|horas?\b|hrs?\b)/i);
      const horaPorExtenso = horaMatch ? null : raw.match(/\b(um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito)\s*(?:horas?\b|h\b)/i);
      let totalMinutos = 0;
      if (horaMatch || horaPorExtenso) {
        const matchHora = horaMatch || horaPorExtenso;
        const quantidadeHoras = horaMatch ? Number(horaMatch[1].replace(",", ".")) : numeroPorExtenso[String(horaPorExtenso[1]).toLowerCase()];
        totalMinutos = Math.round(quantidadeHoras * 60);
        const cauda = raw.slice(matchHora.index + matchHora[0].length);
        const minutosCompactos = cauda.match(/^(\d{1,2})(?=\D|$)/);
        const minutosExplicitos = cauda.match(/(?:^|\s)(\d{1,2})\s*(?:min(?:uto)?s?\b|m\b)/i);
        const extra = minutosCompactos ? Number(minutosCompactos[1]) : (minutosExplicitos ? Number(minutosExplicitos[1]) : (/\bmeia\b/i.test(cauda) ? 30 : 0));
        if (extra > 0 && extra < 60) totalMinutos += extra;
      } else {
        const minutosMatch = raw.match(/(\d+(?:[.,]\d+)?)\s*(?:minutos?\b|mins?\b)/i);
        if (minutosMatch) totalMinutos = Math.round(Number(minutosMatch[1].replace(",", ".")));
        else if (/\bmeia hora\b/i.test(raw)) totalMinutos = 30;
        else if (/^\s*\d+(?:[.,]\d+)?\s*$/.test(raw)) totalMinutos = Math.round(Number(raw.replace(",", ".")) * 60);
      }
      if (!totalMinutos) return null;

      const tempoPorSemana = /por semana|semana(?:l|is)?|\/semana|horas semana/.test(norm) && !/por dia|ao dia|diari[oa]s?|\/dia/.test(norm);
      if (tempoPorSemana) totalMinutos = Math.round(totalMinutos / dias);
      totalMinutos = Math.max(15, Math.min(720, totalMinutos));
      return { minutosPorDia: totalMinutos, diasPorSemana: dias, minutosSemana: totalMinutos * dias };
    }

    function iniciarAvaliacaoCronograma() {
      const carreiraId = estado.carreiraAtiva in CARREIRAS_CRONOGRAMA ? estado.carreiraAtiva : "pcsp";
      estado.cronogramaAvaliacao = { carreiraId, step: "familiaridade", respostas: {}, niveis: {} };
      salvarEstadoLocal();
      return `Vamos montar um plano que caiba na sua rotina e priorize o edital selecionado na aba Cronograma 2.0. A trilha ativa é <strong>${esc(CARREIRAS_CRONOGRAMA[carreiraId].nome)}</strong>; vou perguntar sobre o QGK, sua experiência, tempo e nível nas matérias.` +
        `<br><br>${obterPerguntaAvaliacaoCronograma(estado.cronogramaAvaliacao)}`;
    }

    function resumirCronogramaGerado(carreiraId, perfil, plano) {
      const carreira = CARREIRAS_CRONOGRAMA[carreiraId];
      const materias = obterMateriasDoEditalCronograma(carreiraId);
      const niveis = perfil.niveis || {};
      const fracas = materias.slice().sort((a, b) => (Number(niveis[a.id]) || 3) - (Number(niveis[b.id]) || 3)).slice(0, 2);
      const experiencia = ["começando/retomando", "estudo anterior com rotina irregular", "estudo regular/experiente"][Math.max(0, Math.min(2, Number(perfil.experiencia) - 1))];
      const familiaridade = ["começando a conhecer o QGK", "já conhece algumas funções do QGK", "usa o QGK com frequência"][Math.max(0, Math.min(2, Number(perfil.familiaridade) - 1))];
      const totalHoras = String(plano.horasPorSemana).replace(".", ",");
      return `<strong>Cronograma personalizado gerado para ${esc(carreira.nome)}.</strong><ul>
        <li><strong>Disponibilidade:</strong> ${formatarMinutosCronograma(plano.minutosPorDia)}/dia · ${plano.diasPorSemana} dias/semana · cerca de ${esc(totalHoras)}h semanais.</li>
        <li><strong>Perfil considerado:</strong> ${esc(familiaridade)}; ${esc(experiencia)}.</li>
        <li><strong>Reforço inicial:</strong> ${fracas.map(m => `${esc(m.nome)} (${Number(niveis[m.id]) || 3}/5)`).join(" e ")}.</li>
        <li>Os blocos de estudo, questões e revisões foram dimensionados para o tempo informado; os tópicos vêm da trilha selecionada.</li>
      </ul>Abra a aba <em>Cronograma 2.0</em>: a grade atual já mostra o novo plano e continua salvando as marcações localmente. Suas tarefas manuais e as outras trilhas foram preservadas. Para refazer, peça <em>“personalizar cronograma”</em>; para voltar à trilha original, peça <em>“restaurar cronograma original”</em>.`;
    }

    function responderAvaliacaoCronograma(texto) {
      const norm = normalizarTextoCronogramaCharlie(texto);
      let flow = estado.cronogramaAvaliacao;
      if (/\bcancelar\b|\bparar avaliacao\b|\bparar entrevista\b/.test(norm)) {
        estado.cronogramaAvaliacao = null;
        salvarEstadoLocal();
        return `Avaliação cancelada. Seu cronograma atual não foi alterado. Quando quiser, peça <em>“personalizar cronograma”</em> para começar de novo.`;
      }
      if (/\breiniciar\b|\brecomecar\b|\bcomecar de novo\b/.test(norm)) return iniciarAvaliacaoCronograma();
      if (!flow || !CARREIRAS_CRONOGRAMA[flow.carreiraId]) return iniciarAvaliacaoCronograma();
      if (estado.carreiraAtiva !== flow.carreiraId) {
        const novoAlvo = estado.carreiraAtiva in CARREIRAS_CRONOGRAMA ? estado.carreiraAtiva : "pcsp";
        estado.cronogramaAvaliacao = { carreiraId: novoAlvo, step: "familiaridade", respostas: {}, niveis: {} };
        salvarEstadoLocal();
        return `Notei que você mudou a trilha selecionada. Reiniciei a avaliação para o novo alvo: <strong>${esc(CARREIRAS_CRONOGRAMA[novoAlvo].nome)}</strong>.<br><br>${obterPerguntaAvaliacaoCronograma(estado.cronogramaAvaliacao)}`;
      }
      flow.respostas = flow.respostas || {};
      flow.niveis = flow.niveis || {};

      if (flow.step === "familiaridade") {
        const valor = interpretarFamiliaridadeCronograma(texto);
        if (!valor) return `Escolha 1, 2 ou 3, ou descreva sua familiaridade com o site.<br><br>${obterPerguntaAvaliacaoCronograma(flow)}`;
        flow.respostas.familiaridade = valor;
        flow.step = "experiencia";
        salvarEstadoLocal();
        return obterPerguntaAvaliacaoCronograma(flow);
      }

      if (flow.step === "experiencia") {
        const valor = interpretarExperienciaCronograma(texto);
        if (!valor) return `Escolha 1, 2 ou 3, ou conte se está começando, retomando ou estudando regularmente.<br><br>${obterPerguntaAvaliacaoCronograma(flow)}`;
        flow.respostas.experiencia = valor;
        flow.step = "tempo";
        flow.esperandoTempoLivre = false;
        salvarEstadoLocal();
        return obterPerguntaAvaliacaoCronograma(flow);
      }

      if (flow.step === "tempo") {
        const disponibilidade = interpretarDisponibilidadeCronograma(texto);
        if (disponibilidade?.personalizado) {
          flow.esperandoTempoLivre = true;
          salvarEstadoLocal();
          return `Sem problema — informe o tempo em horas/minutos e quantos dias por semana. Exemplo: <em>1h30 por dia, 5 dias por semana</em> ou <em>10 horas por semana, 4 dias</em>.<br><br>${obterPerguntaAvaliacaoCronograma(flow)}`;
        }
        if (!disponibilidade) return `Não consegui identificar o tempo. Informe, por exemplo, <em>2h por dia, 5 dias por semana</em> ou <em>8 horas semanais, 4 dias</em>.<br><br>${obterPerguntaAvaliacaoCronograma(flow)}`;
        flow.respostas.minutosPorDia = disponibilidade.minutosPorDia;
        flow.respostas.diasPorSemana = disponibilidade.diasPorSemana;
        flow.step = "materias";
        flow.esperandoTempoLivre = false;
        salvarEstadoLocal();
        return obterPerguntaAvaliacaoCronograma(flow);
      }

      if (flow.step === "materias") {
        const materias = obterMateriasDoEditalCronograma(flow.carreiraId);
        const resultado = interpretarNiveisCronograma(texto, materias, flow.niveis);
        flow.niveis = resultado.niveis;
        const faltantes = materias.filter(m => !Number.isInteger(Number(flow.niveis[m.id])) || Number(flow.niveis[m.id]) < 1 || Number(flow.niveis[m.id]) > 5);
        if (faltantes.length) {
          salvarEstadoLocal();
          const atualizados = materias.filter(m => Number.isInteger(Number(flow.niveis[m.id])) && Number(flow.niveis[m.id]) >= 1 && Number(flow.niveis[m.id]) <= 5);
          const status = atualizados.length ? `Registrei ${atualizados.map(m => `${esc(m.nome)} ${Number(flow.niveis[m.id])}/5`).join("; ")}. ` : "";
          const faltam = faltantes.map(m => esc(m.nome)).join("; ");
          return `${status}Ainda faltam níveis para: <strong>${faltam}</strong>. Responda com os nomes e notas, uma lista numérica completa na ordem exibida, ou <em>todas 3</em>.<br><br>${obterPerguntaAvaliacaoCronograma(flow)}`;
        }

        const perfil = {
          familiaridade: Number(flow.respostas.familiaridade) || 1,
          experiencia: Number(flow.respostas.experiencia) || 1,
          minutosPorDia: Number(flow.respostas.minutosPorDia) || 120,
          diasPorSemana: Number(flow.respostas.diasPorSemana) || 5,
          niveis: { ...flow.niveis },
          atualizadoEm: new Date().toISOString()
        };
        try {
          const plano = gerarCronogramaPersonalizado(flow.carreiraId, perfil);
          estado.cronogramaPerfil[flow.carreiraId] = perfil;
          estado.cronogramaPlanos[flow.carreiraId] = plano;
          estado.cronogramaAvaliacao = null;
          salvarEstadoLocal();
          renderizarCronograma();
          return resumirCronogramaGerado(flow.carreiraId, perfil, plano);
        } catch (err) {
          console.error("[QGK] Falha ao gerar cronograma personalizado:", err);
          estado.cronogramaAvaliacao = null;
          salvarEstadoLocal();
          return `Não consegui gerar o cronograma agora. Seu plano anterior foi mantido; tente novamente ou mantenha a trilha atual. Detalhe: ${esc(err && err.message ? err.message : String(err))}`;
        }
      }

      estado.cronogramaAvaliacao = null;
      salvarEstadoLocal();
      return iniciarAvaliacaoCronograma();
    }

    function restaurarCronogramaOriginalCharlie() {
      const carreiraId = estado.carreiraAtiva in CARREIRAS_CRONOGRAMA ? estado.carreiraAtiva : "pcsp";
      const plano = estado.cronogramaPlanos && estado.cronogramaPlanos[carreiraId];
      if (!plano) return `A trilha <strong>${esc(CARREIRAS_CRONOGRAMA[carreiraId].nome)}</strong> já está usando o cronograma original. Suas tarefas personalizadas permanecem disponíveis.`;
      delete estado.cronogramaPlanos[carreiraId];
      delete estado.cronogramaPerfil[carreiraId];
      estado.cronogramaAvaliacao = null;
      salvarEstadoLocal();
      renderizarCronograma();
      return `A trilha <strong>${esc(CARREIRAS_CRONOGRAMA[carreiraId].nome)}</strong> voltou ao cronograma original. As tarefas manuais e o progresso salvo continuam preservados.`;
    }

    function obterTelemetriaReal() {
      const taxa = estado.totalRespondidas ? Math.round((estado.totalAcertos / estado.totalRespondidas) * 100) : 0;
      const avaliadas = obterDadosGrafico();
      const melhor = avaliadas[0] || null;
      const pior = avaliadas[avaliadas.length - 1] || null;
      const pat = obterPatente(estado.xp);
      const carreira = CARREIRAS_CRONOGRAMA[estado.carreiraAtiva] || CARREIRAS_CRONOGRAMA.pcsp;
      const crono = calcularProgressoCarreira(estado.carreiraAtiva);
      const missoes = obterMissoesDiarias();
      const missoesPendentes = missoes.filter(m => m.atual < m.meta);
      return {
        taxa, melhor, pior, avaliadasCount: avaliadas.length,
        xp: estado.xp, patente: pat.nome, faltaXp: Math.max(0, pat.prox - estado.xp),
        totalResp: estado.totalRespondidas, totalAc: estado.totalAcertos,
        horas: (estado.segundosEstudo / 3600).toFixed(1),
        minHoje: Math.floor((estado.diario.segundos || 0) / 60),
        streak: estado.streak,
        dueFlash: contarFlashPendentes(), totalFlash: flashcardsCache.length,
        simulados: estado.simuladosConcluidos, ultimoSim: estado.historicoSimulados[0] || null,
        breves: estado.brevesDesbloqueados.length, brevesTotal: BREVES.length,
        carreiraNome: carreira.nome, crono,
        missoesPendentes, bancoTotal: questoesCache.length, anotacoes: anotacoesMap.size,
        sprintPend: typeof contarSprintPendencias === "function" ? contarSprintPendencias() : { errosVenc: 0, redTotalVenc: 0, estabilizados: 0, totalVenc: 0 },
        sprintsHoje: (estado.diario && estado.diario.sprints) || 0,
        redacoesTotal: typeof redacoesCache !== "undefined" ? redacoesCache.length : 0,
        alertasRedAtivos: typeof alertasRedacaoCache !== "undefined" ? alertasRedacaoCache.filter(a => a.ativo) : []
      };
    }

    function responderCharlie(pergunta) {
      const p = pergunta.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      const pediuPersonalizacao = /personaliz|adaptar|ajustar|montar|gerar|criar|avaliar/.test(p) && /cronograma|plano|rotina|estudo/.test(p);
      const pediuRestauracao = p.includes("restaurar") && p.includes("cronograma") && p.includes("original");
      if (pediuRestauracao) return restaurarCronogramaOriginalCharlie();
      if (pediuPersonalizacao) return iniciarAvaliacaoCronograma();
      if (estado.cronogramaAvaliacao) return responderAvaliacaoCronograma(pergunta);
      const t = obterTelemetriaReal();

      if (/\b(oi|ola|salve|bom dia|boa tarde|boa noite|fala|e ai)\b/.test(p)) {
        return `Na escuta, <strong>${esc(t.patente)}</strong>! Você soma <strong>${t.xp} XP</strong>, ofensiva de <strong>${t.streak}d</strong> e <strong>${t.dueFlash}</strong> flashcard(s) pendente(s) hoje. Use os atalhos acima ou pergunte sobre desempenho, plano do dia ou estratégia VUNESP.`;
      }

      if (p.includes("desempenho") || p.includes("como estou") || p.includes("estatistica") || p.includes("acerto") || p.includes("nota") && !p.includes("simulado")) {
        if (t.totalResp === 0) {
          return `Você ainda não respondeu questões no banco (<strong>${t.bancoTotal}</strong> disponíveis). Resolva ao menos 5 questões para eu calcular sua taxa real e identificar sua matéria mais fraca.`;
        }
        return `<strong>Relatório de Desempenho:</strong>
          <ul>
            <li><strong>Precisão geral:</strong> ${t.taxa}% (${t.totalAc}/${t.totalResp} questões)</li>
            <li><strong>Patente / XP:</strong> ${esc(t.patente)} — ${t.xp} XP (faltam ${t.faltaXp} XP para promoção)</li>
            <li><strong>Horas líquidas:</strong> ${t.horas}h totais (${t.minHoje} min hoje) · Ofensiva ${t.streak}d</li>
            <li><strong>Brevês:</strong> ${t.breves}/${t.brevesTotal} · <strong>Simulados:</strong> ${t.simulados}</li>
            ${t.melhor ? `<li><strong>Mais forte:</strong> ${esc(t.melhor.materia)} (${t.melhor.pct}%)</li>` : ""}
            ${t.pior && t.avaliadasCount > 1 ? `<li><strong>Mais fraca:</strong> ${esc(t.pior.materia)} (${t.pior.pct}%)</li>` : ""}
          </ul>
          ${t.taxa >= 75 ? "Excelente cadência — mantenha revisões SM-2 e suba o ritmo de simulados." : "Foque em elevar o aproveitamento acima da meta tática de 70% revisando os erros anotados."}`;
      }

      if (p.includes("fraca") || p.includes("pior") || p.includes("dificuldade") || p.includes("forte") || p.includes("melhor")) {
        if (!t.pior) return `Ainda não há disciplinas avaliadas. Resolva questões em 2 ou mais matérias para eu comparar seus pontos fortes e fracos.`;
        return `Seu principal ponto de atenção é <strong>${esc(t.pior.materia)}</strong> com <strong>${t.pior.pct}%</strong> (${t.pior.certas}/${t.pior.total}).${t.avaliadasCount > 1 ? ` Em contrapartida, seu melhor índice está em <strong>${esc(t.melhor.materia)}</strong> (${t.melhor.pct}%).` : ""}<br>Recomendação: abra a apostila esquematizada de <em>${esc(t.pior.materia)}</em>, filtre as questões erradas e salve anotações pessoais.`;
      }

      if (p.includes("plano") || p.includes("hoje") || p.includes("estudar") || p.includes("foco") || p.includes("missao") || p.includes("missoes")) {
        const passos = [];
        if (t.sprintsHoje === 0) passos.push(`<strong>Bloco 1 (Sprint Diário):</strong> ${t.sprintPend.errosVenc} erro(s) vencido(s), ${t.dueFlash} SM-2 pendente(s) e ${t.sprintPend.redTotalVenc} card(s) de redação.`);
        else passos.push(`<strong>Bloco 1 (Sprint):</strong> já concluído hoje (${t.sprintsHoje}x)!`);
        if (t.pior && t.pior.pct < 75) passos.push(`Reforçar <strong>${esc(t.pior.materia)}</strong> (${t.pior.pct}%): leia o resumo na aba Apostilas e resolva questões VUNESP.`);
        else passos.push(`Resolver pelo menos <strong>10 questões</strong> mistas com foco VUNESP.`);
        if (t.missoesPendentes.length) passos.push(`Completar <strong>${t.missoesPendentes.length}</strong> missão(ões) diária(s) restante(s) para manter a ofensiva de <strong>${t.streak}d</strong>.`);
        passos.push(`Avançar no cronograma <strong>${esc(t.carreiraNome)}</strong> (atualmente em <strong>${t.crono.pct}%</strong>).`);
        return `<strong>Plano Tático para Hoje:</strong><ul>${passos.map(x => `<li>${x}</li>`).join("")}</ul>`;
      }

      if (p.includes("simulado") || p.includes("raio") || p.includes("cebraspe") || p.includes("certo")) {
        const hist = t.ultimoSim
          ? `Você concluiu <strong>${t.simulados}</strong> simulado(s). Último: <strong>${t.ultimoSim.notaLiquida}/${t.ultimoSim.total} (${t.ultimoSim.pct}%)</strong> no modo ${t.ultimoSim.mode === "cebraspe" ? "Certo/Errado" : "VUNESP"}.`
          : `Você ainda não concluiu nenhum simulado. Recomendo fazer um caderno rápido de 10 questões para destravar o brevê <em>Batismo de Fogo</em>.`;
        return `${hist}<br><br><strong>Dica de prova:</strong> No modo <em>Certo/Errado (1=-1)</em>, deixar em branco é estratégia — só marque se tiver convicção acima de 70%. Na <em>VUNESP</em>, nunca deixe questões sem resposta.`;
      }

      if (p.includes("flashcard") || p.includes("sm-2") || p.includes("breve") || p.includes("patente") || p.includes("xp") || p.includes("conquista")) {
        return `Você tem <strong>${t.dueFlash}</strong> flashcard(s) pendente(s) de <strong>${t.totalFlash}</strong> totais, <strong>${t.breves}/${t.brevesTotal}</strong> brevês desbloqueados e <strong>${t.anotacoes}</strong> anotação(ões) salva(s).<br>Sua patente atual é <strong>${esc(t.patente)}</strong> (${t.xp} XP); faltam <strong>${t.faltaXp} XP</strong> para a próxima graduação.`;
      }

      if (p.includes("cronograma") || p.includes("carreira") || p.includes("semana")) {
        const planoAtivo = estado.cronogramaPlanos && estado.cronogramaPlanos[estado.carreiraAtiva];
        const personalizado = planoAtivo
          ? ` Seu plano Charlie usa ${planoAtivo.diasPorSemana || 5} dias/semana, com blocos dimensionados ao tempo que você informou.`
          : ` Peça <em>“personalizar cronograma”</em> para Charlie avaliar sua rotina e montar um plano para o edital selecionado.`;
        return `Sua trilha ativa é <strong>${esc(t.carreiraNome)}</strong>: <strong>${t.crono.done} de ${t.crono.total}</strong> metas concluídas (<strong>${t.crono.pct}%</strong>). Você pode alternar de carreira ou adicionar tarefas personalizadas na aba <em>Cronograma 2.0</em>.${personalizado}`;
      }

      if (p.includes("redacao") || p.includes("discursiva") || p.includes("texto") || p.includes("alerta") || p.includes("avaliar")) {
        if (typeof redAtual !== "undefined" && redAtual && typeof redUltimaAnalise !== "undefined" && redUltimaAnalise) {
          const a = redUltimaAnalise;
          return `<strong>Diagnóstico da redação aberta (${esc(redAtual.temaTitulo)}):</strong><br>
            Referência: <strong>${a.totalSug}/100</strong> (Tema ${a.sugeridas.tema} · Estrutura ${a.sugeridas.estrutura} · Coesão ${a.sugeridas.coesao} · Norma ${a.sugeridas.norma}) · Palavras-chave: <strong>${a.kwsHit}/${a.kwsTotal}</strong> · Conectivos: <strong>${a.connCount}</strong>.
            ${a.melhorias.length ? `<ul>${a.melhorias.slice(0, 4).map(m => `<li>${m}</li>`).join("")}</ul>` : "<br>Estrutura sólida!"}
            ${a.reescritas.length ? `<strong>Reescritas prioritárias:</strong><ul>${a.reescritas.slice(0, 3).map(r => `<li>"${esc(r.orig)}" → <strong>${esc(r.sug)}</strong></li>`).join("")}</ul>` : ""}
            <em>Use os botões do Fluxo B no Estúdio para converter cada falha em flashcard, card de Sprint ou alerta pré-escrita!</em>`;
        }
        const av = (typeof redacoesCache !== "undefined" ? redacoesCache : []).filter(r => r.status === "avaliada");
        const med = av.length ? Math.round(av.reduce((s, r) => s + (r.notaTotal || 0), 0) / av.length) : null;
        return `<strong>Status — Estúdio de Redação:</strong><ul>
          <li><strong>Textos salvos:</strong> ${t.redacoesTotal} (${av.length} avaliado(s)${med !== null ? ` · média <strong>${med}/100</strong>` : ""})</li>
          <li><strong>Alertas "Atenção Antes de Escrever":</strong> ${t.alertasRedAtivos.length} ativo(s)</li>
          ${t.alertasRedAtivos.slice(0, 2).map(a => `<li>⚠ <em>${esc(a.titulo)}</em> (${a.ocorrencias || 1}x)</li>`).join("")}
        </ul>Abra um texto no Estúdio e clique em <strong>"Analisar com Charlie I.A."</strong> para receber diagnóstico completo e sugestões de reescrita.`;
      }

      if (p.includes("sprint") || p.includes("memorizacao") || p.includes("recuperacao") || p.includes("espelho") || p.includes("estabiliz")) {
        return `<strong>Status — Sprint de Memorização Diária:</strong><ul>
          <li><strong>Sprints hoje:</strong> ${t.sprintsHoje} · <strong>Itens estabilizados (2/2):</strong> ${t.sprintPend.estabilizados}</li>
          <li><strong>P1 — Erros vencidos (D+1/D+3/D+7):</strong> ${t.sprintPend.errosVenc}</li>
          <li><strong>P2 — Flashcards SM-2 vencidos:</strong> ${t.dueFlash}</li>
          <li><strong>P3 — Pontos de redação (Fluxo B):</strong> ${t.sprintPend.redTotalVenc}</li>
        </ul>Lembrete: acertar <strong>2 vezes em dias distintos</strong> estabiliza o erro (0/2 → 1/2 → 2/2). Ao errar, edite a <em>Regra em 3 Linhas</em> e resolva a <em>Questão-Espelho</em>.`;
      }

      if (p.includes("vunesp") || p.includes("estrategia") || p.includes("dica") || p.includes("banca")) {
        return `<strong>Estratégia VUNESP (Carreiras Policiais):</strong>
          <ul>
            <li><strong>Lei seca literal:</strong> ~75% das questões de Direito cobram o texto expresso, trocando prazos e termos (<em>"salvo", "exceto", "sempre", "apenas"</em>).</li>
            <li><strong>Português decisivo:</strong> domine interpretação, conjunções (<em>conquanto, porquanto, contanto que</em>), crase, pontuação e concordância.</li>
            <li><strong>Eliminação ativa:</strong> use o recurso de <strong>riscar alternativas</strong> (duplo clique) para reduzir distrações.</li>
            <li><strong>Constância:</strong> seu índice atual é <strong>${t.taxa}%</strong> em <strong>${t.totalResp}</strong> questões — transforme cada erro em anotação ou flashcard.</li>
          </ul>`;
      }

      return `Comando recebido, operador. Atualmente você está com <strong>${t.taxa}%</strong> de acerto, <strong>${t.xp} XP</strong>, <strong>${t.dueFlash}</strong> flashcards pendentes e <strong>${t.breves}/${t.brevesTotal}</strong> brevês. Tente perguntar sobre: <em>meu desempenho</em>, <em>plano do dia</em>, <em>matéria mais fraca</em>, <em>simulados</em> ou <em>estratégia VUNESP</em>.`;
    }

    function enviarMensagemCharlie(textoManual) {
      const inp = $("charlieInput");
      const txt = (textoManual !== undefined ? textoManual : inp.value).trim();
      if (!txt) return;
      const msgs = $("charlieMsgs");
      msgs.querySelectorAll("[data-charlie-answer]").forEach(btn => {
        btn.disabled = true;
        btn.style.opacity = "0.55";
        btn.style.cursor = "default";
      });
      const uEl = document.createElement("div");
      uEl.className = "msg msg-user";
      uEl.textContent = txt;
      const bEl = document.createElement("div");
      bEl.className = "msg msg-bot";
      bEl.innerHTML = responderCharlie(txt);
      msgs.appendChild(uEl);
      msgs.appendChild(bEl);
      if (textoManual === undefined) inp.value = "";
      msgs.scrollTop = msgs.scrollHeight;
    }

    function resetarChatCharlie() {
      const t = obterTelemetriaReal();
      const flow = estado.cronogramaAvaliacao && CARREIRAS_CRONOGRAMA[estado.cronogramaAvaliacao.carreiraId]
        ? `<div class="msg msg-bot">A avaliação do cronograma ficou salva e pode continuar de onde parou.<br>${obterPerguntaAvaliacaoCronograma(estado.cronogramaAvaliacao)}</div>`
        : "";
      $("charlieMsgs").innerHTML = `
        <div class="msg msg-bot">
          <strong>Charlie na escuta.</strong> Telemetria carregada: <strong>${t.xp} XP</strong> · <strong>${t.taxa}%</strong> de acerto · <strong>${t.dueFlash}</strong> flashcard(s) pendente(s) hoje.<br>Como posso apoiar seu treino?
        </div>
        ${flow}
      `;
    }

    /* =========================================================================
       15. NAVEGAÇÃO, CRONÔMETRO & EVENTOS GLOBAIS
       ========================================================================= */
    function irPara(tabName) {
      activeTab = tabName;
      document.querySelectorAll(".nav-btn").forEach(btn => {
        btn.classList.toggle("active", btn.dataset.tab === tabName);
      });
      document.querySelectorAll(".section").forEach(sec => {
        sec.classList.toggle("active", sec.id === `tab-${tabName}`);
      });
      $("sidebar").classList.remove("open");
      $("sidebarBackdrop").classList.remove("open");
      if (document.activeElement && document.activeElement.classList.contains("nav-btn")) {
        document.activeElement.blur();
      }
      window.scrollTo(0, 0);
      if (tabName === "painel") requestAnimationFrame(renderizarGraficoMaterias);
      if (tabName === "questoes" && qView === "topics") renderizarDiretorioTopicosQuestoes();
      if (tabName === "flashcards") prepararFilaFlashcards(false);
      if (tabName === "videoaulas") selecionarVideo(videoAtivoId || ordenarVideosCatalogo(videosCache)[0]?.id || null);
      if (tabName !== "redacao" && typeof pararTimerRedacao === "function") {
        pararTimerRedacao();
        if (typeof redAtual !== "undefined" && redAtual && typeof salvarRedacaoAtual === "function") {
          salvarRedacaoAtual(true).catch(() => {});
        }
      }
      if (tabName === "missao-dia" && typeof renderizarMissaoDia === "function") renderizarMissaoDia();
      if (tabName === "sprint" && typeof renderizarSprintA1 === "function") {
        if (!sprintSession) renderizarSprintA1();
      }
      if (tabName === "redacao" && typeof renderizarRedacaoHub === "function") {
        if (!redAtual) { setRedView("hub"); renderizarRedacaoHub(); }
      }
    }

    function toggleTimer() {
      timerRodando = !timerRodando;
      const btn = $("btnToggleTimer");
      const grp = $("timerGroup");
      if (timerRodando) {
        btn.textContent = "Pausar";
        btn.classList.remove("btn-green");
        btn.classList.add("btn-gold");
        grp.classList.add("running");
        timerInterval = setInterval(() => {
          estado.segundosEstudo += 1;
          estado.diario.segundos += 1;
          $("timerDisplay").textContent = formatarTempo(estado.segundosEstudo);
          if (estado.segundosEstudo % 15 === 0) {
            salvarEstadoLocal(true);
            $("kpiHoras").textContent = `${(estado.segundosEstudo / 3600).toFixed(1)}h`;
            $("kpiSubHoras").textContent = `${Math.floor(estado.diario.segundos / 60)} min registrados hoje`;
            verificarBreves(false);
          }
        }, 1000);
      } else {
        btn.textContent = "Iniciar";
        btn.classList.remove("btn-gold");
        btn.classList.add("btn-green");
        grp.classList.remove("running");
        clearInterval(timerInterval);
        salvarEstadoLocal();
        atualizarHUD();
      }
    }

    let eventosVinculados = false;
    function bindEventos() {
      if (eventosVinculados) return;
      eventosVinculados = true;
      if (typeof bindEventosV43 === "function") bindEventosV43();
      if (typeof inicializarControlesApostilasV45 === "function") inicializarControlesApostilasV45();
      if (typeof vincularEventosSyncGist === "function") vincularEventosSyncGist();
      // Navegação (delegação global: funciona inclusive para botões dinâmicos)
      document.addEventListener("click", (e) => {
        const nav = e.target.closest(".nav-btn[data-tab]");
        if (nav) { irPara(nav.dataset.tab); return; }
        const go = e.target.closest("[data-go]");
        if (go) { irPara(go.dataset.go); }
      });
      $("menuToggle").addEventListener("click", () => {
        $("sidebar").classList.toggle("open");
        $("sidebarBackdrop").classList.toggle("open");
      });
      $("sidebarBackdrop").addEventListener("click", () => {
        $("sidebar").classList.remove("open");
        $("sidebarBackdrop").classList.remove("open");
      });

      // Topbar
      $("btnToggleTimer").addEventListener("click", toggleTimer);
      $("btnThemeToggle").addEventListener("click", () => {
        estado.tema = estado.tema === "obsidiana" ? "grafite" : "obsidiana";
        aplicarTema();
        salvarEstadoLocal();
      });
      $("btnSoundToggle").addEventListener("click", () => {
        estado.somAtivo = !estado.somAtivo;
        atualizarBotaoSom();
        salvarEstadoLocal();
        if (estado.somAtivo) tocarSomResposta(true);
      });

      // Modal
      $("modalCloseBtn").addEventListener("click", closeModal);
      $("qgkModal").addEventListener("click", (e) => { if (e.target === $("qgkModal")) closeModal(); });

      // Painel — Missões e Prontidão
      $("missoesLista").addEventListener("click", (e) => {
        const btn = e.target.closest("[data-claim]");
        if (btn) resgatarMissao(btn.dataset.claim);
      });
      $("btnResetarDia").addEventListener("click", resetarDiaAtual);
      $("btnAvancarDia").addEventListener("click", avancarDiaTeste);
      $("readinessGrid").addEventListener("click", (e) => {
        const card = e.target.closest("[data-jump-mat]");
        if (!card) return;
        qPreset = "all";
        document.querySelectorAll("#qPresetsBar [data-qpreset]").forEach(b => b.classList.toggle("active", b.dataset.qpreset === "all"));
        if ($("filtroConcurso")) $("filtroConcurso").value = "";
        if ($("filtroAno")) $("filtroAno").value = "";
        $("filtroBanca").value = "";
        $("filtroMateria").value = card.dataset.jumpMat;
        atualizarSelectAssunto();
        $("filtroAssunto").value = "";
        definirVistaQuestoes("study");
        $("filtroStatus").value = "";
        $("filtroTipo").value = "";
        $("filtroBusca").value = "";
        aplicarFiltrosQuestoes();
        irPara("questoes");
      });

      // Tooltip no Canvas offline
      const canvas = $("chartMaterias");
      const tip = $("chartTooltip");
      canvas.addEventListener("mousemove", (e) => {
        if (!canvasBarsHitbox.length) { tip.style.display = "none"; return; }
        const r = canvas.getBoundingClientRect();
        const mx = e.clientX - r.left;
        const my = e.clientY - r.top;
        const hit = canvasBarsHitbox.find(b => mx >= b.x - 4 && mx <= b.x + b.w + 4 && my >= b.y - 10 && my <= b.y + b.h + 4);
        if (hit) {
          tip.innerHTML = `<strong>${esc(hit.item.materia)}</strong><br><span class="mono">${hit.item.pct}% (${hit.item.certas}/${hit.item.total})</span>`;
          tip.style.display = "block";
          tip.style.left = Math.min(r.width - 170, Math.max(8, mx + 12)) + "px";
          tip.style.top = Math.max(8, my - 44) + "px";
        } else {
          tip.style.display = "none";
        }
      });
      canvas.addEventListener("mouseleave", () => { tip.style.display = "none"; });

      let resizeTimer;
      window.addEventListener("resize", () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => { if (activeTab === "painel") renderizarGraficoMaterias(); }, 120);
      });

      // Questões
      $("filtroConcurso").addEventListener("change", () => aplicarFiltrosQuestoes());
      $("filtroAno").addEventListener("change", () => aplicarFiltrosQuestoes());
      $("filtroBanca").addEventListener("change", () => aplicarFiltrosQuestoes());
      $("filtroMateria").addEventListener("change", () => { atualizarSelectAssunto(); aplicarFiltrosQuestoes(); });
      $("filtroAssunto").addEventListener("change", () => aplicarFiltrosQuestoes());
      $("filtroStatus").addEventListener("change", () => aplicarFiltrosQuestoes());
      $("filtroTipo").addEventListener("change", () => aplicarFiltrosQuestoes());
      $("btnAplicarFiltro").addEventListener("click", () => aplicarFiltrosQuestoes());
      $("btnLimparFiltro").addEventListener("click", limparFiltrosQuestoes);
      $("filtroBusca").addEventListener("keydown", (e) => { if (e.key === "Enter") aplicarFiltrosQuestoes(); });
      $("btnNovaQuestao").addEventListener("click", abrirModalNovaQuestao);
      const btnShuf = $("btnEmbaralharQ");
      if (btnShuf) btnShuf.addEventListener("click", embaralharQuestoesFiltradas);
      const qVT = $("qViewToggle");
      if (qVT) {
        qVT.addEventListener("click", (e) => {
          const btn = e.target.closest("[data-qview]");
          if (btn) definirVistaQuestoes(btn.dataset.qview);
        });
      }
      const qChips = $("qTopicChips");
      if (qChips) {
        qChips.addEventListener("click", (e) => {
          const openBtn = e.target.closest("[data-open-q-topics]");
          if (openBtn) { definirVistaQuestoes("topics"); return; }
          const jmp = e.target.closest("[data-jump-fc-top]");
          if (jmp) {
            const m = jmp.dataset.jumpFcMat || "";
            const t = jmp.dataset.jumpFcTop || "";
            const due = contarFlashPendentes(m, t);
            abrirFlashcardsPorTopico(m, t, due > 0 ? "due" : "all");
            return;
          }
          const chip = e.target.closest("[data-qchip-ass]");
          if (chip) {
            $("filtroAssunto").value = chip.dataset.qchipAss;
            aplicarFiltrosQuestoes(false);
          }
        });
      }
      const qTB = $("qTopicosBusca");
      if (qTB) qTB.addEventListener("input", () => renderizarDiretorioTopicosQuestoes());
      const qTP = $("qTopicosFilterPills");
      if (qTP) {
        qTP.addEventListener("click", (e) => {
          const btn = e.target.closest("[data-qtfilt]");
          if (!btn) return;
          qTopicosFiltro = btn.dataset.qtfilt;
          qTP.querySelectorAll("[data-qtfilt]").forEach(b => b.classList.toggle("active", b === btn));
          renderizarDiretorioTopicosQuestoes();
        });
      }
      const btnTogAllQ = $("btnToggleAllQTopicos");
      if (btnTogAllQ) {
        btnTogAllQ.addEventListener("click", () => {
          const groups = Array.from(document.querySelectorAll("#qTopicosGrid [data-qt-group]"));
          const anyOpen = groups.some(g => !g.classList.contains("collapsed"));
          groups.forEach(g => {
            const m = g.dataset.qtGroup;
            if (anyOpen) { qTopicosCollapsed.add(m); g.classList.add("collapsed"); }
            else { qTopicosCollapsed.delete(m); g.classList.remove("collapsed"); }
          });
          btnTogAllQ.textContent = anyOpen ? "Expandir tudo" : "Recolher tudo";
        });
      }
      const qTG = $("qTopicosGrid");
      if (qTG) {
        const handleQTClick = (e) => {
          const jmp = e.target.closest("[data-jump-fc-top]");
          if (jmp) {
            e.stopPropagation();
            const m = jmp.dataset.jumpFcMat || "";
            const t = jmp.dataset.jumpFcTop || "";
            abrirFlashcardsPorTopico(m, t, contarFlashPendentes(m, t) > 0 ? "due" : "all");
            return;
          }
          const tog = e.target.closest("[data-qt-toggle]");
          if (tog) {
            const m = tog.dataset.qtToggle;
            const grp = tog.closest("[data-qt-group]");
            if (qTopicosCollapsed.has(m)) { qTopicosCollapsed.delete(m); if (grp) grp.classList.remove("collapsed"); }
            else { qTopicosCollapsed.add(m); if (grp) grp.classList.add("collapsed"); }
            return;
          }
          const card = e.target.closest("[data-qt-top]");
          if (card) {
            abrirQuestoesPorTopico(card.dataset.qtMat, card.dataset.qtTop, true);
          }
        };
        qTG.addEventListener("click", handleQTClick);
        qTG.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            const card = e.target.closest("[data-qt-top]");
            if (card && !e.target.closest("button")) { e.preventDefault(); handleQTClick(e); }
          }
        });
      }
      const pBar = $("qPresetsBar");
      if (pBar) {
        pBar.addEventListener("click", (e) => {
          const btn = e.target.closest("[data-qpreset]");
          if (btn) aplicarPresetQuestoes(btn.dataset.qpreset);
        });
      }
      $("btnPrevQ").addEventListener("click", () => {
        if (indiceQuestao > 0) { indiceQuestao--; resetQuestionUI(); renderizarQuestaoAtual(); }
      });
      $("btnNextQ").addEventListener("click", () => {
        if (indiceQuestao < questoesFiltradas.length - 1) { indiceQuestao++; resetQuestionUI(); renderizarQuestaoAtual(); }
      });
      $("btnJumpQ").addEventListener("click", () => {
        const n = parseInt($("inputJumpQ").value, 10);
        if (!Number.isNaN(n) && n >= 1 && n <= questoesFiltradas.length) {
          indiceQuestao = n - 1;
          resetQuestionUI();
          renderizarQuestaoAtual();
        }
      });

      // Simulados
      document.querySelectorAll("#simModeCards .mode-option").forEach(opt => {
        const pick = () => {
          simModo = opt.dataset.mode;
          document.querySelectorAll("#simModeCards .mode-option").forEach(o => o.classList.toggle("selected", o === opt));
          atualizarContagemSimulado();
        };
        opt.addEventListener("click", pick);
        opt.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } });
      });
      ["simTipoPool", "simConcurso", "simBanca", "simAssunto"].forEach(id => { if ($(id)) $(id).addEventListener("change", atualizarContagemSimulado); });
      $("simMateria").addEventListener("change", () => { atualizarSelectAssuntoSimulado(); atualizarContagemSimulado(); });
      $("simCatFilters").addEventListener("click", (e) => {
        const btn = e.target.closest("[data-sim-cat]");
        if (!btn) return;
        simCatFiltro = btn.dataset.simCat;
        renderizarCatalogoSimulados();
      });
      const _simBusca = $("simCatBusca");
      if (_simBusca) _simBusca.addEventListener("input", (e) => {
        simCatBuscaFiltro = String(e.target.value || "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        renderizarCatalogoSimulados();
      });
      $("simCatStatus").addEventListener("change", (e) => {
        simCatStatusFiltro = e.target.value;
        renderizarCatalogoSimulados();
      });
      $("btnToggleExpandSim").addEventListener("click", () => {
        simCatExpandido = !simCatExpandido;
        renderizarCatalogoSimulados();
      });
      $("simCatalogoGrid").addEventListener("click", (e) => {
        const btn = e.target.closest("[data-start-cad]");
        if (!btn) return;
        iniciarSimuladoPronto(btn.dataset.startCad);
      });
      $("btnIniciarSimulado").addEventListener("click", iniciarSimulado);
      document.querySelectorAll("#simRightTabs .seg-btn").forEach(btn => {
        btn.addEventListener("click", () => {
          document.querySelectorAll("#simRightTabs .seg-btn").forEach(b => b.classList.toggle("active", b === btn));
          const sub = btn.dataset.sub;
          $("simSubRanking").style.display = sub === "ranking" ? "block" : "none";
          $("simSubHistorico").style.display = sub === "historico" ? "block" : "none";
        });
      });

      // Flashcards
      document.querySelectorAll("#flashModeToggle .seg-btn").forEach(btn => {
        btn.addEventListener("click", () => definirModoFlash(btn.dataset.fmode));
      });
      $("flashMateriaFiltro").addEventListener("change", () => {
        atualizarSelectTopicoFlash();
        prepararFilaFlashcards(true);
      });
      if ($("flashTopicoFiltro")) $("flashTopicoFiltro").addEventListener("change", () => prepararFilaFlashcards(true));
      if ($("flashBusca")) $("flashBusca").addEventListener("input", () => prepararFilaFlashcards(true));
      if ($("btnLimparFlashFiltro")) $("btnLimparFlashFiltro").addEventListener("click", limparFiltrosFlashcards);
      const fVT = $("flashViewToggle");
      if (fVT) {
        fVT.addEventListener("click", (e) => {
          const btn = e.target.closest("[data-fview]");
          if (btn) definirVistaFlashcards(btn.dataset.fview);
        });
      }
      const fChips = $("flashTopicChips");
      if (fChips) {
        fChips.addEventListener("click", (e) => {
          const openBtn = e.target.closest("[data-open-f-topics]");
          if (openBtn) { definirVistaFlashcards("topics"); return; }
          const jmp = e.target.closest("[data-jump-q-top]");
          if (jmp) { abrirQuestoesPorTopico(jmp.dataset.jumpQMat || "", jmp.dataset.jumpQTop || "", false); return; }
          const chip = e.target.closest("[data-fchip-top]");
          if (chip && $("flashTopicoFiltro")) {
            $("flashTopicoFiltro").value = chip.dataset.fchipTop;
            prepararFilaFlashcards(true);
          }
        });
      }
      const fcXref = $("fcXrefBar");
      if (fcXref) {
        fcXref.addEventListener("click", (e) => {
          const jId = e.target.closest("[data-jump-q-id]");
          if (jId) { abrirQuestaoPorId(jId.dataset.jumpQId); return; }
          const jTop = e.target.closest("[data-jump-q-top]");
          if (jTop) { abrirQuestoesPorTopico(jTop.dataset.jumpQMat || "", jTop.dataset.jumpQTop || "", false); }
        });
      }
      if ($("fcMateria")) {
        $("fcMateria").addEventListener("click", (e) => {
          e.stopPropagation();
          const card = filaFlashcards[indiceFlash];
          if (!card) return;
          $("flashMateriaFiltro").value = card.materia;
          atualizarSelectTopicoFlash();
          if ($("flashTopicoFiltro")) $("flashTopicoFiltro").value = "";
          prepararFilaFlashcards(true);
        });
      }
      if ($("fcTopico")) {
        $("fcTopico").addEventListener("click", (e) => {
          e.stopPropagation();
          const card = filaFlashcards[indiceFlash];
          if (!card) return;
          $("flashMateriaFiltro").value = card.materia;
          atualizarSelectTopicoFlash();
          if ($("flashTopicoFiltro")) $("flashTopicoFiltro").value = obterTopicoFlash(card);
          prepararFilaFlashcards(true);
        });
      }
      const fTB = $("flashTopicosBusca");
      if (fTB) fTB.addEventListener("input", () => renderizarDiretorioTopicosFlash());
      const fTP = $("flashTopicosFilterPills");
      if (fTP) {
        fTP.addEventListener("click", (e) => {
          const btn = e.target.closest("[data-ftfilt]");
          if (!btn) return;
          flashTopicosFiltro = btn.dataset.ftfilt;
          fTP.querySelectorAll("[data-ftfilt]").forEach(b => b.classList.toggle("active", b === btn));
          renderizarDiretorioTopicosFlash();
        });
      }
      const btnTogAllF = $("btnToggleAllFTopicos");
      if (btnTogAllF) {
        btnTogAllF.addEventListener("click", () => {
          const groups = Array.from(document.querySelectorAll("#flashTopicosGrid [data-ft-group]"));
          const anyOpen = groups.some(g => !g.classList.contains("collapsed"));
          groups.forEach(g => {
            const m = g.dataset.ftGroup;
            if (anyOpen) { flashTopicosCollapsed.add(m); g.classList.add("collapsed"); }
            else { flashTopicosCollapsed.delete(m); g.classList.remove("collapsed"); }
          });
          btnTogAllF.textContent = anyOpen ? "Expandir tudo" : "Recolher tudo";
        });
      }
      const fTG = $("flashTopicosGrid");
      if (fTG) {
        const handleFTClick = (e) => {
          const jmp = e.target.closest("[data-jump-q-top]");
          if (jmp) {
            e.stopPropagation();
            abrirQuestoesPorTopico(jmp.dataset.jumpQMat || "", jmp.dataset.jumpQTop || "", false);
            return;
          }
          const tog = e.target.closest("[data-ft-toggle]");
          if (tog) {
            const m = tog.dataset.ftToggle;
            const grp = tog.closest("[data-ft-group]");
            if (flashTopicosCollapsed.has(m)) { flashTopicosCollapsed.delete(m); if (grp) grp.classList.remove("collapsed"); }
            else { flashTopicosCollapsed.add(m); if (grp) grp.classList.add("collapsed"); }
            return;
          }
          const card = e.target.closest("[data-ft-top]");
          if (card) {
            const due = Number(card.dataset.ftDue || "0");
            abrirFlashcardsPorTopico(card.dataset.ftMat, card.dataset.ftTop, due > 0 ? "due" : "all");
          }
        };
        fTG.addEventListener("click", handleFTClick);
        fTG.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            const card = e.target.closest("[data-ft-top]");
            if (card && !e.target.closest("button")) { e.preventDefault(); handleFTClick(e); }
          }
        });
      }
      if ($("deckGroupByTopic")) $("deckGroupByTopic").addEventListener("change", () => renderizarTabelaDeck());
      if ($("nfMateria")) $("nfMateria").addEventListener("change", () => atualizarDatalistTopicos("nfTopicosDatalist", $("nfMateria").value));
      $("flashCard3D").addEventListener("click", (e) => {
        if (e.target.closest("button, .tag-clickable") || !filaFlashcards.length) return;
        setFlashFlipped(!flashFlipped);
      });
      $("btnFlashFlip").addEventListener("click", (e) => {
        e.currentTarget.blur();
        if (filaFlashcards.length) setFlashFlipped(!flashFlipped);
      });
      $("btnFlashPrev").addEventListener("click", () => {
        if (!filaFlashcards.length) return;
        indiceFlash = (indiceFlash - 1 + filaFlashcards.length) % filaFlashcards.length;
        setFlashFlipped(false);
        renderizarFlashcard();
      });
      $("btnFlashNext").addEventListener("click", () => {
        if (!filaFlashcards.length) return;
        indiceFlash = (indiceFlash + 1) % filaFlashcards.length;
        setFlashFlipped(false);
        renderizarFlashcard();
      });
      $("sm2Buttons").addEventListener("click", (e) => {
        e.stopPropagation();
        const btn = e.target.closest("[data-q]");
        if (btn) avaliarFlash(Number(btn.dataset.q));
      });
      $("btnExcluirFlashAtual").addEventListener("click", (e) => {
        e.stopPropagation();
        const card = filaFlashcards[indiceFlash];
        if (card) excluirFlashcard(card.id);
      });
      $("btnNovoFlash").addEventListener("click", () => {
        const curMat = $("flashMateriaFiltro") ? $("flashMateriaFiltro").value : "";
        const curTop = $("flashTopicoFiltro") ? $("flashTopicoFiltro").value : "";
        if (curMat && $("nfMateria")) $("nfMateria").value = curMat;
        atualizarDatalistTopicos("nfTopicosDatalist", $("nfMateria") ? $("nfMateria").value : "");
        if (curTop && $("nfTopico")) $("nfTopico").value = curTop;
        $("formNovoFlash").style.display = "block";
        ($("nfTopico") && !$("nfTopico").value ? $("nfTopico") : $("nfFrente")).focus();
      });
      $("btnCancelarFlash").addEventListener("click", () => { $("formNovoFlash").style.display = "none"; });
      $("btnSalvarFlash").addEventListener("click", async () => {
        const materia = $("nfMateria").value || "Geral";
        const topico = ($("nfTopico") ? $("nfTopico").value.trim() : "") || "Geral";
        const frente = $("nfFrente").value.trim();
        const verso = $("nfVerso").value.trim();
        if (!frente || !verso) {
          showToast({ type: "warn", kicker: "CAMPOS OBRIGATÓRIOS", title: "Preencha frente e verso do cartão." });
          return;
        }
        const item = { id: "fc-" + Date.now(), materia, topico, frente, verso, reps: 0, interval: 0, ease: 2.5, dueDate: Date.now() };
        await dbPut("flashcards", item);
        flashcardsCache.push(item);
        recomputarIndiceTopicosFlash();
        atualizarLabelsMateriasFlash();
        atualizarSelectTopicoFlash();
        if ($("nfTopico")) $("nfTopico").value = "";
        $("nfFrente").value = "";
        $("nfVerso").value = "";
        $("formNovoFlash").style.display = "none";
        prepararFilaFlashcards(false);
        atualizarHUD();
        showToast({ type: "ok", kicker: "FLASHCARD", title: "Cartão salvo com sucesso.", desc: `${materia} › ${topico}` });
      });
      $("btnToggleDeckList").addEventListener("click", () => {
        const w = $("deckListWrap");
        w.style.display = w.style.display === "none" ? "block" : "none";
      });

      // Apostilas & PDFs
      $("selectApostila").addEventListener("change", () => {
        if ($("apBuscaInput")) $("apBuscaInput").value = "";
        renderizarApostila();
      });
      $("inputPdfFile").addEventListener("change", async (e) => {
        await importarArquivosPdf(e.target.files);
        e.target.value = "";
      });
      $("btnFecharPdf").addEventListener("click", fecharPdfViewer);
      const dz = $("pdfDropzone");
      dz.addEventListener("click", () => $("inputPdfFile").click());
      dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("dragover"); });
      dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
      dz.addEventListener("drop", async (e) => {
        e.preventDefault();
        dz.classList.remove("dragover");
        await importarArquivosPdf(e.dataTransfer.files);
      });
      window.addEventListener("beforeunload", () => {
        revogarPdfUrlAtual();
        salvarEstadoLocal();
      });

      // Videoaulas
      $("btnAddVideo").addEventListener("click", adicionarVideo);
      $("ytUrl").addEventListener("keydown", (e) => { if (e.key === "Enter") adicionarVideo(); });
      $("ytMateria").addEventListener("change", () => atualizarDatalistTopicos("ytTopicosDatalist", $("ytMateria").value));
      $("btnConcluirAula").addEventListener("click", concluirVideoAtivo);
      $("ytFiltroMateria").addEventListener("change", () => {
        atualizarSelectsFiltroVideos();
        renderizarVideos();
      });
      if ($("ytFiltroTopico")) $("ytFiltroTopico").addEventListener("change", renderizarVideos);
      if ($("ytBusca")) $("ytBusca").addEventListener("input", renderizarVideos);
      if ($("ytFiltroPendentes")) $("ytFiltroPendentes").addEventListener("change", renderizarVideos);
      if ($("btnLimparYtFiltro")) {
        $("btnLimparYtFiltro").addEventListener("click", () => {
          $("ytFiltroMateria").value = "";
          if ($("ytFiltroTopico")) $("ytFiltroTopico").value = "";
          if ($("ytBusca")) $("ytBusca").value = "";
          if ($("ytFiltroPendentes")) $("ytFiltroPendentes").checked = false;
          atualizarSelectsFiltroVideos();
          renderizarVideos();
        });
      }

      // Cronograma
      $("selectCarreira").addEventListener("change", (e) => {
        estado.carreiraAtiva = e.target.value;
        salvarEstadoLocal();
        renderizarCronograma();
      });
      $("btnNovaTarefaCrono").addEventListener("click", abrirModalNovaTarefaCrono);
      $("btnResetCrono").addEventListener("click", resetarSemanaCronograma);

      // Brevês
      document.querySelectorAll("#breveFilterToggle .seg-btn").forEach(btn => {
        btn.addEventListener("click", () => {
          breveFiltro = btn.dataset.bfilter;
          document.querySelectorAll("#breveFilterToggle .seg-btn").forEach(b => b.classList.toggle("active", b === btn));
          renderizarBreves();
        });
      });
      const bCatWrap = $("breveCatFilters");
      if (bCatWrap) {
        bCatWrap.addEventListener("click", (e) => {
          const btn = e.target.closest("[data-bcat]");
          if (!btn) return;
          breveCatFiltro = btn.dataset.bcat;
          renderizarBreves();
        });
      }
      const bRar = $("breveRarFiltro");
      if (bRar) bRar.addEventListener("change", () => { breveRarFiltro = bRar.value; renderizarBreves(); });
      const bBus = $("breveBusca");
      if (bBus) {
        let bTimer;
        bBus.addEventListener("input", () => {
          clearTimeout(bTimer);
          bTimer = setTimeout(() => { breveBusca = bBus.value; renderizarBreves(); }, 100);
        });
      }

      // Importador & Backup
      $("importFileInput").addEventListener("change", async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const txt = await file.text();
        $("importRawInput").value = txt.length > 5000 ? txt.slice(0, 5000) + "\n...(prévia truncada — arquivo completo carregado)" : txt;
        const hint = file.name.toLowerCase().endsWith(".csv") ? "csv" : file.name.toLowerCase().endsWith(".json") ? "json" : "auto";
        await executarImportacao(txt, hint);
        e.target.value = "";
      });
      $("btnImportarTexto").addEventListener("click", () => {
        executarImportacao($("importRawInput").value, $("importFormatSelect").value);
      });
      $("btnCancelarImport").addEventListener("click", () => { importAbortFlag = true; });

      $("btnModeloJson").addEventListener("click", () => {
        const sample = [{
          banca: "VUNESP", tipo: "me", materia: "Direito Penal", assunto: "Crimes contra a Administração",
          enunciado: "Exemplo de enunciado VUNESP sobre concussão (art. 316, CP).",
          alternativas: ["A) Corrupção passiva.", "B) Concussão.", "C) Prevaricação.", "D) Peculato.", "E) Excesso de exação."],
          correta: 1, comentario: "Art. 316, CP: exigir vantagem indevida."
        }];
        baixarArquivo("modelo-questoes-qgk.json", JSON.stringify(sample, null, 2), "application/json");
      });

      $("btnModeloCsv").addEventListener("click", () => {
        const csv = [
          "banca;materia;assunto;tipo;enunciado;a;b;c;d;e;correta;comentario",
          'VUNESP;Direito Penal;Tempo do Crime;me;"Qual teoria o CP adotou para o tempo do crime?";Ubiquidade;Atividade;Resultado;Mista;Nenhuma;B;"Art. 4º, CP: teoria da atividade."',
          'CEBRASPE;Processo Penal;Inquérito Policial;ce;"O delegado pode arquivar o inquérito policial.";Certo;Errado;;;;E;"Art. 17, CPP: vedado."'
        ].join("\n");
        baixarArquivo("modelo-questoes-qgk.csv", csv, "text/csv;charset=utf-8");
      });

      $("btnExportarBackup").addEventListener("click", async () => {
        const payload = typeof montarPayloadBackupAsync === "function" ? await montarPayloadBackupAsync() : montarPayloadBackup();
        baixarArquivo(`backup-qgk-tatico-${dataLocalStr()}.json`, JSON.stringify(payload, null, 2), "application/json");
        showToast({ type: "ok", kicker: "BACKUP", title: "Backup compacto JSON exportado." });
      });

      $("inputRestoreBackup").addEventListener("change", async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        e.target.value = "";
        try {
          const data = JSON.parse(await file.text());
          if (!data || typeof data !== "object" || (!data.estado && !Array.isArray(data.questoes))) {
            throw new Error("Estrutura de backup inválida.");
          }
          const ok = await showConfirm({
            title: "Restaurar backup?",
            message: "Isso substituirá seu progresso atual e mesclará/restaurará questões, flashcards, vídeos e anotações do arquivo selecionado.",
            confirmLabel: "Restaurar",
            danger: true
          });
          if (!ok) return;
          await aplicarPayloadBackup(data);
          if (typeof marcarDirtySyncGist === "function") marcarDirtySyncGist(2500);
          showToast({ type: "ok", kicker: "BACKUP RESTAURADO", title: "Dados recuperados com sucesso." });
        } catch (err) {
          showToast({ type: "err", kicker: "ERRO NO BACKUP", title: "Não foi possível restaurar", desc: err.message });
        }
      });

      $("btnResetProgresso").addEventListener("click", async () => {
        const ok = await showConfirm({
          title: "Resetar estatísticas e XP?",
          message: "Zera XP, patente, ofensiva, cronômetro, histórico de simulados, missões e brevês. Suas questões, PDFs, vídeos e flashcards permanecem salvos.",
          confirmLabel: "Zerar Estatísticas",
          danger: true
        });
        if (!ok) return;
        if (timerRodando) toggleTimer();
        const temaAtual = estado.tema;
        const somAtual = estado.somAtivo;
        estado = criarEstadoPadrao();
        estado.tema = temaAtual;
        estado.somAtivo = somAtual;
        brevesNotificadosSessao.clear();
        salvarEstadoLocal();
        questoesCache.forEach(q => { q.status = "nao_resolvida"; });
        const dbExisting = await dbGetAll("questoes");
        const keepCustom = dbExisting
          .filter(q => q && q.id && !seedIdSet.has(q.id) && !q._seedRef)
          .map(q => ({ ...q, status: "nao_resolvida" }));
        await dbClear("questoes");
        if (keepCustom.length) await dbBulkPut("questoes", keepCustom);
        recomputarStatsQuestoes();
        renderizarCronograma();
        renderizarBreves();
        aplicarFiltrosQuestoes();
        atualizarHUD();
        resetarChatCharlie();
        showToast({ type: "info", kicker: "MANUTENÇÃO", title: "Estatísticas reiniciadas." });
      });

      $("btnRestaurarInicial").addEventListener("click", async () => {
        const ok = await showConfirm({
          title: "Restaurar banco inicial?",
          message: "Substitui o banco de questões, flashcards e playlist de vídeos pelo pacote original QGK Tático (PDFs locais não serão apagados).",
          confirmLabel: "Restaurar",
          danger: true
        });
        if (!ok) return;
        await dbClear("questoes");
        await dbClear("flashcards");
        await dbClear("videos");
        await popularSeedsSeVazio(true);
        await recarregarCaches();
        showToast({ type: "ok", kicker: "BANCO RESTAURADO", title: "Conteúdo inicial restaurado." });
      });

      // Charlie I.A.
      $("charlieFab").addEventListener("click", () => {
        const d = $("charlieDrawer");
        d.classList.toggle("open");
        if (d.classList.contains("open")) $("charlieInput").focus();
      });
      $("btnFecharCharlie").addEventListener("click", () => $("charlieDrawer").classList.remove("open"));
      $("btnLimparCharlie").addEventListener("click", resetarChatCharlie);
      $("btnEnviarCharlie").addEventListener("click", () => enviarMensagemCharlie());
      $("charlieInput").addEventListener("keydown", (e) => { if (e.key === "Enter") enviarMensagemCharlie(); });
      $("charlieChips").addEventListener("click", (e) => {
        const chip = e.target.closest("[data-q]");
        if (chip) enviarMensagemCharlie(chip.dataset.q);
      });
      $("charlieMsgs").addEventListener("click", (e) => {
        const option = e.target.closest("[data-charlie-answer]");
        if (option) enviarMensagemCharlie(option.dataset.charlieAnswer);
      });

      // Atalhos globais de teclado (Flashcards & Questões)
      document.addEventListener("keydown", (e) => {
        if (isModalOpen()) return;
        const tag = (document.activeElement?.tagName || "").toUpperCase();
        if (["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return;
        if ((tag === "BUTTON" || tag === "A") && (e.code === "Space" || e.key === "Enter")) return;

        if (activeTab === "flashcards" && flashView === "study") {
          if (e.code === "Space" && filaFlashcards.length) {
            e.preventDefault();
            setFlashFlipped(!flashFlipped);
          } else if (flashFlipped && ["1", "2", "3", "4"].includes(e.key)) {
            e.preventDefault();
            avaliarFlash(Number(e.key));
          }
        } else if (activeTab === "questoes" && qView === "study" && questoesFiltradas.length) {
          const q = questoesFiltradas[indiceQuestao];
          const k = e.key.toUpperCase();
          const isCE = (q.tipo === "ce") || (q.alternativas && q.alternativas.length === 2);
          if (!qUI.respondida) {
            if (isCE && (k === "C" || k === "E")) selecionarAlternativa(k === "C" ? 0 : 1);
            else if (!isCE && ["A", "B", "C", "D", "E"].includes(k)) {
              const idx = ["A", "B", "C", "D", "E"].indexOf(k);
              if (idx < (q.alternativas || []).length) selecionarAlternativa(idx);
            } else if (e.key === "Enter" && qUI.selecionada !== null) {
              e.preventDefault();
              responderQuestao();
            }
          }
          if (e.key === "ArrowRight" && indiceQuestao < questoesFiltradas.length - 1) {
            indiceQuestao++; resetQuestionUI(); renderizarQuestaoAtual();
          } else if (e.key === "ArrowLeft" && indiceQuestao > 0) {
            indiceQuestao--; resetQuestionUI(); renderizarQuestaoAtual();
          }
        }
      });
    }

    function expandArchivePack(p) {
      if (!p) return [];
      const isCol = Array.isArray(p.cols) && p.cols.length >= 13 && Array.isArray(p.cols[0]);
      if (!isCol && !Array.isArray(p.r)) return [];
      const n = isCol ? p.cols[0].length : p.r.length;
      const L = ["A", "B", "C", "D", "E"];
      const out = new Array(n);
      for (let i = 0; i < n; i++) {
        const id = isCol ? p.cols[0][i] : p.r[i][0];
        const banca = p.b[isCol ? p.cols[1][i] : p.r[i][1]] || "";
        const isCE = (isCol ? p.cols[2][i] : p.r[i][2]) === 1;
        const materia = p.m[isCol ? p.cols[3][i] : p.r[i][3]] || "Geral";
        const assunto = p.a[isCol ? p.cols[4][i] : p.r[i][4]] || "Geral";
        const concurso = p.c[isCol ? p.cols[5][i] : p.r[i][5]] || "Outras Provas";
        const ano = (isCol ? p.cols[6][i] : p.r[i][6]) || null;
        const orgao = p.o[isCol ? p.cols[7][i] : p.r[i][7]] || "";
        const rawProva = isCol ? p.cols[8][i] : p.r[i][8];
        const prova = (isCol && Array.isArray(p.p)) ? (p.p[rawProva] || "") : (rawProva || "");
        const enunciado = (isCol ? p.cols[9][i] : p.r[i][9]) || "";
        const altsClean = (isCol ? p.cols[10][i] : p.r[i][10]) || [];
        const alts = isCE ? ["Certo", "Errado"] : altsClean.map((t, j) => `${L[j] || j + 1}) ${t}`);
        const correta = isCol ? p.cols[11][i] : p.r[i][11];
        const warnFlag = isCol ? p.cols[12][i] : p.r[i][12];
        const gab = isCE ? (correta === 0 ? "Certo" : "Errado") : (L[correta] || String(correta + 1));
        const isLegal = LEGAL_MATS_SET.has(materia);
        const warn = (warnFlag || (isLegal && (!ano || ano < 2020)))
          ? " ⚠ Questão jurídica anterior a 2020 (ou sem ano) — confira eventual atualização legislativa vigente."
          : "";
        out[i] = {
          id,
          banca,
          tipo: isCE ? "ce" : "me",
          materia,
          assunto,
          concurso,
          ano,
          orgao,
          prova,
          enunciado,
          alternativas: alts,
          correta,
          comentario: `Gabarito oficial: ${gab}. Prova: ${prova || concurso} (${banca || "acervo público"}).${warn}`,
          _isSeed: true,
          _tier: 2,
          _comentada: false
        };
      }
      return out;
    }

    function comTimeout(promise, ms, label) {
      return Promise.race([
        promise,
        new Promise((_, reject) => setTimeout(() => reject(new Error(`Timeout (${ms}ms): ${label}`)), ms))
      ]);
    }

    async function descompactarGzipSeguro(bytes) {
      if (typeof Blob !== "undefined" && Blob.prototype && typeof Blob.prototype.stream === "function") {
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
        return await new Response(stream).text();
      }
      const ds = new DecompressionStream("gzip");
      // Inicia a leitura ANTES de gravar para evitar deadlock por backpressure em buffers grandes.
      const readP = new Response(ds.readable).text();
      const writer = ds.writable.getWriter();
      const writeP = writer.write(bytes).then(() => writer.close());
      const [text] = await Promise.all([readP, writeP]);
      return text;
    }

    async function unpackArchivePack() {
      // Modo PWA modular: baixa 2 JSONs puros em paralelo (sem DecompressionStream nem base64 gigante).
      const hasInline = typeof QUESTOES_PACK_GZ_B64 === "string" && QUESTOES_PACK_GZ_B64.length > 0;
      if (window.__QGK_PWA_BUNDLE__ === true && !hasInline) {
        const urls = [1, 2, 3, 4].map(n => `./questoes-pack-${n}.json?v=${QGK_BUILD_VER}`);
        const packs = await comTimeout(
          Promise.all(urls.map(async (u) => {
            const resp = await fetch(u);
            if (!resp || !resp.ok) throw new Error(`HTTP ${resp ? resp.status : 0} em ${u}`);
            return await resp.json();
          })),
          35000,
          "fetch packs PWA"
        );
        return packs.reduce((acc, pk) => acc.concat(expandArchivePack(pk)), []);
      }
      // Modo arquivo único offline (qgk-tatico.html)
      const b85El = document.getElementById("qgkPackB85");
      if (typeof DecompressionStream === "undefined") {
        throw new Error("DecompressionStream indisponível neste navegador");
      }
      let bytes = null;
      if (b85El && b85El.textContent && typeof window.__qgkDecodeB85 === "function") {
        const rawB85 = b85El.textContent;
        b85El.textContent = "";
        b85El.remove();
        bytes = window.__qgkDecodeB85(rawB85);
      } else if (hasInline) {
        const bin = atob(QUESTOES_PACK_GZ_B64);
        bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      } else {
        return [];
      }
      const jsonText = await comTimeout(descompactarGzipSeguro(bytes), 30000, "DecompressionStream");
      return expandArchivePack(JSON.parse(jsonText));
    }

    function buildCoreCatalog() {
      coreCatalog = QUESTOES_INICIAIS.map(q => {
        const conc = classificarConcurso(q);
        const isOf = conc === "PM-SP" || conc === "Guarda Municipal (SP)";
        return {
          ...q,
          tipo: q.tipo || ((q.alternativas && q.alternativas.length === 2) ? "ce" : "me"),
          _isSeed: true,
          _tier: isOf ? 0 : 1,
          _comentada: true
        };
      });
      seedCatalog = coreCatalog.slice();
      seedIdSet = new Set();
      for (let i = 0; i < seedCatalog.length; i++) seedIdSet.add(seedCatalog[i].id);
    }

    function carregarAcervoEmSegundoPlano() {
      if (archiveLoaded || archiveLoading) return archiveLoadPromise || Promise.resolve();
      archiveLoading = true;
      archiveFailed = false;
      atualizarHUD();
      archiveLoadPromise = (async () => {
        try {
          const archive = await unpackArchivePack();
          if (archive && archive.length) {
            seedCatalog = coreCatalog.concat(archive);
            seedIdSet = new Set();
            for (let i = 0; i < seedCatalog.length; i++) seedIdSet.add(seedCatalog[i].id);
            archiveLoaded = true;
            archiveLoading = false;
            const rows = await dbGetAll("questoes").catch(() => []);
            const curQId = questoesFiltradas[indiceQuestao] ? questoesFiltradas[indiceQuestao].id : null;
            const keptUI = (qUI.selecionada !== null || qUI.respondida || qUI.riscadas.size > 0 || qUI.mostrarComentario);
            questoesCache = montarQuestoesCache(rows);
            recomputarStatsQuestoes();
            popularSelectsDinamicos(true);
            // Reaplica filtros sem apagar seleção se o usuário já começou a responder uma questão.
            const assunto = $("filtroAssunto") ? $("filtroAssunto").value : "";
            const base = [];
            const out = [];
            for (let i = 0; i < questoesCache.length; i++) {
              const q = questoesCache[i];
              if (!passaFiltrosQuestaoSemAssunto(q)) continue;
              base.push(q);
              if (!assunto || q.assunto === assunto) out.push(q);
            }
            questoesFiltradas = out;
            if (curQId) {
              const newIdx = out.findIndex(q => q.id === curQId);
              if (newIdx >= 0) indiceQuestao = newIdx;
              else { indiceQuestao = 0; resetQuestionUI(); }
            }
            if (!keptUI) resetQuestionUI();
            renderizarQuestaoAtual();
            renderizarChipsTopicosQuestoes(base);
            if (qView === "topics") renderizarDiretorioTopicosQuestoes(base);
            atualizarHUD();
            atualizarContagemSimulado();
            atualizarStatsImportador();
            // Pede ao Service Worker para garantir os 2 packs em cache offline já na 1ª visita.
            if (window.__QGK_PWA_BUNDLE__ === true && "serviceWorker" in navigator) {
              navigator.serviceWorker.ready.then(reg => {
                if (reg && reg.active) reg.active.postMessage({ type: "CACHE_PACKS" });
              }).catch(() => {});
            }
          } else {
            archiveLoading = false;
            atualizarHUD();
          }
        } catch (err) {
          console.warn("[QGK] Acervo extra não carregado (seguindo com 620 comentadas):", err);
          archiveLoading = false;
          archiveFailed = true;
          atualizarHUD();
        }
      })();
      return archiveLoadPromise;
    }

    function montarQuestoesCache(dbRows) {
      const deltaMap = new Map();
      const custom = [];
      for (let i = 0; i < dbRows.length; i++) {
        const r = dbRows[i];
        if (!r || !r.id) continue;
        if (seedIdSet.has(r.id)) {
          const st = r.status || r.ultimoStatus;
          if (st && st !== "nao_resolvida") deltaMap.set(r.id, st);
        } else if (!r._seedRef) {
          custom.push({
            ...r,
            status: r.status || r.ultimoStatus || "nao_resolvida",
            tipo: r.tipo || ((r.alternativas && r.alternativas.length === 2) ? "ce" : "me"),
            _isSeed: false,
            _tier: 1,
            _comentada: Boolean(r.comentario && r.comentario.length > 0)
          });
        }
      }
      const list = new Array(custom.length + seedCatalog.length);
      let k = 0;
      for (let i = 0; i < custom.length; i++) list[k++] = custom[i];
      for (let i = 0; i < seedCatalog.length; i++) {
        const s = seedCatalog[i];
        s.status = deltaMap.get(s.id) || "nao_resolvida";
        list[k++] = s;
      }
      list.sort((a, b) => (a._tier - b._tier) || ((b.ano || 0) - (a.ano || 0)));
      return list;
    }

    function recomputarStatsQuestoes() {
      const map = new Map();
      const tMap = new Map();
      let vun = 0;
      let com = 0;
      for (let i = 0; i < questoesCache.length; i++) {
        const q = questoesCache[i];
        const m = q.materia || "Geral";
        let st = map.get(m);
        if (!st) { st = { total: 0, vunesp: 0, respondidas: 0 }; map.set(m, st); }
        st.total++;
        if ((q.banca || "").toUpperCase() === "VUNESP") { st.vunesp++; vun++; }
        if (q.status && q.status !== "nao_resolvida") st.respondidas++;
        if (q._comentada) com++;
        const tk = chaveTopico(m, q.assunto || "Geral");
        tMap.set(tk, (tMap.get(tk) || 0) + 1);
      }
      questoesStatsByMat = map;
      qCountByTopic = tMap;
      questoesVunespTotal = vun;
      questoesComentadasTotal = com;
    }

    async function popularSeedsSeVazio(forcar = false) {
      let novosFlashcards = 0;
      const fExist = forcar ? [] : await dbGetAll("flashcards");
      const agora = Date.now();
      if (!fExist.length) {
        await dbBulkPut("flashcards", FLASHCARDS_INICIAIS.map(f => ({ ...f, reps: 0, interval: 0, ease: 2.5, dueDate: agora })));
      } else {
        const seedFMap = new Map(FLASHCARDS_INICIAIS.map(f => [f.id, f]));
        const idsF = new Set();
        const patchedF = [];
        for (let i = 0; i < fExist.length; i++) {
          const f = fExist[i];
          if (!f || !f.id) continue;
          idsF.add(f.id);
          const seed = seedFMap.get(f.id);
          if (seed && seed.topico && (!f.topico || !String(f.topico).trim())) {
            patchedF.push({ ...f, topico: seed.topico });
          }
        }
        if (patchedF.length) await dbBulkPut("flashcards", patchedF);
        const faltF = FLASHCARDS_INICIAIS
          .filter(f => !idsF.has(f.id))
          .map(f => ({ ...f, reps: 0, interval: 0, ease: 2.5, dueDate: agora }));
        if (faltF.length) {
          await dbBulkPut("flashcards", faltF);
          novosFlashcards = faltF.length;
        }
      }
      let novosVideos = 0;
      const vExist = forcar ? [] : await dbGetAll("videos");
      if (!vExist.length) {
        await dbBulkPut("videos", VIDEOS_INICIAIS.map(v => ({ ...v })));
      } else {
        const seedVMap = new Map(VIDEOS_INICIAIS.map(v => [v.id, v]));
        const idsV = new Set();
        const ytIdsV = new Set();
        const patchedV = [];
        for (let i = 0; i < vExist.length; i++) {
          const v = vExist[i];
          if (!v || !v.id) continue;
          idsV.add(v.id);
          if (v.ytId) ytIdsV.add(v.ytId);
          const s = seedVMap.get(v.id);
          if (s && ((!v.topico && s.topico) || (!v.canal && s.canal) || (!v.duracao && s.duracao))) {
            patchedV.push({
              ...v,
              topico: v.topico || s.topico || "",
              canal: v.canal || s.canal || "",
              duracao: v.duracao || s.duracao || ""
            });
          }
        }
        if (patchedV.length) await dbBulkPut("videos", patchedV);
        const faltV = VIDEOS_INICIAIS
          .filter(v => !idsV.has(v.id) && !ytIdsV.has(v.ytId))
          .map(v => ({ ...v }));
        if (faltV.length) {
          await dbBulkPut("videos", faltV);
          novosVideos = faltV.length;
        }
      }
      // Detecta migração v1–v3 -> v4+ (preservando progresso e sem disparar falso aviso em v4.0/4.1 -> v4.2)
      let migrouV4 = false;
      if (!forcar) {
        const prevFlag = safeStorage.get("qgk_tatico_ver");
        if (prevFlag !== "4" && prevFlag !== "4.1" && prevFlag !== "4.2" && (fExist.length > 0 || (await dbGetAll("questoes")).length > 0)) {
          migrouV4 = true;
        }
        safeStorage.set("qgk_tatico_ver", "4.2");
      }
      return { novosFlashcards, novosVideos, migrouV4 };
    }

    async function recarregarCaches() {
      questoesCache = montarQuestoesCache(await dbGetAll("questoes"));
      recomputarStatsQuestoes();
      flashcardsCache = await dbGetAll("flashcards");
      recomputarIndiceTopicosFlash();
      videosCache = await dbGetAll("videos");
      pdfsCache = await dbGetAll("pdfs");
      const notas = await dbGetAll("anotacoes");
      anotacoesMap = new Map(notas.map(n => [n.questaoId, n]));
      if (typeof recarregarCachesV43 === "function") await recarregarCachesV43();

      popularSelectsDinamicos(false);
      aplicarFiltrosQuestoes();
      prepararFilaFlashcards(true);
      renderizarListaPdfs();
      selecionarVideo(ordenarVideosCatalogo(videosCache)[0]?.id || null);
      renderizarCronograma();
      renderizarBreves();
      atualizarHUD();
      resetarChatCharlie();
    }

    window.__qgkOnChartJsLoad = () => {
      if (activeTab === "painel") renderizarGraficoMaterias();
    };

    /* =========================================================================
       16. BOOTSTRAP
       ========================================================================= */
    function atualizarStatusPwaUI(swStateText = "") {
      const badge = $("pwaStatusBadge");
      const desc = $("pwaStatusDesc");
      const meta = $("pwaSwMeta");
      const isStandalone = window.matchMedia && (window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true);
      const isPwaBundle = window.__QGK_PWA_BUNDLE__ === true;
      const isSecureHttp = location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1";
      if (!badge) return;
      if (isStandalone) {
        badge.textContent = "INSTALADO (APP)";
        badge.className = "tag tag-green mono";
        if (desc) desc.textContent = "Você está executando o QGK Tático como aplicativo instalado em modo standalone offline-first.";
      } else if (deferredInstallPrompt) {
        badge.textContent = "PRONTO P/ INSTALAR";
        badge.className = "tag tag-gold mono";
        if (desc) desc.textContent = "Seu navegador suporta instalação direta! Clique em 'Instalar Aplicativo' para fixar na tela inicial.";
      } else if (isPwaBundle && isSecureHttp) {
        badge.textContent = "PWA ATIVO";
        badge.className = "tag tag-green mono";
        if (desc) desc.textContent = "Service Worker e Manifesto carregados. Use o menu do navegador ('Instalar app' ou 'Adicionar à Tela de Início') se o botão não aparecer.";
      } else {
        badge.textContent = "ARQUIVO LOCAL";
        badge.className = "tag mono";
        if (desc) desc.textContent = "Você abriu o arquivo HTML único. Ele já funciona 100% offline! Para instalar como ícone de app (PWA), abra o pacote qgk-tatico-pwa via HTTPS ou servidor local.";
      }
      if (meta && swStateText) meta.textContent = `v${QGK_APP_VER} · ${swStateText}`;
    }

    async function dispararInstalacaoPwa() {
      if (!deferredInstallPrompt) {
        abrirAjudaPwa();
        return;
      }
      deferredInstallPrompt.prompt();
      try {
        const res = await deferredInstallPrompt.userChoice;
        if (res && res.outcome === "accepted") {
          showToast({ type: "ok", kicker: "APLICATIVO", title: "Instalação do QGK Tático iniciada!" });
        }
      } catch (_) {}
      deferredInstallPrompt = null;
      if ($("btnInstallPwa")) $("btnInstallPwa").style.display = "none";
      if ($("btnInstallPwaCard")) $("btnInstallPwaCard").style.display = "none";
      atualizarStatusPwaUI();
    }

    function abrirAjudaPwa() {
      showModal({
        title: "Como instalar o QGK Tático como App (PWA)",
        bodyHtml: `
          <div style="font-size:13px; line-height:1.6; color:var(--text-secondary);">
            <p><strong>1. Android (Chrome / Edge):</strong> abra o link da pasta <code>qgk-tatico-pwa</code> hospedada (HTTPS), toque no botão <strong>Instalar App</strong> no topo ou no menu <strong>⋮ → Adicionar à tela inicial / Instalar aplicativo</strong>.</p>
            <p style="margin-top:8px;"><strong>2. iPhone / iPad (Safari):</strong> abra o link HTTPS no Safari, toque em <strong>Compartilhar (□↑) → Adicionar à Tela de Início</strong>.</p>
            <p style="margin-top:8px;"><strong>3. PC (Chrome / Edge):</strong> acesse via HTTPS ou rode <code>python -m http.server 8080</code> dentro de <code>qgk-tatico-pwa</code> e abra <code>http://localhost:8080</code>. Clique no ícone de instalação na barra de endereço.</p>
            <p style="margin-top:8px;"><strong>4. Hospedagem gratuita:</strong> arraste a pasta <code>qgk-tatico-pwa</code> no <em>Netlify Drop</em> ou publique no <em>GitHub Pages</em> / <em>Vercel</em> para ter seu link HTTPS pessoal.</p>
          </div>
        `,
        buttons: [{ label: "Entendi", cls: "btn-red" }]
      });
    }

    function inicializarPWA() {
      const syncOnline = () => {
        const b = $("offlineBanner");
        if (b) b.hidden = navigator.onLine !== false;
      };
      syncOnline();
      window.addEventListener("online", syncOnline);
      window.addEventListener("offline", syncOnline);

      const bTop = $("btnInstallPwa");
      const bCard = $("btnInstallPwaCard");
      const bHelp = $("btnPwaHelp");
      const bRel = $("btnReloadPwa");
      const bDis = $("btnDismissPwa");
      if (bTop) bTop.addEventListener("click", dispararInstalacaoPwa);
      if (bCard) bCard.addEventListener("click", dispararInstalacaoPwa);
      if (bHelp) bHelp.addEventListener("click", abrirAjudaPwa);
      if (bRel) {
        bRel.addEventListener("click", () => {
          if (pwaWaitingWorker) pwaWaitingWorker.postMessage({ type: "SKIP_WAITING" });
          else location.reload();
        });
      }
      if (bDis) bDis.addEventListener("click", () => { const t = $("pwaUpdateToast"); if (t) t.hidden = true; });

      window.addEventListener("beforeinstallprompt", (e) => {
        e.preventDefault();
        deferredInstallPrompt = e;
        if (bTop) bTop.style.display = "";
        if (bCard) bCard.style.display = "";
        atualizarStatusPwaUI();
      });

      window.addEventListener("appinstalled", () => {
        deferredInstallPrompt = null;
        if (bTop) bTop.style.display = "none";
        if (bCard) bCard.style.display = "none";
        atualizarStatusPwaUI();
        showToast({ type: "ok", kicker: "APP INSTALADO", title: "QGK Tático salvo no seu dispositivo!" });
      });

      const isPwaBundle = window.__QGK_PWA_BUNDLE__ === true;
      const isSecureHttp = location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1";
      if (isPwaBundle && "serviceWorker" in navigator && isSecureHttp) {
        try {
          navigator.serviceWorker.register("./sw.js", { scope: "./", updateViaCache: "none" }).then(reg => {
            try { reg.update().catch(() => {}); } catch (_) {}
            const state = reg.active ? "ativo (cache offline pronto)" : reg.installing ? "instalando cache..." : "registrado";
            atualizarStatusPwaUI(`Service Worker: ${state}`);
            if (reg.waiting) {
              pwaWaitingWorker = reg.waiting;
              const t = $("pwaUpdateToast");
              if (t) t.hidden = false;
            }
            reg.addEventListener("updatefound", () => {
              const nw = reg.installing;
              if (!nw) return;
              nw.addEventListener("statechange", () => {
                if (nw.state === "installed" && navigator.serviceWorker.controller) {
                  pwaWaitingWorker = nw;
                  const t = $("pwaUpdateToast");
                  if (t) t.hidden = false;
                } else if (nw.state === "activated") {
                  atualizarStatusPwaUI("Service Worker: ativo (cache offline pronto)");
                }
              });
            });
          }).catch(() => {
            atualizarStatusPwaUI("Service Worker: indisponível neste host");
          });
          const hadController = Boolean(navigator.serviceWorker.controller);
          let refreshing = false;
          navigator.serviceWorker.addEventListener("controllerchange", () => {
            if (!hadController || refreshing) return;
            refreshing = true;
            location.reload();
          });
        } catch (_) {
          atualizarStatusPwaUI("Service Worker: inativo");
        }
      } else {
        atualizarStatusPwaUI(isPwaBundle ? "Service Worker: requer HTTPS ou localhost" : "Service Worker: modo arquivo único offline");
      }
    }

    /* =========================================================================
       18. MÓDULOS v4.3.0 — MISSÃO DIÁRIA, SPRINT (FLUXO A/B) & REDAÇÃO
       ========================================================================= */
    let recuperacaoCache = [];
    let sprintsCache = [];
    let redacoesCache = [];
    let alertasRedacaoCache = [];
    let repertoriosCustomCache = [];
    let v43EventosVinculados = false;
    let qIdMapRef = new Map();
    let qIdMapLen = -1;

    let sprintConfig = { tamanho: 12, antecipar: false, incluirEstab: false };
    let sprintRecFilter = "vencidos";
    let sprintLowerTab = "fila";
    let sprintSession = null;
    let sprintTimerInt = null;

    let redHistFilter = "todos";
    let redAtual = null;
    let redTemaAtual = null;
    let redMicroAtual = null;
    let redAutosaveTimer = null;
    let redTimerSec = 3600;
    let redTimerTotal = 3600;
    let redTimerRunning = false;
    let redTimerInt = null;
    let redUltimaAnalise = null;

    function normTxt(s) {
      return String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    }

    function escapeRegex(s) {
      return String(s || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }

    function fmtMMSS(seg) {
      const n = Math.max(0, Math.floor(seg || 0));
      const m = String(Math.floor(n / 60)).padStart(2, "0");
      const s = String(n % 60).padStart(2, "0");
      return `${m}:${s}`;
    }

    function fmtHoraLocal(ts) {
      try {
        const d = new Date(ts || Date.now());
        return d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
      } catch (_) { return "--:--"; }
    }

    function uid(prefix) {
      return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    }

    function getQuestaoById(id) {
      if (!id) return null;
      if (qIdMapLen !== questoesCache.length) {
        qIdMapRef = new Map();
        for (let i = 0; i < questoesCache.length; i++) qIdMapRef.set(questoesCache[i].id, questoesCache[i]);
        qIdMapLen = questoesCache.length;
      }
      return qIdMapRef.get(id) || null;
    }

    function labelCriterio(id) {
      const c = REDACAO_CRITERIOS.find(x => x.id === id);
      return c ? c.nome : "Redação";
    }

    function estagioLabel(est) {
      if (est <= 1) return "D+1";
      if (est === 2) return "D+3";
      if (est === 3) return "D+7";
      return "D+14";
    }

    function gerarRegra3LinhasPadrao(item) {
      const base = String(item.comentario || item.verso || item.descricao || "").replace(/\s+/g, " ").trim();
      const frases = base.split(/(?<=[.!?])\s+/).filter(Boolean);
      const cut = (s, n) => {
        if (!s || s.length <= n) return s;
        const sp = s.lastIndexOf(" ", n);
        return s.slice(0, sp > n * 0.5 ? sp : n).replace(/[,;:\s]+$/, "") + "…";
      };
      const l1 = frases[0] ? cut(frases[0], 165) : `Revisar o fundamento principal de ${item.topico || item.materia || "o tema"}.`;
      const l2 = frases[1] ? cut(frases[1], 165) : "Atenção às palavras restritivas ('sempre', 'nunca', 'salvo', 'exceto') e exceções da norma.";
      const l3 = frases[2] ? cut(frases[2], 165) : `Na próxima questão de ${item.topico || item.materia || "este assunto"}, confirmar a regra antes de marcar.`;
      return [l1, l2, l3];
    }

    async function recarregarCachesV43() {
      try {
        recuperacaoCache = await dbGetAll("recuperacao");
        sprintsCache = (await dbGetAll("sprints")).sort((a, b) => (b.concluidoEm || 0) - (a.concluidoEm || 0));
        redacoesCache = (await dbGetAll("redacoes")).sort((a, b) => (b.atualizadoEm || 0) - (a.atualizadoEm || 0));
        alertasRedacaoCache = (await dbGetAll("alertas_redacao")).sort((a, b) => {
          if (!!a.ativo !== !!b.ativo) return a.ativo ? -1 : 1;
          return (b.ocorrencias || 1) - (a.ocorrencias || 1) || (b.atualizadoEm || 0) - (a.atualizadoEm || 0);
        });
        repertoriosCustomCache = await dbGetAll("repertorios");
      } catch (err) {
        console.warn("[QGK v4.3] Erro ao carregar caches estendidos:", err);
        recuperacaoCache = recuperacaoCache || [];
        sprintsCache = sprintsCache || [];
        redacoesCache = redacoesCache || [];
        alertasRedacaoCache = alertasRedacaoCache || [];
        repertoriosCustomCache = repertoriosCustomCache || [];
      }

      // Importação única e não destrutiva de questões já erradas em versões anteriores
      if (!safeStorage.get("qgk_rec_backfill_v43")) {
        const existentes = new Set(recuperacaoCache.map(r => r.id));
        const novos = [];
        const hoje = estado.diaAtual || dataLocalStr();
        for (let i = 0; i < questoesCache.length; i++) {
          const q = questoesCache[i];
          if (q.status === "errada") {
            const rid = `rec-q-${q.id}`;
            if (!existentes.has(rid)) {
              novos.push({
                id: rid, tipo: "questao", origem: "banco", questaoId: q.id,
                materia: q.materia || "Geral", topico: q.assunto || "Geral",
                enunciado: (q.enunciado || "").slice(0, 180),
                streakDias: 0, ultimoAcertoDia: null, estabilizado: false,
                estagio: 1, dueDia: hoje, errosTotal: 1, acertosTotal: 0,
                regra3Linhas: gerarRegra3LinhasPadrao(q), atualizadoEm: Date.now()
              });
            }
          }
        }
        if (novos.length) {
          try { await dbBulkPut("recuperacao", novos); } catch (_) {}
          recuperacaoCache = recuperacaoCache.concat(novos);
        }
        safeStorage.set("qgk_rec_backfill_v43", "1");
      }
      atualizarBadgesV43();
    }

    async function registrarErroRecuperacao(q, origem = "banco") {
      if (!q || !q.id) return;
      const rid = `rec-q-${q.id}`;
      const hoje = estado.diaAtual || dataLocalStr();
      const amanha = somarDiasStr(hoje, 1);
      const prev = recuperacaoCache.find(r => r.id === rid);
      const reg = prev ? {
        ...prev,
        origem: origem || prev.origem,
        materia: q.materia || prev.materia,
        topico: q.assunto || prev.topico,
        enunciado: (q.enunciado || prev.enunciado || "").slice(0, 180),
        streakDias: 0,
        ultimoAcertoDia: null,
        estabilizado: false,
        estagio: 1,
        dueDia: amanha,
        errosTotal: (prev.errosTotal || 0) + 1,
        atualizadoEm: Date.now()
      } : {
        id: rid, tipo: "questao", origem, questaoId: q.id,
        materia: q.materia || "Geral", topico: q.assunto || "Geral",
        enunciado: (q.enunciado || "").slice(0, 180),
        streakDias: 0, ultimoAcertoDia: null, estabilizado: false,
        estagio: 1, dueDia: amanha, errosTotal: 1, acertosTotal: 0,
        regra3Linhas: gerarRegra3LinhasPadrao(q),
        atualizadoEm: Date.now()
      };
      try { await dbPut("recuperacao", reg); } catch (_) {}
      const idx = recuperacaoCache.findIndex(r => r.id === rid);
      if (idx >= 0) recuperacaoCache[idx] = reg; else recuperacaoCache.push(reg);
      atualizarBadgesV43();
    }

    function contarSprintPendencias() {
      const hoje = estado.diaAtual || dataLocalStr();
      const agora = Date.now();
      let errosVenc = 0, errosD1 = 0, errosD3 = 0, errosD7 = 0, errosAgend = 0;
      let redCardsVenc = 0, estabilizados = 0;
      for (let i = 0; i < recuperacaoCache.length; i++) {
        const r = recuperacaoCache[i];
        if (r.estabilizado) { estabilizados++; continue; }
        const venc = !r.dueDia || r.dueDia <= hoje;
        if (r.tipo === "redacao") {
          if (venc) redCardsVenc++;
        } else {
          if (venc) {
            errosVenc++;
            if (r.estagio <= 1) errosD1++;
            else if (r.estagio === 2) errosD3++;
            else errosD7++;
          } else {
            errosAgend++;
          }
        }
      }
      let flashSm2Venc = 0, flashRedVenc = 0;
      for (let i = 0; i < flashcardsCache.length; i++) {
        const f = flashcardsCache[i];
        if ((f.dueDate || 0) <= agora) {
          if (f.origem === "redacao") flashRedVenc++;
          else flashSm2Venc++;
        }
      }
      const redTotalVenc = redCardsVenc + flashRedVenc;
      return {
        errosVenc, errosD1, errosD3, errosD7, errosAgend,
        flashSm2Venc, redCardsVenc, flashRedVenc, redTotalVenc,
        estabilizados,
        totalVenc: errosVenc + flashSm2Venc + redTotalVenc
      };
    }

    function calcularStatusMissaoDia() {
      const d = estado.diario || criarDiarioPadrao();
      const b1Done = (d.sprints || 0) >= 1;
      const b2Done = (d.questoes || 0) >= 10 || (d.simulados || 0) >= 1;
      const b3Done = (d.redacoes || 0) >= 1 || (d.microTreinos || 0) >= 1;
      const doneCount = (b1Done ? 1 : 0) + (b2Done ? 1 : 0) + (b3Done ? 1 : 0);
      const b1Frac = b1Done ? 1 : 0;
      const b2Frac = b2Done ? 1 : Math.min(0.9, (d.questoes || 0) / 10);
      const b3Frac = b3Done ? 1 : (redacoesCache.some(r => r.status === "rascunho" && (r.texto || "").trim().length > 40) ? 0.35 : 0);
      const pct = doneCount === 3 ? 100 : Math.round(((b1Frac + b2Frac + b3Frac) / 3) * 100);
      return { b1Done, b2Done, b3Done, doneCount, pct };
    }

    function atualizarBadgesV43() {
      const st = calcularStatusMissaoDia();
      const bM = $("badgeMissaoDia");
      if (bM) {
        bM.textContent = `${st.doneCount}/3`;
        bM.classList.toggle("hot", st.doneCount < 3);
        bM.classList.toggle("gold", st.doneCount === 3);
      }
      const pend = contarSprintPendencias();
      const bS = $("badgeSprintDue");
      if (bS) {
        const cap = Math.min(99, pend.errosVenc + pend.redTotalVenc + (pend.flashSm2Venc > 0 ? Math.min(sprintConfig.tamanho, pend.flashSm2Venc) : 0));
        bS.textContent = String(pend.errosVenc + pend.redTotalVenc > 0 ? Math.min(99, pend.errosVenc + pend.redTotalVenc) : cap);
        bS.classList.toggle("hot", pend.errosVenc > 0 || pend.redTotalVenc > 0);
      }
      const ativos = alertasRedacaoCache.filter(a => a.ativo).length;
      const bR = $("badgeRedacaoAlertas");
      if (bR) {
        bR.textContent = ativos > 0 ? `${ativos} ⚠` : String(REDACAO_TEMAS.length);
        bR.classList.toggle("gold", ativos > 0);
      }
    }

    function atualizarUIV43() {
      atualizarBadgesV43();
      if (activeTab === "missao-dia") renderizarMissaoDia();
      if (activeTab === "sprint" && !sprintSession) renderizarSprintA1();
      if (activeTab === "redacao" && !redAtual) renderizarRedacaoHub();
    }

    /* -------------------------------------------------------------------------
       18.1 MÓDULO 1 — MISSÃO DIÁRIA
       ------------------------------------------------------------------------- */
    function obterTemaRecomendado() {
      const praticados = new Set(redacoesCache.map(r => r.temaId));
      const naoFeito = REDACAO_TEMAS.find(t => !praticados.has(t.id));
      if (naoFeito) return naoFeito;
      // Rotaciona pelo dia do mês
      const diaNum = parseInt((estado.diaAtual || "2026-01-01").slice(-2), 10) || 1;
      return REDACAO_TEMAS[(diaNum - 1) % REDACAO_TEMAS.length];
    }

    function renderizarMissaoDia() {
      if (!$("tab-missao-dia")) return;
      const d = estado.diario || criarDiarioPadrao();
      const st = calcularStatusMissaoDia();
      const pend = contarSprintPendencias();
      const pat = obterPatente(estado.xp);
      const hoje = estado.diaAtual || dataLocalStr();

      $("missaoDiaData").textContent = formatarDataBr(hoje).toUpperCase();
      $("missaoStatusTag").textContent = st.doneCount === 3 ? "3 / 3 CONCLUÍDA ✓" : `${st.doneCount} / 3 BLOCOS`;
      $("missaoStatusTag").className = `tag mono ${st.doneCount === 3 ? "tag-green" : "tag-red"}`;
      $("missaoStreakTag").textContent = `OFENSIVA ${estado.streak}d`;
      $("missaoPatenteTag").textContent = `${pat.nome.toUpperCase()} · ${estado.xp} XP`;

      $("missaoPctBig").textContent = `${st.pct}%`;
      $("missaoPctBig").classList.toggle("done", st.doneCount === 3);
      $("missaoXpSub").textContent = `faltam ${Math.max(0, pat.prox - estado.xp)} XP p/ promoção`;
      $("missaoProgressFill").style.width = `${st.pct}%`;
      $("missaoProgressFill").className = `progress-fill ${st.doneCount === 3 ? "green" : st.pct >= 50 ? "gold" : "red"}`;

      if (st.doneCount === 3) {
        $("missaoHeroMsg").textContent = "Missão diária cumprida com excelência! Todos os 3 blocos táticos foram concluídos hoje.";
      } else if (!st.b1Done) {
        $("missaoHeroMsg").textContent = "Comece pelo Bloco 1 (Sprint de Memorização) para recuperar erros vencidos e consolidar o SM-2.";
      } else if (!st.b2Done) {
        $("missaoHeroMsg").textContent = `Sprint concluído! Agora avance no Bloco 2: faltam ${Math.max(0, 10 - (d.questoes || 0))} questão(ões) ou 1 simulado.`;
      } else {
        $("missaoHeroMsg").textContent = "Reta final! Conclua uma redação, estudo de caso ou Micro-Treino de 15 min no Bloco 3.";
      }

      // Stepper
      const s1 = $("missaoStep1"), s2 = $("missaoStep2"), s3 = $("missaoStep3");
      s1.className = `missao-step ${st.b1Done ? "done" : "active"}`;
      s2.className = `missao-step ${st.b2Done ? "done" : (st.b1Done ? "active" : "")}`;
      s3.className = `missao-step ${st.b3Done ? "done" : (st.b1Done && st.b2Done ? "active" : "")}`;
      $("missaoStep1Sub").textContent = st.b1Done ? `${d.sprints} sprint(s) hoje ✓` : `${Math.min(sprintConfig.tamanho, pend.totalVenc)} itens na fila`;
      $("missaoStep2Sub").textContent = st.b2Done ? `${d.questoes} Q · ${d.simulados} sim ✓` : `${d.questoes || 0}/10 questões`;
      $("missaoStep3Sub").textContent = st.b3Done ? `${(d.redacoes || 0) + (d.microTreinos || 0)} concluída(s) ✓` : "Pendente";

      // Bloco 1
      $("missaoBloco1Card").classList.toggle("is-done", st.b1Done);
      $("missaoB1Badge").textContent = st.b1Done ? "Concluído ✓" : "Pendente";
      $("missaoB1Badge").className = `tag ${st.b1Done ? "tag-green" : "tag-red"}`;
      $("missaoB1Erros").textContent = String(pend.errosVenc);
      $("missaoB1Flash").textContent = String(pend.flashSm2Venc);
      $("missaoB1Red").textContent = String(pend.redTotalVenc);
      $("missaoB1Pills").innerHTML = [
        `<span class="qgk-pill ${pend.errosD1 ? "red" : ""}">D+1: ${pend.errosD1}</span>`,
        `<span class="qgk-pill ${pend.errosD3 ? "gold" : ""}">D+3: ${pend.errosD3}</span>`,
        `<span class="qgk-pill ${pend.errosD7 ? "blue" : ""}">D+7: ${pend.errosD7}</span>`,
        `<span class="qgk-pill">Agendados: ${pend.errosAgend}</span>`,
        `<span class="qgk-pill green">Estabilizados: ${pend.estabilizados}</span>`
      ].join("");
      const sprintHoje = sprintsCache.find(s => s.dia === hoje);
      $("missaoB1Note").textContent = sprintHoje
        ? `Último sprint hoje: ${sprintHoje.acertos}/${sprintHoje.totalItens} acertos · ${sprintHoje.estabilizados} estabilizado(s) (${fmtMMSS(sprintHoje.duracaoSeg)}).`
        : `Fila sugerida: ${Math.min(sprintConfig.tamanho, pend.totalVenc)} item(ns) · tempo estimado ~${Math.max(2, Math.round(Math.min(sprintConfig.tamanho, pend.totalVenc) * 1.4))} min.`;

      // Bloco 2
      $("missaoBloco2Card").classList.toggle("is-done", st.b2Done);
      $("missaoB2Badge").textContent = st.b2Done ? "Meta batida ✓" : `${d.questoes || 0}/10 Q`;
      $("missaoB2Badge").className = `tag ${st.b2Done ? "tag-green" : "tag-gold"}`;
      $("missaoB2QHoje").textContent = String(d.questoes || 0);
      const taxaH = d.questoes ? Math.round(((d.acertos || 0) / d.questoes) * 100) : 0;
      $("missaoB2TaxaHoje").textContent = `${taxaH}%`;
      $("missaoB2SimHoje").textContent = String(d.simulados || 0);
      const carreira = CARREIRAS_CRONOGRAMA[estado.carreiraAtiva] || CARREIRAS_CRONOGRAMA.pcsp;
      const crono = calcularProgressoCarreira(estado.carreiraAtiva);
      $("missaoB2Carreira").textContent = carreira ? carreira.nome : "Cronograma";
      $("missaoB2CronoPct").textContent = `${crono.pct}%`;
      $("missaoB2CronoFill").style.width = `${crono.pct}%`;
      $("missaoB2HojeMeta").textContent = `${crono.done} de ${crono.total} metas do cronograma concluídas · ${d.videos || 0} videoaula(s) hoje.`;

      // Bloco 3
      const temaRec = obterTemaRecomendado();
      $("missaoBloco3Card").classList.toggle("is-done", st.b3Done);
      const temRasc = redacoesCache.some(r => r.status === "rascunho");
      $("missaoB3Badge").textContent = st.b3Done ? "Concluído ✓" : (temRasc ? "Rascunho aberto" : "Pendente");
      $("missaoB3Badge").className = `tag ${st.b3Done ? "tag-green" : (temRasc ? "tag-gold" : "tag-blue")}`;
      $("missaoB3TemaTitulo").textContent = temaRec ? temaRec.titulo : "Escolha no Hub";
      $("missaoB3TemaTags").innerHTML = temaRec ? `
        <span class="qgk-pill blue">${temaRec.tipo === "estudo_caso" ? "Estudo de Caso" : "Dissertação"}</span>
        <span class="qgk-pill">${esc(temaRec.eixo)}</span>
        <span class="qgk-pill">${temaRec.maxLinhas} linhas</span>
      ` : "";
      const alertasAtivos = alertasRedacaoCache.filter(a => a.ativo);
      $("missaoB3AlertasCount").textContent = String(alertasAtivos.length);
      $("missaoB3AlertasList").innerHTML = alertasAtivos.length
        ? alertasAtivos.slice(0, 3).map(a => `
            <div class="alerta-mini-item">
              <span class="alerta-cnt">${a.ocorrencias || 1}x</span>
              <span><strong>${esc(a.titulo)}</strong> — ${esc(a.checklist || a.descricao || "")}</span>
            </div>`).join("")
        : `<div style="font-size:0.76rem; color:var(--text-secondary);">Nenhum alerta ativo. Ao avaliar uma redação, converta falhas recorrentes pelo <strong>Fluxo B</strong>.</div>`;

      // Fechamento
      const minH = Math.floor((d.segundos || 0) / 60);
      $("missaoMinHojeTag").textContent = `${minH} min hoje`;
      $("missaoResumoHoje").innerHTML = `
        <div style="display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px;">
          <div>• <strong>Sprints hoje:</strong> ${d.sprints || 0}</div>
          <div>• <strong>Flashcards SM-2 hoje:</strong> ${d.flashcards || 0}</div>
          <div>• <strong>Questões hoje:</strong> ${d.questoes || 0} (${d.acertos || 0} acertos)</div>
          <div>• <strong>Simulados hoje:</strong> ${d.simulados || 0}</div>
          <div>• <strong>Redações / Discursivas:</strong> ${d.redacoes || 0}</div>
          <div>• <strong>Micro-Treinos (15m):</strong> ${d.microTreinos || 0}</div>
        </div>
      `;
      const nextBtns = [];
      if (!st.b1Done) nextBtns.push(`<button type="button" class="btn btn-red btn-sm" id="btnNextSprint">→ Iniciar Bloco 1 (Sprint)</button>`);
      else if (!st.b2Done) nextBtns.push(`<button type="button" class="btn btn-gold btn-sm" data-go="questoes">→ Ir para Bloco 2 (Questões)</button>`);
      else if (!st.b3Done) nextBtns.push(`<button type="button" class="btn btn-red btn-sm" id="btnNextRedacao">→ Ir para Bloco 3 (Redação)</button>`);
      else nextBtns.push(`<button type="button" class="btn btn-green btn-sm" data-go="conquistas">★ Ver Brevês &amp; Patentes</button>`);
      nextBtns.push(`<button type="button" class="btn btn-sm" data-go="flashcards">Flashcards 3D</button>`);
      nextBtns.push(`<button type="button" class="btn btn-sm" data-go="cronograma">Cronograma</button>`);
      $("missaoNextActions").innerHTML = nextBtns.join("");
      const bNS = $("btnNextSprint");
      if (bNS) bNS.addEventListener("click", () => { irPara("sprint"); renderizarSprintA1(); });
      const bNR = $("btnNextRedacao");
      if (bNR) bNR.addEventListener("click", () => abrirEstudioTema(obterTemaRecomendado().id, null));

      // Atividade recente
      const recentes = [];
      sprintsCache.slice(0, 3).forEach(s => {
        recentes.push({
          ts: s.concluidoEm || 0,
          html: `<div class="rec-item-row">
            <div><strong style="font-size:0.82rem;">Sprint (${formatarDataBr(s.dia)})</strong>
            <div style="font-size:0.73rem; color:var(--text-muted);">${s.acertos}/${s.totalItens} acertos · ${s.estabilizados} estabilizado(s) · ${fmtMMSS(s.duracaoSeg)}</div></div>
            <span class="tag tag-green mono">+${s.xpGanho || 0} XP</span>
          </div>`
        });
      });
      redacoesCache.slice(0, 3).forEach(r => {
        const notaTxt = r.status === "avaliada" ? `${r.notaTotal}/100` : (r.status === "finalizada" ? "Finalizada" : "Rascunho");
        const tagCls = r.status === "avaliada" ? "tag-green" : "tag-blue";
        recentes.push({
          ts: r.atualizadoEm || 0,
          html: `<div class="rec-item-row">
            <div style="min-width:0;"><strong style="font-size:0.82rem; display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(r.temaTitulo || r.titulo || "Redação")}</strong>
            <div style="font-size:0.73rem; color:var(--text-muted);">${r.tipo === "micro" ? "Micro-Treino" : r.tipo === "estudo_caso" ? "Estudo de Caso" : "Dissertação"} · ${r.linhas || 0} linhas</div></div>
            <button type="button" class="btn btn-xs ${tagCls}" data-open-red="${esc(r.id)}">${notaTxt}</button>
          </div>`
        });
      });
      recentes.sort((a, b) => b.ts - a.ts);
      $("missaoRecenteList").innerHTML = recentes.length
        ? recentes.slice(0, 5).map(x => x.html).join("")
        : `<div class="empty-state" style="padding:18px; font-size:0.8rem;">Nenhum sprint ou redação registrado ainda. Inicie o Bloco 1 acima!</div>`;
    }

    /* -------------------------------------------------------------------------
       18.2 MÓDULO 2 — SPRINT DE MEMORIZAÇÃO DIÁRIA (FLUXO A)
       ------------------------------------------------------------------------- */
    function montarFilaSprint() {
      const hoje = estado.diaAtual || dataLocalStr();
      const agora = Date.now();
      const limite = sprintConfig.tamanho || 12;

      // P1: Erros de questões vencidos (D+1/D+3/D+7)
      const p1 = recuperacaoCache
        .filter(r => r.tipo === "questao" && !r.estabilizado && (!r.dueDia || r.dueDia <= hoje))
        .sort((a, b) => String(a.dueDia || "").localeCompare(String(b.dueDia || "")) || (a.estagio - b.estagio) || ((b.errosTotal || 0) - (a.errosTotal || 0)))
        .map(r => ({ kind: "rec_questao", prio: 1, rec: r, questao: getQuestaoById(r.questaoId) }))
        .filter(x => x.questao);

      // P1b opcional: Erros agendados antecipados
      const p1Antec = sprintConfig.antecipar
        ? recuperacaoCache
            .filter(r => r.tipo === "questao" && !r.estabilizado && r.dueDia && r.dueDia > hoje)
            .sort((a, b) => String(a.dueDia).localeCompare(String(b.dueDia)))
            .map(r => ({ kind: "rec_questao", prio: 1, antecipado: true, rec: r, questao: getQuestaoById(r.questaoId) }))
            .filter(x => x.questao)
        : [];

      // P2: Flashcards SM-2 vencidos (não-redação)
      const p2 = flashcardsCache
        .filter(f => f.origem !== "redacao" && (f.dueDate || 0) <= agora)
        .sort((a, b) => (a.dueDate || 0) - (b.dueDate || 0))
        .map(f => ({ kind: "flashcard", prio: 2, card: f }));

      // P3: Pontos de redação convertidos em revisão (recuperacao redacao + flashcards redacao)
      const p3Rec = recuperacaoCache
        .filter(r => r.tipo === "redacao" && !r.estabilizado && (!r.dueDia || r.dueDia <= hoje || sprintConfig.antecipar))
        .sort((a, b) => String(a.dueDia || "").localeCompare(String(b.dueDia || "")))
        .map(r => ({ kind: "rec_redacao", prio: 3, rec: r }));
      const p3Flash = flashcardsCache
        .filter(f => f.origem === "redacao" && ((f.dueDate || 0) <= agora || sprintConfig.antecipar))
        .sort((a, b) => (a.dueDate || 0) - (b.dueDate || 0))
        .map(f => ({ kind: "flashcard", prio: 3, isRedacao: true, card: f }));
      const p3 = p3Rec.concat(p3Flash);

      // P4 opcional: Estabilizados
      const p4 = sprintConfig.incluirEstab
        ? recuperacaoCache
            .filter(r => r.estabilizado)
            .map(r => r.tipo === "redacao"
              ? { kind: "rec_redacao", prio: 3, rec: r }
              : { kind: "rec_questao", prio: 1, rec: r, questao: getQuestaoById(r.questaoId) })
            .filter(x => x.kind !== "rec_questao" || x.questao)
        : [];

      // Monta fila respeitando prioridade P1 > P2 > P3, reservando espaço quando há P3 de redação e P2 gigante
      const fila = [];
      const filaKeys = new Set();
      const pushUpTo = (arr, cap) => {
        for (let i = 0; i < arr.length && fila.length < cap; i++) {
          const k = arr[i].rec ? arr[i].rec.id : (arr[i].card ? arr[i].card.id : String(Math.random()));
          if (!filaKeys.has(k)) { filaKeys.add(k); fila.push(arr[i]); }
        }
      };
      pushUpTo(p1, limite);
      pushUpTo(p1Antec, limite);
      // Garante que P3 de redação apareça mesmo quando há centenas de flashcards SM-2 vencidos
      const slotsRest = Math.max(0, limite - fila.length);
      const reserveP3 = p3.length > 0 && p2.length > slotsRest ? Math.min(3, p3.length, slotsRest) : 0;
      pushUpTo(p2, limite - reserveP3);
      pushUpTo(p3, limite);
      pushUpTo(p2, limite);
      pushUpTo(p4, limite);

      // Deduplica por chave
      const seen = new Set();
      const uniq = [];
      for (const it of fila) {
        const k = it.rec ? it.rec.id : (it.card ? it.card.id : Math.random());
        if (!seen.has(k)) { seen.add(k); uniq.push(it); }
      }
      return {
        fila: uniq.slice(0, limite),
        p1Total: p1.length + p1Antec.length,
        p2Total: p2.length,
        p3Total: p3.length
      };
    }

    function setSprintView(which) {
      ["A1", "A2", "A3"].forEach(k => {
        const el = $(`sprintView${k}`);
        if (el) el.classList.toggle("active", k === which);
      });
    }

    function renderizarSprintA1() {
      if (!$("sprintViewA1")) return;
      if (!sprintSession) setSprintView("A1");
      const pend = contarSprintPendencias();
      const { fila, p1Total, p2Total, p3Total } = montarFilaSprint();
      $("sprintP1Count").textContent = String(p1Total);
      $("sprintP2Count").textContent = String(p2Total);
      $("sprintP3Count").textContent = String(p3Total);
      $("sprintAgendadosCount").textContent = String(pend.errosAgend);
      $("chkSprintAntecipar").checked = !!sprintConfig.antecipar;
      $("chkSprintIncluirEstab").checked = !!sprintConfig.incluirEstab;
      $("sprintSizeSeg").querySelectorAll(".seg-btn").forEach(b => {
        b.classList.toggle("active", Number(b.dataset.sprintSize) === sprintConfig.tamanho);
      });

      const minEst = fila.length ? Math.max(2, Math.round(fila.length * 1.4)) : 0;
      $("sprintTotalFilaTag").textContent = `${fila.length} item(ns)`;
      $("sprintTempoEstTag").textContent = `~${minEst}–${Math.max(minEst, Math.round(fila.length * 1.8))} min`;
      $("sprintQueueHint").textContent = fila.length
        ? `Fila montada automaticamente com ${fila.length} item(ns) (P1 erros > P2 SM-2 > P3 redação):`
        : "Nenhum item vencido no momento. Marque 'Antecipar erros agendados' ou resolva questões/flashcards para abastecer a fila.";

      $("sprintPreviewList").innerHTML = fila.map((it, idx) => {
        let badge = "", title = "", meta = "", stab = "";
        if (it.kind === "rec_questao") {
          badge = `<span class="qgk-pill red">P1 · ${estagioLabel(it.rec.estagio)}${it.antecipado ? " (ant.)" : ""}</span>`;
          title = it.questao.enunciado;
          meta = `${it.rec.materia} · ${it.rec.topico}`;
          stab = `<span class="qgk-pill">${it.rec.streakDias || 0}/2</span>`;
        } else if (it.kind === "rec_redacao") {
          badge = `<span class="qgk-pill blue">P3 · REDAÇÃO</span>`;
          title = it.rec.frente;
          meta = `${labelCriterio(it.rec.criterio)} · ${it.rec.subtipo || "card"}`;
          stab = `<span class="qgk-pill">${it.rec.streakDias || 0}/2</span>`;
        } else {
          badge = it.isRedacao ? `<span class="qgk-pill blue">P3 · FC REDAÇÃO</span>` : `<span class="qgk-pill gold">P2 · SM-2</span>`;
          title = it.card.frente;
          meta = `${it.card.materia || "Geral"} · ${obterTopicoFlash(it.card)}`;
          stab = `<span class="qgk-pill">rep ${it.card.reps || 0}</span>`;
        }
        return `<div class="sprint-preview-row">
          <div class="sprint-preview-row-main">
            <div class="sprint-preview-row-title">${idx + 1}. ${esc(title)}</div>
            <div class="sprint-preview-row-meta">${esc(meta)}</div>
          </div>
          <div style="display:flex; gap:6px; flex-shrink:0;">${badge}${stab}</div>
        </div>`;
      }).join("");

      const btn = $("btnIniciarSprintAgora");
      btn.disabled = fila.length === 0;
      $("sprintA1Aviso").textContent = (pend.errosAgend > 0 && !sprintConfig.antecipar)
        ? `Dica: há ${pend.errosAgend} erro(s) agendado(s) para D+1/D+3/D+7. Avance o dia ou marque 'Antecipar'.`
        : "";

      renderizarFilaRecuperacao();
      renderizarHistoricoSprints();
    }

    function renderizarStabilityDots(rec) {
      const s = rec ? (rec.estabilizado ? 2 : (rec.streakDias || 0)) : 0;
      const cls = rec && rec.estabilizado ? "done" : "hit";
      return `<span class="sprint-stability-dots" title="Estabilidade: 2 acertos em dias distintos">
        <span class="sprint-dot ${s >= 1 ? cls : ""}"></span>
        <span class="sprint-dot ${s >= 2 ? cls : ""}"></span>
        <span>${s}/2${rec && rec.estabilizado ? " ✓" : ""}</span>
      </span>`;
    }

    function renderizarFilaRecuperacao() {
      const wrap = $("sprintRecList");
      if (!wrap) return;
      const hoje = estado.diaAtual || dataLocalStr();
      let list = recuperacaoCache.slice();
      if (sprintRecFilter === "vencidos") list = list.filter(r => !r.estabilizado && (!r.dueDia || r.dueDia <= hoje));
      else if (sprintRecFilter === "agendados") list = list.filter(r => !r.estabilizado && r.dueDia && r.dueDia > hoje);
      else if (sprintRecFilter === "redacao") list = list.filter(r => r.tipo === "redacao");
      else if (sprintRecFilter === "estabilizados") list = list.filter(r => r.estabilizado);
      list.sort((a, b) => String(a.dueDia || "").localeCompare(String(b.dueDia || "")));

      if (!list.length) {
        wrap.innerHTML = `<div class="empty-state" style="padding:18px; font-size:0.8rem;">Nenhum item nesta visualização.</div>`;
        return;
      }
      wrap.innerHTML = list.slice(0, 60).map(r => {
        const venc = !r.estabilizado && (!r.dueDia || r.dueDia <= hoje);
        const titulo = r.tipo === "redacao" ? r.frente : r.enunciado;
        return `<div class="rec-item-row">
          <div style="min-width:0; flex:1;">
            <div style="display:flex; gap:6px; flex-wrap:wrap; margin-bottom:4px;">
              <span class="qgk-pill ${r.tipo === "redacao" ? "blue" : "red"}">${r.tipo === "redacao" ? "REDAÇÃO" : estagioLabel(r.estagio)}</span>
              <span class="qgk-pill ${r.estabilizado ? "green" : (venc ? "red" : "")}">${r.estabilizado ? "Estabilizado" : (venc ? "Vencido" : `Prev. ${formatarDataBr(r.dueDia)}`)}</span>
              ${renderizarStabilityDots(r)}
            </div>
            <div style="font-size:0.82rem; color:var(--text-primary); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(titulo)}</div>
            <div style="font-size:0.72rem; color:var(--text-muted);">${esc(r.materia)} · ${esc(r.topico || "")} · erros: ${r.errosTotal || 0}</div>
          </div>
          <button type="button" class="btn btn-xs btn-ghost" data-del-rec="${esc(r.id)}" title="Remover da fila">✕</button>
        </div>`;
      }).join("");
    }

    function renderizarHistoricoSprints() {
      const wrap = $("sprintHistList");
      if (!wrap) return;
      if (!sprintsCache.length) {
        wrap.innerHTML = `<div class="empty-state" style="padding:18px; font-size:0.8rem;">Você ainda não concluiu nenhum Sprint.</div>`;
        return;
      }
      wrap.innerHTML = sprintsCache.slice(0, 20).map(s => `
        <div class="rec-item-row">
          <div>
            <strong style="font-size:0.85rem;">Sprint · ${formatarDataBr(s.dia)} às ${fmtHoraLocal(s.concluidoEm)}</strong>
            <div style="font-size:0.75rem; color:var(--text-muted);">
              ${s.acertos}/${s.totalItens} acertos · ${s.erros} erro(s) · ${s.estabilizados} estabilizado(s) · ${s.reagendados} reagendado(s) · ${s.espelhosResolvidos || 0} espelho(s) · ${fmtMMSS(s.duracaoSeg)}
            </div>
          </div>
          <span class="tag tag-green mono">+${s.xpGanho || 0} XP</span>
        </div>
      `).join("");
    }

    function escolherQuestaoEspelho(item) {
      let mat = "", top = "", exclId = null;
      if (item.kind === "rec_questao") {
        mat = item.rec.materia; top = item.rec.topico; exclId = item.rec.questaoId;
      } else if (item.kind === "flashcard") {
        mat = item.card.materia; top = obterTopicoFlash(item.card);
      } else {
        mat = "Língua Portuguesa"; top = "";
      }
      const sameTopic = [];
      const sameMat = [];
      const nTop = normTxt(top);
      for (let i = 0; i < questoesCache.length; i++) {
        const q = questoesCache[i];
        if (q.id === exclId) continue;
        if (q.materia === mat) {
          sameMat.push(q);
          if (nTop && normTxt(q.assunto) === nTop) sameTopic.push(q);
        }
      }
      const pool = sameTopic.length ? sameTopic : sameMat;
      if (pool.length) {
        const picked = pool[Math.floor(Math.random() * Math.min(pool.length, 40))];
        return {
          isSintetica: false,
          matchTipo: sameTopic.length ? "mesmo tópico" : "mesma disciplina",
          questao: picked
        };
      }
      // Fallback conceitual garantido (nunca trava)
      const qSynth = {
        id: "mirror-synth",
        materia: mat || "Redação & Discursivas",
        assunto: top || "Fixação Ativa",
        tipo: "ce",
        enunciado: `Verificação-espelho (${top || "revisão"}): Na revisão ativa, basta reler o gabarito sem tentar evocar ou aplicar a regra em um novo exemplo para consolidar o erro.`,
        alternativas: ["Certo", "Errado"],
        correta: 1,
        comentario: "Errado! A consolidação real exige evocação ativa, síntese da regra (Regra em 3 Linhas) e aplicação prática em novo exercício (questão-espelho)."
      };
      return { isSintetica: true, matchTipo: "verificação conceitual", questao: qSynth };
    }

    function iniciarSprint() {
      const { fila } = montarFilaSprint();
      if (!fila.length) {
        showToast({ type: "warn", kicker: "SPRINT", title: "Fila vazia", desc: "Não há itens vencidos para iniciar o Sprint." });
        return;
      }
      if (sprintTimerInt) clearInterval(sprintTimerInt);
      sprintSession = {
        id: uid("spr"),
        dia: estado.diaAtual || dataLocalStr(),
        iniciadoEm: Date.now(),
        duracaoSeg: 0,
        itens: fila,
        idx: 0,
        state: {
          selectedAlt: null,
          revealed: false,
          answered: false,
          acertou: false,
          msgStatus: "",
          regra3: ["", "", ""],
          mirror: null,
          mirrorSelected: null,
          mirrorAnswered: false,
          mirrorAcertou: false
        },
        acertos: 0,
        erros: 0,
        estabilizados: 0,
        reagendados: 0,
        espelhosResolvidos: 0,
        xpGanho: 0,
        resumo: []
      };
      sprintTimerInt = setInterval(() => {
        if (!sprintSession) return;
        sprintSession.duracaoSeg += 1;
        const el = $("sprintElapsedTimer");
        if (el) el.textContent = fmtMMSS(sprintSession.duracaoSeg);
      }, 1000);
      setSprintView("A2");
      renderizarSprintA2();
    }

    function resetSprintItemState() {
      sprintSession.state = {
        selectedAlt: null, revealed: false, answered: false, acertou: false,
        msgStatus: "", regra3: ["", "", ""],
        mirror: null, mirrorSelected: null, mirrorAnswered: false, mirrorAcertou: false
      };
    }

    function renderizarSprintA2() {
      if (!sprintSession) return;
      const item = sprintSession.itens[sprintSession.idx];
      const st = sprintSession.state;
      const total = sprintSession.itens.length;
      const num = sprintSession.idx + 1;

      $("sprintItemCounter").textContent = `Item ${num} / ${total}`;
      $("sprintElapsedTimer").textContent = fmtMMSS(sprintSession.duracaoSeg);
      $("sprintExecProgress").style.width = `${Math.round(((num - (st.answered ? 0 : 1)) / total) * 100)}%`;

      const origEl = $("sprintItemOrigin");
      const stabEl = $("sprintItemStability");
      if (item.kind === "rec_questao") {
        origEl.textContent = `ERRO ${estagioLabel(item.rec.estagio)}`;
        origEl.className = "tag tag-red mono";
        stabEl.innerHTML = `Estabilidade ${renderizarStabilityDots(item.rec)}`;
      } else if (item.kind === "rec_redacao") {
        origEl.textContent = `REDAÇÃO · ${labelCriterio(item.rec.criterio).toUpperCase()}`;
        origEl.className = "tag tag-blue mono";
        stabEl.innerHTML = `Estabilidade ${renderizarStabilityDots(item.rec)}`;
      } else {
        origEl.textContent = item.isRedacao ? "FC REDAÇÃO (SM-2)" : "FLASHCARD SM-2";
        origEl.className = `tag ${item.isRedacao ? "tag-blue" : "tag-gold"} mono`;
        stabEl.textContent = `SM-2 · rep ${item.card.reps || 0}`;
      }

      const stage = $("sprintStageCard");
      let html = "";

      if (item.kind === "rec_questao") {
        const q = item.questao;
        const letras = q.tipo === "ce" ? ["C", "E"] : ["A", "B", "C", "D", "E"];
        if (!st.answered) {
          html += `<div class="sprint-lock-banner">🔒 <strong>Trava de Passividade:</strong> resposta e comentário ficam ocultos até você escolher e confirmar uma alternativa.</div>`;
        }
        html += `
          <div style="display:flex; gap:6px; flex-wrap:wrap; margin-bottom:10px;">
            <span class="tag">${esc(q.materia)}</span>
            <span class="tag">${esc(q.assunto || "Geral")}</span>
            ${q.banca ? `<span class="tag mono">${esc(q.banca)}${q.ano ? " · " + esc(q.ano) : ""}</span>` : ""}
          </div>
          <div style="font-size:0.98rem; line-height:1.65; color:var(--text-primary); margin-bottom:14px; white-space:pre-line;">${esc(q.enunciado)}</div>
          <div class="alt-list" id="sprintAltList">
            ${(q.alternativas || []).map((alt, i) => {
              let cls = "alt-item";
              if (st.answered) {
                cls += " locked";
                if (i === q.correta) cls += " correct";
                else if (i === st.selectedAlt && i !== q.correta) cls += " wrong";
              } else if (i === st.selectedAlt) {
                cls += " selected";
              }
              return `<button type="button" class="${cls}" data-sprint-alt="${i}" style="text-align:left; width:100%;">
                <span class="alt-letra">${letras[i] || (i + 1)}</span>
                <span class="alt-text">${esc(limparPrefixoAlt(alt))}</span>
              </button>`;
            }).join("")}
          </div>
        `;
        if (!st.answered) {
          html += `<div class="sprint-exec-foot">
            <span style="font-size:0.78rem; color:var(--text-muted);">Selecione uma alternativa para destravar a confirmação.</span>
            <button type="button" class="btn btn-red" id="btnSprintConfirmQ" ${st.selectedAlt === null ? "disabled" : ""}>Confirmar Resposta</button>
          </div>`;
        }
      } else {
        // Flashcard SM-2 ou Card de Redação
        const frente = item.kind === "rec_redacao" ? item.rec.frente : item.card.frente;
        const verso = item.kind === "rec_redacao" ? item.rec.verso : item.card.verso;
        const mat = item.kind === "rec_redacao" ? "Redação & Discursivas" : (item.card.materia || "Geral");
        const top = item.kind === "rec_redacao" ? labelCriterio(item.rec.criterio) : obterTopicoFlash(item.card);
        if (!st.revealed) {
          html += `<div class="sprint-lock-banner">🔒 <strong>Trava de Passividade:</strong> tente evocar a resposta mentalmente antes de revelar o verso.</div>`;
        }
        html += `
          <div style="display:flex; gap:6px; flex-wrap:wrap; margin-bottom:10px;">
            <span class="tag">${esc(mat)}</span>
            <span class="tag">${esc(top)}</span>
          </div>
          <div class="sprint-card-face">
            <span class="sprint-card-label">Frente · Evocação Ativa</span>
            <div class="sprint-card-text">${esc(frente)}</div>
          </div>
        `;
        if (!st.revealed) {
          html += `<div class="sprint-exec-foot">
            <span style="font-size:0.78rem; color:var(--text-muted);">Pense na resposta completa e clique ao lado.</span>
            <button type="button" class="btn btn-red" id="btnSprintRevelar">Revelar Resposta</button>
          </div>`;
        } else {
          html += `<div class="sprint-card-face back">
            <span class="sprint-card-label" style="color:var(--green);">Verso · Resposta / Regra</span>
            <div class="sprint-card-text">${esc(verso)}</div>
          </div>`;
          if (!st.answered) {
            if (item.kind === "flashcard") {
              html += `<div style="margin-top:12px; font-size:0.78rem; color:var(--text-muted);">Avalie seu grau de lembrança (SM-2):</div>
              <div class="sprint-rate-row">
                <button type="button" class="btn btn-danger-outline" data-sprint-rate="1">1 · Errei</button>
                <button type="button" class="btn btn-gold" data-sprint-rate="2">2 · Difícil</button>
                <button type="button" class="btn btn-green" data-sprint-rate="3">3 · Bom</button>
                <button type="button" class="btn" data-sprint-rate="4">4 · Fácil</button>
              </div>`;
            } else {
              html += `<div style="margin-top:12px; font-size:0.78rem; color:var(--text-muted);">Você conseguiu lembrar e aplicar este ponto sem ajuda?</div>
              <div class="sprint-rate-row two">
                <button type="button" class="btn btn-danger-outline" data-sprint-rate="1">Errei / Preciso rever</button>
                <button type="button" class="btn btn-green" data-sprint-rate="3">Acertei / Lembrei</button>
              </div>`;
            }
          }
        }
      }

      // Feedback pós-resposta
      if (st.answered) {
        const comentario = item.kind === "rec_questao" ? (item.questao.comentario || "") : "";
        html += `<div class="sprint-verdict ${st.acertou ? "ok" : "err"}">
          <div class="sprint-verdict-title">
            <span style="color:${st.acertou ? "var(--green)" : "#FCA5A5"};">${st.acertou ? "✓ ACERTO REGISTRADO" : "✕ ERRO — REAGENDADO PARA D+1"}</span>
            ${item.rec ? renderizarStabilityDots(item.rec) : ""}
          </div>
          <div style="font-size:0.84rem; color:var(--text-primary);">${esc(st.msgStatus)}</div>
          ${comentario ? `<div style="font-size:0.81rem; color:var(--text-secondary); margin-top:8px; padding-top:8px; border-top:1px solid var(--border); line-height:1.55;"><strong>Comentário:</strong> ${esc(comentario)}</div>` : ""}
        </div>`;

        // Se errou: Regra em 3 Linhas + Questão-Espelho obrigatória
        if (!st.acertou) {
          html += `<div class="sprint-regra-box">
            <h4>Regra em 3 Linhas (edite para fixar com suas palavras)</h4>
            <div class="sprint-regra-inputs">
              <div class="sprint-regra-row"><span>1.</span><input type="text" class="qgk-field" id="sprintRegra0" value="${esc(st.regra3[0] || "")}" placeholder="Núcleo / fundamento principal"></div>
              <div class="sprint-regra-row"><span>2.</span><input type="text" class="qgk-field" id="sprintRegra1" value="${esc(st.regra3[1] || "")}" placeholder="Pegadinha / exceção da banca"></div>
              <div class="sprint-regra-row"><span>3.</span><input type="text" class="qgk-field" id="sprintRegra2" value="${esc(st.regra3[2] || "")}" placeholder="Regra de ouro para a próxima questão"></div>
            </div>
          </div>`;

          if (st.mirror) {
            const mq = st.mirror.questao;
            const mLetras = mq.tipo === "ce" ? ["C", "E"] : ["A", "B", "C", "D", "E"];
            html += `<div class="sprint-mirror-box">
              <div class="sprint-mirror-head">
                <h4>⚡ Questão-Espelho Obrigatória (${esc(st.mirror.matchTipo)})</h4>
                <span class="tag tag-red mono">${esc(mq.materia)}${mq.assunto ? " · " + esc(mq.assunto) : ""}</span>
              </div>
              <div style="font-size:0.9rem; line-height:1.55; color:var(--text-primary); margin-bottom:10px; white-space:pre-line;">${esc(mq.enunciado)}</div>
              <div class="alt-list">
                ${(mq.alternativas || []).map((alt, i) => {
                  let cls = "alt-item";
                  if (st.mirrorAnswered) {
                    cls += " locked";
                    if (i === mq.correta) cls += " correct";
                    else if (i === st.mirrorSelected && i !== mq.correta) cls += " wrong";
                  } else if (i === st.mirrorSelected) {
                    cls += " selected";
                  }
                  return `<button type="button" class="${cls}" data-mirror-alt="${i}" style="text-align:left; width:100%;">
                    <span class="alt-letra">${mLetras[i] || (i + 1)}</span>
                    <span class="alt-text">${esc(limparPrefixoAlt(alt))}</span>
                  </button>`;
                }).join("")}
              </div>
              ${!st.mirrorAnswered ? `
                <button type="button" class="btn btn-red btn-sm" id="btnSprintConfirmMirror" ${st.mirrorSelected === null ? "disabled" : ""}>Confirmar Questão-Espelho</button>
              ` : `
                <div style="font-size:0.82rem; color:${st.mirrorAcertou ? "var(--green)" : "#FCA5A5"}; font-weight:700; margin-top:8px;">
                  ${st.mirrorAcertou ? "✓ Espelho resolvido com acerto! Trava liberada." : "✕ Espelho incorreto — revise a Regra em 3 Linhas acima. Trava liberada."}
                </div>
                ${mq.comentario ? `<div style="font-size:0.78rem; color:var(--text-secondary); margin-top:4px;">${esc(mq.comentario)}</div>` : ""}
              `}
            </div>`;
          }
        }

        const bloqueado = !st.acertou && st.mirror && !st.mirrorAnswered;
        html += `<div class="sprint-exec-foot">
          <span style="font-size:0.78rem; color:${bloqueado ? "#FCA5A5" : "var(--text-muted)"};">
            ${bloqueado ? "🔒 Resolva a Questão-Espelho acima para liberar o próximo item." : "Pronto para prosseguir."}
          </span>
          <button type="button" class="btn btn-red" id="btnSprintProximo" ${bloqueado ? "disabled" : ""}>
            ${num === total ? "Finalizar & Ver Resumo →" : "Próximo Item →"}
          </button>
        </div>`;
      }

      stage.innerHTML = html;

      // Listeners da etapa
      stage.querySelectorAll("[data-sprint-alt]").forEach(btn => {
        btn.addEventListener("click", () => {
          if (st.answered) return;
          st.selectedAlt = Number(btn.dataset.sprintAlt);
          renderizarSprintA2();
        });
      });
      const bCQ = $("btnSprintConfirmQ");
      if (bCQ) bCQ.addEventListener("click", confirmarItemSprintQuestao);
      const bRev = $("btnSprintRevelar");
      if (bRev) bRev.addEventListener("click", () => { st.revealed = true; renderizarSprintA2(); });
      stage.querySelectorAll("[data-sprint-rate]").forEach(btn => {
        btn.addEventListener("click", () => avaliarItemSprintCard(Number(btn.dataset.sprintRate)));
      });
      stage.querySelectorAll("[data-mirror-alt]").forEach(btn => {
        btn.addEventListener("click", () => {
          if (st.mirrorAnswered) return;
          st.mirrorSelected = Number(btn.dataset.mirrorAlt);
          renderizarSprintA2();
        });
      });
      [0, 1, 2].forEach(ri => {
        const inp = $(`sprintRegra${ri}`);
        if (inp) inp.addEventListener("input", () => { st.regra3[ri] = inp.value; });
      });
      const bCM = $("btnSprintConfirmMirror");
      if (bCM) bCM.addEventListener("click", confirmarEspelhoSprint);
      const bProx = $("btnSprintProximo");
      if (bProx) bProx.addEventListener("click", avancarSprint);
    }

    async function aplicarResultadoRecuperacao(rec, acertou) {
      const hoje = estado.diaAtual || dataLocalStr();
      let msg = "";
      let estabilizouAgora = false;
      if (acertou) {
        rec.acertosTotal = (rec.acertosTotal || 0) + 1;
        if (rec.ultimoAcertoDia === hoje) {
          // Mesmo dia: não conta duas vezes para 2/2
          rec.dueDia = somarDiasStr(hoje, 1);
          msg = `Acertou! Já contabilizado hoje (${rec.streakDias}/2) — acerte novamente em um dia distinto para estabilizar 2/2.`;
        } else {
          rec.streakDias = Math.min(2, (rec.streakDias || 0) + 1);
          rec.ultimoAcertoDia = hoje;
          if (rec.streakDias >= 2) {
            rec.estabilizado = true;
            rec.estagio = 4;
            rec.dueDia = somarDiasStr(hoje, 14);
            estabilizouAgora = true;
            msg = `ESTABILIZADO (2/2) em dias distintos! Recorrência reduzida (próxima checagem em D+14: ${formatarDataBr(rec.dueDia)}).`;
          } else {
            rec.estagio = rec.estagio <= 1 ? 2 : 3;
            const dias = rec.estagio === 2 ? 3 : 7;
            rec.dueDia = somarDiasStr(hoje, dias);
            msg = `Progresso ${rec.streakDias}/2! Acerte mais 1 vez em dia distinto para estabilizar. Reagendado para ${estagioLabel(rec.estagio)} (${formatarDataBr(rec.dueDia)}).`;
          }
        }
      } else {
        rec.streakDias = 0;
        rec.ultimoAcertoDia = null;
        rec.estabilizado = false;
        rec.estagio = 1;
        rec.dueDia = somarDiasStr(hoje, 1);
        rec.errosTotal = (rec.errosTotal || 0) + 1;
        msg = `Estabilidade zerada para 0/2 e reagendada para D+1 (${formatarDataBr(rec.dueDia)} — ciclo D+1 → D+3 → D+7). Revise a Regra em 3 Linhas e resolva a Questão-Espelho.`;
      }
      rec.atualizadoEm = Date.now();
      try { await dbPut("recuperacao", rec); } catch (_) {}
      const idx = recuperacaoCache.findIndex(r => r.id === rec.id);
      if (idx >= 0) recuperacaoCache[idx] = rec; else recuperacaoCache.push(rec);
      return { msg, estabilizouAgora };
    }

    async function confirmarItemSprintQuestao() {
      const st = sprintSession.state;
      const item = sprintSession.itens[sprintSession.idx];
      if (st.answered || st.selectedAlt === null) return;
      const q = item.questao;
      const acertou = st.selectedAlt === q.correta;
      st.answered = true;
      st.acertou = acertou;

      q.status = acertou ? "acertada" : "errada";
      registrarRespostaEstatistica(q.materia, acertou);
      recomputarStatsQuestoes();
      try { await persistirQuestaoLimpa(q); } catch (_) {}

      const { msg, estabilizouAgora } = await aplicarResultadoRecuperacao(item.rec, acertou);
      st.msgStatus = msg;
      if (acertou) {
        sprintSession.acertos += 1;
        if (estabilizouAgora) sprintSession.estabilizados += 1; else sprintSession.reagendados += 1;
        sprintSession.xpGanho += estabilizouAgora ? 25 : 15;
        ganharXP(estabilizouAgora ? 25 : 15);
      } else {
        sprintSession.erros += 1;
        sprintSession.reagendados += 1;
        sprintSession.xpGanho += 5;
        ganharXP(5);
        st.regra3 = Array.isArray(item.rec.regra3Linhas) && item.rec.regra3Linhas.length === 3
          ? item.rec.regra3Linhas.slice()
          : gerarRegra3LinhasPadrao(q);
        st.mirror = escolherQuestaoEspelho(item);
      }
      sprintSession.resumo.push({
        titulo: `${q.materia} · ${q.assunto || "Geral"}`,
        acertou, estabilizouAgora,
        status: estabilizouAgora ? "2/2 Estabilizado" : (acertou ? `${item.rec.streakDias}/2 · ${estagioLabel(item.rec.estagio)}` : "0/2 · D+1")
      });
      tocarSomResposta(acertou);
      renderizarSprintA2();
    }

    async function avaliarItemSprintCard(btnQual) {
      const st = sprintSession.state;
      const item = sprintSession.itens[sprintSession.idx];
      if (st.answered) return;
      const acertou = btnQual >= 2;
      st.answered = true;
      st.acertou = acertou;

      let estabilizouAgora = false;
      if (item.kind === "flashcard") {
        const card = item.card;
        const next = calcularSM2(card, btnQual);
        card.reps = next.reps; card.interval = next.interval;
        card.ease = next.ease; card.dueDate = next.dueDate;
        try { await dbPut("flashcards", card); } catch (_) {}
        estado.flashRevisados = (estado.flashRevisados || 0) + 1;
        estado.diario.flashcards = (estado.diario.flashcards || 0) + 1;
        st.msgStatus = acertou
          ? `SM-2 atualizado! Próxima revisão em ${next.interval} dia(s) (${next.label || ""}).`
          : `SM-2 reiniciado para revisão imediata. Revise a Regra em 3 Linhas e resolva a Questão-Espelho.`;
        sprintSession.reagendados += 1;
        if (!acertou) {
          st.regra3 = gerarRegra3LinhasPadrao(card);
          st.mirror = escolherQuestaoEspelho(item);
        }
        sprintSession.resumo.push({
          titulo: `FC: ${(card.frente || "").slice(0, 60)}`,
          acertou, estabilizouAgora: false,
          status: acertou ? `SM-2 +${next.interval}d` : "SM-2 Reiniciado"
        });
      } else {
        const res = await aplicarResultadoRecuperacao(item.rec, acertou);
        st.msgStatus = res.msg;
        estabilizouAgora = res.estabilizouAgora;
        if (estabilizouAgora) sprintSession.estabilizados += 1; else sprintSession.reagendados += 1;
        if (!acertou) {
          st.regra3 = Array.isArray(item.rec.regra3Linhas) && item.rec.regra3Linhas.length === 3
            ? item.rec.regra3Linhas.slice()
            : gerarRegra3LinhasPadrao(item.rec);
          st.mirror = escolherQuestaoEspelho(item);
        }
        sprintSession.resumo.push({
          titulo: `Redação: ${(item.rec.frente || "").slice(0, 60)}`,
          acertou, estabilizouAgora,
          status: estabilizouAgora ? "2/2 Estabilizado" : (acertou ? `${item.rec.streakDias}/2 · ${estagioLabel(item.rec.estagio)}` : "0/2 · D+1")
        });
      }

      if (acertou) {
        sprintSession.acertos += 1;
        sprintSession.xpGanho += estabilizouAgora ? 20 : 12;
        ganharXP(estabilizouAgora ? 20 : 12);
      } else {
        sprintSession.erros += 1;
        sprintSession.xpGanho += 5;
        ganharXP(5);
      }
      tocarSomResposta(acertou);
      atualizarPillsFlashcards();
      renderizarSprintA2();
    }

    async function confirmarEspelhoSprint() {
      const st = sprintSession.state;
      if (!st.mirror || st.mirrorAnswered || st.mirrorSelected === null) return;
      const mq = st.mirror.questao;
      st.mirrorAnswered = true;
      st.mirrorAcertou = st.mirrorSelected === mq.correta;
      sprintSession.espelhosResolvidos += 1;
      // Preserva qualquer edição feita na Regra em 3 Linhas antes de re-renderizar
      const r0 = $("sprintRegra0"), r1 = $("sprintRegra1"), r2 = $("sprintRegra2");
      if (r0 && r1 && r2) st.regra3 = [r0.value, r1.value, r2.value];
      if (!st.mirror.isSintetica) {
        mq.status = st.mirrorAcertou ? "acertada" : "errada";
        registrarRespostaEstatistica(mq.materia, st.mirrorAcertou);
        recomputarStatsQuestoes();
        try { await persistirQuestaoLimpa(mq); } catch (_) {}
      }
      tocarSomResposta(st.mirrorAcertou);
      sprintSession.xpGanho += st.mirrorAcertou ? 10 : 5;
      ganharXP(st.mirrorAcertou ? 10 : 5);
      renderizarSprintA2();
    }

    async function avancarSprint() {
      const st = sprintSession.state;
      const item = sprintSession.itens[sprintSession.idx];
      if (!st.answered) return;
      if (!st.acertou && st.mirror && !st.mirrorAnswered) return;

      // Salva Regra em 3 Linhas editada
      if (!st.acertou && item.rec) {
        const r0 = $("sprintRegra0"), r1 = $("sprintRegra1"), r2 = $("sprintRegra2");
        if (r0 && r1 && r2) {
          item.rec.regra3Linhas = [r0.value.trim(), r1.value.trim(), r2.value.trim()];
          try { await dbPut("recuperacao", item.rec); } catch (_) {}
        }
      }

      if (sprintSession.idx + 1 >= sprintSession.itens.length) {
        await finalizarSprint();
      } else {
        sprintSession.idx += 1;
        resetSprintItemState();
        renderizarSprintA2();
      }
    }

    async function finalizarSprint() {
      if (sprintTimerInt) { clearInterval(sprintTimerInt); sprintTimerInt = null; }
      const s = sprintSession;
      if (!s) return;
      const bonus = 50;
      s.xpGanho += bonus;
      const registro = {
        id: s.id,
        dia: s.dia,
        iniciadoEm: s.iniciadoEm,
        concluidoEm: Date.now(),
        duracaoSeg: s.duracaoSeg,
        totalItens: s.itens.length,
        acertos: s.acertos,
        erros: s.erros,
        estabilizados: s.estabilizados,
        reagendados: s.reagendados,
        espelhosResolvidos: s.espelhosResolvidos,
        xpGanho: s.xpGanho,
        resumo: s.resumo
      };
      try { await dbPut("sprints", registro); } catch (_) {}
      sprintsCache.unshift(registro);
      estado.diario.sprints = (estado.diario.sprints || 0) + 1;
      ganharXP(bonus);
      tocarSomBreve();
      sprintSession = null;
      prepararFilaFlashcards(false);
      atualizarBadgesV43();

      setSprintView("A3");
      const pct = registro.totalItens ? Math.round((registro.acertos / registro.totalItens) * 100) : 0;
      $("sprintSummaryCard").innerHTML = `
        <div class="card-head">
          <div>
            <div class="page-kicker">// A3 · FECHO DO SPRINT</div>
            <h2 class="card-title" style="font-size:1.3rem;">SPRINT CONCLUÍDO — ${pct}% DE PRECISÃO</h2>
          </div>
          <span class="tag tag-green mono" style="font-size:0.9rem;">+${registro.xpGanho} XP</span>
        </div>
        <div class="grid-4" style="margin:14px 0 18px;">
          <div class="kpi-card accent-green"><div class="kpi-label">Acertos</div><div class="kpi-val" style="color:var(--green);">${registro.acertos}/${registro.totalItens}</div><div class="kpi-foot">${registro.erros} erro(s)</div></div>
          <div class="kpi-card accent-gold"><div class="kpi-label">Estabilizados (2/2)</div><div class="kpi-val" style="color:var(--gold);">${registro.estabilizados}</div><div class="kpi-foot">recorrência reduzida</div></div>
          <div class="kpi-card accent-blue"><div class="kpi-label">Reagendados</div><div class="kpi-val" style="color:var(--blue);">${registro.reagendados}</div><div class="kpi-foot">${registro.espelhosResolvidos} espelho(s) feito(s)</div></div>
          <div class="kpi-card accent-red"><div class="kpi-label">Tempo Gasto</div><div class="kpi-val">${fmtMMSS(registro.duracaoSeg)}</div><div class="kpi-foot">bônus +50 XP incluso</div></div>
        </div>
        <div style="display:flex; flex-direction:column; gap:6px; margin-bottom:18px;">
          ${registro.resumo.map(r => `
            <div class="rec-item-row" style="padding:7px 10px;">
              <span style="font-size:0.81rem;">${r.acertou ? "✓" : "✕"} ${esc(r.titulo)}</span>
              <span class="qgk-pill ${r.estabilizouAgora ? "gold" : (r.acertou ? "green" : "red")}">${esc(r.status)}</span>
            </div>
          `).join("")}
        </div>
        <div style="display:flex; gap:10px; flex-wrap:wrap;">
          <button type="button" class="btn btn-red" data-go="questoes">Seguir para o Bloco 2 (Questões) →</button>
          <button type="button" class="btn btn-gold" data-go="missao-dia">Voltar à Missão Diária</button>
          <button type="button" class="btn" id="btnSprintVoltarA1">Ver Fila / Novo Sprint</button>
        </div>
      `;
      const bV = $("btnSprintVoltarA1");
      if (bV) bV.addEventListener("click", () => { setSprintView("A1"); renderizarSprintA1(); });
    }

    /* -------------------------------------------------------------------------
       18.3 MÓDULO 3 — ESTÚDIO DE REDAÇÃO & DISCURSIVAS (B1, B2, B3 + FLUXO B)
       ------------------------------------------------------------------------- */
    function setRedView(which) {
      $("redViewHub").classList.toggle("active", which === "hub");
      $("redViewStudio").classList.toggle("active", which === "studio");
    }

    function renderizarRedacaoHub() {
      if (!$("redViewHub")) return;
      const avaliadas = redacoesCache.filter(r => r.status === "avaliada" && typeof r.notaTotal === "number");
      const media = avaliadas.length ? Math.round(avaliadas.reduce((a, b) => a + b.notaTotal, 0) / avaliadas.length) : null;
      const melhor = avaliadas.length ? avaliadas.reduce((a, b) => (b.notaTotal > a.notaTotal ? b : a), avaliadas[0]) : null;
      const alertasAtivos = alertasRedacaoCache.filter(a => a.ativo);

      $("kpiRedTotal").textContent = String(redacoesCache.length);
      $("kpiRedTotalSub").textContent = `${avaliadas.length} avaliado(s)`;
      $("kpiRedMedia").textContent = media !== null ? `${media}` : "—";
      $("kpiRedMelhor").textContent = melhor ? `${melhor.notaTotal}` : "—";
      $("kpiRedMelhorSub").textContent = melhor ? (melhor.temaTitulo || "Redação").slice(0, 28) : "sem avaliação ainda";
      $("kpiRedAlertas").textContent = String(alertasAtivos.length);

      // Alertas
      const showRes = $("chkRedMostrarSuperados").checked;
      const alList = showRes ? alertasRedacaoCache : alertasAtivos;
      $("redHubAlertasList").innerHTML = alList.length
        ? alList.map(a => `
            <div class="red-alert-card-row ${a.ativo ? "" : "resolved"}">
              <div style="min-width:0; flex:1;">
                <div style="display:flex; gap:6px; flex-wrap:wrap; margin-bottom:4px;">
                  <span class="qgk-pill gold">${a.ocorrencias || 1}x</span>
                  <span class="qgk-pill blue">${esc(labelCriterio(a.criterio))}</span>
                  ${!a.ativo ? `<span class="qgk-pill green">Superado ✓</span>` : ""}
                </div>
                <div style="font-size:0.86rem; font-weight:700; color:var(--text-primary);">${esc(a.titulo)}</div>
                <div style="font-size:0.78rem; color:var(--text-secondary); margin-top:2px;">${esc(a.checklist || a.descricao || "")}</div>
              </div>
              <div style="display:flex; gap:6px; flex-shrink:0;">
                <button type="button" class="btn btn-xs ${a.ativo ? "btn-green" : ""}" data-toggle-alerta="${esc(a.id)}">${a.ativo ? "Superado ✓" : "Reativar"}</button>
                <button type="button" class="btn btn-xs btn-ghost" data-del-alerta="${esc(a.id)}">✕</button>
              </div>
            </div>`).join("")
        : `<div style="font-size:0.8rem; color:var(--text-muted);">Nenhum alerta ativo. Ao avaliar um texto no Estúdio, clique em <strong>"+ Alerta Pré-Escrita"</strong> no Fluxo B para fixar lembretes recorrentes aqui.</div>`;

      // Micro-treinos
      const temaRec = obterTemaRecomendado();
      $("redMicroGrid").innerHTML = MICRO_TREINO_MODOS.map(m => `
        <div class="red-micro-card">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <span class="qgk-pill blue">${m.tempoMin} min</span>
            <span class="qgk-pill">~${m.metaLinhas} linhas</span>
          </div>
          <h4>${esc(m.nome)}</h4>
          <p>${esc(m.desc)}</p>
          <button type="button" class="btn btn-sm btn-red" data-start-micro="${esc(m.id)}" data-micro-tema="${esc(temaRec.id)}">Treinar agora</button>
        </div>
      `).join("");

      // Banco de temas
      const fTipo = $("filtroRedTipo").value;
      const fEixo = $("filtroRedEixo").value;
      const fBusca = normTxt($("filtroRedBusca").value.trim());
      const temas = REDACAO_TEMAS.filter(t => {
        if (fTipo && t.tipo !== fTipo) return false;
        if (fEixo && t.eixo !== fEixo) return false;
        if (fBusca) {
          const hay = normTxt(`${t.titulo} ${t.comando} ${t.eixo} ${(t.palavrasChave || []).join(" ")}`);
          if (!hay.includes(fBusca)) return false;
        }
        return true;
      });
      $("redTemasCountTag").textContent = `${temas.length} tema(s)`;
      $("redTemasGrid").innerHTML = temas.length ? temas.map(t => {
        const feitos = redacoesCache.filter(r => r.temaId === t.id);
        const best = feitos.filter(r => r.status === "avaliada").reduce((m, r) => Math.max(m, r.notaTotal || 0), -1);
        return `<div class="red-tema-card">
          <div style="display:flex; gap:6px; flex-wrap:wrap;">
            <span class="qgk-pill ${t.tipo === "estudo_caso" ? "gold" : "blue"}">${t.tipo === "estudo_caso" ? "Estudo de Caso · 20L" : "Dissertação · 30L"}</span>
            <span class="qgk-pill">${esc(t.eixo)}</span>
            ${best >= 0 ? `<span class="qgk-pill green">Melhor: ${best}/100</span>` : (feitos.length ? `<span class="qgk-pill">Rascunho</span>` : "")}
          </div>
          <div class="red-tema-title">${esc(t.titulo)}</div>
          <div style="font-size:0.71rem; color:var(--text-muted); font-family:var(--font-mono);">${esc(t.bancaRef)}</div>
          <div class="red-tema-cmd">${esc(t.comando)}</div>
          <div class="red-tema-actions">
            <button type="button" class="btn btn-sm btn-red" data-write-tema="${esc(t.id)}">Escrever Agora</button>
            <button type="button" class="btn btn-sm" data-start-micro="intro" data-micro-tema="${esc(t.id)}">Micro 15 min</button>
          </div>
        </div>`;
      }).join("") : `<div class="empty-state" style="padding:20px;">Nenhum tema encontrado com esses filtros.</div>`;

      // Histórico
      let hist = redacoesCache.slice();
      if (redHistFilter !== "todos") hist = hist.filter(r => r.status === redHistFilter);
      $("redHistoricoList").innerHTML = hist.length ? hist.map(r => {
        const badgeCls = r.status === "avaliada" ? "green" : (r.status === "finalizada" ? "blue" : "gold");
        const statusTxt = r.status === "avaliada" ? `Nota ${r.notaTotal}/100` : (r.status === "finalizada" ? "Finalizada" : "Rascunho");
        return `<div class="rec-item-row" style="flex-wrap:wrap;">
          <div style="min-width:220px; flex:1;">
            <div style="display:flex; gap:6px; flex-wrap:wrap; margin-bottom:4px;">
              <span class="qgk-pill ${badgeCls}">${statusTxt}</span>
              <span class="qgk-pill">${r.tipo === "micro" ? "Micro-Treino" : r.tipo === "estudo_caso" ? "Estudo de Caso" : "Dissertação"}</span>
              <span class="qgk-pill">${r.linhas || 0}/${r.maxLinhas || 30} linhas</span>
              <span class="qgk-pill">${r.palavras || 0} palavras</span>
              ${(r.falhas || []).length ? `<span class="qgk-pill red">${r.falhas.length} falha(s)</span>` : ""}
            </div>
            <div style="font-size:0.86rem; font-weight:700; color:var(--text-primary);">${esc(r.titulo ? `${r.titulo} — ${r.temaTitulo}` : r.temaTitulo)}</div>
            <div style="font-size:0.72rem; color:var(--text-muted);">Atualizado em ${new Date(r.atualizadoEm || Date.now()).toLocaleString("pt-BR")}</div>
          </div>
          <div style="display:flex; gap:6px;">
            <button type="button" class="btn btn-xs btn-red" data-open-red="${esc(r.id)}">Abrir</button>
            <button type="button" class="btn btn-xs btn-gold" data-eval-red="${esc(r.id)}">Avaliar</button>
            <button type="button" class="btn btn-xs btn-ghost" data-del-red="${esc(r.id)}">✕</button>
          </div>
        </div>`;
      }).join("") : `<div class="empty-state" style="padding:18px; font-size:0.8rem;">Nenhum texto salvo ainda. Escolha um tema acima para começar!</div>`;
    }

    function pararTimerRedacao() {
      redTimerRunning = false;
      if (redTimerInt) { clearInterval(redTimerInt); redTimerInt = null; }
      const btn = $("btnRedTimerToggle");
      if (btn) { btn.textContent = "Iniciar"; btn.className = "btn btn-xs btn-green"; }
      const ro = $("redTimerReadout");
      if (ro) ro.classList.remove("running");
    }

    function atualizarTimerRedacaoUI() {
      const ro = $("redTimerReadout");
      if (!ro) return;
      ro.textContent = fmtMMSS(redTimerSec);
      ro.classList.toggle("low", redTimerSec > 0 && redTimerSec <= 300);
      ro.classList.toggle("running", redTimerRunning);
    }

    async function abrirEstudioTema(temaId, microId = null) {
      const tema = REDACAO_TEMAS.find(t => t.id === temaId) || REDACAO_TEMAS[0];
      const micro = microId ? MICRO_TREINO_MODOS.find(m => m.id === microId) : null;
      const agora = Date.now();
      const novo = {
        id: uid("red"),
        temaId: tema.id,
        temaTitulo: micro ? `${micro.nome}: ${tema.titulo}` : tema.titulo,
        tipo: micro ? "micro" : tema.tipo,
        microId: micro ? micro.id : null,
        eixo: tema.eixo,
        maxLinhas: micro ? micro.maxLinhas : tema.maxLinhas,
        titulo: "",
        texto: "",
        linhas: 0,
        palavras: 0,
        tempoSeg: 0,
        status: "rascunho",
        notas: { tema: 0, estrutura: 0, coesao: 0, norma: 0 },
        notaTotal: 0,
        xpCreditado: false,
        falhas: [],
        feedbackCharlie: null,
        criadoEm: agora,
        atualizadoEm: agora
      };
      try { await dbPut("redacoes", novo); } catch (_) {}
      redacoesCache.unshift(novo);
      abrirEstudioRegistro(novo.id, false);
    }

    function abrirEstudioRegistro(redId, irParaAval = false) {
      const reg = redacoesCache.find(r => r.id === redId);
      if (!reg) return;
      irPara("redacao");
      redAtual = reg;
      redTemaAtual = REDACAO_TEMAS.find(t => t.id === reg.temaId) || REDACAO_TEMAS[0];
      redMicroAtual = reg.microId ? MICRO_TREINO_MODOS.find(m => m.id === reg.microId) : null;
      redUltimaAnalise = reg.feedbackCharlie || null;

      pararTimerRedacao();
      const preset = redMicroAtual ? 900 : (reg.tipo === "estudo_caso" ? 2700 : 3600);
      $("redTimerPreset").value = String(preset);
      redTimerTotal = preset;
      redTimerSec = preset;
      atualizarTimerRedacaoUI();

      setRedView("studio");
      $("redStudioTitulo").textContent = reg.temaTitulo;
      $("redInputTituloTexto").value = reg.titulo || "";
      $("redEditor").value = reg.texto || "";
      $("redAutosaveStatus").textContent = `Salvo às ${fmtHoraLocal(reg.atualizadoEm)}`;

      atualizarBadgesStudio();
      renderizarAlertasStudio();
      renderizarSuporteEsqueleto();
      renderizarSuporteRepertorios();
      atualizarMetricasEditor();
      renderizarRubricaB3();
      renderizarResultadoCharlieB3();
      renderizarFalhasB3();

      if (irParaAval) {
        setTimeout(() => { $("redEvalPanel")?.scrollIntoView({ behavior: "smooth", block: "start" }); }, 120);
      }
    }

    function atualizarBadgesStudio() {
      if (!redAtual) return;
      const stCls = redAtual.status === "avaliada" ? "tag-green" : (redAtual.status === "finalizada" ? "tag-blue" : "tag-gold");
      $("redStudioBadges").innerHTML = `
        <span class="tag ${stCls} mono">${redAtual.status.toUpperCase()}</span>
        <span class="tag">${redAtual.tipo === "micro" ? "Micro-Treino 15 min" : redAtual.tipo === "estudo_caso" ? "Estudo de Caso" : "Dissertação"}</span>
        <span class="tag">${esc(redAtual.eixo)}</span>
        <span class="tag mono">Limite: ${redAtual.maxLinhas}L</span>
      `;
    }

    function renderizarAlertasStudio() {
      const ativos = alertasRedacaoCache.filter(a => a.ativo);
      const bar = $("redStudioAlertasBar");
      if (!ativos.length) { bar.style.display = "none"; return; }
      bar.style.display = "block";
      $("redStudioAlertasCnt").textContent = `${ativos.length} ativo(s)`;
      $("redStudioAlertasList").innerHTML = ativos.slice(0, 4).map(a => `
        <div class="alerta-mini-item">
          <span class="alerta-cnt">${a.ocorrencias || 1}x</span>
          <span><strong>${esc(a.titulo)}</strong> — ${esc(a.checklist || a.descricao || "")}</span>
        </div>
      `).join("");
    }

    function destacarPalavrasChave(texto, kwsPresentes) {
      let safe = esc(texto);
      if (!kwsPresentes.length) return safe;
      kwsPresentes.forEach(kw => {
        if (kw.length < 3) return;
        const re = new RegExp(`(${escapeRegex(kw)})`, "gi");
        safe = safe.replace(re, `<mark class="red-hl">$1</mark>`);
      });
      return safe;
    }

    function renderizarSuporteProposta() {
      if (!redTemaAtual) return;
      const textoNorm = normTxt($("redEditor").value || "");
      const kws = redTemaAtual.palavrasChave || [];
      const presentes = kws.filter(k => textoNorm.includes(normTxt(k)));
      const box = $("redSupProposta");
      box.innerHTML = `
        ${redMicroAtual ? `<div class="alerta-box" style="background:var(--blue-soft); border-color:var(--blue-border); border-left-color:var(--blue); margin-bottom:10px;">
          <div class="alerta-box-title" style="color:#93C5FD;">Modo Micro-Treino (${redMicroAtual.tempoMin} min)</div>
          <div style="font-size:0.79rem; color:var(--text-primary); line-height:1.45;">${esc(redMicroAtual.instrucao)}</div>
        </div>` : ""}
        <div style="font-size:0.83rem; line-height:1.55; color:var(--text-primary); margin-bottom:12px;">
          <strong style="display:block; font-size:0.72rem; text-transform:uppercase; color:var(--text-muted); margin-bottom:4px;">Comando da Proposta</strong>
          ${destacarPalavrasChave(redTemaAtual.comando, presentes)}
        </div>
        <div style="margin-bottom:12px;">
          <div style="display:flex; justify-content:space-between; font-size:0.74rem; color:var(--text-muted);">
            <strong>Palavras-chave do tema</strong>
            <span class="mono" style="color:${presentes.length >= Math.ceil(kws.length * 0.5) ? "var(--green)" : "var(--gold)"};">${presentes.length}/${kws.length}</span>
          </div>
          <div class="red-kw-wrap">
            ${kws.map(k => {
              const hit = textoNorm.includes(normTxt(k));
              return `<span class="red-kw-chip ${hit ? "hit" : ""}">${hit ? "✓" : "○"} ${esc(k)}</span>`;
            }).join("")}
          </div>
        </div>
        ${(redTemaAtual.textosMotivadores || []).map(m => `
          <div class="red-motiv-box">
            <strong>${esc(m.fonte)}</strong>
            ${destacarPalavrasChave(m.corpo, presentes)}
          </div>
        `).join("")}
      `;
    }

    function inserirNoEditor(trecho, quebraAntes = false) {
      const ed = $("redEditor");
      if (!ed) return;
      const start = ed.selectionStart ?? ed.value.length;
      const end = ed.selectionEnd ?? ed.value.length;
      const before = ed.value.slice(0, start);
      const after = ed.value.slice(end);
      const sep = quebraAntes && before.trim().length > 0 && !before.endsWith("\n\n")
        ? (before.endsWith("\n") ? "\n" : "\n\n")
        : (before.length > 0 && !/[\s\n]$/.test(before) && !quebraAntes ? " " : "");
      const ins = sep + trecho + (quebraAntes ? "" : " ");
      ed.value = before + ins + after;
      const pos = before.length + ins.length;
      ed.focus();
      ed.setSelectionRange(pos, pos);
      atualizarMetricasEditor();
      agendarAutosaveRedacao();
    }

    function renderizarSuporteEsqueleto() {
      if (!redTemaAtual) return;
      const sk = redTemaAtual.esqueleto || {};
      const blocos = [
        { k: "introducao", lbl: redTemaAtual.tipo === "estudo_caso" ? "Quesito 1 / Abertura" : "1. Introdução & Tese" },
        { k: "d1", lbl: redTemaAtual.tipo === "estudo_caso" ? "Quesito 2 / Fundamentação" : "2. Desenvolvimento 1 (D1)" },
        { k: "d2", lbl: redTemaAtual.tipo === "estudo_caso" ? "Quesito 3 / Conduta Operacional" : "3. Desenvolvimento 2 (D2)" },
        { k: "conclusao", lbl: redTemaAtual.tipo === "estudo_caso" ? "Fechamento Técnico" : "4. Conclusão / Encaminhamento" }
      ];
      $("redSupEsqueleto").innerHTML = `
        <p style="font-size:0.76rem; color:var(--text-muted); margin-bottom:10px;">Use o esqueleto para planejar antes de redigir. Clique em <strong>Inserir</strong> para enviar o molde à folha.</p>
        ${blocos.map(b => sk[b.k] ? `
          <div class="red-skel-card">
            <div class="red-skel-head">
              <span class="red-skel-title">${esc(b.lbl)}</span>
              <button type="button" class="btn btn-xs" data-ins-skel="${b.k}">+ Inserir</button>
            </div>
            <div class="red-skel-body">${esc(sk[b.k])}</div>
          </div>
        ` : "").join("")}
      `;
      $("redSupEsqueleto").querySelectorAll("[data-ins-skel]").forEach(btn => {
        btn.addEventListener("click", () => {
          const txt = sk[btn.dataset.insSkel];
          if (txt) inserirNoEditor(txt, true);
        });
      });
    }

    function renderizarSuporteRepertorios() {
      const box = $("redSupRepertorios");
      const sugIds = new Set((redTemaAtual && redTemaAtual.repertoriosSugeridos) || []);
      const todosRep = repertoriosCustomCache.concat(REDACAO_REPERTORIOS).sort((a, b) => {
        const as = sugIds.has(a.id) ? 1 : 0;
        const bs = sugIds.has(b.id) ? 1 : 0;
        return bs - as;
      });
      box.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; margin-bottom:10px;">
          <strong style="font-size:0.78rem; color:var(--text-primary);">Conectivos Rápidos</strong>
          <button type="button" class="btn btn-xs btn-gold" id="btnRedNovoRepertorio">+ Repertório</button>
        </div>
        ${Object.entries(REDACAO_CONECTIVOS).map(([grp, arr]) => `
          <div class="red-conn-group">
            <div class="red-conn-label">${esc(grp)}</div>
            <div class="red-conn-chips">
              ${arr.map(c => `<button type="button" class="red-conn-chip" data-ins-conn="${esc(c)}">${esc(c)}</button>`).join("")}
            </div>
          </div>
        `).join("")}
        <hr style="border:none; border-top:1px solid var(--border); margin:12px 0;">
        <strong style="display:block; font-size:0.78rem; color:var(--text-primary); margin-bottom:8px;">Banco de Repertórios (${todosRep.length})</strong>
        ${todosRep.map(r => `
          <div class="red-rep-card ${sugIds.has(r.id) ? "suggested" : ""}">
            <div class="red-rep-head">
              <span class="red-rep-title">${sugIds.has(r.id) ? "★ " : ""}${esc(r.titulo)}</span>
              <button type="button" class="btn btn-xs" data-ins-rep="${esc(r.id)}">+ Inserir</button>
            </div>
            <div class="red-rep-body">${esc(r.texto)}</div>
          </div>
        `).join("")}
      `;
      box.querySelectorAll("[data-ins-conn]").forEach(btn => {
        btn.addEventListener("click", () => inserirNoEditor(btn.dataset.insConn, false));
      });
      box.querySelectorAll("[data-ins-rep]").forEach(btn => {
        btn.addEventListener("click", () => {
          const rep = todosRep.find(x => x.id === btn.dataset.insRep);
          if (rep) inserirNoEditor(rep.texto, true);
        });
      });
      const bNR = $("btnRedNovoRepertorio");
      if (bNR) bNR.addEventListener("click", abrirModalNovoRepertorio);
    }

    function abrirModalNovoRepertorio() {
      showModal({
        title: "Adicionar Repertório Personalizado",
        bodyHtml: `
          <div style="display:flex; flex-direction:column; gap:10px;">
            <div><label style="font-size:0.78rem; color:var(--text-muted); display:block; margin-bottom:4px;">Título / Fonte</label>
              <input type="text" class="qgk-field" id="mRepTitulo" placeholder="Ex.: Art. 244 CPP — Busca pessoal"></div>
            <div><label style="font-size:0.78rem; color:var(--text-muted); display:block; margin-bottom:4px;">Eixo Temático</label>
              <select class="qgk-field" id="mRepEixo">
                <option>Segurança Pública</option><option>Direitos Humanos</option><option>Administração Pública</option><option>Atualidades</option><option>Geral</option>
              </select></div>
            <div><label style="font-size:0.78rem; color:var(--text-muted); display:block; margin-bottom:4px;">Texto do Repertório</label>
              <textarea class="qgk-field" id="mRepTexto" placeholder="Resumo ou citação pronta para usar na redação..."></textarea></div>
          </div>
        `,
        buttons: [
          { label: "Cancelar", cls: "btn-ghost" },
          {
            label: "Salvar Repertório", cls: "btn-red",
            onClick: () => {
              const titulo = ($("mRepTitulo").value || "").trim();
              const texto = ($("mRepTexto").value || "").trim();
              const eixo = $("mRepEixo").value;
              if (!titulo || !texto) {
                showToast({ type: "warn", kicker: "REPERTÓRIO", title: "Preencha título e texto." });
                return false;
              }
              const item = { id: uid("repc"), titulo, eixo, texto, custom: true, criadoEm: Date.now() };
              repertoriosCustomCache.unshift(item);
              dbPut("repertorios", item).catch(() => {});
              renderizarSuporteRepertorios();
              showToast({ type: "ok", kicker: "REPERTÓRIO", title: "Salvo no IndexedDB." });
            }
          }
        ]
      });
    }

    function estimarLinhasFolha(texto, edEl) {
      if (!texto || !texto.length) return 0;
      // Estimativa de folha de prova oficial (~68 caracteres por linha) combinada com quebras de parágrafo
      const paras = texto.split("\n");
      let est = 0;
      for (const p of paras) {
        if (p.length === 0) { est += 1; continue; }
        est += Math.max(1, Math.ceil(p.length / 68));
      }
      // Se o editor estiver visível, garante coerência com scrollHeight real
      if (edEl && edEl.clientWidth > 120) {
        // Usa espelho invisível apenas pelo cálculo de scrollHeight via largura real aproximada (~7.4px/char)
        const charsPerLine = Math.max(28, Math.floor((edEl.clientWidth - 28) / 6.7));
        let vis = 0;
        for (const p of paras) {
          vis += p.length === 0 ? 1 : Math.max(1, Math.ceil(p.length / charsPerLine));
        }
        return Math.max(paras.length, vis);
      }
      return est;
    }

    function atualizarMetricasEditor() {
      if (!redAtual) return;
      const ed = $("redEditor");
      const texto = ed.value || "";
      const trim = texto.trim();
      const palavras = trim ? trim.split(/\s+/).filter(Boolean).length : 0;
      const paragrafos = trim ? texto.split(/\n+/).filter(l => l.trim().length > 0).length : 0;
      const linhas = estimarLinhasFolha(texto, ed);
      const maxL = redAtual.maxLinhas || 30;

      // Renderiza numeração pautada
      const totalGutter = Math.max(maxL, linhas + 2);
      const nums = [];
      for (let i = 1; i <= totalGutter; i++) {
        nums.push(`<div class="${i > maxL ? "ln-over" : ""}">${String(i).padStart(2, "0")}</div>`);
      }
      $("redGutter").innerHTML = nums.join("");
      $("redGutter").scrollTop = ed.scrollTop;

      const sL = $("redStatLinhas");
      sL.textContent = `Linhas: ${linhas} / ${maxL}`;
      sL.className = linhas > maxL ? "over" : (linhas >= Math.floor(maxL * 0.65) ? "good" : "");
      $("redStatParagrafos").textContent = `Parágrafos: ${paragrafos}`;
      $("redStatPalavras").textContent = `Palavras: ${palavras}`;
      $("redStatChars").textContent = `Caracteres: ${texto.length}`;

      redAtual.linhas = linhas;
      redAtual.palavras = palavras;
      renderizarSuporteProposta();
    }

    function agendarAutosaveRedacao() {
      if (!redAtual) return;
      $("redAutosaveStatus").textContent = "Salvando...";
      if (redAutosaveTimer) clearTimeout(redAutosaveTimer);
      redAutosaveTimer = setTimeout(() => salvarRedacaoAtual(true), 700);
    }

    async function salvarRedacaoAtual(silencioso = false) {
      if (!redAtual) return;
      if (redAutosaveTimer) { clearTimeout(redAutosaveTimer); redAutosaveTimer = null; }
      redAtual.titulo = ($("redInputTituloTexto").value || "").trim();
      redAtual.texto = $("redEditor").value || "";
      redAtual.atualizadoEm = Date.now();
      try { await dbPut("redacoes", redAtual); } catch (_) {}
      const idx = redacoesCache.findIndex(r => r.id === redAtual.id);
      if (idx >= 0) redacoesCache[idx] = redAtual; else redacoesCache.unshift(redAtual);
      $("redAutosaveStatus").textContent = `Salvo automaticamente às ${fmtHoraLocal(redAtual.atualizadoEm)}`;
      atualizarBadgesStudio();
      if (!silencioso) showToast({ type: "ok", kicker: "REDAÇÃO", title: "Texto salvo no IndexedDB." });
    }

    function imprimirFolhaRedacao() {
      if (!redAtual) return;
      const texto = ($("redEditor").value || "").trim();
      const maxL = redAtual.maxLinhas || 30;
      const paras = texto ? texto.split("\n") : [];
      const linhasArr = [];
      paras.forEach(p => {
        if (!p.trim()) { linhasArr.push(""); return; }
        const words = p.split(/\s+/);
        let cur = "    ";
        for (const w of words) {
          if ((cur + w).length > 74) { linhasArr.push(cur.trimEnd()); cur = w + " "; }
          else cur += w + " ";
        }
        if (cur.trim()) linhasArr.push(cur.trimEnd());
      });
      const total = Math.max(maxL, linhasArr.length);
      let rows = "";
      for (let i = 0; i < total; i++) {
        rows += `<div class="red-print-line"><span class="red-print-ln">${String(i + 1).padStart(2, "0")}</span><span>${esc(linhasArr[i] || "")}</span></div>`;
      }
      $("redPrintSheet").innerHTML = `
        <div class="red-print-head">
          <div style="font-size:10pt; font-weight:700; letter-spacing:1px;">QGK TÁTICO · FOLHA OFICIAL DE RESPOSTA</div>
          <div style="font-size:13pt; font-weight:800; margin:4px 0;">${esc(redAtual.temaTitulo)}</div>
          <div style="font-size:9pt; color:#374151;">Data: ${formatarDataBr(estado.diaAtual)} · Tipo: ${redAtual.tipo === "estudo_caso" ? "Estudo de Caso" : redAtual.tipo === "micro" ? "Micro-Treino" : "Dissertação"} · Limite: ${maxL} linhas · Palavras: ${redAtual.palavras || 0}${redAtual.status === "avaliada" ? ` · Nota: ${redAtual.notaTotal}/100` : ""}</div>
          ${redAtual.titulo ? `<div style="font-size:11pt; font-weight:700; text-align:center; margin-top:8px;">${esc(redAtual.titulo)}</div>` : ""}
        </div>
        ${rows}
      `;
      document.body.classList.add("printing-redacao");
      const cleanup = () => document.body.classList.remove("printing-redacao");
      window.addEventListener("afterprint", cleanup, { once: true });
      try { window.print(); } catch (_) {}
      setTimeout(cleanup, 1200);
    }

    function nivelNota(val) {
      if (val >= 21) return { txt: "Excelente", cls: "green" };
      if (val >= 16) return { txt: "Bom", cls: "blue" };
      if (val >= 10) return { txt: "Regular", cls: "gold" };
      return { txt: "Atenção", cls: "red" };
    }

    function renderizarRubricaB3() {
      if (!redAtual) return;
      const notas = redAtual.notas || { tema: 0, estrutura: 0, coesao: 0, norma: 0 };
      $("redRubricGrid").innerHTML = REDACAO_CRITERIOS.map(c => {
        const v = Number(notas[c.id] || 0);
        const nv = nivelNota(v);
        return `<div class="red-rubric-card">
          <div class="red-rubric-head">
            <strong>${esc(c.nome)}</strong>
            <span class="qgk-pill ${nv.cls}" id="redNv_${c.id}">${nv.txt}</span>
          </div>
          <div style="font-size:0.74rem; color:var(--text-muted); line-height:1.4;">${esc(c.desc)}</div>
          <div class="red-rubric-slider">
            <input type="range" min="0" max="25" step="1" value="${v}" data-rub-range="${c.id}" aria-label="${esc(c.nome)}">
            <input type="number" class="qgk-field" min="0" max="25" value="${v}" data-rub-num="${c.id}" aria-label="Nota ${esc(c.nome)}">
          </div>
        </div>`;
      }).join("");
      const syncNota = (cid, raw) => {
        const val = Math.max(0, Math.min(25, Math.round(Number(raw) || 0)));
        redAtual.notas[cid] = val;
        const rg = $("redRubricGrid").querySelector(`[data-rub-range="${cid}"]`);
        const nm = $("redRubricGrid").querySelector(`[data-rub-num="${cid}"]`);
        if (rg) rg.value = String(val);
        if (nm) nm.value = String(val);
        const nv = nivelNota(val);
        const pill = $(`redNv_${cid}`);
        if (pill) { pill.textContent = nv.txt; pill.className = `qgk-pill ${nv.cls}`; }
        atualizarNotaTotalB3();
      };
      $("redRubricGrid").querySelectorAll("[data-rub-range]").forEach(el => el.addEventListener("input", () => syncNota(el.dataset.rubRange, el.value)));
      $("redRubricGrid").querySelectorAll("[data-rub-num]").forEach(el => el.addEventListener("input", () => syncNota(el.dataset.rubNum, el.value)));
      atualizarNotaTotalB3();
    }

    function atualizarNotaTotalB3() {
      if (!redAtual) return;
      const n = redAtual.notas || {};
      const tot = (Number(n.tema) || 0) + (Number(n.estrutura) || 0) + (Number(n.coesao) || 0) + (Number(n.norma) || 0);
      redAtual.notaTotal = tot;
      $("redNotaTotalNum").innerHTML = `${tot} <span style="font-size:1rem; color:var(--text-muted);">/ 100</span>`;
      $("redNotaTotalNum").style.color = tot >= 80 ? "var(--green)" : tot >= 60 ? "var(--gold)" : "var(--red-bright)";
    }

    async function salvarAvaliacaoRedacao() {
      if (!redAtual) return;
      await salvarRedacaoAtual(true);
      atualizarNotaTotalB3();
      redAtual.status = "avaliada";
      let xpMsg = "";
      if (!redAtual.xpCreditado) {
        redAtual.xpCreditado = true;
        if (redAtual.tipo === "micro") {
          estado.diario.microTreinos = (estado.diario.microTreinos || 0) + 1;
          ganharXP(35);
          xpMsg = " (+35 XP)";
        } else {
          estado.diario.redacoes = (estado.diario.redacoes || 0) + 1;
          ganharXP(70);
          xpMsg = " (+70 XP)";
        }
        tocarSomBreve();
      }
      await salvarRedacaoAtual(true);
      atualizarBadgesV43();
      showToast({ type: "ok", kicker: "AVALIAÇÃO SALVA", title: `Nota ${redAtual.notaTotal}/100 registrada${xpMsg}!`, desc: "Converta abaixo eventuais falhas para o próximo Sprint (Fluxo B)." });
    }

    async function analisarRedacaoCharlie() {
      if (!redAtual || !redTemaAtual) return;
      await salvarRedacaoAtual(true);
      const texto = ($("redEditor").value || "").trim();
      if (texto.length < 30) {
        showToast({ type: "warn", kicker: "CHARLIE I.A.", title: "Texto muito curto", desc: "Escreva pelo menos 1 parágrafo (ou clique em 'Carregar Exemplo') para analisar." });
        return;
      }
      const textoNorm = normTxt(texto);
      const paras = texto.split(/\n+/).map(p => p.trim()).filter(Boolean);
      const palavras = texto.split(/\s+/).filter(Boolean);
      const linhas = estimarLinhasFolha(texto, $("redEditor"));
      const maxL = redAtual.maxLinhas || 30;
      const isMicro = redAtual.tipo === "micro";
      const isCaso = redAtual.tipo === "estudo_caso";

      const pontosFortes = [];
      const melhorias = [];
      const reescritas = [];
      const novasFalhas = [];

      const addFalha = (criterio, titulo, descricao, checklist, trecho = "") => {
        novasFalhas.push({ criterio, titulo, descricao, checklist, trecho });
      };

      // 1. Adequação ao Tema
      const kws = redTemaAtual.palavrasChave || [];
      const hitKws = kws.filter(k => textoNorm.includes(normTxt(k)));
      const missKws = kws.filter(k => !textoNorm.includes(normTxt(k)));
      const kwRatio = kws.length ? hitKws.length / kws.length : 1;
      let sTema = Math.round(10 + kwRatio * 15);
      if (kwRatio >= 0.62) {
        pontosFortes.push(`Boa aderência temática: contemplou <strong>${hitKws.length}/${kws.length}</strong> palavras-chave (${hitKws.join(", ")}).`);
      } else {
        sTema = Math.min(sTema, 16);
        melhorias.push(`Baixa cobertura de termos-chave (<strong>${hitKws.length}/${kws.length}</strong>). Considere abordar: <em>${missKws.slice(0, 4).join(", ")}</em>.`);
        addFalha("tema", "Fuga parcial ou cobertura baixa do tema", `Utilizou apenas ${hitKws.length} de ${kws.length} palavras-chave centrais (${missKws.slice(0, 3).join(", ")} ausentes).`, "Retomar explicitamente os termos-chave do comando na tese e em D1/D2.");
      }

      // 2. Estrutura e Argumentação
      let sEst = 20;
      if (linhas > maxL) {
        sEst -= 5;
        melhorias.push(`Texto ultrapassou o limite da folha (<strong>${linhas}/${maxL} linhas</strong>). Em prova, linhas excedentes são desconsideradas.`);
        addFalha("estrutura", "Excesso de linhas acima do limite da folha", `O texto atingiu ${linhas} linhas (limite ${maxL}).`, "Planejar 6–7 linhas por parágrafo e cortar períodos redundantes.");
      } else if (!isMicro && linhas < (isCaso ? 10 : 16)) {
        sEst -= 6;
        melhorias.push(`Extensão curta (<strong>${linhas}/${maxL} linhas</strong>). Desenvolva melhor a fundamentação para não perder nota em argumentação.`);
        addFalha("estrutura", "Texto curto / argumentação pouco desenvolvida", `Apenas ${linhas} linhas em proposta de até ${maxL}.`, "Aprofundar cada parágrafo com repertório + explicação crítica.");
      } else {
        pontosFortes.push(`Extensão adequada à folha oficial (<strong>${linhas}/${maxL} linhas</strong>, ${palavras.length} palavras).`);
      }

      if (!isMicro) {
        if (isCaso && paras.length >= 2) {
          pontosFortes.push(`Estudo de caso dividido em <strong>${paras.length} parágrafos</strong> objetivos.`);
          sEst += 2;
        } else if (!isCaso && paras.length >= 4 && paras.length <= 5) {
          pontosFortes.push(`Estrutura dissertativa clássica em <strong>${paras.length} parágrafos</strong> (introdução, desenvolvimento e conclusão).`);
          sEst += 3;
        } else {
          sEst -= 4;
          melhorias.push(`Divisão em <strong>${paras.length} parágrafo(s)</strong>. Para ${isCaso ? "estudo de caso, prefira 3 parágrafos (1 por quesito)" : "dissertação, prefira 4 parágrafos (Intro + D1 + D2 + Conclusão)"}.`);
          addFalha("estrutura", "Paragrafação desequilibrada", `Utilizou ${paras.length} parágrafo(s) fora do padrão recomendado.`, "Organizar a dissertação em 4 parágrafos (Intro, D1, D2 e Conclusão).");
        }
        // Checa marcador de conclusão no último parágrafo
        const ultNorm = normTxt(paras[paras.length - 1] || "");
        if (!/(portanto|dessarte|diante do exposto|por fim|em sintese|logo,|assim,|infere-se|conclui-se)/.test(ultNorm)) {
          sEst -= 2;
          melhorias.push(`O último parágrafo não traz conectivo conclusivo claro (ex.: <em>"Portanto,"</em>, <em>"Diante do exposto,"</em>, <em>"Por fim,"</em>).`);
        }
      }
      // Checa referência normativa / repertório
      if (/\b(art\.?|lei|constituic|cf\/88|cpp|codigo|stf|stj|decreto|tema \d+|segundo|conforme)\b/i.test(textoNorm)) {
        pontosFortes.push(`Presença de marcação de repertório/fundamentação (lei, autor ou referência institucional).`);
        sEst += 2;
      } else {
        sEst -= 3;
        melhorias.push(`Não detectei citação explícita de lei, artigo ou repertório sociocultural. Inclua ao menos 1 referência pertinente.`);
        addFalha("estrutura", "Repertório ou fundamentação legal ausente", "O texto não citou explicitamente artigo, lei, jurisprudência ou autor de apoio.", "Incluir ao menos 1 repertório legítimo e articulá-lo ao argumento.");
      }

      // 3. Coesão e Conectivos
      const connFound = REDACAO_CONECTIVOS_LISTA.filter(c => textoNorm.includes(c));
      let sCoes = Math.min(24, 10 + connFound.length * 3);
      if (connFound.length >= 3 || (isMicro && connFound.length >= 1)) {
        pontosFortes.push(`Boa variedade de conectivos (<strong>${connFound.length}</strong> encontrados: <em>${connFound.slice(0, 5).join(", ")}</em>).`);
      } else {
        melhorias.push(`Poucos operadores argumentativos detectados (<strong>${connFound.length}</strong>). Use conectivos no início de D1, D2 e Conclusão.`);
        addFalha("coesao", "Poucos conectivos interparágrafos", `Foram detectados apenas ${connFound.length} conectivo(s) no texto.`, "Iniciar D1 (Em primeiro plano), D2 (Ademais) e Conclusão (Portanto).");
      }
      // Repetição lexical
      const freq = new Map();
      const kwSet = new Set(kws.map(normTxt));
      palavras.forEach(w => {
        const clean = normTxt(w).replace(/[^a-z0-9]/g, "");
        if (clean.length >= 5 && !REDACAO_STOPWORDS.has(clean) && !kwSet.has(clean)) {
          freq.set(clean, (freq.get(clean) || 0) + 1);
        }
      });
      const repetidas = Array.from(freq.entries()).filter(([, c]) => c >= 4).sort((a, b) => b[1] - a[1]).slice(0, 4);
      if (repetidas.length) {
        sCoes -= Math.min(5, repetidas.length * 2);
        melhorias.push(`Repetições frequentes: ${repetidas.map(([w, c]) => `<strong>${esc(w)}</strong> (${c}x)`).join(", ")}. Troque por sinônimos ou pronomes.`);
        addFalha("coesao", "Repetição excessiva de palavras", `Termos repetidos: ${repetidas.map(([w, c]) => `${w} (${c}x)`).join(", ")}.`, "Revisar o rascunho substituindo palavras repetidas por sinônimos.");
      }

      // 4. Norma Culta & Estilo
      let sNorma = 23;
      REDACAO_REESCRITAS.forEach(rule => {
        const m = texto.match(rule.pat);
        if (m && m.length) {
          reescritas.push({ orig: m[0], sug: rule.sug, motivo: rule.motivo, qtd: m.length });
          sNorma -= rule.orig === "onde" || rule.orig === "através de" ? 1 : 2;
        }
      });
      if (reescritas.some(r => r.orig !== "onde" && r.orig !== "através de")) {
        addFalha("norma", "Oralidade, clichês ou 1ª pessoa do singular", `Expressões sinalizadas: ${reescritas.slice(0, 3).map(r => `'${r.orig}'`).join(", ")}.`, "Manter 3ª pessoa impessoal e substituir marcas de oralidade/clichês.");
      }
      // Períodos muito longos
      const frases = texto.split(/[.!?]+/).map(s => s.trim()).filter(Boolean);
      const longas = frases.filter(f => f.split(/\s+/).length > 48);
      if (longas.length) {
        sNorma -= Math.min(4, longas.length * 2);
        melhorias.push(`Encontrados <strong>${longas.length}</strong> período(s) muito longo(s) (&gt;48 palavras). Quebre em frases mais curtas para evitar erro de pontuação.`);
        addFalha("coesao", "Períodos muito longos sem ponto final", `Há ${longas.length} período(s) com mais de 48 palavras.`, "Dividir períodos acima de 4 linhas usando ponto final e conectivo.");
      }
      if (/\s{2,}/.test(texto)) {
        sNorma -= 1;
        melhorias.push(`Há espaços duplos no texto — revise a formatação antes de exportar.`);
      }
      const semPontoFinal = paras.filter(p => !/[.!?]$/.test(p));
      if (semPontoFinal.length) {
        sNorma -= 2;
        melhorias.push(`<strong>${semPontoFinal.length}</strong> parágrafo(s) sem pontuação final ('.').`);
      }

      const clamp = v => Math.max(4, Math.min(25, Math.round(v)));
      const sugeridas = { tema: clamp(sTema), estrutura: clamp(sEst), coesao: clamp(sCoes), norma: clamp(sNorma) };
      const totalSug = sugeridas.tema + sugeridas.estrutura + sugeridas.coesao + sugeridas.norma;

      redUltimaAnalise = {
        geradoEm: Date.now(),
        sugeridas,
        totalSug,
        pontosFortes,
        melhorias,
        reescritas,
        kwsHit: hitKws.length,
        kwsTotal: kws.length,
        connCount: connFound.length
      };
      redAtual.feedbackCharlie = redUltimaAnalise;

      // Adiciona novas falhas sem duplicar títulos já existentes
      const existingTitles = new Set((redAtual.falhas || []).map(f => normTxt(f.titulo)));
      let added = 0;
      novasFalhas.forEach(nf => {
        if (!existingTitles.has(normTxt(nf.titulo))) {
          existingTitles.add(normTxt(nf.titulo));
          redAtual.falhas.push({
            id: uid("flh"),
            criterio: nf.criterio,
            titulo: nf.titulo,
            descricao: nf.descricao,
            checklist: nf.checklist,
            trecho: nf.trecho || "",
            origem: "charlie",
            convertida: { flash: false, card: false, alerta: false }
          });
          added++;
        }
      });

      await salvarRedacaoAtual(true);
      renderizarResultadoCharlieB3();
      renderizarFalhasB3();
      showToast({
        type: "info",
        kicker: "CHARLIE I.A.",
        title: `Diagnóstico concluído (ref. ${totalSug}/100)`,
        desc: added ? `${added} ponto(s) de melhoria adicionado(s) ao Fluxo B.` : "Revise os apontamentos e sugestões de reescrita abaixo."
      });
    }

    function renderizarResultadoCharlieB3() {
      const box = $("redCharlieResult");
      const btnAp = $("btnRedAplicarSugerida");
      if (!redUltimaAnalise) {
        box.style.display = "none";
        btnAp.style.display = "none";
        return;
      }
      const a = redUltimaAnalise;
      box.style.display = "block";
      btnAp.style.display = "inline-flex";
      box.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:8px;">
          <h4 style="margin:0;">🤖 Diagnóstico Offline — Charlie I.A.</h4>
          <span class="tag tag-blue mono">Ref.: ${a.totalSug}/100 (T:${a.sugeridas.tema} · E:${a.sugeridas.estrutura} · C:${a.sugeridas.coesao} · N:${a.sugeridas.norma})</span>
        </div>
        ${a.pontosFortes.length ? `<div><strong style="color:var(--green);">Pontos fortes:</strong><ul>${a.pontosFortes.map(x => `<li>${x}</li>`).join("")}</ul></div>` : ""}
        ${a.melhorias.length ? `<div><strong style="color:#FCD34D;">Pontos a melhorar:</strong><ul>${a.melhorias.map(x => `<li>${x}</li>`).join("")}</ul></div>` : `<div style="color:var(--green);"><strong>Excelente!</strong> Nenhum desvio estrutural grave detectado nesta leitura automática.</div>`}
        ${a.reescritas.length ? `<div><strong style="color:#FCA5A5;">Sugestões de reescrita (norma culta):</strong><ul>${a.reescritas.map(r => `<li><span class="mono" style="color:#FCA5A5;">"${esc(r.orig)}"</span> (${r.qtd}x) → <strong style="color:#6EE7B7;">${esc(r.sug)}</strong> <span style="color:var(--text-muted);">— ${esc(r.motivo)}</span></li>`).join("")}</ul></div>` : ""}
      `;
    }

    function renderizarFalhasB3() {
      const wrap = $("redFalhasList");
      if (!redAtual || !wrap) return;
      const falhas = redAtual.falhas || [];
      if (!falhas.length) {
        wrap.innerHTML = `<div class="empty-state" style="padding:16px; font-size:0.8rem;">Nenhuma falha registrada neste texto. Clique em <strong>"Analisar com Charlie I.A."</strong> ou <strong>"+ Registrar Falha"</strong> para ativar a conversão em 1 clique do Fluxo B.</div>`;
        return;
      }
      wrap.innerHTML = falhas.map(f => {
        const cv = f.convertida || { flash: false, card: false, alerta: false };
        return `<div class="red-falha-row">
          <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
            <div>
              <div style="display:flex; gap:6px; flex-wrap:wrap; margin-bottom:4px;">
                <span class="qgk-pill red">${esc(labelCriterio(f.criterio))}</span>
                ${f.origem === "charlie" ? `<span class="qgk-pill blue">Charlie I.A.</span>` : `<span class="qgk-pill">Manual</span>`}
              </div>
              <div style="font-size:0.88rem; font-weight:800; color:var(--text-primary);">${esc(f.titulo)}</div>
              <div style="font-size:0.79rem; color:var(--text-secondary); margin-top:2px;">${esc(f.descricao)}</div>
            </div>
            <button type="button" class="btn btn-xs btn-ghost" data-del-falha="${esc(f.id)}" title="Remover falha">✕</button>
          </div>
          <div class="red-falha-actions">
            <button type="button" class="btn btn-xs ${cv.flash ? "btn-green" : ""}" data-conv-falha="${esc(f.id)}" data-conv-mode="flash" ${cv.flash ? "disabled" : ""}>${cv.flash ? "✓ Flashcard SM-2" : "+ Flashcard SM-2"}</button>
            <button type="button" class="btn btn-xs ${cv.card ? "btn-green" : ""}" data-conv-falha="${esc(f.id)}" data-conv-mode="card" ${cv.card ? "disabled" : ""}>${cv.card ? "✓ Card no Sprint" : "+ Card Esqueleto/Sprint"}</button>
            <button type="button" class="btn btn-xs ${cv.alerta ? "btn-green" : ""}" data-conv-falha="${esc(f.id)}" data-conv-mode="alerta" ${cv.alerta ? "disabled" : ""}>${cv.alerta ? "✓ Alerta Pré-Escrita" : "+ Alerta Pré-Escrita"}</button>
            ${!(cv.flash && cv.card && cv.alerta) ? `<button type="button" class="btn btn-xs btn-red" data-conv-falha="${esc(f.id)}" data-conv-mode="todos">Converter nos 3</button>` : ""}
          </div>
        </div>`;
      }).join("");
    }

    function abrirModalAdicionarFalha() {
      if (!redAtual) return;
      showModal({
        title: "Registrar Falha (Fluxo B)",
        bodyHtml: `
          <div style="display:flex; flex-direction:column; gap:10px;">
            <div>
              <label style="font-size:0.76rem; color:var(--text-muted); display:block; margin-bottom:4px;">Modelos rápidos (opcional)</label>
              <select class="qgk-field" id="mFalhaPreset">
                <option value="">— Escolher falha comum —</option>
                ${REDACAO_FALHA_PRESETS.map((p, i) => `<option value="${i}">[${esc(labelCriterio(p.criterio))}] ${esc(p.titulo)}</option>`).join("")}
              </select>
            </div>
            <div>
              <label style="font-size:0.76rem; color:var(--text-muted); display:block; margin-bottom:4px;">Critério</label>
              <select class="qgk-field" id="mFalhaCrit">
                ${REDACAO_CRITERIOS.map(c => `<option value="${c.id}">${esc(c.nome)}</option>`).join("")}
              </select>
            </div>
            <div>
              <label style="font-size:0.76rem; color:var(--text-muted); display:block; margin-bottom:4px;">Título da falha</label>
              <input type="text" class="qgk-field" id="mFalhaTitulo" placeholder="Ex.: Poucos conectivos interparágrafos">
            </div>
            <div>
              <label style="font-size:0.76rem; color:var(--text-muted); display:block; margin-bottom:4px;">Descrição / Observação</label>
              <textarea class="qgk-field" id="mFalhaDesc" placeholder="O que ocorreu e como corrigir na próxima redação..."></textarea>
            </div>
            <div>
              <label style="font-size:0.76rem; color:var(--text-muted); display:block; margin-bottom:4px;">Checklist rápido pré-escrita</label>
              <input type="text" class="qgk-field" id="mFalhaCheck" placeholder="Ex.: Iniciar D2 com 'Ademais,' e conclusão com 'Portanto,'">
            </div>
          </div>
        `,
        buttons: [
          { label: "Cancelar", cls: "btn-ghost" },
          {
            label: "Adicionar Falha", cls: "btn-red",
            onClick: () => {
              const titulo = ($("mFalhaTitulo").value || "").trim();
              if (!titulo) {
                showToast({ type: "warn", kicker: "FLUXO B", title: "Informe o título da falha." });
                return false;
              }
              redAtual.falhas.push({
                id: uid("flh"),
                criterio: $("mFalhaCrit").value,
                titulo,
                descricao: ($("mFalhaDesc").value || "").trim() || titulo,
                checklist: ($("mFalhaCheck").value || "").trim() || titulo,
                origem: "manual",
                convertida: { flash: false, card: false, alerta: false }
              });
              salvarRedacaoAtual(true).catch(() => {});
              renderizarFalhasB3();
              showToast({ type: "ok", kicker: "FLUXO B", title: "Falha registrada. Converta com 1 clique!" });
            }
          }
        ]
      });
      const sel = $("mFalhaPreset");
      if (sel) sel.addEventListener("change", () => {
        const p = REDACAO_FALHA_PRESETS[Number(sel.value)];
        if (!p) return;
        $("mFalhaCrit").value = p.criterio;
        $("mFalhaTitulo").value = p.titulo;
        $("mFalhaDesc").value = p.descricao;
        $("mFalhaCheck").value = p.checklist;
      });
    }

    async function converterFalhaFluxoB(falhaId, modo) {
      if (!redAtual) return;
      const f = (redAtual.falhas || []).find(x => x.id === falhaId);
      if (!f) return;
      if (!f.convertida) f.convertida = { flash: false, card: false, alerta: false };
      const preset = REDACAO_FALHA_PRESETS.find(p => normTxt(p.titulo) === normTxt(f.titulo));
      const frente = preset ? preset.frente : `[${labelCriterio(f.criterio)}] Como corrigir: ${f.titulo}?`;
      const verso = preset ? preset.verso : `${f.checklist || f.descricao}`;
      const hoje = estado.diaAtual || dataLocalStr();
      const feitos = [];

      if ((modo === "flash" || modo === "todos") && !f.convertida.flash) {
        const fc = {
          id: uid("fc-red"),
          materia: "Redação & Discursivas",
          topico: labelCriterio(f.criterio),
          origem: "redacao",
          redacaoId: redAtual.id,
          criterio: f.criterio,
          frente, verso,
          reps: 0, interval: 0, ease: 2.5, dueDate: Date.now()
        };
        try { await dbPut("flashcards", fc); } catch (_) {}
        flashcardsCache.push(fc);
        recomputarIndiceTopicosFlash();
        prepararFilaFlashcards(false);
        atualizarPillsFlashcards();
        f.convertida.flash = true;
        feitos.push("Flashcard SM-2");
      }

      if ((modo === "card" || modo === "todos") && !f.convertida.card) {
        const rec = {
          id: uid("rec-red"),
          tipo: "redacao",
          origem: "redacao",
          subtipo: f.criterio === "estrutura" ? "esqueleto" : "regra",
          redacaoId: redAtual.id,
          temaId: redAtual.temaId,
          criterio: f.criterio,
          materia: "Redação & Discursivas",
          topico: labelCriterio(f.criterio),
          frente, verso,
          streakDias: 0, ultimoAcertoDia: null, estabilizado: false,
          estagio: 1, dueDia: hoje, errosTotal: 1, acertosTotal: 0,
          regra3Linhas: [f.titulo, f.descricao, f.checklist || "Aplicar na próxima redação."],
          atualizadoEm: Date.now()
        };
        try { await dbPut("recuperacao", rec); } catch (_) {}
        recuperacaoCache.push(rec);
        f.convertida.card = true;
        feitos.push("Card no Sprint");
      }

      if ((modo === "alerta" || modo === "todos") && !f.convertida.alerta) {
        const dup = alertasRedacaoCache.find(a => a.ativo && a.criterio === f.criterio && normTxt(a.titulo) === normTxt(f.titulo));
        if (dup) {
          dup.ocorrencias = (dup.ocorrencias || 1) + 1;
          dup.atualizadoEm = Date.now();
          try { await dbPut("alertas_redacao", dup); } catch (_) {}
        } else {
          const al = {
            id: uid("alr"),
            criterio: f.criterio,
            titulo: f.titulo,
            descricao: f.descricao,
            checklist: f.checklist || f.descricao,
            ocorrencias: 1,
            ativo: true,
            origemRedacaoId: redAtual.id,
            criadoEm: Date.now(),
            atualizadoEm: Date.now()
          };
          try { await dbPut("alertas_redacao", al); } catch (_) {}
          alertasRedacaoCache.unshift(al);
        }
        renderizarAlertasStudio();
        f.convertida.alerta = true;
        feitos.push("Alerta Pré-Escrita");
      }

      if (feitos.length) {
        await salvarRedacaoAtual(true);
        renderizarFalhasB3();
        atualizarBadgesV43();
        showToast({ type: "ok", kicker: "FLUXO B CONVERTIDO", title: `Criado: ${feitos.join(" + ")}`, desc: "Já integrado aos próximos Sprints e alertas pré-escrita!" });
      }
    }

    function abrirModalNovoAlerta() {
      showModal({
        title: "Novo Alerta — Atenção Antes de Escrever",
        bodyHtml: `
          <div style="display:flex; flex-direction:column; gap:10px;">
            <div><label style="font-size:0.76rem; color:var(--text-muted); display:block; margin-bottom:4px;">Critério</label>
              <select class="qgk-field" id="mAlCrit">${REDACAO_CRITERIOS.map(c => `<option value="${c.id}">${esc(c.nome)}</option>`).join("")}</select></div>
            <div><label style="font-size:0.76rem; color:var(--text-muted); display:block; margin-bottom:4px;">Título do alerta</label>
              <input type="text" class="qgk-field" id="mAlTitulo" placeholder="Ex.: Conferir crase antes de palavras femininas"></div>
            <div><label style="font-size:0.76rem; color:var(--text-muted); display:block; margin-bottom:4px;">Checklist de ação</label>
              <input type="text" class="qgk-field" id="mAlCheck" placeholder="Ex.: Trocar por masculina equivalente para testar 'ao'"></div>
          </div>
        `,
        buttons: [
          { label: "Cancelar", cls: "btn-ghost" },
          {
            label: "Criar Alerta", cls: "btn-gold",
            onClick: () => {
              const titulo = ($("mAlTitulo").value || "").trim();
              if (!titulo) {
                showToast({ type: "warn", kicker: "ALERTA", title: "Informe o título do alerta." });
                return false;
              }
              const al = {
                id: uid("alr"),
                criterio: $("mAlCrit").value,
                titulo,
                descricao: ($("mAlCheck").value || "").trim() || titulo,
                checklist: ($("mAlCheck").value || "").trim() || titulo,
                ocorrencias: 1, ativo: true, criadoEm: Date.now(), atualizadoEm: Date.now()
              };
              alertasRedacaoCache.unshift(al);
              dbPut("alertas_redacao", al).catch(() => {});
              atualizarBadgesV43();
              renderizarRedacaoHub();
              showToast({ type: "ok", kicker: "ALERTA CRIADO", title: "Exibido em Missão Diária e no Estúdio." });
            }
          }
        ]
      });
    }

    /* -------------------------------------------------------------------------
       18.4 EVENTOS v4.3.0 (VINCULADOS NA FASE 1, ANTES DE QUALQUER AWAIT)
       ------------------------------------------------------------------------- */
    function bindEventosV43() {
      if (v43EventosVinculados) return;
      v43EventosVinculados = true;

      // Missão Diária
      $("btnMissaoAvancarDia")?.addEventListener("click", () => { avancarDiaTeste(); renderizarMissaoDia(); });
      $("btnMissaoIniciarSprint")?.addEventListener("click", () => { irPara("sprint"); renderizarSprintA1(); });
      $("btnMissaoAbrirEstudio")?.addEventListener("click", () => abrirEstudioTema(obterTemaRecomendado().id, null));
      $("btnMissaoMicroTreino")?.addEventListener("click", () => abrirEstudioTema(obterTemaRecomendado().id, "intro"));
      $("btnMissaoHubRedacao")?.addEventListener("click", () => { redAtual = null; pararTimerRedacao(); setRedView("hub"); irPara("redacao"); renderizarRedacaoHub(); });

      // Sprint
      $("sprintSizeSeg")?.addEventListener("click", (e) => {
        const b = e.target.closest("[data-sprint-size]");
        if (!b) return;
        sprintConfig.tamanho = Number(b.dataset.sprintSize) || 12;
        renderizarSprintA1();
      });
      $("chkSprintAntecipar")?.addEventListener("change", (e) => { sprintConfig.antecipar = !!e.target.checked; renderizarSprintA1(); });
      $("chkSprintIncluirEstab")?.addEventListener("change", (e) => { sprintConfig.incluirEstab = !!e.target.checked; renderizarSprintA1(); });
      $("btnAtualizarFilaSprint")?.addEventListener("click", renderizarSprintA1);
      $("btnIniciarSprintAgora")?.addEventListener("click", iniciarSprint);
      $("btnEncerrarSprint")?.addEventListener("click", async () => {
        const ok = await showConfirm({
          title: "Encerrar Sprint em andamento?",
          message: "Os itens já respondidos foram salvos no IndexedDB, mas o bônus de conclusão (+50 XP) só é liberado ao terminar o Sprint.",
          confirmLabel: "Encerrar", danger: false
        });
        if (!ok) return;
        if (sprintTimerInt) { clearInterval(sprintTimerInt); sprintTimerInt = null; }
        sprintSession = null;
        setSprintView("A1");
        renderizarSprintA1();
      });
      $("sprintLowerTabSeg")?.addEventListener("click", (e) => {
        const b = e.target.closest("[data-sprint-ltab]");
        if (!b) return;
        sprintLowerTab = b.dataset.sprintLtab;
        $("sprintLowerTabSeg").querySelectorAll(".seg-btn").forEach(x => x.classList.toggle("active", x === b));
        $("sprintRecList").style.display = sprintLowerTab === "fila" ? "flex" : "none";
        $("sprintRecFilterWrap").style.display = sprintLowerTab === "fila" ? "flex" : "none";
        $("sprintHistList").style.display = sprintLowerTab === "hist" ? "flex" : "none";
      });
      $("sprintRecFilterWrap")?.addEventListener("click", (e) => {
        const b = e.target.closest("[data-rec-filter]");
        if (!b) return;
        sprintRecFilter = b.dataset.recFilter;
        $("sprintRecFilterWrap").querySelectorAll(".sim-cat-pill").forEach(x => x.classList.toggle("active", x === b));
        renderizarFilaRecuperacao();
      });

      // Redação Hub
      $("btnRedNovoMicro")?.addEventListener("click", () => abrirEstudioTema(obterTemaRecomendado().id, "intro"));
      $("btnRedAddAlerta")?.addEventListener("click", abrirModalNovoAlerta);
      $("chkRedMostrarSuperados")?.addEventListener("change", renderizarRedacaoHub);
      $("filtroRedTipo")?.addEventListener("change", renderizarRedacaoHub);
      $("filtroRedEixo")?.addEventListener("change", renderizarRedacaoHub);
      $("filtroRedBusca")?.addEventListener("input", renderizarRedacaoHub);
      $("redHistFilterWrap")?.addEventListener("click", (e) => {
        const b = e.target.closest("[data-red-hfilter]");
        if (!b) return;
        redHistFilter = b.dataset.redHfilter;
        $("redHistFilterWrap").querySelectorAll(".sim-cat-pill").forEach(x => x.classList.toggle("active", x === b));
        renderizarRedacaoHub();
      });

      // Redação Studio
      $("btnRedVoltarHub")?.addEventListener("click", async () => {
        if (redAtual) await salvarRedacaoAtual(true);
        pararTimerRedacao();
        redAtual = null;
        setRedView("hub");
        renderizarRedacaoHub();
      });
      $("redTimerPreset")?.addEventListener("change", (e) => {
        pararTimerRedacao();
        redTimerTotal = Number(e.target.value) || 3600;
        redTimerSec = redTimerTotal;
        atualizarTimerRedacaoUI();
      });
      $("btnRedTimerToggle")?.addEventListener("click", () => {
        if (redTimerRunning) {
          pararTimerRedacao();
        } else {
          if (redTimerSec <= 0) redTimerSec = redTimerTotal;
          redTimerRunning = true;
          $("btnRedTimerToggle").textContent = "Pausar";
          $("btnRedTimerToggle").className = "btn btn-xs btn-gold";
          atualizarTimerRedacaoUI();
          redTimerInt = setInterval(() => {
            redTimerSec = Math.max(0, redTimerSec - 1);
            if (redAtual) redAtual.tempoSeg = (redAtual.tempoSeg || 0) + 1;
            atualizarTimerRedacaoUI();
            if (redTimerSec === 0) {
              pararTimerRedacao();
              tocarSomBreve();
              showToast({ type: "warn", kicker: "CRONÔMETRO", title: "Tempo esgotado!", desc: "Finalize sua revisão e avalie o texto no bloco B3.", duration: 6000 });
            }
          }, 1000);
        }
      });
      $("btnRedTimerReset")?.addEventListener("click", () => {
        pararTimerRedacao();
        redTimerSec = redTimerTotal;
        atualizarTimerRedacaoUI();
      });
      $("redSupportSeg")?.addEventListener("click", (e) => {
        const b = e.target.closest("[data-rsup]");
        if (!b) return;
        const k = b.dataset.rsup;
        $("redSupportSeg").querySelectorAll(".seg-btn").forEach(x => x.classList.toggle("active", x === b));
        $("redSupProposta").classList.toggle("active", k === "proposta");
        $("redSupEsqueleto").classList.toggle("active", k === "esqueleto");
        $("redSupRepertorios").classList.toggle("active", k === "repertorios");
      });
      $("redEditor")?.addEventListener("input", () => { atualizarMetricasEditor(); agendarAutosaveRedacao(); });
      $("redEditor")?.addEventListener("scroll", () => { $("redGutter").scrollTop = $("redEditor").scrollTop; });
      $("redInputTituloTexto")?.addEventListener("input", agendarAutosaveRedacao);
      $("btnRedSalvar")?.addEventListener("click", () => salvarRedacaoAtual(false));
      $("btnRedCarregarExemplo")?.addEventListener("click", async () => {
        if (!redTemaAtual || !redAtual) return;
        const atual = ($("redEditor").value || "").trim();
        if (atual.length > 40) {
          const ok = await showConfirm({
            title: "Substituir texto pelo exemplo?",
            message: "O conteúdo atual do editor será substituído pelo texto-modelo deste tema para estudo/teste.",
            confirmLabel: "Carregar Exemplo", danger: false
          });
          if (!ok) return;
        }
        $("redEditor").value = redTemaAtual.exemploTexto || "";
        atualizarMetricasEditor();
        await salvarRedacaoAtual(true);
        showToast({ type: "info", kicker: "MODELO CARREGADO", title: "Texto-exemplo inserido na folha." });
      });
      $("btnRedImprimir")?.addEventListener("click", imprimirFolhaRedacao);
      $("btnRedExportarTxt")?.addEventListener("click", () => {
        if (!redAtual) return;
        const conteudo = `${redAtual.temaTitulo}\n${redAtual.titulo ? "Título: " + redAtual.titulo + "\n" : ""}Data: ${formatarDataBr(estado.diaAtual)}\n${"=".repeat(60)}\n\n${$("redEditor").value || ""}\n`;
        baixarArquivo(`redacao-${redAtual.temaId}-${dataLocalStr()}.txt`, conteudo, "text/plain;charset=utf-8");
      });
      $("btnRedIrAvaliacao")?.addEventListener("click", async () => {
        if (!redAtual) return;
        pararTimerRedacao();
        if (redAtual.status === "rascunho") redAtual.status = "finalizada";
        await salvarRedacaoAtual(true);
        $("redEvalPanel")?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      $("btnRedAnalisarCharlie")?.addEventListener("click", analisarRedacaoCharlie);
      $("btnRedChatCharlie")?.addEventListener("click", () => {
        const d = $("charlieDrawer");
        if (d) d.classList.add("open");
        enviarMensagemCharlie("avaliar minha redação atual");
      });
      $("btnRedAplicarSugerida")?.addEventListener("click", () => {
        if (!redUltimaAnalise || !redAtual) return;
        redAtual.notas = { ...redUltimaAnalise.sugeridas };
        renderizarRubricaB3();
        showToast({ type: "info", kicker: "RUBRICA", title: "Notas de referência aplicadas. Ajuste livremente e salve." });
      });
      $("btnRedSalvarAvaliacao")?.addEventListener("click", salvarAvaliacaoRedacao);
      $("btnRedAddFalha")?.addEventListener("click", abrirModalAdicionarFalha);

      // Delegação global para listas dinâmicas v4.3.0
      document.addEventListener("click", async (e) => {
        const wT = e.target.closest("[data-write-tema]");
        if (wT) { abrirEstudioTema(wT.dataset.writeTema, null); return; }
        const sM = e.target.closest("[data-start-micro]");
        if (sM) { abrirEstudioTema(sM.dataset.microTema, sM.dataset.startMicro); return; }
        const oR = e.target.closest("[data-open-red]");
        if (oR) { abrirEstudioRegistro(oR.dataset.openRed, false); return; }
        const eR = e.target.closest("[data-eval-red]");
        if (eR) { abrirEstudioRegistro(eR.dataset.evalRed, true); return; }
        const dR = e.target.closest("[data-del-red]");
        if (dR) {
          const ok = await showConfirm({ title: "Excluir texto?", message: "Este rascunho/redação será removido permanentemente do IndexedDB.", confirmLabel: "Excluir", danger: true });
          if (!ok) return;
          try { await dbDelete("redacoes", dR.dataset.delRed); } catch (_) {}
          redacoesCache = redacoesCache.filter(x => x.id !== dR.dataset.delRed);
          renderizarRedacaoHub();
          atualizarBadgesV43();
          return;
        }
        const tA = e.target.closest("[data-toggle-alerta]");
        if (tA) {
          const al = alertasRedacaoCache.find(x => x.id === tA.dataset.toggleAlerta);
          if (!al) return;
          al.ativo = !al.ativo;
          al.atualizadoEm = Date.now();
          try { await dbPut("alertas_redacao", al); } catch (_) {}
          atualizarBadgesV43();
          renderizarRedacaoHub();
          return;
        }
        const dA = e.target.closest("[data-del-alerta]");
        if (dA) {
          try { await dbDelete("alertas_redacao", dA.dataset.delAlerta); } catch (_) {}
          alertasRedacaoCache = alertasRedacaoCache.filter(x => x.id !== dA.dataset.delAlerta);
          atualizarBadgesV43();
          renderizarRedacaoHub();
          return;
        }
        const dRec = e.target.closest("[data-del-rec]");
        if (dRec) {
          try { await dbDelete("recuperacao", dRec.dataset.delRec); } catch (_) {}
          recuperacaoCache = recuperacaoCache.filter(x => x.id !== dRec.dataset.delRec);
          atualizarBadgesV43();
          renderizarSprintA1();
          return;
        }
        const dF = e.target.closest("[data-del-falha]");
        if (dF && redAtual) {
          redAtual.falhas = (redAtual.falhas || []).filter(x => x.id !== dF.dataset.delFalha);
          await salvarRedacaoAtual(true);
          renderizarFalhasB3();
          return;
        }
        const cF = e.target.closest("[data-conv-falha]");
        if (cF) {
          converterFalhaFluxoB(cF.dataset.convFalha, cF.dataset.convMode);
          return;
        }
      });
    }

    /* =========================================================================
       QGK TÁTICO v4.5.0 // APOSTILAS ESQUEMATIZADAS (FILTRO, TOC, BUSCA, ATALHOS)
       ========================================================================= */
    let apExamFiltro = "ALL";
    let apCurrentKey = "";

    const AP_GRUPOS = [
      { badge: "AMBOS", label: "Núcleo Comum — PM-SP & GCM Campinas" },
      { badge: "PMSP", label: "PM-SP Soldado — Edital DP-4/321/26" },
      { badge: "GCM", label: "GCM Campinas — Edital nº 02/2026" }
    ];

    function normApTexto(str) {
      return String(str || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    }

    function apCorrespondeFiltro(item, filtro) {
      if (!item) return false;
      if (filtro === "ALL") return true;
      if (filtro === "AMBOS") return item.badge === "AMBOS";
      if (filtro === "PMSP") return item.badge === "PMSP" || item.badge === "AMBOS";
      if (filtro === "GCM") return item.badge === "GCM" || item.badge === "AMBOS";
      return true;
    }

    function atualizarSelectApostilasPorFiltro(preservarAtual = true) {
      const sel = $("selectApostila");
      if (!sel) return;
      const atual = preservarAtual ? (sel.value || apCurrentKey) : "";
      const keys = Object.keys(APOSTILAS);
      const visiveis = [];
      const frag = document.createDocumentFragment();

      AP_GRUPOS.forEach(grp => {
        const gKeys = keys.filter(k => APOSTILAS[k].badge === grp.badge && apCorrespondeFiltro(APOSTILAS[k], apExamFiltro));
        if (!gKeys.length) return;
        const og = document.createElement("optgroup");
        og.label = `${grp.label} (${gKeys.length})`;
        gKeys.forEach(k => {
          const it = APOSTILAS[k];
          const opt = document.createElement("option");
          opt.value = k;
          const prefix = it.badge === "AMBOS" ? "★ " : "";
          opt.textContent = prefix + it.titulo;
          og.appendChild(opt);
          visiveis.push(k);
        });
        frag.appendChild(og);
      });

      sel.innerHTML = "";
      sel.appendChild(frag);
      if (atual && visiveis.includes(atual)) {
        sel.value = atual;
      } else if (visiveis.length) {
        sel.value = visiveis[0];
      }

      document.querySelectorAll("#apExamFilterBar .ap-pill").forEach(btn => {
        const f = btn.dataset.apFilter;
        btn.classList.toggle("active", f === apExamFiltro);
        const cnt = keys.filter(k => apCorrespondeFiltro(APOSTILAS[k], f)).length;
        const base = btn.dataset.apLabel || f;
        btn.textContent = `${base} (${cnt})`;
      });
    }

    function estruturarSecoesApostila(box) {
      const nodes = Array.from(box.childNodes);
      const frag = document.createDocumentFragment();
      let secDiv = null;
      let secIdx = 0;
      const tocItems = [];

      nodes.forEach(node => {
        if (node.nodeType === 1 && node.tagName === "H4") {
          const id = `ap-sec-${secIdx}`;
          node.id = id;
          secDiv = document.createElement("div");
          secDiv.className = "ap-sec";
          secDiv.dataset.secIdx = String(secIdx);
          secDiv.appendChild(node);
          frag.appendChild(secDiv);
          tocItems.push({ id, idx: secIdx, label: (node.textContent || "").trim() });
          secIdx++;
        } else if (secDiv) {
          secDiv.appendChild(node);
        } else {
          if (node.nodeType === 1) node.classList.add("ap-intro-node");
          frag.appendChild(node);
        }
      });

      box.innerHTML = "";
      box.appendChild(frag);
      return tocItems;
    }

    function limparDestaquesApostila(box) {
      box.querySelectorAll("mark.ap-mark").forEach(mk => {
        mk.replaceWith(document.createTextNode(mk.textContent || ""));
      });
      box.normalize();
      const empty = box.querySelector(".ap-empty-search");
      if (empty) empty.remove();
    }

    function destacarTermoNoElemento(root, rawTerm) {
      const term = normApTexto(rawTerm);
      if (!term) return 0;
      let hits = 0;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
      const textNodes = [];
      let n;
      while ((n = walker.nextNode())) {
        if (!n.nodeValue || !n.nodeValue.trim()) continue;
        const pTag = n.parentNode && n.parentNode.nodeName;
        if (pTag === "SCRIPT" || pTag === "STYLE" || pTag === "MARK") continue;
        textNodes.push(n);
      }
      textNodes.forEach(tn => {
        const orig = tn.nodeValue;
        const norm = normApTexto(orig);
        if (!norm.includes(term)) return;
        // Build index map from normalized index to original index
        const mapIdx = [];
        for (let i = 0; i < orig.length; i++) {
          const piece = orig[i].toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
          for (let j = 0; j < piece.length; j++) mapIdx.push(i);
        }
        if (mapIdx.length !== norm.length) return;
        const frag = document.createDocumentFragment();
        let cursor = 0;
        let pos = norm.indexOf(term, 0);
        while (pos !== -1) {
          const start = mapIdx[pos];
          const end = mapIdx[pos + term.length - 1] + 1;
          if (start > cursor) frag.appendChild(document.createTextNode(orig.slice(cursor, start)));
          const mk = document.createElement("mark");
          mk.className = "ap-mark";
          mk.textContent = orig.slice(start, end);
          frag.appendChild(mk);
          hits++;
          cursor = end;
          pos = norm.indexOf(term, pos + term.length);
        }
        if (cursor < orig.length) frag.appendChild(document.createTextNode(orig.slice(cursor)));
        tn.parentNode.replaceChild(frag, tn);
      });
      return hits;
    }

    function aplicarBuscaNaApostila() {
      const box = $("apostilaBox");
      const inp = $("apBuscaInput");
      const status = $("apBuscaStatus");
      const btnClr = $("btnApBuscaLimpar");
      if (!box || !inp) return;

      limparDestaquesApostila(box);
      const qRaw = (inp.value || "").trim();
      const q = normApTexto(qRaw);
      if (btnClr) btnClr.style.display = qRaw ? "inline-flex" : "none";

      const secs = Array.from(box.querySelectorAll(":scope > .ap-sec"));
      const tocLinks = Array.from(document.querySelectorAll("#apTocList .ap-toc-link"));

      if (!q) {
        secs.forEach(s => { s.style.display = ""; });
        tocLinks.forEach(l => l.classList.remove("is-dim"));
        if (status) status.textContent = "";
        return;
      }

      let vis = 0;
      secs.forEach(s => {
        const match = normApTexto(s.textContent).includes(q);
        s.style.display = match ? "" : "none";
        const idx = s.dataset.secIdx;
        const lk = document.querySelector(`#apTocList .ap-toc-link[data-sec-idx="${idx}"]`);
        if (lk) lk.classList.toggle("is-dim", !match);
        if (match) {
          vis++;
          destacarTermoNoElemento(s, qRaw);
        }
      });

      box.querySelectorAll(":scope > .ap-intro-node").forEach(el => {
        if (normApTexto(el.textContent).includes(q)) destacarTermoNoElemento(el, qRaw);
      });

      if (status) status.textContent = `${vis}/${secs.length} seções`;
      if (vis === 0 && secs.length > 0) {
        const div = document.createElement("div");
        div.className = "ap-empty-search";
        div.textContent = `Nenhum trecho encontrado para "${qRaw}" nesta apostila.`;
        box.appendChild(div);
      }
    }

    function renderizarApostilaV45() {
      const sel = $("selectApostila");
      if (!sel) return;
      if (!sel.options.length) atualizarSelectApostilasPorFiltro(false);
      const key = sel.value;
      const item = APOSTILAS[key];
      if (!item) return;
      apCurrentKey = key;

      $("printApostilaTitle").textContent = item.titulo;
      const box = $("apostilaBox");
      box.innerHTML = item.html;

      const palavras = (box.textContent || "").trim().split(/\s+/).filter(Boolean).length;
      const minLeitura = Math.max(1, Math.round(palavras / 190));

      const meta = $("apMetaStrip");
      if (meta) {
        const badgeLabel = item.badge === "AMBOS" ? "PM-SP & GCM CAMPINAS" : (item.badge === "PMSP" ? "PM-SP SOLDADO" : "GCM CAMPINAS");
        const badgeCls = item.badge === "AMBOS" ? "ap-badge-ambos" : (item.badge === "PMSP" ? "ap-badge-pmsp" : "ap-badge-gcm");
        meta.innerHTML = `
          <div class="ap-meta-badges">
            <span class="ap-badge ${badgeCls}">${esc(badgeLabel)}</span>
            <span class="ap-meta-chip">${esc(item.peso || "")}</span>
            <span class="ap-meta-chip">~${minLeitura} min · ${palavras.toLocaleString("pt-BR")} palavras</span>
          </div>
          <h3 class="ap-meta-title">${esc(item.titulo)}</h3>
          <div class="ap-meta-ref">${esc(item.editalRef || "")}</div>
        `;
      }

      const tocItems = estruturarSecoesApostila(box);
      const tocWrap = $("apToc");
      const tocSum = $("apTocSummary");
      const tocList = $("apTocList");
      if (tocWrap && tocList) {
        if (tocItems.length >= 2) {
          tocWrap.style.display = "";
          if (tocSum) tocSum.textContent = `Sumário Rápido · ${tocItems.length} tópicos`;
          tocList.innerHTML = tocItems.map(t =>
            `<button type="button" class="ap-toc-link" data-target="${esc(t.id)}" data-sec-idx="${t.idx}">${esc(t.label)}</button>`
          ).join("");
        } else {
          tocWrap.style.display = "none";
          tocList.innerHTML = "";
        }
      }

      const inp = $("apBuscaInput");
      if (inp && inp.value) {
        aplicarBuscaNaApostila();
      } else {
        if ($("apBuscaStatus")) $("apBuscaStatus").textContent = "";
        if ($("btnApBuscaLimpar")) $("btnApBuscaLimpar").style.display = "none";
      }
    }

    function inicializarControlesApostilasV45() {
      atualizarSelectApostilasPorFiltro(false);

      const bar = $("apExamFilterBar");
      if (bar) {
        bar.addEventListener("click", (e) => {
          const btn = e.target.closest(".ap-pill");
          if (!btn || !btn.dataset.apFilter) return;
          apExamFiltro = btn.dataset.apFilter;
          const prev = apCurrentKey;
          atualizarSelectApostilasPorFiltro(true);
          const next = $("selectApostila") ? $("selectApostila").value : "";
          if (next !== prev) {
            if ($("apBuscaInput")) $("apBuscaInput").value = "";
            renderizarApostilaV45();
          }
        });
      }

      const tocList = $("apTocList");
      if (tocList) {
        tocList.addEventListener("click", (e) => {
          const btn = e.target.closest(".ap-toc-link");
          if (!btn || !btn.dataset.target) return;
          const target = $(btn.dataset.target);
          if (target) {
            const sec = target.closest(".ap-sec");
            if (sec && sec.style.display === "none") {
              if ($("apBuscaInput")) $("apBuscaInput").value = "";
              aplicarBuscaNaApostila();
            }
            target.scrollIntoView({ behavior: "smooth", block: "start" });
          }
        });
      }

      const inp = $("apBuscaInput");
      if (inp) inp.addEventListener("input", aplicarBuscaNaApostila);

      const btnClr = $("btnApBuscaLimpar");
      if (btnClr) {
        btnClr.addEventListener("click", () => {
          if ($("apBuscaInput")) {
            $("apBuscaInput").value = "";
            $("apBuscaInput").focus();
          }
          aplicarBuscaNaApostila();
        });
      }

      const btnQ = $("btnApIrQuestoes");
      if (btnQ) {
        btnQ.addEventListener("click", () => {
          const item = APOSTILAS[apCurrentKey || ($("selectApostila") && $("selectApostila").value)];
          if (!item) return;
          if (typeof abrirQuestoesPorTopico === "function") {
            abrirQuestoesPorTopico(item.materia || "", "");
          }
        });
      }

      const btnF = $("btnApIrFlashcards");
      if (btnF) {
        btnF.addEventListener("click", () => {
          const item = APOSTILAS[apCurrentKey || ($("selectApostila") && $("selectApostila").value)];
          if (!item) return;
          if (typeof abrirFlashcardsPorTopico === "function") {
            abrirFlashcardsPorTopico(item.materia || "", "");
          }
        });
      }
    }

    function montarPayloadBackup() {
      // Exporta apenas deltas de status das questões seed + questões custom/importadas (arquivo compacto!)
      const questoesCompact = [];
      for (let i = 0; i < questoesCache.length; i++) {
        const q = questoesCache[i];
        if (seedIdSet.has(q.id)) {
          if (q.status && q.status !== "nao_resolvida") {
            questoesCompact.push({ id: q.id, _seedRef: true, status: q.status });
          }
        } else {
          const { _search, _isSeed, _tier, _comentada, ...clean } = q;
          questoesCompact.push(clean);
        }
      }
      return {
        versao: 3,
        plataforma: "QGK TÁTICO",
        exportadoEm: new Date().toISOString(),
        estado,
        questoes: questoesCompact,
        flashcards: flashcardsCache,
        videos: videosCache,
        anotacoes: Array.from(anotacoesMap.values()),
        recuperacao: typeof recuperacaoCache !== "undefined" ? recuperacaoCache : [],
        sprints: typeof sprintsCache !== "undefined" ? sprintsCache : [],
        redacoes: typeof redacoesCache !== "undefined" ? redacoesCache : [],
        alertas_redacao: typeof alertasRedacaoCache !== "undefined" ? alertasRedacaoCache : [],
        repertorios: typeof repertoriosCustomCache !== "undefined" ? repertoriosCustomCache : []
      };
    }

    /* =========================================================================
       v4.7.2 — FIREBASE FIRESTORE · LOGIN POPUP · BACKUPS GRANDES EM BLOCOS
       O progresso continua no IndexedDB; o Firestore guarda snapshots do usuário.
       Catálogos de questões grandes são separados e reutilizados por hash; o Gist
       existente não é apagado, lido nem alterado.
       ========================================================================= */
    const FIREBASE_SYNC_CFG_KEY = "qgk_tatico_firebase_sync_v1";
    const FIREBASE_SYNC_COLLECTION = "qgkSync";
    const FIREBASE_SYNC_DOCUMENT = "current";
    const FIREBASE_SDK_VERSION = "13.2.0";
    const FIREBASE_MAX_DOC_BYTES = 800000; // margem de segurança abaixo do limite de 1 MiB do Firestore
    const FIREBASE_CHUNK_RAW_BYTES = 450000; // Base64 resultante fica abaixo de ~600 KB por documento
    const FIREBASE_CHUNK_DATA_MAX_BYTES = 700000;
    const FIREBASE_MAX_CHUNKS = 500;
    const FIREBASE_CHUNK_FORMAT = "qgk-chunked-v1";

    let firebaseModulesPromise = null;
    let firebaseModules = null;
    let firebaseAppInstance = null;
    let firebaseAuthInstance = null;
    let firebaseDbInstance = null;
    let firebaseUser = null;
    let firebaseAuthUnsubscribe = null;
    let firebaseAuthInitialized = false;

    let gistSyncReady = false;
    let gistSyncApplying = false;
    let gistSyncInFlight = null;
    let gistSyncQueued = false;
    let gistDebounceTimer = null;
    let gistLastCheckMs = 0;
    let gistLastTimerMarkMs = 0;
    let gistUiState = "idle"; // idle | ok | busy | pending | offline | conflict | err
    let gistUiMsg = "";
    let gistSyncError = "";
    let gistPendingConflict = null; // { localPayload, remotePayload, remoteMeta, remoteExists }
    let gistEditMode = false;

    function detectarNomeAparelho() {
      try {
        const ua = navigator.userAgent || "";
        let os = "PC";
        if (/Android/i.test(ua)) os = "Android";
        else if (/iPhone|iPad|iPod/i.test(ua)) os = "iOS";
        else if (/Windows/i.test(ua)) os = "Windows";
        else if (/Macintosh|Mac OS/i.test(ua)) os = "Mac";
        else if (/Linux/i.test(ua)) os = "Linux";
        let br = "Navegador";
        if (/Edg\//i.test(ua)) br = "Edge";
        else if (/OPR\//i.test(ua)) br = "Opera";
        else if (/SamsungBrowser/i.test(ua)) br = "Samsung";
        else if (/Chrome\//i.test(ua)) br = "Chrome";
        else if (/Firefox\//i.test(ua)) br = "Firefox";
        else if (/Safari\//i.test(ua)) br = "Safari";
        return `${os} · ${br}`;
      } catch (_) { return "Meu Aparelho"; }
    }

    function lerCfgGist() {
      const def = {
        deviceName: detectarNomeAparelho(), auto: true, localDirty: false,
        localUpdatedAt: null, lastSyncedAt: null, lastSyncedId: null,
        lastSyncedDevice: "", lastSyncSeq: 0, lastSizeBytes: 0,
        remotePendingNotify: false
      };
      try {
        const raw = safeStorage.get(FIREBASE_SYNC_CFG_KEY);
        if (!raw) return def;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object") return def;
        return { ...def, ...parsed, deviceName: (parsed.deviceName || def.deviceName).slice(0, 40) };
      } catch (_) { return def; }
    }

    function salvarCfgGist(cfg) {
      try { safeStorage.set(FIREBASE_SYNC_CFG_KEY, JSON.stringify(cfg)); } catch (_) {}
    }

    function gerarSyncId() {
      try {
        if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
      } catch (_) {}
      return `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    }

    function formatarDataHoraBr(iso) {
      if (!iso) return "—";
      try {
        const d = new Date(iso);
        if (isNaN(d.getTime())) return "—";
        return d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
      } catch (_) { return String(iso).slice(0, 16).replace("T", " "); }
    }

    function formatarBytesCurto(n) {
      if (!n || n <= 0) return "—";
      if (n < 1024) return `${n} B`;
      if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
      return `${(n / 1048576).toFixed(2)} MB`;
    }

    function resumirPayloadSync(p) {
      if (!p || typeof p !== "object") return { xp: 0, qResp: 0, qCustom: 0, red: 0, spr: 0, fcRev: 0, seg: 0, sims: 0, notas: 0, score: 0 };
      if (p._syncSummary && typeof p._syncSummary === "object") {
        return { xp: 0, qResp: 0, qCustom: 0, red: 0, spr: 0, fcRev: 0, seg: 0, sims: 0, notas: 0, score: 0, ...p._syncSummary };
      }
      const xp = Number(p.estado && p.estado.xp) || 0;
      const seg = Number(p.estado && p.estado.segundosEstudo) || 0;
      const sims = (p.estado && p.estado.simuladosProgresso && typeof p.estado.simuladosProgresso === "object")
        ? Object.keys(p.estado.simuladosProgresso).length : 0;
      let qResp = 0, qCustom = 0;
      if (Array.isArray(p.questoes)) {
        for (let i = 0; i < p.questoes.length; i++) {
          const q = p.questoes[i];
          if (!q || !q.id) continue;
          if (q._seedRef) qResp++;
          else { qCustom++; if (q.status && q.status !== "nao_resolvida") qResp++; }
        }
      }
      const red = Array.isArray(p.redacoes) ? p.redacoes.length : 0;
      const spr = Array.isArray(p.sprints) ? p.sprints.length : 0;
      const notas = Array.isArray(p.anotacoes) ? p.anotacoes.length : 0;
      let fcRev = 0;
      if (Array.isArray(p.flashcards)) {
        for (let i = 0; i < p.flashcards.length; i++) {
          const f = p.flashcards[i];
          if (f && ((f.repeticoes || 0) > 0 || (f.reps || 0) > 0 || f.ultimaRevisao || f.ultimoEstudo)) fcRev++;
        }
      }
      const score = xp + seg + qResp * 10 + qCustom * 20 + red * 50 + spr * 20 + fcRev * 5 + sims * 30 + notas * 15;
      return { xp, qResp, qCustom, red, spr, fcRev, seg, sims, notas, score };
    }

    function usuarioEmSessaoAtiva() {
      const emSim = typeof simAtivo !== "undefined" && !!simAtivo;
      const emSpr = typeof sprintSession !== "undefined" && !!sprintSession;
      const emRed = typeof redAtual !== "undefined" && !!redAtual && activeTab === "redacao";
      return emSim || emSpr || emRed;
    }

    function setAlertaGist(tipo, msg) {
      const el = $("gistSyncAlert");
      if (!el) return;
      if (!msg) { el.className = "inline-alert"; el.textContent = ""; return; }
      el.className = `inline-alert show ${tipo}`;
      el.textContent = msg;
    }

    function payloadVazioFirebase() {
      return {
        versao: 3, plataforma: "QGK TÁTICO", estado: { xp: 0, segundosEstudo: 0, simuladosProgresso: {} },
        questoes: [], flashcards: [], videos: [], anotacoes: [], recuperacao: [], sprints: [],
        redacoes: [], alertas_redacao: [], repertorios: []
      };
    }

    function atualizarUISyncGist() {
      const cfg = lerCfgGist();
      const connected = Boolean(firebaseUser);
      const offline = navigator.onLine === false;
      let pillTxt = "FIREBASE";
      let badgeTxt = "ENTRAR COM GOOGLE";
      let pillCls = "pill pill-cloud";
      let badgeCls = "tag mono";

      if (connected) {
        if (gistSyncInFlight || gistUiState === "busy") {
          pillTxt = "SINCRONIZANDO...";
          badgeTxt = gistUiMsg || "SINCRONIZANDO...";
          pillCls += " sync-busy"; badgeCls += " tag-blue";
        } else if (offline || gistUiState === "offline") {
          pillTxt = cfg.localDirty ? "FIREBASE · FILA" : "FIREBASE OFF";
          badgeTxt = cfg.localDirty ? "OFFLINE · PENDENTE" : "OFFLINE";
          pillCls += " sync-warn"; badgeCls += " tag-gold";
        } else if (gistUiState === "err") {
          pillTxt = "ERRO NUVEM";
          badgeTxt = gistPendingConflict ? "CONFLITO · ERRO" : "ERRO FIREBASE";
          pillCls += " sync-err"; badgeCls += " tag-red";
        } else if (gistPendingConflict) {
          pillTxt = "CONFLITO"; badgeTxt = "CONFLITO · ESCOLHA";
          pillCls += " sync-err"; badgeCls += " tag-red";
        } else if (cfg.remotePendingNotify) {
          pillTxt = "NOVA VERSÃO"; badgeTxt = "ATUALIZAÇÃO NA NUVEM";
          pillCls += " sync-warn"; badgeCls += " tag-gold";
        } else if (cfg.localDirty) {
          pillTxt = "PENDENTE"; badgeTxt = "ALTERAÇÕES PENDENTES";
          pillCls += " sync-warn"; badgeCls += " tag-gold";
        } else if (cfg.lastSyncedAt) {
          pillTxt = "NUVEM OK"; badgeTxt = "SINCRONIZADO";
          pillCls += " sync-ok"; badgeCls += " tag-green";
        } else {
          pillTxt = "GOOGLE CONECTADO"; badgeTxt = "VERIFICANDO FIRESTORE";
          pillCls += " sync-busy"; badgeCls += " tag-blue";
        }
      } else if (gistUiState === "busy") {
        pillTxt = "CONECTANDO..."; badgeTxt = gistUiMsg || "CONECTANDO AO GOOGLE";
        pillCls += " sync-busy"; badgeCls += " tag-blue";
      } else if (gistUiState === "err") {
        pillTxt = "ERRO FIREBASE"; badgeTxt = "VERIFIQUE A CONFIGURAÇÃO";
        pillCls += " sync-err"; badgeCls += " tag-red";
      }

      const pill = $("cloudSyncPill");
      const pillSpan = $("cloudSyncText");
      if (pill) {
        pill.className = pillCls;
        pill.title = connected ? (gistUiMsg || "Sincronização pelo Firebase Firestore") : "Entre com a mesma conta Google nos seus aparelhos";
      }
      if (pillSpan) pillSpan.textContent = pillTxt;
      const badge = $("gistSyncBadge");
      if (badge) { badge.className = badgeCls; badge.textContent = badgeTxt; }

      const connBox = $("gistSyncConnected");
      const setupBox = $("gistSyncSetup");
      const cancelBtn = $("btnGistCancelEdit");
      if (connBox) connBox.hidden = !connected;
      if (setupBox) setupBox.hidden = connected && !gistEditMode;
      if (cancelBtn) cancelBtn.hidden = !gistEditMode;
      const connectBtn = $("btnGistConnect");
      if (connectBtn) connectBtn.textContent = connected ? "Salvar nome do aparelho" : "Entrar com Google & Sincronizar";

      const devInp = $("gistDeviceInput");
      if (devInp && !devInp.value && cfg.deviceName) devInp.value = cfg.deviceName;
      const auto1 = $("gistAutoToggle");
      const auto2 = $("gistAutoToggleConn");
      if (auto1) auto1.checked = cfg.auto !== false;
      if (auto2) auto2.checked = cfg.auto !== false;

      if (connected) {
        const lastEl = $("gistLastSyncTxt");
        if (lastEl) lastEl.textContent = cfg.lastSyncedAt
          ? `${formatarDataHoraBr(cfg.lastSyncedAt)}${cfg.lastSyncedDevice ? ` · ${cfg.lastSyncedDevice}` : ""}`
          : "Ainda não sincronizado";
        const devEl = $("gistDeviceLabel");
        if (devEl) devEl.textContent = cfg.deviceName || detectarNomeAparelho();
        const idEl = $("gistIdDisplay");
        if (idEl) idEl.textContent = (firebaseUser.email || firebaseUser.displayName || "Conta Google");
        const sizeEl = $("gistSizeTxt");
        if (sizeEl) sizeEl.textContent = formatarBytesCurto(cfg.lastSizeBytes);
      }

      const busy = Boolean(gistSyncInFlight) || gistUiState === "busy";
      ["btnGistSyncNow", "btnGistPushForce", "btnGistPullForce", "btnGistConnect", "btnGistResolveRemote", "btnGistResolveLocal"].forEach(id => {
        const b = $(id); if (b) b.disabled = busy;
      });

      const confBox = $("gistConflictBox");
      if (confBox) {
        if (gistPendingConflict) {
          confBox.hidden = false;
          const localPayload = gistPendingConflict.localPayload;
          const remotePayload = gistPendingConflict.remotePayload || payloadVazioFirebase();
          const remoteExists = gistPendingConflict.remoteExists !== false;
          const sl = resumirPayloadSync(localPayload);
          const sr = resumirPayloadSync(remotePayload);
          const rMeta = gistPendingConflict.remoteMeta || remotePayload._syncMeta || {};
          const lEl = $("gistConfLocal");
          const rEl = $("gistConfRemote");
          if (lEl) {
            lEl.innerHTML = `<strong>Este aparelho (${esc(cfg.deviceName)})</strong><br>` +
              `XP: <strong>${sl.xp.toLocaleString("pt-BR")}</strong> · Respondidas: <strong>${sl.qResp}</strong> · Importadas: <strong>${sl.qCustom}</strong><br>` +
              `Flashcards rev.: <strong>${sl.fcRev}</strong> · Redações: <strong>${sl.red}</strong> · Sprints: <strong>${sl.spr}</strong> · Tempo: <strong>${Math.floor(sl.seg / 60)} min</strong><br>` +
              `Alterado em: <span class="mono">${esc(formatarDataHoraBr(cfg.localUpdatedAt))}</span>`;
          }
          if (rEl) {
            rEl.innerHTML = `<strong>${remoteExists ? `Firebase (${esc(rMeta.deviceName || "Outro aparelho")})` : "Firebase (sem backup)"}</strong><br>` +
              `XP: <strong>${sr.xp.toLocaleString("pt-BR")}</strong> · Respondidas: <strong>${sr.qResp}</strong> · Importadas: <strong>${sr.qCustom}</strong><br>` +
              `Flashcards rev.: <strong>${sr.fcRev}</strong> · Redações: <strong>${sr.red}</strong> · Sprints: <strong>${sr.spr}</strong> · Tempo: <strong>${Math.floor(sr.seg / 60)} min</strong><br>` +
              `Salvo em: <span class="mono">${esc(formatarDataHoraBr(rMeta.updatedAt))}</span>`;
          }
          const remoteChoice = $("btnGistResolveRemote");
          if (remoteChoice) remoteChoice.disabled = busy || !remoteExists;
        } else {
          confBox.hidden = true;
        }
        const conflictStatus = $("gistConflictStatus");
        if (conflictStatus) {
          if (gistPendingConflict && (gistSyncInFlight || gistUiState === "err" || gistUiState === "offline")) {
            const isError = gistUiState === "err" || gistUiState === "offline";
            conflictStatus.hidden = false;
            conflictStatus.className = `inline-alert show ${isError ? (gistUiState === "offline" ? "warn" : "err") : "warn"}`;
            conflictStatus.textContent = gistSyncInFlight
              ? (gistUiMsg || "Sincronização em andamento. Aguarde…")
              : (gistSyncError || gistUiMsg || "Verifique a conexão antes de escolher uma versão.");
          } else {
            conflictStatus.hidden = true;
            conflictStatus.className = "inline-alert";
            conflictStatus.textContent = "";
          }
        }
      }
    }

async function montarPayloadBackupAsync() {
      // Aguarda a indexação do acervo seed para não classificar questões locais
      // antigas como conteúdo personalizado só porque o carregamento está em andamento.
      if (archiveLoading && archiveLoadPromise) {
        try { await archiveLoadPromise; } catch (_) {}
      }
      const payload = montarPayloadBackup();
      // Preserva deltas _seedRef de questões do acervo que ainda não tenham sido expandidas na memória
      if (!archiveLoaded) {
        try {
          const rows = await dbGetAll("questoes");
          const seen = new Set(payload.questoes.map(q => q.id));
          for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            if (r && r.id && r._seedRef && !seen.has(r.id)) {
              const st = r.status || r.ultimoStatus;
              if (st && st !== "nao_resolvida") {
                payload.questoes.push({ id: r.id, _seedRef: true, status: st });
                seen.add(r.id);
              }
            }
          }
        } catch (_) {}
      }
      return payload;
    }

    async function aplicarPayloadBackup(data) {
      gistSyncApplying = true;
      try {
        if (data.estado) {
          if (timerRodando) {
            clearInterval(timerInterval);
            timerRodando = false;
            const btn = $("btnToggleTimer");
            const grp = $("timerGroup");
            if (btn) { btn.textContent = "Iniciar"; btn.classList.remove("btn-gold"); btn.classList.add("btn-green"); }
            if (grp) grp.classList.remove("running");
          }
          estado = {
            ...criarEstadoPadrao(),
            ...data.estado,
            diario: { ...criarDiarioPadrao(), ...(data.estado.diario || {}) },
            simuladosProgresso: (data.estado.simuladosProgresso && typeof data.estado.simuladosProgresso === "object") ? data.estado.simuladosProgresso : {},
            cronogramaPerfil: (data.estado.cronogramaPerfil && typeof data.estado.cronogramaPerfil === "object" && !Array.isArray(data.estado.cronogramaPerfil)) ? data.estado.cronogramaPerfil : {},
            cronogramaPlanos: (data.estado.cronogramaPlanos && typeof data.estado.cronogramaPlanos === "object" && !Array.isArray(data.estado.cronogramaPlanos)) ? data.estado.cronogramaPlanos : {},
            cronogramaAvaliacao: (data.estado.cronogramaAvaliacao && typeof data.estado.cronogramaAvaliacao === "object" && !Array.isArray(data.estado.cronogramaAvaliacao)) ? data.estado.cronogramaAvaliacao : null
          };
          brevesNotificadosSessao.clear();
          estado.brevesDesbloqueados.forEach(id => brevesNotificadosSessao.add(id));
          salvarEstadoLocal();
          aplicarTema();
          atualizarBotaoSom();
        }
        if (Array.isArray(data.questoes)) {
          await dbClear("questoes");
          const toStore = [];
          for (const q of data.questoes) {
            if (!q || !q.id) continue;
            if (seedIdSet.has(q.id) || q._seedRef) {
              const st = q.status || q.ultimoStatus;
              if (st && st !== "nao_resolvida") toStore.push({ id: q.id, _seedRef: true, status: st });
            } else {
              toStore.push(q);
            }
          }
          if (toStore.length) await dbBulkPut("questoes", toStore);
        }
        if (Array.isArray(data.flashcards)) {
          const seedFMap = new Map(FLASHCARDS_INICIAIS.map(f => [f.id, f.topico || "Geral"]));
          const restored = data.flashcards.map(f => (f && !f.topico && seedFMap.has(f.id)) ? { ...f, topico: seedFMap.get(f.id) } : f);
          await dbClear("flashcards");
          await dbBulkPut("flashcards", restored);
        }
        if (Array.isArray(data.videos)) {
          const seedVMap = new Map(VIDEOS_INICIAIS.map(v => [v.id, v]));
          const restoredV = data.videos.map(v => {
            const s = v && seedVMap.get(v.id);
            if (!s) return v;
            return {
              ...v,
              topico: v.topico || s.topico || "",
              canal: v.canal || s.canal || "",
              duracao: v.duracao || s.duracao || ""
            };
          });
          await dbClear("videos");
          await dbBulkPut("videos", restoredV);
        }
        if (Array.isArray(data.anotacoes)) { await dbClear("anotacoes"); await dbBulkPut("anotacoes", data.anotacoes); }
        if (Array.isArray(data.recuperacao)) { await dbClear("recuperacao"); await dbBulkPut("recuperacao", data.recuperacao); }
        if (Array.isArray(data.sprints)) { await dbClear("sprints"); await dbBulkPut("sprints", data.sprints); }
        if (Array.isArray(data.redacoes)) { await dbClear("redacoes"); await dbBulkPut("redacoes", data.redacoes); }
        if (Array.isArray(data.alertas_redacao)) { await dbClear("alertas_redacao"); await dbBulkPut("alertas_redacao", data.alertas_redacao); }
        if (Array.isArray(data.repertorios)) { await dbClear("repertorios"); await dbBulkPut("repertorios", data.repertorios); }
        await recarregarCaches();
        if (activeTab === "missao-dia" && typeof renderizarMissaoDia === "function") renderizarMissaoDia();
        if (activeTab === "sprint" && typeof renderizarSprintA1 === "function" && (typeof sprintSession === "undefined" || !sprintSession)) renderizarSprintA1();
        if (activeTab === "redacao" && typeof renderizarRedacaoHub === "function" && (typeof redAtual === "undefined" || !redAtual)) renderizarRedacaoHub();
      } finally {
        gistSyncApplying = false;
      }
    }

async function carregarFirebaseSdk() {
      if (firebaseModules) return firebaseModules;
      if (firebaseModulesPromise) return firebaseModulesPromise;
      firebaseModulesPromise = (async () => {
        const cfg = window.QGK_FIREBASE_CONFIG;
        if (!cfg || !cfg.apiKey || !cfg.authDomain || !cfg.projectId || !cfg.appId) {
          throw new Error("A configuração Web do Firebase está incompleta. Verifique firebase-config.js.");
        }
        const base = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/`;
        const [appMod, authMod, firestoreMod] = await Promise.all([
          import(`${base}firebase-app.js`),
          import(`${base}firebase-auth.js`),
          import(`${base}firebase-firestore.js`)
        ]);
        firebaseAppInstance = appMod.getApps().find(a => a.name === "qgk-tatico") || appMod.initializeApp(cfg, "qgk-tatico");
        firebaseAuthInstance = authMod.getAuth(firebaseAppInstance);
        firebaseDbInstance = firestoreMod.getFirestore(firebaseAppInstance);
        try { await authMod.setPersistence(firebaseAuthInstance, authMod.browserLocalPersistence); } catch (_) {}
        try { firebaseAuthInstance.languageCode = navigator.language || "pt-BR"; } catch (_) {}
        firebaseModules = { app: appMod, auth: authMod, firestore: firestoreMod };
        return firebaseModules;
      })();
      try {
        return await firebaseModulesPromise;
      } catch (err) {
        firebaseModulesPromise = null;
        throw err;
      }
    }

    function firebaseDocRef(uid = firebaseUser && firebaseUser.uid) {
      if (!uid || !firebaseModules || !firebaseDbInstance) throw new Error("Entre com Google antes de acessar o Firestore.");
      return firebaseModules.firestore.doc(firebaseDbInstance, "users", uid, FIREBASE_SYNC_COLLECTION, FIREBASE_SYNC_DOCUMENT);
    }

    function aguardarFirebase(promise, etapa, timeoutMs = 12000) {
      let timer = null;
      const prazo = new Promise((_, reject) => {
        timer = setTimeout(() => {
          const segundos = Math.ceil(timeoutMs / 1000);
          const err = new Error(`O Firebase demorou mais de ${segundos} segundos para ${etapa}. A gravação pode ter sido concluída; consulte a nuvem novamente antes de escolher uma cópia.`);
          err.isTimeout = true;
          reject(err);
        }, timeoutMs);
      });
      return Promise.race([promise, prazo]).finally(() => { if (timer) clearTimeout(timer); });
    }

    function firebaseChunkDocRef(tipo, id, indice, uid = firebaseUser && firebaseUser.uid) {
      if (!uid || !firebaseModules || !firebaseDbInstance) throw new Error("Entre com Google antes de acessar os blocos do Firestore.");
      const prefixo = tipo === "catalogo" ? `cat_${id}` : `snap_${id}`;
      const docId = `${prefixo}_${String(indice).padStart(6, "0")}`;
      return firebaseModules.firestore.doc(firebaseDbInstance, "users", uid, FIREBASE_SYNC_COLLECTION, docId);
    }

    function bytesParaBase64(bytes) {
      let binario = "";
      const passo = 16384;
      for (let i = 0; i < bytes.length; i += passo) {
        binario += String.fromCharCode(...bytes.subarray(i, Math.min(i + passo, bytes.length)));
      }
      return btoa(binario);
    }

    function base64ParaBytes(texto) {
      const binario = atob(texto);
      const bytes = new Uint8Array(binario.length);
      for (let i = 0; i < binario.length; i++) bytes[i] = binario.charCodeAt(i);
      return bytes;
    }

    function concatenarBytes(partes) {
      const total = partes.reduce((n, p) => n + p.length, 0);
      const saida = new Uint8Array(total);
      let offset = 0;
      for (const p of partes) { saida.set(p, offset); offset += p.length; }
      return saida;
    }

    async function prepararChunksTexto(texto) {
      const encoder = new TextEncoder();
      const bruto = encoder.encode(texto);
      let armazenar = bruto;
      let encoding = "base64";
      if (typeof CompressionStream !== "undefined" && typeof Blob !== "undefined" && typeof Response !== "undefined") {
        try {
          const stream = new Blob([bruto]).stream().pipeThrough(new CompressionStream("gzip"));
          const zip = new Uint8Array(await new Response(stream).arrayBuffer());
          if (zip.length < bruto.length) { armazenar = zip; encoding = "gzip+base64"; }
        } catch (_) { /* fallback lossless para Base64 sem compressão */ }
      }
      const partes = [];
      for (let i = 0; i < armazenar.length; i += FIREBASE_CHUNK_RAW_BYTES) {
        partes.push(bytesParaBase64(armazenar.subarray(i, Math.min(i + FIREBASE_CHUNK_RAW_BYTES, armazenar.length))));
      }
      if (!partes.length) partes.push(bytesParaBase64(new Uint8Array(0)));
      if (partes.length > FIREBASE_MAX_CHUNKS || partes.some(p => p.length > FIREBASE_CHUNK_DATA_MAX_BYTES)) {
        const e = new Error(`O backup precisa de mais de ${FIREBASE_MAX_CHUNKS} blocos seguros do Firestore. Nenhuma cópia foi sobrescrita; baixe e guarde o backup JSON local.`);
        e.code = "qgk/payload-too-large";
        throw e;
      }
      return { partes, encoding, rawBytes: bruto.length, storedBytes: armazenar.length };
    }

    async function decodificarChunksTexto(partes, encoding) {
      const bytes = concatenarBytes(partes.map(base64ParaBytes));
      if (encoding === "gzip+base64") {
        if (typeof DecompressionStream === "undefined" || typeof Blob === "undefined" || typeof Response === "undefined") {
          throw new Error("Este navegador não consegue descompactar o backup em blocos. Atualize o Chrome antes de restaurar; nenhuma cópia local foi alterada.");
        }
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
        return await new Response(stream).text();
      }
      if (encoding !== "base64") throw new Error("Formato de blocos do backup desconhecido. Nenhuma cópia foi aplicada.");
      return new TextDecoder().decode(bytes);
    }

    async function executarComConcorrencia(lista, limite, func) {
      let proximo = 0;
      const trabalhadores = Array.from({ length: Math.min(limite, lista.length) }, async () => {
        while (proximo < lista.length) {
          const i = proximo++;
          await func(lista[i], i);
        }
      });
      await Promise.all(trabalhadores);
    }

    async function escreverChunksFirebase(tipo, id, preparado) {
      const uid = firebaseUser && firebaseUser.uid;
      if (!uid) throw new Error("A sessão Google terminou antes de enviar o backup.");
      const trabalhos = preparado.partes.map((chunkData, chunkIndex) => ({ chunkData, chunkIndex }));
      const writeAll = executarComConcorrencia(trabalhos, 8, async item => {
        const dado = {
          ownerUid: uid,
          chunkType: tipo,
          chunkIndex: item.chunkIndex,
          chunkCount: preparado.partes.length,
          encoding: preparado.encoding,
          chunkData: item.chunkData,
          rawBytes: preparado.rawBytes,
          storedBytes: preparado.storedBytes,
          appVersion: QGK_APP_VER
        };
        if (tipo === "catalogo") dado.catalogId = id;
        else dado.syncId = id;
        await firebaseModules.firestore.setDoc(firebaseChunkDocRef(tipo, id, item.chunkIndex, uid), dado);
      });
      await aguardarFirebase(writeAll, "enviar as partes do backup", 90000);
    }

    async function carregarChunksFirebase(tipo, id, quantidade, encoding, etapa) {
      const uid = firebaseUser && firebaseUser.uid;
      const count = Number(quantidade);
      if (!uid) throw new Error("A sessão Google terminou antes de ler o backup.");
      if (!Number.isInteger(count) || count < 1 || count > FIREBASE_MAX_CHUNKS) {
        throw new Error("O manifesto do backup em blocos é inválido. Nenhuma cópia local foi alterada.");
      }
      const refs = Array.from({ length: count }, (_, i) => firebaseChunkDocRef(tipo, id, i, uid));
      const snaps = new Array(count);
      const readAll = executarComConcorrencia(refs, 8, async (ref, i) => {
        snaps[i] = await firebaseModules.firestore.getDocFromServer(ref);
      });
      await aguardarFirebase(readAll, etapa || "ler as partes do backup", 90000);
      const partes = [];
      for (let i = 0; i < snaps.length; i++) {
        if (!snaps[i].exists()) throw new Error(`Falta o bloco ${i + 1} de ${count} do backup. Nenhuma cópia local foi alterada.`);
        const d = snaps[i].data() || {};
        const idValido = tipo === "catalogo" ? d.catalogId === id : d.syncId === id;
        if (d.ownerUid !== uid || d.chunkType !== tipo || !idValido || Number(d.chunkIndex) !== i || Number(d.chunkCount) !== count || d.encoding !== encoding || typeof d.chunkData !== "string" || d.chunkData.length > FIREBASE_CHUNK_DATA_MAX_BYTES) {
          throw new Error(`O bloco ${i + 1} de ${count} não corresponde ao manifesto do backup. Nenhuma cópia local foi alterada.`);
        }
        partes.push(d.chunkData);
      }
      return await decodificarChunksTexto(partes, encoding);
    }

    async function garantirCatalogoFirebase(catalogId, preparado) {
      const uid = firebaseUser && firebaseUser.uid;
      const refs = Array.from({ length: preparado.partes.length }, (_, i) => firebaseChunkDocRef("catalogo", catalogId, i, uid));
      const snaps = new Array(refs.length);
      const readAll = executarComConcorrencia(refs, 8, async (ref, i) => {
        snaps[i] = await firebaseModules.firestore.getDocFromServer(ref);
      });
      await aguardarFirebase(readAll, "verificar o catálogo de questões na nuvem", 90000);
      const completo = snaps.every((snap, i) => {
        if (!snap.exists()) return false;
        const d = snap.data() || {};
        return d.ownerUid === uid && d.chunkType === "catalogo" && d.catalogId === catalogId
          && Number(d.chunkIndex) === i && Number(d.chunkCount) === preparado.partes.length
          && d.encoding === preparado.encoding && typeof d.chunkData === "string"
          && d.chunkData.length <= FIREBASE_CHUNK_DATA_MAX_BYTES;
      });
      if (completo) return false;
      await escreverChunksFirebase("catalogo", catalogId, preparado);
      return true;
    }

    function traduzirErroFirebase(err) {
      if (!err) return "Falha desconhecida ao sincronizar com o Firebase.";
      const code = String(err.code || "");
      if (err.code === "qgk/payload-too-large") return err.message || "O backup ultrapassa o limite seguro de armazenamento. Nenhuma cópia foi sobrescrita; baixe o backup JSON local.";
      if (err.code === "qgk/remote-changed") return "A cópia do Firebase mudou durante a operação. Consulte novamente antes de escolher qual versão manter.";
      if (code.includes("unauthorized-domain")) return "Este domínio ainda não está autorizado no Firebase Authentication. Autorize o endereço exato do app em Authentication → Settings → Authorized domains.";
      if (code.includes("operation-not-allowed")) return "O login Google ainda não está habilitado em Firebase Authentication → Sign-in method.";
      if (code.includes("permission-denied") || code.includes("missing-or-insufficient-permissions")) return "O Firestore recusou o acesso. Publique as regras seguras de Firestore indicadas para o QGK e confirme que entrou com Google.";
      if (code.includes("popup-blocked")) return "O navegador bloqueou a janela de login. Abra o site no Chrome normal e toque novamente em Entrar com Google.";
      if (code.includes("popup-closed-by-user") || code.includes("cancelled-popup-request")) return "A janela de login foi fechada antes de concluir. Toque em Entrar com Google e conclua a seleção da conta.";
      if (code.includes("unauthenticated")) return "A sessão Google expirou. Entre novamente no Firebase.";
      if (code.includes("unavailable") || code.includes("network-request-failed")) return "Sem resposta do Firebase. Verifique a conexão; seus dados locais foram mantidos.";
      if (err.isTimeout) return err.message;
      if (err.isNetwork) return err.message;
      return err.message || "Falha ao comunicar com o Firebase.";
    }

    function canonicalizarJsonFirebase(valor) {
      if (Array.isArray(valor)) return valor.map(canonicalizarJsonFirebase);
      if (valor && typeof valor === "object") {
        const saida = {};
        Object.keys(valor).sort().forEach(k => { saida[k] = canonicalizarJsonFirebase(valor[k]); });
        return saida;
      }
      return valor;
    }

    async function hashSha256Firebase(texto) {
      if (typeof crypto === "undefined" || !crypto.subtle) {
        throw new Error("Este navegador não oferece SHA-256 para preparar o catálogo. Atualize o Chrome; nenhuma cópia foi sobrescrita.");
      }
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(texto)));
      return Array.from(digest, b => b.toString(16).padStart(2, "0")).join("");
    }

    function compactarQuestoesParaFirebase(envelope) {
      const catalogo = [];
      const refs = [];
      const questoes = Array.isArray(envelope.questoes) ? envelope.questoes : [];
      for (const q of questoes) {
        if (!q || !q.id) throw new Error("Há uma questão sem identificador no backup. Nenhuma cópia foi sobrescrita; baixe o JSON local para conferência.");
        const status = q.status || q.ultimoStatus || "";
        if (q._seedRef) {
          if (status && status !== "nao_resolvida") refs.push({ id: q.id, _seedRef: true, status });
          continue;
        }
        const item = { ...q };
        delete item.status;
        delete item.ultimoStatus;
        delete item._search;
        delete item._isSeed;
        delete item._tier;
        delete item._comentada;
        delete item._customRef;
        catalogo.push(item);
        if (status && status !== "nao_resolvida") refs.push({ id: q.id, _customRef: true, status });
      }
      catalogo.sort((a, b) => String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0);
      return {
        envelope: { ...envelope, questoes: refs },
        catalogo,
        catalogoJson: JSON.stringify(canonicalizarJsonFirebase(catalogo))
      };
    }

    async function lerBackupFirebase(opcoes = {}) {
      if (!firebaseUser) throw new Error("Entre com Google antes de sincronizar.");
      const hydrate = opcoes.hydrate === true;
      const ref = firebaseDocRef();
      const snap = await aguardarFirebase(firebaseModules.firestore.getDocFromServer(ref), "ler o backup na nuvem");
      if (!snap.exists()) return { exists: false, payload: null, meta: null, ref };
      const d = snap.data() || {};
      if (typeof d.payloadJson !== "string" || !d.payloadJson) throw new Error("O documento no Firestore não contém um backup QGK válido.");

      let payload;
      if (d.payloadFormat === FIREBASE_CHUNK_FORMAT && !hydrate) {
        const summary = d.summary && typeof d.summary === "object" ? d.summary : {};
        payload = {
          _syncSummary: { ...summary, qCustom: Number(d.customCatalogCount) || Number(summary.qCustom) || 0 },
          estado: { xp: Number(summary.xp) || 0, segundosEstudo: Number(summary.seg) || 0, simuladosProgresso: {} },
          questoes: []
        };
      } else {
        let jsonCompleto = d.payloadJson;
        if (d.payloadFormat === FIREBASE_CHUNK_FORMAT) {
          jsonCompleto = await carregarChunksFirebase(
            "snapshot", d.syncId, d.snapshotChunkCount, d.snapshotEncoding,
            "ler os blocos principais do backup"
          );
        }
        try { payload = JSON.parse(jsonCompleto); }
        catch (_) { throw new Error("O JSON do backup no Firestore está inválido. Nenhuma cópia foi aplicada."); }

        if (hydrate && d.customCatalogId) {
          if (!/^[a-f0-9]{64}$/.test(String(d.customCatalogId))) throw new Error("O identificador do catálogo no Firestore é inválido. Nenhuma cópia local foi alterada.");
          const catalogJson = await carregarChunksFirebase(
            "catalogo", d.customCatalogId, d.customCatalogChunkCount, d.customCatalogEncoding,
            "ler o catálogo de questões da nuvem"
          );
          if (await hashSha256Firebase(catalogJson) !== d.customCatalogId) {
            throw new Error("O catálogo de questões baixado não confere com seu hash. Nenhuma cópia local foi alterada.");
          }
          let catalogo;
          try { catalogo = JSON.parse(catalogJson); }
          catch (_) { throw new Error("O catálogo de questões no Firestore está inválido. Nenhuma cópia local foi alterada."); }
          if (!Array.isArray(catalogo) || catalogo.length !== Number(d.customCatalogCount)) {
            throw new Error("A quantidade de questões do catálogo não confere com o manifesto. Nenhuma cópia local foi alterada.");
          }
          const statusCustom = new Map();
          const outrasQuestoes = [];
          for (const q of (Array.isArray(payload.questoes) ? payload.questoes : [])) {
            if (q && q._customRef && q.id) statusCustom.set(String(q.id), q.status);
            else outrasQuestoes.push(q);
          }
          const idsCatalogo = new Set(catalogo.map(q => q && q.id ? String(q.id) : ""));
          for (const id of statusCustom.keys()) {
            if (!idsCatalogo.has(id)) throw new Error("O backup contém progresso de uma questão ausente no catálogo. Nenhuma cópia local foi alterada.");
          }
          const customRestauradas = catalogo.map(q => {
            const item = { ...q };
            const status = statusCustom.get(String(q.id));
            if (status !== undefined) item.status = status;
            return item;
          });
          payload.questoes = outrasQuestoes.concat(customRestauradas);
        }
      }

      const embedded = payload && payload._syncMeta || {};
      const summary = d.summary && typeof d.summary === "object" ? d.summary : null;
      return {
        exists: true,
        payload,
        ref,
        meta: {
          syncId: d.syncId || embedded.syncId || null,
          seq: Number(d.seq || embedded.seq) || 0,
          updatedAt: d.updatedAt || embedded.updatedAt || null,
          deviceName: d.deviceName || embedded.deviceName || "Outro aparelho",
          appVersion: d.appVersion || embedded.appVersion || "",
          sizeBytes: Number(d.sizeBytes) || new TextEncoder().encode(d.payloadJson).length,
          payloadFormat: d.payloadFormat || "json-v3",
          customCatalogCount: Number(d.customCatalogCount) || (summary && Number(summary.qCustom)) || 0,
          summary
        }
      };
    }

    async function gravarBackupFirebase(cfg, payload, expectedSyncId) {
      if (!firebaseUser) throw new Error("Entre com Google antes de sincronizar.");
      const nowIso = new Date().toISOString();
      const syncId = gerarSyncId();
      const nextSeq = (Number(cfg.lastSyncSeq) || 0) + 1;
      const envelope = {
        ...payload,
        _syncMeta: {
          syncId,
          seq: nextSeq,
          updatedAt: nowIso,
          deviceName: cfg.deviceName || detectarNomeAparelho(),
          appVersion: QGK_APP_VER
        }
      };
      const fullJson = JSON.stringify(envelope);
      const sizeBytes = new TextEncoder().encode(fullJson).length;
      let payloadJson = fullJson;
      let payloadFormat = "json-v3";
      let snapshotChunkCount = 0;
      let snapshotEncoding = "";
      let snapshotRawBytes = 0;
      let snapshotStoredBytes = 0;
      let customCatalogId = null;
      let customCatalogCount = 0;
      let customCatalogChunkCount = 0;
      let customCatalogEncoding = "";
      let customCatalogRawBytes = 0;
      let customCatalogStoredBytes = 0;
      const summary = resumirPayloadSync(payload);

      if (sizeBytes > FIREBASE_MAX_DOC_BYTES) {
        let snapshotEnvelope = envelope;
        const compactado = compactarQuestoesParaFirebase(envelope);
        customCatalogCount = compactado.catalogo.length;

        if (customCatalogCount) {
          customCatalogId = await hashSha256Firebase(compactado.catalogoJson);
          const preparadoCatalogo = await prepararChunksTexto(compactado.catalogoJson);
          customCatalogChunkCount = preparadoCatalogo.partes.length;
          customCatalogEncoding = preparadoCatalogo.encoding;
          customCatalogRawBytes = preparadoCatalogo.rawBytes;
          customCatalogStoredBytes = preparadoCatalogo.storedBytes;
          gistUiMsg = `Preparando catálogo de ${customCatalogCount.toLocaleString("pt-BR")} questões…`;
          atualizarUISyncGist();
          await garantirCatalogoFirebase(customCatalogId, preparadoCatalogo);
          // Conteúdo imutável do catálogo é armazenado uma vez por hash; o snapshot
          // contém apenas referências/status e continua abaixo do limite por documento.
          snapshotEnvelope = compactado.envelope;
        }

        const snapshotJson = JSON.stringify(snapshotEnvelope);
        const preparadoSnapshot = await prepararChunksTexto(snapshotJson);
        snapshotChunkCount = preparadoSnapshot.partes.length;
        snapshotEncoding = preparadoSnapshot.encoding;
        snapshotRawBytes = preparadoSnapshot.rawBytes;
        snapshotStoredBytes = preparadoSnapshot.storedBytes;
        gistUiMsg = "Salvando backup em blocos seguros do Firestore…";
        atualizarUISyncGist();
        await escreverChunksFirebase("snapshot", syncId, preparadoSnapshot);
        // Evita que versões antigas tentem aplicar um snapshot incompleto: elas
        // veem um marcador sem estado e recusam o pull em vez de apagar dados locais.
        payloadJson = JSON.stringify({ _qgkChunked: 1, version: 1 });
        payloadFormat = FIREBASE_CHUNK_FORMAT;
      }

      const ref = firebaseDocRef();
      const record = {
        ownerUid: firebaseUser.uid,
        payloadJson,
        payloadFormat,
        snapshotChunkCount,
        snapshotEncoding,
        snapshotRawBytes,
        snapshotStoredBytes,
        customCatalogId,
        customCatalogCount,
        customCatalogChunkCount,
        customCatalogEncoding,
        customCatalogRawBytes,
        customCatalogStoredBytes,
        summary,
        syncId,
        seq: nextSeq,
        updatedAt: nowIso,
        deviceName: cfg.deviceName || detectarNomeAparelho(),
        appVersion: QGK_APP_VER,
        sizeBytes,
        updatedAtServer: firebaseModules.firestore.serverTimestamp()
      };
      const expected = expectedSyncId || null;
      const write = firebaseModules.firestore.runTransaction(firebaseDbInstance, async tx => {
        const snap = await tx.get(ref);
        const currentId = snap.exists() ? (snap.data().syncId || null) : null;
        if (currentId !== expected) {
          const e = new Error("A cópia remota mudou desde a última leitura; o envio foi cancelado para não sobrescrevê-la sem nova escolha.");
          e.code = "qgk/remote-changed";
          throw e;
        }
        tx.set(ref, record);
      });
      await aguardarFirebase(write, "salvar o manifesto do backup no Firestore");
      return { syncId, nextSeq, nowIso, sizeBytes, chunked: payloadFormat === FIREBASE_CHUNK_FORMAT, customCatalogCount, customCatalogChunkCount };
    }

    function agendarSyncGist(delayMs = 6000) {
      if (gistDebounceTimer) clearTimeout(gistDebounceTimer);
      const cfg = lerCfgGist();
      if (!firebaseUser || cfg.auto === false || gistPendingConflict || navigator.onLine === false) return;
      gistDebounceTimer = setTimeout(() => {
        gistDebounceTimer = null;
        const cur = lerCfgGist();
        if (!firebaseUser || cur.auto === false || !cur.localDirty || gistPendingConflict || navigator.onLine === false) return;
        sincronizarGist({ reason: "auto", silent: true });
      }, delayMs);
    }

    function marcarDirtySyncGist(delayMs = 6000, fromTimer = false) {
      if (!gistSyncReady || gistSyncApplying || !firebaseUser) return;
      const cfg = lerCfgGist();
      if (fromTimer) {
        const now = Date.now();
        if (now - gistLastTimerMarkMs < 90000) return;
        gistLastTimerMarkMs = now;
      }
      cfg.localDirty = true;
      cfg.localUpdatedAt = new Date().toISOString();
      salvarCfgGist(cfg);
      if (gistUiState === "err") gistUiState = "pending";
      atualizarUISyncGist();
      if (cfg.auto !== false) agendarSyncGist(delayMs);
    }

    async function sincronizarGist(opts = {}) {
      const { reason = "manual", silent = false, forcePush = false, forcePull = false } = opts;
      if (gistSyncInFlight) {
        if (forcePush || forcePull) {
          const activeSync = gistSyncInFlight;
          return Promise.resolve(activeSync).catch(() => false).then(() => sincronizarGist({ ...opts, reason: reason || "resolve" }));
        }
        if (reason === "auto") gistSyncQueued = true;
        return gistSyncInFlight;
      }
      if (!firebaseUser || !firebaseModules) {
        gistUiState = "err";
        gistSyncError = gistUiMsg = "Entre com a mesma conta Google para acessar seu backup Firebase.";
        atualizarUISyncGist();
        if (!silent) setAlertaGist("warn", gistUiMsg);
        return false;
      }
      if (navigator.onLine === false) {
        gistUiState = "offline";
        gistSyncError = gistUiMsg = "Sem conexão com a internet. Seu progresso continua salvo neste aparelho.";
        atualizarUISyncGist();
        if (!silent) setAlertaGist("warn", gistUiMsg);
        return false;
      }

      gistSyncInFlight = Promise.resolve().then(async () => {
        gistUiState = "busy";
        gistSyncError = "";
        gistUiMsg = forcePull ? "Lendo a versão escolhida do Firebase…" : forcePush ? "Preparando o envio escolhido…" : "Preparando dados locais…";
        if (!silent) setAlertaGist("", "");
        atualizarUISyncGist();
        gistLastCheckMs = Date.now();
        let localPayload = null;
        try {
          const cfg = lerCfgGist();
          const localUpdatedAtSnapshot = cfg.localUpdatedAt;
          localPayload = await montarPayloadBackupAsync();
          gistUiMsg = "Lendo backup no Firestore…";
          atualizarUISyncGist();
          let remote = await lerBackupFirebase();
          let remotePayload = remote.payload;
          let remoteMeta = remote.meta || {};
          let remoteSyncId = remoteMeta.syncId || null;
          let remoteSeq = Number(remoteMeta.seq) || 0;
          let remoteValid = Boolean(remote.exists && remotePayload && typeof remotePayload === "object" && (remotePayload.estado || Array.isArray(remotePayload.questoes)));
          if (remoteSeq > (cfg.lastSyncSeq || 0)) { cfg.lastSyncSeq = remoteSeq; salvarCfgGist(cfg); }

          const conflictWith = (currentRemote) => {
            const exists = Boolean(currentRemote && currentRemote.exists && currentRemote.payload);
            return {
              localPayload,
              remotePayload: exists ? currentRemote.payload : payloadVazioFirebase(),
              remoteMeta: exists ? (currentRemote.meta || {}) : { deviceName: "Sem backup" },
              remoteExists: exists
            };
          };
          const showConflict = (message = "Foram encontradas versões diferentes. Escolha qual manter.") => {
            gistPendingConflict = conflictWith(remote);
            gistUiState = "conflict";
            gistSyncError = "";
            gistUiMsg = message;
            setAlertaGist("warn", message);
            if (reason !== "auto") showToast({ type: "warn", kicker: "CONFLITO FIREBASE", title: "Escolha qual versão manter", desc: "As cópias local e na nuvem foram preservadas." });
            atualizarUISyncGist();
            return false;
          };

          const doPush = async (msg, expectedId = remoteSyncId) => {
            const cfgNow = lerCfgGist();
            const snapAt = localUpdatedAtSnapshot;
            gistUiMsg = "Salvando backup no Firestore…";
            atualizarUISyncGist();
            const res = await gravarBackupFirebase(cfgNow, localPayload, expectedId);
            const latest = lerCfgGist();
            const changedMidFlight = Boolean(latest.localUpdatedAt && latest.localUpdatedAt !== snapAt);
            const nextCfg = {
              ...latest,
              lastSyncedId: res.syncId,
              lastSyncSeq: res.nextSeq,
              lastSyncedAt: res.nowIso,
              lastSyncedDevice: cfgNow.deviceName,
              lastSizeBytes: res.sizeBytes,
              localDirty: changedMidFlight,
              localUpdatedAt: latest.localUpdatedAt || cfgNow.localUpdatedAt,
              remotePendingNotify: false
            };
            salvarCfgGist(nextCfg);
            if (changedMidFlight) gistSyncQueued = true;
            gistSyncError = "";
            gistPendingConflict = null;
            gistUiState = changedMidFlight ? "pending" : "ok";
            gistUiMsg = res.chunked
              ? `${msg || "Backup salvo no Firebase."} Tamanho total: ${formatarBytesCurto(res.sizeBytes)}; catálogo preservado em blocos seguros.`
              : (msg || `Backup salvo no Firebase (${formatarBytesCurto(res.sizeBytes)}).`);
            if (!silent) {
              setAlertaGist("ok", gistUiMsg);
              showToast({ type: "ok", kicker: "FIREBASE", title: "Progresso sincronizado com segurança." });
            }
          };

          const doPull = async (freshRemote = null) => {
            const latestRemote = freshRemote || await lerBackupFirebase({ hydrate: true });
            const valid = Boolean(latestRemote.exists && latestRemote.payload && typeof latestRemote.payload === "object");
            if (!valid) throw new Error("Ainda não existe backup no Firebase. A cópia local não foi alterada.");
            const latestMeta = latestRemote.meta || {};
            const latestId = latestMeta.syncId || null;
            if (gistPendingConflict && (gistPendingConflict.remoteMeta?.syncId || null) !== latestId) {
              remote = latestRemote; remotePayload = latestRemote.payload; remoteMeta = latestMeta; remoteSyncId = latestId; remoteValid = true;
              return showConflict("A cópia da nuvem mudou desde a comparação. Confira novamente antes de substituir os dados locais.");
            }
            gistUiMsg = "Aplicando dados do Firebase…";
            atualizarUISyncGist();
            await aplicarPayloadBackup(latestRemote.payload);
            const nextCfg = lerCfgGist();
            nextCfg.lastSyncedId = latestId;
            nextCfg.lastSyncSeq = Math.max(Number(nextCfg.lastSyncSeq) || 0, Number(latestMeta.seq) || 0);
            nextCfg.lastSyncedAt = latestMeta.updatedAt || new Date().toISOString();
            nextCfg.lastSyncedDevice = latestMeta.deviceName || "Outro aparelho";
            nextCfg.lastSizeBytes = Number(latestMeta.sizeBytes) || 0;
            nextCfg.localDirty = false;
            nextCfg.remotePendingNotify = false;
            salvarCfgGist(nextCfg);
            gistSyncError = ""; gistPendingConflict = null; gistUiState = "ok";
            gistUiMsg = `Progresso atualizado a partir de ${nextCfg.lastSyncedDevice}.`;
            if (!silent) setAlertaGist("ok", gistUiMsg);
            showToast({ type: "ok", kicker: "FIREBASE ATUALIZADO", title: "Progresso recebido com segurança.", desc: `Dados de ${nextCfg.lastSyncedDevice}.` });
            return true;
          };

          if (forcePush) {
            if (gistPendingConflict) {
              const shownId = gistPendingConflict.remoteExists ? (gistPendingConflict.remoteMeta?.syncId || null) : null;
              if (shownId !== remoteSyncId) return showConflict("A nuvem mudou desde que o conflito apareceu. Revise as versões antes de enviar.");
            }
            await doPush("Dados deste aparelho enviados para o Firebase.", remoteSyncId);
            return true;
          }
          if (forcePull) {
            if (!remoteValid) throw new Error("Ainda não existe backup no Firebase. A cópia local foi mantida.");
            const fullRemote = await lerBackupFirebase({ hydrate: true });
            return await doPull(fullRemote);
          }
          if (!remoteValid) {
            return showConflict("O Firebase ainda não tem backup. Escolha explicitamente qual cópia inicializar.");
          }

          // Sem um syncId local ainda não existe uma base confiável para saber se este aparelho está vazio.
          // Exija escolha explícita na primeira vinculação, inclusive em um aparelho aparentemente novo.
          if (!cfg.lastSyncedId) {
            return showConflict("Este aparelho ainda não foi vinculado ao Firebase. Compare as versões e escolha qual manter.");
          }

          const remoteUnchanged = Boolean(cfg.lastSyncedId && remoteSyncId && remoteSyncId === cfg.lastSyncedId);
          if (remoteUnchanged) {
            if (cfg.localDirty) {
              await doPush("Progresso atualizado no Firebase.", remoteSyncId);
            } else {
              const nextCfg = { ...cfg, remotePendingNotify: false };
              salvarCfgGist(nextCfg);
              gistPendingConflict = null; gistUiState = "ok"; gistUiMsg = "Tudo já está em dia com o Firebase.";
              if (!silent) setAlertaGist("ok", gistUiMsg);
            }
            return true;
          }

          if (!cfg.localDirty) {
            if (silent && usuarioEmSessaoAtiva()) {
              const nextCfg = { ...cfg, remotePendingNotify: true };
              salvarCfgGist(nextCfg);
              gistUiState = "pending";
              gistUiMsg = "Há progresso novo no Firebase. Sincronize ao terminar a atividade atual.";
              return false;
            }
            const fullRemote = await lerBackupFirebase({ hydrate: true });
            return await doPull(fullRemote);
          }

          return showConflict();
        } catch (err) {
          console.warn("[QGK] Erro na sincronização Firebase:", err);
          if (err && err.code === "qgk/remote-changed" && localPayload) {
            try {
              const fresh = await lerBackupFirebase();
              gistPendingConflict = {
                localPayload,
                remotePayload: fresh.payload || payloadVazioFirebase(),
                remoteMeta: fresh.meta || { deviceName: "Sem backup" },
                remoteExists: Boolean(fresh.exists && fresh.payload)
              };
              gistUiState = "conflict";
              gistUiMsg = traduzirErroFirebase(err);
              gistSyncError = gistUiMsg;
              setAlertaGist("warn", gistUiMsg);
              return false;
            } catch (_) {}
          }
          gistUiState = err && err.isNetwork ? "offline" : "err";
          gistUiMsg = traduzirErroFirebase(err);
          gistSyncError = gistUiMsg;
          if (!silent || reason === "connect" || reason === "boot" || (err && err.isTimeout)) {
            setAlertaGist(err && err.isNetwork ? "warn" : "err", gistUiMsg);
            if (!silent || reason === "connect" || (err && err.isTimeout)) {
              showToast({ type: err && err.isNetwork ? "warn" : "err", kicker: "FIREBASE", title: "Não foi possível sincronizar", desc: gistUiMsg });
            }
          }
          return false;
        } finally {
          gistSyncInFlight = null;
          atualizarUISyncGist();
          if (gistSyncQueued) {
            gistSyncQueued = false;
            agendarSyncGist(4000);
          }
        }
      });
      return gistSyncInFlight;
    }

    function vincularEventosSyncGist() {
      const pill = $("cloudSyncPill");
      if (pill) pill.addEventListener("click", () => {
        irPara("importador");
        const card = $("gistSyncCard");
        if (card) card.scrollIntoView({ behavior: "smooth", block: "start" });
      });

      const syncAutoCheck = checked => {
        const cfg = lerCfgGist();
        cfg.auto = Boolean(checked);
        salvarCfgGist(cfg);
        atualizarUISyncGist();
        if (cfg.auto && firebaseUser && cfg.localDirty) agendarSyncGist(2000);
      };
      if ($("gistAutoToggle")) $("gistAutoToggle").addEventListener("change", e => syncAutoCheck(e.target.checked));
      if ($("gistAutoToggleConn")) $("gistAutoToggleConn").addEventListener("change", e => syncAutoCheck(e.target.checked));

      if ($("btnGistConnect")) $("btnGistConnect").addEventListener("click", async () => {
        const devName = (($("gistDeviceInput") ? $("gistDeviceInput").value : "").trim() || lerCfgGist().deviceName || detectarNomeAparelho()).slice(0, 40);
        const cfg = lerCfgGist();
        cfg.deviceName = devName;
        cfg.auto = $("gistAutoToggle") ? $("gistAutoToggle").checked : true;
        salvarCfgGist(cfg);
        if (firebaseUser && gistEditMode) {
          gistEditMode = false;
          atualizarUISyncGist();
          setAlertaGist("ok", "Nome deste aparelho salvo.");
          if (cfg.auto && cfg.localDirty) agendarSyncGist(1000);
          return;
        }
        try {
          gistUiState = "busy";
          gistSyncError = "";
          gistUiMsg = "Carregando o login Google…";
          setAlertaGist("", "");
          atualizarUISyncGist();
          const mods = await carregarFirebaseSdk();
          const auth = firebaseAuthInstance;
          if (!firebaseUser && auth && auth.currentUser) firebaseUser = auth.currentUser;
          if (firebaseUser) {
            gistEditMode = false;
            gistUiState = "busy";
            atualizarUISyncGist();
            await sincronizarGist({ reason: "connect", silent: false });
            return;
          }
          const provider = new mods.auth.GoogleAuthProvider();
          provider.setCustomParameters({ prompt: "select_account" });
          gistUiMsg = "Aguardando a janela de login Google…";
          atualizarUISyncGist();
          // Popup evita o fluxo de redirect entre domínios, que pode perder a sessão em alguns navegadores.
          const result = await mods.auth.signInWithPopup(auth, provider);
          if (!result || !result.user) throw new Error("O Google não retornou uma conta autenticada. Tente novamente e conclua a seleção da conta.");
          firebaseUser = result.user;
          firebaseAuthInitialized = true;
          gistSyncReady = true;
          gistUiState = "busy";
          gistUiMsg = "Conta Google conectada. Verificando o Firestore…";
          atualizarUISyncGist();
          await sincronizarGist({ reason: "connect", silent: false });
        } catch (err) {
          gistUiState = "err";
          gistSyncError = gistUiMsg = traduzirErroFirebase(err);
          atualizarUISyncGist();
          setAlertaGist("err", gistUiMsg);
        }
      });

      if ($("btnGistEditCfg")) $("btnGistEditCfg").addEventListener("click", () => {
        const cfg = lerCfgGist();
        gistEditMode = !gistEditMode;
        if (gistEditMode && $("gistDeviceInput")) $("gistDeviceInput").value = cfg.deviceName || detectarNomeAparelho();
        atualizarUISyncGist();
      });
      if ($("btnGistCancelEdit")) $("btnGistCancelEdit").addEventListener("click", () => {
        gistEditMode = false;
        atualizarUISyncGist();
      });
      if ($("btnGistSyncNow")) $("btnGistSyncNow").addEventListener("click", () => sincronizarGist({ reason: "manual", silent: false }));

      if ($("btnGistPushForce")) $("btnGistPushForce").addEventListener("click", async () => {
        const ok = await showConfirm({
          title: "Enviar este aparelho para o Firebase?",
          message: "O backup do Firestore será substituído pelos dados locais deste aparelho. O app só fará isso após sua confirmação.",
          confirmLabel: "Enviar para Firebase",
          danger: true
        });
        if (ok) sincronizarGist({ reason: "manual", silent: false, forcePush: true });
      });
      if ($("btnGistPullForce")) $("btnGistPullForce").addEventListener("click", async () => {
        const ok = await showConfirm({
          title: "Substituir os dados deste aparelho?",
          message: "O progresso local será substituído pelo backup atual do Firebase.",
          confirmLabel: "Usar Firebase",
          danger: true
        });
        if (ok) sincronizarGist({ reason: "manual", silent: false, forcePull: true });
      });
      if ($("btnGistResolveRemote")) $("btnGistResolveRemote").addEventListener("click", () => sincronizarGist({ reason: "resolve", silent: false, forcePull: true }));
      if ($("btnGistResolveLocal")) $("btnGistResolveLocal").addEventListener("click", () => sincronizarGist({ reason: "resolve", silent: false, forcePush: true }));
      if ($("btnGistResolveBackup")) $("btnGistResolveBackup").addEventListener("click", () => { if ($("btnExportarBackup")) $("btnExportarBackup").click(); });

      if ($("btnGistDisconnect")) $("btnGistDisconnect").addEventListener("click", async () => {
        const ok = await showConfirm({
          title: "Sair do Firebase neste aparelho?",
          message: "Isso encerra a sessão Google neste navegador. Seu progresso local e o backup do Firestore permanecem intactos.",
          confirmLabel: "Sair",
          danger: true
        });
        if (!ok) return;
        if (gistDebounceTimer) { clearTimeout(gistDebounceTimer); gistDebounceTimer = null; }
        try {
          const mods = await carregarFirebaseSdk();
          await mods.auth.signOut(firebaseAuthInstance);
        } catch (err) { setAlertaGist("err", traduzirErroFirebase(err)); }
      });

      window.addEventListener("online", () => {
        atualizarUISyncGist();
        const cfg = lerCfgGist();
        if (firebaseUser && cfg.auto !== false && !gistPendingConflict) agendarSyncGist(1200);
      });
      window.addEventListener("offline", () => atualizarUISyncGist());
      document.addEventListener("visibilitychange", () => {
        const cfg = lerCfgGist();
        if (!firebaseUser || cfg.auto === false || gistPendingConflict || navigator.onLine === false) return;
        if (document.visibilityState === "hidden") {
          if (cfg.localDirty && !gistSyncInFlight) sincronizarGist({ reason: "auto", silent: true });
        } else if (document.visibilityState === "visible" && Date.now() - gistLastCheckMs > 60000) {
          sincronizarGist({ reason: "focus", silent: true });
        }
      });
    }

    function inicializarSyncGist() {
      atualizarUISyncGist();
      if (navigator.onLine === false) {
        gistUiState = "offline";
        gistUiMsg = "Sem conexão; o progresso continua salvo localmente. Entre no Google quando voltar à rede.";
        atualizarUISyncGist();
        return;
      }
      carregarFirebaseSdk().then(mods => {
        // A versão atual usa signInWithPopup; não é necessário iniciar o fluxo de redirect.
        if (firebaseAuthUnsubscribe) return;
        firebaseAuthUnsubscribe = mods.auth.onAuthStateChanged(firebaseAuthInstance, user => {
          firebaseUser = user || null;
          firebaseAuthInitialized = true;
          gistSyncReady = true;
          if (!firebaseUser) {
            gistPendingConflict = null;
            if (gistUiState !== "err") { gistUiState = "idle"; gistUiMsg = ""; }
            atualizarUISyncGist();
            return;
          }
          gistUiState = "busy";
          gistUiMsg = "Conta Google conectada. Verificando o Firestore…";
          atualizarUISyncGist();
          const cfg = lerCfgGist();
          if (cfg.auto !== false) setTimeout(() => {
            if (firebaseUser && !gistSyncInFlight && navigator.onLine !== false) sincronizarGist({ reason: "boot", silent: true });
          }, 500);
        }, err => {
          gistUiState = "err";
          gistSyncError = gistUiMsg = traduzirErroFirebase(err);
          atualizarUISyncGist();
          setAlertaGist("err", gistUiMsg);
        });
      }).catch(err => {
        gistSyncReady = false;
        gistUiState = navigator.onLine === false ? "offline" : "err";
        gistSyncError = gistUiMsg = traduzirErroFirebase(err);
        atualizarUISyncGist();
        if (navigator.onLine !== false) setAlertaGist("err", gistUiMsg);
      });
    }

    (async function init() {
      window.__QGK_APP_BOOTED__ = true;
      try {
        // Fase 1 (síncrona, <10ms): liga TODOS os botões e renderiza as 620 questões base ANTES de qualquer await.
        carregarEstadoLocal();
        aplicarTema();
        atualizarBotaoSom();
        buildCoreCatalog();
        bindEventos();

        const initHash = (location.hash || "").replace(/^#/, "");
        if (initHash && $("tab-" + initHash)) {
          irPara(initHash);
        }

        renderizarApostila();
        renderizarLinksOficiais();
        questoesCache = montarQuestoesCache([]);
        recomputarStatsQuestoes();
        popularSelectsDinamicos(false);
        aplicarFiltrosQuestoes();
        renderizarCronograma();
        renderizarBreves();
        atualizarHUD();

        // Fase 2 (assíncrona com timeout): abre IndexedDB e carrega/mescla progresso persistido.
        dbReadyPromise = abrirDB();
        await dbReadyPromise;
        if (usingMemoryDB) ativarModoMemoria();

        let seedInfo = null;
        try {
          seedInfo = await popularSeedsSeVazio(false);
        } catch (dbErr) {
          console.warn("[QGK] Erro ao acessar IndexedDB; alternando para modo memória:", dbErr);
          ativarModoMemoria("Falha ao gravar no IndexedDB (" + (dbErr && dbErr.message ? dbErr.message : "erro local") + ").");
          seedInfo = await popularSeedsSeVazio(false);
          showToast({ type: "warn", kicker: "MODO MEMÓRIA", title: "Banco local indisponível", desc: "Operando em memória nesta sessão. Faça backup se necessário." });
        }

        await recarregarCaches();
        verificarBreves(true);
        atualizarHUD();
        inicializarPWA();

        if (seedInfo && (seedInfo.migrouV4 || seedInfo.novosFlashcards > 0)) {
          showToast({
            type: "info",
            kicker: "QGK TÁTICO v4 ATUALIZADO",
            title: `Catálogo atualizado com sucesso!`,
            desc: `17.000 questões, +${seedInfo.novosFlashcards} flashcards (600 total), ${SIMULADOS_PRONTOS.length} simulados e ${videosCache.length} videoaulas, preservando seu progresso.`,
            duration: 6000
          });
        } else if (seedInfo && seedInfo.novosVideos > 0) {
          showToast({
            type: "info",
            kicker: "QGK TÁTICO v4.2",
            title: `+${seedInfo.novosVideos} videoaulas e novos cronogramas!`,
            desc: `Agora são ${videosCache.length} aulas gratuitas (mín. 4 por disciplina) + GCM Campinas 2026 e 4 cronogramas mistos.`,
            duration: 5500
          });
        }

        if (dbUpgradedFromV1) {
          showToast({
            type: "ok",
            kicker: "QGK TÁTICO v4.3.0",
            title: "Banco atualizado (v1 → v2) · Dados preservados!",
            desc: "Novos módulos ativos: Missão Diária, Sprint de Memorização (Fluxo A/B) e Estúdio de Redação & Discursivas.",
            duration: 6500
          });
        }

        // Fase 3 (segundo plano, não-bloqueante): carrega as +9.380 questões do acervo sem travar botões.
        carregarAcervoEmSegundoPlano();
        inicializarSyncGist();
      } catch (err) {
        console.error("[QGK] Erro fatal na inicialização:", err);
        if (typeof window.__qgkShowBootError === "function") {
          window.__qgkShowBootError("Falha ao iniciar o QGK Tático", err && err.message ? err.message : String(err));
        }
      }
    })();


})();
