/* Koubo · lipa-ui Calibrated Workbench Controller (app.js) */
(() => {
  const TOKEN_KEY = "koubo_auth_token_v6";

  function getDefaultSkillStorageKey(userName) {
    return `koubo_def_skill_v6_${encodeURIComponent((userName || "").trim().toLowerCase())}`;
  }

  function getGenPrefStorageKey(userName) {
    return `koubo_gen_prefs_v1_${encodeURIComponent((userName || "").trim().toLowerCase())}`;
  }

  const state = {
    token: (localStorage.getItem(TOKEN_KEY) || "").trim(),
    authMode: "login",
    userId: null,
    loginUsername: "",
    userName: "",
    userRole: "member",
    isAdmin: false,

    teamUsers: [],
    teamSearchQuery: "",
    teamStatusFilter: "all",

    engineStatus: {},
    generationEngines: [],
    selectedEngineIds: [],
    lengthMode: "short_300_500",
    cfgDraftEngines: [],

    toneSkills: [],
    defaultSkillId: null,
    activeGenSkillId: null,

    recordings: [],
    searchQuery: "",
    serverSearchMatchedIds: null,
    serverSearchReasons: {},
    searchTimer: null,
    sidebarMonthFilter: "all",
    sidebarStatusFilter: "all",
    expandedMonths: new Set(),
    expandedDates: new Set(),
    batchMode: false,
    batchSelectedIds: new Set(),
    libSelectedIds: new Set(),
    libMonthFilter: "all",
    libSearchQuery: "",
    libSearchMatchedIds: null,
    libSearchReasons: {},
    libSearchTimer: null,
    sidebarCollapsed: false,
    viewMode: "upload",
    lastIntakeMode: "manuscript",
    newMsDuty: "流量",

    currentRec: null,
    keypoints: [],
    smTopics: [],
    selectedTopicIds: [],
    multiTopicMode: "separate", // "separate" (逐题分别出稿) | "merge" (多题合写一篇)
    topicDutyFilter: "all",
    recDrafts: [],
    activeDraftId: null,
    isStreaming: false,

    tpPlaying: false,
    tpRaf: null,
  };

  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function countChars(txt) {
    return String(txt || "").replace(/\s+/g, "").length;
  }

  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function formatDatedTitle(title, dateStr) {
    const core = String(title || "未命名录音")
      .replace(/^\s*(?:20\d{2}[-/.]?\d{2}[-/.]?\d{2})\s*[-_—·｜|]?\s*/, "")
      .trim();
    const compact = String(dateStr || "").replace(/\D+/g, "").slice(0, 8);
    return compact.length === 8 ? `${compact} - ${core || "未命名录音"}` : core || "未命名录音";
  }

  function formatFriendlyDateGroup(dateStr) {
    if (!dateStr) return "未标日期";
    const t = todayStr();
    const yd = new Date();
    yd.setDate(yd.getDate() - 1);
    const yStr = `${yd.getFullYear()}-${String(yd.getMonth() + 1).padStart(2, "0")}-${String(
      yd.getDate()
    ).padStart(2, "0")}`;
    const parts = dateStr.split("-");
    const md = parts.length === 3 ? `${Number(parts[1])}月${Number(parts[2])}日` : dateStr;
    if (dateStr === t) return `今天 · ${md}`;
    if (dateStr === yStr) return `昨天 · ${md}`;
    return dateStr;
  }

  function toast(msg) {
    const box = $("#toastContainer");
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => el.remove(), 3000);
  }

  async function api(path, opts = {}) {
    const headers = Object.assign({}, opts.headers || {});
    if (state.token) {
      headers["Authorization"] = `Bearer ${state.token}`;
    }
    if (opts.json !== undefined) {
      headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(opts.json);
    }
    const resp = await fetch(path, Object.assign({}, opts, { headers }));
    const data = await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));
    if (resp.status === 401) {
      showAuthScreen();
      throw new Error(data.error || "请先登录");
    }
    if (!resp.ok || data.ok === false) {
      throw new Error(data.error || `请求失败 (${resp.status})`);
    }
    return data;
  }

  // ================= 1. 独立全屏登录页与会话管理 =================

  function showAuthScreen() {
    state.token = "";
    state.userName = "";
    localStorage.removeItem(TOKEN_KEY);
    $("#appShell").classList.add("hidden");
    $("#authScreen").classList.remove("hidden");
    $("#authUsername").value = "";
    $("#authPassword").value = "";
    $("#authErrorBox").classList.add("hidden");
    setTimeout(() => $("#authUsername").focus(), 40);
  }

  function showAppShell() {
    $("#authScreen").classList.add("hidden");
    $("#appShell").classList.remove("hidden");
  }

  async function boot() {
    $("#newRecDate").value = todayStr();
    if (!state.token) {
      showAuthScreen();
      return;
    }
    try {
      const data = await api("/api/workbench/init");
      if (!data.loggedIn) {
        showAuthScreen();
        return;
      }
      applyWorkbenchPayload(data);
      showAppShell();
      if (state.recordings.length) {
        await selectRecording(state.recordings[0].id);
      } else {
        switchToUploadView();
      }
    } catch (_) {
      showAuthScreen();
    }
  }

  function applyWorkbenchPayload(data) {
    state.userId = data.userId || null;
    state.loginUsername = data.loginUsername || "";
    state.userName = data.userName || "";
    state.userRole = data.userRole || "member";
    state.isAdmin = Boolean(data.isAdmin);
    state.engineStatus = data.engineStatus || {};

    // 按管理员权限显隐「团队管理」与「模型引擎全局设置」入口
    $("#btnOpenTeamUsers")?.classList.toggle("hidden", !state.isAdmin);
    $("#btnProfileTeamAdmin")?.classList.toggle("hidden", !state.isAdmin);
    $("#profileRoleBadge")?.classList.toggle("hidden", !state.isAdmin);
    $("#btnOpenSettings")?.classList.toggle("hidden", !state.isAdmin);
    $("#btnOpenEngineConfig")?.classList.toggle("hidden", !state.isAdmin);
    state.generationEngines = Array.isArray(data.generationEngines) && data.generationEngines.length
      ? data.generationEngines
      : [
          { id: "claude", label: "Claude", model: state.engineStatus.model || "claude-sonnet-4-6", defaultChecked: true },
          { id: "doubao_seed_2_1", label: "Doubao Seed 2.1", model: "doubao-seed-2.1", defaultChecked: false },
          { id: "gemini_4", label: "Gemini 4", model: "gemini-4", defaultChecked: false },
        ];
    state.toneSkills = data.toneSkills || [];
    state.recordings = data.recordings || [];
    state.currentRec = null;
    state.recDrafts = [];
    state.keypoints = [];
    state.expandedMonths = new Set();
    state.expandedDates = new Set();
    if (state.recordings.length) {
      const latestDate = state.recordings[0].date || "";
      if (latestDate) {
        state.expandedDates.add(latestDate);
        state.expandedMonths.add(latestDate.slice(0, 7));
      }
    }

    restoreGenPreferences();
    syncDefaultSkillSelection();
    renderProfileFooter();
    renderSidebarMonthBar();
    renderSidebarDateList();
    renderToneSkillsBar();
    renderLengthAndEngineSelectors();
  }

  function restoreGenPreferences() {
    try {
      const raw = localStorage.getItem(getGenPrefStorageKey(state.userName));
      const parsed = raw ? JSON.parse(raw) : {};
      if (parsed.lengthMode === "long_1000_plus" || parsed.lengthMode === "short_300_500") {
        state.lengthMode = parsed.lengthMode;
      } else {
        state.lengthMode = "short_300_500";
      }
      const validIds = new Set(state.generationEngines.map((e) => e.id));
      const savedEngines = Array.isArray(parsed.selectedEngineIds)
        ? parsed.selectedEngineIds.filter((id) => validIds.has(id))
        : [];
      if (savedEngines.length) {
        state.selectedEngineIds = savedEngines;
      } else {
        const defIds = state.generationEngines.filter((e) => e.defaultChecked).map((e) => e.id);
        state.selectedEngineIds = defIds.length ? defIds : (state.generationEngines[0] ? [state.generationEngines[0].id] : []);
      }
    } catch (_) {
      state.lengthMode = "short_300_500";
      state.selectedEngineIds = state.generationEngines[0] ? [state.generationEngines[0].id] : [];
    }
  }

  function saveGenPreferences() {
    try {
      localStorage.setItem(
        getGenPrefStorageKey(state.userName),
        JSON.stringify({
          lengthMode: state.lengthMode,
          selectedEngineIds: state.selectedEngineIds,
        })
      );
    } catch (_) {}
  }

  function updateGenerateButtonLabel() {
    const btnSpan = $("#btnGenerateNewDraft span");
    if (!btnSpan) return;
    const engCnt = state.selectedEngineIds.length || 1;
    const tpCnt = state.selectedTopicIds.length;
    if (tpCnt > 1 && state.multiTopicMode === "separate") {
      const total = tpCnt * engCnt;
      btnSpan.textContent =
        engCnt > 1
          ? `批量生成 ${tpCnt} 题 × ${engCnt} 引擎（共 ${total} 篇）`
          : `按所选 ${tpCnt} 个选题逐篇生成逐字稿`;
    } else if (tpCnt > 1 && state.multiTopicMode === "merge") {
      btnSpan.textContent =
        engCnt > 1
          ? `合并 ${tpCnt} 题并行生成（${engCnt} 引擎对比）`
          : `合并所选 ${tpCnt} 个选题生成逐字稿`;
    } else {
      btnSpan.textContent =
        engCnt > 1 ? `结合选题与 Skill 并行生成（${engCnt} 引擎对比）` : "结合选题与 Skill 生成逐字稿";
    }
  }

  function renderLengthAndEngineSelectors() {
    $$("#lengthModeBar .seg-pill").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.len === state.lengthMode);
    });

    const bar = $("#engineMultiSelectBar");
    if (bar) {
      bar.innerHTML = state.generationEngines
        .map((eng) => {
          const checked = state.selectedEngineIds.includes(eng.id);
          return `
            <button type="button" class="engine-check-pill ${checked ? "checked" : ""}" data-eng-id="${esc(eng.id)}" title="模型 ID: ${esc(eng.model)}">
              <span class="engine-check-box" aria-hidden="true">
                ${
                  checked
                    ? `<svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M2.2 6.2l2.5 2.5 5.1-5.3"/></svg>`
                    : ""
                }
              </span>
              <span>${esc(eng.label)}</span>
            </button>`;
        })
        .join("");

      bar.querySelectorAll("[data-eng-id]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const eid = btn.dataset.engId;
          const idx = state.selectedEngineIds.indexOf(eid);
          if (idx !== -1) {
            if (state.selectedEngineIds.length === 1) {
              toast("请至少保留勾选 1 个生成引擎");
              return;
            }
            state.selectedEngineIds.splice(idx, 1);
          } else {
            state.selectedEngineIds.push(eid);
          }
          saveGenPreferences();
          renderLengthAndEngineSelectors();
        });
      });
    }
    updateGenerateButtonLabel();
  }

  async function handleAuthSubmit(e) {
    e.preventDefault();
    const username = $("#authUsername").value.trim();
    const password = $("#authPassword").value;
    const errBox = $("#authErrorBox");
    errBox.classList.add("hidden");

    if (!username || password.length < 4) {
      errBox.textContent = "请输入账号和至少 4 位密码";
      errBox.classList.remove("hidden");
      return;
    }

    const btn = $("#btnAuthSubmit");
    btn.disabled = true;
    try {
      const resp = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password, mode: state.authMode }),
      });
      const res = await resp.json().catch(() => ({ ok: false, error: "登录失败" }));
      if (!resp.ok || res.ok === false) {
        throw new Error(res.error || "登录失败");
      }

      state.token = res.token;
      localStorage.setItem(TOKEN_KEY, state.token);

      const initData = await api("/api/workbench/init");
      applyWorkbenchPayload(initData);
      showAppShell();

      if (state.recordings.length) {
        await selectRecording(state.recordings[0].id);
      } else {
        switchToUploadView();
      }
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove("hidden");
    } finally {
      btn.disabled = false;
    }
  }

  async function handleLogout() {
    try {
      if (state.token) {
        await fetch("/api/auth/logout", {
          method: "POST",
          headers: { Authorization: `Bearer ${state.token}` },
        });
      }
    } catch (_) {}
    showAuthScreen();
  }

  function syncDefaultSkillSelection() {
    const validIds = new Set(state.toneSkills.map((g) => g.id));
    const savedDef = state.userName ? Number(localStorage.getItem(getDefaultSkillStorageKey(state.userName)) || 0) : 0;
    if (savedDef && validIds.has(savedDef)) {
      state.defaultSkillId = savedDef;
    } else {
      state.defaultSkillId = state.toneSkills[0]?.id || null;
      if (state.userName && state.defaultSkillId) {
        localStorage.setItem(getDefaultSkillStorageKey(state.userName), String(state.defaultSkillId));
      }
    }
    state.activeGenSkillId = state.defaultSkillId;
  }

  function setMyDefaultSkill(skillId) {
    state.defaultSkillId = skillId;
    if (state.userName && skillId) {
      localStorage.setItem(getDefaultSkillStorageKey(state.userName), String(skillId));
    }
    renderProfileFooter();
    renderToneSkillsBar();
  }

  function renderProfileFooter() {
    const defSk = state.toneSkills.find((g) => g.id === state.defaultSkillId);
    $("#profileAvatar").textContent = (state.userName || "-").slice(0, 1).toUpperCase();
    $("#profileNameLabel").textContent = state.userName || "-";
    const skEl = $("#profileSkillLabel");
    if (defSk) {
      skEl.textContent = defSk.name;
      skEl.style.cursor = "default";
      skEl.title = `当前默认语气 Skill：${defSk.name}`;
      skEl.onclick = null;
    } else {
      skEl.textContent = "未添加个人语气 · 点击上传";
      skEl.style.cursor = "pointer";
      skEl.title = "点击从本地导入你的 .md / .txt 语气 Skill";
      skEl.onclick = () => $("#uploadSkillFileInput")?.click();
    }
  }

  // ================= 2. 左侧两级可折叠目录树（月份 -> 日期 -> 条目）+ 快筛与就地增减 =================

  const CHEVRON_SVG = `<svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4.2 2.5L7.8 6l-3.6 3.5"/></svg>`;

  function getWeekdayShort(dateStr) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || "");
    if (!m) return "";
    const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][dt.getDay()] || "";
  }

  function formatCompactDateFolderLabel(dateStr) {
    if (!dateStr || dateStr === "未标日期") return "未标日期";
    const t = todayStr();
    const yd = new Date();
    yd.setDate(yd.getDate() - 1);
    const yStr = `${yd.getFullYear()}-${String(yd.getMonth() + 1).padStart(2, "0")}-${String(yd.getDate()).padStart(2, "0")}`;
    const parts = dateStr.split("-");
    const md = parts.length === 3 ? `${Number(parts[1])}月${Number(parts[2])}日` : dateStr;
    if (dateStr === t) return `${md} · 今天`;
    if (dateStr === yStr) return `${md} · 昨天`;
    const wk = getWeekdayShort(dateStr);
    return wk ? `${md} · ${wk}` : md;
  }

  function formatMonthLabel(ym) {
    const m = /^(\d{4})-(\d{2})$/.exec(ym || "");
    if (!m) return ym || "其他月份";
    return `${m[1]}年${Number(m[2])}月`;
  }

  function getAvailableMonths() {
    const map = new Map();
    for (const r of state.recordings) {
      const ym = (r.date || "").slice(0, 7) || "其他";
      map.set(ym, (map.get(ym) || 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  }

  function renderSidebarMonthBar() {
    const bar = $("#sidebarMonthBar");
    if (!bar) return;
    const months = getAvailableMonths();
    $("#expandFabCount").textContent = `目录 · ${state.recordings.length}`;
    if (months.length <= 1 && state.recordings.length <= 8) {
      bar.innerHTML = "";
      return;
    }
    const pills = [
      `<button type="button" class="month-jump-pill ${state.sidebarMonthFilter === "all" ? "active" : ""}" data-mjump="all">全部 ${state.recordings.length}</button>`,
      ...months.map(([ym, cnt]) => {
        const shortLbl = /^\d{4}-\d{2}$/.test(ym) ? `${Number(ym.slice(5))}月 ${cnt}` : `${ym} ${cnt}`;
        return `<button type="button" class="month-jump-pill ${state.sidebarMonthFilter === ym ? "active" : ""}" data-mjump="${esc(ym)}">${esc(shortLbl)}</button>`;
      }),
    ];
    bar.innerHTML = pills.join("");
    bar.querySelectorAll("[data-mjump]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ym = btn.dataset.mjump;
        state.sidebarMonthFilter = ym;
        if (ym !== "all") {
          state.expandedMonths.add(ym);
          // 展开该月最新的 1 个日期
          const firstInMonth = state.recordings.find((r) => (r.date || "").startsWith(ym));
          if (firstInMonth?.date) state.expandedDates.add(firstInMonth.date);
        }
        renderSidebarMonthBar();
        renderSidebarDateList();
      });
    });
  }

  function getFilteredSidebarRecordings() {
    const q = state.searchQuery.trim().toLowerCase();
    const matchedSet = q && state.serverSearchMatchedIds ? new Set(state.serverSearchMatchedIds) : null;

    return state.recordings.filter((r) => {
      if (state.sidebarMonthFilter !== "all" && !(r.date || "").startsWith(state.sidebarMonthFilter)) {
        return false;
      }
      if (state.sidebarStatusFilter === "drafted" && !(r.draft_count > 0)) {
        return false;
      }
      if (state.sidebarStatusFilter === "audio" && !r.has_audio) {
        return false;
      }
      if (!q) return true;
      if (matchedSet && matchedSet.has(r.id)) return true;
      return (
        (r.title || "").toLowerCase().includes(q) ||
        (r.summary || "").toLowerCase().includes(q) ||
        (r.orig_filename || "").toLowerCase().includes(q) ||
        (r.date || "").includes(q)
      );
    });
  }

  function updateSidebarBatchBar() {
    const bar = $("#sidebarBatchBar");
    if (!bar) return;
    bar.classList.toggle("hidden", !state.batchMode);
    $("#btnToggleBatchMode")?.classList.toggle("active", state.batchMode);
    $("#sidebarBatchCount").textContent = `已选 ${state.batchSelectedIds.size} 条`;
    if (!$("#batchMoveDateInput").value) {
      $("#batchMoveDateInput").value = todayStr();
    }
  }

  function renderSidebarDateList() {
    const container = $("#dateGroupedList");
    const q = state.searchQuery.trim();
    const isSearching = Boolean(q);
    const filtered = getFilteredSidebarRecordings();
    updateSidebarBatchBar();

    if (!filtered.length) {
      container.innerHTML = `
        <div class="empty-rail-state">
          <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
            <rect x="11" y="5" width="10" height="15" rx="5" />
            <path d="M7.5 15.5a8.5 8.5 0 0 0 17 0M16 24v3.5" />
          </svg>
          <div>${isSearching || state.sidebarStatusFilter !== "all" ? "无匹配录音" : "暂无录音归档"}</div>
        </div>`;
      return;
    }

    // 按 月份 -> 日期 两级聚合
    const monthMap = new Map();
    const allVisibleDates = [];
    for (const r of filtered) {
      const d = r.date || "未标日期";
      const ym = d.length >= 7 ? d.slice(0, 7) : "其他";
      if (!monthMap.has(ym)) monthMap.set(ym, new Map());
      const dMap = monthMap.get(ym);
      if (!dMap.has(d)) {
        dMap.set(d, []);
        allVisibleDates.push(d);
      }
      dMap.get(d).push(r);
    }

    // 更新「全收 / 全展」按钮文字
    const expandedVisibleCnt = allVisibleDates.filter((d) => state.expandedDates.has(d)).length;
    const foldBtn = $("#btnToggleFoldAll");
    if (foldBtn) {
      foldBtn.textContent = expandedVisibleCnt > 1 ? "全收" : "全展";
    }

    const sortedMonths = Array.from(monthMap.keys()).sort((a, b) => b.localeCompare(a));
    const showMonthHeader = sortedMonths.length > 1 || state.sidebarMonthFilter === "all";

    container.innerHTML = sortedMonths
      .map((ym) => {
        const dMap = monthMap.get(ym);
        const sortedDates = Array.from(dMap.keys()).sort((a, b) => b.localeCompare(a));
        let monthRecTotal = 0;
        sortedDates.forEach((d) => {
          monthRecTotal += dMap.get(d).length;
        });

        const monthOpen = isSearching || state.sidebarMonthFilter !== "all" || state.expandedMonths.has(ym);

        const datesHtml = monthOpen
          ? `<div class="month-folder-body">` +
            sortedDates
              .map((dateStr) => {
                const items = dMap.get(dateStr) || [];
                const dateOpen = isSearching || state.expandedDates.has(dateStr);
                const allDateChecked = state.batchMode && items.every((x) => state.batchSelectedIds.has(x.id));
                const dayTopicSum = items.reduce((acc, x) => acc + (Number(x.topic_count) || 0), 0);

                const itemsHtml = dateOpen
                  ? `<div class="date-group-items">` +
                    items
                      .map((r) => {
                        const isActive = state.viewMode === "recording" && state.currentRec?.id === r.id;
                        const isBatchChk = state.batchSelectedIds.has(r.id);
                        const metaParts = [];
                        if (r.duration_label) metaParts.push(r.duration_label);
                        metaParts.push(`${(r.char_count || 0).toLocaleString()} 字`);
                        const hitReason = isSearching ? state.serverSearchReasons[String(r.id)] : "";
                        const fullTitle = formatDatedTitle(r.title, r.date);

                        return `
                          <div class="rec-nav-item ${isActive ? "active" : ""}" data-rid="${r.id}" title="${esc(fullTitle)}">
                            <div class="rec-item-row-top">
                              ${
                                state.batchMode
                                  ? `<input type="checkbox" class="rec-batch-chk" data-bchk-rid="${r.id}" ${isBatchChk ? "checked" : ""} />`
                                  : ""
                              }
                              <div class="rec-nav-title">${esc(fullTitle)}</div>
                              ${
                                !state.batchMode
                                  ? `<div class="rec-inline-ops">
                                      <button type="button" class="rec-mini-op" data-qren-rid="${r.id}" title="重命名">✎</button>
                                      <button type="button" class="rec-mini-op op-del" data-qdel-rid="${r.id}" title="删除此条">−</button>
                                    </div>`
                                  : ""
                              }
                            </div>
                            <div class="rec-nav-meta">
                              <span>${esc(metaParts.join(" · "))}</span>
                              <span class="rec-badges-right">
                                ${hitReason ? `<span class="hit-reason-pill">${esc(hitReason)}</span>` : ""}
                                ${r.topic_count > 0 ? `<span class="topic-cnt-pill">${r.topic_count} 题</span>` : ""}
                                ${r.draft_count > 0 ? `<span class="draft-cnt-pill">${r.draft_count} 稿</span>` : ""}
                              </span>
                            </div>
                          </div>`;
                      })
                      .join("") +
                    `</div>`
                  : "";

                return `
                  <div class="date-group ${dateOpen ? "open" : "folded"}">
                    <div class="date-group-header" data-fold-date="${esc(dateStr)}">
                      <div class="date-hdr-left">
                        ${
                          state.batchMode
                            ? `<input type="checkbox" class="rec-batch-chk" data-bchk-date="${esc(dateStr)}" ${allDateChecked ? "checked" : ""} />`
                            : `<span class="folder-chevron ${dateOpen ? "open" : ""}">${CHEVRON_SVG}</span>`
                        }
                        <span>${esc(formatCompactDateFolderLabel(dateStr))}</span>
                      </div>
                      <div class="date-hdr-right">
                        ${!dateOpen && dayTopicSum > 0 ? `<span class="topic-cnt-pill">${dayTopicSum} 题</span>` : ""}
                        <span class="date-cnt-badge">${items.length}</span>
                        <button type="button" class="date-quick-add-btn" data-qadd-date="${esc(dateStr)}" title="往 ${esc(dateStr)} 新建稿件或录音">+</button>
                      </div>
                    </div>
                    ${itemsHtml}
                  </div>`;
              })
              .join("") +
            `</div>`
          : "";

        return `
          <div class="month-folder">
            ${
              showMonthHeader
                ? `<button type="button" class="month-folder-header" data-fold-month="${esc(ym)}">
                    <span style="display:inline-flex;align-items:center;gap:4px;"><span class="folder-chevron ${monthOpen ? "open" : ""}">${CHEVRON_SVG}</span> ${esc(formatMonthLabel(ym))}</span>
                    <span class="quiet-meta">${monthRecTotal} 条 · ${sortedDates.length} 天</span>
                  </button>`
                : ""
            }
            ${datesHtml}
          </div>`;
      })
      .join("");

    // 月份折叠点击
    container.querySelectorAll("[data-fold-month]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ym = btn.dataset.foldMonth;
        if (state.expandedMonths.has(ym)) state.expandedMonths.delete(ym);
        else {
          state.expandedMonths.add(ym);
          const firstInM = filtered.find((r) => (r.date || "").startsWith(ym));
          if (firstInM?.date && !Array.from(state.expandedDates).some((d) => d.startsWith(ym))) {
            state.expandedDates.add(firstInM.date);
          }
        }
        renderSidebarDateList();
      });
    });

    // 日期折叠点击
    container.querySelectorAll("[data-fold-date]").forEach((hdr) => {
      hdr.addEventListener("click", (e) => {
        if (e.target.closest("[data-qadd-date]") || e.target.closest("[data-bchk-date]")) return;
        const dt = hdr.dataset.foldDate;
        if (state.expandedDates.has(dt)) state.expandedDates.delete(dt);
        else state.expandedDates.add(dt);
        renderSidebarDateList();
      });
    });

    // 日期旁 "+" 直接往该天新增录音
    container.querySelectorAll("[data-qadd-date]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        switchToUploadView(btn.dataset.qaddDate);
      });
    });

    // 批量勾选整天
    container.querySelectorAll("[data-bchk-date]").forEach((chk) => {
      chk.addEventListener("change", (e) => {
        e.stopPropagation();
        const dt = chk.dataset.bchkDate;
        const dayRecs = filtered.filter((r) => (r.date || "未标日期") === dt);
        dayRecs.forEach((r) => {
          if (chk.checked) state.batchSelectedIds.add(r.id);
          else state.batchSelectedIds.delete(r.id);
        });
        renderSidebarDateList();
      });
    });

    // 批量勾选单条
    container.querySelectorAll("[data-bchk-rid]").forEach((chk) => {
      chk.addEventListener("click", (e) => e.stopPropagation());
      chk.addEventListener("change", () => {
        const rid = Number(chk.dataset.bchkRid);
        if (chk.checked) state.batchSelectedIds.add(rid);
        else state.batchSelectedIds.delete(rid);
        updateSidebarBatchBar();
      });
    });

    // 左栏就地快速改名
    container.querySelectorAll("[data-qren-rid]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const rid = Number(btn.dataset.qrenRid);
        const target = state.recordings.find((x) => x.id === rid);
        if (!target) return;
        const nextTitle = prompt("修改录音标题：", formatDatedTitle(target.title, target.date));
        if (!nextTitle || !nextTitle.trim()) return;
        try {
          const res = await api(`/api/workbench/recordings/${rid}/update`, {
            method: "POST",
            json: { title: nextTitle.trim() },
          });
          if (res.recording) {
            upsertSidebarRecordingMeta(res.recording);
            if (state.currentRec?.id === rid) {
              state.currentRec.title = res.recording.title;
              renderCurrentRecordingHeader();
            }
          }
          toast("标题已更新");
        } catch (err) {
          toast(err.message);
        }
      });
    });

    // 左栏就地快速删除 (−)
    container.querySelectorAll("[data-qdel-rid]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const rid = Number(btn.dataset.qdelRid);
        const target = state.recordings.find((x) => x.id === rid);
        if (!target || !confirm(`确定删除录音「${formatDatedTitle(target.title, target.date)}」吗？`)) return;
        await deleteSingleRecordingById(rid);
      });
    });

    // 点击条目打开（或批量模式下切换勾选）
    container.querySelectorAll(".rec-nav-item").forEach((item) => {
      item.addEventListener("click", (e) => {
        if (e.target.closest(".rec-inline-ops") || e.target.closest(".rec-batch-chk")) return;
        const rid = Number(item.dataset.rid);
        if (state.batchMode) {
          if (state.batchSelectedIds.has(rid)) state.batchSelectedIds.delete(rid);
          else state.batchSelectedIds.add(rid);
          renderSidebarDateList();
          return;
        }
        selectRecording(rid);
      });
    });
  }

  async function deleteSingleRecordingById(delId) {
    try {
      await api(`/api/workbench/recordings/${delId}/delete`, { method: "POST" });
      state.recordings = state.recordings.filter((x) => x.id !== delId);
      state.batchSelectedIds.delete(delId);
      state.libSelectedIds.delete(delId);
      renderSidebarMonthBar();
      if (state.currentRec?.id === delId) {
        state.currentRec = null;
        if (state.viewMode === "recording") {
          if (state.recordings.length) await selectRecording(state.recordings[0].id);
          else switchToUploadView();
        }
      }
      renderSidebarDateList();
      if (state.viewMode === "library") renderLibraryView();
      toast("已删除录音");
    } catch (e) {
      toast(e.message);
    }
  }

  async function executeBatchRecordingsAction(idSet, action, targetDate = "") {
    const ids = Array.from(idSet);
    if (!ids.length) return toast("请先勾选至少 1 条录音");
    if (action === "delete" && !confirm(`确定批量删除选中的 ${ids.length} 条录音及其关联稿件吗？`)) return;
    try {
      const res = await api("/api/workbench/recordings/batch", {
        method: "POST",
        json: { action, recordingIds: ids, targetDate },
      });
      if (action === "delete") {
        const delSet = new Set(res.deletedIds || ids);
        state.recordings = state.recordings.filter((r) => !delSet.has(r.id));
        idSet.clear();
        if (state.currentRec && delSet.has(state.currentRec.id)) {
          state.currentRec = null;
        }
        toast(`已批量删除 ${delSet.size} 条录音`);
      } else if (action === "move_date") {
        const updMap = new Map((res.updated || []).map((u) => [u.id, u]));
        state.recordings.forEach((r) => {
          if (updMap.has(r.id)) {
            r.date = updMap.get(r.id).date;
            r.title = updMap.get(r.id).title;
          }
        });
        state.recordings.sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.id - a.id);
        if (targetDate) {
          state.expandedDates.add(targetDate);
          state.expandedMonths.add(targetDate.slice(0, 7));
        }
        idSet.clear();
        toast(`已将 ${updMap.size} 条录音迁移至 ${targetDate}`);
      }
      renderSidebarMonthBar();
      renderSidebarDateList();
      if (state.viewMode === "library") renderLibraryView();
    } catch (e) {
      toast(e.message);
    }
  }

  // ================= 2B. 全宽总库索引与批量管理视图 (#libraryView) =================

  function switchToLibraryView() {
    state.viewMode = "library";
    $("#teamUsersView").classList.add("hidden");
    $("#uploadView").classList.add("hidden");
    $("#recordingView").classList.add("hidden");
    $("#libraryView").classList.remove("hidden");
    if (!$("#libTargetDateInput").value) $("#libTargetDateInput").value = todayStr();
    renderLibraryView();
    renderSidebarDateList();
  }

  // ================= 2C. 管理员专属：团队用户管理后台 (#teamUsersView) =================

  function genReadablePassword(len = 8) {
    const chars = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let out = "";
    for (let i = 0; i < len; i++) {
      out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out;
  }

  function formatIssuedNoticeText(items) {
    const baseUrl = window.location.origin;
    if (items.length === 1) {
      const it = items[0];
      return [
        "【录音写稿工作台 · 团队账号开通】",
        `登录地址：${baseUrl}`,
        `成员姓名：${it.displayName || it.username}${it.department ? `（${it.department}）` : ""}`,
        `登录账号：${it.username}`,
        `登录密码：${it.password}`,
        "提示：首次登录后可点击左下角「改密」修改为自己的密码。",
      ].join("\n");
    }
    const lines = [
      `【录音写稿工作台 · 批量发放账号清单（共 ${items.length} 人）】`,
      `登录地址：${baseUrl}`,
      "----------------------------------------",
    ];
    items.forEach((it, idx) => {
      lines.push(
        `${idx + 1}. ${it.displayName || it.username}${it.department ? ` [${it.department}]` : ""} ｜ 账号：${it.username} ｜ 初始密码：${it.password}`
      );
    });
    lines.push("----------------------------------------");
    lines.push("提示：每位成员工作区与个人 Skill 独立隔离，登录后可在左下角「改密」自行修改密码。");
    return lines.join("\n");
  }

  function showIssuedCredentialsBanner(items) {
    const box = $("#issuedCredsBox");
    const pre = $("#issuedCredsPre");
    if (!box || !pre || !items.length) return;
    pre.textContent = formatIssuedNoticeText(items);
    box.classList.remove("hidden");
  }

  async function switchToTeamUsersView() {
    if (!state.isAdmin) return toast("仅管理员可进入团队用户管理后台");
    state.viewMode = "team_users";
    $("#uploadView").classList.add("hidden");
    $("#recordingView").classList.add("hidden");
    $("#libraryView").classList.add("hidden");
    $("#teamUsersView").classList.remove("hidden");
    renderSidebarDateList();
    await reloadTeamUsersList();
  }

  async function reloadTeamUsersList() {
    try {
      const res = await api("/api/admin/users");
      state.teamUsers = res.users || [];
      renderTeamUsersView();
    } catch (e) {
      toast(e.message);
    }
  }

  function renderTeamUsersView() {
    const all = state.teamUsers || [];
    const activeCnt = all.filter((u) => (u.status || "active") === "active").length;
    const adminCnt = all.filter((u) => u.role === "admin").length;

    // 按 workspace_id 去重汇总全团队累计录音与成稿
    const seenWs = new Set();
    let teamRecSum = 0;
    let teamDraftSum = 0;
    all.forEach((u) => {
      if (u.workspace_id && !seenWs.has(u.workspace_id)) {
        seenWs.add(u.workspace_id);
        teamRecSum += Number(u.recording_count || 0);
        teamDraftSum += Number(u.draft_count || 0);
      }
    });

    const statsGrid = $("#teamStatsGrid");
    if (statsGrid) {
      statsGrid.innerHTML = `
        <div class="team-stat-card">
          <div class="team-stat-val">${all.length}</div>
          <div class="team-stat-lbl">已发放团队账号</div>
        </div>
        <div class="team-stat-card">
          <div class="team-stat-val" style="color:#157347;">${activeCnt}</div>
          <div class="team-stat-lbl">正常启用中</div>
        </div>
        <div class="team-stat-card">
          <div class="team-stat-val" style="color:var(--violet);">${adminCnt}</div>
          <div class="team-stat-lbl">管理员账号</div>
        </div>
        <div class="team-stat-card">
          <div class="team-stat-val" style="color:var(--blue);">${teamRecSum} / ${teamDraftSum}</div>
          <div class="team-stat-lbl">团队累计录音 / 成稿</div>
        </div>`;
    }

    const q = state.teamSearchQuery.trim().toLowerCase();
    const filtered = all.filter((u) => {
      const st = u.status || "active";
      if (state.teamStatusFilter !== "all" && st !== state.teamStatusFilter) return false;
      if (!q) return true;
      return (
        (u.username || "").toLowerCase().includes(q) ||
        (u.display_name || "").toLowerCase().includes(q) ||
        (u.department || "").toLowerCase().includes(q)
      );
    });

    const tbody = $("#teamUsersTableBody");
    if (!tbody) return;

    tbody.innerHTML = filtered
      .map((u) => {
        const isSelf = u.id === state.userId;
        const isActive = (u.status || "active") === "active";
        const isAdm = u.role === "admin";
        const initial = ((u.display_name || u.username || "-").trim().slice(0, 1) || "-").toUpperCase();
        return `
          <tr>
            <td>
              <div class="tu-user-cell">
                <span class="tu-avatar ${isAdm ? "is-admin" : ""}">${esc(initial)}</span>
                <div>
                  <div style="font-weight:700;color:var(--ink-1);">
                    ${esc(u.display_name || u.username)}
                    ${isSelf ? `<span class="quiet-meta" style="white-space:nowrap;font-weight:500;">（当前登录）</span>` : ""}
                  </div>
                  <div class="tu-uname-sub">@${esc(u.username)}</div>
                </div>
              </div>
            </td>
            <td>
              ${u.department ? `<span class="sm-code-pill">${esc(u.department)}</span>` : `<span class="quiet-meta">—</span>`}
            </td>
            <td>
              <div style="display:flex;flex-direction:column;align-items:flex-start;gap:4px;">
                <span class="${isAdm ? "violet-pill" : "sm-code-pill"}" style="padding:2px 8px;font-size:11px;white-space:nowrap;">
                  ${isAdm ? "管理员" : "团队成员"}
                </span>
                <span class="${isActive ? "status-badge-ok" : "status-badge-off"}" style="white-space:nowrap;">
                  ${isActive ? "启用中" : "已停用"}
                </span>
              </div>
            </td>
            <td class="quiet-meta" style="white-space:nowrap;">
              录音 <strong>${u.recording_count || 0}</strong> · 选题 <strong>${u.topic_count || 0}</strong><br/>
              成稿 <strong>${u.draft_count || 0}</strong> · Skill <strong>${u.skill_count || 0}</strong>
            </td>
            <td class="quiet-meta" style="font-size:11.5px;white-space:nowrap;">
              ${
                u.last_login_at
                  ? `登录：${esc(u.last_login_at.slice(5, 16))}<br/>`
                  : Number(u.active_sessions || 0) > 0
                    ? `<span style="color:#157347;font-weight:600;">当前在线</span><br/>`
                    : `<span style="color:var(--amber-ink);">尚未登录</span><br/>`
              }
              开通：${esc((u.created_at || "").slice(0, 10))}
            </td>
            <td style="text-align:right;white-space:nowrap;">
              <button type="button" class="text-action-btn" data-tu-edit="${u.id}">编辑/重置密码</button>
              ${
                !isSelf
                  ? `<button type="button" class="text-action-btn" data-tu-toggle="${u.id}">
                      ${isActive ? "停用" : "启用"}
                    </button>
                    <button type="button" class="text-danger-btn" style="padding:3px 7px;font-size:12px;" data-tu-del="${u.id}">删除</button>`
                  : ""
              }
            </td>
          </tr>`;
      })
      .join("");

    tbody.querySelectorAll("[data-tu-edit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const u = state.teamUsers.find((x) => x.id === Number(btn.dataset.tuEdit));
        if (!u) return;
        const isSelf = u.id === state.userId;
        $("#editMemberHeading").textContent = `编辑账号：@${u.username}`;
        $("#emUserId").value = u.id;
        $("#emUsernameRaw").value = u.username;
        $("#emDisplayName").value = u.display_name || u.username;
        $("#emDepartment").value = u.department || "";
        $("#emRole").value = u.role || "member";
        $("#emRole").disabled = isSelf;
        $("#emStatus").value = u.status || "active";
        $("#emStatus").disabled = isSelf;
        $("#emResetPw").value = "";
        $("#editMemberModal").classList.remove("hidden");
      });
    });

    tbody.querySelectorAll("[data-tu-toggle]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const u = state.teamUsers.find((x) => x.id === Number(btn.dataset.tuToggle));
        if (!u) return;
        const nextSt = (u.status || "active") === "active" ? "disabled" : "active";
        const msg =
          nextSt === "disabled"
            ? `确定停用「${u.display_name || u.username} (@${u.username})」吗？停用后该成员将被立即登出且无法登录（工作区数据保留）。`
            : `确定重新启用「${u.display_name || u.username} (@${u.username})」吗？`;
        if (!confirm(msg)) return;
        try {
          const res = await api(`/api/admin/users/${u.id}/update`, {
            method: "POST",
            json: { status: nextSt },
          });
          state.teamUsers = res.users || [];
          renderTeamUsersView();
          toast(nextSt === "disabled" ? "已停用该账号" : "已恢复启用该账号");
        } catch (e) {
          toast(e.message);
        }
      });
    });

    tbody.querySelectorAll("[data-tu-del]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const u = state.teamUsers.find((x) => x.id === Number(btn.dataset.tuDel));
        if (!u) return;
        if (!confirm(`确定删除成员账号「${u.display_name || u.username} (@${u.username})」及其独立工作区数据吗？此操作不可恢复。`)) return;
        try {
          const res = await api(`/api/admin/users/${u.id}/delete`, {
            method: "POST",
            json: { wipeWorkspace: true },
          });
          state.teamUsers = res.users || [];
          renderTeamUsersView();
          toast("已删除该成员账号");
        } catch (e) {
          toast(e.message);
        }
      });
    });
  }

  function renderLibraryView() {
    const months = getAvailableMonths();
    const mBar = $("#libMonthPills");
    if (mBar) {
      mBar.innerHTML = [
        `<button type="button" class="month-jump-pill ${state.libMonthFilter === "all" ? "active" : ""}" data-libm="all">全部 (${state.recordings.length})</button>`,
        ...months.map(
          ([ym, cnt]) =>
            `<button type="button" class="month-jump-pill ${state.libMonthFilter === ym ? "active" : ""}" data-libm="${esc(ym)}">${esc(formatMonthLabel(ym))} (${cnt})</button>`
        ),
      ].join("");
      mBar.querySelectorAll("[data-libm]").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.libMonthFilter = btn.dataset.libm;
          renderLibraryView();
        });
      });
    }

    const q = state.libSearchQuery.trim().toLowerCase();
    const matchedSet = q && state.libSearchMatchedIds ? new Set(state.libSearchMatchedIds) : null;
    const rows = state.recordings.filter((r) => {
      if (state.libMonthFilter !== "all" && !(r.date || "").startsWith(state.libMonthFilter)) return false;
      if (!q) return true;
      if (matchedSet && matchedSet.has(r.id)) return true;
      return (
        (r.title || "").toLowerCase().includes(q) ||
        (r.summary || "").toLowerCase().includes(q) ||
        (r.date || "").includes(q)
      );
    });

    const totalTopics = state.recordings.reduce((s, r) => s + (Number(r.topic_count) || 0), 0);
    const totalDrafts = state.recordings.reduce((s, r) => s + (Number(r.draft_count) || 0), 0);
    $("#librarySummaryMeta").textContent = `总库共 ${state.recordings.length} 条录音 · ${totalTopics} 个口播选题 · ${totalDrafts} 篇成稿（当前筛选 ${rows.length} 条）`;

    const bBar = $("#libBatchToolbar");
    bBar.classList.toggle("hidden", state.libSelectedIds.size === 0);
    $("#libSelectedCountLabel").textContent = `已勾选 ${state.libSelectedIds.size} 条录音`;
    $("#chkLibAll").checked = rows.length > 0 && rows.every((r) => state.libSelectedIds.has(r.id));

    const tbody = $("#libTableBody");
    tbody.innerHTML = rows
      .map((r) => {
        const chk = state.libSelectedIds.has(r.id);
        const hit = q ? state.libSearchReasons[String(r.id)] : "";
        return `
          <tr>
            <td><input type="checkbox" class="rec-batch-chk" data-libchk="${r.id}" ${chk ? "checked" : ""} /></td>
            <td class="quiet-meta" style="white-space:nowrap;">${esc(r.date || "-")}</td>
            <td>
              <div class="lib-rec-title-link" data-libopen="${r.id}">${esc(formatDatedTitle(r.title, r.date))}</div>
              ${r.summary ? `<div class="lib-rec-sum">${esc(r.summary)}</div>` : ""}
              ${hit ? `<span class="hit-reason-pill" style="margin-top:4px;display:inline-block;">${esc(hit)}</span>` : ""}
            </td>
            <td class="quiet-meta">
              ${r.duration_label ? `${esc(r.duration_label)}<br/>` : ""}
              ${(r.char_count || 0).toLocaleString()} 字
            </td>
            <td>
              ${r.topic_count > 0 ? `<span class="topic-cnt-pill">${r.topic_count} 个选题</span> ` : `<span class="quiet-meta">0 题</span> `}
              ${r.draft_count > 0 ? `<span class="draft-cnt-pill">${r.draft_count} 稿</span>` : ""}
            </td>
            <td style="text-align:right;white-space:nowrap;">
              <button type="button" class="text-action-btn" data-libopen="${r.id}">写稿</button>
              <button type="button" class="text-action-btn" data-libren="${r.id}">改名</button>
              <button type="button" class="text-danger-btn" style="padding:3px 7px;font-size:12px;" data-libdel="${r.id}">删除</button>
            </td>
          </tr>`;
      })
      .join("");

    tbody.querySelectorAll("[data-libchk]").forEach((el) => {
      el.addEventListener("change", () => {
        const rid = Number(el.dataset.libchk);
        if (el.checked) state.libSelectedIds.add(rid);
        else state.libSelectedIds.delete(rid);
        renderLibraryView();
      });
    });
    tbody.querySelectorAll("[data-libopen]").forEach((el) => {
      el.addEventListener("click", () => selectRecording(Number(el.dataset.libopen)));
    });
    tbody.querySelectorAll("[data-libren]").forEach((el) => {
      el.addEventListener("click", async () => {
        const rid = Number(el.dataset.libren);
        const target = state.recordings.find((x) => x.id === rid);
        if (!target) return;
        const nt = prompt("修改录音标题：", formatDatedTitle(target.title, target.date));
        if (!nt || !nt.trim()) return;
        try {
          const res = await api(`/api/workbench/recordings/${rid}/update`, { method: "POST", json: { title: nt.trim() } });
          if (res.recording) upsertSidebarRecordingMeta(res.recording);
          renderLibraryView();
          toast("标题已更新");
        } catch (err) {
          toast(err.message);
        }
      });
    });
    tbody.querySelectorAll("[data-libdel]").forEach((el) => {
      el.addEventListener("click", async () => {
        const rid = Number(el.dataset.libdel);
        const target = state.recordings.find((x) => x.id === rid);
        if (!target || !confirm(`确定删除「${formatDatedTitle(target.title, target.date)}」吗？`)) return;
        await deleteSingleRecordingById(rid);
      });
    });

    $("#chkLibAll").onchange = () => {
      const checkAll = $("#chkLibAll").checked;
      rows.forEach((r) => {
        if (checkAll) state.libSelectedIds.add(r.id);
        else state.libSelectedIds.delete(r.id);
      });
      renderLibraryView();
    };
  }

  function upsertSidebarRecordingMeta(rec, draftCountOverride = null, topicCountOverride = null) {
    const idx = state.recordings.findIndex((x) => x.id === rec.id);
    const prevCnt = idx !== -1 ? state.recordings[idx].draft_count : 0;
    const prevTpCnt = idx !== -1 ? state.recordings[idx].topic_count : 0;
    const merged = Object.assign({}, idx !== -1 ? state.recordings[idx] : {}, rec, {
      draft_count: draftCountOverride !== null ? draftCountOverride : (rec.draft_count ?? prevCnt ?? 0),
      topic_count: topicCountOverride !== null ? topicCountOverride : (rec.topic_count ?? prevTpCnt ?? 0),
    });
    if (idx !== -1) state.recordings.splice(idx, 1, merged);
    else state.recordings.unshift(merged);
    state.recordings.sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.id - a.id);
    if (merged.date) {
      state.expandedDates.add(merged.date);
      state.expandedMonths.add(merged.date.slice(0, 7));
    }
    renderSidebarMonthBar();
    renderSidebarDateList();
  }

  // ================= 3. 新建稿件或上传录音 -> 转文字 -> 总结与自动重命名 =================

  function setIntakeSubMode(mode) {
    const isMs = mode === "manuscript";
    const isPaste = mode === "paste";
    const isAudio = !isMs && !isPaste;
    if (isMs || isAudio) state.lastIntakeMode = isMs ? "manuscript" : "audio";

    $("#manuscriptIntakePane")?.classList.toggle("hidden", !isMs);
    $("#audioIntakePane")?.classList.toggle("hidden", !isAudio);
    $("#pasteIntakePane")?.classList.toggle("hidden", !isPaste);

    $$("#intakePrimaryModeBar .seg-pill").forEach((btn) => {
      const m = btn.dataset.imode;
      btn.classList.toggle("active", isMs ? m === "manuscript" : m === "audio");
    });

    if (isMs) {
      $("#intakeHeading").textContent = "新建稿件";
      $("#intakeSubhead").textContent =
        "无需录音，输入选题想法、参考文案或草稿，归入左侧日期并结合你的语气 Skill 生成逐字稿";
      setTimeout(() => $("#newMsTitleInput")?.focus(), 30);
    } else if (isPaste) {
      $("#intakeHeading").textContent = "粘贴长文字记录";
      $("#intakeSubhead").textContent = "粘贴会议或语音长文字稿，自动提炼会议要点、口播选题并生成标题归档";
      setTimeout(() => $("#newPasteTextInput")?.focus(), 30);
    } else {
      $("#intakeHeading").textContent = "上传录音";
      $("#intakeSubhead").textContent = "选好音频文件后自动转文字、提炼要点并生成标题归入左侧日期";
    }
  }

  function switchToUploadView(prefillDate = "", forceMode = "") {
    state.viewMode = "upload";
    $("#newRecDate").value = prefillDate && /^\d{4}-\d{2}-\d{2}$/.test(prefillDate) ? prefillDate : todayStr();
    setIntakeSubMode(forceMode || state.lastIntakeMode || "manuscript");
    $("#teamUsersView").classList.add("hidden");
    $("#libraryView").classList.add("hidden");
    $("#uploadView").classList.remove("hidden");
    $("#recordingView").classList.add("hidden");
    $("#btnCancelUploadView").classList.toggle("hidden", !state.currentRec);
    renderSidebarDateList();
  }

  async function handleCreateManuscript({ saveAsDraft = false } = {}) {
    const title = ($("#newMsTitleInput")?.value || "").trim();
    const content = ($("#newMsContentInput")?.value || "").trim();
    if (!title && !content) {
      toast("请填写选题标题，或输入想法 / 参考素材内容");
      $("#newMsTitleInput")?.focus();
      return;
    }
    if (saveAsDraft && countChars(content || title) < 8) {
      toast("直接存为逐字稿时，请在下方文本框输入完整的稿件内容");
      $("#newMsContentInput")?.focus();
      return;
    }

    const btnMain = $("#btnMsCreateAndWrite");
    const btnSub = $("#btnMsSaveAsDraft");
    btnMain.disabled = true;
    btnSub.disabled = true;
    try {
      const res = await api("/api/workbench/recordings/create-manuscript", {
        method: "POST",
        json: {
          date: $("#newRecDate").value || todayStr(),
          title,
          content,
          duty: state.newMsDuty || "流量",
          saveAsDraft,
        },
      });
      const rec = res.recording;
      upsertSidebarRecordingMeta(rec, saveAsDraft ? 1 : 0, 1);
      $("#newMsTitleInput").value = "";
      $("#newMsContentInput").value = "";
      await selectRecording(rec.id);
      if (saveAsDraft) {
        toast("已保存为逐字稿并归入左侧日期");
        $("#draftSectionBox")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      } else {
        toast("已创建稿件选题，请选择语气 Skill 一键生成逐字稿");
        document.querySelector(".tone-studio-dock")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    } catch (e) {
      toast(e.message);
    } finally {
      btnMain.disabled = false;
      btnSub.disabled = false;
    }
  }

  async function handleNewAudioFiles(fileList) {
    if (!fileList || !fileList.length) return;
    const filesArr = Array.from(fileList);
    const bar = $("#uploadProgressBar");
    const barTxt = $("#uploadProgressText");
    bar.classList.remove("hidden");
    barTxt.textContent = `正在将 ${filesArr.length} 条录音转化为文字…`;

    const fd = new FormData();
    fd.append("date", $("#newRecDate").value || todayStr());
    for (const f of filesArr) fd.append("files", f);

    try {
      const trRes = await api("/api/workbench/recordings/transcribe", { method: "POST", body: fd });
      const createdList = trRes.created || [];
      if (!createdList.length) throw new Error("未收到转写结果");

      for (const rec of createdList) upsertSidebarRecordingMeta(rec, 0);

      let firstFinishedId = createdList[0].id;
      for (let i = 0; i < createdList.length; i++) {
        const rec = createdList[i];
        barTxt.textContent = `正在提炼会议要点与自媒体口播选题（${i + 1}/${createdList.length}）…`;
        const sumRes = await api(`/api/workbench/recordings/${rec.id}/summarize`, {
          method: "POST",
          json: { keepManualTitle: false, autoMineTopics: true },
        });
        if (sumRes.recording) {
          upsertSidebarRecordingMeta(sumRes.recording, 0);
          if (i === 0) firstFinishedId = sumRes.recording.id;
        }
      }

      bar.classList.add("hidden");
      await selectRecording(firstFinishedId);
    } catch (e) {
      bar.classList.add("hidden");
      toast(e.message);
    }
  }

  async function handleCreateFromPastedText() {
    const raw = $("#newPasteTextInput").value.trim();
    if (countChars(raw) < 15) {
      toast("请输入至少 15 字的文字内容");
      $("#newPasteTextInput").focus();
      return;
    }
    const bar = $("#uploadProgressBar");
    const barTxt = $("#uploadProgressText");
    const btn = $("#btnCreateFromPaste");
    btn.disabled = true;
    bar.classList.remove("hidden");
    barTxt.textContent = "正在总结并自动重命名标题…";

    try {
      const cr = await api("/api/workbench/recordings/create-text", {
        method: "POST",
        json: {
          date: $("#newRecDate").value || todayStr(),
          transcript: raw,
          origFilename: "文字录入",
        },
      });
      const rec = cr.recording;
      upsertSidebarRecordingMeta(rec, 0);

      const sumRes = await api(`/api/workbench/recordings/${rec.id}/summarize`, {
        method: "POST",
        json: { keepManualTitle: false },
      });
      $("#newPasteTextInput").value = "";
      bar.classList.add("hidden");
      if (sumRes.recording) upsertSidebarRecordingMeta(sumRes.recording, 0);
      await selectRecording(rec.id);
    } catch (e) {
      bar.classList.add("hidden");
      toast(e.message);
    } finally {
      btn.disabled = false;
    }
  }

  // ================= 4. 单条录音工作台 =================

  async function selectRecording(recId) {
    try {
      const data = await api(`/api/workbench/recordings/${recId}`);
      state.viewMode = "recording";
      state.currentRec = data.recording;
      if (state.currentRec?.date) {
        state.expandedDates.add(state.currentRec.date);
        state.expandedMonths.add(state.currentRec.date.slice(0, 7));
      }
      state.smTopics = data.topics || [];
      state.topicDutyFilter = "all";
      state.selectedTopicIds = state.smTopics.length ? [state.smTopics[0].id] : [];
      state.recDrafts = data.drafts || [];
      state.activeDraftId = state.recDrafts[0]?.id || null;

      if (state.defaultSkillId) {
        state.activeGenSkillId = state.defaultSkillId;
      }

      const kps = Array.isArray(state.currentRec.keypoints) ? state.currentRec.keypoints : [];
      state.keypoints = kps.map((k, idx) => ({
        id: k.id || `kp_${idx + 1}`,
        title: k.title || "",
        detail: k.detail || "",
        checked: true,
      }));

      $("#teamUsersView").classList.add("hidden");
      $("#libraryView").classList.add("hidden");
      $("#uploadView").classList.add("hidden");
      $("#recordingView").classList.remove("hidden");

      renderCurrentRecordingHeader();
      renderObjectiveBoxes();
      renderSelfMediaTopics();
      renderToneSkillsBar();
      renderDraftsPanel();
      renderSidebarDateList();
    } catch (e) {
      toast(e.message);
    }
  }

  function autoFitTextarea(el) {
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }

  function renderCurrentRecordingHeader() {
    const r = state.currentRec;
    if (!r) return;
    $("#recDateInput").value = r.date || todayStr();
    const titleEl = $("#recTitleInput");
    titleEl.value = formatDatedTitle(r.title, r.date);
    autoFitTextarea(titleEl);
    $("#recOrigFileBadge").textContent = r.orig_filename ? r.orig_filename : "";
    const durPart = r.duration_label ? `${r.duration_label} · ` : "";
    $("#recStatsBadge").textContent = `${durPart}${(r.char_count || 0).toLocaleString()} 字`;

    const playerWrap = $("#audioPlayerWrap");
    const audioEl = $("#recAudioPlayer");
    if (r.has_audio) {
      playerWrap.classList.remove("hidden");
      audioEl.src = `/api/workbench/recordings/${r.id}/audio?token=${encodeURIComponent(state.token)}`;
    } else {
      audioEl.pause();
      audioEl.removeAttribute("src");
      playerWrap.classList.add("hidden");
    }
  }

  function renderObjectiveBoxes() {
    const r = state.currentRec;
    if (!r) return;
    const isMs = r.source_type === "manuscript" || r.orig_filename === "直接建稿";
    const leftHdr = $("#leftPaneHeading");
    if (leftHdr) leftHdr.textContent = isMs ? "原始素材 / 想法" : "录音转文字";
    $("#recTranscriptInput").placeholder = isMs ? "记录你的原始想法、命题素材或参考文案…" : "录音转写文字…";
    $("#recTranscriptInput").value = r.raw_transcript || "";
    $("#trCharBadge").textContent = `${(r.char_count || countChars(r.raw_transcript)).toLocaleString()} 字`;
    const sumEl = $("#recSummaryInput");
    sumEl.value = r.summary || "";
    autoFitTextarea(sumEl);
    renderKeypointsList();
  }

  function renderKeypointsList() {
    const box = $("#keypointsContainer");
    const total = state.keypoints.length;
    const checkedCnt = state.keypoints.filter((k) => k.checked).length;
    $("#kpCountBadge").textContent = `${total} 条要点`;
    $("#kpSelectedLabel").textContent = `已选 ${checkedCnt} / ${total}`;
    $("#btnToggleAllKps").textContent = checkedCnt === total && total > 1 ? "只选首条" : "全选";

    if (!total) {
      box.innerHTML = `<div class="draft-collapsed-hint">暂无提炼要点</div>`;
      return;
    }

    box.innerHTML = state.keypoints
      .map(
        (kp, i) => `
        <div class="kp-item ${kp.checked ? "checked" : ""}" data-kpid="${esc(kp.id)}">
          <input type="checkbox" ${kp.checked ? "checked" : ""} aria-label="要点 ${i + 1}" />
          <div class="kp-content">
            <div class="kp-title"><span class="kp-num-badge">${i + 1}</span>${esc(kp.title)}</div>
            ${kp.detail ? `<div class="kp-detail">${esc(kp.detail)}</div>` : ""}
          </div>
          <button type="button" class="kp-remove" data-del-kp="${esc(kp.id)}" aria-label="移除要点" title="移除">✕</button>
        </div>`
      )
      .join("");

    box.querySelectorAll(".kp-item").forEach((row) => {
      row.addEventListener("click", (e) => {
        if (e.target.closest("[data-del-kp]")) return;
        const item = state.keypoints.find((x) => x.id === row.dataset.kpid);
        if (item) {
          item.checked = !item.checked;
          renderKeypointsList();
        }
      });
    });

    box.querySelectorAll("[data-del-kp]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        state.keypoints = state.keypoints.filter((x) => x.id !== btn.dataset.delKp);
        renderKeypointsList();
        await saveRecordingFields({ keypoints: state.keypoints });
      });
    });
  }

  async function saveRecordingFields(patch, quiet = true) {
    if (!state.currentRec) return;
    try {
      const res = await api(`/api/workbench/recordings/${state.currentRec.id}/update`, {
        method: "POST",
        json: patch,
      });
      if (res.recording) {
        state.currentRec = Object.assign({}, state.currentRec, res.recording);
        upsertSidebarRecordingMeta(state.currentRec);
        renderCurrentRecordingHeader();
        if (!quiet) toast("已保存");
      }
    } catch (e) {
      toast(e.message);
    }
  }

  async function runAiAutoRename() {
    if (!state.currentRec) return;
    const btn = $("#btnAiAutoRename");
    btn.disabled = true;
    try {
      const res = await api(`/api/workbench/recordings/${state.currentRec.id}/auto-rename`, { method: "POST" });
      if (res.recording) {
        state.currentRec = Object.assign({}, state.currentRec, res.recording);
        upsertSidebarRecordingMeta(state.currentRec);
        renderCurrentRecordingHeader();
        toast("已更新标题");
      }
    } catch (e) {
      toast(e.message);
    } finally {
      btn.disabled = false;
    }
  }

  async function runResummarizeCurrent() {
    if (!state.currentRec) return;
    const raw = $("#recTranscriptInput").value.trim();
    if (countChars(raw) < 15) return toast("原文过短");
    const btn = $("#btnResummarize");
    btn.disabled = true;
    try {
      const res = await api(`/api/workbench/recordings/${state.currentRec.id}/summarize`, {
        method: "POST",
        json: { transcript: raw, keepManualTitle: false, autoMineTopics: true },
      });
      if (res.recording) {
        state.currentRec = res.recording;
        state.smTopics = res.topics || state.smTopics;
        state.selectedTopicIds = state.smTopics.length ? [state.smTopics[0].id] : [];
        state.keypoints = (res.recording.keypoints || []).map((k, i) => ({
          id: k.id || `kp_${i + 1}`,
          title: k.title || "",
          detail: k.detail || "",
          checked: true,
        }));
        upsertSidebarRecordingMeta(state.currentRec, null, state.smTopics.length);
        renderCurrentRecordingHeader();
        renderObjectiveBoxes();
        renderSelfMediaTopics();
        toast("已重新提炼会议要点与口播选题");
      }
    } catch (e) {
      toast(e.message);
    } finally {
      btn.disabled = false;
    }
  }

  // ================= 4B. 自媒体口播选题池（流量蓝框 / 人设紫框 / 变现琥珀金框 · 支持多选出稿） =================

  function resolveTopicDutyMeta(dutyRaw) {
    const d = String(dutyRaw || "").trim();
    if (d.includes("变现")) return { key: "变现", cls: "duty-monetize", chipCls: "chip-monetize" };
    if (d.includes("人设")) return { key: "人设", cls: "duty-persona", chipCls: "chip-persona" };
    return { key: "流量", cls: "duty-traffic", chipCls: "chip-traffic" };
  }

  function getSelectedTopics() {
    const idSet = new Set(state.selectedTopicIds);
    return state.smTopics.filter((t) => idSet.has(t.id));
  }

  function renderTopicsDutyFilterBar() {
    const bar = $("#topicsDutyFilterBar");
    if (!bar) return;
    if (!state.smTopics.length) {
      bar.innerHTML = "";
      return;
    }
    const counts = { 流量: 0, 人设: 0, 变现: 0 };
    state.smTopics.forEach((t) => {
      const m = resolveTopicDutyMeta(t.duty);
      counts[m.key] = (counts[m.key] || 0) + 1;
    });

    const items = [
      { key: "all", label: `全部 ${state.smTopics.length}`, dot: false },
      { key: "流量", label: `流量 ${counts["流量"]}`, dot: true },
      { key: "人设", label: `人设 ${counts["人设"]}`, dot: true },
      { key: "变现", label: `变现 ${counts["变现"]}`, dot: true },
    ];
    bar.innerHTML = items
      .map(
        (it) => `
        <button type="button" class="duty-filter-pill ${state.topicDutyFilter === it.key ? "active" : ""}" data-dfilter="${esc(it.key)}">
          ${it.dot ? `<span class="duty-dot" aria-hidden="true"></span>` : ""}
          <span>${esc(it.label)}</span>
        </button>`
      )
      .join("");

    bar.querySelectorAll("[data-dfilter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.topicDutyFilter = btn.dataset.dfilter;
        renderSelfMediaTopics();
      });
    });
  }

  function renderSelectedTopicAnchor() {
    const bar = $("#selectedTopicAnchorBar");
    const selList = getSelectedTopics();
    updateGenerateButtonLabel();

    if (!selList.length) {
      bar.innerHTML = `<span class="quiet-meta">尚未勾选口播选题（可在上方点选 1 个或多个选题出稿）</span>`;
      return;
    }

    if (selList.length === 1) {
      const tp = selList[0];
      const dm = resolveTopicDutyMeta(tp.duty);
      bar.innerHTML = `
        <div class="anchor-topics-wrap">
          <span class="anchor-topic-chip ${dm.chipCls}">${esc(tp.code || "选题")} · ${esc(dm.key)}</span>
          <strong>${esc(tp.title)}</strong>
          ${tp.hook_3s ? `<span class="quiet-meta">｜ 钩子：${esc(tp.hook_3s)}</span>` : ""}
        </div>`;
      return;
    }

    const chipsHtml = selList
      .map((tp) => {
        const dm = resolveTopicDutyMeta(tp.duty);
        return `<span class="anchor-topic-chip ${dm.chipCls}" title="${esc(tp.title)}">${esc(tp.code || "选题")} · ${esc(tp.title.slice(0, 16))}${tp.title.length > 16 ? "…" : ""}</span>`;
      })
      .join("");

    bar.innerHTML = `
      <div class="anchor-topics-wrap">
        <strong style="font-size:12.5px;white-space:nowrap;">已选 ${selList.length} 题：</strong>
        ${chipsHtml}
      </div>
      <div class="segmented-capsule" role="radiogroup" aria-label="多选题出稿方式">
        <button type="button" class="seg-pill ${state.multiTopicMode === "separate" ? "active" : ""}" data-mtmode="separate">逐题独立出稿 (${selList.length}篇)</button>
        <button type="button" class="seg-pill ${state.multiTopicMode === "merge" ? "active" : ""}" data-mtmode="merge">多题合写一篇</button>
      </div>`;

    bar.querySelectorAll("[data-mtmode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.multiTopicMode = btn.dataset.mtmode === "merge" ? "merge" : "separate";
        renderSelectedTopicAnchor();
      });
    });
  }

  function renderSelfMediaTopics() {
    const grid = $("#topicsCardsGrid");
    const validIds = new Set(state.smTopics.map((t) => t.id));
    state.selectedTopicIds = state.selectedTopicIds.filter((id) => validIds.has(id));
    if (!state.selectedTopicIds.length && state.smTopics.length) {
      state.selectedTopicIds = [state.smTopics[0].id];
    }

    $("#topicsCountPill").textContent = `${state.smTopics.length} 个选题 · 已选 ${state.selectedTopicIds.length}`;
    renderTopicsDutyFilterBar();

    if (!state.smTopics.length) {
      grid.innerHTML = `
        <div class="skill-empty-state">
          <div>暂未提炼自媒体口播选题 —— 点击右上角「重新提炼选题」或上方「按勾选要点提炼选题 ↓」，即可从会议要点生成带标题、3 秒钩子与金句的口播选题卡</div>
        </div>`;
      renderSelectedTopicAnchor();
      return;
    }

    const visibleTopics = state.smTopics.filter((t) => {
      if (state.topicDutyFilter === "all") return true;
      return resolveTopicDutyMeta(t.duty).key === state.topicDutyFilter;
    });

    const allVisSelected = visibleTopics.length > 0 && visibleTopics.every((t) => state.selectedTopicIds.includes(t.id));
    const selAllBtn = $("#btnToggleSelectAllTopics");
    if (selAllBtn) {
      selAllBtn.textContent = allVisSelected && visibleTopics.length > 1 ? "只选首题" : "全选本组";
    }

    if (!visibleTopics.length) {
      grid.innerHTML = `<div class="skill-empty-state"><div>当前分类下暂无选题，可切换上方分类或点击「+ 手动加选题」</div></div>`;
      renderSelectedTopicAnchor();
      return;
    }

    grid.innerHTML = visibleTopics
      .map((t, idx) => {
        const isSel = state.selectedTopicIds.includes(t.id);
        const codeLabel = t.code || `选题 ${String(idx + 1).padStart(2, "0")}`;
        const dm = resolveTopicDutyMeta(t.duty);
        return `
          <article class="sm-topic-card ${dm.cls} ${isSel ? "selected" : ""}" data-tid="${t.id}">
            <div class="sm-topic-top">
              <div class="sm-topic-badges">
                <span class="sm-check-indicator" aria-hidden="true">
                  ${
                    isSel
                      ? `<svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.2 6.2l2.5 2.5 5.1-5.3"/></svg>`
                      : ""
                  }
                </span>
                <span class="sm-code-pill">${esc(codeLabel)}</span>
                <span class="sm-duty-pill">${esc(dm.key)}</span>
              </div>
              <div class="sm-topic-right">
                <span class="sm-pick-badge">${isSel ? "已勾选" : "勾选"}</span>
                <button type="button" class="kp-remove" data-del-tid="${t.id}" title="移除选题">✕</button>
              </div>
            </div>

            <h4 class="sm-topic-title">${esc(t.title)}</h4>

            ${
              t.hook_3s
                ? `<div class="sm-hook-box"><span class="sm-hook-label">3 秒钩子</span>${esc(t.hook_3s)}</div>`
                : ""
            }
            ${
              t.golden_quote
                ? `<div class="sm-quote-box"><span class="sm-quote-tag">金句</span>${esc(t.golden_quote)}</div>`
                : ""
            }
            ${t.angle ? `<div class="sm-angle-text">${esc(t.angle)}</div>` : ""}
          </article>`;
      })
      .join("");

    grid.querySelectorAll(".sm-topic-card").forEach((card) => {
      card.addEventListener("click", (e) => {
        if (e.target.closest("[data-del-tid]")) return;
        const tid = Number(card.dataset.tid);
        const exIdx = state.selectedTopicIds.indexOf(tid);
        if (exIdx !== -1) {
          if (state.selectedTopicIds.length === 1) {
            toast("请至少保留勾选 1 个口播选题（可直接勾选其他选题多选）");
            return;
          }
          state.selectedTopicIds.splice(exIdx, 1);
        } else {
          state.selectedTopicIds.push(tid);
        }
        renderSelfMediaTopics();
      });
    });

    grid.querySelectorAll("[data-del-tid]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const tid = Number(btn.dataset.delTid);
        try {
          await api(`/api/workbench/topics/${tid}/delete`, { method: "POST" });
          state.smTopics = state.smTopics.filter((x) => x.id !== tid);
          state.selectedTopicIds = state.selectedTopicIds.filter((id) => id !== tid);
          if (!state.selectedTopicIds.length && state.smTopics[0]) {
            state.selectedTopicIds = [state.smTopics[0].id];
          }
          if (state.currentRec) {
            upsertSidebarRecordingMeta(state.currentRec, null, state.smTopics.length);
          }
          renderSelfMediaTopics();
        } catch (err) {
          toast(err.message);
        }
      });
    });

    renderSelectedTopicAnchor();
  }

  async function runMineTopics({ fromCheckedOnly = false } = {}) {
    if (!state.currentRec) return;
    const checkedKps = state.keypoints.filter((k) => k.checked);
    if (fromCheckedOnly && !checkedKps.length) {
      return toast("请先勾选至少 1 条会议要点");
    }

    const bar = $("#topicsMiningBar");
    bar.classList.remove("hidden");
    $("#btnRemineAllTopics").disabled = true;
    $("#btnMineFromCheckedKps").disabled = true;
    $("#topicsSectionBox").scrollIntoView({ behavior: "smooth", block: "nearest" });

    try {
      const replaceExisting = !fromCheckedOnly || state.smTopics.length === 0;
      const res = await api(`/api/workbench/recordings/${state.currentRec.id}/mine-topics`, {
        method: "POST",
        json: {
          focusKeypoints: fromCheckedOnly ? checkedKps : null,
          replaceExisting,
        },
      });
      const prevLen = state.smTopics.length;
      state.smTopics = res.topics || [];
      if (state.smTopics.length) {
        state.selectedTopicIds = replaceExisting
          ? [state.smTopics[0].id]
          : [state.smTopics[prevLen]?.id || state.smTopics[state.smTopics.length - 1].id];
      }
      if (state.currentRec) upsertSidebarRecordingMeta(state.currentRec, null, state.smTopics.length);
      renderSelfMediaTopics();
      toast(`已提炼 ${state.smTopics.length} 个自媒体口播选题`);
    } catch (e) {
      toast(e.message);
    } finally {
      bar.classList.add("hidden");
      $("#btnRemineAllTopics").disabled = false;
      $("#btnMineFromCheckedKps").disabled = false;
    }
  }

  async function saveCustomTopic() {
    if (!state.currentRec) return;
    const title = $("#customTopicTitle").value.trim();
    if (!title) return toast("请填写口播标题");
    try {
      const res = await api(`/api/workbench/recordings/${state.currentRec.id}/custom-topic`, {
        method: "POST",
        json: {
          title,
          duty: $("#customTopicDuty").value || "流量",
          hook_3s: $("#customTopicHook").value.trim(),
          golden_quote: $("#customTopicQuote").value.trim(),
          angle: $("#customTopicAngle").value.trim(),
        },
      });
      state.smTopics = res.topics || [];
      const newest = state.smTopics[state.smTopics.length - 1];
      if (newest && !state.selectedTopicIds.includes(newest.id)) {
        state.selectedTopicIds.push(newest.id);
      }
      $("#customTopicTitle").value = "";
      $("#customTopicHook").value = "";
      $("#customTopicQuote").value = "";
      $("#customTopicAngle").value = "";
      $("#customTopicDrawer").classList.add("hidden");
      if (state.currentRec) upsertSidebarRecordingMeta(state.currentRec, null, state.smTopics.length);
      renderSelfMediaTopics();
      toast("已添加口播选题");
    } catch (e) {
      toast(e.message);
    }
  }

  // ================= 5. 个人语气 Skill 创作坞 =================

  function renderToneSkillsBar() {
    const grid = $("#toneSkillsBar");
    const activeSk = state.toneSkills.find((g) => g.id === state.activeGenSkillId);

    if (!state.toneSkills.length) {
      $("#currentGenSkillBadge").textContent = "";
      grid.innerHTML = `
        <div class="skill-empty-state">
          <svg viewBox="0 0 36 36" width="34" height="34" fill="none" stroke="#5E5CE6" stroke-width="1.8" stroke-linecap="round">
            <rect x="6" y="7" width="24" height="22" rx="6" />
            <path d="M12 15h12M12 21h8" />
          </svg>
          <div>还没有添加你的个人语气 Skill —— 点击右上角「上传 .md/.txt」或「+ 新建 Skill」即可创建专属语气</div>
        </div>`;
      return;
    }

    $("#currentGenSkillBadge").textContent = activeSk ? activeSk.name : "";

    const ordered = [...state.toneSkills].sort((a, b) => {
      if (a.id === state.defaultSkillId) return -1;
      if (b.id === state.defaultSkillId) return 1;
      return b.id - a.id;
    });

    grid.innerHTML = ordered
      .map((g) => {
        const isSel = g.id === state.activeGenSkillId;
        const isDef = g.id === state.defaultSkillId;
        return `
          <div class="skill-card ${isSel ? "selected" : ""}" data-gen-sid="${g.id}">
            <div>
              <div class="skill-card-top">
                <span class="skill-tag ${isDef ? "my-default" : ""}">${isDef ? "默认语气" : "我的 Skill"}</span>
                <span class="skill-sel-text">${isSel ? "✓ 已选" : "选用"}</span>
              </div>
              <div class="skill-card-name">${esc(g.name)}</div>
              <div class="skill-card-desc">${esc(String(g.tagline || g.tone_keywords || "").replace(/\*\*/g, ""))}</div>
            </div>
            <div class="skill-card-foot">
              ${!isDef ? `<button type="button" class="skill-edit-btn" data-setdef-sid="${g.id}">设为默认</button>` : ""}
              <button type="button" class="skill-edit-btn" data-edit-sid="${g.id}">编辑</button>
            </div>
          </div>`;
      })
      .join("");

    grid.querySelectorAll("[data-gen-sid]").forEach((card) => {
      card.addEventListener("click", (e) => {
        if (e.target.closest("[data-edit-sid]") || e.target.closest("[data-setdef-sid]")) return;
        state.activeGenSkillId = Number(card.dataset.genSid);
        renderToneSkillsBar();
      });
    });

    grid.querySelectorAll("[data-setdef-sid]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const sid = Number(btn.dataset.setdefSid);
        state.activeGenSkillId = sid;
        setMyDefaultSkill(sid);
      });
    });

    grid.querySelectorAll("[data-edit-sid]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const sk = state.toneSkills.find((x) => x.id === Number(btn.dataset.editSid));
        if (sk) openSkillEditorDrawer(sk);
      });
    });
  }

  function openSkillEditorDrawer(skill = null) {
    const dr = $("#skillEditorDrawer");
    dr.classList.remove("hidden");
    if (skill) {
      $("#skillEditorHeading").textContent = `编辑：${skill.name}`;
      $("#editSkillId").value = skill.id;
      $("#editSkillName").value = skill.name || "";
      $("#editSkillTagline").value = skill.tagline || "";
      $("#editSkillContent").value = skill.content_md || "";
      $("#btnDeleteSkill").classList.remove("hidden");
    } else {
      $("#skillEditorHeading").textContent = "新建语气 Skill";
      $("#editSkillId").value = "";
      $("#editSkillName").value = "";
      $("#editSkillTagline").value = "";
      $("#editSkillContent").value = "";
      $("#btnDeleteSkill").classList.add("hidden");
    }
    $("#editSkillName").focus();
  }

  async function uploadSkillFiles(fileList) {
    if (!fileList || !fileList.length) return;
    const fd = new FormData();
    for (const f of fileList) fd.append("files", f);
    fd.append("uploadMode", "direct");
    fd.append("shareGlobal", "false");

    try {
      const res = await api("/api/genes/upload", { method: "POST", body: fd });
      state.toneSkills = res.genes || [];
      const newId = res.created?.[0]?.id;
      if (newId) {
        state.activeGenSkillId = newId;
        if (!state.defaultSkillId) setMyDefaultSkill(newId);
      }
      renderProfileFooter();
      renderToneSkillsBar();
      toast("已导入语气 Skill");
    } catch (e) {
      toast(e.message);
    }
  }

  async function saveSkillFromDrawer() {
    const name = $("#editSkillName").value.trim();
    const content = $("#editSkillContent").value.trim();
    if (!name || !content) return toast("请填写名称和规则内容");
    const idVal = $("#editSkillId").value ? Number($("#editSkillId").value) : null;
    try {
      const res = await api("/api/genes/save", {
        method: "POST",
        json: {
          id: idVal,
          name,
          category: "persona",
          tagline: $("#editSkillTagline").value.trim(),
          content_md: content,
          is_shared: false,
        },
      });
      state.toneSkills = res.genes || [];
      state.activeGenSkillId = res.savedGeneId;
      if ($("#chkSetAsMyDefault").checked || !state.defaultSkillId) {
        setMyDefaultSkill(res.savedGeneId);
      } else {
        renderToneSkillsBar();
      }
      $("#skillEditorDrawer").classList.add("hidden");
      toast("已保存语气 Skill");
    } catch (e) {
      toast(e.message);
    }
  }

  async function distillSkillFromDrawer() {
    const content = $("#editSkillContent").value.trim();
    if (content.length < 20) return toast("请输入至少 20 字样稿或说明");
    const btn = $("#btnDistillSkill");
    btn.disabled = true;
    btn.textContent = "提炼中…";
    try {
      const res = await api("/api/genes/distill", {
        method: "POST",
        json: {
          name: $("#editSkillName").value.trim(),
          category: "persona",
          samplesOrBrief: content,
          shareGlobal: false,
        },
      });
      state.toneSkills = res.genes || [];
      state.activeGenSkillId = res.newGeneId;
      if ($("#chkSetAsMyDefault").checked || !state.defaultSkillId) {
        setMyDefaultSkill(res.newGeneId);
      } else {
        renderToneSkillsBar();
      }
      $("#skillEditorDrawer").classList.add("hidden");
      toast("已提炼保存语气 Skill");
    } catch (e) {
      toast(e.message);
    } finally {
      btn.disabled = false;
      btn.textContent = "从样稿提炼";
    }
  }

  // ================= 6. 生成与切换逐字稿（按需展开结果面） =================

  function getActiveDraft() {
    return state.recDrafts.find((d) => d.id === state.activeDraftId) || null;
  }

  function renderDraftsPanel() {
    const sheet = $("#draftSectionBox");
    const emptyHint = $("#draftEmptyHint");
    const tabsBar = $("#draftTabsBar");
    const delBtn = $("#btnDeleteCurrentDraft");
    const delSep = $("#delDraftSep");
    const active = getActiveDraft();

    if (!state.recDrafts.length && !state.isStreaming) {
      sheet.classList.add("hidden");
      emptyHint.classList.remove("hidden");
      tabsBar.innerHTML = "";
      $("#draftEditorBody").value = "";
      return;
    }

    emptyHint.classList.add("hidden");
    sheet.classList.remove("hidden");

    const hasSaved = state.recDrafts.length > 0;
    delBtn.classList.toggle("hidden", !hasSaved);
    delSep.classList.toggle("hidden", !hasSaved);

    tabsBar.innerHTML = state.recDrafts
      .map((d) => {
        const isAct = d.id === state.activeDraftId;
        const linkedTp = d.topic_id ? state.smTopics.find((t) => t.id === d.topic_id) : null;
        const parts = [];
        if (linkedTp) parts.push(linkedTp.code || "选题");
        parts.push(d.gene_label || "默认成稿");
        if (d.length_label) parts.push(d.length_label);
        if (d.engine_label) parts.push(d.engine_label);
        return `
          <button type="button" class="draft-tab-btn ${isAct ? "active" : ""}" data-did="${d.id}">
            <span>${esc(parts.join(" · "))}</span>
            <span class="draft-tab-sub">${d.char_count || countChars(d.body_text)} 字</span>
          </button>`;
      })
      .join("");

    tabsBar.querySelectorAll(".draft-tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeDraftId = Number(btn.dataset.did);
        renderDraftsPanel();
      });
    });

    if (active && !state.isStreaming) {
      $("#draftEditorBody").value = active.body_text || "";
      const pillParts = [active.gene_label, active.length_label, active.engine_label].filter(Boolean);
      $("#activeDraftSkillPill").textContent = pillParts.join(" · ");
      updateDraftStatsDisplay();
    }
  }

  function updateDraftStatsDisplay() {
    const n = countChars($("#draftEditorBody").value);
    const sec = Math.round(n / 4.2);
    $("#draftWordStats").textContent = `${n.toLocaleString()} 字 · 约 ${sec} 秒`;
  }

  async function generateDraftForRecording({ isRevise = false } = {}) {
    if (state.isStreaming || !state.currentRec) return;

    const curDraft = getActiveDraft();
    const revisePrev = isRevise ? $("#draftEditorBody").value.trim() : "";
    const reviseInst = isRevise ? $("#reviseDraftInput").value.trim() : "";
    if (isRevise && (!revisePrev || !reviseInst)) {
      toast("请输入修改意见");
      $("#reviseDraftInput").focus();
      return;
    }

    let skillIdsToUse = state.activeGenSkillId ? [state.activeGenSkillId] : [];
    if (isRevise && curDraft?.gene_ids?.length) {
      skillIdsToUse = curDraft.gene_ids;
    }

    const checkedKps = state.keypoints.filter((k) => k.checked);
    const pointsToUse = checkedKps.length ? checkedKps : state.keypoints;

    const selectedTopics = isRevise && curDraft?.topic_id
      ? [state.smTopics.find((t) => t.id === curDraft.topic_id)].filter(Boolean)
      : getSelectedTopics();

    const targetLengthMode = isRevise && curDraft?.length_mode ? curDraft.length_mode : state.lengthMode;
    const targetLengthLabel = targetLengthMode === "long_1000_plus" ? "1000字以上" : "300-500字";

    let enginesToRun = [];
    if (isRevise && curDraft) {
      const matchedEng = state.generationEngines.find((e) => e.label === curDraft.engine_label);
      enginesToRun = [matchedEng || state.generationEngines.find((e) => state.selectedEngineIds.includes(e.id)) || state.generationEngines[0]].filter(Boolean);
    } else {
      enginesToRun = state.generationEngines.filter((e) => state.selectedEngineIds.includes(e.id));
      if (!enginesToRun.length && state.generationEngines[0]) {
        enginesToRun = [state.generationEngines[0]];
      }
    }

    // 组装待生成的「选题批次单元」：
    // - 多选选题 + 逐题独立出稿 -> 每个选题各作为一个独立任务单元
    // - 多选选题 + 多题合写一篇（或单题） -> 作为 1 个任务单元传入 topicIds
    let topicUnits = [];
    if (isRevise || selectedTopics.length <= 1 || state.multiTopicMode === "merge") {
      topicUnits = [
        {
          label: selectedTopics.length > 1
            ? `${selectedTopics.length}题合写`
            : (selectedTopics[0]?.code || "当前选题"),
          topicId: selectedTopics[0]?.id || null,
          topicIds: selectedTopics.map((t) => t.id),
          title: selectedTopics[0]?.title || state.currentRec.title || "逐字稿",
        },
      ];
    } else {
      topicUnits = selectedTopics.map((tp) => ({
        label: tp.code || "选题",
        topicId: tp.id,
        topicIds: [tp.id],
        title: tp.title || state.currentRec.title || "逐字稿",
      }));
    }

    const jobs = [];
    for (const tu of topicUnits) {
      for (const eng of enginesToRun) {
        jobs.push({
          jobKey: `${tu.topicId || "nt"}_${eng.id}`,
          tu,
          eng,
          tag: topicUnits.length > 1 ? `${tu.label}·${eng.label}` : eng.label,
        });
      }
    }

    state.isStreaming = true;
    renderDraftsPanel();
    $("#btnGenerateNewDraft").disabled = true;
    $("#btnReviseCurrentDraft").disabled = true;
    $("#draftStreamBar").classList.remove("hidden");

    const chosenSk = state.toneSkills.find((g) => g.id === skillIdsToUse[0]);
    const engineNamesStr = enginesToRun.map((e) => e.label).join(" + ");
    $("#activeDraftSkillPill").textContent = [chosenSk?.name, targetLengthLabel, engineNamesStr].filter(Boolean).join(" · ");
    $("#draftStreamText").textContent = `正在启动 ${jobs.length} 项生成任务（${targetLengthLabel}）…`;
    if (!isRevise) $("#draftEditorBody").value = "";
    $("#draftSectionBox").scrollIntoView({ behavior: "smooth", block: "nearest" });

    let livePreviewJobKey = jobs[0]?.jobKey || "";
    const progressMap = {};
    jobs.forEach((j) => {
      progressMap[j.jobKey] = `${j.tag}: 连接中…`;
    });

    const refreshMultiStatus = () => {
      if (jobs.length === 1) return;
      $("#draftStreamText").textContent = "并行生成中 — " + jobs.map((j) => progressMap[j.jobKey]).join(" ｜ ");
    };

    const runSingleJobStream = async (job) => {
      const { jobKey, tu, eng, tag } = job;
      const resp = await fetch("/api/workflow/generate-stream", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${state.token}`,
        },
        body: JSON.stringify({
          recordingId: state.currentRec.id,
          topicId: tu.topicId,
          topicIds: tu.topicIds,
          targetDraftId: isRevise && curDraft ? curDraft.id : null,
          geneIds: skillIdsToUse,
          engineId: eng.id,
          lengthMode: targetLengthMode,
          title: tu.title,
          summary: $("#recSummaryInput").value.trim(),
          selectedPoints: pointsToUse,
          transcript: $("#recTranscriptInput").value.trim(),
          userNote: $("#genExtraNoteInput").value.trim(),
          revisePreviousText: revisePrev,
          reviseInstruction: reviseInst,
        }),
      });

      if (resp.status === 401) {
        showAuthScreen();
        throw new Error("登录已过期，请重新登录");
      }
      if (!resp.ok || !resp.body) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.error || `${tag} 生成失败 (${resp.status})`);
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buf = "";
      let streamed = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() || "";

        for (const chunk of parts) {
          let ev = "message";
          let dataLine = "";
          for (const ln of chunk.split("\n")) {
            if (ln.startsWith("event:")) ev = ln.slice(6).trim();
            else if (ln.startsWith("data:")) dataLine += ln.slice(5).trim();
          }
          if (!dataLine) continue;
          const payload = JSON.parse(dataLine);

          if (ev === "stage") {
            if (jobs.length === 1) {
              $("#draftStreamText").textContent = payload.message || "生成中…";
            } else {
              progressMap[jobKey] = `${tag}: ${payload.stage === "polishing" ? "润色中…" : "生成中…"}`;
              refreshMultiStatus();
            }
          } else if (ev === "delta") {
            streamed += payload.text || "";
            progressMap[jobKey] = `${tag}: ${countChars(streamed)} 字`;
            refreshMultiStatus();
            if (livePreviewJobKey === jobKey) {
              $("#draftEditorBody").value = streamed;
              updateDraftStatsDisplay();
            }
          } else if (ev === "done") {
            const saved = payload.draft;
            progressMap[jobKey] = `${tag}: ✓ ${saved?.char_count || countChars(streamed)} 字`;
            refreshMultiStatus();
            if (saved) {
              const exIdx = state.recDrafts.findIndex((x) => x.id === saved.id);
              if (exIdx !== -1) state.recDrafts.splice(exIdx, 1, saved);
              else state.recDrafts.unshift(saved);
              if (!state.activeDraftId || livePreviewJobKey === jobKey || jobs.length === 1) {
                state.activeDraftId = saved.id;
              }
              upsertSidebarRecordingMeta(state.currentRec, state.recDrafts.length);
              renderDraftsPanel();
            }
            if (isRevise) $("#reviseDraftInput").value = "";
            return saved;
          } else if (ev === "error") {
            progressMap[jobKey] = `${tag}: ✕ 失败`;
            refreshMultiStatus();
            if (livePreviewJobKey === jobKey) {
              const fallback = jobs.find((x) => x.jobKey !== jobKey && !String(progressMap[x.jobKey]).includes("失败"));
              if (fallback) livePreviewJobKey = fallback.jobKey;
            }
            throw new Error(`【${tag}】${payload.error || "生成中断"}`);
          }
        }
      }
    };

    try {
      const results = await Promise.allSettled(jobs.map((j) => runSingleJobStream(j)));
      const failures = results.filter((r) => r.status === "rejected");
      failures.forEach((f) => {
        toast(f.reason?.message || "部分任务生成未完成");
      });
    } finally {
      state.isStreaming = false;
      $("#btnGenerateNewDraft").disabled = false;
      $("#btnReviseCurrentDraft").disabled = false;
      $("#draftStreamBar").classList.add("hidden");
      renderDraftsPanel();
    }
  }

  // ================= 7. 事件绑定 =================

  function bindEvents() {
    $("#authForm").addEventListener("submit", handleAuthSubmit);
    $("#btnLogout").addEventListener("click", handleLogout);

    // 团队用户管理后台与成员自助改密事件绑定
    const exitTeamView = () => {
      if (state.currentRec) {
        state.viewMode = "recording";
        $("#teamUsersView").classList.add("hidden");
        $("#recordingView").classList.remove("hidden");
        renderSidebarDateList();
      } else if (state.recordings.length) {
        selectRecording(state.recordings[0].id);
      } else {
        switchToUploadView();
      }
    };
    $("#btnOpenTeamUsers").addEventListener("click", switchToTeamUsersView);
    $("#btnProfileTeamAdmin").addEventListener("click", switchToTeamUsersView);
    $("#btnCloseTeamUsersView").addEventListener("click", exitTeamView);

    $("#btnToggleSingleProvision").addEventListener("click", () => {
      $("#batchProvisionDrawer").classList.add("hidden");
      const dr = $("#singleProvisionDrawer");
      dr.classList.toggle("hidden");
      if (!dr.classList.contains("hidden")) {
        if (!$("#provPassword").value) $("#provPassword").value = genReadablePassword(8);
        $("#provUsername").focus();
      }
    });
    $("#btnCloseSingleProvision").addEventListener("click", () => $("#singleProvisionDrawer").classList.add("hidden"));
    $("#btnGenRandomPw").addEventListener("click", () => {
      $("#provPassword").value = genReadablePassword(8);
    });

    $("#btnSubmitSingleProvision").addEventListener("click", async () => {
      const username = $("#provUsername").value.trim();
      const displayName = $("#provDisplayName").value.trim() || username;
      const department = $("#provDepartment").value.trim();
      const password = $("#provPassword").value.trim();
      const role = $("#provRole").value || "member";
      if (!username || password.length < 4) {
        return toast("请填写登录账号及至少 4 位初始密码");
      }
      try {
        const res = await api("/api/admin/users/create", {
          method: "POST",
          json: { username, displayName, department, password, role },
        });
        state.teamUsers = res.users || [];
        renderTeamUsersView();
        showIssuedCredentialsBanner([{ username, displayName, department, password }]);
        $("#provUsername").value = "";
        $("#provDisplayName").value = "";
        $("#provDepartment").value = "";
        $("#provPassword").value = genReadablePassword(8);
        $("#singleProvisionDrawer").classList.add("hidden");
        toast(`已成功开通账号 @${username}`);
      } catch (e) {
        toast(e.message);
      }
    });

    $("#btnToggleBatchProvision").addEventListener("click", () => {
      $("#singleProvisionDrawer").classList.add("hidden");
      $("#batchProvisionDrawer").classList.toggle("hidden");
    });
    $("#btnCloseBatchProvision").addEventListener("click", () => $("#batchProvisionDrawer").classList.add("hidden"));

    $("#btnSubmitBatchProvision").addEventListener("click", async () => {
      const rawLines = $("#batchProvisionTextarea").value
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (!rawLines.length) return toast("请至少输入 1 行待开通成员名单");
      const uniformPw = $("#batchUniformPw").value.trim();
      if (uniformPw && uniformPw.length < 4) return toast("统一初始密码长度至少 4 位");

      const items = rawLines.map((ln) => {
        const parts = ln.split(/[,，\t|]+/).map((s) => s.trim());
        const uname = parts[0] || "";
        const dname = parts[1] || uname;
        const dept = parts[2] || "";
        return {
          username: uname,
          displayName: dname,
          department: dept,
          password: uniformPw || genReadablePassword(8),
          role: "member",
        };
      });

      try {
        const res = await api("/api/admin/users/batch-create", {
          method: "POST",
          json: { items },
        });
        state.teamUsers = res.users || [];
        renderTeamUsersView();
        const created = res.created || [];
        const skipped = res.skipped || [];
        if (created.length) {
          showIssuedCredentialsBanner(created);
          $("#batchProvisionTextarea").value = "";
          $("#batchProvisionDrawer").classList.add("hidden");
        }
        if (skipped.length) {
          toast(`已开通 ${created.length} 个，跳过 ${skipped.length} 个（${skipped[0].username}: ${skipped[0].reason}）`);
        } else {
          toast(`已批量开通 ${created.length} 个团队账号`);
        }
      } catch (e) {
        toast(e.message);
      }
    });

    $("#btnCopyIssuedCreds").addEventListener("click", async () => {
      const txt = $("#issuedCredsPre").textContent.trim();
      if (!txt) return;
      await navigator.clipboard.writeText(txt);
      toast("已复制账号通知文案，可直接粘贴发给团队小伙伴");
    });
    $("#btnDismissIssuedCreds").addEventListener("click", () => $("#issuedCredsBox").classList.add("hidden"));

    $("#teamUserSearchInput").addEventListener("input", (e) => {
      state.teamSearchQuery = e.target.value;
      renderTeamUsersView();
    });
    $$("#teamStatusFilterBar [data-tufilter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        $$("#teamStatusFilterBar [data-tufilter]").forEach((b) => b.classList.toggle("active", b === btn));
        state.teamStatusFilter = btn.dataset.tufilter || "all";
        renderTeamUsersView();
      });
    });

    // 管理员编辑成员 / 重置密码弹窗
    const closeEditMember = () => $("#editMemberModal").classList.add("hidden");
    $("#btnCloseEditMember").addEventListener("click", closeEditMember);
    $("#btnCancelEditMember").addEventListener("click", closeEditMember);
    $("#btnEmGenPw").addEventListener("click", () => {
      $("#emResetPw").value = genReadablePassword(8);
    });
    $("#btnSaveEditMember").addEventListener("click", async () => {
      const uid = Number($("#emUserId").value || 0);
      if (!uid) return;
      const uname = $("#emUsernameRaw").value;
      const displayName = $("#emDisplayName").value.trim();
      const department = $("#emDepartment").value.trim();
      const role = $("#emRole").value;
      const status = $("#emStatus").value;
      const newPassword = $("#emResetPw").value.trim();
      try {
        const res = await api(`/api/admin/users/${uid}/update`, {
          method: "POST",
          json: {
            displayName,
            department,
            role,
            status,
            newPassword: newPassword || null,
          },
        });
        state.teamUsers = res.users || [];
        renderTeamUsersView();
        closeEditMember();
        if (newPassword) {
          showIssuedCredentialsBanner([{ username: uname, displayName, department, password: newPassword }]);
          toast(`已保存并重置 @${uname} 的密码`);
        } else {
          toast("成员信息已更新");
        }
      } catch (e) {
        toast(e.message);
      }
    });

    // 成员自助改密弹窗
    const closeChangePw = () => $("#changePwModal").classList.add("hidden");
    $("#btnOpenChangePw").addEventListener("click", () => {
      $("#cpOldPw").value = "";
      $("#cpNewPw").value = "";
      $("#cpNewPw2").value = "";
      $("#changePwModal").classList.remove("hidden");
      setTimeout(() => $("#cpOldPw").focus(), 30);
    });
    $("#btnCloseChangePw").addEventListener("click", closeChangePw);
    $("#btnCancelChangePw").addEventListener("click", closeChangePw);
    $("#btnSubmitChangePw").addEventListener("click", async () => {
      const oldPassword = $("#cpOldPw").value;
      const newPassword = $("#cpNewPw").value;
      const newPassword2 = $("#cpNewPw2").value;
      if (!oldPassword || newPassword.length < 4) {
        return toast("请输入原密码及至少 4 位新密码");
      }
      if (newPassword !== newPassword2) {
        return toast("两次输入的新密码不一致");
      }
      try {
        await api("/api/auth/change-password", {
          method: "POST",
          json: { oldPassword, newPassword },
        });
        closeChangePw();
        toast("登录密码已修改成功");
      } catch (e) {
        toast(e.message);
      }
    });

    $("#btnNewRecordingView").addEventListener("click", () => switchToUploadView());
    $("#btnOpenLibraryView").addEventListener("click", switchToLibraryView);
    $("#btnLibNewRec").addEventListener("click", () => switchToUploadView());
    $("#btnCloseLibraryView").addEventListener("click", () => {
      if (state.currentRec) {
        state.viewMode = "recording";
        $("#libraryView").classList.add("hidden");
        $("#recordingView").classList.remove("hidden");
        renderSidebarDateList();
      } else if (state.recordings.length) {
        selectRecording(state.recordings[0].id);
      } else {
        switchToUploadView();
      }
    });

    $("#btnCancelUploadView").addEventListener("click", () => {
      if (state.currentRec) {
        state.viewMode = "recording";
        $("#uploadView").classList.add("hidden");
        $("#recordingView").classList.remove("hidden");
        renderSidebarDateList();
      }
    });

    // 左栏全文与选题秒搜（180ms 防抖请求后端 SQLite 全文索引）
    $("#sidebarSearchInput").addEventListener("input", (e) => {
      state.searchQuery = e.target.value;
      clearTimeout(state.searchTimer);
      const q = state.searchQuery.trim();
      if (!q) {
        state.serverSearchMatchedIds = null;
        state.serverSearchReasons = {};
        renderSidebarDateList();
        return;
      }
      renderSidebarDateList();
      state.searchTimer = setTimeout(async () => {
        try {
          const res = await api(`/api/workbench/search?q=${encodeURIComponent(q)}`);
          if (state.searchQuery.trim() === q) {
            state.serverSearchMatchedIds = res.matchedIds || [];
            state.serverSearchReasons = res.reasons || {};
            renderSidebarDateList();
          }
        } catch (_) {}
      }, 180);
    });

    // 总库视图全文秒搜
    $("#libSearchInput").addEventListener("input", (e) => {
      state.libSearchQuery = e.target.value;
      clearTimeout(state.libSearchTimer);
      const q = state.libSearchQuery.trim();
      if (!q) {
        state.libSearchMatchedIds = null;
        state.libSearchReasons = {};
        renderLibraryView();
        return;
      }
      renderLibraryView();
      state.libSearchTimer = setTimeout(async () => {
        try {
          const res = await api(`/api/workbench/search?q=${encodeURIComponent(q)}`);
          if (state.libSearchQuery.trim() === q) {
            state.libSearchMatchedIds = res.matchedIds || [];
            state.libSearchReasons = res.reasons || {};
            renderLibraryView();
          }
        } catch (_) {}
      }, 180);
    });

    // 左栏状态筛选芯片
    $$("#sidebarFilterBar .mini-filter-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        $$("#sidebarFilterBar .mini-filter-chip").forEach((b) => b.classList.toggle("active", b === btn));
        state.sidebarStatusFilter = btn.dataset.sfilter || "all";
        renderSidebarDateList();
      });
    });

    // 一键折叠 / 展开所有日期
    $("#btnToggleFoldAll").addEventListener("click", () => {
      const visible = getFilteredSidebarRecordings();
      const visDates = Array.from(new Set(visible.map((r) => r.date || "未标日期")));
      const expandedCnt = visDates.filter((d) => state.expandedDates.has(d)).length;
      if (expandedCnt > 1) {
        state.expandedDates.clear();
      } else {
        visDates.forEach((d) => {
          state.expandedDates.add(d);
          if (d.length >= 7) state.expandedMonths.add(d.slice(0, 7));
        });
      }
      renderSidebarDateList();
    });

    // 左栏批量增减管理模式
    $("#btnToggleBatchMode").addEventListener("click", () => {
      state.batchMode = !state.batchMode;
      if (!state.batchMode) state.batchSelectedIds.clear();
      renderSidebarDateList();
    });
    $("#btnExitBatchMode").addEventListener("click", () => {
      state.batchMode = false;
      state.batchSelectedIds.clear();
      renderSidebarDateList();
    });
    $("#chkSidebarSelectAll").addEventListener("change", (e) => {
      const vis = getFilteredSidebarRecordings();
      vis.forEach((r) => {
        if (e.target.checked) state.batchSelectedIds.add(r.id);
        else state.batchSelectedIds.delete(r.id);
      });
      renderSidebarDateList();
    });
    $("#btnBatchMoveDate").addEventListener("click", () => {
      executeBatchRecordingsAction(state.batchSelectedIds, "move_date", $("#batchMoveDateInput").value);
    });
    $("#btnBatchDeleteRecs").addEventListener("click", () => {
      executeBatchRecordingsAction(state.batchSelectedIds, "delete");
    });

    // 总库视图批量改日期与删除
    $("#btnLibBatchMoveDate").addEventListener("click", () => {
      executeBatchRecordingsAction(state.libSelectedIds, "move_date", $("#libTargetDateInput").value);
    });
    $("#btnLibBatchDelete").addEventListener("click", () => {
      executeBatchRecordingsAction(state.libSelectedIds, "delete");
    });

    // 左栏收起/展开 + 右边缘拖拽调宽
    const sidebarEl = $("#dateSidebar");
    const savedWidth = Number(localStorage.getItem("koubo_sidebar_w") || 0);
    if (savedWidth >= 248 && savedWidth <= 480 && sidebarEl) {
      sidebarEl.style.width = `${savedWidth}px`;
    }
    $("#btnCollapseSidebar").addEventListener("click", () => {
      state.sidebarCollapsed = true;
      sidebarEl.classList.add("hidden");
      $("#btnExpandSidebar").classList.remove("hidden");
    });
    $("#btnExpandSidebar").addEventListener("click", () => {
      state.sidebarCollapsed = false;
      sidebarEl.classList.remove("hidden");
      $("#btnExpandSidebar").classList.add("hidden");
    });
    const resizer = $("#sidebarResizer");
    if (resizer && sidebarEl) {
      resizer.addEventListener("mousedown", (e) => {
        e.preventDefault();
        resizer.classList.add("dragging");
        const onMove = (ev) => {
          const w = Math.max(248, Math.min(480, ev.clientX));
          sidebarEl.style.width = `${w}px`;
          localStorage.setItem("koubo_sidebar_w", String(w));
        };
        const onUp = () => {
          resizer.classList.remove("dragging");
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
    }

    const drop = $("#newAudioDropzone");
    const audInp = $("#newAudioInput");
    audInp.addEventListener("change", () => {
      if (audInp.files.length) handleNewAudioFiles(audInp.files);
      audInp.value = "";
    });
    ["dragenter", "dragover"].forEach((ev) =>
      drop.addEventListener(ev, (e) => {
        e.preventDefault();
        drop.classList.add("dragover");
      })
    );
    ["dragleave", "drop"].forEach((ev) =>
      drop.addEventListener(ev, (e) => {
        e.preventDefault();
        drop.classList.remove("dragover");
      })
    );
    drop.addEventListener("drop", (e) => {
      if (e.dataTransfer?.files?.length) handleNewAudioFiles(e.dataTransfer.files);
    });
    $$("#intakePrimaryModeBar .seg-pill").forEach((btn) => {
      btn.addEventListener("click", () => setIntakeSubMode(btn.dataset.imode || "manuscript"));
    });
    $$("#newMsDutyBar .ms-duty-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.newMsDuty = btn.dataset.msduty || "流量";
        $$("#newMsDutyBar .ms-duty-pill").forEach((b) => b.classList.toggle("active", b === btn));
      });
    });
    $("#btnMsCreateAndWrite")?.addEventListener("click", () => handleCreateManuscript({ saveAsDraft: false }));
    $("#btnMsSaveAsDraft")?.addEventListener("click", () => handleCreateManuscript({ saveAsDraft: true }));

    $("#btnCreateManualBlankDraft")?.addEventListener("click", async () => {
      if (!state.currentRec) return;
      try {
        const res = await api(`/api/workbench/recordings/${state.currentRec.id}/manual-draft`, {
          method: "POST",
          json: { title: state.currentRec.title, bodyText: "" },
        });
        if (res.draft) {
          state.recDrafts.unshift(res.draft);
          state.activeDraftId = res.draft.id;
          upsertSidebarRecordingMeta(state.currentRec, state.recDrafts.length);
          renderDraftsPanel();
          setTimeout(() => {
            const ed = $("#draftEditorBody");
            if (ed) {
              ed.focus();
              ed.select();
            }
          }, 40);
        }
      } catch (e) {
        toast(e.message);
      }
    });

    $("#btnShowPasteMode").addEventListener("click", () => setIntakeSubMode("paste"));
    $("#btnBackToAudioMode").addEventListener("click", () => setIntakeSubMode("audio"));
    $("#btnCreateFromPaste").addEventListener("click", handleCreateFromPastedText);

    $("#recTitleInput").addEventListener("input", (e) => autoFitTextarea(e.target));
    $("#recTitleInput").addEventListener("change", () => {
      const val = $("#recTitleInput").value.replace(/\s+/g, " ").trim();
      if (val && state.currentRec && val !== state.currentRec.title) {
        saveRecordingFields({ title: val }, false);
      }
    });
    $("#recTitleInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        $("#recTitleInput").blur();
      }
    });
    $("#recDateInput").addEventListener("change", () => {
      const val = $("#recDateInput").value;
      if (val && state.currentRec && val !== state.currentRec.date) {
        saveRecordingFields({ date: val }, false);
      }
    });
    $("#btnAiAutoRename").addEventListener("click", runAiAutoRename);
    $("#btnDeleteRecording").addEventListener("click", async () => {
      if (!state.currentRec) return;
      if (!confirm(`确定删除「${state.currentRec.title}」吗？`)) return;
      try {
        const delId = state.currentRec.id;
        await api(`/api/workbench/recordings/${delId}/delete`, { method: "POST" });
        state.recordings = state.recordings.filter((x) => x.id !== delId);
        state.currentRec = null;
        if (state.recordings.length) await selectRecording(state.recordings[0].id);
        else switchToUploadView();
      } catch (e) {
        toast(e.message);
      }
    });

    $("#btnCopyTranscript").addEventListener("click", async () => {
      const t = $("#recTranscriptInput").value.trim();
      if (!t) return toast("原文为空");
      await navigator.clipboard.writeText(t);
      toast("已复制原文");
    });
    $("#btnSaveTranscript").addEventListener("click", () => {
      saveRecordingFields({ raw_transcript: $("#recTranscriptInput").value.trim() }, false);
    });
    $("#btnResummarize").addEventListener("click", runResummarizeCurrent);
    $("#recSummaryInput").addEventListener("input", (e) => autoFitTextarea(e.target));
    $("#recSummaryInput").addEventListener("change", () => {
      saveRecordingFields({ summary: $("#recSummaryInput").value.trim() }, true);
    });

    $("#btnToggleAllKps").addEventListener("click", () => {
      const allOn = state.keypoints.every((k) => k.checked);
      state.keypoints.forEach((k, idx) => {
        k.checked = allOn ? idx === 0 : true;
      });
      renderKeypointsList();
    });

    const addKp = async () => {
      const val = $("#addKpInput").value.trim();
      if (!val) return;
      state.keypoints.push({ id: "kp_" + Date.now(), title: val, detail: "", checked: true });
      $("#addKpInput").value = "";
      renderKeypointsList();
      await saveRecordingFields({ keypoints: state.keypoints });
    };
    $("#btnAddKp").addEventListener("click", addKp);
    $("#addKpInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        addKp();
      }
    });

    // 自媒体口播选题池事件
    $("#btnToggleSelectAllTopics").addEventListener("click", () => {
      const visible = state.smTopics.filter((t) => {
        if (state.topicDutyFilter === "all") return true;
        return resolveTopicDutyMeta(t.duty).key === state.topicDutyFilter;
      });
      if (!visible.length) return;
      const allSel = visible.every((t) => state.selectedTopicIds.includes(t.id));
      if (allSel && visible.length > 1) {
        state.selectedTopicIds = [visible[0].id];
      } else {
        const merged = new Set([...state.selectedTopicIds, ...visible.map((t) => t.id)]);
        state.selectedTopicIds = Array.from(merged);
      }
      renderSelfMediaTopics();
    });
    $("#btnMineFromCheckedKps").addEventListener("click", () => runMineTopics({ fromCheckedOnly: true }));
    $("#btnRemineAllTopics").addEventListener("click", () => runMineTopics({ fromCheckedOnly: false }));
    $("#btnToggleCustomTopic").addEventListener("click", () => {
      $("#customTopicDrawer").classList.toggle("hidden");
    });
    $("#btnCloseCustomTopic").addEventListener("click", () => $("#customTopicDrawer").classList.add("hidden"));
    $("#btnSaveCustomTopic").addEventListener("click", saveCustomTopic);

    $("#uploadSkillFileInput").addEventListener("change", (e) => {
      if (e.target.files.length) uploadSkillFiles(e.target.files);
      e.target.value = "";
    });
    $("#btnOpenNewSkillDrawer").addEventListener("click", () => {
      const dr = $("#skillEditorDrawer");
      if (dr.classList.contains("hidden")) openSkillEditorDrawer(null);
      else dr.classList.add("hidden");
    });
    $("#btnCloseSkillDrawer").addEventListener("click", () => $("#skillEditorDrawer").classList.add("hidden"));
    $("#btnSaveSkill").addEventListener("click", saveSkillFromDrawer);
    $("#btnDistillSkill").addEventListener("click", distillSkillFromDrawer);
    $("#btnDeleteSkill").addEventListener("click", async () => {
      const sid = Number($("#editSkillId").value || 0);
      if (!sid || !confirm("确定删除此 Skill 吗？")) return;
      try {
        const res = await api(`/api/genes/${sid}/delete`, { method: "POST" });
        state.toneSkills = res.genes || [];
        syncDefaultSkillSelection();
        renderProfileFooter();
        renderToneSkillsBar();
        $("#skillEditorDrawer").classList.add("hidden");
      } catch (e) {
        toast(e.message);
      }
    });

    $("#btnGenerateNewDraft").addEventListener("click", () => generateDraftForRecording({ isRevise: false }));
    $("#btnReviseCurrentDraft").addEventListener("click", () => generateDraftForRecording({ isRevise: true }));
    $("#reviseDraftInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        generateDraftForRecording({ isRevise: true });
      }
    });
    $("#draftEditorBody").addEventListener("input", updateDraftStatsDisplay);

    $("#btnCopyDraft").addEventListener("click", async () => {
      const txt = $("#draftEditorBody").value.trim();
      if (!txt) return toast("暂无逐字稿");
      await navigator.clipboard.writeText(txt);
      toast("已复制逐字稿");
    });

    $("#btnSaveDraftManual").addEventListener("click", async () => {
      const cur = getActiveDraft();
      const txt = $("#draftEditorBody").value.trim();
      if (!cur || !txt) return;
      try {
        const res = await api(`/api/drafts/${cur.id}/save`, {
          method: "POST",
          json: { title: state.currentRec?.title || cur.title, bodyText: txt },
        });
        if (res.draft) {
          const idx = state.recDrafts.findIndex((x) => x.id === cur.id);
          if (idx !== -1) state.recDrafts.splice(idx, 1, res.draft);
          renderDraftsPanel();
        }
        toast("已保存");
      } catch (e) {
        toast(e.message);
      }
    });

    $("#btnDownloadDraftTxt").addEventListener("click", () => {
      const txt = $("#draftEditorBody").value.trim();
      if (!txt) return;
      const cur = getActiveDraft();
      const fname = `${(state.currentRec?.title || "逐字稿").slice(0, 24)}_${(cur?.gene_label || "成稿").slice(0, 12)}.txt`;
      const blob = new Blob([txt], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fname;
      a.click();
      URL.revokeObjectURL(url);
    });

    $("#btnDeleteCurrentDraft").addEventListener("click", async () => {
      const cur = getActiveDraft();
      if (!cur || !confirm("确定删除此版逐字稿吗？")) return;
      try {
        await api(`/api/drafts/${cur.id}/delete`, { method: "POST" });
        state.recDrafts = state.recDrafts.filter((x) => x.id !== cur.id);
        state.activeDraftId = state.recDrafts[0]?.id || null;
        if (state.currentRec) upsertSidebarRecordingMeta(state.currentRec, state.recDrafts.length);
        renderDraftsPanel();
      } catch (e) {
        toast(e.message);
      }
    });

    $("#btnOpenTeleprompter").addEventListener("click", () => {
      const txt = $("#draftEditorBody").value.trim();
      if (!txt) return toast("暂无逐字稿");
      $("#tpContent").textContent = txt;
      $("#teleprompterOverlay").classList.remove("hidden");
    });
    $("#btnCloseTp").addEventListener("click", () => {
      stopTpScroll();
      $("#teleprompterOverlay").classList.add("hidden");
    });
    $("#tpFontSize").addEventListener("input", (e) => {
      $("#tpContent").style.fontSize = `${e.target.value}px`;
    });
    $("#btnTpPlay").addEventListener("click", () => {
      if (state.tpPlaying) stopTpScroll();
      else startTpScroll();
    });

    // 篇幅分段胶囊与引擎配置快捷入口
    $$("#lengthModeBar .seg-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.lengthMode = btn.dataset.len === "long_1000_plus" ? "long_1000_plus" : "short_300_500";
        saveGenPreferences();
        renderLengthAndEngineSelectors();
      });
    });

    const openSettingsModal = () => {
      $("#cfgBaseUrl").value = state.engineStatus.baseUrl || "";
      $("#cfgModel").value = state.engineStatus.model || "";
      $("#cfgAsrMode").value = state.engineStatus.asrMode || "auto";
      $("#cfgApiKey").value = "";
      state.cfgDraftEngines = state.generationEngines.map((e) => ({
        id: e.id,
        label: e.label,
        model: e.model,
        baseUrl: e.baseUrl || "",
        apiKey: "",
        hasCustomKey: Boolean(e.hasCustomKey),
        apiKeyMasked: e.apiKeyMasked || "",
        defaultChecked: Boolean(e.defaultChecked),
      }));
      renderCfgEnginesModalList();
      $("#settingsModal").classList.remove("hidden");
    };

    function renderCfgEnginesModalList() {
      const box = $("#cfgEnginesList");
      if (!box) return;
      box.innerHTML = state.cfgDraftEngines
        .map(
          (eng, idx) => `
          <div class="cfg-engine-card" data-cidx="${idx}">
            <div class="cfg-engine-row">
              <input type="text" class="studio-input cfg-eng-label" value="${esc(eng.label)}" placeholder="引擎名称（如 Claude / Gemini 4）" aria-label="引擎名称" />
              <input type="text" class="studio-input cfg-eng-model" value="${esc(eng.model)}" placeholder="Model ID（如 doubao-seed-2.1）" aria-label="模型ID" />
              <button type="button" class="kp-remove cfg-eng-del" title="移除引擎">✕</button>
            </div>
            <div class="cfg-engine-row-sub">
              <input type="text" class="studio-input cfg-eng-base" value="${esc(eng.baseUrl)}" placeholder="独立 Base URL（留空共用默认网关）" aria-label="独立Base URL" />
              <input type="password" class="studio-input cfg-eng-key" value="" placeholder="${
                eng.hasCustomKey ? `已配独立Key (${esc(eng.apiKeyMasked)})，留空不变` : "独立 API Key（留空共用默认）"
              }" aria-label="独立API Key" />
            </div>
          </div>`
        )
        .join("");

      box.querySelectorAll(".cfg-engine-card").forEach((card) => {
        const idx = Number(card.dataset.cidx);
        card.querySelector(".cfg-eng-label").addEventListener("input", (e) => {
          state.cfgDraftEngines[idx].label = e.target.value;
        });
        card.querySelector(".cfg-eng-model").addEventListener("input", (e) => {
          state.cfgDraftEngines[idx].model = e.target.value;
        });
        card.querySelector(".cfg-eng-base").addEventListener("input", (e) => {
          state.cfgDraftEngines[idx].baseUrl = e.target.value;
        });
        card.querySelector(".cfg-eng-key").addEventListener("input", (e) => {
          state.cfgDraftEngines[idx].apiKey = e.target.value;
        });
        card.querySelector(".cfg-eng-del").addEventListener("click", () => {
          if (state.cfgDraftEngines.length <= 1) {
            return toast("请至少保留 1 个生成引擎");
          }
          state.cfgDraftEngines.splice(idx, 1);
          renderCfgEnginesModalList();
        });
      });
    }

    $("#btnOpenSettings").addEventListener("click", openSettingsModal);
    $("#btnOpenEngineConfig").addEventListener("click", openSettingsModal);
    $("#btnAddCfgEngine").addEventListener("click", () => {
      state.cfgDraftEngines.push({
        id: `eng_${Date.now()}`,
        label: "",
        model: "",
        baseUrl: "",
        apiKey: "",
        hasCustomKey: false,
        apiKeyMasked: "",
        defaultChecked: false,
      });
      renderCfgEnginesModalList();
    });

    const closeSettings = () => $("#settingsModal").classList.add("hidden");
    $("#btnCloseSettings").addEventListener("click", closeSettings);
    $("#btnCancelSettings").addEventListener("click", closeSettings);
    $("#btnSaveSettings").addEventListener("click", async () => {
      try {
        const validEngines = state.cfgDraftEngines
          .map((e) => ({
            id: e.id,
            label: (e.label || "").trim(),
            model: (e.model || "").trim(),
            baseUrl: (e.baseUrl || "").trim(),
            apiKey: (e.apiKey || "").trim(),
            defaultChecked: Boolean(e.defaultChecked),
          }))
          .filter((e) => e.label && e.model);

        const res = await api("/api/settings/model", {
          method: "POST",
          json: {
            adminPasscode: $("#cfgAdminPass").value.trim(),
            baseUrl: $("#cfgBaseUrl").value.trim(),
            model: $("#cfgModel").value.trim(),
            asrMode: $("#cfgAsrMode").value,
            apiKey: $("#cfgApiKey").value.trim(),
            generationEngines: validEngines,
          },
        });
        state.engineStatus.baseUrl = $("#cfgBaseUrl").value.trim();
        state.engineStatus.model = $("#cfgModel").value.trim();
        state.engineStatus.asrMode = $("#cfgAsrMode").value;
        if (Array.isArray(res.generationEngines) && res.generationEngines.length) {
          state.generationEngines = res.generationEngines;
          const validSet = new Set(state.generationEngines.map((e) => e.id));
          state.selectedEngineIds = state.selectedEngineIds.filter((id) => validSet.has(id));
          if (!state.selectedEngineIds.length && state.generationEngines[0]) {
            state.selectedEngineIds = [state.generationEngines[0].id];
          }
          saveGenPreferences();
          renderLengthAndEngineSelectors();
        }
        closeSettings();
        toast("模型与生成引擎设置已保存");
      } catch (e) {
        toast(e.message);
      }
    });

    // Escape 关闭浮层（qa-checklist.md 键盘可达要求）
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (!$("#settingsModal").classList.contains("hidden")) closeSettings();
        if (!$("#changePwModal").classList.contains("hidden")) closeChangePw();
        if (!$("#editMemberModal").classList.contains("hidden")) closeEditMember();
        if (!$("#teleprompterOverlay").classList.contains("hidden")) {
          stopTpScroll();
          $("#teleprompterOverlay").classList.add("hidden");
        }
        if (!$("#skillEditorDrawer").classList.contains("hidden")) {
          $("#skillEditorDrawer").classList.add("hidden");
        }
      }
    });
  }

  function startTpScroll() {
    state.tpPlaying = true;
    $("#btnTpPlay").textContent = "⏸ 暂停滚屏";
    const box = $("#tpScrollBox");
    const step = () => {
      if (!state.tpPlaying) return;
      box.scrollTop += Number($("#tpSpeed").value || 3) * 0.45;
      state.tpRaf = requestAnimationFrame(step);
    };
    state.tpRaf = requestAnimationFrame(step);
  }

  function stopTpScroll() {
    state.tpPlaying = false;
    $("#btnTpPlay").textContent = "▶ 自动滚屏";
    if (state.tpRaf) cancelAnimationFrame(state.tpRaf);
  }

  bindEvents();
  boot();
})();
