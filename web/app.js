/* Koubo · Date-Sorted Recording Workbench + Login Default Skill + Multi-Skill Drafts (app.js)
 * 1) 最左侧按日期分组排列录音归档；上传后自动转文字 + 客观总结提炼要点 + AI 自动重命名标题；
 * 2) 登录/进入时可选择或上传自己的默认语气 Skill（系统同时内置基础实战语气 Skill 与其他语气）；
 * 3) 同一段录音客观总结与要点完全一致，生成时可按自己的默认语气或切换任意语气 Skill 生成多版不同逐字稿并排对比，底层共享同一套自媒体传播与去 AI 味基础 Skill。
 */
(() => {
  const WS_KEY = "koubo_v2_workspace_id";
  const PROFILE_KEY = "koubo_v4_user_profile";

  function getOrCreateWorkspaceId() {
    let ws = localStorage.getItem(WS_KEY);
    if (!ws || ws.length < 6) {
      ws = "ws_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      localStorage.setItem(WS_KEY, ws);
    }
    return ws;
  }

  function loadSavedProfile() {
    try {
      const p = JSON.parse(localStorage.getItem(PROFILE_KEY) || "null");
      if (p && typeof p === "object") return p;
    } catch (_) {}
    return null;
  }

  const state = {
    wsId: getOrCreateWorkspaceId(),
    engineStatus: {},
    propagationBaseSkills: [],
    toneSkills: [],

    // 用户登录选择的身份与默认语气 Skill
    profile: loadSavedProfile(), // { userName: "", defaultSkillId: number }
    loginTempSkillId: null,

    // 当前框 03 选定用于本次生成的语气 Skill（每次切录音默认回到我的默认语气 Skill，也可临时点选别的 Skill 出另一版稿）
    activeGenSkillId: null,

    // 左侧按日期排列的录音归档
    recordings: [],
    searchQuery: "",
    viewMode: "recording", // "recording" | "upload"

    // 当前打开的录音及其关联的多语气逐字稿列表
    currentRec: null,
    keypoints: [], // [{ id, title, detail, checked }]
    recDrafts: [], // drafts belonging to currentRec.id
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
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function formatFriendlyDateGroup(dateStr) {
    if (!dateStr) return "未归档日期";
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
    return `${dateStr}`;
  }

  function toast(msg) {
    const box = $("#toastContainer");
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => el.remove(), 3400);
  }

  async function api(path, opts = {}) {
    const headers = Object.assign({ "X-Workspace-Id": state.wsId }, opts.headers || {});
    if (opts.json !== undefined) {
      headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(opts.json);
    }
    const resp = await fetch(path, Object.assign({}, opts, { headers }));
    const data = await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));
    if (!resp.ok || data.ok === false) {
      throw new Error(data.error || `请求失败 (${resp.status})`);
    }
    return data;
  }

  // ================= 1. 初始化加载 & 登录选默认语气 Skill =================

  async function boot() {
    $("#newRecDate").value = todayStr();
    try {
      const data = await api("/api/workbench/init");
      state.engineStatus = data.engineStatus || {};
      state.propagationBaseSkills = data.propagationBaseSkills || [];
      state.toneSkills = data.toneSkills || [];
      state.recordings = data.recordings || [];

      renderEngineStatus();
      syncProfileWithSkills();
      renderProfileFooter();
      renderSidebarDateList();

      if (state.recordings.length) {
        await selectRecording(state.recordings[0].id);
      } else {
        switchToUploadView();
      }

      // 如果该浏览器尚未选择过登录身份与默认语气 Skill，弹出一次清爽的「选择我的默认语气 Skill」引导卡
      if (!loadSavedProfile()) {
        openLoginSkillModal();
      }
    } catch (e) {
      toast("初始化失败：" + e.message);
    }
  }

  function renderEngineStatus() {
    const pill = $("#engineDotBadge");
    const txt = $("#engineDotText");
    if (state.engineStatus.hasApiKey) {
      pill.classList.add("ok");
      pill.title = `当前模型：${state.engineStatus.model || "已连接"}`;
      txt.textContent = "已就绪";
    } else {
      pill.classList.remove("ok");
      txt.textContent = "待配Key";
    }
  }

  function getFirstFallbackSkillId() {
    const mine = state.toneSkills.find((g) => g.isMine || !g.is_preset);
    if (mine) return mine.id;
    return state.toneSkills[0]?.id || null;
  }

  function syncProfileWithSkills() {
    const validIds = new Set(state.toneSkills.map((g) => g.id));
    if (!state.profile) {
      state.profile = {
        userName: "我的工作台",
        defaultSkillId: getFirstFallbackSkillId(),
      };
    } else if (!validIds.has(state.profile.defaultSkillId)) {
      state.profile.defaultSkillId = getFirstFallbackSkillId();
    }
    if (!state.activeGenSkillId || !validIds.has(state.activeGenSkillId)) {
      state.activeGenSkillId = state.profile.defaultSkillId;
    }
  }

  function renderProfileFooter() {
    const defSkill = state.toneSkills.find((g) => g.id === state.profile?.defaultSkillId);
    const uname = (state.profile?.userName || "我的工作台").trim();
    $("#profileAvatar").textContent = uname.slice(0, 1).toUpperCase();
    $("#profileNameLabel").textContent = uname;
    $("#profileSkillLabel").textContent = `默认语气：${defSkill ? defSkill.name : "未设置"}`;
  }

  function openLoginSkillModal() {
    $("#loginUserNameInput").value = state.profile?.userName === "我的工作台" ? "" : (state.profile?.userName || "");
    state.loginTempSkillId = state.profile?.defaultSkillId || getFirstFallbackSkillId();
    renderLoginSkillsPicker();
    $("#loginSkillModal").classList.remove("hidden");
  }

  function renderLoginSkillsPicker() {
    const grid = $("#loginSkillsPickerGrid");
    grid.innerHTML = state.toneSkills
      .map((g, idx) => {
        const isSel = g.id === state.loginTempSkillId;
        const isMine = g.isMine || !g.is_preset;
        const tagLabel = isMine ? "我的专属语气" : idx === 0 ? "内置基础语气" : "内置语气";
        return `
          <div class="skill-card ${isSel ? "selected" : ""}" data-login-sid="${g.id}">
            <div>
              <div class="skill-card-top">
                <span class="skill-tag ${isMine ? "mine" : idx === 0 ? "my-default" : ""}">${esc(tagLabel)}</span>
                <span class="skill-sel-text">${isSel ? "✓ 设为默认" : "选择"}</span>
              </div>
              <div class="skill-card-name">${esc(g.name)}</div>
              <div class="skill-card-desc">${esc(g.tagline || g.tone_keywords || "")}</div>
            </div>
          </div>`;
      })
      .join("");

    grid.querySelectorAll("[data-login-sid]").forEach((el) => {
      el.addEventListener("click", () => {
        state.loginTempSkillId = Number(el.dataset.loginSid);
        renderLoginSkillsPicker();
      });
    });
  }

  function confirmLoginSkillSelection() {
    const uname = $("#loginUserNameInput").value.trim() || "我的工作台";
    const chosenId = state.loginTempSkillId || getFirstFallbackSkillId();
    state.profile = { userName: uname, defaultSkillId: chosenId };
    localStorage.setItem(PROFILE_KEY, JSON.stringify(state.profile));
    state.activeGenSkillId = chosenId;
    renderProfileFooter();
    renderToneSkillsBar();
    $("#loginSkillModal").classList.add("hidden");
    const sk = state.toneSkills.find((x) => x.id === chosenId);
    toast(`已登录工作台 · 默认语气设为「${sk?.name || "已就绪"}」`);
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
      container.innerHTML = `<div class="empty-placeholder" style="margin:12px 4px;">${
        q ? "没有匹配的录音归档" : "暂无录音，点击上方「+ 上传新录音」开始"
      }</div>`;
      return;
    }

    // 按日期聚合（后端已按 date DESC, id DESC 排好，这里严格保持日期降序）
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
            metaParts.push(`${(r.char_count || 0).toLocaleString()}字`);
            return `
              <div class="rec-nav-item ${isActive ? "active" : ""}" data-rid="${r.id}">
                <div class="rec-nav-title">${esc(r.title || "未命名录音")}</div>
                <div class="rec-nav-meta">
                  <span>${esc(metaParts.join(" · "))}</span>
                  ${r.draft_count > 0 ? `<span class="draft-cnt-pill">${r.draft_count} 篇稿</span>` : ""}
                </div>
              </div>`;
          })
          .join("");

        return `
          <div class="date-group">
            <div class="date-group-header">
              <span>📅 ${esc(formatFriendlyDateGroup(dateStr))}</span>
              <span>${items.length}</span>
            </div>
            <div class="date-group-items">${itemsHtml}</div>
          </div>`;
      })
      .join("");

    container.querySelectorAll(".rec-nav-item").forEach((item) => {
      item.addEventListener("click", () => {
        selectRecording(Number(item.dataset.rid));
      });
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

  // ================= 3. 上传新录音 -> 转文字 -> 总结要点 + 自动重命名标题 =================

  function switchToUploadView() {
    state.viewMode = "upload";
    $("#newRecDate").value = todayStr();
    $("#uploadView").classList.remove("hidden");
    $("#recordingView").classList.add("hidden");
    $("#btnCancelUploadView").classList.toggle("hidden", !state.currentRec);
    $("#wbBreadcrumbText").textContent = "新建录音归档 · 上传音频或粘贴文字";
    renderSidebarDateList();
  }

  async function handleNewAudioFiles(fileList) {
    if (!fileList || !fileList.length) return;
    const filesArr = Array.from(fileList);
    const bar = $("#uploadProgressBar");
    const barTxt = $("#uploadProgressText");
    bar.classList.remove("hidden");
    barTxt.textContent = `第 1 步：正在将 ${filesArr.length} 条录音转化为文字…`;

    const fd = new FormData();
    fd.append("date", $("#newRecDate").value || todayStr());
    for (const f of filesArr) fd.append("files", f);

    try {
      const trRes = await api("/api/workbench/recordings/transcribe", { method: "POST", body: fd });
      const createdList = trRes.created || [];
      if (!createdList.length) throw new Error("未收到转写结果");

      for (const rec of createdList) {
        upsertSidebarRecordingMeta(rec, 0);
      }

      // 逐条执行客观总结 + 提炼要点 + AI 自动重命名标题
      let firstFinishedId = createdList[0].id;
      for (let i = 0; i < createdList.length; i++) {
        const rec = createdList[i];
        barTxt.textContent = `第 2 步（${i + 1}/${createdList.length}）：正在总结内容并自动重命名「${rec.orig_filename || rec.title}」…`;
        const sumRes = await api(`/api/workbench/recordings/${rec.id}/summarize`, {
          method: "POST",
          json: { keepManualTitle: false },
        });
        if (sumRes.recording) {
          upsertSidebarRecordingMeta(sumRes.recording, 0);
          if (i === 0) firstFinishedId = sumRes.recording.id;
        }
      }

      bar.classList.add("hidden");
      await selectRecording(firstFinishedId);
      toast("已完成录音转文字、内容总结与自动重命名归档！");
    } catch (e) {
      bar.classList.add("hidden");
      toast(e.message);
    }
  }

  async function handleCreateFromPastedText() {
    const raw = $("#newPasteTextInput").value.trim();
    if (countChars(raw) < 15) {
      toast("请粘贴至少 15 字以上的录音文字或会议内容");
      $("#newPasteTextInput").focus();
      return;
    }
    const bar = $("#uploadProgressBar");
    const barTxt = $("#uploadProgressText");
    const btn = $("#btnCreateFromPaste");
    btn.disabled = true;
    bar.classList.remove("hidden");
    barTxt.textContent = "正在客观总结要点并 AI 自动重命名归档…";

    try {
      const cr = await api("/api/workbench/recordings/create-text", {
        method: "POST",
        json: {
          date: $("#newRecDate").value || todayStr(),
          transcript: raw,
          origFilename: "粘贴文字录入",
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
      toast("已自动重命名标题并归入左侧日期栏！");
    } catch (e) {
      bar.classList.add("hidden");
      toast(e.message);
    } finally {
      btn.disabled = false;
    }
  }

  // ================= 4. 单条录音工作台（客观唯一总结 + 多语气版本稿件） =================

  async function selectRecording(recId) {
    try {
      const data = await api(`/api/workbench/recordings/${recId}`);
      state.viewMode = "recording";
      state.currentRec = data.recording;
      state.recDrafts = data.drafts || [];
      state.activeDraftId = state.recDrafts[0]?.id || null;

      // 切换录音时，框 03 默认回到当前用户登录设定的默认语气 Skill
      if (state.profile?.defaultSkillId) {
        state.activeGenSkillId = state.profile.defaultSkillId;
      }

      const kps = Array.isArray(state.currentRec.keypoints) ? state.currentRec.keypoints : [];
      state.keypoints = kps.map((k, idx) => ({
        id: k.id || `kp_${idx + 1}`,
        title: k.title || "",
        detail: k.detail || "",
        checked: true, // 默认勾选全部核心要点，也可自由取消勾选只讲单点
      }));

      $("#uploadView").classList.add("hidden");
      $("#recordingView").classList.remove("hidden");

      renderCurrentRecordingHeader();
      renderObjectiveBoxes();
      renderToneSkillsBar();
      renderDraftsPanel();
      renderSidebarDateList();
    } catch (e) {
      toast(e.message);
    }
  }

  function renderCurrentRecordingHeader() {
    const r = state.currentRec;
    if (!r) return;
    $("#wbBreadcrumbText").textContent = `${formatFriendlyDateGroup(r.date)} · ${r.title}`;
    $("#recDateInput").value = r.date || todayStr();
    $("#recTitleInput").value = r.title || "";
    $("#recOrigFileBadge").textContent = r.orig_filename ? `原文件：${r.orig_filename}` : "文字归档";
    const durPart = r.duration_label ? `时长 ${r.duration_label} · ` : "";
    $("#recStatsBadge").textContent = `${durPart}${(r.char_count || 0).toLocaleString()} 字`;

    const playerWrap = $("#audioPlayerWrap");
    const audioEl = $("#recAudioPlayer");
    if (r.has_audio) {
      playerWrap.classList.remove("hidden");
      audioEl.src = `/api/workbench/recordings/${r.id}/audio?ws=${encodeURIComponent(state.wsId)}`;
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
    $("#recSummaryInput").value = r.summary || "";
    renderKeypointsList();
  }

  function renderKeypointsList() {
    const box = $("#keypointsContainer");
    const total = state.keypoints.length;
    const checkedCnt = state.keypoints.filter((k) => k.checked).length;
    $("#kpCountBadge").textContent = `${total} 条要点`;
    $("#kpSelectedLabel").textContent = `已勾选 ${checkedCnt} / ${total} 条`;
    $("#btnToggleAllKps").textContent = checkedCnt === total && total > 1 ? "只选第 1 条" : "全选要点";

    if (!total) {
      box.innerHTML = `<div class="empty-placeholder">点击左侧「🔄 重新总结并命名」即可自动提炼核心要点</div>`;
      return;
    }

    box.innerHTML = state.keypoints
      .map(
        (kp, i) => `
        <div class="kp-item ${kp.checked ? "checked" : ""}" data-kpid="${esc(kp.id)}">
          <input type="checkbox" ${kp.checked ? "checked" : ""} aria-label="要点 ${i + 1}" />
          <div class="kp-content">
            <div class="kp-title">要点 ${i + 1}：${esc(kp.title)}</div>
            ${kp.detail ? `<div class="kp-detail">${esc(kp.detail)}</div>` : ""}
          </div>
          <button type="button" class="kp-remove" data-del-kp="${esc(kp.id)}" title="移除要点">✕</button>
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
        if (!quiet) toast("已保存更新");
      }
    } catch (e) {
      toast(e.message);
    }
  }

  async function runAiAutoRename() {
    if (!state.currentRec) return;
    const btn = $("#btnAiAutoRename");
    btn.disabled = true;
    btn.textContent = "命名中…";
    try {
      const res = await api(`/api/workbench/recordings/${state.currentRec.id}/auto-rename`, { method: "POST" });
      if (res.recording) {
        state.currentRec = Object.assign({}, state.currentRec, res.recording);
        upsertSidebarRecordingMeta(state.currentRec);
        renderCurrentRecordingHeader();
        toast(`已自动重命名为：「${res.title}」`);
      }
    } catch (e) {
      toast(e.message);
    } finally {
      btn.disabled = false;
      btn.textContent = "✨ AI 重新命名";
    }
  }

  async function runResummarizeCurrent() {
    if (!state.currentRec) return;
    const raw = $("#recTranscriptInput").value.trim();
    if (countChars(raw) < 15) return toast("原文过短，无法总结");
    const btn = $("#btnResummarize");
    btn.disabled = true;
    btn.textContent = "总结命名中…";
    try {
      const res = await api(`/api/workbench/recordings/${state.currentRec.id}/summarize`, {
        method: "POST",
        json: { transcript: raw, keepManualTitle: false },
      });
      if (res.recording) {
        state.currentRec = res.recording;
        state.keypoints = (res.recording.keypoints || []).map((k, i) => ({
          id: k.id || `kp_${i + 1}`,
          title: k.title || "",
          detail: k.detail || "",
          checked: true,
        }));
        upsertSidebarRecordingMeta(state.currentRec);
        renderCurrentRecordingHeader();
        renderObjectiveBoxes();
        toast("已重新总结要点并更新标题！");
      }
    } catch (e) {
      toast(e.message);
    } finally {
      btn.disabled = false;
      btn.textContent = "🔄 重新总结并命名";
    }
  }

  // ================= 5. 框 03：选择个人语气 Skill & 新建/上传语气 Skill =================

  function renderToneSkillsBar() {
    const grid = $("#toneSkillsBar");
    const myDefId = state.profile?.defaultSkillId;
    const activeSk = state.toneSkills.find((g) => g.id === state.activeGenSkillId);
    $("#currentGenSkillBadge").textContent = activeSk ? `当前选中：${activeSk.name}` : "请选择语气 Skill";

    // 把用户登录绑定的「我的默认语气 Skill」排在第一位，方便一眼看到
    const ordered = [...state.toneSkills].sort((a, b) => {
      if (a.id === myDefId) return -1;
      if (b.id === myDefId) return 1;
      const aMine = a.isMine || !a.is_preset ? 0 : 1;
      const bMine = b.isMine || !b.is_preset ? 0 : 1;
      return aMine - bMine;
    });

    grid.innerHTML = ordered
      .map((g) => {
        const isSel = g.id === state.activeGenSkillId;
        const isMyDef = g.id === myDefId;
        const isMine = g.isMine || !g.is_preset;
        const badgeClass = isMyDef ? "my-default" : isMine ? "mine" : "";
        const badgeText = isMyDef ? "★ 我的默认语气" : isMine ? "我的自定义语气" : "内置语气";
        return `
          <div class="skill-card ${isSel ? "selected" : ""}" data-gen-sid="${g.id}">
            <div>
              <div class="skill-card-top">
                <span class="skill-tag ${badgeClass}">${esc(badgeText)}</span>
                <span class="skill-sel-text">${isSel ? "✓ 本次使用" : "点击切换"}</span>
              </div>
              <div class="skill-card-name">${esc(g.name)}</div>
              <div class="skill-card-desc">${esc(g.tagline || g.tone_keywords || "")}</div>
            </div>
            <div class="skill-card-foot">
              <button type="button" class="skill-edit-btn" data-edit-sid="${g.id}">查看/编辑</button>
            </div>
          </div>`;
      })
      .join("");

    grid.querySelectorAll("[data-gen-sid]").forEach((card) => {
      card.addEventListener("click", (e) => {
        if (e.target.closest("[data-edit-sid]")) return;
        state.activeGenSkillId = Number(card.dataset.genSid);
        renderToneSkillsBar();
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
      $("#skillEditorHeading").textContent = skill.is_preset
        ? `基于「${skill.name}」修改并另存为我的语气 Skill`
        : `编辑语气 Skill：${skill.name}`;
      $("#editSkillId").value = skill.id;
      $("#editSkillName").value = skill.name || "";
      $("#editSkillTagline").value = skill.tagline || "";
      $("#editSkillContent").value = skill.content_md || "";
      $("#btnDeleteSkill").classList.toggle("hidden", Boolean(skill.is_preset));
    } else {
      $("#skillEditorHeading").textContent = "新建我的个人语气 Skill";
      $("#editSkillId").value = "";
      $("#editSkillName").value = "";
      $("#editSkillTagline").value = "";
      $("#editSkillContent").value = "";
      $("#btnDeleteSkill").classList.add("hidden");
    }
    $("#editSkillName").focus();
  }

  async function uploadSkillFiles(fileList, bindAsLoginDefault = true) {
    if (!fileList || !fileList.length) return;
    const fd = new FormData();
    for (const f of fileList) fd.append("files", f);
    fd.append("uploadMode", "direct");
    fd.append("shareGlobal", "true");

    try {
      const res = await api("/api/genes/upload", { method: "POST", body: fd });
      state.toneSkills = res.genes || [];
      const newId = res.created?.[0]?.id;
      if (newId) {
        state.activeGenSkillId = newId;
        state.loginTempSkillId = newId;
        if (bindAsLoginDefault) {
          state.profile = Object.assign({}, state.profile || { userName: "我的工作台" }, { defaultSkillId: newId });
          localStorage.setItem(PROFILE_KEY, JSON.stringify(state.profile));
          renderProfileFooter();
        }
      }
      renderToneSkillsBar();
      if (!$("#loginSkillModal").classList.contains("hidden")) renderLoginSkillsPicker();
      toast(`已导入语气 Skill：「${res.created?.[0]?.name || "成功"}」`);
    } catch (e) {
      toast(e.message);
    }
  }

  async function saveSkillFromDrawer() {
    const name = $("#editSkillName").value.trim();
    const content = $("#editSkillContent").value.trim();
    if (!name || !content) return toast("请填写语气 Skill 名称和规则内容");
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
          is_shared: $("#chkShareSkillGlobal").checked,
        },
      });
      state.toneSkills = res.genes || [];
      state.activeGenSkillId = res.savedGeneId;
      if ($("#chkSetAsMyDefault").checked) {
        state.profile = Object.assign({}, state.profile || { userName: "我的工作台" }, {
          defaultSkillId: res.savedGeneId,
        });
        localStorage.setItem(PROFILE_KEY, JSON.stringify(state.profile));
        renderProfileFooter();
      }
      $("#skillEditorDrawer").classList.add("hidden");
      renderToneSkillsBar();
      toast("已保存个人语气 Skill！");
    } catch (e) {
      toast(e.message);
    }
  }

  async function distillSkillFromDrawer() {
    const content = $("#editSkillContent").value.trim();
    if (content.length < 20) return toast("请先贴入 1–2 篇代表你语气的样稿或写下至少 20 字风格说明");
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
          shareGlobal: $("#chkShareSkillGlobal").checked,
        },
      });
      state.toneSkills = res.genes || [];
      state.activeGenSkillId = res.newGeneId;
      if ($("#chkSetAsMyDefault").checked) {
        state.profile = Object.assign({}, state.profile || { userName: "我的工作台" }, {
          defaultSkillId: res.newGeneId,
        });
        localStorage.setItem(PROFILE_KEY, JSON.stringify(state.profile));
        renderProfileFooter();
      }
      $("#skillEditorDrawer").classList.add("hidden");
      renderToneSkillsBar();
      toast("已从样稿提炼出你的专属语气 Skill！");
    } catch (e) {
      toast(e.message);
    } finally {
      btn.disabled = false;
      btn.textContent = "✨ 从样稿自动提炼";
    }
  }

  // ================= 6. 框 04：按不同语气 Skill 生成多版逐字稿 & 标签页切换 =================

  function getActiveDraft() {
    return state.recDrafts.find((d) => d.id === state.activeDraftId) || null;
  }

  function renderDraftsPanel() {
    const tabsBar = $("#draftTabsBar");
    const delBtn = $("#btnDeleteCurrentDraft");
    const active = getActiveDraft();

    if (!state.recDrafts.length) {
      tabsBar.innerHTML = "";
      $("#draftEditorBody").value = "";
      $("#activeDraftSkillPill").textContent = "尚未生成稿件";
      $("#draftWordStats").textContent = "0 字 · 约 0 秒";
      delBtn.classList.add("hidden");
      return;
    }

    delBtn.classList.remove("hidden");
    tabsBar.innerHTML = state.recDrafts
      .map((d) => {
        const isAct = d.id === state.activeDraftId;
        return `
          <button type="button" class="draft-tab-btn ${isAct ? "active" : ""}" data-did="${d.id}">
            <span>🗣️ ${esc(d.gene_label || "默认语气")}</span>
            <span class="draft-tab-sub">${d.char_count || countChars(d.body_text)}字</span>
          </button>`;
      })
      .join("");

    tabsBar.querySelectorAll(".draft-tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeDraftId = Number(btn.dataset.did);
        renderDraftsPanel();
      });
    });

    if (active) {
      $("#draftEditorBody").value = active.body_text || "";
      $("#activeDraftSkillPill").textContent = `语气：${active.gene_label || "内置 Skill"}`;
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
      toast("请输入你对当前稿件的微调要求");
      $("#reviseDraftInput").focus();
      return;
    }

    // 如果是微调已有某版稿件，沿用该版稿件对应的语气 Skill；如果是点「生成逐字稿」，使用框 03 当前选中的语气 Skill 新增一版标签页！
    let skillIdsToUse = state.activeGenSkillId ? [state.activeGenSkillId] : [];
    if (isRevise && curDraft?.gene_ids?.length) {
      skillIdsToUse = curDraft.gene_ids;
    }

    const checkedKps = state.keypoints.filter((k) => k.checked);
    const pointsToUse = checkedKps.length ? checkedKps : state.keypoints;

    state.isStreaming = true;
    $("#btnGenerateNewDraft").disabled = true;
    $("#btnReviseCurrentDraft").disabled = true;
    $("#draftStreamBar").classList.remove("hidden");

    const chosenSk = state.toneSkills.find((g) => g.id === skillIdsToUse[0]);
    $("#draftStreamText").textContent = `正在以「${chosenSk?.name || "所选语气"}」+ 底层自媒体传播底座撰写逐字稿…`;
    if (!isRevise) $("#draftEditorBody").value = "";
    $("#draftSectionBox").scrollIntoView({ behavior: "smooth", block: "nearest" });

    try {
      const resp = await fetch("/api/workflow/generate-stream", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Workspace-Id": state.wsId,
        },
        body: JSON.stringify({
          recordingId: state.currentRec.id,
          targetDraftId: isRevise && curDraft ? curDraft.id : null,
          geneIds: skillIdsToUse,
          title: state.currentRec.title || "口播逐字稿",
          summary: $("#recSummaryInput").value.trim(),
          selectedPoints: pointsToUse,
          transcript: $("#recTranscriptInput").value.trim(),
          userNote: $("#genExtraNoteInput").value.trim(),
          revisePreviousText: revisePrev,
          reviseInstruction: reviseInst,
        }),
      });

      if (!resp.ok || !resp.body) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.error || `生成失败 (${resp.status})`);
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
            $("#draftStreamText").textContent = payload.message || "生成中…";
          } else if (ev === "delta") {
            if (isRevise && streamed === "") $("#draftEditorBody").value = "";
            streamed += payload.text || "";
            $("#draftEditorBody").value = streamed;
            updateDraftStatsDisplay();
          } else if (ev === "done") {
            const saved = payload.draft;
            if (saved) {
              const exIdx = state.recDrafts.findIndex((x) => x.id === saved.id);
              if (exIdx !== -1) state.recDrafts.splice(exIdx, 1, saved);
              else state.recDrafts.unshift(saved);
              state.activeDraftId = saved.id;
              upsertSidebarRecordingMeta(state.currentRec, state.recDrafts.length);
              renderDraftsPanel();
            }
            if (isRevise) $("#reviseDraftInput").value = "";
            toast(`已生成「${saved?.gene_label || "新版本"}」逐字稿！`);
          } else if (ev === "error") {
            throw new Error(payload.error || "生成中断");
          }
        }
      }
    } catch (e) {
      toast(e.message);
    } finally {
      state.isStreaming = false;
      $("#btnGenerateNewDraft").disabled = false;
      $("#btnReviseCurrentDraft").disabled = false;
      $("#draftStreamBar").classList.add("hidden");
    }
  }

  // ================= 7. 事件绑定 =================

  function bindEvents() {
    // 左侧与顶栏：上传新录音 & 搜索 & 个人默认语气切换
    $("#btnNewRecordingView").addEventListener("click", switchToUploadView);
    $("#btnTopUploadQuick").addEventListener("click", switchToUploadView);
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

    $("#btnSwitchProfile").addEventListener("click", openLoginSkillModal);
    $("#btnCloseLoginModal").addEventListener("click", () => $("#loginSkillModal").classList.add("hidden"));
    $("#btnConfirmLoginSkill").addEventListener("click", confirmLoginSkillSelection);
    $("#loginUploadSkillInput").addEventListener("change", (e) => {
      if (e.target.files.length) uploadSkillFiles(e.target.files, true);
      e.target.value = "";
    });

    // 查看统一底层自媒体传播 Skill
    function formatSimpleMd(str) {
      return esc(str)
        .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
        .replace(/`([^`]+)`/g, "<code>$1</code>");
    }
    $("#btnViewBasePropagation").addEventListener("click", () => {
      $("#baseSkillsReadonlyList").innerHTML = state.propagationBaseSkills
        .filter((b) => b.is_enabled)
        .map(
          (b) => `
          <div class="base-skill-read-card">
            <h4>🏛️ ${esc(b.name)}</h4>
            <div class="muted-xs">${esc(b.description)}</div>
            <pre>${formatSimpleMd(b.content_md)}</pre>
          </div>`
        )
        .join("");
      $("#basePropagationModal").classList.remove("hidden");
    });
    const closeBaseModal = () => $("#basePropagationModal").classList.add("hidden");
    $("#btnCloseBaseModal").addEventListener("click", closeBaseModal);
    $("#btnDoneBaseModal").addEventListener("click", closeBaseModal);

    // 上传录音拖拽区 & 粘贴文字归档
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
    $("#btnCreateFromPaste").addEventListener("click", handleCreateFromPastedText);

    // 录音标题点击重命名、改归属日期、AI重新命名、删除录音
    $("#recTitleInput").addEventListener("change", () => {
      const val = $("#recTitleInput").value.trim();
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
      if (!confirm(`确定删除录音「${state.currentRec.title}」及其全部逐字稿吗？`)) return;
      try {
        const delId = state.currentRec.id;
        await api(`/api/workbench/recordings/${delId}/delete`, { method: "POST" });
        state.recordings = state.recordings.filter((x) => x.id !== delId);
        state.currentRec = null;
        if (state.recordings.length) await selectRecording(state.recordings[0].id);
        else switchToUploadView();
        toast("已删除该条录音");
      } catch (e) {
        toast(e.message);
      }
    });

    // 框 01 & 框 02：原文编辑、重新总结、要点勾选与添加
    $("#btnCopyTranscript").addEventListener("click", async () => {
      const t = $("#recTranscriptInput").value.trim();
      if (!t) return toast("原文为空");
      await navigator.clipboard.writeText(t);
      toast("已复制录音原文");
    });
    $("#btnSaveTranscript").addEventListener("click", () => {
      saveRecordingFields({ raw_transcript: $("#recTranscriptInput").value.trim() }, false);
    });
    $("#btnResummarize").addEventListener("click", runResummarizeCurrent);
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

    // 框 03：语气 Skill 上传、新建、保存、提炼、删除
    $("#uploadSkillFileInput").addEventListener("change", (e) => {
      if (e.target.files.length) uploadSkillFiles(e.target.files, false);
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
      if (!sid || !confirm("确定删除该自定义语气 Skill 吗？")) return;
      try {
        const res = await api(`/api/genes/${sid}/delete`, { method: "POST" });
        state.toneSkills = res.genes || [];
        syncProfileWithSkills();
        renderProfileFooter();
        renderToneSkillsBar();
        $("#skillEditorDrawer").classList.add("hidden");
        toast("已删除该语气 Skill");
      } catch (e) {
        toast(e.message);
      }
    });

    // 框 04：生成新语气稿件、微调当前版、复制、保存、下载、删除单版、提词器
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
      if (!txt) return toast("暂无逐字稿可复制");
      await navigator.clipboard.writeText(txt);
      toast("已复制当前版本逐字稿！");
    });

    $("#btnSaveDraftManual").addEventListener("click", async () => {
      const cur = getActiveDraft();
      const txt = $("#draftEditorBody").value.trim();
      if (!cur || !txt) return toast("暂无已生成的稿件可保存");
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
        toast("已保存该版逐字稿修改");
      } catch (e) {
        toast(e.message);
      }
    });

    $("#btnDownloadDraftTxt").addEventListener("click", () => {
      const txt = $("#draftEditorBody").value.trim();
      if (!txt) return toast("暂无内容可下载");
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
      if (!cur || !confirm(`确定删除「${cur.gene_label}」这一版逐字稿吗？`)) return;
      try {
        await api(`/api/drafts/${cur.id}/delete`, { method: "POST" });
        state.recDrafts = state.recDrafts.filter((x) => x.id !== cur.id);
        state.activeDraftId = state.recDrafts[0]?.id || null;
        if (state.currentRec) upsertSidebarRecordingMeta(state.currentRec, state.recDrafts.length);
        renderDraftsPanel();
        toast("已删除该版逐字稿");
      } catch (e) {
        toast(e.message);
      }
    });

    // 全屏提词器
    $("#btnOpenTeleprompter").addEventListener("click", () => {
      const txt = $("#draftEditorBody").value.trim();
      if (!txt) return toast("请先生成逐字稿");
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

    // 模型设置弹窗
    $("#btnOpenSettings").addEventListener("click", () => {
      $("#cfgBaseUrl").value = state.engineStatus.baseUrl || "";
      $("#cfgModel").value = state.engineStatus.model || "";
      $("#cfgAsrMode").value = state.engineStatus.asrMode || "auto";
      $("#cfgApiKey").value = "";
      $("#settingsModal").classList.remove("hidden");
    });
    const closeSettings = () => $("#settingsModal").classList.add("hidden");
    $("#btnCloseSettings").addEventListener("click", closeSettings);
    $("#btnCancelSettings").addEventListener("click", closeSettings);
    $("#btnSaveSettings").addEventListener("click", async () => {
      try {
        const res = await api("/api/settings/model", {
          method: "POST",
          json: {
            adminPasscode: $("#cfgAdminPass").value.trim(),
            baseUrl: $("#cfgBaseUrl").value.trim(),
            model: $("#cfgModel").value.trim(),
            asrMode: $("#cfgAsrMode").value,
            apiKey: $("#cfgApiKey").value.trim(),
          },
        });
        state.engineStatus.hasApiKey = res.hasApiKey;
        state.engineStatus.baseUrl = $("#cfgBaseUrl").value.trim();
        state.engineStatus.model = $("#cfgModel").value.trim();
        state.engineStatus.asrMode = $("#cfgAsrMode").value;
        renderEngineStatus();
        closeSettings();
        toast("设置已保存");
      } catch (e) {
        toast(e.message);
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
