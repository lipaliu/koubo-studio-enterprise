/* Koubo · Box-to-Box 5-Node Workflow Frontend (app.js)
 * 流程：框01 上传录音 -> 框02 转化为文字 -> 框03 总结与提炼要点 -> 框04 内置自己的 Skill -> 框05 生成逐字稿
 */
(() => {
  const WS_KEY = "koubo_v2_workspace_id";
  const SKILL_KEY = "koubo_v3_builtin_skill_id";

  function getOrCreateWorkspaceId() {
    let ws = localStorage.getItem(WS_KEY);
    if (!ws || ws.length < 6) {
      ws = "ws_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      localStorage.setItem(WS_KEY, ws);
    }
    return ws;
  }

  const state = {
    wsId: getOrCreateWorkspaceId(),
    engineStatus: {},
    skills: [],
    selectedSkillId: Number(localStorage.getItem(SKILL_KEY) || 0) || null,

    recordingTitle: "",
    audioRelPath: "",
    durationLabel: "",
    asrEngine: "",
    recordingId: null,

    keypoints: [], // [{ id, title, detail, checked }]
    sessionDrafts: [], // drafts generated in current workflow session
    currentDraftId: null,
    isStreaming: false,

    historyTab: "recordings",
    historyRecordings: [],
    historyDrafts: [],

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

  function setBoxStatus(boxNum, mode, label) {
    const box = $(`#box${boxNum}`);
    const badge = $(`#statusBox${boxNum}`);
    const mapNode = $(`.map-node[data-step="${boxNum}"]`);
    if (box) {
      box.classList.toggle("is-working", mode === "working");
      box.classList.toggle("is-ready", mode === "ready");
    }
    if (badge && label) {
      badge.textContent = label;
      badge.className =
        "wf-state" +
        (mode === "working" ? " wf-state-working" : mode === "ready" ? " wf-state-ready" : "");
    }
    if (mapNode) {
      mapNode.classList.toggle("done", mode === "ready");
      mapNode.classList.toggle("active", mode === "working");
    }
  }

  // ================= 0. 初始化加载 =================

  async function boot() {
    try {
      const data = await api("/api/bootstrap");
      state.engineStatus = data.engineStatus || {};
      state.skills = data.genes || [];
      ensureDefaultSkillSelected();
      renderEngineBadge();
      renderSkillsGrid();
    } catch (e) {
      toast("连接服务失败：" + e.message);
    }
  }

  function ensureDefaultSkillSelected() {
    const validIds = new Set(state.skills.map((g) => g.id));
    if (state.selectedSkillId && validIds.has(state.selectedSkillId)) return;
    // 优先默认选中用户自己上传/新建的内置 Skill
    const mine = state.skills.find((g) => g.isMine || !g.is_preset);
    if (mine) {
      state.selectedSkillId = mine.id;
    } else if (state.skills.length) {
      state.selectedSkillId = state.skills[0].id;
    }
    if (state.selectedSkillId) {
      localStorage.setItem(SKILL_KEY, String(state.selectedSkillId));
    }
  }

  function renderEngineBadge() {
    const badge = $("#engineBadge");
    const txt = $("#engineBadgeText");
    if (state.engineStatus.hasApiKey) {
      badge.classList.add("ok");
      badge.title = `当前模型：${state.engineStatus.model || "在线"}`;
      txt.textContent = "已就绪";
    } else {
      badge.classList.remove("ok");
      txt.textContent = "待配置";
    }
  }

  // ================= 框 01 -> 框 02：上传录音并转化为文字 =================

  async function handleAudioUpload(fileList) {
    if (!fileList || !fileList.length) return;

    const filesArr = Array.from(fileList);
    const listEl = $("#uploadedFilesList");
    listEl.classList.remove("hidden");
    listEl.innerHTML = filesArr
      .map((f) => `<span class="file-chip">🎙️ ${esc(f.name)}（转写中…）</span>`)
      .join("");

    setBoxStatus(1, "working", `正在接收 ${filesArr.length} 个文件…`);
    setBoxStatus(2, "working", "语音转文字中…");
    $("#conn1Label").classList.add("running");
    $("#conn1Label").textContent = "↓ 正在将录音转化为文字…";

    const fd = new FormData();
    for (const f of filesArr) fd.append("files", f);

    try {
      const res = await api("/api/workflow/transcribe", { method: "POST", body: fd });
      state.recordingTitle = res.title || "";
      state.audioRelPath = res.audioRelPath || "";
      state.durationLabel = res.durationLabel || "";
      state.asrEngine = res.asrEngine || "";

      listEl.innerHTML = (res.files || [])
        .map(
          (f) =>
            `<span class="file-chip">✓ ${esc(f.name)}${f.duration ? ` · ${esc(f.duration)}` : ""} · ${f.chars || 0} 字</span>`
        )
        .join("");

      $("#transcriptInput").value = res.transcript || "";
      updateTranscriptCount();

      setBoxStatus(1, "ready", "已上传 ✓");
      setBoxStatus(2, "ready", `已转出 ${res.charCount || 0} 字 ✓`);
      $("#conn1Label").classList.remove("running");
      $("#conn1Label").textContent = "↓ 已转化为文字";

      // 自动顺流进入框 03：总结并提炼要点！
      await runSummarizeAndExtract();
    } catch (e) {
      setBoxStatus(1, "idle", "上传失败");
      setBoxStatus(2, "idle", "转写未完成");
      $("#conn1Label").classList.remove("running");
      $("#conn1Label").textContent = "↓ 语音转化为文字";
      toast(e.message);
    }
  }

  function updateTranscriptCount() {
    const n = countChars($("#transcriptInput").value);
    $("#transcriptCharCount").textContent = `${n.toLocaleString()} 字`;
    if (n >= 15) {
      setBoxStatus(2, "ready", `${n.toLocaleString()} 字`);
    }
  }

  // ================= 框 02 -> 框 03：总结内容 & 提炼要点 =================

  async function runSummarizeAndExtract() {
    const raw = $("#transcriptInput").value.trim();
    if (countChars(raw) < 15) {
      toast("请先在框 01 上传录音，或在框 02 粘贴至少 15 字的文字内容");
      $("#transcriptInput").focus();
      return;
    }

    const btn = $("#btnRunSummarize");
    btn.disabled = true;
    btn.textContent = "正在总结与提炼要点…";
    setBoxStatus(3, "working", "AI 正在提炼要点…");
    $("#conn2Label").classList.add("running");
    $("#conn2Label").textContent = "↓ 正在总结并提炼要点…";

    try {
      const data = await api("/api/workflow/summarize", {
        method: "POST",
        json: {
          transcript: raw,
          title: state.recordingTitle || "录音素材",
          audioRelPath: state.audioRelPath,
          durationLabel: state.durationLabel,
          asrEngine: state.asrEngine || "text_paste",
        },
      });
      const r = data.result || {};
      state.recordingId = r.recordingId || null;
      state.recordingTitle = r.title || state.recordingTitle;
      $("#summaryInput").value = r.summary || "";

      const kps = Array.isArray(r.keypoints) ? r.keypoints : [];
      state.keypoints = kps.map((k, idx) => ({
        id: k.id || `kp_${idx + 1}`,
        title: k.title || "",
        detail: k.detail || "",
        checked: idx === 0, // 默认勾选第一条最核心要点，用户可随时多选或切换
      }));

      renderKeypoints();
      setBoxStatus(3, "ready", `已提炼 ${state.keypoints.length} 条要点 ✓`);
      $("#conn2Label").classList.remove("running");
      $("#conn2Label").textContent = "↓ 总结与要点已就绪";
    } catch (e) {
      setBoxStatus(3, "idle", "提炼失败");
      $("#conn2Label").classList.remove("running");
      $("#conn2Label").textContent = "↓ 总结内容并提炼要点";
      toast(e.message);
    } finally {
      btn.disabled = false;
      btn.textContent = "总结并提炼要点 ↓";
    }
  }

  function renderKeypoints() {
    const box = $("#keypointsList");
    const selectAllBtn = $("#btnSelectAllPoints");

    if (!state.keypoints.length) {
      box.innerHTML = `<div class="empty-placeholder">上传录音或点击「总结并提炼要点」后，提炼出的要点会列在这里</div>`;
      selectAllBtn.classList.add("hidden");
      $("#selectedPointsCount").textContent = "已选 0 条";
      return;
    }

    selectAllBtn.classList.remove("hidden");
    const allChecked = state.keypoints.every((k) => k.checked);
    selectAllBtn.textContent = allChecked ? "只选第 1 条" : "全选所有要点";

    const checkedCnt = state.keypoints.filter((k) => k.checked).length;
    $("#selectedPointsCount").textContent = `已勾选 ${checkedCnt} / ${state.keypoints.length} 条`;

    box.innerHTML = state.keypoints
      .map(
        (kp, i) => `
        <div class="kp-item ${kp.checked ? "checked" : ""}" data-kpid="${esc(kp.id)}">
          <input type="checkbox" ${kp.checked ? "checked" : ""} aria-label="选择要点 ${i + 1}" />
          <div class="kp-content">
            <div class="kp-title">要点 ${i + 1}：${esc(kp.title)}</div>
            ${kp.detail ? `<div class="kp-detail">${esc(kp.detail)}</div>` : ""}
          </div>
          <button type="button" class="kp-remove" data-del-kp="${esc(kp.id)}" title="移除此条">✕</button>
        </div>`
      )
      .join("");

    box.querySelectorAll(".kp-item").forEach((row) => {
      row.addEventListener("click", (e) => {
        if (e.target.closest("[data-del-kp]")) return;
        const id = row.dataset.kpid;
        const item = state.keypoints.find((x) => x.id === id);
        if (item) {
          item.checked = !item.checked;
          renderKeypoints();
        }
      });
    });

    box.querySelectorAll("[data-del-kp]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        state.keypoints = state.keypoints.filter((x) => x.id !== btn.dataset.delKp);
        renderKeypoints();
      });
    });
  }

  function addCustomPoint() {
    const inp = $("#customPointInput");
    const val = inp.value.trim();
    if (!val) return;
    state.keypoints.push({
      id: "kp_custom_" + Date.now(),
      title: val,
      detail: "",
      checked: true,
    });
    inp.value = "";
    renderKeypoints();
    setBoxStatus(3, "ready", `共 ${state.keypoints.length} 条要点 ✓`);
  }

  // ================= 框 04：内置自己的 Skill =================

  function getSelectedSkill() {
    return state.skills.find((g) => g.id === state.selectedSkillId) || null;
  }

  function renderSkillsGrid() {
    const grid = $("#skillsGrid");
    const active = getSelectedSkill();
    if (active) {
      $("#activeSkillBadge").textContent = `当前内置：${active.name}`;
      $(`.map-node[data-step="4"]`).classList.add("done");
    }

    if (!state.skills.length) {
      grid.innerHTML = `<div class="empty-placeholder">暂无 Skill，请点击右上角上传或新建你的专属写稿 Skill</div>`;
      return;
    }

    grid.innerHTML = state.skills
      .map((g) => {
        const isSel = g.id === state.selectedSkillId;
        const isMine = g.isMine || !g.is_preset;
        return `
          <div class="skill-card ${isSel ? "selected" : ""}" data-sid="${g.id}">
            <div>
              <div class="skill-card-top">
                <span class="skill-owner-tag ${isMine ? "mine" : ""}">${isMine ? "我的内置 Skill" : "预设模板"}</span>
                <span class="skill-active-mark">${isSel ? "✓ 已启用" : "点击启用"}</span>
              </div>
              <div class="skill-card-name">${esc(g.name)}</div>
              <div class="skill-card-desc">${esc(g.tagline || g.tone_keywords || "专属写稿语感与结构规则")}</div>
            </div>
            <div class="skill-card-foot">
              <button type="button" class="skill-edit-btn" data-edit-sid="${g.id}">查看/编辑</button>
            </div>
          </div>`;
      })
      .join("");

    grid.querySelectorAll(".skill-card").forEach((card) => {
      card.addEventListener("click", (e) => {
        if (e.target.closest("[data-edit-sid]")) return;
        state.selectedSkillId = Number(card.dataset.sid);
        localStorage.setItem(SKILL_KEY, String(state.selectedSkillId));
        renderSkillsGrid();
      });
    });

    grid.querySelectorAll("[data-edit-sid]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const g = state.skills.find((x) => x.id === Number(btn.dataset.editSid));
        if (g) openSkillCreator(g);
      });
    });
  }

  function openSkillCreator(skill = null) {
    const drawer = $("#skillCreatorDrawer");
    drawer.classList.remove("hidden");
    if (skill) {
      $("#skillCreatorTitle").textContent = skill.is_preset
        ? `基于「${skill.name}」另存为我的内置 Skill`
        : `编辑我的 Skill：${skill.name}`;
      $("#editSkillId").value = skill.id;
      $("#skillNameInput").value = skill.name || "";
      $("#skillTaglineInput").value = skill.tagline || "";
      $("#skillContentInput").value = skill.content_md || "";
      $("#chkShareSkill").checked = Boolean(skill.is_shared && !skill.is_preset);
      $("#btnDeleteSkill").classList.toggle("hidden", Boolean(skill.is_preset));
    } else {
      $("#skillCreatorTitle").textContent = "新建我的内置写稿 Skill";
      $("#editSkillId").value = "";
      $("#skillNameInput").value = "";
      $("#skillTaglineInput").value = "";
      $("#skillContentInput").value = "";
      $("#chkShareSkill").checked = false;
      $("#btnDeleteSkill").classList.add("hidden");
    }
    $("#skillNameInput").focus();
  }

  async function uploadSkillFiles(fileList) {
    if (!fileList || !fileList.length) return;
    const fd = new FormData();
    for (const f of fileList) fd.append("files", f);
    fd.append("uploadMode", "direct");
    fd.append("shareGlobal", "false");

    try {
      toast("正在导入你的本地 Skill 文件…");
      const res = await api("/api/genes/upload", { method: "POST", body: fd });
      state.skills = res.genes || [];
      const created = res.created || [];
      if (created.length) {
        state.selectedSkillId = created[0].id;
        localStorage.setItem(SKILL_KEY, String(state.selectedSkillId));
      }
      renderSkillsGrid();
      toast(`已内置你的专属 Skill：「${created[0]?.name || "导入成功"}」`);
    } catch (e) {
      toast(e.message);
    }
  }

  async function saveSkillDirect() {
    const name = $("#skillNameInput").value.trim();
    const content = $("#skillContentInput").value.trim();
    if (!name || !content) {
      toast("请填写 Skill 名称和你的写稿规则内容");
      return;
    }
    const idVal = $("#editSkillId").value ? Number($("#editSkillId").value) : null;
    try {
      const res = await api("/api/genes/save", {
        method: "POST",
        json: {
          id: idVal,
          name,
          category: "persona",
          tagline: $("#skillTaglineInput").value.trim(),
          content_md: content,
          is_shared: $("#chkShareSkill").checked,
        },
      });
      state.skills = res.genes || [];
      state.selectedSkillId = res.savedGeneId;
      localStorage.setItem(SKILL_KEY, String(state.selectedSkillId));
      $("#skillCreatorDrawer").classList.add("hidden");
      renderSkillsGrid();
      toast("已保存并设为你的默认内置 Skill！");
    } catch (e) {
      toast(e.message);
    }
  }

  async function distillSkillFromSample() {
    const content = $("#skillContentInput").value.trim();
    if (content.length < 20) {
      toast("请先在文本框贴入 1–2 篇你的样稿，或写下至少 20 字风格描述");
      return;
    }
    const btn = $("#btnDistillSkillFromSample");
    btn.disabled = true;
    btn.textContent = "AI 正在提炼你的 Skill…";
    try {
      const res = await api("/api/genes/distill", {
        method: "POST",
        json: {
          name: $("#skillNameInput").value.trim(),
          category: "persona",
          samplesOrBrief: content,
          shareGlobal: $("#chkShareSkill").checked,
        },
      });
      state.skills = res.genes || [];
      state.selectedSkillId = res.newGeneId;
      localStorage.setItem(SKILL_KEY, String(state.selectedSkillId));
      $("#skillCreatorDrawer").classList.add("hidden");
      renderSkillsGrid();
      toast("已从样稿提炼并设为你的默认内置 Skill！");
    } catch (e) {
      toast(e.message);
    } finally {
      btn.disabled = false;
      btn.textContent = "✨ 从样稿自动提炼成 Skill";
    }
  }

  async function deleteCurrentSkill() {
    const idVal = Number($("#editSkillId").value || 0);
    if (!idVal) return;
    if (!confirm("确定删除这个自定义 Skill 吗？")) return;
    try {
      const res = await api(`/api/genes/${idVal}/delete`, { method: "POST" });
      state.skills = res.genes || [];
      state.selectedSkillId = null;
      ensureDefaultSkillSelected();
      $("#skillCreatorDrawer").classList.add("hidden");
      renderSkillsGrid();
      toast("已删除该 Skill");
    } catch (e) {
      toast(e.message);
    }
  }

  // ================= 框 04 -> 框 05：按内置 Skill 生成成片逐字稿 =================

  async function runGenerateVerbatimDraft({ isRevise = false } = {}) {
    if (state.isStreaming) return;

    const transcript = $("#transcriptInput").value.trim();
    const summary = $("#summaryInput").value.trim();
    const checkedPoints = state.keypoints.filter((k) => k.checked);
    const activePoints = checkedPoints.length ? checkedPoints : state.keypoints;

    if (!isRevise && !transcript && !summary && !activePoints.length) {
      toast("请先在上方上传录音或输入文字提炼要点");
      $("#box1").scrollIntoView({ behavior: "smooth" });
      return;
    }

    const revisePrev = isRevise ? $("#draftOutput").value.trim() : "";
    const reviseInst = isRevise ? $("#reviseInstructionInput").value.trim() : "";
    if (isRevise && (!revisePrev || !reviseInst)) {
      toast("请先输入一句话微调要求");
      $("#reviseInstructionInput").focus();
      return;
    }

    // 如果框 4 的新建面板开着且写了规则但没点保存，也自动作为补充规则带上
    const unsavedInlineSkill =
      !$("#skillCreatorDrawer").classList.contains("hidden") && !$("#editSkillId").value
        ? $("#skillContentInput").value.trim()
        : "";

    const titleGuess =
      (activePoints[0] && activePoints[0].title) || state.recordingTitle || "录音成片逐字稿";

    state.isStreaming = true;
    $("#btnGenerateDraft").disabled = true;
    $("#btnReviseDraft").disabled = true;
    $("#generatingBar").classList.remove("hidden");
    $("#generatingBarText").textContent = "正在按你的内置 Skill 流式撰写逐字稿…";
    setBoxStatus(5, "working", "正在生成…");

    if (!isRevise) $("#draftOutput").value = "";
    $("#box5").scrollIntoView({ behavior: "smooth", block: "nearest" });

    try {
      const resp = await fetch("/api/workflow/generate-stream", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Workspace-Id": state.wsId,
        },
        body: JSON.stringify({
          geneIds: state.selectedSkillId ? [state.selectedSkillId] : [],
          inlineSkillText: unsavedInlineSkill,
          title: titleGuess,
          summary,
          selectedPoints: activePoints,
          transcript,
          userNote: $("#extraNoteInput").value.trim(),
          revisePreviousText: revisePrev,
          reviseInstruction: reviseInst,
        }),
      });

      if (!resp.ok || !resp.body) {
        const errObj = await resp.json().catch(() => ({}));
        throw new Error(errObj.error || `生成失败 (${resp.status})`);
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
            $("#generatingBarText").textContent = payload.message || "生成中…";
          } else if (ev === "delta") {
            if (isRevise && streamed === "") $("#draftOutput").value = "";
            streamed += payload.text || "";
            $("#draftOutput").value = streamed;
            updateDraftStats();
          } else if (ev === "done") {
            const dr = payload.draft;
            if (dr) {
              state.currentDraftId = dr.id;
              state.sessionDrafts.unshift(dr);
              $("#draftOutput").value = dr.body_text || streamed;
              updateDraftStats();
              renderVersionPills();
            }
            if (isRevise) $("#reviseInstructionInput").value = "";
            setBoxStatus(5, "ready", `已生成（${dr?.gene_label || "内置 Skill"}）✓`);
          } else if (ev === "error") {
            throw new Error(payload.error || "生成中断");
          }
        }
      }
    } catch (e) {
      setBoxStatus(5, "idle", "生成异常");
      toast(e.message);
    } finally {
      state.isStreaming = false;
      $("#btnGenerateDraft").disabled = false;
      $("#btnReviseDraft").disabled = false;
      $("#generatingBar").classList.add("hidden");
    }
  }

  function updateDraftStats() {
    const n = countChars($("#draftOutput").value);
    const sec = Math.round(n / 4.2);
    $("#draftStats").textContent = `${n.toLocaleString()} 字 · 约 ${sec} 秒`;
  }

  function renderVersionPills() {
    const bar = $("#versionPillsBar");
    if (state.sessionDrafts.length <= 1) {
      bar.classList.add("hidden");
      return;
    }
    bar.classList.remove("hidden");
    bar.innerHTML = state.sessionDrafts
      .map(
        (d, idx) =>
          `<button type="button" class="ver-pill ${d.id === state.currentDraftId ? "active" : ""}" data-did="${d.id}">
            版本 ${state.sessionDrafts.length - idx} · ${esc(d.gene_label || "逐字稿")}
          </button>`
      )
      .join("");

    bar.querySelectorAll(".ver-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        const d = state.sessionDrafts.find((x) => x.id === Number(btn.dataset.did));
        if (d) {
          state.currentDraftId = d.id;
          $("#draftOutput").value = d.body_text || "";
          updateDraftStats();
          renderVersionPills();
        }
      });
    });
  }

  // ================= 历史记录抽屉 =================

  async function openHistoryDrawer() {
    $("#historyDrawerBackdrop").classList.remove("hidden");
    try {
      const data = await api("/api/workflow/history");
      state.historyRecordings = data.recordings || [];
      state.historyDrafts = data.drafts || [];
      renderHistoryList();
    } catch (e) {
      toast(e.message);
    }
  }

  function renderHistoryList() {
    const box = $("#historyListContainer");
    if (state.historyTab === "recordings") {
      if (!state.historyRecordings.length) {
        box.innerHTML = `<div class="empty-placeholder">暂无历史录音记录</div>`;
        return;
      }
      box.innerHTML = state.historyRecordings
        .map(
          (r) => `
          <div class="hist-card" data-hrec="${r.id}">
            <div class="meta-text">${esc(r.date)} · ${(r.char_count || 0).toLocaleString()} 字</div>
            <div class="hist-card-title">${esc(r.title || "录音记录")}</div>
            <div class="hist-card-sub">${esc(r.summary || r.raw_transcript || "")}</div>
          </div>`
        )
        .join("");

      box.querySelectorAll("[data-hrec]").forEach((el) => {
        el.addEventListener("click", () => {
          const rec = state.historyRecordings.find((x) => x.id === Number(el.dataset.hrec));
          if (!rec) return;
          state.recordingId = rec.id;
          state.recordingTitle = rec.title || "";
          $("#transcriptInput").value = rec.raw_transcript || "";
          updateTranscriptCount();
          $("#summaryInput").value = rec.summary || "";
          state.keypoints = (rec.keypoints || []).map((k, idx) => ({
            id: k.id || `kp_${idx + 1}`,
            title: k.title || "",
            detail: k.detail || "",
            checked: idx === 0,
          }));
          renderKeypoints();
          setBoxStatus(1, "ready", "已从历史载入");
          setBoxStatus(2, "ready", `${rec.char_count || 0} 字 ✓`);
          setBoxStatus(3, "ready", `${state.keypoints.length} 条要点 ✓`);
          $("#historyDrawerBackdrop").classList.add("hidden");
          toast("已载入该场录音的文字、总结与要点");
        });
      });
    } else {
      if (!state.historyDrafts.length) {
        box.innerHTML = `<div class="empty-placeholder">暂无历史逐字稿</div>`;
        return;
      }
      box.innerHTML = state.historyDrafts
        .map(
          (d) => `
          <div class="hist-card" data-hdraft="${d.id}">
            <div class="meta-text">${esc(d.date)} · ${esc(d.gene_label || "")} · ${d.char_count || 0} 字</div>
            <div class="hist-card-title">${esc(d.title || "逐字稿")}</div>
            <div class="hist-card-sub">${esc(d.body_text || "")}</div>
          </div>`
        )
        .join("");

      box.querySelectorAll("[data-hdraft]").forEach((el) => {
        el.addEventListener("click", () => {
          const dr = state.historyDrafts.find((x) => x.id === Number(el.dataset.hdraft));
          if (!dr) return;
          state.currentDraftId = dr.id;
          $("#draftOutput").value = dr.body_text || "";
          updateDraftStats();
          setBoxStatus(5, "ready", `已载入（${dr.gene_label || "历史稿件"}）✓`);
          $("#historyDrawerBackdrop").classList.add("hidden");
          $("#box5").scrollIntoView({ behavior: "smooth" });
        });
      });
    }
  }

  // ================= 事件绑定 =================

  function bindEvents() {
    // 框 01 拖拽与选择文件
    const drop = $("#audioDropzone");
    const fileInp = $("#audioFileInput");
    fileInp.addEventListener("change", () => {
      if (fileInp.files.length) handleAudioUpload(fileInp.files);
      fileInp.value = "";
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
      if (e.dataTransfer?.files?.length) handleAudioUpload(e.dataTransfer.files);
    });

    // 一键填入测试录音文字并自动跑总结要点
    $("#btnLoadSample").addEventListener("click", async () => {
      const sampleText =
        "[00:12] 今天把公司各部门开的外部 AI 软件订阅账单全拉出来核对了一遍，以前谁说要用就单独批会员，一个月光订阅费花了九千二百多块。结果进后台拉真实消耗记录一看，好几个号称天天用 AI 的岗位，实际额度只用了百分之九，剩下百分之九十一全白交了。后面一律合并共用账号，自家工作台能解决的绝不重复采买。\n" +
        "[01:35] 另外短视频拍摄这块也彻底改掉以前大冷天五个人去外景折腾一天只拍两条的老办法。现在直接在工位固定机位，一次换五件衣服连着把口播录完，后台实操录屏一次性囤够六十条素材，单日成片效率直接翻了五倍。";
      state.recordingTitle = "测试录音：AI 订阅账单核查与短视频轻量化提效";
      $("#transcriptInput").value = sampleText;
      updateTranscriptCount();
      setBoxStatus(1, "ready", "测试语料");
      await runSummarizeAndExtract();
    });

    // 框 02 文字变化与复制清空
    $("#transcriptInput").addEventListener("input", updateTranscriptCount);
    $("#btnCopyTranscript").addEventListener("click", async () => {
      const t = $("#transcriptInput").value.trim();
      if (!t) return toast("暂无文字可复制");
      await navigator.clipboard.writeText(t);
      toast("已复制转写文字");
    });
    $("#btnClearAll").addEventListener("click", () => {
      $("#transcriptInput").value = "";
      $("#summaryInput").value = "";
      $("#uploadedFilesList").classList.add("hidden");
      $("#uploadedFilesList").innerHTML = "";
      state.keypoints = [];
      state.recordingId = null;
      state.recordingTitle = "";
      updateTranscriptCount();
      renderKeypoints();
      setBoxStatus(1, "idle", "待上传");
      setBoxStatus(2, "idle", "等待输入");
      setBoxStatus(3, "idle", "等待提炼");
    });
    $("#btnRunSummarize").addEventListener("click", runSummarizeAndExtract);

    // 框 03 要点全选与自定义添加
    $("#btnSelectAllPoints").addEventListener("click", () => {
      const allChecked = state.keypoints.every((k) => k.checked);
      state.keypoints.forEach((k, idx) => {
        k.checked = allChecked ? idx === 0 : true;
      });
      renderKeypoints();
    });
    $("#btnAddCustomPoint").addEventListener("click", addCustomPoint);
    $("#customPointInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        addCustomPoint();
      }
    });

    // 框 04 上传与新建内置 Skill
    $("#directSkillFile").addEventListener("change", (e) => {
      if (e.target.files.length) uploadSkillFiles(e.target.files);
      e.target.value = "";
    });
    $("#btnToggleSkillCreator").addEventListener("click", () => {
      const dr = $("#skillCreatorDrawer");
      if (dr.classList.contains("hidden")) openSkillCreator(null);
      else dr.classList.add("hidden");
    });
    $("#btnCloseSkillCreator").addEventListener("click", () => {
      $("#skillCreatorDrawer").classList.add("hidden");
    });
    $("#btnSaveSkillDirect").addEventListener("click", saveSkillDirect);
    $("#btnDistillSkillFromSample").addEventListener("click", distillSkillFromSample);
    $("#btnDeleteSkill").addEventListener("click", deleteCurrentSkill);

    // 框 05 生成、微调、复制、保存、下载、提词器
    $("#btnGenerateDraft").addEventListener("click", () => runGenerateVerbatimDraft({ isRevise: false }));
    $("#btnReviseDraft").addEventListener("click", () => runGenerateVerbatimDraft({ isRevise: true }));
    $("#reviseInstructionInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        runGenerateVerbatimDraft({ isRevise: true });
      }
    });
    $("#draftOutput").addEventListener("input", updateDraftStats);

    $("#btnCopyDraft").addEventListener("click", async () => {
      const txt = $("#draftOutput").value.trim();
      if (!txt) return toast("还没有可复制的逐字稿");
      await navigator.clipboard.writeText(txt);
      toast("已复制逐字稿到剪贴板！");
    });

    $("#btnSaveDraftEdit").addEventListener("click", async () => {
      const txt = $("#draftOutput").value.trim();
      if (!txt) return toast("逐字稿内容为空");
      if (!state.currentDraftId) return toast("已保留当前框内修改");
      try {
        await api(`/api/drafts/${state.currentDraftId}/save`, {
          method: "POST",
          json: { title: state.recordingTitle || "逐字稿", bodyText: txt },
        });
        toast("已保存逐字稿修改");
      } catch (e) {
        toast(e.message);
      }
    });

    $("#btnDownloadTxt").addEventListener("click", () => {
      const txt = $("#draftOutput").value.trim();
      if (!txt) return toast("还没有可下载的逐字稿");
      const blob = new Blob([txt], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${(state.recordingTitle || "口播逐字稿").slice(0, 30)}.txt`;
      a.click();
      URL.revokeObjectURL(url);
    });

    // 提词器
    $("#btnTeleprompter").addEventListener("click", () => {
      const txt = $("#draftOutput").value.trim();
      if (!txt) return toast("请先生成或输入逐字稿");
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

    // 历史记录抽屉
    $("#btnOpenHistory").addEventListener("click", openHistoryDrawer);
    $("#btnCloseHistory").addEventListener("click", () => $("#historyDrawerBackdrop").classList.add("hidden"));
    $("#historyDrawerBackdrop").addEventListener("click", (e) => {
      if (e.target.id === "historyDrawerBackdrop") $("#historyDrawerBackdrop").classList.add("hidden");
    });
    $$(".drawer-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        $$(".drawer-tab").forEach((t) => t.classList.toggle("active", t === tab));
        state.historyTab = tab.dataset.htab;
        renderHistoryList();
      });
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
        renderEngineBadge();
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
      const spd = Number($("#tpSpeed").value || 3) * 0.45;
      box.scrollTop += spd;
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
