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
    userName: "",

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
    viewMode: "upload",

    currentRec: null,
    keypoints: [],
    smTopics: [],
    selectedTopicId: null,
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
    state.userName = data.userName || "";
    state.engineStatus = data.engineStatus || {};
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

    restoreGenPreferences();
    syncDefaultSkillSelection();
    renderProfileFooter();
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
    const cnt = state.selectedEngineIds.length;
    btnSpan.textContent =
      cnt > 1 ? `结合选题与 Skill 并行生成（${cnt} 引擎对比）` : "结合选题与 Skill 生成逐字稿";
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
    $("#profileSkillLabel").textContent = defSk ? defSk.name : "未添加个人语气";
  }

  // ================= 2. 左侧按日期分组排列录音列表 =================

  function renderSidebarDateList() {
    const container = $("#dateGroupedList");
    const q = state.searchQuery.trim().toLowerCase();
    const filtered = state.recordings.filter((r) => {
      if (!q) return true;
      return (
        (r.title || "").toLowerCase().includes(q) ||
        (r.summary || "").toLowerCase().includes(q) ||
        (r.orig_filename || "").toLowerCase().includes(q) ||
        (r.date || "").includes(q)
      );
    });

    if (!filtered.length) {
      container.innerHTML = `
        <div class="empty-rail-state">
          <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
            <rect x="11" y="5" width="10" height="15" rx="5" />
            <path d="M7.5 15.5a8.5 8.5 0 0 0 17 0M16 24v3.5" />
          </svg>
          <div>${q ? "无匹配录音" : "暂无录音归档"}</div>
        </div>`;
      return;
    }

    const groupsMap = new Map();
    for (const r of filtered) {
      const d = r.date || "未标日期";
      if (!groupsMap.has(d)) groupsMap.set(d, []);
      groupsMap.get(d).push(r);
    }

    const sortedDates = Array.from(groupsMap.keys()).sort((a, b) => b.localeCompare(a));
    container.innerHTML = sortedDates
      .map((dateStr) => {
        const items = groupsMap.get(dateStr) || [];
        const itemsHtml = items
          .map((r) => {
            const isActive = state.viewMode === "recording" && state.currentRec?.id === r.id;
            const metaParts = [];
            if (r.duration_label) metaParts.push(r.duration_label);
            metaParts.push(`${(r.char_count || 0).toLocaleString()} 字`);
            return `
              <div class="rec-nav-item ${isActive ? "active" : ""}" data-rid="${r.id}">
                <div class="rec-nav-title">${esc(formatDatedTitle(r.title, r.date))}</div>
                <div class="rec-nav-meta">
                  <span>${esc(metaParts.join(" · "))}</span>
                  ${r.draft_count > 0 ? `<span class="draft-cnt-pill">${r.draft_count} 稿</span>` : ""}
                </div>
              </div>`;
          })
          .join("");

        return `
          <div class="date-group">
            <div class="date-group-header">
              <span>${esc(formatFriendlyDateGroup(dateStr))}</span>
              <span>${items.length}</span>
            </div>
            <div class="date-group-items">${itemsHtml}</div>
          </div>`;
      })
      .join("");

    container.querySelectorAll(".rec-nav-item").forEach((item) => {
      item.addEventListener("click", () => selectRecording(Number(item.dataset.rid)));
    });
  }

  function upsertSidebarRecordingMeta(rec, draftCountOverride = null) {
    const idx = state.recordings.findIndex((x) => x.id === rec.id);
    const prevCnt = idx !== -1 ? state.recordings[idx].draft_count : 0;
    const merged = Object.assign({}, idx !== -1 ? state.recordings[idx] : {}, rec, {
      draft_count: draftCountOverride !== null ? draftCountOverride : (rec.draft_count ?? prevCnt ?? 0),
    });
    if (idx !== -1) state.recordings.splice(idx, 1, merged);
    else state.recordings.unshift(merged);
    state.recordings.sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.id - a.id);
    renderSidebarDateList();
  }

  // ================= 3. 上传录音 -> 转文字 -> 总结与自动重命名 =================

  function setIntakeSubMode(mode) {
    const isPaste = mode === "paste";
    $("#audioIntakePane").classList.toggle("hidden", isPaste);
    $("#pasteIntakePane").classList.toggle("hidden", !isPaste);
    $("#intakeHeading").textContent = isPaste ? "粘贴文字稿" : "上传录音";
    $("#intakeSubhead").textContent = isPaste
      ? "直接粘贴已有文字记录，自动提炼要点并生成标题归档"
      : "选好音频文件后自动转文字、提炼要点并生成标题归入左侧日期";
    if (isPaste) setTimeout(() => $("#newPasteTextInput").focus(), 30);
  }

  function switchToUploadView() {
    state.viewMode = "upload";
    $("#newRecDate").value = todayStr();
    setIntakeSubMode("audio");
    $("#uploadView").classList.remove("hidden");
    $("#recordingView").classList.add("hidden");
    $("#btnCancelUploadView").classList.toggle("hidden", !state.currentRec);
    renderSidebarDateList();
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
      state.smTopics = data.topics || [];
      state.selectedTopicId = state.smTopics[0]?.id || null;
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
        state.selectedTopicId = state.smTopics[0]?.id || null;
        state.keypoints = (res.recording.keypoints || []).map((k, i) => ({
          id: k.id || `kp_${i + 1}`,
          title: k.title || "",
          detail: k.detail || "",
          checked: true,
        }));
        upsertSidebarRecordingMeta(state.currentRec);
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

  // ================= 4B. 自媒体口播选题池（标题 · 3秒钩子 · 金句） =================

  function getSelectedTopic() {
    return state.smTopics.find((t) => t.id === state.selectedTopicId) || null;
  }

  function renderSelectedTopicAnchor() {
    const bar = $("#selectedTopicAnchorBar");
    const tp = getSelectedTopic();
    if (!tp) {
      bar.innerHTML = `<span class="quiet-meta">尚未选中口播选题（可先在上方提炼或点选一个口播选题）</span>`;
      return;
    }
    bar.innerHTML = `
      <span class="sm-code-pill">${esc(tp.code || "当前选题")}</span>
      <strong>${esc(tp.title)}</strong>
      ${tp.hook_3s ? `<span class="quiet-meta">｜ 钩子：${esc(tp.hook_3s)}</span>` : ""}
    `;
  }

  function renderSelfMediaTopics() {
    const grid = $("#topicsCardsGrid");
    $("#topicsCountPill").textContent = `${state.smTopics.length} 个选题`;

    if (!state.smTopics.length) {
      grid.innerHTML = `
        <div class="skill-empty-state">
          <div>暂未提炼自媒体口播选题 —— 点击右上角「重新提炼选题」或上方「按勾选要点提炼选题 ↓」，即可从会议要点生成带标题、3 秒钩子与金句的口播选题卡</div>
        </div>`;
      renderSelectedTopicAnchor();
      return;
    }

    if (!state.selectedTopicId || !state.smTopics.some((t) => t.id === state.selectedTopicId)) {
      state.selectedTopicId = state.smTopics[0].id;
    }

    grid.innerHTML = state.smTopics
      .map((t, idx) => {
        const isSel = t.id === state.selectedTopicId;
        const codeLabel = t.code || `选题 ${String(idx + 1).padStart(2, "0")}`;
        return `
          <article class="sm-topic-card ${isSel ? "selected" : ""}" data-tid="${t.id}">
            <div class="sm-topic-top">
              <div class="sm-topic-badges">
                <span class="sm-code-pill">${esc(codeLabel)}</span>
                ${t.duty ? `<span class="sm-duty-pill">${esc(t.duty)}</span>` : ""}
              </div>
              <div class="sm-topic-right">
                <span class="sm-pick-badge">${isSel ? "✓ 已选此题" : "点击选此题"}</span>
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
        state.selectedTopicId = Number(card.dataset.tid);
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
          if (state.selectedTopicId === tid) {
            state.selectedTopicId = state.smTopics[0]?.id || null;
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
        state.selectedTopicId = replaceExisting
          ? state.smTopics[0].id
          : (state.smTopics[prevLen]?.id || state.smTopics[state.smTopics.length - 1].id);
      }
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
          hook_3s: $("#customTopicHook").value.trim(),
          golden_quote: $("#customTopicQuote").value.trim(),
          angle: $("#customTopicAngle").value.trim(),
        },
      });
      state.smTopics = res.topics || [];
      state.selectedTopicId = state.smTopics[state.smTopics.length - 1]?.id || null;
      $("#customTopicTitle").value = "";
      $("#customTopicHook").value = "";
      $("#customTopicQuote").value = "";
      $("#customTopicAngle").value = "";
      $("#customTopicDrawer").classList.add("hidden");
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
              <div class="skill-card-desc">${esc(g.tagline || g.tone_keywords || "")}</div>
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
      $("#btnDeleteSkill").classList.toggle("hidden", Boolean(skill.is_preset));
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

    const chosenTp = isRevise && curDraft?.topic_id
      ? state.smTopics.find((t) => t.id === curDraft.topic_id)
      : getSelectedTopic();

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

    state.isStreaming = true;
    renderDraftsPanel();
    $("#btnGenerateNewDraft").disabled = true;
    $("#btnReviseCurrentDraft").disabled = true;
    $("#draftStreamBar").classList.remove("hidden");

    const chosenSk = state.toneSkills.find((g) => g.id === skillIdsToUse[0]);
    const engineNamesStr = enginesToRun.map((e) => e.label).join(" + ");
    $("#activeDraftSkillPill").textContent = [chosenSk?.name, targetLengthLabel, engineNamesStr].filter(Boolean).join(" · ");
    $("#draftStreamText").textContent = `正在启动 ${engineNamesStr}（${targetLengthLabel}）生成逐字稿…`;
    if (!isRevise) $("#draftEditorBody").value = "";
    $("#draftSectionBox").scrollIntoView({ behavior: "smooth", block: "nearest" });

    let livePreviewEngineId = enginesToRun[0]?.id || "";
    const progressMap = {};
    enginesToRun.forEach((e) => {
      progressMap[e.id] = `${e.label}: 连接中…`;
    });

    const refreshMultiStatus = () => {
      if (enginesToRun.length === 1) return;
      $("#draftStreamText").textContent = "多引擎并行生成中 — " + enginesToRun.map((e) => progressMap[e.id]).join(" ｜ ");
    };

    const runSingleEngineStream = async (eng) => {
      const resp = await fetch("/api/workflow/generate-stream", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${state.token}`,
        },
        body: JSON.stringify({
          recordingId: state.currentRec.id,
          topicId: chosenTp ? chosenTp.id : null,
          targetDraftId: isRevise && curDraft ? curDraft.id : null,
          geneIds: skillIdsToUse,
          engineId: eng.id,
          lengthMode: targetLengthMode,
          title: chosenTp?.title || state.currentRec.title || "逐字稿",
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
        throw new Error(err.error || `${eng.label} 生成失败 (${resp.status})`);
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
            if (enginesToRun.length === 1) {
              $("#draftStreamText").textContent = payload.message || "生成中…";
            } else {
              progressMap[eng.id] = `${eng.label}: ${payload.stage === "polishing" ? "口语润色中…" : "生成中…"}`;
              refreshMultiStatus();
            }
          } else if (ev === "delta") {
            streamed += payload.text || "";
            progressMap[eng.id] = `${eng.label}: ${countChars(streamed)} 字`;
            refreshMultiStatus();
            if (livePreviewEngineId === eng.id) {
              $("#draftEditorBody").value = streamed;
              updateDraftStatsDisplay();
            }
          } else if (ev === "done") {
            const saved = payload.draft;
            progressMap[eng.id] = `${eng.label}: ✓ 完成（${saved?.char_count || countChars(streamed)} 字）`;
            refreshMultiStatus();
            if (saved) {
              const exIdx = state.recDrafts.findIndex((x) => x.id === saved.id);
              if (exIdx !== -1) state.recDrafts.splice(exIdx, 1, saved);
              else state.recDrafts.unshift(saved);
              if (!state.activeDraftId || livePreviewEngineId === eng.id || enginesToRun.length === 1) {
                state.activeDraftId = saved.id;
              }
              upsertSidebarRecordingMeta(state.currentRec, state.recDrafts.length);
            }
            if (isRevise) $("#reviseDraftInput").value = "";
            return saved;
          } else if (ev === "error") {
            progressMap[eng.id] = `${eng.label}: ✕ 失败`;
            refreshMultiStatus();
            if (livePreviewEngineId === eng.id) {
              const fallbackEng = enginesToRun.find((x) => x.id !== eng.id && !String(progressMap[x.id]).includes("失败"));
              if (fallbackEng) livePreviewEngineId = fallbackEng.id;
            }
            throw new Error(`【${eng.label}】${payload.error || "生成中断"}`);
          }
        }
      }
    };

    try {
      const results = await Promise.allSettled(enginesToRun.map((eng) => runSingleEngineStream(eng)));
      const failures = results.filter((r) => r.status === "rejected");
      failures.forEach((f) => {
        toast(f.reason?.message || "部分引擎生成未完成");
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
    $$(".auth-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        $$(".auth-tab").forEach((t) => t.classList.toggle("active", t === tab));
        state.authMode = tab.dataset.amode;
        $("#btnAuthSubmit").textContent = state.authMode === "register" ? "注册并登录" : "登录";
        $("#authErrorBox").classList.add("hidden");
      });
    });
    $("#authForm").addEventListener("submit", handleAuthSubmit);
    $("#btnLogout").addEventListener("click", handleLogout);

    $("#btnNewRecordingView").addEventListener("click", switchToUploadView);
    $("#btnCancelUploadView").addEventListener("click", () => {
      if (state.currentRec) {
        state.viewMode = "recording";
        $("#uploadView").classList.add("hidden");
        $("#recordingView").classList.remove("hidden");
        renderSidebarDateList();
      }
    });
    $("#sidebarSearchInput").addEventListener("input", (e) => {
      state.searchQuery = e.target.value;
      renderSidebarDateList();
    });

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
